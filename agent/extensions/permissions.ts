/**
 * permissions — permission gating and sandbox wrapping for tool calls.
 *
 * Inside Pi Nook the Electron main process runs a loopback permissions bridge
 * (bearer token) that owns policy evaluation, the permission prompt UI,
 * session approvals and sandbox argv construction:
 *   PI_NOOK_PERMISSION_URL, PI_NOOK_PERMISSION_TOKEN
 * Requester metadata (session/agent/group/role/cwd) arrives via
 * PI_NOOK_PERMISSION_SESSION_ID / _AGENT_ID / _AGENT_NAME / _GROUP_ID / _ROLE / _CWD.
 *
 * In standalone Pi TUI (no bridge env) the extension evaluates the local
 * policy from <agentDir>/permissions.json and prompts through ctx.ui.select;
 * headless contexts fail closed on "ask".
 *
 * Tools that plan.ts / swarm.ts hard-block (Ask/Plan read-only guards, Sole
 * delegation guard, plan tool outside Plan) are skipped so those extensions
 * report their own blocking reason without an unnecessary prompt.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createBashTool } from "@earendil-works/pi-coding-agent";
import {
	checkFileToolAccess,
	checkPathAccess,
	DEFAULT_PERMISSIONS,
	derivePiNookConfigRoot,
	deriveProfileIdFromAgentDir,
	evaluateBashCommand,
	normalizePermissionsConfig,
	resolveToolDecision,
	scrubAgentChildEnv,
	type PermissionRuleRef,
	type PermissionsConfig,
	type ToolDecision,
} from "./ui/permission-policy.ts";
import { DELEGATION_TOOL_NAMES, getRuntimeState } from "./ui/runtime-state.ts";
import { verboseAgentDir, vlog } from "./ui/verbose-log.ts";
import { buildSandboxArgvCompat, detectSandboxCompat } from "./processes.ts";
import { containsSecretPattern, isSensitiveKey, redactSecretText } from "./ui/secret-redaction.ts";
import { isToolBlockedInReadOnlyMode, validateBashAllowPattern } from "./ui/tool-policy.ts";

type PermissionRequester = {
	sessionId?: string;
	profileId?: string;
	agentId?: string;
	agentName?: string;
	groupId?: string;
	cwd?: string;
	role?: "lead" | "subagent";
};

interface BridgeCheckResult {
	id?: string;
	decision: ToolDecision;
	reason: string;
	matchedRule?: PermissionRuleRef;
	risk?: "low" | "medium" | "high";
	sandboxArgv?: string[];
}

interface LocalEvaluation {
	decision: ToolDecision;
	reason: string;
	matchedRule?: PermissionRuleRef;
	sandboxArgv?: string[];
}

function registerScrubbedBashTool(pi: ExtensionAPI): void {
	// Built-in bash execution inherits the Pi process env; scrub bridge tokens
	// and profile secrets from agent-spawned shell children while preserving the
	// standard bash tool contract (sandbox wrapping mutates event.input.command).
	if (typeof (pi as any)?.registerTool !== "function") return;
	try {
		const base = createBashTool(process.cwd(), {
			spawnHook: (ctx) => ({
				...ctx,
				env: scrubAgentChildEnv(ctx.env || process.env),
			}),
		});
		pi.registerTool({
			...base,
			execute: (id, params, signal, onUpdate) => base.execute(id, params, signal, onUpdate),
		} as any);
	} catch {
		// Keep Pi's built-in bash tool if the programmatic constructor is unavailable.
	}
}

const DELEGATION_TOOLS = new Set<string>(DELEGATION_TOOL_NAMES);
const FILE_WRITE_TOOLS = new Set(["write", "edit", "apply_patch", "multi_edit", "notebook_edit"]);
const FILE_PATH_KEYS = ["path", "file_path", "filePath", "dir", "directory", "target"] as const;
const DANGEROUS_EXECUTABLES = new Set([
	"rm",
	"sudo",
	"su",
	"dd",
	"mkfs",
	"sh",
	"bash",
	"zsh",
	"curl",
	"wget",
	"chmod",
	"chown",
	"kill",
	"pkill",
	"shutdown",
	"reboot",
	"halt",
	"poweroff",
	"eval",
	"exec",
]);
const PROMPT_OPTIONS = ["Deny", "Allow once", "Allow for session", "Always allow tool", "Always allow command"];
const BRIDGE_REQUEST_TIMEOUT_MS = 10 * 60 * 1000 + 15_000;
const DIALOG_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_APPROVAL_RULES = 64;

const sessionApprovals = new Set<string>();

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function redactText(text: unknown, extraSecrets: string[] = [], max = 240): string {
	let value = String(text ?? "");
	for (const secret of extraSecrets) {
		if (secret && secret.length >= 4) value = value.split(secret).join("[redacted]");
	}
	value = redactSecretText(value, "[redacted]");
	value = value.replace(/\s+/g, " ").trim();
	if (value.length <= max) return value;
	return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function sanitizeInputValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
	if (depth > 8) return "[depth-limit]";
	if (Array.isArray(value)) return value.map((item) => sanitizeInputValue(item, depth + 1, seen));
	if (!value || typeof value !== "object") return value;
	if (seen.has(value)) return "[circular]";
	seen.add(value);
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
		if (isSensitiveKey(key)) {
			out[key] = item === undefined || item === null || item === "" ? item : "[redacted]";
		} else {
			out[key] = sanitizeInputValue(item, depth + 1, seen);
		}
	}
	return out;
}

function isHeadlessEnv(): boolean {
	return process.env.PI_NOOK_EVAL_HEADLESS === "1" || process.env.PI_NOOK_SMOKE_CLEAN === "1";
}

function bridgeConfig(): { url: string; token: string } | null {
	const url = String(process.env.PI_NOOK_PERMISSION_URL || "").trim().replace(/\/+$/, "");
	const token = String(process.env.PI_NOOK_PERMISSION_TOKEN || "").trim();
	return url && token ? { url, token } : null;
}

function resolveCwd(ctx: ExtensionContext | undefined): string {
	const fromCtx = typeof (ctx as any)?.cwd === "string" ? (ctx as any).cwd.trim() : "";
	if (fromCtx) return fromCtx;
	const fromEnv = String(process.env.PI_NOOK_PERMISSION_CWD || "").trim();
	return fromEnv || process.cwd();
}

export function resolveRequesterProfileId(env: Record<string, string | undefined> = process.env): string {
	const agentDir = String(env.PI_CODING_AGENT_DIR || env.PI_NOOK_AGENT_DIR || "").trim();
	if (agentDir) return deriveProfileIdFromAgentDir(agentDir);
	const explicit = String(env.PI_NOOK_PROFILE_ID || "").trim();
	return explicit || "default";
}

export function requesterFromEnv(cwd: string): PermissionRequester {
	const env = process.env;
	const requester: PermissionRequester = { cwd: env.PI_NOOK_PERMISSION_CWD?.trim() || cwd };
	const sessionId = env.PI_NOOK_PERMISSION_SESSION_ID?.trim();
	if (sessionId) requester.sessionId = sessionId;
	const profileId = resolveRequesterProfileId(env);
	if (profileId) requester.profileId = profileId;
	const agentId = env.PI_NOOK_PERMISSION_AGENT_ID?.trim();
	if (agentId) requester.agentId = agentId;
	const agentName = env.PI_NOOK_PERMISSION_AGENT_NAME?.trim();
	if (agentName) requester.agentName = agentName;
	const groupId = env.PI_NOOK_PERMISSION_GROUP_ID?.trim();
	if (groupId) requester.groupId = groupId;
	const role = env.PI_NOOK_PERMISSION_ROLE?.trim();
	if (role === "lead" || role === "subagent") requester.role = role;
	return requester;
}

function commandFromInput(input: Record<string, unknown>): string {
	const raw = input?.command ?? input?.cmd ?? input?.script;
	if (typeof raw === "string") return raw;
	if (Array.isArray(raw)) return raw.map((part) => String(part ?? "")).join(" ");
	return "";
}

function pathFromInput(input: Record<string, unknown>): string {
	for (const key of FILE_PATH_KEYS) {
		const value = input?.[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

function isBackgroundStart(input: Record<string, unknown>): boolean {
	const action = String(input?.action ?? input?.operation ?? "start").trim().toLowerCase();
	return !action || action === "start";
}

export function summarizeInput(toolName: string, input: Record<string, unknown>): string {
	if (toolName === "bash" || toolName === "background_process") {
		const command = commandFromInput(input);
		if (command.trim()) return redactText(command);
	}
	for (const key of [...FILE_PATH_KEYS, "url", "query", "pattern"]) {
		const value = input?.[key];
		if (typeof value === "string" && value.trim()) return redactText(value);
	}
	try {
		return redactText(JSON.stringify(sanitizeInputValue(input)));
	} catch {
		return "";
	}
}

function mostRestrictive(a: ToolDecision, b: ToolDecision): ToolDecision {
	if (a === "deny" || b === "deny") return "deny";
	if (a === "ask" || b === "ask") return "ask";
	return "allow";
}

function shellQuote(token: string): string {
	const value = String(token ?? "");
	if (!value) return "''";
	return `'${value.replace(/'/g, "'\\''")}'`;
}

function applyBashSandboxArgv(event: any, argv: string[]): void {
	const input = event?.input;
	if (!input || typeof input !== "object") return;
	input.command = argv.map(shellQuote).join(" ");
}

function isHardGuarded(toolName: string): boolean {
	const state = getRuntimeState();
	// Non-build asks hard-block shared read-only-blocked tools such as "nook_config",
	// "theme", mutating browser tools, MCP/codemode and unknown tools.
	if (state.mode !== "build" && isToolBlockedInReadOnlyMode(toolName)) return true;
	if (toolName === "plan" && state.mode !== "plan") return true;
	// Delegation without Swarm is hard-guarded by plan/swarm guards. With Swarm,
	// Ask/Plan delegation reaches permissions normally and the swarm preflight /
	// server validator enforces the read-only role/isolation/tool contract.
	if (DELEGATION_TOOLS.has(toolName) && state.delegation !== "swarm") return true;
	return false;
}

/* ------------------------------------------------------------------ */
/* Local config + approvals                                            */
/* ------------------------------------------------------------------ */

