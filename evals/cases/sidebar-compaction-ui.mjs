/**
 * sidebar-compaction-ui — sidebar quick actions (Skills, Plugins, MCP, LSP,
 * Automations) sit above New chat and open the right modals; the context
 * compaction notice renders as a compact tool-call-style row whose full
 * summary opens in a modal instead of flooding the thread.
 */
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

const { ok, finish } = createReporter("sidebar-compaction-ui");
const temp = makeTempEnv("pi-nook-sidebar-compaction-");
const logs = [];
let mock;
let app;

const SUMMARY_DETAILS = Array.from(
  { length: 26 },
  (_, i) => `- COMPACTION_DETAIL_${i + 1}: ${"Earlier turn summary detail stays inside the modal. ".repeat(2)}`,
);
const LONG_SUMMARY = [
  "## Goal",
  "",
  "COMPACTION_BODY_MARKER keep the sidebar quick actions and the compact summary modal in sync.",
  "",
  "### Progress",
  "",
  "- Extracted the earlier conversation into a scrollable modal body.",
  "- Kept the thread row minimal, like a settled tool call.",
  "",
  ...SUMMARY_DETAILS,
  "",
  "```ts",
  "const compacted = true; // COMPACTION_CODE_MARKER",
  "```",
  "",
  "COMPACTION_FINAL_MARKER end of summary.",
].join("\n");

let compactionRequests = 0;

const hasSummaryMarker = (text) =>
  text.includes("COMPACTION_BODY_MARKER") ||
  text.includes("COMPACTION_DETAIL_1") ||
  text.includes("COMPACTION_CODE_MARKER") ||
  text.includes("COMPACTION_FINAL_MARKER");

