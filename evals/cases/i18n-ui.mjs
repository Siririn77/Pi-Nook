/**
 * i18n-ui — Settings → General Language & Region: live language switching,
 * RTL document direction, custom locale pack create/edit/apply/delete, prefs
 * persistence, pre-render language hydration and responsive layout.
 */
import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

const EXPECTED_TABS = "General|Appearance & Themes|Focus & Coach|Language & Region|Chat & Composer|Agent & Delegation|Routines & Automations|Models & Providers|Permissions & Sandbox|Secrets & Vault|Memory & Context|Extensions (Skills/Plugins/MCP/LSP)|Integrations|Editor & IDE|Voice & Speech|Accessibility & Reading|Remote Access|Data, Diagnostics & About";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("i18n-ui");
const temp = makeTempEnv("pi-nook-i18n-ui-");
const logs = [];
let mock;
let app;

const appConfigDir = path.join(temp.xdg, "pi-nook");
const prefsFile = path.join(appConfigDir, "prefs.json");
const localesDir = path.join(appConfigDir, "locales");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

async function setInput(selector, value) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Input not found: " + selector);
  await sleep(80);
}

async function waitDisk(check, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file still being written
    }
    await sleep(60);
  }
  return false;
}

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function openSettings(expectedTitle) {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  if (expectedTitle) {
    await waitFor(
      () => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === ${JSON.stringify(expectedTitle)}`),
      4000,
    );
  }
  await app.evaluate(`document.querySelector('.settings-tab[data-category="language"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="language"]');
        const pane = document.querySelector('#settings-panel-language');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && Boolean(document.querySelector('.language-section')) && pane.getClientRects().length > 0;
      })()`),
    5000,
  );
  await sleep(150);
}

async function pickLanguage(value) {
  await app.evaluate(`document.querySelector('[data-language-select="true"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  await app.evaluate(`document.querySelector('.harness-select-menu [role="option"][data-value=${JSON.stringify(value)}]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(
        `!document.querySelector('.harness-select-menu') && document.querySelector('[data-language-select="true"]')?.getAttribute('data-value') === ${JSON.stringify(value)}`,
      ),
    4000,
  );
  await sleep(120);
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "77777777-7777-4777-8777-777777777777",
    prefix: "2026-02-12T00-00-00-000Z",
    turns: [{ text: "Locale fixture prompt", replyText: "Locale fixture reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(200);

  // 1. English default: unchanged labels and language section present.
  await openSettings("Settings");
  const initial = await app.evaluate(`(() => {
    const section = document.querySelector('.language-section');
    const select = document.querySelector('[data-language-select="true"]');
    const tabs = [...document.querySelectorAll('.settings-tab')].map((el) => el.textContent.trim());
    return {
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      appLang: document.querySelector('.app')?.dataset.uiLanguage,
      hasSection: Boolean(section),
      title: section?.querySelector('.settings-section-title')?.textContent?.trim(),
      selectValue: select?.getAttribute('data-value'),
      selectText: select?.querySelector('.harness-select-value')?.textContent || '',
      pill: document.querySelector('[data-language-active]')?.textContent?.trim() || '',
      sampleDir: document.querySelector('.language-sample')?.getAttribute('dir'),
      hasNew: Boolean(document.querySelector('.language-new-pack')),
      hasImport: Boolean(document.querySelector('.language-import')),
      tabs,
      nativeSelects: document.querySelectorAll('select').length,
    };
  })()`);
  ok(initial.lang === "en" && initial.dir === "ltr" && initial.appLang === "en", "English defaults set html lang/dir and app data-ui-language");
  ok(initial.hasSection && initial.title === "Language & Region", "General shows Language & Region section in English");
  ok(initial.selectValue === "en" && /English/.test(initial.selectText), "language picker starts at English");
  ok(/English/.test(initial.pill) && initial.sampleDir === "ltr", "active pill and preview are ltr English");
  ok(initial.hasNew && initial.hasImport && initial.nativeSelects === 0, "custom pack controls exist with zero native selects");
  ok(initial.tabs.join("|") === EXPECTED_TABS, "English settings tabs match the 18-category registry");
  await app.evaluate(`document.querySelector('.language-section')?.scrollIntoView({ block: 'center' })`);
  await sleep(100);
  const shot1 = artifactPath("i18n-language-en-1440.png");
  await app.screenshot(shot1);
  console.log("ARTIFACT", shot1);

  // 2. Switch to Russian live.
  await pickLanguage("ru");
  await waitFor(
    () =>
      app.evaluate(`document.documentElement.lang === 'ru' && document.documentElement.dir === 'ltr'`),
    5000,
  );
  const russian = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim(),
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    appDir: document.querySelector('.app')?.dataset.uiDir,
    sectionTitle: document.querySelector('.language-section .settings-section-title')?.textContent?.trim(),
    tabs: [...document.querySelectorAll('.settings-tab')].map((el) => el.textContent.trim()),
    pill: document.querySelector('[data-language-active]')?.textContent?.trim(),
    sampleTitle: document.querySelector('.language-sample-title')?.textContent?.trim(),
    sampleDir: document.querySelector('.language-sample')?.getAttribute('dir'),
    hasCyrillic: /[А-Яа-я]/.test(document.querySelector('.language-section')?.textContent || ''),
  }))()`);
  ok(russian.title === "Настройки" && /[А-Яа-я]/.test(russian.sectionTitle || ""), "Russian UI translates Settings modal and section title live");
  ok(russian.tabs[0] === "Общие" && russian.tabs[8] === "Права и песочница" && russian.tabs[7] === "Модели и провайдеры" && russian.tabs[12] === "Интеграции", "Settings category labels localize where existing i18n keys apply");
  ok(russian.tabs.length === 18 && russian.tabs[1] === "Внешний вид и темы" && russian.tabs[17] === "Данные, диагностика и о программе", "Settings 3.0 category labels localize in step 10");
  ok(russian.lang === "ru" && russian.dir === "ltr" && russian.appDir === "ltr", "Russian sets html lang ru, ltr");
  ok(/Русский/.test(russian.pill || "") && russian.sampleDir === "ltr" && russian.hasCyrillic, "Russian active pill and preview render");
  ok(await waitDisk(() => readJson(prefsFile).ui?.uiLanguage === "ru"), "Russian preference persisted to prefs.json");
  const shot2 = artifactPath("i18n-language-ru-1440.png");
  await app.evaluate(`document.querySelector('.language-section')?.scrollIntoView({ block: 'center' })`);
  await sleep(100);
  await app.screenshot(shot2);
  console.log("ARTIFACT", shot2);

  // 3. Switch to Arabic: RTL direction live.
  await pickLanguage("ar");
  await waitFor(
    () => app.evaluate(`document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'`),
    5000,
  );
  const arabic = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim(),
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    appDir: document.querySelector('.app')?.dataset.uiDir,
    sampleDir: document.querySelector('.language-sample')?.getAttribute('dir'),
    bodyDirection: getComputedStyle(document.body).direction,
    pill: document.querySelector('[data-language-active]')?.textContent?.trim(),
    hasArabic: /[\\u0600-\\u06FF]/.test(document.querySelector('.language-section')?.textContent || ''),
    rtlCssLoaded: [...document.styleSheets].some((sheet) => (sheet.href || '').includes('rtl')),
  }))()`);
  ok(arabic.lang === "ar" && arabic.dir === "rtl" && arabic.appDir === "rtl", "Arabic sets html dir rtl and app data-ui-dir");
  ok(arabic.bodyDirection === "rtl" && arabic.sampleDir === "rtl" && arabic.hasArabic, "RTL direction applies to body and language preview");
  ok(arabic.title !== "Settings" && /[\u0600-\u06FF]/.test(arabic.title || ""), "Arabic modal title localized: " + arabic.title);
  ok(/العربية/.test(arabic.pill || ""), "Arabic active pill localized");
  const shot3 = artifactPath("i18n-language-ar-rtl-1440.png");
  await app.evaluate(`document.querySelector('.language-section')?.scrollIntoView({ block: 'center' })`);
  await sleep(100);
  await app.screenshot(shot3);
  console.log("ARTIFACT", shot3);
  const arabicSettingsRtl = await app.evaluate(`(() => {
    const nav = document.querySelector('.settings-nav');
    const pane = document.querySelector('#settings-panel-language');
    const card = document.querySelector('.modal-settings')?.getBoundingClientRect();
    return {
      navDir: getComputedStyle(nav).direction,
      navBorderLeft: getComputedStyle(nav).borderLeftWidth,
      navBorderRight: getComputedStyle(nav).borderRightWidth,
      tabAlign: getComputedStyle(document.querySelector('.settings-tab')).textAlign,
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
    };
  })()`);
  ok(arabicSettingsRtl.navDir === "rtl" && arabicSettingsRtl.tabAlign === "right" && arabicSettingsRtl.navBorderRight === "0px" && parseFloat(arabicSettingsRtl.navBorderLeft) >= 1, "Arabic Settings 3.0 mirrors nav direction and divider");
  ok(arabicSettingsRtl.paneOverflow <= 1 && arabicSettingsRtl.docOverflow <= 0 && arabicSettingsRtl.card && arabicSettingsRtl.card.w <= 1440 && arabicSettingsRtl.card.h <= 920, "Arabic Settings 3.0 has no horizontal overflow at 1440x920");
  const shotRtlSettingsEarly = artifactPath("i18n-rtl-settings-1440.png");
  await app.evaluate(`document.querySelector('.settings-pane-head')?.scrollIntoView({ block: 'start' })`);
  await sleep(100);
  await app.screenshot(shotRtlSettingsEarly);
  console.log("ARTIFACT", shotRtlSettingsEarly);

  // 4. Back to English, then create a custom locale pack.
  await pickLanguage("en");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'en' && document.documentElement.dir === 'ltr'`), 5000);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 4000);
  ok(await waitDisk(() => readJson(prefsFile).ui?.uiLanguage === "en"), "English preference persisted again");

  await app.evaluate(`document.querySelector('.language-new-pack')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-testid="locale-editor"]'))`), 3000);
  await setInput(".language-editor-name", "Pirate English");
  await setInput(".language-editor-native", "Pirate");
  await setInput(".language-editor-locale", "xx");
  await setInput('input[aria-label="Translation for settings.title"]', "Ship Settings");
  await app.evaluate(`document.querySelector('.language-editor-save')?.click()`);
  const packId = "locale-pirate-english";
  await waitFor(
    () => app.evaluate(`Boolean(document.querySelector('.language-pack-card[data-locale-id="${packId}"]'))`),
    5000,
  );
  const packFile = path.join(localesDir, `${packId}.json`);
  ok(await waitDisk(() => existsSync(packFile) && readJson(packFile).strings["settings.title"] === "Ship Settings"), "custom locale pack saved to disk");
  ok((statSync(packFile).mode & 0o777) === 0o600, "locale pack file is 0600");
  const savedPack = readJson(packFile);
  ok(savedPack.id === packId && savedPack.builtin === undefined && savedPack.locale === "xx" && savedPack.dir === "ltr", "locale pack stored normalized without builtin flag");
  const editorState = await app.evaluate(`(() => ({
    editorId: document.querySelector('.language-editor-id')?.textContent?.trim(),
    stringCount: document.querySelector('.language-strings-head')?.textContent?.trim(),
    stringValue: document.querySelector('input[aria-label="Translation for settings.title"]')?.value,
    cardName: document.querySelector('.language-pack-card[data-locale-id="${packId}"] .language-pack-native')?.textContent?.trim(),
  }))()`);
  ok(editorState.editorId === packId && editorState.stringValue === "Ship Settings", "editor shows saved pack id and value");
  ok(editorState.cardName === "Pirate" && /1619/.test(editorState.stringCount || ""), "pack card and string count render");

  // 5. Edit direction to RTL and apply custom pack live.
  await app.evaluate(`document.querySelector('.language-pack-card[data-locale-id="${packId}"] .language-pack-edit')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.language-editor-dir [data-locale-dir="rtl"]'))`), 3000);
  await app.evaluate(`document.querySelector('.language-editor-dir [data-locale-dir="rtl"]')?.click()`);
  await sleep(80);
  await app.evaluate(`document.querySelector('.language-editor-save')?.click()`);
  ok(await waitDisk(() => readJson(packFile).dir === "rtl"), "edited direction persists as rtl");
  await app.evaluate(`document.querySelector('.language-pack-card[data-locale-id="${packId}"] .language-pack-use')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'xx' && document.documentElement.dir === 'rtl'`), 5000);
  const custom = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim(),
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    appDir: document.querySelector('.app')?.dataset.uiDir,
    sampleDir: document.querySelector('.language-sample')?.getAttribute('dir'),
    sectionTitle: document.querySelector('.language-section .settings-section-title')?.textContent?.trim(),
    pill: document.querySelector('[data-language-active]')?.textContent?.trim(),
    selectValue: document.querySelector('[data-language-select="true"]')?.getAttribute('data-value'),
    activeDisabled: Boolean(document.querySelector('.language-pack-card[data-locale-id="${packId}"] .language-pack-use')?.disabled),
  }))()`);
  ok(custom.title === "Ship Settings" && custom.sectionTitle === "Language & Region", "custom pack overrides its localized strings and falls back to English for others");
  ok(custom.lang === "xx" && custom.dir === "rtl" && custom.appDir === "rtl" && custom.sampleDir === "rtl", "custom RTL pack updates document direction");
  ok(custom.selectValue === packId && /Pirate/.test(custom.pill || "") && custom.activeDisabled, "custom pack selected and shown active");
  ok(await waitDisk(() => readJson(prefsFile).ui?.uiLanguage === packId), "custom locale id persisted as uiLanguage");
  const shot4 = artifactPath("i18n-custom-pack-1440.png");
  await app.evaluate(`document.querySelector('.language-section')?.scrollIntoView({ block: 'center' })`);
  await sleep(100);
  await app.screenshot(shot4);
  console.log("ARTIFACT", shot4);

  // 6. 1024x600 fit with editor open.
  await metrics(1024, 600);
  await sleep(150);
  await app.evaluate(`document.querySelector('.language-pack-card[data-locale-id="${packId}"] .language-pack-edit')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.language-pack-editor'))`), 3000);
  const small = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card')?.getBoundingClientRect();
    const editor = document.querySelector('.language-pack-editor')?.getBoundingClientRect();
    return {
      modal: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
      editor: editor ? { w: Math.round(editor.width) } : null,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(small.modal && small.modal.w <= 1024 && small.modal.h <= 600 && small.modal.left >= 0 && small.modal.top >= 0, "Settings modal fits 1024x600 with locale editor: " + JSON.stringify(small.modal));
  ok(small.editor && small.editor.w <= (small.modal?.w || 1024) && small.overflow <= 0, "locale editor fits narrow modal without horizontal overflow");
  await metrics(1440, 920);
  await sleep(150);

  // 7. Delete active custom pack: fallback to English, file removed.
  await app.evaluate(`window.confirm = () => true; document.querySelector('.language-pack-card[data-locale-id="${packId}"] .language-pack-delete')?.click()`);
  await waitFor(
    () => app.evaluate(`document.documentElement.lang === 'en' && !document.querySelector('.language-pack-card[data-locale-id="${packId}"]')`),
    5000,
  );
  ok(await waitDisk(() => !existsSync(packFile)), "deleted pack file removed");
  ok(await waitDisk(() => readJson(prefsFile).ui?.uiLanguage === "en"), "deleting active custom pack resets uiLanguage to English");
  const afterDelete = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim(),
    cards: document.querySelectorAll('.language-pack-card').length,
    editorGone: !document.querySelector('.language-pack-editor'),
    selectValue: document.querySelector('[data-language-select="true"]')?.getAttribute('data-value'),
  }))()`);
  ok(afterDelete.title === "Settings" && afterDelete.cards === 0 && afterDelete.editorGone && afterDelete.selectValue === "en", "UI falls back to English and clears editor after delete");

  // 8. Reload: language is hydrated before first render.
  await pickLanguage("ru");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'ru'`), 4000);
  ok(await waitDisk(() => readJson(prefsFile).ui?.uiLanguage === "ru"), "Russian persisted before reload");
  await app.send("Page.reload");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'ru' && document.documentElement.dir === 'ltr'`), 10000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(250);
  const reloaded = await app.evaluate(`(() => ({
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    appLang: document.querySelector('.app')?.dataset.uiLanguage,
    hasRussian: /[А-Яа-я]/.test(document.body.textContent || ''),
    hasNewChat: document.body.textContent?.includes('Новый чат') || false,
    settingsOpen: Boolean(document.querySelector('.modal-settings')),
  }))()`);
  ok(reloaded.lang === "ru" && reloaded.dir === "ltr" && reloaded.appLang === "ru", "reload hydrates Russian document language");
  ok(!reloaded.settingsOpen, "reload does not restore stale modal");
  await openSettings("Настройки");
  ok(
    await app.evaluate(`(document.querySelector('.language-section .settings-section-title')?.textContent || '').trim() === 'Язык и регион'`),
    "Russian copy survives reload in Settings",
  );

  // 9. Step 10: Russian surfaces localize live (Settings 3.0, Plugins, Launchpad, Context).
  const ruChrome = await app.evaluate(`(() => ({
    tabs: [...document.querySelectorAll('.settings-tab')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    placeholder: document.querySelector('.settings-search-input')?.getAttribute('placeholder') || '',
    aria: document.querySelector('.settings-search-input')?.getAttribute('aria-label') || '',
    paneTitle: document.querySelector('#settings-panel-language .settings-pane-title')?.textContent?.trim() || '',
    paneDesc: document.querySelector('#settings-panel-language .settings-pane-desc')?.textContent?.trim() || '',
  }))()`);
  ok(ruChrome.tabs[1] === "Внешний вид и темы" && ruChrome.tabs[17] === "Данные, диагностика и о программе", "Russian Settings 3.0 category labels localized: " + ruChrome.tabs.slice(0, 3).join(" | "));
  ok(ruChrome.placeholder === "Поиск настроек…" && ruChrome.aria === "Поиск настроек", "Russian Settings search placeholder/aria localized");
  ok(ruChrome.paneTitle === "Язык и регион" && /[А-Яа-я]/.test(ruChrome.paneDesc), "Russian pane description localized: " + ruChrome.paneDesc);
  await app.evaluate(`document.querySelector('.settings-tab[data-category="focus"]')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('#settings-panel-focus')?.hidden`), 3000);
  const ruFocus = await app.evaluate(`(() => ({
    pill: document.querySelector('#settings-panel-focus .settings-planned-pill')?.textContent?.trim() || '',
    note: document.querySelector('#settings-panel-focus .settings-inline-desc')?.textContent?.trim() || '',
    nextToggle: document.querySelector('#settings-panel-focus [data-focus-next-action-toggle]')?.getAttribute('aria-label') || '',
    busyToggle: document.querySelector('#settings-panel-focus [data-focus-busy-toggle]')?.getAttribute('aria-label') || '',
    openCoach: document.querySelector('#settings-panel-focus .focus-settings-open')?.textContent?.trim() || '',
    buttons: [...document.querySelectorAll('#settings-panel-focus .segmented button')].map((el) => el.textContent.trim()),
    calm: document.querySelector('#settings-panel-focus .settings-calm-defaults')?.textContent?.trim() || '',
    labels: [...document.querySelectorAll('#settings-panel-focus .settings-label')].map((el) => el.textContent.trim()),
    sectionTitle: document.querySelector('#settings-panel-focus .settings-section-title')?.textContent?.trim() || '',
    sectionDesc: document.querySelector('#settings-panel-focus .settings-section-subtitle')?.textContent?.trim() || '',
  }))()`);
  ok(ruFocus.pill === "" && ruFocus.nextToggle === "Показывать Next Action" && ruFocus.busyToggle === "Подсказывать во время работы Pi", "Russian Next Action controls localized: " + ruFocus.nextToggle + " / " + ruFocus.busyToggle);
  ok(/Открыть Focus Coach/.test(ruFocus.openCoach) && /Только локальные эвристики/.test(ruFocus.note), "Russian Focus Coach actions/note localized: " + ruFocus.openCoach + " / " + ruFocus.note.slice(0, 42));
  ok(ruFocus.sectionTitle === "Следующее действие" && /[А-Яа-я]/.test(ruFocus.sectionDesc), "Russian Settings 3.0 section title/description localized: " + ruFocus.sectionTitle + " — " + ruFocus.sectionDesc.slice(0, 42));
  ok(ruFocus.buttons.includes("Выкл.") && ruFocus.buttons.includes("Контур") && ruFocus.calm === "Спокойные настройки", "Russian focus controls localized: " + ruFocus.buttons.join("/"));
  ok(ruFocus.labels.includes("Тихие уведомления"), "Russian quiet notifications control localized");
  await app.evaluate(`document.querySelector('.settings-tab[data-category="extensions"]')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('#settings-panel-extensions')?.hidden && Boolean(document.querySelector('.plugins-section'))`), 5000);
  const ruPlugins = await app.evaluate(`(() => ({
    title: document.querySelector('.plugins-title')?.textContent?.trim() || '',
    subtitle: document.querySelector('.plugins-subtitle')?.textContent?.trim() || '',
    buttons: [...document.querySelectorAll('.plugins-actions button')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    empty: document.querySelector('.plugins-empty-title')?.textContent?.trim() || '',
    paneTitle: document.querySelector('#settings-panel-extensions .settings-pane-title')?.textContent?.trim() || '',
  }))()`);
  ok(ruPlugins.title === "Плагины" && /[А-Яа-я]/.test(ruPlugins.subtitle), "Russian Plugins header/subtitle localized: " + ruPlugins.title);
  ok(ruPlugins.buttons.some((b) => b.includes("Новый плагин")) && ruPlugins.buttons.some((b) => b.includes("Импорт")) && ruPlugins.buttons.some((b) => b.includes("Обновить")), "Russian Plugins actions localized: " + JSON.stringify(ruPlugins.buttons));
  ok(ruPlugins.empty === "Локальных плагинов пока нет", "Russian Plugins empty state localized: " + ruPlugins.empty);
  ok(ruPlugins.paneTitle === "Расширения (навыки/плагины/MCP/LSP)", "Russian Extensions category label localized: " + ruPlugins.paneTitle);
  await app.evaluate(`document.querySelector('.plugins-new-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.plugin-template-card').length >= 4`), 4000);
  const ruPluginEditor = await app.evaluate(`(() => ({
    templateNames: [...document.querySelectorAll('.plugin-template-card .plugin-template-name')].map((el) => el.textContent.trim()),
    templateDescs: [...document.querySelectorAll('.plugin-template-card .plugin-template-desc')].map((el) => el.textContent.trim()),
    fields: [...document.querySelectorAll('.plugin-editor .plugin-field > span')].map((el) => el.textContent.trim()),
    title: document.querySelector('.plugin-editor-title')?.textContent?.trim() || '',
  }))()`);
  ok(
    ruPluginEditor.templateNames.join("|") === "Пустой плагин|Набор навыков|Слэш-команды|Инструмент-расширение" && ruPluginEditor.templateDescs.every((desc) => /[А-Яа-я]/.test(desc)) && ruPluginEditor.fields.includes("Название"),
    "Russian Plugins template picker/editor fields localized: " + JSON.stringify(ruPluginEditor.templateNames),
  );
  await app.evaluate(`document.querySelector('.plugin-editor-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-editor')`), 3000);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(120);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.empty-state .new-chat-sections'))`), 8000);
  await waitFor(
    () => app.evaluate(`document.querySelectorAll('.launchpad-tile').length === 4 && !/Сканирование|Проверка|Не загружено/.test([...document.querySelectorAll('.launchpad-tile-status')].map((el) => el.textContent).join(' '))`),
    15000,
  );
  const ruLaunchpad = await app.evaluate(`(() => ({
    aria: document.querySelector('.new-chat-sections')?.getAttribute('aria-label') || '',
    kicker: document.querySelector('.launchpad-kicker')?.textContent?.trim() || '',
    sub: document.querySelector('.launchpad-sub')?.textContent?.trim() || '',
    tiles: [...document.querySelectorAll('.launchpad-tile')].map((el) => ({
      title: el.querySelector('.launchpad-tile-title')?.textContent?.trim() || '',
      status: el.querySelector('.launchpad-tile-status')?.textContent?.trim() || '',
    })),
  }))()`);
  ok(ruLaunchpad.aria === "Launchpad" && ruLaunchpad.kicker === "Launchpad" && /[А-Яа-я]/.test(ruLaunchpad.sub), "Russian Launchpad heading localized: " + ruLaunchpad.sub);
  ok(ruLaunchpad.tiles[0]?.title === "Навыки" && ruLaunchpad.tiles[1]?.title === "Плагины" && ruLaunchpad.tiles[2]?.title === "Серверы MCP" && ruLaunchpad.tiles[3]?.title === "LSP", "Russian Launchpad tile titles localized: " + JSON.stringify(ruLaunchpad.tiles.map((t) => t.title)));
  ok(/Навыки не найдены|активно/.test(ruLaunchpad.tiles[0]?.status || "") && /Плагины не установлены|включено/.test(ruLaunchpad.tiles[1]?.status || "") && /Серверы не настроены|подключено/.test(ruLaunchpad.tiles[2]?.status || ""), "Russian Launchpad statuses localized: " + JSON.stringify(ruLaunchpad.tiles.map((t) => t.status)));
  await app.evaluate(`document.querySelector('.context-ring-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-card .context-breakdown'))`), 5000);
  await sleep(350);
  const ruContext = await app.evaluate(`(() => ({
    title: document.querySelector('.context-breakdown-eyebrow span')?.textContent?.trim() || '',
    refresh: document.querySelector('.context-breakdown-refresh span')?.textContent?.trim() || '',
    modalTitle: document.querySelector('.modal-title')?.textContent?.trim() || '',
    modalSubtitle: document.querySelector('.modal-subtitle')?.textContent?.trim() || '',
    text: document.querySelector('.context-breakdown')?.innerText || '',
  }))()`);
  ok(ruContext.title === "Разбор контекста" && ruContext.refresh === "Обновить", "Russian Context Breakdown hero/actions localized: " + ruContext.title + "/" + ruContext.refresh);
  ok(ruContext.modalTitle === "Контекст" && /[А-Яа-я]/.test(ruContext.modalSubtitle), "Russian Context modal header localized: " + ruContext.modalTitle + " — " + ruContext.modalSubtitle);
  ok(/[А-Яа-я]/.test(ruContext.text), "Russian Context Breakdown contains localized copy");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(120);

  // 10. Arabic RTL: Settings 3.0, Plugins, Context Breakdown, Launchpad at 1440x920 and 1024x600.
  await openSettings(null);
  await pickLanguage("ar");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'`), 5000);
  await sleep(150);
  const rtlSettings = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings')?.getBoundingClientRect();
    const nav = document.querySelector('.settings-nav');
    const pane = document.querySelector('#settings-panel-language');
    const icon = document.querySelector('#settings-panel-language .settings-pane-icon')?.getBoundingClientRect();
    const heading = document.querySelector('#settings-panel-language .settings-pane-heading')?.getBoundingClientRect();
    return {
      htmlDir: document.documentElement.dir,
      bodyDir: getComputedStyle(document.body).direction,
      title: document.querySelector('.modal-title')?.textContent?.trim() || '',
      navDir: getComputedStyle(nav).direction,
      paneDir: getComputedStyle(document.querySelector('.settings-v3')).direction,
      tabAlign: getComputedStyle(document.querySelector('.settings-tab')).textAlign,
      navBorderLeft: getComputedStyle(nav).borderLeftWidth,
      navBorderRight: getComputedStyle(nav).borderRightWidth,
      iconRightOfHeading: icon && heading ? icon.left >= heading.left : null,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
    };
  })()`);
  ok(rtlSettings.htmlDir === "rtl" && rtlSettings.bodyDir === "rtl" && rtlSettings.title === "الإعدادات", "Arabic Settings title and RTL direction: " + rtlSettings.title);
  ok(rtlSettings.navDir === "rtl" && rtlSettings.paneDir === "rtl" && rtlSettings.tabAlign === "right", "Arabic Settings 3.0 nav/pane follow RTL");
  ok(rtlSettings.navBorderRight === "0px" && parseFloat(rtlSettings.navBorderLeft) >= 1 && rtlSettings.iconRightOfHeading === true, "Arabic Settings 3.0 mirrors divider and icon/heading order");
  ok(rtlSettings.overflow <= 0 && rtlSettings.paneOverflow <= 1 && rtlSettings.card && rtlSettings.card.w <= 1440 && rtlSettings.card.h <= 920 && rtlSettings.card.left >= 0 && rtlSettings.card.top >= 0, "RTL Settings 3.0 has no horizontal overflow at 1440x920: " + JSON.stringify(rtlSettings.card));
  const shotRtlSettings = artifactPath("i18n-rtl-settings-1440.png");
  await app.evaluate(`document.querySelector('#settings-panel-language .settings-pane-head')?.scrollIntoView({ block: 'start' })`);
  await sleep(100);
  await app.screenshot(shotRtlSettings);
  console.log("ARTIFACT", shotRtlSettings);
  await app.evaluate(`document.querySelector('.settings-tab[data-category="extensions"]')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('#settings-panel-extensions')?.hidden && Boolean(document.querySelector('.plugins-section'))`), 5000);
  await sleep(150);
  const rtlPlugins = await app.evaluate(`(() => {
    const section = document.querySelector('.plugins-section');
    const pane = document.querySelector('#settings-panel-extensions');
    const card = document.querySelector('.modal-settings')?.getBoundingClientRect();
    return {
      dir: getComputedStyle(section).direction,
      textAlign: getComputedStyle(section).textAlign,
      title: document.querySelector('.plugins-title')?.textContent?.trim() || '',
      subtitle: document.querySelector('.plugins-subtitle')?.textContent?.trim() || '',
      overflow: section.scrollWidth - section.clientWidth,
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
    };
  })()`);
  ok(rtlPlugins.dir === "rtl" && rtlPlugins.textAlign === "right" && rtlPlugins.title === "الإضافات" && /[\u0600-\u06FF]/.test(rtlPlugins.subtitle), "Arabic Plugins section localized and RTL: " + rtlPlugins.title);
  ok(rtlPlugins.overflow <= 1 && rtlPlugins.paneOverflow <= 1 && rtlPlugins.docOverflow <= 0 && rtlPlugins.card && rtlPlugins.card.w <= 1440 && rtlPlugins.card.h <= 920, "RTL Plugins pane has no horizontal overflow at 1440x920");
  const shotRtlPlugins = artifactPath("i18n-rtl-plugins-1440.png");
  await app.screenshot(shotRtlPlugins);
  console.log("ARTIFACT", shotRtlPlugins);
  await app.evaluate(`document.querySelector('.plugins-new-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-editor'))`), 3000);
  await app.evaluate(`document.querySelector('.plugin-add-skill')?.click(); document.querySelector('.plugin-add-entry')?.click();`);
  await sleep(150);
  const rtlPluginEditor = await app.evaluate(`(() => ({
    templateNames: [...document.querySelectorAll('.plugin-template-card .plugin-template-name')].map((el) => el.textContent.trim()),
    templateDescs: [...document.querySelectorAll('.plugin-template-card .plugin-template-desc')].map((el) => el.textContent.trim()),
    templateAlign: getComputedStyle(document.querySelector('.plugin-template-card')).textAlign,
    editorDir: getComputedStyle(document.querySelector('.plugin-editor')).direction,
  }))()`);
  ok(
    rtlPluginEditor.templateNames.join("|") === "إضافة فارغة|حزمة مهارات|أوامر الشرطة المائلة|أداة امتداد",
    "Arabic Plugins template picker localized: " + JSON.stringify(rtlPluginEditor.templateNames),
  );
  ok(rtlPluginEditor.editorDir === "rtl" && rtlPluginEditor.templateDescs.every((desc) => /[\u0600-\u06FF]/.test(desc)), "Arabic Plugins editor and template copy follow RTL");
  const rtlCodeInputs = await app.evaluate(`(() => {
    const read = (sel) => { const el = document.querySelector(sel); return el ? { dir: el.dir, direction: getComputedStyle(el).direction, attr: el.getAttribute('dir') } : null; };
    const editor = document.querySelector('.plugin-editor');
    return {
      skillPath: read('.plugin-skill-path'),
      skillContent: read('.plugin-skill-content'),
      entryPath: read('.plugin-entry-path'),
      entryContent: read('.plugin-entry-content'),
      overflow: editor ? editor.scrollWidth - editor.clientWidth : -1,
    };
  })()`);
  ok(rtlCodeInputs.skillPath?.direction === "ltr" && rtlCodeInputs.skillContent?.direction === "ltr" && rtlCodeInputs.entryPath?.direction === "ltr" && rtlCodeInputs.entryContent?.direction === "ltr" && rtlCodeInputs.overflow <= 1, "Plugin path/code inputs stay LTR in RTL and editor fits: " + JSON.stringify(rtlCodeInputs));
  await app.evaluate(`document.querySelector('.plugin-editor-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-editor')`), 3000);
  await app.evaluate(`document.querySelector('.settings-tab[data-category="language"]')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('#settings-panel-language')?.hidden`), 3000);
  await app.evaluate(`document.querySelector('.language-new-pack')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.language-editor-locale'))`), 3000);
  const rtlLocaleInput = await app.evaluate(`(() => { const el = document.querySelector('.language-editor-locale'); return el ? { dir: el.dir, direction: getComputedStyle(el).direction } : null; })()`);
  ok(rtlLocaleInput?.direction === "ltr" && rtlLocaleInput?.dir === "ltr", "Locale tag input stays LTR in RTL");
  await app.evaluate(`document.querySelector('.language-editor-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.language-pack-editor')`), 3000);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(120);
  await app.evaluate(`document.querySelector('.context-ring-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-card .context-breakdown'))`), 5000);
  await sleep(400);
  const rtlContext = await app.evaluate(`(() => {
    const root = document.querySelector('.context-breakdown');
    const modal = document.querySelector('.modal-card')?.getBoundingClientRect();
    const bar = document.querySelector('.context-breakdown-bar')?.getBoundingClientRect();
    const used = document.querySelector('.context-breakdown-bar-used')?.getBoundingClientRect();
    const buffer = document.querySelector('.context-breakdown-bar-buffer')?.getBoundingClientRect();
    const threshold = document.querySelector('.context-breakdown-bar-threshold')?.getBoundingClientRect();
    return {
      dir: getComputedStyle(root).direction,
      textAlign: getComputedStyle(root).textAlign,
      title: document.querySelector('.context-breakdown-eyebrow span')?.textContent?.trim() || '',
      refresh: document.querySelector('.context-breakdown-refresh span')?.textContent?.trim() || '',
      modalTitle: document.querySelector('.modal-title')?.textContent?.trim() || '',
      modalSubtitle: document.querySelector('.modal-subtitle')?.textContent?.trim() || '',
      barGeometry: bar ? {
        left: bar.left,
        width: bar.width,
        usedLeft: used ? used.left : null,
        bufferLeft: buffer ? buffer.left : null,
        thresholdLeft: threshold ? threshold.left : null,
      } : null,
      overflow: root.scrollWidth - root.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      modal: modal ? { w: Math.round(modal.width), h: Math.round(modal.height), left: Math.round(modal.left), top: Math.round(modal.top) } : null,
    };
  })()`);
  ok(rtlContext.dir === "rtl" && rtlContext.textAlign === "right" && rtlContext.title === "تفصيل السياق" && rtlContext.refresh === "تحديث", "Arabic Context Breakdown localized and RTL: " + rtlContext.title);
  ok(rtlContext.modalTitle === "السياق" && /[\u0600-\u06FF]/.test(rtlContext.modalSubtitle), "Arabic Context modal header localized: " + rtlContext.modalTitle);
  const barG = rtlContext.barGeometry;
  ok(barG && barG.usedLeft !== null && barG.usedLeft > barG.left + barG.width * 0.9 && barG.bufferLeft !== null && barG.bufferLeft < barG.left + barG.width * 0.1 && barG.thresholdLeft !== null && barG.thresholdLeft < barG.left + barG.width * 0.1, "Arabic Context bar mirrors used/free/buffer geometry in RTL: " + JSON.stringify(barG));
  ok(rtlContext.overflow <= 1 && rtlContext.docOverflow <= 0 && rtlContext.modal && rtlContext.modal.w <= 1440 && rtlContext.modal.h <= 920, "RTL Context Breakdown has no horizontal overflow at 1440x920");
  const shotRtlContext = artifactPath("i18n-rtl-context-1440.png");
  await app.screenshot(shotRtlContext);
  console.log("ARTIFACT", shotRtlContext);
  await metrics(1024, 600);
  await sleep(150);
  const rtlContextSmall = await app.evaluate(`(() => {
    const root = document.querySelector('.context-breakdown');
    const modal = document.querySelector('.modal-card')?.getBoundingClientRect();
    return {
      overflow: root ? root.scrollWidth - root.clientWidth : -1,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      modal: modal ? { w: Math.round(modal.width), h: Math.round(modal.height), left: Math.round(modal.left), top: Math.round(modal.top) } : null,
    };
  })()`);
  ok(rtlContextSmall.overflow <= 1 && rtlContextSmall.docOverflow <= 0 && rtlContextSmall.modal && rtlContextSmall.modal.w <= 1024 && rtlContextSmall.modal.h <= 600 && rtlContextSmall.modal.left >= 0 && rtlContextSmall.modal.top >= 0, "RTL Context Breakdown has no horizontal overflow at 1024x600: " + JSON.stringify(rtlContextSmall.modal));
  await metrics(1440, 920);
  await sleep(120);
  await app.evaluate(`document.querySelector('.context-breakdown-close')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(120);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.empty-state .new-chat-sections'))`), 8000);
  await waitFor(
    () => app.evaluate(`document.querySelectorAll('.launchpad-tile').length === 4 && !/جارٍ|غير محمّل/.test([...document.querySelectorAll('.launchpad-tile-status')].map((el) => el.textContent).join(' '))`),
    15000,
  );
  await sleep(150);
  const rtlLaunchpad = await app.evaluate(`(() => {
    const section = document.querySelector('.new-chat-sections');
    const tiles = [...document.querySelectorAll('.launchpad-tile')];
    const arrow = tiles[0]?.querySelector('.launchpad-tile-arrow');
    return {
      dir: getComputedStyle(section).direction,
      textAlign: getComputedStyle(tiles[0]).textAlign,
      kicker: document.querySelector('.launchpad-kicker')?.textContent?.trim() || '',
      titles: tiles.map((el) => el.querySelector('.launchpad-tile-title')?.textContent?.trim() || ''),
      statuses: tiles.map((el) => el.querySelector('.launchpad-tile-status')?.textContent?.trim() || ''),
      sameRow: tiles.every((el) => Math.abs(el.getBoundingClientRect().top - tiles[0].getBoundingClientRect().top) <= 2),
      tileOverflow: tiles.reduce((max, el) => Math.max(max, el.scrollWidth - el.clientWidth), 0),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      arrowTransform: arrow ? getComputedStyle(arrow).transform : '',
    };
  })()`);
  ok(rtlLaunchpad.dir === "rtl" && rtlLaunchpad.textAlign === "right" && rtlLaunchpad.titles.join("|") === "المهارات|الإضافات|خوادم MCP|LSP", "Arabic Launchpad tiles localized and RTL: " + rtlLaunchpad.titles.join(" | "));
  ok(/مهارات|نشطة/.test(rtlLaunchpad.statuses[0] || "") && /إضافات|مفعّلة/.test(rtlLaunchpad.statuses[1] || "") && /خوادم|متصل/.test(rtlLaunchpad.statuses[2] || ""), "Arabic Launchpad statuses localized: " + JSON.stringify(rtlLaunchpad.statuses));
  ok(rtlLaunchpad.sameRow && rtlLaunchpad.tileOverflow <= 1 && rtlLaunchpad.docOverflow <= 0, "RTL Launchpad has no horizontal overflow at 1440x920");
  const shotRtlLaunchpad = artifactPath("i18n-rtl-launchpad-1440.png");
  await app.screenshot(shotRtlLaunchpad);
  console.log("ARTIFACT", shotRtlLaunchpad);
  await metrics(1024, 600);
  await sleep(150);
  const rtlLaunchpadSmall = await app.evaluate(`(() => {
    const tiles = [...document.querySelectorAll('.launchpad-tile')];
    return { overflow: tiles.reduce((max, el) => Math.max(max, el.scrollWidth - el.clientWidth), 0), docOverflow: document.documentElement.scrollWidth - window.innerWidth };
  })()`);
  ok(rtlLaunchpadSmall.overflow <= 1 && rtlLaunchpadSmall.docOverflow <= 0, "RTL Launchpad has no horizontal overflow at 1024x600");
  await openSettings(null);
  await app.evaluate(`document.querySelector('.settings-tab[data-category="extensions"]')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('#settings-panel-extensions')?.hidden && Boolean(document.querySelector('.plugins-section'))`), 5000);
  await sleep(150);
  const rtlSmall = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings')?.getBoundingClientRect();
    const pane = document.querySelector('#settings-panel-extensions');
    return {
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      navVisible: (document.querySelector('.settings-nav')?.getClientRects().length || 0) > 0,
      navDir: getComputedStyle(document.querySelector('.settings-nav')).direction,
    };
  })()`);
  ok(rtlSmall.card && rtlSmall.card.w <= 1024 && rtlSmall.card.h <= 600 && rtlSmall.card.left >= 0 && rtlSmall.card.top >= 0 && rtlSmall.navVisible && rtlSmall.navDir === "rtl", "RTL Settings fits 1024x600: " + JSON.stringify(rtlSmall.card));
  ok(rtlSmall.paneOverflow <= 1 && rtlSmall.docOverflow <= 0, "RTL Settings/Plugins has no horizontal overflow at 1024x600");
  const shotRtl1024 = artifactPath("i18n-rtl-1024.png");
  await app.screenshot(shotRtl1024);
  console.log("ARTIFACT", shotRtl1024);
  await metrics(1440, 920);
  await sleep(150);
  await app.evaluate(`document.querySelector('.settings-tab[data-category="appearance"]')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('#settings-panel-appearance')?.hidden`), 3000);
  await app.evaluate(`document.querySelector('.appearance-open-studio')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.theme-studio'))`), 4000);
  await sleep(200);
  const rtlTheme = await app.evaluate(`(() => {
    const hex = document.querySelector('.theme-studio-hex-input');
    const root = document.querySelector('.theme-studio');
    const library = document.querySelector('.theme-studio-library');
    const cardMain = document.querySelector('.theme-studio-card-main');
    const modal = document.querySelector('.modal-card')?.getBoundingClientRect();
    const libStyle = library ? getComputedStyle(library) : null;
    return {
      hexDir: hex ? getComputedStyle(hex).direction : '',
      hexAttr: hex ? hex.getAttribute('dir') : '',
      libraryBorderLeft: libStyle?.borderLeftWidth || '',
      libraryBorderRight: libStyle?.borderRightWidth || '',
      libraryPadLeft: libStyle?.paddingLeft || '',
      libraryPadRight: libStyle?.paddingRight || '',
      cardAlign: cardMain ? getComputedStyle(cardMain).textAlign : '',
      overflow: root ? root.scrollWidth - root.clientWidth : -1,
      modal: modal ? { w: Math.round(modal.width), h: Math.round(modal.height), left: Math.round(modal.left), top: Math.round(modal.top) } : null,
    };
  })()`);
  ok(
    rtlTheme.hexDir === "ltr" && rtlTheme.hexAttr === "ltr" && rtlTheme.overflow <= 1 && rtlTheme.modal && rtlTheme.modal.w <= 1440 && rtlTheme.modal.h <= 920 && rtlTheme.libraryBorderLeft === "1px" && rtlTheme.libraryBorderRight === "0px" && rtlTheme.libraryPadLeft === "10px" && rtlTheme.libraryPadRight === "0px" && rtlTheme.cardAlign !== "left",
    "Theme Studio hex inputs stay LTR and layout mirrors in RTL at 1440x920: " + JSON.stringify({ borders: [rtlTheme.libraryBorderLeft, rtlTheme.libraryBorderRight], pad: [rtlTheme.libraryPadLeft, rtlTheme.libraryPadRight], align: rtlTheme.cardAlign }),
  );
  await metrics(1024, 600);
  await sleep(150);
  const rtlThemeSmall = await app.evaluate(`(() => {
    const root = document.querySelector('.theme-studio');
    const modal = document.querySelector('.modal-card')?.getBoundingClientRect();
    return {
      overflow: root ? root.scrollWidth - root.clientWidth : -1,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      modal: modal ? { w: Math.round(modal.width), h: Math.round(modal.height), left: Math.round(modal.left), top: Math.round(modal.top) } : null,
    };
  })()`);
  ok(rtlThemeSmall.overflow <= 1 && rtlThemeSmall.docOverflow <= 0 && rtlThemeSmall.modal && rtlThemeSmall.modal.w <= 1024 && rtlThemeSmall.modal.h <= 600 && rtlThemeSmall.modal.left >= 0 && rtlThemeSmall.modal.top >= 0, "Theme Studio fits RTL at 1024x600: " + JSON.stringify(rtlThemeSmall.modal));
  await metrics(1440, 920);
  await sleep(120);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.theme-studio')`), 4000);
  await sleep(120);

  // 11. Urdu RTL sanity and final English reset.
  await openSettings(null);
  await pickLanguage("ur");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'ur' && document.documentElement.dir === 'rtl'`), 5000);
  await sleep(150);
  const urdu = await app.evaluate(`(() => ({
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    appDir: document.querySelector('.app')?.dataset.uiDir || '',
    title: document.querySelector('.modal-title')?.textContent?.trim() || '',
    tabs: [...document.querySelectorAll('.settings-tab')].map((el) => el.textContent.trim()),
    navDir: getComputedStyle(document.querySelector('.settings-nav')).direction,
    tabAlign: getComputedStyle(document.querySelector('.settings-tab')).textAlign,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    paneOverflow: document.querySelector('#settings-panel-language').scrollWidth - document.querySelector('#settings-panel-language').clientWidth,
  }))()`);
  ok(urdu.lang === "ur" && urdu.dir === "rtl" && urdu.appDir === "rtl" && urdu.navDir === "rtl" && urdu.tabAlign === "right", "Urdu applies RTL layout to Settings 3.0");
  ok(urdu.title === "ترتیبات" && /[\u0600-\u06FF]/.test(urdu.tabs[0] || ""), "Urdu Settings copy localized: " + urdu.title);
  ok(urdu.overflow <= 0 && urdu.paneOverflow <= 1, "Urdu Settings 3.0 has no horizontal overflow");
  await pickLanguage("en");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'en' && document.documentElement.dir === 'ltr'`), 4000);
  ok(await waitDisk(() => readJson(prefsFile).ui?.uiLanguage === "en"), "final language reset to English");

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during localization flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1600));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    mock?.server?.close?.();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  const passed = finish();
  process.exit(passed ? 0 : 1);
}
