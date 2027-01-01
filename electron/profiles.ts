/**
 * Agent Profiles v2 — isolated personas/configs living in sibling profile
 * directories. Canonical protected docs are the runtime memory docs
 * (memory/soul.md, memory/01-user.md) and AGENTS.md; legacy root mirrors
 * (SOUL.md / USER.md / soul.md / 01-user.md) are still read and migrated.
 * Secrets are never cloned into exports/imports; runtime activation inherits
 * missing default auth via a symlink so a fresh profile can run immediately.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveSessionRoot } from "./pi-binary.ts";

export interface NookTheme {
  primary: string;
  secondary: string;
  accent: string;
  eyes: string;
}

export const DEFAULT_NOOK_THEME: NookTheme = {
  primary: "#c4a7ff",
  secondary: "#8fb4ff",
  accent: "#6fd3d0",
  eyes: "#061123",
};

const NOOK_THEME_FIELDS: Array<keyof NookTheme> = ["primary", "secondary", "accent", "eyes"];
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export interface ProfileInfo {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  active: boolean;
  agentDir: string;
  createdAt: string;
  docs: { soul: boolean; user: boolean; agents: boolean };
  hasMemory: boolean;
  sessionCount: number;
  /** Custom Nook palette; absent means the default Nocturne look. */
  nook?: NookTheme;
  nookCustom: boolean;
}

export interface ProfileExport {
  schema: 1;
  exportedAt: string;
  profile: { id: string; name: string; description: string };
  docs: { "SOUL.md": string; "USER.md": string; "AGENTS.md": string };
  nook?: NookTheme;
}

export interface ProfilesState {
  version: 1;
  activeId: string;
}

export interface ProfileMeta {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  nook?: NookTheme;
}

export interface NookPreset {
  id: string;
  name: string;
  theme: NookTheme;
  createdAt: string;
}

export interface NookPresetsState {
  version: 1;
  presets: NookPreset[];
}

export const NOOK_PRESET_LIMIT = 24;

export interface ResolvedProfile {
  id: string;
  name: string;
  agentDir: string;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const NOOK_PRESET_NAME_MAX = 40;
const NOOK_PRESET_ID_RE = /^nook-[a-z0-9][a-z0-9-]{0,47}$/;
const DOC_NAMES = ["SOUL.md", "USER.md", "AGENTS.md"] as const;
const LEGACY_ALIAS: Record<string, string> = { "SOUL.md": "soul.md", "USER.md": "01-user.md", "AGENTS.md": "AGENTS.md" };

import { isPlainRecord, readJsonStore, unknownKeys, withFileLockSync, writeTextAtomic } from "./safe-json-store.ts";

const PROFILES_MAX_JSON_BYTES = 512 * 1024;
const NOOK_PRESET_EXTRA = Symbol("nookPresetExtra");
const NOOK_PRESETS_FILE_EXTRA = Symbol("nookPresetsFileExtra");
const PROFILE_META_EXTRA = Symbol("profileMetaExtra");
const NOOK_PRESET_KEYS = new Set(["id", "name", "theme", "createdAt"]);
const NOOK_PRESETS_FILE_KEYS = new Set(["version", "presets"]);
const PROFILE_META_KEYS = new Set(["id", "name", "description", "createdAt", "nook"]);

function getSymbolExtra(value: unknown, symbol: symbol): Record<string, unknown> | undefined {
  const extra = (value as any)?.[symbol];
  return isPlainRecord(extra) ? extra : undefined;
}

function attachSymbolExtra<T extends object>(target: T, symbol: symbol, extra: Record<string, unknown> | undefined): T {
  if (extra && Object.keys(extra).length > 0) {
    Object.defineProperty(target, symbol, { value: { ...extra }, enumerable: false, configurable: true });
  }
  return target;
}

function configRoot(baseAgentDir: string): string {
  return path.dirname(path.resolve(baseAgentDir));
}

function profilesRoot(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "profiles");
}

function statePath(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "profiles.json");
}

function nookPresetsPath(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "nook-presets.json");
}

