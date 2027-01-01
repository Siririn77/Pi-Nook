/**
 * Permissions policy core for Pi Nook.
 *
 * Only Node built-ins (node:fs/node:os/node:path) for realpath-aware path
 * guards; no Electron imports. Usable from bundled Pi extensions and from the
 * Electron main process (esbuild / jiti). All state is passed in explicitly.
 */
import { lstatSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type ToolDecision = "allow" | "ask" | "deny";
export type PermissionMode = "always-ask" | "smart" | "never-ask";
export type SandboxMode = "off" | "read-only" | "workspace-write";
export type SandboxNetwork = "off" | "on";

export interface PermissionsConfig {
	version: 1;
	mode: PermissionMode;
	tools: Record<string, ToolDecision>;
	bash: {
		activePresetIds: string[];
		presets: BashPreset[];
		customRules?: BashPresetRule[];
	};
	sandbox: {
		mode: SandboxMode;
		network: SandboxNetwork;
		failClosed: boolean;
		extraWritablePaths: string[];
	};
}

export interface BashPresetRule {
	id: string;
	match: string;
	decision: ToolDecision;
	note?: string;
}

export interface BashPreset {
	id: string;
	name: string;
	builtin?: boolean;
	rules: BashPresetRule[];
}

export interface ToolCatalogEntry {
	name: string;
	group: string;
	description: string;
	risk: "read" | "write" | "shell" | "network" | "unknown";
	defaultDecision: ToolDecision;
}

export interface PermissionRuleRef {
	kind: "tool" | "bash" | "mode" | "sandbox" | "preset";
	pattern?: string;
	preset?: string;
	decision: ToolDecision;
}

export interface PermissionTestSegment {
	command: string;
	decision: ToolDecision;
	rule?: string;
	note?: string;
}

export interface PermissionTestResult {
	decision: ToolDecision;
	reason: string;
	segments: PermissionTestSegment[];
	matchedPresetIds: string[];
}

export interface SandboxStatus {
	platform: string;
	backend: "bwrap" | "sandbox-exec" | "none";
	available: boolean;
	detail?: string;
}

const VALID_DECISIONS: ToolDecision[] = ["allow", "ask", "deny"];
const VALID_MODES: PermissionMode[] = ["always-ask", "smart", "never-ask"];
const VALID_SANDBOX_MODES: SandboxMode[] = ["off", "read-only", "workspace-write"];
const VALID_SANDBOX_NETWORKS: SandboxNetwork[] = ["off", "on"];

const DELEGATION_TOOLS = new Set(["subagent", "swarm", "swarm_control"]);
const WRITE_TOOLS = new Set(["edit", "write", "background_process"]);

function isPlainObject(value: unknown): value is Record<string, any> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isDecision(value: unknown): value is ToolDecision {
	return typeof value === "string" && (VALID_DECISIONS as string[]).includes(value);
}

function isMode(value: unknown): value is PermissionMode {
	return typeof value === "string" && (VALID_MODES as string[]).includes(value);
}

function isSandboxMode(value: unknown): value is SandboxMode {
	return typeof value === "string" && (VALID_SANDBOX_MODES as string[]).includes(value);
}

function isSandboxNetwork(value: unknown): value is SandboxNetwork {
	return typeof value === "string" && (VALID_SANDBOX_NETWORKS as string[]).includes(value);
}

/** Agent browser tools that initiate navigation (blocked in Ask/Plan; guarded in bridge). */
export const BROWSER_NAVIGATION_TOOLS = new Set(["browser", "browser_open", "browser_navigate"]);

const MUTATING_MEMORY_ACTIONS = new Set(["add", "update", "delete", "write"]);
const READ_ONLY_MEMORY_ACTIONS = new Set(["list", "get", "search", "read"]);

export function memoryAction(input: unknown): string {
	if (!isPlainObject(input)) return "";
	return String(input.action ?? "").trim().toLowerCase();
}

/** True only for memory actions that mutate the DB or protected persona docs. */
export function isMutatingMemoryAction(input: unknown): boolean {
	const action = memoryAction(input);
	if (!action) return false;
	if (READ_ONLY_MEMORY_ACTIONS.has(action)) return false;
	return MUTATING_MEMORY_ACTIONS.has(action);
}

const SAFE_SANDBOX_ENV_KEYS = [
	"PATH",
	"Path",
	"PATHEXT",
	"SystemRoot",
	"ComSpec",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"LC_MESSAGES",
	"TZ",
	"USER",
	"LOGNAME",
	"SHELL",
	"TERM",
	"COLORTERM",
	"NO_COLOR",
];

/**
 * Scrub Pi Nook bridge URLs/tokens and profile/session identity from
 * agent-spawned process environments. Preserves sandbox markers only.
 */
export function scrubAgentChildEnv(source: Record<string, string | undefined>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(source || {})) {
		if (typeof value !== "string") continue;
		if (key.startsWith("PI_NOOK_")) continue;
		out[key] = value;
	}
	return out;
}

/**
 * Sandboxed agent children get a fresh allowlisted environment (never the Pi
 * extension bridge env), plus the explicit sandbox env flags/HOME.
 */
export function buildSandboxChildEnv(
	source: Record<string, string | undefined>,
	sandboxEnv?: Record<string, string>,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const key of SAFE_SANDBOX_ENV_KEYS) {
		const value = source?.[key];
		if (typeof value === "string" && value) out[key] = value;
	}
	for (const [key, value] of Object.entries(sandboxEnv || {})) {
		if (typeof value !== "string") continue;
		if (key.startsWith("PI_NOOK_") && !key.startsWith("PI_NOOK_SANDBOX")) continue;
		out[key] = value;
	}
	return out;
}

/**
 * Derive the Pi Nook config root (<config>/pi-nook) from an agent dir when it
 * follows the standard layout: <root>/pi-nook/agent or
 * <root>/pi-nook/profiles/<id>.
 */
export function derivePiNookConfigRoot(agentDir?: string): string | undefined {
	const normalized = normalizePathString(agentDir || "");
	if (!normalized || normalized === "." || normalized === "/") return undefined;
	const parts = normalized.split("/").filter(Boolean);
	if (parts.length >= 2 && parts[parts.length - 1] === "agent" && parts[parts.length - 2] === "pi-nook") {
		return normalized.slice(0, normalized.length - "/agent".length);
	}
	if (parts.length >= 4 && parts[parts.length - 1] === "profiles") return undefined;
	if (parts.length >= 3 && parts[parts.length - 2] === "profiles" && parts[parts.length - 3] === "pi-nook") {
		return normalized.slice(0, normalized.length - `/${parts[parts.length - 2]}/${parts[parts.length - 1]}`.length);
	}
	return undefined;
}

export function deriveProfileIdFromAgentDir(agentDir?: string): string {
	const normalized = normalizePathString(agentDir || "");
	const parts = normalized.split("/").filter(Boolean);
	if (parts.length >= 2 && parts[parts.length - 2] === "profiles") return parts[parts.length - 1] || "default";
	return "default";
}

function cloneRule(rule: BashPresetRule): BashPresetRule {
	const out: BashPresetRule = { id: rule.id, match: rule.match, decision: rule.decision };
	if (rule.note) out.note = rule.note;
	return out;
}

function clonePreset(preset: BashPreset): BashPreset {
	const out: BashPreset = { id: preset.id, name: preset.name, rules: preset.rules.map(cloneRule) };
	if (preset.builtin) out.builtin = true;
	return out;
}

/* ------------------------------------------------------------------ */
/* Built-in presets and defaults                                       */
/* ------------------------------------------------------------------ */

