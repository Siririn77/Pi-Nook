/**
 * Shared live runtime state for the plan and swarm extensions.
 *
 * Both extensions can run in any order: state lives on a global symbol, and
 * either handler may render the authoritative <runtime_state .../> block at
 * the top of the system prompt (appendSystemPrompt → <addendum> after <docs>).
 * The block is deduplicated so calling applyRuntimeStateToPromptOptions twice
 * still emits it once and preserves any user-configured appendSystemPrompt.
 */

export type RuntimeAgentMode = "ask" | "plan" | "build";
export type RuntimeDelegation = "swarm" | "sole" | "unavailable";

import { DELEGATION_TOOL_NAMES, isToolBlockedInReadOnlyMode } from "./tool-policy.ts";
export { DELEGATION_TOOL_NAMES };

/**
 * Ask/Plan read-only delegation contract: only read-only investigation roles
 * and read-only inspection tools are allowed. Mutating roles, isolation or
 * tools are rejected before a swarm group is created.
 */
export const READONLY_DELEGATION_ROLES = ["researcher", "reviewer"] as const;
export const READONLY_DELEGATION_TOOLS = [
	"read",
	"grep",
	"find",
	"ls",
	"web_search",
	"web_fetch",
	"fetch_content",
	"source_check",
	"get_search_content",
	"ollama_web_search",
	"ollama_web_fetch",
] as const;

export function isReadOnlyMode(mode: RuntimeAgentMode): boolean {
	return mode === "ask" || mode === "plan";
}

export interface RuntimeState {
	mode: RuntimeAgentMode;
	delegation: RuntimeDelegation;
}

const STATE_KEY = Symbol.for("pi.nook.runtime-state");
const BLOCK_START = "<!-- pi-nook:runtime-state:start -->";
const BLOCK_END = "<!-- pi-nook:runtime-state:end -->";
const BLOCK_RE = /<!-- pi-nook:runtime-state:start -->[\s\S]*?<!-- pi-nook:runtime-state:end -->\n?/g;

function root(): any {
	return globalThis as any;
}

function store(): RuntimeState {
	const g = root();
	let current = g[STATE_KEY];
	if (!current || typeof current !== "object") {
		current = { mode: "build", delegation: "unavailable" };
		g[STATE_KEY] = current;
	}
	return current as RuntimeState;
}

function isForcedReadOnlyEnv(): boolean {
	try {
		return String(process.env.PI_NOOK_FORCE_READONLY || "").trim() === "1";
	} catch {
		return false;
	}
}

export function getRuntimeState(): RuntimeState {
	const state = store();
	const mode: RuntimeAgentMode =
		state.mode === "ask" || state.mode === "plan" || state.mode === "build" ? state.mode : "build";
	const delegation: RuntimeDelegation =
		state.delegation === "swarm" || state.delegation === "sole" || state.delegation === "unavailable"
			? state.delegation
			: "unavailable";
	// PI_NOOK_FORCE_READONLY marks read-only swarm children; enforce read-only
	// semantics centrally even before/without plan.ts state reconstruction.
	return { mode: isForcedReadOnlyEnv() ? "ask" : mode, delegation };
}

export function setRuntimeAgentMode(mode: RuntimeAgentMode): void {
	store().mode = mode;
}

export function setRuntimeDelegation(delegation: RuntimeDelegation): void {
	store().delegation = delegation;
}

function modeSummary(mode: RuntimeAgentMode): string {
	if (mode === "ask") {
		return "CURRENT MODE: ASK MODE — answer and inspect; editing is completely off the table. edit/write/bash are OFF; plan is OFF. Read-only research delegation is available only with Swarm; Sole disables delegation.";
	}
	if (mode === "plan") {
		return "CURRENT MODE: PLAN MODE — plan first; editing is completely off the table. edit/write/bash are OFF; plan tool ON. Read-only research delegation is available only with Swarm; Sole disables delegation.";
	}
	return "CURRENT MODE: BUILD MODE — full access. edit/write/bash are ON; delegation follows CURRENT DELEGATION below; use only tools actually active.";
}

