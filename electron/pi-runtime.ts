import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolvePiBinary, resolvePiNookConfigRoot, resolveServiceConfigRoot, type PathPrefs } from "./pi-binary.ts";
import { pluginRuntimeArgs, resolvePluginRuntimeLoadout } from "./plugins.ts";
import { mergeVaultRuntimeEnv } from "./secrets-vault.ts";
import { builtinRuntimeSkillPaths, projectRuntimeSkillPaths } from "./skills.ts";

export interface ResolvedPiRuntime {
  kind: "embedded" | "external";
  version: string;
  entry: string;
  packageDir: string;
  executable: string;
  /** Arguments before session-specific arguments (includes the embedded rpc entry or --mode rpc). */
  baseArgs: string[];
  env: Record<string, string>;
  extensions: string[];
  providerBundled: boolean;
  nodeVersion: string;
  /** Explicit opt-in external runtime: Nook safety extensions are NOT loaded. */
  unsafeExternal?: boolean;
}

interface ResolveOptions {
  projectRoot: string;
  packaged: boolean;
  resourcesPath: string;
  prefs?: PathPrefs;
  agentDir: string;
  /** Base (default) agent dir that owns the global plugin library. Defaults to dirname(agentDir). */
  baseAgentDir?: string;
  cwd: string;
  /**
   * Main-only resolver for vault secrets explicitly marked `env: true`.
   * Merged only into the embedded Pi spawn env (external Pi untouched);
   * reserved runtime keys always win. Errors fail closed to {}.
   */
  resolveVaultEnv?: () => Record<string, string>;
}

