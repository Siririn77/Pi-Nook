/**
 * Permissions bridge: loopback HTTP server (127.0.0.1, bearer token) + Electron
 * IPC/broadcast integration for the permissions extension and swarm subagents.
 *
 * Routes:
 *   POST /check   — PermissionCheckInput -> PermissionCheckResult (may wait for user decision)
 *   GET  /status  — { pending, hasRenderer }
 *   POST /resolve — PermissionResponse -> { ok, error? }
 *
 * The bridge never logs or exposes its token to the renderer: only the spawned
 * Pi processes receive it through their environment.
 */
import crypto from "node:crypto";
import { statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import type {
  PermissionRequest,
  PermissionRequester,
  PermissionResponse,
  PermissionsSnapshot,
} from "./permissions.ts";
import {
  applyPermissionResponse,
  clearSessionApprovals as clearStoreSessionApprovals,
  getPermissionsSnapshot,
  grantSessionApproval as grantStoreSessionApproval,
  hasSessionApproval,
  loadPermissionsConfig,
  sessionApprovalKey,
} from "./permissions.ts";
import { buildSandboxArgv, detectSandboxStatus } from "./sandbox.ts";
import type { SandboxStatus } from "./sandbox.ts";
import {
  buildToolCatalog,
  checkFileToolAccess,
  checkPathAccess,
  derivePiNookConfigRoot,
  evaluateBashCommand,
  resolveToolDecision,
} from "../agent/extensions/ui/permission-policy.ts";
import type {
  PermissionRuleRef,
  PermissionsConfig,
  ToolDecision,
} from "../agent/extensions/ui/permission-policy.ts";
import { isSensitiveKey, redactSecretText } from "../agent/extensions/ui/secret-redaction.ts";

export interface PermissionCheckInput {
  toolName: string;
  input: Record<string, unknown>;
  inputSummary?: string;
  requester?: PermissionRequester;
  sessionId?: string;
  cwd?: string;
  timeoutMs?: number;
}

export interface PermissionCheckResult {
  id?: string;
  decision: ToolDecision;
  reason: string;
  matchedRule?: PermissionRuleRef;
  risk: "low" | "medium" | "high";
  request?: PermissionRequest;
  sandboxArgv?: string[];
}

export interface PermissionBridgeOptions {
  getAgentDir?: () => string;
  getProfileId?: () => string;
  getConfigRoot?: () => string;
  /** Resolve another profile's agentDir from a trusted profile id (profile-as-subagent / pooled RPC). */
  resolveProfileAgentDir?: (profileId: string) => string | undefined;
  /** Optional explicit config root resolver for non-active profiles. */
  resolveProfileConfigRoot?: (profileId: string) => string | undefined;
  broadcast?: (channel: string, payload: unknown) => void;
  hasRenderer?: () => boolean;
  isHeadless?: () => boolean;
}

interface PendingEntry {
  request: PermissionRequest;
  approvalKey: string;
  sessionId?: string;
  profileId?: string;
  agentDir?: string;
  configRoot?: string;
  finish: (decision: ToolDecision, reason: string, opts?: { broadcastResolved?: boolean }) => void;
}

interface ResolvedScope {
  profileId: string;
  agentDir?: string;
  configRoot?: string;
  isActive: boolean;
}

const MAX_BRIDGE_BODY = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TIMEOUT_MS = 60 * 60 * 1000;
const FILE_WRITE_TOOLS = new Set(["write", "edit", "apply_patch", "multi_edit", "notebook_edit"]);
const FILE_PATH_KEYS = ["path", "file_path", "filePath", "dir", "directory", "target"] as const;

let currentBridge: PermissionBridge | null = null;

function timingSafeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a || "");
  const right = Buffer.from(b || "");
  if (left.length !== right.length) return false;
  try {
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  try {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(body);
  } catch {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function truncateText(text: string, max = 240): string {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function redactSummary(text: string): string {
  const value = redactSecretText(String(text ?? ""), "[redacted]");
  return truncateText(value, 240);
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

function commandFromInput(input: Record<string, unknown>): string {
  const raw = input.command ?? input.cmd ?? input.script;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.map((part) => String(part ?? "")).join(" ");
  return "";
}

export function summarizeInput(toolName: string, input: Record<string, unknown>): string {
  if (toolName === "bash" || toolName === "background_process") {
    const command = commandFromInput(input);
    if (command.trim()) return redactSummary(command);
  }
  for (const key of [...FILE_PATH_KEYS, "url", "query", "pattern"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return redactSummary(value);
  }
  try {
    return redactSummary(JSON.stringify(sanitizeInputValue(input)));
  } catch {
    return "";
  }
}

function riskForTool(toolName: string): "low" | "medium" | "high" {
  try {
    const entry = buildToolCatalog([toolName]).find((item) => item.name === toolName);
    const risk = entry?.risk || "unknown";
    if (risk === "read") return "low";
    if (risk === "write" || risk === "shell") return "medium";
    return "high";
  } catch {
    return "high";
  }
}

function isHeadlessEnv(): boolean {
  return process.env.PI_NOOK_EVAL_HEADLESS === "1" || process.env.PI_NOOK_SMOKE_CLEAN === "1";
}

function approvalKeyFor(
  toolName: string,
  input: Record<string, unknown>,
  sessionId?: string,
  requester?: PermissionRequester,
  profileId?: string,
): string {
  const sid = typeof requester?.sessionId === "string" && requester.sessionId.trim() ? requester.sessionId.trim() : sessionId;
  if (!sid || sid === "global" || sid.startsWith("global:")) return "";
  const profile = String(profileId || requester?.profileId || "").trim();
  if (toolName === "bash") {
    const command = commandFromInput(input);
    if (command.trim()) return sessionApprovalKey({ sessionId: sid, profileId: profile, toolName, command });
  }
  return sessionApprovalKey({ sessionId: sid, profileId: profile, toolName, input });
}

function mostRestrictive(a: ToolDecision, b: ToolDecision): ToolDecision {
  if (a === "deny" || b === "deny") return "deny";
  if (a === "ask" || b === "ask") return "ask";
  return "allow";
}

function isSubagentStart(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "background_process") return false;
  const action = String(input.action ?? input.operation ?? "start").trim().toLowerCase();
  return !action || action === "start";
}

interface SandboxGateResult {
  decision?: ToolDecision;
  reason?: string;
  matchedRule?: PermissionRuleRef;
  sandbox: SandboxStatus;
  argv?: string[];
}

function sandboxExcludedRoots(
  config: PermissionsConfig,
  agentDir: string | undefined,
  cwd: string,
  configRoot: string | undefined,
): string[] {
  const roots: string[] = [cwd];
  for (const extra of config.sandbox.extraWritablePaths || []) {
    const value = String(extra || "").trim();
    if (value) roots.push(path.isAbsolute(value) ? value : path.resolve(cwd, value));
  }
  if (agentDir) roots.push(agentDir);
  if (configRoot) roots.push(configRoot);
  return roots;
}

function applySandboxGate(
  config: PermissionsConfig,
  agentDir: string | undefined,
  cwd: string,
  command: string,
  existingStatus?: SandboxStatus,
  configRoot?: string,
): SandboxGateResult {
  const status =
    existingStatus || detectSandboxStatus({ excludedRoots: sandboxExcludedRoots(config, agentDir, cwd, configRoot) });
  const mode = config.sandbox.mode;
  if (mode === "off") return { sandbox: status };
  if (!status.available) {
    const detail = status.detail ? ` (${status.detail})` : "";
    const message = `Sandbox backend unavailable on ${status.platform}${detail}`;
    if (config.sandbox.failClosed) {
      return {
        decision: "deny",
        reason: `${message}; blocked because failClosed is enabled`,
        matchedRule: { kind: "sandbox", decision: "deny", pattern: mode },
        sandbox: status,
      };
    }
    return { reason: `${message}; continuing without sandbox (failClosed is off)`, sandbox: status };
  }
  if (!command.trim()) return { sandbox: status };
  const result = buildSandboxArgv({
    backend: status.backend,
    executable: status.executable,
    mode,
    network: config.sandbox.network,
    cwd,
    extraWritablePaths: config.sandbox.extraWritablePaths || [],
    command,
    agentDir,
    ...(configRoot ? { configRoot } : {}),
    failClosed: config.sandbox.failClosed,
  });
  if (result.degraded || !result.argv || result.argv.length === 0) {
    const message = result.reason || "Sandbox argv could not be built";
    if (config.sandbox.failClosed) {
      return {
        decision: "deny",
        reason: `${message}; blocked because failClosed is enabled`,
        matchedRule: { kind: "sandbox", decision: "deny", pattern: mode },
        sandbox: status,
      };
    }
    return { reason: `${message}; continuing without sandbox (failClosed is off)`, sandbox: status };
  }
  return { sandbox: status, argv: result.argv };
}

export class PermissionBridge {
  private readonly options: PermissionBridgeOptions;
  private readonly token: string;
  private server: http.Server | null = null;
  private url = "";
  private started = false;
  private readonly pending = new Map<string, PendingEntry>();

  constructor(opts?: PermissionBridgeOptions) {
    this.options = opts || {};
    this.token = crypto.randomBytes(32).toString("hex");
  }

  private agentDir(): string | undefined {
    try {
      return this.options.getAgentDir?.();
    } catch {
      return undefined;
    }
  }

  private hasRenderer(): boolean {
    try {
      return this.options.hasRenderer ? Boolean(this.options.hasRenderer()) : true;
    } catch {
      return false;
    }
  }

  private isHeadless(): boolean {
    if (isHeadlessEnv()) return true;
    try {
      return Boolean(this.options.isHeadless?.());
    } catch {
      return false;
    }
  }

  private profileId(): string {
    try {
      const value = this.options.getProfileId?.();
      if (typeof value === "string" && value.trim()) return value.trim();
    } catch {
      // fall through
    }
    return "default";
  }

  private configRoot(): string | undefined {
    try {
      const value = this.options.getConfigRoot?.();
      if (typeof value === "string" && value.trim()) return value.trim();
    } catch {
      // fall through
    }
    return derivePiNookConfigRoot(this.agentDir());
  }

  private resolveRequesterScope(requesterProfileId?: string): { scope?: ResolvedScope; error?: string } {
    const activeId = this.profileId();
    const requested = typeof requesterProfileId === "string" ? requesterProfileId.trim() : "";
    if (!requested || requested === activeId) {
      const agentDir = this.agentDir();
      return {
        scope: {
          profileId: requested || activeId,
          agentDir,
          configRoot: this.configRoot() || derivePiNookConfigRoot(agentDir),
          isActive: true,
        },
      };
    }
    let resolvedAgentDir: string | undefined;
    try {
      resolvedAgentDir = this.options.resolveProfileAgentDir?.(requested);
    } catch {
      resolvedAgentDir = undefined;
    }
    if (typeof resolvedAgentDir !== "string" || !resolvedAgentDir.trim()) {
      return { error: `Unknown profile "${requested}" for permission request` };
    }
    const agentDir = path.resolve(resolvedAgentDir.trim());
    let resolvedConfigRoot: string | undefined;
    try {
      resolvedConfigRoot = this.options.resolveProfileConfigRoot?.(requested);
    } catch {
      resolvedConfigRoot = undefined;
    }
    const configRoot =
      typeof resolvedConfigRoot === "string" && resolvedConfigRoot.trim()
        ? resolvedConfigRoot.trim()
        : derivePiNookConfigRoot(agentDir);
    return { scope: { profileId: requested, agentDir, configRoot, isActive: false } };
  }

  private broadcast(channel: string, payload: unknown): void {
    try {
      this.options.broadcast?.(channel, payload);
    } catch {
      // Broadcast failures must never break the permission flow.
    }
  }

  getInfo(): { url: string; token: string } | null {
    if (!this.started || !this.url) return null;
    return { url: this.url, token: this.token };
  }

  getPending(): PermissionRequest[] {
    return Array.from(this.pending.values()).map((entry) => entry.request);
  }

  getPendingRequests(): PermissionRequest[] {
    return this.getPending();
  }

  /** Snapshot for `permissions:get` including still-pending requests (renderer hydration). */
  augmentSnapshot(snapshot: PermissionsSnapshot): PermissionsSnapshot {
    return { ...snapshot, pendingRequests: this.getPending() };
  }

  getSnapshot(agentDir?: string): PermissionsSnapshot {
    return this.augmentSnapshot(getPermissionsSnapshot(agentDir ?? this.agentDir()));
  }

  pendingCount(): number {
    return this.pending.size;
  }

  grantSessionApproval(key: string, sessionId?: string, profileId?: string): void {
    grantStoreSessionApproval(key, sessionId, profileId);
  }

  clearSessionApprovals(sessionId?: string, profileId?: string): void {
    clearStoreSessionApprovals(sessionId, profileId);
  }

  /** Deny and drop pending requests owned by a profile/agentDir (e.g. profile deletion). */
  denyPendingForScope(scope: { profileId?: string; agentDir?: string }, reason = "Requesting profile no longer exists"): number {
    const targetProfile = typeof scope.profileId === "string" ? scope.profileId.trim() : "";
    const targetDir =
      typeof scope.agentDir === "string" && scope.agentDir.trim() ? path.resolve(scope.agentDir) : "";
    let dropped = 0;
    for (const entry of Array.from(this.pending.values())) {
      const profileMatch = Boolean(targetProfile && entry.profileId === targetProfile);
      const dirMatch = Boolean(targetDir && entry.agentDir && path.resolve(entry.agentDir) === targetDir);
      if (!profileMatch && !dirMatch) continue;
      dropped += 1;
      try {
        entry.finish("deny", reason);
      } catch {
        // pending cleanup must not fail profile deletion
      }
    }
    return dropped;
  }

  private profileDirUsable(agentDir: string | undefined): boolean {
    const dir = typeof agentDir === "string" ? agentDir.trim() : "";
    if (!dir) return false;
    try {
      return statSync(dir).isDirectory();
    } catch {
      return false;
    }
  }

  notifyChanged(snapshot?: PermissionsSnapshot): void {
    let next = snapshot;
    if (!next) {
      try {
        next = getPermissionsSnapshot(this.agentDir());
      } catch {
        return;
      }
    }
    this.broadcast("permissions:changed", this.augmentSnapshot(next));
  }

  respond(response: PermissionResponse): { ok: boolean; error?: string } {
    if (!isPlainObject(response)) return { ok: false, error: "Invalid permission response" };
    const id = typeof response.id === "string" ? response.id.trim() : "";
    const action = typeof response.action === "string" ? response.action : "";
    if (!id) return { ok: false, error: "Response id is required" };
    const entry = this.pending.get(id);
    if (!entry) return { ok: false, error: `No pending permission request with id "${id}"` };
    // Responding to a stale prompt for a deleted profile must fail closed and
    // never persist rules into (or recreate) the missing directory.
    const targetAgentDir = entry.agentDir ?? this.agentDir();
    if (!this.profileDirUsable(targetAgentDir)) {
      entry.finish("deny", "Requesting profile no longer exists");
      return { ok: false, error: "Requesting profile no longer exists" };
    }

    if (action === "deny") {
      entry.finish("deny", "Denied by user");
      return { ok: true };
    }
    if (action === "allow-once") {
      entry.finish("allow", "Approved once by user");
      return { ok: true };
    }
    if (action === "allow-session") {
      if (entry.approvalKey && entry.sessionId) {
        grantStoreSessionApproval(entry.approvalKey, entry.sessionId, entry.profileId);
        entry.finish("allow", "Approved for this session");
      } else {
        entry.finish("allow", "Approved once by user (no session identity)");
      }
      return { ok: true };
    }
    if (action === "always-allow-tool" || action === "always-allow-command") {
      const payload: PermissionResponse = {
        ...response,
        id,
        action,
        toolName:
          typeof response.toolName === "string" && response.toolName.trim()
            ? response.toolName
            : entry.request.toolName,
      };
      // Always-allow rules persist to the requester profile only (never the
      // currently active profile when a background profile request is pending).
      const result = applyPermissionResponse(payload, { agentDir: targetAgentDir });
      if (!result.ok) return { ok: false, error: result.error || "Failed to persist permission rule" };
      entry.finish("allow", action === "always-allow-tool" ? "Always allowed for this tool" : "Always allowed for this command");
      if ((entry.profileId || this.profileId()) === this.profileId()) this.notifyChanged();
      return { ok: true };
    }
    return { ok: false, error: `Unsupported permission action: ${action || "(empty)"}` };
  }

  async check(payload: PermissionCheckInput, signal?: AbortSignal): Promise<PermissionCheckResult> {
    const raw = isPlainObject(payload) ? payload : ({} as Record<string, unknown>);
    const toolName = String((raw as any).toolName ?? "").trim();
    const input: Record<string, unknown> = isPlainObject((raw as any).input) ? (raw as any).input : {};
    const requester: PermissionRequester = isPlainObject((raw as any).requester)
      ? ({ ...(raw as any).requester } as PermissionRequester)
      : {};
    const sessionId =
      typeof requester.sessionId === "string" && requester.sessionId.trim()
        ? requester.sessionId.trim()
        : typeof (raw as any).sessionId === "string" && (raw as any).sessionId.trim()
          ? (raw as any).sessionId.trim()
          : undefined;
    const cwd = String((raw as any).cwd || requester.cwd || process.cwd());
    const risk = riskForTool(toolName);

    if (!toolName) {
      return { decision: "deny", reason: "Permission check requires toolName", risk: "high" };
    }

    // Resolve the requester's profile scope: missing/active ids use the active
    // profile; a non-empty unknown profile id fails closed.
    const resolvedScope = this.resolveRequesterScope(requester.profileId);
    if (!resolvedScope.scope) {
      return {
        decision: "deny",
        reason: resolvedScope.error || "Unknown profile for permission request",
        matchedRule: { kind: "mode", decision: "deny", pattern: "profile:unknown" },
        risk,
      };
    }
    const scope = resolvedScope.scope;
    const profileId = scope.profileId;
    const agentDir = scope.agentDir;
    const configRoot = scope.configRoot;
    const config = loadPermissionsConfig(agentDir);
    const rawPhase = (raw as any).phase;
    const phase = rawPhase === "ask" || rawPhase === "plan" || rawPhase === "build" ? rawPhase : undefined;
    const rawDelegation = (raw as any).delegation;
    const delegation =
      rawDelegation === "sole" || rawDelegation === "swarm" || rawDelegation === "unavailable"
        ? rawDelegation
        : undefined;
    const toolEval = resolveToolDecision(toolName, config, { phase, delegation, cwd, input });
    const explicitToolRule = toolEval.rule?.kind === "tool";

    let decision: ToolDecision = toolEval.decision;
    let reason: string = toolEval.reason;
    let matchedRule: PermissionRuleRef | undefined = toolEval.rule;

    // 1) Tool-specific evaluation.
    const isFileTool = toolName === "read" || toolName === "grep" || toolName === "find" || toolName === "ls" || FILE_WRITE_TOOLS.has(toolName);

    if (toolName === "bash" || toolName === "background_process") {
      const startProcess = isSubagentStart(toolName, input);
      const command = commandFromInput(input);
      if (toolName === "bash" || startProcess) {
        if (decision !== "deny" && command.trim()) {
          const bash = evaluateBashCommand(command, config, { agentDir, configRoot, cwd });
          if (bash.decision === "deny") {
            decision = "deny";
            reason = bash.reason;
            matchedRule = { kind: "bash", decision: "deny" };
          } else if (explicitToolRule) {
            // Explicit allow/ask/deny rule wins over the bash heuristic; deny was handled above.
            decision = toolEval.decision;
            reason = toolEval.reason;
            matchedRule = toolEval.rule;
          } else {
            decision = bash.decision;
            reason = bash.reason;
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
        // background_process start with an explicit cwd is subject to path guards.
        if (decision !== "deny" && toolName === "background_process" && startProcess) {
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
      } else {
        // Read-only background process inspection (list/status/logs/wait/stop).
        if (decision !== "deny" && !explicitToolRule) {
          if (config.mode === "smart" || config.mode === "never-ask") {
            decision = "allow";
            reason = `Auto-allowed background process action in ${config.mode} mode`;
            matchedRule = { kind: "mode", pattern: config.mode, decision: "allow" };
          }
        }
      }
    } else if (isFileTool) {
      if (decision !== "deny") {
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
    }

    // 2) Sandbox gate for shell-like tools.
    let sandboxStatus: SandboxStatus | undefined;
    let sandboxArgv: string[] | undefined;
    const shellTool = toolName === "bash" || (toolName === "background_process" && isSubagentStart(toolName, input));
    if (shellTool && config.sandbox.mode !== "off" && decision !== "deny") {
      const command = commandFromInput(input);
      const gate = applySandboxGate(config, agentDir, cwd, command, sandboxStatus, configRoot);
      sandboxStatus = gate.sandbox;
      if (gate.decision === "deny") {
        decision = "deny";
        reason = gate.reason || "Sandbox unavailable";
        matchedRule = gate.matchedRule;
      } else {
        if (gate.argv && gate.argv.length > 0) sandboxArgv = gate.argv;
        if (gate.reason && decision === "allow") reason = `${reason} (${gate.reason})`;
      }
    }

    const baseRisk = risk;
    if (decision === "allow") {
      return {
        decision: "allow",
        reason,
        matchedRule,
        risk: baseRisk,
        ...(sandboxArgv ? { sandboxArgv } : {}),
      };
    }
    if (decision === "deny") {
      return { decision: "deny", reason, matchedRule, risk: baseRisk };
    }

    // 3) Decision is "ask": session approvals, headless/no-renderer fast deny, then user prompt.
    const approvalKey = approvalKeyFor(toolName, input, sessionId, requester, profileId);
    if (approvalKey && hasSessionApproval(approvalKey)) {
      return {
        decision: "allow",
        reason: "Approved for this session",
        matchedRule: { kind: "mode", pattern: "session-approval", decision: "allow" },
        risk: baseRisk,
        ...(sandboxArgv ? { sandboxArgv } : {}),
      };
    }

    const headless = this.isHeadless();
    const hasRenderer = this.hasRenderer();
    if (headless || !hasRenderer) {
      const why = headless ? "headless/eval environment" : "no renderer window available";
      return {
        decision: "deny",
        reason: `${reason} (auto-denied: ${why})`,
        matchedRule,
        risk: baseRisk,
      };
    }

    const statusForRequest =
      sandboxStatus || detectSandboxStatus({ excludedRoots: sandboxExcludedRoots(config, agentDir, cwd, configRoot) });
    const id = crypto.randomUUID();
    const summarySource = typeof (raw as any).inputSummary === "string" && (raw as any).inputSummary.trim()
      ? (raw as any).inputSummary
      : summarizeInput(toolName, input);
    const request: PermissionRequest = {
      id,
      toolName,
      input: sanitizeInputValue(input) as Record<string, unknown>,
      inputSummary: redactSummary(summarySource),
      risk: baseRisk,
      reason: redactSummary(reason),
      ...(matchedRule ? { matchedRule } : {}),
      requester: {
        ...requester,
        ...(profileId ? { profileId } : {}),
        ...(cwd ? { cwd: requester.cwd || cwd } : {}),
        ...(sessionId ? { sessionId: requester.sessionId || sessionId } : {}),
      },
      createdAt: Date.now(),
      sandbox: statusForRequest,
    };

    const requestedTimeout =
      typeof (raw as any).timeoutMs === "number" && Number.isFinite((raw as any).timeoutMs) && (raw as any).timeoutMs > 0
        ? (raw as any).timeoutMs
        : DEFAULT_TIMEOUT_MS;
    const timeoutMs = Math.max(1, Math.min(Math.floor(requestedTimeout), MAX_TIMEOUT_MS));

    return await new Promise<PermissionCheckResult>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      let onAbort: (() => void) | null = null;

      const finish = (finalDecision: ToolDecision, finalReason: string, opts?: { broadcastResolved?: boolean }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        timer = null;
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
        if (this.pending.get(id) === entry) this.pending.delete(id);
        if (opts?.broadcastResolved !== false) {
          this.broadcast("permissions:resolved", { id, decision: finalDecision });
        }
        resolve({
          id,
          decision: finalDecision,
          reason: finalReason,
          matchedRule,
          risk: baseRisk,
          request,
          ...(finalDecision === "allow" && sandboxArgv ? { sandboxArgv } : {}),
        });
      };

      const entry: PendingEntry = {
        request,
        approvalKey,
        sessionId,
        profileId,
        agentDir,
        configRoot,
        finish,
      };

      this.pending.set(id, entry);
      this.broadcast("permissions:request", request);

      if (signal) {
        if (signal.aborted) {
          finish("deny", "Permission request aborted");
          return;
        }
        onAbort = () => finish("deny", "Permission request aborted");
        signal.addEventListener("abort", onAbort, { once: true });
      }

      timer = setTimeout(() => {
        const label = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`;
        finish("deny", `Permission request timed out after ${label}`);
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    });
  }

  private async readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return await new Promise((resolve, reject) => {
      let total = 0;
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BRIDGE_BODY) {
          reject(new Error("Request body too large"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          resolve({});
          return;
        }
        try {
          const parsed = JSON.parse(raw);
          if (!isPlainObject(parsed)) {
            reject(new Error("JSON body must be an object"));
            return;
          }
          resolve(parsed);
        } catch {
          reject(new Error("Invalid JSON body"));
        }
      });
      req.on("error", (error) => reject(error));
    });
  }

  private checkAuth(req: http.IncomingMessage): boolean {
    const header = String(req.headers.authorization || "");
    if (!header.startsWith("Bearer ")) return false;
    return timingSafeEqualText(header.slice("Bearer ".length), this.token);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.checkAuth(req)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }
    const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
    const method = String(req.method || "GET").toUpperCase();
    try {
      if (method === "GET" && url.pathname === "/status") {
        sendJson(res, 200, { pending: this.pendingCount(), hasRenderer: this.hasRenderer() });
        return;
      }
      if (method === "POST" && url.pathname === "/check") {
        const body = await this.readBody(req);
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });
        const result = await this.check(body as unknown as PermissionCheckInput, controller.signal);
        if (!res.writableEnded) sendJson(res, 200, result);
        return;
      }
      if (method === "POST" && url.pathname === "/resolve") {
        const body = await this.readBody(req);
        const result = this.respond(body as unknown as PermissionResponse);
        sendJson(res, 200, result);
        return;
      }
      sendJson(res, 404, { ok: false, error: `Unknown permissions bridge route: ${method} ${url.pathname}` });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  start(): Promise<{ url: string; token: string }> {
    if (this.started && this.url) return Promise.resolve({ url: this.url, token: this.token });
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch(() => {
          sendJson(res, 500, { ok: false, error: "Internal permissions bridge error" });
        });
      });
      server.on("error", (error) => reject(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        this.server = server;
        this.url = `http://127.0.0.1:${port}`;
        this.started = true;
        try {
          server.unref();
        } catch {
          // best effort
        }
        resolve({ url: this.url, token: this.token });
      });
    });
  }

  stop(): void {
    const server = this.server;
    this.server = null;
    this.started = false;
    this.url = "";
    for (const entry of Array.from(this.pending.values())) {
      try {
        entry.finish("deny", "Permission bridge stopped");
      } catch {
        // ignore
      }
    }
    this.pending.clear();
    if (server) {
      try {
        (server as any).closeAllConnections?.();
      } catch {
        // best effort
      }
      try {
        server.close();
      } catch {
        // best effort
      }
    }
  }
}

export function getPermissionBridge(): PermissionBridge | null {
  return currentBridge;
}

export function setPermissionBridge(bridge: PermissionBridge | null): void {
  currentBridge = bridge;
}

export async function startPermissionBridge(opts?: PermissionBridgeOptions): Promise<{ url: string; token: string }> {
  if (currentBridge) {
    const info = currentBridge.getInfo();
    if (info) return info;
    currentBridge.stop();
    currentBridge = null;
  }
  const bridge = new PermissionBridge(opts);
  const info = await bridge.start();
  currentBridge = bridge;
  return info;
}
