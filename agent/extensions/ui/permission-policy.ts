/**
 * Permissions policy core for Pi Nook.
 *
 * Only Node built-ins (node:fs/node:os/node:path) for realpath-aware path
 * guards; no Electron imports. Usable from bundled Pi extensions and from the
 * Electron main process (esbuild / jiti). All state is passed in explicitly.
 */
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DELEGATION_TOOLS, SHELL_EXECUTABLES } from "./tool-policy.ts";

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
	/** Absolute resolved backend executable (safe argv[0]); never a bare PATH name. */
	executable?: string;
}

const VALID_DECISIONS: ToolDecision[] = ["allow", "ask", "deny"];
const VALID_MODES: PermissionMode[] = ["always-ask", "smart", "never-ask"];
const VALID_SANDBOX_MODES: SandboxMode[] = ["off", "read-only", "workspace-write"];
const VALID_SANDBOX_NETWORKS: SandboxNetwork[] = ["off", "on"];

const WRITE_TOOLS = new Set(["edit", "write", "background_process"]);
const FILE_READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
const FILE_WRITE_TOOLS = new Set(["write", "edit", "apply_patch", "multi_edit", "notebook_edit"]);
/**
 * Complete config-root entry list shared by the path guard, bwrap/sandbox-exec
 * masks and the processes fallback. Keep in sync with electron/* store paths.
 */
export const CONFIG_ROOT_PROTECTED_CHILDREN = new Set([
	".plugins.lock",
	"access-vault",
	"agent",
	"auth.json",
	"captures",
	"checkpoints",
	"focus-sessions.json",
	"ide",
	"inbox",
	"inbox.json",
	"local-api.json",
	"locales",
	"memory",
	"models-store.json",
	"models.json",
	"nook-presets.json",
	"permissions.json",
	"plugin-runtime",
	"plugins",
	"plugins.json",
	"prefs.json",
	"profiles",
	"profiles.json",
	"remote",
	"router.json",
	"routines",
	"routines-history.jsonl",
	"routines.json",
	"sessions",
	"settings.json",
	"stt",
	"themes.json",
	"updates",
	"usage-ledger.json",
	"vault",
	"web-search.json",
]);

export function isProtectedConfigRootChild(name: string): boolean {
	const value = String(name || "").trim().toLowerCase();
	if (!value) return false;
	if (CONFIG_ROOT_PROTECTED_CHILDREN.has(value)) return true;
	return /^router-[a-z0-9._-]+\.json$/.test(value);
}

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
	const explicit = process.env.PI_NOOK_CONFIG_DIR?.trim();
	if (explicit) return normalizePathString(path.resolve(explicit));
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
	const xdg = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
	return normalizePathString(path.join(path.resolve(xdg), "pi-nook"));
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
	catalogEntry("attach_file", "Files & Shell", "Attach a workspace file to the assistant reply", "read", "allow"),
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
	if (DELEGATION_TOOLS.has(name)) {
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
	"local-api.json",
]);
const SENSITIVE_ABS_PATHS = new Set([
	"/etc/shadow",
	"/etc/gshadow",
	"/etc/sudoers",
	"/proc/self/environ",
]);

export interface SensitivePathOptions {
	agentDir?: string;
	configRoot?: string;
	cwd?: string;
	/** Explicit config-root children allowed when workspace == configRoot. */
	allowedConfigRootChildren?: string[];
}

function normalizeSensitiveOptions(
	agentDirOrOptions?: string | SensitivePathOptions,
	configRoot?: string,
	cwd?: string,
): SensitivePathOptions {
	if (agentDirOrOptions && typeof agentDirOrOptions === "object") return agentDirOrOptions;
	return { agentDir: typeof agentDirOrOptions === "string" ? agentDirOrOptions : undefined, configRoot, cwd };
}

export function hasGlobMagic(value: string): boolean {
	return /[*?\[\]]/.test(String(value || ""));
}

const MAX_BRACE_EXPANSIONS = 64;
const MAX_BRACE_DEPTH = 6;

function findBraceGroupEnd(text: string, start: number): number {
	let depth = 0;
	const limit = Math.min(text.length, start + 2048);
	for (let i = start; i < limit; i += 1) {
		const ch = text[i];
		if (ch === "{") depth += 1;
		else if (ch === "}") {
			depth -= 1;
			if (depth === 0) return i;
		}
	}
	return -1;
}

