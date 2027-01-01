/**
 * swarm — delegate work to isolated Pi subagents inside Pi Nook.
 *
 * The Electron main process runs the Swarm runtime and exposes a loopback
 * HTTP bridge through environment variables:
 *   PI_NOOK_SWARM_URL, PI_NOOK_SWARM_TOKEN
 *
 * Tools are registered only when the bridge is available (Pi Nook RPC session).
 * Outside Pi Nook (e.g. plain Pi TUI) the extension keeps /swarm status helpful
 * and registers no tools.
 *
 * Tools:
 *   subagent — one focused task for a single isolated subagent
 *   swarm    — DAG of tasks with dependsOn, concurrency cap and budgets
 *
 * Command:
 *   /swarm [status|on|off|roles|stop [groupId]|help]
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  READONLY_DELEGATION_ROLES,
  READONLY_DELEGATION_TOOLS,
  applyDelegationToolVisibility,
  applyRuntimeStateToPromptOptions,
  getRuntimeState,
  isReadOnlyMode,
  setRuntimeDelegation,
} from "./ui/runtime-state.ts";
import { vlog } from "./ui/verbose-log.ts";

const BRIDGE_URL = String(process.env.PI_NOOK_SWARM_URL || "").trim().replace(/\/+$/, "");
const BRIDGE_TOKEN = String(process.env.PI_NOOK_SWARM_TOKEN || "").trim();
const BRIDGE_DEPTH = Number(process.env.PI_NOOK_SWARM_DEPTH || 0) || 0;
const BRIDGE_AVAILABLE = Boolean(BRIDGE_URL && BRIDGE_TOKEN);

interface SwarmProfileInfo {
  id: string;
  name: string;
  description: string;
}

function readAvailableProfiles(): SwarmProfileInfo[] {
  const raw = String(process.env.PI_NOOK_PROFILES || "").trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item: any) => item && typeof item === "object" && typeof item.id === "string" && item.id.trim())
      .map((item: any) => ({
        id: item.id.trim(),
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.id.trim(),
        description: typeof item.description === "string" ? item.description.trim().slice(0, 120) : "",
      }));
  } catch {
    return [];
  }
}

const AVAILABLE_PROFILES = readAvailableProfiles();
const PROFILE_GUIDANCE =
  AVAILABLE_PROFILES.length > 0
    ? `Profiles available for profile-as-subagent (set profile on a task to run it under that profile's memory/docs/sessions/settings/permissions and model/auth; omit for the active profile): ${AVAILABLE_PROFILES.map((profile) => `${profile.id}${profile.name && profile.name !== profile.id ? ` ${profile.name}` : ""}${profile.description ? ` — ${profile.description}` : ""}`).join("; ")}.`
    : "";

const STATE_TYPE = "swarm-mode";
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 8;
const DEFAULT_MAX_DEPTH = 2;
const MAX_OUTPUT_CHARS = 40_000;

const ROLE_DESCRIPTIONS: Record<string, string> = {
  researcher:
    "read-only investigation (read/grep/find/ls), summarizes findings; isolation readonly by default",
  reviewer:
    "read-only review of diffs, risks and tests (read/grep/find/ls); isolation readonly by default",
  tester:
    "runs tests/builds/checks with bash without edit/write; isolation worktree by default (Build only; rejected in Ask/Plan)",
  coder:
    "implements changes with edit/write/bash in an isolated git worktree by default (Build only; rejected in Ask/Plan)",
};

const READONLY_ROLE_SET = new Set<string>(READONLY_DELEGATION_ROLES);
const READONLY_TOOL_SET = new Set<string>(READONLY_DELEGATION_TOOLS);
const READ_ONLY_DELEGATION_GUIDANCE =
  "In Ask and Plan modes, Swarm delegation is read-only research only (optional, not mandatory): tasks must use role researcher or reviewer (case-insensitive) with isolation readonly or omitted; coder/tester, shared/worktree isolation, worktree creation, nested spawn and mutating tasks/tools are rejected before spawn, and children run with a read-only inspection tool allowlist. In Build mode with Swarm active, delegation to subagents is mandatory for substantive work as described below.";

export interface DelegationPreflightError {
  code: string;
  message: string;
}

class SwarmRequestError extends Error {
  code?: string;
  status?: number;
  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "SwarmRequestError";
    this.code = code;
    this.status = status;
  }
}

function readOnlyModeLabel(mode: string): string {
  return mode === "plan" ? "Plan mode" : "Ask mode";
}

/**
 * Extension-side preflight for Ask/Plan Swarm delegation. Mirrors the
 * electron/swarm.ts validator so mutating tasks are rejected before any bridge
 * request or group creation. Build mode returns null (full semantics).
 */
export function validateDelegationParamsForMode(
  toolName: string,
  params: any,
  mode: string = getRuntimeState().mode,
): DelegationPreflightError | null {
  if (!isReadOnlyMode(mode as any)) return null;
  if (toolName !== "subagent" && toolName !== "swarm") return null;
  const label = readOnlyModeLabel(mode);
  if (BRIDGE_DEPTH > 0) {
    return {
      code: "SWARM_READONLY_NESTED_REJECTED",
      message: `${label} read-only delegation cannot nested-spawn subagents.`,
    };
  }
  const validateTask = (task: any): DelegationPreflightError | null => {
    if (!task || typeof task !== "object" || Array.isArray(task)) {
      return {
        code: "SWARM_READONLY_TASK_SHAPE_REJECTED",
        message: `${label} read-only delegation requires task objects with an explicit role researcher or reviewer; string shorthand and missing roles would default to coder.`,
      };
    }
    const role = typeof task.role === "string" ? task.role.trim().toLowerCase() : "";
    if (!role) {
      return {
        code: "SWARM_READONLY_ROLE_REJECTED",
        message: `${label} read-only delegation requires role researcher or reviewer; an omitted role defaults to coder and is rejected.`,
      };
    }
    if (!READONLY_ROLE_SET.has(role)) {
      return {
        code: "SWARM_READONLY_ROLE_REJECTED",
        message: `${label} read-only delegation only allows role researcher or reviewer (got "${String(task.role)}"); coder/tester and mutating roles are rejected.`,
      };
    }
    const isolationRaw = task.isolation;
    if (isolationRaw !== undefined && isolationRaw !== null && String(isolationRaw).trim() !== "") {
      const isolation = String(isolationRaw).trim().toLowerCase();
      if (isolation !== "readonly") {
        return {
          code: "SWARM_READONLY_ISOLATION_REJECTED",
          message: `${label} read-only delegation requires isolation readonly or omitted (got "${String(isolationRaw)}"); shared/worktree isolation and worktree creation are rejected.`,
        };
      }
    }
    if (task.tools !== undefined) {
      if (!Array.isArray(task.tools) || task.tools.length === 0) {
        return {
          code: "SWARM_READONLY_TOOL_REJECTED",
          message: `${label} read-only delegation tools must be a non-empty array of read-only inspection tool names (${READONLY_DELEGATION_TOOLS.join(", ")}).`,
        };
      }
      if (task.tools.length > 16) {
        return {
          code: "SWARM_READONLY_TOOL_REJECTED",
          message: `${label} read-only delegation tools must contain at most 16 entries.`,
        };
      }
      for (const rawTool of task.tools) {
        const tool = String(rawTool ?? "").trim();
        if (!tool || !READONLY_TOOL_SET.has(tool)) {
          return {
            code: "SWARM_READONLY_TOOL_REJECTED",
            message: `${label} read-only delegation only allows read-only inspection tools (${READONLY_DELEGATION_TOOLS.join(", ")}); tool "${tool || String(rawTool)}" is rejected.`,
          };
        }
      }
    }
    return null;
  };
  if (toolName === "subagent") {
    if (!String(params?.task || "").trim()) {
      return {
        code: "SWARM_READONLY_TASK_SHAPE_REJECTED",
        message: `${label} read-only delegation requires a non-empty task brief.`,
      };
    }
    return validateTask(params);
  }
  const tasks = Array.isArray(params?.tasks) ? params.tasks : [];
  if (tasks.length === 0) {
    return {
      code: "SWARM_READONLY_TASK_SHAPE_REJECTED",
      message: `${label} read-only delegation requires at least one task object with role researcher or reviewer.`,
    };
  }
  for (let index = 0; index < tasks.length; index++) {
    const task = tasks[index];
    if (typeof task === "string") {
      return {
        code: "SWARM_READONLY_TASK_SHAPE_REJECTED",
        message: `${label} read-only delegation does not accept string shorthand tasks (they default to coder); use { task, role: "researcher" | "reviewer", isolation?: "readonly" }.`,
      };
    }
    if (!task || typeof task !== "object" || typeof task.task !== "string" || !task.task.trim()) {
      return {
        code: "SWARM_READONLY_TASK_SHAPE_REJECTED",
        message: `${label} read-only delegation task #${index + 1} requires a non-empty task string and explicit role researcher or reviewer.`,
      };
    }
    const error = validateTask(task);
    if (error) return error;
  }
  return null;
}

interface SwarmUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

interface SwarmFinalReport {
  outcome: string;
  changes: string[];
  verification: string[];
  evidence: string[];
  risks: string[];
  nextSteps: string[];
  structured: boolean;
}

interface SwarmAgentSnapshot {
  id: string;
  groupId?: string;
  index?: number;
  displayName?: string;
  task?: string;
  role: string;
  model?: string;
  provider?: string;
  thinking?: string;
  isolation?: string;
  tools?: string[];
  status: string;
  error?: string;
  output?: string;
  lastText?: string;
  activity?: string;
  durationMs?: number;
  turns?: number;
  toolCalls?: number;
  tokens?: SwarmUsage;
  cost?: number;
  changedFiles?: string[];
  sessionPath?: string;
  worktreePath?: string;
  timeoutMs?: number;
  deadlineAt?: number;
  deadlineExceededAt?: number;
  awaitingDecision?: boolean;
  extensionCount?: number;
  provisionalText?: string;
  interimSummaries?: Array<{ at: number; turns: number; text: string }>;
  briefWarnings?: string[];
  finalReport?: SwarmFinalReport;
  reportWarnings?: string[];
}

