/**
 * tools-catalog — inject a compact, authoritative catalog of every active tool
 * (name, label, full description and parameter names) into the system prompt on
 * every run.
 *
 * Full JSON Schemas are already sent separately as provider tool declarations,
 * so duplicating them in the system prompt bloats the cached prefix and makes
 * every cache miss (mode/tool/model change, compaction) dramatically more
 * expensive. The catalog keeps the model aware of which tools are active and
 * what they do, while the declarations carry the exact schemas.
 *
 * This section is rebuilt from pi.getActiveTools() + pi.getAllTools() right
 * before each run, so it always reflects the real active toolset (Ask/Plan/Build
 * restrictions, browser bridge availability, Swarm/Sole delegation, MCP/LSP/Skills
 * tools, etc.). Output is deterministic for a given active tool set/order so the
 * system prompt stays byte-stable between turns for provider prompt caching.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SECTION_NAME = "tools_catalog";

const CATALOG_INTRO =
	"Authoritative catalog of every tool currently active in this session: tool name, full description and parameter names. Full JSON Schemas and declarations are sent in the tool definitions; only the tools listed here are available; tools not listed are inactive or not registered for the current mode.";

interface CatalogEntry {
	name: string;
	missing: boolean;
	label: string;
	description: string;
	summary: string;
}

interface CatalogCache {
	entries: CatalogEntry[];
	catalog: string;
}

function parameterSummary(schema: unknown): string {
	if (!schema || typeof schema !== "object") return "(schema unavailable)";
	const record = schema as Record<string, unknown>;
	const properties = record.properties;
	if (properties && typeof properties === "object" && !Array.isArray(properties)) {
		const keys = Object.keys(properties as Record<string, unknown>);
		if (keys.length === 0) return "(none)";
		const required = new Set(
			Array.isArray(record.required) ? record.required.map((name) => String(name)) : [],
		);
		return keys.map((name) => (required.has(name) ? `${name} (required)` : name)).join(", ");
	}
	if (Array.isArray(record.anyOf) || Array.isArray(record.oneOf) || record.type) return "(structured)";
	return "(none)";
}

function sameCatalogEntries(a: CatalogEntry[], b: CatalogEntry[]): boolean {
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index += 1) {
		const left = a[index];
		const right = b[index];
		if (
			left.name !== right.name ||
			left.missing !== right.missing ||
			left.label !== right.label ||
			left.description !== right.description ||
			left.summary !== right.summary
		) {
			return false;
		}
	}
	return true;
}

function renderCatalog(entries: CatalogEntry[]): string {
	const lines: string[] = [];
	lines.push(CATALOG_INTRO);
	for (const entry of entries) {
		if (entry.missing) {
			lines.push(`## ${entry.name}\n(definition unavailable)`);
			continue;
		}
		const header = `## ${entry.name}${entry.label ? ` — ${entry.label}` : ""}`;
		lines.push([header, entry.description, `Parameters: ${entry.summary}`].join("\n"));
	}
	if (entries.length === 0) lines.push("(no active tools)");
	lines.push(`Active tool count: ${entries.length}.`);
	return lines.join("\n\n");
}

function buildCatalog(pi: ExtensionAPI, options: any, cache: { value: CatalogCache | null }): string {
	const hidden = new Set<string>(Array.isArray(options?.hiddenTools) ? options.hiddenTools.map(String) : []);
	let activeNames: string[] = [];
	try {
		if (typeof pi.getActiveTools === "function") activeNames = pi.getActiveTools().map(String);
	} catch {
		activeNames = [];
	}
	if (activeNames.length === 0 && Array.isArray(options?.selectedTools)) {
		activeNames = options.selectedTools.map(String);
	}
	activeNames = activeNames.filter((name) => name && !hidden.has(name));

	const names: string[] = [];
	const seen = new Set<string>();
	for (const name of activeNames) {
		if (seen.has(name)) continue;
		seen.add(name);
		names.push(name);
	}

	let allTools: any[] = [];
	if (names.length > 0) {
		try {
			if (typeof pi.getAllTools === "function") allTools = pi.getAllTools() as any[];
		} catch {
			allTools = [];
		}
	}
	const byName = new Map<string, any>();
	for (const tool of allTools) {
		if (tool && typeof tool.name === "string") byName.set(tool.name, tool);
	}

	const entries: CatalogEntry[] = names.map((name) => {
		const tool = byName.get(name);
		if (!tool) return { name, missing: true, label: "", description: "", summary: "" };
		return {
			name,
			missing: false,
			label: tool.label ? String(tool.label) : "",
			description: String(tool.description || "").trim() || "(no description)",
			summary: parameterSummary(tool.parameters),
		};
	});

	const cached = cache.value;
	if (cached && sameCatalogEntries(cached.entries, entries)) return cached.catalog;
	const catalog = renderCatalog(entries);
	cache.value = { entries, catalog };
	return catalog;
}

export default function toolsCatalogExtension(pi: ExtensionAPI): void {
	const cache: { value: CatalogCache | null } = { value: null };
	pi.on("before_agent_start", (event: any) => {
		const options = event?.systemPromptOptions;
		if (!options || typeof options !== "object") return;
		if (!options.sections || typeof options.sections !== "object") options.sections = {};
		options.sections[SECTION_NAME] = buildCatalog(pi, options, cache);
	});
}
