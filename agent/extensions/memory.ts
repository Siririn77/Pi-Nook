/**
 * memory — долговременная память pi-агента.
 *
 * Все файлы `*.md` / `*.txt` из `~/.pi/agent/memory/` целиком впрыскиваются
 * в системный промпт при каждом запуске агента (`before_agent_start` →
 * `systemPromptOptions.sections["memory"]`). `soul.md` всегда идёт первым.
 *
 * Инструмент `memory` позволяет агенту самому вести память и учиться:
 * list | read | write | append | delete.
 *
 * Команды:
 *   /memory                 — меню памяти (просмотр, правка)
 *   /memory edit <file>     — редактировать файл
 *   /memory new <file>      — создать файл
 *   /memory agents          — редактировать ~/.pi/agent/AGENTS.md
 *   /memory review          — попросить агента провести ревизию памяти
 *   /memory list            — список файлов
 *   /memory path            — путь к каталогу памяти
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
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
import {
	MemoryMenu as CockpitMemoryMenu,
	type MemoryMenuData,
	type MemoryMenuResult,
} from "./ui/memory-menu.ts";
import { refreshCockpit, updateBridge } from "./ui/bridge.ts";
import { pluralEn } from "./ui/kit.ts";

// ---------------------------------------------------------------------------
// Константы и состояние файлов
// ---------------------------------------------------------------------------

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent");
const MEMORY_DIR = path.join(AGENT_DIR, "memory");
const AGENTS_PATH = path.join(AGENT_DIR, "AGENTS.md");
const SOUL_FILE = "soul.md";
const FILE_RE = /^[A-Za-z0-9._-]+\.(md|txt)$/;
const WARN_LINES = 200;
const WARN_BYTES = 12 * 1024;
const WARN_TOTAL_CHARS = 40000;

interface MemoryFileInfo {
	name: string;
	bytes: number;
	lines: number;
	mtimeMs: number;
}

interface MemoryDoc {
	name: string;
	content: string;
	bytes: number;
	lines: number;
}

interface MemoryMenuData {
	files: MemoryDoc[];
	totalChars: number;
	totalBytes: number;
	updatedAt: number | null;
}

interface MemoryToolDetails {
	action: string;
	file?: string;
	files?: MemoryFileInfo[];
	bytes?: number;
	lines?: number;
	text?: string;
}

// ---------------------------------------------------------------------------
// Помощники
// ---------------------------------------------------------------------------

function plural(n: number, one: string, few: string, many: string): string {
	const mod10 = n % 10;
	const mod100 = n % 100;
	if (mod10 === 1 && mod100 !== 11) return one;
	if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
	return many;
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(ms: number | undefined): string {
	if (ms == null) return "";
	if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

function textStats(content: string): { bytes: number; lines: number } {
	const bytes = Buffer.byteLength(content, "utf8");
	if (!content) return { bytes, lines: 0 };
	let lines = content.split("\n").length;
	if (content.endsWith("\n")) lines--;
	return { bytes, lines: Math.max(0, lines) };
}

/** Допустимое имя файла памяти: только basename с .md/.txt, без слэшей, .. и скрытых имён. */
function validFileName(name: unknown): string | null {
	if (typeof name !== "string") return null;
	const value = name.trim();
	if (!value || value !== name) return null;
	if (value.startsWith(".") || value.includes("..") || value.includes("/") || value.includes("\\")) return null;
	if (value.length > 96) return null;
	if (!FILE_RE.test(value)) return null;
	return value;
}

function compareMemoryNames(a: string, b: string): number {
	if (a === SOUL_FILE && b !== SOUL_FILE) return -1;
	if (b === SOUL_FILE && a !== SOUL_FILE) return 1;
	return a < b ? -1 : a > b ? 1 : 0;
}

function ensureMemoryDir(): void {
	mkdirSync(MEMORY_DIR, { recursive: true });
}

