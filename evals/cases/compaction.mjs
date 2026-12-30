delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || 9409);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-compact-ui-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# fixture\n");

const mockRequests = [];
function chunk(payload, delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: payload.model || "mock-model", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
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
    const isContextSnapshot = (m) => /<!--\s*pi-nook:context:[^>]+-->/.test(typeof m.content === "string" ? m.content : JSON.stringify(m.content || ""));
    const lastUser = [...messages].reverse().find((m) => m.role === "user" && !isContextSnapshot(m));
    const text = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content || "");
    mockRequests.push({ text: text.slice(0, 300), at: Date.now() });
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.flushHeaders();
    res.socket?.setNoDelay(true);
    res.write(chunk(payload, { role: "assistant", content: "" }));
    const high = /HIGH_USAGE/.test(text);
    const usage = high
      ? { prompt_tokens: 900000, completion_tokens: 1000, total_tokens: 901000 }
      : { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 };
    res.write(chunk(payload, { content: high ? "HIGH_REPLY" : "MOCK_REPLY" }));
    res.write(chunk(payload, {}, "stop", usage));
    setTimeout(() => { if (!res.destroyed && !res.writableEnded) { res.write("data: [DONE]\n\n"); res.end(); } }, 25);
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: "mock-key", api: "openai-completions", authHeader: true, models: [{ id: "mock-model", name: "Mock Model", input: ["text"], contextWindow: 1048576, maxTokens: 32768, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }, null, 2));
const settingsPath = path.join(agentDir, "settings.json");
writeFileSync(settingsPath, JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [], customFlag: "keep-me" }, null, 2));
writeFileSync(path.join(agentDir, "auth.json"), "{}");
const sessionId = "44444444-4444-4444-8444-444444444444";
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
async function waitFor(fn, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return value;
    await sleep(120);
  }
  throw new Error("waitFor timeout");
}
const readDisk = () => JSON.parse(readFileSync(settingsPath, "utf8"));
let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log("FAIL", msg); } else console.log("OK", msg); };

