delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || 9417);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-composer-ux-"));
const xdg = path.join(tmp, "config");
const profile = path.join(tmp, "profile");
const workspace = path.join(tmp, "workspace");
const agentDir = path.join(xdg, "pi-nook", "agent");
mkdirSync(agentDir, { recursive: true });
mkdirSync(profile, { recursive: true });
mkdirSync(path.join(workspace, "src"), { recursive: true });
mkdirSync(path.join(workspace, "node_modules", "ignored"), { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# Fixture\nRead me carefully.\n");
writeFileSync(path.join(workspace, "src", "hello.ts"), "export const answer = 42;\n");
writeFileSync(path.join(workspace, "src", "a b.txt"), "spaced file\n");
writeFileSync(path.join(workspace, "node_modules", "ignored", "secret.ts"), "ignored\n");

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
    mockRequests.push(payload);
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.flushHeaders();
    res.socket?.setNoDelay(true);
    res.write(chunk(payload, { role: "assistant", content: "" }));
    res.write(chunk(payload, { content: "MOCK_REPLY" }));
    res.write(chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
    setTimeout(() => { if (!res.destroyed && !res.writableEnded) { res.write("data: [DONE]\n\n"); res.end(); } }, 25);
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: "mock-key", api: "openai-completions", authHeader: true, models: [{ id: "mock-model", name: "Mock Model", input: ["text", "image"], contextWindow: 1048576, maxTokens: 32768, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }, null, 2));
writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [] }, null, 2));
writeFileSync(path.join(agentDir, "auth.json"), "{}");
const sessionId = "33333333-3333-4333-8333-333333333333";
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

