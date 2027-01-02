/**
 * Locale pack backend for Pi Nook.
 *
 * Built-in locale metadata lives in `src/lib/locale-spec.ts` and is immutable.
 * Custom locale packs are strict data-only JSON string maps stored one file per
 * pack in `<config>/pi-nook/locales/<id>.json` (`0700` dir, `0600` file,
 * atomic write, max 32 packs). Corrupt or invalid files are ignored.
 */
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";
import { resolveServiceConfigRoot } from "./config-root.ts";
import { isPlainRecord, readJsonStore, withFileLockSync, writeTextAtomic } from "./safe-json-store.ts";
import {
  BUILTIN_LOCALE_IDS,
  BUILTIN_LOCALES,
  LOCALE_ID_RE,
  LOCALE_KEY_RE,
  LOCALE_SCHEMA_VERSION,
  LOCALE_TAG_RE,
  MAX_CUSTOM_LOCALES,
  MAX_LOCALE_IMPORT_BYTES,
  MAX_LOCALE_KEYS,
  MAX_LOCALE_KEY_LENGTH,
  MAX_LOCALE_PACK_BYTES,
  MAX_LOCALE_VALUE_LENGTH,
  localeIdFromName,
  normalizeLocalePack,
  type LocaleDeleteResult,
  type LocaleDir,
  type LocaleExportPayload,
  type LocaleExportResult,
  type LocaleImportResult,
  type LocaleImportSkip,
  type LocaleListResult,
  type LocalePack,
  type LocalePackMeta,
  type LocaleSaveResult,
} from "../src/lib/locale-spec.ts";

const LOCALE_PACK_KEYS = new Set(["schema", "id", "locale", "name", "nativeName", "dir", "base", "version", "strings"]);
const BUILTIN_LOCALE_IDS_LOWER = new Set(BUILTIN_LOCALES.map((meta) => meta.id.toLowerCase()));

type StoredLocalePack = Omit<LocalePack, "builtin">;

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function configRoot(baseAgentDir: string): string {
  return resolveServiceConfigRoot(String(baseAgentDir || ""));
}

export function localesDir(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "locales");
}

export function localeFile(baseAgentDir: string, id: string): string {
  return path.join(localesDir(baseAgentDir), `${id}.json`);
}

function storedPack(pack: StoredLocalePack | LocalePack): StoredLocalePack {
  return {
    schema: LOCALE_SCHEMA_VERSION,
    id: pack.id,
    locale: pack.locale,
    name: pack.name,
    nativeName: pack.nativeName,
    dir: pack.dir,
    base: pack.base,
    version: pack.version,
    strings: { ...pack.strings },
  };
}

function clonePack(pack: LocalePack): LocalePack {
  return { ...storedPack(pack), builtin: false };
}

function stripBuiltin(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "builtin") continue;
    out[key] = value;
  }
  return out;
}

function readStoredLocales(baseAgentDir: string): LocalePack[] {
  const dir = localesDir(baseAgentDir);
  if (!existsSync(dir)) return [];
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  entries.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const packs: LocalePack[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (packs.length >= MAX_CUSTOM_LOCALES) break;
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -".json".length);
    if (!LOCALE_ID_RE.test(id) || seen.has(id)) continue;
    const file = path.join(dir, entry.name);
    const result = readJsonStore(file, {
      maxBytes: MAX_LOCALE_PACK_BYTES,
      label: "locale pack",
      validate: (raw) => {
        if (!isPlainRecord(raw)) return false;
        try {
          return Boolean(normalizeLocalePack(raw));
        } catch {
          return false;
        }
      },
    });
    if (result.status !== "ok" || !isPlainRecord(result.raw)) continue;
    let pack: LocalePack | null = null;
    try {
      pack = normalizeLocalePack(result.raw);
    } catch {
      pack = null;
    }
    if (!pack || pack.id !== id) continue;
    seen.add(pack.id);
    packs.push(pack);
  }
  packs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return packs;
}

function writeLocaleFile(baseAgentDir: string, pack: StoredLocalePack): void {
  const file = localeFile(baseAgentDir, pack.id);
  const payload = storedPack(pack);
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  if (Buffer.byteLength(body, "utf8") > MAX_LOCALE_PACK_BYTES) {
    throw new Error(`Invalid locale pack: pack is too large (max ${MAX_LOCALE_PACK_BYTES} bytes)`);
  }
  writeTextAtomic(file, body, { mode: 0o600, dirMode: 0o700, chmodDir: true });
}

function withLocalesLock<T>(baseAgentDir: string, fn: () => T): T {
  return withFileLockSync(path.join(configRoot(baseAgentDir), "locales"), fn);
}

