/**
 * Focus Coach — pure Next Action suggestion engine.
 *
 * Local-first heuristics only: no Node, Electron, React, network or LLM calls.
 * The renderer injects a snapshot of the current session/todo/plan/swarm/inbox
 * state and receives a deterministic, ranked and capped list of suggestions
 * (one hero + up to three alternates). All ids are stable, all visible text is
 * length-bounded and high-confidence secret material is redacted.
 */

export type NextActionKind =
  | "blocked_todo"
  | "in_progress_todo"
  | "pending_todo"
  | "tool_error"
  | "awaiting_permission"
  | "plan_step"
  | "active_swarm"
  | "inbox_task"
  | "focus_start"
  | "review_git"
  | "idle";

export type NextActionActionKind =
  | "focus_composer"
  | "open_inbox"
  | "open_todo"
  | "open_plan"
  | "open_permissions"
  | "open_swarm"
  | "open_git"
  | "start_focus"
  | "resume_session";

export type NextActionSessionStatus =
  | "idle"
  | "new"
  | "ready"
  | "busy"
  | "error"
  | "awaiting_permission"
  | "compacting";

export interface NextAction {
  id: string;
  kind: NextActionKind;
  title: string;
  reason: string;
  detail?: string;
  prompt?: string;
  actionKind: NextActionActionKind;
  priority: number;
  sessionId?: string;
  itemId?: string;
}

export interface NextActionTodo {
  id?: number | string;
  title: string;
  status: "pending" | "in_progress" | "done" | "blocked";
  details?: string;
  report?: string;
}

export interface NextActionPlanStep {
  id?: string | number;
  text: string;
  done?: boolean;
  status?: "pending" | "in_progress" | "done";
}

export interface NextActionToolError {
  toolName?: string;
  message?: string;
  sessionId?: string;
}

export interface NextActionSwarm {
  status?: "idle" | "running" | "completed" | "error" | string;
  runningAgents?: number;
  awaitingDecision?: number;
  groupId?: string;
  title?: string;
}

export interface NextActionInboxTask {
  id?: string;
  title?: string;
  text: string;
  kind?: string;
  done?: boolean;
  archived?: boolean;
  createdAt?: string | number;
}

export interface NextActionGit {
  dirty?: boolean;
  changedFiles?: number;
  additions?: number;
  deletions?: number;
  branch?: string;
}

export interface NextActionPermission {
  id?: string;
  toolName?: string;
  summary?: string;
}

export interface NextActionFocus {
  active?: boolean;
  phase?: "focus" | "short_break" | "long_break";
  paused?: boolean;
  label?: string;
  remainingMs?: number;
}

export interface NextActionInput {
  sessionId?: string;
  sessionStatus?: NextActionSessionStatus;
  busy?: boolean;
  compacting?: boolean;
  todoItems?: NextActionTodo[];
  planSteps?: NextActionPlanStep[];
  planActive?: boolean;
  planTitle?: string;
  lastToolError?: NextActionToolError | null;
  permissionRequest?: NextActionPermission | null;
  swarm?: NextActionSwarm | null;
  inboxOpenTasks?: NextActionInboxTask[];
  git?: NextActionGit | null;
  activeFocus?: NextActionFocus | null;
  /** Hard-dismissed action ids (never shown). */
  dismissedIds?: string[];
  /** Snooze map: action id -> timestamp (ms) until which it is hidden. */
  snoozedUntil?: Record<string, number>;
  /** Snooze map: action id -> time (ms) it was dismissed; hidden for cooldownMs. */
  snoozedAt?: Record<string, number>;
  cooldownMs?: number;
  allowDuringBusy?: boolean;
  maxAlternates?: number;
  now?: number;
}

export const NEXT_ACTION_MAX_ALTERNATES = 3;
export const NEXT_ACTION_DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;
export const NEXT_ACTION_TITLE_MAX = 90;
export const NEXT_ACTION_REASON_MAX = 160;
export const NEXT_ACTION_DETAIL_MAX = 240;
export const NEXT_ACTION_PROMPT_MAX = 500;

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|password)\s*[:=]\s*["']?[A-Za-z0-9._+/=-]{12,}/gi,
];

