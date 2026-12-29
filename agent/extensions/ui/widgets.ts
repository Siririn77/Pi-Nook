/**
 * Persistent cockpit widgets: Agent Activity, Todo panel, Action Dock.
 *
 * Layout invariant: for a given terminal geometry (cols × rows) each widget
 * always returns the exact same number of lines and the exact same column
 * positions, regardless of live data (memory count, todo state, plan, model,
 * busy/idle, errors, etc.). Geometry is the only thing that may switch compact
 * modes; content is always truncated/padded inside fixed slots.
 */

import type { Component } from "@earendil-works/pi-tui";
import { visibleWidth, truncateToWidth } from "@earendil-works/pi-tui";
import {
	HitMap,
	chip,
	fitField,
	inlineText,
	panelRow,
	pill,
	pluralEn,
	progressBar,
	themeKey,
} from "./kit.ts";
import type { ActivityCore } from "./activity.ts";
import type { TodoItemView, TodoStats } from "./bridge.ts";

export interface ActivityView {
	core: ActivityCore;
	modelId: string;
	provider: string;
	thinking: string;
	planActive: boolean;
	planSteps: number;
	planHas: boolean;
	memoryFiles: number;
	todo: TodoStats;
	ctxPercent: number | null;
	ctxWindow: number | null;
	toolsActive: number;
	toolsTotal: number;
	expanded: boolean;
	themeName: string;
}

export interface CockpitWidgetDeps {
	getTheme: () => any;
	getActivity: () => ActivityView;
	getRows: () => number;
	onAction: (action: string, payload?: any) => void;
	notify: (message: string, type?: "info" | "warning" | "error") => void;
}

function statusColorToken(phase: string): string {
	if (phase === "error") return "error";
	if (phase === "idle") return "muted";
	if (phase === "stopped") return "muted";
	return "accent";
}

function padTo(s: string, width: number): string {
	const w = Math.max(0, Math.floor(width));
	const cut = truncateToWidth(s, w);
	return cut + " ".repeat(Math.max(0, w - visibleWidth(cut)));
}

// ---------------------------------------------------------------------------
// Activity Panel
// ---------------------------------------------------------------------------

const ACTIVITY_STATUS_W = 12;
const ACTIVITY_CENTER_LABEL = "Center";

export class ActivityPanel implements Component {
	private readonly deps: CockpitWidgetDeps;
	private readonly tui: any;
	private cachedKey = "";
	private cachedLines: string[] = [];
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;

	constructor(tui: any, deps: CockpitWidgetDeps) {
		this.tui = tui;
		this.deps = deps;
	}