const BUILTIN_PRESETS: BashPreset[] = [
	{
		id: "safe-readonly",
		name: "Safe read-only",
		builtin: true,
		rules: [
			{
				id: "safe-readonly:inspect",
				match: "^(?:echo|pwd|ls|cat|head|tail|wc|rg|grep|find|stat|file|which|whoami|date|uname|printf|basename|dirname|realpath|sort|uniq|cut|tr)(?:\\s|$)",
				decision: "allow",
				note: "Read-only inspection commands",
			},
			{
				id: "safe-readonly:git-read",
				match: "^git\\s+(?:status|diff|log|show|branch|rev-parse|ls-files|blame)(?:\\s|$)",
				decision: "allow",
				note: "Read-only git commands",
			},
		],
	},
	{
		id: "dev-toolchain",
		name: "Dev toolchain",
		builtin: true,
		rules: [
			{
				id: "dev-toolchain:npm-scripts",
				match: "^(?:npm|pnpm|yarn)\\s+(?:run\\s+)?(?:build|typecheck|test|lint|dev)(?:\\s|$)",
				decision: "allow",
				note: "Project build / typecheck / test scripts",
			},
			{
				id: "dev-toolchain:runners",
				match: "^(?:npx\\s+)?(?:tsc|eslint|vitest|jest|node|python3?)(?:\\s|$)",
				decision: "allow",
				note: "Compiler and test runners",
			},
			{
				id: "dev-toolchain:fs-create",
				match: "^(?:mkdir|touch)(?:\\s|$)",
				decision: "allow",
				note: "Create files and directories",
			},
			{
				id: "dev-toolchain:sleep",
				match: "^sleep\\s+\\d+(?:\\.\\d+)?s?(?:\\s|$)",
				decision: "allow",
				note: "Wait",
			},
		],
	},
	{
		id: "dangerous-deny",
		name: "Dangerous deny",
		builtin: true,
		rules: [
			{
				id: "dangerous-deny:sudo",
				match: "^(?:sudo|doas)(?:\\s|$)",
				decision: "deny",
				note: "Privilege escalation",
			},
			{
				id: "dangerous-deny:rm-root",
				match: "^rm\\s+(?:-[^\\s]+\\s+)*(?:--no-preserve-root\\s+)?(?:/|/\\*|~|~/|\\$HOME|\\$\\{HOME\\})(?:\\s|$)",
				decision: "deny",
				note: "Recursive removal of root or home",
			},
			{
				id: "dangerous-deny:mkfs",
				match: "^(?:mkfs(?:\\.[a-z0-9]+)?|mkswap|wipefs)(?:\\s|$)",
				decision: "deny",
				note: "Filesystem formatting",
			},
			{
				id: "dangerous-deny:dd-device",
				match: "^dd\\s+.*\\bof=/dev/(?:sd|nvme|hd|vd|xvd|disk|mmcblk|md|loop|mem|kmem|port)",
				decision: "deny",
				note: "Raw device write",
			},
			{
				id: "dangerous-deny:curl-pipe-sh",
				match: "(?:^|[\\s;&|(\"'`]|\\$\\()\\s*(?:curl|wget)\\b[^|]*\\|\\s*(?:sh|bash|zsh|dash|ksh|fish)(?=\\s|$|[)\";|&])",
				decision: "deny",
				note: "Remote script piped into a shell",
			},
			{
				id: "dangerous-deny:shutdown",
				match: "^(?:shutdown|reboot|poweroff|halt)(?:\\s|$)",
				decision: "deny",
				note: "System power control",
			},
			{
				id: "dangerous-deny:init",
				match: "^(?:init\\s+[06]|systemctl\\s+(?:poweroff|reboot|halt))(?:\\s|$)",
				decision: "deny",
				note: "System power control",
			},
			{
				id: "dangerous-deny:fork-bomb",
				match: ":\\s*\\(\\s*\\)\\s*\\{\\s*:\\s*\\|\\s*:\\s*&\\s*\\}\\s*;?\\s*:",
				decision: "deny",
				note: "Fork bomb",
			},
			{
				id: "dangerous-deny:disk-redirect",
				match: ">\\s*/dev/(?:sd|nvme|hd|vd|xvd|disk|mmcblk|mem|kmem|port)",
				decision: "deny",
				note: "Raw device redirect",
			},
			{
				id: "dangerous-deny:chmod-root",
				match: "^chmod\\s+(?:-R\\s+)?0?777\\s+/(?:\\s|$)",
				decision: "deny",
				note: "World-writable root",
			},
		],
	},
];

const SMART_SAFE_COMMANDS: Array<{ id: string; match: string; note: string }> = [
	{
		id: "smart:read-only",
		match: "^(?:echo|pwd|ls|cat|head|tail|wc|rg|grep|find)(?:\\s|$)",
		note: "Safe read-only command",
	},
	{
		id: "smart:git-read",
		match: "^git\\s+(?:status|diff|log|show)(?:\\s|$)",
		note: "Read-only git command",
	},
	{
		id: "smart:npm-scripts",
		match: "^(?:npm|pnpm|yarn)\\s+(?:run\\s+)?(?:build|typecheck|test)(?:\\s|$)",
		note: "Dev build / typecheck / test script",
	},
	{
		id: "smart:tsc",
		match: "^(?:npx\\s+)?tsc(?:\\s|$)",
		note: "TypeScript compiler",
	},
	{
		id: "smart:runtimes",
		match: "^(?:node|python3?)(?:\\s|$)",
		note: "Runtime execution",
	},
	{
		id: "smart:sleep",
		match: "^sleep\\s+\\d+(?:\\.\\d+)?s?(?:\\s|$)",
		note: "Wait",
	},
	{
		id: "smart:fs-create",
		match: "^(?:mkdir|touch)(?:\\s|$)",
		note: "Workspace file creation",
	},
];

export const DEFAULT_PERMISSIONS: PermissionsConfig = {
	version: 1,
	mode: "smart",
	tools: {},
	bash: {
		activePresetIds: ["dangerous-deny"],
		presets: BUILTIN_PRESETS.map(clonePreset),
		customRules: [],
	},
	sandbox: {
		mode: "off",
		network: "off",
		failClosed: true,
		extraWritablePaths: [],
	},
};

/* ------------------------------------------------------------------ */
/* Normalization                                                       */
/* ------------------------------------------------------------------ */

function normalizeRuleList(raw: unknown, prefix: string): BashPresetRule[] {
	if (!Array.isArray(raw)) return [];
	const out: BashPresetRule[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!isPlainObject(item)) continue;
		const match = typeof item.match === "string" ? item.match.trim() : "";
		if (!match) continue;
		if (!isDecision(item.decision)) continue;
		let id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `${prefix}-${out.length + 1}`;
		if (seen.has(id)) {
			let n = 2;
			while (seen.has(`${id}-${n}`)) n += 1;
			id = `${id}-${n}`;
		}
		seen.add(id);
		const rule: BashPresetRule = { id, match, decision: item.decision };
		const note = typeof item.note === "string" ? item.note.trim() : "";
		if (note) rule.note = note;
		out.push(rule);
	}
	return out;
}

function normalizeStringList(raw: unknown, max = 128): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const value = item.trim();
		if (!value || seen.has(value)) continue;
		seen.add(value);
		out.push(value);
		if (out.length >= max) break;
	}
	return out;
}

function normalizeTools(raw: unknown): Record<string, ToolDecision> {
	const out: Record<string, ToolDecision> = {};
	if (!isPlainObject(raw)) return out;
	for (const key of Object.keys(raw)) {
		const name = key.trim();
		if (!name || name === "__proto__" || name === "constructor" || name === "prototype") continue;
		const decision = raw[key];
		if (!isDecision(decision)) continue;
		out[name] = decision;
	}
	return out;
}

