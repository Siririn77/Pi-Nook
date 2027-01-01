import http from "node:http";
const WITH = process.env.WITH_BRIDGE === "1";
let server = null;
let bridgeUrl = "";
let bridgeToken = "test-token";
let spawnBodies = [];
let cancelBodies = [];
let extendBodies = [];
let steerBodies = [];
let recallBodies = [];
let hangRes = null;
if (WITH) {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${bridgeToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : {};
      const pathname = String(req.url || "").split("?")[0];
      const query = new URL(String(req.url || "/"), "http://mock").searchParams;
      const groupFor = (id) => {
        if (id === "g-timeout") {
          return {
            id: "g-timeout",
            title: "Timeout",
            status: "running",
            awaitingDecision: true,
            partial: false,
            tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
            cost: 0.0001,
            agents: [{
              id: "t1", groupId: "g-timeout", displayName: "Zippy Archibald", role: "coder", status: "running", awaitingDecision: true,
              task: "Time out", timeoutMs: 1200, deadlineExceededAt: Date.now(), extensionCount: 0,
              provisionalText: "Preliminary result: partial findings", lastText: "Preliminary result: partial findings",
              output: "", tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 }, cost: 0.0001,
              changedFiles: [], dependsOn: [], tools: ["read", "bash"],
            }],
          };
        }
        if (id === "g-extended") {
          const g = groupFor("g-timeout");
          g.status = "completed";
          g.awaitingDecision = false;
          g.partial = true;
          g.agents[0].status = "recalled";
          g.agents[0].awaitingDecision = false;
          g.agents[0].extensionCount = 1;
          return g;
        }
        if (id === "g-live") {
          return { id: "g-live", title: "Live", status: "running", agents: [{ id: "t1", displayName: "Zippy Archibald", role: "coder", status: "running" }] };
        }
        return { id, title: "Group", status: "completed", tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 }, cost: 0.0001, agents: [{ id: "t1", displayName: "Zippy Archibald", role: "coder", status: "completed", output: "OUTPUT_t1", tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 }, cost: 0.0001, changedFiles: [], dependsOn: [], tools: ["read"] }] };
      };
      if (pathname === "/state") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, groups: [groupFor("g-live")] }));
      } else if (pathname === "/group") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, group: groupFor(query.get("groupId") || "g-test") }));
      } else if (pathname === "/extend") {
        extendBodies.push(parsed);
        if (parsed.wait === false) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, group: { ...groupFor("g-timeout"), awaitingDecision: false, extensionCount: 1 } }));
        } else {
          res.writeHead(200, { "content-type": "application/x-ndjson" });
          res.write(JSON.stringify({ type: "state", group: { ...groupFor("g-timeout"), awaitingDecision: false, extensionCount: 1 } }) + "\n");
          res.write(JSON.stringify({ type: "result", group: groupFor("g-extended"), text: "extended done" }) + "\n");
          res.end();
        }
      } else if (pathname === "/follow") {
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        res.write(JSON.stringify({ type: "state", group: { ...groupFor("g-timeout"), awaitingDecision: false, extensionCount: 1 } }) + "\n");
        res.write(JSON.stringify({ type: "result", group: groupFor("g-extended"), text: "followed done" }) + "\n");
        res.end();
      } else if (pathname === "/steer") {
        steerBodies.push(parsed);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, steered: true }));
      } else if (pathname === "/recall") {
        recallBodies.push(parsed);
        const g = groupFor("g-timeout");
        g.status = "completed"; g.awaitingDecision = false; g.partial = true; g.agents[0].status = "recalled"; g.agents[0].awaitingDecision = false;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, recalled: 1, group: g }));
      } else if (pathname === "/cancel") {
        cancelBodies.push(parsed);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, cancelled: true }));
      } else if (pathname === "/spawn") {
        spawnBodies.push(parsed);
        if (parsed.title === "server-reject") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, code: "SWARM_READONLY_ROLE_REJECTED", error: "Plan mode read-only delegation only allows role researcher or reviewer" }));
          return;
        }
        if (parsed.title === "cancel-group") {
          res.writeHead(200, { "content-type": "application/x-ndjson" });
          res.write(JSON.stringify({ type: "result", group: { id: "g-cancelled", title: "Cancelled", status: "cancelled", error: "One or more subagents were cancelled", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, agents: [{ id: "t1", displayName: "Zippy Archibald", role: "researcher", status: "cancelled", error: "Cancelled by client", output: "", lastText: "", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, changedFiles: [], dependsOn: [], tools: ["read"] }] }, text: "cancelled" }) + "\n");
          res.end();
          return;
        }
        if (parsed.title === "timeout") {
          const g = groupFor("g-timeout");
          res.writeHead(200, { "content-type": "application/x-ndjson" });
          res.flushHeaders();
          res.write(JSON.stringify({ type: "state", group: g }) + "\n");
          res.write(JSON.stringify({ type: "timeout", group: g, agentId: "t1", timeoutMs: 1200, deadlineExceededAt: Date.now(), provisional: "Preliminary result: partial findings" }) + "\n");
          res.end();
          return;
        }
        if (parsed.title === "hang") {
          hangRes = res;
          res.writeHead(200, { "content-type": "application/x-ndjson" });
          res.flushHeaders();
          res.write(JSON.stringify({ type: "state", group: { id: "g-hang", status: "running", agents: [{ id: "t1", role: "coder", status: "running", activity: "thinking" }] } }) + "\n");
          return;
        }
        const isSwarm = Array.isArray(parsed.tasks) && parsed.tasks.length > 1;
        const failTask = parsed.tasks?.some((t) => t.task === "FAIL_TASK");
        const agents = (parsed.tasks || [{ id: "t1", task: "x" }]).map((t, i) => ({
          id: t.id || `t${i + 1}`, groupId: "g-test", displayName: i === 0 ? "Zippy Archibald" : "Bouncy Barnaby", role: t.role || "coder", status: failTask ? "failed" : "completed",
          output: failTask ? "boom" : `OUTPUT_${t.id || i + 1}`, error: failTask ? "simulated failure" : undefined,
          tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 }, cost: 0.0001,
        }));
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        res.flushHeaders();
        res.write(JSON.stringify({ type: "heartbeat", ts: Date.now() }) + "\n");
        res.write(JSON.stringify({ type: "state", group: { id: "g-test", status: "running", agents } }) + "\n");
        setTimeout(() => {
          res.write(JSON.stringify({ type: "result", group: { id: "g-test", status: failTask ? "failed" : "completed", tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 * agents.length }, cost: 0.0001 * agents.length, agents }, text: "done" }) + "\n");
          res.end();
        }, 30);
      } else {
        res.writeHead(404); res.end();
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  bridgeUrl = `http://127.0.0.1:${server.address().port}`;
  process.env.PI_NOOK_SWARM_URL = bridgeUrl;
  process.env.PI_NOOK_SWARM_TOKEN = bridgeToken;
  process.env.PI_NOOK_SWARM_DEPTH = "0";
  process.env.PI_NOOK_PROFILES = JSON.stringify([
    { id: "research", name: "Research", description: "Deep research persona" },
    { id: "ops-bot", name: "Ops Bot", description: "Operations" },
  ]);
} else {
  delete process.env.PI_NOOK_SWARM_URL;
  delete process.env.PI_NOOK_SWARM_TOKEN;
  delete process.env.PI_NOOK_SWARM_DEPTH;
  delete process.env.PI_NOOK_PROFILES;
}
const { createJiti } = await import("../../node_modules/jiti/lib/jiti.mjs");
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mod = await jiti.import(new URL("../../agent/extensions/swarm.ts", import.meta.url).pathname, { default: true });
const ext = mod.default ?? mod;
const runtimeMod = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname);

