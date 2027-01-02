delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { findFreePort, reloadAndWaitReady } from "../lib/index.mjs";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.PI_NOOK_EVAL_CDP_PORT || process.env.CDP_PORT || 0) || (await findFreePort());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-compact-settings-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# fixture\n");

let releaseCompaction = false;
let compactionInFlight = false;
let holdStream = false;
let releaseStream = false;
const compactionRequests = [];
const mockRequests = [];

function chunk(payload, delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: payload.model || "mock-model", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
}
function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === "string" ? part : part.text || "")).join("\n");
  return "";
}
const mock = http.createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }, { id: "mock-pro", object: "model" }] }));
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    let payload = {};
    try { payload = JSON.parse(body); } catch {}
    const messages = payload.messages || [];
    const allText = messages.map((m) => contentText(m.content)).join("\n");
    const systemText = messages.filter((m) => m.role === "system").map((m) => contentText(m.content)).join("\n");
    const isCompaction = /conversation to summarize|conversation messages to incorporate/i.test(allText);
    const isHeldStream = !isCompaction && /HOLD_STREAM/.test(allText);
    const record = {
      model: payload.model || null,
      reasoningEffort: payload.reasoning_effort ?? payload.reasoning?.effort ?? null,
      systemText,
      allText,
      tools: (payload.tools || []).map((t) => t.function?.name || t.name).filter(Boolean),
      isCompaction,
    };
    if (isCompaction) {
      compactionInFlight = true;
      compactionRequests.push(record);
      const started = Date.now();
      while (!releaseCompaction && Date.now() - started < 25000) await sleep(25);
    } else {
      mockRequests.push(record);
      if (holdStream && /HOLD_STREAM/.test(allText)) {
        const started = Date.now();
        while (!releaseStream && Date.now() - started < 20000) await sleep(25);
      }
    }
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.flushHeaders();
    res.socket?.setNoDelay(true);
    res.write(chunk(payload, { role: "assistant", content: "" }));
    res.write(chunk(payload, { content: isCompaction ? "## Goal\n- SUMMARY_OK\n" : "MOCK_REPLY" }));
    res.write(chunk(payload, {}, "stop", {
      prompt_tokens: isCompaction ? 60 : isHeldStream ? 900000 : 120,
      completion_tokens: isCompaction ? 12 : isHeldStream ? 1000 : 20,
      total_tokens: isCompaction ? 72 : isHeldStream ? 901000 : 140,
    }));
    setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) {
        res.write("data: [DONE]\n\n");
        res.end();
      }
      if (isCompaction) compactionInFlight = false;
    }, 25);
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({
  providers: {
    mock: {
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: "mock-key",
      api: "openai-completions",
      authHeader: true,
      models: [
        { id: "mock-model", name: "Mock Model", input: ["text"], contextWindow: 1048576, maxTokens: 32768, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
        { id: "mock-pro", name: "Mock Pro", input: ["text"], contextWindow: 1048576, maxTokens: 32768, reasoning: true, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      ],
    },
  },
}, null, 2));
const settingsPath = path.join(agentDir, "settings.json");
writeFileSync(settingsPath, JSON.stringify({
  defaultProvider: "mock",
  defaultModel: "mock-model",
  defaultThinkingLevel: "off",
  packages: [],
  customFlag: "keep-me",
  compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 10 },
}, null, 2));
writeFileSync(path.join(agentDir, "auth.json"), "{}");
const sessionId = "55555555-5555-4555-8555-555555555555";
const workspaceSlug = `--${workspace.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
const sessionDir = path.join(agentDir, "sessions", workspaceSlug);
mkdirSync(sessionDir, { recursive: true });
const sessionPath = path.join(sessionDir, `2026-02-01T00-00-00-000Z_${sessionId}.jsonl`);
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const lines = [
  { type: "session", version: 3, id: sessionId, timestamp: "2026-02-01T00:00:00.000Z", cwd: workspace },
  { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-01T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
  { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-01T00:00:00.002Z", thinkingLevel: "off" },
  { type: "message", id: "e3", parentId: "e2", timestamp: "2026-02-01T00:00:00.003Z", message: { role: "user", content: [{ type: "text", text: "OLD_USER_MARKER " + "context ".repeat(80) }], timestamp: 1769904000003 } },
  { type: "message", id: "e4", parentId: "e3", timestamp: "2026-02-01T00:00:00.004Z", message: { role: "assistant", model: "mock-model", provider: "mock", api: "openai-completions", stopReason: "stop", timestamp: 1769904000004, usage: { input: 200, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 300, cost }, content: [{ type: "text", text: "OLD_ASSISTANT_MARKER " + "answer ".repeat(80) }] } },
  { type: "message", id: "e5", parentId: "e4", timestamp: "2026-02-01T00:00:00.005Z", message: { role: "user", content: [{ type: "text", text: "RECENT_USER_MARKER hello" }], timestamp: 1769904000005 } },
  { type: "message", id: "e6", parentId: "e5", timestamp: "2026-02-01T00:00:00.006Z", message: { role: "assistant", model: "mock-model", provider: "mock", api: "openai-completions", stopReason: "stop", timestamp: 1769904000006, usage: { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost }, content: [{ type: "text", text: "RECENT_ASSISTANT_MARKER hi" }] } },
];
writeFileSync(sessionPath, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
writeFileSync(path.join(xdg, "pi-nook", "prefs.json"), JSON.stringify({ windowBounds: { x: 20, y: 20, width: 1440, height: 920, maximized: false }, lastSessionPath: sessionPath, lastWorkspace: workspace, recentWorkspaces: [workspace] }, null, 2));

const env = { ...process.env };
for (const key of ["ELECTRON_RUN_AS_NODE", "PI_CODING_AGENT", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_MODEL", "PI_PROVIDER", "PI_REASONING_LEVEL", "PI_SESSION_FILE", "PI_SESSION_ID", "PI_NOOK_AGENT_DIR", "PI_NOOK_CONFIG_DIR", "PI_NOOK_SESSION_DIR", "PI_NOOK_EXTERNAL_PI", "PI_DESKTOP_PI_BINARY", "PI_NOOK_EVAL_CDP_PORT", "CDP_PORT", "NODE_OPTIONS"]) delete env[key];
env.XDG_CONFIG_HOME = xdg;
env.PI_NOOK_LEGACY_AGENT_DIR = path.join(tmp, "no-legacy");
env.PI_NOOK_SMOKE_CLEAN = "1";

const logs = [];
const child = spawn(path.join(root, "node_modules", ".bin", "electron"), [".", "--no-sandbox", `--remote-debugging-port=${cdpPort}`, "--disable-features=WaylandWindowDecorations", `--user-data-dir=${profile}`, "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"], { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
child.stdout.on("data", (d) => logs.push(d.toString()));
child.stderr.on("data", (d) => logs.push(d.toString()));

const pidDir = process.env.PI_NOOK_EVAL_PID_DIR;
let pidRegistryFile = null;
if (pidDir && child.pid) {
  let tmpPidFile = null;
  try {
    mkdirSync(pidDir, { recursive: true });
    const file = path.join(pidDir, `electron-${child.pid}.json`);
    tmpPidFile = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPidFile, `${JSON.stringify({ pid: child.pid, cdpPort, startedAt: new Date().toISOString(), ppid: process.pid })}\n`, { mode: 0o600 });
    renameSync(tmpPidFile, file);
    tmpPidFile = null;
    pidRegistryFile = file;
  } catch {
    if (tmpPidFile) { try { rmSync(tmpPidFile, { force: true }); } catch {} }
  }
}
const removePidFile = () => {
  if (!pidRegistryFile) return;
  const file = pidRegistryFile;
  pidRegistryFile = null;
  try { rmSync(file, { force: true }); } catch {}
};
child.once("exit", removePidFile);
child.once("error", removePidFile);

let ws, send, evaluate, wsClosed = false;
const reloadApp = {
  send: (...args) => send(...args),
  evaluate: (...args) => evaluate(...args),
  logs: () => logs.join(""),
  isClosed: () => wsClosed,
};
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
  ws.addEventListener("close", () => {
    wsClosed = true;
    for (const [id, entry] of pending) {
      pending.delete(id);
      try { entry.reject(new Error("CDP connection closed")); } catch {}
    }
  });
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
  send = (method, params = {}, timeoutMs = 0) => new Promise((resolve, reject) => {
    const id = nextId++;
    let timer = null;
    const entry = {
      resolve: (value) => { if (timer) { clearTimeout(timer); timer = null; } resolve(value); },
      reject: (error) => { if (timer) { clearTimeout(timer); timer = null; } reject(error); },
    };
    pending.set(id, entry);
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        entry.reject(new Error("eval timeout"));
      }, timeoutMs);
    }
    try { ws.send(JSON.stringify({ id, method, params })); } catch (error) { if (pending.delete(id)) entry.reject(error); }
  });
  await send("Runtime.enable"); await send("Page.enable"); await send("Log.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  evaluate = async (expression, timeout = 15000) => {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeout);
    if (res.exceptionDetails) throw new Error((res.exceptionDetails.text || "") + " " + (res.exceptionDetails.exception?.description || ""));
    return res.result?.value;
  };
}
async function key(key, code, keyCode) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
}
async function waitFor(fn, timeout = 12000) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(120);
  }
  throw new Error(`waitFor timeout${lastError ? `: ${lastError.message}` : ""}`);
}
const readDisk = () => JSON.parse(readFileSync(settingsPath, "utf8"));
const sessionLines = () => readFileSync(sessionPath, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const customEntries = (type) => sessionLines().filter((e) => e.type === "custom" && e.customType === type);
let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log("FAIL", msg); } else console.log("OK", msg); };

try {
  await connect();
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await send("Page.bringToFront");
  await waitFor(() => evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model'); })()`), 30000);
  await sleep(1300);

  // Compact must be disabled while a run is streaming (Pi compact() aborts active runs).
  holdStream = true;
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "HOLD_STREAM" });
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.composer-stop-btn'))`), 8000);
  await waitFor(() => Promise.resolve(mockRequests.some((r) => r.allText.includes("HOLD_STREAM"))), 8000);
  const busyCompact = await evaluate(`({
    inlineDisabled: document.querySelector('.composer-chip-compact')?.disabled,
    inlineAria: document.querySelector('.composer-chip-compact')?.getAttribute('aria-label'),
    inlineBusy: document.querySelector('.composer-chip-compact')?.getAttribute('aria-busy'),
    inlineTitle: document.querySelector('.composer-chip-compact')?.getAttribute('title') || '',
  })`);
  console.log("BUSY_COMPACT", JSON.stringify(busyCompact));
  ok(
    busyCompact.inlineDisabled === true &&
      busyCompact.inlineAria === "Compact context" &&
      busyCompact.inlineBusy !== "true" &&
      /stop|finish|current run/i.test(busyCompact.inlineTitle),
    "inline Compact is disabled while a run is streaming",
  );
  await evaluate(`document.querySelector('.composer-chip-icon').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.more-menu-wrap .dropdown-menu'))`), 3000);
  const busyMenu = await evaluate(`(() => {
    const menu = document.querySelector('.more-menu-wrap .dropdown-menu');
    const item = menu?.querySelector('.menu-item[aria-label="Compact context"]');
    return { disabled: Boolean(item?.disabled), title: item?.title || '', busy: item?.getAttribute('aria-busy') };
  })()`);
  console.log("BUSY_MORE_COMPACT", JSON.stringify(busyMenu));
  ok(busyMenu.disabled && busyMenu.busy !== "true" && /stop|finish|current run/i.test(busyMenu.title), "More menu Compact is disabled while a run is streaming");
  await evaluate(`document.querySelector('.composer-chip-icon').click()`);
  await waitFor(() => evaluate(`!document.querySelector('.more-menu-wrap .dropdown-menu')`), 3000);
  await evaluate(`document.querySelector('.composer-chip-compact')?.click()`);
  await sleep(150);
  ok(compactionRequests.length === 0, "no compaction request while a run is streaming");
  releaseStream = true;
  await waitFor(() => evaluate(`!document.querySelector('.composer-stop-btn')`), 12000);
  await waitFor(() => evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 12000);
  await sleep(200);
  holdStream = false;

  // More menu exposes both Compact context and Reload app while idle.
  await evaluate(`document.querySelector('.composer-chip-icon').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.more-menu-wrap .dropdown-menu'))`), 3000);
  const idleMore = await evaluate(`(() => {
    const menu = document.querySelector('.more-menu-wrap .dropdown-menu');
    const compact = menu?.querySelector('.menu-item[aria-label="Compact context"]');
    const reload = [...(menu?.querySelectorAll('.menu-item') || [])].find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === 'Reload app');
    return {
      compact: Boolean(compact),
      compactDisabled: Boolean(compact?.disabled),
      compactBusy: compact?.getAttribute('aria-busy'),
      compactLabel: compact?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      reload: Boolean(reload),
      reloadRole: reload?.getAttribute('role'),
      reloadDisabled: Boolean(reload?.disabled),
    };
  })()`);
  console.log("IDLE_MORE_MENU", JSON.stringify(idleMore));
  ok(idleMore.compact && !idleMore.compactDisabled && !idleMore.compactBusy && idleMore.compactLabel === "Compact context", "More menu exposes enabled Compact context when idle");
  ok(idleMore.reload && idleMore.reloadRole === "menuitem" && !idleMore.reloadDisabled, "More menu exposes Reload app when idle");

  // Start manual compaction; mock holds the summary request so we can edit agent settings mid-flight.
  await evaluate(`document.querySelector('.more-menu-wrap .menu-item[aria-label="Compact context"]')?.click()`);
  await waitFor(() => evaluate(`document.querySelector('.composer')?.classList.contains('is-compacting')`), 5000);
  await waitFor(() => evaluate(`!document.querySelector('.more-menu-wrap .dropdown-menu')`), 3000);
  await waitFor(() => Promise.resolve(compactionRequests.length > 0), 8000);
  const compactionStart = compactionRequests[0];
  console.log("COMPACTION_START", JSON.stringify({ model: compactionStart.model, hasOld: compactionStart.allText.includes("OLD_USER_MARKER"), hasRecent: compactionStart.allText.includes("RECENT_USER_MARKER") }));
  ok(compactionStart.model === "mock-model", "compaction starts on the old model snapshot");
  ok(compactionStart.allText.includes("OLD_USER_MARKER"), "compaction summarizes old history");

  // Reload the renderer while compaction is in flight: hydration must restore
  // compacting state from Pi get_state.isCompacting and the deferred settings snapshot.
  await reloadAndWaitReady(reloadApp, 20000, { allowBusy: true });
  await waitFor(() => evaluate(`Boolean(document.querySelector('.composer')?.classList.contains('is-compacting'))`), 20000);
  await waitFor(() => evaluate(`(document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model')`), 8000);
  await sleep(200);

  const controls = await evaluate(`({
    modeDisabled: document.querySelector('.composer-chip-mode')?.disabled,
    agentDisabled: document.querySelector('.composer-chip-agent')?.disabled,
    modelDisabled: document.querySelector('.composer-chip-model')?.disabled,
    thinkingDisabled: document.querySelector('.composer-chip-thinking')?.disabled,
    contextCompacting: document.querySelector('.composer-chip-context')?.classList.contains('is-compacting'),
    contextBusy: document.querySelector('.composer-chip-context')?.getAttribute('aria-busy'),
    contextRingSpinner: Boolean(document.querySelector('.composer-chip-context .context-ring .spinner')),
    contextAria: document.querySelector('.composer-chip-context')?.getAttribute('aria-label'),
    compactActionDisabled: document.querySelector('.composer-chip-compact')?.disabled,
    compactActionBusy: document.querySelector('.composer-chip-compact')?.getAttribute('aria-busy'),
    compactActionSpinner: Boolean(document.querySelector('.composer-chip-compact .spinner')),
    compactActionAria: document.querySelector('.composer-chip-compact')?.getAttribute('aria-label'),
    reloadAction: Boolean(document.querySelector('.composer-chip-reload')),
    reloadActionDisabled: document.querySelector('.composer-chip-reload')?.disabled,
    modeTitle: document.querySelector('.composer-chip-mode')?.getAttribute('title') || '',
    modelTitle: document.querySelector('.composer-chip-model')?.getAttribute('title') || '',
    thinkingTitle: document.querySelector('.composer-chip-thinking')?.getAttribute('title') || '',
  })`);
  console.log("CONTROLS_DURING", JSON.stringify(controls));
  ok(!controls.modeDisabled && !controls.agentDisabled && !controls.modelDisabled && !controls.thinkingDisabled, "agent settings remain enabled during compaction");
  ok(controls.contextCompacting && controls.contextBusy === "true" && controls.contextRingSpinner && controls.contextAria === "Compacting context", "context ring shows quiet compacting indicator");
  ok(controls.compactActionDisabled && controls.compactActionBusy === "true" && controls.compactActionSpinner && controls.compactActionAria === "Compacting context", "inline Compact context action shows busy spinner while compacting");
  ok(controls.reloadAction && !controls.reloadActionDisabled, "inline Reload app action stays available during compaction");
  await evaluate(`document.querySelector('.composer-chip-icon').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.more-menu-wrap .dropdown-menu'))`), 3000);
  const compactItem = await evaluate(`(() => {
    const menu = document.querySelector('.more-menu-wrap .dropdown-menu');
    const item = menu?.querySelector('.menu-item[aria-label="Compacting context"], .menu-item[aria-label="Compact context"]');
    const reload = [...(menu?.querySelectorAll('.menu-item') || [])].find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === 'Reload app');
    return {
      disabled: Boolean(item?.disabled),
      busy: item?.getAttribute('aria-busy'),
      label: item?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      reload: Boolean(reload),
      reloadRole: reload?.getAttribute('role'),
      reloadDisabled: Boolean(reload?.disabled),
    };
  })()`);
  console.log("COMPACT_ITEM", JSON.stringify(compactItem));
  ok(compactItem.disabled && compactItem.busy === "true" && compactItem.label.includes("Compacting context"), "More menu compact action stays busy/disabled");
  ok(compactItem.reload && compactItem.reloadRole === "menuitem" && !compactItem.reloadDisabled, "More menu keeps Reload app available during compaction");
  // Clicking Reload app during compaction asks confirmation (mocked to cancel) and must not relaunch the eval app.
  await evaluate(`(() => { window.__reloadConfirmCount = 0; window.__origConfirm = window.confirm; window.confirm = () => { window.__reloadConfirmCount += 1; return false; }; })()`);
  await evaluate(`[...document.querySelectorAll('.more-menu-wrap .menu-item')].find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === 'Reload app')?.click()`);
  await waitFor(() => evaluate(`!document.querySelector('.more-menu-wrap .dropdown-menu')`), 3000);
  await sleep(150);
  const reloadDuringCompaction = await evaluate(`(() => {
    const result = { confirms: window.__reloadConfirmCount, alive: Boolean(document.querySelector('.composer')), compacting: document.querySelector('.composer')?.classList.contains('is-compacting') };
    window.confirm = window.__origConfirm;
    delete window.__origConfirm;
    return result;
  })()`);
  console.log("RELOAD_CONFIRM", JSON.stringify(reloadDuringCompaction));
  ok(reloadDuringCompaction.confirms === 1 && reloadDuringCompaction.alive && reloadDuringCompaction.compacting, "Reload app confirms during compaction and does not relaunch eval app");
  // Inline Reload app action uses the same store confirmation path.
  await evaluate(`(() => { window.__reloadConfirmCount = 0; window.__origConfirm = window.confirm; window.confirm = () => { window.__reloadConfirmCount += 1; return false; }; })()`);
  await evaluate(`document.querySelector('.composer-chip-reload')?.click()`);
  await sleep(150);
  const inlineReloadDuringCompaction = await evaluate(`(() => {
    const result = { confirms: window.__reloadConfirmCount, alive: Boolean(document.querySelector('.composer')), compacting: document.querySelector('.composer')?.classList.contains('is-compacting') };
    window.confirm = window.__origConfirm;
    delete window.__origConfirm;
    return result;
  })()`);
  console.log("INLINE_RELOAD_CONFIRM", JSON.stringify(inlineReloadDuringCompaction));
  ok(inlineReloadDuringCompaction.confirms === 1 && inlineReloadDuringCompaction.alive && inlineReloadDuringCompaction.compacting, "inline Reload app confirms during compaction and does not relaunch eval app");
  if (await evaluate(`Boolean(document.querySelector('.more-menu-wrap .dropdown-menu'))`)) {
    await key("Escape", "Escape", 27);
    await waitFor(() => evaluate(`!document.querySelector('.more-menu-wrap .dropdown-menu')`), 3000);
  }
  ok(controls.modeTitle.includes("applies after compaction") && controls.modelTitle.includes("applies after compaction") && controls.thinkingTitle.includes("applies after compaction"), "controls explain deferred application");

  // 1. Change Mode -> Ask during compaction (must not hit Pi yet).
  await evaluate(`document.querySelector('.composer-chip-mode').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Ask').click()`);
  await waitFor(async () => (await evaluate(`document.querySelector('.composer-chip-mode .composer-chip-label')?.textContent || ''`)) === "Ask", 4000);
  ok((await customEntries("plan-mode")).every((e) => e.data?.mode !== "ask"), "mode change deferred while compaction is running");
  ok(compactionInFlight, "compaction still running after mode change");

  // 2. Change Agent -> Swarm during compaction.
  await evaluate(`document.querySelector('.composer-chip-agent').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Swarm').click()`);
  await waitFor(async () => (await evaluate(`document.querySelector('.composer-chip-agent .composer-chip-label')?.textContent || ''`)) === "Swarm", 4000);
  ok(!customEntries("swarm-mode").some((e) => e.data?.active === true), "swarm mode change deferred while compaction is running");
  ok(compactionInFlight, "compaction still running after agent change");

  // 3. Change Model -> mock-pro during compaction.
  await evaluate(`document.querySelector('.composer-chip-model').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('.model-option').length >= 2`), 4000);
  await evaluate(`[...document.querySelectorAll('.model-option')].find((el) => el.querySelector('.model-option-id')?.textContent === 'mock-pro').click()`);
  await waitFor(async () => (await evaluate(`document.querySelector('.composer-chip-model')?.textContent || ''`)).includes("mock-pro"), 4000);
  ok(sessionLines().filter((e) => e.type === "model_change").every((e) => e.modelId !== "mock-pro"), "model change deferred while compaction is running");
  ok(compactionInFlight, "compaction still running after model change");

  // 4. Change Reasoning -> high during compaction.
  await evaluate(`document.querySelector('.composer-chip-thinking').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('.thinking-option').length > 1`), 4000);
  const thinkingOptions = await evaluate(`[...document.querySelectorAll('.thinking-option .thinking-option-name')].map((el) => el.textContent)`);
  console.log("THINKING_OPTIONS", JSON.stringify(thinkingOptions));
  ok(thinkingOptions.includes("high"), "reasoning options follow the optimistically selected model");
  await evaluate(`[...document.querySelectorAll('.thinking-option')].find((el) => el.querySelector('.thinking-option-name')?.textContent === 'high').click()`);
  await waitFor(async () => (await evaluate(`document.querySelector('.composer-chip-thinking .composer-chip-value')?.textContent || ''`)) === "High", 4000);
  ok(sessionLines().filter((e) => e.type === "thinking_level_change").every((e) => e.thinkingLevel !== "high"), "reasoning change deferred while compaction is running");
  ok(compactionInFlight, "compaction still running after reasoning change");

  // 5. Edit compaction settings during compaction; save only, reload must wait.
  await evaluate(`document.querySelector('.composer-chip-context').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('.compaction-input').length === 2 && document.querySelectorAll('.compaction-input')[0].value !== ''`), 5000);
  const duringModal = await evaluate(`({
    note: document.querySelector('.compaction-pending-note')?.textContent || '',
    disabled: [...document.querySelectorAll('.compaction-input')].map((el) => el.disabled),
    applyDisabled: [...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Apply'))?.disabled,
  })`);
  console.log("MODAL_DURING", JSON.stringify(duringModal));
  ok(duringModal.note.includes("won’t affect this run"), "context modal explains compaction setting isolation");
  ok(duringModal.disabled.every((v) => !v), "compaction settings remain editable during compaction");
  await evaluate(`(() => {
    const set = (el, value) => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, String(value)); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const inputs = [...document.querySelectorAll('.compaction-input')];
    set(inputs[0], 900000);
    set(inputs[1], 60000);
  })()`);
  await sleep(120);
  const applyNow = await evaluate(`[...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Apply'))?.disabled`);
  ok(applyNow === false, "Apply enabled after editing compaction limits during compaction");
  await evaluate(`[...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Apply')).click()`);
  await waitFor(() => evaluate(`document.querySelector('.compaction-status')?.textContent === 'Saved for this model'`), 6000);
  await waitFor(() => {
    const disk = readDisk();
    return Promise.resolve(disk.compaction?.modelOverrides?.["mock/mock-pro"]?.keepRecentTokens === 60000);
  }, 6000);
  const savedDisk = readDisk();
  console.log("SAVED_MID_COMPACTION", JSON.stringify(savedDisk.compaction));
  ok(savedDisk.compaction.modelOverrides["mock/mock-pro"].reserveTokens === 1048576 - 900000, "compaction limit written for the selected model without touching running compaction");
  ok(compactionInFlight, "compaction still running after saving compaction settings");
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.modal-card')`), 4000);

  // 6. Queue a message during compaction.
  const beforeQueuedUsers = await evaluate(`document.querySelectorAll('.message-user').length`);
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "AFTER_COMPACTION" });
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`(document.querySelector('.queue-group-queued')?.textContent || '').includes('AFTER_COMPACTION')`), 5000);
  const queued = await evaluate(`({ text: document.querySelector('.composer-input').value, queued: document.querySelector('.queue-group-queued')?.textContent || '', users: document.querySelectorAll('.message-user').length })`);
  console.log("QUEUED", JSON.stringify(queued));
  ok(queued.queued.includes("AFTER_COMPACTION") && queued.text === "", "message queued while compaction runs");
  ok(queued.users === beforeQueuedUsers, "queued message not sent yet");
  ok(compactionInFlight && compactionRequests.length === 1, "only the old snapshot compaction request was sent");

  const sessionBeforeRelease = sessionLines();
  ok(!sessionBeforeRelease.some((e) => e.type === "custom" && e.customType === "plan-mode" && e.data?.mode === "ask"), "no mode entry before compaction finishes");
  ok(!sessionBeforeRelease.some((e) => e.type === "custom" && e.customType === "swarm-mode" && e.data?.active === true), "no swarm entry before compaction finishes");
  ok(!sessionBeforeRelease.some((e) => e.type === "model_change" && e.modelId === "mock-pro"), "no model entry before compaction finishes");
  ok(!sessionBeforeRelease.some((e) => e.type === "thinking_level_change" && e.thinkingLevel === "high"), "no reasoning entry before compaction finishes");

  // Open Context Breakdown while compaction is held to verify it reloads with fresh
  // post-compaction stats instead of stale pre-compaction provider usage.
  await evaluate(`document.querySelector('.composer-chip-context').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.context-breakdown'))`), 6000);
  await waitFor(() => evaluate(`!document.querySelector('.context-breakdown')?.classList.contains('is-loading')`), 8000);
  const breakdownBefore = await evaluate(`(() => {
    const el = document.querySelector('.context-breakdown');
    return { generatedAt: el?.getAttribute('data-generated-at') || '', text: el?.innerText || '' };
  })()`);

  // Release compaction and let deferred settings + queued prompt apply.
  releaseCompaction = true;
  await waitFor(() => Promise.resolve(mockRequests.some((r) => r.allText.includes("AFTER_COMPACTION"))), 15000);
  await waitFor(() => evaluate(`!document.querySelector('.composer')?.classList.contains('is-compacting')`), 8000);
  await waitFor(() => evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 12000);
  await sleep(300);

  await waitFor(() => evaluate(`(() => {
    const el = document.querySelector('.context-breakdown');
    return Boolean(el && !el.classList.contains('is-loading') && el.getAttribute('data-generated-at') && el.getAttribute('data-generated-at') !== ${JSON.stringify(breakdownBefore.generatedAt)});
  })()`), 10000);
  const breakdownAfter = await evaluate(`(() => {
    const el = document.querySelector('.context-breakdown');
    return { generatedAt: el?.getAttribute('data-generated-at') || '', text: el?.innerText || '' };
  })()`);
  console.log("BREAKDOWN_AFTER_COMPACTION", JSON.stringify({ before: breakdownBefore.generatedAt, after: breakdownAfter.generatedAt }));
  ok(
    breakdownAfter.generatedAt && breakdownAfter.generatedAt !== breakdownBefore.generatedAt,
    "Context Breakdown reloads after compaction finishes",
  );
  ok(
    !/Unattributed overhead reconciled to Pi usage/.test(breakdownAfter.text),
    "post-compaction breakdown has no stale pre-compaction residual",
  );
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.modal-card')`), 4000);

  const compactionReq = compactionRequests[0];
  ok(compactionReq.model === "mock-model", "running compaction used the old model snapshot, not mock-pro");
  const afterReq = mockRequests.find((r) => r.allText.includes("AFTER_COMPACTION"));
  console.log("AFTER_REQ", JSON.stringify({ model: afterReq?.model, reasoning: afterReq?.reasoningEffort, askReminder: afterReq?.allText.includes("CURRENT MODE: ASK MODE"), swarmReminder: afterReq?.allText.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)"), tools: afterReq?.tools }));
  ok(afterReq?.model === "mock-pro", "queued prompt uses the newly selected model");
  ok(afterReq?.reasoningEffort === "high", "queued prompt uses the newly selected reasoning level");
  ok(afterReq?.allText.includes("CURRENT MODE: ASK MODE"), "queued prompt uses Ask mode");
  ok(afterReq?.allText.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)"), "queued prompt uses Ask+Swarm read-only research delegation");
  ok(!afterReq?.tools.includes("edit") && !afterReq?.tools.includes("write") && !afterReq?.tools.includes("plan") && !afterReq?.tools.includes("bash") && afterReq?.tools.includes("subagent") && afterReq?.tools.includes("swarm") && afterReq?.tools.includes("swarm_control"), "Ask+Swarm active tools applied after compaction (read-only + delegation)");
  ok(afterReq?.tools.includes("read") && afterReq?.tools.includes("todo"), "baseline read/todo tools remain active");

  const sessionAfter = sessionLines();
  const modeEntry = [...sessionAfter].reverse().find((e) => e.type === "custom" && e.customType === "plan-mode");
  const swarmEntry = [...sessionAfter].reverse().find((e) => e.type === "custom" && e.customType === "swarm-mode");
  const modelEntry = [...sessionAfter].reverse().find((e) => e.type === "model_change");
  const thinkingEntry = [...sessionAfter].reverse().find((e) => e.type === "thinking_level_change");
  const compactionEntry = [...sessionAfter].reverse().find((e) => e.type === "compaction");
  console.log("SESSION_AFTER", JSON.stringify({ mode: modeEntry?.data?.mode, swarm: swarmEntry?.data?.active, model: modelEntry?.modelId, thinking: thinkingEntry?.thinkingLevel, hasCompaction: Boolean(compactionEntry) }));
  ok(Boolean(compactionEntry), "compaction entry written");
  ok(modeEntry?.data?.mode === "ask", "deferred mode applied after compaction");
  ok(swarmEntry?.data?.active === true, "deferred swarm mode applied after compaction");
  ok(modelEntry?.modelId === "mock-pro", "deferred model applied after compaction");
  ok(thinkingEntry?.thinkingLevel === "high", "deferred reasoning applied after compaction");

  const finalUi = await evaluate(`({
    mode: document.querySelector('.composer-chip-mode .composer-chip-label')?.textContent,
    agent: document.querySelector('.composer-chip-agent .composer-chip-label')?.textContent,
    model: document.querySelector('.composer-chip-model .composer-chip-value')?.textContent,
    thinking: document.querySelector('.composer-chip-thinking .composer-chip-value')?.textContent,
    lock: Boolean(document.querySelector('.composer-chip-mode .composer-chip-lock')),
    modeAria: document.querySelector('.composer-chip-mode')?.getAttribute('aria-label'),
    oldBadge: Boolean(document.querySelector('.composer-plan-badge')),
    queued: Boolean(document.querySelector('.queue-group-queued')),
    bubbleText: [...document.querySelectorAll('.message-user .user-text')].pop()?.textContent || '',
    errors: [...document.querySelectorAll('.toast-error')].map((el) => el.textContent),
  })`);
  console.log("FINAL_UI", JSON.stringify(finalUi));
  ok(finalUi.mode === "Ask" && finalUi.agent === "Swarm" && finalUi.model === "mock-pro" && finalUi.thinking === "High", "UI keeps deferred settings after compaction");
  ok(finalUi.lock && finalUi.modeAria.includes("Edits off") && !finalUi.oldBadge, "Ask lock indicator persists after compaction");
  ok(!finalUi.queued && finalUi.bubbleText.includes("AFTER_COMPACTION"), "queued message delivered after compaction");
  ok(finalUi.errors.length === 0, "no error toasts");

  await evaluate(`document.querySelector('.composer-chip-context').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('.compaction-input').length === 2 && document.querySelectorAll('.compaction-input')[0].value !== ''`), 5000);
  const ctxAfter = await evaluate(`({ limit: document.querySelectorAll('.compaction-input')[0]?.value, keep: document.querySelectorAll('.compaction-input')[1]?.value, status: document.querySelector('.compaction-status')?.textContent, note: Boolean(document.querySelector('.compaction-pending-note')) })`);
  console.log("CONTEXT_AFTER", JSON.stringify(ctxAfter));
  ok(ctxAfter.limit === "900000" && ctxAfter.keep === "60000" && ctxAfter.status === "Saved for this model" && !ctxAfter.note, "saved compaction settings loaded after compaction + reload");

  // COMP-09: manual compaction can be cancelled with Stop/Esc.
  await evaluate(`(() => {
    const set = (el, value) => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, String(value)); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const inputs = [...document.querySelectorAll('.compaction-input')];
    set(inputs[1], 0);
  })()`);
  await sleep(120);
  await evaluate(`[...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Apply')).click()`);
  await waitFor(() => evaluate(`document.querySelector('.compaction-status')?.textContent === 'Saved for this model'`), 6000);
  await waitFor(() => Promise.resolve(readDisk().compaction?.modelOverrides?.["mock/mock-pro"]?.keepRecentTokens === 0), 6000);
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.modal-card')`), 4000);
  releaseCompaction = false;
  compactionInFlight = false;
  // Switch back to the model with the small global keepRecent window; Pi caches
  // settings per process, so the saved mock-pro override is not active yet.
  await evaluate(`document.querySelector('.composer-chip-model').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('.model-option').length >= 2`), 4000);
  await evaluate(`[...document.querySelectorAll('.model-option')].find((el) => el.querySelector('.model-option-id')?.textContent === 'mock-model').click()`);
  await waitFor(() => evaluate(`(document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model')`), 5000);
  // Add a fresh turn after the previous compaction so there is something to
  // summarize for the cancellation scenario.
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "BEFORE_CANCEL_COMPACTION" });
  await key("Enter", "Enter", 13);
  await waitFor(() => Promise.resolve(mockRequests.some((r) => r.allText.includes("BEFORE_CANCEL_COMPACTION"))), 15000);
  await waitFor(() => evaluate(`!document.querySelector('.composer-stop-btn') && (document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 12000);
  await sleep(200);
  await evaluate(`document.querySelector('.composer-chip-compact').click()`);
  await waitFor(() => Promise.resolve(compactionRequests.length >= 2), 10000);
  const cancelControls = await evaluate(`({
    stop: Boolean(document.querySelector('.composer-stop-btn')),
    stopTitle: document.querySelector('.composer-stop-btn')?.getAttribute('title') || '',
    stopAria: document.querySelector('.composer-stop-btn')?.getAttribute('aria-label') || '',
    compactDisabled: document.querySelector('.composer-chip-compact')?.disabled,
  })`);
  console.log("COMPACT_CANCEL_CONTROLS", JSON.stringify(cancelControls));
  ok(
    cancelControls.stop && /stop compaction/i.test(cancelControls.stopTitle) && /stop compaction/i.test(cancelControls.stopAria) && cancelControls.compactDisabled,
    "Stop control is available while manual compaction runs",
  );
  // Esc in the focused composer aborts manual compaction.
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await key("Escape", "Escape", 27);
  await sleep(300);
  releaseCompaction = true;
  await waitFor(() => evaluate(`!document.querySelector('.composer')?.classList.contains('is-compacting')`), 10000);
  await waitFor(() => evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 12000);
  const cancelResult = await evaluate(`({
    compacting: document.querySelector('.composer')?.classList.contains('is-compacting'),
    stop: Boolean(document.querySelector('.composer-stop-btn')),
    abortedToast: [...document.querySelectorAll('.toast')].some((el) => /Compaction aborted/i.test(el.textContent || '')),
  })`);
  console.log("COMPACT_CANCEL_RESULT", JSON.stringify(cancelResult));
  ok(!cancelResult.compacting && !cancelResult.stop && cancelResult.abortedToast, "Esc cancels manual compaction and the session returns to idle");

  // COMP-08: compaction writes serialize on Pi's settings.json.lock and preserve unknown keys.
  const lockDir = `${settingsPath}.lock`;
  mkdirSync(lockDir, { recursive: true });
  const diskBeforeLock = readDisk();
  let lockedSettled = false;
  const lockedWrite = evaluate(
    `window.piDesktop.settings.compaction.set({ provider: "mock", modelId: "mock-model", contextWindow: 1048576, limit: 880000, keepRecentTokens: 50000 })`,
    15000,
  );
  lockedWrite.then(() => { lockedSettled = true; }, () => { lockedSettled = true; });
  await sleep(300);
  ok(!lockedSettled, "compaction settings write waits for the settings.json lock");
  ok(JSON.stringify(readDisk()) === JSON.stringify(diskBeforeLock), "locked write has not modified settings.json yet");
  rmSync(lockDir, { recursive: true, force: true });
  const lockedResult = await lockedWrite;
  ok(lockedResult?.limit === 880000 && lockedResult?.keepRecentTokens === 50000, "locked write completes after the lock is released");
  const diskAfterLock = readDisk();
  ok(
    diskAfterLock.customFlag === "keep-me" &&
      diskAfterLock.compaction?.enabled === true &&
      diskAfterLock.compaction?.modelOverrides?.["mock/mock-model"]?.keepRecentTokens === 50000,
    "locked write preserves unknown keys and compaction settings",
  );
  const compactionSource = readFileSync(path.join(root, "electron/compaction.ts"), "utf8");
  ok(
    compactionSource.includes("withFileLockSync") && compactionSource.includes("settingsFile(agentDir)"),
    "electron/compaction.ts uses the shared settings.json lock for compaction writes",
  );

  console.log("CONSOLE", JSON.stringify(consoleEvents.slice(0, 10)));
  ok(consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error").length === 0, "no renderer errors");
} catch (error) {
  fail++;
  console.log("TEST_ERROR", error?.stack || String(error));
  console.log("LOGS", logs.join("").slice(-2000));
} finally {
  try { ws?.close(); } catch {}
  try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill?.("SIGKILL"); } catch {} }
  for (let i = 0; i < 20 && child.exitCode === null && child.signalCode === null; i++) await sleep(25);
  try { removePidFile(); } catch {}
  try { mock.closeAllConnections?.(); } catch {}
  try { mock.close(); } catch {}
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}
console.log(fail ? `FAILED ${fail}` : "COMPACTION_SETTINGS_OK");
process.exit(fail ? 1 : 0);