export function normalizePermissionsConfig(raw: unknown): PermissionsConfig {
	const source = isPlainObject(raw) ? raw : {};
	const bashRaw = isPlainObject(source.bash) ? source.bash : {};
	const sandboxRaw = isPlainObject(source.sandbox) ? source.sandbox : {};

	const presets: BashPreset[] = BUILTIN_PRESETS.map(clonePreset);
	const presetIndex = new Map<string, number>();
	presets.forEach((preset, index) => presetIndex.set(preset.id, index));

	if (Array.isArray(bashRaw.presets)) {
		for (const item of bashRaw.presets) {
			if (!isPlainObject(item)) continue;
			const id = typeof item.id === "string" ? item.id.trim() : "";
			if (!id) continue;
			const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : id;
			const rules = normalizeRuleList(item.rules, `${id}:rule`);
			const existing = presetIndex.get(id);
			if (existing !== undefined) {
				const builtin = presets[existing].builtin === true;
				const preset: BashPreset = { id, name, rules };
				if (builtin) preset.builtin = true;
				presets[existing] = preset;
			} else {
				const preset: BashPreset = { id, name, rules };
				if (item.builtin === true) preset.builtin = true;
				presetIndex.set(id, presets.length);
				presets.push(preset);
			}
		}
	}

	const presetIds = new Set(presets.map((preset) => preset.id));
	let activePresetIds: string[];
	if (Array.isArray(bashRaw.activePresetIds)) {
		activePresetIds = normalizeStringList(bashRaw.activePresetIds).filter((id) => presetIds.has(id));
	} else {
		activePresetIds = ["dangerous-deny"].filter((id) => presetIds.has(id));
	}

	const mode: PermissionMode = isMode(source.mode) ? source.mode : DEFAULT_PERMISSIONS.mode;
	const sandboxMode: SandboxMode = isSandboxMode(sandboxRaw.mode) ? sandboxRaw.mode : DEFAULT_PERMISSIONS.sandbox.mode;
	const sandboxNetwork: SandboxNetwork = isSandboxNetwork(sandboxRaw.network)
		? sandboxRaw.network
		: DEFAULT_PERMISSIONS.sandbox.network;
	const failClosed = typeof sandboxRaw.failClosed === "boolean" ? sandboxRaw.failClosed : DEFAULT_PERMISSIONS.sandbox.failClosed;

	return {
		version: 1,
		mode,
		tools: normalizeTools(source.tools),
		bash: {
			activePresetIds,
			presets,
			customRules: normalizeRuleList(bashRaw.customRules, "custom:rule"),
		},
		sandbox: {
			mode: sandboxMode,
			network: sandboxNetwork,
			failClosed,
			extraWritablePaths: normalizeStringList(sandboxRaw.extraWritablePaths),
		},
	};
}

/* ------------------------------------------------------------------ */
/* Rule matching helpers                                               */
/* ------------------------------------------------------------------ */

function compileRegex(source: string): RegExp | null {
	if (!source || typeof source !== "string") return null;
	try {
		return new RegExp(source);
	} catch {
		return null;
	}
}

function ruleMatchesCommand(rule: BashPresetRule, command: string): boolean {
	const re = compileRegex(rule.match);
	if (!re) return false;
	try {
		return re.test(command);
	} catch {
		return false;
	}
}

export function getActiveBashRules(config: PermissionsConfig): BashPresetRule[] {
	const out: BashPresetRule[] = [];
	const active = new Set(config?.bash?.activePresetIds || []);
	for (const preset of config?.bash?.presets || []) {
		if (!active.has(preset.id)) continue;
		for (const rule of preset.rules || []) out.push(rule);
	}
	for (const rule of config?.bash?.customRules || []) out.push(rule);
	return out;
}

function globToRegExp(glob: string): RegExp | null {
	const text = String(glob || "").trim();
	if (!text) return null;
	let pattern = "^";
	for (const ch of text) {
		if (ch === "*") pattern += ".*";
		else if (ch === "?") pattern += ".";
		else pattern += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	}
	pattern += "$";
	try {
		return new RegExp(pattern, "i");
	} catch {
		return null;
	}
}

function isGlob(pattern: string): boolean {
	return pattern.includes("*") || pattern.includes("?");
}

function matchToolRules(
	toolName: string,
	tools: Record<string, ToolDecision>,
): { decision: ToolDecision; pattern: string } | null {
	if (!tools || !toolName) return null;
	const exact = tools[toolName];
	const exactDecision = exact && isDecision(exact) ? exact : null;
	const globHits: Array<{ decision: ToolDecision; pattern: string }> = [];
	for (const pattern of Object.keys(tools)) {
		if (pattern === toolName || !isGlob(pattern)) continue;
		const re = globToRegExp(pattern);
		if (!re || !re.test(toolName)) continue;
		const decision = tools[pattern];
		if (isDecision(decision)) globHits.push({ decision, pattern });
	}
	const globDeny = globHits.find((hit) => hit.decision === "deny");
	const globAsk = globHits.find((hit) => hit.decision === "ask");
	const globAllow = globHits.find((hit) => hit.decision === "allow");
	// Explicit exact rules win, except that an explicit "ask" never downgrades a
	// matching glob deny (deny-wins). Glob rules themselves resolve deny > ask > allow.
	if (exactDecision === "deny") return { decision: "deny", pattern: toolName };
	if (exactDecision === "allow") return { decision: "allow", pattern: toolName };
	if (exactDecision === "ask") {
		if (globDeny) return globDeny;
		return { decision: "ask", pattern: toolName };
	}
	if (globDeny) return globDeny;
	if (globAsk) return globAsk;
	if (globAllow) return globAllow;
	return null;
}

/* ------------------------------------------------------------------ */
/* Tool catalog                                                        */
/* ------------------------------------------------------------------ */

function catalogEntry(
	name: string,
	group: string,
	description: string,
	risk: ToolCatalogEntry["risk"],
	defaultDecision: ToolDecision,
): ToolCatalogEntry {
	return { name, group, description, risk, defaultDecision };
}