function writeAtomic(file: string, content: string): void {
  writeTextAtomic(file, content, { mode: 0o600, dirMode: 0o700, chmodDir: true });
}

function readState(baseAgentDir: string): ProfilesState {
  try {
    const result = readJsonStore(statePath(baseAgentDir), { maxBytes: PROFILES_MAX_JSON_BYTES, validate: isPlainRecord });
    if (result.status !== "ok" || !isPlainRecord(result.raw)) return { version: 1, activeId: "default" };
    const raw = result.raw;
    const activeId = typeof raw.activeId === "string" && ID_RE.test(raw.activeId) ? raw.activeId : "default";
    return { version: 1, activeId };
  } catch {
    return { version: 1, activeId: "default" };
  }
}

function profileDir(baseAgentDir: string, id: string): string {
  if (!ID_RE.test(id)) throw new Error("Invalid profile id (lowercase letters, digits, dash; max 32)");
  const dir = id === "default" ? path.resolve(baseAgentDir) : path.join(profilesRoot(baseAgentDir), id);
  const root = path.resolve(profilesRoot(baseAgentDir));
  const rel = path.relative(root, dir);
  if (id !== "default" && (!rel || rel.startsWith("..") || path.isAbsolute(rel))) throw new Error("Profile path escapes profiles root");
  return dir;
}

export function normalizeNookTheme(input: unknown): NookTheme {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid Nook theme");
  const raw = input as Record<string, unknown>;
  const theme = {} as NookTheme;
  for (const field of NOOK_THEME_FIELDS) {
    const value = raw[field];
    if (typeof value !== "string" || !HEX_COLOR_RE.test(value.trim())) {
      throw new Error(`Invalid Nook theme: ${field} must be a #rrggbb hex color`);
    }
    theme[field] = value.trim().toLowerCase();
  }
  return theme;
}

function readThemeValue(input: unknown): NookTheme | undefined {
  try {
    return normalizeNookTheme(input);
  } catch {
    return undefined;
  }
}

function readNookPresets(baseAgentDir: string): NookPreset[] {
  try {
    const result = readJsonStore(nookPresetsPath(baseAgentDir), {
      maxBytes: PROFILES_MAX_JSON_BYTES,
      validate: (raw) => isPlainRecord(raw) && (raw.presets === undefined || Array.isArray(raw.presets)),
    });
    if (result.status !== "ok" || !isPlainRecord(result.raw)) return [];
    const raw = result.raw;
    const list = Array.isArray(raw.presets) ? raw.presets : [];
    const seen = new Set<string>();
    const presets: NookPreset[] = [];
    for (const item of list) {
      if (presets.length >= NOOK_PRESET_LIMIT) break;
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const id = typeof entry.id === "string" && NOOK_PRESET_ID_RE.test(entry.id) ? entry.id : "";
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      const theme = readThemeValue(entry.theme);
      if (!id || !name || name.length > NOOK_PRESET_NAME_MAX || !theme || seen.has(id)) continue;
      seen.add(id);
      const createdAt = typeof entry.createdAt === "string" && entry.createdAt ? entry.createdAt : new Date(0).toISOString();
      const preset: NookPreset = { id, name, theme, createdAt };
      attachSymbolExtra(preset, NOOK_PRESET_EXTRA, unknownKeys(entry, NOOK_PRESET_KEYS));
      presets.push(preset);
    }
    return attachSymbolExtra(presets, NOOK_PRESETS_FILE_EXTRA, unknownKeys(raw, NOOK_PRESETS_FILE_KEYS));
  } catch {
    return [];
  }
}

function writeNookPresets(baseAgentDir: string, presets: NookPreset[], fileExtra?: Record<string, unknown>): void {
  const extra = fileExtra ?? getSymbolExtra(presets, NOOK_PRESETS_FILE_EXTRA);
  const state = {
    ...(extra || {}),
    version: 1,
    presets: presets.map((preset) => ({
      ...(getSymbolExtra(preset, NOOK_PRESET_EXTRA) || {}),
      id: preset.id,
      name: preset.name,
      theme: preset.theme,
      createdAt: preset.createdAt,
    })),
  };
  writeAtomic(nookPresetsPath(baseAgentDir), `${JSON.stringify(state, null, 2)}\n`);
}

