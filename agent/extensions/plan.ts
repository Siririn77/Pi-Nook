/**
 * plan — изящный режим плана для pi.
 *
 * Plan mode — planning-first, not a prison: инструменты и обычный bash остаются
 * доступны (включая цепочки, тесты и сборки), а лёгкий guard блокирует только
 * разрушительные/необратимые операции. В системный промпт на каждом старте
 * агента инжектится жирный блок CURRENT MODE (NORMAL / PLAN) с тем, что можно и
 * нельзя. Готовый план публикуется инструментом `plan` (markdown) и
 * открывается командой /plan view в виде оверлея-меню в стиле exhibit.
 *
 * Команды:
 *   /plan              — войти в режим плана (если уже активен — открыть план)
 *   /plan <задача>     — войти в режим плана и сразу отправить задачу агенту
 *   /plan view         — открыть меню плана (F4)
 *   /plan off          — выйти из режима плана (F3 / Ctrl+Alt+O)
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
	PlanMenu as CockpitPlanMenu,
	type PlanMenuResult,
} from "./ui/plan-menu.ts";

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

const STATE_TYPE = "plan-mode";
const PLAN_TOOL_NAME = "plan";
const PLAN_BLOCKED_TOOLS = new Set(["edit", "write"]);
const PLAN_FLAG = Symbol.for("pi.planMode.active");

let planActive = false;
let plan = "";
let title = "";
let updatedAt: number | null = null;
/** Набор инструментов до входа в режим плана; храним как последний известный «обычный» набор. */
let toolsBefore: string[] | null = null;

interface PlanStateEntry {
	active: boolean;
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
 * Plan mode is planning-first, not a prison: normal tools, shell chains,
 * redirects, tests and builds all stay available. Only clearly destructive
 * or irreversible actions are blocked by this lightweight guard.
 */
const DESTRUCTIVE_RULES: SafetyRule[] = [
	{ pattern: /(^|[;&|]\s*)(sudo|doas|su)(\s|$)/i, reason: "privilege escalation" },
	{
		pattern: /\brm\s+(?:-[^\s]+\s+)*(?:\/(?:\*|\s|$)|~|\$HOME|\$\{HOME\})/i,
		reason: "mass deletion of root or home",
	},
	{ pattern: /--no-preserve-root\b/i, reason: "no-preserve-root deletion" },
	{ pattern: /(^|[;&|]\s*)(mkfs(?:\.\w+)?|wipefs|fdisk|parted)\b/i, reason: "disk formatting" },
	{ pattern: /(^|[;&|]\s*)(shutdown|reboot|poweroff|halt)\b/i, reason: "system power control" },
	{ pattern: /\bdd\b[^\n]*\bof=\/dev\/(?!null\b)/i, reason: "raw device write" },
	{
		pattern: /\bgit\s+(?:-\S+\s+)*push\b[^\n]*(?:--force\b|-f\b|--force-with-lease\b)/i,
		reason: "force push",
	},
	{ pattern: /\bgit\s+(?:-\S+\s+)*reset\s+--hard\b/i, reason: "hard reset" },
	{ pattern: /\bgit\s+(?:-\S+\s+)*clean\b[^\n]*-[^\s]*[fdx]/i, reason: "destructive git clean" },
	{ pattern: /\bnpm\s+publish\b/i, reason: "publishing a package" },
	{ pattern: /\b(curl|wget)\b[^\n]*\|\s*(?:sh|bash|zsh|fish)\b/i, reason: "piping a remote script into a shell" },
];

function checkPlanSafety(command: string): { ok: true } | { ok: false; reason: string } {
	const raw = command.trim();
	if (!raw) return { ok: false, reason: "empty command" };
	for (const rule of DESTRUCTIVE_RULES) {
		if (rule.pattern.test(raw)) return { ok: false, reason: rule.reason };
	}
	return { ok: true };
}

const NORMAL_MODE_SECTION = [
	"**CURRENT MODE: NORMAL MODE — full access**",
	"",
	"**You can:** read, search, edit and write files; run shell commands, tests, builds and installs; manage git (commit/push when the user asks); publish or update plans, todo and memory; use all tools.",
	"**You can't:** expose secrets, bypass safety, or run destructive or irreversible operations without explicit confirmation.",
].join("\n");

const PLAN_MODE_SECTION = [
	"**CURRENT MODE: PLAN MODE — plan first, edit/write are off the table**",
	"",
	"**You can:** read, search and inspect files; run shell commands, tests and builds (the safety guard blocks only destructive operations); ask clarifying questions; use memory and todo; publish the plan with the `plan` tool.",
	"**You can't:** edit or write files — the `edit` and `write` tools are disabled in plan mode; force-push, hard-reset, mass-delete, escalate privileges or publish packages; start a large implementation, commit or push before the user approves the plan.",
	"",
	"**Expected flow:** research and verify assumptions first, publish a complete plan with `plan` (goal, assumptions, numbered steps with exact file paths, verification, risks), create a detailed todo with `todo set`, then stop with a short summary and wait for the user's go-ahead. Edits stay off the table until the user turns plan mode off (F3 / Ctrl+Alt+O / `/plan off`) or explicitly approves.",
	"If the user explicitly asks you to continue or act immediately, research and plan with the available tools — do not attempt edit/write until plan mode is off. Toggle plan mode with F3 / Ctrl+Alt+O / /plan off; inspect the plan with F4 or /plan view.",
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
		if (planActive) disablePlanMode(ctx);
		else enablePlanMode(ctx);
	}