async function layoutAt(width, height) {
  await metrics(width, height);
  await sleep(300);
  return evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const comp = q('.composer');
    const bar = q('.composer-chips');
    const cr = comp.getBoundingClientRect();
    const br = bar.getBoundingClientRect();
    const buttons = [...comp.querySelectorAll('button')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const centers = buttons.map((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
    const minTop = Math.min(...centers), maxTop = Math.max(...centers);
    return {
      width: window.innerWidth,
      composer: { w: cr.width, h: cr.height, left: cr.left, right: cr.right },
      bar: { h: br.height, top: br.top, bottom: br.bottom },
      buttonCount: buttons.length,
      rowSpread: Math.abs(maxTop - minTop),
      overflow: comp.scrollWidth - comp.clientWidth,
      wrapOverflow: q('.composer-wrap').scrollWidth - q('.composer-wrap').clientWidth,
      hint: Boolean(q('.composer-hint')),
      placeholder: q('.composer-input')?.getAttribute('placeholder'),
      actions: {
        attach: Boolean(q('.composer-attach-btn')),
        workspace: Boolean(q('.composer-chip-workspace')),
        mode: Boolean(q('.composer-chip-mode')),
        agent: Boolean(q('.composer-chip-agent')),
        viewPlan: Boolean(q('.composer-chip-view-plan')),
        context: Boolean(q('.composer-chip-context')),
        model: Boolean(q('.composer-chip-model')),
        thinking: Boolean(q('.composer-chip-thinking')),
        compact: Boolean(q('.composer-chip-compact')),
        more: Boolean(q('.composer-chip-icon')),
        send: Boolean(q('.composer-send-btn')),
      },
      sendDisabled: q('.composer-send-btn')?.disabled,
      agentLabelDisplay: getComputedStyle(q('.composer-chip-agent .composer-chip-label')).display,
      workspaceLabelWidth: q('.composer-chip-workspace .composer-chip-label')?.getBoundingClientRect().width,
      modelValueWidth: q('.composer-chip-model .composer-chip-value')?.getBoundingClientRect().width,
    };
  })()`);
}

try {
  await connect();
  await metrics(1440, 920);
  await send("Page.bringToFront");
  await waitFor(() => evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model'); })()`), 30000);
  await sleep(1300);

  const l1440 = await layoutAt(1440, 920);
  console.log("LAYOUT_1440", JSON.stringify(l1440));
  ok(l1440.overflow <= 1 && l1440.wrapOverflow <= 1, "1440: no horizontal overflow");
  ok(l1440.rowSpread <= 1.5, "1440: all composer actions on one row");
  ok(l1440.composer.h <= 160, "1440: composer is compact (" + l1440.composer.h + "px)");
  ok(!l1440.hint, "hint row removed");
  ok(l1440.placeholder === "Ask anything…", "short placeholder");
  ok(Object.values(l1440.actions).every(Boolean), "all composer actions present");
  ok(l1440.sendDisabled === true, "send disabled when empty");
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "hi" });
  await sleep(100);
  const sendEnabled = await evaluate(`!document.querySelector('.composer-send-btn').disabled`);
  ok(sendEnabled, "send enabled with text");
  await evaluate(`(() => { const ta = document.querySelector('.composer-input'); const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; setter.call(ta, ''); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(80);

  // Prompt history: Up recalls sent prompts from this branch, Down restores the draft.
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await key("ArrowUp", "ArrowUp", 38);
  await sleep(100);
  const historyUp = await evaluate(`document.querySelector('.composer-input').value`);
  ok(historyUp === "hello", "ArrowUp recalls previous prompt (" + JSON.stringify(historyUp) + ")");
  await key("ArrowDown", "ArrowDown", 40);
  await sleep(100);
  const historyDown = await evaluate(`document.querySelector('.composer-input').value`);
  ok(historyDown === "", "ArrowDown restores the empty draft");
  await send("Input.insertText", { text: "draft in progress" });
  await sleep(80);
  await key("ArrowUp", "ArrowUp", 38);
  await sleep(100);
  const draftUp = await evaluate(`document.querySelector('.composer-input').value`);
  ok(draftUp === "hello", "ArrowUp from a draft recalls history");
  await key("ArrowDown", "ArrowDown", 40);
  await sleep(100);
  const draftBack = await evaluate(`document.querySelector('.composer-input').value`);
  ok(draftBack === "draft in progress", "ArrowDown restores the typed draft");
  await evaluate(`(() => { const ta = document.querySelector('.composer-input'); const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; setter.call(ta, ''); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(80);
  await shot("/tmp/pinook-composer-ux.png");

  // Context menu opens upward and its entries open real modals.
  await evaluate(`document.querySelector('.composer-chip-workspace').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.composer-context-menu'))`), 3000);
  await sleep(180);
  const ctx = await evaluate(`(() => {
    const menu = document.querySelector('.composer-context-menu');
    const mr = menu.getBoundingClientRect();
    const tr = document.querySelector('.composer-chip-workspace').getBoundingClientRect();
    return {
      role: menu.getAttribute('role'),
      head: document.querySelector('.composer-context-head')?.textContent,
      items: [...document.querySelectorAll('.context-menu-item')].map((el) => ({ label: el.querySelector('.context-menu-label')?.textContent, meta: el.querySelector('.context-menu-meta')?.textContent })),
      menuBottom: mr.bottom, triggerTop: tr.top, width: mr.width,
    };
  })()`);
  console.log("CONTEXT_MENU", JSON.stringify(ctx));
  ok(ctx.role === "menu" && ctx.head === "Session", "context menu semantics");
  ok(ctx.items.map((i) => i.label).join(",") === "Workspace,Plan,Git,Context,Todo,Memory,Recall,Rewind,Swarm", "context menu contains all session actions");
  ok(ctx.menuBottom <= ctx.triggerTop - 4, "context menu opens upward");
  await shot("/tmp/pinook-composer-context-menu.png");

  const modalChecks = [
    ["Plan", "Plan"],
    ["Git", "Git"],
    ["Context", "Context"],
    ["Todo", "Todo"],
    ["Memory", "Memory"],
  ];
  for (const [label, expected] of modalChecks) {
    if (!(await evaluate(`Boolean(document.querySelector('.composer-context-menu'))`))) {
      await evaluate(`document.querySelector('.composer-chip-workspace').click()`);
      await waitFor(() => evaluate(`Boolean(document.querySelector('.composer-context-menu'))`), 3000);
      await sleep(80);
    }
    await evaluate(`[...document.querySelectorAll('.context-menu-item')].find((el) => el.querySelector('.context-menu-label')?.textContent === ${JSON.stringify(label)}).click()`);
    await waitFor(() => evaluate(`Boolean(document.querySelector('.modal-title'))`), 4000);
    const title = await evaluate(`document.querySelector('.modal-title')?.textContent || ''`);
    console.log("MODAL", label, JSON.stringify(title));
    ok(title.includes(expected), `context item ${label} opens modal`);
    await key("Escape", "Escape", 27);
    await waitFor(() => evaluate(`!document.querySelector('.modal-title')`), 3000);
  }

  // Direct icon controls open their modals/menus.
  for (const [selector, expected] of [
    [".composer-chip-view-plan", "Plan"],
    [".composer-chip-model", "Model"],
    [".composer-chip-thinking", "Reasoning"],
    [".composer-chip-context", "Context"],
  ]) {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await waitFor(() => evaluate(`Boolean(document.querySelector('.modal-title'))`), 4000);
    const title = await evaluate(`document.querySelector('.modal-title')?.textContent || ''`);
    console.log("MODAL", selector, JSON.stringify(title));
    ok(title.toLowerCase().includes(expected.toLowerCase()), `${selector} opens modal`);
    await key("Escape", "Escape", 27);
    await waitFor(() => evaluate(`!document.querySelector('.modal-title')`), 3000);
  }

  // More menu still opens upward.
  await evaluate(`document.querySelector('.composer-chip-icon').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.more-menu-wrap .dropdown-menu'))`), 3000);
  await sleep(150);
  const more = await evaluate(`(() => { const m = document.querySelector('.more-menu-wrap .dropdown-menu').getBoundingClientRect(); const t = document.querySelector('.composer-chip-icon').getBoundingClientRect(); return { bottom: m.bottom, top: m.top, triggerTop: t.top, triggerBottom: t.bottom, items: document.querySelectorAll('.more-menu-wrap .menu-item').length }; })()`);
  console.log("MORE_MENU", JSON.stringify(more));
  ok(more.top < more.triggerTop && more.items > 8, "composer More menu opens upward");
  await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await waitFor(() => evaluate(`!document.querySelector('.more-menu-wrap .dropdown-menu')`), 3000);

  const l1280 = await layoutAt(1280, 800);
  console.log("LAYOUT_1280", JSON.stringify(l1280));
  ok(l1280.overflow <= 1 && l1280.wrapOverflow <= 1, "1280: no horizontal overflow");
  ok(l1280.rowSpread <= 1.5, "1280: actions stay on one row");
  ok(l1280.composer.h <= 160, "1280: composer compact");
  await shot("/tmp/pinook-composer-small.png");

  await sleep(3200);
  const l1024 = await layoutAt(1024, 600);
  console.log("LAYOUT_1024", JSON.stringify(l1024));
  ok(l1024.overflow <= 1 && l1024.wrapOverflow <= 1, "1024: no horizontal overflow");
  ok(l1024.rowSpread <= 1.5, "1024: actions stay on one row");
  await shot("/tmp/pinook-composer-1024.png");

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
console.log(fail ? `FAILED ${fail}` : "COMPOSER_UX_OK");
process.exit(fail ? 1 : 0);