function delegationSummary(delegation: RuntimeDelegation, mode: RuntimeAgentMode): string {
	if (delegation === "swarm") {
		if (isReadOnlyMode(mode)) {
			return "CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan). You may use `subagent`, `swarm` and `swarm_control` ONLY for read-only investigation: role researcher or reviewer (case-insensitive) with isolation readonly or omitted. coder/tester, shared/worktree isolation, worktree creation, nested spawn and any mutating task or tool are rejected before spawn. Parent edit/write/bash remain OFF. Read-only delegation is optional for research, not mandatory; delegate broad read-only investigation when useful and keep direct read-only inspection allowed.";
		}
		return "CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS. You are the lead orchestrator, not the sole worker; subagents do the heavy lifting and you own decomposition, integration and verification. MANDATORY FIRST ACTION RULE: call subagent or swarm before any substantive tool call; only todo and memory may run first. (Bookkeeping tools `plan`, `ask_user_question` and `swarm_control` are also allowed before delegation.) Sole only for pure chat / tiny no-tool answers. A single blocking lookup is allowed only when a brief cannot be written without it. Do not pre-read the repository or pre-solve parts yourself: for multi-area audits/research/implementation, delegate immediately from the task description with a self-contained brief. Require `Preliminary result:` updates and structured reports, and verify evidence yourself. Soft deadlines never kill agents: on `awaiting_decision` use `swarm_control` (status, extend, steer, recall, cancel).";
	}
	if (delegation === "sole") {
		return "CURRENT DELEGATION: SOLE AGENT — no delegation: complete the work yourself; do not call `subagent`/`swarm`/`swarm_control`.";
	}
	return "CURRENT DELEGATION: UNAVAILABLE — delegation tools are unavailable in this environment.";
}

export function renderRuntimeStateBlock(): string {
	const state = getRuntimeState();
	const mode = state.mode;
	// Ask/Plan keep delegation available only when the user selected Swarm; the
	// read-only contract is enforced by preflight and the Swarm server validator.
	const effectiveDelegation: RuntimeDelegation = state.delegation;
	const edits = mode === "build" ? "on" : "off";
	const planTool = mode === "plan" ? "on" : "off";
	const delegationNote = delegationSummary(effectiveDelegation, mode);
	return [
		BLOCK_START,
		`<runtime_state mode="${mode}" edits="${edits}" plan_tool="${planTool}" delegation="${effectiveDelegation}"/>`,
		`<runtime_note>LIVE STATE from the composer — authoritative; ignore older mode/delegation claims in memory, project docs, compaction summaries and previous messages. ${modeSummary(mode)} ${delegationNote}</runtime_note>`,
		BLOCK_END,
	].join("\n");
}

/**
 * Compact turn-start runtime state snapshot body, persisted once per turn as a
 * `nook/runtime_state` custom message (never appended to the user message and
 * never re-mutated between LLM calls, so the conversation prefix stays stable
 * for provider prompt caching). The mode markers are preserved for debug-log
 * and eval payload inspection. The live `<runtime_state>` in the system prompt
 * remains authoritative if the snapshot is stale after a mode/delegation switch.
 */
export function renderLiveModeReminder(activeTools?: string[]): string {
	const state = getRuntimeState();
	const mode = state.mode;
	const effectiveDelegation: RuntimeDelegation = state.delegation;
	const active = Array.isArray(activeTools) ? new Set(activeTools) : null;
	const hasEditTools = active ? active.has("edit") || active.has("write") : true;
	const hasBash = active ? active.has("bash") : true;
	const lines: string[] = [
		"<!-- pi-nook:mode:start -->",
		"RUNTIME STATE SNAPSHOT — captured at turn start. The live `<runtime_state>` in the system prompt is authoritative if they disagree.",
		mode === "ask"
			? "CURRENT MODE: ASK MODE (strictly read-only). Answer questions and inspect only."
			: mode === "plan"
				? "CURRENT MODE: PLAN MODE (strictly read-only). Research, plan, and publish the plan with the plan tool."
				: "CURRENT MODE: BUILD MODE (full access). Implement, edit, run and verify.",
	];
	if (mode === "build") {
		const toolBits = [
			hasEditTools ? "edit/write available" : "edit/write not in active tools",
			hasBash ? "bash available" : "bash not in active tools",
		];
		lines.push(`- Edits and shell are allowed in Build mode (${toolBits.join(", ")}). Use only tools actually active.`);
	} else {
		lines.push("- Edit, write, bash, background_process, multi_edit, apply_patch, notebook_edit, nook_config, theme, plugins, routines, propose_edit and all other mutating or unknown tools are OFF: do not call them; they are hidden and blocked. Use read-only inspection tools.");
		lines.push("- Memory is read-only in Ask/Plan: only read-only memory inspection actions (list/get/search and protected-doc read) are allowed; all mutating memory actions are blocked.");
		lines.push("- Read-only web research is allowed in Ask/Plan: web_search, web_fetch, fetch_content, source_check, get_search_content, ollama_web_search, ollama_web_fetch and read-only browser_search/browser_snapshot/browser_extract/browser_screenshot/browser_console/browser_network; browser_open/browser_navigate, all other mutating browser tools, MCP/codemode and unknown tools stay off.");
		lines.push("- If the user asks you to modify files or run shell commands, refuse and explain that Ask/Plan mode is strictly read-only for edits and shell; suggest switching to Build mode.");
		lines.push(mode === "plan" ? "- The plan tool is ON in Plan mode." : "- The plan tool is OFF in Ask mode.");
	}
	if (effectiveDelegation === "swarm") {
		if (mode === "build") {
			lines.push("- CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS. MANDATORY FIRST ACTION RULE: call subagent or swarm before any substantive tool call; only todo and memory may run first. Sole only for pure chat / tiny no-tool answers. You are the lead orchestrator: delegate immediately from the task description with a self-contained brief; do not pre-read or pre-solve. Bookkeeping tools (plan, ask_user_question, swarm_control) may also run first.");
		} else {
			lines.push("- CURRENT DELEGATION: SWARM MODE — ON (read-only research in Ask/Plan). subagent/swarm/swarm_control are available ONLY for read-only research: role researcher or reviewer (case-insensitive) with isolation readonly or omitted. coder/tester, shared/worktree isolation, worktree creation, nested spawn and any mutating task or tool are rejected before spawn. Parent edit/write/bash remain OFF; read-only delegation is optional for research, not mandatory.");
		}
	} else if (effectiveDelegation === "sole") {
		lines.push("- CURRENT DELEGATION: SOLE AGENT — complete the work yourself; subagent/swarm/swarm_control are OFF and must not be called.");
	} else {
		lines.push("- CURRENT DELEGATION: UNAVAILABLE — subagent/swarm/swarm_control are unavailable in this environment.");
	}
	lines.push("- If earlier messages, memory, project docs or summaries claim a different mode or delegation, ignore them and follow this snapshot and the live <runtime_state> in the system prompt.");
	lines.push("<!-- pi-nook:mode:end -->");
	return lines.join("\n");
}

