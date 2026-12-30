import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
process.env.PI_NOOK_SWARM_URL = "http://127.0.0.1:9";
process.env.PI_NOOK_SWARM_TOKEN = "test-token";
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const planMod = await jiti.import(new URL("../../agent/extensions/plan.ts", import.meta.url).pathname, { default: true });
const planExtension = planMod.default ?? planMod;
const swarmMod = await jiti.import(new URL("../../agent/extensions/swarm.ts", import.meta.url).pathname, { default: true });
const swarmExtension = swarmMod.default ?? swarmMod;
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
assert(buildSwarm.text.includes("CURRENT DELEGATION: SWARM MODE — ON (subagents enabled)"), "swarm default delegation header in runtime note");
assert(/delegation is the DEFAULT/i.test(buildSwarm.text), "runtime note says delegation is the default");
assert(/lead orchestrator/i.test(buildSwarm.text), "runtime note names the lead orchestrator role");
assert(/recommended, not mandatory/i.test(buildSwarm.text), "runtime note keeps recommended-not-mandatory nuance for tiny tasks");
assert(buildSwarm.text.includes("CURRENT MODE: BUILD MODE — full access"), "build mode mentioned in runtime note");
assert(buildSwarm.text.includes("ignore older mode/delegation claims"), "authoritative override line");
const planSole = await promptText("plan", false, "swarm-first");
assert(planSole.text.includes('<runtime_state mode="plan" edits="off" plan_tool="on" delegation="sole"/>'), "plan+sole attrs");
assert(planSole.text.includes("CURRENT DELEGATION: SOLE AGENT — no delegation"), "sole note");
const askSole = await promptText("ask", false);
assert(askSole.text.includes('<runtime_state mode="ask" edits="off" plan_tool="off" delegation="sole"/>'), "ask+sole attrs");
assert(askSole.text.includes("CURRENT MODE: ASK MODE — answer and inspect, edits are off the table. edit/write/plan are OFF."), "ask mode summary");
const buildSole = await promptText("build", false);
assert(buildSole.text.includes('<runtime_state mode="build" edits="on" plan_tool="off" delegation="sole"/>'), "build+sole attrs");

// Swarm prompt section conventions and recommended-not-forced framing.
await swarm.commands.swarm.handler("on", swarm.ctx);
let ev = { systemPromptOptions: { sections: {}, appendSystemPrompt: "" } };
await plan.emit("before_agent_start", ev);
await swarm.emit("before_agent_start", ev);
const swarmSection = ev.systemPromptOptions.sections.swarm_mode;
assert(swarmSection.includes("SWARM MODE — ON (subagents enabled)"), "swarm header kept");
assert(/delegation is the DEFAULT/i.test(swarmSection) && /recommended, not mandatory/i.test(swarmSection), "delegation is default (recommended, not mandatory for tiny tasks)");
assert(/lead\/orchestrator|lead orchestrator/i.test(swarmSection), "lead is orchestrator, not sole worker");
assert(/heavy lifting/i.test(swarmSection), "orchestrator does not do heavy lifting");
assert(swarmSection.includes("When to delegate:") && swarmSection.includes("When NOT to delegate:"), "when/when-not rules");
assert(swarmSection.includes("self-contained") && swarmSection.includes("definition of done"), "self-contained brief convention");
assert(swarmSection.includes("Detailed Brief contract") && swarmSection.includes("Goal:") && swarmSection.includes("Why / Context:") && swarmSection.includes("Scope & exact paths:") && swarmSection.includes("Constraints & non-goals:") && swarmSection.includes("Deliverable & output format:") && swarmSection.includes("Evidence required:") && swarmSection.includes("Risks / pitfalls:"), "mandatory brief template sections");
assert(swarmSection.includes("Report contract") && swarmSection.includes("Preliminary result:") && swarmSection.includes("Outcome, Changes, Verification, Evidence, Risks / blockers") && swarmSection.includes("Recommended next steps"), "subagent report contract");
assert(swarmSection.includes("Zippy Archibald") && swarmSection.includes("agentId"), "display names documented and addressing stays by agentId");
assert(swarmSection.includes("worktree") && swarmSection.includes("readonly") && swarmSection.includes("dependsOn"), "role/isolation/DAG conventions");
assert(swarmSection.includes("file:line") && swarmSection.includes("never trust a summary blindly"), "verification convention");
assert(swarmSection.includes("2–4 tasks typical"), "small DAG convention");
assert(!/actively delegate/i.test(swarmSection), "no forced delegation wording");

// Tool guidelines communicate optional/recommended delegation.
const subGuid = swarm.tools.subagent.promptGuidelines.join("\n");
const swGuid = swarm.tools.swarm.promptGuidelines.join("\n");
assert(subGuid.includes("recommended, not mandatory") && subGuid.includes("self-contained") && /delegation is the DEFAULT/i.test(subGuid), "subagent guidelines");
assert(subGuid.includes("Goal;") && subGuid.includes("Risks/pitfalls") && subGuid.includes("Outcome, Changes, Verification, Evidence"), "subagent guideline brief + report sections");
assert(subGuid.includes("display names") && subGuid.includes("agentId"), "subagent guideline names");
assert(swGuid.includes("recommended, not mandatory") && swGuid.includes("2–4 tasks typical") && /verify results yourself/i.test(swGuid) && /delegation is the DEFAULT/i.test(swGuid), "swarm guidelines");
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
assert(keys.indexOf("addendum") < keys.indexOf("agent_mode") && keys.indexOf("addendum") < keys.indexOf("swarm_mode"), "addendum before custom sections");
assert(built.addendum.includes(`<runtime_state mode="build" edits="on" plan_tool="off" delegation="swarm"/>`), "built addendum carries runtime_state");
assert(keys.indexOf("agent_mode") < keys.indexOf("swarm_mode"), "sections order stable");

// Without bridge delegation should be unavailable and swarm_mode absent.
console.log("RUNTIME_STATE_OK", JSON.stringify({ keys, swarmSectionLen: swarmSection.length, runtimeLen: buildSwarm.text.length }));
