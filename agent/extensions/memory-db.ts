/**
 * memory-db — durable memory storage for Pi Nook.
 *
 * Protected documents (soul.md, 01-user.md, AGENTS.md) stay as full files and
 * are injected on every prompt. Every other memory entry is an atomic fact in
 * SQLite (<agentDir>/memory/memory.db) with an FTS5 index; only a compact
 * `ID — Title` index is injected, bodies are loaded on demand via the memory
 * tool. Legacy *.md/*.txt files are migrated once and archived.
 *
 * This module has no Electron/extension dependencies so both the Pi extensions
 * (jiti) and the Electron main process (esbuild) can import it.
 */

import { DatabaseSync } from "node:sqlite";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";

export const SCHEMA_VERSION = 1;
export const PROTECTED_DOCS = ["soul.md", "01-user.md", "AGENTS.md"] as const;
export type ProtectedDocName = (typeof PROTECTED_DOCS)[number];

export type MemoryDocKind = "memory" | "agents";

export interface MemoryFact {
	id: string;
	title: string;
	body: string;
	tags: string[];
	createdAt: number;
	updatedAt: number;
}

export interface MemoryFactSummary {
	id: string;
	title: string;
	tags: string[];
	updatedAt: number;
	bodyChars: number;
}

export interface MemorySearchResult {
	id: string;
	title: string;
	tags: string[];
	updatedAt: number;
	snippet: string;
}

export interface MemoryDocInfo {
	name: ProtectedDocName;
	size: number;
	mtime: string;
	core: boolean;
	kind: MemoryDocKind;
	protected: boolean;
	exists: boolean;
}

export interface MemoryIndexInfo {
	factCount: number;
	indexBytes: number;
	indexText: string;
	warning: string | null;
	updatedAt: number | null;
	docs: MemoryDocInfo[];
	archiveDir: string | null;
}

export interface AddFactInput {
	title: string;
	body: string;
	tags?: string[] | string;
}

export interface UpdateFactPatch {
	title?: string;
	body?: string;
	tags?: string[] | string;
}

export interface MigrationResult {
	migrated: number;
	archiveDir: string | null;
	schemaVersion: number;
}

const MAX_TITLE_CHARS = 120;
const MAX_BODY_BYTES = 200 * 1024;
const MAX_DOC_BYTES = 1024 * 1024;
const MAX_TAGS = 8;
const MAX_TAG_CHARS = 32;
const MAX_INDEX_BYTES = 24 * 1024;
const MAX_INDEX_FACTS = 250;
const LEGACY_EXT_RE = /\.(md|txt)$/i;

const dbCache = new Map<string, DatabaseSync>();
const initCache = new Set<string>();

export function memoryDir(agentDir: string): string {
	return path.join(agentDir, "memory");
}

export function memoryDbPath(agentDir: string): string {
	return path.join(memoryDir(agentDir), "memory.db");
}

export function memoryArchiveRoot(agentDir: string): string {
	return path.join(memoryDir(agentDir), "archive");
}

function root(agentDir: string): string {
	return path.resolve(agentDir);
}