function splitBraceAlternatives(inner: string): string[] | null {
	const parts: string[] = [];
	let depth = 0;
	let current = "";
	for (let i = 0; i < inner.length; i += 1) {
		const ch = inner[i];
		if (ch === "{") depth += 1;
		else if (ch === "}") depth = Math.max(0, depth - 1);
		if (ch === "," && depth === 0) {
			parts.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	if (parts.length === 0) return null;
	parts.push(current);
	return parts;
}

function expandBraceSequence(inner: string): string[] | null {
	const charRange = /^([A-Za-z0-9])\.\.([A-Za-z0-9])(?:\.\.(-?\d+))?$/.exec(inner);
	if (charRange) {
		const start = charRange[1].charCodeAt(0);
		const end = charRange[2].charCodeAt(0);
		const step = charRange[3] ? Math.max(1, Math.abs(Number.parseInt(charRange[3], 10)) || 1) : 1;
		const out: string[] = [];
		const forward = start <= end;
		for (let code = start; forward ? code <= end : code >= end; code += forward ? step : -step) {
			out.push(String.fromCharCode(code));
			if (out.length > MAX_BRACE_EXPANSIONS) return null;
		}
		return out.length > 0 ? out : null;
	}
	const numericRange = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(inner);
	if (numericRange) {
		const start = Number.parseInt(numericRange[1], 10);
		const end = Number.parseInt(numericRange[2], 10);
		const step = numericRange[3] ? Math.max(1, Math.abs(Number.parseInt(numericRange[3], 10)) || 1) : 1;
		const out: string[] = [];
		const forward = start <= end;
		for (let value = start; forward ? value <= end : value >= end; value += forward ? step : -step) {
			out.push(String(value));
			if (out.length > MAX_BRACE_EXPANSIONS) return null;
		}
		return out.length > 0 ? out : null;
	}
	return null;
}

function braceAlternatives(inner: string): string[] | null {
	return splitBraceAlternatives(inner) ?? expandBraceSequence(inner);
}

interface BraceExpansion {
	values: string[];
	truncated: boolean;
	hasExpansion: boolean;
}

function expandBraceValues(input: string, limit = MAX_BRACE_EXPANSIONS, depth = 0): BraceExpansion {
	const text = String(input || "");
	if (!text.includes("{")) return { values: [text], truncated: false, hasExpansion: false };
	if (depth > MAX_BRACE_DEPTH) return { values: [text], truncated: true, hasExpansion: true };
	const open = text.indexOf("{");
	const close = findBraceGroupEnd(text, open);
	if (close < 0) return { values: [text], truncated: false, hasExpansion: false };
	const inner = text.slice(open + 1, close);
	const rawAlternatives = braceAlternatives(inner);
	if (!rawAlternatives) {
		const prefix = text.slice(0, close + 1);
		const rest = expandBraceValues(text.slice(close + 1), limit, depth + 1);
		return {
			values: rest.values.map((value) => prefix + value),
			truncated: rest.truncated,
			hasExpansion: rest.hasExpansion,
		};
	}
	const prefix = text.slice(0, open);
	const suffix = text.slice(close + 1);
	const alternatives =
		rawAlternatives.length > MAX_BRACE_EXPANSIONS ? rawAlternatives.slice(0, MAX_BRACE_EXPANSIONS) : rawAlternatives;
	const suffixExpansion = expandBraceValues(suffix, limit, depth + 1);
	const values: string[] = [];
	const seen = new Set<string>();
	let truncated = suffixExpansion.truncated || rawAlternatives.length > MAX_BRACE_EXPANSIONS;
	outer: for (const alternative of alternatives) {
		const altExpansion = expandBraceValues(alternative, limit, depth + 1);
		if (altExpansion.truncated) truncated = true;
		for (const altValue of altExpansion.values) {
			for (const suffixValue of suffixExpansion.values) {
				const candidate = prefix + altValue + suffixValue;
				if (seen.has(candidate)) continue;
				if (values.length >= limit) {
					truncated = true;
					break outer;
				}
				seen.add(candidate);
				values.push(candidate);
			}
		}
	}
	if (values.length === 0) values.push(text);
	return { values, truncated, hasExpansion: true };
}

/** True when the value contains a shell brace group that actually expands. */
export function hasBraceExpansion(value: string): boolean {
	return expandBraceValues(value, MAX_BRACE_EXPANSIONS, 0).hasExpansion;
}

function isPureWildcardSegment(segment: string): boolean {
	return /^[*?]+$/.test(segment);
}

/** Convert a single shell-glob segment (`*`, `?`, `[abc]`) into an anchored regex. */
function globSegmentToRegExp(pattern: string): RegExp | null {
	const text = String(pattern || "");
	if (!text) return null;
	let out = "^";
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (ch === "*") {
			out += ".*";
		} else if (ch === "?") {
			out += ".";
		} else if (ch === "[") {
			const end = text.indexOf("]", i + 1);
			if (end < 0) {
				out += "\\[";
				continue;
			}
			let cls = text.slice(i + 1, end);
			if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
			cls = cls.replace(/\\/g, "\\\\").replace(/[.*+?^${}()|]/g, "\\$&");
			out += `[${cls}]`;
			i = end;
		} else {
			out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}
	}
	out += "$";
	try {
		return new RegExp(out, "i");
	} catch {
		return null;
	}
}

const SENSITIVE_GLOB_BASENAME_CANDIDATES = [
	".env",
	".env.local",
	".env.production",
	".env.development",
	"cert.pem",
	"key.p12",
	"cert.pfx",
	"id_rsa.pub",
	"id_ed25519.pub",
	...SENSITIVE_BASENAMES,
];

function globSegmentCouldMatchSensitive(segment: string, includeDotless: boolean): boolean {
	const value = String(segment || "").toLowerCase();
	if (!value || !hasGlobMagic(value) || isPureWildcardSegment(value)) return false;
	const re = globSegmentToRegExp(value);
	if (!re) return false;
	const candidates: string[] = [...SENSITIVE_SEGMENTS, ...SENSITIVE_GLOB_BASENAME_CANDIDATES];
	for (const candidate of candidates) {
		if (re.test(candidate)) return true;
		if (includeDotless && candidate.startsWith(".") && re.test(candidate.slice(1))) return true;
	}
	// Pattern ending in a sensitive extension (`*.pem`, `key.???` can match p?m? conservatively
	// only when explicit extension characters/classes are present).
	if (/\.(?:p[e?]m|p1[2?]|pf[x?])$/.test(value)) return true;
	return false;
}

function globPatternCouldMatchSensitive(raw: string): boolean {
	const norm = normalizePathString(raw).toLowerCase();
	if (!hasGlobMagic(norm) && !hasBraceExpansion(norm)) return false;
	const segments = norm.split("/").filter((segment) => segment && segment !== "~" && segment !== "." && segment !== "..");
	if (segments.length === 0) return false;
	for (const segment of segments) {
		if (segment.includes("{")) {
			const brace = expandBraceValues(segment, MAX_BRACE_EXPANSIONS, 0);
			if (brace.hasExpansion) {
				if (brace.truncated) return true;
				for (const expanded of brace.values) {
					if (isSensitiveLiteralPath(expanded, {})) return true;
					if (hasGlobMagic(expanded) && globSegmentCouldMatchSensitive(expanded, true)) return true;
				}
				continue;
			}
		}
		if (hasGlobMagic(segment)) {
			if (globSegmentCouldMatchSensitive(segment, true)) return true;
		} else if (isSensitiveLiteralPath(segment, {})) {
			return true;
		}
	}
	return false;
}

function expandShellGlobMatches(pattern: string, baseDir: string, limit = 200): string[] {
	const expanded = expandTildeForFs(pattern);
	let base = baseDir;
	let rawSegments: string[];
	if (path.isAbsolute(expanded) || /^[A-Za-z]:[\\/]/.test(expanded)) {
		const parsed = path.parse(expanded);
		base = parsed.root;
		rawSegments = expanded.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
	} else {
		rawSegments = expanded.split(/[\\/]+/).filter(Boolean);
	}
	let candidates = [base];
	for (const segment of rawSegments) {
		if (candidates.length === 0) break;
		if (segment === "." || !segment) continue;
		if (segment === "..") {
			candidates = candidates.map((candidate) => path.dirname(candidate));
			continue;
		}
		const next: string[] = [];
		if (!hasGlobMagic(segment)) {
			for (const candidate of candidates) next.push(path.join(candidate, segment));
		} else {
			const re = globSegmentToRegExp(segment);
			if (!re) {
				candidates = [];
				break;
			}
			const allowDot = segment.startsWith(".");
			for (const candidate of candidates) {
				let entries: string[] = [];
				try {
					entries = readdirSync(candidate);
				} catch {
					continue;
				}
				for (const name of entries) {
					if (name.startsWith(".") && !allowDot) continue;
					if (!re.test(name)) continue;
					next.push(path.join(candidate, name));
					if (next.length >= limit) return next;
				}
			}
		}
		candidates = next;
	}
	return candidates.slice(0, limit);
}

function isSensitiveLiteralPath(raw: string, opts?: SensitivePathOptions): boolean {
	if (!raw || raw === "." || raw === "/") return false;
	const norm = raw.toLowerCase();
	const agentDir = opts?.agentDir;
	const cwd = opts?.cwd;
	let agentWorktree = false;

	if (agentDir) {
		const agent = normalizePathString(agentDir);
		if (agent && agent !== "." && agent !== "/" && pathWithin(raw, agent)) {
			// Swarm worktree isolation lives under <agentDir>/swarm/worktrees; agents must be able
			// to read/write inside their isolated worktree while the rest of agentDir stays protected.
			const worktrees = `${agent.replace(/\/+$/, "")}/swarm/worktrees`;
			if (!pathWithin(raw, worktrees)) return true;
			agentWorktree = true;
		}
	}

	const configRootInput = opts?.configRoot || derivePiNookConfigRoot(agentDir);
	const configRoot = configRootInput ? normalizePathString(configRootInput) : "";
	if (configRoot && configRoot !== "." && configRoot !== "/" && !agentWorktree && pathWithin(raw, configRoot)) {
		const workspace = cwd ? normalizePathString(cwd) : "";
		let workspaceOverlapAllowed = false;
		if (workspace && workspace !== "." && workspace !== "/" && pathWithin(workspace, configRoot) && pathWithin(raw, workspace)) {
			const normalizedRaw = normalizePathString(raw);
			const rel = normalizedRaw.slice(configRoot.length).replace(/^\/+/, "");
			const first = (rel.split("/")[0] || "").toLowerCase();
			const workspaceIsConfigRoot = workspace === configRoot;
			if (first && !isProtectedConfigRootChild(first)) {
				if (!workspaceIsConfigRoot) {
					workspaceOverlapAllowed = true;
				} else {
					const explicitAllowed = (opts?.allowedConfigRootChildren || [])
						.map((name) => String(name || "").trim().toLowerCase())
						.filter(Boolean);
					workspaceOverlapAllowed = explicitAllowed.includes(first);
				}
			}
		}
		if (!workspaceOverlapAllowed) return true;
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

function fsGlobMatchesSensitive(raw: string, opts?: SensitivePathOptions): boolean {
	try {
		const baseDir = opts?.cwd ? toFsPath(opts.cwd) : process.cwd();
		for (const match of expandShellGlobMatches(raw, baseDir, 200)) {
			if (isSensitiveLiteralPath(normalizePathString(match), opts)) return true;
			const real = resolveRealPathLoose(match);
			if (real !== null && isSensitiveLiteralPath(normalizePathString(real), opts)) return true;
		}
	} catch {
		// Filesystem expansion is best-effort; static glob matching already ran.
	}
	return false;
}

function isSensitivePathLexical(
	raw: string,
	agentDirOrOptions?: string | SensitivePathOptions,
	configRoot?: string,
	cwd?: string,
): boolean {
	const opts = normalizeSensitiveOptions(agentDirOrOptions, configRoot, cwd);
	if (!raw || raw === "." || raw === "/") return false;
	if (isSensitiveLiteralPath(raw, opts)) return true;
	if (raw.includes("{")) {
		const brace = expandBraceValues(raw, MAX_BRACE_EXPANSIONS, 0);
		if (brace.hasExpansion) {
			// Pathological/excessive brace expansions are denied conservatively.
			if (brace.truncated) return true;
			for (const expanded of brace.values) {
				if (isSensitiveLiteralPath(expanded, opts)) return true;
				if (hasGlobMagic(expanded) && (globPatternCouldMatchSensitive(expanded) || fsGlobMatchesSensitive(expanded, opts))) return true;
			}
		}
	}
	if (hasGlobMagic(raw)) {
		if (globPatternCouldMatchSensitive(raw)) return true;
		if (fsGlobMatchesSensitive(raw, opts)) return true;
	}
	return false;
}

export function isSensitivePath(
	targetPath: string,
	agentDirOrOptions?: string | SensitivePathOptions,
	configRoot?: string,
	cwd?: string,
): boolean {
	const opts = normalizeSensitiveOptions(agentDirOrOptions, configRoot, cwd);
	const raw = normalizePathString(targetPath);
	if (!raw || raw === "." || raw === "/") return false;
	if (isSensitivePathLexical(raw, opts)) return true;
	if (hasBraceExpansion(raw)) {
		const brace = expandBraceValues(raw, MAX_BRACE_EXPANSIONS, 0);
		if (!brace.hasExpansion) return false;
		if (brace.truncated) return true;
		for (const expanded of brace.values) {
			if (hasBraceExpansion(expanded)) return true;
			if (isSensitivePath(expanded, opts)) return true;
			if (hasGlobMagic(expanded) && fsGlobMatchesSensitive(expanded, opts)) return true;
		}
		return false;
	}
	if (hasGlobMagic(raw)) return false;
	const value = String(targetPath ?? "").trim();
	const pathLike = value === "~" || value.startsWith("~/") || value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
	if (!pathLike) return false;
	const real = resolveRealPathLoose(value);
	if (real === null) return true;
	return isSensitivePathLexical(normalizePathString(real), opts);
}

export interface PathAccessResult {
	decision: ToolDecision;
	reason: string;
}

export function checkPathAccess(
	targetPath: string,
	config: PermissionsConfig,
	opts: { cwd: string; write: boolean; agentDir?: string; configRoot?: string },
): PathAccessResult {
	const cfg = config || DEFAULT_PERMISSIONS;
	const cwd = opts?.cwd || ".";
	const agentDir = opts?.agentDir;
	const configRoot = opts?.configRoot || derivePiNookConfigRoot(agentDir);
	const guardOpts: SensitivePathOptions = { agentDir, configRoot, cwd };
	const resolved = resolveAgainstCwd(targetPath, cwd);
	const direct = normalizePathString(targetPath);
	if (isSensitivePath(resolved, guardOpts) || isSensitivePath(direct, guardOpts)) {
		return { decision: "deny", reason: "Sensitive path is protected" };
	}
	const fsTarget = toFsPath(targetPath, cwd);
	const realTarget = fsTarget ? resolveRealPathLoose(targetPath, cwd) : null;
	if (fsTarget && realTarget === null) {
		return { decision: "deny", reason: "Path could not be resolved safely (symlink loop, broken link or unreadable target)" };
	}
	const realNorm = realTarget ? normalizePathString(realTarget) : resolved;
	if (isSensitivePathLexical(realNorm, guardOpts)) {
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

const TOOL_PATH_KEYS = ["path", "file_path", "filePath", "dir", "directory", "target"] as const;

function toolPathFromInput(input: Record<string, unknown> | undefined): string {
	if (!input || typeof input !== "object") return "";
	for (const key of TOOL_PATH_KEYS) {
		const value = (input as any)[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

function absolutePathForGuard(value: string, cwd: string): string {
	try {
		return normalizePathString(toFsPath(value, cwd));
	} catch {
		return resolveAgainstCwd(value, cwd);
	}
}

function checkSearchContainment(target: string, cwd: string, guardOpts: SensitivePathOptions): PathAccessResult | null {
	const abs = absolutePathForGuard(target, cwd);
	const configRoot = guardOpts.configRoot ? normalizePathString(guardOpts.configRoot) : "";
	if (configRoot && configRoot !== "." && configRoot !== "/" && pathWithin(configRoot, abs)) {
		return { decision: "deny", reason: "Search path contains the protected Pi Nook config root" };
	}
	const agent = guardOpts.agentDir ? normalizePathString(guardOpts.agentDir) : "";
	if (agent && agent !== "." && agent !== "/" && pathWithin(agent, abs)) {
		return { decision: "deny", reason: "Search path contains the protected agent directory" };
	}
	return null;
}

function staticPrefixBeforeGlob(value: string): string {
	const parts = String(value || "").replace(/\\/g, "/").split("/");
	const kept: string[] = [];
	for (const part of parts) {
		if (hasGlobMagic(part)) break;
		kept.push(part);
	}
	return kept.join("/");
}

function checkSearchGlob(
	toolName: string,
	input: Record<string, unknown> | undefined,
	config: PermissionsConfig,
	cwd: string,
	target: string,
	guardOpts: SensitivePathOptions,
): PathAccessResult | null {
	if (!input || typeof input !== "object") return null;
	if (toolName !== "grep" && toolName !== "find") return null;
	const field = toolName === "grep" ? "glob" : "pattern";
	const rawValue = (input as any)[field];
	if (typeof rawValue !== "string" || !rawValue.trim()) return null;
	const value = rawValue.trim();
	const baseSegment = value.replace(/\\/g, "/").split("/").filter(Boolean).pop() || "";
	if (isPureWildcardSegment(baseSegment)) {
		return { decision: "deny", reason: `Search ${field} is too broad and could match sensitive files` };
	}
	if (globPatternCouldMatchSensitive(value)) {
		return { decision: "deny", reason: `Sensitive search ${field} is protected` };
	}
	if (!hasGlobMagic(value)) {
		if (isSensitivePath(value, guardOpts)) {
			return { decision: "deny", reason: `Sensitive search ${field} is protected` };
		}
	}
	const segments = value.split(/[\\/]/);
	const hasTraversal = value.startsWith("/") || value.startsWith("~") || segments.includes("..");
	if (hasTraversal) {
		const baseAbs = target && target !== "." ? absolutePathForGuard(target, cwd) : absolutePathForGuard(cwd, cwd);
		const resolved = absolutePathForGuard(value, baseAbs);
		if (isSensitivePath(resolved, guardOpts)) {
			return { decision: "deny", reason: `Sensitive search ${field} traversal is protected` };
		}
		const prefix = staticPrefixBeforeGlob(resolved);
		if (prefix) {
			const containment = checkSearchContainment(prefix, cwd, guardOpts);
			if (containment) return containment;
		}
		const direct = checkPathAccess(resolved, config, { cwd, write: false, agentDir: guardOpts.agentDir, configRoot: guardOpts.configRoot });
		if (direct.decision === "deny") return direct;
	}
	return null;
}

/**
 * Shared file-tool path/glob guard used by the bridge and the local extension.
 * Returns null when the tool is not a file tool (or has no path/search input).
 */
export function checkFileToolAccess(
	toolName: string,
	input: Record<string, unknown> | undefined,
	config: PermissionsConfig,
	opts: { cwd: string; write?: boolean; agentDir?: string; configRoot?: string },
): PathAccessResult | null {
	const name = String(toolName || "").trim();
	const isReadTool = FILE_READ_TOOLS.has(name);
	const isWriteTool = FILE_WRITE_TOOLS.has(name);
	if (!isReadTool && !isWriteTool) return null;
	const cfg = config || DEFAULT_PERMISSIONS;
	const cwd = opts?.cwd || ".";
	const agentDir = opts?.agentDir;
	const configRoot = opts?.configRoot || derivePiNookConfigRoot(agentDir);
	const guardOpts: SensitivePathOptions = { agentDir, configRoot, cwd };
	const primary = toolPathFromInput(input);
	const isSearch = name === "grep" || name === "find";
	const write = opts?.write ?? isWriteTool;
	if (!primary && !isSearch) return null;
	let result: PathAccessResult | null = null;
	if (primary) {
		result = checkPathAccess(primary, cfg, { cwd, write, agentDir, configRoot });
		if (result.decision === "deny") return result;
	} else if (isSearch) {
		result = { decision: "allow", reason: "Read access allowed" };
	}
	if (isSearch) {
		const target = primary || ".";
		const containment = checkSearchContainment(target, cwd, guardOpts);
		if (containment) return containment;
		const globResult = checkSearchGlob(name, input, cfg, cwd, target, guardOpts);
		if (globResult) return globResult;
	}
	return result;
}

/* ------------------------------------------------------------------ */
/* Bash command parsing / evaluation                                   */
/* ------------------------------------------------------------------ */

export interface ParsedBashCommand {
	segments: string[];
	rawNested?: string[];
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

const SHELL_CONTROL_WORDS = new Set([
	"{",
	"}",
	"if",
	"then",
	"elif",
	"else",
	"fi",
	"for",
	"do",
	"done",
	"while",
	"until",
	"case",
	"esac",
	"!",
]);

function executableBasename(value: string): string {
	const normalized = String(value || "").replace(/\\/g, "/");
	const parts = normalized.split("/").filter(Boolean);
	return (parts[parts.length - 1] || normalized).toLowerCase();
}

function isEnvAssignmentToken(value: string): boolean {
	return /^[A-Za-z_][A-Za-z0-9_]*=/.test(String(value || ""));
}

function skipWrapperOptions(tokens: ShellWord[], start: number, valueOptions: Set<string>): number {
	let index = start;
	while (index < tokens.length) {
		const value = tokens[index].value;
		if (value === "--") return index + 1;
		if (!value.startsWith("-") || value === "-") break;
		if (valueOptions.has(value) && index + 1 < tokens.length) {
			index += 2;
			continue;
		}
		index += 1;
	}
	return index;
}

interface PeeledCommand {
	command: string;
	args: ShellWord[];
	valueArgs: string[];
	normalized: string;
}

/**
 * Strip leading env assignments, control keywords and common wrappers
 * (env/command/nohup/timeout/nice/xargs/busybox/...) and return the effective
 * command with its basename, so danger rules cannot be bypassed by spelling.
 */
function peelCommandPrefix(segment: string): PeeledCommand {
	const tokens = tokenizeShellWords(segment);
	let index = 0;
	while (index < tokens.length) {
		const value = tokens[index].value;
		if (SHELL_CONTROL_WORDS.has(value) || isEnvAssignmentToken(value)) {
			index += 1;
			continue;
		}
		const base = executableBasename(value);
		if (base === "env") {
			index += 1;
			while (index < tokens.length) {
				const next = tokens[index].value;
				if (isEnvAssignmentToken(next)) {
					index += 1;
					continue;
				}
				if (next === "--") {
					index += 1;
					break;
				}
				if (next.startsWith("-") && next !== "-") {
					if ((next === "-u" || next === "--unset" || next === "-C" || next === "--chdir" || next === "-S" || next === "--split-string") && index + 1 < tokens.length) {
						index += 2;
						continue;
					}
					index += 1;
					continue;
				}
				break;
			}
			continue;
		}
		if (base === "command") {
			index = skipWrapperOptions(tokens, index + 1, new Set());
			continue;
		}
		if (base === "builtin") {
			index += 1;
			continue;
		}
		if (base === "exec") {
			index = skipWrapperOptions(tokens, index + 1, new Set(["-a"]));
			continue;
		}
		if (base === "nohup" || base === "setsid") {
			index = skipWrapperOptions(tokens, index + 1, new Set());
			continue;
		}
		if (base === "time") {
			index = skipWrapperOptions(tokens, index + 1, new Set(["-f", "-o", "--format", "--output"]));
			continue;
		}
		if (base === "nice") {
			index += 1;
			if (index < tokens.length && tokens[index].value === "-n" && index + 1 < tokens.length) index += 2;
			else if (index < tokens.length && /^-\d+$/.test(tokens[index].value)) index += 1;
			else index = skipWrapperOptions(tokens, index, new Set());
			continue;
		}
		if (base === "ionice") {
			index = skipWrapperOptions(tokens, index + 1, new Set(["-c", "-n", "-p", "-P", "-C"]));
			continue;
		}
		if (base === "stdbuf") {
			index += 1;
			while (index < tokens.length && /^-[ioe]/.test(tokens[index].value)) {
				const opt = tokens[index].value;
				if ((opt === "-i" || opt === "-o" || opt === "-e") && index + 1 < tokens.length) index += 2;
				else index += 1;
			}
			continue;
		}
		if (base === "timeout") {
			index = skipWrapperOptions(tokens, index + 1, new Set(["-s", "--signal", "-k", "--kill-after"]));
			if (index < tokens.length) index += 1; // duration
			continue;
		}
		if (base === "xargs") {
			index = skipWrapperOptions(
				tokens,
				index + 1,
				new Set(["-a", "--arg-file", "-d", "--delimiter", "-E", "--eof", "-I", "--replace", "-L", "--max-lines", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars"]),
			);
			continue;
		}
		if (base === "busybox") {
			index += 1;
			if (index >= tokens.length) break;
			continue;
		}
		break;
	}
	if (index >= tokens.length) return { command: "", args: [], valueArgs: [], normalized: "" };
	const command = executableBasename(tokens[index].value);
	const args = tokens.slice(index + 1);
	const valueArgs = args
		.map((token) => token.value)
		.filter((value) => value !== "{" && value !== "}" && !SHELL_CONTROL_WORDS.has(value));
	const normalized = valueArgs.length > 0 ? `${command} ${valueArgs.join(" ")}` : command;
	return { command, args, valueArgs, normalized };
}

const SHELL_SHORT_VALUE_OPTIONS = new Set(["o", "O"]);
const SHELL_LONG_VALUE_OPTIONS = new Set([
	"--rcfile",
	"--init-file",
	"--default-path",
	"--startup-file",
	"--history-file",
	"--profile",
	"--command-name",
]);

/** POSIX-like shells: -c is a flag; the payload is the first non-option positional arg. */
function extractPosixShellPayloads(args: string[]): string[] {
	let cFlag = false;
	let index = 0;
	while (index < args.length) {
		const value = args[index];
		if (!value) {
			index += 1;
			continue;
		}
		if (value === "--" || value === "-") {
			index += 1;
			break;
		}
		if (value.startsWith("--")) {
			const eq = value.indexOf("=");
			const name = (eq >= 0 ? value.slice(0, eq) : value).toLowerCase();
			if (name === "--command") {
				if (eq >= 0) {
					const payload = value.slice(eq + 1).trim();
					return payload ? [payload] : [];
				}
				cFlag = true;
			} else if (SHELL_LONG_VALUE_OPTIONS.has(name) && eq < 0) {
				index += 1;
			}
			index += 1;
			continue;
		}
		if (value.startsWith("+") && value.length > 1) {
			if (value === "+o" && index + 1 < args.length) index += 1;
			index += 1;
			continue;
		}
		if (value.startsWith("-") && value.length > 1) {
			const cluster = value.slice(1);
			for (let j = 0; j < cluster.length; j += 1) {
				const ch = cluster[j];
				if (SHELL_SHORT_VALUE_OPTIONS.has(ch)) {
					const rest = cluster.slice(j + 1);
					if (!rest) index += 1;
					break;
				}
				if (ch === "c") cFlag = true;
			}
			index += 1;
			continue;
		}
		// First non-option argument.
		break;
	}
	if (!cFlag) return [];
	const payload = args[index];
	return payload && payload.trim() ? [payload] : [];
}

const SU_SHORT_VALUE_OPTIONS = new Set(["s", "g", "G", "w"]);
const SU_LONG_VALUE_OPTIONS = new Set([
	"--shell",
	"--group",
	"--supp-group",
	"--whitelist-environment",
	"--session-command",
]);

/** su: -c/--command consume their value (attached or next token); clusters like -lc are supported. */
function extractSuPayloads(args: string[]): string[] {
	for (let index = 0; index < args.length; index += 1) {
		const value = args[index];
		if (!value || value === "--") continue;
		if (value.startsWith("--")) {
			const eq = value.indexOf("=");
			const name = (eq >= 0 ? value.slice(0, eq) : value).toLowerCase();
			if (name === "--command") {
				const payload = eq >= 0 ? value.slice(eq + 1) : args[index + 1] || "";
				return payload.trim() ? [payload] : [];
			}
			if (SU_LONG_VALUE_OPTIONS.has(name) && eq < 0) index += 1;
			continue;
		}
		if (value.startsWith("-") && value.length > 1) {
			const cluster = value.slice(1);
			for (let j = 0; j < cluster.length; j += 1) {
				const ch = cluster[j];
				if (ch === "c") {
					const rest = cluster.slice(j + 1);
					const payload = rest || args[index + 1] || "";
					return payload.trim() ? [payload] : [];
				}
				if (SU_SHORT_VALUE_OPTIONS.has(ch)) {
					const rest = cluster.slice(j + 1);
					if (!rest) index += 1;
					break;
				}
			}
			continue;
		}
	}
	return [];
}

const POWERSHELL_COMMAND_OPTIONS = new Set(["-command", "--command", "-c"]);
const POWERSHELL_ENCODED_OPTIONS = new Set(["-encodedcommand", "--encodedcommand", "-enc", "-ec", "-e"]);
const POWERSHELL_VALUE_OPTIONS = new Set([
	"-executionpolicy",
	"-ep",
	"-windowstyle",
	"-w",
	"-outputformat",
	"-of",
	"-inputformat",
	"-if",
	"-workingdirectory",
	"-wd",
	"-configurationname",
	"-config",
	"-settingsfile",
	"-custompipename",
	"-version",
	"-v",
	"-psconsolefile",
	"-file",
	"-f",
]);

function decodePowerShellEncodedCommand(input: string): string {
	try {
		const raw = String(input || "").trim();
		if (!raw || raw.length > 65_536 || !/^[A-Za-z0-9+/=]+$/.test(raw)) return "";
		if (typeof Buffer === "undefined") return "";
		const decoded = Buffer.from(raw, "base64").toString("utf16le");
		if (!decoded) return "";
		return decoded.length <= 65_536 ? decoded : "";
	} catch {
		return "";
	}
}

function extractPowerShellPayloads(args: string[]): string[] {
	for (let index = 0; index < args.length; index += 1) {
		const value = args[index];
		if (!value || !value.startsWith("-")) continue;
		if (value === "--%") return [];
		const eq = value.indexOf("=");
		const name = (eq >= 0 ? value.slice(0, eq) : value).toLowerCase();
		const attached = eq >= 0 ? value.slice(eq + 1) : "";
		if (name === "--") continue;
		if (POWERSHELL_COMMAND_OPTIONS.has(name)) {
			const payload = attached || args.slice(index + 1).join(" ");
			return payload.trim() ? [payload.trim()] : [];
		}
		if (POWERSHELL_ENCODED_OPTIONS.has(name)) {
			const encoded = attached || args[index + 1] || "";
			if (!attached) index += 1;
			const decoded = decodePowerShellEncodedCommand(encoded);
			return decoded.trim() ? [decoded] : [];
		}
		if (POWERSHELL_VALUE_OPTIONS.has(name)) {
			if (!attached) index += 1;
		}
	}
	return [];
}

function extractCmdPayloads(args: string[]): string[] {
	for (let index = 0; index < args.length; index += 1) {
		const value = (args[index] || "").toLowerCase();
		if (value === "/c" || value === "/k" || value === "-c" || value === "-k") {
			const payload = args.slice(index + 1).join(" ").trim();
			return payload ? [payload] : [];
		}
	}
	return [];
}

function extractShellCPayloads(segment: string): string[] {
	const peeled = peelCommandPrefix(segment);
	if (!peeled.command) return [];
	if (peeled.command === "eval") {
		const payload = peeled.valueArgs.join(" ").trim();
		return payload ? [payload] : [];
	}
	const args = peeled.args.map((token) => token.value);
	if (peeled.command === "su") return extractSuPayloads(args);
	if (peeled.command === "powershell" || peeled.command === "powershell.exe" || peeled.command === "pwsh") {
		return extractPowerShellPayloads(args);
	}
	if (peeled.command === "cmd" || peeled.command === "cmd.exe") return extractCmdPayloads(args);
	if (!SHELL_EXECUTABLES.has(peeled.command)) return [];
	return extractPosixShellPayloads(args);
}

/** Extract `env -S` / `--split-string` command payloads so wrappers cannot hide commands. */
function extractEnvSplitPayloads(segment: string): string[] {
	const tokens = tokenizeShellWords(segment);
	for (let index = 0; index < tokens.length; index += 1) {
		const value = tokens[index].value;
		if (executableBasename(value) !== "env") continue;
		for (let j = index + 1; j < tokens.length; j += 1) {
			const next = tokens[j].value;
			if (next === "--") break;
			if (next === "-S" || next === "--split-string") {
				const payload = tokens[j + 1]?.value;
				return payload && payload.trim() ? [payload] : [];
			}
			if (next.startsWith("--split-string=")) {
				const payload = next.slice("--split-string=".length);
				return payload.trim() ? [payload] : [];
			}
			if (next.startsWith("-S") && next.length > 2) {
				const payload = next.slice(2);
				return payload.trim() ? [payload] : [];
			}
			if ((next === "-u" || next === "--unset" || next === "-C" || next === "--chdir") && j + 1 < tokens.length) {
				j += 1;
				continue;
			}
			if (next.startsWith("-") && next !== "-") continue;
			if (isEnvAssignmentToken(next)) continue;
			break;
		}
	}
	return [];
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

function findSensitiveArgument(segment: string, guardOpts?: SensitivePathOptions): string | null {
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
			if (isSensitivePath(candidate, guardOpts)) return candidate;
		}
	}
	return null;
}

function splitBashSegments(command: string, depth = 0): ParsedBashCommand {
	if (depth > 6) return { segments: [], error: "Command nesting is too deep" };
	const segments: string[] = [];
	const rawNested: string[] = [];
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
	if (error) return { segments, error, rawNested };

	for (const inner of nested) {
		const sub = splitBashSegments(inner, depth + 1);
		if (sub.error) return { segments, error: sub.error, rawNested };
		for (const seg of sub.segments) segments.push(seg);
		if (sub.rawNested) rawNested.push(...sub.rawNested);
	}
	for (const seg of [...segments]) {
		for (const inner of extractFindExecCommands(seg)) {
			const sub = splitBashSegments(inner, depth + 1);
			if (sub.error) return { segments, error: sub.error, rawNested };
			for (const innerSeg of sub.segments) segments.push(innerSeg);
			if (sub.rawNested) rawNested.push(...sub.rawNested);
		}
	}
	// Shell `-c` payloads (and wrappers around them) are evaluated as nested
	// segments so the builtin danger floor catches `sh -c 'rm -rf /'`.
	for (const seg of [...segments]) {
		for (const payload of [...extractShellCPayloads(seg), ...extractEnvSplitPayloads(seg)]) {
			rawNested.push(payload);
			const sub = splitBashSegments(payload, depth + 1);
			if (sub.error) return { segments, error: sub.error, rawNested };
			for (const innerSeg of sub.segments) segments.push(innerSeg);
			if (sub.rawNested) rawNested.push(...sub.rawNested);
		}
	}
	return { segments, rawNested };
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
	guardOpts?: SensitivePathOptions,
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
	const peeled = peelCommandPrefix(cleaned);
	const normalized = peeled.normalized;
	const hasNormalized = Boolean(normalized) && normalized !== commandForMatch;

	for (const target of redirectInfo.targets) {
		if (isSensitivePath(target, guardOpts)) {
			return {
				command: raw,
				decision: "deny",
				rule: "redirect:sensitive-path",
				note: `Redirect to sensitive path: ${target}`,
			};
		}
	}
	const sensitiveArg = findSensitiveArgument(cleaned, guardOpts);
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
			const rawMatch = ruleMatchesCommand(rule, commandForMatch);
			const normalizedMatch =
				rule.decision === "deny" && rule.match.startsWith("^") && hasNormalized && ruleMatchesCommand(rule, normalized);
			if (!rawMatch && !normalizedMatch) continue;
			matchedPresetIds.add(preset.id);
			if (rule.decision === "deny" && !denyRule) denyRule = { rule, presetId: preset.id };
			else if (rawMatch && rule.decision === "ask" && !askRule) askRule = { rule, presetId: preset.id };
			else if (rawMatch && rule.decision === "allow" && !allowRule) allowRule = { rule, presetId: preset.id };
		}
	}
	for (const rule of config?.bash?.customRules || []) {
		const rawMatch = ruleMatchesCommand(rule, commandForMatch);
		const normalizedMatch =
			rule.decision === "deny" && rule.match.startsWith("^") && hasNormalized && ruleMatchesCommand(rule, normalized);
		if (!rawMatch && !normalizedMatch) continue;
		if (rule.decision === "deny" && !denyRule) denyRule = { rule };
		else if (rawMatch && rule.decision === "ask" && !askRule) askRule = { rule };
		else if (rawMatch && rule.decision === "allow" && !allowRule) allowRule = { rule };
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
	// dangerous-deny is deactivated. Anchored rules are also tested against the
	// wrapper/env/absolute-path-normalized command so `FOO=1 rm -rf /`, `env sudo
	// id` and `/bin/rm -rf /` hit the same floor.
	for (const rule of BUILTIN_DANGER_RULES) {
		const rawHit = ruleMatchesCommand(rule, commandForMatch);
		const normHit = rule.match.startsWith("^") && hasNormalized && ruleMatchesCommand(rule, normalized);
		if (rawHit || normHit) {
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

export function evaluateBashCommand(
	command: string,
	config: PermissionsConfig,
	guardOpts?: SensitivePathOptions,
): PermissionTestResult {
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

	const segments = parsed.segments.map((segment) => evaluateSegment(segment, cfg, matchedPresetIds, guardOpts));

	// Pipe-based dangers (curl ... | sh) only exist across segments, so check the
	// full command text (and extracted shell -c payload text) when no individual
	// segment already denied.
	if (!segments.some((segment) => segment.decision === "deny")) {
		const crossTexts = [text, ...(parsed.rawNested || [])];
		let crossDenied = false;
		for (const candidateText of crossTexts) {
			for (const rule of BUILTIN_DANGER_RULES) {
				if (!ruleMatchesCommand(rule, candidateText)) continue;
				for (const preset of cfg.bash?.presets || []) {
					if (!(cfg.bash?.activePresetIds || []).includes(preset.id)) continue;
					if ((preset.rules || []).some((item) => item.id === rule.id && item.match === rule.match)) {
						matchedPresetIds.add(preset.id);
					}
				}
				segments.push({
					command: candidateText,
					decision: "deny",
					rule: `builtin:${rule.id}`,
					note: rule.note || "Dangerous command",
				});
				crossDenied = true;
				break;
			}
			if (crossDenied) break;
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
