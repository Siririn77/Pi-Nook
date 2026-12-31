/**
 * Locale packs: built-in metadata + strict validation for custom locale packs.
 *
 * Locale packs are data-only JSON string maps (no code, no HTML injection).
 * Built-ins ship with the app; custom packs live in `<config>/pi-nook/locales/`
 * as `<id>.json` (`0600`, atomic, max 32 packs, max 256 KB, max 5000 keys,
 * values <= 4000 chars, no shadowing built-in ids).
 */

export type LocaleDir = "ltr" | "rtl";

export interface LocalePackMeta {
  id: string;
  locale: string;
  name: string;
  nativeName: string;
  dir: LocaleDir;
  base: string;
  version: string;
}

export interface LocalePack extends LocalePackMeta {
  schema: 1;
  strings: Record<string, string>;
  builtin: boolean;
}

export type LocalePackInput = Omit<LocalePack, "builtin">;
export type LocaleSaveInput = Omit<LocalePackInput, "id"> & { id?: string };

export interface LocaleImportPayload {
  json?: string;
  data?: unknown;
  overwrite?: boolean;
}

export interface LocaleListResult {
  builtins: LocalePackMeta[];
  custom: LocalePack[];
  maxCustom: number;
}

export interface LocaleSaveResult extends LocaleListResult {
  pack: LocalePack;
}

export interface LocaleDeleteResult extends LocaleListResult {
  deleted: boolean;
}

export interface LocaleImportSkip {
  id?: string;
  name?: string;
  reason: string;
}

export interface LocaleImportResult extends LocaleListResult {
  imported: LocalePack[];
  skipped: LocaleImportSkip[];
}

export interface LocaleExportPayload {
  ids?: string[];
}

export interface LocaleExportResult {
  json: string;
  count: number;
}

export const LOCALE_SCHEMA_VERSION = 1;
export const MAX_CUSTOM_LOCALES = 32;
export const MAX_LOCALE_PACK_BYTES = 256 * 1024;
export const MAX_LOCALE_IMPORT_BYTES = 1024 * 1024;
export const MAX_LOCALE_KEYS = 5000;
export const MAX_LOCALE_VALUE_LENGTH = 4000;
export const MAX_LOCALE_KEY_LENGTH = 128;
export const LOCALE_ID_RE = /^locale-[a-z0-9][a-z0-9-]{0,40}$/;
export const LOCALE_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.-]*$/;
export const LOCALE_TAG_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;

export const BUILTIN_LOCALES: LocalePackMeta[] = [
  { id: "en", locale: "en", name: "English", nativeName: "English", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "zh-CN", locale: "zh-CN", name: "Chinese (Simplified)", nativeName: "简体中文", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "hi", locale: "hi", name: "Hindi", nativeName: "हिन्दी", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "es", locale: "es", name: "Spanish", nativeName: "Español", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "fr", locale: "fr", name: "French", nativeName: "Français", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "ar", locale: "ar", name: "Arabic", nativeName: "العربية", dir: "rtl", base: "en", version: "1.0.0" },
  { id: "pt-BR", locale: "pt-BR", name: "Portuguese (Brazil)", nativeName: "Português (Brasil)", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "ru", locale: "ru", name: "Russian", nativeName: "Русский", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "bn", locale: "bn", name: "Bengali", nativeName: "বাংলা", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "ur", locale: "ur", name: "Urdu", nativeName: "اردو", dir: "rtl", base: "en", version: "1.0.0" },
  { id: "id", locale: "id", name: "Indonesian", nativeName: "Bahasa Indonesia", dir: "ltr", base: "en", version: "1.0.0" },
  { id: "de", locale: "de", name: "German", nativeName: "Deutsch", dir: "ltr", base: "en", version: "1.0.0" },
];

export const BUILTIN_LOCALE_IDS = new Set(BUILTIN_LOCALES.map((item) => item.id));
const BUILTIN_LOCALE_IDS_LOWER = new Set(BUILTIN_LOCALES.map((item) => item.id.toLowerCase()));
export type BuiltinLocaleId =
  | "en"
  | "zh-CN"
  | "hi"
  | "es"
  | "fr"
  | "ar"
  | "pt-BR"
  | "ru"
  | "bn"
  | "ur"
  | "id"
  | "de";

export const ENGLISH_LOCALE: LocalePackMeta = BUILTIN_LOCALES[0];

