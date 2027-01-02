/**
 * i18n — localization contract unit test: locale pack validation, built-in
 * coverage across 12 languages, reactive translation engine, fallback chains,
 * interpolation/plurals, custom locale packs and document direction.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const tmp = mkdtempSync(path.join(os.tmpdir(), "i18n-unit-"));
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks += 1; };

async function bundle(entry, outfile) {
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, outfile),
    platform: "node",
  });
  return import(pathToFileURL(path.join(tmp, outfile)).href);
}

try {
  const spec = await bundle("src/lib/locale-spec.ts", "locale-spec.mjs");
  const locales = await bundle("src/locales/index.ts", "locales.mjs");
  const i18n = await bundle("src/lib/i18n.ts", "i18n.mjs");
  const format = await bundle("src/lib/format.ts", "format.mjs");
  const registry = await bundle("src/lib/settings-registry.ts", "settings-registry.mjs");

  // 1. Built-in locale metadata.
  const expectedIds = ["en", "zh-CN", "hi", "es", "fr", "ar", "pt-BR", "ru", "bn", "ur", "id", "de"];
  ok(spec.BUILTIN_LOCALES.length === 12, "12 built-in locales");
  ok(expectedIds.every((id, index) => spec.BUILTIN_LOCALES[index].id === id), "built-in locale order and ids");
  ok(spec.BUILTIN_LOCALES.every((meta) => meta.base === "en" && meta.locale === meta.id), "built-ins use en base and locale tags");
  ok(spec.BUILTIN_LOCALES.filter((meta) => meta.dir === "rtl").map((meta) => meta.id).join(",") === "ar,ur", "rtl built-ins are ar and ur");
  ok(spec.ENGLISH_LOCALE.id === "en" && spec.ENGLISH_LOCALE.nativeName === "English", "English locale metadata");

  // 2. Built-in string parity: every locale has every English key, non-empty.
  const english = locales.BUILTIN_STRINGS.en;
  const englishKeys = Object.keys(english);
  ok(englishKeys.length >= 140, "English has full key set (" + englishKeys.length + ")");
  ok(locales.BUILTIN_STRINGS["zh-CN"] && locales.BUILTIN_STRINGS.ru && locales.BUILTIN_STRINGS.ur, "built-in registry exposes all locales");
  for (const id of expectedIds) {
    const pack = locales.BUILTIN_STRINGS[id];
    ok(Boolean(pack), "built-in pack present: " + id);
    const keys = Object.keys(pack);
    const missing = englishKeys.filter((key) => !(key in pack));
    const extra = keys.filter((key) => !(key in english));
    ok(missing.length === 0 && extra.length === 0, `${id} key parity (missing=${missing.slice(0, 3)}, extra=${extra.slice(0, 3)})`);
    ok(keys.every((key) => typeof pack[key] === "string" && pack[key].length > 0), `${id} has non-empty string values`);
  }
  ok(locales.BUILTIN_STRINGS.ru["settings.title"] !== english["settings.title"], "Russian title is localized");
  ok(locales.BUILTIN_STRINGS.ar["settings.title"] !== english["settings.title"], "Arabic title is localized");
  ok(locales.BUILTIN_STRINGS.ur["language.subtitle"] !== english["language.subtitle"], "Urdu copy is localized");

  // 3. Strict pack validation.
  const baseStrings = { "settings.title": "Title", "app.brand": "Nook" };
  const validInput = {
    schema: 1,
    id: "locale-pirate",
    locale: "xx",
    name: "Pirate English",
    nativeName: "Pirate",
    dir: "ltr",
    base: "en",
    version: "1.0.0",
    strings: baseStrings,
  };
  const valid = spec.normalizeLocalePack(validInput);
  ok(valid && valid.builtin === false && valid.id === "locale-pirate", "valid custom pack normalizes");
  ok(spec.isValidLocaleId("locale-pirate") && spec.isValidLocaleId("en") && !spec.isValidLocaleId("pirate"), "locale id validation");
  ok(spec.localeIdFromName("Pirate English") === "locale-pirate-english", "locale id generated from name");
  ok(spec.localeIdFromName("Pirate English", ["locale-pirate-english"]) === "locale-pirate-english-2", "locale id collision suffix");
  ok(spec.localeIdFromName("  ") === "locale-custom", "blank name gets generic id");

  const rejects = [
    ["non-object", null],
    ["missing id", { ...validInput, id: undefined }],
    ["built-in shadow en", { ...validInput, id: "en" }],
    ["built-in shadow case", { ...validInput, id: "EN" }],
    ["bad id", { ...validInput, id: "pirate" }],
    ["unknown key", { ...validInput, extra: true }],
    ["wrong schema", { ...validInput, schema: 2 }],
    ["bad locale", { ...validInput, locale: "english!" }],
    ["bad base", { ...validInput, base: "xx" }],
    ["bad dir", { ...validInput, dir: "up" }],
    ["empty name", { ...validInput, name: "  " }],
    ["empty strings", { ...validInput, strings: {} }],
    ["non-string value", { ...validInput, strings: { "settings.title": 42 } }],
    ["bad key", { ...validInput, strings: { "1bad": "x" } }],
    ["long value", { ...validInput, strings: { "settings.title": "a".repeat(4001) } }],
    ["too many keys", { ...validInput, strings: Object.fromEntries(Array.from({ length: 5001 }, (_, i) => ["k" + i, "v"])) }],
  ];
  for (const [label, input] of rejects) {
    ok(spec.normalizeLocalePack(input) === null, "rejects " + label);
  }
  const bigStrings = Object.fromEntries(Array.from({ length: 100 }, (_, i) => ["key" + String(i).padStart(3, "0"), "x".repeat(4000)]));
  ok(spec.normalizeLocalePack({ ...validInput, strings: bigStrings }) === null, "rejects pack over 256 KB");
  const missingId = spec.normalizeLocalePack({ ...validInput, id: undefined }, { allowMissingId: true });
  ok(missingId && missingId.id === "", "allowMissingId permits empty id");
  const inferredDir = spec.normalizeLocalePack({ ...validInput, locale: "ar-EG", dir: undefined });
  ok(inferredDir && inferredDir.dir === "rtl", "dir inferred from Arabic locale");
  ok(spec.parseLocalePackJson(JSON.stringify(validInput))?.id === "locale-pirate", "parseLocalePackJson accepts JSON");
  ok(spec.parseLocalePackJson("{bad") === null, "parseLocalePackJson rejects broken JSON");

  // 4. Fallback chain.
  const chain = spec.buildLocaleChain("locale-pirate", [valid]);
  ok(JSON.stringify(chain) === JSON.stringify(["locale-pirate", "en"]), "custom pack chain falls back to English");
  const ruPack = spec.normalizeLocalePack({ ...validInput, id: "locale-ru-extra", locale: "ru", base: "ru", strings: { "settings.title": "Заголовок" } });
  const ruChain = spec.buildLocaleChain("locale-ru-extra", [ruPack]);
  ok(JSON.stringify(ruChain) === JSON.stringify(["locale-ru-extra", "ru", "en"]), "custom ru pack chain: custom → ru → en");
  ok(JSON.stringify(spec.buildLocaleChain("missing")) === JSON.stringify(["missing", "en"]), "unknown id chain includes English");

  // 5. Engine defaults and built-in switching.
  const fakeDoc = { documentElement: { lang: "", dir: "", dataset: {} } };
  i18n.resetI18n();
  ok(i18n.getI18nLanguage() === "en", "default engine language is English");
  ok(i18n.getAvailableLocales().length === 12, "available locales lists 12 built-ins");
  ok(i18n.getAvailableLocales().every((item) => item.builtin === true), "built-ins marked builtin");
  ok(i18n.t("settings.title") === "Settings", "English translation lookup");
  ok(i18n.t("language.stringsCount", { count: 12 }) === "12 strings", "interpolation works");
  let notified = 0;
  const unsub = i18n.subscribeI18n(() => { notified += 1; });
  i18n.setI18nLanguage("ru");
  ok(i18n.t("settings.title") === locales.BUILTIN_STRINGS.ru["settings.title"], "Russian lookup via engine");
  ok(i18n.getI18nMeta().dir === "ltr", "Russian direction ltr");
  ok(notified >= 1, "language switch notifies subscribers");
  ok(
    i18n.tPlural("plugins.skillCount", 1) === "1 навык" &&
      i18n.tPlural("plugins.skillCount", 2) === "2 навыка" &&
      i18n.tPlural("plugins.skillCount", 5) === "5 навыков",
    "Russian CLDR plural categories for built-in strings",
  );
  i18n.setI18nLanguage("ar");
  ok(i18n.getI18nMeta().dir === "rtl", "Arabic direction rtl");
  ok(i18n.tPlural("plugins.skillCount", 2) === "2 مهارتان" && i18n.tPlural("plugins.skillCount", 3) === "3 مهارات" && i18n.tPlural("plugins.skillCount", 0) === "0 مهارة", "Arabic CLDR plural categories resolve");
  const meta = i18n.applyLocaleToDocument(fakeDoc);
  ok(meta.id === "ar" && fakeDoc.documentElement.lang === "ar" && fakeDoc.documentElement.dir === "rtl", "document lang/dir applied for Arabic");
  ok(fakeDoc.documentElement.dataset.uiLanguage === "ar" && fakeDoc.documentElement.dataset.uiDir === "rtl", "document dataset reflects locale");
  i18n.setI18nLanguage("zh-CN");
  ok(i18n.getI18nLanguage() === "zh-CN", "zh-CN language id accepted");
  ok(i18n.getI18nMeta().locale === "zh-CN", "locale tag metadata for zh-CN");
  ok(i18n.t("settings.title") === locales.BUILTIN_STRINGS["zh-CN"]["settings.title"], "Chinese lookup");
  i18n.setI18nLanguage("not-a-language");
  ok(i18n.getI18nLanguage() === "en", "unknown language falls back to English");
  unsub();

  // 6. All built-in translations resolvable for every key.
  for (const id of expectedIds) {
    i18n.setI18nLanguage(id);
    let missing = 0;
    for (const key of englishKeys) {
      const value = i18n.t(key);
      if (!value || value === key) missing += 1;
    }
    ok(missing === 0, `${id}: all ${englishKeys.length} keys translate`);
  }
  i18n.setI18nLanguage("en");

  // 7. Custom packs: validation, fallback, interpolation, plurals and updates.
  const customPack = {
    schema: 1,
    id: "locale-pirate",
    locale: "xx",
    name: "Pirate English",
    nativeName: "Pirate",
    dir: "ltr",
    base: "en",
    version: "1.0.0",
    strings: {
      "settings.title": "Ship Settings",
      "language.subtitle": "Pick yer tongue, matey",
      "items.one": "{count} doubloon",
      "items.other": "{count} doubloons",
    },
  };
  const accepted = i18n.setCustomLocalePacks([customPack, { ...customPack, id: "en", strings: { "settings.title": "Hacked" } }, "garbage"]);
  ok(accepted.length === 1 && accepted[0].id === "locale-pirate", "custom pack accepted, built-in shadow rejected");
  ok(i18n.getAvailableLocales().length === 13, "available locales includes custom pack");
  ok(i18n.isValidLanguageId("locale-pirate") && !i18n.isValidLanguageId("pirate"), "engine validates custom id");
  const beforeRev = i18n.getI18nRevision();
  i18n.setI18nLanguage("locale-pirate");
  ok(i18n.t("settings.title") === "Ship Settings", "custom pack overrides base English");
  ok(i18n.t("appearance.title") === locales.BUILTIN_STRINGS.en["appearance.title"], "missing custom key falls back to English");
  ok(i18n.t("language.stringsCount", { count: 3 }) === english["language.stringsCount"].replace("{count}", "3"), "fallback strings still interpolate");
  ok(i18n.getI18nMeta().dir === "ltr" && i18n.getI18nMeta().nativeName === "Pirate", "custom meta reflected");
  ok(i18n.tPlural("items", 1) === "1 doubloon", "plural one");
  ok(i18n.tPlural("items", 4) === "4 doubloons", "plural other");
  const ruCustom = {
    schema: 1,
    id: "locale-ru-extra",
    locale: "ru",
    name: "Russian Extra",
    nativeName: "Русский+",
    dir: "ltr",
    base: "ru",
    version: "1.0.0",
    strings: {
      "settings.title": "Особые настройки",
      "apples.one": "{count} яблоко",
      "apples.few": "{count} яблока",
      "apples.many": "{count} яблок",
      "apples.other": "{count} яблока",
    },
  };
  i18n.setCustomLocalePacks([customPack, ruCustom]);
  const revAfterCustom = i18n.getI18nRevision();
  ok(revAfterCustom > beforeRev, "custom pack registration bumps revision");
  i18n.setI18nLanguage("locale-ru-extra");
  ok(i18n.t("settings.title") === "Особые настройки", "custom overrides base ru");
  ok(i18n.t("appearance.title") === locales.BUILTIN_STRINGS.ru["appearance.title"], "missing key falls back to base ru, not en");
  ok(i18n.tPlural("apples", 2) === "2 яблока" && i18n.tPlural("apples", 5) === "5 яблок", "Russian plural categories resolve");
  ok(i18n.t("app.settings") === locales.BUILTIN_STRINGS.ru["app.settings"], "fallback to base ru key");
  const updated = { ...customPack, strings: { ...customPack.strings, "settings.title": "Updated Ship Settings" } };
  const revBeforeUpdate = i18n.getI18nRevision();
  i18n.setCustomLocalePacks([updated, ruCustom]);
  ok(i18n.getI18nRevision() > revBeforeUpdate, "same-id pack update notifies subscribers");
  i18n.setI18nLanguage("locale-pirate");
  ok(i18n.t("settings.title") === "Updated Ship Settings", "updated pack content takes effect");
  i18n.setCustomLocalePacks([ruCustom]);
  ok(i18n.getI18nLanguage() === "en", "removing active custom pack falls back to English");
  ok(!i18n.isValidLanguageId("locale-pirate") && i18n.isValidLanguageId("locale-ru-extra") && i18n.getAvailableLocales().length === 13, "removed pack no longer available, retained pack stays");
  ok(i18n.getCustomLocalePacks().length === 1, "getCustomLocalePacks reflects state");

  // 8. Formatting helpers.
  i18n.setI18nLanguage("ru");
  const formatted = i18n.formatNumber(1234.5);
  ok(formatted.includes(",") && !formatted.includes("."), "formatNumber uses Russian locale: " + formatted);
  const date = i18n.formatDate(new Date("2026-01-15T12:00:00Z"), { day: "numeric", month: "long", year: "numeric" });
  ok(typeof date === "string" && date.length > 0 && /2026/.test(date), "formatDate produces localized date: " + date);
  i18n.resetI18n();
  ok(i18n.getI18nLanguage() === "en" && i18n.getAvailableLocales().length === 12, "resetI18n restores defaults");

  // 9. Shared UI preference validation accepts custom locale ids.
  ok(registry.parseUiPrefsPatch({ uiLanguage: "locale-pirate" }).uiLanguage === "locale-pirate", "parseUiPrefsPatch accepts custom locale-* id");
  ok(registry.normalizeUiPrefs({ uiLanguage: "locale-pirate" }).uiLanguage === "locale-pirate", "normalizeUiPrefs accepts custom locale-* id");
  ok(registry.parseUiPrefsPatch({ uiLanguage: "en" }).uiLanguage === "en" && registry.parseUiPrefsPatch({ uiLanguage: "zh-CN" }).uiLanguage === "zh-CN", "parseUiPrefsPatch accepts built-ins");
  const invalidLanguages = ["locale-", "locale-UPPER", "pirate", "locale-" + "a".repeat(60), "EN", "english"];
  for (const bad of invalidLanguages) {
    let rejected = false;
    try { registry.parseUiPrefsPatch({ uiLanguage: bad }); } catch { rejected = true; }
    ok(rejected, "parseUiPrefsPatch rejects invalid language: " + bad);
    ok(registry.normalizeUiPrefs({ uiLanguage: bad }).uiLanguage !== bad, "normalizeUiPrefs ignores invalid language: " + bad);
  }

  // 10. Snapshot caching, translation-cache invalidation and Intl formatter reuse.
  const enMeta = i18n.getI18nMeta();
  ok(enMeta === i18n.getI18nMeta(), "meta snapshot is stable while locale state is unchanged");
  const enLocales = i18n.getAvailableLocales();
  ok(enLocales === i18n.getAvailableLocales(), "available locales snapshot is stable while pack state is unchanged");
  i18n.setI18nLanguage("ru");
  const ruMeta = i18n.getI18nMeta();
  ok(ruMeta !== enMeta && ruMeta.locale === "ru" && ruMeta.revision > enMeta.revision, "language switch produces a fresh meta snapshot");
  ok(i18n.getAvailableLocales() === enLocales, "available locales cache is reused across language switches");
  ok(i18n.t("settings.title") === locales.BUILTIN_STRINGS.ru["settings.title"] && i18n.t("settings.title") === locales.BUILTIN_STRINGS.ru["settings.title"], "cached translation lookup keeps Russian value");

  const cachePackA = {
    schema: 1,
    id: "locale-cache-a",
    locale: "es-MX",
    name: "Cache A",
    nativeName: "Cache A",
    dir: "ltr",
    base: "en",
    version: "1.0.0",
    strings: { "settings.title": "Cache A Title" },
  };
  const cachePackB = {
    schema: 1,
    id: "locale-cache-b",
    locale: "fr-CA",
    name: "Cache B",
    nativeName: "Cache B",
    dir: "ltr",
    base: "en",
    version: "1.0.0",
    strings: { "settings.title": "Cache B Title" },
  };
  i18n.setCustomLocalePacks([cachePackA, cachePackB]);
  const withPacks = i18n.getAvailableLocales();
  ok(withPacks !== enLocales && withPacks.length === 14 && withPacks.some((item) => item.id === "locale-cache-a" && !item.builtin), "custom pack registration refreshes available locales snapshot");
  i18n.setI18nLanguage("locale-cache-a");
  ok(i18n.t("settings.title") === "Cache A Title", "custom pack cache lookup uses fresh pack");
  ok(i18n.t("appearance.title") === locales.BUILTIN_STRINGS.en["appearance.title"], "missing custom pack key falls back to English");
  const cachePackAUpdated = {
    ...cachePackA,
    strings: {
      ...cachePackA.strings,
      "settings.title": "Cache A Updated",
      "appearance.title": "Cache A Appearance",
    },
  };
  i18n.setCustomLocalePacks([cachePackAUpdated, cachePackB]);
  ok(i18n.t("settings.title") === "Cache A Updated", "same-id pack update invalidates cached translation");
  ok(i18n.t("appearance.title") === "Cache A Appearance", "pack update invalidates cached English fallback lookup");
  ok(i18n.getAvailableLocales() !== withPacks, "pack update refreshes available locales snapshot");
  i18n.setCustomLocalePacks([cachePackA, cachePackB]);
  ok(i18n.t("appearance.title") === locales.BUILTIN_STRINGS.en["appearance.title"], "removing overridden key invalidates cached translation");

  const originalNumberFormat = Intl.NumberFormat;
  const originalDateTimeFormat = Intl.DateTimeFormat;
  const originalPluralRules = Intl.PluralRules;
  let numberConstructed = 0;
  let dateConstructed = 0;
  let pluralConstructed = 0;
  Intl.NumberFormat = new Proxy(originalNumberFormat, {
    construct(target, args) {
      numberConstructed += 1;
      return new target(...args);
    },
  });
  Intl.DateTimeFormat = new Proxy(originalDateTimeFormat, {
    construct(target, args) {
      dateConstructed += 1;
      return new target(...args);
    },
  });
  Intl.PluralRules = new Proxy(originalPluralRules, {
    construct(target, args) {
      pluralConstructed += 1;
      return new target(...args);
    },
  });
  try {
    i18n.setI18nLanguage("locale-cache-a");
    const aNum1 = i18n.formatNumber(1234.5);
    const aNum2 = i18n.formatNumber(99);
    ok(aNum1.length > 0 && aNum2.length > 0 && aNum1 !== aNum2, "formatNumber returns localized values");
    ok(numberConstructed === 1, "formatNumber reuses cached Intl.NumberFormat per locale/options");
    const aDate1 = i18n.formatDate(new Date("2026-01-15T12:00:00Z"), { month: "long", day: "numeric" });
    const aDate2 = i18n.formatDate(new Date("2026-02-15T12:00:00Z"), { day: "numeric", month: "long" });
    ok(aDate1.length > 0 && aDate2.length > 0 && aDate1 !== aDate2, "formatDate returns localized values");
    ok(dateConstructed === 1, "formatDate caches equivalent option objects");
    i18n.tPlural("plugins.skillCount", 1);
    i18n.tPlural("plugins.skillCount", 2);
    i18n.tPlural("plugins.skillCount", 5);
    ok(pluralConstructed === 1, "tPlural reuses cached Intl.PluralRules per locale");
    i18n.setI18nLanguage("locale-cache-b");
    i18n.formatNumber(1234.5);
    i18n.formatNumber(55);
    ok(numberConstructed === 2, "locale switch builds one new number formatter");
    i18n.formatDate(new Date("2026-01-15T12:00:00Z"), { month: "long", day: "numeric" });
    i18n.formatDate(new Date("2026-02-15T12:00:00Z"), { month: "long", day: "numeric" });
    ok(dateConstructed === 2, "locale switch builds one new date formatter");
    i18n.tPlural("plugins.skillCount", 1);
    i18n.tPlural("plugins.skillCount", 2);
    ok(pluralConstructed === 2, "locale switch builds one new plural rules instance");
  } finally {
    Intl.NumberFormat = originalNumberFormat;
    Intl.DateTimeFormat = originalDateTimeFormat;
    Intl.PluralRules = originalPluralRules;
  }

  let formatDateConstructed = 0;
  let formatNumberConstructed = 0;
  Intl.NumberFormat = new Proxy(originalNumberFormat, {
    construct(target, args) {
      formatNumberConstructed += 1;
      return new target(...args);
    },
  });
  Intl.DateTimeFormat = new Proxy(originalDateTimeFormat, {
    construct(target, args) {
      formatDateConstructed += 1;
      return new target(...args);
    },
  });
  try {
    const now = Date.now();
    ok(format.formatTime(now).length > 0 && format.formatTime(now).length > 0, "formatTime returns localized time");
    ok(formatDateConstructed === 1, "formatTime reuses cached DateTimeFormat");
    ok(format.formatClockTime(now).length > 0 && formatDateConstructed === 2, "formatClockTime caches its formatter");
    ok(format.formatDateTimeFull(now).length > 0 && formatDateConstructed === 3, "formatDateTimeFull caches its formatter");
    const n1 = format.formatNumber(1234);
    const n2 = format.formatNumber(4321);
    ok(n1.length > 0 && n2.length > 0 && formatNumberConstructed === 1, "formatNumber reuses cached NumberFormat");
    const k1 = format.formatNumber(12000);
    const k2 = format.formatNumber(25000);
    ok(k1.includes("k") && k2.includes("k") && formatNumberConstructed === 2, "compact formatNumber reuses cached fraction formatter");
  } finally {
    Intl.NumberFormat = originalNumberFormat;
    Intl.DateTimeFormat = originalDateTimeFormat;
    Intl.PluralRules = originalPluralRules;
  }
  i18n.setCustomLocalePacks([]);
  i18n.resetI18n();

  console.log("I18N_OK " + JSON.stringify({ checks, builtins: expectedIds.length, keys: englishKeys.length }));
} finally {
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}