function slugifyPresetName(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return slug || "preset";
}

function uniquePresetId(presets: NookPreset[], name: string): string {
  const base = `nook-${slugifyPresetName(name)}`;
  const used = new Set(presets.map((preset) => preset.id));
  let id = base;
  let suffix = 2;
  while (used.has(id)) id = `${base}-${suffix++}`;
  return id;
}

export function listNookPresets(baseAgentDir: string): NookPreset[] {
  return readNookPresets(baseAgentDir).map((preset) => ({ ...preset, theme: { ...preset.theme } }));
}

export function saveNookPreset(
  baseAgentDir: string,
  input: { name?: unknown; theme?: unknown } = {},
): { preset: NookPreset; presets: NookPreset[] } {
  const rawName = typeof input?.name === "string" ? input.name : "";
  const name = rawName.trim();
  if (!name) throw new Error("Preset name is required");
  if (name.length > NOOK_PRESET_NAME_MAX) throw new Error("Preset name is too long");
  const theme = normalizeNookTheme(input?.theme);
  return withFileLockSync(nookPresetsPath(baseAgentDir), () => {
    const presets = readNookPresets(baseAgentDir);
    const existingIndex = presets.findIndex((preset) => preset.name.toLowerCase() === name.toLowerCase());
    let preset: NookPreset;
    if (existingIndex >= 0) {
      const existing = presets[existingIndex];
      preset = attachSymbolExtra({ id: existing.id, name, theme, createdAt: existing.createdAt }, NOOK_PRESET_EXTRA, getSymbolExtra(existing, NOOK_PRESET_EXTRA));
      presets[existingIndex] = preset;
    } else {
      if (presets.length >= NOOK_PRESET_LIMIT) throw new Error(`Preset limit reached (${NOOK_PRESET_LIMIT})`);
      preset = { id: uniquePresetId(presets, name), name, theme, createdAt: new Date().toISOString() };
      presets.push(preset);
    }
    writeNookPresets(baseAgentDir, presets);
    return {
      preset: { ...preset, theme: { ...preset.theme } },
      presets: presets.map((item) => ({ ...item, theme: { ...item.theme } })),
    };
  });
}

export function deleteNookPreset(baseAgentDir: string, idInput: string): { presets: NookPreset[] } {
  const id = typeof idInput === "string" ? idInput.trim() : "";
  return withFileLockSync(nookPresetsPath(baseAgentDir), () => {
    const presets = readNookPresets(baseAgentDir);
    if (!id || !NOOK_PRESET_ID_RE.test(id)) return { presets };
    const next = attachSymbolExtra(presets.filter((preset) => preset.id !== id), NOOK_PRESETS_FILE_EXTRA, getSymbolExtra(presets, NOOK_PRESETS_FILE_EXTRA));
    if (next.length !== presets.length) writeNookPresets(baseAgentDir, next);
    return { presets: next };
  });
}

function readMeta(agentDir: string, id: string): ProfileMeta {
  try {
    const result = readJsonStore(path.join(agentDir, "profile.json"), { maxBytes: PROFILES_MAX_JSON_BYTES, validate: isPlainRecord });
    if (result.status !== "ok" || !isPlainRecord(result.raw)) {
      return { id, name: id === "default" ? "Default" : id, description: "", createdAt: "" };
    }
    const raw = result.raw;
    const nook = readThemeValue(raw.nook);
    const meta: ProfileMeta = {
      id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
      description: typeof raw.description === "string" ? raw.description : "",
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
      ...(nook ? { nook } : {}),
    };
    return attachSymbolExtra(meta, PROFILE_META_EXTRA, unknownKeys(raw, PROFILE_META_KEYS));
  } catch {
    return { id, name: id === "default" ? "Default" : id, description: "", createdAt: "" };
  }
}

