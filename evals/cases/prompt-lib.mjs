/**
 * prompt-lib — Nook Prompt v2 core, rules, section hygiene and context snapshots.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
assert(core.includes("YOU MUST USE THE SWARM TOOLS") && core.includes("Delegation rule (Swarm only)") && core.includes("Sole only for pure chat / tiny no-tool answers"), "core has conditional MUST-Swarm rule with tiny exception");
assert(core.includes("In Ask/Plan with Swarm, delegation is optional and read-only research only") && core.includes("In Sole or when delegation is unavailable, stay solo as instructed."), "core documents Ask/Plan read-only Swarm and Sole boundaries");
const hostSystem = promptMod.describeHostSystem();
assert(core.includes(`- Host system: ${hostSystem}.`), "core always includes the host system summary");
assert(core.includes("Match paths, shell syntax, commands, line endings and sandbox behavior to this OS"), "core instructs matching host OS behavior");
assert(promptMod.describeHostSystem("linux", "6.1.0", "x64") === "Linux (linux 6.1.0, x64)", "host system maps Linux");
assert(promptMod.describeHostSystem("darwin", "24.0.0", "arm64") === "macOS (darwin 24.0.0, arm64)", "host system maps macOS");
assert(promptMod.describeHostSystem("win32", "10.0.26100", "x64") === "Windows (win32 10.0.26100, x64)", "host system maps Windows");
assert(promptMod.describeHostSystem("freebsd", "14.0", "amd64") === "freebsd (freebsd 14.0, amd64)", "host system keeps unknown platforms readable");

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

// Persisted turn-start runtime state snapshot (no ephemeral context mutation).
const runtimeMod = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname);
assert(!h1.hooks.context || h1.hooks.context.length === 0, "prompt extension does not register an ephemeral context hook");
const runtimeSnapshots = messages1.filter((m) => m.details?.key === "nook/runtime_state");
assert(runtimeSnapshots.length === 1, "one runtime_state snapshot returned on first run");
assert(runtimeSnapshots[0].customType === "nook-context" && runtimeSnapshots[0].display === false, "runtime snapshot is a persisted nook-context custom message");
const runtimeText = runtimeSnapshots[0].content;
assert(runtimeText.includes("<!-- pi-nook:context:nook/runtime_state:start -->") && runtimeText.includes("<!-- pi-nook:mode:start -->"), "runtime snapshot carries context and mode markers");
assert(/captured at turn start/i.test(runtimeText) && /live `<runtime_state>` in the system prompt is authoritative if they disagree/i.test(runtimeText), "runtime snapshot names turn-start capture and system authority");
assert(runtimeText.includes("CURRENT MODE: BUILD MODE") && runtimeText.includes("DELEGATION:"), "runtime snapshot names mode and delegation");
assert(!cyrillic(runtimeText), "runtime snapshot is English-only");
assert(harnessMarkers.some((m) => m.customType === "nook-context-marker" && m.data?.key === "nook/runtime_state"), "runtime snapshot marker persisted");

runtimeMod.setRuntimeAgentMode("plan");
runtimeMod.setRuntimeDelegation("swarm");
const planText = runtimeMod.renderLiveModeReminder();
assert(planText.includes("CURRENT MODE: PLAN MODE") && planText.includes("CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan)") && /role researcher or reviewer/.test(planText) && /Edit, write, bash/.test(planText) && /strictly read-only/i.test(planText), "plan reminder is strict read-only with read-only research delegation");
assert(!planText.includes("CURRENT DELEGATION: UNAVAILABLE") && /rejected before spawn/.test(planText), "plan reminder documents pre-spawn rejection instead of unavailable");
runtimeMod.setRuntimeDelegation("sole");
const planSoleText = runtimeMod.renderLiveModeReminder();
assert(planSoleText.includes("CURRENT MODE: PLAN MODE") && planSoleText.includes("CURRENT DELEGATION: SOLE AGENT") && !planSoleText.includes("SWARM MODE"), "plan+sole reminder keeps delegation disabled");
assert(planText.includes("ignore them") && !cyrillic(planText), "reminder override line present and English-only");
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("swarm");
const swarmText = runtimeMod.renderLiveModeReminder();
assert(swarmText.includes("CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS."), "swarm snapshot uses MUST delegation wording");
assert(swarmText.includes("MANDATORY FIRST ACTION RULE: call subagent or swarm before any substantive tool call; only todo and memory may run first."), "swarm snapshot states mandatory first-action rule");
assert(swarmText.includes("Sole only for pure chat / tiny no-tool answers.") && !cyrillic(swarmText), "swarm snapshot keeps tiny exception and English-only");
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("sole");

const envSnapshots = messages1.filter((m) => m.details?.key === "nook/environment");
assert(envSnapshots.length === 1, "one environment snapshot on first run");
assert(messages1.some((m) => m.details?.key === "nook/project_context"), "project snapshot also returned in chain");
assert(envSnapshots[0].customType === "nook-context" && envSnapshots[0].details?.key === "nook/environment", "environment snapshot keyed");
assert(envSnapshots[0].content.includes("Platform:") && envSnapshots[0].content.includes(hostSystem) && envSnapshots[0].content.includes(repo.replace(/\\/g, "/")), "environment snapshot content includes host system");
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

// Compaction projection keeps entries from firstKeptEntryId through the compaction
// entry; snapshots inside that kept range must dedupe instead of being re-injected.
const fixtureHash = pres.message.details.hash;
const keptSnapshotEntry = {
	type: "custom_message",
	customType: "nook-context",
	details: { key: "nook/project_context", hash: fixtureHash },
};
const keptMarkerEntry = {
	type: "custom",
	customType: "nook-context-marker",
	data: { key: "nook/project_context", hash: fixtureHash },
};
pctx.sessionManager = {
	getBranch: () => [
		{ type: "message", id: "u1", message: { role: "user", content: "hi" } },
		keptSnapshotEntry,
		{ type: "message", id: "a1", message: { role: "assistant", content: "ok" } },
		{ type: "compaction", id: "c1", firstKeptEntryId: "u1", summary: "s" },
		{ type: "message", id: "u2", message: { role: "user", content: "next" } },
	],
};
pres = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, pctx);
assert(pres === undefined, "snapshot inside compaction kept range dedupes (custom_message)");
pctx.sessionManager = {
	getBranch: () => [
		{ type: "message", id: "u1", message: { role: "user", content: "hi" } },
		keptMarkerEntry,
		{ type: "compaction", id: "c1", firstKeptEntryId: "u1", summary: "s" },
	],
};
pres = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, pctx);
assert(pres === undefined, "snapshot inside compaction kept range dedupes (marker)");
// A snapshot before firstKeptEntryId was summarized away and must be re-injected.
pctx.sessionManager = {
	getBranch: () => [
		{ type: "message", id: "u0", message: { role: "user", content: "old" } },
		keptSnapshotEntry,
		{ type: "message", id: "a0", message: { role: "assistant", content: "old answer" } },
		{ type: "message", id: "u1", message: { role: "user", content: "kept" } },
		{ type: "compaction", id: "c1", firstKeptEntryId: "u1", summary: "s" },
	],
};
pres = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, pctx);
assert(pres?.message?.details?.key === "nook/project_context", "snapshot before compaction kept range re-injects");
assert(pres.message.details.hash === fixtureHash, "re-injected snapshot keeps the same content hash");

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

// A -> B -> A must re-inject A: compare against the newest snapshot, not any older one.
const cycleA = "# Project A\n";
const cycleB = "# Project B\n";
const cycleCtx = { cwd: repo, sessionManager: { getBranch: () => [] } };
writeFileSync(path.join(repo, "AGENTS.md"), cycleA);
let cycleRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, cycleCtx);
const hashA = cycleRes?.message?.details?.hash;
assert(typeof hashA === "string", "project cycle: initial snapshot A returned");
const cycleBranch = [{ type: "custom_message", customType: "nook-context", details: { key: "nook/project_context", hash: hashA } }];
cycleCtx.sessionManager = { getBranch: () => cycleBranch };
writeFileSync(path.join(repo, "AGENTS.md"), cycleB);
cycleRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, cycleCtx);
const hashB = cycleRes?.message?.details?.hash;
assert(typeof hashB === "string" && hashB !== hashA, "project cycle: snapshot B returned");
cycleBranch.push({ type: "custom_message", customType: "nook-context", details: { key: "nook/project_context", hash: hashB } });
writeFileSync(path.join(repo, "AGENTS.md"), cycleA);
cycleRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, cycleCtx);
assert(cycleRes?.message?.details?.hash === hashA, "project cycle: returning to A re-injects a fresh snapshot");
writeFileSync(path.join(repo, "AGENTS.md"), "# Fixture\n\nUse `npm test` before finishing.\n");

// Project docs removal: an active docs snapshot must be superseded by a non-empty tombstone.
const tombRepo = path.join(temp, "tomb");
mkdirSync(tombRepo, { recursive: true });
writeFileSync(path.join(tombRepo, "AGENTS.md"), "# Tomb fixture\n\nFollow tomb rules.\n");
const tombCtx = { cwd: tombRepo, sessionManager: { getBranch: () => [] } };
let tombRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, tombCtx);
assert(tombRes?.message?.details?.key === "nook/project_context", "tombstone: initial docs snapshot returned");
const tombDocsHash = tombRes.message.details.hash;
const tombBranch = [{ type: "custom_message", customType: "nook-context", details: tombRes.message.details }];
tombCtx.sessionManager = { getBranch: () => tombBranch };
rmSync(path.join(tombRepo, "AGENTS.md"));
tombRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, tombCtx);
assert(tombRes?.message?.details?.key === "nook/project_context", "tombstone snapshot emitted when project docs are removed");
assert(
	typeof tombRes.message.details.hash === "string" && tombRes.message.details.hash !== tombDocsHash,
	"tombstone hash differs from docs snapshot",
);
assert(
	tombRes.message.content.includes("<!-- pi-nook:context:nook/project_context:start -->") &&
		/no local project docs/i.test(tombRes.message.content) &&
		/removed|absent|missing/i.test(tombRes.message.content) &&
		!cyrillic(tombRes.message.content),
	"tombstone says local project docs are absent/removed and is English-only",
);
const tombTombstoneDetails = tombRes.message.details;
tombBranch.push({ type: "custom_message", customType: "nook-context", details: tombTombstoneDetails });
tombCtx.sessionManager = { getBranch: () => tombBranch };
tombRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, tombCtx);
assert(tombRes === undefined, "tombstone snapshot dedupes on the next turn");
// Kept-range compaction still has the docs snapshot active, so the tombstone is required.
tombCtx.sessionManager = {
	getBranch: () => [
		{ type: "message", id: "u1", message: { role: "user", content: "hi" } },
		{ type: "custom_message", customType: "nook-context", details: { key: "nook/project_context", hash: tombDocsHash } },
		{ type: "compaction", id: "c1", firstKeptEntryId: "u1", summary: "s" },
	],
};
tombRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, tombCtx);
assert(
	tombRes?.message?.details?.hash === tombTombstoneDetails.hash && /no local project docs/i.test(tombRes.message.content),
	"tombstone supersedes an old docs snapshot kept by compaction",
);
// Marker-only persisted docs snapshot also receives a tombstone.
tombCtx.sessionManager = {
	getBranch: () => [{ type: "custom", customType: "nook-context-marker", data: { key: "nook/project_context", hash: tombDocsHash } }],
};
tombRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, tombCtx);
assert(tombRes?.message?.details?.hash === tombTombstoneDetails.hash, "tombstone supersedes a marker-only docs snapshot");
// Fresh empty workspace with no active snapshot stays quiet.
const emptyRepo = path.join(temp, "empty");
mkdirSync(emptyRepo, { recursive: true });
tombRes = await project.hooks.before_agent_start[0](
	{ systemPromptOptions: { sections: {}, contextFiles: [] } },
	{ cwd: emptyRepo, sessionManager: { getBranch: () => [] } },
);
assert(tombRes === undefined, "no tombstone when no previous project docs snapshot exists");
// Restoring docs after the tombstone re-injects the fresh docs snapshot.
writeFileSync(path.join(tombRepo, "AGENTS.md"), "# Tomb fixture\n\nFollow tomb rules.\n");
tombCtx.sessionManager = {
	getBranch: () => [
		{ type: "custom_message", customType: "nook-context", details: { key: "nook/project_context", hash: tombDocsHash } },
		{ type: "custom_message", customType: "nook-context", details: tombTombstoneDetails },
	],
};
tombRes = await project.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {}, contextFiles: [] } }, tombCtx);
assert(tombRes?.message?.details?.hash === tombDocsHash, "restored project docs supersede the tombstone");

// Cache-prefix stability: persisted turn-start snapshot; no ephemeral mutation across turns/tool rounds.
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("sole");
const cacheBranch = [];
const cacheHooks = {};
const cacheMarkers = [];
const cachePi = {
	on(event, handler) { (cacheHooks[event] ||= []).push(handler); },
	registerCommand() {},
	registerTool() {},
	appendEntry(customType, data) {
		cacheMarkers.push({ customType, data });
		cacheBranch.push({ type: "custom", customType, data });
	},
	getActiveTools() { return ["read", "edit", "todo"]; },
	getAllTools() { return toolData; },
};
promptExtension(cachePi);
projectExtension(cachePi);
catalogExtension(cachePi);
const cacheCtx = { cwd: repo, sessionManager: { getBranch: () => cacheBranch } };
const sent = [];
const clone = (value) => JSON.parse(JSON.stringify(value));
async function runTurn(promptText, turnIndex) {
	const options = { sections: {}, selectedTools: ["read", "edit", "todo"], hiddenTools: [], toolSnippets: {}, toolGuidelines: {}, promptGuidelines: [], contextFiles: [], skills: [] };
	const event = { systemPromptOptions: options, messageType: "user", prompt: promptText };
	const collected = [];
	for (const handler of cacheHooks.before_agent_start || []) {
		const result = await handler(event, cacheCtx);
		if (result?.message) collected.push(result.message);
	}
	const userMessage = { role: "user", content: [{ type: "text", text: promptText }], timestamp: turnIndex * 100 };
	sent.push(userMessage);
	cacheBranch.push({ type: "message", message: userMessage });
	collected.forEach((msg, index) => {
		const custom = { role: "custom", customType: msg.customType, content: msg.content, display: msg.display, details: msg.details, timestamp: turnIndex * 100 + index + 1 };
		sent.push(custom);
		cacheBranch.push({ type: "custom_message", customType: msg.customType, content: msg.content, display: msg.display, details: msg.details });
	});
	return collected;
}
const runtimeOf = (messages) => messages.filter((m) => m.details?.key === "nook/runtime_state");

const turn1 = await runTurn("first question", 1);
const turn1Runtime = runtimeOf(turn1);
assert(turn1Runtime.length === 1, "turn 1 appends one runtime snapshot");
assert(turn1Runtime[0].content.includes("CURRENT DELEGATION: SOLE AGENT") && /subagent\/swarm\/swarm_control are OFF/.test(turn1Runtime[0].content), "turn 1 snapshot reflects Sole");
const turn1UserIndex = sent.findIndex((m) => m.role === "user" && m.content?.[0]?.text === "first question");
const turn1RuntimeIndex = sent.findIndex((m) => m.details?.key === "nook/runtime_state");
assert(turn1RuntimeIndex > turn1UserIndex && sent[turn1RuntimeIndex].role === "custom", "snapshot follows the user prompt as a persisted custom message");
const prefixAfterTurn1 = clone(sent);
// Tool-loop rounds: assistant tool call + tool result + final reply; no before_agent_start/context runs.
sent.push({ role: "assistant", content: [{ type: "tool_use", id: "call-1", name: "todo", input: {} }], timestamp: 150 });
sent.push({ role: "toolResult", toolCallId: "call-1", content: [{ type: "tool_result", content: "ok" }], timestamp: 151 });
sent.push({ role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 152 });
assert(JSON.stringify(sent.slice(0, prefixAfterTurn1.length)) === JSON.stringify(prefixAfterTurn1), "tool-loop rounds leave earlier messages byte-identical");
assert(runtimeOf(sent).length === 1, "tool-loop rounds do not append extra runtime snapshots");
assert(!cacheHooks.context || cacheHooks.context.length === 0, "no context hook mutates messages per LLM call");

const prefixBeforeTurn2 = clone(sent);
runtimeMod.setRuntimeDelegation("swarm");
const turn2 = await runTurn("second question", 2);
const turn2Runtime = runtimeOf(turn2);
assert(turn2Runtime.length === 1, "turn 2 appends exactly one new runtime snapshot on delegation switch");
assert(turn2Runtime[0].content.includes("CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS."), "turn 2 snapshot reflects mandatory Swarm");
assert(JSON.stringify(sent.slice(0, prefixBeforeTurn2.length)) === JSON.stringify(prefixBeforeTurn2), "second user turn keeps earlier messages byte-identical");
const turn2User = sent[prefixBeforeTurn2.length];
assert(turn2User.role === "user" && JSON.stringify(turn2User.content) === JSON.stringify([{ type: "text", text: "second question" }]), "newest user message is not mutated with a reminder");
assert(runtimeOf(sent).length === 2, "one runtime snapshot per state-changing turn");

const beforeTurn3 = clone(sent);
const turn3 = await runTurn("third question", 3);
assert(runtimeOf(turn3).length === 0, "unchanged runtime snapshot is not duplicated on the next turn");
assert(JSON.stringify(sent.slice(0, beforeTurn3.length)) === JSON.stringify(beforeTurn3), "unchanged turn keeps previous messages byte-identical");

cacheBranch.push({ type: "compaction" });
const turn4 = await runTurn("after compaction", 4);
assert(runtimeOf(turn4).length === 1 && runtimeOf(turn4)[0].content.includes("SWARM MODE"), "runtime snapshot re-injected after compaction");
cacheBranch.push({ type: "branch_summary" });
const turn5 = await runTurn("after branch summary", 5);
assert(runtimeOf(turn5).length === 1, "runtime snapshot re-injected after branch summary");

// Cycling back to a state seen earlier in the same branch must still re-inject
// a new snapshot: the latest snapshot is what matters for runtime state.
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("sole");
const cycleBuild1 = await runTurn("cycle build 1", 6);
assert(runtimeOf(cycleBuild1).length === 1 && runtimeOf(cycleBuild1)[0].content.includes("BUILD MODE"), "cycle: build snapshot injected");
runtimeMod.setRuntimeAgentMode("ask");
const cycleAsk = await runTurn("cycle ask", 7);
assert(runtimeOf(cycleAsk).length === 1 && runtimeOf(cycleAsk)[0].content.includes("ASK MODE"), "cycle: ask snapshot injected");
runtimeMod.setRuntimeAgentMode("plan");
const cyclePlan = await runTurn("cycle plan", 8);
assert(runtimeOf(cyclePlan).length === 1 && runtimeOf(cyclePlan)[0].content.includes("PLAN MODE"), "cycle: plan snapshot injected");
runtimeMod.setRuntimeAgentMode("build");
const cycleBuild2 = await runTurn("cycle build 2", 9);
assert(runtimeOf(cycleBuild2).length === 1 && runtimeOf(cycleBuild2)[0].content.includes("BUILD MODE"), "cycle: returning to an earlier state re-injects a fresh snapshot");
const cycleLatest = sent.filter((m) => m.details?.key === "nook/runtime_state");
assert(cycleLatest[cycleLatest.length - 1].content.includes("BUILD MODE"), "cycle: latest persisted snapshot matches live state");
const cycleUnchanged = await runTurn("cycle unchanged", 10);
assert(runtimeOf(cycleUnchanged).length === 0, "cycle: unchanged state after cycling is not duplicated");
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("sole");

// --- Shared single getBranch pass per turn across snapshot handlers ---
const sharedBranch = [];
let sharedLeafId = null;
let sharedSeq = 0;
let sharedBranchCalls = 0;
const sharedSm = {
	getBranch() {
		sharedBranchCalls += 1;
		return sharedBranch.slice();
	},
	getLeafId() {
		return sharedLeafId;
	},
	getEntryCount() {
		return sharedBranch.length;
	},
};
function sharedAppend(entry) {
	sharedSeq += 1;
	const item = { id: `s${sharedSeq}`, parentId: sharedLeafId, ...entry };
	sharedBranch.push(item);
	sharedLeafId = item.id;
	return item;
}
const sharedHooks = {};
const sharedPi = {
	on(event, handler) { (sharedHooks[event] ||= []).push(handler); },
	registerCommand() {},
	registerTool() {},
	appendEntry(customType, data) {
		sharedAppend({ type: "custom", customType, data });
	},
	getActiveTools() { return ["read", "edit", "todo"]; },
	getAllTools() { return toolData; },
};
promptExtension(sharedPi);
projectExtension(sharedPi);
const sharedCtx = { cwd: repo, sessionManager: sharedSm };
async function sharedTurn(promptText) {
	sharedBranchCalls = 0;
	const options = { sections: {}, selectedTools: ["read", "edit", "todo"], hiddenTools: [], toolSnippets: {}, toolGuidelines: {}, promptGuidelines: [], contextFiles: [], skills: [] };
	const event = { systemPromptOptions: options, messageType: "user", prompt: promptText };
	const messages = [];
	for (const handler of sharedHooks.before_agent_start || []) {
		const result = await handler(event, sharedCtx);
		if (result?.message) messages.push(result.message);
	}
	for (const message of messages) {
		sharedAppend({ type: "custom_message", customType: message.customType, content: message.content, display: message.display, details: message.details });
	}
	return { messages, branchCalls: sharedBranchCalls };
}
const sharedTurn1 = await sharedTurn("shared turn 1");
assert(sharedTurn1.messages.some((m) => m.details?.key === "nook/environment"), "shared branch: environment snapshot on first turn");
assert(sharedTurn1.messages.some((m) => m.details?.key === "nook/runtime_state"), "shared branch: runtime snapshot on first turn");
assert(sharedTurn1.messages.some((m) => m.details?.key === "nook/project_context"), "shared branch: project snapshot on first turn");
assert(sharedTurn1.branchCalls === 1, `shared branch: one getBranch pass for all snapshot handlers (${sharedTurn1.branchCalls})`);
sharedAppend({ type: "message", message: { role: "user", content: "shared turn 1" } });
const sharedTurn2 = await sharedTurn("shared turn 2");
assert(sharedTurn2.messages.length === 0, "shared branch: unchanged snapshots dedupe on next turn");
assert(sharedTurn2.branchCalls === 1, `shared branch: dedupe turn still uses one getBranch pass (${sharedTurn2.branchCalls})`);
sharedAppend({ type: "message", message: { role: "user", content: "shared turn 2" } });
runtimeMod.setRuntimeDelegation("swarm");
const sharedTurn3 = await sharedTurn("shared turn 3");
assert(sharedTurn3.messages.length === 1 && sharedTurn3.messages[0].details?.key === "nook/runtime_state", "shared branch: only changed runtime snapshot re-injected");
assert(sharedTurn3.branchCalls === 1, `shared branch: state change turn uses one getBranch pass (${sharedTurn3.branchCalls})`);
assert(sharedTurn3.messages[0].content.includes("SWARM MODE"), "shared branch: changed runtime snapshot reflects Swarm");
runtimeMod.setRuntimeDelegation("sole");
sharedAppend({ type: "message", message: { role: "user", content: "shared turn 3" } });

// A -> B -> A must re-inject A through the shared branch cache too.
writeFileSync(path.join(repo, "AGENTS.md"), cycleA);
const sharedA1 = await sharedTurn("shared A1");
const sharedA1Project = sharedA1.messages.find((m) => m.details?.key === "nook/project_context");
assert(typeof sharedA1Project?.details?.hash === "string", "shared cycle: initial snapshot A returned");
sharedAppend({ type: "message", message: { role: "user", content: "shared A1" } });
writeFileSync(path.join(repo, "AGENTS.md"), cycleB);
const sharedB = await sharedTurn("shared B");
const sharedBProject = sharedB.messages.find((m) => m.details?.key === "nook/project_context");
assert(typeof sharedBProject?.details?.hash === "string" && sharedBProject.details.hash !== sharedA1Project.details.hash, "shared cycle: snapshot B returned");
sharedAppend({ type: "message", message: { role: "user", content: "shared B" } });
writeFileSync(path.join(repo, "AGENTS.md"), cycleA);
const sharedA2 = await sharedTurn("shared A2");
const sharedA2Project = sharedA2.messages.find((m) => m.details?.key === "nook/project_context");
assert(sharedA2Project?.details?.hash === sharedA1Project.details.hash, "shared cycle: returning to A re-injects a fresh snapshot");
assert(sharedA2.branchCalls === 1, `shared cycle: A->B->A turn still uses one getBranch pass (${sharedA2.branchCalls})`);
writeFileSync(path.join(repo, "AGENTS.md"), "# Fixture\n\nUse `npm test` before finishing.\n");

// Marker persistence failure must not corrupt the shared branch cache.
let failureBranchCalls = 0;
const failureBranch = [];
let failureLeafId = null;
const failureSm = {
	getBranch() {
		failureBranchCalls += 1;
		return failureBranch.slice();
	},
	getLeafId() {
		return failureLeafId;
	},
	getEntryCount() {
		return failureBranch.length;
	},
};
const failureHooks = {};
const failurePi = {
	on(event, handler) { (failureHooks[event] ||= []).push(handler); },
	registerCommand() {},
	registerTool() {},
	appendEntry() {
		throw new Error("marker failed");
	},
	getActiveTools() { return ["read", "edit", "todo"]; },
	getAllTools() { return toolData; },
};
promptExtension(failurePi);
projectExtension(failurePi);
const failureMessages = [];
for (const handler of failureHooks.before_agent_start || []) {
	const result = await handler({ systemPromptOptions: { sections: {}, selectedTools: ["read", "edit", "todo"], hiddenTools: [], toolGuidelines: {}, promptGuidelines: [], contextFiles: [] } }, { cwd: repo, sessionManager: failureSm });
	if (result?.message) failureMessages.push(result.message);
}
assert(failureMessages.some((m) => m.details?.key === "nook/environment") && failureMessages.some((m) => m.details?.key === "nook/runtime_state") && failureMessages.some((m) => m.details?.key === "nook/project_context"), "marker failure: snapshots still returned");
assert(failureBranchCalls === 1, `marker failure: failed marker append keeps a single getBranch pass (${failureBranchCalls})`);

// --- Mode-aware tool guidelines (memory/browser/swarm) in Ask/Plan vs Build ---
const agentFixtureDir = path.join(temp, "agent-fixture");
mkdirSync(path.join(agentFixtureDir, "memory"), { recursive: true });
writeFileSync(path.join(agentFixtureDir, "memory", "soul.md"), "# Soul\n\nFixture soul.\n");
writeFileSync(path.join(agentFixtureDir, "memory", "01-user.md"), "# User\n\nFixture user.\n");
process.env.PI_CODING_AGENT_DIR = agentFixtureDir;
process.env.PI_NOOK_BROWSER_URL = "http://127.0.0.1:9";
process.env.PI_NOOK_BROWSER_TOKEN = "fixture-token";
process.env.PI_NOOK_SWARM_URL = "http://127.0.0.1:9";
process.env.PI_NOOK_SWARM_TOKEN = "fixture-token";
const memoryMod = await jiti.import(new URL("../../agent/extensions/memory.ts", import.meta.url).pathname);
const browserMod = await jiti.import(new URL("../../agent/extensions/browser.ts", import.meta.url).pathname);
const swarmMod = await jiti.import(new URL("../../agent/extensions/swarm.ts", import.meta.url).pathname);
function toolRecorder() {
	const hooks = {};
	const tools = {};
	const pi = {
		on(event, handler) {
			(hooks[event] ||= []).push(handler);
		},
		registerTool(def) {
			tools[def.name] = def;
		},
		registerCommand() {},
		registerShortcut() {},
		appendEntry() {},
		getActiveTools() {
			return [];
		},
		setActiveTools() {},
		getAllTools() {
			return Object.values(tools).map((tool) => ({ name: tool.name }));
		},
		sendUserMessage() {},
	};
	return { pi, hooks, tools };
}
const memRec = toolRecorder();
(memoryMod.default ?? memoryMod)(memRec.pi);
const browserRec = toolRecorder();
(browserMod.default ?? browserMod)(browserRec.pi);
const swarmRec = toolRecorder();
(swarmMod.default ?? swarmMod)(swarmRec.pi);

const readOnlyTools = [
	"read",
	"todo",
	"memory",
	"browser_search",
	"browser_snapshot",
	"browser_console",
	"browser_extract",
	"browser_screenshot",
	"browser_network",
	"subagent",
	"swarm",
	"swarm_control",
];
const toolGuidelines = {
	read: ["Read before editing."],
	memory: memRec.tools.memory?.promptGuidelines || [],
	browser_search: browserRec.tools.browser_search?.promptGuidelines || [],
	browser_snapshot: browserRec.tools.browser_snapshot?.promptGuidelines || [],
	browser_console: browserRec.tools.browser_console?.promptGuidelines || [],
	browser_extract: browserRec.tools.browser_extract?.promptGuidelines || [],
	browser_screenshot: browserRec.tools.browser_screenshot?.promptGuidelines || [],
	browser_network: browserRec.tools.browser_network?.promptGuidelines || [],
	subagent: swarmRec.tools.subagent?.promptGuidelines || [],
	swarm: swarmRec.tools.swarm?.promptGuidelines || [],
	swarm_control: swarmRec.tools.swarm_control?.promptGuidelines || [],
};
async function renderRulesForMode(mode) {
	runtimeMod.setRuntimeAgentMode(mode);
	const hooks = {};
	const pi = {
		on(event, handler) {
			(hooks[event] ||= []).push(handler);
		},
		registerCommand() {},
		registerTool() {},
		appendEntry() {},
		getActiveTools() {
			return readOnlyTools;
		},
		getAllTools() {
			return readOnlyTools.map((name) => ({ name }));
		},
	};
	promptExtension(pi);
	const options = {
		sections: {},
		selectedTools: readOnlyTools,
		hiddenTools: ["edit", "write", "bash", "browser_open", "browser_click", "browser_type", "browser_tabs"],
		toolGuidelines,
		promptGuidelines: ["Keep the visible todo list current."],
		contextFiles: [],
		skills: [],
		model: { provider: "mock", id: "mock-1", name: "Mock One" },
		cwd: repo,
	};
	const event = { systemPromptOptions: options };
	for (const handler of hooks.before_agent_start || []) {
		await handler(event, { cwd: repo, sessionManager: { getBranch: () => [] } });
	}
	return options.sections.rules || "";
}
const askRules = await renderRulesForMode("ask");
const planRules = await renderRulesForMode("plan");
for (const [label, rules] of [
	["ask", askRules],
	["plan", planRules],
]) {
	assert(/memory list.*memory get.*memory search.*memory read/i.test(rules), `${label}: rules describe read-only memory actions`);
	assert(!/\bmemory\s+(add|update|delete|write)\b/i.test(rules), `${label}: rules do not instruct memory mutations`);
	assert(!/memory write file=/i.test(rules), `${label}: rules do not instruct memory write soul.md`);
	assert(/browser_search/.test(rules) && /browser_snapshot/.test(rules) && /browser_console/.test(rules), `${label}: rules keep read-only browser tool guidance`);
	assert(!/\bbrowser_(open|navigate|click|type|press|scroll|wait|tabs|back|forward|reload)\b/i.test(rules), `${label}: rules do not direct hidden browser tools`);
	assert(!/YOU MUST USE THE SWARM TOOLS|MANDATORY FIRST ACTION RULE|delegation is MANDATORY/i.test(rules), `${label}: rules have no unqualified Build-mandatory Swarm wording`);
	assert(/optional read-only research/i.test(rules) && /role researcher or reviewer/.test(rules), `${label}: rules describe optional read-only research delegation`);
}

runtimeMod.setRuntimeAgentMode("ask");
const memoryAskEvent = { systemPromptOptions: { sections: { memory: "old" } } };
const memoryAskMsg = (await memRec.hooks.before_agent_start[0](memoryAskEvent, { cwd: repo, sessionManager: { getBranch: () => [] } }))?.message;
assert(memoryAskMsg?.details?.key === "nook/memory_context", "ask: memory context snapshot emitted");
const memoryAskContext = memoryAskMsg.content;
assert(/read-only in Ask\/Plan/i.test(memoryAskContext) && /memory list/.test(memoryAskContext) && /memory get/.test(memoryAskContext) && /memory search/.test(memoryAskContext) && /memory read/.test(memoryAskContext), "ask: memory context describes read-only actions");
assert(!/\bmemory\s+(add|update|delete|write)\b/i.test(memoryAskContext), "ask: memory context has no mutation instructions");
assert(!/memory write file=/i.test(memoryAskContext), "ask: memory context has no soul write instruction");

runtimeMod.setRuntimeAgentMode("build");
const buildRules = await renderRulesForMode("build");
assert(/\bmemory add\b/.test(buildRules) && /\bmemory update\b/.test(buildRules) && /\bmemory delete\b/.test(buildRules), "build: memory mutation guidance preserved");
assert(/\bbrowser_open\b/.test(buildRules) && /\bbrowser_click\b/.test(buildRules) && /\bbrowser_type\b/.test(buildRules), "build: browser navigation/interaction guidance preserved");
assert(buildRules.includes("YOU MUST USE THE SWARM TOOLS") && buildRules.includes("MANDATORY FIRST ACTION RULE"), "build: mandatory Swarm guidance preserved");
const memoryBuildMsg = (await memRec.hooks.before_agent_start[0]({ systemPromptOptions: { sections: {} } }, { cwd: repo, sessionManager: { getBranch: () => [] } }))?.message;
assert(memoryBuildMsg?.details?.key === "nook/memory_context" && /memory add/.test(memoryBuildMsg.content) && /memory write/.test(memoryBuildMsg.content), "build: memory context keeps curation wording");

// Registered tool metadata is mode-safe/conditional even when rendered verbatim in tools_catalog.
assert(/mutating curation actions are available only in Build mode \(Ask\/Plan are read-only\)/i.test(memRec.tools.memory.description), "memory tool description marks mutations as Build-only");
assert(/use list\/get\/search to read facts and read to read protected docs/i.test(memRec.tools.memory.description) && !/memory (add|update|delete|write)/i.test(memRec.tools.memory.description), "memory tool description leads with read-only actions and does not name mutating actions");
assert(memRec.tools.memory.promptGuidelines.some((g) => g.includes("memory add") && g.includes("Ask/Plan memory is read-only")), "memory tool guidelines are mode-conditional");
assert(/when browser_open is active \(Build mode\)/i.test(browserRec.tools.browser_search.promptGuidelines.join(" ")), "browser_search guideline is Build-qualified");
assert(/when browser_click and browser_type are active \(Build mode\)/i.test(browserRec.tools.browser_snapshot.promptGuidelines.join(" ")), "browser_snapshot guideline is Build-qualified");
assert(!/browser_click|browser_type/.test(browserRec.tools.browser_console.promptGuidelines.join(" ")), "browser_console guideline does not direct interaction tools");
assert(/available in Build mode/i.test(browserRec.tools.browser_tabs.promptGuidelines.join(" ")), "browser_tabs guideline is Build-qualified");
const subDesc = String(swarmRec.tools.subagent.description || "");
const swDesc = String(swarmRec.tools.swarm.description || "");
assert(/In Build mode with Swarm active, YOU MUST USE THE SWARM TOOLS/.test(subDesc) && /In Ask and Plan modes, Swarm delegation is optional read-only research only/.test(subDesc), "subagent description qualifies mandatory Build wording");
assert(/In Build mode with Swarm active, YOU MUST USE THE SWARM TOOLS/.test(swDesc) && /In Ask and Plan modes, Swarm delegation is optional read-only research only/.test(swDesc), "swarm description qualifies mandatory Build wording");
runtimeMod.setRuntimeAgentMode("build");
runtimeMod.setRuntimeDelegation("sole");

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
