/**
 * routines-ui — v0.5.0 step 18 Routines & Automations Settings panel:
 * planned shell replaced, security hero/explainer, list empty state, editor
 * validation, create defaults disabled + persistence 0600, trigger/action
 * variants (interval notify, weekly prompt_session, daily inbox_note), enable
 * confirmation (cancel/confirm) + disable, Run now + bounded redacted history,
 * prompt_session error ESESSION without leaking prompt/session path, history
 * filters, delete confirmation, 1024×600 fit, Forest Terminal recolor, RTL
 * sanity and zero console errors.
 */
import { readFileSync, statSync } from "node:fs";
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
const { ok, finish } = createReporter("routines-ui");
const temp = makeTempEnv("pi-nook-routines-ui-");
const logs = [];
let mock;
let app;

const configRoot = path.join(temp.xdg, "pi-nook");
const routinesFile = path.join(configRoot, "routines.json");
const historyFile = path.join(configRoot, "routines-history.jsonl");
const inboxFile = path.join(configRoot, "inbox.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const modeOf = (file) => statSync(file).mode & 0o777;
const diskRoutines = () => readJson(routinesFile).routines || [];

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function waitDisk(check, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file may be mid-write
    }
    await sleep(60);
  }
  return false;
}

async function setInput(selector, value) {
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

async function clickFocused(selector) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    el.focus();
    el.click();
    return true;
  })()`);
  if (!done) throw new Error("Click target not found: " + selector);
  await sleep(100);
}

async function pickHarness(triggerSelector, value) {
  await clickSel(triggerSelector);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu .harness-select-option[data-value=${JSON.stringify(value)}]'))`), 3000);
  await clickSel(`.harness-select-menu .harness-select-option[data-value=${JSON.stringify(value)}]`);
  await sleep(120);
}

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

async function openSettings() {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 4000);
  await sleep(180);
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
  await sleep(140);
}

const cardSel = (id) => `.routine-card[data-routine-id="${id}"]`;
const cardId = (name) => diskRoutines().find((routine) => routine.name === name)?.id;

