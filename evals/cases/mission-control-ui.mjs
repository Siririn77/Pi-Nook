import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  typeIntoComposer,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

const { ok, finish } = createReporter("mission-control-ui");
const temp = makeTempEnv("pi-nook-mission-");
const logs = [];
let mock;
let app;

const FAST_BRIEF =
  "Goal: research CHILD_FAST mission in electron/swarm.ts. Why: verify the board and report contract. Scope & exact paths: electron/swarm.ts. Constraints & non-goals: read-only. Deliverable & output format: structured final report. Verification / definition of done: npm run eval:unit. Evidence required: file:line. Risks / pitfalls: none.";
const FAST_BRIEF_D =
  "Goal: review CHILD_FAST output in electron/swarm.ts. Why: verify DAG edges. Scope & exact paths: electron/swarm.ts. Constraints & non-goals: read-only. Deliverable & output format: structured final report. Verification / definition of done: npm run eval:unit. Evidence required: file:line. Risks / pitfalls: none.";
const PARTIAL_BRIEF =
  "Goal: slow research CHILD_PARTIAL mission in electron/swarm.ts. Why: exercise awaiting decision in Nook Office. Scope & exact paths: electron/swarm.ts. Constraints & non-goals: read-only. Deliverable & output format: structured final report. Verification / definition of done: npm run eval:unit. Evidence required: file:line. Risks / pitfalls: soft deadline.";

const FAST_REPORT = [
  "## Final report",
  "Outcome: verified mission fast",
  "Changes:",
  "- none — read-only research",
  "Verification:",
  "- `npm run eval:unit` → pass",
  "Evidence:",
  "- electron/swarm.ts:1 — mission parser",
  "Risks / blockers:",
  "- none",
  "Recommended next steps:",
  "- none",
].join("\n");

