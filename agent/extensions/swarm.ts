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

const BRIDGE_URL = String(process.env.PI_NOOK_SWARM_URL || "").trim().replace(/\/+$/, "");
const BRIDGE_TOKEN = String(process.env.PI_NOOK_SWARM_TOKEN || "").trim();
const BRIDGE_DEPTH = Number(process.env.PI_NOOK_SWARM_DEPTH || 0) || 0;
const BRIDGE_AVAILABLE = Boolean(BRIDGE_URL && BRIDGE_TOKEN);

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
    "runs tests/builds/checks with bash without edit/write; isolation worktree by default",
  coder:
    "implements changes with edit/write/bash in an isolated git worktree by default",
};

interface SwarmUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

interface SwarmAgentSnapshot {
  id: string;
  groupId?: string;
  index?: number;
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
}

interface SwarmGroupSnapshot {
  id: string;
  title?: string;
  status: string;
  error?: string;
  tokens?: SwarmUsage;
  cost?: number;
  agents: SwarmAgentSnapshot[];
}

interface SpawnResult {
  group: SwarmGroupSnapshot;
  text: string;
}

type ProgressCallback = (update: { content: Array<{ type: "text"; text: string }>; details: any }) => void;

let swarmModeActive = false;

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

function swarmModeSection(): string {
  return [
    "**SWARM MODE — ON (subagents enabled)**",
    "You are working in Pi Nook Swarm mode: actively delegate independent work to isolated subagents, then collect and verify their results.",
    "Tools: `subagent` (single task) and `swarm` (multiple tasks, optional DAG dependencies via dependsOn, concurrency cap up to 8, token/cost budgets).",
    "Roles: researcher/reviewer (read-only: read/grep/find/ls), tester (bash without edit/write), coder (edit/write/bash).",
    "Isolation: worktree (isolated git worktree, auto-cleaned; only changed-file list is returned), readonly (no edit/write), shared (same workspace; only when explicitly safe).",
    "Guidance: split large research/implementation/review work into parallel subagents; use dependsOn for sequential handoffs; give each subagent a clear, self-contained task; do not delegate trivial single-step work; nested spawning is disabled; verify important results before reporting.",
    "When a swarm runs, summarize what each subagent found or changed and mention remaining risks. Keep your own todo list for the overall plan.",
  ].join("\n");
}

function soleAgentSection(): string {
  return [
    "**CURRENT MODE: SOLE AGENT — no delegation**",
    "Work as a single agent and complete the task yourself. The `subagent` and `swarm` tools are disabled while Sole Agent is selected.",
    "If the work would clearly benefit from parallel subagents or isolated worktrees, tell the user they can switch to Swarm in the composer agent dropdown.",
  ].join("\n");
}

function groupProgressText(group: SwarmGroupSnapshot): string {
  const agents = Array.isArray(group.agents) ? group.agents : [];
  const done = agents.filter((agent) => agent.status === "completed").length;
  const failed = agents.filter((agent) => agent.status === "failed" || agent.status === "aborted" || agent.status === "skipped").length;
  const running = agents.filter((agent) => agent.status === "running").length;
  const queued = agents.filter((agent) => agent.status === "queued").length;
  const lines = [
    `Swarm ${group.status}: ${done}/${agents.length} done · ${running} running · ${queued} queued${failed ? ` · ${failed} failed` : ""}`,
  ];
  for (const agent of agents.slice(0, 8)) {
    const activity = agent.activity && agent.activity !== agent.status ? ` · ${agent.activity}` : "";
    const usage = agent.tokens?.total ? ` · ${agent.tokens.total} tok` : "";
    lines.push(`  ${agent.id} [${agent.role}] ${agent.status}${activity}${usage}`);
  }
  if (agents.length > 8) lines.push(`  … +${agents.length - 8} more`);
  return lines.join("\n");
}

function compactAgents(group: SwarmGroupSnapshot): any[] {
  return (group.agents || []).map((agent) => ({
    id: agent.id,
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
  }));
}

