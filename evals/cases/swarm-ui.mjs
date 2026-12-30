delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || 9447);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "swarm-ui-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# ui\n");
execFileSync("git", ["init", "-q"], { cwd: workspace });
execFileSync("git", ["-C", workspace, "add", "-A"]);
execFileSync("git", ["-C", workspace, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init"]);

const mockRequests = [];
function chunk(payload, delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: payload.model || "mock-model", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
}
function startStream(res) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
}
function sendText(res, payload, text, usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }, delayMs = 0) {
  startStream(res);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  const complete = () => {
    if (res.destroyed || res.writableEnded) return;
    res.write(chunk(payload, { content: text }));
    res.write(chunk(payload, {}, "stop", usage));
    setTimeout(() => { if (!res.destroyed && !res.writableEnded) { res.write("data: [DONE]\n\n"); res.end(); } }, 25);
  };
  if (delayMs > 0) {
    const timer = setTimeout(() => { if (res.destroyed) return; complete(); }, delayMs);
    res.on("close", () => clearTimeout(timer));
  } else complete();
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
    const rawMessages = payload.messages || [];
    const isContextSnapshot = (m) => /<!--\s*pi-nook:context:[^>]+-->/.test(typeof m.content === "string" ? m.content : JSON.stringify(m.content || ""));
    const messages = rawMessages.filter((m) => !(m.role === "user" && isContextSnapshot(m)));
    const userTexts = messages.filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")));
    const userText = userTexts.join("\n");
    const lastUserText = userTexts[userTexts.length - 1] || "";
    const lastRole = messages[messages.length - 1]?.role || "";
    const hasTool = lastRole === "tool";
    const tools = (payload.tools || []).map((t) => t.function?.name || t.name).filter(Boolean);
    mockRequests.push({ userText: lastUserText.slice(0, 240), hasTool, tools });
    if (/SLOW_CHILD/.test(lastUserText)) {
      sendText(res, payload, "SHOULD_NOT_FINISH", { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 }, 8000);
    } else if (/CHILD_A/.test(lastUserText) || (/CHILD_A/.test(userText) && /FOCUS_ON_TESTS/.test(lastUserText))) {
      sendText(res, payload, "ALPHA_RESULT", { prompt_tokens: 80, completion_tokens: 31, total_tokens: 111 }, 1300);
    } else if (/CHILD_B/.test(lastUserText)) {
      sendText(res, payload, "BETA_RESULT", { prompt_tokens: 160, completion_tokens: 62, total_tokens: 222 }, 700);
    } else if (/Launch UI swarm/.test(lastUserText)) {
      if (!hasTool) {
        sendToolCall(res, payload, "swarm", {
          title: "E2E Mission",
          concurrency: 2,
          tasks: [
            { id: "a", role: "researcher", task: "CHILD_A" },
            { id: "b", role: "reviewer", task: "CHILD_B", dependsOn: ["a"] },
          ],
        });
      } else {
        sendText(res, payload, "MAIN_SWARM_DONE", { prompt_tokens: 300, completion_tokens: 10, total_tokens: 310 });
      }
    } else if (/Launch cancel swarm/.test(lastUserText)) {
      if (!hasTool) {
        sendToolCall(res, payload, "swarm", {
          title: "Cancel Mission",
          tasks: [{ id: "c", role: "researcher", task: "SLOW_CHILD" }],
        });
      } else {
        sendText(res, payload, "CANCEL_DONE", { prompt_tokens: 300, completion_tokens: 10, total_tokens: 310 });
      }
    } else if (/WORKTREE_WRITE/.test(lastUserText)) {
      if (!hasTool) {
        sendToolCall(res, payload, "write", { path: "worktree-marker.txt", content: "from-worktree\n" });
      } else {
        sendText(res, payload, "WORKTREE_WRITTEN", { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 });
      }
    } else if (/Launch worktree write/.test(lastUserText)) {
      if (!hasTool) {
        sendToolCall(res, payload, "swarm", {
          title: "Worktree Mission",
          tasks: [{ id: "w", role: "coder", task: "WORKTREE_WRITE" }],
        });
      } else {
        sendText(res, payload, "MAIN_WORKTREE_DONE", { prompt_tokens: 300, completion_tokens: 10, total_tokens: 310 });
      }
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
const sessionId = "22222222-2222-4222-8222-222222222222";
const workspaceSlug = `--${workspace.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
const sessionDir = path.join(agentDir, "sessions", workspaceSlug);
mkdirSync(sessionDir, { recursive: true });
const sessionPath = path.join(sessionDir, `2026-02-01T00-00-00-000Z_${sessionId}.jsonl`);
const lines = [
  { type: "session", version: 3, id: sessionId, timestamp: "2026-02-01T00:00:00.000Z", cwd: workspace },
  { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-01T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
  { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-01T00:00:00.002Z", thinkingLevel: "off" },
  { type: "message", id: "e3", parentId: "e2", timestamp: "2026-02-01T00:00:00.003Z", message: { role: "user", content: [{ type: "text", text: "hello" }], timestamp: 1769904000003 } },
  { type: "message", id: "e4", parentId: "e3", timestamp: "2026-02-01T00:00:00.004Z", message: { role: "assistant", model: "mock-model", provider: "mock", api: "openai-completions", stopReason: "stop", timestamp: 1769904000004, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, content: [{ type: "text", text: "hi" }] } },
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

let ws;
let send;
let evaluate;
let consoleEvents = [];
async function connect() {
  let target;
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
      const targets = await res.json();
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
  evaluate = async (expression, timeout = 15000) => {
    const res = await Promise.race([send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }), new Promise((_, rej) => setTimeout(() => rej(new Error("eval timeout")), timeout))]);
    if (res.exceptionDetails) throw new Error((res.exceptionDetails.text || "") + " " + (res.exceptionDetails.exception?.description || ""));
    return res.result?.value;
  };
}
async function screenshot(file) {
  const res = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(file, Buffer.from(res.data, "base64"));
}
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const setComposer = async (text) => {
  await evaluate(`(() => {
    const ta = document.querySelector('.composer-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
  })()`);
  await sleep(100);
};
const sendComposer = async () => {
  await evaluate(`document.querySelector('.composer-send-btn')?.click()`);
};
const waitReady = async (limit = 200) => {
  for (let i = 0; i < limit; i++) {
    await sleep(100);
    try {
      const st = await evaluate(`document.querySelector('.titlebar-status')?.innerText.replace(/\\s+/g, ' ').trim()`, 3000);
      if (st?.includes("Ready")) return true;
    } catch {}
  }
  return false;
};
const waitFor = async (fn, limit = 160, interval = 100) => {
  for (let i = 0; i < limit; i++) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {}
    await sleep(interval);
  }
  return null;
};

try {
  await connect();
  try { await send("Page.bringToFront"); await send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch {}
  let ready = false;
  for (let i = 0; i < 150; i++) {
    await sleep(200);
    try {
      const st = await evaluate(`({ status: document.querySelector('.titlebar-status')?.innerText || '', model: document.querySelector('.composer-chip-model')?.innerText || '', rows: document.querySelectorAll('.message-row').length })`, 4000);
      if (st.status.includes("Ready") && st.model !== "No model" && st.rows >= 2) { ready = true; break; }
    } catch {}
  }
  assert(ready, "app ready");
  await sleep(1400);

  // F6 opens Mission Control
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', code: 'F6', bubbles: true }))`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.swarm-panel'))`), 40);
  const initial = await evaluate(`({
    title: document.querySelector('.modal-title')?.innerText,
    hero: document.querySelector('.swarm-hero-title')?.innerText,
    roleCards: document.querySelectorAll('.swarm-role-card').length,
    emptyTitle: document.querySelector('.swarm-empty-title')?.innerText,
    modeText: document.querySelector('.swarm-mode-state')?.innerText,
    modeOn: document.querySelector('.swarm-mode-btn')?.classList.contains('is-on'),
    modalBodyH: Math.round(document.querySelector('.swarm-modal-body')?.getBoundingClientRect().height || 0),
  })`);
  console.log("INITIAL_MODAL:", JSON.stringify(initial));
  assert(initial.title === "Swarm" && initial.hero === "Mission Control", "swarm modal header");
  assert(initial.roleCards === 4, "4 role cards in empty state");
  assert(initial.emptyTitle === "No swarm runs yet", "empty state");
  assert(initial.modeOn === false && initial.modeText === "Off", "mode off initially");
  await sleep(320);
  await screenshot("/tmp/pinook-swarm-empty.png");

  // Toggle Swarm mode from modal
  await sleep(250);
  await evaluate(`document.querySelector('.swarm-mode-btn')?.click()`);
  const modeOn = await waitFor(() => evaluate(`document.querySelector('.swarm-mode-btn')?.classList.contains('is-on') && document.querySelector('.swarm-mode-state')?.innerText === 'On'`), 50);
  assert(modeOn, "swarm mode toggled on");
  await sleep(250);
  const entriesOn = await evaluate(`(async () => { const r = await window.piDesktop.rpc.command({ type: 'get_entries' }); return (r.entries || []).filter((e) => e.type === 'custom' && e.customType === 'swarm-mode').map((e) => e.data); })()`);
  console.log("MODE_ON_ENTRIES:", JSON.stringify(entriesOn));
  assert(entriesOn.some((e) => e?.active === true), "swarm on persisted");
  await evaluate(`document.querySelector('.modal-head .icon-btn')?.click()`);
  await sleep(200);
  assert(!(await evaluate(`Boolean(document.querySelector('.swarm-panel'))`)), "modal closed");

  // More menu + Command palette entries
  await evaluate(`document.querySelector('.topbar-more-btn')?.click()`);
  await sleep(150);
  const moreItems = await evaluate(`Array.from(document.querySelectorAll('.dropdown-menu .menu-item')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim())`);
  console.log("MORE_ITEMS:", JSON.stringify(moreItems.filter((t) => /Swarm/i.test(t))));
  assert(moreItems.some((t) => t.includes("Swarm Mission Control") && t.includes("F6")), "more menu mission control");
  assert(moreItems.some((t) => t.includes("Swarm mode") && t.includes("On")), "more menu swarm mode On");
  await screenshot("/tmp/pinook-swarm-more.png");
  await evaluate(`document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await sleep(100);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.palette-list'))`), 30);
  const palette = await evaluate(`Array.from(document.querySelectorAll('.palette-item')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim())`);
  const paletteSwarm = palette.filter((t) => /Swarm/i.test(t));
  console.log("PALETTE:", JSON.stringify(paletteSwarm));
  assert(paletteSwarm.some((t) => t.includes("Open Swarm Mission Control") && t.includes("F6")), "palette mission control");
  assert(paletteSwarm.some((t) => t.includes("Turn off Swarm mode")), "palette toggle off");
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);

  // Run a two-agent DAG swarm
  await setComposer("Launch UI swarm");
  await sendComposer();
  const runningModal = await waitFor(async () => {
    const state = await evaluate(`(() => {
      const chip = document.querySelector('.topbar-swarm');
      const groups = window.piDesktop ? null : null;
      return chip ? { text: chip.innerText.replace(/\\s+/g, ' ').trim(), title: chip.title } : null;
    })()`);
    return state;
  }, 100, 60);
  console.log("TOPBAR_SWARM:", JSON.stringify(runningModal));
  assert(runningModal && runningModal.text.includes("Swarm"), "topbar swarm status appears while running");
  // open Mission Control via topbar chip
  await sleep(300);
  await evaluate(`document.querySelector('.topbar-swarm')?.click()`);
  await sleep(300);
  const runningGroup = await waitFor(() => evaluate(`(() => {
    const g = document.querySelector('.swarm-group.status-running');
    if (!g) return null;
    return {
      title: g.querySelector('.swarm-group-title')?.innerText,
      agents: Array.from(g.querySelectorAll('.swarm-agent')).map((el) => ({
        cls: el.className,
        role: el.querySelector('.swarm-role-chip')?.innerText.trim(),
        task: el.querySelector('.swarm-agent-task')?.innerText,
        live: el.querySelector('.swarm-agent-live')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      })),
    };
  })()`), 80, 80);
  console.log("RUNNING_GROUP:", JSON.stringify(runningGroup));
  assert(runningGroup && runningGroup.title === "E2E Mission", "running group rendered live");
  assert(runningGroup.agents.length === 2, "two agents rendered");
  assert(runningGroup.agents.some((a) => a.cls.includes("status-running")), "an agent is running");
  await screenshot("/tmp/pinook-swarm-running.png");

  // Steer a running agent through the UI
  const steerVisible = await waitFor(() => evaluate(`Boolean(document.querySelector('.swarm-agent.status-running .swarm-steer-btn'))`), 40, 60);
  assert(steerVisible, "steer button on running agent");
  await evaluate(`document.querySelector('.swarm-agent.status-running .swarm-steer-btn')?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.swarm-steer-input'))`), 20, 50);
  await evaluate(`(() => {
    const input = document.querySelector('.swarm-steer-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'FOCUS_ON_TESTS');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await evaluate(`document.querySelector('.swarm-steer-send')?.click()`);
  const steerToast = await waitFor(() => evaluate(`Array.from(document.querySelectorAll('.toast')).some((el) => /Steer sent|no longer accepting|Steer failed/i.test(el.innerText))`), 50, 80);
  const toastText = await evaluate(`Array.from(document.querySelectorAll('.toast')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim())`);
  console.log("STEER_TOASTS:", JSON.stringify(toastText));
  assert(steerToast, "steer produces feedback");

  // wait for completion
  const completed = await waitFor(async () => {
    const groups = await evaluate(`window.piDesktop.swarm.list()`);
    const group = groups.find((g) => g.title === "E2E Mission");
    return group && group.status !== "running" ? group : null;
  }, 200, 120);
  console.log("COMPLETED_GROUP:", JSON.stringify(completed && { status: completed.status, tokens: completed.tokens, cost: completed.cost, agents: completed.agents.map((a) => ({ id: a.id, role: a.role, status: a.status, isolation: a.isolation, task: a.task, tokens: a.tokens.total, output: a.output.slice(0, 60), effectiveCwd: a.effectiveCwd })) }));
  assert(completed && completed.status === "completed", "swarm completed");
  assert(completed.agents.length === 2 && completed.agents.every((a) => a.status === "completed"), "both agents completed");
  assert(completed.agents[0].output.includes("ALPHA_RESULT") && completed.agents[1].output.includes("BETA_RESULT"), "agent outputs");
  assert(completed.agents[0].role === "researcher" && completed.agents[0].isolation === "readonly", "researcher readonly");
  assert(completed.agents[1].role === "reviewer" && completed.agents[1].isolation === "readonly", "reviewer readonly");
  assert(completed.agents[0].tokens.total >= 111 && completed.agents[1].tokens.total >= 222, "agent token usage");

  const readyAfter = await waitReady(300);
  assert(readyAfter, "main settled");
  await sleep(700);
  const chipAfter = await evaluate(`Boolean(document.querySelector('.topbar-swarm'))`);
  assert(chipAfter === false, "topbar swarm chip hides after completion");
  if (typeof screenshot === "function" && (await evaluate(`Boolean(document.querySelector('.swarm-panel'))`))) {
    await screenshot("/tmp/pinook-swarm-completed.png");
  }

  // UI completed state, expand agent
  const uiCompleted = await evaluate(`(() => {
    const g = document.querySelector('.swarm-group');
    return {
      exists: Boolean(g),
      cls: g?.className,
      title: g?.querySelector('.swarm-group-title')?.innerText,
      metric: g?.querySelector('.swarm-group-metrics')?.innerText.replace(/\\s+/g, ' ').trim(),
      isCurrent: Boolean(g?.querySelector('.swarm-current-tag')),
      agents: Array.from(g?.querySelectorAll('.swarm-agent') || []).map((el) => el.className),
    };
  })()`);
  console.log("UI_COMPLETED:", JSON.stringify(uiCompleted));
  assert(uiCompleted.exists && uiCompleted.cls.includes("status-completed"), "group UI completed");
  assert(uiCompleted.isCurrent, "current chat tag");
  await evaluate(`document.querySelectorAll('.swarm-agent-toggle')[0]?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.swarm-agent-output'))`), 20, 50);
  const expanded = await evaluate(`({
    output: document.querySelector('.swarm-agent-output')?.innerText,
    details: document.querySelector('.swarm-agent-details')?.innerText.replace(/\\s+/g, ' ').trim(),
    actions: document.querySelector('.swarm-agent-actions')?.innerText.replace(/\\s+/g, ' ').trim(),
  })`);
  console.log("AGENT_EXPANDED:", JSON.stringify(expanded));
  assert(expanded.output.includes("ALPHA_RESULT"), "agent output in expanded row");
  assert(expanded.details.includes("readonly") && expanded.details.includes("read, grep, find, ls"), "agent details isolation/tools");
  await screenshot("/tmp/pinook-swarm-completed.png");
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(250);

  // Chat tool card
  const chat = await evaluate(`({
    lastAssistant: Array.from(document.querySelectorAll('.message-assistant')).pop()?.innerText.slice(0, 200) || '',
    cards: Array.from(document.querySelectorAll('.tool-card')).map((el) => ({
      cls: el.className,
      summary: el.querySelector('.tool-summary')?.innerText || '',
      preview: el.querySelector('.swarm-tool-preview')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      lines: el.querySelectorAll('.swarm-tool-agent-line').length,
    })),
  })`);
  console.log("CHAT_CARD:", JSON.stringify(chat));
  assert(chat.lastAssistant.includes("MAIN_SWARM_DONE"), "main final text");
  const swarmCard = chat.cards.find((c) => c.summary.includes("E2E Mission") || c.preview.includes("researcher"));
  assert(swarmCard, "swarm tool card in chat");
  assert(swarmCard.lines === 2, "swarm card preview has 2 agent lines");
  await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.tool-card')).find((el) => (el.querySelector('.swarm-tool-preview') || el.querySelector('.swarm-tool-body')));
    card?.querySelector('.tool-card-toggle')?.click();
  })()`);
  const cardBody = await waitFor(() => evaluate(`(() => {
    const body = document.querySelector('.swarm-tool-body');
    if (!body) return null;
    return {
      text: body.innerText.replace(/\\s+/g, ' ').slice(0, 2500),
      agents: body.querySelectorAll('.swarm-tool-agent').length,
      outputs: Array.from(body.querySelectorAll('.swarm-tool-agent-output')).map((el) => el.innerText),
      hasOpen: Boolean(body.querySelector('.swarm-tool-open')),
    };
  })()`), 30, 60);
  console.log("CARD_BODY:", JSON.stringify(cardBody));
  assert(cardBody && cardBody.agents === 2 && cardBody.hasOpen, "swarm tool body");
  assert(cardBody.text.includes("CHILD_A") && cardBody.text.includes("CHILD_B"), "swarm tool body tasks");
  assert(cardBody.outputs.some((o) => o.includes("ALPHA_RESULT")) && cardBody.outputs.some((o) => o.includes("BETA_RESULT")), "tool card outputs");
  await screenshot("/tmp/pinook-swarm-tool-card.png");
  await evaluate(`document.querySelector('.swarm-tool-open')?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.swarm-panel'))`), 30, 60);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);

  // Cancel a running swarm from Mission Control
  await setComposer("Launch cancel swarm");
  await sendComposer();
  await waitFor(async () => {
    const groups = await evaluate(`window.piDesktop.swarm.list()`);
    return groups.some((g) => g.title === "Cancel Mission" && g.status === "running");
  }, 120, 80);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', bubbles: true }))`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.swarm-group.status-running .swarm-danger-btn'))`), 50, 80);
  await evaluate(`(() => {
    const group = Array.from(document.querySelectorAll('.swarm-group')).find((el) => el.querySelector('.swarm-group-title')?.innerText === 'Cancel Mission');
    group?.querySelector('.swarm-group-side .swarm-danger-btn')?.click();
  })()`);
  const cancelled = await waitFor(async () => {
    const groups = await evaluate(`window.piDesktop.swarm.list()`);
    const group = groups.find((g) => g.title === "Cancel Mission");
    return group && group.status !== "running" ? group : null;
  }, 120, 100);
  console.log("CANCELLED_GROUP:", JSON.stringify(cancelled && { status: cancelled.status, error: cancelled.error, agents: cancelled.agents.map((a) => ({ status: a.status, error: a.error })) }));
  assert(cancelled && cancelled.status === "cancelled", "group cancelled from UI");
  assert(cancelled.agents.every((a) => a.status === "cancelled"), "agent cancelled from UI");
  const cancelReady = await waitReady(250);
  assert(cancelReady, "main settled after cancel");

  // Worktree review / apply / discard UI with a coder subagent
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);
  await setComposer("Launch worktree write");
  await sendComposer();
  const wtGroup = await waitFor(async () => {
    const groups = await evaluate(`window.piDesktop.swarm.list()`);
    const group = groups.find((g) => g.title === "Worktree Mission");
    return group && group.status === "completed" ? group : null;
  }, 160, 100);
  assert(wtGroup, "worktree mission completed");
  const wtAgent = wtGroup.agents[0];
  console.log("WT_AGENT:", JSON.stringify({ status: wtAgent.status, isolation: wtAgent.isolation, changed: wtAgent.changedFiles, available: wtAgent.worktreeAvailable, path: wtAgent.worktreePath }));
  assert(wtAgent.isolation === "worktree" && wtAgent.changedFiles.includes("worktree-marker.txt"), "coder wrote file in isolated worktree");
  assert(wtAgent.worktreeAvailable === true && wtAgent.worktreePath && existsSync(wtAgent.worktreePath), "changed worktree retained for review");
  assert(!existsSync(path.join(workspace, "worktree-marker.txt")), "main workspace untouched before Apply");
  const wtMainReady = await waitReady(200);
  assert(wtMainReady, "main settled after worktree swarm");

  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', code: 'F6', bubbles: true }))`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.swarm-panel'))`), 50);
  const openedWt = await waitFor(() => evaluate(`(() => {
    const group = Array.from(document.querySelectorAll('.swarm-group')).find((el) => el.querySelector('.swarm-group-title')?.innerText === 'Worktree Mission');
    if (!group) return null;
    const agent = group.querySelector('.swarm-agent');
    if (!agent) return null;
    if (!agent.classList.contains('is-open')) {
      agent.querySelector('.swarm-agent-toggle')?.click();
      return null;
    }
    return { expanded: true, hasReview: Boolean(agent.querySelector('.swarm-review-btn')), hasApply: Boolean(agent.querySelector('.swarm-apply-btn')), hasDiscard: Boolean(agent.querySelector('.swarm-discard-btn')), text: agent.innerText.replace(/\s+/g, ' ').slice(0, 300) };
  })()`), 60, 100);
  assert(openedWt && openedWt.hasReview && openedWt.hasApply && openedWt.hasDiscard, "worktree agent exposes Review/Apply/Discard: " + JSON.stringify(openedWt));
  await evaluate(`(() => {
    const group = Array.from(document.querySelectorAll('.swarm-group')).find((el) => el.querySelector('.swarm-group-title')?.innerText === 'Worktree Mission');
    group?.querySelector('.swarm-review-btn')?.click();
  })()`);
  const review = await waitFor(() => evaluate(`(() => {
    const review = document.querySelector('.swarm-review');
    if (!review) return null;
    const diff = review.querySelector('.swarm-review-diff')?.innerText || '';
    return diff.includes('worktree-marker.txt') || diff.includes('from-worktree') ? { diff: diff.replace(/\s+/g, ' ').slice(0, 240), files: review.querySelectorAll('.swarm-review-file').length, action: review.querySelector('.swarm-review-actions .btn-primary')?.innerText || '' } : null;
  })()`), 80, 100);
  console.log("REVIEW:", JSON.stringify(review));
  assert(review && review.files === 1 && /Apply/i.test(review.action), "review panel renders diff and apply action");
  await screenshot("/tmp/pinook-swarm-review.png");
  await evaluate(`document.querySelector('.swarm-review-actions .btn-primary')?.click()`);
  const appliedState = await waitFor(async () => {
    const groups = await evaluate(`window.piDesktop.swarm.list()`);
    const group = groups.find((g) => g.title === "Worktree Mission");
    const agent = group?.agents?.[0];
    return agent && agent.applied === true ? agent : null;
  }, 120, 100);
  assert(appliedState && appliedState.appliedFiles.includes("worktree-marker.txt"), "Apply updated worktree agent state");
  assert(readFileSync(path.join(workspace, "worktree-marker.txt"), "utf8") === "from-worktree\n", "Apply copied worktree file into main workspace");
  const cpList = await evaluate(`window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} })`);
  console.log("APPLY_CHECKPOINTS:", JSON.stringify(cpList.map((c) => ({ label: c.label, tool: c.toolName }))));
  assert(cpList.some((cp) => cp.toolName === "swarm-apply" && /Safety snapshot before applying/i.test(cp.label)), "Apply created safety checkpoint");
  await evaluate(`document.querySelector('.swarm-discard-btn')?.click()`);
  const discardedState = await waitFor(async () => {
    const groups = await evaluate(`window.piDesktop.swarm.list()`);
    const group = groups.find((g) => g.title === "Worktree Mission");
    const agent = group?.agents?.[0];
    return agent && agent.discarded === true ? agent : null;
  }, 120, 100);
  assert(discardedState && discardedState.worktreeAvailable === false, "Discard updated agent state");
  assert(!existsSync(wtAgent.worktreePath), "Discard removed worktree directory");
  assert(readFileSync(path.join(workspace, "worktree-marker.txt"), "utf8") === "from-worktree\n", "Discard leaves applied workspace file intact");

  // Toggle Swarm mode off through More menu
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);
  await evaluate(`document.querySelector('.topbar-more-btn')?.click()`);
  await sleep(150);
  await evaluate(`(() => {
    const item = Array.from(document.querySelectorAll('.dropdown-menu .menu-item')).find((el) => /Swarm mode/i.test(el.innerText));
    item?.click();
  })()`);
  await sleep(400);
  const entriesOff = await evaluate(`(async () => { const r = await window.piDesktop.rpc.command({ type: 'get_entries' }); return (r.entries || []).filter((e) => e.type === 'custom' && e.customType === 'swarm-mode').map((e) => e.data); })()`);
  console.log("MODE_OFF_ENTRIES:", JSON.stringify(entriesOff));
  assert(entriesOff.some((e) => e?.active === false), "swarm off persisted");
  const branch = await evaluate(`window.piDesktop.sessions.branchState(${JSON.stringify(sessionPath)})`);
  console.log("BRANCH_STATE:", JSON.stringify({ swarmActive: branch?.swarmActive }));
  assert(branch && branch.swarmActive === false, "branch state exposes swarm mode");

  const sessions = await evaluate(`window.piDesktop.sessions.list()`);
  assert(sessions.length === 1 && sessions[0].path === sessionPath, "swarm sessions hidden from sidebar list");

  const errors = consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  console.log("CONSOLE_ERRORS:", JSON.stringify(errors.slice(0, 6)));
  assert(errors.length === 0, "console clean");
  console.log("MOCK_REQUESTS_COUNT:", mockRequests.length, "TOOLS_HAS_SUBAGENT:", mockRequests.some((r) => r.tools.includes("subagent")), "TOOLS_HAS_SWARM:", mockRequests.some((r) => r.tools.includes("swarm")));
  console.log("UI_E2E_OK");
} catch (error) {
  console.error("UI_E2E_FAIL:", error instanceof Error ? error.stack : String(error));
  console.error("LOGS_TAIL:", logs.join("").slice(-3000));
  try { if (typeof screenshot === "function") await screenshot("/tmp/pinook-swarm-fail.png"); } catch {}
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  try { process.kill(-child.pid, "SIGTERM"); } catch {}
  await sleep(600);
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
  try { mock.closeAllConnections?.(); mock.close(); } catch {}
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}
