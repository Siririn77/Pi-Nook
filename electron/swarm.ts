/**
 * Swarm runtime — orchestrates isolated Pi subagent processes for Pi Nook.
 *
 * The active agent session talks to this runtime through a loopback HTTP bridge
 * (PI_NOOK_SWARM_URL + PI_NOOK_SWARM_TOKEN) from agent/extensions/swarm.ts.
 * The Electron renderer observes the same state through IPC (swarm:*).
 *
 * Guarantees:
 *  - child Pi processes run with their own sessions under <sessionRoot>/swarm
 *  - concurrency cap (default 4, max 8), DAG dependencies, depth limit (default 2)
 *  - per-task timeout, token/cost budgets, cascading cancellation
 *  - role policies: readonly roles never receive edit/write tools
 *  - isolation modes: shared | readonly | worktree (git worktree, auto-cleaned)
 *  - nested spawning is disabled by default (children do not receive bridge env)
 */

import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { PiRpc } from "./pi-rpc.ts";
import { resolveSessionRoot } from "./pi-binary.ts";
import type { ResolvedPiRuntime } from "./pi-runtime.ts";
import { CheckpointService } from "./checkpoints.ts";
import { READONLY_DELEGATION_ROLES, READONLY_DELEGATION_TOOLS } from "../agent/extensions/ui/runtime-state.ts";
import { applyWorktreeChanges, findWorktreeConflicts, getWorktreeDiff, listWorktreeChangedFiles, type ApplyWorktreeResult, type WorktreeDiffResult } from "./swarm-apply.ts";
import { generateSwarmNames, stableSwarmName } from "./swarm-names.ts";
import { readSwarmTranscript, type SwarmTranscriptResult } from "./swarm-transcript.ts";
import { getPermissionBridge } from "./permissions-bridge.ts";

export type SwarmIsolation = "shared" | "readonly" | "worktree";
export type SwarmAgentStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "aborted"
  | "cancelled"
  | "recalled"
  | "skipped";
export type SwarmGroupStatus = "running" | "completed" | "failed" | "cancelled" | "aborted";

export interface SwarmUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface SwarmAgentRequest {
  id?: string;
  task: string;
  role?: string;
  model?: string;
  provider?: string;
  thinking?: string;
  isolation?: SwarmIsolation;
  cwd?: string;
  profile?: string;
  dependsOn?: string[];
  tools?: string[];
  timeoutMs?: number;
}

export interface SwarmRunRequest {
  title?: string;
  cwd: string;
  sessionId?: string;
  sessionPath?: string;
  depth?: number;
  /** Parent agent mode forwarded by the swarm extension: build | ask | plan. */
  phase?: string;
  /** Parent delegation state forwarded by the swarm extension: swarm | sole | unavailable. */
  delegation?: string;
  tasks: SwarmAgentRequest[];
  concurrency?: number;
  maxDepth?: number;
  budgetTokens?: number;
  budgetCostUsd?: number;
  timeoutMs?: number;
  model?: string;
  provider?: string;
  thinking?: string;
}

export interface SwarmInterimSummary {
  at: number;
  turns: number;
  text: string;
}

export interface SwarmFinalReport {
  outcome: string;
  changes: string[];
  verification: string[];
  evidence: string[];
  risks: string[];
  nextSteps: string[];
  structured: boolean;
}

export interface SwarmTimelineEvent {
  seq: number;
  groupId: string;
  agentId?: string;
  displayName?: string;
  recordType: string;
  timestamp: number;
  role?: string;
  toolName?: string;
  toolCallId?: string;
  argsPreview?: string;
  argsTruncated?: boolean;
  toolCalls?: number;
  usage?: SwarmUsage;
  cost?: number;
  stopReason?: string;
  errorMessage?: string;
  isError?: boolean;
  message?: string;
  textPreview?: string;
  extensionMs?: number;
  extensionCount?: number;
  timeoutMs?: number;
  provisional?: string;
  status?: string;
  reason?: string;
  partial?: boolean;
  attempt?: number;
  maxAttempts?: number;
  delayMs?: number;
}

export interface SwarmAgentState {
  id: string;
  groupId: string;
  index: number;
  displayName: string;
  task: string;
  role: string;
  profileId?: string;
  profileName?: string;
  agentDir?: string;
  phase?: string;
  readOnly?: boolean;
  model?: string;
  provider?: string;
  thinking?: string;
  isolation: SwarmIsolation;
  requestedIsolation?: SwarmIsolation;
  isolationFallback?: string;
  tools: string[];
  cwd: string;
  effectiveCwd?: string;
  worktreePath?: string;
  worktreeRepoRoot?: string;
  /** Base commit SHA captured when the worktree was created (diff/apply anchor). */
  worktreeBaseSha?: string;
  worktreeAvailable?: boolean;
  applied?: boolean;
  appliedFiles?: string[];
  discarded?: boolean;
  dependsOn: string[];
  status: SwarmAgentStatus;
  depth: number;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  tokens: SwarmUsage;
  cost: number;
  turns: number;
  toolCalls: number;
  lastText: string;
  output: string;
  error?: string;
  stopReason?: string;
  errorMessage?: string;
  recallReason?: string;
  retryCount?: number;
  maxRetries?: number;
  sessionPath?: string;
  changedFiles: string[];
  activity?: string;
  timeoutMs?: number;
  deadlineAt?: number;
  deadlineExceededAt?: number;
  awaitingDecision?: boolean;
  extensionCount?: number;
  provisionalText?: string;
  interimSummaries?: SwarmInterimSummary[];
  briefWarnings?: string[];
  finalReport?: SwarmFinalReport;
  reportWarnings?: string[];
  outputPreview?: string;
}

export interface SwarmApplyGroupResult {
  ok: boolean;
  appliedFiles: string[];
  appliedAgents: string[];
  safetyCheckpointId?: string;
  conflicts?: string[];
  error?: string;
  group?: SwarmGroupState;
}

export interface SwarmGroupState {
  id: string;
  title: string;
  cwd: string;
  profileId?: string;
  agentDir?: string;
  sessionId?: string;
  sessionPath?: string;
  phase?: string;
  readOnly?: boolean;
  createdAt: number;
  updatedAt: number;
  endedAt?: number;
  status: SwarmGroupStatus;
  concurrency: number;
  maxDepth: number;
  depth: number;
  tokenBudget?: number;
  costBudgetUsd?: number;
  tokens: SwarmUsage;
  cost: number;
  error?: string;
  awaitingDecision?: boolean;
  partial?: boolean;
  agents: SwarmAgentState[];
}

interface InternalAgent extends SwarmAgentState {
  _finishing?: boolean;
  _finished?: boolean;
  _cancel?: { status: SwarmAgentStatus; reason: string };
  _partialText?: string;
  _handle?: RunningHandle;
  _timeoutMs?: number;
  _retryReason?: string;
}

interface InternalGroup extends SwarmGroupState {
  agents: InternalAgent[];
  _cancelled?: boolean;
  _cancelReason?: string;
  _budgetError?: string;
  _finishing?: boolean;
  _finished?: boolean;
  _stateTimer?: ReturnType<typeof setTimeout>;
  _response?: ServerResponse;
  _streamOwner?: boolean;
  _resolveRun?: (group: SwarmGroupState) => void;
  _activeCount: number;
  _recalled?: boolean;
  _events?: SwarmTimelineEvent[];
  _seq?: number;
}

interface RunningHandle {
  child: PiRpc;
  agent: InternalAgent;
  group: InternalGroup;
  startedAt: number;
  timeoutTimer?: ReturnType<typeof setTimeout>;
  promptDir?: string;
  worktreeRepoRoot?: string;
  aborting?: boolean;
  runtime: ResolvedPiRuntime;
  effectiveCwd: string;
  retrying?: boolean;
}

export interface SwarmRuntimeOptions {
  getAgentDir: () => string;
  resolveRuntime: (cwd: string, agentDir: string) => ResolvedPiRuntime;
  /** Resolve a profile id/name to its runtime dir; null when unknown. */
  resolveProfile?: (ref: string) => { id: string; name: string; agentDir: string } | null;
  /** Active profile id (used for group ownership and history defaults). */
  getProfileId?: () => string;
  onState?: (groups: SwarmGroupState[]) => void;
  onRecord?: (record: Record<string, any>) => void;
  checkpoints?: CheckpointService;
  log?: (message: string) => void;
  /** Interval for NDJSON keepalive lines on long-lived streams (default 15s). */
  streamHeartbeatMs?: number;
}

const MAX_TASKS = 64;
const MAX_CONCURRENCY = 8;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_MAX_DEPTH = 2;
const DEFAULT_TASK_TIMEOUT_MS = 900_000;
const MAX_TASK_TIMEOUT_MS = 3_600_000;
const SWARM_MAX_PROVIDER_RETRIES = 3;
const SWARM_PROVIDER_RETRY_BASE_DELAY_MS = 2_000;
const SWARM_PROVIDER_RETRY_MAX_DELAY_MS = 10_000;
const SWARM_STREAM_HEARTBEAT_MS = 15_000;
const MAX_OUTPUT_CHARS = 50_000;
const SNAPSHOT_OUTPUT_CHARS = 12_000;
const STATE_OUTPUT_PREVIEW_CHARS = 2_000;
const MAX_GROUP_EVENTS = 200;
const MAX_EVENT_ARGS_CHARS = 2_048;
const MAX_EVENT_TEXT_CHARS = 2_000;
const MAX_GROUPS = 30;
// 64 tasks * 60,000 chars max brief plus JSON/control overhead fits comfortably.
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const READONLY_TOOLS = ["read", "grep", "find", "ls"];
const SWARM_READONLY_ALLOWED_ROLES = new Set<string>(READONLY_DELEGATION_ROLES);
const SWARM_READONLY_TOOL_ALLOWLIST = READONLY_DELEGATION_TOOLS;
const SWARM_READONLY_TOOL_SET = new Set<string>(SWARM_READONLY_TOOL_ALLOWLIST);
// Subagent tool exclusions are passed as one comma-separated --exclude-tools
// argument (Pi CLI overwrites repeated flags). Equivalent per-flag forms from
// earlier revisions: "--exclude-tools", "plugins"; "--exclude-tools", "routines"; "--exclude-tools", "propose_edit"; "--exclude-tools", "ide"; "--exclude-tools", "nook_config".
const BASE_EXCLUDED_SUBAGENT_TOOLS = ["plugins", "routines", "propose_edit", "ide", "nook_config"];
const READONLY_EXCLUDED_SUBAGENT_TOOLS = [
  "edit",
  "write",
  "bash",
  "powershell",
  "multi_edit",
  "apply_patch",
  "notebook_edit",
  "background_process",
  "todo",
  "memory",
  "plan",
  "theme",
  "browser",
  "browser_*",
  "swarm",
  "subagent",
  "swarm_control",
  "chat-control",
  "checkpoints",
  "lsp",
  "processes",
  "context",
  "mcp-control",
  "mcp__*",
];
const VALID_TOOLS = new Set([
  "read",
  "bash",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
  "todo",
  "plan",
  "memory",
]);
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const VALID_PHASES = new Set(["ask", "plan", "build"]);
const VALID_DELEGATION_STATES = new Set(["swarm", "sole", "unavailable"]);

/** Structured validation failure surfaced as HTTP 400 with `code` in JSON. */
export class SwarmValidationError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "SwarmValidationError";
    this.code = code;
    this.status = status;
  }
}

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

// Provider failures in subagents are retried at two layers:
//  - Pi's agent-session auto-retry (default 3 attempts, inside one child process)
//  - this SwarmRuntime outer loop, which restarts the task in a fresh Pi child
//    when the first layer gives up, does not classify the error as retryable,
//    or the child process exits unexpectedly.
// Only clearly deterministic failures are excluded; unknown provider errors
// are treated as transient so a subagent never loses a task to one.
const NON_RETRYABLE_SUBAGENT_ERROR = new RegExp(
  [
    "insufficient[_ ]quota",
    "quota exceeded",
    "out of budget",
    "billing",
    "payment required",
    "unauthori[sz]ed",
    "forbidden",
    "invalid api key",
    "api key (?:is )?(?:missing|invalid|not set|not configured)",
    "no api key",
    "authentication (?:failed|error)",
    "permission denied",
    "model[_ ]not[_ ]found",
    "model .{0,120}not found",
    "does not exist",
    "context (?:length|window)",
    "maximum context",
    "prompt is too long",
    "too many tokens",
    "request too large",
    "context[_ ]overflow",
    "context overflow",
    "invalid[_ ]request",
    "bad request",
    "malformed request",
    "unsupported model",
    "(?<![a-z0-9])(?:401|403|404)(?![a-z0-9])",
  ].join("|"),
  "i",
);

function isRetryableSubagentProviderError(errorMessage: string | undefined): boolean {
  const text = String(errorMessage || "").trim();
  if (!text) return true;
  return !NON_RETRYABLE_SUBAGENT_ERROR.test(text);
}

interface RolePolicy {
  tools: string[];
  isolation: SwarmIsolation;
  description: string;
}

const ROLE_POLICIES: Record<string, RolePolicy> = {
  researcher: {
    tools: [...SWARM_READONLY_TOOL_ALLOWLIST],
    isolation: "readonly",
    description: "Read-only investigation: explores files, searches symbols, uses read-only web research and summarizes findings.",
  },
  reviewer: {
    tools: [...SWARM_READONLY_TOOL_ALLOWLIST],
    isolation: "readonly",
    description: "Read-only code review: checks diffs, risks, tests and gives concrete feedback.",
  },
  tester: {
    tools: ["read", "bash", "grep", "find", "ls"],
    isolation: "worktree",
    description: "Runs tests, builds and inspections in an isolated worktree without editing source files.",
  },
  coder: {
    tools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
    isolation: "worktree",
    description: "Implements changes with edit/write/bash inside an isolated worktree by default.",
  },
};

const ROLE_ALIASES: Record<string, string> = {
  explore: "researcher",
  explorer: "researcher",
  research: "researcher",
  analyst: "researcher",
  analysis: "researcher",
  review: "reviewer",
  qa: "tester",
  test: "tester",
  dev: "coder",
  developer: "coder",
  implementer: "coder",
  implement: "coder",
  builder: "coder",
  worker: "coder",
};

function emptyUsage(): SwarmUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeRole(raw: unknown): { role: string; policy: RolePolicy } | { error: string } {
  const key = String(raw ?? "coder").trim().toLowerCase();
  const mapped = ROLE_ALIASES[key] || key;
  const policy = ROLE_POLICIES[mapped];
  if (!policy) {
    return { error: `Unknown role "${key}". Available roles: ${Object.keys(ROLE_POLICIES).join(", ")}.` };
  }
  return { role: mapped, policy };
}

function normalizeIsolation(raw: unknown): SwarmIsolation | undefined | { error: string } {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const value = String(raw).trim().toLowerCase();
  if (value === "shared" || value === "readonly" || value === "worktree") return value;
  return { error: `Invalid isolation "${String(raw)}". Use shared, readonly, or worktree.` };
}

function resolveTools(
  role: string,
  policy: RolePolicy,
  requestedTools: unknown,
  effectiveIsolation: SwarmIsolation,
  readOnlyPhase = false,
): string[] | { error: string; code?: string } {
  // Read-only roles and read-only isolation get the read-only inspection +
  // read-only web allowlist in every phase (including Build).
  const readonlyRole = policy.isolation === "readonly";
  const enforceReadOnly = readOnlyPhase || readonlyRole || effectiveIsolation === "readonly";
  const scopeLabel = readOnlyPhase ? "Ask/Plan read-only delegation" : `Read-only role "${role}"`;
  if ((readOnlyPhase || readonlyRole) && requestedTools !== undefined && requestedTools !== null) {
    if (!Array.isArray(requestedTools) || requestedTools.length === 0) {
      return {
        code: "SWARM_READONLY_TOOL_REJECTED",
        error: `${scopeLabel} tools must be a non-empty array of read-only inspection tools (${SWARM_READONLY_TOOL_ALLOWLIST.join(", ")})`,
      };
    }
  }
  let tools: string[];
  if (Array.isArray(requestedTools) && requestedTools.length > 0) {
    const cleaned = requestedTools
      .map((tool) => String(tool ?? "").trim())
      .filter((tool) => tool.length > 0);
    if (cleaned.length === 0) {
      return {
        code: enforceReadOnly ? "SWARM_READONLY_TOOL_REJECTED" : undefined,
        error: "tools must be a non-empty array of tool names",
      };
    }
    if (cleaned.length > 16) {
      return {
        code: enforceReadOnly ? "SWARM_READONLY_TOOL_REJECTED" : undefined,
        error: "tools must contain at most 16 entries",
      };
    }
    for (const tool of cleaned) {
      if (enforceReadOnly) {
        if (!SWARM_READONLY_TOOL_SET.has(tool)) {
          return {
            code: "SWARM_READONLY_TOOL_REJECTED",
            error: `${scopeLabel} only allows read-only inspection tools (${SWARM_READONLY_TOOL_ALLOWLIST.join(", ")}); tool "${tool}" is rejected`,
          };
        }
      } else if (!VALID_TOOLS.has(tool)) {
        return { error: `Unknown or disallowed tool "${tool}". Allowed: ${[...VALID_TOOLS].join(", ")}.` };
      }
    }
    tools = [...new Set(cleaned)];
  } else {
    tools = enforceReadOnly ? [...SWARM_READONLY_TOOL_ALLOWLIST] : [...policy.tools];
  }

  if (enforceReadOnly) {
    // Defense in depth: only read-only inspection and read-only web tools are
    // exposed; edit/write/bash/memory/todo/plan and other mutating tools never
    // reach a read-only role or isolation child.
    tools = tools.filter((tool) => SWARM_READONLY_TOOL_SET.has(tool));
    if (tools.length === 0) tools = [...SWARM_READONLY_TOOL_ALLOWLIST];
  }
  // Never allow recursive delegation from a child (nested spawning is off by default).
  tools = tools.filter((tool) => tool !== "swarm" && tool !== "subagent" && tool !== "swarm_control");
  if (tools.length === 0) tools = enforceReadOnly ? [...SWARM_READONLY_TOOL_ALLOWLIST] : [...READONLY_TOOLS];
  return [...new Set(tools)];
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as any).type === "text" && typeof (block as any).text === "string") {
      if ((block as any).text.trim()) parts.push((block as any).text);
    }
  }
  return parts.join("\n\n");
}

