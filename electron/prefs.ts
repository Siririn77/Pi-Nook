import { homedir } from "node:os";
import path from "node:path";
import { isPlainRecord, readJsonStore, withFileLockSync, writeTextAtomic } from "./safe-json-store.ts";
import { resolvePiNookConfigRoot } from "./config-root.ts";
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

export interface WindowWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

function isValidWorkArea(area: unknown): area is WindowWorkArea {
  if (!area || typeof area !== "object") return false;
  const value = area as Record<string, unknown>;
  return (
    typeof value.x === "number" && Number.isFinite(value.x) &&
    typeof value.y === "number" && Number.isFinite(value.y) &&
    typeof value.width === "number" && Number.isFinite(value.width) && value.width > 0 &&
    typeof value.height === "number" && Number.isFinite(value.height) && value.height > 0
  );
}

/**
 * Keep restored window bounds usable across display layout changes.
 *
 * If the saved rectangle still has a meaningful visible intersection with a
 * display work area, it is clamped inside that work area (and resized down if
 * it is larger than the display). If no display intersects meaningfully (e.g.
 * a secondary monitor was disconnected), the window is centered on the primary
 * display. Without display data the position is dropped so the OS can center.
 */
export function clampWindowBoundsToDisplays(
  bounds: WindowBounds | undefined,
  workAreas: WindowWorkArea[],
  primaryWorkArea?: WindowWorkArea | null,
): WindowBounds | undefined {
  if (!bounds) return undefined;
  const width = Number.isFinite(bounds.width) ? Math.max(1, Math.round(bounds.width)) : bounds.width;
  const height = Number.isFinite(bounds.height) ? Math.max(1, Math.round(bounds.height)) : bounds.height;
  const maximized = bounds.maximized !== undefined ? { maximized: bounds.maximized } : {};
  const areas = (Array.isArray(workAreas) ? workAreas : []).filter(isValidWorkArea);
  const hasPosition = typeof bounds.x === "number" && Number.isFinite(bounds.x) && typeof bounds.y === "number" && Number.isFinite(bounds.y);
  if (!hasPosition || areas.length === 0) {
    return { width, height, ...maximized };
  }
  const savedX = Math.round(bounds.x as number);
  const savedY = Math.round(bounds.y as number);
  let bestArea: WindowWorkArea | null = null;
  let bestOverlap = 0;
  for (const area of areas) {
    const overlapWidth = Math.max(0, Math.min(savedX + width, area.x + area.width) - Math.max(savedX, area.x));
    const overlapHeight = Math.max(0, Math.min(savedY + height, area.y + area.height) - Math.max(savedY, area.y));
    const meaningful = overlapWidth >= Math.min(120, width) && overlapHeight >= Math.min(80, height);
    if (!meaningful) continue;
    const overlapArea = overlapWidth * overlapHeight;
    if (!bestArea || overlapArea > bestOverlap) {
      bestArea = area;
      bestOverlap = overlapArea;
    }
  }
  const primary = isValidWorkArea(primaryWorkArea) ? primaryWorkArea : areas[0];
  if (!bestArea) {
    const nextWidth = Math.min(width, primary.width);
    const nextHeight = Math.min(height, primary.height);
    return {
      width: nextWidth,
      height: nextHeight,
      x: primary.x + Math.max(0, Math.round((primary.width - nextWidth) / 2)),
      y: primary.y + Math.max(0, Math.round((primary.height - nextHeight) / 2)),
      ...maximized,
    };
  }
  const nextWidth = Math.min(width, bestArea.width);
  const nextHeight = Math.min(height, bestArea.height);
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  return {
    width: nextWidth,
    height: nextHeight,
    x: clamp(savedX, bestArea.x, Math.max(bestArea.x, bestArea.x + bestArea.width - nextWidth)),
    y: clamp(savedY, bestArea.y, Math.max(bestArea.y, bestArea.y + bestArea.height - nextHeight)),
    ...maximized,
  };
}

export interface ProfilePrefs {
  lastSessionPath?: string | null;
  lastWorkspace?: string | null;
  recentWorkspaces?: string[];
  themeId?: string;
}