	invalidate(): void {
		this.cachedKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	private activityKey(view: ActivityView, w: number, rows: number, theme: any): string {
		const c = view.core;
		const todo = view.todo;
		return [
			w,
			rows,
			themeKey(theme),
			c.phase,
			c.label,
			c.detail,
			c.turn,
			Math.floor((c.elapsedMs ?? 0) / 500),
			c.busy,
			c.waiting,
			c.lastError ?? "",
			view.modelId,
			view.thinking,
			view.planActive,
			view.planSteps,
			view.planHas,
			view.memoryFiles,
			todo.total,
			todo.done,
			todo.inProgress,
			todo.current?.id ?? "",
			todo.current?.title ?? "",
			todo.updatedAt ?? "",
			view.ctxPercent ?? "",
			view.toolsActive,
			view.toolsTotal,
			view.expanded,
			view.themeName,
		].join("|");
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.deps.getTheme();
		const view = this.deps.getActivity();
		const rows = this.deps.getRows();
		const key = `${this.activityKey(view, w, rows, theme)}|${this.hoveredId ?? ""}|${this.pressedId ?? ""}`;
		if (key === this.cachedKey && this.cachedLines.length > 0) return this.cachedLines;

		this.hits.clear();
		const core = view.core;
		const token = statusColorToken(core.phase);
		const statusPlain = fitField(`${core.icon} ${core.label}`, ACTIVITY_STATUS_W, "left");
		const status = theme.fg(token, statusPlain);
		const centerState = this.pressedId === "center" ? "pressed" : this.hoveredId === "center" ? "hover" : "idle";
		const centerBtn = pill(theme, ACTIVITY_CENTER_LABEL, centerState);
		const centerW = visibleWidth(centerBtn);

		const detailText = core.detail || (core.busy ? "working…" : "waiting for your request");
		const metaParts: string[] = [];
		if (core.turn > 0) metaParts.push(`turn ${core.turn}`);
		if (core.elapsedMs != null) metaParts.push(formatElapsedShort(core.elapsedMs));
		if (core.activeTools.length > 1) metaParts.push(`${core.activeTools.length} tools`);
		const meta = metaParts.length ? ` ${theme.fg("dim", "·")} ${theme.fg("muted", metaParts.join(" · "))}` : "";
		const prefix = `${theme.fg(token, "▌")} ${status}`;
		const prefixW = visibleWidth(prefix);
		const room = Math.max(1, w - prefixW - centerW - 2);
		const rest = `${theme.fg("dim", " · ")}${theme.fg("text", detailText)}${meta}`;
		const restFit = truncateToWidth(rest, room);
		const left = `${prefix}${restFit}`;
		const gap = Math.max(1, w - visibleWidth(left) - centerW - 1);
		const raw = `${left}${" ".repeat(gap)}${centerBtn} `;
		this.hits.add(0, Math.max(0, w - centerW - 1), w - 1, "center", undefined, {
			reason: "Open Control Center",
		});

		const lines = [panelRow(theme, raw, w)];
		this.cachedKey = key;
		this.cachedLines = lines;
		return lines;
	}

	handleMouse(event: any): any {
		if (!event || event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "move") {
			const id = hit?.id ?? null;
			if (id !== this.hoveredId) {
				this.hoveredId = id;
				this.tui?.requestRender?.();
			}
			return hit ? { handled: true } : undefined;
		}
		if (event.type === "press") {
			if (!hit) return undefined;
			this.pressedId = hit.id;
			this.tui?.requestRender?.();
			return { handled: true };
		}
		if (event.type === "release") {
			if (!this.pressedId) return undefined;
			this.pressedId = null;
			this.tui?.requestRender?.();
			return { handled: true };
		}
		if (event.type === "click") {
			this.pressedId = null;
			if (!hit) return undefined;
			if (hit.disabled) {
				if (hit.reason) this.deps.notify(hit.reason, "info");
			} else {
				this.deps.onAction(hit.id, hit.payload);
			}
			this.tui?.requestRender?.();
			return { handled: true, render: true };
		}
		return undefined;
	}
}

// ---------------------------------------------------------------------------
// Todo Panel
// ---------------------------------------------------------------------------

export class TodoPanel implements Component {
	private readonly deps: CockpitWidgetDeps;
	private readonly tui: any;
	private cachedKey = "";
	private cachedLines: string[] = [];
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;

	constructor(tui: any, deps: CockpitWidgetDeps) {
		this.tui = tui;
		this.deps = deps;
	}

