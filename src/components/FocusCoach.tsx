import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconBolt,
  IconChevronDown,
  IconChevronRight,
  IconCircle,
  IconCircleCheck,
  IconClipboardList,
  IconClock,
  IconCoffee,
  IconFlag,
  IconGitBranch,
  IconInbox,
  IconMap,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerSkipForward,
  IconPlayerStop,
  IconRefresh,
  IconShieldLock,
  IconSitemap,
  IconSparkles,
  IconTarget,
  IconTrash,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { formatTime } from "../lib/format";
import { contentToText } from "../lib/messages";
import { ModalShell } from "./ModalShell";
import {
  NEXT_ACTION_DEFAULT_COOLDOWN_MS,
  buildNextActions,
  extractPlanSteps,
  sanitizeNextActionText,
  type NextAction,
  type NextActionInput,
  type NextActionKind,
  type NextActionPlanStep,
  type NextActionToolError,
} from "../lib/next-action";
import type { FocusHistoryEntry, FocusPhase, TodoItem, ToolExecution, UIMessage } from "../types";
import type { SwarmGroupState } from "../types";

const NEXT_ACTION_DISMISS_KEY = "pi-nook-next-action-dismiss-v1";
const FOCUS_PRESETS = [15, 25, 45, 60] as const;
const FOCUS_BREAK_MINUTES = 5;

const KIND_LABEL_KEYS: Record<NextActionKind, string> = {
  blocked_todo: "focus.kind.blocked_todo",
  in_progress_todo: "focus.kind.in_progress_todo",
  pending_todo: "focus.kind.pending_todo",
  tool_error: "focus.kind.tool_error",
  awaiting_permission: "focus.kind.awaiting_permission",
  plan_step: "focus.kind.plan_step",
  active_swarm: "focus.kind.active_swarm",
  inbox_task: "focus.kind.inbox_task",
  focus_start: "focus.kind.focus_start",
  review_git: "focus.kind.review_git",
  idle: "focus.kind.idle",
};

function loadSnoozes(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(NEXT_ACTION_DISMISS_KEY) || "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const next: Record<string, number> = {};
    const now = Date.now();
    for (const [id, until] of Object.entries(raw)) {
      if (typeof until === "number" && Number.isFinite(until) && until > now) next[id] = until;
    }
    return next;
  } catch {
    return {};
  }
}

function saveSnoozes(value: Record<string, number>): void {
  try {
    localStorage.setItem(NEXT_ACTION_DISMISS_KEY, JSON.stringify(value));
  } catch {
    // storage failures are non-fatal — the coach still works for this session
  }
}

function kindIcon(kind: NextActionKind): React.ReactNode {
  switch (kind) {
    case "blocked_todo":
      return <IconAlertTriangle size={16} />;
    case "in_progress_todo":
      return <IconCircle size={16} />;
    case "pending_todo":
      return <IconClipboardList size={16} />;
    case "tool_error":
      return <IconBolt size={16} />;
    case "awaiting_permission":
      return <IconShieldLock size={16} />;
    case "plan_step":
      return <IconMap size={16} />;
    case "active_swarm":
      return <IconSitemap size={16} />;
    case "inbox_task":
      return <IconInbox size={16} />;
    case "focus_start":
      return <IconTarget size={16} />;
    case "review_git":
      return <IconGitBranch size={16} />;
    default:
      return <IconSparkles size={16} />;
  }
}

/** Latest failed tool from live executions or restored messages. */
function deriveLastToolError(messages: UIMessage[], toolExec: Record<string, ToolExecution>): NextActionToolError | null {
  const execs = Object.values(toolExec || {});
  for (let index = execs.length - 1; index >= 0; index -= 1) {
    const entry = execs[index];
    if (!entry || (entry.status !== "error" && !entry.isError)) continue;
    const text = entry.resultText || "";
    if (/^Stopped by user$/i.test(text.trim())) continue;
    return { toolName: entry.name, message: text || "The tool failed." };
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "toolResult") continue;
    if (message.isError !== true) continue;
    const text = contentToText(message.content);
    return { toolName: message.toolName, message: text || "The tool failed." };
  }
  return null;
}