export const PREFS_MAX_FILE_BYTES = 1024 * 1024;

export interface UpdatesPrefs {
  autoCheck?: boolean;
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
  updates?: UpdatesPrefs;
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
    const result = readJsonStore(file, { maxBytes: PREFS_MAX_FILE_BYTES, validate: isPlainRecord });
    if (result.status === "ok") return result.raw as Record<string, unknown>;
    return {};
  } catch {
    return {};
  }
}

/**
 * Migrate a valid legacy global `ui.themeId` into `profiles.default.themeId`
 * and never persist `themeId` in the shared global ui block.
 */
function migrateLegacyThemeId(out: Record<string, unknown>): void {
  if (!isPlainRecord(out.ui)) return;
  const rawUi = out.ui;
  const legacy = isValidUiThemeId(rawUi.themeId) ? rawUi.themeId : undefined;
  if (legacy) {
    const profiles = isPlainRecord(out.profiles) ? { ...out.profiles } : {};
    const existingDefault = isPlainRecord(profiles.default) ? { ...profiles.default } : {};
    if (!isValidUiThemeId(existingDefault.themeId)) {
      existingDefault.themeId = legacy;
      profiles.default = existingDefault;
      out.profiles = profiles;
    }
  }
  const nextUi: Record<string, unknown> = { ...rawUi };
  delete nextUi.themeId;
  out.ui = nextUi;
}

function writePrefsAtomic(data: Record<string, unknown>): void {
  const out: Record<string, unknown> = { ...data };
  migrateLegacyThemeId(out);
  writeTextAtomic(prefsFile(), `${JSON.stringify(out, null, 2)}\n`, {
    mode: 0o600,
    dirMode: 0o700,
    chmodDir: true,
  });
}

function mergeKnownPrefs(raw: Record<string, unknown>, merged: Prefs): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw, ...(merged as Record<string, unknown>) };
  if (merged.help === undefined) delete out.help;
  if (merged.updates && isPlainRecord(merged.updates)) {
    const rawUpdates = isPlainRecord(raw.updates) ? raw.updates : {};
    out.updates = { ...rawUpdates, ...(merged.updates as Record<string, unknown>) };
  }
  if (merged.ui && typeof merged.ui === "object" && !Array.isArray(merged.ui)) {
    const rawUi = isPlainRecord(raw.ui) ? raw.ui : {};
    const nextUi: Record<string, unknown> = { ...rawUi, ...(merged.ui as Record<string, unknown>) };
    // writePrefsAtomic migrates a valid legacy themeId into profiles.default.themeId
    // before stripping it from the shared global ui block.
    out.ui = nextUi;
  }
  if (merged.profiles && typeof merged.profiles === "object" && !Array.isArray(merged.profiles)) {
    const rawProfiles = isPlainRecord(raw.profiles) ? raw.profiles : {};
    const nextProfiles: Record<string, unknown> = { ...rawProfiles };
    for (const [id, entry] of Object.entries(merged.profiles)) {
      const rawEntry = isPlainRecord(rawProfiles[id]) ? (rawProfiles[id] as Record<string, unknown>) : {};
      nextProfiles[id] = { ...rawEntry, ...(entry as Record<string, unknown>) };
    }
    out.profiles = nextProfiles;
  }
  return out;
}

export function prefsFile(): string {
  return path.join(resolvePiNookConfigRoot(), "prefs.json");
}