const hooks = {};
const commands = {};
const tools = {};
const entries = [];
const notices = [];
const statuses = {};
let activeTools = ["read", "bash", "edit", "write"];
const pi = {
  on(e, h) { (hooks[e] ||= []).push(h); },
  registerCommand(name, def) { commands[name] = def; },
  registerTool(def) { tools[def.name] = def; },
  appendEntry(type, data) { entries.push({ type, data }); },
  getActiveTools() { return [...activeTools]; },
  setActiveTools(names) { activeTools = [...names]; },
  getAllTools() { return []; },
};
const ctx = {
  hasUI: true, mode: "rpc", cwd: "/tmp/ws",
  ui: { notify(text, kind) { notices.push({ text, kind }); }, setStatus(key, text) { statuses[key] = text; } },
  sessionManager: { getBranch: () => [], getSessionId: () => "sess-1", getSessionFile: () => "/tmp/sess.jsonl" },
  model: { provider: "mock", id: "mock-model" },
  thinkingLevel: "max",
};
ext(pi);
const emit = async (event, payload) => { for (const h of hooks[event] || []) await h(payload, ctx); };
const assert = (c, m) => { if (!c) throw new Error("ASSERT: " + m); };
const results = { withBridge: WITH, tools: Object.keys(tools) };
try {
  if (!WITH) {
    assert(Object.keys(tools).length === 0, "no tools without bridge");
    assert(Boolean(commands.swarm), "swarm command exists");
    await commands.swarm.handler("status", ctx);
    assert(notices.at(-1).text.includes("bridge unavailable"), "status unavailable");
    await commands.swarm.handler("on", ctx);
    assert(notices.at(-1).kind === "warning", "on blocked without bridge");
    console.log("EXT_NOENV:", JSON.stringify(results));
  } else {
    assert(tools.subagent && tools.swarm && tools.swarm_control, "tools registered with bridge");
    assert(tools.subagent.parameters?.properties?.profile && tools.swarm.parameters?.properties?.tasks, "profile parameter present on subagent/swarm schemas");
    assert(tools.subagent.parameters.properties.profile.description.includes("profile"), "subagent profile description explains target profile");
    const ev0 = { systemPromptOptions: { sections: {} } };
    await emit("before_agent_start", ev0);
    assert(!ev0.systemPromptOptions.sections.swarm_mode, "no duplicate swarm_mode section");
    assert(ev0.systemPromptOptions.appendSystemPrompt?.includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "sole runtime note by default");
    assert(ev0.systemPromptOptions.appendSystemPrompt?.includes('delegation="sole"'), "runtime_state sole by default");
    await commands.swarm.handler("on", ctx);
    assert(entries.some((e) => e.type === "swarm-mode" && e.data.active === true), "persisted mode on");
    assert(statuses.swarm === "● SWARM", "status set");
    const ev1 = { systemPromptOptions: { sections: {} } };
    await emit("before_agent_start", ev1);
    const swarmNote = ev1.systemPromptOptions.appendSystemPrompt || "";
    const toolText = [tools.subagent.description, tools.swarm.description, ...(tools.subagent.promptGuidelines || []), ...(tools.swarm.promptGuidelines || [])].join("\n");
    assert(!ev1.systemPromptOptions.sections.swarm_mode, "no duplicate swarm_mode section");
    assert(swarmNote.includes("CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS."), "swarm runtime note on");
    assert(toolText.includes("readonly") && toolText.includes("worktree") && toolText.includes("dependsOn"), "tool guidance for roles/isolation/DAG");
    assert(/YOU MUST USE THE SWARM TOOLS/i.test(toolText) && /MANDATORY FIRST ACTION RULE/i.test(toolText) && /Sole only for pure chat \/ tiny no-tool answers/i.test(toolText), "mandatory delegation wording with tiny exception");
    assert(!/recommended, not mandatory/i.test(toolText), "no soft recommended-not-mandatory wording");
    assert(toolText.includes("Goal;") && toolText.includes("Why/Context") && toolText.includes("Outcome, Changes, Verification, Evidence, Risks / blockers") && toolText.includes("Zippy Archibald"), "brief/report/names contract in tool guidance");
    assert(toolText.includes("Preliminary result:") && toolText.includes("swarm_control"), "timeout/provisional guidance in tool guidance");
    assert(toolText.includes("900000") && toolText.includes("awaiting_decision"), "soft timeout defaults and decision protocol in tool guidance");
    assert(toolText.includes("profile-as-subagent") && toolText.includes("research") && toolText.includes("Deep research persona") && toolText.includes("ops-bot"), "available profiles surfaced in tool guidance: " + toolText.slice(-400));
    assert(ev1.systemPromptOptions.appendSystemPrompt?.includes('delegation="swarm"'), "runtime_state swarm on");
    assert((ev1.systemPromptOptions.appendSystemPrompt.match(/<runtime_state /g) || []).length === 1, "single runtime_state");

    await commands.swarm.handler("roles", ctx);
    assert(notices.at(-1).text.includes("researcher") && notices.at(-1).text.includes("coder"), "roles list");
    await commands.swarm.handler("status", ctx);
    assert(notices.at(-1).text.includes("g-live") && notices.at(-1).text.includes("1 running"), "status fetch");
    await commands.swarm.handler("stop g-live", ctx);
    assert(cancelBodies.at(-1)?.groupId === "g-live", "cancel group id sent");

    // subagent tool
    const updates = [];
    const sub = await tools.subagent.execute("call1", { task: "Do thing", role: "researcher" }, undefined, (u) => updates.push(u), ctx);
    const bodySub = spawnBodies.at(-1);
    assert(bodySub.cwd === "/tmp/ws" && bodySub.sessionId === "sess-1" && bodySub.sessionPath === "/tmp/sess.jsonl", "session metadata");
    assert(bodySub.provider === "mock" && bodySub.model === "mock-model" && bodySub.thinking === "max", "model/thinking inherited");
    assert(bodySub.tasks.length === 1 && bodySub.tasks[0].role === "researcher" && bodySub.tasks[0].task === "Do thing", "subagent payload");
    assert(sub.content[0].text.includes("Zippy Archibald [t1]") && sub.content[0].text.includes("OUTPUT_t1"), "subagent output carries display name + id");
    assert(sub.details.agents[0].displayName === "Zippy Archibald", "subagent details carry displayName");
    assert(sub.details.isError === false && sub.details.mode === "subagent", "subagent details");
    assert(updates.length >= 1, "onUpdate progress");

    // profile-as-subagent: profile field is accepted and forwarded to the runtime payload
    await tools.subagent.execute("callProfile", { task: "Do profile thing", role: "researcher", profile: "research" }, undefined, () => {}, ctx);
    const bodyProfileSub = spawnBodies.at(-1);
    assert(bodyProfileSub.tasks.length === 1 && bodyProfileSub.tasks[0].profile === "research", "subagent profile forwarded in task payload: " + JSON.stringify(bodyProfileSub.tasks));
    assert(bodyProfileSub.provider === undefined && bodyProfileSub.model === undefined && bodyProfileSub.thinking === undefined, "profile subagent omits active parent model defaults: " + JSON.stringify({ provider: bodyProfileSub.provider, model: bodyProfileSub.model, thinking: bodyProfileSub.thinking }));
    await tools.subagent.execute("callProfileModel", { task: "Do profile thing", role: "researcher", profile: "research", model: "other/model-x", thinking: "low" }, undefined, () => {}, ctx);
    const bodyProfileModel = spawnBodies.at(-1);
    assert(bodyProfileModel.provider === undefined && bodyProfileModel.model === undefined && bodyProfileModel.thinking === undefined, "profile subagent with explicit task override still omits top-level parent defaults");
    assert(bodyProfileModel.tasks[0].model === "other/model-x" && bodyProfileModel.tasks[0].thinking === "low", "profile subagent keeps explicit task model/thinking overrides");

    // swarm tool success
    const sw = await tools.swarm.execute("call2", { title: "Two", tasks: [{ id: "a", task: "A", role: "researcher" }, { id: "b", task: "B", role: "coder", dependsOn: ["a"] }] }, undefined, () => {}, ctx);
    assert(sw.details.isError === false && sw.details.mode === "swarm", "swarm details");
    assert(sw.content[0].text.includes("2/2 completed") && sw.content[0].text.includes("Zippy Archibald [a]") && sw.content[0].text.includes("Bouncy Barnaby [b]") && sw.content[0].text.includes("OUTPUT_a") && sw.content[0].text.includes("OUTPUT_b"), "swarm summary with names");
    assert(sw.details.agents[0].displayName === "Zippy Archibald" && sw.details.agents[1].displayName === "Bouncy Barnaby", "swarm details carry displayName");
    const bodySw = spawnBodies.at(-1);
    assert(bodySw.concurrency === 4 && bodySw.maxDepth === 2 && bodySw.tasks.length === 2 && bodySw.tasks[1].dependsOn[0] === "a", "swarm defaults");

    // swarm task profile forwarding
    await tools.swarm.execute("callProfileSwarm", { title: "Profiles", tasks: [{ id: "a", task: "A", role: "researcher" }, { id: "b", task: "B", role: "coder", profile: "ops-bot" }] }, undefined, undefined, ctx);
    const bodyProfileSwarm = spawnBodies.at(-1);
    assert(bodyProfileSwarm.tasks[0].profile === undefined && bodyProfileSwarm.tasks[1].profile === "ops-bot", "swarm task profile mapped: " + JSON.stringify(bodyProfileSwarm.tasks));
    await tools.swarm.execute("callProfileAll", { title: "ProfilesAll", tasks: [{ id: "a", task: "A", role: "researcher", profile: "research" }] }, undefined, undefined, ctx);
    const bodyAllProfile = spawnBodies.at(-1);
    assert(bodyAllProfile.provider === undefined && bodyAllProfile.model === undefined && bodyAllProfile.thinking === undefined, "all-profile swarm omits active parent model defaults: " + JSON.stringify({ provider: bodyAllProfile.provider, model: bodyAllProfile.model, thinking: bodyAllProfile.thinking }));
    await tools.swarm.execute("callProfileExplicit", { title: "ProfilesExplicit", model: "other/model-x", thinking: "low", tasks: [{ id: "a", task: "A", role: "researcher", profile: "research" }] }, undefined, undefined, ctx);
    const bodyAllProfileExplicit = spawnBodies.at(-1);
    assert(bodyAllProfileExplicit.provider === "other" && bodyAllProfileExplicit.model === "model-x" && bodyAllProfileExplicit.thinking === "low", "explicit swarm model/thinking forwarded for profile tasks");
    assert(bodyAllProfileExplicit.tasks[0].model === "other/model-x" && bodyAllProfileExplicit.tasks[0].thinking === "low", "explicit swarm overrides applied to profile task");

    // swarm tool model override provider split
    await tools.swarm.execute("call3", { model: "other/model-x", tasks: [{ id: "a", task: "A" }] }, undefined, undefined, ctx);
    const bodyModel = spawnBodies.at(-1);
    assert(bodyModel.provider === "other" && bodyModel.model === "model-x", "swarm model override parsed");

    // tasks string[] shorthand + object mix
    const swStr = await tools.swarm.execute("call2b", { title: "Strings", tasks: ["String task", { id: "b", task: "B", role: "reviewer" }] }, undefined, undefined, ctx);
    const bodyStr = spawnBodies.at(-1);
    assert(bodyStr.tasks.length === 2, "swarm string shorthand task count");
    assert(bodyStr.tasks[0].id === "t1" && bodyStr.tasks[0].task === "String task", "swarm string shorthand normalized to task object");
    assert(bodyStr.tasks[1].id === "b" && bodyStr.tasks[1].task === "B" && bodyStr.tasks[1].role === "reviewer", "swarm object task preserved in mixed array");
    assert(swStr.details.isError === false && swStr.details.mode === "swarm", "string shorthand swarm executes");

    // failed task -> details isError + tool_result hook error
    const failed = await tools.swarm.execute("call4", { title: "Fail", tasks: [{ id: "f", task: "FAIL_TASK" }] }, undefined, undefined, ctx);
    assert(failed.details.isError === true, "failure flag");
    let hookRes;
    for (const h of hooks.tool_result || []) hookRes = await h({ toolName: "swarm", details: failed.details });
    assert(hookRes?.isError === true, "tool_result isError hook");

    // soft timeout -> awaiting_decision result with provisional text (does not fail)
    const timed = await tools.subagent.execute("callTimeout", { title: "timeout", task: "Long task", role: "researcher", timeoutMs: 1200 }, undefined, () => {}, ctx);
    assert(timed.details.status === "awaiting_decision" && timed.details.awaitingDecision === true, "timeout returns awaiting_decision details");
    assert(timed.details.isError === false, "awaiting_decision is not an error");
    assert(timed.content[0].text.includes("awaiting your decision") && timed.content[0].text.includes("Preliminary result: partial findings"), "timeout result includes provisional output");
    assert(timed.content[0].text.includes("swarm_control") && timed.details.timeoutAgentId === "t1", "timeout result points to swarm_control and agentId");
    assert(timed.details.agents[0].awaitingDecision === true && timed.details.agents[0].provisionalText.includes("Preliminary"), "timeout details carry provisional agent state");

    // swarm_control status: query provisional results without stopping
    const ctlStatus = await tools.swarm_control.execute("ctl1", { action: "status", groupId: "g-timeout" }, undefined, () => {}, ctx);
    assert(ctlStatus.details.action === "status" && ctlStatus.details.awaitingDecision === true, "control status details");
    assert(ctlStatus.content[0].text.includes("awaiting decision") && ctlStatus.content[0].text.includes("Preliminary result: partial findings"), "control status content");
    assert(ctlStatus.content[0].text.includes("swarm_control"), "status points at decision protocol");

    // swarm_control extend (wait false + wait true)
    const ctlExtend = await tools.swarm_control.execute("ctl2", { action: "extend", groupId: "g-timeout", agentId: "t1", extensionMs: 300000, wait: false }, undefined, () => {}, ctx);
    assert(extendBodies.at(-1)?.groupId === "g-timeout" && extendBodies.at(-1)?.agentId === "t1" && extendBodies.at(-1)?.extensionMs === 300000 && extendBodies.at(-1)?.wait === false, "control extend wait=false request");
    assert(ctlExtend.details.awaitingDecision === false && ctlExtend.details.action === "extend", "control extend immediate details");
    const ctlExtendWait = await tools.swarm_control.execute("ctl2b", { action: "extend", groupId: "g-timeout", extensionMs: 300000 }, undefined, () => {}, ctx);
    assert(extendBodies.at(-1)?.wait !== false, "control extend wait defaults to true");
    assert(ctlExtendWait.details.status === "completed" && ctlExtendWait.details.partial === true && ctlExtendWait.content[0].text.includes("recalled"), "control extend follows to result");

    // swarm_control steer (wait false + wait true via /follow)
    const ctlSteer = await tools.swarm_control.execute("ctl3", { action: "steer", groupId: "g-timeout", agentId: "t1", message: "wrap up", wait: false }, undefined, () => {}, ctx);
    assert(steerBodies.at(-1)?.groupId === "g-timeout" && steerBodies.at(-1)?.agentId === "t1" && steerBodies.at(-1)?.message === "wrap up", "control steer request includes groupId: " + JSON.stringify(steerBodies.at(-1)));
    assert(ctlSteer.content[0].text.includes("Steered t1"), "control steer immediate text");
    const steerBefore = steerBodies.length;
    const ctlSteerNoGroup = await tools.swarm_control.execute("ctl3x", { action: "steer", agentId: "t1", message: "wrap up" }, undefined, () => {}, ctx);
    assert(ctlSteerNoGroup.details.isError === true && String(ctlSteerNoGroup.content[0].text || "").includes("requires groupId") && steerBodies.length === steerBefore, "control steer requires groupId");
    const ctlSteerWait = await tools.swarm_control.execute("ctl3b", { action: "steer", groupId: "g-timeout", message: "wrap up" }, undefined, () => {}, ctx);
    assert(steerBodies.at(-1)?.groupId === "g-timeout" && steerBodies.at(-1)?.agentId === "t1" && steerBodies.at(-1)?.message === "wrap up", "control steer resolves single running agent");
    assert(ctlSteerWait.details.status === "completed" && ctlSteerWait.details.action === "steer", "control steer follows via /follow");

    // swarm_control recall (keeps partial) and cancel
    const ctlRecall = await tools.swarm_control.execute("ctl4", { action: "recall", groupId: "g-timeout", agentId: "t1" }, undefined, () => {}, ctx);
    assert(recallBodies.at(-1)?.groupId === "g-timeout" && recallBodies.at(-1)?.agentId === "t1", "control recall request");
    assert(ctlRecall.details.partial === true && ctlRecall.details.agents[0].status === "recalled" && ctlRecall.content[0].text.includes("partial results retained"), "control recall keeps partial result");
    const cancelBefore = cancelBodies.length;
    const ctlCancel = await tools.swarm_control.execute("ctl5", { action: "cancel", groupId: "g-timeout" }, undefined, () => {}, ctx);
    assert(cancelBodies.length === cancelBefore + 1 && cancelBodies.at(-1)?.groupId === "g-timeout", "control cancel request");
    assert(ctlCancel.details.action === "cancel" && ctlCancel.details.isError === false, "control cancel details");

    // cancelled group status propagates to subagent details (isError + status)
    const cancelledSub = await tools.subagent.execute("cancel-status", { title: "cancel-group", task: "CANCEL_TASK", role: "researcher" }, undefined, () => {}, ctx);
    assert(cancelledSub.details.status === "cancelled" && cancelledSub.details.isError === true && cancelledSub.details.groupId === "g-cancelled", "cancelled subagent details.status aligned with group status: " + JSON.stringify({ status: cancelledSub.details.status, isError: cancelledSub.details.isError }));

    // abort -> cancelled result
    const controller = new AbortController();
    const hangPromise = tools.swarm.execute("call5", { title: "hang", tasks: [{ id: "h", task: "H" }] }, controller.signal, () => {}, ctx);
    await new Promise((r) => setTimeout(r, 120));
    controller.abort();
    if (hangRes && !hangRes.writableEnded) { try { hangRes.end(); } catch {} }
    const aborted = await hangPromise;
    assert(aborted.details.isError === true && aborted.content[0].text.toLowerCase().includes("cancel"), "abort result");

    // Ask/Plan + Swarm read-only preflight: only researcher/reviewer readonly
    // tasks reach the bridge; mutating shapes are rejected before spawn.
    const modeScopedToolText = [
      tools.subagent.description,
      tools.swarm.description,
      ...(tools.subagent.promptGuidelines || []),
      ...(tools.swarm.promptGuidelines || []),
    ].join("\n");
    assert(modeScopedToolText.includes("In Build mode with Swarm active, YOU MUST USE THE SWARM TOOLS"), "Build mandatory delegation wording is scoped to Build mode");
    assert(/Ask and Plan modes, Swarm delegation is read-only research only \(optional, not mandatory\)/i.test(modeScopedToolText), "Ask/Plan guidance describes optional read-only research delegation");
    assert(!/In Swarm mode YOU MUST USE THE SWARM TOOLS/.test(modeScopedToolText), "no unconditional Swarm-mode mandatory wording in tool text");
    assert(/In Build mode.*worktree/i.test(modeScopedToolText), "worktree/implementation guidance is scoped to Build");
    const hookBlock = async (toolName, input) => {
      for (const h of hooks.tool_call || []) {
        const res = await h({ toolName, input });
        if (res) return res;
      }
      return undefined;
    };
    runtimeMod.setRuntimeAgentMode("ask");
    const evAsk = { systemPromptOptions: { sections: {} } };
    await emit("before_agent_start", evAsk);
    const askNote = evAsk.systemPromptOptions.appendSystemPrompt || "";
    assert(askNote.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="swarm"/>'), "ask+swarm runtime_state attrs");
    assert(askNote.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)") && askNote.includes("role researcher or reviewer") && askNote.includes("rejected before spawn"), "ask+swarm runtime note documents read-only research contract");
    const beforeAskSpawns = spawnBodies.length;
    const askSub = await tools.subagent.execute("ask-ok", { task: "Research docs", role: " Researcher ", isolation: " READONLY ", tools: ["read", "grep", "web_search", "ollama_web_search"] }, undefined, () => {}, ctx);
    const askBody = spawnBodies.at(-1);
    assert(spawnBodies.length === beforeAskSpawns + 1 && askSub.details.isError === false, "ask+swarm valid researcher reaches bridge");
    assert(askBody.phase === "ask" && askBody.delegation === "swarm", "ask+swarm request forwards phase/delegation");
    assert(askBody.tasks[0].role === "researcher" && askBody.tasks[0].isolation === "readonly", "ask+swarm normalizes role/isolation to readonly");
    assert(askBody.tasks[0].tools.join(",") === "read,grep,web_search,ollama_web_search", "ask+swarm read-only web tools forwarded as requested");

    const askSwarm = await tools.swarm.execute("ask-dag-ok", { title: "Ask DAG", tasks: [{ id: "a", task: "Research A", role: "RESEARCHER" }, { id: "b", task: "Review B", role: "reviewer", isolation: "readonly", tools: ["read", "grep"] }] }, undefined, () => {}, ctx);
    const askDagBody = spawnBodies.at(-1);
    assert(askSwarm.details.isError === false && askDagBody.phase === "ask" && askDagBody.delegation === "swarm", "ask+swarm valid DAG reaches bridge with phase/delegation");
    assert(askDagBody.tasks.every((t) => t.isolation === "readonly" && (t.role === "researcher" || t.role === "reviewer")), "ask+swarm DAG normalizes roles and forces readonly isolation");

    const invalidCases = [
      ["subagent", { task: "x" }, "SWARM_READONLY_ROLE_REJECTED"],
      ["subagent", { task: "x", role: "coder" }, "SWARM_READONLY_ROLE_REJECTED"],
      ["subagent", { task: "x", role: "tester" }, "SWARM_READONLY_ROLE_REJECTED"],
      ["subagent", { task: "x", role: "explore" }, "SWARM_READONLY_ROLE_REJECTED"],
      ["subagent", { task: "x", role: "researcher", isolation: "shared" }, "SWARM_READONLY_ISOLATION_REJECTED"],
      ["subagent", { task: "x", role: "reviewer", isolation: "worktree" }, "SWARM_READONLY_ISOLATION_REJECTED"],
      ["subagent", { task: "x", role: "researcher", tools: ["read", "edit"] }, "SWARM_READONLY_TOOL_REJECTED"],
      ["subagent", { task: "x", role: "researcher", tools: ["bash"] }, "SWARM_READONLY_TOOL_REJECTED"],
      ["subagent", { task: "x", role: "researcher", tools: [] }, "SWARM_READONLY_TOOL_REJECTED"],
      ["subagent", { task: "x", role: "researcher", tools: ["mystery"] }, "SWARM_READONLY_TOOL_REJECTED"],
      ["swarm", { tasks: ["string shorthand"] }, "SWARM_READONLY_TASK_SHAPE_REJECTED"],
      ["swarm", { tasks: [{ task: "x", role: "coder" }] }, "SWARM_READONLY_ROLE_REJECTED"],
      ["swarm", { tasks: [{ task: "x", role: "researcher" }, { task: "y", role: "coder" }] }, "SWARM_READONLY_ROLE_REJECTED"],
      ["swarm", { tasks: [{ task: "x", role: "researcher", isolation: "shared" }] }, "SWARM_READONLY_ISOLATION_REJECTED"],
      ["swarm", { tasks: [{ task: "x", role: "reviewer", isolation: "worktree" }] }, "SWARM_READONLY_ISOLATION_REJECTED"],
      ["swarm", { tasks: [{ task: "x", role: "researcher", tools: ["write"] }] }, "SWARM_READONLY_TOOL_REJECTED"],
      ["swarm", { tasks: [] }, "SWARM_READONLY_TASK_SHAPE_REJECTED"],
    ];
    for (const [toolName, input, code] of invalidCases) {
      const hookRes = await hookBlock(toolName, input);
      assert(hookRes?.block === true && String(hookRes.reason || "").includes(`[${code}]`), `ask preflight hook rejects ${toolName} ${JSON.stringify(input)} with ${code}`);
      const before = spawnBodies.length;
      const result = await tools[toolName].execute("ask-reject", input, undefined, () => {}, ctx);
      assert(result.details.isError === true && result.details.errorCode === code && String(result.content[0].text || "").includes(code), `ask execute rejects ${toolName} with ${code}`);
      assert(spawnBodies.length === before, `ask rejected ${toolName} never calls bridge`);
    }

    runtimeMod.setRuntimeAgentMode("plan");
    const evPlan = { systemPromptOptions: { sections: {} } };
    await emit("before_agent_start", evPlan);
    assert((evPlan.systemPromptOptions.appendSystemPrompt || "").includes('<runtime_state mode="plan" edits="off" plan_tool="on" delegation="swarm"/>'), "plan+swarm runtime_state attrs");
    const beforePlanSpawns = spawnBodies.length;
    const planSub = await tools.subagent.execute("plan-ok", { task: "Review code", role: "REVIEWER" }, undefined, () => {}, ctx);
    const planBody = spawnBodies.at(-1);
    assert(spawnBodies.length === beforePlanSpawns + 1 && planSub.details.isError === false, "plan+swarm valid reviewer reaches bridge");
    assert(planBody.phase === "plan" && planBody.delegation === "swarm" && planBody.tasks[0].role === "reviewer" && planBody.tasks[0].isolation === "readonly", "plan+swarm request forwards phase/delegation and forces readonly");
    const planCoder = await tools.subagent.execute("plan-reject", { task: "Implement", role: "coder", isolation: "worktree" }, undefined, () => {}, ctx);
    assert(planCoder.details.isError === true && planCoder.details.errorCode === "SWARM_READONLY_ROLE_REJECTED" && spawnBodies.length === beforePlanSpawns + 1, "plan+swarm rejects coder/worktree before bridge");
    const planHook = await hookBlock("subagent", { task: "Implement", role: "coder", isolation: "worktree" });
    assert(planHook?.block === true && String(planHook.reason || "").includes("[SWARM_READONLY_ROLE_REJECTED]"), "plan preflight hook rejects coder/worktree");

    // Server-side structured rejection is surfaced through tool details.errorCode.
    runtimeMod.setRuntimeAgentMode("build");
    runtimeMod.setRuntimeDelegation("swarm");
    const serverReject = await tools.subagent.execute("server-reject", { title: "server-reject", task: "x", role: "researcher" }, undefined, () => {}, ctx);
    assert(serverReject.details.isError === true && serverReject.details.errorCode === "SWARM_READONLY_ROLE_REJECTED" && String(serverReject.content[0].text || "").includes("Plan mode read-only delegation"), "bridge 400 error code propagated to tool details");

    // off returns to sole agent section and runtime_state delegation
    await commands.swarm.handler("off", ctx);
    const ev2 = { systemPromptOptions: { sections: { swarm_mode: "old" } } };
    await emit("before_agent_start", ev2);
    assert(!ev2.systemPromptOptions.sections.swarm_mode, "legacy swarm_mode section removed");
    assert(ev2.systemPromptOptions.appendSystemPrompt?.includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "sole runtime note restored");
    assert(ev2.systemPromptOptions.appendSystemPrompt?.includes('delegation="sole"'), "runtime_state sole restored");
    console.log("EXT_BRIDGE:", JSON.stringify({ ...results, toolsReg: Object.keys(tools), notices: notices.length, spawns: spawnBodies.length, extends: extendBodies.length, steers: steerBodies.length, recalls: recallBodies.length, entries: entries.length }));
  }
} finally {
  if (server) { server.closeAllConnections?.(); server.close(); }
}
