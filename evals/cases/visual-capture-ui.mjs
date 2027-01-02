/**
 * visual-capture-ui — v0.5.0 step 20 Visual Context Capture:
 * Composer/Spotlight/More Menu entries and Ctrl+Shift+4 shortcut, source tabs
 * (Screen/Windows refresh, Browser disabled hint), real clipboard Paste roundtrip,
 * deterministic fixture image Import, annotation editor (Rectangle/Arrow/Pen/
 * Highlight/Text/Redact with pixel-level destructive black flattening, Undo/Clear,
 * colors/stroke width, caption), Copy image (real Electron clipboard + flattened
 * redaction pixel), Save capture (0700/0600 temp store + delete IPC), Attach to
 * composer (image attachment chip + caption sent as image payload to the mock
 * provider), embedded-browser element picker (cancel waiting state + real fixture
 * auto-click pick, prefill selector/caption, crop screenshot, view hides after
 * pick), 1440×920 + 1024×600 fit, RTL sanity with LTR canvas, Forest Terminal
 * recolor, screenshots and zero console errors.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  waitFor,
  waitReady,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("visual-capture-ui");
const temp = makeTempEnv("pi-nook-visual-ui-");
const logs = [];
let mock;
let app;
let fixtureServer;
let fixtureUrl = "";
let fixtureFile = "";
let fixtureDataUrl = "";
let pickPageUrl = (auto) => `${fixtureUrl}/pick?auto=${auto ? 1 : 0}`;

const configRoot = path.join(temp.xdg, "pi-nook");
const capturesDir = path.join(configRoot, "captures");

// ---------- deterministic fixture PNG (320x200 solid amber) ----------
function crc32(buf) {
  const table = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function makePng(width, height, color) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowLen = 1 + width * 3;
  const pixels = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * rowLen;
    pixels[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const off = row + 1 + x * 3;
      pixels[off] = color[0];
      pixels[off + 1] = color[1];
      pixels[off + 2] = color[2];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("tEXt", Buffer.from("Comment\0" + "x".repeat(220), "utf8")),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const fixturePng = makePng(320, 200, [250, 204, 21]);
fixtureDataUrl = `data:image/png;base64,${fixturePng.toString("base64")}`;
fixtureFile = path.join(temp.workspace, "visual-fixture.png");
writeFileSync(fixtureFile, fixturePng);

// ---------- local embedded-browser fixture ----------
function startFixtureServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/pick") {
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>Pick Fixture</title><style>
          body{margin:0;padding:24px;font-family:sans-serif;background:#f8fafc;color:#0f172a}
          h1{font-size:20px;margin:0 0 16px}
          #pick-target{display:inline-block;padding:12px 18px;background:#2563eb;color:#fff;border:0;border-radius:8px;font-size:16px;font-weight:600}
        </style></head><body>
          <main><h1>Pick Fixture</h1><button id="pick-target" class="primary" type="button">Open settings</button></main>
          <script>
            (function () {
              const auto = new URLSearchParams(location.search).get("auto") === "1";
              if (!auto) return;
              const timer = setInterval(function () {
                if (document.querySelector("[data-pi-nook-picker]")) {
                  clearInterval(timer);
                  const target = document.getElementById("pick-target");
                  if (target) target.click();
                }
              }, 40);
            })();
          </script>
        </body></html>`;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(html);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      fixtureUrl = `http://127.0.0.1:${address.port}`;
      resolve(server);
    });
  });
}

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

async function clearToasts() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const clicked = await app.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('.toast-close')];
      buttons.forEach((button) => button.click());
      return buttons.length;
    })()`);
    if (!clicked) break;
    await sleep(80);
  }
  await sleep(120);
}

async function clickSel(selector) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    el.click();
    return true;
  })()`);
  if (!done) throw new Error("Click target not found: " + selector);
  await sleep(100);
}

async function setValue(selector, value) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Input not found: " + selector);
  await sleep(70);
}

async function openVisualViaShortcut() {
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '4', code: 'Digit4', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-capture'))`), 5000);
  await sleep(160);
}

async function closeVisualModal() {
  await app.evaluate(`document.querySelector('.visual-close')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.visual-capture')`), 4000);
  await sleep(140);
}

async function phase() {
  return app.evaluate(`document.querySelector('.visual-capture')?.dataset.phase || ''`);
}

async function tab() {
  return app.evaluate(`document.querySelector('.visual-capture')?.dataset.tab || ''`);
}

async function annotationCount() {
  return Number(await app.evaluate(`document.querySelector('.visual-stage-count')?.getAttribute('data-annotation-count') ?? -1`));
}

async function drawStroke(points) {
  const done = await app.evaluate(`(() => {
    const canvas = document.querySelector('.visual-annotation-canvas');
    if (!canvas) return false;
    const r = canvas.getBoundingClientRect();
    const pts = ${JSON.stringify(points)};
    const fire = (type, p, buttons) => {
      const ev = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 7,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        buttons,
        clientX: r.left + r.width * p[0],
        clientY: r.top + r.height * p[1],
      });
      canvas.dispatchEvent(ev);
    };
    fire('pointerdown', pts[0], 1);
    for (let i = 1; i < pts.length; i += 1) fire('pointermove', pts[i], 1);
    fire('pointerup', pts[pts.length - 1], 0);
    return true;
  })()`);
  if (!done) throw new Error("Canvas not found for drawing");
  await sleep(120);
}

async function canvasPixel(fx, fy) {
  return app.evaluate(`(() => {
    const canvas = document.querySelector('.visual-annotation-canvas');
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(canvas.width * ${fx})));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.floor(canvas.height * ${fy})));
    const d = ctx.getImageData(x, y, 1, 1).data;
    return { width: canvas.width, height: canvas.height, rgba: [d[0], d[1], d[2], d[3]] };
  })()`);
}

async function dataUrlPixel(dataUrl, fx, fy) {
  return app.evaluate(`(async () => {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('image decode failed'));
      img.src = ${JSON.stringify(dataUrl)};
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(canvas.width * ${fx})));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.floor(canvas.height * ${fy})));
    const d = ctx.getImageData(x, y, 1, 1).data;
    return { width: img.naturalWidth, height: img.naturalHeight, rgba: [d[0], d[1], d[2], d[3]] };
  })()`);
}

const isAmber = (rgba) => rgba && Math.abs(rgba[0] - 250) <= 6 && Math.abs(rgba[1] - 204) <= 6 && Math.abs(rgba[2] - 21) <= 6;
const isBlack = (rgba) => rgba && rgba[0] <= 12 && rgba[1] <= 12 && rgba[2] <= 12 && rgba[3] === 255;

async function browserState() {
  return app.evaluate(`window.piDesktop.browser.state()`);
}

async function importFixtureViaFileInput() {
  await app.send("DOM.enable");
  const doc = await app.send("DOM.getDocument", { depth: -1 });
  const node = await app.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: ".visual-file-input" });
  if (!node?.nodeId) throw new Error("visual file input not found");
  await app.send("DOM.setFileInputFiles", { nodeId: node.nodeId, files: [fixtureFile] });
  await waitFor(() => phase().then((p) => p === "annotate"), 8000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-annotation-canvas')) && !document.querySelector('.visual-stage-loading')`), 8000);
  await sleep(220);
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_VISUAL_REPLY", { delayMs: 20 });
  });
  mkdirSync(temp.agentDir, { recursive: true });
  writeFileSync(
    path.join(temp.agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          mock: {
            baseUrl: mock.url,
            apiKey: "mock-key",
            api: "openai-completions",
            authHeader: true,
            models: [{ id: "mock-model", name: "Mock Model", input: ["text", "image"], contextWindow: 1048576, maxTokens: 32768, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    path.join(temp.agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [] }, null, 2),
  );
  writeFileSync(path.join(temp.agentDir, "auth.json"), "{}");
  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "55555555-5555-4555-8555-555555555555",
    prefix: "2026-02-20T00-00-00-000Z",
    turns: [{ text: "Visual capture fixture seed", replyText: "Seed reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: session.file, workspace: temp.workspace, width: 1440, height: 920 });
  fixtureServer = await startFixtureServer();

  app = await launchElectron({
    env: { ...temp.env, PI_NOOK_BROWSER_ALLOW_PRIVATE: "1" },
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0 && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model')`), 15000);
  await sleep(500);

  // 1. Open the embedded browser and load the non-auto fixture page.
  ok(Boolean(await app.evaluate(`Boolean(document.querySelector('.topbar-browser'))`)), "TopBar exposes the quiet browser button");
  await clickSel(".topbar-browser");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.browser-panel'))`), 8000);
  await waitFor(async () => {
    const state = await browserState();
    return state && state.tabs.length >= 1 ? state : null;
  }, 8000);
  const pickCancelUrl = `${fixtureUrl}/pick?auto=0`;
  await app.evaluate(`window.piDesktop.browser.navigate({ url: ${JSON.stringify(pickCancelUrl)} })`);
  await waitFor(async () => {
    const state = await browserState();
    const active = state.tabs.find((item) => item.isActive) || state.tabs.find((item) => item.id === state.activeTabId);
    return active && active.url === pickCancelUrl && !active.loading && active.title === "Pick Fixture" ? state : null;
  }, 15000);
  ok(true, "embedded browser loaded local pick fixture page");

  // 2. Real clipboard copy/read with Electron 45 async ClipboardItem API.
  const copiedFixture = await app.evaluate(`window.piDesktop.visual.copyClipboard(${JSON.stringify(fixtureDataUrl)})`);
  ok(copiedFixture?.ok === true && copiedFixture.bytes === fixturePng.length, "visual.copyClipboard copies fixture PNG through real Electron clipboard");
  const clipboardDataUrl = await app.evaluate(`window.piDesktop.visual.readClipboard()`);
  ok(typeof clipboardDataUrl === "string" && clipboardDataUrl.startsWith("data:image/png;base64,"), "visual.readClipboard returns PNG data URL");
  const clipboardPixel = await dataUrlPixel(clipboardDataUrl, 0.5, 0.5);
  ok(clipboardPixel.width === 320 && clipboardPixel.height === 200 && isAmber(clipboardPixel.rgba), "clipboard PNG roundtrip preserves dimensions and pixels: " + JSON.stringify(clipboardPixel));

  // 3. Composer camera button opens the modal; tabs, refresh, disabled hint, paste, import.
  await clickSel(".composer-visual-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-capture[data-phase="sources"]'))`), 5000);
  await sleep(240);
  const initial = await app.evaluate(`(() => {
    const modal = document.querySelector('.visual-capture');
    const tabs = [...document.querySelectorAll('.visual-tab')];
    return {
      title: document.querySelector('.visual-capture-title')?.textContent?.trim() || '',
      tabs: tabs.map((el) => el.dataset.tab),
      selected: tabs.filter((el) => el.getAttribute('aria-selected') === 'true').map((el) => el.dataset.tab),
      role: modal?.getAttribute('role'),
      ariaModal: modal?.getAttribute('aria-modal'),
      ariaLabel: modal?.getAttribute('aria-labelledby'),
      refresh: Boolean(document.querySelector('.visual-refresh-btn')),
      closeBtn: Boolean(document.querySelector('.visual-close')),
    };
  })()`);
  ok(initial.title === "Visual context" && initial.role === "dialog" && initial.ariaModal === "true" && initial.ariaLabel === "visual-capture-title", "modal is an accessible dialog with title: " + JSON.stringify(initial));
  ok(initial.tabs.join(",") === "screen,windows,browser,paste" && initial.selected.join(",") === "screen", "source tabs are Screen/Windows/Browser/Paste with Screen selected");
  ok(initial.refresh && initial.closeBtn, "sources view exposes refresh and close controls");

  // Screen tab refresh settles (real desktopCapturer may return sources, empty or an error in headless X).
  await clickSel(".visual-refresh-btn");
  const screenSettled = await waitFor(async () => {
    const state = await app.evaluate(`(() => {
      const btn = document.querySelector('.visual-refresh-btn');
      return {
        loading: Boolean(btn?.disabled),
        cards: document.querySelectorAll('.visual-source-card').length,
        empty: Boolean(document.querySelector('.visual-empty')),
        error: document.querySelector('.visual-sources-error')?.textContent?.trim() || '',
      };
    })()`);
    return !state.loading ? state : null;
  }, 12000);
  ok(screenSettled.cards > 0 || screenSettled.empty || Boolean(screenSettled.error), "screen source listing settles into cards, empty or error state: " + JSON.stringify(screenSettled));
  await clickSel('.visual-tab[data-tab="windows"]');
  ok((await tab()) === "windows" && Boolean(await app.evaluate(`Boolean(document.querySelector('.visual-sources')) || Boolean(document.querySelector('.visual-empty')) || Boolean(document.querySelector('.visual-sources-error'))`)), "Windows tab switches and renders its sources panel");

  // Browser tab with an active page: pick button enabled.
  await clickSel('.visual-tab[data-tab="browser"]');
  await waitFor(() => app.evaluate(`document.querySelector('.visual-capture')?.dataset.tab === 'browser'`), 3000);
  await waitFor(() => app.evaluate(`!document.querySelector('.visual-pick-btn')?.disabled`), 5000);
  const browserTabState = await app.evaluate(`({
    enabled: !document.querySelector('.visual-pick-btn')?.disabled,
    hint: document.querySelector('.visual-browser-hint')?.textContent?.trim() || '',
    description: document.querySelector('.visual-browser-desc')?.textContent?.trim() || '',
    hasError: Boolean(document.querySelector('.visual-picker-error')),
  })`);
  ok(browserTabState.enabled && !browserTabState.hint && browserTabState.description.includes("Password fields"), "Browser tab enables picker with an active embedded-browser page: " + JSON.stringify(browserTabState));
  ok(!browserTabState.hasError, "Browser tab starts without picker errors");

  // Paste tab screenshot + real clipboard paste.
  await clickSel('.visual-tab[data-tab="paste"]');
  await sleep(140);
  await shot("visual-sources-1440.png");
  await clickSel(".visual-paste-panel .visual-paste-btn");
  await waitFor(() => phase().then((p) => p === "annotate"), 8000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-annotation-canvas')) && !document.querySelector('.visual-stage-loading')`), 8000);
  await sleep(200);
  const pasted = await app.evaluate(`(() => ({
    name: document.querySelector('.visual-stage-name')?.textContent?.trim() || '',
    dims: document.querySelector('.visual-stage-dims')?.textContent?.trim() || '',
    canvas: (() => { const c = document.querySelector('.visual-annotation-canvas'); return c ? { width: c.width, height: c.height } : null; })(),
    caption: document.querySelector('.visual-caption-input')?.value || '',
  }))()`);
  ok(pasted.name === "clipboard.png" && pasted.dims === "320 × 200" && pasted.canvas?.width === 320 && pasted.canvas?.height === 200, "Paste clipboard image opens the 320×200 stage: " + JSON.stringify(pasted));
  await clickSel(".visual-back-btn");
  await waitFor(() => phase().then((p) => p === "sources"), 4000);
  ok((await tab()) === "paste", "Back to sources returns to the paste tab");

  // Import path via file input.
  await importFixtureViaFileInput();
  const imported = await app.evaluate(`(() => ({
    name: document.querySelector('.visual-stage-name')?.textContent?.trim() || '',
    dims: document.querySelector('.visual-stage-dims')?.textContent?.trim() || '',
    tools: [...document.querySelectorAll('.visual-annotation-tool')].map((el) => el.dataset.tool),
  }))()`);
  ok(imported.name === "visual-fixture.png" && imported.dims === "320 × 200", "Import image opens the fixture stage: " + JSON.stringify(imported));
  ok(imported.tools.join(",") === "rect,arrow,pen,highlight,text,redact", "annotation toolbar exposes all six tools");

  // 4. Annotation editor: colors, widths, all tools, redaction pixel change, undo/clear.
  await clickSel('.visual-annotation-tool[data-tool="rect"]');
  await clickSel('.visual-swatch[data-color="#4fd1c5"]');
  await clickSel('.visual-width-chip[data-width="8"]');
  const optionState = await app.evaluate(`({
    rectActive: document.querySelector('.visual-annotation-tool[data-tool="rect"]')?.getAttribute('aria-pressed') === 'true',
    swatchActive: document.querySelector('.visual-swatch[data-color="#4fd1c5"]')?.classList.contains('is-active'),
    widthActive: document.querySelector('.visual-width-chip[data-width="8"]')?.classList.contains('is-active'),
    toolbar: document.querySelector('.visual-toolbar')?.getAttribute('role'),
  })`);
  ok(optionState.rectActive && optionState.swatchActive && optionState.widthActive && optionState.toolbar === "toolbar", "tool, color and stroke width selection update pressed state: " + JSON.stringify(optionState));
  await clickSel('.visual-width-chip[data-width="4"]');
  await clickSel('.visual-swatch[data-color="#ff5d73"]');

  await drawStroke([[0.06, 0.06], [0.16, 0.06], [0.16, 0.2], [0.06, 0.2]]);
  ok((await annotationCount()) === 1, "rectangle tool adds an annotation");
  await clickSel('.visual-annotation-tool[data-tool="arrow"]');
  await drawStroke([[0.2, 0.1], [0.36, 0.24]]);
  ok((await annotationCount()) === 2, "arrow tool adds an annotation");
  await clickSel('.visual-annotation-tool[data-tool="pen"]');
  await drawStroke([[0.42, 0.1], [0.44, 0.16], [0.47, 0.12], [0.5, 0.18], [0.52, 0.13]]);
  ok((await annotationCount()) === 3, "pen tool adds a freehand annotation");
  await clickSel('.visual-annotation-tool[data-tool="highlight"]');
  await drawStroke([[0.56, 0.1], [0.72, 0.1], [0.72, 0.16], [0.56, 0.16]]);
  ok((await annotationCount()) === 4, "highlight tool adds an annotation");
  await clickSel('.visual-annotation-tool[data-tool="text"]');
  await drawStroke([[0.64, 0.6]]);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-text-input'))`), 3000);
  await setValue(".visual-text-input", "Check this area");
  await clickSel(".visual-text-add");
  await sleep(140);
  ok((await annotationCount()) === 5, "text tool adds a label annotation");

  const basePixel = await canvasPixel(0.5, 0.5);
  ok(isAmber(basePixel.rgba), "canvas center is amber before redaction: " + JSON.stringify(basePixel));

  await clickSel('.visual-annotation-tool[data-tool="redact"]');
  await drawStroke([[0.25, 0.25], [0.5, 0.5], [0.75, 0.75]]);
  ok((await annotationCount()) === 6, "redact tool adds an annotation");
  const redactedPixel = await canvasPixel(0.5, 0.5);
  ok(isBlack(redactedPixel.rgba), "redact paints opaque black over the canvas (pixel changed): " + JSON.stringify(redactedPixel));
  ok((await canvasPixel(0.05, 0.05)).rgba[3] === 255, "redact does not erase alpha elsewhere");

  // Undo removes the redaction and restores the underlying pixel; Clear resets all.
  await clickSel(".visual-undo-btn");
  ok((await annotationCount()) === 5, "Undo removes the last annotation");
  const afterUndoPixel = await canvasPixel(0.5, 0.5);
  ok(isAmber(afterUndoPixel.rgba), "Undo restores the pixel under the redaction: " + JSON.stringify(afterUndoPixel));
  await clickSel(".visual-undo-btn");
  ok((await annotationCount()) === 4, "Undo steps back through earlier annotations");
  await clickSel(".visual-clear-btn");
  ok((await annotationCount()) === 0 && (await canvasPixel(0.5, 0.5)).rgba.some((v, i) => i < 3 && v !== 250), "Clear removes all annotations");
  ok(await app.evaluate(`document.querySelector('.visual-undo-btn')?.disabled && document.querySelector('.visual-clear-btn')?.disabled`), "Undo/Clear disabled once annotations are empty");

  // Keyboard shortcuts: H switches tool, Esc closes text draft first.
  await clickSel('.visual-annotation-tool[data-tool="pen"]');
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true, cancelable: true }))`);
  await sleep(100);
  ok(await app.evaluate(`document.querySelector('.visual-annotation-tool[data-tool="highlight"]')?.getAttribute('aria-pressed') === 'true'`), "keyboard shortcut H switches to the highlight tool");

  // Final redaction + rectangle for copy/attach verification.
  await clickSel('.visual-annotation-tool[data-tool="redact"]');
  await drawStroke([[0.25, 0.25], [0.5, 0.5], [0.75, 0.75]]);
  await clickSel('.visual-annotation-tool[data-tool="rect"]');
  await drawStroke([[0.08, 0.08], [0.18, 0.08], [0.18, 0.2], [0.08, 0.2]]);
  ok((await annotationCount()) === 2, "annotations redrawn for export");
  ok(isBlack((await canvasPixel(0.5, 0.5)).rgba), "redaction remains black after redraw");

  await setValue(".visual-caption-input", "Redacted API key area");
  const captionValue = await app.evaluate(`document.querySelector('.visual-caption-input')?.value || ''`);
  ok(captionValue === "Redacted API key area", "caption textarea keeps user caption");
  await shot("visual-annotate-1440.png");

  // 5. Copy image: toast + real clipboard flattened image with black redaction pixels.
  await clearToasts();
  await clickSel(".visual-copy-btn");
  await waitFor(() => app.evaluate(`document.body.innerText.includes('Image copied to the clipboard')`), 5000);
  ok(true, "Copy image shows the copied toast");
  const exportedClipboard = await app.evaluate(`window.piDesktop.visual.readClipboard()`);
  ok(typeof exportedClipboard === "string" && exportedClipboard.startsWith("data:image/png;base64,") && exportedClipboard !== fixtureDataUrl, "Copy image writes a flattened PNG to the real clipboard");
  const exportedPixel = await dataUrlPixel(exportedClipboard, 0.5, 0.5);
  ok(exportedPixel.width === 320 && exportedPixel.height === 200 && isBlack(exportedPixel.rgba), "exported clipboard PNG keeps redaction black at center: " + JSON.stringify(exportedPixel));
  ok(isAmber((await dataUrlPixel(exportedClipboard, 0.9, 0.9)).rgba), "exported clipboard PNG keeps untouched amber pixels: " + JSON.stringify(await dataUrlPixel(exportedClipboard, 0.9, 0.9)));

  // 6. Save capture to temp store (0700/0600 atomic) and delete IPC validation.
  await clearToasts();
  await clickSel(".visual-save-btn");
  await waitFor(() => app.evaluate(`document.body.innerText.includes('Capture saved to local temp storage')`), 5000);
  ok(existsSync(capturesDir) && (statSync(capturesDir).mode & 0o777) === 0o700, "capture temp dir created with 0700 mode");
  const captureFiles = readdirSync(capturesDir);
  ok(captureFiles.length === 1 && /^cap-[a-z0-9]{6,32}\.png$/.test(captureFiles[0]), "capture saved as cap-*.png: " + JSON.stringify(captureFiles));
  ok(captureFiles.every((name) => !name.endsWith(".tmp") && !name.endsWith(".json")), "capture store has no temp files or metadata sidecars");
  const savedPath = path.join(capturesDir, captureFiles[0]);
  ok((statSync(savedPath).mode & 0o777) === 0o600, "saved capture file is 0600");
  ok(readFileSync(savedPath).subarray(0, 8).toString("hex") === "89504e470d0a1a0a", "saved capture is a PNG");
  const savedId = captureFiles[0].replace(/\.png$/, "");
  const deleted = await app.evaluate(`window.piDesktop.visual.deleteCapture(${JSON.stringify(savedId)})`);
  ok(deleted?.ok === true && deleted.deleted === true && deleted.id === savedId && !existsSync(savedPath), "deleteCapture IPC removes the saved capture");
  const badDelete = await app.evaluate(`window.piDesktop.visual.deleteCapture('../evil')`);
  ok(badDelete?.ok === false && badDelete.deleted === false && !badDelete.error?.includes("\n"), "deleteCapture IPC rejects traversal ids safely: " + JSON.stringify(badDelete));

  // 7. Attach to composer: chip + caption, then send as image payload.
  await clickSel(".visual-attach-btn");
  await waitFor(() => app.evaluate(`!document.querySelector('.visual-capture')`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.composer-attachments .attachment-chip img'))`), 5000);
  await sleep(180);
  const attached = await app.evaluate(`(() => ({
    chips: document.querySelectorAll('.composer-attachments .attachment-chip').length,
    img: Boolean(document.querySelector('.composer-attachments .attachment-chip img')),
    text: document.querySelector('.composer-input')?.value || '',
    toast: document.body.innerText.includes('Visual capture attached to the composer'),
  }))()`);
  ok(attached.chips === 1 && attached.img && attached.text.includes("Redacted API key area") && attached.toast, "Attach to composer adds image chip and inserts caption: " + JSON.stringify(attached));
  await shot("visual-attached-1440.png");
  const requestsBefore = mock.requests.length;
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => mock.requests.length > requestsBefore, 15000);
  await waitReady(app);
  await sleep(220);
  const sent = mock.requests[mock.requests.length - 1];
  const rawSent = JSON.stringify(sent?.payload?.messages || []);
  ok(rawSent.includes("Redacted API key area") && rawSent.includes("image_url") && rawSent.includes("data:image/png"), "sent prompt carries caption text and the flattened PNG image payload");
  ok(await app.evaluate(`document.querySelectorAll('.user-images img').length >= 1`), "user bubble renders the attached image");
  ok(await app.evaluate(`document.querySelectorAll('.composer-attachments .attachment-chip').length === 0 && (document.querySelector('.composer-input')?.value || '') === ''`), "composer clears attachments/text after send");

  // 8. Embedded-browser element picker: cancel waiting state, then real fixture pick.
  await openVisualViaShortcut();
  ok(await app.evaluate(`document.querySelector('.visual-capture')?.dataset.tab === 'screen'`), "Ctrl+Shift+4 opens visual capture from the shortcut");
  await clickSel('.visual-tab[data-tab="browser"]');
  await waitFor(() => app.evaluate(`!document.querySelector('.visual-pick-btn')?.disabled`), 5000);
  await clickSel(".visual-pick-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-picker-waiting'))`), 4000);
  const waiting = await app.evaluate(`({
    phase: document.querySelector('.visual-capture')?.dataset.phase || '',
    title: document.querySelector('.visual-picker-title')?.textContent?.trim() || '',
    hint: document.querySelector('.visual-picker-hint')?.textContent?.trim() || '',
    cancel: document.querySelector('.visual-pick-cancel')?.textContent?.trim() || '',
    spinner: Boolean(document.querySelector('.visual-picker-waiting .spinner')),
  })`);
  ok(waiting.phase === "picking" && waiting.title.includes("Select an element") && waiting.hint.includes("Esc or right-click") && waiting.cancel === "Cancel pick", "picker waiting state shows title, hint and Cancel pick: " + JSON.stringify(waiting));
  await clickSel(".visual-pick-cancel");
  await waitFor(() => app.evaluate(`document.querySelector('.visual-capture')?.dataset.phase === 'sources' && document.querySelector('.visual-capture')?.dataset.tab === 'browser'`), 5000);
  await sleep(200);
  const afterCancel = await app.evaluate(`({
    phase: document.querySelector('.visual-capture')?.dataset.phase || '',
    annotate: Boolean(document.querySelector('.visual-annotate-body')),
    error: document.querySelector('.visual-picker-error')?.textContent?.trim() || '',
  })`);
  ok(afterCancel.phase === "sources" && !afterCancel.annotate && !afterCancel.error, "Cancel pick returns to the browser tab without error: " + JSON.stringify(afterCancel));

  const pickUrl = pickPageUrl(true);
  await app.evaluate(`window.piDesktop.browser.navigate({ url: ${JSON.stringify(pickUrl)} })`);
  await waitFor(async () => {
    const state = await browserState();
    const active = state.tabs.find((item) => item.isActive) || state.tabs.find((item) => item.id === state.activeTabId);
    return active && active.url === pickUrl && !active.loading ? state : null;
  }, 12000);
  await clearToasts();
  await clickSel(".visual-pick-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-picker-waiting'))`), 4000);
  const pickOutcome = await waitFor(async () => {
    const currentPhase = await phase();
    if (currentPhase === "annotate") return { ok: true, phase: currentPhase };
    const pickerError = await app.evaluate(`document.querySelector('.visual-picker-error')?.textContent?.trim() || ''`);
    if (currentPhase === "sources" && pickerError) return { ok: false, phase: currentPhase, pickerError };
    return null;
  }, 20000).catch(async () => {
    const state = await app.evaluate(`({
      phase: document.querySelector('.visual-capture')?.dataset.phase || '',
      tab: document.querySelector('.visual-capture')?.dataset.tab || '',
      pickerError: document.querySelector('.visual-picker-error')?.textContent?.trim() || '',
      waiting: Boolean(document.querySelector('.visual-picker-waiting')),
      pickDisabled: Boolean(document.querySelector('.visual-pick-btn')?.disabled),
      bodyText: document.querySelector('.visual-capture')?.innerText?.slice(0, 300) || '',
    })`);
    let browser = null;
    try { browser = await browserState(); } catch {}
    return { ok: false, timeout: true, state, browserUrl: browser?.tabs?.find((t) => t.isActive)?.url, viewVisible: browser?.viewVisible };
  });
  ok(pickOutcome.ok === true, "picker completes and opens annotate phase: " + JSON.stringify(pickOutcome));
  if (pickOutcome.ok) {
    await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-annotation-canvas')) && !document.querySelector('.visual-stage-loading')`), 10000);
    await sleep(220);
  }
  const picked = await app.evaluate(`(() => {
    const canvas = document.querySelector('.visual-annotation-canvas');
    return {
      selector: document.querySelector('.visual-element-selector')?.textContent?.trim() || '',
      text: document.querySelector('.visual-element-text')?.textContent?.trim() || '',
      meta: document.querySelector('.visual-element-meta')?.textContent?.trim() || '',
      caption: document.querySelector('.visual-caption-input')?.value || '',
      stageName: document.querySelector('.visual-stage-name')?.textContent?.trim() || '',
      width: canvas?.width || 0,
      height: canvas?.height || 0,
    };
  })()`);
  ok(picked.selector === "#pick-target" && picked.text.includes("Open settings"), "picker prefills safe selector and element text: " + JSON.stringify(picked));
  ok(picked.caption === 'Element: #pick-target — "Open settings"', "picker prefills the element caption: " + picked.caption);
  ok(picked.meta.includes("button") && picked.meta.includes("/pick?auto=1"), "element preview shows tag and sanitized page URL: " + picked.meta);
  ok(picked.width >= 40 && picked.height >= 20 && picked.stageName === "button-element.png", "picker supplies a cropped element screenshot stage: " + JSON.stringify({ width: picked.width, height: picked.height, stageName: picked.stageName }));
  const viewHiddenDuringPick = await browserState();
  ok(viewHiddenDuringPick.viewVisible === false, "embedded browser view hides again while annotating the picked element");
  await closeVisualModal();
  await waitFor(async () => (await browserState()).viewVisible === true, 6000);
  ok(true, "embedded browser view returns after closing the visual modal");

  // 9. Spotlight and More Menu entries.
  await clickSel(".topbar-spotlight");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-input'))`), 4000);
  await setValue(".spotlight-input", "visual context");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.spotlight-item').length > 0`), 4000);
  const spotlightTitles = await app.evaluate(`[...document.querySelectorAll('.spotlight-item .spotlight-item-title')].map((el) => el.textContent?.trim() || '')`);
  ok(spotlightTitles.some((title) => /Capture visual context/i.test(title)), "Spotlight lists the visual capture action: " + JSON.stringify(spotlightTitles));
  await app.evaluate(`[...document.querySelectorAll('.spotlight-item')].find((el) => /Capture visual context/i.test(el.querySelector('.spotlight-item-title')?.textContent || ''))?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-capture'))`), 5000);
  await sleep(160);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.visual-capture')`), 4000);
  ok(true, "Spotlight opens visual capture and Escape closes it");

  await clickSel(".topbar-more-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.dropdown-menu'))`), 3000);
  const moreLabel = await app.evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].find((el) => /Capture visual context/i.test(el.textContent || ''))?.textContent?.trim() || ''`);
  ok(moreLabel.includes("Capture visual context") && moreLabel.includes("Ctrl Shift 4"), "More menu exposes the visual capture item with shortcut: " + moreLabel);
  await app.evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].find((el) => /Capture visual context/i.test(el.textContent || ''))?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-capture'))`), 5000);
  await sleep(160);
  await closeVisualModal();
  ok(true, "More menu opens visual capture");

  // 10. Forest Terminal recolor via theme variables (annotate view).
  await openVisualViaShortcut();
  await clickSel('.visual-tab[data-tab="paste"]');
  await waitFor(() => app.evaluate(`document.querySelector('.visual-capture')?.dataset.tab === 'paste'`), 3000);
  await clickSel(".visual-paste-panel .visual-paste-btn");
  await waitFor(() => phase().then((p) => p === "annotate"), 8000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-annotation-canvas')) && !document.querySelector('.visual-stage-loading')`), 8000);
  await sleep(200);
  const readVisualStyles = () =>
    app.evaluate(`(() => {
      const modal = document.querySelector('.visual-capture');
      const side = document.querySelector('.visual-annotation-side');
      const annotation = document.querySelector('.visual-annotation');
      const tool = document.querySelector('.visual-annotation-tool.is-active');
      return {
        modalBgImage: modal ? getComputedStyle(modal).backgroundImage : '',
        modalBorder: modal ? getComputedStyle(modal).borderColor : '',
        sideBorder: side ? getComputedStyle(side).borderInlineStartColor : '',
        sideBg: side ? getComputedStyle(side).backgroundColor : '',
        annotationBg: annotation ? getComputedStyle(annotation).backgroundColor : '',
        toolBg: tool ? getComputedStyle(tool).backgroundColor : '',
        toolBorder: tool ? getComputedStyle(tool).borderColor : '',
        stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
      };
    })()`);
  const nocturneStyles = await readVisualStyles();
  const forestTheme = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const forest = list.themes.find((theme) => theme.id === 'forest-terminal');
    await window.piDesktop.themes.setActive('forest-terminal');
    return forest ? { bg: forest.tokens.bg.toLowerCase(), accent: forest.tokens.accent.toLowerCase() } : null;
  })()`);
  ok(Boolean(forestTheme), "Forest Terminal theme available");
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(forestTheme?.bg || "")}`), 4000);
  await sleep(240);
  const forestStyles = await readVisualStyles();
  ok(forestStyles.stage === forestTheme.bg, "Forest Terminal --stage active with visual capture open");
  ok(forestStyles.modalBgImage !== nocturneStyles.modalBgImage && forestStyles.modalBorder !== nocturneStyles.modalBorder, `visual capture modal surface recolors under Forest Terminal (${nocturneStyles.modalBorder} -> ${forestStyles.modalBorder})`);
  ok(forestStyles.annotationBg !== nocturneStyles.annotationBg && forestStyles.sideBg !== nocturneStyles.sideBg, `visual capture annotation surfaces recolor under Forest Terminal (${nocturneStyles.sideBg} -> ${forestStyles.sideBg})`);
  ok(forestStyles.sideBorder !== nocturneStyles.sideBorder && forestStyles.toolBg !== nocturneStyles.toolBg && forestStyles.toolBorder !== nocturneStyles.toolBorder, `visual capture borders/controls recolor under Forest Terminal (${nocturneStyles.toolBg} -> ${forestStyles.toolBg})`);
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(180);
  await closeVisualModal();

  // 11. 1024x600 fit + RTL sanity with LTR canvas.
  await metrics(1024, 600);
  await sleep(300);
  await openVisualViaShortcut();
  await clickSel('.visual-tab[data-tab="paste"]');
  await waitFor(() => app.evaluate(`document.querySelector('.visual-capture')?.dataset.tab === 'paste'`), 3000);
  await clickSel(".visual-paste-panel .visual-paste-btn");
  await waitFor(() => phase().then((p) => p === "annotate"), 8000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.visual-annotation-canvas')) && !document.querySelector('.visual-stage-loading')`), 8000);
  await sleep(260);
  const fit = await app.evaluate(`(() => {
    const card = document.querySelector('.visual-capture');
    const side = document.querySelector('.visual-annotation-side');
    const stage = document.querySelector('.visual-annotation');
    const canvas = document.querySelector('.visual-annotation-canvas');
    const rect = (el) => (el ? el.getBoundingClientRect() : null);
    const c = rect(card);
    const s = rect(stage);
    const cv = rect(canvas);
    return {
      card: c ? { left: c.left, top: c.top, right: c.right, bottom: c.bottom, width: c.width, height: c.height } : null,
      cardOverflowX: card ? card.scrollWidth - card.clientWidth : -1,
      sideScrollable: side ? side.scrollHeight >= side.clientHeight : false,
      sideWidth: side ? side.getBoundingClientRect().width : 0,
      stageInside: Boolean(s && c && s.left >= c.left - 1 && s.right <= c.right + 1 && s.bottom <= c.bottom + 1),
      canvasInside: Boolean(cv && s && cv.left >= s.left - 1 && cv.right <= s.right + 1 && cv.top >= s.top - 1 && cv.bottom <= s.bottom + 1 && cv.width > 0 && cv.height > 0),
      attachVisible: Boolean(document.querySelector('.visual-attach-btn')?.getClientRects().length),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(fit.card && fit.card.left >= -1 && fit.card.top >= -1 && fit.card.right <= 1025 && fit.card.bottom <= 601, "visual capture modal stays inside 1024x600 viewport: " + JSON.stringify(fit.card));
  ok(fit.cardOverflowX <= 1 && fit.docOverflow <= 0 && fit.bodyOverflow <= 0, "no horizontal overflow at 1024x600: " + JSON.stringify({ card: fit.cardOverflowX, doc: fit.docOverflow, body: fit.bodyOverflow }));
  ok(fit.sideWidth >= 220 && fit.sideScrollable && fit.stageInside && fit.canvasInside && fit.attachVisible, "annotation stage/canvas/side panel fit at 1024x600: " + JSON.stringify(fit));
  await clearToasts();
  await shot("visual-1024.png");

  // RTL sanity: modal follows RTL, canvas stays LTR.
  await app.evaluate(`(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; })()`);
  await sleep(260);
  const rtl = await app.evaluate(`(() => {
    const modal = document.querySelector('.visual-capture');
    const canvas = document.querySelector('.visual-annotation-canvas');
    const side = document.querySelector('.visual-annotation-side');
    return {
      modalDir: modal ? getComputedStyle(modal).direction : '',
      canvasDir: canvas ? getComputedStyle(canvas).direction : '',
      canvasAttr: canvas?.getAttribute('dir') || '',
      stageNameDir: document.querySelector('.visual-stage-name')?.getAttribute('dir') || '',
      sideBorderInline: side ? parseFloat(getComputedStyle(side).borderInlineStartWidth) : 0,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      cardOverflowX: modal ? modal.scrollWidth - modal.clientWidth : -1,
    };
  })()`);
  ok(rtl.modalDir === "rtl", "visual capture modal follows RTL layout direction");
  ok(rtl.canvasDir === "ltr" && rtl.canvasAttr === "ltr" && rtl.stageNameDir === "ltr", "annotation canvas and stage name stay LTR in RTL: " + JSON.stringify(rtl));
  ok(rtl.sideBorderInline > 0 && rtl.docOverflow <= 0 && rtl.cardOverflowX <= 1, "RTL modal uses logical border and has no horizontal overflow: " + JSON.stringify(rtl));
  await app.evaluate(`(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; })()`);
  await sleep(160);
  await closeVisualModal();

  // 12. No renderer console errors / fatal logs.
  const badConsole = app.consoleEvents.filter((event) => event.type === "error" || event.type === "exception" || event.type === "log-error");
  ok(badConsole.length === 0, "no console errors during visual capture flow: " + JSON.stringify(badConsole.slice(0, 3)));
  const fatalLogs = logs.join("").split("\n").filter((line) => /Unhandled|TypeError|ReferenceError/.test(line));
  ok(fatalLogs.length === 0, "no fatal main/renderer log errors: " + JSON.stringify(fatalLogs.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-2200));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    fixtureServer?.closeAllConnections?.();
    fixtureServer?.close?.();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    mock?.server?.close?.();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  const passed = finish();
  process.exit(passed ? 0 : 1);
}