export const TOOL_RISK_CATALOG: ToolCatalogEntry[] = [
	catalogEntry("read", "Files & Shell", "Read a file from the workspace", "read", "allow"),
	catalogEntry("grep", "Files & Shell", "Search file contents", "read", "allow"),
	catalogEntry("find", "Files & Shell", "Find files by glob pattern", "read", "allow"),
	catalogEntry("ls", "Files & Shell", "List directory contents", "read", "allow"),
	catalogEntry("lsp", "Files & Shell", "Read-only language intelligence", "read", "allow"),
	catalogEntry("bash", "Files & Shell", "Run a shell command", "shell", "ask"),
	catalogEntry("edit", "Files & Shell", "Edit a file in place", "write", "allow"),
	catalogEntry("write", "Files & Shell", "Create or overwrite a file", "write", "allow"),
	catalogEntry("background_process", "Files & Shell", "Manage background processes", "shell", "ask"),
	catalogEntry("todo", "Core", "Track the visible todo list", "read", "allow"),
	catalogEntry("theme", "Appearance", "Author, preview and apply Nook themes", "write", "ask"),
	catalogEntry("plugins", "Extensions", "List, create and manage local Pi Nook plugins", "write", "ask"),
	catalogEntry("routines", "Automation", "List, create and manage local Pi Nook scheduled routines", "write", "ask"),
	catalogEntry("nook_config", "Configuration", "Configure Pi Nook itself: providers, permission rules, settings and skills", "write", "ask"),
	catalogEntry("propose_edit", "Editor", "Propose a reviewable edit in Pi Nook IDE (never writes until the user accepts)", "write", "ask"),
	catalogEntry("memory", "Memory & Todo", "Read and curate durable memory", "read", "allow"),
	catalogEntry("plan", "Core", "Plan mode controls", "read", "allow"),
	catalogEntry("ask_user_question", "Core", "Ask the user a structured question", "read", "allow"),
	catalogEntry("context", "Memory & Todo", "Inspect dynamic context snapshots", "read", "allow"),
	catalogEntry("tools-catalog", "Core", "Inspect available tool schemas", "read", "allow"),
	catalogEntry("subagent", "Swarm", "Delegate work to a subagent (Ask/Plan: read-only research only)", "read", "allow"),
	catalogEntry("swarm", "Swarm", "Start a swarm group (Ask/Plan: read-only research only)", "read", "allow"),
	catalogEntry("swarm_control", "Swarm", "Steer, recall or cancel swarm agents", "read", "allow"),
	catalogEntry("web_search", "Browser & Web", "Search the web (read-only)", "read", "allow"),
	catalogEntry("web_fetch", "Browser & Web", "Fetch a web page as text (read-only)", "read", "allow"),
	catalogEntry("fetch_content", "Browser & Web", "Fetch web pages, PDFs or repositories (read-only)", "read", "allow"),
	catalogEntry("source_check", "Browser & Web", "Gather cited passages for a claim (read-only)", "read", "allow"),
	catalogEntry("get_search_content", "Browser & Web", "Read stored search or page content (read-only)", "read", "allow"),
	catalogEntry("ollama_web_search", "Browser & Web", "Search the web via Ollama Cloud (read-only)", "read", "allow"),
	catalogEntry("ollama_web_fetch", "Browser & Web", "Fetch a web page via Ollama Cloud (read-only)", "read", "allow"),
	catalogEntry("browser", "Browser & Web", "Control the embedded browser", "network", "ask"),
	catalogEntry("browser_open", "Browser & Web", "Open a URL in the embedded browser (read-only page)", "read", "ask"),
	catalogEntry("browser_search", "Browser & Web", "Search the web from embedded browser (read-only)", "read", "allow"),
	catalogEntry("browser_navigate", "Browser & Web", "Open a URL in the browser", "network", "ask"),
	catalogEntry("browser_click", "Browser & Web", "Click an element in the page", "network", "ask"),
	catalogEntry("browser_type", "Browser & Web", "Type into a page field", "network", "ask"),
	catalogEntry("browser_snapshot", "Browser & Web", "Read a page accessibility snapshot (read-only)", "read", "allow"),
	catalogEntry("browser_extract", "Browser & Web", "Extract page content as markdown (read-only)", "read", "allow"),
	catalogEntry("browser_evaluate", "Browser & Web", "Run JavaScript in the page", "network", "ask"),
	catalogEntry("browser_tabs", "Browser & Web", "Manage browser tabs", "network", "ask"),
	catalogEntry("browser_screenshot", "Browser & Web", "Capture a page screenshot (read-only)", "read", "allow"),
	catalogEntry("browser_console", "Browser & Web", "Read page console output (read-only)", "read", "allow"),
	catalogEntry("browser_network", "Browser & Web", "Read page network activity (read-only)", "read", "allow"),
	catalogEntry("mcp__*", "MCP & Codemode", "MCP server tools (pattern)", "unknown", "ask"),
	catalogEntry("codemode", "MCP & Codemode", "Run a codemode script", "unknown", "ask"),
];

const READ_ONLY_WEB_TOOL_PATTERN = /^(?:web_search|web_fetch|fetch_content|source_check|get_search_content|ollama_web_search|ollama_web_fetch|browser_(?:search|snapshot|extract|screenshot|console|network))$/;

function classifyToolName(name: string): ToolCatalogEntry {
	if (READ_ONLY_WEB_TOOL_PATTERN.test(name)) {
		return catalogEntry(name, "Browser & Web", "Read-only web tool", "read", "allow");
	}
	if (name.startsWith("browser_") || name === "browser") {
		return catalogEntry(name, "Browser & Web", "Browser automation tool", "network", "ask");
	}
	if (name.startsWith("mcp__") || name === "mcp" || name.startsWith("codemode")) {
		return catalogEntry(name, "MCP & Codemode", "MCP / codemode tool", "unknown", "ask");
	}
	if (DELEGATION_TOOLS.has(name) || name.startsWith("swarm")) {
		return catalogEntry(name, "Swarm", "Swarm delegation tool", "read", "allow");
	}
	return catalogEntry(name, "Other", "Tool", "unknown", "ask");
}

export function buildToolCatalog(extraNames?: string[]): ToolCatalogEntry[] {
	const out: ToolCatalogEntry[] = TOOL_RISK_CATALOG.map((entry) => ({ ...entry }));
	const seen = new Set(out.map((entry) => entry.name));
	for (const rawName of extraNames || []) {
		const name = String(rawName || "").trim();
		if (!name || seen.has(name)) continue;
		seen.add(name);
		out.push(classifyToolName(name));
	}
	return out;
}

/* ------------------------------------------------------------------ */
/* Path guards (lexical normalization + realpath/symlink resolution)   */
/* ------------------------------------------------------------------ */

export function normalizePathString(input: string): string {
	let text = String(input ?? "").trim();
	if (!text) return "";
	text = text.replace(/\\/g, "/");
	let prefix = "";
	let drive = "";
	const driveMatch = /^([A-Za-z]:)\//.exec(text);
	if (driveMatch) {
		drive = driveMatch[1];
		text = text.slice(3);
	} else if (text.startsWith("/")) {
		prefix = "/";
	}
	const isAbs = prefix === "/" || Boolean(drive);
	const out: string[] = [];
	for (const part of text.split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (out.length && out[out.length - 1] !== "..") out.pop();
			else if (!isAbs) out.push("..");
			continue;
		}
		out.push(part);
	}
	const joined = out.join("/");
	if (drive) return `${drive}/${joined}`;
	if (prefix === "/") return joined ? `/${joined}` : "/";
	return joined || ".";
}

function resolveAgainstCwd(target: string, cwd: string): string {
	const value = String(target ?? "").trim();
	if (!value) return normalizePathString(cwd);
	if (value === "~" || value.startsWith("~/")) return normalizePathString(value);
	if (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) return normalizePathString(value);
	const base = normalizePathString(cwd || ".");
	if (base === "." || base === "") return normalizePathString(value);
	const joined = base.endsWith("/") ? `${base}${value}` : `${base}/${value}`;
	return normalizePathString(joined);
}

function pathWithin(child: string, root: string): boolean {
	const c = normalizePathString(child);
	const r = normalizePathString(root);
	if (!c || !r) return false;
	const isAbs = c.startsWith("/") || /^[A-Za-z]:\//.test(c) || c === "~" || c.startsWith("~/");
	if (r === "." || r === "") return !isAbs;
	if (c === r) return true;
	const prefix = r.endsWith("/") ? r : `${r}/`;
	return c.startsWith(prefix);
}

function expandTildeForFs(value: string): string {
	if (value === "~" || value.startsWith("~/")) {
		let home = "";
		try {
			home = os.homedir();
		} catch {
			home = "";
		}
		if (home) return value === "~" ? home : path.join(home, value.slice(2));
	}
	return value;
}

function toFsPath(input: string, base?: string): string {
	const raw = String(input ?? "").trim();
	if (!raw) return "";
	const expanded = expandTildeForFs(raw);
	if (path.isAbsolute(expanded) || /^[A-Za-z]:[\\/]/.test(expanded)) return path.normalize(expanded);
	return path.resolve(base || process.cwd(), expanded);
}

/**
 * Resolve the realpath of an existing target or its nearest existing parent,
 * appending any non-existent tail. Returns null on symlink loops, broken
 * symlink targets or unreadable paths (callers fail closed).
 */
function resolveRealPathLoose(input: string, base?: string): string | null {
	const abs = toFsPath(input, base);
	if (!abs) return null;
	let current = abs;
	const tail: string[] = [];
	for (let guard = 0; guard < 128; guard += 1) {
		try {
			lstatSync(current);
		} catch (error: any) {
			const code = error?.code;
			if (code === "ENOENT" || code === "ENOTDIR") {
				const parent = path.dirname(current);
				if (parent === current) return normalizePathString(abs);
				tail.push(path.basename(current));
				current = parent;
				continue;
			}
			return null;
		}
		try {
			const real = realpathSync(current);
			const joined = tail.length ? path.join(real, ...tail.reverse()) : real;
			return normalizePathString(joined);
		} catch {
			return null;
		}
	}
	return null;
}

