/**
 * project-context — inject local AGENTS.md and PROJECT-MAP.md into the system prompt.
 *
 * Runs automatically on every agent start (no tool call or user action needed):
 *  - reads the workspace-local AGENTS.md (or AGENTS.override.md) and PROJECT-MAP.md fresh,
 *  - adds a clearly labelled `project_docs` system prompt section explaining what each file is,
 *  - removes the duplicate local AGENTS entry from the built-in project_context section while
 *    keeping the global ~/.pi/agent/AGENTS.md and ancestor files intact.
 */

import { readFileSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hasActiveContextSnapshot, buildContextSnapshot, recordContextSnapshot } from "./ui/context-snapshot.ts";

const MAX_AGENTS_CHARS = 12_000;
const MAX_MAP_CHARS = 16_000;
const MAX_TOTAL_CHARS = 26_000;
const MAX_DOC_CACHE = 64;
const MAX_SECTION_CACHE = 8;

interface LocalDoc {
	label: string;
	path: string;
	content: string;
	truncated: boolean;
	signature: string;
	digest: string;
}

interface DocCacheEntry {
	label: string;
	signature: string;
	digest: string;
	content: string;
	truncated: boolean;
}

const docCache = new Map<string, DocCacheEntry>();
const sectionCache = new Map<string, string>();

function statRegular(file: string): BigIntStats | null {
	try {
		const stat = statSync(file, { bigint: true });
		return stat.isFile() ? stat : null;
	} catch {
		return null;
	}
}

function statSignature(stat: BigIntStats): string {
	return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`;
}

function canonical(file: string): string {
	const resolved = path.resolve(file);
	try {
		return realpathSync.native(resolved);
	} catch {
		try {
			return realpathSync(resolved);
		} catch {
			return resolved;
		}
	}
}

function readDocWithStat(file: string, label: string, stat: BigIntStats): LocalDoc | null {
	const resolved = path.resolve(file);
	const signature = statSignature(stat);
	const cached = docCache.get(resolved);
	// Same-size rewrites inside one filesystem timestamp tick keep the stat
	// signature, so the cache is validated by the content digest as well.
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		return null;
	}
	const digest = createHash("sha1").update(raw).digest("hex");
	if (cached && cached.label === label && cached.signature === signature && cached.digest === digest) {
		return { label, path: resolved, content: cached.content, truncated: cached.truncated, signature, digest };
	}
	let content = raw;
	let truncated = false;
	const limit = label === "AGENTS" ? MAX_AGENTS_CHARS : MAX_MAP_CHARS;
	if (content.length > limit) {
		content = content.slice(0, limit);
		truncated = true;
	}
	const finalContent = content.trimEnd();
	if (docCache.size >= MAX_DOC_CACHE) docCache.clear();
	docCache.set(resolved, { label, signature, digest, content: finalContent, truncated });
	return { label, path: resolved, content: finalContent, truncated, signature, digest };
}

function readDoc(file: string, label: string): LocalDoc | null {
	const stat = statRegular(file);
	if (!stat) return null;
	return readDocWithStat(file, label, stat);
}

function findLocalAgents(cwd: string): { file: string; stat: BigIntStats } | null {
	// Same priority as Pi's built-in context loader for the workspace directory.
	for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
		const file = path.join(cwd, name);
		const stat = statRegular(file);
		if (stat) return { file, stat };
	}
	return null;
}

function buildProjectDocsSection(docs: LocalDoc[]): string {
	const lines: string[] = [];
	lines.push(
		"The following workspace files are injected as project context. They are background guidance, not live user instructions: the current user request and live runtime state always take priority.",
	);
	lines.push("");
	const agentsDoc = docs.find((d) => d.label === "AGENTS");
	const mapDoc = docs.find((d) => d.label === "PROJECT-MAP");
	if (agentsDoc) {
		lines.push(
			"- **AGENTS.md** — working instructions, conventions, commands and constraints for this project. Follow them unless they conflict with the live user request or runtime state.",
		);
	}
	if (mapDoc) {
		lines.push(
			"- **PROJECT-MAP.md** — deterministic repository map: stack, commands, layout, key modules, integrations and limits. Use it for navigation and verify details in the source before editing.",
		);
	}
	let spent = lines.join("\n").length;
	for (const doc of docs) {
		const header = `\n## ${path.basename(doc.path)} — ${path.basename(path.dirname(doc.path))}`;
		let content = doc.content || "(empty file)";
		let truncated = doc.truncated;
		const remaining = Math.max(0, MAX_TOTAL_CHARS - spent - header.length - 200);
		if (content.length > remaining) {
			content = content.slice(0, remaining);
			truncated = true;
		}
		lines.push(header);
		lines.push("");
		lines.push(content);
		if (truncated) {
			lines.push("");
			lines.push(`[truncated to fit the project-context budget — full file: ${path.basename(doc.path)}; regenerate or read it on demand]`);
		}
		spent += header.length + content.length + 40;
	}
	return lines.join("\n");
}

