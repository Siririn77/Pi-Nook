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
		return "CURRENT DELEGATION: SWARM MODE — recommended, not mandatory: delegate parallel, fresh-context or isolated work when it adds value; follow <swarm_mode>.";
	}
	if (delegation === "sole") {
		return "CURRENT DELEGATION: SOLE AGENT — no delegation: complete the work yourself; do not call `subagent`/`swarm`.";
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
