delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || 9411);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-modes-ui-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# Mode fixture\n");

const mockRequests = [];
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
    const messages = payload.messages || [];
    const systemText = messages
      .filter((m) => m.role === "system" || m.role === "developer")
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")))
      .join("\n");
    const tools = (payload.tools || []).map((t) => t.function?.name || t.name).filter(Boolean);
    const userTexts = messages.filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")));
    const lastUserText = userTexts[userTexts.length - 1] || "";
    const toolError = messages.some((m) => m.role === "tool" && /Sole Agent mode/i.test(typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")));
    mockRequests.push({ systemText, tools, lastUserText: lastUserText.slice(0, 200), messages });
    if (/TRY_SUBAGENT/.test(lastUserText) && tools.includes("subagent") && !toolError) {
      sendToolCall(res, payload, "subagent", { task: "SHOULD_NOT_RUN", role: "researcher" });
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
const sessionId = "44444444-4444-4444-8444-444444444444";
const workspaceSlug = `--${workspace.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
const sessionDir = path.join(agentDir, "sessions", workspaceSlug);
mkdirSync(sessionDir, { recursive: true });
const sessionPath = path.join(sessionDir, `2026-02-02T00-00-00-000Z_${sessionId}.jsonl`);
const lines = [
  { type: "session", version: 3, id: sessionId, timestamp: "2026-02-02T00:00:00.000Z", cwd: workspace },
  { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-02T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
  { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-02T00:00:00.002Z", thinkingLevel: "off" },
  { type: "message", id: "e3", parentId: "e2", timestamp: "2026-02-02T00:00:00.003Z", message: { role: "user", content: [{ type: "text", text: "hello" }], timestamp: 1769904000003 } },
  { type: "message", id: "e4", parentId: "e3", timestamp: "2026-02-02T00:00:00.004Z", message: { role: "assistant", model: "mock-model", provider: "mock", api: "openai-completions", stopReason: "stop", timestamp: 1769904000004, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, content: [{ type: "text", text: "hi" }] } },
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
async function key(k, code, keyCode) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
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

const modeEntry = () => evaluate(`(async () => {
  const r = await window.piDesktop.rpc.command({ type: "get_entries" });
  const e = [...(r.entries || [])].reverse().find((x) => x.type === "custom" && x.customType === "plan-mode");
  return e ? e.data : null;
})()`);
const swarmEntry = () => evaluate(`(async () => {
  const r = await window.piDesktop.rpc.command({ type: "get_entries" });
  const e = [...(r.entries || [])].reverse().find((x) => x.type === "custom" && x.customType === "swarm-mode");
  return e ? e.data : null;
})()`);
const modeLabel = () => evaluate(`document.querySelector('.composer-chip-mode .composer-chip-label')?.textContent || ''`);
const agentLabel = () => evaluate(`document.querySelector('.composer-chip-agent .composer-chip-label')?.textContent || ''`);
async function waitReady() {
  await sleep(160);
  await waitFor(() => evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 12000);
}
async function sendPrompt(text) {
  const before = mockRequests.length;
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await evaluate(`(() => {
    const ta = document.querySelector('.composer-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(80);
  await key("Enter", "Enter", 13);
  await waitFor(() => mockRequests.length > before, 12000);
  await waitFor(() => evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 12000);
  await sleep(120);
  return mockRequests.length;
}

try {
  await connect();
  await metrics(1440, 920);
  await send("Page.bringToFront");
  await waitFor(() => evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model'); })()`), 30000);
  await sleep(1300);

  const initial = await evaluate(`(() => {
    const mode = document.querySelector('.composer-chip-mode');
    const agent = document.querySelector('.composer-chip-agent');
    return {
      modeText: mode?.innerText.trim(),
      modeAria: mode?.getAttribute('aria-label'),
      modeHaspopup: mode?.getAttribute('aria-haspopup'),
      modeLock: Boolean(mode?.querySelector('.composer-chip-lock')),
      agentText: agent?.querySelector('.composer-chip-label')?.textContent || '',
      agentAria: agent?.getAttribute('aria-label'),
      agentHaspopup: agent?.getAttribute('aria-haspopup'),
      agentTitle: agent?.getAttribute('title') || '',
      chips: document.querySelectorAll('.composer-chip').length,
      rows: document.querySelectorAll('.composer-row').length,
      groups: document.querySelectorAll('.composer-chip-group').length,
      composerOverflow: document.querySelector('.composer').scrollWidth - document.querySelector('.composer').clientWidth,
    };
  })()`);
  console.log("INITIAL", JSON.stringify(initial));
  ok(initial.modeText.includes("Build"), "mode defaults to Build");
  ok(initial.modeHaspopup === "menu" && initial.agentHaspopup === "menu", "both triggers expose menu semantics");
  ok(initial.agentText === "Sole" && initial.agentAria === "Agent: Sole Agent", "agent defaults to short Sole label with full aria name");
  ok(initial.agentTitle.includes("Agent · Sole Agent: one agent handles everything; delegation is off"), "Sole agent tooltip explains delegation is off");
  ok(initial.rows === 2 && initial.groups >= 2, "control bar has two rows with left and right groups");
  ok(!initial.modeLock, "Build has no edits-off lock indicator");
  ok(initial.composerOverflow <= 1, "composer has no horizontal overflow");

  // Open mode dropdown, inspect layout and items
  await evaluate(`document.querySelector('.composer-chip-mode').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await sleep(180);
  const modeMenu = await evaluate(`(() => {
    const wrap = document.querySelector('.chip-select-wrap').getBoundingClientRect();
    const trigger = document.querySelector('.composer-chip-mode').getBoundingClientRect();
    const menu = document.querySelector('.chip-select-menu').getBoundingClientRect();
    const items = [...document.querySelectorAll('.chip-select-item')].map((el) => ({
      label: el.querySelector('.chip-select-label')?.textContent,
      desc: el.querySelector('.chip-select-desc')?.textContent,
      checked: el.getAttribute('aria-checked'),
      role: el.getAttribute('role'),
    }));
    return { menuTop: menu.top, menuBottom: menu.bottom, triggerTop: trigger.top, triggerBottom: trigger.bottom, menuW: menu.width, items, role: document.querySelector('.chip-select-menu').getAttribute('role'), head: document.querySelector('.chip-select-head')?.textContent };
  })()`);
  console.log("MODE_MENU", JSON.stringify(modeMenu));
  ok(modeMenu.role === "menu" && modeMenu.head === "Mode", "mode menu semantics and label");
  ok(modeMenu.items.map((i) => i.label).join(",") === "Ask,Plan,Build", "mode menu offers Ask, Plan, Build");
  ok(modeMenu.items.every((i) => i.desc && i.role === "menuitemradio"), "each mode has a description and radio role");
  ok(modeMenu.items.find((i) => i.label === "Build")?.checked === "true", "current Build is checked");
  ok(modeMenu.menuBottom <= modeMenu.triggerTop + 1, "mode dropdown opens upward");
  await shot("/tmp/pinook-mode-dropdown.png");
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.chip-select-menu')`), 3000);
  ok((await modeLabel()).includes("Build"), "Escape closes mode menu without changing mode");

  // Select Ask
  await evaluate(`document.querySelector('.composer-chip-mode').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Ask').click()`);
  await waitFor(async () => (await modeLabel()).includes("Ask"), 5000);
  await waitFor(async () => (await modeEntry())?.mode === "ask", 6000);
  const askUi = await evaluate(`({
    mode: document.querySelector('.composer-chip-mode .composer-chip-label')?.textContent,
    lock: Boolean(document.querySelector('.composer-chip-mode .composer-chip-lock')),
    aria: document.querySelector('.composer-chip-mode')?.getAttribute('aria-label'),
    title: document.querySelector('.composer-chip-mode')?.getAttribute('title') || '',
    topbar: document.querySelector('.topbar-mode')?.innerText.replace(/\\s+/g, ' ').trim(),
    active: document.querySelector('.composer-chip-mode')?.classList.contains('is-active'),
  })`);
  console.log("ASK_UI", JSON.stringify(askUi));
  await shot("/tmp/pinook-composer-ask-lock.png");
  ok(askUi.mode === "Ask" && !askUi.active, "Ask selected without Plan active highlight");
  ok(askUi.lock && askUi.aria.includes("Edits off") && askUi.title.includes("Edits off"), "Ask shows edits-off lock indicator inside the Mode chip");
  ok(askUi.topbar.includes("Ask mode"), "TopBar shows Ask mode");
  await sendPrompt("CHECK_TOOLS_ASK");
  let req = mockRequests[mockRequests.length - 1];
  console.log("ASK_REQ", JSON.stringify({ tools: req.tools, systemAsk: req.systemText.includes("CURRENT MODE: ASK MODE"), systemPlan: req.systemText.includes("PLAN MODE") }));
  ok(req.systemText.includes("CURRENT MODE: ASK MODE — answer and inspect; editing is completely off the table"), "Ask prompt section sent to model");
  ok(req.systemText.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="sole"/>'), "Ask runtime_state sent to model (sole)");
  ok(req.systemText.includes("ignore older mode/delegation claims"), "runtime_state authoritative override line sent");
  ok(req.systemText.includes("CURRENT DELEGATION: SOLE AGENT — no delegation") && req.systemText.includes("Read-only research delegation is available only with Swarm; Sole disables delegation."), "Ask prompt mentions Sole disables read-only delegation");
  ok(req.systemText.indexOf("<runtime_state ") >= 0 && req.systemText.indexOf("<runtime_state ") < req.systemText.indexOf("CURRENT MODE:"), "runtime_state sits before agent_mode");
  ok(!req.tools.includes("edit") && !req.tools.includes("write") && !req.tools.includes("bash") && !req.tools.includes("plan"), "Ask excludes edit/write/bash/plan tools");
  ok(req.tools.includes("read"), "Ask keeps read tool");

  // Switch to Plan with keyboard: focus trigger, ArrowDown opens on selected (Ask), ArrowDown -> Plan, Enter selects
  await evaluate(`document.querySelector('.composer-chip-mode').focus()`);
  await key("ArrowDown", "ArrowDown", 40);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await sleep(120);
  const firstFocused = await evaluate(`document.activeElement?.querySelector('.chip-select-label')?.textContent || ''`);
  ok(firstFocused === "Ask", "menu focuses current option on keyboard open");
  await key("ArrowDown", "ArrowDown", 40);
  console.log("KB_FOCUS", JSON.stringify(await evaluate(`({ tag: document.activeElement?.tagName, label: document.activeElement?.querySelector('.chip-select-label')?.textContent || document.activeElement?.textContent })`)));
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await sleep(150);
  console.log("KB_AFTER_ENTER", JSON.stringify(await evaluate(`({ menu: Boolean(document.querySelector('.chip-select-menu')), mode: document.querySelector('.composer-chip-mode .composer-chip-label')?.textContent, active: document.activeElement?.tagName + ':' + (document.activeElement?.querySelector('.chip-select-label')?.textContent || '') })`)));
  await waitFor(async () => (await modeLabel()).includes("Plan"), 5000);
  await waitFor(async () => { const e = await modeEntry(); return e?.mode === "plan" && e?.active === true; }, 6000);
  const planUi = await evaluate(`({
    mode: document.querySelector('.composer-chip-mode .composer-chip-label')?.textContent,
    active: document.querySelector('.composer-chip-mode')?.classList.contains('is-active'),
    lock: Boolean(document.querySelector('.composer-chip-mode .composer-chip-lock')),
    aria: document.querySelector('.composer-chip-mode')?.getAttribute('aria-label'),
    topbar: document.querySelector('.topbar-mode')?.innerText.replace(/\\s+/g, ' ').trim(),
  })`);
  console.log("PLAN_UI", JSON.stringify(planUi));
  await shot("/tmp/pinook-composer-plan-lock.png");
  ok(planUi.mode === "Plan" && planUi.active, "Plan selected with active highlight");
  ok(planUi.lock && planUi.aria.includes("Edits off") && planUi.topbar.includes("Plan mode"), "Plan lock indicator and TopBar status");
  await sendPrompt("CHECK_TOOLS_PLAN");
  req = mockRequests[mockRequests.length - 1];
  console.log("PLAN_REQ", JSON.stringify({ hasEdit: req.tools.includes("edit"), hasWrite: req.tools.includes("write"), hasPlan: req.tools.includes("plan") }));
  ok(req.systemText.includes("CURRENT MODE: PLAN MODE — plan first; editing is completely off the table"), "Plan prompt section sent to model");
  ok(req.systemText.includes("CURRENT MODE: PLAN MODE — plan first; editing is completely off the table. edit/write/bash are OFF; plan tool ON. Read-only research delegation is available only with Swarm; Sole disables delegation."), "Plan CURRENT MODE mention in runtime note");
  ok(req.systemText.includes('<runtime_state mode="plan" edits="off" plan_tool="on" delegation="sole"/>'), "Plan runtime_state sent to model (sole)");
  ok(!req.tools.includes("edit") && !req.tools.includes("write") && !req.tools.includes("bash") && req.tools.includes("plan"), "Plan excludes edit/write/bash and enables plan tool");

  // Switch back to Build
  await evaluate(`document.querySelector('.composer-chip-mode').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Build').click()`);
  await waitFor(async () => (await modeLabel()).includes("Build"), 5000);
  await waitFor(async () => { const e = await modeEntry(); return e?.mode === "build" && e?.active === false; }, 6000);
  const buildUi = await evaluate(`({ mode: document.querySelector('.composer-chip-mode .composer-chip-label')?.textContent, lock: Boolean(document.querySelector('.composer-chip-mode .composer-chip-lock')), oldBadge: Boolean(document.querySelector('.composer-plan-badge')), topbar: Boolean(document.querySelector('.topbar-mode')) })`);
  console.log("BUILD_UI", JSON.stringify(buildUi));
  ok(buildUi.mode === "Build" && !buildUi.lock && !buildUi.oldBadge && !buildUi.topbar, "Build clears lock indicator and TopBar status");
  await sendPrompt("CHECK_TOOLS_BUILD");
  req = mockRequests[mockRequests.length - 1];
  console.log("BUILD_REQ", JSON.stringify({ hasEdit: req.tools.includes("edit"), hasWrite: req.tools.includes("write"), hasPlan: req.tools.includes("plan") }));
  ok(req.systemText.includes("CURRENT MODE: BUILD MODE — full access"), "Build prompt section sent to model");
  ok(req.systemText.includes("CURRENT MODE: BUILD MODE — full access. edit/write/bash are ON; delegation follows CURRENT DELEGATION below; use only tools actually active."), "Build CURRENT MODE mention in runtime note");
  ok(!req.systemText.includes("delegation ON") && !req.systemText.includes("all tools available"), "Build+sole runtime note does not claim delegation ON or all tools available");
  ok(req.systemText.includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "Build prompt mentions CURRENT DELEGATION sole");
  ok(req.systemText.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="sole"/>'), "Build runtime_state sent to model");
  ok(req.tools.includes("edit") && req.tools.includes("write") && !req.tools.includes("plan"), "Build restores edit/write and hides plan tool");

  // Agent dropdown: Sole Agent -> Swarm
  await evaluate(`document.querySelector('.composer-chip-agent').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await sleep(160);
  const agentMenu = await evaluate(`(() => {
    const trigger = document.querySelector('.composer-chip-agent').getBoundingClientRect();
    const menu = document.querySelector('.chip-select-menu').getBoundingClientRect();
    return {
      head: document.querySelector('.chip-select-head')?.textContent,
      items: [...document.querySelectorAll('.chip-select-item')].map((el) => ({ label: el.querySelector('.chip-select-label')?.textContent, desc: el.querySelector('.chip-select-desc')?.textContent, checked: el.getAttribute('aria-checked') })),
      bottom: menu.bottom,
      triggerTop: trigger.top,
    };
  })()`);
  console.log("AGENT_MENU", JSON.stringify(agentMenu));
  ok(agentMenu.head === "Agent", "agent menu labeled Agent");
  ok(agentMenu.items.map((i) => i.label).join(",") === "Sole Agent,Swarm", "agent menu offers Sole Agent and Swarm");
  ok(agentMenu.items.find((i) => i.label === "Sole Agent")?.checked === "true", "Sole Agent checked initially");
  const swarmAgentOption = agentMenu.items.find((i) => i.label === "Swarm");
  ok(swarmAgentOption && swarmAgentOption.desc === "Build: mandatory delegation; Ask/Plan: optional read-only research", "Swarm agent menu description matches mandatory Build / optional read-only Ask+Plan contract");
  ok(agentMenu.items.every((i) => !/recommended, not mandatory/i.test(i.desc || "") && !/^Recommended/i.test(i.desc || "")), "agent menu descriptions drop recommended-not-mandatory copy");
  ok(agentMenu.bottom <= agentMenu.triggerTop + 1, "agent dropdown opens upward");
  await shot("/tmp/pinook-agent-dropdown.png");
  await evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Swarm').click()`);
  await waitFor(async () => (await agentLabel()).includes("Swarm"), 5000);
  await waitFor(async () => (await swarmEntry())?.active === true, 6000);
  const swarmUi = await evaluate(`({ label: document.querySelector('.composer-chip-agent .composer-chip-label')?.textContent, active: document.querySelector('.composer-chip-agent')?.classList.contains('is-active'), title: document.querySelector('.composer-chip-agent')?.getAttribute('title') || '' })`);
  console.log("SWARM_UI", JSON.stringify(swarmUi));
  ok(swarmUi.label === "Swarm" && swarmUi.active, "Swarm selected with active highlight");
  ok(swarmUi.title.includes("in Build mode delegation is mandatory") && swarmUi.title.includes("in Ask/Plan only optional read-only research delegation") && swarmUi.title.includes("Sole disables delegation"), "Swarm agent tooltip states mandatory Build, optional read-only Ask/Plan and Sole-disables contract");
  ok(!/recommended, not mandatory/i.test(swarmUi.title) && !/Recommended/i.test(swarmUi.title), "Swarm agent tooltip drops recommended-not-mandatory copy");
  await sendPrompt("CHECK_SWARM_PROMPT");
  req = mockRequests[mockRequests.length - 1];
  console.log("SWARM_REQ", JSON.stringify({ hasSole: req.systemText.includes("SOLE AGENT"), hasSwarm: req.systemText.includes("SWARM MODE — ON") }));
  ok(req.systemText.includes("SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS."), "Swarm prompt section sent to model");
  ok(req.systemText.includes("CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS."), "Swarm CURRENT DELEGATION mention in runtime note");
  ok(req.systemText.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="swarm"/>'), "Swarm runtime_state sent to model");
  ok(req.systemText.includes("YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS") && req.systemText.includes("MANDATORY FIRST ACTION RULE") && req.systemText.includes("Sole only for pure chat / tiny no-tool answers"), "Swarm prompt states mandatory delegation with tiny exception");
  ok(req.systemText.includes("MANDATORY FIRST ACTION RULE") && req.systemText.includes("tiny no-tool") && req.systemText.includes("When NOT to delegate") === false, "Swarm first-action rule lives in tool guidelines, not a duplicate section");
  ok(req.systemText.includes("self-contained") && req.systemText.includes("file:line") && req.systemText.includes("2–4 tasks typical"), "Swarm brief/verification/DAG conventions sent");
  ok(!/CURRENT MODE: SWARM MODE/.test(req.systemText) && !/actively delegate/i.test(req.systemText), "Swarm prompt has one runtime state and no forced-delegation wording");
  ok(req.tools.includes("subagent") && req.tools.includes("swarm") && req.tools.includes("swarm_control"), "Swarm request exposes subagent, swarm and swarm_control tools");
  ok(req.systemText.includes("## subagent") && req.systemText.includes("## swarm") && req.systemText.includes("## swarm_control"), "tools_catalog lists delegation and control tools in Swarm");
  ok(req.systemText.includes("Preliminary result:") && req.systemText.includes("awaiting_decision") && req.systemText.includes("900000"), "Swarm prompt carries soft-timeout/provisional protocol");

  // Switch back to Sole Agent and verify subagent tool_call is blocked
  await evaluate(`document.querySelector('.composer-chip-agent').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Sole Agent').click()`);
  await waitFor(async () => (await agentLabel()) === "Sole", 5000);
  await waitFor(async () => (await swarmEntry())?.active === false, 6000);
  const soleUi = await evaluate(`({ label: document.querySelector('.composer-chip-agent .composer-chip-label')?.textContent, title: document.querySelector('.composer-chip-agent')?.getAttribute('title') || '' })`);
  ok(soleUi.label === "Sole" && soleUi.title.includes("delegation is off") && !/recommended, not mandatory/i.test(soleUi.title), "Sole agent tooltip returns after switching back");
  const beforeSub = mockRequests.length;
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await evaluate(`(() => {
    const ta = document.querySelector('.composer-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, 'TRY_SUBAGENT');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(80);
  await key("Enter", "Enter", 13);
  await waitFor(() => mockRequests.length >= beforeSub + 1, 12000);
  await waitReady();
  await sleep(200);
  const subReq = mockRequests[mockRequests.length - 1];
  const subState = await evaluate(`(async () => {
    const groups = await window.piDesktop.swarm.list();
    const r = await window.piDesktop.rpc.command({ type: "get_messages" });
    const toolMsg = [...(r.messages || [])].reverse().find((m) => m.role === "toolResult" && m.toolName === "subagent");
    return { groups: groups.length, hasToolResult: Boolean(toolMsg), toolText: JSON.stringify(toolMsg?.content || ""), isError: Boolean(toolMsg?.isError) };
  })()`);
  console.log("SOLE_GUARD", JSON.stringify({ systemSole: subReq.systemText.includes("CURRENT MODE: SOLE AGENT — no delegation"), tools: subReq.tools, subState }));
  ok(subReq.systemText.includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "Sole CURRENT DELEGATION mention in runtime note");
  ok(!subReq.systemText.includes("CURRENT MODE: SOLE AGENT — no delegation") && !subReq.systemText.includes("When to delegate"), "Sole Agent has no duplicate delegation section");
  ok(subReq.systemText.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="sole"/>'), "Sole runtime_state sent to model");
  ok(!subReq.tools.includes("subagent") && !subReq.tools.includes("swarm") && !subReq.tools.includes("swarm_control"), "Sole request excludes delegation and control tools");
  ok(!subReq.systemText.includes("## subagent") && !subReq.systemText.includes("## swarm") && !subReq.systemText.includes("## swarm_control"), "Sole tools_catalog excludes delegation tools");
  ok(subState.groups === 0 && !subState.hasToolResult, "no delegation call or swarm group spawned in Sole Agent");

  // Outside click closes menu + F3 still toggles Plan/Build
  await evaluate(`document.querySelector('.composer-chip-mode').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await waitFor(() => evaluate(`!document.querySelector('.chip-select-menu')`), 3000);
  ok(true, "outside mousedown closes dropdown");
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', code: 'F3', bubbles: true }))`);
  await waitFor(async () => (await modeLabel()).includes("Plan"), 5000);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', code: 'F3', bubbles: true }))`);
  await waitFor(async () => (await modeLabel()).includes("Build"), 5000);
  ok(true, "F3 toggles Plan/Build mode");

  await metrics(1440, 920);
  await sleep(250);
  await shot("/tmp/pinook-mode-dropdown-final.png");
  console.log("CONSOLE", JSON.stringify(consoleEvents.slice(0, 10)));
  ok(consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error").length === 0, "no renderer errors");
} catch (error) {
  fail++;
  console.log("TEST_ERROR", error?.stack || String(error));
  console.log("LOGS", logs.join("").slice(-2000));
} finally {
  try { ws?.close(); } catch {}
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
  mock.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(fail ? `FAILED ${fail}` : "MODE_DROPDOWNS_UI_OK");
process.exit(fail ? 1 : 0);