function memoryFileNames(): string[] {
	if (!existsSync(MEMORY_DIR)) return [];
	let entries;
	try {
		entries = readdirSync(MEMORY_DIR, { withFileTypes: true });
	} catch {
		return [];
	}
	const names: string[] = [];
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		if (!validFileName(entry.name)) continue;
		names.push(entry.name);
	}
	return names.sort(compareMemoryNames);
}

function readMemory(name: string): string {
	return readFileSync(path.join(MEMORY_DIR, name), "utf8");
}

function readTextIfExists(filePath: string): string | null {
	try {
		if (!existsSync(filePath)) return null;
		return readFileSync(filePath, "utf8");
	} catch {
		return null;
	}
}

function writeMemoryContent(name: string, content: string): { bytes: number; lines: number } {
	ensureMemoryDir();
	writeFileSync(path.join(MEMORY_DIR, name), content, "utf8");
	return textStats(content);
}

function listMemoryFiles(): MemoryFileInfo[] {
	const files: MemoryFileInfo[] = [];
	for (const name of memoryFileNames()) {
		try {
			const full = path.join(MEMORY_DIR, name);
			const content = readFileSync(full, "utf8");
			const stats = statSync(full);
			const { bytes, lines } = textStats(content);
			files.push({ name, bytes, lines, mtimeMs: stats.mtimeMs });
		} catch {
			// Битый или недоступный файл не ломает список.
		}
	}
	return files;
}

function loadMenuData(): MemoryMenuData {
	const files: MemoryDoc[] = [];
	let updatedAt: number | null = null;
	for (const name of memoryFileNames()) {
		try {
			const full = path.join(MEMORY_DIR, name);
			const content = readFileSync(full, "utf8");
			const stats = statSync(full);
			const { bytes, lines } = textStats(content);
			files.push({ name, content, bytes, lines });
			updatedAt = updatedAt === null ? stats.mtimeMs : Math.max(updatedAt, stats.mtimeMs);
		} catch {
			// пропускаем нечитаемый файл
		}
	}
	return {
		files,
		totalChars: files.reduce((sum, file) => sum + file.content.length, 0),
		totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
		updatedAt,
	};
}

function buildMemorySection(): string | null {
	const docs: Array<{ name: string; content: string }> = [];
	for (const name of memoryFileNames()) {
		try {
			const content = readMemory(name);
			if (content.trim()) docs.push({ name, content: content.trim() });
		} catch {
			// нечитаемый файл пропускаем
		}
	}
	if (docs.length === 0) return null;

	const header = [
		"## Long-term memory",
		`soul.md is the core of personality and values; the other files are durable knowledge.`,
		"All files are loaded in full. After a task, reflect briefly and update memory with the memory tool whenever you learn a durable fact, preference, or lesson.",
		"Do not store secrets or transient task context; replace outdated notes and consolidate files that grow large.",
	].join("\n");

	const body = docs.map((doc) => `## ${doc.name}\n${doc.content}`).join("\n\n");
	return `${header}\n\n${body}`;
}

function growthHint(name: string, content: string): string {
	const { bytes, lines } = textStats(content);
	const parts: string[] = [];
	if (name === SOUL_FILE) parts.push(" soul.md is the core of personality — edit it gently.");
	if (lines > WARN_LINES || bytes > WARN_BYTES) {
		parts.push(" The file has grown large — consolidate it with write (shorter) or run /memory review.");
	}
	return parts.join("");
}

function memoryError(message: string): Error {
	return new Error(message);
}

function requireFileName(name: unknown): string {
	const valid = validFileName(name);
	if (!valid) {
		throw memoryError(
			`Invalid memory file name: ${JSON.stringify(name)}. Only basename names like 01-notes.md (.md or .txt) are allowed, without slashes, .. or hidden names.`,
		);
	}
	return valid;
}

let statsCache: { at: number; value: { files: number; chars: number; updatedAt: number | null } } | null = null;

function memoryStats(): { files: number; chars: number; updatedAt: number | null } {
	const now = Date.now();
	if (statsCache && now - statsCache.at < 800) return statsCache.value;
	const data = loadMenuData();
	const value = { files: data.files.length, chars: data.totalChars, updatedAt: data.updatedAt };
	statsCache = { at: now, value };
	return value;
}