interface SwarmGroupSnapshot {
  id: string;
  title?: string;
  status: string;
  error?: string;
  tokens?: SwarmUsage;
  cost?: number;
  awaitingDecision?: boolean;
  partial?: boolean;
  agents: SwarmAgentSnapshot[];
}

interface SpawnResult {
  group: SwarmGroupSnapshot;
  text: string;
  awaitingDecision?: boolean;
  timeoutAgentId?: string;
  timeoutMs?: number;
}

type ProgressCallback = (update: { content: Array<{ type: "text"; text: string }>; details: any }) => void;

let swarmModeActive = false;
let swarmDelegatedThisRun = false;
let swarmNudgeIssuedThisRun = false;

function reconstructMode(ctx: ExtensionContext): void {
  try {
    let active = false;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === STATE_TYPE) {
        const data = entry.data as any;
        if (data && typeof data === "object") active = Boolean(data.active);
      }
    }
    swarmModeActive = BRIDGE_AVAILABLE ? active : false;
  } catch {
    swarmModeActive = false;
  }
  syncRuntimeDelegation();
}

function updateStatus(ctx: ExtensionContext): void {
  try {
    if (!ctx.hasUI) return;
    const text = swarmModeActive ? "● SWARM" : undefined;
    ctx.ui.setStatus("swarm", text);
  } catch {
    // ignore
  }
}

/**
 * Delegation is MANDATORY in Swarm mode; the lead acts as orchestrator.
 * Conventions below follow orchestrator-worker practice (Anthropic
 * multi-agent research, Anthropic context engineering, Claude Code
 * subagents) plus the shared-context caution from Cognition's
 * "Don't Build Multi-Agents".
 */
function swarmModeSection(): string {
  return [
    "**CURRENT MODE: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS.**",
    "Delegation to subagents is MANDATORY for substantive work in Swarm mode; you are the lead orchestrator, NOT the sole worker. Do NOT do heavy lifting yourself — broad exploration, large reads/searches, multi-file implementation, long test/build runs and independent verification belong to subagents. You own decomposition, detailed briefs, integration and final verification. Exception: Sole only for pure chat / tiny no-tool answers, or a single blocking lookup that must finish before independent parts can be defined.",
    "Tools: `subagent` (one focused task), `swarm` (DAG via dependsOn, concurrency up to 8, token/cost budgets), and `swarm_control` (status/extend/steer/recall/cancel for a running group). Each subagent gets a random fun display name like `Zippy Archibald`; use the name + id in updates, but address actions by `agentId`.",
    "",
    "MANDATORY FIRST ACTION RULE — before your FIRST substantive tool call: call `subagent` or `swarm` with a self-contained brief; only `todo` and `memory` may run first (plus `plan`/`ask_user_question` bookkeeping).",
    "- Delegate immediately for anything beyond pure chat / tiny no-tool answers: 2+ independent parts (two questions, separate files/areas, parallel implementation slices, a security review + a correctness review, fresh-context research, large file reads/searches), or any work that would flood your context or modify multiple files. Do not pre-solve or gather all the context yourself and then delegate leftovers.",
    "- Sole only for pure chat / tiny no-tool answers (one arithmetic answer, one simple lookup, one trivial edit) or one blocking context lookup that must finish before the independent parts can be defined. Do that lookup, then delegate the rest.",
    "",
    "When to delegate:",
    "- Every substantive task MUST be delegated: research across areas, reading/analyzing large code or logs, implementation slices in separate files, test/build/verification runs, independent review with fresh context.",
    "- Side investigation that would flood your context with logs/search results — a subagent returns a condensed structured report.",
    "When NOT to delegate:",
    "- Pure chat / tiny no-tool answers, single-file or direct-answer tasks that need no tools — do them yourself.",
    "- One blocking context lookup that must finish before independent parts can be defined; do that lookup, then delegate the rest.",
    "",
    "Orchestrator-worker conventions:",
    "- Detailed Brief contract — every task MUST be self-contained and include these sections (no vague «do it well»):",
    "  Goal: what must be achieved and why.",
    "  Why / Context: relevant background, constraints, prior findings, links to files/commands.",
    "  Scope & exact paths: files/directories/anchors to read or change; what is in scope and what is not.",
    "  Constraints & non-goals: role/isolation, do-not-touch areas, allowed commands, style/API constraints.",
    "  Deliverable & output format: exact output structure and where results should go.",
    "  Verification / definition of done: exact commands and expected pass/fail signals.",
    "  Evidence required: file:line references, changed files, command output.",
    "  Risks / pitfalls: known traps, edge cases, likely failure modes.",
    "  Role-specific brief details: coder — files to edit + tests to run; tester — commands + expected results; reviewer — diff/scope + review checklist; researcher — questions + evidence format.",
    "- Roles/isolation: researcher/reviewer readonly (no edit/write); tester bash without edit/write; coder edit/write/bash in an isolated worktree; shared only when explicitly safe. Worktree changes are returned as changed files, not applied.",
    "- Keep the DAG small and purposeful (2–4 tasks typical, max 8); parallelize independent tasks; dependsOn only for real handoffs; pass compact outputs.",
    "- Subagent Report contract — subagents write `Preliminary result:` updates after milestones, before long tool calls and on steer/recall, and finish with a structured report: Outcome, Changes, Verification, Evidence, Risks / blockers, Recommended next steps. Read the report, inspect provisional output and verify evidence yourself; never trust a summary blindly. Brief/report warnings are surfaced non-blocking in tool results and Mission Control — fix briefs next time and follow up when report sections are missing.",
    "",
    "Timeouts, preliminary results and decisions:",
    "- Default soft deadline is 900000 ms (15 min); max 3600000 ms (60 min). For broad codebase audits, multi-file research, or any task likely to take more than a few minutes, pass a generous timeoutMs (900000–1800000) and split huge work into narrower subagents; never use a 240000 ms timeout for a full-repository audit.",
    "- A soft deadline does NOT kill the subagent. When it expires, the tool returns `awaiting_decision` together with provisional results and the agents keep running in the background; budgets still apply.",
    "- Subagents write `Preliminary result:` updates after each major milestone; these are captured live and returned in `provisionalText` / `interimSummaries`.",
    "- On `awaiting_decision` (or whenever you need the current state), call `swarm_control` with groupId and the agentId from the timeout result:",
    "  - `status` — query provisional and final results at any time, without stopping work;",
    "  - `extend` — grant more time (`extensionMs`, default the agent's timeoutMs) and wait for completion or the next timeout;",
    "  - `steer` — send guidance / ask to wrap up (`message`, optional `extensionMs`) and wait; use it for course correction or partial wrap-up;",
    "  - `recall` — stop now and collect the best partial result (not a failure; worktree changes are retained when present);",
    "  - `cancel` — hard-cancel the group or agent (dependents are cancelled/skipped).",
    "- Never treat `awaiting_decision` as a failure and never discard provisional output: inspect it first, then decide to extend, steer, recall or cancel.",
    "- Nested spawning is disabled; budgets still cancel runs when exceeded. Summarize what each subagent found/changed and keep your own todo list for the overall plan.",
  ].join("\n");
}

function soleAgentSection(): string {
  return [
    "**CURRENT MODE: SOLE AGENT — no delegation**",
    "Work as a single agent and complete the task yourself. The `subagent`, `swarm` and `swarm_control` tools are hidden and blocked while Sole Agent is selected.",
    "Swarm is the mandatory delegation mode when you need parallel research, isolated worktrees or independent review: in Swarm you MUST use the swarm tools and delegate substantive work to subagents as lead orchestrator. Tell the user they can switch to Swarm in the composer agent dropdown if the work would clearly benefit from delegation.",
  ].join("\n");
}

function syncRuntimeDelegation(): void {
  setRuntimeDelegation(BRIDGE_AVAILABLE ? (swarmModeActive ? "swarm" : "sole") : "unavailable");
}

function agentLabel(agent: SwarmAgentSnapshot | undefined, fallbackId?: string): string {
  const id = agent?.id || fallbackId || "";
  const name = agent?.displayName || "";
  return name ? `${name} [${id}]` : id;
}

function groupProgressText(group: SwarmGroupSnapshot): string {
  const agents = Array.isArray(group.agents) ? group.agents : [];
  const done = agents.filter((agent) => agent.status === "completed").length;
  const failed = agents.filter((agent) => agent.status === "failed" || agent.status === "aborted" || agent.status === "skipped").length;
  const running = agents.filter((agent) => agent.status === "running").length;
  const queued = agents.filter((agent) => agent.status === "queued").length;
  const lines = [
    `Swarm ${group.status}${group.awaitingDecision ? " · awaiting decision" : ""}${group.partial ? " · partial" : ""}: ${done}/${agents.length} done · ${running} running · ${queued} queued${failed ? ` · ${failed} failed` : ""}`,
  ];
  for (const agent of agents.slice(0, 8)) {
    const activity = agent.activity && agent.activity !== agent.status ? ` · ${agent.activity}` : "";
    const usage = agent.tokens?.total ? ` · ${agent.tokens.total} tok` : "";
    const decision = agent.awaitingDecision ? " · NEEDS DECISION" : "";
    lines.push(`  ${agentLabel(agent)} [${agent.role}] ${agent.status}${decision}${activity}${usage}`);
  }
  if (agents.length > 8) lines.push(`  … +${agents.length - 8} more`);
  return lines.join("\n");
}

