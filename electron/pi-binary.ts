import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface PathPrefs {
  piBinary?: string;
  agentDir?: string;
}

export function resolveAgentDir(prefs?: PathPrefs): string {
  return process.env.PI_CODING_AGENT_DIR || prefs?.agentDir || path.join(homedir(), ".pi", "agent");
}

export function resolveSessionRoot(agentDir: string): string {
  if (process.env.PI_CODING_AGENT_SESSION_DIR) return process.env.PI_CODING_AGENT_SESSION_DIR;
  const settingsFile = path.join(agentDir, "settings.json");
  try {
    if (existsSync(settingsFile)) {
      const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
      if (typeof settings?.sessionDir === "string" && settings.sessionDir.trim()) {
        return path.resolve(agentDir, settings.sessionDir);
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
