/**
 * Sandbox detection and launch spec for Pi Nook (Linux bwrap, macOS sandbox-exec).
 *
 * No Electron imports: node built-ins only, safe to unit test via jiti.
 */
import { accessSync, constants, existsSync, lstatSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { derivePiNookConfigRoot } from "../agent/extensions/ui/permission-policy.ts";
import type { SandboxStatus } from "../agent/extensions/ui/permission-policy.ts";

export type { SandboxStatus } from "../agent/extensions/ui/permission-policy.ts";

export interface DetectSandboxOptions {
  platform?: string;
  pathEnv?: string;
  isExecutable?: (candidate: string) => boolean;
}

export interface SandboxArgvOptions {
  backend: "bwrap" | "sandbox-exec" | "none";
  mode: "read-only" | "workspace-write";
  network: "off" | "on";
  cwd: string;
  extraWritablePaths: string[];
  command: string;
  agentDir?: string;
  configRoot?: string;
  homeDir?: string;
}

export interface SandboxArgvResult {
  argv: string[];
  env?: Record<string, string>;
  degraded?: boolean;
  reason?: string;
}

function defaultIsExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutable(name: string, pathEnv: string, isExecutable: (candidate: string) => boolean): string | null {
  const dirs = String(pathEnv || "").split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

export function detectSandboxStatus(opts?: DetectSandboxOptions): SandboxStatus {
  const platform = String(opts?.platform || process.platform);
  const pathEnv = opts?.pathEnv !== undefined ? opts.pathEnv : process.env.PATH || "";
  const isExecutable = opts?.isExecutable || defaultIsExecutable;

  if (platform === "win32") {
    return { platform, backend: "none", available: false, detail: "Windows has no supported sandbox backend" };
  }
  if (platform === "darwin") {
    const candidate = "/usr/bin/sandbox-exec";
    if (isExecutable(candidate) || existsSync(candidate)) {
      return { platform, backend: "sandbox-exec", available: true, detail: "macOS sandbox-exec available" };
    }
    return { platform, backend: "none", available: false, detail: "sandbox-exec not found at /usr/bin/sandbox-exec" };
  }
  if (platform === "linux") {
    const found = findExecutable("bwrap", pathEnv, isExecutable);
    if (found) {
      return { platform, backend: "bwrap", available: true, detail: `bwrap found at ${found}` };
    }
    return { platform, backend: "none", available: false, detail: "bwrap not found in PATH" };
  }
  return { platform, backend: "none", available: false, detail: `Unsupported platform: ${platform}` };
}

export function sandboxAvailabilityReason(status: SandboxStatus): string {
  if (!status) return "Sandbox status unavailable";
  if (status.available) {
    if (status.backend === "bwrap") return status.detail || "bwrap sandbox available";
    if (status.backend === "sandbox-exec") return status.detail || "macOS sandbox-exec available";
    return "Sandbox available";
  }
  const detail = status.detail ? `: ${status.detail}` : "";
  return `Sandbox backend unavailable on ${status.platform}${detail}`;
}

function resolveHome(opts: SandboxArgvOptions): string {
  const raw = opts.homeDir || process.env.HOME || "";
  if (raw) return raw;
  try {
    return os.homedir();
  } catch {
    return "";
  }
}

function expandHome(input: string, home: string): string {
  const value = String(input || "").trim();
  if (!value) return "";
  if (value === "~") return home || "~";
  if (value.startsWith("~/")) return home ? path.join(home, value.slice(2)) : value;
  return value;
}

function resolveWritablePath(input: string, cwd: string, home: string): string {
  const expanded = expandHome(input, home);
  if (!expanded) return "";
  if (path.isAbsolute(expanded)) return path.normalize(expanded);
  return path.resolve(cwd, expanded);
}

interface SensitiveMasks {
  dirs: string[];
  files: string[];
}

const WORKSPACE_SKIP_DIRS = new Set(["node_modules", ".git", "dist", "dist-electron", "build", "vendor", ".next", "out", "target", ".cache"]);
const WORKSPACE_SENSITIVE_DIRS = new Set([".ssh", ".gnupg", ".aws", ".kube"]);
const WORKSPACE_SENSITIVE_BASENAMES = new Set([
  ".netrc",
  ".git-credentials",
  ".npmrc",
  ".pypirc",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
]);
const CONFIG_ROOT_CHILDREN = [
  "agent",
  "profiles",
  "vault",
  "remote",
  "local-api.json",
  "prefs.json",
  "permissions.json",
  "profiles.json",
  "auth.json",
  "models.json",
  "models-store.json",
  "settings.json",
  "themes.json",
  "web-search.json",
  "plugins",
  "routines",
  "inbox",
];

function isWorkspaceSecretName(name: string): boolean {
  const base = name.toLowerCase();
  if (base === ".env") return true;
  if (base.startsWith(".env.") && !/^\.env\.(?:example|sample|template|dist)$/.test(base)) return true;
  if (WORKSPACE_SENSITIVE_BASENAMES.has(base)) return true;
  if (/\.(?:pem|p12|pfx)$/.test(base)) return true;
  return false;
}

function isInsideOrEqual(parent: string, child: string): boolean {
  const p = path.resolve(parent);
  const c = path.resolve(child);
  return c === p || c.startsWith(`${p}${path.sep}`);
}

function collectWorkspaceSensitivePaths(cwd: string, masks: SensitiveMasks): void {
  const root = path.resolve(cwd || ".");
  let visited = 0;
  const maxEntries = 2000;
  const maxDepth = 4;
  const addDir = (candidate: string) => {
    const normalized = path.normalize(candidate);
    if (!masks.dirs.includes(normalized)) masks.dirs.push(normalized);
  };
  const addFile = (candidate: string) => {
    const normalized = path.normalize(candidate);
    if (!masks.files.includes(normalized)) masks.files.push(normalized);
  };
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || visited >= maxEntries) return;
    let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }>;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (visited >= maxEntries) break;
      visited += 1;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (WORKSPACE_SKIP_DIRS.has(entry.name)) continue;
        if (WORKSPACE_SENSITIVE_DIRS.has(entry.name.toLowerCase())) {
          addDir(full);
          continue;
        }
        walk(full, depth + 1);
        continue;
      }
      if (isWorkspaceSecretName(entry.name)) addFile(full);
    }
  };
  try {
    if (lstatSync(root).isDirectory()) walk(root, 0);
  } catch {
    // workspace missing in synthetic tests
  }
}