function compactAgents(group: SwarmGroupSnapshot): any[] {
  return (group.agents || []).map((agent) => ({
    id: agent.id,
    displayName: agent.displayName,
    role: agent.role,
    status: agent.status,
    task: agent.task,
    dependsOn: agent.dependsOn,
    model: agent.model,
    provider: agent.provider,
    thinking: agent.thinking,
    isolation: agent.isolation,
    tools: agent.tools,
    error: agent.error,
    activity: agent.activity,
    durationMs: agent.durationMs,
    turns: agent.turns,
    toolCalls: agent.toolCalls,
    tokens: agent.tokens,
    cost: agent.cost,
    changedFiles: agent.changedFiles,
    sessionPath: agent.sessionPath,
    worktreePath: agent.worktreePath,
    output: typeof agent.output === "string" ? agent.output.slice(0, 4000) : agent.output,
    lastText: typeof agent.lastText === "string" ? agent.lastText.slice(-2000) : agent.lastText,
    provisionalText: typeof agent.provisionalText === "string" ? agent.provisionalText.slice(0, 4000) : agent.provisionalText,
    timeoutMs: agent.timeoutMs,
    deadlineAt: agent.deadlineAt,
    deadlineExceededAt: agent.deadlineExceededAt,
    awaitingDecision: Boolean(agent.awaitingDecision),
    extensionCount: agent.extensionCount ?? 0,
    interimSummaries: Array.isArray(agent.interimSummaries) ? agent.interimSummaries.slice(-4) : undefined,
    briefWarnings: Array.isArray(agent.briefWarnings) ? agent.briefWarnings : undefined,
    finalReport: agent.finalReport,
    reportWarnings: Array.isArray(agent.reportWarnings) ? agent.reportWarnings : undefined,
  }));
}

function truncateText(text: string, max = MAX_OUTPUT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[Output truncated: ${text.length - max} chars omitted]`;
}

function reportWarningLine(agent: SwarmAgentSnapshot): string {
  return agent.reportWarnings?.length ? `\n\nReport warnings: ${agent.reportWarnings.join("; ")}` : "";
}

function summarizeGroupForModel(group: SwarmGroupSnapshot, mode: "subagent" | "swarm"): string {
  const agents = Array.isArray(group.agents) ? group.agents : [];
  if (mode === "subagent" && agents.length === 1) {
    const agent = agents[0];
    const output = (agent.provisionalText || agent.output || agent.lastText || "").trim();
    if (agent.awaitingDecision) {
      return truncateText(`Subagent ${agentLabel(agent)} ${agent.status} · awaiting decision (soft deadline reached; still running)\n\nProvisional result:\n${output || "(no output yet)"}`);
    }
    if (agent.status === "completed") return truncateText(`${agentLabel(agent)} completed:\n\n${output || "(no output)"}${reportWarningLine(agent)}`);
    if (agent.status === "recalled") return truncateText(`Subagent ${agentLabel(agent)} recalled (partial result retained):\n\n${output || "(no output)"}${reportWarningLine(agent)}`);
    const reason = agent.error || agent.errorMessage || output || `status ${agent.status}`;
    return truncateText(`Subagent ${agentLabel(agent)} ${agent.status}: ${reason}`);
  }
  const lines: string[] = [];
  const done = agents.filter((agent) => agent.status === "completed").length;
  const recalled = agents.filter((agent) => agent.status === "recalled").length;
  const failed = agents.filter((agent) => agent.status !== "completed" && agent.status !== "recalled").length;
  const usage = group.tokens;
  lines.push(
    `Swarm ${group.status}${group.awaitingDecision ? " · awaiting decision" : ""}${group.partial || recalled ? " · partial" : ""}: ${done}/${agents.length} completed` +
      (recalled ? `, ${recalled} recalled` : "") +
      (failed ? `, ${failed} not completed` : "") +
      (usage?.total ? ` · ${usage.total} tokens` : "") +
      (typeof group.cost === "number" && group.cost > 0 ? ` · $${group.cost.toFixed(4)}` : "") +
      (group.error ? ` · ${group.error}` : ""),
  );
  let budget = MAX_OUTPUT_CHARS - lines[0].length;
  for (const agent of agents) {
    const header = `\n\n### ${agentLabel(agent)} ${agent.role} · ${agent.status}${agent.awaitingDecision ? " · awaiting decision" : ""}${agent.changedFiles?.length ? ` · changed: ${agent.changedFiles.join(", ")}` : ""}`;
    let body = "";
    if (agent.error) body += `Error: ${agent.error}\n`;
    if (agent.briefWarnings?.length) body += `Brief warnings: ${agent.briefWarnings.join("; ")}\n`;
    if (agent.reportWarnings?.length) body += `Report warnings: ${agent.reportWarnings.join("; ")}\n`;
    body += (agent.provisionalText || agent.output || agent.lastText || "(no output)").trim();
    const block = `${header}\n\n${body}`;
    if (block.length > budget) {
      lines.push(`${block.slice(0, Math.max(0, budget))}\n\n[Swarm output truncated]`);
      break;
    }
    lines.push(block);
    budget -= block.length;
  }
  return lines.join("");
}

async function bridgeJson(path: string, init: RequestInit, signal?: AbortSignal): Promise<any> {
  const response = await fetch(`${BRIDGE_URL}${path}`, {
    ...init,
    signal,
    headers: {
      Authorization: `Bearer ${BRIDGE_TOKEN}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    let code: string | undefined;
    try {
      const parsed = data;
      if (parsed && typeof parsed.code === "string") code = parsed.code;
    } catch {}
    throw new SwarmRequestError(data?.error || text || `Swarm bridge error ${response.status}`, code, response.status);
  }
  return data;
}

async function streamSwarmRequest(
  path: string,
  payload: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onUpdate: ProgressCallback | undefined,
  mode: "subagent" | "swarm" | "control",
): Promise<SpawnResult> {
  const response = await fetch(`${BRIDGE_URL}${path}`, {
    method: "POST",
    signal,
    headers: {
      Authorization: `Bearer ${BRIDGE_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let message = text;
    let code: string | undefined;
    try {
      const data = JSON.parse(text);
      message = data?.error || text;
      if (typeof data?.code === "string") code = data.code;
    } catch {}
    throw new SwarmRequestError(message || `Swarm bridge error ${response.status}`, code, response.status);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Swarm bridge returned no response body");
  const decoder = new TextDecoder();
  let buffer = "";
  let result: SpawnResult | null = null;
  let timeoutResult: SpawnResult | null = null;
  let detached = false;
  let lastUpdateAt = 0;
  const handleLine = (line: string) => {
    if (!line.trim() || detached) return;
    const event = JSON.parse(line);
    if (event.type === "state" && event.group) {
      const now = Date.now();
      if (onUpdate && (now - lastUpdateAt >= 120 || event.group.status !== "running")) {
        lastUpdateAt = now;
        onUpdate({
          content: [{ type: "text", text: groupProgressText(event.group) }],
          details: {
            mode,
            groupId: event.group.id,
            status: event.group.status,
            awaitingDecision: Boolean(event.group.awaitingDecision),
            agents: compactAgents(event.group),
          },
        });
      }
    } else if (event.type === "timeout" && event.group) {
      timeoutResult = {
        group: event.group,
        text: String(event.text || ""),
        awaitingDecision: true,
        timeoutAgentId: typeof event.agentId === "string" ? event.agentId : undefined,
        timeoutMs: typeof event.timeoutMs === "number" ? event.timeoutMs : undefined,
      };
      detached = true;
    } else if (event.type === "heartbeat") {
      // Keepalive line: resets the client fetch body timeout during quiet runs.
      return;
    } else if (event.type === "result" && event.group) {
      result = { group: event.group, text: String(event.text || "") };
    } else if (event.type === "error") {
      throw new SwarmRequestError(String(event.error || "Swarm failed"), typeof event.code === "string" ? event.code : undefined);
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        handleLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (detached) break;
        newline = buffer.indexOf("\n");
      }
      if (detached) break;
    }
  } finally {
    if (detached) {
      try {
        await reader.cancel();
      } catch {}
    }
  }
  if (timeoutResult) return timeoutResult;
  if (!detached) {
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
  }
  if (!result) throw new Error("Swarm bridge stream ended without a result");
  return result;
}

async function spawnSwarm(
  payload: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onUpdate: ProgressCallback | undefined,
  mode: "subagent" | "swarm",
): Promise<SpawnResult> {
  return await streamSwarmRequest("/spawn", payload, signal, onUpdate, mode);
}

function formatGroupStatusText(group: SwarmGroupSnapshot, action: string): string {
  const summary = summarizeGroupForModel(group, "swarm");
  if (action === "recall") {
    return `Swarm ${group.id} recalled — partial results retained.\n\n${summary}`;
  }
  if (action === "cancel") {
    return `Swarm ${group.id} cancelled.\n\n${summary}`;
  }
  if (group.awaitingDecision) {
    return `${summary}\n\nDecision required (group ${group.id}): call \`swarm_control\` with action "status" | "extend" | "steer" | "recall" | "cancel" and groupId ${group.id} (plus agentId if needed). Provisional results are shown above.`;
  }
  return summary;
}

function controlDetails(group: SwarmGroupSnapshot, action: string, extra?: Record<string, unknown>) {
  return {
    mode: "control",
    action,
    groupId: group.id,
    status: group.awaitingDecision ? "awaiting_decision" : group.status,
    awaitingDecision: Boolean(group.awaitingDecision),
    partial: Boolean(group.partial),
    isError: false,
    agents: compactAgents(group),
    usage: group.tokens,
    cost: group.cost,
    ...(extra || {}),
  };
}

function controlToolResult(group: SwarmGroupSnapshot, action: string, text: string, extra?: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text }],
    details: controlDetails(group, action, extra),
  };
}