	invalidate(): void {
		this.cachedKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.deps.getTheme();
		const view = this.deps.getActivity();
		const stats = view.todo;
		const rows = this.deps.getRows();
		const items = stats.items ?? [];
		const sig = items
			.map((i) => `${i.id}:${i.status}:${i.updatedAt}:${i.title}:${i.details}:${i.report ?? ""}`)
			.join(",");
		const key = [
			w,
			rows,
			themeKey(theme),
			sig,
			stats.total,
			stats.done,
			stats.inProgress,
			stats.percent,
			stats.current?.id ?? "",
			stats.current?.title ?? "",
			stats.next?.id ?? "",
			stats.next?.title ?? "",
			stats.lastReport?.id ?? "",
			stats.lastReport?.report ?? "",
			stats.updatedAt ?? "",
			this.hoveredId ?? "",
			this.pressedId ?? "",
		].join("|");
		if (key === this.cachedKey && this.cachedLines.length > 0) return this.cachedLines;

		this.hits.clear();
		const openState = this.pressedId === "todo" ? "pressed" : this.hoveredId === "todo" ? "hover" : "idle";
		const openBtn = pill(theme, "Open", openState);
		const openW = visibleWidth(openBtn);
		const doneField = fitField(`${stats.done}/${stats.total}`, 7, "right");
		const showBar = w >= 64;
		const barW = w >= 90 ? 10 : 7;
		const pctField = fitField(`${stats.percent}%`, 4, "right");
		const bar = progressBar(stats.total > 0 ? stats.percent : 0, barW, theme);
		const headerLeft = showBar
			? `${theme.fg("accent", "▌")} ${theme.fg("accent", "TODO")} ${theme.fg("text", doneField)} ${theme.fg("dim", "·")} ${bar} ${theme.fg("muted", pctField)}`
			: `${theme.fg("accent", "▌")} ${theme.fg("accent", "TODO")} ${theme.fg("text", doneField)}`;

		// Single debloated row: fixed header, one live summary/report, Open on the right.
		const leftRoom = Math.max(1, w - openW - 2);
		const sep = theme.fg("dim", " · ");
		const contentRoom = leftRoom - visibleWidth(headerLeft) - 3;
		let left = headerLeft;
		if (contentRoom >= 4) {
			let contentStyled: string;
			if (stats.lastReport) {
				const report = stats.lastReport;
				const head = `Report #${report.id}: `;
				const token = report.status === "blocked" ? "error" : "text";
				const body = inlineText(report.report, Math.max(1, contentRoom - visibleWidth(head)));
				contentStyled = `${theme.fg("accent", head)}${theme.fg(token, body)}`;
			} else if (stats.total === 0) {
				contentStyled = theme.fg("muted", inlineText("No tasks yet — agent adds steps as it works", contentRoom));
			} else if (stats.current) {
				const cur = stats.current;
				const body = inlineText(cur.title, Math.max(4, contentRoom - 6));
				contentStyled = `${statusIcon(theme, cur.status)} ${theme.fg("accent", `#${cur.id}`)} ${theme.fg(cur.status === "done" ? "muted" : "text", body)}`;
			} else if (stats.next) {
				const next = stats.next;
				const body = inlineText(next.title, Math.max(4, contentRoom - 10));
				contentStyled = `${theme.fg("dim", "Next: ")}${theme.fg("accent", `#${next.id}`)} ${theme.fg("text", body)}`;
			} else if (stats.done === stats.total) {
				contentStyled = theme.fg("success", "All tasks completed");
			} else {
				contentStyled = theme.fg("muted", "Ready");
			}
			left = truncateToWidth(`${headerLeft}${sep}${contentStyled}`, leftRoom);
		}
		const gap = Math.max(1, w - visibleWidth(left) - openW - 1);
		const raw = `${left}${" ".repeat(gap)}${openBtn} `;
		const buttonStart = Math.max(0, w - openW - 1);
		this.hits.add(0, 0, w, "todo", stats.current?.id);
		this.hits.add(0, buttonStart, w - 1, "todo", stats.current?.id);

		const lines = [panelRow(theme, raw, w)];
		this.cachedKey = key;
		this.cachedLines = lines;
		return lines;
	}

