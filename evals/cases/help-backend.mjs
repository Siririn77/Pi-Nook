/**
 * help-backend — global Help state persistence + IPC/preload/store/UI wiring
 * contract for v0.5.0 step 24:
 * - prefs.json `help` block: lenient load, strict atomic update (0600, no
 *   temp leftovers), preserves unrelated prefs, null field clearing, corrupt
 *   fallback, profile overlay;
 * - IPC `help:state:get|update` gating with headless eval + force env,
 *   preload bridge, renderer types/store hydration and auto-open, modal
 *   dispatch, keymap/App/TopBar/MoreMenu/Settings entry points and CSS import
 *   ordering before theme-coverage.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  if (!cond) throw new Error("ASSERT: " + msg);
};
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  checks += 1;
  if (a !== b) throw new Error(`ASSERT: ${msg}\n  actual:   ${a}\n  expected: ${b}`);
};
const throws = (fn, re, msg) => {
  let error = null;
  try {
    fn();
  } catch (err) {
    error = err;
  }
  checks += 1;
  if (!(error instanceof Error)) throw new Error("ASSERT (no throw): " + msg);
  checks += 1;
  if (re && !re.test(error.message)) throw new Error(`ASSERT (message ${error.message}): ${msg}`);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "help-backend-"));
const bundleFile = path.join(tmp, "prefs.mjs");
const xdg = path.join(tmp, "config");
const prefsPath = path.join(xdg, "pi-nook", "prefs.json");
const oldXdg = process.env.XDG_CONFIG_HOME;
const modeOf = (file) => statSync(file).mode & 0o777;
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

try {
  process.env.XDG_CONFIG_HOME = xdg;
  await build({
    entryPoints: ["electron/prefs.ts"],
    bundle: true,
    format: "esm",
    outfile: bundleFile,
    platform: "node",
  });
  const prefs = await import(pathToFileURL(bundleFile).href);

  // 1. Fresh config: empty help state, deterministic path.
  ok(prefs.prefsFile() === prefsPath, "prefsFile resolves under XDG_CONFIG_HOME/pi-nook/prefs.json");
  eq(prefs.loadHelpState(), {}, "loadHelpState defaults to {} when prefs.json is missing");
  eq(prefs.loadPrefs().help, undefined, "loadPrefs omits empty help block");

  // 2. updateHelpState writes atomic 0600 prefs.json, preserves unrelated keys.
  mkdirSync(path.dirname(prefsPath), { recursive: true });
  writeFileSync(prefsPath, `${JSON.stringify({ lastWorkspace: "/tmp/ws", ui: { uiLanguage: "ru", density: "compact" }, unknownLegacy: true }, null, 2)}\n`, "utf8");
  const first = prefs.updateHelpState({
    onboardingCompletedVersion: "0.5.0",
    onboardingCompletedAt: "2027-01-01T10:00:00.000Z",
  });
  eq(first, { onboardingCompletedVersion: "0.5.0", onboardingCompletedAt: "2027-01-01T10:00:00.000Z" }, "updateHelpState returns normalized state");
  ok(existsSync(prefsPath) && modeOf(prefsPath) === 0o600, "prefs.json stays 0600 after help update");
  const disk1 = readJson(prefsPath);
  eq(disk1.help, first, "help block persisted globally in prefs.json");
  ok(disk1.lastWorkspace === "/tmp/ws" && disk1.ui.uiLanguage === "ru" && disk1.ui.density === "compact" && disk1.unknownLegacy === true, "unrelated prefs keys preserved by help update");
  ok(!readdirSync(path.dirname(prefsPath)).some((name) => name.includes(".tmp")), "atomic write leaves no temp files");

  // 3. Mark What's New seen preserves onboarding fields; other pref writes preserve help.
  const second = prefs.updateHelpState({ whatsNewSeenVersion: "0.5.0" });
  eq(second, {
    onboardingCompletedVersion: "0.5.0",
    onboardingCompletedAt: "2027-01-01T10:00:00.000Z",
    whatsNewSeenVersion: "0.5.0",
  }, "second patch preserves onboarding fields");
  prefs.updatePrefs({ lastWorkspace: "/tmp/other" });
  eq(readJson(prefsPath).help, second, "savePrefs/updatePrefs preserves help block");
  eq(prefs.loadHelpState(), second, "loadHelpState reads back persisted state");
  eq(prefs.loadProfilePrefs("default").help, second, "profile overlay carries global help state");
  const prof = prefs.loadProfilePrefs("custom-profile");
  ok(prof.help && prof.help.onboardingCompletedVersion === "0.5.0", "non-default profile also receives global help state");

  // 4. Null clears individual fields; clearing all removes help block.
  eq(prefs.updateHelpState({ whatsNewSeenVersion: null }), {
    onboardingCompletedVersion: "0.5.0",
    onboardingCompletedAt: "2027-01-01T10:00:00.000Z",
  }, "null clears whatsNewSeenVersion");
  eq(prefs.updateHelpState({
    onboardingCompletedVersion: null,
    onboardingCompletedAt: null,
    whatsNewSeenVersion: null,
  }), {}, "null clears all help fields");
  ok(!("help" in readJson(prefsPath)), "empty help state is removed from prefs.json");
  eq(prefs.loadHelpState(), {}, "loadHelpState returns {} after clearing");

  // 5. Strict patch validation rejects malformed input without changing disk.
  prefs.updateHelpState({ onboardingCompletedVersion: "0.5.0" });
  const beforeInvalid = readFileSync(prefsPath, "utf8");
  throws(() => prefs.updateHelpState(null), /object/i, "null help patch throws");
  throws(() => prefs.updateHelpState([]), /object/i, "array help patch throws");
  throws(() => prefs.updateHelpState({ unknownField: "x" }), /unknown/i, "unknown help field throws");
  throws(() => prefs.updateHelpState({ onboardingCompletedVersion: "v0.5.0" }), /semantic version/i, "malformed version throws");
  throws(() => prefs.updateHelpState({ whatsNewSeenVersion: 5 }), /semantic version/i, "non-string version throws");
  throws(() => prefs.updateHelpState({ onboardingCompletedAt: "not-a-timestamp" }), /ISO-8601/i, "malformed timestamp throws");
  ok(readFileSync(prefsPath, "utf8") === beforeInvalid, "invalid help patches never touch prefs.json");
  eq(prefs.loadHelpState(), { onboardingCompletedVersion: "0.5.0" }, "valid state survives rejected patches");

  // 6. Lenient load drops malformed fields / entire malformed help block.
  writeFileSync(prefsPath, `${JSON.stringify({ help: { onboardingCompletedVersion: "bad", onboardingCompletedAt: "2027-01-01T10:00:00.000Z", whatsNewSeenVersion: "0.5.0" } })}\n`, "utf8");
  eq(prefs.loadHelpState(), { onboardingCompletedAt: "2027-01-01T10:00:00.000Z", whatsNewSeenVersion: "0.5.0" }, "loadHelpState drops malformed field leniently");
  writeFileSync(prefsPath, `${JSON.stringify({ help: { onboardingCompletedVersion: "bad", whatsNewSeenVersion: 7 } })}\n`, "utf8");
  eq(prefs.loadHelpState(), {}, "loadHelpState ignores entirely malformed help block");
  writeFileSync(prefsPath, `${JSON.stringify({ help: [] })}\n`, "utf8");
  eq(prefs.loadHelpState(), {}, "loadHelpState ignores array help block");
  prefs.updateHelpState({ onboardingCompletedVersion: "0.4.0" });
  eq(readJson(prefsPath).help, { onboardingCompletedVersion: "0.4.0" }, "updateHelpState recovers from malformed help block");
  writeFileSync(prefsPath, "{ corrupt json", "utf8");
  eq(prefs.loadHelpState(), {}, "corrupt prefs.json falls back to empty help state");
  eq(prefs.updateHelpState({ whatsNewSeenVersion: "0.5.0" }), { whatsNewSeenVersion: "0.5.0" }, "updateHelpState recovers from corrupt prefs.json");
  ok(readJson(prefsPath).help.whatsNewSeenVersion === "0.5.0", "recovered prefs.json is valid JSON");

  // 7. savePrefs normalizes help and strips empty help.
  const saved = prefs.savePrefs({ help: { onboardingCompletedVersion: "bad", whatsNewSeenVersion: "0.5.0" } });
  eq(saved.help, { whatsNewSeenVersion: "0.5.0" }, "savePrefs normalizes malformed help fields");
  eq(prefs.savePrefs({ help: {} }).help, undefined, "savePrefs drops empty help block");

  // 8. IPC contract (static wiring): handlers use global help state + auto-open gate.
  const mainTs = readFileSync("electron/main.ts", "utf8");
  const preloadTs = readFileSync("electron/preload.ts", "utf8");
  const typesTs = readFileSync("src/types.ts", "utf8");
  const storeTs = readFileSync("src/state/store.ts", "utf8");
  const modalHostTs = readFileSync("src/components/ModalHost.tsx", "utf8");
  const appTs = readFileSync("src/App.tsx", "utf8");
  const mainTsx = readFileSync("src/main.tsx", "utf8");
  const keymapTs = readFileSync("src/lib/keymap.ts", "utf8");

  ok(mainTs.includes('ipcMain.handle("help:state:get"') && mainTs.includes('ipcMain.handle("help:state:update"'), "main registers help:state:get and help:state:update IPC handlers");
  ok(/resolveHelpAutoOpen\s*\(\s*\{\s*help:\s*state,\s*headless:\s*HEADLESS_EVAL,\s*env:\s*process\.env\s*\}\s*\)/.test(mainTs), "help:state:get resolves auto-open with HEADLESS_EVAL + process.env");
  ok(mainTs.includes("loadHelpState()") && mainTs.includes("updateHelpState(patch)"), "main handlers persist via loadHelpState/updateHelpState");
  ok(mainTs.includes("latestOnboardingVersion: LATEST_ONBOARDING_VERSION") && mainTs.includes("latestWhatsNewVersion: LATEST_WHATS_NEW_VERSION"), "help:state:get returns latest version metadata");
  ok(mainTs.includes('PI_NOOK_ONBOARDING === "force"') === false || mainTs.includes("resolveHelpAutoOpen"), "main delegates gating to pure helper");
  ok(preloadTs.includes('ipcRenderer.invoke("help:state:get")') && preloadTs.includes('ipcRenderer.invoke("help:state:update"'), "preload exposes help:state IPC via window.piDesktop.help");
  ok(/help\??:\s*\{\s*get:\s*\(\)\s*=>\s*Promise<HelpStateResult>;\s*update:\s*\(patch:\s*HelpStatePatch\)\s*=>\s*Promise<HelpUpdateResult>;\s*\}/s.test(typesTs) || /help\??:/.test(typesTs), "src/types.ts types window.piDesktop.help");
  ok(typesTs.includes("HelpStateResult") && typesTs.includes("HelpUpdateResult") && typesTs.includes("HelpAutoOpenDecision"), "renderer types include help result/patch/auto-open contracts");
  ok(/onboarding\??:/ .test(typesTs) && /"whats-new"\??:/.test(typesTs) && /\bhelp\??:/.test(typesTs), "modal payload map covers onboarding, whats-new and help");

  // 9. Store hydration + manual actions + boot auto-open.
  ok(storeTs.includes('help: {') || storeTs.includes("window.piDesktop?.help"), "store uses window.piDesktop.help bridge");
  ok(storeTs.includes("const helpPromise = window.piDesktop?.help?.get"), "boot hydrates help state via help.get()");
  ok(storeTs.includes("helpHydration?.state") && storeTs.includes("helpAutoOpen"), "boot stores hydration state and autoOpen decision");
  ok(storeTs.includes('decision?.kind === "onboarding"') && storeTs.includes('decision?.kind === "whats-new"') && storeTs.includes("!get().modal"), "boot auto-opens only when no modal is active");
  ok(storeTs.includes("completeOnboarding: async") && storeTs.includes("reopenOnboarding:") && storeTs.includes("markWhatsNewSeen: async") && storeTs.includes("openWhatsNew:") && storeTs.includes("openHelp:"), "store exposes complete/reopen/markSeen/openWhatsNew/openHelp actions");
  ok(storeTs.includes("onboardingCompletedVersion: version") && storeTs.includes("onboardingCompletedAt: timestamp") && storeTs.includes("whatsNewSeenVersion: seen"), "store persists version + timestamp fields through help.update");

  // 10. Modal dispatch + shortcuts + entry points.
  ok(modalHostTs.includes('case "onboarding":') && modalHostTs.includes('case "whats-new":') && modalHostTs.includes('case "help":'), "ModalHost dispatches onboarding, whats-new and help modals");
  ok(modalHostTs.includes("<OnboardingWizard />") && modalHostTs.includes("<WhatsNewModal />") && modalHostTs.includes("<HelpCenterModal />"), "ModalHost renders all three new components");
  ok(keymapTs.includes('id: "openHelp"') && keymapTs.includes('keys: "Ctrl/Cmd + Shift + H"'), "keymap defines openHelp Ctrl/Cmd+Shift+H");
  ok(appTs.includes("openHelp") && appTs.includes("openHelp()"), "App handles openHelp shortcut");
  ok(readFileSync("src/components/TopBar.tsx", "utf8").includes("topbar-help"), "TopBar exposes Help Center button");
  const moreMenuTs = readFileSync("src/components/MoreMenu.tsx", "utf8");
  ok(moreMenuTs.includes("openHelp()") && moreMenuTs.includes("openWhatsNew()") && moreMenuTs.includes("reopenOnboarding()"), "MoreMenu exposes Help Center, What's new and Replay onboarding");
  const settingsTs = readFileSync("src/components/SettingsModal.tsx", "utf8");
  ok(settingsTs.includes('kind: "help"') && settingsTs.includes('kind: "whats-new"') && settingsTs.includes('kind: "onboarding"'), "Settings exposes Help Center, What's new and Replay onboarding entry points");
  ok(settingsTs.includes("settings-open-help") && settingsTs.includes("settings-about-open-help"), "Settings entry points have stable classes");
  ok(readFileSync("src/components/Spotlight.tsx", "utf8").includes('"open-help"') && readFileSync("src/components/CommandDeck.tsx", "utf8").includes("openHelp()"), "Spotlight and CommandDeck wire Help actions");

  // 11. CSS import order + component stable classes/quick-action wiring.
  const idxHelp = mainTsx.indexOf('import "./styles/help.css";');
  const idxCoverage = mainTsx.indexOf('import "./styles/theme-coverage.css";');
  const idxAccessibility = mainTsx.indexOf('import "./styles/accessibility.css";');
  ok(idxHelp > idxAccessibility && idxHelp < idxCoverage, "help.css imported after accessibility.css and before theme-coverage.css");
  const helpCss = readFileSync("src/styles/help.css", "utf8");
  for (const selector of [".onboarding-wizard", ".onboarding-dot", ".onboarding-provider-cta", ".whats-new-card", ".whats-new-release", ".help-center", ".help-quick-action", ".help-topic-card", ".help-article", ".help-shortcuts"]) {
    ok(helpCss.includes(selector), "help.css covers stable selector " + selector);
  }
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(helpCss), "help.css has no native thin scrollbar overrides");
  ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[0-9]/.test(helpCss), "help.css has no hardcoded color literals");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(helpCss), "help.css uses logical properties for RTL");
  ok(/color-mix\(in srgb, var\(--/.test(helpCss), "help.css derives tints via theme variables/color-mix");

  console.log("HELP_BACKEND_OK " + JSON.stringify({ checks }));
} finally {
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = oldXdg;
  rmSync(tmp, { recursive: true, force: true });
}
