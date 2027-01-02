/**
 * todo — visible agent todo list with detailed steps and completion reports.
 *
 * State lives in tool-result details and is reconstructed from the session branch,
 * so it behaves correctly across forks, reloads and session switches.
 *
 * Commands:
 *   /todo (alias /todos) — open the todo overlay
 * Shortcut:
 *   F2 — open the todo overlay
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	Key,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	type Component,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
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
	getBridge,
	hint,
	inlineText,
	modalMetrics,
	paintPanelLine,
	padStyled,
	paintPanelLines,
	placeLine,
	pluralEn,
	progressBar,
	scrollbarChars,
	textOfResult,
	themeKey,
	wrapPlain,
} from "./ui/kit.ts";
import {
	refreshCockpit,
	updateBridge,
	type TodoItemView,
	type TodoReportView,
	type TodoStats,
} from "./ui/bridge.ts";

const TODO_TOOL_NAME = "todo";

type TodoStatus = TodoItemView["status"];

interface TodoState {
	items: TodoItemView[];
	nextId: number;
	updatedAt: number | null;
}

let state: TodoState = { items: [], nextId: 1, updatedAt: null };

function emptyState(): TodoState {
	return { items: [], nextId: 1, updatedAt: null };
}

function cloneItems(items: TodoItemView[]): TodoItemView[] {
	return items.map((item) => ({ ...item }));
}

function cloneState(): TodoState {
	return { items: cloneItems(state.items), nextId: state.nextId, updatedAt: state.updatedAt };
}

function reconstruct(ctx: ExtensionContext): void {
	let latest: TodoState | null = null;
	try {
		for (const entry of ctx.sessionManager.getBranch() as any[]) {
			if (entry?.type !== "message") continue;
			const msg = entry.message;
			if (!msg || msg.role !== "toolResult" || msg.toolName !== TODO_TOOL_NAME) continue;
			const details = msg.details;
			if (!details || !Array.isArray(details.items)) continue;
			if (typeof details.nextId !== "number") continue;
			const items: TodoItemView[] = details.items
				.filter((raw: any) => raw && typeof raw === "object" && typeof raw.id === "number" && typeof raw.title === "string")
				.map((raw: any) => ({
					id: raw.id,
					title: String(raw.title),
					details: String(raw.details ?? ""),
					status: (["pending", "in_progress", "done", "blocked"].includes(raw.status)
						? raw.status
						: "pending") as TodoStatus,
					report: typeof raw.report === "string" ? raw.report : undefined,
					startedAt: typeof raw.startedAt === "number" ? raw.startedAt : undefined,
					completedAt: typeof raw.completedAt === "number" ? raw.completedAt : undefined,
					updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
				}));
			latest = {
				items,
				nextId: details.nextId,
				updatedAt: typeof details.updatedAt === "number" ? details.updatedAt : null,
			};
		}
	} catch {
		latest = null;
	}
	state = latest ?? emptyState();
}

function computeStats(): TodoStats {
	const items = cloneItems(state.items);
	const total = items.length;
	const done = items.filter((i) => i.status === "done").length;
	const inProgress = items.filter((i) => i.status === "in_progress").length;
	const blocked = items.filter((i) => i.status === "blocked").length;
	const pending = items.filter((i) => i.status === "pending").length;
	const percent = total > 0 ? Math.round((done / total) * 100) : 0;
	const inProg = items.find((i) => i.status === "in_progress") ?? null;
	const pendingItems = items.filter((i) => i.status === "pending");
	const current = inProg ?? pendingItems[0] ?? items.find((i) => i.status === "blocked") ?? null;
	const next = pendingItems.find((i) => i.id !== current?.id) ?? null;

	let lastReport: TodoReportView | null = null;
	for (const item of items) {
		if (!item.report || (item.status !== "done" && item.status !== "blocked")) continue;
		const at = item.completedAt ?? item.updatedAt;
		if (!lastReport || at >= lastReport.at) {
			lastReport = {
				id: item.id,
				title: item.title,
				report: item.report,
				status: item.status,
				at,
			};
		}
	}

	let updatedAt = state.updatedAt;
	for (const item of items) {
		if (updatedAt === null || item.updatedAt > updatedAt) updatedAt = item.updatedAt;
	}

	return { total, done, inProgress, blocked, pending, percent, current, next, lastReport, items, updatedAt };
}

function findItem(id: number): TodoItemView {
	const item = state.items.find((i) => i.id === id);
	if (!item) throw new Error(`todo: task #${id} was not found. Use todo list to see valid ids.`);
	return item;
}

function requireText(value: unknown, label: string, minLength: number): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (text.length < minLength) {
		throw new Error(`todo: ${label} is required (at least ${minLength} characters).`);
	}
	return text;
}

function summarizeList(items: TodoItemView[], limit = 12): string {
	if (items.length === 0) return "No tasks.";
	const lines = items.slice(0, limit).map((item) => {
		const mark = item.status === "done" ? "x" : item.status === "in_progress" ? ">" : item.status === "blocked" ? "!" : " ";
		const report = item.report ? ` — report: ${inlineText(item.report, 100)}` : "";
		return `[${mark}] #${item.id} ${item.title} (${item.status})${report}`;
	});
	if (items.length > limit) lines.push(`… and ${items.length - limit} more`);
	return lines.join("\n");
}

function snapshotDetails(action: string, extra?: Record<string, unknown>): Record<string, unknown> {
	return {
		action,
		items: cloneItems(state.items),
		nextId: state.nextId,
		updatedAt: state.updatedAt,
		...extra,
	};
}

const TODO_PROMPT_SECTION = [
	"You maintain a visible todo list in ALL modes — not only in plan mode. The `todo` tool is always available, including during normal implementation, research and fixes.",
	"For any multi-step request outside plan mode, create or extend the list before starting work: call `todo` action `set` with one detailed item per step (`title` plus `details`: scope, exact files/paths, approach, verification), or `todo add` for new steps discovered during work.",
	"In plan mode, after publishing the plan with `plan`, immediately call `todo set` with one item per plan step before finishing.",
	"Whenever new work appears outside plan mode, add it yourself with `todo add` — do not wait for the user to ask and do not wait for plan mode.",
	"Keep exactly one task `in_progress`: call `todo start` with its id before working on it.",
	"When a task is finished, call `todo complete` with a concrete `report` (what changed, files, tests/verification, result), then write a short visible report to the user in the chat before starting the next task.",
	"When several verified tasks finish together, close them in one call with `todo complete` plus `completions: [{id, report}, ...]` (one concrete report per task) instead of separate complete calls.",
	"If blocked, call `todo block` with a report explaining the blocker and what you need; update or reopen items when scope changes.",
	"Never mark a task done without verification and never skip the report. Trivial single-step answers do not need a todo list.",
].join("\n");

// ---------------------------------------------------------------------------
// Overlay — Todo menu
// ---------------------------------------------------------------------------

type TodoFilter = "all" | "active" | "done";

interface TodoMenuResult {
	selectedId?: number;
}

export class TodoMenu implements Component {
	private readonly tui: any;
	private readonly getTheme: () => any;
	private readonly getItems: () => TodoItemView[];
	private readonly getPlanTitle: () => string;
	private readonly close: (result?: TodoMenuResult) => void;

	private filter: TodoFilter = "all";
	private selectedId: number | null;
	private scroll = 0;
	private lastWidth = 0;
	private cacheKey = "";
	private cachedLines: string[] = [];
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;

	// layout info from last render
	private contentStartRow = 3;
	private footerRow = 5;
	private viewport = 1;
	private maxScroll = 0;
	private flatOwner: number[] = [];
	private visibleOwners: number[] = [];
	private filtered: TodoItemView[] = [];

	constructor(
		tui: any,
		getTheme: () => any,
		getItems: () => TodoItemView[],
		getPlanTitle: () => string,
		close: (result?: TodoMenuResult) => void,
		selectedId?: number,
	) {
		this.tui = tui;
		this.getTheme = getTheme;
		this.getItems = () => getItems();
		this.getPlanTitle = getPlanTitle;
		this.close = close;
		this.selectedId = selectedId ?? null;
	}

	invalidate(): void {
		this.cacheKey = "";
		this.cachedLines = [];
		this.hits.clear();
	}

	private applyFilter(items: TodoItemView[]): TodoItemView[] {
		if (this.filter === "done") return items.filter((i) => i.status === "done");
		if (this.filter === "active") return items.filter((i) => i.status !== "done");
		return items;
	}

	private ensureSelection(items: TodoItemView[]): number {
		if (items.length === 0) return 0;
		let index = items.findIndex((i) => i.id === this.selectedId);
		if (index === -1) {
			const preferred = items.findIndex((i) => i.status === "in_progress");
			const firstOpen = items.findIndex((i) => i.status !== "done");
			index = preferred >= 0 ? preferred : firstOpen >= 0 ? firstOpen : 0;
			this.selectedId = items[index]?.id ?? null;
		}
		return index;
	}

	private statusIcon(theme: any, status: TodoStatus): string {
		if (status === "done") return theme.fg("success", "✓");
		if (status === "in_progress") return theme.fg("accent", "▸");
		if (status === "blocked") return theme.fg("error", "✗");
		return theme.fg("dim", "○");
	}

	private statusLabel(theme: any, status: TodoStatus): string {
		if (status === "done") return theme.fg("success", "done");
		if (status === "in_progress") return theme.fg("accent", "in progress");
		if (status === "blocked") return theme.fg("error", "blocked");
		return theme.fg("muted", "pending");
	}

	private buildContent(contentW: number, theme: any): { lines: string[]; owners: number[] } {
		const items = this.filtered;
		const lines: string[] = [];
		const owners: number[] = [];
		const bg = bgAnsiFor(theme, "selectedBg");

		if (items.length === 0) {
			const all = this.getItems();
			const msg =
				all.length === 0
					? [
							"",
							"No tasks yet",
							"The agent can create steps in any mode — plan or normal.",
							"",
							"todo set — one item per step (title + details)",
							"todo add — add a new step at any time",
						]
					: ["", `No tasks in this filter (${this.filter}).`, "Press Tab to switch filters."];
			for (const raw of msg) {
				const m = raw.startsWith("todo ") ? theme.fg("accent", raw) : theme.fg(raw === "No tasks yet" ? "text" : "muted", raw);
				const pad = Math.max(0, Math.floor((contentW - visibleWidth(m)) / 2));
				lines.push(padStyled(" ".repeat(pad) + m, contentW));
				owners.push(-1);
			}
			return { lines, owners };
		}

		const selectedIndex = this.ensureSelection(items);
		items.forEach((item, index) => {
			const selected = index === selectedIndex;
			const status = item.status;
			const titleColor = status === "done" ? "muted" : status === "blocked" ? "text" : "text";
			const titleText = theme.fg(titleColor, item.title);
			const prefix = selected ? theme.fg("accent", "▌") : theme.fg("dim", " ");
			const rawTitle = `${prefix} ${this.statusIcon(theme, status)} ${theme.fg("accent", `#${item.id}`)} ${titleText}`;
			const badge = this.statusLabel(theme, status);
			const titleLine = padStyled(truncateToWidth(rawTitle, Math.max(1, contentW - visibleWidth(badge) - 1)) + " " + badge, contentW);
			if (selected && bg) {
				lines.push(paintPanelLine(bg, titleLine, contentW));
			} else {
				lines.push(padStyled(titleLine, contentW));
			}
			owners.push(index);

			const detailW = Math.max(10, contentW - 4);
			const detailsText = item.details?.trim() || "(no details)";
			const detailsLines = selected ? wrapPlain(detailsText, detailW) : [firstLine(detailsText, detailW)];
			for (const dl of detailsLines) {
				const styled = selected ? theme.fg("text", dl) : theme.fg("muted", dl);
				lines.push(padStyled(`   ${styled}`, contentW));
				owners.push(index);
			}

			if (item.report && (status === "done" || status === "blocked")) {
				const reportLines = selected ? wrapPlain(item.report, detailW) : [firstLine(item.report, detailW)];
				reportLines.forEach((rl, i) => {
					const label = i === 0 ? theme.fg("accent", "   Report: ") : "           ";
					const styleToken = status === "blocked" ? "error" : "text";
					const styled = selected ? theme.fg(styleToken, rl) : theme.fg("muted", rl);
					lines.push(padStyled(`${label}${styled}`, contentW));
					owners.push(index);
				});
			}

			if (selected) {
				const metaParts: string[] = [];
				metaParts.push(`Status: ${status}`);
				if (item.startedAt) metaParts.push(`started ${formatTime(item.startedAt)}`);
				if (item.completedAt) metaParts.push(`completed ${formatTime(item.completedAt)}`);
				if (item.updatedAt) metaParts.push(`updated ${formatTime(item.updatedAt)}`);
				lines.push(padStyled(`   ${theme.fg("dim", metaParts.join(" · "))}`, contentW));
				owners.push(index);
			}

			lines.push(padStyled("", contentW));
			owners.push(index);
		});
		return { lines, owners };
	}

	private filterButtons(theme: any): Array<{ id: TodoFilter; label: string; text: string; width: number }> {
		const defs: Array<{ id: TodoFilter; label: string }> = [
			{ id: "all", label: "All" },
			{ id: "active", label: "Active" },
			{ id: "done", label: "Done" },
		];
		return defs.map((d) => {
			// Fixed-width labels keep footer buttons in the same columns when the
			// active filter changes.
			const label = fitField(d.label, 6, "center");
			const text = d.id === this.filter ? chip(theme, label, true) : chip(theme, label, false);
			return { id: d.id, label: d.label, text: `[ ${text} ]`, width: 10 };
		});
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.getTheme();
		const items = this.applyFilter(this.getItems());
		this.filtered = items;
		const selectedIndex = this.ensureSelection(items);
		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const metrics = modalMetrics(rows);
		const bodyRows = metrics.bodyRows;
		const withScroll = w >= 52;
		const innerW = Math.max(1, w - 4);
		const contentW = withScroll ? Math.max(1, w - 6) : innerW;

		const content = this.buildContent(contentW, theme);
		const total = Math.max(1, content.lines.length);
		// Fixed body height: filtering, selection, empty list and report details
		// never resize the modal; content scrolls inside a constant body.
		const viewport = bodyRows;
		const maxScroll = Math.max(0, total - viewport);

		// Keep selected item visible
		const selectedStart = (() => {
			const ownerRow = content.owners.findIndex((o) => o === selectedIndex);
			return ownerRow >= 0 ? ownerRow : 0;
		})();
		const selectedEnd = (() => {
			let end = selectedStart;
			for (let i = selectedStart; i < content.owners.length; i++) {
				if (content.owners[i] === selectedIndex) end = i;
				else if (i > selectedStart) break;
			}
			return end;
		})();
		if (selectedStart < this.scroll) this.scroll = selectedStart;
		if (selectedEnd >= this.scroll + viewport) this.scroll = Math.max(0, selectedEnd - viewport + 1);
		this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));

		const stats = this.computeStatsFromItems(this.getItems());
		const stateKey = this.getItems()
			.map((i) => `${i.id}:${i.status}:${i.updatedAt}:${i.report?.length ?? 0}`)
			.join(",");
		const key = `${w}|${rows}|${this.filter}|${this.selectedId}|${this.scroll}|${stateKey}|${themeKey(theme)}|${Math.floor(Date.now() / 500)}`;
		// Avoid date in cache key (causes perpetual invalidation); use explicit invalidation instead.
		const stableKey = `${w}|${rows}|${bodyRows}|${this.filter}|${this.selectedId}|${this.scroll}|${stateKey}|${themeKey(theme)}`;
		if (stableKey === this.cacheKey && this.cachedLines.length > 0) {
			// Update layout metadata even on cache hit (cheap)
			this.viewport = viewport;
			this.maxScroll = maxScroll;
			this.flatOwner = content.owners;
			this.contentStartRow = 3;
			this.footerRow = 4 + viewport;
			this.lastWidth = w;
			return this.cachedLines;
		}
		this.cacheKey = stableKey;
		this.lastWidth = w;
		this.viewport = viewport;
		this.maxScroll = maxScroll;
		this.flatOwner = content.owners;
		this.visibleOwners = [];
		this.hits.clear();

		const bgAnsi = bgAnsiFor(theme, "userMessageBg");
		const lines: string[] = [];
		const planTitle = (() => {
			try {
				return this.getPlanTitle();
			} catch {
				return "";
			}
		})();

		// 0 top
		lines.push(frameTop(theme, w));

		// 1 header
		const progress = `${stats.done}/${stats.total} · ${stats.percent}%`;
		const bar = progressBar(stats.percent, w >= 70 ? 12 : 8, theme);
		const left =
			`${theme.fg("accent", "◦")} ${theme.fg("accent", "T O D O")}  ${theme.fg("dim", "·")}  ` +
			`${theme.fg("text", progress)}  ${bar}`;
		let right = "";
		if (innerW >= 54) {
			if (planTitle) right = theme.fg("dim", `plan: `) + theme.fg("muted", inlineText(planTitle, 34));
			else if (stats.updatedAt) right = theme.fg("dim", `updated ${formatTime(stats.updatedAt)}`);
		}
		if (visibleWidth(left) + (right ? visibleWidth(right) + 2 : 0) > innerW) {
			right = "";
		}
		lines.push(frameHeader(theme, w, left, right));

		// 2 rule
		lines.push(frameRule(theme, w));

		// body rows: 3 .. 3+viewport-1
		const scrollChars = scrollbarChars(theme, viewport, total, this.scroll, maxScroll);
		for (let i = 0; i < viewport; i++) {
			const flatIndex = this.scroll + i;
			const rawLine = content.lines[flatIndex] ?? "";
			const owner = content.owners[flatIndex] ?? -1;
			this.visibleOwners.push(owner);
			const row = 3 + i;
			if (owner >= 0) {
				const item = items[owner];
				if (item) {
					this.hits.add(row, 1, w - 1, "item", item.id);
					if (this.selectedId === item.id) {
						// selected row already painted via selectedBg for title; add hit only
					}
				}
			}
			if (withScroll) {
				lines.push(frameBody(theme, w, rawLine, scrollChars[i] ?? " "));
			} else {
				lines.push(frameBody(theme, w, rawLine, ""));
			}
		}

		// rule
		lines.push(frameRule(theme, w));

		// footer row = 3 + viewport + 1 = 4 + viewport
		const footerButtons = this.filterButtons(theme);
		let footerContent = "";
		let cursor = 0;
		const footerHits: Array<{ id: string; payload?: unknown; start: number; end: number }> = [];
		for (const btn of footerButtons) {
			if (cursor > 0) {
				footerContent += theme.fg("dim", " ");
				cursor += 1;
			}
			footerHits.push({ id: "filter", payload: btn.id, start: cursor, end: cursor + btn.width });
			footerContent += btn.text;
			cursor += btn.width;
		}
		const closeLabel = "[ " + chip(theme, "Close", false) + " ]";
		const closeWidth = visibleWidth("[ Close ]");
		if (cursor + 1 + closeWidth <= innerW || footerButtons.length === 0) {
			footerContent += theme.fg("dim", " ");
			cursor += 1;
			footerHits.push({ id: "close", start: cursor, end: cursor + closeWidth });
			footerContent += closeLabel;
			cursor += closeWidth;
		}
		let footerRight = "";
		if (innerW - cursor >= 16) {
			const range = total > viewport ? `${this.scroll + 1}–${this.scroll + viewport} of ${total}` : pluralEn(items.length, "task");
			footerRight = footerButtons.length > 0 ? theme.fg("muted", range) : range;
		}
		const footer = frameFooter(theme, w, footerContent, footerRight);
		lines.push(footer);
		this.footerRow = 4 + viewport;
		// register footer hits (content starts at column 2)
		for (const h of footerHits) {
			if (h.end <= innerW) {
				this.hits.add(this.footerRow, 2 + h.start, 2 + h.end, h.id, h.payload);
			}
		}

		// bottom
		lines.push(frameBottom(theme, w));

		const painted = paintPanelLines(theme, lines, w, "userMessageBg");
		this.cachedLines = painted;
		return painted;
	}

	private computeStatsFromItems(items: TodoItemView[]): TodoStats {
		const total = items.length;
		const done = items.filter((i) => i.status === "done").length;
		return {
			total,
			done,
			inProgress: items.filter((i) => i.status === "in_progress").length,
			blocked: items.filter((i) => i.status === "blocked").length,
			pending: items.filter((i) => i.status === "pending").length,
			percent: total ? Math.round((done / total) * 100) : 0,
			current: null,
			next: null,
			lastReport: null,
			items,
			updatedAt: state.updatedAt,
		};
	}

	private changeFilter(next: TodoFilter): void {
		this.filter = next;
		const items = this.applyFilter(this.getItems());
		this.selectedId = items[0]?.id ?? null;
		this.scroll = 0;
		this.invalidate();
		this.tui?.requestRender?.();
	}

	private selectDelta(delta: number): void {
		const items = this.filtered;
		if (items.length === 0) return;
		let index = items.findIndex((i) => i.id === this.selectedId);
		if (index < 0) index = 0;
		index = Math.max(0, Math.min(items.length - 1, index + delta));
		const nextId = items[index]?.id ?? null;
		if (nextId === this.selectedId) return;
		this.selectedId = nextId;
		this.invalidate();
		this.tui?.requestRender?.();
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q" || data === "Q") {
			this.close();
			return;
		}
		if (matchesKey(data, Key.tab)) {
			const order: TodoFilter[] = ["all", "active", "done"];
			this.changeFilter(order[(order.indexOf(this.filter) + 1) % order.length]!);
			return;
		}
		if (matchesKey(data, Key.left) || matchesKey(data, Key.right)) {
			const order: TodoFilter[] = ["all", "active", "done"];
			const dir = matchesKey(data, Key.right) ? 1 : -1;
			this.changeFilter(order[(order.indexOf(this.filter) + dir + order.length) % order.length]!);
			return;
		}
		if (matchesKey(data, Key.up) || data === "k") {
			this.selectDelta(-1);
			return;
		}
		if (matchesKey(data, Key.down) || data === "j") {
			this.selectDelta(1);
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
			this.scroll = 0;
			this.invalidate();
			this.tui?.requestRender?.();
			return;
		}
		if (matchesKey(data, Key.end) || data === "G") {
			this.scroll = this.maxScroll;
			this.invalidate();
			this.tui?.requestRender?.();
		}
	}

	handleMouse(event: any): any {
		if (!event) return undefined;
		if (event.type === "wheel") {
			if (!event.button || event.button === "none") {
				const delta = event.wheelDelta ?? 0;
				if (delta !== 0) {
					const step = delta < 0 ? -3 : 3;
					this.scroll = Math.max(0, Math.min(this.maxScroll, this.scroll + step));
					this.tui?.requestRender?.();
					return { handled: true };
				}
			}
			return undefined;
		}
		if (event.button !== "left") return undefined;
		const hit = this.hits.find(event.y, event.x);
		if (event.type === "move") {
			return hit ? { handled: true } : undefined;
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
			if (hit.id === "filter") {
				this.changeFilter(String(hit.payload) as TodoFilter);
				return { handled: true, render: true };
			}
			if (hit.id === "item") {
				const id = Number(hit.payload);
				if (this.selectedId !== id) {
					this.selectedId = id;
					this.tui?.requestRender?.();
				}
				return { handled: true, render: true };
			}
			return { handled: true };
		}
		return undefined;
	}
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

async function openTodoMenu(ctx: ExtensionContext, selectedId?: number): Promise<void> {
	if (ctx.mode !== "tui") {
		const stats = computeStats();
		ctx.ui.notify(
			stats.total > 0
				? `todo · ${stats.done}/${stats.total} done · ${stats.percent}%${stats.current ? ` · current: #${stats.current.id} ${stats.current.title}` : ""}`
				: "todo · No tasks yet.",
			"info",
		);
		return;
	}
	await ctx.ui.custom<TodoMenuResult | undefined>(
		(tui, _theme, _keybindings, done) =>
			new TodoMenu(
				tui,
				() => ctx.ui.theme,
				() => computeStats().items,
				() => getBridge().plan?.info().title ?? "",
				(result) => done(result),
				selectedId,
			),
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "86%",
				minWidth: 48,
				maxHeight: "86%",
				margin: 1,
			},
			blocked: { kind: "question", message: "Todo" },
		},
	);
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default function todoExtension(pi: ExtensionAPI) {
	const TodoParams = Type.Object({
		action: Type.Union(
			[
				Type.Literal("set"),
				Type.Literal("add"),
				Type.Literal("start"),
				Type.Literal("complete"),
				Type.Literal("block"),
				Type.Literal("reopen"),
				Type.Literal("update"),
				Type.Literal("list"),
				Type.Literal("clear"),
			],
			{ description: "Todo action" },
		),
		items: Type.Optional(
			Type.Array(
				Type.Object({
					title: Type.String({ description: "Short task title" }),
					details: Type.String({
						description: "Detailed step description: scope, exact files/paths, approach, verification",
					}),
				}),
				{ description: "Tasks for action set" },
			),
		),
		id: Type.Optional(Type.Number({ description: "Task id for start/complete/block/reopen/update" })),
		completions: Type.Optional(
			Type.Array(
				Type.Object({
					id: Type.Number({ description: "Task id to complete" }),
					report: Type.String({ description: "Concrete completion report for this task (min 12 chars)" }),
				}),
				{
					description:
						"Batch completion for action complete: one {id, report} per task to close several verified tasks in one call (alternative to id + report)",
				},
			),
		),
		title: Type.Optional(Type.String({ description: "Task title (add/update)" })),
		details: Type.Optional(Type.String({ description: "Detailed task description (add/update)" })),
		report: Type.Optional(
			Type.String({
				description:
					"Required for single complete/block: what changed, files, verification/result, or blocker and what you need",
			}),
		),
	});

	updateBridge({
		todo: {
			stats: () => computeStats(),
			openMenu: (ctx: any, selectedId?: number) => openTodoMenu(ctx as ExtensionContext, selectedId),
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		reconstruct(ctx);
		refreshCockpit();
	});

	pi.on("session_tree", async (_event, ctx) => {
		reconstruct(ctx);
		refreshCockpit();
	});

	pi.on("session_shutdown", async () => {
		// Keep state for persistence; nothing to dispose.
	});

	pi.on("before_agent_start", async (event) => {
		// Todo behavior is owned by the todo tool description/guidelines (rendered
		// once in the rules section); never inject a duplicate system section.
		if (event?.systemPromptOptions?.sections) delete event.systemPromptOptions.sections["todo"];
	});

	pi.registerTool({
		name: TODO_TOOL_NAME,
		label: "Todo",
		description:
			"Maintain a visible todo list with detailed steps in any mode (normal and plan). Actions: set (items), add (new step at any time), start (id), complete (id + report, or completions: [{id, report}, ...] to close several verified tasks in one call), block (id + report), reopen, update, list, clear. Completion reports are required and shown in the UI.",
		promptSnippet: "Maintain the visible todo list in any mode with detailed steps and completion reports",
		promptGuidelines: [
			"Todo is available in normal mode too, not only in plan mode. For any multi-step task, create a list with todo action set (one item per step, title + details: files, approach, verification) before starting work.",
			"When new steps appear while working outside plan mode, call todo action add for each new task — do not wait for plan mode or for the user to ask.",
			"In plan mode, after publishing the plan, call todo set with one item per plan step before finishing.",
			"Keep exactly one todo item in_progress: call todo start before working on it. After finishing call todo complete with a concrete report (what changed, files, tests/verification), then write a visible report to the user in the chat before starting the next task. When several verified tasks finish together, close them in one call with todo complete completions: [{id, report}, ...] (one concrete report per task) instead of separate complete calls. Use todo block with a report when blocked.",
			"Never mark a todo done without verification; keep the list current and detailed descriptions specific.",
		],
		parameters: TodoParams,
		defaultActive: true,
		executionMode: "sequential",
		renderShell: "self",

		async execute(_toolCallId: string, params: any, _signal: any, _onUpdate: any, _ctx: any) {
			const action = String(params?.action ?? "");
			const now = Date.now();

			if (action === "list") {
				const stats = computeStats();
				const text = stats.total
					? `${summarizeList(stats.items)}\n\nProgress: ${stats.done}/${stats.total} done (${stats.percent}%).`
					: "No tasks.";
				return {
					content: [{ type: "text", text }],
					details: snapshotDetails("list"),
				};
			}

			if (action === "set") {
				const rawItems = Array.isArray(params?.items) ? params.items : [];
				if (rawItems.length === 0) {
					throw new Error("todo: `set` requires a non-empty `items` array of {title, details}.");
				}
				const items: TodoItemView[] = rawItems.map((raw: any, index: number) => {
					const title = requireText(raw?.title, `item #${index + 1} title`, 2);
					const details = requireText(raw?.details, `item #${index + 1} details`, 12);
					return {
						id: index + 1,
						title,
						details,
						status: "pending",
						updatedAt: now,
					};
				});
				state = { items, nextId: items.length + 1, updatedAt: now };
				refreshCockpit();
				const lines = items.map((i) => `#${i.id} ${i.title}`).join("; ");
				const text = `Created ${pluralEn(items.length, "task")}: ${lines}.\nProgress: 0/${items.length}. Start #1 with todo start; each complete requires a report.`;
				return {
					content: [{ type: "text", text }],
					details: snapshotDetails("set", { report: undefined }),
				};
			}

			if (action === "add") {
				const title = requireText(params?.title, "title", 2);
				const details = requireText(params?.details, "details", 12);
				const id = state.nextId++;
				const item: TodoItemView = { id, title, details, status: "pending", updatedAt: now };
				state.items.push(item);
				state.updatedAt = now;
				refreshCockpit();
				const stats = computeStats();
				return {
					content: [
						{
							type: "text",
							text: `Added #${id} "${title}". Progress: ${stats.done}/${stats.total} done.`,
						},
					],
					details: snapshotDetails("add", { item: { ...item } }),
				};
			}

			if (action === "clear") {
				const count = state.items.length;
				state = { items: [], nextId: 1, updatedAt: now };
				refreshCockpit();
				return {
					content: [{ type: "text", text: `Cleared ${pluralEn(count, "task")}.` }],
					details: snapshotDetails("clear"),
				};
			}

			if (action === "complete" && params?.completions !== undefined) {
				if (params?.id !== undefined || params?.report !== undefined) {
					throw new Error("todo: use either `id` + `report` or `completions` for action complete, not both.");
				}
				const rawCompletions = params?.completions;
				if (!Array.isArray(rawCompletions) || rawCompletions.length === 0) {
					throw new Error("todo: `completions` must be a non-empty array of {id, report}.");
				}
				const seen = new Set<number>();
				const targets = rawCompletions.map((raw: any, index: number) => {
					const entryId = typeof raw?.id === "number" && Number.isFinite(raw.id) ? raw.id : NaN;
					if (!Number.isFinite(entryId)) {
						throw new Error(`todo: completions[${index}].id must be a number.`);
					}
					if (seen.has(entryId)) {
						throw new Error(`todo: duplicate task id #${entryId} in completions.`);
					}
					seen.add(entryId);
					const target = findItem(entryId);
					if (target.status === "done") {
						throw new Error(`todo: task #${entryId} "${target.title}" is already done.`);
					}
					const report = requireText(raw?.report, `completion report for #${entryId}`, 12);
					return { item: target, report };
				});
				for (const { item: target, report } of targets) {
					target.status = "done";
					target.report = report;
					target.startedAt = target.startedAt ?? now;
					target.completedAt = now;
					target.updatedAt = now;
				}
				state.updatedAt = now;
				refreshCockpit();
				const stats = computeStats();
				const completed = targets.map(({ item: target, report }) => ({
					id: target.id,
					title: target.title,
					report,
				}));
				const completedIds = completed.map((entry) => entry.id);
				const names = completed.map((entry) => `#${entry.id} "${entry.title}"`).join(", ");
				const reportLines = completed.map((entry) => `#${entry.id} "${entry.title}": ${entry.report}`).join("\n");
				const nextPending = state.items.find((entry) => entry.status === "pending") ?? null;
				const next = nextPending ? `#${nextPending.id} "${nextPending.title}"` : "none";
				const followUp = nextPending ? ", then call todo start for the next task" : "";
				const text =
					`Completed ${completed.length} ${completed.length === 1 ? "task" : "tasks"} in one call: ${names}.\n` +
					`Reports saved:\n${reportLines}\n` +
					`Progress: ${stats.done}/${stats.total} done (${stats.percent}%). Next pending: ${next}.\n` +
					`Now write concise completion reports to the user in the chat (what changed, files, verification)${followUp}.`;
				return {
					content: [{ type: "text", text }],
					details: snapshotDetails("complete", {
						completedIds,
						completed,
						...(completed.length === 1
							? {
									id: completed[0].id,
									item: { ...targets[0].item },
									report: targets[0].report,
									completedId: completed[0].id,
								}
							: {}),
					}),
				};
			}

			const id = typeof params?.id === "number" ? params.id : NaN;
			if (!Number.isFinite(id)) throw new Error(`todo: \`id\` is required for action \`${action}\`.`);
			const item = findItem(id);

			if (action === "start") {
				if (item.status === "done") {
					throw new Error(`todo: task #${id} "${item.title}" is already done; reopen it first.`);
				}
				const other = state.items.find((i) => i.status === "in_progress" && i.id !== id);
				if (other) {
					throw new Error(
						`todo: task #${other.id} "${other.title}" is already in progress; complete or block it before starting #${id}.`,
					);
				}
				item.status = "in_progress";
				item.startedAt = item.startedAt ?? now;
				item.updatedAt = now;
				state.updatedAt = now;
				refreshCockpit();
				const stats = computeStats();
				return {
					content: [
						{
							type: "text",
							text: `Started #${id} "${item.title}". Progress: ${stats.done}/${stats.total} done. Work on it now; when finished call todo complete with a concrete report (or completions for several verified tasks at once).`,
						},
					],
					details: snapshotDetails("start", { id, item: { ...item } }),
				};
			}

			if (action === "complete") {
				const report = requireText(params?.report, "completion report", 12);
				if (item.status === "done") {
					throw new Error(`todo: task #${id} "${item.title}" is already done.`);
				}
				item.status = "done";
				item.report = report;
				item.startedAt = item.startedAt ?? now;
				item.completedAt = now;
				item.updatedAt = now;
				state.updatedAt = now;
				refreshCockpit();
				const stats = computeStats();
				const next = stats.next ? `#${stats.next.id} "${stats.next.title}"` : "none";
				const text =
					`Completed #${id} "${item.title}". Report saved: ${report}\n` +
					`Progress: ${stats.done}/${stats.total} done (${stats.percent}%). Next pending: ${next}.\n` +
					`Now write a concise completion report to the user in the chat (what changed, files, verification), then call todo start for the next task.`;
				return {
					content: [{ type: "text", text }],
					details: snapshotDetails("complete", {
						id,
						item: { ...item },
						report,
						completedId: id,
						completedIds: [id],
						completed: [{ id: item.id, title: item.title, report }],
					}),
				};
			}

			if (action === "block") {
				const report = requireText(params?.report, "block report", 12);
				item.status = "blocked";
				item.report = report;
				item.updatedAt = now;
				state.updatedAt = now;
				refreshCockpit();
				const text =
					`Blocked #${id} "${item.title}". Report saved: ${report}\n` +
					`Tell the user what is blocking progress and what you need to continue.`;
				return {
					content: [{ type: "text", text }],
					details: snapshotDetails("block", { id, item: { ...item }, report }),
				};
			}

			if (action === "reopen") {
				item.status = "pending";
				delete item.report;
				delete item.completedAt;
				delete item.startedAt;
				item.updatedAt = now;
				state.updatedAt = now;
				refreshCockpit();
				return {
					content: [{ type: "text", text: `Reopened #${id} "${item.title}" (pending).` }],
					details: snapshotDetails("reopen", { id, item: { ...item } }),
				};
			}

			if (action === "update") {
				const hasTitle = typeof params?.title === "string" && params.title.trim().length > 0;
				const hasDetails = typeof params?.details === "string" && params.details.trim().length > 0;
				if (!hasTitle && !hasDetails) {
					throw new Error("todo: `update` requires `title` and/or `details`.");
				}
				if (hasTitle) item.title = requireText(params.title, "title", 2);
				if (hasDetails) item.details = requireText(params.details, "details", 12);
				item.updatedAt = now;
				state.updatedAt = now;
				refreshCockpit();
				return {
					content: [{ type: "text", text: `Updated #${id} "${item.title}".` }],
					details: snapshotDetails("update", { id, item: { ...item } }),
				};
			}

			throw new Error(`todo: unknown action "${action}".`);
		},

		renderCall(args: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			const action = String(args?.action ?? "");
			let detail = "";
			if (action === "set") {
				const n = Array.isArray(args?.items) ? args.items.length : 0;
				detail = pluralEn(n, "task");
			} else if (action === "add") {
				detail = inlineText(args?.title ?? "", 50);
			} else if (action === "complete" && Array.isArray(args?.completions)) {
				const ids = args.completions
					.map((entry: any) => (typeof entry?.id === "number" ? `#${entry.id}` : ""))
					.filter(Boolean);
				detail = ids.length > 0 ? ids.join(", ") : pluralEn(args.completions.length, "task");
			} else if (action === "update") {
				detail = `#${args?.id} ${inlineText(args?.title ?? "", 40)}`;
			} else if (typeof args?.id === "number") {
				detail = `#${args.id}`;
			}
			const line = `${indent}${theme.fg("dim", "·")} ${theme.fg("muted", "todo".padEnd(5))} ${theme.fg("text", action)}${detail ? ` ${theme.fg("muted", detail)}` : ""}`;
			return placeLine(context, line);
		},

		renderResult(result: any, options: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			if (options?.isPartial) {
				return placeLine(context, `${indent}${theme.fg("accent", "◦")} ${theme.fg("dim", "…")}`);
			}
			const ok = !context?.isError;
			const details = (result?.details ?? {}) as any;
			const output = textOfResult(result);
			if (!ok) {
				const msg = firstLine(output, 100) || "todo error";
				return placeLine(context, `${indent}${theme.fg("error", "✗")} ${theme.fg("error", msg)}`);
			}
			const items: TodoItemView[] = Array.isArray(details?.items) ? details.items : [];
			const done = items.filter((i) => i.status === "done").length;
			const total = items.length;
			const action = String(details?.action ?? "");
			const item: TodoItemView | undefined = details?.item;
			const parts: string[] = [];
			const sep = theme.fg("dim", " · ");

			if (action === "set") {
				parts.push(theme.fg("muted", `${pluralEn(total, "task")} created`));
			} else if (action === "add" && item) {
				parts.push(theme.fg("muted", `#${item.id} ${inlineText(item.title, 36)}`));
			} else if (action === "start" && item) {
				parts.push(theme.fg("accent", `▸ #${item.id}`), theme.fg("text", inlineText(item.title, 40)));
			} else if (action === "complete") {
				const completed: { id: number; title: string; report?: string }[] = Array.isArray(details?.completed)
					? details.completed
					: item
						? [{ id: item.id, title: item.title, report: item.report ?? details?.report ?? "" }]
						: [];
				if (completed.length > 0) {
					parts.push(theme.fg("success", completed.map((entry) => `#${entry.id}`).join(", ")));
					if (completed.length === 1) {
						parts.push(theme.fg("text", inlineText(completed[0].title, 36)));
					} else {
						parts.push(theme.fg("muted", `${pluralEn(completed.length, "task")} completed`));
					}
					const reports = completed.map((entry) => entry.report).filter(Boolean) as string[];
					if (reports.length === 1) parts.push(theme.fg("muted", inlineText(reports[0], 44)));
					else if (reports.length > 1) parts.push(theme.fg("muted", `${reports.length} reports`));
				} else {
					parts.push(theme.fg("muted", "completed"));
				}
			} else if (action === "block" && item) {
				parts.push(theme.fg("error", `#${item.id}`), theme.fg("text", inlineText(item.title, 36)));
				const report = item.report ?? details?.report ?? "";
				if (report) parts.push(theme.fg("error", inlineText(report, 40)));
			} else if (action === "reopen" && item) {
				parts.push(theme.fg("muted", `#${item.id}`), theme.fg("text", inlineText(item.title, 40)));
			} else if (action === "update" && item) {
				parts.push(theme.fg("muted", `updated #${item.id}`), theme.fg("text", inlineText(item.title, 40)));
			} else if (action === "clear") {
				parts.push(theme.fg("muted", "cleared"));
			} else {
				parts.push(theme.fg("muted", "list"));
			}
			if (total > 0 && action !== "clear") {
				parts.push(theme.fg("muted", `${done}/${total}`));
			}
			const time = context?.durationMs != null ? `${Math.max(1, Math.round(context.durationMs))}ms` : "";
			if (time) parts.push(theme.fg("dim", time));

			let line = `${indent}${ok ? theme.fg("success", "✓") : theme.fg("error", "✗")} ${parts.join(sep)}`;
			if (options?.expanded && output.trim()) {
				let detailText = output;
				if (action === "complete") {
					const completed: { id: number; title: string; report?: string }[] = Array.isArray(details?.completed)
						? details.completed
						: item?.report
							? [{ id: item.id, title: item.title, report: item.report }]
							: [];
					if (completed.length > 0) {
						const reports = completed
							.map((entry) => `#${entry.id} ${entry.title}\nReport: ${entry.report ?? ""}`)
							.join("\n\n");
						detailText = `${reports}\n\n${output}`;
					}
				}
				const lines = detailText.split("\n");
				const limit = 160;
				const shown = lines.slice(0, limit).map((l) => `${indent}${theme.fg("border", "│")} ${theme.fg("toolOutput", l)}`);
				if (lines.length > limit) shown.push(`${indent}${theme.fg("dim", `… ${lines.length - limit} more`)}`);
				line += `\n${shown.join("\n")}`;
			}
			return placeLine(context, line);
		},
	});

	pi.registerShortcut(Key.f2, {
		description: "Open the todo list",
		handler: async (ctx: any) => {
			await openTodoMenu(ctx as ExtensionContext);
		},
	});

	pi.registerCommand("todo", {
		description: "Open the visible agent todo list",
		handler: async (_args: string, ctx: any) => {
			await openTodoMenu(ctx as ExtensionContext);
		},
	});

	pi.registerCommand("todos", {
		description: "Alias for /todo — open the visible agent todo list",
		handler: async (_args: string, ctx: any) => {
			await openTodoMenu(ctx as ExtensionContext);
		},
	});
}