/** Stable 32-bit FNV-1a hash rendered as 8 lowercase hex chars. */
export function stableNextActionHash(value: string): string {
  let hash = 0x811c9dc5;
  const text = String(value ?? "");
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Replace high-confidence credentials before any text reaches the UI. */
export function redactNextActionSecrets(value: string): string {
  let text = String(value ?? "");
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, "[redacted]");
  }
  return text;
}

/** Sanitize + truncate free text: single line, no control chars, no secrets. */
export function sanitizeNextActionText(value: unknown, maxLength: number): string {
  const raw = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  const cleaned = redactNextActionSecrets(raw)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const limit = Math.max(8, Math.floor(maxLength));
  if (cleaned.length <= limit) return cleaned;
  return `${cleaned.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

function safeIdPart(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") {
    const clean = value.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    if (clean) return clean;
  }
  return "";
}

function itemKey(item: { id?: number | string }, fallbackText: string): string {
  const idPart = safeIdPart(item.id);
  if (idPart) return idPart;
  return stableNextActionHash(sanitizeNextActionText(fallbackText, 120));
}

/** Extract checklist / numbered / bullet steps from plan markdown. */
export function extractPlanSteps(planText: unknown): NextActionPlanStep[] {
  const source = typeof planText === "string" ? planText : "";
  if (!source.trim()) return [];
  const steps: NextActionPlanStep[] = [];
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const checkbox = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
    if (checkbox) {
      steps.push({ text: checkbox[2].trim(), done: checkbox[1].toLowerCase() === "x" });
    } else {
      const numbered = /^(?:\d+[.)]|[-*•])\s+(.+)$/.exec(trimmed);
      if (numbered) steps.push({ text: numbered[1].trim(), done: false });
    }
    if (steps.length >= 100) break;
  }
  return steps;
}

function isSnoozed(id: string, input: NextActionInput, now: number): boolean {
  if (Array.isArray(input.dismissedIds) && input.dismissedIds.includes(id)) return true;
  const until = input.snoozedUntil?.[id];
  if (typeof until === "number" && Number.isFinite(until) && now < until) return true;
  const at = input.snoozedAt?.[id];
  if (typeof at === "number" && Number.isFinite(at)) {
    const cooldown =
      typeof input.cooldownMs === "number" && Number.isFinite(input.cooldownMs) && input.cooldownMs > 0
        ? input.cooldownMs
        : NEXT_ACTION_DEFAULT_COOLDOWN_MS;
    if (now - at < cooldown) return true;
  }
  return false;
}

function isAwaitingPermission(input: NextActionInput): boolean {
  return input.sessionStatus === "awaiting_permission" || Boolean(input.permissionRequest);
}

function makeCandidates(input: NextActionInput): Array<{ action: NextAction; order: number }> {
  const out: Array<{ action: NextAction; order: number }> = [];
  let order = 0;
  const push = (action: Omit<NextAction, "title" | "reason" | "detail" | "prompt"> & {
    title: string;
    reason: string;
    detail?: string;
    prompt?: string;
  }) => {
    const title = sanitizeNextActionText(action.title, NEXT_ACTION_TITLE_MAX);
    if (!title) return;
    const reason = sanitizeNextActionText(action.reason, NEXT_ACTION_REASON_MAX) || "Suggested next step.";
    const detail = action.detail ? sanitizeNextActionText(action.detail, NEXT_ACTION_DETAIL_MAX) : undefined;
    const prompt = action.prompt ? sanitizeNextActionText(action.prompt, NEXT_ACTION_PROMPT_MAX) : undefined;
    const next: NextAction = {
      id: action.id,
      kind: action.kind,
      title,
      reason,
      actionKind: action.actionKind,
      priority: action.priority,
      ...(detail ? { detail } : {}),
      ...(prompt ? { prompt } : {}),
      ...(action.sessionId ? { sessionId: action.sessionId } : {}),
      ...(action.itemId ? { itemId: action.itemId } : {}),
    };
    out.push({ action: next, order: order++ });
  };

  const sessionId = typeof input.sessionId === "string" && input.sessionId ? input.sessionId : undefined;

  if (isAwaitingPermission(input)) {
    const request = input.permissionRequest || {};
    const toolName = sanitizeNextActionText(request.toolName || "", 40);
    const summary = request.summary ? sanitizeNextActionText(request.summary, NEXT_ACTION_REASON_MAX) : "";
    push({
      id: `permission:${safeIdPart(request.id) || safeIdPart(toolName) || "pending"}`,
      kind: "awaiting_permission",
      title: toolName ? `Approve ${toolName} permission request` : "Review permission request",
      reason: summary || "Pi is waiting for your permission decision before it can continue.",
      detail: summary || undefined,
      actionKind: "open_permissions",
      priority: 100,
      sessionId,
    });
  }

  const toolError = input.lastToolError;
  if (toolError && (toolError.toolName || toolError.message)) {
    const toolName = sanitizeNextActionText(toolError.toolName || "", 40);
    const errorText = sanitizeNextActionText(toolError.message || "", 180) || "The last tool failed.";
    push({
      id: `tool_error:${safeIdPart(toolName) || "tool"}:${stableNextActionHash(errorText)}`,
      kind: "tool_error",
      title: toolName ? `Fix failed ${toolName} tool` : "Inspect the latest tool error",
      reason: `The last tool run failed: ${errorText}`,
      prompt: `Inspect the latest tool error${toolName ? ` from ${toolName}` : ""} and fix it: ${errorText}`,
      actionKind: "focus_composer",
      priority: 90,
      sessionId: toolError.sessionId || sessionId,
    });
  }

  const todos = Array.isArray(input.todoItems) ? input.todoItems : [];
  const doneOrClosed = (status: string) => status === "done";

  let blockedCount = 0;
  for (const item of todos) {
    if (blockedCount >= 2) break;
    if (!item || item.status !== "blocked") continue;
    const title = sanitizeNextActionText(item.title || "Blocked task", 70);
    const context = sanitizeNextActionText(item.details || item.report || "", NEXT_ACTION_REASON_MAX);
    push({
      id: `todo:blocked:${itemKey(item, item.title || "blocked")}`,
      kind: "blocked_todo",
      title: `Unblock: ${title}`,
      reason: context || "This task is blocked — resolve the blocker to continue.",
      detail: context || undefined,
      prompt: `Resume the blocked task "${title}". ${context ? `Context: ${context}` : "Identify and resolve the blocker, then continue."}`,
      actionKind: "open_todo",
      priority: 85,
      itemId: safeIdPart(item.id) || undefined,
      sessionId,
    });
    blockedCount += 1;
  }

  let inProgressCount = 0;
  for (const item of todos) {
    if (inProgressCount >= 2) break;
    if (!item || item.status !== "in_progress") continue;
    const title = sanitizeNextActionText(item.title || "In-progress task", 70);
    const context = sanitizeNextActionText(item.details || "", NEXT_ACTION_REASON_MAX);
    push({
      id: `todo:in_progress:${itemKey(item, item.title || "in_progress")}`,
      kind: "in_progress_todo",
      title: `Continue: ${title}`,
      reason: context || "You already started this task — pick it back up.",
      detail: context || undefined,
      prompt: `Continue the in-progress task "${title}".${context ? ` Context: ${context}` : ""} Pick up where you left off and report what remains.`,
      actionKind: "focus_composer",
      priority: 75,
      itemId: safeIdPart(item.id) || undefined,
      sessionId,
    });
    inProgressCount += 1;
  }

  const swarm = input.swarm;
  if (swarm && (swarm.awaitingDecision || swarm.status === "running" || (swarm.runningAgents || 0) > 0)) {
    const awaiting = Math.max(0, Number(swarm.awaitingDecision) || 0);
    const running = Math.max(0, Number(swarm.runningAgents) || 0);
    const swarmTitle = sanitizeNextActionText(swarm.title || "", 60);
    if (awaiting > 0) {
      push({
        id: `swarm:${safeIdPart(swarm.groupId) || "active"}`,
        kind: "active_swarm",
        title: `Resolve ${awaiting} swarm decision${awaiting === 1 ? "" : "s"}`,
        reason: "A subagent is waiting for your decision before it can continue.",
        detail: swarmTitle || undefined,
        actionKind: "open_swarm",
        priority: 88,
        itemId: safeIdPart(swarm.groupId) || undefined,
        sessionId,
      });
    } else {
      push({
        id: `swarm:${safeIdPart(swarm.groupId) || "active"}`,
        kind: "active_swarm",
        title: "Check swarm progress",
        reason: `${running || 1} agent${running === 1 ? "" : "s"} running${swarmTitle ? ` on ${swarmTitle}` : ""}.`,
        detail: swarmTitle || undefined,
        actionKind: "open_swarm",
        priority: 70,
        itemId: safeIdPart(swarm.groupId) || undefined,
        sessionId,
      });
    }
  }

  const steps = Array.isArray(input.planSteps) ? input.planSteps : [];
  const isDoneStep = (step: NextActionPlanStep) => step.done === true || step.status === "done";
  const pendingSteps = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step && typeof step.text === "string" && step.text.trim() && !isDoneStep(step));
  const orderedSteps = [
    ...pendingSteps.filter(({ step }) => step.status === "in_progress"),
    ...pendingSteps.filter(({ step }) => step.status !== "in_progress"),
  ];
  const planStepsOut = 0;
  for (const { step, index } of orderedSteps.slice(0, 2)) {
    const text = sanitizeNextActionText(step.text, 120);
    const planTitle = sanitizeNextActionText(input.planTitle || "", 60);
    push({
      id: `plan:${safeIdPart(step.id) || index}:${stableNextActionHash(text)}`,
      kind: "plan_step",
      title: `Next plan step: ${text}`,
      reason: planTitle ? `Step ${index + 1} of “${planTitle}”.` : `Step ${index + 1} of the current plan.`,
      detail: text,
      prompt: `Continue with the next plan step: ${text}. Report progress and update the plan when done.`,
      actionKind: "focus_composer",
      priority: 65,
      sessionId,
    });
    void planStepsOut;
  }
  if (orderedSteps.length === 0 && input.planActive && input.planTitle) {
    const planTitle = sanitizeNextActionText(input.planTitle, 70);
    push({
      id: `plan:review:${stableNextActionHash(planTitle)}`,
      kind: "plan_step",
      title: `Review the plan: ${planTitle}`,
      reason: "Plan mode is active — confirm the steps before switching to build.",
      detail: planTitle,
      actionKind: "open_plan",
      priority: 30,
      sessionId,
    });
  }

  let pendingCount = 0;
  for (const item of todos) {
    if (pendingCount >= 2) break;
    if (!item || item.status !== "pending" || doneOrClosed(item.status)) continue;
    const title = sanitizeNextActionText(item.title || "Pending task", 70);
    const context = sanitizeNextActionText(item.details || "", NEXT_ACTION_REASON_MAX);
    push({
      id: `todo:pending:${itemKey(item, item.title || "pending")}`,
      kind: "pending_todo",
      title: `Next task: ${title}`,
      reason: context || "The next pending task in your list.",
      detail: context || undefined,
      prompt: `Work on the next task: "${title}".${context ? ` Context: ${context}` : ""} Complete it and update the task list.`,
      actionKind: "focus_composer",
      priority: 60,
      itemId: safeIdPart(item.id) || undefined,
      sessionId,
    });
    pendingCount += 1;
  }

  const inboxItems = (Array.isArray(input.inboxOpenTasks) ? input.inboxOpenTasks : [])
    .filter((item) => item && !item.done && !item.archived && (!item.kind || item.kind === "task"))
    .slice(0, 2);
  for (const item of inboxItems) {
    const label = sanitizeNextActionText(item.title || item.text || "Inbox task", 60);
    const body = sanitizeNextActionText(item.text || "", NEXT_ACTION_REASON_MAX);
    push({
      id: `inbox:${safeIdPart(item.id) || stableNextActionHash(label)}`,
      kind: "inbox_task",
      title: `Inbox task: ${label}`,
      reason: body || "An open task is waiting in your Inbox.",
      detail: body || undefined,
      prompt: `Turn this Inbox task into action: ${body || label}`,
      actionKind: "open_inbox",
      priority: 50,
      itemId: safeIdPart(item.id) || undefined,
      sessionId,
    });
  }

  const git = input.git;
  if (git && (git.dirty || (Number(git.changedFiles) || 0) > 0 || (Number(git.additions) || 0) > 0)) {
    const changed = Math.max(0, Number(git.changedFiles) || 0);
    const additions = Math.max(0, Number(git.additions) || 0);
    const deletions = Math.max(0, Number(git.deletions) || 0);
    const branch = sanitizeNextActionText(git.branch || "", 40);
    const statParts = [additions > 0 ? `+${additions}` : "", deletions > 0 ? `-${deletions}` : ""].filter(Boolean);
    push({
      id: "git:review",
      kind: "review_git",
      title: changed > 0 ? `Review ${changed} changed file${changed === 1 ? "" : "s"}` : "Review uncommitted changes",
      reason: branch
        ? `Uncommitted changes on ${branch}${statParts.length ? ` (${statParts.join(" ")})` : ""}.`
        : "You have uncommitted changes in this workspace.",
      detail: statParts.length ? statParts.join(" ") : undefined,
      prompt: `Review the uncommitted changes${branch ? ` on ${branch}` : ""} and summarize what needs attention.`,
      actionKind: "open_git",
      priority: 40,
      sessionId,
    });
  }

  const hasWorkCandidate = out.some(({ action }) =>
    ["blocked_todo", "in_progress_todo", "pending_todo", "plan_step", "inbox_task", "tool_error", "awaiting_permission", "active_swarm"].includes(
      action.kind,
    ),
  );
  if (!hasWorkCandidate) {
    push({
      id: "focus:start",
      kind: "focus_start",
      title: "Start a focus session",
      reason: "No open tasks are queued — protect a short block of time for what matters.",
      actionKind: "start_focus",
      priority: 20,
      sessionId,
    });
  }

  push({
    id: "idle:next",
    kind: "idle",
    title: "Ask Pi for the next step",
    reason: "Nothing is blocking you — capture a task or ask for a suggestion.",
    prompt: "Help me decide what to work on next based on this session.",
    actionKind: "focus_composer",
    priority: 5,
    sessionId,
  });

  return out;
}

/**
 * Build the ranked Next Action list: deduped by stable id, filtered by
 * dismissed/snoozed ids, sorted by priority (desc) then stable order, and
 * capped to one hero + up to three alternates.
 *
 * Quiet rules: an active focus session hides suggestions entirely; a busy or
 * compacting session hides them unless allowDuringBusy (and never while
 * compacting), and then only gentle work-in-progress suggestions are kept.
 */
export function buildNextActions(input: NextActionInput = {}): NextAction[] {
  const now = typeof input.now === "number" && Number.isFinite(input.now) ? input.now : Date.now();
  if (input.activeFocus && input.activeFocus.active) return [];

  const status = input.sessionStatus || (input.busy ? "busy" : input.compacting ? "compacting" : "idle");
  const compacting = input.compacting === true || status === "compacting";
  if (compacting) return [];
  const busy = input.busy === true || status === "busy";
  if (busy && !input.allowDuringBusy) return [];

  const candidates = makeCandidates(input).filter(({ action }) => !isSnoozed(action.id, input, now));

  let filtered = candidates;
  if (busy && input.allowDuringBusy) {
    const gentleKinds = new Set<NextActionKind>(["in_progress_todo", "active_swarm", "plan_step", "pending_todo"]);
    filtered = candidates.filter(({ action }) => gentleKinds.has(action.kind));
  }

  const byId = new Map<string, { action: NextAction; order: number }>();
  for (const candidate of filtered) {
    const existing = byId.get(candidate.action.id);
    if (!existing || candidate.action.priority > existing.action.priority) {
      byId.set(candidate.action.id, candidate);
    }
  }
  const ranked = [...byId.values()].sort(
    (a, b) => b.action.priority - a.action.priority || a.order - b.order,
  );

  const requestedAlternates =
    typeof input.maxAlternates === "number" && Number.isFinite(input.maxAlternates)
      ? Math.max(0, Math.min(NEXT_ACTION_MAX_ALTERNATES, Math.floor(input.maxAlternates)))
      : NEXT_ACTION_MAX_ALTERNATES;
  const cap = busy ? Math.min(2, 1 + requestedAlternates) : 1 + requestedAlternates;
  return ranked.slice(0, cap).map(({ action }) => action);
}

/** Convenience: the single primary suggestion, or null when quiet/empty. */
export function primaryNextAction(input: NextActionInput = {}): NextAction | null {
  return buildNextActions(input)[0] || null;
}
