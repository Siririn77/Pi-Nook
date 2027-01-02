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
  ENGLISH_LOCALE,
  buildLocaleChain,
  getBuiltinLocaleMeta,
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

const customPacks = new Map<string, LocalePack>();
const listeners = new Set<() => void>();
let activeId = "en";
let revision = 0;

function notify(): void {
  revision += 1;
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // listener errors must not break the engine
    }
  }
}

function builtinPackMeta(id: string): LocalePackMeta | null {
  return getBuiltinLocaleMeta(id);
}

function resolveActiveMeta(id: string = activeId): LocalePackMeta {
  if (BUILTIN_LOCALES.some((item) => item.id === id)) {
    return builtinPackMeta(id) || ENGLISH_LOCALE;
  }
  const custom = customPacks.get(id);
  if (custom) {
    const { strings: _strings, builtin: _builtin, schema: _schema, ...meta } = custom;
    return meta;
  }
  return ENGLISH_LOCALE;
}

function activeStringsFor(id: string): Record<string, string> | null {
  if (BUILTIN_LOCALES.some((item) => item.id === id)) return BUILTIN_STRINGS[id] || null;
  return customPacks.get(id)?.strings || null;
}

function chainFor(id: string): string[] {
  return buildLocaleChain(id, customPacks.values());
}

export function interpolate(template: string, params?: Record<string, unknown>): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const value = params[name];
    return value === undefined || value === null ? "" : String(value);
  });
}

function lookupTemplateEntry(key: string, chain: string[]): { template: string; index: number } | undefined {
  for (let index = 0; index < chain.length; index += 1) {
    const strings = activeStringsFor(chain[index]);
    if (strings && typeof strings[key] === "string") return { template: strings[key], index };
  }
  if (BASE_STRINGS[key] !== undefined) return { template: BASE_STRINGS[key], index: chain.length };
  return undefined;
}

function lookupTemplate(key: string, chain: string[]): string | undefined {
  return lookupTemplateEntry(key, chain)?.template;
}

function pluralCategory(count: number, id: string): string {
  const locale = resolveActiveMeta(id).locale || "en";
  try {
    return new Intl.PluralRules(locale).select(count);
  } catch {
    return count === 1 ? "one" : "other";
  }
}

export function translate(key: string, params?: Record<string, unknown>, languageId?: string): string {
  const id = languageId || activeId;
  const chain = chainFor(id);
  const baseEntry = lookupTemplateEntry(key, chain);
  const count = params && typeof params.count === "number" && Number.isFinite(params.count) ? params.count : null;
  if (count !== null) {
    const category = pluralCategory(count, id);
    const variantEntry =
      lookupTemplateEntry(`${key}.${category}`, chain) || lookupTemplateEntry(`${key}.other`, chain);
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
    const template = lookupTemplate(candidate, chain);
    if (template !== undefined) return interpolate(template, merged);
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
  const meta = resolveActiveMeta(languageId);
  return {
    ...meta,
    builtin: BUILTIN_LOCALES.some((item) => item.id === languageId),
    revision,
  };
}

export function getAvailableLocales(): AvailableLocale[] {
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
  return [...builtins, ...custom];
}

export function isValidLanguageId(id: string): boolean {
  return BUILTIN_LOCALES.some((item) => item.id === id) || customPacks.has(id);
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

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  const locale = resolveActiveMeta().locale || "en";
  try {
    return new Intl.NumberFormat(locale, options).format(value);
  } catch {
    return String(value);
  }
}

export function formatDate(value: number | Date, options?: Intl.DateTimeFormatOptions): string {
  const locale = resolveActiveMeta().locale || "en";
  try {
    return new Intl.DateTimeFormat(locale, options).format(value);
  } catch {
    return String(value);
  }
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
  const meta = getI18nMeta();
  return {
    t,
    tp: tPlural,
    language: meta.locale,
    languageId: meta.id,
    meta,
    languages: getAvailableLocales(),
    dir: meta.dir,
  };
}
