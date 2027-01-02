delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || process.env.PI_NOOK_EVAL_CDP_PORT || 9431);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-chat-history-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# Chat history fixture\n");

const mock = http.createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] }));
    return;
  }
  req.resume();
  req.on("end", () => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "fixture is read-only" } }));
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;
writeFileSync(
  path.join(agentDir, "models.json"),
  JSON.stringify(
    {
      providers: {
        mock: {
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          apiKey: "mock-key",
          api: "openai-completions",
          authHeader: true,
          models: [
            {
              id: "mock-model",
              name: "Mock Model",
              input: ["text"],
              contextWindow: 1048576,
              maxTokens: 32768,
              reasoning: false,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    },
    null,
    2,
  ),
);
writeFileSync(
  path.join(agentDir, "settings.json"),
  JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [] }, null, 2),
);
writeFileSync(path.join(agentDir, "auth.json"), "{}");

const sessionId = "66666666-6666-4666-8666-666666666666";
const workspaceSlug = `--${workspace.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
const sessionDir = path.join(agentDir, "sessions", workspaceSlug);
mkdirSync(sessionDir, { recursive: true });
const sessionPath = path.join(sessionDir, `2026-02-04T00-00-00-000Z_${sessionId}.jsonl`);
const baseNow = 1770153600000;
const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const lines = [
  { type: "session", version: 3, id: sessionId, timestamp: "2026-02-04T00:00:00.000Z", cwd: workspace },
  { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-04T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
  { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-04T00:00:00.002Z", thinkingLevel: "off" },
];
let parentId = "e2";
let entryNo = 3;
function addMessage(message, isoOffsetMs) {
  const id = `e${entryNo++}`;
  const timestamp = new Date(baseNow + isoOffsetMs).toISOString();
  lines.push({ type: "message", id, parentId, timestamp, message });
  parentId = id;
  return id;
}
let lastUserText = "";
let retainedStartEntryId = "";
for (let i = 1; i <= 40; i += 1) {
  const userText =
    i === 1
      ? "FIRST_USER_MESSAGE: review the composer focus border and add a chat history modal"
      : i === 7
        ? "User message #7 UNIQUE_FILTER_TOKEN"
        : i === 40
          ? "LAST_USER_MESSAGE: ask to jump back to the first prompt"
          : `User message #${i} — ${i % 2 ? "checking layout details" : "reviewing tests and docs"}`;
  lastUserText = userText;
  const userTimestamp = baseNow + i * 10000;
  const userId = addMessage(
    {
      role: "user",
      content: [{ type: "text", text: userText }],
      timestamp: userTimestamp,
    },
    i * 10000,
  );
  if (i === 9) retainedStartEntryId = userId;
  const assistantBlocks = [];
  if (i === 1) {
    assistantBlocks.push({ type: "thinking", thinking: "Planning the first answer" });
    assistantBlocks.push({ type: "text", text: "FIRST_ASSISTANT_REPLY with **markdown** and a tool call." });
    assistantBlocks.push({ type: "toolCall", id: "call_hist_1", name: "read", arguments: { path: "README.md" } });
  } else if (i === 12) {
    assistantBlocks.push({ type: "text", text: "ASSISTANT_MIDDLE_12: middle reply for scrolling checks." });
  } else {
    assistantBlocks.push({ type: "text", text: `Assistant reply number ${i}` });
  }
  addMessage(
    {
      role: "assistant",
      model: "mock-model",
      provider: "mock",
      api: "openai-completions",
      stopReason: "stop",
      timestamp: userTimestamp + 4000,
      usage,
      content: assistantBlocks,
    },
    i * 10000 + 4000,
  );
  if (i === 1) {
    addMessage(
      {
        role: "toolResult",
        toolCallId: "call_hist_1",
        toolName: "read",
        content: [{ type: "text", text: "readme output" }],
        details: {},
        isError: false,
        timestamp: userTimestamp + 5000,
      },
      i * 10000 + 5000,
    );
  }
  if (i === 20) {
    addMessage(
      {
        role: "bashExecution",
        command: "echo HISTORY_BASH",
        output: "HISTORY_BASH",
        exitCode: 0,
        timestamp: userTimestamp + 6000,
      },
      i * 10000 + 6000,
    );
  }
}
// Real persisted compaction entry: messages #1–#8 are summarized (so Pi's live
// get_messages context only contains the retained #9–#40 tail), while the JSONL
// active branch keeps every user message for the disk-backed Chat History modal.
const compactionEntryId = `e${entryNo++}`;
lines.push({
  type: "compaction",
  id: compactionEntryId,
  parentId,
  timestamp: new Date(baseNow + 40 * 10000 + 8000).toISOString(),
  summary: "COMPACTION_SUMMARY_FIXTURE: earlier context was compacted",
  firstKeptEntryId: retainedStartEntryId,
  tokensBefore: 50000,
});
parentId = compactionEntryId;
writeFileSync(sessionPath, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
writeFileSync(
  path.join(xdg, "pi-nook", "prefs.json"),
  JSON.stringify(
    {
      windowBounds: { x: 20, y: 20, width: 1440, height: 920, maximized: false },
      lastSessionPath: sessionPath,
      lastWorkspace: workspace,
      recentWorkspaces: [workspace],
    },
    null,
    2,
  ),
);

const env = { ...process.env };
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "PI_CODING_AGENT",
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
  "PI_MODEL",
  "PI_PROVIDER",
  "PI_REASONING_LEVEL",
  "PI_SESSION_FILE",
  "PI_SESSION_ID",
  "PI_NOOK_AGENT_DIR",
  "PI_NOOK_SESSION_DIR",
  "PI_NOOK_EXTERNAL_PI",
  "PI_DESKTOP_PI_BINARY",
  "NODE_OPTIONS",
]) {
  delete env[key];
}
env.XDG_CONFIG_HOME = xdg;
env.PI_NOOK_LEGACY_AGENT_DIR = path.join(tmp, "no-legacy");
env.PI_NOOK_SMOKE_CLEAN = "1";

