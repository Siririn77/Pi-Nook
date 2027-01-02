/**
 * spotlight-ui — v0.5.0 step 17: Spotlight universal command palette
 * (Ctrl/Cmd+K, search/ranking/highlight/keyboard/ARIA/focus trap), Quick Capture
 * HUD (Ctrl/Cmd+Shift+Space, URL→link auto detect, title/tags, Ctrl+Enter save,
 * toast + Open Inbox action, persisted inbox.json), Inbox modal (filters/search/
 * stats/toggle/edit/copy/archive/clear/delete/insert/composer/start chat),
 * 1024×600 fit, Forest Terminal recolor, RTL sanity and zero console errors.
 */
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  ROOT,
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
const { ok, finish } = createReporter("spotlight-ui");
const temp = makeTempEnv("pi-nook-spotlight-ui-");
const logs = [];
let mock;
let app;

const configRoot = path.join(temp.xdg, "pi-nook");
const inboxFile = path.join(configRoot, "inbox.json");
const readInboxDisk = () => JSON.parse(readFileSync(inboxFile, "utf8"));
const modeOf = (file) => statSync(file).mode & 0o777;

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

async function waitDisk(check, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file may be mid-write
    }
    await sleep(60);
  }
  return false;
}

async function setValue(selector, value) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Input not found: " + selector);
  await sleep(80);
}

async function click(selector) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!done) throw new Error("Click target not found: " + selector);
  await sleep(80);
}

async function dispatchKey(selector, key, options = {}) {
  await app.evaluate(`(() => {
    const target = ${selector === "window" ? "window" : `document.querySelector(${JSON.stringify(selector)})`};
    if (!target) throw new Error("Key target not found: " + ${JSON.stringify(selector)});
    target.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }, ${JSON.stringify(options)})));
  })()`);
  await sleep(80);
}

const openSpotlight = async () => {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight[role="dialog"]'))`), 5000);
  await waitFor(() => app.evaluate(`document.activeElement === document.querySelector('.spotlight-input')`), 3000);
  await sleep(120);
};

const setSpotlightQuery = async (value) => {
  await setValue(".spotlight-input", value);
  await sleep(220);
};

const openQuickCapture = async (via = "shortcut") => {
  if (via === "ipc") {
    await app.evaluate(`window.piDesktop.quickCapture.open()`);
  } else {
    await app.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`,
    );
  }
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.quick-capture-hud'))`), 5000);
  await waitFor(() => app.evaluate(`document.activeElement === document.querySelector('.quick-capture-textarea')`), 3000);
  await sleep(120);
};

