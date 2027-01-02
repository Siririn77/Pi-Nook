import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPlainRecord, readJsonStore } from "./safe-json-store.ts";
import { resolvePiNookConfigRoot } from "./config-root.ts";

export interface PathPrefs {
  piBinary?: string;
  agentDir?: string;
}

export { resolvePiNookConfigRoot } from "./config-root.ts";

export { resolveServiceConfigRoot } from "./config-root.ts";

/**
 * Stable Pi Nook app config root (the `pi-nook` directory).
 *
 * Resolution order: PI_NOOK_CONFIG_DIR > XDG_CONFIG_HOME/pi-nook > ~/.config/pi-nook.
 * This must never be derived from the agent directory: PI_NOOK_AGENT_DIR or
 * prefs.agentDir may point anywhere (e.g. a project folder), and redirecting
 * the config root would relocate stores and make startup cleanup touch an
 * arbitrary `<parent>/updates` sibling.
 */
export function resolveConfigRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolvePiNookConfigRoot(env);
}

export function piNookConfigDir(): string {
  return resolveConfigRoot();
}

export function defaultPiNookAgentDir(): string {
  return path.join(piNookConfigDir(), "agent");
}

export function resolveAgentDir(prefs?: PathPrefs): string {
  // Pi Nook keeps its own agent directory; legacy Pi paths (PI_CODING_AGENT_DIR / ~/.pi/agent)
  // are used only as an explicit migration source.
  return process.env.PI_NOOK_AGENT_DIR || prefs?.agentDir || defaultPiNookAgentDir();
}

export function resolveSessionRoot(agentDir: string): string {
  if (process.env.PI_NOOK_SESSION_DIR) return process.env.PI_NOOK_SESSION_DIR;
  const settingsFile = path.join(agentDir, "settings.json");
  try {
    // Bounded, BOM-tolerant read; never quarantine from a read-only resolver.
    const result = readJsonStore(settingsFile, {
      maxBytes: 2 * 1024 * 1024,
      validate: isPlainRecord,
      quarantine: false,
    });
    if (result.status === "ok" && isPlainRecord(result.raw)) {
      const sessionDir = result.raw.sessionDir;
      if (typeof sessionDir === "string" && sessionDir.trim()) {
        return path.resolve(agentDir, sessionDir);
      }
    }
  } catch {
    // ignore malformed settings
  }
  return path.join(agentDir, "sessions");
}

function isExecutable(file: string): boolean {
  try {
    if (!existsSync(file)) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface LaunchOpenRequest {
  kind: "workspace" | "file";
  path: string;
  workspaceRoot: string;
  filePath?: string;
}

export interface LaunchOpenOptions {
  cwd?: string;
  platform?: NodeJS.Platform;
  skipPaths?: string[];
  exists?: (candidate: string) => boolean;
  isDirectory?: (candidate: string) => boolean;
}

function normalizeForCompare(candidate: string, platform: NodeJS.Platform, pathApi: typeof path.posix | typeof path.win32): string {
  let resolved = pathApi.resolve(candidate);
  try {
    resolved = pathApi.normalize(resolved);
  } catch {
    // keep resolved value
  }
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pathFromLaunchArg(raw: string): string | null {
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return raw;
  // Windows drive paths (C:\...) look like a scheme but are plain paths.
  if (/^[a-zA-Z]:[\\/]/.test(raw)) return raw;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "file:") {
    try {
      return fileURLToPath(url);
    } catch {
      return null;
    }
  }
  if (url.protocol === "pi-nook:" || url.protocol === "pinook:" || url.protocol === "nook:") {
    const queryPath = url.searchParams.get("path") || url.searchParams.get("file") || url.searchParams.get("workspace") || "";
    if (queryPath.trim()) return queryPath.trim();
    try {
      const decoded = decodeURIComponent(url.pathname || "");
      return decoded.trim() ? decoded.trim() : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Parse OS launch/deep-link arguments into a safe workspace/file open request.
 * Electron/Chromium switches and the executable/app path are ignored, and
 * relative paths resolve against `cwd` (second-instance working directory).
 */
export function parseLaunchOpenRequest(argv: readonly string[], options: LaunchOpenOptions = {}): LaunchOpenRequest | null {
  const platform = options.platform || process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const cwd = options.cwd || process.cwd();
  const exists = options.exists || ((candidate: string) => {
    try {
      return existsSync(candidate);
    } catch {
      return false;
    }
  });
  const isDirectory = options.isDirectory || ((candidate: string) => {
    try {
      return existsSync(candidate) && statSync(candidate).isDirectory();
    } catch {
      return false;
    }
  });
  const skip = new Set(
    (options.skipPaths || [])
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .map((value) => normalizeForCompare(value, platform, pathApi)),
  );
  let afterDoubleDash = false;
  for (const rawArg of argv) {
    if (typeof rawArg !== "string") continue;
    const arg = rawArg.trim();
    if (!arg) continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) continue;
    const target = pathFromLaunchArg(arg);
    if (!target || target.includes("\0")) continue;
    let absolute: string;
    try {
      absolute = pathApi.isAbsolute(target) ? pathApi.normalize(target) : pathApi.resolve(cwd, target);
    } catch {
      continue;
    }
    if (skip.has(normalizeForCompare(absolute, platform, pathApi))) continue;
    if (!exists(absolute)) continue;
    if (isDirectory(absolute)) {
      return { kind: "workspace", path: absolute, workspaceRoot: absolute };
    }
    return {
      kind: "file",
      path: absolute,
      workspaceRoot: pathApi.dirname(absolute),
      filePath: pathApi.basename(absolute),
    };
  }
  return null;
}

export function resolvePiBinary(prefs?: PathPrefs): string {
  const agentDir = resolveAgentDir(prefs);
  const candidates = [
    prefs?.piBinary,
    process.env.PI_DESKTOP_PI_BINARY,
    path.join(agentDir, "bin", "pi"),
    path.join(homedir(), ".local", "bin", "pi"),
  ].filter((value): value is string => Boolean(value && value.trim()));
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate;
  }
  // Fall back to PATH lookup by spawn.
  return "pi";
}