function spawnResultToControl(
  result: SpawnResult,
  action: string,
  extra?: Record<string, unknown>,
) {
  const group = result.group;
  if (result.awaitingDecision) {
    const agentLine = result.timeoutAgentId ? `\nAgent: ${agentLabel(group.agents?.find((candidate) => candidate.id === result.timeoutAgentId), result.timeoutAgentId)} (agentId: ${result.timeoutAgentId})` : "";
    const text = `${action === "extend" ? "Extended" : "Steered"} — the subagent reached its soft deadline again and is still running; awaiting your decision.\nGroup: ${group.id}${agentLine}\n\n${summarizeGroupForModel(group, "swarm")}\n\nProvisional results are above. Decide with swarm_control: status | extend | steer | recall | cancel.`;
    return {
      content: [{ type: "text" as const, text }],
      details: {
        ...controlDetails(group, action, { ...(extra || {}), timeoutAgentId: result.timeoutAgentId }),
        status: "awaiting_decision",
        awaitingDecision: true,
      },
    };
  }
  return controlToolResult(group, action, formatGroupStatusText(group, action), extra);
}

function awaitingDecisionDetails(group: SwarmGroupSnapshot, mode: string, timeoutAgentId?: string) {
  return {
    mode,
    groupId: group.id,
    status: "awaiting_decision",
    awaitingDecision: true,
    timeoutAgentId,
    isError: false,
    agents: compactAgents(group),
    usage: group.tokens,
    cost: group.cost,
  };
}

function awaitingDecisionText(group: SwarmGroupSnapshot, mode: "subagent" | "swarm", timeoutAgentId?: string): string {
  const label = mode === "subagent" ? "Subagent" : "Swarm";
  const timeoutAgent = timeoutAgentId ? group.agents?.find((candidate) => candidate.id === timeoutAgentId) : undefined;
  const agentLine = timeoutAgentId ? `\nAgent: ${agentLabel(timeoutAgent, timeoutAgentId)} (agentId: ${timeoutAgentId})` : "";
  return `${label} reached its soft deadline and is still running — awaiting your decision.\nGroup: ${group.id}${agentLine}\n\n${summarizeGroupForModel(group, mode)}\n\nProvisional results are above. Call \`swarm_control\` with groupId "${group.id}"${timeoutAgentId ? ` and agentId "${timeoutAgentId}"` : ""}: action "status" (query anytime), "extend" (more time), "steer" (guidance), "recall" (stop and keep partial), or "cancel".`;
}

function commonRequestFields(ctx: ExtensionContext): Record<string, unknown> {
  const runtime = getRuntimeState();
  const fields: Record<string, unknown> = {
    cwd: typeof ctx.cwd === "string" && ctx.cwd ? ctx.cwd : process.cwd(),
    depth: BRIDGE_DEPTH,
    phase: runtime.mode,
    delegation: runtime.delegation,
  };
  try {
    const sessionManager = ctx.sessionManager as any;
    const sessionId = typeof sessionManager?.getSessionId === "function" ? sessionManager.getSessionId() : undefined;
    const sessionFile =
      typeof sessionManager?.getSessionFile === "function" ? sessionManager.getSessionFile() : sessionManager?.getSessionFile?.();
    if (typeof sessionId === "string" && sessionId) fields.sessionId = sessionId;
    if (typeof sessionFile === "string" && sessionFile) fields.sessionPath = sessionFile;
  } catch {
    // ignore session metadata failures
  }
  const model = (ctx as any).model;
  if (model && typeof model.provider === "string" && typeof model.id === "string") {
    fields.provider = model.provider;
    fields.model = model.id;
  }
  const thinking = (ctx as any).thinkingLevel;
  if (typeof thinking === "string" && thinking) fields.thinking = thinking;
  return fields;
}

function failedResult(message: string, mode: string, details?: any) {
  return {
    content: [{ type: "text" as const, text: message }],
    details: { mode, isError: true, agents: [], ...(details || {}) },
  };
}

function cancelledResult(mode: string) {
  return failedResult("Swarm cancelled by user.", mode);
}

