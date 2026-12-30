import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconCheck,
  IconFileDiff,
  IconFileText,
  IconHistory,
  IconPencil,
  IconRefresh,
  IconTerminal2,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { CheckpointDiff, CheckpointInfo } from "../types";
import { formatTime } from "../lib/format";
import { DiffViewer } from "./GitPanel";

function toolIcon(toolName?: string) {
  if (toolName === "edit") return <IconPencil size={14} />;
  if (toolName === "write") return <IconFileText size={14} />;
  if (toolName === "bash") return <IconTerminal2 size={14} />;
  if (toolName === "restore") return <IconArrowBackUp size={14} />;
  if (toolName === "swarm-apply") return <IconFileDiff size={14} />;
  return <IconHistory size={14} />;
}

function formatClock(ts: number): string {
  return formatTime(new Date(ts).toISOString());
}

function fullDate(ts: number): string {
  return new Date(ts).toLocaleString();
}

function statusLabel(status: string): string {
  return status === "A" ? "added" : status === "D" ? "deleted" : status === "R" ? "renamed" : status === "C" ? "copied" : "modified";
}

export function RewindModal() {
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const cwd = useApp((s) => s.cwd);
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const restoreCheckpoint = useApp((s) => s.restoreCheckpoint);
  const deleteCheckpoint = useApp((s) => s.deleteCheckpoint);
  const initialCheckpointId = typeof modal?.payload?.checkpointId === "string" ? modal.payload.checkpointId : null;

  const [checkpoints, setCheckpoints] = useState<CheckpointInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialCheckpointId);
  const [diff, setDiff] = useState<CheckpointDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadSeq = useRef(0);
  const diffSeq = useRef(0);
  const preferredRef = useRef<string | null>(initialCheckpointId);
  const selectedRef = useRef<string | null>(initialCheckpointId);

  selectedRef.current = selectedId;

  const close = useCallback(() => setModal(null), [setModal]);

  const loadCheckpoints = useCallback(
    async (preferred?: string | null) => {
      const seq = ++loadSeq.current;
      setLoading(true);
      setError(null);
      try {
        const list = await window.piDesktop.checkpoints.list({ cwd });
        if (seq !== loadSeq.current) return;
        const sorted = Array.isArray(list) ? list : [];
        setCheckpoints(sorted);
        const wanted = preferred || preferredRef.current || selectedRef.current;
        const next = (wanted && sorted.find((item) => item.id === wanted)?.id) || sorted[0]?.id || null;
        if (next !== selectedRef.current) {
          setSelectedId(next);
          setConfirming(false);
        }
        if (!sorted.length) {
          setDiff(null);
          setDiffError(null);
        }
        preferredRef.current = null;
      } catch (err) {
        if (seq !== loadSeq.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [cwd],
  );

  useEffect(() => {
    void loadCheckpoints(initialCheckpointId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd]);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = window.piDesktop.checkpoints.onChanged?.(() => {
        void loadCheckpoints();
      });
    } catch {}
    return () => {
      try {
        unsubscribe?.();
      } catch {}
    };
  }, [loadCheckpoints]);

  useEffect(() => {
    if (!selectedId) {
      setDiff(null);
      setDiffError(null);
      return;
    }
    const seq = ++diffSeq.current;
    setDiffLoading(true);
    setDiffError(null);
    void window.piDesktop.checkpoints
      .diff(selectedId)
      .then((result) => {
        if (seq !== diffSeq.current) return;
        setDiff(result);
      })
      .catch((err) => {
        if (seq !== diffSeq.current) return;
        setDiff(null);
        setDiffError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === diffSeq.current) setDiffLoading(false);
      });
  }, [selectedId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (!checkpoints.length) return;
      event.preventDefault();
      const index = checkpoints.findIndex((item) => item.id === selectedRef.current);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = checkpoints[Math.min(checkpoints.length - 1, Math.max(0, (index < 0 ? 0 : index) + delta))];
      if (next && next.id !== selectedRef.current) {
        setSelectedId(next.id);
        setConfirming(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [checkpoints, close]);

  const selected = useMemo(() => checkpoints.find((item) => item.id === selectedId) || null, [checkpoints, selectedId]);
  const blockedReason = compacting ? "Compacting context — wait for it to finish" : busy ? "Stop the current run to restore files" : null;

  const handleRestore = async () => {
    if (!selected || restoring || blockedReason) return;
    setRestoring(true);
    try {
      const result = await restoreCheckpoint(selected.id);
      if (result) {
        setConfirming(false);
        preferredRef.current = selected.id;
        await loadCheckpoints(selected.id);
      }
    } finally {
      setRestoring(false);
    }
  };

  const handleDelete = async () => {
    if (!selected || deleting || restoring) return;
    setDeleting(true);
    try {
      const ok = await deleteCheckpoint(selected.id);
      if (ok) {
        setConfirming(false);
        preferredRef.current = null;
        await loadCheckpoints(null);
      }
    } finally {
      setDeleting(false);
    }
  };

  const totalAdds = selected ? selected.additions : 0;
  const totalDels = selected ? selected.deletions : 0;

  return (
    <div className="modal-overlay rewind-overlay" onClick={close}>
      <div
        className="modal-card modal-xlarge rewind-modal"
        role="dialog"
        aria-modal="true"
        aria-label="File checkpoints"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <div className="modal-title">Rewind</div>
            <div className="modal-subtitle">Shadow Git snapshots captured before file edits — restore files without losing history</div>
          </div>
          <div className="rewind-head-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label="Refresh checkpoints"
              title="Refresh checkpoints"
              onClick={() => void loadCheckpoints()}
              disabled={loading}
            >
              <IconRefresh size={16} />
            </button>
            <button type="button" className="icon-btn" onClick={close} aria-label="Close rewind">
              <IconX size={17} />
            </button>
          </div>
        </div>

        <div className="rewind-layout">
          <aside className="rewind-timeline" aria-label="Checkpoint timeline">
            <div className="rewind-timeline-head">
              <span>File checkpoints</span>
              <span className="rewind-count">{checkpoints.length}</span>
            </div>
            {loading && checkpoints.length === 0 ? (
              <div className="rewind-empty">
                <IconHistory size={22} />
                <span>Loading checkpoints…</span>
              </div>
            ) : error ? (
              <div className="rewind-empty is-error">
                <IconAlertTriangle size={20} />
                <span>{error}</span>
              </div>
            ) : checkpoints.length === 0 ? (
              <div className="rewind-empty">
                <IconHistory size={22} />
                <div>
                  <div className="rewind-empty-title">No file checkpoints yet</div>
                  <div className="rewind-empty-text">
                    Pi Nook captures a shadow Git snapshot before edit, write and mutating bash calls. Snapshots appear here.
                  </div>
                </div>
              </div>
            ) : (
              <div className="rewind-list" role="listbox" aria-label="Checkpoints">
                {checkpoints.map((cp) => {
                  const active = cp.id === selectedId;
                  const counts = cp.fileCount;
                  return (
                    <button
                      key={cp.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`rewind-item ${active ? "is-selected" : ""}`}
                      onClick={() => {
                        setSelectedId(cp.id);
                        setConfirming(false);
                      }}
                      title={`${cp.label} · ${fullDate(cp.createdAt)}`}
                    >
                      <span className="rewind-item-icon">{toolIcon(cp.toolName)}</span>
                      <span className="rewind-item-main">
                        <span className="rewind-item-label">{cp.label}</span>
                        <span className="rewind-item-meta">
                          {formatClock(cp.createdAt)} · {cp.fileCount} file{cp.fileCount === 1 ? "" : "s"}
                          {cp.additions > 0 && <span className="rewind-stat-add">+{cp.additions}</span>}
                          {cp.deletions > 0 && <span className="rewind-stat-del">-{cp.deletions}</span>}
                        </span>
                      </span>
                      {counts === 0 ? <span className="rewind-item-pill">base</span> : null}
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          <section className="rewind-detail" aria-label="Checkpoint details">
            {!selected ? (
              <div className="rewind-empty rewind-detail-empty">
                <IconHistory size={26} />
                <div>
                  <div className="rewind-empty-title">Select a checkpoint</div>
                  <div className="rewind-empty-text">
                    Choose a point on the timeline to preview the difference against your workspace or restore files to it.
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="rewind-detail-head">
                  <div className="rewind-detail-title-row">
                    <span className="rewind-detail-icon">{toolIcon(selected.toolName)}</span>
                    <div className="rewind-detail-titles">
                      <div className="rewind-detail-title">{selected.label}</div>
                      <div className="rewind-detail-meta" title={fullDate(selected.createdAt)}>
                        {fullDate(selected.createdAt)}
                        {selected.toolName ? ` · ${selected.toolName}` : ""}
                        {selected.sessionId ? ` · session ${selected.sessionId.slice(0, 8)}` : ""}
                      </div>
                    </div>
                  </div>
                  <div className="rewind-detail-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-small"
                      onClick={() => setConfirming(true)}
                      disabled={Boolean(blockedReason) || restoring || deleting}
                      title={blockedReason || "Restore workspace files to this checkpoint (a safety snapshot is created first)"}
                    >
                      <IconArrowBackUp size={14} /> Restore files
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small rewind-delete-btn"
                      onClick={() => void handleDelete()}
                      disabled={deleting || restoring}
                      title="Delete this checkpoint (does not touch files)"
                    >
                      <IconTrash size={14} /> Delete
                    </button>
                  </div>
                </div>

                {confirming && (
                  <div className="rewind-confirm" role="alertdialog" aria-label="Confirm restore">
                    <div className="rewind-confirm-text">
                      <strong>Restore files to this checkpoint?</strong>
                      <span>
                        Current workspace files are snapshotted first as a safety checkpoint, then replaced with the snapshot from{" "}
                        {formatClock(selected.createdAt)}. Ignored files are never touched.
                      </span>
                    </div>
                    <div className="rewind-confirm-actions">
                      <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirming(false)} disabled={restoring}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-small"
                        onClick={() => void handleRestore()}
                        disabled={restoring || Boolean(blockedReason)}
                        title={blockedReason || "Restore files now"}
                      >
                        {restoring ? "Restoring…" : "Restore files"}
                      </button>
                    </div>
                  </div>
                )}
                {blockedReason && (
                  <div className="rewind-blocked-note">
                    <IconAlertTriangle size={14} /> {blockedReason}
                  </div>
                )}

                <div className="rewind-files">
                  <div className="rewind-section-label">
                    Files at this checkpoint
                    <span className="rewind-section-stats">
                      {selected.fileCount} file{selected.fileCount === 1 ? "" : "s"}
                      {totalAdds > 0 && <span className="rewind-stat-add">+{totalAdds}</span>}
                      {totalDels > 0 && <span className="rewind-stat-del">-{totalDels}</span>}
                    </span>
                  </div>
                  {selected.files.length === 0 ? (
                    <div className="rewind-files-empty">Working tree matched HEAD at this point.</div>
                  ) : (
                    <div className="rewind-file-list">
                      {selected.files.slice(0, 60).map((file) => (
                        <span key={`${file.status}:${file.path}`} className="rewind-file-chip" title={`${statusLabel(file.status)} ${file.path}`}>
                          <span className={`rewind-file-status is-${file.status}`}>{file.status}</span>
                          <span className="rewind-file-path">{file.path}</span>
                          {file.additions != null && <span className="rewind-stat-add">+{file.additions}</span>}
                          {file.deletions != null && <span className="rewind-stat-del">-{file.deletions}</span>}
                        </span>
                      ))}
                      {selected.files.length > 60 && <span className="rewind-files-more">+{selected.files.length - 60} more</span>}
                    </div>
                  )}
                </div>

                <div className="rewind-diff-block">
                  <div className="rewind-section-label">
                    Changes from this checkpoint to current workspace
                    {diff && !diffLoading && !diffError && (
                      <span className="rewind-section-stats">
                        {diff.files.length} file{diff.files.length === 1 ? "" : "s"}
                        {diff.binary ? " · binary" : ""}
                      </span>
                    )}
                  </div>
                  <div className="rewind-diff-scroll">
                    {diffLoading ? (
                      <div className="rewind-empty-inline">Comparing with workspace…</div>
                    ) : diffError ? (
                      <div className="rewind-empty-inline is-error">
                        <IconAlertTriangle size={15} /> {diffError}
                      </div>
                    ) : !diff ? (
                      <div className="rewind-empty-inline">No preview yet.</div>
                    ) : !diff.diff.trim() ? (
                      <div className="rewind-empty-inline">
                        <IconCheck size={15} /> The current workspace matches this checkpoint.
                      </div>
                    ) : (
                      <DiffViewer
                        diff={diff.diff}
                        binary={diff.binary && !diff.diff.includes("@@")}
                        truncated={diff.truncated}
                      />
                    )}
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
