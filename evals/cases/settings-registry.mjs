/**
 * settings-registry — unit contract for Pi Nook v0.4.0 settings foundation:
 * canonical 18-category registry (order, labels, sections, shell flags, search,
 * deep links), UiPrefs defaults/normalization/strict patch parsing, per-profile
 * prefs persistence (global ui + per-profile themeId, atomic 0600, unknown-key
 * preservation) and safe `<agentDir>/settings.json` snapshots/patches.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { deepStrictEqual } from "node:assert";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const tmp = mkdtempSync(path.join(os.tmpdir(), "settings-registry-unit-"));
const xdg = path.join(tmp, "xdg");
mkdirSync(xdg, { recursive: true });
process.env.XDG_CONFIG_HOME = xdg;

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  if (!cond) throw new Error("ASSERT: " + msg);
};
const eq = (actual, expected, msg) => {
  checks += 1;
  try {
    deepStrictEqual(actual, expected);
  } catch (error) {
    throw new Error("ASSERT: " + msg + ": " + (error?.message || String(error)));
  }
};
const throws = (fn, pattern, msg) => {
  checks += 1;
  let caught = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  if (!caught) throw new Error("ASSERT: " + msg + " (did not throw)");
  const text = String(caught?.message || caught);
  if (pattern && !pattern.test(text)) {
    throw new Error("ASSERT: " + msg + " (unexpected error: " + text + ")");
  }
};
const sortedKeys = (value) => Object.keys(value).sort();

const prefsDir = (base) => path.join(base, "pi-nook");
const prefsJsonPath = (base) => path.join(prefsDir(base), "prefs.json");
const writePrefsRaw = (base, data, mode = 0o600) => {
  mkdirSync(prefsDir(base), { recursive: true });
  const file = prefsJsonPath(base);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode });
  chmodSync(file, mode);
  return file;
};
const readPrefsRaw = (base) => JSON.parse(readFileSync(prefsJsonPath(base), "utf8"));
const modeOf = (file) => statSync(file).mode & 0o777;
const assertNoTempArtifacts = (dir, label) => {
  const names = readdirSync(dir);
  ok(!names.some((name) => /\.tmp-|\.lock$/.test(name)), `${label}: no temp/lock artifacts left (${names.join(", ")})`);
};

try {
  await build({
    entryPoints: ["src/lib/settings-registry.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "settings-registry.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["electron/prefs.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "prefs-backend.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["electron/pi-settings.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "pi-settings-backend.mjs"),
    platform: "node",
  });
  const registry = await import(pathToFileURL(path.join(tmp, "settings-registry.mjs")).href);
  const prefs = await import(pathToFileURL(path.join(tmp, "prefs-backend.mjs")).href);
  const piSettings = await import(pathToFileURL(path.join(tmp, "pi-settings-backend.mjs")).href);

  // 1. Category registry: exact 18 categories, order, labels, icons, sections.
  const expectedCategories = [
    ["general", "General", "adjustments"],
    ["appearance", "Appearance & Themes", "palette"],
    ["focus", "Focus & Coach", "target"],
    ["language", "Language & Region", "language"],
    ["chat", "Chat & Composer", "message"],
    ["agent", "Agent & Delegation", "bot"],
    ["routines", "Routines & Automations", "clock"],
    ["models", "Models & Providers", "cpu"],
    ["permissions", "Permissions & Sandbox", "shield"],
    ["secrets", "Secrets & Vault", "key"],
    ["memory", "Memory & Context", "brain"],
    ["extensions", "Extensions (Skills/Plugins/MCP/LSP)", "puzzle"],
    ["integrations", "Integrations", "plug"],
    ["editor", "Editor & IDE", "code"],
    ["voice", "Voice & Speech", "microphone"],
    ["accessibility", "Accessibility & Reading", "accessibility"],
    ["remote", "Remote Access", "radio"],
    ["about", "Data, Diagnostics & About", "info"],
  ];
  ok(Array.isArray(registry.SETTINGS_CATEGORIES), "SETTINGS_CATEGORIES is an array");
  ok(registry.SETTINGS_CATEGORIES.length === 18, `exactly 18 categories: ${registry.SETTINGS_CATEGORIES.length}`);
  eq(
    registry.SETTINGS_CATEGORIES.map((category) => [category.id, category.label, category.icon]),
    expectedCategories,
    "category ids, labels and icons match canonical order",
  );
  eq(
    [...registry.SETTINGS_CATEGORY_IDS],
    expectedCategories.map(([id]) => id),
    "SETTINGS_CATEGORY_IDS mirrors category order",
  );
  ok(new Set(registry.SETTINGS_CATEGORY_IDS).size === 18, "SETTINGS_CATEGORY_IDS are unique");

  const expectedSections = {
    general: ["startup", "notifications", "updates"],
    appearance: ["themes", "theme-studio", "nook-style", "density"],
    focus: ["next-action", "sessions", "notifications"],
    language: ["ui-language", "locale-packs", "formats"],
    chat: ["composer", "messages", "context-usage", "behavior"],
    agent: ["delegation", "permissions-summary", "tools", "loop"],
    routines: ["list", "triggers", "run-history"],
    models: ["defaults", "providers", "routing"],
    permissions: ["mode", "tool-rules", "bash-presets", "sandbox"],
    secrets: ["vault", "env", "backup"],
    memory: ["memory-docs", "facts", "project-map", "context"],
    extensions: ["skills", "plugins", "mcp", "lsp"],
    integrations: ["providers", "browser", "search"],
    editor: ["workspace", "editor-prefs", "inline-ai"],
    voice: ["dictation", "stt", "read-aloud"],
    accessibility: ["dyslexia", "reading-mode", "motion", "contrast"],
    remote: ["accounts", "pairing", "audit"],
    about: ["data", "diagnostics", "migration", "version"],
  };
  const shellSections = {
    "routines/run-history": true,
    "extensions/plugins": true,
    "editor/editor-prefs": true,
    "editor/inline-ai": true,
    "voice/dictation": true,
    "voice/stt": true,
    "voice/read-aloud": true,
    "remote/accounts": true,
    "remote/pairing": true,
    "remote/audit": true,
  };
  let sectionCount = 0;
  for (const category of registry.SETTINGS_CATEGORIES) {
    ok(typeof category.description === "string" && category.description.length > 0, `${category.id}: description non-empty`);
    ok(Array.isArray(category.keywords) && category.keywords.length > 0, `${category.id}: keywords non-empty`);
    ok(Array.isArray(category.sections) && category.sections.length > 0, `${category.id}: sections non-empty`);
    eq(category.sections.map((section) => section.id), expectedSections[category.id], `${category.id}: section ids/order`);
    ok(new Set(category.sections.map((section) => section.id)).size === category.sections.length, `${category.id}: section ids unique`);
    for (const section of category.sections) {
      sectionCount += 1;
      ok(typeof section.id === "string" && section.id.length > 0, `${category.id}: section id`);
      ok(typeof section.title === "string" && section.title.length > 0, `${category.id}/${section.id}: section title`);
      ok(Array.isArray(section.keywords) && section.keywords.length > 0, `${category.id}/${section.id}: section keywords`);
      const shouldBeShell = Boolean(shellSections[`${category.id}/${section.id}`]);
      ok(Boolean(section.shell) === shouldBeShell, `${category.id}/${section.id}: shell=${shouldBeShell}`);
    }
  }
  ok(sectionCount > 50, `registry defines >50 sections (${sectionCount})`);

  // 2. Legacy mapping and canonicalization.
  eq([...registry.LEGACY_SETTINGS_CATEGORY_IDS], ["diagnostics", "advanced"], "LEGACY_SETTINGS_CATEGORY_IDS");
  eq(registry.LEGACY_SETTINGS_CATEGORY_MAP, { diagnostics: "about", advanced: "about" }, "legacy map diagnostics/advanced -> about");
  ok(registry.canonicalSettingsCategory("general") === "general", "canonical general");
  ok(registry.canonicalSettingsCategory("about") === "about", "canonical about");
  ok(registry.canonicalSettingsCategory("diagnostics") === "about", "legacy diagnostics -> about");
  ok(registry.canonicalSettingsCategory("advanced") === "about", "legacy advanced -> about");
  for (const bad of ["unknown", "General", "", null, undefined, 42, {}, [], "toString", "__proto__"]) {
    ok(registry.canonicalSettingsCategory(bad) === null, `canonicalSettingsCategory rejects ${JSON.stringify(bad)}`);
  }
  ok(registry.getSettingsCategory("general")?.id === "general", "getSettingsCategory canonical");
  ok(registry.getSettingsCategory("diagnostics") === registry.getSettingsCategory("about"), "getSettingsCategory legacy diagnostics resolves to about def");
  ok(registry.getSettingsCategory("advanced") === registry.getSettingsCategory("about"), "getSettingsCategory legacy advanced resolves to about def");
  ok(registry.getSettingsCategory("nope") === null && registry.getSettingsCategory(null) === null, "getSettingsCategory unknown -> null");

  // 3. Search: case-insensitive, scored/ordered, limit respected, empty -> [].
  eq(registry.searchSettings(""), [], "empty query returns []");
  eq(registry.searchSettings("   "), [], "whitespace query returns []");
  eq(registry.searchSettings("e", 0), [], "limit 0 returns []");
  const themeStudio = registry.searchSettings("Theme Studio");
  ok(themeStudio.length > 0 && themeStudio[0].category === "appearance" && themeStudio[0].sectionId === "theme-studio", "search 'Theme Studio' finds appearance/theme-studio first: " + JSON.stringify(themeStudio[0]));
  ok(themeStudio[0].categoryLabel === "Appearance & Themes" && /theme studio/i.test(themeStudio[0].sectionTitle || ""), "theme studio result labels");
  ok(typeof themeStudio[0].score === "number" && themeStudio[0].score > 0, "theme studio score positive");
  const language = registry.searchSettings("language");
  ok(language.length > 0 && language[0].category === "language" && language[0].categoryLabel === "Language & Region", "search 'language' finds language category first: " + JSON.stringify(language[0]));
  ok(language.some((hit) => hit.category === "language" && hit.sectionId === "ui-language"), "search 'language' includes ui-language section");
  const languagePack = registry.searchSettings("language pack");
  ok(languagePack.some((hit) => hit.category === "language" && hit.sectionId === "locale-packs"), "search 'language pack' finds locale-packs: " + JSON.stringify(languagePack.map((h) => [h.category, h.sectionId, h.score])));
  const remote = registry.searchSettings("REMOTE");
  ok(remote.length > 0 && remote[0].category === "remote", "search 'REMOTE' is case-insensitive and finds remote category: " + JSON.stringify(remote[0]));
  ok(remote.some((hit) => hit.category === "remote" && hit.sectionId === "pairing"), "search 'REMOTE' includes pairing section");
  const plugin = registry.searchSettings("plugin");
  ok(plugin.length > 0 && plugin[0].category === "extensions", "search 'plugin' finds extensions first: " + JSON.stringify(plugin[0]));
  ok(plugin.some((hit) => hit.category === "extensions" && hit.sectionId === "plugins"), "search 'plugin' includes plugins section");
  const nook = registry.searchSettings("nook");
  ok(nook.some((hit) => hit.category === "appearance" && hit.sectionId === "nook-style"), "search 'nook' finds nook-style");
  const notifications = registry.searchSettings("notifications");
  ok(notifications.length > 0 && notifications[0].category === "general" && notifications[0].sectionId === "notifications", "search 'notifications' finds general/notifications first: " + JSON.stringify(notifications[0]));
  ok(notifications.some((hit) => hit.category === "focus" && hit.sectionId === "notifications"), "search 'notifications' includes focus notifications");
  const limited = registry.searchSettings("e", 3);
  ok(limited.length <= 3 && limited.length > 0, `search limit respected: ${limited.length} <= 3`);
  ok(registry.searchSettings("e", 1).length === 1, "search limit 1 returns one result");
  ok(registry.searchSettings("e", 500).length <= 100, "search clamps extreme limit to 100");
  for (const hits of [themeStudio, language, remote, plugin, notifications, limited]) {
    for (let index = 1; index < hits.length; index += 1) {
      ok(hits[index - 1].score >= hits[index].score, "search results sorted by descending score");
    }
    for (const hit of hits) {
      ok(typeof hit.category === "string" && typeof hit.categoryLabel === "string" && hit.score > 0, "search result shape");
      ok(hit.sectionId === undefined || typeof hit.sectionTitle === "string", "search section title present with sectionId");
    }
  }

  // 4. Deep links: validate category/section, canonicalize legacy ids.
  eq(registry.settingsDeepLink({ category: "appearance", section: "theme-studio" }), { category: "appearance", section: "theme-studio" }, "deep link canonical section");
  eq(registry.settingsDeepLink({ category: "appearance" }), { category: "appearance" }, "deep link without section omits section key");
  eq(registry.settingsDeepLink({ category: "general", section: undefined }), { category: "general" }, "deep link undefined section treated as absent");
  eq(registry.settingsDeepLink({ category: "diagnostics" }), { category: "about" }, "deep link legacy diagnostics -> about");
  eq(registry.settingsDeepLink({ category: "advanced", section: "version" }), { category: "about", section: "version" }, "deep link legacy advanced + valid about section");
  eq(registry.settingsDeepLink({ category: "diagnostics", section: "diagnostics" }), { category: "about", section: "diagnostics" }, "deep link legacy diagnostics section resolves in about");
  for (const [label, input] of [
    ["null", null],
    ["array", []],
    ["empty object", {}],
    ["unknown category", { category: "nope" }],
    ["unknown section", { category: "general", section: "themes" }],
    ["missing section", { category: "appearance", section: "nope" }],
    ["non-string section", { category: "appearance", section: 42 }],
    ["empty section", { category: "appearance", section: "" }],
    ["legacy unknown section", { category: "advanced", section: "nope" }],
    ["prototype category", { category: "toString" }],
  ]) {
    ok(registry.settingsDeepLink(input) === null, `deep link rejects ${label}`);
  }

  // 5. UiPrefs defaults.
  const expectedDefaults = {
    themeId: "nocturne",
    uiLanguage: "en",
    density: "comfortable",
    contrast: "normal",
    focusMode: "off",
    focusNextAction: true,
    focusSuggestBusy: false,
    notifications: true,
    reducedMotion: false,
    fontScale: "medium",
    showNewChatSections: true,
    onboardingVersion: 0,
    whatsNewSeenVersion: "",
    ide: { wordWrap: false, fontSize: 14, tabSize: 2, autoSave: true },
    dyslexiaFont: false,
    readingMode: false,
    readingWidth: "medium",
    readingLineHeight: "normal",
    readingLetterSpacing: "normal",
    bionicReading: false,
    readingRuler: false,
    readerFontSize: 18,
  };
  eq(registry.DEFAULT_UI_PREFS, expectedDefaults, "DEFAULT_UI_PREFS exact values");
  eq(registry.normalizeUiPrefs(null), expectedDefaults, "normalizeUiPrefs(null) -> defaults");
  eq(registry.normalizeUiPrefs(undefined), expectedDefaults, "normalizeUiPrefs(undefined) -> defaults");
  eq(registry.normalizeUiPrefs([]), expectedDefaults, "normalizeUiPrefs(array) -> defaults");
  eq(registry.normalizeUiPrefs("nope"), expectedDefaults, "normalizeUiPrefs(string) -> defaults");

  // 6. normalizeUiPrefs: valid overrides, partial ide merge, drop invalid/unknown, no mutation.
  const rawValid = {
    themeId: "theme-ocean",
    uiLanguage: "zh-CN",
    density: "compact",
    contrast: "high",
    focusMode: "outline",
    focusNextAction: false,
    focusSuggestBusy: true,
    notifications: false,
    reducedMotion: true,
    fontScale: "large",
    showNewChatSections: false,
    onboardingVersion: 7,
    whatsNewSeenVersion: "0.4.0",
    ide: { wordWrap: true, fontSize: 16, tabSize: 4, autoSave: false },
    dyslexiaFont: true,
    readingMode: true,
    readingWidth: "wide",
    readingLineHeight: "loose",
    readingLetterSpacing: "wide",
    bionicReading: true,
    readingRuler: false,
    readerFontSize: 22,
    unknownTop: "drop",
  };
  const rawValidCopy = JSON.stringify(rawValid);
  const normalized = registry.normalizeUiPrefs(rawValid);
  eq(
    normalized,
    {
      themeId: "theme-ocean",
      uiLanguage: "zh-CN",
      density: "compact",
      contrast: "high",
      focusMode: "outline",
      focusNextAction: false,
      focusSuggestBusy: true,
      notifications: false,
      reducedMotion: true,
      fontScale: "large",
      showNewChatSections: false,
      onboardingVersion: 7,
      whatsNewSeenVersion: "0.4.0",
      ide: { wordWrap: true, fontSize: 16, tabSize: 4, autoSave: false },
      dyslexiaFont: true,
      readingMode: true,
      readingWidth: "wide",
      readingLineHeight: "loose",
      readingLetterSpacing: "wide",
      bionicReading: true,
      readingRuler: false,
      readerFontSize: 22,
    },
    "normalizeUiPrefs merges valid fields",
  );
  ok(!("unknownTop" in normalized), "normalizeUiPrefs drops unknown top-level keys");
  ok(JSON.stringify(rawValid) === rawValidCopy, "normalizeUiPrefs does not mutate input");
  eq(
    registry.normalizeUiPrefs({ themeId: "theme-ocean", ide: { fontSize: 20 } }).ide,
    { wordWrap: false, fontSize: 20, tabSize: 2, autoSave: true },
    "normalizeUiPrefs merges partial ide over default ide",
  );
  const normalizedBad = registry.normalizeUiPrefs({
    themeId: "Bad Theme!",
    uiLanguage: "EN",
    density: "cozy",
    contrast: "medium",
    focusMode: "on",
    focusNextAction: "yes",
    focusSuggestBusy: 1,
    notifications: "false",
    reducedMotion: 1,
    fontScale: "huge",
    showNewChatSections: "yes",
    onboardingVersion: -1,
    whatsNewSeenVersion: "x".repeat(41),
    ide: { wordWrap: "true", fontSize: 99, tabSize: 3, autoSave: null, unknown: true },
    dyslexiaFont: "yes",
    readingMode: 1,
    readingWidth: "giant",
    readingLineHeight: "huge",
    readingLetterSpacing: "tight",
    bionicReading: "on",
    readingRuler: null,
    readerFontSize: 30,
  });
  eq(normalizedBad, expectedDefaults, "normalizeUiPrefs drops every invalid field");
  const normalizedBoundary = registry.normalizeUiPrefs({
    themeId: "a".repeat(64),
    uiLanguage: "pt-BR",
    onboardingVersion: 100000,
    whatsNewSeenVersion: "x".repeat(40),
    ide: { fontSize: 10, tabSize: 8 },
    readingWidth: "narrow",
    readingLineHeight: "relaxed",
    readingLetterSpacing: "wide",
    readerFontSize: 28,
  });
  ok(normalizedBoundary.themeId === "a".repeat(64) && normalizedBoundary.uiLanguage === "pt-BR", "normalizeUiPrefs accepts theme/language boundaries");
  ok(normalizedBoundary.onboardingVersion === 100000 && normalizedBoundary.whatsNewSeenVersion.length === 40, "normalizeUiPrefs accepts version/seen-version boundaries");
  ok(normalizedBoundary.ide.fontSize === 10 && normalizedBoundary.ide.tabSize === 8, "normalizeUiPrefs accepts ide boundaries");
  ok(normalizedBoundary.readingWidth === "narrow" && normalizedBoundary.readingLineHeight === "relaxed" && normalizedBoundary.readingLetterSpacing === "wide" && normalizedBoundary.readerFontSize === 28, "normalizeUiPrefs accepts reading preference values/boundaries");

  // 7. parseUiPrefsPatch: strict IPC validation + partial ide + no mutation.
  eq(registry.parseUiPrefsPatch({}), {}, "parseUiPrefsPatch accepts empty object");
  const patchInput = { themeId: "theme-ocean", notifications: false, ide: { fontSize: 16 } };
  const patchCopy = JSON.stringify(patchInput);
  eq(registry.parseUiPrefsPatch(patchInput), { themeId: "theme-ocean", notifications: false, ide: { fontSize: 16 } }, "parseUiPrefsPatch returns sanitized partial");
  ok(JSON.stringify(patchInput) === patchCopy, "parseUiPrefsPatch does not mutate input");
  eq(registry.parseUiPrefsPatch({ ide: {} }), { ide: {} }, "parseUiPrefsPatch accepts empty ide object");
  eq(
    registry.parseUiPrefsPatch({
      themeId: "t".repeat(64),
      uiLanguage: "zh-Hans-CN",
      density: "spacious",
      contrast: "high",
      focusMode: "dim",
      focusNextAction: true,
      focusSuggestBusy: true,
      notifications: true,
      reducedMotion: false,
      fontScale: "small",
      showNewChatSections: true,
      onboardingVersion: 100000,
      whatsNewSeenVersion: "v".repeat(40),
      ide: { wordWrap: true, fontSize: 24, tabSize: 8, autoSave: false },
      dyslexiaFont: true,
      readingMode: true,
      readingWidth: "narrow",
      readingLineHeight: "relaxed",
      readingLetterSpacing: "wide",
      bionicReading: true,
      readingRuler: true,
      readerFontSize: 14,
    }),
    {
      themeId: "t".repeat(64),
      uiLanguage: "zh-Hans-CN",
      density: "spacious",
      contrast: "high",
      focusMode: "dim",
      focusNextAction: true,
      focusSuggestBusy: true,
      notifications: true,
      reducedMotion: false,
      fontScale: "small",
      showNewChatSections: true,
      onboardingVersion: 100000,
      whatsNewSeenVersion: "v".repeat(40),
      ide: { wordWrap: true, fontSize: 24, tabSize: 8, autoSave: false },
      dyslexiaFont: true,
      readingMode: true,
      readingWidth: "narrow",
      readingLineHeight: "relaxed",
      readingLetterSpacing: "wide",
      bionicReading: true,
      readingRuler: true,
      readerFontSize: 14,
    },
    "parseUiPrefsPatch accepts full valid boundary patch",
  );
  for (const [label, input] of [
    ["null", null],
    ["undefined", undefined],
    ["array", []],
    ["string", "x"],
    ["number", 7],
    ["boolean", true],
  ]) {
    throws(() => registry.parseUiPrefsPatch(input), /plain object/, `parseUiPrefsPatch rejects non-object ${label}`);
  }
  throws(() => registry.parseUiPrefsPatch({ bogus: true }), /Unsupported UI preference: bogus/, "parseUiPrefsPatch rejects unknown top-level key");
  throws(() => registry.parseUiPrefsPatch({ themeId: "ok", bogus: 1 }), /Unsupported UI preference: bogus/, "parseUiPrefsPatch rejects unknown key alongside valid key");
  throws(() => registry.parseUiPrefsPatch(JSON.parse('{"__proto__":{"polluted":true}}')), /Unsupported UI preference/, "parseUiPrefsPatch rejects __proto__ own key");
  throws(() => registry.parseUiPrefsPatch({ constructor: "x" }), /Unsupported UI preference/, "parseUiPrefsPatch rejects constructor key");
  throws(() => registry.parseUiPrefsPatch({ prototype: "x" }), /Unsupported UI preference/, "parseUiPrefsPatch rejects prototype key");
  throws(() => registry.parseUiPrefsPatch({ ide: { constructor: true } }), /Unsupported UI preference/, "parseUiPrefsPatch rejects constructor in ide");
  throws(() => registry.parseUiPrefsPatch({ ide: JSON.parse('{"__proto__":{"x":1}}') }), /Unsupported UI preference/, "parseUiPrefsPatch rejects __proto__ in ide");
  ok(({}).polluted === undefined, "prototype pollution did not happen");
  const invalidPatches = [
    ["empty themeId", { themeId: "" }, /themeId/],
    ["uppercase themeId", { themeId: "Nocturne" }, /themeId/],
    ["long themeId", { themeId: "a".repeat(65) }, /themeId/],
    ["leading hyphen themeId", { themeId: "-bad" }, /themeId/],
    ["numeric themeId", { themeId: 42 }, /themeId/],
    ["null themeId", { themeId: null }, /themeId/],
    ["uppercase language", { uiLanguage: "EN" }, /uiLanguage/],
    ["long language", { uiLanguage: "english" }, /uiLanguage/],
    ["underscore language", { uiLanguage: "en_US" }, /uiLanguage/],
    ["overlong language", { uiLanguage: "abcdefgh-abcdefgh-abcdefgh" }, /uiLanguage/],
    ["numeric language", { uiLanguage: 42 }, /uiLanguage/],
    ["bad density", { density: "cozy" }, /density/],
    ["boolean density", { density: true }, /density/],
    ["bad contrast", { contrast: "medium" }, /contrast/],
    ["bad focusMode", { focusMode: "on" }, /focusMode/],
    ["string focusNextAction", { focusNextAction: "true" }, /focusNextAction/],
    ["numeric focusSuggestBusy", { focusSuggestBusy: 1 }, /focusSuggestBusy/],
    ["string notifications", { notifications: "true" }, /notifications/],
    ["numeric notifications", { notifications: 1 }, /notifications/],
    ["numeric reducedMotion", { reducedMotion: 0 }, /reducedMotion/],
    ["bad fontScale", { fontScale: "huge" }, /fontScale/],
    ["null fontScale", { fontScale: null }, /fontScale/],
    ["numeric showNewChatSections", { showNewChatSections: 1 }, /showNewChatSections/],
    ["negative onboardingVersion", { onboardingVersion: -1 }, /onboardingVersion/],
    ["fractional onboardingVersion", { onboardingVersion: 1.5 }, /onboardingVersion/],
    ["huge onboardingVersion", { onboardingVersion: 100001 }, /onboardingVersion/],
    ["string onboardingVersion", { onboardingVersion: "1" }, /onboardingVersion/],
    ["long whatsNewSeenVersion", { whatsNewSeenVersion: "x".repeat(41) }, /whatsNewSeenVersion/],
    ["numeric whatsNewSeenVersion", { whatsNewSeenVersion: 123 }, /whatsNewSeenVersion/],
    ["null ide", { ide: null }, /ide/],
    ["array ide", { ide: [] }, /ide/],
    ["string ide", { ide: "x" }, /ide/],
    ["unknown ide key", { ide: { tabWidth: 2 } }, /Unsupported UI preference in ide: tabWidth/],
    ["string ide.wordWrap", { ide: { wordWrap: "true" } }, /wordWrap/],
    ["low ide.fontSize", { ide: { fontSize: 9 } }, /fontSize/],
    ["high ide.fontSize", { ide: { fontSize: 25 } }, /fontSize/],
    ["fractional ide.fontSize", { ide: { fontSize: 14.5 } }, /fontSize/],
    ["string ide.fontSize", { ide: { fontSize: "14" } }, /fontSize/],
    ["bad ide.tabSize 3", { ide: { tabSize: 3 } }, /tabSize/],
    ["bad ide.tabSize 16", { ide: { tabSize: 16 } }, /tabSize/],
    ["numeric ide.autoSave", { ide: { autoSave: 1 } }, /autoSave/],
    ["null ide.autoSave", { ide: { autoSave: null } }, /autoSave/],
    ["string dyslexiaFont", { dyslexiaFont: "true" }, /dyslexiaFont/],
    ["bad readingMode", { readingMode: 1 }, /readingMode/],
    ["bad readingWidth", { readingWidth: "giant" }, /readingWidth/],
    ["bad readingLineHeight", { readingLineHeight: "huge" }, /readingLineHeight/],
    ["bad readingLetterSpacing", { readingLetterSpacing: "tight" }, /readingLetterSpacing/],
    ["bad bionicReading", { bionicReading: "on" }, /bionicReading/],
    ["bad readingRuler", { readingRuler: null }, /readingRuler/],
    ["low readerFontSize", { readerFontSize: 13 }, /readerFontSize/],
    ["high readerFontSize", { readerFontSize: 29 }, /readerFontSize/],
    ["fractional readerFontSize", { readerFontSize: 18.5 }, /readerFontSize/],
    ["string readerFontSize", { readerFontSize: "18" }, /readerFontSize/],
  ];
  for (const [label, input, pattern] of invalidPatches) {
    throws(() => registry.parseUiPrefsPatch(input), pattern, `parseUiPrefsPatch rejects ${label}`);
  }
  // parseUiPrefsPatch does not mutate nested input on error either.
  const invalidNested = { ide: { fontSize: 99 } };
  throws(() => registry.parseUiPrefsPatch(invalidNested), /fontSize/, "invalid nested patch throws");
  eq(invalidNested, { ide: { fontSize: 99 } }, "invalid nested patch left untouched");

  // 8. prefs: global ui + per-profile themeId, unknown preservation, 0600, strict errors.
  const prefsXdg = path.join(tmp, "xdg-prefs");
  process.env.XDG_CONFIG_HOME = prefsXdg;
  eq(prefs.loadPrefs(), {}, "missing prefs.json loads as {}");
  eq(prefs.loadUiPrefs("default"), expectedDefaults, "loadUiPrefs(default) defaults when missing");

  const seededFile = writePrefsRaw(prefsXdg, {
    customTop: "keep",
    customNested: { a: 1, b: ["x"] },
    profiles: {
      default: { lastWorkspace: "/x" },
      other: { lastWorkspace: "/other" },
    },
  });
  const updatedDefault = prefs.updateUiPrefs("default", {
    uiLanguage: "ru",
    themeId: "theme-ocean",
    notifications: false,
    ide: { fontSize: 16 },
  });
  eq(
    updatedDefault,
    {
      ...expectedDefaults,
      themeId: "theme-ocean",
      uiLanguage: "ru",
      notifications: false,
      ide: { wordWrap: false, fontSize: 16, tabSize: 2, autoSave: true },
    },
    "updateUiPrefs returns merged UiPrefs for default profile",
  );
  eq(prefs.loadUiPrefs("default"), updatedDefault, "loadUiPrefs(default) matches update result");
  const otherUi = prefs.loadUiPrefs("other");
  ok(otherUi.themeId === "nocturne", `other profile keeps default themeId: ${otherUi.themeId}`);
  ok(otherUi.uiLanguage === "ru" && otherUi.notifications === false && otherUi.ide.fontSize === 16, "other profile shares global ui prefs");
  const rawAfterUi = readPrefsRaw(prefsXdg);
  eq(rawAfterUi.customTop, "keep", "unknown top-level string key preserved");
  eq(rawAfterUi.customNested, { a: 1, b: ["x"] }, "unknown top-level object key preserved");
  eq(rawAfterUi.profiles.default.lastWorkspace, "/x", "existing default profile field preserved");
  eq(rawAfterUi.profiles.default.themeId, "theme-ocean", "default profile themeId persisted");
  eq(rawAfterUi.profiles.other.lastWorkspace, "/other", "other profile untouched");
  ok(rawAfterUi.ui && rawAfterUi.ui.uiLanguage === "ru" && rawAfterUi.ui.notifications === false, "global ui block persisted");
  ok(rawAfterUi.ui.ide.fontSize === 16 && rawAfterUi.ui.ide.tabSize === 2 && rawAfterUi.ui.ide.autoSave === true, "global ide prefs merged with defaults");
  ok(!Object.prototype.hasOwnProperty.call(rawAfterUi.ui, "themeId"), "themeId is not persisted in shared global ui block");
  ok(!("customTop" in updatedDefault), "ui snapshot omits unknown top-level keys");
  ok(modeOf(seededFile) === 0o600, `prefs.json written with 0600 mode (${modeOf(seededFile).toString(8)})`);
  assertNoTempArtifacts(prefsDir(prefsXdg), "prefs updateUiPrefs");

  // Invalid patches throw without touching the file.
  const beforeInvalid = readFileSync(seededFile, "utf8");
  for (const [label, patch] of [
    ["unknown key", { bogus: true }],
    ["unknown nested ide key", { ide: { bogus: 1 } }],
    ["invalid density", { density: "huge" }],
    ["invalid themeId", { themeId: "Bad Theme" }],
    ["null patch", null],
    ["array patch", []],
    ["proto key", JSON.parse('{"__proto__":{"polluted":true}}')],
  ]) {
    throws(() => prefs.updateUiPrefs("default", patch), undefined, `updateUiPrefs rejects ${label}`);
    ok(readFileSync(seededFile, "utf8") === beforeInvalid, `updateUiPrefs ${label} leaves file unchanged`);
  }
  assertNoTempArtifacts(prefsDir(prefsXdg), "prefs invalid patches");

  // Per-profile themeId isolation, theme-only update.
  const updatedOther = prefs.updateUiPrefs("other", { themeId: "theme-sunset" });
  ok(updatedOther.themeId === "theme-sunset" && updatedOther.uiLanguage === "ru", "updateUiPrefs other themeId with global ui");
  eq(prefs.loadUiPrefs("default").themeId, "theme-ocean", "default profile themeId unaffected by other profile");
  eq(prefs.loadUiPrefs("other").themeId, "theme-sunset", "other profile themeId loaded");
  const rawAfterThemes = readPrefsRaw(prefsXdg);
  eq(rawAfterThemes.profiles.other.lastWorkspace, "/other", "other profile lastWorkspace preserved on theme update");
  eq(rawAfterThemes.profiles.other.themeId, "theme-sunset", "other profile themeId persisted");
  eq(rawAfterThemes.customTop, "keep", "unknown top-level preserved after theme update");
  assertNoTempArtifacts(prefsDir(prefsXdg), "prefs theme-only update");

  // updateProfilePrefs: themeId + legacy fields, 0600, raw preservation, loadProfilePrefs exposes ui.themeId.
  const alphaProfile = prefs.updateProfilePrefs("alpha", { themeId: "theme-mint", lastWorkspace: "/alpha" });
  ok(alphaProfile.lastWorkspace === "/alpha", "updateProfilePrefs returns alpha workspace");
  ok(alphaProfile.ui?.themeId === "theme-mint", "loadProfilePrefs exposes profile ui.themeId");
  const rawAlpha = readPrefsRaw(prefsXdg);
  eq(rawAlpha.profiles.alpha.themeId, "theme-mint", "alpha themeId persisted");
  eq(rawAlpha.profiles.alpha.lastWorkspace, "/alpha", "alpha workspace persisted");
  eq(rawAlpha.customTop, "keep", "customTop preserved by updateProfilePrefs");
  const defaultAfterAlpha = prefs.updateProfilePrefs("default", { lastWorkspace: "/default-new" });
  ok(defaultAfterAlpha.lastWorkspace === "/default-new", "default legacy lastWorkspace synced");
  ok(defaultAfterAlpha.ui?.themeId === "theme-ocean", "default ui.themeId preserved after updateProfilePrefs");
  const rawDefaultProfile = readPrefsRaw(prefsXdg);
  eq(rawDefaultProfile.lastWorkspace, "/default-new", "legacy top-level lastWorkspace synced for default");
  eq(rawDefaultProfile.profiles.default.lastWorkspace, "/default-new", "profiles.default.lastWorkspace updated");
  eq(rawDefaultProfile.profiles.default.themeId, "theme-ocean", "profiles.default.themeId preserved");
  ok(modeOf(seededFile) === 0o600, "prefs.json remains 0600 after updateProfilePrefs");
  assertNoTempArtifacts(prefsDir(prefsXdg), "prefs updateProfilePrefs");

  const beforeInvalidProfile = readFileSync(seededFile, "utf8");
  throws(() => prefs.updateProfilePrefs("alpha", { themeId: "Bad Theme" }), /Invalid themeId/, "updateProfilePrefs rejects invalid themeId");
  ok(readFileSync(seededFile, "utf8") === beforeInvalidProfile, "invalid updateProfilePrefs leaves file unchanged");

  // loadPrefs exposes sanitized ui; loadProfilePrefs exposes ui with profile theme override.
  const loadedPrefs = prefs.loadPrefs();
  ok(loadedPrefs.ui && loadedPrefs.ui.uiLanguage === "ru" && loadedPrefs.ui.notifications === false, "loadPrefs includes sanitized ui");
  eq(loadedPrefs.ui.ide.fontSize, 16, "loadPrefs ui ide merged");
  const loadedProfile = prefs.loadProfilePrefs("alpha");
  ok(loadedProfile.ui?.themeId === "theme-mint", "loadProfilePrefs alpha ui.themeId");
  eq(loadedProfile.profiles, undefined, "loadProfilePrefs omits profiles map");

  // Strict unknown/invalid fields dropped on load; malformed profile themeId dropped.
  const strictXdg = path.join(tmp, "xdg-strict");
  process.env.XDG_CONFIG_HOME = strictXdg;
  writePrefsRaw(strictXdg, {
    ui: {
      uiLanguage: "fr",
      bogus: "drop",
      density: "invalid",
      notifications: "no",
      ide: { fontSize: 30, tabSize: 4, junk: 1, wordWrap: true },
    },
    profiles: {
      default: { themeId: "INVALID THEME" },
      other: { themeId: "theme-good" },
    },
  });
  const strictPrefs = prefs.loadPrefs();
  eq(sortedKeys(strictPrefs.ui), sortedKeys(expectedDefaults), "loadPrefs ui exposes exactly UiPrefs keys");
  eq(sortedKeys(strictPrefs.ui.ide), ["autoSave", "fontSize", "tabSize", "wordWrap"], "loadPrefs ui ide drops unknown nested keys");
  ok(strictPrefs.ui.uiLanguage === "fr", "loadPrefs keeps valid uiLanguage");
  eq(strictPrefs.ui.density, "comfortable", "loadPrefs drops invalid density -> default");
  ok(strictPrefs.ui.notifications === true, "loadPrefs drops invalid notifications -> default");
  ok(strictPrefs.ui.ide.fontSize === 14 && strictPrefs.ui.ide.tabSize === 4 && strictPrefs.ui.ide.wordWrap === true, "loadPrefs drops invalid ide.fontSize but keeps valid ide fields");
  ok(strictPrefs.profiles.default && !Object.prototype.hasOwnProperty.call(strictPrefs.profiles.default, "themeId"), "invalid profile themeId dropped on load");
  eq(strictPrefs.profiles.other.themeId, "theme-good", "valid profile themeId kept on load");
  eq(prefs.loadUiPrefs("default").themeId, "nocturne", "loadUiPrefs default ignores invalid themeId");
  eq(prefs.loadUiPrefs("other").themeId, "theme-good", "loadUiPrefs other uses valid themeId");

  // Corrupt prefs fall back safely; a valid update recovers with a clean file.
  const corruptXdg = path.join(tmp, "xdg-corrupt");
  process.env.XDG_CONFIG_HOME = corruptXdg;
  const corruptFile = prefsJsonPath(corruptXdg);
  mkdirSync(prefsDir(corruptXdg), { recursive: true });
  writeFileSync(corruptFile, "{not valid json", { encoding: "utf8", mode: 0o600 });
  eq(prefs.loadPrefs(), {}, "corrupt prefs.json loadPrefs falls back to {}");
  eq(prefs.loadProfilePrefs("default"), {}, "corrupt prefs.json loadProfilePrefs falls back to {}");
  eq(prefs.loadUiPrefs("default"), expectedDefaults, "corrupt prefs.json loadUiPrefs falls back to defaults");
  const recovered = prefs.updateUiPrefs("default", { uiLanguage: "de" });
  ok(recovered.uiLanguage === "de" && recovered.themeId === "nocturne", "valid update recovers corrupt prefs file");
  ok(readPrefsRaw(corruptXdg).ui.uiLanguage === "de", "recovered prefs.json is valid JSON with patched ui");
  writeFileSync(corruptFile, "[]", { encoding: "utf8" });
  eq(prefs.loadPrefs(), {}, "array prefs.json falls back to {}");
  eq(prefs.loadUiPrefs("default"), expectedDefaults, "array prefs.json loadUiPrefs falls back to defaults");

  // 9. Pi settings store: missing defaults, whitelisted snapshot, safe patch preserving unknown keys.
  const piAgent = path.join(tmp, "pi-agent");
  const piFile = path.join(piAgent, "settings.json");
  eq(piSettings.piSettingsFile(piAgent), piFile, "piSettingsFile(agentDir) resolves settings.json");
  const piDefaults = {
    path: piFile,
    exists: false,
    defaultProvider: null,
    defaultModel: null,
    defaultThinkingLevel: "medium",
    hideThinkingBlock: false,
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    cacheWarming: "idle",
    enabledModels: null,
  };
  const missingSnapshot = piSettings.getPiSettings(piAgent);
  eq(missingSnapshot, piDefaults, "getPiSettings missing file returns defaults with exists:false");
  eq(sortedKeys(missingSnapshot), ["cacheWarming", "defaultModel", "defaultProvider", "defaultThinkingLevel", "enabledModels", "exists", "followUpMode", "hideThinkingBlock", "path", "steeringMode"], "snapshot exposes only whitelisted keys");

  const appliedFresh = piSettings.applyPiSettings(piAgent, {
    defaultProvider: "openai",
    defaultModel: "gpt-5",
    defaultThinkingLevel: "high",
    hideThinkingBlock: true,
    steeringMode: "all",
    followUpMode: "all",
    cacheWarming: "streaming",
    enabledModels: ["openai/gpt-5", "anthropic/claude"],
  });
  eq(
    appliedFresh,
    {
      path: piFile,
      exists: true,
      defaultProvider: "openai",
      defaultModel: "gpt-5",
      defaultThinkingLevel: "high",
      hideThinkingBlock: true,
      steeringMode: "all",
      followUpMode: "all",
      cacheWarming: "streaming",
      enabledModels: ["openai/gpt-5", "anthropic/claude"],
    },
    "applyPiSettings on missing file creates settings and returns snapshot",
  );
  ok(modeOf(piFile) === 0o600, `new settings.json written 0600 (${modeOf(piFile).toString(8)})`);
  assertNoTempArtifacts(piAgent, "pi-settings fresh apply");
  ok(!existsSync(`${piFile}.lock`), "settings.json lock dir cleaned after fresh apply");

  // Existing file with unknown Pi keys and non-default mode is preserved verbatim.
  const piPreserve = path.join(tmp, "pi-preserve");
  mkdirSync(piPreserve, { recursive: true });
  const piPreserveFile = path.join(piPreserve, "settings.json");
  const seededPi = {
    customFlag: { nested: true, list: [1, 2, 3] },
    packages: ["@foo/bar", "@baz/qux"],
    compaction: { enabled: true, reserveTokens: 20000, keepRecentTokens: 12000 },
    theme: "dark",
    defaultProvider: "openai",
    defaultModel: "gpt-5",
    defaultThinkingLevel: "high",
    hideThinkingBlock: true,
    steeringMode: "all",
    followUpMode: "all",
    cacheWarming: "streaming",
    enabledModels: ["openai/gpt-5", "anthropic/claude"],
    unknownSecret: "SHOULD_NOT_LEAK",
  };
  writeFileSync(piPreserveFile, `${JSON.stringify(seededPi, null, 2)}\n`, { encoding: "utf8", mode: 0o640 });
  chmodSync(piPreserveFile, 0o640);
  const readPreservedSnapshot = piSettings.getPiSettings(piPreserve);
  ok(readPreservedSnapshot.exists === true && readPreservedSnapshot.path === piPreserveFile, "getPiSettings existing file path/exists");
  ok(readPreservedSnapshot.defaultProvider === "openai" && readPreservedSnapshot.defaultModel === "gpt-5", "getPiSettings reads provider/model");
  ok(readPreservedSnapshot.defaultThinkingLevel === "high" && readPreservedSnapshot.hideThinkingBlock === true, "getPiSettings reads thinking fields");
  ok(readPreservedSnapshot.steeringMode === "all" && readPreservedSnapshot.followUpMode === "all" && readPreservedSnapshot.cacheWarming === "streaming", "getPiSettings reads mode fields");
  eq(readPreservedSnapshot.enabledModels, ["openai/gpt-5", "anthropic/claude"], "getPiSettings reads enabledModels");
  const snapshotText = JSON.stringify(readPreservedSnapshot);
  for (const forbidden of ["SHOULD_NOT_LEAK", "customFlag", "packages", "compaction", "dark", "unknownSecret"]) {
    ok(!snapshotText.includes(forbidden), `snapshot never leaks raw settings text: ${forbidden}`);
  }

  const appliedPreserve = piSettings.applyPiSettings(piPreserve, {
    defaultProvider: "anthropic",
    defaultModel: "claude-sonnet-4-5",
    defaultThinkingLevel: "low",
    hideThinkingBlock: false,
    steeringMode: "one-at-a-time",
    followUpMode: "all",
    cacheWarming: "off",
    enabledModels: ["anthropic/claude-sonnet-4-5"],
  });
  ok(appliedPreserve.defaultProvider === "anthropic" && appliedPreserve.defaultModel === "claude-sonnet-4-5", "applyPiSettings updates provider/model snapshot");
  ok(appliedPreserve.defaultThinkingLevel === "low" && appliedPreserve.hideThinkingBlock === false, "applyPiSettings updates thinking snapshot");
  ok(appliedPreserve.steeringMode === "one-at-a-time" && appliedPreserve.followUpMode === "all" && appliedPreserve.cacheWarming === "off", "applyPiSettings updates mode snapshot");
  eq(appliedPreserve.enabledModels, ["anthropic/claude-sonnet-4-5"], "applyPiSettings updates enabledModels snapshot");
  const rawPreserved = JSON.parse(readFileSync(piPreserveFile, "utf8"));
  eq(rawPreserved.customFlag, seededPi.customFlag, "applyPiSettings preserves unknown nested customFlag");
  eq(rawPreserved.packages, seededPi.packages, "applyPiSettings preserves packages");
  eq(rawPreserved.compaction, seededPi.compaction, "applyPiSettings preserves compaction");
  eq(rawPreserved.theme, seededPi.theme, "applyPiSettings preserves theme");
  eq(rawPreserved.unknownSecret, seededPi.unknownSecret, "applyPiSettings preserves arbitrary unknown key");
  eq(rawPreserved.defaultProvider, "anthropic", "raw defaultProvider updated");
  eq(rawPreserved.enabledModels, ["anthropic/claude-sonnet-4-5"], "raw enabledModels updated");
  ok(modeOf(piPreserveFile) === 0o640, `applyPiSettings preserves existing file mode 0640 (${modeOf(piPreserveFile).toString(8)})`);
  assertNoTempArtifacts(piPreserve, "pi-settings preserve apply");
  ok(!existsSync(`${piPreserveFile}.lock`), "settings.json lock dir cleaned after preserve apply");

  // Trim + null removal semantics.
  const trimmed = piSettings.applyPiSettings(piPreserve, { defaultProvider: "  anthropic  ", defaultModel: "  claude-sonnet-4-5  " });
  ok(trimmed.defaultProvider === "anthropic" && trimmed.defaultModel === "claude-sonnet-4-5", "applyPiSettings trims provider/model");
  eq(JSON.parse(readFileSync(piPreserveFile, "utf8")).defaultProvider, "anthropic", "trimmed provider persisted");
  const removed = piSettings.applyPiSettings(piPreserve, { defaultProvider: null, defaultModel: "", enabledModels: null });
  ok(removed.defaultProvider === null && removed.defaultModel === null && removed.enabledModels === null, "null/empty provider/model/enabledModels normalized to null");
  const rawRemoved = JSON.parse(readFileSync(piPreserveFile, "utf8"));
  ok(!Object.prototype.hasOwnProperty.call(rawRemoved, "defaultProvider"), "null defaultProvider removes key");
  ok(!Object.prototype.hasOwnProperty.call(rawRemoved, "defaultModel"), "empty defaultModel removes key");
  ok(!Object.prototype.hasOwnProperty.call(rawRemoved, "enabledModels"), "null enabledModels removes key");
  eq(rawRemoved.customFlag, seededPi.customFlag, "unknown keys preserved after key removal");
  ok(modeOf(piPreserveFile) === 0o640, "mode still preserved after removals");
  assertNoTempArtifacts(piPreserve, "pi-settings removal");

  // Validation errors leave settings.json byte-identical.
  const beforeBadPi = readFileSync(piPreserveFile, "utf8");
  const invalidPiPatches = [
    ["unknown field", { bogus: true }, /Unsupported settings field: bogus/],
    ["prototype key", JSON.parse('{"__proto__":{"x":1}}'), /Unsupported settings field: __proto__/],
    ["constructor key", { constructor: "x" }, /Unsupported settings field: constructor/],
    ["null patch", null, /plain object/],
    ["array patch", [], /plain object/],
    ["string patch", "x", /plain object/],
    ["number patch", 42, /plain object/],
    ["undefined patch", undefined, /plain object/],
    ["bad thinking level", { defaultThinkingLevel: "turbo" }, /defaultThinkingLevel/],
    ["bad steeringMode", { steeringMode: "many" }, /steeringMode/],
    ["bad followUpMode", { followUpMode: "many" }, /followUpMode/],
    ["bad cacheWarming", { cacheWarming: "fast" }, /cacheWarming/],
    ["non-boolean hideThinkingBlock", { hideThinkingBlock: "yes" }, /hideThinkingBlock/],
    ["numeric defaultProvider", { defaultProvider: 42 }, /defaultProvider/],
    ["long defaultProvider", { defaultProvider: "p".repeat(65) }, /defaultProvider/],
    ["long defaultModel", { defaultModel: "m".repeat(201) }, /defaultModel/],
    ["enabledModels not array", { enabledModels: "not-array" }, /enabledModels/],
    ["enabledModels non-string entry", { enabledModels: [1] }, /enabledModels/],
    ["enabledModels empty entry", { enabledModels: [""] }, /enabledModels/],
    ["enabledModels overlong entry", { enabledModels: ["x".repeat(201)] }, /enabledModels/],
    ["enabledModels too many entries", { enabledModels: Array.from({ length: 129 }, (_, i) => `m/${i}`) }, /enabledModels/],
  ];
  for (const [label, patch, pattern] of invalidPiPatches) {
    throws(() => piSettings.applyPiSettings(piPreserve, patch), pattern, `applyPiSettings rejects ${label}`);
    ok(readFileSync(piPreserveFile, "utf8") === beforeBadPi, `applyPiSettings ${label} leaves file unchanged`);
    ok(!existsSync(`${piPreserveFile}.lock`), `applyPiSettings ${label} releases lock`);
  }
  assertNoTempArtifacts(piPreserve, "pi-settings invalid patches");

  // Provider/model validation hooks.
  throws(
    () =>
      piSettings.applyPiSettings(
        piPreserve,
        { defaultProvider: "unknown-provider" },
        { validateProvider: (provider) => ["openai", "anthropic"].includes(provider) },
      ),
    /Unknown provider: unknown-provider/,
    "applyPiSettings validateProvider rejects unknown provider",
  );
  ok(readFileSync(piPreserveFile, "utf8") === beforeBadPi, "rejected provider leaves file unchanged");
  const acceptedProvider = piSettings.applyPiSettings(
    piPreserve,
    { defaultProvider: "openai" },
    { validateProvider: (provider) => provider === "openai" },
  );
  ok(acceptedProvider.defaultProvider === "openai", "applyPiSettings validateProvider accepts known provider");
  const beforeBadModel = readFileSync(piPreserveFile, "utf8");
  throws(
    () =>
      piSettings.applyPiSettings(
        piPreserve,
        { defaultProvider: "openai", defaultModel: "bad-model" },
        { validateProvider: () => true, validateModel: (provider, model) => provider === "openai" && model === "gpt-5" },
      ),
    /Unknown model: bad-model/,
    "applyPiSettings validateModel rejects unknown model",
  );
  ok(readFileSync(piPreserveFile, "utf8") === beforeBadModel, "rejected model leaves file unchanged");
  const acceptedModel = piSettings.applyPiSettings(
    piPreserve,
    { defaultProvider: "openai", defaultModel: "gpt-5" },
    { validateProvider: () => true, validateModel: (provider, model) => provider === "openai" && model === "gpt-5" },
  );
  ok(acceptedModel.defaultProvider === "openai" && acceptedModel.defaultModel === "gpt-5", "applyPiSettings validateModel accepts valid provider/model");
  const clearedWithFailingValidator = piSettings.applyPiSettings(
    piPreserve,
    { defaultProvider: null, defaultModel: null },
    { validateProvider: () => false, validateModel: () => false },
  );
  ok(clearedWithFailingValidator.defaultProvider === null && clearedWithFailingValidator.defaultModel === null, "null provider/model skip validation hooks");

  // Corrupt/invalid settings.json throws descriptive errors and stays untouched.
  const piCorrupt = path.join(tmp, "pi-corrupt");
  mkdirSync(piCorrupt, { recursive: true });
  const piCorruptFile = path.join(piCorrupt, "settings.json");
  writeFileSync(piCorruptFile, "{oops", { encoding: "utf8", mode: 0o600 });
  throws(() => piSettings.getPiSettings(piCorrupt), /settings\.json is not valid JSON/, "getPiSettings corrupt JSON throws");
  throws(() => piSettings.applyPiSettings(piCorrupt, { hideThinkingBlock: true }), /settings\.json is not valid JSON/, "applyPiSettings corrupt JSON throws");
  ok(readFileSync(piCorruptFile, "utf8") === "{oops", "corrupt settings.json unchanged after failed apply");
  assertNoTempArtifacts(piCorrupt, "pi-settings corrupt apply");
  writeFileSync(piCorruptFile, "[]", { encoding: "utf8" });
  throws(() => piSettings.getPiSettings(piCorrupt), /settings\.json must contain a JSON object/, "getPiSettings non-object JSON throws");
  throws(() => piSettings.applyPiSettings(piCorrupt, { hideThinkingBlock: true }), /settings\.json must contain a JSON object/, "applyPiSettings non-object JSON throws");
  ok(readFileSync(piCorruptFile, "utf8") === "[]", "non-object settings.json unchanged");
  writeFileSync(piCorruptFile, JSON.stringify({ defaultThinkingLevel: "turbo", custom: "keep" }), { encoding: "utf8" });
  throws(() => piSettings.getPiSettings(piCorrupt), /defaultThinkingLevel/, "getPiSettings invalid known field throws");
  const invalidKnownBytes = readFileSync(piCorruptFile, "utf8");
  throws(() => piSettings.applyPiSettings(piCorrupt, { hideThinkingBlock: true }), /defaultThinkingLevel/, "applyPiSettings invalid existing known field throws");
  ok(readFileSync(piCorruptFile, "utf8") === invalidKnownBytes, "invalid known field file unchanged");

  // Stale lock directory is recovered; lock/temp artifacts cleaned.
  const piLock = path.join(tmp, "pi-lock");
  mkdirSync(piLock, { recursive: true });
  const piLockFile = path.join(piLock, "settings.json");
  writeFileSync(piLockFile, `${JSON.stringify({ custom: "keep", defaultThinkingLevel: "medium" }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  const lockDir = `${piLockFile}.lock`;
  mkdirSync(lockDir);
  const stale = new Date(Date.now() - 60_000);
  utimesSync(lockDir, stale, stale);
  const recoveredLock = piSettings.applyPiSettings(piLock, { hideThinkingBlock: true });
  ok(recoveredLock.hideThinkingBlock === true, "applyPiSettings recovers stale lock and applies patch");
  ok(!existsSync(lockDir), "stale lock directory removed after apply");
  ok(JSON.parse(readFileSync(piLockFile, "utf8")).custom === "keep", "stale-lock apply preserved unknown key");
  assertNoTempArtifacts(piLock, "pi-settings stale lock");

  console.log(
    "SETTINGS_REGISTRY_OK " +
      JSON.stringify({ categories: registry.SETTINGS_CATEGORIES.length, sections: sectionCount, checks }),
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