const SENSITIVE_SEGMENTS = new Set([".ssh", ".gnupg", ".aws", ".kube", ".1password", ".secrets"]);
const SENSITIVE_BASENAMES = new Set([
	".netrc",
	".git-credentials",
	".npmrc",
	".pypirc",
	"id_rsa",
	"id_dsa",
	"id_ecdsa",
	"id_ed25519",
	"id_rsa.pub",
	"id_ed25519.pub",
	"hosts.yml",
]);
const SENSITIVE_ABS_PATHS = new Set([
	"/etc/shadow",
	"/etc/gshadow",
	"/etc/sudoers",
	"/proc/self/environ",
]);

function isSensitivePathLexical(raw: string, agentDir?: string): boolean {
	if (!raw || raw === "." || raw === "/") return false;
	const norm = raw.toLowerCase();

	if (agentDir) {
		const agent = normalizePathString(agentDir);
		if (agent && agent !== "." && agent !== "/" && pathWithin(raw, agent)) {
			// Swarm worktree isolation lives under <agentDir>/swarm/worktrees; agents must be able
			// to read/write inside their isolated worktree while the rest of agentDir stays protected.
			const worktrees = `${agent.replace(/\/+$/, "")}/swarm/worktrees`;
			if (!pathWithin(raw, worktrees)) return true;
		}
	}

	const segments = norm.split("/");
	for (const segment of segments) {
		if (SENSITIVE_SEGMENTS.has(segment)) return true;
	}

	const base = segments[segments.length - 1] || "";
	if (SENSITIVE_BASENAMES.has(base)) return true;
	if (base === ".env" || base.startsWith(".env.") || base.startsWith(".env*") || base === "*.env") {
		if (!/^\.env\.(?:example|sample|template|dist)$/.test(base)) return true;
	}
	if (/\.(?:pem|p12|pfx)$/.test(base)) return true;

	if (SENSITIVE_ABS_PATHS.has(norm)) return true;
	if (norm === "/etc/sudoers.d" || norm.startsWith("/etc/sudoers.d/")) return true;
	if (norm === "/etc/ssh" || norm.startsWith("/etc/ssh/")) return true;
	if (norm === "/proc/self/environ" || /^\/proc\/\d+\/environ$/.test(norm)) return true;
	if (norm.endsWith("/.docker/config.json") || norm === "~/.docker/config.json") return true;
	if (norm.includes("/.config/gh/") || norm === "~/.config/gh" || norm.startsWith("~/.config/gh/")) return true;
	if (/^\/dev\/(?:sd|nvme|hd|vd|xvd|disk|mmcblk|md|loop|mem|kmem|port)/.test(norm)) return true;

	return false;
}

export function isSensitivePath(targetPath: string, agentDir?: string): boolean {
	const raw = normalizePathString(targetPath);
	if (!raw || raw === "." || raw === "/") return false;
	if (isSensitivePathLexical(raw, agentDir)) return true;
	const value = String(targetPath ?? "").trim();
	const pathLike = value === "~" || value.startsWith("~/") || value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
	if (!pathLike) return false;
	const real = resolveRealPathLoose(value);
	if (real === null) return true;
	return isSensitivePathLexical(normalizePathString(real), agentDir);
}

export interface PathAccessResult {
	decision: ToolDecision;
	reason: string;
}

export function checkPathAccess(
	targetPath: string,
	config: PermissionsConfig,
	opts: { cwd: string; write: boolean; agentDir?: string },
): PathAccessResult {
	const cfg = config || DEFAULT_PERMISSIONS;
	const cwd = opts?.cwd || ".";
	const agentDir = opts?.agentDir;
	const resolved = resolveAgainstCwd(targetPath, cwd);
	const direct = normalizePathString(targetPath);
	if (isSensitivePath(resolved, agentDir) || isSensitivePath(direct, agentDir)) {
		return { decision: "deny", reason: "Sensitive path is protected" };
	}
	const fsTarget = toFsPath(targetPath, cwd);
	const realTarget = fsTarget ? resolveRealPathLoose(targetPath, cwd) : null;
	if (fsTarget && realTarget === null) {
		return { decision: "deny", reason: "Path could not be resolved safely (symlink loop, broken link or unreadable target)" };
	}
	const realNorm = realTarget ? normalizePathString(realTarget) : resolved;
	if (isSensitivePathLexical(realNorm, agentDir)) {
		return { decision: "deny", reason: "Sensitive path is protected" };
	}

	const rootInputs: string[] = [cwd];
	for (const extra of cfg.sandbox?.extraWritablePaths || []) {
		const extraPath = String(extra || "").trim();
		if (extraPath) rootInputs.push(extraPath);
	}
	const lexicalRoots = rootInputs.map((root) => resolveAgainstCwd(root, cwd));
	const realRoots = rootInputs.map((root) => resolveRealPathLoose(root, cwd) || normalizePathString(toFsPath(root, cwd)));
	const insideLexical = lexicalRoots.some((root) => pathWithin(resolved, root));
	const insideReal = realRoots.some((root) => pathWithin(realNorm, root));
	if (insideLexical && !insideReal) {
		return { decision: "deny", reason: "Symlink target escapes the workspace" };
	}

	if (!opts?.write) return { decision: "allow", reason: "Read access allowed" };

	if (fsTarget) {
		try {
			const info = lstatSync(fsTarget);
			if (info.isSymbolicLink()) {
				return { decision: "deny", reason: "Refusing to write through a symlink" };
			}
		} catch {
			// Target does not exist yet; parent symlink resolution was checked above.
		}
	}

	const sandboxMode = cfg.sandbox?.mode || "off";
	if (sandboxMode === "read-only") {
		return { decision: "deny", reason: "Writes are blocked in read-only sandbox mode" };
	}
	if (insideReal) return { decision: "allow", reason: "Write inside workspace" };

	if (sandboxMode === "workspace-write") {
		if (cfg.mode === "never-ask") return { decision: "deny", reason: "Write outside workspace is blocked" };
		return { decision: "ask", reason: "Write outside workspace requires approval" };
	}
	if (cfg.mode === "never-ask") return { decision: "allow", reason: "Default allow (never-ask mode)" };
	return { decision: "ask", reason: "Write outside workspace requires approval" };
}

/* ------------------------------------------------------------------ */
/* Bash command parsing / evaluation                                   */
/* ------------------------------------------------------------------ */

export interface ParsedBashCommand {
	segments: string[];
	error?: string;
}

function extractNestedCommand(command: string, start: number, openChar: string, closeChar: string): { inner: string; end: number } | null {
	let depth = 0;
	let quote: string | null = null;
	for (let i = start; i < command.length; i += 1) {
		const ch = command[i];
		if (quote) {
			if (ch === "\\" && quote === '"' && i + 1 < command.length) {
				i += 1;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "\\" && i + 1 < command.length) {
			i += 1;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === openChar) depth += 1;
		else if (ch === closeChar) {
			depth -= 1;
			if (depth === 0) {
				return { inner: command.slice(start + 1, i), end: i };
			}
		}
	}
	return null;
}

interface ShellWord {
	raw: string;
	value: string;
	start: number;
	end: number;
}

function tokenizeShellWords(segment: string): ShellWord[] {
	const tokens: ShellWord[] = [];
	let i = 0;
	while (i < segment.length) {
		while (i < segment.length && /\s/.test(segment[i])) i += 1;
		if (i >= segment.length) break;
		const start = i;
		let raw = "";
		let value = "";
		let quote: string | null = null;
		while (i < segment.length) {
			const ch = segment[i];
			if (quote) {
				if (ch === quote) {
					quote = null;
					raw += ch;
					i += 1;
					continue;
				}
				if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
					raw += ch + segment[i + 1];
					value += segment[i + 1];
					i += 2;
					continue;
				}
				raw += ch;
				value += ch;
				i += 1;
				continue;
			}
			if (/\s/.test(ch)) break;
			if (ch === "'" || ch === '"') {
				quote = ch;
				raw += ch;
				i += 1;
				continue;
			}
			if (ch === "\\" && i + 1 < segment.length) {
				raw += ch + segment[i + 1];
				value += segment[i + 1];
				i += 2;
				continue;
			}
			raw += ch;
			value += ch;
			i += 1;
		}
		tokens.push({ raw, value, start, end: i });
	}
	return tokens;
}

