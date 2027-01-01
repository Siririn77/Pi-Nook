/**
 * updater-ui — Settings → General → Updates: polished in-app updater UI,
 * preserved app version pill + pi.dev/GitHub buttons, accessible status,
 * headless-safe initial state and source wiring checks.
 */
import { chmodSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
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

try {
  // 1. Static wiring / contract checks (no network, no build required).
  const mainSrc = readFileSync("electron/main.ts", "utf8");
  const preloadSrc = readFileSync("electron/preload.ts", "utf8");
  const typesSrc = readFileSync("src/types.ts", "utf8");
  const storeSrc = readFileSync("src/state/store.ts", "utf8");
  const entrySrc = readFileSync("src/main.tsx", "utf8");
  const settingsSrc = readFileSync("src/components/SettingsModal.tsx", "utf8");
  const componentSrc = readFileSync("src/components/UpdatesSettings.tsx", "utf8");
  const cssSrc = readFileSync("src/styles/updater.css", "utf8");
  for (const channel of ["updates:state", "updates:check", "updates:download", "updates:cancel", "updates:install", "updates:open-release"]) {
    ok(mainSrc.includes(`ipcMain.handle("${channel}"`), `main registers IPC handler ${channel}`);
  }
  ok(mainSrc.includes("new UpdaterService(") && mainSrc.includes('broadcastToWindows("updates:changed"'), "main creates UpdaterService and broadcasts updates:changed");
  ok(mainSrc.includes("cleanupStaging({ force: true })") && mainSrc.includes("updaterService.cleanupStaging()"), "main cleans staging on startup and quit");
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
  ok(!/<select\b/i.test(componentSrc), "UpdatesSettings uses no native select");
  ok(cssSrc.includes(".updates-settings") && cssSrc.includes(".updates-progress-track") && cssSrc.includes("var(--"), "updater.css defines .updates-* classes using theme variables");
  ok(!/scrollbar-width\s*:|scrollbar-color\s*:/i.test(cssSrc), "updater.css has no native scrollbar overrides");
  ok(!/#[0-9a-f]{3,8}\b/i.test(cssSrc), "updater.css uses theme variables (no hardcoded hex colors)");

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
  ];
  ok(requiredKeys.every((key) => enKeys.includes(key)), "en.ts contains all updates.* keys");
  for (const file of localeFiles) {
    const keys = localeKeys(file);
    ok(keys.length === enKeys.length && enKeys.every((key) => keys.includes(key)), `${file} keeps locale key parity (${keys.length}/${enKeys.length})`);
    ok(requiredKeys.every((key) => keys.includes(key)), `${file} contains updates.* keys`);
  }
  const ruSrc = readFileSync(path.join(localeDir, "ru.ts"), "utf8");
  ok(ruSrc.includes('"updates.check": "Проверить обновления"') && ruSrc.includes('"updates.errorNoRelease": "Опубликованных релизов пока нет.'), "ru.ts has Russian updates translations");

  // 2. Live UI: open Settings → General → Updates.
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
    env: temp.env,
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

  await openSettings();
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
  ok(general.status === "idle", "initial updater status is idle (no network on startup): " + general.status);
  ok(/^v\d+\.\d+\.\d+/.test(general.currentVersion), "updater shows installed version: " + general.currentVersion);
  ok(/^v\d+\.\d+\.\d+/.test(general.appVersionPill), "existing app version pill preserved: " + general.appVersionPill);
  ok(general.statusText === "Not checked yet", "idle status copy shown: " + general.statusText);
  ok(general.statusRole === "status" && general.statusLive === "polite", "status is aria-live polite");
  ok(general.checkText === "Check for updates" && !general.checkDisabled && general.checkAriaLabel === "Check for updates", "Check for updates button enabled and labelled");
  ok(general.checkBusy === "false" && general.checkRect && general.checkRect.h >= 24, "Check button has stable layout");
  ok(general.buttons.some((b) => b.text.includes("pi.dev")) && general.buttons.some((b) => b.text.includes("GitHub")), "pi.dev and GitHub buttons preserved in Updates section");
  ok(general.paneButtons.some((b) => b.includes("pi.dev")) && general.paneButtons.some((b) => b.includes("GitHub")), "General pane still exposes pi.dev/GitHub links");
  ok(general.nativeSelects === 0, "no native select in updater UI");
  ok(general.progressBars === 0 && general.installButtons === 0 && general.downloadButtons === 0 && general.releaseCards === 0, "idle state shows no progress/install/download/release cards");
  ok(general.display === "flex" && general.sectionOverflow <= 1, "updater layout fits section width without horizontal overflow");
  ok(general.modalOverflow <= 1, "Settings modal still fits the viewport");

  // 3. Compact viewport 1024x600: section remains usable, no overflow.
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
    return {
      visible: Boolean(root && root.getClientRects().length > 0 && pane && !pane.hidden),
      overflow: section ? section.scrollWidth - section.clientWidth : 999,
      paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : 999,
      checkVisible: Boolean(check && check.getClientRects().length > 0),
      cardFits: cardRect ? cardRect.width <= window.innerWidth + 1 && cardRect.height <= window.innerHeight + 1 : false,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(compact.visible && compact.checkVisible, "updater UI visible at 1024x600");
  ok(compact.overflow <= 1 && compact.paneOverflow <= 1 && compact.docOverflow <= 0, "no horizontal overflow at 1024x600");
  ok(compact.cardFits, "Settings modal fits 1024x600");

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during updater UI flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1600));
} finally {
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
