import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isPlainRecord, readJsonStore } from "./safe-json-store.ts";

export interface PathPrefs {
  piBinary?: string;
  agentDir?: string;
}

export function piNookConfigDir(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
  return path.join(base, "pi-nook");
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