export default function swarmExtension(pi: ExtensionAPI) {
  syncRuntimeDelegation();
  const isAbortError = (error: unknown): boolean =>
    Boolean(
      (error && typeof error === "object" && ((error as any).name === "AbortError" || (error as any).code === "ABORT_ERR")) ||
        /abort/i.test(String(error)),
    );

  function setMode(ctx: ExtensionContext, active: boolean, source = "command:/swarm"): void {
    if (active && !BRIDGE_AVAILABLE) {
      ctx.ui.notify("swarm · bridge unavailable — subagent tools work only inside Pi Nook.", "warning");
      return;
    }
    const previous = swarmModeActive;
    const toolsBefore = pi.getActiveTools();
    swarmModeActive = active;
    syncRuntimeDelegation();
    applyDelegationToolVisibility(pi, swarmModeActive);
    try {
      pi.appendEntry(STATE_TYPE, { active });
    } catch {
      // ignore persistence failures
    }
    vlog("delegation_transition", {
      prev: previous ? "swarm" : "sole",
      next: swarmModeActive ? "swarm" : "sole",
      source,
      runtime: getRuntimeState(),
      activeToolsBefore: toolsBefore,
      activeToolsAfter: pi.getActiveTools(),
    });
    updateStatus(ctx);
    const currentMode = getRuntimeState().mode;
    const readOnlyMode = isReadOnlyMode(currentMode);
    ctx.ui.notify(
      active
        ? readOnlyMode
          ? `swarm · Swarm on — ${currentMode === "plan" ? "Plan" : "Ask"} read-only research delegation: only researcher/reviewer tasks with readonly isolation are accepted; coder/tester, worktree and mutating tools are rejected before spawn. Use /swarm status to inspect, /swarm off for Sole Agent.`
          : "swarm · Swarm on — YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS: you lead/orchestrate, subagents do the heavy lifting (Sole only for pure chat / tiny no-tool answers). Use /swarm status to inspect, /swarm off to return to Sole Agent."
        : "swarm · Sole Agent on — delegation disabled; the agent works alone. Switch to Swarm in the composer agent dropdown to delegate.",
      "info",
    );
  }

  pi.on("session_start", async (_event, ctx) => {
    reconstructMode(ctx);
    updateStatus(ctx);
    applyDelegationToolVisibility(pi, swarmModeActive);
  });

  pi.on("session_tree", async (_event, ctx) => {
    reconstructMode(ctx);
    updateStatus(ctx);
    applyDelegationToolVisibility(pi, swarmModeActive);
  });

  pi.on("before_agent_start", async (event: any) => {
    const options = event?.systemPromptOptions;
    if (!options) return;
    swarmDelegatedThisRun = false;
    swarmNudgeIssuedThisRun = false;
    options.sections = options.sections ?? {};
    syncRuntimeDelegation();
    applyDelegationToolVisibility(pi, swarmModeActive);
    // Delegation state and orchestration contract live in one compact runtime_state
    // block plus the subagent/swarm/swarm_control tool descriptions.
    delete options.sections["swarm_mode"];
    applyRuntimeStateToPromptOptions(options);
  });

  pi.on("tool_call", (event: any) => {
    const toolName = String(event.toolName || "");
    const isDelegation = toolName === "subagent" || toolName === "swarm" || toolName === "swarm_control";
    if (isDelegation && !swarmModeActive) {
      const reason =
        "Sole Agent mode: subagent/swarm delegation is disabled. Switch to Swarm in the composer agent dropdown (or /swarm on) to delegate work.";
      vlog("tool_call_block", {
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        source: "swarm_guard",
        runtime: getRuntimeState(),
        activeTools: typeof pi.getActiveTools === "function" ? pi.getActiveTools() : [],
        reason,
      });
      return { block: true, reason };
    }
    if (swarmModeActive && isReadOnlyMode(getRuntimeState().mode) && (toolName === "subagent" || toolName === "swarm")) {
      const preflight = validateDelegationParamsForMode(toolName, event.input, getRuntimeState().mode);
      if (preflight) {
        const reason = `[${preflight.code}] ${preflight.message}`;
        vlog("tool_call_block", {
          toolName: event.toolName,
          toolCallId: event.toolCallId,
          source: "swarm_readonly_preflight",
          runtime: getRuntimeState(),
          activeTools: typeof pi.getActiveTools === "function" ? pi.getActiveTools() : [],
          reason,
        });
        return { block: true, reason };
      }
    }
    if (swarmModeActive && getRuntimeState().mode === "build") {
      if (toolName === "subagent" || toolName === "swarm") {
        swarmDelegatedThisRun = true;
        return;
      }
      const bookkeepingTools = new Set(["todo", "memory", "swarm_control", "plan", "ask_user_question"]);
      if (!swarmDelegatedThisRun && !swarmNudgeIssuedThisRun && !bookkeepingTools.has(toolName)) {
        swarmNudgeIssuedThisRun = true;
        const reason =
          "Swarm MANDATORY FIRST ACTION RULE: call `subagent` or `swarm` FIRST, with a self-contained brief, before any substantive tool call (reading, running bash or editing) in Swarm mode. Only todo and memory may run first. Sole only for pure chat / tiny no-tool answers or a single blocking context lookup needed to write the brief; in that case retry this tool call once and continue.";
        vlog("tool_call_block", {
          toolName,
          toolCallId: event.toolCallId,
          source: "swarm_nudge",
          runtime: getRuntimeState(),
          activeTools: typeof pi.getActiveTools === "function" ? pi.getActiveTools() : [],
          reason,
        });
        return { block: true, reason };
      }
    }
    return;
  });

  pi.on("tool_result", (event: any) => {
    if (event.toolName !== "subagent" && event.toolName !== "swarm" && event.toolName !== "swarm_control") return;
    const details = event.details as any;
    if (details?.isError) return { isError: true };
  });

  pi.registerCommand("swarm", {
    description: "Swarm subagents: /swarm [status|on|off|roles|stop [groupId]|help]",
    getArgumentCompletions: (prefix: string) => {
      const options = ["status", "on", "off", "roles", "stop", "help"];
      const value = String(prefix ?? "").toLowerCase();
      return options
        .filter((option) => option.startsWith(value))
        .map((option) => ({ value: option, label: option }));
    },
    handler: async (args: string, ctx: ExtensionContext) => {
      const raw = String(args ?? "").trim();
      const parts = raw.split(/\s+/).filter(Boolean);
      const action = (parts[0] || "status").toLowerCase();

      if (action === "on") {
        setMode(ctx, true, "command:/swarm on");
        return;
      }
      if (action === "off") {
        setMode(ctx, false, "command:/swarm off");
        return;
      }
      if (action === "roles") {
        const lines = Object.entries(ROLE_DESCRIPTIONS).map(([role, text]) => `• ${role} — ${text}`);
        ctx.ui.notify(`swarm · roles\n${lines.join("\n")}\nIsolation: shared | readonly | worktree.\nAsk/Plan read-only: only researcher/reviewer with readonly isolation (or omitted) are accepted; coder/tester and shared/worktree are rejected.`, "info");
        return;
      }
      if (action === "help") {
        ctx.ui.notify(
          "swarm · /swarm [status|on|off|roles|stop [groupId]|help]\nTools: subagent (single), swarm (DAG, dependsOn, concurrency ≤8, budgets), swarm_control (status/extend/steer/recall/cancel). Soft timeout asks the orchestrator for a decision and keeps provisional results. Ask/Plan read-only: only researcher/reviewer readonly tasks are accepted. Bridge: " +
            (BRIDGE_AVAILABLE ? "connected" : "unavailable (only inside Pi Nook)"),
          "info",
        );
        return;
      }
      if (action === "stop") {
        if (!BRIDGE_AVAILABLE) {
          ctx.ui.notify("swarm · bridge unavailable.", "warning");
          return;
        }
        try {
          const groupId = parts[1];
          const result = await bridgeJson(
            "/cancel",
            { method: "POST", body: JSON.stringify(groupId ? { groupId } : {}) },
          );
          ctx.ui.notify(
            result?.cancelled ? `swarm · cancelled${groupId ? ` ${groupId}` : " all active groups"}.` : "swarm · nothing active to cancel.",
            "info",
          );
        } catch (error) {
          ctx.ui.notify(`swarm · cancel failed: ${error instanceof Error ? error.message : String(error)}`, "error");
        }
        return;
      }
      if (action !== "status") {
        ctx.ui.notify(`swarm · unknown action "${action}". Try /swarm help.`, "warning");
        return;
      }

      if (!BRIDGE_AVAILABLE) {
        ctx.ui.notify(
          "swarm · bridge unavailable — swarm runs only inside Pi Nook. Current mode: " +
            (swarmModeActive ? "on" : "off") +
            ".",
          "info",
        );
        return;
      }
      try {
        const result = await bridgeJson("/state", { method: "GET" });
        const groups: SwarmGroupSnapshot[] = Array.isArray(result?.groups) ? result.groups : [];
        const active = groups.filter((group) => group.status === "running");
        if (groups.length === 0) {
          ctx.ui.notify(`swarm · mode ${swarmModeActive ? "on" : "off"} · no runs yet.`, "info");
          return;
        }
        const lines = groups.slice(0, 5).map((group) => {
          const agents = group.agents || [];
          const done = agents.filter((agent) => agent.status === "completed").length;
          const awaiting = group.awaitingDecision ? " · awaiting decision" : group.partial ? " · partial" : "";
          return `• ${group.id} ${group.status}${awaiting} · ${done}/${agents.length} done${group.title ? ` · ${group.title}` : ""}`;
        });
        ctx.ui.notify(
          `swarm · mode ${swarmModeActive ? "on" : "off"} · ${active.length} running / ${groups.length} total\n${lines.join("\n")}`,
          "info",
        );
      } catch (error) {
        ctx.ui.notify(`swarm · status failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    },
  });

  if (!BRIDGE_AVAILABLE) {
    // Outside Pi Nook: keep /swarm status visible, register no tools.
    return;
  }

  const SubagentParams = Type.Object({
    task: Type.String({ description: "Detailed self-contained brief for the subagent. Include: Goal; Why/Context; Scope & exact paths; Constraints & non-goals; Deliverable & output format; Verification/definition of done; Evidence required; Risks/pitfalls. Vague one-line tasks get non-blocking briefWarnings." }),
    role: Type.Optional(
      Type.String({
        description:
          "Subagent role: coder (edit/write/bash, worktree default), researcher/reviewer (read-only), tester (bash without edit/write). Default: coder in Build; Ask/Plan require researcher or reviewer explicitly and reject coder/tester.",
      }),
    ),
    model: Type.Optional(Type.String({ description: "Optional model override (id or provider/id)" })),
    thinking: Type.Optional(Type.String({ description: "Optional thinking level override (off|low|medium|high|max)" })),
    isolation: Type.Optional(
      Type.String({ description: "Isolation: worktree (default for coder/tester), readonly, shared. Ask/Plan allow only readonly or omitted (forced readonly); shared/worktree are rejected." }),
    ),
    cwd: Type.Optional(Type.String({ description: "Working directory relative to the workspace" })),
    profile: Type.Optional(
      Type.String({
        description:
          "Target profile id or name; the child runs with that profile's memory/docs/sessions/settings/permissions and model/auth. Omit for the active profile.",
      }),
    ),
    tools: Type.Optional(Type.Array(Type.String(), { description: "Optional explicit tool allowlist (Ask/Plan: read-only inspection tools only; edit/write/bash and mutating tools are rejected)" })),
    timeoutMs: Type.Optional(Type.Number({ description: "Soft task deadline in milliseconds (default 900000 = 15 min; max 3600000 = 60 min). On expiry the subagent keeps running and the tool returns awaiting_decision with provisional results for swarm_control." })),
    title: Type.Optional(Type.String({ description: "Short run title" })),
  });

  const SwarmTaskParams = Type.Object({
    id: Type.Optional(Type.String({ description: "Task id (defaults to t1, t2, ...)" })),
    task: Type.String({ description: "Detailed self-contained brief for this subagent. Include: Goal; Why/Context; Scope & exact paths; Constraints & non-goals; Deliverable & output format; Verification/definition of done; Evidence required; Risks/pitfalls." }),
    role: Type.Optional(Type.String({ description: "Role: coder, researcher, reviewer, tester. Ask/Plan require researcher or reviewer and reject coder/tester." })),
    model: Type.Optional(Type.String({ description: "Optional model override (id or provider/id)" })),
    thinking: Type.Optional(Type.String({ description: "Optional thinking level override" })),
    isolation: Type.Optional(Type.String({ description: "Isolation: worktree, readonly, shared. Ask/Plan allow only readonly or omitted (forced readonly)." })),
    cwd: Type.Optional(Type.String({ description: "Working directory relative to the workspace" })),
    profile: Type.Optional(
      Type.String({
        description:
          "Target profile id or name; this child runs with that profile's memory/docs/sessions/settings/permissions and model/auth. Omit for the active profile.",
      }),
    ),
    dependsOn: Type.Optional(Type.Array(Type.String(), { description: "Task ids that must complete before this task starts" })),
    tools: Type.Optional(Type.Array(Type.String(), { description: "Optional explicit tool allowlist (Ask/Plan: read-only inspection tools only; edit/write/bash and mutating tools are rejected)" })),
    timeoutMs: Type.Optional(Type.Number({ description: "Soft task deadline in milliseconds (default 900000 = 15 min; max 3600000)" })),
  });

  const SwarmParams = Type.Object({
    title: Type.Optional(Type.String({ description: "Short title for the swarm run" })),
    tasks: Type.Array(Type.Union([Type.String(), SwarmTaskParams]), {
      description:
        "Tasks to run as isolated subagents: task objects ({ id?, task, role?, dependsOn?, ... }) with a detailed self-contained brief, or plain strings shorthand (equivalent to { task })",
    }),
    concurrency: Type.Optional(Type.Number({ description: "Max concurrent subagents (default 4, max 8)" })),
    maxDepth: Type.Optional(Type.Number({ description: "Max nesting depth (default 2; nested spawn disabled)" })),
    budgetTokens: Type.Optional(Type.Number({ description: "Optional total token budget; exceeds -> cancel/fail" })),
    budgetCostUsd: Type.Optional(Type.Number({ description: "Optional total cost budget in USD" })),
    timeoutMs: Type.Optional(Type.Number({ description: "Default soft per-task deadline in milliseconds (default 900000 = 15 min; max 3600000). On expiry agents keep running and the tool returns awaiting_decision for swarm_control." })),
    model: Type.Optional(Type.String({ description: "Default model override for tasks (id or provider/id)" })),
    thinking: Type.Optional(Type.String({ description: "Default thinking level for tasks" })),
  });

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description: [
      "Delegate one focused, self-contained task to an isolated Pi subagent.",
      "In Build mode with Swarm active, YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS; delegation is MANDATORY for substantive work and you are the lead orchestrator: delegate heavy lifting (broad exploration, large reads/searches, implementation, long test/build runs, independent review) instead of doing it yourself. Sole only for pure chat / tiny no-tool answers or one blocking context lookup needed to define independent parts. In Build mode with Swarm active, apply the MANDATORY FIRST ACTION RULE: for anything beyond a tiny task make subagent/swarm your FIRST substantive action — never pre-solve or gather everything solo first. In Ask and Plan modes, Swarm delegation is optional read-only research only; the Build mandatory-first-action wording and coder/worktree implementation guidance do not apply there.",
      "Write a detailed brief using the contract: Goal; Why/Context; Scope & exact paths; Constraints & non-goals; Deliverable & output format; Verification/definition of done; Evidence required; Risks/pitfalls (plus role-specific details). Never send a vague 'do it well' task.",
      "The subagent gets a fun random display name (e.g. Zippy Archibald) next to its stable id; use name + id in updates and address actions by agentId. Subagents write `Preliminary result:` updates after milestones and finish with a structured report (Outcome, Changes, Verification, Evidence, Risks / blockers, Recommended next steps).",
      "The subagent runs in its own Pi session with its own tools; in Build mode, coder/tester roles default to an isolated git worktree (changes are not applied to the workspace; only the changed-file list is returned). In Ask and Plan modes only researcher/reviewer read-only research tasks are allowed.",
      "In Build mode, use readonly roles (researcher/reviewer) for read-only investigation and review; use coder for scoped implementation in a worktree. In Ask and Plan modes only read-only researcher/reviewer delegation is allowed.",
      READ_ONLY_DELEGATION_GUIDANCE,
      "Soft deadline: a timeout never kills the subagent. On expiry the tool returns awaiting_decision with provisionalText/interimSummaries and the subagent keeps running; use swarm_control (status|extend|steer|recall|cancel) to decide. Default soft deadline is 900000 ms (15 min) — pass 900000–1800000 for large codebase work.",
      ...(PROFILE_GUIDANCE ? [PROFILE_GUIDANCE] : []),
    ].join(" "),
    promptSnippet: "Delegate a focused task to an isolated subagent (Build+Swarm: mandatory first step for substantive work; Ask/Plan+Swarm: optional read-only research)",
    promptGuidelines: [
      "In Build mode with Swarm active, YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS: you are the lead orchestrator, not the sole worker. Delegate heavy lifting (broad reads/searches, large context gathering, multi-file edits, long test/build runs, independent verification) and do not pre-solve or gather everything solo first. Sole only for pure chat / tiny no-tool answers or one blocking context lookup needed before defining independent parts. In Ask and Plan modes, use optional read-only research delegation instead (researcher/reviewer, readonly isolation).",
      "In Build mode with Swarm active, apply the MANDATORY FIRST ACTION RULE before your first substantive tool call: call subagent or swarm before any substantive tool call (only todo and memory may run first); for anything beyond a tiny task (2+ independent parts, separate files/areas, parallel questions, independent review, isolated implementation slices, large reads/searches) call subagent or swarm as your FIRST substantive action — before reading, editing or running bash on those subtasks yourself.",
      "Write a detailed self-contained brief for every task with the mandatory sections: Goal; Why/Context; Scope & exact paths (anchors); Constraints & non-goals; Deliverable & output format; Verification/definition of done (commands); Evidence required; Risks/pitfalls. Add role-specific details: coder — files + tests; tester — commands + expected results; reviewer — diff/scope + checklist; researcher — questions + evidence format. Never delegate a vague 'do it well' task; runtime surfaces non-blocking briefWarnings when sections are missing.",
      "Require and read the subagent's structured report: Preliminary result: updates after milestones and a final report with Outcome, Changes, Verification, Evidence, Risks / blockers and Recommended next steps. Inspect reportWarnings, verify evidence (file:line, changed files, commands) yourself — a summary is not proof.",
      "Subagents get fun random display names (adjective + western name) shown alongside their id. Use `Name [id]` in updates; tool actions still address `agentId`. Each subagent's display name is preserved in state/history.",
      "In Build mode with Swarm, readonly roles (researcher/reviewer) are read-only and coder/tester run in an isolated worktree by default (only changed files are returned, not applied). In Ask and Plan modes only read-only researcher/reviewer research delegation is allowed — no coder/worktree tasks.",
      "In Ask and Plan modes with Swarm, read-only research delegation is optional (not mandatory): use role researcher or reviewer and isolation readonly (or omit isolation); coder/tester, shared/worktree, nested spawn and mutating tools are rejected before spawn.",
      "Give large codebase tasks a generous timeoutMs (900000–1800000, default 900000); subagents write `Preliminary result:` updates after each milestone. Never treat awaiting_decision as failure — inspect provisional output and use swarm_control to status, extend, steer, recall (keep partial) or cancel.",
      "Nested spawning is disabled; subagents cannot spawn other subagents.",
      ...(PROFILE_GUIDANCE ? [PROFILE_GUIDANCE] : []),
    ],
    parameters: SubagentParams,
    async execute(_toolCallId: string, params: any, signal: AbortSignal | undefined, onUpdate: any, ctx: ExtensionContext) {
      try {
        const currentMode = getRuntimeState().mode;
        const readOnly = isReadOnlyMode(currentMode);
        if (readOnly) {
          const preflight = validateDelegationParamsForMode("subagent", params, currentMode);
          if (preflight) {
            return failedResult(`[${preflight.code}] ${preflight.message}`, "subagent", {
              errorCode: preflight.code,
              error: preflight.message,
              phase: currentMode,
            });
          }
        }
        const payload: Record<string, unknown> = {
          ...commonRequestFields(ctx),
          title: params?.title || "Subagent",
          tasks: [
            {
              id: "t1",
              task: String(params?.task || ""),
              role: readOnly ? String(params?.role || "").trim().toLowerCase() : params?.role,
              model: params?.model,
              thinking: params?.thinking,
              isolation: readOnly ? "readonly" : params?.isolation,
              cwd: params?.cwd,
              profile: params?.profile,
              tools: params?.tools,
              timeoutMs: params?.timeoutMs,
            },
          ],
        };
        if (typeof params?.profile === "string" && params.profile.trim()) {
          // Profile-as-subagent: let the target profile's settings/models resolve
          // defaults; explicit task model/thinking overrides stay on the task.
          delete payload.provider;
          delete payload.model;
          delete payload.thinking;
        }
        const result = await spawnSwarm(payload, signal, onUpdate, "subagent");
        const group = result.group;
        if (result.awaitingDecision) {
          return {
            content: [{ type: "text" as const, text: awaitingDecisionText(group, "subagent", result.timeoutAgentId) }],
            details: awaitingDecisionDetails(group, "subagent", result.timeoutAgentId),
          };
        }
        const agent = group.agents?.[0];
        const isError = !agent || (agent.status !== "completed" && agent.status !== "recalled");
        const text = summarizeGroupForModel(group, "subagent");
        return {
          content: [{ type: "text" as const, text }],
          details: {
            mode: "subagent",
            groupId: group.id,
            status: group.status,
            awaitingDecision: false,
            isError,
            agents: compactAgents(group),
            usage: group.tokens,
            cost: group.cost,
          },
        };
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) return cancelledResult("subagent");
        const message = error instanceof Error ? error.message : String(error);
        const errorCode = error instanceof SwarmRequestError ? error.code : undefined;
        return failedResult(`Subagent failed: ${message}`, "subagent", errorCode ? { errorCode, error: message } : undefined);
      }
    },
    renderCall(args: any, theme: any) {
      const role = args?.role || "coder";
      const preview = args?.task ? String(args.task).slice(0, 70) : "";
      const profile = typeof args?.profile === "string" && args.profile.trim() ? ` → ${args.profile.trim()}` : "";
      return new Text(
        `${theme.fg("toolTitle", theme.bold("subagent "))}${theme.fg("accent", role)}${theme.fg("dim", profile)} ${theme.fg("dim", preview)}`,
        0,
        0,
      );
    },
    renderResult(result: any, { expanded }: any, theme: any) {
      const text = result?.content?.[0]?.type === "text" ? result.content[0].text : "(no output)";
      const clipped = expanded ? text : text.split("\n").slice(0, 8).join("\n");
      return new Text(result?.details?.isError ? theme.fg("error", clipped) : clipped, 0, 0);
    },
  });

  const SwarmControlParams = Type.Object({
    action: Type.Union(
      [Type.Literal("status"), Type.Literal("extend"), Type.Literal("steer"), Type.Literal("recall"), Type.Literal("cancel")],
      { description: "Control action: status (query provisional/final), extend (more time + wait), steer (guidance + wait), recall (stop now, keep partial), cancel (hard cancel)" },
    ),
    groupId: Type.Optional(Type.String({ description: "Swarm group id (from a timeout/control result; optional for status to list groups)" })),
    agentId: Type.Optional(Type.String({ description: "Target subagent id (required for steer when multiple agents run; optional for extend/recall/cancel). groupId is required for steer and all targeted actions." })),
    message: Type.Optional(Type.String({ description: "Guidance message for action=steer" })),
    extensionMs: Type.Optional(
      Type.Number({ description: "Extra soft deadline in milliseconds for action=extend or steer (default: the agent's current timeoutMs; max 3600000)" }),
    ),
    wait: Type.Optional(
      Type.Boolean({ description: "For extend/steer: wait for completion or the next timeout (default true)" }),
    ),
  });

  pi.registerTool({
    name: "swarm",
    label: "Swarm",
    description: [
      "Run multiple isolated subagents with a dependency DAG (dependsOn), bounded concurrency (default 4, max 8), per-task timeouts and optional token/cost budgets.",
      "In Build mode with Swarm active, YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS; delegation is MANDATORY and you are the lead orchestrator: use swarm for parallel research, implementation slices, long verification runs or any DAG with real handoffs. Sole only for pure chat / tiny no-tool answers or one blocking context lookup needed to define independent parts. In Build mode with Swarm active, apply the MANDATORY FIRST ACTION RULE: make swarm/subagent your FIRST substantive action before solving the parts yourself. In Ask and Plan modes, Swarm delegation is optional read-only research only — no coder/worktree/implementation DAG is allowed.",
      "Every task needs a detailed self-contained brief (Goal; Why/Context; Scope & exact paths; Constraints & non-goals; Deliverable & output format; Verification/definition of done; Evidence required; Risks/pitfalls), not a vague one-liner. Tasks get fun display names + stable ids; subagents write Preliminary result updates and finish with structured reports (Outcome, Changes, Verification, Evidence, Risks / blockers, Recommended next steps).",
      "Tasks run in parallel when ready; dependency outputs are passed as context (with agent display names). Failures skip dependents; cancellation cascades.",
      "In Build mode, roles: researcher/reviewer (read-only), tester (bash without edit/write, worktree), coder (edit/write/bash, worktree default); isolation: worktree/readonly/shared. In Ask and Plan modes only researcher/reviewer with readonly isolation (or omitted) are allowed.",
      READ_ONLY_DELEGATION_GUIDANCE,
      "Tasks may be objects ({ id?, task, role?, dependsOn?, ... }) or plain strings shorthand (equivalent to { task }).",
      "Soft deadline: a timeout never kills agents. On expiry the tool returns awaiting_decision with provisionalText/interimSummaries and agents keep running; use swarm_control (status|extend|steer|recall|cancel) to decide. Default soft deadline is 900000 ms (15 min) — pass 900000–1800000 for large codebase work.",
      ...(PROFILE_GUIDANCE ? [PROFILE_GUIDANCE] : []),
    ].join(" "),
    promptSnippet: "Run a DAG of isolated subagents in parallel (Build+Swarm: mandatory first step for substantive multi-part work; Ask/Plan+Swarm: optional read-only research)",
    promptGuidelines: [
      "In Build mode with Swarm active, YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS: you are the lead orchestrator, not the sole worker. Use swarm when work splits into 2+ independent parallelizable tasks (research, implementation slices, long test/build runs, independent reviews) or a small DAG with real handoffs; do not pre-solve or do heavy lifting yourself. Sole only for pure chat / tiny no-tool answers or one blocking context lookup needed before defining independent parts. In Build mode with Swarm active, apply the MANDATORY FIRST ACTION RULE: make swarm/subagent your first substantive action before any substantive tool call (only todo and memory may run first). In Ask and Plan modes, use optional read-only research delegation instead.",
      "In Build mode with Swarm active, keep the DAG small and purposeful (2–4 tasks typical, max 8); dependsOn only when a task truly needs another task's output; parallelize independent tasks and pass compact outputs.",
      "Write a detailed self-contained brief for every task with the mandatory sections: Goal; Why/Context; Scope & exact paths (anchors); Constraints & non-goals; Deliverable & output format; Verification/definition of done (commands); Evidence required; Risks/pitfalls — so parallel agents cannot make conflicting assumptions. Add role-specific details and never write a vague 'do it well' task; runtime surfaces briefWarnings when sections are missing.",
      "Require and read each agent's structured report: Preliminary result: updates after milestones and a final report with Outcome, Changes, Verification, Evidence, Risks / blockers, Recommended next steps. Inspect reportWarnings and verify results yourself (diffs, tests, file:line evidence) — summaries are not proof.",
      "Agents get fun random display names (adjective + western name) shown with their ids; refer to them by name + id in updates and address swarm_control actions by agentId.",
      "In Build mode with Swarm, respect role policies: researcher/reviewer are read-only; tester/coder run in an isolated worktree by default (changes returned as changed files, not applied); shared writes to the workspace must be explicit. In Ask and Plan modes only read-only researcher/reviewer tasks are allowed.",
      "In Ask and Plan modes with Swarm, read-only research delegation is optional (not mandatory): use role researcher or reviewer and isolation readonly (or omit isolation); string shorthand tasks, coder/tester, shared/worktree, nested spawn and mutating tools are rejected before spawn.",
      "Nested spawning is disabled; budgets cancel the run when exceeded. Use generous timeoutMs (900000–1800000 for broad codebase audits; default 900000); subagents write `Preliminary result:` updates after each milestone. On awaiting_decision, inspect provisional results and call swarm_control: status (query anytime), extend (more time, waits), steer (guidance, waits), recall (stop and keep partial), or cancel.",
      ...(PROFILE_GUIDANCE ? [PROFILE_GUIDANCE] : []),
    ],
    parameters: SwarmParams,
    async execute(_toolCallId: string, params: any, signal: AbortSignal | undefined, onUpdate: any, ctx: ExtensionContext) {
      try {
        const currentMode = getRuntimeState().mode;
        const readOnly = isReadOnlyMode(currentMode);
        if (readOnly) {
          const preflight = validateDelegationParamsForMode("swarm", params, currentMode);
          if (preflight) {
            return failedResult(`[${preflight.code}] ${preflight.message}`, "swarm", {
              errorCode: preflight.code,
              error: preflight.message,
              phase: currentMode,
            });
          }
        }
        const rawTasks = Array.isArray(params?.tasks) ? params.tasks : [];
        const explicitModel = typeof params?.model === "string" && params.model.trim() ? params.model.trim() : "";
        const explicitThinking =
          typeof params?.thinking === "string" && params.thinking.trim() ? params.thinking.trim() : "";
        const tasks = rawTasks
          .map((item: any, index: number) => {
            if (typeof item === "string") {
              const normalized: Record<string, unknown> = { id: `t${index + 1}`, task: item.trim() };
              if (explicitModel) normalized.model = explicitModel;
              if (explicitThinking) normalized.thinking = explicitThinking;
              return normalized;
            }
            if (!item || typeof item !== "object" || typeof item.task !== "string" || !item.task.trim()) return item;
            const mapped: Record<string, unknown> = { ...item };
            if (typeof item.profile === "string" && item.profile.trim()) mapped.profile = item.profile.trim();
            if (readOnly) {
              mapped.role = String(item.role || "").trim().toLowerCase();
              mapped.isolation = "readonly";
            }
            if (explicitModel && mapped.model === undefined) mapped.model = explicitModel;
            if (explicitThinking && mapped.thinking === undefined) mapped.thinking = explicitThinking;
            return mapped;
          })
          .filter((item: any) => item && typeof item === "object" && typeof item.task === "string" && item.task.trim());
        if (tasks.length === 0) return failedResult("Swarm failed: tasks must contain at least one task.", "swarm");
        const payload: Record<string, unknown> = {
          ...commonRequestFields(ctx),
          title: params?.title || "Swarm",
          tasks,
          concurrency: params?.concurrency ?? DEFAULT_CONCURRENCY,
          maxDepth: params?.maxDepth ?? DEFAULT_MAX_DEPTH,
          budgetTokens: params?.budgetTokens,
          budgetCostUsd: params?.budgetCostUsd,
          timeoutMs: params?.timeoutMs,
        };
        if (explicitModel) {
          const raw = explicitModel;
          const slash = raw.indexOf("/");
          if (slash > 0 && slash < raw.length - 1) {
            payload.provider = raw.slice(0, slash);
            payload.model = raw.slice(slash + 1);
          } else {
            payload.model = raw;
          }
        }
        if (explicitThinking) {
          payload.thinking = explicitThinking;
        }
        const allTasksProfileTargeted =
          tasks.length > 0 && tasks.every((task: any) => typeof task.profile === "string" && task.profile.trim());
        if (allTasksProfileTargeted) {
          // Profile-as-subagent: let each target profile resolve its own model /
          // thinking defaults unless the swarm request explicitly overrides them.
          if (!explicitModel) {
            delete payload.provider;
            delete payload.model;
          }
          if (!explicitThinking) delete payload.thinking;
        }
        const result = await spawnSwarm(payload, signal, onUpdate, "swarm");
        const group = result.group;
        if (result.awaitingDecision) {
          return {
            content: [{ type: "text" as const, text: awaitingDecisionText(group, "swarm", result.timeoutAgentId) }],
            details: awaitingDecisionDetails(group, "swarm", result.timeoutAgentId),
          };
        }
        const isError =
          group.status !== "completed" ||
          (group.agents || []).some((agent) => agent.status !== "completed" && agent.status !== "recalled");
        const text = summarizeGroupForModel(group, "swarm");
        return {
          content: [{ type: "text" as const, text }],
          details: {
            mode: "swarm",
            groupId: group.id,
            status: group.status,
            awaitingDecision: false,
            isError,
            agents: compactAgents(group),
            usage: group.tokens,
            cost: group.cost,
          },
        };
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) return cancelledResult("swarm");
        const message = error instanceof Error ? error.message : String(error);
        const errorCode = error instanceof SwarmRequestError ? error.code : undefined;
        return failedResult(`Swarm failed: ${message}`, "swarm", errorCode ? { errorCode, error: message } : undefined);
      }
    },
    renderCall(args: any, theme: any) {
      const count = Array.isArray(args?.tasks) ? args.tasks.length : 0;
      const title = args?.title || "swarm";
      const profiles = Array.isArray(args?.tasks)
        ? [...new Set(args.tasks.map((task: any) => (task && typeof task === "object" && typeof task.profile === "string" ? task.profile.trim() : "")).filter(Boolean))]
        : [];
      const profileText = profiles.length > 0 ? ` → ${profiles.join(", ")}` : "";
      return new Text(`${theme.fg("toolTitle", theme.bold("swarm "))}${theme.fg("accent", `${count} tasks`)}${theme.fg("dim", profileText)} ${theme.fg("dim", title)}`, 0, 0);
    },
    renderResult(result: any, { expanded }: any, theme: any) {
      const text = result?.content?.[0]?.type === "text" ? result.content[0].text : "(no output)";
      const clipped = expanded ? text : text.split("\n").slice(0, 12).join("\n");
      return new Text(result?.details?.isError ? theme.fg("error", clipped) : clipped, 0, 0);
    },
  });
  pi.registerTool({
    name: "swarm_control",
    label: "Swarm Control",
    description: [
      "Inspect, extend, steer, recall or cancel a running Pi Nook swarm group and query provisional results at any time.",
      "Soft deadlines never kill subagents: on expiry the subagent tool returns awaiting_decision with provisionalText/interimSummaries and agents keep running; decide with swarm_control.",
      "Actions: status (query provisional/final results anytime, no side effects), extend (grant more time with extensionMs, default the agent's timeoutMs; waits for completion or the next timeout), steer (send message to a running agent; optional extensionMs; waits by default), recall (stop now and collect the best partial result — not a failure; worktree changes retained), cancel (hard-cancel group or agent).",
      "Always pass groupId from the timeout/tool result; pass agentId for steer when multiple agents run (optional for extend/recall/cancel to target one agent). Subagents have fun display names (`Name [id]`); address actions by the stable agentId, never by display name.",
    ].join(" "),
    promptSnippet: "Inspect/extend/steer/recall/cancel a running swarm and query provisional results",
    promptGuidelines: [
      "Use swarm_control on awaiting_decision or whenever you need provisional results: status queries without stopping work; extend gives more time and waits; steer sends guidance (optional extensionMs) and waits; recall stops now and keeps the best partial result; cancel hard-cancels.",
      "Never treat a soft timeout as failure: inspect provisionalText/interimSummaries, then extend for large work that is making progress, steer to refocus or ask for a wrap-up, recall to collect partial results safely, or cancel only when the work is wrong or obsolete.",
      "Default soft deadline is 900000 ms (15 min); use generous extensionMs up to 3600000 ms for broad codebase tasks and split huge work into narrower subagents instead of setting tiny timeouts.",
    ],
    parameters: SwarmControlParams,
    async execute(_toolCallId: string, params: any, signal: AbortSignal | undefined, onUpdate: any, ctx: ExtensionContext) {
      const action = String(params?.action || "").trim().toLowerCase();
      const groupId = typeof params?.groupId === "string" ? params.groupId.trim() : "";
      const agentId = typeof params?.agentId === "string" && params.agentId.trim() ? params.agentId.trim() : undefined;
      const extensionMs =
        typeof params?.extensionMs === "number" && Number.isFinite(params.extensionMs) && params.extensionMs > 0
          ? Math.floor(params.extensionMs)
          : undefined;
      const wait = params?.wait !== false;
      try {
        if (action === "status") {
          const query = groupId ? `?groupId=${encodeURIComponent(groupId)}` : "";
          const data = await bridgeJson(`/group${query}`, { method: "GET" }, signal);
          if (groupId) {
            const group = data?.group as SwarmGroupSnapshot | undefined;
            if (!group) return failedResult(`Swarm group ${groupId} not found.`, "control");
            return controlToolResult(group, "status", formatGroupStatusText(group, "status"));
          }
          const groups = (Array.isArray(data?.groups) ? data.groups : []) as SwarmGroupSnapshot[];
          if (groups.length === 0) {
            const text = "No swarm groups yet.";
            return { content: [{ type: "text" as const, text }], details: { mode: "control", action: "status", status: "none", isError: false, groups: [], agents: [] } };
          }
          const lines = [`Swarm groups: ${groups.length}`];
          for (const group of groups.slice(0, 10)) {
            const agents = group.agents || [];
            const awaiting = group.awaitingDecision ? " · awaiting decision" : group.partial ? " · partial" : "";
            lines.push(`• ${group.id} ${group.status}${awaiting} · ${agents.length} agent${agents.length === 1 ? "" : "s"}${group.title ? ` · ${group.title}` : ""}`);
          }
          const first = groups[0];
          return {
            content: [{ type: "text" as const, text: lines.join("\n") }],
            details: controlDetails(first, "status", {
              groups: groups.slice(0, 10).map((group) => ({
                id: group.id,
                title: group.title,
                status: group.status,
                awaitingDecision: Boolean(group.awaitingDecision),
                partial: Boolean(group.partial),
                agents: (group.agents || []).length,
              })),
            }),
          };
        }

        if (action === "extend") {
          if (!groupId) return failedResult("swarm_control extend requires groupId.", "control");
          if (!wait) {
            const data = await bridgeJson(
              "/extend",
              { method: "POST", body: JSON.stringify({ groupId, agentId, extensionMs, wait: false }) },
              signal,
            );
            if (!data?.ok || !data.group) return failedResult(`Extend failed: ${data?.error || "unknown error"}`, "control");
            return controlToolResult(data.group, "extend", `Extended swarm ${groupId}.\n\n${summarizeGroupForModel(data.group, "swarm")}`);
          }
          const result = await streamSwarmRequest(
            "/extend",
            { groupId, agentId, extensionMs, wait: true },
            signal,
            onUpdate,
            "control",
          );
          return spawnResultToControl(result, "extend");
        }

        if (action === "steer") {
          const message = typeof params?.message === "string" ? params.message.trim() : "";
          if (!message) return failedResult("swarm_control steer requires a non-empty message.", "control");
          if (!groupId) return failedResult("swarm_control steer requires groupId.", "control");
          const targetGroupId = groupId;
          let targetAgentId = agentId;
          if (!targetAgentId) {
            const data = await bridgeJson(`/group?groupId=${encodeURIComponent(targetGroupId)}`, { method: "GET" }, signal);
            const active = ((data?.group?.agents || []) as SwarmAgentSnapshot[]).filter((agent) => agent.status === "running");
            if (active.length === 1) targetAgentId = active[0].id;
            else if (active.length === 0) return failedResult(`No running subagent in group ${targetGroupId} to steer.`, "control");
            else return failedResult(`Multiple running subagents in ${targetGroupId}; pass agentId (${active.map((a) => a.id).join(", ")}).`, "control");
          }
          if (!targetAgentId) return failedResult("swarm_control steer requires agentId (or a groupId with one running subagent).", "control");
          const data = await bridgeJson(
            "/steer",
            {
              method: "POST",
              body: JSON.stringify({
                groupId: targetGroupId,
                agentId: targetAgentId,
                message,
                ...(extensionMs !== undefined ? { extensionMs } : {}),
              }),
            },
            signal,
          );
          if (!data?.ok) return failedResult(`Steer failed for subagent ${targetAgentId}.`, "control");
          if (!wait) {
            const groupData = await bridgeJson(`/group?groupId=${encodeURIComponent(targetGroupId)}`, { method: "GET" }, signal);
            const group = groupData?.group as SwarmGroupSnapshot | undefined;
            if (!group) return failedResult(`Steered ${targetAgentId}, but group ${targetGroupId} could not be loaded.`, "control");
            return controlToolResult(group, "steer", `Steered ${targetAgentId}.\n\n${summarizeGroupForModel(group, "swarm")}`, { agentId: targetAgentId });
          }
          const result = await streamSwarmRequest("/follow", { groupId: targetGroupId }, signal, onUpdate, "control");
          return spawnResultToControl(result, "steer", { agentId: targetAgentId });
        }

        if (action === "recall") {
          if (!groupId) return failedResult("swarm_control recall requires groupId.", "control");
          const data = await bridgeJson(
            "/recall",
            { method: "POST", body: JSON.stringify({ groupId, ...(agentId ? { agentId } : {}) }) },
            signal,
          );
          const group = data?.group as SwarmGroupSnapshot | undefined;
          if (!group) return failedResult(`Recall failed: ${data?.error || "group not found"}`, "control");
          return controlToolResult(group, "recall", formatGroupStatusText(group, "recall"), {
            recalled: data?.recalled ?? 0,
            isError: !data?.ok,
          });
        }

        if (action === "cancel") {
          if (!groupId) return failedResult("swarm_control cancel requires groupId.", "control");
          const data = await bridgeJson(
            "/cancel",
            { method: "POST", body: JSON.stringify({ groupId, ...(agentId ? { agentId } : {}) }) },
            signal,
          );
          let group: SwarmGroupSnapshot | undefined;
          try {
            const groupData = await bridgeJson(`/group?groupId=${encodeURIComponent(groupId)}`, { method: "GET" }, signal);
            group = groupData?.group;
          } catch {}
          if (!group) {
            const text = `Cancel requested (${data?.cancelled ? "cancelled" : "nothing active"}).`;
            return { content: [{ type: "text" as const, text }], details: { mode: "control", action: "cancel", groupId, status: "cancelled", isError: false, cancelled: Boolean(data?.cancelled), agents: [] } };
          }
          return controlToolResult(
            group,
            "cancel",
            `${formatGroupStatusText(group, "cancel")}\n\nCancelled: ${data?.cancelled ? "yes" : "no"}`,
            { cancelled: Boolean(data?.cancelled) },
          );
        }

        return failedResult(`Unknown swarm_control action "${action}". Use status|extend|steer|recall|cancel.`, "control");
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) return cancelledResult("control");
        const message = error instanceof Error ? error.message : String(error);
        return failedResult(`Swarm control failed: ${message}`, "control");
      }
    },
    renderCall(args: any, theme: any) {
      const action = String(args?.action || "status");
      const group = args?.groupId ? ` ${String(args.groupId).slice(0, 18)}` : "";
      return new Text(`${theme.fg("toolTitle", theme.bold("swarm_control "))}${theme.fg("accent", action)}${theme.fg("dim", group)}`, 0, 0);
    },
    renderResult(result: any, { expanded }: any, theme: any) {
      const text = result?.content?.[0]?.type === "text" ? result.content[0].text : "(no output)";
      const clipped = expanded ? text : text.split("\n").slice(0, 10).join("\n");
      return new Text(result?.details?.isError ? theme.fg("error", clipped) : clipped, 0, 0);
    },
  });
}

