/**
 * memory — indexed long-term memory for the Pi agent.
 *
 * Protected documents (soul.md, 01-user.md, AGENTS.md) stay as full files and
 * are injected when relevant. Every other durable note is an atomic fact in
 * SQLite/FTS5 (<agentDir>/memory/memory.db); the prompt only receives a
 * compact `ID — Title` index, and bodies are loaded on demand with the memory
 * tool. Legacy *.md/*.txt files are migrated once and archived under
 * memory/archive/legacy-<timestamp>/.
 *
 * Tool actions:
 *   list | get | search | add | update | delete   — facts
 *   read | write                                 — protected docs
 *
 * Commands:
 *   /memory                 — TUI menu (docs + memory section preview)
 *   /memory list            — facts/docs summary
 *   /memory search <query>  — search facts
 *   /memory review          — ask the agent to curate facts
 *   /memory path            — paths, counts, index size
 *   /memory agents          — edit AGENTS.md
 *   /memory read <doc>      — show a protected document
 *   /memory edit <doc>      — edit a protected document
 */

import path from "node:path";
import { statSync, type BigIntStats } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	Key,
	truncateToWidth,
	type Component,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	MemoryMenu as CockpitMemoryMenu,
	type MemoryMenuData,
	type MemoryMenuResult,
} from "./ui/memory-menu.ts";
import { refreshCockpit, updateBridge } from "./ui/bridge.ts";
import { buildContextSnapshot, recordContextSnapshot } from "./ui/context-snapshot.ts";
import { getRuntimeState, isReadOnlyMode } from "./ui/runtime-state.ts";
import { pluralEn } from "./ui/kit.ts";
import {
	PROTECTED_DOCS,
	addFact,
	buildFactIndexText,
	deleteFact,
	getFact,
	getMemoryIndexInfo,
	initializeMemory,
	listDocs,
	listFacts,
	memoryArchiveRoot,
	memoryDbPath,
	memoryDir as memoryDirFor,
	readDoc,
	searchFacts,
	updateFact,
	writeDoc,
	type MemoryDocInfo,
	type MemoryFact,
	type MemoryFactSummary,
	type MemorySearchResult,
	type ProtectedDocName,
} from "./memory-db.ts";
import { homedir } from "node:os";

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent");
const MEMORY_DIR = memoryDirFor(AGENT_DIR);
const AGENTS_PATH = path.join(AGENT_DIR, "AGENTS.md");
const SOUL_FILE = "soul.md";
const USER_FILE = "01-user.md";

interface MemoryToolDetails {
	action: string;
	id?: string;
	file?: string;
	docs?: MemoryDocInfo[];
	facts?: MemoryFactSummary[];
	fact?: MemoryFact;
	results?: MemorySearchResult[];
	query?: string;
	bytes?: number;
	lines?: number;
	text?: string;
}

let initError: string | null = null;
let initialized = false;
let statsCache: { at: number; value: { files: number; chars: number; updatedAt: number | null } } | null = null;
let sectionCache: { signature: string; section: string } | null = null;
const docCache = new Map<string, { signature: string; trimmed: string }>();
const MAX_DOC_CACHE = 16;