function deriveSwarm(groups: SwarmGroupState[]): NextActionInput["swarm"] {
  const active = (groups || []).filter(
    (group) =>
      group.status === "running" ||
      group.awaitingDecision ||
      group.agents?.some((agent) => agent.awaitingDecision || agent.status === "running" || agent.status === "queued"),
  );
  if (!active.length) return null;
  const first = active[0];
  let runningAgents = 0;
  let awaitingDecision = 0;
  for (const group of active) {
    if (group.awaitingDecision) awaitingDecision += 1;
    for (const agent of group.agents || []) {
      if (agent.awaitingDecision) awaitingDecision += 1;
      if (agent.status === "running" || agent.status === "queued") runningAgents += 1;
    }
  }
  return {
    status: "running",
    runningAgents,
    awaitingDecision,
    groupId: first.id,
    title: first.title,
  };
}

function formatFocusTime(ms: number): string {
  const totalSeconds = Math.ceil(Math.max(0, Number(ms) || 0) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function phaseLabelKey(phase: FocusPhase): string {
  if (phase === "short_break") return "focus.session.phase.short_break";
  if (phase === "long_break") return "focus.session.phase.long_break";
  return "focus.session.phase.focus";
}

function formatHistoryMinutes(entry: FocusHistoryEntry): string {
  const planned = Math.round(Number(entry.plannedMinutes) || 0);
  const actual = Math.round((Number(entry.actualMinutes) || 0) * 10) / 10;
  return `${planned} / ${actual} min`;
}

function useNextActionSnapshot(): NextActionInput {
  const activeSessionId = useApp((s) => s.activeSessionId);
  const rpcStatus = useApp((s) => s.rpcStatus);
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const todoItems = useApp((s) => s.todoItems);
  const planState = useApp((s) => s.planState);
  const messages = useApp((s) => s.messages);
  const toolExec = useApp((s) => s.toolExec);
  const permissionRequests = useApp((s) => s.permissionRequests);
  const swarmGroups = useApp((s) => s.swarmGroups);
  const inbox = useApp((s) => s.inbox);
  const gitInfo = useApp((s) => s.gitInfo);
  const focusActive = useApp((s) => s.focusActive);
  const allowDuringBusy = useApp((s) => s.uiPrefs.focusSuggestBusy);

  return useMemo<NextActionInput>(() => {
    const permission = permissionRequests[0];
    const sessionStatus: NextActionInput["sessionStatus"] = compacting
      ? "compacting"
      : permissionRequests.length > 0
        ? "awaiting_permission"
        : rpcStatus === "error" || rpcStatus === "exited"
          ? "error"
          : busy
            ? "busy"
            : "idle";
    const planSteps: NextActionPlanStep[] = extractPlanSteps(planState.plan);
    return {
      sessionId: activeSessionId || undefined,
      sessionStatus,
      busy,
      compacting,
      todoItems: (todoItems as TodoItem[]).map((item) => ({
        id: item.id,
        title: item.title,
        status: item.status,
        details: item.details,
        report: item.report,
      })),
      planSteps,
      planActive: planState.active,
      planTitle: planState.title || undefined,
      lastToolError: deriveLastToolError(messages, toolExec),
      permissionRequest: permission
        ? { id: permission.id, toolName: permission.toolName, summary: permission.inputSummary || permission.reason }
        : null,
      swarm: deriveSwarm(swarmGroups),
      inboxOpenTasks: inbox
        .filter((item) => !item.archived && !item.done && item.kind === "task")
        .map((item) => ({
          id: item.id,
          text: item.text,
          title: item.title,
          kind: item.kind,
          done: item.done,
          archived: item.archived,
          createdAt: item.createdAt,
        })),
      git: gitInfo?.isRepo
        ? {
            dirty: gitInfo.changedCount > 0,
            changedFiles: gitInfo.changedCount,
            additions: gitInfo.insertions,
            deletions: gitInfo.deletions,
            branch: gitInfo.detached ? "HEAD" : gitInfo.branch,
          }
        : null,
      activeFocus: focusActive
        ? {
            active: true,
            phase: focusActive.phase,
            paused: focusActive.paused,
            label: focusActive.label,
            remainingMs: focusActive.remainingMs,
          }
        : null,
      allowDuringBusy,
    };
  }, [
    activeSessionId,
    rpcStatus,
    busy,
    compacting,
    todoItems,
    planState,
    messages,
    toolExec,
    permissionRequests,
    swarmGroups,
    inbox,
    gitInfo,
    focusActive,
    allowDuringBusy,
  ]);
}

function runNextAction(action: NextAction): void {
  const state = useApp.getState();
  switch (action.actionKind) {
    case "focus_composer":
      if (state.modal) state.setModal(null);
      window.setTimeout(() => useApp.getState().setComposerPatch(action.prompt || action.title), 0);
      return;
    case "open_inbox":
      state.setModal({ kind: "inbox", payload: action.itemId ? { itemId: action.itemId } : {} });
      return;
    case "open_todo":
      state.setModal({ kind: "todo" });
      return;
    case "open_plan":
      state.setModal({ kind: "plan" });
      return;
    case "open_permissions": {
      if (state.permissionRequests.length > 0) {
        const overlay = document.querySelector<HTMLElement>(".permission-card, [data-permission-overlay]");
        overlay?.scrollIntoView({ block: "center" });
        const button = overlay?.querySelector<HTMLElement>("button:not([disabled])");
        button?.focus();
      } else {
        state.setModal({ kind: "settings", payload: { category: "permissions" } });
      }
      return;
    }
    case "open_swarm":
      state.setModal({ kind: "swarm" });
      return;
    case "open_git":
      state.setModal({ kind: "git" });
      return;
    case "start_focus":
      state.setModal({ kind: "focus" });
      return;
    case "resume_session":
      void state.openSession({ path: state.activeSessionPath, cwd: state.cwd });
      return;
    default:
      window.setTimeout(() => useApp.getState().setComposerPatch(action.prompt || action.title), 0);
  }
}

/** Compact proactive Next Action strip shown above the composer. */
export function FocusCoach() {
  const { t } = useI18n();
  const enabled = useApp((s) => s.uiPrefs.focusNextAction);
  const focusActive = useApp((s) => s.focusActive);
  const pushToast = useApp((s) => s.pushToast);
  const snapshot = useNextActionSnapshot();
  const [snoozes, setSnoozes] = useState<Record<string, number>>(() => loadSnoozes());
  const [clock, setClock] = useState(() => Date.now());
  const [cycleIndex, setCycleIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (!Object.keys(snoozes).length) return;
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [snoozes]);

  const actions = useMemo(
    () =>
      enabled && !focusActive
        ? buildNextActions({
            ...snapshot,
            snoozedUntil: snoozes,
            now: clock,
          })
        : [],
    [enabled, focusActive, snapshot, snoozes, clock],
  );
  const anchor = actions.map((action) => action.id).join("|");
  useEffect(() => {
    setCycleIndex(0);
  }, [anchor]);

  if (!enabled || focusActive || actions.length === 0) return null;
  const action = actions[Math.min(cycleIndex, actions.length - 1)] || actions[0];
  const hasAlternates = actions.length > 1;

  const doIt = () => {
    runNextAction(action);
  };
  const next = () => {
    setCycleIndex((index) => (index + 1) % actions.length);
  };
  const dismiss = () => {
    const until = Date.now() + NEXT_ACTION_DEFAULT_COOLDOWN_MS;
    const updated = { ...snoozes, [action.id]: until };
    setSnoozes(updated);
    saveSnoozes(updated);
    setClock(Date.now());
    setCycleIndex(0);
    pushToast(t("focus.dismissed"), "info");
  };

  return (
    <div className={`focus-coach ${collapsed ? "is-collapsed" : ""}`} data-next-action-id={action.id} data-kind={action.kind}>
      <section
        className="focus-next-action focus-card"
        aria-label={t("focus.nextAction")}
        data-kind={action.kind}
        data-action-kind={action.actionKind}
        data-priority={action.priority}
      >
        <div className="focus-next-action-main">
          <span className="focus-next-action-icon" aria-hidden="true">
            {kindIcon(action.kind)}
          </span>
          <div className="focus-next-action-text">
            <div className="focus-next-action-eyebrow">
              <span>{t("focus.nextAction")}</span>
              <span className="focus-next-action-kind" data-kind-label={action.kind}>
                {t(KIND_LABEL_KEYS[action.kind] || "focus.nextAction")}
              </span>
            </div>
            <div className="focus-next-action-title">{action.title}</div>
            {!collapsed && <div className="focus-next-action-reason">{action.reason}</div>}
            {!collapsed && action.detail && action.detail !== action.reason && (
              <div className="focus-next-action-detail">{action.detail}</div>
            )}
          </div>
        </div>
        <div className="focus-next-action-actions">
          {!collapsed && (
            <>
              <button type="button" className="btn btn-primary btn-small focus-next-action-do" onClick={doIt}>
                {t("focus.doIt")}
              </button>
              {hasAlternates && (
                <button type="button" className="btn btn-ghost btn-small focus-next-action-next" onClick={next} aria-label={t("focus.next")}>
                  {t("focus.next")}
                  <span className="focus-next-action-count" aria-hidden="true">
                    {Math.min(cycleIndex, actions.length - 1) + 1}/{actions.length}
                  </span>
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-small focus-next-action-dismiss" onClick={dismiss} aria-label={t("focus.dismiss")}>
                {t("focus.dismiss")}
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-btn focus-next-action-collapse"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? t("focus.expand") : t("focus.collapse")}
            aria-expanded={!collapsed}
            title={collapsed ? t("focus.expand") : t("focus.collapse")}
          >
            {collapsed ? <IconChevronRight size={15} /> : <IconChevronDown size={15} />}
          </button>
        </div>
      </section>
    </div>
  );
}

export interface FocusHudProps {
  always?: boolean;
  variant?: "topbar" | "settings";
}

/** Compact live HUD for the active focus/break session. */
export function FocusHud({ always = false, variant = "topbar" }: FocusHudProps) {
  const { t } = useI18n();
  const active = useApp((s) => s.focusActive);
  const pauseFocusSession = useApp((s) => s.pauseFocusSession);
  const resumeFocusSession = useApp((s) => s.resumeFocusSession);
  const finishFocusSession = useApp((s) => s.finishFocusSession);
  const setModal = useApp((s) => s.setModal);

  if (!active) {
    if (!always) return null;
    return (
      <div className="focus-hud is-idle" data-phase="idle" data-variant={variant}>
        <span className="focus-hud-idle-icon" aria-hidden="true">
          <IconTarget size={14} />
        </span>
        <span className="focus-hud-idle-label">{t("focus.session.hudIdle")}</span>
        <button type="button" className="btn btn-ghost btn-small focus-hud-open-coach" onClick={() => setModal({ kind: "focus" })}>
          {t("focus.session.open")}
        </button>
      </div>
    );
  }

  const openPanel = () => setModal({ kind: "focus" });
  return (
    <div
      className={`focus-hud phase-${active.phase} ${active.paused ? "is-paused" : ""}`}
      data-phase={active.phase}
      data-variant={variant}
      aria-label={t("focus.session.title")}
    >
      <button type="button" className="focus-hud-open" onClick={openPanel} title={t("focus.session.open")} aria-label={t("focus.session.open")}>
        <span className="focus-hud-dot" aria-hidden="true">
          {active.phase === "focus" ? <IconTarget size={13} /> : <IconCoffee size={13} />}
        </span>
        <span className="focus-hud-phase">{t(phaseLabelKey(active.phase))}</span>
        <span className="focus-hud-time" dir="ltr">
          {formatFocusTime(active.remainingMs)}
        </span>
        {active.label && <span className="focus-hud-label">{active.label}</span>}
      </button>
      <button
        type="button"
        className="icon-btn focus-hud-pause"
        onClick={() => void (active.paused ? resumeFocusSession() : pauseFocusSession())}
        aria-label={active.paused ? t("focus.session.resume") : t("focus.session.pause")}
        title={active.paused ? t("focus.session.resume") : t("focus.session.pause")}
      >
        {active.paused ? <IconPlayerPlay size={14} /> : <IconPlayerPause size={14} />}
      </button>
      <button
        type="button"
        className="icon-btn focus-hud-finish"
        onClick={() => void finishFocusSession({ completed: true })}
        aria-label={active.phase === "focus" ? t("focus.session.finish") : t("focus.session.finishBreak")}
        title={active.phase === "focus" ? t("focus.session.finish") : t("focus.session.finishBreak")}
      >
        <IconFlag size={14} />
      </button>
    </div>
  );
}

function FocusStatsRow() {
  const { t } = useI18n();
  const stats = useApp((s) => s.focusStats);
  return (
    <div className="focus-stats" aria-label={t("focus.stats.title")}>
      <div className="focus-stat" data-stat="today-sessions">
        <span className="focus-stat-value">{stats.todaySessions}</span>
        <span className="focus-stat-label">{t("focus.stats.todaySessionsLabel")}</span>
      </div>
      <div className="focus-stat" data-stat="today-minutes">
        <span className="focus-stat-value">{Math.round(stats.todayMinutes)}</span>
        <span className="focus-stat-label">{t("focus.stats.todayMinutesLabel")}</span>
      </div>
      <div className="focus-stat" data-stat="week-minutes">
        <span className="focus-stat-value">{Math.round(stats.weekMinutes)}</span>
        <span className="focus-stat-label">{t("focus.stats.weekMinutesLabel")}</span>
      </div>
      <div className="focus-stat" data-stat="streak-days">
        <span className="focus-stat-value">{stats.streakDays}</span>
        <span className="focus-stat-label">{t("focus.stats.streakLabel")}</span>
      </div>
      <div className="focus-stat" data-stat="abandoned">
        <span className="focus-stat-value">{stats.abandoned}</span>
        <span className="focus-stat-label">{t("focus.stats.abandonedLabel")}</span>
      </div>
    </div>
  );
}

function FocusHistoryList() {
  const { t } = useI18n();
  const history = useApp((s) => s.focusHistory);
  const loadFocusHistory = useApp((s) => s.loadFocusHistory);
  const clearFocusHistory = useApp((s) => s.clearFocusHistory);

  useEffect(() => {
    void loadFocusHistory();
    // Refresh when the panel mounts so a stale history store is never shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="focus-card focus-history" aria-label={t("focus.history.title")}>
      <div className="focus-history-head">
        <div className="focus-history-title-wrap">
          <IconClock size={15} aria-hidden="true" />
          <h3 className="focus-section-title">{t("focus.history.title")}</h3>
        </div>
        <div className="focus-history-actions">
          <button
            type="button"
            className="btn btn-ghost btn-small focus-history-refresh"
            onClick={() => void loadFocusHistory()}
            aria-label={t("focus.history.refresh")}
          >
            <IconRefresh size={13} /> {t("focus.history.refresh")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small focus-history-clear"
            onClick={() => void clearFocusHistory()}
            disabled={history.length === 0}
            aria-label={t("focus.history.clear")}
          >
            <IconTrash size={13} /> {t("focus.history.clear")}
          </button>
        </div>
      </div>
      {history.length === 0 ? (
        <div className="focus-history-empty">{t("focus.history.empty")}</div>
      ) : (
        <ul className="focus-history-list">
          {history.map((entry) => (
            <li
              key={entry.id}
              className={`focus-history-row is-${entry.completed ? "completed" : "abandoned"} phase-${entry.phase}`}
              data-status={entry.completed ? "completed" : "abandoned"}
              data-phase={entry.phase}
            >
              <span className="focus-history-icon" aria-hidden="true">
                {entry.phase === "focus" ? (
                  entry.completed ? (
                    <IconCircleCheck size={15} />
                  ) : (
                    <IconCircle size={15} />
                  )
                ) : (
                  <IconCoffee size={15} />
                )}
              </span>
              <span className="focus-history-label">{entry.label || t("focus.history.labelFallback")}</span>
              {entry.phase !== "focus" && <span className="focus-history-break-pill">{t("focus.history.break")}</span>}
              <span className="focus-history-time">{formatTime(entry.endedAt)}</span>
              <span className="focus-history-minutes">{formatHistoryMinutes(entry)}</span>
              <span className={`focus-history-pill is-${entry.completed ? "completed" : "abandoned"}`}>
                {entry.completed ? t("focus.history.completed") : t("focus.history.abandoned")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Focus Session panel (modal): duration presets, timer, breaks, stats, history. */
export function FocusSessionModal() {
  const { t } = useI18n();
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const active = useApp((s) => s.focusActive);
  const offer = useApp((s) => s.focusOffer);
  const startFocusSession = useApp((s) => s.startFocusSession);
  const pauseFocusSession = useApp((s) => s.pauseFocusSession);
  const resumeFocusSession = useApp((s) => s.resumeFocusSession);
  const finishFocusSession = useApp((s) => s.finishFocusSession);
  const stopFocusSession = useApp((s) => s.stopFocusSession);
  const startFocusBreak = useApp((s) => s.startFocusBreak);
  const skipFocusBreak = useApp((s) => s.skipFocusBreak);

  const payload = modal?.kind === "focus" ? modal.payload || {} : {};
  const [duration, setDuration] = useState<number>(25);
  const [label, setLabel] = useState("");
  const [starting, setStarting] = useState(false);
  const autoStartedRef = useRef(false);

  useEffect(() => {
    if (autoStartedRef.current || !payload.start || active) return;
    autoStartedRef.current = true;
    setStarting(true);
    void startFocusSession({ plannedMinutes: duration, breakMinutes: FOCUS_BREAK_MINUTES, label: label.trim() || undefined }).finally(() =>
      setStarting(false),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload.start]);

  const start = async () => {
    setStarting(true);
    try {
      await startFocusSession({
        plannedMinutes: duration,
        breakMinutes: FOCUS_BREAK_MINUTES,
        label: label.trim() || undefined,
      });
    } finally {
      setStarting(false);
    }
  };

  const elapsed = active ? active.elapsedMs : 0;
  const total = active ? active.totalMs : 1;
  const progress = active ? Math.max(0, Math.min(100, (elapsed / Math.max(1, total)) * 100)) : 0;
  const isBreak = Boolean(active && active.phase !== "focus");

  return (
    <ModalShell title={t("focus.session.title")} subtitle={t("focus.session.subtitle")} size="large" onClose={() => setModal(null)}>
      <div className="focus-panel" data-phase={active ? active.phase : offer ? "complete" : "idle"}>
        {active ? (
          <section className={`focus-card focus-active phase-${active.phase} ${active.paused ? "is-paused" : ""}`} data-phase={active.phase}>
            <div className="focus-active-head">
              <span className={`focus-phase-badge phase-${active.phase}`}>
                {active.phase === "focus" ? <IconTarget size={13} /> : <IconCoffee size={13} />}
                {t(phaseLabelKey(active.phase))}
              </span>
              {active.paused && <span className="focus-paused-pill">{t("focus.session.paused")}</span>}
              {active.label && <span className="focus-active-label">{active.label}</span>}
            </div>
            <div className="focus-timer-wrap">
              <div className="focus-timer" dir="ltr" role="timer" aria-label={t("focus.session.timerAria")} data-remaining-ms={active.remainingMs}>
                {formatFocusTime(active.remainingMs)}
              </div>
              <div
                className="focus-progress"
                role="progressbar"
                aria-label={t("focus.session.progressAria")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress)}
              >
                <div className="focus-progress-fill" style={{ width: `${progress}%` }} />
              </div>
              <div className="focus-timer-meta">
                <span>{t("focus.session.minutes", { count: Math.round(active.plannedMinutes) })}</span>
                <span>{t("focus.session.breakOption", { count: active.breakMinutes })}</span>
              </div>
            </div>
            <div className="focus-controls">
              <button
                type="button"
                className="btn btn-ghost btn-small focus-pause-btn"
                onClick={() => void (active.paused ? resumeFocusSession() : pauseFocusSession())}
              >
                {active.paused ? <IconPlayerPlay size={14} /> : <IconPlayerPause size={14} />}
                {active.paused ? t("focus.session.resume") : t("focus.session.pause")}
              </button>
              {active.phase === "focus" ? (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-small focus-finish-btn"
                    onClick={() => void finishFocusSession({ completed: true })}
                  >
                    <IconFlag size={14} /> {t("focus.session.finish")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small focus-stop-btn"
                    onClick={() => void stopFocusSession()}
                  >
                    <IconPlayerStop size={14} /> {t("focus.session.stop")}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-small focus-finish-btn"
                    onClick={() => void finishFocusSession({ completed: true })}
                  >
                    <IconFlag size={14} /> {t("focus.session.finishBreak")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small focus-skip-break-btn"
                    onClick={() => void skipFocusBreak()}
                  >
                    <IconPlayerSkipForward size={14} /> {t("focus.session.skipBreak")}
                  </button>
                </>
              )}
            </div>
          </section>
        ) : (
          <>
            {offer && offer.completed && (
              <section className="focus-card focus-break-card" data-break-minutes={offer.breakMinutes}>
                <div className="focus-break-icon" aria-hidden="true">
                  <IconCoffee size={22} />
                </div>
                <div className="focus-break-body">
                  <h3 className="focus-section-title">{t("focus.session.completeTitle")}</h3>
                  <p className="focus-break-text">
                    {offer.label ? `${offer.label} — ` : ""}
                    {t("focus.session.completeBody")}
                  </p>
                </div>
                <div className="focus-break-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-small focus-break-start"
                    onClick={() =>
                      void startFocusBreak({
                        label: offer.label,
                        breakMinutes: offer.breakMinutes,
                      })
                    }
                  >
                    <IconCoffee size={14} /> {t("focus.session.startBreak", { count: offer.breakMinutes })}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small focus-break-skip"
                    onClick={() => void skipFocusBreak()}
                  >
                    {t("focus.session.skipBreak")}
                  </button>
                </div>
              </section>
            )}
            <section className="focus-card focus-start-card">
              <h3 className="focus-section-title">{t("focus.session.start")}</h3>
              <div className="focus-start-field">
                <label className="focus-field-label" htmlFor="focus-session-label">
                  {t("focus.session.label")}
                </label>
                <input
                  id="focus-session-label"
                  className="focus-label-input"
                  type="text"
                  value={label}
                  maxLength={120}
                  placeholder={t("focus.session.labelPlaceholder")}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </div>
              <div className="focus-start-field">
                <span className="focus-field-label">{t("focus.session.duration")}</span>
                <div className="focus-duration-chips" role="group" aria-label={t("focus.session.duration")}>
                  {FOCUS_PRESETS.map((minutes) => (
                    <button
                      key={minutes}
                      type="button"
                      className={`focus-duration-chip ${duration === minutes ? "is-active" : ""}`}
                      aria-pressed={duration === minutes}
                      data-minutes={minutes}
                      onClick={() => setDuration(minutes)}
                    >
                      {t("focus.session.minutes", { count: minutes })}
                    </button>
                  ))}
                </div>
              </div>
              <div className="focus-start-actions">
                <button type="button" className="btn btn-primary focus-start-btn" onClick={() => void start()} disabled={starting}>
                  <IconPlayerPlay size={15} /> {t("focus.session.start")}
                </button>
                <span className="focus-start-hint">{t("focus.session.breakOption", { count: FOCUS_BREAK_MINUTES })}</span>
              </div>
            </section>
          </>
        )}

        <FocusStatsRow />
        <FocusHistoryList />
        <p className="focus-mode-note">{t("focus.session.focusModeNote")}</p>
      </div>
    </ModalShell>
  );
}

/** Settings → Focus & Coach Next Action controls + compact session HUD. */
export function FocusSettingsSection() {
  const { t } = useI18n();
  const uiPrefs = useApp((s) => s.uiPrefs);
  const updateUiPrefs = useApp((s) => s.updateUiPrefs);
  const setModal = useApp((s) => s.setModal);

  return (
    <div className="focus-settings">
      <div className="settings-row">
        <div>
          <div className="settings-label">{t("settings.v3.focus.nextAction")}</div>
          <div className="settings-desc">{t("settings.v3.focus.nextActionDesc")}</div>
        </div>
        <button
          type="button"
          className={`toggle ${uiPrefs.focusNextAction ? "is-on" : ""}`}
          aria-pressed={uiPrefs.focusNextAction}
          aria-label={t("settings.v3.focus.nextAction")}
          data-focus-next-action-toggle="true"
          onClick={() => void updateUiPrefs({ focusNextAction: !uiPrefs.focusNextAction })}
        >
          <span />
        </button>
      </div>
      <div className="settings-row">
        <div>
          <div className="settings-label">{t("settings.v3.focus.busySuggestions")}</div>
          <div className="settings-desc">{t("settings.v3.focus.busySuggestionsDesc")}</div>
        </div>
        <button
          type="button"
          className={`toggle ${uiPrefs.focusSuggestBusy ? "is-on" : ""}`}
          aria-pressed={uiPrefs.focusSuggestBusy}
          aria-label={t("settings.v3.focus.busySuggestions")}
          data-focus-busy-toggle="true"
          onClick={() => void updateUiPrefs({ focusSuggestBusy: !uiPrefs.focusSuggestBusy })}
        >
          <span />
        </button>
      </div>
      <div className="focus-settings-hud">
        <div className="settings-label">{t("settings.v3.focus.sessionHud")}</div>
        <FocusHud always variant="settings" />
      </div>
      <div className="settings-actions">
        <button type="button" className="btn btn-ghost btn-small focus-settings-open" onClick={() => setModal({ kind: "focus" })}>
          <IconTarget size={14} /> {t("settings.v3.focus.openCoach")}
        </button>
        <span className="settings-desc settings-inline-desc">{t("settings.v3.focus.nextActionNote")}</span>
      </div>
    </div>
  );
}
