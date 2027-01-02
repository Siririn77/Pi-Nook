import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const BRIDGE_URL = process.env.PI_NOOK_LSP_URL || "";
const BRIDGE_TOKEN = process.env.PI_NOOK_LSP_TOKEN || "";
const BRIDGE_AVAILABLE = /^http:\/\/127\.0\.0\.1:\d+$/.test(BRIDGE_URL) && BRIDGE_TOKEN.length > 0;

const ACTIONS = ["diagnostics", "hover", "definition", "references", "document-symbol", "workspace-symbol"] as const;
type LspAction = (typeof ACTIONS)[number];

const ROUTES: Record<Exclude<LspAction, "workspace-symbol">, string> = {
	diagnostics: "/diagnostics",
	hover: "/hover",
	definition: "/definition",
	references: "/references",
	"document-symbol": "/document-symbol",
};

interface BridgeResult {
	result?: any;
}

async function bridgeRequest(route: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<any> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetch(`${BRIDGE_URL}${route}`, {
			method: "POST",
			headers: { Authorization: `Bearer ${BRIDGE_TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify(body),
			signal: controller.signal,
		});
		let payload: any = null;
		try {
			payload = await response.json();
		} catch {}
		if (!response.ok || payload?.ok === false) {
			throw new Error(String(payload?.error || `LSP bridge HTTP ${response.status}`));
		}
		return payload?.result ?? (payload as BridgeResult)?.result ?? payload;
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw new Error(`LSP request timed out after ${timeoutMs}ms`);
		}
		throw error;
	} finally {
		clearTimeout(timeout);
	}
}

function textResult(text: string, details?: unknown) {
	return {
		content: [{ type: "text" as const, text }],
		details,
	};
}

function severityLabel(severity: number): string {
	return severity === 1 ? "error" : severity === 2 ? "warning" : severity === 3 ? "info" : "hint";
}

function formatDiagnostics(result: any): string {
	if (!result) return "LSP diagnostics: no result";
	if (result.available === false) return `LSP diagnostics unavailable: ${result.reason || "no server available"}`;
	const diagnostics: any[] = Array.isArray(result.diagnostics) ? result.diagnostics : [];
	const lines: string[] = [];
	lines.push(`LSP diagnostics for ${result.relativePath || result.path || "file"} (${result.server || "lsp"}): ${result.errors ?? 0} error(s), ${result.warnings ?? 0} warning(s), ${result.infos ?? 0} info`);
	if (diagnostics.length === 0) {
		lines.push(result.timedOut ? "No diagnostics received before timeout." : "No diagnostics.");
		return lines.join("\n");
	}
	for (const diagnostic of diagnostics) {
		const range = diagnostic?.range;
		const line = range?.start ? `${range.start.line + 1}:${range.start.character + 1}` : "?";
		const code = diagnostic?.code !== undefined ? ` [${diagnostic.code}]` : "";
		const source = diagnostic?.source ? ` ${diagnostic.source}` : "";
		lines.push(`  ${line} ${severityLabel(Number(diagnostic?.severity) || 1)}${code}${source}: ${diagnostic?.message || ""}`);
	}
	if (result.timedOut) lines.push("  (diagnostics timed out; showing what the server published)");
	return lines.join("\n");
}

function formatLocation(location: any): string | null {
	if (!location || typeof location !== "object") return null;
	const uri = typeof location.uri === "string" ? location.uri : typeof location.targetUri === "string" ? location.targetUri : "";
	const range = location.range || location.targetSelectionRange || location.targetRange;
	if (!uri) return null;
	let file = uri;
	try {
		if (uri.startsWith("file://")) file = decodeURIComponent(new URL(uri).pathname);
	} catch {}
	const line = range?.start ? `${range.start.line + 1}:${range.start.character + 1}` : "?";
	return `${file}:${line}`;
}

function formatHover(result: any): string {
	if (!result) return "LSP hover: no result";
	if (result.available === false) return `LSP hover unavailable: ${result.reason || "no server available"}`;
	const hover = result.result;
	if (!hover) return "No hover information.";
	const contents = hover.contents;
	if (typeof contents === "string") return contents;
	if (Array.isArray(contents)) {
		return contents
			.map((item: any) => (typeof item === "string" ? item : String(item?.value ?? "")))
			.filter(Boolean)
			.join("\n");
	}
	if (contents && typeof contents === "object") return String(contents.value ?? JSON.stringify(contents));
	return JSON.stringify(hover);
}

function formatLocations(result: any, label: string): string {
	if (!result) return `${label}: no result`;
	if (result.available === false) return `${label} unavailable: ${result.reason || "no server available"}`;
	const raw = result.result;
	const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
	if (items.length === 0) return `${label}: no locations found`;
	const lines = [`${label}: ${items.length} location${items.length === 1 ? "" : "s"}`];
	for (const item of items.slice(0, 100)) {
		const formatted = formatLocation(item);
		if (formatted) lines.push(`  ${formatted}`);
	}
	return lines.join("\n");
}

function formatSymbols(result: any, label: string): string {
	if (!result) return `${label}: no result`;
	if (result.available === false) return `${label} unavailable: ${result.reason || "no server available"}`;
	const raw = result.result;
	const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
	if (items.length === 0) return `${label}: no symbols found`;
	const lines = [`${label}: ${items.length} symbol${items.length === 1 ? "" : "s"}`];
	const flatten = (symbols: any[], prefix = "", depth = 0): void => {
		for (const symbol of symbols) {
			if (!symbol || typeof symbol !== "object") continue;
			const name = symbol.name || "(anonymous)";
			const range = symbol.selectionRange || symbol.location?.range || symbol.range;
			const position = range?.start ? ` :${range.start.line + 1}:${range.start.character + 1}` : "";
			const container = symbol.containerName ? ` (${symbol.containerName})` : "";
			lines.push(`  ${"  ".repeat(depth)}${prefix}${name}${container}${position}`);
			if (Array.isArray(symbol.children)) flatten(symbol.children, "", depth + 1);
		}
	};
	flatten(items.slice(0, 500));
	return lines.join("\n");
}

function lspExtension(pi: ExtensionAPI): void {
	if (!BRIDGE_AVAILABLE) return;

	pi.registerTool({
		name: "lsp",
		label: "Language server",
		description:
			"Query the workspace language server (read-only): diagnostics for a file, hover, definition, references, document symbols, or workspace symbols. Line and character are 1-based in the tool parameters.",
		promptSnippet: "Query read-only LSP diagnostics, hover, definition, references, document and workspace symbols",
		promptGuidelines: [
			"Use action=diagnostics after editing a file to check for type/syntax errors. Pass refresh=true to force a fresh language-server round trip instead of cached results.",
			"Use action=hover/definition/references with a file path and 1-based line/character to inspect code.",
			"Use action=document-symbol for an outline of one file and action=workspace-symbol with a query to search the workspace.",
			"LSP is read-only: rename, formatting, code actions and workspace edits are blocked by design.",
		],
		parameters: Type.Object({
			action: Type.Union(
				ACTIONS.map((action) => Type.Literal(action)),
				{ description: "Read-only LSP operation" },
			),
			path: Type.Optional(Type.String({ description: "File path relative to the workspace (required except for workspace-symbol)" })),
			line: Type.Optional(Type.Number({ description: "1-based line number (hover/definition/references)" })),
			character: Type.Optional(Type.Number({ description: "1-based character/column number (hover/definition/references)" })),
			query: Type.Optional(Type.String({ description: "Search query for workspace-symbol" })),
			refresh: Type.Optional(Type.Boolean({ description: "Force fresh diagnostics from the language server instead of cached results (diagnostics only)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any, _signal?: AbortSignal, _onUpdate?: unknown, ctx?: any) {
			const action = String(params?.action || "") as LspAction;
			if (!ACTIONS.includes(action)) {
				throw new Error(`Unknown LSP action "${action}". Use one of: ${ACTIONS.join(", ")}`);
			}
			const cwd = ctx?.cwd || ctx?.sessionManager?.getCwd?.() || process.cwd();
			if (action === "workspace-symbol") {
				const result = await bridgeRequest("/workspace-symbol", { cwd, query: String(params?.query || "") });
				return textResult(formatSymbols(result, "Workspace symbols"), result);
			}
			const file = String(params?.path || "");
			if (!file) throw new Error(`LSP action "${action}" requires a path`);
			if (action === "document-symbol") {
				const result = await bridgeRequest("/document-symbol", { cwd, path: file });
				return textResult(formatSymbols(result, `Document symbols for ${file}`), result);
			}
			if (action === "diagnostics") {
				const result = await bridgeRequest("/diagnostics", { cwd, path: file, refresh: Boolean(params?.refresh) }, 20_000);
				return textResult(formatDiagnostics(result), result);
			}
			const line = Number.isFinite(Number(params?.line)) ? Math.max(0, Math.floor(Number(params?.line)) - 1) : 0;
			const character = Number.isFinite(Number(params?.character)) ? Math.max(0, Math.floor(Number(params?.character)) - 1) : 0;
			const route = ROUTES[action as Exclude<LspAction, "workspace-symbol">];
			const result = await bridgeRequest(route, { cwd, path: file, line, character });
			if (action === "hover") return textResult(formatHover(result), result);
			if (action === "definition") return textResult(formatLocations(result, "Definition"), result);
			return textResult(formatLocations(result, "References"), result);
		},
	});

	// After edit/write, collect diagnostics for the touched file and append a compact
	// summary to the tool result. Failures are swallowed so the bridge can never
	// block or fail the underlying tool.
	pi.on("tool_result", async (event, ctx) => {
		if (event.isError) return;
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		const input = event.input || {};
		const file = typeof input.path === "string" ? input.path : typeof input.file_path === "string" ? input.file_path : typeof input.filePath === "string" ? input.filePath : "";
		if (!file) return;
		try {
			const cwd = ctx?.sessionManager?.getCwd?.() || process.cwd();
			const result = await bridgeRequest("/diagnostics", { cwd, path: file, refresh: true }, 15_000);
			if (!result || result.available === false) return;
			const diagnostics: any[] = Array.isArray(result.diagnostics) ? result.diagnostics : [];
			if (diagnostics.length === 0) return;
			const summary = [
				"",
				`LSP diagnostics for ${result.relativePath || file}: ${result.errors ?? 0} error(s), ${result.warnings ?? 0} warning(s), ${result.infos ?? 0} info`,
				...diagnostics.slice(0, 12).map((diagnostic: any) => {
					const range = diagnostic?.range;
					const line = range?.start ? `${range.start.line + 1}:${range.start.character + 1}` : "?";
					const code = diagnostic?.code !== undefined ? ` [${diagnostic.code}]` : "";
					return `  ${line} ${severityLabel(Number(diagnostic?.severity) || 1)}${code}: ${diagnostic?.message || ""}`;
				}),
				...(diagnostics.length > 12 ? [`  … +${diagnostics.length - 12} more`] : []),
			].join("\n");
			const content = Array.isArray(event.content) ? [...event.content] : [];
			content.push({ type: "text", text: summary });
			return { content };
		} catch {
			return;
		}
	});
}

export default lspExtension;
