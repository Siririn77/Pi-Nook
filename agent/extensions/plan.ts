/**
 * plan — режимы Ask / Plan / Build и изящный режим плана для pi.
 *
 * Ask/Plan — строго read-only для правок и shell: edit/write/bash и мутирующие
 * инструменты скрыты и блокируются на tool_call. Делегирование в Ask/Plan
 * доступно только в Swarm и только для read-only research (researcher/reviewer,
 * isolation readonly); мутирующие задачи отклоняются preflight и Swarm-сервером.
 * Build — полный доступ. В системный промпт на каждом старте
 * агента инжектится жирный блок CURRENT MODE (ASK / PLAN / BUILD) с тем, что
 * можно и нельзя. Готовый план публикуется инструментом `plan` (markdown) и
 * открывается командой /plan view в виде оверлея-меню в стиле exhibit.
 *
 * Режимы:
 *   ask   — вопросы и инспекция, edit/write и plan-инструмент отключены
 *   plan  — plan first, edit/write отключены, доступен инструмент plan
 *   build — полный доступ (edit/write/bash), режим по умолчанию
 *
 * Команды:
 *   /mode [ask|plan|build|status] — переключить/показать режим
 *   /plan              — войти в режим плана (если уже активен — открыть план)
 *   /plan <задача>     — войти в режим плана и сразу отправить задачу агенту
 *   /plan view         — открыть меню плана (F4)
 *   /plan off          — перейти в Build (F3 / Ctrl+Alt+O)
 *   /plan status       — краткий статус
 *   /plan clear        — очистить план
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	Key,
	Markdown,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	type Component,
	type MarkdownTheme,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { HitMap, chip, inlineText, pill, pluralEn } from "./ui/kit.ts";
import { refreshCockpit, updateBridge } from "./ui/bridge.ts";
import {
	applyRuntimeStateToPromptOptions,
	filterToolsForMode,
	getRegisteredDelegationTools,
	getRuntimeState,
	setRuntimeAgentMode,
} from "./ui/runtime-state.ts";
import {
	PlanMenu as CockpitPlanMenu,
	type PlanMenuResult,
} from "./ui/plan-menu.ts";
import { vlog } from "./ui/verbose-log.ts";
import { isMutatingMemoryAction, memoryAction } from "./ui/permission-policy.ts";
import { isToolBlockedInReadOnlyMode, NON_BUILD_BLOCKED_TOOL_NAMES } from "./ui/tool-policy.ts";

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

const STATE_TYPE = "plan-mode";
const PLAN_TOOL_NAME = "plan";
// Shared read-only policy (includes "nook_config", all mutating browser tools, theme, MCP/codemode/unknown tools).
const NON_BUILD_BLOCKED_TOOLS = new Set<string>([
	...NON_BUILD_BLOCKED_TOOL_NAMES,
	"propose_edit",
]);
const FORCED_READONLY_ENV = "PI_NOOK_FORCE_READONLY";

function isForcedReadOnlyChild(): boolean {
	return String(process.env[FORCED_READONLY_ENV] || "").trim() === "1";
}
const PLAN_FLAG = Symbol.for("pi.planMode.active");

type AgentMode = "ask" | "plan" | "build";

function normalizeAgentMode(value: unknown, active?: unknown): AgentMode {
	if (value === "ask" || value === "plan" || value === "build") return value;
	return active ? "plan" : "build";
}

let agentMode: AgentMode = "build";
let planActive = false;
let plan = "";
let title = "";
let updatedAt: number | null = null;
/** Набор инструментов до входа в ask/plan; храним как последний известный «обычный» набор. */
let toolsBefore: string[] | null = null;

interface PlanStateEntry {
	active: boolean;
	mode?: AgentMode;
	plan: string;
	title: string;
	updatedAt: number | null;
	toolsBefore: string[] | null;
}

interface PlanSnapshot {
	plan: string;
	title: string;
	updatedAt: number | null;
	active: boolean;
}

// ---------------------------------------------------------------------------
// Мелкие помощники
// ---------------------------------------------------------------------------

