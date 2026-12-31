import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export interface ProfilePrefs {
  lastSessionPath?: string | null;
  lastWorkspace?: string | null;
  recentWorkspaces?: string[];
}

export interface Prefs {
  windowBounds?: WindowBounds;
  lastSessionPath?: string | null;
  lastWorkspace?: string | null;
  recentWorkspaces?: string[];
  piBinary?: string;
  agentDir?: string;
  profiles?: Record<string, ProfilePrefs>;
}

function parseProfilePrefs(raw: unknown): ProfilePrefs | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const entry: ProfilePrefs = {};
  if (typeof value.lastSessionPath === "string" || value.lastSessionPath === null) {
    entry.lastSessionPath = value.lastSessionPath as string | null;
  }
  if (typeof value.lastWorkspace === "string" || value.lastWorkspace === null) {
    entry.lastWorkspace = value.lastWorkspace as string | null;
  }
  if (Array.isArray(value.recentWorkspaces)) {
    entry.recentWorkspaces = value.recentWorkspaces.filter((v: unknown): v is string => typeof v === "string").slice(0, 12);
  }
  return entry;
}

function readRawPrefs(): Record<string, unknown> {
  try {
    const file = prefsFile();
    if (!existsSync(file)) return {};
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

export function prefsFile(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
  return path.join(base, "pi-nook", "prefs.json");
}

export function loadPrefs(): Prefs {
  try {
    const file = prefsFile();
    if (!existsSync(file)) return {};
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object") return {};
    const prefs: Prefs = {};
    if (raw.windowBounds && typeof raw.windowBounds === "object") {
      const b = raw.windowBounds;
      const width = Number(b.width);
      const height = Number(b.height);
      if (Number.isFinite(width) && Number.isFinite(height) && width >= 800 && height >= 500) {
        prefs.windowBounds = {
          width: Math.round(width),
          height: Math.round(height),
          x: Number.isFinite(Number(b.x)) ? Math.round(Number(b.x)) : undefined,
          y: Number.isFinite(Number(b.y)) ? Math.round(Number(b.y)) : undefined,
          maximized: Boolean(b.maximized),
        };
      }
    }
    if (typeof raw.lastSessionPath === "string" || raw.lastSessionPath === null) {
      prefs.lastSessionPath = raw.lastSessionPath;
    }
    if (typeof raw.lastWorkspace === "string") prefs.lastWorkspace = raw.lastWorkspace;
    if (Array.isArray(raw.recentWorkspaces)) {
      prefs.recentWorkspaces = raw.recentWorkspaces.filter((v: unknown): v is string => typeof v === "string").slice(0, 12);
    }
    if (typeof raw.piBinary === "string") prefs.piBinary = raw.piBinary;
    if (typeof raw.agentDir === "string") prefs.agentDir = raw.agentDir;
    if (raw.profiles && typeof raw.profiles === "object" && !Array.isArray(raw.profiles)) {
      const profiles: Record<string, ProfilePrefs> = {};
      for (const [id, entryRaw] of Object.entries(raw.profiles)) {
        if (!id || typeof id !== "string") continue;
        const entry = parseProfilePrefs(entryRaw);
        if (entry) profiles[id] = entry;
      }
      if (Object.keys(profiles).length > 0) prefs.profiles = profiles;
    }
    return prefs;
  } catch {
    return {};
  }
}

export function savePrefs(prefs: Prefs): Prefs {
  const merged = { ...loadPrefs(), ...prefs };
  try {
    const file = prefsFile();
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    renameSync(tmp, file);
  } catch (error) {
    process.stderr.write(`[prefs] save failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return merged;
}

export function updatePrefs(patch: Partial<Prefs>): Prefs {
  return savePrefs(patch);
}

/**
 * Per-profile app prefs: global fields (window bounds, pi binary, base agent
 * dir) plus the profile's own session/workspace state. The default profile
 * falls back to the legacy top-level fields when it has no profile entry.
 */
export function loadProfilePrefs(profileId: string): Prefs {
  const id = String(profileId || "default") || "default";
  const global = loadPrefs();
  const overlay = global.profiles?.[id];
  const result: Prefs = { ...global };
  delete result.profiles;
  if (id !== "default") {
    delete result.lastSessionPath;
    delete result.lastWorkspace;
    delete result.recentWorkspaces;
  }
  if (overlay) {
    if (overlay.lastSessionPath !== undefined) result.lastSessionPath = overlay.lastSessionPath;
    if (overlay.lastWorkspace !== undefined) result.lastWorkspace = overlay.lastWorkspace;
    if (overlay.recentWorkspaces !== undefined) result.recentWorkspaces = overlay.recentWorkspaces;
  }
  return result;
}

export function updateProfilePrefs(
  profileId: string,
  patch: Partial<Pick<Prefs, "lastSessionPath" | "lastWorkspace" | "recentWorkspaces">>,
): Prefs {
  const id = String(profileId || "default") || "default";
  const current = loadPrefs();
  const profiles: Record<string, ProfilePrefs> = { ...(current.profiles || {}) };
  const entry: ProfilePrefs = { ...(profiles[id] || {}) };
  if (patch.lastSessionPath !== undefined) entry.lastSessionPath = patch.lastSessionPath;
  if (patch.lastWorkspace !== undefined) entry.lastWorkspace = patch.lastWorkspace;
  if (patch.recentWorkspaces !== undefined) entry.recentWorkspaces = patch.recentWorkspaces.slice(0, 12);
  profiles[id] = entry;
  const next: Partial<Prefs> = { profiles };
  // Keep the legacy top-level default profile fields in sync so global readers
  // (window bounds, doctor cwd) still see the default profile's last state.
  if (id === "default") {
    if (patch.lastSessionPath !== undefined) next.lastSessionPath = patch.lastSessionPath;
    if (patch.lastWorkspace !== undefined) next.lastWorkspace = patch.lastWorkspace;
    if (patch.recentWorkspaces !== undefined) next.recentWorkspaces = patch.recentWorkspaces.slice(0, 12);
  }
  try {
    const raw = readRawPrefs();
    const merged = { ...current, ...raw, ...next, profiles };
    const file = prefsFile();
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    renameSync(tmp, file);
  } catch (error) {
    process.stderr.write(`[prefs] save failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return loadProfilePrefs(id);
}