function localConfigFile(): { agentDir: string; file: string } {
	const agentDir = verboseAgentDir();
	return { agentDir, file: path.join(agentDir, "permissions.json") };
}

function loadLocalConfig(): { config: PermissionsConfig; agentDir: string; file: string } {
	const { agentDir, file } = localConfigFile();
	try {
		if (existsSync(file)) {
			const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
			if (raw.trim()) {
				return { config: normalizePermissionsConfig(JSON.parse(raw)), agentDir, file };
			}
		}
	} catch {
		// Malformed or unreadable config falls back to safe defaults.
	}
	return { config: normalizePermissionsConfig(DEFAULT_PERMISSIONS), agentDir, file };
}

function persistLocalConfig(config: PermissionsConfig, agentDir: string, file: string): boolean {
	try {
		const normalized = normalizePermissionsConfig(config);
		mkdirSync(agentDir, { recursive: true, mode: 0o700 });
		const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
		writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
		try {
			chmodSync(tmp, 0o600);
		} catch {
			// best effort
		}
		renameSync(tmp, file);
		try {
			chmodSync(file, 0o600);
		} catch {
			// best effort
		}
		return true;
	} catch (error) {
		vlog("permission_decision", { stage: "persist_failed", source: "local", error: redactText(errorMessage(error), [], 200) });
		return false;
	}
}

