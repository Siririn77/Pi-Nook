/**
 * Sandbox detection and launch spec for Pi Nook (Linux bwrap, macOS sandbox-exec).
 *
 * No Electron imports: node built-ins only, safe to unit test via jiti.
 */
import { accessSync, constants, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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

function collectSensitivePaths(opts: SandboxArgvOptions, home: string): SensitiveMasks {
  const dirs: string[] = [];
  const files: string[] = [];
  const addDir = (candidate: string) => {
    if (!candidate) return;
    const normalized = path.normalize(candidate);
    if (!dirs.includes(normalized) && existsSync(normalized)) dirs.push(normalized);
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
  return {
    argv: ["sandbox-exec", "-p", profile, "/bin/bash", "-lc", opts.command],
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
