import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sendPrompt,
  sleep,
  startMockProvider,
  typeIntoComposer,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

const { ok, finish } = createReporter("sidebar-working");
const temp = makeTempEnv("pi-nook-sidebar-");
const logs = [];
let mock;
let app;

try {
  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    if (/SLOW/.test(record.lastUserText)) {
      helpers.sendText(res, payload, `SLOW_DONE_${record.index}`, { delayMs: 2400 });
    } else {
      helpers.sendText(res, payload, `FAST_DONE_${record.index}`, { delayMs: 20 });
    }
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  const active = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "88888888-8888-4888-8888-888888888888",
    prefix: "2026-02-06T00-00-00-000Z",
    turns: [{ text: "Working session prompt", replyText: "Working session initial reply" }],
  });
  const other = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-06T00-00-01-000Z",
    turns: [{ text: "Other session prompt", replyText: "Other session reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: active.file, workspace: temp.workspace });

  app = await launchElectron({ env: temp.env, cdpPort: EVAL_CDP_PORT, logBuffer: logs });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitFor(
    () => app.evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && Boolean(document.querySelector('.session-item-wrap.is-active')); })()`),
    30000,
  );
  await sleep(500);

  const initial = await app.evaluate(`(() => {
    const active = document.querySelector('.session-item-wrap.is-active');
    return {
      title: active?.querySelector('.session-item-title')?.textContent || '',
      sessions: document.querySelectorAll('.session-item-wrap').length,
      working: document.querySelectorAll('.session-item-wrap.is-working').length,
    };
  })()`);
  ok(initial.sessions === 2, "sidebar lists both sessions");
  ok(initial.working === 0, "no working session at idle");

  // Clearing the sidebar search must keep keyboard focus on the search input (not body).
  const searchSeeded = await app.evaluate(`(() => {
    const input = document.querySelector('.sidebar-search input');
    if (!input) return false;
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, 'Working');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.sidebar-search .search-clear'))`), 3000, 60);
  const searchClear = await app.evaluate(`(() => {
    const input = document.querySelector('.sidebar-search input');
    const clear = document.querySelector('.sidebar-search .search-clear');
    if (!input || !clear) return { clicked: false };
    clear.focus();
    clear.click();
    return { clicked: true };
  })()`);
  const searchFocus = await waitFor(
    () =>
      app.evaluate(`(() => {
        const input = document.querySelector('.sidebar-search input');
        return input && input.value === '' ? { focused: document.activeElement === input, value: input.value } : null;
      })()`),
    2000,
    50,
  ).catch(() => null);
  ok(searchSeeded && searchClear.clicked && searchFocus?.focused, "clearing sidebar search returns focus to the search input: " + JSON.stringify(searchFocus));
  await waitFor(() => app.evaluate(`document.querySelectorAll('.session-item-wrap').length === 2`), 2000, 50).catch(() => {});

  await typeIntoComposer(app, "SLOW working check");
  await app.evaluate(`document.querySelector('.composer-send-btn')?.click()`);
  const working = await waitFor(
    () => app.evaluate(`(() => {
      const active = document.querySelector('.session-item-wrap.is-active');
      const busy = active?.classList.contains('is-working');
      if (!busy) return null;
      return {
        busy,
        tag: active?.querySelector('.session-working-tag')?.textContent?.trim() || '',
        sessionLogos: active?.querySelectorAll('.logo-mark').length || 0,
        sidebarLogos: document.querySelectorAll('.sidebar .logo-mark').length || 0,
        status: document.querySelector('.titlebar-status')?.textContent || '',
        statusLogos: document.querySelectorAll('.titlebar-status .logo-mark').length || 0,
        busyDot: Boolean(document.querySelector('.titlebar-status.is-busy .status-dot')),
        brandLogos: document.querySelectorAll('.titlebar-brand .logo-mark').length || 0,
      };
    })()`),
    15000,
  );
  ok(working.busy && working.tag.includes("Working"), "active session shows Working badge");
  ok(working.sessionLogos === 0, "working session item has no LogoMark");
  ok(working.sidebarLogos === 0, "sidebar working indicators have no LogoMark");
  ok(working.status.includes("Working") && working.statusLogos === 0 && working.busyDot, "Working pill has status dot and no LogoMark");
  ok(working.brandLogos === 1, "titlebar brand keeps the LogoMark");

  // Switch to the other chat while the first run continues in the background.
  const switched = await app.evaluate(`(async () => {
    const active = document.querySelector('.session-item-wrap.is-active');
    const target = [...document.querySelectorAll('.session-item-wrap')].find((el) => el !== active);
    const title = target?.querySelector('.session-item-title')?.textContent || '';
    target?.querySelector('.session-item')?.click();
    for (let i = 0; i < 300; i++) {
      await new Promise((r) => setTimeout(r, 30));
      const status = document.querySelector('.titlebar-status')?.textContent || '';
      if (status.includes('Ready')) break;
    }
    await new Promise((r) => setTimeout(r, 200));
    const items = [...document.querySelectorAll('.session-item-wrap')];
    const workingItems = items.filter((el) => el.classList.contains('is-working'));
    const activeNow = document.querySelector('.session-item-wrap.is-active');
    return {
      targetTitle: title,
      activeTitle: activeNow?.querySelector('.session-item-title')?.textContent || '',
      workingTitles: workingItems.map((el) => el.querySelector('.session-item-title')?.textContent || ''),
      backgroundLogos: workingItems.reduce((sum, el) => sum + el.querySelectorAll('.logo-mark').length, 0),
      sidebarLogos: document.querySelectorAll('.sidebar .logo-mark').length || 0,
    };
  })()`);
  ok(switched.activeTitle === switched.targetTitle, "switch to the other chat while first is working");
  ok(switched.workingTitles.length >= 1 && !switched.workingTitles.includes(switched.targetTitle), "background chat keeps its Working state: " + JSON.stringify(switched.workingTitles));
  ok(switched.backgroundLogos === 0 && switched.sidebarLogos === 0, "background working chat has no LogoMark in the sidebar");
  await app.screenshot(artifactPath("sidebar-working.png"));

  // Wait for the background run to finish and for the working badge to clear.
  await waitFor(() => mock.requests.length >= 1, 15000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.session-item-wrap.is-working').length === 0`), 15000);
  const cleared = await app.evaluate(`document.querySelectorAll('.session-item-wrap.is-working').length === 0`);
  ok(cleared, "Working badge clears after background run settles");
  ok(mock.requests.length === 1, "only the active workspace prompt triggered one run");

  // Switch back and confirm the background reply landed.
  const back = await app.evaluate(`(async () => {
    const target = [...document.querySelectorAll('.session-item-wrap')].find((el) => (el.querySelector('.session-item-title')?.textContent || '').includes('Working session'));
    target?.querySelector('.session-item')?.click();
    for (let i = 0; i < 300; i++) {
      await new Promise((r) => setTimeout(r, 30));
      const status = document.querySelector('.titlebar-status')?.textContent || '';
      if (status.includes('Ready') && (document.querySelector('.thread')?.textContent || '').includes('SLOW_DONE_1')) break;
    }
    return { thread: document.querySelector('.thread')?.textContent || '' };
  })()`);
  ok(back.thread.includes("SLOW_DONE_1"), "background reply is present after switching back");
  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "console errors 0: " + JSON.stringify(errors.slice(0, 3)));
} catch (error) {
  ok(false, "unexpected error: " + (error?.stack || error));
} finally {
  try { await app?.stop(); } catch {}
  try { await mock?.close(); } catch {}
  temp.cleanup();
}
if (finish("SIDEBAR_WORKING_OK")) process.exit(0);
process.exit(1);