function sessionApprovalKey(toolName: string, input: Record<string, unknown>, sessionId: string, profileId?: string): string {
	const session = String(sessionId || "").trim();
	if (!session || session === "global" || session.startsWith("global:")) return "";
	const profile = String(profileId || "").trim();
	const scope = profile && !session.startsWith(`${profile}:`) ? `${profile}:${session}` : session;
	if (toolName === "bash" || toolName === "background_process") {
		const command = commandFromInput(input);
		if (command.trim()) return `${scope}:${toolName}:cmd:${command.trim()}`;
	}
	try {
		return `${scope}:${toolName}:input:${JSON.stringify(input ?? {})}`;
	} catch {
		return `${scope}:${toolName}`;
	}
}

function persistToolAllow(toolName: string): boolean {
	if (!toolName || toolName === "*" || toolName.includes("*")) return false;
	const loaded = loadLocalConfig();
	const next = normalizePermissionsConfig({
		...loaded.config,
		tools: { ...loaded.config.tools, [toolName]: "allow" },
	});
	return persistLocalConfig(next, loaded.agentDir, loaded.file);
}

function commandAllowPattern(command: string): string | null {
	const text = String(command ?? "").trim();
	if (!text || text.length > 400 || /[\r\n;|&<>`]|\$\(/.test(text)) return null;
	if (containsSecretPattern(text)) return null;
	const tokens = text.split(/\s+/);
	if (tokens.length < 2) return null;
	if (DANGEROUS_EXECUTABLES.has(tokens[0]!.toLowerCase())) return null;
	const escaped = tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
	const pattern = `^${escaped}(?:\\s|$)`;
	const validation = validateBashAllowPattern(pattern);
	if (!validation.ok) return null;
	if (containsSecretPattern(pattern)) return null;
	return pattern;
}

function persistCommandAllow(command: string): boolean {
	const pattern = commandAllowPattern(command);
	if (!pattern) return false;
	const loaded = loadLocalConfig();
	const existing = Array.isArray(loaded.config.bash.customRules) ? loaded.config.bash.customRules : [];
	if (existing.some((rule) => rule.match === pattern && rule.decision === "allow")) return true;
	const rules = [
		...existing,
		{ id: `custom-${Date.now().toString(36)}`, match: pattern, decision: "allow" as const, note: "Allowed from permission prompt" },
	].slice(-MAX_APPROVAL_RULES);
	const next = normalizePermissionsConfig({
		...loaded.config,
		bash: { ...loaded.config.bash, customRules: rules },
	});
	return persistLocalConfig(next, loaded.agentDir, loaded.file);
}

/* ------------------------------------------------------------------ */
/* Local policy evaluation                                             */
/* ------------------------------------------------------------------ */

async function applyLocalSandboxGate(
	config: PermissionsConfig,
	agentDir: string,
	cwd: string,
	command: string,
): Promise<{ decision?: ToolDecision; reason?: string; matchedRule?: PermissionRuleRef; sandboxArgv?: string[] }> {
	const mode = config.sandbox?.mode || "off";
	if (mode === "off") return {};
	const configRoot = derivePiNookConfigRoot(agentDir);
	const excludedRoots = [
		cwd,
		...(config.sandbox.extraWritablePaths || []).map((entry) => {
			const value = String(entry || "").trim();
			if (!value) return "";
			return path.isAbsolute(value) ? value : path.resolve(cwd, value);
		}),
		agentDir,
		configRoot,
	].filter((value): value is string => Boolean(value));
	const { status } = await detectSandboxCompat({ excludedRoots });
	if (!status.available) {
		const detail = status.detail ? ` (${status.detail})` : "";
		const message = `Sandbox backend unavailable on ${status.platform}${detail}`;
		if (config.sandbox.failClosed) {
			return {
				decision: "deny",
				reason: `${message}; blocked because failClosed is enabled`,
				matchedRule: { kind: "sandbox", decision: "deny", pattern: mode },
			};
		}
		return { reason: `${message}; continuing without sandbox (failClosed is off)` };
	}
	if (!command.trim()) return {};
	const result = await buildSandboxArgvCompat({
		backend: status.backend,
		executable: status.executable,
		mode,
		network: config.sandbox.network,
		cwd,
		extraWritablePaths: config.sandbox.extraWritablePaths || [],
		command,
		agentDir,
		configRoot,
		failClosed: config.sandbox.failClosed,
	});
	if (!result || result.degraded || !Array.isArray(result.argv) || result.argv.length === 0) {
		const message = result?.reason || "Sandbox argv could not be built";
		if (config.sandbox.failClosed) {
			return {
				decision: "deny",
				reason: `${message}; blocked because failClosed is enabled`,
				matchedRule: { kind: "sandbox", decision: "deny", pattern: mode },
			};
		}
		return { reason: `${message}; continuing without sandbox (failClosed is off)` };
	}
	return { sandboxArgv: result.argv };
}

async function evaluateLocal(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
	loaded: { config: PermissionsConfig; agentDir: string; file: string },
): Promise<LocalEvaluation> {
	const { config, agentDir } = loaded;
	const configRoot = derivePiNookConfigRoot(agentDir);
	const runtime = getRuntimeState();
	const toolEval = resolveToolDecision(toolName, config, {
		phase: runtime.mode,
		delegation: runtime.delegation,
		cwd,
		input,
	});
	const explicitToolRule = toolEval.rule?.kind === "tool";
	let decision: ToolDecision = toolEval.decision;
	let reason: string = toolEval.reason;
	let matchedRule: PermissionRuleRef | undefined = toolEval.rule;

	const isFileTool =
		toolName === "read" ||
		toolName === "grep" ||
		toolName === "find" ||
		toolName === "ls" ||
		FILE_WRITE_TOOLS.has(toolName);

	if (toolName === "bash" || toolName === "background_process") {
		const startProcess = toolName === "bash" || isBackgroundStart(input);
		const command = commandFromInput(input);
		if (startProcess) {
			if (decision !== "deny" && command.trim()) {
				const bash = evaluateBashCommand(command, config, { agentDir, configRoot, cwd });
				if (bash.decision === "deny") {
					decision = "deny";
					reason = bash.reason;
					matchedRule = { kind: "bash", decision: "deny" };
				} else if (explicitToolRule) {
					decision = toolEval.decision;
					reason = toolEval.reason;
					matchedRule = toolEval.rule;
				} else {
					decision = bash.decision;
					reason = bash.reason;
					// Report the rule from the segment that decided the outcome, not the
					// first allowed segment (e.g. `mode:never-ask` masking a later ask).
					const decidingSegment =
						bash.segments.find((segment) => segment.decision === bash.decision && segment.rule) ||
						bash.segments.find((segment) => segment.rule);
					const ruleId = decidingSegment?.rule;
					matchedRule =
						bash.matchedPresetIds.length > 0
							? { kind: "preset", preset: bash.matchedPresetIds[0], decision: bash.decision, pattern: ruleId }
							: { kind: "bash", decision: bash.decision, pattern: ruleId };
				}
			}
			if (decision !== "deny" && toolName === "background_process") {
				const targetCwd = String(input.cwd || input.dir || "").trim() || cwd;
				const pathAccess = checkPathAccess(targetCwd, config, { cwd, write: true, agentDir, configRoot });
				const combined = mostRestrictive(decision, pathAccess.decision);
				if (combined === "deny") {
					decision = "deny";
					reason = pathAccess.reason;
					matchedRule = { kind: "sandbox", decision: "deny", pattern: config.sandbox.mode };
				} else if (combined === "ask" && decision !== "ask") {
					decision = "ask";
					reason = pathAccess.reason;
					matchedRule = undefined;
				}
			}
		} else if (decision !== "deny" && !explicitToolRule) {
			if (config.mode === "smart" || config.mode === "never-ask") {
				decision = "allow";
				reason = `Auto-allowed background process action in ${config.mode} mode`;
				matchedRule = { kind: "mode", pattern: config.mode, decision: "allow" };
			}
		}
	} else if (isFileTool && decision !== "deny") {
		const write = FILE_WRITE_TOOLS.has(toolName);
		const pathAccess = checkFileToolAccess(toolName, input, config, { cwd, write, agentDir, configRoot });
		if (pathAccess) {
			const combined = mostRestrictive(decision, pathAccess.decision);
			if (combined === "deny") {
				decision = "deny";
				reason = pathAccess.reason;
				matchedRule = { kind: "sandbox", decision: "deny", pattern: config.sandbox.mode };
			} else if (combined === "ask" && decision !== "ask") {
				decision = "ask";
				reason = pathAccess.reason;
				matchedRule = undefined;
			}
		}
	}

	let sandboxArgv: string[] | undefined;
	const shellTool = toolName === "bash" || (toolName === "background_process" && isBackgroundStart(input));
	if (shellTool && config.sandbox.mode !== "off" && decision !== "deny") {
		const gate = await applyLocalSandboxGate(config, agentDir, cwd, commandFromInput(input));
		if (gate.decision === "deny") {
			decision = "deny";
			reason = gate.reason || "Sandbox unavailable";
			matchedRule = gate.matchedRule;
		} else {
			if (gate.sandboxArgv) sandboxArgv = gate.sandboxArgv;
			if (gate.reason && decision === "allow") reason = `${reason} (${gate.reason})`;
		}
	}

	return { decision, reason, matchedRule, sandboxArgv };
}

async function resolveLocalAsk(
	ctx: ExtensionContext | undefined,
	toolName: string,
	input: Record<string, unknown>,
	evaluation: LocalEvaluation,
): Promise<{ decision: ToolDecision; reason: string; sandboxArgv?: string[] }> {
	const env = process.env;
	const sessionId = env.PI_NOOK_PERMISSION_SESSION_ID?.trim() || (() => {
		try {
			return String((ctx as any)?.sessionManager?.getSessionId?.() || "").trim();
		} catch {
			return "";
		}
	})();
	const profileId = resolveRequesterProfileId(env);
	const key = sessionApprovalKey(toolName, input, sessionId, profileId);
	if (key && sessionApprovals.has(key)) {
		return { decision: "allow", reason: "Approved for this session", sandboxArgv: evaluation.sandboxArgv };
	}
	const ui = (ctx as any)?.ui;
	const canPrompt =
		!isHeadlessEnv() && Boolean((ctx as any)?.hasUI) && typeof ui?.select === "function";
	if (!canPrompt) {
		return {
			decision: "deny",
			reason: `${evaluation.reason} (permission required; no UI available)`,
		};
	}
	const summary = summarizeInput(toolName, input);
	const title = redactText(`Permission required: ${toolName}${summary ? ` — ${summary}` : ""}\n${evaluation.reason}`, [], 600);
	let choice: string | undefined;
	try {
		const dialogOpts: Record<string, unknown> = { timeout: DIALOG_TIMEOUT_MS };
		const signal = (ctx as any)?.signal;
		if (signal) dialogOpts.signal = signal;
		choice = await ui.select(title, PROMPT_OPTIONS, dialogOpts);
	} catch (error) {
		return { decision: "deny", reason: `Permission prompt failed: ${redactText(errorMessage(error), [], 160)}` };
	}
	if (!choice || choice === "Deny") return { decision: "deny", reason: "Denied by user" };
	if (choice === "Allow once") {
		return { decision: "allow", reason: "Approved once by user", sandboxArgv: evaluation.sandboxArgv };
	}
	if (choice === "Allow for session") {
		if (!key) {
			return { decision: "allow", reason: "Approved once by user (no session identity)", sandboxArgv: evaluation.sandboxArgv };
		}
		sessionApprovals.add(key);
		return { decision: "allow", reason: "Approved for this session", sandboxArgv: evaluation.sandboxArgv };
	}
	if (choice === "Always allow tool") {
		persistToolAllow(toolName);
		return { decision: "allow", reason: "Always allowed for this tool", sandboxArgv: evaluation.sandboxArgv };
	}
	if (choice === "Always allow command") {
		if (toolName === "bash" || toolName === "background_process") {
			persistCommandAllow(commandFromInput(input));
		} else {
			persistToolAllow(toolName);
		}
		return { decision: "allow", reason: "Always allowed for this command", sandboxArgv: evaluation.sandboxArgv };
	}
	return { decision: "deny", reason: `Unknown permission choice: ${String(choice).slice(0, 60)}` };
}

/* ------------------------------------------------------------------ */
/* Bridge client                                                       */
/* ------------------------------------------------------------------ */

async function callBridge(
	cfg: { url: string; token: string },
	payload: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<{ result?: BridgeCheckResult; error?: string }> {
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, BRIDGE_REQUEST_TIMEOUT_MS);
	timer.unref?.();
	const forwardAbort = () => controller.abort();
	if (signal) {
		if (signal.aborted) controller.abort();
		else signal.addEventListener?.("abort", forwardAbort, { once: true });
	}
	try {
		const response = await fetch(`${cfg.url}/check`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${cfg.token}`,
			},
			body: JSON.stringify(payload),
			signal: controller.signal,
		});
		if (!response.ok) {
			return { error: `Permission bridge returned HTTP ${response.status}` };
		}
		const data: any = await response.json();
		if (!data || typeof data !== "object" || typeof data.decision !== "string") {
			return { error: "Permission bridge returned an invalid response" };
		}
		if (data.decision !== "allow" && data.decision !== "ask" && data.decision !== "deny") {
			return { error: `Permission bridge returned an unknown decision: ${String(data.decision).slice(0, 40)}` };
		}
		const sandboxArgv = Array.isArray(data.sandboxArgv)
			? data.sandboxArgv.filter((item: unknown): item is string => typeof item === "string")
			: undefined;
		return {
			result: {
				id: typeof data.id === "string" ? data.id : undefined,
				decision: data.decision,
				reason: typeof data.reason === "string" && data.reason ? data.reason : "Permission decision",
				matchedRule: data.matchedRule,
				risk: data.risk,
				sandboxArgv: sandboxArgv && sandboxArgv.length > 0 ? sandboxArgv : undefined,
			},
		};
	} catch (error) {
		if (timedOut) return { error: "Permission request timed out waiting for the bridge" };
		const message = redactText(errorMessage(error), [cfg.token], 200);
		return { error: `Permission bridge unavailable: ${message}` };
	} finally {
		clearTimeout(timer);
		if (signal) signal.removeEventListener?.("abort", forwardAbort);
	}
}

