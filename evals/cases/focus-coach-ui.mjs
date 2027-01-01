/**
 * focus-coach-ui — v0.5.0 step 19 Focus Coach:
 * contextual Next Action strip (tool error hero + todo/inbox alternates,
 * secret redaction, dismiss/snooze, cycle, collapse, Do it actions), Spotlight +
 * More Menu entries, focus session timer/pause/resume/finish/stop/break/skip,
 * stats/history, disk 0700/0600 + atomic + bounded/no-secret checks, TopBar and
 * Settings HUD, real Settings Next Action controls persistence, transient chrome
 * dimming without overwriting focusMode, 1024×600 fit, RTL/LTR timer, Forest
 * Terminal recolor, screenshots and zero console errors.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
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
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("focus-coach-ui");
const temp = makeTempEnv("pi-nook-focus-coach-ui-");
const logs = [];
let mock;
let app;

const configRoot = path.join(temp.xdg, "pi-nook");
const focusFile = path.join(configRoot, "focus-sessions.json");
const inboxFile = path.join(configRoot, "inbox.json");
const prefsFile = path.join(configRoot, "prefs.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const modeOf = (file) => statSync(file).mode & 0o777;
const dirModeOf = (dir) => statSync(dir).mode & 0o777;
const diskFocus = () => readJson(focusFile);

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
    await sleep(90);
  }
  await sleep(140);
}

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

async function closeModal() {
  await app.evaluate(`document.querySelector('.modal-close')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-close')`), 4000);
  await sleep(120);
}

async function nextActionInfo() {
  return app.evaluate(`(() => {
    const coach = document.querySelector('.focus-coach');
    const card = coach?.querySelector('.focus-next-action');
    if (!coach || !card) return null;
    const rect = card.getBoundingClientRect();
    return {
      kind: coach.dataset.kind,
      id: coach.dataset.nextActionId,
      actionKind: card.dataset.actionKind,
      title: card.querySelector('.focus-next-action-title')?.textContent?.trim() || '',
      reason: card.querySelector('.focus-next-action-reason')?.textContent?.trim() || '',
      kindLabel: card.querySelector('.focus-next-action-kind')?.textContent?.trim() || '',
      count: card.querySelector('.focus-next-action-count')?.textContent?.trim() || '',
      hasNext: Boolean(card.querySelector('.focus-next-action-next')),
      collapsed: coach.classList.contains('is-collapsed'),
      width: rect.width,
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      overflow: card.scrollWidth - card.clientWidth,
    };
  })()`);
}

async function openFocusFromSpotlight(query = "Focus Coach") {
  await clickSel(".topbar-spotlight");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.spotlight-input'))`), 4000);
  await setInput(".spotlight-input", query);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.spotlight-item').length > 0`), 4000);
  const titles = await app.evaluate(`[...document.querySelectorAll('.spotlight-item .spotlight-item-title')].map((el) => el.textContent?.trim() || '')`);
  await app.evaluate(`(() => {
    const items = [...document.querySelectorAll('.spotlight-item')];
    const match = items.find((el) => /Focus Coach/i.test(el.querySelector('.spotlight-item-title')?.textContent || '')) || items[0];
    match?.click();
  })()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Focus session'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-panel'))`), 4000);
  return titles;
}

async function timerInfo() {
  return app.evaluate(`(() => {
    const timer = document.querySelector('.focus-timer');
    return {
      text: timer?.textContent?.trim() || '',
      remaining: Number(timer?.dataset.remainingMs || 0),
      dirAttr: timer?.getAttribute('dir') || '',
      direction: timer ? getComputedStyle(timer).direction : '',
      phase: document.querySelector('.focus-active')?.dataset.phase || '',
    };
  })()`);
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_FOCUS_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);

  const workspace = temp.workspace;
  const sessionId = "77777777-7777-4777-8777-777777777777";
  const workspaceSlug = `--${workspace.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
  const sessionDir = path.join(temp.agentDir, "sessions", workspaceSlug);
  mkdirSync(sessionDir, { recursive: true });
  const sessionPath = path.join(sessionDir, `2026-02-14T00-00-00-000Z_${sessionId}.jsonl`);
  const now = 1771027200000;
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const todoItems = [
    { id: 3, title: "Resolve blocked dependency", details: "Waiting on API access api_key=1234567890abcdef before shipping", status: "blocked", report: "SECRET_TODO_REPORT_THREE" },
    { id: 2, title: "Wire live task statuses", details: "Live statuses context", status: "in_progress", report: "SECRET_TODO_REPORT_TWO" },
    { id: 4, title: "Ship polished release", details: "Release checklist", status: "pending" },
  ];
  const lines = [
    { type: "session", version: 3, id: sessionId, timestamp: "2026-02-14T00:00:00.000Z", cwd: workspace },
    { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-14T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
    { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-14T00:00:00.002Z", thinkingLevel: "off" },
    { type: "message", id: "e3", parentId: "e2", timestamp: "2026-02-14T00:00:00.003Z", message: { role: "user", content: [{ type: "text", text: "Focus coach fixture prompt" }], timestamp: now + 3 } },
    {
      type: "message",
      id: "e4",
      parentId: "e3",
      timestamp: "2026-02-14T00:00:00.004Z",
      message: {
        role: "assistant",
        model: "mock-model",
        provider: "mock",
        api: "openai-completions",
        stopReason: "toolUse",
        timestamp: now + 4,
        usage,
        content: [
          { type: "text", text: "Setting up the task list." },
          { type: "toolCall", id: "call_fixture_todo", name: "todo", arguments: { action: "set", items: todoItems.map((i) => ({ title: i.title, details: i.details })) } },
        ],
      },
    },
    {
      type: "message",
      id: "e5",
      parentId: "e4",
      timestamp: "2026-02-14T00:00:00.005Z",
      message: { role: "toolResult", toolCallId: "call_fixture_todo", toolName: "todo", content: [{ type: "text", text: "Todo list set" }], details: { items: todoItems }, isError: false, timestamp: now + 5 },
    },
    {
      type: "message",
      id: "e6",
      parentId: "e5",
      timestamp: "2026-02-14T00:00:00.006Z",
      message: {
        role: "assistant",
        model: "mock-model",
        provider: "mock",
        api: "openai-completions",
        stopReason: "toolUse",
        timestamp: now + 6,
        usage,
        content: [{ type: "toolCall", id: "call_fixture_error", name: "bash", arguments: { command: "npm run missing-check" } }],
      },
    },
    {
      type: "message",
      id: "e7",
      parentId: "e6",
      timestamp: "2026-02-14T00:00:00.007Z",
      message: {
        role: "toolResult",
        toolCallId: "call_fixture_error",
        toolName: "bash",
        content: [{ type: "text", text: "Command failed: ENOENT missing file" }],
        isError: true,
        timestamp: now + 7,
      },
    },
    {
      type: "message",
      id: "e8",
      parentId: "e7",
      timestamp: "2026-02-14T00:00:00.008Z",
      message: {
        role: "assistant",
        model: "mock-model",
        provider: "mock",
        api: "openai-completions",
        stopReason: "stop",
        timestamp: now + 8,
        usage,
        content: [{ type: "text", text: "The last command failed; tasks are tracked." }],
      },
    },
  ];
  writeFileSync(sessionPath, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");

  const inboxNow = new Date().toISOString();
  writeFileSync(
    inboxFile,
    JSON.stringify(
      {
        version: 1,
        items: [
          {
            id: "ibx_focusqa1",
            kind: "task",
            text: "Write release notes for v0.5.0",
            title: "Release notes",
            source: "manual",
            tags: [],
            done: false,
            archived: false,
            createdAt: inboxNow,
            updatedAt: inboxNow,
          },
        ],
      },
      null,
      2,
    ),
  );
  writePrefs(temp.xdg, { sessionPath, workspace });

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
  await sleep(280);

  // 1. Next Action hero: failed tool outranks todos; secret redacted; card above composer.
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-coach .focus-next-action'))`), 8000);
  const hero = await nextActionInfo();
  ok(hero.kind === "tool_error" && hero.actionKind === "focus_composer", "Next Action hero is the failed tool error: " + JSON.stringify(hero));
  ok(hero.title === "Fix failed bash tool" && /Command failed: ENOENT missing file/.test(hero.reason), "tool error title/reason render");
  ok(hero.kindLabel === "Tool error" && hero.count === "1/4" && hero.hasNext, "kind label, 1/4 alternate count and Next button render");
  const secretOnPage = await app.evaluate(`document.querySelector('.focus-coach')?.innerText.includes('1234567890abcdef') || false`);
  ok(!secretOnPage, "secret never reaches the Next Action strip DOM");
  const coachPlacement = await app.evaluate(`(() => {
    const coach = document.querySelector('.focus-coach').getBoundingClientRect();
    const composer = document.querySelector('.composer-wrap').getBoundingClientRect();
    return { coachBottom: coach.bottom, composerTop: composer.top, docOverflow: document.documentElement.scrollWidth - window.innerWidth };
  })()`);
  ok(coachPlacement.coachBottom <= coachPlacement.composerTop + 8 && coachPlacement.docOverflow <= 0, "Next Action sits above the composer with no horizontal overflow");

  // 2. Collapse/expand, dismiss/snooze -> blocked todo hero, Do it -> Todo modal.
  await clickSel(".focus-next-action-collapse");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-coach')?.classList.contains('is-collapsed')`), 2500);
  const collapsed = await app.evaluate(`Boolean(document.querySelector('.focus-next-action-reason'))`);
  ok(collapsed === false, "collapsed Next Action hides the reason and keeps the compact strip");
  await clickSel(".focus-next-action-collapse");
  await waitFor(() => app.evaluate(`!document.querySelector('.focus-coach')?.classList.contains('is-collapsed')`), 2500);

  await clickSel(".focus-next-action-dismiss");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-coach')?.dataset.kind === 'blocked_todo'`), 5000);
  const afterDismiss = await nextActionInfo();
  ok(afterDismiss.title === "Unblock: Resolve blocked dependency" && afterDismiss.count === "1/4", "dismiss snoozes tool error and surfaces blocked todo hero: " + afterDismiss.title);
  ok(afterDismiss.reason.includes("[redacted]") && !afterDismiss.reason.includes("1234567890abcdef"), "blocked todo reason redacts high-confidence secrets: " + afterDismiss.reason);
  const secretAfterDismiss = await app.evaluate(`document.querySelector('.focus-coach')?.innerText.includes('1234567890abcdef') || false`);
  ok(!secretAfterDismiss, "redacted blocked todo secret never reaches the strip DOM");
  const toastText = await app.evaluate(`document.body.innerText.includes('Snoozed for 30 minutes')`);
  ok(toastText, "dismiss shows snoozed toast");
  const snoozeStored = await app.evaluate(`(() => { const raw = JSON.parse(localStorage.getItem('pi-nook-next-action-dismiss-v1') || '{}'); return Object.keys(raw).some((k) => k.startsWith('tool_error:bash:')); })()`);
  ok(snoozeStored, "dismiss cooldown stored in localStorage");
  await clearToasts();
  await shot("focus-next-action-1440.png");

  await clickSel(".focus-next-action-do");
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Todo'`), 4000);
  const todoModal = await app.evaluate(`document.querySelector('.modal-card')?.innerText || ''`);
  ok(/Resolve blocked dependency/.test(todoModal) && /blocked/i.test(todoModal), "Do it on blocked todo opens the Todo modal");
  await closeModal();

  // 3. Cycle alternates: in_progress (composer prompt), pending, inbox (Inbox modal highlight).
  await clickSel(".focus-next-action-next");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-coach')?.dataset.kind === 'in_progress_todo'`), 3000);
  const inProgress = await nextActionInfo();
  ok(inProgress.title === "Continue: Wire live task statuses" && inProgress.count === "2/4", "Next cycles to in-progress todo: " + inProgress.title);
  await clickSel(".focus-next-action-do");
  await waitFor(() => app.evaluate(`(document.querySelector('.composer-input')?.value || '').includes('Continue the in-progress task "Wire live task statuses"')`), 3000);
  const composerText = await app.evaluate(`document.querySelector('.composer-input')?.value || ''`);
  ok(composerText.includes("Pick up where you left off and report what remains."), "Do it on in-progress todo patches the composer prompt");
  await setInput(".composer-input", "");

  await clickSel(".focus-next-action-next");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-coach')?.dataset.kind === 'pending_todo'`), 3000);
  const pending = await nextActionInfo();
  ok(pending.title === "Next task: Ship polished release" && pending.count === "3/4", "Next cycles to pending todo: " + pending.title);

  await clickSel(".focus-next-action-next");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-coach')?.dataset.kind === 'inbox_task'`), 3000);
  const inboxAction = await nextActionInfo();
  ok(inboxAction.title === "Inbox task: Release notes" && inboxAction.actionKind === "open_inbox" && inboxAction.count === "4/4", "Next cycles to Inbox task: " + inboxAction.title);
  await clickSel(".focus-next-action-do");
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Inbox'`), 4000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.inbox-item[data-id="ibx_focusqa1"].is-highlighted'))`), 5000);
  const inboxModal = await app.evaluate(`(() => {
    const item = document.querySelector('.inbox-item[data-id="ibx_focusqa1"]');
    return { title: item?.querySelector('.inbox-item-title')?.textContent?.trim() || '', text: item?.querySelector('.inbox-item-text')?.textContent?.trim() || '', highlighted: item?.classList.contains('is-highlighted') };
  })()`);
  ok(inboxModal.highlighted && inboxModal.title === "Release notes" && /Write release notes for v0\.5\.0/.test(inboxModal.text), "Do it on Inbox task opens Inbox modal with the item highlighted");
  await closeModal();

  // 4. More Menu + Spotlight expose localized Focus Coach / Start focus actions.
  await clickSel(".topbar-more-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.dropdown-menu'))`), 3000);
  await waitFor(() => app.evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].some((el) => /Focus Coach/.test(el.textContent || ''))`), 3000);
  const moreItems = await app.evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim())`);
  ok(moreItems.some((item) => item === "Focus Coach") && moreItems.some((item) => item === "Start focus"), "More Menu lists Focus Coach and Start focus");
  await app.evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === 'Focus Coach')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Focus session'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-start-card'))`), 4000);
  await closeModal();
  const spotlightTitles = await openFocusFromSpotlight("focus");
  ok(spotlightTitles.includes("Focus Coach") && spotlightTitles.includes("Start focus session"), "Spotlight shows Focus Coach and Start focus session actions: " + spotlightTitles.join(" | "));
  ok(spotlightTitles.every((title) => title && !/spotlight\.|focus\./.test(title)), "Spotlight titles are localized labels, not raw keys");

  // 5. Focus session start: presets/label, timer counts down, transient dimming keeps focusMode off.
  const idlePanel = await app.evaluate(`(() => {
    const panel = document.querySelector('.focus-panel');
    return {
      phase: panel?.dataset.phase,
      cards: panel?.querySelectorAll('.focus-duration-chip').length || 0,
      activePreset: panel?.querySelector('.focus-duration-chip.is-active')?.dataset.minutes || '',
      startLabel: panel?.querySelector('.focus-start-btn')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      stats: panel?.querySelectorAll('.focus-stat').length || 0,
      breakHint: panel?.querySelector('.focus-start-hint')?.textContent?.trim() || '',
    };
  })()`);
  ok(idlePanel.phase === "idle" && idlePanel.cards === 4 && idlePanel.activePreset === "25" && /Start focus/.test(idlePanel.startLabel), "Focus modal idle state has 4 presets (default 25) and Start focus");
  ok(idlePanel.stats === 5 && /5 min break/.test(idlePanel.breakHint), "idle focus modal shows 5 stats and 5 min break hint");
  await clickSel('.focus-duration-chip[data-minutes="15"]');
  await setInput(".focus-label-input", "Deep work QA");
  ok(await app.evaluate(`document.querySelector('.focus-duration-chip[data-minutes="15"]')?.getAttribute('aria-pressed') === 'true'`), "duration chip selection updates aria-pressed");
  await clickSel(".focus-start-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-active[data-phase="focus"]'))`), 5000);
  await sleep(180);
  const t0 = await timerInfo();
  ok(/^1[45]:\d{2}$/.test(t0.text) && t0.phase === "focus" && t0.dirAttr === "ltr", "active focus timer starts near 15:00 with dir=ltr: " + JSON.stringify(t0));
  ok(await app.evaluate(`document.querySelector('.focus-active-label')?.textContent?.trim() === 'Deep work QA' && document.querySelector('.focus-phase-badge')?.textContent?.includes('Focus')`), "active session shows label and Focus phase badge");
  await sleep(1350);
  const t1 = await timerInfo();
  ok(t1.remaining < t0.remaining && t1.text !== t0.text, `timer counts down (${t0.text} -> ${t1.text}, ${t0.remaining} -> ${t1.remaining})`);
  const running = await app.evaluate(`(() => {
    const appEl = document.querySelector('.app');
    const sidebar = document.querySelector('.sidebar');
    const hud = document.querySelector('.focus-hud[data-variant="topbar"]');
    return {
      focusSession: appEl?.dataset.focusSession,
      focusMode: appEl?.dataset.focusMode,
      sidebarOpacity: sidebar ? Number(getComputedStyle(sidebar).opacity) : 1,
      hudPhase: hud?.dataset.phase,
      hudTime: hud?.querySelector('.focus-hud-time')?.textContent?.trim() || '',
      hudLabel: hud?.querySelector('.focus-hud-label')?.textContent?.trim() || '',
      coachPresent: Boolean(document.querySelector('.focus-coach')),
      statSessions: document.querySelector('.focus-stat[data-stat="today-sessions"] .focus-stat-value')?.textContent?.trim() || '',
    };
  })()`);
  ok(running.focusSession === "true" && running.focusMode === "off", "transient focus-session flag is set while saved focusMode stays off");
  ok(running.sidebarOpacity < 1, "active focus session dims chrome transiently (opacity=" + running.sidebarOpacity + ")");
  ok(running.hudPhase === "focus" && /^1[45]:\d{2}$/.test(running.hudTime) && running.hudLabel === "Deep work QA", "TopBar Focus HUD shows phase, countdown and label: " + JSON.stringify(running));
  ok(running.coachPresent === false, "Next Action strip stays quiet while a focus session is active");
  await clearToasts();
  await shot("focus-session-1440.png");

  // 6. RTL sanity: modal follows RTL while timer/HUD stay LTR, no overflow.
  await app.evaluate(`(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; })()`);
  await sleep(260);
  const rtl = await app.evaluate(`(() => {
    const panel = document.querySelector('.focus-panel');
    const timer = document.querySelector('.focus-timer');
    const hudTime = document.querySelector('.focus-hud-time');
    return {
      panelDir: panel ? getComputedStyle(panel).direction : '',
      timerDir: timer ? getComputedStyle(timer).direction : '',
      timerAttr: timer?.getAttribute('dir') || '',
      hudDir: hudTime ? getComputedStyle(hudTime).direction : '',
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : -1,
    };
  })()`);
  ok(rtl.panelDir === "rtl", "focus modal follows RTL layout direction");
  ok(rtl.timerDir === "ltr" && rtl.timerAttr === "ltr" && rtl.hudDir === "ltr", "focus timer and HUD timer remain LTR in RTL: " + JSON.stringify(rtl));
  ok(rtl.docOverflow <= 0 && rtl.panelOverflow <= 1, "no horizontal overflow in RTL focus modal: " + JSON.stringify(rtl));
  await app.evaluate(`(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; })()`);
  await sleep(160);

  // 7. Active session persists + Settings HUD; close/reopen modal via TopBar HUD.
  const diskActive = await waitDisk(() => diskFocus().active?.label === "Deep work QA");
  ok(diskActive, "active focus session persisted to focus-sessions.json");
  ok(modeOf(focusFile) === 0o600 && dirModeOf(configRoot) === 0o700 && readdirSync(configRoot).every((name) => !name.endsWith(".tmp")), "focus store uses 0600 file, 0700 dir and atomic writes");
  const diskActiveJson = diskFocus();
  const rawActive = readFileSync(focusFile, "utf8");
  ok(diskActiveJson.version === 1 && diskActiveJson.active?.phase === "focus" && diskActiveJson.active?.plannedMinutes === 15 && diskActiveJson.active?.breakMinutes === 5, "active record stores phase/durations");
  ok(!rawActive.includes("1234567890abcdef") && !rawActive.includes("Continue the in-progress task"), "focus store contains no secrets or composer prompt bodies");

  await closeModal();
  ok(await app.evaluate(`document.querySelector('.focus-hud[data-variant="topbar"]')?.dataset.phase === 'focus'`), "TopBar HUD remains live after closing the modal");
  await openSettings();
  await clickCategory("focus");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-settings-hud .focus-hud[data-variant="settings"]')?.dataset.phase === 'focus'`), 4000);
  const settingsHud = await app.evaluate(`(() => {
    const hud = document.querySelector('.focus-settings-hud .focus-hud[data-variant="settings"]');
    return {
      phase: hud?.dataset.phase,
      time: hud?.querySelector('.focus-hud-time')?.textContent?.trim() || '',
      label: hud?.querySelector('.focus-hud-label')?.textContent?.trim() || '',
      pauseLabel: hud?.querySelector('.focus-hud-pause')?.getAttribute('aria-label') || '',
    };
  })()`);
  ok(settingsHud.phase === "focus" && /^1[45]:\d{2}$/.test(settingsHud.time) && settingsHud.label === "Deep work QA" && settingsHud.pauseLabel === "Pause", "Settings Focus pane shows the active session HUD: " + JSON.stringify(settingsHud));
  await closeModal();
  await clickSel('.focus-hud[data-variant="topbar"] .focus-hud-open');
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-active'))`), 4000);

  // 8. Pause freezes the timer, resume continues; TopBar pause mirrors state.
  await clickSel(".focus-pause-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-active.is-paused')) && Boolean(document.querySelector('.focus-paused-pill'))`), 4000);
  const paused0 = await timerInfo();
  await sleep(1250);
  const paused1 = await timerInfo();
  const hudPaused = await app.evaluate(`(() => {
    const hud = document.querySelector('.focus-hud[data-variant="topbar"]');
    return { paused: hud?.classList.contains('is-paused'), label: hud?.querySelector('.focus-hud-pause')?.getAttribute('aria-label') || '', text: hud?.querySelector('.focus-hud-time')?.textContent?.trim() || '' };
  })()`);
  ok(paused0.remaining === paused1.remaining && paused0.text === paused1.text, `paused timer stays frozen (${paused0.text} = ${paused1.text})`);
  ok(hudPaused.paused && hudPaused.label === "Resume" && hudPaused.text === paused0.text, "TopBar HUD mirrors paused state and Resume action");
  ok(await app.evaluate(`document.querySelector('.focus-pause-btn')?.textContent?.includes('Resume')`), "pause button switches to Resume");
  await clickSel(".focus-pause-btn");
  await waitFor(() => app.evaluate(`!document.querySelector('.focus-active.is-paused')`), 4000);
  await sleep(1300);
  const resumed = await timerInfo();
  ok(resumed.remaining < paused1.remaining, `resumed timer counts down again (${paused1.remaining} -> ${resumed.remaining})`);

  // 9. Finish early -> break offer, completed history row, stats, active cleared.
  await clickSel(".focus-finish-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-break-card'))`), 5000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.focus-history-row').length === 1`), 5000);
  const finished = await app.evaluate(`(() => {
    const panel = document.querySelector('.focus-panel');
    const row = document.querySelector('.focus-history-row');
    const breakCard = document.querySelector('.focus-break-card');
    const stat = (name) => document.querySelector('.focus-stat[data-stat="' + name + '"] .focus-stat-value')?.textContent?.trim() || '';
    return {
      panelPhase: panel?.dataset.phase,
      breakText: breakCard?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      breakStart: breakCard?.querySelector('.focus-break-start')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      rowStatus: row?.dataset.status,
      rowLabel: row?.querySelector('.focus-history-label')?.textContent?.trim() || '',
      rowMinutes: row?.querySelector('.focus-history-minutes')?.textContent?.trim() || '',
      rowPill: row?.querySelector('.focus-history-pill')?.textContent?.trim() || '',
      todaySessions: stat('today-sessions'),
      todayMinutes: Number(stat('today-minutes') || 0),
      weekMinutes: Number(stat('week-minutes') || 0),
      abandoned: stat('abandoned'),
      focusSession: document.querySelector('.app')?.dataset.focusSession,
      hudPresent: Boolean(document.querySelector('.focus-hud[data-variant="topbar"]')),
    };
  })()`);
  ok(finished.panelPhase === "complete" && /Focus session complete/.test(finished.breakText) && /Deep work QA/.test(finished.breakText) && /Start 5 min break/.test(finished.breakStart), "finish early offers the 5-minute break card: " + finished.breakText);
  ok(finished.rowStatus === "completed" && finished.rowLabel === "Deep work QA" && /^15 \/ \d+(\.\d+)? min$/.test(finished.rowMinutes) && finished.rowPill === "Completed", "completed history row/status/minutes render: " + JSON.stringify(finished));
  ok(finished.todaySessions === "1" && finished.abandoned === "0" && finished.todayMinutes >= 0 && finished.weekMinutes >= 0, "stats update after completion: " + JSON.stringify(finished));
  ok(finished.focusSession === "false" && finished.hudPresent === false, "finishing clears active HUD + transient dim flag");
  const diskFinished = await waitDisk(() => diskFocus().history?.length === 1 && !diskFocus().active);
  const diskFinishedJson = diskFocus();
  ok(diskFinished && diskFinishedJson.history[0].completed === true && diskFinishedJson.history[0].label === "Deep work QA" && diskFinishedJson.history[0].phase === "focus", "completed session persisted to history and active removed");

  // 10. Break start/skip and abandoned stop flow.
  await clickSel(".focus-break-start");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-active.phase-short_break'))`), 5000);
  await sleep(180);
  const break0 = await timerInfo();
  ok(break0.phase === "short_break" && /^0[45]:\d{2}$/.test(break0.text) && break0.dirAttr === "ltr", "break timer starts near 05:00: " + JSON.stringify(break0));
  ok(await app.evaluate(`document.querySelector('.focus-phase-badge')?.textContent?.includes('Break') && document.querySelector('.focus-hud[data-variant="topbar"]')?.dataset.phase === 'short_break'`), "break phase badge and HUD switch to Break");
  await sleep(1150);
  const break1 = await timerInfo();
  ok(break1.remaining < break0.remaining, `break timer counts down (${break0.text} -> ${break1.text})`);
  await clickSel(".focus-skip-break-btn");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-panel')?.dataset.phase === 'idle' && !document.querySelector('.focus-break-card')`), 4000);
  const afterBreak = await app.evaluate(`(() => ({
    rows: document.querySelectorAll('.focus-history-row').length,
    todaySessions: document.querySelector('.focus-stat[data-stat="today-sessions"] .focus-stat-value')?.textContent?.trim() || '',
    hudPresent: Boolean(document.querySelector('.focus-hud[data-variant="topbar"]')),
    active: Boolean(document.querySelector('.focus-active')),
  }))()`);
  ok(afterBreak.rows === 1 && afterBreak.todaySessions === "1" && !afterBreak.hudPresent && !afterBreak.active, "skip break returns to idle without adding history");

  await setInput(".focus-label-input", "Interrupted task");
  await clickSel(".focus-start-btn");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-active-label')?.textContent?.trim() === 'Interrupted task'`), 5000);
  ok(await app.evaluate(`document.querySelector('.app')?.dataset.focusSession === 'true'`), "second session re-enables transient focus-session flag");
  await clickSel(".focus-stop-btn");
  await waitFor(() => app.evaluate(`document.querySelector('.focus-panel')?.dataset.phase === 'idle' && !document.querySelector('.focus-active')`), 5000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.focus-history-row').length === 2`), 4000);
  const stopped = await app.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.focus-history-row')];
    const stat = (name) => document.querySelector('.focus-stat[data-stat="' + name + '"] .focus-stat-value')?.textContent?.trim() || '';
    return {
      first: { status: rows[0]?.dataset.status, label: rows[0]?.querySelector('.focus-history-label')?.textContent?.trim(), pill: rows[0]?.querySelector('.focus-history-pill')?.textContent?.trim() },
      second: { status: rows[1]?.dataset.status, label: rows[1]?.querySelector('.focus-history-label')?.textContent?.trim() },
      todaySessions: stat('today-sessions'),
      abandoned: stat('abandoned'),
      focusSession: document.querySelector('.app')?.dataset.focusSession,
      hudPresent: Boolean(document.querySelector('.focus-hud[data-variant="topbar"]')),
    };
  })()`);
  ok(stopped.first.status === "abandoned" && stopped.first.label === "Interrupted task" && stopped.first.pill === "Abandoned" && stopped.second.status === "completed", "stop records an abandoned row ahead of the completed row: " + JSON.stringify(stopped));
  ok(stopped.todaySessions === "1" && stopped.abandoned === "1", "abandoned sessions count separately from completed today sessions");
  ok(stopped.focusSession === "false" && !stopped.hudPresent, "stopping clears transient flag and TopBar HUD");
  const diskStopped = await waitDisk(() => diskFocus().history?.length === 2 && !diskFocus().active);
  ok(diskStopped && diskFocus().history[0].completed === false && diskFocus().history[0].label === "Interrupted task", "abandoned session persisted without active record");
  await clearToasts();
  await shot("focus-history-1440.png");

  // 11. History refresh/clear resets rows, stats and store.
  await clickSel(".focus-history-refresh");
  await sleep(360);
  ok(await app.evaluate(`document.querySelectorAll('.focus-history-row').length === 2`), "history refresh keeps both rows");
  await clickSel(".focus-history-clear");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-history-empty')) && document.querySelectorAll('.focus-history-row').length === 0`), 5000);
  const cleared = await app.evaluate(`(() => {
    const stat = (name) => document.querySelector('.focus-stat[data-stat="' + name + '"] .focus-stat-value')?.textContent?.trim() || '';
    return {
      empty: document.querySelector('.focus-history-empty')?.textContent?.trim() || '',
      todaySessions: stat('today-sessions'),
      abandoned: stat('abandoned'),
      clearDisabled: Boolean(document.querySelector('.focus-history-clear')?.disabled),
    };
  })()`);
  ok(cleared.empty === "No focus sessions yet." && cleared.todaySessions === "0" && cleared.abandoned === "0" && cleared.clearDisabled, "clear history empties rows/stats and disables clear: " + JSON.stringify(cleared));
  const diskCleared = await waitDisk(() => Array.isArray(diskFocus().history) && diskFocus().history.length === 0 && !diskFocus().active);
  ok(diskCleared && modeOf(focusFile) === 0o600 && !readFileSync(focusFile, "utf8").includes("1234567890abcdef"), "cleared focus store stays 0600 and secret-free");
  await closeModal();

  // 12. Settings Next Action toggles persist to prefs and hide/show the strip; active HUD idle state.
  await waitFor(() => app.evaluate(`document.querySelector('.focus-coach')?.dataset.kind === 'blocked_todo'`), 5000);
  await openSettings();
  await clickCategory("focus");
  const focusSettings = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-focus');
    const next = pane?.querySelector('[data-settings-section="next-action"]');
    const hud = next?.querySelector('.focus-settings-hud .focus-hud[data-variant="settings"]');
    return {
      planned: Boolean(next?.classList.contains('settings-planned')),
      nextPressed: next?.querySelector('[data-focus-next-action-toggle]')?.getAttribute('aria-pressed'),
      busyPressed: next?.querySelector('[data-focus-busy-toggle]')?.getAttribute('aria-pressed'),
      idleHud: hud?.classList.contains('is-idle') && /No active session/.test(hud?.textContent || ''),
      openCoach: next?.querySelector('.focus-settings-open')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      focusModeOff: pane?.querySelector('[data-focus-mode-option="off"]')?.getAttribute('aria-pressed'),
    };
  })()`);
  ok(!focusSettings.planned && focusSettings.nextPressed === "true" && focusSettings.busyPressed === "false", "Settings Next Action defaults are on/off and not a planned shell");
  ok(focusSettings.idleHud && /Open Focus Coach/.test(focusSettings.openCoach) && focusSettings.focusModeOff === "true", "Settings shows idle session HUD, Open Focus Coach and saved focusMode off");
  await clickSel("[data-focus-next-action-toggle]");
  await waitFor(() => app.evaluate(`document.querySelector('[data-focus-next-action-toggle]')?.getAttribute('aria-pressed') === 'false'`), 3000);
  const nextOffDisk = await waitDisk(() => {
    const prefs = readJson(prefsFile);
    return prefs?.ui?.focusNextAction === false;
  });
  ok(nextOffDisk, "Show Next Action toggle persists ui.focusNextAction=false");
  await closeModal();
  await sleep(260);
  ok(await app.evaluate(`!document.querySelector('.focus-coach')`), "disabling Next Action hides the composer strip");
  await openSettings();
  await clickCategory("focus");
  await clickSel("[data-focus-next-action-toggle]");
  await waitFor(() => app.evaluate(`document.querySelector('[data-focus-next-action-toggle]')?.getAttribute('aria-pressed') === 'true'`), 3000);
  await waitDisk(() => readJson(prefsFile)?.ui?.focusNextAction === true);
  await clickSel("[data-focus-busy-toggle]");
  await waitFor(() => app.evaluate(`document.querySelector('[data-focus-busy-toggle]')?.getAttribute('aria-pressed') === 'true'`), 3000);
  ok(await waitDisk(() => readJson(prefsFile)?.ui?.focusSuggestBusy === true), "busy suggestions toggle persists ui.focusSuggestBusy=true");
  await clickSel("[data-focus-busy-toggle]");
  await waitFor(() => app.evaluate(`document.querySelector('[data-focus-busy-toggle]')?.getAttribute('aria-pressed') === 'false'`), 3000);
  ok(await waitDisk(() => readJson(prefsFile)?.ui?.focusSuggestBusy === false), "busy suggestions toggle restores false");
  const prefsUi = readJson(prefsFile).ui || {};
  ok(prefsUi.focusNextAction === true && prefsUi.focusSuggestBusy === false && prefsUi.focusMode === "off", "prefs keep Next Action on, busy off and focusMode untouched: " + JSON.stringify({ focusNextAction: prefsUi.focusNextAction, focusSuggestBusy: prefsUi.focusSuggestBusy, focusMode: prefsUi.focusMode }));
  await clickSel(".focus-settings-open");
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Focus session'`), 4000);
  await closeModal();
  await waitFor(() => app.evaluate(`document.querySelector('.focus-coach')?.dataset.kind === 'blocked_todo'`), 4000);

  // 13. 1024x600 fit: strip and focus modal fit with no horizontal overflow and internal scroll.
  await metrics(1024, 600);
  await sleep(340);
  const strip1024 = await nextActionInfo();
  const stripMetrics = await app.evaluate(`(() => ({
    docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    bodyOverflow: document.body.scrollWidth - window.innerWidth,
    buttonsInside: [...document.querySelectorAll('.focus-next-action-actions button')].every((btn) => {
      const b = btn.getBoundingClientRect();
      const c = document.querySelector('.focus-next-action').getBoundingClientRect();
      return b.left >= c.left - 1 && b.right <= c.right + 1;
    }),
  }))()`);
  ok(strip1024 && strip1024.left >= -1 && strip1024.right <= 1025 && strip1024.overflow <= 1 && stripMetrics.docOverflow <= 0 && stripMetrics.bodyOverflow <= 0 && stripMetrics.buttonsInside, "Next Action strip fits 1024x600: " + JSON.stringify(stripMetrics));

  const titles1024 = await openFocusFromSpotlight("focus");
  ok(titles1024.length > 0, "Spotlight opens Focus Coach at 1024x600");
  await sleep(240);
  const fit1024 = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card');
    const panel = document.querySelector('.focus-panel');
    const startCard = document.querySelector('.focus-start-card');
    const stats = document.querySelector('.focus-stats');
    const history = document.querySelector('.focus-history');
    const rect = (el) => (el ? el.getBoundingClientRect() : null);
    const c = rect(card);
    const p = rect(panel);
    const s = rect(startCard);
    const st = rect(stats);
    const h = rect(history);
    return {
      card: c ? { left: c.left, top: c.top, right: c.right, bottom: c.bottom } : null,
      panelOverflowX: panel ? panel.scrollWidth - panel.clientWidth : -1,
      panelScrollable: panel ? panel.scrollHeight > panel.clientHeight + 8 : false,
      startInside: Boolean(s && p && s.left >= p.left - 1 && s.right <= p.right + 1),
      statsInside: Boolean(st && p && st.left >= p.left - 1 && st.right <= p.right + 1),
      historyInside: Boolean(h && p && h.left >= p.left - 1 && h.right <= p.right + 1),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(fit1024.card && fit1024.card.left >= -1 && fit1024.card.top >= -1 && fit1024.card.right <= 1025 && fit1024.card.bottom <= 601, "focus modal stays inside 1024x600 viewport: " + JSON.stringify(fit1024.card));
  ok(fit1024.docOverflow <= 0 && fit1024.bodyOverflow <= 0 && fit1024.panelOverflowX <= 1 && fit1024.startInside && fit1024.statsInside && fit1024.historyInside, "focus panel/cards have no horizontal overflow at 1024x600: " + JSON.stringify(fit1024));
  ok(fit1024.panelScrollable, "focus panel scrolls vertically inside the modal at 1024x600");
  await clearToasts();
  await shot("focus-1024.png");
  await closeModal();
  await metrics(1440, 920);
  await sleep(300);

  // 14. Forest Terminal recolor via theme variables for strip and focus modal card.
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-coach .focus-next-action'))`), 4000);
  await clickSel(".topbar-more-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.dropdown-menu'))`), 3000);
  await app.evaluate(`[...document.querySelectorAll('.dropdown-menu .menu-item')].find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === 'Focus Coach')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.focus-panel'))`), 4000);
  await sleep(180);
  const readStyles = () =>
    app.evaluate(`(() => {
      const strip = document.querySelector('.focus-next-action');
      const startCard = document.querySelector('.focus-start-card');
      const history = document.querySelector('.focus-history');
      const timer = document.querySelector('.focus-timer');
      return {
        stripBg: strip ? getComputedStyle(strip).backgroundColor : '',
        stripBorder: strip ? getComputedStyle(strip).borderColor : '',
        startBg: startCard ? getComputedStyle(startCard).backgroundColor : '',
        startBorder: startCard ? getComputedStyle(startCard).borderColor : '',
        historyBg: history ? getComputedStyle(history).backgroundColor : '',
        titleColor: startCard?.querySelector('.focus-section-title') ? getComputedStyle(startCard.querySelector('.focus-section-title')).color : '',
        stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
      };
    })()`);
  const nocturne = await readStyles();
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
  const forest = await readStyles();
  ok(forest.stage === forestTheme.bg, "Forest Terminal --stage active with Focus Coach open");
  ok(forest.stripBg !== nocturne.stripBg && forest.stripBorder !== nocturne.stripBorder, `Next Action strip recolors under Forest Terminal (${nocturne.stripBg} -> ${forest.stripBg})`);
  ok(forest.startBg !== nocturne.startBg && forest.startBorder !== nocturne.startBorder && forest.historyBg !== nocturne.historyBg, `focus modal cards recolor under Forest Terminal (${nocturne.startBg} -> ${forest.startBg})`);
  await clearToasts();
  await shot("focus-forest-terminal-1440.png");
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(180);
  await closeModal();

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during Focus Coach flow: " + JSON.stringify(badConsole.slice(0, 3)));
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
