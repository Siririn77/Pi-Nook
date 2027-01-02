import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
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

// Static accessibility contract: modal Rewind + nested restore ConfirmDialog focus layers.
const rewindSrc = readFileSync("src/components/RewindModal.tsx", "utf8");
const confirmDialogSrc = readFileSync("src/components/ConfirmDialog.tsx", "utf8");
const themeCoverageCss = readFileSync("src/styles/theme-coverage.css", "utf8");
const confirmIdx = rewindSrc.indexOf("<ConfirmDialog");
const confirmEnd = confirmIdx >= 0 ? rewindSrc.indexOf("/>", confirmIdx) : -1;
const confirmBlock = confirmIdx >= 0 && confirmEnd > confirmIdx ? rewindSrc.slice(confirmIdx, confirmEnd + 2) : "";
ok(
  rewindSrc.includes('from "./ConfirmDialog"') &&
    rewindSrc.includes("useDialogFocus({") &&
    rewindSrc.includes("isTopDialogLayer(dialogLayerRef.current)"),
  "Rewind wires dialog-focus layers/trap, uses shared ConfirmDialog and gates its key handler for nested confirms",
);
ok(
  confirmDialogSrc.includes('role="alertdialog"') &&
    confirmDialogSrc.includes('aria-modal="true"') &&
    confirmDialogSrc.includes("aria-busy=") &&
    confirmDialogSrc.includes("busy?: boolean") &&
    confirmDialogSrc.includes("initialFocusRef: cancelRef") &&
    confirmBlock.includes("busy={restoring}") &&
    confirmBlock.includes('dialogClassName="rewind-confirm"') &&
    confirmBlock.includes('overlayClassName="rewind-confirm-overlay"') &&
    confirmBlock.includes('titleClassName="rewind-confirm-text"') &&
    confirmBlock.includes('actionsClassName="rewind-confirm-actions"') &&
    confirmBlock.includes("onCancel={() => setConfirming(false)}") &&
    confirmBlock.includes("onConfirm={() => void handleRestore()}"),
  "Rewind restore confirm delegates alertdialog/Cancel-first focus/busy state to ConfirmDialog and keeps Rewind classes/actions",
);
const cssRuleBody = (css, selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`))?.[1] || "";
};
const rewindOverlayRule = cssRuleBody(themeCoverageCss, ".rewind-confirm-overlay");
const rewindCardRule = cssRuleBody(themeCoverageCss, ".rewind-confirm.modal-card");
const rewindActionsRule = cssRuleBody(themeCoverageCss, ".rewind-confirm.modal-card .rewind-confirm-actions");
ok(
  /z-index\s*:\s*var\(--z-confirm\)/.test(rewindOverlayRule) &&
    /display\s*:\s*flex/.test(rewindCardRule) &&
    /flex-direction\s*:\s*column/.test(rewindCardRule) &&
    /align-items\s*:\s*stretch/.test(rewindCardRule) &&
    /justify-content\s*:\s*flex-start/.test(rewindCardRule) &&
    /background\s*:\s*var\(--modal-bg\)/.test(rewindCardRule) &&
    /border\s*:\s*1px\s+solid\s+var\(--border\)/.test(rewindCardRule) &&
    /margin-top\s*:\s*0/.test(rewindActionsRule),
  "theme-coverage overrides legacy Rewind inline banner CSS with a --z-confirm overlay and opaque column modal card",
);
ok(
  /setRestoring\(false\);\s*setConfirming\(false\);/.test(rewindSrc),
  "Rewind re-enables the restore opener before closing the confirm so focus can return to it",
);
const dialogFocusSrc = readFileSync("src/components/dialog-focus.ts", "utf8");
ok(
  dialogFocusSrc.includes("isBodyOrRoot") &&
    dialogFocusSrc.includes("isDisabledElement") &&
    dialogFocusSrc.includes("focusDialogFallback") &&
    /RESTORE_RETRY_DELAYS\s*=\s*\[60,\s*160,\s*400\]/.test(dialogFocusSrc),
  "dialog-focus rejects body/root openers, retries temporarily disabled openers (0/60/160/400ms) and falls back safely",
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
    btn?.focus();
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-confirm'))`), 4000);
  await sleep(80);
  const confirmA11y = await app.evaluate(`(() => {
    const confirm = document.querySelector('.rewind-confirm');
    const buttons = Array.from(confirm?.querySelectorAll('.rewind-confirm-actions .btn') || []);
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    const cancelFocused = document.activeElement === first && Boolean(confirm?.contains(document.activeElement));
    last?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const wrapsForward = document.activeElement === first;
    first?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    const wrapsBackward = document.activeElement === last;
    const overlay = confirm?.parentElement;
    const overlayStyle = overlay ? getComputedStyle(overlay) : null;
    const cardStyle = confirm ? getComputedStyle(confirm) : null;
    const expectedZ = getComputedStyle(document.documentElement).getPropertyValue('--z-confirm').trim();
    return {
      role: confirm?.getAttribute('role') || '',
      modal: confirm?.getAttribute('aria-modal') || '',
      cancelFocused,
      wrapsForward,
      wrapsBackward,
      overlayZ: overlayStyle?.zIndex || '',
      expectedZ,
      cardDisplay: cardStyle?.display || '',
      cardDirection: cardStyle?.flexDirection || '',
      cardAlign: cardStyle?.alignItems || '',
      cardJustify: cardStyle?.justifyContent || '',
      cardOpaque: Boolean(cardStyle && (cardStyle.backgroundImage !== 'none' || (cardStyle.backgroundColor !== 'transparent' && cardStyle.backgroundColor !== 'rgba(0, 0, 0, 0)'))),
    };
  })()`);
  ok(
    confirmA11y.role === "alertdialog" && confirmA11y.modal === "true",
    "restore confirmation is a modal alertdialog: " + JSON.stringify(confirmA11y),
  );
  ok(
    confirmA11y.cancelFocused && confirmA11y.wrapsForward && confirmA11y.wrapsBackward,
    "restore confirmation focuses Cancel and traps Tab/Shift+Tab: " + JSON.stringify(confirmA11y),
  );
  ok(
    confirmA11y.expectedZ !== "" &&
      confirmA11y.overlayZ === confirmA11y.expectedZ &&
      confirmA11y.cardDisplay === "flex" &&
      confirmA11y.cardDirection === "column" &&
      confirmA11y.cardAlign === "stretch" &&
      confirmA11y.cardJustify === "flex-start" &&
      confirmA11y.cardOpaque,
    "restore confirmation renders as an opaque column modal card above the Rewind modal: " + JSON.stringify(confirmA11y),
  );
  const confirmText = await app.evaluate(`document.querySelector('.rewind-confirm')?.innerText || ''`);
  ok(/safety checkpoint/i.test(confirmText), "restore confirmation explains mandatory safety snapshot");
  await app.evaluate(`document.querySelector('.rewind-confirm .rewind-confirm-actions .btn')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.rewind-confirm')`), 3000);
  const cancelRestoreFocus = await waitFor(
    () =>
      app.evaluate(`(() => {
        const active = document.activeElement;
        return Boolean(active && active.closest('.rewind-detail-actions') && /Restore files/i.test(active.innerText || ''));
      })()`),
    2000,
    50,
  ).catch(() => false);
  ok(cancelRestoreFocus, "canceling restore confirmation returns focus to the Restore files opener");
  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-detail-actions .btn')).find((el) => /Restore files/i.test(el.innerText));
    btn?.focus();
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-confirm'))`), 4000);
  await sleep(80);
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
  const restoreSuccessFocus = await waitFor(
    () =>
      app.evaluate(`(() => {
        const active = document.activeElement;
        return Boolean(active && active.closest('.rewind-detail-actions') && /Restore files/i.test(active.innerText || ''));
      })()`),
    2500,
    50,
  ).catch(() => false);
  ok(restoreSuccessFocus, "successful restore returns focus to the Restore files opener after busy/disabled state");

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

  // Prev/Next step-through moves the selection.
  const stepBefore = await app.evaluate(`(() => {
    const modal = document.querySelector('.rewind-modal');
    const before = modal?.querySelector('.rewind-item.is-selected')?.innerText.replace(/\\s+/g, ' ').trim() || '';
    const next = modal?.querySelector('[aria-label="Next checkpoint"]');
    const prev = modal?.querySelector('[aria-label="Previous checkpoint"]');
    const btn = next && !next.disabled ? next : prev && !prev.disabled ? prev : null;
    btn?.click();
    return { before, clicked: Boolean(btn) };
  })()`);
  await sleep(300);
  const stepAfter = await app.evaluate(`document.querySelector('.rewind-item.is-selected')?.innerText.replace(/\\s+/g, ' ').trim() || ''`);
  ok(stepBefore.clicked && stepAfter && stepAfter !== stepBefore.before, "Prev/Next step-through moves selection: " + JSON.stringify({ before: stepBefore.before.slice(0, 40), after: stepAfter.slice(0, 40) }));

  // Compare two checkpoints (A ↔ B) from the timeline.
  await app.evaluate(`(() => {
    const modal = document.querySelector('.rewind-modal');
    const writeItem = Array.from(modal?.querySelectorAll('.rewind-item') || []).find((el) => { const label = el.querySelector('.rewind-item-label')?.textContent || ''; return /^Before write/i.test(label) && /app\\.txt/i.test(label); });
    writeItem?.click();
  })()`);
  await sleep(300);
  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-detail-actions .btn')).find((el) => /Compare/i.test(el.innerText));
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-compare-bar'))`), 4000);
  ok(true, "Compare toggle opens compare bar");
  await app.evaluate(`(() => {
    const modal = document.querySelector('.rewind-modal');
    const safety = Array.from(modal?.querySelectorAll('.rewind-item') || []).find((el) => /Safety snapshot before restoring/i.test(el.innerText));
    safety?.click();
  })()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const modal = document.querySelector('.rewind-modal');
        const bar = modal?.querySelector('.rewind-compare-bar')?.innerText.replace(/\\s+/g, ' ') || '';
        const diff = modal?.querySelector('.rewind-diff-scroll')?.innerText.replace(/\\s+/g, ' ') || '';
        const hasDiff = Boolean(modal?.querySelector('.rewind-diff-scroll .git-diff-line.is-add, .rewind-diff-scroll .git-diff-line.is-del')) || /identical/i.test(diff);
        return /B ·/.test(bar) && hasDiff ? { bar, diff } : null;
      })()`),
    8000,
    120,
  );
  const compareInfo = await app.evaluate(`(() => {
    const modal = document.querySelector('.rewind-modal');
    return {
      bar: modal?.querySelector('.rewind-compare-bar')?.innerText.replace(/\\s+/g, ' ') || '',
      diff: modal?.querySelector('.rewind-diff-scroll')?.innerText.replace(/\\s+/g, ' ') || '',
      heading: modal?.querySelector('.rewind-diff-block .rewind-section-label')?.innerText.replace(/\\s+/g, ' ') || '',
      pillB: modal?.querySelector('.rewind-item.is-compare-b .rewind-compare-pill')?.textContent || '',
    };
  })()`);
  console.log("COMPARE:", JSON.stringify({ bar: compareInfo.bar.slice(0, 160), heading: compareInfo.heading.slice(0, 160) }));
  ok(compareInfo.bar.includes("Comparing") && compareInfo.bar.includes("B ·"), "compare bar labels A and B");
  ok(compareInfo.pillB === "B" && /Changes from A/i.test(compareInfo.heading), "compare diff heading and B pill visible");
  ok(/one|three|app\.txt/i.test(compareInfo.diff), "pair diff renders checkpoint contents: " + compareInfo.diff.slice(0, 200));
  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-compare-bar .btn')).find((el) => /Exit compare/i.test(el.innerText));
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.rewind-compare-bar')`), 4000);
  ok(true, "Exit compare restores workspace diff mode");

  // Per-file restore: only the selected file is replaced, safety snapshot records it.
  await app.evaluate(`(() => {
    const modal = document.querySelector('.rewind-modal');
    const writeItem = Array.from(modal?.querySelectorAll('.rewind-item') || []).find((el) => { const label = el.querySelector('.rewind-item-label')?.textContent || ''; return /^Safety snapshot/i.test(label) && /app\\.txt/i.test(label); });
    writeItem?.click();
  })()`);
  await sleep(300);
  writeFileSync(path.join(workspace, "app.txt"), "four\n");
  writeFileSync(path.join(workspace, "keep-me.txt"), "keep\n");
  const partialControls = await waitFor(
    () =>
      app.evaluate(`(() => {
        const modal = document.querySelector('.rewind-modal');
        const label = Array.from(modal?.querySelectorAll('.rewind-file-check') || []).find((el) => /app\.txt/i.test(el.textContent || ''));
        if (!label) return null;
        const input = label.querySelector('input[type="checkbox"]');
        if (input && !input.checked) input.click();
        return { count: modal?.querySelectorAll('.rewind-file-check input:checked').length || 0 };
      })()`),
    6000,
    120,
  );
  ok(partialControls.count === 1, "file checkbox selects a single file for restore: " + JSON.stringify(partialControls));
  await waitFor(() => app.evaluate(`Array.from(document.querySelectorAll('.rewind-detail-actions .btn')).map((el) => el.innerText).join(' ').includes('Restore selected (1)')`), 4000);
  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-detail-actions .btn')).find((el) => /Restore selected/i.test(el.innerText));
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-confirm'))`), 4000);
  const partialConfirm = await app.evaluate(`document.querySelector('.rewind-confirm')?.innerText.replace(/\\s+/g, ' ') || ''`);
  ok(/1 selected file/i.test(partialConfirm) && /Only the selected files/i.test(partialConfirm), "partial restore confirmation explains selected-files scope: " + partialConfirm.slice(0, 140));
  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-confirm .btn')).find((el) => /Restore 1 file/i.test(el.innerText) && !el.disabled);
    btn?.click();
  })()`);
  await waitForFile(path.join(workspace, "app.txt"), "three\n");
  ok(readFileSync(path.join(workspace, "keep-me.txt"), "utf8") === "keep\n", "per-file restore leaves unselected files untouched");
  const afterPartial = await app.evaluate(`window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} })`);
  const partialSafety = afterPartial.find((cp) => cp.toolName === "restore" && Array.isArray(cp.restoredFiles) && cp.restoredFiles.includes("app.txt"));
  ok(Boolean(partialSafety) && Boolean(partialSafety.restoredFromId), "safety snapshot records restoredFromId and restoredFiles");
  await waitFor(() => app.evaluate(`Boolean(Array.from(document.querySelectorAll('.rewind-item')).find((el) => /safety/i.test(el.innerText)))`), 4000);
  await app.evaluate(`(() => {
    const modal = document.querySelector('.rewind-modal');
    const safety = Array.from(modal?.querySelectorAll('.rewind-item') || []).find((el) => /Safety snapshot before restoring/i.test(el.innerText));
    safety?.click();
  })()`);
  const restoredNote = await waitFor(() => app.evaluate(`document.querySelector('.rewind-restored-note')?.innerText || ''`), 4000, 100);
  ok(/Safety snapshot before restoring/i.test(restoredNote), "detail shows restored-from note on safety snapshot: " + restoredNote.slice(0, 100));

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
    ok(readFileSync(path.join(workspace, "app.txt"), "utf8") === "three\n", "deleting checkpoint leaves files untouched");
  }

  // Windowing regression: seed 200 synthetic checkpoints in the sidecar (>80),
  // refresh the open modal, and verify clicks, keyboard steps, compare-B and
  // load-more never shift the slice under the user or hide the selection.
  const repoRoot = realpathSync(workspace);
  const sidecarFile = path.join(
    temp.xdg,
    "pi-nook",
    "checkpoints",
    `${createHash("sha1").update(repoRoot).digest("hex").slice(0, 16)}.json`,
  );
  const sidecar = JSON.parse(readFileSync(sidecarFile, "utf8"));
  const seededCheckpoints = Array.from({ length: 200 }, (_, index) => ({
    id: `seed-${String(index + 1).padStart(3, "0")}`,
    sessionId: "seed-session",
    toolName: "edit",
    label: `Seed checkpoint ${index + 1}`,
    cwd: repoRoot,
    repoRoot,
    createdAt: 1000000000000 + index * 1000,
    tree: "0".repeat(40),
    commit: "0".repeat(40),
    parentCommit: null,
    ref: `refs/pi-nook/checkpoints/seed/${index + 1}`,
    files: [],
    additions: 0,
    deletions: 0,
    fileCount: 0,
  }));
  sidecar.checkpoints = [
    ...(Array.isArray(sidecar.checkpoints) ? sidecar.checkpoints : []),
    ...seededCheckpoints,
  ];
  writeFileSync(sidecarFile, `${JSON.stringify(sidecar)}\n`);
  await app.evaluate(`(() => {
    document.querySelector('.rewind-modal button[aria-label="Refresh checkpoints"]')?.click();
    return true;
  })()`);
  const orderedLabels = await waitFor(
    () =>
      app.evaluate(`(async () => {
        const list = await window.piDesktop.checkpoints.list({ cwd: ${JSON.stringify(workspace)} });
        return Array.isArray(list) && list.length >= 200 ? list.map((cp) => cp.label) : null;
      })()`),
    8000,
    120,
  );
  const totalCount = orderedLabels.length;
  ok(totalCount >= 200, "timeline includes >80 checkpoints for windowing regression: " + totalCount);

  const rowsInfo = () =>
    app.evaluate(`(() => {
      const list = document.querySelector('.rewind-modal .rewind-list');
      const listRect = list?.getBoundingClientRect();
      const items = Array.from(list?.querySelectorAll('.rewind-item') || []);
      const selected = list?.querySelector('.rewind-item.is-selected');
      const selectedRect = selected?.getBoundingClientRect();
      const labelOf = (el) => el?.querySelector('.rewind-item-label')?.textContent || '';
      return {
        count: items.length,
        firstLabel: items.length ? labelOf(items[0]) : '',
        lastLabel: items.length ? labelOf(items[items.length - 1]) : '',
        selectedLabel: labelOf(selected),
        selectedInView: Boolean(listRect && selectedRect && selectedRect.top >= listRect.top - 1 && selectedRect.bottom <= listRect.bottom + 1),
        scrolled: list ? Math.round(list.scrollTop) : 0,
        compareB: list?.querySelector('.rewind-item.is-compare-b .rewind-compare-pill')?.textContent || '',
        compareBPresent: Boolean(list?.querySelector('.rewind-item.is-compare-b')),
        compareBar: document.querySelector('.rewind-compare-bar')?.innerText.replace(/\\s+/g, ' ') || '',
        loadMore: document.querySelector('.rewind-modal .rewind-load-more')?.innerText.replace(/\\s+/g, ' ') || '',
      };
    })()`);
  const waitSelectedLabel = (label) =>
    waitFor(async () => {
      const info = await rowsInfo();
      return info.selectedLabel === label ? info : null;
    }, 4000, 40);

  const initialWindow = await waitFor(async () => {
    const info = await rowsInfo();
    return info.count === 80 && info.firstLabel === orderedLabels[0] && info.selectedLabel === orderedLabels[0] ? info : null;
  }, 8000, 80);
  ok(
    initialWindow.count === 80 &&
      initialWindow.lastLabel === orderedLabels[79] &&
      initialWindow.loadMore.includes(`${totalCount - 80} hidden`) &&
      initialWindow.selectedInView,
    "initial timeline renders an 80-row window with load-more count and visible selection: " + JSON.stringify({ count: initialWindow.count, loadMore: initialWindow.loadMore, inView: initialWindow.selectedInView }),
  );

  const clickedRow = await app.evaluate(`(async () => {
    const list = document.querySelector('.rewind-modal .rewind-list');
    const items = Array.from(list?.querySelectorAll('.rewind-item') || []);
    const target = items[50];
    if (!target || !list) return null;
    const labelOf = (el) => el?.querySelector('.rewind-item-label')?.textContent || '';
    target.scrollIntoView({ block: 'center' });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const before = {
      firstLabel: labelOf(items[0]),
      targetLabel: labelOf(target),
      scrollTop: Math.round(list.scrollTop),
    };
    target.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return before;
  })()`);
  await waitSelectedLabel(orderedLabels[50]);
  await sleep(120);
  const afterRowClick = await rowsInfo();
  ok(
    clickedRow && clickedRow.firstLabel === orderedLabels[0] && clickedRow.targetLabel === orderedLabels[50],
    "row 50 is rendered in the initial window before clicking: " + JSON.stringify(clickedRow),
  );
  ok(
    afterRowClick.firstLabel === orderedLabels[0] && afterRowClick.count === 80,
    "clicking a row inside the window does not recenter the slice: " + JSON.stringify({ first: afterRowClick.firstLabel, count: afterRowClick.count }),
  );
  ok(
    afterRowClick.selectedLabel === orderedLabels[50] && afterRowClick.selectedInView,
    "clicked row stays selected and visible in the list viewport: " + JSON.stringify({ selected: afterRowClick.selectedLabel, inView: afterRowClick.selectedInView }),
  );
  ok(
    clickedRow && Math.abs(afterRowClick.scrolled - clickedRow.scrollTop) <= 2,
    "clicking a row keeps the list scroll offset stable: " + JSON.stringify({ before: clickedRow?.scrollTop, after: afterRowClick.scrolled }),
  );

  await app.evaluate(`(() => {
    const list = document.querySelector('.rewind-modal .rewind-list');
    const items = Array.from(list?.querySelectorAll('.rewind-item') || []);
    items[79]?.scrollIntoView({ block: 'center' });
    items[79]?.click();
    return true;
  })()`);
  await waitSelectedLabel(orderedLabels[79]);
  await sleep(80);
  await app.evaluate(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); return true; })()`);
  await waitSelectedLabel(orderedLabels[80]);
  await sleep(120);
  const afterBoundaryDown = await rowsInfo();
  ok(
    afterBoundaryDown.count === 80 && afterBoundaryDown.firstLabel === orderedLabels[40] && afterBoundaryDown.selectedInView,
    "stepping past the 80-row window re-anchors around the selection and scrolls it into view: " + JSON.stringify({ first: afterBoundaryDown.firstLabel, selected: afterBoundaryDown.selectedLabel, inView: afterBoundaryDown.selectedInView }),
  );
  await app.evaluate(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); return true; })()`);
  await waitSelectedLabel(orderedLabels[79]);
  await sleep(120);
  const afterBoundaryUp = await rowsInfo();
  ok(
    afterBoundaryUp.firstLabel === orderedLabels[40] && afterBoundaryUp.selectedLabel === orderedLabels[79] && afterBoundaryUp.selectedInView,
    "stepping back inside the anchored window does not recenter it: " + JSON.stringify({ first: afterBoundaryUp.firstLabel, selected: afterBoundaryUp.selectedLabel, inView: afterBoundaryUp.selectedInView }),
  );

  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-detail-actions .btn')).find((el) => /Compare/i.test(el.innerText));
    btn?.click();
    return true;
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.rewind-compare-bar'))`), 4000);
  await app.evaluate(`(() => {
    const list = document.querySelector('.rewind-modal .rewind-list');
    if (list) list.scrollTop = 0;
    const items = Array.from(list?.querySelectorAll('.rewind-item') || []);
    items[0]?.click();
    return true;
  })()`);
  await waitFor(async () => {
    const info = await rowsInfo();
    return info.compareBPresent && info.compareB === "B" && info.compareBar.includes(`B · ${orderedLabels[40]}`) ? info : null;
  }, 5000, 60);
  for (let step = 0; step < 2; step += 1) {
    await app.evaluate(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); return true; })()`);
    await sleep(90);
  }
  await waitSelectedLabel(orderedLabels[81]);
  await sleep(120);
  const afterCompareSteps = await rowsInfo();
  ok(
    afterCompareSteps.compareBPresent &&
      afterCompareSteps.compareB === "B" &&
      afterCompareSteps.compareBar.includes(`B · ${orderedLabels[40]}`),
    "compare-B marker stays rendered while A steps across the window: " + JSON.stringify({ b: afterCompareSteps.compareB, bar: afterCompareSteps.compareBar.slice(0, 120) }),
  );
  ok(
    afterCompareSteps.firstLabel === orderedLabels[40] &&
      afterCompareSteps.selectedLabel === orderedLabels[81] &&
      afterCompareSteps.selectedInView,
    "window keeps both compare endpoints rendered and the selection visible: " + JSON.stringify({ first: afterCompareSteps.firstLabel, selected: afterCompareSteps.selectedLabel, inView: afterCompareSteps.selectedInView }),
  );
  await app.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.rewind-compare-bar .btn')).find((el) => /Exit compare/i.test(el.innerText));
    btn?.click();
    return true;
  })()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.rewind-compare-bar')`), 4000);

  await app.evaluate(`(() => { document.querySelector('.rewind-modal .rewind-load-more')?.click(); return true; })()`);
  await waitFor(async () => {
    const info = await rowsInfo();
    return info.count === Math.min(totalCount, 160) ? info : null;
  }, 5000, 60);
  await sleep(100);
  const afterLoadMore = await rowsInfo();
  ok(
    afterLoadMore.firstLabel === orderedLabels[40] &&
      afterLoadMore.selectedLabel === orderedLabels[81] &&
      afterLoadMore.selectedInView,
    "Show more grows the window without recentering or hiding the selection: " + JSON.stringify({ count: afterLoadMore.count, first: afterLoadMore.firstLabel, selected: afterLoadMore.selectedLabel, inView: afterLoadMore.selectedInView }),
  );
  await app.evaluate(`(() => { document.querySelector('.rewind-modal .rewind-load-more')?.click(); return true; })()`);
  await waitFor(async () => {
    const info = await rowsInfo();
    return info.count === totalCount ? info : null;
  }, 5000, 80);
  await sleep(120);
  const afterLoadAll = await rowsInfo();
  ok(
    afterLoadAll.count === totalCount &&
      afterLoadAll.firstLabel === orderedLabels[0] &&
      afterLoadAll.selectedLabel === orderedLabels[81] &&
      afterLoadAll.selectedInView &&
      !afterLoadAll.loadMore,
    "loading all rows keeps the selection in view and removes load-more: " + JSON.stringify({ count: afterLoadAll.count, selected: afterLoadAll.selectedLabel, inView: afterLoadAll.selectedInView, loadMore: afterLoadAll.loadMore }),
  );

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
