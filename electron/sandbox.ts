/**
 * Sandbox detection and launch spec for Pi Nook (Linux bwrap, macOS sandbox-exec).
 *
 * No Electron imports: node built-ins only, safe to unit test via jiti.
 */
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { derivePiNookConfigRoot } from "../agent/extensions/ui/permission-policy.ts";
import type { SandboxStatus } from "../agent/extensions/ui/permission-policy.ts";
import {
  collectSandboxMaskPaths,
  isInsideOrEqual,
} from "../agent/extensions/ui/sandbox-masks.ts";

export type { SandboxStatus } from "../agent/extensions/ui/permission-policy.ts";

export interface DetectSandboxOptions {
  platform?: string;
  pathEnv?: string;
  isExecutable?: (candidate: string) => boolean;
  /** Directories whose contents are untrusted (workspace, extra writable, agent/config roots). */
  excludedRoots?: string[];
}

export interface SandboxArgvOptions {
  backend: "bwrap" | "sandbox-exec" | "none";
  mode: "read-only" | "workspace-write";
  network: "off" | "on";
  cwd: string;
  extraWritablePaths: string[];
  command: string;
  /** Absolute trusted backend executable (from SandboxStatus.executable). */
  executable?: string;
  agentDir?: string;
  configRoot?: string;
  homeDir?: string;
  /** When true, a truncated workspace secret scan degrades/denies instead of warning only. */
  failClosed?: boolean;
}

export interface SandboxArgvResult {
  argv: string[];
  env?: Record<string, string>;
  degraded?: boolean;
  reason?: string;
  truncated?: boolean;
  warnings?: string[];
}

const DEFAULT_BACKEND_EXECUTABLES: Record<"bwrap" | "sandbox-exec", string> = {
  bwrap: "/usr/bin/bwrap",
  "sandbox-exec": "/usr/bin/sandbox-exec",
};

function realpathOrSelf(candidate: string): string {
  try {
    return realpathSync(candidate);
  } catch {
    return candidate;
  }
}

function isDeniedExecutablePath(
  candidate: string,
  roots: Array<string | undefined | null>,
): boolean {
  const value = String(candidate || "").trim();
  if (!value || !path.isAbsolute(value)) return true;
  const resolved = path.normalize(value);
  const real = realpathOrSelf(resolved);
  for (const root of roots) {
    const rawRoot = String(root || "").trim();
    if (!rawRoot) continue;
    const resolvedRoot = path.resolve(rawRoot);
    if (isInsideOrEqual(resolvedRoot, resolved) || isInsideOrEqual(resolvedRoot, real)) return true;
    const realRoot = realpathOrSelf(resolvedRoot);
    if (realRoot && (isInsideOrEqual(realRoot, resolved) || isInsideOrEqual(realRoot, real))) return true;
  }
  return false;
}

function sandboxDeniedRoots(opts: SandboxArgvOptions): string[] {
  const cwd = path.resolve(opts.cwd || ".");
  const home = resolveHome(opts);
  const roots: string[] = [cwd];
  for (const extra of opts.extraWritablePaths || []) {
    const resolved = resolveWritablePath(extra, cwd, home);
    if (resolved) roots.push(resolved);
  }
  if (opts.agentDir) roots.push(path.resolve(opts.agentDir));
  const configRoot = opts.configRoot ? path.resolve(opts.configRoot) : derivePiNookConfigRoot(opts.agentDir);
  if (configRoot) roots.push(configRoot);
  return roots;
}

function defaultIsExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutable(
  name: string,
  pathEnv: string,
  isExecutable: (candidate: string) => boolean,
  excludedRoots?: string[],
): string | null {
  const roots = (excludedRoots || []).map((root) => String(root || "").trim()).filter(Boolean);
  const dirs = String(pathEnv || "").split(path.delimiter);
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const candidate = path.resolve(dir, name);
    if (!isExecutable(candidate)) continue;
    if (roots.length > 0 && isDeniedExecutablePath(candidate, roots)) continue;
    return candidate;
  }
  return null;
}