function inferDir(base: string, locale: string): LocaleDir {
  if (base === "ar" || base === "ur" || base === "he" || base === "fa") return "rtl";
  if (/^(?:ar|ur|he|fa)(?:-|$)/i.test(locale)) return "rtl";
  return "ltr";
}

/** Mirrors normalizeLocalePack and returns the first concrete issue for error messages. */
function describeLocalePackIssue(raw: Record<string, unknown>, options: { allowMissingId?: boolean } = {}): string {
  for (const key of Object.keys(raw)) {
    if (!LOCALE_PACK_KEYS.has(key)) return `unsupported field "${key}"`;
  }
  if (raw.schema !== undefined && raw.schema !== LOCALE_SCHEMA_VERSION) {
    return `unsupported schema ${String(raw.schema)} (expected ${LOCALE_SCHEMA_VERSION})`;
  }
  let id = "";
  if (raw.id === undefined && options.allowMissingId) {
    id = "";
  } else if (typeof raw.id === "string" && raw.id.trim()) {
    id = raw.id.trim();
  } else {
    return "id must be a non-empty string";
  }
  if (id) {
    if (BUILTIN_LOCALE_IDS.has(id) || BUILTIN_LOCALE_IDS_LOWER.has(id.toLowerCase())) {
      return `id "${id}" is a built-in locale and cannot be used`;
    }
    if (!LOCALE_ID_RE.test(id)) {
      return `invalid id "${id}" (expected locale-<slug> using lowercase letters, digits and hyphens)`;
    }
  }
  const locale = typeof raw.locale === "string" ? raw.locale.trim() : "";
  if (!locale) return "locale tag is required";
  if (locale.length > 32 || !LOCALE_TAG_RE.test(locale)) {
    return `invalid locale tag "${locale}"`;
  }
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return "name is required";
  if (name.length > 80) return "name must be at most 80 characters";
  const nativeName = typeof raw.nativeName === "string" ? raw.nativeName.trim() : name;
  if (!nativeName) return "nativeName must not be empty";
  if (nativeName.length > 80) return "nativeName must be at most 80 characters";
  const base = typeof raw.base === "string" ? raw.base.trim() : "en";
  if (!base || !BUILTIN_LOCALE_IDS.has(base)) {
    return `invalid base locale "${base}" (must be a built-in locale id)`;
  }
  if (id && id === base) return `base locale must differ from id "${id}"`;
  const version = typeof raw.version === "string" ? raw.version.trim() : "1.0.0";
  if (!version) return "version must not be empty";
  if (version.length > 32) return "version must be at most 32 characters";
  const dir = raw.dir === undefined ? inferDir(base, locale) : raw.dir;
  if (dir !== "ltr" && dir !== "rtl") return `invalid dir ${JSON.stringify(raw.dir)} (expected "ltr" or "rtl")`;
  if (!isPlainObject(raw.strings)) return "strings must be an object mapping keys to text";
  const entries = Object.entries(raw.strings);
  if (entries.length < 1) return "strings must contain at least one entry";
  if (entries.length > MAX_LOCALE_KEYS) return `strings exceeds the limit of ${MAX_LOCALE_KEYS} keys`;
  for (const [key, value] of entries) {
    if (!key || key.length > MAX_LOCALE_KEY_LENGTH || !LOCALE_KEY_RE.test(key)) {
      return `invalid string key "${key}" (must start with a letter and be at most ${MAX_LOCALE_KEY_LENGTH} characters)`;
    }
    if (typeof value !== "string") return `string value for "${key}" must be a string`;
    if (value.length > MAX_LOCALE_VALUE_LENGTH) {
      return `string value for "${key}" exceeds ${MAX_LOCALE_VALUE_LENGTH} characters`;
    }
  }
  const pack: LocalePack = {
    schema: LOCALE_SCHEMA_VERSION,
    id,
    locale,
    name,
    nativeName,
    dir,
    base,
    version,
    strings: raw.strings as Record<string, string>,
    builtin: false,
  };
  if (Buffer.byteLength(JSON.stringify(pack), "utf8") > MAX_LOCALE_PACK_BYTES) {
    return `pack is too large (max ${MAX_LOCALE_PACK_BYTES} bytes)`;
  }
  return "";
}

export function listLocales(baseAgentDir: string): LocaleListResult {
  const builtins: LocalePackMeta[] = BUILTIN_LOCALES.map((meta) => ({ ...meta }));
  const custom = readStoredLocales(baseAgentDir).map(clonePack);
  return { builtins, custom, maxCustom: MAX_CUSTOM_LOCALES };
}

