/**
 * English memory overlay: file list + markdown preview, mouse and buttons.
 */

import {
	Key,
	Markdown,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	type Component,
} from "@earendil-works/pi-tui";
import {
	HitMap,
	bgAnsiFor,
	frameBody,
	frameBottom,
	frameFooter,
	frameHeader,
	frameRule,
	frameTop,
	inlineText,
	markdownTheme,
	modalMetrics,
	padStyled,
	paintPanelLines,
	pill,
	pluralEn,
	scrollbarChars,
	themeKey,
} from "./kit.ts";

export interface MemoryDoc {
	name: string;
	content: string;
	bytes: number;
	lines: number;
}

export interface MemoryMenuData {
	files: MemoryDoc[];
	totalChars: number;
	totalBytes: number;
	updatedAt: number | null;
}

export interface MemoryMenuResult {
	action: "edit" | "review" | "agents" | "close";
	file?: string;
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export class MemoryMenu implements Component {
	private readonly tui: any;
	private readonly getTheme: () => any;
	private readonly getData: () => MemoryMenuData;
	private readonly buildSection: () => string | null;
	private readonly close: (result?: MemoryMenuResult) => void;
	private readonly notify: (message: string, type?: "info" | "warning" | "error") => void;

	private selected = 1;
	private selectedName: string | null = null;
	private scroll = 0;
	private lastWidth = 0;
	private cacheKey = "";
	private cachedLines: string[] = [];
	private previewKey = "";
	private previewLines: string[] = [];
	private markdown: Markdown | null = null;
	private hits = new HitMap();
	private pressedId: string | null = null;
	private hoveredId: string | null = null;
	private viewport = 1;
	private maxScroll = 0;
	private listStart = 0;
	private leftW = 0;
	private wide = true;
	private bodyStart = 3;
	private footerRow = 10;

	constructor(
		tui: any,
		getTheme: () => any,
		getData: () => MemoryMenuData,
		buildSection: () => string | null,
		close: (result?: MemoryMenuResult) => void,
		notify: (message: string, type?: "info" | "warning" | "error") => void,
	) {
		this.tui = tui;
		this.getTheme = getTheme;
		this.getData = getData;
		this.buildSection = buildSection;
		this.close = close;
		this.notify = notify;
		const data = getData();
		this.selected = data.files.length > 0 ? 1 : 0;
	}

	invalidate(): void {
		this.cacheKey = "";
		this.cachedLines = [];
		this.previewKey = "";
		this.previewLines = [];
		this.markdown?.invalidate();
		this.markdown = null;
		this.hits.clear();
	}

	private itemCount(data: MemoryMenuData): number {
		return 1 + data.files.length;
	}

	private selectedFileName(data: MemoryMenuData): string | null {
		if (this.selected <= 0) return null;
		return data.files[this.selected - 1]?.name ?? null;
	}

	private ensurePreview(contentW: number, theme: any, data: MemoryMenuData): void {
		const key = `${contentW}|${this.selected}|${data.files.length}|${data.updatedAt ?? ""}|${data.totalChars}|${themeKey(theme)}`;
		if (key === this.previewKey) return;
		this.previewKey = key;
		this.markdown?.invalidate();
		this.markdown = null;

		if (data.files.length === 0) {
			const lines: string[] = ["", "Memory is empty"];
			const center = (text: string, token: string) => {
				const styled = theme.fg(token, text);
				const pad = Math.max(0, Math.floor((contentW - visibleWidth(text)) / 2));
				lines.push(`${" ".repeat(pad)}${styled}`);
			};
			// Rebuild properly with centering
			lines.length = 0;
			lines.push("");
			center("Memory is empty", "text");
			center("No memory files yet —", "muted");
			center("nothing is added to the system prompt.", "muted");
			lines.push("");
			center("/memory new 05-notes.md — create a file", "accent");
			lines.push("");
			this.previewLines = lines;
			return;
		}

		let text: string;
		if (this.selected === 0) {
			text = this.buildSection() ?? "";
		} else {
			text = data.files[this.selected - 1]?.content.trim() ?? "";
		}
		if (!text) {
			const name = this.selected === 0 ? "memory" : this.selectedFileName(data) ?? "file";
			const label = this.selected === 0 ? "Memory is empty" : `${name} is empty`;
			const styled = theme.fg("text", label);
			const pad = Math.max(0, Math.floor((contentW - visibleWidth(label)) / 2));
			this.previewLines = ["", `${" ".repeat(pad)}${styled}`, `${" ".repeat(Math.max(0, Math.floor((contentW - visibleWidth("Press e to edit.")) / 2)))}${theme.fg("muted", "Press e to edit.")}`];
			return;
		}
		const md = new Markdown(text, 0, 0, markdownTheme(theme), {
			color: (text: string) => theme.fg("text", text),
		});
		this.markdown = md;
		this.previewLines = ["", ...md.render(contentW), ""];
	}

	private computeLayout(w: number, rows: number, data: MemoryMenuData, theme: any) {
		const innerW = Math.max(1, w - 4);
		const metrics = modalMetrics(rows);
		const bodyRows = metrics.bodyRows;
		let wide = w >= 76;
		let leftW = wide ? Math.max(20, Math.min(30, Math.floor(w * 0.27))) : 0;
		let rightW = wide ? w - 9 - leftW : w - 6;
		if (wide && rightW < 20) {
			wide = false;
			leftW = 0;
			rightW = w - 6;
		}
		this.ensurePreview(Math.max(1, rightW), theme, data);
		const items = this.itemCount(data);
		const total = this.previewLines.length;
		// Fixed body height: only terminal geometry decides it. Empty/short/long
		// previews and selection changes never resize the modal.
		const viewport = bodyRows;
		const maxScroll = Math.max(0, total - viewport);
		this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));
		return { w, innerW, wide, leftW, rightW, viewport, bodyRows, total, maxScroll, items, metrics };
	}

	render(width: number): string[] {
		const w = Math.max(1, width);
		const theme = this.getTheme();
		const data = this.getData();
		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const layout = this.computeLayout(w, rows, data, theme);
		const { innerW, wide, leftW, rightW, viewport, bodyRows, total, maxScroll, items } = layout;
		const selectedName = this.selectedFileName(data);
		const filesKey = data.files.map((f) => `${f.name}:${f.bytes}:${f.lines}:${f.content.length}`).join(",");
		const key = `${w}|${rows}|${bodyRows}|${wide ? 1 : 0}|${themeKey(theme)}|${this.selected}|${this.scroll}|${filesKey}|${data.totalChars}|${data.updatedAt ?? ""}|${this.hoveredId ?? ""}|${this.pressedId ?? ""}`;
		if (key === this.cacheKey && this.cachedLines.length > 0) return this.cachedLines;
		this.cacheKey = key;
		this.lastWidth = w;
		this.viewport = viewport;
		this.maxScroll = maxScroll;
		this.wide = wide;
		this.leftW = leftW;
		this.bodyStart = 3;
		this.hits.clear();

		const lines: string[] = [];
		lines.push(frameTop(theme, w));
		const filesLabel = pluralEn(data.files.length, "file");
		const left =
			`${theme.fg("accent", "◦")} ${theme.fg("accent", "M E M O R Y")}  ${theme.fg("dim", "·")}  ` +
			(wide ? theme.fg("muted", filesLabel) : theme.fg("text", selectedName ?? "all memory"));
		const meta: string[] = [];
		if (data.updatedAt) meta.push(theme.fg("dim", `updated ${formatTime(data.updatedAt)}`));
		const tokens = Math.round(data.totalChars / 4);
		const sizeText = `${data.totalChars} chars ≈ ${tokens} tok`;
		meta.push(theme.fg(data.totalChars > 40000 ? "warning" : "dim", data.totalChars > 40000 ? `⚠ ${sizeText}` : sizeText));
		let right = meta.join(theme.fg("dim", " · "));
		if (visibleWidth(left) + (right ? visibleWidth(right) + 2 : 0) > innerW) right = "";
		lines.push(frameHeader(theme, w, left, right));
		lines.push(frameRule(theme, w));

		this.listStart = wide && items > bodyRows ? Math.max(0, Math.min(this.selected - Math.floor(bodyRows / 2), items - bodyRows)) : 0;
		const previewContentW = Math.max(1, rightW);
		const scrollChars = scrollbarChars(theme, bodyRows, total, this.scroll, maxScroll);

		for (let i = 0; i < bodyRows; i++) {
			const previewLine = this.previewLines[this.scroll + i] ?? "";
			if (wide) {
				const itemIndex = this.listStart + i;
				let leftCell = " ".repeat(leftW);
				if (itemIndex < items) {
					const label = itemIndex === 0 ? "all memory" : data.files[itemIndex - 1]?.name ?? "";
					const marker = itemIndex === 0 || label === "soul.md" ? "✦" : "·";
					const selected = itemIndex === this.selected;
					const raw = `${selected ? theme.fg("accent", "▸") : theme.fg("dim", " ")} ${theme.fg(selected ? "accent" : "dim", marker)} ${theme.fg(selected ? "text" : "muted", label)}`;
					if (selected) {
						const padded = truncateToWidth(raw, leftW);
						const full = padded + " ".repeat(Math.max(0, leftW - visibleWidth(padded)));
						const bg = bgAnsiFor(theme, "selectedBg");
						leftCell = bg ? `${bg}${full.replaceAll("\x1b[49m", `\x1b[49m${bg}`).replaceAll("\x1b[0m", `\x1b[0m${bg}`)}\x1b[49m` : theme.inverse(full);
						this.hits.add(this.bodyStart + i, 2, 2 + leftW, "item", itemIndex);
					} else {
						const padded = truncateToWidth(raw, leftW);
						leftCell = padded + " ".repeat(Math.max(0, leftW - visibleWidth(padded)));
						this.hits.add(this.bodyStart + i, 2, 2 + leftW, "item", itemIndex);
					}
				}
				const previewPadded = truncateToWidth(previewLine, previewContentW);
				const previewFull = previewPadded + " ".repeat(Math.max(0, previewContentW - visibleWidth(previewPadded)));
				const divider = theme.fg("borderMuted", "│");
				const scroll = scrollChars[i] ?? " ";
				const totalInner = leftW + 1 + 1 + previewContentW + 1 + 1;
				// frame: │ space leftCell space │ space preview space scroll space │
				const rawLine = `${theme.fg("border", "│")} ${leftCell} ${divider} ${previewFull} ${scroll} ${theme.fg("border", "│")}`;
				lines.push(rawLine);
			} else {
				const previewPadded = truncateToWidth(previewLine, Math.max(1, w - 6));
				lines.push(frameBody(theme, w, previewPadded, scrollChars[i] ?? " "));
			}
		}
		lines.push(frameRule(theme, w));

		const footerRow = 4 + bodyRows;
		this.footerRow = footerRow;
		const buttons: Array<{ id: string; label: string; disabled?: boolean; reason?: string }> = [
			{ id: "edit", label: "Edit", disabled: !selectedName, reason: "Select a file first" },
			{ id: "review", label: "Review" },
			{ id: "agents", label: "AGENTS" },
			{ id: "close", label: "Close" },
		];
		let footerText = "";
		let fx = 0;
		const regions: Array<{ id: string; start: number; end: number; disabled?: boolean; reason?: string }> = [];
		for (let i = 0; i < buttons.length; i++) {
			const b = buttons[i]!;
			if (i > 0) {
				footerText += theme.fg("dim", " ");
				fx += 1;
			}
			const hid = `${b.id}:${b.disabled ? "off" : ""}`;
			let state: Parameters<typeof pill>[2] = b.disabled ? "disabled" : "idle";
			if (!b.disabled) {
				if (this.pressedId === b.id) state = "pressed";
				else if (this.hoveredId === b.id) state = "hover";
			}
			const text = pill(theme, b.label, state);
			const plainW = visibleWidth(`[ ${b.label} ]`);
			regions.push({ id: b.id, start: fx, end: fx + plainW, disabled: b.disabled, reason: b.reason });
			footerText += text;
			fx += plainW;
		}
		const rightInfo =
			innerW - fx >= 22
				? theme.fg("dim", "↑↓ file · PgUp/PgDn scroll · e edit")
				: theme.fg("dim", "e edit · q close");
		lines.push(frameFooter(theme, w, footerText, rightInfo));
		for (const r of regions) {
			this.hits.add(footerRow, 2 + r.start, 2 + r.end, r.id, undefined, { disabled: r.disabled, reason: r.reason });
		}
		lines.push(frameBottom(theme, w));

		const painted = paintPanelLines(theme, lines, w, "userMessageBg");
		this.cachedLines = painted;
		return painted;
	}

	private editSelected(data: MemoryMenuData): void {
		const file = this.selectedFileName(data);
		if (!file) {
			this.notify("Select a file first", "info");
			return;
		}
		this.close({ action: "edit", file });
	}

	private activate(id: string, data: MemoryMenuData): void {
		if (id === "edit") this.editSelected(data);
		else if (id === "review") this.close({ action: "review" });
		else if (id === "agents") this.close({ action: "agents" });
		else if (id === "close") this.close({ action: "close" });
	}

	handleInput(data: string): void {
		const d = this.getData();
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q" || data === "Q") {
			this.close({ action: "close" });
			return;
		}
		if (data === "e" || data === "E" || matchesKey(data, Key.enter)) {
			this.editSelected(d);
			return;
		}
		if (data === "r" || data === "R") {
			this.close({ action: "review" });
			return;
		}
		if (data === "a" || data === "A") {
			this.close({ action: "agents" });
			return;
		}

		const rows = Math.max(1, this.tui?.terminal?.rows ?? 32);
		const width = this.lastWidth || Math.max(1, this.tui?.terminal?.columns ?? 80);
		const layout = this.computeLayout(width, rows, d, this.getTheme());
		let changed = false;
		if (matchesKey(data, Key.up) || data === "k") {
			const next = Math.max(0, this.selected - 1);
			if (next !== this.selected) {
				this.selected = next;
				this.scroll = 0;
				changed = true;
			}
		} else if (matchesKey(data, Key.down) || data === "j") {
			const next = Math.min(layout.items - 1, this.selected + 1);
			if (next !== this.selected) {
				this.selected = next;
				this.scroll = 0;
				changed = true;
			}
		} else if (matchesKey(data, Key.pageUp) || data === "b") {
			this.scroll = Math.max(0, this.scroll - Math.max(1, layout.viewport - 1));
			changed = true;
		} else if (matchesKey(data, Key.pageDown) || data === " " || data === "f") {
			this.scroll = Math.min(layout.maxScroll, this.scroll + Math.max(1, layout.viewport - 1));
			changed = true;
		} else if (matchesKey(data, Key.home) || data === "g") {
			this.scroll = 0;
			changed = true;
		} else if (matchesKey(data, Key.end) || data === "G") {
			this.scroll = layout.maxScroll;
			changed = true;
		} else {
			return;
		}
		if (!changed) return;
		this.invalidate();
		this.tui?.requestRender?.();
	}

	handleMouse(event: any): any {
		if (!event) return undefined;
		const d = this.getData();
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
			if (hit.id === "item" && typeof hit.payload === "number") {
				if (this.selected !== hit.payload) {
					this.selected = hit.payload;
					this.scroll = 0;
					this.tui?.requestRender?.();
				}
				return { handled: true, render: true };
			}
			if (hit.disabled) {
				if (hit.reason) this.notify(hit.reason, "info");
				return { handled: true };
			}
			this.activate(hit.id, d);
			return { handled: true, render: true };
		}
		return undefined;
	}
}
