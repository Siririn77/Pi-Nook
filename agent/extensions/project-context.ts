/**
 * project-context — inject local AGENTS.md and PROJECT-MAP.md into the system prompt.
 *
 * Runs automatically on every agent start (no tool call or user action needed):
 *  - reads the workspace-local AGENTS.md (or AGENTS.override.md) and PROJECT-MAP.md fresh,
 *  - adds a clearly labelled `project_docs` system prompt section explaining what each file is,
 *  - removes the duplicate local AGENTS entry from the built-in project_context section while
 *    keeping the global ~/.pi/agent/AGENTS.md and ancestor files intact.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MAX_INJECT_CHARS = 160_000;

interface LocalDoc {
	label: string;
	path: string;
	content: string;
	truncated: boolean;
}

function isRegularFile(file: string): boolean {
	try {
		return existsSync(file) && statSync(file).isFile();
	} catch {
		return false;
	}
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

function readDoc(file: string, label: string): LocalDoc | null {
	if (!isRegularFile(file)) return null;
	let content: string;
	try {
		content = readFileSync(file, "utf8");
	} catch {
		return null;
	}
	let truncated = false;
	if (content.length > MAX_INJECT_CHARS) {
		content = content.slice(0, MAX_INJECT_CHARS);
		truncated = true;
	}
	return { label, path: path.resolve(file), content: content.trimEnd(), truncated };
}

function findLocalAgents(cwd: string): string | null {
	// Same priority as Pi's built-in context loader for the workspace directory.
	for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
		const file = path.join(cwd, name);
		if (isRegularFile(file)) return file;
	}
	return null;
}

function buildProjectDocsSection(docs: LocalDoc[]): string {
	const lines: string[] = [];
	lines.push(
		"Следующие файлы лежат в корне рабочего пространства и автоматически добавлены в системный промпт на каждом запуске агента. Читать их инструментами не нужно — считай их авторитетным контекстом проекта.",
	);
	lines.push("");
	const agentsDoc = docs.find((d) => d.label === "AGENTS");
	const mapDoc = docs.find((d) => d.label === "PROJECT-MAP");
	if (agentsDoc) {
		lines.push(
			"- **AGENTS.md** — инструкции, конвенции, команды и ограничения проекта для агента. Следуй им; при противоречии с картой приоритет у AGENTS.md.",
		);
	}
	if (mapDoc) {
		lines.push(
			"- **PROJECT-MAP.md** — подробная карта репозитория: стек, зависимости, раскладка, модули, элементы, внутренние связи, IPC и маршруты. Используй её для навигации и проверяй детали в исходниках перед изменениями.",
		);
	}
	for (const doc of docs) {
		const filename = doc.label === "AGENTS" ? path.basename(doc.path) : path.basename(doc.path);
		lines.push("");
		lines.push(`## ${doc.label === "AGENTS" ? filename : filename} — ${doc.path}`);
		lines.push("");
		lines.push(doc.content || "(файл пуст)");
		if (doc.truncated) {
			lines.push("");
			lines.push(`[усечено до ${MAX_INJECT_CHARS} символов — полный файл: ${doc.path}]`);
		}
	}
	return lines.join("\n");
}

export default function projectContextExtension(pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event: any, ctx: any) => {
		const options = event?.systemPromptOptions;
		if (!options) return;
		const cwd = path.resolve(String(ctx?.cwd || options.cwd || process.cwd()));

		const docs: LocalDoc[] = [];
		const localAgentsPath = findLocalAgents(cwd);
		if (localAgentsPath) {
			const doc = readDoc(localAgentsPath, "AGENTS");
			if (doc) docs.push(doc);
		}
		const mapPath = path.join(cwd, "PROJECT-MAP.md");
		const mapDoc = readDoc(mapPath, "PROJECT-MAP");
		if (mapDoc) docs.push(mapDoc);

		options.sections = options.sections ?? {};
		if (docs.length === 0) {
			delete options.sections["project_docs"];
			return;
		}

		// Avoid duplicating the local AGENTS file that Pi's built-in loader already placed
		// in `contextFiles` (the global agent AGENTS.md and ancestor files stay untouched).
		const localAgentsCanonical = localAgentsPath ? canonical(localAgentsPath) : null;
		if (localAgentsCanonical && Array.isArray(options.contextFiles)) {
			options.contextFiles = options.contextFiles.filter((file: any) => {
				if (!file || typeof file.path !== "string") return true;
				return canonical(file.path) !== localAgentsCanonical;
			});
		}

		options.sections["project_docs"] = buildProjectDocsSection(docs);
	});
}
