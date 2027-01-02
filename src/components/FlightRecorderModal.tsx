import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowLeft,
  IconArrowRight,
  IconBolt,
  IconCheck,
  IconClipboardList,
  IconCopy,
  IconCpu,
  IconFileText,
  IconGitBranch,
  IconHistory,
  IconMap,
  IconMessage2,
  IconPencil,
  IconRefresh,
  IconSitemap,
  IconTerminal2,
  IconTool,
  IconUser,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type {
  FlightEventDetailResult,
  FlightEventSummary,
  FlightTimelineResult,
} from "../types";
import { formatDateTimeFull, formatTime } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { EmptyState } from "./ui";
import { isTopDialogLayer, useDialogFocus } from "./dialog-focus";

const FLIGHT_RENDER_WINDOW = 80;

const FILTERS: Array<{ id: string; label: string }> = [
  { id: "all", label: "All" },
  { id: "messages", label: "Messages" },
  { id: "tools", label: "Tools" },
  { id: "files", label: "Files" },
  { id: "state", label: "State" },
];

function eventIcon(event: FlightEventSummary) {
  if (event.kind === "message" && event.role === "user") return <IconUser size={14} />;
  if (event.kind === "message") return <IconMessage2 size={14} />;
  if (event.kind === "tool_call" || event.kind === "tool_result") {
    if (event.toolName === "edit") return <IconPencil size={14} />;
    if (event.toolName === "write") return <IconFileText size={14} />;
    if (event.toolName === "bash") return <IconTerminal2 size={14} />;
    return <IconTool size={14} />;
  }
  if (event.kind === "checkpoint") return <IconFileText size={14} />;
  if (event.kind === "plan") return <IconMap size={14} />;
  if (event.kind === "todo") return <IconClipboardList size={14} />;
  if (event.kind === "mode") return <IconGitBranch size={14} />;
  if (event.kind === "swarm") return <IconSitemap size={14} />;
  if (event.kind === "model") return <IconCpu size={14} />;
  if (event.kind === "thinking") return <IconBolt size={14} />;
  if (event.kind === "compaction") return <IconFileText size={14} />;
  return <IconHistory size={14} />;
}

function formatFullDate(ts: number): string {
  if (!ts) return "—";
  return formatDateTimeFull(ts) || "—";
}

interface FlightEventRowProps {
  event: FlightEventSummary;
  active: boolean;
  locale: string;
  onSelect: (id: string) => void;
}

const FlightEventRow = React.memo(function FlightEventRow({ event, active, locale, onSelect }: FlightEventRowProps) {
  const timeLabel = useMemo(() => formatTime(event.timestamp), [event.timestamp, locale]);
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      className={`flight-event ${active ? "is-selected" : ""} is-${event.kind}${event.checkpointId ? " has-checkpoint" : ""}`}
      data-event-kind={event.kind}
      data-event-tool={event.toolName || ""}
      onClick={() => onSelect(event.id)}
      title={`${event.title} · ${event.timestamp}`}
    >
      <span className="flight-event-icon">{eventIcon(event)}</span>
      <span className="flight-event-main">
        <span className="flight-event-top">
          <span className="flight-event-title">{event.title}</span>
          <span className="flight-event-time">{timeLabel}</span>
        </span>
        <span className="flight-event-summary">{event.summary}</span>
        {(event.checkpointId || event.status) && (
          <span className="flight-event-badges">
            {event.checkpointId && <span className="flight-badge is-checkpoint">checkpoint</span>}
            {event.status && <span className={`flight-badge is-${event.status}`}>{event.status}</span>}
          </span>
        )}
      </span>
    </button>
  );
});

