import React, { useCallback, useEffect, useState } from "react";
import { IconCheck, IconEye, IconGitBranch, IconPlayerPlay, IconRefresh, IconTrash, IconX } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { isComposingEvent } from "../lib/keyboard";
import { ModalShell } from "./ModalShell";
import type { StageCompareResult, StageDiffResult, StageTake } from "../types";

export function StageModal() {
  const setModal = useApp((s) => s.setModal);
  const cwd = useApp((s) => s.cwd);
  const pushToast = useApp((s) => s.pushToast);
  const [takes, setTakes] = useState<StageTake[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [label, setLabel] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [diff, setDiff] = useState<StageDiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compare, setCompare] = useState<StageCompareResult | null>(null);
  const [comparing, setComparing] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await window.piDesktop.stage.list({ cwd });
      if (!result.ok) {
        setTakes([]);
        setError(result.error || "Unable to open Stage");
      } else {
        setTakes(result.takes);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const unsubscribe = window.piDesktop.stage.onChanged?.(() => void refresh());
    return () => unsubscribe?.();
  }, [refresh]);

  const selected = takes.find((take) => take.id === selectedId) || null;
  const stageBusy = creating || busyAction !== null;

  const create = async () => {
    if (creating || busyAction !== null) return;
    setCreating(true);
    try {
      const result = await window.piDesktop.stage.create({ cwd, label: label.trim() || undefined });
      if (!result.ok || !result.take) {
        pushToast(`Stage failed: ${result.error || "unknown error"}`, "error");
        return;
      }
      setLabel("");
      setSelectedId(result.take.id);
      pushToast(`Rehearsal started: ${result.take.label}`, "info");
      await refresh();
    } catch (err) {
      pushToast(`Stage failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setCreating(false);
    }
  };

  const toggleCompare = (take: StageTake) => {
    setCompare(null);
    setCompareIds((prev) => {
      if (prev.includes(take.id)) return prev.filter((id) => id !== take.id);
      if (prev.length >= 4) {
        pushToast("Compare supports up to 4 takes", "error");
        return prev;
      }
      return [...prev, take.id];
    });
  };

  const runCompare = async () => {
    if (compareIds.length < 2) return;
    setComparing(true);
    try {
      const result = await window.piDesktop.stage.compare(compareIds);
      if (!result.ok) pushToast(`Compare failed: ${result.error || "unknown error"}`, "error");
      setCompare(result);
    } catch (err) {
      pushToast(`Compare failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setComparing(false);
    }
  };

  const viewDiff = async (take: StageTake) => {
    setSelectedId(take.id);
    setDiffLoading(true);
    setDiff(null);
    try {
      const result = await window.piDesktop.stage.diff(take.id);
      if (!result.ok) pushToast(`Diff failed: ${result.error || "unknown error"}`, "error");
      setDiff(result);
    } catch (err) {
      pushToast(`Diff failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setDiffLoading(false);
    }
  };

  const promote = async (take: StageTake) => {
    if (creating || busyAction !== null) return;
    if (!window.confirm(`Promote "${take.label}" into the main workspace?\n\nA safety checkpoint is created before any file is written; conflicts abort the promote.`)) return;
    setBusyAction(take.id);
    try {
      const result = await window.piDesktop.stage.promote({ takeId: take.id });
      if (!result.ok) {
        pushToast(`Promote blocked: ${result.error || "unknown error"}${result.conflicts?.length ? ` (${result.conflicts.join(", ")})` : ""}`, "error");
      } else {
        pushToast(`Promoted ${result.appliedFiles.length} file(s) · safety checkpoint ${result.safetyCheckpointId ? result.safetyCheckpointId.slice(0, 10) : "created"}`, "info");
        setDiff(null);
        await refresh();
      }
    } catch (err) {
      pushToast(`Promote failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusyAction(null);
    }
  };

  const discard = async (take: StageTake) => {
    if (creating || busyAction !== null) return;
    if (!window.confirm(`Discard "${take.label}"? Its isolated worktree will be removed; the main workspace is untouched.`)) return;
    setBusyAction(take.id);
    try {
      const result = await window.piDesktop.stage.discard(take.id);
      if (!result.ok) {
        pushToast(`Discard failed: ${result.error || "unknown error"}`, "error");
      } else {
        pushToast(`Rehearsal discarded: ${take.label}`, "info");
        if (selectedId === take.id) setDiff(null);
        await refresh();
      }
    } catch (err) {
      pushToast(`Discard failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <ModalShell title="Nocturne Stage" subtitle="Rehearse in an isolated worktree · promote only when ready" size="large" onClose={() => setModal(null)}>
      <div className="stage-body">
        <div className="stage-toolbar">
          <div className="stage-start">
            <input
              className="stage-label-input"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Take label (optional)…"
              aria-label="Take label"
              spellCheck={false}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isComposingEvent(event) && !creating && !stageBusy) void create();
              }}
            />
            <button className="btn btn-accent btn-small" onClick={() => void create()} disabled={stageBusy || loading || Boolean(error)}>
              <IconPlayerPlay size={14} /> {creating ? "Starting…" : "Start rehearsal"}
            </button>
          </div>
          <button className="btn btn-ghost btn-small" onClick={() => void refresh()} disabled={loading} aria-label="Refresh Stage takes">
            <IconRefresh size={14} /> Refresh
          </button>
          <button className="btn btn-ghost btn-small" onClick={() => void runCompare()} disabled={compareIds.length < 2 || comparing} title="Compare selected takes side by side">
            <IconEye size={14} /> Compare{compareIds.length ? ` (${compareIds.length})` : ""}
          </button>
        </div>
        {error && <div className="stage-error">{error}</div>}
        <div className="stage-layout">
          <div className="stage-list" role="list" aria-label="Stage takes">
            {loading && takes.length === 0 ? (
              <div className="stage-empty">Loading Stage takes…</div>
            ) : takes.length === 0 ? (
              <div className="stage-empty">
                <IconGitBranch size={20} />
                <div className="stage-empty-title">No rehearsals yet</div>
                <div className="stage-empty-desc">Start a take to get an isolated worktree detached at HEAD. The main workspace stays untouched until you promote.</div>
              </div>
            ) : (
              takes.map((take) => (
                <div key={take.id} role="listitem" className={`stage-take ${selectedId === take.id ? "is-selected" : ""} ${take.status !== "rehearsing" ? "is-finished" : ""}`} data-take-id={take.id}>
                  <button className="stage-take-main" onClick={() => void viewDiff(take)}>
                    <span className="stage-take-name">{take.label}</span>
                    <span className="stage-take-meta">
                      {take.baseCommit.slice(0, 8)} · {take.status} · {take.changedFiles || 0} changed file{take.changedFiles === 1 ? "" : "s"}{take.status === "rehearsing" && take.exists === false ? " · worktree missing" : ""}
                    </span>
                  </button>
                  <div className="stage-take-actions">
                    <button className="btn btn-ghost btn-small" onClick={() => void viewDiff(take)} disabled={diffLoading} title="View diff">
                      <IconEye size={14} />
                    </button>
                    {take.status === "rehearsing" && (
                      <button className={`btn btn-ghost btn-small ${compareIds.includes(take.id) ? "is-active" : ""}`} onClick={() => toggleCompare(take)} title={compareIds.includes(take.id) ? "Remove from comparison" : "Add to comparison"} aria-pressed={compareIds.includes(take.id)}>
                        Compare
                      </button>
                    )}
                    {take.status === "rehearsing" && (
                      <>
                        <button className="btn btn-accent btn-small" onClick={() => void promote(take)} disabled={stageBusy || !take.exists} title="Promote into main workspace">
                          <IconCheck size={14} /> Promote
                        </button>
                        <button className="btn btn-ghost btn-small provider-danger" onClick={() => void discard(take)} disabled={stageBusy} title="Discard rehearsal">
                          <IconTrash size={14} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="stage-diff-pane">
            {compare ? (
              <div className="stage-compare">
                <div className="stage-diff-head">
                  <span>Compare takes</span>
                  <span className="stage-diff-meta">{compare.takes.length} take{compare.takes.length === 1 ? "" : "s"}</span>
                </div>
                <div className="stage-compare-grid">
                  {compare.takes.map((take) => (
                    <div key={take.id} className="stage-compare-card">
                      <div className="stage-take-name">{take.label}</div>
                      <div className="stage-take-meta">{take.status}{take.model ? ` · ${take.model}` : ""} · {take.files.length} file{take.files.length === 1 ? "" : "s"} · {take.diffChars} diff chars</div>
                      {take.prompt && <div className="stage-compare-prompt">{take.prompt}</div>}
                      <ul className="stage-compare-files">
                        {take.files.slice(0, 12).map((file) => <li key={file}>{file}</li>)}
                        {take.files.length > 12 && <li>… +{take.files.length - 12} more</li>}
                      </ul>
                      {take.error && <div className="stage-error">{take.error}</div>}
                    </div>
                  ))}
                </div>
                <button className="btn btn-ghost btn-small" onClick={() => setCompare(null)}>Back to diff</button>
              </div>
            ) : diffLoading ? (
              <div className="stage-empty">Loading diff…</div>
            ) : diff ? (
              <>
                <div className="stage-diff-head">
                  <span>{selected?.label || diff.takeId}</span>
                  <span className="stage-diff-meta">
                    {diff.files.length} file{diff.files.length === 1 ? "" : "s"} · base {String(diff.baseCommit || "").slice(0, 8)}
                    {diff.binary ? " · binary" : ""}
                    {diff.truncated ? " · truncated" : ""}
                  </span>
                </div>
                {diff.diff ? <pre className="stage-diff">{diff.diff}</pre> : <div className="stage-empty">No changes yet in this rehearsal worktree. Let the agent work in it, or discard it.</div>}
              </>
            ) : (
              <div className="stage-empty">
                <IconEye size={20} />
                <div className="stage-empty-title">Select a take</div>
                <div className="stage-empty-desc">Preview its diff against the base commit before promoting or discarding.</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