function countToolCalls(content: unknown): number {
  if (!Array.isArray(content)) return 0;
  let count = 0;
  for (const block of content) {
    if (block && typeof block === "object" && (block as any).type === "toolCall") count += 1;
  }
  return count;
}

function parseModelSpec(spec: unknown): { provider?: string; model?: string } {
  if (typeof spec !== "string") return {};
  const raw = spec.trim();
  if (!raw) return {};
  const slash = raw.indexOf("/");
  if (slash > 0 && slash < raw.length - 1) {
    return { provider: raw.slice(0, slash), model: raw.slice(slash + 1) };
  }
  return { model: raw };
}

function analyzeBrief(task: string): string[] {
  const text = String(task ?? "").trim();
  const warnings: string[] = [];
  if (text.length < 120) {
    warnings.push("brief is very short — add goal, context, exact paths, deliverable and verification");
  }
  const hasPath = /(?:^|[\s`'"(])(?:[\w.-]+\/)+[\w.-]+|\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|css|html|py|rs|go|sh|yml|yaml|sql|txt)\b/.test(text);
  if (!hasPath) warnings.push("no exact paths or file anchors mentioned");
  if (!/(?:deliverable|output format|return format|report format|expected output|format:)/i.test(text)) {
    warnings.push("no deliverable / output format specified");
  }
  if (!/(?:verification|verify|definition of done|acceptance criteria|tests?|typecheck|build|checks?)/i.test(text)) {
    warnings.push("no verification / definition of done specified");
  }
  if (!/(?:constraints?|non-?goals?|do not|don't|must not|out of scope|scope constraints?|avoid)/i.test(text)) {
    warnings.push("no constraints or non-goals specified");
  }
  return warnings;
}

type ReportField = "outcome" | "changes" | "verification" | "evidence" | "risks" | "nextSteps";

function reportFieldFor(label: string): ReportField {
  const normalized = label.toLowerCase().replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  if (normalized.startsWith("outcome")) return "outcome";
  if (normalized.startsWith("change")) return "changes";
  if (normalized.startsWith("verification")) return "verification";
  if (normalized.startsWith("evidence")) return "evidence";
  if (normalized.startsWith("risk") || normalized.startsWith("blocker")) return "risks";
  return "nextSteps";
}

function extractFinalReport(output: string): SwarmFinalReport | undefined {
  const text = String(output ?? "").trim();
  if (!text) return undefined;
  const fields: Record<ReportField, string[]> = {
    outcome: [],
    changes: [],
    verification: [],
    evidence: [],
    risks: [],
    nextSteps: [],
  };
  const headingRe = /^(?:#{1,6}\s*)?(?:\*\*)?(Outcome|Changes|Verification|Evidence|Risks?\s*(?:\/\s*Blockers?)?|Blockers?|Recommended\s+Next\s+Steps|Next\s+Steps)(?:\*\*)?\s*:?\s*(.*)$/i;
  const finalRe = /^(?:#{1,6}\s*)?(?:\*\*)?Final\s+Report(?:\*\*)?\s*:?\s*$/i;
  let current: ReportField | null = null;
  let markers = 0;
  const lines = text.slice(0, 40_000).split(/\r?\n/);
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;
    line = line.replace(/^[-*•]\s+/, "").replace(/^\d+[.)]\s+/, "").trim();
    const finalMatch = finalRe.exec(line);
    if (finalMatch) {
      current = null;
      markers += 1;
      continue;
    }
    const heading = headingRe.exec(line);
    if (heading) {
      current = reportFieldFor(heading[1]);
      markers += 1;
      const rest = String(heading[2] || "").replace(/^[-*•]\s+/, "").trim();
      if (rest) fields[current].push(rest);
      continue;
    }
    if (current) fields[current].push(line);
  }
  const structured = markers >= 2;
  const clean = (values: string[]) => values.map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!structured) {
    const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "";
    return {
      outcome: text.length > 2000 ? `${text.slice(0, 2000)}…` : firstLine.slice(0, 600),
      changes: [],
      verification: [],
      evidence: [],
      risks: [],
      nextSteps: [],
      structured: false,
    };
  }
  return {
    outcome: clean(fields.outcome).join(" "),
    changes: clean(fields.changes),
    verification: clean(fields.verification),
    evidence: clean(fields.evidence),
    risks: clean(fields.risks),
    nextSteps: clean(fields.nextSteps),
    structured: true,
  };
}

function validateFinalReport(agent: InternalAgent, report: SwarmFinalReport | undefined, outputText: string): string[] {
  if (agent.status !== "completed" && agent.status !== "recalled") return [];
  const text = String(outputText ?? "").trim();
  if (!text) return ["final report is empty"];
  const warnings: string[] = [];
  if (!report || !report.structured) {
    warnings.push("final report is missing structured headings (Outcome, Changes, Verification, Evidence, Risks / blockers, Recommended next steps)");
  } else {
    if (!report.outcome) warnings.push("final report is missing Outcome");
    if (!report.verification.length) warnings.push("final report is missing Verification (commands + results)");
    if (!report.evidence.length) warnings.push("final report is missing Evidence (file:line / command output)");
    if ((agent.role === "coder" || agent.role === "tester") && !report.changes.length) {
      warnings.push(`final report is missing Changes for role ${agent.role}`);
    }
    if (!report.risks.length) warnings.push("final report is missing Risks / blockers");
    if (!report.nextSteps.length) warnings.push("final report is missing Recommended next steps");
  }
  if (text.length < 100) warnings.push("final report is very short — add concrete findings, changes and verification");
  return warnings;
}

function roleSystemPrompt(agent: InternalAgent): string {
  const policy = ROLE_POLICIES[agent.role] || ROLE_POLICIES.coder;
  const readonly = policy.isolation === "readonly" || agent.isolation === "readonly" || agent.readOnly === true;
  const timeoutMs = Math.max(1000, Math.floor(num(agent._timeoutMs ?? agent.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS)));
  const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
  const lines = [
    "You are a Pi Nook swarm subagent working autonomously inside a delegated task.",
    "",
    `Your display name: ${agent.displayName || stableSwarmName(`${agent.groupId}:${agent.id}`)} (agent id: ${agent.id})`,
    `Role: ${agent.role} — ${policy.description}`,
    ...(agent.profileName ? [`Profile: ${agent.profileName}${agent.profileId && agent.profileId !== agent.profileName ? ` (${agent.profileId})` : ""}`] : []),
    `Isolation: ${agent.isolation}`,
    `Working directory: ${agent.effectiveCwd || agent.cwd}`,
    `Soft time budget: ~${minutes} min (the orchestrator can extend, steer, recall or cancel you at any time).`,
    "",
    "Rules:",
    "- Work autonomously on the task; do not ask the user questions. Make reasonable assumptions and state them.",
    "- Do not spawn or delegate to other subagents; nested spawning is disabled.",
    "- Write a short `Preliminary result:` update after each major milestone, before any long-running command or exploration, and immediately when you receive a steer, recall or wrap-up request. Keep each update to 2–10 lines: what you found/did, files touched, verification so far, and the next step. These interim updates are captured live and shown to the orchestrator if time runs out.",
    "- If you receive a steer message asking to wrap up, recall or stop, stop exploring immediately and return the best partial result: what is done, what is missing, changed files and verification status.",
    "",
    "Final report contract — finish with a structured report using these headings (facts only, no fluff):",
    "  Outcome: one-paragraph answer to the task.",
    "  Changes: list every changed/created/deleted file as `path — what changed` (write `none` for read-only work).",
    "  Verification: list each command you ran as `command` → pass/fail + one-line result.",
    "  Evidence: list concrete proof as `file:line — finding` or command output.",
    "  Risks / blockers: known risks, unresolved issues, or `none`.",
    "  Recommended next steps: concrete follow-ups, or `none`.",
    "The runtime parses this report and shows it to the orchestrator; missing sections produce non-blocking report warnings.",
  ];
  if (readonly) {
    lines.push("- This role is READ-ONLY: do not modify files (edit/write/bash are disabled).");
    if (agent.readOnly || agent.phase === "ask" || agent.phase === "plan") {
      lines.push("- Ask/Plan read-only research mode: only read-only inspection tools are available (read/grep/find/ls and read-only web research tools if present); edit/write/bash, worktree isolation and nested spawning are blocked. Return findings with evidence; make no changes.");
    } else {
      lines.push("- Read-only role: only read-only inspection and read-only web research tools are available; edit/write/bash, worktree isolation and nested spawning are unavailable. Return findings with evidence; make no changes.");
    }
  } else if (agent.isolation === "worktree") {
    lines.push("- You are working in an isolated git worktree; changes do not affect the main workspace.");
  }
  if (agent.isolationFallback) {
    lines.push(`- Isolation note: ${agent.isolationFallback}.`);
  }
  return lines.join("\n");
}

function buildTaskPrompt(group: InternalGroup, agent: InternalAgent): string {
  const parts: string[] = [];
  parts.push(`Task: ${agent.task}`);
  parts.push("");
  parts.push(`Subagent: ${agent.displayName || stableSwarmName(`${group.id}:${agent.id}`)} (${agent.id}) · role ${agent.role}`);
  parts.push(`Swarm group: ${group.title} (${group.id})`);
  parts.push(`Working directory: ${agent.effectiveCwd || agent.cwd}`);
  if (agent.briefWarnings && agent.briefWarnings.length > 0) {
    parts.push("");
    parts.push("Brief warnings (non-blocking — the brief is missing some details; make reasonable assumptions, state them, and still deliver the full contract):");
    for (const warning of agent.briefWarnings) parts.push(`- ${warning}`);
  }
  if ((agent.retryCount ?? 0) > 0 && agent._retryReason) {
    const reason = agent._retryReason.length > 300 ? `${agent._retryReason.slice(0, 300)}…` : agent._retryReason;
    parts.push("");
    parts.push(`Retry note: this is attempt ${(agent.retryCount ?? 0) + 1} after a transient provider failure (${reason}). A previous attempt may have left partial changes in the worktree or workspace; inspect the current state before editing, then complete the full task and final report contract.`);
  }
  parts.push("");
  parts.push("Execution contract:");
  parts.push("- Work autonomously; do not ask the user questions.");
  parts.push("- Write `Preliminary result:` updates after milestones, before long tool calls, and on steer/recall.");
  parts.push("- Final answer: structured report with Outcome, Changes, Verification, Evidence, Risks / blockers, Recommended next steps.");
  const deps = agent.dependsOn
    .map((depId) => group.agents.find((candidate) => candidate.id === depId))
    .filter((dep): dep is InternalAgent => Boolean(dep));
  if (deps.length > 0) {
    parts.push("");
    parts.push("Context from dependency tasks:");
    for (const dep of deps) {
      const output = (dep.output || dep.lastText || "(no output)").trim();
      const clipped = output.length > 6000 ? `${output.slice(0, 6000)}\n...[truncated]` : output;
      parts.push("");
      parts.push(`### ${dep.displayName || stableSwarmName(`${group.id}:${dep.id}`)} [${dep.id}] · ${dep.role} · ${dep.status}`);
      parts.push(clipped);
    }
  }
  return parts.join("\n");
}

function executeGit(
  cwd: string,
  args: string[],
  timeoutMs = 10_000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", cwd, ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
          LC_ALL: "C",
        },
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? (error ? error.message : "")),
        });
      },
    );
  });
}

async function createWorktree(
  agentDir: string,
  groupId: string,
  agentId: string,
  cwd: string,
): Promise<{ ok: true; path: string; repoRoot: string; baseSha: string } | { ok: false; error: string }> {
  const top = await executeGit(cwd, ["rev-parse", "--show-toplevel"], 5000);
  if (!top.ok) return { ok: false, error: "not a git repository" };
  const repoRoot = top.stdout.trim();
  if (!repoRoot) return { ok: false, error: "cannot resolve git repository root" };
  const head = await executeGit(repoRoot, ["rev-parse", "HEAD"], 5000);
  if (!head.ok) return { ok: false, error: head.stderr.trim() || "cannot resolve base commit" };
  const baseSha = head.stdout.trim();
  if (!/^[0-9a-f]{7,64}$/i.test(baseSha)) return { ok: false, error: "cannot resolve base commit" };
  const worktreePath = path.join(agentDir, "swarm", "worktrees", groupId, agentId);
  try {
    mkdirSync(path.dirname(worktreePath), { recursive: true });
    if (existsSync(worktreePath)) rmSync(worktreePath, { recursive: true, force: true });
  } catch (error) {
    return { ok: false, error: `cannot prepare worktree dir: ${error instanceof Error ? error.message : String(error)}` };
  }
  const add = await executeGit(repoRoot, ["worktree", "add", "--detach", worktreePath, "HEAD"], 20_000);
  if (!add.ok) {
    try {
      rmSync(worktreePath, { recursive: true, force: true });
    } catch {}
    return { ok: false, error: add.stderr.trim() || add.stdout.trim() || "git worktree add failed" };
  }
  return { ok: true, path: worktreePath, repoRoot, baseSha };
}

async function removeWorktree(repoRoot: string | undefined, worktreePath: string | undefined): Promise<void> {
  if (!worktreePath) return;
  if (repoRoot) {
    await executeGit(repoRoot, ["worktree", "remove", "--force", worktreePath], 15_000);
    await executeGit(repoRoot, ["worktree", "prune"], 5000);
  }
  try {
    rmSync(worktreePath, { recursive: true, force: true });
  } catch {}
}

function cloneUsage(usage: SwarmUsage): SwarmUsage {
  return {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    total: usage.total,
  };
}

function serializeAgent(agent: InternalAgent, includeOutput: boolean, preview = false): SwarmAgentState {
  const outputLimit = preview ? STATE_OUTPUT_PREVIEW_CHARS : includeOutput ? MAX_OUTPUT_CHARS : SNAPSHOT_OUTPUT_CHARS;
  const output = agent.output.length > outputLimit ? `${agent.output.slice(0, outputLimit)}\n...[truncated]` : agent.output;
  const lastText = agent.lastText.length > 2000 ? `${agent.lastText.slice(0, 2000)}…` : agent.lastText;
  const provisionalText = preview && agent.provisionalText && agent.provisionalText.length > STATE_OUTPUT_PREVIEW_CHARS
    ? `${agent.provisionalText.slice(0, STATE_OUTPUT_PREVIEW_CHARS)}…`
    : agent.provisionalText;
  return {
    id: agent.id,
    groupId: agent.groupId,
    index: agent.index,
    displayName: agent.displayName || stableSwarmName(`${agent.groupId}:${agent.id}`),
    task: agent.task,
    role: agent.role,
    profileId: agent.profileId,
    profileName: agent.profileName,
    agentDir: agent.agentDir,
    phase: agent.phase,
    readOnly: agent.readOnly,
    model: agent.model,
    provider: agent.provider,
    thinking: agent.thinking,
    isolation: agent.isolation,
    requestedIsolation: agent.requestedIsolation,
    isolationFallback: agent.isolationFallback,
    tools: [...agent.tools],
    cwd: agent.cwd,
    effectiveCwd: agent.effectiveCwd,
    worktreePath: agent.worktreePath,
    worktreeRepoRoot: agent.worktreeRepoRoot,
    worktreeBaseSha: agent.worktreeBaseSha,
    worktreeAvailable: agent.worktreeAvailable ?? Boolean(agent.worktreePath && existsSync(agent.worktreePath)),
    applied: agent.applied,
    appliedFiles: agent.appliedFiles ? [...agent.appliedFiles] : undefined,
    discarded: agent.discarded,
    dependsOn: [...agent.dependsOn],
    status: agent.status,
    depth: agent.depth,
    createdAt: agent.createdAt,
    startedAt: agent.startedAt,
    endedAt: agent.endedAt,
    durationMs: agent.durationMs,
    tokens: cloneUsage(agent.tokens),
    cost: agent.cost,
    turns: agent.turns,
    toolCalls: agent.toolCalls,
    lastText,
    output,
    error: agent.error,
    stopReason: agent.stopReason,
    errorMessage: agent.errorMessage,
    recallReason: agent.recallReason,
    retryCount: agent.retryCount ?? 0,
    maxRetries: agent.maxRetries ?? SWARM_MAX_PROVIDER_RETRIES,
    sessionPath: agent.sessionPath,
    changedFiles: [...agent.changedFiles],
    activity: agent.activity,
    timeoutMs: agent._timeoutMs ?? agent.timeoutMs,
    deadlineAt: agent.deadlineAt,
    deadlineExceededAt: agent.deadlineExceededAt,
    awaitingDecision: Boolean(agent.awaitingDecision && !agent._finished),
    extensionCount: agent.extensionCount ?? 0,
    provisionalText,
    interimSummaries: Array.isArray(agent.interimSummaries) ? agent.interimSummaries.slice(-8).map((item) => ({ ...item })) : undefined,
    briefWarnings: Array.isArray(agent.briefWarnings) && agent.briefWarnings.length > 0 ? [...agent.briefWarnings] : undefined,
    finalReport: agent.finalReport ? { ...agent.finalReport, changes: [...agent.finalReport.changes], verification: [...agent.finalReport.verification], evidence: [...agent.finalReport.evidence], risks: [...agent.finalReport.risks], nextSteps: [...agent.finalReport.nextSteps] } : undefined,
    reportWarnings: Array.isArray(agent.reportWarnings) && agent.reportWarnings.length > 0 ? [...agent.reportWarnings] : undefined,
    outputPreview: agent.output.length > STATE_OUTPUT_PREVIEW_CHARS ? `${agent.output.slice(0, STATE_OUTPUT_PREVIEW_CHARS)}…` : agent.output,
  };
}

