import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconActivity,
  IconAlertTriangle,
  IconArrowBackUp,
  IconChevronLeft,
  IconChevronRight,
  IconClockPlus,
  IconPlayerStop,
  IconRefresh,
  IconSend,
  IconTerminal2,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { buildOfficeScene, OFFICE_ZONE_LABELS, type OfficeAgentPlacement } from "../lib/office";
import { activeSwarmAgents, mergeSwarmEvents, swarmEventSummary, swarmEventsForAgent } from "../lib/swarm-events";
import type { SwarmAgentState, SwarmGroupState, SwarmTimelineEvent, SwarmTranscriptEvent } from "../types";
import { NookFigure } from "./NookFigure";
import { Spinner } from "./Spinner";

type DrawerTab = "brief" | "chat" | "report" | "events";

interface NookOfficeProps {
  groups: SwarmGroupState[];
  initialGroupId?: string;
  initialAgentId?: string;
  onOpenList?: (groupId: string, agentId: string) => void;
}

function prefersReducedMotion(): boolean {
  try {
    if (document.documentElement.dataset.reducedMotion === "true") return true;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function formatClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

function statusLabel(agent: SwarmAgentState): string {
  if (agent.awaitingDecision) return "Needs decision";
  if (agent.status === "running") return "Running";
  if (agent.status === "queued") return "Queued";
  if (agent.status === "completed") return "Completed";
  if (agent.status === "recalled") return "Recalled (partial)";
  if (agent.status === "cancelled") return "Cancelled";
  if (agent.status === "failed") return "Failed";
  if (agent.status === "aborted") return "Aborted";
  if (agent.status === "skipped") return "Skipped";
  return agent.status;
}

function transcriptKindLabel(kind: SwarmTranscriptEvent["kind"]): string {
  switch (kind) {
    case "user":
      return "Brief";
    case "assistant":
      return "Assistant";
    case "thinking":
      return "Thinking";
    case "tool_call":
      return "Tool call";
    case "tool_result":
      return "Tool result";
    case "error":
      return "Error";
    default:
      return "Meta";
  }
}

function TranscriptEntry({ event }: { event: SwarmTranscriptEvent }) {
  const body =
    event.kind === "tool_call"
      ? `${event.toolName || "tool"}${event.toolCallId ? ` · ${event.toolCallId}` : ""}\n${event.args || ""}`
      : event.kind === "tool_result"
        ? `${event.toolName ? `${event.toolName}${event.isError ? " · error" : ""}\n` : ""}${event.output || ""}`
        : event.text || "";
  return (
    <div className={`office-chat-entry kind-${event.kind} ${event.isError ? "is-error" : ""}`}>
      <div className="office-chat-entry-head">
        <span className="office-chat-kind">{transcriptKindLabel(event.kind)}</span>
        {event.model && <span className="office-chat-model">{event.model}</span>}
        {event.stopReason && <span className="office-chat-stop">{event.stopReason}</span>}
        <span className="office-chat-time">{formatClock(event.timestamp)}</span>
      </div>
      {body ? <pre className="office-chat-body">{body}</pre> : null}
    </div>
  );
}

export function NookOffice({ groups, initialGroupId, initialAgentId, onOpenList }: NookOfficeProps) {
  const swarmEvents = useApp((s) => s.swarmEvents);
  const extendSwarmAgent = useApp((s) => s.extendSwarmAgent);
  const recallSwarmAgent = useApp((s) => s.recallSwarmAgent);
  const steerSwarmAgent = useApp((s) => s.steerSwarmAgent);
  const cancelSwarmAgent = useApp((s) => s.cancelSwarmAgent);
  const hydrateSwarmGroup = useApp((s) => s.hydrateSwarmGroup);
  const loadSwarmEvents = useApp((s) => s.loadSwarmEvents);
  const scene = useMemo(() => buildOfficeScene(groups), [groups]);
  const [selected, setSelected] = useState<{ groupId: string; agentId: string } | null>(() =>
    initialGroupId && initialAgentId ? { groupId: initialGroupId, agentId: initialAgentId } : null,
  );
  const [tab, setTab] = useState<DrawerTab>("brief");
  const [steerOpen, setSteerOpen] = useState(false);
  const [steerText, setSteerText] = useState("");
  const [transcript, setTranscript] = useState<SwarmTranscriptEvent[] | null>(null);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptNonce, setTranscriptNonce] = useState(0);
  const transcriptSeq = useRef(0);

  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const update = () => {
      setPaused(document.hidden);
      setReduced(prefersReducedMotion());
    };
    update();
    document.addEventListener("visibilitychange", update);
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    mq?.addEventListener?.("change", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      mq?.removeEventListener?.("change", update);
    };
  }, []);

  useEffect(() => {
    if (initialGroupId && initialAgentId) {
      setSelected({ groupId: initialGroupId, agentId: initialAgentId });
    }
  }, [initialGroupId, initialAgentId]);

  const groupIds = groups.map((group) => group.id).join(",");
  useEffect(() => {
    for (const group of groups) void loadSwarmEvents(group.id);
    // only reload when the set of groups changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupIds]);

  const selectedPlacement = useMemo(() => {
    if (!selected) return null;
    return scene.placements.find((item) => item.groupId === selected.groupId && item.agentId === selected.agentId) || null;
  }, [scene, selected]);
  const selectedAgent = selectedPlacement?.agent || null;
  const selectedGroup = selected ? groups.find((group) => group.id === selected.groupId) || null : null;
  const agentEvents = useMemo(
    () => (selected ? swarmEventsForAgent(swarmEvents, selected.groupId, selected.agentId) : []),
    [swarmEvents, selected],
  );
  const liveEventKey = agentEvents.map((event) => event.seq || event.timestamp).join(",");

  useEffect(() => {
    if (!selected || tab !== "chat") return;
    let cancelled = false;
    const seq = ++transcriptSeq.current;
    const load = async () => {
      setTranscriptLoading(true);
      try {
        const result = await window.piDesktop.swarm.agentTranscript({ groupId: selected.groupId, agentId: selected.agentId });
        if (cancelled || seq !== transcriptSeq.current) return;
        setTranscript(Array.isArray(result.events) ? result.events : []);
        setTranscriptError(typeof result.error === "string" ? result.error : null);
      } catch (error) {
        if (cancelled || seq !== transcriptSeq.current) return;
        setTranscript([]);
        setTranscriptError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!cancelled && seq === transcriptSeq.current) setTranscriptLoading(false);
      }
    };
    const timer = window.setTimeout(() => void load(), 40);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [selected, tab, liveEventKey, transcriptNonce]);

  useEffect(() => {
    setSteerOpen(false);
    setSteerText("");
    setTranscript(null);
    setTranscriptError(null);
  }, [selected?.groupId, selected?.agentId]);

  useEffect(() => {
    if (selectedAgent && selectedAgent.status !== "running") {
      setSteerOpen(false);
      setSteerText("");
    }
  }, [selectedAgent?.status]);

  if (scene.placements.length === 0) {
    return (
      <div className="office-empty modal-empty">
        <p>No subagents to host in the office yet.</p>
        <p className="modal-hint">Start a subagent or swarm from the composer — each Nook will get a desk, a name and a job.</p>
      </div>
    );
  }

  const selectAgent = (item: OfficeAgentPlacement) => {
    setSelected({ groupId: item.groupId, agentId: item.agentId });
    setTab("brief");
  };

  const activeAgents = selectedGroup ? activeSwarmAgents([selectedGroup]).filter((agent) => agent.id === selected?.agentId) : selectedAgent ? [selectedAgent] : [];
  const isActive = activeAgents.length > 0 || Boolean(selectedAgent?.awaitingDecision);

  const submitSteer = async () => {
    if (!selected || !steerText.trim()) return;
    const ok = await steerSwarmAgent(selected.groupId, selected.agentId, steerText);
    if (ok) {
      setSteerText("");
      setSteerOpen(false);
    }
  };

  const loadFullOutput = async () => {
    if (selected) await hydrateSwarmGroup(selected.groupId);
  };

  const liveTail = agentEvents.slice(-6).reverse();

  return (
    <div
      className={`nook-office ${scene.live ? "is-live" : ""} ${paused || reduced ? "is-paused" : ""} ${selected ? "has-drawer" : ""}`}
      data-live={scene.live ? "true" : "false"}
    >
      <div className="office-scene" role="region" aria-label="Nook Office — live subagents">
        <div className="office-wall" aria-hidden="true">
          <div className="office-window-arch">
            <span className="office-moon" />
            <span className="office-sky-star star-a" />
            <span className="office-sky-star star-b" />
            <span className="office-sky-star star-c" />
            <span className="office-sky-star star-d" />
            <span className="office-skyline skyline-a" />
            <span className="office-skyline skyline-b" />
            <span className="office-window-frame frame-v" />
            <span className="office-window-frame frame-h" />
            <span className="office-window-sill" />
          </div>
          <div className="office-shelf">
            <span className="office-shelf-board" />
            <span className="office-book book-a" />
            <span className="office-book book-b" />
            <span className="office-book book-c" />
            <span className="office-book book-d" />
            <span className="office-shelf-plant leaf-a" />
            <span className="office-shelf-plant leaf-b" />
            <span className="office-shelf-cup" />
          </div>
          <div className="office-art art-a"><span /></div>
          <div className="office-art art-b"><span /></div>
          <div className="office-wall-clock">
            <span className="office-clock-hand hand-hour" />
            <span className="office-clock-hand hand-min" />
          </div>
          <div className="office-wainscot" />
        </div>
        <div className="office-floor" aria-hidden="true" />
        <div className="office-rug" aria-hidden="true" />
        <div className="office-zone-label zone-desk" aria-hidden="true">Desks</div>
        <div className="office-zone-label zone-lounge" aria-hidden="true">Lounge</div>
        <div className="office-zone-label zone-board" aria-hidden="true">Board</div>
        <div className="office-zone-label zone-bed" aria-hidden="true">Bedroom</div>

        <div className="office-board" aria-hidden="true">
          <div className="office-board-frame">
            <div className="office-board-canvas">
              <span className="office-board-title">Decision board</span>
              <span className="office-board-line line-a" />
              <span className="office-board-line line-b" />
              <span className="office-board-line line-c" />
              <span className="office-note note-a" />
              <span className="office-note note-b" />
              <span className="office-note note-c" />
              <span className="office-note note-d" />
              <span className="office-board-pin pin-a" />
              <span className="office-board-pin pin-b" />
              <span className="office-board-pin pin-c" />
            </div>
          </div>
          <span className="office-board-tray" />
        </div>

        {[0, 1, 2, 3, 4, 5].map((idx) => (
          <div key={idx} className={`office-desk desk-${idx}`} aria-hidden="true">
            <span className="office-desk-lamp-glow" />
            <span className="office-desk-lamp">
              <span className="office-lamp-shade" />
              <span className="office-lamp-stem" />
              <span className="office-lamp-base" />
            </span>
            <div className="office-desk-surface">
              <span className="office-desk-edge" />
              <span className="office-monitor">
                <span className="office-monitor-screen">
                  <span className="office-code-line line-a" />
                  <span className="office-code-line line-b" />
                  <span className="office-code-line line-c" />
                </span>
                <span className="office-monitor-stand" />
              </span>
              <span className="office-keyboard" />
              <span className="office-mug" />
            </div>
            <div className="office-desk-legs">
              <span />
              <span />
            </div>
            <span className="office-desk-drawer" />
          </div>
        ))}

        <div className="office-coffee" aria-hidden="true">
          <div className="office-coffee-shelf">
            <span className="office-cup cup-a" />
            <span className="office-cup cup-b" />
            <span className="office-cup cup-c" />
          </div>
          <div className="office-coffee-machine">
            <span className="office-coffee-screen" />
            <span className="office-coffee-spout" />
            <span className="office-coffee-drip" />
          </div>
          <div className="office-coffee-bar" />
          <span className="office-coffee-glow" />
        </div>

        <div className="office-poufs" aria-hidden="true">
          <span className="office-pouf pouf-a" />
          <span className="office-pouf pouf-b" />
          <span className="office-pouf pouf-c" />
        </div>

        <div className="office-sofa" aria-hidden="true">
          <span className="office-sofa-back" />
          <span className="office-sofa-cushion cushion-a" />
          <span className="office-sofa-cushion cushion-b" />
          <span className="office-sofa-arm arm-l" />
          <span className="office-sofa-arm arm-r" />
        </div>

        <div className="office-bed" aria-hidden="true">
          <span className="office-bed-headboard" />
          <span className="office-bed-mattress" />
          <span className="office-bed-pillow pillow-a" />
          <span className="office-bed-pillow pillow-b" />
          <span className="office-bed-pillow pillow-c" />
          <span className="office-bed-lamp-glow" />
        </div>

        <div className="office-corner-lamp" aria-hidden="true">
          <span className="office-corner-glow" />
          <span className="office-corner-shade" />
          <span className="office-corner-stem" />
        </div>
        <div className="office-plant" aria-hidden="true">
          <span className="office-plant-pot" />
          <span className="office-plant-leaf leaf-a" />
          <span className="office-plant-leaf leaf-b" />
          <span className="office-plant-leaf leaf-c" />
          <span className="office-plant-leaf leaf-d" />
        </div>
        {scene.placements.map((item) => {
          const selectedNow = selected?.groupId === item.groupId && selected?.agentId === item.agentId;
          return (
            <button
              key={item.key}
              type="button"
              className={`office-nook zone-${item.zone} status-${item.status} ${item.awaitingDecision ? "is-awaiting" : ""} ${item.sleeping ? "is-sleeping" : ""} ${selectedNow ? "is-selected" : ""}`}
              style={{ left: `${item.x}%`, top: `${item.y}%` }}
              onClick={() => selectAgent(item)}
              title={`${item.displayName} — ${item.action}`}
              aria-label={`Open ${item.displayName} (${item.role}, ${statusLabel(item.agent)}) — ${item.action}`}
              data-agent-id={item.agentId}
              data-group-id={item.groupId}
              data-zone={item.zone}
            >
              <span className="office-nook-figure">
                <NookFigure state={item.pose} decorative />
              </span>
              <span className="office-nook-label">
                {item.awaitingDecision && <span className="office-nook-alert" aria-hidden="true">!</span>}
                <span className="office-nook-name">{item.displayName}</span>
              </span>
            </button>
          );
        })}
        <div className="office-sofa-front" aria-hidden="true">
          <span className="office-sofa-seat" />
          <span className="office-sofa-front-arm arm-l" />
          <span className="office-sofa-front-arm arm-r" />
        </div>
        <div className="office-bed-front" aria-hidden="true">
          <span className="office-blanket" />
          <span className="office-blanket-fold" />
        </div>
        <div className="office-legend" aria-hidden="true">
          <span><IconActivity size={12} /> {scene.runningCount} working</span>
          {scene.awaitingCount > 0 && <span className="is-awaiting"><IconAlertTriangle size={12} /> {scene.awaitingCount} needs decision</span>}
          <span>{scene.sleepingCount} asleep</span>
        </div>
      </div>

      {selected && selectedAgent && (
        <aside className="office-drawer" aria-label={`${selectedAgent.displayName || selectedAgent.id} details`}>
          <div className="office-drawer-head">
            <div className="office-drawer-who">
              <div className="office-drawer-avatar" aria-hidden="true">
                <NookFigure state={selectedPlacement?.pose || "think"} decorative />
              </div>
              <div>
                <div className="office-drawer-name">
                  {selectedAgent.displayName || selectedAgent.id}
                  <span className="swarm-agent-id">[{selectedAgent.id}]</span>
                </div>
                <div className="office-drawer-meta">
                  <span className="swarm-role-chip">{selectedAgent.role}</span>
                  <span className={`swarm-status-text status-${selectedAgent.awaitingDecision ? "running" : selectedAgent.status}`}>
                    {statusLabel(selectedAgent)}
                  </span>
                  {selectedGroup && <span className="office-drawer-group">{selectedGroup.title}</span>}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-small office-drawer-close"
              onClick={() => setSelected(null)}
              aria-label="Close agent details"
              title="Close"
            >
              <IconChevronRight size={14} />
            </button>
          </div>
          <div className="office-drawer-actions">
            {isActive && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void extendSwarmAgent(selected.groupId, selected.agentId)}
                  title="Add 5 minutes to the soft deadline"
                  disabled={selectedAgent.status !== "running" && !selectedAgent.awaitingDecision}
                >
                  <IconClockPlus size={13} /> Extend +5m
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void recallSwarmAgent(selected.groupId, selected.agentId)}
                  title="Stop the subagent and keep its partial result"
                >
                  <IconArrowBackUp size={13} /> Recall
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => setSteerOpen((value) => !value)}
                  disabled={selectedAgent.status !== "running"}
                  title="Send guidance to the running subagent"
                >
                  <IconSend size={13} /> Steer
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small office-cancel"
                  onClick={() => void cancelSwarmAgent(selected.groupId, selected.agentId)}
                  title="Cancel the subagent"
                >
                  <IconPlayerStop size={13} /> Cancel
                </button>
              </>
            )}
            {onOpenList && (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => onOpenList(selected.groupId, selected.agentId)}
                title="Focus in the List view"
              >
                List view
              </button>
            )}
          </div>
          {steerOpen && selectedAgent.status === "running" && (
            <form
              className="office-steer"
              onSubmit={(event) => {
                event.preventDefault();
                void submitSteer();
              }}
            >
              <input
                type="text"
                className="input office-steer-input"
                placeholder="Steer the subagent…"
                value={steerText}
                onChange={(event) => setSteerText(event.target.value)}
                autoFocus
                aria-label="Steer message"
              />
              <button type="submit" className="btn btn-primary btn-small" disabled={!steerText.trim()}>
                <IconSend size={13} /> Send
              </button>
            </form>
          )}
          <div className="office-drawer-tabs" role="tablist" aria-label="Agent detail tabs">
            {(["brief", "chat", "report", "events"] as DrawerTab[]).map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={tab === item}
                className={`office-tab ${tab === item ? "is-active" : ""}`}
                onClick={() => setTab(item)}
              >
                {item === "brief" ? "Brief" : item === "chat" ? "Chat" : item === "report" ? "Report" : "Events"}
              </button>
            ))}
          </div>
          <div className="office-drawer-body">
            {tab === "brief" && (
              <div className="office-pane office-pane-brief">
                {selectedAgent.briefWarnings && selectedAgent.briefWarnings.length > 0 && (
                  <div className="swarm-agent-warnings">
                    {selectedAgent.briefWarnings.map((warning) => (
                      <div key={warning}><IconAlertTriangle size={12} /> {warning}</div>
                    ))}
                  </div>
                )}
                <div className="office-brief-meta">
                  <span>Model: {selectedAgent.model || "default"}</span>
                  {selectedAgent.thinking && <span>Thinking: {selectedAgent.thinking}</span>}
                  <span>Isolation: {selectedAgent.isolation}</span>
                  <span>Tools: {selectedAgent.tools.join(", ") || "default"}</span>
                  {selectedAgent.dependsOn.length > 0 && <span>Depends on: {selectedAgent.dependsOn.join(", ")}</span>}
                  {selectedAgent.worktreePath && <span title={selectedAgent.worktreePath}>Worktree: {selectedAgent.worktreePath.split("/").slice(-2).join("/")}</span>}
                </div>
                <pre className="office-brief-text">{selectedAgent.task}</pre>
              </div>
            )}
            {tab === "chat" && (
              <div className="office-pane office-pane-chat">
                <div className="office-chat-toolbar">
                  <span className="office-chat-caption">Full live transcript</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => {
                      setTranscript(null);
                      setTranscriptError(null);
                      setTranscriptNonce((value) => value + 1);
                    }}
                    title="Reload transcript"
                  >
                    <IconRefresh size={13} /> Reload
                  </button>
                </div>
                {liveTail.length > 0 && (
                  <div className="office-chat-live" aria-label="Live events">
                    {liveTail.map((event) => (
                      <div key={`${event.seq}-${event.timestamp}`} className="office-chat-live-line">
                        <span className="office-chat-live-seq">#{event.seq}</span>
                        <span>{swarmEventSummary(event)}</span>
                        <span className="office-chat-time">{formatClock(event.timestamp)}</span>
                      </div>
                    ))}
                  </div>
                )}
                {transcriptLoading && (!transcript || transcript.length === 0) ? (
                  <div className="office-chat-loading"><Spinner size={16} /> Loading transcript…</div>
                ) : transcriptError && (!transcript || transcript.length === 0) ? (
                  <div className="office-chat-error">
                    <IconAlertTriangle size={13} /> {transcriptError}
                  </div>
                ) : transcript && transcript.length > 0 ? (
                  <div className="office-chat-list">
                    {transcript.map((event) => (
                      <TranscriptEntry key={event.id} event={event} />
                    ))}
                  </div>
                ) : (
                  <div className="office-chat-empty">No transcript entries yet — the subagent may still be starting up.</div>
                )}
              </div>
            )}
            {tab === "report" && (
              <div className="office-pane office-pane-report">
                <div className="office-report-toolbar">
                  <span className="office-chat-caption">Final report</span>
                  <button type="button" className="btn btn-ghost btn-small" onClick={() => void loadFullOutput()}>
                    <IconRefresh size={13} /> Load full output
                  </button>
                </div>
                {selectedAgent.reportWarnings && selectedAgent.reportWarnings.length > 0 && (
                  <div className="swarm-agent-warnings">
                    {selectedAgent.reportWarnings.map((warning) => (
                      <div key={warning}><IconAlertTriangle size={12} /> {warning}</div>
                    ))}
                  </div>
                )}
                {selectedAgent.finalReport ? (
                  <div className="swarm-report office-report">
                    {selectedAgent.finalReport.outcome && (
                      <div className="swarm-report-section">
                        <div className="swarm-report-label">Outcome</div>
                        <div className="swarm-report-text">{selectedAgent.finalReport.outcome}</div>
                      </div>
                    )}
                    {selectedAgent.finalReport.changes.length > 0 && (
                      <div className="swarm-report-section">
                        <div className="swarm-report-label">Changes</div>
                        <ul className="swarm-report-list">
                          {selectedAgent.finalReport.changes.map((line, index) => <li key={index}>{line}</li>)}
                        </ul>
                      </div>
                    )}
                    {selectedAgent.finalReport.verification.length > 0 && (
                      <div className="swarm-report-section">
                        <div className="swarm-report-label">Verification</div>
                        <ul className="swarm-report-list">
                          {selectedAgent.finalReport.verification.map((line, index) => <li key={index}>{line}</li>)}
                        </ul>
                      </div>
                    )}
                    {selectedAgent.finalReport.evidence.length > 0 && (
                      <div className="swarm-report-section">
                        <div className="swarm-report-label">Evidence</div>
                        <ul className="swarm-report-list">
                          {selectedAgent.finalReport.evidence.map((line, index) => <li key={index}>{line}</li>)}
                        </ul>
                      </div>
                    )}
                    {selectedAgent.finalReport.risks.length > 0 && (
                      <div className="swarm-report-section">
                        <div className="swarm-report-label">Risks / blockers</div>
                        <ul className="swarm-report-list">
                          {selectedAgent.finalReport.risks.map((line, index) => <li key={index}>{line}</li>)}
                        </ul>
                      </div>
                    )}
                    {selectedAgent.finalReport.nextSteps.length > 0 && (
                      <div className="swarm-report-section">
                        <div className="swarm-report-label">Recommended next steps</div>
                        <ul className="swarm-report-list">
                          {selectedAgent.finalReport.nextSteps.map((line, index) => <li key={index}>{line}</li>)}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : null}
                <div className="office-report-output">
                  <div className="swarm-report-label">Output</div>
                  <pre className="office-brief-text">{(selectedAgent.output || selectedAgent.provisionalText || selectedAgent.lastText || "(no output yet)")}</pre>
                </div>
              </div>
            )}
            {tab === "events" && (
              <div className="office-pane office-pane-events">
                {agentEvents.length === 0 ? (
                  <div className="office-chat-empty">No events recorded for this subagent yet.</div>
                ) : (
                  <div className="office-event-list">
                    {[...agentEvents].reverse().map((event: SwarmTimelineEvent) => (
                      <div key={`${event.seq}-${event.timestamp}`} className={`office-event-row type-${event.recordType}`}>
                        <span className="office-event-seq">#{event.seq}</span>
                        <div className="office-event-main">
                          <div className="office-event-summary">{swarmEventSummary(event)}</div>
                          {event.argsPreview && <pre className="office-event-args">{event.argsPreview}</pre>}
                          {event.textPreview && <pre className="office-event-args">{event.textPreview}</pre>}
                        </div>
                        <span className="office-chat-time">{formatClock(event.timestamp)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
