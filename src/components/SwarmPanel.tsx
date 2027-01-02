import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconActivity,
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowForwardUp,
  IconArrowsExchange,
  IconClockPlus,
  IconBan,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCircleDot,
  IconCircleX,
  IconClock,
  IconCode,
  IconCopy,
  IconExternalLink,
  IconFileDiff,
  IconFolder,
  IconPlayerStop,
  IconTrash,
  IconRefresh,
  IconSearch,
  IconSend,
  IconShieldCheck,
  IconSitemap,
  IconTerminal2,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf, formatClockTime, formatCost, formatDuration, formatNumber, formatTime } from "../lib/format";
import { isComposingEvent } from "../lib/keyboard";
import type { SwarmAgentState, SwarmGroupState, WorktreeDiffResult } from "../types";
import { Spinner } from "./Spinner";
import { HarnessSelect } from "./HarnessSelect";
import { EmptyState, ProgressBar } from "./ui";
import { DiffViewer } from "./GitPanel";
import { NookOffice } from "./NookOffice";
import { SwarmBoard } from "./SwarmBoard";
import { parseFileDiffs } from "../lib/swarm-review";

type SwarmFilter = "all" | "running" | "done";

const STATUS_LABEL: Record<string, string> = {
  running: "Running",
  queued: "Queued",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  recalled: "Recalled",
  aborted: "Aborted",
  skipped: "Skipped",
};

const ISOLATION_LABEL: Record<string, string> = {
  readonly: "readonly",
  worktree: "worktree",
  shared: "shared",
};

const ROLE_GUIDE = [
  {
    role: "researcher",
    icon: <IconSearch size={15} />,
    summary: "Read-only investigation with read, grep, find and ls. Defaults to readonly isolation.",
  },
  {
    role: "reviewer",
    icon: <IconShieldCheck size={15} />,
    summary: "Read-only review of diffs, risks and tests. Cannot edit or write files.",
  },
  {
    role: "tester",
    icon: <IconTerminal2 size={15} />,
    summary: "Runs tests, builds and checks with bash in an isolated worktree; no edit/write.",
  },
  {
    role: "coder",
    icon: <IconCode size={15} />,
    summary: "Implements scoped changes with edit, write and bash in an isolated git worktree.",
  },
];

function roleIcon(role: string) {
  switch (role) {
    case "researcher":
      return <IconSearch size={13} />;
    case "reviewer":
      return <IconShieldCheck size={13} />;
    case "tester":
      return <IconTerminal2 size={13} />;
    case "coder":
      return <IconCode size={13} />;
    default:
      return <IconCircleDot size={13} />;
  }
}

function StatusGlyph({ status, size = 15 }: { status: string; size?: number }) {
  if (status === "running") return <Spinner size={size} className="swarm-spinner" />;
  if (status === "queued") return <IconClock size={size} />;
  if (status === "completed") return <IconCheck size={size} />;
  if (status === "failed") return <IconCircleX size={size} />;
  if (status === "aborted") return <IconAlertTriangle size={size} />;
  if (status === "recalled") return <IconArrowBackUp size={size} />;
  if (status === "cancelled" || status === "skipped") return <IconBan size={size} />;
  return <IconCircleDot size={size} />;
}