function collectSensitivePaths(opts: SandboxArgvOptions, home: string): SensitiveMasks {
  const dirs: string[] = [];
  const files: string[] = [];
  const addDir = (candidate: string) => {
    if (!candidate) return;
    const normalized = path.normalize(candidate);
    if (!dirs.includes(normalized) && existsSync(normalized)) dirs.push(normalized);
  };
  const addDirAlways = (candidate: string) => {
    if (!candidate) return;
    const normalized = path.normalize(candidate);
    if (normalized && normalized !== path.parse(normalized).root && !dirs.includes(normalized)) dirs.push(normalized);
  };
  const addFile = (candidate: string) => {
    if (!candidate) return;
    const normalized = path.normalize(candidate);
    if (!files.includes(normalized) && existsSync(normalized)) files.push(normalized);
  };

  if (opts.agentDir) {
    const agent = path.resolve(opts.agentDir);
    // Agent dir is masked even if it does not exist yet so it can never leak.
    if (agent && agent !== path.parse(agent).root) {
      if (!dirs.includes(agent)) dirs.push(agent);
    }
  }

  // Mask the entire Pi Nook config root (<config>/pi-nook): sibling profiles,
  // default auth, local API token, vault, remote config and permissions.json.
  const configRoot = opts.configRoot ? path.resolve(opts.configRoot) : derivePiNookConfigRoot(opts.agentDir);
  if (configRoot && configRoot !== path.parse(configRoot).root) {
    const cwd = path.resolve(opts.cwd || ".");
    if (!isInsideOrEqual(configRoot, cwd)) {
      addDirAlways(configRoot);
    } else {
      for (const child of CONFIG_ROOT_CHILDREN) {
        const candidate = path.join(configRoot, child);
        if (isInsideOrEqual(candidate, cwd)) continue;
        if (existsSync(candidate)) {
          try {
            if (lstatSync(candidate).isDirectory()) addDir(candidate);
            else addFile(candidate);
          } catch {
            // ignore unreadable entries
          }
        }
      }
    }
  }

  if (cwdSane(opts.cwd)) {
    collectWorkspaceSensitivePaths(opts.cwd, { dirs, files });
  }

  if (home) {
    addDir(path.join(home, ".ssh"));
    addDir(path.join(home, ".gnupg"));
    addDir(path.join(home, ".aws"));
    addDir(path.join(home, ".kube"));
    addDir(path.join(home, ".config", "gh"));
    addFile(path.join(home, ".netrc"));
    addFile(path.join(home, ".git-credentials"));
    addFile(path.join(home, ".npmrc"));
    addFile(path.join(home, ".pypirc"));
    addFile(path.join(home, ".docker", "config.json"));
  }
  return { dirs, files };
}

function cwdSane(cwd: string | undefined): boolean {
  return Boolean(cwd && String(cwd).trim());
}