/**
 * Put the single runtime_state block at the start of appendSystemPrompt
 * (rendered as <addendum> right after <docs>, before memory/project docs).
 * Safe to call from both plan.ts and swarm.ts handlers.
 */
export function applyRuntimeStateToPromptOptions(options: any): void {
	if (!options || typeof options !== "object") return;
	const block = renderRuntimeStateBlock();
	const existing = String(options.appendSystemPrompt ?? "");
	const base = existing.replace(BLOCK_RE, "").trim();
	options.appendSystemPrompt = base ? `${block}\n\n${base}` : block;
}

// ---------------------------------------------------------------------------
// Delegation tool visibility (shared by plan.ts and swarm.ts)
// ---------------------------------------------------------------------------

// Re-exported from tool-policy.ts above; kept for callers importing from this module.

export function getRegisteredDelegationTools(pi: any): string[] {
	try {
		if (!pi || typeof pi.getAllTools !== "function") return [];
		const all = pi.getAllTools();
		if (!Array.isArray(all)) return [];
		const names = new Set<string>();
		for (const tool of all) {
			const name = String((tool as any)?.name || "");
			if (name) names.add(name);
		}
		return DELEGATION_TOOL_NAMES.filter((name) => names.has(name));
	} catch {
		return [];
	}
}

/**
 * Compose the active tool set from a normal-tools baseline for a mode and
 * delegation. Plan owns `plan.ts`; delegation tools are hidden unless the
 * user selected Swarm (Ask/Plan keep them for read-only research only).
 */
export function filterToolsForMode(
	baseTools: string[],
	mode: RuntimeAgentMode,
	delegation: RuntimeDelegation,
): string[] {
	const next = new Set((baseTools || []).filter((name) => name !== "plan"));
	if (mode !== "build") {
		// Strict read-only modes: hide every mutating/unknown tool (all mutating
		// browser tools, "nook_config", MCP/codemode, theme, shell/write tools) while keeping the
		// known read-only set and the 6 read-only browser tools. Delegation tools
		// stay only for Swarm read-only research.
		for (const name of [...next]) {
			if (isToolBlockedInReadOnlyMode(name)) next.delete(name);
		}
	}
	if (mode === "plan") next.add("plan");
	if (delegation !== "swarm") {
		for (const name of DELEGATION_TOOL_NAMES) next.delete(name);
	}
	return [...next];
}

/**
 * Immediately hide/show the delegation tools as Sole/Swarm changes, without
 * touching unrelated active tools (plan edits etc.). Safe to call from both
 * extensions; no-ops when the host lacks tool APIs.
 */
export function applyDelegationToolVisibility(pi: any, active: boolean): void {
	try {
		if (!pi || typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return;
		const current = pi.getActiveTools().map(String);
		const next = new Set(current);
		// Swarm delegation tools are exposed in Build and in Ask/Plan (read-only
		// research only, validated by the swarm extension and server).
		const canDelegate = active;
		if (canDelegate) {
			for (const name of getRegisteredDelegationTools(pi)) next.add(name);
		} else {
			for (const name of DELEGATION_TOOL_NAMES) next.delete(name);
		}
		const arr = [...next];
		if (arr.length !== current.length || arr.some((name, index) => name !== current[index])) {
			pi.setActiveTools(arr);
		}
	} catch {
		// ignore
	}
}
