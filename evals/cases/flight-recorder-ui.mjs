import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sendPrompt,
  sleep,
  startMockProvider,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("flight-recorder-ui");
const temp = makeTempEnv("pi-nook-flight-ui-");
const logs = [];
let mock;
let app;

// Static accessibility contract: Flight Recorder focus trap/layer wiring.
const flightSrc = readFileSync("src/components/FlightRecorderModal.tsx", "utf8");
ok(
  flightSrc.includes("useDialogFocus({") &&
    flightSrc.includes("containerRef: dialogRef") &&
    flightSrc.includes("isTopDialogLayer(dialogLayerRef.current)") &&
    flightSrc.includes("tabIndex={-1}"),
  "Flight Recorder wires dialog-focus layer/trap/focus-restore and keeps Escape handling",
);

async function waitForFile(file, expected, timeout = 12000) {
  await waitFor(() => {
    try {
      return readFileSync(file, "utf8") === expected;
    } catch {
      return false;
    }
  }, timeout, 100);
}

try {
  const workspace = temp.workspace;
  writeFileSync(path.join(workspace, "app.txt"), "one\n");
  writeFileSync(path.join(workspace, ".gitignore"), "ignored.log\n");
  writeFileSync(path.join(workspace, "ignored.log"), "keep-me\n");
  execFileSync("git", ["init", "-q"], { cwd: workspace });
  execFileSync("git", ["-C", workspace, "config", "user.name", "Eval"], { cwd: workspace });
  execFileSync("git", ["-C", workspace, "config", "user.email", "eval@example.com"], { cwd: workspace });
  execFileSync("git", ["-C", workspace, "add", "-A"], { cwd: workspace });
  execFileSync("git", ["-C", workspace, "commit", "-qm", "init"], { cwd: workspace });

  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    if (/RUN_FLIGHT/.test(record.lastUserText)) {
      const lastRole = record.messages[record.messages.length - 1]?.role || "";
      if (lastRole === "tool") {
        helpers.sendText(res, payload, "FLIGHT_DONE", { delayMs: 20 });
      } else {
        helpers.sendToolCall(res, payload, "write", { path: "app.txt", content: "two\n" });
      }
      return;
    }
    helpers.sendText(res, payload, "MOCK_FLIGHT");
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace,
    sessionId: "77777777-7777-4777-8777-777777777777",
    prefix: "2026-02-11T00-00-00-000Z",
    turns: [{ text: "Initial flight turn", replyText: "Initial flight reply" }],
    extraLines: [
      { type: "custom", id: "mode-f1", parentId: "e4", timestamp: "2026-02-11T00:00:10.000Z", customType: "plan-mode", data: { mode: "build", title: "Flight build" } },
      { type: "custom", id: "mode-f2", parentId: "mode-f1", timestamp: "2026-02-11T00:00:11.000Z", customType: "swarm-mode", data: { active: false } },
    ],
  });
  writePrefs(temp.xdg, { sessionPath: session.file, workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);

  // A real write tool call creates a checkpoint; Flight Recorder should join it to the tool call.
  await sendPrompt(app, mock, "RUN_FLIGHT", { settleMs: 450 });
  await waitForFile(path.join(workspace, "app.txt"), "two\n");
  await waitFor(
    () =>
      app.evaluate(`(async () => {
        const list = await window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} });
        return Array.isArray(list) && list.some((cp) => cp.toolName === "write") ? list : null;
      })()`),
    12000,
    150,
  );

  // Open Flight Recorder via Ctrl+7 and inspect the timeline.
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '7', code: 'Digit7', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.flight-modal'))`), 6000);
  const flightInfo = await waitFor(
    () =>
      app.evaluate(`(() => {
        const modal = document.querySelector('.flight-modal');
        if (!modal) return null;
        const events = [...modal.querySelectorAll('.flight-event')].map((el) => ({
          kind: el.dataset.eventKind || '',
          tool: el.dataset.eventTool || '',
          text: (el.innerText || '').replace(/\\s+/g, ' ').trim(),
          title: el.querySelector('.flight-event-title')?.textContent || '',
        }));
        if (events.length < 6) return null;
        return {
          events,
          subtitle: (modal.querySelector('.modal-subtitle')?.textContent || '').trim(),
          count: modal.querySelector('.flight-count')?.textContent || '',
          filters: [...modal.querySelectorAll('.flight-filter')].map((el) => el.textContent.trim()),
        };
      })()`),
    15000,
    150,
  );
  console.log("FLIGHT_UI_INFO", JSON.stringify({ count: flightInfo.count, kinds: [...new Set(flightInfo.events.map((e) => e.kind))], subtitle: flightInfo.subtitle.slice(0, 120) }));
  ok(flightInfo.events.some((e) => e.kind === "message" && /Initial flight turn|RUN_FLIGHT/i.test(e.text)), "timeline shows message events");
  ok(flightInfo.events.some((e) => e.kind === "tool_call" && e.tool === "write" && /app\.txt/i.test(e.text)), "timeline shows the write tool call");
  ok(flightInfo.events.some((e) => e.kind === "tool_result" && e.tool === "write"), "timeline shows the write tool result");
  ok(flightInfo.events.some((e) => e.kind === "mode"), "timeline shows mode custom entries from the active branch");
  ok(flightInfo.filters.length === 5 && flightInfo.filters[0] === "All" && flightInfo.filters[2] === "Tools" && flightInfo.filters[4] === "State", "filter tabs present: " + JSON.stringify(flightInfo.filters));
  ok(/event/i.test(flightInfo.subtitle), "subtitle summarizes timeline: " + flightInfo.subtitle);

  // Select the write tool call: detail panel, linked checkpoint, Open in Rewind.
  await app.evaluate(`(() => {
    const modal = document.querySelector('.flight-modal');
    const target = [...modal.querySelectorAll('.flight-event')].find((el) => el.dataset.eventKind === 'tool_call' && el.dataset.eventTool === 'write');
    target?.click();
  })()`);
  const detail = await waitFor(
    () =>
      app.evaluate(`(() => {
        const modal = document.querySelector('.flight-modal');
        const detail = modal?.querySelector('.flight-detail');
        if (!detail) return null;
        const text = detail.innerText.replace(/\\s+/g, ' ');
        const pre = [...detail.querySelectorAll('.flight-detail-pre')].map((el) => el.textContent || '').join(' ');
        const hasRewind = Boolean(detail.querySelector('.flight-rewind-btn'));
        const hasCheckpoint = Boolean(detail.querySelector('.flight-checkpoint-section'));
        return hasRewind && pre.includes('app.txt') ? { text, pre, hasCheckpoint, title: detail.querySelector('.flight-detail-title')?.textContent || '' } : null;
      })()`),
    10000,
    120,
  );
  console.log("FLIGHT_DETAIL", JSON.stringify({ title: detail.title, checkpoint: detail.hasCheckpoint, pre: detail.pre.slice(0, 160) }));
  ok(/Arguments/i.test(detail.text) && detail.pre.includes("app.txt"), "detail shows tool arguments with file path");
  ok(detail.hasCheckpoint && /checkpoint/i.test(detail.text), "linked checkpoint card rendered in detail");
  ok(Boolean(await app.evaluate(`Boolean(document.querySelector('.flight-event.has-checkpoint'))`)), "tool call event shows checkpoint badge");

  // Open in Rewind from the Flight Recorder.
  await app.evaluate(`document.querySelector('.flight-rewind-btn').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-modal'))`), 6000);
  const rewindSelected = await waitFor(
    () =>
      app.evaluate(`(() => {
        const modal = document.querySelector('.rewind-modal');
        const selected = modal?.querySelector('.rewind-item.is-selected')?.innerText.replace(/\\s+/g, ' ').trim() || '';
        return /app\\.txt/i.test(selected) ? selected : null;
      })()`),
    8000,
    120,
  );
  ok(/write/i.test(rewindSelected), "Open in Rewind preselects the linked checkpoint: " + rewindSelected.slice(0, 80));
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.rewind-modal') && !document.querySelector('.flight-modal')`), 4000);

  // Reopen and exercise filters.
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '7', code: 'Digit7', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.flight-event').length >= 6`), 8000);
  await app.evaluate(`[...document.querySelectorAll('.flight-filter')].find((el) => el.textContent.trim() === 'Tools').click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const events = [...document.querySelectorAll('.flight-event')];
        return events.length > 0 && events.every((el) => ['tool_call', 'tool_result'].includes(el.dataset.eventKind));
      })()`),
    8000,
  );
  const toolsCount = await app.evaluate(`document.querySelectorAll('.flight-event').length`);
  ok(toolsCount >= 2, "Tools filter shows only tool events: " + toolsCount);
  await app.evaluate(`[...document.querySelectorAll('.flight-filter')].find((el) => el.textContent.trim() === 'State').click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const events = [...document.querySelectorAll('.flight-event')];
        return events.length > 0 && events.every((el) => !['message', 'tool_call', 'tool_result'].includes(el.dataset.eventKind));
      })()`),
    8000,
  );
  ok(true, "State filter hides message/tool events");
  await app.evaluate(`[...document.querySelectorAll('.flight-filter')].find((el) => el.textContent.trim() === 'All').click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.flight-event').length >= 6`), 8000);

  // Jump to message from a user event.
  await app.evaluate(`(() => {
    const modal = document.querySelector('.flight-modal');
    const target = [...modal.querySelectorAll('.flight-event')].find((el) => el.dataset.eventKind === 'message' && /Initial flight turn/i.test(el.innerText));
    target?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.flight-jump-btn'))`), 6000);
  await app.evaluate(`document.querySelector('.flight-jump-btn').click()`);
  const jumped = await waitFor(
    () =>
      app.evaluate(`(() => {
        if (document.querySelector('.flight-modal')) return null;
        const highlight = document.querySelector('.message-row.is-recall-highlight');
        const thread = document.querySelector('.thread')?.textContent || '';
        return highlight && thread.includes('Initial flight turn') ? { text: (highlight.textContent || '').slice(0, 80) } : null;
      })()`),
    15000,
    150,
  );
  ok(/Initial flight turn/i.test(jumped.text), "Jump to message closes Flight Recorder and highlights the message");

  // Keyboard selection navigation + Escape.
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '7', code: 'Digit7', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.flight-event').length >= 6`), 8000);
  const beforeNav = await app.evaluate(`document.querySelector('.flight-event.is-selected')?.dataset.eventKind || ''`);
  await app.key("ArrowUp", "ArrowUp", 38);
  await sleep(200);
  await app.key("ArrowDown", "ArrowDown", 40);
  await sleep(200);
  ok(Boolean(beforeNav), "initial event selected: " + beforeNav);
  await app.screenshot(artifactPath("flight-recorder.png"));
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.flight-modal')`), 4000);
  ok(true, "Escape closes Flight Recorder");

  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  console.log("CONSOLE_ERRORS:", JSON.stringify(errors.slice(0, 5)));
  ok(errors.length === 0, "console clean");
  console.log("FLIGHT_RECORDER_UI_OK");
} catch (error) {
  console.error("FLIGHT_RECORDER_UI_FAIL:", error instanceof Error ? error.stack : String(error));
  console.error("LOGS_TAIL:", logs.join("").slice(-3000));
  try { await app?.screenshot(artifactPath("flight-recorder-fail.png")); } catch {}
  ok(false, "unexpected error: " + (error instanceof Error ? error.message : String(error)));
} finally {
  try { await app?.stop(); } catch {}
  try { await mock?.close(); } catch {}
  temp.cleanup();
  finish();
}
process.exit(process.exitCode || 0);