/** Extract commands passed to find -exec/-execdir/-ok/-okdir so they can be policed too. */
function extractFindExecCommands(segment: string): string[] {
	const tokens = tokenizeShellWords(segment);
	const out: string[] = [];
	for (let idx = 0; idx < tokens.length; idx += 1) {
		const value = tokens[idx].value;
		if (value !== "-exec" && value !== "-execdir" && value !== "-ok" && value !== "-okdir") continue;
		const cmdStart = idx + 1 < tokens.length ? tokens[idx + 1].start : segment.length;
		let terminatorIdx = -1;
		for (let j = idx + 1; j < tokens.length; j += 1) {
			if (tokens[j].value === ";" || tokens[j].value === "+") {
				terminatorIdx = j;
				break;
			}
		}
		const cmdEnd = terminatorIdx >= 0 ? tokens[terminatorIdx].start : segment.length;
		const inner = segment.slice(cmdStart, cmdEnd).trim();
		if (inner) out.push(inner);
		idx = terminatorIdx >= 0 ? terminatorIdx : tokens.length - 1;
	}
	return out;
}

function findSensitiveArgument(segment: string): string | null {
	for (const token of tokenizeShellWords(segment)) {
		const candidates: string[] = [];
		const value = token.value;
		if (!value) continue;
		if (value.includes("`")) continue;
		if (value.startsWith("-")) {
			const eq = value.indexOf("=");
			if (eq > 0) candidates.push(value.slice(eq + 1));
		} else {
			candidates.push(value);
			const eq = value.indexOf("=");
			if (eq > 0) candidates.push(value.slice(eq + 1));
		}
		for (const candidate of candidates) {
			if (!candidate || candidate.startsWith("$(") || candidate === "." || candidate === "..") continue;
			if (isSensitivePath(candidate)) return candidate;
		}
	}
	return null;
}

function splitBashSegments(command: string, depth = 0): ParsedBashCommand {
	if (depth > 6) return { segments: [], error: "Command nesting is too deep" };
	const segments: string[] = [];
	let current = "";
	let quote: string | null = null;
	let error: string | undefined;
	const nested: string[] = [];

	const flush = () => {
		const text = current.trim();
		if (text) segments.push(text);
		current = "";
	};

	for (let i = 0; i < command.length; i += 1) {
		const ch = command[i];
		if (quote) {
			if (ch === "\\" && quote === '"' && i + 1 < command.length) {
				current += ch + command[i + 1];
				i += 1;
				continue;
			}
			if (quote === '"' && ch === "$" && command[i + 1] === "(") {
				const found = extractNestedCommand(command, i + 1, "(", ")");
				if (!found) {
					error = "Unterminated command substitution";
					break;
				}
				current += command.slice(i, found.end + 1);
				if (found.inner.trim()) nested.push(found.inner);
				i = found.end;
				continue;
			}
			if (quote === '"' && ch === "`") {
				let end = -1;
				for (let j = i + 1; j < command.length; j += 1) {
					if (command[j] === "\\" && j + 1 < command.length) {
						j += 1;
						continue;
					}
					if (command[j] === "`") {
						end = j;
						break;
					}
				}
				if (end < 0) {
					error = "Unterminated backtick command substitution";
					break;
				}
				current += command.slice(i, end + 1);
				const inner = command.slice(i + 1, end);
				if (inner.trim()) nested.push(inner);
				i = end;
				continue;
			}
			current += ch;
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "\\" && i + 1 < command.length) {
			current += ch + command[i + 1];
			i += 1;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			current += ch;
			continue;
		}
		if (ch === "$" && command[i + 1] === "(") {
			const found = extractNestedCommand(command, i + 1, "(", ")");
			if (!found) {
				error = "Unterminated command substitution";
				break;
			}
			const raw = command.slice(i, found.end + 1);
			current += raw;
			if (found.inner.trim()) nested.push(found.inner);
			i = found.end;
			continue;
		}
		if (ch === "`") {
			let end = -1;
			for (let j = i + 1; j < command.length; j += 1) {
				if (command[j] === "\\" && j + 1 < command.length) {
					j += 1;
					continue;
				}
				if (command[j] === "`") {
					end = j;
					break;
				}
			}
			if (end < 0) {
				error = "Unterminated backtick command substitution";
				break;
			}
			const inner = command.slice(i + 1, end);
			current += command.slice(i, end + 1);
			if (inner.trim()) nested.push(inner);
			i = end;
			continue;
		}
		if (ch === "(") {
			const found = extractNestedCommand(command, i, "(", ")");
			if (!found) {
				error = "Unterminated subshell";
				break;
			}
			if (found.inner.trim()) nested.push(found.inner);
			if (current.trim()) current += command.slice(i, found.end + 1);
			i = found.end;
			continue;
		}
		if (ch === ")" && !quote) {
			error = "Unexpected closing parenthesis";
			break;
		}
		if (ch === "\n" || ch === "\r") {
			flush();
			continue;
		}
		if (ch === ";") {
			flush();
			continue;
		}
		if (ch === "|") {
			if (command[i - 1] === ">") {
				// Clobber redirect operator `>|` stays inside the segment.
				current += ch;
				continue;
			}
			flush();
			if (command[i + 1] === "|") i += 1;
			continue;
		}
		if (ch === "&") {
			const prev = command[i - 1] || "";
			const next = command[i + 1] || "";
			// Keep shell redirect operators inside the segment: `2>&1`, `>&2`,
			// `<&0`, `&>file`, `&>>file`; a plain `&` or `&&` still separates.
			if (prev === ">" || prev === "<") {
				current += ch;
				continue;
			}
			if (next === ">") {
				current += ch;
				continue;
			}
			if (command[i + 1] === "&") {
				flush();
				i += 1;
				continue;
			}
			// Single `&` backgrounds the preceding command; treat as separator.
			flush();
			continue;
		}
		current += ch;
	}
	if (quote) error = error || "Unterminated quote";
	if (!error) flush();
	if (error) return { segments, error };

	for (const inner of nested) {
		const sub = splitBashSegments(inner, depth + 1);
		if (sub.error) return { segments, error: sub.error };
		for (const seg of sub.segments) segments.push(seg);
	}
	for (const seg of [...segments]) {
		for (const inner of extractFindExecCommands(seg)) {
			const sub = splitBashSegments(inner, depth + 1);
			if (sub.error) return { segments, error: sub.error };
			for (const innerSeg of sub.segments) segments.push(innerSeg);
		}
	}
	return { segments };
}

interface RedirectExtraction {
	cleaned: string;
	targets: string[];
	error?: string;
}

