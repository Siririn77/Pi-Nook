delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || 9421);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-todo-strip-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# Todo strip fixture\n");

const mockRequests = [];
let liveTodoStep = 0;
function chunk(payload, delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: payload.model || "mock-model", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
}
function startStream(res) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
}
function sendText(res, payload, text) {
  startStream(res);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  res.write(chunk(payload, { content: text }));
  res.write(chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
  setTimeout(() => { if (!res.destroyed && !res.writableEnded) { res.write("data: [DONE]\n\n"); res.end(); } }, 25);
}
function sendToolCall(res, payload, name, args) {
  startStream(res);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  res.write(chunk(payload, { tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name, arguments: "" } }] }));
  res.write(chunk(payload, { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }));
  res.write(chunk(payload, {}, "tool_calls", { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 }));
  setTimeout(() => { if (!res.destroyed && !res.writableEnded) { res.write("data: [DONE]\n\n"); res.end(); } }, 25);
}
const mock = http.createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] }));
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let payload = {};
    try { payload = JSON.parse(body); } catch {}
    const messages = (payload.messages || []).filter((m) => !(m.role === "user" && /<!--\s*pi-nook:context:[^>]+-->/.test(typeof m.content === "string" ? m.content : JSON.stringify(m.content || ""))));
    const userTexts = messages.filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")));
    const lastUserText = userTexts[userTexts.length - 1] || "";
    mockRequests.push({ lastUserText: lastUserText.slice(0, 200) });
    if (/LIVE_TODO/.test(lastUserText) && liveTodoStep === 0) {
      liveTodoStep += 1;
      sendToolCall(res, payload, "todo", {
        action: "set",
        items: [
          { title: "Live first task", details: "Live details one" },
          { title: "Live second task", details: "Live details two" },
        ],
      });
    } else {
      sendText(res, payload, "MOCK_REPLY");
    }
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: "mock-key", api: "openai-completions", authHeader: true, models: [{ id: "mock-model", name: "Mock Model", input: ["text"], contextWindow: 1048576, maxTokens: 32768, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }, null, 2));
writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [] }, null, 2));
writeFileSync(path.join(agentDir, "auth.json"), "{}");

