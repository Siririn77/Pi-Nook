/**
 * ide-ui — Agentic IDE Mode UI: open from Settings → Editor & IDE, file tree
 * and read, edit/save with dirty indicator + atomic disk save, stale conflict
 * error, comments add/edit/delete persisted (0600), inline AI prompt send,
 * propose-edit pending diff (file unchanged until Accept; Reject untouched),
 * detached editor window (1024×600 + close), prefs wordWrap/fontSize/tabSize,
 * Forest Terminal recolor, RTL editor stays LTR, 1024×600 fit, zero console
 * errors and screenshots.
 */
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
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
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("ide-ui");
const temp = makeTempEnv("pi-nook-ide-ui-");
const logs = [];
let mock;
let app;
let detached;
let detachedConsole = [];

const configRoot = path.join(temp.xdg, "pi-nook");
const prefsFile = path.join(configRoot, "prefs.json");
const commentsFile = path.join(configRoot, "ide", "comments.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const prefsUi = () => readJson(prefsFile).ui || {};
const workspaceFile = path.join(temp.workspace, "src", "hello.ts");
const helloOriginal = "export const x = 42;\nexport const y = 7;\n";

async function setInput(selector, value) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Input not found: " + selector);
  await sleep(80);
}

async function waitDisk(check, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file still being written
    }
    await sleep(60);
  }
  return false;
}

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function openSettings() {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await sleep(160);
}

async function clickCategory(category) {
  await app.evaluate(`document.querySelector('.settings-tab[data-category="${category}"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="${category}"]');
        const pane = document.querySelector('#settings-panel-${category}');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && pane.getClientRects().length > 0;
      })()`),
    5000,
  );
  await sleep(120);
}

async function pickLanguage(value) {
  await clickCategory("language");
  await app.evaluate(`document.querySelector('[data-language-select="true"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  await app.evaluate(`document.querySelector('.harness-select-menu [role="option"][data-value=${JSON.stringify(value)}]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(
        `!document.querySelector('.harness-select-menu') && document.querySelector('[data-language-select="true"]')?.getAttribute('data-value') === ${JSON.stringify(value)}`,
      ),
    4000,
  );
  await sleep(140);
}

async function openIde() {
  await clickCategory("editor");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.settings-open-ide'))`), 4000);
  await app.evaluate(`document.querySelector('.settings-open-ide')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-workbench'))`), 6000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.ide-tree-row').length > 0`), 6000);
  await sleep(120);
}

async function openWorkspaceFile(filePath) {
  await app.evaluate(`document.querySelector('.ide-tree-row[data-path=${JSON.stringify(filePath)}]')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.ide-editor-textarea')?.value || '').length > 0`), 5000);
  await sleep(90);
}

async function setEditorValue(value) {
  await app.evaluate(`(() => {
    const ta = document.querySelector('.ide-editor-textarea');
    if (!ta) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(value)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(90);
}

async function closeActiveTab() {
  await app.evaluate(`document.querySelector('.ide-tab.is-active .ide-tab-close')?.click()`);
  await sleep(100);
}

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

async function connectTarget(predicate, timeout = 15000) {
  const start = Date.now();
  let found = null;
  while (Date.now() - start < timeout) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${EVAL_CDP_PORT}/json`)).json();
      found = targets.find((target) => target.type === "page" && predicate(target));
      if (found) break;
    } catch {
      // debugger endpoint not ready yet
    }
    await sleep(150);
  }
  if (!found) throw new Error("Detached CDP target not found");
  const ws = new WebSocket(found.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const consoleEvents = [];
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.method === "Runtime.consoleAPICalled") {
      consoleEvents.push({ type: msg.params.type, text: msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ") });
    } else if (msg.method === "Runtime.exceptionThrown") {
      consoleEvents.push({ type: "exception", text: msg.params.exceptionDetails?.text + " " + (msg.params.exceptionDetails?.exception?.description || "") });
    } else if (msg.method === "Log.entryAdded") {
      consoleEvents.push({ type: `log-${msg.params.entry.level}`, text: msg.params.entry.text });
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");
  const evaluate = async (expression, timeoutMs = 20000) => {
    const result = await Promise.race([
      send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("evaluate timeout")), timeoutMs)),
    ]);
    if (result.exceptionDetails) {
      throw new Error((result.exceptionDetails.text || "") + " " + (result.exceptionDetails.exception?.description || ""));
    }
    return result.result?.value;
  };
  const screenshot = async (file) => {
    const shotData = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(shotData.data, "base64"));
  };
  return {
    ws,
    send,
    evaluate,
    screenshot,
    consoleEvents,
    close: () => {
      try {
        ws.close();
      } catch {}
    },
  };
}