function extractRedirects(segment: string): RedirectExtraction {
	let cleaned = "";
	const targets: string[] = [];
	let quote: string | null = null;
	const stripTrailingFd = () => {
		const match = cleaned.match(/(^|\s)\d+$/);
		if (match) cleaned = cleaned.slice(0, cleaned.length - match[0].length + match[1].length);
	};
	const readTarget = (start: number): { target: string; next: number; error?: string } => {
		let j = start;
		while (j < segment.length && /\s/.test(segment[j])) j += 1;
		if (j >= segment.length) return { target: "", next: j, error: "missing" };
		let target = "";
		const tQuote = segment[j] === "'" || segment[j] === '"' ? segment[j] : null;
		if (tQuote) {
			j += 1;
			while (j < segment.length && segment[j] !== tQuote) {
				target += segment[j];
				j += 1;
			}
			if (j >= segment.length) return { target, next: j, error: "unterminated" };
			j += 1;
		} else {
			while (j < segment.length && !/\s/.test(segment[j]) && segment[j] !== ";" && segment[j] !== "|" && segment[j] !== "&" && segment[j] !== ">" && segment[j] !== "<") {
				target += segment[j];
				j += 1;
			}
		}
		if (!target) return { target: "", next: j, error: "empty" };
		return { target, next: j };
	};
	for (let i = 0; i < segment.length; i += 1) {
		const ch = segment[i];
		if (quote) {
			cleaned += ch;
			if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
				cleaned += segment[i + 1];
				i += 1;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			cleaned += ch;
			continue;
		}
		if (ch === "&" && segment[i + 1] === ">") {
			let op = "&>";
			let j = i + 2;
			if (segment[j] === ">") {
				op = "&>>";
				j += 1;
			}
			const read = readTarget(j);
			if (read.error === "unterminated") return { cleaned: cleaned.trim(), targets, error: "Unterminated redirect target" };
			if (read.error || !read.target) return { cleaned: cleaned.trim(), targets, error: `Missing redirect target after ${op}` };
			targets.push(read.target);
			cleaned += " ";
			i = read.next - 1;
			continue;
		}
		if (ch === ">" || ch === "<") {
			let op = ch;
			let j = i + 1;
			while (j < segment.length && (segment[j] === ">" || segment[j] === "<" || segment[j] === "&" || segment[j] === "|")) {
				op += segment[j];
				j += 1;
			}
			// Strip a leading fd digit already appended to cleaned (e.g. 2>).
			if (ch === ">" || ch === "<") stripTrailingFd();
			const read = readTarget(j);
			if (read.error === "unterminated") return { cleaned: cleaned.trim(), targets, error: "Unterminated redirect target" };
			if (read.error || !read.target) return { cleaned: cleaned.trim(), targets, error: `Missing redirect target after ${op}` };
			const fdDup = (op === ">&" || op === "<&") && /^(?:\d+|-)$/.test(read.target);
			const hereDoc = op.startsWith("<<");
			if (!fdDup && !hereDoc) targets.push(read.target);
			cleaned += " ";
			i = read.next - 1;
			continue;
		}
		cleaned += ch;
	}
	return { cleaned: cleaned.trim(), targets };
}

const BUILTIN_DANGER_RULES: BashPresetRule[] =
	BUILTIN_PRESETS.find((preset) => preset.id === "dangerous-deny")?.rules.map(cloneRule) || [];

function evaluateSegment(
	rawSegment: string,
	config: PermissionsConfig,
	matchedPresetIds: Set<string>,
): PermissionTestSegment {
	const raw = rawSegment.trim();
	if (!raw) return { command: rawSegment, decision: "ask", rule: "empty", note: "Empty command segment" };
	const redirectInfo = extractRedirects(raw);
	if (redirectInfo.error) {
		if (config?.mode === "never-ask") {
			return { command: raw, decision: "deny", rule: "parse:redirect", note: `${redirectInfo.error} (never-ask mode denies malformed commands safely)` };
		}
		return { command: raw, decision: "ask", rule: "parse:redirect", note: redirectInfo.error };
	}
	const cleaned = redirectInfo.cleaned || raw;
	const commandForMatch = cleaned;

	for (const target of redirectInfo.targets) {
		if (isSensitivePath(target)) {
			return {
				command: raw,
				decision: "deny",
				rule: "redirect:sensitive-path",
				note: `Redirect to sensitive path: ${target}`,
			};
		}
	}
	const sensitiveArg = findSensitiveArgument(cleaned);
	if (sensitiveArg) {
		return {
			command: raw,
			decision: "deny",
			rule: "arg:sensitive-path",
			note: `Sensitive path is protected: ${sensitiveArg}`,
		};
	}

	let denyRule: { rule: BashPresetRule; presetId?: string } | null = null;
	let askRule: { rule: BashPresetRule; presetId?: string } | null = null;
	let allowRule: { rule: BashPresetRule; presetId?: string } | null = null;
	const active = new Set(config?.bash?.activePresetIds || []);
	for (const preset of config?.bash?.presets || []) {
		if (!active.has(preset.id)) continue;
		for (const rule of preset.rules || []) {
			if (!ruleMatchesCommand(rule, commandForMatch)) continue;
			matchedPresetIds.add(preset.id);
			if (rule.decision === "deny" && !denyRule) denyRule = { rule, presetId: preset.id };
			else if (rule.decision === "ask" && !askRule) askRule = { rule, presetId: preset.id };
			else if (rule.decision === "allow" && !allowRule) allowRule = { rule, presetId: preset.id };
		}
	}
	for (const rule of config?.bash?.customRules || []) {
		if (!ruleMatchesCommand(rule, commandForMatch)) continue;
		if (rule.decision === "deny" && !denyRule) denyRule = { rule };
		else if (rule.decision === "ask" && !askRule) askRule = { rule };
		else if (rule.decision === "allow" && !allowRule) allowRule = { rule };
	}

	if (denyRule) {
		return {
			command: raw,
			decision: "deny",
			rule: `${denyRule.rule.id}`,
			note: denyRule.rule.note || "Denied by rule",
		};
	}

	// Builtin danger floor is evaluated per segment BEFORE any allow rule so a
	// custom allow can never whitelist sudo/rm-root/pipe-to-shell, even when
	// dangerous-deny is deactivated.
	for (const rule of BUILTIN_DANGER_RULES) {
		if (ruleMatchesCommand(rule, commandForMatch)) {
			return {
				command: raw,
				decision: "deny",
				rule: `builtin:${rule.id}`,
				note: rule.note || "Dangerous command",
			};
		}
	}

	if (askRule) {
		return {
			command: raw,
			decision: "ask",
			rule: askRule.rule.id,
			note: askRule.rule.note || "Approval required by rule",
		};
	}
	if (allowRule) {
		return {
			command: raw,
			decision: "allow",
			rule: allowRule.rule.id,
			note: allowRule.rule.note || "Allowed by rule",
		};
	}

	if (config?.mode === "never-ask") {
		return { command: raw, decision: "allow", rule: "mode:never-ask", note: "Default allow (never-ask mode)" };
	}

	if (config?.mode === "smart") {
		if (/^\s*find\b/.test(commandForMatch) && /(?:^|\s)-(?:exec|execdir|ok|okdir|delete)(?:\s|$)/.test(commandForMatch)) {
			return {
				command: raw,
				decision: "ask",
				rule: "smart:find-exec",
				note: "find with -exec/-execdir/-ok/-delete requires approval",
			};
		}
		for (const rule of SMART_SAFE_COMMANDS) {
			const re = compileRegex(rule.match);
			if (re && re.test(commandForMatch)) {
				return { command: raw, decision: "allow", rule: rule.id, note: rule.note };
			}
		}
	}

	return {
		command: raw,
		decision: "ask",
		rule: config?.mode === "smart" ? "mode:smart" : "mode:always-ask",
		note: "Command requires approval",
	};
}