const todoItems = [
  { id: 1, title: "Design todo strip layout", details: "SECRET_DETAILS_ONE", status: "done", report: "SECRET_REPORT_ONE" },
  { id: 2, title: "Wire live task statuses", details: "SECRET_DETAILS_TWO", status: "in_progress", report: "SECRET_REPORT_TWO" },
  { id: 3, title: "Resolve blocked dependency", details: "SECRET_DETAILS_THREE", status: "blocked", report: "SECRET_REPORT_THREE" },
  { id: 4, title: "Ship polished release", details: "SECRET_DETAILS_FOUR", status: "pending" },
  { id: 5, title: "Review final changes", details: "SECRET_DETAILS_FIVE", status: "done", report: "SECRET_REPORT_FIVE" },
];
const sessionId = "55555555-5555-4555-8555-555555555555";
const workspaceSlug = `--${workspace.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
const sessionDir = path.join(agentDir, "sessions", workspaceSlug);
mkdirSync(sessionDir, { recursive: true });
const sessionPath = path.join(sessionDir, `2026-02-03T00-00-00-000Z_${sessionId}.jsonl`);
const now = 1769904000000;
const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const lines = [
  { type: "session", version: 3, id: sessionId, timestamp: "2026-02-03T00:00:00.000Z", cwd: workspace },
  { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-03T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
  { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-03T00:00:00.002Z", thinkingLevel: "off" },
  { type: "message", id: "e3", parentId: "e2", timestamp: "2026-02-03T00:00:00.003Z", message: { role: "user", content: [{ type: "text", text: "Track the plan" }], timestamp: now + 3 } },
  { type: "message", id: "e4", parentId: "e3", timestamp: "2026-02-03T00:00:00.004Z", message: { role: "assistant", model: "mock-model", provider: "mock", api: "openai-completions", stopReason: "toolUse", timestamp: now + 4, usage, content: [{ type: "text", text: "Setting up the plan." }, { type: "toolCall", id: "call_fixture_todo", name: "todo", arguments: { action: "set", items: todoItems.map((i) => ({ title: i.title, details: i.details })) } }] } },
  { type: "message", id: "e5", parentId: "e4", timestamp: "2026-02-03T00:00:00.005Z", message: { role: "toolResult", toolCallId: "call_fixture_todo", toolName: "todo", content: [{ type: "text", text: "Todo list set" }], details: { items: todoItems }, isError: false, timestamp: now + 5 } },
  { type: "message", id: "e6", parentId: "e5", timestamp: "2026-02-03T00:00:00.006Z", message: { role: "assistant", model: "mock-model", provider: "mock", api: "openai-completions", stopReason: "stop", timestamp: now + 6, usage, content: [{ type: "text", text: "Plan is tracked." }] } },
];
writeFileSync(sessionPath, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
writeFileSync(path.join(xdg, "pi-nook", "prefs.json"), JSON.stringify({ windowBounds: { x: 20, y: 20, width: 1440, height: 920, maximized: false }, lastSessionPath: sessionPath, lastWorkspace: workspace, recentWorkspaces: [workspace] }, null, 2));

const env = { ...process.env };
for (const key of ["ELECTRON_RUN_AS_NODE", "PI_CODING_AGENT", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_MODEL", "PI_PROVIDER", "PI_REASONING_LEVEL", "PI_SESSION_FILE", "PI_SESSION_ID", "PI_NOOK_AGENT_DIR", "PI_NOOK_SESSION_DIR", "PI_NOOK_EXTERNAL_PI", "PI_DESKTOP_PI_BINARY", "NODE_OPTIONS"]) delete env[key];
env.XDG_CONFIG_HOME = xdg;
env.PI_NOOK_LEGACY_AGENT_DIR = path.join(tmp, "no-legacy");
env.PI_NOOK_SMOKE_CLEAN = "1";

const logs = [];
const child = spawn(path.join(root, "node_modules", ".bin", "electron"), [".", "--no-sandbox", `--remote-debugging-port=${cdpPort}`, "--disable-features=WaylandWindowDecorations", `--user-data-dir=${profile}`, "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"], { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
child.stdout.on("data", (d) => logs.push(d.toString()));
child.stderr.on("data", (d) => logs.push(d.toString()));

let ws, send, evaluate;
const consoleEvents = [];
async function connect() {
  let target;
  for (let i = 0; i < 120; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      target = targets.find((t) => t.type === "page");
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) throw new Error("no CDP target: " + logs.join("").slice(-1000));
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
    } else if (msg.method === "Runtime.consoleAPICalled") {
      consoleEvents.push({ type: msg.params.type, text: msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ") });
    } else if (msg.method === "Runtime.exceptionThrown") {
      consoleEvents.push({ type: "exception", text: msg.params.exceptionDetails?.text + " " + (msg.params.exceptionDetails?.exception?.description || "") });
    } else if (msg.method === "Log.entryAdded") {
      consoleEvents.push({ type: "log-" + msg.params.entry.level, text: msg.params.entry.text });
    }
  });
  send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  await send("Runtime.enable"); await send("Page.enable"); await send("Log.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  evaluate = async (expression, timeout = 15000) => {
    const res = await Promise.race([send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }), new Promise((_, rej) => setTimeout(() => rej(new Error("eval timeout")), timeout))]);
    if (res.exceptionDetails) throw new Error((res.exceptionDetails.text || "") + " " + (res.exceptionDetails.exception?.description || ""));
    return res.result?.value;
  };
}
const metrics = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
async function shot(file) { const res = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(file, Buffer.from(res.data, "base64")); }
async function key(key, code, keyCode) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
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
const ok = (cond, msg) => { if (!cond) { fail++; console.log("FAIL", msg); } else console.log("OK", msg); };

const stripInfo = () => evaluate(`(() => {
  const strip = document.querySelector('.todo-strip');
  const wrap = document.querySelector('.todo-strip-wrap');
  const chat = document.querySelector('.chat-area');
  const thread = document.querySelector('.thread');
  const topbar = document.querySelector('.topbar');
  const comp = document.querySelector('.composer');
  const statusEl = strip.querySelector('.todo-strip-item.status-in_progress .todo-strip-status');
  if (!strip || !wrap || !chat) return { present: false };
  const sr = strip.getBoundingClientRect();
  const wr = wrap.getBoundingClientRect();
  const cr = chat.getBoundingClientRect();
  const tr = thread.getBoundingClientRect();
  const tbr = topbar.getBoundingClientRect();
  const cmr = comp.getBoundingClientRect();
  return {
    present: true,
    titles: [...strip.querySelectorAll('.todo-strip-title')].map((e) => e.textContent.trim()),
    statuses: [...strip.querySelectorAll('.todo-strip-status')].map((e) => e.textContent.trim()),
    count: strip.querySelector('.todo-strip-count')?.textContent.trim(),
    heading: strip.querySelector('.todo-strip-eyebrow')?.textContent.trim(),
    openLabel: strip.querySelector('.todo-strip-open')?.textContent.trim(),
    taskButtons: strip.querySelectorAll('.todo-strip-task').length,
    text: strip.textContent,
    rect: { top: sr.top, bottom: sr.bottom, left: sr.left, right: sr.right, width: sr.width, height: sr.height },
    wrap: { top: wr.top, bottom: wr.bottom, height: wr.height },
    chat: { top: cr.top, bottom: cr.bottom, height: cr.height },
    thread: { left: tr.left, width: tr.width },
    topbar: { bottom: tbr.bottom },
    composer: { top: cmr.top, left: cmr.left, width: cmr.width },
    overflow: strip.scrollWidth - strip.clientWidth,
    docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    statusColor: statusEl ? getComputedStyle(statusEl).color : null,
  };
})()`);

try {
  await connect();
  await metrics(1440, 920);
  await send("Page.bringToFront");
  await waitFor(() => evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && Boolean(document.querySelector('.todo-strip')); })()`), 30000);
  await sleep(1300);

  const info = await stripInfo();
  console.log("STRIP", JSON.stringify(info));
  ok(info.present, "todo strip is present above chat");
  ok(JSON.stringify(info.titles) === JSON.stringify(todoItems.map((i) => i.title)), "strip shows every task title in order");
  ok(JSON.stringify(info.statuses) === JSON.stringify(["Done", "In progress", "Blocked", "Pending", "Done"]), "strip shows status labels for tasks");
  ok(info.count === "2/5" && info.heading === "Tasks", "header shows Tasks + done/total");
  ok(info.openLabel.includes("Details"), "header has Details affordance");
  ok(!info.text.includes("SECRET_"), "strip hides details and reports");
  ok(info.taskButtons === 5, "each task is a button");
  ok(info.rect.bottom <= info.chat.top + 1, "strip sits above the chat area");
  ok(info.rect.top >= info.topbar.bottom - 1, "strip sits below topbar");
  ok(info.chat.bottom <= info.composer.top + 1 && info.chat.height > 200, "chat keeps usable space");
  ok(Math.abs(info.rect.left - info.composer.left) <= 2 && Math.abs(info.rect.width - info.composer.width) <= 2, "strip aligns with composer column");
  ok(info.rect.width <= 840.5, "strip capped to content width");
  ok(info.overflow <= 1 && info.docOverflow <= 1, "no horizontal overflow at 1440");
  ok(info.statusColor === "rgb(143, 180, 255)", "in-progress status uses cobalt token");
  await shot("/tmp/pinook-todo-strip.png");

  const cardInfo = () => evaluate(`(() => {
    const card = [...document.querySelectorAll('.tool-card')].find((c) => (c.querySelector('.tool-name')?.textContent || '').trim() === 'Todo');
    if (!card) return { present: false };
    return {
      present: true,
      open: card.classList.contains('is-open'),
      previewRows: card.querySelectorAll('.tool-card-preview .todo-inline-row').length,
      bodyRows: card.querySelectorAll('.tool-card-body .todo-inline-row').length,
      more: card.querySelector('.tool-more-note')?.textContent || null,
      rows: [...card.querySelectorAll('.todo-inline-row')].map((row) => ({
        id: row.querySelector('.todo-id')?.textContent || null,
        name: row.querySelector('.todo-inline-name')?.textContent || null,
        status: row.querySelector('.todo-inline-status')?.textContent || null,
        hasDetails: Boolean(row.querySelector('.todo-inline-details')),
        hasReport: Boolean(row.querySelector('.todo-inline-report')),
      })),
      text: card.textContent,
    };
  })()`);
  const inlineGaps = () => evaluate(`(() => {
    const rows = [...document.querySelectorAll('.tool-card')]
      .filter((c) => (c.querySelector('.tool-name')?.textContent || '').trim() === 'Todo')
      .flatMap((c) => [...c.querySelectorAll('.todo-inline-row')]);
    return rows.map((row) => {
      const title = row.querySelector('.todo-inline-title');
      const id = row.querySelector('.todo-id');
      const name = row.querySelector('.todo-inline-name');
      if (!title || !id || !name) return { status: row.className, gap: null, cssGap: null };
      const ir = id.getBoundingClientRect();
      const nr = name.getBoundingClientRect();
      return {
        status: (row.querySelector('.todo-inline-status')?.textContent || '').trim(),
        id: id.textContent,
        gap: Math.round((nr.left - ir.right) * 100) / 100,
        cssGap: parseFloat(getComputedStyle(title).columnGap || '0'),
      };
    });
  })()`);
  const previewCard = await cardInfo();
  console.log("CARD_PREVIEW", JSON.stringify(previewCard));
  ok(previewCard.present && !previewCard.open && previewCard.previewRows === 2 && previewCard.more === "+3 more…", "todo tool card preview shows first two compact rows");
  ok(previewCard.rows.every((r) => r.id && r.name && r.status && !r.hasDetails && !r.hasReport), "todo card preview rows contain only number, title and status");
  ok(JSON.stringify(previewCard.rows.map((r) => r.status)) === JSON.stringify(["Done", "In progress"]), "todo card preview shows status labels");
  ok(!previewCard.text.includes("SECRET_"), "todo card preview hides details and reports");
  const previewGaps = await inlineGaps();
  console.log("PREVIEW_GAPS", JSON.stringify(previewGaps));
  ok(previewGaps.length === 2 && previewGaps.every((r) => r.gap !== null && r.gap >= 3 && r.cssGap >= 4), "compact todo rows keep a clear gap between ordinal and title");
  await shot("/tmp/pinook-todo-card-compact.png");
  await evaluate(`(() => { const card = [...document.querySelectorAll('.tool-card')].find((c) => (c.querySelector('.tool-name')?.textContent || '').trim() === 'Todo'); card.querySelector('.tool-card-toggle').click(); })()`);
  await sleep(200);
  const expandedCard = await cardInfo();
  console.log("CARD_EXPANDED", JSON.stringify({ rows: expandedCard.bodyRows, statuses: expandedCard.rows.map((r) => r.status), textHasSecret: expandedCard.text.includes("SECRET_") }));
  ok(expandedCard.open && expandedCard.bodyRows === 5 && expandedCard.previewRows === 0, "expanded todo card lists all tasks");
  ok(expandedCard.rows.every((r) => r.id && r.name && r.status && !r.hasDetails && !r.hasReport), "expanded todo rows contain only number, title and status");
  ok(JSON.stringify(expandedCard.rows.map((r) => r.status)) === JSON.stringify(["Done", "In progress", "Blocked", "Pending", "Done"]), "expanded todo rows show all status labels");
  ok(!expandedCard.text.includes("SECRET_"), "expanded todo card hides details and reports");
  const expandedGaps = await inlineGaps();
  console.log("EXPANDED_GAPS", JSON.stringify(expandedGaps));
  ok(expandedGaps.length === 5 && expandedGaps.every((r) => r.gap !== null && r.gap >= 3 && r.cssGap >= 4), "expanded todo rows keep a clear gap between ordinal and title in every status");
  await shot("/tmp/pinook-todo-card-expanded.png");
  await evaluate(`(() => { const card = [...document.querySelectorAll('.tool-card')].find((c) => (c.querySelector('.tool-name')?.textContent || '').trim() === 'Todo'); card.querySelector('.tool-card-toggle').click(); })()`);
  await sleep(120);

  for (const [w, h, file] of [[1280, 800, null], [1024, 600, "/tmp/pinook-todo-strip-1024.png"]]) {
    await metrics(w, h);
    await sleep(280);
    const g = await stripInfo();
    console.log("GEOM", w, JSON.stringify({ rect: g.rect, chat: g.chat, overflow: g.overflow, docOverflow: g.docOverflow, titles: g.titles.length }));
    ok(g.present && g.rect.bottom <= g.chat.top + 1, `${w}: strip stays above chat`);
    ok(g.overflow <= 1 && g.docOverflow <= 1, `${w}: no horizontal overflow`);
    ok(g.chat.height > 180, `${w}: chat remains visible`);
    ok(g.titles.length === 5, `${w}: all task titles rendered`);
    const gaps = await inlineGaps();
    console.log("GEOM_GAPS", w, JSON.stringify(gaps));
    ok(gaps.length >= 2 && gaps.every((r) => r.gap !== null && r.gap >= 3 && r.cssGap >= 4), `${w}: compact todo ordinal and title stay separated`);
    if (file) await shot(file);
  }
  await metrics(1440, 920);
  await sleep(250);

  // Click task opens Todo modal with full details/reports (strip itself stays minimal).
  await evaluate(`document.querySelector('.todo-strip-task').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.modal-title'))`), 4000);
  const modal = await evaluate(`({ title: document.querySelector('.modal-title')?.textContent || '', details: document.querySelector('.todo-panel')?.textContent || '' })`);
  console.log("MODAL", JSON.stringify({ title: modal.title, hasDetails: modal.details.includes("SECRET_DETAILS_ONE"), hasReport: modal.details.includes("SECRET_REPORT_ONE") }));
  ok(modal.title.toLowerCase().includes("todo") && modal.details.includes("SECRET_DETAILS_ONE") && modal.details.includes("SECRET_REPORT_ONE"), "clicking a task opens Todo modal with details and report");
  const modalGaps = await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.todo-panel .todo-card')];
    return cards.map((card) => {
      const title = card.querySelector('.todo-card-title');
      const id = title?.querySelector('.todo-id');
      if (!title || !id) return { status: card.className, id: null, gap: null, marginInlineEnd: 0 };
      const ir = id.getBoundingClientRect();
      const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      let left = null;
      let node;
      while ((node = walker.nextNode())) {
        if (id.contains(node)) continue;
        const text = node.textContent || '';
        let idx = 0;
        while (idx < text.length && !text[idx].trim()) idx++;
        if (idx >= text.length) continue;
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, Math.min(text.length, idx + 1));
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) { left = rect.left; break; }
      }
      return {
        status: card.className.replace('todo-card ', '').trim(),
        id: id.textContent || '',
        gap: left == null ? null : Math.round((left - ir.right) * 100) / 100,
        marginInlineEnd: parseFloat(getComputedStyle(id).marginInlineEnd || '0'),
      };
    });
  })()`);
  console.log("MODAL_GAPS", JSON.stringify(modalGaps));
  ok(modalGaps.length === 5 && modalGaps.every((r) => (r.id || '').startsWith('#') && r.gap !== null && r.gap >= 3), "todo modal card headers keep ordinal separated from title");
  ok(modalGaps.every((r) => r.marginInlineEnd >= 4), "todo modal ordinal uses positive logical end spacing");
  ok(["status-done", "status-in_progress", "status-blocked", "status-pending"].every((s) => modalGaps.some((r) => r.status === s)), "todo modal ordinal spacing covers done, in-progress, blocked and pending cards");
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.modal-title')`), 3000);

  await evaluate(`document.querySelector('.todo-strip-open').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.modal-title'))`), 4000);
  const openTitle = await evaluate(`document.querySelector('.modal-title')?.textContent || ''`);
  ok(openTitle.toLowerCase().includes("todo"), "Details button opens Todo modal");
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.modal-title')`), 3000);

  // Live update from a todo tool call.
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await evaluate(`(() => { const ta = document.querySelector('.composer-input'); const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; setter.call(ta, 'LIVE_TODO'); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(100);
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`(() => { const t = [...document.querySelectorAll('.todo-strip-title')].map((e) => e.textContent.trim()); return t.includes('Live first task') && t.includes('Live second task'); })()`), 15000);
  await waitFor(() => evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 15000);
  await sleep(250);
  const live = await stripInfo();
  console.log("LIVE", JSON.stringify({ titles: live.titles, statuses: live.statuses, count: live.count }));
  ok(JSON.stringify(live.titles) === JSON.stringify(["Live first task", "Live second task"]), "strip updates live after todo tool call");
  ok(JSON.stringify(live.statuses) === JSON.stringify(["Pending", "Pending"]) && live.count === "0/2", "live statuses and count update");
  await shot("/tmp/pinook-todo-strip-live.png");

  // New empty chat hides the strip.
  await evaluate(`document.querySelector('.btn-new-chat').click()`);
  await waitFor(() => evaluate(`!document.querySelector('.todo-strip')`), 8000);
  ok(await evaluate(`!document.querySelector('.todo-strip-wrap')`), "empty new chat hides the strip completely");

  const errors = consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "no renderer errors: " + JSON.stringify(errors.slice(0, 3)));
  console.log("mock requests:", mockRequests.length, "liveTodoStep:", liveTodoStep);
  console.log(fail === 0 ? "TODO_STRIP_OK" : "TODO_STRIP_FAILED=" + fail);
  process.exitCode = fail ? 1 : 0;
} catch (error) {
  console.error("TEST_ERROR", error);
  console.error(logs.join("").slice(-1200));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch {} }
  await sleep(500);
  try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
  mock.close();
}
