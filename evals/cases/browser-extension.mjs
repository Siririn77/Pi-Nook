import http from "node:http";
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

  await new Promise((resolve) => server.close(resolve));
  console.log("BROWSER_EXTENSION_OK");
} finally {
  if (savedUrl === undefined) delete process.env.PI_NOOK_BROWSER_URL;
  else process.env.PI_NOOK_BROWSER_URL = savedUrl;
  if (savedToken === undefined) delete process.env.PI_NOOK_BROWSER_TOKEN;
  else process.env.PI_NOOK_BROWSER_TOKEN = savedToken;
}