const logs = [];
const child = spawn(
  path.join(root, "node_modules", ".bin", "electron"),
  [
    ".",
    "--no-sandbox",
    `--remote-debugging-port=${cdpPort}`,
    "--disable-features=WaylandWindowDecorations",
    `--user-data-dir=${profile}`,
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
  ],
  { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"], env },
);
child.stdout.on("data", (d) => logs.push(d.toString()));
child.stderr.on("data", (d) => logs.push(d.toString()));

let ws;
let send;
let evaluate;
const consoleEvents = [];
async function connect() {
  let target;
  for (let i = 0; i < 120; i += 1) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      target = targets.find((t) => t.type === "page");
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) throw new Error("no CDP target: " + logs.join("").slice(-1000));
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    } else if (msg.method === "Runtime.consoleAPICalled") {
      consoleEvents.push({ type: msg.params.type, text: msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ") });
    } else if (msg.method === "Runtime.exceptionThrown") {
      consoleEvents.push({
        type: "exception",
        text: msg.params.exceptionDetails?.text + " " + (msg.params.exceptionDetails?.exception?.description || ""),
      });
    } else if (msg.method === "Log.entryAdded") {
      consoleEvents.push({ type: "log-" + msg.params.entry.level, text: msg.params.entry.text });
    }
  });
  send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  evaluate = async (expression, timeout = 15000) => {
    const res = await Promise.race([
      send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("eval timeout")), timeout)),
    ]);
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || res.exceptionDetails.exception?.description || "eval error");
    return res.result?.value;
  };
}
const metrics = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
async function shot(file) {
  const res = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(file, Buffer.from(res.data, "base64"));
}
async function key(keyName, code, keyCode) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: keyName, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
}
async function waitFor(fn, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return value;
    await sleep(120);
  }
  throw new Error("waitFor timeout");
}
let fail = 0;
const ok = (cond, msg) => {
  if (!cond) {
    fail += 1;
    console.log("FAIL", msg);
  } else {
    console.log("OK", msg);
  }
};

