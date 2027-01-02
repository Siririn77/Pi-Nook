import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startFixtureServer,
  sendPrompt,
  startMockProvider,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

const { ok, finish } = createReporter("browser");
const temp = makeTempEnv("pi-nook-browser-");
const logs = [];
let mock;
let app;
let server;

async function bridge(pathname, body, options = {}) {
  const info = options.info;
  const method = options.method || (body ? "POST" : "GET");
  const response = await fetch(`${info.url}${pathname}`, {
    method,
    headers: {
      ...(options.noAuth ? {} : { Authorization: `Bearer ${info.token}` }),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {}
  return { status: response.status, data };
}

async function setInput(selector, value) {
  await app.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    return true;
  })()`);
}

async function browserState() {
  return await app.evaluate(`window.piDesktop.browser.state()`);
}

function parsePngHeader(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  const signature = buffer.subarray(0, 8).toString("hex");
  if (signature !== "89504e470d0a1a0a") return { signature, ihdr: false, width: 0, height: 0 };
  const ihdr = buffer.toString("ascii", 12, 16) === "IHDR";
  if (!ihdr) return { signature, ihdr, width: 0, height: 0 };
  return { signature, ihdr, width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_BROWSER", { delayMs: 15 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  server = await startFixtureServer();
  writeFileSync(
    path.join(temp.agentDir, "web-search.json"),
    JSON.stringify(
      {
        order: ["searxng", "duckduckgo"],
        providers: {
          searxng: { baseUrl: `${server.url}/searxng` },
          exa: { apiKey: "exa-secret-9999", baseUrl: `${server.url}/exa` },
        },
      },
      null,
      2,
    ),
    { encoding: "utf8", mode: 0o600 },
  );
  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "77777777-7777-4777-8777-777777777777",
    prefix: "2026-02-08T00-00-00-000Z",
    turns: [{ text: "Browser fixture seed", replyText: "Seed reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: session.file, workspace: temp.workspace });

  app = await launchElectron({
    env: { ...temp.env, PI_NOOK_EXPOSE_BROWSER_BRIDGE: "1", PI_NOOK_BROWSER_ALLOW_PRIVATE: "1" },
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);

  ok(Boolean(await app.evaluate(`Boolean(document.querySelector('.topbar-browser'))`)), "TopBar exposes quiet browser button");

  // The embedded RPC session receives the loopback bridge env and registers browser tools.
  await sendPrompt(app, mock, "Tool list smoke");
  const lastRequest = mock.requests[mock.requests.length - 1] || {};
  const toolList = lastRequest.tools || [];
  const allBrowserTools = [
    "browser_open", "browser_search", "browser_snapshot", "browser_click", "browser_type", "browser_press",
    "browser_scroll", "browser_wait", "browser_screenshot", "browser_extract", "browser_console",
    "browser_network", "browser_tabs", "browser_back", "browser_forward", "browser_reload",
  ];
  for (const name of allBrowserTools) {
    ok(toolList.includes(name), `RPC session exposes ${name}`);
  }
  ok(!toolList.some((name) => /evaluate|browser_script/i.test(name)), "RPC session has no arbitrary browser evaluate tool");
  const systemText = String(lastRequest.systemText || "");
  ok(systemText.includes("<tools_catalog>") && systemText.includes("## browser_open"), "system prompt has full tools_catalog section");
  ok(allBrowserTools.every((name) => systemText.includes(`## ${name}`)), "tools_catalog lists every active browser tool");
  ok(systemText.includes("Parameters:") && systemText.includes("url (required)") && systemText.includes("Open a URL in Pi Nook's embedded browser"), "tools_catalog carries compact browser tool definitions and parameter names");

  // Open the panel: lazy first tab is created without touching the web.
  await app.evaluate(`document.querySelector('.topbar-browser').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.browser-panel'))`), 8000);
  const initialState = await waitFor(async () => {
    const state = await browserState();
    return state && state.tabs.length === 1 ? state : null;
  }, 8000);
  ok(initialState.settings.stealth === true && initialState.settings.downloads === false, "browser settings defaults: stealth on, downloads off");
  ok(Boolean(await app.evaluate(`Boolean(document.querySelector('.browser-empty'))`)), "empty browser shows quiet placeholder before first navigation");
  ok(initialState.viewVisible === false, "lazy view starts hidden until a page is loaded");

  const bridgeInfo = await app.evaluate(`window.piDesktop.browser.bridgeInfo()`);
  ok(Boolean(bridgeInfo?.url && /^http:\/\/127\.0\.0\.1:\d+$/.test(bridgeInfo.url) && bridgeInfo.token?.length > 20), "loopback browser bridge is available to RPC sessions");
  const unauthorized = await bridge("/health", null, { info: bridgeInfo, noAuth: true });
  ok(unauthorized.status === 401, "bridge rejects requests without bearer token");
  const health = await bridge("/health", null, { info: bridgeInfo });
  ok(health.status === 200 && health.data.ok === true, "bridge answers authorized health check");

  // Navigate through the omnibox UI.
  const homeUrl = `${server.url}/`;
  await setInput(".browser-omnibox-input", homeUrl);
  await app.key("Enter", "Enter", 13, "\r");
  const homeState = await waitFor(async () => {
    const state = await browserState();
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab && tab.url === homeUrl && !tab.loading && tab.title === "Fixture Home" ? state : null;
  }, 12000);
  ok(homeState.viewVisible === true && homeState.bounds && homeState.bounds.width > 300 && homeState.bounds.height > 300, "view becomes visible with renderer-provided bounds");
  ok((await app.evaluate(`document.querySelector('.browser-omnibox-input').value`)) === homeUrl, "omnibox mirrors active tab URL");

  // Modal overlay hides the native view, closing restores it.
  await app.evaluate(`document.querySelector('.browser-menu-wrap > button').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.browser-menu'))`), 4000);
  await app.evaluate(`Array.from(document.querySelectorAll('.browser-menu .menu-item')).find((el) => el.textContent.includes('Search & browser'))?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.browser-settings-section'))`), 6000);
  await waitFor(async () => (await browserState()).viewVisible === false, 4000);
  const settingsText = await waitFor(
    () => app.evaluate(`(() => {
      const text = document.querySelector('.browser-settings-section')?.innerText || '';
      return text.includes('SearXNG') && text.includes('DuckDuckGo') ? text : null;
    })()`),
    6000,
  );
  ok(settingsText.toLowerCase().includes("search & browser") && settingsText.includes("SearXNG") && settingsText.includes("DuckDuckGo"), "Settings has Search & Browser provider rows");
  ok(!settingsText.includes("exa-secret-9999"), "Settings never reveals raw API keys");
  ok(settingsText.includes("••••••••9999"), "Settings shows masked key metadata for configured providers");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.browser-settings-section')`), 5000);
  await waitFor(async () => (await browserState()).viewVisible === true, 4000);
  ok(true, "view hides under modal and returns after close");

  // Bridge agent layer: open, snapshot with refs, click, type, wait.
  const opened = await bridge("/open", { url: homeUrl }, { info: bridgeInfo });
  ok(opened.status === 200 && opened.data.ok && opened.data.snapshot.title === "Fixture Home", "bridge /open returns page snapshot");
  const openFormRef = await waitFor(async () => {
    const snap = await bridge("/snapshot", null, { info: bridgeInfo });
    return snap.data?.snapshot?.elements?.find((el) => el.tag === "a" && el.href?.endsWith("/form"))?.ref;
  }, 6000);
  const clicked = await bridge("/click", { ref: openFormRef }, { info: bridgeInfo });
  ok(clicked.status === 200 && clicked.data.result?.url?.endsWith("/form"), "bridge click on link ref navigates");
  await waitFor(async () => (await bridge("/wait", { text: "Fixture Form", timeoutMs: 5000 }, { info: bridgeInfo })).data?.result?.ok, 7000);
  const formSnap = (await bridge("/snapshot", null, { info: bridgeInfo })).data.snapshot;
  const nameRef = formSnap.elements.find((el) => el.tag === "input")?.ref;
  const submitRef = formSnap.elements.find((el) => el.tag === "button" && el.name === "Submit")?.ref;
  ok(Boolean(nameRef && submitRef), "snapshot exposes refs for form input and submit button");
  const typed = await bridge("/type", { ref: nameRef, text: "Ada", clear: true }, { info: bridgeInfo });
  ok(typed.status === 200 && typed.data.snapshot?.elements?.some((el) => el.tag === "input" && el.value === "Ada"), "bridge type writes value into input");
  const submitted = await bridge("/click", { ref: submitRef }, { info: bridgeInfo });
  ok(submitted.status === 200, "bridge click submits fixture form");
  const waited = await bridge("/wait", { text: "submitted:Ada", timeoutMs: 5000 }, { info: bridgeInfo });
  ok(waited.status === 200 && waited.data.result?.ok === true, "bridge wait resolves on submitted text");
  const formFinal = (await bridge("/snapshot", null, { info: bridgeInfo })).data.snapshot;
  ok(formFinal.text.includes("submitted:Ada"), "snapshot reflects submitted state");
  const pressResult = await bridge("/press", { key: "Tab" }, { info: bridgeInfo });
  ok(pressResult.status === 200 && pressResult.data.result?.ok === true, "bridge press dispatches key events");
  const scrollResult = await bridge("/scroll", { direction: "down", amount: 200 }, { info: bridgeInfo });
  ok(scrollResult.status === 200 && scrollResult.data.result?.ok === true, "bridge scroll dispatches wheel events");

  // Back/forward history.
  const back = await bridge("/back", {}, { info: bridgeInfo });
  ok(back.status === 200, "bridge back responds");
  await waitFor(async () => {
    const state = await browserState();
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab && tab.url === homeUrl;
  }, 6000);
  ok(true, "back returns to fixture home");
  await bridge("/forward", {}, { info: bridgeInfo });
  await waitFor(async () => {
    const state = await browserState();
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab && tab.url.endsWith("/form");
  }, 6000);
  ok(true, "forward returns to form");

  // Readable extraction, screenshot, console and network buffers.
  const readable = await bridge("/open", { url: `${server.url}/readable` }, { info: bridgeInfo });
  ok(readable.data.ok && readable.data.snapshot.title === "Readable Article", "opened readable fixture");
  const extracted = await bridge("/extract", { maxChars: 12000 }, { info: bridgeInfo });
  ok(extracted.status === 200 && extracted.data.markdown.includes("Deep Quartz Discovery") && extracted.data.markdown.includes("forty-two seconds"), "bridge extract returns readable markdown");
  const shot = await bridge("/screenshot", {}, { info: bridgeInfo });
  const shotData = typeof shot.data?.data === "string" ? shot.data.data : "";
  const png = Buffer.from(shotData, "base64");
  const screenshotOk = shot.status === 200 && shot.data?.mimeType === "image/png" && shotData.length > 1000;
  if (!screenshotOk) {
    console.log("SCREENSHOT_DIAGNOSTIC", JSON.stringify({
      status: shot.status,
      ok: shot.data?.ok,
      error: typeof shot.data?.error === "string" ? shot.data.error.slice(0, 500) : shot.data?.error,
      mimeType: shot.data?.mimeType,
      dataType: typeof shot.data?.data,
      dataLength: shotData.length,
    }));
  }
  ok(screenshotOk, "screenshot returns PNG base64");
  const pngInfo = parsePngHeader(png);
  ok(
    Boolean(pngInfo) && pngInfo.signature === "89504e470d0a1a0a" && pngInfo.ihdr && pngInfo.width > 0 && pngInfo.height > 0,
    "screenshot payload has PNG signature",
  );
  ok(
    Boolean(pngInfo) &&
      pngInfo.width > 0 &&
      pngInfo.height > 0 &&
      shot.data?.width === pngInfo.width &&
      shot.data?.height === pngInfo.height,
    "screenshot dimensions match PNG IHDR",
  );

  await bridge("/open", { url: `${server.url}/console-error` }, { info: bridgeInfo });
  const consoleEntries = await waitFor(async () => {
    const entries = (await bridge("/console", null, { info: bridgeInfo })).data?.entries || [];
    return entries.some((entry) => String(entry.text || "").includes("FIXTURE_CONSOLE_ERROR")) ? entries : null;
  }, 6000);
  ok(consoleEntries.length > 0, "console buffer captures page errors");
  await bridge("/open", { url: `${server.url}/network-probe` }, { info: bridgeInfo });
  const networkEntries = await waitFor(async () => {
    const entries = (await bridge("/network", null, { info: bridgeInfo })).data?.entries || [];
    return entries.some((entry) => String(entry.url || "").includes("/target")) ? entries : null;
  }, 6000);
  ok(networkEntries.length > 0, "network buffer captures page requests");

  // Stealth surface: webdriver undefined, window.chrome object, Chrome UA without Electron.
  const stealthOpen = await bridge("/open", { url: `${server.url}/stealth` }, { info: bridgeInfo });
  const stealthProbe = await waitFor(async () => {
    const snap = (await bridge("/snapshot", null, { info: bridgeInfo })).data?.snapshot;
    if (snap?.title?.startsWith("Stealth ")) return snap;
    return null;
  }, 6000);
  ok(stealthProbe.title.includes("undefined|object|true|true"), "stealth probe: webdriver undefined, chrome object, Chrome UA without Electron");
  ok(stealthProbe.text.includes('"webdriver":"undefined"') && stealthProbe.text.includes('"uaNoElectron":true'), "page sees stealth navigator surface");

  // Tabs through bridge.
  const newTab = await bridge("/tab/new", { url: `${server.url}/target`, activate: true }, { info: bridgeInfo });
  ok(newTab.status === 200 && newTab.data.tab?.url?.endsWith("/target"), "bridge creates new tab");
  const tabs = (await bridge("/tabs", null, { info: bridgeInfo })).data.tabs;
  ok(tabs.length >= 2, "bridge lists tabs");
  const firstTab = tabs.find((tab) => tab.id !== newTab.data.tab.id);
  const activated = await bridge("/tab/activate", { tabId: firstTab.id }, { info: bridgeInfo });
  ok(activated.status === 200 && activated.data.tab.id === firstTab.id, "bridge activates tab");
  const closed = await bridge("/tab/close", { tabId: newTab.data.tab.id }, { info: bridgeInfo });
  ok(closed.status === 200 && (await bridge("/tabs", null, { info: bridgeInfo })).data.tabs.length === tabs.length - 1, "bridge closes tab");

  // Bridge search uses configured fixture provider.
  const bridgeSearch = await bridge("/search", { query: "quartz needle", limit: 5 }, { info: bridgeInfo });
  ok(bridgeSearch.status === 200 && bridgeSearch.data.provider === "searxng" && bridgeSearch.data.results.length === 2, "bridge search uses SearXNG config");

  // Nocturne Search screen in the UI.
  await app.evaluate(`(() => {
    const state = window.piDesktop.browser.state();
    return state.then((s) => window.piDesktop.browser.activateTab(s.tabs[0].id));
  })()`);
  await waitFor(async () => (await browserState()).activeTabId === (await browserState()).tabs[0]?.id, 4000);
  await setInput(".browser-omnibox-input", "quartz needle");
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.browser-result-card').length === 2`), 10000);
  ok(Boolean(await app.evaluate(`Boolean(document.querySelector('.browser-search-screen'))`)), "Nocturne Search screen opens for non-URL queries");
  ok(await app.evaluate(`document.querySelector('.browser-search-provider')?.textContent?.includes('SearXNG')`), "Nocturne Search shows answering provider");
  await waitFor(async () => (await browserState()).viewVisible === false, 4000);
  ok(true, "native view hidden while search results are on screen");
  await app.evaluate(`document.querySelectorAll('.browser-result-card')[0]?.querySelector('.browser-result-btn.is-primary')?.click()`);
  await waitFor(async () => {
    const state = await browserState();
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return tab && tab.url.includes("/target?from=searxng");
  }, 8000);
  await waitFor(() => app.evaluate(`!document.querySelector('.browser-search-screen')`), 4000);
  await waitFor(async () => (await browserState()).viewVisible === true, 5000);
  ok(true, "opening a search result hides search and restores the page view");

  // Search result Ask agent fills composer without sending.
  const requestsBeforeAsk = mock.requests.length;
  await setInput(".browser-omnibox-input", "quartz needle");
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.browser-result-card').length === 2`), 10000);
  await app.evaluate(`Array.from(document.querySelectorAll('.browser-result-card .browser-result-btn')).find((el) => el.textContent.includes('Ask agent'))?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.composer-input')?.value || '').includes('quartz needle')`), 4000);
  ok(mock.requests.length === requestsBeforeAsk, "Ask agent only fills composer, does not send");
  await app.evaluate(`document.querySelector('.browser-search-head .icon-btn')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.browser-search-screen')`), 4000);

  // History is queryable through FTS5 and rendered in the omnibox dropdown.
  const history = await waitFor(async () => {
    const entries = await app.evaluate(`window.piDesktop.browser.history({ query: "Fixture", limit: 20 })`);
    return entries && entries.length >= 2 ? entries : null;
  }, 8000);
  ok(history.some((entry) => entry.title === "Fixture Home") && history.some((entry) => entry.title === "Fixture Form"), "history FTS returns visited fixture pages");
  ok(Boolean(await app.evaluate(`Boolean(document.querySelector('.topbar-more-btn'))`)), "TopBar More button available");
  await app.evaluate(`document.querySelector('.topbar-more-btn').click()`);
  await waitFor(() => app.evaluate(`Array.from(document.querySelectorAll('.menu-item')).some((el) => el.textContent.includes('Browser'))`), 4000);
  const moreHasBrowser = await app.evaluate(`Array.from(document.querySelectorAll('.menu-item')).some((el) => el.textContent.includes('Browser'))`);
  ok(moreHasBrowser, "More menu exposes Browser toggle");
  await app.key("Escape", "Escape", 27);
  // Wait for the More menu to finish closing (and restore its own focus)
  // before focusing the omnibox; otherwise a slower CI renderer can steal
  // focus back after our focus() call and suppress the history dropdown.
  await waitFor(() => app.evaluate(`!document.querySelector('.menu-item')`), 4000);
  await app.evaluate(`document.querySelector('.browser-omnibox-input')?.focus()`);
  await waitFor(
    () => app.evaluate(`document.activeElement === document.querySelector('.browser-omnibox-input')`),
    2000,
  );
  await waitFor(() => app.evaluate(`document.querySelectorAll('.browser-history-item').length > 0`), 6000);
  ok(true, "omnibox focus shows history dropdown");
  await app.evaluate(`document.querySelector('.browser-omnibox-input').blur()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.browser-history-menu')`), 2000);

  // Browser settings persist and profile/proxy fields work through IPC.
  const updatedSettings = await app.evaluate(`window.piDesktop.browser.setSettings({ homepage: ${JSON.stringify(`${server.url}/readable`)}, profile: "work-profile", stealth: false, locale: "de-DE", timezone: "UTC", proxy: "" })`);
  ok(updatedSettings.homepage.endsWith("/readable") && updatedSettings.stealth === false && updatedSettings.profile === "work-profile", "browser settings update round-trips");
  const settingsAgain = await app.evaluate(`window.piDesktop.browser.getSettings()`);
  ok(settingsAgain.locale === "de-DE" && settingsAgain.timezone === "UTC", "browser settings persist to disk");

  // Hotkey, palette and More menu wiring.
  const wasOpen = (await browserState()).tabs.length > 0;
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'B', ctrlKey: true, shiftKey: true, bubbles: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.browser-panel')`), 4000);
  ok(wasOpen, "Ctrl+Shift+B hides browser panel");
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'B', ctrlKey: true, shiftKey: true, bubbles: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.browser-panel'))`), 5000);
  ok(true, "Ctrl+Shift+B shows browser panel again");
  await waitFor(async () => (await browserState()).viewVisible === true, 5000);

  await app.screenshot(artifactPath("browser.png"));
  const errors = app.consoleEvents.filter((entry) => entry.type === "exception" || entry.type === "error");
  ok(errors.length === 0, "no renderer errors during browser flow: " + JSON.stringify(errors.slice(0, 3)));
  console.log("BROWSER_UI_OK");
} catch (error) {
  console.error("BROWSER_EVAL_FAILED", error);
  try {
    await app?.screenshot(artifactPath("browser-failure.png"));
  } catch {}
  console.error("LOGS_TAIL", logs.join("").slice(-4000));
  ok(false, "unexpected error: " + (error?.stack || error));
} finally {
  if (app) await app.stop();
  if (server) {
    server.closeAllConnections?.();
    await server.close();
  }
  if (mock) await mock.close();
  temp.cleanup();
}
if (finish()) process.exit(0);
process.exit(1);