	// --- Состояние / сессия ---

	function reconstruct(ctx: ExtensionContext): void {
		let state: PlanStateEntry | null = null;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === STATE_TYPE) {
				state = entry.data as PlanStateEntry;
			}
		}
		planActive = false;
		plan = "";
		title = "";
		updatedAt = null;
		toolsBefore = null;
		if (state && typeof state === "object") {
			planActive = Boolean(state.active);
			plan = typeof state.plan === "string" ? state.plan : "";
			title = typeof state.title === "string" ? state.title : "";
			updatedAt = typeof state.updatedAt === "number" ? state.updatedAt : null;
			toolsBefore = Array.isArray(state.toolsBefore)
				? state.toolsBefore.filter((name): name is string => typeof name === "string")
				: null;
		}
	}

	function persist(): void {
		const entry: PlanStateEntry = {
			active: planActive,
			plan,
			title,
			updatedAt,
			toolsBefore,
		};
		pi.appendEntry(STATE_TYPE, entry);
	}

	function applyPlanTools(): void {
		if (!toolsBefore) toolsBefore = pi.getActiveTools().filter((name) => name !== PLAN_TOOL_NAME);
		const next = new Set([...toolsBefore, PLAN_TOOL_NAME]);
		for (const blocked of PLAN_BLOCKED_TOOLS) next.delete(blocked);
		pi.setActiveTools([...next]);
	}

	function restoreNormalTools(): void {
		if (toolsBefore) {
			pi.setActiveTools(toolsBefore.filter((name) => name !== PLAN_TOOL_NAME));
			return;
		}
		const active = new Set(pi.getActiveTools().filter((name) => name !== PLAN_TOOL_NAME));
		for (const name of ["read", "bash", "edit", "write"]) {
			if (pi.getAllTools().some((tool) => tool.name === name)) active.add(name);
		}
		pi.setActiveTools([...active]);
	}

	function updateStatus(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;
		if (!planActive) {
			ctx.ui.setStatus("plan", undefined);
			return;
		}
		const steps = countSteps(plan);
		// RPC hosts have no theme object; use a plain status text there.
		if (ctx.mode !== "tui" || !ctx.ui.theme) {
			ctx.ui.setStatus("plan", steps > 0 ? `● PLAN · ${pluralEn(steps, "step")}` : "● PLAN");
			return;
		}
		const theme = ctx.ui.theme;
		const chip = theme.bg("selectedBg", theme.fg("text", " ● PLAN "));
		const text =
			steps > 0
				? `${chip} ${theme.fg("muted", pluralEn(steps, "step"))}`
				: chip;
		ctx.ui.setStatus("plan", text);
	}

	function enablePlanMode(ctx: ExtensionContext, quiet = false): void {
		planActive = true;
		toolsBefore = pi.getActiveTools().filter((name) => name !== PLAN_TOOL_NAME);
		applyPlanTools();
		persist();
		syncPlanUi(ctx);
		if (!quiet) {
			ctx.ui.notify(
				"plan · plan mode on — plan first, edit/write are off the table. F4 — view plan, F3 / Ctrl+Alt+O — exit.",
				"info",
			);
		}
	}

	function disablePlanMode(ctx: ExtensionContext): void {
		planActive = false;
		restoreNormalTools();
		persist();
		syncPlanUi(ctx);
		ctx.ui.notify("plan · normal mode — full access.", "info");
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
			if (!planActive) {
				throw new Error("Plan tool is only available in plan mode. Run /plan to enter plan mode.");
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
		if (planActive) {
			applyPlanTools();
		} else {
			const active = pi.getActiveTools();
			if (active.includes(PLAN_TOOL_NAME)) {
				pi.setActiveTools(active.filter((name) => name !== PLAN_TOOL_NAME));
			}
		}
		syncPlanUi(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		const wasActive = planActive;
		reconstruct(ctx);
		if (planActive) {
			applyPlanTools();
		} else if (wasActive) {
			restoreNormalTools();
		}
		syncPlanUi(ctx);
	});

	pi.on("session_shutdown", async () => {
		setPlanFlag(false);
	});

	pi.on("before_agent_start", async (event) => {
		event.systemPromptOptions.sections = event.systemPromptOptions.sections ?? {};
		// Keep the prompt in sync with the live toggle: one bold, always-present
		// mode block replaces the old plan_mode section on every agent start.
		delete event.systemPromptOptions.sections["plan_mode"];
		event.systemPromptOptions.sections["agent_mode"] = planActive ? PLAN_MODE_SECTION : NORMAL_MODE_SECTION;
	});

	pi.on("tool_call", async (event) => {
		if (!planActive) {
			if (event.toolName === PLAN_TOOL_NAME) {
				return { block: true, reason: "Plan tool is available only in plan mode. Run /plan first." };
			}
			return;
		}

		if (PLAN_BLOCKED_TOOLS.has(event.toolName)) {
			return {
				block: true,
				reason: `Plan mode: ${event.toolName} is off the table until plan mode is turned off. Research, publish the plan with the plan tool and wait for the user's go-ahead (F3 / /plan off enables edits).`,
			};
		}

		if (event.toolName === "bash") {
			const command =
				typeof (event.input as any)?.command === "string" ? String((event.input as any).command) : "";
			const verdict = checkPlanSafety(command);
			if (!verdict.ok) {
				return {
					block: true,
					reason: `Plan mode safety guard blocked this command (${verdict.reason}). Most commands are allowed; only destructive or irreversible actions are blocked. Ask the user or switch to normal mode (F3 / /plan off) if this is intentional.\nCommand: ${command.slice(0, 240)}`,
				};
			}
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
		description: "Toggle plan mode",
		handler: async (ctx: any) => togglePlanMode(ctx),
	});

	pi.registerShortcut(Key.f4, {
		description: "View plan",
		handler: async (ctx: any) => openPlanMenu(ctx),
	});

	pi.registerCommand("plan", {
		description: "Plan mode: plan first, edit/write disabled; F3 — toggle; F4 — plan menu; Ctrl+Alt+O — exit",
		getArgumentCompletions: (prefix: string) => {
			const items = ["view", "on", "off", "status", "clear"]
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
				if (!planActive) {
					ctx.ui.notify("plan · plan mode is already off", "info");
					return;
				}
				disablePlanMode(ctx);
				return;
			}

			if (lower === "on" || lower === "enable" || lower === "start") {
				if (!planActive) enablePlanMode(ctx);
				return;
			}

			if (lower === "view" || lower === "show" || lower === "open") {
				await openPlanMenu(ctx);
				return;
			}

			if (lower === "status") {
				const steps = countSteps(plan);
				const state = planActive ? "plan mode on" : "plan mode off";
				const planInfo = plan.trim()
					? `plan: ${title || "untitled"}${steps ? ` · ${pluralEn(steps, "step")}` : ""}`
					: "no plan yet";
				ctx.ui.notify(`plan · ${state} · ${planInfo}`, "info");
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
			if (!planActive) enablePlanMode(ctx, true);
			const message = raw;
			if (typeof ctx.isIdle === "function" ? ctx.isIdle() : true) {
				pi.sendUserMessage(message);
			} else {
				pi.sendUserMessage(message, { deliverAs: "followUp" });
			}
		},
	});
}
