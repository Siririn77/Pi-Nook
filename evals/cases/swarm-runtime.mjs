import http from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(os.tmpdir(), "swarm-test-"));
const agentDir = path.join(tmp, "agent");
const profileDir = path.join(tmp, "profiles", "other");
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
const { SwarmRuntime, buildSubagentToolArgs } = await import(pathToFileURL(path.join(bundleDir, "swarm.js")).href);
const { parseArgs: parsePiArgs } = await import(pathToFileURL(path.join(root, "node_modules/@earendil-works/pi-coding-agent/dist/cli/args.js")).href);
const { resolvePiRuntime } = await import(pathToFileURL(path.join(bundleDir, "pi-runtime.js")).href);
const { CheckpointService } = await import(pathToFileURL(path.join(bundleDir, "checkpoints.js")).href);
mkdirSync(path.join(agentDir, "memory"), { recursive: true });
mkdirSync(path.join(profileDir, "memory"), { recursive: true });
// Eval children run headless without a permission prompt UI; never-ask lets the
// mock bash tool execute git commit inside the isolated eval workspace.
writeFileSync(path.join(agentDir, "permissions.json"), JSON.stringify({ mode: "never-ask" }));
writeFileSync(path.join(profileDir, "permissions.json"), JSON.stringify({ mode: "never-ask" }));
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, "README.md"), "# swarm test\n");
execFileSync("git", ["init", "-q"], { cwd: workspace });
execFileSync("git", ["-C", workspace, "add", "-A"]);
execFileSync("git", ["-C", workspace, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init"]);

const requests = [];
let active = 0;
let maxActive = 0;
const toolMode = new Map();
const retryFailures = new Map();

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
    const systemText = messages.filter((m) => m.role === "system").map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")).join("\n");
    requests.push({ text: userText, systemText, tools, hasTool, model: payload.model });
    const failKey = /RETRY_INNER_500/.test(text) ? "inner" : /RETRY_OUTER_400/.test(text) ? "outer" : /RETRY_AUTH_401/.test(text) ? "auth" : "";
    if (failKey) {
      const count = (retryFailures.get(failKey) || 0) + 1;
      retryFailures.set(failKey, count);
      if (failKey === "auth") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid API key", type: "authentication_error" } }));
        return;
      }
      if (failKey === "inner" && count === 1) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "The provider is temporarily overloaded, please retry", type: "server_error" } }));
        return;
      }
      if (failKey === "outer" && count === 1) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "upstream provider hiccup", type: "upstream_tantrum" } }));
        return;
      }
    }
    active += 1;
    maxActive = Math.max(maxActive, active);
    if (/PARTIAL/.test(text)) {
      sendPartialSlow(res, payload);
      return;
    }
    const delay = /SLOW/.test(text) ? 350 : /TIMEOUT/.test(text) ? 3000 : /CANCEL/.test(text) ? 2500 : 0;
    const respond = () => {
      if (res.destroyed) { active = Math.max(0, active - 1); return; }
      if (/GIT_COMMIT_MARKER/.test(text)) {
        if (!hasTool) {
          sendToolCall(res, payload, "bash", { command: "echo committed > committed.txt && git add -A && git -c user.name=Mock -c user.email=mock@example.com commit -qm 'mock commit'" });
        } else {
          sendText(res, payload, "GIT_COMMIT_DONE committed.txt created", { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 });
        }
        return;
      }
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
      if (/REPORT_OK/.test(text)) {
        reply = [
          "## Final report",
          "Outcome: verified report extraction works",
          "Changes:",
          "- none — read-only research",
          "Verification:",
          "- `npm run eval:unit` → pass",
          "Evidence:",
          "- electron/swarm.ts:1 — report parser",
          "Risks / blockers:",
          "- none",
          "Recommended next steps:",
          "- none",
        ].join("\n");
      } else if (/REPORT_CODER/.test(text)) {
        reply = [
          "## Final report",
          "Outcome: coder report without a Changes section",
          "Verification:",
          "- `npm test` → pass",
          "Evidence:",
          "- README.md:1 — checked",
          "Risks / blockers:",
          "- none",
          "Recommended next steps:",
          "- none",
        ].join("\n");
      } else if (/REPORT_BAD/.test(text)) {
        reply = "I did the thing.";
      } else if (/TASK_A/.test(text)) reply = "A_OUTPUT";
      else if (/TASK_B/.test(text)) reply = /A_OUTPUT/.test(text) ? "B_OUTPUT_SAW_A" : "B_OUTPUT_NO_A";
      else if (/SLOW/.test(text)) reply = "SLOW_OUTPUT";
      else if (/WRITE_MARKER/.test(text)) reply = "WRITE_DONE";
      else if (/LONG_OUTPUT/.test(text)) reply = "L".repeat(3000);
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
writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({
  defaultProvider: "mock",
  defaultModel: "mock-model",
  defaultThinkingLevel: "off",
  packages: [],
  retry: { enabled: true, maxRetries: 3, baseDelayMs: 20, maxAgentDelayMs: 100, provider: { maxRetries: 0 } },
}, null, 2));
writeFileSync(path.join(agentDir, "auth.json"), "{}");
writeFileSync(path.join(profileDir, "models.json"), JSON.stringify((() => {
  const models = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
  models.providers.mock.models.push({ id: "mock-b", name: "Mock Model B", input: ["text"], contextWindow: 1048576, maxTokens: 32768, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
  return models;
})(), null, 2));
writeFileSync(path.join(profileDir, "settings.json"), JSON.stringify((() => {
  const settings = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  settings.defaultProvider = "mock";
  settings.defaultModel = "mock-b";
  return settings;
})(), null, 2));
writeFileSync(path.join(profileDir, "auth.json"), "{}");
writeFileSync(path.join(profileDir, "memory", "soul.md"), "# Soul\nProfile Other soul\n");

let stateEvents = 0;
let recordEvents = 0;
const resolveRuntimeCalls = [];
const resolveProfileRef = (ref) => {
  const query = String(ref || "").trim().toLowerCase();
  if (query === "other" || query === "other profile") return { id: "other", name: "Other Profile", agentDir: profileDir };
  return null;
};
const runtime = new SwarmRuntime({
  getAgentDir: () => agentDir,
  getProfileId: () => "default",
  resolveProfile: resolveProfileRef,
  resolveRuntime: (cwd, dir) => {
    resolveRuntimeCalls.push({ cwd, dir });
    return resolvePiRuntime({ projectRoot: root, packaged: false, resourcesPath: "", prefs: {}, agentDir: dir, cwd });
  },
  onState: () => { stateEvents += 1; },
  onRecord: () => { recordEvents += 1; },
  checkpoints: new CheckpointService({ checkpointsDir: path.join(tmp, "checkpoints") }),
  log: (m) => console.log("[runtime]", m),
  streamHeartbeatMs: 40,
});
await runtime.start();
const base = { cwd: workspace, provider: "mock", model: "mock-model", thinking: "off" };
const briefA = [
  "Goal: research TASK_A behaviour in electron/swarm.ts.",
  "Why / Context: verify the orchestrator prompt contract and report wiring before changing anything.",
  "Scope & exact paths: electron/swarm.ts, evals/cases/swarm-runtime.mjs.",
  "Constraints & non-goals: read-only research; do not edit files and do not touch README.md.",
  "Deliverable & output format: concise findings using the structured final report headings.",
  "Verification / definition of done: cite evidence file:line and reference `npm run eval:unit`.",
  "Evidence required: file:line anchors and command names.",
  "Risks / pitfalls: stale line numbers and missing dependency context.",
].join("\n");
const briefB = [
  "Goal: implement TASK_B using the TASK_A findings.",
  "Why / Context: confirm dependency output is passed to dependent tasks.",
  "Scope & exact paths: src/example.ts and electron/swarm.ts.",
  "Constraints & non-goals: worktree isolation only; do not modify README.md.",
  "Deliverable & output format: structured report with Outcome, Changes, Verification, Evidence, Risks, Next steps.",
  "Verification / definition of done: run `npm test` and check the exit code.",
  "Evidence required: file:line anchors and command output.",
  "Risks / pitfalls: missing dependency context or stale paths.",
].join("\n");
const results = {};
let runtime2;
let runtime4;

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
  const singleGroup = lines.find((l) => l.type === "result")?.group;
  results.bridge = { status: spawnRes.status, lines: lines.length, types: [...new Set(lines.map((l) => l.type))], resultStatus: singleGroup?.status, resultOut: singleGroup?.agents?.[0]?.output, displayName: singleGroup?.agents?.[0]?.displayName };

  // 1b) long quiet spawn streams: scheduled progress state must flush and heartbeats must keep the fetch alive
  const liveAbort = new AbortController();
  const liveTimer = setTimeout(() => liveAbort.abort(), 4000);
  const liveLines = [];
  let liveBuf = "";
  try {
    const liveRes = await fetch(`${runtime.bridgeUrl}/spawn`, {
      method: "POST",
      signal: liveAbort.signal,
      headers: { Authorization: `Bearer ${runtime.bridgeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ ...base, title: "live-stream", tasks: [{ id: "live", task: "PARTIAL LIVE_STREAM", role: "researcher" }] }),
    });
    const liveReader = liveRes.body.getReader();
    const liveDecoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await liveReader.read();
        if (done) break;
        liveBuf += liveDecoder.decode(value, { stream: true });
        let nl = liveBuf.indexOf("\n");
        while (nl >= 0) {
          const line = liveBuf.slice(0, nl).trim();
          liveBuf = liveBuf.slice(nl + 1);
          if (line) liveLines.push(JSON.parse(line));
          nl = liveBuf.indexOf("\n");
        }
        const heartbeats = liveLines.filter((l) => l.type === "heartbeat").length;
        const runningStates = liveLines.filter((l) => l.type === "state" && l.group?.status === "running").length;
        if (heartbeats >= 1 && runningStates >= 2) break;
      }
    } finally {
      await liveReader.cancel().catch(() => {});
    }
  } catch (error) {
    if (!(error instanceof Error && /abort/i.test(error.message))) throw error;
  } finally {
    clearTimeout(liveTimer);
  }
  await sleep(300);
  results.liveStream = {
    heartbeats: liveLines.filter((l) => l.type === "heartbeat").length,
    runningStates: liveLines.filter((l) => l.type === "state" && l.group?.status === "running").length,
    types: [...new Set(liveLines.map((l) => l.type))],
  };

  // 2) DAG + roles + concurrency
  requests.length = 0;
  maxActive = 0;
  const dag = await runtime.run({
    ...base,
    title: "dag",
    concurrency: 2,
    tasks: [
      { id: "a", task: briefA, role: "researcher" },
      { id: "b", task: briefB, role: "coder", dependsOn: ["a"] },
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
    agents: dag.agents.map((a) => ({ id: a.id, displayName: a.displayName, briefWarnings: a.briefWarnings, role: a.role, isolation: a.isolation, status: a.status, output: a.output, tools: a.tools, provisional: a.provisionalText, summaries: a.interimSummaries?.length || 0 })),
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

  // 3b) names + brief warnings + structured final report extraction
  const reportBrief = [
    "Goal: verify the final report parsing contract.",
    "Why / Context: the orchestrator needs structured reports with evidence.",
    "Scope & exact paths: electron/swarm.ts, evals/cases/swarm-runtime.mjs.",
    "Constraints & non-goals: read-only; do not edit files.",
    "Deliverable & output format: structured final report headings.",
    "Verification / definition of done: run `npm run eval:unit` and report pass/fail.",
    "Evidence required: file:line anchors and command output.",
    "Risks / pitfalls: parser may miss headings or bullets.",
  ].join("\n");
  requests.length = 0;
  const reportOk = await runtime.run({ ...base, title: "report-ok", tasks: [{ id: "r", task: `${reportBrief}\nREPORT_OK`, role: "researcher" }] });
  const reportOkAgent = reportOk.agents[0];
  const reportOkReq = requests.find((r) => /REPORT_OK/.test(r.text));
  requests.length = 0;
  const reportBad = await runtime.run({ ...base, title: "report-bad", tasks: [{ id: "r", task: "REPORT_BAD", role: "researcher" }] });
  const reportBadAgent = reportBad.agents[0];
  const reportBadReq = requests.find((r) => /REPORT_BAD/.test(r.text));
  requests.length = 0;
  const reportCoder = await runtime.run({ ...base, title: "report-coder", tasks: [{ id: "c", task: `${reportBrief}\nREPORT_CODER`, role: "coder" }] });
  const reportCoderAgent = reportCoder.agents[0];
  results.contract = {
    names: {
      single: singleGroup?.agents?.[0]?.displayName,
      dag: dag.agents.map((a) => a.displayName),
      reportOk: reportOkAgent.displayName,
      reportBad: reportBadAgent.displayName,
      reportCoder: reportCoderAgent.displayName,
    },
    brief: {
      detailed: dag.agents.find((a) => a.id === "a")?.briefWarnings || null,
      short: dag.agents.find((a) => a.id === "s1")?.briefWarnings || null,
      reportBad: reportBadAgent.briefWarnings || null,
    },
    reportOk: {
      structured: reportOkAgent.finalReport?.structured,
      outcome: reportOkAgent.finalReport?.outcome,
      changes: reportOkAgent.finalReport?.changes,
      verification: reportOkAgent.finalReport?.verification,
      evidence: reportOkAgent.finalReport?.evidence,
      risks: reportOkAgent.finalReport?.risks,
      nextSteps: reportOkAgent.finalReport?.nextSteps,
      warnings: reportOkAgent.reportWarnings || null,
      promptHasContract: /Execution contract:/.test(reportOkReq?.text || ""),
      promptHasSubagentName: /Subagent: .*\(r\)/.test(reportOkReq?.text || ""),
      systemHasReportContract: /Final report contract/.test(reportOkReq?.systemText || "") && /Preliminary result:/.test(reportOkReq?.systemText || "") && /Outcome:/.test(reportOkReq?.systemText || "") && /display name/i.test(reportOkReq?.systemText || ""),
    },
    reportBad: {
      structured: reportBadAgent.finalReport?.structured,
      warnings: reportBadAgent.reportWarnings || null,
      promptHasBriefWarning: /Brief warnings \(non-blocking/.test(reportBadReq?.text || ""),
    },
    reportCoder: {
      structured: reportCoderAgent.finalReport?.structured,
      warnings: reportCoderAgent.reportWarnings || null,
    },
  };

  // 3c) slim state preview + full payload on demand, timeline events + transcript
  requests.length = 0;
  const longGroup = await runtime.run({ ...base, title: "long-output", tasks: [{ id: "l", task: "LONG_OUTPUT", role: "researcher" }] });
  const longPreview = runtime.listGroupsPreview().find((g) => g.id === longGroup.id);
  const longFull = runtime.getGroup(longGroup.id);
  results.payload = {
    previewOutLen: longPreview?.agents?.[0]?.output?.length || 0,
    previewFieldLen: longPreview?.agents?.[0]?.outputPreview?.length || 0,
    fullOutLen: longFull?.agents?.[0]?.output?.length || 0,
    previewJsonBytes: Buffer.byteLength(JSON.stringify(longPreview || {})),
    fullJsonBytes: Buffer.byteLength(JSON.stringify(longFull || {})),
  };
  const wrEvents = runtime.getGroupEvents(wr.id);
  const transcript = runtime.getAgentTranscript(wr.id, "w");
  const missingTranscript = runtime.getAgentTranscript(wr.id, "nope");
  const evRouteRes = await fetch(`${runtime.bridgeUrl}/events?groupId=${encodeURIComponent(wr.id)}`, { headers: { Authorization: `Bearer ${runtime.bridgeToken}` } });
  const evRoute = await evRouteRes.json();
  results.eventsExt = {
    writeEventTypes: [...new Set(wrEvents.map((e) => e.recordType))],
    writeEvents: wrEvents.length,
    writeSeqOk: wrEvents.every((e, idx) => typeof e.seq === "number" && (idx === 0 || e.seq > wrEvents[idx - 1].seq)),
    transcriptKinds: [...new Set(transcript.events.map((e) => e.kind))],
    transcriptHasTask: transcript.events.some((e) => e.kind === "user" && /WRITE_MARKER/.test(e.text || "")),
    transcriptHasBash: transcript.events.some((e) => e.kind === "tool_call" && e.toolName === "bash"),
    transcriptHasOutput: transcript.events.some((e) => e.kind === "assistant" && /WRITE_DONE/.test(e.text || "")),
    transcriptError: transcript.error || null,
    missingError: missingTranscript.error || null,
    eventsRouteOk: evRouteRes.status === 200 && evRoute.ok === true,
    eventsRouteCount: Array.isArray(evRoute.events) ? evRoute.events.length : -1,
  };

  // 3d) subagent provider retries: Pi auto-retry and swarm-level re-run
  retryFailures.clear();
  requests.length = 0;
  const retryInner = await runtime.run({ ...base, title: "retry-inner", tasks: [{ id: "r", task: "RETRY_INNER_500", role: "researcher" }] });
  const retryInnerAgent = retryInner.agents[0];
  const retryInnerEvents = runtime.getGroupEvents(retryInner.id).map((e) => e.recordType);
  results.retryInner = {
    status: retryInner.status,
    agentStatus: retryInnerAgent.status,
    output: retryInnerAgent.output,
    retryCount: retryInnerAgent.retryCount,
    maxRetries: retryInnerAgent.maxRetries,
    requests: requests.filter((r) => /RETRY_INNER_500/.test(r.text)).length,
    hasAutoRetry: retryInnerEvents.includes("auto_retry"),
    hasAgentRetry: retryInnerEvents.includes("agent_retry"),
  };

  retryFailures.clear();
  requests.length = 0;
  const retryOuter = await runtime.run({ ...base, title: "retry-outer", tasks: [{ id: "r", task: "RETRY_OUTER_400", role: "researcher" }] });
  const retryOuterAgent = retryOuter.agents[0];
  const retryOuterEvents = runtime.getGroupEvents(retryOuter.id);
  const retryOuterAttempts = requests.filter((r) => /RETRY_OUTER_400/.test(r.text));
  results.retryOuter = {
    status: retryOuter.status,
    agentStatus: retryOuterAgent.status,
    output: retryOuterAgent.output,
    error: retryOuterAgent.error,
    retryCount: retryOuterAgent.retryCount,
    maxRetries: retryOuterAgent.maxRetries,
    requests: retryOuterAttempts.length,
    agentRetry: retryOuterEvents.find((e) => e.recordType === "agent_retry") || null,
    promptHasRetryNote: /Retry note: this is attempt 2/.test(retryOuterAttempts[1]?.text || ""),
    finalStopReason: retryOuterAgent.stopReason,
  };

  retryFailures.clear();
  requests.length = 0;
  const retryAuth = await runtime.run({ ...base, title: "retry-auth", tasks: [{ id: "r", task: "RETRY_AUTH_401", role: "researcher" }] });
  const retryAuthAgent = retryAuth.agents[0];
  results.retryAuth = {
    status: retryAuth.status,
    agentStatus: retryAuthAgent.status,
    retryCount: retryAuthAgent.retryCount,
    error: retryAuthAgent.error,
    requests: requests.filter((r) => /RETRY_AUTH_401/.test(r.text)).length,
    hasAgentRetry: runtime.getGroupEvents(retryAuth.id).some((e) => e.recordType === "agent_retry"),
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

  // 6b) duplicate default id t1 across concurrent groups: group-scoped extend,
  // steer and agent cancel must not touch the other group.
  const waitGroup = async (title, pred = () => true) => {
    for (let i = 0; i < 200; i++) {
      const g = runtime.listGroups().find((candidate) => candidate.title === title);
      if (g && pred(g)) return g;
      await sleep(25);
    }
    return null;
  };
  const dupA = runtime.run({ ...base, title: "dup-t1-A", tasks: [{ id: "t1", task: "CANCEL DUP_A", role: "researcher", timeoutMs: 10000 }] });
  await sleep(80);
  const dupB = runtime.run({ ...base, title: "dup-t1-B", tasks: [{ id: "t1", task: "CANCEL DUP_B", role: "researcher", timeoutMs: 10000 }] });
  const dupAGroup = await waitGroup("dup-t1-A", (g) => g.agents[0]?.status === "running" && g.agents[0]?.deadlineAt);
  const dupBGroup = await waitGroup("dup-t1-B", (g) => g.agents[0]?.status === "running" && g.agents[0]?.deadlineAt);
  const dupADeadlineBefore = dupAGroup?.agents?.[0]?.deadlineAt || 0;
  const dupBDeadlineBefore = dupBGroup?.agents?.[0]?.deadlineAt || 0;
  const dupExtend = dupAGroup ? runtime.extendDeadline(dupAGroup.id, "t1", 300_000) : { ok: false };
  const dupExtendAgent = dupExtend.group?.agents?.find((a) => a.id === "t1");
  const dupBAfterExtend = dupBGroup ? runtime.listGroups().find((g) => g.id === dupBGroup.id) : null;
  const dupSteerOk = dupAGroup ? await runtime.steer(dupAGroup.id, "t1", "STEER_DUP_A") : false;
  await sleep(120);
  const dupBStillRunning = dupBGroup ? runtime.listGroups().find((g) => g.id === dupBGroup.id)?.agents?.[0]?.status === "running" : false;
  const dupAEvents = dupAGroup ? runtime.getGroupEvents(dupAGroup.id) : [];
  const dupBEvents = dupBGroup ? runtime.getGroupEvents(dupBGroup.id) : [];
  let dupCancelJson = { ok: false, cancelled: false };
  if (dupAGroup) {
    const cancelRes = await fetch(`${runtime.bridgeUrl}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${runtime.bridgeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ groupId: dupAGroup.id, agentId: "t1" }),
    });
    dupCancelJson = await cancelRes.json();
  }
  const dupAFinal = await dupA;
  const dupBFinal = await dupB;
  results.dupT1 = {
    extendOk: dupExtend.ok,
    deadlineBefore: dupADeadlineBefore,
    deadlineAfter: dupExtendAgent?.deadlineAt,
    addedMs: (dupExtendAgent?.deadlineAt || 0) - dupADeadlineBefore,
    timeoutMs: dupExtendAgent?.timeoutMs,
    bDeadlineBefore: dupBDeadlineBefore,
    bDeadlineAfter: dupBAfterExtend?.agents?.[0]?.deadlineAt,
    bDeadlineUnchanged: dupBAfterExtend?.agents?.[0]?.deadlineAt === dupBDeadlineBefore,
    steerOk: dupSteerOk,
    steerA: dupAEvents.filter((e) => e.recordType === "steer").map((e) => ({ agentId: e.agentId, groupId: e.groupId })),
    steerB: dupBEvents.filter((e) => e.recordType === "steer").length,
    bStillRunning: dupBStillRunning,
    cancelJson: dupCancelJson,
    aStatus: dupAFinal.status,
    aAgent: dupAFinal.agents[0]?.status,
    aError: dupAFinal.error,
    bStatus: dupBFinal.status,
    bAgent: dupBFinal.agents[0]?.status,
    bOutput: dupBFinal.agents[0]?.output,
  };

  // 6c) individual cancel finalizes a single-agent and mixed two-agent group as non-success.
  const singleCancelPromise = runtime.run({ ...base, title: "single-cancel", tasks: [{ id: "t1", task: "CANCEL SINGLE_CANCEL", role: "researcher", timeoutMs: 10000 }] });
  const singleCancelGroup = await waitGroup("single-cancel", (g) => g.agents[0]?.status === "running");
  if (singleCancelGroup) runtime.cancel(singleCancelGroup.id, "t1");
  const singleCancelFinal = await singleCancelPromise;
  const twoCancelPromise = runtime.run({
    ...base,
    title: "two-cancel",
    concurrency: 2,
    tasks: [
      { id: "t1", task: "CANCEL TWO_A", role: "researcher", timeoutMs: 10000 },
      { id: "t2", task: "SLOW TWO_B", role: "researcher" },
    ],
  });
  const twoCancelGroup = await waitGroup("two-cancel", (g) => g.agents.every((a) => a.status === "running"));
  if (twoCancelGroup) runtime.cancel(twoCancelGroup.id, "t1");
  const twoCancelFinal = await twoCancelPromise;
  results.individualCancel = {
    single: { status: singleCancelFinal.status, agent: singleCancelFinal.agents[0]?.status, error: singleCancelFinal.error, partial: Boolean(singleCancelFinal.partial) },
    two: { status: twoCancelFinal.status, agents: twoCancelFinal.agents.map((a) => ({ id: a.id, status: a.status })), error: twoCancelFinal.error, partial: Boolean(twoCancelFinal.partial) },
  };

  // 6d) group recall of a DAG is order-independent and emits events only for recalled agents.
  const runRecallOrder = async (label, taskList) => {
    const promise = runtime.run({ ...base, title: label, concurrency: 1, tasks: taskList });
    const running = await waitGroup(label, (g) => g.agents.some((a) => a.id === "a" && a.status === "running"));
    const recallResult = running ? runtime.recall(running.id) : { ok: false, recalled: 0 };
    const final = await promise;
    const events = running ? runtime.getGroupEvents(running.id).filter((e) => e.recordType === "recall") : [];
    return {
      ok: recallResult.ok,
      recalled: recallResult.recalled,
      statuses: Object.fromEntries(final.agents.map((a) => [a.id, a.status])),
      groupStatus: final.status,
      partial: Boolean(final.partial),
      recallEvents: events.map((e) => ({ agentId: e.agentId, status: e.status })).sort((x, y) => String(x.agentId).localeCompare(String(y.agentId))),
    };
  };
  const recallAB = await runRecallOrder("recall-ab", [
    { id: "a", task: "CANCEL RECALL_A", role: "researcher", timeoutMs: 10000 },
    { id: "b", task: "SLOW RECALL_B", role: "researcher", dependsOn: ["a"] },
  ]);
  const recallBA = await runRecallOrder("recall-ba", [
    { id: "b", task: "SLOW RECALL_B", role: "researcher", dependsOn: ["a"] },
    { id: "a", task: "CANCEL RECALL_A", role: "researcher", timeoutMs: 10000 },
  ]);
  results.recallOrder = { ab: recallAB, ba: recallBA };

  // 6e) commits inside the worktree stay visible, retained and applyable.
  requests.length = 0;
  const commitGroup = await runtime.run({ ...base, title: "worktree-commit", tasks: [{ id: "wc", task: "GIT_COMMIT_MARKER", role: "coder" }] });
  const commitAgent = commitGroup.agents[0];
  const commitDiff = await runtime.getAgentDiff(commitGroup.id, "wc");
  const commitWorktreeBefore = commitAgent.worktreePath ? existsSync(commitAgent.worktreePath) : false;
  const commitMainBefore = existsSync(path.join(workspace, "committed.txt"));
  const commitApply = await runtime.applyAgent(commitGroup.id, "wc");
  const commitMainAfter = existsSync(path.join(workspace, "committed.txt")) ? readFileSync(path.join(workspace, "committed.txt"), "utf8").trim() : "";
  const commitAgentAfter = runtime.getGroup(commitGroup.id)?.agents[0];
  const commitDiscard = await runtime.discardAgent(commitGroup.id, "wc");
  results.commitWorktree = {
    status: commitGroup.status,
    agentStatus: commitAgent.status,
    worktreeBefore: commitWorktreeBefore,
    worktreeAvailable: Boolean(commitAgent.worktreeAvailable),
    changedFiles: commitAgent.changedFiles,
    headDiff: commitDiff.ok && commitDiff.files.includes("committed.txt") && /\+committed/.test(commitDiff.diff || ""),
    mainBefore: commitMainBefore,
    applyOk: commitApply.ok,
    mainAfter: commitMainAfter,
    appliedFlag: commitAgentAfter?.applied,
    discarded: commitDiscard.ok && !existsSync(commitAgent.worktreePath || ""),
  };

  results.events = { stateEvents, recordEvents };
  results.groups = runtime.listGroups().map((g) => ({ id: g.id, title: g.title, status: g.status, agents: g.agents.length }));

  // 7c) profile-as-subagent: task profile resolution, per-profile agentDir/session/prompt paths, unknown profile error
  requests.length = 0;
  resolveRuntimeCalls.length = 0;
  const profileGroup = await runtime.run({
    ...base,
    title: "profile-task",
    tasks: [{ id: "p", task: "TASK_A", role: "researcher", profile: "other" }],
  });
  const profileAgent = profileGroup.agents[0];
  const profileReq = requests.find((r) => /TASK_A/.test(r.text));
  requests.length = 0;
  const profileOverrideGroup = await runtime.run({
    ...base,
    title: "profile-model-override",
    tasks: [{ id: "po", task: "TASK_A PROFILE_MODEL_OVERRIDE", role: "researcher", profile: "other", model: "mock/mock-model" }],
  });
  const profileOverrideReq = requests.find((r) => /PROFILE_MODEL_OVERRIDE/.test(r.text) && r.model !== undefined);
  const profileSessionRoot = path.join(profileDir, "sessions", "swarm");
  const profileRuntimeCallDirs = resolveRuntimeCalls.map((call) => path.resolve(call.dir));
  // Inspect the role prompt while a profile task is still running (prompt dirs are cleaned on completion).
  const profileSlowPromise = runtime.run({
    ...base,
    title: "profile-slow",
    tasks: [{ id: "ps", task: "SLOW 1", role: "researcher", profile: "other" }],
  });
  let profileSlowPrompt = "";
  let profileSlowGroupId = "";
  let profileSlowDefaultPromptExists = false;
  for (let i = 0; i < 60; i++) {
    await sleep(50);
    const running = runtime.listGroups().find((g) => g.title === "profile-slow");
    if (!running) continue;
    profileSlowGroupId = running.id;
    const promptPath = path.join(profileDir, "swarm", "runtime", running.id, "ps", "role.md");
    if (existsSync(promptPath)) {
      profileSlowPrompt = readFileSync(promptPath, "utf8");
      profileSlowDefaultPromptExists = existsSync(path.join(agentDir, "swarm", "runtime", running.id, "ps", "role.md"));
      break;
    }
  }
  await profileSlowPromise;
  const defaultAfterProfile = await runtime.run({
    ...base,
    title: "default-profile-after",
    tasks: [{ id: "d", task: "TASK_A", role: "researcher" }],
  });
  let unknownProfileError = "";
  try {
    await runtime.run({ ...base, title: "unknown-profile", tasks: [{ id: "u", task: "TASK_A", role: "researcher", profile: "missing-profile" }] });
  } catch (error) {
    unknownProfileError = error instanceof Error ? error.message : String(error);
  }
  results.profile = {
    groupStatus: profileGroup.status,
    groupProfileId: profileGroup.profileId,
    groupAgentDir: profileGroup.agentDir,
    agentProfileId: profileAgent.profileId,
    agentProfileName: profileAgent.profileName,
    agentAgentDir: profileAgent.agentDir,
    resolveRuntimeUsedProfileDir: profileRuntimeCallDirs.includes(path.resolve(profileDir)),
    sessionPath: profileAgent.sessionPath,
    sessionInProfileDir: Boolean(profileAgent.sessionPath && path.resolve(profileAgent.sessionPath).startsWith(profileSessionRoot + path.sep)),
    sessionFileExists: Boolean(profileAgent.sessionPath && existsSync(profileAgent.sessionPath)),
    slowPromptGroupId: profileSlowGroupId,
    slowPromptHasProfile: profileSlowPrompt.includes("Profile: Other Profile (other)"),
    slowPromptDefaultDirAbsent: !profileSlowDefaultPromptExists,
    childSystemHasProfile: /Profile: Other Profile \(other\)/.test(profileReq?.systemText || ""),
    profileModel: profileReq?.model,
    profileModelIsTargetDefault: profileReq?.model === "mock-b",
    profileOverrideStatus: profileOverrideGroup.status,
    profileOverrideModel: profileOverrideReq?.model,
    profileOverrideUsesExplicitModel: profileOverrideReq?.model === "mock-model",
    unknownProfileError,
    activeGroupProfile: dag.profileId,
    activeGroupAgentDir: dag.agentDir,
    activeDefaultTask: {
      status: defaultAfterProfile.status,
      groupProfileId: defaultAfterProfile.profileId,
      groupAgentDir: defaultAfterProfile.agentDir,
      agentProfileId: defaultAfterProfile.agents[0].profileId,
      agentAgentDir: defaultAfterProfile.agents[0].agentDir,
      sessionUnderDefault: Boolean(defaultAfterProfile.agents[0].sessionPath && path.resolve(defaultAfterProfile.agents[0].sessionPath).startsWith(path.join(agentDir, "sessions", "swarm") + path.sep)),
    },
  };

  // F6 residual: subagent spawn env pins PI_NOOK_PROFILE_ID to the target
  // profile even when the Electron process env has a stale active profile id.
  const probePromptDir = path.join(tmp, "profile-spawn-probe");
  const probeAgentBase = {
    id: "probe",
    groupId: "probe-group",
    index: 0,
    task: "probe",
    role: "coder",
    displayName: "Probe",
    phase: "build",
    readOnly: false,
    model: "mock-model",
    provider: "mock",
    thinking: "off",
    isolation: "shared",
    requestedIsolation: "shared",
    tools: ["read", "bash", "edit"],
    cwd: workspace,
    effectiveCwd: workspace,
    dependsOn: [],
    status: "running",
    depth: 1,
    createdAt: Date.now(),
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    turns: 0,
    toolCalls: 0,
    lastText: "",
    output: "",
    changedFiles: [],
  };
  const probeRuntime = {
    baseArgs: ["pi-entry.js", "--mode", "rpc"],
    env: { PI_NOOK_PROFILE_ID: "stale-active", PI_CODING_AGENT_DIR: "/stale/agent", PATH: "/usr/bin" },
    executable: "/usr/bin/node",
  };
  const profileProbe = runtime.buildHandleSpawn({
    agent: { ...probeAgentBase, profileId: "other", profileName: "Other Profile", agentDir: profileDir },
    group: { id: "probe-group", phase: "build", profileId: "default", agentDir },
    runtime: probeRuntime,
    effectiveCwd: workspace,
    promptDir: probePromptDir,
  });
  const defaultProbe = runtime.buildHandleSpawn({
    agent: { ...probeAgentBase, profileId: "default", profileName: undefined, agentDir },
    group: { id: "probe-group", phase: "build", profileId: "default", agentDir },
    runtime: probeRuntime,
    effectiveCwd: workspace,
    promptDir: probePromptDir,
  });
  results.profileSpawnEnv = {
    profileId: profileProbe.env.PI_NOOK_PROFILE_ID,
    profileDir: profileProbe.env.PI_CODING_AGENT_DIR,
    defaultProfileId: defaultProbe.env.PI_NOOK_PROFILE_ID,
    defaultDir: defaultProbe.env.PI_CODING_AGENT_DIR,
    agentProfileId: profileAgent.profileId,
    defaultAgentProfileId: defaultAfterProfile.agents[0].profileId,
  };

  // 8) display names persist in history; legacy records get a deterministic fallback
  const dagNames = dag.agents.map((a) => a.displayName);
  const legacyId = "swarm-legacy-1";
  await runtime.stop();
  const historyFile = path.join(agentDir, "swarm-history.json");
  const historyData = JSON.parse(readFileSync(historyFile, "utf8"));
  const profileHistoryFile = path.join(profileDir, "swarm-history.json");
  results.profileHistory = {
    initialProfileHistoryExists: existsSync(profileHistoryFile),
    baseHasProfileTaskGroup: historyData.groups.some((g) => g.id === profileGroup.id),
  };
  const persistedDagEvents = Array.isArray(historyData.groups.find((g) => g.id === dag.id)?.events)
    ? historyData.groups.find((g) => g.id === dag.id).events.length
    : 0;
  historyData.groups.push({
    id: legacyId,
    title: "legacy",
    cwd: workspace,
    createdAt: Date.now() - 1000,
    updatedAt: Date.now() - 1000,
    status: "completed",
    concurrency: 1,
    maxDepth: 2,
    depth: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    agents: [{ id: "t1", role: "researcher", task: "legacy task", status: "completed", tools: [], dependsOn: [], changedFiles: [], tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, turns: 0, toolCalls: 0, lastText: "", output: "legacy", depth: 1, createdAt: Date.now() - 1000, endedAt: Date.now() - 900, durationMs: 100, isolation: "readonly", cwd: workspace }],
  });
  writeFileSync(historyFile, JSON.stringify(historyData, null, 2));
  let runtime2ActiveDir = agentDir;
  let runtime2ProfileId = "default";
  runtime2 = new SwarmRuntime({
    getAgentDir: () => runtime2ActiveDir,
    getProfileId: () => runtime2ProfileId,
    resolveProfile: resolveProfileRef,
    resolveRuntime: (cwd, dir) => resolvePiRuntime({ projectRoot: root, packaged: false, resourcesPath: "", prefs: {}, agentDir: dir, cwd }),
    checkpoints: new CheckpointService({ checkpointsDir: path.join(tmp, "checkpoints") }),
    log: () => {},
  });
  await runtime2.start();
  const restoredDag = runtime2.getGroup(dag.id);
  const restoredLegacy = runtime2.getGroup(legacyId);
  const legacyNameFirst = restoredLegacy?.agents?.[0]?.displayName;
  const legacyNameSecond = runtime2.getGroup(legacyId)?.agents?.[0]?.displayName;
  const restoredEvents = runtime2.getGroupEvents(dag.id);
  // P1-2: persisted history contains a finished t1; groupId must be authoritative
  // so cancelling the new running t1 does not stop at the stale historical match.
  const historyCancelPromise = runtime2.run({
    ...base,
    title: "history-cancel",
    tasks: [{ id: "t1", task: "CANCEL HISTORY", role: "researcher", timeoutMs: 10000 }],
  });
  let historyCancelGroup = null;
  for (let i = 0; i < 200; i++) {
    historyCancelGroup = runtime2.listGroups().find((g) => g.title === "history-cancel" && g.agents[0]?.status === "running") || null;
    if (historyCancelGroup) break;
    await sleep(25);
  }
  let historyCancelJson = { ok: false, cancelled: false };
  if (historyCancelGroup) {
    const res = await fetch(`${runtime2.bridgeUrl}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${runtime2.bridgeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ groupId: historyCancelGroup.id, agentId: "t1" }),
    });
    historyCancelJson = await res.json();
  }
  const historyCancelFinal = await historyCancelPromise;
  results.historyCancel = {
    groupId: historyCancelGroup?.id || null,
    cancelled: Boolean(historyCancelJson.cancelled),
    status: historyCancelFinal.status,
    agentStatus: historyCancelFinal.agents[0]?.status,
    error: historyCancelFinal.error,
    legacyStatus: runtime2.getGroup(legacyId)?.agents?.[0]?.status,
  };
  // Live switch active profile to the other profile: list/state show only that profile's groups.
  runtime2ActiveDir = profileDir;
  runtime2ProfileId = "other";
  const otherActiveListInitially = runtime2.listGroups();
  // Start a group owned by the other profile, then switch back to default while it runs.
  const slowPromise = runtime2.run({ ...base, title: "other-running", tasks: [{ id: "run", task: "SLOW 1", role: "researcher" }] });
  await sleep(60);
  const otherRunningVisibleToOther = runtime2.listGroups().some((g) => g.title === "other-running");
  runtime2ActiveDir = agentDir;
  runtime2ProfileId = "default";
  const hiddenWhileOtherRunning =
    !runtime2.listGroups().some((g) => g.title === "other-running") &&
    !runtime2.listGroupsPreview().some((g) => g.title === "other-running");
  const slowGroup = await slowPromise;
  const otherGroupFoundFromDefault = Boolean(runtime2.getGroup(slowGroup.id));
  const defaultGroupFoundAfterRun = Boolean(runtime2.getGroup(dag.id));
  await runtime2.stop();
  const profileHistoryAfterRun = existsSync(profileHistoryFile) ? JSON.parse(readFileSync(profileHistoryFile, "utf8")) : { groups: [] };
  const baseHistoryAfterRun = JSON.parse(readFileSync(historyFile, "utf8"));
  // Fresh runtime on default profile lazily discovers the finished other-profile group by id.
  let runtime3ActiveDir = agentDir;
  let runtime3ProfileId = "default";
  const runtime3 = new SwarmRuntime({
    getAgentDir: () => runtime3ActiveDir,
    getProfileId: () => runtime3ProfileId,
    resolveProfile: resolveProfileRef,
    resolveRuntime: (cwd, dir) => resolvePiRuntime({ projectRoot: root, packaged: false, resourcesPath: "", prefs: {}, agentDir: dir, cwd }),
    checkpoints: new CheckpointService({ checkpointsDir: path.join(tmp, "checkpoints") }),
    log: () => {},
  });
  await runtime3.start();
  const lazyProfileGroup = runtime3.getGroup(slowGroup.id);
  const lazyProfileEvents = runtime3.getGroupEvents(slowGroup.id);
  const lazyProfileTranscript = runtime3.getAgentTranscript(slowGroup.id, "run");
  const defaultListExcludesOtherProfileGroup = !runtime3.listGroups().some((g) => g.id === slowGroup.id);
  runtime3ActiveDir = profileDir;
  runtime3ProfileId = "other";
  const activeOtherListIds = runtime3.listGroups().map((g) => g.id);
  const activeOtherOnlyOwnDir = runtime3.listGroups().length > 0 && runtime3.listGroups().every((g) => path.resolve(g.agentDir || "") === path.resolve(profileDir));
  const activeOtherPreviewOnlyOwnDir = runtime3.listGroupsPreview().length > 0 && runtime3.listGroupsPreview().every((g) => path.resolve(g.agentDir || "") === path.resolve(profileDir));
  const baseGroupFoundWhenOtherActive = Boolean(runtime3.getGroup(dag.id));
  await runtime3.stop();
  const profileHistoryFinal = existsSync(profileHistoryFile) ? JSON.parse(readFileSync(profileHistoryFile, "utf8")) : { groups: [] };
  const baseHistoryFinal = JSON.parse(readFileSync(historyFile, "utf8"));
  results.profileIsolation = {
    otherActiveListInitiallyEmpty: otherActiveListInitially.length === 0,
    otherRunningVisibleToOther,
    hiddenWhileOtherRunning,
    slowGroupStatus: slowGroup.status,
    slowGroupOwnedByProfile: path.resolve(slowGroup.agentDir || "") === path.resolve(profileDir),
    slowGroupAgentDir: slowGroup.agents[0].agentDir,
    slowGroupSessionInProfile: Boolean(slowGroup.agents[0].sessionPath && path.resolve(slowGroup.agents[0].sessionPath).startsWith(path.join(profileDir, "sessions", "swarm") + path.sep)),
    otherGroupFoundFromDefault,
    defaultGroupFoundAfterRun,
    crossProfileGroupFound: Boolean(lazyProfileGroup),
    crossProfileAgentProfileId: lazyProfileGroup?.agents?.[0]?.profileId || null,
    crossProfileAgentDir: lazyProfileGroup?.agents?.[0]?.agentDir || null,
    crossProfileEvents: lazyProfileEvents.length,
    crossProfileTranscriptEvents: lazyProfileTranscript.events.length,
    crossProfileTranscriptError: lazyProfileTranscript.error || null,
    defaultListExcludesOtherProfileGroup,
    activeOtherListIds,
    activeOtherOnlyOwnDir,
    activeOtherPreviewOnlyOwnDir,
    baseGroupFoundWhenOtherActive,
    profileHistoryAfterHasProfileGroup: profileHistoryAfterRun.groups.some((g) => g.id === slowGroup.id),
    profileHistoryAfterHasDefaultGroup: profileHistoryAfterRun.groups.some((g) => g.id === dag.id || g.id === profileGroup.id),
    profileHistoryAfterOnlyOwnDir: profileHistoryAfterRun.groups.length > 0 && profileHistoryAfterRun.groups.every((g) => path.resolve(g.agentDir || "") === path.resolve(profileDir)),
    baseHistoryAfterHasProfileGroup: baseHistoryAfterRun.groups.some((g) => g.id === slowGroup.id),
    baseHistoryAfterHasDefaultGroup: baseHistoryAfterRun.groups.some((g) => g.id === dag.id),
    baseHistoryAfterHasProfileTaskOwnedByDefault: baseHistoryAfterRun.groups.some((g) => g.id === profileGroup.id),
    finalProfileHistoryHasProfileGroup: profileHistoryFinal.groups.some((g) => g.id === slowGroup.id),
    finalProfileHistoryHasDefaultGroup: profileHistoryFinal.groups.some((g) => g.id === dag.id),
    finalBaseHistoryHasProfileGroup: baseHistoryFinal.groups.some((g) => g.id === slowGroup.id),
    finalBaseHistoryHasDefaultGroup: baseHistoryFinal.groups.some((g) => g.id === dag.id),
  };
  results.history = {
    dagNamesPreserved: restoredDag?.agents.map((a) => a.displayName),
    legacyName: legacyNameFirst,
    legacyStable: legacyNameFirst === legacyNameSecond,
    persistedEvents: persistedDagEvents,
    restoredEvents: restoredEvents.length,
    restoredSeqOk: restoredEvents.every((e, idx) => (idx === 0 ? e.seq >= 1 : e.seq > restoredEvents[idx - 1].seq)),
  };
  await runtime2.stop();

  // -------------------------------------------------------------------------
  // Ask/Plan read-only Swarm contract: server-side validation + child allowlist
  // -------------------------------------------------------------------------
  const assertReadOnly = (cond, message) => { if (!cond) throw new Error("ASSERT: " + message); };
  runtime4 = new SwarmRuntime({
    getAgentDir: () => agentDir,
    getProfileId: () => "default",
    resolveProfile: resolveProfileRef,
    resolveRuntime: (cwd, dir) => resolvePiRuntime({ projectRoot: root, packaged: false, resourcesPath: "", prefs: {}, agentDir: dir, cwd }),
    checkpoints: new CheckpointService({ checkpointsDir: path.join(tmp, "checkpoints") }),
    log: () => {},
  });
  await runtime4.start();
  const listWorktrees = () => {
    const dir = path.join(agentDir, "swarm", "worktrees");
    return existsSync(dir) ? readdirSync(dir).sort().join(",") : "";
  };
  const validateReject = async (label, request, code) => {
    const beforeGroups = runtime4.listGroups().length;
    const beforeWorktrees = listWorktrees();
    let error = null;
    try {
      await runtime4.run({ ...base, ...request });
    } catch (caught) {
      error = caught;
    }
    assertReadOnly(Boolean(error), `server rejects ${label}`);
    assertReadOnly(error.code === code && error.status === 400, `server ${label} code/status expected ${code} (got ${error.code}/${error.status}: ${error.message})`);
    assertReadOnly(runtime4.listGroups().length === beforeGroups, `server ${label} creates no group`);
    assertReadOnly(listWorktrees() === beforeWorktrees, `server ${label} creates no worktree`);
  };
  const readOnlyTask = { id: "r", task: "ASK_READONLY_CHILD research", role: "researcher" };
  await validateReject("ask without delegation", { phase: "ask", tasks: [readOnlyTask] }, "SWARM_READONLY_DELEGATION_REQUIRED");
  await validateReject("plan with sole delegation", { phase: "plan", delegation: "sole", tasks: [readOnlyTask] }, "SWARM_DELEGATION_DISABLED");
  await validateReject("invalid phase", { phase: "turbo", delegation: "swarm", tasks: [readOnlyTask] }, "SWARM_INVALID_PHASE");
  await validateReject("nested depth", { phase: "ask", delegation: "swarm", depth: 1, tasks: [readOnlyTask] }, "SWARM_READONLY_NESTED_REJECTED");
  await validateReject("missing role", { phase: "ask", delegation: "swarm", tasks: [{ id: "x", task: "x" }] }, "SWARM_READONLY_ROLE_REJECTED");
  await validateReject("string shorthand task", { phase: "ask", delegation: "swarm", tasks: ["string shorthand"] }, "SWARM_READONLY_TASK_SHAPE_REJECTED");
  await validateReject("empty task text", { phase: "plan", delegation: "swarm", tasks: [{ id: "x", task: "", role: "researcher" }] }, "SWARM_READONLY_TASK_SHAPE_REJECTED");
  await validateReject("coder role", { phase: "ask", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "coder" }] }, "SWARM_READONLY_ROLE_REJECTED");
  await validateReject("tester role", { phase: "plan", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "tester" }] }, "SWARM_READONLY_ROLE_REJECTED");
  await validateReject("role alias", { phase: "ask", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "explore" }] }, "SWARM_READONLY_ROLE_REJECTED");
  await validateReject("shared isolation", { phase: "ask", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "researcher", isolation: "shared" }] }, "SWARM_READONLY_ISOLATION_REJECTED");
  await validateReject("worktree isolation", { phase: "plan", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "reviewer", isolation: "worktree" }] }, "SWARM_READONLY_ISOLATION_REJECTED");
  await validateReject("mutating tool edit", { phase: "ask", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "researcher", tools: ["read", "edit"] }] }, "SWARM_READONLY_TOOL_REJECTED");
  await validateReject("mutating tool bash", { phase: "plan", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "reviewer", tools: ["bash"] }] }, "SWARM_READONLY_TOOL_REJECTED");
  await validateReject("empty tools", { phase: "ask", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "researcher", tools: [] }] }, "SWARM_READONLY_TOOL_REJECTED");
  await validateReject("non-array tools", { phase: "ask", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "researcher", tools: "read" }] }, "SWARM_READONLY_TOOL_REJECTED");
  await validateReject("unknown tool", { phase: "ask", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "researcher", tools: ["mystery"] }] }, "SWARM_READONLY_TOOL_REJECTED");
  await validateReject("build researcher shared isolation", { phase: "build", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "researcher", isolation: "shared" }] }, "SWARM_READONLY_ISOLATION_REJECTED");
  await validateReject("build reviewer worktree isolation", { phase: "build", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "reviewer", isolation: "worktree" }] }, "SWARM_READONLY_ISOLATION_REJECTED");
  await validateReject("build researcher bash tool", { phase: "build", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "researcher", tools: ["read", "bash"] }] }, "SWARM_READONLY_TOOL_REJECTED");
  await validateReject("build reviewer memory tool", { phase: "build", delegation: "swarm", tasks: [{ id: "x", task: "x", role: "reviewer", tools: ["memory"] }] }, "SWARM_READONLY_TOOL_REJECTED");

  // HTTP /spawn surfaces structured 400 JSON with code before creating a group.
  const httpBefore = runtime4.listGroups().length;
  const httpRejectRes = await fetch(`${runtime4.bridgeUrl}/spawn`, {
    method: "POST",
    headers: { Authorization: `Bearer ${runtime4.bridgeToken}`, "content-type": "application/json" },
    body: JSON.stringify({ ...base, phase: "plan", delegation: "swarm", tasks: [{ id: "x", task: "HTTP_REJECT", role: "coder", isolation: "worktree" }] }),
  });
  const httpRejectJson = await httpRejectRes.json();
  assertReadOnly(httpRejectRes.status === 400 && httpRejectJson.ok === false && httpRejectJson.code === "SWARM_READONLY_ROLE_REJECTED", "HTTP /spawn rejects coder with 400 + code: " + JSON.stringify(httpRejectJson));
  assertReadOnly(runtime4.listGroups().length === httpBefore, "HTTP rejection creates no group");

  const askOnlyGroup = await runtime4.run({
    ...base,
    title: "Ask read-only",
    phase: "ask",
    delegation: "swarm",
    tasks: [{ id: "a", task: "ASK_READONLY_CHILD research README", role: "Researcher", isolation: "readonly" }],
  });
  const askAgent = askOnlyGroup.agents[0];
  const allowlist = ["read", "grep", "find", "ls", "web_search", "web_fetch", "fetch_content", "source_check", "get_search_content", "ollama_web_search", "ollama_web_fetch"];
  const forbiddenChildTools = ["edit", "write", "bash", "powershell", "multi_edit", "apply_patch", "notebook_edit", "background_process", "todo", "memory", "plan", "swarm", "subagent", "swarm_control", "nook_config", "browser", "browser_open", "browser_click", "theme", "plugins", "routines", "propose_edit"];
  assertReadOnly(askOnlyGroup.status === "completed" && askOnlyGroup.phase === "ask" && askOnlyGroup.readOnly === true, "Ask group preserves phase/readOnly metadata");
  assertReadOnly(askAgent.status === "completed" && askAgent.role === "researcher" && askAgent.isolation === "readonly" && askAgent.requestedIsolation === "readonly", "Ask researcher forced readonly isolation");
  assertReadOnly(!askAgent.worktreePath && !askAgent.worktreeAvailable, "Ask researcher creates no worktree");
  assertReadOnly(allowlist.every((tool) => askAgent.tools.includes(tool)) && askAgent.tools.every((tool) => allowlist.includes(tool)), "Ask agent tools are exactly the read-only allowlist: " + JSON.stringify(askAgent.tools));
  const askChildReq = [...requests].reverse().find((r) => r.text.includes("ASK_READONLY_CHILD"));
  assertReadOnly(Boolean(askChildReq), "Ask child made a real provider request");
  assertReadOnly(["read", "grep", "find", "ls"].every((tool) => askChildReq.tools.includes(tool)), "Ask child declares read-only inspection tools: " + JSON.stringify(askChildReq.tools));
  assertReadOnly(askChildReq.tools.every((tool) => allowlist.includes(tool)) && !forbiddenChildTools.some((tool) => askChildReq.tools.includes(tool)), "Ask child tools are restricted to read-only allowlist: " + JSON.stringify(askChildReq.tools));
  assertReadOnly(askChildReq.systemText.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="unavailable"/>') && askChildReq.systemText.includes("CURRENT MODE: ASK MODE"), "Ask child forced into read-only Ask mode (no Build escape): " + askChildReq.systemText.slice(0, 300));
  assertReadOnly(askChildReq.systemText.includes("Ask/Plan read-only research mode"), "Ask child prompt names Ask/Plan read-only research mode");

  const planOnlyGroup = await runtime4.run({
    ...base,
    title: "Plan read-only",
    phase: "plan",
    delegation: "swarm",
    tasks: [{ id: "p", task: "PLAN_READONLY_CHILD review README", role: "REVIEWER" }],
  });
  const planAgent = planOnlyGroup.agents[0];
  assertReadOnly(planOnlyGroup.status === "completed" && planOnlyGroup.phase === "plan" && planOnlyGroup.readOnly === true, "Plan group preserves phase/readOnly metadata");
  assertReadOnly(planAgent.role === "reviewer" && planAgent.isolation === "readonly" && planAgent.requestedIsolation === "readonly" && !planAgent.worktreePath, "Plan reviewer forced readonly isolation with no worktree");
  assertReadOnly(allowlist.every((tool) => planAgent.tools.includes(tool)) && planAgent.tools.every((tool) => allowlist.includes(tool)), "Plan agent tools are exactly the read-only allowlist");
  const planChildReq = [...requests].reverse().find((r) => r.text.includes("PLAN_READONLY_CHILD"));
  assertReadOnly(Boolean(planChildReq), "Plan child made a real provider request");
  assertReadOnly(planChildReq.tools.every((tool) => allowlist.includes(tool)) && !forbiddenChildTools.some((tool) => planChildReq.tools.includes(tool)), "Plan child tools exclude edit/write/bash/plan/nook_config/browser: " + JSON.stringify(planChildReq.tools));
  assertReadOnly(planChildReq.systemText.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="unavailable"/>'), "Plan child forced read-only Ask mode");

  // Build-mode readonly roles: shared/write tools rejected, and the accepted
  // researcher child is still forced into read-only Ask runtime state/toolset.
  const buildReadonlyGroup = await runtime4.run({
    ...base,
    title: "Build read-only role",
    phase: "build",
    delegation: "swarm",
    tasks: [{ id: "br", task: "BUILD_READONLY_CHILD research README", role: "researcher" }],
  });
  const buildReadonlyAgent = buildReadonlyGroup.agents[0];
  const buildReadonlyReq = [...requests].reverse().find((r) => r.text.includes("BUILD_READONLY_CHILD"));
  const buildReadonlyExplicit = await runtime4.run({
    ...base,
    title: "Build read-only explicit tools",
    phase: "build",
    delegation: "swarm",
    tasks: [{ id: "br2", task: "BUILD_READONLY_EXPLICIT research README", role: "reviewer", tools: ["read", "grep"] }],
  });
  const buildReadonlyExplicitAgent = buildReadonlyExplicit.agents[0];
  assertReadOnly(buildReadonlyGroup.status === "completed" && buildReadonlyGroup.phase === "build" && buildReadonlyAgent.isolation === "readonly" && !buildReadonlyAgent.worktreePath, "Build researcher forced readonly isolation with no worktree");
  assertReadOnly(allowlist.every((tool) => buildReadonlyAgent.tools.includes(tool)) && buildReadonlyAgent.tools.every((tool) => allowlist.includes(tool)), "Build researcher tools are exactly read-only allowlist: " + JSON.stringify(buildReadonlyAgent.tools));
  assertReadOnly(Boolean(buildReadonlyReq) && buildReadonlyReq.tools.every((tool) => allowlist.includes(tool)) && !forbiddenChildTools.some((tool) => buildReadonlyReq.tools.includes(tool)), "Build researcher child tools exclude edit/write/bash/memory/todo/plan");
  assertReadOnly(buildReadonlyReq.systemText.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="unavailable"/>') && buildReadonlyReq.systemText.includes("CURRENT MODE: ASK MODE"), "Build researcher child forced into read-only Ask runtime state");
  assertReadOnly(buildReadonlyExplicit.status === "completed" && JSON.stringify([...buildReadonlyExplicitAgent.tools].sort()) === JSON.stringify(["grep", "read"]), "Build readonly explicit read/grep tools accepted exactly: " + JSON.stringify(buildReadonlyExplicitAgent.tools));

  // Worktree creation failure fails closed when shared isolation was not explicit.
  const nonGitDir = path.join(tmp, "not-a-git-repo");
  mkdirSync(nonGitDir, { recursive: true });
  requests.length = 0;
  const nonGitGroup = await runtime4.run({
    ...base,
    title: "worktree fail closed",
    tasks: [{ id: "ng", task: "NONGIT_MARKER", role: "coder", cwd: nonGitDir }],
  });
  assertReadOnly(nonGitGroup.status === "failed" && nonGitGroup.agents[0]?.status === "failed" && /Worktree isolation failed/.test(nonGitGroup.agents[0]?.error || ""), "worktree failure without explicit shared fails closed: " + JSON.stringify({ status: nonGitGroup.status, agent: nonGitGroup.agents[0]?.status, error: nonGitGroup.agents[0]?.error }));
  assertReadOnly(!requests.some((r) => r.text.includes("NONGIT_MARKER")), "failed worktree agent never spawns provider child");

  // Bare `Scope` heading in a brief must not suppress the missing-constraints warning.
  const scopeBrief = [
    "Goal: verify brief validation treats a bare scope heading correctly.",
    "Why / Context: scope heading alone must not look like a constraints section.",
    "Scope: electron/swarm.ts brief validation paths.",
    "Deliverable & output format: concise structured report with headings.",
    "Verification: run `npm run eval:unit` and report pass/fail results.",
    "Evidence required: file:line anchors for each finding.",
  ].join("\n");
  const scopeBriefGroup = await runtime4.run({ ...base, title: "brief scope", tasks: [{ id: "sb", task: "BRIEF_SCOPE_MARKER research", role: "researcher", brief: scopeBrief }] });
  const scopeBriefAgent = scopeBriefGroup.agents[0];
  assertReadOnly(Array.isArray(scopeBriefAgent?.briefWarnings) && scopeBriefAgent.briefWarnings.some((w) => /no constraints or non-goals specified/i.test(w)), "bare Scope heading still warns missing constraints: " + JSON.stringify(scopeBriefAgent?.briefWarnings));

  // Spawn args: one comma-separated --exclude-tools argument for coder, explicit
  // --tools allowlist + exclusions for readonly child; parse with Pi cli parser.
  const coderSpawnArgs = buildSubagentToolArgs(["read", "bash", "edit", "write", "grep", "find", "ls", "nook_config", "plugins", "routines", "propose_edit", "ide"], false);
  const coderParsed = parsePiArgs(coderSpawnArgs);
  const readonlySpawnArgs = buildSubagentToolArgs(allowlist, true);
  const readonlyParsed = parsePiArgs(readonlySpawnArgs);
  const spawnArgsSummary = {
    coderExcludeArgCount: coderSpawnArgs.filter((a) => a === "--exclude-tools").length,
    coderTools: coderParsed.tools,
    coderExclude: coderParsed.excludeTools,
    coderHasAllExclusions: ["plugins", "routines", "propose_edit", "ide", "nook_config"].every((t) => coderParsed.excludeTools?.includes(t)),
    readonlyExcludeArgCount: readonlySpawnArgs.filter((a) => a === "--exclude-tools").length,
    readonlyTools: readonlyParsed.tools,
    readonlyExclude: readonlyParsed.excludeTools,
    readonlyToolsExact: JSON.stringify(readonlyParsed.tools) === JSON.stringify(allowlist),
    readonlyExcludeHasWritable: ["edit", "write", "bash", "memory", "todo", "plan", "nook_config", "plugins", "routines", "propose_edit"].every((t) => readonlyParsed.excludeTools?.includes(t)),
  };
  assertReadOnly(spawnArgsSummary.coderExcludeArgCount === 1 && spawnArgsSummary.coderHasAllExclusions && coderParsed.tools?.includes("bash") && coderParsed.tools?.includes("edit"), "coder spawn uses single comma-separated --exclude-tools: " + JSON.stringify(spawnArgsSummary));
  assertReadOnly(spawnArgsSummary.readonlyExcludeArgCount === 1 && spawnArgsSummary.readonlyToolsExact && spawnArgsSummary.readonlyExcludeHasWritable, "readonly spawn uses explicit --tools allowlist and all exclusions: " + JSON.stringify(spawnArgsSummary));

  // Oversized request body must be drained and answered with structured 400 JSON.
  const bigBodyBase = { ...base, phase: "turbo", delegation: "swarm", tasks: [readOnlyTask] };
  const bigRes = await fetch(`${runtime4.bridgeUrl}/spawn`, {
    method: "POST",
    headers: { Authorization: `Bearer ${runtime4.bridgeToken}`, "content-type": "application/json" },
    body: JSON.stringify({ ...bigBodyBase, padding: "x".repeat(4 * 1024 * 1024) }),
  });
  const bigJson = await bigRes.json();
  assertReadOnly(bigRes.status === 400 && bigJson.code === "SWARM_INVALID_PHASE", "bridge accepts valid 4MB request body and returns validation 400: " + JSON.stringify({ status: bigRes.status, code: bigJson.code, error: bigJson.error }));
  const hugeRes = await fetch(`${runtime4.bridgeUrl}/spawn`, {
    method: "POST",
    headers: { Authorization: `Bearer ${runtime4.bridgeToken}`, "content-type": "application/json" },
    body: JSON.stringify({ ...bigBodyBase, padding: "x".repeat(8 * 1024 * 1024 + 1024) }),
  });
  let hugeJson = null;
  try { hugeJson = await hugeRes.json(); } catch {}
  assertReadOnly(hugeRes.status === 400 && hugeJson?.ok === false && /too large/i.test(hugeJson?.error || ""), "oversized body delivers 400 JSON: " + JSON.stringify({ status: hugeRes.status, body: hugeJson }));

  results.readOnly = {
    askGroupStatus: askOnlyGroup.status,
    askPhase: askOnlyGroup.phase,
    askAgentTools: askAgent.tools,
    askChildTools: askChildReq.tools,
    askChildSystemModeAsk: askChildReq.systemText.includes("CURRENT MODE: ASK MODE"),
    planGroupStatus: planOnlyGroup.status,
    planPhase: planOnlyGroup.phase,
    planAgentTools: planAgent.tools,
    planChildTools: planChildReq.tools,
    httpRejectStatus: httpRejectRes.status,
    httpRejectCode: httpRejectJson.code,
    buildReadonlyTools: buildReadonlyAgent.tools,
    buildReadonlyChildTools: buildReadonlyReq?.tools,
    buildReadonlyChildModeAsk: Boolean(buildReadonlyReq?.systemText?.includes("CURRENT MODE: ASK MODE")),
    buildReadonlyExplicitTools: buildReadonlyExplicitAgent.tools,
    nonGitStatus: nonGitGroup.status,
    nonGitAgentStatus: nonGitGroup.agents[0]?.status,
    nonGitError: nonGitGroup.agents[0]?.error,
    scopeBriefWarnings: scopeBriefAgent?.briefWarnings,
    spawnArgs: spawnArgsSummary,
    bigBodyStatus: bigRes.status,
    bigBodyCode: bigJson.code,
    hugeBodyStatus: hugeRes.status,
    hugeBodyError: hugeJson?.error,
  };

  await runtime4.stop();

  console.log("HEALTH:", JSON.stringify(results.health));
  console.log("BRIDGE:", JSON.stringify(results.bridge));
  console.log("LIVE_STREAM:", JSON.stringify(results.liveStream));
  console.log("DAG_LINE:", JSON.stringify({ status: results.dag.status, maxActive: results.dag.maxActive, bSawA: results.dag.bSawA, reqA: results.dag.reqA, reqB: results.dag.reqB, reqS: results.dag.reqS, agents: results.dag.agents.map((a) => ({ id: a.id, role: a.role, iso: a.isolation, st: a.status, out: (a.output || "").slice(0, 30), tools: a.tools })), worktrees: results.dag.worktrees.map((w) => ({ id: w.id, changed: w.changed, gone: w.gone })) }));
  console.log("WORKTREE:", JSON.stringify(results.worktree));
  console.log("CONTRACT:", JSON.stringify(results.contract));
  console.log("HISTORY:", JSON.stringify(results.history));
  console.log("BUDGET:", JSON.stringify(results.budget));

  console.log("CANCEL:", JSON.stringify(results.cancel));
  console.log("SOFT_TIMEOUT:", JSON.stringify(results.softTimeout));
  console.log("EVENTS_GROUPS:", JSON.stringify({ events: results.events, groups: results.groups }));
  console.log("PAYLOAD:", JSON.stringify(results.payload));
  console.log("EVENTS_EXT:", JSON.stringify(results.eventsExt));
  console.log("HISTORY_EVENTS:", JSON.stringify(results.history));
  console.log("PROFILE:", JSON.stringify(results.profile));
  console.log("PROFILE_HISTORY:", JSON.stringify(results.profileHistory));
  console.log("PROFILE_ISOLATION:", JSON.stringify(results.profileIsolation));
  console.log("PROFILE_SPAWN_ENV:", JSON.stringify(results.profileSpawnEnv));
  console.log("READONLY:", JSON.stringify(results.readOnly));

  const assert = (cond, message) => { if (!cond) throw new Error("ASSERT: " + message); };
  assert(results.profileSpawnEnv.profileId === "other" && path.resolve(results.profileSpawnEnv.profileDir) === path.resolve(profileDir), "spawn env pins target profile id and agentDir for profile subagent: " + JSON.stringify(results.profileSpawnEnv));
  assert(results.profileSpawnEnv.defaultProfileId === "default" && path.resolve(results.profileSpawnEnv.defaultDir) === path.resolve(agentDir), "spawn env pins default profile id for default subagent: " + JSON.stringify(results.profileSpawnEnv));
  assert(results.profileSpawnEnv.profileId !== "stale-active", "stale inherited PI_NOOK_PROFILE_ID cannot override target profile");
  assert(results.health.noAuth === 401 && results.health.auth === 200, "bridge auth health");
  assert(results.bridge.status === 200 && results.bridge.resultStatus === "completed" && results.bridge.resultOut === "A_OUTPUT", "bridge single subagent");
  assert(results.liveStream.heartbeats >= 1, "spawn stream emits heartbeat keepalives during quiet runs: " + JSON.stringify(results.liveStream));
  assert(results.liveStream.runningStates >= 2, "scheduled progress states reach the client while an agent is running: " + JSON.stringify(results.liveStream));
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
  const contract = results.contract;
  const nameRe = /^[A-Z][a-z]+ [A-Z][a-z]+$/;
  assert(nameRe.test(contract.names.single), "single agent gets fun display name: " + contract.names.single);
  assert(contract.names.dag.every((n) => nameRe.test(n)), "every dag agent gets a display name: " + JSON.stringify(contract.names.dag));
  assert(new Set(contract.names.dag).size === contract.names.dag.length, "dag display names unique within group");
  assert(!contract.names.dag.includes(contract.names.single), "new group avoids active/recent display names");
  assert(contract.brief.detailed === null || contract.brief.detailed.length === 0, "detailed brief has no briefWarnings: " + JSON.stringify(contract.brief.detailed));
  assert(Array.isArray(contract.brief.short) && contract.brief.short.length >= 3, "short vague brief gets non-blocking briefWarnings: " + JSON.stringify(contract.brief.short));
  assert(contract.brief.short.some((w) => /short/i.test(w)) && contract.brief.short.some((w) => /paths/i.test(w)), "briefWarnings name missing short/path content");
  assert(contract.reportOk.structured === true, "structured report parsed");
  assert(/verified report extraction works/.test(contract.reportOk.outcome || ""), "report outcome extracted: " + contract.reportOk.outcome);
  assert(contract.reportOk.verification?.some((v) => /npm run eval:unit/.test(v)), "report verification extracted: " + JSON.stringify(contract.reportOk.verification));
  assert(contract.reportOk.evidence?.some((v) => /electron\/swarm\.ts:1/.test(v)), "report evidence extracted: " + JSON.stringify(contract.reportOk.evidence));
  assert(!contract.reportOk.warnings || contract.reportOk.warnings.length === 0, "complete structured report has no reportWarnings: " + JSON.stringify(contract.reportOk.warnings));
  assert(contract.reportOk.promptHasContract && contract.reportOk.promptHasSubagentName, "task prompt includes name and execution contract");
  assert(contract.reportOk.systemHasReportContract, "child system prompt includes report contract, preliminary result and display name");
  assert(contract.reportBad.structured === false, "unstructured output detected");
  assert(Array.isArray(contract.reportBad.warnings) && contract.reportBad.warnings.some((w) => /structured headings/i.test(w)), "missing structured report yields reportWarnings: " + JSON.stringify(contract.reportBad.warnings));
  assert(contract.reportBad.promptHasBriefWarning, "child task prompt includes non-blocking brief warnings");
  assert(contract.reportCoder.structured === true && contract.reportCoder.warnings?.some((w) => /missing Changes/i.test(w)), "coder report without Changes gets warning: " + JSON.stringify(contract.reportCoder.warnings));
  assert(JSON.stringify(results.history.dagNamesPreserved) === JSON.stringify(contract.names.dag), "display names persist in swarm-history.json");
  assert(nameRe.test(results.history.legacyName || ""), "legacy history record gets deterministic fallback displayName: " + results.history.legacyName);
  assert(results.history.legacyStable === true, "legacy fallback name is stable across reads");
  assert(results.retryInner.status === "completed" && results.retryInner.agentStatus === "completed" && results.retryInner.output === "OK_OUTPUT", "subagent survives a transient provider error via Pi auto-retry: " + JSON.stringify(results.retryInner));
  assert(results.retryInner.requests === 2 && results.retryInner.retryCount === 0 && results.retryInner.hasAutoRetry && !results.retryInner.hasAgentRetry, "Pi auto-retry handles transient errors inside the child and emits auto_retry timeline: " + JSON.stringify(results.retryInner));
  assert(results.retryOuter.status === "completed" && results.retryOuter.agentStatus === "completed" && results.retryOuter.output === "OK_OUTPUT" && results.retryOuter.finalStopReason === "stop", "swarm-level retry restarts a failed subagent and succeeds: " + JSON.stringify(results.retryOuter));
  assert(results.retryOuter.requests === 2 && results.retryOuter.retryCount === 1 && results.retryOuter.maxRetries >= 2, "swarm-level retry makes one fresh attempt for an unrecognized provider error: " + JSON.stringify(results.retryOuter));
  assert(results.retryOuter.agentRetry && results.retryOuter.agentRetry.attempt === 1 && results.retryOuter.agentRetry.errorMessage && results.retryOuter.promptHasRetryNote, "agent_retry timeline and retry note on the fresh attempt: " + JSON.stringify(results.retryOuter.agentRetry));
  assert(results.retryAuth.status === "failed" && results.retryAuth.agentStatus === "failed" && results.retryAuth.retryCount === 0 && results.retryAuth.requests === 1 && !results.retryAuth.hasAgentRetry && /Invalid API key/i.test(results.retryAuth.error || ""), "deterministic auth errors fail fast without retrying: " + JSON.stringify(results.retryAuth));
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
  assert(results.payload.previewOutLen <= 2020 && results.payload.previewFieldLen <= 2005, "slim state preview caps output at ~2KB: " + JSON.stringify(results.payload));
  assert(results.payload.fullOutLen >= 3000, "full group payload keeps full output: " + JSON.stringify(results.payload));
  assert(results.payload.previewJsonBytes < results.payload.fullJsonBytes, "slim state is smaller than full payload");
  const ext = results.eventsExt;
  for (const kind of ["group_start", "agent_start", "tool_start", "tool_end", "message_end", "agent_end", "group_end"]) {
    assert(ext.writeEventTypes.includes(kind), "timeline events include " + kind + ": " + JSON.stringify(ext.writeEventTypes));
  }
  assert(ext.writeSeqOk && ext.writeEvents >= 5, "timeline event seq is monotonically increasing");
  for (const kind of ["user", "assistant", "tool_call", "tool_result"]) {
    assert(ext.transcriptKinds.includes(kind), "transcript includes " + kind + ": " + JSON.stringify(ext.transcriptKinds));
  }
  assert(ext.transcriptHasTask && ext.transcriptHasBash && ext.transcriptHasOutput && !ext.transcriptError, "transcript exposes live chat entries: " + JSON.stringify(ext));
  assert(/not found/i.test(ext.missingError || ""), "missing agent transcript returns an error");
  assert(ext.eventsRouteOk && ext.eventsRouteCount === ext.writeEvents, "bridge /events replays group timeline");
  assert(results.history.persistedEvents > 0 && results.history.restoredEvents > 0 && results.history.restoredSeqOk, "timeline events persist and replay after restart: " + JSON.stringify(results.history));
  const profile = results.profile;
  assert(profile.groupProfileId === "default" && path.resolve(profile.groupAgentDir) === path.resolve(agentDir), "group keeps active profile ownership: " + JSON.stringify(profile));
  assert(profile.agentProfileId === "other" && profile.agentProfileName === "Other Profile" && path.resolve(profile.agentAgentDir) === path.resolve(profileDir), "profile task stores resolved profile id/name/agentDir");
  assert(profile.resolveRuntimeUsedProfileDir === true, "profile child runtime resolves with profile agentDir");
  assert(profile.sessionFileExists && profile.sessionInProfileDir, "profile child session lives under profile sessions/swarm: " + profile.sessionPath);
  assert(Boolean(profile.slowPromptGroupId) && profile.slowPromptHasProfile && profile.slowPromptDefaultDirAbsent, "profile child role prompt lives under profile dir and names the profile: " + JSON.stringify({ group: profile.slowPromptGroupId, hasProfile: profile.slowPromptHasProfile, defaultDirAbsent: profile.slowPromptDefaultDirAbsent }));
  assert(profile.childSystemHasProfile === true, "profile child system prompt includes profile name");
  assert(/Unknown profile: missing-profile/.test(profile.unknownProfileError), "unknown profile rejected with clear error: " + profile.unknownProfileError);
  assert(profile.activeGroupProfile === "default" && path.resolve(profile.activeGroupAgentDir) === path.resolve(agentDir), "default task group owns active profile");
  assert(profile.activeDefaultTask.status === "completed" && profile.activeDefaultTask.groupProfileId === "default" && profile.activeDefaultTask.agentProfileId === "default" && path.resolve(profile.activeDefaultTask.agentAgentDir) === path.resolve(agentDir) && profile.activeDefaultTask.sessionUnderDefault, "default task uses active profile agentDir: " + JSON.stringify(profile.activeDefaultTask));
  const profileHistory = results.profileHistory;
  assert(profileHistory.initialProfileHistoryExists === false && profileHistory.baseHasProfileTaskGroup === true, "group owned by active default profile persists in default history even when its task runs under another profile: " + JSON.stringify(profileHistory));
  const isolation = results.profileIsolation;
  assert(isolation.otherActiveListInitiallyEmpty && isolation.otherRunningVisibleToOther && isolation.hiddenWhileOtherRunning, "running group stays visible to its owning profile and hidden from other active profile: " + JSON.stringify(isolation));
  assert(isolation.slowGroupStatus === "completed" && isolation.slowGroupOwnedByProfile && path.resolve(isolation.slowGroupAgentDir) === path.resolve(profileDir) && isolation.slowGroupSessionInProfile, "profile-owned active run uses profile agentDir and session dir: " + JSON.stringify(isolation));
  assert(isolation.otherGroupFoundFromDefault && isolation.defaultGroupFoundAfterRun, "getGroup finds running/finished groups across profiles by id");
  assert(isolation.crossProfileGroupFound && isolation.crossProfileAgentProfileId === "other" && isolation.crossProfileAgentDir && path.resolve(isolation.crossProfileAgentDir) === path.resolve(profileDir) && isolation.crossProfileEvents > 0 && isolation.crossProfileTranscriptEvents > 0 && !isolation.crossProfileTranscriptError, "lazy cross-profile history lookup finds group/events/transcript by id: " + JSON.stringify(isolation));
  assert(isolation.defaultListExcludesOtherProfileGroup && isolation.activeOtherOnlyOwnDir && isolation.activeOtherPreviewOnlyOwnDir && isolation.activeOtherListIds.length === 1 && isolation.baseGroupFoundWhenOtherActive, "list/preview scope to active profile dir while cross-profile lookup still works: " + JSON.stringify(isolation));
  assert(isolation.profileHistoryAfterHasProfileGroup && !isolation.profileHistoryAfterHasDefaultGroup && isolation.profileHistoryAfterOnlyOwnDir && !isolation.baseHistoryAfterHasProfileGroup && isolation.baseHistoryAfterHasDefaultGroup && isolation.baseHistoryAfterHasProfileTaskOwnedByDefault, "swarm history files are partitioned by group profile dir without cross-contamination: " + JSON.stringify(isolation));
  assert(isolation.finalProfileHistoryHasProfileGroup && !isolation.finalProfileHistoryHasDefaultGroup && !isolation.finalBaseHistoryHasProfileGroup && isolation.finalBaseHistoryHasDefaultGroup, "persistHistory keeps profile files isolated after restart: " + JSON.stringify(isolation));
  const dupT1 = results.dupT1;
  assert(dupT1.extendOk && dupT1.addedMs >= 299000 && dupT1.addedMs <= 306000 && dupT1.timeoutMs > 300000 && dupT1.bDeadlineUnchanged, "extendDeadline extends target group agent additively without touching other group: " + JSON.stringify(dupT1));
  assert(dupT1.steerOk && dupT1.steerA.length === 1 && dupT1.steerA[0].groupId && dupT1.steerB === 0 && dupT1.bStillRunning, "steer with groupId affects only target group: " + JSON.stringify(dupT1));
  assert(dupT1.cancelJson.cancelled === true && dupT1.aStatus === "cancelled" && dupT1.aAgent === "cancelled" && Boolean(dupT1.aError) && dupT1.bStatus === "completed" && dupT1.bAgent === "completed" && /CANCEL_OUTPUT/.test(dupT1.bOutput || ""), "cancel with groupId cancels only target duplicate-id group: " + JSON.stringify(dupT1));
  const individualCancel = results.individualCancel;
  assert(individualCancel.single.status === "cancelled" && individualCancel.single.agent === "cancelled" && Boolean(individualCancel.single.error), "single-agent cancel group status is cancelled with error: " + JSON.stringify(individualCancel.single));
  assert(individualCancel.two.status === "cancelled" && individualCancel.two.agents.find((a) => a.id === "t1")?.status === "cancelled" && individualCancel.two.agents.find((a) => a.id === "t2")?.status === "completed" && Boolean(individualCancel.two.error) && individualCancel.two.partial, "two-agent partial cancel group status is cancelled not completed: " + JSON.stringify(individualCancel.two));
  const recallOrder = results.recallOrder;
  const expectedRecallEvents = JSON.stringify([{ agentId: "a", status: "recalled" }, { agentId: "b", status: "recalled" }]);
  assert(recallOrder.ab.ok && recallOrder.ab.recalled === 2 && recallOrder.ab.statuses.a === "recalled" && recallOrder.ab.statuses.b === "recalled" && recallOrder.ab.groupStatus === "completed" && recallOrder.ab.partial && JSON.stringify(recallOrder.ab.recallEvents) === expectedRecallEvents, "group recall [a,b] recalls every active agent once in order: " + JSON.stringify(recallOrder.ab));
  assert(recallOrder.ba.ok && recallOrder.ba.recalled === 2 && recallOrder.ba.statuses.a === "recalled" && recallOrder.ba.statuses.b === "recalled" && recallOrder.ba.groupStatus === "completed" && recallOrder.ba.partial && JSON.stringify(recallOrder.ba.recallEvents) === expectedRecallEvents, "group recall [b,a] is order-independent: " + JSON.stringify(recallOrder.ba));
  const commitWorktree = results.commitWorktree;
  assert(commitWorktree.status === "completed" && commitWorktree.agentStatus === "completed" && commitWorktree.worktreeBefore && commitWorktree.worktreeAvailable && commitWorktree.changedFiles.includes("committed.txt") && commitWorktree.headDiff, "committed worktree stays retained with base diff: " + JSON.stringify(commitWorktree));
  assert(commitWorktree.mainBefore === false && commitWorktree.applyOk && commitWorktree.mainAfter === "committed" && commitWorktree.appliedFlag === true && commitWorktree.discarded, "committed worktree applies and discards cleanly: " + JSON.stringify(commitWorktree));
  const historyCancel = results.historyCancel;
  assert(historyCancel.cancelled === true && historyCancel.status === "cancelled" && historyCancel.agentStatus === "cancelled" && /cancelled/i.test(historyCancel.error || "") && historyCancel.legacyStatus !== "running", "persisted-history cancel resolves requested group despite stale t1: " + JSON.stringify(historyCancel));
  assert(profile.profileModelIsTargetDefault === true && profile.profileOverrideStatus === "completed" && profile.profileOverrideUsesExplicitModel === true, "profile child uses target profile default model and honors explicit task override: " + JSON.stringify({ profileDefault: profile.profileModel, override: profile.profileOverrideModel, status: profile.profileOverrideStatus }));
  assertReadOnly(results.readOnly?.buildReadonlyChildModeAsk === true && Array.isArray(results.readOnly?.buildReadonlyTools) && results.readOnly.buildReadonlyTools.length === allowlist.length && results.readOnly?.nonGitStatus === "failed" && Array.isArray(results.readOnly?.scopeBriefWarnings) && results.readOnly.scopeBriefWarnings.some((w) => /no constraints/i.test(w)) && results.readOnly?.spawnArgs?.coderExcludeArgCount === 1 && results.readOnly?.spawnArgs?.readonlyToolsExact === true && results.readOnly?.bigBodyStatus === 400 && results.readOnly?.hugeBodyStatus === 400, "build readonly / fail-closed / brief / spawn args / body limit assertions");
  assertReadOnly(results.readOnly?.askPhase === "ask" && results.readOnly?.planPhase === "plan" && results.readOnly?.askChildSystemModeAsk === true, "read-only summary checks");
  console.log("NEW_FIXES:", JSON.stringify({
    dupT1: { extendOk: dupT1.extendOk, addedMs: dupT1.addedMs, bDeadlineUnchanged: dupT1.bDeadlineUnchanged, aStatus: dupT1.aStatus, bStatus: dupT1.bStatus, bOutput: dupT1.bOutput },
    individualCancel,
    recallOrder: { ab: { recalled: recallOrder.ab.recalled, statuses: recallOrder.ab.statuses, events: recallOrder.ab.recallEvents }, ba: { recalled: recallOrder.ba.recalled, statuses: recallOrder.ba.statuses, events: recallOrder.ba.recallEvents } },
    commitWorktree,
    historyCancel,
    profileModel: { targetDefault: profile.profileModel, override: profile.profileOverrideModel },
    buildReadonly: { agentTools: results.readOnly.buildReadonlyTools, childTools: results.readOnly.buildReadonlyChildTools, childModeAsk: results.readOnly.buildReadonlyChildModeAsk, explicitTools: results.readOnly.buildReadonlyExplicitTools },
    nonGit: { status: results.readOnly.nonGitStatus, agent: results.readOnly.nonGitAgentStatus, error: results.readOnly.nonGitError },
    scopeBriefWarnings: results.readOnly.scopeBriefWarnings,
    spawnArgs: results.readOnly.spawnArgs,
    bodyLimit: { big: results.readOnly.bigBodyStatus, huge: results.readOnly.hugeBodyStatus, hugeError: results.readOnly.hugeBodyError },
  }));
  console.log("RETRY:", JSON.stringify({ inner: results.retryInner, outer: results.retryOuter, auth: results.retryAuth }));
  console.log("SWARM_RUNTIME_OK");
} finally {
  try { await runtime2?.stop(); } catch {}
  try { await runtime4?.stop(); } catch {}
  await runtime.stop();
  server.close();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}
