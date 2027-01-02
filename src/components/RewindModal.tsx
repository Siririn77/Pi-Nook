import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowLeft,
  IconArrowRight,
  IconArrowsExchange,
  IconCheck,
  IconFileDiff,
  IconFileText,
  IconGitCompare,
  IconHistory,
  IconPencil,
  IconRefresh,
  IconTerminal2,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { CheckpointDiff, CheckpointInfo, CheckpointPairDiff } from "../types";
import { formatDateTimeFull, formatTime } from "../lib/format";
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
  return formatDateTimeFull(ts);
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
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(() => new Set());
  const [compareMode, setCompareMode] = useState(false);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [pairDiff, setPairDiff] = useState<CheckpointPairDiff | null>(null);
  const [pairLoading, setPairLoading] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  const loadSeq = useRef(0);
  const diffSeq = useRef(0);
  const pairSeq = useRef(0);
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
    setSelectedFiles(new Set());
  }, [selectedId]);

  useEffect(() => {
    if (compareId && checkpoints.length && !checkpoints.some((item) => item.id === compareId)) {
      setCompareId(null);
    }
  }, [checkpoints, compareId]);

  useEffect(() => {
    if (!compareMode || !compareId || !selectedId || compareId === selectedId) {
      setPairDiff(null);
      setPairError(null);
      setPairLoading(false);
      return;
    }
    const seq = ++pairSeq.current;
    setPairDiff(null);
    setPairError(null);
    setPairLoading(true);
    void window.piDesktop.checkpoints
      .diffPair({ fromId: selectedId, toId: compareId })
      .then((result) => {
        if (seq !== pairSeq.current) return;
        setPairDiff(result);
      })
      .catch((err) => {
        if (seq !== pairSeq.current) return;
        setPairDiff(null);
        setPairError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === pairSeq.current) setPairLoading(false);
      });
  }, [compareMode, selectedId, compareId]);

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
        setSelectedFiles(new Set());
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [checkpoints, close]);

  const selected = useMemo(() => checkpoints.find((item) => item.id === selectedId) || null, [checkpoints, selectedId]);
  const selectedIndex = useMemo(() => checkpoints.findIndex((item) => item.id === selectedId), [checkpoints, selectedId]);
  const compareCheckpoint = useMemo(
    () => (compareId ? checkpoints.find((item) => item.id === compareId) || null : null),
    [checkpoints, compareId],
  );
  const blockedReason = compacting ? "Compacting context — wait for it to finish" : busy ? "Stop the current run to restore files" : null;
  const selectedFileCount = selectedFiles.size;
  const allFilesSelected = Boolean(
    selected && selected.files.length > 0 && selected.files.every((file) => selectedFiles.has(file.path)),
  );

  const stepSelection = (delta: number) => {
    if (!checkpoints.length) return;
    const index = checkpoints.findIndex((item) => item.id === selectedRef.current);
    const next = checkpoints[Math.min(checkpoints.length - 1, Math.max(0, (index < 0 ? 0 : index) + delta))];
    if (next && next.id !== selectedRef.current) {
      setSelectedId(next.id);
      setConfirming(false);
      setSelectedFiles(new Set());
    }
  };

  const handleTimelineClick = (id: string) => {
    if (compareMode) {
      if (id === selectedRef.current) return;
      setCompareId(id);
      return;
    }
    setSelectedId(id);
    setConfirming(false);
  };

  const toggleCompare = () => {
    setCompareMode((active) => {
      const next = !active;
      if (!next) setCompareId(null);
      return next;
    });
    setConfirming(false);
  };

  const swapCompare = () => {
    if (!compareId || !selectedId) return;
    const from = selectedId;
    setSelectedId(compareId);
    setCompareId(from);
    setConfirming(false);
    setSelectedFiles(new Set());
  };

  const toggleFile = (filePath: string) => {
    setSelectedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const selectAllFiles = () => {
    if (!selected) return;
    setSelectedFiles(new Set(selected.files.map((file) => file.path)));
  };

  const clearSelectedFiles = () => setSelectedFiles(new Set());

  const handleRestore = async () => {
    if (!selected || restoring || blockedReason) return;
    const files = selectedFiles.size > 0 ? Array.from(selectedFiles) : undefined;
    setRestoring(true);
    try {
      const result = await restoreCheckpoint(selected.id, files);
      if (result) {
        setConfirming(false);
        setSelectedFiles(new Set());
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
                      className={`rewind-item ${active ? "is-selected" : ""}${cp.id === compareId ? " is-compare-b" : ""}`}
                      onClick={() => handleTimelineClick(cp.id)}
                      title={`${cp.label} · ${fullDate(cp.createdAt)}${cp.restoredFromLabel ? ` · safety snapshot before restoring ${cp.restoredFromLabel}` : ""}`}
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
                      {compareMode && active ? <span className="rewind-compare-pill">A</span> : null}
                      {compareMode && cp.id === compareId ? <span className="rewind-compare-pill">B</span> : null}
                      {cp.restoredFromId ? <span className="rewind-item-pill" title={`Safety snapshot before restoring ${cp.restoredFromLabel || cp.restoredFromId}`}>safety</span> : null}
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
                      className="btn btn-ghost btn-small"
                      onClick={() => stepSelection(-1)}
                      disabled={selectedIndex <= 0}
                      title="Previous checkpoint (↑)"
                      aria-label="Previous checkpoint"
                    >
                      <IconArrowLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => stepSelection(1)}
                      disabled={selectedIndex < 0 || selectedIndex >= checkpoints.length - 1}
                      title="Next checkpoint (↓)"
                      aria-label="Next checkpoint"
                    >
                      <IconArrowRight size={14} />
                    </button>
                    <button
                      type="button"
                      className={`btn btn-small ${compareMode ? "btn-primary" : "btn-ghost"}`}
                      onClick={toggleCompare}
                      aria-pressed={compareMode}
                      title="Compare two checkpoints (A ↔ B)"
                    >
                      <IconGitCompare size={14} /> {compareMode ? "Comparing" : "Compare"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-small"
                      onClick={() => setConfirming(true)}
                      disabled={Boolean(blockedReason) || restoring || deleting}
                      title={
                        blockedReason ||
                        (selectedFileCount > 0
                          ? `Restore ${selectedFileCount} selected file${selectedFileCount === 1 ? "" : "s"} to this checkpoint (a safety snapshot is created first)`
                          : "Restore workspace files to this checkpoint (a safety snapshot is created first)")
                      }
                    >
                      <IconArrowBackUp size={14} /> {selectedFileCount > 0 ? `Restore selected (${selectedFileCount})` : "Restore files"}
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

                {compareMode && (
                  <div className="rewind-compare-bar" role="status">
                    <span>
                      Comparing <strong>A · {selected.label}</strong> →{" "}
                      {compareCheckpoint ? (
                        <strong>B · {compareCheckpoint.label}</strong>
                      ) : (
                        <span>pick checkpoint B on the timeline</span>
                      )}
                    </span>
                    <div className="rewind-compare-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-small"
                        onClick={swapCompare}
                        disabled={!compareCheckpoint}
                        title="Swap A and B"
                      >
                        <IconArrowsExchange size={14} /> Swap
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-small"
                        onClick={() => {
                          setCompareMode(false);
                          setCompareId(null);
                        }}
                      >
                        Exit compare
                      </button>
                    </div>
                  </div>
                )}
                {selected.restoredFromLabel && (
                  <div className="rewind-restored-note">
                    <IconHistory size={13} /> Safety snapshot before restoring {selected.restoredFromLabel}
                  </div>
                )}
                {confirming && (
                  <div className="rewind-confirm" role="alertdialog" aria-label="Confirm restore">
                    <div className="rewind-confirm-text">
                      {selectedFileCount > 0 ? (
                        <>
                          <strong>
                            Restore {selectedFileCount} selected file{selectedFileCount === 1 ? "" : "s"} to this checkpoint?
                          </strong>
                          <span>
                            Only the selected files are replaced; other workspace files stay as they are. A safety snapshot of the
                            current workspace is created first. Ignored files are never touched.
                          </span>
                        </>
                      ) : (
                        <>
                          <strong>Restore files to this checkpoint?</strong>
                          <span>
                            Current workspace files are snapshotted first as a safety checkpoint, then replaced with the snapshot from{" "}
                            {formatClock(selected.createdAt)}. Ignored files are never touched.
                          </span>
                        </>
                      )}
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
                        {restoring
                          ? "Restoring…"
                          : selectedFileCount > 0
                            ? `Restore ${selectedFileCount} file${selectedFileCount === 1 ? "" : "s"}`
                            : "Restore files"}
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
                      {selected.files.length > 0 && (
                        <span className="rewind-file-controls">
                          <button
                            type="button"
                            className="rewind-file-control-btn"
                            onClick={allFilesSelected ? clearSelectedFiles : selectAllFiles}
                          >
                            {allFilesSelected ? "Clear" : "Select all"}
                          </button>
                          {selectedFileCount > 0 && <span>{selectedFileCount} selected</span>}
                        </span>
                      )}
                    </span>
                  </div>
                  {selected.files.length === 0 ? (
                    <div className="rewind-files-empty">Working tree matched HEAD at this point.</div>
                  ) : (
                    <div className={`rewind-file-list ${selected.files.length > 0 ? "is-selectable" : ""}`}>
                      {selected.files.map((file) => {
                        const checked = selectedFiles.has(file.path);
                        return (
                          <label
                            key={file.path}
                            className={`rewind-file-check ${checked ? "is-checked" : ""}`}
                            title={`${statusLabel(file.status)} ${file.path}`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleFile(file.path)}
                              aria-label={`Select ${file.path}`}
                            />
                            <span className={`rewind-file-status is-${file.status}`}>{file.status}</span>
                            <span className="rewind-file-path">{file.path}</span>
                            {file.additions != null && <span className="rewind-stat-add">+{file.additions}</span>}
                            {file.deletions != null && <span className="rewind-stat-del">-{file.deletions}</span>}
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="rewind-diff-block">
                  <div className="rewind-section-label">
                    {compareMode && compareCheckpoint
                      ? `Changes from A (${selected.label}) to B (${compareCheckpoint.label})`
                      : "Changes from this checkpoint to current workspace"}
                    {compareMode && compareCheckpoint && pairDiff && !pairLoading && !pairError && (
                      <span className="rewind-section-stats">
                        {pairDiff.binary ? "binary" : pairDiff.diff.trim() ? "diff" : "identical"}
                        {pairDiff.truncated ? " · truncated" : ""}
                      </span>
                    )}
                    {!compareMode && diff && !diffLoading && !diffError && (
                      <span className="rewind-section-stats">
                        {diff.files.length} file{diff.files.length === 1 ? "" : "s"}
                        {diff.binary ? " · binary" : ""}
                      </span>
                    )}
                  </div>
                  <div className="rewind-diff-scroll">
                    {compareMode ? (
                      !compareCheckpoint ? (
                        <div className="rewind-empty-inline">Pick checkpoint B on the timeline to compare A ↔ B.</div>
                      ) : pairLoading ? (
                        <div className="rewind-empty-inline">Comparing checkpoints…</div>
                      ) : pairError ? (
                        <div className="rewind-empty-inline is-error">
                          <IconAlertTriangle size={15} /> {pairError}
                        </div>
                      ) : !pairDiff ? (
                        <div className="rewind-empty-inline">No comparison yet.</div>
                      ) : !pairDiff.diff.trim() ? (
                        <div className="rewind-empty-inline">
                          <IconCheck size={15} /> Checkpoints A and B are identical.
                        </div>
                      ) : (
                        <DiffViewer
                          diff={pairDiff.diff}
                          binary={pairDiff.binary && !pairDiff.diff.includes("@@")}
                          truncated={pairDiff.truncated}
                        />
                      )
                    ) : diffLoading ? (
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