function setPlanFlag(active: boolean): void {
	try {
		(globalThis as any)[PLAN_FLAG] = active;
	} catch {
		// ignore
	}
}

function plural(n: number, one: string, few: string, many: string): string {
	const mod10 = n % 10;
	const mod100 = n % 100;
	if (mod10 === 1 && mod100 !== 11) return one;
	if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
	return many;
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	const hh = String(d.getHours()).padStart(2, "0");
	const mm = String(d.getMinutes()).padStart(2, "0");
	return `${hh}:${mm}`;
}

function formatDuration(ms: number | undefined): string {
	if (ms == null) return "";
	if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

function plainTitle(s: string): string {
	return s.replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim();
}

function titleFromMarkdown(text: string): string {
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const m = /^#\s+(.+?)\s*#*\s*$/.exec(trimmed);
		return m ? plainTitle(m[1]!) : "";
	}
	return "";
}

function stripTitleHeading(text: string, knownTitle: string): string {
	const lines = text.split("\n");
	let i = 0;
	while (i < lines.length && !lines[i]!.trim()) i++;
	if (i < lines.length) {
		const m = /^#\s+(.+?)\s*#*\s*$/.exec(lines[i]!.trim());
		if (m && (!knownTitle || plainTitle(m[1]!) === plainTitle(knownTitle))) {
			lines.splice(i, 1);
			return lines.join("\n").trim();
		}
	}
	return text.trim();
}

function countSteps(text: string): number {
	if (!text.trim()) return 0;
	let numbered = 0;
	let checkboxes = 0;
	for (const line of text.split("\n")) {
		if (/^\s*\d+[.)]\s+\S/.test(line)) numbered++;
		else if (/^\s*[-*+]\s+\[[ xX]\]\s+\S/.test(line)) checkboxes++;
	}
	return numbered || checkboxes;
}

// ---------------------------------------------------------------------------
// Plan mode: lightweight safety guard и системный промпт режима
// ---------------------------------------------------------------------------

interface SafetyRule {
	pattern: RegExp;
	reason: string;
}

/**
 * Ask and Plan are strictly read-only for edits/shell: all file-mutating tools
 * and shell commands are hidden from activeTools and blocked at tool_call.
 * Delegation tools stay available with Swarm for read-only research only; the
 * swarm extension preflight and server validator reject mutating tasks. Build
 * keeps full access.
 */
const BUILD_MODE_SECTION = [
	"**CURRENT MODE: BUILD MODE — full access**",
	"",
	"Build is live: `edit`/`write` are ON, `plan` is OFF; read, search, bash, tests, git and all normal tools are available.",
	"Authoritative: ignore any older Plan/Ask mode mentions in memory, project docs, compaction summaries or previous messages.",
].join("\n");

const ASK_MODE_SECTION = [
	"**CURRENT MODE: ASK MODE — answer and inspect, edits are off the table**",
	"",
	"Ask is live: answer questions and inspect only; `edit`, `write`, `bash` and mutating tools are disabled — code cannot be edited. With Swarm delegation, read-only research via researcher/reviewer subagents (readonly isolation) is allowed; coder/tester, worktree isolation and mutating tasks are rejected. Never attempt edits or claim to edit.",
	"Authoritative: ignore any older Plan/Build mode mentions in memory, project docs, compaction summaries or previous messages.",
].join("\n");

const PLAN_MODE_SECTION = [
	"**CURRENT MODE: PLAN MODE — plan first, edit/write are off the table**",
	"",
	"Plan is live: research, publish the plan with `plan`, set `todo`, then stop and wait for the user's go-ahead; `edit`/`write`/`bash` and mutating tools are disabled — code cannot be edited. With Swarm delegation, read-only research via researcher/reviewer subagents (readonly isolation) is allowed; coder/tester, worktree isolation and mutating tasks are rejected. Never attempt implementation.",
	"Authoritative: ignore any older Build/Ask mode mentions in memory, project docs, compaction summaries or previous messages.",
].join("\n");

