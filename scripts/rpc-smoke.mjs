import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const binary =
  process.env.PI_DESKTOP_PI_BINARY ||
  [path.join(homedir(), ".pi/agent/bin/pi"), path.join(homedir(), ".local/bin/pi")].find((p) => existsSync(p)) ||
  "pi";
const cwd = process.argv[2] || process.env.HOME || "/";

const child = spawn(binary, ["--mode", "rpc", "--no-session"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
const decoder = new StringDecoder("utf8");
let buffer = "";
let nextId = 1;
const pending = new Map();
const events = [];
const extensionUi = [];
const stderr = [];
let parseFailures = 0;

child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
child.stdout.on("data", (chunk) => {
  buffer += decoder.write(chunk);
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    let line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line) handleLine(line);
    idx = buffer.indexOf("\n");
  }
});

function handleLine(line) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    parseFailures++;
    return;
  }
  if (record.type === "response" && record.id && pending.has(record.id)) {
    const p = pending.get(record.id);
    clearTimeout(p.timer);
    pending.delete(record.id);
    if (record.success) p.resolve(record.data);
    else p.reject(new Error(record.error || "rpc failed"));
    return;
  }
  if (record.type === "extension_ui_request") extensionUi.push(record);
  else events.push(record);
}

function command(cmd, timeoutMs = 20_000) {
  const id = cmd.id || `smoke-${nextId++}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout: ${cmd.type}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(`${JSON.stringify({ ...cmd, id })}\n`);
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`ok - ${msg}`);
}

async function main() {
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  await command({ type: "get_state" });
  const state = await command({ type: "get_state" });
  assert(typeof state.sessionId === "string", "get_state returns sessionId");
  const models = await command({ type: "get_available_models" });
  assert(Array.isArray(models.models) && models.models.length > 0, "get_available_models returns models");
  const levels = await command({ type: "get_available_thinking_levels" });
  assert(Array.isArray(levels.levels) && levels.levels.length > 0, `thinking levels: ${levels.levels.join(",")}`);
  const cmds = await command({ type: "get_commands" });
  const names = (cmds.commands || []).map((c) => c.name);
  assert(names.includes("plan") && names.includes("todo") && names.includes("memory"), "extension commands loaded");
  const messages = await command({ type: "get_messages" });
  assert(Array.isArray(messages.messages), "get_messages returns array");

  await command({ type: "set_thinking_level", level: "max" });
  const afterThinking = await command({ type: "get_state" });
  assert(afterThinking.thinkingLevel === "max", "thinking level max accepted");

  // Plan mode toggles via extension command; must not emit extension_error.
  const on = await command({ type: "prompt", message: "/plan on" });
  assert(on.disposition === "handled", `plan on handled (${on.disposition})`);
  await new Promise((r) => setTimeout(r, 300));
  const entries = await command({ type: "get_entries" });
  const planEntry = [...(entries.entries || [])].reverse().find((e) => e.type === "custom" && e.customType === "plan-mode");
  assert(planEntry?.data?.active === true, "plan mode active entry appended");
  const off = await command({ type: "prompt", message: "/plan off" });
  assert(off.disposition === "handled", "plan off handled");
  await new Promise((r) => setTimeout(r, 300));
  const entries2 = await command({ type: "get_entries" });
  const planEntry2 = [...(entries2.entries || [])].reverse().find((e) => e.type === "custom" && e.customType === "plan-mode");
  assert(planEntry2?.data?.active === false, "plan mode off entry appended");
  const extensionErrors = events.filter((e) => e.type === "extension_error");
  assert(extensionErrors.length === 0, `no extension_error events${extensionErrors.length ? `: ${JSON.stringify(extensionErrors)}` : ""}`);
  assert(parseFailures === 0, "no stdout parse failures");
  const statusRequests = extensionUi.filter((e) => e.method === "setStatus" && e.statusKey === "plan");
  assert(statusRequests.length >= 2, `plan setStatus requests: ${statusRequests.length}`);
  console.log("status texts:", statusRequests.map((r) => JSON.stringify(r.statusText)).join(" -> "));
  console.log("events:", events.map((e) => e.type).join(", "));
}

try {
  await main();
} catch (error) {
  console.error("SMOKE FAILED:", error.message);
  console.error("stderr tail:", stderr.join("").slice(-2000));
  process.exitCode = 1;
} finally {
  try {
    child.stdin.end();
  } catch {}
  setTimeout(() => {
    try {
      child.kill("SIGTERM");
    } catch {}
  }, 800);
  await new Promise((r) => {
    if (child.exitCode !== null) return r();
    child.once("exit", r);
    setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      r();
    }, 2500);
  });
}