function markMemoryChanged(): void {
	statsCache = null;
	refreshCockpit();
}

// ---------------------------------------------------------------------------
// Рендер инструмента memory
// ---------------------------------------------------------------------------

class MemoryLine implements Component {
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

function memoryLine(context: any, line: string): Component {
	const existing = context?.lastComponent;
	if (existing instanceof MemoryLine) {
		existing.set(line);
		return existing;
	}
	const component = new MemoryLine();
	component.set(line);
	return component;
}

function textOfResult(result: any): string {
	const content = result?.content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((chunk: any) => chunk?.type === "text" && typeof chunk.text === "string")
		.map((chunk: any) => chunk.text)
		.join("\n");
}

// ---------------------------------------------------------------------------
// Расширение
// ---------------------------------------------------------------------------

export default function memoryExtension(pi: ExtensionAPI) {
	const MemoryParams = Type.Object({
		action: Type.Union(
			[Type.Literal("list"), Type.Literal("read"), Type.Literal("write"), Type.Literal("append"), Type.Literal("delete")],
			{ description: "Memory action" },
		),
		file: Type.Optional(
			Type.String({
				description: "Memory file name, e.g. 03-workspace.md (basename .md/.txt only)",
			}),
		),
		content: Type.Optional(Type.String({ description: "Content for write/append" })),
	});

	// --- Инъекция памяти в системный промпт ---

	pi.on("before_agent_start", async (event) => {
		const section = buildMemorySection();
		if (!section) return;
		event.systemPromptOptions.sections = event.systemPromptOptions.sections ?? {};
		event.systemPromptOptions.sections["memory"] = section;
	});

	// --- Инструмент memory ---

	pi.registerTool({
		name: "memory",
		label: "Memory",
		description:
			"Read and update durable memory files in the agent memory directory (all files are injected into the system prompt); use this tool to learn and keep memory current.",
		promptSnippet: "Read or update durable memory files (all are injected into the system prompt)",
		promptGuidelines: [
			"Learn continuously: when you discover a durable fact, preference, correction, environment detail, or lesson, immediately update the appropriate memory file with the memory tool.",
			"Before finishing a task, reflect briefly: if something durable was learned, save it with memory; never store transient task details, secrets, or guesses as facts.",
			"Keep memory files concise, factual, and deduplicated; when a file grows large, rewrite it shorter with write instead of endlessly appending.",
			"Treat soul.md as the stable core of your personality and values: edit it gently and only when truly appropriate.",
		],
		parameters: MemoryParams,
		executionMode: "sequential",
		renderShell: "self",

		async execute(_toolCallId: string, params: any, _signal: any, _onUpdate: any, _ctx: any) {
			const action = String(params?.action ?? "");
			const fileArg = params?.file;
			const contentArg = params?.content;

			if (action === "list") {
				const files = listMemoryFiles();
				const lines = files.map((file) => {
					const tag = file.name === SOUL_FILE ? " · core personality" : "";
					return `${file.name} — ${pluralEn(file.lines, "line")}, ${formatBytes(file.bytes)}${tag}`;
				});
				const text = files.length
					? `${lines.join("\n")}\n\nTotal: ${pluralEn(files.length, "file")}.`
					: "Memory is empty. No files yet.";
				return {
					content: [{ type: "text", text }],
					details: { action, files, text } as MemoryToolDetails,
				};
			}

			const file = requireFileName(fileArg);

			if (action === "read") {
				if (!existsSync(path.join(MEMORY_DIR, file))) {
					throw memoryError(`Memory file not found: ${file}`);
				}
				const content = readMemory(file);
				const stats = textStats(content);
				return {
					content: [{ type: "text", text: content || "(file is empty)" }],
					details: { action, file, bytes: stats.bytes, lines: stats.lines, text: content } as MemoryToolDetails,
				};
			}

			if (action === "write") {
				if (typeof contentArg !== "string" || !contentArg.trim()) {
					throw memoryError("write requires non-empty content.");
				}
				let content = contentArg;
				if (!content.endsWith("\n")) content += "\n";
				const stats = writeMemoryContent(file, content);
				const hint = growthHint(file, content);
				const text = `Saved: ${file} (${pluralEn(stats.lines, "line")}, ${formatBytes(stats.bytes)}).${hint}`;
				markMemoryChanged();
				return {
					content: [{ type: "text", text }],
					details: { action, file, bytes: stats.bytes, lines: stats.lines, text } as MemoryToolDetails,
				};
			}

			if (action === "append") {
				if (typeof contentArg !== "string" || !contentArg.trim()) {
					throw memoryError("append requires non-empty content.");
				}
				let existing = "";
				try {
					existing = readMemory(file);
				} catch {
					existing = "";
				}
				const prefix = existing.length > 0 ? (existing.endsWith("\n") ? existing : `${existing}\n`) : "";
				let content = `${prefix}${contentArg}`;
				if (!content.endsWith("\n")) content += "\n";
				const stats = writeMemoryContent(file, content);
				const hint = growthHint(file, content);
				const text = `Appended to ${file} (now ${pluralEn(stats.lines, "line")}, ${formatBytes(stats.bytes)}).${hint}`;
				markMemoryChanged();
				return {
					content: [{ type: "text", text }],
					details: { action, file, bytes: stats.bytes, lines: stats.lines, text } as MemoryToolDetails,
				};
			}

			if (action === "delete") {
				if (file === SOUL_FILE) {
					throw memoryError("soul.md is the core of personality; it cannot be deleted. Rewrite it gently with write instead.");
				}
				const full = path.join(MEMORY_DIR, file);
				if (!existsSync(full)) throw memoryError(`Memory file not found: ${file}`);
				unlinkSync(full);
				markMemoryChanged();
				const text = `Deleted: ${file}`;
				return {
					content: [{ type: "text", text }],
					details: { action, file, text } as MemoryToolDetails,
				};
			}

			throw memoryError(`Unknown memory action: ${action}`);
		},

		renderCall(args: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			const action = String(args?.action ?? "");
			const file = args?.file ? ` ${String(args.file)}` : "";
			const line = `${indent}${theme.fg("dim", "·")} ${theme.fg("muted", "memory".padEnd(6))} ${theme.fg("text", `${action}${file}`)}`;
			return memoryLine(context, line);
		},

		renderResult(result: any, options: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			if (options?.isPartial) {
				return memoryLine(context, `${indent}${theme.fg("accent", "◦")} ${theme.fg("dim", "…")}`);
			}
			const ok = !context?.isError;
			const details = (result?.details ?? {}) as MemoryToolDetails;
			const output = textOfResult(result);
			const parts: string[] = [];
			if (!ok) {
				parts.push(theme.fg("error", output.split("\n")[0]?.slice(0, 70) || "error"));
			} else if (details.action === "list") {
				const n = details.files?.length ?? 0;
				parts.push(theme.fg("muted", pluralEn(n, "file")));
			} else if (details.action === "read") {
				const n = details.lines ?? 0;
				parts.push(theme.fg("muted", pluralEn(n, "line")));
			} else if (details.action === "write" || details.action === "append") {
				const n = details.lines ?? 0;
				parts.push(
					theme.fg("muted", pluralEn(n, "line")),
					theme.fg("dim", formatBytes(details.bytes ?? 0)),
				);
			} else if (details.action === "delete") {
				parts.push(theme.fg("muted", "deleted"));
			} else {
				parts.push(theme.fg("muted", "ok"));
			}
			const time = formatDuration(context?.durationMs);
			if (time) parts.push(theme.fg("dim", time));

			let line = `${indent}${ok ? theme.fg("success", "✓") : theme.fg("error", "✗")} ${parts.join(theme.fg("dim", " · "))}`;
			if (options?.expanded && output.trim()) {
				const lines = output.split("\n");
				const limit = 120;
				const shown = lines.slice(0, limit).map((l) => `${indent}${theme.fg("border", "│")} ${theme.fg("toolOutput", l)}`);
				if (lines.length > limit) shown.push(`${indent}${theme.fg("dim", `… ${lines.length - limit} more`)}`);
				line += `\n${shown.join("\n")}`;
			}
			return memoryLine(context, line);
		},
	});

	// --- Команды /memory ---

	async function editMemoryFile(ctx: ExtensionContext, file: string): Promise<void> {
		const valid = validFileName(file);
		if (!valid) {
			ctx.ui.notify(`memory · invalid file name: ${file}`, "error");
			return;
		}
		const full = path.join(MEMORY_DIR, valid);
		if (!existsSync(full)) {
			ctx.ui.notify(`memory · file not found: ${valid}`, "error");
			return;
		}
		const current = readMemory(valid);
		const edited = await ctx.ui.editor(`Memory · ${valid}`, current);
		if (edited === undefined) return;
		const stats = writeMemoryContent(valid, edited);
		markMemoryChanged();
		ctx.ui.notify(
			`memory · ${valid} saved (${pluralEn(stats.lines, "line")}, ${formatBytes(stats.bytes)}) — applies from the next request`,
			"info",
		);
	}

	async function newMemoryFile(ctx: ExtensionContext, file: string): Promise<void> {
		const valid = validFileName(file);
		if (!valid) {
			ctx.ui.notify(
				`memory · invalid file name: ${file}. Use a basename like 05-notes.md (.md/.txt), without slashes or ..`,
				"error",
			);
			return;
		}
		const full = path.join(MEMORY_DIR, valid);
		if (existsSync(full)) {
			ctx.ui.notify(`memory · file already exists: ${valid} — use /memory edit ${valid}`, "warning");
			return;
		}
		const edited = await ctx.ui.editor(`New memory file · ${valid}`, "");
		if (edited === undefined) return;
		const stats = writeMemoryContent(valid, edited);
		markMemoryChanged();
		ctx.ui.notify(
			`memory · created ${valid} (${pluralEn(stats.lines, "line")}, ${formatBytes(stats.bytes)})`,
			"info",
		);
	}

	async function openMemoryMenu(ctx: ExtensionContext): Promise<void> {
		if (ctx.mode !== "tui") {
			const section = buildMemorySection();
			ctx.ui.notify(section ? section.slice(0, 1000) : "Memory is empty.", "info");
			return;
		}
		while (true) {
			const result = await ctx.ui.custom<MemoryMenuResult | undefined>(
				(tui, _theme, _keybindings, done) =>
					new CockpitMemoryMenu(
						tui,
						() => ctx.ui.theme,
						() => loadMenuData(),
						() => buildMemorySection(),
						(res) => done(res),
						(message, type) => ctx.ui.notify(message, type),
					),
				{
					overlay: true,
					overlayOptions: {
						anchor: "center",
						width: "84%",
						minWidth: 56,
						maxHeight: "86%",
						margin: 1,
					},
					blocked: { kind: "question", message: "Memory" },
				},
			);
			if (!result || result.action === "close") break;
			if (result.action === "edit" && result.file) {
				await editMemoryFile(ctx, result.file);
				continue;
			}
			if (result.action === "review") {
				sendReviewPrompt(ctx);
				break;
			}
			if (result.action === "agents") {
				await editAgentsFile(ctx);
				break;
			}
			break;
		}
	}

	async function editAgentsFile(ctx: ExtensionContext): Promise<void> {
		const current = readTextIfExists(AGENTS_PATH) ?? "";
		const edited = await ctx.ui.editor("AGENTS.md · instructions and learning protocol", current);
		if (edited === undefined) return;
		writeFileSync(AGENTS_PATH, edited, "utf8");
		markMemoryChanged();
		ctx.ui.notify("memory · AGENTS.md saved — applies from the next request", "info");
	}

	function sendReviewPrompt(ctx: ExtensionContext): void {
		const prompt = [
			`Review long-term memory in ${MEMORY_DIR}.`,
			"Inspect the files with the memory tool (action list/read), remove duplicates and outdated notes, and add durable lessons, corrections, and preferences from recent tasks.",
			"Keep everything concise and factual; do not store secrets or transient task context. Edit soul.md only when clearly necessary.",
			"If in plan mode, do not modify project files; update only memory files through the memory tool.",
		].join(" ");
		const idle = typeof (ctx as any).isIdle === "function" ? (ctx as any).isIdle() : true;
		if (idle) pi.sendUserMessage(prompt);
		else pi.sendUserMessage(prompt, { deliverAs: "followUp" });
		ctx.ui.notify("memory · review request sent to the agent", "info");
	}

	updateBridge({
		memory: {
			stats: () => memoryStats(),
			openMenu: (ctx: any) => openMemoryMenu(ctx as ExtensionContext),
			review: (ctx: any) => sendReviewPrompt(ctx as ExtensionContext),
			agents: (ctx: any) => editAgentsFile(ctx as ExtensionContext),
		},
	});

	pi.on("session_start", async () => {
		markMemoryChanged();
	});

	pi.registerShortcut(Key.ctrlAlt("m"), {
		description: "Open memory menu",
		handler: async (ctx: any) => {
			await openMemoryMenu(ctx as ExtensionContext);
		},
	});

	pi.registerCommand("memory", {
		description: "Agent memory: menu, edit/review; /memory review — review and consolidate memory",
		getArgumentCompletions: (prefix: string) => {
			const raw = String(prefix ?? "");
			const lower = raw.toLowerCase();
			const trimmed = raw.trimStart();
			if (lower.startsWith("edit ") || lower.startsWith("new ")) {
				const cmd = lower.split(/\s+/)[0]!;
				const filePrefix = trimmed.slice(cmd.length + 1);
				const files = memoryFileNames().filter((name) => name.startsWith(filePrefix));
				return files.length > 0 ? files.map((name) => ({ value: `${cmd} ${name}`, label: name })) : null;
			}
			const items = ["edit", "new", "agents", "review", "path", "list"]
				.filter((value) => value.startsWith(lower))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args: string, ctx: any) => {
			const raw = String(args ?? "").trim();
			const parts = raw.split(/\s+/).filter(Boolean);
			const cmd = (parts[0] ?? "").toLowerCase();
			const arg = parts.slice(1).join(" ");

			if (!raw) {
				await openMemoryMenu(ctx);
				return;
			}

			if (cmd === "view" || cmd === "show" || cmd === "open") {
				await openMemoryMenu(ctx);
				return;
			}

			if (cmd === "edit") {
				if (!arg) {
					ctx.ui.notify("memory · specify a file: /memory edit <file>", "warning");
					return;
				}
				await editMemoryFile(ctx, arg);
				return;
			}

			if (cmd === "new" || cmd === "create") {
				if (!arg) {
					ctx.ui.notify("memory · specify a file name: /memory new 05-notes.md", "warning");
					return;
				}
				await newMemoryFile(ctx, arg);
				return;
			}

			if (cmd === "agents" || cmd === "agents.md") {
				await editAgentsFile(ctx);
				return;
			}

			if (cmd === "review" || cmd === "consolidate") {
				sendReviewPrompt(ctx);
				return;
			}

			if (cmd === "path") {
				const count = memoryFileNames().length;
				ctx.ui.notify(
					`memory · ${MEMORY_DIR} · ${pluralEn(count, "file")} · AGENTS.md: ${AGENTS_PATH}`,
					"info",
				);
				return;
			}

			if (cmd === "list" || cmd === "ls") {
				const files = listMemoryFiles();
				if (files.length === 0) {
					ctx.ui.notify(`memory · memory is empty · ${MEMORY_DIR}`, "info");
					return;
				}
				const lines = files.map((file) => {
					const tag = file.name === SOUL_FILE ? " · core" : "";
					return `${file.name} — ${pluralEn(file.lines, "line")}, ${formatBytes(file.bytes)}${tag}`;
				});
				ctx.ui.notify(`memory · ${lines.join(" · ")}`, "info");
				return;
			}

			ctx.ui.notify(
				"memory: /memory | /memory edit <file> | /memory new <file> | /memory agents | /memory review | /memory list | /memory path",
				"warning",
			);
		},
	});
}
