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
  ok(russian.tabs.length === 18 && russian.tabs[1] === "Appearance & Themes" && russian.tabs[17] === "Data, Diagnostics & About", "New Settings 3.0 category labels stay English until localization step 10");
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
  ok(editorState.cardName === "Pirate" && /146/.test(editorState.stringCount || ""), "pack card and string count render");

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
  await pickLanguage("en");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'en'`), 4000);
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
