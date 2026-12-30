import {
  EVAL_CDP_PORT,
  artifactPath,
  connectCdp,
  createReporter,
  launchElectron,
  sendPrompt,
  sleep,
  startMockProvider,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
  makeTempEnv,
} from "../lib/index.mjs";

const { ok, finish } = createReporter("speed-context");
const temp = makeTempEnv("pi-nook-speed-");
const logs = [];
let mock;
let app;

try {
  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    helpers.sendText(res, payload, `SPEED_REPLY_${record.index}`, { delayMs: 20 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  const sessionA = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "66666666-6666-4666-8666-666666666666",
    prefix: "2026-02-04T00-00-00-000Z",
    turns: [
      { text: "First session prompt", replyText: "First session answer" },
      { text: "Second prompt in long chat", replyText: "Second answer in long chat" },
      { text: "Third prompt", replyText: "Third answer" },
    ],
  });
  const sessionB = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "77777777-7777-4777-8777-777777777777",
    prefix: "2026-02-05T00-00-00-000Z",
    turns: [{ text: "Other session prompt", replyText: "Other session answer" }],
    extraLines: [
      { type: "session_info", id: "info-b", parentId: "e4", timestamp: "2026-02-05T00:00:01.000Z", name: "Other session" },
    ],
  });
  writePrefs(temp.xdg, { sessionPath: sessionA.file, workspace: temp.workspace });

  app = await launchElectron({ env: temp.env, cdpPort: EVAL_CDP_PORT, logBuffer: logs });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitFor(
    () => app.evaluate(`(() => { const st = document.querySelector('.titlebar-status')?.textContent || ''; return st.includes('Ready') && (document.querySelector('.composer-chip-model')?.textContent || '').includes('mock-model'); })()`),
    30000,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.message-assistant'))`), 12000);
  await sleep(500);

  const splashGone = await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => false);
  ok(Boolean(splashGone), "boot splash removed after app ready");

  const listTiming = await app.evaluate(`(async () => {
    const t = performance.now();
    const first = await window.piDesktop.sessions.list();
    const mid = performance.now();
    const second = await window.piDesktop.sessions.list();
    return { ms1: Math.round(mid - t), ms2: Math.round(performance.now() - mid), count: first.length, count2: second.length };
  })()`);
  ok(listTiming.count === 2 && listTiming.count2 === 2, "sessions.list returns both fixtures");
  ok(listTiming.ms1 < 2500 && listTiming.ms2 < 2500, `sessions.list stays fast (${listTiming.ms1}/${listTiming.ms2}ms)`);

  const ring = await app.evaluate(`(() => {
    const el = document.querySelector('.context-ring');
    const btn = document.querySelector('.context-ring-btn');
    return { text: el?.innerText.trim() || '', title: el?.getAttribute('title') || '', hasBtn: Boolean(btn) };
  })()`);
  ok(ring.text.length > 0, "context ring shows usage: " + ring.text);
  ok(ring.hasBtn, "context ring opens the Context modal");

  const ctxModal = await app.evaluate(`(async () => {
    document.querySelector('.context-ring-btn')?.click();
    await new Promise((r) => setTimeout(r, 160));
    const card = document.querySelector('.modal-card');
    const text = card?.innerText.replace(/\\s+/g, ' ').trim() || '';
    const head = card?.querySelector('.context-usage-head')?.textContent?.trim() || '';
    const hasCompaction = Boolean(card?.querySelector('.compaction-bar, .compaction-section, input[type="range"]'));
    card?.querySelector('.modal-close')?.click();
    return { head, text, hasCompaction };
  })()`);
  ok(ctxModal.head.length > 0 || ctxModal.text.includes('Context'), "Context modal renders usage details");
  ok(ctxModal.hasCompaction, "Context modal includes compaction controls");

  const beforeSwitch = await app.evaluate(`document.querySelector('.titlebar-session-title')?.textContent?.trim() || ''`);
  const switchTiming = await app.evaluate(`(async () => {
    const items = [...document.querySelectorAll('.session-item-wrap')];
    const target = items.find((el) => (el.querySelector('.session-item-title')?.textContent || '').includes('Other session')) || items.find((el) => !el.classList.contains('is-active'));
    const t = performance.now();
    target?.querySelector('.session-item')?.click();
    let readyMs = -1;
    for (let i = 0; i < 400; i++) {
      await new Promise((r) => setTimeout(r, 25));
      const status = document.querySelector('.titlebar-status')?.textContent || '';
      const title = document.querySelector('.titlebar-session-title')?.textContent || '';
      if (status.includes('Ready') && title.includes('Other session')) { readyMs = Math.round(performance.now() - t); break; }
    }
    return { count: items.length, readyMs, title: document.querySelector('.titlebar-session-title')?.textContent?.trim() || '', thread: document.querySelector('.thread')?.textContent || '' };
  })()`);
  ok(switchTiming.count === 2, "sidebar lists two sessions");
  ok(switchTiming.title.includes('Other session'), "switching sessions updates title: " + switchTiming.title);
  ok(switchTiming.thread.includes("Other session prompt") && switchTiming.thread.includes("Other session answer"), "switched session hydrates its messages");
  ok(switchTiming.readyMs >= 0 && switchTiming.readyMs < 5000, `session switch is fast (${switchTiming.readyMs}ms)`);

  // Send in the switched session and confirm the context ring updates live.
  await sendPrompt(app, mock, "Speed ping");
  const afterSend = await app.evaluate(`document.querySelector('.context-ring')?.innerText.trim() || ''`);
  ok(afterSend.length > 0, "context ring still shows usage after a reply: " + afterSend);
  await app.screenshot(artifactPath("speed-context.png"));
  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "console errors 0: " + JSON.stringify(errors.slice(0, 3)));
  console.log("SPEED_CONTEXT_INFO", JSON.stringify({ listTiming, ring: ring.text, switchMs: switchTiming.readyMs, beforeSwitch }));
} catch (error) {
  ok(false, "unexpected error: " + (error?.stack || error));
} finally {
  try { await app?.stop(); } catch {}
  try { await mock?.close(); } catch {}
  temp.cleanup();
}
if (finish("SPEED_CONTEXT_OK")) process.exit(0);
process.exit(1);
