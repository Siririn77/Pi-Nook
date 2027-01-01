/**
 * Doctor — read-only diagnostics for Pi Nook. Never returns secret values:
 * keys are masked at the provider layer and free-form report text is redacted.
 */
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync, statfsSync } from "node:fs";
import path from "node:path";
import { listProviders, testProvider, type ProviderRuntimeOptions } from "./providers.ts";
import { normalizePermissionsConfig } from "../agent/extensions/ui/permission-policy.ts";
import { detectSandboxStatus } from "./sandbox.ts";

export type DoctorStatus = "ok" | "warn" | "error" | "info";

export interface DoctorCheck {
  id: string;
  group: string;
  label: string;
  status: DoctorStatus;
  detail: string;
  hint?: string;
  action?: "providers" | "settings" | "agentDir" | "sessions" | "logs";
}

export interface DoctorReport {
  ok: boolean;
  generatedAt: string;
  version: string;
  platform: string;
  agentDir: string;
  summary: { ok: number; warn: number; error: number; info: number };
  checks: DoctorCheck[];
}

export interface DoctorOptions extends ProviderRuntimeOptions {
  agentDir: string;
  sessionRoot?: string;
  cwd?: string;
  version?: string;
  live?: boolean;
  env?: Record<string, string | undefined>;
  appInfo?: {
    piRuntime?: string;
    piVersion?: string;
    piEntry?: string;
    electron?: string;
    node?: string;
  };
  rpc?: { running?: boolean; busy?: boolean; compacting?: boolean };
  mcpCount?: number;
  lspCount?: number;
  skillCount?: number;
}

const SECRET_PATTERN = /\b(?:sk|pk|key|tok|gsk|xai|hf|AIza)[-_A-Za-z0-9]{12,}\b/g;

function redactText(text: string, extraSecrets: string[] = []): string {
  let out = String(text || "");
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join("••••");
  }
  return out.replace(SECRET_PATTERN, "••••");
}

