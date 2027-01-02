import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { createMcpExtension } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Pi Nook MCP runtime parity extension.
 *
 * Pi's built-in MCP extension reads the global `<agentDir>/mcp.json` and, only
 * when Pi's own trust store approves the project, `<project>/.pi/mcp.json`.
 * Embedded Pi runs with `--no-approve`, so it would otherwise ignore trusted
 * project MCP overrides and replacements that Pi Nook's MCP inspector shows.
 *
 * When PI_NOOK_MCP_CONTROL=1 this extension installs the built-in MCP
 * implementation with the same effective config loader that McpService uses:
 * global mcp.json plus, for projects trusted in Pi Nook's own trust store, the
 * project `.pi/mcp.json` (override-only entries, same-name replacements,
 * enable/disable, auth restriction). Untrusted projects contribute nothing.
 * Registering the `/mcp` command replaces Pi's built-in MCP extension for the
 * session (Pi's documented replacement mechanism), so the effective config is
 * truly what connects.
 */

const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"];
const STATELESS_PROTOCOL_VERSION = "2026-07-28";
const SERVER_NAME = /^[A-Za-z0-9_-]+$/;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export interface NookMcpServerEntry {
	name: string;
	config: Record<string, any>;
	source: string;
	scope?: "global" | "project" | "extension";
	override?: string;
}

export interface NookLoadedMcpConfig {
	servers: NookMcpServerEntry[];
	autoEnableCodemode?: boolean;
	errors: string[];
	projectConfig?: string;
}

function agentDir(): string {
	if (process.env.PI_CODING_AGENT_DIR) return process.env.PI_CODING_AGENT_DIR;
	if (process.env.PI_NOOK_AGENT_DIR) return process.env.PI_NOOK_AGENT_DIR;
	const explicitConfig = process.env.PI_NOOK_CONFIG_DIR;
	if (explicitConfig && explicitConfig.trim()) return path.join(path.resolve(explicitConfig.trim()), "agent");
	const xdg = process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || "", ".config");
	return path.join(xdg, "pi-nook", "agent");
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

function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function mcpNamespace(server: string): string {
	return `mcp__${server.replace(/-/g, "_")}`;
}

function isMcpServerOverride(entry: Record<string, unknown>): boolean {
	return entry.command === undefined && entry.url === undefined && entry.type === undefined;
}

function isStringRecord(value: unknown): value is Record<string, string> {
	return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isLoopbackRedirectUri(value: string): boolean {
	if (!URL.canParse(value)) return false;
	const url = new URL(value);
	return url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname) && url.search === "" && url.hash === "";
}

function validateOAuth(value: unknown): string | undefined {
	if (value === undefined) return undefined;
	if (!isRecord(value)) return "oauth must be an object";
	if (value.clientId !== undefined && typeof value.clientId !== "string") return "oauth.clientId must be a string";
	if (value.clientSecret !== undefined && typeof value.clientSecret !== "string") return "oauth.clientSecret must be a string";
	const port = value.callbackPort;
	if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)) {
		return "oauth.callbackPort must be a port number";
	}
	if (value.callbackUrl !== undefined) {
		if (typeof value.callbackUrl !== "string" || !isLoopbackRedirectUri(value.callbackUrl)) {
			return "oauth.callbackUrl must be an http URI on localhost, 127.0.0.1, or [::1] without query or fragment";
		}
		const urlPort = new URL(value.callbackUrl).port;
		if (urlPort && port !== undefined && Number(urlPort) !== port) {
			return "oauth.callbackUrl and oauth.callbackPort name different ports";
		}
	}
	if (value.scope !== undefined && typeof value.scope !== "string") return "oauth.scope must be a string";
	if (value.clientName !== undefined && (typeof value.clientName !== "string" || !value.clientName.trim())) {
		return "oauth.clientName must be a non-empty string";
	}
	const registration = value.clientRegistration;
	if (registration !== undefined && registration !== "auto" && registration !== "dcr") {
		if (registration !== "cimd") return 'oauth.clientRegistration must be "auto", "dcr", or "cimd"';
		if (value.clientId !== undefined || value.clientName !== undefined) {
			return 'oauth.clientRegistration "cimd" cannot be combined with oauth.clientId or oauth.clientName';
		}
		return 'oauth.clientRegistration "cimd" is not supported: there are no Client ID Metadata Documents';
	}
	const metadataUrl = value.authServerMetadataUrl;
	if (metadataUrl !== undefined) {
		const url = typeof metadataUrl === "string" && URL.canParse(metadataUrl) ? new URL(metadataUrl) : undefined;
		if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname)))) {
			return "oauth.authServerMetadataUrl must be an https URL, or http on localhost, 127.0.0.1, or [::1]";
		}
	}
	return undefined;
}