const PACK_KEYS = new Set(["schema", "id", "locale", "name", "nativeName", "dir", "base", "version", "strings"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function getBuiltinLocaleMeta(id: string): LocalePackMeta | null {
  return BUILTIN_LOCALES.find((item) => item.id === id) || null;
}

export function isValidLocaleId(value: unknown): value is string {
  return typeof value === "string" && (BUILTIN_LOCALE_IDS.has(value) || LOCALE_ID_RE.test(value));
}

export function localeIdFromName(name: string, existingIds: Iterable<string> = []): string {
  const slug = String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28) || "custom";
  const used = new Set(Array.from(existingIds, (id) => String(id)));
  let candidate = `locale-${slug}`;
  let index = 2;
  while (used.has(candidate) || BUILTIN_LOCALE_IDS_LOWER.has(candidate.toLowerCase())) {
    candidate = `locale-${slug.slice(0, 24)}-${index}`;
    index += 1;
  }
  return candidate;
}

function normalizeDir(value: unknown, base: string, locale: string): LocaleDir | null {
  if (value === "ltr" || value === "rtl") return value;
  if (value === undefined) {
    if (base === "ar" || base === "ur" || base === "he" || base === "fa" || /^(?:ar|ur|he|fa)(?:-|$)/i.test(locale)) return "rtl";
    return "ltr";
  }
  return null;
}

export interface NormalizeLocaleOptions {
  /** Allow generated ids to be assigned later (used by save when id is omitted). */
  allowMissingId?: boolean;
}

export function normalizeLocalePack(raw: unknown, options: NormalizeLocaleOptions = {}): LocalePack | null {
  if (!isPlainObject(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!PACK_KEYS.has(key)) return null;
  }
  if (raw.schema !== undefined && raw.schema !== LOCALE_SCHEMA_VERSION) return null;

  let id = "";
  if (raw.id === undefined && options.allowMissingId) {
    id = "";
  } else if (typeof raw.id === "string" && raw.id.trim()) {
    id = raw.id.trim();
  } else {
    return null;
  }
  if (id) {
    if (!LOCALE_ID_RE.test(id)) return null;
    if (BUILTIN_LOCALE_IDS.has(id) || BUILTIN_LOCALE_IDS_LOWER.has(id.toLowerCase())) return null;
  }

  const locale = typeof raw.locale === "string" ? raw.locale.trim() : "";
  if (!locale || locale.length > 32 || !LOCALE_TAG_RE.test(locale)) return null;

  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name || name.length > 80) return null;
  const nativeName = typeof raw.nativeName === "string" ? raw.nativeName.trim() : name;
  if (!nativeName || nativeName.length > 80) return null;

  const base = typeof raw.base === "string" ? raw.base.trim() : "en";
  if (!base || !BUILTIN_LOCALE_IDS.has(base)) return null;
  if (id && id === base) return null;

  const version = typeof raw.version === "string" ? raw.version.trim() : "1.0.0";
  if (!version || version.length > 32) return null;

  const dir = normalizeDir(raw.dir, base, locale);
  if (!dir) return null;

  if (!isPlainObject(raw.strings)) return null;
  const entries = Object.entries(raw.strings);
  if (entries.length < 1 || entries.length > MAX_LOCALE_KEYS) return null;
  const strings: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!key || key.length > MAX_LOCALE_KEY_LENGTH || !LOCALE_KEY_RE.test(key)) return null;
    if (typeof value !== "string" || value.length > MAX_LOCALE_VALUE_LENGTH) return null;
    strings[key] = value;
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
    strings,
    builtin: false,
  };
  if (new TextEncoder().encode(JSON.stringify(pack)).length > MAX_LOCALE_PACK_BYTES) return null;
  return pack;
}

export function buildLocaleChain(id: string, packs: Iterable<LocalePack | LocalePackMeta> = []): string[] {
  const byId = new Map<string, LocalePackMeta>();
  for (const pack of packs) byId.set(pack.id, pack);
  const chain: string[] = [];
  const seen = new Set<string>();
  let current = String(id || "en");
  for (let depth = 0; depth < 8; depth += 1) {
    if (!current || seen.has(current)) break;
    seen.add(current);
    chain.push(current);
    if (BUILTIN_LOCALE_IDS.has(current)) {
      const meta = getBuiltinLocaleMeta(current);
      if (!meta || meta.base === current) break;
      current = meta.base;
      continue;
    }
    const custom = byId.get(current);
    if (!custom) break;
    current = custom.base || "en";
  }
  if (!chain.includes("en")) chain.push("en");
  return chain;
}

export function parseLocalePackJson(raw: unknown): LocalePack | null {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return normalizeLocalePack(value);
}
