import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

const { ok, finish } = createReporter("recall");
const temp = makeTempEnv("pi-nook-recall-");
const logs = [];
let mock;
let app;

// Static accessibility contract: Recall focus trap/layer wiring and TopBar context trigger label.
const recallSrc = readFileSync("src/components/RecallModal.tsx", "utf8");
ok(
  recallSrc.includes("useDialogFocus({") &&
    recallSrc.includes("containerRef: dialogRef") &&
    recallSrc.includes("initialFocusRef: inputRef") &&
    recallSrc.includes("isTopDialogLayer(dialogLayerRef.current)"),
  "Recall wires dialog-focus layer/trap/focus-restore while keeping its Escape handlers",
);
ok(
  recallSrc.includes('role="dialog"') && recallSrc.includes('aria-modal="true"') && recallSrc.includes("tabIndex={-1}"),
  "Recall dialog remains a modal dialog with a focusable container",
);
const topbarSrc = readFileSync("src/components/TopBar.tsx", "utf8");
const contextRingBtnStart = topbarSrc.indexOf('className="context-ring-btn"');
const contextRingBtn = contextRingBtnStart >= 0 ? topbarSrc.slice(contextRingBtnStart, contextRingBtnStart + 320) : "";
ok(
  contextRingBtn.includes("aria-label=") && contextRingBtn.includes('t("topbar.openContext")'),
  "TopBar context ring trigger exposes an i18n aria-label",
);

