import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
process.env.PI_NOOK_SWARM_URL = "http://127.0.0.1:9";
process.env.PI_NOOK_SWARM_TOKEN = "test-token";
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const planMod = await jiti.import(new URL("../../agent/extensions/plan.ts", import.meta.url).pathname, { default: true });
const planExtension = planMod.default ?? planMod;
const swarmMod = await jiti.import(new URL("../../agent/extensions/swarm.ts", import.meta.url).pathname, { default: true });
const swarmExtension = swarmMod.default ?? swarmMod;
const runtimeMod = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname);
const sp = await jiti.import(new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js", import.meta.url).pathname);

function harness(ext) {
  const hooks = {}, commands = {}, tools = {}, entries = [], notices = [], statuses = {};
  let activeTools = ["read", "bash", "edit", "write", "todo", "memory"];
  const pi = {
    on(e, h) { (hooks[e] ||= []).push(h); },
    registerCommand(name, def) { commands[name] = def; },
    registerTool(def) { tools[def.name] = def; },
    registerShortcut() {},
    appendEntry(type, data) { entries.push({ type, data }); },
    getActiveTools() { return [...activeTools]; },
    setActiveTools(names) { activeTools = [...names]; },
    getAllTools() { return activeTools.map((name) => ({ name })); },
    sendUserMessage() {},
  };
  const ctx = {
    hasUI: true, mode: "rpc", cwd: "/tmp/ws",
    ui: { notify(text, kind) { notices.push({ text, kind }); }, setStatus(key, text) { statuses[key] = text; } },
    sessionManager: { getBranch() { return []; } },
    isIdle() { return true; },
    model: { provider: "mock", id: "mock-model" },
    thinkingLevel: "off",
  };
  ext(pi);
  const emit = async (event, payload) => {
    const results = [];
    for (const h of hooks[event] || []) results.push(await h(payload, ctx));
    return results;
  };
  return { hooks, commands, tools, entries, notices, statuses, emit, ctx };
}
const plan = harness(planExtension);
const swarm = harness(swarmExtension);
const assert = (c, m) => { if (!c) throw new Error("ASSERT: " + m); };
const assertNeutralBuildSummary = (text, label) => {
  assert(text.includes("CURRENT MODE: BUILD MODE — full access. edit/write/bash are ON; delegation follows CURRENT DELEGATION below; use only tools actually active."), `${label}: neutral Build mode summary`);
  assert(!/delegation ON/i.test(text), `${label}: no delegation ON claim`);
  assert(!/all tools available/i.test(text), `${label}: no all tools available claim`);
};

async function promptText(mode, swarmOn, order = "plan-first") {
  // Set mode / delegation via real command handlers.
  await plan.commands.mode.handler(mode, plan.ctx);
  await swarm.commands.swarm.handler(swarmOn ? "on" : "off", swarm.ctx);
  const options = { sections: {}, appendSystemPrompt: "USER CONFIG APPEND" };
  const event = { systemPromptOptions: options };
  if (order === "plan-first") {
    await plan.emit("before_agent_start", event);
    await swarm.emit("before_agent_start", event);
  } else {
    await swarm.emit("before_agent_start", event);
    await plan.emit("before_agent_start", event);
  }
  const text = options.appendSystemPrompt;
  assert((text.match(/<!-- pi-nook:runtime-state:start -->/g) || []).length === 1, `${mode}/${swarmOn} ${order}: exactly one runtime block`);
  assert((text.match(/<runtime_state /g) || []).length === 1, `${mode}/${swarmOn} ${order}: one runtime_state tag`);
  assert(text.includes("USER CONFIG APPEND"), `${mode}/${swarmOn} ${order}: user append preserved`);
  assert(text.startsWith("<!-- pi-nook:runtime-state:start -->"), `${mode}/${swarmOn} ${order}: block at top`);
  return { text, options };
}

const buildSwarm = await promptText("build", true);
assert(buildSwarm.text.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="swarm"/>'), "build+swarm attrs");
assert(buildSwarm.text.includes("CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS."), "swarm mandatory delegation header in runtime note");
assert(/MANDATORY FIRST ACTION RULE: call subagent or swarm before any substantive tool call; only todo and memory may run first\./i.test(buildSwarm.text), "runtime note states mandatory first-action rule");
assert(/lead orchestrator/i.test(buildSwarm.text), "runtime note names the lead orchestrator role");
assert(buildSwarm.text.includes("Sole only for pure chat / tiny no-tool answers."), "runtime note keeps pure-chat/tiny exception");
assert(!/recommended, not mandatory/i.test(buildSwarm.text) && !/delegation is the DEFAULT/i.test(buildSwarm.text), "runtime note drops soft recommended-not-mandatory wording");
assert(buildSwarm.text.includes("CURRENT MODE: BUILD MODE — full access"), "build mode mentioned in runtime note");
assertNeutralBuildSummary(buildSwarm.text, "build+swarm");
assert(buildSwarm.text.includes("ignore older mode/delegation claims"), "authoritative override line");
const planSole = await promptText("plan", false, "swarm-first");
assert(planSole.text.includes('<runtime_state mode="plan" edits="off" plan_tool="on" delegation="sole"/>'), "plan+sole attrs");
assert(planSole.text.includes("CURRENT DELEGATION: SOLE AGENT"), "plan+sole delegation summary");
assert(!planSole.text.includes("CURRENT DELEGATION: UNAVAILABLE"), "plan+sole does not claim unavailable delegation");
const planSwarm = await promptText("plan", true, "swarm-first");
assert(planSwarm.text.includes('<runtime_state mode="plan" edits="off" plan_tool="on" delegation="swarm"/>'), "plan+swarm attrs");
assert(planSwarm.text.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)"), "plan+swarm read-only swarm note");
assert(planSwarm.text.includes("role researcher or reviewer (case-insensitive) with isolation readonly or omitted"), "plan+swarm note names read-only roles/isolation");
assert(planSwarm.text.includes("rejected before spawn") && planSwarm.text.includes("Parent edit/write/bash remain OFF"), "plan+swarm note explains rejection and parent restrictions");
assert(!planSwarm.text.includes("UNAVAILABLE in Ask/Plan"), "plan+swarm does not claim hidden delegation");
const askSole = await promptText("ask", false);
assert(askSole.text.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="sole"/>'), "ask+sole attrs");
assert(askSole.text.includes("CURRENT MODE: ASK MODE — answer and inspect; editing is completely off the table. edit/write/bash are OFF; plan is OFF. Read-only research delegation is available only with Swarm; Sole disables delegation."), "ask mode summary");
const askSwarm = await promptText("ask", true);
assert(askSwarm.text.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="swarm"/>'), "ask+swarm attrs");
assert(askSwarm.text.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)"), "ask+swarm read-only swarm note");
assert(askSwarm.options.sections && !JSON.stringify(askSwarm.options.sections || {}).includes("delegation are OFF"), "ask+swarm does not use stale delegation-off wording");
const buildSole = await promptText("build", false);
assert(buildSole.text.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="sole"/>'), "build+sole attrs");
assert(buildSole.text.includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "build+sole note");
assertNeutralBuildSummary(buildSole.text, "build+sole");

// Build + Unavailable (standalone/TUI without bridge) must not claim delegation ON or all tools available.
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("unavailable");
const buildUnavailableBlock = runtimeMod.renderRuntimeStateBlock();
assert(buildUnavailableBlock.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="unavailable"/>'), "build+unavailable attrs");
assert(buildUnavailableBlock.includes("CURRENT DELEGATION: UNAVAILABLE — delegation tools are unavailable in this environment."), "build+unavailable delegation note");
assertNeutralBuildSummary(buildUnavailableBlock, "build+unavailable block");
const buildUnavailableReminder = runtimeMod.renderLiveModeReminder(["read", "edit", "write", "bash"]);
assert(buildUnavailableReminder.includes("CURRENT MODE: BUILD MODE (full access)") && buildUnavailableReminder.includes("edit/write available, bash available"), "build+unavailable reminder reports active tools");
assert(!/delegation ON/i.test(buildUnavailableReminder) && !/all tools available/i.test(buildUnavailableReminder) && buildUnavailableReminder.includes("CURRENT DELEGATION: UNAVAILABLE"), "build+unavailable reminder does not claim delegation ON or all tools available");
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("sole");

// Swarm tool descriptions carry the orchestration contract; no duplicate swarm_mode system section.
await swarm.commands.swarm.handler("on", swarm.ctx);
let ev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await plan.emit("before_agent_start", ev);
await swarm.emit("before_agent_start", ev);
assert(!ev.systemPromptOptions.sections.swarm_mode, "duplicate swarm_mode section removed");
const swarmDesc = [String(swarm.tools.subagent.description || ""), String(swarm.tools.swarm.description || ""), ...(swarm.tools.subagent.promptGuidelines || []), ...(swarm.tools.swarm.promptGuidelines || [])].join("\n");
assert(/YOU MUST USE THE SWARM TOOLS \(subagent \/ swarm\) TO COMPLETE TASKS/i.test(swarmDesc) && /MANDATORY FIRST ACTION RULE/i.test(swarmDesc), "mandatory delegation wording in tool descriptions");
assert(/Sole only for pure chat \/ tiny no-tool answers/i.test(swarmDesc), "tool descriptions keep tiny exception");
assert(!/recommended, not mandatory/i.test(swarmDesc) && !/delegation is the DEFAULT/i.test(swarmDesc), "no soft recommended-not-mandatory wording in tool descriptions");
assert(/lead orchestrator/i.test(swarmDesc), "lead is orchestrator in tool descriptions");
assert(/heavy lifting/i.test(swarmDesc), "orchestrator does not do heavy lifting");
assert(swarmDesc.includes("Goal;") && swarmDesc.includes("Why/Context") && swarmDesc.includes("Scope & exact paths"), "self-contained brief contract in tool descriptions");
assert(swarmDesc.includes("Deliverable & output format") && swarmDesc.includes("Verification/definition of done") && swarmDesc.includes("Evidence required") && swarmDesc.includes("Risks/pitfalls"), "brief template sections in tool descriptions");
assert(swarmDesc.includes("Preliminary result:") && swarmDesc.includes("Outcome, Changes, Verification, Evidence, Risks / blockers") && swarmDesc.includes("Recommended next steps"), "subagent report contract in tool descriptions");
assert(swarmDesc.includes("Zippy Archibald") && swarmDesc.includes("agentId"), "display names documented and addressing stays by agentId");
assert(swarmDesc.includes("worktree") && swarmDesc.includes("readonly") && swarmDesc.includes("dependsOn"), "role/isolation/DAG conventions");
assert(swarmDesc.includes("file:line") && swarmDesc.includes("verify evidence"), "verification convention");
assert(swarmDesc.includes("In Ask and Plan modes, Swarm delegation is read-only research only") && swarmDesc.includes("role researcher or reviewer") && swarmDesc.includes("read-only inspection tool allowlist"), "tool descriptions document Ask/Plan read-only research contract");
assert(swarmDesc.includes("2–4 tasks typical"), "small DAG convention");
assert(!/actively delegate/i.test(swarmDesc), "no forced delegation wording");

// Tool guidelines communicate optional/recommended delegation.
const subGuid = swarm.tools.subagent.promptGuidelines.join("\n");
const swGuid = swarm.tools.swarm.promptGuidelines.join("\n");
assert(subGuid.includes("YOU MUST USE THE SWARM TOOLS") && subGuid.includes("MANDATORY FIRST ACTION RULE") && subGuid.includes("self-contained") && subGuid.includes("Sole only for pure chat / tiny no-tool answers"), "subagent guidelines use mandatory wording");
assert(subGuid.includes("Goal;") && subGuid.includes("Risks/pitfalls") && subGuid.includes("Outcome, Changes, Verification, Evidence"), "subagent guideline brief + report sections");
assert(subGuid.includes("display names") && subGuid.includes("agentId"), "subagent guideline names");
assert(swGuid.includes("YOU MUST USE THE SWARM TOOLS") && swGuid.includes("MANDATORY FIRST ACTION RULE") && swGuid.includes("2–4 tasks typical") && /verify results yourself/i.test(swGuid) && swGuid.includes("Sole only for pure chat / tiny no-tool answers"), "swarm guidelines use mandatory wording");
assert(swGuid.includes("Goal;") && swGuid.includes("briefWarnings") && swGuid.includes("reportWarnings") && swGuid.includes("display names"), "swarm guidelines brief/report/names");

// buildSystemPromptSections ordering: addendum immediately after docs and before custom sections.
const built = sp.buildSystemPromptSections({
  cwd: "/tmp/ws",
  appendSystemPrompt: ev.systemPromptOptions.appendSystemPrompt,
  sections: ev.systemPromptOptions.sections,
  selectedTools: ["read", "bash", "edit", "write"],
  hiddenTools: [],
  toolSnippets: {},
  toolGuidelines: {},
  promptGuidelines: [],
  contextFiles: [],
  skills: [],
});
const keys = Object.keys(built);
assert(keys.indexOf("addendum") === keys.indexOf("docs") + 1, "addendum right after docs: " + keys.join(","));
assert(!keys.includes("agent_mode") && !keys.includes("swarm_mode"), "duplicate mode sections absent");
assert(built.addendum.includes(`<runtime_state mode="build" edits="on" plan_tool="off" delegation="swarm"/>`), "built addendum carries runtime_state");

// Without bridge delegation should be unavailable and swarm_mode absent.
console.log("RUNTIME_STATE_OK", JSON.stringify({ keys, runtimeLen: buildSwarm.text.length }));