export function loadPrefs(): Prefs {
  try {
    const file = prefsFile();
    const result = readJsonStore(file, { maxBytes: PREFS_MAX_FILE_BYTES, validate: isPlainRecord });
    if (result.status !== "ok") return {};
    const raw = result.raw as Record<string, any>;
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
    if (isPlainRecord(raw.updates) && typeof raw.updates.autoCheck === "boolean") {
      prefs.updates = { autoCheck: raw.updates.autoCheck };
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
    // Legacy global ui.themeId: expose it as the default profile's theme and
    // remove it from the shared ui block so named profiles stay isolated.
    const legacyThemeId = isPlainRecord(raw.ui) && isValidUiThemeId(raw.ui.themeId) ? raw.ui.themeId : undefined;
    if (legacyThemeId) {
      const profiles: Record<string, ProfilePrefs> = { ...(prefs.profiles || {}) };
      const defaultEntry: ProfilePrefs = { ...(profiles.default || {}) };
      if (!isValidUiThemeId(defaultEntry.themeId)) defaultEntry.themeId = legacyThemeId;
      profiles.default = defaultEntry;
      prefs.profiles = profiles;
      if (prefs.ui) {
        const ui = { ...prefs.ui };
        delete ui.themeId;
        prefs.ui = ui;
      }
    }
    return prefs;
  } catch {
    return {};
  }
}

export function savePrefs(prefs: Prefs): Prefs {
  return withFileLockSync(prefsFile(), () => {
    const raw = readRawPrefs();
    const merged = { ...loadPrefs(), ...prefs };
    if (merged.ui && typeof merged.ui === "object" && !Array.isArray(merged.ui)) {
      merged.ui = normalizeUiPrefs(merged.ui);
    }
    if (merged.help && typeof merged.help === "object" && !Array.isArray(merged.help)) {
      const help = normalizeHelpState(merged.help);
      if (Object.keys(help).length > 0) merged.help = help;
      else delete merged.help;
    }
    writePrefsAtomic(mergeKnownPrefs(raw, merged));
    return merged;
  });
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
  return withFileLockSync(prefsFile(), () => {
    const raw = readRawPrefs();
    const next = applyHelpStatePatch(normalizeHelpState(raw.help), patch);
    const merged: Record<string, unknown> = { ...raw };
    if (Object.keys(next).length > 0) merged.help = next;
    else delete merged.help;
    writePrefsAtomic(merged);
    return next;
  });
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
  return withFileLockSync(prefsFile(), () => {
    const raw = readRawPrefs();
    const next: Record<string, unknown> = { ...raw };
    const { themeId, ide, ...rest } = patch;
    const restKeys = Object.keys(rest);
    if (restKeys.length > 0 || ide !== undefined) {
      const currentUi = normalizeUiPrefs(raw.ui);
      const nextUi: UiPrefs = { ...currentUi, ...rest };
      if (ide !== undefined) nextUi.ide = { ...currentUi.ide, ...ide };
      // themeId is per-profile; never persist it in the shared global ui block
      // (writePrefsAtomic migrates a legacy value into profiles.default first).
      const globalUi: Record<string, unknown> = { ...(isPlainRecord(raw.ui) ? raw.ui : {}), ...(nextUi as Record<string, unknown>) };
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
  });
}

export function updateProfilePrefs(
  profileId: string,
  patch: Partial<Pick<Prefs, "lastSessionPath" | "lastWorkspace" | "recentWorkspaces">> & { themeId?: string },
): Prefs {
  const id = String(profileId || "default") || "default";
  if (patch?.themeId !== undefined && !isValidUiThemeId(patch.themeId)) {
    throw new Error(`Invalid themeId: ${String(patch.themeId)}`);
  }
  return withFileLockSync(prefsFile(), () => {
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
    if (patch.recentWorkspaces !== undefined) {
      if (!Array.isArray(patch.recentWorkspaces)) throw new Error("recentWorkspaces must be an array");
      entry.recentWorkspaces = patch.recentWorkspaces.slice(0, 12);
    }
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
    return loadProfilePrefs(id);
  });
}

/** Remove a named profile's per-profile prefs entry after profile deletion (never the default profile). */
export function deleteProfilePrefs(profileId: string): boolean {
  const id = String(profileId || "").trim();
  if (!id || id === "default") return false;
  return withFileLockSync(prefsFile(), () => {
    const raw = readRawPrefs();
    if (!isPlainRecord(raw.profiles) || !Object.prototype.hasOwnProperty.call(raw.profiles, id)) return false;
    const profiles: Record<string, unknown> = { ...(raw.profiles as Record<string, unknown>) };
    delete profiles[id];
    const next: Record<string, unknown> = { ...raw };
    if (Object.keys(profiles).length === 0) delete next.profiles;
    else next.profiles = profiles;
    writePrefsAtomic(next);
    return true;
  });
}
