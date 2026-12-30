/**
 * tools-catalog — inject a complete, authoritative catalog of every active tool
 * (name, full description and complete JSON Schema of parameters) into the
 * system prompt on every run.
 *
 * Pi sends tool declarations to providers, but its default <tools> section only
 * lists tools that opted into promptSnippet, and some models / custom prompts
 * benefit from seeing the full definitions inline. This section is rebuilt from
 * pi.getActiveTools() + pi.getAllTools() right before each run, so it always
 * reflects the real active toolset (Ask/Plan/Build restrictions, browser bridge
 * availability, Swarm/Sole delegation, MCP/LSP/Skills tools, etc.).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SECTION_NAME = "tools_catalog";

function safeSchema(value: unknown): string {
	if (!value || typeof value !== "object") return JSON.stringify({ type: "object", properties: {} });
	try {
		return JSON.stringify(value);
	} catch {
		return JSON.stringify({ type: "object", properties: {} });
	}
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
		"Authoritative catalog of every tool currently active in this session: tool name, full description and complete JSON Schema of parameters. Only the tools listed here are available; tools not listed are inactive or not registered for the current mode.",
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
		const parts = [header, description, `Parameters (JSON Schema): ${safeSchema(tool.parameters)}`];
		if (tool.outputSchema) parts.push(`Output schema (JSON Schema): ${safeSchema(tool.outputSchema)}`);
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
