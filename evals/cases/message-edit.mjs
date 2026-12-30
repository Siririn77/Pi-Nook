delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || 9433);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-edit-ui-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# Edit fixture\n");

const mockRequests = [];
let replyCounter = 0;
function chunk(payload, delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: payload.model || "mock-model", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
}
function startStream(res) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
}
function sendText(res, payload, text, delayMs = 25) {
  startStream(res);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  const finish = () => {
    if (res.destroyed || res.writableEnded) return;
    res.write(chunk(payload, { content: text }));
    res.write(chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
    setTimeout(() => { if (!res.destroyed && !res.writableEnded) { res.write("data: [DONE]\n\n"); res.end(); } }, 25);
  };
  if (delayMs > 0) setTimeout(finish, delayMs);
  else finish();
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
    const messages = payload.messages || [];
    const userTexts = messages.filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")));
    const lastUserText = userTexts[userTexts.length - 1] || "";
    const requestIndex = mockRequests.length + 1;
    mockRequests.push({ lastUserText: lastUserText.slice(0, 200), messages: messages.length });
    const reply = `MOCK_REPLY_${requestIndex}`;
    replyCounter = requestIndex;
    if (/SLOW_RETRY/.test(lastUserText)) {
      sendText(res, payload, reply, 900);
    } else {
      sendText(res, payload, reply, 20);
    }
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: "mock-key", api: "openai-completions", authHeader: true, models: [{ id: "mock-model", name: "Mock Model", input: ["text"], contextWindow: 1048576, maxTokens: 32768, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }, null, 2));
writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [] }, null, 2));
writeFileSync(path.join(agentDir, "auth.json"), "{}");
const sessionId = "55555555-5555-4555-8555-555555555555";
const workspaceSlug = `--${workspace.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
const sessionDir = path.join(agentDir, "sessions", workspaceSlug);
mkdirSync(sessionDir, { recursive: true });
const sessionPath = path.join(sessionDir, `2026-02-03T00-00-00-000Z_${sessionId}.jsonl`);
const lines = [
  { type: "session", version: 3, id: sessionId, timestamp: "2026-02-03T00:00:00.000Z", cwd: workspace },
  { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-03T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
  { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-03T00:00:00.002Z", thinkingLevel: "off" },
  { type: "message", id: "e3", parentId: "e2", timestamp: "2026-02-03T00:00:00.003Z", message: { role: "user", content: [{ type: "text", text: "prвы" }], timestamp: 1769904000003 } },
  { type: "message", id: "e4", parentId: "e3", timestamp: "2026-02-03T00:00:00.004Z", message: { role: "assistant", model: "mock-model", provider: "mock", api: "openai-completions", stopReason: "stop", timestamp: 1769904000004, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, content: [{ type: "text", text: "old reply" }] } },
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
async function shot(file) { const res = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(file, Buffer.from(res.data, "base64")); }
async function key(k, code, keyCode, text) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, ...(text ? { text } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
}
async function waitFor(fn, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return value;
    await sleep(100);
  }
  throw new Error("waitFor timeout");
}
let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log("FAIL", msg); } else console.log("OK", msg); };
async function waitReady() {
  await waitFor(() => evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 15000);
  await sleep(140);
}
const userTexts = () => evaluate(`[...document.querySelectorAll('.message-user .user-text')].map((el) => el.textContent.trim())`);
const assistantTexts = () => evaluate(`[...document.querySelectorAll('.message-assistant .markdown, .message-assistant .assistant-body')].map((el) => el.textContent.trim())`);
const threadText = () => evaluate(`document.querySelector('.thread')?.textContent || ''`);
const composerValue = () => evaluate(`document.querySelector('.composer-input')?.value || ''`);
const editBanner = () => evaluate(`Boolean(document.querySelector('.composer-edit-banner'))`);
const clickAction = (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
async function sendPrompt(text, waitDone = true) {
  const before = mockRequests.length;
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await evaluate(`(() => {
    const ta = document.querySelector('.composer-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(80);
  await key("Enter", "Enter", 13, "\r");
  await waitFor(() => mockRequests.length > before, 12000);
  if (waitDone) {
    await waitReady();
    await waitFor(() => evaluate(`!document.querySelector('.composer.is-compacting')`), 12000);
  }
  await sleep(180);
}

try {
  await connect();
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await send("Page.bringToFront");
  await waitFor(() => evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model'); })()`), 30000);
  await sleep(1300);

  ok((await threadText()).includes("prвы"), "fixture user message visible");
  ok((await threadText()).includes("old reply"), "fixture assistant message visible");

  // Edit latest user message
  ok(await clickAction('.message-user .message-action-btn[aria-label="Edit message"]'), "Edit button present on user message");
  await waitFor(() => editBanner(), 12000);
  await waitFor(async () => (await composerValue()) === "prвы", 8000);
  ok((await composerValue()) === "prвы", "Edit restores clean text into composer");
  ok(!(await threadText()).includes("prвы"), "Edit removes the user message from the active thread");
  ok(!(await threadText()).includes("old reply"), "Edit also drops messages after the edited one");
  await sleep(350);
  const jsonlAfterEdit = readFileSync(sessionPath, "utf8");
  ok(jsonlAfterEdit.includes('"customType":"nook-branch-point"'), "branch point persisted in JSONL");
  ok(jsonlAfterEdit.includes("prвы") && jsonlAfterEdit.includes("old reply"), "old branch stays in JSONL after edit");
  await shot("/tmp/pinook-message-edit.png");

  // Send replacement prompt from edit mode
  await sendPrompt("Привет");
  const afterSend = await userTexts();
  ok(afterSend.length === 1 && afterSend[0] === "Привет", "replacement prompt is the only user message in the thread: " + JSON.stringify(afterSend));
  ok(!(await editBanner()), "edit banner clears after send");
  ok((await composerValue()) === "", "composer clears after send");
  ok((await threadText()).includes("MOCK_REPLY_1"), "new assistant reply appears");

  // Rollback assistant turn
  ok(await clickAction('.message-assistant .message-action-btn[aria-label="Roll back turn"]'), "Rollback button present on assistant");
  await waitFor(async () => (await userTexts()).length === 0, 12000);
  ok((await threadText()).trim() === "" || !(await threadText()).includes("Привет"), "Rollback on assistant removes the turn");
  await sleep(250);
  const branchAfterRollback = readFileSync(sessionPath, "utf8");
  ok(branchAfterRollback.includes("Привет") && branchAfterRollback.includes("MOCK_REPLY_1"), "rolled back turn remains in JSONL history");

  // Slow streaming: actions are disabled for the user message while busy
  await sendPrompt("SLOW_RETRY message", false);
  await waitFor(async () => (await userTexts()).includes("SLOW_RETRY message"), 8000);
  const busyState = await evaluate(`(() => {
    const btn = document.querySelector('.message-user .message-action-btn[aria-label="Edit message"]');
    const status = document.querySelector('.titlebar-status')?.textContent || '';
    return { hasBtn: Boolean(btn), disabled: btn?.disabled, title: btn?.title, status, streaming: Boolean(document.querySelector('.assistant-typing, .is-streaming')) };
  })()`);
  console.log("BUSY", JSON.stringify(busyState));
  ok(busyState.hasBtn && busyState.disabled === true, "Edit/Rollback disabled while streaming");
  ok((busyState.title || "").includes("Stop the current run"), "disabled tooltip explains why");
  await waitReady();
  ok((await threadText()).includes("MOCK_REPLY_2"), "slow reply lands after streaming finishes");

  // Retry regenerates assistant reply
  const beforeRetry = mockRequests.length;
  ok(await clickAction('.message-assistant .message-action-btn[aria-label="Retry response"]'), "Retry button present on assistant");
  await waitFor(() => mockRequests.length > beforeRetry, 12000);
  await waitReady();
  await waitFor(async () => (await threadText()).includes("MOCK_REPLY_3"), 10000);
  const retryUsers = await userTexts();
  ok(retryUsers.length === 1 && retryUsers[0] === "SLOW_RETRY message", "Retry keeps exactly one user message: " + JSON.stringify(retryUsers));
  ok((await threadText()).includes("MOCK_REPLY_3") && !(await threadText()).includes("MOCK_REPLY_2"), "Retry replaces the old answer with regenerated one");

  // Edit + Esc cancels and restores empty composer
  ok(await clickAction('.message-user .message-action-btn[aria-label="Edit message"]'), "Edit available after retry");
  await waitFor(() => editBanner(), 12000);
  await waitFor(async () => (await composerValue()) === "SLOW_RETRY message", 8000);
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await key("Escape", "Escape", 27);
  await waitFor(async () => !(await editBanner()), 8000);
  ok((await composerValue()) === "", "Esc cancels editing and clears composer");
  ok((await userTexts()).length === 0, "edited message stays rolled back after cancel");

  // Final turn + user Rollback
  await sendPrompt("Final message");
  ok((await threadText()).includes("Final message") && (await threadText()).includes("MOCK_REPLY_4"), "final turn sent");
  ok(await clickAction('.message-user .message-action-btn[aria-label="Roll back message"]'), "Rollback button present on user");
  await waitFor(async () => (await userTexts()).length === 0, 12000);
  ok(!(await threadText()).includes("Final message"), "Rollback on user removes it and all after");

  const errors = consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "console errors 0: " + JSON.stringify(errors.slice(0, 3)));
} catch (error) {
  fail++;
  console.log("TEST ERROR", error?.stack || error);
} finally {
  try { await evaluate(`window.piDesktop?.rpc?.stop?.()`); } catch {}
  try { ws?.close(); } catch {}
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
  await sleep(250);
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}
console.log(fail === 0 ? "MESSAGE_EDIT_UI_OK" : `MESSAGE_EDIT_UI_FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