async function cardState(id) {
  return app.evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(cardSel(id))});
    if (!card) return null;
    const q = (sel) => card.querySelector(sel);
    return {
      enabled: card.dataset.enabled,
      name: q('.routine-card-name')?.textContent?.trim() || '',
      status: q('.routine-status-pill')?.textContent?.trim() || '',
      actionType: q('.routine-action-pill')?.dataset.actionType || '',
      actionText: q('.routine-action-pill')?.textContent?.trim() || '',
      trigger: q('.routine-trigger-summary')?.textContent?.trim() || '',
      next: q('.routine-next-run')?.textContent?.trim() || '',
      lastStatus: q('.routine-last-status')?.textContent?.trim() || '',
      lastError: q('.routine-last-error')?.textContent?.trim() || '',
      neverRun: q('.routine-never-run')?.textContent?.trim() || '',
      toggleChecked: q('.routine-toggle')?.getAttribute('aria-checked'),
      toggleRole: q('.routine-toggle')?.getAttribute('role'),
    };
  })()`);
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_ROUTINES_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-11T00-00-00-000Z",
    turns: [{ text: "Routines fixture prompt", replyText: "Routines fixture reply" }],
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
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(220);

  await openSettings();
  await clickCategory("routines");

  // 1. Real Routines panel replaces planned shell; static structure/security copy.
  const initial = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-routines');
    const settings = pane?.querySelector('.routines-settings');
    const q = (sel) => settings?.querySelector(sel);
    return {
      paneVisible: Boolean(pane && !pane.hidden),
      hasSettings: Boolean(settings),
      planned: pane ? pane.querySelectorAll('.settings-planned, .settings-planned-shell').length : -1,
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      heroTitle: q('.routines-hero-title')?.textContent?.trim() || '',
      heroDesc: q('.routines-hero-desc')?.textContent?.trim() || '',
      facts: [...(settings?.querySelectorAll('.routines-hero-fact') || [])].map((el) => el.textContent.trim()),
      scheduler: q('.routines-scheduler-pill')?.textContent?.trim() || '',
      schedulerClass: q('.routines-scheduler-pill')?.className || '',
      nativeSelects: pane ? pane.querySelectorAll('select').length : -1,
      nativeOptions: pane ? pane.querySelectorAll('option').length : -1,
      emptyTitle: q('.routines-empty-title')?.textContent?.trim() || '',
      emptyHint: q('.routines-empty-hint')?.textContent?.trim() || '',
      createButtons: pane?.querySelectorAll('.routines-create').length || 0,
      emptyCreate: Boolean(q('.routines-empty-create')),
      guideCards: [...(pane?.querySelectorAll('.routine-trigger-card') || [])].map((el) => el.dataset.triggerType),
      guideDesc: q('.routines-guide-desc')?.textContent?.trim() || '',
      warning: q('.routine-warning')?.textContent?.trim() || '',
      historyToolbar: Boolean(q('.routines-history-toolbar')),
      historyEmpty: q('.routines-history-empty-title')?.textContent?.trim() || '',
      historyFilters: pane?.querySelectorAll('.routines-history-filters .harness-select-trigger').length || 0,
      historySelectors: [...(pane?.querySelectorAll('.routines-history-filters [data-routine-select]') || [])].map((el) => el.dataset.routineSelect),
      maxPill: q('.routines-max-pill')?.textContent?.trim() || '',
      countPill: q('.routines-count-pill')?.textContent?.trim() || '',
    };
  })()`);
  ok(initial.paneVisible && initial.hasSettings && initial.planned === 0, "Routines category renders real RoutinesSettings, planned shell removed");
  ok(initial.sections.join(",") === "list,triggers,run-history", "registry anchors list/triggers/run-history rendered: " + initial.sections.join(","));
  ok(initial.heroTitle === "Safe, local-first automations", "security hero title shown");
  ok(
    initial.heroDesc.includes("never run shell commands") && initial.heroDesc.includes("bypass Pi permissions"),
    "hero copy states safe local action boundaries",
  );
  ok(
    ["Runs only while Pi Nook is open", "New routines start disabled", "Enabling requires explicit confirmation", "Prompts and session paths never enter history"].every((text) =>
      initial.facts.includes(text),
    ),
    "hero facts cover local-only, disabled default, confirmation, redacted history: " + JSON.stringify(initial.facts),
  );
  ok(initial.scheduler === "Scheduler running" && /is-running/.test(initial.schedulerClass), "scheduler pill shows running state");
  ok(initial.nativeSelects === 0 && initial.nativeOptions === 0, "no native select/option controls in Routines panel");
  ok(initial.emptyTitle === "No routines yet" && initial.emptyHint.includes("runs on a schedule"), "empty state copy present");
  ok(initial.createButtons === 1 && initial.emptyCreate === true && initial.maxPill === "Max 50" && initial.countPill === "0 routines · 0 enabled", "empty state + header actions, max 50, counts");
  ok(initial.guideCards.join(",") === "interval,daily,weekly", "trigger guide cards cover all three trigger types");
  ok(
    initial.guideDesc.includes("missed runs are skipped") && initial.guideDesc.includes("overlapping runs are blocked"),
    "trigger explainer documents missed-skip and overlap-block invariants",
  );
  ok(
    initial.warning.includes("No shell, exec or network actions") && initial.warning.includes("Manual runs are audited"),
    "safety warning states action and audit boundaries",
  );
  ok(initial.historyToolbar && initial.historyEmpty === "No routine runs yet", "history toolbar + empty state shown");
  ok(initial.historyFilters === 2 && initial.historySelectors.join(",") === "history-routine,history-status", "history filter selects use HarnessSelect");
  await shot("routines-settings-1440.png");

  // 2. Editor validation, create notify interval routine (disabled by default).
  await clickSel(".routines-create");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-editor'))`), 2500);
  const focusInfo = await waitFor(() => app.evaluate(`document.activeElement === document.querySelector('.routine-name-input')`), 1500).catch(() => false);
  ok(focusInfo, "editor focuses name input on open: " + (await app.evaluate(`document.activeElement?.className || document.activeElement?.tagName || "none"`)));
  ok(await app.evaluate(`document.querySelector('.routine-editor-title')?.textContent?.trim()`) === "New routine", "new routine editor title");
  await clickSel(".routine-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-editor-error'))`), 2000);
  const blankErr = await app.evaluate(`document.querySelector('.routine-editor-error')?.textContent?.trim()`);
  ok(/Name is required \(max 80 characters\)/.test(blankErr), "blank name validation error shown: " + blankErr);

  await setInput(".routine-name-input", "Morning notify");
  await setInput(".routine-description-input", "Check the desk");
  await setInput(".routine-interval-input", "30");
  await pickHarness('[data-routine-select="action-type"]', "notify");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-notify-title-input'))`), 2000);
  await setInput(".routine-notify-title-input", "Daily standup");
  await setInput(".routine-notify-body-input", "Time to check Inbox");
  await clickSel(".routine-save");
  ok(await waitDisk(() => cardId("Morning notify")), "notify routine persisted to routines.json");
  const notifyId = cardId("Morning notify");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(${JSON.stringify(cardSel(notifyId))}))`), 4000);
  const notifyDisk = diskRoutines().find((routine) => routine.id === notifyId);
  ok(notifyDisk.enabled === false && notifyDisk.trigger.type === "interval" && notifyDisk.trigger.intervalMinutes === 30 && notifyDisk.action.type === "notify", "created routine defaults disabled with interval/notify payload");
  ok(notifyDisk.action.title === "Daily standup" && notifyDisk.action.body === "Time to check Inbox" && notifyDisk.description === "Check the desk", "notify fields persisted");
  ok(!("nextRunAt" in notifyDisk), "created disabled routine has no nextRunAt");
  ok(modeOf(routinesFile) === 0o600 && modeOf(configRoot) === 0o700, "routines.json 0600 in 0700 configRoot");
  const notifyCard = await cardState(notifyId);
  ok(
    notifyCard.enabled === "false" &&
      notifyCard.name === "Morning notify" &&
      notifyCard.status === "Disabled" &&
      notifyCard.actionType === "notify" &&
      notifyCard.trigger === "Every 30 min" &&
      notifyCard.next === "Not scheduled" &&
      notifyCard.neverRun === "Never run" &&
      notifyCard.toggleRole === "switch" &&
      notifyCard.toggleChecked === "false",
    "notify card renders disabled defaults, trigger, next-run and switch: " + JSON.stringify(notifyCard),
  );

  // 3. Create weekly prompt_session routine via editor (weekday chips).
  await clickSel(".routines-create");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-editor'))`), 2500);
  await setInput(".routine-name-input", "Weekly summary");
  await pickHarness('[data-routine-select="trigger-type"]', "weekly");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-day-chips'))`), 2000);
  const daysDefault = await app.evaluate(`(() => [...document.querySelectorAll('.routine-day-chip')].map((el) => ({ day: el.dataset.day, active: el.getAttribute('aria-pressed') })))()`);
  ok(daysDefault.length === 7 && daysDefault.filter((d) => d.active === "true").map((d) => d.day).join(",") === "1", "weekly default selects Monday only");
  await clickSel('.routine-day-chip[data-day="3"]');
  await clickSel('.routine-day-chip[data-day="5"]');
  const daysPicked = await app.evaluate(`(() => [...document.querySelectorAll('.routine-day-chip')].filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => el.dataset.day).join(','))()`);
  ok(daysPicked === "1,3,5", "weekday chips toggle Mon/Wed/Fri: " + daysPicked);
  await setInput(".routine-time-input", "18:45");
  await setInput(".routine-workspace-input", temp.workspace);
  await pickHarness('[data-routine-select="action-type"]', "prompt_session");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-prompt-input'))`), 2000);
  await setInput(".routine-prompt-input", "Summarize the week");
  await clickSel(".routine-save");
  ok(await waitDisk(() => cardId("Weekly summary")), "weekly routine persisted");
  const weeklyId = cardId("Weekly summary");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(${JSON.stringify(cardSel(weeklyId))}))`), 4000);
  const weeklyDisk = diskRoutines().find((routine) => routine.id === weeklyId);
  ok(
    weeklyDisk.enabled === false &&
      weeklyDisk.trigger.type === "weekly" &&
      weeklyDisk.trigger.days.join(",") === "1,3,5" &&
      weeklyDisk.trigger.time === "18:45" &&
      weeklyDisk.action.type === "prompt_session" &&
      weeklyDisk.action.prompt === "Summarize the week" &&
      weeklyDisk.workspace === temp.workspace,
    "weekly prompt_session routine persisted with days/time/workspace: " + JSON.stringify(weeklyDisk),
  );
  const weeklyCard = await cardState(weeklyId);
  ok(
    weeklyCard.trigger === "Weekly on Mon, Wed, Fri at 18:45" && weeklyCard.actionType === "prompt_session" && weeklyCard.actionText === "Prompt session",
    "weekly card shows human trigger summary and action pill: " + JSON.stringify(weeklyCard),
  );

  // 4. Edit notify routine: prefilled editor -> daily + inbox_note.
  await clickSel(`${cardSel(notifyId)} .routine-edit`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-editor'))`), 2500);
  const prefill = await app.evaluate(`(() => ({
    title: document.querySelector('.routine-editor-title')?.textContent?.trim(),
    name: document.querySelector('.routine-name-input')?.value,
    desc: document.querySelector('.routine-description-input')?.value,
    interval: document.querySelector('.routine-interval-input')?.value,
    actionType: document.querySelector('[data-routine-select="action-type"]')?.dataset.value,
    notifyTitle: document.querySelector('.routine-notify-title-input')?.value,
    notifyBody: document.querySelector('.routine-notify-body-input')?.value,
  }))()`);
  ok(
    prefill.title === "Edit routine" &&
      prefill.name === "Morning notify" &&
      prefill.desc === "Check the desk" &&
      prefill.interval === "30" &&
      prefill.actionType === "notify" &&
      prefill.notifyTitle === "Daily standup" &&
      prefill.notifyBody === "Time to check Inbox",
    "edit editor prefills all stored fields: " + JSON.stringify(prefill),
  );
  await shot("routines-editor-1440.png");
  await setInput(".routine-name-input", "Morning review");
  await pickHarness('[data-routine-select="trigger-type"]', "daily");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-time-input'))`), 2000);
  await setInput(".routine-time-input", "07:30");
  await pickHarness('[data-routine-select="action-type"]', "inbox_note");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-inbox-text-input'))`), 2000);
  await setInput(".routine-inbox-text-input", "Capture the morning plan");
  await pickHarness('[data-routine-select="inbox-kind"]', "task");
  await clickSel(".routine-save");
  ok(await waitDisk(() => cardId("Morning review")), "edited routine persisted under new name");
  const morningId = cardId("Morning review");
  await waitFor(() => app.evaluate(`!document.querySelector('.routine-editor')`), 3000);
  const morningDisk = diskRoutines().find((routine) => routine.id === morningId);
  ok(
    morningDisk.id === notifyId &&
      morningDisk.enabled === false &&
      morningDisk.name === "Morning review" &&
      morningDisk.description === "Check the desk" &&
      morningDisk.trigger.type === "daily" &&
      morningDisk.trigger.time === "07:30" &&
      morningDisk.action.type === "inbox_note" &&
      morningDisk.action.text === "Capture the morning plan" &&
      morningDisk.action.kind === "task",
    "edit updates name/trigger/action while keeping id, disabled state and description",
  );
  const morningCard = await cardState(morningId);
  ok(
    morningCard.name === "Morning review" && morningCard.trigger === "Daily at 07:30" && morningCard.actionType === "inbox_note" && morningCard.actionText === "Inbox note",
    "edited card reflects daily trigger and inbox note action: " + JSON.stringify(morningCard),
  );

  // 5. Enable confirmation dialog: cancel stays disabled; accept enables + schedules.
  await clickSel(`${cardSel(morningId)} .routine-toggle`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-confirm-dialog[data-confirm-kind="enable"]'))`), 2500);
  const enableDialog = await app.evaluate(`(() => {
    const dialog = document.querySelector('.routine-confirm-dialog');
    const accept = dialog?.querySelector('.routine-confirm-accept');
    const cancel = dialog?.querySelector('.routine-confirm-cancel');
    return {
      role: dialog?.getAttribute('role'),
      modal: dialog?.getAttribute('aria-modal'),
      title: dialog?.querySelector('.routine-confirm-title')?.textContent?.trim(),
      body: dialog?.querySelector('.routine-confirm-body')?.textContent?.trim(),
      warning: dialog?.querySelector('.routine-confirm-warning')?.textContent?.trim(),
      acceptText: accept?.textContent?.trim(),
      cancelText: cancel?.textContent?.trim(),
      focusedCancel: document.activeElement === cancel,
      action: accept?.className,
    };
  })()`);
  ok(
    enableDialog.role === "alertdialog" &&
      enableDialog.modal === "true" &&
      enableDialog.title === "Enable routine?" &&
      enableDialog.acceptText === "Enable routine" &&
      enableDialog.cancelText === "Cancel" &&
      enableDialog.focusedCancel === true &&
      /danger|btn-primary/.test(enableDialog.action || ""),
    "enable confirmation dialog is an accessible alertdialog with cancel focused: " + JSON.stringify(enableDialog),
  );
  ok(
    enableDialog.body.includes("Morning review") &&
      enableDialog.body.includes("Daily at 07:30") &&
      enableDialog.body.includes("Inbox note") &&
      enableDialog.body.includes("Pi permissions always apply") &&
      enableDialog.body.includes("no shell commands"),
    "enable dialog explains name, schedule, action, permissions and shell boundary: " + enableDialog.body,
  );
  ok(enableDialog.warning.includes("disable it at any time without confirmation"), "enable dialog warns confirmation only needed to enable");
  await shot("routines-enable-confirm-1440.png");
  await clickSel(".routine-confirm-cancel");
  await waitFor(() => app.evaluate(`!document.querySelector('.routine-confirm-dialog')`), 2000);
  ok(diskRoutines().find((routine) => routine.id === morningId).enabled === false && (await cardState(morningId)).enabled === "false", "cancel leaves routine disabled");
  await clickFocused(`${cardSel(morningId)} .routine-toggle`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-confirm-dialog'))`), 2500);
  await clickSel(".routine-confirm-accept");
  ok(await waitDisk(() => diskRoutines().find((routine) => routine.id === morningId)?.enabled === true), "confirm enables routine on disk");
  await waitFor(() => app.evaluate(`document.querySelector(${JSON.stringify(cardSel(morningId))})?.dataset?.enabled === 'true'`), 4000);
  const enableAcceptFocus = await waitFor(
    () =>
      app.evaluate(`(() => {
        const toggle = document.querySelector(${JSON.stringify(cardSel(morningId) + " .routine-toggle")});
        return toggle && document.activeElement === toggle ? true : null;
      })()`),
    3000,
    60,
  ).catch(() => false);
  ok(enableAcceptFocus, "accepting enable returns focus to the routine toggle once busy clears");
  const enabledDisk = diskRoutines().find((routine) => routine.id === morningId);
  ok(Number.isFinite(Date.parse(enabledDisk.nextRunAt)) && Date.parse(enabledDisk.nextRunAt) > Date.now() - 5000, "enabled routine has computed nextRunAt");
  const enabledCard = await cardState(morningId);
  ok(
    enabledCard.enabled === "true" && enabledCard.status === "Enabled" && enabledCard.toggleChecked === "true" && /^Next run: /.test(enabledCard.next),
    "enabled card shows status + next run: " + JSON.stringify(enabledCard),
  );
  ok(await app.evaluate(`document.body.textContent.includes('Routine enabled: Morning review')`), "enable toast shown");

  // Disable needs no confirmation.
  await clickSel(`${cardSel(morningId)} .routine-toggle`);
  ok(await waitDisk(() => diskRoutines().find((routine) => routine.id === morningId)?.enabled === false), "disabling persists without confirmation dialog");
  ok(await app.evaluate(`!document.querySelector('.routine-confirm-dialog')`), "disable shows no confirmation dialog");
  await waitFor(() => app.evaluate(`document.querySelector(${JSON.stringify(cardSel(morningId))})?.dataset?.enabled === 'false'`), 3000);
  ok(!("nextRunAt" in diskRoutines().find((routine) => routine.id === morningId)), "disabled routine clears nextRunAt on disk");

  // 6. Manual Run now on disabled routine -> inbox item source routine + history row redacted.
  await clickSel(`${cardSel(morningId)} .routine-run`);
  ok(await waitDisk(() => readJson(inboxFile).items?.some((item) => item.text === "Capture the morning plan")), "manual run adds inbox item");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-history-row'))`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(${JSON.stringify(cardSel(morningId) + " .routine-last-status.is-ok")}))`), 5000);
  const inboxItem = readJson(inboxFile).items.find((item) => item.text === "Capture the morning plan");
  ok(inboxItem.source === "routine" && inboxItem.kind === "task", "inbox item records source routine and kind task");
  ok(diskRoutines().find((routine) => routine.id === morningId).enabled === false, "manual run never enables a disabled routine");
  const runCard = await cardState(morningId);
  const morningLastTime = await app.evaluate(
    `document.querySelector(${JSON.stringify(cardSel(morningId) + " .routine-last-time")})?.textContent?.trim() || ""`,
  );
  ok(
    runCard.enabled === "false" && runCard.lastStatus === "OK" && /^Last run: /.test(morningLastTime),
    "card shows sanitized last-run OK status: " + JSON.stringify(runCard),
  );
  const firstRow = await app.evaluate(`(() => {
    const row = document.querySelector('.routine-history-row');
    return {
      status: row?.dataset.status,
      routineId: row?.dataset.routineId,
      actionType: row?.dataset.actionType,
      text: row?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      statusText: row?.querySelector('.routine-history-status')?.textContent?.trim(),
      name: row?.querySelector('.routine-history-name')?.textContent?.trim(),
      chars: row?.querySelector('.routine-history-chars')?.textContent?.trim(),
    };
  })()`);
  ok(
    firstRow.status === "ok" && firstRow.routineId === morningId && firstRow.actionType === "inbox_note" && firstRow.statusText === "OK" && firstRow.name === "Morning review" && firstRow.chars === "24 chars",
    "history row shows OK status, routine name, inbox action and chars: " + JSON.stringify(firstRow),
  );
  ok(!firstRow.text.includes("Capture the morning plan"), "history UI never displays prompt/message body");
  const historyDiskText = readFileSync(historyFile, "utf8");
  ok(!historyDiskText.includes("Capture the morning plan") && !historyDiskText.includes("Check the desk"), "history JSONL never stores message body or routine description");
  ok(modeOf(historyFile) === 0o600, "routines-history.jsonl stored 0600");
  ok(await app.evaluate(`document.body.textContent.includes('Routine run finished: Morning review')`), "manual run toast shown");

  // 7. Prompt session error (ESESSION) via editor + Run now; no prompt/session path leak.
  await clickSel(".routines-create");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-editor'))`), 2500);
  await setInput(".routine-name-input", "Missing session prompt");
  await pickHarness('[data-routine-select="action-type"]', "prompt_session");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-session-input'))`), 2000);
  await setInput(".routine-session-input", "/tmp/pi-nook-missing-session.jsonl");
  await setInput(".routine-prompt-input", "Do not leak this prompt body");
  await clickSel(".routine-save");
  ok(await waitDisk(() => cardId("Missing session prompt")), "prompt_session routine persisted");
  const missingId = cardId("Missing session prompt");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(${JSON.stringify(cardSel(missingId))}))`), 4000);
  const missingDisk = diskRoutines().find((routine) => routine.id === missingId);
  ok(missingDisk.action.type === "prompt_session" && missingDisk.action.prompt === "Do not leak this prompt body" && missingDisk.action.sessionPath === "/tmp/pi-nook-missing-session.jsonl", "prompt_session fields stored in routine definition");
  await clickSel(`${cardSel(missingId)} .routine-run`);
  ok(await waitDisk(() => readFileSync(historyFile, "utf8").includes("ESESSION")), "missing session run records errorCode ESESSION");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector(${JSON.stringify(cardSel(missingId) + " .routine-last-status.is-error")}))`), 5000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.routine-history-row').length >= 2`), 5000);
  const errCard = await cardState(missingId);
  ok(
    errCard.enabled === "false" && errCard.lastStatus === "Error" && errCard.lastError === "Target session was not found",
    "error card shows sanitized error without enabling: " + JSON.stringify(errCard),
  );
  const errRow = await app.evaluate(`(() => {
    const row = document.querySelector('.routine-history-row.is-error');
    return {
      status: row?.dataset.status,
      routineId: row?.dataset.routineId,
      actionType: row?.dataset.actionType,
      text: row?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      code: row?.querySelector('.routine-history-error-code')?.textContent?.trim(),
    };
  })()`);
  ok(
    errRow.status === "error" && errRow.routineId === missingId && errRow.actionType === "prompt_session" && errRow.code === "Error code: ESESSION",
    "history error row shows status, action and error code: " + JSON.stringify(errRow),
  );
  ok(
    !errRow.text.includes("Do not leak this prompt body") && !errRow.text.includes("/tmp/pi-nook-missing-session.jsonl"),
    "error history row leaks neither prompt nor session path",
  );
  const historyAfterErr = readFileSync(historyFile, "utf8");
  ok(
    !historyAfterErr.includes("Do not leak this prompt body") && !historyAfterErr.includes("/tmp/pi-nook-missing-session.jsonl") && !historyAfterErr.includes("Capture the morning plan") && !historyAfterErr.includes("Daily standup"),
    "history JSONL redacts prompts, session paths and message bodies",
  );
  await shot("routines-history-1440.png");

  // 8. History filters via HarnessSelect.
  await pickHarness('[data-routine-select="history-status"]', "error");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.routine-history-row').length === 1 && Boolean(document.querySelector('.routine-history-row.is-error'))`), 4000);
  ok(await app.evaluate(`document.querySelector('.routine-history-row')?.dataset.routineId`) === missingId, "history status filter narrows to error runs");
  await pickHarness('[data-routine-select="history-status"]', "all");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.routine-history-row').length === 2`), 4000);
  await pickHarness('[data-routine-select="history-routine"]', morningId);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.routine-history-row').length === 1 && document.querySelector('.routine-history-row')?.dataset.routineId === ${JSON.stringify(morningId)}`), 4000);
  ok(true, "history routine filter narrows to selected routine");
  await pickHarness('[data-routine-select="history-routine"]', "all");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.routine-history-row').length === 2`), 4000);
  await clickSel(".routine-history-refresh");
  await sleep(200);
  ok(await app.evaluate(`document.querySelectorAll('.routine-history-row').length === 2`), "history refresh reloads entries");

  // 9. Delete confirmation cancel -> delete, history retained.
  await clickFocused(`${cardSel(missingId)} .routine-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-confirm-dialog[data-confirm-kind="delete"]'))`), 2500);
  const delDialog = await app.evaluate(`(() => {
    const dialog = document.querySelector('.routine-confirm-dialog');
    const accept = dialog?.querySelector('.routine-confirm-accept');
    const cancel = dialog?.querySelector('.routine-confirm-cancel');
    return {
      title: dialog?.querySelector('.routine-confirm-title')?.textContent?.trim(),
      body: dialog?.querySelector('.routine-confirm-body')?.textContent?.trim(),
      warning: dialog?.querySelector('.routine-confirm-warning')?.textContent?.trim(),
      acceptText: accept?.textContent?.trim(),
      acceptClass: accept?.className,
      focusedCancel: document.activeElement === cancel,
    };
  })()`);
  ok(
    delDialog.title === "Delete routine?" &&
      delDialog.body.includes("Missing session prompt") &&
      delDialog.warning === "This cannot be undone." &&
      delDialog.acceptText === "Delete routine" &&
      /btn-danger/.test(delDialog.acceptClass || "") &&
      delDialog.focusedCancel === true,
    "delete confirmation dialog warns irreversibility and focuses cancel: " + JSON.stringify(delDialog),
  );
  await clickSel(".routine-confirm-cancel");
  await waitFor(() => app.evaluate(`!document.querySelector('.routine-confirm-dialog')`), 2000);
  const deleteCancelFocus = await waitFor(
    () =>
      app.evaluate(`(() => {
        const btn = document.querySelector(${JSON.stringify(cardSel(missingId) + " .routine-delete")});
        return btn && document.activeElement === btn ? true : null;
      })()`),
    2000,
    50,
  ).catch(() => false);
  ok(deleteCancelFocus, "canceling delete confirmation returns focus to the routine delete opener");
  ok(Boolean(cardId("Missing session prompt")), "cancel delete keeps routine");
  await clickFocused(`${cardSel(missingId)} .routine-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-confirm-dialog'))`), 2500);
  await clickSel(".routine-confirm-accept");
  ok(await waitDisk(() => !diskRoutines().some((routine) => routine.id === missingId)), "confirm delete removes routine from store");
  await waitFor(() => app.evaluate(`!document.querySelector(${JSON.stringify(cardSel(missingId))})`), 4000);
  const deleteAcceptFocus = await waitFor(
    () =>
      app.evaluate(`(() => {
        const section = document.querySelector('.routines-section[data-settings-section="list"]');
        return section && document.activeElement === section ? true : null;
      })()`),
    3000,
    60,
  ).catch(() => false);
  ok(deleteAcceptFocus, "accepting delete moves focus to the stable routines list section after the row is removed");
  ok(await app.evaluate(`document.querySelectorAll('.routine-history-row').length === 2`), "existing history stays after routine deletion");
  ok(await app.evaluate(`document.body.textContent.includes('Routine deleted: Missing session prompt')`), "delete toast shown");

  // 10. 1024x600 fit: no horizontal overflow in modal/pane, card actions stay inside card.
  await metrics(1024, 600);
  await sleep(320);
  const fit1024 = await app.evaluate(`(() => {
    const modal = document.querySelector('.modal-settings');
    const pane = document.querySelector('#settings-panel-routines');
    const settings = pane?.querySelector('.routines-settings');
    const cards = [...document.querySelectorAll('.routine-card')];
    const cardOverflow = cards.map((card) => {
      const rect = card.getBoundingClientRect();
      const buttons = [...card.querySelectorAll('.routine-card-actions button')];
      return buttons.some((button) => {
        const b = button.getBoundingClientRect();
        return b.left < rect.left - 1 || b.right > rect.right + 1;
      });
    });
    return {
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : -1,
      settingsOverflow: settings ? settings.scrollWidth - settings.clientWidth : -1,
      modalRight: modal ? modal.getBoundingClientRect().right : 0,
      cards: cards.length,
      cardActionOverflow: cardOverflow,
      paneScrollable: pane ? pane.scrollHeight > pane.clientHeight + 10 : false,
      paneDisplay: pane ? getComputedStyle(pane).display : '',
      heroVisible: Boolean(settings?.querySelector('.routines-hero')?.getClientRects().length),
    };
  })()`);
  ok(fit1024.cards === 2 && fit1024.heroVisible && fit1024.paneDisplay === "flex", "Routines panel visible at 1024x600 with two cards");
  ok(fit1024.docOverflow <= 0 && fit1024.bodyOverflow <= 0 && fit1024.paneOverflow <= 1 && fit1024.settingsOverflow <= 1, "no horizontal overflow at 1024x600: " + JSON.stringify(fit1024));
  ok(fit1024.cardActionOverflow.every((value) => value === false), "card action buttons fit inside cards at 1024x600");
  ok(fit1024.paneScrollable, "Routines pane scrolls inside modal at 1024x600");
  await shot("routines-1024.png");
  await metrics(1440, 920);
  await sleep(260);

  // 11. RTL sanity: layout flips, code/path inputs stay LTR, no overflow.
  await clickSel(`${cardSel(weeklyId)} .routine-edit`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.routine-editor'))`), 2500);
  await app.evaluate(`(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; })()`);
  await sleep(220);
  const rtl = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-routines');
    const time = document.querySelector('.routine-time-input');
    const sessionPath = document.querySelector('.routine-session-input');
    const workspace = document.querySelector('.routine-workspace-input');
    const prompt = document.querySelector('.routine-prompt-input');
    const hero = document.querySelector('.routines-hero');
    return {
      heroDir: getComputedStyle(hero).direction,
      paneDir: getComputedStyle(pane).direction,
      timeDir: time ? getComputedStyle(time).direction : '',
      sessionDir: sessionPath ? getComputedStyle(sessionPath).direction : '',
      workspaceDir: workspace ? getComputedStyle(workspace).direction : '',
      promptDir: prompt ? getComputedStyle(prompt).direction : '',
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(rtl.heroDir === "rtl" && rtl.paneDir === "rtl", "Routines layout follows RTL direction");
  ok(rtl.timeDir === "ltr" && rtl.sessionDir === "ltr" && rtl.workspaceDir === "ltr", "time/session/workspace code inputs remain LTR in RTL: " + JSON.stringify(rtl));
  ok(rtl.paneOverflow <= 1 && rtl.docOverflow <= 0, "no horizontal overflow in RTL: " + JSON.stringify(rtl));
  await app.evaluate(`(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; })()`);
  await sleep(160);
  await clickSel(".routine-editor-cancel");
  await waitFor(() => app.evaluate(`!document.querySelector('.routine-editor')`), 2500);

  // 12. Forest Terminal recolor via theme variables.
  await clickCategory("routines");
  const nocturne = await app.evaluate(`(() => {
    const card = document.querySelector('.routine-card');
    const hero = document.querySelector('.routines-hero');
    const settings = document.querySelector('.routines-settings');
    return {
      cardBg: getComputedStyle(card).backgroundColor,
      heroBg: getComputedStyle(hero).backgroundColor,
      cardBorder: getComputedStyle(card).borderColor,
      titleColor: getComputedStyle(card.querySelector('.routine-card-name')).color,
      settingsBg: getComputedStyle(settings).backgroundColor,
    };
  })()`);
  const forestTheme = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const forest = list.themes.find((theme) => theme.id === 'forest-terminal');
    await window.piDesktop.themes.setActive('forest-terminal');
    return forest ? { bg: forest.tokens.bg.toLowerCase(), accent: forest.tokens.accent.toLowerCase() } : null;
  })()`);
  ok(Boolean(forestTheme), "Forest Terminal theme available");
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(forestTheme?.bg || "")}`), 4000);
  await sleep(200);
  const forest = await app.evaluate(`(() => {
    const card = document.querySelector('.routine-card');
    const hero = document.querySelector('.routines-hero');
    const settings = document.querySelector('.routines-settings');
    return {
      cardBg: getComputedStyle(card).backgroundColor,
      heroBg: getComputedStyle(hero).backgroundColor,
      cardBorder: getComputedStyle(card).borderColor,
      titleColor: getComputedStyle(card.querySelector('.routine-card-name')).color,
      settingsBg: getComputedStyle(settings).backgroundColor,
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  ok(forest.stage === forestTheme.bg, "Forest Terminal --stage active while Routines open");
  ok(
    forest.heroBg !== nocturne.heroBg && forest.cardBorder !== nocturne.cardBorder && forest.cardBg !== nocturne.cardBg,
    `Routines hero/cards recolor under Forest Terminal (${nocturne.heroBg} -> ${forest.heroBg}; ${nocturne.cardBg} -> ${forest.cardBg})`,
  );
  await shot("routines-forest-terminal-1440.png");
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(160);

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during Routines flow: " + JSON.stringify(badConsole.slice(0, 3)));
  const fatalLogs = logs.join("").split("\n").filter((line) => /Unhandled|TypeError|ReferenceError/.test(line));
  ok(fatalLogs.length === 0, "no fatal main/renderer log errors: " + JSON.stringify(fatalLogs.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1800));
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
