delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  { type: "message", id: "e4", parentId: "e3", timestamp: "2026-02-01T00:00:00.004Z", message: { role: "assistant", model: "mock-model", provider: "mock", api: "openai-completions", stopReason: "stop", timestamp: 1769904000004, usage: { input: 350000, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 350005, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, content: [{ type: "text", text: "hi" }] } },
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
    const rows = [...comp.querySelectorAll('.composer-row')].map((row) => {
      const rr = row.getBoundingClientRect();
      const rowButtons = [...row.querySelectorAll('button')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const centers = rowButtons.map((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
      return {
        cls: row.className,
        top: rr.top,
        bottom: rr.bottom,
        height: rr.height,
        buttonCount: rowButtons.length,
        spread: centers.length ? Math.max(...centers) - Math.min(...centers) : 0,
        ids: rowButtons.map((el) => el.className).join('|'),
      };
    });
    const runRow = rows.find((row) => row.cls.includes('composer-row-run'));
    const sessionRow = rows.find((row) => row.cls.includes('composer-row-session'));
    const buttons = [...comp.querySelectorAll('button')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    return {
      width: window.innerWidth,
      composer: { w: cr.width, h: cr.height, left: cr.left, right: cr.right },
      bar: { h: br.height, top: br.top, bottom: br.bottom },
      rows,
      rowCount: rows.length,
      rowGap: runRow && sessionRow ? sessionRow.top - runRow.bottom : null,
      buttonCount: buttons.length,
      overflow: comp.scrollWidth - comp.clientWidth,
      wrapOverflow: q('.composer-wrap').scrollWidth - q('.composer-wrap').clientWidth,
      hint: Boolean(q('.composer-hint')),
      placeholder: q('.composer-input')?.getAttribute('placeholder'),
      actions: {
        attach: Boolean(q('.composer-attach-btn')),
        workspace: Boolean(q('.composer-chip-workspace')),
        mode: Boolean(q('.composer-chip-mode')),
        agent: Boolean(q('.composer-chip-agent')),
        permissions: Boolean(q('.composer-chip-permissions')),
        viewPlan: Boolean(q('.composer-chip-view-plan')),
        context: Boolean(q('.composer-chip-context')),
        model: Boolean(q('.composer-chip-model')),
        thinking: Boolean(q('.composer-chip-thinking')),
        compact: Boolean(q('.composer-chip-compact')),
        reload: Boolean(q('.composer-chip-reload')),
        more: Boolean(q('.composer-chip-icon')),
        send: Boolean(q('.composer-send-btn')),
      },
      standaloneCompact: Boolean(q('.composer-chip-compact')),
      compactAction: (() => {
        const el = q('.composer-chip-compact');
        return el ? { ariaLabel: el.getAttribute('aria-label'), title: el.getAttribute('title'), disabled: Boolean(el.disabled), height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width } : null;
      })(),
      reloadAction: (() => {
        const el = q('.composer-chip-reload');
        return el ? { ariaLabel: el.getAttribute('aria-label'), title: el.getAttribute('title'), disabled: Boolean(el.disabled), height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width } : null;
      })(),
      meter: (() => {
        const el = q('.composer-context-meter');
        const fill = q('.composer-context-meter-fill');
        if (!el || !fill) return null;
        const er = el.getBoundingClientRect();
        const fr = fill.getBoundingClientRect();
        return {
          width: er.width,
          height: er.height,
          fillWidth: fr.width,
          styleWidth: fill.style.width,
          background: getComputedStyle(fill).backgroundColor,
          percent: el.getAttribute('data-percent'),
        };
      })(),
      contextWidth: q('.composer-chip-context')?.getBoundingClientRect().width,
      placement: {
        top: {
          mode: Boolean(q('.composer-row-run .composer-chip-mode')),
          agent: Boolean(q('.composer-row-run .composer-chip-agent')),
          permissions: Boolean(q('.composer-row-run .composer-chip-permissions')),
          model: Boolean(q('.composer-row-run .composer-chip-model')),
          thinking: Boolean(q('.composer-row-run .composer-chip-thinking')),
          viewPlan: Boolean(q('.composer-row-run .composer-chip-view-plan')),
        },
        bottom: {
          attach: Boolean(q('.composer-row-session .composer-attach-btn')),
          workspace: Boolean(q('.composer-row-session .composer-chip-workspace')),
          context: Boolean(q('.composer-row-session .composer-chip-context')),
          compact: Boolean(q('.composer-row-session .composer-chip-compact')),
          reload: Boolean(q('.composer-row-session .composer-chip-reload')),
          more: Boolean(q('.composer-row-session .composer-chip-icon')),
          send: Boolean(q('.composer-row-session .composer-send-btn')),
        },
      },
      sendDisabled: q('.composer-send-btn')?.disabled,
      agentLabelDisplay: getComputedStyle(q('.composer-chip-agent .composer-chip-label')).display,
      permissionsLabelDisplay: (() => { const el = q('.composer-chip-permissions .composer-chip-label'); return el ? getComputedStyle(el).display : 'missing'; })(),
      permissionsLabelWidth: q('.composer-chip-permissions .composer-chip-label')?.getBoundingClientRect().width,
      permissionsTriggerWidth: q('.composer-chip-permissions')?.getBoundingClientRect().width,
      permissionsLabel: q('.composer-chip-permissions .composer-chip-label')?.textContent,
      permissionsAria: q('.composer-chip-permissions')?.getAttribute('aria-label'),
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
  await waitFor(() => evaluate(`document.querySelector('.composer-chip-permissions .composer-chip-label')?.textContent === 'Smart ask' && !document.querySelector('.composer-chip-permissions')?.disabled`), 10000);
  await sleep(1300);

  const l1440 = await layoutAt(1440, 920);
  console.log("LAYOUT_1440", JSON.stringify(l1440));
  ok(l1440.overflow <= 1 && l1440.wrapOverflow <= 1, "1440: no horizontal overflow");
  ok(l1440.rowCount === 2 && l1440.rows.every((row) => row.spread <= 1.5), "1440: composer uses two aligned rows");
  ok(l1440.rowGap !== null && l1440.rowGap >= 0, "1440: run row sits above session row");
  ok(l1440.composer.h <= 170, "1440: composer stays compact (" + l1440.composer.h + "px)");
  ok(Object.values(l1440.placement.top).every(Boolean), "1440: top row has Mode, Agent, Permissions, Model, Reasoning, View plan");
  ok(Object.values(l1440.placement.bottom).every(Boolean), "1440: bottom row has attach, Session, Context rail, Compact, Reload, More, Send");
  ok(Boolean(l1440.meter) && l1440.meter.width >= 120 && l1440.meter.height >= 2, "1440: context meter fills the session row (" + l1440.meter?.width + "px)");
  ok(Boolean(l1440.meter) && l1440.meter.styleWidth.endsWith("%") && l1440.meter.fillWidth <= l1440.meter.width && l1440.meter.background !== "rgba(0, 0, 0, 0)", "1440: context meter reflects usage percent and tone");
  ok(Boolean(l1440.meter) && l1440.meter.fillWidth >= l1440.meter.width * 0.25 && l1440.meter.fillWidth <= l1440.meter.width * 0.45, "1440: context meter fill matches ~33% usage");
  ok(l1440.contextWidth >= 200, "1440: context rail expands across the middle");
  ok(!l1440.hint, "hint row removed");
  ok(l1440.placeholder === "Ask anything…", "short placeholder");
  ok(Object.values(l1440.actions).every(Boolean), "all composer actions present");
  ok(l1440.standaloneCompact && Boolean(l1440.compactAction) && l1440.compactAction.ariaLabel === "Compact context" && !l1440.compactAction.disabled && l1440.compactAction.width === 28 && l1440.compactAction.height === 28, "composer session row exposes inline Compact context action: " + JSON.stringify(l1440.compactAction));
  ok(Boolean(l1440.reloadAction) && l1440.reloadAction.ariaLabel === "Reload app" && l1440.reloadAction.title === "Reload app" && !l1440.reloadAction.disabled && l1440.reloadAction.width === 28 && l1440.reloadAction.height === 28, "composer session row exposes inline Reload app action: " + JSON.stringify(l1440.reloadAction));
  ok(l1440.sendDisabled === true, "send disabled when empty");
  ok(l1440.permissionsLabel === "Smart ask", "permissions chip shows default Smart ask");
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

  // Permissions chip: three modes, ARIA radio menu, persistence via permissions IPC, keyboard, outside click.
  const permTrigger = ".composer-chip-permissions";
  const permLabel = () => evaluate(`document.querySelector('${permTrigger} .composer-chip-label')?.textContent || ''`);
  const permSnapshotMode = () => evaluate(`(async () => (await window.piDesktop.permissions.get()).config.mode)()`);
  const readPermissionsFile = () => JSON.parse(readFileSync(path.join(agentDir, "permissions.json"), "utf8"));
  const permBefore = await evaluate(`window.piDesktop.permissions.get()`);
  const permAria = await evaluate(`(() => { const b = document.querySelector('${permTrigger}'); return { haspopup: b?.getAttribute('aria-haspopup'), expanded: b?.getAttribute('aria-expanded'), aria: b?.getAttribute('aria-label'), title: b?.getAttribute('title') || '' }; })()`);
  console.log("PERM_TRIGGER", JSON.stringify(permAria));
  ok(permAria.haspopup === "menu" && permAria.expanded === "false" && permAria.aria === "Permissions: Smart ask", "permissions trigger exposes menu semantics");
  ok(permAria.title.includes("Smart ask") && permAria.title.includes("read-only"), "permissions trigger tooltip explains current mode");
  await evaluate(`document.querySelector('${permTrigger}').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await sleep(180);
  const permMenu = await evaluate(`(() => {
    const menu = document.querySelector('.chip-select-menu');
    const mr = menu.getBoundingClientRect();
    const tr = document.querySelector('${permTrigger}').getBoundingClientRect();
    return {
      role: menu.getAttribute('role'),
      head: document.querySelector('.chip-select-head')?.textContent,
      items: [...menu.querySelectorAll('.chip-select-item')].map((el) => ({
        label: el.querySelector('.chip-select-label')?.textContent,
        desc: el.querySelector('.chip-select-desc')?.textContent || '',
        role: el.getAttribute('role'),
        checked: el.getAttribute('aria-checked'),
      })),
      menuTop: mr.top, menuBottom: mr.bottom, menuLeft: mr.left, menuRight: mr.right,
      triggerTop: tr.top, triggerBottom: tr.bottom,
      expanded: document.querySelector('${permTrigger}').getAttribute('aria-expanded'),
    };
  })()`);
  console.log("PERM_MENU", JSON.stringify(permMenu));
  ok(permMenu.role === "menu" && permMenu.head === "Permissions", "permissions menu semantics and label");
  ok(permMenu.expanded === "true", "permissions trigger expanded reflects open menu");
  ok(permMenu.items.map((i) => i.label).join(",") === "Always ask,Smart ask,Never ask", "permissions menu offers Always ask, Smart ask, Never ask");
  ok(permMenu.items.every((i) => i.role === "menuitemradio" && i.desc.length > 0), "permissions items are menuitemradio with descriptions");
  ok(permMenu.items.filter((i) => i.checked === "true").map((i) => i.label).join(",") === "Smart ask", "current Smart ask is checked");
  ok(permMenu.menuBottom <= permMenu.triggerTop + 1, "permissions menu opens upward");
  ok(permMenu.menuLeft >= 0 && permMenu.menuRight <= 1440 && permMenu.menuTop >= 0, "permissions menu stays within viewport");
  await shot("/tmp/pinook-composer-permissions-menu.png");

  await evaluate(`[...document.querySelectorAll('.chip-select-menu .chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Always ask').click()`);
  await waitFor(async () => (await permLabel()) === "Always ask", 5000);
  await waitFor(async () => (await permSnapshotMode()) === "always-ask", 5000);
  const permAlways = await evaluate(`(async () => {
    const snap = await window.piDesktop.permissions.get();
    const t = document.querySelector('${permTrigger}');
    return {
      mode: snap.config.mode,
      label: t.querySelector('.composer-chip-label')?.textContent,
      aria: t.getAttribute('aria-label'),
      warn: t.classList.contains('is-warn'),
      expanded: t.getAttribute('aria-expanded'),
      tools: snap.config.tools,
      presets: snap.config.bash.activePresetIds,
      sandbox: snap.config.sandbox,
    };
  })()`);
  console.log("PERM_ALWAYS", JSON.stringify(permAlways));
  ok(permAlways.mode === "always-ask" && permAlways.label === "Always ask" && permAlways.aria === "Permissions: Always ask", "Always ask updates chip and permissions snapshot");
  ok(!permAlways.warn && permAlways.expanded === "false", "Always ask closes menu without warning style");
  ok(
    JSON.stringify(permAlways.tools) === JSON.stringify(permBefore.config.tools) &&
      JSON.stringify(permAlways.presets) === JSON.stringify(permBefore.config.bash.activePresetIds) &&
      JSON.stringify(permAlways.sandbox) === JSON.stringify(permBefore.config.sandbox),
    "mode switch preserves tool rules, bash presets and sandbox config",
  );
  ok(readPermissionsFile().mode === "always-ask", "permissions.json persists always-ask");
  ok((statSync(path.join(agentDir, "permissions.json")).mode & 0o777) === 0o600, "permissions.json stays 0600");

  await evaluate(`document.querySelector('${permTrigger}').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.chip-select-menu .chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Never ask').click()`);
  await waitFor(async () => (await permLabel()) === "Never ask", 5000);
  await waitFor(async () => (await permSnapshotMode()) === "never-ask", 5000);
  const permNever = await evaluate(`(async () => {
    const snap = await window.piDesktop.permissions.get();
    const t = document.querySelector('${permTrigger}');
    return { mode: snap.config.mode, label: t.querySelector('.composer-chip-label')?.textContent, aria: t.getAttribute('aria-label'), warn: t.classList.contains('is-warn') };
  })()`);
  console.log("PERM_NEVER", JSON.stringify(permNever));
  ok(permNever.mode === "never-ask" && permNever.label === "Never ask" && permNever.aria === "Permissions: Never ask", "Never ask updates chip and permissions snapshot");
  ok(permNever.warn, "Never ask chip carries warning style");
  ok(readPermissionsFile().mode === "never-ask", "permissions.json persists never-ask");
  await shot("/tmp/pinook-composer-permissions-never.png");

  // Keyboard: open on current mode, wrap with ArrowDown/ArrowUp, Esc restores focus, Enter selects.
  await evaluate(`document.querySelector('${permTrigger}').focus()`);
  await key("ArrowDown", "ArrowDown", 40);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await sleep(140);
  ok((await evaluate(`document.activeElement?.querySelector('.chip-select-label')?.textContent || ''`)) === "Never ask", "keyboard opens permissions menu on current mode");
  await key("ArrowDown", "ArrowDown", 40);
  await sleep(100);
  ok((await evaluate(`document.activeElement?.querySelector('.chip-select-label')?.textContent || ''`)) === "Always ask", "ArrowDown wraps permissions options");
  await key("ArrowUp", "ArrowUp", 38);
  await sleep(100);
  ok((await evaluate(`document.activeElement?.querySelector('.chip-select-label')?.textContent || ''`)) === "Never ask", "ArrowUp returns to Never ask");
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.chip-select-menu')`), 3000);
  const afterEsc = await evaluate(`({ menu: Boolean(document.querySelector('.chip-select-menu')), focus: document.activeElement === document.querySelector('${permTrigger}'), label: document.querySelector('${permTrigger} .composer-chip-label')?.textContent })`);
  console.log("PERM_ESC", JSON.stringify(afterEsc));
  ok(!afterEsc.menu && afterEsc.focus && afterEsc.label === "Never ask", "Escape closes permissions menu without change and restores trigger focus");
  await key("ArrowDown", "ArrowDown", 40);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await sleep(140);
  await key("ArrowDown", "ArrowDown", 40);
  await sleep(100);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await waitFor(async () => (await permLabel()) === "Always ask", 5000);
  await waitFor(async () => (await permSnapshotMode()) === "always-ask", 5000);
  ok(true, "Enter in permissions menu selects Always ask");

  await evaluate(`document.querySelector('${permTrigger}').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await waitFor(() => evaluate(`!document.querySelector('.chip-select-menu')`), 3000);
  ok(true, "outside mousedown closes permissions menu");
  await evaluate(`document.querySelector('${permTrigger}').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.chip-select-menu .chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Smart ask').click()`);
  await waitFor(async () => (await permLabel()) === "Smart ask", 5000);
  await waitFor(async () => (await permSnapshotMode()) === "smart", 5000);
  ok((await permLabel()) === "Smart ask", "Smart ask restored via permissions chip");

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

  // More menu opens upward and exposes Compact context + Reload app while idle.
  await evaluate(`document.querySelector('.composer-chip-icon').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.more-menu-wrap .dropdown-menu'))`), 3000);
  await sleep(150);
  const more = await evaluate(`(() => {
    const m = document.querySelector('.more-menu-wrap .dropdown-menu').getBoundingClientRect();
    const t = document.querySelector('.composer-chip-icon').getBoundingClientRect();
    const sectionOf = (el) => {
      let node = el.previousElementSibling;
      while (node) {
        if (node.classList.contains('menu-section-label')) return node.textContent.trim();
        node = node.previousElementSibling;
      }
      return '';
    };
    const menuItems = [...document.querySelectorAll('.more-menu-wrap .menu-item')].map((el) => ({
      label: el.textContent.replace(/\\s+/g, ' ').trim(),
      ariaLabel: el.getAttribute('aria-label') || '',
      role: el.getAttribute('role') || '',
      disabled: Boolean(el.disabled),
      busy: el.getAttribute('aria-busy'),
      section: sectionOf(el),
    }));
    const compact = menuItems.find((item) => item.ariaLabel === 'Compact context') || null;
    const reload = menuItems.find((item) => item.label === 'Reload app') || null;
    return {
      bottom: m.bottom,
      top: m.top,
      triggerTop: t.top,
      triggerBottom: t.bottom,
      items: menuItems.length,
      compact,
      reload,
      compactItem: Boolean(compact),
      labels: menuItems.map((item) => item.label),
    };
  })()`);
  console.log("MORE_MENU", JSON.stringify(more));
  ok(more.top < more.triggerTop && more.items > 8 && more.compactItem, "composer More menu opens upward and contains Compact context");
  ok(Boolean(more.compact) && !more.compact.disabled && !more.compact.busy && more.compact.role === "menuitem" && more.compact.section === "Session", "More menu exposes enabled Compact context when idle");
  ok(Boolean(more.reload) && !more.reload.disabled && more.reload.role === "menuitem" && more.reload.section === "App", "More menu exposes Reload app when idle");
  await shot("/tmp/pinook-composer-more-menu.png");
  const relaunchWired = await evaluate(`(async () => ({ api: typeof window.piDesktop?.app?.relaunch, result: await window.piDesktop.app.relaunch() }))()`);
  ok(relaunchWired.api === "function" && relaunchWired.result === true, "app:relaunch IPC is wired and no-ops safely in headless eval");
  await evaluate(`[...document.querySelectorAll('.more-menu-wrap .menu-item')].find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === 'Reload app')?.click()`);
  await waitFor(() => evaluate(`!document.querySelector('.more-menu-wrap .dropdown-menu')`), 3000);
  await sleep(150);
  const afterReloadClick = await evaluate(`({ alive: Boolean(document.querySelector('.composer')), errorToast: [...document.querySelectorAll('.toast')].some((el) => (el.textContent || '').includes('Reload failed')) })`);
  ok(afterReloadClick.alive && !afterReloadClick.errorToast, "Reload app menu item closes menu without relaunching eval app");

  const l1280 = await layoutAt(1280, 800);
  console.log("LAYOUT_1280", JSON.stringify(l1280));
  ok(l1280.overflow <= 1 && l1280.wrapOverflow <= 1, "1280: no horizontal overflow");
  ok(l1280.rowCount === 2 && l1280.rows.every((row) => row.spread <= 1.5), "1280: composer keeps two aligned rows");
  ok(l1280.composer.h <= 170, "1280: composer compact");
  ok(l1280.actions.permissions && l1280.permissionsLabelDisplay !== "none" && l1280.permissionsLabelWidth >= 36, "1280: permissions chip keeps readable label");
  await shot("/tmp/pinook-composer-small.png");

  await sleep(3200);
  const l1024 = await layoutAt(1024, 600);
  console.log("LAYOUT_1024", JSON.stringify(l1024));
  ok(l1024.overflow <= 1 && l1024.wrapOverflow <= 1, "1024: no horizontal overflow");
  ok(l1024.rowCount === 2 && l1024.rows.every((row) => row.spread <= 1.5), "1024: composer keeps two aligned rows");
  ok(l1024.actions.permissions, "1024: permissions chip present");
  ok(l1024.permissionsLabelDisplay !== "none" && l1024.permissionsLabelWidth >= 36, "1024: permissions label remains readable (" + l1024.permissionsLabelWidth + "px)");
  ok((l1024.permissionsAria || "") === "Permissions: Smart ask", "1024: permissions aria label exposes current mode");
  ok(Boolean(l1024.meter) && l1024.meter.width >= 60 && l1024.contextWidth >= 120, "1024: context meter keeps filling leftover space");
  await shot("/tmp/pinook-composer-1024.png");
  await evaluate(`document.querySelector('.composer-chip-permissions').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await sleep(150);
  const perm1024 = await evaluate(`(() => {
    const menu = document.querySelector('.chip-select-menu');
    const mr = menu.getBoundingClientRect();
    const tr = document.querySelector('.composer-chip-permissions').getBoundingClientRect();
    return {
      top: mr.top, bottom: mr.bottom, left: mr.left, right: mr.right,
      triggerTop: tr.top,
      checked: [...menu.querySelectorAll('.chip-select-item')].filter((el) => el.getAttribute('aria-checked') === 'true').map((el) => el.querySelector('.chip-select-label')?.textContent),
    };
  })()`);
  console.log("PERM_MENU_1024", JSON.stringify(perm1024));
  ok(perm1024.bottom <= perm1024.triggerTop + 1, "1024: permissions menu opens upward");
  ok(perm1024.left >= 0 && perm1024.right <= 1024 && perm1024.top >= 0, "1024: permissions menu fits viewport");
  ok(perm1024.checked.join(",") === "Smart ask", "1024: permissions menu marks current mode");
  await shot("/tmp/pinook-composer-permissions-1024.png");
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.chip-select-menu')`), 3000);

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