function modelShort(model?: string) {
  if (!model) return "";
  const raw = model.replace(/^.*\//, "");
  return raw.length > 22 ? `${raw.slice(0, 21)}…` : raw;
}

function isAgentActive(agent: SwarmAgentState) {
  return agent.status === "running" || agent.status === "queued";
}

function SwarmAgentRow({
  agent,
  group,
  workspaceShort,
  initiallyOpen = false,
  focused = false,
}: {
  agent: SwarmAgentState;
  group: SwarmGroupState;
  workspaceShort: string;
  initiallyOpen?: boolean;
  focused?: boolean;
}) {
  const cancelSwarmAgent = useApp((s) => s.cancelSwarmAgent);
  const steerSwarmAgent = useApp((s) => s.steerSwarmAgent);
  const extendSwarmAgent = useApp((s) => s.extendSwarmAgent);
  const recallSwarmAgent = useApp((s) => s.recallSwarmAgent);
  const diffSwarmAgent = useApp((s) => s.diffSwarmAgent);
  const applySwarmAgent = useApp((s) => s.applySwarmAgent);
  const discardSwarmAgent = useApp((s) => s.discardSwarmAgent);
  const openSession = useApp((s) => s.openSession);
  const setModal = useApp((s) => s.setModal);
  const [open, setOpen] = useState(initiallyOpen);
  const rowRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (initiallyOpen) setOpen(true);
  }, [initiallyOpen]);
  useEffect(() => {
    if (focused && rowRef.current) {
      rowRef.current.scrollIntoView({ block: "nearest", behavior: "instant" as ScrollBehavior });
    }
  }, [focused]);
  const [steerOpen, setSteerOpen] = useState(false);
  const [steerText, setSteerText] = useState("");
  const [sending, setSending] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewDiff, setReviewDiff] = useState<WorktreeDiffResult | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<Record<string, boolean>>({});
  const [applying, setApplying] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState<"extend" | "recall" | null>(null);

  const running = agent.status === "running";
  const active = isAgentActive(agent);
  const output = (agent.provisionalText || agent.output || agent.lastText || "").trim();
  const previewSource = agent.error || (agent.awaitingDecision ? output || "Soft deadline reached — awaiting decision" : running ? agent.activity || output : output);
  const preview = previewSource ? previewSource.replace(/\s+/g, " ").slice(0, 170) : "";

  const handleStop = () => {
    void cancelSwarmAgent(group.id, agent.id);
  };

  const handleExtend = async () => {
    if (decisionBusy) return;
    setDecisionBusy("extend");
    try {
      await extendSwarmAgent(group.id, agent.id);
    } finally {
      setDecisionBusy(null);
    }
  };

  const handleRecall = async () => {
    if (decisionBusy) return;
    setDecisionBusy("recall");
    try {
      await recallSwarmAgent(group.id, agent.id);
    } finally {
      setDecisionBusy(null);
    }
  };

  const loadReview = async () => {
    if (reviewLoading) return;
    setReviewLoading(true);
    setReviewError(null);
    try {
      const result = await diffSwarmAgent(group.id, agent.id);
      if (!result.ok) {
        setReviewDiff(null);
        setReviewError(result.error || "Unable to load worktree diff");
        return;
      }
      setReviewDiff(result);
      const nextSelected: Record<string, boolean> = {};
      for (const file of result.files) nextSelected[file] = true;
      setSelectedFiles(nextSelected);
    } finally {
      setReviewLoading(false);
    }
  };

  const toggleReview = () => {
    const next = !reviewOpen;
    setReviewOpen(next);
    if (next && !reviewDiff) void loadReview();
  };

  const chosenFiles = reviewDiff ? reviewDiff.files.filter((file) => selectedFiles[file] !== false) : [];

  const handleApply = async (files?: string[]) => {
    if (applying) return;
    setApplying(true);
    setReviewError(null);
    try {
      const result = await applySwarmAgent(group.id, agent.id, files);
      if (result.ok) {
        setReviewOpen(false);
        setReviewDiff(null);
      } else {
        setReviewError(result.error || "Apply failed");
      }
    } finally {
      setApplying(false);
    }
  };

  const handleDiscard = async () => {
    if (discarding) return;
    setDiscarding(true);
    try {
      const ok = await discardSwarmAgent(group.id, agent.id);
      if (ok) {
        setReviewOpen(false);
        setReviewDiff(null);
        setReviewError(null);
      }
    } finally {
      setDiscarding(false);
    }
  };

  const handleSteer = async () => {
    const text = steerText.trim();
    if (!text || sending) return;
    setSending(true);
    const ok = await steerSwarmAgent(group.id, agent.id, text);
    setSending(false);
    if (ok) {
      setSteerText("");
      setSteerOpen(false);
    }
  };

  const openAgentSession = () => {
    if (!agent.sessionPath) return;
    const cwd = agent.effectiveCwd || agent.cwd || group.cwd;
    setModal(null);
    void openSession({
      path: agent.sessionPath,
      cwd,
      title: `${group.title} · ${agent.displayName ? `${agent.displayName} [${agent.id}]` : agent.id}`,
      name: null,
      id: undefined,
    });
  };

  const fileBase = agent.effectiveCwd || agent.cwd || group.cwd;
  const worktreeFiles = agent.isolation === "worktree";
  const retainedWorktree = worktreeFiles && Boolean(agent.worktreeAvailable) && !agent.discarded;
  const isolationNote = agent.isolationFallback
    ? `Isolation fallback: ${agent.isolationFallback}`
    : worktreeFiles
      ? agent.discarded
        ? "Worktree discarded — changes were not kept."
        : agent.applied
          ? "Changes were applied to the workspace; worktree retained until discarded."
          : retainedWorktree
            ? "Changes live in an isolated worktree. Review, apply to the workspace (safety snapshot first), or discard."
            : "Changes live in an isolated worktree and are not applied to the workspace."
      : agent.isolation === "readonly"
        ? "Read-only role — edit and write are disabled."
        : "Shared isolation — changes apply directly to the workspace.";

  return (
    <div ref={rowRef} className={`swarm-agent status-${agent.status} ${agent.awaitingDecision ? "is-awaiting-decision" : ""} ${open ? "is-open" : ""} ${focused ? "is-focused" : ""}`}>
      <div className="swarm-agent-head">
        <button
          type="button"
          className="swarm-agent-toggle"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          title={agent.task}
        >
          <span className="swarm-agent-chevron">{open ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}</span>
          <span className="swarm-agent-glyph">
            <StatusGlyph status={agent.status} />
          </span>
          {agent.displayName && <span className="swarm-agent-name">{agent.displayName}</span>}
          <span className="swarm-role-chip">
            {roleIcon(agent.role)}
            {agent.role}
          </span>
          <span className="swarm-agent-id">{agent.id}</span>
          <span className="swarm-agent-task">{agent.task || "(no task)"}</span>
        </button>
        <div
          className="swarm-agent-meta"
          title={`${ISOLATION_LABEL[agent.isolation] || agent.isolation}${agent.model ? ` · ${modelShort(agent.model)}` : ""}${agent.durationMs != null ? ` · ${formatDuration(agent.durationMs)}` : ""}${agent.tokens.total > 0 ? ` · ${formatNumber(agent.tokens.total)} tok` : ""}${agent.cost > 0 ? ` · ${formatCost(agent.cost)}` : ""}`}
        >
          <span className="swarm-agent-meta-extra">
            <span className={`swarm-iso-chip iso-${agent.isolation}`} title={isolationNote}>
              {ISOLATION_LABEL[agent.isolation] || agent.isolation}
            </span>
            {agent.model && <span className="swarm-meta-text">{modelShort(agent.model)}</span>}
            {agent.durationMs != null && <span>{formatDuration(agent.durationMs)}</span>}
            {agent.tokens.total > 0 && <span>{formatNumber(agent.tokens.total)} tok</span>}
            {agent.cost > 0 && <span>{formatCost(agent.cost)}</span>}
          </span>
          {agent.awaitingDecision && (
            <span className="swarm-decision-chip" title="Soft deadline reached — the subagent is still running and waiting for your decision">
              <IconAlertTriangle size={12} /> Needs decision
            </span>
          )}
          <span className={`swarm-status-text status-${agent.status}`}>{STATUS_LABEL[agent.status] || agent.status}</span>
          {running && (
            <button
              type="button"
              className="icon-btn swarm-agent-stop"
              title={`Stop ${agent.id}`}
              aria-label={`Stop subagent ${agent.id}`}
              onClick={handleStop}
            >
              <IconPlayerStop size={14} />
            </button>
          )}
        </div>
      </div>

      {active && (
        <div className="swarm-agent-live">
          <span className="swarm-agent-activity">
            <IconActivity size={13} />
            <span>{agent.activity || (agent.status === "queued" ? "waiting for dependency / slot" : "working")}</span>
          </span>
          <span className="swarm-agent-live-meta">
            {agent.turns} turn{agent.turns === 1 ? "" : "s"} · {agent.toolCalls} tool call{agent.toolCalls === 1 ? "" : "s"}
            {agent.dependsOn.length > 0 ? ` · after ${agent.dependsOn.join(", ")}` : ""}
          </span>
          {agent.awaitingDecision && (
            <div className="swarm-decision-bar">
              <div className="swarm-decision-head">
                <IconAlertTriangle size={14} />
                <span>Soft deadline reached — the subagent is still running and provisional results are saved.</span>
              </div>
              <div className="swarm-decision-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small swarm-decision-extend"
                  onClick={() => void handleExtend()}
                  disabled={decisionBusy !== null}
                  title="Extend this subagent's soft deadline by 5 minutes and keep running"
                >
                  {decisionBusy === "extend" ? <Spinner size={13} /> : <IconClockPlus size={13} />} Extend +5 min
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-small swarm-decision-recall"
                  onClick={() => void handleRecall()}
                  disabled={decisionBusy !== null}
                  title="Stop now and keep the best partial result (not a failure; worktree changes retained)"
                >
                  {decisionBusy === "recall" ? <Spinner size={13} /> : <IconArrowBackUp size={13} />} Recall partial
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small swarm-decision-steer"
                  onClick={() => setSteerOpen(true)}
                  disabled={decisionBusy !== null}
                  title="Send guidance to this subagent"
                >
                  <IconArrowForwardUp size={13} /> Steer
                </button>
              </div>
            </div>
          )}
          {running && (
            <div className="swarm-steer-wrap">
              {steerOpen ? (
                <div className="swarm-steer-form">
                  <input
                    className="swarm-steer-input"
                    autoFocus
                    value={steerText}
                    onChange={(event) => setSteerText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !isComposingEvent(event)) {
                        event.preventDefault();
                        void handleSteer();
                      } else if (event.key === "Escape") {
                        event.stopPropagation();
                        setSteerOpen(false);
                      }
                    }}
                    placeholder="Steer this subagent…"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-small swarm-steer-send"
                    disabled={!steerText.trim() || sending}
                    onClick={() => void handleSteer()}
                    title="Send steer message (Enter)"
                  >
                    {sending ? <Spinner size={13} /> : <IconSend size={13} />}
                    <span>Steer</span>
                  </button>
                  <button type="button" className="icon-btn" onClick={() => setSteerOpen(false)} title="Cancel steer">
                    <IconBan size={14} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost btn-small swarm-steer-btn"
                  onClick={() => setSteerOpen(true)}
                  title="Send steering guidance to this subagent"
                >
                  <IconArrowForwardUp size={14} />
                  <span>Steer</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {!open && preview && (
        <div className="swarm-agent-preview" title={previewSource}>
          {agent.error && <IconAlertTriangle size={13} />}
          <span>{preview}</span>
        </div>
      )}

      {open && (
        <div className="swarm-agent-body">
          <div className="swarm-agent-details">
            <div className="swarm-detail-row">
              <span className="swarm-detail-label">Subagent</span>
              <span className="swarm-detail-value">
                {agent.displayName ? `${agent.displayName} ` : ""}
                <span className="swarm-mono">[{agent.id}]</span>
              </span>
            </div>
            <div className="swarm-detail-row">
              <span className="swarm-detail-label">Task</span>
              <span className="swarm-detail-value">{agent.task}</span>
            </div>
            {agent.briefWarnings && agent.briefWarnings.length > 0 && (
              <div className="swarm-detail-row">
                <span className="swarm-detail-label">Brief warnings</span>
                <span className="swarm-detail-value swarm-agent-warnings">
                  {agent.briefWarnings.map((warning) => <div key={warning}>{warning}</div>)}
                </span>
              </div>
            )}
            {agent.reportWarnings && agent.reportWarnings.length > 0 && (
              <div className="swarm-detail-row">
                <span className="swarm-detail-label">Report warnings</span>
                <span className="swarm-detail-value swarm-agent-warnings">
                  {agent.reportWarnings.map((warning) => <div key={warning}>{warning}</div>)}
                </span>
              </div>
            )}
            {agent.timeoutMs != null && (
              <div className="swarm-detail-row">
                <span className="swarm-detail-label">Soft deadline</span>
                <span className="swarm-detail-value">
                  {formatDuration(agent.timeoutMs)}
                  {agent.deadlineAt && running ? ` · until ${formatClockTime(agent.deadlineAt)}` : ""}
                  {agent.extensionCount ? ` · extended ${agent.extensionCount}×` : ""}
                  {agent.awaitingDecision ? " · awaiting decision" : ""}
                </span>
              </div>
            )}
            {agent.interimSummaries && agent.interimSummaries.length > 0 && (
              <div className="swarm-detail-row">
                <span className="swarm-detail-label">Preliminary updates</span>
                <span className="swarm-detail-value">{agent.interimSummaries.length} captured</span>
              </div>
            )}
            {agent.dependsOn.length > 0 && (
              <div className="swarm-detail-row">
                <span className="swarm-detail-label">Depends on</span>
                <span className="swarm-detail-value">{agent.dependsOn.join(", ")}</span>
              </div>
            )}
            <div className="swarm-detail-row">
              <span className="swarm-detail-label">Isolation</span>
              <span className="swarm-detail-value">
                {ISOLATION_LABEL[agent.isolation] || agent.isolation}
                {agent.requestedIsolation && agent.requestedIsolation !== agent.isolation
                  ? ` (requested ${agent.requestedIsolation})`
                  : ""}
                {" · "}
                {isolationNote}
              </span>
            </div>
            <div className="swarm-detail-row">
              <span className="swarm-detail-label">Tools</span>
              <span className="swarm-detail-value">{agent.tools.length ? agent.tools.join(", ") : "—"}</span>
            </div>
            {agent.model && (
              <div className="swarm-detail-row">
                <span className="swarm-detail-label">Model</span>
                <span className="swarm-detail-value">
                  {agent.provider ? `${agent.provider}/` : ""}
                  {agent.model}
                  {agent.thinking ? ` · reasoning ${agent.thinking}` : ""}
                </span>
              </div>
            )}
            {agent.worktreePath && (
              <div className="swarm-detail-row">
                <span className="swarm-detail-label">Worktree</span>
                <span className="swarm-detail-value swarm-mono" title={agent.worktreePath}>
                  {agent.worktreePath}
                </span>
              </div>
            )}
            {agent.changedFiles.length > 0 && (
              <div className="swarm-detail-row">
                <span className="swarm-detail-label">Changed files</span>
                <span className="swarm-detail-value swarm-files">
                  {agent.changedFiles.map((file) => {
                    const absolute = file.startsWith("/") ? file : `${fileBase.replace(/\/+$/, "")}/${file}`;
                    return worktreeFiles ? (
                      <span key={file} className="swarm-file-chip" title={absolute}>
                        {file}
                      </span>
                    ) : (
                      <button
                        key={file}
                        type="button"
                        className="swarm-file-chip is-link"
                        title={`Open ${absolute}`}
                        onClick={() => void window.piDesktop.openPath(absolute).catch(() => undefined)}
                      >
                        {file}
                      </button>
                    );
                  })}
                </span>
              </div>
            )}
          </div>

          {agent.finalReport?.structured && (
            <div className="swarm-report">
              <div className="swarm-report-title">Final report</div>
              {agent.finalReport.outcome && <div className="swarm-report-outcome">{agent.finalReport.outcome}</div>}
              {[
                ["Changes", agent.finalReport.changes],
                ["Verification", agent.finalReport.verification],
                ["Evidence", agent.finalReport.evidence],
                ["Risks / blockers", agent.finalReport.risks],
                ["Recommended next steps", agent.finalReport.nextSteps],
              ]
                .filter(([, values]) => Array.isArray(values) && values.length > 0)
                .map(([label, values]) => (
                  <div key={String(label)} className="swarm-report-section">
                    <div className="swarm-report-label">{String(label)}</div>
                    <ul className="swarm-report-list">
                      {(values as string[]).map((value) => (
                        <li key={value}>{value}</li>
                      ))}
                    </ul>
                  </div>
                ))}
            </div>
          )}

          {agent.error && (
            <div className="swarm-agent-error">
              <IconAlertTriangle size={14} />
              <span>{agent.error}</span>
            </div>
          )}

          {worktreeFiles && (agent.applied || agent.discarded) && (
            <div className="swarm-worktree-state">
              {agent.applied && (
                <span className="swarm-worktree-badge is-applied">
                  <IconCheck size={13} /> Applied
                  {agent.appliedFiles?.length ? ` · ${agent.appliedFiles.length} file${agent.appliedFiles.length === 1 ? "" : "s"}` : ""}
                </span>
              )}
              {agent.discarded && (
                <span className="swarm-worktree-badge is-discarded">
                  <IconTrash size={13} /> Worktree discarded
                </span>
              )}
            </div>
          )}

          {reviewError && !reviewOpen && (
            <div className="swarm-agent-error">
              <IconAlertTriangle size={14} />
              <span>{reviewError}</span>
            </div>
          )}

          {reviewOpen && retainedWorktree && (
            <div className="swarm-review">
              <div className="swarm-review-head">
                <div className="swarm-review-title">
                  <IconFileDiff size={14} /> Review worktree changes
                  {reviewDiff && (
                    <span className="swarm-review-meta">
                      {reviewDiff.files.length} file{reviewDiff.files.length === 1 ? "" : "s"}
                      {reviewDiff.binary ? " · binary" : ""}
                    </span>
                  )}
                </div>
                <div className="swarm-review-head-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => void loadReview()}
                    disabled={reviewLoading || applying}
                    title="Reload diff"
                  >
                    <IconRefresh size={13} /> {reviewLoading ? "Loading…" : "Refresh"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => setReviewOpen(false)}
                    disabled={applying}
                  >
                    Close
                  </button>
                </div>
              </div>
              {reviewError && (
                <div className="swarm-agent-error">
                  <IconAlertTriangle size={14} />
                  <span>{reviewError}</span>
                </div>
              )}
              {reviewLoading && !reviewDiff ? (
                <div className="swarm-review-loading">
                  <Spinner size={14} /> Loading worktree diff…
                </div>
              ) : reviewDiff && reviewDiff.files.length > 0 ? (
                <>
                  <div className="swarm-review-files">
                    {reviewDiff.files.map((file) => (
                      <label key={file} className="swarm-review-file" title={file}>
                        <input
                          type="checkbox"
                          checked={selectedFiles[file] !== false}
                          onChange={(event) =>
                            setSelectedFiles((prev) => ({ ...prev, [file]: event.target.checked }))
                          }
                        />
                        <span className="swarm-review-file-path">{file}</span>
                      </label>
                    ))}
                  </div>
                  <div className="swarm-review-diff">
                    {reviewDiff.diff.trim() ? (
                      (() => {
                        const parsedFiles = parseFileDiffs(reviewDiff.diff);
                        if (parsedFiles.length === 0) {
                          return (
                            <DiffViewer
                              diff={reviewDiff.diff}
                              binary={reviewDiff.binary && !reviewDiff.diff.includes("@@")}
                              truncated={reviewDiff.truncated}
                            />
                          );
                        }
                        return (
                          <div className="swarm-review-file-diffs">
                            {parsedFiles.map((fileDiff) => (
                              <div key={fileDiff.file} className="swarm-review-file-block">
                                <div className="swarm-review-file-head">
                                  <code className="swarm-review-file-path">{fileDiff.file}</code>
                                  <span className="swarm-review-file-stat">
                                    {fileDiff.isNew ? "new · " : fileDiff.isDeleted ? "deleted · " : ""}
                                    {fileDiff.binary ? "binary" : `+${fileDiff.additions} −${fileDiff.deletions}`}
                                  </span>
                                </div>
                                <DiffViewer
                                  diff={fileDiff.diff}
                                  binary={fileDiff.binary && !fileDiff.diff.includes("@@")}
                                  truncated={reviewDiff.truncated}
                                />
                              </div>
                            ))}
                          </div>
                        );
                      })()
                    ) : (
                      <div className="swarm-review-empty">No textual changes in this worktree.</div>
                    )}
                  </div>
                  <div className="swarm-review-footer">Review only — changes are not applied to the workspace</div>
                  <div className="swarm-review-actions">
                    <span className="swarm-review-hint">
                      A safety checkpoint is created before files are copied into the workspace.
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => void handleDiscard()}
                      disabled={discarding || applying}
                      title="Delete this worktree without applying changes"
                    >
                      <IconTrash size={13} /> {discarding ? "Discarding…" : "Discard worktree"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-small"
                      onClick={() => void handleApply(chosenFiles)}
                      disabled={applying || discarding || chosenFiles.length === 0}
                      title={
                        chosenFiles.length === 0
                          ? "Select at least one file to apply"
                          : `Apply ${chosenFiles.length} selected file${chosenFiles.length === 1 ? "" : "s"} to the workspace`
                      }
                    >
                      <IconCheck size={13} />{" "}
                      {applying ? "Applying…" : `Apply ${chosenFiles.length === reviewDiff.files.length ? "all" : `${chosenFiles.length} selected`}`}
                    </button>
                  </div>
                </>
              ) : reviewDiff ? (
                <div className="swarm-review-empty">This worktree has no changed files.</div>
              ) : null}
            </div>
          )}

          {output && (
            <pre className="swarm-agent-output" tabIndex={0}>
              {output}
            </pre>
          )}
          {!output && !agent.error && (
            <div className="swarm-agent-output-empty">{active ? "Waiting for output…" : "No output captured."}</div>
          )}

          <div className="swarm-agent-actions">
            <span className="swarm-agent-workspace" title={fileBase}>
              <IconFolder size={13} /> {agent.effectiveCwd && agent.effectiveCwd !== group.cwd ? basenameOf(agent.effectiveCwd) : workspaceShort}
            </span>
            {retainedWorktree && !active && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-small swarm-review-btn"
                  onClick={toggleReview}
                  title="Review the worktree diff"
                  aria-expanded={reviewOpen}
                >
                  <IconFileDiff size={13} /> {reviewOpen ? "Hide diff" : "Review diff"}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-small swarm-apply-btn"
                  onClick={() => void handleApply()}
                  disabled={applying || agent.applied || agent.changedFiles.length === 0}
                  title={
                    agent.applied
                      ? "All worktree changes are already applied"
                      : agent.changedFiles.length === 0
                        ? "No changed files to apply"
                        : "Apply worktree changes to the workspace (safety snapshot first)"
                  }
                >
                  <IconCheck size={13} /> {applying ? "Applying…" : agent.applied ? "Applied" : "Apply"}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small swarm-danger-btn swarm-discard-btn"
                  onClick={() => void handleDiscard()}
                  disabled={discarding || applying}
                  title="Delete this worktree without applying changes"
                >
                  <IconTrash size={13} /> {discarding ? "Discarding…" : "Discard"}
                </button>
              </>
            )}
            {agent.sessionPath && !active && (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={openAgentSession}
                title="Open this subagent's Pi session in the chat view"
              >
                <IconExternalLink size={13} /> Open session
              </button>
            )}
            {running && (
              <button
                type="button"
                className="btn btn-ghost btn-small swarm-danger-btn"
                onClick={handleStop}
                title={`Stop ${agent.id}`}
              >
                <IconPlayerStop size={13} /> Stop agent
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SwarmGroupCard({
  group,
  isCurrentChat,
  focusAgentKey,
}: {
  group: SwarmGroupState;
  isCurrentChat: boolean;
  focusAgentKey?: string | null;
}) {
  const cancelSwarmGroup = useApp((s) => s.cancelSwarmGroup);
  const applySwarmGroup = useApp((s) => s.applySwarmGroup);
  const diffSwarmAgent = useApp((s) => s.diffSwarmAgent);
  const pushToast = useApp((s) => s.pushToast);
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [groupApplying, setGroupApplying] = useState(false);
  const [groupApplyError, setGroupApplyError] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareA, setCompareA] = useState("");
  const [compareB, setCompareB] = useState("");
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareDiffs, setCompareDiffs] = useState<Record<string, WorktreeDiffResult>>({});
  const worktreeAgents = group.agents.filter(
    (agent) => Boolean(agent.worktreeAvailable) && !agent.discarded && agent.status !== "running" && agent.status !== "queued",
  );
  const applyCandidates = worktreeAgents.filter((agent) => agent.changedFiles.length > 0 && !agent.applied);
  const canCompare = worktreeAgents.length >= 2;
  const total = group.agents.length;
  const done = group.agents.filter((agent) => agent.status === "completed").length;
  const recalled = group.agents.filter((agent) => agent.status === "recalled").length;
  const running = group.agents.filter((agent) => agent.status === "running").length;
  const queued = group.agents.filter((agent) => agent.status === "queued").length;
  const failed = group.agents.filter((agent) => ["failed", "aborted", "skipped"].includes(agent.status)).length;
  const cancelled = group.agents.filter((agent) => agent.status === "cancelled").length;
  const resolved = done + recalled + failed + cancelled;
  const workspaceShort = basenameOf(group.cwd);
  const progressPct = total > 0 ? Math.round((resolved / total) * 100) : 0;
  const progressValue = Number.isFinite(progressPct) ? Math.max(0, Math.min(100, progressPct)) : 0;

  const copyGroupSummary = async () => {
    const lines = [
      `# Swarm group: ${group.title}`,
      "",
      `- Status: ${group.status}${group.partial ? " (partial)" : ""}${group.awaitingDecision ? " (needs decision)" : ""}`,
      `- Workspace: ${group.cwd}`,
      `- Created: ${new Date(group.createdAt).toISOString()}`,
      `- Tokens: ${formatNumber(group.tokens.total)} · cost: ${formatCost(group.cost)}`,
      `- Agents: ${done}/${total} done, ${recalled} recalled, ${failed} failed, ${running} running, ${queued} queued`,
      "",
      "| Agent | Role | Status | Tokens | Cost | Changed files |",
      "| --- | --- | --- | --- | --- | --- |",
      ...group.agents.map((agent) => `| ${(agent.displayName || agent.id).replace(/\|/g, "/")} | ${agent.role || "worker"} | ${agent.status} | ${formatNumber(agent.tokens?.total || 0)} | ${formatCost(agent.cost || 0)} | ${(agent.changedFiles || []).join(", ") || "—"} |`),
      ...(group.error ? ["", `Error: ${group.error}`] : []),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setSummaryCopied(true);
      setTimeout(() => setSummaryCopied(false), 1600);
      pushToast("Swarm summary copied", "info");
    } catch (err) {
      pushToast(`Copy failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  };

  const handleGroupApply = async () => {
    if (groupApplying || applyCandidates.length === 0) return;
    setGroupApplying(true);
    setGroupApplyError(null);
    try {
      const result = await applySwarmGroup(group.id, applyCandidates.map((agent) => agent.id));
      if (!result.ok) setGroupApplyError(result.error || "Group apply failed");
    } finally {
      setGroupApplying(false);
    }
  };

  useEffect(() => {
    if (!compareOpen) return;
    if (worktreeAgents.length >= 2) {
      setCompareA((prev) => (prev && worktreeAgents.some((agent) => agent.id === prev) ? prev : worktreeAgents[0].id));
      setCompareB((prev) => (prev && worktreeAgents.some((agent) => agent.id === prev) ? prev : worktreeAgents[1].id));
    }
  }, [compareOpen, worktreeAgents.map((agent) => agent.id).join(",")]);

  useEffect(() => {
    if (!compareOpen || !compareA || !compareB || compareA === compareB) return;
    let cancelled = false;
    setCompareLoading(true);
    void (async () => {
      try {
        const [a, b] = await Promise.all([diffSwarmAgent(group.id, compareA), diffSwarmAgent(group.id, compareB)]);
        if (!cancelled) setCompareDiffs({ [compareA]: a, [compareB]: b });
      } finally {
        if (!cancelled) setCompareLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [compareOpen, compareA, compareB, group.id]);

  const compareFiles = (() => {
    const a = compareDiffs[compareA];
    const b = compareDiffs[compareB];
    if (!a && !b) return [];
    const fileMap = new Map<string, { a?: string; b?: string }>();
    for (const file of parseFileDiffs(a?.diff || "")) {
      fileMap.set(file.file, { ...(fileMap.get(file.file) || {}), a: file.diff });
    }
    for (const file of parseFileDiffs(b?.diff || "")) {
      fileMap.set(file.file, { ...(fileMap.get(file.file) || {}), b: file.diff });
    }
    return [...fileMap.entries()].map(([file, docs]) => ({ file, ...docs }));
  })();

  return (
    <section className={`swarm-group status-${group.status}`}>
      <div className="swarm-group-head">
        <div className="swarm-group-heading">
          <span className="swarm-group-glyph">
            <StatusGlyph status={group.status} size={17} />
          </span>
          <div className="swarm-group-title-wrap">
            <div className="swarm-group-title-row">
              <span className="swarm-group-title">{group.title}</span>
              {isCurrentChat && <span className="swarm-current-tag">This chat</span>}
              <span className="swarm-group-id" title={group.id}>
                {group.id.replace(/^swarm-/, "")}
              </span>
            </div>
            <div
              className="swarm-group-sub"
              title={`${group.cwd} · ${formatTime(group.createdAt)} · concurrency ${group.concurrency}${group.tokenBudget != null ? ` · budget ${formatNumber(group.tokenBudget)} tok` : ""}${group.costBudgetUsd != null ? ` · budget ${formatCost(group.costBudgetUsd)}` : ""}`}
            >
              <span>
                {done}/{total} done
                {recalled > 0 ? ` · ${recalled} recalled` : ""}
                {running > 0 ? ` · ${running} running` : ""}
                {queued > 0 ? ` · ${queued} queued` : ""}
                {failed > 0 ? ` · ${failed} failed` : ""}
              </span>
            </div>
          </div>
        </div>
        <div className="swarm-group-side">
          <div className="swarm-group-metrics">
            {group.tokens.total > 0 && <span>{formatNumber(group.tokens.total)} tok</span>}
            {group.cost > 0 && <span>{formatCost(group.cost)}</span>}
            {group.awaitingDecision && <span className="swarm-decision-chip"><IconAlertTriangle size={12} /> Needs decision</span>}
            {group.partial && !group.awaitingDecision && <span className="swarm-partial-chip">Partial</span>}
            <span className={`swarm-status-text status-${group.status}`}>{STATUS_LABEL[group.status] || group.status}</span>
          </div>
          {applyCandidates.length > 0 && (
            <button
              type="button"
              className="btn btn-primary btn-small swarm-group-apply"
              onClick={() => void handleGroupApply()}
              disabled={groupApplying}
              title={`Apply worktree changes from ${applyCandidates.length} subagent${applyCandidates.length === 1 ? "" : "s"} (conflict pre-check + safety snapshot)`}
            >
              {groupApplying ? <Spinner size={13} /> : <IconCheck size={13} />} Apply all ({applyCandidates.length})
            </button>
          )}
          {canCompare && (
            <button
              type="button"
              className="btn btn-ghost btn-small swarm-group-compare-btn"
              onClick={() => setCompareOpen((value) => !value)}
              aria-expanded={compareOpen}
              title="Compare two subagents side by side"
            >
              <IconArrowsExchange size={13} /> Compare
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-small swarm-group-copy-btn"
            onClick={() => void copyGroupSummary()}
            title="Copy a Markdown summary of this swarm (status, tokens, cost, changed files)"
          >
            <IconCopy size={13} /> {summaryCopied ? "Copied" : "Copy summary"}
          </button>
          {group.status === "running" && (
            <button
              type="button"
              className="btn btn-ghost btn-small swarm-danger-btn"
              onClick={() => void cancelSwarmGroup(group.id)}
              title="Stop all agents in this swarm"
            >
              <IconPlayerStop size={13} /> Stop swarm
            </button>
          )}
        </div>
      </div>

      <ProgressBar
        bare
        barAs="span"
        className="swarm-progress-track"
        value={progressValue}
        role="progressbar"
        aria-label={`${group.title}: ${resolved} of ${total} resolved`}
        aria-valuetext={`${done} done, ${recalled} recalled, ${failed} failed, ${cancelled} cancelled, ${running} running, ${queued} queued`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressValue}
      />

      {group.error && (
        <div className="swarm-group-error">
          <IconAlertTriangle size={14} />
          <span>{group.error}</span>
        </div>
      )}
      {groupApplyError && (
        <div className="swarm-group-error swarm-group-apply-error">
          <IconAlertTriangle size={14} />
          <span>{groupApplyError}</span>
        </div>
      )}
      {compareOpen && canCompare && (
        <div className="swarm-compare">
          <div className="swarm-compare-head">
            <div className="swarm-compare-title"><IconArrowsExchange size={14} /> Compare subagents</div>
            <div className="swarm-compare-controls">
              <label>
                <span>A</span>
                <HarnessSelect
                  ariaLabel="Compare agent A"
                  value={compareA}
                  onChange={setCompareA}
                  options={worktreeAgents.map((agent) => ({
                    value: agent.id,
                    label: `${agent.displayName || agent.id} [${agent.id}]`,
                  }))}
                />
              </label>
              <label>
                <span>B</span>
                <HarnessSelect
                  ariaLabel="Compare agent B"
                  value={compareB}
                  onChange={setCompareB}
                  options={worktreeAgents.map((agent) => ({
                    value: agent.id,
                    label: `${agent.displayName || agent.id} [${agent.id}]`,
                  }))}
                />
              </label>
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setCompareOpen(false)}>Close</button>
            </div>
          </div>
          {compareA === compareB && <div className="swarm-compare-hint">Pick two different subagents to compare.</div>}
          {compareA !== compareB && compareLoading && !compareDiffs[compareA] && !compareDiffs[compareB] && (
            <div className="swarm-review-loading"><Spinner size={14} /> Loading worktree diffs…</div>
          )}
          {compareA !== compareB && compareFiles.length > 0 && (
            <div className="swarm-compare-files">
              {compareFiles.map((item) => (
                <div key={item.file} className="swarm-compare-file">
                  <div className="swarm-review-file-head">
                    <code className="swarm-review-file-path">{item.file}</code>
                    <span className="swarm-review-file-stat">
                      {item.a ? "A changed · " : "A unchanged · "}
                      {item.b ? "B changed" : "B unchanged"}
                    </span>
                  </div>
                  <div className="swarm-compare-grid">
                    <div className="swarm-compare-side side-a">
                      <div className="swarm-compare-side-label">A · {worktreeAgents.find((agent) => agent.id === compareA)?.displayName || compareA}</div>
                      {item.a ? <DiffViewer diff={item.a} binary={false} truncated={false} /> : <div className="swarm-compare-empty">No changes in file</div>}
                    </div>
                    <div className="swarm-compare-side side-b">
                      <div className="swarm-compare-side-label">B · {worktreeAgents.find((agent) => agent.id === compareB)?.displayName || compareB}</div>
                      {item.b ? <DiffViewer diff={item.b} binary={false} truncated={false} /> : <div className="swarm-compare-empty">No changes in file</div>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="swarm-review-footer">Review only — changes are not applied to the workspace</div>
        </div>
      )}

      <div className="swarm-agents">
        {group.agents.map((agent) => (
          <SwarmAgentRow
            key={agent.id}
            agent={agent}
            group={group}
            workspaceShort={workspaceShort}
            initiallyOpen={focusAgentKey === `${group.id}:${agent.id}`}
            focused={focusAgentKey === `${group.id}:${agent.id}`}
          />
        ))}
      </div>
    </section>
  );
}

type SwarmView = "list" | "board" | "office";

export interface SwarmPanelProps {
  initialView?: SwarmView;
  initialGroupId?: string;
  initialAgentId?: string;
}

export function SwarmPanel({ initialView, initialGroupId, initialAgentId }: SwarmPanelProps = {}) {
  const groups = useApp((s) => s.swarmGroups);
  const swarmModeActive = useApp((s) => s.swarmModeActive);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const refreshSwarm = useApp((s) => s.refreshSwarm);
  const setSwarmMode = useApp((s) => s.setSwarmMode);
  const cancelAllSwarms = useApp((s) => s.cancelAllSwarms);
  const extendSwarmAgent = useApp((s) => s.extendSwarmAgent);
  const recallSwarmAgent = useApp((s) => s.recallSwarmAgent);
  const setModal = useApp((s) => s.setModal);
  const [filter, setFilter] = useState<SwarmFilter>("all");
  const [view, setView] = useState<SwarmView>(initialView || "list");
  const [focusedAgentKey, setFocusedAgentKey] = useState<string | null>(
    initialGroupId && initialAgentId ? `${initialGroupId}:${initialAgentId}` : null,
  );
  const [selectedBoardGroup, setSelectedBoardGroup] = useState<string | null>(initialGroupId || null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    void refreshSwarm();
  }, [refreshSwarm]);

  useEffect(() => {
    if (initialView) setView(initialView);
    if (initialGroupId) setSelectedBoardGroup(initialGroupId);
    if (initialGroupId && initialAgentId) setFocusedAgentKey(`${initialGroupId}:${initialAgentId}`);
  }, [initialView, initialGroupId, initialAgentId]);

  const stats = useMemo(() => {
    let runningGroups = 0;
    let activeAgents = 0;
    let totalAgents = 0;
    let tokens = 0;
    let cost = 0;
    for (const group of groups) {
      if (group.status === "running") runningGroups += 1;
      totalAgents += group.agents.length;
      activeAgents += group.agents.filter((agent) => agent.status === "running" || agent.status === "queued").length;
      tokens += group.tokens.total;
      cost += group.cost;
    }
    return { runningGroups, activeAgents, totalAgents, tokens, cost };
  }, [groups]);

  const counts = useMemo(() => {
    const running = groups.filter((group) => group.status === "running").length;
    return { all: groups.length, running, done: groups.length - running };
  }, [groups]);

  const filtered = useMemo(() => {
    if (filter === "running") return groups.filter((group) => group.status === "running");
    if (filter === "done") return groups.filter((group) => group.status !== "running");
    return groups;
  }, [groups, filter]);

  const awaitingAgents = useMemo(() => {
    const out: Array<{ group: SwarmGroupState; agent: SwarmAgentState }> = [];
    for (const group of groups) {
      for (const agent of group.agents) {
        if (agent.awaitingDecision) out.push({ group, agent });
      }
    }
    return out;
  }, [groups]);

  const focusAgentInList = (groupId: string, agentId: string) => {
    setSelectedBoardGroup(groupId);
    setFocusedAgentKey(`${groupId}:${agentId}`);
    setView("list");
  };

  const openOfficeAgent = (groupId: string, agentId: string) => {
    setModal({ kind: "swarm", payload: { view: "office", groupId, agentId } });
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    await refreshSwarm();
    setRefreshing(false);
  };

  const isCurrentChat = (group: SwarmGroupState) =>
    Boolean(
      (activeSessionPath && group.sessionPath && group.sessionPath === activeSessionPath) ||
        (activeSessionId && group.sessionId && group.sessionId === activeSessionId),
    );

  return (
    <div className="swarm-panel">
      <div className="swarm-hero">
        <div className="swarm-hero-main">
          <span className="swarm-hero-icon">
            <IconSitemap size={20} />
          </span>
          <div className="swarm-hero-title">Mission Control</div>
        </div>
        <div className="swarm-hero-actions">
          <button
            type="button"
            className={`swarm-mode-btn ${swarmModeActive ? "is-on" : ""}`}
            onClick={() => void setSwarmMode(!swarmModeActive)}
            title={
              swarmModeActive
                ? "Swarm mode is on — the agent proactively delegates independent work. Click to turn off."
                : "Turn on Swarm mode so the agent proactively delegates independent work to subagents."
            }
            aria-pressed={swarmModeActive}
          >
            <span className="swarm-mode-dot" />
            <span>Swarm mode</span>
            <span className="swarm-mode-state">{swarmModeActive ? "On" : "Off"}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void handleRefresh()}
            title="Refresh swarm state"
            aria-label="Refresh swarm state"
          >
            {refreshing ? <Spinner size={15} /> : <IconRefresh size={15} />}
          </button>
          {stats.runningGroups > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-small swarm-danger-btn"
              onClick={() => void cancelAllSwarms()}
              title="Stop every running subagent"
            >
              <IconPlayerStop size={14} /> Stop all
            </button>
          )}
        </div>
      </div>

      <div className="swarm-stats-row">
        <div className="swarm-stat">
          <span className="swarm-stat-label">Groups</span>
          <span className="swarm-stat-value">{groups.length}</span>
        </div>
        <div className="swarm-stat">
          <span className="swarm-stat-label">Active</span>
          <span className="swarm-stat-value">
            {stats.activeAgents}
            <small>/{stats.totalAgents} agents</small>
          </span>
        </div>
        <div className="swarm-stat">
          <span className="swarm-stat-label">Tokens</span>
          <span className="swarm-stat-value">{formatNumber(stats.tokens)}</span>
        </div>
        <div className="swarm-stat">
          <span className="swarm-stat-label">Cost</span>
          <span className="swarm-stat-value">{formatCost(stats.cost)}</span>
        </div>
      </div>

      <div className="swarm-toolbar">
        <div className="segmented swarm-filter" role="tablist" aria-label="Swarm runs filter">
          {(
            [
              ["all", "All"],
              ["running", "Running"],
              ["done", "Done"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              className={filter === value ? "is-active" : ""}
              onClick={() => setFilter(value)}
            >
              {label} <span className="swarm-filter-count">{counts[value]}</span>
            </button>
          ))}
        </div>
        <div className="segmented swarm-view-switch" role="tablist" aria-label="Swarm view">
          {(
            [
              ["list", "List"],
              ["board", "Board"],
              ["office", "Office"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={view === value}
              className={view === value ? "is-active" : ""}
              onClick={() => setView(value)}
            >
              {value === "board" ? <IconSitemap size={13} /> : value === "office" ? <IconActivity size={13} /> : null}
              {label}
            </button>
          ))}
        </div>
      </div>

      {awaitingAgents.length > 0 && (
        <div className="swarm-attention-bar" role="status" aria-label="Subagents needing a decision">
          <div className="swarm-attention-head">
            <IconAlertTriangle size={15} />
            <span>Needs decision</span>
            <span className="swarm-attention-count">{awaitingAgents.length}</span>
          </div>
          <div className="swarm-attention-items">
            {awaitingAgents.map(({ group, agent }) => (
              <div key={`${group.id}:${agent.id}`} className="swarm-attention-item">
                <button
                  type="button"
                  className="swarm-attention-who"
                  onClick={() => openOfficeAgent(group.id, agent.id)}
                  title="Open this subagent in Nook Office"
                >
                  {agent.displayName || agent.id}
                  <span className="swarm-agent-id">{agent.id}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small swarm-attention-extend"
                  onClick={() => void extendSwarmAgent(group.id, agent.id)}
                  title="Extend soft deadline by 5 minutes"
                >
                  <IconClockPlus size={12} /> Extend
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-small swarm-attention-recall"
                  onClick={() => void recallSwarmAgent(group.id, agent.id)}
                  title="Recall partial result"
                >
                  <IconArrowBackUp size={12} /> Recall
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className={`swarm-scroll view-${view}`}>
        {view === "office" ? (
          <NookOffice
            groups={groups}
            initialGroupId={initialGroupId}
            initialAgentId={initialAgentId}
            onOpenList={focusAgentInList}
          />
        ) : view === "board" ? (
          <SwarmBoard
            groups={filtered}
            initialGroupId={initialGroupId}
            selectedGroupId={selectedBoardGroup}
            onSelectGroup={(groupId) => setSelectedBoardGroup(groupId || null)}
            onFocusAgent={focusAgentInList}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            unstyled
            className="swarm-empty"
            icon={
              <div className="swarm-empty-icon">
                <IconSitemap size={26} />
              </div>
            }
            title={groups.length === 0 ? "No swarm runs yet" : "No runs match this filter"}
            titleClassName="swarm-empty-title"
            action={
              !swarmModeActive ? (
                <button type="button" className="btn btn-primary btn-small swarm-empty-action" onClick={() => void setSwarmMode(true)}>
                  <IconSitemap size={14} /> Turn on Swarm mode
                </button>
              ) : undefined
            }
          >
            <p className="swarm-empty-text">
              Ask the agent to delegate focused work with <code>subagent</code> or run a DAG of tasks with{" "}
              <code>swarm</code>. Each child gets its own Pi session; changes from coder and tester roles stay in an
              isolated git worktree unless shared isolation is requested explicitly.
            </p>
            <div className="swarm-role-grid">
              {ROLE_GUIDE.map((item) => (
                <div key={item.role} className="swarm-role-card">
                  <div className="swarm-role-card-head">
                    <span className="swarm-role-card-icon">{item.icon}</span>
                    <span className="swarm-role-card-name">{item.role}</span>
                  </div>
                  <div className="swarm-role-card-text">{item.summary}</div>
                </div>
              ))}
            </div>
          </EmptyState>
        ) : (
          <div className="swarm-groups">
            {filtered.map((group) => (
              <SwarmGroupCard key={group.id} group={group} isCurrentChat={isCurrentChat(group)} focusAgentKey={focusedAgentKey} />
            ))}
          </div>
        )}
        <div className="swarm-footnote">
          <IconShieldCheck size={13} />
          <span>
            Child sessions live under <code>sessions/swarm</code> and stay out of the sidebar · nested spawning is off ·
            concurrency cap 8 · worktrees are removed after each run · <code>/swarm [on|off|status|roles|stop]</code>
          </span>
        </div>
      </div>
    </div>
  );
}