try {
  // Workspace fixture.
  const { mkdirSync } = await import("node:fs");
  mkdirSync(path.dirname(workspaceFile), { recursive: true });
  writeFileSync(workspaceFile, helloOriginal);
  chmodSync(workspaceFile, 0o644);
  writeFileSync(path.join(temp.workspace, "notes.md"), "# Notes\n\n- item one\n");
  writeFileSync(
    path.join(temp.workspace, "script.py"),
    "# Sample Python\nimport math\n\ndef greet(name: str) -> str:\n    total = 3 + 4\n    return f\"Hello {name} {total}\"\n",
  );
  writeFileSync(
    path.join(temp.workspace, "data.json"),
    '{"name": "nook", "count": 3, "nested": {"ok": true}}\n',
  );
  writeFileSync(path.join(temp.workspace, "Dockerfile"), 'FROM node:20-alpine\nRUN echo "hi"\n');
  writeFileSync(
    path.join(temp.workspace, "unsafe.ts"),
    '<script>alert("x")</script>\nconst s = "a & b";\nconst close = "</code>";\n',
  );
  writeFileSync(path.join(temp.workspace, "weird.zzz"), "plain <b>text</b> & stuff\n");
  writeFileSync(
    path.join(temp.workspace, "long.ts"),
    Array.from({ length: 180 }, (_, index) => `export const line${String(index + 1).padStart(3, "0")} = ${index + 1};`).join("\n") + "\n",
  );
  writeFileSync(path.join(temp.workspace, "binary.bin"), Buffer.from([0x01, 0x00, 0x02, 0x00, 255]));

  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_IDE_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-14T00-00-00-000Z",
    turns: [{ text: "IDE fixture prompt", replyText: "IDE fixture reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 5000);
  await sleep(200);

  // 0. TopBar IDE controls: in-app overlay button + detached window button.
  const topbarState = await app.evaluate(`(() => {
    const openBtn = document.querySelector('.topbar-ide-open');
    const windowBtn = document.querySelector('.topbar-ide-window');
    const right = document.querySelector('.topbar-right');
    const buttons = [...document.querySelectorAll('.topbar-right button')];
    return {
      open: Boolean(openBtn),
      window: Boolean(windowBtn),
      openAria: openBtn?.getAttribute('aria-label') || '',
      openTitle: openBtn?.getAttribute('title') || '',
      windowAria: windowBtn?.getAttribute('aria-label') || '',
      windowTitle: windowBtn?.getAttribute('title') || '',
      openDisabled: Boolean(openBtn?.disabled),
      windowDisabled: Boolean(windowBtn?.disabled),
      openIcon: Boolean(openBtn?.querySelector('svg')),
      windowIcon: Boolean(windowBtn?.querySelector('svg')),
      iconClass: Boolean(openBtn?.classList.contains('icon-btn') && windowBtn?.classList.contains('icon-btn')),
      afterTerminal: buttons.findIndex((el) => el.classList.contains('topbar-ide-open')) > buttons.findIndex((el) => el.classList.contains('topbar-terminal')),
      beforeSpotlight: buttons.findIndex((el) => el.classList.contains('topbar-ide-window')) < buttons.findIndex((el) => el.classList.contains('topbar-spotlight')),
      rightRect: right ? { left: Math.round(right.getBoundingClientRect().left), right: Math.round(right.getBoundingClientRect().right) } : null,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      viewport: window.innerWidth,
    };
  })()`);
  ok(
    topbarState.open && topbarState.window && topbarState.openIcon && topbarState.windowIcon && topbarState.iconClass,
    "TopBar exposes IDE Mode and separate-window icon buttons in the right cluster",
  );
  ok(
    topbarState.openAria === "Open IDE Mode" && topbarState.openTitle === "Open IDE Mode",
    "TopBar IDE Mode button has aria-label/title: " + JSON.stringify({ aria: topbarState.openAria, title: topbarState.openTitle }),
  );
  ok(
    topbarState.windowAria === "Separate window" && topbarState.windowTitle === "Separate window",
    "TopBar IDE window button has aria-label/title: " + JSON.stringify({ aria: topbarState.windowAria, title: topbarState.windowTitle }),
  );
  ok(
    !topbarState.openDisabled && !topbarState.windowDisabled && topbarState.afterTerminal && topbarState.beforeSpotlight,
    "TopBar IDE buttons are enabled with a workspace and preserve existing icon order",
  );
  ok(
    topbarState.overflow <= 0 && topbarState.rightRect && topbarState.rightRect.right <= topbarState.viewport && topbarState.rightRect.left >= 0,
    "TopBar icon cluster fits at 1440x920: " + JSON.stringify(topbarState),
  );
  const topbarShot = await shot("ide-topbar-1440.png");
  ok(existsSync(topbarShot), "ide-topbar-1440.png captured");
  await metrics(1024, 600);
  await sleep(160);
  const topbarNarrow = await app.evaluate(`(() => {
    const right = document.querySelector('.topbar-right')?.getBoundingClientRect();
    const openBtn = document.querySelector('.topbar-ide-open')?.getBoundingClientRect();
    const windowBtn = document.querySelector('.topbar-ide-window')?.getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      right: right ? { left: Math.round(right.left), right: Math.round(right.right) } : null,
      open: openBtn ? { left: Math.round(openBtn.left), right: Math.round(openBtn.right), w: Math.round(openBtn.width) } : null,
      window: windowBtn ? { left: Math.round(windowBtn.left), right: Math.round(windowBtn.right), w: Math.round(windowBtn.width) } : null,
      viewport: window.innerWidth,
    };
  })()`);
  ok(
    topbarNarrow.overflow <= 0 &&
      topbarNarrow.right &&
      topbarNarrow.right.right <= topbarNarrow.viewport &&
      topbarNarrow.open?.w >= 24 &&
      topbarNarrow.window?.w >= 24,
    "TopBar IDE buttons fit at 1024x600 without overflow: " + JSON.stringify(topbarNarrow),
  );
  const topbarNarrowShot = await shot("ide-topbar-1024.png");
  ok(existsSync(topbarNarrowShot), "ide-topbar-1024.png captured");
  await metrics(1440, 920);
  await sleep(150);

  await app.evaluate(`document.querySelector('.topbar-ide-open')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-workbench'))`), 6000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.ide-tree-row').length > 0`), 6000);
  const topbarOpenState = await app.evaluate(`(() => ({
    workbench: Boolean(document.querySelector('.ide-workbench')),
    overlay: Boolean(document.querySelector('.ide-overlay')),
    settings: Boolean(document.querySelector('.modal-settings')),
    pressed: document.querySelector('.topbar-ide-open')?.getAttribute('aria-pressed'),
  }))()`);
  ok(
    topbarOpenState.workbench && topbarOpenState.overlay && !topbarOpenState.settings && topbarOpenState.pressed === "true",
    "TopBar IDE button opens the in-app IDE overlay and marks itself active",
  );
  await app.evaluate(`document.querySelector('.ide-close-btn')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-workbench')`), 4000);
  ok(
    await app.evaluate(`document.querySelector('.topbar-ide-open')?.getAttribute('aria-pressed') === 'false'`),
    "closing the IDE overlay resets the TopBar IDE button state",
  );
  await app.evaluate(`document.querySelector('.topbar-ide-window')?.click()`);
  detached = await connectTarget((target) => /[?&]ide=1/.test(target.url || ""));
  await waitFor(() => detached.evaluate(`Boolean(document.querySelector('.ide-workbench.is-detached'))`), 8000);
  await waitFor(() => detached.evaluate(`document.querySelectorAll('.ide-tree-row').length > 0`), 6000);
  const topbarDetachedState = await detached.evaluate(`(() => ({
    detached: Boolean(document.querySelector('.ide-workbench.is-detached')),
    workspace: document.querySelector('.ide-workbench')?.dataset.ideWorkspace || '',
    tree: document.querySelectorAll('.ide-tree-row').length,
  }))()`);
  ok(
    topbarDetachedState.detached && topbarDetachedState.tree > 0,
    "TopBar IDE window button opens the detached IDE window for the active workspace: " + JSON.stringify(topbarDetachedState),
  );
  const topbarToastShown = await waitFor(
    () => app.evaluate(`Boolean([...document.querySelectorAll('.toast-text')].find((el) => el.textContent.includes('Detached editor window opened')))`),
    4000,
  )
    .then(() => true)
    .catch(() => false);
  ok(topbarToastShown, "TopBar detached IDE action reports the opened window via toast");
  detached.send("Runtime.evaluate", { expression: "window.piDesktop.window.close()" }).catch(() => {});
  await waitFor(async () => {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${EVAL_CDP_PORT}/json`)).json();
      return !targets.some((target) => /[?&]ide=1/.test(target.url || ""));
    } catch {
      return false;
    }
  }, 8000);
  await detached.close();
  detached = null;
  await app.evaluate(`document.querySelector('.toast-close')?.click()`);
  await sleep(100);

  // 1. Settings → Editor & IDE prefs + entry point.
  await openSettings();
  await clickCategory("editor");
  const entry = await app.evaluate(`(() => {
    const btn = document.querySelector('.settings-open-ide');
    return { exists: Boolean(btn), text: btn?.textContent?.trim() || '', workspace: Boolean(document.querySelector('#settings-panel-editor .path-row')) };
  })()`);
  ok(entry.exists && /Open IDE Mode/.test(entry.text) && entry.workspace, "Editor & IDE pane exposes Open IDE Mode entry point");
  await app.evaluate(`document.querySelector('button[aria-label="Word wrap"]')?.click()`);
  await setInput(".editor-font-size", "16");
  await app.evaluate(`document.querySelector('[data-tab-size="4"]')?.click()`);
  ok(
    await waitDisk(() => prefsUi().ide?.wordWrap === true && prefsUi().ide?.fontSize === 16 && prefsUi().ide?.tabSize === 4),
    "Editor prefs wordWrap/fontSize/tabSize persisted from Settings UI",
  );
  await sleep(150);

  // 2. Open IDE Mode, tree, read file, prefs applied, editor LTR.
  await openIde();
  ok(await app.evaluate(`!document.querySelector('.modal-settings')`), "opening IDE closes Settings modal");
  // 2a. Workbench chrome: activity rail, welcome state, status bar.
  const chromeState = await app.evaluate(`(() => {
    const rail = document.querySelector('.ide-activity-rail');
    const welcome = document.querySelector('.ide-welcome');
    const status = document.querySelector('.ide-status-bar');
    const sidebar = document.querySelector('.ide-sidebar');
    return {
      rail: Boolean(rail),
      railButtons: [...document.querySelectorAll('.ide-activity-rail [data-rail]')].map((el) => el.dataset.rail),
      welcome: Boolean(welcome),
      welcomeMark: Boolean(welcome?.querySelector('.logo-mark')),
      welcomeSuggestion: Boolean(welcome?.querySelector('.ide-welcome-suggestion[data-path="src/hello.ts"]')),
      welcomeAction: Boolean(welcome?.querySelector('.ide-welcome-action[data-welcome-action="quick-open"]')),
      statusBar: Boolean(status),
      statusText: status?.textContent?.trim() || '',
      sidebarWidth: Math.round(sidebar?.getBoundingClientRect().width || 0),
      sidebarName: document.querySelector('.ide-workspace-name')?.textContent?.trim() || '',
      fileCount: document.querySelector('.ide-tree-meta .ide-panel-count')?.textContent?.trim() || '',
    };
  })()`);
  ok(
    chromeState.rail && ["explorer", "search", "proposals", "comments"].every((id) => chromeState.railButtons.includes(id)),
    "activity rail exposes explorer, quick open, proposals and comments actions: " + JSON.stringify(chromeState.railButtons),
  );
  ok(
    chromeState.welcome && chromeState.welcomeMark && chromeState.welcomeAction && chromeState.welcomeSuggestion,
    "empty editor shows welcome state with Pi Nook mark, quick actions and file suggestions",
  );
  ok(chromeState.statusBar && /No file open/.test(chromeState.statusText), "status bar is present in the empty state");
  ok(
    chromeState.sidebarWidth >= 180 && chromeState.sidebarName.length > 0 && chromeState.fileCount.length > 0,
    "explorer sidebar shows workspace header and file count: " + JSON.stringify(chromeState),
  );
  const welcomeShot = await shot("ide-overhaul-welcome-1440.png");
  ok(existsSync(welcomeShot), "ide-overhaul-welcome-1440.png captured");
  const treeState = await app.evaluate(`(() => ({
    paths: [...document.querySelectorAll('.ide-tree-row')].map((el) => el.dataset.path),
    dirs: [...document.querySelectorAll('.ide-tree-row[data-type="dir"]')].map((el) => el.dataset.path),
  }))()`);
  ok(treeState.paths.includes("src/hello.ts") && treeState.paths.includes("notes.md") && treeState.dirs.includes("src"), "tree lists workspace files and dirs");
  ok(!treeState.paths.includes("binary.bin"), "tree skips binary files");
  await openWorkspaceFile("src/hello.ts");
  const editorState = await app.evaluate(`(() => {
    const ta = document.querySelector('.ide-editor-textarea');
    const style = getComputedStyle(ta);
    const lines = document.querySelectorAll('.ide-line-num').length;
    return {
      value: ta?.value || '',
      dirAttr: ta?.getAttribute('dir'),
      direction: style.direction,
      textAlign: style.textAlign,
      fontSize: style.fontSize,
      tabSize: style.tabSize,
      whiteSpace: style.whiteSpace,
      wrapAttr: ta?.closest('.ide-editor-wrap')?.dataset.wordWrap,
      lines,
    };
  })()`);
  ok(editorState.value === helloOriginal && editorState.lines === 3, "opening a file loads text and line numbers");
  ok(editorState.dirAttr === "ltr" && editorState.direction === "ltr" && editorState.textAlign === "left", "editor is explicitly LTR with left alignment");
  ok(editorState.fontSize === "16px" && editorState.tabSize === "4" && editorState.whiteSpace === "pre-wrap" && editorState.wrapAttr === "true", "editor prefs wordWrap/fontSize/tabSize apply: " + JSON.stringify({ fontSize: editorState.fontSize, tabSize: editorState.tabSize, whiteSpace: editorState.whiteSpace }));
  const shot1 = await shot("ide-1440.png");
  ok(existsSync(shot1), "ide-1440.png captured");
  const overhaulChrome = await app.evaluate(`(() => {
    const crumbs = document.querySelector('.ide-breadcrumbs');
    const status = document.querySelector('.ide-status-bar');
    const activeLine = document.querySelector('.ide-active-line');
    const activeRow = document.querySelector('.ide-tree-row[data-path="src/hello.ts"]');
    const dirRow = document.querySelector('.ide-tree-row[data-path="src"]');
    return {
      crumbs: Boolean(crumbs),
      crumbsText: crumbs?.textContent?.trim() || '',
      crumbsDir: crumbs ? getComputedStyle(crumbs).direction : '',
      statusText: status?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      statusSave: document.querySelector('.ide-status-save')?.textContent?.trim() || '',
      activeLine: Boolean(activeLine),
      activeTop: activeLine ? parseFloat(getComputedStyle(activeLine).top) : 0,
      treeIcon: Boolean(document.querySelector('.ide-tree-icon.is-kind-ts')),
      treeGuide: Boolean(activeRow?.querySelector('.ide-tree-guide')),
      treeChevron: Boolean(dirRow?.querySelector('.ide-tree-chevron svg')),
      activeRow: activeRow?.classList.contains('is-active') || false,
      railWidth: Math.round(document.querySelector('.ide-activity-rail')?.getBoundingClientRect().width || 0),
    };
  })()`);
  ok(
    overhaulChrome.crumbs && /src/.test(overhaulChrome.crumbsText) && /hello\.ts/.test(overhaulChrome.crumbsText) && overhaulChrome.crumbsDir === "ltr",
    "breadcrumbs show the workspace-relative path in LTR: " + overhaulChrome.crumbsText,
  );
  ok(overhaulChrome.activeLine && overhaulChrome.activeTop > 0, "editor renders the active line highlight layer: top=" + overhaulChrome.activeTop);
  ok(
    /Ln 1, Col 1/.test(overhaulChrome.statusText) &&
      /TypeScript/.test(overhaulChrome.statusText) &&
      /UTF-8/.test(overhaulChrome.statusText) &&
      /Spaces: 4/.test(overhaulChrome.statusText) &&
      /Wrap: On/.test(overhaulChrome.statusText),
    "status bar shows live cursor, language, encoding, indent and wrap: " + overhaulChrome.statusText,
  );
  ok(overhaulChrome.statusSave === "Saved", "status bar shows saved state");
  ok(
    overhaulChrome.treeIcon && overhaulChrome.treeGuide && overhaulChrome.treeChevron && overhaulChrome.activeRow && overhaulChrome.railWidth > 0,
    "explorer tree uses file-kind icons, indent guides, folder chevrons and active row state",
  );
  const overhaulShot = await shot("ide-overhaul-1440.png");
  ok(existsSync(overhaulShot), "ide-overhaul-1440.png captured");

  // 2a-2. Syntax highlighting overlay, alignment, escaping, labels and scroll sync.
  const syntaxState = await app.evaluate(`(() => {
    const ta = document.querySelector('.ide-editor-textarea');
    const pre = document.querySelector('.ide-highlight');
    const code = pre?.querySelector('code');
    return {
      overlay: Boolean(pre),
      ariaHidden: pre?.getAttribute('aria-hidden'),
      dataLanguage: pre?.dataset.language,
      dataHighlighted: pre?.dataset.highlighted,
      pointerEvents: pre ? getComputedStyle(pre).pointerEvents : '',
      tokens: [...new Set([...(code?.querySelectorAll('[class*="hljs-"]') || [])].map((el) => el.className))],
      text: (code?.textContent || '').replace(/\u200b/g, ''),
      value: ta?.value || '',
      scriptTags: code?.querySelectorAll('script').length || 0,
      langLabel: document.querySelector('.ide-status-lang')?.textContent?.trim() || '',
      langData: document.querySelector('.ide-status-lang')?.getAttribute('data-language') || '',
    };
  })()`);
  ok(
    syntaxState.overlay && syntaxState.ariaHidden === "true" && syntaxState.pointerEvents === "none",
    "editor renders an aria-hidden pointer-events-none highlight overlay",
  );
  ok(
    syntaxState.dataLanguage === "typescript" &&
      syntaxState.dataHighlighted === "true" &&
      syntaxState.tokens.some((name) => name.includes("hljs-keyword")) &&
      syntaxState.tokens.some((name) => name.includes("hljs-number")),
    "TypeScript file renders highlight.js token spans: " + JSON.stringify(syntaxState.tokens),
  );
  ok(
    syntaxState.text === syntaxState.value && syntaxState.scriptTags === 0,
    "highlight overlay text matches the textarea value and contains no raw script elements",
  );
  ok(
    syntaxState.langLabel.includes("TypeScript") && syntaxState.langData === "typescript",
    "status bar shows the mapped TypeScript language: " + syntaxState.langLabel,
  );
  const align = await app.evaluate(`(() => {
    const ta = document.querySelector('.ide-editor-textarea');
    const pre = document.querySelector('.ide-highlight');
    const props = ['fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft','tabSize','whiteSpace','overflowWrap','boxSizing','direction','textAlign','borderTopWidth','borderLeftWidth'];
    const pick = (el) => Object.fromEntries(props.map((prop) => [prop, getComputedStyle(el)[prop]]));
    const ts = pick(ta);
    const ps = pick(pre);
    const preRect = pre.getBoundingClientRect();
    const taRect = ta.getBoundingClientRect();
    const taStyle = getComputedStyle(ta);
    return {
      diffs: props.filter((prop) => ts[prop] !== ps[prop]),
      taColor: taStyle.color,
      taFill: taStyle.webkitTextFillColor || taStyle.getPropertyValue('-webkit-text-fill-color'),
      caret: taStyle.caretColor,
      preTop: Math.round(preRect.top),
      taTop: Math.round(taRect.top),
      preLeft: Math.round(preRect.left),
      taLeft: Math.round(taRect.left),
      preZ: getComputedStyle(pre).zIndex,
      taZ: taStyle.zIndex,
    };
  })()`);
  ok(align.diffs.length === 0, "highlight overlay matches editor typography/layout metrics: " + JSON.stringify(align.diffs));
  ok(
    /rgba\(0, 0, 0, 0\)|transparent/.test(align.taColor) && /rgba\(0, 0, 0, 0\)|transparent/.test(align.taFill),
    "textarea text is transparent so overlay tokens remain visible: " + JSON.stringify({ color: align.taColor, fill: align.taFill }),
  );
  ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(align.caret), "textarea keeps a visible caret: " + align.caret);
  ok(
    Math.abs(align.preTop - align.taTop) <= 1 && Math.abs(align.preLeft - align.taLeft) <= 1,
    "highlight overlay aligns with the textarea box: " + JSON.stringify(align),
  );

  const inspectActiveFile = async (filePath) => {
    await openWorkspaceFile(filePath);
    return app.evaluate(`(() => {
      const pre = document.querySelector('.ide-highlight');
      const code = pre?.querySelector('code');
      return {
        label: document.querySelector('.ide-status-lang')?.textContent?.trim() || '',
        language: pre?.dataset.language || '',
        highlighted: pre?.dataset.highlighted || '',
        classes: [...new Set([...(code?.querySelectorAll('[class*="hljs-"]') || [])].map((el) => el.className))],
        html: code?.innerHTML || '',
        text: (code?.textContent || '').replace(/\u200b/g, ''),
        value: document.querySelector('.ide-editor-textarea')?.value || '',
        scripts: code?.querySelectorAll('script').length || 0,
        nestedCode: code?.querySelectorAll('code').length || 0,
      };
    })()`);
  };
  const pyState = await inspectActiveFile("script.py");
  ok(
    pyState.label === "Python" &&
      pyState.language === "python" &&
      pyState.highlighted === "true" &&
      pyState.classes.some((name) => name.includes("hljs-keyword")) &&
      pyState.classes.some((name) => name.includes("hljs-title")) &&
      pyState.classes.some((name) => name.includes("hljs-string")) &&
      pyState.classes.some((name) => name.includes("hljs-number")) &&
      pyState.classes.some((name) => name.includes("hljs-comment")),
    "Python file highlights keyword/title/string/number/comment and updates the status label: " + JSON.stringify(pyState.classes),
  );
  const syntaxShot = await shot("ide-syntax-1440.png");
  ok(existsSync(syntaxShot), "ide-syntax-1440.png captured");
  await closeActiveTab();
  const jsonState = await inspectActiveFile("data.json");
  ok(
    jsonState.label === "JSON" &&
      jsonState.language === "json" &&
      jsonState.classes.some((name) => name.includes("hljs-attr")) &&
      jsonState.classes.some((name) => name.includes("hljs-string")) &&
      jsonState.classes.some((name) => name.includes("hljs-number")),
    "JSON file highlights attr/string/number tokens: " + JSON.stringify(jsonState.classes),
  );
  await closeActiveTab();
  const dockerState = await inspectActiveFile("Dockerfile");
  ok(
    dockerState.label === "Dockerfile" &&
      dockerState.language === "dockerfile" &&
      dockerState.classes.some((name) => name.includes("hljs-keyword")),
    "Dockerfile is recognized by filename with Dockerfile label and tokens",
  );
  await closeActiveTab();
  const unsafeState = await inspectActiveFile("unsafe.ts");
  ok(
    unsafeState.html.includes("&lt;script&gt;") &&
      unsafeState.html.includes("&amp;") &&
      unsafeState.html.includes("&lt;/code&gt;") &&
      unsafeState.scripts === 0 &&
      unsafeState.nestedCode === 0 &&
      unsafeState.text === unsafeState.value,
    "TypeScript highlight escapes <script>, & and </code> as text without injecting elements",
  );
  await closeActiveTab();
  const unknownState = await inspectActiveFile("weird.zzz");
  ok(
    unknownState.label === "ZZZ" &&
      unknownState.language === "plain" &&
      unknownState.highlighted === "false" &&
      unknownState.html.startsWith("plain &lt;b&gt;text&lt;/b&gt; &amp; stuff\n") &&
      !unknownState.html.includes("<b>") &&
      unknownState.text === unknownState.value,
    "unknown extension falls back to escaped plain text with uppercase status label: " + JSON.stringify({ label: unknownState.label, language: unknownState.language, highlighted: unknownState.highlighted, html: unknownState.html }),
  );
  await closeActiveTab();
  const mdState = await inspectActiveFile("notes.md");
  ok(mdState.label === "Markdown" && mdState.language === "markdown" && mdState.highlighted === "true", "Markdown label and grammar are mapped");
  await closeActiveTab();
  await openWorkspaceFile("long.ts");
  const scrollSync = await app.evaluate(`(async () => {
    const ta = document.querySelector('.ide-editor-textarea');
    const pre = document.querySelector('.ide-highlight');
    ta.scrollTop = 600;
    ta.scrollLeft = 0;
    ta.dispatchEvent(new Event('scroll', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      ta: ta.scrollTop,
      pre: pre.scrollTop,
      gutter: document.querySelector('.ide-lines')?.scrollTop || 0,
      activeTransform: document.querySelector('.ide-active-line')?.style.transform || '',
      scrollable: ta.scrollHeight > ta.clientHeight,
      preScrollable: pre.scrollHeight > pre.clientHeight,
      preClientH: pre.clientHeight,
      taClientH: ta.clientHeight,
      label: document.querySelector('.ide-status-lang')?.textContent?.trim() || '',
    };
  })()`);
  ok(
    scrollSync.scrollable && scrollSync.preScrollable && scrollSync.ta > 0 && Math.abs(scrollSync.pre - scrollSync.ta) <= 1,
    "highlight overlay scrollTop follows textarea scroll: " + JSON.stringify(scrollSync),
  );
  ok(
    Math.abs(scrollSync.gutter - scrollSync.ta) <= 1 && scrollSync.activeTransform.includes(`-${scrollSync.ta}px`),
    "gutter and active-line highlight stay synced with editor scroll",
  );
  ok(scrollSync.label === "TypeScript", "long.ts label maps to TypeScript");
  await closeActiveTab();
  await openWorkspaceFile("src/hello.ts");
  ok(
    await app.evaluate(`document.querySelector('.ide-status-lang')?.textContent?.trim() === 'TypeScript' && document.querySelector('.ide-highlight')?.dataset.language === 'typescript'`),
    "switching tabs back to src/hello.ts restores the TypeScript label and overlay",
  );

  // 2b. Explorer controls, quick open and rail views.
  await setInput(".ide-filter", "hello");
  await waitFor(
    () => app.evaluate(`document.querySelectorAll('.ide-tree-row').length === 1 && Boolean(document.querySelector('.ide-tree-row[data-path="src/hello.ts"]'))`),
    3000,
  );
  ok(true, "explorer filter narrows the tree to matching files");
  await app.evaluate(`document.querySelector('.ide-filter-clear')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.ide-tree-row').length > 1`), 3000);
  ok(true, "explorer filter clear restores the tree");
  const widthBefore = await app.evaluate(`Math.round(document.querySelector('.ide-sidebar')?.getBoundingClientRect().width || 0)`);
  await app.evaluate(`(() => { const h = document.querySelector('.ide-resize-handle'); h?.focus(); h?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); })()`);
  await sleep(120);
  const widthAfter = await app.evaluate(`Math.round(document.querySelector('.ide-sidebar')?.getBoundingClientRect().width || 0)`);
  ok(widthAfter > widthBefore, "explorer resize handle widens the sidebar with keyboard: " + widthBefore + " -> " + widthAfter);
  await app.evaluate(`document.querySelector('.ide-resize-handle')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))`);
  await sleep(120);
  const resizedStored = await app.evaluate(`window.localStorage.getItem('pi-nook.ide.sidebarWidth')`);
  ok(resizedStored === "248", "explorer width persists in localStorage: " + resizedStored);
  await app.evaluate(`document.querySelector('.ide-activity-rail [data-rail="explorer"]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('.ide-sidebar')?.dataset.collapsed === 'true' && (document.querySelector('.ide-sidebar')?.getBoundingClientRect().width || 0) <= 1`),
    3000,
  );
  const collapsedWidth = await app.evaluate(`Math.round(document.querySelector('.ide-sidebar')?.getBoundingClientRect().width || 0)`);
  ok(collapsedWidth <= 1, "activity rail explorer button collapses the sidebar: " + collapsedWidth);
  await app.evaluate(`document.querySelector('.ide-activity-rail [data-rail="explorer"]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('.ide-sidebar')?.dataset.collapsed === 'false' && (document.querySelector('.ide-sidebar')?.getBoundingClientRect().width || 0) > 100`),
    3000,
  );
  ok(true, "activity rail explorer button expands the sidebar again");
  await app.evaluate(`document.querySelector('.ide-activity-rail [data-rail="comments"]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-side-pane="comments"]')?.hidden === false && document.querySelector('[data-side-pane="proposals"]')?.hidden === true`),
    3000,
  );
  ok(true, "comments rail action switches the review panel to comments");
  await app.evaluate(`document.querySelector('.ide-activity-rail [data-rail="proposals"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('[data-side-pane="proposals"]')?.hidden === false`), 3000);
  ok(true, "proposals rail action switches the review panel to proposals");
  await app.evaluate(`(() => { const ta = document.querySelector('.ide-editor-textarea'); ta?.focus(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true, cancelable: true })); })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-quickopen'))`), 3000);
  await waitFor(() => app.evaluate(`document.activeElement === document.querySelector('.ide-quickopen-input')`), 2000);
  const quickState = await app.evaluate(`(() => ({
    dialog: document.querySelector('.ide-quickopen')?.getAttribute('role'),
    inputRole: document.querySelector('.ide-quickopen-input')?.getAttribute('role'),
    listRole: document.querySelector('.ide-quickopen-list')?.getAttribute('role'),
    focused: document.activeElement === document.querySelector('.ide-quickopen-input'),
    count: document.querySelectorAll('.ide-quickopen-item').length,
  }))()`);
  ok(
    quickState.dialog === "dialog" && quickState.inputRole === "combobox" && quickState.listRole === "listbox" && quickState.focused && quickState.count >= 2,
    "Ctrl+P opens an accessible Quick Open combobox/listbox: " + JSON.stringify(quickState),
  );
  await setInput(".ide-quickopen-input", "notes");
  await waitFor(
    () => app.evaluate(`document.querySelectorAll('.ide-quickopen-item').length === 1 && Boolean(document.querySelector('.ide-quickopen-item[data-path="notes.md"]'))`),
    3000,
  );
  ok(await app.evaluate(`Boolean(document.querySelector('.ide-quickopen-item[data-path="notes.md"] .ide-quickopen-match'))`), "quick open filters files and highlights the match");
  await app.evaluate(`document.querySelector('.ide-quickopen-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await waitFor(
    () => app.evaluate(`!document.querySelector('.ide-quickopen') && Boolean(document.querySelector('.ide-tab-label[data-tab-path="notes.md"]'))`),
    4000,
  );
  ok(await app.evaluate(`document.querySelector('.ide-tab.is-active')?.dataset.tabPath === 'notes.md'`), "Quick Open Enter opens the selected file in a tab");
  await app.evaluate(`document.querySelector('.ide-tab.is-active .ide-tab-close')?.click()`);
  await waitFor(
    () => app.evaluate(`!document.querySelector('.ide-tab-label[data-tab-path="notes.md"]') && document.querySelector('.ide-tab.is-active')?.dataset.tabPath === 'src/hello.ts'`),
    4000,
  );
  ok(true, "closing the quick-opened tab returns to the previous file");
  await app.evaluate(`(() => { const ta = document.querySelector('.ide-editor-textarea'); ta?.focus(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true, cancelable: true })); })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-quickopen-input'))`), 3000);
  await app.evaluate(`document.querySelector('.ide-quickopen-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-quickopen')`), 3000);
  await sleep(120);
  ok(await app.evaluate(`document.activeElement === document.querySelector('.ide-editor-textarea')`), "Quick Open Escape closes the palette and restores focus to the editor");

  // 3. Edit + save (atomic, dirty indicator).
  await setEditorValue("export const x = 100;\nexport const y = 7;\n");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-tab.is-dirty'))`), 3000);
  const dirtyState = await app.evaluate(`(() => ({
    pill: document.querySelector('.ide-dirty-pill')?.textContent?.trim(),
    dirtyDot: Boolean(document.querySelector('.ide-tab-dirty')),
    saveDisabled: Boolean(document.querySelector('.ide-save-btn')?.disabled),
  }))()`);
  ok(dirtyState.pill === "Unsaved changes" && dirtyState.dirtyDot && dirtyState.saveDisabled === false, "dirty indicator and Save button react to edits");
  ok(await app.evaluate(`document.querySelector('.ide-status-save')?.classList.contains('is-dirty')`), "status bar reflects unsaved state");
  ok(readFileSync(workspaceFile, "utf8") === helloOriginal, "unsaved edits do not touch disk");
  await app.evaluate(`document.querySelector('.ide-save-btn')?.click()`);
  ok(await waitDisk(() => readFileSync(workspaceFile, "utf8") === "export const x = 100;\nexport const y = 7;\n"), "atomic save writes new content to disk");
  await waitFor(() => app.evaluate(`document.querySelector('.ide-dirty-pill')?.textContent?.trim() === 'Saved'`), 4000);
  ok(await app.evaluate(`document.querySelector('.ide-status-save')?.classList.contains('is-saved')`), "status bar reflects saved state after Save");
  ok(!readdirSync(path.dirname(workspaceFile)).some((name) => name.endsWith(".tmp")), "atomic save leaves no temp files");
  ok((statSync(workspaceFile).mode & 0o777) === 0o644, "existing file mode preserved");

  // 4. Stale conflict error, reload; then restore clean state.
  await setEditorValue("export const x = 101;\nexport const y = 7;\n");
  writeFileSync(workspaceFile, "external write\n");
  await sleep(120);
  await app.evaluate(`document.querySelector('.ide-save-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-save-error'))`), 4000);
  const conflict = await app.evaluate(`(() => ({ error: document.querySelector('.ide-save-error')?.textContent?.trim() || '', value: document.querySelector('.ide-editor-textarea')?.value || '' }))()`);
  ok(/File changed on disk/.test(conflict.error), "stale save shows conflict error: " + conflict.error);
  ok(
    (await app.evaluate(`document.querySelector('.ide-status-save')?.dataset.saveState === 'conflict'`)) &&
      /Conflict/.test(await app.evaluate(`document.querySelector('.ide-status-save')?.textContent || ''`)),
    "status bar reports conflict state",
  );
  ok(readFileSync(workspaceFile, "utf8") === "external write\n", "stale save leaves disk content unchanged");
  await app.evaluate(`document.querySelector('.ide-reload-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.ide-editor-textarea')?.value === 'external write\\n'`), 4000);
  writeFileSync(workspaceFile, "export const x = 100;\nexport const y = 7;\n");
  await app.evaluate(`document.querySelector('.ide-reload-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.ide-editor-textarea')?.value === 'export const x = 100;\\nexport const y = 7;\\n'`), 4000);
  ok(!(await app.evaluate(`Boolean(document.querySelector('.ide-save-error'))`)), "reload clears stale conflict state");

  // 5. Comments: add at line 2, edit, persistence (0600), screenshot, delete.
  await app.evaluate(`(() => {
    const ta = document.querySelector('.ide-editor-textarea');
    const offset = ta.value.indexOf('export const y');
    ta.focus();
    ta.setSelectionRange(offset, offset);
    ta.dispatchEvent(new Event('select', { bubbles: true }));
    ta.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  })()`);
  await waitFor(() => app.evaluate(`/Line 2/.test(document.querySelector('.ide-comment-line-tag')?.textContent || '')`), 3000);
  ok(
    await app.evaluate(`/Ln 2, Col 1/.test(document.querySelector('.ide-status-position')?.textContent || '')`),
    "status bar cursor position updates live: " + (await app.evaluate(`document.querySelector('.ide-status-position')?.textContent?.trim() || ''`)),
  );
  const activeTopAfter = await app.evaluate(`parseFloat(getComputedStyle(document.querySelector('.ide-active-line')).top)`);
  ok(
    activeTopAfter > overhaulChrome.activeTop + 4 && (await app.evaluate(`Boolean(document.querySelector('.ide-line-num[data-line="2"].is-current'))`)),
    "active line highlight and gutter marker follow the cursor: " + overhaulChrome.activeTop + " -> " + activeTopAfter,
  );
  await setInput(".ide-comment-form .ide-comment-input", "Clarify y");
  await app.evaluate(`document.querySelector('.ide-comment-post')?.click()`);
  await waitFor(() => app.evaluate(`[...document.querySelectorAll('.ide-comment-text')].some((el) => el.textContent === 'Clarify y')`), 4000);
  ok(
    await app.evaluate(`document.querySelector('[data-side-pane="comments"]')?.hidden === false && document.querySelector('[data-side-pane="proposals"]')?.hidden === true`),
    "adding a comment reveals the comments pane",
  );
  ok(
    await app.evaluate(`Boolean(document.querySelector('.ide-tree-row[data-path="src/hello.ts"] .ide-tree-comment'))`),
    "explorer row shows a comment indicator for commented files",
  );
  ok(await waitDisk(() => existsSync(commentsFile) && readJson(commentsFile).comments.some((c) => c.text === "Clarify y" && c.line === 2 && c.filePath === "src/hello.ts")), "comment persisted to configRoot/ide/comments.json");
  ok((statSync(commentsFile).mode & 0o777) === 0o600, "comments store is 0600");
  ok(await app.evaluate(`Boolean(document.querySelector('.ide-line-num[data-line="2"].has-comment .ide-line-comment-dot'))`), "gutter shows comment marker on commented line");
  await app.evaluate(`document.querySelector('.ide-comment-edit')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-comment-edit-input'))`), 3000);
  await setInput(".ide-comment-edit-input", "Clarify y value");
  await app.evaluate(`document.querySelector('.ide-comment-save')?.click()`);
  await waitFor(() => app.evaluate(`[...document.querySelectorAll('.ide-comment-text')].some((el) => el.textContent === 'Clarify y value')`), 4000);
  ok(await waitDisk(() => readJson(commentsFile).comments.some((c) => c.text === "Clarify y value")), "edited comment persisted");
  const shot2 = await shot("ide-comments-1440.png");
  ok(existsSync(shot2), "ide-comments-1440.png captured");
  await app.evaluate(`document.querySelector('.ide-comment-delete')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-comment')`), 4000);
  ok(await waitDisk(() => readJson(commentsFile).comments.length === 0), "deleted comment removed from persisted store");

  // 6. Inline AI sends a prompt for the active file.
  const reqBefore = mock.requests.length;
  await setInput(".ide-inline-input", "Explain this file");
  await app.evaluate(`document.querySelector('.ide-inline-ask')?.click()`);
  await waitFor(() => mock.requests.length > reqBefore, 15000);
  const inlineRequest = JSON.stringify(mock.requests[mock.requests.length - 1]);
  ok(/src\/hello\.ts/.test(inlineRequest) && /Explain this file/.test(inlineRequest), "inline Ask AI sends prompt with file path and request to active session");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-inline-status'))`), 4000);
  const inlineStatus = await app.evaluate(`document.querySelector('.ide-inline-status')?.textContent?.trim() || ''`);
  ok(/Prompt sent/.test(inlineStatus), "inline AI shows sent status: " + inlineStatus);
  await waitReady(app, 20000);

  // 7. Proposal: diff appears, file unchanged until Accept, Reject leaves untouched.
  const proposalBefore = readFileSync(workspaceFile, "utf8");
  const proposalId = await app.evaluate(`(async () => {
    const ws = ${JSON.stringify(temp.workspace)};
    const file = await window.piDesktop.ide.read({ workspaceRoot: ws, path: 'src/hello.ts' });
    const p = await window.piDesktop.ide.proposals.create({
      workspaceRoot: ws,
      filePath: 'src/hello.ts',
      oldText: 'export const x = 100;',
      newText: 'export const x = 200;',
      baseHash: file.hash,
      title: 'Bump x to 200',
      source: 'inline-ai',
    });
    return p.id;
  })()`);
  ok(Boolean(proposalId), "proposal created via IDE API");
  ok(readFileSync(workspaceFile, "utf8") === proposalBefore, "pending proposal does NOT write to disk");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-proposal[data-proposal-id="${proposalId}"]'))`), 4000);
  const proposalState = await app.evaluate(`(() => {
    const card = document.querySelector('.ide-proposal');
    return {
      file: card?.dataset.proposalFile,
      title: card?.querySelector('.ide-proposal-title')?.textContent?.trim(),
      source: card?.querySelector('.ide-proposal-source')?.textContent?.trim(),
      adds: card?.querySelectorAll('.ide-diff-row.is-add').length || 0,
      dels: card?.querySelectorAll('.ide-diff-row.is-del').length || 0,
      diffDir: getComputedStyle(card?.querySelector('.ide-diff')).direction,
      dirText: card?.querySelector('.ide-diff-row.is-add .ide-diff-text')?.textContent?.trim(),
    };
  })()`);
  ok(proposalState.file === "src/hello.ts" && proposalState.title === "Bump x to 200" && proposalState.source === "Inline AI", "proposal card shows file/title/source");
  ok(proposalState.adds >= 1 && proposalState.dels >= 1 && proposalState.dirText === "export const x = 200;" && proposalState.diffDir === "ltr", "proposal renders unified diff with LTR code");
  const shot3 = await shot("ide-proposal-1440.png");
  ok(existsSync(shot3), "ide-proposal-1440.png captured");
  ok(
    (await app.evaluate(`document.querySelectorAll('.ide-proposal .ide-diff-lineno').length > 0`)) &&
      (await app.evaluate(`document.querySelector('[data-side-pane="proposals"]')?.hidden === false`)),
    "proposal diff renders line numbers and opens in the proposals pane",
  );
  const proposalOverhaulShot = await shot("ide-overhaul-proposal-1440.png");
  ok(existsSync(proposalOverhaulShot), "ide-overhaul-proposal-1440.png captured");
  await app.evaluate(`document.querySelector('.ide-proposal-accept')?.click()`);
  await waitFor(() => readFileSync(workspaceFile, "utf8") === "export const x = 200;\nexport const y = 7;\n", 5000).catch(() => {});
  ok(await waitDisk(() => readFileSync(workspaceFile, "utf8") === "export const x = 200;\nexport const y = 7;\n"), "Accept applies proposal atomically");
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-proposal')`), 4000);
  await waitFor(() => app.evaluate(`(document.querySelector('.ide-editor-textarea')?.value || '').includes('export const x = 200;')`), 4000);
  ok(true, "accepted proposal updates open editor tab");

  const rejectBefore = readFileSync(workspaceFile, "utf8");
  const rejectId = await app.evaluate(`(async () => {
    const ws = ${JSON.stringify(temp.workspace)};
    const file = await window.piDesktop.ide.read({ workspaceRoot: ws, path: 'src/hello.ts' });
    const p = await window.piDesktop.ide.proposals.create({
      workspaceRoot: ws,
      filePath: 'src/hello.ts',
      oldText: 'export const y = 7;',
      newText: 'export const y = 9;',
      baseHash: file.hash,
      source: 'agent',
    });
    return p.id;
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-proposal[data-proposal-id="${rejectId}"]'))`), 4000);
  await app.evaluate(`document.querySelector('.ide-proposal-reject')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-proposal')`), 4000);
  ok(readFileSync(workspaceFile, "utf8") === rejectBefore, "Reject leaves file unchanged");

  // Stale accept via UI shows conflict and writes nothing.
  const staleId = await app.evaluate(`(async () => {
    const ws = ${JSON.stringify(temp.workspace)};
    const file = await window.piDesktop.ide.read({ workspaceRoot: ws, path: 'src/hello.ts' });
    const p = await window.piDesktop.ide.proposals.create({
      workspaceRoot: ws,
      filePath: 'src/hello.ts',
      oldText: 'export const y = 7;',
      newText: 'export const y = 8;',
      baseHash: file.hash,
    });
    return p.id;
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-proposal[data-proposal-id="${staleId}"]'))`), 4000);
  writeFileSync(workspaceFile, "changed externally\n");
  await app.evaluate(`document.querySelector('.ide-proposal-accept')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.ide-proposal-conflict'))`), 4000);
  ok(readFileSync(workspaceFile, "utf8") === "changed externally\n", "stale UI Accept writes nothing");
  ok(/changed/i.test(await app.evaluate(`document.querySelector('.ide-proposal-conflict')?.textContent || ''`)), "stale UI Accept reports conflict");
  await app.evaluate(`document.querySelector('.ide-proposal-reject')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-proposal')`), 4000);
  writeFileSync(workspaceFile, "export const x = 200;\nexport const y = 7;\n");
  await app.evaluate(`document.querySelector('.ide-reload-btn')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.ide-editor-textarea')?.value || '').includes('export const x = 200;')`), 4000);

  // 8. Detached window: opens a separate target, renders full workbench, closes cleanly at 1024×600.
  await app.evaluate(`document.querySelector('.ide-open-window-btn')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-status') || /Detached editor window opened/.test(document.querySelector('.ide-status')?.textContent || '')`), 5000);
  detached = await connectTarget((target) => /[?&]ide=1/.test(target.url || ""));
  await detached.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await waitFor(() => detached.evaluate(`Boolean(document.querySelector('.ide-workbench.is-detached'))`), 8000);
  await waitFor(() => detached.evaluate(`document.querySelectorAll('.ide-tree-row').length > 0`), 6000);
  await waitFor(() => detached.evaluate(`(document.querySelector('.ide-editor-textarea')?.value || '').includes('export const x = 200;')`), 6000);
  const detachedState = await detached.evaluate(`(() => {
    const wb = document.querySelector('.ide-workbench');
    const ta = document.querySelector('.ide-editor-textarea');
    const rect = wb?.getBoundingClientRect();
    const header = document.querySelector('.ide-header');
    const minBtn = document.querySelector('.ide-minimize-btn');
    const maxBtn = document.querySelector('.ide-maximize-btn');
    return {
      detached: Boolean(document.querySelector('.ide-workbench.is-detached')),
      hasTree: Boolean(document.querySelector('.ide-tree-row[data-path="src/hello.ts"]')),
      value: ta?.value || '',
      direction: ta ? getComputedStyle(ta).direction : '',
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      rect: rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null,
      hasClose: Boolean(document.querySelector('.ide-close-btn')),
      hasMinimize: Boolean(minBtn),
      hasMaximize: Boolean(maxBtn),
      minLabel: minBtn?.getAttribute('aria-label') || '',
      maxLabel: maxBtn?.getAttribute('aria-label') || '',
      minApi: typeof window.piDesktop?.window?.minimize,
      maxApi: typeof window.piDesktop?.window?.maximize,
      dragRegion: Boolean(header?.classList.contains('ide-drag-region')),
      tabs: document.querySelectorAll('.ide-tab').length,
    };
  })()`);
  ok(detachedState.detached && detachedState.hasTree && detachedState.hasClose && detachedState.tabs === 1, "detached window renders full IDE workbench with workspace tree and one tab per file");
  ok(
    detachedState.hasMinimize &&
      detachedState.hasMaximize &&
      detachedState.minLabel === "Minimize" &&
      detachedState.maxLabel === "Maximize" &&
      detachedState.minApi === "function" &&
      detachedState.maxApi === "function" &&
      detachedState.dragRegion,
    "detached IDE exposes minimize/maximize controls wired to window API and keeps drag region: " + JSON.stringify(detachedState),
  );
  ok(/export const x = 200;/.test(detachedState.value) && detachedState.direction === "ltr", "detached window opens the active file in LTR editor");
  ok(detachedState.overflowX <= 0 && detachedState.rect && detachedState.rect.w <= 1024 && detachedState.rect.h <= 600, "detached window fits 1024×600 without horizontal overflow: " + JSON.stringify(detachedState));
  const detachedShot = artifactPath("ide-detached-1024.png");
  await detached.screenshot(detachedShot);
  console.log("ARTIFACT", detachedShot);
  ok(existsSync(detachedShot), "ide-detached-1024.png captured");
  ok(await app.evaluate(`Boolean(document.querySelector('.ide-workbench'))`), "main window stays alive while detached editor is open");
  detachedConsole = [...detached.consoleEvents];
  // Reusing an already-open detached window honors a new initialFile (after
  // the hello.ts 1024x600 screenshot so the artifact reflects the initial open).
  const reuseResult = await app.evaluate(
    `window.piDesktop.ide.openWindow({ workspaceRoot: ${JSON.stringify(temp.workspace)}, filePath: 'notes.md' })`,
  );
  await waitFor(() => detached.evaluate(`(document.querySelector('.ide-editor-textarea')?.value || '').includes('# Notes')`), 6000);
  const reuseState = await detached.evaluate(`(() => ({
    tabs: document.querySelectorAll('.ide-tab').length,
    value: document.querySelector('.ide-editor-textarea')?.value || '',
  }))()`);
  ok(
    reuseResult && reuseResult.reused === true && reuseState.tabs >= 2 && reuseState.value.includes("# Notes"),
    "reusing the detached IDE window opens the requested initialFile: " + JSON.stringify({ reuseResult, reuseState }),
  );
  // Closing the window destroys the CDP target before the evaluate reply arrives.
  detached.send("Runtime.evaluate", { expression: "window.piDesktop.window.close()" }).catch(() => {});
  await waitFor(async () => {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${EVAL_CDP_PORT}/json`)).json();
      return !targets.some((target) => /[?&]ide=1/.test(target.url || ""));
    } catch {
      return false;
    }
  }, 8000);
  await detached.close();
  detached = null;
  ok(await app.evaluate(`Boolean(document.querySelector('.ide-workbench'))`), "closing detached editor leaves main app alive");

  // 9. 1024×600 main IDE fit.
  await metrics(1024, 600);
  await sleep(160);
  const fit = await app.evaluate(`(() => {
    const wb = document.querySelector('.ide-workbench')?.getBoundingClientRect();
    const side = document.querySelector('.ide-sidebar')?.getBoundingClientRect();
    const main = document.querySelector('.ide-main')?.getBoundingClientRect();
    const sidePanel = document.querySelector('.ide-side')?.getBoundingClientRect();
    const ta = document.querySelector('.ide-editor-textarea')?.getBoundingClientRect();
    return {
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      wb: wb ? { w: Math.round(wb.width), h: Math.round(wb.height), left: Math.round(wb.left), top: Math.round(wb.top) } : null,
      sidebar: side ? Math.round(side.width) : 0,
      main: main ? Math.round(main.width) : 0,
      sidePanel: sidePanel ? Math.round(sidePanel.width) : 0,
      editorW: ta ? Math.round(ta.width) : 0,
      editorH: ta ? Math.round(ta.height) : 0,
    };
  })()`);
  ok(fit.overflowX <= 0 && fit.wb && fit.wb.w <= 1024 && fit.wb.h <= 600 && fit.wb.left >= 0 && fit.wb.top >= 0, "main IDE fits 1024×600 without horizontal overflow: " + JSON.stringify(fit));
  ok(fit.sidebar >= 140 && fit.main >= 280 && fit.sidePanel >= 200 && fit.editorW >= 200 && fit.editorH >= 80, "IDE panes and editor remain usable at 1024×600: " + JSON.stringify(fit));
  const narrowChrome = await app.evaluate(`(() => {
    const rail = document.querySelector('.ide-activity-rail')?.getBoundingClientRect();
    const status = document.querySelector('.ide-status-bar')?.getBoundingClientRect();
    const crumbs = document.querySelector('.ide-breadcrumbs')?.getBoundingClientRect();
    return {
      railW: rail ? Math.round(rail.width) : 0,
      statusH: status ? Math.round(status.height) : 0,
      crumbsW: crumbs ? Math.round(crumbs.width) : 0,
    };
  })()`);
  ok(
    narrowChrome.railW >= 36 && narrowChrome.statusH >= 20 && narrowChrome.crumbsW > 40,
    "1024×600 keeps rail, breadcrumbs and status bar fitted: " + JSON.stringify(narrowChrome),
  );
  const narrowShot = await shot("ide-overhaul-1024.png");
  ok(existsSync(narrowShot), "ide-overhaul-1024.png captured");
  const narrowSyntax = await app.evaluate(`(() => {
    const pre = document.querySelector('.ide-highlight');
    const code = pre?.querySelector('code');
    const preRect = pre?.getBoundingClientRect();
    const taRect = document.querySelector('.ide-editor-textarea')?.getBoundingClientRect();
    return {
      overlay: Boolean(pre),
      tokens: code?.querySelectorAll('[class*="hljs-"]').length || 0,
      preW: preRect ? Math.round(preRect.width) : 0,
      taW: taRect ? Math.round(taRect.width) : 0,
      label: document.querySelector('.ide-status-lang')?.textContent?.trim() || '',
    };
  })()`);
  ok(
    narrowSyntax.overlay &&
      narrowSyntax.tokens > 0 &&
      Math.abs(narrowSyntax.preW - narrowSyntax.taW) <= 12 &&
      narrowSyntax.label.includes("TypeScript"),
    "1024×600 editor keeps the syntax overlay aligned with visible tokens: " + JSON.stringify(narrowSyntax),
  );
  const narrowSyntaxShot = await shot("ide-syntax-1024.png");
  ok(existsSync(narrowSyntaxShot), "ide-syntax-1024.png captured");
  await metrics(1440, 920);
  await sleep(150);

  // 10. Forest Terminal recolor: IDE surfaces follow theme variables.
  const colorBefore = await app.evaluate(`getComputedStyle(document.querySelector('.ide-workbench')).backgroundColor`);
  const tokenColorBefore = await app.evaluate(`getComputedStyle(document.querySelector('.ide-highlight .hljs-keyword')).color`);
  await app.evaluate(`window.piDesktop.themes.setActive('forest-terminal')`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.themeId === 'forest-terminal'`), 5000);
  await sleep(200);
  const themeState = await app.evaluate(`(() => ({
    stage: document.documentElement.style.getPropertyValue('--stage').trim(),
    surface: document.documentElement.style.getPropertyValue('--panel').trim(),
    bg: getComputedStyle(document.querySelector('.ide-workbench')).backgroundColor,
    sideBg: getComputedStyle(document.querySelector('.ide-sidebar')).backgroundColor,
    token: getComputedStyle(document.querySelector('.ide-highlight .hljs-keyword')).color,
  }))()`);
  ok(themeState.stage && themeState.surface && themeState.bg !== colorBefore, "Forest Terminal recolors IDE surfaces via theme vars: " + JSON.stringify({ before: colorBefore, after: themeState.bg }));
  ok(themeState.token && themeState.token !== tokenColorBefore, "Forest Terminal recolors syntax tokens via theme vars: " + tokenColorBefore + " -> " + themeState.token);
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.themeId === 'nocturne'`), 5000);
  await sleep(150);

  // 11. RTL (Arabic): UI mirrors, editor/code/diff stay LTR.
  await app.evaluate(`document.querySelector('.ide-close-btn')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-workbench')`), 4000);
  await openSettings();
  await pickLanguage("ar");
  await waitFor(() => app.evaluate(`document.documentElement.dir === 'rtl'`), 5000);
  await openIde();
  await openWorkspaceFile("src/hello.ts");
  const rtl = await app.evaluate(`(() => {
    const ta = document.querySelector('.ide-editor-textarea');
    const wrap = document.querySelector('.ide-editor-wrap');
    const pane = document.querySelector('.ide-editor-pane');
    const header = document.querySelector('.ide-header-title');
    const style = ta ? getComputedStyle(ta) : null;
    return {
      docDir: document.documentElement.dir,
      taDir: ta?.getAttribute('dir'),
      taDirection: style?.direction,
      taAlign: style?.textAlign,
      wrapDirection: wrap ? getComputedStyle(wrap).direction : '',
      paneDirection: pane ? getComputedStyle(pane).direction : '',
      headerAlign: header ? getComputedStyle(header).textAlign : '',
      title: document.querySelector('.ide-title')?.textContent?.trim(),
      highlightDir: document.querySelector('.ide-highlight') ? getComputedStyle(document.querySelector('.ide-highlight')).direction : '',
    };
  })()`);
  ok(rtl.docDir === "rtl" && rtl.taDir === "ltr" && rtl.taDirection === "ltr" && rtl.taAlign === "left", "RTL UI keeps the editor textarea LTR: " + JSON.stringify(rtl));
  ok(rtl.wrapDirection === "ltr" && rtl.paneDirection === "ltr" && rtl.highlightDir === "ltr", "RTL UI keeps editor wrapper/pane and highlight overlay LTR");
  ok(rtl.title && rtl.title !== "IDE Mode", "IDE chrome localizes in Arabic: " + rtl.title);
  const rtlChrome = await app.evaluate(`(() => {
    const crumbs = document.querySelector('.ide-breadcrumbs');
    const position = document.querySelector('.ide-status-position');
    return {
      crumbsDir: crumbs ? getComputedStyle(crumbs).direction : '',
      positionDir: position ? getComputedStyle(position).direction : '',
      rail: Boolean(document.querySelector('.ide-activity-rail')),
      statusBar: Boolean(document.querySelector('.ide-status-bar')),
      activeLine: Boolean(document.querySelector('.ide-active-line')),
    };
  })()`);
  ok(
    rtlChrome.rail && rtlChrome.statusBar && rtlChrome.activeLine && rtlChrome.crumbsDir === "ltr" && rtlChrome.positionDir === "ltr",
    "RTL keeps rail/status chrome while breadcrumbs and cursor stay LTR: " + JSON.stringify(rtlChrome),
  );
  const rtlShot = artifactPath("ide-overhaul-rtl.png");
  await app.screenshot(rtlShot);
  console.log("ARTIFACT", rtlShot);
  ok(existsSync(rtlShot), "ide-overhaul-rtl.png captured");
  await app.evaluate(`document.querySelector('.ide-close-btn')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.ide-workbench')`), 4000);
  await openSettings();
  await pickLanguage("en");
  await waitFor(() => app.evaluate(`document.documentElement.dir === 'ltr'`), 5000);

  // 12. No console errors (main + detached).
  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during IDE flow: " + JSON.stringify(badConsole.slice(0, 3)));
  const detachedBad = detachedConsole.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(detachedBad.length === 0, "no console errors in detached window: " + JSON.stringify(detachedBad.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-2400));
} finally {
  try {
    detached?.close?.();
  } catch {}
  try {
    await app?.stop();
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