export function evaluateBashCommand(command: string, config: PermissionsConfig): PermissionTestResult {
	const cfg = config || DEFAULT_PERMISSIONS;
	const text = String(command ?? "").trim();
	const parsed = splitBashSegments(text);
	const matchedPresetIds = new Set<string>();

	if (parsed.error) {
		if (cfg.mode === "never-ask") {
			return {
				decision: "deny",
				reason: `Command could not be parsed safely and is denied in never-ask mode: ${parsed.error}`,
				segments: [],
				matchedPresetIds: [],
			};
		}
		return {
			decision: "ask",
			reason: `Command could not be parsed safely: ${parsed.error}`,
			segments: [],
			matchedPresetIds: [],
		};
	}
	if (parsed.segments.length === 0) {
		if (cfg.mode === "never-ask") {
			return { decision: "allow", reason: "Empty command allowed (never-ask mode)", segments: [], matchedPresetIds: [] };
		}
		return {
			decision: "ask",
			reason: "Empty command requires approval",
			segments: [],
			matchedPresetIds: [],
		};
	}

	const segments = parsed.segments.map((segment) => evaluateSegment(segment, cfg, matchedPresetIds));

	// Pipe-based dangers (curl ... | sh) only exist across segments, so check the
	// full command text when no individual segment already denied.
	if (!segments.some((segment) => segment.decision === "deny")) {
		for (const rule of BUILTIN_DANGER_RULES) {
			if (ruleMatchesCommand(rule, text)) {
				for (const preset of cfg.bash?.presets || []) {
					if (!(cfg.bash?.activePresetIds || []).includes(preset.id)) continue;
					if ((preset.rules || []).some((item) => item.id === rule.id && item.match === rule.match)) {
						matchedPresetIds.add(preset.id);
					}
				}
				segments.push({
					command: text,
					decision: "deny",
					rule: `builtin:${rule.id}`,
					note: rule.note || "Dangerous command",
				});
				break;
			}
		}
	}
	const orderedPresetIds = (cfg.bash?.activePresetIds || []).filter((id) => matchedPresetIds.has(id));

	const denied = segments.find((segment) => segment.decision === "deny");
	if (denied) {
		return {
			decision: "deny",
			reason: `Denied segment "${denied.command}": ${denied.note || denied.rule || "dangerous command"}`,
			segments,
			matchedPresetIds: orderedPresetIds,
		};
	}
	const asked = segments.find((segment) => segment.decision === "ask");
	if (asked) {
		if (cfg.mode === "never-ask") {
			return {
				decision: "allow",
				reason: `Allowed in never-ask mode (${asked.note || asked.rule || "policy ask fallback"})`,
				segments,
				matchedPresetIds: orderedPresetIds,
			};
		}
		return {
			decision: "ask",
			reason: `Segment "${asked.command}" requires approval: ${asked.note || asked.rule || "unknown command"}`,
			segments,
			matchedPresetIds: orderedPresetIds,
		};
	}
	return {
		decision: "allow",
		reason: "All command segments are allowed",
		segments,
		matchedPresetIds: orderedPresetIds,
	};
}

/* ------------------------------------------------------------------ */
/* Tool resolution                                                     */
/* ------------------------------------------------------------------ */

function isMutatingToolName(name: string, entry: ToolCatalogEntry): boolean {
	return entry.risk !== "read";
}

export function resolveToolDecision(
	toolName: string,
	config: PermissionsConfig,
	opts?: {
		phase?: "ask" | "plan" | "build";
		delegation?: "sole" | "swarm" | "unavailable";
		cwd?: string;
		input?: Record<string, unknown>;
	},
): { decision: ToolDecision; rule?: PermissionRuleRef; reason: string } {
	const cfg = config || DEFAULT_PERMISSIONS;
	const name = String(toolName || "").trim();
	const catalog = TOOL_RISK_CATALOG.find((entry) => entry.name === name) || classifyToolName(name);
	const phase = opts?.phase;
	const delegation = opts?.delegation;

	// Hard guards come before explicit allows.
	if (phase === "ask" || phase === "plan") {
		// Delegation tools are not auto-denied here: Ask/Plan Swarm delegation is
		// validated by the swarm extension preflight and electron/swarm.ts (only
		// read-only researcher/reviewer tasks are accepted). Mutating tools stay
		// hard-denied in Ask/Plan.
		if (!DELEGATION_TOOLS.has(name) && isMutatingToolName(name, catalog)) {
			return {
				decision: "deny",
				rule: { kind: "mode", decision: "deny", pattern: phase },
				reason: `Tool "${name}" is blocked in ${phase} mode (read-only)`,
			};
		}
		if (BROWSER_NAVIGATION_TOOLS.has(name)) {
			return {
				decision: "deny",
				rule: { kind: "mode", decision: "deny", pattern: phase },
				reason: `Tool "${name}" opens or navigates the browser and is blocked in ${phase} mode (read-only research allows read-only browser tools only)`,
			};
		}
		if (name === "memory" && isMutatingMemoryAction(opts?.input)) {
			return {
				decision: "deny",
				rule: { kind: "mode", decision: "deny", pattern: phase },
				reason: `Memory action "${memoryAction(opts?.input)}" is blocked in ${phase} mode (read-only; list/get/search/read only)`,
			};
		}
	}
	if (DELEGATION_TOOLS.has(name)) {
		if (delegation === "unavailable") {
			return {
				decision: "deny",
				rule: { kind: "mode", decision: "deny", pattern: "delegation:unavailable" },
				reason: `Tool "${name}" is unavailable while delegation is off`,
			};
		}
		if (delegation === "sole") {
			return {
				decision: "deny",
				rule: { kind: "mode", decision: "deny", pattern: "delegation:sole" },
				reason: `Tool "${name}" is disabled in Sole Agent mode`,
			};
		}
		if ((phase === "ask" || phase === "plan") && delegation !== "swarm") {
			return {
				decision: "deny",
				rule: { kind: "mode", decision: "deny", pattern: "delegation:required" },
				reason: `Tool "${name}" requires Swarm delegation in ${phase} mode`,
			};
		}
	}

	const explicit = matchToolRules(name, cfg.tools || {});
	if (explicit?.decision === "deny") {
		return {
			decision: "deny",
			rule: { kind: "tool", pattern: explicit.pattern, decision: "deny" },
			reason: `Tool "${name}" is denied by rule "${explicit.pattern}"`,
		};
	}

	// Sandbox guard: read-only sandbox forbids mutating file tools even when allowed.
	if (cfg.sandbox?.mode === "read-only" && (WRITE_TOOLS.has(name) || catalog.risk === "write")) {
		if (name !== "background_process") {
			return {
				decision: "deny",
				rule: { kind: "sandbox", decision: "deny", pattern: "read-only" },
				reason: `Tool "${name}" writes files and is blocked in read-only sandbox mode`,
			};
		}
	}

	if (explicit?.decision === "ask" && cfg.mode !== "never-ask") {
		return {
			decision: "ask",
			rule: { kind: "tool", pattern: explicit.pattern, decision: "ask" },
			reason: `Tool "${name}" requires approval by rule "${explicit.pattern}"`,
		};
	}

	if (explicit?.decision === "allow") {
		return {
			decision: "allow",
			rule: { kind: "tool", pattern: explicit.pattern, decision: "allow" },
			reason: `Tool "${name}" is allowed by rule "${explicit.pattern}"`,
		};
	}

	if (cfg.mode === "never-ask") {
		return {
			decision: "allow",
			rule: { kind: "mode", pattern: "never-ask", decision: "allow" },
			reason: "Default allow (never-ask mode)",
		};
	}
	if (cfg.mode === "always-ask") {
		return {
			decision: "ask",
			rule: { kind: "mode", pattern: "always-ask", decision: "ask" },
			reason: "Tool requires approval (always-ask mode)",
		};
	}

	// smart mode
	const decision = catalog.defaultDecision;
	return {
		decision,
		rule: { kind: "mode", pattern: "smart", decision },
		reason:
			decision === "allow"
				? `Auto-allowed by smart mode (${catalog.risk} tool)`
				: decision === "deny"
					? `Denied by smart mode (${catalog.risk} tool)`
					: `Tool "${name}" requires approval in smart mode`,
	};
}
