/**
 * accessibility-reading-ui — v0.5.0 step 23 Accessibility & Reading Mode.
 *
 * Live Settings → Accessibility controls (no planned shells), data attributes
 * + computed styles for dyslexia font / Reading Mode / bionic / ruler / width
 * / line-height / letter-spacing / font size, localStorage + prefs.json
 * persistence, reset-to-defaults, Reader overlay from Settings/TopBar/MoreMenu/
 * Spotlight/shortcut, bionic spans/toggle, ruler, width/font controls, keyboard
 * navigation + focus trap, Escape close + focus restore, 1024x600 zero overflow,
 * Forest Terminal recolor, Arabic RTL with LTR code blocks, reduced motion and
 * zero console errors. Artifacts: accessibility-settings-1440.png, reader-1440.png,
 * reader-bionic-ruler-1440.png, reader-1024.png.
 */
import { chmodSync, readFileSync } from "node:fs";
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

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("accessibility-reading-ui");
const temp = makeTempEnv("pi-nook-accessibility-reading-ui-");
const logs = [];
let mock;
let app;

const prefsFile = path.join(temp.xdg, "pi-nook", "prefs.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const prefsUi = () => readJson(prefsFile).ui || {};

async function waitDisk(check, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // prefs file still being written
    }
    await sleep(60);
  }
  return false;
}

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function click(selector) {
  const clicked = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!clicked) throw new Error("Click target not found: " + selector);
  await sleep(80);
}

async function clickButtonWithText(rootSelector, text) {
  const clicked = await app.evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(rootSelector)});
    if (!root) return false;
    const el = [...root.querySelectorAll('button, .menu-item')].find((node) => (node.textContent || '').replace(/\\s+/g, ' ').trim().includes(${JSON.stringify(text)}));
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Button with text not found: ${rootSelector} :: ${text}`);
  await sleep(120);
}

async function openSettings() {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-title') && document.querySelector('.modal-title').textContent.trim().length > 0)`), 4000);
  await sleep(180);
}

async function clickCategory(category) {
  await app.evaluate(`document.querySelector('.settings-tab[data-category="${category}"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="${category}"]');
        const pane = document.querySelector('#settings-panel-${category}');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && pane.getClientRects().length > 0;
      })()`),
    5000,
  );
  await sleep(120);
}

async function setValue(selector, value) {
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
  await sleep(90);
}

