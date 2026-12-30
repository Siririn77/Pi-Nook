import http from "node:http";
const WITH = process.env.WITH_BRIDGE === "1";
let server = null;
let bridgeUrl = "";
let bridgeToken = "test-token";
let spawnBodies = [];
let cancelBodies = [];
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
      if (req.url === "/state") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, groups: [{ id: "g-live", title: "Live", status: "running", agents: [{ id: "t1", role: "coder", status: "running" }] }] }));
      } else if (req.url === "/cancel") {
        cancelBodies.push(parsed);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, cancelled: true }));
      } else if (req.url === "/spawn") {
        spawnBodies.push(parsed);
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
          id: t.id || `t${i + 1}`, groupId: "g-test", role: t.role || "coder", status: failTask ? "failed" : "completed",
          output: failTask ? "boom" : `OUTPUT_${t.id || i + 1}`, error: failTask ? "simulated failure" : undefined,
          tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 }, cost: 0.0001,
        }));
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        res.flushHeaders();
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
} else {
  delete process.env.PI_NOOK_SWARM_URL;
  delete process.env.PI_NOOK_SWARM_TOKEN;
  delete process.env.PI_NOOK_SWARM_DEPTH;
}
const { createJiti } = await import("../../node_modules/jiti/lib/jiti.mjs");
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mod = await jiti.import(new URL("../../agent/extensions/swarm.ts", import.meta.url).pathname, { default: true });
const ext = mod.default ?? mod;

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
    assert(tools.subagent && tools.swarm, "tools registered with bridge");
    const ev0 = { systemPromptOptions: { sections: {} } };
    await emit("before_agent_start", ev0);
    assert(ev0.systemPromptOptions.sections.swarm_mode?.includes("CURRENT MODE: SOLE AGENT — no delegation"), "sole section by default");
    assert(ev0.systemPromptOptions.appendSystemPrompt?.includes('delegation="sole"'), "runtime_state sole by default");
    await commands.swarm.handler("on", ctx);
    assert(entries.some((e) => e.type === "swarm-mode" && e.data.active === true), "persisted mode on");
    assert(statuses.swarm === "● SWARM", "status set");
    const ev1 = { systemPromptOptions: { sections: {} } };
    await emit("before_agent_start", ev1);
    const section = ev1.systemPromptOptions.sections.swarm_mode;
    assert(section && section.includes("SWARM MODE — ON"), "mode section present");
    assert(section.includes("readonly") && section.includes("worktree") && section.includes("dependsOn"), "section guidance");
    assert(section.includes("RECOMMENDED, not mandatory") && section.includes("When NOT to delegate:"), "delegation recommended not forced");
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
    assert(sub.content[0].text === "OUTPUT_t1", "subagent output");
    assert(sub.details.isError === false && sub.details.mode === "subagent", "subagent details");
    assert(updates.length >= 1, "onUpdate progress");

    // swarm tool success
    const sw = await tools.swarm.execute("call2", { title: "Two", tasks: [{ id: "a", task: "A", role: "researcher" }, { id: "b", task: "B", role: "coder", dependsOn: ["a"] }] }, undefined, () => {}, ctx);
    assert(sw.details.isError === false && sw.details.mode === "swarm", "swarm details");
    assert(sw.content[0].text.includes("2/2 completed") && sw.content[0].text.includes("OUTPUT_a") && sw.content[0].text.includes("OUTPUT_b"), "swarm summary");
    const bodySw = spawnBodies.at(-1);
    assert(bodySw.concurrency === 4 && bodySw.maxDepth === 2 && bodySw.tasks.length === 2 && bodySw.tasks[1].dependsOn[0] === "a", "swarm defaults");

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

    // abort -> cancelled result
    const controller = new AbortController();
    const hangPromise = tools.swarm.execute("call5", { title: "hang", tasks: [{ id: "h", task: "H" }] }, controller.signal, () => {}, ctx);
    await new Promise((r) => setTimeout(r, 120));
    controller.abort();
    if (hangRes && !hangRes.writableEnded) { try { hangRes.end(); } catch {} }
    const aborted = await hangPromise;
    assert(aborted.details.isError === true && aborted.content[0].text.toLowerCase().includes("cancel"), "abort result");

    // off returns to sole agent section and runtime_state delegation
    await commands.swarm.handler("off", ctx);
    const ev2 = { systemPromptOptions: { sections: { swarm_mode: "old" } } };
    await emit("before_agent_start", ev2);
    assert(ev2.systemPromptOptions.sections.swarm_mode?.includes("CURRENT MODE: SOLE AGENT — no delegation"), "sole section restored");
    assert(ev2.systemPromptOptions.appendSystemPrompt?.includes('delegation="sole"'), "runtime_state sole restored");
    console.log("EXT_BRIDGE:", JSON.stringify({ ...results, toolsReg: Object.keys(tools), notices: notices.length, spawns: spawnBodies.length, entries: entries.length }));
  }
} finally {
  if (server) { server.closeAllConnections?.(); server.close(); }
}