export function saveLocalePack(baseAgentDir: string, inputUnknown: unknown): LocaleSaveResult {
  if (!isPlainObject(inputUnknown)) {
    throw new Error("Invalid locale pack: payload must be an object");
  }
  const input = stripBuiltin(inputUnknown);
  const missingId = input.id === undefined;
  let pack: LocalePack | null = null;
  try {
    pack = normalizeLocalePack(input, { allowMissingId: missingId });
  } catch {
    pack = null;
  }
  if (!pack) {
    const detail = describeLocalePackIssue(input, { allowMissingId: missingId });
    throw new Error(`Invalid locale pack: ${detail || "invalid locale pack"}`);
  }

  const resolvedPack: LocalePack = pack;
  return withLocalesLock(baseAgentDir, () => {
    const stored = readStoredLocales(baseAgentDir);
    const existingIds = new Set<string>([...BUILTIN_LOCALES.map((meta) => meta.id), ...stored.map((item) => item.id)]);
    if (missingId) {
      resolvedPack.id = localeIdFromName(resolvedPack.name, existingIds);
      if (Buffer.byteLength(JSON.stringify(storedPack(resolvedPack)), "utf8") > MAX_LOCALE_PACK_BYTES) {
        throw new Error(`Invalid locale pack: pack is too large (max ${MAX_LOCALE_PACK_BYTES} bytes)`);
      }
    }
    const existingIndex = stored.findIndex((item) => item.id === resolvedPack.id);
    if (existingIndex < 0 && stored.length >= MAX_CUSTOM_LOCALES) {
      throw new Error(`Invalid locale pack: custom locale limit reached (${MAX_CUSTOM_LOCALES})`);
    }
    writeLocaleFile(baseAgentDir, storedPack(resolvedPack));
    return { pack: clonePack(resolvedPack), ...listLocales(baseAgentDir) };
  });
}

export function deleteLocalePack(baseAgentDir: string, idInput: unknown): LocaleDeleteResult {
  if (typeof idInput !== "string" || !idInput.trim()) throw new Error("Locale id is required");
  const id = idInput.trim();
  if (BUILTIN_LOCALE_IDS.has(id)) throw new Error(`Built-in locale "${id}" cannot be deleted`);
  if (!LOCALE_ID_RE.test(id)) throw new Error(`Invalid locale id: ${id}`);
  const file = localeFile(baseAgentDir, id);
  return withLocalesLock(baseAgentDir, () => {
    let deleted = false;
    if (existsSync(file)) {
      unlinkSync(file);
      deleted = true;
    }
    return { deleted, ...listLocales(baseAgentDir) };
  });
}

export function exportLocales(baseAgentDir: string, payload?: LocaleExportPayload): LocaleExportResult {
  const stored = readStoredLocales(baseAgentDir);
  let targetIds: string[] | null = null;
  if (payload !== undefined) {
    if (!isPlainObject(payload)) throw new Error("Locale export payload must be an object");
    if (payload.ids !== undefined) {
      if (!Array.isArray(payload.ids) || payload.ids.some((id) => typeof id !== "string")) {
        throw new Error("Locale export ids must be an array of strings");
      }
      targetIds = payload.ids.map((id) => id.trim()).filter(Boolean);
    }
  }
  let targets: LocalePack[];
  if (targetIds) {
    targets = targetIds.map((id) => {
      const found = stored.find((pack) => pack.id === id);
      if (!found) throw new Error(`Unknown locale: ${id}`);
      return found;
    });
  } else {
    targets = stored;
  }
  const unique = new Map<string, StoredLocalePack>();
  for (const pack of targets) unique.set(pack.id, storedPack(pack));
  const locales = [...unique.values()];
  return {
    json: JSON.stringify({ schema: LOCALE_SCHEMA_VERSION, exportedAt: Date.now(), locales }, null, 2),
    count: locales.length,
  };
}

