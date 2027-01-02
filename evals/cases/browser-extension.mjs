import http from "node:http";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "../../node_modules/esbuild/lib/main.js";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { makeExtensionRecorder } from "../lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const extensionPath = new URL("../../agent/extensions/browser.ts", import.meta.url).pathname;
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const savedUrl = process.env.PI_NOOK_BROWSER_URL;
const savedToken = process.env.PI_NOOK_BROWSER_TOKEN;
delete process.env.PI_NOOK_BROWSER_URL;
delete process.env.PI_NOOK_BROWSER_TOKEN;

try {
  // Without bridge env the extension is inert (TUI / external Pi unaffected).
  const inactive = makeExtensionRecorder();
  const inactiveExt = await jiti.import(extensionPath);
  inactiveExt.default(inactive.pi);
  assert(Object.keys(inactive.tools).length === 0, "no tools without bridge env");

  // Non-loopback URLs and missing tokens are ignored.
  process.env.PI_NOOK_BROWSER_URL = "http://example.com:1234";
  process.env.PI_NOOK_BROWSER_TOKEN = "token";
  const invalidHost = makeExtensionRecorder();
  (await jiti.import(extensionPath)).default(invalidHost.pi);
  assert(Object.keys(invalidHost.tools).length === 0, "non-loopback bridge URL ignored");
  process.env.PI_NOOK_BROWSER_URL = "http://127.0.0.1:1234";
  delete process.env.PI_NOOK_BROWSER_TOKEN;
  const noToken = makeExtensionRecorder();
  (await jiti.import(extensionPath)).default(noToken.pi);
  assert(Object.keys(noToken.tools).length === 0, "missing token disables extension");

  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") : {};
      const url = new URL(req.url || "/", "http://127.0.0.1");
      requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, auth: req.headers.authorization });
      const send = (payload) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.headers.authorization !== "Bearer test-token-123") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      if (url.pathname === "/open") {
        send({
          ok: true,
          tab: { id: "tab-1", url: body.url, title: "Fixture Page", loading: false },
          snapshot: {
            title: "Fixture Page",
            url: body.url,
            text: "Hello from fixture",
            elements: [
              { ref: "e1", tag: "a", role: "link", name: "Go", href: "http://127.0.0.1/go" },
              { ref: "e2", tag: "input", role: "text", name: "Name", placeholder: "Your name", type: "text" },
            ],
          },
        });
        return;
      }
      if (url.pathname === "/search") {
        send({
          ok: true,
          query: body.query,
          provider: "searxng",
          cached: false,
          tookMs: 12,
          results: [{ title: "Quartz One", url: "http://127.0.0.1/target", snippet: "Quartz snippet", provider: "searxng", domain: "127.0.0.1" }],
          errors: [],
        });
        return;
      }
      if (url.pathname === "/vision/diff") {
        if (!body.beforePngBase64 || !body.afterPngBase64) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "missing screenshots" }));
          return;
        }
        send({ ok: true, width: 800, height: 600, changedPixels: 120, totalPixels: 480000, changedPercent: 0.025, meanDelta: 1.2, bbox: { x: 4, y: 6, width: 20, height: 10 }, diffPngBase64: "ZGlmZi1wbmc=" });
        return;
      }
      if (url.pathname === "/screenshot") {
        send({ ok: true, tabId: "tab-1", url: "http://127.0.0.1/", title: "Fixture Page", width: 800, height: 600, mimeType: "image/png", data: "iVBORw0KGgo=" });
        return;
      }
      if (url.pathname === "/tabs") {
        send({ ok: true, tabs: [{ id: "tab-1", url: "http://127.0.0.1/", title: "Fixture Page", isActive: true }] });
        return;
      }
      if (url.pathname === "/extract") {
        send({ ok: true, title: "Fixture Page", url: "http://127.0.0.1/", byline: "Author", excerpt: "Excerpt", markdown: "# Heading\n\nReadable body text.", links: [], truncated: false });
        return;
      }
      if (url.pathname === "/console") {
        send({ ok: true, entries: [{ level: "error", text: "BOOM", url: "http://127.0.0.1/" }] });
        return;
      }
      if (url.pathname === "/network") {
        send({ ok: true, entries: [{ method: "GET", url: "http://127.0.0.1/api", status: 200, mimeType: "application/json", startedAt: 1, endedAt: 5 }] });
        return;
      }
      send({ ok: true, snapResult: true });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  process.env.PI_NOOK_BROWSER_URL = `http://127.0.0.1:${port}`;
  process.env.PI_NOOK_BROWSER_TOKEN = "test-token-123";
  const recorder = makeExtensionRecorder();
  (await jiti.import(extensionPath)).default(recorder.pi);
  const names = Object.keys(recorder.tools).sort();
  const expected = [
    "browser_back",
    "browser_click",
    "browser_console",
    "browser_extract",
    "browser_forward",
    "browser_network",
    "browser_open",
    "browser_press",
    "browser_reload",
    "browser_screenshot",
    "browser_scroll",
    "browser_search",
    "browser_snapshot",
    "browser_tabs",
    "browser_type",
    "browser_visual_diff",
    "browser_wait",
  ];
  assert(JSON.stringify(names) === JSON.stringify(expected), "tool set matches: " + names.join(","));
  assert(!names.some((name) => name.includes("evaluate") || name.includes("script")), "no arbitrary evaluate tool exposed");
  assert(names.every((name) => recorder.tools[name].defaultActive === true && recorder.tools[name].executionMode === "sequential"), "tools active and sequential");

  const openResult = await recorder.tools.browser_open.execute("call-1", { url: "http://127.0.0.1/" });
  const openText = openResult.content[0].text;
  assert(openText.includes("Fixture Page") && openText.includes("[e1] link \"Go\"") && openText.includes("[e2] text \"Name\""), "browser_open formats snapshot: " + openText);
  assert(requests[0].auth === "Bearer test-token-123" && requests[0].body.url === "http://127.0.0.1/", "bridge request carries bearer token and body");

  const searchResult = await recorder.tools.browser_search.execute("call-2", { query: "quartz", limit: 3 });
  assert(searchResult.content[0].text.includes("Provider: searxng") && searchResult.content[0].text.includes("Quartz One") && searchResult.content[0].text.includes("http://127.0.0.1/target"), "browser_search formats results");

  const shotResult = await recorder.tools.browser_screenshot.execute("call-3", {});
  assert(shotResult.content.length === 2 && shotResult.content[1].type === "image" && shotResult.content[1].mimeType === "image/png" && shotResult.content[1].data === "iVBORw0KGgo=", "browser_screenshot returns image content block");
  const saveVisual = await recorder.tools.browser_visual_diff.execute("call-v1", { action: "save", name: "home" });
  assert(saveVisual.content[0].text.includes('Saved Vision baseline "home"') && saveVisual.details.count === 1, "visual diff saves baseline");
  const compareVisual = await recorder.tools.browser_visual_diff.execute("call-v2", { action: "compare", name: "home" });
  assert(compareVisual.content[0].text.includes("0.025% pixels changed") && compareVisual.content[1]?.type === "image" && compareVisual.content[1].data === "ZGlmZi1wbmc=", "visual diff compare returns stats + diff image: " + compareVisual.content[0].text);
  assert(compareVisual.details.bbox.x === 4 && compareVisual.details.changedPixels === 120, "visual diff details");
  const listVisual = await recorder.tools.browser_visual_diff.execute("call-v3", { action: "list" });
  assert(listVisual.content[0].text.includes("- home · 800x600"), "visual diff lists baselines");
  const clearVisual = await recorder.tools.browser_visual_diff.execute("call-v4", { action: "clear" });
  assert(clearVisual.details.cleared === 1, "visual diff clears baselines");
  const compareMissing = await recorder.tools.browser_visual_diff.execute("call-v5", { action: "compare", name: "home" }).catch((error) => ({ error }));
  assert(String(compareMissing.error?.message || "").includes("No Vision baseline"), "visual diff missing baseline error");

  const extractResult = await recorder.tools.browser_extract.execute("call-4", { maxChars: 5000 });
  assert(extractResult.content[0].text.includes("# Heading") && extractResult.content[0].text.includes("Byline: Author"), "browser_extract formats markdown");

  const consoleResult = await recorder.tools.browser_console.execute("call-5", {});
  assert(consoleResult.content[0].text.includes("[error] BOOM"), "browser_console formats entries");
  const networkResult = await recorder.tools.browser_network.execute("call-6", {});
  assert(networkResult.content[0].text.includes("GET http://127.0.0.1/api → 200"), "browser_network formats entries");
  const tabsResult = await recorder.tools.browser_tabs.execute("call-7", { action: "list" });
  assert(tabsResult.content[0].text.includes("* tab-1") && tabsResult.content[0].text.includes("Fixture Page"), "browser_tabs formats list");

  // INT-03: BrowserManager enforces the SSRF/DNS policy on redirects, link clicks,
  // JS navigations, window.open and direct navigate/openUrl/createTab calls.
  {
    const tmpBrowser = mkdtempSync(path.join(os.tmpdir(), "browser-ssrf-eval-"));
    const savedAllowPrivate = process.env.PI_NOOK_BROWSER_ALLOW_PRIVATE;
    delete process.env.PI_NOOK_BROWSER_ALLOW_PRIVATE;
    try {
      const stubPath = path.join(tmpBrowser, "electron-stub.mjs");
      writeFileSync(
        stubPath,
        `import { EventEmitter } from "node:events";
class FakeDebugger extends EventEmitter {
  attach() {}
  detach() {}
  async sendCommand() { return {}; }
}
class FakeSession {
  setPermissionRequestHandler() {}
  setPermissionCheckHandler() {}
  on() {}
  async setProxy() {}
  constructor() {
    this.webRequestHandler = null;
    this.webRequest = {
      onBeforeRequest: (_filter, handler) => {
        this.webRequestHandler = handler;
      },
    };
  }
}
export class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.url = "about:blank";
    this.title = "";
    this.debugger = new FakeDebugger();
    this.session = new FakeSession();
    this.openHandler = null;
    this.loadCalls = [];
    this.destroyed = false;
    this.historyEntries = [];
    this.historyIndex = 0;
    createdWebContents.push(this);
  }
  setUserAgent() {}
  setWebRTCIPHandlingPolicy() {}
  setWindowOpenHandler(fn) { this.openHandler = fn; }
  async loadURL(url) { this.loadCalls.push(url); this.url = url; }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  isDestroyed() { return this.destroyed; }
  close() { this.destroyed = true; this.emit("destroyed"); }
  reload() { this.loadCalls.push("reload:" + this.url); }
  get navigationHistory() {
    const self = this;
    return {
      canGoBack: () => self.historyIndex > 0,
      canGoForward: () => self.historyIndex < self.historyEntries.length - 1,
      getActiveIndex: () => self.historyIndex,
      getEntryAtIndex: (index) => self.historyEntries[index] || null,
      goBack: () => { self.historyIndex -= 1; },
      goForward: () => { self.historyIndex += 1; },
    };
  }
}
export const createdWebContents = [];
export const app = { on() {}, removeListener() {}, getPath() { return ${JSON.stringify(tmpBrowser)}; } };
export class BrowserWindow {}
export class WebContentsView {
  constructor() {
    this.webContents = new FakeWebContents();
  }
  setBackgroundColor() {}
  setBounds() {}
  setVisible() {}
  setBorderRadius() {}
}
`,
        "utf8",
      );
      const bundlePath = path.join(tmpBrowser, "browser-mod.mjs");
      await build({
        entryPoints: [new URL("../../electron/browser.ts", import.meta.url).pathname],
        bundle: true,
        format: "esm",
        outfile: bundlePath,
        platform: "node",
        logLevel: "silent",
        plugins: [
          {
            name: "stub-electron",
            setup(b) {
              b.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "stub-electron" }));
              b.onLoad({ filter: /.*/, namespace: "stub-electron" }, () => ({
                contents: `const load = new Function("u", "return import(u)");\nconst mod = await load(${JSON.stringify(pathToFileURL(stubPath).href)});\nexport const app = mod.app;\nexport const BrowserWindow = mod.BrowserWindow;\nexport const WebContentsView = mod.WebContentsView;`,
                loader: "js",
              }));
            },
          },
        ],
      });
      const browserMod = await import(pathToFileURL(bundlePath).href);
      const stubMod = await import(pathToFileURL(stubPath).href);
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const agentDir = path.join(tmpBrowser, "agent");
      mkdirSync(agentDir, { recursive: true });
      const manager = new browserMod.BrowserManager({ agentDir });
      try {
        const tab = await manager.createTab({ url: "http://93.184.216.34/start", activate: true });
        const wc = stubMod.createdWebContents[stubMod.createdWebContents.length - 1];
        assert(wc.loadCalls.includes("http://93.184.216.34/start"), "public initial navigation allowed: " + JSON.stringify(wc.loadCalls));
        assert(typeof wc.session.webRequestHandler === "function", "session webRequest navigation guard registered");
        const runWebRequest = (url) =>
          new Promise((resolve) => {
            wc.session.webRequestHandler({ url, webContentsId: wc.id }, (response) => resolve(response));
          });
        const privateFrameResult = await runWebRequest("http://10.0.0.1/internal");
        assert(privateFrameResult?.cancel === true, "webRequest cancels private frame request");
        assert(/Blocked navigation to private/.test(manager.tabsList().find((item) => item.id === tab.id)?.error || ""), "webRequest block records tab error");
        const fileFrameResult = await runWebRequest("file:///etc/passwd");
        assert(fileFrameResult?.cancel === true, "webRequest cancels non-http frame request");
        const publicFrameResult = await runWebRequest("http://93.184.216.34/asset");
        assert(!publicFrameResult?.cancel, "webRequest allows public frame request: " + JSON.stringify(publicFrameResult));

        // Public -> loopback redirect is prevented synchronously, never loaded, and reported.
        let redirectPrevented = false;
        const loadsBeforeRedirect = wc.loadCalls.length;
        wc.emit("will-redirect", { url: "http://127.0.0.1:9999/secret", preventDefault() { redirectPrevented = true; } }, "http://127.0.0.1:9999/secret", false, true);
        assert(redirectPrevented === true, "will-redirect prevents navigation before async validation");
        await sleep(40);
        assert(!wc.loadCalls.slice(loadsBeforeRedirect).some((u) => u.includes("127.0.0.1")), "loopback redirect never loaded: " + JSON.stringify(wc.loadCalls.slice(loadsBeforeRedirect)));
        const afterRedirect = manager.tabsList().find((item) => item.id === tab.id);
        assert(afterRedirect?.error && /Blocked navigation to private/.test(afterRedirect.error), "blocked redirect error recorded: " + JSON.stringify(afterRedirect?.error));

        // Loopback link click / JS location change (will-navigate) is blocked.
        let clickPrevented = false;
        const loadsBeforeClick = wc.loadCalls.length;
        wc.emit("will-navigate", { url: "http://127.0.0.1:8888/admin", preventDefault() { clickPrevented = true; } }, "http://127.0.0.1:8888/admin", false, true);
        assert(clickPrevented === true, "will-navigate prevents loopback link/JS navigation");
        await sleep(40);
        assert(!wc.loadCalls.slice(loadsBeforeClick).some((u) => u.includes("127.0.0.1")), "loopback click navigation never loaded");
        const afterClick = manager.tabsList().find((item) => item.id === tab.id);
        assert(afterClick?.error && /Blocked navigation to private/.test(afterClick.error), "blocked click error recorded");

        // window.open to metadata/loopback creates no tab and records an error.
        assert(typeof wc.openHandler === "function", "window.open handler installed");
        const tabsBeforeOpen = manager.tabsList().length;
        const openResult = wc.openHandler({ url: "http://169.254.169.254/latest/meta-data/" });
        assert(openResult && openResult.action === "deny", "window.open returns deny");
        await sleep(40);
        assert(manager.tabsList().length === tabsBeforeOpen, "window.open to metadata creates no tab");
        const afterOpen = manager.tabsList().find((item) => item.id === tab.id);
        assert(afterOpen?.error && /Blocked navigation to private/.test(afterOpen.error), "blocked window.open error recorded");

        // A validated public redirect is loaded after async validation.
        let publicRedirectPrevented = false;
        const loadsBeforePublic = wc.loadCalls.length;
        wc.emit("will-redirect", { url: "http://93.184.216.34/final", preventDefault() { publicRedirectPrevented = true; } }, "http://93.184.216.34/final", false, true);
        assert(publicRedirectPrevented === true, "public redirect still validated asynchronously");
        await sleep(40);
        assert(wc.loadCalls.slice(loadsBeforePublic).includes("http://93.184.216.34/final"), "validated public redirect loads: " + JSON.stringify(wc.loadCalls.slice(loadsBeforePublic)));

        // Direct agent/UI navigation entry points enforce the same policy.
        let navigateBlocked = false;
        try {
          await manager.navigate(tab.id, "http://127.0.0.1:1234/");
        } catch {
          navigateBlocked = true;
        }
        assert(navigateBlocked === true, "navigate rejects loopback host");
        let openBlocked = false;
        try {
          await manager.openUrl("http://[::1]:8080/", { newTab: true });
        } catch {
          openBlocked = true;
        }
        assert(openBlocked === true, "openUrl rejects IPv6 loopback");
        const tabsBeforeCreate = manager.tabsList().length;
        let createBlocked = false;
        try {
          await manager.createTab({ url: "http://10.0.0.1/" });
        } catch {
          createBlocked = true;
        }
        assert(createBlocked === true && manager.tabsList().length === tabsBeforeCreate, "createTab rejects private URL before allocating a tab");

        const allowedManager = new browserMod.BrowserManager({ agentDir, allowPrivateHosts: true });
        try {
          const localTab = await allowedManager.createTab({ url: "http://127.0.0.1:9999/dev", activate: true });
          assert(localTab.id && !localTab.error, "explicit allowPrivateHosts opt-in keeps local dev navigation working: " + JSON.stringify(localTab));
        } finally {
          allowedManager.stopManager();
        }

        // Network request map evicts completed/failed requests and stays bounded.
        const activeRecord = manager.tabs.get(tab.id);
        assert(activeRecord && activeRecord.networkByRequest instanceof Map, "tab tracks in-flight network map");
        const emitDebugger = (method, params) => wc.debugger.emit("message", {}, method, params);
        emitDebugger("Network.requestWillBeSent", { requestId: "req-finish", request: { method: "GET", url: "http://93.184.216.34/asset.json" }, type: "XHR" });
        assert(activeRecord.networkByRequest.has("req-finish"), "in-flight request enters network map");
        emitDebugger("Network.responseReceived", { requestId: "req-finish", response: { status: 200, mimeType: "application/json" }, type: "XHR" });
        emitDebugger("Network.loadingFinished", { requestId: "req-finish" });
        assert(!activeRecord.networkByRequest.has("req-finish"), "loadingFinished evicts request from network map");
        const finishedEntry = manager.networkEntries(tab.id).find((entry) => entry.requestId === "req-finish");
        assert(finishedEntry && finishedEntry.status === 200 && finishedEntry.endedAt !== null, "finished entry stays in bounded network array: " + JSON.stringify(finishedEntry));
        emitDebugger("Network.requestWillBeSent", { requestId: "req-fail", request: { method: "GET", url: "http://93.184.216.34/fail" }, type: "XHR" });
        emitDebugger("Network.loadingFailed", { requestId: "req-fail", errorText: "net::ERR_FAILED" });
        assert(!activeRecord.networkByRequest.has("req-fail"), "loadingFailed evicts request from network map");
        const failedEntry = manager.networkEntries(tab.id).find((entry) => entry.requestId === "req-fail");
        assert(failedEntry && failedEntry.error === "net::ERR_FAILED" && failedEntry.endedAt !== null, "failed entry keeps error in bounded network array: " + JSON.stringify(failedEntry));
        for (let index = 0; index < 230; index++) {
          emitDebugger("Network.requestWillBeSent", { requestId: `bulk-${index}`, request: { method: "GET", url: `http://93.184.216.34/bulk/${index}` }, type: "XHR" });
        }
        assert(activeRecord.networkByRequest.size <= 200, `network request map is bounded (${activeRecord.networkByRequest.size})`);
        assert(activeRecord.network.length === 200, `network array stays capped at 200 (${activeRecord.network.length})`);

        // Resize listener is bound and removed on re-attach and stopManager.
        const makeFakeWindow = () =>
          Object.assign(new EventEmitter(), {
            isDestroyed: () => false,
            getContentSize: () => [1200, 800],
            isVisible: () => true,
            contentView: { addChildView() {}, removeChildView() {} },
          });
        const fakeWindow = makeFakeWindow();
        manager.attachWindow(fakeWindow);
        assert(fakeWindow.listenerCount("resize") === 1, "attachWindow registers one resize listener");
        manager.attachWindow(fakeWindow);
        assert(fakeWindow.listenerCount("resize") === 1, "re-attaching the same window does not duplicate resize listeners");
        const nextWindow = makeFakeWindow();
        manager.attachWindow(nextWindow);
        assert(fakeWindow.listenerCount("resize") === 0 && nextWindow.listenerCount("resize") === 1, "re-attaching a new window removes the old resize listener");
        manager.stopManager();
        assert(nextWindow.listenerCount("resize") === 0, "stopManager removes the bound resize listener");
      } finally {
        manager.stopManager();
      }
    } finally {
      if (savedAllowPrivate === undefined) delete process.env.PI_NOOK_BROWSER_ALLOW_PRIVATE;
      else process.env.PI_NOOK_BROWSER_ALLOW_PRIVATE = savedAllowPrivate;
      try {
        rmSync(tmpBrowser, { recursive: true, force: true });
      } catch {}
    }
  }

  await new Promise((resolve) => server.close(resolve));
  console.log("BROWSER_EXTENSION_OK");
} finally {
  if (savedUrl === undefined) delete process.env.PI_NOOK_BROWSER_URL;
  else process.env.PI_NOOK_BROWSER_URL = savedUrl;
  if (savedToken === undefined) delete process.env.PI_NOOK_BROWSER_TOKEN;
  else process.env.PI_NOOK_BROWSER_TOKEN = savedToken;
}
