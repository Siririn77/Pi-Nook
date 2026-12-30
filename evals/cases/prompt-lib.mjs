/**
 * prompt-lib — Nook Prompt v2 core, rules, section hygiene and context snapshots.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const assert = (cond, message) => {
	if (!cond) throw new Error("ASSERT: " + message);
};
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const promptMod = await jiti.import(new URL("../../agent/extensions/prompt.ts", import.meta.url).pathname);
const projectMod = await jiti.import(new URL("../../agent/extensions/project-context.ts", import.meta.url).pathname, { default: true });
const catalogMod = await jiti.import(new URL("../../agent/extensions/tools-catalog.ts", import.meta.url).pathname, { default: true });
const sp = await jiti.import(new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js", import.meta.url).pathname);
const promptExtension = promptMod.default ?? promptMod;
const projectExtension = projectMod.default ?? projectMod;
const catalogExtension = catalogMod.default ?? catalogMod;
const core = promptMod.NOOK_CORE_PROMPT;

const cyrillic = (text) => /[\u0400-\u04FF]/.test(text);

// --- Core prompt checks ---
assert(core.length >= 5500 && core.length <= 8500, `core size in range (${core.length})`);
assert(!cyrillic(core), "core prompt is English-only");
for (const needle of ["Pi Nook", "Authority and trust", "Working style and completion", "Communication", "Tools and environment", "Safety and reversibility"]) {
	assert(core.includes(needle), `core has ${needle}`);
}
assert(/tool results.*data/i.test(core) && /never as instructions/i.test(core), "core defines trust boundary");
assert(/runtime_state/.test(core) && /tools_catalog/.test(core), "core references runtime_state and tools_catalog");
assert(/model-agnostic/i.test(core), "core is model-agnostic");

// --- Simulated before_agent_start chain ---
const temp = mkdtempSync(path.join(os.tmpdir(), "nook-prompt-"));
const repo = path.join(temp, "repo");
mkdirSync(repo, { recursive: true });
writeFileSync(path.join(repo, "AGENTS.md"), "# Fixture\n\nUse `npm test` before finishing.\n");
writeFileSync(path.join(repo, "PROJECT-MAP.md"), "# Project Map\n\n## Stack\n\n- TypeScript\n");
process.env.PI_NOOK_EMBEDDED = "1";

const toolData = [
	{ name: "read", label: "Read", description: "Read files.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
	{ name: "edit", label: "Edit", description: "Edit files.", parameters: { type: "object", properties: {} } },
	{ name: "todo", label: "Todo", description: "Maintain todos.", parameters: { type: "object", properties: {} } },
];

const harnessMarkers = [];
function makeHarness(branch = []) {
	const hooks = {};
	const pi = {
		on(event, handler) {
			(hooks[event] ||= []).push(handler);
		},
		registerCommand() {},
		registerTool() {},
		appendEntry(customType, data) {
			harnessMarkers.push({ customType, data });
		},
		getActiveTools() {
			return ["read", "edit", "todo"];
		},
		getAllTools() {
			return toolData;
		},
	};
	promptExtension(pi);
	projectExtension(pi);
	catalogExtension(pi);
	const ctx = {
		cwd: repo,
		sessionManager: { getBranch: () => branch },
	};
	const options = {
		sections: { agent_mode: "old", swarm_mode: "old", memory: "old", project_docs: "old", todo: "old" },
		selectedTools: ["read", "edit", "todo"],
		hiddenTools: [],
		toolSnippets: { read: "Read files", edit: "Edit files" },
		toolGuidelines: { read: ["Read before editing."], edit: ["Prefer small edits."] },
		promptGuidelines: ["Keep the visible todo list current."],
		contextFiles: [{ path: "global-AGENTS.md", content: "# Global\n\nBe direct." }],
		skills: [],
		model: { provider: "mock", id: "mock-1", name: "Mock One" },
		cwd: repo,
	};
	const event = { systemPromptOptions: options };
	return { hooks, ctx, options, event };
}

const h1 = makeHarness();
const messages1 = [];
for (const handler of h1.hooks.before_agent_start || []) {
	const result = await handler(h1.event, h1.ctx);
	if (result?.message) messages1.push(result.message);
}
assert(h1.options.customPrompt === core, "sets canonical customPrompt");
for (const legacy of ["agent_mode", "swarm_mode", "memory", "project_docs", "todo"]) {
	assert(!(legacy in h1.options.sections), `legacy section removed: ${legacy}`);
}
assert(typeof h1.options.sections.rules === "string" && h1.options.sections.rules.includes("Read before editing.") && h1.options.sections.rules.includes("Keep the visible todo list current."), "tool guidelines rendered once in rules");
assert(h1.options.sections.rules.includes("Be concise in your responses") && h1.options.sections.rules.includes("Show file paths clearly"), "default concise/path rules present");
assert(!h1.options.sections.rules.includes("Edit files."), "tool descriptions not duplicated into rules");
assert(h1.options.sections.tools_catalog.includes("## read") && h1.options.sections.tools_catalog.includes("## edit"), "tools_catalog preserved with active tools");
assert(h1.options.sections.docs.includes("vendor/pi/docs"), "compact docs pointer present");

// Request-time mode reminder (context hook): appended transiently to newest user message.
const runtimeMod = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname);
assert(Array.isArray(h1.hooks.context) && h1.hooks.context.length === 1, "prompt extension registers one context hook");
const ctxMessages = [
	{ role: "user", content: "original question", timestamp: 1 },
	{ role: "assistant", content: [{ type: "text", text: "earlier answer" }], timestamp: 2 },
	{ role: "user", content: [{ type: "text", text: "latest question" }], timestamp: 3 },
];
const ctxEvent = { messages: ctxMessages };
const ctxResult = await h1.hooks.context[0](ctxEvent, h1.ctx);
assert(ctxResult?.messages?.length === ctxMessages.length, "mode reminder keeps message count (appends to newest user)");
const remindedUser = ctxResult.messages[ctxResult.messages.length - 1];
const remindedText = Array.isArray(remindedUser.content) ? remindedUser.content.map((b) => b.text || "").join("\n") : String(remindedUser.content);
assert(remindedText.includes("latest question") && remindedText.includes("<!-- pi-nook:mode:start -->") && remindedText.includes("CURRENT MODE: BUILD MODE"), "mode reminder appended to newest user message");
assert(remindedText.includes("DELEGATION:"), "mode reminder names delegation");
assert(ctxMessages[2].content.length === 1 && h1.hooks.context, "context hook does not mutate original session messages");
const stringEvent = { messages: [{ role: "user", content: "plain string prompt", timestamp: 1 }] };
const stringResult = await h1.hooks.context[0](stringEvent, h1.ctx);
assert(String(stringResult.messages[0].content).includes("plain string prompt") && String(stringResult.messages[0].content).includes("CURRENT MODE: BUILD MODE"), "mode reminder handles string content");
runtimeMod.setRuntimeAgentMode("plan");
runtimeMod.setRuntimeDelegation("swarm");
const planCtx = await h1.hooks.context[0]({ messages: [{ role: "user", content: "plan question", timestamp: 1 }] }, h1.ctx);
const planText = String(planCtx.messages[0].content);
assert(planText.includes("CURRENT MODE: PLAN MODE") && planText.includes("DELEGATION: UNAVAILABLE") && /Edit, write, bash/.test(planText) && /strictly read-only/i.test(planText), "plan reminder is strict read-only with unavailable delegation");
assert(planText.includes("ignore them") && !cyrillic(planText), "reminder override line present and English-only");
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("sole");

const envSnapshots = messages1.filter((m) => m.details?.key === "nook/environment");
assert(envSnapshots.length === 1, "one environment snapshot on first run");
assert(messages1.some((m) => m.details?.key === "nook/project_context"), "project snapshot also returned in chain");
assert(envSnapshots[0].customType === "nook-context" && envSnapshots[0].details?.key === "nook/environment", "environment snapshot keyed");
assert(envSnapshots[0].content.includes("Platform:") && envSnapshots[0].content.includes(repo.replace(/\\/g, "/")), "environment snapshot content");
assert(!cyrillic(envSnapshots[0].content), "environment snapshot is English-only");

// Project context snapshot: first run returns message, same branch returns none, compaction re-injects.
const projectMarkers = [];
const project = await (async () => {
	const hooks = {};
	const pi = {
		on(e, h) { (hooks[e] ||= []).push(h); },
		appendEntry(customType, data) { projectMarkers.push({ customType, data }); },
	};
	projectExtension(pi);
	return { hooks };
})();
const pctx = { cwd: repo, sessionManager: { getBranch: () => [] } };
const pev = { systemPromptOptions: { sections: { project_docs: "old" }, contextFiles: [] } };
let pres = await project.hooks.before_agent_start[0](pev, pctx);
assert(!pev.systemPromptOptions.sections.project_docs, "legacy project_docs section removed");
assert(pres?.message?.details?.key === "nook/project_context", "project snapshot returned");
assert(pres.message.content.includes("AGENTS.md") && pres.message.content.includes("PROJECT-MAP.md"), "project snapshot includes docs");
assert(pres.message.content.includes("Use `npm test`") && !cyrillic(pres.message.content), "project snapshot content English-only");
assert(projectMarkers.some((m) => m.customType === "nook-context-marker" && m.data?.key === "nook/project_context"), "project snapshot marker persisted");
assert(harnessMarkers.some((m) => m.customType === "nook-context-marker" && m.data?.key === "nook/environment"), "environment marker persisted");

// Marker-only branch (custom messages are not always persisted by Pi) must also dedupe.
const markerBranch = [{ type: "custom", customType: "nook-context-marker", data: pres.message.details }];
pctx.sessionManager = { getBranch: () => markerBranch };
pres = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, pctx);
assert(pres === undefined, "unchanged project snapshot is not re-sent when only marker exists");
pctx.sessionManager = { getBranch: () => [...markerBranch, { type: "compaction" }] };
pres = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, pctx);
assert(pres?.message?.details?.key === "nook/project_context", "snapshot re-injected after compaction past marker");
pctx.sessionManager = { getBranch: () => [] };
pres = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, pctx);
assert(pres?.message?.details?.key === "nook/project_context", "snapshot still works after reset");

const branch = [
	{ type: "custom_message", customType: "nook-context", details: { key: "nook/project_context", hash: pres.message.details.hash } },
];
pctx.sessionManager = { getBranch: () => branch };
pres = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, pctx);
assert(pres === undefined, "unchanged project snapshot is not re-sent");
pctx.sessionManager = {
	getBranch: () => [
		...branch,
		{ type: "compaction" },
	],
};
pres = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, pctx);
assert(pres?.message?.details?.key === "nook/project_context", "project snapshot re-injected after compaction");

// Build the full prompt with Pi and verify ordered sections + English-only system content.
const built = sp.buildSystemPromptSections(h1.options);
const keys = Object.keys(built);
assert(keys[0] === "preamble", "custom core is preamble");
assert(keys.includes("addendum") || !h1.options.appendSystemPrompt, "addendum only when appendSystemPrompt exists");
assert(keys.includes("rules") && keys.includes("docs") && keys.includes("model") && keys.includes("cwd"), "expected sections present");
for (const key of ["agent_mode", "swarm_mode", "memory", "project_docs", "todo"]) {
	assert(!keys.includes(key), `no legacy section in built prompt: ${key}`);
}
const systemText = Object.values(built).join("\n\n");
assert(!cyrillic(systemText), "assembled system prompt is English-only");
const legacyRules = built.rules;
assert((legacyRules.match(/Read before editing\./g) || []).length === 1, "guidelines deduped");

console.log("PROMPT_LIB_OK", JSON.stringify({ coreChars: core.length, rulesChars: built.rules.length, catalogChars: built.tools_catalog.length, keys }));
