import React, { useCallback, useEffect, useMemo, useState } from "react";
import { IconAlertTriangle, IconBolt, IconClock, IconGitBranch, IconMessage, IconRefresh, IconTool } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { ModalShell } from "./ModalShell";
import type { ChronicleNode, ChronicleResult } from "../types";

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function nodeIcon(node: ChronicleNode): React.ReactNode {
  if (node.kind === "user") return <IconMessage size={14} />;
  if (node.kind === "assistant") return <IconBolt size={14} />;
  if (node.kind === "tool") return <IconTool size={14} />;
  if (node.kind === "compaction") return <IconClock size={14} />;
  return <IconGitBranch size={14} />;
}

export function ChronicleModal() {
  const setModal = useApp((s) => s.setModal);
  const sessionPath = useApp((s) => s.activeSessionPath);
  const forkSession = useApp((s) => s.forkSession);
  const pushToast = useApp((s) => s.pushToast);
  const [result, setResult] = useState<ChronicleResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scrub, setScrub] = useState<number>(1);
  const [branching, setBranching] = useState(false);

  const load = useCallback(async () => {
    if (!sessionPath) {
      setResult(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await window.piDesktop.chronicle.tree({ sessionPath });
      setResult(next);
      setScrub(1);
      if (!next.ok) pushToast(`Chronicle failed: ${next.error || "unknown error"}`, "error");
    } catch (err) {
      pushToast(`Chronicle failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setLoading(false);
    }
  }, [sessionPath, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const nodes = result?.nodes || [];
  const maxIndex = Math.max(1, nodes.length);
  const scrubIndex = Math.max(1, Math.round(scrub * maxIndex));
  const visibleNodes = useMemo(() => nodes.slice(0, scrubIndex), [nodes, scrubIndex]);
  const selected = visibleNodes.find((node) => node.id === selectedId) || nodes.find((node) => node.id === selectedId) || null;
  const stats = result?.stats;

  const branch = async (node: ChronicleNode) => {
    if (!node.entryId) return;
    setBranching(true);
    try {
      await forkSession(node.entryId);
      setModal(null);
    } finally {
      setBranching(false);
    }
  };

  return (
    <ModalShell title="Chronicle" subtitle="Session move tree · scrub time · branch from any user turn" size="large" onClose={() => setModal(null)}>
      <div className="chronicle-body">
        <div className="chronicle-toolbar">
          <div className="chronicle-stats">
            {stats ? (
              <>
                <span><strong>{stats.userTurns}</strong> user</span>
                <span><strong>{stats.assistantTurns}</strong> replies</span>
                <span><strong>{stats.toolCalls}</strong> tools</span>
                <span><strong>{stats.errors}</strong> errors</span>
                <span><strong>{formatDuration(stats.totalDurationMs) || "0ms"}</strong> tool time</span>
                {(stats.tokensIn > 0 || stats.tokensOut > 0) && <span><strong>{stats.tokensIn + stats.tokensOut}</strong> tokens</span>}
              </>
            ) : <span>No session loaded</span>}
          </div>
          <button className="btn btn-ghost btn-small" onClick={() => void load()} disabled={loading} aria-label="Refresh chronicle">
            <IconRefresh size={14} /> Refresh
          </button>
        </div>
        <div className="chronicle-scrub">
          <IconClock size={14} />
          <input
            type="range"
            min={1}
            max={maxIndex}
            value={scrubIndex}
            onChange={(event) => setScrub(Number(event.target.value) / maxIndex)}
            aria-label="Scrub chronicle timeline"
            disabled={nodes.length === 0}
          />
          <span className="chronicle-scrub-count">{scrubIndex}/{nodes.length}</span>
        </div>
        {!sessionPath ? (
          <div className="stage-empty">Open a chat to inspect its Chronicle tree.</div>
        ) : loading && !result ? (
          <div className="stage-empty">Building chronicle…</div>
        ) : result && !result.ok ? (
          <div className="stage-error">{result.error || "Chronicle failed"}</div>
        ) : (
          <div className="chronicle-layout">
            <div className="chronicle-tree" role="list" aria-label="Chronicle timeline">
              {visibleNodes.length === 0 && <div className="stage-empty">No chronicle entries yet.</div>}
              {visibleNodes.map((node) => (
                <button
                  key={node.id}
                  role="listitem"
                  className={`chronicle-node kind-${node.kind} status-${node.status} ${selectedId === node.id ? "is-selected" : ""}`}
                  style={{ paddingLeft: `${10 + Math.min(6, node.depth) * 16}px` }}
                  onClick={() => setSelectedId(node.id)}
                  data-node-id={node.id}
                  data-kind={node.kind}
                >
                  <span className="chronicle-node-icon">{nodeIcon(node)}</span>
                  <span className="chronicle-node-main">
                    <span className="chronicle-node-label">{node.label}</span>
                    <span className="chronicle-node-meta">
                      {node.kind}{node.toolName ? ` · ${node.toolName}` : ""}{node.durationMs != null ? ` · ${formatDuration(node.durationMs)}` : ""}{node.tokensIn || node.tokensOut ? ` · ${ (node.tokensIn || 0) + (node.tokensOut || 0)} tok` : ""}
                      {node.status === "error" ? " · error" : ""}
                    </span>
                  </span>
                  {node.status === "error" && <IconAlertTriangle size={14} className="chronicle-error-icon" />}
                </button>
              ))}
            </div>
            <div className="chronicle-detail">
              {selected ? (
                <>
                  <div className="stage-diff-head">
                    <span>{selected.kind === "tool" ? selected.toolName || "Tool" : selected.kind}</span>
                    <span className="stage-diff-meta">{selected.timestamp || ""}{selected.durationMs != null ? ` · ${formatDuration(selected.durationMs)}` : ""}</span>
                  </div>
                  <div className="chronicle-detail-text">{selected.detail || selected.label || "(empty)"}</div>
                  {selected.kind === "user" && selected.entryId && (
                    <button className="btn btn-ghost btn-small" onClick={() => void branch(selected)} disabled={branching}>
                      <IconGitBranch size={14} /> {branching ? "Branching…" : "Branch from here"}
                    </button>
                  )}
                </>
              ) : (
                <div className="stage-empty">
                  <IconGitBranch size={20} />
                  <div className="stage-empty-title">Select a move</div>
                  <div className="stage-empty-desc">Scrub the timeline to see the session grow; select a user turn to branch from it or inspect any tool call's duration and output.</div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