function readJsonVersion(file: string): string {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed?.version === "string" ? parsed.version : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * User-level extension overrides live only in the Nook/Pi agent directory
 * (`<agentDir>/extensions/<name>`). Project-local `.pi/extensions/<name>` files
 * are untrusted project resources and must never silently suppress bundled
 * Nook safety extensions (permissions, plan mode, prompt, etc.). Embedded RPC
 * runs with `--no-approve`, so Pi itself never loads project-local resources;
 * project overrides would otherwise leave no safety extension loaded at all.
 */
function hasUserExtension(agentDir: string, filename: string): boolean {
  return existsSync(path.join(agentDir, "extensions", filename));
}

function userHasOllamaProvider(agentDir: string): boolean {
  try {
    const settingsPath = path.join(agentDir, "settings.json");
    if (existsSync(settingsPath)) {
      const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
      if (Array.isArray(settings?.packages)) {
        if (settings.packages.some((item: unknown) => typeof item === "string" && item.includes("pi-ollama-cloud"))) {
          return true;
        }
      }
    }
  } catch {
    // ignore malformed settings
  }
  return existsSync(path.join(agentDir, "npm", "node_modules", "pi-ollama-cloud"));
}

export function resolvePiRuntime(options: ResolveOptions): ResolvedPiRuntime {
  const embeddedRoot = options.packaged
    ? path.join(options.resourcesPath, "pi")
    : path.join(options.projectRoot, "vendor", "pi");
  const embeddedEntry = path.join(embeddedRoot, "dist", "bundle", "rpc-entry.js");
  const embeddedVersion = readJsonVersion(path.join(embeddedRoot, "package.json"));

  const forceExternal =
    process.env.PI_NOOK_EXTERNAL_PI === "1" || Boolean(options.prefs?.piBinary && options.prefs.piBinary.trim());

  if (!forceExternal && existsSync(embeddedEntry)) {
    const bundledExtensionsRoot = options.packaged
      ? path.join(options.resourcesPath, "pi-extensions")
      : path.join(options.projectRoot, "agent", "extensions");
    const providerDir = options.packaged
      ? path.join(options.resourcesPath, "pi-packages", "pi-ollama-cloud")
      : path.join(options.projectRoot, "vendor", "packages", "pi-ollama-cloud");

    const extensions: string[] = [];
    for (const filename of ["prompt.ts", "plan.ts", "todo.ts", "memory.ts", "init.ts", "project-context.ts", "swarm.ts", "chat-control.ts", "browser.ts", "checkpoints.ts", "mcp-control.ts", "lsp.ts", "context.ts", "tools-catalog.ts", "rich-media.ts", "processes.ts", "permissions.ts", "debug-log.ts", "theme.ts", "plugins.ts", "routines.ts", "ide.ts", "nook-config.ts"]) {
      const bundledFile = path.join(bundledExtensionsRoot, filename);
      if (existsSync(bundledFile) && !hasUserExtension(options.agentDir, filename)) {
        extensions.push(bundledFile);
      }
    }

    // Bundled Nook skills live outside agentDir and are loaded explicitly via
    // `--skill`. Always-on customization skills are always included; toggleable
    // base work skills respect settings.json `-path` exclusions.
    const bundledSkillsRoot = options.packaged
      ? path.join(options.resourcesPath, "pi-skills")
      : path.join(options.projectRoot, "agent", "skills");
    let builtinSkillArgs: string[] = [];
    if (existsSync(bundledSkillsRoot)) {
      try {
        builtinSkillArgs = builtinRuntimeSkillPaths({ builtinDir: bundledSkillsRoot, agentDir: options.agentDir }).flatMap((skillPath) => ["--skill", path.dirname(skillPath)]);
      } catch {
        builtinSkillArgs = ["--skill", bundledSkillsRoot];
      }
    }

    // Trusted project skills (`.pi/skills` and ancestor `.agents/skills`) are
    // passed explicitly via `--skill` because embedded Pi runs with
    // `--no-approve` and therefore ignores trust-gated project skill discovery.
    // Untrusted projects contribute nothing (projectRuntimeSkillPaths checks
    // Pi Nook's project trust store and settings exclusions).
    let projectSkillArgs: string[] = [];
    try {
      projectSkillArgs = projectRuntimeSkillPaths({ agentDir: options.agentDir, cwd: options.cwd }).flatMap((skillPath) => [
        "--skill",
        path.basename(skillPath) === "SKILL.md" ? path.dirname(skillPath) : skillPath,
      ]);
    } catch {
      projectSkillArgs = [];
    }

    let providerBundled = false;
    if (existsSync(providerDir) && !userHasOllamaProvider(options.agentDir)) {
      extensions.push(providerDir);
      providerBundled = true;
    }

    // Enabled plugins are global and resolved per spawn: skills via --skill,
    // generated prompt-template commands via --prompt-template, and extension
    // entries via --extension. Disabled plugins are excluded. Generated prompt
    // templates live under <configRoot>/plugin-runtime, never in ~/.pi/agent.
    // External Pi binaries are intentionally not injected with Nook plugins
    // (they keep their own Pi configuration and receive no plugin flags).
    let pluginArgs: string[] = [];
    const pluginBaseDir = options.baseAgentDir || resolveServiceConfigRoot(options.agentDir);
    try {
      pluginArgs = pluginRuntimeArgs(resolvePluginRuntimeLoadout(pluginBaseDir));
    } catch {
      pluginArgs = [];
    }

    let vaultEnv: Record<string, string> = {};
    try {
      const resolved = options.resolveVaultEnv ? options.resolveVaultEnv() : {};
      if (resolved && typeof resolved === "object") vaultEnv = resolved;
    } catch {
      vaultEnv = {};
    }

    return {
      kind: "embedded",
      version: embeddedVersion,
      entry: embeddedEntry,
      packageDir: embeddedRoot,
      executable: process.execPath,
      baseArgs: [embeddedEntry, "--no-approve", ...extensions.flatMap((ext) => ["--extension", ext]), ...builtinSkillArgs, ...pluginArgs, ...projectSkillArgs],
      env: mergeVaultRuntimeEnv(vaultEnv, {
        ELECTRON_RUN_AS_NODE: "1",
        PI_NOOK_EMBEDDED: "1",
        PI_NOOK_CONFIG_DIR: resolvePiNookConfigRoot(),
        NODE_PATH: path.join(embeddedRoot, "jiti-runtime"),
      }),
      extensions,
      providerBundled,
      nodeVersion: process.versions.node,
    };
  }

  if (forceExternal) {
    // External Pi binaries keep their own configuration and receive none of
    // Nook's bundled extensions (permissions, Ask/Plan guards, prompt, todo,
    // checkpoints, swarm...). Running without them is unsafe by default and
    // requires an explicit, deliberate opt-in.
    if (process.env.PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI !== "1") {
      throw new Error(
        "External Pi runtime is disabled because it cannot load Nook's bundled safety extensions (permissions approval, Ask/Plan enforcement, prompt and swarm bridges). " +
          "Use the embedded runtime (unset prefs.piBinary / PI_NOOK_EXTERNAL_PI), or set PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI=1 to explicitly opt in to the unsupported, unguarded external Pi binary mode.",
      );
    }
    const binary = resolvePiBinary(options.prefs);
    return {
      kind: "external",
      version: "external",
      entry: binary,
      packageDir: "",
      executable: binary,
      baseArgs: ["--mode", "rpc"],
      env: {},
      extensions: [],
      providerBundled: false,
      nodeVersion: process.versions.node,
      unsafeExternal: true,
    };
  }

  throw new Error(
    "Embedded Pi runtime is missing. Run `npm run vendor:pi` (or install a release build), or set PI_NOOK_EXTERNAL_PI=1 with PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI=1 to explicitly opt in to an unsupported external pi binary.",
  );
}