function ensureMemoryDir(agentDir: string): string {
	const dir = memoryDir(agentDir);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function isProtectedDoc(name: string): name is ProtectedDocName {
	return (PROTECTED_DOCS as readonly string[]).includes(name);
}

function docTarget(agentDir: string, name: string): { name: ProtectedDocName; file: string; kind: MemoryDocKind; core: boolean } {
	if (!isProtectedDoc(name)) {
		throw new Error(`Unknown memory document: ${name}. Allowed: ${PROTECTED_DOCS.join(", ")}.`);
	}
	if (name === "AGENTS.md") {
		return { name, file: path.join(root(agentDir), "AGENTS.md"), kind: "agents", core: true };
	}
	return {
		name,
		file: path.join(memoryDir(agentDir), name),
		kind: "memory",
		core: name === "soul.md",
	};
}

// ---------------------------------------------------------------------------
// SQLite schema and connection
// ---------------------------------------------------------------------------

function ensureSchema(db: DatabaseSync): void {
	db.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA busy_timeout = 5000;
		PRAGMA synchronous = NORMAL;

		CREATE TABLE IF NOT EXISTS meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS facts (
			id TEXT PRIMARY KEY,
			title TEXT NOT NULL,
			body TEXT NOT NULL,
			tags TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		);

		CREATE INDEX IF NOT EXISTS idx_facts_updated ON facts(updated_at DESC);

		CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(
			title,
			body,
			tags,
			content='facts',
			content_rowid='rowid',
			tokenize='unicode61'
		);

		CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
			INSERT INTO facts_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
		END;

		CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
			INSERT INTO facts_fts(facts_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
		END;

		CREATE TRIGGER IF NOT EXISTS facts_au AFTER UPDATE ON facts BEGIN
			INSERT INTO facts_fts(facts_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
			INSERT INTO facts_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
		END;
	`);
}

export function openMemoryDb(agentDir: string): DatabaseSync {
	const key = root(agentDir);
	const cached = dbCache.get(key);
	if (cached) return cached;
	ensureMemoryDir(key);
	const db = new DatabaseSync(memoryDbPath(key));
	ensureSchema(db);
	dbCache.set(key, db);
	return db;
}

export function closeMemoryDb(agentDir?: string): void {
	if (agentDir) {
		const key = root(agentDir);
		const db = dbCache.get(key);
		if (db) {
			try {
				db.close();
			} catch {
				// ignore
			}
			dbCache.delete(key);
		}
		initCache.delete(key);
		return;
	}
	for (const db of dbCache.values()) {
		try {
			db.close();
		} catch {
			// ignore
		}
	}
	dbCache.clear();
	initCache.clear();
}

function getMeta(db: DatabaseSync, key: string): string | null {
	const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as any;
	return row?.value == null ? null : String(row.value);
}

function setMeta(db: DatabaseSync, key: string, value: string): void {
	db.prepare("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

// ---------------------------------------------------------------------------
// Normalization and validation
// ---------------------------------------------------------------------------

export function slugTag(value: string): string {
	const slug = String(value ?? "")
		.toLowerCase()
		.normalize("NFKC")
		.replace(/[^\p{L}\p{N}_-]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, MAX_TAG_CHARS);
	return slug;
}

export function normalizeTags(input?: string[] | string | null): string[] {
	const raw = Array.isArray(input)
		? input
		: typeof input === "string"
			? input.split(/[,\n]/g)
			: [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		const tag = slugTag(String(item ?? "").replace(/^#+/, ""));
		if (!tag || seen.has(tag)) continue;
		seen.add(tag);
		out.push(tag);
		if (out.length >= MAX_TAGS) break;
	}
	return out;
}

function tagsToStorage(tags: string[]): string {
	return tags.join(",");
}

function tagsFromStorage(value: string | null | undefined): string[] {
	if (!value) return [];
	return normalizeTags(String(value));
}

function normalizeTitle(value: unknown): string {
	const title = String(value ?? "").replace(/\s+/g, " ").trim();
	if (!title) throw new Error("Fact title is required.");
	if (title.length > MAX_TITLE_CHARS) {
		throw new Error(`Fact title is too long (max ${MAX_TITLE_CHARS} characters).`);
	}
	return title;
}

function normalizeBody(value: unknown): string {
	if (typeof value !== "string") throw new Error("Fact body must be a string.");
	const bytes = Buffer.byteLength(value, "utf8");
	if (bytes > MAX_BODY_BYTES) {
		throw new Error(`Fact body is too large (${Math.round(bytes / 1024)} KB; max ${MAX_BODY_BYTES / 1024} KB).`);
	}
	return value;
}

function rowToFact(row: any): MemoryFact {
	return {
		id: String(row.id),
		title: String(row.title),
		body: String(row.body),
		tags: tagsFromStorage(row.tags),
		createdAt: Number(row.created_at) || 0,
		updatedAt: Number(row.updated_at) || 0,
	};
}

function rowToSummary(row: any): MemoryFactSummary {
	return {
		id: String(row.id),
		title: String(row.title),
		tags: tagsFromStorage(row.tags),
		updatedAt: Number(row.updated_at) || 0,
		bodyChars: Number(row.body_chars) || 0,
	};
}

// ---------------------------------------------------------------------------
// Legacy file parsing and one-time migration
// ---------------------------------------------------------------------------

function cleanInline(text: string): string {
	return String(text ?? "")
		.replace(/^\s{0,8}(?:[-*+]|\d+[.)])\s+/, "")
		.replace(/^\s*\[[ xX]\]\s*/, "")
		.replace(/[*`~]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

function makeLegacyTitle(text: string, fallback: string): string {
	let title = cleanInline(text);
	if (!title) title = fallback;
	if (title.length > MAX_TITLE_CHARS) {
		const cut = title.slice(0, MAX_TITLE_CHARS - 1);
		const space = cut.lastIndexOf(" ");
		title = `${(space > 48 ? cut.slice(0, space) : cut).trimEnd()}…`;
	}
	return title;
}

function tagFromFileName(name: string): string {
	const base = name.replace(LEGACY_EXT_RE, "");
	const stripped = base.replace(/^\d+[-_.\s]+/, "");
	return slugTag(stripped) || "legacy";
}

function tagFromHeading(heading: string): string {
	const cleaned = cleanInline(heading.replace(/^#{1,6}\s+/, ""));
	const slug = slugTag(cleaned);
	if (!slug) return "";
	// Keep section tags readable in a compact index; avoid giant slugs.
	return slug.slice(0, 28).replace(/-+$/g, "");
}

interface LegacyEntry {
	title: string;
	body: string;
	tags: string[];
}

function parseLegacyMemoryFile(fileName: string, content: string): LegacyEntry[] {
	const baseTag = tagFromFileName(fileName);
	const entries: LegacyEntry[] = [];
	const lines = String(content ?? "").replace(/\r\n/g, "\n").split("\n");
	let section = "";
	let inFence = false;
	let block: { lines: string[]; section: string } | null = null;

	const pushBlock = () => {
		if (!block) return;
		const sectionName = block.section;
		const body = block.lines.join("\n").trim();
		block = null;
		if (!body) return;
		// Strip a single outer bullet marker for title derivation, keep body intact.
		const firstLine = body.split("\n").find((line) => line.trim().length > 0) ?? "";
		const title = makeLegacyTitle(firstLine, sectionName || baseTag);
		const tags = normalizeTags([baseTag, tagFromHeading(sectionName)]);
		if (body.length > MAX_BODY_BYTES) {
			const chunks = Math.ceil(body.length / MAX_BODY_BYTES);
			const chunkSize = Math.floor(MAX_BODY_BYTES / 2);
			for (let i = 0; i < chunks; i++) {
				const chunk = body.slice(i * chunkSize, i === chunks - 1 ? undefined : (i + 1) * chunkSize).trim();
				if (!chunk) continue;
				entries.push({
					title: makeLegacyTitle(`${title} (${i + 1}/${chunks})`, title),
					body: chunk,
					tags,
				});
			}
		} else {
			entries.push({ title, body, tags });
		}
	};

	for (const rawLine of lines) {
		if (/^\s*```/.test(rawLine)) {
			inFence = !inFence;
			if (block) block.lines.push(rawLine);
			else block = { lines: [rawLine], section };
			continue;
		}
		if (!inFence) {
			const heading = rawLine.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
			if (heading) {
				pushBlock();
				section = heading[1] ?? "";
				continue;
			}
			if (!rawLine.trim()) {
				pushBlock();
				continue;
			}
			const topBullet = /^\s{0,2}(?:[-*+]|\d+[.)])\s+/.test(rawLine);
			if (topBullet) {
				pushBlock();
				block = { lines: [rawLine], section };
				continue;
			}
			if (block) {
				block.lines.push(rawLine);
				continue;
			}
			block = { lines: [rawLine], section };
			continue;
		}
		if (block) block.lines.push(rawLine);
		else block = { lines: [rawLine], section };
	}
	pushBlock();
	return entries;
}

function legacyMemoryFiles(agentDir: string): string[] {
	const dir = memoryDir(agentDir);
	if (!existsSync(dir)) return [];
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const names: string[] = [];
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const name = entry.name;
		if (!LEGACY_EXT_RE.test(name)) continue;
		if (isProtectedDoc(name)) continue;
		if (name.startsWith(".")) continue;
		names.push(name);
	}
	return names.sort((a, b) => a.localeCompare(b));
}

function nextFactId(db: DatabaseSync): string {
	let next = Number(getMeta(db, "next_fact_id") || "0");
	if (!Number.isFinite(next) || next < 1) {
		next = 1;
		const rows = db.prepare("SELECT id FROM facts").all() as any[];
		for (const row of rows) {
			const match = /^mem-(\d+)$/.exec(String(row.id || ""));
			if (match) next = Math.max(next, Number(match[1]) + 1);
		}
	}
	setMeta(db, "next_fact_id", String(next + 1));
	return `mem-${String(next).padStart(3, "0")}`;
}

function insertFactRow(db: DatabaseSync, entry: { title: string; body: string; tags: string[] }, now: number): MemoryFact {
	const id = nextFactId(db);
	db.prepare("INSERT INTO facts(id, title, body, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
		id,
		entry.title,
		entry.body,
		tagsToStorage(entry.tags),
		now,
		now,
	);
	return {
		id,
		title: entry.title,
		body: entry.body,
		tags: entry.tags,
		createdAt: now,
		updatedAt: now,
	};
}

function migrateLegacyFiles(db: DatabaseSync, agentDir: string): MigrationResult {
	const legacy = legacyMemoryFiles(agentDir);
	const versionRaw = Number(getMeta(db, "schema_version") || "0");
	if (versionRaw >= SCHEMA_VERSION) {
		setMeta(db, "schema_version", String(SCHEMA_VERSION));
		return { migrated: 0, archiveDir: null, schemaVersion: SCHEMA_VERSION };
	}
	if (legacy.length === 0) {
		db.exec("BEGIN IMMEDIATE");
		try {
			setMeta(db, "schema_version", String(SCHEMA_VERSION));
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		return { migrated: 0, archiveDir: null, schemaVersion: SCHEMA_VERSION };
	}

	const parsed: LegacyEntry[] = [];
	for (const name of legacy) {
		try {
			const content = readFileSync(path.join(memoryDir(agentDir), name), "utf8");
			parsed.push(...parseLegacyMemoryFile(name, content));
		} catch {
			// A broken legacy file should not block the rest of the memory base.
		}
	}

	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const archiveDir = path.join(memoryArchiveRoot(agentDir), `legacy-${stamp}`);
	mkdirSync(archiveDir, { recursive: true });
	for (const name of legacy) {
		const src = path.join(memoryDir(agentDir), name);
		const dst = path.join(archiveDir, name);
		copyFileSync(src, dst);
	}

	const now = Date.now();
	let migrated = 0;
	db.exec("BEGIN IMMEDIATE");
	try {
		for (const entry of parsed) {
			insertFactRow(db, entry, now);
			migrated += 1;
		}
		setMeta(db, "schema_version", String(SCHEMA_VERSION));
		setMeta(db, "migrated_at", String(now));
		setMeta(db, "migration_archive", archiveDir);
		db.exec("COMMIT");
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}

	for (const name of legacy) {
		try {
			unlinkSync(path.join(memoryDir(agentDir), name));
		} catch {
			// originals are safely copied in archive; do not fail if unlink fails
		}
	}
	return { migrated, archiveDir, schemaVersion: SCHEMA_VERSION };
}

export function initializeMemory(agentDir: string): MigrationResult {
	const key = root(agentDir);
	const db = openMemoryDb(key);
	if (initCache.has(key)) {
		return { migrated: 0, archiveDir: getMeta(db, "migration_archive"), schemaVersion: SCHEMA_VERSION };
	}
	const result = migrateLegacyFiles(db, key);
	initCache.add(key);
	return result;
}

function withDb(agentDir: string): DatabaseSync {
	const db = openMemoryDb(agentDir);
	if (!initCache.has(root(agentDir))) initializeMemory(agentDir);
	return db;
}

// ---------------------------------------------------------------------------
// Facts CRUD + search
// ---------------------------------------------------------------------------

export function listFacts(agentDir: string, options: { tag?: string; limit?: number } = {}): MemoryFactSummary[] {
	const db = withDb(agentDir);
	const limit = Math.max(1, Math.min(1000, Number(options.limit) || 500));
	const tag = options.tag ? slugTag(options.tag) : "";
	const rows = db
		.prepare("SELECT id, title, tags, updated_at, length(body) AS body_chars FROM facts ORDER BY id ASC")
		.all() as any[];
	const out: MemoryFactSummary[] = [];
	for (const row of rows) {
		const summary = rowToSummary(row);
		if (tag && !summary.tags.includes(tag)) continue;
		out.push(summary);
		if (out.length >= limit) break;
	}
	return out;
}

export function getFact(agentDir: string, id: string): MemoryFact | null {
	const clean = String(id ?? "").trim();
	if (!clean) return null;
	const db = withDb(agentDir);
	const row = db.prepare("SELECT id, title, body, tags, created_at, updated_at FROM facts WHERE id = ?").get(clean) as any;
	return row ? rowToFact(row) : null;
}

function ftsQuery(query: string): string {
	const tokens = String(query ?? "")
		.toLowerCase()
		.match(/[\p{L}\p{N}_]+/gu)
		?.filter(Boolean) ?? [];
	if (tokens.length === 0) return "";
	return tokens.map((token, index) => (index === tokens.length - 1 ? `${token}*` : `"${token}"`)).join(" ");
}

export function searchFacts(agentDir: string, query: string, limit = 10): MemorySearchResult[] {
	const match = ftsQuery(query);
	if (!match) return [];
	const db = withDb(agentDir);
	const capped = Math.max(1, Math.min(50, Number(limit) || 10));
	const rows = db
		.prepare(
			`SELECT f.id, f.title, f.tags, f.updated_at,
				snippet(facts_fts, 1, '[', ']', '…', 14) AS snippet
			 FROM facts_fts JOIN facts f ON f.rowid = facts_fts.rowid
			 WHERE facts_fts MATCH ?
			 ORDER BY rank
			 LIMIT ?`,
		)
		.all(match, capped) as any[];
	return rows.map((row) => ({
		id: String(row.id),
		title: String(row.title),
		tags: tagsFromStorage(row.tags),
		updatedAt: Number(row.updated_at) || 0,
		snippet: String(row.snippet ?? ""),
	}));
}

export function addFact(agentDir: string, input: AddFactInput): MemoryFact {
	const title = normalizeTitle(input?.title);
	const body = normalizeBody(input?.body ?? "");
	const tags = normalizeTags(input?.tags);
	const db = withDb(agentDir);
	const now = Date.now();
	db.exec("BEGIN IMMEDIATE");
	try {
		const fact = insertFactRow(db, { title, body, tags }, now);
		db.exec("COMMIT");
		return fact;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}

export function updateFact(agentDir: string, id: string, patch: UpdateFactPatch): MemoryFact {
	const clean = String(id ?? "").trim();
	const db = withDb(agentDir);
	const existing = getFact(agentDir, clean);
	if (!existing) throw new Error(`Fact not found: ${clean}`);
	const title = patch.title === undefined ? existing.title : normalizeTitle(patch.title);
	const body = patch.body === undefined ? existing.body : normalizeBody(patch.body);
	const tags = patch.tags === undefined ? existing.tags : normalizeTags(patch.tags);
	const now = Date.now();
	db.prepare("UPDATE facts SET title = ?, body = ?, tags = ?, updated_at = ? WHERE id = ?").run(
		title,
		body,
		tagsToStorage(tags),
		now,
		clean,
	);
	return {
		id: clean,
		title,
		body,
		tags,
		createdAt: existing.createdAt,
		updatedAt: now,
	};
}

export function deleteFact(agentDir: string, id: string): boolean {
	const clean = String(id ?? "").trim();
	if (!clean) return false;
	const db = withDb(agentDir);
	const result = db.prepare("DELETE FROM facts WHERE id = ?").run(clean);
	return Number(result.changes) > 0;
}

// ---------------------------------------------------------------------------
// Protected documents
// ---------------------------------------------------------------------------

export function listDocs(agentDir: string): MemoryDocInfo[] {
	const info = (name: ProtectedDocName): MemoryDocInfo => {
		const target = docTarget(agentDir, name);
		let exists = false;
		let size = 0;
		let mtime = "";
		try {
			const stat = statSync(target.file);
			if (stat.isFile()) {
				exists = true;
				size = stat.size;
				mtime = stat.mtime.toISOString();
			}
		} catch {
			// missing doc
		}
		return {
			name,
			size,
			mtime,
			core: target.core,
			kind: target.kind,
			protected: true,
			exists,
		};
	};
	return [info("soul.md"), info("01-user.md"), info("AGENTS.md")];
}

export function readDoc(agentDir: string, name: string): { name: ProtectedDocName; content: string; core: boolean; kind: MemoryDocKind; exists: boolean } {
	const target = docTarget(agentDir, name);
	let content = "";
	let exists = false;
	try {
		if (existsSync(target.file)) {
			content = readFileSync(target.file, "utf8");
			exists = true;
		}
	} catch {
		content = "";
	}
	return { name: target.name, content, core: target.core, kind: target.kind, exists };
}

export function writeDoc(agentDir: string, name: string, content: string): MemoryDocInfo {
	const target = docTarget(agentDir, name);
	if (typeof content !== "string") throw new Error("Memory document content must be a string.");
	const bytes = Buffer.byteLength(content, "utf8");
	if (bytes > MAX_DOC_BYTES) {
		throw new Error(`Memory document is too large (max ${MAX_DOC_BYTES / 1024} KB).`);
	}
	if (name === "soul.md" && !content.trim()) {
		throw new Error("soul.md is the core of personality; it cannot be emptied.");
	}
	mkdirSync(path.dirname(target.file), { recursive: true });
	const tmp = `${target.file}.tmp-${process.pid}-${Date.now()}`;
	writeFileSync(tmp, content, "utf8");
	renameSync(tmp, target.file);
	const stat = statSync(target.file);
	return {
		name: target.name,
		size: stat.size,
		mtime: stat.mtime.toISOString(),
		core: target.core,
		kind: target.kind,
		protected: true,
		exists: true,
	};
}

// ---------------------------------------------------------------------------
// Compact prompt index
// ---------------------------------------------------------------------------

export function groupFactsByTag(facts: MemoryFactSummary[]): Array<{ tag: string; facts: MemoryFactSummary[] }> {
	const groups = new Map<string, MemoryFactSummary[]>();
	for (const fact of facts) {
		const tag = fact.tags[0] || "general";
		if (!groups.has(tag)) groups.set(tag, []);
		groups.get(tag)!.push(fact);
	}
	return [...groups.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([tag, items]) => ({ tag, facts: items }));
}

export function buildFactIndexText(facts: MemoryFactSummary[]): string {
	if (facts.length === 0) return "";
	const groups = groupFactsByTag(facts);
	const lines: string[] = [];
	for (const group of groups) {
		lines.push(`### ${group.tag}`);
		for (const fact of group.facts) {
			lines.push(`- ${fact.id} — ${fact.title}`);
		}
	}
	return lines.join("\n");
}

export function getMemoryIndexInfo(agentDir: string): MemoryIndexInfo {
	const facts = listFacts(agentDir);
	const indexText = buildFactIndexText(facts);
	const indexBytes = Buffer.byteLength(indexText, "utf8");
	let warning: string | null = null;
	if (indexBytes > MAX_INDEX_BYTES || facts.length > MAX_INDEX_FACTS) {
		warning = `Memory index is large (${Math.round(indexBytes / 1024)} KB, ${facts.length} facts) — consolidate duplicate facts, shorten titles, or remove outdated facts.`;
	}
	const updatedAt = facts.reduce<number | null>((max, fact) => (max === null || fact.updatedAt > max ? fact.updatedAt : max), null);
	const db = withDb(agentDir);
	const archive = getMeta(db, "migration_archive");
	return {
		factCount: facts.length,
		indexBytes,
		indexText,
		warning,
		updatedAt,
		docs: listDocs(agentDir),
		archiveDir: archive || null,
	};
}

/** Read all facts (full bodies) for review/export; not for prompt injection. */
export function exportAllFacts(agentDir: string): MemoryFact[] {
	const db = withDb(agentDir);
	const rows = db.prepare("SELECT id, title, body, tags, created_at, updated_at FROM facts ORDER BY id ASC").all() as any[];
	return rows.map(rowToFact);
}
