/**
 * swarm-delegation — real embedded Pi parent + SwarmRuntime + mock provider:
 *  1) parent calls subagent → real child Pi process → child model request →
 *     parent result → toolExecution UI → Mission Control → Nook swarm pose.
 *  2) swarm DAG: 2 parallel children + dependsOn handoff (dependency output
 *     reaches the child prompt); Mission Control and tool card show 3 agents.
 *  3) Sole control: hook blocks subagent, no child process is created.
 *  4) Ask/Plan + Swarm: delegation is available, edit/write stay blocked.
 *  5) Plan + Swarm → Build + Swarm: tool baseline survives mode switches.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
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

const { ok, finish, failures } = createReporter("swarm-delegation");
const temp = makeTempEnv("pi-nook-swarm-delegation-");
const logs = [];
let app;
let mock;

let activeChildren = 0;
let maxActiveChildren = 0;
let forbiddenChildSeen = false;

function childReply(res, payload, helpers, text, delay, usage) {
  activeChildren += 1;
  maxActiveChildren = Math.max(maxActiveChildren, activeChildren);
  res.on("close", () => {
    activeChildren = Math.max(0, activeChildren - 1);
  });
  const send = () => {
    if (res.destroyed || res.writableEnded) return;
    helpers.sendText(res, payload, text, { delayMs: 10, usage });
  };
  if (delay > 0) setTimeout(send, delay);
  else send();
}

function childStreamingReply(res, payload, helpers, prelim, holdMs) {
  activeChildren += 1;
  maxActiveChildren = Math.max(maxActiveChildren, activeChildren);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeChildren = Math.max(0, activeChildren - 1);
  };
  res.on("close", release);
  helpers.startStream(res);
  res.write(helpers.chunk(payload, { role: "assistant", content: "" }));
  const t1 = setTimeout(() => {
    if (!res.destroyed && !res.writableEnded) res.write(helpers.chunk(payload, { content: prelim }));
  }, 150);
  const t2 = setTimeout(() => {
    if (res.destroyed || res.writableEnded) return;
    res.write(helpers.chunk(payload, { content: " final" }));
    res.write(helpers.chunk(payload, {}, "stop", { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 }));
    setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) {
        res.write("data: [DONE]\n\n");
        res.end();
      }
      release();
    }, 20);
  }, holdMs);
  const cleanup = () => {
    clearTimeout(t1);
    clearTimeout(t2);
  };
  res.on("close", cleanup);
}

function isChildRequest(record) {
  return /(?:^|["\\])Task:\s/.test(String(record.lastUserText || ""));
}

function parentRequestsFor(text) {
  return mock.requests.filter((record) => !isChildRequest(record) && String(record.lastUserText || "").includes(text));
}

function childRequestsFor(marker) {
  return mock.requests.filter((record) => isChildRequest(record) && String(record.lastUserText || "").includes(marker));
}

async function submit(text) {
  await typeIntoComposer(app, text);
  await app.key("Enter", "Enter", 13, "\r");
}

async function selectAgent(label) {
  await app.evaluate(`document.querySelector('.composer-chip-agent')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await app.evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === ${JSON.stringify(label)})?.click()`);
  const chipLabel = label === "Sole Agent" ? "Sole" : label;
  await waitFor(() => app.evaluate(`(document.querySelector('.composer-chip-agent .composer-chip-label')?.textContent || '') === ${JSON.stringify(chipLabel)}`), 5000);
  await waitFor(
    () =>
      app.evaluate(`(async () => {
        try {
          const r = await window.piDesktop.rpc.command({ type: 'get_entries' });
          const e = [...(r.entries || [])].reverse().find((x) => x.type === 'custom' && x.customType === 'swarm-mode');
          return Boolean(e && e.data && e.data.active === ${label === "Swarm"});
        } catch { return false; }
      })()`),
    6000,
  );
  await sleep(120);
}

async function selectMode(label) {
  await app.evaluate(`document.querySelector('.composer-chip-mode')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await app.evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === ${JSON.stringify(label)})?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.composer-chip-mode .composer-chip-label')?.textContent || '') === ${JSON.stringify(label)}`), 5000);
  await waitFor(
    () =>
      app.evaluate(`(async () => {
        try {
          const r = await window.piDesktop.rpc.command({ type: 'get_entries' });
          const e = [...(r.entries || [])].reverse().find((x) => x.type === 'custom' && x.customType === 'plan-mode');
          return Boolean(e && e.data && e.data.mode === ${JSON.stringify(label.toLowerCase())});
        } catch { return false; }
      })()`),
    6000,
  );
  await sleep(120);
}

async function nookState() {
  return app.evaluate(`(() => {
    const root = document.querySelector('.nook-companion');
    const active = root?.querySelector('.nook-pose-wrap.is-active .nook-pose');
    return { state: root?.dataset.state || '', pose: active?.getAttribute('class') || '' };
  })()`);
}

async function openMissionControl() {
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', code: 'F6', bubbles: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.swarm-panel'))`), 5000);
  await sleep(250);
}

async function closeModal() {
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.swarm-panel') && !document.querySelector('.modal-backdrop')`), 4000);
  await sleep(120);
}

async function swarmGroups() {
  return app.evaluate(`window.piDesktop.swarm.list()`);
}

async function toolResultFor(toolName) {
  return app.evaluate(`(async () => {
    const r = await window.piDesktop.rpc.command({ type: 'get_messages' });
    const msg = [...(r.messages || [])].reverse().find((m) => m.role === 'toolResult' && m.toolName === ${JSON.stringify(toolName)});
    if (!msg) return null;
    return { isError: Boolean(msg.isError), text: JSON.stringify(msg.content || ''), details: msg.details || null };
  })()`);
}

async function expandToolCard(marker) {
  const collapsed = await app.evaluate(`(() => {
    const card = [...document.querySelectorAll('.tool-card')].find((el) => (el.innerText || '').includes(${JSON.stringify(marker)}));
    if (!card) return null;
    return {
      preview: card.querySelector('.swarm-tool-preview')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      lines: card.querySelectorAll('.swarm-tool-preview .swarm-tool-agent-line').length,
      isOpen: card.classList.contains('is-open'),
    };
  })()`);
  await app.evaluate(`(() => {
    const card = [...document.querySelectorAll('.tool-card')].find((el) => (el.innerText || '').includes(${JSON.stringify(marker)}));
    const toggle = card?.querySelector('.tool-card-toggle');
    if (toggle && card && !card.classList.contains('is-open')) toggle.click();
  })()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const card = [...document.querySelectorAll('.tool-card')].find((el) => (el.innerText || '').includes(${JSON.stringify(marker)}));
        return Boolean(card && card.classList.contains('is-open') && card.querySelector('.swarm-tool-body'));
      })()`),
    5000,
  );
  await sleep(120);
  const expanded = await app.evaluate(`(() => {
    const card = [...document.querySelectorAll('.tool-card')].find((el) => (el.innerText || '').includes(${JSON.stringify(marker)}));
    if (!card) return null;
    return {
      summary: card.querySelector('.tool-summary')?.innerText || '',
      mode: card.querySelector('.swarm-tool-mode')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      agents: card.querySelectorAll('.swarm-tool-agent').length,
      outputs: [...card.querySelectorAll('.swarm-tool-agent-output')].map((el) => el.innerText),
      errors: [...card.querySelectorAll('.swarm-tool-agent-error')].map((el) => el.innerText),
      hasOpen: Boolean(card.querySelector('.swarm-tool-open')),
      text: card.innerText.replace(/\\s+/g, ' ').slice(0, 700),
    };
  })()`);
  return expanded ? { ...expanded, collapsed } : { collapsed };
}

try {
  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    const last = String(record.lastUserText || "");
    const lastUserIndex = record.messages.map((m) => m.role).lastIndexOf("user");
    const hasToolResult = record.messages.slice(lastUserIndex + 1).some((m) => m.role === "tool");
    const isChild = isChildRequest(record);

    if (isChild) {
      if (/Task: CHILD_SUBAGENT/.test(last)) {
        childReply(res, payload, helpers, "SUBAGENT_CHILD_RESULT", 1000, { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110 });
        return;
      }
      if (/Task: PLAN_DELEGATE_CHILD/.test(last)) {
        childReply(res, payload, helpers, "PLAN_CHILD_RESULT", 350, { prompt_tokens: 70, completion_tokens: 20, total_tokens: 90 });
        return;
      }
      if (/Task: SWARM_A/.test(last)) {
        childReply(res, payload, helpers, "ALPHA_OUT", 450, { prompt_tokens: 90, completion_tokens: 30, total_tokens: 120 });
        return;
      }
      if (/Task: SWARM_C/.test(last)) {
        childReply(res, payload, helpers, "GAMMA_OUT", 450, { prompt_tokens: 85, completion_tokens: 25, total_tokens: 110 });
        return;
      }
      if (/Task: SWARM_B/.test(last)) {
        const sawAlpha = /ALPHA_OUT/.test(record.userTexts.join("\n"));
        childReply(res, payload, helpers, sawAlpha ? "BETA_OUT_SAW_A" : "BETA_OUT_NO_A", 80, { prompt_tokens: 110, completion_tokens: 35, total_tokens: 145 });
        return;
      }
      if (/Task: CHILD_SOFT/.test(last)) {
        childStreamingReply(res, payload, helpers, "Preliminary result: soft partial", 8000);
        return;
      }
      if (/Task: CHILD_SHOULD_NOT_RUN|Task: PLAN_REJECT_CHILD/.test(last)) {
        forbiddenChildSeen = true;
        childReply(res, payload, helpers, "FORBIDDEN_CHILD_RAN", 60, { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 });
        return;
      }
      helpers.sendText(res, payload, "CHILD_UNKNOWN", { delayMs: 10 });
      return;
    }

    if (/DELEGATE_SUBAGENT/.test(last)) {
      if (!hasToolResult) helpers.sendToolCall(res, payload, "subagent", { task: "CHILD_SUBAGENT investigate README", role: "researcher", title: "Subagent Mission" });
      else helpers.sendText(res, payload, "PARENT_SUBAGENT_DONE", { delayMs: 15, usage: { prompt_tokens: 200, completion_tokens: 20, total_tokens: 220 } });
      return;
    }
    if (/DELEGATE_DAG/.test(last)) {
      if (!hasToolResult) {
        helpers.sendToolCall(res, payload, "swarm", {
          title: "Delegation DAG",
          concurrency: 3,
          tasks: [
            { id: "a", role: "researcher", task: "SWARM_A research task" },
            { id: "b", role: "reviewer", task: "SWARM_B review task", dependsOn: ["a"] },
            { id: "c", role: "researcher", task: "SWARM_C independent task" },
          ],
        });
      } else {
        helpers.sendText(res, payload, "PARENT_DAG_DONE", { delayMs: 15, usage: { prompt_tokens: 260, completion_tokens: 25, total_tokens: 285 } });
      }
      return;
    }
    if (/TRY_SOLE_SUBAGENT/.test(last)) {
      const canDelegate = record.tools.includes("subagent") || record.tools.includes("swarm");
      if (canDelegate && !hasToolResult) helpers.sendToolCall(res, payload, "subagent", { task: "CHILD_SHOULD_NOT_RUN", role: "researcher" });
      else helpers.sendText(res, payload, "PARENT_SOLE_DONE", { delayMs: 15, usage: { prompt_tokens: 150, completion_tokens: 15, total_tokens: 165 } });
      return;
    }
    if (/PLAN_DELEGATE/.test(last)) {
      if (!hasToolResult) helpers.sendToolCall(res, payload, "subagent", { task: "PLAN_DELEGATE_CHILD inspect", role: "researcher" });
      else helpers.sendText(res, payload, "PARENT_PLAN_DONE", { delayMs: 15, usage: { prompt_tokens: 180, completion_tokens: 18, total_tokens: 198 } });
      return;
    }
    if (/PLAN_REJECT_CODER/.test(last)) {
      if (!hasToolResult) helpers.sendToolCall(res, payload, "subagent", { task: "PLAN_REJECT_CHILD edit code", role: "coder", isolation: "worktree" });
      else helpers.sendText(res, payload, "PARENT_REJECT_DONE", { delayMs: 15, usage: { prompt_tokens: 160, completion_tokens: 16, total_tokens: 176 } });
      return;
    }
    if (/SOFT_TIMEOUT/.test(last)) {
      if (!hasToolResult) {
        helpers.sendToolCall(res, payload, "subagent", { task: "CHILD_SOFT investigate slowly", role: "researcher", title: "Soft Decision", timeoutMs: 1200 });
      } else {
        helpers.sendText(res, payload, "PARENT_SAW_DECISION", { delayMs: 15, usage: { prompt_tokens: 170, completion_tokens: 16, total_tokens: 186 } });
      }
      return;
    }
    if (/CHECK_ASK_SWARM|CHECK_BUILD_SWARM/.test(last)) {
      helpers.sendText(res, payload, "PROMPT_CHECK_DONE", { delayMs: 15, usage: { prompt_tokens: 140, completion_tokens: 12, total_tokens: 152 } });
      return;
    }
    helpers.sendText(res, payload, "MOCK_REPLY", { delayMs: 10 });
  });

  writeMockModelFiles(temp.agentDir, mock.url);
  mkdirSync(temp.workspace, { recursive: true });
  writeFileSync(path.join(temp.workspace, "README.md"), "# swarm delegation fixture\n");
  execFileSync("git", ["init", "-q"], { cwd: temp.workspace });
  execFileSync("git", ["-C", temp.workspace, "add", "-A"]);
  execFileSync("git", ["-C", temp.workspace, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init"]);

  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a",
    turns: [{ text: "hello", replyText: "Hi" }],
  });
  writePrefs(temp.xdg, { sessionPath: session.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 15000);
  await sleep(700);

  // -------------------------------------------------------------------------
  // 1) Swarm mode + real subagent parent → bridge → child Pi → parent result
  // -------------------------------------------------------------------------
  await selectAgent("Swarm");
  const subChildBefore = childRequestsFor("CHILD_SUBAGENT").length;
  const beforeSub = mock.requests.length;
  const beforeGroups = (await swarmGroups()).length;
  await submit("DELEGATE_SUBAGENT");
  await waitFor(() => mock.requests.length > beforeSub, 12000);
  const nookSwarm = await waitFor(async () => {
    const state = await nookState();
    return state.state === "swarm" ? state : null;
  }, 8000, 60);
  ok(nookSwarm.state === "swarm" && nookSwarm.pose.includes("nook-pose-swarm"), "running subagent puts Nook into swarm pose");
  await app.screenshot(artifactPath("swarm-delegation-subagent.png"));

  await waitFor(() => childRequestsFor("CHILD_SUBAGENT").length > subChildBefore, 15000, 80);
  await waitFor(() => parentRequestsFor("DELEGATE_SUBAGENT").length >= 2, 30000, 80);
  await waitReady(app, 30000);
  await sleep(250);

  const parentSub = parentRequestsFor("DELEGATE_SUBAGENT");
  const firstSubReq = parentSub[0];
  const childSub = childRequestsFor("CHILD_SUBAGENT").at(-1);
  ok(Boolean(firstSubReq) && firstSubReq.tools.includes("subagent") && firstSubReq.tools.includes("swarm") && firstSubReq.tools.includes("swarm_control"), "Swarm parent request exposes subagent/swarm/swarm_control tools");
  ok(Boolean(firstSubReq) && firstSubReq.systemText.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="swarm"/>'), "Swarm parent gets runtime_state delegation=swarm");
  ok(Boolean(childSub), "embedded Pi spawned a real child process that called the mock provider");
  ok(Boolean(childSub) && childSub.tools.includes("read") && !childSub.tools.includes("edit") && !childSub.tools.includes("write"), "researcher child gets read-only tools");
  ok(Boolean(childSub) && !childSub.tools.includes("subagent") && !childSub.tools.includes("swarm") && !childSub.tools.includes("swarm_control"), "nested delegation tools are absent in child");
  ok(Boolean(childSub) && childSub.systemText.includes("Role: researcher") && /READ-ONLY/.test(childSub.systemText), "child Pi receives researcher role prompt");
  ok(Boolean(childSub) && /CHILD_SUBAGENT investigate README/.test(childSub.lastUserText), "child prompt carries the delegated task");

  const parentSubResult = await toolResultFor("subagent");
  ok(Boolean(parentSubResult) && parentSubResult.isError === false, "parent receives a successful subagent tool result");
  ok(Boolean(parentSubResult) && parentSubResult.text.includes("SUBAGENT_CHILD_RESULT"), "parent tool result contains real child output");
  const groupsAfterSub = await swarmGroups();
  const subGroup = groupsAfterSub.find((g) => g.title === "Subagent Mission") || groupsAfterSub.find((g) => g.title === "Subagent");
  ok(groupsAfterSub.length > beforeGroups && Boolean(subGroup), "SwarmRuntime records the real subagent group");
  ok(Boolean(subGroup) && subGroup.status === "completed" && subGroup.agents.length === 1 && subGroup.agents[0].status === "completed", "subagent group and child completed");
  ok(Boolean(subGroup) && (subGroup.agents[0].output || "").includes("SUBAGENT_CHILD_RESULT"), "runtime group stores child output");

  const subCard = await expandToolCard("CHILD_SUBAGENT");
  ok(Boolean(subCard) && subCard.mode.startsWith("Subagent"), "chat renders the subagent toolExecution card");
  ok(Boolean(subCard) && subCard.agents === 1 && subCard.outputs.some((text) => text.includes("SUBAGENT_CHILD_RESULT")), "expanded tool card shows child output");
  ok(Boolean(subCard) && subCard.hasOpen, "subagent card offers Open Mission Control");

  await openMissionControl();
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const g = [...document.querySelectorAll('.swarm-group')].find((el) => (el.querySelector('.swarm-group-title')?.innerText || '').includes('Subagent'));
        return Boolean(g && g.querySelectorAll('.swarm-agent').length === 1);
      })()`),
    6000,
  );
  const missionSub = await app.evaluate(`(() => {
    const g = [...document.querySelectorAll('.swarm-group')].find((el) => (el.querySelector('.swarm-group-title')?.innerText || '').includes('Subagent'));
    return { title: g?.querySelector('.swarm-group-title')?.innerText || '', cls: g?.className || '', agents: [...(g?.querySelectorAll('.swarm-agent') || [])].map((a) => ({ cls: a.className, role: a.querySelector('.swarm-role-chip')?.innerText.trim() || '', task: a.querySelector('.swarm-agent-task')?.innerText || '' })) };
  })()`);
  ok(missionSub.cls.includes("status-completed") && missionSub.agents.length === 1 && missionSub.agents[0].role === "researcher", "Mission Control shows completed researcher subagent");
  await closeModal();

  // -------------------------------------------------------------------------
  // 2) Swarm DAG: parallel children + dependsOn handoff
  // -------------------------------------------------------------------------
  activeChildren = 0;
  maxActiveChildren = 0;
  const beforeDag = mock.requests.length;
  await submit("DELEGATE_DAG");
  await waitFor(() => mock.requests.length > beforeDag, 12000);
  await waitFor(() => parentRequestsFor("DELEGATE_DAG").length >= 2, 40000, 80);
  await waitReady(app, 30000);
  await sleep(250);

  const dagA = childRequestsFor("SWARM_A").at(-1);
  const dagB = childRequestsFor("SWARM_B").at(-1);
  const dagC = childRequestsFor("SWARM_C").at(-1);
  ok(Boolean(dagA && dagB && dagC), "swarm DAG spawned three real child requests");
  ok(maxActiveChildren >= 2, "independent tasks ran in parallel (max active children " + maxActiveChildren + ")");
  ok(Boolean(dagA) && Boolean(dagC) && dagA.tools.includes("read") && dagC.tools.includes("read"), "researcher children stay read-only");
  ok(Boolean(dagB) && !dagB.tools.includes("edit") && !dagB.tools.includes("write"), "reviewer child is read-only");
  ok(Boolean(dagB) && /ALPHA_OUT/.test(dagB.lastUserText), "dependsOn context passes ALPHA_OUT into reviewer prompt");
  const dagResult = await toolResultFor("swarm");
  ok(Boolean(dagResult) && dagResult.isError === false, "parent swarm tool result succeeds");
  ok(Boolean(dagResult) && dagResult.text.includes("BETA_OUT_SAW_A") && dagResult.text.includes("ALPHA_OUT") && dagResult.text.includes("GAMMA_OUT"), "parent swarm result carries all child outputs");

  const dagGroup = (await swarmGroups()).find((g) => g.title === "Delegation DAG");
  ok(Boolean(dagGroup) && dagGroup.status === "completed" && dagGroup.agents.length === 3 && dagGroup.agents.every((a) => a.status === "completed"), "DAG group completed with three agents");
  ok(Boolean(dagGroup) && dagGroup.agents.find((a) => a.id === "b")?.output.includes("BETA_OUT_SAW_A"), "dependent agent saw ALPHA_OUT");

  const dagCard = await expandToolCard("SWARM_A");
  ok(Boolean(dagCard) && dagCard.mode.startsWith("Swarm") && dagCard.agents === 3, "swarm tool card shows three agents");
  ok(Boolean(dagCard) && dagCard.collapsed.lines === 3 && dagCard.collapsed.preview.includes("SWARM_A") && dagCard.collapsed.preview.includes("SWARM_B") && dagCard.collapsed.preview.includes("SWARM_C"), "collapsed swarm preview lists all three tasks");
  ok(Boolean(dagCard) && dagCard.outputs.some((text) => text.includes("ALPHA_OUT")) && dagCard.outputs.some((text) => text.includes("BETA_OUT_SAW_A")), "swarm card shows child outputs");

  await openMissionControl();
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const g = [...document.querySelectorAll('.swarm-group')].find((el) => (el.querySelector('.swarm-group-title')?.innerText || '') === 'Delegation DAG');
        return Boolean(g && g.querySelectorAll('.swarm-agent').length === 3);
      })()`),
    6000,
  );
  const missionDag = await app.evaluate(`(() => {
    const g = [...document.querySelectorAll('.swarm-group')].find((el) => (el.querySelector('.swarm-group-title')?.innerText || '') === 'Delegation DAG');
    return { cls: g?.className || '', roles: [...(g?.querySelectorAll('.swarm-agent .swarm-role-chip') || [])].map((el) => el.innerText.trim()), tasks: [...(g?.querySelectorAll('.swarm-agent .swarm-agent-task') || [])].map((el) => el.innerText) };
  })()`);
  ok(missionDag.cls.includes("status-completed") && missionDag.roles.join(",") === "researcher,reviewer,researcher", "Mission Control shows all DAG roles");
  ok(missionDag.tasks.some((task) => task.includes("SWARM_A")) && missionDag.tasks.some((task) => task.includes("SWARM_B")) && missionDag.tasks.some((task) => task.includes("SWARM_C")), "Mission Control shows all DAG tasks");
  await app.screenshot(artifactPath("swarm-delegation-dag.png"));
  await closeModal();

  // -------------------------------------------------------------------------
  // 3) Sole control: hook blocks delegation, no child is created
  // -------------------------------------------------------------------------
  await selectAgent("Sole Agent");
  const groupsBeforeSole = (await swarmGroups()).length;
  const beforeSole = mock.requests.length;
  await submit("TRY_SOLE_SUBAGENT");
  await waitFor(() => mock.requests.length > beforeSole, 12000);
  await waitFor(() => parentRequestsFor("TRY_SOLE_SUBAGENT").length >= 1, 20000, 80);
  await waitReady(app, 20000);
  await sleep(200);
  const soleParent = parentRequestsFor("TRY_SOLE_SUBAGENT")[0];
  ok(Boolean(soleParent) && soleParent.systemText.includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "Sole request prompt says no delegation");
  ok(Boolean(soleParent) && soleParent.systemText.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="sole"/>'), "Sole request runtime_state delegation=sole");
  ok(Boolean(soleParent) && !soleParent.tools.includes("subagent") && !soleParent.tools.includes("swarm") && !soleParent.tools.includes("swarm_control"), "Sole request hides delegation and control tools");
  ok(Boolean(soleParent) && !soleParent.systemText.includes("## subagent") && !soleParent.systemText.includes("## swarm") && !soleParent.systemText.includes("## swarm_control"), "Sole tools_catalog excludes delegation tools");
  ok(forbiddenChildSeen === false && childRequestsFor("CHILD_SHOULD_NOT_RUN").length === 0, "Sole Agent never spawns a child Pi process");
  ok((await swarmGroups()).length === groupsBeforeSole, "Sole Agent creates no swarm group");

  // -------------------------------------------------------------------------
  // 4) Ask / Plan + Swarm: read-only research delegation available, edits off
  // -------------------------------------------------------------------------
  await selectAgent("Swarm");
  await selectMode("Ask");
  const beforeAsk = mock.requests.length;
  await submit("CHECK_ASK_SWARM");
  await waitFor(() => mock.requests.length > beforeAsk, 12000);
  await waitFor(() => parentRequestsFor("CHECK_ASK_SWARM").length >= 1, 12000, 80);
  await waitReady(app, 20000);
  await sleep(150);
  const askReq = parentRequestsFor("CHECK_ASK_SWARM")[0];
  const askAll = JSON.stringify(askReq?.allMessages || []);
  ok(Boolean(askReq) && askReq.systemText.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="swarm"/>'), "Ask+Swarm runtime_state combines mode and delegation=swarm");
  ok(Boolean(askReq) && askAll.includes("CURRENT MODE: ASK MODE") && askAll.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)") && askAll.includes("role researcher or reviewer"), "Ask+Swarm prompt sections expose read-only delegation contract");
  ok(Boolean(askReq) && askReq.tools.includes("subagent") && askReq.tools.includes("swarm") && askReq.tools.includes("swarm_control"), "Ask+Swarm exposes subagent/swarm/swarm_control");
  ok(Boolean(askReq) && !askReq.tools.includes("edit") && !askReq.tools.includes("write") && !askReq.tools.includes("bash") && !askReq.tools.includes("plan"), "Ask+Swarm still hides edit/write/bash/plan");
  ok(Boolean(askReq) && askReq.systemText.includes("## subagent") && askReq.systemText.includes("## swarm") && askReq.systemText.includes("## swarm_control") && !/## edit\b/.test(askReq.systemText), "Ask+Swarm tools_catalog matches active tools");

  await selectMode("Plan");
  const planChildBefore = childRequestsFor("PLAN_DELEGATE_CHILD").length;
  const beforePlan = mock.requests.length;
  await submit("PLAN_DELEGATE");
  await waitFor(() => mock.requests.length > beforePlan, 12000);
  await waitFor(() => parentRequestsFor("PLAN_DELEGATE").length >= 2, 30000, 80);
  await waitReady(app, 30000);
  await sleep(200);
  const planReq = parentRequestsFor("PLAN_DELEGATE")[0];
  const planResult = await toolResultFor("subagent").catch(() => null);
  const planAll = JSON.stringify(planReq?.allMessages || []);
  ok(Boolean(planReq) && planReq.systemText.includes('<runtime_state mode="plan" edits="off" plan_tool="on" delegation="swarm"/>'), "Plan+Swarm runtime_state combines mode and delegation=swarm");
  ok(Boolean(planReq) && planReq.tools.includes("plan") && !planReq.tools.includes("edit") && !planReq.tools.includes("write") && !planReq.tools.includes("bash"), "Plan+Swarm keeps plan tool and hides edit/write/bash");
  ok(Boolean(planReq) && planReq.tools.includes("subagent") && planReq.tools.includes("swarm") && planReq.tools.includes("swarm_control"), "Plan+Swarm exposes subagent/swarm/swarm_control");
  ok(Boolean(planReq) && planAll.includes("CURRENT MODE: PLAN MODE") && planAll.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)") && planAll.includes("role researcher or reviewer"), "Plan+Swarm request reminder exposes read-only delegation contract");
  ok(childRequestsFor("PLAN_DELEGATE_CHILD").length > planChildBefore, "Plan+Swarm spawns a real child Pi process for researcher delegation");
  const planChild = childRequestsFor("PLAN_DELEGATE_CHILD").at(-1);
  const planChildTools = planChild?.tools || [];
  ok(Boolean(planChild) && planChildTools.includes("read") && planChildTools.includes("grep") && planChildTools.includes("find") && planChildTools.includes("ls"), "Plan+Swarm child gets read-only inspection tools");
  ok(Boolean(planChild) && !planChildTools.includes("edit") && !planChildTools.includes("write") && !planChildTools.includes("bash") && !planChildTools.includes("plan") && !planChildTools.includes("todo") && !planChildTools.includes("memory"), "Plan+Swarm child excludes mutating/state tools (edit/write/bash/plan/todo/memory)");
  ok(Boolean(planChild) && !planChildTools.includes("swarm") && !planChildTools.includes("subagent") && !planChildTools.includes("swarm_control") && !planChildTools.includes("nook_config") && !planChildTools.includes("browser"), "Plan+Swarm child excludes nested delegation, nook_config and browser tools");
  ok(Boolean(planChild) && /Role: researcher/.test(planChild.systemText) && /READ-ONLY/.test(planChild.systemText) && /Ask\/Plan read-only research mode/.test(planChild.systemText), "Plan+Swarm child system prompt enforces read-only researcher contract");
  ok(Boolean(planResult) && planResult.isError === false && String(planResult.text || "").includes("PLAN_CHILD_RESULT"), "Plan+Swarm read-only delegation returns child output");
  ok(Boolean(planReq) && planReq.systemText.includes("## plan") && planReq.systemText.includes("## subagent") && planReq.systemText.includes("## swarm_control") && !/## write\b/.test(planReq.systemText), "Plan+Swarm tools_catalog matches active tools");

  // Plan+Swarm must reject mutating coder/worktree tasks before spawn.
  const rejectGroupsBefore = (await swarmGroups()).length;
  const rejectChildBefore = childRequestsFor("PLAN_REJECT_CHILD").length;
  const beforeReject = mock.requests.length;
  await submit("PLAN_REJECT_CODER");
  await waitFor(() => mock.requests.length > beforeReject, 12000);
  await waitFor(() => parentRequestsFor("PLAN_REJECT_CODER").length >= 2, 20000, 80);
  await waitReady(app, 20000);
  await sleep(200);
  const rejectResult = await toolResultFor("subagent");
  const rejectReq = parentRequestsFor("PLAN_REJECT_CODER")[1];
  const rejectAll = JSON.stringify(rejectReq?.allMessages || []);
  ok(Boolean(rejectResult) && rejectResult.isError === true, "Plan+Swarm rejects coder/worktree subagent tool call as error");
  ok(Boolean(rejectResult) && /SWARM_READONLY_ROLE_REJECTED/.test(rejectResult.text), "Plan+Swarm rejection returns structured read-only role code");
  ok(childRequestsFor("PLAN_REJECT_CHILD").length === rejectChildBefore, "Plan+Swarm rejected task never spawns a child Pi process");
  ok((await swarmGroups()).length === rejectGroupsBefore, "Plan+Swarm rejected task creates no swarm group");
  const parentRejectDone = await waitFor(() => app.evaluate(`document.body.innerText.includes('PARENT_REJECT_DONE')`), 6000, 80).catch(() => false);
  ok(Boolean(rejectReq) && rejectAll.includes("SWARM_READONLY_ROLE_REJECTED") && Boolean(parentRejectDone), "parent model receives rejected tool result and finishes turn");

  // 5) Plan+Swarm → Build+Swarm preserves edit/write and delegation baseline.
  await selectMode("Build");
  const beforeBuild = mock.requests.length;
  await submit("CHECK_BUILD_SWARM");
  await waitFor(() => mock.requests.length > beforeBuild, 12000);
  await waitFor(() => parentRequestsFor("CHECK_BUILD_SWARM").length >= 1, 12000, 80);
  await waitReady(app, 20000);
  await sleep(150);
  const buildReq = parentRequestsFor("CHECK_BUILD_SWARM")[0];
  ok(Boolean(buildReq) && buildReq.systemText.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="swarm"/>'), "Build+Swarm runtime_state after mode switches");
  ok(Boolean(buildReq) && buildReq.tools.includes("edit") && buildReq.tools.includes("write") && !buildReq.tools.includes("plan"), "Build+Swarm restores edit/write and hides plan");
  ok(Boolean(buildReq) && buildReq.tools.includes("subagent") && buildReq.tools.includes("swarm") && buildReq.tools.includes("swarm_control"), "Build+Swarm keeps delegation and control tools after switching");

  // 6) Soft timeout: awaiting_decision + provisional output + Mission Control Recall partial.
  await submit("SOFT_TIMEOUT");
  await waitFor(() => parentRequestsFor("SOFT_TIMEOUT").length >= 2, 30000, 80);
  await waitReady(app, 20000);
  await sleep(250);
  const softReq = parentRequestsFor("SOFT_TIMEOUT")[0];
  const softResult = await toolResultFor("subagent");
  ok(Boolean(softReq) && softReq.systemText.includes("Preliminary result:") && softReq.systemText.includes("swarm_control") && softReq.systemText.includes("awaiting_decision"), "soft-timeout prompt carries provisional and decision protocol");
  ok(Boolean(softResult) && softResult.isError === false && softResult.text.includes("awaiting your decision") && softResult.text.includes("Preliminary result: soft partial"), "subagent returns awaiting_decision with provisional output");
  ok(softResult?.details?.status === "awaiting_decision" && softResult?.details?.awaitingDecision === true, "tool result details mark awaiting_decision");

  await openMissionControl();
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.swarm-agent.is-awaiting-decision'))`), 5000);
  const decision = await app.evaluate(`(() => {
    const row = document.querySelector('.swarm-agent.is-awaiting-decision');
    if (!row) return null;
    return {
      chip: row.querySelector('.swarm-decision-chip')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      bar: Boolean(row.querySelector('.swarm-decision-bar')),
      buttons: [...row.querySelectorAll('.swarm-decision-actions button')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim()),
      text: row.innerText.replace(/\\s+/g, ' ').slice(0, 900),
    };
  })()`);
  ok(Boolean(decision) && decision.chip.includes("Needs decision") && decision.bar, "Mission Control shows Needs decision state");
  ok(Boolean(decision) && decision.buttons.some((b) => b.includes("Extend")) && decision.buttons.some((b) => b.includes("Recall")) && decision.buttons.some((b) => b.includes("Steer")), "Mission Control exposes extend/recall/steer actions");
  ok(Boolean(decision) && decision.text.includes("Preliminary result: soft partial"), "Mission Control shows provisional output");
  await app.screenshot(artifactPath("swarm-delegation-awaiting-decision.png"));

  await app.evaluate(`document.querySelector('.swarm-agent.is-awaiting-decision .swarm-decision-recall')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(async () => {
        const groups = await window.piDesktop.swarm.list();
        const g = groups.find((x) => x.title === 'Soft Decision');
        return Boolean(g && g.status === 'completed' && g.partial === true && g.agents?.[0]?.status === 'recalled');
      })()`),
    8000,
  );
  const softGroup = (await swarmGroups()).find((g) => g.title === "Soft Decision");
  ok(Boolean(softGroup) && softGroup.status === "completed" && softGroup.partial === true && softGroup.agents[0].status === "recalled", "Recall finalizes soft-timeout group as completed/partial");
  ok(Boolean(softGroup) && String(softGroup.agents[0].provisionalText || "").includes("Preliminary result: soft partial") && !softGroup.agents[0].error, "Recall keeps provisional result without marking an error");
  await waitFor(() => app.evaluate(`(document.querySelector('.swarm-panel')?.innerText || '').includes('Recalled')`), 5000);
  await app.screenshot(artifactPath("swarm-delegation-recalled.png"));
  await closeModal();

  const errors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(errors.length === 0, "no renderer errors during delegation flow: " + JSON.stringify(errors.slice(0, 3)));
  console.log("SWARM_DELEGATION_SUMMARY", JSON.stringify({
    parentSubTools: firstSubReq?.tools,
    childSubTools: childSub?.tools,
    maxActiveChildren,
    groups: (await swarmGroups()).map((g) => ({ title: g.title, status: g.status, agents: g.agents.length })),
    soleTools: soleParent?.tools,
  }));
  console.log(failures.length === 0 ? "SWARM_DELEGATION_OK" : "SWARM_DELEGATION_FAILED=" + failures.length);
} catch (error) {
  console.log("TEST_ERROR", error?.stack || String(error));
  console.log("LOGS_TAIL", logs.join("").slice(-2500));
  ok(false, "unexpected error: " + (error?.message || String(error)));
} finally {
  try {
    await app?.stop();
  } catch {}
  await sleep(500);
  let leftover = [];
  try {
    const ps = execFileSync("ps", ["-eo", "pid,args"], { encoding: "utf8" });
    leftover = ps.split("\n").filter((line) => line.includes(temp.agentDir) && !line.includes("evals/cases/swarm-delegation"));
  } catch {}
  ok(leftover.length === 0, "no leftover child Pi processes after stop: " + leftover.slice(0, 2).join(" | "));
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close();
  } catch {}
  temp.cleanup();
  finish();
  process.exit(process.exitCode || 0);
}