async function pickLanguage(value) {
  await app.evaluate(`document.querySelector('[data-language-select="true"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  await app.evaluate(
    `document.querySelector('.harness-select-menu [role="option"][data-value=${JSON.stringify(value)}]')?.click()`,
  );
  await waitFor(
    () =>
      app.evaluate(
        `!document.querySelector('.harness-select-menu') && document.querySelector('[data-language-select="true"]')?.getAttribute('data-value') === ${JSON.stringify(value)}`,
      ),
    4000,
  );
  await sleep(150);
}

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

async function openReaderFromTopBar() {
  await app.evaluate(`document.querySelector('.topbar-reader')?.focus(); document.querySelector('.topbar-reader')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-overlay'))`), 5000);
  await sleep(160);
}

async function closeReaderWithEscape() {
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.reader-overlay')`), 4000);
  await sleep(120);
}

const replyMarkdown = [
  "# Reader Heading",
  "",
  "First paragraph with **bold text**, `inline code`, and a [link](https://example.com/docs).",
  "",
  "```ts",
  "const answer: number = 42;",
  "console.log(answer);",
  "```",
  "",
  "- first list item",
  "- second list item",
  "",
  "> Quoted wisdom for calm reading.",
  "",
  "Кириллица и café для чтения. " + "A calm reader keeps attention steady across long passages. ".repeat(8),
].join("\n");

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-20T00-00-00-000Z",
    turns: [
      { text: "Accessibility fixture prompt", replyText: replyMarkdown },
      { text: "Second prompt about reading", replyText: replyMarkdown.replace("# Reader Heading", "## Second Reply") },
      { text: "Third prompt with more text", replyText: replyMarkdown.replace("# Reader Heading", "### Third Reply") },
    ],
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
  await sleep(220);

  const defaults = await app.evaluate(`(() => {
    const appEl = document.querySelector('.app');
    const root = document.documentElement;
    const md = document.querySelector('.thread .markdown');
    return {
      appAttrs: {
        readingMode: appEl.getAttribute('data-reading-mode'),
        dyslexia: appEl.getAttribute('data-dyslexia-font'),
        width: appEl.getAttribute('data-reading-width'),
        lineHeight: appEl.getAttribute('data-reading-line-height'),
        letterSpacing: appEl.getAttribute('data-reading-letter-spacing'),
        bionic: appEl.getAttribute('data-bionic-reading'),
        ruler: appEl.getAttribute('data-reading-ruler'),
      },
      rootAttrs: {
        readingMode: root.getAttribute('data-reading-mode'),
        dyslexia: root.getAttribute('data-dyslexia-font'),
        width: root.getAttribute('data-reading-width'),
        lineHeight: root.getAttribute('data-reading-line-height'),
        letterSpacing: root.getAttribute('data-reading-letter-spacing'),
        bionic: root.getAttribute('data-bionic-reading'),
        ruler: root.getAttribute('data-reading-ruler'),
      },
      fontFamily: md ? getComputedStyle(md).fontFamily : '',
      maxWidth: md ? getComputedStyle(md).maxWidth : '',
      lineHeight: md ? getComputedStyle(md).lineHeight : '',
      hasMarkdown: Boolean(md),
    };
  })()`);
  ok(defaults.hasMarkdown, "chat markdown rendered");
  ok(
    defaults.appAttrs.readingMode === "false" && defaults.appAttrs.dyslexia === "false" && defaults.appAttrs.width === "medium" &&
      defaults.appAttrs.lineHeight === "normal" && defaults.appAttrs.letterSpacing === "normal" && defaults.appAttrs.bionic === "false" &&
      defaults.appAttrs.ruler === "false",
    "default reading data attributes on .app are off/neutral: " + JSON.stringify(defaults.appAttrs),
  );
  ok(
    defaults.rootAttrs.readingMode === "false" && defaults.rootAttrs.dyslexia === "false" && defaults.rootAttrs.bionic === "false" && defaults.rootAttrs.ruler === "false",
    "default reading data attributes on documentElement are off: " + JSON.stringify(defaults.rootAttrs),
  );
  ok(!/Atkinson Hyperlegible/.test(defaults.fontFamily), "default chat font is unchanged (no dyslexia stack): " + defaults.fontFamily);
  ok(defaults.maxWidth === "none", "default chat has no reading-mode max-width: " + defaults.maxWidth);

  // 1. Settings → Accessibility live controls.
  await openSettings();
  await clickCategory("accessibility");
  const paneState = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-accessibility');
    return {
      sections: [...pane.querySelectorAll('[data-settings-section]')].map((el) => el.dataset.settingsSection),
      planned: [...pane.querySelectorAll('.settings-planned')].map((el) => el.dataset.settingsSection),
      nativeSelects: pane.querySelectorAll('select').length,
      hasDyslexia: Boolean(pane.querySelector('[data-reading-toggle="dyslexia-font"]')),
      hasReadingMode: Boolean(pane.querySelector('[data-reading-toggle="reading-mode"]')),
      hasBionic: Boolean(pane.querySelector('[data-reading-toggle="bionic"]')),
      hasRuler: Boolean(pane.querySelector('[data-reading-toggle="ruler"]')),
      hasWidth: Boolean(pane.querySelector('[data-reading-width="narrow"]') && pane.querySelector('[data-reading-width="medium"]') && pane.querySelector('[data-reading-width="wide"]')),
      hasLineHeight: Boolean(pane.querySelector('[data-reading-line-height="normal"]') && pane.querySelector('[data-reading-line-height="relaxed"]') && pane.querySelector('[data-reading-line-height="loose"]')),
      hasLetterSpacing: Boolean(pane.querySelector('[data-reading-letter-spacing="normal"]') && pane.querySelector('[data-reading-letter-spacing="wide"]')),
      hasFontStepper: Boolean(pane.querySelector('[data-reader-font="dec"]') && pane.querySelector('[data-reader-font="inc"]')),
      hasOpenReader: Boolean(pane.querySelector('[data-reader-open]')),
      hasReset: Boolean(pane.querySelector('[data-reading-reset]')),
      fontStackText: pane.querySelector('.a11y-font-stack')?.textContent?.trim() || '',
      sampleText: pane.querySelector('[data-a11y-preview="dyslexia"] .a11y-preview-text')?.textContent?.trim() || '',
      previewText: pane.querySelector('[data-a11y-preview="reading"] .a11y-preview-text')?.textContent?.trim() || '',
      hasContrast: Boolean(pane.querySelector('[data-contrast-option="normal"]') && pane.querySelector('[data-contrast-option="high"]')),
      hasMotion: Boolean(pane.querySelector('button[aria-label="Reduced motion"]')),
      hasFontScale: Boolean(pane.querySelector('[data-font-scale="large"]')),
    };
  })()`);
  ok(["dyslexia", "reading-mode", "motion", "contrast"].every((id) => paneState.sections.includes(id)), "accessibility anchors preserved: " + JSON.stringify(paneState.sections));
  ok(paneState.planned.length === 0, "no planned shells remain in Accessibility: " + JSON.stringify(paneState.planned));
  ok(paneState.nativeSelects === 0, "no native selects in Accessibility");
  ok(
    paneState.hasDyslexia && paneState.hasReadingMode && paneState.hasBionic && paneState.hasRuler && paneState.hasWidth &&
      paneState.hasLineHeight && paneState.hasLetterSpacing && paneState.hasFontStepper && paneState.hasOpenReader && paneState.hasReset,
    "all live reading controls render in Accessibility",
  );
  ok(/Atkinson Hyperlegible/.test(paneState.fontStackText) && /OpenDyslexic/.test(paneState.fontStackText) && /Verdana/.test(paneState.fontStackText), "font stack description lists local fonts");
  ok(/quick brown fox/i.test(paneState.sampleText) && /0123456789/.test(paneState.sampleText), "live sample text renders");
  ok(paneState.previewText.length > 20, "reading preview card renders sample paragraph");
  ok(paneState.hasContrast && paneState.hasMotion && paneState.hasFontScale, "legacy motion/contrast/font-scale controls preserved");

  // 2. Dyslexia-friendly font: attrs, computed chat/reader/preview styles, code stays mono.
  await click('[data-reading-toggle="dyslexia-font"]');
  await waitFor(
    () =>
      app.evaluate(
        `document.querySelector('.app')?.getAttribute('data-dyslexia-font') === 'true' && document.documentElement.getAttribute('data-dyslexia-font') === 'true'`,
      ),
    3000,
  );
  ok(await waitDisk(() => prefsUi().dyslexiaFont === true), "dyslexiaFont persisted to prefs.json");
  const fontState = await app.evaluate(`(() => {
    const md = document.querySelector('.thread .markdown');
    const user = document.querySelector('.thread .user-text');
    const code = document.querySelector('.thread .code-block code, .thread .markdown pre code');
    const preview = document.querySelector('[data-a11y-preview="dyslexia"] .a11y-preview-text');
    return {
      md: md ? getComputedStyle(md).fontFamily : '',
      user: user ? getComputedStyle(user).fontFamily : '',
      code: code ? getComputedStyle(code).fontFamily : '',
      codeDir: code ? getComputedStyle(code).direction : '',
      preview: preview ? getComputedStyle(preview).fontFamily : '',
      wordSpacing: md ? getComputedStyle(md).wordSpacing : '',
    };
  })()`);
  ok(/Atkinson Hyperlegible/.test(fontState.md) && /OpenDyslexic/.test(fontState.md) && /Verdana/.test(fontState.md), "chat markdown uses dyslexia font stack: " + fontState.md);
  ok(/Atkinson Hyperlegible/.test(fontState.user), "user message text uses dyslexia font stack");
  ok(/Atkinson Hyperlegible/.test(fontState.preview), "preview uses dyslexia font stack");
  ok(/Mono|monospace/i.test(fontState.code) && !/Atkinson/.test(fontState.code), "code blocks keep monospace font: " + fontState.code);
  ok(fontState.codeDir === "ltr", "chat code stays LTR");
  ok(fontState.wordSpacing !== "normal" && fontState.wordSpacing !== "0px", "dyslexia font adds word spacing: " + fontState.wordSpacing);

  // 3. Reading Mode chat typography.
  await click('[data-reading-toggle="reading-mode"]');
  await waitFor(
    () =>
      app.evaluate(
        `document.querySelector('.app')?.getAttribute('data-reading-mode') === 'true' && document.documentElement.getAttribute('data-reading-mode') === 'true'`,
      ),
    3000,
  );
  ok(await waitDisk(() => prefsUi().readingMode === true), "readingMode persisted to prefs.json");
  const readingChat = await app.evaluate(`(() => {
    const md = document.querySelector('.thread .markdown');
    const style = getComputedStyle(md);
    return {
      maxWidth: style.maxWidth,
      lineHeight: style.lineHeight,
      fontSize: parseFloat(style.fontSize),
      letterSpacing: style.letterSpacing,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      threadOverflow: (() => { const t = document.querySelector('.thread'); return t ? t.scrollWidth - t.clientWidth : 0; })(),
    };
  })()`);
  ok(readingChat.maxWidth !== "none" && parseFloat(readingChat.maxWidth) > 0, "reading mode constrains measure (max-width): " + readingChat.maxWidth);
  const readingRatio = parseFloat(readingChat.lineHeight) / readingChat.fontSize;
  ok(readingRatio >= 1.7, "reading mode increases line-height: " + readingRatio.toFixed(2));
  ok(parseFloat(readingChat.letterSpacing) > 0, "reading mode adds letter spacing: " + readingChat.letterSpacing);
  ok(readingChat.overflow <= 0 && readingChat.threadOverflow <= 1, "reading mode does not overflow layout");

  // 4. Bionic reading in chat + preview (code/links plain).
  await click('[data-reading-toggle="bionic"]');
  await waitFor(
    () =>
      app.evaluate(
        `document.querySelector('.app')?.getAttribute('data-bionic-reading') === 'true' && document.documentElement.getAttribute('data-bionic-reading') === 'true'`,
      ),
    3000,
  );
  ok(await waitDisk(() => prefsUi().bionicReading === true), "bionicReading persisted to prefs.json");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.thread .markdown .bionic-bold').length > 0`), 3000);
  const bionicChat = await app.evaluate(`(() => {
    const md = document.querySelector('.thread .markdown');
    const code = document.querySelector('.thread .code-block');
    return {
      spans: md.querySelectorAll('.bionic-bold').length,
      codeSpans: code ? code.querySelectorAll('.bionic-bold').length : -1,
      linkSpans: md.querySelectorAll('a .bionic-bold').length,
      codeText: code?.textContent || '',
      previewSpans: document.querySelectorAll('[data-a11y-preview] .bionic-bold').length,
    };
  })()`);
  ok(bionicChat.spans > 0, "bionic spans render in chat messages");
  ok(bionicChat.previewSpans > 0, "bionic spans render in Accessibility preview");
  ok(bionicChat.codeSpans === 0, "code blocks are never bionic");
  ok(bionicChat.linkSpans === 0, "links are never bionic");
  ok(/const answer: number = 42;/.test(bionicChat.codeText), "code content preserved");

  // 5. Reading ruler preview + width/line-height/letter-spacing/font-size controls.
  await click('[data-reading-toggle="ruler"]');
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.getAttribute('data-reading-ruler') === 'true'`), 3000);
  ok(await waitDisk(() => prefsUi().readingRuler === true), "readingRuler persisted to prefs.json");
  ok(await app.evaluate(`Boolean(document.querySelector('.a11y-reading-preview .reader-ruler'))`), "reading ruler preview appears in settings");

  await click('#settings-panel-accessibility [data-reading-width="narrow"]');
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.getAttribute('data-reading-width') === 'narrow'`), 3000);
  const narrowMax = await app.evaluate(`getComputedStyle(document.querySelector('.thread .markdown')).maxWidth`);
  await click('#settings-panel-accessibility [data-reading-width="wide"]');
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.getAttribute('data-reading-width') === 'wide'`), 3000);
  const wideMax = await app.evaluate(`getComputedStyle(document.querySelector('.thread .markdown')).maxWidth`);
  ok(narrowMax !== wideMax && parseFloat(wideMax) > parseFloat(narrowMax), `reading width changes chat measure (${narrowMax} -> ${wideMax})`);

  await click('#settings-panel-accessibility [data-reading-line-height="relaxed"]');
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.getAttribute('data-reading-line-height') === 'relaxed'`), 3000);
  const relaxedLine = await app.evaluate(`getComputedStyle(document.querySelector('.thread .markdown')).lineHeight`);
  await click('#settings-panel-accessibility [data-reading-line-height="loose"]');
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.getAttribute('data-reading-line-height') === 'loose'`), 3000);
  const looseLine = await app.evaluate(`getComputedStyle(document.querySelector('.thread .markdown')).lineHeight`);
  ok(parseFloat(looseLine) > parseFloat(relaxedLine), `line-height control updates preview/chat line-height (${relaxedLine} -> ${looseLine})`);

  await click('#settings-panel-accessibility [data-reading-letter-spacing="wide"]');
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.getAttribute('data-reading-letter-spacing') === 'wide'`), 3000);
  ok(await waitDisk(() => prefsUi().readingLetterSpacing === "wide"), "letterSpacing persisted to prefs.json");

  await click('#settings-panel-accessibility [data-reader-font="inc"]');
  await click('#settings-panel-accessibility [data-reader-font="inc"]');
  await waitFor(() => app.evaluate(`document.querySelector('[data-reader-font-size]')?.getAttribute('data-reader-font-size') === '20'`), 3000);
  ok(await waitDisk(() => prefsUi().readerFontSize === 20), "readerFontSize persisted to prefs.json");
  ok((await app.evaluate(`document.querySelector('[data-reader-font-size]')?.textContent?.trim() === '20px'`)), "font size stepper shows 20px");

  // localStorage mirror + prefs.json snapshot.
  const stored = await app.evaluate(`(() => {
    try { return JSON.parse(localStorage.getItem('pi-nook.reading.prefs') || 'null'); } catch { return null; }
  })()`);
  ok(
    stored && stored.dyslexiaFont === true && stored.readingMode === true && stored.readingWidth === "wide" &&
      stored.readingLineHeight === "loose" && stored.readingLetterSpacing === "wide" && stored.bionicReading === true &&
      stored.readingRuler === true && stored.readerFontSize === 20,
    "reading preferences mirrored to localStorage: " + JSON.stringify(stored),
  );
  ok(await waitDisk(() => prefsUi().readingWidth === "wide" && prefsUi().readingLineHeight === "loose"), "width/lineHeight persisted to prefs.json");

  // 6. Reset reading settings restores defaults and original chat styles.
  await click('[data-reading-reset]');
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const appEl = document.querySelector('.app');
        return appEl.getAttribute('data-reading-mode') === 'false' && appEl.getAttribute('data-dyslexia-font') === 'false' &&
          appEl.getAttribute('data-bionic-reading') === 'false' && appEl.getAttribute('data-reading-ruler') === 'false' &&
          appEl.getAttribute('data-reading-width') === 'medium' && appEl.getAttribute('data-reading-line-height') === 'normal' &&
          appEl.getAttribute('data-reading-letter-spacing') === 'normal';
      })()`),
    3000,
  );
  ok(
    await waitDisk(() => {
      const ui = prefsUi();
      return ui.dyslexiaFont === false && ui.readingMode === false && ui.readingWidth === "medium" && ui.readingLineHeight === "normal" &&
        ui.readingLetterSpacing === "normal" && ui.bionicReading === false && ui.readingRuler === false && ui.readerFontSize === 18;
    }),
    "reset restores defaults in prefs.json",
  );
  const resetState = await app.evaluate(`(() => {
    const md = document.querySelector('.thread .markdown');
    const style = getComputedStyle(md);
    return {
      fontFamily: style.fontFamily,
      maxWidth: style.maxWidth,
      bionic: document.querySelectorAll('.thread .markdown .bionic-bold').length,
      ruler: document.querySelectorAll('.a11y-reading-preview .reader-ruler').length,
      fontValue: document.querySelector('[data-reader-font-size]')?.textContent?.trim(),
    };
  })()`);
  ok(!/Atkinson Hyperlegible/.test(resetState.fontFamily), "reset restores default chat font");
  ok(resetState.maxWidth === "none", "reset restores default chat max-width: " + resetState.maxWidth);
  ok(resetState.bionic === 0 && resetState.ruler === 0 && resetState.fontValue === "18px", "reset clears bionic spans/ruler preview and font size");

  // 7. Re-enable a full reading setup and screenshot Settings.
  await click('[data-reading-toggle="dyslexia-font"]');
  await click('[data-reading-toggle="reading-mode"]');
  await click('[data-reading-toggle="bionic"]');
  await click('[data-reading-toggle="ruler"]');
  await click('#settings-panel-accessibility [data-reading-width="narrow"]');
  await click('#settings-panel-accessibility [data-reading-line-height="relaxed"]');
  await click('#settings-panel-accessibility [data-reading-letter-spacing="wide"]');
  await click('#settings-panel-accessibility [data-reader-font="inc"]');
  await click('#settings-panel-accessibility [data-reader-font="inc"]');
  await waitFor(() => app.evaluate(`document.querySelector('[data-reader-font-size]')?.getAttribute('data-reader-font-size') === '20'`), 3000);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const a = document.querySelector('.app');
        return a.getAttribute('data-reading-mode') === 'true' && a.getAttribute('data-dyslexia-font') === 'true' &&
          a.getAttribute('data-bionic-reading') === 'true' && a.getAttribute('data-reading-ruler') === 'true' &&
          a.getAttribute('data-reading-width') === 'narrow' && a.getAttribute('data-reading-line-height') === 'relaxed' &&
          a.getAttribute('data-reading-letter-spacing') === 'wide';
      })()`),
    3000,
  );
  await app.evaluate(`document.querySelector('[data-settings-section="reading-mode"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(140);
  await shot("accessibility-settings-1440.png");

  // 8. Open Reader from Settings and verify content, bionic, ruler, controls.
  await click('[data-reader-open]');
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-overlay'))`), 5000);
  await sleep(180);
  const reader = await app.evaluate(`(() => {
    const overlay = document.querySelector('.reader-overlay');
    const shell = document.querySelector('.reader-shell');
    const article = document.querySelector('.reader-article');
    const wrap = document.querySelector('.reader-article-wrap');
    const code = document.querySelector('.reader-code');
    const codePre = code?.querySelector('pre');
    return {
      role: overlay?.getAttribute('role'),
      ariaModal: overlay?.getAttribute('aria-modal'),
      labelledby: overlay?.getAttribute('aria-labelledby'),
      titleId: document.querySelector('.reader-title')?.id,
      title: document.querySelector('.reader-title')?.textContent?.trim(),
      subtitle: document.querySelector('.reader-subtitle')?.textContent?.trim(),
      session: document.querySelector('.reader-session-name')?.textContent?.trim(),
      messages: document.querySelectorAll('.reader-message').length,
      userMessages: document.querySelectorAll('.reader-message-user').length,
      assistantMessages: document.querySelectorAll('.reader-message-assistant').length,
      roles: [...new Set([...document.querySelectorAll('.reader-role')].map((el) => el.textContent.trim()))],
      times: document.querySelectorAll('.reader-message time.reader-time').length,
      bionicSpans: document.querySelectorAll('.reader-message .bionic-bold').length,
      codeBlocks: document.querySelectorAll('.reader-code').length,
      codeDir: code?.getAttribute('dir'),
      codeComputedDir: code ? getComputedStyle(code).direction : '',
      preComputedDir: codePre ? getComputedStyle(codePre).direction : '',
      codeText: code?.textContent || '',
      ruler: Boolean(document.querySelector('.reader-ruler')),
      widthAttr: overlay?.getAttribute('data-reading-width'),
      lineHeightAttr: overlay?.getAttribute('data-reading-line-height'),
      letterSpacingAttr: overlay?.getAttribute('data-reading-letter-spacing'),
      fontValue: document.querySelector('.reader-font-value')?.textContent?.trim(),
      articleFontSize: article ? getComputedStyle(article).fontSize : '',
      articleLineHeight: article ? getComputedStyle(article).lineHeight : '',
      articleLetterSpacing: article ? getComputedStyle(article).letterSpacing : '',
      articleMaxWidth: article ? getComputedStyle(article).maxWidth : '',
      shell: shell ? { w: shell.getBoundingClientRect().width, h: shell.getBoundingClientRect().height, top: shell.getBoundingClientRect().top, left: shell.getBoundingClientRect().left } : null,
      scrollable: wrap ? wrap.scrollHeight > wrap.clientHeight + 10 : false,
      scrollHeight: wrap?.scrollHeight || 0,
      clientHeight: wrap?.clientHeight || 0,
      toolbarRole: document.querySelector('.reader-toolbar')?.getAttribute('role'),
      toolbarLabel: document.querySelector('.reader-toolbar')?.getAttribute('aria-label'),
      articleLabel: article?.getAttribute('aria-label'),
      rulerAriaHidden: document.querySelector('.reader-ruler')?.getAttribute('aria-hidden'),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(reader.role === "dialog" && reader.ariaModal === "true" && reader.labelledby === reader.titleId, "Reader is an accessible modal dialog");
  ok(reader.title === "Reader" && Boolean(reader.session) && /messages/.test(reader.subtitle || ""), "Reader header shows title, session name and message count: " + reader.subtitle);
  ok(reader.messages === 6 && reader.userMessages === 3 && reader.assistantMessages === 3, `Reader renders 6 messages (user/assistant): ${reader.messages}`);
  ok(reader.roles.includes("You") && reader.roles.includes("Assistant"), "Reader shows role labels");
  ok(reader.times === 6, "Reader preserves message timestamps: " + reader.times);
  ok(reader.bionicSpans > 0, "Reader renders bionic spans when bionicReading is on");
  ok(reader.codeBlocks >= 1 && /const answer: number = 42;/.test(reader.codeText), "Reader code block content preserved");
  ok(reader.codeDir === "ltr" && reader.codeComputedDir === "ltr" && reader.preComputedDir === "ltr", "Reader code blocks stay LTR");
  ok(reader.ruler && reader.rulerAriaHidden === "true", "Reader ruler renders and is aria-hidden");
  ok(reader.widthAttr === "narrow" && reader.lineHeightAttr === "relaxed" && reader.letterSpacingAttr === "wide", "Reader inherits reading data attributes");
  ok(reader.fontValue === "20px" && reader.articleFontSize === "20px", `Reader font size applied (${reader.fontValue} / ${reader.articleFontSize})`);
  ok(parseFloat(reader.articleLetterSpacing) > 0, "Reader letter spacing applied: " + reader.articleLetterSpacing);
  ok(reader.toolbarRole === "toolbar" && Boolean(reader.toolbarLabel) && Boolean(reader.articleLabel), "Reader toolbar/article ARIA labels present");
  ok(reader.shell && Math.round(reader.shell.w) <= 1120 && reader.shell.h <= 900 && reader.overflow <= 0, "Reader fits 1440x920 without overflow: " + JSON.stringify(reader.shell));
  ok(reader.scrollable, `Reader content scrolls inside overlay (${reader.scrollHeight}/${reader.clientHeight})`);

  await shot("reader-bionic-ruler-1440.png");

  // 9. Reader controls: width, line-height, bionic/ruler toggles, font size, keyboard navigation, focus trap.
  const narrowReaderMax = await app.evaluate(`getComputedStyle(document.querySelector('.reader-article')).maxWidth`);
  await click('.reader-overlay [data-reader-width="wide"]');
  await waitFor(() => app.evaluate(`document.querySelector('.reader-overlay')?.getAttribute('data-reading-width') === 'wide'`), 3000);
  const wideReaderMax = await app.evaluate(`getComputedStyle(document.querySelector('.reader-article')).maxWidth`);
  ok(parseFloat(wideReaderMax) > parseFloat(narrowReaderMax), `Reader width switch changes article measure (${narrowReaderMax} -> ${wideReaderMax})`);

  const relaxedReaderLine = await app.evaluate(`getComputedStyle(document.querySelector('.reader-article')).lineHeight`);
  await click('.reader-overlay [data-reader-line-height="loose"]');
  await waitFor(() => app.evaluate(`document.querySelector('.reader-overlay')?.getAttribute('data-reading-line-height') === 'loose'`), 3000);
  const looseReaderLine = await app.evaluate(`getComputedStyle(document.querySelector('.reader-article')).lineHeight`);
  ok(parseFloat(looseReaderLine) > parseFloat(relaxedReaderLine), "Reader line-height control applies");

  await click('.reader-overlay [data-reader-toggle="bionic"]');
  await waitFor(() => app.evaluate(`document.querySelectorAll('.reader-message .bionic-bold').length === 0`), 3000);
  const offBionic = await app.evaluate(`({ markdown: document.querySelectorAll('.reader-message .markdown').length, code: document.querySelectorAll('.reader-message .code-block').length })`);
  ok(offBionic.markdown >= 6 && offBionic.code >= 3, "turning bionic off renders rich Markdown in Reader");
  await click('.reader-overlay [data-reader-toggle="bionic"]');
  await waitFor(() => app.evaluate(`document.querySelectorAll('.reader-message .bionic-bold').length > 0`), 3000);
  ok(true, "Reader bionic toggle works both ways");

  await click('.reader-overlay [data-reader-toggle="ruler"]');
  await waitFor(() => app.evaluate(`!document.querySelector('.reader-ruler')`), 3000);
  ok(!(await app.evaluate(`Boolean(document.querySelector('.reader-ruler'))`)), "Reader ruler toggle hides ruler");
  await click('.reader-overlay [data-reader-toggle="ruler"]');
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-ruler'))`), 3000);

  await click('.reader-overlay [data-reader-font="inc"]');
  await waitFor(() => app.evaluate(`document.querySelector('.reader-font-value')?.textContent?.trim() === '21px'`), 3000);
  ok((await app.evaluate(`getComputedStyle(document.querySelector('.reader-article')).fontSize`)) === "21px", "Reader A+ control updates font size");
  await click('.reader-overlay [data-reader-font="dec"]');
  await waitFor(() => app.evaluate(`document.querySelector('.reader-font-value')?.textContent?.trim() === '20px'`), 3000);
  ok(true, "Reader A- control updates font size");

  const scrollBefore = await app.evaluate(`(() => { const w = document.querySelector('.reader-article-wrap'); w.scrollTop = 0; return w.scrollTop; })()`);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', code: 'PageDown', bubbles: true, cancelable: true }))`);
  await sleep(420);
  const scrollAfterPageDown = await app.evaluate(`document.querySelector('.reader-article-wrap').scrollTop`);
  ok(scrollAfterPageDown > scrollBefore, `PageDown scrolls Reader (${scrollBefore} -> ${scrollAfterPageDown})`);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', bubbles: true, cancelable: true }))`);
  await sleep(420);
  const scrollAfterEnd = await app.evaluate(`document.querySelector('.reader-article-wrap').scrollTop`);
  ok(scrollAfterEnd > scrollAfterPageDown, `End scrolls Reader to bottom (${scrollAfterEnd})`);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', code: 'Home', bubbles: true, cancelable: true }))`);
  await sleep(420);
  ok((await app.evaluate(`document.querySelector('.reader-article-wrap').scrollTop`)) < scrollAfterEnd, "Home scrolls Reader back to top");
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', code: 'PageUp', bubbles: true, cancelable: true }))`);
  await sleep(300);

  const trap = await app.evaluate(`(() => {
    const shell = document.querySelector('.reader-shell');
    const nodes = [...shell.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter((el) => el.getClientRects().length > 0);
    nodes[nodes.length - 1].focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true }));
    const wrappedForward = document.activeElement === nodes[0];
    nodes[0].focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    const wrappedBackward = document.activeElement === nodes[nodes.length - 1];
    return { count: nodes.length, wrappedForward, wrappedBackward };
  })()`);
  ok(trap.count > 5 && trap.wrappedForward && trap.wrappedBackward, "Reader traps Tab focus in both directions");

  // 10. Clean reader screenshot (bionic/ruler off) then close with Esc.
  await click('.reader-overlay [data-reader-toggle="bionic"]');
  await click('.reader-overlay [data-reader-toggle="ruler"]');
  await click('.reader-overlay [data-reader-width="medium"]');
  await click('.reader-overlay [data-reader-line-height="relaxed"]');
  await waitFor(
    () =>
      app.evaluate(
        `!document.querySelector('.reader-ruler') && document.querySelectorAll('.reader-message .bionic-bold').length === 0 && document.querySelector('.reader-overlay')?.getAttribute('data-reading-width') === 'medium'`,
      ),
    3000,
  );
  await shot("reader-1440.png");
  await closeReaderWithEscape();
  ok(true, "Escape closes Reader");

  // Re-enable bionic/ruler in settings for later checks? Use reader toggle after opening via TopBar.
  // 11. Entry points: TopBar (focus restore), MoreMenu, Spotlight, keyboard shortcut.
  await openReaderFromTopBar();
  ok(true, "TopBar button opens Reader");
  await closeReaderWithEscape();
  await waitFor(() => app.evaluate(`document.activeElement === document.querySelector('.topbar-reader')`), 3000);
  ok(true, "closing Reader restores focus to the TopBar opener");

  await click(".topbar-more-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.dropdown-menu'))`), 3000);
  await clickButtonWithText(".dropdown-menu", "Reading Mode");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-overlay'))`), 5000);
  ok(true, "MoreMenu Reading Mode opens Reader");
  await closeReaderWithEscape();

  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-input'))`), 4000);
  await sleep(120);
  await setValue(".spotlight-input", "Reading Mode");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.spotlight-item').length > 0`), 4000);
  await clickButtonWithText(".spotlight-list", "Reading Mode");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-overlay'))`), 5000);
  ok(true, "Spotlight Reading Mode action opens Reader");
  await closeReaderWithEscape();

  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-overlay'))`), 5000);
  ok(true, "Ctrl/Cmd+Shift+M opens Reader");
  await closeReaderWithEscape();

  // 12. 1024x600 fit + screenshot.
  await metrics(1024, 600);
  await sleep(160);
  await openReaderFromTopBar();
  const small = await app.evaluate(`(() => {
    const shell = document.querySelector('.reader-shell')?.getBoundingClientRect();
    const header = document.querySelector('.reader-header')?.getBoundingClientRect();
    const wrap = document.querySelector('.reader-article-wrap');
    const close = document.querySelector('.reader-close')?.getBoundingClientRect();
    return {
      shell: shell ? { w: Math.round(shell.width), h: Math.round(shell.height), left: Math.round(shell.left), top: Math.round(shell.top) } : null,
      header: header ? { w: Math.round(header.width), h: Math.round(header.height) } : null,
      close: close ? { right: Math.round(close.right), top: Math.round(close.top) } : null,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      shellOverflowX: document.querySelector('.reader-shell') ? document.querySelector('.reader-shell').scrollWidth - document.querySelector('.reader-shell').clientWidth : 0,
      wrapOverflowX: wrap ? wrap.scrollWidth - wrap.clientWidth : 0,
      article: document.querySelector('.reader-article')?.getBoundingClientRect().width || 0,
      overflowY: wrap ? getComputedStyle(wrap).overflowY : '',
    };
  })()`);
  ok(small.shell && small.shell.w <= 1024 && small.shell.h <= 600 && small.shell.left >= 0 && small.shell.top >= 0, "Reader fits 1024x600: " + JSON.stringify(small.shell));
  ok(small.close && small.close.right <= 1024 && small.close.top >= 0, "Reader close button reachable at 1024x600");
  ok(small.docOverflow <= 0 && small.bodyOverflow <= 0 && small.shellOverflowX <= 1 && small.wrapOverflowX <= 1, "Reader has zero horizontal overflow at 1024x600: " + JSON.stringify({ d: small.docOverflow, b: small.bodyOverflow, s: small.shellOverflowX, w: small.wrapOverflowX }));
  ok(small.overflowY === "auto" && small.article <= small.shell.w, "Reader article scrolls inside the 1024x600 shell");
  await shot("reader-1024.png");
  await closeReaderWithEscape();
  await metrics(1440, 920);
  await sleep(160);

  // 13. RTL (Arabic): reader layout RTL, code blocks LTR, zero overflow.
  await openSettings();
  await clickCategory("language");
  await pickLanguage("ar");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'`), 5000);
  await clickCategory("accessibility");
  await click('[data-reader-open]');
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-overlay'))`), 5000);
  await sleep(160);
  if (!(await app.evaluate(`Boolean(document.querySelector('.reader-code'))`))) {
    await click('.reader-overlay [data-reader-toggle="bionic"]');
    await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-code'))`), 3000);
  }
  const rtl = await app.evaluate(`(() => {
    const overlay = document.querySelector('.reader-overlay');
    const article = document.querySelector('.reader-article');
    const code = document.querySelector('.reader-code');
    const ruler = document.querySelector('.reader-ruler');
    return {
      docDir: document.documentElement.dir,
      overlayDir: getComputedStyle(overlay).direction,
      articleDir: article ? getComputedStyle(article).direction : '',
      articleTextAlign: article ? getComputedStyle(article).textAlign : '',
      codeDir: code?.getAttribute('dir'),
      codeComputedDir: code ? getComputedStyle(code).direction : '',
      codeAlign: code ? getComputedStyle(code).textAlign : '',
      ruler: Boolean(ruler),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      shell: document.querySelector('.reader-shell')?.getBoundingClientRect().width || 0,
    };
  })()`);
  ok(rtl.docDir === "rtl" && rtl.overlayDir === "rtl" && rtl.articleDir === "rtl", "Arabic RTL direction applies to Reader article: " + JSON.stringify(rtl));
  ok(rtl.codeDir === "ltr" && rtl.codeComputedDir === "ltr" && rtl.codeAlign === "left", "Reader code blocks stay LTR in RTL");
  ok(rtl.overflow <= 0 && rtl.shell <= 1440, "RTL Reader has no horizontal overflow");
  await closeReaderWithEscape();
  await openSettings();
  await clickCategory("language");
  await pickLanguage("en");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'en' && document.documentElement.dir === 'ltr'`), 5000);
  await clickCategory("accessibility");
  // Turn reduced motion on for the reader check.
  await click('#settings-panel-accessibility button[aria-label="Reduced motion"]');
  await waitFor(() => app.evaluate(`document.documentElement.dataset.reducedMotion === 'true'`), 3000);

  // 14. Forest Terminal recolor + reduced motion in Reader.
  await app.evaluate(`window.piDesktop.themes.setActive('forest-terminal')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await click('[data-reader-open]');
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.reader-overlay'))`), 5000);
  await sleep(160);
  const forest = await app.evaluate(`(() => {
    const appEl = document.querySelector('.app');
    const shell = document.querySelector('.reader-shell');
    const chip = document.querySelector('.reader-chip');
    const overlay = document.querySelector('.reader-overlay');
    return {
      themeId: appEl?.dataset.themeId,
      stage: getComputedStyle(appEl).getPropertyValue('--stage').trim(),
      shellBg: shell ? getComputedStyle(shell).backgroundColor : '',
      overlayBg: overlay ? getComputedStyle(overlay).backgroundColor : '',
      chipTransition: chip ? getComputedStyle(chip).transitionDuration : '',
      chipAnimation: chip ? getComputedStyle(chip).animationName : '',
      reducedMotion: document.documentElement.dataset.reducedMotion,
    };
  })()`);
  ok(forest.themeId === "forest-terminal" && forest.shellBg && forest.overlayBg, "Forest Terminal theme applies to Reader surfaces");
  ok(forest.stage.toLowerCase() !== "#08152e", "Forest Terminal --stage token differs from Nocturne: " + forest.stage);
  ok(forest.reducedMotion === "true" && forest.chipTransition.includes("0s") && forest.chipAnimation === "none", `reduced motion disables Reader transitions (${forest.chipTransition}/${forest.chipAnimation})`);
  await shot("reader-forest-terminal-1440.png");
  await closeReaderWithEscape();
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await openSettings();
  await clickCategory("accessibility");
  await click('#settings-panel-accessibility button[aria-label="Reduced motion"]');
  await waitFor(() => app.evaluate(`document.documentElement.dataset.reducedMotion === 'false'`), 3000);

  // 15. Settings accessibility pane at 1024x600 fits without overflow.
  await metrics(1024, 600);
  await sleep(160);
  const smallSettings = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings')?.getBoundingClientRect();
    const pane = document.querySelector('#settings-panel-accessibility');
    return {
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
      paneOverflowX: pane ? pane.scrollWidth - pane.clientWidth : 0,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(smallSettings.card && smallSettings.card.w <= 1024 && smallSettings.card.h <= 600 && smallSettings.card.left >= 0 && smallSettings.card.top >= 0, "Settings Accessibility fits 1024x600: " + JSON.stringify(smallSettings.card));
  ok(smallSettings.paneOverflowX <= 1 && smallSettings.docOverflow <= 0, "Accessibility pane has no horizontal overflow at 1024x600: " + JSON.stringify(smallSettings));
  await metrics(1440, 920);
  await sleep(160);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "zero console errors during accessibility/reader flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1800));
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
