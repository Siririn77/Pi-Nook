/**
 * onboarding-help-ui — Help Center, Onboarding wizard and versioned What's New
 * (v0.5.0 step 24, updated for v1.0.0 «Glee»).
 *
 * Covers: headless default launch never auto-opens; force onboarding auto-open
 * + six-step keyboard flow + Provider Hub CTA + persistence; force What's New
 * auto-open + v1.0.0/v0.5.0/v0.4.0 highlights + Try Spotlight + seen persistence;
 * Help Center search/categories/article/Esc-back/focus restore/shortcuts tab
 * filtering/quick actions (replay, What's new, Doctor, Settings deep-link);
 * entry points via TopBar, More menu, Settings, Spotlight and Ctrl/Cmd+Shift+H;
 * 1024x600 zero overflow, Arabic RTL + localized help chrome, zero console
 * errors. Artifacts: onboarding-welcome-1440.png, onboarding-modes-1440.png,
 * onboarding-workflow-1440.png, whats-new-1440.png, help-center-1440.png,
 * help-center-1024.png.
 */
import { chmodSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import {
  artifactPath,
  createReporter,
  findFreePort,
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
const { ok, finish } = createReporter("onboarding-help-ui");
const temp = makeTempEnv("pi-nook-onboarding-help-ui-");
const logs = [];
const apps = [];
let mock;
let app = null;

const prefsFile = path.join(temp.xdg, "pi-nook", "prefs.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const helpPrefs = () => readJson(prefsFile).help || {};

async function waitDisk(check, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // prefs file still being written
    }
    await sleep(60);
  }
  return false;
}

async function evaluate(expression, timeout = 20000) {
  return app.evaluate(expression, timeout);
}

async function metrics(width, height) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(160);
}

async function click(selector) {
  const clicked = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!clicked) throw new Error("Click target not found: " + selector);
  await sleep(100);
}

async function setValue(selector, value) {
  const done = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Input not found: " + selector);
  await sleep(130);
}

async function key(keyName, code = keyName, keyCode = 0, text = undefined) {
  await app.key(keyName, code, keyCode, text);
  await sleep(110);
}

async function waitNoModal() {
  await waitFor(() => evaluate(`!document.querySelector('.modal-card') && !document.querySelector('.spotlight-overlay')`), 5000);
  await sleep(80);
}

async function closeModal() {
  await click(".modal-card .modal-close");
  await waitNoModal();
}

async function openHelp() {
  await click(".topbar-help");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-center'))`), 5000);
  await sleep(220);
}

async function openSettings() {
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await sleep(200);
}

async function clickCategory(category) {
  await evaluate(`document.querySelector('.settings-tab[data-category="${category}"]')?.click()`);
  await waitFor(
    () =>
      evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="${category}"]');
        const pane = document.querySelector('#settings-panel-${category}');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && pane.getClientRects().length > 0;
      })()`),
    5000,
  );
  await sleep(130);
}

async function pickLanguage(value) {
  await evaluate(`document.querySelector('[data-language-select="true"]')?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  await evaluate(`document.querySelector('.harness-select-menu [role="option"][data-value=${JSON.stringify(value)}]')?.click()`);
  await waitFor(
    () =>
      evaluate(`!document.querySelector('.harness-select-menu') && document.querySelector('[data-language-select="true"]')?.getAttribute('data-value') === ${JSON.stringify(value)}`),
    4000,
  );
  await sleep(180);
}

async function shot(name) {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
}

async function launch(extraEnv = {}, label = "launch") {
  const env = { ...temp.env, ...extraEnv };
  const port = await findFreePort();
  // This eval intentionally reuses one temp profile across relaunches; clear
  // only stale Chromium singleton files from that temp profile before starting.
  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
    try {
      rmSync(path.join(temp.profile, name), { force: true });
    } catch {}
  }
  console.log(`[onboarding] launching ${label}`);
  const instance = await launchElectron({
    env,
    cdpPort: port,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  apps.push(instance);
  app = instance;
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await app.send("Page.bringToFront");
    await waitReady(app, 45000);
  } catch (error) {
    throw new Error(`launch ${label} not ready: ${error instanceof Error ? error.message : String(error)}`);
  }
  await sleep(260);
  return instance;
}

