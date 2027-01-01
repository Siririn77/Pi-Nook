import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  isValidUiThemeId,
  normalizeUiPrefs,
  parseUiPrefsPatch,
  type UiPrefs,
} from "../src/lib/settings-registry.ts";
import {
  applyHelpStatePatch,
  normalizeHelpState,
  type HelpState,
} from "../src/lib/help-content.ts";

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
  themeId?: string;
}

export interface Prefs {
  windowBounds?: WindowBounds;
  lastSessionPath?: string | null;
  lastWorkspace?: string | null;
  recentWorkspaces?: string[];
  piBinary?: string;
  agentDir?: string;
  ui?: Partial<UiPrefs>;
  help?: HelpState;
  profiles?: Record<string, ProfilePrefs>;
}

function parseProfilePrefs(raw: unknown): ProfilePrefs | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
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
  if (isValidUiThemeId(value.themeId)) {
    entry.themeId = value.themeId;
  }
  return entry;
}

function readRawPrefs(): Record<string, unknown> {
  try {
    const file = prefsFile();
    if (!existsSync(file)) return {};
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writePrefsAtomic(data: Record<string, unknown>): void {
  const file = prefsFile();
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // best effort chmod
    }
    renameSync(tmp, file);
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw error;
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
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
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
    if (raw.ui && typeof raw.ui === "object" && !Array.isArray(raw.ui)) {
      prefs.ui = normalizeUiPrefs(raw.ui);
    }
    if (raw.help && typeof raw.help === "object" && !Array.isArray(raw.help)) {
      const help = normalizeHelpState(raw.help);
      if (Object.keys(help).length > 0) prefs.help = help;
    }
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
  if (merged.ui && typeof merged.ui === "object" && !Array.isArray(merged.ui)) {
    merged.ui = normalizeUiPrefs(merged.ui);
  }
  if (merged.help && typeof merged.help === "object" && !Array.isArray(merged.help)) {
    const help = normalizeHelpState(merged.help);
    if (Object.keys(help).length > 0) merged.help = help;
    else delete merged.help;
  }
  try {
    writePrefsAtomic(merged as Record<string, unknown>);
  } catch (error) {
    process.stderr.write(`[prefs] save failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return merged;
}

export function loadHelpState(): HelpState {
  return normalizeHelpState(loadPrefs().help);
}

/**
 * Apply a validated help-state patch globally (prefs.json `help` block).
 * Preserves every other preference key, writes atomically with 0600 and
 * throws on malformed patches without touching the file.
 */
export function updateHelpState(patch: unknown): HelpState {
  const raw = readRawPrefs();
  const next = applyHelpStatePatch(normalizeHelpState(raw.help), patch);
  const merged: Record<string, unknown> = { ...raw };
  if (Object.keys(next).length > 0) merged.help = next;
  else delete merged.help;
  writePrefsAtomic(merged);
  return next;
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
  if (global.ui !== undefined || overlay?.themeId !== undefined) {
    const ui = normalizeUiPrefs(global.ui);
    if (overlay?.themeId) ui.themeId = overlay.themeId;
    result.ui = ui;
  }
  return result;
}

export function loadUiPrefs(profileId: string): UiPrefs {
  const id = String(profileId || "default") || "default";
  const prefs = loadPrefs();
  const ui = normalizeUiPrefs(prefs.ui);
  const themeId = prefs.profiles?.[id]?.themeId;
  if (themeId) ui.themeId = themeId;
  return ui;
}

export function updateUiPrefs(profileId: string, patchUnknown: unknown): UiPrefs {
  const id = String(profileId || "default") || "default";
  const patch = parseUiPrefsPatch(patchUnknown);
  const raw = readRawPrefs();
  const next: Record<string, unknown> = { ...raw };
  const { themeId, ide, ...rest } = patch;
  const restKeys = Object.keys(rest);
  if (restKeys.length > 0 || ide !== undefined) {
    const currentUi = normalizeUiPrefs(raw.ui);
    const nextUi: UiPrefs = { ...currentUi, ...rest };
    if (ide !== undefined) nextUi.ide = { ...currentUi.ide, ...ide };
    // themeId is per-profile; never persist it in the shared global ui block.
    const globalUi: Partial<UiPrefs> = { ...nextUi };
    delete globalUi.themeId;
    next.ui = globalUi;
  }
  if (themeId !== undefined) {
    const currentProfiles =
      next.profiles && typeof next.profiles === "object" && !Array.isArray(next.profiles)
        ? (next.profiles as Record<string, unknown>)
        : {};
    const profiles: Record<string, unknown> = { ...currentProfiles };
    const existing = profiles[id];
    const entry: Record<string, unknown> =
      existing && typeof existing === "object" && !Array.isArray(existing)
        ? { ...(existing as Record<string, unknown>) }
        : {};
    entry.themeId = themeId;
    profiles[id] = entry;
    next.profiles = profiles;
  }
  if (restKeys.length > 0 || ide !== undefined || themeId !== undefined) {
    writePrefsAtomic(next);
  }
  return loadUiPrefs(id);
}

export function updateProfilePrefs(
  profileId: string,
  patch: Partial<Pick<Prefs, "lastSessionPath" | "lastWorkspace" | "recentWorkspaces">> & { themeId?: string },
): Prefs {
  const id = String(profileId || "default") || "default";
  if (patch?.themeId !== undefined && !isValidUiThemeId(patch.themeId)) {
    throw new Error(`Invalid themeId: ${String(patch.themeId)}`);
  }
  try {
    const raw = readRawPrefs();
    const currentProfiles =
      raw.profiles && typeof raw.profiles === "object" && !Array.isArray(raw.profiles)
        ? (raw.profiles as Record<string, unknown>)
        : {};
    const profiles: Record<string, unknown> = { ...currentProfiles };
    const existing = profiles[id];
    const entry: Record<string, unknown> =
      existing && typeof existing === "object" && !Array.isArray(existing)
        ? { ...(existing as Record<string, unknown>) }
        : {};
    if (patch.lastSessionPath !== undefined) entry.lastSessionPath = patch.lastSessionPath;
    if (patch.lastWorkspace !== undefined) entry.lastWorkspace = patch.lastWorkspace;
    if (patch.recentWorkspaces !== undefined) entry.recentWorkspaces = patch.recentWorkspaces.slice(0, 12);
    if (patch.themeId !== undefined) entry.themeId = patch.themeId;
    profiles[id] = entry;
    const merged: Record<string, unknown> = { ...raw, profiles };
    // Keep the legacy top-level default profile fields in sync so global readers
    // (window bounds, doctor cwd) still see the default profile's last state.
    if (id === "default") {
      if (patch.lastSessionPath !== undefined) merged.lastSessionPath = patch.lastSessionPath;
      if (patch.lastWorkspace !== undefined) merged.lastWorkspace = patch.lastWorkspace;
      if (patch.recentWorkspaces !== undefined) merged.recentWorkspaces = patch.recentWorkspaces.slice(0, 12);
    }
    writePrefsAtomic(merged);
  } catch (error) {
    process.stderr.write(`[prefs] save failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return loadProfilePrefs(id);
}
