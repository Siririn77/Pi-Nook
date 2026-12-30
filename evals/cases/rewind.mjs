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
const { ok, finish } = createReporter("rewind");
const temp = makeTempEnv("pi-nook-rewind-");
const logs = [];
let mock;
let app;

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
    if (/EDIT_APP_FILE/.test(record.lastUserText)) {
      const lastRole = record.messages[record.messages.length - 1]?.role || "";
      if (lastRole === "tool") {
        helpers.sendText(res, payload, "EDIT_DONE", { delayMs: 20 });
      } else {
        helpers.sendToolCall(res, payload, "write", { path: "app.txt", content: "two\n" });
      }
      return;
    }
    helpers.sendText(res, payload, "MOCK_REWIND");
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace,
    sessionId: "66666666-6666-4666-8666-666666666666",
    prefix: "2026-02-10T00-00-00-000Z",
    turns: [{ text: "Initial fixture turn", replyText: "Initial fixture reply" }],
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

  // A real write tool call captures a checkpoint before touching app.txt.
  await sendPrompt(app, mock, "EDIT_APP_FILE", { settleMs: 450 });
  await waitForFile(path.join(workspace, "app.txt"), "two\n");
  const checkpoints = await waitFor(
    () =>
      app.evaluate(`(async () => {
        const list = await window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} });
        return Array.isArray(list) && list.length > 0 ? list : null;
      })()`),
    12000,
    150,
  );
  console.log("CHECKPOINTS:", JSON.stringify(checkpoints.map((cp) => ({ id: cp.id, tool: cp.toolName, label: cp.label, files: cp.fileCount, call: cp.toolCallId }))));
  ok(checkpoints.length >= 1, "extension created a checkpoint before write");
  const editPoint = checkpoints.find((cp) => cp.toolName === "write" && cp.label.includes("app.txt"));
  ok(Boolean(editPoint), "checkpoint is annotated with write tool and file path");
  ok(Boolean(editPoint.toolCallId), "checkpoint carries toolCallId for message association");

  // Open Rewind via Ctrl+6.
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '6', ctrlKey: true, bubbles: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-modal'))`), 6000);
  const modalInfo = await waitFor(
    () =>
      app.evaluate(`(() => {
        const modal = document.querySelector('.rewind-modal');
        if (!modal) return null;
        const items = Array.from(modal.querySelectorAll('.rewind-item')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim());
        const detail = modal.querySelector('.rewind-detail')?.innerText.replace(/\\s+/g, ' ') || '';
        const diffText = modal.querySelector('.rewind-diff-scroll')?.innerText.replace(/\\s+/g, ' ') || '';
        const diffReady = modal.querySelector('.git-diff-line.is-add') || modal.querySelector('.git-diff-line.is-del') || /matches this checkpoint/i.test(diffText);
        return items.length && diffReady ? { items, detail, diffText, selected: modal.querySelector('.rewind-item.is-selected')?.innerText || '' } : null;
      })()`),
    10000,
    120,
  );
  console.log("MODAL:", JSON.stringify({ items: modalInfo.items.slice(0, 3), diff: modalInfo.diffText.slice(0, 200) }));
  ok(modalInfo.items.some((item) => item.includes("app.txt") && /write/i.test(item)), "timeline lists checkpoint with tool label");
  ok(/Restore files/i.test(modalInfo.detail), "detail exposes Restore files action");
  ok(modalInfo.diffText.includes("two") && modalInfo.diffText.includes("one"), "preview diff compares checkpoint to current workspace");
  await app.screenshot(artifactPath("rewind.png"));

  // Restore: confirm dialog -> mandatory safety snapshot -> workspace restored to checkpoint state.
  writeFileSync(path.join(workspace, "app.txt"), "three\n");
  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-detail-actions .btn')).find((el) => /Restore files/i.test(el.innerText));
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-confirm'))`), 4000);
  const confirmText = await app.evaluate(`document.querySelector('.rewind-confirm')?.innerText || ''`);
  ok(/safety checkpoint/i.test(confirmText), "restore confirmation explains mandatory safety snapshot");
  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-confirm .btn')).find((el) => /Restore files/i.test(el.innerText) && !el.disabled);
    btn?.click();
  })()`);
  await waitForFile(path.join(workspace, "app.txt"), "one\n");
  const afterRestore = await app.evaluate(`window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} })`);
  console.log("AFTER_RESTORE:", JSON.stringify(afterRestore.map((cp) => ({ id: cp.id, label: cp.label, tool: cp.toolName }))));
  ok(afterRestore.some((cp) => /Safety snapshot before restoring/i.test(cp.label)), "restore created safety checkpoint");
  ok(readFileSync(path.join(workspace, "ignored.log"), "utf8") === "keep-me\n", "ignored files untouched by restore");
  const toastText = await waitFor(() => app.evaluate(`Array.from(document.querySelectorAll('.toast')).map((el) => el.innerText).join(' | ')`), 4000, 100).catch(() => "");
  ok(/Restored files/i.test(toastText), "restore toast shown");

  // Close, then restore-from-message association opens Rewind at that checkpoint.
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.rewind-modal')`), 4000);
  const messageButton = await app.evaluate(`Boolean(document.querySelector('.message-action-btn[aria-label="Restore files to this point"]'))`);
  ok(messageButton, "assistant message with mutating tool call exposes Restore files action");
  await app.evaluate(`document.querySelector('.message-action-btn[aria-label="Restore files to this point"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-modal'))`), 6000);
  const openedSelected = await waitFor(
    () =>
      app.evaluate(`(() => {
        const modal = document.querySelector('.rewind-modal');
        const selected = modal?.querySelector('.rewind-item.is-selected')?.innerText || '';
        return selected ? selected.replace(/\\s+/g, ' ') : null;
      })()`),
    8000,
    120,
  );
  console.log("MESSAGE_SELECTED:", JSON.stringify(openedSelected));
  ok(openedSelected.includes("app.txt"), "restore-from-message opens Rewind preselected on matching checkpoint");

  // Delete checkpoint from the modal (does not touch workspace files).
  const beforeDelete = await app.evaluate(`window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} })`);
  const selectedId = await app.evaluate(`window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} }).then((list) => list.find((cp) => cp.toolName === 'write')?.id || '')`);
  if (selectedId) {
    await app.evaluate(`(() => {
      const modal = document.querySelector('.rewind-modal');
      const items = Array.from(modal?.querySelectorAll('.rewind-item') || []);
      const target = items.find((el) => el.innerText.includes('write'));
      target?.click();
    })()`);
    await sleep(200);
    await app.evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('.rewind-detail-actions .btn')).find((el) => /Delete/i.test(el.innerText));
      btn?.click();
    })()`);
    await waitFor(async () => {
      const list = await app.evaluate(`window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} })`);
      return list.length < beforeDelete.length;
    }, 6000, 150);
    ok(readFileSync(path.join(workspace, "app.txt"), "utf8") === "one\n", "deleting checkpoint leaves files untouched");
  }

  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  console.log("CONSOLE_ERRORS:", JSON.stringify(errors.slice(0, 5)));
  ok(errors.length === 0, "console clean");
  console.log("REWIND_UI_OK");
} catch (error) {
  console.error("REWIND_UI_FAIL:", error instanceof Error ? error.stack : String(error));
  console.error("LOGS_TAIL:", logs.join("").slice(-3000));
  try { await app?.screenshot(artifactPath("rewind-fail.png")); } catch {}
  process.exitCode = 1;
} finally {
  try { await app?.stop(); } catch {}
  try { await mock?.close(); } catch {}
  temp.cleanup();
  await finish();
}
