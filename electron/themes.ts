/**
 * Theme library backend for Pi Nook.
 *
 * Built-in themes live in code and are immutable; custom/nook themes are
 * stored in `<config>/pi-nook/themes.json` (`0600`, atomic, max 48). Themes
 * are validated data: tokens/spec must normalize and pass WCAG contrast audit.
 * The active theme id is stored per profile in prefs.json (`profiles.<id>.themeId`).
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { resolveServiceConfigRoot } from "./config-root.ts";
import {
  THEME_BUILTINS,
  auditThemeContrast,
  deriveThemeTokens,
  normalizeThemeSpec,
  normalizeThemeTokens,
  themeIdFromName,
  type ThemeDeleteResult,
  type ThemeExportPayload,
  type ThemeExportResult,
  type ThemeImportPayload,
  type ThemeImportResult,
  type ThemeImportSkip,
  type ThemeListResult,
  type ThemePreviewPayload,
  type ThemePreviewResponse,
  type ThemeRecord,
  type ThemeSaveInput,
  type ThemeSaveResult,
  type ThemeSpec,
  type ThemeTokens,
} from "../src/lib/theme-spec.ts";
import { loadPrefs, updateProfilePrefs } from "./prefs.ts";
import { getActiveProfileId } from "./profiles.ts";
import { isPlainRecord, readJsonStore, unknownKeys, withFileLockSync, writeTextAtomic } from "./safe-json-store.ts";

export const THEMES_SCHEMA_VERSION = 1;
export const MAX_CUSTOM_THEMES = 48;
export const MAX_THEME_IMPORT_BYTES = 512 * 1024;
export const THEMES_MAX_FILE_BYTES = 1024 * 1024;
const THEME_ID_RE = /^theme-[a-z0-9][a-z0-9-]{0,56}$/;
const THEME_NAME_MAX = 80;
const THEME_DESCRIPTION_MAX = 400;
const PREVIEW_TIMEOUT_DEFAULT = 30_000;
const PREVIEW_TIMEOUT_MIN = 1_000;
const PREVIEW_TIMEOUT_MAX = 120_000;

interface StoredThemesFile {
  version: 1;
  themes: ThemeRecord[];
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const THEME_EXTRA = Symbol("piNookThemeExtra");
const THEME_STORED_KEYS = new Set(["id", "name", "description", "tokens", "spec", "source", "createdAt", "updatedAt"]);
const THEMES_FILE_KEYS = new Set(["version", "themes"]);
const THEMES_FILE_META = Symbol("piNookThemesFileMeta");

interface ThemesFileMeta {
  extra: Record<string, unknown>;
  version: number;
  unsupportedVersion?: unknown;
}

function attachThemesFileMeta<T extends ThemeRecord[]>(list: T, meta: ThemesFileMeta): T {
  Object.defineProperty(list, THEMES_FILE_META, {
    value: { extra: { ...(meta.extra || {}) }, version: meta.version, ...(meta.unsupportedVersion !== undefined ? { unsupportedVersion: meta.unsupportedVersion } : {}) },
    enumerable: false,
    configurable: true,
  });
  return list;
}

function themesFileMetaOf(list: ThemeRecord[]): ThemesFileMeta {
  const meta = (list as any)?.[THEMES_FILE_META];
  if (isPlainRecord(meta)) {
    return {
      extra: isPlainRecord(meta.extra) ? { ...meta.extra } : {},
      version: typeof meta.version === "number" ? meta.version : THEMES_SCHEMA_VERSION,
      ...(meta.unsupportedVersion !== undefined ? { unsupportedVersion: meta.unsupportedVersion } : {}),
    };
  }
  return { extra: {}, version: THEMES_SCHEMA_VERSION };
}

function carryThemesFileMeta<T extends ThemeRecord[]>(source: ThemeRecord[], target: T): T {
  return attachThemesFileMeta(target, themesFileMetaOf(source));
}

function getThemeExtra(theme: unknown): Record<string, unknown> | undefined {
  const extra = (theme as any)?.[THEME_EXTRA];
  return isPlainRecord(extra) ? extra : undefined;
}

function attachThemeExtra<T extends object>(target: T, extra: Record<string, unknown> | undefined): T {
  if (extra && Object.keys(extra).length > 0) {
    Object.defineProperty(target, THEME_EXTRA, { value: { ...extra }, enumerable: false, configurable: true });
  }
  return target;
}

export function configRoot(baseAgentDir: string): string {
  return resolveServiceConfigRoot(String(baseAgentDir || ""));
}

export function themesFile(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "themes.json");
}

export function activeProfileId(baseAgentDir: string, profileId?: string): string {
  const explicit = typeof profileId === "string" ? profileId.trim() : "";
  if (explicit) return explicit;
  try {
    return getActiveProfileId(baseAgentDir);
  } catch {
    return "default";
  }
}

function cloneTokens(tokens: ThemeTokens): ThemeTokens {
  return JSON.parse(JSON.stringify(tokens)) as ThemeTokens;
}

function cloneSpec(spec: ThemeSpec | undefined): ThemeSpec | undefined {
  return spec ? (JSON.parse(JSON.stringify(spec)) as ThemeSpec) : undefined;
}

function builtinIds(): Set<string> {
  return new Set(THEME_BUILTINS.map((theme) => theme.id));
}

function builtinRecords(): ThemeRecord[] {
  return THEME_BUILTINS.map((theme) => ({
    id: theme.id,
    name: theme.name,
    description: theme.description,
    tokens: cloneTokens(theme.tokens),
    spec: cloneSpec(theme.spec),
    source: "builtin" as const,
    createdAt: 0,
    updatedAt: 0,
  }));
}

function parseStoredRecord(raw: unknown, now: number): ThemeRecord | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== "string" || !THEME_ID_RE.test(raw.id)) return null;
  if (builtinIds().has(raw.id)) return null;
  if (typeof raw.name !== "string") return null;
  const name = raw.name.trim();
  if (name.length < 1 || name.length > THEME_NAME_MAX) return null;
  let description: string | undefined;
  if (raw.description !== undefined) {
    if (typeof raw.description !== "string") return null;
    const trimmed = raw.description.trim();
    if (trimmed.length > THEME_DESCRIPTION_MAX) return null;
    if (trimmed) description = trimmed;
  }
  const source: ThemeRecord["source"] = raw.source === "nook" ? "nook" : "custom";
  const tokens = normalizeThemeTokens(raw.tokens);
  if (!tokens) return null;
  let spec: ThemeSpec | undefined;
  if (raw.spec !== undefined) {
    const normalized = normalizeThemeSpec(raw.spec);
    if (!normalized) return null;
    spec = normalized;
  }
  const createdAt =
    typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) && raw.createdAt >= 0 ? Math.floor(raw.createdAt) : now;
  const updatedAt =
    typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0 ? Math.floor(raw.updatedAt) : createdAt;
  const record: ThemeRecord = {
    id: raw.id,
    name,
    tokens,
    source,
    createdAt,
    updatedAt,
  };
  if (description) record.description = description;
  if (spec) record.spec = spec;
  if (isPlainObject(raw)) {
    attachThemeExtra(record, unknownKeys(raw as Record<string, unknown>, THEME_STORED_KEYS));
  }
  return record;
}

function readStoredThemes(baseAgentDir: string): ThemeRecord[] {
  const file = themesFile(baseAgentDir);
  const result = readJsonStore(file, {
    maxBytes: THEMES_MAX_FILE_BYTES,
    validate: (raw) =>
      isPlainObject(raw) &&
      (Array.isArray(raw.themes) || (raw.version !== undefined && raw.version !== THEMES_SCHEMA_VERSION)),
  });
  if (result.status !== "ok" || !isPlainObject(result.raw) || !Array.isArray(result.raw.themes)) {
    if (result.status === "ok" && isPlainObject(result.raw) && result.raw.version !== undefined && result.raw.version !== THEMES_SCHEMA_VERSION) {
      return attachThemesFileMeta([], {
        extra: unknownKeys(result.raw, THEMES_FILE_KEYS),
        version: typeof result.raw.version === "number" ? result.raw.version : THEMES_SCHEMA_VERSION,
        unsupportedVersion: result.raw.version,
      });
    }
    return [];
  }
  const raw = result.raw;
  const extra = unknownKeys(raw, THEMES_FILE_KEYS);
  if (raw.version !== undefined && raw.version !== THEMES_SCHEMA_VERSION) {
    return attachThemesFileMeta([], {
      extra,
      version: typeof raw.version === "number" ? raw.version : THEMES_SCHEMA_VERSION,
      unsupportedVersion: raw.version,
    });
  }
  const now = Date.now();
  const out: ThemeRecord[] = [];
  const seen = new Set<string>();
  for (const item of raw.themes) {
    if (out.length >= MAX_CUSTOM_THEMES) break;
    const record = parseStoredRecord(item, now);
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    out.push(record);
  }
  return attachThemesFileMeta(out, { extra, version: THEMES_SCHEMA_VERSION });
}

function writeStoredThemes(baseAgentDir: string, themes: ThemeRecord[]): void {
  const file = themesFile(baseAgentDir);
  const meta = themesFileMetaOf(themes);
  if (meta.unsupportedVersion !== undefined) {
    throw new Error(`Unsupported themes store schema version ${String(meta.unsupportedVersion)}; refusing to overwrite`);
  }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const payload = {
    ...meta.extra,
    version: meta.version,
    themes: themes.slice(0, MAX_CUSTOM_THEMES).map((theme) => {
      const stored: ThemeRecord = {
        ...(getThemeExtra(theme) || {}),
        id: theme.id,
        name: theme.name,
        tokens: cloneTokens(theme.tokens),
        source: theme.source === "nook" ? "nook" : "custom",
        createdAt: theme.createdAt,
        updatedAt: theme.updatedAt,
      } as ThemeRecord;
      if (theme.description) stored.description = theme.description;
      if (theme.spec) stored.spec = cloneSpec(theme.spec);
      return stored;
    }),
  };
  writeTextAtomic(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, dirMode: 0o700, chmodDir: true });
}

function allThemes(baseAgentDir: string): ThemeRecord[] {
  const builtins = builtinRecords();
  const stored = readStoredThemes(baseAgentDir);
  return [...builtins, ...stored];
}

function activeThemeCandidate(profile: string): string | undefined {
  const prefs = loadPrefs();
  const profileTheme = prefs.profiles?.[profile]?.themeId;
  if (typeof profileTheme === "string" && profileTheme.trim()) return profileTheme.trim();
  // Legacy global ui.themeId fallback until prefs migration writes per-profile values.
  const legacyTheme = (prefs.ui as { themeId?: unknown } | undefined)?.themeId;
  if (typeof legacyTheme === "string" && legacyTheme.trim()) return legacyTheme.trim();
  return undefined;
}

function activeThemeIdFor(baseAgentDir: string, profileId?: string): string {
  const profile = activeProfileId(baseAgentDir, profileId);
  const candidate = activeThemeCandidate(profile);
  if (candidate && allThemes(baseAgentDir).some((theme) => theme.id === candidate)) return candidate;
  return "nocturne";
}

export function listThemes(baseAgentDir: string, profileId?: string): ThemeListResult {
  const profile = activeProfileId(baseAgentDir, profileId);
  const themes = allThemes(baseAgentDir);
  const candidate = activeThemeCandidate(profile);
  const activeThemeId = candidate && themes.some((theme) => theme.id === candidate) ? candidate : "nocturne";
  return { themes, activeThemeId, activeProfileId: profile };
}

export function resolveActiveTheme(
  baseAgentDir: string,
  profileId?: string,
): { theme: ThemeRecord; themeId: string; profileId: string; themes: ThemeRecord[] } {
  const list = listThemes(baseAgentDir, profileId);
  const theme = list.themes.find((item) => item.id === list.activeThemeId) || list.themes[0];
  return { theme, themeId: list.activeThemeId, profileId: list.activeProfileId, themes: list.themes };
}

function normalizeName(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Theme name is required");
  const name = raw.trim();
  if (name.length < 1 || name.length > THEME_NAME_MAX) throw new Error(`Theme name must be 1-${THEME_NAME_MAX} characters`);
  return name;
}

function normalizeDescription(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new Error("Theme description must be a string");
  const description = raw.trim();
  if (description.length > THEME_DESCRIPTION_MAX) {
    throw new Error(`Theme description must be at most ${THEME_DESCRIPTION_MAX} characters`);
  }
  return description || undefined;
}

function resolveTokens(input: Record<string, unknown>, spec: ThemeSpec | undefined, name: string, description: string | undefined, source: "custom" | "nook"): ThemeTokens {
  let tokens: ThemeTokens | null = null;
  if (input.tokens !== undefined) {
    tokens = normalizeThemeTokens(input.tokens);
    if (!tokens) throw new Error("Invalid theme tokens");
  } else if (spec) {
    tokens = deriveThemeTokens(spec, { name, description, source });
    if (!tokens) throw new Error("Could not derive theme tokens from spec");
  } else {
    throw new Error("Theme requires a spec or tokens");
  }
  const audit = auditThemeContrast(tokens);
  if (!audit.pass) {
    const detail = audit.failures
      .slice(0, 3)
      .map((failure) => `${failure.id} (${failure.ratio.toFixed(2)} < ${failure.required})`)
      .join(", ");
    throw new Error(`Theme contrast check failed: ${detail}`);
  }
  return tokens;
}

export function saveTheme(baseAgentDir: string, inputUnknown: unknown, profileId?: string): ThemeSaveResult {
  if (!isPlainObject(inputUnknown)) throw new Error("Theme payload must be an object");
  const input = inputUnknown as Record<string, unknown>;
  const allowed = new Set(["id", "name", "description", "spec", "tokens", "source"]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new Error(`Unsupported theme field: ${key}`);
  }
  const name = normalizeName(input.name);
  const description = normalizeDescription(input.description);
  const source: "custom" | "nook" = input.source === "nook" ? "nook" : "custom";
  const spec = input.spec !== undefined ? normalizeThemeSpec(input.spec) : undefined;
  if (input.spec !== undefined && !spec) throw new Error("Invalid theme spec");
  const tokens = resolveTokens(input, spec, name, description, source);

  return withFileLockSync(themesFile(baseAgentDir), () => {
    const stored = readStoredThemes(baseAgentDir);
  const builtin = builtinIds();
  let requestedId: string | undefined;
  if (input.id !== undefined) {
    if (typeof input.id !== "string" || !input.id.trim()) throw new Error("Theme id must be a string");
    requestedId = input.id.trim();
    if (builtin.has(requestedId)) throw new Error(`Built-in theme "${requestedId}" is immutable`);
    if (!THEME_ID_RE.test(requestedId)) throw new Error(`Invalid theme id: ${requestedId}`);
  }

  let existingIndex = -1;
  if (requestedId) {
    existingIndex = stored.findIndex((theme) => theme.id === requestedId);
  } else {
    existingIndex = stored.findIndex((theme) => theme.name.toLowerCase() === name.toLowerCase());
    if (existingIndex >= 0) requestedId = stored[existingIndex].id;
  }
  const existing = existingIndex >= 0 ? stored[existingIndex] : null;
  if (!existing && stored.length >= MAX_CUSTOM_THEMES) {
    throw new Error(`Theme limit reached (${MAX_CUSTOM_THEMES} custom themes)`);
  }
  const id = existing ? existing.id : requestedId || themeIdFromName(name, allThemes(baseAgentDir).map((theme) => theme.id));
  const now = Date.now();
  const record: ThemeRecord = {
    id,
    name,
    tokens,
    source,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };
  if (description) record.description = description;
  if (spec) record.spec = cloneSpec(spec);

  if (existing) attachThemeExtra(record, getThemeExtra(existing));
  const next = carryThemesFileMeta(stored, [...stored]);
  if (existingIndex >= 0) next[existingIndex] = record;
  else next.push(record);
  writeStoredThemes(baseAgentDir, next);
  const list = listThemes(baseAgentDir, profileId);
  return { ...list, theme: cloneRecord(record) };
  });
}

function cloneRecord(theme: ThemeRecord): ThemeRecord {
  const out: ThemeRecord = {
    id: theme.id,
    name: theme.name,
    tokens: cloneTokens(theme.tokens),
    source: theme.source,
    createdAt: theme.createdAt,
    updatedAt: theme.updatedAt,
  };
  if (theme.description) out.description = theme.description;
  if (theme.spec) out.spec = cloneSpec(theme.spec);
  return attachThemeExtra(out, getThemeExtra(theme));
}

export function deleteTheme(baseAgentDir: string, idInput: unknown, profileId?: string): ThemeDeleteResult {
  if (typeof idInput !== "string" || !idInput.trim()) throw new Error("Theme id is required");
  const id = idInput.trim();
  if (builtinIds().has(id)) throw new Error(`Built-in theme "${id}" cannot be deleted`);
  const result = withFileLockSync(themesFile(baseAgentDir), () => {
    const stored = readStoredThemes(baseAgentDir);
    const index = stored.findIndex((theme) => theme.id === id);
    if (index < 0) return { deleted: false } as const;
    const next = carryThemesFileMeta(stored, stored.filter((theme) => theme.id !== id));
    writeStoredThemes(baseAgentDir, next);
    return { deleted: true } as const;
  });
  if (result.deleted) {
    const profile = activeProfileId(baseAgentDir, profileId);
    try {
      if (loadPrefs().profiles?.[profile]?.themeId === id) {
        updateProfilePrefs(profile, { themeId: "nocturne" });
      }
    } catch {
      // active theme falls back to Nocturne via listThemes even if prefs write fails
    }
  }
  return { deleted: result.deleted, ...listThemes(baseAgentDir, profileId) };
}

export function setActiveTheme(baseAgentDir: string, themeIdInput: unknown, profileId?: string): ThemeListResult {
  if (typeof themeIdInput !== "string" || !themeIdInput.trim()) throw new Error("Theme id is required");
  const themeId = themeIdInput.trim();
  const exists = allThemes(baseAgentDir).some((theme) => theme.id === themeId);
  if (!exists) throw new Error(`Unknown theme: ${themeId}`);
  const profile = activeProfileId(baseAgentDir, profileId);
  updateProfilePrefs(profile, { themeId });
  return listThemes(baseAgentDir, profile);
}

export function exportThemes(baseAgentDir: string, payload?: ThemeExportPayload): ThemeExportResult {
  const all = allThemes(baseAgentDir);
  let targetIds: string[] | null = null;
  if (payload !== undefined) {
    if (!isPlainObject(payload)) throw new Error("Theme export payload must be an object");
    if (payload.ids !== undefined) {
      if (!Array.isArray(payload.ids) || payload.ids.some((id) => typeof id !== "string")) {
        throw new Error("Theme export ids must be an array of strings");
      }
      targetIds = payload.ids.map((id) => id.trim()).filter(Boolean);
    }
  }
  let targets: ThemeRecord[];
  if (targetIds) {
    const builtins = builtinIds();
    targets = targetIds.map((id) => {
      const found = all.find((theme) => theme.id === id);
      if (!found) throw new Error(`Unknown theme: ${id}`);
      if (found.source === "builtin" || builtins.has(found.id)) {
        throw new Error(`Built-in theme "${id}" cannot be exported; built-in themes are immutable`);
      }
      return found;
    });
  } else {
    targets = all.filter((theme) => theme.source !== "builtin");
  }
  const unique = new Map<string, ThemeRecord>();
  for (const theme of targets) unique.set(theme.id, theme);
  const themes = [...unique.values()].map((theme) => {
    const item: Record<string, unknown> = {
      id: theme.id,
      name: theme.name,
      tokens: cloneTokens(theme.tokens),
      source: theme.source,
      createdAt: theme.createdAt,
      updatedAt: theme.updatedAt,
    };
    if (theme.description) item.description = theme.description;
    if (theme.spec) item.spec = cloneSpec(theme.spec);
    return item;
  });
  return {
    json: JSON.stringify({ schema: THEMES_SCHEMA_VERSION, exportedAt: Date.now(), themes }, null, 2),
    count: themes.length,
  };
}

export function importThemes(baseAgentDir: string, payloadUnknown: unknown, profileId?: string): ThemeImportResult {
  let data: unknown = payloadUnknown;
  let overwrite = false;
  if (isPlainObject(payloadUnknown) && ("json" in payloadUnknown || "data" in payloadUnknown || "overwrite" in payloadUnknown)) {
    const payload = payloadUnknown as ThemeImportPayload;
    overwrite = Boolean(payload.overwrite);
    if (payload.json !== undefined) {
      if (typeof payload.json !== "string") throw new Error("Theme import json must be a string");
      if (Buffer.byteLength(payload.json, "utf8") > MAX_THEME_IMPORT_BYTES) {
        throw new Error("Theme import is too large");
      }
      try {
        data = JSON.parse(payload.json);
      } catch {
        throw new Error("Invalid theme import JSON");
      }
    } else {
      data = payload.data;
    }
  } else if (isPlainObject(payloadUnknown) && typeof payloadUnknown.json === "string") {
    data = payloadUnknown.json;
  }
  if (typeof data === "string") {
    if (Buffer.byteLength(data, "utf8") > MAX_THEME_IMPORT_BYTES) throw new Error("Theme import is too large");
    try {
      data = JSON.parse(data);
    } catch {
      throw new Error("Invalid theme import JSON");
    }
  }
  if (!isPlainObject(data)) throw new Error("Theme import must contain theme data");
  if (data.schema !== undefined && data.schema !== THEMES_SCHEMA_VERSION && data.schema !== 1) {
    throw new Error(`Unsupported theme bundle schema: ${String(data.schema)}`);
  }
  const rawThemes: unknown[] = Array.isArray(data.themes) ? data.themes : Array.isArray(data) ? data : "name" in data ? [data] : [];
  if (rawThemes.length === 0) throw new Error("Theme import contains no themes");
  if (rawThemes.length > MAX_CUSTOM_THEMES) throw new Error(`Theme import exceeds the limit of ${MAX_CUSTOM_THEMES} themes`);

  return withFileLockSync(themesFile(baseAgentDir), () => {
  const stored = readStoredThemes(baseAgentDir);
  const next = carryThemesFileMeta(stored, [...stored]);
  const builtins = builtinIds();
  const usedIds = new Set<string>([...builtins, ...stored.map((theme) => theme.id)]);
  const imported: ThemeRecord[] = [];
  const skipped: ThemeImportSkip[] = [];
  const now = Date.now();
  const skip = (reason: string, raw: unknown) => {
    const item = isPlainObject(raw) ? raw : {};
    skipped.push({
      ...(typeof item.id === "string" && item.id ? { id: item.id } : {}),
      ...(typeof item.name === "string" && item.name ? { name: item.name } : {}),
      reason,
    });
  };

  for (const raw of rawThemes) {
    if (!isPlainObject(raw)) {
      skip("Invalid theme entry", raw);
      continue;
    }
    if (raw.source === "builtin") {
      skip("Built-in themes are immutable", raw);
      continue;
    }
    if (typeof raw.name !== "string") {
      skip("Theme name is required", raw);
      continue;
    }
    const name = raw.name.trim();
    if (name.length < 1 || name.length > THEME_NAME_MAX) {
      skip("Invalid theme name", raw);
      continue;
    }
    let description: string | undefined;
    if (raw.description !== undefined && raw.description !== null) {
      if (typeof raw.description !== "string" || raw.description.trim().length > THEME_DESCRIPTION_MAX) {
        skip("Invalid theme description", raw);
        continue;
      }
      description = raw.description.trim() || undefined;
    }
    let rawId: string | undefined;
    if (raw.id !== undefined) {
      if (typeof raw.id !== "string" || !raw.id.trim()) {
        skip("Invalid theme id", raw);
        continue;
      }
      rawId = raw.id.trim();
      if (builtins.has(rawId)) {
        skip("Built-in themes are immutable", raw);
        continue;
      }
      if (!THEME_ID_RE.test(rawId)) {
        skip("Invalid theme id", raw);
        continue;
      }
    }
    let spec: ThemeSpec | undefined;
    if (raw.spec !== undefined) {
      const normalized = normalizeThemeSpec(raw.spec);
      if (!normalized) {
        skip("Invalid theme spec", raw);
        continue;
      }
      spec = normalized;
    }
    let tokens: ThemeTokens | null = null;
    if (raw.tokens !== undefined) {
      tokens = normalizeThemeTokens(raw.tokens);
      if (!tokens) {
        skip("Invalid theme tokens", raw);
        continue;
      }
    } else if (spec) {
      const source: "custom" | "nook" = raw.source === "nook" ? "nook" : "custom";
      tokens = deriveThemeTokens(spec, { name, description, source });
      if (!tokens) {
        skip("Could not derive theme tokens", raw);
        continue;
      }
    } else {
      skip("Theme requires a spec or tokens", raw);
      continue;
    }
    const audit = auditThemeContrast(tokens);
    if (!audit.pass) {
      skip("Theme contrast check failed", raw);
      continue;
    }

    const source: "custom" | "nook" = raw.source === "nook" ? "nook" : "custom";
    let existingIndex = rawId ? next.findIndex((theme) => theme.id === rawId) : -1;
    if (existingIndex < 0) existingIndex = next.findIndex((theme) => theme.name.toLowerCase() === name.toLowerCase());
    if (existingIndex >= 0 && !overwrite) {
      skip("Theme with the same id or name already exists", raw);
      continue;
    }
    if (existingIndex < 0 && next.length >= MAX_CUSTOM_THEMES) {
      skip(`Theme limit reached (${MAX_CUSTOM_THEMES} custom themes)`, raw);
      continue;
    }
    const existing = existingIndex >= 0 ? next[existingIndex] : null;
    let id: string;
    if (existing) id = existing.id;
    else if (rawId && !usedIds.has(rawId)) id = rawId;
    else id = themeIdFromName(name, [...usedIds]);
    const createdAt =
      typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
        ? Math.floor(raw.createdAt)
        : now;
    const record: ThemeRecord = {
      id,
      name,
      tokens,
      source,
      createdAt: existing ? existing.createdAt : createdAt,
      updatedAt: now,
    };
    if (description) record.description = description;
    if (spec) record.spec = cloneSpec(spec);
    if (existing) attachThemeExtra(record, getThemeExtra(existing));
    if (existing) next[existingIndex] = record;
    else next.push(record);
    usedIds.add(id);
    imported.push(cloneRecord(record));
  }

  if (imported.length > 0) writeStoredThemes(baseAgentDir, next);
  return { imported, skipped, ...listThemes(baseAgentDir, profileId) };
  });
}

/* ------------------------------------------------------------------ */
/* Preview broker                                                     */
/* ------------------------------------------------------------------ */