function truncateText(text: string, max = MAX_OUTPUT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[Output truncated: ${text.length - max} chars omitted]`;
}

function summarizeGroupForModel(group: SwarmGroupSnapshot, mode: "subagent" | "swarm"): string {
  const agents = Array.isArray(group.agents) ? group.agents : [];
  if (mode === "subagent" && agents.length === 1) {
    const agent = agents[0];
    const output = (agent.output || agent.lastText || "").trim();
    if (agent.status === "completed") return truncateText(output || "(no output)");
    const reason = agent.error || agent.errorMessage || output || `status ${agent.status}`;
    return truncateText(`Subagent ${agent.status}: ${reason}`);
  }
  const lines: string[] = [];
  const done = agents.filter((agent) => agent.status === "completed").length;
  const failed = agents.filter((agent) => agent.status !== "completed").length;
  const usage = group.tokens;
  lines.push(
    `Swarm ${group.status}: ${done}/${agents.length} completed` +
      (failed ? `, ${failed} not completed` : "") +
      (usage?.total ? ` · ${usage.total} tokens` : "") +
      (typeof group.cost === "number" && group.cost > 0 ? ` · $${group.cost.toFixed(4)}` : "") +
      (group.error ? ` · ${group.error}` : ""),
  );
  let budget = MAX_OUTPUT_CHARS - lines[0].length;
  for (const agent of agents) {
    const header = `\n\n### [${agent.id}] ${agent.role} · ${agent.status}${agent.changedFiles?.length ? ` · changed: ${agent.changedFiles.join(", ")}` : ""}`;
    let body = "";
    if (agent.error) body += `Error: ${agent.error}\n`;
    body += (agent.output || agent.lastText || "(no output)").trim();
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
    throw new Error(data?.error || text || `Swarm bridge error ${response.status}`);
  }
  return data;
}

