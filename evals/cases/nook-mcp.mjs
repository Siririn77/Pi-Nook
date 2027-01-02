/**
 * nook-mcp — optional Pi Nook MCP stdio bridge contract for v0.5.0 step 25:
 * newline-delimited JSON-RPC 2.0 over stdio, stdout protocol-only, initialize/
 * initialized/ping/tools/list/tools/call, 11 strict-schema tools (no shell/
 * exec), validation (-32602), unknown method (-32601), unknown tool isError,
 * malformed JSON (-32700), API error/unavailable isError results, graceful
 * EOF/exit, token never printed, env/config connection resolution.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
  checks += 1;
};
const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
    return out;
  }
  return value;
};
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(stable(actual));
  const b = JSON.stringify(stable(expected));
  if (a !== b) throw new Error(`ASSERT: ${msg}\n  actual:   ${a}\n  expected: ${b}`);
  checks += 1;
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MCP_BIN = path.join(ROOT, "bin", "nook-mcp.mjs");
const PKG_VERSION = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-mcp-"));
const bundleFile = path.join(tmp, "local-api.mjs");
const configRoot = path.join(tmp, "config", "pi-nook");
const emptyDir = path.join(tmp, "empty-config");
mkdirSync(emptyDir, { recursive: true });

const EXPECTED_TOOLS = [
  "nook_status",
  "nook_list_sessions",
  "nook_inbox_list",
  "nook_inbox_add",
  "nook_focus_status",
  "nook_focus_start",
  "nook_focus_stop",
  "nook_routines_list",
  "nook_routine_run",
  "nook_router_preview",
  "nook_usage_summary",
];

function makeMockServices() {
  const calls = [];
  const sampleItems = [
    {
      id: "ibx_test1",
      kind: "task",
      text: "Buy milk",
      title: "Groceries",
      source: "manual",
      tags: ["home"],
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      done: false,
      archived: false,
    },
  ];
  const counts = { total: 1, active: 1, open: 1, archived: 0, done: 0, byKind: { note: 0, task: 1, link: 0, idea: 0, snippet: 0 } };
  const focusStats = {
    now: 1_800_000_000_000,
    todaySessions: 1,
    todayMinutes: 25,
    weekSessions: 3,
    weekMinutes: 75,
    totalSessions: 3,
    totalMinutes: 75,
    streakDays: 2,
    abandoned: 0,
    abandonedToday: 0,
  };
  const active = {
    id: "foc_1",
    label: "Deep work",
    plannedMinutes: 25,
    phase: "focus",
    remainingMs: 600000,
    elapsedMs: 900000,
    totalMs: 1500000,
    paused: false,
    expired: false,
  };
  const routines = [
    {
      id: "rtn_1",
      name: "Morning prompt",
      enabled: true,
      trigger: { type: "daily", time: "09:00" },
      action: { type: "prompt_session", prompt: "SECRET ROUTINE PROMPT" },
    },
    {
      id: "rtn_2",
      name: "Inbox note",
      enabled: false,
      trigger: { type: "interval", intervalMinutes: 30 },
      action: { type: "inbox_note", kind: "task", text: "SECRET ROUTINE TEXT" },
    },
    {
      id: "rtn_3",
      name: "Notify me",
      enabled: false,
      trigger: { type: "weekly", days: ["mon"], time: "18:30" },
      action: { type: "notify", title: "SECRET TITLE", body: "SECRET BODY" },
    },
  ];
  return {
    calls,
    services: {
      inbox: {
        list(filter) {
          calls.push({ method: "inbox.list", filter });
          return { items: sampleItems.map((item) => ({ ...item })), counts };
        },
        add(input) {
          calls.push({ method: "inbox.add", input });
          if (typeof input.text === "string" && input.text.includes("sk-1234567890abcdefghijklmnop")) {
            throw Object.assign(new Error("Inbox items must not contain secrets (sk-1234567890abcdefghijklmnop)"), {
              code: "ESECRET",
            });
          }
          return {
            id: "ibx_new1",
            kind: input.kind || "note",
            text: input.text,
            ...(input.title !== undefined ? { title: input.title } : {}),
            source: input.source,
            tags: input.tags || [],
            done: false,
            archived: false,
          };
        },
        setDone(id, done) {
          calls.push({ method: "inbox.setDone", id, done });
          return { id, done };
        },
        setArchived(id, archived) {
          calls.push({ method: "inbox.setArchived", id, archived });
          return { id, archived };
        },
        remove(id) {
          calls.push({ method: "inbox.remove", id });
          return { removed: true, id };
        },
      },
      focus: {
        snapshot() {
          calls.push({ method: "focus.snapshot" });
          return { now: focusStats.now, active, history: [], stats: focusStats };
        },
        start(input) {
          calls.push({ method: "focus.start", input });
          return { now: focusStats.now, active: { ...active, id: "foc_2", plannedMinutes: input.plannedMinutes || 25, label: input.label }, history: [], stats: focusStats };
        },
        pause() {
          calls.push({ method: "focus.pause" });
          return { now: focusStats.now, active: { ...active, paused: true }, history: [], stats: focusStats };
        },
        resume() {
          calls.push({ method: "focus.resume" });
          return { now: focusStats.now, active: { ...active, paused: false }, history: [], stats: focusStats };
        },
        finish(input) {
          calls.push({ method: "focus.finish", input });
          return { now: focusStats.now, active: null, history: [], stats: focusStats, finalized: { id: "foc_2", completed: true, actualMinutes: 10 } };
        },
        stop() {
          calls.push({ method: "focus.stop" });
          return { now: focusStats.now, active: null, history: [], stats: focusStats, finalized: { id: "foc_2", completed: false, actualMinutes: 5 } };
        },
      },
      routines: {
        list() {
          calls.push({ method: "routines.list" });
          return { routines, maxRoutines: 50, schedulerRunning: true, tickIntervalMs: 30000 };
        },
        async run(id) {
          calls.push({ method: "routines.run", id });
          if (id === "missing") throw Object.assign(new Error("Routine not found"), { code: "ENOENT" });
          if (id === "rtn_slow") await new Promise((resolve) => setTimeout(resolve, 400));
          return {
            ok: true,
            routineId: id,
            routineName: "Morning prompt",
            status: "ok",
            startedAt: "2027-01-01T00:00:00.000Z",
            finishedAt: "2027-01-01T00:00:01.000Z",
            durationMs: 1000,
            entry: { id: "rhe_1", routineId: id, routineName: "Morning prompt", startedAt: "2027-01-01T00:00:00.000Z", finishedAt: "2027-01-01T00:00:01.000Z", status: "ok", meta: { actionType: "prompt_session", chars: 20 } },
            routine: routines[0],
          };
        },
      },
      router: {
        preview(input) {
          calls.push({ method: "router.preview", input });
          return {
            decision: "allow",
            target: { provider: "mock", modelId: "m1" },
            routedTarget: { provider: "mock", modelId: "m1", thinking: "high" },
            reasonCode: "rule_match",
            reason: `Matched rule for: ${input.prompt}`,
            matchedRuleId: "r1",
            task: "coding",
            fallbackUsed: false,
            candidates: [],
            guard: { status: "ok" },
            estimatedCostUsd: 0.0012,
            promptChars: input.prompt.length,
            evaluatedAt: 123,
          };
        },
        usage(input) {
          calls.push({ method: "router.usage", input });
          return {
            generatedAt: focusStats.now,
            today: { requests: 2, inputTokens: 60, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 100, costUsd: 0.5 },
            month: { requests: 10, inputTokens: 600, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1000, costUsd: 2.25 },
            session: { requests: 1, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 20, costUsd: 0.1 },
            byProvider: {},
            byModel: {},
            guard: { status: "ok" },
          };
        },
      },
      sessions: {
        list() {
          calls.push({ method: "sessions.list" });
          return [
            { id: "ses_1", title: "Fix bug", workspace: "/home/user/proj", busy: true, updatedAt: "2027-01-01T00:00:00.000Z", preview: "SECRET MESSAGE BODY", path: "/secret/ses_1.jsonl" },
            { id: "ses_2", title: "Second", workspace: "/tmp", busy: false, updatedAt: "2027-01-01T00:00:01.000Z" },
          ];
        },
      },
    },
  };
}

const mock = makeMockServices();
const baseEnv = { ...process.env };
for (const key of [
  "PI_NOOK_API_URL",
  "PI_NOOK_API_TOKEN",
  "PI_NOOK_CONFIG_DIR",
  "PI_NOOK_AGENT_DIR",
  "XDG_CONFIG_HOME",
  "ELECTRON_RUN_AS_NODE",
  "PI_NOOK_ONBOARDING",
  "PI_NOOK_WHATS_NEW",
]) {
  delete baseEnv[key];
}
baseEnv.HOME = path.join(tmp, "home");
mkdirSync(baseEnv.HOME, { recursive: true });
baseEnv.PI_NOOK_CONFIG_DIR = configRoot;

const allStdout = [];
const allStderr = [];
const spawned = [];

function spawnBridge(envOverride = {}) {
  const env = { ...baseEnv, ...envOverride };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key];
  }
  const child = spawn(process.execPath, [MCP_BIN], { cwd: ROOT, env, stdio: ["pipe", "pipe", "pipe"] });
  spawned.push(child);
  const state = { lines: [], buffer: "", stderr: "", rawStdout: "", exitCode: null, exitSignal: null };
  child.stdout.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    state.rawStdout += text;
    state.buffer += text;
    let index;
    while ((index = state.buffer.indexOf("\n")) >= 0) {
      const line = state.buffer.slice(0, index);
      state.buffer = state.buffer.slice(index + 1);
      if (!line.trim()) continue;
      let parsed = null;
      let parseError = null;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        parseError = error;
      }
      state.lines.push({ raw: line, parsed, parseError });
    }
  });
  child.stderr.on("data", (chunk) => {
    state.stderr += chunk.toString("utf8");
  });
  const closed = new Promise((resolve) => {
    child.on("close", (code, signal) => {
      state.exitCode = code;
      state.exitSignal = signal;
      allStdout.push(state.rawStdout);
      allStderr.push(state.stderr);
      resolve({ code, signal });
    });
  });
  const waitLines = (count, timeoutMs = 5000) =>
    new Promise((resolve, reject) => {
      if (state.lines.length >= count) {
        resolve();
        return;
      }
      const started = Date.now();
      const timer = setInterval(() => {
        if (state.lines.length >= count) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > timeoutMs) {
          clearInterval(timer);
          reject(new Error(`timeout waiting for ${count} bridge lines (have ${state.lines.length}; stderr: ${state.stderr})`));
        }
      }, 10);
    });
  const sendRaw = (text) => {
    child.stdin.write(text);
  };
  const rpc = async (method, params, id = state.nextId++) => {
    if (state.nextId === undefined) state.nextId = 1;
    const start = state.lines.length;
    const message = { jsonrpc: "2.0", id, method };
    if (params !== undefined) message.params = params;
    child.stdin.write(JSON.stringify(message) + "\n");
    await waitLines(start + 1);
    return state.lines[start].parsed;
  };
  const notify = (method, params) => {
    const message = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    child.stdin.write(JSON.stringify(message) + "\n");
  };
  const callTool = async (name, args, id = state.nextId++) => {
    const response = await rpc("tools/call", args === undefined ? { name } : { name, arguments: args }, id);
    if (!response || !response.result) return { response, payload: null };
    const content = response.result.content;
    let payload = null;
    try {
      payload = JSON.parse(content[0].text);
    } catch {
      payload = null;
    }
    return { response, payload };
  };
  const end = async () => {
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    return closed;
  };
  return { child, state, closed, waitLines, sendRaw, rpc, notify, callTool, end, waitExit: closed };
}

let server = null;

try {
  await build({ entryPoints: ["electron/local-api.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const { LocalApiServer } = await import(pathToFileURL(bundleFile).href);
  server = new LocalApiServer({
    services: mock.services,
    version: "0.4.0-test",
    configRoot,
    now: () => 1_800_000_000_000,
    rateLimit: { max: 1000 },
  });
  const info = await server.start();

  const bridge = spawnBridge();
  bridge.state.nextId = 1;

  // 1. initialize / notifications/initialized / ping.
  const init = await bridge.rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "nook-mcp-eval", version: "1.0.0" },
  });
  ok(init.jsonrpc === "2.0" && init.id === 1, "initialize response has jsonrpc/id");
  ok(init.result.protocolVersion === "2024-11-05", "initialize echoes supported protocolVersion");
  const initUnsupported = await bridge.rpc("initialize", { protocolVersion: "9999-01-01" }, 3);
  ok(initUnsupported.id === 3 && initUnsupported.result.protocolVersion === "2024-11-05", "initialize negotiates supported protocol version instead of echoing arbitrary client version");
  ok(init.result.capabilities && typeof init.result.capabilities.tools === "object", "initialize advertises tools capability");
  eq(init.result.serverInfo, { name: "pi-nook", version: PKG_VERSION }, "initialize returns pi-nook serverInfo/version");
  const beforeNotification = bridge.state.lines.length;
  bridge.notify("notifications/initialized");
  const ping = await bridge.rpc("ping", undefined, 2);
  ok(ping.id === 2 && eq(ping.result, {}, "ping empty result") === undefined, "ping returns empty result");
  ok(bridge.state.lines.length === beforeNotification + 1, "notifications/initialized produces no response");
  const pingNoParams = await bridge.rpc("ping", undefined, 3);
  ok(pingNoParams.id === 3 && ping.result !== undefined, "ping without params works");

  // 2. tools/list: exact tool set, strict schemas, descriptions, no shell/exec tools.
  const list = await bridge.rpc("tools/list", {}, 4);
  const tools = list.result.tools;
  ok(Array.isArray(tools) && tools.length === 11, "tools/list returns 11 tools");
  eq(tools.map((tool) => tool.name).sort(), [...EXPECTED_TOOLS].sort(), "tool names match contract");
  ok(tools.every((tool) => tool.name.startsWith("nook_")), "all tools are nook_-prefixed");
  ok(tools.every((tool) => typeof tool.description === "string" && tool.description.length > 20), "all tools have descriptions");
  ok(
    tools.every((tool) => tool.inputSchema && tool.inputSchema.type === "object" && tool.inputSchema.additionalProperties === false),
    "all inputSchemas are strict objects",
  );
  ok(!tools.some((tool) => /shell|exec|bash|spawn|command|fs_|write_file|raw/i.test(tool.name)), "no shell/exec/raw tools exposed");
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  eq(byName.nook_status.inputSchema, { type: "object", properties: {}, additionalProperties: false }, "nook_status schema has no args");
  eq(byName.nook_inbox_add.inputSchema.required, ["text"], "nook_inbox_add requires text");
  ok(byName.nook_inbox_add.inputSchema.properties.text.minLength === 1 && byName.nook_inbox_add.inputSchema.properties.text.maxLength === 10000, "nook_inbox_add text bounds");
  ok(byName.nook_inbox_add.inputSchema.properties.kind.enum.join(",") === "note,task,link,idea,snippet", "nook_inbox_add kind enum");
  eq(byName.nook_routine_run.inputSchema.required, ["id"], "nook_routine_run requires id");
  ok(byName.nook_routine_run.inputSchema.properties.id.pattern === "^[A-Za-z0-9_-]{1,80}$", "nook_routine_run id pattern");
  ok(byName.nook_routine_run.inputSchema.properties.idempotencyKey?.pattern === "^[A-Za-z0-9_.:-]{1,128}$", "nook_routine_run optional idempotencyKey schema");
  ok(!byName.nook_routine_run.inputSchema.required.includes("idempotencyKey"), "nook_routine_run idempotencyKey optional");
  eq(byName.nook_router_preview.inputSchema.required, ["prompt"], "nook_router_preview requires prompt");
  ok(byName.nook_router_preview.inputSchema.properties.thinking.enum.length === 7, "nook_router_preview thinking enum");
  ok(byName.nook_focus_start.inputSchema.properties.plannedMinutes.minimum === 5 && byName.nook_focus_start.inputSchema.properties.plannedMinutes.maximum === 180, "nook_focus_start minutes bounds");
  eq(byName.nook_focus_stop.inputSchema, { type: "object", properties: {}, additionalProperties: false }, "nook_focus_stop schema has no args");
  eq(byName.nook_routines_list.inputSchema, { type: "object", properties: {}, additionalProperties: false }, "nook_routines_list schema has no args");
  ok(!JSON.stringify(list).includes(info.token), "tools/list never contains the token");

  // 3. tools/call success for every tool.
  const statusCall = await bridge.callTool("nook_status", {});
  ok(statusCall.response.id !== undefined && statusCall.response.result.isError === false, "nook_status succeeds");
  ok(statusCall.response.result.content[0].type === "text", "tool result content is text");
  ok(statusCall.payload.ok === true && statusCall.payload.version === "0.4.0-test" && statusCall.payload.sessions.count === 2, "nook_status returns status payload");
  ok(statusCall.payload.inbox.open === 1 && statusCall.payload.routines.count === 3, "nook_status includes inbox/routines summaries");
  ok(!statusCall.response.result.content[0].text.includes(info.token), "nook_status never returns token");

  const sessionsCall = await bridge.callTool("nook_list_sessions", { limit: 1 });
  ok(sessionsCall.response.result.isError === false && sessionsCall.payload.sessions.length === 1, "nook_list_sessions applies limit");
  ok(sessionsCall.payload.sessions[0].id === "ses_1" && !("preview" in sessionsCall.payload.sessions[0]) && !("path" in sessionsCall.payload.sessions[0]), "nook_list_sessions exposes safe metadata only");
  ok(!sessionsCall.response.result.content[0].text.includes("SECRET MESSAGE BODY"), "nook_list_sessions never leaks message bodies");
  const sessionsDefault = await bridge.callTool("nook_list_sessions", {});
  ok(sessionsDefault.payload.sessions.length === 2, "nook_list_sessions defaults to all sessions");

  mock.calls.length = 0;
  const inboxListCall = await bridge.callTool("nook_inbox_list", { kind: "task", archived: true, limit: 2 });
  ok(inboxListCall.response.result.isError === false && inboxListCall.payload.ok === true, "nook_inbox_list succeeds");
  eq(mock.calls.at(-1), { method: "inbox.list", filter: { kind: "task", archived: true, limit: 2 } }, "nook_inbox_list maps args to query filters");
  const inboxListEmpty = await bridge.callTool("nook_inbox_list", {});
  eq(mock.calls.at(-1), { method: "inbox.list", filter: {} }, "nook_inbox_list with no args sends empty filter");

  mock.calls.length = 0;
  const inboxAddCall = await bridge.callTool("nook_inbox_add", { text: "MCP note", kind: "task", tags: ["mcp"], title: "From MCP" });
  ok(inboxAddCall.response.result.isError === false && inboxAddCall.payload.item.source === "api", "nook_inbox_add records api source");
  eq(mock.calls.at(-1), { method: "inbox.add", input: { text: "MCP note", source: "api", kind: "task", tags: ["mcp"], title: "From MCP" } }, "nook_inbox_add maps fields");

  const focusStatusCall = await bridge.callTool("nook_focus_status", {});
  ok(focusStatusCall.response.result.isError === false && focusStatusCall.payload.active.id === "foc_1", "nook_focus_status returns active session");

  mock.calls.length = 0;
  const focusStartCall = await bridge.callTool("nook_focus_start", { plannedMinutes: 30, label: "MCP focus" });
  ok(focusStartCall.response.result.isError === false && focusStartCall.payload.active.id === "foc_2", "nook_focus_start starts session");
  eq(mock.calls.at(-1), { method: "focus.start", input: { plannedMinutes: 30, label: "MCP focus" } }, "nook_focus_start maps args");
  const focusStartDefault = await bridge.callTool("nook_focus_start", {});
  eq(mock.calls.at(-1), { method: "focus.start", input: {} }, "nook_focus_start with no args sends empty body");
  ok(focusStartDefault.response.result.isError === false, "nook_focus_start works with no args");

  mock.calls.length = 0;
  const focusStopCall = await bridge.callTool("nook_focus_stop", {});
  ok(focusStopCall.response.result.isError === false && focusStopCall.payload.finalized.completed === false, "nook_focus_stop stops session");
  eq(mock.calls.at(-1), { method: "focus.stop" }, "nook_focus_stop calls stop");

  const routinesCall = await bridge.callTool("nook_routines_list", {});
  ok(routinesCall.response.result.isError === false && routinesCall.payload.routines.length === 3, "nook_routines_list returns routines");
  ok(!routinesCall.response.result.content[0].text.includes("SECRET ROUTINE PROMPT"), "nook_routines_list strips prompt bodies");
  ok(!routinesCall.response.result.content[0].text.includes("SECRET TITLE"), "nook_routines_list strips notify content");

  mock.calls.length = 0;
  const routineRunCall = await bridge.callTool("nook_routine_run", { id: "rtn_1" });
  ok(routineRunCall.response.result.isError === false && routineRunCall.payload.result.status === "ok", "nook_routine_run returns sanitized result");
  ok(!routineRunCall.response.result.content[0].text.includes("SECRET ROUTINE PROMPT"), "nook_routine_run never leaks prompt");
  eq(mock.calls.at(-1), { method: "routines.run", id: "rtn_1" }, "nook_routine_run passes id");
  mock.calls.length = 0;
  const slowRoutine1 = await bridge.callTool("nook_routine_run", { id: "rtn_slow", idempotencyKey: "mcp-idem-1" });
  ok(slowRoutine1.response.result.isError === false && slowRoutine1.payload.result.status === "ok", "nook_routine_run slow routine succeeds");
  const slowRoutine2 = await bridge.callTool("nook_routine_run", { id: "rtn_slow", idempotencyKey: "mcp-idem-1" });
  ok(slowRoutine2.response.result.isError === false && slowRoutine2.payload.result.status === "ok", "nook_routine_run idempotent replay succeeds");
  ok(mock.calls.filter((c) => c.method === "routines.run" && c.id === "rtn_slow").length === 1, "nook_routine_run forwards idempotencyKey and dedupes repeated runs");
  // Slow tool call must not block unrelated ping requests.
  const parallelStartLine = bridge.state.lines.length;
  bridge.sendRaw(JSON.stringify({ jsonrpc: "2.0", id: 901, method: "tools/call", params: { name: "nook_routine_run", arguments: { id: "rtn_slow" } } }) + "\n");
  await new Promise((resolve) => setTimeout(resolve, 60));
  const pingSentAt = Date.now();
  bridge.sendRaw(JSON.stringify({ jsonrpc: "2.0", id: 902, method: "ping" }) + "\n");
  await bridge.waitLines(parallelStartLine + 1, 1500);
  const parallelFirst = bridge.state.lines[parallelStartLine].parsed;
  const pingElapsed = Date.now() - pingSentAt;
  ok(parallelFirst.id === 902 && pingElapsed < 250, `bridge answers ping while slow routine tool call is in flight (${pingElapsed}ms)`);
  await bridge.waitLines(parallelStartLine + 2, 3000);
  const parallelSecond = bridge.state.lines[parallelStartLine + 1].parsed;
  ok(parallelSecond.id === 901 && JSON.parse(parallelSecond.result.content[0].text).result.status === "ok", "slow routine call completes after parallel ping");

  mock.calls.length = 0;
  const prompt = "SECRET_PROMPT_TEXT_1234567890 refactor this TypeScript function";
  const previewCall = await bridge.callTool("nook_router_preview", {
    prompt,
    currentProvider: "anthropic",
    currentModelId: "claude-x",
    thinking: "high",
    sessionId: "ses_1",
    contextTokens: 1234,
    hasImages: true,
  });
  ok(previewCall.response.result.isError === false && previewCall.payload.decision === "allow", "nook_router_preview returns decision");
  ok(!previewCall.response.result.content[0].text.includes(prompt), "nook_router_preview never echoes the prompt");
  eq(
    mock.calls.at(-1),
    {
      method: "router.preview",
      input: { prompt, provider: "anthropic", modelId: "claude-x", thinking: "high", sessionId: "ses_1", contextTokens: 1234, hasImages: true },
    },
    "nook_router_preview maps currentProvider/currentModelId",
  );

  mock.calls.length = 0;
  const usageCall = await bridge.callTool("nook_usage_summary", { sessionId: "ses_1" });
  ok(usageCall.response.result.isError === false && usageCall.payload.today.costUsd === 0.5, "nook_usage_summary returns usage");
  eq(mock.calls.at(-1), { method: "router.usage", input: { sessionId: "ses_1" } }, "nook_usage_summary maps sessionId");
  const usageDefault = await bridge.callTool("nook_usage_summary", {});
  ok(usageDefault.response.result.isError === false, "nook_usage_summary works without args");
  eq(mock.calls.at(-1), { method: "router.usage", input: {} }, "nook_usage_summary default input");

  // 4. Invalid params -> -32602 (schema/type/required/pattern/enum/bounds).
  const beforeErrors = bridge.state.lines.length;
  const invalidCases = [
    ["nook_inbox_add", {}],
    ["nook_inbox_add", { text: "x", extra: 1 }],
    ["nook_inbox_add", { text: "" }],
    ["nook_inbox_add", { text: 42 }],
    ["nook_inbox_add", { text: "x", tags: "not-array" }],
    ["nook_inbox_add", { text: "x", kind: "bogus" }],
    ["nook_focus_start", { plannedMinutes: 2 }],
    ["nook_focus_start", { plannedMinutes: 200 }],
    ["nook_focus_start", { plannedMinutes: "30" }],
    ["nook_router_preview", { prompt: "" }],
    ["nook_router_preview", { prompt: "x", thinking: "ultra" }],
    ["nook_routine_run", { id: "../bad" }],
    ["nook_routine_run", {}],
    ["nook_inbox_list", { archived: "yes" }],
    ["nook_list_sessions", { limit: 0 }],
    ["nook_usage_summary", { sessionId: 42 }],
  ];
  for (const [toolName, args] of invalidCases) {
    const call = await bridge.callTool(toolName, args);
    ok(call.response.error && call.response.error.code === -32602 && !("result" in call.response), `invalid args ${toolName} ${JSON.stringify(args)} -> -32602`);
  }
  const missingName = await bridge.rpc("tools/call", { arguments: {} });
  ok(missingName.error && missingName.error.code === -32602, "tools/call missing name -> -32602");
  const arrayArgs = await bridge.rpc("tools/call", { name: "nook_status", arguments: [] });
  ok(arrayArgs.error && arrayArgs.error.code === -32602, "tools/call non-object arguments -> -32602");
  const badParams = await bridge.rpc("tools/call", "nope");
  ok(badParams.error && badParams.error.code === -32602, "tools/call non-object params -> -32602");
  ok(bridge.state.lines.length === beforeErrors + invalidCases.length + 3, "each invalid call produced one error response");

  // 5. Unknown tool -> isError result content (not protocol error); API error -> isError result.
  const unknownTool = await bridge.callTool("nook_shell", { command: "rm -rf /" });
  ok(!unknownTool.response.error && unknownTool.response.result.isError === true, "unknown tool returns isError result");
  ok(unknownTool.payload.ok === false && unknownTool.payload.error.code === "UNKNOWN_TOOL", "unknown tool error carries UNKNOWN_TOOL");
  const missingRoutine = await bridge.callTool("nook_routine_run", { id: "missing" });
  ok(missingRoutine.response.result.isError === true && missingRoutine.payload.ok === false && missingRoutine.payload.error.code === "ENOENT", "API error maps to isError tool result");
  ok(missingRoutine.payload.error.message === "Routine not found", "API error message preserved");
  const secretCall = await bridge.callTool("nook_inbox_add", { text: "key sk-1234567890abcdefghijklmnop" });
  ok(secretCall.response.result.isError === true && secretCall.payload.error.code === "ESECRET", "secret rejection maps to isError result");
  ok(!secretCall.response.result.content[0].text.includes("sk-1234567890abcdefghijklmnop"), "secret rejection redacts credential");

  // 6. Unknown method -> -32601; malformed JSON -> -32700; notifications get no response.
  const unknownMethod = await bridge.rpc("resources/list", {}, 500);
  ok(unknownMethod.id === 500 && unknownMethod.error && unknownMethod.error.code === -32601, "unknown method returns -32601");
  const linesBeforeMalformed = bridge.state.lines.length;
  bridge.sendRaw("{not json\n");
  await bridge.waitLines(linesBeforeMalformed + 1);
  const malformedResponse = bridge.state.lines[linesBeforeMalformed].parsed;
  ok(malformedResponse.jsonrpc === "2.0" && malformedResponse.id === null && malformedResponse.error.code === -32700, "malformed JSON returns -32700 with id null");
  ok(bridge.state.lines[linesBeforeMalformed].parseError === null, "bridge output is valid JSON");
  const afterMalformed = await bridge.rpc("ping", undefined, 501);
  ok(afterMalformed.id === 501 && afterMalformed.result !== undefined, "bridge continues after malformed JSON");
  const linesBeforeNotification = bridge.state.lines.length;
  bridge.notify("notifications/cancelled", { requestId: 1 });
  const afterNotification = await bridge.rpc("ping", undefined, 502);
  ok(bridge.state.lines.length === linesBeforeNotification + 1 && afterNotification.id === 502, "unknown notification produces no response");
  const invalidRequest = await bridge.rpc("ping", undefined, 503);
  ok(invalidRequest.id === 503, "bridge healthy after notification");

  const exit = await bridge.end();
  ok(exit.code === 0, "bridge exits 0 on stdin EOF");
  ok(bridge.state.buffer === "" || bridge.state.buffer === undefined, "no partial trailing stdout line on exit");
  ok(bridge.state.lines.every((line) => line.parseError === null && line.parsed && line.parsed.jsonrpc === "2.0"), "all stdout lines are pure JSON-RPC");
  ok(bridge.state.lines.every((line) => JSON.stringify(line.parsed).includes(info.token) === false), "stdout never contains the token");
  ok(!bridge.state.stderr.includes(info.token), "stderr never contains the token");

  // 7. EOF without trailing newline still processes the request; initialize works without the app running.
  const noApp = spawnBridge({ PI_NOOK_CONFIG_DIR: emptyDir });
  noApp.state.nextId = 1;
  const initNoApp = await noApp.rpc("initialize", { protocolVersion: "2025-03-26" });
  ok(initNoApp.result.protocolVersion === "2024-11-05" && initNoApp.result.serverInfo.name === "pi-nook", "initialize negotiates supported version before Pi Nook is running");
  const listNoApp = await noApp.rpc("tools/list", {}, 2);
  ok(listNoApp.result.tools.length === 11, "tools/list works before Pi Nook is running");
  const statusNoApp = await noApp.callTool("nook_status", {}, 3);
  ok(statusNoApp.response.result.isError === true, "tool call without app returns isError result");
  ok(statusNoApp.payload.ok === false && statusNoApp.payload.error.code === "UNAVAILABLE", "unavailable app error code is UNAVAILABLE");
  ok(statusNoApp.payload.error.message.includes("Pi Nook is not running / local API unavailable"), "unavailable app error message is friendly");
  const noAppExit = await noApp.end();
  ok(noAppExit.code === 0, "bridge with unavailable app still exits 0 on EOF");

  const partial = spawnBridge({ PI_NOOK_API_URL: `http://127.0.0.1:${info.port}`, PI_NOOK_API_TOKEN: info.token, PI_NOOK_CONFIG_DIR: emptyDir });
  partial.sendRaw(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: "2024-11-05" } }));
  partial.child.stdin.end();
  const partialExit = await partial.closed;
  await new Promise((resolve) => setTimeout(resolve, 50));
  const partialLines = partial.state.lines;
  ok(partialExit.code === 0 && partialLines.length === 1 && partialLines[0].parsed.id === 7, "single request without trailing newline processed on EOF");
  ok(partialLines[0].parsed.result.serverInfo.name === "pi-nook", "env-override bridge answers initialize");

  // Routine timeout override propagates from env to nook_routine_run.
  const slowTimeoutBridge = spawnBridge({ PI_NOOK_ROUTINE_TIMEOUT_MS: "50" });
  const timeoutCall = await slowTimeoutBridge.callTool("nook_routine_run", { id: "rtn_slow" }, 900);
  ok(timeoutCall.response.result.isError === true && timeoutCall.payload.ok === false && timeoutCall.payload.error.code === "ETIMEDOUT", "nook_routine_run respects routine timeout and returns ETIMEDOUT");
  ok(!timeoutCall.response.result.content[0].text.includes(info.token), "routine timeout error never contains token");
  const slowTimeoutExit = await slowTimeoutBridge.end();
  ok(slowTimeoutExit.code === 0, "slow-timeout bridge exits 0 on EOF");

  // Stable config root resolution ignores PI_NOOK_AGENT_DIR in MCP bridge.
  const agentDirBridge = spawnBridge({ PI_NOOK_AGENT_DIR: path.join(tmp, "custom-agent") });
  const agentDirStatus = await agentDirBridge.callTool("nook_status", {}, 1);
  ok(agentDirStatus.response.result.isError === false && agentDirStatus.payload.ok === true, "MCP bridge config root ignores PI_NOOK_AGENT_DIR");
  const agentDirExit = await agentDirBridge.end();
  ok(agentDirExit.code === 0, "agent-dir bridge exits 0 on EOF");

  const wrongToken = spawnBridge({
    PI_NOOK_API_URL: `http://127.0.0.1:${info.port}`,
    PI_NOOK_API_TOKEN: "WRONGTOKENVALUE1234567890",
    PI_NOOK_CONFIG_DIR: emptyDir,
  });
  wrongToken.state.nextId = 1;
  const wrongCall = await wrongToken.callTool("nook_status", {}, 1);
  ok(wrongCall.response.result.isError === true && wrongCall.payload.error.code === "UNAUTHORIZED", "wrong token -> isError UNAUTHORIZED");
  ok(!wrongCall.response.result.content[0].text.includes("WRONGTOKENVALUE1234567890") && !wrongCall.response.result.content[0].text.includes(info.token), "auth error never echoes tokens");
  const wrongExit = await wrongToken.end();
  ok(wrongExit.code === 0, "wrong-token bridge exits 0 on EOF");

  // 8. Global token sweep across all spawned processes.
  const joinedOut = allStdout.join("\n");
  const joinedErr = allStderr.join("\n");
  ok(!joinedOut.includes(info.token) && !joinedErr.includes(info.token), "token never printed across all bridge processes");
  ok(!joinedOut.includes("WRONGTOKENVALUE1234567890") && !joinedErr.includes("WRONGTOKENVALUE1234567890"), "wrong token never echoed");

  console.log(`NOOK_MCP_OK ${checks} checks`);
} finally {
  for (const child of spawned) {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }
  if (server) {
    try {
      await server.stop();
    } catch {
      // ignore
    }
  }
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    // ignore
  }
}