function statSignature(file: string): string {
	try {
		const stat: BigIntStats = statSync(file, { bigint: true });
		return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`;
	} catch {
		return "missing";
	}
}

function memoryDbSignature(): string {
	const base = memoryDbPath(AGENT_DIR);
	return `${statSignature(base)}|${statSignature(`${base}-wal`)}|${statSignature(`${base}-shm`)}`;
}

function ensureInit(): void {
	if (initialized && !initError) return;
	try {
		initializeMemory(AGENT_DIR);
		initialized = true;
		initError = null;
	} catch (error) {
		initError = error instanceof Error ? error.message : String(error);
	}
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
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

function docContent(name: ProtectedDocName): string {
	try {
		const doc = readDoc(AGENT_DIR, name);
		return doc.exists ? doc.content : "";
	} catch {
		return "";
	}
}

function cachedDocTrimmed(name: ProtectedDocName, file: string, signature: string): string {
	const cached = docCache.get(file);
	if (cached && cached.signature === signature) return cached.trimmed;
	const trimmed = docContent(name).trim();
	if (docCache.size >= MAX_DOC_CACHE) docCache.clear();
	docCache.set(file, { signature, trimmed });
	return trimmed;
}

function buildMemorySection(): string | null {
	ensureInit();
	const readOnly = isReadOnlyMode(getRuntimeState().mode);
	const memDir = memoryDirFor(AGENT_DIR);
	const soulPath = path.join(memDir, SOUL_FILE);
	const userPath = path.join(memDir, USER_FILE);
	const soulSig = statSignature(soulPath);
	const userSig = statSignature(userPath);
	const signature = `${AGENT_DIR}\0${readOnly ? "ro" : "rw"}\0${soulSig}\0${userSig}\0${memoryDbSignature()}`;
	if (!initError && sectionCache && sectionCache.signature === signature) return sectionCache.section;
	const soul = cachedDocTrimmed("soul.md", soulPath, soulSig);
	const user = cachedDocTrimmed("01-user.md", userPath, userSig);
	let indexInfo;
	let facts: MemoryFactSummary[];
	try {
		facts = listFacts(AGENT_DIR);
		indexInfo = getMemoryIndexInfo(AGENT_DIR, { facts, includeDocs: false });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return `## Long-term memory\n\nMemory database is temporarily unavailable: ${message}`;
	}
	const MAX_INDEX_CHARS = 6000;
	const NON_ENGLISH_TITLE_RE = /[\u0400-\u04FF]/;
	const englishFacts = facts.filter((fact) => !NON_ENGLISH_TITLE_RE.test(fact.title));
	const hiddenNonEnglish = facts.length - englishFacts.length;
	const fullEnglishIndex = buildFactIndexText(englishFacts);
	let indexText = fullEnglishIndex;
	let shownFacts = englishFacts.length;
	if (indexText.length > MAX_INDEX_CHARS) {
		const cutAt = indexText.lastIndexOf("\n", MAX_INDEX_CHARS);
		indexText = indexText.slice(0, cutAt > 0 ? cutAt : MAX_INDEX_CHARS);
		shownFacts = indexText.split("\n").filter((line) => line.trim().length > 0).length;
		const omitted = Math.max(0, englishFacts.length - shownFacts);
		indexText += `\n… ${omitted} more facts omitted — run \`memory search <query>\` to find them`;
	}
	const lines: string[] = [
		"## Long-term memory",
		readOnly
			? "Core documents are loaded in full below; every other durable note is a fact in SQLite and only a compact `ID — Title` index is shown here. Memory is read-only in Ask/Plan: inspect facts with `memory list`, `memory get` and `memory search`, and inspect protected documents with `memory read`."
			: "Core documents are loaded in full below; every other durable note is a fact in SQLite and only a compact `ID — Title` index is shown here. Load a body with `memory get <id>`, search with `memory search <query>`, and curate with `memory add` / `memory update` / `memory delete`.",
		readOnly
			? "Use `memory read` only for protected documents: `soul.md`, `01-user.md`, `AGENTS.md`. `soul.md` is the core of personality — never delete or empty it, and never attempt to modify memory in Ask/Plan. Do not store secrets or transient task context."
			: "Use `memory read` / `memory write` only for protected documents: `soul.md`, `01-user.md`, `AGENTS.md`. `soul.md` is the core of personality — edit it gently, never delete or empty it. Do not store secrets or transient task context; shorten titles, merge duplicates, and delete stale facts.",
	];
	if (soul) lines.push(`## soul.md\n${soul}`);
	if (user) lines.push(`## ${USER_FILE}\n${user}`);
	if (englishFacts.length > 0) {
		const hiddenNote = hiddenNonEnglish > 0 ? ` · ${hiddenNonEnglish} non-English-titled facts hidden from this English-only index (still searchable with \`memory search\`)` : "";
		lines.push(`## Memory index\n${indexText}\n\n_${shownFacts}/${englishFacts.length} English-titled facts shown · ${formatBytes(Buffer.byteLength(indexText, "utf8"))} index · run \`memory get <id>\` for a full body${hiddenNote}._`);
	} else {
		lines.push(
			readOnly
				? "## Memory index\n(no English-titled facts yet — memory is read-only in Ask/Plan)"
				: "## Memory index\n(no English-titled facts yet — add durable knowledge with `memory add`)",
		);
	}
	if (indexInfo.warning) lines.push(`> ${indexInfo.warning}`);
	if (initError) lines.push(`> Memory migration warning: ${initError}`);
	const section = lines.join("\n\n");
	if (!initError) sectionCache = { signature, section };
	return section;
}