async function spawnSwarm(
  payload: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onUpdate: ProgressCallback | undefined,
  mode: "subagent" | "swarm",
): Promise<SpawnResult> {
  const response = await fetch(`${BRIDGE_URL}/spawn`, {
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
    try {
      const data = JSON.parse(text);
      message = data?.error || text;
    } catch {}
    throw new Error(message || `Swarm bridge error ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Swarm bridge returned no response body");
  const decoder = new TextDecoder();
  let buffer = "";
  let result: SpawnResult | null = null;
  let lastUpdateAt = 0;
  const handleLine = (line: string) => {
    if (!line.trim()) return;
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
            agents: compactAgents(event.group),
          },
        });
      }
    } else if (event.type === "result" && event.group) {
      result = { group: event.group, text: String(event.text || "") };
    } else if (event.type === "error") {
      throw new Error(String(event.error || "Swarm failed"));
    }
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) handleLine(buffer);
  if (!result) throw new Error("Swarm bridge stream ended without a result");
  return result;
}

function commonRequestFields(ctx: ExtensionContext): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    cwd: typeof ctx.cwd === "string" && ctx.cwd ? ctx.cwd : process.cwd(),
    depth: BRIDGE_DEPTH,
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
  const isAbortError = (error: unknown): boolean =>
    Boolean(
      (error && typeof error === "object" && ((error as any).name === "AbortError" || (error as any).code === "ABORT_ERR")) ||
        /abort/i.test(String(error)),
    );

  function setMode(ctx: ExtensionContext, active: boolean): void {
    if (active && !BRIDGE_AVAILABLE) {
      ctx.ui.notify("swarm · bridge unavailable — subagent tools work only inside Pi Nook.", "warning");
      return;
    }
    swarmModeActive = active;
    try {
      pi.appendEntry(STATE_TYPE, { active });
    } catch {
      // ignore persistence failures
    }
    updateStatus(ctx);
    ctx.ui.notify(
      active
        ? "swarm · Swarm on — delegate independent work to subagents (use /swarm status to inspect, /swarm off to return to Sole Agent)."
        : "swarm · Sole Agent on — delegation disabled; the agent works alone. Switch to Swarm in the composer agent dropdown to delegate.",
      "info",
    );
  }

  pi.on("session_start", async (_event, ctx) => {
    reconstructMode(ctx);
    updateStatus(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    reconstructMode(ctx);
    updateStatus(ctx);
  });

  pi.on("before_agent_start", async (event: any) => {
    const options = event?.systemPromptOptions;
    if (!options) return;
    options.sections = options.sections ?? {};
    if (!BRIDGE_AVAILABLE) {
      delete options.sections["swarm_mode"];
      return;
    }
    options.sections["swarm_mode"] = swarmModeActive ? swarmModeSection() : soleAgentSection();
  });

  pi.on("tool_call", (event: any) => {
    if ((event.toolName === "subagent" || event.toolName === "swarm") && !swarmModeActive) {
      return {
        block: true,
        reason:
          "Sole Agent mode: subagent/swarm delegation is disabled. Switch to Swarm in the composer agent dropdown (or /swarm on) to delegate work.",
      };
    }
    return;
  });

  pi.on("tool_result", (event: any) => {
    if (event.toolName !== "subagent" && event.toolName !== "swarm") return;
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
        setMode(ctx, true);
        return;
      }
      if (action === "off") {
        setMode(ctx, false);
        return;
      }
      if (action === "roles") {
        const lines = Object.entries(ROLE_DESCRIPTIONS).map(([role, text]) => `• ${role} — ${text}`);
        ctx.ui.notify(`swarm · roles\n${lines.join("\n")}\nIsolation: shared | readonly | worktree.`, "info");
        return;
      }
      if (action === "help") {
        ctx.ui.notify(
          "swarm · /swarm [status|on|off|roles|stop [groupId]|help]\nTools: subagent (single), swarm (DAG, dependsOn, concurrency ≤8, budgets). Bridge: " +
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
          return `• ${group.id} ${group.status} · ${done}/${agents.length} done${group.title ? ` · ${group.title}` : ""}`;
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
    task: Type.String({ description: "Self-contained task for the subagent" }),
    role: Type.Optional(
      Type.String({
        description:
          "Subagent role: coder (edit/write/bash, worktree default), researcher/reviewer (read-only), tester (bash without edit/write). Default: coder.",
      }),
    ),
    model: Type.Optional(Type.String({ description: "Optional model override (id or provider/id)" })),
    thinking: Type.Optional(Type.String({ description: "Optional thinking level override (off|low|medium|high|max)" })),
    isolation: Type.Optional(
      Type.String({ description: "Isolation: worktree (default for coder/tester), readonly, shared" }),
    ),
    cwd: Type.Optional(Type.String({ description: "Working directory relative to the workspace" })),
    tools: Type.Optional(Type.Array(Type.String(), { description: "Optional explicit tool allowlist" })),
    timeoutMs: Type.Optional(Type.Number({ description: "Task timeout in milliseconds (default 300000)" })),
    title: Type.Optional(Type.String({ description: "Short run title" })),
  });

  const SwarmTaskParams = Type.Object({
    id: Type.Optional(Type.String({ description: "Task id (defaults to t1, t2, ...)" })),
    task: Type.String({ description: "Self-contained task for this subagent" }),
    role: Type.Optional(Type.String({ description: "Role: coder, researcher, reviewer, tester" })),
    model: Type.Optional(Type.String({ description: "Optional model override (id or provider/id)" })),
    thinking: Type.Optional(Type.String({ description: "Optional thinking level override" })),
    isolation: Type.Optional(Type.String({ description: "Isolation: worktree, readonly, shared" })),
    cwd: Type.Optional(Type.String({ description: "Working directory relative to the workspace" })),
    dependsOn: Type.Optional(Type.Array(Type.String(), { description: "Task ids that must complete before this task starts" })),
    tools: Type.Optional(Type.Array(Type.String(), { description: "Optional explicit tool allowlist" })),
    timeoutMs: Type.Optional(Type.Number({ description: "Task timeout in milliseconds" })),
  });

  const SwarmParams = Type.Object({
    title: Type.Optional(Type.String({ description: "Short title for the swarm run" })),
    tasks: Type.Array(SwarmTaskParams, { description: "Tasks to run as isolated subagents (DAG via dependsOn)" }),
    concurrency: Type.Optional(Type.Number({ description: "Max concurrent subagents (default 4, max 8)" })),
    maxDepth: Type.Optional(Type.Number({ description: "Max nesting depth (default 2; nested spawn disabled)" })),
    budgetTokens: Type.Optional(Type.Number({ description: "Optional total token budget; exceeds -> cancel/fail" })),
    budgetCostUsd: Type.Optional(Type.Number({ description: "Optional total cost budget in USD" })),
    timeoutMs: Type.Optional(Type.Number({ description: "Default per-task timeout in milliseconds (default 300000)" })),
    model: Type.Optional(Type.String({ description: "Default model override for tasks (id or provider/id)" })),
    thinking: Type.Optional(Type.String({ description: "Default thinking level for tasks" })),
  });

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description: [
      "Delegate one focused, self-contained task to an isolated Pi subagent.",
      "The subagent runs in its own Pi session with its own tools; coder/tester roles default to an isolated git worktree (changes are not applied to the workspace; only the changed-file list is returned).",
      "Use readonly roles (researcher/reviewer) for investigation and review; use coder for scoped implementation in a worktree.",
    ].join(" "),
    promptSnippet: "Delegate a focused task to an isolated subagent (role, model, thinking, isolation)",
    promptGuidelines: [
      "Use subagent for a single independent investigation, review, or scoped implementation task that benefits from a fresh context window.",
      "Give the subagent a complete, self-contained task: goal, relevant paths, constraints and expected output.",
      "Use readonly roles (researcher/reviewer) when no files should change; coder runs in an isolated worktree by default.",
      "Nested spawning is disabled; subagents cannot spawn other subagents.",
    ],
    parameters: SubagentParams,
    async execute(_toolCallId: string, params: any, signal: AbortSignal | undefined, onUpdate: any, ctx: ExtensionContext) {
      try {
        const payload: Record<string, unknown> = {
          ...commonRequestFields(ctx),
          title: params?.title || "Subagent",
          tasks: [
            {
              id: "t1",
              task: String(params?.task || ""),
              role: params?.role,
              model: params?.model,
              thinking: params?.thinking,
              isolation: params?.isolation,
              cwd: params?.cwd,
              tools: params?.tools,
              timeoutMs: params?.timeoutMs,
            },
          ],
        };
        const result = await spawnSwarm(payload, signal, onUpdate, "subagent");
        const group = result.group;
        const agent = group.agents?.[0];
        const isError = !agent || agent.status !== "completed";
        const text = summarizeGroupForModel(group, "subagent");
        return {
          content: [{ type: "text" as const, text }],
          details: {
            mode: "subagent",
            groupId: group.id,
            status: group.status,
            isError,
            agents: compactAgents(group),
            usage: group.tokens,
            cost: group.cost,
          },
        };
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) return cancelledResult("subagent");
        const message = error instanceof Error ? error.message : String(error);
        return failedResult(`Subagent failed: ${message}`, "subagent");
      }
    },
    renderCall(args: any, theme: any) {
      const role = args?.role || "coder";
      const preview = args?.task ? String(args.task).slice(0, 70) : "";
      return new Text(
        `${theme.fg("toolTitle", theme.bold("subagent "))}${theme.fg("accent", role)} ${theme.fg("dim", preview)}`,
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

  pi.registerTool({
    name: "swarm",
    label: "Swarm",
    description: [
      "Run multiple isolated subagents with a dependency DAG (dependsOn), bounded concurrency (default 4, max 8), per-task timeouts and optional token/cost budgets.",
      "Tasks run in parallel when ready; dependency outputs are passed as context. Failures skip dependents; cancellation cascades.",
      "Roles: researcher/reviewer (read-only), tester (bash without edit/write, worktree), coder (edit/write/bash, worktree default). Isolation: worktree/readonly/shared.",
    ].join(" "),
    promptSnippet: "Run a DAG of isolated subagents in parallel (dependsOn, concurrency, budgets, roles/isolation)",
    promptGuidelines: [
      "Use swarm when work splits into 2+ independent tasks (research, implementation slices, reviews) or a DAG with dependsOn handoffs.",
      "Keep the DAG small and purposeful; use dependsOn only when a task truly needs another task's output.",
      "Respect role policies: researcher/reviewer are read-only; tester/coder use an isolated worktree by default; shared isolation writes directly to the workspace and should be explicit.",
      "Nested spawning is disabled. Budgets (budgetTokens/budgetCostUsd) cancel the run when exceeded.",
    ],
    parameters: SwarmParams,
    async execute(_toolCallId: string, params: any, signal: AbortSignal | undefined, onUpdate: any, ctx: ExtensionContext) {
      try {
        const tasks = Array.isArray(params?.tasks) ? params.tasks : [];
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
        if (typeof params?.model === "string" && params.model.trim()) {
          const raw = params.model.trim();
          const slash = raw.indexOf("/");
          if (slash > 0 && slash < raw.length - 1) {
            payload.provider = raw.slice(0, slash);
            payload.model = raw.slice(slash + 1);
          } else {
            payload.model = raw;
          }
        }
        if (typeof params?.thinking === "string" && params.thinking.trim()) {
          payload.thinking = params.thinking.trim();
        }
        const result = await spawnSwarm(payload, signal, onUpdate, "swarm");
        const group = result.group;
        const isError = group.status !== "completed" || (group.agents || []).some((agent) => agent.status !== "completed");
        const text = summarizeGroupForModel(group, "swarm");
        return {
          content: [{ type: "text" as const, text }],
          details: {
            mode: "swarm",
            groupId: group.id,
            status: group.status,
            isError,
            agents: compactAgents(group),
            usage: group.tokens,
            cost: group.cost,
          },
        };
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) return cancelledResult("swarm");
        const message = error instanceof Error ? error.message : String(error);
        return failedResult(`Swarm failed: ${message}`, "swarm");
      }
    },
    renderCall(args: any, theme: any) {
      const count = Array.isArray(args?.tasks) ? args.tasks.length : 0;
      const title = args?.title || "swarm";
      return new Text(`${theme.fg("toolTitle", theme.bold("swarm "))}${theme.fg("accent", `${count} tasks`)} ${theme.fg("dim", title)}`, 0, 0);
    },
    renderResult(result: any, { expanded }: any, theme: any) {
      const text = result?.content?.[0]?.type === "text" ? result.content[0].text : "(no output)";
      const clipped = expanded ? text : text.split("\n").slice(0, 12).join("\n");
      return new Text(result?.details?.isError ? theme.fg("error", clipped) : clipped, 0, 0);
    },
  });
}

