import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(root, "vendor", "pi", "dist", "bundle", "rpc-entry.js");
const electron =
  process.platform === "linux"
    ? path.join(root, "node_modules", "electron", "dist", "electron")
    : path.join(root, "node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");
const cwd = process.argv[2] || process.env.HOME || "/";

if (!existsSync(entry)) {
  console.error("Embedded Pi runtime is missing. Run `npm run vendor:pi` first.");
  process.exit(1);
}

const args = [entry, "--no-session"];
const cleanSmoke = process.env.PI_NOOK_SMOKE_CLEAN === "1";
if (cleanSmoke) {
  for (const ext of ["plan.ts", "todo.ts", "memory.ts", "init.ts", "project-context.ts"]) {
    args.push("--extension", path.join(root, "agent", "extensions", ext));
  }
  args.push("--extension", path.join(root, "vendor", "packages", "pi-ollama-cloud"));
}

let smokeAgentDir = "";
if (cleanSmoke) {
  smokeAgentDir = mkdtempSync(path.join(os.tmpdir(), "nook-rpc-smoke-"));
  writeFileSync(path.join(smokeAgentDir, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [] }));
  writeFileSync(
    path.join(smokeAgentDir, "models.json"),
    JSON.stringify({ providers: { mock: { baseUrl: "http://127.0.0.1:9/v1", apiKey: "mock-key", api: "openai-completions", models: [{ id: "mock-model", name: "Mock Model", input: ["text", "image"], reasoning: true, contextWindow: 128000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }),
  );
  writeFileSync(path.join(smokeAgentDir, "auth.json"), "{}", { mode: 0o600 });
}

const child = spawn(electron, args, {
  cwd,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NO_COLOR: "1", ...(cleanSmoke ? { PI_CODING_AGENT_DIR: smokeAgentDir } : {}) },
  stdio: ["pipe", "pipe", "pipe"],
});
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
  const state = await command({ type: "get_state" });
  assert(typeof state.sessionId === "string", "get_state returns sessionId (embedded runtime)");
  assert(typeof state.model?.id === "string", `model loaded: ${state.model?.id}`);
  const models = await command({ type: "get_available_models" });
  assert(Array.isArray(models.models) && models.models.length > 0, "get_available_models returns models");
  const levels = await command({ type: "get_available_thinking_levels" });
  assert(Array.isArray(levels.levels) && levels.levels.length > 0, `thinking levels: ${levels.levels.join(",")}`);
  const cmds = await command({ type: "get_commands" });
  const names = (cmds.commands || []).map((c) => c.name);
  assert(names.includes("plan") && names.includes("todo") && names.includes("memory") && names.includes("init"), "extension commands loaded");
  if (cleanSmoke) {
    assert(names.some((n) => n.includes("ollama")), "bundled pi-ollama-cloud provider loaded");
  }
  const messages = await command({ type: "get_messages" });
  assert(Array.isArray(messages.messages), "get_messages returns array");

  const targetLevel = levels.levels.includes("max") ? "max" : levels.levels[levels.levels.length - 1];
  await command({ type: "set_thinking_level", level: targetLevel });
  const afterThinking = await command({ type: "get_state" });
  assert(afterThinking.thinkingLevel === targetLevel, `thinking level ${targetLevel} accepted`);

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
  const ask = await command({ type: "prompt", message: "/mode ask" });
  assert(ask.disposition === "handled", "mode ask handled");
  await new Promise((r) => setTimeout(r, 300));
  const entriesAsk = await command({ type: "get_entries" });
  const askEntry = [...(entriesAsk.entries || [])].reverse().find((e) => e.type === "custom" && e.customType === "plan-mode");
  assert(askEntry?.data?.mode === "ask" && askEntry?.data?.active === false, "ask mode entry appended");
  const build = await command({ type: "prompt", message: "/mode build" });
  assert(build.disposition === "handled", "mode build handled");
  await new Promise((r) => setTimeout(r, 300));
  const entriesBuild = await command({ type: "get_entries" });
  const buildEntry = [...(entriesBuild.entries || [])].reverse().find((e) => e.type === "custom" && e.customType === "plan-mode");
  assert(buildEntry?.data?.mode === "build" && buildEntry?.data?.active === false, "build mode entry appended");
  const extensionErrors = events.filter((e) => e.type === "extension_error");
  assert(extensionErrors.length === 0, `no extension_error events${extensionErrors.length ? `: ${JSON.stringify(extensionErrors)}` : ""}`);
  assert(parseFailures === 0, "no stdout parse failures");
  const statusRequests = extensionUi.filter((e) => e.method === "setStatus" && e.statusKey === "plan");
  assert(statusRequests.length >= 2, `plan setStatus requests: ${statusRequests.length}`);
  console.log("runtime: embedded rpc-entry via Electron-as-Node");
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
      try {
        child.kill("SIGKILL");
      } catch {}
      r();
    }, 2500);
  });
  if (smokeAgentDir) {
    try { rmSync(smokeAgentDir, { recursive: true, force: true }); } catch {}
  }
}
