import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const planMod = await jiti.import(new URL("../../agent/extensions/plan.ts", import.meta.url).pathname, { default: true });
const planExtension = planMod.default ?? planMod;

const hooks = {}, commands = {}, shortcuts = {}, tools = {};
const activeTools = ["read", "bash", "edit", "write", "background_process", "todo", "memory"];
const allTools = activeTools.map((name) => ({ name }));
const entries = [], notices = [], statuses = {};
let sent = [];
const pi = {
  on(event, handler) { (hooks[event] ||= []).push(handler); },
  registerShortcut(key, def) { shortcuts[key] = def; },
  registerCommand(name, def) { commands[name] = def; },
  registerTool(def) { tools[def.name] = def; },
  getActiveTools() { return [...activeTools]; },
  setActiveTools(names) { activeTools.splice(0, activeTools.length, ...names); },
  getAllTools() { return allTools; },
  appendEntry(type, data) { entries.push({ type, data }); },
  sendUserMessage(message) { sent.push(message); },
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
const promptSection = async () => {
  const ev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
  await emit("before_agent_start", ev);
  assert(ev.systemPromptOptions.sections.agent_mode === undefined, "duplicate agent_mode section removed");
  return ev.systemPromptOptions.appendSystemPrompt || "";
};

let section = await promptSection();
assert(section.includes("CURRENT MODE: BUILD MODE — full access"), "initial build prompt");
assert(!activeTools.includes("plan") && activeTools.includes("edit") && activeTools.includes("write"), "initial tools build");
assert((await emit("tool_call", { toolName: "edit", input: {} })) === undefined, "edit allowed in build");
assert((await emit("tool_call", { toolName: "plan", input: {} }))?.block, "plan tool blocked in build");

await commands.mode.handler("ask", ctx);
assert(entries.at(-1).data.mode === "ask" && entries.at(-1).data.active === false, "ask persisted");
assert(!activeTools.includes("edit") && !activeTools.includes("write") && !activeTools.includes("plan"), "ask tools");
assert(activeTools.includes("read") && !activeTools.includes("bash") && !activeTools.includes("background_process"), "ask keeps read and hides bash/background_process");
assert(statuses.plan === "○ ASK", "ask status");
section = await promptSection();
assert(section.includes("CURRENT MODE: ASK MODE — answer and inspect; editing is completely off the table"), "ask prompt");
for (const name of ["edit", "write", "bash", "background_process", "plan"]) {
  const verdict = await emit("tool_call", { toolName: name, input: {} });
  assert(verdict?.block, `ask blocks ${name}`);
}
assert((await emit("tool_call", { toolName: "read", input: {} })) === undefined, "ask allows read");

await commands.mode.handler("plan", ctx);
assert(entries.at(-1).data.mode === "plan" && entries.at(-1).data.active === true, "plan persisted");
assert(!activeTools.includes("edit") && !activeTools.includes("write") && !activeTools.includes("bash") && !activeTools.includes("background_process") && activeTools.includes("plan"), "plan tools");
assert(statuses.plan === "● PLAN", "plan status");
section = await promptSection();
assert(section.includes("CURRENT MODE: PLAN MODE — plan first; editing is completely off the table"), "plan prompt");
for (const name of ["edit", "write", "bash", "background_process"]) {
  assert((await emit("tool_call", { toolName: name, input: {} }))?.block, `plan blocks ${name}`);
}
assert((await emit("tool_call", { toolName: "plan", input: {} })) === undefined, "plan allows plan tool");

await commands.mode.handler("ask", ctx);
assert(!activeTools.includes("edit") && !activeTools.includes("plan"), "ask after plan still no plan");
await commands.plan.handler("on", ctx);
assert(activeTools.includes("plan"), "plan on from ask works");
await commands.plan.handler("off", ctx);
assert(entries.at(-1).data.mode === "build" && entries.at(-1).data.active === false, "plan off to build");
assert(activeTools.includes("edit") && activeTools.includes("write") && !activeTools.includes("plan"), "build restores edit/write");
assert(statuses.plan === undefined, "build clears status");

await commands.plan.handler("status", ctx);
assert(notices.at(-1).text.includes("mode build"), "plan status reports mode");
await commands.mode.handler("status", ctx);
assert(notices.at(-1).text.includes("mode · build"), "mode status");

// /plan on/off backwards-compatible entry fields
await commands.plan.handler("on", ctx);
assert(entries.at(-1).data.active === true && entries.at(-1).data.mode === "plan", "legacy plan on entry");
await commands.plan.handler("off", ctx);
assert(entries.at(-1).data.active === false && entries.at(-1).data.mode === "build", "legacy plan off entry");

console.log("MODES_PLAN_EXTENSION_OK", JSON.stringify({ notices: notices.length, entries: entries.length }));

// --- Swarm extension with a fake bridge ---
process.env.PI_NOOK_SWARM_URL = "http://127.0.0.1:9";
process.env.PI_NOOK_SWARM_TOKEN = "t";
const swarmMod = await jiti.import(new URL("../../agent/extensions/swarm.ts", import.meta.url).pathname, { default: true });
const swarmExtension = swarmMod.default ?? swarmMod;
const sh = {}, sc = {}, st = {};
let se = [];
let sactive = ["read", "bash", "edit", "write", "todo", "memory"];
const sall = [...sactive, "subagent", "swarm", "swarm_control"].map((name) => ({ name }));
const spi = {
  on(e, h) { (sh[e] ||= []).push(h); },
  registerCommand(name, def) { sc[name] = def; },
  registerTool(def) { st[def.name] = def; },
  appendEntry(type, data) { se.push({ type, data }); },
  getActiveTools() { return [...sactive]; },
  setActiveTools(names) { sactive = [...names]; },
  getAllTools() { return sall; },
};
const sctx = {
  hasUI: true, mode: "rpc", cwd: "/tmp/ws",
  ui: { notify(text, kind) {}, setStatus() {} },
  sessionManager: { getBranch: () => [] },
};
swarmExtension(spi);
const semit = async (event, payload) => {
  for (const h of sh[event] || []) {
    const res = await h(payload, sctx);
    if (res !== undefined && event === "tool_call") return res;
  }
};
let sev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await semit("before_agent_start", sev);
assert(sev.systemPromptOptions.sections.swarm_mode === undefined, "duplicate swarm_mode section removed");
assert((sev.systemPromptOptions.appendSystemPrompt || "").includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "sole agent runtime note default");
assert((await semit("tool_call", { toolName: "subagent", input: {} }))?.block, "sole agent blocks subagent");
assert((await semit("tool_call", { toolName: "swarm", input: {} }))?.block, "sole agent blocks swarm");
await sc.swarm.handler("on", sctx);
assert(se.at(-1).data.active === true, "swarm on persisted");
sev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await semit("before_agent_start", sev);
const swarmPrompt = sev.systemPromptOptions.appendSystemPrompt || "";
assert(swarmPrompt.includes("CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS."), "swarm runtime note on");
assert(swarmPrompt.includes("MANDATORY FIRST ACTION RULE: call subagent or swarm before any substantive tool call; only todo and memory may run first."), "swarm mandatory first-action rule in runtime note");
assert(swarmPrompt.includes("Sole only for pure chat / tiny no-tool answers."), "swarm tiny pure-chat exception in runtime note");
assert(!/recommended, not mandatory/i.test(swarmPrompt), "no soft recommended-not-mandatory wording in runtime note");
assert((await semit("tool_call", { toolName: "subagent", input: {} })) === undefined, "swarm mode allows subagent hook");
// First-action nudge: one-time block before delegation for substantive tools.
sev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await semit("before_agent_start", sev);
const nudge = await semit("tool_call", { toolName: "bash", toolCallId: "n1", input: {} });
assert(nudge?.block === true && /MANDATORY FIRST ACTION RULE/i.test(nudge.reason || "") && /YOU MUST USE THE SWARM TOOLS/i.test(swarmPrompt), "swarm nudges first substantive tool before delegation");
const retry = await semit("tool_call", { toolName: "bash", toolCallId: "n2", input: {} });
assert(retry === undefined, "swarm nudge allows retry once for tiny/blocking work");
sev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await semit("before_agent_start", sev);
assert((await semit("tool_call", { toolName: "subagent", toolCallId: "d1", input: { task: "x" } })) === undefined, "subagent allowed as first action");
assert((await semit("tool_call", { toolName: "bash", toolCallId: "n3", input: {} })) === undefined, "bash allowed after delegation");
sev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await semit("before_agent_start", sev);
assert((await semit("tool_call", { toolName: "todo", toolCallId: "t1", input: {} })) === undefined, "todo bookkeeping allowed before delegation");
await sc.swarm.handler("off", sctx);
assert(se.at(-1).data.active === false, "swarm off persisted");
sev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await semit("before_agent_start", sev);
assert((sev.systemPromptOptions.appendSystemPrompt || "").includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "swarm off returns to sole agent runtime note");
console.log("MODES_SWARM_EXTENSION_OK");