	handleMouse(event: any): any {
		if (!event || event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "move") {
			const id = hit?.id ?? null;
			if (id !== this.hoveredId) {
				this.hoveredId = id;
				this.tui?.requestRender?.();
			}
			return hit ? { handled: true } : undefined;
		}
		if (event.type === "press") {
			if (!hit) return undefined;
			this.pressedId = hit.id;
			this.tui?.requestRender?.();
			return { handled: true };
		}
		if (event.type === "release") {
			if (!this.pressedId) return undefined;
			this.pressedId = null;
			this.tui?.requestRender?.();
			return { handled: true };
		}
		if (event.type === "click") {
			this.pressedId = null;
			if (!hit) return undefined;
			this.deps.onAction(hit.id, hit.payload);
			this.tui?.requestRender?.();
			return { handled: true, render: true };
		}
		return undefined;
	}
}

function statusIcon(theme: any, status: TodoItemView["status"]): string {
	if (status === "done") return theme.fg("success", "✓");
	if (status === "in_progress") return theme.fg("accent", "▸");
	if (status === "blocked") return theme.fg("error", "✗");
	return theme.fg("dim", "○");
}

function formatElapsedShort(ms: number): string {
	if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

// ---------------------------------------------------------------------------
// Action Dock — fixed grid, stable labels, stable hit rows
// ---------------------------------------------------------------------------

interface DockControl {
	id: string;
	labels: (view: ActivityView) => { long: string; short: string; tiny: string };
	state: (view: ActivityView) => "idle" | "active" | "danger" | "disabled";
	disabledReason?: (view: ActivityView) => string | undefined;
}

function modelShort(view: ActivityView): string {
	const id = view.modelId || "—";
	const last = id.includes("/") ? id.split("/").pop()! : id;
	return last.length > 18 ? `${last.slice(0, 17)}…` : last;
}

function dockControls(): DockControl[] {
	return [
		{
			id: "stop",
			labels: () => ({ long: "Stop", short: "Stop", tiny: "Stop" }),
			state: (v) => (v.core.busy ? "danger" : "disabled"),
			disabledReason: (v) => (v.core.busy ? undefined : "Agent is idle"),
		},
		{
			id: "toggle-plan",
			labels: (v) => {
				const active = v.planSteps ? `Plan ${v.planSteps}` : v.planActive ? "Plan on" : "Plan";
				const label = v.planActive || v.planHas ? active : "Plan";
				return { long: label, short: label, tiny: "Plan" };
			},
			state: (v) => (v.planActive ? "active" : "idle"),
		},
		{
			id: "memory",
			labels: (v) => {
				const full = v.memoryFiles > 0 ? `Memory ${v.memoryFiles}` : "Memory";
				return { long: full, short: full, tiny: "Memory" };
			},
			state: () => "idle",
		},
		{
			id: "todo",
			labels: (v) => {
				const full = v.todo.total > 0 ? `Todo ${v.todo.done}/${v.todo.total}` : "Todo";
				return { long: full, short: full, tiny: "Todo" };
			},
			state: (v) => (v.todo.inProgress > 0 ? "active" : "idle"),
		},
		{
			id: "model",
			labels: (v) => {
				const m = modelShort(v);
				return { long: `Model: ${m}`, short: `Model ${m}`, tiny: "Model" };
			},
			state: () => "idle",
		},
		{
			id: "thinking",
			labels: (v) => ({
				long: `Thinking: ${v.thinking}`,
				short: `Think ${v.thinking}`,
				tiny: "Think",
			}),
			state: () => "idle",
		},
		{
			id: "tools",
			labels: (v) => ({
				long: `Tools ${v.toolsActive}/${v.toolsTotal}`,
				short: `Tools ${v.toolsActive}/${v.toolsTotal}`,
				tiny: "Tools",
			}),
			state: () => "idle",
		},
		{
			id: "center",
			labels: () => ({ long: "Center", short: "Center", tiny: "Center" }),
			state: () => "idle",
		},
		{
			id: "toggle-output",
			labels: (v) => ({
				long: `Output: ${v.expanded ? "expanded" : "collapsed"}`,
				short: v.expanded ? "Out full" : "Out coll",
				tiny: "Output",
			}),
			state: () => "idle",
		},
		{
			id: "new-chat",
			labels: () => ({ long: "New chat", short: "New", tiny: "New" }),
			state: (v) => (v.core.busy ? "disabled" : "idle"),
			disabledReason: (v) => (v.core.busy ? "Stop the agent first" : undefined),
		},
		{
			id: "compact",
			labels: () => ({ long: "Compact", short: "Compact", tiny: "Compact" }),
			state: (v) => (v.core.busy ? "disabled" : "idle"),
			disabledReason: (v) => (v.core.busy ? "Stop the agent first" : undefined),
		},
		{
			id: "reload",
			labels: () => ({ long: "Reload", short: "Reload", tiny: "Reload" }),
			state: (v) => (v.core.busy ? "disabled" : "idle"),
			disabledReason: (v) => (v.core.busy ? "Stop the agent first" : undefined),
		},
		{
			id: "help",
			labels: () => ({ long: "Help", short: "Help", tiny: "Help" }),
			state: () => "idle",
		},
	];
}

interface DockGrid {
	rows: 1 | 2;
	cols: number;
	ids: string[];
}

function dockGrid(w: number, rows: number): DockGrid {
	const all = ["stop", "toggle-plan", "memory", "todo", "model", "thinking", "tools", "center", "toggle-output", "new-chat", "compact", "reload", "help"];
	if (rows < 18) {
		if (w >= 70) return { rows: 1, cols: 7, ids: ["stop", "toggle-plan", "memory", "todo", "center", "help", "more"] };
		if (w >= 44) return { rows: 1, cols: 4, ids: ["stop", "toggle-plan", "center", "more"] };
		return { rows: 1, cols: 2, ids: ["center", "more"] };
	}
	if (w >= 108) return { rows: 2, cols: 7, ids: all };
	if (w >= 66) {
		return {
			rows: 2,
			cols: 6,
			ids: ["stop", "toggle-plan", "memory", "todo", "model", "thinking", "tools", "center", "toggle-output", "help", "more"],
		};
	}
	return {
		rows: 2,
		cols: 4,
		ids: ["stop", "toggle-plan", "memory", "todo", "model", "thinking", "center", "more"],
	};
}

function dockGlyph(id: string, view: ActivityView): string {
	switch (id) {
		case "stop":
			return "■";
		case "toggle-plan":
			return view.planActive ? "◆" : "◇";
		case "memory":
			return "▤";
		case "todo":
			return view.todo.inProgress > 0 ? "▸" : "✓";
		case "model":
			return "◎";
		case "thinking":
			return "◐";
		case "tools":
			return "▪";
		case "center":
			return "◈";
		case "toggle-output":
			return "▸";
		case "new-chat":
			return "+";
		case "compact":
			return "▣";
		case "reload":
			return "↻";
		case "help":
			return "?";
		default:
			return "";
	}
}

interface PickedLabel {
	glyph: string;
	text: string;
	full: string;
}

function pickLabel(control: DockControl, view: ActivityView, labelW: number): PickedLabel {
	const labels = control.labels(view);
	const glyph = dockGlyph(control.id, view);
	const candidates: PickedLabel[] = [
		...(glyph
			? [
					{ glyph, text: labels.long, full: `${glyph} ${labels.long}` },
					{ glyph, text: labels.short, full: `${glyph} ${labels.short}` },
				]
			: [{ glyph: "", text: labels.long, full: labels.long }]),
		{ glyph: "", text: labels.short, full: labels.short },
		...(glyph
			? [
					{ glyph, text: labels.tiny, full: `${glyph} ${labels.tiny}` },
					{ glyph: "", text: labels.tiny, full: labels.tiny },
				]
			: [{ glyph: "", text: labels.tiny, full: labels.tiny }]),
	];
	for (const candidate of candidates) {
		if (visibleWidth(candidate.full) <= labelW) return candidate;
	}
	// Prefer an informative shortened label over a bare noun; fitField in
	// render() truncates it to the exact cell width.
	if (labelW >= 6) return { glyph, text: labels.short, full: glyph ? `${glyph} ${labels.short}` : labels.short };
	return { glyph: "", text: labels.tiny, full: labels.tiny };
}

function renderDockButton(theme: any, picked: PickedLabel, labelW: number, state: Parameters<typeof pill>[2]): string {
	const full = picked.full;
	const fullW = visibleWidth(full);
	// Coloured cobalt glyph for neutral buttons makes the toolbar feel alive
	// without adding another accent colour. Active/danger/hover keep the solid
	// button style so the state reads immediately.
	if (fullW <= labelW && (state === "idle" || state === "disabled") && picked.glyph) {
		const gap = labelW - fullW;
		const left = Math.floor(gap / 2);
		const right = gap - left;
		const glyph = theme.fg(state === "disabled" ? "dim" : "accent", picked.glyph);
		const text = state === "disabled" ? theme.fg("muted", picked.text) : theme.fg("text", picked.text);
		const bracket = theme.fg(state === "disabled" ? "dim" : "borderAccent", "[");
		const close = theme.fg(state === "disabled" ? "dim" : "borderAccent", "]");
		return `${bracket} ${" ".repeat(left)}${glyph} ${text}${" ".repeat(right)} ${close}`;
	}
	const label = fitField(full, labelW, "center");
	return pill(theme, label, state);
}

export class ActionDock implements Component {
	private readonly deps: CockpitWidgetDeps;
	private readonly tui: any;
	private cachedKey = "";
	private cachedLines: string[] = [];
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;

	constructor(tui: any, deps: CockpitWidgetDeps) {
		this.tui = tui;
		this.deps = deps;
	}

	invalidate(): void {
		this.cachedKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.deps.getTheme();
		const view = this.deps.getActivity();
		const rows = this.deps.getRows();
		const grid = dockGrid(w, rows);
		const key = [
			w,
			rows,
			themeKey(theme),
			grid.rows,
			grid.cols,
			grid.ids.join(","),
			view.core.phase,
			view.core.busy,
			view.planActive,
			view.planSteps,
			view.memoryFiles,
			view.todo.done,
			view.todo.total,
			view.todo.inProgress,
			view.modelId,
			view.thinking,
			view.toolsActive,
			view.toolsTotal,
			view.expanded,
			view.themeName,
			this.hoveredId ?? "",
			this.pressedId ?? "",
		].join("|");
		if (key === this.cachedKey && this.cachedLines.length > 0) return this.cachedLines;

		this.hits.clear();
		const available = Math.max(1, w - 2);
		const minGap = 1;
		// One shared column grid for both rows: every button stays directly under
		// the one above it (same cell width and same gap after each column).
		const rawCellW = Math.floor((available - minGap * (grid.cols - 1)) / grid.cols);
		const cellW = Math.min(18, Math.max(6, rawCellW));
		const labelW = Math.max(1, cellW - 4);
		const free = Math.max(0, available - grid.cols * cellW);
		const baseGap = grid.cols > 1 ? Math.floor(free / (grid.cols - 1)) : 0;
		const extra = grid.cols > 1 ? free % (grid.cols - 1) : 0;
		const gapAfter = (c: number): number => baseGap + (c < extra ? 1 : 0);
		const controls = new Map(dockControls().map((c) => [c.id, c]));
		const lines: string[] = [];

		for (let r = 0; r < grid.rows; r++) {
			const rowIds = grid.ids.slice(r * grid.cols, (r + 1) * grid.cols);
			let raw = theme.fg("dim", " ");
			let x = 1;
			for (let c = 0; c < grid.cols; c++) {
				if (c > 0) {
					const gap = gapAfter(c - 1);
					raw += " ".repeat(gap);
					x += gap;
				}
				const start = x;
				const id = rowIds[c];
				if (!id) {
					raw += " ".repeat(cellW);
					x += cellW;
					continue;
				}
				const isMore = id === "more";
				const control = isMore ? undefined : controls.get(id);
				const state = isMore ? "idle" : control ? control.state(view) : "idle";
				const hovered = this.hoveredId === id;
				const pressed = this.pressedId === id;
				let visualState: Parameters<typeof pill>[2] = state;
				if (state === "idle") {
					if (pressed) visualState = "pressed";
					else if (hovered) visualState = "hover";
				}
				const rendered = isMore
					? pill(theme, fitField("More…", labelW, "center"), visualState)
					: control
						? renderDockButton(theme, pickLabel(control, view, labelW), labelW, visualState)
						: " ".repeat(cellW);
				raw += rendered;
				this.hits.add(r, start, start + cellW, id, undefined, {
					disabled: state === "disabled",
					reason: control?.disabledReason ? control.disabledReason(view) : undefined,
				});
				x += cellW;
			}
			lines.push(panelRow(theme, raw, w));
		}
		// Always exact target rows (grid.rows), even if a future grid yields fewer lines.
		while (lines.length < grid.rows) lines.push(panelRow(theme, "", w));

		this.cachedKey = key;
		this.cachedLines = lines;
		return lines;
	}

	handleMouse(event: any): any {
		if (!event || event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "move") {
			const id = hit?.id ?? null;
			if (id !== this.hoveredId) {
				this.hoveredId = id;
				this.tui?.requestRender?.();
			}
			return hit ? { handled: true } : undefined;
		}
		if (event.type === "press") {
			if (!hit) return undefined;
			this.pressedId = hit.id;
			this.tui?.requestRender?.();
			return { handled: true };
		}
		if (event.type === "release") {
			if (!this.pressedId) return undefined;
			this.pressedId = null;
			this.tui?.requestRender?.();
			return { handled: true };
		}
		if (event.type === "click") {
			this.pressedId = null;
			if (!hit) return undefined;
			if (hit.disabled) {
				if (hit.reason) this.deps.notify(hit.reason, "info");
			} else {
				this.deps.onAction(hit.id === "more" ? "center" : hit.id, hit.payload);
			}
			this.tui?.requestRender?.();
			return { handled: true, render: true };
		}
		return undefined;
	}
}