function writeMeta(agentDir: string, meta: ProfileMeta): void {
  const extra = getSymbolExtra(meta, PROFILE_META_EXTRA) || {};
  const payload = {
    ...extra,
    id: meta.id,
    name: meta.name,
    description: meta.description,
    createdAt: meta.createdAt,
    ...(meta.nook ? { nook: meta.nook } : {}),
  };
  writeAtomic(path.join(agentDir, "profile.json"), `${JSON.stringify(payload, null, 2)}\n`);
}

function canonicalDocPath(agentDir: string, canonical: string): string {
  if (canonical === "AGENTS.md") return path.join(agentDir, "AGENTS.md");
  return path.join(agentDir, "memory", LEGACY_ALIAS[canonical] || canonical);
}

function docCandidates(agentDir: string, canonical: string): string[] {
  if (canonical === "AGENTS.md") return [path.join(agentDir, "AGENTS.md")];
  const legacyName = LEGACY_ALIAS[canonical] || canonical;
  return [
    path.join(agentDir, "memory", legacyName),
    path.join(agentDir, legacyName),
    path.join(agentDir, canonical),
  ];
}

function docFile(agentDir: string, canonical: string): string {
  const candidates = docCandidates(agentDir, canonical);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return canonicalDocPath(agentDir, canonical);
}

function readDoc(agentDir: string, canonical: string): string {
  const file = docFile(agentDir, canonical);
  try {
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
}

function writeDoc(agentDir: string, canonical: string, content: string): void {
  writeAtomic(canonicalDocPath(agentDir, canonical), content);
}

/**
 * Create/migrate protected docs in the canonical runtime location. Legacy
 * profile v1 root files are copied into memory/ without deleting originals.
 */
export function ensureProfileDocs(agentDir: string, sourceDir?: string): void {
  const defaults: Record<string, string> = {
    "SOUL.md": "# Soul\n\nStable core of personality and values.\n",
    "USER.md": "# User\n\nPreferences and collaboration notes.\n",
    "AGENTS.md": "# Agent Working Notes\n",
  };
  for (const name of DOC_NAMES) {
    const existing = readDoc(agentDir, name).trim();
    const fromSource = sourceDir && path.resolve(sourceDir) !== path.resolve(agentDir) ? readDoc(sourceDir, name).trim() : "";
    const value = existing || fromSource || defaults[name];
    writeDoc(agentDir, name, value.endsWith("\n") ? value : `${value}\n`);
  }
}

function validIdOrThrow(id: string): string {
  const value = String(id || "").trim();
  if (!ID_RE.test(value)) throw new Error("Invalid profile id (lowercase letters, digits, dash; max 32)");
  return value;
}

function countSessions(agentDir: string): number {
  let root: string;
  try {
    root = resolveSessionRoot(agentDir);
  } catch {
    root = path.join(agentDir, "sessions");
  }
  if (!existsSync(root)) return 0;
  let count = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) count += 1;
      else if (entry.isDirectory() && entry.name !== "swarm" && entry.name !== "node_modules") walk(path.join(dir, entry.name), depth + 1);
    }
  };
  walk(root, 0);
  return count;
}

function removeDestinationSidecars(destDb: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      if (existsSync(`${destDb}${suffix}`)) rmSync(`${destDb}${suffix}`, { force: true });
    } catch {
      // best effort destination cleanup
    }
  }
}

