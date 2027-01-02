delete process.env.ELECTRON_RUN_AS_NODE;
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const cdpPort = Number(process.env.CDP_PORT || 9407);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-attach-ui-"));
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
async function setComposerText(value) {
  const result = await evaluate(`(() => {
    const el = document.querySelector('.composer-input');
    if (!el) return null;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.setSelectionRange(el.value.length, el.value.length);
    return el.value;
  })()`);
  await sleep(80);
  return result;
}
let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log("FAIL", msg); } else console.log("OK", msg); };

try {
  await connect();
  await metrics(1470, 928);
  await send("Page.bringToFront");
  await waitFor(() => evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model'); })()`), 30000);
  await sleep(1300);

  const geo = await evaluate(`(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect();
    const sidebar = r('.sidebar'), chat = r('.chat-area'), thread = r('.thread'), nook = r('.nook-companion'), composerWrap = r('.composer-wrap'), composer = r('.composer');
    const layers = [...document.querySelectorAll('.nook-pose-wrap')];
    const styles = layers.map((el) => ({ active: el.classList.contains('is-active'), opacity: Number(getComputedStyle(el).opacity), transition: getComputedStyle(el).transitionDuration, pose: el.querySelector('.nook-pose')?.getAttribute('class') || '' }));
    const stage = document.querySelector('.nook-stage');
    return {
      sidebarRight: sidebar.right, threadLeft: thread.left, chatMidY: chat.top + chat.height / 2, composerWrapMidY: composerWrap ? composerWrap.top + composerWrap.height / 2 : 0, composerBottom: composer ? composer.bottom : 0,
      nook: nook && { left: nook.left, right: nook.right, top: nook.top, bottom: nook.bottom, width: nook.width, cx: nook.left + nook.width / 2, cy: nook.top + nook.height / 2 },
      layers: layers.length, activeLayers: styles.filter((s) => s.active).length, styles,
      hasStage: Boolean(stage), oldImgs: document.querySelectorAll('.nook-state').length,
      gapMid: sidebar.right + (thread.left - sidebar.right) / 2,
      state: document.querySelector('.nook-companion')?.dataset.state,
    };
  })()`);
  console.log("GEO", JSON.stringify(geo));
  ok(geo.nook && geo.nook.left >= geo.sidebarRight - 0.5, "nook stays inside gutter on left");
  ok(geo.nook && geo.nook.right <= geo.threadLeft + 0.5, "nook stays inside gutter on right");
  ok(Math.abs(geo.nook.cx - geo.gapMid) < 2, "nook horizontally centered in gap");
  ok(Math.abs(geo.nook.bottom - geo.composerBottom) <= 1, "nook bottom anchored to composer baseline");
  ok(geo.layers === 13 && geo.activeLayers === 1, "13 layered poses, 1 active");
  ok(geo.hasStage && geo.oldImgs === 0, "Nook renders as layered HTML stage (no flat-pack imgs)");
  ok(geo.styles.every((s) => s.transition.includes("0.42s")), "pose crossfade transitions configured");
  ok(geo.styles.filter((s) => s.active)[0]?.pose.includes("nook-pose-rest"), "rest pose is active at idle");

  // Mention popover: @read -> pick README.md, Enter selects and must not send.
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "@read" });
  await waitFor(() => evaluate(`document.querySelectorAll('.mention-item').length > 0`), 5000);
  const mentionInfo = await evaluate(`(() => ({
    items: [...document.querySelectorAll('.mention-item')].map((el) => el.getAttribute('title')),
    head: document.querySelector('.mention-popover-head')?.textContent,
    usersBefore: document.querySelectorAll('.message-user').length,
  }))()`);
  console.log("MENTION", JSON.stringify(mentionInfo));
  ok(mentionInfo.items.includes("README.md"), "mention list finds README.md");
  ok(!mentionInfo.items.some((p) => p.startsWith("node_modules/")), "mention list ignores node_modules");
  await shot("/tmp/pinook-mentions.png");
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`document.querySelectorAll('.attachment-chip').length === 1`), 5000);
  const afterPick = await evaluate(`({ value: document.querySelector('.composer-input').value, popover: !!document.querySelector('.mention-popover'), users: document.querySelectorAll('.message-user').length, chips: document.querySelectorAll('.attachment-chip').length })`);
  ok(afterPick.value === "@README.md " && !afterPick.popover, "Enter attaches mention, inserts @link in text and closes popover");
  ok(afterPick.chips === 1, "README mention attached immediately as file chip");
  ok(afterPick.users === mentionInfo.usersBefore, "Enter on mention popover did not send");

  // Reopen @ menu after README is attached: attached entry leads, shows nicely and mentions without re-attaching.
  await evaluate(`(() => { const el = document.querySelector('.composer-input'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); })()`);
  await send("Input.insertText", { text: "@" });
  await waitFor(() => evaluate(`document.querySelectorAll('.mention-item.is-attached').length > 0 && document.querySelectorAll('.mention-item:not(.is-attached)').length > 0`), 5000);
  const attachedMenu = await evaluate(`(() => {
    const items = [...document.querySelectorAll('.mention-item')];
    return {
      items: items.map((el, idx) => ({
        idx,
        title: el.getAttribute('title'),
        isAttached: el.classList.contains('is-attached'),
        isImage: el.classList.contains('is-image'),
        active: el.classList.contains('is-active'),
        name: el.querySelector('.mention-item-name')?.textContent || "",
        dir: el.querySelector('.mention-item-dir')?.textContent || "",
        kind: el.querySelector('.mention-item-kind')?.textContent || "",
      })),
      chips: document.querySelectorAll('.attachment-chip').length,
      head: document.querySelector('.mention-popover-head')?.textContent || "",
    };
  })()`);
  console.log("MENTION_ATTACHED", JSON.stringify(attachedMenu));
  const attachedItem = attachedMenu.items.find((item) => item.isAttached && item.title === "README.md");
  const firstWorkspaceIdx = attachedMenu.items.findIndex((item) => !item.isAttached);
  ok(Boolean(attachedItem), "reopened @ menu shows attached README as .mention-item.is-attached");
  ok(attachedItem && attachedItem.name === "README.md" && attachedItem.isAttached, "attached mention item shows file name");
  ok(attachedItem && attachedItem.kind.length > 0 && attachedItem.kind !== "file", "attached mention item shows attach badge");
  ok(attachedItem && (firstWorkspaceIdx < 0 || attachedItem.idx < firstWorkspaceIdx), "attached file appears before workspace items");
  ok(attachedItem && attachedItem.idx === 0 && attachedItem.active, "attached mention item is first and active by default");
  ok(attachedMenu.items.filter((item) => item.title === "README.md").length === 1, "attached README is not duplicated in mention list");
  ok(!attachedMenu.items.some((item) => String(item.title).startsWith("/")), "mention titles never expose absolute paths");
  ok(attachedMenu.chips === 1, "reopening @ menu keeps one attachment chip");
  await shot("/tmp/pinook-mentions-attached.png");
  await key("Enter", "Enter", 13);
  const afterAttachedPick = await evaluate(`(() => ({
    value: document.querySelector('.composer-input').value,
    popover: !!document.querySelector('.mention-popover'),
    chips: document.querySelectorAll('.attachment-chip').length,
    users: document.querySelectorAll('.message-user').length,
  }))()`);
  console.log("AFTER_ATTACHED_PICK", JSON.stringify(afterAttachedPick));
  ok(afterAttachedPick.value === "@README.md @README.md " && !afterAttachedPick.popover, "selecting attached mention inserts @token and closes popover");
  ok(afterAttachedPick.chips === 1, "selecting attached mention does not duplicate attachment chip");
  ok(afterAttachedPick.users === mentionInfo.usersBefore, "selecting attached mention did not send");
  ok((await setComposerText("@README.md ")) === "@README.md ", "composer draft restored after attached mention check");
  await send("Input.insertText", { text: "compare attached files" });

  // Attach arbitrary files via file input (text, binary, image).
  const attachResult = await evaluate(`(() => {
    const input = document.querySelector('input[type=file]:not([accept])');
    const dt = new DataTransfer();
    dt.items.add(new File(["# Notes\\nAlpha note content"], "notes.md", { type: "text/markdown" }));
    dt.items.add(new File([new Uint8Array([0, 1, 2, 3, 65, 66, 0])], "data.bin", { type: "application/octet-stream" }));
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
    dt.items.add(new File([png], "dot.png", { type: "image/png" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { accept: input.getAttribute("accept"), count: dt.files.length };
  })()`);
  ok(attachResult.accept === null, "file input accepts any file");
  await waitFor(() => evaluate(`document.querySelectorAll('.attachment-chip').length === 4`), 6000);
  const chips = await evaluate(`(() => ({
    files: [...document.querySelectorAll('.attachment-chip-file')].map((el) => el.textContent),
    images: document.querySelectorAll('.attachment-chip img').length,
    staged: [...document.querySelectorAll('.attachment-chip-file')].map((el) => el.getAttribute('title')),
  }))()`);
  console.log("CHIPS", JSON.stringify(chips));
  ok(chips.files.length === 3 && chips.images === 1, "text, binary and image attachments added on top of README");
  ok(chips.files.some((t) => t.includes("notes.md")) && chips.files.some((t) => t.includes("data.bin")), "file chips show names");
  await shot("/tmp/pinook-attachments.png");

  // Non-workspace picker attachments (text, binary, image) appear in @ menu with name tokens and lead workspace files.
  await setComposerText("");
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "@" });
  await waitFor(() => evaluate(`document.querySelectorAll('.mention-item.is-attached').length >= 4`), 5000);
  const pickerMenu = await evaluate(`(() => {
    const items = [...document.querySelectorAll('.mention-item')];
    const attached = items.filter((el) => el.classList.contains('is-attached'));
    return {
      attachedTitles: attached.map((el) => el.getAttribute('title')),
      attachedNames: attached.map((el) => el.querySelector('.mention-item-name')?.textContent || ""),
      images: attached.filter((el) => el.classList.contains('is-image')).map((el) => el.getAttribute('title')),
      firstAttachedIdx: items.findIndex((el) => el.classList.contains('is-attached')),
      firstWorkspaceIdx: items.findIndex((el) => !el.classList.contains('is-attached')),
      chips: document.querySelectorAll('.attachment-chip').length,
      popover: !!document.querySelector('.mention-popover'),
    };
  })()`);
  console.log("MENTION_ATTACHED_PICKER", JSON.stringify(pickerMenu));
  ok(
    ["README.md", "notes.md", "data.bin", "dot.png"].every((title) => pickerMenu.attachedTitles.includes(title)),
    "all attached files (workspace + picker) appear in @ menu",
  );
  ok(pickerMenu.attachedNames.includes("notes.md") && pickerMenu.attachedNames.includes("data.bin"), "picker text/binary attachments show names");
  ok(pickerMenu.images.includes("dot.png"), "attached image keeps is-image affordance");
  ok(!pickerMenu.attachedTitles.some((title) => String(title).startsWith("/")), "picker attachments never expose absolute staged paths");
  ok(
    pickerMenu.firstAttachedIdx === 0 && (pickerMenu.firstWorkspaceIdx < 0 || pickerMenu.firstAttachedIdx < pickerMenu.firstWorkspaceIdx),
    "attached files lead before workspace files",
  );
  ok(pickerMenu.chips === 4 && pickerMenu.popover, "@ menu preview keeps attachment chips unchanged");
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await sleep(120);
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.mention-popover')`), 3000);
  await setComposerText("@README.md compare attached files");

  await evaluate(`document.querySelector('.composer-input').focus()`);
  await sleep(80);
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`(() => { const users = [...document.querySelectorAll('.message-user')]; return users.length >= 2 && users[users.length - 1].querySelector('.user-files')?.children.length === 3; })()`), 12000);
  await waitFor(() => evaluate(`mockRequestsReady = true`), 100);
  // wait for mock request and agent settle
  const startWait = Date.now();
  while (Date.now() - startWait < 15000) {
    if (mockRequests.length > 0) {
      const busy = await evaluate(`document.querySelector('.titlebar-status')?.textContent || ''`);
      if (busy.includes("Ready")) break;
    }
    await sleep(150);
  }
  const bubble = await evaluate(`(() => {
    const user = [...document.querySelectorAll('.message-user')].pop();
    return {
      text: user?.querySelector('.user-text')?.textContent || "",
      mentions: [...(user?.querySelectorAll('.user-mention-link') || [])].map((el) => el.textContent),
      files: [...(user?.querySelectorAll('.user-file-chip') || [])].map((el) => el.textContent),
      images: user?.querySelectorAll('.user-images img').length || 0,
      bodyHasMarker: (user?.textContent || "").includes("pi_nook_attachments"),
    };
  })()`);
  console.log("BUBBLE", JSON.stringify(bubble));
  ok(bubble.text === "@README.md compare attached files", "user bubble keeps @mention link in text");
  ok(bubble.mentions.length === 1 && bubble.mentions[0] === "@README.md", "mention rendered as inline link");
  ok(bubble.files.length === 3, "user bubble renders 3 file chips (README + notes + binary)");
  ok(bubble.images === 1, "user bubble renders image");
  ok(!bubble.bodyHasMarker, "attachment marker hidden from user bubble");

  const req = mockRequests[mockRequests.length - 1];
  const userMessages = (req.messages || []).filter((m) => m.role === "user");
  const textOf = (m) => (typeof m?.content === "string" ? m.content : (m?.content || []).map((p) => (typeof p === "string" ? p : p.text || "")).join("\n"));
  const lastUser = [...userMessages].reverse().find((m) => textOf(m).includes("@README.md compare attached files")) || userMessages[userMessages.length - 1];
  const rawText = textOf(lastUser);
  const rawJson = JSON.stringify(lastUser?.content || "");
  console.log("MOCK_USER_TEXT_HEAD", rawText.slice(0, 900));
  ok(rawText.startsWith("@README.md compare attached files"), "prompt text sent to model with @link");
  ok(rawText.includes("Read me carefully."), "README mention content sent");
  ok(rawText.includes("Alpha note content") && rawText.includes('name="notes.md"'), "attached text file content sent");
  ok(rawText.includes('name="data.bin"') && rawText.includes(path.join(agentDir, "attachments")), "binary attachment staged path sent");
  ok(rawJson.includes("image_url") || rawJson.includes("data:image/png"), "image sent as native image content");
  const stagedDir = path.join(agentDir, "attachments");
  const stagedFiles = existsSync(stagedDir) ? readdirSync(stagedDir) : [];
  ok(stagedFiles.some((name) => name.endsWith("data.bin")), "binary staged in agentDir/attachments");
  const stagedContent = stagedFiles.find((name) => name.endsWith("data.bin"));
  ok(stagedContent && readFileSync(path.join(stagedDir, stagedContent)).equals(Buffer.from([0, 1, 2, 3, 65, 66, 0])), "staged binary content intact");
  const mentionMeta = rawText.match(/name="README\.md"[^>]*relative|name="README\.md"/);
  ok(Boolean(mentionMeta), "README mention resolved into attachment block");

  // Two colliding attached photos (both named image.png) must both appear in the @ menu,
  // insert distinct tokens, and be sent together in one prompt.
  await setComposerText("");
  const photoInputs = [];
  for (let i = 0; i < 2; i++) {
    const res = await evaluate(`(() => {
      const input = document.querySelector('input[type=file]:not([accept])');
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([png], "image.png", { type: "image/png", lastModified: ${i + 1} }));
      const count = dt.files.length;
      const names = Array.from(dt.files).map((f) => f.name);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return { count, names };
    })()`);
    photoInputs.push(res);
    await sleep(200);
  }
  const photoInput = {
    count: photoInputs.reduce((sum, r) => sum + r.count, 0),
    names: photoInputs.flatMap((r) => r.names),
  };
  console.log("PHOTO_INPUT", JSON.stringify({ photoInput, perInput: photoInputs }));
  ok(photoInput.count === 2 && photoInput.names.length === 2 && photoInput.names.every((name) => name === "image.png"), "two colliding photos selected in file input");
  await waitFor(() => evaluate(`document.querySelectorAll('.attachment-chip img').length === 2 && document.querySelectorAll('.attachment-chip-file').length === 0`), 6000);
  const usersBeforePhotoMentions = await evaluate(`document.querySelectorAll('.message-user').length`);
  await evaluate(`document.querySelector('.composer-input').focus()`);
  await send("Input.insertText", { text: "@" });
  await waitFor(() => evaluate(`document.querySelectorAll('.mention-item.is-attached').length === 2 && document.querySelector('.mention-item.is-active .mention-item-name')?.textContent === "image.png"`), 5000);
  const photoMenu = await evaluate(`(() => {
    const items = [...document.querySelectorAll('.mention-item')];
    const attached = items.filter((el) => el.classList.contains('is-attached'));
    return {
      attachedCount: attached.length,
      titles: attached.map((el) => el.getAttribute('title')),
      names: attached.map((el) => el.querySelector('.mention-item-name')?.textContent || ""),
      images: attached.filter((el) => el.classList.contains('is-image')).map((el) => el.getAttribute('title')),
      chipImages: document.querySelectorAll('.attachment-chip img').length,
      chipFiles: document.querySelectorAll('.attachment-chip-file').length,
      activeName: items.find((el) => el.classList.contains('is-active'))?.querySelector('.mention-item-name')?.textContent || "",
      popover: !!document.querySelector('.mention-popover'),
    };
  })()`);
  console.log("MENTION_COLLIDING_PHOTOS", JSON.stringify(photoMenu));
  ok(photoMenu.attachedCount === 2, "both colliding attached photos appear in @ menu");
  ok(photoMenu.titles.includes("image.png") && photoMenu.titles.includes("image-2.png"), "colliding photo titles carry distinct mention tokens");
  ok(photoMenu.names.includes("image.png") && photoMenu.names.includes("image-2.png"), "colliding photo labels are distinct");
  ok(photoMenu.images.length === 2 && photoMenu.images.includes("image.png") && photoMenu.images.includes("image-2.png"), "both colliding photo entries keep is-image affordance");
  ok(photoMenu.chipImages === 2 && photoMenu.chipFiles === 0, "both attached photos keep their chips");
  ok(!photoMenu.titles.some((title) => String(title).startsWith("/")), "colliding photo tokens never expose absolute paths");
  ok(photoMenu.activeName === "image.png" && photoMenu.popover, "first colliding photo is active by default");

  // Pick the first token with Enter, then pick the disambiguated second token via ArrowDown + Enter.
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`document.querySelector('.composer-input').value === "@image.png "`), 4000);
  await evaluate(`(() => { const el = document.querySelector('.composer-input'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); })()`);
  await send("Input.insertText", { text: "@" });
  await waitFor(() => evaluate(`document.querySelector('.mention-popover') && document.querySelector('.mention-item.is-active .mention-item-name')?.textContent === "image.png"`), 5000);
  await key("ArrowDown", "ArrowDown", 40);
  await waitFor(() => evaluate(`document.querySelector('.mention-item.is-active .mention-item-name')?.textContent === "image-2.png"`), 3000);
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate(`document.querySelector('.composer-input').value === "@image.png @image-2.png " && !document.querySelector('.mention-popover')`), 4000);
  const photoDraft = await evaluate(`({ value: document.querySelector('.composer-input').value, chips: document.querySelectorAll('.attachment-chip img').length, users: document.querySelectorAll('.message-user').length })`);
  console.log("PHOTO_DRAFT", JSON.stringify(photoDraft));
  ok(photoDraft.value === "@image.png @image-2.png ", "selecting both colliding photos inserts distinct mention tokens");
  ok(photoDraft.chips === 2 && photoDraft.users === usersBeforePhotoMentions, "mentioning colliding photos keeps both chips and does not send or duplicate");

  await evaluate(`(() => { const el = document.querySelector('.composer-input'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); })()`);
  await send("Input.insertText", { text: "compare both photos" });
  await waitFor(() => evaluate(`document.querySelector('.composer-input').value === "@image.png @image-2.png compare both photos"`), 3000);
  const usersBeforePhotoSend = await evaluate(`document.querySelectorAll('.message-user').length`);
  const beforePhotoRequests = mockRequests.length;
  await key("Enter", "Enter", 13);
  await waitFor(
    () => evaluate(`document.querySelectorAll('.message-user').length > ${usersBeforePhotoSend}`),
    12000,
  );
  const photoSendStart = Date.now();
  while (Date.now() - photoSendStart < 15000) {
    if (mockRequests.length > beforePhotoRequests) {
      const busy = await evaluate(`document.querySelector('.titlebar-status')?.textContent || ''`);
      if (busy.includes("Ready")) break;
    }
    await sleep(150);
  }
  const photoBubble = await evaluate(`(() => {
    const user = [...document.querySelectorAll('.message-user')].pop();
    return {
      text: user?.querySelector('.user-text')?.textContent || "",
      mentions: [...(user?.querySelectorAll('.user-mention-link') || [])].map((el) => el.textContent),
      mentionImages: [...(user?.querySelectorAll('.user-mention-link.is-image') || [])].length,
      images: user?.querySelectorAll('.user-images img').length || 0,
      files: user?.querySelectorAll('.user-file-chip').length || 0,
      bodyHasMarker: (user?.textContent || "").includes("pi_nook_attachments"),
    };
  })()`);
  console.log("PHOTO_BUBBLE", JSON.stringify(photoBubble));
  ok(photoBubble.text === "@image.png @image-2.png compare both photos", "user bubble keeps both colliding mention tokens");
  ok(photoBubble.mentions.length === 2 && photoBubble.mentions[0] === "@image.png" && photoBubble.mentions[1] === "@image-2.png", "both colliding mentions render as inline links");
  ok(photoBubble.mentionImages === 2, "both colliding mention links keep image affordance");
  ok(photoBubble.images === 2, "user bubble renders both colliding attached photos");
  ok(photoBubble.files === 0 && !photoBubble.bodyHasMarker, "image-only prompt adds no file chips or attachment marker");

  const photoReq = mockRequests[mockRequests.length - 1];
  const photoUserMessages = (photoReq.messages || []).filter((m) => m.role === "user");
  const photoLastUser =
    [...photoUserMessages].reverse().find((m) => textOf(m).includes("@image.png @image-2.png compare both photos")) ||
    photoUserMessages[photoUserMessages.length - 1];
  const photoRawText = textOf(photoLastUser);
  const photoRawJson = JSON.stringify(photoLastUser?.content || "");
  const photoImageUrls = (photoRawJson.match(/image_url/g) || []).length;
  const photoDataUrls = (photoRawJson.match(/data:image\/png/g) || []).length;
  console.log("PHOTO_MOCK_HEAD", photoRawText.slice(0, 400));
  ok(photoRawText.startsWith("@image.png @image-2.png compare both photos"), "prompt sent to model references both colliding mention tokens");
  ok(photoRawText.includes("@image.png") && photoRawText.includes("@image-2.png"), "both colliding tokens present in model prompt");
  ok(Math.max(photoImageUrls, photoDataUrls) >= 2, `both colliding photos sent as native image content (image_url=${photoImageUrls}, data=${photoDataUrls})`);

  // Verify state crossfade transition in CSS (simulate a state swap).
  const trans = await evaluate(`(async () => {
    const root = document.querySelector('.nook-companion');
    const layers = [...document.querySelectorAll('.nook-pose-wrap')];
    const rest = layers.find((el) => el.querySelector('.nook-pose-rest'));
    const study = layers.find((el) => el.querySelector('.nook-pose-work-study'));
    let active = layers.find((el) => el.classList.contains('is-active'));
    if (!active) {
      rest.classList.add('is-active');
      await new Promise((r) => setTimeout(r, 520));
      active = rest;
    }
    const target = active === rest ? study : rest;
    active.classList.remove('is-active'); target.classList.add('is-active'); root.dataset.state = 'work-study';
    await new Promise((r) => setTimeout(r, 150));
    const mid = { rest: Number(getComputedStyle(rest).opacity), study: Number(getComputedStyle(study).opacity) };
    const midActive = Number(getComputedStyle(active).opacity);
    const midTarget = Number(getComputedStyle(target).opacity);
    await new Promise((r) => setTimeout(r, 560));
    const end = { rest: Number(getComputedStyle(rest).opacity), study: Number(getComputedStyle(study).opacity) };
    return { mid, midActive, midTarget, end, activeIsRest: active === rest, activeAnimations: root.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length };
  })()`);
  console.log("TRANSITION", JSON.stringify(trans));
  ok(trans.midActive > 0 && trans.midActive < 1 && trans.midTarget > 0 && trans.midTarget < 1, "crossfade mid-transition has both layers visible");
  ok(trans.end.rest === (trans.activeIsRest ? 0 : 1) && trans.end.study === (trans.activeIsRest ? 1 : 0), "crossfade completes cleanly");
  ok(trans.activeAnimations > 0, "active pose runs stepped animations");

  await metrics(1470, 928);
  await sleep(300);
  await shot("/tmp/pinook-nook-transparent.png");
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
console.log(fail ? `FAILED ${fail}` : "ATTACHMENTS_UI_OK");
process.exit(fail ? 1 : 0);