function memoryStats(): { files: number; chars: number; updatedAt: number | null } {
	const now = Date.now();
	if (statsCache && now - statsCache.at < 800) return statsCache.value;
	ensureInit();
	let value = { files: 0, chars: 0, updatedAt: null as number | null };
	try {
		const info = getMemoryIndexInfo(AGENT_DIR);
		value = { files: info.factCount, chars: info.indexBytes, updatedAt: info.updatedAt };
	} catch {
		// keep zero stats when DB is temporarily unavailable
	}
	statsCache = { at: now, value };
	return value;
}

function markMemoryChanged(): void {
	statsCache = null;
	sectionCache = null;
	docCache.clear();
	refreshCockpit();
}

// ---------------------------------------------------------------------------
// Tool rendering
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

function formatFactDetail(fact: MemoryFact): string {
	const tags = fact.tags.length ? fact.tags.join(", ") : "—";
	return [
		`## ${fact.id} — ${fact.title}`,
		`tags: ${tags}`,
		`updated: ${new Date(fact.updatedAt).toISOString()}`,
		"",
		fact.body,
	].join("\n");
}

function formatFactList(facts: MemoryFactSummary[], docs: MemoryDocInfo[]): string {
	const lines: string[] = [];
	lines.push(`Facts (${facts.length}):`);
	if (facts.length === 0) lines.push("  (none)");
	for (const fact of facts) {
		const tags = fact.tags.length ? ` [${fact.tags.join(", ")}]` : "";
		lines.push(`- ${fact.id} — ${fact.title}${tags}`);
	}
	lines.push("");
	lines.push("Protected docs:");
	for (const doc of docs) {
		lines.push(`- ${doc.name}${doc.exists ? ` (${formatBytes(doc.size)})` : " (missing)"}`);
	}
	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default function memoryExtension(pi: ExtensionAPI) {
	ensureInit();

	const MemoryParams = Type.Object({
		action: Type.Union(
			[
				Type.Literal("list"),
				Type.Literal("get"),
				Type.Literal("search"),
				Type.Literal("add"),
				Type.Literal("update"),
				Type.Literal("delete"),
				Type.Literal("read"),
				Type.Literal("write"),
			],
			{ description: "Memory action: facts (list/get/search/add/update/delete) or protected docs (read/write)" },
		),
		id: Type.Optional(Type.String({ description: "Fact id, e.g. mem-001" })),
		title: Type.Optional(Type.String({ description: "Fact title (≤120 chars) for add/update" })),
		body: Type.Optional(Type.String({ description: "Fact body for add/update" })),
		tags: Type.Optional(Type.Array(Type.String(), { description: "Optional tags for add/update" })),
		query: Type.Optional(Type.String({ description: "Search query for search" })),
		file: Type.Optional(
			Type.String({ description: `Protected document name for read/write: ${PROTECTED_DOCS.join(", ")}` }),
		),
		content: Type.Optional(Type.String({ description: "Document content for write" })),
		tag: Type.Optional(Type.String({ description: "Filter by tag for list" })),
		limit: Type.Optional(Type.Number({ description: "Max results for list/search" })),
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (event?.systemPromptOptions?.sections) delete event.systemPromptOptions.sections["memory"];
		const section = buildMemorySection();
		if (!section) return;
		const message = buildContextSnapshot(ctx as any, "nook/memory_context", section);
		if (message) {
			recordContextSnapshot(pi as any, message, ctx as any);
			return { message };
		}
	});

	pi.registerTool({
		name: "memory",
		label: "Memory",
		description:
			"Indexed long-term memory: protected docs (soul.md, 01-user.md, AGENTS.md) stay full files; all other durable knowledge is stored as atomic facts in SQLite/FTS5. Only ID — Title is in the prompt — use list/get/search to read facts and read to read protected docs. Mutating curation actions are available only in Build mode (Ask/Plan are read-only); see the tool schema for the action set.",
		promptSnippet: "Read durable facts by id (index in prompt) and protected docs; curate only in Build",
		promptGuidelines: [
			"Learn continuously: in Build mode, when you discover a durable fact, preference, correction, environment detail, or lesson, immediately save it with `memory add` or update an existing fact. In Ask/Plan memory is read-only: use `memory list`, `memory get`, `memory search` and `memory read` and report findings instead of saving; do not store secrets or transient task context.",
			"Before finishing a task in Build mode, reflect briefly: if something durable was learned, save or update a fact; replace outdated notes instead of duplicating them. In Ask/Plan leave memory unchanged.",
			"Facts are indexed by ID — Title only: keep titles short and factual, use tags to group related facts, and open bodies with `memory get`/`memory search` when needed.",
			"Treat soul.md as the stable core of your personality and values: in Build mode edit it gently via `memory write file=\"soul.md\"`; it cannot be deleted or emptied. In Ask/Plan read it with `memory read file=\"soul.md\"` and never modify it.",
			"Use `memory list`, `memory search`, `memory get` to inspect; in Build mode use `memory update` and `memory delete` to consolidate duplicates and keep the index compact.",
		],
		parameters: MemoryParams,
		executionMode: "sequential",
		renderShell: "self",

		async execute(_toolCallId: string, params: any, _signal: any, _onUpdate: any, _ctx: any) {
			ensureInit();
			const action = String(params?.action ?? "");
			const idArg = params?.id === undefined ? "" : String(params.id).trim();
			const fileArg = params?.file === undefined ? "" : String(params.file).trim();

			if (action === "list") {
				const limit = typeof params?.limit === "number" ? params.limit : undefined;
				const tag = typeof params?.tag === "string" ? params.tag : undefined;
				const facts = listFacts(AGENT_DIR, { tag, limit });
				const docs = listDocs(AGENT_DIR);
				const text = formatFactList(facts, docs);
				return {
					content: [{ type: "text", text }],
					details: { action, facts, docs, text } as MemoryToolDetails,
				};
			}

			if (action === "get") {
				if (!idArg) throw new Error("memory get requires id (e.g. mem-001).");
				const fact = getFact(AGENT_DIR, idArg);
				if (!fact) throw new Error(`Memory fact not found: ${idArg}`);
				const text = formatFactDetail(fact);
				return {
					content: [{ type: "text", text }],
					details: { action, id: fact.id, fact, text } as MemoryToolDetails,
				};
			}

			if (action === "search") {
				const query = String(params?.query ?? "").trim();
				if (!query) throw new Error("memory search requires query.");
				const results = searchFacts(AGENT_DIR, query, typeof params?.limit === "number" ? params.limit : 10);
				const text = results.length
					? results
							.map((result) => {
								const tags = result.tags.length ? ` [${result.tags.join(", ")}]` : "";
								return `${result.id} — ${result.title}${tags}\n  ${result.snippet.replace(/\s+/g, " ").trim()}`;
							})
							.join("\n")
					: `No facts matched “${query}”.`;
				return {
					content: [{ type: "text", text }],
					details: { action, query, results, text } as MemoryToolDetails,
				};
			}

			if (action === "add") {
				const fact = addFact(AGENT_DIR, {
					title: String(params?.title ?? ""),
					body: String(params?.body ?? ""),
					tags: params?.tags,
				});
				markMemoryChanged();
				const text = `Added ${fact.id} — ${fact.title}`;
				return {
					content: [{ type: "text", text }],
					details: { action, id: fact.id, fact, text } as MemoryToolDetails,
				};
			}

			if (action === "update") {
				if (!idArg) throw new Error("memory update requires id.");
				const patch: { title?: string; body?: string; tags?: string[] } = {};
				if (params?.title !== undefined) patch.title = String(params.title);
				if (params?.body !== undefined) patch.body = String(params.body);
				if (params?.tags !== undefined) patch.tags = params.tags;
				const fact = updateFact(AGENT_DIR, idArg, patch);
				markMemoryChanged();
				const text = `Updated ${fact.id} — ${fact.title}`;
				return {
					content: [{ type: "text", text }],
					details: { action, id: fact.id, fact, text } as MemoryToolDetails,
				};
			}

			if (action === "delete") {
				if (!idArg) throw new Error("memory delete requires id.");
				const deleted = deleteFact(AGENT_DIR, idArg);
				if (!deleted) throw new Error(`Memory fact not found: ${idArg}`);
				markMemoryChanged();
				const text = `Deleted ${idArg}`;
				return {
					content: [{ type: "text", text }],
					details: { action, id: idArg, text } as MemoryToolDetails,
				};
			}

			if (action === "read") {
				if (!fileArg) throw new Error(`memory read requires file (${PROTECTED_DOCS.join(", ")}).`);
				const doc = readDoc(AGENT_DIR, fileArg);
				if (!doc.exists) throw new Error(`Memory document not found: ${fileArg}`);
				const stats = textStats(doc.content);
				return {
					content: [{ type: "text", text: doc.content || "(document is empty)" }],
					details: {
						action,
						file: doc.name,
						bytes: stats.bytes,
						lines: stats.lines,
						text: doc.content,
					} as MemoryToolDetails,
				};
			}

			if (action === "write") {
				if (!fileArg) throw new Error(`memory write requires file (${PROTECTED_DOCS.join(", ")}).`);
				if (typeof params?.content !== "string") throw new Error("memory write requires content.");
				let content = params.content;
				if (fileArg !== "AGENTS.md" && !content.endsWith("\n")) content += "\n";
				const info = writeDoc(AGENT_DIR, fileArg, content);
				const stats = textStats(content);
				markMemoryChanged();
				const hint = fileArg === SOUL_FILE ? " soul.md is the core of personality — edit it gently." : "";
				const text = `Saved ${info.name} (${pluralEn(stats.lines, "line")}, ${formatBytes(stats.bytes)}).${hint}`;
				return {
					content: [{ type: "text", text }],
					details: {
						action,
						file: info.name,
						bytes: stats.bytes,
						lines: stats.lines,
						text: content,
					} as MemoryToolDetails,
				};
			}

			throw new Error(`Unknown memory action: ${action}`);
		},

		renderCall(args: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			const action = String(args?.action ?? "");
			const subject = args?.id
				? ` ${String(args.id)}`
				: args?.file
					? ` ${String(args.file)}`
					: args?.query
						? ` “${String(args.query).slice(0, 40)}”`
						: "";
			const line = `${indent}${theme.fg("dim", "·")} ${theme.fg("muted", "memory".padEnd(6))} ${theme.fg("text", `${action}${subject}`)}`;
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
				parts.push(theme.fg("muted", `${pluralEn(details.facts?.length ?? 0, "fact")} · ${pluralEn(details.docs?.filter((d) => d.exists).length ?? 0, "doc")}`));
			} else if (details.action === "search") {
				parts.push(theme.fg("muted", pluralEn(details.results?.length ?? 0, "match", "matches")));
			} else if (details.action === "get") {
				parts.push(theme.fg("muted", details.id ?? "fact"), theme.fg("dim", formatTime(details.fact?.updatedAt ?? 0)));
			} else if (details.action === "add" || details.action === "update") {
				parts.push(theme.fg("muted", details.id ?? details.action));
			} else if (details.action === "delete") {
				parts.push(theme.fg("muted", "deleted"));
			} else if (details.action === "read" || details.action === "write") {
				parts.push(theme.fg("muted", details.file ?? ""), theme.fg("dim", pluralEn(details.lines ?? 0, "line")));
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

	// --- TUI menu support (docs + memory preview) ---

	function loadMenuData(): MemoryMenuData {
		ensureInit();
		const files: Array<{ name: string; content: string; bytes: number; lines: number }> = [];
		let updatedAt: number | null = null;
		for (const info of listDocs(AGENT_DIR)) {
			if (!info.exists) continue;
			const content = docContent(info.name);
			const stats = textStats(content);
			files.push({ name: info.name, content, bytes: stats.bytes, lines: stats.lines });
			if (info.mtime) {
				const ts = Date.parse(info.mtime);
				if (Number.isFinite(ts)) updatedAt = updatedAt === null ? ts : Math.max(updatedAt, ts);
			}
		}
		return {
			files,
			totalChars: files.reduce((sum, file) => sum + file.content.length, 0),
			totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
			updatedAt,
		};
	}

	async function editDoc(ctx: ExtensionContext, file: string): Promise<void> {
		if (!(PROTECTED_DOCS as readonly string[]).includes(file)) {
			ctx.ui.notify(`memory · protected docs only: ${PROTECTED_DOCS.join(", ")}`, "error");
			return;
		}
		const doc = readDoc(AGENT_DIR, file);
		const edited = await ctx.ui.editor(`Memory · ${file}`, doc.content ?? "");
		if (edited === undefined) return;
		try {
			const info = writeDoc(AGENT_DIR, file, edited);
			const stats = textStats(edited);
			markMemoryChanged();
			ctx.ui.notify(
				`memory · ${info.name} saved (${pluralEn(stats.lines, "line")}, ${formatBytes(stats.bytes)}) — applies from the next request`,
				"info",
			);
		} catch (error) {
			ctx.ui.notify(`memory · save failed: ${error instanceof Error ? error.message : String(error)}`, "error");
		}
	}

	async function editAgentsFile(ctx: ExtensionContext): Promise<void> {
		await editDoc(ctx, "AGENTS.md");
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
				await editDoc(ctx, result.file);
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

	function sendReviewPrompt(ctx: ExtensionContext): void {
		const readOnly = isReadOnlyMode(getRuntimeState().mode);
		const prompt = readOnly
			? [
				`Review indexed long-term memory in ${MEMORY_DIR} (SQLite facts: ${memoryDbPath(AGENT_DIR)}).`,
				"Memory is read-only in Ask/Plan: use the memory tool list/search/get/read actions to inspect facts and protected docs, then report findings and suggested changes to the user. Do not print full bodies unless necessary; keep the report compact and factual. Never store secrets or transient task context.",
				"Do not modify project files or memory in Ask/Plan; suggest switching to Build mode to apply curation.",
			].join(" ")
			: [
				`Review indexed long-term memory in ${MEMORY_DIR} (SQLite facts: ${memoryDbPath(AGENT_DIR)}).`,
				"Use the memory tool: list/search/get facts, merge duplicates, shorten titles, delete outdated notes, and add missing durable lessons/preferences/environment facts. Do not print full bodies unless necessary; keep the `ID — Title` index compact and factual.",
				"Use `memory read`/`write` for protected docs only; edit soul.md gently. Never store secrets or transient task context.",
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
		description: "Agent memory: /memory [list|search <query>|review|path|agents|read <doc>|edit <doc>]",
		getArgumentCompletions: (prefix: string) => {
			const raw = String(prefix ?? "");
			const lower = raw.toLowerCase();
			const trimmed = raw.trimStart();
			if (lower.startsWith("edit ") || lower.startsWith("read ")) {
				const cmd = lower.split(/\s+/)[0]!;
				const filePrefix = trimmed.slice(cmd.length + 1);
				const files = PROTECTED_DOCS.filter((name) => name.startsWith(filePrefix));
				return files.length > 0 ? files.map((name) => ({ value: `${cmd} ${name}`, label: name })) : null;
			}
			const items = ["list", "search", "review", "path", "agents", "read", "edit"]
				.filter((value) => value.startsWith(lower))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args: string, ctx: any) => {
			ensureInit();
			const raw = String(args ?? "").trim();
			const parts = raw.split(/\s+/).filter(Boolean);
			const cmd = (parts[0] ?? "").toLowerCase();
			const arg = parts.slice(1).join(" ");

			if (!raw || cmd === "view" || cmd === "show" || cmd === "open") {
				await openMemoryMenu(ctx);
				return;
			}

			if (cmd === "list" || cmd === "ls") {
				const facts = listFacts(AGENT_DIR, { limit: 16 });
				const info = getMemoryIndexInfo(AGENT_DIR);
				const docs = listDocs(AGENT_DIR).filter((doc) => doc.exists).map((doc) => doc.name);
				const head = `memory · ${pluralEn(info.factCount, "fact")} · index ${formatBytes(info.indexBytes)} · docs: ${docs.join(", ") || "none"} · DB: ${memoryDbPath(AGENT_DIR)}`;
				const sample = facts.map((fact) => `${fact.id} — ${fact.title}`).join(" · ");
				ctx.ui.notify(sample ? `${head} · ${sample}` : head, "info");
				return;
			}

			if (cmd === "search" || cmd === "find") {
				if (!arg) {
					ctx.ui.notify("memory · specify a query: /memory search <query>", "warning");
					return;
				}
				const results = searchFacts(AGENT_DIR, arg, 12);
				if (results.length === 0) {
					ctx.ui.notify(`memory · no facts matched “${arg}”`, "info");
					return;
				}
				ctx.ui.notify(
					`memory · ${results.map((result) => `${result.id} — ${result.title}`).join(" · ")}`,
					"info",
				);
				return;
			}

			if (cmd === "review" || cmd === "consolidate") {
				sendReviewPrompt(ctx);
				return;
			}

			if (cmd === "path") {
				const info = getMemoryIndexInfo(AGENT_DIR);
				ctx.ui.notify(
					`memory · DB ${memoryDbPath(AGENT_DIR)} · ${pluralEn(info.factCount, "fact")} · index ${formatBytes(info.indexBytes)} · archive ${memoryArchiveRoot(AGENT_DIR)} · AGENTS.md ${AGENTS_PATH}`,
					"info",
				);
				return;
			}

			if (cmd === "agents" || cmd === "agents.md") {
				await editAgentsFile(ctx);
				return;
			}

			if (cmd === "edit") {
				if (!arg) {
					ctx.ui.notify("memory · specify a protected doc: /memory edit soul.md", "warning");
					return;
				}
				await editDoc(ctx, arg);
				return;
			}

			if (cmd === "read") {
				if (!arg) {
					ctx.ui.notify("memory · specify a protected doc: /memory read soul.md", "warning");
					return;
				}
				try {
					const doc = readDoc(AGENT_DIR, arg);
					if (!doc.exists) {
						ctx.ui.notify(`memory · document not found: ${arg}`, "error");
						return;
					}
					ctx.ui.notify(doc.content.slice(0, 3000) || "(document is empty)", "info");
				} catch (error) {
					ctx.ui.notify(`memory · ${error instanceof Error ? error.message : String(error)}`, "error");
				}
				return;
			}

			ctx.ui.notify(
				"memory: /memory | /memory list | /memory search <query> | /memory review | /memory path | /memory agents | /memory read <doc> | /memory edit <doc>",
				"warning",
			);
		},
	});
}