function cloneMemoryDatabase(srcDb: string, destDb: string): void {
  mkdirSync(path.dirname(destDb), { recursive: true, mode: 0o700 });
  removeDestinationSidecars(destDb);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(srcDb);
    const row = db.prepare("PRAGMA integrity_check").get() as any;
    const status = row ? String(Object.values(row)[0] ?? "") : "";
    if (status.toLowerCase() !== "ok") {
      throw new Error(`integrity_check failed: ${status || "unknown"}`);
    }
    const escaped = destDb.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } catch (error) {
    removeDestinationSidecars(destDb);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to clone memory database; source may be corrupted: ${message}`);
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
  try { chmodSync(destDb, 0o600); } catch {}
}

function inheritFile(baseDir: string, destDir: string, name: string, link: boolean): void {
  const src = path.join(baseDir, name);
  const dst = path.join(destDir, name);
  if (existsSync(dst) || !existsSync(src)) return;
  try {
    if (link) {
      try {
        symlinkSync(src, dst, "file");
        return;
      } catch {
        // Fallback to a private copy when symlinks are unavailable.
      }
    }
    copyFileSync(src, dst);
    try { chmodSync(dst, name === "auth.json" || name === "permissions.json" ? 0o600 : 0o644); } catch {}
  } catch {
    // Inheritance is best-effort; the profile can still be configured manually.
  }
}

export function getActiveProfileId(baseAgentDir: string): string {
  const state = readState(baseAgentDir);
  if (state.activeId === "default") return "default";
  try {
    if (existsSync(profileDir(baseAgentDir, state.activeId))) return state.activeId;
  } catch {}
  return "default";
}

export function resolveActiveAgentDir(baseAgentDir: string): string {
  const id = getActiveProfileId(baseAgentDir);
  if (id === "default") return path.resolve(baseAgentDir);
  return profileDir(baseAgentDir, id);
}

export function checkpointsDirForProfile(baseAgentDir: string, idInput: string): string {
  const id = validIdOrThrow(idInput || "default");
  if (id === "default") return path.join(configRoot(baseAgentDir), "checkpoints");
  return path.join(profileDir(baseAgentDir, id), "checkpoints");
}

export function listProfiles(baseAgentDir: string): { profiles: ProfileInfo[]; activeId: string } {
  const activeId = getActiveProfileId(baseAgentDir);
  const ids = new Set<string>(["default"]);
  const root = profilesRoot(baseAgentDir);
  if (existsSync(root)) {
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && ID_RE.test(entry.name)) ids.add(entry.name);
      }
    } catch {}
  }
  const profiles: ProfileInfo[] = [];
  for (const id of [...ids].sort((a, b) => (a === "default" ? -1 : b === "default" ? 1 : a.localeCompare(b)))) {
    let dir: string;
    try { dir = profileDir(baseAgentDir, id); } catch { continue; }
    if (!existsSync(dir)) continue;
    const meta = readMeta(dir, id);
    profiles.push({
      id,
      name: id === "default" && meta.name === "default" ? "Default" : meta.name,
      description: meta.description,
      isDefault: id === "default",
      active: id === activeId,
      agentDir: dir,
      createdAt: meta.createdAt,
      docs: {
        soul: docCandidates(dir, "SOUL.md").some((file) => existsSync(file)),
        user: docCandidates(dir, "USER.md").some((file) => existsSync(file)),
        agents: existsSync(path.join(dir, "AGENTS.md")),
      },
      hasMemory: existsSync(path.join(dir, "memory", "memory.db")),
      sessionCount: countSessions(dir),
      ...(meta.nook ? { nook: { ...meta.nook } } : {}),
      nookCustom: Boolean(meta.nook),
    });
  }
  return { profiles, activeId };
}

export function resolveProfile(baseAgentDir: string, refInput: string): ResolvedProfile {
  const query = String(refInput || "").trim();
  if (!query) throw new Error("Profile reference is required");
  const { profiles } = listProfiles(baseAgentDir);
  const byId = profiles.find((profile) => profile.id === query);
  const match = byId || profiles.find((profile) => profile.id.toLowerCase() === query.toLowerCase() || profile.name.toLowerCase() === query.toLowerCase());
  if (!match) throw new Error(`Unknown profile: ${query}`);
  return { id: match.id, name: match.name, agentDir: match.agentDir };
}

/**
 * Prepare a profile directory for runtime use: canonical docs/migration,
 * sessions/memory dirs, and best-effort inheritance of missing default
 * provider/config files (auth via symlink so no secret bytes are duplicated).
 */
export function prepareProfileRuntime(baseAgentDir: string, idInput: string): string {
  const id = validIdOrThrow(idInput || "default");
  const dir = profileDir(baseAgentDir, id);
  if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  ensureProfileDocs(dir);
  if (id !== "default") {
    const base = path.resolve(baseAgentDir);
    if (base !== path.resolve(dir)) {
      inheritFile(base, dir, "auth.json", true);
      inheritFile(base, dir, "models.json", false);
      inheritFile(base, dir, "models-store.json", false);
      inheritFile(base, dir, "settings.json", false);
      inheritFile(base, dir, "permissions.json", false);
    }
  }
  mkdirSync(path.join(dir, "memory"), { recursive: true, mode: 0o700 });
  mkdirSync(resolveSessionRoot(dir), { recursive: true });
  return dir;
}

export function createProfile(baseAgentDir: string, input: { id?: string; name?: string; description?: string; cloneFrom?: string; cloneMemory?: boolean }): ProfileInfo {
  const name = String(input?.name || "").trim().slice(0, 80);
  if (!name) throw new Error("Profile name is required");
  let id = input.id ? validIdOrThrow(input.id) : name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  if (!id || !ID_RE.test(id)) throw new Error("Could not derive a profile id from the name; provide an explicit id");
  if (id === "default") throw new Error("Profile id 'default' is reserved");
  const root = profilesRoot(baseAgentDir);
  const dir = path.join(root, id);
  if (existsSync(dir)) throw new Error(`Profile "${id}" already exists`);
  const cloneFrom = input.cloneFrom ? validIdOrThrow(input.cloneFrom) : undefined;
  let sourceDir: string | undefined;
  let sourceMeta: ProfileMeta | undefined;
  if (cloneFrom) {
    sourceDir = profileDir(baseAgentDir, cloneFrom);
    if (!existsSync(sourceDir)) throw new Error(`Clone source profile "${cloneFrom}" not found`);
    sourceMeta = readMeta(sourceDir, cloneFrom);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let createdDir = true;
  try {
    ensureProfileDocs(dir, sourceDir);
    if (sourceDir && input.cloneMemory !== false) {
      const srcDb = path.join(sourceDir, "memory", "memory.db");
      if (existsSync(srcDb)) cloneMemoryDatabase(srcDb, path.join(dir, "memory", "memory.db"));
    }
    const meta: ProfileMeta = {
      id,
      name,
      description: String(input.description || "").trim().slice(0, 240),
      createdAt: new Date().toISOString(),
      ...(sourceMeta?.nook ? { nook: { ...sourceMeta.nook } } : {}),
    };
    writeMeta(dir, meta);
    const createdProfile = listProfiles(baseAgentDir).profiles.find((p) => p.id === id);
    if (!createdProfile) throw new Error(`Failed to create profile "${id}"`);
    return createdProfile;
  } catch (error) {
    if (createdDir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best effort cleanup of the newly created profile directory
      }
    }
    throw error;
  }
}

export function setProfileNookTheme(baseAgentDir: string, idInput: string, themeInput: unknown): ProfileInfo {
  const id = validIdOrThrow(idInput || "default");
  const dir = profileDir(baseAgentDir, id);
  if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  withFileLockSync(path.join(dir, "profile.json"), () => {
    const meta = readMeta(dir, id);
    if (themeInput === null || themeInput === undefined) delete meta.nook;
    else meta.nook = normalizeNookTheme(themeInput);
    if (!meta.createdAt) meta.createdAt = new Date().toISOString();
    writeMeta(dir, meta);
  });
  const profile = listProfiles(baseAgentDir).profiles.find((item) => item.id === id);
  if (!profile) throw new Error(`Unknown profile: ${id}`);
  return profile;
}

export function setActiveProfile(baseAgentDir: string, idInput: string): { ok: boolean; activeId: string } {
  const id = validIdOrThrow(idInput || "default");
  if (id !== "default") {
    const dir = profileDir(baseAgentDir, id);
    if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  }
  withFileLockSync(statePath(baseAgentDir), () => {
    // Preserve damaged/oversized bytes before replacing the active-profile state.
    readJsonStore(statePath(baseAgentDir), { maxBytes: PROFILES_MAX_JSON_BYTES, validate: isPlainRecord });
    writeAtomic(statePath(baseAgentDir), `${JSON.stringify({ version: 1, activeId: id }, null, 2)}\n`);
  });
  return { ok: true, activeId: id };
}

export function deleteProfile(baseAgentDir: string, idInput: string): { ok: boolean; activeId: string } {
  const id = validIdOrThrow(idInput);
  if (id === "default") throw new Error("The default profile cannot be deleted");
  const dir = profileDir(baseAgentDir, id);
  if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  try {
    if (!statSync(dir).isDirectory()) throw new Error("Profile path is not a directory");
  } catch (error) {
    if (error instanceof Error && error.message.includes("not a directory")) throw error;
  }
  rmSync(dir, { recursive: true, force: true });
  const activeId = withFileLockSync(statePath(baseAgentDir), () => {
    const state = readState(baseAgentDir);
    if (state.activeId === id) writeAtomic(statePath(baseAgentDir), `${JSON.stringify({ version: 1, activeId: "default" }, null, 2)}\n`);
    return state.activeId;
  });
  void activeId;
  return { ok: true, activeId: getActiveProfileId(baseAgentDir) };
}

export function exportProfile(baseAgentDir: string, idInput: string): ProfileExport {
  const id = validIdOrThrow(idInput);
  const dir = profileDir(baseAgentDir, id);
  if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  const meta = readMeta(dir, id);
  const data: ProfileExport = {
    schema: 1,
    exportedAt: new Date().toISOString(),
    profile: { id, name: meta.name, description: meta.description },
    docs: {
      "SOUL.md": readDoc(dir, "SOUL.md"),
      "USER.md": readDoc(dir, "USER.md"),
      "AGENTS.md": readDoc(dir, "AGENTS.md"),
    },
    ...(meta.nook ? { nook: { ...meta.nook } } : {}),
  };
  return data;
}

export function exportProfileJson(baseAgentDir: string, idInput: string): string {
  return `${JSON.stringify(exportProfile(baseAgentDir, idInput), null, 2)}\n`;
}

export function importProfile(baseAgentDir: string, payload: unknown): ProfileInfo {
  let data: any;
  try {
    data = typeof payload === "string" ? JSON.parse(payload) : payload;
  } catch {
    throw new Error("Profile import is not valid JSON");
  }
  if (!data || typeof data !== "object" || data.schema !== 1 || !data.profile || typeof data.profile !== "object") {
    throw new Error("Unsupported profile export format");
  }
  const name = String(data.profile.name || "").trim().slice(0, 80);
  if (!name) throw new Error("Imported profile has no name");
  const importedNook = data.nook !== undefined && data.nook !== null ? normalizeNookTheme(data.nook) : undefined;
  const requestedId = typeof data.profile.id === "string" && ID_RE.test(data.profile.id) && data.profile.id !== "default" ? data.profile.id : undefined;
  const baseId = requestedId || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "profile";
  let id = baseId;
  let suffix = 2;
  while (id === "default" || existsSync(path.join(profilesRoot(baseAgentDir), id))) {
    id = `${baseId}-${suffix++}`.slice(0, 32);
  }
  const dir = path.join(profilesRoot(baseAgentDir), id);
  let createdDir = false;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    createdDir = true;
    const docs = data.docs && typeof data.docs === "object" ? data.docs : {};
    const fallback: Record<string, string> = { "SOUL.md": "# Soul\n\nStable core of personality and values.\n", "USER.md": "# User\n", "AGENTS.md": "# Agent Working Notes\n" };
    for (const docName of DOC_NAMES) {
      const value = typeof docs[docName] === "string" && docs[docName].trim() ? docs[docName] : fallback[docName];
      writeDoc(dir, docName, value.endsWith("\n") ? value : `${value}\n`);
    }
    const meta: ProfileMeta = {
      id,
      name,
      description: String(data.profile.description || "").trim().slice(0, 240),
      createdAt: new Date().toISOString(),
    };
    if (importedNook) meta.nook = importedNook;
    writeMeta(dir, meta);
    // Import never brings auth.json, models.json, settings or sessions: only persona docs and Nook palette.
    const imported = listProfiles(baseAgentDir).profiles.find((p) => p.id === id);
    if (!imported) throw new Error(`Failed to import profile "${id}"`);
    return imported;
  } catch (error) {
    if (createdDir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best effort cleanup of the newly created profile directory
      }
    }
    throw error;
  }
}
