/**
 * Shared UI primitives for the Control Deck (exhibit / ballet aesthetic).
 * Pure helpers: no global state, no direct imports from other extensions.
 */

import type { Component, MarkdownTheme } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export type ThemeLike = any;

export interface HitRegion {
	row: number;
	start: number;
	end: number;
	id: string;
	payload?: unknown;
	disabled?: boolean;
	reason?: string;
}

/** Simple row/column hit map. Build it in the same layout pass that renders lines. */
export class HitMap {
	regions: HitRegion[] = [];

	clear(): void {
		this.regions = [];
	}

	add(row: number, start: number, end: number, id: string, payload?: unknown, extra?: Partial<HitRegion>): void {
		if (end <= start || row < 0) return;
		this.regions.push({ row, start, end, id, payload, ...extra });
	}

	find(row: number, x: number): HitRegion | undefined {
		// Prefer the most recently added matching region (nested buttons win).
		for (let i = this.regions.length - 1; i >= 0; i--) {
			const r = this.regions[i]!;
			if (r.row === row && x >= r.start && x < r.end) return r;
		}
		return undefined;
	}
}

export function pluralEn(n: number, one: string, many?: string): string {
	return `${n} ${n === 1 ? one : (many ?? `${one}s`)}`;
}

export function formatDuration(ms: number | undefined): string {
	if (ms == null) return "";
	if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatClock(ts: number): string {
	const d = new Date(ts);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatElapsed(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const mm = String(m).padStart(2, "0");
	const ss = String(s).padStart(2, "0");
	return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Plain-text word wrap respecting display width. Preserves explicit newlines. */
export function wrapPlain(text: string, width: number): string[] {
	const maxW = Math.max(1, width);
	const out: string[] = [];
	for (const rawLine of String(text ?? "").replace(/\r\n/g, "\n").split("\n")) {
		if (!rawLine.trim()) {
			out.push("");
			continue;
		}
		const words = rawLine.trim().split(/\s+/);
		let current = "";
		const pushCurrent = () => {
			if (current) out.push(current);
			current = "";
		};
		for (const word of words) {
			if (visibleWidth(word) > maxW) {
				pushCurrent();
				// Break long word by visible columns
				let chunk = "";
				for (const ch of Array.from(word)) {
					if (visibleWidth(chunk + ch) > maxW) {
						if (chunk) out.push(chunk);
						chunk = ch;
					} else {
						chunk += ch;
					}
				}
				current = chunk;
				continue;
			}
			const candidate = current ? `${current} ${word}` : word;
			if (visibleWidth(candidate) <= maxW) {
				current = candidate;
			} else {
				pushCurrent();
				current = word;
			}
		}
		pushCurrent();
	}
	return out.length > 0 ? out : [""];
}

export function inlineText(value: unknown, max = 80): string {
	const text = typeof value === "string" ? value : "";
	const first = text.split("\n").find((l) => l.trim())?.trim() ?? "";
	if (first.length <= max) return first;
	return `${first.slice(0, Math.max(1, max - 1))}…`;
}

export function firstLine(value: unknown, max = 70): string {
	return inlineText(value, max);
}

export function textOfResult(result: any): string {
	const content = result?.content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((c: any) => c?.type === "text" && typeof c.text === "string")
		.map((c: any) => c.text)
		.join("\n");
}

export function padStyled(s: string, width: number): string {
	const w = Math.max(0, width);
	const truncated = truncateToWidth(s, w);
	const gap = w - visibleWidth(truncated);
	return gap > 0 ? truncated + " ".repeat(gap) : truncated;
}

export function fitWidth(s: string, width: number): string {
	return truncateToWidth(s, Math.max(0, width));
}

/** Fit a value into an exact visible width, ANSI-safe. */
export function fitField(value: unknown, width: number, align: "left" | "right" | "center" = "left"): string {
	const w = Math.max(0, Math.floor(width));
	if (w === 0) return "";
	const raw = String(value ?? "");
	const cut = truncateToWidth(raw, w);
	const gap = Math.max(0, w - visibleWidth(cut));
	if (align === "right") return " ".repeat(gap) + cut;
	if (align === "center") {
		const left = Math.floor(gap / 2);
		return " ".repeat(left) + cut + " ".repeat(gap - left);
	}
	return cut + " ".repeat(gap);
}

/** Always return exactly `width` visible columns; right side has priority. */
export function justify(left: string, right: string, width: number): string {
	const w = Math.max(0, Math.floor(width));
	if (w === 0) return "";
	const l = String(left ?? "");
	const r = String(right ?? "");
	if (!r) return padStyled(l, w);
	const rw = visibleWidth(r);
	if (rw >= w) return truncateToWidth(r, w);
	const avail = w - rw - 1;
	const lcut = avail > 0 ? truncateToWidth(l, avail) : "";
	const lw = visibleWidth(lcut);
	const gap = Math.max(1, w - lw - rw);
	return padStyled(truncateToWidth(`${lcut}${" ".repeat(gap)}${r}`, w), w);
}

export const fitBoth = justify;

export interface ModalMetrics {
	/** Max overlay height in terminal rows derived from terminal geometry only. */
	maxHeightRows: number;
	/** Exact number of rows the overlay component returns (including frame). */
	outerRows: number;
	/** Exact scrollable/padded body rows (outerRows - 6). */
	bodyRows: number;
}

/** Fixed overlay geometry: depends only on terminal rows, never on content. */
export function modalMetrics(rows: number): ModalMetrics {
	const r = Math.max(8, Math.floor(Number.isFinite(rows) ? rows : 32));
	const maxHeightRows = Math.max(8, Math.min(r - 2, Math.floor(r * 0.86)));
	const outerRows = Math.max(7, maxHeightRows);
	const bodyRows = Math.max(1, outerRows - 6);
	return { maxHeightRows, outerRows, bodyRows };
}

/** Pad/truncate a set of lines to exactly `rows` entries. */
export function fitRows(lines: string[], rows: number, filler: () => string = () => ""): string[] {
	const target = Math.max(0, Math.floor(rows));
	const out = lines.slice(0, target);
	while (out.length < target) out.push(filler());
	return out;
}

export function centerInLine(s: string, width: number): string {
	const w = Math.max(0, width);
	const sw = visibleWidth(s);
	if (sw >= w) return truncateToWidth(s, w);
	return " ".repeat(Math.floor((w - sw) / 2)) + s;
}

export function themeKey(theme: ThemeLike): string {
	return `${theme?.name ?? ""}|${theme?.appearance ?? ""}`;
}

export function bgAnsiFor(theme: ThemeLike, token = "userMessageBg"): string {
	try {
		if (typeof theme?.getBgAnsi === "function") {
			const value = theme.getBgAnsi(token);
			if (typeof value === "string" && value) return value;
		}
	} catch {
		// fall through
	}
	try {
		const styled = theme.bg(token, " ");
		const match = styled.match(/\x1b\[[0-9;]*m/);
		return match ? match[0] : "";
	} catch {
		return "";
	}
}

export function paintPanelLine(bgAnsi: string, line: string, width: number): string {
	const w = Math.max(1, Math.floor(width));
	const fitted = padStyled(line, w);
	if (!bgAnsi) return fitted;
	const patched = fitted
		.replaceAll("\x1b[49m", `\x1b[49m${bgAnsi}`)
		.replaceAll("\x1b[0m", `\x1b[0m${bgAnsi}`);
	return `${bgAnsi}${patched}\x1b[49m`;
}

/** Paint one persistent panel row; always exactly `width` visible columns. */
export function panelRow(theme: ThemeLike, raw: string, width: number, token = "userMessageBg"): string {
	const w = Math.max(1, Math.floor(width));
	const fitted = padStyled(raw, w);
	return paintPanelLine(bgAnsiFor(theme, token), fitted, w);
}

export function paintPanelLines(theme: ThemeLike, lines: string[], width: number, token = "userMessageBg"): string[] {
	const bg = bgAnsiFor(theme, token);
	return lines.map((line) => paintPanelLine(bg, line, width));
}

export function progressBar(percent: number, width: number, theme: ThemeLike, opts?: { successToken?: string }): string {
	const w = Math.max(1, Math.min(width, 40));
	const pct = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
	const filled = Math.round((pct / 100) * w);
	const fillToken = pct >= 100 ? (opts?.successToken ?? "success") : "accent";
	return `${theme.fg(fillToken, "█".repeat(filled))}${theme.fg("dim", "░".repeat(Math.max(0, w - filled)))}`;
}

/** Safe button style with fallback for 256-colour / exotic themes. */
export function buttonStyle(
	theme: ThemeLike,
	label: string,
	state: "idle" | "hover" | "pressed" | "active" | "danger" | "disabled",
): string {
	const th = theme;
	try {
		if (state === "active") {
			return th.style(label, { fg: th.colors.userMessageBg, bg: th.colors.accent, bold: true });
		}
		if (state === "danger") {
			return th.style(label, { fg: th.colors.userMessageBg, bg: th.colors.error, bold: true });
		}
		if (state === "hover" || state === "pressed") {
			return th.style(label, {
				fg: th.colors.text,
				bg: th.colors.selectedBg,
				bold: true,
				underline: state === "pressed",
			});
		}
		if (state === "disabled") {
			return th.fg("muted", label);
		}
		return th.fg("text", label);
	} catch {
		if (state === "active" || state === "danger") return th.inverse(label);
		if (state === "hover" || state === "pressed") return th.inverse(label);
		if (state === "disabled") return th.fg("dim", label);
		return label;
	}
}

export function bracketStyle(theme: ThemeLike, state: "idle" | "hover" | "pressed" | "active" | "danger" | "disabled"): string {
	if (state === "active" || state === "danger") return theme.fg("accent", "[");
	if (state === "hover" || state === "pressed") return theme.fg("accent", "[");
	if (state === "disabled") return theme.fg("dim", "[");
	return theme.fg("borderAccent", "[");
}

/** Render a clickable bracket button label. */
export function pill(theme: ThemeLike, label: string, state: Parameters<typeof buttonStyle>[2] = "idle"): string {
	try {
		const bracketToken =
			state === "active" || state === "danger" || state === "hover" || state === "pressed"
				? "accent"
				: state === "disabled"
					? "dim"
					: "borderAccent";
		return `${theme.fg(bracketToken, "[")} ${buttonStyle(theme, label, state)} ${theme.fg(bracketToken, "]")}`;
	} catch {
		return `[ ${label} ]`;
	}
}

export function chip(theme: ThemeLike, label: string, active = false): string {
	const th = theme;
	try {
		if (active) {
			return th.style(label, { fg: th.colors.text, bg: th.colors.selectedBg, bold: true });
		}
		return th.fg("muted", label);
	} catch {
		return active ? th.inverse(label) : label;
	}
}

export function markdownTheme(theme: ThemeLike): MarkdownTheme {
	const th = theme;
	return {
		heading: (text) => th.bold(th.fg("mdHeading", text)),
		link: (text) => th.fg("mdLink", text),
		linkUrl: (text) => th.fg("mdLinkUrl", text),
		code: (text) => th.fg("mdCode", text),
		codeBlock: (text) => th.fg("mdCodeBlock", text),
		codeBlockBorder: (text) => th.fg("mdCodeBlockBorder", text),
		quote: (text) => th.fg("mdQuote", text),
		quoteBorder: (text) => th.fg("mdQuoteBorder", text),
		hr: (text) => th.fg("mdHr", text),
		listBullet: (text) => th.fg("mdListBullet", text),
		bold: (text) => th.bold(text),
		italic: (text) => th.italic(text),
		strikethrough: (text) => th.strikethrough(text),
		underline: (text) => th.underline(text),
	};
}

// --- Framed overlay helpers -------------------------------------------------

export function frameTop(theme: ThemeLike, width: number): string {
	const w = Math.max(2, width);
	return theme.fg("border", `╭${"─".repeat(Math.max(0, w - 2))}╮`);
}

export function frameBottom(theme: ThemeLike, width: number): string {
	const w = Math.max(2, width);
	return theme.fg("border", `╰${"─".repeat(Math.max(0, w - 2))}╯`);
}

export function frameHeader(theme: ThemeLike, width: number, left: string, right = ""): string {
	const inner = Math.max(1, width - 4);
	const border = (s: string) => theme.fg("border", s);
	return `${border("│")} ${padStyled(justify(left, right, inner), inner)} ${border("│")}`;
}

export function frameRule(theme: ThemeLike, width: number): string {
	const inner = Math.max(1, width - 4);
	return `${theme.fg("border", "│")} ${theme.fg("borderMuted", "─".repeat(inner))} ${theme.fg("border", "│")}`;
}

export function frameBody(theme: ThemeLike, width: number, content: string, scrollChar = " "): string {
	const inner = Math.max(1, width - 4);
	const contentW = Math.max(1, inner - visibleWidth(scrollChar) - (scrollChar ? 1 : 0));
	const c = padStyled(truncateToWidth(content, contentW), contentW);
	if (!scrollChar) return `${theme.fg("border", "│")} ${c} ${theme.fg("border", "│")}`;
	return `${theme.fg("border", "│")} ${c} ${scrollChar} ${theme.fg("border", "│")}`;
}

export function frameFooter(theme: ThemeLike, width: number, left: string, right = ""): string {
	const inner = Math.max(1, width - 4);
	const border = (s: string) => theme.fg("border", s);
	return `${border("│")} ${padStyled(justify(left, right, inner), inner)} ${border("│")}`;
}

export function hint(theme: ThemeLike, key: string, label: string): string {
	return `${theme.fg("accent", key)}${theme.fg("muted", ` ${label}`)}`;
}

export function scrollbarChars(
	theme: ThemeLike,
	viewport: number,
	total: number,
	scroll: number,
	maxScroll: number,
): string[] {
	const chars: string[] = Array.from({ length: Math.max(0, viewport) }, () => " ");
	if (total > viewport && viewport > 0) {
		const track = theme.fg("scrollbarTrack", "│");
		const thumb = theme.fg("scrollbarThumb", "┃");
		const thumbSize = Math.max(1, Math.round((viewport / total) * viewport));
		const thumbTop =
			maxScroll <= 0 ? 0 : Math.round((scroll / maxScroll) * (viewport - thumbSize));
		for (let i = 0; i < viewport; i++) {
			chars[i] = i >= thumbTop && i < thumbTop + thumbSize ? thumb : track;
		}
	}
	return chars;
}

export class LineComponent implements Component {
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
		const w = Math.max(1, width);
		if (this.cachedLines !== undefined && this.cachedWidth === w) return this.cachedLines;
		this.cachedWidth = w;
		this.cachedLines = this.line.split("\n").map((l) => truncateToWidth(l, w));
		return this.cachedLines;
	}
}

export function placeLine(context: any, line: string): Component {
	const existing = context?.lastComponent;
	if (existing instanceof LineComponent) {
		existing.set(line);
		return existing;
	}
	const component = new LineComponent();
	component.set(line);
	return component;
}
