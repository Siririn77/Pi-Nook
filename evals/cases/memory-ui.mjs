delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || 9431);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-memory-ui-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
const memDir = path.join(agentDir, "memory");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(workspace, { recursive: true });
mkdirSync(memDir, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# Memory fixture\n");
writeFileSync(path.join(memDir, "soul.md"), "# Soul\nSOUL_FULL_MARKER\n", "utf8");
writeFileSync(path.join(memDir, "01-user.md"), "# User\nUSER_FULL_MARKER\n", "utf8");
writeFileSync(path.join(agentDir, "AGENTS.md"), "# Instructions\nAGENTS_FULL_MARKER\n", "utf8");
writeFileSync(path.join(memDir, "02-preferences.md"), "# Preferences\n\n## UI\n- Prefers dark theme PREF_MARKER\n- Uses English UI UI_MARKER\n", "utf8");
writeFileSync(path.join(memDir, "03-workspace.md"), "# Workspace\n\n- Repo path lives in projects\n  BODY_UNIQUE_SECRET detail\n", "utf8");

const mockRequests = [];
function chunk(payload, delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: payload.model || "mock-model", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
}
const mock = http.createServer((req, res) => {
  if (req.method !== "POST") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] })); return; }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let payload = {};
    try { payload = JSON.parse(body); } catch {}
    const messages = payload.messages || [];
    const systemText = messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || ""))).join("\n");
    const allText = messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || ""))).join("\n");
    mockRequests.push({ systemText, allText });
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.flushHeaders();
    res.write(chunk(payload, { role: "assistant", content: "" }));
    res.write(chunk(payload, { content: "MOCK_REPLY" }));
    res.write(chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
    setTimeout(() => { if (!res.destroyed && !res.writableEnded) { res.write("data: [DONE]\n\n"); res.end(); } }, 25);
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
const sessionPath = path.join(sessionDir, `2026-02-02T00-00-00-000Z_${sessionId}.jsonl`);
writeFileSync(sessionPath, [
  { type: "session", version: 3, id: sessionId, timestamp: "2026-02-02T00:00:00.000Z", cwd: workspace },
  { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-02T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
  { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-02T00:00:00.002Z", thinkingLevel: "off" },
].map((l) => JSON.stringify(l)).join("\n") + "\n");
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
  for (let i = 0; i < 150; i++) {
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
async function key(k, code, keyCode, modifiers = 0) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
}
async function waitFor(fn, timeout = 12000) {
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
async function setValue(selector, value) {
  await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("missing " + ${JSON.stringify(selector)});
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}

try {
  await connect();
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await send("Page.bringToFront");
  await waitFor(() => evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model'); })()`), 30000);
  await sleep(1300);

  await key("3", "Digit3", 51, 2);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.memory-panel'))`), 5000);
  await sleep(500);
  const initial = await evaluate(`(() => ({
    tabs: [...document.querySelectorAll('.memory-tab')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    items: [...document.querySelectorAll('.memory-fact-item')].map((el) => ({ id: el.querySelector('.memory-fact-id')?.textContent, title: el.querySelector('.memory-fact-title')?.textContent })),
    meta: document.querySelector('.memory-index-meta')?.textContent.replace(/\\s+/g, ' ').trim(),
    modal: document.querySelector('.panel-modal-memory')?.getBoundingClientRect().height,
  }))()`);
  console.log("INITIAL", JSON.stringify(initial));
  ok(initial.tabs.some((t) => t.includes("Facts")) && initial.tabs.some((t) => t.includes("Docs")), "Facts and Docs tabs present");
  ok(initial.items.length === 3 && initial.items.some((i) => i.id === "mem-001"), "migrated facts listed: " + JSON.stringify(initial.items));
  ok(initial.meta.includes("3 facts"), "index meta shows fact count");
  ok(existsSync(path.join(memDir, "memory.db")), "memory.db created");
  ok(!existsSync(path.join(memDir, "02-preferences.md")), "legacy file archived (moved)");
  const archiveRoot = path.join(memDir, "archive");
  ok(existsSync(archiveRoot) && readdirSync(archiveRoot).some((d) => d.startsWith("legacy-")), "legacy archive dir exists");

  await evaluate(`document.querySelector('.memory-fact-item')?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.memory-title-input')?.value)`), 5000);
  const opened = await evaluate(`({ title: document.querySelector('.memory-title-input')?.value, body: document.querySelector('.memory-fact-body')?.value, tags: document.querySelectorAll('.memory-input')[1]?.value })`);
  console.log("OPENED", JSON.stringify(opened));
  ok(opened.title.length > 0 && opened.body.includes("PREF_MARKER"), "fact body loaded on demand");
  await setValue(".memory-title-input", "Repo path updated");
  await setValue(".memory-fact-body", "Repo path UPDATED_BODY lives in projects");
  await setValue(".memory-input:not(.memory-title-input)", "workspace, repo");
  const saveDisabled = await evaluate(`document.querySelector('.memory-fact-actions .btn-primary')?.disabled`);
  ok(saveDisabled === false, "save enabled after edits");
  await evaluate(`document.querySelector('.memory-fact-actions .btn-primary')?.click()`);
  await waitFor(() => evaluate(`(document.querySelector('.memory-fact-item.is-active .memory-fact-title')?.textContent || '').includes('Repo path updated')`), 6000);
  const updatedFact = await evaluate(`window.piDesktop.memory.facts.get('mem-001')`);
  ok(updatedFact.title === "Repo path updated" && updatedFact.body.includes("UPDATED_BODY") && updatedFact.tags.includes("repo"), "fact updated through UI/IPC");

  // New fact
  await evaluate(`[...document.querySelectorAll('.memory-side-footer button')].find((el) => el.textContent.includes('New fact'))?.click()`);
  await waitFor(() => evaluate(`document.querySelector('.memory-title-input')?.value === ''`), 4000);
  await setValue(".memory-title-input", "Fresh UI fact");
  await setValue(".memory-input:not(.memory-title-input)", "uifact");
  await setValue(".memory-fact-body", "FRESH_UI_BODY");
  await evaluate(`document.querySelector('.memory-fact-actions .btn-primary')?.click()`);
  await waitFor(() => evaluate(`window.piDesktop.memory.facts.list({}).then((list) => list.length === 4)`), 6000);
  const fresh = await evaluate(`window.piDesktop.memory.facts.search('FRESH_UI_BODY').then((r) => r[0])`);
  ok(fresh && fresh.title === "Fresh UI fact", "new fact created through UI");
  const freshId = fresh.id;

  // Search
  await setValue(".memory-search-input", "Fresh");
  await waitFor(() => evaluate(`document.querySelectorAll('.memory-fact-item').length === 1`), 5000);
  const searchUi = await evaluate(`({ items: [...document.querySelectorAll('.memory-fact-item')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()), mark: document.querySelector('.memory-snippet-mark')?.textContent || '' })`);
  console.log("SEARCH", JSON.stringify(searchUi));
  ok(searchUi.items.length === 1 && searchUi.items[0].includes("Fresh UI fact"), "search filters fact list");
  ok(searchUi.mark.includes("Fresh") || searchUi.mark.includes("FRESH"), "search snippet highlighted");

  // Delete fresh fact (confirm auto-true)
  await evaluate(`window.confirm = () => true`);
  await evaluate(`document.querySelector('.memory-fact-item')?.click()`);
  await waitFor(() => evaluate(`(document.querySelector('.memory-title-input')?.value || '').includes('Fresh UI fact')`), 5000);
  await evaluate(`[...document.querySelectorAll('.memory-fact-actions button')].find((el) => el.textContent.includes('Delete'))?.click()`);
  await waitFor(() => evaluate(`window.piDesktop.memory.facts.get(${JSON.stringify(freshId)}).then((f) => f === null)`), 6000);
  await setValue(".memory-search-input", "");
  await waitFor(() => evaluate(`document.querySelectorAll('.memory-fact-item').length === 3`), 5000);

  // Docs tab edit 01-user.md
  await evaluate(`[...document.querySelectorAll('.memory-tab')].find((el) => el.textContent.includes('Docs'))?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.memory-docs'))`), 4000);
  await evaluate(`document.querySelector('.memory-toolbar .select-input')?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.harness-select-menu [role="option"]')].find((el) => el.dataset.value === '01-user.md')?.click()`);
  await waitFor(() => evaluate(`(document.querySelector('.memory-editor')?.value || '').includes('USER_FULL_MARKER')`), 5000);
  ok(true, "protected doc loaded in Docs tab");
  await setValue(".memory-editor", "# User\nUSER_FULL_UPDATED\n");
  await evaluate(`document.querySelector('.memory-toolbar .btn-primary')?.click()`);
  await waitFor(() => evaluate(`window.piDesktop.memory.read('01-user.md').then((d) => d.content.includes('USER_FULL_UPDATED'))`), 6000);
  ok(true, "protected doc saved via UI");

  // Prompt injection after closing modal
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.memory-panel')`), 4000);
  const before = mockRequests.length;
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await setValue(".composer-input", "MEMORY_PROMPT_CHECK");
  await sleep(80);
  await key("Enter", "Enter", 13, 0);
  await waitFor(() => mockRequests.length > before, 12000);
  await sleep(400);
  const req = mockRequests[mockRequests.length - 1];
  const mem = req.allText || req.systemText;
  console.log("PROMPT", JSON.stringify({ hasIndex: mem.includes("## Memory index"), hasId: mem.includes("mem-001"), hasSoul: mem.includes("SOUL_FULL_MARKER"), hasUser: mem.includes("USER_FULL_UPDATED"), hasBody: mem.includes("UPDATED_BODY"), hasSecret: mem.includes("BODY_UNIQUE_SECRET") }));
  ok(mem.includes("## Memory index") && mem.includes("mem-001 — Repo path updated"), "memory context snapshot carries compact fact index");
  ok(mem.includes("SOUL_FULL_MARKER") && mem.includes("USER_FULL_UPDATED"), "memory context snapshot carries full protected docs");
  ok(!mem.includes("BODY_UNIQUE_SECRET") && !mem.includes("UPDATED_BODY") && !mem.includes("FRESH_UI_BODY"), "memory context snapshot does not contain fact bodies");

  await key("3", "Digit3", 51, 2);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.memory-panel'))`), 4000);
  await sleep(400);
  await shot("/tmp/pinook-memory-ui.png");

  ok(consoleEvents.filter((e) => e.type === "error" || e.type === "exception").length === 0, "no renderer errors: " + JSON.stringify(consoleEvents.filter((e) => e.type === "error" || e.type === "exception")));
} catch (error) {
  console.error("TEST_ERROR", error);
  fail++;
} finally {
  try { if (ws) ws.close(); } catch {}
  try { process.kill(-child.pid, "SIGTERM"); } catch {}
  await sleep(700);
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
  try { mock.close(); } catch {}
  if (fail) {
    console.error("MEMORY_UI_FAILED", fail);
    console.error(logs.join("").slice(-1500));
    process.exit(1);
  } else {
    console.log("MEMORY_UI_OK");
    process.exit(0);
  }
}