export function FlightRecorderModal() {
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const jumpToRecallResult = useApp((s) => s.jumpToRecallResult);
  const { meta: i18nMeta } = useI18n();
  const sessionPath =
    typeof modal?.payload?.sessionPath === "string" && modal.payload.sessionPath
      ? modal.payload.sessionPath
      : activeSessionPath || "";

  const [filter, setFilter] = useState("all");
  const [events, setEvents] = useState<FlightEventSummary[]>([]);
  const [meta, setMeta] = useState<FlightTimelineResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<FlightEventDetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [renderWindow, setRenderWindow] = useState(FLIGHT_RENDER_WINDOW);

  const dialogRef = useRef<HTMLDivElement>(null);
  const loadSeq = useRef(0);
  const detailSeq = useRef(0);
  const loadRef = useRef<HTMLDivElement>(null);
  const detailCache = useRef(new Map<string, FlightEventDetailResult>());
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;
  const eventsRef = useRef<FlightEventSummary[]>([]);
  eventsRef.current = events;

  const close = useCallback(() => setModal(null), [setModal]);
  const dialogLayerRef = useDialogFocus({
    containerRef: dialogRef,
    initialFocusRef: dialogRef,
  });

  const loadTimeline = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    if (!sessionPath) {
      setEvents([]);
      setMeta(null);
      setSelectedId(null);
      setLoading(false);
      return;
    }
    try {
      const all: FlightEventSummary[] = [];
      let cursor: string | number | null = null;
      let last: FlightTimelineResult | null = null;
      for (let page = 0; page < 20; page++) {
        const result = await window.piDesktop.flight.timeline({
          sessionPath,
          cursor,
          limit: 100,
          filter,
        });
        if (seq !== loadSeq.current) return;
        last = result;
        all.push(...(Array.isArray(result.events) ? result.events : []));
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      setEvents(all);
      setMeta(last);
      setSelectedId((current) => {
        if (current && all.some((event) => event.id === current)) return current;
        return all.length ? all[all.length - 1].id : null;
      });
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setEvents([]);
      setMeta(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [sessionPath, filter]);

  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline, refreshTick]);

  useEffect(() => {
    detailCache.current.clear();
  }, [sessionPath]);

  useEffect(() => {
    if (!selectedId || !sessionPath) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    const cached = detailCache.current.get(selectedId);
    if (cached) {
      setDetail(cached);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    const seq = ++detailSeq.current;
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    void window.piDesktop.flight
      .event({ sessionPath, eventId: selectedId })
      .then((result) => {
        if (seq !== detailSeq.current) return;
        if (!result) {
          setDetail(null);
          setDetailError("Event is no longer on the active branch");
          return;
        }
        detailCache.current.set(selectedId, result);
        setDetail(result);
      })
      .catch((err) => {
        if (seq !== detailSeq.current) return;
        setDetail(null);
        setDetailError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === detailSeq.current) setDetailLoading(false);
      });
  }, [selectedId, sessionPath]);

  useEffect(() => {
    setRenderWindow(FLIGHT_RENDER_WINDOW);
  }, [sessionPath, filter]);

  const selectedIndex = useMemo(
    () => (selectedId ? events.findIndex((event) => event.id === selectedId) : -1),
    [events, selectedId],
  );
  const selected = selectedIndex >= 0 ? events[selectedIndex] : null;

  const windowSize = Math.min(events.length, renderWindow);
  const maxWindowStart = Math.max(0, events.length - windowSize);
  const halfWindow = Math.floor(windowSize / 2);
  const windowStart = selectedIndex >= 0 ? Math.min(maxWindowStart, Math.max(0, selectedIndex - halfWindow)) : 0;
  const visibleEvents = events.slice(windowStart, windowStart + windowSize);

  useEffect(() => {
    if (!selectedId) return;
    const node = loadRef.current?.querySelector(".flight-event.is-selected");
    node?.scrollIntoView({ block: "nearest" });
  }, [selectedId, events, windowStart, renderWindow]);

  const selectOffset = useCallback((delta: number) => {
    const list = eventsRef.current;
    if (!list.length) return;
    const index = list.findIndex((event) => event.id === selectedRef.current);
    const next = list[Math.min(list.length - 1, Math.max(0, (index < 0 ? 0 : index) + delta))];
    if (next && next.id !== selectedRef.current) setSelectedId(next.id);
  }, []);

  const selectEvent = useCallback((id: string) => setSelectedId(id), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isTopDialogLayer(dialogLayerRef.current)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (!eventsRef.current.length) return;
      event.preventDefault();
      selectOffset(event.key === "ArrowDown" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close, selectOffset]);

  const copyDetail = async () => {
    const event = detail?.event || selected;
    if (!event) return;
    const data = detail?.detail;
    const parts = [
      `[${event.timestamp}] ${event.title}: ${event.summary}`,
      data?.text || "",
      data?.plan || "",
      data?.args ? `Args:\n${data.args}` : "",
      data?.result || "",
      data?.details ? `Details:\n${data.details}` : "",
      data?.customData ? `Data:\n${data.customData}` : "",
      data?.checkpoint ? `Checkpoint: ${data.checkpoint.id} · ${data.checkpoint.label}` : "",
    ].filter(Boolean);
    try {
      await navigator.clipboard?.writeText(parts.join("\n\n"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  const jumpToMessage = async () => {
    const event = detail?.event || selected;
    if (!event || !sessionPath) return;
    const data = detail?.detail;
    const role = event.role === "tool" ? (event.kind === "tool_result" ? "toolResult" : "toolCall") : event.role === "checkpoint" ? "assistant" : event.role;
    await jumpToRecallResult({
      sessionPath,
      entryId: event.entryId || event.id,
      role,
      text: data?.text || data?.result || data?.plan || event.summary,
      timestamp: event.timestamp,
      toolName: event.toolName || null,
      toolCallId: event.toolCallId || null,
      sessionTitle: meta?.title || "",
      sessionId: meta?.sessionId || undefined,
      cwd: meta?.cwd || null,
    });
  };

  const openInRewind = (checkpointId?: string | null) => {
    const id = checkpointId || detail?.detail?.checkpoint?.id || detail?.event?.checkpointId || selected?.checkpointId;
    if (!id) return;
    setModal({ kind: "rewind", payload: { checkpointId: id } });
  };

  const checkpoint = detail?.detail?.checkpoint || null;
  const checkpointId = checkpoint?.id || detail?.event?.checkpointId || selected?.checkpointId || null;
  const canJump = Boolean(selected && sessionPath && (selected.entryId || selected.kind === "message" || selected.kind === "tool_call" || selected.kind === "tool_result"));
  const data = detail?.detail;

  return (
    <div className="modal-overlay flight-overlay" onClick={close}>
      <div
        ref={dialogRef}
        className="modal-card modal-xlarge flight-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Flight Recorder"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <div className="modal-title">Flight Recorder</div>
            <div className="modal-subtitle">
              {meta
                ? `${meta.title || "Session"} · ${meta.total} event${meta.total === 1 ? "" : "s"} on the active branch${meta.checkpointsLinked ? ` · ${meta.checkpointsLinked} linked checkpoint${meta.checkpointsLinked === 1 ? "" : "s"}` : ""}`
                : "Read-only timeline of messages, tools, checkpoints and state"}
            </div>
          </div>
          <div className="flight-head-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label="Refresh flight timeline"
              title="Refresh timeline"
              onClick={() => setRefreshTick((value) => value + 1)}
              disabled={loading}
            >
              <IconRefresh size={16} />
            </button>
            <button type="button" className="icon-btn" onClick={close} aria-label="Close flight recorder">
              <IconX size={17} />
            </button>
          </div>
        </div>

        <div className="flight-toolbar">
          <div className="flight-filters" role="tablist" aria-label="Flight event filter">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={filter === item.id}
                className={`flight-filter ${filter === item.id ? "is-active" : ""}`}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="flight-toolbar-meta">
            {meta ? `${meta.filteredTotal} shown` : ""}
            {meta?.checkpointsLinked ? ` · ${meta.checkpointsLinked} linked to tools` : ""}
          </span>
        </div>

        <div className="flight-layout">
          <aside className="flight-timeline" aria-label="Flight timeline">
            <div className="flight-timeline-head">
              <span>Timeline</span>
              <span className="flight-count">{events.length}</span>
            </div>
            {!sessionPath ? (
              <EmptyState
                unstyled
                className="flight-empty"
                icon={<IconHistory size={22} />}
                title={
                  <>
                    <div className="flight-empty-title">No active session</div>
                    <div className="flight-empty-text">Open a chat to inspect its timeline.</div>
                  </>
                }
              />
            ) : loading && events.length === 0 ? (
              <div className="flight-empty">
                <IconHistory size={22} />
                <span>Reading session timeline…</span>
              </div>
            ) : error ? (
              <div className="flight-empty is-error">
                <IconAlertTriangle size={20} />
                <span>{error}</span>
              </div>
            ) : events.length === 0 ? (
              <EmptyState
                unstyled
                className="flight-empty"
                icon={<IconHistory size={22} />}
                title={
                  <>
                    <div className="flight-empty-title">{filter === "all" ? "No events yet" : `No ${filter} events`}</div>
                    <div className="flight-empty-text">
                      Messages, tool calls, checkpoints, plan/todo/mode changes and compaction show up here.
                    </div>
                  </>
                }
              />
            ) : (
              <>
                <div className="flight-list" role="listbox" aria-label="Flight events" ref={loadRef}>
                  {visibleEvents.map((event) => (
                    <FlightEventRow
                      key={event.id}
                      event={event}
                      active={event.id === selectedId}
                      locale={i18nMeta.locale}
                      onSelect={selectEvent}
                    />
                  ))}
                </div>
                {events.length > visibleEvents.length && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small flight-load-more"
                    onClick={() => setRenderWindow((value) => Math.min(events.length, value + FLIGHT_RENDER_WINDOW))}
                  >
                    Show more events ({events.length - visibleEvents.length} hidden)
                  </button>
                )}
              </>
            )}
          </aside>

          <section className="flight-detail" aria-label="Flight event details">
            {!selected ? (
              <EmptyState
                unstyled
                className="flight-empty flight-detail-empty"
                icon={<IconHistory size={26} />}
                title={
                  <>
                    <div className="flight-empty-title">Select an event</div>
                    <div className="flight-empty-text">
                      Inspect tool arguments and output, jump to the message in chat, or open a linked checkpoint in Rewind.
                    </div>
                  </>
                }
              />
            ) : (
              <>
                <div className="flight-detail-head">
                  <div className="flight-detail-title-row">
                    <span className="flight-detail-icon">{eventIcon(selected)}</span>
                    <div className="flight-detail-titles">
                      <div className="flight-detail-title">{selected.title}</div>
                      <div className="flight-detail-meta" title={formatFullDate(selected.ts)}>
                        {formatFullDate(selected.ts)} · {selected.kind}
                        {selected.toolName ? ` · ${selected.toolName}` : ""}
                        {selected.status ? ` · ${selected.status}` : ""}
                      </div>
                    </div>
                  </div>
                  <div className="flight-detail-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => selectOffset(-1)}
                      disabled={selectedIndex <= 0}
                      title="Previous event (↑)"
                      aria-label="Previous event"
                    >
                      <IconArrowLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => selectOffset(1)}
                      disabled={selectedIndex < 0 || selectedIndex >= events.length - 1}
                      title="Next event (↓)"
                      aria-label="Next event"
                    >
                      <IconArrowRight size={14} />
                    </button>
                    <button type="button" className="btn btn-ghost btn-small" onClick={() => void copyDetail()} title="Copy event details">
                      {copied ? <IconCheck size={14} /> : <IconCopy size={14} />} {copied ? "Copied" : "Copy"}
                    </button>
                    {canJump && (
                      <button type="button" className="btn btn-ghost btn-small flight-jump-btn" onClick={() => void jumpToMessage()} title="Jump to this message in chat">
                        <IconMessage2 size={14} /> Jump to message
                      </button>
                    )}
                    {checkpointId && (
                      <button
                        type="button"
                        className="btn btn-primary btn-small flight-rewind-btn"
                        onClick={() => openInRewind(checkpointId)}
                        title="Open this checkpoint in Rewind"
                      >
                        <IconArrowBackUp size={14} /> Open in Rewind
                      </button>
                    )}
                  </div>
                </div>

                <div className="flight-detail-summary">{detail?.event?.summary || selected.summary}</div>

                <div className="flight-detail-scroll">
                  {detailLoading ? (
                    <div className="flight-empty-inline">Loading event details…</div>
                  ) : detailError ? (
                    <div className="flight-empty-inline is-error">
                      <IconAlertTriangle size={15} /> {detailError}
                    </div>
                  ) : (
                    <>
                      {checkpoint && (
                        <div className="flight-section flight-checkpoint-section">
                          <div className="flight-section-label">
                            Checkpoint
                            <span className="flight-section-meta">
                              {checkpoint.fileCount} file{checkpoint.fileCount === 1 ? "" : "s"}
                              {checkpoint.additions > 0 ? ` · +${checkpoint.additions}` : ""}
                              {checkpoint.deletions > 0 ? ` · -${checkpoint.deletions}` : ""}
                            </span>
                          </div>
                          <div className="flight-checkpoint-card">
                            <div className="flight-checkpoint-label">{checkpoint.label}</div>
                            <div className="flight-checkpoint-meta">
                              {formatFullDate(checkpoint.createdAt)}
                              {checkpoint.restoredFromLabel ? ` · safety snapshot before restoring ${checkpoint.restoredFromLabel}` : ""}
                            </div>
                            {checkpoint.files.length > 0 && (
                              <div className="flight-checkpoint-files">
                                {checkpoint.files.slice(0, 24).map((file) => (
                                  <span key={`${file.status}:${file.path}`} className="flight-checkpoint-file">
                                    <span className="flight-file-status">{file.status}</span>
                                    {file.path}
                                  </span>
                                ))}
                                {checkpoint.files.length > 24 && <span className="flight-files-more">+{checkpoint.files.length - 24} more</span>}
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {data?.text && (
                        <div className="flight-section">
                          <div className="flight-section-label">Text</div>
                          <pre className="flight-detail-pre">{data.text}</pre>
                        </div>
                      )}
                      {data?.plan && (
                        <div className="flight-section">
                          <div className="flight-section-label">Plan</div>
                          <pre className="flight-detail-pre">{data.plan}</pre>
                        </div>
                      )}
                      {data?.todo && data.todo.length > 0 && (
                        <div className="flight-section">
                          <div className="flight-section-label">Tasks</div>
                          <div className="flight-todo-list">
                            {data.todo.map((item, idx) => (
                              <div key={`${item.id || idx}`} className={`flight-todo-item is-${item.status || "pending"}`}>
                                <span className="flight-todo-status">{item.status || "pending"}</span>
                                <span className="flight-todo-title">{item.title || item.id || "Task"}</span>
                                {item.report && <span className="flight-todo-report">{item.report}</span>}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {data?.args && (
                        <div className="flight-section">
                          <div className="flight-section-label">Arguments</div>
                          <pre className="flight-detail-pre">{data.args}</pre>
                        </div>
                      )}
                      {data?.result && (
                        <div className="flight-section">
                          <div className="flight-section-label">Output</div>
                          <pre className="flight-detail-pre">{data.result}</pre>
                        </div>
                      )}
                      {data?.details && (
                        <div className="flight-section">
                          <div className="flight-section-label">Details</div>
                          <pre className="flight-detail-pre">{data.details}</pre>
                        </div>
                      )}
                      {data?.customData && !data?.plan && (
                        <div className="flight-section">
                          <div className="flight-section-label">Data</div>
                          <pre className="flight-detail-pre">{data.customData}</pre>
                        </div>
                      )}
                      {!data?.text &&
                        !data?.plan &&
                        !data?.todo &&
                        !data?.args &&
                        !data?.result &&
                        !data?.details &&
                        !data?.customData &&
                        !checkpoint && (
                          <div className="flight-empty-inline">No additional details for this event.</div>
                        )}
                    </>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