function serializeGroup(group: InternalGroup, includeOutput: boolean, preview = false): SwarmGroupState {
  return {
    id: group.id,
    title: group.title,
    cwd: group.cwd,
    profileId: group.profileId,
    agentDir: group.agentDir,
    sessionId: group.sessionId,
    sessionPath: group.sessionPath,
    phase: group.phase,
    readOnly: group.readOnly,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
    endedAt: group.endedAt,
    status: group.status,
    concurrency: group.concurrency,
    maxDepth: group.maxDepth,
    depth: group.depth,
    tokenBudget: group.tokenBudget,
    costBudgetUsd: group.costBudgetUsd,
    tokens: cloneUsage(group.tokens),
    cost: group.cost,
    error: group.error,
    awaitingDecision: group.agents.some((agent) => Boolean(agent.awaitingDecision && !agent._finished)),
    partial: Boolean(group.partial || group.agents.some((agent) => agent.status === "recalled")),
    agents: group.agents.map((agent) => serializeAgent(agent, includeOutput, preview)),
  };
}

function groupHasAwaitingDecision(group: InternalGroup): boolean {
  return group.agents.some((agent) => Boolean(agent.awaitingDecision && !agent._finished && !agent._finishing));
}

function previewEventArgs(args: unknown): { argsPreview?: string; argsTruncated?: boolean } {
  if (args === undefined || args === null) return {};
  let text: string;
  try {
    text = typeof args === "string" ? args : JSON.stringify(args);
  } catch {
    text = String(args);
  }
  if (!text) return {};
  if (text.length <= MAX_EVENT_ARGS_CHARS) return { argsPreview: text, argsTruncated: false };
  return { argsPreview: `${text.slice(0, MAX_EVENT_ARGS_CHARS)}…`, argsTruncated: true };
}

function capEventString(value: unknown, max = MAX_EVENT_TEXT_CHARS): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === "string" ? value : String(value);
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

function ndjsonHeaders(res: ServerResponse): void {
  res.writeHead(200, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store",
    "x-accel-buffering": "no",
  });
  res.flushHeaders?.();
}

function buildSummaryText(group: SwarmGroupState): string {
  const lines: string[] = [];
  const done = group.agents.filter((agent) => agent.status === "completed").length;
  lines.push(
    `Swarm ${group.status} · ${done}/${group.agents.length} completed · ${group.tokens.total} tokens · $${group.cost.toFixed(4)}` +
      (group.error ? ` · ${group.error}` : ""),
  );
  for (const agent of group.agents) {
    lines.push("");
    const displayName = agent.displayName || stableSwarmName(`${group.id}:${agent.id}`);
    lines.push(`### ${displayName} [${agent.id}] ${agent.role} · ${agent.status}${agent.awaitingDecision ? " · awaiting decision" : ""}`);
    if (agent.error) lines.push(`Error: ${agent.error}`);
    if (agent.changedFiles.length > 0) lines.push(`Changed files: ${agent.changedFiles.join(", ")}`);
    if (agent.reportWarnings?.length) lines.push(`Report warnings: ${agent.reportWarnings.join("; ")}`);
    const output = (agent.provisionalText || agent.output || agent.lastText || "").trim();
    lines.push(output || "(no output)");
  }
  return lines.join("\n");
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<any> {
  return await new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Drain the request instead of destroying the socket so the handler can
        // still deliver a structured 400 JSON response.
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(new Error("Request body too large"));
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text.trim() ? JSON.parse(text) : {});
      } catch (error) {
        reject(new Error(`Invalid JSON body: ${error instanceof Error ? error.message : String(error)}`));
      }
    });
    req.on("error", (error) => reject(error));
  });
}

/**
 * Build the CLI tool flags for a subagent child. All exclusions are passed in a
 * single comma-separated --exclude-tools argument because the Pi CLI parser
 * overwrites repeated flags; read-only children always get an explicit --tools
 * allowlist.
 */
export function buildSubagentToolArgs(tools: string[], readOnlyResearchChild: boolean): string[] {
  const args: string[] = [];
  const excluded = [
    ...BASE_EXCLUDED_SUBAGENT_TOOLS,
    ...(readOnlyResearchChild ? READONLY_EXCLUDED_SUBAGENT_TOOLS : []),
  ];
  const subagentTools = (Array.isArray(tools) ? tools : []).filter(
    (name) => !BASE_EXCLUDED_SUBAGENT_TOOLS.includes(name),
  );
  const effectiveSubagentTools = readOnlyResearchChild
    ? subagentTools.filter((name) => SWARM_READONLY_TOOL_SET.has(name))
    : subagentTools;
  if (readOnlyResearchChild) {
    args.push(
      "--tools",
      (effectiveSubagentTools.length > 0 ? effectiveSubagentTools : [...SWARM_READONLY_TOOL_ALLOWLIST]).join(","),
    );
  } else if (effectiveSubagentTools.length > 0) {
    args.push("--tools", effectiveSubagentTools.join(","));
  }
  if (excluded.length > 0) args.push("--exclude-tools", [...new Set(excluded)].join(","));
  return args;
}

/**
 * Resolve the profile id a subagent child must advertise in its env. Children
 * inherit the Electron process env (electron/pi-rpc.ts), so a stale inherited
 * PI_NOOK_PROFILE_ID must never override the target task/group profile.
 */
export function resolveSubagentProfileId(
  agentProfileId?: string,
  groupProfileId?: string,
  activeProfileId?: string,
): string {
  const value = String(agentProfileId || groupProfileId || activeProfileId || "").trim();
  return value || "default";
}

export class SwarmRuntime {
  private options: SwarmRuntimeOptions;
  private server: Server | null = null;
  private token = "";
  private url = "";
  private groups = new Map<string, InternalGroup>();
  private running = new Map<string, RunningHandle>();
  private stopping = false;
  private stopPromise: Promise<void> | null = null;
  private log: (message: string) => void;
  private checkpoints: CheckpointService;
  private historyLoadedDirs = new Set<string>();

  constructor(options: SwarmRuntimeOptions) {
    this.options = options;
    this.log = options.log || (() => undefined);
    this.checkpoints = options.checkpoints || new CheckpointService();
  }

  private runningKey(groupId: string, agentId: string): string {
    return `${groupId}:${agentId}`;
  }

  private getRunningHandle(groupId: string, agentId: string): RunningHandle | undefined {
    return this.running.get(this.runningKey(groupId, agentId));
  }

  private setRunningHandle(handle: RunningHandle): void {
    this.running.set(this.runningKey(handle.group.id, handle.agent.id), handle);
  }

  private deleteRunningHandle(groupId: string, agentId: string, handle?: RunningHandle): void {
    const key = this.runningKey(groupId, agentId);
    if (!handle || this.running.get(key) === handle) this.running.delete(key);
  }

  get bridgeUrl(): string {
    return this.url;
  }

  get bridgeToken(): string {
    return this.token;
  }

