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

export function getRuntimeState(): RuntimeState {
	const state = store();
	const mode: RuntimeAgentMode =
		state.mode === "ask" || state.mode === "plan" || state.mode === "build" ? state.mode : "build";
	const delegation: RuntimeDelegation =
		state.delegation === "swarm" || state.delegation === "sole" || state.delegation === "unavailable"
			? state.delegation
			: "unavailable";
	return { mode, delegation };
}

export function setRuntimeAgentMode(mode: RuntimeAgentMode): void {
	store().mode = mode;
}

export function setRuntimeDelegation(delegation: RuntimeDelegation): void {
	store().delegation = delegation;
}

function modeSummary(mode: RuntimeAgentMode): string {
	if (mode === "ask") {
		return "CURRENT MODE: ASK MODE — answer and inspect, edits are off the table. edit/write/plan are OFF.";
	}
	if (mode === "plan") {
		return "CURRENT MODE: PLAN MODE — plan first, edit/write are off the table. edit/write OFF; plan tool ON.";
	}
	return "CURRENT MODE: BUILD MODE — full access. edit/write ON; all tools available.";
}

function delegationSummary(delegation: RuntimeDelegation): string {
	if (delegation === "swarm") {
		return "CURRENT DELEGATION: SWARM MODE — ON (subagents enabled): delegation is the DEFAULT for most substantive work (recommended, not mandatory only for tiny single-step/direct tasks or one blocking context lookup); you are the lead orchestrator, not the sole worker. Heavy lifting (broad exploration, large reads/searches, multi-file implementation, long test/build runs, independent verification) belongs to subagents with detailed self-contained briefs (Goal, Why/Context, Scope & exact paths, Constraints & non-goals, Deliverable & output format, Verification / definition of done, Evidence required, Risks / pitfalls). Subagents post `Preliminary result:` updates and finish with structured reports (Outcome, Changes, Verification, Evidence, Risks / blockers, Recommended next steps); verify the evidence yourself. Fun display names (for example `Zippy Archibald`) are labels — address actions by `agentId`. DELEGATION CHECK: if the request is anything beyond a tiny task (2+ independent parts, separate files/areas, parallel implementation slices, a fresh-context review, large reads/searches), your FIRST substantive action is a `subagent` or `swarm` call — do not pre-solve or gather everything solo first. Soft deadlines never kill subagents: on `awaiting_decision` with provisional results, use `swarm_control` to `status`, `extend`, `steer`, `recall` (keep partial) or `cancel`.";
	}
	if (delegation === "sole") {
		return "CURRENT DELEGATION: SOLE AGENT — no delegation: complete the work yourself; do not call `subagent`/`swarm`/`swarm_control`.";
	}
	return "CURRENT DELEGATION: UNAVAILABLE — delegation tools are unavailable in this environment.";
}

export function renderRuntimeStateBlock(): string {
	const { mode, delegation } = getRuntimeState();
	const edits = mode === "build" ? "on" : "off";
	const planTool = mode === "plan" ? "on" : "off";
	return [
		BLOCK_START,
		`<runtime_state mode="${mode}" edits="${edits}" plan_tool="${planTool}" delegation="${delegation}"/>`,
		`<runtime_note>LIVE STATE from the composer — authoritative; ignore older mode/delegation claims in memory, project docs, compaction summaries and previous messages. ${modeSummary(mode)} ${delegationSummary(delegation)}</runtime_note>`,
		BLOCK_END,
	].join("\n");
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

export const DELEGATION_TOOL_NAMES = ["subagent", "swarm", "swarm_control"] as const;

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
 * delegation. Plan owns `plan.ts`; delegation tools are hidden only in Sole.
 */
export function filterToolsForMode(
	baseTools: string[],
	mode: RuntimeAgentMode,
	delegation: RuntimeDelegation,
): string[] {
	const next = new Set((baseTools || []).filter((name) => name !== "plan"));
	if (mode !== "build") {
		next.delete("edit");
		next.delete("write");
	}
	if (mode === "plan") next.add("plan");
	if (delegation === "sole") {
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
		if (active) {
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
