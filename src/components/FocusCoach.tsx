import { useEffect, useRef, useState } from "react";
import {
  IconCircle,
  IconCircleCheck,
  IconClock,
  IconCoffee,
  IconFlag,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerSkipForward,
  IconPlayerStop,
  IconRefresh,
  IconTarget,
  IconTrash,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { formatTime } from "../lib/format";
import { ModalShell } from "./ModalShell";
import type { FocusHistoryEntry, FocusPhase } from "../types";

const FOCUS_PRESETS = [15, 25, 45, 60] as const;
const FOCUS_BREAK_MINUTES = 5;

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

/** Settings → Focus & Coach session controls + compact session HUD. */
export function FocusSettingsSection() {
  const { t } = useI18n();
  const setModal = useApp((s) => s.setModal);

  return (
    <div className="focus-settings">
      <div className="focus-settings-hud">
        <div className="settings-label">{t("settings.v3.focus.sessionHud")}</div>
        <FocusHud always variant="settings" />
      </div>
      <div className="settings-actions">
        <button type="button" className="btn btn-ghost btn-small focus-settings-open" onClick={() => setModal({ kind: "focus" })}>
          <IconTarget size={14} /> {t("settings.v3.focus.openCoach")}
        </button>
      </div>
    </div>
  );
}