try {
  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    const allText = [record.systemText || "", ...(record.userTexts || [])].join("\n");
    if (/conversation to summarize/i.test(allText)) {
      compactionRequests += 1;
      helpers.sendText(res, payload, LONG_SUMMARY, { delayMs: 15 });
      return;
    }
    helpers.sendText(res, payload, `MOCK_REPLY_${record.index}`, { delayMs: 10 });
  });
  writeMockModelFiles(temp.agentDir, mock.url, {
    settings: { compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 10 } },
  });
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "abababab-abab-4bab-8bab-abababababab",
    prefix: "2026-02-08T00-00-00-000Z",
    turns: [
      { text: "OLD_CONTEXT_MARKER " + "context ".repeat(80), replyText: "OLD_ANSWER_MARKER " + "answer ".repeat(80) },
      { text: "RECENT_CONTEXT_MARKER hello", replyText: "RECENT_ANSWER_MARKER hi" },
    ],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({ env: temp.env, cdpPort: EVAL_CDP_PORT, logBuffer: logs });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.session-item-wrap.is-active'))`), 12000);
  await sleep(400);

  // ---------- Sidebar quick actions ----------

  const quickInfo = () =>
    app.evaluate(`(() => {
      const top = document.querySelector('.sidebar-top');
      const strip = top?.querySelector('.sidebar-quick-actions');
      const newChat = top?.querySelector('.btn-new-chat');
      const sidebar = document.querySelector('.sidebar');
      if (!top || !strip || !newChat || !sidebar) return { present: false };
      const buttons = [...strip.querySelectorAll('.sidebar-quick-btn')];
      const sr = strip.getBoundingClientRect();
      const nr = newChat.getBoundingClientRect();
      const sbr = sidebar.getBoundingClientRect();
      const children = [...top.children];
      return {
        present: true,
        stripIndex: children.indexOf(strip),
        newChatIndex: children.indexOf(newChat),
        stripBottom: sr.bottom,
        newChatTop: nr.top,
        groupRole: strip.getAttribute('role'),
        sidebarLeft: sbr.left,
        sidebarRight: sbr.right,
        sidebarOverflow: sidebar.scrollWidth - sidebar.clientWidth,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        buttons: buttons.map((el) => {
          const rect = el.getBoundingClientRect();
          return {
            id: el.dataset.sidebarQuick,
            text: (el.querySelector('.sidebar-quick-label')?.textContent || '').trim(),
            ariaLabel: el.getAttribute('aria-label') || '',
            title: el.getAttribute('title') || '',
            type: el.getAttribute('type') || '',
            icon: Boolean(el.querySelector('svg.sidebar-quick-icon, .sidebar-quick-icon svg')),
            visible: el.getClientRects().length > 0 && rect.width > 0 && rect.height > 0,
            left: rect.left,
            right: rect.right,
            width: rect.width,
            height: rect.height,
          };
        }),
      };
    })()`);

  const quick = await quickInfo();
  console.log("QUICK_ACTIONS", JSON.stringify(quick));
  ok(quick.present, "sidebar-top contains .sidebar-quick-actions and .btn-new-chat");
  ok(quick.stripIndex >= 0 && quick.stripIndex < quick.newChatIndex, "quick actions strip is inserted before New chat");
  ok(quick.stripBottom <= quick.newChatTop + 1, "quick actions strip sits above the New chat button");
  ok(quick.groupRole === "group", "quick actions strip is exposed as a labelled group");
  const quickIds = quick.buttons.map((b) => b.id);
  const quickTexts = quick.buttons.map((b) => b.text);
  ok(
    JSON.stringify(quickIds) === JSON.stringify(["skills", "plugins", "mcp", "lsp", "automations"]),
    "quick actions show Skills, Plugins, MCP, LSP, Automations in order: " + JSON.stringify(quickIds),
  );
  ok(
    JSON.stringify(quickTexts) === JSON.stringify(["Skills", "Plugins", "MCP", "LSP", "Automations"]),
    "quick action labels use the expected copy: " + JSON.stringify(quickTexts),
  );
  ok(
    quick.buttons.every((b) => b.type === "button" && b.ariaLabel && b.title && b.ariaLabel === b.text && b.title === b.text),
    "each quick action is a type=button with aria-label and title",
  );
  ok(quick.buttons.every((b) => b.icon), "each quick action renders a Tabler icon");
  ok(
    quick.buttons.every((b) => b.visible && b.left >= quick.sidebarLeft - 1 && b.right <= quick.sidebarRight + 1),
    "all five quick actions fit inside the sidebar",
  );
  ok(quick.sidebarOverflow <= 1 && quick.docOverflow <= 1, "sidebar quick actions cause no horizontal overflow at 1440");
  await app.screenshot(artifactPath("sidebar-compaction-quick-actions.png"));

  const closeModal = async () => {
    await app.evaluate(`document.querySelector('.modal-card[role="dialog"] .modal-close')?.click()`);
    await waitFor(() => app.evaluate(`!document.querySelector('.modal-card[role="dialog"]')`), 4000);
    await sleep(100);
  };
  const openQuick = async (id) => {
    const clicked = await app.evaluate(`(() => {
      const el = document.querySelector('.sidebar-quick-btn[data-sidebar-quick="${id}"]');
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!clicked) throw new Error("missing quick action: " + id);
    await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-card[role="dialog"]'))`), 5000);
    await sleep(160);
  };

  // Skills -> Skills modal
  await openQuick("skills");
  const skills = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim() || '',
    body: Boolean(document.querySelector('.skills-modal-body')),
    role: document.querySelector('.modal-card')?.getAttribute('role') || '',
    ariaModal: document.querySelector('.modal-card')?.getAttribute('aria-modal') || '',
  }))()`);
  ok(skills.title === "Skills" && skills.body && skills.role === "dialog" && skills.ariaModal === "true", "Skills quick action opens the Skills modal");
  await closeModal();

  // Plugins -> Settings deep link to Extensions > Plugins
  await openQuick("plugins");
  await waitFor(
    () => app.evaluate(`document.querySelector('.settings-tab[data-category="extensions"]')?.getAttribute('aria-selected') === 'true'`),
    5000,
  );
  const plugins = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-extensions');
    return {
      settings: Boolean(document.querySelector('.modal-settings')),
      title: document.querySelector('.modal-title')?.textContent?.trim() || '',
      active: [...document.querySelectorAll('.settings-tab[aria-selected="true"]')].map((el) => el.dataset.category),
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      hasPlugins: Boolean(pane?.querySelector('[data-settings-section="plugins"]')),
      focusedSection: document.activeElement?.dataset?.settingsSection || '',
    };
  })()`);
  ok(
    plugins.settings &&
      plugins.title === "Settings" &&
      plugins.active.length === 1 &&
      plugins.active[0] === "extensions" &&
      plugins.hasPlugins &&
      plugins.sections.includes("plugins"),
    "Plugins quick action opens Settings → Extensions → Plugins: " + JSON.stringify(plugins),
  );
  await closeModal();

  // MCP -> MCP servers modal
  await openQuick("mcp");
  const mcp = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim() || '',
    body: Boolean(document.querySelector('.mcp-modal-body')),
  }))()`);
  ok(mcp.title === "MCP servers" && mcp.body, "MCP quick action opens the MCP servers modal");
  await closeModal();

  // LSP -> Diagnostics modal
  await openQuick("lsp");
  const lsp = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim() || '',
    body: Boolean(document.querySelector('.diagnostics-modal-body')),
  }))()`);
  ok(lsp.title === "Diagnostics" && lsp.body, "LSP quick action opens the Diagnostics modal");
  await closeModal();

  // Automations -> Settings deep link to Routines & Automations
  await openQuick("automations");
  await waitFor(
    () => app.evaluate(`document.querySelector('.settings-tab[data-category="routines"]')?.getAttribute('aria-selected') === 'true'`),
    5000,
  );
  const routines = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-routines');
    return {
      settings: Boolean(document.querySelector('.modal-settings')),
      title: document.querySelector('.modal-title')?.textContent?.trim() || '',
      active: document.querySelector('.settings-tab[aria-selected="true"]')?.dataset.category || '',
      paneTitle: pane?.querySelector('.settings-pane-title')?.textContent?.trim() || '',
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
    };
  })()`);
  ok(
    routines.settings &&
      routines.title === "Settings" &&
      routines.active === "routines" &&
      /Routines/i.test(routines.paneTitle) &&
      routines.sections.length > 0,
    "Automations quick action opens Settings → Routines & Automations: " + JSON.stringify(routines),
  );
  await closeModal();

  // Compact 1024x600 sidebar still wraps the quick actions above New chat.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(320);
  const narrowQuick = await quickInfo();
  console.log("QUICK_ACTIONS_1024", JSON.stringify(narrowQuick));
  ok(narrowQuick.present && narrowQuick.stripIndex < narrowQuick.newChatIndex, "1024: quick actions remain before New chat");
  ok(narrowQuick.stripBottom <= narrowQuick.newChatTop + 1, "1024: quick actions remain above New chat");
  ok(
    narrowQuick.buttons.length === 5 &&
      narrowQuick.buttons.every((b) => b.visible && b.left >= narrowQuick.sidebarLeft - 1 && b.right <= narrowQuick.sidebarRight + 1),
    "1024: all five quick actions wrap inside the sidebar",
  );
  ok(narrowQuick.sidebarOverflow <= 1 && narrowQuick.docOverflow <= 1, "1024: no horizontal overflow");
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await sleep(320);

  // ---------- Compact compaction notice + modal ----------

  await app.evaluate(`document.querySelector('.composer-chip-icon')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.more-menu-wrap .dropdown-menu'))`), 3000);
  await app.evaluate(`document.querySelector('.more-menu-wrap .menu-item[aria-label="Compact context"]')?.click()`);
  await waitFor(() => Promise.resolve(compactionRequests > 0), 10000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.compaction-note[data-compaction-note]'))`), 15000);
  await sleep(320);

  const noteInfo = await app.evaluate(`(() => {
    const note = document.querySelector('.compaction-note[data-compaction-note]');
    const row = note?.closest('.message-row');
    const thread = document.querySelector('.thread');
    const threadText = thread?.textContent || '';
    const bodyText = document.body.textContent || '';
    const noticeTexts = [...document.querySelectorAll('.notice-card')].map((el) => el.textContent || '');
    const nr = note?.getBoundingClientRect();
    const tr = thread?.getBoundingClientRect();
    return {
      present: Boolean(note),
      dataAttr: note?.getAttribute('data-compaction-note') || '',
      haspopup: note?.getAttribute('aria-haspopup') || '',
      expanded: note?.getAttribute('aria-expanded'),
      type: note?.getAttribute('type') || '',
      title: note?.querySelector('.compaction-note-title')?.textContent?.trim() || '',
      hint: note?.querySelector('.compaction-note-hint')?.textContent?.trim() || '',
      text: (note?.textContent || '').replace(/\\s+/g, ' ').trim(),
      icon: Boolean(note?.querySelector('svg.compaction-note-icon, .compaction-note-icon svg')),
      check: Boolean(note?.querySelector('svg.compaction-note-check, .compaction-note-check svg')),
      chevron: Boolean(note?.querySelector('svg.compaction-note-chevron, .compaction-note-chevron svg')),
      messageKey: row?.getAttribute('data-message-key') || '',
      rowClass: row?.className || '',
      height: nr?.height || 0,
      width: nr?.width || 0,
      threadWidth: tr?.width || 0,
      oldNotice: noticeTexts.some((text) => text.includes("Context compacted")),
      noticeCards: noticeTexts.length,
      threadHasSummary: /COMPACTION_BODY_MARKER|COMPACTION_DETAIL_1|COMPACTION_CODE_MARKER|COMPACTION_FINAL_MARKER/.test(threadText),
      bodyHasSummary: /COMPACTION_BODY_MARKER|COMPACTION_DETAIL_1|COMPACTION_CODE_MARKER|COMPACTION_FINAL_MARKER/.test(bodyText),
      dialogOpen: Boolean(document.querySelector('.compaction-modal[role="dialog"]')),
    };
  })()`);
  console.log("COMPACTION_NOTE", JSON.stringify(noteInfo));
  ok(noteInfo.present && noteInfo.dataAttr === "true", "compaction summary renders as a compact .compaction-note row");
  ok(noteInfo.type === "button" && noteInfo.haspopup === "dialog", "compaction note is a button that advertises a dialog");
  ok(noteInfo.title === "Context compacted" && noteInfo.hint === "Conversation summary · open", "compaction note shows compact title and secondary hint");
  ok(noteInfo.icon && noteInfo.check && noteInfo.chevron, "compaction note looks like a settled tool call with icon/check/chevron");
  ok(noteInfo.text.length < 120 && !noteInfo.text.includes("COMPACTION_"), "compaction note stays minimal and hides the summary body");
  ok(noteInfo.messageKey.startsWith("m-") && noteInfo.rowClass.includes("message-notice"), "compaction note keeps data-message-key on its message row");
  ok(noteInfo.height <= 48 && noteInfo.width <= noteInfo.threadWidth + 1, "compaction note stays a single compact row");
  ok(!noteInfo.oldNotice && noteInfo.noticeCards === 0, "verbose compaction notice-card is gone");
  ok(!noteInfo.threadHasSummary && !noteInfo.bodyHasSummary, "full compaction summary text is absent from the DOM until opened");
  ok(!noteInfo.dialogOpen, "compaction modal stays closed before interaction");
  await app.screenshot(artifactPath("sidebar-compaction-note.png"));

  const readModal = () =>
    app.evaluate(`(() => {
      const dialog = document.querySelector('.compaction-modal[role="dialog"]');
      if (!dialog) return { present: false };
      const overlay = dialog.closest('.modal-overlay');
      const card = dialog.getBoundingClientRect();
      const body = dialog.querySelector('.compaction-modal-body');
      const markdown = body?.querySelector('.markdown');
      const style = overlay ? getComputedStyle(overlay) : null;
      const bodyStyle = body ? getComputedStyle(body) : null;
      return {
        present: true,
        title: dialog.querySelector('.modal-title')?.textContent?.trim() || '',
        subtitle: dialog.querySelector('.modal-subtitle')?.textContent?.trim() || '',
        ariaModal: dialog.getAttribute('aria-modal') || '',
        className: dialog.className,
        overlayFixed: style?.position === 'fixed',
        overlayZ: Number(style?.zIndex || 0),
        overlayCovers:
          overlay
            ? (() => {
                const r = overlay.getBoundingClientRect();
                return r.width >= window.innerWidth - 1 && r.height >= window.innerHeight - 1;
              })()
            : false,
        inViewport: card.top >= 0 && card.left >= 0 && card.bottom <= window.innerHeight + 1 && card.right <= window.innerWidth + 1,
        bodyText: body?.textContent || '',
        hasHeading: (markdown?.querySelector('h2')?.textContent || '').includes('Goal'),
        listItems: markdown?.querySelectorAll('li').length || 0,
        hasCode: (markdown?.querySelector('pre')?.textContent || '').includes('COMPACTION_CODE_MARKER'),
        scrollHeight: body?.scrollHeight || 0,
        clientHeight: body?.clientHeight || 0,
        overflowY: bodyStyle?.overflowY || '',
        closeButton: Boolean(dialog.querySelector('.modal-close')),
        footClose: Boolean(dialog.querySelector('.compaction-modal-foot button')),
        focusedInside: Boolean(document.activeElement && dialog.contains(document.activeElement)),
        noteExpanded: document.querySelector('.compaction-note')?.getAttribute('aria-expanded'),
      };
    })()`);

  // Click opens the summary modal with the full scrollable markdown.
  await app.evaluate(`document.querySelector('.compaction-note').click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.compaction-modal[role="dialog"]'))`), 4000);
  await sleep(220);
  const modal = await readModal();
  console.log("COMPACTION_MODAL", JSON.stringify({
    title: modal.title,
    subtitle: modal.subtitle,
    overlayFixed: modal.overlayFixed,
    overlayZ: modal.overlayZ,
    overlayCovers: modal.overlayCovers,
    inViewport: modal.inViewport,
    listItems: modal.listItems,
    scrollHeight: modal.scrollHeight,
    clientHeight: modal.clientHeight,
    overflowY: modal.overflowY,
    focusedInside: modal.focusedInside,
    noteExpanded: modal.noteExpanded,
  }));
  ok(modal.present && modal.title === "Context compacted" && modal.subtitle.length > 0, "clicking the note opens the Context compacted dialog");
  ok(modal.ariaModal === "true" && modal.className.includes("modal-large") && modal.className.includes("compaction-modal"), "compaction dialog uses the large ModalShell");
  ok(modal.overlayFixed && modal.overlayZ >= 100 && modal.overlayCovers && modal.inViewport, "compaction dialog renders above the thread as a fixed overlay in the viewport");
  ok(
    modal.bodyText.includes("COMPACTION_BODY_MARKER") &&
      modal.bodyText.includes("COMPACTION_DETAIL_1") &&
      modal.bodyText.includes("COMPACTION_DETAIL_26") &&
      modal.bodyText.includes("COMPACTION_FINAL_MARKER"),
    "modal renders the full compaction summary",
  );
  ok(modal.hasHeading && modal.listItems >= 26 && modal.hasCode, "modal renders summary Markdown structure (heading, list, code block)");
  ok(modal.overflowY === "auto" && modal.scrollHeight > modal.clientHeight + 20, "summary body scrolls inside the modal");
  ok(modal.closeButton && modal.footClose && modal.focusedInside, "modal exposes close controls and moves focus inside");
  ok(modal.noteExpanded === "true", "compaction note reflects its expanded dialog state");
  await app.screenshot(artifactPath("sidebar-compaction-modal.png"));

  // Escape closes and returns focus to the note.
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.compaction-modal[role="dialog"]')`), 3000);
  await sleep(150);
  const afterEscape = await app.evaluate(`(() => ({
    dialog: Boolean(document.querySelector('.compaction-modal[role="dialog"]')),
    note: Boolean(document.querySelector('.compaction-note')),
    focusedNote: document.activeElement === document.querySelector('.compaction-note'),
    expanded: document.querySelector('.compaction-note')?.getAttribute('aria-expanded'),
    summaryBackInThread: /COMPACTION_BODY_MARKER|COMPACTION_DETAIL_1|COMPACTION_FINAL_MARKER/.test((document.querySelector('.thread')?.textContent) || ''),
  }))()`);
  ok(!afterEscape.dialog && afterEscape.note && afterEscape.expanded === "false", "Escape closes the compaction modal and keeps the compact note");
  ok(afterEscape.focusedNote, "closing the compaction modal restores focus to the note");
  ok(!afterEscape.summaryBackInThread, "summary stays out of the thread after closing the modal");

  // Keyboard Enter opens; modal close button closes.
  await app.evaluate(`document.querySelector('.compaction-note')?.focus()`);
  await app.key("Enter", "Enter", 13);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.compaction-modal[role="dialog"]'))`), 3000);
  ok(true, "Enter on the compaction note opens the summary modal");
  await app.evaluate(`document.querySelector('.compaction-modal .modal-close')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.compaction-modal[role="dialog"]')`), 3000);
  ok(true, "modal close button closes the compaction modal");

  // Keyboard Space opens; backdrop click closes.
  await sleep(120);
  await app.evaluate(`document.querySelector('.compaction-note')?.focus()`);
  await app.key(" ", "Space", 32);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.compaction-modal[role="dialog"]'))`), 3000);
  ok(true, "Space on the compaction note opens the summary modal");
  await app.evaluate(`document.querySelector('.compaction-modal')?.closest('.modal-overlay')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.compaction-modal[role="dialog"]')`), 3000);
  ok(true, "backdrop click closes the compaction modal");

  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "console errors 0: " + JSON.stringify(errors.slice(0, 3)));
  ok(compactionRequests >= 1, "manual compaction produced a compactionSummary message");
  console.log("mock requests:", mock.requests.length, "compaction requests:", compactionRequests);
} catch (error) {
  console.error("TEST_ERROR", error?.stack || String(error));
  console.error("LOGS_TAIL", logs.join("").slice(-2000));
  ok(false, "unexpected error: " + (error?.message || String(error)));
} finally {
  try {
    await app?.stop();
  } catch {}
  await sleep(200);
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close();
  } catch {}
  temp.cleanup();
  finish();
  process.exit(process.exitCode || 0);
}