async function typeRecallQuery(query) {
  await app.evaluate(`(() => {
    const input = document.querySelector('.recall-input');
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(query)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(320);
}

async function chooseHarnessOption(selector, value) {
  await app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  await app.evaluate(`(() => {
    const option = [...document.querySelectorAll('.harness-select-menu [role="option"]')].find((el) => el.dataset.value === ${JSON.stringify(value)});
    option?.click();
  })()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.harness-select-menu')`), 3000);
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_RECALL", { delayMs: 15 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);

  const workspaceB = path.join(temp.tmp, "workspace-b");
  mkdirSync(workspaceB, { recursive: true });
  writeFileSync(path.join(workspaceB, "README.md"), "# Recall workspace B\n");

  const sessionA = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "88888888-8888-4888-8888-888888888888",
    prefix: "2026-02-06T00-00-00-000Z",
    turns: [{ text: "Active alpha prompt", replyText: "Active alpha answer" }],
  });
  const beforeFiller = Array.from({ length: 14 }, (_, i) => ({ text: `Filler turn ${i}`, replyText: `Filler reply ${i}` }));
  const afterFiller = Array.from({ length: 14 }, (_, i) => ({ text: `Trailing turn ${i}`, replyText: `Trailing reply ${i}` }));
  const turnsB = [
    ...beforeFiller,
    { text: "Zephyr quartz beacon question", replyText: "The zephyr quartz beacon sits in /srv/zephyr.conf" },
    ...afterFiller,
  ];
  const leafIdB = `e${2 + turnsB.length * 2}`;
  const sessionB = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: workspaceB,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-07T00-00-00-000Z",
    turns: turnsB,
    extraLines: [
      {
        type: "message",
        id: "abandoned-1",
        parentId: "e2",
        timestamp: "2026-02-07T00:00:02.000Z",
        message: {
          role: "user",
          content: [{ type: "text", text: "Abandoned branch dragonfruit marker" }],
          timestamp: 1767225602000,
        },
      },
      { type: "session_info", id: "info-b", parentId: leafIdB, timestamp: "2026-02-07T00:00:01.000Z", name: "Zephyr hunt" },
      { type: "custom", id: "custom-b", parentId: "info-b", timestamp: "2026-02-07T00:00:03.000Z", customType: "nook-note", data: { note: "dragonfruit custom note" } },
    ],
  });

  const paginationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const paginationFile = path.join(path.dirname(sessionA.file), `2026-02-09T00-00-00-000Z_${paginationId}.jsonl`);
  const paginationLines = [
    { type: "session", version: 3, id: paginationId, timestamp: "2026-02-09T00:00:00.000Z", cwd: temp.workspace },
  ];
  let pgParent = null;
  for (let i = 0; i < 30; i++) {
    const userId = `pg-u-${i}`;
    const assistantId = `pg-a-${i}`;
    const uTs = new Date(Date.UTC(2026, 1, 9, 0, 0, i * 2 + 1)).toISOString();
    const aTs = new Date(Date.UTC(2026, 1, 9, 0, 0, i * 2 + 2)).toISOString();
    paginationLines.push({
      type: "message",
      id: userId,
      parentId: pgParent,
      timestamp: uTs,
      message: { role: "user", content: [{ type: "text", text: `pagetoken question ${i}` }] },
    });
    paginationLines.push({
      type: "message",
      id: assistantId,
      parentId: userId,
      timestamp: aTs,
      message: { role: "assistant", content: [{ type: "text", text: `pagetoken answer ${i}` }] },
    });
    pgParent = assistantId;
  }
  writeFileSync(paginationFile, paginationLines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const exportDir = path.join(temp.tmp, "recall-export");

  // Legacy memory file migrates into a SQLite fact on first memory access.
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
  writePrefs(temp.xdg, { sessionPath: sessionA.file, workspace: temp.workspace });

  app = await launchElectron({
    env: { ...temp.env, PI_NOOK_EVAL_SAVE_DIR: exportDir },
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);

  const indexInfo = await waitFor(
    () =>
      app.evaluate(`(async () => {
        if (!window.piDesktop?.recall) return null;
        const stats = await window.piDesktop.recall.stats();
        return stats && stats.sessions >= 2 && !stats.indexing ? stats : null;
      })()`),
    20000,
  );
  console.log("RECALL_INDEX", JSON.stringify(indexInfo));
  ok(indexInfo.sessions >= 2 && indexInfo.messages >= 4, "worker indexed both fixture sessions before UI opens");
  ok(Boolean(await app.evaluate(`Boolean(document.querySelector('.topbar-recall'))`)), "TopBar has quiet Recall button");

  // The watcher picks up new JSONL files incrementally; reindex rebuilds cleanly.
  const watchedId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const watchedFile = path.join(path.dirname(sessionA.file), `2026-02-08T00-00-00-000Z_${watchedId}.jsonl`);
  writeFileSync(
    watchedFile,
    [
      { type: "session", version: 3, id: watchedId, timestamp: "2026-02-08T00:00:00.000Z", cwd: temp.workspace },
      {
        type: "message",
        id: "w1",
        parentId: null,
        timestamp: "2026-02-08T00:00:01.000Z",
        message: { role: "user", content: [{ type: "text", text: "Watchtower incremental watcher marker" }] },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n") + "\n",
  );
  const watchedStats = await waitFor(
    () =>
      app.evaluate(`(async () => {
        const stats = await window.piDesktop.recall.stats();
        return stats && stats.messages >= ${indexInfo.messages + 1} && !stats.indexing ? stats : null;
      })()`),
    12000,
  );
  ok(watchedStats.messages >= indexInfo.messages + 1, "watcher indexes newly created sessions: " + watchedStats.messages);
  const watchedHits = await app.evaluate(`window.piDesktop.recall.search({ query: "watchtower", limit: 10 })`);
  ok(Array.isArray(watchedHits) && watchedHits.length === 1 && watchedHits[0].sessionTitle.includes("Watchtower"), "newly indexed session is searchable with its own title");
  const reindexResult = await app.evaluate(`window.piDesktop.recall.reindex()`);
  ok(reindexResult?.started === true, "manual reindex starts in the worker");
  const reindexed = await waitFor(
    () =>
      app.evaluate(`(async () => {
        const stats = await window.piDesktop.recall.stats();
        return stats && stats.messages >= ${indexInfo.messages + 1} && !stats.indexing ? stats : null;
      })()`),
    12000,
  );
  ok(reindexed.messages >= indexInfo.messages + 1, "reindex keeps all indexed messages: " + reindexed.messages);

  // Empty state + tabs.
  await app.evaluate(`document.querySelector('.topbar-recall').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.recall-modal'))`), 5000);
  const initial = await app.evaluate(`(() => ({
    title: document.querySelector('.recall-modal .modal-title')?.textContent || '',
    tabs: [...document.querySelectorAll('.recall-tab')].map((el) => el.textContent.trim()),
    empty: Boolean(document.querySelector('.recall-empty')),
    status: document.querySelector('.recall-index-status')?.textContent || '',
    focused: document.activeElement?.classList.contains('recall-input') || false,
  }))()`);
  ok(initial.title === "Recall" && initial.empty && initial.focused, "Recall opens with focused search input and empty hint");
  ok(initial.tabs.length === 3 && initial.tabs[0].startsWith("All") && initial.tabs[1].startsWith("Chats") && initial.tabs[2].startsWith("Facts"), "All/Chats/Facts tabs present");
  ok(initial.status.includes("chat"), "quiet index status shows indexed chats: " + initial.status);

  // Search across branches, highlighted snippet, grouping and keyboard selection.
  await typeRecallQuery("zephyr quartz");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 2`), 8000);
  const searchState = await app.evaluate(`(() => {
    const groups = [...document.querySelectorAll('.recall-group')].map((group) => ({
      title: group.querySelector('.recall-group-title')?.textContent || '',
      meta: group.querySelector('.recall-group-meta')?.textContent || '',
      items: group.querySelectorAll('.recall-result').length,
    }));
    return {
      groups,
      resultCount: document.querySelectorAll('.recall-result').length,
      snippets: [...document.querySelectorAll('.recall-snippet')].map((el) => el.textContent || ''),
      marks: [...document.querySelectorAll('.recall-snippet-mark')].map((el) => el.textContent || ''),
      roles: [...document.querySelectorAll('.recall-role')].map((el) => el.textContent.trim()),
      status: document.querySelector('.recall-index-status')?.textContent || '',
    };
  })()`);
  console.log("RECALL_SEARCH", JSON.stringify({ groups: searchState.groups, roles: searchState.roles, marks: searchState.marks }));
  ok(searchState.groups.some((group) => group.title.includes("Zephyr hunt")), "results group under chat title");
  ok(searchState.groups.some((group) => group.meta.includes("workspace-b")), "group meta shows workspace");
  ok(searchState.resultCount === 2, "both user and assistant messages from the other chat match: " + searchState.resultCount);
  ok(searchState.marks.some((mark) => /zephyr|quartz/i.test(mark)), "snippet highlights query terms: " + JSON.stringify(searchState.marks));
  ok(searchState.roles.some((role) => role === "you") && searchState.roles.some((role) => role === "assistant"), "role badges present");

  await app.key("ArrowDown", "ArrowDown", 40);
  await sleep(120);
  const selectedAfterDown = await app.evaluate(`[...document.querySelectorAll('.recall-result')].findIndex((el) => el.classList.contains('is-selected'))`);
  ok(selectedAfterDown === 1, "ArrowDown moves selection: " + selectedAfterDown);
  await app.key("ArrowUp", "ArrowUp", 38);
  await sleep(120);
  const selectedAfterUp = await app.evaluate(`[...document.querySelectorAll('.recall-result')].findIndex((el) => el.classList.contains('is-selected'))`);
  ok(selectedAfterUp === 0, "ArrowUp moves selection back: " + selectedAfterUp);

  // Abandoned branch messages are searchable too.
  await typeRecallQuery("dragonfruit");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 1`), 8000);
  const abandoned = await app.evaluate(`(() => ({
    text: document.querySelector('.recall-result .recall-snippet')?.textContent || '',
    count: document.querySelectorAll('.recall-result').length,
  }))()`);
  ok(abandoned.count >= 1 && /dragonfruit/i.test(abandoned.text), "messages from abandoned branches are indexed and searchable");

  // Structured filters: workspace/chat scope, role, kind + clear.
  await typeRecallQuery("zephyr quartz");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 2`), 8000);
  await app.evaluate(`document.querySelector('[data-recall-filter="workspace"]').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-empty'))`), 8000);
  const workspaceFiltered = await app.evaluate(`(() => ({ text: document.querySelector('.modal-empty')?.textContent || '', cleared: Boolean(document.querySelector('.recall-filter-clear')) }))()`);
  ok(/No matches/i.test(workspaceFiltered.text) && workspaceFiltered.cleared, "This workspace filter excludes other workspaces: " + JSON.stringify(workspaceFiltered));
  await app.evaluate(`document.querySelector('.recall-filter-clear').click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 2`), 8000);
  await chooseHarnessOption('[data-recall-filter="role"]', 'assistant');
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length === 1 && [...document.querySelectorAll('.recall-result .recall-role')].every((el) => el.textContent.trim() === 'assistant')`), 8000);
  ok(true, "role filter narrows results to assistant");
  await app.evaluate(`document.querySelector('.recall-filter-clear').click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 2`), 8000);
  await app.evaluate(`document.querySelector('[data-recall-filter="chat"]').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-empty'))`), 8000);
  ok(true, "This chat filter excludes results from other chats");
  await app.evaluate(`document.querySelector('.recall-filter-clear').click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 2`), 8000);
  await typeRecallQuery("dragonfruit");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 2`), 8000);
  await chooseHarnessOption('[data-recall-filter="kind"]', 'custom');
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length === 1 && (document.querySelector('.recall-result .recall-flag')?.textContent || '') === 'nook-note'`), 8000);
  ok(true, "kind filter shows the custom entry with a customType badge");
  await app.evaluate(`document.querySelector('.recall-filter-clear').click()`);
  await sleep(250);

  // Cursor pagination: first page 50 of 60, then Load more appends the rest.
  await typeRecallQuery("pagetoken");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length === 50 && Boolean(document.querySelector('.recall-load-more'))`), 10000);
  const pageInfo = await app.evaluate(`(() => ({ text: document.querySelector('.recall-load-more')?.textContent || '', count: document.querySelectorAll('.recall-result').length }))()`);
  ok(pageInfo.count === 50 && /of 60/.test(pageInfo.text), "first page shows 50 of 60 results: " + JSON.stringify(pageInfo));
  await app.evaluate(`document.querySelector('.recall-load-more').click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length === 60 && !document.querySelector('.recall-load-more')`), 8000);
  ok(true, "Load more appends remaining results");

  // Export trail (Markdown) through save dialog hook; redaction marker present.
  await typeRecallQuery("zephyr quartz");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 2`), 8000);
  await app.evaluate(`document.querySelector('.recall-export-btn').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.recall-export-menu'))`), 4000);
  const exportItems = await app.evaluate(`[...document.querySelectorAll('.recall-export-menu .recall-export-item')].map((el) => el.textContent.trim())`);
  ok(exportItems.length === 2 && exportItems.some((item) => /Markdown/.test(item)) && exportItems.some((item) => /JSON/.test(item)), "export menu offers Markdown and JSON");
  await app.evaluate(`[...document.querySelectorAll('.recall-export-menu .recall-export-item')].find((el) => /Markdown/.test(el.textContent)).click()`);
  await waitFor(() => app.evaluate(`/Exported/i.test(document.querySelector('.recall-export-status')?.textContent || '')`), 8000);
  const exportedFile = await waitFor(() => {
    try {
      const files = readdirSync(exportDir).filter((name) => name.endsWith(".md"));
      return files.length ? path.join(exportDir, files[0]) : null;
    } catch {
      return null;
    }
  }, 6000, 100);
  const exportedText = readFileSync(exportedFile, "utf8");
  ok(exportedText.startsWith("# Recall trail") && /zephyr/i.test(exportedText) && /Redacted/i.test(exportedText), "Markdown export written with redaction note");

  // Click a result: switches session and highlights the message.
  await typeRecallQuery("zephyr quartz");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 2`), 8000);
  await app.evaluate(`document.querySelector('.recall-result').click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.recall-modal')`), 4000);
  const jumped = await waitFor(
    () =>
      app.evaluate(`(() => {
        const thread = document.querySelector('.thread')?.textContent || '';
        const highlight = document.querySelector('.message-row.is-recall-highlight');
        if (!thread.includes('Zephyr quartz beacon question') || !highlight) return null;
        return {
          threadHasUser: thread.includes('Zephyr quartz beacon question'),
          threadHasReply: thread.includes('The zephyr quartz beacon sits'),
          highlightText: highlight.textContent || '',
          title: document.querySelector('.titlebar-session-title')?.textContent?.trim() || '',
          scrollTop: document.querySelector('.chat-scroll')?.scrollTop || 0,
        };
      })()`),
    15000,
    );
  console.log("RECALL_JUMP", JSON.stringify(jumped));
  ok(jumped.threadHasUser && jumped.threadHasReply, "clicking a recall result opens the target chat");
  ok(/zephyr|quartz/i.test(jumped.highlightText), "target message is highlighted: " + jumped.highlightText.slice(0, 60));
  ok(jumped.title.includes("Zephyr hunt") || jumped.title.includes("Zephyr quartz"), "active chat title updated: " + jumped.title);
  ok(jumped.scrollTop > 0, "target message was scrolled into view: scrollTop=" + jumped.scrollTop);
  await app.screenshot(artifactPath("recall.png"));

  // Hotkey opens Recall; Facts tab queries memory FTS.
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.recall-modal'))`), 5000);
  ok(true, "Ctrl/Cmd+Shift+F opens Recall");
  await typeRecallQuery("zephyr");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 1`), 8000);
  await app.evaluate(`[...document.querySelectorAll('.recall-tab')].find((el) => el.textContent.startsWith('Facts')).click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-fact').length >= 1`), 8000);
  const factState = await app.evaluate(`(() => ({
    count: document.querySelectorAll('.recall-fact').length,
    text: document.querySelector('.recall-fact')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
    mark: document.querySelector('.recall-fact .recall-snippet-mark')?.textContent || '',
    tags: [...document.querySelectorAll('.recall-fact-tag')].map((el) => el.textContent || ''),
  }))()`);
  console.log("RECALL_FACTS", JSON.stringify(factState));
  ok(factState.count >= 1 && /zephyr/i.test(factState.text), "Facts tab finds indexed memory facts");
  ok(/zephyr/i.test(factState.mark), "fact snippet highlights match");
  await app.evaluate(`document.querySelector('.recall-fact').click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Memory'`), 5000);
  ok(true, "clicking a fact opens the Memory modal");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 4000);

  // Sidebar Enter hands its query to Recall.
  await app.evaluate(`(() => {
    const input = document.querySelector('.sidebar-search input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'quartz');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  })()`);
  await sleep(120);
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.recall-modal'))`), 5000);
  const sidebarQuery = await app.evaluate(`document.querySelector('.recall-input')?.value || ''`);
  ok(sidebarQuery === "quartz", "Sidebar Enter opens Recall with the typed query: " + sidebarQuery);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 1`), 8000);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.recall-modal')`), 4000);
  ok(true, "Escape closes Recall");

  // Persisted query/filters restore on reopen; workspace scope narrows results and can be cleared.
  await app.evaluate(`document.querySelector('.topbar-recall').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.recall-modal'))`), 5000);
  const restoredRecall = await waitFor(
    () =>
      app.evaluate(`(() => {
        const input = document.querySelector('.recall-input');
        const active = document.querySelector('.recall-scope-chip.is-active');
        if (!input) return null;
        return { query: input.value || '', scope: active?.textContent?.trim() || '' };
      })()`),
    5000,
  );
  ok(restoredRecall.query === "quartz" && restoredRecall.scope === "This workspace", "Recall restores persisted query and workspace scope: " + JSON.stringify(restoredRecall));
  await typeRecallQuery("Active alpha prompt");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-empty'))`), 6000);
  const scopedEmpty = await app.evaluate(`document.querySelector('.modal-empty')?.textContent || ''`);
  ok(scopedEmpty.includes("No matches"), "workspace scope excludes other workspaces: " + scopedEmpty.trim());
  await app.evaluate(`[...document.querySelectorAll('.recall-scope-chip')].find((el) => el.textContent.includes('This workspace'))?.click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.recall-result').length >= 1`), 8000);
  ok(true, "clearing workspace scope finds results in other workspaces");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.recall-modal')`), 4000);

  // Empty search state.
  await app.evaluate(`document.querySelector('.topbar-recall').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.recall-modal'))`), 5000);
  await typeRecallQuery("no-such-term-xyz");
  const emptyResult = await waitFor(() => app.evaluate(`document.querySelector('.modal-empty')?.textContent || ''`), 5000);
  ok(emptyResult.includes("No matches"), "no-results state is explicit: " + emptyResult);
  await app.key("Escape", "Escape", 27);

  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "console errors 0: " + JSON.stringify(errors.slice(0, 3)));
  console.log("RECALL_INFO", JSON.stringify({ indexInfo, sessionB: path.basename(sessionB.file), searchGroups: searchState.groups.length }));
} catch (error) {
  ok(false, "unexpected error: " + (error?.stack || error));
  if (logs.length) console.log("APP_LOGS_TAIL", logs.join("").slice(-1800));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    await mock?.close();
  } catch {}
  temp.cleanup();
}
if (finish("RECALL_UI_OK")) process.exit(0);
process.exit(1);
