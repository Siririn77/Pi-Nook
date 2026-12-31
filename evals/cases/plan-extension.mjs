import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
const jiti = createJiti(import.meta.url, { interopDefault: true });
const mod = await jiti.import(new URL("../../agent/extensions/plan.ts", import.meta.url).pathname, { default: true });
const planExtension = mod.default ?? mod;

const hooks = {};
const commands = {};
const shortcuts = {};
const tools = {};
const activeTools = ["read", "bash", "edit", "write", "background_process", "todo", "memory"];
const allTools = activeTools.map((name) => ({ name, annotations: {} }));
const entries = [];
const notices = [];
const statuses = {};
const pi = {
  on(event, handler) { (hooks[event] ||= []).push(handler); },
  registerShortcut(key, def) { shortcuts[key] = def; },
  registerCommand(name, def) { commands[name] = def; },
  registerTool(def) { tools[def.name] = def; },
  getActiveTools() { return [...activeTools]; },
  setActiveTools(names) { activeTools.splice(0, activeTools.length, ...names); },
  getAllTools() { return allTools; },
  appendEntry(type, data) { entries.push({ type, data }); },
  sendUserMessage() {},
};
const ctx = {
  hasUI: true,
  mode: "rpc",
  ui: { notify(text, kind) { notices.push({ text, kind }); }, setStatus(key, text) { statuses[key] = text; } },
  sessionManager: { getBranch() { return []; } },
  isIdle() { return true; },
};
planExtension(pi);
const emit = async (event, payload) => {
  for (const h of hooks[event] || []) {
    const res = await h(payload, ctx);
    if (res !== undefined && event === "tool_call") return res;
  }
};
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const results = {};

// Normal mode prompt
let ev = { systemPromptOptions: { sections: { plan_mode: "old" }, appendSystemPrompt: "" } };
await emit("before_agent_start", ev);
results.normalSection = ev.systemPromptOptions.appendSystemPrompt || "";
results.planModeDeleted = !("plan_mode" in ev.systemPromptOptions.sections);
results.legacySectionDeleted = !("agent_mode" in ev.systemPromptOptions.sections);
assert(results.normalSection.includes("CURRENT MODE: BUILD MODE — full access"), "normal build mode in runtime note");
assert(results.normalSection.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="'), "build runtime state");
assert(results.planModeDeleted, "legacy plan_mode removed");
assert(results.legacySectionDeleted, "duplicate agent_mode section removed");

// Enter plan mode
await commands.plan.handler("on", ctx);
results.planOnTools = [...activeTools];
assert(!activeTools.includes("edit") && !activeTools.includes("write") && activeTools.includes("plan"), "plan mode disables edit/write + enables plan tool");
ev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await emit("before_agent_start", ev);
results.planSection = ev.systemPromptOptions.appendSystemPrompt || "";
assert(results.planSection.includes("CURRENT MODE: PLAN MODE — plan first; editing is completely off the table"), "plan mode in runtime note");
assert(results.planSection.includes('<runtime_state mode="plan" edits="off" plan_tool="on"'), "plan runtime state");

// Strict read-only Plan: bash is hidden and blocked for every command.
results.bashBlocked = {};
for (const cmd of ["cd /home/siririn/projects/pi-nook && npm test", "git status && git log -1", "npm run build", "rm -rf /tmp/test-git-repo", "rm -rf /"]) {
  const verdict = await emit("tool_call", { toolName: "bash", input: { command: cmd } });
  results.bashBlocked[cmd] = Boolean(verdict?.block);
  assert(verdict?.block, `bash not blocked in plan mode: ${cmd}`);
  assert(/strictly read-only/i.test(verdict?.reason || ""), `bash block reason names strict read-only: ${cmd}`);
}

// Read-only tools allowed; every mutating tool blocked in plan mode
for (const name of ["todo", "memory", "read", "grep", "find", "ls", "web_search", "web_fetch", "fetch_content", "source_check", "get_search_content", "ollama_web_search", "ollama_web_fetch", "browser_search", "browser_snapshot", "browser_extract", "browser_screenshot"]) {
  const verdict = await emit("tool_call", { toolName: name, input: {} });
  assert(verdict === undefined, `read-only tool blocked in plan mode: ${name}`);
}
results.toolsAllowed = true;
results.editWriteBlocked = {};
for (const name of ["edit", "write", "multi_edit", "apply_patch", "notebook_edit", "background_process", "subagent", "swarm", "swarm_control"]) {
  const verdict = await emit("tool_call", { toolName: name, input: { path: "/tmp/x", content: "x" } });
  results.editWriteBlocked[name] = Boolean(verdict?.block);
  assert(verdict?.block, `mutating/delegation tool not blocked in plan mode: ${name}`);
}

// Exit plan mode
await commands.plan.handler("off", ctx);
const normalEdit = await emit("tool_call", { toolName: "edit", input: {} });
assert(normalEdit === undefined, "edit allowed after exiting plan mode");
results.planOffTools = [...activeTools];
assert(!activeTools.includes("plan") && activeTools.includes("edit") && activeTools.includes("write"), "tools restored on exit");
ev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await emit("before_agent_start", ev);
assert((ev.systemPromptOptions.appendSystemPrompt || "").includes("CURRENT MODE: BUILD MODE — full access"), "normal mode restored");
assert(!ev.systemPromptOptions.sections.agent_mode, "no duplicate agent_mode section");
results.notices = notices.map((n) => n.text);
console.log(JSON.stringify(results, null, 2));
