/**
 * English plan overlay with mouse + buttons/scroll.
 */

import {
	Key,
	Markdown,
	matchesKey,
	visibleWidth,
	type Component,
} from "@earendil-works/pi-tui";
import {
	HitMap,
	chip,
	fitField,
	frameBody,
	frameBottom,
	frameFooter,
	frameHeader,
	frameRule,
	frameTop,
	inlineText,
	markdownTheme,
	modalMetrics,
	paintPanelLines,
	pill,
	pluralEn,
	scrollbarChars,
	themeKey,
} from "./kit.ts";
import { getBridge } from "./bridge.ts";

export interface PlanSnapshot {
	plan: string;
	title: string;
	updatedAt: number | null;
	active: boolean;
}

export type PlanMenuResult = { action: "toggle" | "clear" | "close" };

function formatTime(ts: number): string {
	const d = new Date(ts);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function stripTitleHeading(text: string, knownTitle: string): string {
	const lines = text.split("\n");
	let i = 0;
	while (i < lines.length && !lines[i]!.trim()) i++;
	if (i < lines.length) {
		const m = /^#\s+(.+?)\s*#*\s*$/.exec(lines[i]!.trim());
		if (m && (!knownTitle || m[1]!.trim().toLowerCase() === knownTitle.trim().toLowerCase())) {
			lines.splice(i, 1);
			return lines.join("\n").trim();
		}
	}
	return text.trim();
}

function wrapCentered(theme: any, text: string, token: string, width: number): string[] {
	const style = (s: string) => theme.fg(token, s);
	const w = visibleWidth(text);
	const pad = Math.max(0, Math.floor((width - Math.min(w, width)) / 2));
	return [`${" ".repeat(pad)}${style(text)}`];
}

export class PlanMenu implements Component {
	private readonly tui: any;
	private readonly getTheme: () => any;
	private readonly snapshot: PlanSnapshot;
	private readonly close: (result?: PlanMenuResult) => void;

	private scroll = 0;
	private lastWidth = 0;
	private cacheKey = "";
	private cachedLines: string[] = [];
	private contentKey = "";
	private contentLines: string[] = [];
	private markdown: Markdown | null = null;
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;
	private viewport = 1;
	private maxScroll = 0;
	private footerRow = 10;

	constructor(tui: any, getTheme: () => any, snapshot: PlanSnapshot, close: (result?: PlanMenuResult) => void) {
		this.tui = tui;
		this.getTheme = getTheme;
		this.snapshot = snapshot;
		this.close = close;
	}

	invalidate(): void {
		this.cacheKey = "";
		this.cachedLines = [];
		this.contentKey = "";
		this.contentLines = [];
		this.markdown?.invalidate();
		this.markdown = null;
		this.hits.clear();
	}

	private emptyLines(cw: number, theme: any): string[] {
		const lines: string[] = [""];
		const center = (text: string, token: string) => {
			const styled = theme.fg(token, text);
			const pad = Math.max(0, Math.floor((cw - visibleWidth(text)) / 2));
			lines.push(`${" ".repeat(pad)}${styled}`);
		};
		center("No plan yet", "text");
		center("Ask the agent to research the task —", "muted");
		center("the finished plan will appear here.", "muted");
		lines.push("");
		if (this.snapshot.active) center("/plan <task> — start research", "accent");
		else center("/plan — enter plan mode", "accent");
		lines.push("");
		return lines;
	}

	private ensureContent(contentW: number, theme: any): void {
		const key = `${contentW}|${this.snapshot.plan}|${this.snapshot.title}|${this.snapshot.active}|${themeKey(theme)}`;
		if (key === this.contentKey) return;
		this.contentKey = key;
		this.markdown?.invalidate();
		this.markdown = null;
		const raw = this.snapshot.plan.trim();
		if (!raw) {
			this.contentLines = this.emptyLines(contentW, theme);
			return;
		}
		const body = stripTitleHeading(raw, this.snapshot.title);
		if (!body.trim()) {
			this.contentLines = this.emptyLines(contentW, theme);
			return;
		}
		const md = new Markdown(body, 0, 0, markdownTheme(theme), {
			color: (text: string) => theme.fg("text", text),
		});
		this.markdown = md;
		const rendered = md.render(contentW).map((line) => line);
		this.contentLines = ["", ...rendered, ""];
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.getTheme();
		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const metrics = modalMetrics(rows);
		const bodyRows = metrics.bodyRows;
		const withScroll = w >= 52;
		const innerW = Math.max(1, w - 4);
		const contentW = withScroll ? Math.max(1, w - 6) : innerW;

		this.ensureContent(contentW, theme);
		const total = Math.max(1, this.contentLines.length);
		// Fixed body height: the modal never resizes with plan length, empty state
		// or todo metadata; content scrolls inside the fixed body.
		const viewport = bodyRows;
		const maxScroll = Math.max(0, total - viewport);
		this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));

		const todo = (() => {
			try {
				return getBridge().todo?.stats();
			} catch {
				return undefined;
			}
		})();
		const key = `${w}|${rows}|${bodyRows}|${themeKey(theme)}|${this.scroll}|${contentW}|${this.snapshot.plan.length}|${this.snapshot.active}|${this.snapshot.title}|${this.snapshot.updatedAt ?? ""}|${todo?.done ?? 0}/${todo?.total ?? 0}|${this.hoveredId ?? ""}|${this.pressedId ?? ""}`;
		if (key === this.cacheKey && this.cachedLines.length > 0) return this.cachedLines;
		this.cacheKey = key;
		this.lastWidth = w;
		this.viewport = viewport;
		this.maxScroll = maxScroll;
		this.hits.clear();

		const lines: string[] = [];
		lines.push(frameTop(theme, w));

		const left =
			`${theme.fg("accent", "◦")} ${theme.fg("accent", "P L A N")}` +
			(this.snapshot.title ? `  ${theme.fg("dim", "·")}  ${theme.fg("text", inlineText(this.snapshot.title, Math.max(10, innerW - 40)))}` : "");
		const meta: string[] = [];
		if (todo && todo.total > 0) {
			meta.push(theme.fg("muted", `todo ${todo.done}/${todo.total}`));
		}
		if (this.snapshot.active) {
			meta.push(theme.fg("accent", "● plan mode"));
		}
		if (this.snapshot.updatedAt) {
			meta.push(theme.fg("dim", `${this.snapshot.active ? "" : "updated "}${formatTime(this.snapshot.updatedAt)}`));
		}
		let right = meta.join(theme.fg("dim", " · "));
		if (visibleWidth(left) + (right ? visibleWidth(right) + 2 : 0) > innerW) {
			right = this.snapshot.active ? theme.fg("accent", "● plan mode") : "";
		}
		lines.push(frameHeader(theme, w, left, right));
		lines.push(frameRule(theme, w));

		const scrollChars = withScroll ? scrollbarChars(theme, viewport, total, this.scroll, maxScroll) : [];
		for (let i = 0; i < viewport; i++) {
			const raw = this.contentLines[this.scroll + i] ?? "";
			lines.push(frameBody(theme, w, raw, withScroll ? scrollChars[i] ?? " " : ""));
		}
		lines.push(frameRule(theme, w));

		const footerRow = 4 + viewport;
		this.footerRow = footerRow;
		const buttons: Array<{ id: "toggle" | "clear" | "close"; label: string }> = [
			{ id: "toggle", label: fitField(this.snapshot.active ? "Exit plan" : "Enter plan", 10, "center") },
			{ id: "clear", label: "Clear" },
			{ id: "close", label: "Close" },
		];
		let footerText = "";
		let fx = 0;
		const regions: Array<{ id: string; start: number; end: number }> = [];
		for (let i = 0; i < buttons.length; i++) {
			const b = buttons[i]!;
			if (i > 0) {
				footerText += theme.fg("dim", " ");
				fx += 1;
			}
			let state: "idle" | "hover" | "pressed" = "idle";
			if (this.pressedId === b.id) state = "pressed";
			else if (this.hoveredId === b.id) state = "hover";
			const text = pill(theme, b.label, state);
			const plainW = visibleWidth(`[ ${b.label} ]`);
			regions.push({ id: b.id, start: fx, end: fx + plainW });
			footerText += text;
			fx += plainW;
		}
		const footerRight =
			innerW - fx >= 24
				? theme.fg("dim", total > viewport ? `${this.scroll + 1}–${this.scroll + viewport} of ${total}` : "↑↓ scroll · q/F4 close")
				: "";
		lines.push(frameFooter(theme, w, footerText, footerRight));
		for (const r of regions) this.hits.add(footerRow, 2 + r.start, 2 + r.end, r.id);
		lines.push(frameBottom(theme, w));

		const painted = paintPanelLines(theme, lines, w, "userMessageBg");
		this.cachedLines = painted;
		return painted;
	}

	handleInput(data: string): void {
		if (
			matchesKey(data, Key.escape) ||
			matchesKey(data, Key.ctrl("c")) ||
			matchesKey(data, Key.f4) ||
			data === "q" ||
			data === "Q"
		) {
			this.close({ action: "close" });
			return;
		}
		const page = Math.max(1, this.viewport - 1);
		let next = this.scroll;
		if (matchesKey(data, Key.up) || data === "k") next -= 1;
		else if (matchesKey(data, Key.down) || data === "j") next += 1;
		else if (matchesKey(data, Key.pageUp) || data === "b") next -= page;
		else if (matchesKey(data, Key.pageDown) || data === " " || data === "f") next += page;
		else if (matchesKey(data, Key.home) || data === "g") next = 0;
		else if (matchesKey(data, Key.end) || data === "G") next = this.maxScroll;
		else return;
		next = Math.max(0, Math.min(this.maxScroll, next));
		if (next === this.scroll) return;
		this.scroll = next;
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
		if (event.type === "move") {
			if (hit && hit.id !== this.hoveredId) {
				this.hoveredId = hit.id;
				this.tui?.requestRender?.();
			}
			return hit ? { handled: true } : undefined;
		}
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
			if (!hit) return undefined;
			if (hit.id === "toggle") this.close({ action: "toggle" });
			else if (hit.id === "clear") this.close({ action: "clear" });
			else if (hit.id === "close") this.close({ action: "close" });
			return { handled: true, render: true };
		}
		return undefined;
	}
}
