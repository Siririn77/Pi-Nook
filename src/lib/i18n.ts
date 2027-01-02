/**
 * Reactive localization engine for Pi Nook UI.
 *
 * - Built-in locales ship in `src/locales/*.ts`; custom locale packs are
 *   validated data-only JSON maps stored by `electron/locales.ts`.
 * - Translation chain: active pack -> its base (built-in) -> English.
 * - `t(key, params?)` interpolates `{name}` placeholders; `tp(base, count)`
 *   uses Intl.PluralRules with `.zero/.one/.two/.few/.many/.other` keys.
 * - `useI18n()` subscribes React components via useSyncExternalStore; the
 *   document `lang`/`dir` attributes are applied with `applyLocaleToDocument`.
 */
import { useSyncExternalStore } from "react";
import {
  BUILTIN_LOCALES,
  BUILTIN_LOCALE_IDS,
  ENGLISH_LOCALE,
  buildLocaleChain,
  normalizeLocalePack,
  type LocaleDir,
  type LocalePack,
  type LocalePackMeta,
} from "./locale-spec";
import { BASE_STRINGS, BUILTIN_STRINGS, type TranslationKey } from "../locales";

export type { TranslationKey };

export interface AvailableLocale extends LocalePackMeta {
  builtin: boolean;
}

export interface I18nSnapshot {
  id: string;
  locale: string;
  name: string;
  nativeName: string;
  dir: LocaleDir;
  base: string;
  version: string;
  builtin: boolean;
  revision: number;
}

interface LookupEntry {
  template: string;
  index: number;
}

const BUILTIN_META_BY_ID = new Map(BUILTIN_LOCALES.map((item) => [item.id, item]));
const customPacks = new Map<string, LocalePack>();
const listeners = new Set<() => void>();
let activeId = "en";
let revision = 0;

// Caches keyed by locale/pack generation. Translation and chain caches are
// cleared when custom packs change; formatter caches are locale-keyed and
// stay valid across pack updates because Intl only depends on the tag.
const resolvedMetaCache = new Map<string, LocalePackMeta>();
const chainCache = new Map<string, string[]>();
const lookupCache = new Map<string, Map<string, LookupEntry | null>>();
const metaCache = new Map<string, I18nSnapshot>();
let availableLocalesCache: AvailableLocale[] | null = null;
const pluralRulesCache = new Map<string, Intl.PluralRules | null>();
const numberFormatCache = new Map<string, Intl.NumberFormat | null>();
const dateFormatCache = new Map<string, Intl.DateTimeFormat | null>();
let bundleCache: { revision: number; value: ReturnType<typeof buildI18nBundle> } | null = null;

function notify(): void {
  revision += 1;
  metaCache.clear();
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // listener errors must not break the engine
    }
  }
}

function invalidatePacksCaches(): void {
  resolvedMetaCache.clear();
  chainCache.clear();
  lookupCache.clear();
  metaCache.clear();
  availableLocalesCache = null;
}

function builtinPackMeta(id: string): LocalePackMeta | null {
  return BUILTIN_META_BY_ID.get(id) || null;
}

function resolveActiveMeta(id: string = activeId): LocalePackMeta {
  const cached = resolvedMetaCache.get(id);
  if (cached) return cached;
  let resolved: LocalePackMeta;
  const builtin = builtinPackMeta(id);
  if (builtin) {
    resolved = builtin;
  } else {
    const custom = customPacks.get(id);
    if (custom) {
      const { strings: _strings, builtin: _builtin, schema: _schema, ...meta } = custom;
      resolved = meta;
    } else {
      resolved = ENGLISH_LOCALE;
    }
  }
  resolvedMetaCache.set(id, resolved);
  return resolved;
}

function activeStringsFor(id: string): Record<string, string> | null {
  if (BUILTIN_LOCALE_IDS.has(id)) return BUILTIN_STRINGS[id] || null;
  return customPacks.get(id)?.strings || null;
}

function chainFor(id: string): string[] {
  let chain = chainCache.get(id);
  if (!chain) {
    chain = buildLocaleChain(id, customPacks.values());
    chainCache.set(id, chain);
  }
  return chain;
}

export function interpolate(template: string, params?: Record<string, unknown>): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const value = params[name];
    return value === undefined || value === null ? "" : String(value);
  });
}