export function importLocales(baseAgentDir: string, payloadUnknown: unknown): LocaleImportResult {
  let data: unknown = payloadUnknown;
  let overwrite = false;
  if (isPlainObject(payloadUnknown) && ("json" in payloadUnknown || "data" in payloadUnknown || "overwrite" in payloadUnknown)) {
    overwrite = Boolean(payloadUnknown.overwrite);
    if (payloadUnknown.json !== undefined) {
      if (typeof payloadUnknown.json !== "string") throw new Error("Locale import json must be a string");
      if (Buffer.byteLength(payloadUnknown.json, "utf8") > MAX_LOCALE_IMPORT_BYTES) {
        throw new Error("Locale import is too large");
      }
      try {
        data = JSON.parse(payloadUnknown.json);
      } catch {
        throw new Error("Invalid locale import JSON");
      }
    } else {
      data = payloadUnknown.data;
    }
  }
  if (typeof data === "string") {
    if (Buffer.byteLength(data, "utf8") > MAX_LOCALE_IMPORT_BYTES) throw new Error("Locale import is too large");
    try {
      data = JSON.parse(data);
    } catch {
      throw new Error("Invalid locale import JSON");
    }
  }
  if (data === undefined) throw new Error("Locale import must contain locale data");
  try {
    const serialized = JSON.stringify(data);
    if (typeof serialized === "string" && Buffer.byteLength(serialized, "utf8") > MAX_LOCALE_IMPORT_BYTES) {
      throw new Error("Locale import is too large");
    }
  } catch (error) {
    if (error instanceof Error && error.message === "Locale import is too large") throw error;
    throw new Error("Invalid locale import data");
  }

  let rawEntries: unknown[];
  if (Array.isArray(data)) {
    rawEntries = data;
  } else if (isPlainObject(data)) {
    if (Array.isArray(data.locales)) {
      if (data.schema !== undefined && data.schema !== LOCALE_SCHEMA_VERSION) {
        throw new Error(`Unsupported locale bundle schema: ${String(data.schema)}`);
      }
      rawEntries = data.locales;
    } else if ("strings" in data) {
      rawEntries = [data];
    } else if (data.schema !== undefined && data.schema !== LOCALE_SCHEMA_VERSION) {
      throw new Error(`Unsupported locale bundle schema: ${String(data.schema)}`);
    } else {
      throw new Error("Locale import contains no locales");
    }
  } else {
    throw new Error("Locale import must contain locale data");
  }
  if (rawEntries.length === 0) throw new Error("Locale import contains no locales");
  if (rawEntries.length > MAX_CUSTOM_LOCALES) {
    throw new Error(`Locale import exceeds the limit of ${MAX_CUSTOM_LOCALES} locales`);
  }

  return withLocalesLock(baseAgentDir, () => {
  const stored = readStoredLocales(baseAgentDir);
  const next = [...stored];
  const usedIds = new Set<string>([...BUILTIN_LOCALES.map((meta) => meta.id), ...stored.map((pack) => pack.id)]);
  const imported: LocalePack[] = [];
  const skipped: LocaleImportSkip[] = [];
  const toWrite = new Map<string, LocalePack>();
  const skip = (reason: string, raw: unknown) => {
    const item = isPlainObject(raw) ? raw : {};
    skipped.push({
      ...(typeof item.id === "string" && item.id ? { id: item.id } : {}),
      ...(typeof item.name === "string" && item.name ? { name: item.name } : {}),
      reason,
    });
  };

  for (const raw of rawEntries) {
    if (!isPlainObject(raw)) {
      skip("Invalid locale entry", raw);
      continue;
    }
    const entry = stripBuiltin(raw);
    const missingId = entry.id === undefined;
    let pack: LocalePack | null = null;
    try {
      pack = normalizeLocalePack(entry, { allowMissingId: missingId });
    } catch {
      pack = null;
    }
    if (!pack) {
      const detail = describeLocalePackIssue(entry, { allowMissingId: missingId });
      skip(detail ? `Invalid locale pack: ${detail}` : "Invalid locale pack", raw);
      continue;
    }
    if (missingId) {
      pack.id = localeIdFromName(pack.name, usedIds);
    }
    if (Buffer.byteLength(JSON.stringify(storedPack(pack)), "utf8") > MAX_LOCALE_PACK_BYTES) {
      skip(`Invalid locale pack: pack is too large (max ${MAX_LOCALE_PACK_BYTES} bytes)`, raw);
      continue;
    }
    const existingIndex = next.findIndex((item) => item.id === pack!.id);
    if (existingIndex >= 0 && !overwrite) {
      skip(`Locale "${pack.id}" already exists`, raw);
      continue;
    }
    if (existingIndex < 0 && next.length >= MAX_CUSTOM_LOCALES) {
      skip(`Locale limit reached (${MAX_CUSTOM_LOCALES} custom locales)`, raw);
      continue;
    }
    if (existingIndex >= 0) next[existingIndex] = pack;
    else next.push(pack);
    usedIds.add(pack.id);
    toWrite.set(pack.id, pack);
    imported.push(clonePack(pack));
  }

  for (const pack of toWrite.values()) writeLocaleFile(baseAgentDir, storedPack(pack));
  return { imported, skipped, ...listLocales(baseAgentDir) };
  });
}