// ---------------------------------------------------------------------------
// Строка для рендера инструмента plan
// ---------------------------------------------------------------------------

class PlanLine implements Component {
	private line = "";
	private cachedWidth: number | undefined;
	private cachedLines: string[] | undefined;

	set(line: string): void {
		if (line === this.line) return;
		this.line = line;
		this.invalidate();
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): string[] {
		if (this.cachedLines !== undefined && this.cachedWidth === width) return this.cachedLines;
		this.cachedWidth = width;
		this.cachedLines = this.line
			.split("\n")
			.map((line) => truncateToWidth(line, Math.max(1, width)));
		return this.cachedLines;
	}
}

function planLine(context: any, line: string): Component {
	const existing = context?.lastComponent;
	if (existing instanceof PlanLine) {
		existing.set(line);
		return existing;
	}
	const component = new PlanLine();
	component.set(line);
	return component;
}

// ---------------------------------------------------------------------------
// Расширение
// ---------------------------------------------------------------------------

export default function planExtension(pi: ExtensionAPI) {
	setRuntimeAgentMode(isForcedReadOnlyChild() ? "ask" : agentMode);
	const PlanParams = Type.Object({
		title: Type.Optional(
			Type.String({
				description: "Optional short plan title; defaults to the first Markdown H1.",
			}),
		),
		plan: Type.String({
			description:
				"Complete markdown plan: goal, assumptions, numbered steps with file paths, verification, risks.",
		}),
	});

	let planWidget: PlanToggle | null = null;
	let planWidgetTui: any = null;
	let planWidgetCtx: ExtensionContext | null = null;

	function syncPlanUi(ctx?: ExtensionContext): void {
		setPlanFlag(planActive);
		if (ctx) updateStatus(ctx);
		refreshCockpit();
	}

	function togglePlanMode(ctx: ExtensionContext): void {
		setAgentMode(ctx, agentMode === "plan" ? "build" : "plan", false, "shortcut:toggle");
	}

	function setModeState(mode: AgentMode): void {
		// Subagent children marked read-only must never enter Build mode, even if
		// a persisted session entry or /mode command asks for it.
		const effective = isForcedReadOnlyChild() ? "ask" : mode;
		agentMode = effective;
		planActive = effective === "plan";
		setRuntimeAgentMode(effective);
	}

	// --- Состояние / сессия ---

	function reconstruct(ctx: ExtensionContext): void {
		let state: PlanStateEntry | null = null;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === STATE_TYPE) {
				state = entry.data as PlanStateEntry;
			}
		}
		setModeState("build");
		plan = "";
		title = "";
		updatedAt = null;
		toolsBefore = null;
		if (state && typeof state === "object") {
			setModeState(normalizeAgentMode(state.mode, state.active));
			plan = typeof state.plan === "string" ? state.plan : "";
			title = typeof state.title === "string" ? state.title : "";
			updatedAt = typeof state.updatedAt === "number" ? state.updatedAt : null;
			toolsBefore = Array.isArray(state.toolsBefore)
				? state.toolsBefore.filter((name): name is string => typeof name === "string")
				: null;
		}
		if (isForcedReadOnlyChild()) setModeState("ask");
	}

	function persist(): void {
		const entry: PlanStateEntry = {
			active: planActive,
			mode: agentMode,
			plan,
			title,
			updatedAt,
			toolsBefore,
		};
		pi.appendEntry(STATE_TYPE, entry);
	}

	function captureNormalTools(): void {
		const current = pi.getActiveTools().filter((name) => name !== PLAN_TOOL_NAME);
		const previous = toolsBefore || [];
		// Registered delegation tools belong to the normal baseline even while
		// Sole Agent hides them; filterToolsForMode removes them for Sole again.
		const registeredDelegation = getRegisteredDelegationTools(pi);
		toolsBefore = Array.from(new Set([...previous, ...current, ...registeredDelegation]));
	}

	function applyModeTools(): void {
		if (agentMode === "build") {
			restoreNormalTools();
			return;
		}
		if (!toolsBefore) captureNormalTools();
		const next = filterToolsForMode(toolsBefore || [], agentMode, getRuntimeState().delegation);
		pi.setActiveTools(next);
	}

	function restoreNormalTools(): void {
		const delegation = getRuntimeState().delegation;
		if (toolsBefore) {
			pi.setActiveTools(filterToolsForMode(toolsBefore, "build", delegation));
			return;
		}
		const active = new Set(pi.getActiveTools().filter((name) => name !== PLAN_TOOL_NAME));
		for (const name of ["read", "bash", "edit", "write"]) {
			if (pi.getAllTools().some((tool) => tool.name === name)) active.add(name);
		}
		const next = filterToolsForMode([...active], "build", delegation);
		pi.setActiveTools(next);
	}

	function syncToolsForMode(): void {
		if (agentMode === "build") {
			restoreNormalTools();
			return;
		}
		applyModeTools();
	}

	function updateStatus(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;
		if (agentMode === "build") {
			ctx.ui.setStatus("plan", undefined);
			return;
		}
		const steps = countSteps(plan);
		const ask = agentMode === "ask";
		// RPC hosts have no theme object; use a plain status text there.
		if (ctx.mode !== "tui" || !ctx.ui.theme) {
			if (ask) {
				ctx.ui.setStatus("plan", "○ ASK");
				return;
			}
			ctx.ui.setStatus("plan", steps > 0 ? `● PLAN · ${pluralEn(steps, "step")}` : "● PLAN");
			return;
		}
		const theme = ctx.ui.theme;
		const chip = theme.bg("selectedBg", theme.fg("text", ask ? " ○ ASK " : " ● PLAN "));
		const text =
			!ask && steps > 0
				? `${chip} ${theme.fg("muted", pluralEn(steps, "step"))}`
				: chip;
		ctx.ui.setStatus("plan", text);
	}

	function setAgentMode(ctx: ExtensionContext, mode: AgentMode, quiet = false, source = "unknown"): void {
		if (agentMode === mode) {
			vlog("mode_transition_noop", { current: agentMode, requested: mode, source, runtime: getRuntimeState() });
			return;
		}
		const previous = agentMode;
		const toolsBefore = pi.getActiveTools();
		const delegationBefore = getRuntimeState().delegation;
		if (previous === "build") captureNormalTools();
		setModeState(mode);
		syncToolsForMode();
		persist();
		syncPlanUi(ctx);
		vlog("mode_transition", {
			prev: previous,
			next: mode,
			source,
			quiet,
			runtime: getRuntimeState(),
			delegationBefore,
			activeToolsBefore: toolsBefore,
			activeToolsAfter: pi.getActiveTools(),
			toolsBeforeBaseline: toolsBefore,
		});
		if (quiet) return;
		if (mode === "plan") {
			ctx.ui.notify(
				"plan · Plan mode on — plan first, edit/write are off the table. F4 — view plan, F3 / Ctrl+Alt+O — back to Build.",
				"info",
			);
		} else if (mode === "ask") {
			ctx.ui.notify(
				"plan · Ask mode on — answer and inspect, edit/write are off the table. Switch to Plan or Build in the composer.",
				"info",
			);
		} else {
			ctx.ui.notify("plan · Build mode on — full access.", "info");
		}
	}

	function enablePlanMode(ctx: ExtensionContext, quiet = false, source = "command:/plan"): void {
		setAgentMode(ctx, "plan", quiet, source);
	}

	function disablePlanMode(ctx: ExtensionContext, source = "command:/plan off"): void {
		setAgentMode(ctx, "build", false, source);
	}

	async function openPlanMenu(ctx: ExtensionContext): Promise<void> {
		if (ctx.mode !== "tui") {
			ctx.ui.notify(plan.trim() ? plan.slice(0, 500) : "Plan is empty.", "info");
			return;
		}
		const snapshot: PlanSnapshot = { plan, title, updatedAt, active: planActive };
		const result = await ctx.ui.custom<PlanMenuResult | undefined>(
			(tui, _theme, _keybindings, done) =>
				new CockpitPlanMenu(
					tui,
					() => ctx.ui.theme,
					snapshot,
					(res) => done(res),
				),
			{
				overlay: true,
				overlayOptions: {
					anchor: "center",
					width: "82%",
					minWidth: 48,
					maxHeight: "86%",
					margin: 1,
				},
				blocked: { kind: "question", message: "Plan" },
			},
		);
		if (result?.action === "toggle") {
			togglePlanMode(ctx);
		} else if (result?.action === "clear") {
			const ok = await ctx.ui.confirm("Clear plan", "Remove the saved plan and its title? The todo list is kept.");
			if (ok) {
				plan = "";
				title = "";
				updatedAt = null;
				persist();
				syncPlanUi(ctx);
				ctx.ui.notify("plan · plan cleared", "info");
			}
		}
	}

	updateBridge({
		plan: {
			info: () => ({
				active: planActive,
				steps: countSteps(plan),
				title,
				updatedAt,
				hasPlan: Boolean(plan.trim()),
			}),
			toggle: (ctx: any) => togglePlanMode(ctx as ExtensionContext),
			openMenu: (ctx: any) => openPlanMenu(ctx as ExtensionContext),
			clear: (ctx: any) => {
				plan = "";
				title = "";
				updatedAt = null;
				persist();
				syncPlanUi(ctx as ExtensionContext);
				ctx.ui.notify("plan · plan cleared", "info");
			},
		},
	});

	// --- Инструмент plan ---

	pi.registerTool({
		name: PLAN_TOOL_NAME,
		label: "Plan",
		description:
			"Publish or update the implementation plan shown in the user's /plan menu. Available in plan mode; edit/write are off the table, use it to present the plan before big changes.",
		promptSnippet: "Publish the implementation plan in markdown for the user to review",
		promptGuidelines: [
			"In plan mode, publish the finished plan by calling the `plan` tool once with the complete markdown plan; do not write plan files to disk and do not call edit/write (they are disabled until plan mode is off).",
			"After publishing the plan, call the `todo` tool action set with one detailed item per plan step (title + details: files, approach, verification) before finishing.",
		],
		parameters: PlanParams,
		defaultActive: false,
		executionMode: "sequential",
		renderShell: "self",

		async execute(_toolCallId: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
			if (agentMode !== "plan") {
				throw new Error("Plan tool is only available in Plan mode. Switch to Plan mode in the composer or run /plan.");
			}
			const nextPlan = String(params?.plan ?? "").trim();
			if (!nextPlan) throw new Error("Plan text is empty.");

			plan = nextPlan;
			title = String(params?.title ?? "").trim() || titleFromMarkdown(nextPlan);
			updatedAt = Date.now();
			persist();
			syncPlanUi(ctx as ExtensionContext);

			const steps = countSteps(plan);
			const parts = [title ? `“${title}”` : "", steps ? pluralEn(steps, "step") : ""].filter(Boolean);
			return {
				content: [
					{
						type: "text",
						text: `Plan saved (${parts.join(" · ") || "draft"}). The user can open it with F4 or /plan view (toggle/exit plan mode: F3, Ctrl+Alt+O or /plan off). Now call the todo tool action set with one detailed item per plan step (title + details: scope, files, approach, verification) before finishing.`,
					},
				],
				details: { title, plan, updatedAt },
			};
		},

		renderCall(args: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			const titleText = args?.title ? ` ${theme.fg("text", String(args.title))}` : ` ${theme.fg("dim", "drafting plan…")}`;
			const line = `${indent}${theme.fg("dim", "·")} ${theme.fg("muted", "plan".padEnd(5))}${titleText}`;
			return planLine(context, line);
		},

		renderResult(result: any, options: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			if (options?.isPartial) {
				return planLine(context, `${indent}${theme.fg("accent", "◦")} ${theme.fg("dim", "…")}`);
			}
			const ok = !context?.isError;
			const steps = countSteps(String(result?.details?.plan ?? ""));
			const parts = [
				theme.fg("muted", steps ? pluralEn(steps, "step") : "plan"),
			];
			const time = formatDuration(context?.durationMs);
			if (time) parts.push(theme.fg("dim", time));
			parts.push(theme.fg("dim", "F4 view"));
			const line = `${indent}${ok ? theme.fg("success", "✓") : theme.fg("error", "✗")} ${parts.join(theme.fg("dim", " · "))}`;
			return planLine(context, line);
		},
	});

	// --- События ---

	pi.on("session_start", async (_event, ctx) => {
		reconstruct(ctx);
		if (agentMode === "build") {
			const active = pi.getActiveTools();
			if (active.includes(PLAN_TOOL_NAME)) {
				pi.setActiveTools(active.filter((name) => name !== PLAN_TOOL_NAME));
			}
		} else {
			applyModeTools();
		}
		syncPlanUi(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		const wasMode = agentMode;
		reconstruct(ctx);
		if (agentMode !== "build") {
			applyModeTools();
		} else if (wasMode !== "build") {
			restoreNormalTools();
		}
		syncPlanUi(ctx);
	});

	pi.on("session_shutdown", async () => {
		setPlanFlag(false);
	});

	pi.on("before_agent_start", async (event) => {
		event.systemPromptOptions.sections = event.systemPromptOptions.sections ?? {};
		// Live mode is authoritative through one compact runtime_state block; legacy
		// per-extension prompt sections are removed to avoid duplicate claims.
		delete event.systemPromptOptions.sections["plan_mode"];
		delete event.systemPromptOptions.sections["agent_mode"];
		setRuntimeAgentMode(isForcedReadOnlyChild() ? "ask" : agentMode);
		applyRuntimeStateToPromptOptions(event.systemPromptOptions);
	});

	pi.on("tool_call", async (event) => {
		const readOnlyNow = isForcedReadOnlyChild() || agentMode !== "build";
		if (readOnlyNow && event.toolName === "memory" && isMutatingMemoryAction((event as any)?.input)) {
			const label = agentMode === "plan" ? "Plan mode" : "Ask mode";
			const reason = `${label} is strictly read-only: memory ${memoryAction((event as any)?.input)} is off the table (use list/get/search/read only or switch to Build mode).`;
			vlog("tool_call_block", {
				toolName: event.toolName,
				toolCallId: event.toolCallId,
				source: "plan_memory_guard",
				runtime: getRuntimeState(),
				reason,
			});
			return { block: true, reason };
		}
		if (readOnlyNow && (NON_BUILD_BLOCKED_TOOLS.has(event.toolName) || isToolBlockedInReadOnlyMode(event.toolName))) {
			const label = agentMode === "plan" ? "Plan mode" : "Ask mode";
			const reason =
				event.toolName === "bash"
					? `${label} is strictly read-only: bash/shell commands are off the table because they can edit files. Use read/grep/find/ls/lsp or switch to Build mode (composer dropdown / /mode build).`
					: `${label} is strictly read-only: ${event.toolName} is off the table. Switch to Build mode in the composer dropdown (or /mode build) to enable edits.`;
			vlog("tool_call_block", {
				toolName: event.toolName,
				toolCallId: event.toolCallId,
				source: "plan_guard",
				runtime: getRuntimeState(),
				activeTools: pi.getActiveTools(),
				reason,
			});
			return { block: true, reason };
		}

		if (event.toolName === PLAN_TOOL_NAME && agentMode !== "plan") {
			const reason = "Plan tool is available only in Plan mode. Switch to Plan mode in the composer or run /plan.";
			vlog("tool_call_block", {
				toolName: event.toolName,
				toolCallId: event.toolCallId,
				source: "plan_tool_guard",
				runtime: getRuntimeState(),
				reason,
			});
			return { block: true, reason };
		}
		return;
	});

	// --- Команда /plan ---

	pi.registerShortcut(Key.ctrlAlt("p"), {
		description: "Toggle plan mode",
		handler: async (ctx: any) => togglePlanMode(ctx),
	});

	pi.registerShortcut(Key.ctrlAlt("o"), {
		description: "Exit plan mode",
		handler: async (ctx: any) => {
			if (!planActive) {
				ctx.ui.notify("plan · plan mode is already off", "info");
				return;
			}
			disablePlanMode(ctx);
		},
	});

	pi.registerShortcut(Key.f3, {
		description: "Toggle Plan / Build mode",
		handler: async (ctx: any) => togglePlanMode(ctx),
	});

	pi.registerShortcut(Key.f4, {
		description: "View plan",
		handler: async (ctx: any) => openPlanMenu(ctx),
	});

	pi.registerCommand("mode", {
		description: "Agent mode: /mode [ask|plan|build|status]",
		getArgumentCompletions: (prefix: string) => {
			const items = ["ask", "plan", "build", "status"]
				.filter((value) => value.startsWith(prefix.toLowerCase()))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args: string, ctx: any) => {
			const raw = String(args ?? "").trim().toLowerCase();
			if (!raw || raw === "status") {
				ctx.ui.notify(`mode · ${agentMode} · choose Ask, Plan or Build in the composer dropdown`, "info");
				return;
			}
			if (raw === "ask" || raw === "plan" || raw === "build") {
				if (agentMode === raw) {
					ctx.ui.notify(`mode · already ${raw}`, "info");
					return;
				}
				setAgentMode(ctx, raw, false, "command:/mode");
				return;
			}
			ctx.ui.notify(`mode · unknown mode "${raw}". Try /mode ask|plan|build|status.`, "warning");
		},
	});

	pi.registerCommand("plan", {
		description: "Plan mode: plan first, edit/write disabled; F3 — toggle Plan/Build; F4 — plan menu; Ctrl+Alt+O — back to Build",
		getArgumentCompletions: (prefix: string) => {
			const items = ["view", "on", "off", "ask", "build", "status", "clear"]
				.filter((value) => value.startsWith(prefix.toLowerCase()))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args: string, ctx: any) => {
			const raw = String(args ?? "").trim();
			const lower = raw.toLowerCase();

			if (!raw) {
				if (planActive) {
					await openPlanMenu(ctx);
				} else {
					enablePlanMode(ctx);
				}
				return;
			}

			if (lower === "off" || lower === "exit" || lower === "stop") {
				if (agentMode === "build") {
					ctx.ui.notify("plan · already in Build mode", "info");
					return;
				}
				setAgentMode(ctx, "build", false, "command:/plan off");
				return;
			}

			if (lower === "on" || lower === "enable" || lower === "start") {
				if (agentMode !== "plan") enablePlanMode(ctx, false, "command:/plan on");
				return;
			}

			if (lower === "ask") {
				setAgentMode(ctx, "ask", false, "command:/plan ask");
				return;
			}

			if (lower === "build") {
				setAgentMode(ctx, "build", false, "command:/plan build");
				return;
			}

			if (lower === "view" || lower === "show" || lower === "open") {
				await openPlanMenu(ctx);
				return;
			}

			if (lower === "status") {
				const steps = countSteps(plan);
				const planInfo = plan.trim()
					? `plan: ${title || "untitled"}${steps ? ` · ${pluralEn(steps, "step")}` : ""}`
					: "no plan yet";
				ctx.ui.notify(`plan · mode ${agentMode} · ${planInfo}`, "info");
				return;
			}

			if (lower === "clear") {
				plan = "";
				title = "";
				updatedAt = null;
				persist();
				syncPlanUi(ctx);
				ctx.ui.notify("plan · plan cleared", "info");
				return;
			}

			// /plan <задача> — войти в режим плана и отправить задачу агенту.
			if (agentMode !== "plan") enablePlanMode(ctx, true, "command:/plan task");
			const message = raw;
			if (typeof ctx.isIdle === "function" ? ctx.isIdle() : true) {
				pi.sendUserMessage(message);
			} else {
				pi.sendUserMessage(message, { deliverAs: "followUp" });
			}
		},
	});
}
