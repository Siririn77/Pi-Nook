/**
 * Cockpit overlays: Control Center, model/thinking pickers, tools panel, help.
 * All overlays are English, mouse + keyboard driven and close before the next
 * overlay / editor / confirm is opened.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	Key,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	type Component,
} from "@earendil-works/pi-tui";
import {
	HitMap,
	bgAnsiFor,
	chip,
	firstLine,
	fitField,
	frameBody,
	frameBottom,
	frameFooter,
	frameHeader,
	frameRule,
	frameTop,
	hint,
	inlineText,
	modalMetrics,
	paintPanelLine,
	paintPanelLines,
	padStyled,
	pill,
	pluralEn,
	progressBar,
	scrollbarChars,
	themeKey,
	wrapPlain,
} from "./kit.ts";
import type { TodoStats } from "./bridge.ts";
import { getBridge } from "./bridge.ts";

export interface DashboardData {
	phaseIcon: string;
	phaseLabel: string;
	detail: string;
	elapsedMs: number | null;
	busy: boolean;
	turn: number;
	model: string;
	provider: string;
	thinking: string;
	ctxPercent: number | null;
	ctxTokens: number | null;
	ctxWindow: number | null;
	planActive: boolean;
	planSteps: number;
	planTitle: string;
	planUpdated: number | null;
	planHas: boolean;
	memoryFiles: number;
	memoryChars: number;
	memoryUpdated: number | null;
	todo: TodoStats;
	toolsActive: number;
	toolsTotal: number;
	queueCount: number;
	lastError: string | null;
	branch: string;
	sessionName: string;
	cwd: string;
	themeName: string;
}

export interface CenterAction {
	id: string;
	group: string;
	label: string;
	hint?: string;
	disabledReason?: string;
}

export interface CenterDeps {
	pi: ExtensionAPI;
	getDashboard: () => DashboardData;
	getActions: () => CenterAction[];
	runAction: (action: string, ctx: ExtensionContext) => Promise<void>;
	notify: (message: string, type?: "info" | "warning" | "error") => void;
}

interface FooterButtonSpec {
	id: string;
	label: string;
	active?: boolean;
	disabled?: boolean;
}

function footerButtons(
	theme: any,
	buttons: FooterButtonSpec[],
	hovered: string | null,
	pressed: string | null,
): { text: string; width: number; regions: Array<{ id: string; start: number; end: number; disabled?: boolean }> } {
	let text = "";
	let x = 0;
	const regions: Array<{ id: string; start: number; end: number; disabled?: boolean }> = [];
	for (let i = 0; i < buttons.length; i++) {
		const b = buttons[i]!;
		if (i > 0) {
			text += theme.fg("dim", " ");
			x += 1;
		}
		let state: Parameters<typeof pill>[2] = b.active ? "active" : b.disabled ? "disabled" : "idle";
		if (!b.active && !b.disabled) {
			if (pressed === b.id) state = "pressed";
			else if (hovered === b.id) state = "hover";
		}
		const rendered = pill(theme, b.label, state);
		const plainW = visibleWidth(`[ ${b.label} ]`);
		regions.push({ id: b.id, start: x, end: x + plainW, disabled: b.disabled });
		text += rendered;
		x += plainW;
	}
	return { text, width: x, regions };
}

function compactNumber(n: number | null | undefined, suffix = ""): string {
	if (n == null) return "—";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M${suffix}`;
	if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}K${suffix}`;
	return `${n}${suffix}`;
}

function formatClock(ts: number | null): string {
	if (!ts) return "—";
	const d = new Date(ts);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function selectableLine(theme: any, content: string, contentW: number, selected: boolean): string {
	const padded = padStyled(truncateToWidth(content, contentW), contentW);
	if (!selected) return padded;
	const bg = bgAnsiFor(theme, "selectedBg");
	return bg ? paintPanelLine(bg, padded, contentW) : theme.inverse(padded);
}

// ---------------------------------------------------------------------------
// Control Center
// ---------------------------------------------------------------------------

export class ControlCenterMenu implements Component {
	private readonly tui: any;
	private readonly getTheme: () => any;
	private readonly deps: CenterDeps;
	private readonly close: (result?: string) => void;

	private actions: CenterAction[] = [];
	private selected = 0;
	private scroll = 0;
	private cachedKey = "";
	private cachedLines: string[] = [];
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;
	private lastWidth = 0;
	private viewport = 1;
	private maxScroll = 0;
	private itemLineStart: number[] = [];
	private lineOwners: number[] = [];
	private visibleRows: number[] = [];

	constructor(tui: any, getTheme: () => any, deps: CenterDeps, close: (result?: string) => void) {
		this.tui = tui;
		this.getTheme = getTheme;
		this.deps = deps;
		this.close = close;
		this.actions = deps.getActions();
		const preferred = this.actions.findIndex((a) => a.id === "stop" || a.id === "todo");
		this.selected = preferred >= 0 ? preferred : 0;
	}

	invalidate(): void {
		this.cachedKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	private dashboardLines(data: DashboardData, theme: any, width: number): string[] {
		const lines: string[] = [];
		// Every dashboard field is exactly one truncated line: wrapped values would
		// otherwise change the height of the left column.
		const push = (label: string, value: string, valueToken = "text") => {
			const labelText = theme.fg("muted", label);
			const room = Math.max(1, width - visibleWidth(label) - 1);
			const valueText = theme.fg(valueToken, inlineText(value, room));
			lines.push(truncateToWidth(`${labelText} ${valueText}`, width));
		};
		const phaseToken = data.phaseLabel === "ERROR" ? "error" : data.phaseLabel === "READY" ? "muted" : "accent";
		lines.push(
			truncateToWidth(
				`${theme.fg(phaseToken, `${data.phaseIcon} ${data.phaseLabel}`)}${data.detail ? ` ${theme.fg("dim", "·")} ${theme.fg("text", inlineText(data.detail, width))}` : ""}`,
				width,
			),
		);
		if (data.elapsedMs != null) push("elapsed", `${(data.elapsedMs / 1000).toFixed(1)}s${data.turn ? ` · turn ${data.turn}` : ""}`);
		lines.push(theme.fg("borderMuted", "─".repeat(width)));
		push("model", `${data.model}${data.thinking && data.thinking !== "off" ? ` · ${data.thinking}` : ""}`);
		const ctxBar = progressBar(data.ctxPercent ?? 0, Math.min(14, Math.max(5, width - 18)), theme);
		push("context", `${data.ctxPercent != null ? `${Math.round(data.ctxPercent)}%` : "—"} ${ctxBar} ${compactNumber(data.ctxWindow)}`);
		lines.push(theme.fg("borderMuted", "─".repeat(width)));
		if (data.planActive || data.planHas) {
			push(
				"plan",
				`${data.planActive ? "● mode on" : "○ saved"}${data.planSteps ? ` · ${data.planSteps} ${pluralEn(data.planSteps, "step")}` : ""}${data.planTitle ? ` · ${inlineText(data.planTitle, Math.max(8, width - 20))}` : ""}`,
				"text",
			);
		} else {
			push("plan", "none", "muted");
		}
		push("memory", `${pluralEn(data.memoryFiles, "file")} · ${data.memoryChars} chars`, "text");
		const todo = data.todo;
		if (todo.total > 0) {
			const bar = progressBar(todo.percent, Math.min(12, Math.max(5, width - 20)), theme);
			push("todo", `${todo.done}/${todo.total} · ${bar} ${todo.percent}%`);
			if (todo.current) {
				push(
					"current",
					`#${todo.current.id} ${inlineText(todo.current.title, Math.max(10, width - 11))}`,
					todo.current.status === "blocked" ? "error" : "text",
				);
			}
			if (todo.lastReport) {
				push(
					"report",
					`#${todo.lastReport.id} ${inlineText(todo.lastReport.report, Math.max(10, width - 10))}`,
					todo.lastReport.status === "blocked" ? "error" : "muted",
				);
			}
		} else {
			push("todo", "no tasks yet", "muted");
		}
		lines.push(theme.fg("borderMuted", "─".repeat(width)));
		push("tools", `${data.toolsActive}/${data.toolsTotal} active`, "text");
		if (data.queueCount > 0) push("queue", `${data.queueCount} pending ${pluralEn(data.queueCount, "message")}`, "muted");
		if (data.lastError) push("last error", inlineText(data.lastError, Math.max(8, width - 12)), "error");
		lines.push(
			truncateToWidth(
				`${theme.fg("muted", "workspace")} ${theme.fg("dim", "·")} ${theme.fg("muted", inlineText(data.sessionName || "untitled", 22))}${data.branch ? theme.fg("dim", ` · ${data.branch}`) : ""}`,
				width,
			),
		);
		lines.push(truncateToWidth(`${theme.fg("muted", "cwd")} ${theme.fg("dim", inlineText(data.cwd, Math.max(8, width - 5)))}`, width));
		return lines;
	}

	private buildActions(theme: any, data: DashboardData, rightW: number): { lines: string[]; owners: number[]; itemStarts: number[] } {
		const lines: string[] = [];
		const owners: number[] = [];
		const itemStarts: number[] = [];
		const currentGroup = { name: "" };
		this.actions.forEach((action, index) => {
			if (action.group !== currentGroup.name) {
				currentGroup.name = action.group;
				if (lines.length > 0) {
					lines.push("");
					owners.push(-1);
				}
				lines.push(theme.bold(theme.fg("muted", action.group.toUpperCase())));
				owners.push(-1);
			}
			itemStarts[index] = lines.length;
			const selected = index === this.selected;
			const prefix = selected ? theme.fg("accent", "▌ ") : theme.fg("dim", "  ");
			const badge = action.disabledReason ? theme.fg("muted", " —") : "";
			const hintText = action.hint ? ` ${theme.fg("dim", action.hint)}` : "";
			const labelText =
				action.disabledReason
					? theme.fg("muted", action.label)
					: selected
						? theme.fg("text", action.label)
						: theme.fg("text", action.label);
			let line = `${prefix}${labelText}${hintText}${badge}`;
			if (action.disabledReason && selected) {
				line = theme.fg("muted", action.label) + theme.fg("dim", "  ·  ") + theme.fg("muted", action.disabledReason);
				line = `${prefix}${line}`;
			}
			lines.push(selectableLine(theme, line, rightW, selected));
			owners.push(index);
		});
		return { lines, owners, itemStarts };
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.getTheme();
		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const data = this.deps.getDashboard();
		const actions = this.deps.getActions();
		this.actions = actions;
		if (this.selected >= actions.length) this.selected = Math.max(0, actions.length - 1);

		const wide = w >= 88;
		const metrics = modalMetrics(rows);
		const bodyRows = metrics.bodyRows;
		const innerW = Math.max(1, w - 4);
		const leftW = wide ? Math.max(28, Math.min(42, Math.floor(innerW * 0.36))) : 0;
		const rightW = wide ? Math.max(24, innerW - leftW - 3) : innerW;
		const dashboard = wide ? this.dashboardLines(data, theme, leftW) : [];
		const actionBlock = this.buildActions(theme, data, rightW);
		// Fixed body height: dashboard/todo/report/error/queue changes never resize
		// the Control Center; actions scroll inside the constant viewport.
		const viewport = bodyRows;
		const maxScroll = Math.max(0, actionBlock.lines.length - viewport);

		// Keep selected action visible in action scroll
		const selStart = actionBlock.itemStarts[this.selected] ?? 0;
		const selEnd = selStart;
		if (selStart < this.scroll) this.scroll = selStart;
		if (selEnd >= this.scroll + viewport) this.scroll = Math.max(0, selEnd - viewport + 1);
		this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));

		const phaseToken = data.phaseLabel === "ERROR" ? "error" : data.phaseLabel === "READY" ? "muted" : "accent";
		const rightHeader =
			theme.fg(phaseToken, `${data.phaseIcon} ${data.phaseLabel}`) +
			theme.fg("dim", " · ") +
			theme.fg("muted", inlineText(data.model, 24)) +
			theme.fg("dim", " · ") +
			theme.fg("muted", `ctx ${data.ctxPercent != null ? `${Math.round(data.ctxPercent)}%` : "—"}`);

		const stateKey = [
			w,
			rows,
			bodyRows,
			themeKey(theme),
			this.selected,
			this.scroll,
			this.hoveredId ?? "",
			this.pressedId ?? "",
			JSON.stringify(data),
			actions.map((a) => `${a.id}:${a.label}:${a.disabledReason ?? ""}`).join("|"),
		].join("~");
		if (stateKey === this.cachedKey && this.cachedLines.length > 0) return this.cachedLines;
		this.cachedKey = stateKey;
		this.lastWidth = w;
		this.viewport = viewport;
		this.maxScroll = maxScroll;
		this.itemLineStart = actionBlock.itemStarts;
		this.lineOwners = actionBlock.owners;
		this.visibleRows = [];
		this.hits.clear();

		const lines: string[] = [];
		lines.push(frameTop(theme, w));
		lines.push(
			frameHeader(
				theme,
				w,
				`${theme.fg("accent", "◦")} ${theme.fg("accent", "C O N T R O L   C E N T E R")} ${theme.fg("dim", `· ${data.themeName === "exhibit-nocturne" ? "Nocturne" : data.themeName || "Theme"}`)}`,
				rightHeader,
			),
		);
		lines.push(frameRule(theme, w));

		const leftScroll = wide ? 0 : 0;
		for (let i = 0; i < viewport; i++) {
			const actionLineIndex = this.scroll + i;
			const actionRow = actionBlock.lines[actionLineIndex] ?? "";
			const owner = actionBlock.owners[actionLineIndex] ?? -1;
			const bodyRow = 3 + i;
			if (owner >= 0) {
				this.hits.add(bodyRow, 1, w - 1, "action", actions[owner]?.id, {
					disabled: Boolean(actions[owner]?.disabledReason),
					reason: actions[owner]?.disabledReason,
				});
				if (this.selected === owner) this.visibleRows.push(owner);
			}
			let content: string;
			if (wide) {
				const leftLine = dashboard[i] ?? "";
				const leftPadded = padStyled(truncateToWidth(leftLine, leftW), leftW);
				const divider = theme.fg("borderMuted", " │ ");
				content = `${leftPadded}${divider}${padStyled(truncateToWidth(actionRow, rightW), rightW)}`;
				// frame: │ space content(w-4) space │
				lines.push(
					`${theme.fg("border", "│")} ${padStyled(truncateToWidth(content, innerW), innerW)} ${theme.fg("border", "│")}`,
				);
			} else {
				lines.push(frameBody(theme, w, actionRow, ""));
			}
		}
		lines.push(frameRule(theme, w));

		// Footer
		const footerRow = 4 + viewport;
		const fb = footerButtons(
			theme,
			[
				{ id: "help", label: "Help" },
				{ id: "close", label: "Close" },
			],
			this.hoveredId,
			this.pressedId,
		);
		const footerLeft = fb.text;
		const footerRight =
			innerW - fb.width >= 24
				? theme.fg("dim", "↑↓ move · Enter run · Esc close")
				: theme.fg("dim", "Esc close");
		lines.push(frameFooter(theme, w, footerLeft, footerRight));
		this.hits.add(footerRow, 2, 2 + fb.width, "footer", "footer", {});
		for (const r of fb.regions) {
			this.hits.add(footerRow, 2 + r.start, 2 + r.end, r.id);
		}
		lines.push(frameBottom(theme, w));

		const painted = paintPanelLines(theme, lines, w, "userMessageBg");
		this.cachedLines = painted;
		return painted;
	}

	private activate(action: CenterAction): void {
		if (action.disabledReason) {
			this.deps.notify(action.disabledReason, "info");
			return;
		}
		if (action.id === "close") {
			this.close(undefined);
			return;
		}
		this.close(action.id);
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q" || data === "Q") {
			this.close(undefined);
			return;
		}
		if (matchesKey(data, Key.up) || data === "k") {
			this.selected = (this.selected - 1 + this.actions.length) % this.actions.length;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.down) || data === "j" || matchesKey(data, Key.tab)) {
			this.selected = (this.selected + 1) % this.actions.length;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.pageUp) || data === "b") {
			this.scroll = Math.max(0, this.scroll - Math.max(1, this.viewport - 1));
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.pageDown) || data === " " || data === "f") {
			this.scroll = Math.min(this.maxScroll, this.scroll + Math.max(1, this.viewport - 1));
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.home) || data === "g") {
			this.selected = 0;
			this.scroll = 0;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.end) || data === "G") {
			this.selected = Math.max(0, this.actions.length - 1);
			this.scroll = this.maxScroll;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
			const action = this.actions[this.selected];
			if (action) this.activate(action);
		}
	}

	handleMouse(event: any): any {
		if (!event) return undefined;
		if (event.type === "wheel") {
			const delta = event.wheelDelta ?? 0;
			if (delta !== 0) {
				this.scroll = Math.max(0, Math.min(this.maxScroll, this.scroll + (delta < 0 ? -3 : 3)));
				this.tui?.requestRender?.();
				return { handled: true };
			}
			return undefined;
		}
		if (event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "move") {
			if (hit && (hit.id === "help" || hit.id === "close")) {
				const id = `${hit.id}:${hit.payload ?? ""}`;
				if (this.hoveredId !== id) {
					this.hoveredId = id;
					this.tui?.requestRender?.();
				}
				return { handled: true };
			}
			return undefined;
		}
		if (event.type === "press") {
			if (!hit) return undefined;
			this.pressedId = `${hit.id}:${hit.payload ?? ""}`;
			return { handled: true };
		}
		if (event.type === "release") {
			if (!this.pressedId) return undefined;
			this.pressedId = null;
			return { handled: true };
		}
		if (event.type === "click") {
			this.pressedId = null;
			if (!hit) return undefined;
			if (hit.id === "action" && hit.payload) {
				const action = this.actions.find((a) => a.id === hit.payload);
				if (action) {
					this.selected = this.actions.indexOf(action);
					this.activate(action);
				}
				return { handled: true, render: true };
			}
			if (hit.id === "help") {
				this.close("help");
				return { handled: true, render: true };
			}
			if (hit.id === "close") {
				this.close(undefined);
				return { handled: true, render: true };
			}
			return { handled: true };
		}
		return undefined;
	}
}

export async function openControlCenter(ctx: ExtensionContext, deps: CenterDeps): Promise<void> {
	if (ctx.mode !== "tui") {
		const data = deps.getDashboard();
		ctx.ui.notify(
			`control center · ${data.phaseIcon} ${data.phaseLabel} · ${data.model} · ctx ${data.ctxPercent != null ? Math.round(data.ctxPercent) + "%" : "—"} · todo ${data.todo.done}/${data.todo.total}`,
			"info",
		);
		return;
	}
	const action = await ctx.ui.custom<string | undefined>(
		(tui, _theme, _kb, done) =>
			new ControlCenterMenu(
				tui,
				() => ctx.ui.theme,
				deps,
				(result) => done(result),
			),
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "92%",
				minWidth: 60,
				maxHeight: "88%",
				margin: 1,
			},
			blocked: { kind: "question", message: "Control Center" },
		},
	);
	if (action) {
		await deps.runAction(action, ctx);
	}
}

// ---------------------------------------------------------------------------
// Model picker
// ---------------------------------------------------------------------------

export class ModelPickerMenu implements Component {
	private readonly tui: any;
	private readonly getTheme: () => any;
	private readonly models: any[];
	private readonly currentId: string;
	private readonly close: (model?: any) => void;

	private query = "";
	private filtered: any[];
	private selected = 0;
	private scroll = 0;
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;
	private cachedKey = "";
	private cachedLines: string[] = [];
	private viewport = 1;
	private maxScroll = 0;

	constructor(tui: any, getTheme: () => any, models: any[], current: any, close: (model?: any) => void) {
		this.tui = tui;
		this.getTheme = getTheme;
		this.models = models;
		this.currentId = current ? `${current.provider}/${current.id}` : "";
		this.close = close;
		this.filtered = models.slice();
	}

	invalidate(): void {
		this.cachedKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	private refilter(): void {
		const q = this.query.trim().toLowerCase();
		this.filtered = q
			? this.models.filter((m) => `${m.provider}/${m.id} ${m.name ?? ""}`.toLowerCase().includes(q))
			: this.models.slice();
		this.selected = 0;
		this.scroll = 0;
	}

	private activate(model: any): void {
		if (model) this.close(model);
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.getTheme();
		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const metrics = modalMetrics(rows);
		const bodyRows = metrics.bodyRows;
		const listRows = Math.max(1, bodyRows - 1);
		const viewport = listRows;
		const maxScroll = Math.max(0, this.filtered.length - viewport);
		if (this.selected < this.scroll) this.scroll = this.selected;
		if (this.selected >= this.scroll + viewport) this.scroll = this.selected - viewport + 1;
		this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));

		const key = `${w}|${rows}|${bodyRows}|${themeKey(theme)}|${this.query}|${this.selected}|${this.scroll}|${this.filtered.length}|${this.hoveredId}|${this.pressedId}`;
		if (key === this.cachedKey && this.cachedLines.length > 0) return this.cachedLines;
		this.cachedKey = key;
		this.viewport = viewport;
		this.maxScroll = maxScroll;
		this.hits.clear();

		const innerW = Math.max(1, w - 4);
		const withScroll = w >= 52;
		const contentW = withScroll ? Math.max(1, w - 6) : innerW;
		const lines: string[] = [];
		lines.push(frameTop(theme, w));
		const currentLabel = this.currentId ? theme.fg("muted", inlineText(this.currentId, Math.max(10, innerW - 30))) : theme.fg("muted", "none");
		lines.push(
			frameHeader(
				theme,
				w,
				`${theme.fg("accent", "◦")} ${theme.fg("accent", "M O D E L")} ${theme.fg("dim", "·")} ${theme.fg("text", pluralEn(this.filtered.length, "model"))}`,
				theme.fg("dim", "current: ") + currentLabel,
			),
		);
		lines.push(frameRule(theme, w));
		// Search line
		const searchLabel = theme.fg("muted", "search ");
		const queryText = this.query ? theme.fg("text", this.query) : theme.fg("dim", "type to filter…");
		lines.push(frameBody(theme, w, `${searchLabel}${queryText}`, ""));
		// body rows: top 0, header 1, rule 2, search 3, list starts 4
		const bodyStart = 4;
		const bodyViewport = listRows;
		const scrollbarRowChars = scrollbarChars(theme, bodyViewport, Math.max(bodyViewport, this.filtered.length), this.scroll, maxScroll);
		if (this.filtered.length === 0) {
			const empty = theme.fg("muted", "No models match your search.");
			const centered = " ".repeat(Math.max(0, Math.floor((contentW - visibleWidth(empty)) / 2))) + empty;
			for (let i = 0; i < bodyViewport; i++) {
				lines.push(frameBody(theme, w, i === Math.floor(bodyViewport / 2) ? centered : "", withScroll ? scrollbarRowChars[i] ?? " " : ""));
			}
		} else {
			for (let i = 0; i < bodyViewport; i++) {
				const idx = this.scroll + i;
				const model = this.filtered[idx];
				if (!model) {
					lines.push(frameBody(theme, w, "", withScroll ? scrollbarRowChars[i] ?? " " : ""));
					continue;
				}
				const selected = idx === this.selected;
				const isCurrent = `${model.provider}/${model.id}` === this.currentId;
				const mark = isCurrent ? theme.fg("success", "✓") : selected ? theme.fg("accent", "▌") : " ";
				const provider = theme.fg("dim", `${model.provider}/`);
				const id = theme.fg(selected ? "text" : "text", model.id);
				const metaParts: string[] = [];
				if (model.contextWindow) metaParts.push(compactNumber(model.contextWindow, " ctx"));
				if (model.reasoning) metaParts.push("thinking");
				const meta = metaParts.length ? ` ${theme.fg("dim", "· " + metaParts.join(" · "))}` : "";
				const content = selectableLine(theme, `${mark} ${provider}${id}${meta}`, contentW, selected);
				if (selected) this.hits.add(bodyStart + i, 1, w - 1, "model", idx);
				else if (idx >= 0) this.hits.add(bodyStart + i, 1, w - 1, "model", idx);
				lines.push(frameBody(theme, w, content, withScroll ? scrollbarRowChars[i] ?? " " : ""));
			}
		}
		lines.push(frameRule(theme, w));
		const footerRow = bodyStart + bodyViewport + 1;
		const fb = footerButtons(
			theme,
			[
				{ id: "select", label: "Select" },
				{ id: "cancel", label: "Cancel" },
			],
			this.hoveredId,
			this.pressedId,
		);
		const footerRight = innerW - fb.width >= 28 ? theme.fg("dim", "↑↓ move · Enter select · Esc cancel") : theme.fg("dim", "Esc cancel");
		lines.push(frameFooter(theme, w, fb.text, footerRight));
		for (const r of fb.regions) this.hits.add(footerRow, 2 + r.start, 2 + r.end, r.id);
		lines.push(frameBottom(theme, w));

		const painted = paintPanelLines(theme, lines, w, "userMessageBg");
		this.cachedLines = painted;
		return painted;
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
			if (this.query) {
				this.query = "";
				this.refilter();
				this.invalidate();
				this.tui?.requestRender?.();
				return;
			}
			this.close(undefined);
			return;
		}
		if (matchesKey(data, Key.enter)) {
			this.activate(this.filtered[this.selected]);
			return;
		}
		if (matchesKey(data, Key.up)) {
			if (this.selected > 0) this.selected--;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.down)) {
			if (this.selected < this.filtered.length - 1) this.selected++;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.pageUp)) {
			this.selected = Math.max(0, this.selected - Math.max(1, this.viewport - 2));
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.pageDown)) {
			this.selected = Math.min(Math.max(0, this.filtered.length - 1), this.selected + Math.max(1, this.viewport - 2));
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.backspace)) {
			if (this.query) {
				this.query = this.query.slice(0, -1);
				this.refilter();
				this.invalidate();
				this.tui?.requestRender?.();
			}
			return;
		}
		if (data.length === 1 && data.charCodeAt(0) >= 32) {
			this.query += data;
			this.refilter();
			this.invalidate();
			this.tui?.requestRender?.();
		}
	}

	handleMouse(event: any): any {
		if (!event) return undefined;
		if (event.type === "wheel") {
			const delta = event.wheelDelta ?? 0;
			if (delta !== 0) {
				this.selected = Math.max(0, Math.min(Math.max(0, this.filtered.length - 1), this.selected + (delta < 0 ? -3 : 3)));
				this.tui?.requestRender?.();
				return { handled: true };
			}
			return undefined;
		}
		if (event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "move") {
			if (hit && (hit.id === "select" || hit.id === "cancel")) {
				const id = hit.id;
				if (this.hoveredId !== id) {
					this.hoveredId = id;
					this.tui?.requestRender?.();
				}
				return { handled: true };
			}
			if (hit && hit.id === "model" && typeof hit.payload === "number") {
				if (this.selected !== hit.payload) {
					this.selected = hit.payload;
					this.tui?.requestRender?.();
				}
				return { handled: true };
			}
			return undefined;
		}
		if (event.type === "press") {
			if (!hit) return undefined;
			this.pressedId = `${hit.id}:${hit.payload ?? ""}`;
			return { handled: true };
		}
		if (event.type === "release") {
			if (!this.pressedId) return undefined;
			this.pressedId = null;
			return { handled: true };
		}
		if (event.type === "click") {
			this.pressedId = null;
			if (!hit) return undefined;
			if (hit.id === "cancel") {
				this.close(undefined);
				return { handled: true, render: true };
			}
			if (hit.id === "select") {
				this.activate(this.filtered[this.selected]);
				return { handled: true, render: true };
			}
			if (hit.id === "model" && typeof hit.payload === "number") {
				const idx = hit.payload;
				if (this.selected === idx) this.activate(this.filtered[idx]);
				else {
					this.selected = idx;
					this.tui?.requestRender?.();
				}
				return { handled: true, render: true };
			}
			return { handled: true };
		}
		return undefined;
	}
}

export async function openModelPicker(ctx: ExtensionContext, pi: ExtensionAPI): Promise<any | undefined> {
	const models: any[] = (() => {
		const scoped = (ctx as any).scopedModels as any[] | undefined;
		if (Array.isArray(scoped) && scoped.length > 0) {
			return scoped.map((s) => (s.model ? s.model : s)).filter(Boolean);
		}
		try {
			const available = ctx.modelRegistry?.getAvailable?.();
			if (Array.isArray(available)) return available;
		} catch {
			// fall through
		}
		try {
			const all = ctx.modelRegistry?.getAll?.();
			if (Array.isArray(all)) return all;
		} catch {
			// ignore
		}
		return [];
	})();
	if (ctx.mode !== "tui") {
		ctx.ui.notify(`model · ${ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "none"} · ${models.length} available`, "info");
		return undefined;
	}
	if (models.length === 0) {
		ctx.ui.notify("No models available.", "warning");
		return undefined;
	}
	return await ctx.ui.custom<any | undefined>(
		(tui, _theme, _kb, done) =>
			new ModelPickerMenu(
				tui,
				() => ctx.ui.theme,
				models,
				ctx.model,
				(model) => done(model),
			),
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "78%",
				minWidth: 52,
				maxHeight: "86%",
				margin: 1,
			},
			blocked: { kind: "question", message: "Model" },
		},
	);
}

// ---------------------------------------------------------------------------
// Thinking picker
// ---------------------------------------------------------------------------

const THINKING_LEVELS: Array<{ level: string; description: string }> = [
	{ level: "off", description: "No extended thinking" },
	{ level: "minimal", description: "Shortest reasoning" },
	{ level: "low", description: "Light reasoning" },
	{ level: "medium", description: "Balanced reasoning" },
	{ level: "high", description: "Deep reasoning" },
	{ level: "xhigh", description: "Very deep reasoning" },
	{ level: "max", description: "Maximum reasoning budget" },
];

export class ThinkingPickerMenu implements Component {
	private readonly tui: any;
	private readonly getTheme: () => any;
	private readonly current: string;
	private readonly reasoning: boolean;
	private readonly close: (level?: string) => void;
	private selected: number;
	private scroll = 0;
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;
	private cachedKey = "";
	private cachedLines: string[] = [];

	constructor(tui: any, getTheme: () => any, current: string, reasoning: boolean, close: (level?: string) => void) {
		this.tui = tui;
		this.getTheme = getTheme;
		this.current = current;
		this.reasoning = reasoning;
		this.close = close;
		const idx = THINKING_LEVELS.findIndex((l) => l.level === current);
		this.selected = idx >= 0 ? idx : 0;
	}

	invalidate(): void {
		this.cachedKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.getTheme();
		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const metrics = modalMetrics(rows);
		const bodyRows = metrics.bodyRows;
		const innerW = Math.max(1, w - 4);
		const bodyViewport = bodyRows;
		const maxScroll = Math.max(0, THINKING_LEVELS.length - bodyViewport);
		if (this.selected < this.scroll) this.scroll = this.selected;
		if (this.selected >= this.scroll + bodyViewport) this.scroll = this.selected - bodyViewport + 1;
		this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));
		const key = `${w}|${rows}|${bodyRows}|${themeKey(theme)}|${this.current}|${this.reasoning}|${this.selected}|${this.scroll}|${this.hoveredId}|${this.pressedId}`;
		if (key === this.cachedKey && this.cachedLines.length > 0) return this.cachedLines;
		this.cachedKey = key;
		this.hits.clear();
		const lines: string[] = [];
		lines.push(frameTop(theme, w));
		lines.push(
			frameHeader(
				theme,
				w,
				`${theme.fg("accent", "◦")} ${theme.fg("accent", "T H I N K I N G")} ${theme.fg("dim", "·")} ${theme.fg("text", this.current)}`,
				theme.fg("muted", this.reasoning ? "reasoning model" : "non-reasoning model"),
			),
		);
		lines.push(frameRule(theme, w));
		for (let i = 0; i < bodyViewport; i++) {
			const idx = this.scroll + i;
			const entry = THINKING_LEVELS[idx];
			if (!entry) {
				lines.push(frameBody(theme, w, "", ""));
				continue;
			}
			const selected = idx === this.selected;
			const isCurrent = entry.level === this.current;
			const mark = isCurrent ? theme.fg("success", "✓") : selected ? theme.fg("accent", "▌") : " ";
			const label = `${mark} ${theme.fg("text", entry.level.padEnd(8))} ${theme.fg("muted", entry.description)}`;
			const content = selectableLine(theme, label, innerW, selected);
			this.hits.add(3 + i, 1, w - 1, "level", idx);
			lines.push(frameBody(theme, w, content, ""));
		}
		lines.push(frameRule(theme, w));
		const footerRow = 3 + bodyViewport + 1;
		const fb = footerButtons(
			theme,
			[
				{ id: "select", label: "Select" },
				{ id: "cancel", label: "Cancel" },
			],
			this.hoveredId,
			this.pressedId,
		);
		const footerRight = innerW - fb.width >= 24 ? theme.fg("dim", "↑↓ · Enter · Esc") : theme.fg("dim", "Esc");
		lines.push(frameFooter(theme, w, fb.text, footerRight));
		for (const r of fb.regions) this.hits.add(footerRow, 2 + r.start, 2 + r.end, r.id);
		lines.push(frameBottom(theme, w));
		const painted = paintPanelLines(theme, lines, w, "userMessageBg");
		this.cachedLines = painted;
		return painted;
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q" || data === "Q") {
			this.close(undefined);
			return;
		}
		if (matchesKey(data, Key.up) || data === "k") {
			this.selected = (this.selected - 1 + THINKING_LEVELS.length) % THINKING_LEVELS.length;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.down) || data === "j") {
			this.selected = (this.selected + 1) % THINKING_LEVELS.length;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
			this.close(THINKING_LEVELS[this.selected]?.level);
		}
	}

	handleMouse(event: any): any {
		if (!event || event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "move") {
			if (hit && (hit.id === "select" || hit.id === "cancel" || hit.id === "level")) {
				const id = `${hit.id}:${hit.payload ?? ""}`;
				if (this.hoveredId !== id) {
					this.hoveredId = id;
					if (hit.id === "level" && typeof hit.payload === "number") this.selected = hit.payload;
					this.tui?.requestRender?.();
				}
				return { handled: true };
			}
			return undefined;
		}
		if (event.type === "press") {
			if (!hit) return undefined;
			this.pressedId = `${hit.id}:${hit.payload ?? ""}`;
			return { handled: true };
		}
		if (event.type === "release") {
			if (!this.pressedId) return undefined;
			this.pressedId = null;
			return { handled: true };
		}
		if (event.type === "click") {
			this.pressedId = null;
			if (!hit) return undefined;
			if (hit.id === "cancel") {
				this.close(undefined);
				return { handled: true, render: true };
			}
			if (hit.id === "select") {
				this.close(THINKING_LEVELS[this.selected]?.level);
				return { handled: true, render: true };
			}
			if (hit.id === "level" && typeof hit.payload === "number") {
				const idx = hit.payload;
				if (this.selected === idx) this.close(THINKING_LEVELS[idx]?.level);
				else {
					this.selected = idx;
					this.tui?.requestRender?.();
				}
				return { handled: true, render: true };
			}
			return { handled: true };
		}
		return undefined;
	}
}

export async function openThinkingPicker(ctx: ExtensionContext, pi: ExtensionAPI): Promise<string | undefined> {
	const current = (() => {
		try {
			return pi.getThinkingLevel();
		} catch {
			return ctx.thinkingLevel ?? "off";
		}
	})();
	if (ctx.mode !== "tui") {
		ctx.ui.notify(`thinking · ${current}`, "info");
		return undefined;
	}
	return await ctx.ui.custom<string | undefined>(
		(tui, _theme, _kb, done) =>
			new ThinkingPickerMenu(
				tui,
				() => ctx.ui.theme,
				current,
				Boolean(ctx.model?.reasoning),
				(level) => done(level),
			),
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "64%",
				minWidth: 52,
				maxHeight: "86%",
				margin: 1,
			},
			blocked: { kind: "question", message: "Thinking" },
		},
	);
}

// ---------------------------------------------------------------------------
// Tools panel
// ---------------------------------------------------------------------------

export class ToolsPanelMenu implements Component {
	private readonly tui: any;
	private readonly getTheme: () => any;
	private readonly ctx: ExtensionContext;
	private readonly pi: ExtensionAPI;
	private readonly close: () => void;
	private readonly tools: any[];
	private readonly active: Set<string>;
	private readonly planLocked: boolean;
	private selected = 0;
	private scroll = 0;
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;
	private cachedKey = "";
	private cachedLines: string[] = [];
	private viewport = 1;
	private maxScroll = 0;
	private bodyStart = 3;
	private footerRow = 10;

	constructor(tui: any, getTheme: () => any, ctx: ExtensionContext, pi: ExtensionAPI, close: () => void) {
		this.tui = tui;
		this.getTheme = getTheme;
		this.ctx = ctx;
		this.pi = pi;
		this.close = close;
		const all = (() => {
			try {
				return pi.getAllTools() as any[];
			} catch {
				return [];
			}
		})();
		const order = (name: string) => (name === "plan" ? 3 : name === "todo" || name === "memory" ? 2 : 0);
		this.tools = all.slice().sort((a, b) => {
			const oa = order(a.name);
			const ob = order(b.name);
			if (oa !== ob) return oa - ob;
			return String(a.name).localeCompare(String(b.name));
		});
		this.active = new Set((() => {
			try {
				return pi.getActiveTools();
			} catch {
				return [];
			}
		})());
		this.planLocked = Boolean(getBridge().plan?.info().active);
	}

	invalidate(): void {
		this.cachedKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	private lockReason(toolName: string): string | undefined {
		if (toolName === "plan") return "Managed by plan mode";
		if (this.planLocked) return "Tools are fixed in plan mode";
		return undefined;
	}

	private toggleTool(name: string): void {
		const reason = this.lockReason(name);
		if (reason) {
			this.ctx.ui.notify(reason, "info");
			return;
		}
		if (this.active.has(name)) this.active.delete(name);
		else this.active.add(name);
		try {
			const active = this.tools.filter((t) => this.active.has(t.name)).map((t) => t.name);
			this.pi.setActiveTools(active);
		} catch {
			// ignore
		}
		this.invalidate();
		this.tui?.requestRender?.();
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.getTheme();
		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const metrics = modalMetrics(rows);
		const bodyRows = metrics.bodyRows;
		const innerW = Math.max(1, w - 4);
		const withScroll = w >= 52;
		const contentW = withScroll ? Math.max(1, w - 6) : innerW;
		const total = this.tools.length;
		const viewport = bodyRows;
		const maxScroll = Math.max(0, total - viewport);
		if (this.selected < this.scroll) this.scroll = this.selected;
		if (this.selected >= this.scroll + viewport) this.scroll = this.selected - viewport + 1;
		this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));

		const expanded = Boolean(this.ctx.ui.getToolsExpanded());
		const key = `${w}|${rows}|${bodyRows}|${themeKey(theme)}|${this.selected}|${this.scroll}|${Array.from(this.active).sort().join(",")}|${this.planLocked}|${expanded}|${this.hoveredId}|${this.pressedId}`;
		if (key === this.cachedKey && this.cachedLines.length > 0) return this.cachedLines;
		this.cachedKey = key;
		this.viewport = viewport;
		this.maxScroll = maxScroll;
		this.hits.clear();

		const lines: string[] = [];
		lines.push(frameTop(theme, w));
		lines.push(
			frameHeader(
				theme,
				w,
				`${theme.fg("accent", "◦")} ${theme.fg("accent", "T O O L S")} ${theme.fg("dim", "·")} ${theme.fg("text", `${Array.from(this.active).length}/${total} active`)}`,
				this.planLocked ? theme.fg("accent", "● plan mode · locked") : theme.fg("muted", "Space / click to toggle"),
			),
		);
		lines.push(frameRule(theme, w));
		this.bodyStart = 3;

		const scrollChars = withScroll ? scrollbarChars(theme, viewport, total, this.scroll, maxScroll) : [];
		for (let i = 0; i < viewport; i++) {
			const idx = this.scroll + i;
			const tool = this.tools[idx];
			if (!tool) {
				lines.push(frameBody(theme, w, "", withScroll ? scrollChars[i] ?? " " : ""));
				continue;
			}
			const selected = idx === this.selected;
			const reason = this.lockReason(tool.name);
			const checked = this.active.has(tool.name);
			const mark = selected ? theme.fg("accent", "▌") : " ";
			const box = checked ? theme.fg("success", "[x]") : theme.fg("dim", "[ ]");
			const name = theme.fg(reason ? "muted" : "text", tool.name);
			const src = (() => {
				try {
					const source = tool.sourceInfo?.source;
					if (source === "builtin") return "builtin";
					if (source === "extension") return "extension";
					return source ? String(source) : "";
				} catch {
					return "";
				}
			})();
			const meta = src ? ` ${theme.fg("dim", `· ${src}`)}` : "";
			const desc = tool.description ? ` ${theme.fg("muted", inlineText(tool.description, Math.max(10, contentW - 28)))}` : "";
			let line = `${mark} ${box} ${name}${meta}${desc}`;
			if (reason && selected) line = `${mark} ${box} ${theme.fg("muted", tool.name)} ${theme.fg("muted", `— ${reason}`)}`;
			const content = selectableLine(theme, line, contentW, selected);
			this.hits.add(this.bodyStart + i, 1, w - 1, "tool", idx);
			lines.push(frameBody(theme, w, content, withScroll ? scrollChars[i] ?? " " : ""));
		}
		lines.push(frameRule(theme, w));
		const footerRow = this.bodyStart + viewport + 1;
		this.footerRow = footerRow;
		const fb = footerButtons(
			theme,
			[
				{ id: "output", label: fitField(`Output: ${expanded ? "expanded" : "collapsed"}`, 17, "center") },
				{ id: "close", label: "Close" },
			],
			this.hoveredId,
			this.pressedId,
		);
		const footerRight = innerW - fb.width >= 22 ? theme.fg("dim", "↑↓ · Space toggle · Esc") : theme.fg("dim", "Esc");
		lines.push(frameFooter(theme, w, fb.text, footerRight));
		for (const r of fb.regions) this.hits.add(footerRow, 2 + r.start, 2 + r.end, r.id);
		lines.push(frameBottom(theme, w));

		const painted = paintPanelLines(theme, lines, w, "userMessageBg");
		this.cachedLines = painted;
		return painted;
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q" || data === "Q") {
			this.close();
			return;
		}
		if (matchesKey(data, Key.up) || data === "k") {
			this.selected = (this.selected - 1 + this.tools.length) % Math.max(1, this.tools.length);
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.down) || data === "j") {
			this.selected = (this.selected + 1) % Math.max(1, this.tools.length);
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.pageUp) || data === "b") {
			this.scroll = Math.max(0, this.scroll - Math.max(1, this.viewport - 1));
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.pageDown)) {
			this.scroll = Math.min(this.maxScroll, this.scroll + Math.max(1, this.viewport - 1));
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.space) || data === " ") {
			const tool = this.tools[this.selected];
			if (tool) this.toggleTool(tool.name);
			return;
		}
		if (data === "o" || data === "O") {
			this.ctx.ui.setToolsExpanded(!this.ctx.ui.getToolsExpanded());
			this.invalidate();
			this.tui?.requestRender?.();
		}
	}

	handleMouse(event: any): any {
		if (!event) return undefined;
		if (event.type === "wheel") {
			const delta = event.wheelDelta ?? 0;
			if (delta !== 0) {
				this.scroll = Math.max(0, Math.min(this.maxScroll, this.scroll + (delta < 0 ? -3 : 3)));
				this.tui?.requestRender?.();
				return { handled: true };
			}
			return undefined;
		}
		if (event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "move") {
			if (hit && (hit.id === "output" || hit.id === "close")) {
				if (this.hoveredId !== hit.id) {
					this.hoveredId = hit.id;
					this.tui?.requestRender?.();
				}
				return { handled: true };
			}
			if (hit && hit.id === "tool" && typeof hit.payload === "number") {
				if (this.selected !== hit.payload) {
					this.selected = hit.payload;
					this.tui?.requestRender?.();
				}
				return { handled: true };
			}
			return undefined;
		}
		if (event.type === "press") {
			if (!hit) return undefined;
			this.pressedId = `${hit.id}:${hit.payload ?? ""}`;
			return { handled: true };
		}
		if (event.type === "release") {
			if (!this.pressedId) return undefined;
			this.pressedId = null;
			return { handled: true };
		}
		if (event.type === "click") {
			this.pressedId = null;
			if (!hit) return undefined;
			if (hit.id === "close") {
				this.close();
				return { handled: true, render: true };
			}
			if (hit.id === "output") {
				this.ctx.ui.setToolsExpanded(!this.ctx.ui.getToolsExpanded());
				this.tui?.requestRender?.();
				return { handled: true, render: true };
			}
			if (hit.id === "tool" && typeof hit.payload === "number") {
				const tool = this.tools[hit.payload];
				if (tool) {
					this.selected = hit.payload;
					this.toggleTool(tool.name);
				}
				return { handled: true, render: true };
			}
			return { handled: true };
		}
		return undefined;
	}
}

export async function openToolsPanel(ctx: ExtensionContext, pi: ExtensionAPI): Promise<void> {
	if (ctx.mode !== "tui") {
		const all = (() => {
			try {
				return pi.getAllTools();
			} catch {
				return [];
			}
		})();
		const active = (() => {
			try {
				return pi.getActiveTools();
			} catch {
				return [];
			}
		})();
		ctx.ui.notify(`tools · ${active.length}/${all.length} active · ${active.join(", ")}`, "info");
		return;
	}
	await ctx.ui.custom<void>(
		(tui, _theme, _kb, done) =>
			new ToolsPanelMenu(
				tui,
				() => ctx.ui.theme,
				ctx,
				pi,
				() => done(),
			),
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "82%",
				minWidth: 52,
				maxHeight: "86%",
				margin: 1,
			},
			blocked: { kind: "question", message: "Tools" },
		},
	);
}

// ---------------------------------------------------------------------------
// Help overlay
// ---------------------------------------------------------------------------

export class HelpMenu implements Component {
	private readonly tui: any;
	private readonly getTheme: () => any;
	private readonly close: () => void;
	private scroll = 0;
	private lastWidth = 0;
	private cacheKey = "";
	private cachedLines: string[] = [];
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;
	private viewport = 1;
	private maxScroll = 0;

	constructor(tui: any, getTheme: () => any, close: () => void) {
		this.tui = tui;
		this.getTheme = getTheme;
		this.close = close;
	}

	invalidate(): void {
		this.cacheKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	private buildContent(theme: any, contentW: number): string[] {
		const lines: string[] = [];
		const heading = (s: string) => theme.bold(theme.fg("accent", s));
		const addItem = (label: string, text: string) => {
			const paddedLabel = label.padEnd(16);
			const plain = `${paddedLabel} ${text}`;
			if (visibleWidth(plain) <= contentW) {
				lines.push(`${theme.fg("accent", paddedLabel)} ${theme.fg("text", text)}`);
				return;
			}
			lines.push(theme.fg("accent", paddedLabel));
			for (const l of wrapPlain(text, Math.max(8, contentW - 2))) lines.push(`  ${theme.fg("muted", l)}`);
		};
		lines.push(heading("BUTTONS"));
		const buttonRows: Array<[string, string]> = [
			["Stop", "Interrupt the running agent (busy only)"],
			["Plan", "Toggle plan mode (research only); badge shows steps"],
			["Memory", "Open the memory viewer/editor"],
			["Todo", "Open the detailed todo list and reports"],
			["Model", "Switch the model"],
			["Thinking", "Change thinking level"],
			["Tools", "Enable/disable tools and toggle output"],
			["Center", "Open this control center dashboard"],
			["Output", "Expand or collapse tool output"],
			["New chat", "Start a new session (current one is saved)"],
			["Compact", "Compact context (when idle)"],
			["Reload", "Reload extensions, themes and prompts (when idle)"],
			["Help", "Show this help"],
		];
		for (const [label, text] of buttonRows) addItem(label, text);
		lines.push("");
		lines.push(heading("SHORTCUTS"));
		const shortcuts: Array<[string, string]> = [
			["F1", "Open Control Center"],
			["F2", "Open Todo list"],
			["F3", "Toggle plan mode"],
			["F4", "View plan"],
			["Ctrl+Alt+P", "Toggle plan mode"],
			["Ctrl+Alt+O", "Exit plan mode"],
			["Ctrl+Alt+M", "Open Memory"],
			["Enter", "Run selected action / select"],
			["Esc / q", "Close overlay"],
			["↑↓ · j/k", "Move selection"],
			["PgUp/PgDn", "Scroll"],
			["Tab", "Cycle filters / actions"],
		];
		for (const [k, v] of shortcuts) addItem(k, v);
		lines.push("");
		lines.push(heading("STATES"));
		const states: Array<[string, string]> = [
			["○ READY", "Idle and waiting for a request"],
			["◐ THINKING", "Model is reasoning"],
			["● WRITING", "Streaming an answer"],
			["▸ RUNNING", "Executing a tool"],
			["◇ WAITING", "Waiting for your input"],
			["▸ COMPACTING", "Compacting context"],
			["■ STOPPED", "Interrupted by user"],
			["✗ ERROR", "Last run or tool failed"],
			["TODO ✓", "Task done (report attached)"],
			["TODO ▸", "Task in progress"],
			["TODO ○", "Task pending"],
			["TODO ✗", "Task blocked"],
		];
		for (const [k, v] of states) addItem(k, v);
		lines.push("");
		lines.push(heading("COMMANDS"));
		const commands: Array<[string, string]> = [
			["/cockpit", "Open Control Center; subcommands: model, thinking, tools, todo, output, compact, new, reload, help, status"],
			["/plan", "Enter plan mode; F3 — toggle; F4 — view plan; Ctrl+Alt+O — exit"],
			["/memory", "Memory menu; review, agents, edit, new, list, path"],
			["/todo", "Open the todo overlay (alias /todos)"],
			["/grace", "Chrome on/off/status and bg on/off"],
		];
		for (const [k, v] of commands) addItem(k, v);
		lines.push("");
		lines.push(heading("TIPS"));
		addItem("Mouse", "Fullscreen mode supports clicks on dock buttons, todo rows, filters and action cards.");
		addItem("Keyboard", "Every action has a keyboard path: F1 opens the Control Center with all actions.");
		addItem("Todo", "Todo works in normal mode too — the agent can set or add steps outside plan mode.");
		return lines;
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.getTheme();
		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const metrics = modalMetrics(rows);
		const bodyRows = metrics.bodyRows;
		const innerW = Math.max(1, w - 4);
		const contentW = w >= 52 ? Math.max(1, w - 6) : innerW;
		const content = this.buildContent(theme, contentW);
		const total = Math.max(1, content.length);
		const viewport = bodyRows;
		const maxScroll = Math.max(0, total - viewport);
		this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));
		const key = `${w}|${rows}|${bodyRows}|${themeKey(theme)}|${this.scroll}|${this.hoveredId}|${this.pressedId}`;
		if (key === this.cacheKey && this.cachedLines.length > 0) return this.cachedLines;
		this.cacheKey = key;
		this.lastWidth = w;
		this.viewport = viewport;
		this.maxScroll = maxScroll;
		this.hits.clear();

		const lines: string[] = [];
		lines.push(frameTop(theme, w));
		lines.push(
			frameHeader(
				theme,
				w,
				`${theme.fg("accent", "◦")} ${theme.fg("accent", "H E L P")} ${theme.fg("dim", "·")} ${theme.fg("muted", "buttons · shortcuts · states · commands")}`,
				theme.fg("dim", "Control Deck"),
			),
		);
		lines.push(frameRule(theme, w));
		const withScroll = w >= 52;
		const scrollChars = withScroll ? scrollbarChars(theme, viewport, total, this.scroll, maxScroll) : [];
		for (let i = 0; i < viewport; i++) {
			const raw = content[this.scroll + i] ?? "";
			lines.push(frameBody(theme, w, raw, withScroll ? scrollChars[i] ?? " " : ""));
		}
		lines.push(frameRule(theme, w));
		const footerRow = 4 + viewport;
		const fb = footerButtons(theme, [{ id: "close", label: "Close" }], this.hoveredId, this.pressedId);
		const footerRight = innerW - fb.width >= 20 ? theme.fg("dim", "↑↓ scroll · Esc close") : theme.fg("dim", "Esc close");
		lines.push(frameFooter(theme, w, fb.text, footerRight));
		for (const r of fb.regions) this.hits.add(footerRow, 2 + r.start, 2 + r.end, r.id);
		lines.push(frameBottom(theme, w));

		const painted = paintPanelLines(theme, lines, w, "userMessageBg");
		this.cachedLines = painted;
		return painted;
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q" || data === "Q") {
			this.close();
			return;
		}
		const page = Math.max(1, this.viewport - 1);
		if (matchesKey(data, Key.up) || data === "k") {
			this.scroll = Math.max(0, this.scroll - 1);
		} else if (matchesKey(data, Key.down) || data === "j") {
			this.scroll = Math.min(this.maxScroll, this.scroll + 1);
		} else if (matchesKey(data, Key.pageUp) || data === "b") {
			this.scroll = Math.max(0, this.scroll - page);
		} else if (matchesKey(data, Key.pageDown) || data === " " || data === "f") {
			this.scroll = Math.min(this.maxScroll, this.scroll + page);
		} else if (matchesKey(data, Key.home) || data === "g") {
			this.scroll = 0;
		} else if (matchesKey(data, Key.end) || data === "G") {
			this.scroll = this.maxScroll;
		} else {
			return;
		}
		this.invalidate();
		this.tui?.requestRender?.();
	}

	handleMouse(event: any): any {
		if (!event) return undefined;
		if (event.type === "wheel") {
			const delta = event.wheelDelta ?? 0;
			if (delta !== 0) {
				this.scroll = Math.max(0, Math.min(this.maxScroll, this.scroll + (delta < 0 ? -3 : 3)));
				this.tui?.requestRender?.();
				return { handled: true };
			}
			return undefined;
		}
		if (event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "press") {
			if (!hit) return undefined;
			this.pressedId = hit.id;
			return { handled: true };
		}
		if (event.type === "release") {
			if (!this.pressedId) return undefined;
			this.pressedId = null;
			return { handled: true };
		}
		if (event.type === "click") {
			this.pressedId = null;
			if (hit?.id === "close") {
				this.close();
				return { handled: true, render: true };
			}
			return hit ? { handled: true } : undefined;
		}
		return undefined;
	}
}

export async function openHelpOverlay(ctx: ExtensionContext): Promise<void> {
	if (ctx.mode !== "tui") {
		ctx.ui.notify(
			"help · F1 Center · F2 Todo · F3 Plan toggle · F4 View plan · Ctrl+Alt+P Plan · Ctrl+Alt+O Exit plan · Ctrl+Alt+M Memory · /cockpit · /plan · /memory · /todo · /grace",
			"info",
		);
		return;
	}
	await ctx.ui.custom<void>(
		(tui, _theme, _kb, done) =>
			new HelpMenu(
				tui,
				() => ctx.ui.theme,
				() => done(),
			),
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "84%",
				minWidth: 52,
				maxHeight: "86%",
				margin: 1,
			},
			blocked: { kind: "question", message: "Help" },
		},
	);
}