try {
  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    const last = record.lastUserText;
    const system = record.systemText || "";
    if (system.includes("Final report contract") || last.includes("Execution contract:")) {
      if (/CHILD_PARTIAL/.test(last)) {
        const partial = ["Preliminary result: partial mission findings", ...Array.from({ length: 14 }, (_, idx) => `partial line ${idx + 1}: reading electron/swarm.ts for mission evidence`)].join("\n");
        helpers.sendSlowStream(res, payload, partial, 12, 500);
        return;
      }
      helpers.sendText(res, payload, FAST_REPORT, { delayMs: 30 });
      return;
    }
    if (/MISSION_PARENT/.test(last)) {
      const lastUserIndex = record.messages.map((m) => m.role).lastIndexOf("user");
      const hasToolResult = record.messages.slice(lastUserIndex + 1).some((m) => m.role === "tool");
      if (!hasToolResult) {
        helpers.sendToolCall(res, payload, "swarm", {
          title: "Office Mission",
          tasks: [
            { id: "f", role: "researcher", task: FAST_BRIEF },
            { id: "d", role: "reviewer", task: FAST_BRIEF_D, dependsOn: ["f"] },
            { id: "p", role: "researcher", task: PARTIAL_BRIEF, timeoutMs: 1200 },
          ],
        });
      } else {
        helpers.sendText(res, payload, "MISSION_DONE");
      }
      return;
    }
    helpers.sendText(res, payload, "MOCK_REPLY");
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "88888888-8888-4888-8888-888888888888",
    prefix: "2026-02-08T00-00-00-000Z",
    turns: [{ text: "Mission seed", replyText: "Mission ready" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({ env: temp.env, cdpPort: EVAL_CDP_PORT, logBuffer: logs });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await sleep(600);

  // Turn on Swarm mode through Mission Control, then run the parent swarm tool call.
  await app.key("F6", "F6", 117);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.swarm-panel'))`), 5000);
  await app.evaluate(`document.querySelector('.swarm-mode-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.swarm-mode-btn.is-on'))`), 10000);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 3000);

  await typeIntoComposer(app, "MISSION_PARENT");
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => mock.requests.some((request) => request.lastUserText.includes("MISSION_PARENT")), 15000);
  await sleep(800);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.session-strip-office'))`), 15000);
  const peek = await app.evaluate(`(() => {
    const chip = document.querySelector('.session-strip-office');
    return { text: (chip?.innerText || '').replace(/\\s+/g, ' ').trim(), dots: chip?.querySelectorAll('.session-strip-office-dot').length || 0 };
  })()`);
  console.log("OFFICE_PEEK", JSON.stringify(peek));
  ok(peek.text.includes("Office") && peek.dots >= 1, "Session Strip shows compact Office peek while subagents are active");

  // Close chat -> reopen Office via the Session Strip peek.
  await app.evaluate(`document.querySelector('.session-strip-office')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.nook-office'))`), 8000);
  ok(true, "Office peek opens Mission Control in Office view");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.office-nook').length >= 3`), 20000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.office-nook[data-agent-id="p"].is-awaiting'))`), 20000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.office-nook.is-sleeping').length >= 2`), 20000);
  const officeInfo = await app.evaluate(`(() => {
    const office = document.querySelector('.nook-office');
    const nooks = [...document.querySelectorAll('.office-nook')].map((el) => ({
      id: el.dataset.agentId,
      zone: el.dataset.zone,
      cls: el.className,
      label: (el.getAttribute('aria-label') || '').slice(0, 90),
      poses: el.querySelectorAll('.nook-pose-wrap').length,
      activePose: el.querySelector('.nook-pose-wrap.is-active .nook-pose')?.className || '',
    }));
    const drawer = document.querySelector('.office-drawer');
    return {
      live: office?.classList.contains('is-live'),
      paused: office?.classList.contains('is-paused'),
      runningAnimations: office ? office.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length : -1,
      nooks,
      drawerOpen: Boolean(drawer),
    };
  })()`);
  console.log("OFFICE", JSON.stringify(officeInfo));
  ok(officeInfo.live === true, "office is marked live while subagents run/await");
  ok(officeInfo.nooks.length === 3, "office renders one Nook per subagent: " + officeInfo.nooks.length);
  ok(officeInfo.nooks.every((n) => n.poses === 13), "office reuses the layered Nook figure (13 poses)");
  const nookP = officeInfo.nooks.find((n) => n.id === "p");
  const nookF = officeInfo.nooks.find((n) => n.id === "f");
  const nookD = officeInfo.nooks.find((n) => n.id === "d");
  ok(nookP?.zone === "board" && /nook-pose-ask/.test(nookP?.activePose || "") && nookP.cls.includes("is-awaiting"), "awaiting subagent stands at the decision board with ask pose: " + JSON.stringify(nookP));
  ok(nookF?.zone === "bed" && /nook-pose-sleep/.test(nookF?.activePose || "") && nookF.cls.includes("is-sleeping"), "completed subagent sleeps in the bed zone: " + JSON.stringify(nookF));
  ok(nookD?.zone === "bed" && nookD.cls.includes("is-sleeping"), "dependent completed subagent also sleeps");
  await app.screenshot(artifactPath("mission-office.png"));

  // Board view: DAG layers, edges, awaiting highlight.
  await app.evaluate(`[...document.querySelectorAll('.swarm-view-switch button')].find((el) => el.textContent.includes('Board'))?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.swarm-board'))`), 5000);
  const board = await app.evaluate(`(() => {
    const root = document.querySelector('.swarm-board');
    const nodes = [...document.querySelectorAll('.swarm-board-node')].map((el) => ({ id: el.dataset.agentId, layer: Number(el.dataset.layer), awaiting: el.classList.contains('is-awaiting'), cls: el.className }));
    return {
      nodes,
      edges: document.querySelectorAll('.swarm-board-edge').length,
      awaiting: document.querySelectorAll('.swarm-board-node.is-awaiting').length,
      layers: document.querySelector('.swarm-board-canvas')?.dataset.layers,
      edgesAttr: document.querySelector('.swarm-board-canvas')?.dataset.edges,
      svg: Boolean(root?.querySelector('svg.swarm-board-edges')),
    };
  })()`);
  console.log("BOARD", JSON.stringify(board));
  ok(board.nodes.length === 3 && board.svg, "Board renders one DAG node per subagent with an SVG edge layer");
  ok(board.layers === "2" && board.edges === 1 && board.edgesAttr === "1", "Board lays out dependency layers and edge: " + JSON.stringify({ layers: board.layers, edges: board.edges }));
  const layerOf = (id) => board.nodes.find((n) => n.id === id)?.layer;
  ok(layerOf("f") === 0 && layerOf("p") === 0 && layerOf("d") === 1, "Board places dependency after its parent layer");
  ok(board.awaiting === 1 && board.nodes.find((n) => n.id === "p")?.awaiting, "Board highlights awaiting-decision node");
  await app.screenshot(artifactPath("mission-board.png"));

  // Attention bar: visible, opens Office drawer for the awaiting Nook.
  const attention = await app.evaluate(`(() => {
    const bar = document.querySelector('.swarm-attention-bar');
    return { exists: Boolean(bar), text: (bar?.innerText || '').replace(/\\s+/g, ' ').trim(), items: bar?.querySelectorAll('.swarm-attention-item').length || 0 };
  })()`);
  console.log("ATTENTION", JSON.stringify(attention));
  ok(attention.exists && attention.items >= 1 && attention.text.includes("Needs decision"), "Mission Control shows attention bar with awaiting agents");

  // Back to List, then open Office again via view switch.
  await app.evaluate(`[...document.querySelectorAll('.swarm-view-switch button')].find((el) => el.textContent.includes('Office'))?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.nook-office'))`), 5000);

  // Click awaiting Nook -> drawer Brief/Chat/Events; check full transcript + live tail.
  await app.evaluate(`document.querySelector('.office-nook[data-agent-id="p"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.office-drawer'))`), 5000);
  const brief = await app.evaluate(`(() => {
    const drawer = document.querySelector('.office-drawer');
    return { text: (drawer?.innerText || '').slice(0, 1500), tabs: [...drawer.querySelectorAll('.office-tab')].map((el) => el.textContent.trim()) };
  })()`);
  console.log("DRAWER_BRIEF", JSON.stringify({ tabs: brief.tabs, hasPartial: brief.text.includes("CHILD_PARTIAL"), hasName: /\[p\]/.test(brief.text) }));
  ok(brief.tabs.join(",") === "Brief,Chat,Report,Events", "Office drawer exposes Brief/Chat/Report/Events tabs");
  ok(brief.text.includes("CHILD_PARTIAL"), "Brief tab shows the full subagent brief");

  await app.evaluate(`document.querySelector('.office-tab:nth-child(2)')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.office-chat-entry.kind-user'))`), 12000);
  const chat = await app.evaluate(`(() => {
    const pane = document.querySelector('.office-pane-chat');
    return { text: (pane?.innerText || '').slice(0, 2000), entries: pane?.querySelectorAll('.office-chat-entry').length || 0, live: pane?.querySelectorAll('.office-chat-live-line').length || 0, kind: pane?.querySelector('.office-chat-entry')?.className || '' };
  })()`);
  console.log("DRAWER_CHAT", JSON.stringify({ entries: chat.entries, live: chat.live, kind: chat.kind, hasTask: chat.text.includes("CHILD_PARTIAL"), hasBriefLabel: chat.text.includes("Brief"), hasLiveTimeout: /soft deadline|timeout|started/i.test(chat.text) }));
  ok(chat.entries >= 1 && chat.text.includes("CHILD_PARTIAL"), "Chat tab loads the full child transcript (user brief)");
  ok(chat.kind.includes("kind-user"), "transcript styles user brief entry");
  ok(chat.live >= 1, "Chat tab merges the live event tail (tool/timeout records)");

  await app.evaluate(`document.querySelector('.office-tab:nth-child(4)')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.office-event-row'))`), 6000);
  const eventsPane = await app.evaluate(`(() => {
    const pane = document.querySelector('.office-pane-events');
    return { rows: pane?.querySelectorAll('.office-event-row').length || 0, text: (pane?.innerText || '').slice(0, 1200) };
  })()`);
  console.log("DRAWER_EVENTS", JSON.stringify({ rows: eventsPane.rows, hasTimeout: /soft deadline|awaiting decision/i.test(eventsPane.text) }));
  await app.screenshot(artifactPath("mission-office-drawer.png"));
  ok(eventsPane.rows >= 2 && /soft deadline|awaiting decision/i.test(eventsPane.text), "Events tab replays timeline including soft timeout");

  // Completed Nook report: structured final report + transcript.
  await app.evaluate(`document.querySelector('.office-nook[data-agent-id="f"]')?.click()`);
  await sleep(120);
  await app.evaluate(`[...document.querySelectorAll('.office-tab')].find((el) => el.textContent.trim() === 'Report')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.office-report'))`), 5000);
  const report = await app.evaluate(`(() => {
    const pane = document.querySelector('.office-pane-report');
    return { text: (pane?.innerText || '').slice(0, 1200), report: Boolean(pane?.querySelector('.office-report')) };
  })()`);
  console.log("DRAWER_REPORT", JSON.stringify({ report: report.report, hasOutcome: report.text.includes("Outcome"), hasVerified: report.text.includes("verified mission fast"), hasEvidence: report.text.includes("electron/swarm.ts:1") }));
  ok(report.report && report.text.includes("Outcome") && report.text.includes("verified mission fast"), "Report tab renders the structured final report");
  ok(report.text.includes("electron/swarm.ts:1"), "Report tab includes evidence lines");

  await app.evaluate(`[...document.querySelectorAll('.office-tab')].find((el) => el.textContent.trim() === 'Chat')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.office-chat-entry.kind-assistant'))`), 10000);
  const fullChat = await app.evaluate(`(document.querySelector('.office-pane-chat')?.innerText || '').includes('verified mission fast')`);
  ok(fullChat, "Chat tab shows the completed subagent assistant answer from JSONL transcript");

  // Live actions: select awaiting p, extend, open steer form, then recall -> sits on couch.
  await app.evaluate(`document.querySelector('.office-nook[data-agent-id="p"]')?.click()`);
  await sleep(150);
  const actionLabels = await app.evaluate(`[...document.querySelectorAll('.office-drawer-actions button')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim())`);
  console.log("DRAWER_ACTIONS", JSON.stringify(actionLabels));
  ok(actionLabels.some((label) => label.includes("Extend")) && actionLabels.some((label) => label.includes("Recall")), "Office drawer exposes Extend and Recall actions");
  ok(actionLabels.some((label) => label.includes("Steer")) && actionLabels.some((label) => label.includes("Cancel")), "Office drawer exposes Steer and Cancel actions");
  await app.evaluate(`[...document.querySelectorAll('.office-drawer-actions button')].find((el) => el.textContent.includes('Extend'))?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.office-nook[data-agent-id="p"]')?.classList.contains('is-awaiting')`), 10000);
  const afterExtend = await app.evaluate(`(() => {
    const nook = document.querySelector('.office-nook[data-agent-id="p"]');
    const drawer = document.querySelector('.office-drawer');
    return { cls: nook?.className || '', zone: nook?.dataset.zone, text: (drawer?.innerText || '').slice(0, 300), hasExtendToastOrStatus: /Running|Extended|Extend/i.test(drawer?.innerText || '') };
  })()`);
  console.log("AFTER_EXTEND", JSON.stringify(afterExtend));
  ok(afterExtend.zone === "desk" && afterExtend.cls.includes("status-running"), "Extend resolves awaiting decision and moves Nook back to desk");
  await app.screenshot(artifactPath("mission-office-desk.png"));
  await app.evaluate(`[...document.querySelectorAll('.office-drawer-actions button')].find((el) => el.textContent.includes('Steer'))?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.office-steer-input'))`), 3000);
  ok(true, "Steer opens an inline guidance form from the Office drawer");
  await app.evaluate(`[...document.querySelectorAll('.office-drawer-actions button')].find((el) => el.textContent.includes('Recall'))?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.office-nook[data-agent-id="p"]')?.dataset.zone === 'couch'`), 12000);
  const afterRecall = await app.evaluate(`(() => {
    const nook = document.querySelector('.office-nook[data-agent-id="p"]');
    const office = document.querySelector('.nook-office');
    return { zone: nook?.dataset.zone, cls: nook?.className || '', sleeping: nook?.classList.contains('is-sleeping'), live: office?.classList.contains('is-live'), label: nook?.getAttribute('title') || '' };
  })()`);
  console.log("AFTER_RECALL", JSON.stringify(afterRecall));
  ok(afterRecall.zone === "couch" && !afterRecall.sleeping && afterRecall.cls.includes("status-recalled"), "Recalled partial Nook sits on the couch (not asleep)");
  ok(afterRecall.live === false, "office drops to idle (is-live off) once no subagents remain active => no idle animations");
  await app.screenshot(artifactPath("mission-office-recalled.png"));

  // Live ToolCard in chat: awaiting actions + Open Office link.
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 4000);
  await sleep(250);
  // The completed parent turn may already show MISSION_DONE; the swarm tool result remains in chat.
  const card = await app.evaluate(`(() => {
    const cards = [...document.querySelectorAll('.tool-card')];
    const swarmCard = cards.find((el) => (el.innerText || '').toLowerCase().includes('office mission')) || cards.find((el) => el.querySelector('.swarm-tool-open'));
    if (!swarmCard) return null;
    swarmCard.querySelector('.tool-card-toggle')?.click();
    return { text: (swarmCard.innerText || '').slice(0, 900), hasOffice: Boolean(swarmCard.querySelector('.swarm-tool-office')) };
  })()`);
  await sleep(200);
  const cardActions = await app.evaluate(`(() => {
    const cards = [...document.querySelectorAll('.tool-card')];
    const swarmCard = cards.find((el) => (el.innerText || '').toLowerCase().includes('office mission')) || cards.find((el) => el.querySelector('.swarm-tool-open'));
    return { actions: swarmCard ? [...swarmCard.querySelectorAll('.swarm-tool-agent-actions button')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()) : [], hasOffice: Boolean(swarmCard?.querySelector('.swarm-tool-office')), hasOpen: Boolean(swarmCard?.querySelector('.swarm-tool-open')), text: (swarmCard?.innerText || '').slice(0, 700) };
  })()`);
  console.log("CHAT_CARD", JSON.stringify({ hasOffice: cardActions.hasOffice, hasOpen: cardActions.hasOpen, actions: cardActions.actions, text: cardActions.text.slice(0, 260) }));
  ok(Boolean(card) && cardActions.hasOpen && cardActions.hasOffice, "swarm ToolCard links to Mission Control and Nook Office");
  ok(cardActions.actions.some((label) => label.includes("Recall partial")) || cardActions.text.includes("Final report"), "live ToolCard renders agent actions/final report after awaiting decision");

  await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await app.key("F6", "F6", 117);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.swarm-panel'))`), 5000);
  await app.evaluate(`[...document.querySelectorAll('.swarm-view-switch button')].find((el) => el.textContent.includes('Office'))?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.nook-office'))`), 5000);
  const narrow = await app.evaluate(`(() => {
    const modal = document.querySelector('.modal-card');
    const office = document.querySelector('.nook-office');
    return { overflow: modal ? modal.scrollWidth - modal.clientWidth : 999, officeOverflow: office ? office.scrollWidth - office.clientWidth : 999, docOverflow: document.documentElement.scrollWidth - window.innerWidth };
  })()`);
  console.log("NARROW", JSON.stringify(narrow));
  ok(narrow.docOverflow <= 1 && narrow.officeOverflow <= 1, "1024x600 Office has no horizontal overflow: " + JSON.stringify(narrow));
  await app.screenshot(artifactPath("mission-office-1024.png"));

  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "no renderer errors during Mission Control flow: " + JSON.stringify(errors.slice(0, 4)));
} catch (error) {
  console.error("TEST_ERROR", error);
  console.error(logs.join("").slice(-2000));
  ok(false, "unexpected error: " + (error?.message || error));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  finish();
  process.exit(process.exitCode || 0);
}