const dismissToasts = async () => {
  await app.evaluate(`(() => { document.querySelectorAll('.toast-close').forEach((el) => el.click()); })()`);
  await sleep(120);
};

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_SPOTLIGHT", { delayMs: 15 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);

  mkdirSync(path.join(temp.workspace, "src"), { recursive: true });
  writeFileSync(path.join(temp.workspace, "src", "spotlight-target.txt"), "SPOTLIGHT_TARGET_CONTENT\nsecond line\n", "utf8");
  writeFileSync(path.join(temp.workspace, "README.md"), "# Spotlight workspace\n", "utf8");
  const memDir = path.join(temp.agentDir, "memory");
  mkdirSync(memDir, { recursive: true });
  writeFileSync(path.join(memDir, "soul.md"), "# Soul\nCore identity\n", "utf8");
  writeFileSync(path.join(memDir, "01-user.md"), "# User\nShort replies\n", "utf8");
  writeFileSync(path.join(temp.agentDir, "AGENTS.md"), "# Instructions\nVerify changes\n", "utf8");
  writeFileSync(
    path.join(memDir, "02-preferences.md"),
    "# Preferences\n\n## UI\n- Prefers zephyr cobalt accents\n- Uses English labels\n",
    "utf8",
  );

  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "77777777-7777-4777-8777-777777777777",
    prefix: "2026-02-09T00-00-00-000Z",
    turns: [{ text: "Spotlight session prompt", replyText: "Spotlight session reply" }],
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
  await sleep(350);

  // 1. OS-global shortcut surface is gone (Quick Capture is in-app only; avoids the native portal prompt).
  const info = await app.evaluate(`window.piDesktop.appInfo()`);
  ok(
    info && !("shortcuts" in info) && info?.shortcuts === undefined,
    "no OS-global shortcut exposed (Quick Capture is in-app only): " + JSON.stringify(info?.shortcuts),
  );
  const mainSource = readFileSync(path.join(ROOT, "electron", "main.ts"), "utf8");
  ok(
    !mainSource.includes("globalShortcut") &&
      !mainSource.includes("registerQuickCaptureShortcut") &&
      !mainSource.includes("CommandOrControl+Shift+Space"),
    'electron/main.ts registers no OS-global shortcut (prevents native "Add Keyboard Shortcuts" portal prompt)',
  );

  // 2. In-app Ctrl/Cmd+Shift+Space Quick Capture HUD: compact centered, URL auto-link, title/tags, Ctrl+Enter save + toast.
  await openQuickCapture("shortcut");
  const hudInfo = await app.evaluate(`(() => {
    const hud = document.querySelector('.quick-capture-hud');
    const rect = hud.getBoundingClientRect();
    const overlay = document.querySelector('.quick-capture-overlay');
    return {
      role: hud.getAttribute('role'),
      ariaModal: hud.getAttribute('aria-modal'),
      centered: Math.abs((rect.left + rect.width / 2) - window.innerWidth / 2),
      width: rect.width,
      height: rect.height,
      top: rect.top,
      overlay: Boolean(overlay),
      kinds: [...document.querySelectorAll('.quick-capture-kind')].map((el) => el.dataset.kind),
      title: document.querySelector('.quick-capture-title')?.textContent?.trim(),
      focused: document.activeElement === document.querySelector('.quick-capture-textarea'),
    };
  })()`);
  ok(hudInfo.role === "dialog" && hudInfo.ariaModal === "true" && hudInfo.overlay, "Quick Capture renders an accessible modal HUD");
  ok(hudInfo.centered <= 3 && hudInfo.width <= 600 && hudInfo.height <= 460 && hudInfo.top >= 36, "Quick Capture HUD is compact and centered: " + JSON.stringify(hudInfo));
  ok(hudInfo.kinds.join("|") === "note|task|link|idea|snippet" && hudInfo.focused, "Quick Capture kind chips and textarea focus: " + hudInfo.kinds.join("|"));
  ok(hudInfo.title === "Quick Capture", "Quick Capture English title: " + hudInfo.title);

  await setValue(".quick-capture-textarea", "https://example.com/spotlight-doc");
  await sleep(120);
  const urlKind = await app.evaluate(`(() => ({
    active: document.querySelector('.quick-capture-kind.is-active')?.dataset.kind,
    hud: document.querySelector('.quick-capture-hud')?.dataset.kind,
    pressed: document.querySelector('.quick-capture-kind[data-kind="link"]')?.getAttribute('aria-pressed'),
  }))()`);
  ok(urlKind.active === "link" && urlKind.hud === "link" && urlKind.pressed === "true", "URL text auto-defaults capture kind to link: " + JSON.stringify(urlKind));
  await setValue(".quick-capture-title-input", "Design doc link");
  await setValue(".quick-capture-tags-input", "work, #links, work");
  await shot("quick-capture-hud-1440.png");
  await dispatchKey(".quick-capture-textarea", "Enter", { code: "Enter", ctrlKey: true });
  await waitFor(() => app.evaluate(`!document.querySelector('.quick-capture-hud')`), 5000);
  await waitFor(
    () => app.evaluate(`Boolean([...document.querySelectorAll('.toast-text')].find((el) => el.textContent.includes('Captured to Inbox')))`),
    5000,
  );
  const toastInfo = await app.evaluate(`(() => ({
    texts: [...document.querySelectorAll('.toast-text')].map((el) => el.textContent.trim()),
    action: document.querySelector('.toast-action')?.textContent?.trim(),
  }))()`);
  ok(toastInfo.texts.some((text) => text.includes("Captured to Inbox")), "Quick Capture shows Captured to Inbox toast: " + JSON.stringify(toastInfo.texts));
  ok(toastInfo.action === "Open Inbox", "Quick Capture toast exposes Open Inbox action: " + toastInfo.action);
  ok(existsSync(inboxFile) && modeOf(inboxFile) === 0o600 && modeOf(configRoot) === 0o700, "inbox.json persisted with 0600 file / 0700 dir modes");
  const diskLink = await waitDisk(() => {
    const data = readInboxDisk();
    return data.items.length === 1 && data.items[0].kind === "link";
  });
  ok(diskLink, "Quick Capture saved link item to inbox.json");
  const linkItem = readInboxDisk().items[0];
  ok(
    linkItem.text === "https://example.com/spotlight-doc" &&
      linkItem.title === "Design doc link" &&
      linkItem.tags.join(",") === "work,links" &&
      linkItem.source === "quick-capture" &&
      linkItem.workspace === realpathSync(temp.workspace) &&
      linkItem.sessionPath === realpathSync(fixture.file),
    "captured link fields normalized/persisted: " + JSON.stringify(linkItem),
  );
  await click(".toast-action");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.inbox-modal'))`), 5000);
  ok(true, "toast Open Inbox action opens Inbox modal");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await dismissToasts();

  // 3. IPC quick-capture:open broadcast opens HUD; task kind chip + Save button capture a task.
  await openQuickCapture("ipc");
  await setValue(".quick-capture-textarea", "Follow up with design team");
  await click(".quick-capture-kind[data-kind='task']");
  await setValue(".quick-capture-title-input", "Design follow-up");
  await setValue(".quick-capture-tags-input", "design, urgent");
  const taskKind = await app.evaluate(`document.querySelector('.quick-capture-kind.is-active')?.dataset.kind`);
  ok(taskKind === "task", "explicit task kind chip stays selected: " + taskKind);
  await click(".quick-capture-save");
  await waitFor(() => app.evaluate(`!document.querySelector('.quick-capture-hud')`), 5000);
  ok(
    await waitDisk(() => readInboxDisk().items.some((item) => item.kind === "task" && item.title === "Design follow-up" && item.done === false)),
    "task captured via save button and broadcast IPC",
  );
  await dismissToasts();

  // 4. Spotlight opens from Ctrl/Cmd+K with ARIA/focus/sections; Quick Capture action runs from Spotlight.
  await app.evaluate(`document.querySelector('.topbar-spotlight')?.focus()`);
  await openSpotlight();
  const spotInitial = await app.evaluate(`(() => {
    const input = document.querySelector('.spotlight-input');
    const dialog = document.querySelector('.spotlight[role="dialog"]');
    const listbox = document.querySelector('.spotlight-list[role="listbox"]');
    return {
      title: document.querySelector('.spotlight-title.modal-title')?.textContent?.trim(),
      dialogLabel: dialog?.getAttribute('aria-labelledby'),
      inputRole: input?.getAttribute('role'),
      expanded: input?.getAttribute('aria-expanded'),
      controls: input?.getAttribute('aria-controls'),
      autocomplete: input?.getAttribute('aria-autocomplete'),
      activeDesc: input?.getAttribute('aria-activedescendant'),
      listId: listbox?.id,
      listLabel: listbox?.getAttribute('aria-label'),
      options: document.querySelectorAll('.spotlight-item[role="option"]').length,
      selected: document.querySelectorAll('.spotlight-item[role="option"][aria-selected="true"]').length,
      scopes: [...document.querySelectorAll('.spotlight-scope')].map((el) => el.textContent.trim()),
      sections: [...document.querySelectorAll('.spotlight-section-title')].map((el) => el.textContent.trim()),
      hints: [...document.querySelectorAll('.spotlight-footer-hint')].map((el) => el.textContent.trim()),
      kinds: [...document.querySelectorAll('.spotlight-item')].map((el) => el.dataset.kind),
      legacyDeck: Boolean(document.querySelector('.spotlight.deck .deck-input.palette-item, .spotlight.deck .deck-input')),
    };
  })()`);
  ok(spotInitial.title === "Spotlight" && spotInitial.dialogLabel === "spotlight-title", "Ctrl+K opens Spotlight dialog: " + spotInitial.title);
  ok(
    spotInitial.inputRole === "combobox" &&
      spotInitial.expanded === "true" &&
      spotInitial.controls === "spotlight-listbox" &&
      spotInitial.autocomplete === "list" &&
      spotInitial.listId === "spotlight-listbox" &&
      Boolean(spotInitial.listLabel) &&
      Boolean(spotInitial.activeDesc),
    "Spotlight search uses combobox/listbox ARIA wiring: " + JSON.stringify(spotInitial),
  );
  ok(spotInitial.options > 0 && spotInitial.selected === 1 && spotInitial.activeDesc?.startsWith("spotlight-option-"), "one active option and aria-activedescendant set");
  ok(spotInitial.scopes.join("|") === "> actions|@ files|# facts", "scope hints preserved: " + spotInitial.scopes.join("|"));
  ok(
    spotInitial.sections.includes("Actions") && spotInitial.sections.includes("Commands") && spotInitial.sections.includes("Chats") && spotInitial.sections.includes("Inbox"),
    "universal sections rendered: " + JSON.stringify(spotInitial.sections),
  );
  ok(spotInitial.kinds.includes("action") && spotInitial.kinds.includes("chat") && spotInitial.kinds.includes("inbox"), "universal results include actions/chats/inbox");
  ok(spotInitial.hints.length >= 4 && spotInitial.hints.some((h) => h.includes("navigate")) && spotInitial.hints.some((h) => h.includes("close")), "footer hints present: " + JSON.stringify(spotInitial.hints));
  ok(spotInitial.legacyDeck, "legacy .deck/.deck-input hooks preserved");

  await setSpotlightQuery("quick capture");
  const qcRow = await app.evaluate(`(() => ({ title: document.querySelector('.spotlight-item.is-active .spotlight-item-title')?.textContent?.trim(), kind: document.querySelector('.spotlight-item.is-active')?.dataset.kind }))()`);
  ok(qcRow.title === "Quick Capture" && qcRow.kind === "action", "search filters to Quick Capture action: " + JSON.stringify(qcRow));
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.quick-capture-hud'))`), 5000);
  ok(true, "Enter on Quick Capture action opens HUD");
  await click(".quick-capture-kind[data-kind='idea']");
  await setValue(".quick-capture-textarea", "Quick idea about deploy notes");
  await setValue(".quick-capture-tags-input", "ideas, deploy");
  await dispatchKey(".quick-capture-textarea", "Enter", { code: "Enter", ctrlKey: true });
  await waitFor(() => app.evaluate(`!document.querySelector('.quick-capture-hud')`), 5000);
  ok(await waitDisk(() => readInboxDisk().items.some((item) => item.kind === "idea" && item.text === "Quick idea about deploy notes")), "idea captured from Spotlight Quick Capture action");
  await dismissToasts();

  // 5. Spotlight opens via IPC broadcast; search/ranking/highlights/keyboard nav/Tab trap/Enter.
  await app.evaluate(`window.piDesktop.spotlight.open()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight'))`), 5000);
  await waitFor(() => app.evaluate(`document.activeElement === document.querySelector('.spotlight-input')`), 3000);
  await setSpotlightQuery("open git repository");
  await waitFor(() => app.evaluate(`document.querySelector('.spotlight-item.is-active .spotlight-item-title')?.textContent?.trim() === 'Open git repository'`), 4000);
  const gitInfo = await app.evaluate(`(() => {
    const active = document.querySelector('.spotlight-item.is-active');
    return {
      marks: [...active.querySelectorAll('.spotlight-mark')].map((el) => el.textContent),
      shortcut: active.querySelector('.spotlight-shortcut')?.textContent?.trim(),
      count: document.querySelectorAll('.spotlight-item').length,
      fallback: Boolean(document.querySelector('.spotlight-item[data-kind="query"]')),
      activeId: document.querySelector('.spotlight-input')?.getAttribute('aria-activedescendant'),
      firstId: active.id,
    };
  })()`);
  ok(gitInfo.marks.length > 0 && gitInfo.marks.map((m) => m.toLowerCase()).includes("git") && gitInfo.shortcut === "Ctrl+5", "ranked git action highlights match and shows shortcut: " + JSON.stringify(gitInfo));
  ok(gitInfo.count >= 2 && gitInfo.fallback && gitInfo.activeId === gitInfo.firstId, "git query includes Recall fallback and active descendant matches option id");
  await shot("spotlight-1440.png");

  // Tab trap: Tab from input (last focusable) wraps to close button; Shift+Tab from close wraps back to input.
  await dispatchKey(".spotlight-input", "Tab");
  const afterTab = await app.evaluate(`document.activeElement?.className || ''`);
  ok(afterTab.includes("spotlight-close"), "Tab wraps focus to first Spotlight control: " + afterTab);
  await dispatchKey(".spotlight-close", "Tab", { shiftKey: true });
  const afterShiftTab = await app.evaluate(`document.activeElement === document.querySelector('.spotlight-input')`);
  ok(afterShiftTab, "Shift+Tab wraps focus back to Spotlight input");
  await app.evaluate(`document.querySelector('.spotlight-input')?.focus()`);
  // Arrow navigation.
  await app.key("ArrowDown", "ArrowDown", 40);
  const downId = await app.evaluate(`(() => ({ active: document.querySelector('.spotlight-item.is-active')?.id, attr: document.querySelector('.spotlight-input')?.getAttribute('aria-activedescendant'), selected: document.querySelector('.spotlight-item.is-active .spotlight-item-title')?.textContent?.trim() }))()`);
  ok(downId.active !== gitInfo.firstId && downId.attr === downId.active, "ArrowDown moves selection and aria-activedescendant: " + JSON.stringify(downId));
  await app.key("ArrowUp", "ArrowUp", 38);
  const upId = await app.evaluate(`document.querySelector('.spotlight-item.is-active')?.id`);
  ok(upId === gitInfo.firstId, "ArrowUp returns to first result");
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => app.evaluate(`document.querySelector('.modal-title')?.textContent?.trim() === 'Git'`), 5000);
  ok(true, "Enter runs ranked Git action");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(160);

  // Recents persisted and shown first on reopen; Esc closes + focus restores to opener.
  await app.evaluate(`document.querySelector('.topbar-spotlight')?.focus()`);
  await openSpotlight();
  const recents = await app.evaluate(`(() => ({
    sections: [...document.querySelectorAll('.spotlight-section-title')].map((el) => el.textContent.trim()),
    firstLabel: document.querySelector('.spotlight-section .spotlight-item .spotlight-item-title')?.textContent?.trim(),
    stored: JSON.parse(localStorage.getItem('pi-nook-spotlight-recents-v1') || '[]'),
  }))()`);
  ok(recents.sections[0] === "Recent" && recents.firstLabel === "Open git repository", "recents render in Recent section first: " + JSON.stringify(recents));
  ok(Array.isArray(recents.stored) && recents.stored.includes("command:git"), "spotlight recents persisted in localStorage: " + JSON.stringify(recents.stored));
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(180);
  const restored = await app.evaluate(`document.activeElement?.className || ''`);
  ok(String(restored).includes("topbar-spotlight"), "Spotlight Esc restores focus to opener: " + restored);

  // 6. Universal providers: workspace file, session, settings, inbox item + Shift+Enter done toggle.
  await openSpotlight();
  await setSpotlightQuery("spotlight-target");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-item[data-kind="file"]'))`), 6000);
  const fileRow = await app.evaluate(`(() => { const el = document.querySelector('.spotlight-item[data-kind="file"]'); return { title: el?.querySelector('.spotlight-item-title')?.textContent?.trim(), dir: el?.querySelector('.spotlight-item-title')?.getAttribute('dir') }; })()`);
  ok(fileRow.title === "src/spotlight-target.txt" && fileRow.dir === "ltr", "workspace file result found with LTR path: " + JSON.stringify(fileRow));
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.workbench'))`), 5000);
  await waitFor(() => app.evaluate(`(document.querySelector('.workbench-file-text')?.textContent || '').includes('SPOTLIGHT_TARGET_CONTENT')`), 5000);
  const workbenchFile = await app.evaluate(`(() => ({ tab: document.querySelector('.workbench-tab.is-active')?.dataset.tab, path: document.querySelector('.workbench-file-preview-path')?.textContent?.trim() }))()`);
  ok(workbenchFile.tab === "files" && workbenchFile.path === "src/spotlight-target.txt", "file result opens Workbench Files deep link: " + JSON.stringify(workbenchFile));
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  await openSpotlight();
  await setSpotlightQuery("Spotlight session");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-item[data-kind="chat"]'))`), 5000);
  const chatTitle = await app.evaluate(`document.querySelector('.spotlight-item[data-kind="chat"] .spotlight-item-title')?.textContent?.trim()`);
  ok((chatTitle || "").toLowerCase().includes("spotlight session"), "session provider result found: " + chatTitle);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  await openSpotlight();
  await setSpotlightQuery("language");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-item[data-kind="setting"]'))`), 5000);
  const settingTitle = await app.evaluate(`document.querySelector('.spotlight-item[data-kind="setting"] .spotlight-item-title')?.textContent?.trim()`);
  await click(".spotlight-item[data-kind='setting']");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await sleep(250);
  const settingsDeep = await app.evaluate(`(() => ({ title: document.querySelector('.modal-title')?.textContent?.trim(), tab: document.querySelector('.settings-tab[data-category="language"]')?.getAttribute('aria-selected'), pane: Boolean(document.querySelector('#settings-panel-language:not([hidden])')) }))()`);
  ok(settingsDeep.title === "Settings" && settingsDeep.tab === "true" && settingsDeep.pane, "settings result deep-links to Language category (" + settingTitle + "): " + JSON.stringify(settingsDeep));
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  // Inbox item result: subtitle metadata, Enter inserts into composer.
  await openSpotlight();
  await setSpotlightQuery("Quick idea about deploy notes");
  await waitFor(() => app.evaluate(`document.querySelector('.spotlight-item.is-active[data-kind="inbox"]')?.querySelector('.spotlight-item-title')?.textContent?.trim() === 'Quick idea about deploy notes'`), 4000);
  const inboxSpot = await app.evaluate(`(() => { const el = document.querySelector('.spotlight-item[data-kind="inbox"]'); return { title: el?.querySelector('.spotlight-item-title')?.textContent?.trim(), subtitle: el?.querySelector('.spotlight-item-subtitle')?.textContent?.trim() }; })()`);
  ok(inboxSpot.title === "Quick idea about deploy notes" && /idea/.test(inboxSpot.subtitle || ""), "inbox item appears in Spotlight with kind/tags metadata: " + JSON.stringify(inboxSpot));
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => app.evaluate(`!document.querySelector('.spotlight')`), 4000);
  await waitFor(() => app.evaluate(`(document.querySelector('.composer-input')?.value || '').includes('Quick idea about deploy notes')`), 4000);
  ok(true, "inbox Spotlight result inserts into composer");
  await setValue(".composer-input", "");

  // Shift+Enter toggles task done from Spotlight, then reopens it.
  await openSpotlight();
  await setSpotlightQuery("Design follow-up");
  await waitFor(() => app.evaluate(`document.querySelector('.spotlight-item.is-active[data-kind="inbox"]')?.querySelector('.spotlight-item-title')?.textContent?.trim() === 'Design follow-up'`), 4000);
  const taskSpot = await app.evaluate(`document.querySelector('.spotlight-item[data-kind="inbox"] .spotlight-item-pill')?.textContent?.trim()`);
  ok(taskSpot === "Shift+Enter", "task inbox Spotlight row shows Shift+Enter hint: " + taskSpot);
  await dispatchKey(".spotlight-input", "Enter", { code: "Enter", shiftKey: true });
  ok(await waitDisk(() => readInboxDisk().items.find((item) => item.title === "Design follow-up")?.done === true), "Shift+Enter toggles task done from Spotlight");
  await waitFor(() => app.evaluate(`Boolean([...document.querySelectorAll('.toast-text')].find((el) => el.textContent.includes('Task marked done')))`), 3000);
  await dismissToasts();
  await dispatchKey(".spotlight-input", "Enter", { code: "Enter", shiftKey: true });
  ok(await waitDisk(() => readInboxDisk().items.find((item) => item.title === "Design follow-up")?.done === false), "Shift+Enter again reopens task");
  await waitFor(() => app.evaluate(`Boolean([...document.querySelectorAll('.toast-text')].find((el) => el.textContent.includes('Task reopened')))`), 3000);
  await dismissToasts();
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  // 7. No-results state + Recall fallback; Ctrl+Enter prefills Quick Capture; Esc cancels.
  await openSpotlight();
  await setSpotlightQuery("zzz-no-such-item");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-empty'))`), 3000);
  const emptyState = await app.evaluate(`(() => ({
    title: document.querySelector('.spotlight-empty-title')?.textContent?.trim(),
    hint: document.querySelector('.spotlight-empty-hint')?.textContent?.trim(),
    fallback: document.querySelector('.spotlight-item[data-kind="query"] .spotlight-item-title')?.textContent?.trim(),
  }))()`);
  ok((emptyState.title || "").includes("zzz-no-such-item") && Boolean(emptyState.hint) && (emptyState.fallback || "").includes("zzz-no-such-item"), "no-results state + Recall fallback: " + JSON.stringify(emptyState));
  await setSpotlightQuery("draft idea");
  await dispatchKey(".spotlight-input", "Enter", { code: "Enter", ctrlKey: true });
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.quick-capture-hud'))`), 4000);
  const prefilled = await app.evaluate(`document.querySelector('.quick-capture-textarea')?.value || ''`);
  ok(prefilled === "draft idea", "Ctrl+Enter in Spotlight prefills Quick Capture: " + prefilled);
  await dispatchKey(".quick-capture-textarea", "Escape");
  await waitFor(() => app.evaluate(`!document.querySelector('.quick-capture-hud')`), 4000);

  // 8. Inbox UI: sidebar/topbar entry + count badges, ordering, search, filters, stats, actions.
  const badges = await app.evaluate(`(() => ({
    topbar: document.querySelector('.topbar-inbox-count')?.textContent?.trim(),
    sidebar: document.querySelector('.sidebar-bottom-inbox .sidebar-inbox-count')?.textContent?.trim(),
    topbarEntry: Boolean(document.querySelector('.topbar-inbox')),
    sidebarEntry: Boolean(document.querySelector('.sidebar-bottom-inbox')),
  }))()`);
  ok(badges.topbar === "3" && badges.sidebar === "3" && badges.topbarEntry && badges.sidebarEntry, "Topbar and Sidebar Inbox entries show open-count badge: " + JSON.stringify(badges));
  await click(".sidebar-bottom-inbox");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.inbox-modal'))`), 5000);
  await sleep(180);
  const inboxInitial = await app.evaluate(`(() => {
    const modal = document.querySelector('.inbox-modal');
    return {
      title: document.querySelector('.modal-title')?.textContent?.trim(),
      dir: getComputedStyle(modal).direction,
      order: [...document.querySelectorAll('.inbox-item')].map((el) => el.dataset.kind),
      texts: [...document.querySelectorAll('.inbox-item .inbox-item-text')].map((el) => el.textContent.trim()),
      stats: Object.fromEntries([...document.querySelectorAll('.inbox-stat')].map((el) => [el.dataset.stat, el.textContent.trim()])),
      filters: [...document.querySelectorAll('.inbox-filter')].map((el) => el.dataset.kind),
      archivedToggle: document.querySelector('.inbox-archived-toggle')?.getAttribute('aria-checked'),
      listRole: document.querySelector('.inbox-list')?.getAttribute('role'),
      linkDir: (() => { const el = document.querySelector('.inbox-item[data-kind="link"] .inbox-item-text'); return el ? getComputedStyle(el).direction : ''; })(),
    };
  })()`);
  ok(inboxInitial.title === "Inbox" && inboxInitial.dir === "ltr" && inboxInitial.listRole === "list", "Inbox modal opens with title/list semantics: " + inboxInitial.title);
  ok(inboxInitial.order.join(",") === "idea,task,link", "Inbox list is newest-first: " + inboxInitial.order.join(","));
  ok(inboxInitial.stats.open === "3 open" && inboxInitial.stats.done === "0 done" && inboxInitial.stats.archived === "0 archived" && inboxInitial.stats.total === "3 total", "Inbox stats initial: " + JSON.stringify(inboxInitial.stats));
  ok(inboxInitial.filters.join("|") === "all|note|task|link|idea|snippet" && inboxInitial.archivedToggle === "false", "kind filters + archived switch rendered");
  ok(inboxInitial.linkDir === "ltr", "link item text stays LTR: " + inboxInitial.linkDir);
  await shot("inbox-1440.png");

  // Search + clear.
  await setValue(".inbox-search-input", "urgent");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.inbox-item').length === 1`), 3000);
  ok((await app.evaluate(`document.querySelector('.inbox-item')?.dataset.kind`)) === "task", "Inbox search filters to matching task");
  await click(".inbox-search-clear");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.inbox-item').length === 3`), 3000);
  ok(true, "Inbox clear search restores all items");

  // Kind filter chips.
  await click(".inbox-filter[data-kind='idea']");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.inbox-item').length === 1 && document.querySelector('.inbox-item')?.dataset.kind === 'idea'`), 3000);
  await click(".inbox-filter[data-kind='all']");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.inbox-item').length === 3`), 3000);
  ok(true, "Inbox kind filter chips filter and reset");

  // Toggle done on task.
  const oldTask = readInboxDisk().items.find((item) => item.title === "Design follow-up");
  await click(".inbox-item[data-kind='task'] .inbox-toggle-done");
  ok(await waitDisk(() => readInboxDisk().items.find((item) => item.id === oldTask.id)?.done === true), "Inbox task done toggle persists");
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-item[data-kind="task"]')?.dataset.done === 'true'`), 3000);
  const doneStats = await app.evaluate(`(() => ({ done: document.querySelector('.inbox-stat[data-stat="done"]')?.textContent?.trim(), open: document.querySelector('.inbox-stat[data-stat="open"]')?.textContent?.trim(), pill: document.querySelector('.inbox-item[data-kind="task"] .inbox-pill-done')?.textContent?.trim() }))()`);
  ok(doneStats.done === "1 done" && doneStats.open === "2 open" && doneStats.pill === "Done", "Inbox done state updates stats and badge: " + JSON.stringify(doneStats));

  // Inline edit title/text/tags.
  await click(".inbox-item[data-kind='task'] .inbox-item-edit-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.inbox-edit-title'))`), 3000);
  await setValue(".inbox-edit-title", "Design sync");
  await setValue(".inbox-edit-text", "Follow up with design + eng");
  await setValue(".inbox-edit-tags", "design, urgent, team");
  await click(".inbox-edit-save");
  ok(
    await waitDisk(() => {
      const item = readInboxDisk().items.find((entry) => entry.id === oldTask.id);
      return item.title === "Design sync" && item.text === "Follow up with design + eng" && item.tags.join(",") === "design,urgent,team" && item.updatedAt !== oldTask.updatedAt;
    }),
    "Inbox inline edit persists title/text/tags + updatedAt",
  );
  await waitFor(() => app.evaluate(`!document.querySelector('.inbox-edit-title') && (document.querySelector('.inbox-item-title')?.textContent || '').includes('Design sync')`), 3000);
  ok(true, "Inbox edited content renders");

  // Copy action (stubbed clipboard for deterministic capture).
  await app.evaluate(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.__evalClipboard = [text]; } }, configurable: true })`);
  await click(".inbox-item[data-kind='link'] .inbox-item-copy");
  await waitFor(() => app.evaluate(`Boolean(window.__evalClipboard?.[0])`), 3000);
  ok((await app.evaluate(`window.__evalClipboard[0]`)) === "https://example.com/spotlight-doc", "Inbox copy sends item text to clipboard");
  await waitFor(() => app.evaluate(`Boolean([...document.querySelectorAll('.toast-text')].find((el) => el.textContent.includes('Copied to clipboard')))`), 3000);
  await dismissToasts();

  // Archive → hidden → show archived → unarchive → archive again → clear archived.
  await click(".inbox-item[data-kind='idea'] .inbox-item-archive");
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-item[data-kind="idea"]') === null`), 3000);
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-stat[data-stat="archived"]')?.textContent?.trim() === '1 archived'`), 3000);
  ok(true, "Inbox archive hides item and updates archived stat");
  await click(".inbox-archived-toggle");
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-item[data-kind="idea"]')?.dataset.archived === 'true'`), 3000);
  const archivedPill = await app.evaluate(`document.querySelector('.inbox-item[data-kind="idea"] .inbox-pill-archived')?.textContent?.trim()`);
  ok(archivedPill === "Archived", "Show archived reveals archived item + pill: " + archivedPill);
  await click(".inbox-item[data-kind='idea'] .inbox-item-archive");
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-item[data-kind="idea"]')?.dataset.archived === 'false'`), 3000);
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-stat[data-stat="archived"]')?.textContent?.trim() === '0 archived'`), 3000);
  ok(true, "Inbox unarchive clears archived flag");
  await click(".inbox-archived-toggle");
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-archived-toggle')?.getAttribute('aria-checked') === 'false'`), 3000);
  await click(".inbox-item[data-kind='idea'] .inbox-item-archive");
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-stat[data-stat="archived"]')?.textContent?.trim() === '1 archived'`), 3000);
  await click(".inbox-clear-archived");
  ok(await waitDisk(() => !readInboxDisk().items.some((item) => item.kind === "idea")), "Clear archived removes archived items from disk");
  await waitFor(() => app.evaluate(`Boolean([...document.querySelectorAll('.toast-text')].find((el) => el.textContent.includes('Cleared 1 archived items')))`), 3000);
  await waitFor(() => app.evaluate(`document.querySelector('.inbox-stat[data-stat="archived"]')?.textContent?.trim() === '0 archived' && document.querySelectorAll('.inbox-item').length === 2`), 3000);
  ok(true, "Clear archived toast + stats update");
  await dismissToasts();

  // Insert into composer action.
  await click(".inbox-item[data-kind='task'] .inbox-item-insert");
  await waitFor(() => app.evaluate(`!document.querySelector('.inbox-modal')`), 4000);
  await waitFor(() => app.evaluate(`(document.querySelector('.composer-input')?.value || '').includes('Follow up with design + eng')`), 4000);
  ok(true, "Inbox insert action puts item text into composer");
  await setValue(".composer-input", "");

  // More menu entries + Topbar Inbox entry, then start chat from item.
  await click(".topbar-more-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.dropdown-menu'))`), 3000);
  const moreText = await app.evaluate(`document.querySelector('.dropdown-menu')?.textContent || ''`);
  ok(moreText.includes("Spotlight") && moreText.includes("Quick Capture") && moreText.includes("Inbox"), "More menu exposes Spotlight, Quick Capture and Inbox");
  await app.key("Escape", "Escape", 27);
  await sleep(140);
  await app.evaluate(`document.body.click()`);
  await sleep(100);
  // Dismiss any remaining dropdown backdrop.
  await app.evaluate(`document.querySelector('.popover-backdrop')?.click()`);
  await sleep(100);

  await click(".topbar-inbox");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.inbox-modal'))`), 5000);
  ok(true, "Topbar Inbox button opens Inbox modal");
  const sessionBefore = await app.evaluate(`(() => { const active = document.querySelector('.session-item.is-active .session-title, .session-item.is-active .session-label'); return active?.textContent?.trim() || ''; })()`);
  await click(".inbox-item[data-kind='task'] .inbox-item-chat");
  await waitFor(() => app.evaluate(`!document.querySelector('.inbox-modal')`), 5000);
  await waitFor(() => app.evaluate(`(document.querySelector('.composer-input')?.value || '').includes('Follow up with design + eng')`), 6000);
  ok(true, "Inbox start chat creates/populates chat composer (previous active title: " + sessionBefore + ")");
  await setValue(".composer-input", "");

  // 9. 1024×600 fit + screenshot.
  await metrics(1024, 600);
  await sleep(180);
  await openSpotlight();
  await setSpotlightQuery("new chat");
  await sleep(200);
  const compact = await app.evaluate(`(() => {
    const card = document.querySelector('.spotlight').getBoundingClientRect();
    return {
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      bodyOverflow: document.body.scrollWidth - document.body.clientWidth,
      listOverflow: (() => { const list = document.querySelector('.spotlight-list'); return list.scrollWidth - list.clientWidth; })(),
      card: { left: card.left, top: card.top, right: card.right, bottom: card.bottom, w: card.width, h: card.height },
      viewport: { w: innerWidth, h: innerHeight },
    };
  })()`);
  ok(compact.docOverflow <= 0 && compact.bodyOverflow <= 0 && compact.listOverflow <= 1, "Spotlight has zero horizontal overflow at 1024x600: " + JSON.stringify(compact));
  ok(compact.card.left >= 0 && compact.card.top >= 0 && compact.card.right <= 1024 && compact.card.bottom <= 600 && compact.card.w <= 1024 && compact.card.h <= 600, "Spotlight card fits 1024x600: " + JSON.stringify(compact.card));
  await shot("spotlight-1024.png");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await metrics(1440, 920);
  await sleep(220);

  // 10. Forest Terminal recolor via theme variables.
  await openSpotlight();
  await setSpotlightQuery("git");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-item.is-active'))`), 3000);
  const nocturne = await app.evaluate(`(() => {
    const card = document.querySelector('.spotlight');
    const active = document.querySelector('.spotlight-item.is-active');
    return {
      cardBg: getComputedStyle(card).backgroundImage,
      cardColor: getComputedStyle(card).color,
      activeBg: getComputedStyle(active).backgroundImage,
      activeBorder: getComputedStyle(active).borderColor,
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  const forestTheme = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const forest = list.themes.find((theme) => theme.id === 'forest-terminal');
    await window.piDesktop.themes.setActive('forest-terminal');
    return forest ? { bg: forest.tokens.bg.toLowerCase() } : null;
  })()`);
  ok(Boolean(forestTheme), "Forest Terminal theme available for Spotlight recolor check");
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(forestTheme?.bg || "")}`), 4000);
  await sleep(180);
  const forest = await app.evaluate(`(() => {
    const card = document.querySelector('.spotlight');
    const active = document.querySelector('.spotlight-item.is-active');
    return {
      cardBg: getComputedStyle(card).backgroundImage,
      cardColor: getComputedStyle(card).color,
      activeBg: getComputedStyle(active).backgroundImage,
      activeBorder: getComputedStyle(active).borderColor,
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  ok(forest.stage === forestTheme.bg && forest.cardBg !== nocturne.cardBg && (forest.activeBg !== nocturne.activeBg || forest.activeBorder !== nocturne.activeBorder || forest.cardColor !== nocturne.cardColor), "Spotlight cards/active row recolor under Forest Terminal via theme variables");
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(140);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  // 11. RTL sanity: mirroring, Arabic copy, LTR path/URL content, no overflow.
  await app.evaluate(`window.piDesktop.prefs.ui.set({ uiLanguage: "ar" })`);
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'`), 5000);
  await sleep(180);
  await openQuickCapture("shortcut");
  const rtlHud = await app.evaluate(`(() => {
    const hud = document.querySelector('.quick-capture-hud');
    const card = hud.getBoundingClientRect();
    return {
      dir: getComputedStyle(hud).direction,
      title: document.querySelector('.quick-capture-title')?.textContent?.trim(),
      subtitle: document.querySelector('.quick-capture-subtitle')?.textContent?.trim(),
      closeText: document.querySelector('.quick-capture-close')?.getAttribute('aria-label'),
      closeLeft: document.querySelector('.quick-capture-close')?.getBoundingClientRect().left,
      cardMid: card.left + card.width / 2,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  })()`);
  ok(rtlHud.dir === "rtl" && /[\u0600-\u06FF]/.test(rtlHud.title || "") && /[\u0600-\u06FF]/.test(rtlHud.subtitle || "") && /[\u0600-\u06FF]/.test(rtlHud.closeText || ""), "Quick Capture mirrors and localizes in Arabic: " + JSON.stringify(rtlHud));
  ok(rtlHud.closeLeft < rtlHud.cardMid && rtlHud.overflow <= 0, "Quick Capture close control mirrors in RTL with no overflow");
  await setValue(".quick-capture-textarea", "https://example.com/rtl-link");
  await sleep(120);
  const rtlUrl = await app.evaluate(`(() => { const ta = document.querySelector('.quick-capture-textarea'); return { valueDir: ta?.dir, computed: getComputedStyle(ta).direction, kind: document.querySelector('.quick-capture-kind.is-active')?.dataset.kind }; })()`);
  ok(rtlUrl.valueDir === "ltr" && rtlUrl.computed === "ltr" && rtlUrl.kind === "link", "URL input auto-detects LTR inside RTL HUD: " + JSON.stringify(rtlUrl));
  await dispatchKey(".quick-capture-textarea", "Escape");
  await waitFor(() => app.evaluate(`!document.querySelector('.quick-capture-hud')`), 4000);

  await click(".topbar-inbox");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.inbox-modal'))`), 5000);
  await sleep(160);
  const rtlInbox = await app.evaluate(`(() => {
    const modal = document.querySelector('.inbox-modal');
    const link = document.querySelector('.inbox-item[data-kind="link"] .inbox-item-text');
    const card = document.querySelector('.inbox-modal')?.closest('.modal-card')?.getBoundingClientRect();
    return {
      dir: getComputedStyle(modal).direction,
      title: document.querySelector('.modal-title')?.textContent?.trim(),
      searchDir: document.querySelector('.inbox-search-input')?.dir,
      linkDirAttr: link?.dir,
      linkComputed: link ? getComputedStyle(link).direction : '',
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      card: card ? { left: card.left, top: card.top, right: card.right, bottom: card.bottom } : null,
    };
  })()`);
  ok(rtlInbox.dir === "rtl" && /[\u0600-\u06FF]/.test(rtlInbox.title || ""), "Inbox mirrors and localizes in Arabic: " + rtlInbox.title);
  ok(rtlInbox.linkDirAttr === "ltr" && rtlInbox.linkComputed === "ltr", "URL link item text stays LTR in RTL Inbox: " + JSON.stringify(rtlInbox));
  ok(rtlInbox.overflow <= 0 && rtlInbox.card && rtlInbox.card.left >= 0 && rtlInbox.card.right <= 1440, "RTL Inbox fits viewport without overflow: " + JSON.stringify(rtlInbox.card));
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  await openSpotlight();
  await setSpotlightQuery("@spotlight-target");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-item[data-kind="file"]'))`), 6000);
  const rtlSpot = await app.evaluate(`(() => {
    const card = document.querySelector('.spotlight');
    const rect = card.getBoundingClientRect();
    const close = document.querySelector('.spotlight-close')?.getBoundingClientRect();
    const title = document.querySelector('.spotlight-item[data-kind="file"] .spotlight-item-title');
    return {
      dir: getComputedStyle(card).direction,
      titleCopy: document.querySelector('.spotlight-title')?.textContent?.trim(),
      placeholder: document.querySelector('.spotlight-input')?.getAttribute('placeholder'),
      closeLeft: close?.left,
      cardMid: rect.left + rect.width / 2,
      fileDirAttr: title?.getAttribute('dir'),
      fileComputed: title ? getComputedStyle(title).direction : '',
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      listOverflow: (() => { const list = document.querySelector('.spotlight-list'); return list.scrollWidth - list.clientWidth; })(),
    };
  })()`);
  ok(rtlSpot.dir === "rtl" && rtlSpot.titleCopy === "Spotlight" && /[\u0600-\u06FF]/.test(rtlSpot.placeholder || ""), "Spotlight mirrors and localizes Arabic chrome: " + JSON.stringify(rtlSpot));
  ok(rtlSpot.closeLeft < rtlSpot.cardMid && rtlSpot.overflow <= 0 && rtlSpot.listOverflow <= 1, "Spotlight header mirrors in RTL without overflow");
  ok(rtlSpot.fileDirAttr === "ltr" && rtlSpot.fileComputed === "ltr", "file path result stays LTR in RTL Spotlight: " + JSON.stringify(rtlSpot));
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await app.evaluate(`window.piDesktop.prefs.ui.set({ uiLanguage: "en" })`);
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'en' && document.documentElement.dir === 'ltr'`), 5000);
  await sleep(120);

  // 12. No secrets/log leaks + zero console errors.
  const diskText = readFileSync(inboxFile, "utf8");
  ok(!/sk-[A-Za-z0-9]{16,}/.test(diskText), "inbox.json contains no secret-like strings");
  ok(!logs.join("").includes("Captured to Inbox"), "inbox content not written to Electron stderr logs");
  const failures = await app.evaluate(`window.__evalConsoleErrors || []`);
  const errors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(errors.length === 0 && Array.isArray(failures) && failures.length === 0, "no renderer errors during Spotlight/Quick Capture/Inbox flow: " + JSON.stringify(errors.slice(0, 3)));
} catch (error) {
  ok(false, "unexpected error: " + error.stack);
} finally {
  try {
    app?.close();
  } catch {}
  if (app?.child) {
    try {
      process.kill(-app.child.pid, "SIGKILL");
    } catch {}
  }
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close();
  } catch {}
  temp.cleanup();
  finish();
  process.exit(process.exitCode || 0);
}
