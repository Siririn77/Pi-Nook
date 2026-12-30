import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Pi Nook project MCP bridge.
 *
 * Pi's built-in MCP support only reads <project>/.pi/mcp.json when Pi's own
 * project trust store allows it. Pi Nook keeps a separate, narrower project
 * trust decision (shared with LSP and project skills). When the user trusts a
 * project in Pi Nook, this extension registers that project's MCP servers with
 * the built-in MCP layer without granting Pi trust for project extensions.
 */
function agentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || path.join(process.env.HOME || "", ".config", "pi-nook", "agent");
}

function canonicalPath(target: string): string {
	const resolved = path.resolve(target || ".");
	try {
		return realpathSync(resolved);
	} catch {
		return resolved;
	}
}

function isProjectTrusted(dir: string, cwd: string): boolean {
	const file = path.join(dir, "project-trust.json");
	if (!existsSync(file)) return false;
	let data: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed;
	} catch {
		return false;
	}
	let current = canonicalPath(cwd);
	for (let i = 0; i < 64; i += 1) {
		if (data[current] === true) return true;
		if (data[current] === false) return false;
		const parent = path.dirname(current);
		if (parent === current) return false;
		current = parent;
	}
	return false;
}

function isRecord(value: unknown): value is Record<string, any> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readGlobalServerNames(dir: string): Set<string> {
	const file = path.join(dir, "mcp.json");
	if (!existsSync(file)) return new Set();
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) return new Set();
		return new Set(Object.keys(parsed.mcpServers));
	} catch {
		return new Set();
	}
}

function readProjectServers(cwd: string): Array<{ name: string; config: Record<string, any> }> {
	const file = path.join(cwd, ".pi", "mcp.json");
	if (!existsSync(file)) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return [];
	}
	if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) return [];
	const servers: Array<{ name: string; config: Record<string, any> }> = [];
	for (const [name, raw] of Object.entries(parsed.mcpServers)) {
		if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
		if (!isRecord(raw)) continue;
		// Override-only project entries reference a global server that Pi loads
		// from mcp.json; registered servers cannot override mcp.json entries.
		if (!raw.command && !raw.url) continue;
		servers.push({ name, config: raw });
	}
	return servers;
}

export default function mcpControlExtension(pi: ExtensionAPI): void {
	if (!process.env.PI_NOOK_MCP_CONTROL) return;
	pi.on("session_start", async (_event, ctx) => {
		try {
			const dir = agentDir();
			const cwd = ctx?.sessionManager?.getCwd?.() || process.cwd();
			if (!isProjectTrusted(dir, cwd)) return;
			const globalNames = readGlobalServerNames(dir);
			const servers = readProjectServers(cwd);
			const seenNamespaces = new Set<string>();
			for (const server of servers) {
				if (globalNames.has(server.name)) continue;
				const namespace = `mcp__${server.name.replace(/-/g, "_")}`;
				if (seenNamespaces.has(namespace)) continue;
				seenNamespaces.add(namespace);
				try {
					pi.registerMcpServer(server.name, server.config as any);
				} catch {
					// Invalid project entries are reported by Pi's MCP layer when possible; never crash startup.
				}
			}
		} catch {
			// Best effort: project MCP trust must never break session startup.
		}
	});
}
