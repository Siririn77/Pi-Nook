/**
 * background-process — background_process tool: start/list/status/logs/wait/stop,
 * cwd path guard, ring buffer, soft wait, groups, Build-only guard and shutdown cleanup.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const temp = mkdtempSync(path.join(os.tmpdir(), "nook-bg-"));
const workspace = path.join(temp, "ws");
const sub = path.join(workspace, "sub");
mkdirSync(sub, { recursive: true });
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mod = await jiti.import(new URL("../../agent/extensions/processes.ts", import.meta.url).pathname);
const processesExtension = mod.default ?? mod;
const runtime = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname);

const tools = {};
const hooks = {};
const pi = {
  on(event, handler) { (hooks[event] ||= []).push(handler); },
  registerTool(def) { tools[def.name] = def; },
};
processesExtension(pi);
assert(typeof tools.background_process?.execute === "function", "tool registered");
const ctx = { cwd: workspace };

// PLAT-13 static/pure checks: graceful Windows stop, status/liveness checks, no forced stopped.
const { windowsTaskkillArgs, isProcessAlive } = mod;
assert(typeof windowsTaskkillArgs === "function" && typeof isProcessAlive === "function", "process stop helpers exported");
assert(JSON.stringify(windowsTaskkillArgs(1234, "SIGTERM")) === JSON.stringify(["/pid", "1234", "/T"]), "Windows SIGTERM uses graceful taskkill without /F");
assert(JSON.stringify(windowsTaskkillArgs(1234, "SIGKILL")) === JSON.stringify(["/pid", "1234", "/T", "/F"]), "Windows SIGKILL forces taskkill /F");
assert(isProcessAlive(process.pid) === true && isProcessAlive(999999999) === false, "isProcessAlive probes live/dead pids");
const processesSrc = readFileSync(new URL("../../agent/extensions/processes.ts", import.meta.url), "utf8");
assert(processesSrc.includes("windowsTaskkillArgs(pid, signal)") && processesSrc.includes("result.status === 0"), "Windows taskkill exit status is checked");
assert(processesSrc.includes("stop failed:") && processesSrc.includes("entry.stopRequested = false"), "failed stop keeps the entry running with explicit error");
assert(!/finishEntry\(entry, "stopped"/.test(processesSrc), "stop path never force-marks a possibly-live process stopped");
assert(processesSrc.includes("Group labels match strictly by name"), "numeric group labels are matched by name only");

const call = async (params, signal) => {
  const res = await tools.background_process.execute("tc", params, signal, () => {}, ctx);
  if (process.env.DEBUG_BG) console.log("RAW", JSON.stringify(res));
  return { text: res.content.map((c) => c.text).join("\n"), details: res.details };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  runtime.setRuntimeAgentMode("build");
  runtime.setRuntimeDelegation("sole");

  // Plan/Ask defense-in-depth block
  runtime.setRuntimeAgentMode("plan");
  const blocked = await call({ action: "start", command: "echo nope" });
  assert(blocked.details.isError && /Build mode/.test(blocked.text), "plan blocks background_process");
  runtime.setRuntimeAgentMode("build");

  // Start a short-lived process, inspect status/logs/wait
  const started = await call({ action: "start", command: "echo hello-out; echo hello-err >&2; sleep 0.25; echo done-out", name: "short", group: "demo" });
  if (started.details.isError) console.log("START_ERR", started.text, JSON.stringify(started.details));
  assert(!started.details.isError, "start ok: " + started.text);
  const id = started.details.process.id;
  assert(/^bg-/.test(id) && started.details.process.status === "running", "started running with id");
  const status = await call({ action: "status", id });
  assert(!status.details.isError && status.text.includes(id) && status.text.includes("running"), "status shows running");
  let logs0 = await call({ action: "logs", id, stream: "stdout" });
  for (let attempt = 0; attempt < 40 && !logs0.text.includes("hello-out"); attempt += 1) {
    await sleep(50);
    logs0 = await call({ action: "logs", id, stream: "stdout" });
  }
  assert(logs0.text.includes("hello-out") && !logs0.text.includes("hello-err"), "stdout logs split from stderr");
  const waited = await call({ action: "wait", id, timeoutMs: 3000 });
  assert(waited.details.process.status === "exited" && waited.details.process.exitCode === 0 && !waited.details.timedOut, "wait returns exit 0");
  assert(waited.text.includes("done-out") && waited.text.includes("hello-err"), "wait includes tail logs");
  const logsAll = await call({ action: "logs", id, stream: "both", lines: 50 });
  assert(logsAll.text.includes("hello-out") && logsAll.text.includes("hello-err") && logsAll.text.includes("done-out"), "logs both streams");

  // cwd inside workspace works, escape rejected
  const subRun = await call({ action: "start", command: "pwd", cwd: "sub" });
  assert(!subRun.details.isError && subRun.details.process.cwd === sub, "cwd relative inside workspace accepted");
  await call({ action: "wait", id: subRun.details.process.id, timeoutMs: 3000 });
  const escaped = await call({ action: "start", command: "pwd", cwd: ".." });
  assert(escaped.details.isError && /inside the workspace/.test(escaped.text), "cwd escape rejected");
  const absolute = await call({ action: "start", command: "pwd", cwd: os.tmpdir() });
  assert(absolute.details.isError, "absolute outside cwd rejected");

  // Soft wait timeout keeps process alive, then stop kills it
  const longRun = await call({ action: "start", command: "echo begin; sleep 30", name: "long", group: "servers" });
  const longId = longRun.details.process.id;
  await sleep(100);
  const soft = await call({ action: "wait", id: longId, timeoutMs: 250 });
  assert(soft.details.timedOut === true && soft.details.process.status === "running", "soft wait times out and keeps process alive");
  assert(soft.text.includes("begin") && soft.text.includes("still running"), "soft wait returns partial logs");
  const stopped = await call({ action: "stop", id: longId });
  assert(!stopped.details.isError && stopped.details.stopped[0].status === "stopped", "stop marks stopped");
  const afterStop = await call({ action: "status", id: longId });
  assert(afterStop.text.includes("stopped"), "status reflects stopped");

  // Numeric group label must never be interpreted as a PID.
  const otherProc = await call({ action: "start", command: "sleep 30", name: "other", group: "other-group" });
  const otherPid = otherProc.details.process.pid;
  const numericProc = await call({ action: "start", command: "sleep 30", name: "numeric", group: String(otherPid) });
  const numericStop = await call({ action: "stop", group: String(otherPid) });
  assert(!numericStop.details.isError && numericStop.details.stopped.length === 1 && numericStop.details.stopped[0].id === numericProc.details.process.id, "numeric group stop targets only the matching group entry");
  const otherStill = await call({ action: "status", id: otherProc.details.process.id });
  assert(otherStill.details.process.status === "running" && isProcessAlive(otherPid), "numeric group stop never kills a process by PID");
  await call({ action: "stop", id: otherProc.details.process.id });

  // Group stop
  const g1 = await call({ action: "start", command: "sleep 30", name: "g1", group: "batch" });
  const g2 = await call({ action: "start", command: "sleep 30", name: "g2", group: "batch" });
  const listed = await call({ action: "list", group: "batch" });
  assert(listed.text.includes(g1.details.process.id) && listed.text.includes(g2.details.process.id) && listed.details.active === 2, "list filters group and counts active");
  const stopGroup = await call({ action: "stop", group: "batch" });
  assert(stopGroup.details.stopped.length === 2 && stopGroup.details.stopped.every((p) => p.status === "stopped"), "group stop stops all");

  // Ring buffer truncation
  const noisy = await call({ action: "start", command: "node -e \"for (let i=0;i<3000;i++) console.log('y'.repeat(100))\"", name: "noisy" });
  const noisyId = noisy.details.process.id;
  await call({ action: "wait", id: noisyId, timeoutMs: 10000 });
  const noisyLogs = await call({ action: "logs", id: noisyId, stream: "stdout", maxChars: 1000 });
  assert(noisyLogs.details.process.stdoutChars > 120000 && noisyLogs.details.droppedChars > 0, "ring buffer drops old chars");
  assert(noisyLogs.text.length < 2000 && noisyLogs.text.includes("ring buffer dropped"), "logs capped and reports dropped chars");

  // Shutdown cleanup kills running children
  const survivor = await call({ action: "start", command: "sleep 30", name: "survivor" });
  const survivorPid = survivor.details.process.pid;
  for (const handler of hooks.session_shutdown || []) await handler({ reason: "quit" });
  await sleep(300);
  let alive = true;
  try {
    process.kill(survivorPid, 0);
  } catch {
    alive = false;
  }
  assert(!alive, "session_shutdown kills background child process");
  const afterShutdown = await call({ action: "list" });
  assert(afterShutdown.details.active === 0 && !afterShutdown.text.includes("survivor"), "process table cleared on shutdown");
  console.log("BACKGROUND_PROCESS_OK");
} finally {
  runtime.setRuntimeAgentMode("build");
  rmSync(temp, { recursive: true, force: true });
}
