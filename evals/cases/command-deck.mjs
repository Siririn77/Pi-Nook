import { mkdirSync, writeFileSync } from "node:fs";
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

const { ok, finish } = createReporter("command-deck");
const temp = makeTempEnv("pi-nook-deck-");
const logs = [];
let mock;
let app;

const openDeck = async () => {
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.deck'))`), 5000);
  await waitFor(() => app.evaluate(`document.activeElement === document.querySelector('.deck-input')`), 3000);
};

const setDeckValue = async (value) => {
  await app.evaluate(`(() => {
    const input = document.querySelector('.deck-input');
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
};

const pressEnter = async () => {
  await app.key("Enter", "Enter", 13, "\r");
};

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_DECK", { delayMs: 15 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);

  mkdirSync(path.join(temp.workspace, "src"), { recursive: true });
  writeFileSync(path.join(temp.workspace, "src", "deck-target.txt"), "DECK_TARGET_CONTENT\nsecond line\n", "utf8");
  writeFileSync(path.join(temp.workspace, "README.md"), "# Deck workspace\n", "utf8");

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
    sessionId: "66666666-6666-4666-8666-666666666666",
    prefix: "2026-02-08T00-00-00-000Z",
    turns: [{ text: "Deck session prompt", replyText: "Deck session reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await sleep(300);

  // Focus restore target: open deck via Ctrl+K from a focused topbar button.
  await app.evaluate(`document.querySelector('.topbar-recall')?.focus()`);
  await openDeck();
  const deckInfo = await app.evaluate(`(() => {
    const deck = document.querySelector('.deck');
    return {
      title: document.querySelector('.modal-title')?.textContent?.trim(),
      input: Boolean(document.querySelector('.deck-input')),
      scopes: [...document.querySelectorAll('.deck-scope-chip')].map((el) => el.textContent.trim()),
      sections: [...document.querySelectorAll('.deck-section-title')].map((el) => el.textContent.trim()),
      kinds: [...document.querySelectorAll('.deck-item')].map((el) => el.dataset.kind),
      chats: [...document.querySelectorAll('.deck-item[data-kind="chat"] .deck-item-label')].map((el) => el.textContent.trim()),
    };
  })()`);
  ok(deckInfo.title === "Spotlight", "Ctrl+K opens Spotlight (legacy deck hooks): " + deckInfo.title);
  ok(deckInfo.input && deckInfo.scopes.join("|") === "> actions|@ files|# facts", "scope chips rendered: " + deckInfo.scopes.join("|"));
  ok(deckInfo.kinds.includes("action") && deckInfo.kinds.includes("chat"), "initial deck lists actions and chats");
  ok(deckInfo.chats.some((t) => t.toLowerCase().includes("deck session")), "initial deck lists chat: " + JSON.stringify(deckInfo.chats));

  // > action prefix runs Git command.
  await setDeckValue(">git repository");
  await waitFor(() => app.evaluate(`Boolean([...document.querySelectorAll('.deck-item[data-kind="action"] .deck-item-label')].find((el) => el.textContent.includes('Open git repository')))`), 4000);
  const actionRows = await app.evaluate(`[...document.querySelectorAll('.deck-item[data-kind="action"] .deck-item-label')].map((el) => el.textContent.trim())`);
  ok(actionRows[0] === "Open git repository", "> prefix ranks Git action first: " + JSON.stringify(actionRows));
  await pressEnter();
  await waitFor(() => app.evaluate(`document.querySelector('.modal-title')?.textContent?.trim() === 'Git'`), 5000);
  ok(true, "Enter on action opens Git modal");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  // @ file prefix opens Workbench Files with deep link.
  await openDeck();
  await setDeckValue("@deck-target");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.deck-item[data-kind="file"]'))`), 6000);
  const fileRow = await app.evaluate(`document.querySelector('.deck-item[data-kind="file"] .deck-item-label')?.textContent?.trim()`);
  ok(fileRow === "src/deck-target.txt", "@ prefix finds workspace file: " + fileRow);
  await pressEnter();
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.workbench'))`), 5000);
  const fileWorkbench = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim(),
    tab: document.querySelector('.workbench-tab.is-active')?.dataset.tab,
    path: document.querySelector('.workbench-file-preview-path')?.textContent?.trim(),
    text: document.querySelector('.workbench-file-text')?.textContent || '',
  }))()`);
  ok(fileWorkbench.title === "Workbench", "file pick opens Workbench");
  ok(fileWorkbench.tab === "files" && fileWorkbench.path === "src/deck-target.txt", "file deep link selects Files tab and path: " + JSON.stringify(fileWorkbench.path));
  ok(fileWorkbench.text.includes("DECK_TARGET_CONTENT"), "file preview loads content");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  // # fact prefix opens Workbench Memory with fact deep link.
  await openDeck();
  await setDeckValue("#zephyr");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.deck-item[data-kind="fact"]'))`), 8000);
  const factRow = await app.evaluate(`document.querySelector('.deck-item[data-kind="fact"] .deck-item-label')?.textContent?.trim()`);
  ok(factRow && factRow.toLowerCase().includes("zephyr"), "# prefix finds memory fact: " + factRow);
  await pressEnter();
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.workbench'))`), 5000);
  await waitFor(() => app.evaluate(`(() => { const input = document.querySelector('.memory-title-input'); return Boolean(input && input.value.toLowerCase().includes('zephyr')); })()`), 8000);
  const factWorkbench = await app.evaluate(`(() => ({
    tab: document.querySelector('.workbench-tab.is-active')?.dataset.tab,
    title: document.querySelector('.memory-title-input')?.value || '',
    body: document.querySelector('.memory-fact-body')?.value || '',
  }))()`);
  ok(factWorkbench.tab === "memory", "fact deep link selects Memory tab");
  ok(factWorkbench.title.toLowerCase().includes("zephyr") && factWorkbench.body.includes("cobalt"), "fact editor loads the selected fact");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  // Free text fallback goes to Recall with the query prefilled.
  await openDeck();
  await setDeckValue("zzzqx");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.deck-item[data-kind="query"]'))`), 5000);
  const queryLabel = await app.evaluate(`document.querySelector('.deck-item[data-kind="query"] .deck-item-label')?.textContent?.trim()`);
  ok(queryLabel?.includes("zzzqx") && queryLabel?.toLowerCase().includes("search all chats"), "query fallback row searches chats: " + queryLabel);
  await pressEnter();
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.recall-modal'))`), 5000);
  const recallValue = await app.evaluate(`document.querySelector('.recall-input')?.value || ''`);
  ok(recallValue === "zzzqx", "query fallback opens Recall with query: " + recallValue);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.recall-modal')`), 4000);

  // Recents survived in localStorage and render first on reopen.
  await openDeck();
  const recents = await app.evaluate(`(() => ({
    sections: [...document.querySelectorAll('.deck-section-title')].map((el) => el.textContent.trim()),
    labels: [...document.querySelectorAll('.deck-item[data-kind="action"]')].slice(0, 4).map((el) => el.querySelector('.deck-item-label')?.textContent?.trim()),
    stored: JSON.parse(localStorage.getItem('pi-nook-command-recents-v1') || '[]'),
  }))()`);
  ok(recents.sections[0] === "Recent", "recents section is first: " + JSON.stringify(recents.sections));
  ok(recents.labels.includes("Open git repository"), "recent git action appears first: " + JSON.stringify(recents.labels));
  ok(Array.isArray(recents.stored) && recents.stored[0] === "git", "recent action persisted: " + JSON.stringify(recents.stored));

  // Esc closes and focus restores.
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(120);
  await sleep(120);
  const focusClass = await app.evaluate(`document.activeElement?.className || ''`);
  ok(String(focusClass).includes("topbar-recall"), "focus restores to opener: " + focusClass);

  // 1024x600 layout sanity + screenshot.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(150);
  await openDeck();
  const overflow = await app.evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  ok(overflow <= 1, "deck fits 1024x600 without horizontal overflow: " + overflow);
  await app.screenshot(artifactPath("command-deck-1024.png"));
  await app.key("Escape", "Escape", 27);

  const failures = await app.evaluate(`window.__evalConsoleErrors || []`);
  const errors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(errors.length === 0 && Array.isArray(failures) && failures.length === 0, "no renderer errors during command deck flow: " + JSON.stringify(errors));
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