  get available(): boolean {
    return Boolean(this.server && this.url);
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.loadHistory();
    this.token = randomBytes(32).toString("hex");
    const server = createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    this.url = `http://127.0.0.1:${port}`;
    this.log(`bridge listening on ${this.url}`);
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.stopPromise = (async () => {
      // Cancel active groups first so subagent abort/stop requests begin while
      // the bridge socket is still draining; server close stays bounded at 400ms.
      for (const group of this.groups.values()) {
        if (!group._finished) this.cancelGroupInternal(group, "Pi Nook is shutting down");
      }
      const server = this.server;
      this.server = null;
      if (server) {
        let closeTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await new Promise<void>((resolve) => {
            server.close(() => resolve());
            try {
              server.closeAllConnections?.();
            } catch {}
            closeTimer = setTimeout(resolve, 400);
            if (typeof closeTimer.unref === "function") closeTimer.unref();
          });
        } finally {
          if (closeTimer) clearTimeout(closeTimer);
        }
      }
      const handles = [...this.running.values()];
      if (handles.length > 0) {
        let childTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.allSettled(handles.map((handle) => handle.child.stop())),
            new Promise<void>((resolve) => {
              childTimer = setTimeout(resolve, 2500);
              if (typeof childTimer.unref === "function") childTimer.unref();
            }),
          ]);
        } finally {
          if (childTimer) clearTimeout(childTimer);
        }
      }
      this.running.clear();
      for (const group of this.groups.values()) {
        if (group._stateTimer) {
          clearTimeout(group._stateTimer);
          group._stateTimer = undefined;
        }
        if (!group._finished) {
          group._finished = true;
          group._finishing = true;
          group.status = "cancelled";
          group.error = group.error || group._cancelReason || "Runtime stopped";
          group.endedAt = Date.now();
          group.updatedAt = group.endedAt;
          for (const agent of group.agents) {
            if (agent.status === "queued" || agent.status === "running") {
              agent.status = "cancelled";
              agent.error = agent.error || group.error;
              agent.endedAt = group.endedAt;
            }
          }
          try {
            group._response?.end();
          } catch {}
        }
      }
      this.persistHistory();
      this.url = "";
    })();
    return this.stopPromise;
  }

  listGroups(): SwarmGroupState[] {
    this.loadHistory();
    const activeDir = this.activeAgentDir();
    return [...this.groups.values()]
      .filter((group) => this.groupDir(group) === activeDir)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((group) => serializeGroup(group, true));
  }

  /** Slim state payload for IPC broadcasts and live streams (outputPreview ≤ 2KB). */
  listGroupsPreview(): SwarmGroupState[] {
    this.loadHistory();
    const activeDir = this.activeAgentDir();
    return [...this.groups.values()]
      .filter((group) => this.groupDir(group) === activeDir)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((group) => serializeGroup(group, false, true));
  }

  getGroup(groupId: string): SwarmGroupState | null {
    const group = this.findGroup(groupId);
    return group ? serializeGroup(group, true) : null;
  }

  getGroupEvents(groupId: string, limit?: number): SwarmTimelineEvent[] {
    const group = this.findGroup(String(groupId || ""));
    if (!group) return [];
    const events = Array.isArray(group._events) ? group._events : [];
    const cap = limit && Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : MAX_GROUP_EVENTS;
    return events.slice(-Math.min(cap, MAX_GROUP_EVENTS)).map((event) => ({ ...event }));
  }

  getAgentTranscript(groupId: string, agentId: string): SwarmTranscriptResult & { groupId: string; agentId: string; displayName?: string; status?: string } {
    const group = this.findGroup(String(groupId || ""));
    const agent = group?.agents.find((candidate) => candidate.id === agentId);
    if (!group || !agent) {
      return { groupId: String(groupId || ""), agentId: String(agentId || ""), sessionPath: "", events: [], error: "Subagent not found" };
    }
    const result = readSwarmTranscript(agent.agentDir || group.agentDir || this.options.getAgentDir(), agent.sessionPath);
    return {
      ...result,
      groupId: group.id,
      agentId: agent.id,
      displayName: agent.displayName || stableSwarmName(`${group.id}:${agent.id}`),
      status: agent.status,
    };
  }

  cancel(groupId: string, agentId?: string): boolean {
    const group = this.findGroup(groupId);
    if (!group || group._finished) return false;
    if (agentId) {
      const agent = group.agents.find((candidate) => candidate.id === agentId);
      if (!agent) return false;
      const ok = this.cancelAgentById(group, agent.id, "cancelled", "Cancelled by client");
      if (ok) this.recordEvent(group, { recordType: "cancel", agentId: agent.id, status: "cancelled", message: "Cancelled by client" });
      return ok;
    }
    this.cancelGroupInternal(group, "Cancelled by client");
    this.recordEvent(group, { recordType: "cancel", message: "Cancelled by client", status: "cancelled" });
    return true;
  }

  cancelAll(): boolean {
    const activeDir = this.activeAgentDir();
    let any = false;
    for (const group of this.groups.values()) {
      if (this.groupDir(group) !== activeDir) continue;
      if (!group._finished) {
        this.cancelGroupInternal(group, "Cancelled by client");
        this.recordEvent(group, { recordType: "cancel", message: "Cancelled by client", status: "cancelled" });
        any = true;
      }
    }
    return any;
  }

  /**
   * Cancel and stop every swarm group owned by a profile being deleted, wait
   * for running child processes to exit and drop their tracked history so the
   * profile directory can be removed cleanly.
   */
  async cancelForProfile(agentDir: string, profileId?: string, reason = "Profile deleted"): Promise<number> {
    this.loadHistory();
    const targetDir = path.resolve(agentDir);
    const matches = (group: InternalGroup): boolean =>
      this.groupDir(group) === targetDir || (Boolean(profileId) && group.profileId === profileId);
    const affected: InternalGroup[] = [];
    for (const group of this.groups.values()) {
      if (!matches(group)) continue;
      affected.push(group);
      if (!group._finished) {
        this.cancelGroupInternal(group, reason);
        this.recordEvent(group, { recordType: "cancel", message: reason, status: "cancelled" });
      }
    }
    const handles = [...this.running.values()].filter((handle) => matches(handle.group));
    if (handles.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(handles.map((handle) => handle.child.stop())),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 2500);
            if (typeof timer.unref === "function") timer.unref();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    for (const handle of handles) this.deleteRunningHandle(handle.group.id, handle.agent.id, handle);
    for (const group of affected) {
      if (group._stateTimer) {
        clearTimeout(group._stateTimer);
        group._stateTimer = undefined;
      }
      try {
        group._response?.end();
      } catch {}
      this.groups.delete(group.id);
    }
    if (affected.length > 0) this.options.onState?.(this.listGroupsPreview());
    return affected.length;
  }

  extendDeadline(
    groupId: string,
    agentId?: string,
    extensionMs?: number,
  ): { ok: boolean; error?: string; group?: SwarmGroupState } {
    const group = this.findGroup(String(groupId || ""));
    if (!group) return { ok: false, error: "Swarm group not found" };
    if (group._finished) return { ok: false, error: "Swarm group already finished", group: serializeGroup(group, true) };
    const targets = agentId
      ? group.agents.filter((agent) => agent.id === agentId)
      : group.agents.filter((agent) => agent.status === "running");
    if (targets.length === 0) {
      return { ok: false, error: agentId ? `Subagent ${agentId} not found in group` : "No running subagents to extend", group: serializeGroup(group, true) };
    }
    let extended = 0;
    for (const agent of targets) {
      if (agent._finished || agent._finishing || agent.status !== "running") continue;
      if (this.extendAgentInternal(group, agent, extensionMs)) extended += 1;
    }
    if (extended === 0) return { ok: false, error: "No running subagents to extend", group: serializeGroup(group, true) };
    group.updatedAt = Date.now();
    this.emitState(group, true);
    this.log(`group ${group.id}: extended ${extended} subagent(s)`);
    return { ok: true, group: serializeGroup(group, true) };
  }

  recall(
    groupId: string,
    agentId?: string,
  ): { ok: boolean; recalled: number; error?: string; group?: SwarmGroupState } {
    const group = this.findGroup(String(groupId || ""));
    if (!group) return { ok: false, recalled: 0, error: "Swarm group not found" };
    if (group._finished) return { ok: true, recalled: 0, group: serializeGroup(group, true) };
    const targets = agentId
      ? group.agents.filter((agent) => agent.id === agentId)
      : group.agents.filter((agent) => agent.status === "running" || agent.status === "queued");
    const activeTargets = targets.filter((agent) => !agent._finished && !agent._finishing && (agent.status === "running" || agent.status === "queued"));
    if (activeTargets.length === 0) {
      return { ok: false, recalled: 0, error: "No active subagents to recall", group: serializeGroup(group, true) };
    }
    group._recalled = true;
    const reason = "Recalled by orchestrator — partial result retained";
    const singleTarget = Boolean(agentId);
    let recalled = 0;
    for (const agent of activeTargets) {
      agent.awaitingDecision = false;
      let didRecall = false;
      if (agent.status === "queued") {
        agent.status = "recalled";
        agent.activity = "recalled";
        agent.endedAt = Date.now();
        agent.durationMs = 0;
        agent.stopReason = "recalled";
        didRecall = true;
        if (singleTarget) this.cascadeCancellation(group, agent.id, reason);
      } else if (agent.status === "running") {
        // Group recall targets every active agent deterministically without
        // cascade-skipping queued dependents that are themselves recalled.
        didRecall = this.cancelAgentById(group, agent.id, "recalled", reason, singleTarget);
      }
      if (!didRecall) continue;
      recalled += 1;
      this.recordEvent(group, { recordType: "recall", agentId: agent.id, status: "recalled", partial: true, message: reason });
    }
    group.updatedAt = Date.now();
    this.emitState(group, true);
    this.pump(group);
    this.log(`group ${group.id}: recalled ${recalled} subagent(s), partial results retained`);
    return { ok: recalled > 0, recalled, group: serializeGroup(group, true) };
  }

  async getAgentDiff(groupId: string, agentId: string): Promise<WorktreeDiffResult> {
    const group = this.findGroup(String(groupId || ""));
    const agent = group?.agents.find((candidate) => candidate.id === agentId);
    if (!group || !agent) return { ok: false, diff: "", binary: false, truncated: false, files: [], error: "Subagent not found" };
    if (!agent.worktreePath || !existsSync(agent.worktreePath)) {
      return { ok: false, diff: "", binary: false, truncated: false, files: [], error: "No retained worktree for this subagent" };
    }
    return await getWorktreeDiff(agent.worktreePath, agent.worktreeBaseSha);
  }

  async applyAgent(groupId: string, agentId: string, files?: string[]): Promise<ApplyWorktreeResult & { agent?: SwarmAgentState }> {
    const group = this.findGroup(String(groupId || ""));
    const agent = group?.agents.find((candidate) => candidate.id === agentId);
    if (!group || !agent) return { ok: false, appliedFiles: [], error: "Subagent not found" };
    if (agent.status === "running" || agent.status === "queued") {
      return { ok: false, appliedFiles: [], error: "Stop the subagent before applying its changes" };
    }
    if (agent.discarded) return { ok: false, appliedFiles: [], error: "This subagent's worktree was already discarded" };
    if (!agent.worktreePath || !existsSync(agent.worktreePath)) {
      return { ok: false, appliedFiles: [], error: "No retained worktree for this subagent" };
    }
    let repoRoot = agent.worktreeRepoRoot || "";
    if (!repoRoot) {
      const top = await executeGit(agent.cwd || group.cwd, ["rev-parse", "--show-toplevel"], 5000);
      repoRoot = top.ok ? top.stdout.trim() : "";
    }
    if (!repoRoot) return { ok: false, appliedFiles: [], error: "Cannot resolve git repository root" };
    const changed = await listWorktreeChangedFiles(agent.worktreePath, agent.worktreeBaseSha);
    if (!changed.ok) {
      return { ok: false, appliedFiles: [], error: changed.error || "Cannot read worktree changes" };
    }
    agent.changedFiles = changed.files;
    if (!agent.changedFiles.length) return { ok: false, appliedFiles: [], error: "This subagent did not change any files" };
    const result = await applyWorktreeChanges({
      repoRoot,
      worktreePath: agent.worktreePath,
      files: agent.changedFiles,
      selectedFiles: files,
      baseSha: agent.worktreeBaseSha,
      checkpoints: this.checkpoints,
      sessionId: group.sessionId || "swarm",
      agentId: agent.id,
    });
    if (result.ok) {
      const applied = new Set(agent.appliedFiles || []);
      for (const file of result.appliedFiles) applied.add(file);
      agent.appliedFiles = [...applied];
      const latest = await listWorktreeChangedFiles(agent.worktreePath, agent.worktreeBaseSha);
      if (latest.ok && !latest.truncated) agent.changedFiles = latest.files;
      agent.applied = agent.changedFiles.length > 0 && agent.changedFiles.every((file) => applied.has(file));
      agent.worktreeAvailable = existsSync(agent.worktreePath);
      group.updatedAt = Date.now();
      this.persistHistory();
      this.emitState(group, true);
    }
    return { ...result, agent: serializeAgent(agent, true) };
  }

  async applyGroup(
    groupId: string,
    agentIds?: string[],
  ): Promise<SwarmApplyGroupResult> {
    const group = this.findGroup(String(groupId || ""));
    if (!group) return { ok: false, appliedFiles: [], appliedAgents: [], error: "Swarm group not found" };
    const requested = Array.isArray(agentIds) && agentIds.length > 0 ? new Set(agentIds.map(String)) : null;
    const candidates = group.agents.filter((agent) => {
      if (requested && !requested.has(agent.id)) return false;
      if (agent.status === "running" || agent.status === "queued") return false;
      if (agent.discarded) return false;
      if (!agent.worktreePath || !existsSync(agent.worktreePath)) return false;
      return true;
    });
    if (candidates.length === 0) {
      return { ok: false, appliedFiles: [], appliedAgents: [], error: "No retained worktree changes to apply in this group", group: serializeGroup(group, true) };
    }
    // Refresh changed files and resolve repository roots before touching anything.
    const prep: Array<{ agent: InternalAgent; files: string[]; repoRoot: string }> = [];
    for (const agent of candidates) {
      const changed = await listWorktreeChangedFiles(agent.worktreePath!, agent.worktreeBaseSha);
      if (!changed.ok) {
        return {
          ok: false,
          appliedFiles: [],
          appliedAgents: [],
          error: changed.error || "Cannot read worktree changes",
          group: serializeGroup(group, true),
        };
      }
      agent.changedFiles = changed.files;
      if (!agent.changedFiles.length) continue;
      let repoRoot = agent.worktreeRepoRoot || "";
      if (!repoRoot) {
        const top = await executeGit(agent.cwd || group.cwd, ["rev-parse", "--show-toplevel"], 5000);
        repoRoot = top.ok ? top.stdout.trim() : "";
      }
      if (!repoRoot) {
        return { ok: false, appliedFiles: [], appliedAgents: [], error: "Cannot resolve git repository root", group: serializeGroup(group, true) };
      }
      prep.push({ agent, files: [...agent.changedFiles], repoRoot });
    }
    if (prep.length === 0) {
      return { ok: false, appliedFiles: [], appliedAgents: [], error: "Subagents did not change any files", group: serializeGroup(group, true) };
    }
    // Pre-check overlaps between subagents (would cause silent last-writer-wins).
    const owners = new Map<string, string>();
    const overlaps: string[] = [];
    for (const item of prep) {
      for (const file of item.files) {
        const owner = owners.get(file);
        if (owner && owner !== item.agent.id) {
          if (!overlaps.includes(file)) overlaps.push(file);
        } else {
          owners.set(file, item.agent.id);
        }
      }
    }
    if (overlaps.length > 0) {
      return {
        ok: false,
        appliedFiles: [],
        appliedAgents: [],
        conflicts: overlaps,
        error: `Multiple subagents changed the same file: ${overlaps.join(", ")}. Apply them one by one after choosing which version to keep.`,
        group: serializeGroup(group, true),
      };
    }
    // Pre-check conflicts against the main workspace for every agent before writing.
    const conflicts: string[] = [];
    for (const item of prep) {
      const found = await findWorktreeConflicts(item.repoRoot, item.agent.worktreePath!, item.files, item.agent.worktreeBaseSha);
      for (const file of found) {
        if (!conflicts.includes(file)) conflicts.push(file);
      }
    }
    if (conflicts.length > 0) {
      return {
        ok: false,
        appliedFiles: [],
        appliedAgents: [],
        conflicts,
        error: `Main workspace has uncommitted changes in: ${conflicts.join(", ")}. Resolve or revert them before applying.`,
        group: serializeGroup(group, true),
      };
    }
    const appliedFiles: string[] = [];
    const appliedAgents: string[] = [];
    let safetyCheckpointId: string | undefined;
    let failed: { error?: string; conflicts?: string[] } | null = null;
    for (const item of prep) {
      const result = await applyWorktreeChanges({
        repoRoot: item.repoRoot,
        worktreePath: item.agent.worktreePath!,
        files: item.files,
        selectedFiles: item.files,
        baseSha: item.agent.worktreeBaseSha,
        checkpoints: this.checkpoints,
        sessionId: group.sessionId || "swarm",
        agentId: item.agent.id,
      });
      if (result.safetyCheckpointId && !safetyCheckpointId) safetyCheckpointId = result.safetyCheckpointId;
      if (!result.ok) {
        failed = { error: result.error, conflicts: result.conflicts };
        break;
      }
      const appliedSet = new Set(item.agent.appliedFiles || []);
      for (const file of result.appliedFiles) appliedSet.add(file);
      item.agent.appliedFiles = [...appliedSet];
      item.agent.applied = item.files.length > 0 && item.files.every((file) => appliedSet.has(file));
      item.agent.worktreeAvailable = existsSync(item.agent.worktreePath!);
      for (const file of result.appliedFiles) {
        if (!appliedFiles.includes(file)) appliedFiles.push(file);
      }
      appliedAgents.push(item.agent.id);
    }
    group.updatedAt = Date.now();
    this.persistHistory();
    this.emitState(group, true);
    if (failed) {
      return {
        ok: false,
        appliedFiles,
        appliedAgents,
        safetyCheckpointId,
        conflicts: failed.conflicts,
        error: failed.error || "Group apply failed",
        group: serializeGroup(group, true),
      };
    }
    return { ok: true, appliedFiles, appliedAgents, safetyCheckpointId, group: serializeGroup(group, true) };
  }

  async discardAgent(groupId: string, agentId: string): Promise<{ ok: boolean; error?: string }> {
    const group = this.findGroup(String(groupId || ""));
    const agent = group?.agents.find((candidate) => candidate.id === agentId);
    if (!group || !agent) return { ok: false, error: "Subagent not found" };
    if (agent.status === "running" || agent.status === "queued") {
      return { ok: false, error: "Stop the subagent before discarding its worktree" };
    }
    if (agent.discarded) return { ok: true };
    let repoRoot = agent.worktreeRepoRoot || "";
    if (!repoRoot) {
      const top = await executeGit(agent.cwd || group.cwd, ["rev-parse", "--show-toplevel"], 5000);
      repoRoot = top.ok ? top.stdout.trim() : "";
    }
    if (agent.worktreePath) {
      await removeWorktree(repoRoot || undefined, agent.worktreePath);
    }
    agent.worktreePath = undefined;
    agent.worktreeRepoRoot = undefined;
    agent.worktreeBaseSha = undefined;
    agent.worktreeAvailable = false;
    agent.discarded = true;
    group.updatedAt = Date.now();
    this.persistHistory();
    this.emitState(group, true);
    return { ok: true };
  }

  async steer(groupId: string, agentId: string, message: string, options?: { extensionMs?: number }): Promise<boolean>;
  async steer(agentId: string, message: string, options?: { extensionMs?: number }): Promise<boolean>;
  async steer(
    groupIdOrAgentId: string,
    agentIdOrMessage: string,
    messageOrOptions?: string | { extensionMs?: number },
    maybeOptions?: { extensionMs?: number },
  ): Promise<boolean> {
    let groupId = "";
    let agentId = "";
    let message = "";
    let options: { extensionMs?: number } | undefined;
    if (typeof messageOrOptions === "string") {
      groupId = String(groupIdOrAgentId || "").trim();
      agentId = String(agentIdOrMessage || "").trim();
      message = messageOrOptions;
      options = maybeOptions;
    } else {
      // Legacy (agentId, message, options) callers: resolve an active group.
      agentId = String(groupIdOrAgentId || "").trim();
      message = String(agentIdOrMessage || "");
      options = messageOrOptions;
      const active = [...this.groups.values()].find(
        (group) =>
          !group._finished &&
          group.agents.some((agent) => agent.id === agentId && (agent.status === "running" || agent.status === "queued")),
      );
      groupId = active?.id || "";
    }
    const text = String(message ?? "").trim();
    if (!text || !groupId || !agentId) return false;
    const handle = this.getRunningHandle(groupId, agentId);
    if (!handle || !handle.child.isRunning) return false;
    try {
      await handle.child.command({ type: "steer", message: text }, 5000);
      handle.agent.activity = "steered";
      let appliedExtension: number | undefined;
      if (handle.agent.awaitingDecision || options?.extensionMs !== undefined) {
        const ext = this.computeExtension(handle.agent, options?.extensionMs);
        appliedExtension = ext.extensionMs;
        handle.agent.awaitingDecision = false;
        handle.agent.deadlineExceededAt = undefined;
        handle.agent.extensionCount = (handle.agent.extensionCount ?? 0) + 1;
        handle.agent._timeoutMs = ext.timeoutMs;
        handle.agent.timeoutMs = ext.timeoutMs;
        this.armTimeoutTimer(handle, ext.timeoutMs, ext.deadlineAt);
      }
      this.recordEvent(handle.group, {
        recordType: "steer",
        agentId: handle.agent.id,
        message: text,
        extensionMs: appliedExtension,
        extensionCount: handle.agent.extensionCount ?? 0,
      });
      this.scheduleEmit(handle.group);
      return true;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Validation & group creation
  // -------------------------------------------------------------------------

  private buildGroup(request: SwarmRunRequest): InternalGroup {
    if (!request || typeof request !== "object") throw new Error("Invalid swarm request");
    const phaseRaw = typeof request.phase === "string" ? request.phase.trim().toLowerCase() : "";
    if (phaseRaw && !VALID_PHASES.has(phaseRaw)) {
      throw new SwarmValidationError("SWARM_INVALID_PHASE", `Invalid swarm phase "${String(request.phase)}". Use build, ask, or plan.`);
    }
    const phase = phaseRaw || "build";
    const delegationRaw = typeof request.delegation === "string" ? request.delegation.trim().toLowerCase() : "";
    if (delegationRaw && !VALID_DELEGATION_STATES.has(delegationRaw)) {
      throw new SwarmValidationError("SWARM_INVALID_DELEGATION", `Invalid swarm delegation "${String(request.delegation)}". Use swarm, sole, or unavailable.`);
    }
    const delegation = delegationRaw || undefined;
    if (delegation === "sole" || delegation === "unavailable") {
      throw new SwarmValidationError("SWARM_DELEGATION_DISABLED", `Delegation is disabled (${delegation}); enable Swarm to spawn subagents.`);
    }
    const readOnlyPhase = phase === "ask" || phase === "plan";
    const phaseLabel = phase === "plan" ? "Plan mode" : "Ask mode";
    if (readOnlyPhase && delegation !== "swarm") {
      throw new SwarmValidationError("SWARM_READONLY_DELEGATION_REQUIRED", `${phaseLabel} read-only delegation requires Swarm; select Swarm in the composer or switch to Build.`);
    }
    const depthValue = num(request.depth);
    if (readOnlyPhase && depthValue > 0) {
      throw new SwarmValidationError("SWARM_READONLY_NESTED_REJECTED", `${phaseLabel} read-only delegation cannot nested-spawn subagents.`);
    }
    const activeAgentDir = path.resolve(this.options.getAgentDir());
    const activeProfileId = this.options.getProfileId?.();
    const baseCwd = path.resolve(String(request.cwd || process.cwd()));
    if (!existsSync(baseCwd)) throw new Error(`Workspace does not exist: ${baseCwd}`);
    const depth = clamp(Math.floor(num(request.depth)), 0, 10);
    const maxDepth = clamp(Math.floor(num(request.maxDepth ?? DEFAULT_MAX_DEPTH)), 1, 4);
    if (depth >= maxDepth) {
      throw new Error(`Maximum swarm depth (${maxDepth}) reached; nested spawning is disabled.`);
    }
    const tasks = Array.isArray(request.tasks) ? request.tasks : [];
    if (tasks.length === 0) throw new Error("tasks must contain at least one task");
    if (tasks.length > MAX_TASKS) throw new Error(`Too many tasks (${tasks.length}); maximum is ${MAX_TASKS}.`);
    const concurrency = clamp(Math.floor(num(request.concurrency ?? DEFAULT_CONCURRENCY)), 1, MAX_CONCURRENCY);
    const groupTimeout = clamp(
      Math.floor(num(request.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS)),
      1000,
      MAX_TASK_TIMEOUT_MS,
    );
    const tokenBudget =
      request.budgetTokens === undefined || request.budgetTokens === null || Number(request.budgetTokens) <= 0
        ? undefined
        : Math.floor(Number(request.budgetTokens));
    const costBudgetUsd =
      request.budgetCostUsd === undefined || request.budgetCostUsd === null || Number(request.budgetCostUsd) <= 0
        ? undefined
        : Number(request.budgetCostUsd);

    const idSet = new Set<string>();
    const normalizedTasks: Array<{
      id: string;
      task: string;
      role: string;
      policy: RolePolicy;
      profileId?: string;
      profileName?: string;
      agentDir?: string;
      model?: string;
      provider?: string;
      thinking?: string;
      isolation: SwarmIsolation;
      requestedIsolation?: SwarmIsolation;
      isolationFallback?: string;
      tools: string[];
      cwd: string;
      dependsOn: string[];
      timeoutMs: number;
      briefWarnings: string[];
    }> = [];

    const defaultModel = parseModelSpec(request.model);
    const defaultProvider = typeof request.provider === "string" && request.provider.trim() ? request.provider.trim() : defaultModel.provider;
    const defaultModelId = typeof request.model === "string" && request.model.trim() ? defaultModel.model : undefined;
    const defaultThinking =
      typeof request.thinking === "string" && THINKING_LEVELS.has(request.thinking) ? request.thinking : undefined;

    for (let index = 0; index < tasks.length; index++) {
      const raw = tasks[index];
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        if (readOnlyPhase) {
          throw new SwarmValidationError(
            "SWARM_READONLY_TASK_SHAPE_REJECTED",
            `${phaseLabel} read-only delegation requires task objects with an explicit role researcher or reviewer; string shorthand and non-object tasks are rejected.`,
          );
        }
        throw new Error(`Task #${index + 1} must be an object`);
      }
      const taskText = typeof raw.task === "string" ? raw.task.trim() : "";
      if (!taskText) {
        if (readOnlyPhase) {
          throw new SwarmValidationError(
            "SWARM_READONLY_TASK_SHAPE_REJECTED",
            `${phaseLabel} read-only delegation task #${index + 1} requires a non-empty task string and explicit role researcher or reviewer.`,
          );
        }
        throw new Error(`Task #${index + 1} requires a non-empty task`);
      }
      if (taskText.length > 60_000) throw new Error(`Task #${index + 1} is too long (max 60000 chars)`);
      let id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `t${index + 1}`;
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
        throw new Error(`Task id "${id}" is invalid; use letters, digits, _ or - (max 32)`);
      }
      if (idSet.has(id)) throw new Error(`Duplicate task id "${id}"`);
      idSet.add(id);
      let roleForNormalize: unknown = raw.role;
      if (readOnlyPhase) {
        const candidateRole = typeof raw.role === "string" ? raw.role.trim().toLowerCase() : "";
        if (!candidateRole || !SWARM_READONLY_ALLOWED_ROLES.has(candidateRole)) {
          throw new SwarmValidationError(
            "SWARM_READONLY_ROLE_REJECTED",
            `${phaseLabel} read-only delegation only allows role researcher or reviewer (case-insensitive); got ${raw.role === undefined || raw.role === null || String(raw.role).trim() === "" ? "omitted (default coder)" : `"${String(raw.role)}"`}; coder/tester and role aliases are rejected.`,
          );
        }
        roleForNormalize = candidateRole;
      }
      const roleResult = normalizeRole(roleForNormalize);
      if ("error" in roleResult) throw new Error(roleResult.error);
      let requestedIsolation: SwarmIsolation | undefined;
      let effectiveIsolation: SwarmIsolation;
      if (readOnlyPhase) {
        if (raw.isolation !== undefined && raw.isolation !== null && String(raw.isolation).trim() !== "") {
          const normalizedIsolation = String(raw.isolation).trim().toLowerCase();
          if (normalizedIsolation !== "readonly") {
            throw new SwarmValidationError(
              "SWARM_READONLY_ISOLATION_REJECTED",
              `${phaseLabel} read-only delegation requires isolation readonly or omitted (got "${String(raw.isolation)}"); shared/worktree isolation and worktree creation are rejected.`,
            );
          }
        }
        requestedIsolation = "readonly";
        effectiveIsolation = "readonly";
      } else {
        const isolationResult = normalizeIsolation(raw.isolation);
        if (isolationResult && typeof isolationResult === "object" && "error" in isolationResult) {
          throw new Error(isolationResult.error);
        }
        requestedIsolation = isolationResult as SwarmIsolation | undefined;
        if (roleResult.policy.isolation === "readonly") {
          if (requestedIsolation && requestedIsolation !== "readonly") {
            throw new SwarmValidationError(
              "SWARM_READONLY_ISOLATION_REJECTED",
              `Read-only role "${roleResult.role}" requires isolation readonly or omitted (got "${requestedIsolation}"); shared/worktree isolation and worktree creation are rejected.`,
            );
          }
          requestedIsolation = "readonly";
          effectiveIsolation = "readonly";
        } else {
          effectiveIsolation = requestedIsolation || roleResult.policy.isolation;
        }
      }
      const toolsResult = resolveTools(roleResult.role, roleResult.policy, raw.tools, effectiveIsolation, readOnlyPhase);
      if (!Array.isArray(toolsResult)) {
        const toolsError = toolsResult as { error: string; code?: string };
        if (toolsError.code) throw new SwarmValidationError(toolsError.code, toolsError.error);
        throw new Error(toolsError.error);
      }
      const taskCwd = raw.cwd
        ? path.resolve(baseCwd, String(raw.cwd))
        : baseCwd;
      if (!existsSync(taskCwd)) throw new Error(`Task "${id}" cwd does not exist: ${taskCwd}`);
      const timeoutMs = clamp(
        Math.floor(num(raw.timeoutMs ?? groupTimeout)),
        1000,
        MAX_TASK_TIMEOUT_MS,
      );
      const dependsOn = Array.isArray(raw.dependsOn)
        ? [...new Set(raw.dependsOn.map((dep) => String(dep ?? "").trim()).filter(Boolean))]
        : [];
      if (dependsOn.includes(id)) throw new Error(`Task "${id}" cannot depend on itself`);
      const profileRef = typeof raw.profile === "string" ? raw.profile.trim() : "";
      let resolvedProfile: { id: string; name: string; agentDir: string } | undefined;
      if (profileRef) {
        if (!this.options.resolveProfile) {
          throw new Error(`Unknown profile: ${profileRef} (profiles are unavailable)`);
        }
        const resolved = this.options.resolveProfile(profileRef);
        if (!resolved) throw new Error(`Unknown profile: ${profileRef}`);
        resolvedProfile = { id: resolved.id, name: resolved.name, agentDir: path.resolve(resolved.agentDir) };
      }
      const taskModel = parseModelSpec(raw.model);
      const explicitProvider =
        typeof raw.provider === "string" && raw.provider.trim() ? raw.provider.trim() : undefined;
      const explicitModel =
        typeof raw.model === "string" && raw.model.trim() ? taskModel.model : undefined;
      const explicitThinking =
        typeof raw.thinking === "string" && THINKING_LEVELS.has(raw.thinking) ? raw.thinking : undefined;
      // Profile-as-subagent: without explicit task model/provider/thinking let
      // the target profile's settings/models resolve its own defaults instead
      // of forcing the active parent profile's model onto the child.
      const inheritParentDefaults = !resolvedProfile;
      const provider = explicitProvider || taskModel.provider || (inheritParentDefaults ? defaultProvider : undefined);
      const model = explicitModel || (inheritParentDefaults ? defaultModelId : undefined);
      const thinking = explicitThinking ?? (inheritParentDefaults ? defaultThinking : undefined);
      normalizedTasks.push({
        id,
        task: taskText,
        role: roleResult.role,
        policy: roleResult.policy,
        profileId: resolvedProfile?.id,
        profileName: resolvedProfile?.name,
        agentDir: resolvedProfile?.agentDir,
        model,
        provider: provider || undefined,
        thinking,
        isolation: effectiveIsolation,
        requestedIsolation,
        isolationFallback: undefined as string | undefined,
        tools: toolsResult,
        cwd: taskCwd,
        dependsOn,
        timeoutMs,
        briefWarnings: analyzeBrief(taskText),
      });
    }

    // Validate dependencies and cycles.
    const byId = new Map(normalizedTasks.map((task) => [task.id, task]));
    for (const task of normalizedTasks) {
      for (const dep of task.dependsOn) {
        if (!byId.has(dep)) throw new Error(`Task "${task.id}" depends on unknown task "${dep}"`);
      }
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (id: string) => {
      if (visited.has(id)) return;
      if (visiting.has(id)) throw new Error(`Dependency cycle detected at task "${id}"`);
      visiting.add(id);
      for (const dep of byId.get(id)!.dependsOn) visit(dep);
      visiting.delete(id);
      visited.add(id);
    };
    for (const task of normalizedTasks) visit(task.id);

    this.loadHistory();
    const usedNames = new Set<string>();
    for (const existing of this.groups.values()) {
      for (const existingAgent of existing.agents) {
        if (existingAgent.displayName) usedNames.add(existingAgent.displayName);
      }
    }
    const displayNames = generateSwarmNames(normalizedTasks.length, Math.random, usedNames);

    const groupId = `swarm-${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const group: InternalGroup = {
      id: groupId,
      title:
        typeof request.title === "string" && request.title.trim()
          ? request.title.trim().slice(0, 120)
          : normalizedTasks.length === 1
            ? "Subagent"
            : `Swarm · ${normalizedTasks.length} tasks`,
      cwd: baseCwd,
      profileId: activeProfileId,
      agentDir: activeAgentDir,
      sessionId: typeof request.sessionId === "string" ? request.sessionId : undefined,
      sessionPath: typeof request.sessionPath === "string" ? request.sessionPath : undefined,
      phase,
      readOnly: readOnlyPhase,
      createdAt: now,
      updatedAt: now,
      status: "running",
      concurrency,
      maxDepth,
      depth,
      tokenBudget,
      costBudgetUsd,
      tokens: emptyUsage(),
      cost: 0,
      agents: normalizedTasks.map((task, index) => ({
        id: task.id,
        groupId,
        index,
        displayName: displayNames[index] || stableSwarmName(`${groupId}:${task.id}`),
        task: task.task,
        role: task.role,
        phase,
        readOnly: readOnlyPhase,
        profileId: task.profileId || activeProfileId,
        profileName: task.profileName,
        agentDir: task.agentDir || activeAgentDir,
        model: task.model,
        provider: task.provider,
        thinking: task.thinking,
        isolation: task.isolation,
        requestedIsolation: task.requestedIsolation,
        isolationFallback: task.isolationFallback,
        tools: task.tools,
        cwd: task.cwd,
        effectiveCwd: task.cwd,
        dependsOn: task.dependsOn,
        status: "queued",
        depth: depth + 1,
        createdAt: now,
        tokens: emptyUsage(),
        cost: 0,
        turns: 0,
        toolCalls: 0,
        lastText: "",
        output: "",
        changedFiles: [],
        timeoutMs: task.timeoutMs,
        extensionCount: 0,
        provisionalText: "",
        interimSummaries: [],
        briefWarnings: task.briefWarnings,
        _timeoutMs: task.timeoutMs,
      })),
      _activeCount: 0,
    };
    return group;
  }

  async run(request: SwarmRunRequest, res?: ServerResponse): Promise<SwarmGroupState> {
    if (this.stopping) throw new Error("Swarm runtime is stopping");
    const group = this.buildGroup(request);
    this.groups.set(group.id, group);
    if (this.groups.size > MAX_GROUPS) {
      const groupDir = this.groupDir(group);
      const finished = [...this.groups.values()]
        .filter((candidate) => candidate._finished && this.groupDir(candidate) === groupDir)
        .sort((a, b) => a.createdAt - b.createdAt);
      while (this.groups.size > MAX_GROUPS && finished.length > 0) {
        const oldest = finished.shift()!;
        this.groups.delete(oldest.id);
        for (const agent of oldest.agents) {
          if (!agent.worktreePath) continue;
          const wtPath = agent.worktreePath;
          const repoRoot = agent.worktreeRepoRoot;
          agent.worktreePath = undefined;
          agent.worktreeRepoRoot = undefined;
          agent.worktreeBaseSha = undefined;
          agent.worktreeAvailable = false;
          void removeWorktree(repoRoot, wtPath);
        }
      }
    }
    if (res) {
      group._response = res;
      group._streamOwner = true;
      ndjsonHeaders(res);
      this.startStreamHeartbeat(res);
      res.on("close", () => {
        const wasOwner = group._response === res && Boolean(group._streamOwner);
        if (group._response === res) {
          group._response = undefined;
          group._streamOwner = false;
        }
        if (!res.writableEnded && !group._finished && wasOwner && !groupHasAwaitingDecision(group)) {
          this.cancelGroupInternal(group, "Client disconnected");
        }
      });
    }
    const runPromise = new Promise<SwarmGroupState>((resolve) => {
      group._resolveRun = resolve;
    });
    this.writeStream(group, { type: "state", group: serializeGroup(group, false, true) });
    this.options.onState?.(this.listGroupsPreview());
    this.recordEvent(group, { recordType: "group_start", status: group.status, message: group.title });
    this.emitState();
    this.log(`group ${group.id}: ${group.title} (${group.agents.length} tasks, concurrency ${group.concurrency})`);
    this.pump(group);
    return await runPromise;
  }

  // -------------------------------------------------------------------------
  // Scheduler
  // -------------------------------------------------------------------------

  private pump(group: InternalGroup): void {
    if (group._finished || group._finishing) return;
    if (group._budgetError) {
      if (group._activeCount === 0) this.finalizeGroup(group);
      return;
    }
    if (group._cancelled) {
      if (group._activeCount === 0) this.finalizeGroup(group);
      return;
    }

    // Resolve dependency failures first.
    let changed = true;
    while (changed) {
      changed = false;
      for (const agent of group.agents) {
        if (agent.status !== "queued") continue;
        const deps = agent.dependsOn
          .map((depId) => group.agents.find((candidate) => candidate.id === depId))
          .filter((dep): dep is InternalAgent => Boolean(dep));
        const badDep = deps.find(
          (dep) => dep.status === "failed" || dep.status === "aborted" || dep.status === "cancelled" || dep.status === "skipped",
        );
        if (badDep) {
          agent.status = "skipped";
          agent.error = `Dependency ${badDep.id} ${badDep.status}`;
          agent.endedAt = Date.now();
          agent.durationMs = 0;
          agent.activity = "skipped";
          group.updatedAt = Date.now();
          changed = true;
          this.emitState();
        }
      }
    }

    for (const agent of group.agents) {
      if (group._finished || group._finishing) return;
      if (group._activeCount >= group.concurrency) break;
      if (agent.status !== "queued") continue;
      const deps = agent.dependsOn
        .map((depId) => group.agents.find((candidate) => candidate.id === depId))
        .filter((dep): dep is InternalAgent => Boolean(dep));
      if (!deps.every((dep) => dep.status === "completed")) continue;
      agent.status = "running";
      agent.startedAt = Date.now();
      agent.activity = "starting";
      group._activeCount += 1;
      group.updatedAt = Date.now();
      this.recordEvent(group, { recordType: "agent_start", agentId: agent.id, message: agent.role });
      this.emitState(group, true);
      void this.startAgent(group, agent);
    }

    const queuedOrRunning = group.agents.some((agent) => agent.status === "queued" || agent.status === "running");
    if (!queuedOrRunning && group._activeCount === 0) {
      this.finalizeGroup(group);
    }
  }

  private async startAgent(group: InternalGroup, agent: InternalAgent): Promise<void> {
    const agentDir = agent.agentDir || group.agentDir || this.options.getAgentDir();
    let promptDir: string | undefined;
    let handle: RunningHandle | undefined;
    try {
      if (agent._cancel) {
        this.completeAgent(group, agent, agent._cancel.status, agent._cancel.reason);
        return;
      }
      let effectiveCwd = agent.cwd;
      let worktreeRepoRoot: string | undefined;

      if (agent.isolation === "worktree") {
        const worktree = await createWorktree(agentDir, group.id, agent.id, agent.cwd);
        if (!worktree.ok) {
          const worktreeError = "error" in worktree ? worktree.error : "unknown error";
          // Fail closed: shared writes to the main workspace must be explicit.
          throw new Error(`Worktree isolation failed: ${worktreeError}`);
        }
        effectiveCwd = worktree.path;
        worktreeRepoRoot = worktree.repoRoot;
        agent.worktreePath = worktree.path;
        agent.worktreeRepoRoot = worktree.repoRoot;
        agent.worktreeBaseSha = worktree.baseSha;
        agent.worktreeAvailable = true;
      }
      agent.effectiveCwd = effectiveCwd;

      if (agent._cancel) {
        await removeWorktree(worktreeRepoRoot, agent.worktreePath);
        if (agent.worktreePath) {
          agent.worktreePath = undefined;
          agent.worktreeRepoRoot = undefined;
          agent.worktreeBaseSha = undefined;
          agent.worktreeAvailable = false;
        }
        this.completeAgent(group, agent, agent._cancel.status, agent._cancel.reason);
        return;
      }

      let runtime: ResolvedPiRuntime;
      try {
        runtime = this.options.resolveRuntime(effectiveCwd, agentDir);
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : String(error));
      }

      promptDir = path.join(agentDir, "swarm", "runtime", group.id, agent.id);
      mkdirSync(promptDir, { recursive: true });
      const promptPath = path.join(promptDir, "role.md");
      writeFileSync(promptPath, roleSystemPrompt(agent), { encoding: "utf8", mode: 0o600 });

      handle = {
        child: new PiRpc(),
        agent,
        group,
        startedAt: Date.now(),
        promptDir,
        worktreeRepoRoot,
        runtime,
        effectiveCwd,
      };
      agent._handle = handle;
      this.setRunningHandle(handle);
      await this.launchHandleChild(handle);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (agent._cancel) {
        await removeWorktree(handle?.worktreeRepoRoot, agent.worktreePath);
        if (agent.worktreePath) {
          agent.worktreePath = undefined;
          agent.worktreeRepoRoot = undefined;
          agent.worktreeBaseSha = undefined;
          agent.worktreeAvailable = false;
        }
        this.completeAgent(group, agent, agent._cancel.status, agent._cancel.reason);
      } else {
        if (handle?.child.isRunning) {
          try {
            await handle.child.stop();
          } catch {}
        }
        await removeWorktree(handle?.worktreeRepoRoot, agent.worktreePath);
        if (agent.worktreePath) {
          agent.worktreePath = undefined;
          agent.worktreeRepoRoot = undefined;
          agent.worktreeBaseSha = undefined;
          agent.worktreeAvailable = false;
        }
        if (promptDir) {
          try {
            rmSync(promptDir, { recursive: true, force: true });
          } catch {}
        }
        this.completeAgent(group, agent, "failed", message);
      }
    }
  }

  private buildHandleSpawn(handle: RunningHandle): { args: string[]; env: Record<string, string> } {
    const { agent, group, runtime, effectiveCwd, promptDir } = handle;
    if (!promptDir) throw new Error("Missing subagent prompt directory");
    const agentDir = agent.agentDir || group.agentDir || this.options.getAgentDir();
    const rolePolicy = ROLE_POLICIES[agent.role] || ROLE_POLICIES.coder;
    const promptPath = path.join(promptDir, "role.md");
    const args = [...runtime.baseArgs];
    args.push("--session-dir", path.join(resolveSessionRoot(agentDir), "swarm"));
    args.push("--name", `swarm · ${agent.role}`);
    args.push("--append-system-prompt", promptPath);
    let provider = agent.provider;
    let model = agent.model;
    if (!provider && model && model.includes("/")) {
      const parsed = parseModelSpec(model);
      provider = parsed.provider;
      model = parsed.model;
    }
    if (provider) args.push("--provider", provider);
    if (model) args.push("--model", model);
    if (agent.thinking) args.push("--thinking", agent.thinking);
    const readOnlyResearchChild =
      agent.readOnly === true ||
      group.phase === "ask" ||
      group.phase === "plan" ||
      agent.isolation === "readonly" ||
      rolePolicy.isolation === "readonly";
    const noMcpChild = readOnlyResearchChild;
    // Subagents never get the plugins/IDE bridge env or excluded agent tools.
    // Read-only children also get an explicit read-only --tools allowlist and
    // defense-in-depth exclusions: no edit/write/bash, worktree, delegation or
    // state-mutating tools can be declared or activated. All exclusions are
    // passed in one comma-separated --exclude-tools flag.
    args.push(...buildSubagentToolArgs(agent.tools, readOnlyResearchChild));
    if (noMcpChild) {
      args.push("--no-mcp");
    }
    const permissionInfo = getPermissionBridge()?.getInfo();
    const permissionEnv: Record<string, string> = permissionInfo
      ? { PI_NOOK_PERMISSION_URL: permissionInfo.url, PI_NOOK_PERMISSION_TOKEN: permissionInfo.token }
      : {
          PI_NOOK_PERMISSION_URL: process.env.PI_NOOK_PERMISSION_URL || "",
          PI_NOOK_PERMISSION_TOKEN: process.env.PI_NOOK_PERMISSION_TOKEN || "",
        };
    const env: Record<string, string> = {
      ...runtime.env,
      PI_NOOK_PROFILE_ID: resolveSubagentProfileId(agent.profileId, group.profileId, this.options.getProfileId?.()),
      PI_CODING_AGENT_DIR: agentDir,
      // Nested spawning is disabled: child processes never receive the bridge.
      PI_NOOK_SWARM_URL: "",
      PI_NOOK_SWARM_TOKEN: "",
      PI_NOOK_SWARM_DEPTH: "",
      PI_NOOK_SWARM_PARENT: agent.id,
      PI_NOOK_SWARM_PHASE: group.phase || "build",
      PI_NOOK_FORCE_READONLY: readOnlyResearchChild ? "1" : "",
      PI_NOOK_BROWSER_URL: "",
      PI_NOOK_BROWSER_TOKEN: "",
      PI_NOOK_CHECKPOINT_URL: "",
      PI_NOOK_CHECKPOINT_TOKEN: "",
      PI_NOOK_MCP_CONTROL: "",
      PI_NOOK_LSP_URL: "",
      PI_NOOK_LSP_TOKEN: "",
      PI_NOOK_THEME_URL: "",
      PI_NOOK_THEME_TOKEN: "",
      PI_NOOK_PLUGINS_URL: "",
      PI_NOOK_PLUGINS_TOKEN: "",
      PI_NOOK_ROUTINES_URL: "",
      PI_NOOK_ROUTINES_TOKEN: "",
      PI_NOOK_IDE_URL: "",
      PI_NOOK_IDE_TOKEN: "",
      PI_NOOK_IDE_WORKSPACE: "",
      PI_NOOK_CONFIG_URL: "",
      PI_NOOK_CONFIG_TOKEN: "",
      PI_NOOK_CONFIG_WORKSPACE: "",
      ...permissionEnv,
      PI_NOOK_PERMISSION_GROUP_ID: group.id,
      PI_NOOK_PERMISSION_AGENT_ID: agent.id,
      PI_NOOK_PERMISSION_AGENT_NAME: agent.displayName || stableSwarmName(`${group.id}:${agent.id}`),
      PI_NOOK_PERMISSION_ROLE: "subagent",
      PI_NOOK_PERMISSION_SESSION_ID: group.sessionId || "",
      PI_NOOK_PERMISSION_CWD: effectiveCwd,
    };
    return { args, env };
  }

  private async launchHandleChild(handle: RunningHandle): Promise<void> {
    const { agent, group, child, runtime, effectiveCwd } = handle;
    const { args, env } = this.buildHandleSpawn(handle);
    child.on("record", (record: any) => {
      if (handle.child !== child) return;
      this.onChildRecord(handle, record);
    });
    child.on("exit", (info: any) => {
      if (handle.child !== child) return;
      if (agent._finished || agent._finishing) return;
      if (agent._cancel) {
        this.completeAgent(group, agent, agent._cancel.status, agent._cancel.reason);
        return;
      }
      const code = info?.code ?? info?.signal ?? "unknown";
      const reason = `Pi RPC exited (${code})`;
      if (this.scheduleSubagentRetry(handle, reason)) return;
      this.completeAgent(group, agent, "failed", reason);
    });
    const agentDir = agent.agentDir || group.agentDir || this.options.getAgentDir();
    mkdirSync(path.join(resolveSessionRoot(agentDir), "swarm"), { recursive: true });
    await child.start({
      executable: runtime.executable,
      args,
      env,
      cwd: effectiveCwd,
    });
    const stateResult = await child.command<any>({ type: "get_state" }, 20_000).catch(() => null);
    if (stateResult) {
      const sessionFile =
        typeof stateResult.sessionFile === "string"
          ? stateResult.sessionFile
          : typeof stateResult.session === "string"
            ? stateResult.session
            : undefined;
      if (sessionFile) agent.sessionPath = sessionFile;
      if (stateResult.model?.id && !agent.model) agent.model = stateResult.model.id;
      if (stateResult.model?.provider && !agent.provider) agent.provider = stateResult.model.provider;
      if (stateResult.thinkingLevel && !agent.thinking) agent.thinking = stateResult.thinkingLevel;
    }
    if (agent._cancel) {
      this.cancelRunningHandle(handle, agent._cancel.reason);
      return;
    }
    const taskTimeout = clamp(
      Math.floor(num(agent._timeoutMs ?? agent.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS)),
      1000,
      MAX_TASK_TIMEOUT_MS,
    );
    agent._timeoutMs = taskTimeout;
    agent.timeoutMs = taskTimeout;
    const previousDeadline = agent.deadlineAt;
    if ((agent.retryCount ?? 0) > 0 && typeof previousDeadline === "number" && Number.isFinite(previousDeadline)) {
      this.armTimeoutTimer(handle, taskTimeout, previousDeadline);
    } else {
      this.armTimeoutTimer(handle, taskTimeout);
    }
    const prompt = buildTaskPrompt(group, agent);
    const promptResult = await child.command<any>({ type: "prompt", message: prompt }, 60_000);
    if (promptResult?.disposition === "handled") {
      // Extension command consumed the prompt without starting a run; settle.
      if (!agent._finished && !agent._finishing) this.completeAgent(group, agent, "completed", undefined);
    }
  }

  private scheduleSubagentRetry(handle: RunningHandle, reason: string): boolean {
    const { group, agent } = handle;
    if (agent._finished || agent._finishing) return false;
    if (handle.retrying) return true;
    if (agent._cancel || group._cancelled || group._budgetError) return false;
    if (!isRetryableSubagentProviderError(reason)) return false;
    const retriesUsed = agent.retryCount ?? 0;
    if (retriesUsed >= SWARM_MAX_PROVIDER_RETRIES) return false;
    handle.retrying = true;
    const attempt = retriesUsed + 1;
    const maxAttempts = SWARM_MAX_PROVIDER_RETRIES;
    const delayMs = Math.min(
      SWARM_PROVIDER_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
      SWARM_PROVIDER_RETRY_MAX_DELAY_MS,
    );
    agent.retryCount = attempt;
    agent.maxRetries = maxAttempts;
    agent._retryReason = reason;
    agent.error = undefined;
    agent.activity = `retrying ${attempt}/${maxAttempts}`;
    if (handle.timeoutTimer) {
      clearTimeout(handle.timeoutTimer);
      handle.timeoutTimer = undefined;
    }
    group.updatedAt = Date.now();
    this.recordEvent(group, {
      recordType: "agent_retry",
      agentId: agent.id,
      attempt,
      maxAttempts,
      delayMs,
      errorMessage: reason,
      message: `provider failure · retrying ${attempt}/${maxAttempts} in ${Math.round(delayMs / 1000)}s`,
    });
    this.emitState(group, true);
    this.log(`group ${group.id}: subagent ${agent.id} retrying after provider failure (${attempt}/${maxAttempts}): ${reason}`);
    void this.runSubagentRetry(handle, delayMs);
    return true;
  }

  private async runSubagentRetry(handle: RunningHandle, delayMs: number): Promise<void> {
    const { group, agent } = handle;
    try {
      if (handle.child.isRunning) {
        try {
          await handle.child.stop();
        } catch {}
      }
      const waitUntil = Date.now() + delayMs;
      while (Date.now() < waitUntil) {
        if (agent._finished || agent._finishing) return;
        if (agent._cancel) {
          this.completeAgent(group, agent, agent._cancel.status, agent._cancel.reason);
          return;
        }
        if (group._cancelled || group._budgetError) return;
        await sleep(Math.min(100, waitUntil - Date.now()));
      }
      if (agent._finished || agent._finishing) return;
      if (agent._cancel) {
        this.completeAgent(group, agent, agent._cancel.status, agent._cancel.reason);
        return;
      }
      if (group._cancelled || group._budgetError) return;
      if (agent._handle !== handle) return;
      handle.retrying = false;
      handle.child = new PiRpc();
      await this.launchHandleChild(handle);
    } catch (error) {
      handle.retrying = false;
      if (agent._finished || agent._finishing) return;
      const message = error instanceof Error ? error.message : String(error);
      this.completeAgent(group, agent, "failed", message || agent._retryReason || "Subagent retry failed");
    }
  }

  private onChildRecord(handle: RunningHandle, record: any): void {
    const { group, agent } = handle;
    if (!record || typeof record !== "object") return;
    if (record.type === "extension_ui_request") {
      const method = String(record.method || "");
      if (["select", "confirm", "input", "editor"].includes(method) && typeof record.id === "string") {
        try {
          handle.child.writeRaw({ type: "extension_ui_response", id: record.id, cancelled: true });
        } catch {}
      }
      return;
    }
    switch (record.type) {
      case "agent_start":
        agent.activity = "thinking";
        this.scheduleEmit(group);
        break;
      case "message_start":
        if (record.message?.role === "assistant") {
          agent._partialText = "";
          agent.activity = "thinking";
          this.scheduleEmit(group);
        }
        break;
      case "message_update": {
        const event = record.assistantMessageEvent;
        if (event?.type === "text_delta" && typeof event.delta === "string") {
          agent.activity = "writing";
          agent._partialText = `${agent._partialText || ""}${event.delta}`;
          if (agent._partialText.length > 6000) agent._partialText = agent._partialText.slice(-6000);
          agent.lastText = agent._partialText;
          agent.provisionalText = agent._partialText.slice(-4000);
          this.scheduleEmit(group);
        } else if (event?.type === "thinking_delta") {
          agent.activity = "thinking";
        } else if (event?.type === "toolcall_delta") {
          agent.activity = "calling tool";
        }
        break;
      }
      case "message_end": {
        const message = record.message;
        if (!message || typeof message !== "object") break;
        if (message.role === "assistant") {
          agent.turns += 1;
          agent.toolCalls += countToolCalls(message.content);
          const usage = message.usage;
          if (usage) {
            agent.tokens.input += num(usage.input);
            agent.tokens.output += num(usage.output);
            agent.tokens.cacheRead += num(usage.cacheRead);
            agent.tokens.cacheWrite += num(usage.cacheWrite);
            const total =
              num(usage.totalTokens) ||
              num(usage.input) + num(usage.output) + num(usage.cacheRead) + num(usage.cacheWrite);
            agent.tokens.total += total;
            const cost = typeof usage.cost === "number" ? usage.cost : num(usage.cost?.total);
            agent.cost += cost;
          }
          if (message.model) agent.model = message.model;
          if (message.provider) agent.provider = message.provider;
          if (message.stopReason) agent.stopReason = message.stopReason;
          if (message.errorMessage) agent.errorMessage = message.errorMessage;
          else if (message.stopReason && message.stopReason !== "error") agent.errorMessage = undefined;
          const text = extractText(message.content);
          if (text) {
            agent.output = text.slice(0, MAX_OUTPUT_CHARS);
            agent.lastText = text.slice(-2000);
            agent.provisionalText = text.slice(-4000);
            const summaryText = text.trim().slice(0, 2000);
            const summaries = Array.isArray(agent.interimSummaries) ? [...agent.interimSummaries] : [];
            if (summaryText && summaries[summaries.length - 1]?.text !== summaryText) {
              summaries.push({ at: Date.now(), turns: agent.turns, text: summaryText });
              while (summaries.length > 8) summaries.shift();
              agent.interimSummaries = summaries;
            }
            agent._partialText = "";
          }
          agent.activity = agent.awaitingDecision ? "awaiting decision" : "thinking";
          this.recomputeTotals(group);
          this.scheduleEmit(group);
          this.recordEvent(group, {
            recordType: "message_end",
            agentId: agent.id,
            role: message.role,
            stopReason: message.stopReason,
            errorMessage: message.errorMessage,
            toolCalls: agent.toolCalls,
            usage: cloneUsage(agent.tokens),
            cost: agent.cost,
            textPreview: capEventString(text || agent.lastText || agent.provisionalText || ""),
          });
          if (this.checkBudget(group)) return;
        }
        break;
      }
      case "tool_execution_start":
        agent.activity = `tool ${String(record.toolName || "tool")}`;
        this.scheduleEmit(group);
        this.recordEvent(group, {
          recordType: "tool_start",
          agentId: agent.id,
          toolName: record.toolName,
          toolCallId: record.toolCallId,
          ...previewEventArgs(record.args),
        });
        break;
      case "tool_execution_end":
        agent.activity = "thinking";
        this.scheduleEmit(group);
        this.recordEvent(group, {
          recordType: "tool_end",
          agentId: agent.id,
          toolName: record.toolName,
          toolCallId: record.toolCallId,
          isError: Boolean(record.isError),
        });
        break;
      case "auto_retry_start": {
        const attempt = Math.max(1, Math.floor(num(record.attempt)) || 1);
        const maxAttempts = Math.max(0, Math.floor(num(record.maxAttempts)) || 0);
        const delayMs = Math.max(0, Math.floor(num(record.delayMs)) || 0);
        agent.activity = maxAttempts ? `retrying ${attempt}/${maxAttempts}` : "retrying";
        this.scheduleEmit(group);
        this.recordEvent(group, {
          recordType: "auto_retry",
          agentId: agent.id,
          attempt,
          maxAttempts,
          delayMs,
          errorMessage: typeof record.errorMessage === "string" ? capEventString(record.errorMessage) : undefined,
          message: `provider retry ${attempt}${maxAttempts ? `/${maxAttempts}` : ""}`,
        });
        break;
      }
      case "auto_retry_end": {
        if (record.success === false) {
          if (typeof record.finalError === "string" && record.finalError) agent.errorMessage = record.finalError;
        } else {
          agent.errorMessage = undefined;
        }
        if (!agent._finished && !agent._finishing) {
          agent.activity = agent.awaitingDecision ? "awaiting decision" : "thinking";
          this.scheduleEmit(group);
        }
        break;
      }
      case "agent_end":
        agent.activity = "finishing";
        this.scheduleEmit(group);
        break;
      case "agent_settled": {
        if (agent._finishing || agent._finished) break;
        if (agent._cancel) {
          this.completeAgent(group, agent, agent._cancel.status, agent._cancel.reason);
          break;
        }
        const stopReason = agent.stopReason;
        if (stopReason === "aborted") {
          this.completeAgent(group, agent, "aborted", agent.errorMessage || "Subagent aborted");
        } else if (stopReason === "error") {
          const reason = agent.errorMessage || "Subagent reported an error";
          if (this.scheduleSubagentRetry(handle, reason)) break;
          this.completeAgent(group, agent, "failed", reason);
        } else {
          this.completeAgent(group, agent, "completed", undefined);
        }
        break;
      }
      default:
        break;
    }
  }

  private recomputeTotals(group: InternalGroup): void {
    const tokens = emptyUsage();
    let cost = 0;
    for (const agent of group.agents) {
      tokens.input += agent.tokens.input;
      tokens.output += agent.tokens.output;
      tokens.cacheRead += agent.tokens.cacheRead;
      tokens.cacheWrite += agent.tokens.cacheWrite;
      tokens.total += agent.tokens.total;
      cost += agent.cost;
    }
    group.tokens = tokens;
    group.cost = cost;
    group.updatedAt = Date.now();
  }

  private checkBudget(group: InternalGroup): boolean {
    if (group._finished || group._finishing) return Boolean(group._budgetError);
    if (group._budgetError) return true;
    this.recomputeTotals(group);
    let over: string | undefined;
    if (group.tokenBudget !== undefined && group.tokens.total > group.tokenBudget) {
      over = `Token budget exceeded (${group.tokens.total} > ${group.tokenBudget})`;
    } else if (group.costBudgetUsd !== undefined && group.cost > group.costBudgetUsd) {
      over = `Cost budget exceeded ($${group.cost.toFixed(4)} > $${group.costBudgetUsd.toFixed(4)})`;
    }
    if (!over) return false;
    group._budgetError = over;
    group.error = over;
    group.updatedAt = Date.now();
    this.recordEvent(group, { recordType: "budget_error", errorMessage: over, status: "failed" });
    this.emitState(group, true);
    for (const agent of group.agents) {
      if (agent.status === "queued") {
        agent.status = "cancelled";
        agent.error = over;
        agent.endedAt = Date.now();
        agent.activity = "cancelled";
      } else if (agent.status === "running") {
        this.cancelAgentById(group, agent.id, "cancelled", over, false);
      }
    }
    if (group._activeCount === 0) this.finalizeGroup(group);
    return true;
  }

  // -------------------------------------------------------------------------
  // Completion and cancellation
  // -------------------------------------------------------------------------

  private armTimeoutTimer(handle: RunningHandle, timeoutMs: number, deadlineAt?: number): void {
    if (handle.timeoutTimer) {
      clearTimeout(handle.timeoutTimer);
      handle.timeoutTimer = undefined;
    }
    const bounded = clamp(Math.floor(num(timeoutMs)), 1000, MAX_TASK_TIMEOUT_MS);
    handle.agent.timeoutMs = bounded;
    const deadline = typeof deadlineAt === "number" && Number.isFinite(deadlineAt) ? deadlineAt : Date.now() + bounded;
    handle.agent.deadlineAt = deadline;
    const delay = Math.max(50, deadline - Date.now());
    handle.timeoutTimer = setTimeout(() => {
      if (handle.agent._finished || handle.agent._finishing) return;
      this.handleSoftTimeout(handle);
    }, delay);
    handle.timeoutTimer.unref?.();
  }

  private computeExtension(
    agent: InternalAgent,
    extensionMs?: number,
  ): { deadlineAt: number; timeoutMs: number; extensionMs: number } {
    const now = Date.now();
    const currentTimeout = clamp(
      Math.floor(num(agent._timeoutMs ?? agent.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS)),
      1000,
      MAX_TASK_TIMEOUT_MS,
    );
    const currentDeadline =
      typeof agent.deadlineAt === "number" && Number.isFinite(agent.deadlineAt)
        ? agent.deadlineAt
        : now + currentTimeout;
    if (extensionMs !== undefined && Number.isFinite(extensionMs) && extensionMs > 0) {
      const add = clamp(Math.floor(extensionMs), 1000, MAX_TASK_TIMEOUT_MS);
      const base = Math.max(now, currentDeadline);
      const deadlineAt = base + add;
      const startedAt = typeof agent.startedAt === "number" && Number.isFinite(agent.startedAt) ? agent.startedAt : now;
      const timeoutMs = clamp(deadlineAt - startedAt, 1000, MAX_TASK_TIMEOUT_MS);
      return { deadlineAt, timeoutMs, extensionMs: add };
    }
    // Default extension never shortens a running agent's existing deadline.
    const deadlineAt = Math.max(currentDeadline, now + currentTimeout);
    return { deadlineAt, timeoutMs: currentTimeout, extensionMs: currentTimeout };
  }

  private extendAgentInternal(group: InternalGroup, agent: InternalAgent, extensionMs?: number): boolean {
    if (agent._finished || agent._finishing || agent.status !== "running") return false;
    const ext = this.computeExtension(agent, extensionMs);
    agent.awaitingDecision = false;
    agent.deadlineExceededAt = undefined;
    agent.extensionCount = (agent.extensionCount ?? 0) + 1;
    agent._timeoutMs = ext.timeoutMs;
    agent.timeoutMs = ext.timeoutMs;
    agent.activity = "extended";
    const handle = this.getRunningHandle(group.id, agent.id) || agent._handle;
    if (handle) this.armTimeoutTimer(handle, ext.timeoutMs, ext.deadlineAt);
    group.updatedAt = Date.now();
    this.recordEvent(group, {
      recordType: "extend",
      agentId: agent.id,
      extensionMs: ext.extensionMs,
      extensionCount: agent.extensionCount ?? 0,
      timeoutMs: ext.timeoutMs,
    });
    return true;
  }

  private handleSoftTimeout(handle: RunningHandle): void {
    const { group, agent } = handle;
    if (agent._finished || agent._finishing || agent.awaitingDecision) return;
    handle.timeoutTimer = undefined;
    agent.awaitingDecision = true;
    agent.deadlineExceededAt = Date.now();
    agent.activity = "awaiting decision";
    agent.provisionalText = (agent._partialText || agent.lastText || agent.output || agent.provisionalText || "").slice(-4000) || undefined;
    group.updatedAt = Date.now();
    const snapshot = serializeGroup(group, true);
    this.emitState(group, true);
    this.writeStream(group, {
      type: "timeout",
      group: snapshot,
      agentId: agent.id,
      timeoutMs: agent._timeoutMs ?? agent.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
      deadlineExceededAt: agent.deadlineExceededAt,
      provisional: agent.provisionalText || "",
    });
    this.recordEvent(group, {
      recordType: "timeout",
      agentId: agent.id,
      timeoutMs: agent._timeoutMs ?? agent.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
      extensionCount: agent.extensionCount ?? 0,
      provisional: agent.provisionalText || "",
    });
    this.log(`group ${group.id}: subagent ${agent.id} reached soft deadline; awaiting orchestrator decision`);
  }

  private attachFollowStream(group: InternalGroup, res: ServerResponse): void {
    const snapshot = serializeGroup(group, true);
    if (group._finished) {
      ndjsonHeaders(res);
      try {
        res.write(`${JSON.stringify({ type: "result", group: snapshot, text: buildSummaryText(snapshot) })}\n`);
      } catch {}
      res.end();
      return;
    }
    group._response = res;
    group._streamOwner = false;
    ndjsonHeaders(res);
    this.startStreamHeartbeat(res);
    res.on("close", () => {
      if (group._response === res) {
        group._response = undefined;
        group._streamOwner = false;
      }
    });
    this.writeStream(group, { type: "state", group: serializeGroup(group, false, true) });
  }

  private cancelRunningHandle(handle: RunningHandle, reason: string): void {
    if (handle.aborting) return;
    handle.aborting = true;
    void (async () => {
      try {
        if (handle.child.isRunning) {
          try {
            await handle.child.command({ type: "clear_queue" }, 1500);
          } catch {}
          try {
            await handle.child.command({ type: "abort" }, 2500);
          } catch {}
        }
      } catch {}
      const agent = handle.agent;
      if (!agent._finished && !agent._finishing) {
        const status = agent._cancel?.status || "cancelled";
        const message = agent._cancel?.reason || reason;
        this.completeAgent(handle.group, agent, status, message);
      }
    })();
  }

  private async refreshAndCleanupWorktree(agent: InternalAgent, repoRootOverride?: string): Promise<void> {
    if (!agent.worktreePath) return;
    const changed = await listWorktreeChangedFiles(agent.worktreePath, agent.worktreeBaseSha);
    agent.changedFiles = changed.ok && !changed.truncated ? changed.files : [];
    agent.worktreeAvailable = existsSync(agent.worktreePath);
    let hasCommits = false;
    if (agent.worktreeBaseSha) {
      const head = await executeGit(agent.worktreePath, ["rev-parse", "HEAD"], 5000);
      hasCommits = !head.ok || head.stdout.trim() !== agent.worktreeBaseSha;
    }
    if (changed.ok && !changed.truncated && agent.changedFiles.length === 0 && !hasCommits) {
      await removeWorktree(repoRootOverride || agent.worktreeRepoRoot, agent.worktreePath);
      agent.worktreePath = undefined;
      agent.worktreeRepoRoot = undefined;
      agent.worktreeBaseSha = undefined;
      agent.worktreeAvailable = false;
    }
  }

  private completeAgent(
    group: InternalGroup,
    agent: InternalAgent,
    status: SwarmAgentStatus,
    error: string | undefined,
  ): void {
    if (agent._finished || agent._finishing) return;
    agent._finishing = true;
    const handle = this.getRunningHandle(group.id, agent.id) || agent._handle;
    if (handle) {
      if (this.getRunningHandle(group.id, agent.id) === handle) {
        this.deleteRunningHandle(group.id, agent.id, handle);
      }
      if (handle.timeoutTimer) {
        clearTimeout(handle.timeoutTimer);
        handle.timeoutTimer = undefined;
      }
    }
    if (agent._cancel) {
      status = agent._cancel.status;
      error = agent._cancel.reason;
    }
    agent.awaitingDecision = false;
    if (agent.deadlineAt !== undefined) agent.deadlineAt = undefined;
    const finish = async () => {
      try {
        if (handle) {
          if (handle.child.isRunning) {
            await handle.child.stop();
          }
          await this.refreshAndCleanupWorktree(agent, handle.worktreeRepoRoot);
          if (handle.promptDir) {
            try {
              rmSync(handle.promptDir, { recursive: true, force: true });
            } catch {}
          }
        } else {
          await this.refreshAndCleanupWorktree(agent);
        }
      } catch {
        // best-effort cleanup
      } finally {
        agent.status = status;
        if (status === "recalled") {
          agent.stopReason = agent.stopReason || "recalled";
          if (!agent.provisionalText) agent.provisionalText = (agent._partialText || agent.lastText || agent.output || "").slice(-4000);
        }
        agent.error = status === "recalled" ? undefined : error;
        if (status === "recalled" && error) agent.recallReason = error;
        if (error && status !== "recalled" && !agent.errorMessage) agent.errorMessage = error;
        agent.endedAt = Date.now();
        agent.durationMs = Math.max(0, agent.endedAt - (agent.startedAt || agent.createdAt));
        agent.activity = status;
        const reportText = (agent.output || agent.provisionalText || agent.lastText || "").trim();
        agent.finalReport = extractFinalReport(reportText);
        agent.reportWarnings = validateFinalReport(agent, agent.finalReport, reportText);
        agent._finished = true;
        agent._finishing = false;
        group._activeCount = Math.max(0, group._activeCount - 1);
        group.updatedAt = Date.now();
        this.recomputeTotals(group);
        this.recordEvent(group, {
          recordType: "agent_end",
          agentId: agent.id,
          status,
          stopReason: agent.stopReason,
          errorMessage: agent.error,
          message: agent.error ? undefined : agent.finalReport?.outcome || agent.stopReason,
        });
        this.emitState(group, true);
        if (this.checkBudget(group)) {
          if (group._activeCount === 0) this.finalizeGroup(group);
        } else {
          this.pump(group);
        }
      }
    };
    void finish();
  }

  private cancelAgentById(
    group: InternalGroup,
    agentId: string,
    status: SwarmAgentStatus,
    reason: string,
    cascade = true,
  ): boolean {
    const agent = group.agents.find((candidate) => candidate.id === agentId);
    if (!agent || agent._finished || agent._finishing) return false;
    if (agent.status === "queued") {
      agent.status = status === "aborted" ? "cancelled" : status;
      agent.error = reason;
      agent.endedAt = Date.now();
      agent.durationMs = 0;
      agent.activity = "cancelled";
      group.updatedAt = Date.now();
      this.emitState(group, true);
      if (cascade) this.cascadeCancellation(group, agent.id, reason);
      this.pump(group);
      return true;
    }
    if (agent.status !== "running") return false;
    agent._cancel = { status, reason };
    agent.activity = "cancelling";
    group.updatedAt = Date.now();
    this.emitState(group, true);
    const handle = this.getRunningHandle(group.id, agent.id) || agent._handle;
    if (handle) {
      this.cancelRunningHandle(handle, reason);
    }
    // If startAgent is still preparing the worktree/runtime, it checks _cancel
    // at the next checkpoint and finishes with the requested status.
    if (cascade) this.cascadeCancellation(group, agent.id, reason);
    return true;
  }

  private cascadeCancellation(group: InternalGroup, sourceId: string, reason: string): void {
    const dependents = group.agents.filter(
      (candidate) => candidate.dependsOn.includes(sourceId) && !candidate._finished && !candidate._finishing,
    );
    for (const dependent of dependents) {
      const message = `Dependency ${sourceId} cancelled: ${reason}`;
      if (dependent.status === "queued") {
        dependent.status = "skipped";
        dependent.error = message;
        dependent.endedAt = Date.now();
        dependent.durationMs = 0;
        dependent.activity = "skipped";
        group.updatedAt = Date.now();
        this.cascadeCancellation(group, dependent.id, message);
      } else if (dependent.status === "running") {
        this.cancelAgentById(group, dependent.id, "cancelled", message, true);
      }
    }
    this.emitState();
  }

  private cancelGroupInternal(group: InternalGroup, reason: string): void {
    if (group._finished || group._finishing) return;
    group._cancelled = true;
    group._cancelReason = reason;
    group.error = group.error || reason;
    const queued = group.agents.filter((agent) => agent.status === "queued");
    for (const agent of queued) {
      agent.status = "cancelled";
      agent.error = reason;
      agent.endedAt = Date.now();
      agent.durationMs = 0;
      agent.activity = "cancelled";
    }
    const running = group.agents.filter((agent) => agent.status === "running");
    for (const agent of running) {
      this.cancelAgentById(group, agent.id, "cancelled", reason, false);
    }
    group.updatedAt = Date.now();
    this.emitState(group, true);
    if (group._activeCount === 0 && !running.some((agent) => !agent._finished && !agent._finishing)) {
      this.finalizeGroup(group);
    }
  }

  private finalizeGroup(group: InternalGroup): void {
    if (group._finished || group._finishing) return;
    if (group._activeCount > 0) return;
    if (group.agents.some((agent) => agent.status === "queued" || agent.status === "running")) return;
    group._finishing = true;
    if (group._stateTimer) {
      clearTimeout(group._stateTimer);
      group._stateTimer = undefined;
    }
    const now = Date.now();
    const statuses = group.agents.map((agent) => agent.status);
    const hardFailure = statuses.some((status) => status === "failed" || status === "aborted");
    const cancelledAny = statuses.some((status) => status === "cancelled");
    const skippedOnly = statuses.some((status) => status === "skipped");
    const successOrPartial = statuses.some((status) => status === "completed" || status === "recalled");
    group.partial = statuses.some((status) => status === "recalled") || (cancelledAny && successOrPartial);
    if (group._cancelled) {
      group.status = "cancelled";
      group.error = group.error || group._cancelReason || "Cancelled";
    } else if (group._budgetError) {
      group.status = "failed";
      group.error = group._budgetError;
    } else if (hardFailure || (skippedOnly && !group._recalled)) {
      group.status = "failed";
      group.error = group.error || "One or more subagents failed";
    } else if (cancelledAny) {
      group.status = "cancelled";
      group.error = group.error || "One or more subagents were cancelled";
    } else {
      group.status = "completed";
    }
    group.endedAt = now;
    group.updatedAt = now;
    group._finished = true;
    group._finishing = false;
    this.recomputeTotals(group);
    this.recordEvent(group, { recordType: "group_end", status: group.status, errorMessage: group.error, partial: Boolean(group.partial) });
    this.persistHistory();
    const snapshot = serializeGroup(group, true);
    const text = buildSummaryText(snapshot);
    this.writeStream(group, { type: "result", group: snapshot, text });
    if (group._response && !group._response.writableEnded && !group._response.destroyed) {
      try {
        group._response.end();
      } catch {}
    }
    group._response = undefined;
    this.emitState();
    group._resolveRun?.(snapshot);
    this.log(
      `group ${group.id} finished: ${group.status} (${group.agents.length} tasks, ${group.tokens.total} tokens, $${group.cost.toFixed(4)})`,
    );
  }

  // -------------------------------------------------------------------------
  // Completed-group history (survives app restarts, last MAX_GROUPS)
  // -------------------------------------------------------------------------

  private activeAgentDir(): string {
    return path.resolve(this.options.getAgentDir());
  }

  private groupDir(group: SwarmGroupState): string {
    return path.resolve(group.agentDir || this.options.getAgentDir());
  }

  private historyPathFor(agentDir: string): string {
    return path.join(agentDir, "swarm-history.json");
  }

  private loadHistory(dirInput?: string): void {
    const dir = path.resolve(dirInput || this.options.getAgentDir());
    if (this.historyLoadedDirs.has(dir)) return;
    this.historyLoadedDirs.add(dir);
    const file = this.historyPathFor(dir);
    if (!existsSync(file)) return;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      const saved = Array.isArray(parsed?.groups) ? parsed.groups : [];
      const activeProfileId = this.options.getProfileId?.();
      for (const raw of saved) {
        if (!raw || typeof raw.id !== "string" || this.groups.has(raw.id)) continue;
        const groupAgentDir = typeof raw.agentDir === "string" && raw.agentDir.trim() ? path.resolve(raw.agentDir) : dir;
        const groupProfileId = typeof raw.profileId === "string" && raw.profileId ? raw.profileId : groupAgentDir === this.activeAgentDir() ? activeProfileId : undefined;
        const agents: InternalAgent[] = (Array.isArray(raw.agents) ? raw.agents : []).map((item: any) => ({
          ...item,
          groupId: raw.id,
          profileId: typeof item.profileId === "string" && item.profileId ? item.profileId : groupProfileId,
          profileName: typeof item.profileName === "string" && item.profileName ? item.profileName : undefined,
          agentDir: typeof item.agentDir === "string" && item.agentDir.trim() ? path.resolve(item.agentDir) : groupAgentDir,
          displayName: typeof item.displayName === "string" && item.displayName.trim() ? item.displayName : stableSwarmName(`${raw.id}:${item.id || "agent"}`),
          tools: Array.isArray(item.tools) ? item.tools : [],
          dependsOn: Array.isArray(item.dependsOn) ? item.dependsOn : [],
          changedFiles: Array.isArray(item.changedFiles) ? item.changedFiles : [],
          appliedFiles: Array.isArray(item.appliedFiles) ? item.appliedFiles : undefined,
          briefWarnings: Array.isArray(item.briefWarnings) ? item.briefWarnings : undefined,
          finalReport: item.finalReport && typeof item.finalReport === "object" ? item.finalReport : undefined,
          reportWarnings: Array.isArray(item.reportWarnings) ? item.reportWarnings : undefined,
          tokens: {
            input: Number(item.tokens?.input) || 0,
            output: Number(item.tokens?.output) || 0,
            cacheRead: Number(item.tokens?.cacheRead) || 0,
            cacheWrite: Number(item.tokens?.cacheWrite) || 0,
            total: Number(item.tokens?.total) || 0,
          },
          worktreeAvailable: Boolean(item.worktreePath && existsSync(item.worktreePath)),
          _finished: true,
          _finishing: false,
        }));
        const rawEvents = Array.isArray(raw.events) ? raw.events : [];
        const events = rawEvents
          .filter((event: any) => event && typeof event === "object" && typeof event.recordType === "string")
          .slice(-MAX_GROUP_EVENTS)
          .map((event: any, index: number) => ({
            ...event,
            seq: Number.isFinite(Number(event.seq)) ? Number(event.seq) : index + 1,
            groupId: raw.id,
            timestamp: Number.isFinite(Number(event.timestamp)) ? Number(event.timestamp) : Date.now(),
            recordType: String(event.recordType),
          })) as SwarmTimelineEvent[];
        const group: InternalGroup = {
          ...raw,
          profileId: groupProfileId,
          agentDir: groupAgentDir,
          events: undefined,
          agents,
          _events: events,
          _seq: Math.max(events.length ? Number(events[events.length - 1]?.seq) || 0 : 0, Number(raw._seq) || 0),
          tokens: {
            input: Number(raw.tokens?.input) || 0,
            output: Number(raw.tokens?.output) || 0,
            cacheRead: Number(raw.tokens?.cacheRead) || 0,
            cacheWrite: Number(raw.tokens?.cacheWrite) || 0,
            total: Number(raw.tokens?.total) || 0,
          },
          _finished: true,
          _finishing: false,
          _activeCount: 0,
        };
        this.groups.set(group.id, group);
      }
    } catch (error) {
      this.log(`failed to load swarm history: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Load history for a group anywhere: active profile first, then sibling profile dirs. */
  private findGroup(groupId: string): InternalGroup | undefined {
    const id = String(groupId || "");
    if (!id) return undefined;
    this.loadHistory();
    const existing = this.groups.get(id);
    if (existing) return existing;
    for (const dir of this.siblingHistoryDirs()) {
      if (this.historyLoadedDirs.has(dir)) continue;
      if (!existsSync(this.historyPathFor(dir))) continue;
      this.loadHistory(dir);
      const found = this.groups.get(id);
      if (found) return found;
    }
    return this.groups.get(id);
  }

  private siblingHistoryDirs(): string[] {
    const activeDir = this.activeAgentDir();
    const dirs = new Set<string>();
    for (const group of this.groups.values()) dirs.add(this.groupDir(group));
    const parent = path.dirname(activeDir);
    const profilesRoot = path.basename(parent) === "profiles" ? parent : path.join(parent, "profiles");
    if (existsSync(profilesRoot)) {
      try {
        for (const entry of readdirSync(profilesRoot, { withFileTypes: true })) {
          if (entry.isDirectory()) dirs.add(path.join(profilesRoot, entry.name));
        }
      } catch {}
    }
    return [...dirs];
  }

  private persistHistory(): void {
    try {
      const activeDir = this.activeAgentDir();
      const byDir = new Map<string, InternalGroup[]>();
      for (const group of this.groups.values()) {
        if (!group._finished) continue;
        const dir = this.groupDir(group);
        const list = byDir.get(dir) || [];
        list.push(group);
        byDir.set(dir, list);
      }
      for (const [dir, all] of byDir) {
        if (!existsSync(dir)) continue;
        const finished = all.sort((a, b) => b.createdAt - a.createdAt);
        const keep = new Set(finished.slice(0, MAX_GROUPS).map((group) => group.id));
        for (const group of finished) {
          if (keep.has(group.id)) continue;
          this.groups.delete(group.id);
          for (const agent of group.agents) {
            if (agent.worktreePath) void removeWorktree(agent.worktreeRepoRoot, agent.worktreePath);
          }
        }
        const groups = finished.filter((group) => keep.has(group.id)).map((group) => ({
          ...serializeGroup(group, false),
          events: Array.isArray(group._events) ? group._events.slice(-MAX_GROUP_EVENTS) : [],
          _seq: group._seq || 0,
        }));
        const file = this.historyPathFor(dir);
        mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        writeFileSync(tmp, `${JSON.stringify({ version: 1, savedAt: Date.now(), groups }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        renameSync(tmp, file);
      }
      void activeDir;
    } catch (error) {
      this.log(`failed to persist swarm history: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // -------------------------------------------------------------------------
  // Events / stream
  // -------------------------------------------------------------------------

  private scheduleEmit(group: InternalGroup): void {
    if (group._stateTimer) return;
    group._stateTimer = setTimeout(() => {
      group._stateTimer = undefined;
      if (group._finished) return;
      // The timer itself must flush the state. emitState(group) without the
      // immediate flag only re-arms this throttle, which silently starved the
      // NDJSON stream until the client's fetch body timeout (300s) killed it.
      this.emitState(group, true);
    }, 150);
  }

  private startStreamHeartbeat(res: ServerResponse): void {
    const configured = Number(this.options.streamHeartbeatMs);
    const intervalMs =
      Number.isFinite(configured) && configured > 0 ? Math.max(10, configured) : SWARM_STREAM_HEARTBEAT_MS;
    const timer = setInterval(() => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`${JSON.stringify({ type: "heartbeat", ts: Date.now() })}\n`);
      } catch {
        // The response close handler cleans up the timer.
      }
    }, intervalMs);
    timer.unref?.();
    const stop = () => clearInterval(timer);
    res.once("close", stop);
    res.once("finish", stop);
    res.once("error", stop);
  }

  private recordEvent(
    group: InternalGroup,
    input: Partial<SwarmTimelineEvent> & { recordType: string; agentId?: string },
  ): SwarmTimelineEvent {
    group._seq = (group._seq || 0) + 1;
    const event: SwarmTimelineEvent = {
      ...input,
      seq: group._seq,
      groupId: group.id,
      timestamp: typeof input.timestamp === "number" ? input.timestamp : Date.now(),
      recordType: String(input.recordType),
      message: capEventString(input.message),
      errorMessage: capEventString(input.errorMessage),
      provisional: capEventString(input.provisional),
      textPreview: capEventString(input.textPreview),
    };
    if (event.agentId) {
      const agent = group.agents.find((candidate) => candidate.id === event.agentId);
      if (agent?.displayName && !event.displayName) event.displayName = agent.displayName;
    }
    const events = Array.isArray(group._events) ? group._events : [];
    events.push(event);
    if (events.length > MAX_GROUP_EVENTS) events.splice(0, events.length - MAX_GROUP_EVENTS);
    group._events = events;
    try {
      this.options.onRecord?.({ type: "swarm:record", ...event });
    } catch {}
    return event;
  }

  private emitState(group?: InternalGroup, immediate = false): void {
    if (group && !immediate) {
      this.scheduleEmit(group);
      return;
    }
    if (group) {
      if (group._stateTimer) {
        clearTimeout(group._stateTimer);
        group._stateTimer = undefined;
      }
      this.writeStream(group, { type: "state", group: serializeGroup(group, false, true) });
    }
    try {
      this.options.onState?.(this.listGroupsPreview());
    } catch {}
  }

  private writeStream(group: InternalGroup, payload: Record<string, unknown>): void {
    const res = group._response;
    if (!res || res.writableEnded || res.destroyed) return;
    try {
      res.write(`${JSON.stringify(payload)}\n`);
    } catch {}
  }

  // -------------------------------------------------------------------------
  // HTTP bridge
  // -------------------------------------------------------------------------

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const auth = String(req.headers.authorization || "");
      const expected = `Bearer ${this.token}`;
      if (!this.token || auth !== expected) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }
      const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pi-nook-swarm", version: 1 });
        return;
      }
      if (req.method === "GET" && url.pathname === "/state") {
        const sessionId = url.searchParams.get("sessionId") || undefined;
        const groups = this.listGroupsPreview().filter((group) => !sessionId || group.sessionId === sessionId);
        const activeDir = this.activeAgentDir();
        const active = [...this.running.values()].filter((handle) => this.groupDir(handle.group) === activeDir).length;
        sendJson(res, 200, { ok: true, groups, active });
        return;
      }
      if (req.method === "GET" && url.pathname === "/events") {
        const groupId = url.searchParams.get("groupId") || "";
        if (!groupId) {
          sendJson(res, 400, { ok: false, error: "groupId is required" });
          return;
        }
        const limitParam = url.searchParams.get("limit");
        const limit = limitParam ? Number(limitParam) : undefined;
        const events = this.getGroupEvents(groupId, limit);
        if (!this.groups.has(groupId)) {
          sendJson(res, 404, { ok: false, error: "Swarm group not found", events: [] });
          return;
        }
        sendJson(res, 200, { ok: true, groupId, events });
        return;
      }
      if (req.method === "GET" && url.pathname === "/group") {
        const groupId = url.searchParams.get("groupId") || "";
        if (!groupId) {
          sendJson(res, 200, { ok: true, groups: this.listGroupsPreview() });
          return;
        }
        const group = this.findGroup(groupId);
        if (!group) {
          sendJson(res, 404, { ok: false, error: "Swarm group not found" });
          return;
        }
        sendJson(res, 200, { ok: true, group: serializeGroup(group, true) });
        return;
      }
      if (req.method === "POST" && url.pathname === "/extend") {
        const body = await readJsonBody(req).catch(() => ({}));
        const result = this.extendDeadline(
          String(body?.groupId || ""),
          typeof body?.agentId === "string" && body.agentId ? body.agentId : undefined,
          body?.extensionMs !== undefined ? Number(body.extensionMs) : undefined,
        );
        if (!result.ok || !result.group) {
          sendJson(res, 400, { ok: false, error: result.error || "Unable to extend swarm deadline", group: result.group });
          return;
        }
        if (body?.wait === false) {
          sendJson(res, 200, { ok: true, group: result.group });
          return;
        }
        const group = this.groups.get(String(body?.groupId || ""));
        if (!group) {
          sendJson(res, 404, { ok: false, error: "Swarm group not found" });
          return;
        }
        this.attachFollowStream(group, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/follow") {
        const body = await readJsonBody(req).catch(() => ({}));
        const group = this.findGroup(String(body?.groupId || ""));
        if (!group) {
          sendJson(res, 404, { ok: false, error: "Swarm group not found" });
          return;
        }
        this.attachFollowStream(group, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/recall") {
        const body = await readJsonBody(req).catch(() => ({}));
        const result = this.recall(
          String(body?.groupId || ""),
          typeof body?.agentId === "string" && body.agentId ? body.agentId : undefined,
        );
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }
      if (req.method === "POST" && url.pathname === "/spawn") {
        let body: SwarmRunRequest;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
          return;
        }
        try {
          await this.run(body, res);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const code = error instanceof SwarmValidationError ? error.code : undefined;
          const status = error instanceof SwarmValidationError ? error.status : 400;
          if (!res.headersSent) sendJson(res, status, { ok: false, error: message, ...(code ? { code } : {}) });
          else if (!res.writableEnded) res.end(`${JSON.stringify({ type: "error", error: message, ...(code ? { code } : {}) })}\n`);
        }
        return;
      }
      if (req.method === "POST" && url.pathname === "/cancel") {
        const body = await readJsonBody(req).catch(() => ({}));
        const groupId = typeof body?.groupId === "string" ? body.groupId.trim() : "";
        const agentId = typeof body?.agentId === "string" && body.agentId ? String(body.agentId) : undefined;
        let cancelled = false;
        if (groupId) {
          // groupId is authoritative: never fall through to a historical group
          // that happens to share a default agent id like t1.
          cancelled = this.cancel(groupId, agentId);
        } else if (agentId) {
          for (const group of this.groups.values()) {
            if (group._finished) continue;
            if (!group.agents.some((agent) => agent.id === agentId)) continue;
            if (this.cancel(group.id, agentId)) {
              cancelled = true;
              break;
            }
          }
        } else {
          cancelled = this.cancelAll();
        }
        sendJson(res, 200, { ok: true, cancelled });
        return;
      }
      if (req.method === "POST" && url.pathname === "/steer") {
        const body = await readJsonBody(req).catch(() => ({}));
        const groupId = typeof body?.groupId === "string" ? body.groupId.trim() : "";
        const agentId = typeof body?.agentId === "string" ? body.agentId.trim() : "";
        if (!groupId || !agentId) {
          sendJson(res, 400, { ok: false, steered: false, error: "groupId and agentId are required" });
          return;
        }
        const options = body?.extensionMs !== undefined ? { extensionMs: Number(body.extensionMs) } : undefined;
        const ok = await this.steer(groupId, agentId, String(body?.message || ""), options);
        sendJson(res, 200, { ok, steered: ok });
        return;
      }
      sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: message });
      else if (!res.writableEnded) {
        try {
          res.end();
        } catch {}
      }
    }
  }
}
