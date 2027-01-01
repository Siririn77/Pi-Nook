/**
 * swarm-contract — deterministic Mode (Ask/Plan/Build) × Delegation (Sole/Swarm)
 * contract for the real plan.ts + swarm.ts + tools-catalog.ts extensions.
 *
 * Covers all 6 combinations: active tools, tool_call guards, runtime_state /
 * runtime_note consistency, prompt sections, tools_catalog agreement and
 * tool-baseline preservation across mode/delegation switches.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

// Swarm tools register only when the loopback bridge env is present. The fake
// URL is never called by this contract test.
process.env.PI_NOOK_SWARM_URL = "http://127.0.0.1:9";
process.env.PI_NOOK_SWARM_TOKEN = "contract-token";
process.env.PI_NOOK_SWARM_DEPTH = "0";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const load = async (rel) => {
  const mod = await jiti.import(new URL(rel, import.meta.url).pathname, { default: true });
  return mod.default ?? mod;
};
const planExtension = await load("../../agent/extensions/plan.ts");
const swarmExtension = await load("../../agent/extensions/swarm.ts");
const toolsCatalogExtension = await load("../../agent/extensions/tools-catalog.ts");

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};

const baselineTools = [
  { name: "read", label: "Read", description: "Read files", parameters: { type: "object", properties: {} } },
  { name: "bash", label: "Bash", description: "Run shell commands", parameters: { type: "object", properties: {} } },
  { name: "edit", label: "Edit", description: "Edit files", parameters: { type: "object", properties: {} } },
  { name: "write", label: "Write", description: "Write files", parameters: { type: "object", properties: {} } },
  { name: "background_process", label: "Background process", description: "Run background processes", parameters: { type: "object", properties: {} } },
  { name: "todo", label: "Todo", description: "Manage todos", parameters: { type: "object", properties: {} } },
  { name: "memory", label: "Memory", description: "Manage memory", parameters: { type: "object", properties: {} } },
];
const registered = new Map();
let activeTools = baselineTools.map((tool) => tool.name);
const hooks = {};
const commands = {};
const entries = [];
const notices = [];
const statuses = {};

const pi = {
  on(event, handler) {
    (hooks[event] ||= []).push(handler);
  },
  registerCommand(name, def) {
    commands[name] = def;
  },
  registerTool(def) {
    registered.set(def.name, def);
    if (def.defaultActive !== false && !activeTools.includes(def.name)) activeTools.push(def.name);
  },
  registerShortcut() {},
  appendEntry(type, data) {
    entries.push({ type, data });
  },
  getActiveTools() {
    return [...activeTools];
  },
  setActiveTools(names) {
    activeTools = [...new Set((names || []).filter((name) => typeof name === "string"))];
  },
  getAllTools() {
    return [...baselineTools, ...registered.values()];
  },
  sendUserMessage() {},
};

const ctx = {
  hasUI: true,
  mode: "rpc",
  cwd: "/tmp/contract-ws",
  ui: {
    notify(text, kind) {
      notices.push({ text, kind });
    },
    setStatus(key, text) {
      statuses[key] = text;
    },
  },
  sessionManager: { getBranch: () => [], getSessionId: () => "contract-session" },
  isIdle: () => true,
  model: { provider: "mock", id: "mock-model" },
  thinkingLevel: "off",
};

planExtension(pi);
swarmExtension(pi);
toolsCatalogExtension(pi);

const emit = async (event, payload = {}) => {
  const out = [];
  for (const handler of hooks[event] || []) out.push(await handler(payload, ctx));
  return out;
};

await emit("session_start", {});
await commands.mode.handler("build", ctx);
await commands.swarm.handler("off", ctx);

const setCombo = async (mode, delegation) => {
  await commands.mode.handler(mode, ctx);
  await commands.swarm.handler(delegation === "swarm" ? "on" : "off", ctx);
};

const promptFor = async (mode, delegation) => {
  const options = { sections: {}, appendSystemPrompt: "USER APPEND" };
  const event = { systemPromptOptions: options };
  await emit("before_agent_start", event);
  const text = options.appendSystemPrompt || "";
  const matches = [...text.matchAll(/<runtime_state mode="(\w+)" edits="(\w+)" plan_tool="(\w+)" delegation="(\w+)"\/>/g)];
  assert(matches.length === 1, `${mode}/${delegation}: exactly one runtime_state (${matches.length})`);
  assert((text.match(/<!-- pi-nook:runtime-state:start -->/g) || []).length === 1, `${mode}/${delegation}: one runtime block`);
  assert(text.startsWith("<!-- pi-nook:runtime-state:start -->"), `${mode}/${delegation}: runtime block first`);
  assert(text.includes("USER APPEND"), `${mode}/${delegation}: user append preserved`);
  return { options, text, match: matches[0], active: pi.getActiveTools() };
};

const blockOf = async (toolName, input = {}) => {
  for (const handler of hooks.tool_call || []) {
    const res = await handler({ toolName, input });
    if (res) return res;
  }
  return undefined;
};

const combos = {};
const expectedByCombo = {};
const order = [
  ["build", "sole"],
  ["ask", "sole"],
  ["plan", "sole"],
  ["build", "sole", "restore-after-modes"],
  ["build", "swarm"],
  ["ask", "swarm"],
  ["plan", "swarm"],
  ["build", "swarm", "restore-after-modes-with-swarm"],
];

for (const [mode, delegation, label] of order) {
  await setCombo(mode, delegation);
  const key = label || `${mode}/${delegation}`;
  const prompt = await promptFor(mode, delegation);
  const active = prompt.active;
  const section = prompt.options.sections;
  const catalog = section.tools_catalog || "";
  const runtimeNote = prompt.text;

  // runtime_state exact attrs + runtime_note consistency.
  assert(prompt.match[1] === mode, `${key}: runtime_state mode`);
  assert(prompt.match[2] === (mode === "build" ? "on" : "off"), `${key}: edits attr`);
  assert(prompt.match[3] === (mode === "plan" ? "on" : "off"), `${key}: plan_tool attr`);
  const effectiveDelegation = delegation;
  assert(prompt.match[4] === effectiveDelegation, `${key}: delegation attr (${effectiveDelegation})`);
  assert(runtimeNote.includes(mode === "ask" ? "CURRENT MODE: ASK MODE" : mode === "plan" ? "CURRENT MODE: PLAN MODE" : "CURRENT MODE: BUILD MODE"), `${key}: runtime mode summary`);
  if (mode === "build") {
    assert(runtimeNote.includes(delegation === "swarm" ? "CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS." : "CURRENT DELEGATION: SOLE AGENT — no delegation"), `${key}: runtime delegation summary`);
    if (delegation === "swarm") {
      assert(runtimeNote.includes("MANDATORY FIRST ACTION RULE: call subagent or swarm before any substantive tool call; only todo and memory may run first."), `${key}: mandatory first-action rule`);
      assert(runtimeNote.includes("Sole only for pure chat / tiny no-tool answers."), `${key}: tiny pure-chat exception`);
      assert(!/recommended, not mandatory/i.test(runtimeNote), `${key}: no soft delegation wording`);
    }
  } else if (delegation === "swarm") {
    assert(runtimeNote.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)"), `${key}: runtime read-only swarm summary`);
    assert(runtimeNote.includes("role researcher or reviewer (case-insensitive) with isolation readonly or omitted"), `${key}: runtime read-only swarm roles/isolation`);
    assert(!runtimeNote.includes("CURRENT DELEGATION: UNAVAILABLE"), `${key}: no unavailable delegation claim in Ask/Plan+Swarm`);
  } else {
    assert(runtimeNote.includes("CURRENT DELEGATION: SOLE AGENT"), `${key}: runtime sole summary in read-only mode`);
    assert(!runtimeNote.includes("CURRENT DELEGATION: UNAVAILABLE"), `${key}: no unavailable delegation claim in Ask/Plan+Sole`);
  }

  // One authoritative runtime state; legacy duplicate mode sections are gone.
  assert(section.agent_mode === undefined && section.swarm_mode === undefined, `${key}: duplicate mode sections removed`);
  assert(typeof section.tools_catalog === "string" && section.tools_catalog.length > 100, `${key}: tools_catalog preserved`);

  // Mode tool contract: Ask/Plan are strictly read-only for edits/shell; with
  // Swarm they keep delegation tools for read-only research only.
  if (mode === "ask") {
    assert(!active.includes("edit") && !active.includes("write") && !active.includes("bash") && !active.includes("background_process") && !active.includes("plan"), `${key}: Ask hides edit/write/bash/background_process/plan`);
    assert(active.includes("read"), `${key}: Ask keeps read`);
  } else if (mode === "plan") {
    assert(!active.includes("edit") && !active.includes("write") && !active.includes("bash") && !active.includes("background_process") && active.includes("plan"), `${key}: Plan hides edit/write/bash/background_process and enables plan`);
    assert(active.includes("read"), `${key}: Plan keeps read`);
  } else {
    assert(active.includes("edit") && active.includes("write") && active.includes("bash") && active.includes("background_process") && !active.includes("plan"), `${key}: Build enables edit/write/bash/background_process and hides plan`);
  }

  // Delegation tool contract.
  if (mode !== "build" && delegation === "swarm") {
    assert(active.includes("subagent") && active.includes("swarm") && active.includes("swarm_control"), `${key}: Ask/Plan+Swarm exposes subagent/swarm/swarm_control`);
    assert((await blockOf("subagent", { task: "research", role: "Researcher", isolation: "readonly", tools: ["read", "grep"] })) === undefined, `${key}: Ask/Plan+Swarm allows researcher readonly subagent`);
    assert((await blockOf("subagent", { task: "review", role: "REVIEWER" })) === undefined, `${key}: Ask/Plan+Swarm allows reviewer omitted isolation`);
    assert((await blockOf("swarm", { tasks: [{ task: "research", role: "researcher" }] })) === undefined, `${key}: Ask/Plan+Swarm allows read-only swarm task`);
    assert((await blockOf("swarm_control", { action: "status" })) === undefined, `${key}: Ask/Plan+Swarm allows swarm_control`);
    for (const [label, toolName, input] of [
      ["omitted role", "subagent", { task: "research" }],
      ["coder role", "subagent", { task: "edit", role: "coder" }],
      ["tester role", "subagent", { task: "test", role: "tester" }],
      ["role alias", "subagent", { task: "research", role: "explore" }],
      ["shared isolation", "subagent", { task: "research", role: "researcher", isolation: "shared" }],
      ["worktree isolation", "subagent", { task: "edit", role: "reviewer", isolation: "worktree" }],
      ["mutating tool edit", "subagent", { task: "research", role: "researcher", tools: ["read", "edit"] }],
      ["mutating tool bash", "subagent", { task: "research", role: "reviewer", tools: ["bash"] }],
      ["empty tools", "subagent", { task: "research", role: "researcher", tools: [] }],
      ["swarm string shorthand", "swarm", { tasks: ["research"] }],
      ["swarm coder", "swarm", { tasks: [{ task: "edit", role: "coder" }] }],
      ["swarm mixed", "swarm", { tasks: [{ task: "research", role: "researcher" }, { task: "edit", role: "coder" }] }],
      ["swarm worktree", "swarm", { tasks: [{ task: "edit", role: "researcher", isolation: "worktree" }] }],
      ["swarm shared", "swarm", { tasks: [{ task: "edit", role: "reviewer", isolation: "shared" }] }],
      ["swarm mutating tool", "swarm", { tasks: [{ task: "research", role: "researcher", tools: ["write"] }] }],
    ]) {
      const blocked = await blockOf(toolName, input);
      assert(blocked?.block === true, `${key}: rejects ${label} before spawn`);
      assert(/SWARM_READONLY_/.test(blocked.reason || ""), `${key}: ${label} reason uses structured read-only code (${blocked.reason})`);
    }
  } else if (mode !== "build") {
    assert(!active.includes("subagent") && !active.includes("swarm") && !active.includes("swarm_control"), `${key}: Ask/Plan+Sole hides delegation tools`);
    for (const toolName of ["subagent", "swarm", "swarm_control"]) {
      const blocked = await blockOf(toolName, { task: "x", role: "researcher", tasks: [{ task: "x", role: "researcher" }], action: "status", groupId: "g" });
      assert(blocked?.block === true, `${key}: ${toolName} blocked in Ask/Plan+Sole`);
      assert(/Sole Agent mode/i.test(blocked.reason || ""), `${key}: ${toolName} block reason names Sole Agent mode`);
    }
  } else if (delegation === "swarm") {
    assert(active.includes("subagent") && active.includes("swarm") && active.includes("swarm_control"), `${key}: Swarm exposes subagent/swarm/swarm_control`);
    assert((await blockOf("subagent", { task: "x" })) === undefined, `${key}: subagent allowed in Swarm`);
    assert((await blockOf("swarm", { tasks: [{ task: "x" }] })) === undefined, `${key}: swarm allowed in Swarm`);
    assert((await blockOf("swarm_control", { action: "status" })) === undefined, `${key}: swarm_control allowed in Swarm`);
  } else {
    assert(!active.includes("subagent") && !active.includes("swarm") && !active.includes("swarm_control"), `${key}: Sole hides delegation tools from active tools`);
    const subBlock = await blockOf("subagent", { task: "x" });
    const swBlock = await blockOf("swarm", { tasks: [{ task: "x" }] });
    const ctlBlock = await blockOf("swarm_control", { action: "status", groupId: "g" });
    assert(subBlock?.block === true && /Sole Agent mode/i.test(subBlock.reason || ""), `${key}: subagent blocked in Sole`);
    assert(swBlock?.block === true && /Sole Agent mode/i.test(swBlock.reason || ""), `${key}: swarm blocked in Sole`);
    assert(ctlBlock?.block === true && /Sole Agent mode/i.test(ctlBlock.reason || ""), `${key}: swarm_control blocked in Sole`);
  }

  // Mode tool_call guards.
  if (mode !== "build") {
    for (const toolName of ["edit", "write", "bash", "background_process"]) {
      const blocked = await blockOf(toolName, { command: "npm test" });
      assert(blocked?.block === true, `${key}: ${toolName} blocked by plan guard`);
      assert(/strictly read-only/i.test(blocked.reason || ""), `${key}: ${toolName} block names strict read-only`);
      assert(new RegExp(mode === "plan" ? "Plan mode" : "Ask mode", "i").test(blocked.reason || ""), `${key}: ${toolName} block names mode`);
    }
    assert((await blockOf("read", {})) === undefined, `${key}: read allowed in ${mode}`);
  } else {
    assert((await blockOf("edit", {})) === undefined && (await blockOf("write", {})) === undefined, `${key}: Build allows edit/write`);
    assert((await blockOf("bash", { command: "npm test" })) === undefined, `${key}: Build allows bash`);
  }
  if (mode === "plan") {
    assert((await blockOf("plan", {})) === undefined, `${key}: Plan tool allowed in Plan`);
  } else {
    const blockedPlan = await blockOf("plan", {});
    assert(blockedPlan?.block === true && /Plan tool/i.test(blockedPlan.reason || ""), `${key}: plan tool blocked outside Plan`);
  }

  // tools_catalog must match the real active tool set exactly and reflect mode/delegation.
  const catalogNames = [...catalog.matchAll(/^## ([^\s—]+)/gm)].map((m) => m[1]);
  assert(catalog.includes(`Active tool count: ${active.length}.`), `${key}: catalog active count (${active.length})`);
  assert(new Set(catalogNames).size === active.length, `${key}: catalog lists each active tool once (${catalogNames.length} vs ${active.length})`);
  for (const name of active) {
    assert(catalog.includes(`## ${name}`), `${key}: catalog includes active tool ${name}`);
  }
  for (const name of ["plan", "edit", "write", "subagent", "swarm", "swarm_control"]) {
    if (!active.includes(name)) assert(!catalog.includes(`## ${name}\n`) && !catalog.includes(`## ${name} —`), `${key}: catalog excludes inactive ${name}`);
  }
  if ((mode === "build" && delegation === "swarm") || (mode !== "build" && delegation === "swarm")) {
    assert(catalog.includes("## subagent") && catalog.includes("## swarm") && catalog.includes("## swarm_control"), `${key}: Swarm catalog includes delegation tools`);
  } else {
    assert(!catalog.includes("## subagent") && !catalog.includes("## swarm") && !catalog.includes("## swarm_control"), `${key}: catalog excludes delegation tools`);
  }

  combos[key] = {
    active: [...active],
    runtimeState: prompt.match[0],
    catalogCount: active.length,
  };
  if (label) {
    expectedByCombo[key] = active;
  }
}

// Tool baseline survives Ask/Plan/Build and Swarm/Sole cycles without losing edit/write.
const finalPrompt = await promptFor("build", "swarm");
assert(finalPrompt.active.includes("edit") && finalPrompt.active.includes("write"), "cycle: edit/write restored in Build/Swarm");
assert(!finalPrompt.active.includes("plan"), "cycle: plan hidden in Build/Swarm");
assert(finalPrompt.active.includes("subagent") && finalPrompt.active.includes("swarm") && finalPrompt.active.includes("swarm_control"), "cycle: delegation tools preserved with Swarm");
assert((finalPrompt.options.sections.tools_catalog || "").includes("Preliminary result:") && (finalPrompt.options.sections.tools_catalog || "").includes("## swarm_control"), "Swarm tools_catalog documents provisional results and control tool");

// Back to Sole/Build still has normal tools and runtime_state says sole.
await setCombo("build", "sole");
const solePrompt = await promptFor("build", "sole");
assert(solePrompt.active.includes("edit") && solePrompt.active.includes("write"), "Sole/Build keeps edit/write");
assert(!solePrompt.active.includes("subagent") && !solePrompt.active.includes("swarm") && !solePrompt.active.includes("swarm_control"), "Sole/Build hides delegation tools again");
assert(solePrompt.text.includes('delegation="sole"'), "Sole/Build runtime_state sole");
const finalBlock = await blockOf("subagent", { task: "x" });
assert(finalBlock?.block === true, "Sole hook still blocks after cycles");

// Toggle Swarm on while in Ask/Plan and back to Build: delegation tools come back
// for read-only research, and the plan baseline still contains edit/write.
await commands.mode.handler("plan", ctx);
assert(!pi.getActiveTools().includes("subagent") && !pi.getActiveTools().includes("swarm") && !pi.getActiveTools().includes("swarm_control"), "Plan/Sole hides delegation tools");
await commands.swarm.handler("on", ctx);
assert(pi.getActiveTools().includes("subagent") && pi.getActiveTools().includes("swarm") && pi.getActiveTools().includes("swarm_control"), "Swarm on during Plan exposes read-only delegation tools");
assert(pi.getActiveTools().includes("plan") && !pi.getActiveTools().includes("edit") && !pi.getActiveTools().includes("bash"), "Swarm on during Plan keeps plan mode restrictions");
await commands.mode.handler("build", ctx);
assert(pi.getActiveTools().includes("edit") && pi.getActiveTools().includes("write") && pi.getActiveTools().includes("bash"), "Build restores edit/write/bash after Plan+Swarm");
assert(pi.getActiveTools().includes("subagent") && pi.getActiveTools().includes("swarm") && pi.getActiveTools().includes("swarm_control"), "Build restores delegation tools after Plan+Swarm");
await commands.swarm.handler("off", ctx);
assert(!pi.getActiveTools().includes("subagent") && !pi.getActiveTools().includes("swarm") && !pi.getActiveTools().includes("swarm_control"), "Sole off hides delegation tools in Build");

// Persisted plan-mode entries carry the normal tool baseline.
const planEntries = entries.filter((entry) => entry.type === "plan-mode");
assert(planEntries.length > 0, "plan-mode entries persisted");
const lastPlanEntry = planEntries[planEntries.length - 1].data;
assert(Array.isArray(lastPlanEntry.toolsBefore), "toolsBefore persisted");
assert(lastPlanEntry.toolsBefore.includes("edit") && lastPlanEntry.toolsBefore.includes("write"), "toolsBefore keeps normal edit/write");
assert(lastPlanEntry.toolsBefore.includes("subagent") && lastPlanEntry.toolsBefore.includes("swarm") && lastPlanEntry.toolsBefore.includes("swarm_control"), "toolsBefore keeps registered delegation tools for later Swarm restore");

console.log("SWARM_CONTRACT_OK", JSON.stringify({ combos, entries: entries.length }));