function buildBridgePayload(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
	summary: string,
): Record<string, unknown> {
	const runtime = getRuntimeState();
	return {
		toolName,
		input: sanitizeInputValue(input),
		inputSummary: summary,
		requester: requesterFromEnv(cwd),
		cwd,
		phase: runtime.mode,
		delegation: runtime.delegation,
	};
}

export default function permissionsExtension(pi: ExtensionAPI): void {
	registerScrubbedBashTool(pi);
	pi.on("session_start", async () => {
		sessionApprovals.clear();
	});

	pi.on("tool_call", async (event: any, ctx: any) => {
		const toolName = String(event?.toolName || "").trim();
		if (!toolName) return;
		// User-driven terminal/bash actions are not agent tool calls; never gate them.
		if (toolName === "user_bash") return;
		// Hard guards from plan.ts / swarm.ts win: let them produce their own reason.
		if (isHardGuarded(toolName)) return;

		const input: Record<string, unknown> =
			event?.input && typeof event.input === "object" && !Array.isArray(event.input) ? event.input : {};
		const cwd = resolveCwd(ctx);
		const summary = summarizeInput(toolName, input);
		const bridge = bridgeConfig();

		let decision: ToolDecision;
		let reason: string;
		let matchedRule: PermissionRuleRef | undefined;
		let sandboxArgv: string[] | undefined;
		const source: "bridge" | "local" = bridge ? "bridge" : "local";

		if (bridge) {
			const outcome = await callBridge(
				bridge,
				buildBridgePayload(toolName, input, cwd, summary),
				ctx?.signal,
			);
			if (!outcome.result) {
				decision = "deny";
				reason = outcome.error || "Permission check failed";
			} else {
				const result = outcome.result;
				decision = result.decision;
				reason = result.reason;
				matchedRule = result.matchedRule;
				sandboxArgv = result.sandboxArgv;
				if (decision === "ask") {
					// The bridge resolves prompts itself; receiving "ask" means the flow is inconsistent.
					decision = "deny";
					reason = `${reason} (unresolved permission prompt)`;
					sandboxArgv = undefined;
				}
			}
		} else {
			const loaded = loadLocalConfig();
			const evaluation = await evaluateLocal(toolName, input, cwd, loaded);
			if (evaluation.decision === "ask") {
				const resolved = await resolveLocalAsk(ctx, toolName, input, evaluation);
				decision = resolved.decision;
				reason = resolved.reason;
				sandboxArgv = resolved.sandboxArgv;
				matchedRule = evaluation.matchedRule;
			} else {
				decision = evaluation.decision;
				reason = evaluation.reason;
				matchedRule = evaluation.matchedRule;
				sandboxArgv = evaluation.sandboxArgv;
			}
		}

		let sandboxWrapped = false;
		if (decision === "allow" && toolName === "bash" && sandboxArgv && sandboxArgv.length > 0) {
			applyBashSandboxArgv(event, sandboxArgv);
			sandboxWrapped = true;
		}

		vlog("permission_decision", {
			source,
			toolName,
			toolCallId: event?.toolCallId,
			decision,
			reason: redactText(reason, [], 200),
			matchedRule,
			inputSummary: summary,
			sandboxWrapped,
			cwd,
			runtime: getRuntimeState(),
		});

		if (decision === "deny") {
			return { block: true, reason: reason || `Permission denied for ${toolName}` };
		}
		return undefined;
	});
}