try {
  await connect();
  await metrics(1280, 800);
  await send("Page.bringToFront");
  await waitFor(() => evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model'); })()`), 30000);
  await sleep(1300);

  await evaluate(`document.querySelector('.composer-chip-context').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('.compaction-input').length === 2 && document.querySelectorAll('.compaction-input')[0].value !== ''`), 6000);
  const initial = await evaluate(`(() => {
    const inputs = [...document.querySelectorAll('.compaction-input')];
    return {
      limit: inputs[0].value,
      keep: inputs[1].value,
      status: document.querySelector('.compaction-status')?.textContent,
      autoLabel: document.querySelector('.compaction-auto-state')?.textContent,
      warning: !!document.querySelector('.compaction-warning'),
      range: document.querySelector('.compaction-range')?.value,
      rangeMax: document.querySelector('.compaction-range')?.max,
      zoneLeft: document.querySelector('.compaction-bar-limit-zone')?.style.left,
      modal: document.querySelector('.modal-card')?.className,
    };
  })()`);
  console.log("INITIAL", JSON.stringify(initial));
  ok(initial.limit === "1032192" && initial.keep === "20000", "defaults shown for model window 1048576");
  ok(initial.status === "Uses global defaults" && initial.autoLabel === "On" && !initial.warning, "global defaults + auto on");
  ok(initial.range === "1032192" && initial.rangeMax === "1047552", "range bounds correct");
  await evaluate(`(() => { const body = document.querySelector(".panel-modal-body"); if (body) body.scrollTop = body.scrollHeight; return true; })()`);
  await sleep(250);
  await shot("/tmp/pinook-compaction-ui.png");

  // Toggle auto-compaction off/on through RPC and check settings file.
  await evaluate(`document.querySelector('button[aria-label="Auto-compaction"]').click()`);
  await waitFor(() => evaluate(`document.querySelector('.compaction-auto-state')?.textContent === 'Off'`), 5000);
  const offState = await evaluate(`({ warning: document.querySelector('.compaction-warning')?.textContent || '', toggleOn: document.querySelector('button[aria-label="Auto-compaction"]')?.classList.contains('is-on') })`);
  ok(!offState.toggleOn && /Auto-compaction is off/.test(offState.warning), "warning shown when auto-compaction off");
  await waitFor(() => Promise.resolve(readDisk().compaction?.enabled === false), 5000);
  ok(readDisk().compaction?.enabled === false && readDisk().customFlag === "keep-me", "auto-compaction off persisted, other settings kept");
  await evaluate(`document.querySelector('button[aria-label="Auto-compaction"]').click()`);
  await waitFor(() => evaluate(`document.querySelector('.compaction-auto-state')?.textContent === 'On'`), 5000);
  await waitFor(() => Promise.resolve(readDisk().compaction?.enabled === true), 5000);
  ok(readDisk().compaction?.enabled === true, "auto-compaction back on");

  // Set values via native input events and drag range.
  const setValues = async (limit, keep) => evaluate(`(() => {
    const set = (el, value) => { const proto = HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, String(value)); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const inputs = [...document.querySelectorAll('.compaction-input')];
    set(inputs[0], ${JSON.stringify(String(limit))});
    set(inputs[1], ${JSON.stringify(String(keep))});
    return true;
  })()`);
  await setValues(900000, 60000);
  await sleep(150);
  const edited = await evaluate(`(() => ({
    status: document.querySelector('.compaction-status')?.textContent,
    range: document.querySelector('.compaction-range')?.value,
    zoneLeft: document.querySelector('.compaction-bar-limit-zone')?.style.left,
    applyDisabled: [...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Apply'))?.disabled,
    error: document.querySelector('.compaction-error')?.textContent || '',
  }))()`);
  console.log("EDITED", JSON.stringify(edited));
  ok(edited.range === "900000" && !edited.applyDisabled && !edited.error, "edited values valid and apply enabled");
  ok(edited.zoneLeft && Math.abs(parseFloat(edited.zoneLeft) - (900000 / 1048576) * 100) < 0.2, "limit marker/hatch moves with input");

  // Invalid limit: above window - 1024.
  await setValues(1048000, 60000);
  await sleep(120);
  const invalid1 = await evaluate(`({ error: document.querySelector('.compaction-error')?.textContent || '', disabled: [...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Apply'))?.disabled })`);
  ok(/at most/.test(invalid1.error) && invalid1.disabled, "limit validation blocks apply");
  await evaluate(`(() => { const body = document.querySelector(".panel-modal-body"); if (body) body.scrollTop = body.scrollHeight; return true; })()`);
  await sleep(200);
  await shot("/tmp/pinook-compaction-error.png");
  // Invalid keep: not less than limit - 1024.
  await setValues(900000, 899000);
  await sleep(120);
  const invalid2 = await evaluate(`({ error: document.querySelector('.compaction-error')?.textContent || '', disabled: [...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Apply'))?.disabled })`);
  ok(/Keep recent/.test(invalid2.error) && invalid2.disabled, "keep-recent validation blocks apply");

  // Drag range to change limit.
  await evaluate(`(() => {
    const range = document.querySelector('.compaction-range');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(range, "800000");
    range.dispatchEvent(new Event('input', { bubbles: true }));
    range.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(120);
  const dragged = await evaluate(`({ limitInput: document.querySelector('.compaction-input')?.value, range: document.querySelector('.compaction-range')?.value })`);
  ok(dragged.limitInput === "800000" && dragged.range === "800000", "range drag updates context limit input");

  // Apply valid settings.
  await setValues(900000, 60000);
  await sleep(120);
  await evaluate(`[...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Apply')).click()`);
  await waitFor(() => evaluate(`document.querySelector('.compaction-status')?.textContent === 'Saved for this model'`), 6000);
  await waitFor(() => {
    const disk = readDisk();
    return Promise.resolve(disk.compaction?.modelOverrides?.["mock/mock-model"]?.reserveTokens === 148576 && disk.compaction.modelOverrides["mock/mock-model"].keepRecentTokens === 60000);
  }, 6000);
  await sleep(600);
  const diskAfterSave = readDisk();
  console.log("DISK_SAVED", JSON.stringify(diskAfterSave));
  ok(diskAfterSave.compaction.enabled === true && diskAfterSave.customFlag === "keep-me", "apply preserves enabled and custom settings");
  ok(diskAfterSave.compaction.modelOverrides["mock/mock-model"].reserveTokens === 1048576 - 900000, "reserveTokens derived from limit");
  const ringAfterSave = await evaluate(`({ title: document.querySelector('.context-ring')?.getAttribute('title') || '', label: document.querySelector('.context-ring span')?.textContent || '', ready: (document.querySelector('.titlebar-status')?.textContent || '').includes('Ready') })`);
  console.log("RING_AFTER_SAVE", JSON.stringify(ringAfterSave));
  ok(ringAfterSave.title.includes("900.0k") && ringAfterSave.title.includes("1.0M") && ringAfterSave.title.includes("Model window") && ringAfterSave.title.includes("auto-compaction on"), "ring tooltip shows budget + model window");
  await shot("/tmp/pinook-compaction-saved.png");

  // Ensure live reload kept the RPC session usable.
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.modal-card')`), 4000);
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "AFTER_RELOAD" });
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`(() => [...document.querySelectorAll('.message-user .user-text')].some((el) => el.textContent.includes('AFTER_RELOAD')))()`), 10000);
  await waitFor(() => Promise.resolve(mockRequests.some((r) => r.text.includes("AFTER_RELOAD"))), 12000);
  await waitFor(() => evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 12000);
  ok(mockRequests.some((r) => r.text.includes("AFTER_RELOAD")), "session still works after live reload");
  ok(readDisk().compaction.modelOverrides["mock/mock-model"].reserveTokens === 148576, "override survives live reload");

  // Reset override.
  await evaluate(`document.querySelector('.composer-chip-context').click()`);
  await waitFor(() => evaluate(`document.querySelector('.compaction-status')?.textContent === 'Saved for this model'`), 5000);
  await evaluate(`[...document.querySelectorAll('.compaction-buttons button')].find((b) => b.textContent.includes('Reset')).click()`);
  await waitFor(() => evaluate(`document.querySelector('.compaction-status')?.textContent === 'Uses global defaults'`), 6000);
  await waitFor(() => {
    const disk = readDisk();
    return Promise.resolve(!disk.compaction?.modelOverrides || Object.keys(disk.compaction.modelOverrides).length === 0);
  }, 5000);
  const diskAfterReset = readDisk();
  console.log("DISK_RESET", JSON.stringify(diskAfterReset));
  ok(diskAfterReset.customFlag === "keep-me" && diskAfterReset.defaultProvider === "mock", "reset preserves global settings");
  const afterReset = await evaluate(`({ limit: document.querySelectorAll('.compaction-input')[0]?.value, keep: document.querySelectorAll('.compaction-input')[1]?.value })`);
  ok(afterReset.limit === "1032192" && afterReset.keep === "20000", "reset falls back to global defaults");

  // High usage test: ring uses effective limit and turns amber >=85%.
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.modal-card')`), 4000);
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "HIGH_USAGE" });
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`(() => [...document.querySelectorAll('.message-assistant')].some((el) => el.textContent.includes('HIGH_REPLY')))()`), 15000);
  await waitFor(() => evaluate(`(() => { const t = document.querySelector('.context-ring')?.getAttribute('title') || ''; return /8[0-9]\\.\\d+% of limit|9[0-9]\\.\\d+% of limit/.test(t); })()`), 8000);
  const high = await evaluate(`(() => {
    const ring = document.querySelector('.context-ring');
    const circle = ring?.querySelector('circle:nth-of-type(2)');
    return {
      label: ring?.querySelector('span')?.textContent,
      title: ring?.getAttribute('title'),
      stroke: circle ? getComputedStyle(circle).stroke : null,
      aria: ring?.getAttribute('aria-label'),
    };
  })()`);
  console.log("HIGH_USAGE", JSON.stringify(high));
  ok(high.title && high.title.includes("of limit") && /%|8[0-9]\\.|9[0-9]\\./.test(high.title), "high usage reflects limit percent");
  ok(high.stroke && high.stroke.replace(/\s/g, "") === "rgb(232,201,138)", "ring turns amber at >=85%: " + high.stroke);
  await evaluate(`document.querySelector('.composer-chip-context').click()`);
  await waitFor(() => evaluate(`document.querySelector('.progress-fill.is-high') !== null`), 5000);
  ok(true, "context panel progress bar high state");
  await evaluate(`(() => { const body = document.querySelector(".panel-modal-body"); if (body) body.scrollTop = body.scrollHeight; return true; })()`);
  await sleep(350);
  await shot("/tmp/pinook-compaction-high.png");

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
console.log(fail ? `FAILED ${fail}` : "COMPACTION_UI_OK");
process.exit(fail ? 1 : 0);