try {
  await connect();
  await metrics(1440, 920);
  await send("Page.bringToFront");
  await waitFor(
    () =>
      evaluate(`(() => {
        const status = document.querySelector('.titlebar-status')?.textContent || '';
        const rows = document.querySelectorAll('.message-row');
        return status.includes('Ready') && rows.length > 0 && Boolean(document.querySelector('.topbar-chat-history'));
      })()`),
    30000,
  );
  await sleep(900);

  const initialMain = await evaluate(`(() => ({
    loadEarlier: document.querySelector('.load-earlier')?.textContent || '',
    hasFirstUser: [...document.querySelectorAll('.message-row .user-text')].some((el) => (el.textContent || '').includes('FIRST_USER_MESSAGE')),
    topbarButton: Boolean(document.querySelector('.topbar-chat-history')),
    topbarAria: document.querySelector('.topbar-chat-history')?.getAttribute('aria-label') || '',
    docOverflow: document.documentElement.scrollWidth - window.innerWidth,
  }))()`);
  ok(initialMain.topbarButton && initialMain.topbarAria === "Open chat history", "topbar has Chat history button");
  ok(initialMain.loadEarlier.includes("6 hidden"), "initial chat paginates the first six messages: " + initialMain.loadEarlier);
  ok(!initialMain.hasFirstUser, "first user message starts hidden beyond the initial render window");
  ok(initialMain.docOverflow <= 1, "no horizontal overflow before opening history");

  await evaluate(`document.querySelector('.topbar-chat-history').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chat-history-modal'))`), 5000);
  // Wait for the disk-backed full history to replace the compacted live context (32 -> 40 user items).
  await waitFor(() => evaluate(`document.querySelectorAll('.chat-history-user-item').length === 40`), 10000);
  await sleep(450);

  const modalInfo = await evaluate(`(() => {
    const modal = document.querySelector('.chat-history-modal');
    const items = [...modal.querySelectorAll('.chat-history-user-item')];
    const entries = [...modal.querySelectorAll('.chat-history-entry')];
    const transcript = modal.querySelector('.chat-history-transcript');
    const search = modal.querySelector('.chat-history-search-input');
    const first = items[0];
    const last = items[items.length - 1];
    const rect = modal.getBoundingClientRect();
    return {
      title: modal.querySelector('.modal-title')?.textContent || '',
      subtitle: modal.querySelector('.modal-subtitle')?.textContent || '',
      userCount: items.length,
      firstKey: first?.dataset.historyUserKey || '',
      lastKey: last?.dataset.historyUserKey || '',
      firstPreview: first?.querySelector('.chat-history-user-preview')?.textContent || '',
      lastPreview: last?.querySelector('.chat-history-user-preview')?.textContent || '',
      selectedKey: items.find((i) => i.getAttribute('aria-selected') === 'true')?.dataset.historyUserKey || '',
      entryCount: entries.length,
      roles: [...new Set(entries.map((e) => e.dataset.historyRole))].sort(),
      hasThinking: Boolean(modal.querySelector('.chat-history-thinking')),
      toolText: modal.querySelector('.chat-history-tool')?.textContent || '',
      hasCompaction: Boolean(modal.querySelector('.chat-history-entry[data-history-role="compactionSummary"]')),
      hasBash: Boolean(modal.querySelector('.chat-history-entry[data-history-role="bashExecution"]')),
      scrollTop: transcript.scrollTop,
      scrollHeight: transcript.scrollHeight,
      clientHeight: transcript.clientHeight,
      searchFocused: document.activeElement === search,
      jumpDisabled: Boolean(modal.querySelector('.chat-history-jump')?.disabled),
      jumpText: modal.querySelector('.chat-history-jump')?.textContent || '',
      sidebarTitle: modal.querySelector('.chat-history-sidebar-title')?.textContent || '',
      sidebarCount: modal.querySelector('.chat-history-sidebar-count')?.textContent || '',
      rect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      layoutCols: getComputedStyle(modal.querySelector('.chat-history-layout')).gridTemplateColumns,
    };
  })()`);
  console.log("MODAL", JSON.stringify({ ...modalInfo, toolText: modalInfo.toolText.slice(0, 80) }));
  ok(modalInfo.title === "Chat history", "modal title is Chat history");
  ok(modalInfo.subtitle.includes("82 messages") && modalInfo.subtitle.includes("40 from you"), "subtitle shows full history + user message counts (40 user messages incl. pre-compaction)");
  ok(modalInfo.userCount === 40 && modalInfo.sidebarTitle === "Your messages" && modalInfo.sidebarCount === "40", "sidebar lists all 40 user messages including pre-compaction");
  ok(modalInfo.firstPreview.includes("FIRST_USER_MESSAGE") && modalInfo.lastPreview.includes("LAST_USER_MESSAGE"), "user list previews first (pre-compaction) and last messages");
  ok(modalInfo.selectedKey === modalInfo.lastKey, "latest user message is selected by default");
  ok(modalInfo.entryCount === 82, "full transcript renders all 82 visible messages");
  ok(modalInfo.roles.includes("user") && modalInfo.roles.includes("assistant") && modalInfo.roles.includes("compactionSummary") && modalInfo.roles.includes("bashExecution"), "transcript includes user, assistant, compaction and bash entries");
  ok(modalInfo.hasThinking && modalInfo.toolText.includes("read README.md"), "assistant thinking and compact tool call render in transcript");
  ok(modalInfo.hasCompaction && modalInfo.hasBash, "compaction and bash notices render in transcript");
  ok(modalInfo.scrollTop + modalInfo.clientHeight >= modalInfo.scrollHeight - 30, "transcript opens at the latest message");
  ok(modalInfo.searchFocused, "filter input receives initial focus");
  ok(!modalInfo.jumpDisabled && modalInfo.jumpText.includes("Jump in chat"), "Jump in chat is enabled for selected message");
  ok(modalInfo.rect.top >= 0 && modalInfo.rect.left >= 0 && modalInfo.rect.width <= 1440 && modalInfo.rect.height <= 920, "modal fits the 1440x920 viewport");
  ok(modalInfo.docOverflow <= 1, "no horizontal overflow with history modal open");
  await shot("/tmp/pinook-chat-history.png");

  const firstKey = modalInfo.firstKey;
  const lastKey = modalInfo.lastKey;
  const scrollBefore = modalInfo.scrollTop;

  // Clicking the first user message scrolls the transcript to it and highlights both sides.
  await evaluate(`document.querySelectorAll('.chat-history-user-item')[0].click()`);
  await waitFor(() => evaluate(`(() => { const t = document.querySelector('.chat-history-transcript'); return Boolean(t) && t.scrollTop <= 20; })()`), 4000);
  await sleep(120);
  const jumped = await evaluate(`(() => {
    const modal = document.querySelector('.chat-history-modal');
    const items = [...modal.querySelectorAll('.chat-history-user-item')];
    const transcript = modal.querySelector('.chat-history-transcript');
    const entry = modal.querySelector('.chat-history-entry[data-history-key="${firstKey}"]');
    const tr = transcript.getBoundingClientRect();
    const er = entry.getBoundingClientRect();
    return {
      selectedFirst: items[0].getAttribute('aria-selected') === 'true',
      entrySelected: entry.classList.contains('is-selected'),
      entryFlash: entry.classList.contains('is-flash'),
      entryText: entry.textContent || '',
      scrollTop: transcript.scrollTop,
      visibleNearTop: er.top >= tr.top - 4 && er.top <= tr.top + 90,
      visibleInViewport: er.bottom > tr.top && er.top < tr.bottom,
    };
  })()`);
  console.log("JUMP_TRANSCRIPT", JSON.stringify({ ...jumped, entryText: jumped.entryText.slice(0, 90) }));
  ok(jumped.selectedFirst && jumped.entrySelected && jumped.entryFlash, "clicking a user message selects and flashes its transcript entry");
  ok(jumped.entryText.includes("FIRST_USER_MESSAGE"), "flashed transcript entry is the chosen message");
  ok(jumped.scrollTop < scrollBefore - 50 && jumped.visibleNearTop && jumped.visibleInViewport, "transcript scrolls to the chosen message near the top");
  await shot("/tmp/pinook-chat-history-jumped.png");

  // Keyboard navigation moves selection from #1 to #2.
  await evaluate(`document.querySelectorAll('.chat-history-user-item')[0].focus()`);
  await key("ArrowDown", "ArrowDown", 40);
  await sleep(550);
  const keyboardNav = await evaluate(`(() => {
    const items = [...document.querySelectorAll('.chat-history-user-item')];
    const selected = items.findIndex((i) => i.getAttribute('aria-selected') === 'true');
    return { index: selected, focusedIndex: items.indexOf(document.activeElement), flashText: document.querySelector('.chat-history-entry.is-flash')?.textContent || '' };
  })()`);
  ok(keyboardNav.index === 1 && keyboardNav.focusedIndex === 1 && keyboardNav.flashText.includes("User message #2"), "ArrowDown selects, scrolls and focuses the next user message");

  // Filter narrows the list and clear restores it.
  await evaluate(`(() => {
    const input = document.querySelector('.chat-history-search-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'UNIQUE_FILTER_TOKEN');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(250);
  const filtered = await evaluate(`(() => ({
    count: document.querySelectorAll('.chat-history-user-item').length,
    preview: document.querySelector('.chat-history-user-preview')?.textContent || '',
    counter: document.querySelector('.chat-history-sidebar-count')?.textContent || '',
    clear: Boolean(document.querySelector('.chat-history-search-clear')),
  }))()`);
  ok(filtered.count === 1 && filtered.preview.includes("UNIQUE_FILTER_TOKEN") && filtered.counter === "1 / 40" && filtered.clear, "filter shows only matching pre-compaction user message and counter");
  await evaluate(`document.querySelector('.chat-history-search-clear').click()`);
  await sleep(200);
  ok((await evaluate(`document.querySelectorAll('.chat-history-user-item').length`)) === 40, "clearing filter restores all 40 user messages");

  // Jump in chat closes the modal and scrolls the main transcript to the exact hidden
  // retained message (#9, first live-context user message; hidden by initial pagination).
  const jumpTarget = await evaluate(`(() => {
    const items = [...document.querySelectorAll('.chat-history-user-item')];
    const item = items.find((el) => (el.querySelector('.chat-history-user-preview')?.textContent || '').includes('User message #9 —'));
    if (!item) return null;
    item.click();
    return { key: item.dataset.historyUserKey || '', preview: item.querySelector('.chat-history-user-preview')?.textContent || '' };
  })()`);
  ok(Boolean(jumpTarget && jumpTarget.key) && jumpTarget.preview.includes("User message #9"), "history lists retained live message #9 for jump");
  await sleep(250);
  await evaluate(`document.querySelector('.chat-history-jump').click()`);
  await waitFor(() => evaluate(`!document.querySelector('.chat-history-modal')`), 4000);
  const jumpKey = jumpTarget?.key || "";
  await waitFor(
    () =>
      evaluate(`(() => {
        const row = document.querySelector('.message-row[data-message-key="${jumpKey}"]');
        const chat = document.querySelector('.chat-scroll');
        if (!row || !chat) return false;
        const rr = row.getBoundingClientRect();
        const cr = chat.getBoundingClientRect();
        return rr.bottom > cr.top && rr.top < cr.bottom;
      })()`),
    5000,
  );
  await sleep(150);
  const mainJump = await evaluate(`(() => {
    const row = document.querySelector('.message-row[data-message-key="${jumpKey}"]');
    const chat = document.querySelector('.chat-scroll');
    const chatRect = chat.getBoundingClientRect();
    const rowRect = row?.getBoundingClientRect();
    return {
      modalGone: !document.querySelector('.chat-history-modal'),
      rowPresent: Boolean(row),
      highlighted: Boolean(row?.classList.contains('is-recall-highlight')),
      rowText: row?.textContent || '',
      loadEarlier: document.querySelector('.load-earlier')?.textContent || '',
      visibleInChat: Boolean(rowRect && rowRect.bottom > chatRect.top && rowRect.top < chatRect.bottom),
      activeClass: document.activeElement?.className || '',
    };
  })()`);
  console.log("JUMP_MAIN", JSON.stringify({ ...mainJump, rowText: mainJump.rowText.slice(0, 80) }));
  ok(mainJump.modalGone && mainJump.rowPresent && mainJump.highlighted && mainJump.rowText.includes("User message #9"), "Jump in chat closes modal and highlights the exact retained message using its reconciled live key");
  ok(mainJump.rowPresent, "Jump in chat expands pagination so the hidden message row is rendered");
  ok(!mainJump.loadEarlier || !mainJump.loadEarlier.includes("6 hidden"), "Jump in chat expands beyond the initial 6-hidden-message window");
  ok(mainJump.visibleInChat, "jumped message is scrolled into the chat viewport");

  // Escape closes the modal and restores focus to the topbar opener.
  await evaluate(`document.querySelector('.topbar-chat-history').focus(); document.querySelector('.topbar-chat-history').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chat-history-modal'))`), 4000);
  await sleep(200);
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.chat-history-modal')`), 4000);
  await sleep(250);
  const focusRestored = await evaluate(`document.activeElement?.classList.contains('topbar-chat-history') || false`);
  ok(focusRestored, "Escape closes history and restores focus to the topbar button");

  // Composer focus bug: generic textarea :focus-visible outline must not paint inside .composer.
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await sleep(250);
  const composerFocus = await evaluate(`(() => {
    const ta = document.querySelector('.composer-input');
    const comp = document.querySelector('.composer');
    const cs = getComputedStyle(ta);
    const ccs = getComputedStyle(comp);
    return {
      active: document.activeElement === ta,
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
      outlineColor: cs.outlineColor,
      focusedClass: comp.classList.contains('is-focused'),
      borderColor: ccs.borderTopColor,
      boxShadow: ccs.boxShadow,
    };
  })()`);
  console.log("COMPOSER_FOCUS", JSON.stringify(composerFocus));
  ok(composerFocus.active && composerFocus.focusedClass, "composer textarea focus activates shell focus state");
  ok(composerFocus.outlineStyle === "none", "composer textarea has no duplicate inner outline on focus");
  ok(composerFocus.borderColor !== "rgb(34, 58, 99)", "composer shell border shows focus accent");
  await shot("/tmp/pinook-composer-focus.png");

  // Responsive 1024x600 history layout still fits without overflow.
  await evaluate(`document.querySelector('.topbar-chat-history').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chat-history-modal'))`), 4000);
  await metrics(1024, 600);
  await sleep(450);
  const small = await evaluate(`(() => {
    const modal = document.querySelector('.chat-history-modal');
    const layout = modal.querySelector('.chat-history-layout');
    const modalRect = modal.getBoundingClientRect();
    const layoutRect = layout.getBoundingClientRect();
    return {
      width: modalRect.width,
      height: modalRect.height,
      fits: modalRect.top >= 0 && modalRect.bottom <= 600 + 1 && modalRect.left >= 0 && modalRect.right <= 1024 + 1,
      layoutHeight: layoutRect.height,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      sidebarVisible: Boolean(modal.querySelector('.chat-history-sidebar')?.getClientRects().length),
      transcriptVisible: Boolean(modal.querySelector('.chat-history-transcript')?.getClientRects().length),
    };
  })()`);
  console.log("SMALL", JSON.stringify(small));
  ok(small.fits && small.layoutHeight > 180 && small.sidebarVisible && small.transcriptVisible, "history modal fits 1024x600 with both panes usable");
  ok(small.docOverflow <= 1, "no horizontal overflow at 1024x600");
  await shot("/tmp/pinook-chat-history-1024.png");
  await metrics(1440, 920);
  await sleep(150);
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.chat-history-modal')`), 4000);

  const errors = consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "no renderer errors: " + JSON.stringify(errors.slice(0, 3)));
  console.log(fail === 0 ? "CHAT_HISTORY_UI_OK" : "CHAT_HISTORY_UI_FAILED=" + fail);
  process.exitCode = fail ? 1 : 0;
} catch (error) {
  console.error("TEST_ERROR", error);
  console.error(logs.join("").slice(-1200));
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {}
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
  await sleep(500);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
  mock.close();
}
