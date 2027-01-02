import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconClock,
  IconEdit,
  IconHistory,
  IconInfoCircle,
  IconLock,
  IconMessage,
  IconNote,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconShieldCheck,
  IconSparkles,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { HarnessSelect } from "./HarnessSelect";
import { ConfirmDialog } from "./ConfirmDialog";
import type {
  InboxKind,
  Routine,
  RoutineAction,
  RoutineHistoryEntry,
  RoutineRunStatus,
  RoutineTrigger,
} from "../types";
import { formatDateTimeFull } from "../lib/format";

type TriggerType = "interval" | "daily" | "weekly";
type ActionType = "prompt_session" | "inbox_note" | "notify";
type ConfirmKind = "enable" | "delete";

interface EditorDraft {
  id?: string;
  name: string;
  description: string;
  triggerType: TriggerType;
  intervalMinutes: string;
  time: string;
  days: number[];
  actionType: ActionType;
  sessionPath: string;
  prompt: string;
  inboxText: string;
  inboxKind: InboxKind;
  notifyTitle: string;
  notifyBody: string;
  workspace: string;
  error: string;
}

interface ConfirmState {
  kind: ConfirmKind;
  routine: Routine;
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
const INBOX_KINDS: InboxKind[] = ["note", "task", "link", "idea", "snippet"];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function blankDraft(): EditorDraft {
  return {
    name: "",
    description: "",
    triggerType: "interval",
    intervalMinutes: "60",
    time: "09:00",
    days: [1],
    actionType: "inbox_note",
    sessionPath: "",
    prompt: "",
    inboxText: "",
    inboxKind: "note",
    notifyTitle: "",
    notifyBody: "",
    workspace: "",
    error: "",
  };
}

function draftFromRoutine(routine: Routine): EditorDraft {
  const base = blankDraft();
  const draft: EditorDraft = {
    ...base,
    id: routine.id,
    name: routine.name,
    description: routine.description || "",
    workspace: routine.workspace || "",
  };
  if (routine.trigger.type === "interval") {
    draft.triggerType = "interval";
    draft.intervalMinutes = String(routine.trigger.intervalMinutes);
  } else if (routine.trigger.type === "daily") {
    draft.triggerType = "daily";
    draft.time = routine.trigger.time;
  } else {
    draft.triggerType = "weekly";
    draft.time = routine.trigger.time;
    draft.days = [...routine.trigger.days];
  }
  if (routine.action.type === "prompt_session") {
    draft.actionType = "prompt_session";
    draft.sessionPath = routine.action.sessionPath || "";
    draft.prompt = routine.action.prompt;
  } else if (routine.action.type === "inbox_note") {
    draft.actionType = "inbox_note";
    draft.inboxText = routine.action.text;
    draft.inboxKind = routine.action.kind || "note";
  } else {
    draft.actionType = "notify";
    draft.notifyTitle = routine.action.title;
    draft.notifyBody = routine.action.body;
  }
  return draft;
}

function formatDateTime(iso: string | undefined, language: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(language || undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return formatDateTimeFull(date.getTime());
  }
}

function buildTrigger(draft: EditorDraft): RoutineTrigger {
  if (draft.triggerType === "interval") {
    return { type: "interval", intervalMinutes: Number(draft.intervalMinutes.trim()) };
  }
  if (draft.triggerType === "daily") {
    return { type: "daily", time: draft.time.trim() };
  }
  return { type: "weekly", days: [...draft.days].sort((a, b) => a - b), time: draft.time.trim() };
}

function buildAction(draft: EditorDraft): RoutineAction {
  if (draft.actionType === "prompt_session") {
    const sessionPath = draft.sessionPath.trim();
    return {
      type: "prompt_session",
      ...(sessionPath ? { sessionPath } : {}),
      prompt: draft.prompt.trim(),
    };
  }
  if (draft.actionType === "inbox_note") {
    return { type: "inbox_note", text: draft.inboxText.trim(), kind: draft.inboxKind };
  }
  return { type: "notify", title: draft.notifyTitle.trim(), body: draft.notifyBody.trim() };
}

export function RoutinesSettings() {
  const { t, language } = useI18n();
  const routines = useApp((s) => s.routines);
  const routinesHistory = useApp((s) => s.routinesHistory);
  const routinesStatus = useApp((s) => s.routinesStatus);
  const sessions = useApp((s) => s.sessions);
  const loadRoutines = useApp((s) => s.loadRoutines);
  const loadRoutinesHistory = useApp((s) => s.loadRoutinesHistory);
  const saveRoutine = useApp((s) => s.saveRoutine);
  const deleteRoutine = useApp((s) => s.deleteRoutine);
  const setRoutineEnabled = useApp((s) => s.setRoutineEnabled);
  const runRoutineNow = useApp((s) => s.runRoutineNow);
  const pushToast = useApp((s) => s.pushToast);

  const [editor, setEditor] = useState<EditorDraft | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [historyRoutine, setHistoryRoutine] = useState("all");
  const [historyStatus, setHistoryStatus] = useState<"all" | RoutineRunStatus>("all");
  const [historyLoading, setHistoryLoading] = useState(false);
  const editorNameRef = useRef<HTMLInputElement | null>(null);
  const listSectionRef = useRef<HTMLElement | null>(null);
  const confirmReturnRef = useRef<HTMLElement | null>(null);
  const focusAfterBusyRef = useRef<{ opener: HTMLElement | null } | null>(null);

  const captureConfirmReturnFocus = () => {
    const active = document.activeElement;
    confirmReturnRef.current =
      active instanceof HTMLElement && active !== document.body && active !== document.documentElement ? active : null;
  };

  useEffect(() => {
    if (busyId !== null) return;
    const pending = focusAfterBusyRef.current;
    if (!pending) return;
    focusAfterBusyRef.current = null;
    confirmReturnRef.current = null;
    const opener = pending.opener;
    let disabled = false;
    if (opener) {
      try {
        disabled = opener.matches(":disabled");
      } catch {
        disabled = false;
      }
    }
    if (opener && opener.isConnected && !disabled) {
      opener.focus({ preventScroll: true });
      if (document.activeElement === opener) return;
    }
    const fallback = listSectionRef.current;
    if (fallback && fallback.isConnected) fallback.focus({ preventScroll: true });
  }, [busyId]);

  const historyQuery = useMemo(() => {
    const query: { routineId?: string; status?: RoutineRunStatus | "all"; limit: number } = { limit: 100 };
    if (historyRoutine !== "all") query.routineId = historyRoutine;
    if (historyStatus !== "all") query.status = historyStatus;
    return query;
  }, [historyRoutine, historyStatus]);

  const refreshHistory = useCallback(
    async (query?: typeof historyQuery) => {
      setHistoryLoading(true);
      try {
        await loadRoutinesHistory(query || historyQuery);
      } finally {
        setHistoryLoading(false);
      }
    },
    [historyQuery, loadRoutinesHistory],
  );

  useEffect(() => {
    void refreshHistory({ limit: 100 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const editorKey = editor ? editor.id || "new" : null;

  useEffect(() => {
    if (!editorKey) return;
    const timer = window.setTimeout(() => editorNameRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [editorKey]);

  const triggerText = useCallback(
    (trigger: RoutineTrigger): string => {
      if (trigger.type === "interval") return t("routines.triggerEvery", { minutes: trigger.intervalMinutes });
      if (trigger.type === "daily") return t("routines.triggerDaily", { time: trigger.time });
      const days = trigger.days.map((day) => t(`routines.weekday.${day}` as any)).join(", ");
      return t("routines.triggerWeekly", { days, time: trigger.time });
    },
    [t],
  );

  const actionText = useCallback((action: RoutineAction): string => t(`routines.action.${action.type}` as any), [t]);

  const statusLabel = useCallback(
    (status: RoutineRunStatus | undefined): string => {
      if (status === "ok") return t("routines.lastStatus.ok");
      if (status === "error") return t("routines.lastStatus.error");
      if (status === "skipped") return t("routines.lastStatus.skipped");
      return "";
    },
    [t],
  );

  const validateDraft = useCallback(
    (draft: EditorDraft): string | null => {
      const name = draft.name.trim();
      if (!name || name.length > 80) return t("routines.errName");
      if (draft.description.trim().length > 240) return t("routines.errDescription");
      if (draft.triggerType === "interval") {
        const minutes = Number(draft.intervalMinutes.trim());
        if (!/^\d+$/.test(draft.intervalMinutes.trim()) || !Number.isInteger(minutes) || minutes < 5 || minutes > 10080) {
          return t("routines.errInterval");
        }
      } else {
        if (!TIME_RE.test(draft.time.trim())) return t("routines.errTime");
        if (draft.triggerType === "weekly" && draft.days.length === 0) return t("routines.errDays");
      }
      if (draft.actionType === "prompt_session") {
        const prompt = draft.prompt.trim();
        if (!prompt || prompt.length > 8000) return t("routines.errPrompt");
      } else if (draft.actionType === "inbox_note") {
        const text = draft.inboxText.trim();
        if (!text || text.length > 4000) return t("routines.errInboxText");
      } else {
        const title = draft.notifyTitle.trim();
        const body = draft.notifyBody.trim();
        if (!title || title.length > 120) return t("routines.errNotifyTitle");
        if (!body || body.length > 1000) return t("routines.errNotifyBody");
      }
      const workspace = draft.workspace.trim();
      if (workspace) {
        if (!/^(\/|[A-Za-z]:[\\/])/.test(workspace) || workspace.includes("\0") || workspace.split(/[\\/]+/).includes("..")) {
          return t("routines.errWorkspace");
        }
      }
      return null;
    },
    [t],
  );

  const openCreate = () => {
    setEditor(blankDraft());
  };

  const openEdit = (routine: Routine) => {
    setEditor(draftFromRoutine(routine));
  };

  const handleSave = async () => {
    if (!editor) return;
    const validation = validateDraft(editor);
    if (validation) {
      setEditor({ ...editor, error: validation });
      return;
    }
    setEditor({ ...editor, error: "" });
    const action = buildAction(editor);
    const trigger = buildTrigger(editor);
    const description = editor.description.trim();
    const workspace = editor.workspace.trim();
    const editingId = editor.id;
    const result = await saveRoutine({
      ...(editingId ? { id: editingId } : {}),
      name: editor.name.trim(),
      description,
      trigger,
      action,
      workspace,
    });
    if (!result) {
      const error = useApp.getState().routinesStatus.error || t("routines.errSave");
      setEditor((current) => (current ? { ...current, error } : current));
      return;
    }
    setEditor(null);
    pushToast(editingId ? t("routines.updated") : t("routines.created"), "info");
  };

  const handleToggle = async (routine: Routine) => {
    if (busyId) return;
    if (routine.enabled) {
      setBusyId(routine.id);
      const result = await setRoutineEnabled(routine.id, false);
      setBusyId(null);
      if (result) pushToast(t("routines.disabledToast", { name: routine.name }), "info");
      return;
    }
    captureConfirmReturnFocus();
    setConfirm({ kind: "enable", routine });
  };

  const handleAcceptConfirm = async () => {
    const pending = confirm;
    if (!pending) return;
    focusAfterBusyRef.current = { opener: confirmReturnRef.current };
    setConfirm(null);
    setBusyId(pending.routine.id);
    try {
      if (pending.kind === "enable") {
        const result = await setRoutineEnabled(pending.routine.id, true, true);
        if (result) pushToast(t("routines.enabledToast", { name: pending.routine.name }), "info");
        return;
      }
      const removed = await deleteRoutine(pending.routine.id);
      if (removed) pushToast(t("routines.deletedToast", { name: pending.routine.name }), "info");
    } finally {
      setBusyId(null);
    }
  };

  const handleRun = async (routine: Routine) => {
    if (busyId) return;
    setBusyId(routine.id);
    await runRoutineNow(routine.id);
    await refreshHistory(historyQuery);
    setBusyId(null);
  };

  const toggleDay = (day: number) => {
    setEditor((current) => {
      if (!current) return current;
      const has = current.days.includes(day);
      const days = has ? current.days.filter((value) => value !== day) : [...current.days, day];
      return { ...current, days: days.sort((a, b) => a - b), error: "" };
    });
  };

  const sessionOptions = useMemo(() => {
    const options = [{ value: "", label: t("routines.sessionAuto") }];
    for (const session of sessions.slice(0, 60)) {
      const title = session.title || session.name || session.path.split("/").pop() || session.id;
      options.push({ value: session.path, label: `${title} — ${session.cwd || session.path}` });
    }
    return options;
  }, [sessions, t]);

  const triggerOptions = useMemo(
    () => [
      { value: "interval", label: t("routines.trigger.interval") },
      { value: "daily", label: t("routines.trigger.daily") },
      { value: "weekly", label: t("routines.trigger.weekly") },
    ],
    [t],
  );

  const actionOptions = useMemo(
    () => [
      { value: "prompt_session", label: t("routines.action.prompt_session") },
      { value: "inbox_note", label: t("routines.action.inbox_note") },
      { value: "notify", label: t("routines.action.notify") },
    ],
    [t],
  );

  const inboxKindOptions = useMemo(
    () => INBOX_KINDS.map((kind) => ({ value: kind, label: kind })),
    [],
  );

  const routineFilterOptions = useMemo(
    () => [
      { value: "all", label: t("routines.historyAllRoutines") },
      ...routines.map((routine) => ({ value: routine.id, label: routine.name })),
    ],
    [routines, t],
  );

  const statusFilterOptions = useMemo(
    () => [
      { value: "all", label: t("routines.historyStatusAll") },
      { value: "ok", label: t("routines.historyStatus.ok") },
      { value: "error", label: t("routines.historyStatus.error") },
      { value: "skipped", label: t("routines.historyStatus.skipped") },
    ],
    [t],
  );

  const enabledCount = routines.filter((routine) => routine.enabled).length;

  return (
    <div className="routines-settings">
      <section ref={listSectionRef} className="settings-section routines-section" data-settings-section="list" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.routines.list")}</div>
          <div className="settings-section-subtitle">{t("settings.v3.sectionDesc.routines.list")}</div>
        </div>

        <div className="routines-hero" role="note">
          <div className="routines-hero-head">
            <span className="routines-hero-icon" aria-hidden="true">
              <IconShieldCheck size={18} />
            </span>
            <div className="routines-hero-copy">
              <div className="routines-hero-title">{t("routines.heroTitle")}</div>
              <div className="routines-hero-desc">{t("routines.heroDesc")}</div>
            </div>
            <span className={`routines-scheduler-pill ${routinesStatus.schedulerRunning ? "is-running" : "is-stopped"}`}>
              <IconClock size={12} aria-hidden="true" />
              {routinesStatus.schedulerRunning ? t("routines.schedulerRunning") : t("routines.schedulerStopped")}
            </span>
          </div>
          <ul className="routines-hero-facts">
            <li className="routines-hero-fact">
              <IconLock size={12} aria-hidden="true" /> {t("routines.heroLocal")}
            </li>
            <li className="routines-hero-fact">
              <IconInfoCircle size={12} aria-hidden="true" /> {t("routines.heroDisabled")}
            </li>
            <li className="routines-hero-fact">
              <IconSparkles size={12} aria-hidden="true" /> {t("routines.heroActions")}
            </li>
            <li className="routines-hero-fact">
              <IconShieldCheck size={12} aria-hidden="true" /> {t("routines.heroPermissions")}
            </li>
            <li className="routines-hero-fact">
              <IconAlertTriangle size={12} aria-hidden="true" /> {t("routines.heroConfirm")}
            </li>
            <li className="routines-hero-fact">
              <IconHistory size={12} aria-hidden="true" /> {t("routines.heroHistory")}
            </li>
          </ul>
        </div>

        <div className="routines-list-head">
          <div className="routines-list-summary">
            <span className="routines-count-pill">{t("routines.count", { count: routines.length, enabled: enabledCount })}</span>
            <span className="routines-max-pill">{t("routines.max", { count: routinesStatus.maxRoutines })}</span>
          </div>
          <div className="routines-list-actions">
            <button type="button" className="btn btn-ghost btn-small routines-refresh" onClick={() => void loadRoutines()}>
              <IconRefresh size={13} /> {t("routines.refresh")}
            </button>
            <button type="button" className="btn btn-primary btn-small routines-create" onClick={openCreate}>
              <IconPlus size={14} /> {t("routines.create")}
            </button>
          </div>
        </div>

        {routinesStatus.error ? (
          <div className="routines-error" role="alert">
            <IconAlertTriangle size={14} aria-hidden="true" />
            <span>{routinesStatus.error}</span>
          </div>
        ) : null}

        {editor ? (
          <div className="routine-editor" role="form" aria-label={editor.id ? t("routines.editorEdit") : t("routines.editorNew")}>
            <div className="routine-editor-head">
              <div className="routine-editor-title">{editor.id ? t("routines.editorEdit") : t("routines.editorNew")}</div>
              <button
                type="button"
                className="icon-button routine-editor-close"
                aria-label={t("routines.close")}
                onClick={() => setEditor(null)}
              >
                <IconX size={14} />
              </button>
            </div>

            <div className="routine-editor-grid">
              <label className="routine-field">
                <span className="routine-label">{t("routines.name")}</span>
                <input
                  ref={editorNameRef}
                  type="text"
                  className="routine-input routine-name-input"
                  value={editor.name}
                  placeholder={t("routines.namePlaceholder")}
                  maxLength={120}
                  onChange={(event) => setEditor({ ...editor, name: event.target.value, error: "" })}
                />
              </label>
              <label className="routine-field">
                <span className="routine-label">{t("routines.description")}</span>
                <input
                  type="text"
                  className="routine-input routine-description-input"
                  value={editor.description}
                  placeholder={t("routines.descriptionPlaceholder")}
                  maxLength={300}
                  onChange={(event) => setEditor({ ...editor, description: event.target.value, error: "" })}
                />
              </label>
              <div className="routine-field">
                <span className="routine-label">{t("routines.triggerType")}</span>
                <HarnessSelect
                  value={editor.triggerType}
                  options={triggerOptions}
                  onChange={(value) => setEditor({ ...editor, triggerType: value as TriggerType, error: "" })}
                  ariaLabel={t("routines.triggerType")}
                  className="routine-select routine-trigger-type"
                  data-routine-select="trigger-type"
                />
              </div>
              {editor.triggerType === "interval" ? (
                <label className="routine-field">
                  <span className="routine-label">{t("routines.intervalMinutes")}</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    dir="ltr"
                    className="routine-input routine-interval-input"
                    value={editor.intervalMinutes}
                    placeholder={t("routines.intervalPlaceholder")}
                    onChange={(event) => setEditor({ ...editor, intervalMinutes: event.target.value, error: "" })}
                  />
                </label>
              ) : (
                <label className="routine-field">
                  <span className="routine-label">{t("routines.time")}</span>
                  <input
                    type="text"
                    dir="ltr"
                    className="routine-input routine-time-input"
                    value={editor.time}
                    placeholder={t("routines.timePlaceholder")}
                    onChange={(event) => setEditor({ ...editor, time: event.target.value, error: "" })}
                  />
                </label>
              )}
              {editor.triggerType === "weekly" ? (
                <div className="routine-field routine-field-wide">
                  <span className="routine-label">{t("routines.days")}</span>
                  <div className="routine-day-chips" role="group" aria-label={t("routines.days")}>
                    {WEEKDAYS.map((day) => {
                      const active = editor.days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          className={`routine-day-chip ${active ? "is-active" : ""}`}
                          data-day={day}
                          aria-pressed={active}
                          onClick={() => toggleDay(day)}
                        >
                          {t(`routines.weekday.${day}` as any)}
                        </button>
                      );
                    })}
                  </div>
                  <span className="routine-hint">{t("routines.daysHint")}</span>
                </div>
              ) : null}

              <div className="routine-field">
                <span className="routine-label">{t("routines.actionType")}</span>
                <HarnessSelect
                  value={editor.actionType}
                  options={actionOptions}
                  onChange={(value) => setEditor({ ...editor, actionType: value as ActionType, error: "" })}
                  ariaLabel={t("routines.actionType")}
                  className="routine-select routine-action-type"
                  data-routine-select="action-type"
                />
              </div>

              {editor.actionType === "prompt_session" ? (
                <>
                  <div className="routine-field">
                    <span className="routine-label">{t("routines.session")}</span>
                    <HarnessSelect
                      value={editor.sessionPath}
                      options={sessionOptions}
                      onChange={(value) => setEditor({ ...editor, sessionPath: value, error: "" })}
                      ariaLabel={t("routines.session")}
                      className="routine-select routine-session-select"
                      data-routine-select="session"
                    />
                    <input
                      type="text"
                      dir="ltr"
                      className="routine-input routine-session-input"
                      value={editor.sessionPath}
                      placeholder={t("routines.sessionPathPlaceholder")}
                      aria-label={t("routines.sessionPath")}
                      onChange={(event) => setEditor({ ...editor, sessionPath: event.target.value, error: "" })}
                    />
                    <span className="routine-hint">{t("routines.action.prompt_sessionHint")}</span>
                  </div>
                  <label className="routine-field routine-field-wide">
                    <span className="routine-label">{t("routines.prompt")}</span>
                    <textarea
                      className="routine-textarea routine-prompt-input"
                      value={editor.prompt}
                      placeholder={t("routines.promptPlaceholder")}
                      rows={4}
                      maxLength={9000}
                      onChange={(event) => setEditor({ ...editor, prompt: event.target.value, error: "" })}
                    />
                  </label>
                </>
              ) : null}

              {editor.actionType === "inbox_note" ? (
                <>
                  <label className="routine-field routine-field-wide">
                    <span className="routine-label">{t("routines.inboxText")}</span>
                    <textarea
                      className="routine-textarea routine-inbox-text-input"
                      value={editor.inboxText}
                      placeholder={t("routines.inboxTextPlaceholder")}
                      rows={3}
                      maxLength={5000}
                      onChange={(event) => setEditor({ ...editor, inboxText: event.target.value, error: "" })}
                    />
                  </label>
                  <div className="routine-field">
                    <span className="routine-label">{t("routines.inboxKind")}</span>
                    <HarnessSelect
                      value={editor.inboxKind}
                      options={inboxKindOptions}
                      onChange={(value) => setEditor({ ...editor, inboxKind: value as InboxKind, error: "" })}
                      ariaLabel={t("routines.inboxKind")}
                      className="routine-select routine-inbox-kind"
                      data-routine-select="inbox-kind"
                    />
                  </div>
                </>
              ) : null}

              {editor.actionType === "notify" ? (
                <>
                  <label className="routine-field">
                    <span className="routine-label">{t("routines.notifyTitle")}</span>
                    <input
                      type="text"
                      className="routine-input routine-notify-title-input"
                      value={editor.notifyTitle}
                      placeholder={t("routines.notifyTitlePlaceholder")}
                      maxLength={200}
                      onChange={(event) => setEditor({ ...editor, notifyTitle: event.target.value, error: "" })}
                    />
                  </label>
                  <label className="routine-field routine-field-wide">
                    <span className="routine-label">{t("routines.notifyBody")}</span>
                    <textarea
                      className="routine-textarea routine-notify-body-input"
                      value={editor.notifyBody}
                      placeholder={t("routines.notifyBodyPlaceholder")}
                      rows={2}
                      maxLength={1500}
                      onChange={(event) => setEditor({ ...editor, notifyBody: event.target.value, error: "" })}
                    />
                  </label>
                </>
              ) : null}

              <label className="routine-field routine-field-wide">
                <span className="routine-label">{t("routines.workspace")}</span>
                <input
                  type="text"
                  dir="ltr"
                  className="routine-input routine-workspace-input"
                  value={editor.workspace}
                  placeholder={t("routines.workspacePlaceholder")}
                  onChange={(event) => setEditor({ ...editor, workspace: event.target.value, error: "" })}
                />
              </label>
            </div>

            {editor.error ? (
              <div className="routine-editor-error" role="alert">
                <IconAlertTriangle size={14} aria-hidden="true" />
                <span>{editor.error}</span>
              </div>
            ) : null}

            <div className="routine-editor-actions">
              <button type="button" className="btn btn-ghost btn-small routine-editor-cancel" onClick={() => setEditor(null)}>
                {t("routines.cancel")}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-small routine-save"
                disabled={editor === null}
                onClick={() => void handleSave()}
              >
                <IconCheck size={14} /> {t("routines.save")}
              </button>
            </div>
          </div>
        ) : null}

        {routines.length === 0 && !routinesStatus.loading ? (
          <div className="routines-empty">
            <span className="routines-empty-icon" aria-hidden="true">
              <IconClock size={22} />
            </span>
            <div className="routines-empty-title">{t("routines.empty")}</div>
            <div className="routines-empty-hint">{t("routines.emptyHint")}</div>
            <button type="button" className="btn btn-primary btn-small routines-empty-create" onClick={openCreate}>
              <IconPlus size={14} /> {t("routines.create")}
            </button>
          </div>
        ) : (
          <div className="routines-list" aria-live="polite">
            {routines.map((routine) => {
              const busy = busyId === routine.id;
              return (
                <article
                  key={routine.id}
                  className={`routine-card ${routine.enabled ? "is-enabled" : "is-disabled"}`}
                  data-routine-id={routine.id}
                  data-enabled={routine.enabled ? "true" : "false"}
                >
                  <div className="routine-card-head">
                    <div className="routine-card-title-wrap">
                      <h3 className="routine-card-name">{routine.name}</h3>
                      <span className={`routine-status-pill ${routine.enabled ? "is-enabled" : "is-disabled"}`} data-enabled={routine.enabled ? "true" : "false"}>
                        {routine.enabled ? t("routines.enabled") : t("routines.disabled")}
                      </span>
                      <span className={`routine-action-pill routine-action-${routine.action.type}`} data-action-type={routine.action.type}>
                        {routine.action.type === "prompt_session" ? (
                          <IconMessage size={12} aria-hidden="true" />
                        ) : routine.action.type === "inbox_note" ? (
                          <IconNote size={12} aria-hidden="true" />
                        ) : (
                          <IconSparkles size={12} aria-hidden="true" />
                        )}
                        {actionText(routine.action)}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={routine.enabled}
                      aria-label={t("routines.toggleAria", { name: routine.name })}
                      className={`routine-toggle ${routine.enabled ? "is-on" : "is-off"}`}
                      data-enabled={routine.enabled ? "true" : "false"}
                      disabled={busy || busyId !== null}
                      onClick={() => void handleToggle(routine)}
                    >
                      <span className="routine-toggle-track">
                        <span className="routine-toggle-thumb" />
                      </span>
                      <span className="routine-toggle-label">{routine.enabled ? t("routines.enabled") : t("routines.disabled")}</span>
                    </button>
                  </div>

                  {routine.description ? <p className="routine-card-desc">{routine.description}</p> : null}

                  <div className="routine-card-meta">
                    <div className="routine-meta-row">
                      <span className="routine-meta-label">{t("routines.trigger")}</span>
                      <span className="routine-trigger-summary">{triggerText(routine.trigger)}</span>
                    </div>
                    <div className="routine-meta-row">
                      <span className="routine-meta-label">{t("routines.nextRunLabel")}</span>
                      <span className="routine-next-run">
                        {routine.enabled && routine.nextRunAt
                          ? t("routines.nextRun", { time: formatDateTime(routine.nextRunAt, language) })
                          : t("routines.noNextRun")}
                      </span>
                    </div>
                    {routine.workspace ? (
                      <div className="routine-meta-row">
                        <span className="routine-meta-label">{t("routines.workspaceShort")}</span>
                        <span className="routine-workspace-path" dir="ltr">
                          {routine.workspace}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  <div className="routine-card-last">
                    {routine.lastRunAt ? (
                      <>
                        <span className={`routine-last-status is-${routine.lastRunStatus || "ok"}`}>
                          {statusLabel(routine.lastRunStatus)}
                        </span>
                        <span className="routine-last-time">
                          {t("routines.lastRun", { time: formatDateTime(routine.lastRunAt, language) })}
                        </span>
                        {routine.lastError ? (
                          <span className="routine-last-error" role="status">
                            {routine.lastError}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="routine-never-run">{t("routines.neverRun")}</span>
                    )}
                  </div>

                  <div className="routine-card-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-small routine-run"
                      disabled={busy || busyId !== null}
                      onClick={() => void handleRun(routine)}
                    >
                      <IconPlayerPlay size={13} /> {busy ? t("routines.running") : t("routines.runNow")}
                    </button>
                    <button type="button" className="btn btn-ghost btn-small routine-edit" onClick={() => openEdit(routine)}>
                      <IconEdit size={13} /> {t("routines.edit")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small routine-delete"
                      disabled={busy || busyId !== null}
                      onClick={() => {
                        captureConfirmReturnFocus();
                        setConfirm({ kind: "delete", routine });
                      }}
                    >
                      <IconTrash size={13} /> {t("routines.delete")}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="settings-section routines-section" data-settings-section="triggers" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.routines.triggers")}</div>
          <div className="settings-section-subtitle">{t("routines.guideTitle")}</div>
        </div>
        <p className="routines-guide-desc">{t("routines.guideDesc")}</p>
        <div className="routines-guide-grid">
          <div className="routine-trigger-card" data-trigger-type="interval">
            <div className="routine-trigger-card-title">{t("routines.guideIntervalTitle")}</div>
            <div className="routine-trigger-card-desc">{t("routines.guideIntervalDesc")}</div>
          </div>
          <div className="routine-trigger-card" data-trigger-type="daily">
            <div className="routine-trigger-card-title">{t("routines.guideDailyTitle")}</div>
            <div className="routine-trigger-card-desc">{t("routines.guideDailyDesc")}</div>
          </div>
          <div className="routine-trigger-card" data-trigger-type="weekly">
            <div className="routine-trigger-card-title">{t("routines.guideWeeklyTitle")}</div>
            <div className="routine-trigger-card-desc">{t("routines.guideWeeklyDesc")}</div>
          </div>
        </div>
        <div className="routine-warning" role="note">
          <IconShieldCheck size={15} aria-hidden="true" />
          <div>
            <strong>{t("routines.guideSafetyTitle")}</strong>
            <span>{t("routines.guideSafetyDesc")}</span>
          </div>
        </div>
      </section>

      <section className="settings-section routines-section" data-settings-section="run-history" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.routines.run-history")}</div>
          <div className="settings-section-subtitle">
            {t("routines.historyDesc", { count: 500 })}
          </div>
        </div>
        <div className="routines-history-toolbar">
          <div className="routines-history-filters">
            <HarnessSelect
              value={historyRoutine}
              options={routineFilterOptions}
              onChange={(value) => {
                setHistoryRoutine(value);
                const query: typeof historyQuery = { limit: 100 };
                if (value !== "all") query.routineId = value;
                if (historyStatus !== "all") query.status = historyStatus;
                void refreshHistory(query);
              }}
              ariaLabel={t("routines.historyFilterRoutine")}
              className="routine-select routine-history-routine-filter"
              data-routine-select="history-routine"
            />
            <HarnessSelect
              value={historyStatus}
              options={statusFilterOptions}
              onChange={(value) => {
                setHistoryStatus(value as "all" | RoutineRunStatus);
                const query: typeof historyQuery = { limit: 100 };
                if (historyRoutine !== "all") query.routineId = historyRoutine;
                if (value !== "all") query.status = value as RoutineRunStatus;
                void refreshHistory(query);
              }}
              ariaLabel={t("routines.historyFilterStatus")}
              className="routine-select routine-history-status-filter"
              data-routine-select="history-status"
            />
          </div>
          <div className="routines-history-actions">
            <span className="routines-history-count">{t("routines.historyCount", { count: routinesHistory.length })}</span>
            <button
              type="button"
              className="btn btn-ghost btn-small routine-history-refresh"
              disabled={historyLoading}
              onClick={() => void refreshHistory()}
            >
              <IconRefresh size={13} /> {t("routines.historyRefresh")}
            </button>
          </div>
        </div>

        {routinesHistory.length === 0 ? (
          <div className="routines-history-empty">
            <IconHistory size={20} aria-hidden="true" />
            <div className="routines-history-empty-title">
              {historyRoutine === "all" && historyStatus === "all" ? t("routines.historyEmpty") : t("routines.historyNoMatch")}
            </div>
            <div className="routines-history-empty-hint">{t("routines.historyEmptyHint")}</div>
          </div>
        ) : (
          <div className="routine-history-list" aria-live="polite">
            {routinesHistory.map((entry: RoutineHistoryEntry) => (
              <div
                key={entry.id}
                className={`routine-history-row is-${entry.status}`}
                data-status={entry.status}
                data-routine-id={entry.routineId}
                data-action-type={entry.meta?.actionType || ""}
              >
                <span className={`routine-history-status is-${entry.status}`}>{statusLabel(entry.status)}</span>
                <div className="routine-history-main">
                  <span className="routine-history-name">{entry.routineName}</span>
                  <span className="routine-history-action">
                    {t(`routines.action.${entry.meta?.actionType || "notify"}` as any)}
                  </span>
                  {typeof entry.meta?.chars === "number" ? (
                    <span className="routine-history-chars">{t("routines.historyMeta", { chars: entry.meta.chars })}</span>
                  ) : null}
                  {entry.errorCode ? (
                    <span className="routine-history-error-code" dir="ltr">
                      {t("routines.historyErrorCode", { code: entry.errorCode })}
                    </span>
                  ) : null}
                </div>
                <span className="routine-history-time" dir="ltr">
                  {formatDateTime(entry.startedAt, language)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Shared ConfirmDialog renders role="alertdialog", aria-modal, focus trap and Cancel-first focus. */}
      {confirm ? (
        <ConfirmDialog
          title={confirm.kind === "enable" ? t("routines.confirmEnableTitle") : t("routines.confirmDeleteTitle")}
          message={
            confirm.kind === "enable"
              ? t("routines.confirmEnableBody", {
                  name: confirm.routine.name,
                  schedule: triggerText(confirm.routine.trigger),
                  action: actionText(confirm.routine.action),
                })
              : t("routines.confirmDeleteBody", { name: confirm.routine.name })
          }
          confirmLabel={confirm.kind === "enable" ? t("routines.confirmEnableAction") : t("routines.confirmDeleteAction")}
          cancelLabel={t("routines.cancel")}
          danger={confirm.kind === "delete"}
          returnFocusTo={confirmReturnRef.current}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void handleAcceptConfirm()}
          dialogClassName="routine-confirm-dialog"
          overlayClassName="routine-confirm-overlay"
          titleClassName="routine-confirm-title"
          messageClassName="routine-confirm-body"
          actionsClassName="routine-confirm-actions"
          cancelClassName="routine-confirm-cancel"
          confirmClassName="routine-confirm-accept"
          data-confirm-kind={confirm.kind}
        >
          <div className="routine-warning routine-confirm-warning" role="note">
            <IconAlertTriangle size={14} aria-hidden="true" />
            <span>{confirm.kind === "enable" ? t("routines.confirmEnableNote") : t("routines.confirmDeleteNote")}</span>
          </div>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