function readJsonStatus(file: string): { exists: boolean; valid: boolean; error?: string } {
  if (!existsSync(file)) return { exists: false, valid: false };
  try {
    const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    if (!raw.trim()) return { exists: true, valid: true };
    JSON.parse(raw);
    return { exists: true, valid: true };
  } catch (error) {
    return { exists: true, valid: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function fileMode(file: string): number | null {
  try {
    return statSync(file).mode & 0o777;
  } catch {
    return null;
  }
}

function isExecutableOnPath(command: string, env: Record<string, string | undefined>): boolean {
  if (!command) return false;
  if (command.includes("/")) {
    try {
      accessSync(command, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  const paths = String(env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of paths) {
    try {
      accessSync(path.join(dir, command), constants.X_OK);
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function dirStats(dir: string): { files: number; bytes: number } | null {
  try {
    if (!statSync(dir).isDirectory()) return null;
    let files = 0;
    let bytes = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      try {
        bytes += statSync(path.join(dir, entry.name)).size;
        files += 1;
      } catch {
        // ignore unreadable entries
      }
    }
    return { files, bytes };
  } catch {
    return null;
  }
}

function checkDisk(dir: string): { freeMb: number | null; totalMb: number | null } {
  try {
    const stat = statfsSync(dir);
    const free = Number(stat.bavail) * Number(stat.bsize);
    const total = Number(stat.blocks) * Number(stat.bsize);
    return { freeMb: Math.round(free / (1024 * 1024)), totalMb: Math.round(total / (1024 * 1024)) };
  } catch {
    return { freeMb: null, totalMb: null };
  }
}

export function redactDoctorReport(report: DoctorReport): string {
  return redactText(JSON.stringify(report, null, 2));
}

export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const env = options.env || process.env;
  const agentDir = options.agentDir;
  const checks: DoctorCheck[] = [];
  const add = (check: DoctorCheck) => checks.push({ ...check, detail: redactText(check.detail), ...(check.hint ? { hint: redactText(check.hint) } : {}) });

  const authFile = path.join(agentDir, "auth.json");
  const modelsFile = path.join(agentDir, "models.json");
  const settingsFile = path.join(agentDir, "settings.json");
  const sessionRoot = options.sessionRoot || path.join(agentDir, "sessions");

  // Runtime
  const runtimeKind = options.appInfo?.piRuntime || "unknown";
  const runtimeStatus: DoctorStatus = runtimeKind === "missing" || runtimeKind === "unknown" ? "error" : runtimeKind === "external" ? "warn" : "ok";
  add({
    id: "runtime",
    group: "Core",
    label: "Pi runtime",
    status: runtimeStatus,
    detail:
      runtimeKind === "embedded"
        ? `Embedded Pi ${options.appInfo?.piVersion || "unknown"}`
        : runtimeKind === "external"
          ? "External pi binary (unsupported: Nook safety extensions disabled)"
          : "Pi runtime not found",
    hint:
      runtimeKind === "external"
        ? "External Pi mode skips Nook's bundled permissions and Ask/Plan extensions and requires PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI=1. Use the embedded runtime for full safety."
        : runtimeStatus === "error"
          ? "Run npm run vendor:pi or reinstall Pi Nook."
          : undefined,
    action: runtimeStatus === "error" ? "logs" : undefined,
  });

  // Agent directory + JSON configs
  if (!existsSync(agentDir)) {
    add({
      id: "agent-dir",
      group: "Configuration",
      label: "Agent directory",
      status: "error",
      detail: `Missing: ${agentDir}`,
      hint: "Restart Pi Nook to recreate the agent directory.",
      action: "agentDir",
    });
  } else {
    const dirStat = statSync(agentDir);
    add({
      id: "agent-dir",
      group: "Configuration",
      label: "Agent directory",
      status: dirStat.isDirectory() ? "ok" : "error",
      detail: dirStat.isDirectory() ? agentDir : `Not a directory: ${agentDir}`,
      action: "agentDir",
    });
  }

  for (const [id, label, file, required] of [
    ["auth-json", "auth.json", authFile, false],
    ["models-json", "models.json", modelsFile, false],
    ["settings-json", "settings.json", settingsFile, true],
  ] as const) {
    const status = readJsonStatus(file);
    if (!status.exists) {
      add({
        id,
        group: "Configuration",
        label,
        status: required ? "warn" : "info",
        detail: `${label} not found`,
        hint: required ? "Pi will use defaults until settings are saved." : undefined,
        action: "settings",
      });
    } else if (!status.valid) {
      add({
        id,
        group: "Configuration",
        label,
        status: "error",
        detail: `Invalid JSON: ${status.error || "parse error"}`,
        hint: "Fix the file or restore it from backup before starting a session.",
        action: "agentDir",
      });
    } else {
      add({ id, group: "Configuration", label, status: "ok", detail: "Valid JSON" });
    }
  }

  // Protected agent documents (Profiles v2 canonical paths with legacy root fallback)
  const docSpecs: Array<{ canonicalRel: string; canonical: string; legacy: string[] }> = [
    {
      canonicalRel: "memory/soul.md",
      canonical: path.join(agentDir, "memory", "soul.md"),
      legacy: [path.join(agentDir, "soul.md"), path.join(agentDir, "SOUL.md")],
    },
    {
      canonicalRel: "memory/01-user.md",
      canonical: path.join(agentDir, "memory", "01-user.md"),
      legacy: [path.join(agentDir, "01-user.md"), path.join(agentDir, "USER.md")],
    },
    {
      canonicalRel: "AGENTS.md",
      canonical: path.join(agentDir, "AGENTS.md"),
      legacy: [],
    },
  ];
  const docResults = docSpecs.map((doc) => {
    const hasCanonical = existsSync(doc.canonical);
    const legacyFile = hasCanonical ? null : doc.legacy.find((file) => existsSync(file)) || null;
    return { ...doc, hasCanonical, legacyFile };
  });
  const canonicalPresent = docResults.filter((doc) => doc.hasCanonical).map((doc) => doc.canonicalRel);
  const legacyFallbacks = docResults
    .filter((doc) => !doc.hasCanonical && doc.legacyFile)
    .map((doc) => `${doc.canonicalRel} (legacy ${path.relative(agentDir, doc.legacyFile!)} present)`);
  const missingDocs = docResults.filter((doc) => !doc.hasCanonical && !doc.legacyFile).map((doc) => doc.canonicalRel);
  const detailParts: string[] = [];
  if (canonicalPresent.length > 0) detailParts.push(`Canonical present: ${canonicalPresent.join(", ")}`);
  if (legacyFallbacks.length > 0) detailParts.push(`Canonical missing: ${legacyFallbacks.join(", ")}`);
  if (missingDocs.length > 0) detailParts.push(`Missing: ${missingDocs.join(", ")}`);
  add({
    id: "agent-docs",
    group: "Configuration",
    label: "Protected agent docs",
    status: missingDocs.length === 0 ? "ok" : "info",
    detail: detailParts.join(" · "),
    hint: missingDocs.length > 0 ? "Restart Pi Nook to recreate missing protected documents." : undefined,
    action: "agentDir",
  });

  // Credential permissions
  const authMode = fileMode(authFile);
  if (authMode !== null) {
    const tooOpen = (authMode & 0o077) !== 0;
    add({
      id: "auth-permissions",
      group: "Security",
      label: "Credential file permissions",
      status: tooOpen ? "warn" : "ok",
      detail: tooOpen ? `auth.json mode ${authMode.toString(8)} is readable by others` : `auth.json mode ${authMode.toString(8)}`,
      hint: tooOpen ? "Run chmod 600 on auth.json." : undefined,
      action: tooOpen ? "agentDir" : undefined,
    });
  } else {
    add({ id: "auth-permissions", group: "Security", label: "Credential file permissions", status: "info", detail: "No auth.json yet" });
  }

  // Permissions config and command sandbox backend (read-only)
  const permissionsFile = path.join(agentDir, "permissions.json");
  const permissionsStatus = readJsonStatus(permissionsFile);
  let permissionsConfig: ReturnType<typeof normalizePermissionsConfig> | null = null;
  if (permissionsStatus.exists && permissionsStatus.valid) {
    try {
      const raw = readFileSync(permissionsFile, "utf8").replace(/^\uFEFF/, "");
      permissionsConfig = normalizePermissionsConfig(raw.trim() ? JSON.parse(raw) : null);
    } catch {
      permissionsConfig = null;
    }
  }
  const permissionsMode = fileMode(permissionsFile);
  const loosePermissions = permissionsMode !== null && (permissionsMode & 0o077) !== 0;
  if (!permissionsStatus.exists) {
    add({
      id: "permissions",
      group: "Security",
      label: "Permissions config",
      status: "info",
      detail: "permissions.json not found · using defaults (smart mode, sandbox off)",
    });
  } else if (!permissionsStatus.valid) {
    add({
      id: "permissions",
      group: "Security",
      label: "Permissions config",
      status: "warn",
      detail: `Invalid JSON: ${permissionsStatus.error || "parse error"} · falling back to defaults`,
      hint: "Fix or reset permissions.json; invalid files are ignored until valid.",
      action: "agentDir",
    });
  } else {
    const cfg = permissionsConfig || normalizePermissionsConfig(null);
    const modeLabel = permissionsMode !== null ? ` · file mode ${permissionsMode.toString(8)}` : "";
    add({
      id: "permissions",
      group: "Security",
      label: "Permissions config",
      status: loosePermissions ? "warn" : "ok",
      detail: loosePermissions
        ? `Valid JSON · mode ${cfg.mode} · sandbox ${cfg.sandbox.mode} · file mode ${permissionsMode!.toString(8)} is readable by others`
        : `Valid JSON · mode ${cfg.mode} · sandbox ${cfg.sandbox.mode}${modeLabel}`,
      hint: loosePermissions ? "Run chmod 600 on permissions.json." : undefined,
      action: loosePermissions ? "agentDir" : undefined,
    });
  }
  const sandboxStatus = detectSandboxStatus({ pathEnv: env.PATH !== undefined ? env.PATH : process.env.PATH });
  const configuredSandboxMode = permissionsConfig?.sandbox.mode || "off";
  const sandboxFailClosed = permissionsConfig?.sandbox.failClosed !== false;
  if (!sandboxStatus.available) {
    const detail = sandboxStatus.detail ? ` (${sandboxStatus.detail})` : "";
    if (configuredSandboxMode !== "off") {
      add({
        id: "sandbox",
        group: "Security",
        label: "Command sandbox",
        status: "warn",
        detail: `Configured sandbox mode ${configuredSandboxMode} but no backend is available on ${sandboxStatus.platform}${detail}`,
        hint: sandboxFailClosed
          ? "Install bubblewrap (bwrap) on Linux or use macOS sandbox-exec; failClosed blocks shell commands until a backend is available."
          : "Install bubblewrap (bwrap) on Linux or use macOS sandbox-exec; failClosed is off so commands run unsandboxed.",
      });
    } else {
      add({
        id: "sandbox",
        group: "Security",
        label: "Command sandbox",
        status: "info",
        detail: `Sandbox off (default) · backend ${sandboxStatus.backend} unavailable on ${sandboxStatus.platform}${detail}`,
      });
    }
  } else {
    add({
      id: "sandbox",
      group: "Security",
      label: "Command sandbox",
      status: configuredSandboxMode !== "off" ? "ok" : "info",
      detail: `${sandboxStatus.backend} available${sandboxStatus.detail ? ` (${sandboxStatus.detail})` : ""} · sandbox mode ${configuredSandboxMode}`,
    });
  }

  // Providers
  let providerList: ReturnType<typeof listProviders> | null = null;
  try {
    providerList = listProviders({ agentDir, env });
  } catch (error) {
    add({ id: "providers", group: "Providers", label: "LLM providers", status: "warn", detail: error instanceof Error ? error.message : String(error), hint: "Fix or restore the damaged provider/auth/settings file before saving providers.", action: "providers" });
  }
  if (providerList) {
    const configured = providerList.providers.filter((item) => item.configured);
    const missingEnvProviders = providerList.providers.filter((item) => item.missingEnvVar);
    const missingEnvNames = Array.from(new Set(missingEnvProviders.map((item) => item.missingEnvVar!))).slice(0, 3);
    const missingEnvHint = missingEnvNames.length > 0 ? ` Set ${missingEnvNames.join(", ")} in the environment or switch the provider to API key mode.` : "";
    const defaultProvider = providerList.defaultProvider;
    const defaultInfo = defaultProvider ? providerList.providers.find((item) => item.id === defaultProvider) : undefined;
    if (configured.length === 0) {
      add({
        id: "providers",
        group: "Providers",
        label: "LLM providers",
        status: "warn",
        detail: missingEnvNames.length > 0
          ? `No provider configured (missing environment variable: ${missingEnvNames.join(", ")})`
          : "No provider configured",
        hint: missingEnvNames.length > 0
          ? `${missingEnvHint} Then restart Pi Nook.`
          : "Open provider setup and add an API key, environment variable, local server or custom endpoint.",
        action: "providers",
      });
    } else if (defaultProvider && !defaultInfo?.configured) {
      add({
        id: "providers",
        group: "Providers",
        label: "LLM providers",
        status: "warn",
        detail: `${configured.length} provider(s) configured, but default provider "${defaultProvider}" is not configured${defaultInfo?.missingEnvVar ? ` (missing environment variable ${defaultInfo.missingEnvVar})` : ""}`,
        hint: defaultInfo?.missingEnvVar
          ? `Set ${defaultInfo.missingEnvVar} in the environment or choose a configured default model in Providers & Models.`
          : "Choose a configured default model in Providers & Models.",
        action: "providers",
      });
    } else {
      const names = configured.map((item) => item.name || item.id).slice(0, 6).join(", ");
      add({
        id: "providers",
        group: "Providers",
        label: "LLM providers",
        status: "ok",
        detail: `${configured.length} configured${names ? `: ${names}` : ""}${defaultProvider ? ` · default ${defaultProvider}${providerList.defaultModel ? `/${providerList.defaultModel}` : ""}` : ""}`,
        action: "providers",
      });
    }
    if (defaultInfo?.configured && providerList.defaultModel) {
      add({
        id: "default-model",
        group: "Providers",
        label: "Default model",
        status: "ok",
        detail: `${defaultInfo.id}/${providerList.defaultModel} (${defaultInfo.source}${defaultInfo.keyMasked ? `, key ${defaultInfo.keyMasked}` : ""})`,
        action: "providers",
      });
      const knownModels = defaultInfo.models.map((model) => model.id);
      const missingFromConfig = knownModels.length > 0 && !knownModels.includes(providerList.defaultModel);
      add({
        id: "model-registry",
        group: "Providers",
        label: "Model registry",
        status: missingFromConfig ? "warn" : "ok",
        detail: knownModels.length === 0
          ? `No model catalog cached for ${defaultInfo.id}; run Refresh models or Test connection`
          : missingFromConfig
            ? `Default model "${providerList.defaultModel}" is not among ${knownModels.length} configured model(s) for ${defaultInfo.id}`
            : `Default model is listed among ${knownModels.length} configured model(s)`,
        hint: missingFromConfig ? "Refresh models in Providers & Models or pick a listed default model." : undefined,
        action: "providers",
      });
    }
  }

  // Optional live provider ping
  if (options.live) {
    const providerId = providerList?.defaultProvider || providerList?.providers.find((item) => item.configured)?.id;
    if (!providerId) {
      add({ id: "provider-ping", group: "Providers", label: "Provider ping", status: "warn", detail: "No provider to test" });
    } else {
      const result = await testProvider(
        { agentDir, env, fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs || 6000 },
        { providerId },
      );
      add({
        id: "provider-ping",
        group: "Providers",
        label: "Provider ping",
        status: result.ok ? "ok" : "error",
        detail: result.ok
          ? `Reachable in ${result.latencyMs} ms · ${result.models.length} models returned`
          : result.error || "Request failed",
        hint: result.hint,
        action: result.ok ? "providers" : "providers",
      });
    }
  } else {
    add({
      id: "provider-ping",
      group: "Providers",
      label: "Provider ping",
      status: "info",
      detail: "Live network check skipped",
      hint: "Run Doctor with live checks to test the default provider connection.",
      action: "providers",
    });
  }

  // RPC
  if (options.rpc) {
    add({
      id: "rpc",
      group: "Core",
      label: "Pi RPC session",
      status: options.rpc.running ? "ok" : "info",
      detail: options.rpc.running
        ? `Running${options.rpc.busy ? " · busy" : ""}${options.rpc.compacting ? " · compacting" : ""}`
        : "Not running (open a chat to start one)",
    });
  }

  // Workspace and git
  if (options.cwd) {
    const cwdExists = existsSync(options.cwd);
    add({
      id: "workspace",
      group: "Workspace",
      label: "Workspace",
      status: cwdExists ? "ok" : "error",
      detail: cwdExists ? options.cwd : `Missing: ${options.cwd}`,
      hint: cwdExists ? undefined : "Choose another workspace folder.",
      action: options.cwd ? undefined : "settings",
    });
    if (cwdExists) {
      const gitDir = path.join(options.cwd, ".git");
      add({
        id: "git",
        group: "Workspace",
        label: "Git repository",
        status: existsSync(gitDir) ? "ok" : "info",
        detail: existsSync(gitDir) ? "Git metadata detected" : "Not a git repository (checkpoints and git inspector are limited)",
      });
    }
  }

  // Terminal shell
  const shell = env.SHELL || (process.platform === "win32" ? "cmd.exe" : "/bin/bash");
  const shellOk = process.platform === "win32" ? true : isExecutableOnPath(shell, env) || isExecutableOnPath("/bin/bash", env) || isExecutableOnPath("/bin/sh", env);
  add({
    id: "shell",
    group: "Tools",
    label: "Terminal shell",
    status: shellOk ? "ok" : "warn",
    detail: shellOk ? shell : `Shell not found: ${shell}`,
    hint: shellOk ? undefined : "Set SHELL to a valid shell or install bash.",
  });

  // Integrations and storage
  const mcpFile = path.join(agentDir, "mcp.json");
  const lspFile = path.join(agentDir, "lsp.json");
  add({
    id: "mcp",
    group: "Integrations",
    label: "MCP servers",
    status: options.mcpCount ? "ok" : existsSync(mcpFile) ? "ok" : "info",
    detail: options.mcpCount ? `${options.mcpCount} server(s)` : existsSync(mcpFile) ? "mcp.json present" : "Not configured (optional)",
    action: "settings",
  });
  add({
    id: "lsp",
    group: "Integrations",
    label: "LSP diagnostics",
    status: options.lspCount ? "ok" : existsSync(lspFile) ? "ok" : "info",
    detail: options.lspCount ? `${options.lspCount} server(s) available` : existsSync(lspFile) ? "lsp.json present" : "No language server configured (optional)",
    action: "settings",
  });
  const skillsDir = path.join(agentDir, "skills");
  add({
    id: "skills",
    group: "Integrations",
    label: "Skills",
    status: options.skillCount ? "ok" : existsSync(skillsDir) ? "ok" : "info",
    detail: options.skillCount ? `${options.skillCount} skill(s)` : existsSync(skillsDir) ? "Skills directory present" : "No user skills configured (optional)",
    action: "settings",
  });

  for (const [id, label, file] of [
    ["browser-db", "Browser history DB", path.join(agentDir, "browser.db")],
    ["recall-db", "Recall index DB", path.join(agentDir, "recall.db")],
    ["memory-db", "Memory index DB", path.join(agentDir, "memory", "memory.db")],
  ] as const) {
    let detail = "Not created yet";
    let status: DoctorStatus = "info";
    if (existsSync(file)) {
      try {
        const size = statSync(file).size;
        detail = `Present · ${formatBytes(size)}`;
        status = "ok";
      } catch {
        detail = "Present";
        status = "ok";
      }
    }
    add({ id, group: "Storage", label, status, detail });
  }

  // Verbose logs and checkpoint storage (Doctor v2)
  const logsDir = path.join(agentDir, "logs");
  const logStats = dirStats(logsDir);
  add({
    id: "verbose-logs",
    group: "Storage",
    label: "Verbose logs",
    status: logStats && logStats.files > 0 ? "ok" : "info",
    detail: logStats && logStats.files > 0 ? `${logStats.files} file(s) · ${formatBytes(logStats.bytes)}` : "No verbose logs yet (opt-in via PI_NOOK_VERBOSE_LOG=1)",
    hint: logStats && logStats.files > 0 ? "Verbose JSONL logs may contain redacted prompts and tool payloads; prune old files if disk space matters." : undefined,
    action: "logs",
  });
  const configRoot = path.dirname(agentDir);
  const checkpointsDir = path.join(configRoot, "checkpoints");
  add({
    id: "checkpoints-dir",
    group: "Storage",
    label: "Checkpoints store",
    status: existsSync(checkpointsDir) ? "ok" : "info",
    detail: existsSync(checkpointsDir) ? checkpointsDir : "Not created yet (created by the first shadow snapshot)",
  });

  // Disk space
  const disk = checkDisk(existsSync(agentDir) ? agentDir : process.cwd());
  if (disk.freeMb !== null) {
    add({
      id: "disk",
      group: "Storage",
      label: "Disk space",
      status: disk.freeMb < 200 ? "warn" : "ok",
      detail: `${disk.freeMb} MB free${disk.totalMb ? ` of ${disk.totalMb} MB` : ""}`,
      hint: disk.freeMb < 200 ? "Free some disk space for sessions, checkpoints and indexes." : undefined,
    });
  }

  // Sessions directory
  add({
    id: "sessions",
    group: "Storage",
    label: "Sessions directory",
    status: existsSync(sessionRoot) ? "ok" : "warn",
    detail: existsSync(sessionRoot) ? sessionRoot : `Missing: ${sessionRoot}`,
    hint: existsSync(sessionRoot) ? undefined : "Open a chat to create the sessions directory.",
    action: "sessions",
  });

  const summary = { ok: 0, warn: 0, error: 0, info: 0 };
  for (const check of checks) summary[check.status] += 1;
  return {
    ok: summary.error === 0,
    generatedAt: new Date().toISOString(),
    version: options.version || "unknown",
    platform: `${process.platform} ${process.arch}`,
    agentDir,
    summary,
    checks,
  };
}