export interface ThemePreviewWaiter {
  resolve: (action: "keep" | "discard") => void;
  timer: ReturnType<typeof setTimeout>;
  profileId?: string;
}

export interface ThemePreviewRespondResult {
  ok: boolean;
  previewId?: string;
  action?: "keep" | "discard";
  code?: "PROFILE_CHANGED";
  activeProfileId?: string;
}

export class ThemePreviewBroker {
  private waiters = new Map<string, ThemePreviewWaiter>();
  private sequence = 0;

  request(
    theme: ThemeRecord,
    broadcast: (payload: ThemePreviewPayload) => void,
    timeoutMs = PREVIEW_TIMEOUT_DEFAULT,
    profileId?: string,
  ): Promise<"keep" | "discard"> {
    const previewId = `preview-${Date.now().toString(36)}-${++this.sequence}`;
    const timeout = Math.max(PREVIEW_TIMEOUT_MIN, Math.min(PREVIEW_TIMEOUT_MAX, Math.floor(Number(timeoutMs) || PREVIEW_TIMEOUT_DEFAULT)));
    const owner = typeof profileId === "string" && profileId.trim() ? profileId.trim() : undefined;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.waiters.delete(previewId)) return;
        resolve("discard");
      }, timeout);
      this.waiters.set(previewId, { resolve, timer, ...(owner ? { profileId: owner } : {}) });
      broadcast({ previewId, theme: cloneRecord(theme), timeoutMs: timeout, ...(owner ? { profileId: owner } : {}) });
    });
  }

  respond(payloadUnknown: unknown, currentProfileId?: string): ThemePreviewRespondResult {
    if (!isPlainObject(payloadUnknown)) return { ok: false };
    const payload = payloadUnknown as Partial<ThemePreviewResponse>;
    const previewId = typeof payload.previewId === "string" ? payload.previewId : "";
    const action: ThemePreviewResponse["action"] | null = payload.action === "keep" || payload.action === "discard" ? payload.action : null;
    if (!previewId || !action) return { ok: false };
    const waiter = this.waiters.get(previewId);
    if (!waiter) return { ok: false, previewId, action };
    if (action === "keep" && waiter.profileId && currentProfileId !== undefined) {
      const current = typeof currentProfileId === "string" ? currentProfileId.trim() : "";
      if (current !== waiter.profileId) {
        clearTimeout(waiter.timer);
        this.waiters.delete(previewId);
        waiter.resolve("discard");
        return { ok: false, previewId, action: "discard", code: "PROFILE_CHANGED", activeProfileId: current };
      }
    }
    clearTimeout(waiter.timer);
    this.waiters.delete(previewId);
    waiter.resolve(action);
    return { ok: true, previewId, action };
  }

  cancelAll(): void {
    for (const [previewId, waiter] of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve("discard");
      this.waiters.delete(previewId);
    }
  }

  get pendingCount(): number {
    return this.waiters.size;
  }
}

export const themePreviewBroker = new ThemePreviewBroker();