async function stopCurrent() {
  const current = app;
  app = null;
  if (!current) return;
  try {
    await current.stop();
  } catch {
    // ignore stop failure
  }
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_ONBOARDING_HELP_OK", { delayMs: 10 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-11T00-00-00-000Z",
    turns: [{ text: "Onboarding fixture prompt", replyText: "Onboarding fixture reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  // 1. Fresh temp config + default headless launch: auto-open is suppressed.
  await launch({}, "fresh-headless");
  await sleep(600);
  const headless = await evaluate(`(async () => {
    const info = await window.piDesktop.help.get();
    return {
      onboarding: Boolean(document.querySelector('.onboarding-wizard')),
      whatsNew: Boolean(document.querySelector('.whats-new-modal')),
      modal: Boolean(document.querySelector('.modal-card')),
      state: info.state,
      autoOpen: info.autoOpen,
      latestOnboardingVersion: info.latestOnboardingVersion,
      latestWhatsNewVersion: info.latestWhatsNewVersion,
    };
  })()`);
  ok(!headless.onboarding && !headless.whatsNew && !headless.modal, "fresh headless launch does not auto-open onboarding or What's New: " + JSON.stringify(headless));
  ok(headless.state && Object.keys(headless.state).length === 0, "fresh profile has empty help state");
  ok(headless.autoOpen && headless.autoOpen.kind === null && headless.autoOpen.reason === "headless-eval", "help:state:get reports headless-eval gate: " + JSON.stringify(headless.autoOpen));
  ok(headless.latestOnboardingVersion === "1.0.0" && headless.latestWhatsNewVersion === "1.0.0", "help IPC returns latest versions");
  await stopCurrent();

  // 2. Force onboarding overrides the headless gate; full six-step flow.
  await launch({ PI_NOOK_ONBOARDING: "force" }, "force-onboarding");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.onboarding-wizard'))`), 8000);
  await sleep(180);
  const forced = await evaluate(`(async () => {
    const info = await window.piDesktop.help.get();
    const wizard = document.querySelector('.onboarding-wizard');
    return {
      autoOpen: info.autoOpen,
      title: document.querySelector('.onboarding-modal .modal-title')?.textContent?.trim(),
      step: wizard?.dataset.step,
      stepIndex: wizard?.dataset.stepIndex,
      replay: wizard?.dataset.replay,
      dots: document.querySelectorAll('.onboarding-dot').length,
      progress: document.querySelector('.onboarding-counter')?.textContent?.trim(),
      heading: document.querySelector('.onboarding-step-title')?.textContent?.trim(),
      body: document.querySelector('.onboarding-step-body')?.textContent?.trim(),
      points: [...document.querySelectorAll('.onboarding-point')].map((el) => el.textContent.trim()),
      inside: document.querySelector('.onboarding-modal')?.contains(document.activeElement),
    };
  })()`);
  ok(forced.autoOpen && forced.autoOpen.kind === "onboarding" && forced.autoOpen.reason === "env-force-onboarding", "force env overrides headless gate: " + JSON.stringify(forced.autoOpen));
  ok(forced.title === "Welcome to Pi Nook" && forced.step === "welcome" && forced.stepIndex === "0" && forced.replay === "false", "onboarding opens on welcome step (non-replay): " + JSON.stringify({ title: forced.title, step: forced.step, replay: forced.replay }));
  ok(forced.dots === 6 && forced.progress === "Step 1 of 6", "onboarding shows six dots and progress counter");
  ok(/Nook, your quiet coding companion/i.test(forced.heading || "") && /stays on your machine/i.test(forced.body || ""), "welcome step introduces Nook as local-first");
  ok(forced.points.length === 2 && forced.points.some((p) => /Ask, plan and build/i.test(p)) && forced.points.some((p) => /no telemetry/i.test(p) || /Local-first/i.test(p)), "welcome points cover workflow + local-first privacy");
  ok(forced.inside, "onboarding focus starts inside the dialog");
  await shot("onboarding-welcome-1440.png");

  await key("ArrowRight", "ArrowRight", 39);
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.step === 'modes'`), 3000);
  const modes = await evaluate(`(() => ({
    heading: document.querySelector('.onboarding-step-title')?.textContent?.trim(),
    body: document.querySelector('.onboarding-step-body')?.textContent?.trim(),
    points: [...document.querySelectorAll('.onboarding-point')].map((el) => el.textContent.trim()),
    progress: document.querySelector('.onboarding-counter')?.textContent?.trim(),
    currentDot: document.querySelector('.onboarding-dot.is-current')?.dataset.stepId,
    doneDots: document.querySelectorAll('.onboarding-dot.is-done').length,
  }))()`);
  ok(modes.heading === "Ask, Plan and Build" && modes.progress === "Step 2 of 6" && modes.currentDot === "modes" && modes.doneDots === 1, "ArrowRight advances to modes step with progress/dots");
  ok(/strictly read-only/i.test(modes.body || "") && /permissions/i.test(modes.body || ""), "modes step explains read-only Ask/Plan and permission-governed Build safety");
  ok(modes.points.length === 3 && modes.points.some((p) => /^Ask/.test(p)) && modes.points.some((p) => /^Plan/.test(p)) && modes.points.some((p) => /^Build/.test(p)), "modes step lists Ask, Plan and Build");
  await shot("onboarding-modes-1440.png");

  await key("ArrowRight", "ArrowRight", 39);
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.step === 'providers'`), 3000);
  const providers = await evaluate(`(() => ({
    heading: document.querySelector('.onboarding-step-title')?.textContent?.trim(),
    connect: document.querySelector('.onboarding-provider-connect')?.textContent?.replace(/\\s+/g, ' ').trim(),
    hint: document.querySelector('.onboarding-provider-hint')?.textContent?.trim(),
    points: [...document.querySelectorAll('.onboarding-point')].map((el) => el.textContent.trim()),
  }))()`);
  ok(providers.heading === "Connect your model provider" && providers.connect === "Connect a provider", "providers step exposes Provider Hub CTA");
  ok(/Settings → Models & Providers/i.test(providers.hint || ""), "providers hint explains skip + later Settings destination");
  ok(providers.points.some((p) => /Provider Hub/i.test(p)) && providers.points.some((p) => /never leave your machine/i.test(p)), "providers step details skip and credential safety");

  await key("ArrowRight", "ArrowRight", 39);
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.step === 'privacy'`), 3000);
  const privacy = await evaluate(`(() => ({
    heading: document.querySelector('.onboarding-step-title')?.textContent?.trim(),
    points: [...document.querySelectorAll('.onboarding-point')].map((el) => el.textContent.trim()),
  }))()`);
  ok(privacy.heading === "Local-first and private", "privacy step heading");
  ok(privacy.points.some((p) => /vault/i.test(p) && /write-only/i.test(p)) && privacy.points.some((p) => /Remote Access/i.test(p) && /opt-in/i.test(p)) && privacy.points.some((p) => /Encrypted backups/i.test(p)), "privacy step covers vault, opt-in remote access and backups");

  await key("ArrowRight", "ArrowRight", 39);
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.step === 'workflow'`), 3000);
  const workflow = await evaluate(`(() => ({
    heading: document.querySelector('.onboarding-step-title')?.textContent?.trim(),
    points: [...document.querySelectorAll('.onboarding-point')].map((el) => el.textContent.trim()),
  }))()`);
  const workflowText = workflow.points.join("\n");
  ok(workflow.heading === "A few shortcuts that matter" && workflow.points.length === 4, "workflow step heading + four tips");
  for (const needle of ["Ctrl/Cmd+K", "Ctrl/Cmd+Shift+Space", "Focus Coach", "Ctrl/Cmd+Shift+M", "Visual Context Capture", "Remote Access", "IDE Mode", "Ctrl/Cmd+Shift+H"]) {
    ok(workflowText.includes(needle), "workflow tips mention " + needle);
  }
  await shot("onboarding-workflow-1440.png");

  // ArrowLeft / Home / End keyboard navigation + finish on Done.
  await key("ArrowLeft", "ArrowLeft", 37);
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.step === 'privacy'`), 3000);
  await key("Home", "Home", 36);
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.step === 'welcome'`), 3000);
  await key("End", "End", 35);
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.step === 'done'`), 3000);
  const doneStep = await evaluate(`(() => ({
    heading: document.querySelector('.onboarding-step-title')?.textContent?.trim(),
    replayNote: document.querySelector('.onboarding-replay-note')?.textContent?.trim(),
    finish: document.querySelector('.onboarding-finish')?.textContent?.trim(),
    next: Boolean(document.querySelector('.onboarding-next')),
  }))()`);
  ok(doneStep.heading === "You are ready to build" && doneStep.finish === "Finish" && !doneStep.next, "Done step swaps Next for Finish");
  ok(/Help/i.test(doneStep.replayNote || "") && /Replay onboarding/i.test(doneStep.replayNote || ""), "Done step notes replay from Help");

  // Tab focus trap stays inside onboarding.
  const trap = await evaluate(`(() => {
    const nodes = [...document.querySelectorAll('.onboarding-modal button:not([disabled]), .onboarding-modal [tabindex]:not([tabindex="-1"])')].filter((el) => el.getClientRects().length > 0);
    const last = nodes[nodes.length - 1];
    last.focus();
    return { count: nodes.length, lastInside: document.querySelector('.onboarding-modal')?.contains(document.activeElement) };
  })()`);
  ok(trap.count >= 3 && trap.lastInside, "onboarding dialog exposes focusable controls");
  for (let i = 0; i < 4; i += 1) {
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  }
  await sleep(100);
  ok(await evaluate(`document.querySelector('.onboarding-modal')?.contains(document.activeElement)`), "Tab focus stays trapped inside onboarding");

  await click(".onboarding-finish");
  await waitNoModal();
  ok(await waitDisk(() => helpPrefs().onboardingCompletedVersion === "1.0.0"), "finishing onboarding persists onboardingCompletedVersion 1.0.0 in prefs.json");
  const savedAfterOnboarding = readJson(prefsFile);
  ok(/^\d{4}-\d{2}-\d{2}T/.test(String(savedAfterOnboarding.help?.onboardingCompletedAt || "")), "finishing onboarding persists an ISO timestamp: " + savedAfterOnboarding.help?.onboardingCompletedAt);
  ok(savedAfterOnboarding.help?.whatsNewSeenVersion === undefined, "onboarding completion does not mark What's New seen yet");
  await stopCurrent();

  // 3. Force What's New auto-open overrides headless; latest + previous releases + Try Spotlight.
  await launch({ PI_NOOK_WHATS_NEW: "force" }, "force-whats-new");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.whats-new-modal'))`), 8000);
  await sleep(220);
  const wn0 = await evaluate(`(async () => {
    const info = await window.piDesktop.help.get();
    const rel = document.querySelector('.whats-new-release[data-version="1.0.0"]');
    const card = document.querySelector('.whats-new-modal').getBoundingClientRect();
    return {
      autoOpen: info.autoOpen,
      title: document.querySelector('.whats-new-modal .modal-title')?.textContent?.trim(),
      versions: [...document.querySelectorAll('.whats-new-release')].map((el) => el.dataset.version),
      highlights: [...(rel?.querySelectorAll('.whats-new-card') || [])].map((el) => el.dataset.highlightId),
      titles: [...(rel?.querySelectorAll('.whats-new-card-title') || [])].map((el) => el.textContent.trim()),
      latestPill: rel?.querySelector('.whats-new-latest-pill')?.textContent?.trim(),
      toggle: document.querySelector('.whats-new-toggle')?.textContent?.replace(/\\s+/g, ' ').trim(),
      olderVisible: Boolean(document.querySelector('.whats-new-release[data-version="0.4.0"]')),
      actions: [...document.querySelectorAll('.whats-new-actions button')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
      box: { w: card.width, h: card.height },
    };
  })()`);
  ok(wn0.autoOpen && wn0.autoOpen.kind === "whats-new" && wn0.autoOpen.reason === "env-force-whats-new", "force What's New overrides headless gate: " + JSON.stringify(wn0.autoOpen));
  ok(wn0.title === "What's New" && wn0.versions.length === 1 && wn0.versions[0] === "1.0.0", "What's New opens showing v1.0.0 latest only");
  ok(wn0.highlights.length === 5 && ["files", "audio", "mentions", "startup", "polish"].every((id) => wn0.highlights.includes(id)), "v1.0.0 shows all five highlight cards: " + wn0.highlights.join(","));
  ok(wn0.titles.some((t) => /Agent file cards/i.test(t)) && wn0.titles.some((t) => /Native inline audio player/i.test(t)) && wn0.titles.some((t) => /@-mention attached files/i.test(t)), "v1.0.0 highlight titles cover file cards, audio and mentions");
  ok(wn0.latestPill === "Latest" && !wn0.olderVisible && /Show previous releases/i.test(wn0.toggle || ""), "previous releases collapsed behind toggle");
  ok(wn0.actions.some((a) => a.includes("Try Spotlight")) && wn0.actions.some((a) => a.includes("Replay onboarding")) && wn0.actions.some((a) => a.includes("Open Help")) && wn0.actions.some((a) => a === "Close"), "What's New actions include Spotlight, replay, Help and Close");

  await click(".whats-new-toggle");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.whats-new-release[data-version="0.4.0"]'))`), 3000);
  const wn1 = await evaluate(`(() => {
    const rel050 = document.querySelector('.whats-new-release[data-version="0.5.0"]');
    const rel040 = document.querySelector('.whats-new-release[data-version="0.4.0"]');
    return {
      versions: [...document.querySelectorAll('.whats-new-release')].map((el) => el.dataset.version),
      highlights050: [...(rel050?.querySelectorAll('.whats-new-card') || [])].map((el) => el.dataset.highlightId),
      titles050: [...(rel050?.querySelectorAll('.whats-new-card-title') || [])].map((el) => el.textContent.trim()),
      highlights: [...(rel040?.querySelectorAll('.whats-new-card') || [])].map((el) => el.dataset.highlightId),
      titles: [...(rel040?.querySelectorAll('.whats-new-card-title') || [])].map((el) => el.textContent.trim()),
      toggle: document.querySelector('.whats-new-toggle')?.textContent?.replace(/\\s+/g, ' ').trim(),
      expanded: document.querySelector('.whats-new-toggle')?.getAttribute('aria-expanded'),
    };
  })()`);
  ok(wn1.versions.join(",") === "1.0.0,0.5.0,0.4.0", "previous releases show v0.5.0 and v0.4.0 in order: " + wn1.versions.join(","));
  ok(wn1.highlights050.length === 8 && ["spotlight", "routines", "focus", "visual", "router", "vault", "reading", "help"].every((id) => wn1.highlights050.includes(id)), "v0.5.0 shows all eight highlight cards: " + wn1.highlights050.join(","));
  ok(wn1.titles050.some((t) => /Spotlight, Quick Capture and Inbox/i.test(t)) && wn1.titles050.some((t) => /Focus Coach/i.test(t)) && wn1.titles050.some((t) => /Help Center and Onboarding/i.test(t)), "v0.5.0 highlight titles cover Spotlight, Focus and Help");
  ok(wn1.highlights.length === 8 && ["settings", "themes", "locales", "plugins", "context", "remote", "git", "ide"].every((id) => wn1.highlights.includes(id)), "v0.4.0 shows all eight highlight cards: " + wn1.highlights.join(","));
  ok(wn1.titles.some((t) => /Settings 3\.0/.test(t)) && wn1.titles.some((t) => /12 locales and RTL/.test(t)) && wn1.titles.some((t) => /IDE Mode and propose_edit/.test(t)), "v0.4.0 highlight titles cover Settings, locales and IDE");
  ok(wn1.expanded === "true" && /Hide previous releases/i.test(wn1.toggle || ""), "previous releases toggle expands and flips label");
  await shot("whats-new-1440.png");

  await click(".whats-new-try-spotlight");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.deck-input'))`), 4000);
  ok(await evaluate(`!document.querySelector('.whats-new-modal')`), "Try Spotlight closes What's New and opens Spotlight");
  ok(await waitDisk(() => helpPrefs().whatsNewSeenVersion === "1.0.0"), "closing/acting on What's New persists whatsNewSeenVersion 1.0.0");
  ok(helpPrefs().onboardingCompletedVersion === "1.0.0", "What's New persistence preserves onboarding completion");
  await key("Escape", "Escape", 27);
  await waitNoModal();
  await stopCurrent();

  // 4. Default headless launch with completed/seen state: no auto-open.
  await launch({}, "settled-headless");
  await sleep(650);
  const settled = await evaluate(`(async () => {
    const info = await window.piDesktop.help.get();
    return {
      onboarding: Boolean(document.querySelector('.onboarding-wizard')),
      whatsNew: Boolean(document.querySelector('.whats-new-modal')),
      modal: Boolean(document.querySelector('.modal-card')),
      state: info.state,
      autoOpen: info.autoOpen,
    };
  })()`);
  ok(!settled.onboarding && !settled.whatsNew && !settled.modal, "default headless launch stays modal-free with completed/seen state");
  ok(settled.autoOpen && settled.autoOpen.kind === null && settled.autoOpen.reason === "headless-eval", "headless gate still reported when up-to-date");
  ok(settled.state.onboardingCompletedVersion === "1.0.0" && settled.state.whatsNewSeenVersion === "1.0.0", "persisted help state rehydrates after relaunch");

  // 5. Help Center: toolbar, quick actions, categories, topic list + screenshot.
  await openHelp();
  await waitFor(() => evaluate(`document.activeElement === document.querySelector('.help-search-input')`), 3000);
  const help0 = await evaluate(`(() => {
    const center = document.querySelector('.help-center');
    const card = document.querySelector('.help-modal').getBoundingClientRect();
    const icon = document.querySelector('.help-search-icon').getBoundingClientRect();
    const input = document.querySelector('.help-search-input').getBoundingClientRect();
    return {
      title: document.querySelector('.help-modal .modal-title')?.textContent?.trim(),
      subtitle: document.querySelector('.help-modal .modal-subtitle')?.textContent?.trim(),
      focused: document.activeElement === document.querySelector('.help-search-input'),
      placeholder: document.querySelector('.help-search-input')?.getAttribute('placeholder'),
      tabs: [...document.querySelectorAll('.help-tab')].map((el) => el.textContent.trim()),
      quickIds: [...document.querySelectorAll('.help-quick-action')].map((el) => el.dataset.quickId),
      quickLabels: [...document.querySelectorAll('.help-quick-label')].map((el) => el.textContent.trim()),
      categories: [...document.querySelectorAll('.help-category')].map((el) => ({ id: el.dataset.category, label: el.textContent.trim(), active: el.classList.contains('is-active') })),
      topics: [...document.querySelectorAll('.help-topic-card')].map((el) => el.dataset.topicId),
      count: document.querySelector('.help-results-count')?.textContent?.trim(),
      card: { w: card.width, h: card.height, left: card.left, top: card.top },
      ltrSearchIcon: icon.left > input.left && icon.left < input.left + 30,
      rtlSearchIcon: icon.left > input.left + 100,
      centerOverflow: center.scrollWidth - center.clientWidth,
    };
  })()`);
  ok(help0.title === "Help Center" && help0.subtitle === "Guides, shortcuts and quick actions", "Help Center modal title/subtitle");
  ok(help0.focused && help0.placeholder === "Search help topics…", "Help Center focuses the search input on open");
  ok(help0.tabs.join("|") === "Topics|Keyboard shortcuts", "Help Center tabs present");
  ok(help0.quickIds.length === 12 && ["replay-onboarding", "whats-new", "doctor", "settings-general", "settings-providers", "settings-permissions", "settings-appearance", "settings-remote", "settings-secrets", "settings-access-vault", "settings-accessibility", "shortcuts"].every((id) => help0.quickIds.includes(id)), "all quick actions rendered: " + help0.quickIds.join(","));
  ok(help0.quickLabels.includes("Replay onboarding") && help0.quickLabels.includes("What's new") && help0.quickLabels.includes("Open Doctor") && help0.quickLabels.includes("Providers & Models"), "quick action labels readable");
  ok(help0.categories.length === 7 && help0.categories[0].id === "all" && help0.categories[0].active && help0.categories.some((c) => c.id === "security" && c.label === "Security"), "category filters render with All active");
  ok(help0.topics.length === 22 && help0.count === "22 topics", "22 topics listed with result count: " + help0.count);
  ok(help0.card.w <= 1440 && help0.card.h <= 920 && help0.centerOverflow <= 1 && help0.ltrSearchIcon, "Help Center fits 1440x920 with logical search icon");
  await shot("help-center-1440.png");

  // Search, clear, no-results + clear.
  await setValue(".help-search-input", "spotlight");
  await waitFor(() => evaluate(`document.querySelector('.help-topic-card')?.dataset.topicId === 'capture'`), 4000);
  const searchInfo = await evaluate(`(() => ({
    first: document.querySelector('.help-topic-card')?.dataset.topicId,
    topics: [...document.querySelectorAll('.help-topic-card')].map((el) => el.dataset.topicId),
    count: document.querySelector('.help-results-count')?.textContent?.trim(),
    clearShown: Boolean(document.querySelector('.help-search-clear')),
  }))()`);
  ok(searchInfo.first === "capture" && searchInfo.clearShown, "search ranks Spotlight topic first and shows clear button: " + JSON.stringify(searchInfo));
  await setValue(".help-search-input", "zzzz-no-such-help-topic");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-empty'))`), 3000);
  const emptyInfo = await evaluate(`(() => ({
    title: document.querySelector('.help-empty-title')?.textContent?.trim(),
    hint: document.querySelector('.help-empty-hint')?.textContent?.trim(),
    clear: document.querySelector('.help-empty-clear')?.textContent?.trim(),
    count: document.querySelector('.help-results-count')?.textContent?.trim(),
  }))()`);
  ok(emptyInfo.title === "No help topics match your search" && /different keyword/i.test(emptyInfo.hint || "") && emptyInfo.clear === "Clear search" && emptyInfo.count === "0 topics", "no-results state shown with hint and clear action");
  await click(".help-empty-clear");
  await waitFor(() => evaluate(`document.querySelectorAll('.help-topic-card').length === 22 && document.querySelector('.help-search-input')?.value === ''`), 3000);
  ok(await evaluate(`document.activeElement === document.querySelector('.help-search-input')`), "clearing search restores focus to search input");

  // Category filter.
  await click('.help-category[data-category="security"]');
  await waitFor(() => evaluate(`document.querySelectorAll('.help-topic-card').length > 0 && [...document.querySelectorAll('.help-topic-card')].every((el) => el.dataset.category === 'security')`), 3000);
  const securityInfo = await evaluate(`(() => ({
    count: document.querySelector('.help-results-count')?.textContent?.trim(),
    topics: [...document.querySelectorAll('.help-topic-card')].map((el) => el.dataset.topicId),
    pressed: document.querySelector('.help-category[data-category="security"]')?.getAttribute('aria-pressed'),
  }))()`);
  ok(securityInfo.topics.includes("permissions") && securityInfo.topics.includes("remote") && securityInfo.topics.includes("vault") && securityInfo.topics.includes("ssh-ftp-vault") && securityInfo.pressed === "true", "security category filters topics: " + securityInfo.topics.join(","));
  await click('.help-category[data-category="all"]');
  await waitFor(() => evaluate(`document.querySelectorAll('.help-topic-card').length === 22`), 3000);

  // Article detail: steps, tips, related; Esc returns to list + focus restore.
  await click('.help-topic-card[data-topic-id="getting-started"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-article[data-topic-id="getting-started"]'))`), 3000);
  await sleep(120);
  const article = await evaluate(`(() => ({
    title: document.querySelector('.help-article-title')?.textContent?.trim(),
    summary: document.querySelector('.help-article-summary')?.textContent?.trim(),
    paragraphs: document.querySelectorAll('.help-article-paragraph').length,
    steps: [...document.querySelectorAll('.help-steps-list li')].map((el) => el.textContent.trim()),
    tips: [...document.querySelectorAll('.help-tips-list li')].map((el) => el.textContent.trim()),
    related: [...document.querySelectorAll('.help-related-link')].map((el) => el.textContent.trim()),
    back: document.querySelector('.help-back')?.textContent?.trim(),
    category: document.querySelector('.help-article .help-topic-category')?.textContent?.trim(),
    dataTab: document.querySelector('.help-center')?.dataset.tab,
    backFocused: document.activeElement === document.querySelector('.help-back'),
  }))()`);
  ok(article.title === "Getting started" && article.category === "Basics" && article.paragraphs >= 2, "article detail renders title, category and body");
  ok(article.steps.length >= 3 && article.tips.length >= 2 && article.related.includes("Replay onboarding"), "article shows steps, tips and related links");
  ok(article.back === "Back to topics" && article.dataTab === "article" && article.backFocused, "article view focuses Back control");
  await key("Escape", "Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('.help-article') && Boolean(document.querySelector('.help-center'))`), 3000);
  await sleep(150);
  const restored = await evaluate(`(() => ({
    modalOpen: Boolean(document.querySelector('.help-center')),
    activeTopic: document.activeElement?.dataset?.topicId || '',
    topics: document.querySelectorAll('.help-topic-card').length,
  }))()`);
  ok(restored.modalOpen && restored.topics === 22, "Esc from article returns to topic list without closing Help Center");
  ok(restored.activeTopic === "getting-started", "Esc from article restores focus to the source topic card: " + restored.activeTopic);

  // Back button returns + related link navigation.
  await click('.help-topic-card[data-topic-id="modes"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-article[data-topic-id="modes"]'))`), 3000);
  await click('.help-related-link[data-topic-id="permissions"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-article[data-topic-id="permissions"]'))`), 3000);
  ok(await evaluate(`document.querySelector('.help-article-title')?.textContent?.trim() === 'Permissions and sandbox'`), "related topic link opens permissions article");
  await click(".help-back");
  await waitFor(() => evaluate(`!document.querySelector('.help-article')`), 3000);
  await sleep(140);
  ok(await evaluate(`document.activeElement?.dataset?.topicId === 'permissions'`), "Back to topics restores focus to the opened topic card");

  // 6. Keyboard shortcuts tab + filtering.
  await click('.help-tabs .help-tab[data-tab="shortcuts"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-shortcut-row[data-shortcut-id="openHelp"]'))`), 3000);
  const shortcutsInfo = await evaluate(`(() => ({
    groups: document.querySelectorAll('.help-shortcut-group').length,
    rows: document.querySelectorAll('.help-shortcut-row').length,
    openHelp: { keys: document.querySelector('.help-shortcut-row[data-shortcut-id="openHelp"] .help-shortcut-keys')?.textContent?.trim(), label: document.querySelector('.help-shortcut-row[data-shortcut-id="openHelp"] .help-shortcut-label')?.textContent?.trim() },
    quickCapture: document.querySelector('.help-shortcut-row[data-shortcut-id="quickCapture"] .help-shortcut-keys')?.textContent?.trim(),
    reader: document.querySelector('.help-shortcut-row[data-shortcut-id="openReader"] .help-shortcut-keys')?.textContent?.trim(),
    hint: document.querySelector('.help-shortcuts-hint')?.textContent?.trim(),
  }))()`);
  ok(shortcutsInfo.groups >= 5 && shortcutsInfo.rows >= 20, "shortcut reference groups and rows rendered");
  ok(shortcutsInfo.openHelp.keys === "Ctrl/Cmd + Shift + H" && shortcutsInfo.openHelp.label === "Open Help Center", "Help shortcut row visible in reference");
  ok(shortcutsInfo.quickCapture === "Ctrl/Cmd + Shift + Space" && shortcutsInfo.reader === "Ctrl/Cmd + Shift + M" && /dialog/i.test(shortcutsInfo.hint || ""), "Quick Capture, Reader and focus-trap hint shown");
  await setValue(".help-search-input", "open help");
  await waitFor(() => evaluate(`document.querySelectorAll('.help-shortcut-row').length < 6 && Boolean(document.querySelector('.help-shortcut-row[data-shortcut-id="openHelp"]'))`), 3000);
  ok(await evaluate(`document.querySelector('.help-shortcut-row .help-shortcut-label')?.textContent?.trim() === 'Open Help Center'`), "shortcut search filters to Open Help Center");
  await setValue(".help-search-input", "zzzz-no-such-shortcut");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-shortcuts-body .help-empty'))`), 3000);
  ok(/No shortcuts match your search/i.test(await evaluate(`document.querySelector('.help-shortcuts-body .help-empty-title')?.textContent || ''`)), "shortcut no-results state");
  await click(".help-empty-clear");
  await waitFor(() => evaluate(`document.querySelectorAll('.help-shortcut-row').length >= 20 && document.querySelector('.help-search-input')?.value === ''`), 3000);
  await click('.help-tabs .help-tab[data-tab="topics"]');
  await waitFor(() => evaluate(`document.querySelectorAll('.help-topic-card').length === 22`), 3000);

  // 7. Quick actions: replay onboarding, What's new, Doctor, Settings deep link.
  await click('.help-quick-action[data-quick-id="replay-onboarding"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.onboarding-wizard'))`), 4000);
  const replay = await evaluate(`(() => ({
    replay: document.querySelector('.onboarding-wizard')?.dataset.replay,
    step: document.querySelector('.onboarding-wizard')?.dataset.step,
    title: document.querySelector('.onboarding-modal .modal-title')?.textContent?.trim(),
  }))()`);
  ok(replay.replay === "true" && replay.step === "welcome" && replay.title === "Welcome to Pi Nook", "Help quick action replays onboarding with data-replay=true");
  await click(".onboarding-skip");
  await waitNoModal();

  await openHelp();
  await click('.help-quick-action[data-quick-id="whats-new"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.whats-new-modal'))`), 4000);
  ok(await evaluate(`Boolean(document.querySelector('.whats-new-release[data-version="1.0.0"]'))`), "Help quick action opens What's New");
  await click(".whats-new-close-btn");
  await waitNoModal();

  await openHelp();
  await click('.help-quick-action[data-quick-id="doctor"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.doctor-row'))`), 8000);
  ok(await evaluate(`document.querySelector('.modal-title')?.textContent?.trim() === 'Doctor'`), "Help quick action opens Doctor");
  await closeModal();

  await openHelp();
  await click('.help-quick-action[data-quick-id="settings-providers"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await waitFor(() => evaluate(`document.querySelector('.settings-tab[data-category="models"]')?.getAttribute('aria-selected') === 'true'`), 4000);
  const deepLink = await evaluate(`(() => ({
    category: document.querySelector('.settings-tab[aria-selected="true"]')?.dataset?.category,
    paneVisible: !document.querySelector('#settings-panel-models')?.hidden,
    section: Boolean(document.querySelector('#settings-panel-models [data-settings-section="providers"]')),
  }))()`);
  ok(deepLink.category === "models" && deepLink.paneVisible && deepLink.section, "Help quick action deep-links Settings → Models → Providers: " + JSON.stringify(deepLink));
  await closeModal();

  // 8. Entry points: TopBar, More menu, Settings General/About, Spotlight, shortcut.
  await openHelp();
  ok(true, "TopBar Help button opens Help Center");
  await closeModal();

  await click(".topbar-more-btn");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.dropdown-menu'))`), 3000);
  const moreText = await evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim())`);
  ok(moreText.some((t) => t.startsWith("Help Center")) && moreText.some((t) => t.startsWith("What's New")) && moreText.some((t) => t.startsWith("Replay onboarding")), "More menu exposes Help Center, What's New and Replay onboarding: " + moreText.filter((t) => /Help|What|Replay/.test(t)).join(" | "));
  await evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].find((el) => el.textContent.includes("Help Center"))?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-center'))`), 4000);
  await sleep(180);
  await closeModal();

  await click(".topbar-more-btn");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.dropdown-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].find((el) => el.textContent.includes("What's New"))?.click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.whats-new-modal'))`), 4000);
  await click(".whats-new-close-btn");
  await waitNoModal();

  await click(".topbar-more-btn");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.dropdown-menu'))`), 3000);
  await evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].find((el) => el.textContent.includes("Replay onboarding"))?.click()`);
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.replay === 'true'`), 4000);
  await click(".onboarding-skip");
  await waitNoModal();

  // Settings General → Help Center; About → What's New / Replay onboarding.
  await openSettings();
  await clickCategory("general");
  await click(".settings-open-help");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-center'))`), 5000);
  await sleep(180);
  ok(await evaluate(`Boolean(document.querySelector('.help-modal .modal-close'))`), "Settings General opens Help Center");
  await closeModal();

  await openSettings();
  await clickCategory("about");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.settings-about-open-whats-new'))`), 4000);
  await click(".settings-about-open-whats-new");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.whats-new-modal'))`), 4000);
  await click(".whats-new-close-btn");
  await waitNoModal();

  await openSettings();
  await clickCategory("about");
  await click(".settings-about-replay-onboarding");
  await waitFor(() => evaluate(`document.querySelector('.onboarding-wizard')?.dataset.replay === 'true'`), 4000);
  await click(".onboarding-skip");
  await waitNoModal();

  // Spotlight actions.
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.deck-input'))`), 4000);
  await setValue(".deck-input", "help center");
  await waitFor(() => evaluate(`[...document.querySelectorAll('.deck-item')].some((el) => /Help Center/.test(el.textContent || ''))`), 4000);
  const spotHelp = await evaluate(`(() => {
    const row = [...document.querySelectorAll('.deck-item')].find((el) => /Help Center/.test(el.textContent || ''));
    return { title: row?.querySelector('.deck-item-label')?.textContent?.trim(), isActive: row?.classList.contains('is-active') };
  })()`);
  ok(spotHelp.title === "Help Center" && spotHelp.isActive, "Spotlight search finds Help Center action: " + JSON.stringify(spotHelp));
  await key("Enter", "Enter", 13, "\r");
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-center'))`), 5000);
  await sleep(180);
  await closeModal();

  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-center'))`), 5000);
  await sleep(180);
  ok(true, "Ctrl/Cmd+Shift+H opens Help Center");
  await closeModal();

  // 9. 1024x600 fit + screenshot, including article view.
  await metrics(1024, 600);
  await openHelp();
  const fit1024 = await evaluate(`(() => {
    const center = document.querySelector('.help-center');
    const card = document.querySelector('.help-modal').getBoundingClientRect();
    const body = document.querySelector('.help-body');
    return {
      card: { left: card.left, right: card.right, top: card.top, bottom: card.bottom, w: card.width, h: card.height },
      centerOverflow: center.scrollWidth - center.clientWidth,
      bodyOverflow: body ? body.scrollWidth - body.clientWidth : 0,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      quickVisible: document.querySelectorAll('.help-quick-action').length,
      topics: document.querySelectorAll('.help-topic-card').length,
    };
  })()`);
  ok(fit1024.card.left >= -1 && fit1024.card.right <= 1025 && fit1024.card.top >= -1 && fit1024.card.bottom <= 601, "Help Center modal fits inside 1024x600: " + JSON.stringify(fit1024.card));
  ok(fit1024.centerOverflow <= 1 && fit1024.bodyOverflow <= 1 && fit1024.docOverflow <= 1, "Help Center has zero horizontal overflow at 1024x600");
  ok(fit1024.quickVisible === 12 && fit1024.topics === 22, "Help Center keeps quick actions and topics at 1024x600");
  await shot("help-center-1024.png");
  await click('.help-topic-card[data-topic-id="getting-started"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('.help-article'))`), 3000);
  const article1024 = await evaluate(`(() => {
    const card = document.querySelector('.help-modal').getBoundingClientRect();
    const body = document.querySelector('.help-body');
    return {
      right: card.right, bottom: card.bottom,
      bodyOverflow: body ? body.scrollWidth - body.clientWidth : 0,
      scrollable: body ? body.scrollHeight > body.clientHeight : false,
      steps: document.querySelectorAll('.help-steps-list li').length,
    };
  })()`);
  ok(article1024.right <= 1025 && article1024.bottom <= 601 && article1024.bodyOverflow <= 1 && article1024.scrollable && article1024.steps >= 3, "Help article fits 1024x600 and scrolls vertically: " + JSON.stringify(article1024));
  await click(".help-back");
  await waitFor(() => evaluate(`!document.querySelector('.help-article')`), 3000);
  await closeModal();
  await metrics(1440, 920);

  // 10. Arabic RTL + localized Help Center chrome (and restore English).
  await openSettings();
  await clickCategory("language");
  await pickLanguage("ar");
  await waitFor(() => evaluate(`document.documentElement.dir === 'rtl' && document.documentElement.dataset.uiLanguage === 'ar'`), 5000);
  await closeModal();
  await openHelp();
  const rtl = await evaluate(`(() => {
    const center = document.querySelector('.help-center');
    const icon = document.querySelector('.help-search-icon').getBoundingClientRect();
    const input = document.querySelector('.help-search-input').getBoundingClientRect();
    return {
      dir: document.documentElement.dir,
      lang: document.documentElement.lang,
      title: document.querySelector('.help-modal .modal-title')?.textContent?.trim(),
      placeholder: document.querySelector('.help-search-input')?.getAttribute('placeholder'),
      quickReplay: document.querySelector('.help-quick-action[data-quick-id="replay-onboarding"] .help-quick-label')?.textContent?.trim(),
      quickWhatsNew: document.querySelector('.help-quick-action[data-quick-id="whats-new"] .help-quick-label')?.textContent?.trim(),
      firstTopicTitle: document.querySelector('.help-topic-card .help-topic-title')?.textContent?.trim(),
      overflow: center.scrollWidth - center.clientWidth,
      iconOnRight: icon.left > input.left + 100,
      topicDir: getComputedStyle(document.querySelector('.help-topic-title')).direction,
    };
  })()`);
  ok(rtl.dir === "rtl" && rtl.lang === "ar", "Arabic locale switches document to RTL");
  ok(rtl.title === "مركز المساعدة" && rtl.placeholder === "ابحث في مواضيع المساعدة…", "Help Center chrome is localized in Arabic: " + JSON.stringify({ title: rtl.title, placeholder: rtl.placeholder }));
  ok(rtl.quickReplay === "إعادة الجولة التعريفية" && rtl.quickWhatsNew === "ما الجديد", "quick actions are localized in Arabic");
  ok(rtl.firstTopicTitle === "البدء" && rtl.topicDir === "rtl" && rtl.overflow <= 1 && rtl.iconOnRight, "Arabic Help Center uses RTL layout with logical search icon and no overflow");
  await closeModal();

  await openSettings();
  await clickCategory("language");
  await pickLanguage("en");
  await waitFor(() => evaluate(`document.documentElement.dir === 'ltr' && document.documentElement.lang === 'en'`), 5000);
  await closeModal();
  ok(true, "English locale restored after RTL check");

  // 11. Console errors across all launches.
  await stopCurrent();
  const badConsole = apps.flatMap((instance, index) =>
    instance.consoleEvents
      .filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error")
      .map((e) => ({ launch: index + 1, ...e })),
  );
  ok(badConsole.length === 0, "zero console errors across all onboarding/help launches: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-2500));
} finally {
  for (const instance of apps) {
    try {
      await instance.stop();
    } catch {
      // ignore
    }
  }
  try {
    await mock?.close();
  } catch {
    // ignore
  }
  try {
    temp.cleanup();
  } catch {
    // ignore
  }
  const passed = finish();
  process.exit(passed ? 0 : 1);
}
