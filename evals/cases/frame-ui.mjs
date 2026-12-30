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

const { ok, finish } = createReporter("frame-ui");
const temp = makeTempEnv("pi-nook-frame-");
const logs = [];
let mock;
let app;

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "FRAME_OK", { delayMs: 15 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  const todoItems = [
    { id: 1, title: "Design frame slice", details: "FRAME_SECRET_ONE", status: "done", report: "FRAME_REPORT_ONE" },
    { id: 2, title: "Wire truthful navigation", details: "FRAME_SECRET_TWO", status: "in_progress", report: "FRAME_REPORT_TWO" },
    { id: 3, title: "Resolve modal blocker", details: "FRAME_SECRET_THREE", status: "blocked", report: "FRAME_REPORT_THREE" },
  ];
  const now = 1767225600000;
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "77777777-7777-4777-8777-777777777777",
    prefix: "2026-02-07T00-00-00-000Z",
    turns: [{ text: "Frame session", replyText: "Frame greeting" }],
    extraLines: [
      {
        type: "custom",
        id: "e5",
        parentId: "e4",
        timestamp: "2026-02-07T00:00:05.000Z",
        customType: "plan-mode",
        data: {
          active: false,
          mode: "build",
          plan: "# Implementation plan\n\n1. Build the frame\n2. Verify the frame",
          title: "Implementation plan",
          updatedAt: now + 5000,
        },
      },
      {
        type: "message",
        id: "e6",
        parentId: "e5",
        timestamp: "2026-02-07T00:00:06.000Z",
        message: {
          role: "toolResult",
          toolCallId: "call_frame_todo",
          toolName: "todo",
          content: [{ type: "text", text: "Todo list set" }],
          details: { items: todoItems },
          isError: false,
          timestamp: now + 6000,
        },
      },
    ],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({ env: temp.env, cdpPort: EVAL_CDP_PORT, logBuffer: logs });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.session-strip-plan'))`), 15000);
  await sleep(500);

  const frame = await app.evaluate(`(() => {
    const strip = document.querySelector('.todo-strip');
    const plan = strip?.querySelector('.session-strip-plan');
    return {
      titlebarWorkspace: document.querySelectorAll('.titlebar-workspace').length,
      titlebarSession: (document.querySelector('.titlebar-session')?.textContent || '').trim(),
      topbarWorkspace: (document.querySelector('.topbar-workspace')?.textContent || '').trim(),
      planText: (plan?.textContent || '').trim(),
      planMeta: (strip?.querySelector('.session-strip-plan-meta')?.textContent || '').trim(),
      tasksCount: (strip?.querySelector('.todo-strip-count')?.textContent || '').trim(),
      current: (strip?.querySelector('.session-strip-current-title')?.textContent || '').trim(),
      blocked: (strip?.querySelector('.session-strip-attention:not(.is-decision)')?.textContent || '').trim(),
      text: strip?.textContent || '',
    };
  })()`);
  console.log("FRAME", JSON.stringify(frame));
  ok(frame.titlebarWorkspace === 0, "titlebar no longer duplicates workspace");
  ok(frame.titlebarSession === "Frame session", "titlebar keeps the session title: " + JSON.stringify(frame.titlebarSession));
  ok(frame.topbarWorkspace.includes(temp.workspace.split("/").pop()), "topbar still shows workspace");
  ok(frame.planText.includes("Plan") && frame.planText.includes("Implementation plan"), "session strip shows active plan title");
  ok(frame.planMeta === "2 steps", "session strip shows plan step count");
  ok(frame.tasksCount === "1/3", "session strip keeps task progress");
  ok(frame.current === "Wire truthful navigation", "session strip shows current in-progress step");
  ok(frame.blocked.includes("Blocked") && frame.blocked.includes("1"), "session strip shows blocked attention");
  ok(!frame.text.includes("FRAME_SECRET_") && !frame.text.includes("FRAME_REPORT_"), "session strip stays compact without details/reports");
  await app.screenshot(artifactPath("frame-session-strip.png"));

  await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const narrow = await app.evaluate(`(() => {
    const strip = document.querySelector('.todo-strip');
    const head = document.querySelector('.todo-strip-head');
    return {
      overflow: strip ? strip.scrollWidth - strip.clientWidth : 999,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      headHeight: head?.getBoundingClientRect().height || 0,
      planVisible: Boolean(strip?.querySelector('.session-strip-plan')),
      blockedVisible: Boolean(strip?.querySelector('.session-strip-attention')),
    };
  })()`);
  console.log("NARROW", JSON.stringify(narrow));
  ok(narrow.overflow <= 1 && narrow.docOverflow <= 1, "1024: session strip with plan + tasks + attention has no horizontal overflow");
  ok(narrow.headHeight <= 48, "1024: session strip header stays one compact row");
  ok(narrow.planVisible && narrow.blockedVisible, "1024: plan and attention stay visible");
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await sleep(250);

  // Plan chip opens the Plan modal; blocked attention opens Todo.
  await app.evaluate(`document.querySelector('.session-strip-plan').click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Plan'`), 4000);
  ok(true, "plan chip opens Plan modal");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 3000);
  await app.evaluate(`document.querySelector('.session-strip-attention:not(.is-decision)').click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Todo'`), 4000);
  ok(true, "blocked attention opens Todo modal");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 3000);

  // Keyboard shortcuts table is driven by the keymap and includes the new entries.
  await app.key("F1", "F1", 112);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-title'))`), 4000);
  await app.evaluate(`(() => {
    const input = document.querySelector('.modal-search input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'keyboard shortcuts');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(120);
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Keyboard shortcuts'`), 5000);
  const shortcutRows = await app.evaluate(`[...document.querySelectorAll('.shortcut-row')].map((row) => ({
    keys: row.querySelector('.shortcut-keys')?.textContent || '',
    action: row.querySelector('.shortcut-action')?.textContent || '',
  }))`);
  ok(shortcutRows.some((row) => row.keys === "Ctrl/Cmd + 6" && row.action.includes("Rewind")), "shortcut modal lists Ctrl+6 Rewind");
  ok(shortcutRows.some((row) => row.keys === "Ctrl/Cmd + Shift + F" && row.action.includes("Recall")), "shortcut modal lists Recall");
  ok(shortcutRows.some((row) => row.keys === "Ctrl/Cmd + Shift + B" && row.action.includes("browser")), "shortcut modal lists browser toggle");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 3000);

  // Settings -> MCP back-stack, focus trap, ARIA labelling and focus restore.
  await app.evaluate(`document.querySelector('.topbar-more-btn').focus()`);
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: ",", code: "Comma", modifiers: 2, windowsVirtualKeyCode: 188, nativeVirtualKeyCode: 188 });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: ",", code: "Comma", modifiers: 2, windowsVirtualKeyCode: 188, nativeVirtualKeyCode: 188 });
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 4000);

  const modalContract = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card[role="dialog"]');
    const labelId = card?.getAttribute('aria-labelledby') || '';
    const title = card?.querySelector('.modal-title')?.id || '';
    const inside = Boolean(card && card.contains(document.activeElement));
    const nodes = card
      ? [...card.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter((el) => el.getClientRects().length > 0)
      : [];
    nodes[nodes.length - 1]?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const wrappedForward = document.activeElement === nodes[0];
    nodes[0]?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    const wrappedBackward = document.activeElement === nodes[nodes.length - 1];
    return { labelId, title, inside, focusable: nodes.length, wrappedForward, wrappedBackward };
  })()`);
  console.log("MODAL_CONTRACT", JSON.stringify(modalContract));
  ok(modalContract.labelId && modalContract.labelId === modalContract.title, "modal uses aria-labelledby pointing at title");
  ok(modalContract.inside, "modal moves focus inside on open");
  ok(modalContract.focusable > 2 && modalContract.wrappedForward && modalContract.wrappedBackward, "Tab focus is trapped inside the modal");
  await app.screenshot(artifactPath("frame-modal-settings.png"));

  // Settings -> Open MCP pushes onto the modal back-stack.
  const openedMcp = await app.evaluate(`(() => {
    const button = [...document.querySelectorAll('.modal-card button')].find((el) => (el.textContent || '').includes('Open MCP'));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  ok(openedMcp, "Settings exposes Open MCP");
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'MCP servers'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 3000);
  ok(true, "nested modal shows Back button");
  await app.evaluate(`document.querySelector('.modal-back-btn').click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 5000);
  ok(true, "Back returns to Settings");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 3000);
  await sleep(120);
  const restored = await app.evaluate(`document.activeElement?.classList.contains('topbar-more-btn') || false`);
  ok(restored, "closing the modal restores focus to the opener");

  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "no renderer errors: " + JSON.stringify(errors.slice(0, 3)));
} catch (error) {
  console.error("TEST_ERROR", error);
  console.error(logs.join("").slice(-1600));
  ok(false, "unexpected error: " + (error?.message || error));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.close();
  } catch {}
  finish();
}