function sandboxPathEnv(): string {
  const value = String(process.env.PATH || "").trim();
  return value || "/usr/local/bin:/usr/bin:/bin";
}

function buildBwrapArgv(opts: SandboxArgvOptions): SandboxArgvResult {
  const cwd = path.resolve(opts.cwd || ".");
  const home = resolveHome(opts);
  const argv: string[] = ["bwrap", "--die-with-parent", "--ro-bind", "/", "/"];

  if (opts.mode === "workspace-write") {
    argv.push("--bind", cwd, cwd);
    for (const extra of opts.extraWritablePaths || []) {
      const resolved = resolveWritablePath(extra, cwd, home);
      if (resolved) argv.push("--bind", resolved, resolved);
    }
  }

  argv.push("--tmpfs", "/tmp", "--dev", "/dev", "--proc", "/proc");

  const masks = collectSensitivePaths(opts, home);
  for (const dir of masks.dirs) argv.push("--tmpfs", dir);
  for (const file of masks.files) argv.push("--ro-bind", "/dev/null", file);

  // Clear inherited bridge tokens/URLs from agent-spawned sandboxed commands.
  argv.push("--clearenv", "--setenv", "PATH", sandboxPathEnv());
  if (home) argv.push("--setenv", "HOME", home);
  if (process.env.TERM) argv.push("--setenv", "TERM", String(process.env.TERM));

  if (opts.network === "off") argv.push("--unshare-net");
  else argv.push("--share-net");

  argv.push("--", "/bin/bash", "-lc", opts.command);

  const env: Record<string, string> = {
    PI_NOOK_SANDBOX: "1",
    PI_NOOK_SANDBOX_MODE: opts.mode,
    PI_NOOK_SANDBOX_NETWORK: opts.network,
  };
  if (home) env.HOME = home;

  return {
    argv,
    env,
    degraded: false,
    reason: `bwrap sandbox (${opts.mode}, network ${opts.network})`,
  };
}

function escapeProfileString(value: string): string {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildSandboxExecArgv(opts: SandboxArgvOptions): SandboxArgvResult {
  const cwd = path.resolve(opts.cwd || ".");
  const home = resolveHome(opts);
  const lines: string[] = [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow signal (target self))",
    "(allow sysctl-read)",
    "(allow file-read*)",
    '(allow file-write* (literal "/dev/null") (subpath "/tmp") (subpath "/private/tmp"))',
  ];

  if (opts.mode === "workspace-write") {
    const writable = [cwd];
    for (const extra of opts.extraWritablePaths || []) {
      const resolved = resolveWritablePath(extra, cwd, home);
      if (resolved) writable.push(resolved);
    }
    const subpaths = writable.map((entry) => `(subpath "${escapeProfileString(entry)}")`).join(" ");
    lines.push(`(allow file-write* ${subpaths})`);
  }

  if (opts.network === "off") lines.push("(deny network*)");
  else lines.push("(allow network*)");

  const masks = collectSensitivePaths(opts, home);
  for (const dir of masks.dirs) {
    lines.push(`(deny file-read* file-write* (subpath "${escapeProfileString(dir)}"))`);
  }
  for (const file of masks.files) {
    lines.push(`(deny file-read* file-write* (literal "${escapeProfileString(file)}"))`);
  }

  const profile = lines.join("\n");
  const env: Record<string, string> = {
    PI_NOOK_SANDBOX: "1",
    PI_NOOK_SANDBOX_MODE: opts.mode,
    PI_NOOK_SANDBOX_NETWORK: opts.network,
  };
  if (home) env.HOME = home;
  const envArgv = ["/usr/bin/env", "-i", `PATH=${sandboxPathEnv()}`];
  if (home) envArgv.push(`HOME=${home}`);
  return {
    argv: ["sandbox-exec", "-p", profile, ...envArgv, "/bin/bash", "-lc", opts.command],
    env,
    degraded: false,
    reason: `sandbox-exec sandbox (${opts.mode}, network ${opts.network})`,
  };
}

export function buildSandboxArgv(opts: SandboxArgvOptions): SandboxArgvResult {
  const backend = opts?.backend || "none";
  if (backend === "none") {
    return {
      argv: [],
      degraded: true,
      reason: `Sandbox backend unavailable: cannot enforce ${opts?.mode || "workspace-write"} sandbox on this platform`,
    };
  }
  if (backend === "bwrap") return buildBwrapArgv(opts);
  if (backend === "sandbox-exec") return buildSandboxExecArgv(opts);
  return {
    argv: [],
    degraded: true,
    reason: `Unknown sandbox backend: ${String(backend)}`,
  };
}