export function detectSandboxStatus(opts?: DetectSandboxOptions): SandboxStatus {
  const platform = String(opts?.platform || process.platform);
  const pathEnv = opts?.pathEnv !== undefined ? opts.pathEnv : process.env.PATH || "";
  const isExecutable = opts?.isExecutable || defaultIsExecutable;
  const excludedRoots = opts?.excludedRoots || [];

  if (platform === "win32") {
    return { platform, backend: "none", available: false, detail: "Windows has no supported sandbox backend" };
  }
  if (platform === "darwin") {
    const candidate = "/usr/bin/sandbox-exec";
    if ((isExecutable(candidate) || existsSync(candidate)) && !isDeniedExecutablePath(candidate, excludedRoots)) {
      return { platform, backend: "sandbox-exec", available: true, detail: "macOS sandbox-exec available", executable: candidate };
    }
    return { platform, backend: "none", available: false, detail: "sandbox-exec not found at /usr/bin/sandbox-exec" };
  }
  if (platform === "linux") {
    const found = findExecutable("bwrap", pathEnv, isExecutable, excludedRoots);
    if (found) {
      return { platform, backend: "bwrap", available: true, detail: `bwrap found at ${found}`, executable: found };
    }
    return {
      platform,
      backend: "none",
      available: false,
      detail: excludedRoots.length > 0 ? "bwrap not found at a trusted PATH location" : "bwrap not found in PATH",
    };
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

function sandboxPathEnv(): string {
  const value = String(process.env.PATH || "").trim();
  return value || "/usr/local/bin:/usr/bin:/bin";
}

function truncationWarnings(truncated: boolean | undefined): string[] | undefined {
  return truncated
    ? ["Workspace secret scan hit its nested entry/depth cap; deep secrets may be unmasked"]
    : undefined;
}

function buildBwrapArgv(opts: SandboxArgvOptions): SandboxArgvResult {
  const cwd = path.resolve(opts.cwd || ".");
  const home = resolveHome(opts);
  const executable = opts.executable || DEFAULT_BACKEND_EXECUTABLES.bwrap;
  const masks = collectSandboxMaskPaths(opts, home);
  const warnings = truncationWarnings(masks.truncated);
  if (masks.truncated && opts.failClosed) {
    return {
      argv: [],
      degraded: true,
      truncated: true,
      reason: `Workspace secret scan truncated; failing closed (bwrap ${opts.mode}, network ${opts.network})`,
      warnings,
    };
  }
  const argv: string[] = [executable, "--die-with-parent", "--ro-bind", "/", "/"];

  if (opts.mode === "workspace-write") {
    argv.push("--bind", cwd, cwd);
    for (const extra of opts.extraWritablePaths || []) {
      const resolved = resolveWritablePath(extra, cwd, home);
      if (resolved) argv.push("--bind", resolved, resolved);
    }
  }

  argv.push("--tmpfs", "/tmp", "--dev", "/dev", "--proc", "/proc");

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

  const truncation = masks.truncated ? "; workspace secret scan truncated" : "";
  return {
    argv,
    env,
    degraded: false,
    reason: `bwrap sandbox (${opts.mode}, network ${opts.network})${truncation}`,
    ...(masks.truncated ? { truncated: true, warnings } : {}),
  };
}

function escapeProfileString(value: string): string {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildSandboxExecArgv(opts: SandboxArgvOptions): SandboxArgvResult {
  const cwd = path.resolve(opts.cwd || ".");
  const home = resolveHome(opts);
  const executable = opts.executable || DEFAULT_BACKEND_EXECUTABLES["sandbox-exec"];
  const masks = collectSandboxMaskPaths(opts, home);
  const warnings = truncationWarnings(masks.truncated);
  if (masks.truncated && opts.failClosed) {
    return {
      argv: [],
      degraded: true,
      truncated: true,
      reason: `Workspace secret scan truncated; failing closed (sandbox-exec ${opts.mode}, network ${opts.network})`,
      warnings,
    };
  }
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
  const truncation = masks.truncated ? "; workspace secret scan truncated" : "";
  return {
    argv: [executable, "-p", profile, ...envArgv, "/bin/bash", "-lc", opts.command],
    env,
    degraded: false,
    reason: `sandbox-exec sandbox (${opts.mode}, network ${opts.network})${truncation}`,
    ...(masks.truncated ? { truncated: true, warnings } : {}),
  };
}

function resolveSandboxExecutable(opts: SandboxArgvOptions, backend: "bwrap" | "sandbox-exec"): { executable?: string; error?: string } {
  const candidate = String(opts?.executable || "").trim() || DEFAULT_BACKEND_EXECUTABLES[backend];
  if (!path.isAbsolute(candidate)) {
    return { error: `Sandbox backend executable is not an absolute path: ${candidate}` };
  }
  const normalized = path.normalize(candidate);
  const deniedRoots = sandboxDeniedRoots(opts);
  if (isDeniedExecutablePath(normalized, deniedRoots)) {
    return { error: `Sandbox backend executable is inside a writable or untrusted path: ${normalized}` };
  }
  return { executable: normalized };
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
  if (backend !== "bwrap" && backend !== "sandbox-exec") {
    return {
      argv: [],
      degraded: true,
      reason: `Unknown sandbox backend: ${String(backend)}`,
    };
  }
  const resolved = resolveSandboxExecutable(opts, backend);
  if (!resolved.executable) {
    return { argv: [], degraded: true, reason: resolved.error || "Sandbox backend executable is unavailable" };
  }
  const safeOpts: SandboxArgvOptions = { ...opts, executable: resolved.executable };
  if (backend === "bwrap") return buildBwrapArgv(safeOpts);
  return buildSandboxExecArgv(safeOpts);
}