function validateServerConfig(name: string, raw: unknown): { kind: "stdio" | "http" | "invalid"; config?: Record<string, any>; error?: string } {
	const invalid = (error: string) => ({ kind: "invalid" as const, error });
	if (!SERVER_NAME.test(name)) return invalid(`invalid server name "${name}" (use letters, digits, "_" and "-")`);
	if (!isRecord(raw)) return invalid(`server "${name}" must be an object`);
	const { enabled, timeout, description, protocol } = raw;
	if (enabled !== undefined && typeof enabled !== "boolean") return invalid(`server "${name}": enabled must be a boolean`);
	if (protocol !== undefined && protocol !== "auto" && protocol !== STATELESS_PROTOCOL_VERSION) {
		return invalid(`server "${name}": protocol must be "auto" or "${STATELESS_PROTOCOL_VERSION}"`);
	}
	if (description !== undefined && typeof description !== "string") return invalid(`server "${name}": description must be a string`);
	if (timeout !== undefined && (typeof timeout !== "number" || !(timeout > 0))) {
		return invalid(`server "${name}": timeout must be a positive number of seconds`);
	}
	const { type, url, command } = raw;
	if (type === "sse") {
		return invalid(`server "${name}": legacy SSE transport is not supported; use the streamable HTTP URL`);
	}
	if (typeof url === "string" && (type === undefined || type === "http" || type === "streamable-http")) {
		if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return invalid(`server "${name}": url must be an http or https URL`);
		if (raw.headers !== undefined && !isStringRecord(raw.headers)) return invalid(`server "${name}": headers must map names to strings`);
		const oauthError = validateOAuth(raw.oauth);
		if (oauthError) return invalid(`server "${name}": ${oauthError}`);
		return { kind: "http", config: raw };
	}
	if (typeof command === "string" && (type === undefined || type === "stdio")) {
		const { args, env, cwd } = raw;
		if (args !== undefined && !(Array.isArray(args) && args.every((arg: unknown) => typeof arg === "string"))) {
			return invalid(`server "${name}": args must be an array of strings`);
		}
		if (env !== undefined && !isStringRecord(env)) return invalid(`server "${name}": env must map names to strings`);
		if (cwd !== undefined && typeof cwd !== "string") return invalid(`server "${name}": cwd must be a string`);
		return { kind: "stdio", config: raw };
	}
	return invalid(`server "${name}" needs either "command" (stdio) or "url" (streamable HTTP)`);
}

function readConfigFile(file: string, scope: "global" | "project", state: { servers: Map<string, NookMcpServerEntry>; errors: string[]; autoEnableCodemode?: boolean }): void {
	if (!existsSync(file)) return;
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(readFileSync(file, "utf8")));
	} catch (error) {
		state.errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
		return;
	}
	if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
		state.errors.push(`${file}: expected an object with an "mcpServers" object`);
		return;
	}
	if (typeof parsed.autoEnableCodemode === "boolean") state.autoEnableCodemode = parsed.autoEnableCodemode;
	else if (parsed.autoEnableCodemode !== undefined) state.errors.push(`${file}: autoEnableCodemode must be a boolean`);

	for (const [name, value] of Object.entries(parsed.mcpServers ?? {})) {
		if (scope === "project" && isRecord(value) && isMcpServerOverride(value)) {
			const base = state.servers.get(name);
			const extra = Object.keys(value).filter((key) => !OVERRIDE_KEYS.includes(key));
			if (!base) {
				state.errors.push(`${file}: server "${name}" needs "command" or "url", or a global server to override`);
			} else if (extra.length > 0) {
				state.errors.push(`${file}: server "${name}": an override can only set ${OVERRIDE_KEYS.join(", ")}`);
			} else {
				const validated = validateServerConfig(name, { ...base.config, ...value });
				if (validated.kind === "invalid") state.errors.push(`${file}: ${validated.error}`);
				else state.servers.set(name, { ...base, config: validated.config!, override: file });
			}
			continue;
		}
		const validated = validateServerConfig(name, value);
		if (validated.kind === "invalid") {
			state.errors.push(`${file}: ${validated.error}`);
			continue;
		}
		const clash = [...state.servers.keys()].find((other) => other !== name && mcpNamespace(other) === mcpNamespace(name));
		if (clash) {
			state.errors.push(`${file}: server "${name}" conflicts with "${clash}"`);
			continue;
		}
		if (scope === "project" && validated.kind === "http" && validated.config?.auth) {
			state.errors.push(`${file}: server "${name}": auth is only allowed in the global mcp.json`);
			continue;
		}
		state.servers.set(name, { name, config: validated.config!, source: file, scope });
	}
}

/**
 * Load the effective MCP config for the embedded runtime: global mcp.json plus
 * the trusted project's `.pi/mcp.json` with the same merge rules as McpService
 * (and Pi's built-in loader).
 */
export function loadNookEffectiveMcpConfig(options: { agentDir: string; cwd: string; projectTrusted: boolean }): NookLoadedMcpConfig {
	const state: { servers: Map<string, NookMcpServerEntry>; errors: string[]; autoEnableCodemode?: boolean } = {
		servers: new Map(),
		errors: [],
	};
	readConfigFile(path.join(options.agentDir, "mcp.json"), "global", state);
	const projectConfig = options.projectTrusted ? path.join(options.cwd, ".pi", "mcp.json") : undefined;
	if (projectConfig) readConfigFile(projectConfig, "project", state);
	return {
		servers: [...state.servers.values()],
		...(state.autoEnableCodemode === undefined ? {} : { autoEnableCodemode: state.autoEnableCodemode }),
		errors: state.errors,
		...(projectConfig ? { projectConfig } : {}),
	};
}

export default function mcpControlExtension(pi: ExtensionAPI): void {
	if (!process.env.PI_NOOK_MCP_CONTROL) return;
	const loadConfig = (ctx: any): NookLoadedMcpConfig => {
		const dir = agentDir();
		const cwd = ctx?.cwd || ctx?.sessionManager?.getCwd?.() || process.cwd();
		return loadNookEffectiveMcpConfig({ agentDir: dir, cwd, projectTrusted: isProjectTrusted(dir, cwd) });
	};
	// Registering the built-in MCP extension factory (which registers /mcp)
	// replaces Pi's default MCP extension for this session with our effective
	// config loader.
	createMcpExtension({ loadConfig: loadConfig as any })(pi as any);
}