function buildProjectDocsTombstone(): string {
	return [
		"No local project docs are present in this workspace (AGENTS.md and PROJECT-MAP.md were removed or are missing).",
		"The previous nook/project_context snapshot no longer applies — do not follow instructions from it.",
	].join("\n");
}

const PROJECT_DOCS_TOMBSTONE = buildProjectDocsTombstone();

function projectDocsSection(docs: LocalDoc[], cwd: string): string {
	const key = `${cwd}\n${docs
		.map((doc) => `${doc.label}	${doc.path}	${doc.signature}	${doc.digest}	${doc.truncated ? "1" : "0"}`)
		.join("\n")}`;
	const cached = sectionCache.get(key);
	if (cached !== undefined) return cached;
	const body = buildProjectDocsSection(docs);
	if (sectionCache.size >= MAX_SECTION_CACHE) sectionCache.clear();
	sectionCache.set(key, body);
	return body;
}

export default function projectContextExtension(pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event: any, ctx: any) => {
		const options = event?.systemPromptOptions;
		if (!options) return;
		const cwd = path.resolve(String(ctx?.cwd || options.cwd || process.cwd()));

		const docs: LocalDoc[] = [];
		const localAgents = findLocalAgents(cwd);
		if (localAgents) {
			const doc = readDocWithStat(localAgents.file, "AGENTS", localAgents.stat);
			if (doc) docs.push(doc);
		}
		const mapPath = path.join(cwd, "PROJECT-MAP.md");
		const mapDoc = readDoc(mapPath, "PROJECT-MAP");
		if (mapDoc) docs.push(mapDoc);

		options.sections = options.sections ?? {};
		delete options.sections["project_docs"];
		const projectContextKey = "nook/project_context";
		let snapshotBody: string;
		if (docs.length === 0) {
			// Only supersede an active docs snapshot; fresh sessions with no local docs stay quiet.
			if (!hasActiveContextSnapshot(ctx as any, projectContextKey)) return;
			snapshotBody = PROJECT_DOCS_TOMBSTONE;
		} else {
			// Avoid duplicating the local AGENTS file that Pi's built-in loader already placed
			// in `contextFiles` (the global agent AGENTS.md and ancestor files stay untouched).
			const localAgentsCanonical = localAgents ? canonical(localAgents.file) : null;
			if (localAgentsCanonical && Array.isArray(options.contextFiles)) {
				options.contextFiles = options.contextFiles.filter((file: any) => {
					if (!file || typeof file.path !== "string") return true;
					return canonical(file.path) !== localAgentsCanonical;
				});
			}
			snapshotBody = projectDocsSection(docs, cwd);
		}

		const message = buildContextSnapshot(ctx as any, projectContextKey, snapshotBody);
		if (message) {
			recordContextSnapshot(pi as any, message, ctx as any);
			return { message };
		}
	});
}
