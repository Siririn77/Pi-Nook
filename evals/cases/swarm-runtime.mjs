import http from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "swarm-test-"));
const agentDir = path.join(tmp, "agent");
const workspace = path.join(tmp, "workspace");
const bundleDir = path.join(tmp, "bundles");
await build({
  entryPoints: [path.join(root, "electron/swarm.ts"), path.join(root, "electron/pi-runtime.ts"), path.join(root, "electron/checkpoints.ts")],
  outdir: bundleDir,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { SwarmRuntime } = await import(pathToFileURL(path.join(bundleDir, "swarm.js")).href);
const { resolvePiRuntime } = await import(pathToFileURL(path.join(bundleDir, "pi-runtime.js")).href);
const { CheckpointService } = await import(pathToFileURL(path.join(bundleDir, "checkpoints.js")).href);
mkdirSync(path.join(agentDir, "memory"), { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# swarm test\n");
execFileSync("git", ["init", "-q"], { cwd: workspace });
execFileSync("git", ["-C", workspace, "add", "-A"]);
execFileSync("git", ["-C", workspace, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init"]);

const requests = [];
let active = 0;
let maxActive = 0;
const toolMode = new Map();

function chunk(payload, delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: payload.model || "mock-model", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
}
function sendText(res, payload, text, usage) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  let i = 0;
  const timer = setInterval(() => {
    if (res.destroyed) { clearInterval(timer); active = Math.max(0, active - 1); return; }
    if (i < text.length) {
      const step = text.slice(i, i + 8);
      i += 8;
      res.write(chunk(payload, { content: step }));
      return;
    }
    clearInterval(timer);
    res.write(chunk(payload, {}, "stop", usage || { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
    setTimeout(() => {
      if (!res.destroyed) { res.write("data: [DONE]\n\n"); res.end(); }
      active = Math.max(0, active - 1);
    }, 20);
  }, 4);
}
function sendToolCall(res, payload, name, args) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  res.write(chunk(payload, { tool_calls: [{ index: 0, id: "call_mock_1", type: "function", function: { name, arguments: "" } }] }));
  res.write(chunk(payload, { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }));
  res.write(chunk(payload, {}, "tool_calls", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
  setTimeout(() => {
    if (!res.destroyed) { res.write("data: [DONE]\n\n"); res.end(); }
    active = Math.max(0, active - 1);
  }, 20);
}

function sendPartialSlow(res, payload) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
  let done = false;
  const finishActive = () => {
    if (done) return;
    done = true;
    active = Math.max(0, active - 1);
  };
  res.on("close", finishActive);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  setTimeout(() => {
    if (!res.destroyed) res.write(chunk(payload, { content: "Preliminary result: partial findings" }));
  }, 200);
  setTimeout(() => {
    if (res.destroyed) { finishActive(); return; }
    res.write(chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
    setTimeout(() => {
      if (!res.destroyed) { res.write("data: [DONE]\n\n"); res.end(); }
      finishActive();
    }, 20);
  }, 6000);
}

const server = http.createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] }));
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let payload = {};
    try { payload = JSON.parse(body); } catch {}
    const messages = payload.messages || [];
    const text = messages.map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")).join("\n");
    const userText = messages.filter((m) => m.role === "user").map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")).join("\n");
    const tools = (payload.tools || []).map((t) => t.function?.name || t.name).filter(Boolean);
    const hasTool = messages.some((m) => m.role === "tool");
    requests.push({ text: userText, tools, hasTool });
    active += 1;
    maxActive = Math.max(maxActive, active);
    if (/PARTIAL/.test(text)) {
      sendPartialSlow(res, payload);
      return;
    }
    const delay = /SLOW/.test(text) ? 350 : /TIMEOUT/.test(text) ? 3000 : /CANCEL/.test(text) ? 2500 : 0;
    const respond = () => {
      if (res.destroyed) { active = Math.max(0, active - 1); return; }
      if (/WRITE_MARKER/.test(text)) {
        if (!hasTool) {
          sendToolCall(res, payload, "bash", { command: "echo worktree > marker.txt" });
        } else {
          sendText(res, payload, "WRITE_DONE marker.txt created", { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 });
        }
        return;
      }
      let usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
      if (/BUDGET/.test(text)) usage = { prompt_tokens: 4000, completion_tokens: 1000, total_tokens: 5000 };
      let reply = "OK_OUTPUT";
      if (/TASK_A/.test(text)) reply = "A_OUTPUT";
      else if (/TASK_B/.test(text)) reply = /A_OUTPUT/.test(text) ? "B_OUTPUT_SAW_A" : "B_OUTPUT_NO_A";
      else if (/SLOW/.test(text)) reply = "SLOW_OUTPUT";
      else if (/WRITE_MARKER/.test(text)) reply = "WRITE_DONE";
      else if (/CANCEL/.test(text)) reply = "CANCEL_OUTPUT";
      sendText(res, payload, reply, usage);
    };
    if (delay > 0) setTimeout(respond, delay); else respond();
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const mockPort = server.address().port;
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({
  providers: {
    mock: {
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: "mock-key",
      api: "openai-completions",
      authHeader: true,
      models: [{ id: "mock-model", name: "Mock Model", input: ["text"], contextWindow: 1048576, maxTokens: 32768, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    },
  },
}, null, 2));
writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [] }, null, 2));
writeFileSync(path.join(agentDir, "auth.json"), "{}");

let stateEvents = 0;
let recordEvents = 0;
const runtime = new SwarmRuntime({
  getAgentDir: () => agentDir,
  resolveRuntime: (cwd, dir) => resolvePiRuntime({ projectRoot: root, packaged: false, resourcesPath: "", prefs: {}, agentDir: dir, cwd }),
  onState: () => { stateEvents += 1; },
  onRecord: () => { recordEvents += 1; },
  checkpoints: new CheckpointService({ checkpointsDir: path.join(tmp, "checkpoints") }),
  log: (m) => console.log("[runtime]", m),
});
await runtime.start();
const base = { cwd: workspace, provider: "mock", model: "mock-model", thinking: "off" };
const results = {};

try {
  // HTTP auth + NDJSON bridge
  const noAuth = await fetch(`${runtime.bridgeUrl}/health`);
  const auth = await fetch(`${runtime.bridgeUrl}/health`, { headers: { Authorization: `Bearer ${runtime.bridgeToken}` } });
  results.health = { noAuth: noAuth.status, auth: auth.status };

  // 1) single subagent over bridge
  const spawnRes = await fetch(`${runtime.bridgeUrl}/spawn`, {
    method: "POST",
    headers: { Authorization: `Bearer ${runtime.bridgeToken}`, "content-type": "application/json" },
    body: JSON.stringify({ ...base, title: "single", tasks: [{ id: "a", task: "TASK_A", role: "researcher" }] }),
  });
  const spawnText = await spawnRes.text();
  const lines = spawnText.trim().split("\n").map((l) => JSON.parse(l));
  results.bridge = { status: spawnRes.status, lines: lines.length, types: [...new Set(lines.map((l) => l.type))], resultStatus: lines.find((l) => l.type === "result")?.group?.status, resultOut: lines.find((l) => l.type === "result")?.group?.agents?.[0]?.output };

  // 2) DAG + roles + concurrency
  requests.length = 0;
  maxActive = 0;
  const dag = await runtime.run({
    ...base,
    title: "dag",
    concurrency: 2,
    tasks: [
      { id: "a", task: "TASK_A", role: "researcher" },
      { id: "b", task: "TASK_B", role: "coder", dependsOn: ["a"] },
      { id: "s1", task: "SLOW 1", role: "tester" },
      { id: "s2", task: "SLOW 2", role: "tester" },
      { id: "s3", task: "SLOW 3", role: "tester" },
      { id: "s4", task: "SLOW 4", role: "tester" },
    ],
  });
  const reqA = requests.find((r) => /TASK_A/.test(r.text));
  const reqB = requests.find((r) => /TASK_B/.test(r.text));
  const reqS = requests.filter((r) => /SLOW/.test(r.text));
  results.dag = {
    status: dag.status,
    agents: dag.agents.map((a) => ({ id: a.id, role: a.role, isolation: a.isolation, status: a.status, output: a.output, tools: a.tools, provisional: a.provisionalText, summaries: a.interimSummaries?.length || 0 })),
    maxActive,
    reqA: reqA?.tools,
    reqB: reqB?.tools,
    reqS: reqS[0]?.tools,
    bSawA: /A_OUTPUT/.test(reqB?.text || ""),
    worktrees: dag.agents.filter((a) => a.effectiveCwd !== workspace).map((a) => ({ id: a.id, wt: a.worktreePath, changed: a.changedFiles, gone: !existsSync(a.worktreePath || "") })),
  };

  // 3) worktree isolation with bash write
  const wr = await runtime.run({ ...base, title: "write", tasks: [{ id: "w", task: "WRITE_MARKER", role: "coder" }] });
  results.worktree = {
    status: wr.status,
    agentStatus: wr.agents[0].status,
    output: wr.agents[0].output,
    changedFiles: wr.agents[0].changedFiles,
    worktreePath: wr.agents[0].worktreePath,
    worktreeGone: !existsSync(wr.agents[0].worktreePath || ""),
    originalHasMarker: existsSync(path.join(workspace, "marker.txt")),
    effectiveCwdIsWorktree: wr.agents[0].effectiveCwd !== workspace,
  };

  // 4) budget exceeded
  const budget = await runtime.run({ ...base, title: "budget", budgetTokens: 100, tasks: [{ id: "b", task: "BUDGET", role: "researcher" }] });
  results.budget = { status: budget.status, error: budget.error, agentStatus: budget.agents[0].status, tokens: budget.tokens.total };

  // 5) cancel group while running
  const cancelPromise = runtime.run({ ...base, title: "cancel", tasks: [{ id: "c1", task: "CANCEL 1", role: "researcher" }, { id: "c2", task: "CANCEL 2", role: "researcher" }], concurrency: 1 });
  await sleep(900);
  const activeGroup = runtime.listGroups().find((g) => g.title === "cancel");
  const cancelOk = activeGroup ? runtime.cancel(activeGroup.id) : false;
  const cancelled = await cancelPromise;
  results.cancel = { cancelOk, status: cancelled.status, agentStatuses: cancelled.agents.map((a) => a.status), error: cancelled.error };

  // 6) soft timeout: detached stream does not cancel; provisional results queryable; extend resets deadline; recall keeps partial
  const softRes = await fetch(`${runtime.bridgeUrl}/spawn`, {
    method: "POST",
    headers: { Authorization: `Bearer ${runtime.bridgeToken}`, "content-type": "application/json" },
    body: JSON.stringify({ ...base, title: "soft-timeout", tasks: [{ id: "p", task: "PARTIAL", role: "researcher", timeoutMs: 1200 }], timeoutMs: 1200 }),
  });
  const softReader = softRes.body.getReader();
  const softDecoder = new TextDecoder();
  let softBuf = "";
  let timeoutEvent = null;
  const softDeadline = Date.now() + 5000;
  while (!timeoutEvent && Date.now() < softDeadline) {
    const { done, value } = await softReader.read();
    if (done) break;
    softBuf += softDecoder.decode(value, { stream: true });
    let nl = softBuf.indexOf("\n");
    while (nl >= 0) {
      const line = softBuf.slice(0, nl).trim();
      softBuf = softBuf.slice(nl + 1);
      if (line) {
        const ev = JSON.parse(line);
        if (ev.type === "timeout") timeoutEvent = ev;
      }
      nl = softBuf.indexOf("\n");
    }
  }
  await softReader.cancel().catch(() => {});
  await sleep(250);
  const softGroupId = timeoutEvent?.group?.id || "";
  const groupFetch = async (gid) => {
    const r = await fetch(`${runtime.bridgeUrl}/group?groupId=${encodeURIComponent(gid)}`, { headers: { Authorization: `Bearer ${runtime.bridgeToken}` } });
    return await r.json();
  };
  const softAfterDetach = softGroupId ? (await groupFetch(softGroupId)).group : null;
  let softExtend = null;
  if (softGroupId) {
    const extRes = await fetch(`${runtime.bridgeUrl}/extend`, {
      method: "POST",
      headers: { Authorization: `Bearer ${runtime.bridgeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ groupId: softGroupId, agentId: "p", extensionMs: 1000, wait: false }),
    });
    const extData = await extRes.json();
    softExtend = { ok: extData.ok, awaiting: extData.group?.agents?.[0]?.awaitingDecision, extensions: extData.group?.agents?.[0]?.extensionCount, deadlineReset: Boolean(extData.group?.agents?.[0]?.deadlineAt) };
  }
  await sleep(1200);
  const softSecondTimeout = softGroupId ? (await groupFetch(softGroupId)).group : null;
  let softRecall = null;
  let softFinal = null;
  if (softGroupId) {
    const recallRes = await fetch(`${runtime.bridgeUrl}/recall`, {
      method: "POST",
      headers: { Authorization: `Bearer ${runtime.bridgeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ groupId: softGroupId, agentId: "p" }),
    });
    softRecall = await recallRes.json();
    for (let i = 0; i < 50; i++) {
      await sleep(100);
      const g = (await groupFetch(softGroupId)).group;
      if (g && (g.status === "completed" || g.status === "failed" || g.agents?.[0]?.status === "recalled")) { softFinal = g; break; }
    }
  }
  results.softTimeout = {
    timeoutType: timeoutEvent?.type,
    timeoutAgentId: timeoutEvent?.agentId,
    deadlineExceeded: Boolean(timeoutEvent?.deadlineExceededAt),
    afterDetach: softAfterDetach ? { status: softAfterDetach.status, agentStatus: softAfterDetach.agents[0].status, awaiting: softAfterDetach.agents[0].awaitingDecision, provisional: softAfterDetach.agents[0].provisionalText, error: softAfterDetach.agents[0].error } : null,
    extend: softExtend,
    secondAwaiting: softSecondTimeout?.agents?.[0]?.awaitingDecision,
    extensionCount: softSecondTimeout?.agents?.[0]?.extensionCount,
    recall: softRecall ? { ok: softRecall.ok, recalled: softRecall.recalled } : null,
    final: softFinal ? { status: softFinal.status, partial: softFinal.partial, awaiting: softFinal.awaitingDecision, agentStatus: softFinal.agents[0].status, error: softFinal.agents[0].error, recallReason: softFinal.agents[0].recallReason, provisional: softFinal.agents[0].provisionalText } : null,
  };

  results.events = { stateEvents, recordEvents };
  results.groups = runtime.listGroups().map((g) => ({ id: g.id, title: g.title, status: g.status, agents: g.agents.length }));
  console.log("HEALTH:", JSON.stringify(results.health));
  console.log("BRIDGE:", JSON.stringify(results.bridge));
  console.log("DAG_LINE:", JSON.stringify({ status: results.dag.status, maxActive: results.dag.maxActive, bSawA: results.dag.bSawA, reqA: results.dag.reqA, reqB: results.dag.reqB, reqS: results.dag.reqS, agents: results.dag.agents.map((a) => ({ id: a.id, role: a.role, iso: a.isolation, st: a.status, out: (a.output || "").slice(0, 30), tools: a.tools })), worktrees: results.dag.worktrees.map((w) => ({ id: w.id, changed: w.changed, gone: w.gone })) }));
  console.log("WORKTREE:", JSON.stringify(results.worktree));
  console.log("BUDGET:", JSON.stringify(results.budget));

  console.log("CANCEL:", JSON.stringify(results.cancel));
  console.log("SOFT_TIMEOUT:", JSON.stringify(results.softTimeout));
  console.log("EVENTS_GROUPS:", JSON.stringify({ events: results.events, groups: results.groups }));

  const assert = (cond, message) => { if (!cond) throw new Error("ASSERT: " + message); };
  assert(results.health.noAuth === 401 && results.health.auth === 200, "bridge auth health");
  assert(results.bridge.status === 200 && results.bridge.resultStatus === "completed" && results.bridge.resultOut === "A_OUTPUT", "bridge single subagent");
  assert(results.dag.status === "completed", "DAG completed");
  assert(results.dag.maxActive <= 2 && results.dag.maxActive >= 1, "DAG concurrency bounded: " + results.dag.maxActive);
  assert(results.dag.bSawA === true, "dependsOn context passed to dependent task");
  assert(results.dag.agents.every((a) => (a.provisional || "").length > 0), "completed agents keep provisionalText");
  assert(results.dag.agents.every((a) => a.summaries >= 1), "completed agents record interimSummaries");
  const agentA = results.dag.agents.find((a) => a.id === "a");
  const agentB = results.dag.agents.find((a) => a.id === "b");
  const agentS = results.dag.agents.find((a) => a.id === "s1");
  assert(agentA && agentA.role === "researcher" && agentA.isolation === "readonly", "researcher readonly");
  assert(agentA.tools.includes("read") && !agentA.tools.includes("edit") && !agentA.tools.includes("write"), "researcher tools");
  assert(agentB && agentB.role === "coder" && agentB.isolation === "worktree", "coder worktree");
  assert(agentS && agentS.role === "tester" && agentS.isolation === "worktree" && !agentS.tools.includes("edit"), "tester worktree without edit");
  assert(results.dag.reqA && !results.dag.reqA.includes("subagent") && !results.dag.reqA.includes("swarm"), "nested spawn disabled");
  assert(results.dag.worktrees.every((w) => w.gone === true), "unchanged worktrees cleaned up");
  assert(results.worktree.status === "completed" && results.worktree.agentStatus === "completed", "worktree run completed");
  assert(results.worktree.worktreeGone === false && results.worktree.originalHasMarker === false, "changed worktree retained for review, main workspace untouched");
  assert(results.worktree.effectiveCwdIsWorktree === true && results.worktree.changedFiles.includes("marker.txt"), "worktree changed files detected");
  assert(results.budget.status === "failed" && results.budget.agentStatus === "cancelled", "budget exceeded stops agent");
  assert(results.cancel.cancelOk === true && results.cancel.status === "cancelled", "cancel group");
  const soft = results.softTimeout;
  assert(soft.timeoutType === "timeout" && soft.timeoutAgentId === "p" && soft.deadlineExceeded === true, "soft timeout emits timeout event");
  assert(soft.afterDetach && soft.afterDetach.status === "running" && soft.afterDetach.agentStatus === "running" && soft.afterDetach.awaiting === true && !soft.afterDetach.error, "detached stream does not cancel; agent awaits decision");
  assert((soft.afterDetach?.provisional || "").includes("Preliminary result: partial findings"), "provisional result queryable after soft timeout");
  assert(soft.extend?.ok === true && soft.extend.awaiting === false && soft.extend.extensions === 1 && soft.extend.deadlineReset === true, "extend clears awaiting decision and resets deadline");
  assert(soft.secondAwaiting === true && soft.extensionCount === 1, "extended deadline triggers a new soft timeout");
  assert(soft.recall?.ok === true && soft.recall.recalled === 1, "recall reports recalled agent");
  assert(soft.final && soft.final.status === "completed" && soft.final.partial === true && soft.final.awaiting === false && soft.final.agentStatus === "recalled", "recall keeps partial result and finalizes group as completed/partial");
  assert(soft.final && !soft.final.error && /Recalled by orchestrator/i.test(soft.final.recallReason || ""), "recall is not an error and keeps reason");
  assert((soft.final?.provisional || "").includes("Preliminary result: partial findings"), "recalled partial output retained");
  // 7) review / apply / discard retained worktree
  const wrAgent = wr.agents[0];
  const agentDiff = await runtime.getAgentDiff(wr.id, wrAgent.id);
  assert(agentDiff.ok && agentDiff.diff.includes("marker.txt") && agentDiff.files.includes("marker.txt"), "getAgentDiff shows worktree diff");
  const conflictApply = await runtime.applyAgent(wr.id, wrAgent.id);
  assert(conflictApply.ok === true && conflictApply.safetyCheckpointId, "apply succeeds on clean main workspace");
  assert(readFileSync(path.join(workspace, "marker.txt"), "utf8").trim() === "worktree", "applied marker content in main workspace");
  assert(existsSync(wrAgent.worktreePath), "worktree retained after apply until discard");
  const discardRes = await runtime.discardAgent(wr.id, wrAgent.id);
  assert(discardRes.ok && !existsSync(wrAgent.worktreePath), "discard removes retained worktree");
  const wrAfter = runtime.getGroup(wr.id).agents[0];
  assert(wrAfter.discarded === true && wrAfter.applied === true && wrAfter.worktreeAvailable === false, "group state reflects apply/discard");
  assert(existsSync(path.join(agentDir, "swarm-history.json")), "swarm history persisted");
  assert(results.events.stateEvents > 0, "state events emitted");
  assert(results.groups.length >= 6, "runtime keeps group snapshots");
  console.log("SWARM_RUNTIME_OK");
} finally {
  await runtime.stop();
  server.close();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}
