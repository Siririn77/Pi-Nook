import { execFileSync } from "node:child_process";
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

const { ok, finish } = createReporter("workbench-ui");
const temp = makeTempEnv("pi-nook-workbench-");
const logs = [];
let mock;
let app;

const git = (args) =>
  execFileSync("git", args, {
    cwd: temp.workspace,
    stdio: "pipe",
    env: { ...process.env, GIT_AUTHOR_NAME: "Eval", GIT_AUTHOR_EMAIL: "eval@example.com", GIT_COMMITTER_NAME: "Eval", GIT_COMMITTER_EMAIL: "eval@example.com" },
  });

const clickTab = async (tab) => {
  await app.evaluate(`document.querySelector('.workbench-tab[data-tab="${tab}"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.workbench-tab.is-active')?.dataset.tab === ${JSON.stringify(tab)}`), 4000);
};

const openDeck = async () => {
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.deck'))`), 5000);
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

const setInputValue = async (selector, value) => {
  await app.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
};

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_WORKBENCH", { delayMs: 15 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);

  mkdirSync(path.join(temp.workspace, "src"), { recursive: true });
  writeFileSync(path.join(temp.workspace, "src", "deck-target.txt"), "DECK_TARGET_CONTENT\nsecond line\n", "utf8");
  writeFileSync(path.join(temp.workspace, "README.md"), "# Workbench workspace\n", "utf8");
  writeFileSync(path.join(temp.workspace, "notes.txt"), "untracked note\n", "utf8");
  git(["init", "-q"]);
  git(["add", "README.md", "src/deck-target.txt"]);
  git(["commit", "-q", "-m", "initial"]);
  writeFileSync(path.join(temp.workspace, "README.md"), "# Workbench workspace\n\nchanged line\n", "utf8");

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

  const now = Date.now();
  const usage = {
    input: 10,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 15,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "55555555-5555-4555-8555-555555555555",
    prefix: "2026-02-09T00-00-00-000Z",
    turns: [{ text: "Workbench prompt", replyText: "Workbench reply" }],
    extraLines: [
      {
        type: "message",
        id: "e5",
        parentId: "e4",
        timestamp: "2026-02-09T00:00:05.000Z",
        message: {
          role: "assistant",
          model: "mock-model",
          provider: "mock",
          api: "openai-completions",
          stopReason: "toolUse",
          timestamp: now,
          usage,
          content: [
            { type: "text", text: "Reading the target file." },
            { type: "toolCall", id: "call_read_target", name: "read", arguments: { path: "src/deck-target.txt" } },
          ],
        },
      },
      {
        type: "message",
        id: "e6",
        parentId: "e5",
        timestamp: "2026-02-09T00:00:06.000Z",
        message: {
          role: "toolResult",
          toolCallId: "call_read_target",
          toolName: "read",
          content: [{ type: "text", text: "DECK_TARGET_CONTENT\nsecond line" }],
          isError: false,
          timestamp: now + 1000,
        },
      },
    ],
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
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.tool-file-open'))`), 15000);
  await sleep(300);

  // Deep link from a chat tool card: read -> Workbench Files with target selected.
  await app.evaluate(`document.querySelector('.tool-file-open').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.workbench'))`), 6000);
  await waitFor(() => app.evaluate(`(() => { const el = document.querySelector('.workbench-file-text'); return Boolean(el && el.textContent.includes('DECK_TARGET_CONTENT')); })()`), 8000);
  const deep = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim(),
    tab: document.querySelector('.workbench-tab.is-active')?.dataset.tab,
    path: document.querySelector('.workbench-file-preview-path')?.textContent?.trim(),
    tabs: [...document.querySelectorAll('.workbench-tab')].map((el) => el.textContent.trim()),
    panels: document.querySelectorAll('.workbench-panel').length,
    filesPanel: Boolean(document.querySelector('.workbench-files')),
  }))()`);
  ok(deep.title === "Workbench", "chat tool card opens Workbench: " + deep.title);
  ok(deep.tab === "files" && deep.path === "src/deck-target.txt", "deep link selects file: " + JSON.stringify({ tab: deep.tab, path: deep.path }));
  ok(deep.tabs.join(",") === "Overview,Files,Changes,Diagnostics,Memory,History", "all six tabs present: " + deep.tabs.join(","));
  ok(deep.panels === 1 && deep.filesPanel, "only the active Workbench panel is mounted");

  // Overview: cards, memory info, lazy switching.
  await clickTab("overview");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.workbench-card[data-card="changes"]'))`), 4000);
  const overview = await app.evaluate(`(() => ({
    panels: document.querySelectorAll('.workbench-panel').length,
    filesPanel: Boolean(document.querySelector('.workbench-files')),
    cards: [...document.querySelectorAll('.workbench-card')].map((el) => el.dataset.card),
    target: document.querySelector('.workbench-deeplink code')?.textContent?.trim(),
  }))()`);
  ok(overview.panels === 1 && !overview.filesPanel, "overview replaces mounted panel (lazy)");
  ok(overview.cards.join(",") === "session,changes,diagnostics,memory,swarm,integrations", "overview cards rendered: " + overview.cards.join(","));
  ok(overview.target === "src/deck-target.txt", "overview keeps deep-link target: " + overview.target);
  await waitFor(() => app.evaluate(`!document.querySelector('.workbench-card[data-card="memory"] .workbench-card-value')?.textContent?.includes('…')`), 6000);
  const memoryCard = await app.evaluate(`document.querySelector('.workbench-card[data-card="memory"]')?.textContent || ''`);
  ok(memoryCard.includes("facts") && memoryCard.includes("protected docs"), "memory card shows index metadata: " + memoryCard);

  // Files: search filter and preview.
  await clickTab("files");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.workbench-file-row').length >= 2`), 6000);
  const allFiles = await app.evaluate(`[...document.querySelectorAll('.workbench-file-row')].map((el) => el.dataset.file)`);
  ok(allFiles.includes("README.md") && allFiles.includes("src/deck-target.txt"), "files tab lists workspace files: " + JSON.stringify(allFiles));
  await setInputValue(".workbench-file-search", "deck-target");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.workbench-file-row').length === 1`), 4000);
  const filtered = await app.evaluate(`document.querySelector('.workbench-file-row')?.dataset.file`);
  ok(filtered === "src/deck-target.txt", "file search filters rows: " + filtered);
  const preview = await app.evaluate(`document.querySelector('.workbench-file-text')?.textContent || ''`);
  ok(preview.includes("DECK_TARGET_CONTENT"), "selected file stays previewed while filtering");

  // Changes: embedded GitPanel with repo files.
  await clickTab("changes");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.git-file-row').length >= 1`), 8000);
  const changes = await app.evaluate(`(() => ({
    rows: [...document.querySelectorAll('.git-file-row')].map((el) => el.textContent.trim()),
    panel: Boolean(document.querySelector('.workbench-panel[data-tab="changes"] .git-panel')),
  }))()`);
  ok(changes.panel && changes.rows.some((row) => row.includes("README.md")), "changes tab embeds GitPanel with changed files: " + JSON.stringify(changes.rows));

  // Diagnostics: embedded panel.
  await clickTab("diagnostics");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.workbench-panel[data-tab="diagnostics"] .diagnostics-panel'))`), 5000);
  ok(true, "diagnostics tab embeds DiagnosticsPanel");

  // Memory: embedded facts, search and select.
  await clickTab("memory");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.memory-panel.is-embedded'))`), 5000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.memory-fact-item').length >= 1`), 8000);
  await app.evaluate(`document.querySelector('.memory-fact-item')?.click()`);
  await waitFor(() => app.evaluate(`(() => { const input = document.querySelector('.memory-title-input'); return Boolean(input && input.value.length > 0); })()`), 5000);
  const mem = await app.evaluate(`(() => ({
    title: document.querySelector('.memory-title-input')?.value || '',
    editor: Boolean(document.querySelector('.memory-fact-body')),
    tall: (() => { const el = document.querySelector('.memory-panel.is-embedded'); return el ? el.getBoundingClientRect().height : 0; })(),
  }))()`);
  ok(mem.title.toLowerCase().includes("zephyr") && mem.editor && mem.tall > 200, "memory tab edits facts in embedded layout: " + JSON.stringify(mem));

  // History: Flight Recorder timeline slice.
  await clickTab("history");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.workbench-history-row').length >= 1`), 8000);
  const history = await app.evaluate(`(() => ({
    rows: document.querySelectorAll('.workbench-history-row').length,
    kinds: [...document.querySelectorAll('.workbench-history-kind')].map((el) => el.textContent.trim()),
    flightBtn: Boolean(document.querySelector('.workbench-open-flight')),
  }))()`);
  ok(history.rows >= 1 && history.flightBtn, "history tab shows active branch timeline: " + JSON.stringify(history));
  ok(history.kinds.some((kind) => kind === "message" || kind === "messages"), "history rows show event kinds: " + JSON.stringify(history.kinds));

  // Focus trap: Tab keeps focus inside the dialog.
  await app.key("Tab", "Tab", 9);
  await app.key("Tab", "Tab", 9);
  const focusInside = await app.evaluate(`Boolean(document.activeElement?.closest('[role="dialog"]'))`);
  ok(focusInside, "Tab focus stays trapped inside Workbench");

  // 1024x600 overflow + screenshot.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 4, mobile: false });
  await sleep(180);
  const overflow1024 = await app.evaluate(`(() => {
    const card = document.querySelector('.workbench')?.closest('.modal-card');
    const rect = card?.getBoundingClientRect();
    return {
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      right: rect ? Math.round(rect.right - window.innerWidth) : null,
      cardH: rect ? Math.round(rect.height) : null,
    };
  })()`);
  ok(overflow1024.doc <= 1 && overflow1024.right <= 1, "Workbench fits 1024x600: " + JSON.stringify(overflow1024));
  await app.screenshot(artifactPath("workbench-1024.png"));

  // Esc closes Workbench (restores focus after the modal closes).
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.workbench')`), 4000);
  ok(true, "Escape closes Workbench");

  // Command Deck >workbench opens Overview.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await openDeck();
  await setDeckValue(">workbench");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.deck-item[data-kind="action"]'))`), 4000);
  const workbenchRow = await app.evaluate(`[...document.querySelectorAll('.deck-item')].find((el) => el.textContent.includes('Open Workbench'))?.textContent || ''`);
  ok(workbenchRow.includes("Open Workbench"), "deck lists Open Workbench: " + workbenchRow.slice(0, 60));
  await app.evaluate(`[...document.querySelectorAll('.deck-item')].find((el) => el.textContent.includes('Open Workbench'))?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.workbench-tab.is-active')?.dataset.tab === 'overview'`), 5000);
  ok(true, "Command Deck opens Workbench overview");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  const errors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(errors.length === 0, "no renderer errors during Workbench flow: " + JSON.stringify(errors));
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