function computeLookupTemplateEntry(key: string, chain: string[]): LookupEntry | undefined {
  for (let index = 0; index < chain.length; index += 1) {
    const strings = activeStringsFor(chain[index]);
    if (strings && typeof strings[key] === "string") return { template: strings[key], index };
  }
  if (BASE_STRINGS[key] !== undefined) return { template: BASE_STRINGS[key], index: chain.length };
  return undefined;
}

function lookupTemplateEntry(key: string, chain: string[], id: string): LookupEntry | null {
  let cache = lookupCache.get(id);
  if (!cache) {
    cache = new Map();
    lookupCache.set(id, cache);
  }
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const entry = computeLookupTemplateEntry(key, chain) || null;
  cache.set(key, entry);
  return entry;
}

function pluralCategory(count: number, id: string): string {
  const locale = resolveActiveMeta(id).locale || "en";
  let rules = pluralRulesCache.get(locale);
  if (rules === undefined) {
    try {
      rules = new Intl.PluralRules(locale);
    } catch {
      rules = null;
    }
    pluralRulesCache.set(locale, rules);
  }
  if (!rules) return count === 1 ? "one" : "other";
  try {
    return rules.select(count);
  } catch {
    return count === 1 ? "one" : "other";
  }
}

export function translate(key: string, params?: Record<string, unknown>, languageId?: string): string {
  const id = languageId || activeId;
  const chain = chainFor(id);
  const baseEntry = lookupTemplateEntry(key, chain, id);
  const count = params && typeof params.count === "number" && Number.isFinite(params.count) ? params.count : null;
  if (count !== null) {
    const category = pluralCategory(count, id);
    const variantEntry =
      lookupTemplateEntry(`${key}.${category}`, chain, id) || lookupTemplateEntry(`${key}.other`, chain, id);
    // A custom pack that overrides the base key (but not plural variants)
    // keeps its override; built-in packs resolve variants at the same chain level.
    if (variantEntry && (!baseEntry || baseEntry.index >= variantEntry.index)) {
      return interpolate(variantEntry.template, params);
    }
  }
  if (!baseEntry) return key;
  return interpolate(baseEntry.template, params);
}

export function t(key: TranslationKey | string, params?: Record<string, unknown>): string {
  return translate(key, params);
}

