/**
 * updater-ui — header version + latest-status indicator and Settings →
 * General → Updates: metadata-only launch check, available/up-to-date/error
 * states, explicit Update → download/progress/cancel/ready → open-release
 * fallback, disabled/loading semantics, 1024×600 + 1440×920 fit, RTL version
 * direction, token-only CSS and 2735-key locale parity.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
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
const { ok, finish } = createReporter("updater-ui");
const temp = makeTempEnv("pi-nook-updater-ui-");
const logs = [];
let mock;
let app;

const UPDATE_VERSION = "1.1.0";
const ASSET_NAME = `Pi-Nook-${UPDATE_VERSION}-x64.deb`;
const ASSET_BYTES = Buffer.alloc(96 * 1024, 7);
const ASSET_SHA = createHash("sha256").update(ASSET_BYTES).digest("hex");
const CHECKSUM_TEXT = `${ASSET_SHA}  ${ASSET_NAME}\n`;
const RELEASE_URL = `https://github.com/Siririn77/Pi-Nook/releases/tag/v${UPDATE_VERSION}`;

const releasePayload = (version) => {
  const assetName = `Pi-Nook-${version}-x64.deb`;
  const base = `https://github.com/Siririn77/Pi-Nook/releases/download/v${version}`;
  return {
    tag_name: `v${version}`,
    name: `Pi Nook v${version}`,
    body: `Header update fixture ${version}`,
    published_at: "2027-01-01T00:00:00Z",
    html_url: `https://github.com/Siririn77/Pi-Nook/releases/tag/v${version}`,
    draft: false,
    prerelease: false,
    assets: [
      {
        name: assetName,
        browser_download_url: `${base}/${assetName}`,
        size: version === UPDATE_VERSION ? ASSET_BYTES.length : 1024,
        content_type: "application/octet-stream",
      },
      {
        name: "SHA256SUMS.txt",
        browser_download_url: `${base}/SHA256SUMS.txt`,
        size: CHECKSUM_TEXT.length,
        content_type: "text/plain",
      },
    ],
  };
};

// Loopback updater fixture. Main's real UpdaterService still validates GitHub
// URLs, redirects and SHA256SUMS.txt; only transport is redirected in evals.
const updaterMock = {
  mode: "hold",
  holdReached: false,
  releaseHold: null,
  downloadDelayMs: 0,
  downloadChunks: 1,
};

const updaterServer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;
    if (pathname === "/repos/Siririn77/Pi-Nook/releases/latest") {
      if (updaterMock.mode === "hold") {
        updaterMock.holdReached = true;
        await new Promise((resolve) => {
          updaterMock.releaseHold = resolve;
        });
      }
      if (updaterMock.mode === "no_release") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Not Found" }));
        return;
      }
      if (updaterMock.mode === "server_error") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "fixture failure" }));
        return;
      }
      const version = updaterMock.mode === "up_to_date" ? "1.0.0" : UPDATE_VERSION;
      const body = JSON.stringify(releasePayload(version));
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (pathname.endsWith("/SHA256SUMS.txt")) {
      res.writeHead(200, { "content-type": "text/plain", "content-length": Buffer.byteLength(CHECKSUM_TEXT) });
      res.end(CHECKSUM_TEXT);
      return;
    }
    if (pathname.endsWith(`/${ASSET_NAME}`)) {
      if (updaterMock.mode === "download_error") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("fixture download failure");
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": ASSET_BYTES.length });
      const chunks = Math.max(1, updaterMock.downloadChunks);
      const size = Math.ceil(ASSET_BYTES.length / chunks);
      for (let i = 0; i < chunks; i += 1) {
        if (res.writableEnded || res.destroyed) return;
        res.write(ASSET_BYTES.subarray(i * size, Math.min(ASSET_BYTES.length, (i + 1) * size)));
        if (updaterMock.downloadDelayMs > 0 && i < chunks - 1) await sleep(updaterMock.downloadDelayMs);
      }
      res.end();
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "fixture route not found" }));
  } catch (error) {
    try {
      res.writeHead(500);
      res.end(String(error));
    } catch {}
  }
});
await new Promise((resolve) => updaterServer.listen(0, "127.0.0.1", resolve));
const updaterPort = updaterServer.address().port;
const openLog = path.join(temp.tmp, "updater-open.log");

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function openSettings() {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 4000);
  await sleep(180);
}

async function openGeneral() {
  await app.evaluate(`document.querySelector('.settings-tab[data-category="general"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="general"]');
        const pane = document.querySelector('#settings-panel-general');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && Boolean(pane.querySelector('.updates-settings'));
      })()`),
    5000,
  );
  await sleep(200);
}

async function closeSettings() {
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 4000);
  await sleep(120);
}

const headerSnapshot = () =>
  app.evaluate(`(() => {
    const titlebar = document.querySelector('.titlebar');
    const brand = document.querySelector('.titlebar-brand');
    const root = document.querySelector('[data-titlebar-update]');
    const versionEl = document.querySelector('.titlebar-version');
    const statusEl = root?.querySelector('[data-titlebar-update-status-text]');
    const actionBtn = root?.querySelector('[data-titlebar-update-btn]');
    const checkBtn = root?.querySelector('[data-titlebar-update-check]');
    const progressEl = root?.querySelector('[role="progressbar"]');
    const meta = document.querySelector('.titlebar-meta');
    const controls = document.querySelector('.window-controls');
    const brandRect = brand?.getBoundingClientRect();
    const metaRect = meta?.getBoundingClientRect();
    const controlsRect = controls?.getBoundingClientRect();
    const actionRect = actionBtn?.getBoundingClientRect();
    const statusRect = statusEl?.getBoundingClientRect();
    const versionRect = versionEl?.getBoundingClientRect();
    const titlebarRect = titlebar?.getBoundingClientRect();
    const round = (r) => (r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), left: Math.round(r.left) } : null);
    return {
      exists: Boolean(root),
      updateStatus: root?.dataset.updateStatus || '',
      versionText: versionEl?.textContent?.trim() || '',
      versionTitle: versionEl?.getAttribute('title') || '',
      codename: document.querySelector('.titlebar-codename')?.textContent?.trim() || '',
      versionDirAttr: versionEl?.getAttribute('dir') || '',
      versionDirection: versionEl ? getComputedStyle(versionEl).direction : '',
      statusText: statusEl?.textContent?.trim() || '',
      statusRole: statusEl?.getAttribute('role') || '',
      statusLive: statusEl?.getAttribute('aria-live') || '',
      statusBusy: statusEl?.getAttribute('aria-busy') || '',
      statusLabel: statusEl?.getAttribute('aria-label') || '',
      statusTitle: statusEl?.getAttribute('title') || '',
      action: actionBtn
        ? {
            text: actionBtn.textContent?.replace(/\\s+/g, ' ').trim() || '',
            ariaLabel: actionBtn.getAttribute('aria-label') || '',
            title: actionBtn.getAttribute('title') || '',
            disabled: Boolean(actionBtn.disabled),
            rect: round(actionRect),
          }
        : null,
      check: checkBtn
        ? {
            ariaLabel: checkBtn.getAttribute('aria-label') || '',
            title: checkBtn.getAttribute('title') || '',
            disabled: Boolean(checkBtn.disabled),
            busy: checkBtn.getAttribute('aria-busy') || '',
          }
        : null,
      progress: progressEl
        ? {
            value: progressEl.getAttribute('aria-valuenow') || '',
            text: progressEl.getAttribute('aria-valuetext') || '',
          }
        : null,
      readyVisible: (document.querySelector('.titlebar-status')?.textContent || '').includes('Ready'),
      windowButtons: document.querySelectorAll('.window-controls .window-btn').length,
      titlebarOverflow: titlebar ? titlebar.scrollWidth - titlebar.clientWidth : 999,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      titlebarHeight: Math.round(titlebarRect?.height || 0),
      brand: round(brandRect),
      meta: round(metaRect),
      controls: round(controlsRect),
      versionRect: round(versionRect),
      statusRect: round(statusRect),
      actionRect: round(actionRect),
      fits: Boolean(
        brandRect && metaRect && controlsRect &&
        (brandRect.right <= metaRect.left + 1 || metaRect.right <= brandRect.left + 1) &&
        (metaRect.right <= controlsRect.left + 1 || controlsRect.right <= metaRect.left + 1) &&
        controlsRect.right <= window.innerWidth + 1 && controlsRect.left >= -1 &&
        brandRect.left >= -1 && brandRect.right <= window.innerWidth + 1
      ),
    };
  })()`);

try {
  // 1. Static wiring / contract checks (no network, no build required).
  const mainSrc = readFileSync("electron/main.ts", "utf8");
  const preloadSrc = readFileSync("electron/preload.ts", "utf8");
  const typesSrc = readFileSync("src/types.ts", "utf8");
  const storeSrc = readFileSync("src/state/store.ts", "utf8");
  const entrySrc = readFileSync("src/main.tsx", "utf8");
  const settingsSrc = readFileSync("src/components/SettingsModal.tsx", "utf8");
  const componentSrc = readFileSync("src/components/UpdatesSettings.tsx", "utf8");
  const titlebarSrc = readFileSync("src/components/TitleBar.tsx", "utf8");
  const cssSrc = readFileSync("src/styles/updater.css", "utf8");
  const rtlSrc = readFileSync("src/styles/rtl.css", "utf8");
  for (const channel of ["updates:state", "updates:check", "updates:download", "updates:cancel", "updates:install", "updates:open-release"]) {
    ok(mainSrc.includes(`ipcMain.handle("${channel}"`), `main registers IPC handler ${channel}`);
  }
  ok(mainSrc.includes("new UpdaterService(") && mainSrc.includes('broadcastToWindows("updates:changed"'), "main creates UpdaterService and broadcasts updates:changed");
  ok(mainSrc.includes("cleanupStaging({ force: true })") && mainSrc.includes("updaterService.cleanupStaging()"), "main cleans staging on startup and quit");
  ok(
    mainSrc.includes("function scheduleUpdaterAutoCheck") &&
      mainSrc.includes("PI_NOOK_UPDATER_AUTOCHECK") &&
      mainSrc.includes("PI_NOOK_UPDATER_MOCK_URL") &&
      mainSrc.includes("scheduleUpdaterAutoCheck()"),
    "main schedules a launch update check with an eval-only loopback mock transport",
  );
  const autoCheckBlock = mainSrc.slice(
    mainSrc.indexOf("function scheduleUpdaterAutoCheck"),
    mainSrc.indexOf("function scheduleUpdaterAutoCheck") + 1600,
  );
  ok(
    autoCheckBlock.includes(".check()") && !autoCheckBlock.includes(".download()") && !autoCheckBlock.includes(".install()"),
    "launch auto-check is metadata-only (never downloads or installs)",
  );
  ok(
    autoCheckBlock.includes("setInterval(") &&
      autoCheckBlock.includes("browser-window-focus") &&
      autoCheckBlock.includes("UPDATER_AUTO_CHECK_INTERVAL_MS") &&
      autoCheckBlock.includes("UPDATER_AUTO_CHECK_FOCUS_MIN_MS"),
    "launch auto-check schedules throttled periodic and focus metadata checks",
  );
  for (const channel of ["updates:state", "updates:check", "updates:download", "updates:cancel", "updates:install", "updates:open-release", "updates:changed"]) {
    ok(preloadSrc.includes(`"${channel}"`), `preload wires ${channel}`);
  }
  ok(preloadSrc.includes("updates: {") && preloadSrc.includes("onChanged:"), "preload exposes typed updates API with onChanged");
  ok(typesSrc.includes("updates?: {") && typesSrc.includes("openRelease: () => Promise<boolean>"), "renderer types declare window.piDesktop.updates");
  for (const action of ["refreshUpdates", "checkForUpdates", "downloadUpdate", "cancelUpdate", "installUpdate", "openUpdateRelease", "applyUpdatesState"]) {
    ok(storeSrc.includes(`${action}:`), `store exposes ${action}`);
  }
  ok(storeSrc.includes("updateState: UpdateState | null") && storeSrc.includes("updateActionError: string | null"), "store holds updateState/updateActionError");
  ok(entrySrc.includes('import "./styles/updater.css";') && entrySrc.indexOf("./styles/updater.css") < entrySrc.indexOf("./styles/theme-coverage.css"), "updater.css imported before theme-coverage.css");
  ok(entrySrc.includes("updatesApi?.onChanged?.(") && entrySrc.includes("refreshUpdates()"), "renderer subscribes to updates:changed and refreshes initial state");
  ok(settingsSrc.includes("import { UpdatesSettings }") && settingsSrc.includes("<UpdatesSettings fallbackVersion="), "SettingsModal renders UpdatesSettings inside General Updates");
  ok(componentSrc.includes('data-updates-status') && componentSrc.includes('aria-live="polite"') && componentSrc.includes('role="progressbar"'), "UpdatesSettings exposes status/progress semantics");
  ok(
    componentSrc.includes("aria-valuemin={0}") &&
      componentSrc.includes("aria-valuemax={100}") &&
      componentSrc.includes("aria-valuenow={progress}"),
    "UpdatesSettings progressbar exposes numeric min/max/now values",
  );
  for (const progressFile of [
    "src/components/ContextBreakdown.tsx",
    "src/components/Panels.tsx",
    "src/components/SwarmPanel.tsx",
    "src/components/chat/ToolCard.tsx",
  ]) {
    const progressSrc = readFileSync(progressFile, "utf8");
    ok(
      progressSrc.includes('role="progressbar"') &&
        progressSrc.includes("aria-valuemin") &&
        progressSrc.includes("aria-valuemax") &&
        progressSrc.includes("aria-valuenow") &&
        progressSrc.includes("aria-label="),
      `${progressFile} exposes progressbar role and ARIA values`,
    );
  }
  ok(!/<select\b/i.test(componentSrc), "UpdatesSettings uses no native select");
  ok(
    componentSrc.includes("handleInstallClick") &&
      componentSrc.includes("installPendingRef") &&
      componentSrc.includes("disabled={installPending}") &&
      componentSrc.includes("aria-busy={installPending}"),
    "UpdatesSettings disables the Install button while the install invoke is pending (single-flight UI guard)",
  );
  const updaterSrc = readFileSync("electron/updater.ts", "utf8");
  ok(
    updaterSrc.includes("installInFlight") &&
      updaterSrc.includes("export function isQuittingForUpdate") &&
      updaterSrc.includes("recoverStrayAppImageFiles"),
    "updater service exposes single-flight lock, quit-for-update signal and AppImage recovery",
  );
  ok(
    updaterSrc.includes("releaseCache") &&
      updaterSrc.includes("If-None-Match") &&
      updaterSrc.includes("recordRateLimitCooldown") &&
      updaterSrc.includes("transientCheckError"),
    "updater service implements ETag/304 caching, rate-limit cooldown and transient metadata preservation",
  );
  ok(
    updaterSrc.includes("const downloadAbort = new AbortController()") &&
      updaterSrc.includes("signal: downloadAbort.signal"),
    "checksum fetch shares the early AbortController so cancel aborts without waiting for the timeout",
  );
  ok(
    updaterSrc.includes("isWritable(path.dirname(appImagePath))") &&
      updaterSrc.includes("app.relaunch({ execPath: appImage, args: [...this.relaunchArgs] })"),
    "AppImage capability checks parent-directory writability and relaunch targets the APPIMAGE path with argv",
  );
  ok(
    componentSrc.includes("setStoredAutoCheck") &&
      componentSrc.includes("prefsApi.get()") &&
      componentSrc.includes("prefs.update({ updates: { autoCheck: next } })"),
    "UpdatesSettings persists the auto-check toggle and re-syncs it from prefs/store",
  );
  ok(
    titlebarSrc.includes('className="titlebar-version"') &&
      titlebarSrc.includes('dir="ltr"') &&
      titlebarSrc.includes("data-titlebar-update") &&
      titlebarSrc.includes("data-update-status={updateDisplayStatus}"),
    "TitleBar keeps the version pill and exposes header update status hooks",
  );
  ok(
    titlebarSrc.includes('role="status"') &&
      titlebarSrc.includes('aria-live="polite"') &&
      titlebarSrc.includes("aria-busy={updateBusy}"),
    "TitleBar header update status is an accessible live region with busy state",
  );
  ok(
    titlebarSrc.includes("updates.headerUpdate") &&
      titlebarSrc.includes("updates.headerLatest") &&
      titlebarSrc.includes("updates.headerError") &&
      titlebarSrc.includes("updates.headerUnavailable") &&
      titlebarSrc.includes("checkForUpdates") &&
      titlebarSrc.includes("downloadUpdate") &&
      titlebarSrc.includes("cancelUpdate") &&
      titlebarSrc.includes("installUpdate") &&
      titlebarSrc.includes("openUpdateRelease"),
    "TitleBar reuses existing updater state/actions for header status and Update button",
  );
  ok(!/<select\b/i.test(titlebarSrc), "TitleBar uses no native select");
  ok(cssSrc.includes(".updates-settings") && cssSrc.includes(".updates-progress-track") && cssSrc.includes("var(--"), "updater.css defines .updates-* classes using theme variables");
  ok(
    cssSrc.includes(".titlebar-update") &&
      cssSrc.includes(".titlebar-update-status") &&
      cssSrc.includes(".titlebar-update-btn") &&
      cssSrc.includes(".titlebar-update-check") &&
      cssSrc.includes('data-update-status="available"') &&
      cssSrc.includes(".titlebar-update-progress"),
    "updater.css styles header status/Update button with theme variables",
  );
  ok(!/scrollbar-width\s*:|scrollbar-color\s*:/i.test(cssSrc), "updater.css has no native scrollbar overrides");
  ok(!/#[0-9a-f]{3,8}\b/i.test(cssSrc), "updater.css uses theme variables (no hardcoded hex colors)");
  ok(
    rtlSrc.includes(".titlebar-version") && rtlSrc.includes(".titlebar-update-progress") && /direction:\s*ltr/.test(rtlSrc),
    "rtl.css keeps version and update progress LTR in RTL",
  );

  const localeDir = "src/locales";
  const localeFiles = readdirSync(localeDir).filter((name) => name.endsWith(".ts") && name !== "index.ts");
  ok(localeFiles.length === 12, `12 built-in locale files present (${localeFiles.length})`);
  const localeKeys = (file) =>
    [...readFileSync(path.join(localeDir, file), "utf8").matchAll(/^  "([^"]+)":/gm)].map((m) => m[1]);
  const enKeys = localeKeys("en.ts");
  const requiredKeys = [
    "updates.currentVersion",
    "updates.statusLabel",
    "updates.idle",
    "updates.checking",
    "updates.upToDate",
    "updates.available",
    "updates.download",
    "updates.retryDownload",
    "updates.downloading",
    "updates.verifying",
    "updates.ready",
    "updates.installing",
    "updates.cancel",
    "updates.check",
    "updates.checkingButton",
    "updates.install",
    "updates.installHint",
    "updates.manualRequired",
    "updates.openRelease",
    "updates.releaseNotes",
    "updates.published",
    "updates.viewOnGitHub",
    "updates.errorNoRelease",
    "updates.errorStatus",
    "updates.errorGeneric",
    "updates.bytesProgress",
    "updates.bytesUnknown",
    "updates.percent",
    "updates.devBuild",
    "updates.macGatekeeper",
    "updates.headerIdle",
    "updates.headerChecking",
    "updates.headerLatest",
    "updates.headerAvailable",
    "updates.headerError",
    "updates.headerUpdateError",
    "updates.headerUnavailable",
    "updates.headerDownloading",
    "updates.headerVerifying",
    "updates.headerReady",
    "updates.headerInstalling",
    "updates.headerUpdate",
    "updates.headerRetry",
    "updates.headerRelease",
  ];
  ok(enKeys.length === 2735, "en.ts has 2735 keys (" + enKeys.length + ")");
  ok(requiredKeys.every((key) => enKeys.includes(key)), "en.ts contains all updates.* keys");
  for (const file of localeFiles) {
    const keys = localeKeys(file);
    ok(keys.length === enKeys.length && enKeys.every((key) => keys.includes(key)), `${file} keeps locale key parity (${keys.length}/${enKeys.length})`);
    ok(requiredKeys.every((key) => keys.includes(key)), `${file} contains updates.* keys`);
  }
  const ruSrc = readFileSync(path.join(localeDir, "ru.ts"), "utf8");
  ok(
    ruSrc.includes('"updates.check": "Проверить обновления"') &&
      ruSrc.includes('"updates.errorNoRelease": "Опубликованных релизов пока нет.') &&
      ruSrc.includes('"updates.headerUpdate": "Обновить"'),
    "ru.ts has Russian updates translations",
  );

  // 2. Live UI: launch with the local updater fixture. The auto-check is held
  // in `checking` until we release it so the loading state is deterministic.
  if (process.env.PI_UPDATER_UI_STATIC_ONLY === "1") {
    try {
      temp.cleanup();
    } catch {}
    const passed = finish();
    process.exit(passed ? 0 : 1);
  }
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-14T00-00-00-000Z",
    turns: [{ text: "Updater fixture prompt", replyText: "Updater fixture reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  const isolatedRoot = process.env.PI_UPDATER_UI_ROOT || undefined;
  app = await launchElectron({
    env: {
      ...temp.env,
      APPIMAGE: "",
      PI_NOOK_UPDATER_MOCK_URL: `http://127.0.0.1:${updaterPort}`,
      PI_NOOK_UPDATER_OPEN_LOG: openLog,
    },
    cdpPort: EVAL_CDP_PORT,
    ...(isolatedRoot ? { root: isolatedRoot } : {}),
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(200);

  // 2a. Checking/loading state: version visible, status live, check disabled.
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus === 'checking'`),
    8000,
  );
  const checking = await headerSnapshot();
  ok(checking.exists && checking.versionText === "v1.0.0", "header shows installed version while checking: " + checking.versionText);
  ok(checking.versionTitle === "Version 1.0.0 · Glee" && checking.codename === "Glee", "header version tooltip and Glee codename badge are visible: " + JSON.stringify({ title: checking.versionTitle, codename: checking.codename }));
  ok(checking.versionDirAttr === "ltr" && checking.versionDirection === "ltr", "version text is explicitly LTR");
  ok(checking.updateStatus === "checking" && checking.statusText === "Checking…", "header shows checking status: " + checking.statusText);
  ok(checking.statusRole === "status" && checking.statusLive === "polite", "header update status is aria-live polite");
  ok(checking.statusBusy === "true" && checking.statusTitle === "Checking GitHub releases…", "checking state exposes aria-busy and descriptive title");
  ok(checking.check && checking.check.disabled && checking.check.busy === "true", "header check button is disabled while checking");
  ok(checking.action === null, "no Update button while checking");
  ok(checking.readyVisible && checking.windowButtons === 4, "header keeps Ready status and window controls");
  ok(checking.titlebarOverflow <= 1 && checking.docOverflow <= 1 && checking.fits, "checking header fits 1440×920");

  // Release the auto-check → update available (v1.1.0).
  updaterMock.mode = "available";
  await waitFor(() => updaterMock.holdReached, 4000).catch(() => {});
  updaterMock.releaseHold?.();
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus === 'available'`),
    6000,
  );
  const available = await headerSnapshot();
  ok(available.versionText === "v1.0.0", "header keeps installed version when an update is available");
  ok(available.updateStatus === "available" && available.statusText === "v1.1.0 available", "header shows latest available version: " + available.statusText);
  ok(available.statusTitle === "Version v1.1.0 is available.", "available status title carries full localized sentence");
  ok(available.statusRole === "status" && available.statusLive === "polite" && available.statusBusy === "false", "available status remains polite and not busy");
  ok(
    available.action && available.action.text === "Update" && available.action.ariaLabel === "Download update" && !available.action.disabled,
    "update-available state shows an enabled Update button",
  );
  ok(available.action?.rect && available.action.rect.h >= 18 && available.action.rect.w >= 40, "Update button has stable compact dimensions");
  ok(available.check === null, "header hides the check icon while an update is available");
  ok(available.titlebarOverflow <= 1 && available.docOverflow <= 1 && available.fits && available.titlebarHeight <= 44, "available header fits 1440×920 without overflow");
  await app.screenshot(artifactPath("header-update-available-1440.png"));

  // 2b. Compact 1024×600 fit with Update button + version + status.
  await metrics(1024, 600);
  await sleep(280);
  const compactHeader = await headerSnapshot();
  ok(compactHeader.versionText === "v1.0.0" && compactHeader.statusText === "v1.1.0 available", "1024: version and update status stay visible");
  ok(compactHeader.action && compactHeader.action.text === "Update", "1024: Update button stays visible");
  ok(
    compactHeader.titlebarOverflow <= 1 &&
      compactHeader.docOverflow <= 0 &&
      compactHeader.fits &&
      compactHeader.brand.right <= compactHeader.meta.left + 1 &&
      compactHeader.controls.right <= 1024 &&
      compactHeader.windowButtons === 4 &&
      compactHeader.readyVisible,
    "1024: header controls do not overlap or overflow",
  );
  await app.screenshot(artifactPath("header-update-1024.png"));
  await metrics(1440, 920);
  await sleep(220);

  // 2c. Explicit Update → downloading progress → Cancel returns to available.
  updaterMock.mode = "available";
  updaterMock.downloadDelayMs = 140;
  updaterMock.downloadChunks = 8;
  await app.evaluate(`document.querySelector('[data-titlebar-update-btn]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus === 'downloading'`),
    6000,
  );
  const downloading = await headerSnapshot();
  ok(downloading.updateStatus === "downloading" && /^Downloading \d+%$/.test(downloading.statusText), "Update click starts download with progress copy: " + downloading.statusText);
  ok(downloading.statusBusy === "true" && downloading.statusLive === "polite", "download state is busy and live-announced");
  ok(downloading.progress && Number(downloading.progress.value) >= 0, "download state exposes a progressbar with value");
  ok(downloading.action && downloading.action.text === "Cancel" && !downloading.action.disabled, "download state shows enabled Cancel button");
  ok(!existsSync(openLog), "explicit Update click downloads without opening a release page yet");
  await app.evaluate(`document.querySelector('[data-titlebar-update-btn]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus === 'available'`),
    6000,
  );
  const afterCancel = await headerSnapshot();
  ok(afterCancel.statusText === "v1.1.0 available" && afterCancel.action?.text === "Update", "Cancel returns to update-available with Update button");
  ok(afterCancel.action?.disabled === false, "Update button is re-enabled after cancel");

  // 2d. Complete download → ready (manual fallback in dev build) → open release page.
  updaterMock.downloadDelayMs = 60;
  updaterMock.downloadChunks = 4;
  await app.evaluate(`document.querySelector('[data-titlebar-update-btn]')?.click()`);
  await waitFor(
    () => app.evaluate(`["ready","verifying"].includes(document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus)`),
    8000,
  );
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus === 'ready'`),
    8000,
  );
  const ready = await headerSnapshot();
  ok(ready.updateStatus === "ready" && ready.statusText === "Update ready", "completed download shows ready status: " + ready.statusText);
  ok(ready.statusTitle === "Update downloaded and verified.", "ready status carries verifier title");
  ok(
    ready.action && ready.action.text === "Release page" && ready.action.ariaLabel === "Open release page" && !ready.action.disabled,
    "dev/manual build falls back to Release page action",
  );
  ok(
    (ready.action?.title || "").includes("Automatic install isn't available"),
    "manual fallback explains why automatic install is unavailable",
  );
  await app.screenshot(artifactPath("header-update-ready-1440.png"));

  // Settings reflects the ready/manual state too (existing updater UI contract).
  await openSettings();
  await openGeneral();
  const readySettings = await app.evaluate(`(() => {
    const section = document.querySelector('#settings-panel-general [data-settings-section="updates"]');
    const root = section?.querySelector('.updates-settings');
    return {
      status: root?.dataset.updatesStatus || '',
      statusText: section?.querySelector('[data-updates-status-text]')?.textContent?.trim() || '',
      releaseCard: Boolean(section?.querySelector('[data-updates-release]')),
      manualNote: section?.querySelector('.updates-manual-note')?.textContent?.trim() || '',
      releaseButton: section?.querySelector('.updates-release-btn')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      installButtons: section?.querySelectorAll('.updates-install-btn').length || 0,
      autoCheck: section?.querySelector('[data-updates-autocheck]')?.getAttribute('aria-checked') || '',
    };
  })()`);
  ok(readySettings.status === "ready" && readySettings.statusText === "Update downloaded and verified.", "Settings reflects ready state");
  ok(readySettings.releaseCard && readySettings.manualNote.includes("Automatic install isn't available"), "Settings shows release card and manual fallback note");
  ok(readySettings.releaseButton === "Open release page" && readySettings.installButtons === 0, "Settings offers Open release page (no install) in dev/manual build");
  ok(readySettings.autoCheck === "false", "Settings renders the opt-in launch auto-check toggle, off by default");
  await app.evaluate(`document.querySelector('[data-updates-autocheck]')?.click()`);
  const prefsPath = path.join(temp.xdg, "pi-nook", "prefs.json");
  const autoCheckOn = await waitFor(() => {
    try {
      return JSON.parse(readFileSync(prefsPath, "utf8"))?.updates?.autoCheck === true;
    } catch {
      return false;
    }
  }, 4000).then(() => true).catch(() => false);
  ok(autoCheckOn, "auto-check toggle persists prefs.updates.autoCheck=true");
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-updates-autocheck]')?.getAttribute('aria-checked') === 'true'`),
    2000,
  ).catch(() => {});
  const immediateOn = await app.evaluate(`document.querySelector('[data-updates-autocheck]')?.getAttribute('aria-checked')`);
  ok(immediateOn === "true", "auto-check toggle updates the live UI/store immediately");
  await closeSettings();
  await openSettings();
  await openGeneral();
  const reopenedOn = await app.evaluate(`document.querySelector('[data-updates-autocheck]')?.getAttribute('aria-checked')`);
  ok(reopenedOn === "true", "auto-check toggle stays checked after Settings reopen (persistence sync)");
  await app.evaluate(`document.querySelector('[data-updates-autocheck]')?.click()`);
  const autoCheckOff = await waitFor(() => {
    try {
      return JSON.parse(readFileSync(prefsPath, "utf8"))?.updates?.autoCheck === false;
    } catch {
      return false;
    }
  }, 4000).then(() => true).catch(() => false);
  ok(autoCheckOff, "auto-check toggle persists prefs.updates.autoCheck=false");
  const immediateOff = await app.evaluate(`document.querySelector('[data-updates-autocheck]')?.getAttribute('aria-checked')`);
  ok(immediateOff === "false", "auto-check toggle off updates the live UI/store immediately");
  await closeSettings();

  await app.evaluate(`document.querySelector('[data-titlebar-update-btn]')?.click()`);
  await waitFor(() => existsSync(openLog) && readFileSync(openLog, "utf8").includes(RELEASE_URL), 4000);
  ok(readFileSync(openLog, "utf8").includes(RELEASE_URL), "Release page action opens the existing open-release URL via mock shell");

  // 2e. Draft/offline check error is visible, recoverable and keeps version.
  await openSettings();
  await openGeneral();
  updaterMock.mode = "no_release";
  await app.evaluate(`document.querySelector('.updates-check-btn')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus === 'error'`),
    6000,
  );
  const errorHeader = await headerSnapshot();
  ok(errorHeader.versionText === "v1.0.0", "version stays visible on update check failure");
  ok(errorHeader.updateStatus === "error" && errorHeader.statusText === "Update check failed", "draft/offline error shows check-failed status: " + errorHeader.statusText);
  ok(
    errorHeader.statusTitle.includes("No published release yet") &&
      (errorHeader.statusLabel || "").includes("Update check failed: No published release yet"),
    "error status carries the draft-release explanation for tooltips/screen readers",
  );
  ok(
    errorHeader.action && errorHeader.action.text === "Retry" && errorHeader.action.ariaLabel === "Check for updates" && !errorHeader.action.disabled,
    "check error offers an enabled Retry button",
  );
  ok(errorHeader.statusLive === "polite", "error status stays live-announced without crashing");
  const errorSettings = await app.evaluate(`(() => {
    const section = document.querySelector('#settings-panel-general [data-settings-section="updates"]');
    return {
      errorRow: section?.querySelector('.updates-error-row')?.textContent?.trim() || '',
      statusText: section?.querySelector('[data-updates-status-text]')?.textContent?.trim() || '',
      currentVersion: section?.querySelector('[data-updates-current-version]')?.textContent?.trim() || '',
    };
  })()`);
  ok(errorSettings.errorRow.includes("No published release yet"), "Settings surfaces the draft-release error");
  ok(errorSettings.statusText === "Update failed." && errorSettings.currentVersion === "v1.0.0", "Settings keeps version and error status");
  await closeSettings();

  updaterMock.mode = "up_to_date";
  await app.evaluate(`document.querySelector('[data-titlebar-update-btn]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus === 'up_to_date'`),
    6000,
  );
  const latest = await headerSnapshot();
  ok(latest.versionText === "v1.0.0" && latest.statusText === "Up to date", "up-to-date header keeps version and subtle latest status");
  ok(latest.statusTitle === "You're on the latest version.", "up-to-date status has descriptive title");
  ok(latest.action === null, "no Update/Retry button when up to date");
  ok(latest.check && !latest.check.disabled && latest.check.ariaLabel === "Check for updates", "up-to-date state offers an enabled Check for updates button");
  ok(latest.statusRole === "status" && latest.statusLive === "polite" && latest.statusBusy === "false", "up-to-date status is polite and idle");
  ok(latest.titlebarOverflow <= 1 && latest.docOverflow <= 1 && latest.fits, "up-to-date header fits 1440×920");

  // Manual re-check from up-to-date brings back the Update button.
  updaterMock.mode = "available";
  await app.evaluate(`document.querySelector('[data-titlebar-update-check]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('[data-titlebar-update]')?.dataset?.updateStatus === 'available'`),
    6000,
  );
  const rechecked = await headerSnapshot();
  ok(rechecked.action?.text === "Update" && rechecked.statusText === "v1.1.0 available", "header check button re-checks and restores Update button");

  // 2f. RTL at 1024×600: version/progress stay LTR, header still fits.
  await metrics(1024, 600);
  await app.evaluate(`document.documentElement.dir = 'rtl'`);
  await sleep(260);
  const rtl = await headerSnapshot();
  ok(rtl.versionDirection === "ltr" && rtl.versionDirAttr === "ltr", "RTL: version text stays LTR");
  ok(rtl.versionText === "v1.0.0" && rtl.statusText === "v1.1.0 available" && rtl.action?.text === "Update", "RTL: header version, status and Update button stay visible");
  ok(rtl.titlebarOverflow <= 1 && rtl.docOverflow <= 0 && rtl.fits, "RTL: header fits 1024×600 without overflow");
  await app.screenshot(artifactPath("header-update-rtl-1024.png"));
  await app.evaluate(`document.documentElement.dir = 'ltr'`);
  await metrics(1440, 920);
  await sleep(240);

  // 2g. Settings → General → Updates (up_to_date) contract + 1024×600 fit.
  updaterMock.mode = "up_to_date";
  await openSettings();
  await openGeneral();
  await app.evaluate(`document.querySelector('.updates-check-btn')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`document.querySelector('#settings-panel-general .updates-settings')?.dataset?.updatesStatus === 'up_to_date'`),
    6000,
  );
  await sleep(200);

  const general = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-general');
    const section = pane?.querySelector('[data-settings-section="updates"]');
    const root = section?.querySelector('.updates-settings');
    const buttons = [...(section?.querySelectorAll('button') || [])].map((el) => ({
      text: (el.textContent || '').replace(/\\s+/g, ' ').trim(),
      disabled: el.disabled,
      ariaLabel: el.getAttribute('aria-label') || '',
      cls: el.className || '',
    }));
    const check = section?.querySelector('.updates-check-btn');
    const statusEl = section?.querySelector('[data-updates-status-text]');
    const paneButtons = [...(pane?.querySelectorAll('button') || [])].map((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim());
    const rootRect = root?.getBoundingClientRect();
    const sectionRect = section?.getBoundingClientRect();
    return {
      hasSection: Boolean(section),
      hasRoot: Boolean(root),
      status: root?.dataset.updatesStatus || '',
      platform: root?.dataset.updatesPlatform || '',
      currentVersion: section?.querySelector('[data-updates-current-version]')?.textContent?.trim() || '',
      statusText: statusEl?.textContent?.trim() || '',
      statusRole: statusEl?.getAttribute('role') || '',
      statusLive: statusEl?.getAttribute('aria-live') || '',
      appVersionPill: pane?.querySelector('[data-app-version]')?.textContent?.trim() || '',
      buttons,
      paneButtons,
      checkText: check?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      checkDisabled: Boolean(check?.disabled),
      checkAriaLabel: check?.getAttribute('aria-label') || '',
      checkBusy: check?.getAttribute('aria-busy') || '',
      nativeSelects: section?.querySelectorAll('select').length || 0,
      progressBars: section?.querySelectorAll('[data-updates-progress], [role="progressbar"]').length || 0,
      installButtons: section?.querySelectorAll('.updates-install-btn').length || 0,
      downloadButtons: section?.querySelectorAll('.updates-download-btn').length || 0,
      releaseCards: section?.querySelectorAll('[data-updates-release]').length || 0,
      display: root ? getComputedStyle(root).display : '',
      sectionOverflow: section ? section.scrollWidth - section.clientWidth : 999,
      paneWidth: sectionRect?.width || 0,
      rootWidth: rootRect?.width || 0,
      checkRect: check?.getBoundingClientRect ? { w: check.getBoundingClientRect().width, h: check.getBoundingClientRect().height } : null,
      modalOverflow: (() => {
        const card = document.querySelector('.modal-settings');
        if (!card) return 999;
        const r = card.getBoundingClientRect();
        return Math.max(0, Math.round(r.right - window.innerWidth), Math.round(r.bottom - window.innerHeight));
      })(),
    };
  })()`);

  ok(general.hasSection && general.hasRoot, "Updates section contains UpdatesSettings");
  ok(general.status === "up_to_date", "Settings updater status is up_to_date after check: " + general.status);
  ok(/^v\d+\.\d+\.\d+/.test(general.currentVersion), "updater shows installed version: " + general.currentVersion);
  ok(/^v\d+\.\d+\.\d+/.test(general.appVersionPill), "existing app version pill preserved: " + general.appVersionPill);
  ok(general.statusText === "You're on the latest version.", "up-to-date status copy shown: " + general.statusText);
  ok(general.statusRole === "status" && general.statusLive === "polite", "status is aria-live polite");
  ok(general.checkText === "Check for updates" && !general.checkDisabled && general.checkAriaLabel === "Check for updates", "Check for updates button enabled and labelled");
  ok(general.checkBusy === "false" && general.checkRect && general.checkRect.h >= 24, "Check button has stable layout");
  ok(general.buttons.some((b) => b.text.includes("pi.dev")) && general.buttons.some((b) => b.text.includes("GitHub")), "pi.dev and GitHub buttons preserved in Updates section");
  ok(general.paneButtons.some((b) => b.includes("pi.dev")) && general.paneButtons.some((b) => b.includes("GitHub")), "General pane still exposes pi.dev/GitHub links");
  ok(general.nativeSelects === 0, "no native select in updater UI");
  ok(general.progressBars === 0 && general.installButtons === 0 && general.downloadButtons === 0 && general.releaseCards === 0, "up-to-date state shows no progress/install/download/release cards");
  ok(general.display === "flex" && general.sectionOverflow <= 1, "updater layout fits section width without horizontal overflow");
  ok(general.modalOverflow <= 1, "Settings modal still fits the viewport");

  // 3. Compact viewport 1024×600: section and header remain usable, no overflow.
  await metrics(1024, 600);
  await sleep(280);
  await app.evaluate(`document.querySelector('.settings-tab[data-category="general"]')?.click()`);
  await sleep(180);
  const compact = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-general');
    const section = pane?.querySelector('[data-settings-section="updates"]');
    const root = section?.querySelector('.updates-settings');
    const check = section?.querySelector('.updates-check-btn');
    const card = document.querySelector('.modal-settings');
    const cardRect = card?.getBoundingClientRect();
    const titlebar = document.querySelector('.titlebar');
    const brand = document.querySelector('.titlebar-brand');
    const meta = document.querySelector('.titlebar-meta');
    const brandRect = brand?.getBoundingClientRect();
    const metaRect = meta?.getBoundingClientRect();
    return {
      visible: Boolean(root && root.getClientRects().length > 0 && pane && !pane.hidden),
      overflow: section ? section.scrollWidth - section.clientWidth : 999,
      paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : 999,
      checkVisible: Boolean(check && check.getClientRects().length > 0),
      cardFits: cardRect ? cardRect.width <= window.innerWidth + 1 && cardRect.height <= window.innerHeight + 1 : false,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      headerOverflow: titlebar ? titlebar.scrollWidth - titlebar.clientWidth : 999,
      headerFits: Boolean(brandRect && metaRect && brandRect.right <= metaRect.left + 1),
      headerHeight: Math.round(titlebar?.getBoundingClientRect().height || 0),
    };
  })()`);
  ok(compact.visible && compact.checkVisible, "updater UI visible at 1024x600");
  ok(compact.overflow <= 1 && compact.paneOverflow <= 1 && compact.docOverflow <= 0, "no horizontal overflow at 1024x600");
  ok(compact.cardFits, "Settings modal fits 1024x600");
  ok(compact.headerOverflow <= 1 && compact.headerFits && compact.headerHeight <= 44, "header remains compact at 1024x600 with Settings open");
  await app.screenshot(artifactPath("updater-settings-1024.png"));

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during updater UI flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1600));
} finally {
  try {
    updaterMock.releaseHold?.();
  } catch {}
  try {
    await app?.stop();
  } catch {}
  try {
    updaterServer.closeAllConnections?.();
    updaterServer.close?.();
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
