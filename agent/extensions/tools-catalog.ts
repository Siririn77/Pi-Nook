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

function buildCatalog(pi: ExtensionAPI, options: any): string {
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

	let allTools: any[] = [];
	try {
		if (typeof pi.getAllTools === "function") allTools = pi.getAllTools() as any[];
	} catch {
		allTools = [];
	}
	const byName = new Map<string, any>();
	for (const tool of allTools) {
		if (tool && typeof tool.name === "string") byName.set(tool.name, tool);
	}

	const lines: string[] = [];
	lines.push(
		"Authoritative catalog of every tool currently active in this session: tool name, full description and parameter names. Full JSON Schemas and declarations are sent in the tool definitions; only the tools listed here are available; tools not listed are inactive or not registered for the current mode.",
	);
	const seen = new Set<string>();
	for (const name of activeNames) {
		if (seen.has(name)) continue;
		seen.add(name);
		const tool = byName.get(name);
		if (!tool) {
			lines.push(`## ${name}\n(definition unavailable)`);
			continue;
		}
		const description = String(tool.description || "").trim() || "(no description)";
		const header = `## ${name}${tool.label ? ` — ${tool.label}` : ""}`;
		const parts = [header, description, `Parameters: ${parameterSummary(tool.parameters)}`];
		lines.push(parts.join("\n"));
	}
	if (seen.size === 0) lines.push("(no active tools)");
	lines.push(`Active tool count: ${seen.size}.`);
	return lines.join("\n\n");
}

export default function toolsCatalogExtension(pi: ExtensionAPI): void {
	pi.on("before_agent_start", (event: any) => {
		const options = event?.systemPromptOptions;
		if (!options || typeof options !== "object") return;
		if (!options.sections || typeof options.sections !== "object") options.sections = {};
		options.sections[SECTION_NAME] = buildCatalog(pi, options);
	});
}