export function tPlural(baseKey: string, count: number, params?: Record<string, unknown>, languageId?: string): string {
  const id = languageId || activeId;
  const chain = chainFor(id);
  const merged = { count, ...(params || {}) };
  const candidates = [`${baseKey}.${pluralCategory(count, id)}`, `${baseKey}.other`, baseKey];
  for (const candidate of candidates) {
    const entry = lookupTemplateEntry(candidate, chain, id);
    if (entry) return interpolate(entry.template, merged);
  }
  return String(count);
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getI18nRevision(): number {
  return revision;
}

export function getI18nLanguage(): string {
  return activeId;
}

export function getI18nMeta(languageId: string = activeId): I18nSnapshot {
  let snapshot = metaCache.get(languageId);
  if (!snapshot) {
    const meta = resolveActiveMeta(languageId);
    snapshot = {
      ...meta,
      builtin: BUILTIN_LOCALE_IDS.has(languageId),
      revision,
    };
    metaCache.set(languageId, snapshot);
  }
  return snapshot;
}

export function getAvailableLocales(): AvailableLocale[] {
  if (availableLocalesCache) return availableLocalesCache;
  const builtins = BUILTIN_LOCALES.map((item) => ({ ...item, builtin: true }));
  const custom = Array.from(customPacks.values())
    .map((pack) => ({
      id: pack.id,
      locale: pack.locale,
      name: pack.name,
      nativeName: pack.nativeName,
      dir: pack.dir,
      base: pack.base,
      version: pack.version,
      builtin: false,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  availableLocalesCache = [...builtins, ...custom];
  return availableLocalesCache;
}

export function isValidLanguageId(id: string): boolean {
  return BUILTIN_LOCALE_IDS.has(id) || customPacks.has(id);
}

export function setI18nLanguage(languageId: string): I18nSnapshot {
  const next = isValidLanguageId(languageId) ? languageId : "en";
  if (next !== activeId || revision === 0) {
    activeId = next;
    notify();
  }
  return getI18nMeta();
}

export function setCustomLocalePacks(packs: unknown[]): LocalePack[] {
  const previousActive = activeId;
  const previous = new Map(customPacks);
  customPacks.clear();
  const accepted: LocalePack[] = [];
  for (const raw of Array.isArray(packs) ? packs : []) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const { builtin: _builtin, ...input } = raw as Record<string, unknown>;
    const normalized = normalizeLocalePack(input);
    if (!normalized) continue;
    customPacks.set(normalized.id, normalized);
    accepted.push(normalized);
  }
  const changed =
    previous.size !== customPacks.size ||
    Array.from(customPacks.keys()).some((id) => !previous.has(id)) ||
    accepted.some((pack) => {
      const old = previous.get(pack.id);
      return !old || JSON.stringify(old) !== JSON.stringify(pack);
    });
  if (changed) invalidatePacksCaches();
  if (!isValidLanguageId(activeId)) activeId = "en";
  if (changed || previousActive !== activeId) notify();
  return accepted;
}

export function getCustomLocalePacks(): LocalePack[] {
  return Array.from(customPacks.values());
}

export function resetI18n(): void {
  customPacks.clear();
  activeId = "en";
  invalidatePacksCaches();
  notify();
}

export function applyLocaleToDocument(doc?: Document): I18nSnapshot {
  const meta = getI18nMeta();
  const target = doc || (typeof document !== "undefined" ? document : undefined);
  if (target?.documentElement) {
    target.documentElement.lang = meta.locale;
    target.documentElement.dir = meta.dir;
    target.documentElement.dataset.uiLanguage = meta.id;
    target.documentElement.dataset.uiDir = meta.dir;
  }
  return meta;
}

function intlOptionsKey(options?: Intl.NumberFormatOptions | Intl.DateTimeFormatOptions): string {
  if (!options) return "";
  const entries: Array<[string, unknown]> = [];
  for (const key of Object.keys(options).sort()) {
    const value = (options as Record<string, unknown>)[key];
    if (value !== undefined) entries.push([key, value]);
  }
  return JSON.stringify(entries);
}

function getNumberFormatter(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat | null {
  const key = `${locale}|${intlOptionsKey(options)}`;
  if (numberFormatCache.has(key)) return numberFormatCache.get(key) ?? null;
  let formatter: Intl.NumberFormat | null = null;
  try {
    formatter = new Intl.NumberFormat(locale, options);
  } catch {
    formatter = null;
  }
  numberFormatCache.set(key, formatter);
  return formatter;
}

function getDateFormatter(locale: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat | null {
  const key = `${locale}|${intlOptionsKey(options)}`;
  if (dateFormatCache.has(key)) return dateFormatCache.get(key) ?? null;
  let formatter: Intl.DateTimeFormat | null = null;
  try {
    formatter = new Intl.DateTimeFormat(locale, options);
  } catch {
    formatter = null;
  }
  dateFormatCache.set(key, formatter);
  return formatter;
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  const locale = resolveActiveMeta().locale || "en";
  const formatter = getNumberFormatter(locale, options);
  if (formatter) {
    try {
      return formatter.format(value);
    } catch {
      // fall through to String(value), preserving previous error behavior
    }
  }
  return String(value);
}

export function formatDate(value: number | Date, options?: Intl.DateTimeFormatOptions): string {
  const locale = resolveActiveMeta().locale || "en";
  const formatter = getDateFormatter(locale, options);
  if (formatter) {
    try {
      return formatter.format(value);
    } catch {
      // fall through to String(value), preserving previous error behavior
    }
  }
  return String(value);
}

function buildI18nBundle() {
  const meta = getI18nMeta();
  return {
    t,
    tp: tPlural,
    /** BCP 47 locale tag of the active pack (`meta.locale`), safe for Intl APIs. */
    language: meta.locale,
    /** Active pack id (built-in id or custom `locale-*` id). */
    languageId: meta.id,
    meta,
    languages: getAvailableLocales(),
    dir: meta.dir,
  };
}

function activeI18nBundle(): ReturnType<typeof buildI18nBundle> {
  if (!bundleCache || bundleCache.revision !== revision) {
    bundleCache = { revision, value: buildI18nBundle() };
  }
  return bundleCache.value;
}

export function useI18n(): {
  t: typeof t;
  tp: typeof tPlural;
  /** BCP 47 locale tag of the active pack (`meta.locale`), safe for Intl APIs. */
  language: string;
  /** Active pack id (built-in id or custom `locale-*` id). */
  languageId: string;
  meta: I18nSnapshot;
  languages: AvailableLocale[];
  dir: LocaleDir;
} {
  useSyncExternalStore(subscribeI18n, getI18nRevision, getI18nRevision);
  return activeI18nBundle();
}
