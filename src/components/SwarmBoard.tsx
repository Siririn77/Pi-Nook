import React, { useMemo } from "react";
import { IconAlertTriangle } from "@tabler/icons-react";
import { buildSwarmGraph, SWARM_GRAPH_NODE_HEIGHT, SWARM_GRAPH_NODE_WIDTH } from "../lib/swarm-graph";
import type { SwarmGroupState } from "../types";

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

export interface SwarmBoardProps {
  groups: SwarmGroupState[];
  initialGroupId?: string;
  onFocusAgent?: (groupId: string, agentId: string) => void;
  selectedGroupId?: string | null;
  onSelectGroup?: (groupId: string) => void;
}

export function SwarmBoard({ groups, initialGroupId, onFocusAgent, selectedGroupId, onSelectGroup }: SwarmBoardProps) {
  const list = useMemo(() => {
    if (!initialGroupId) return groups;
    const preferred = groups.filter((group) => group.id === initialGroupId);
    return preferred.length > 0 ? preferred : groups;
  }, [groups, initialGroupId]);
  const shown = useMemo(() => {
    if (!selectedGroupId) return list;
    const only = list.filter((group) => group.id === selectedGroupId);
    return only.length > 0 ? only : list;
  }, [list, selectedGroupId]);

  if (shown.length === 0) {
    return <div className="swarm-board-empty modal-empty">No subagents to graph yet.</div>;
  }
  return (
    <div className="swarm-board">
      {list.length > 1 && onSelectGroup && (
        <div className="swarm-view-group-filter" role="tablist" aria-label="Board groups">
          <button
            type="button"
            className={`chip ${!selectedGroupId ? "is-active" : ""}`}
            onClick={() => onSelectGroup("")}
            role="tab"
            aria-selected={!selectedGroupId}
          >
            All groups
          </button>
          {list.map((group) => (
            <button
              key={group.id}
              type="button"
              className={`chip ${selectedGroupId === group.id ? "is-active" : ""}`}
              onClick={() => onSelectGroup(group.id)}
              role="tab"
              aria-selected={selectedGroupId === group.id}
            >
              {group.title}
            </button>
          ))}
        </div>
      )}
      {shown.map((group) => {
        const graph = buildSwarmGraph(group.agents);
        return (
          <section key={group.id} className="swarm-board-group" aria-label={`${group.title} dependency graph`}>
            <div className="swarm-board-group-head">
              <div className="swarm-board-title">
                {group.title}
                <code className="swarm-tool-group">{group.id.replace(/^swarm-/, "")}</code>
              </div>
              <div className="swarm-board-stats">
                {graph.runningCount > 0 && <span className="swarm-board-stat is-running">{graph.runningCount} running</span>}
                {graph.awaitingCount > 0 && (
                  <span className="swarm-board-stat is-awaiting">
                    <IconAlertTriangle size={12} /> {graph.awaitingCount} needs decision
                  </span>
                )}
                {graph.completedCount > 0 && <span className="swarm-board-stat is-done">{graph.completedCount} done</span>}
                {graph.failedCount > 0 && <span className="swarm-board-stat is-failed">{graph.failedCount} failed</span>}
                <span className="swarm-board-stat">{graph.layers} layer{graph.layers === 1 ? "" : "s"}</span>
                <span className="swarm-board-stat">{graph.edges.length} edge{graph.edges.length === 1 ? "" : "s"}</span>
              </div>
            </div>
            <div className="swarm-board-canvas-scroll">
              <div
                className="swarm-board-canvas"
                style={{ width: `${graph.width}px`, height: `${graph.height}px` }}
                data-layers={graph.layers}
                data-edges={graph.edges.length}
              >
                <svg className="swarm-board-edges" width={graph.width} height={graph.height} viewBox={`0 0 ${graph.width} ${graph.height}`} aria-hidden="true">
                  <defs>
                    <marker id={`arrow-${group.id}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M 0 1 L 10 5 L 0 9 z" className="swarm-board-arrowhead" />
                    </marker>
                  </defs>
                  {graph.edges.map((edge) => (
                    <g key={edge.id} className={`swarm-board-edge ${edge.active ? "is-active" : ""}`}>
                      <path d={edge.path} className="swarm-board-edge-line" markerEnd={`url(#arrow-${group.id})`} />
                    </g>
                  ))}
                </svg>
                {graph.nodes.map((node) => (
                  <button
                    key={node.id}
                    type="button"
                    className={`swarm-board-node status-${node.status} ${node.awaitingDecision ? "is-awaiting" : ""}`}
                    style={{
                      left: `${node.x}px`,
                      top: `${node.y}px`,
                      width: `${SWARM_GRAPH_NODE_WIDTH}px`,
                      height: `${SWARM_GRAPH_NODE_HEIGHT}px`,
                    }}
                    onClick={() => onFocusAgent?.(group.id, node.id)}
                    title={`${node.displayName} [${node.id}] — ${node.awaitingDecision ? "Needs decision" : STATUS_LABEL[node.status] || node.status}`}
                    aria-label={`Focus ${node.displayName} [${node.id}] (${node.role}) — ${node.awaitingDecision ? "Needs decision" : STATUS_LABEL[node.status] || node.status}`}
                    data-agent-id={node.id}
                    data-group-id={group.id}
                    data-layer={node.layer}
                  >
                    <div className="swarm-board-node-head">
                      <span className={`swarm-board-status-dot status-${node.status} ${node.awaitingDecision ? "is-awaiting" : ""}`} aria-hidden="true" />
                      <span className="swarm-board-node-name">{node.displayName}</span>
                      <span className="swarm-agent-id">{node.id}</span>
                    </div>
                    <div className="swarm-board-node-meta">
                      <span className="swarm-role-chip">{node.role}</span>
                      <span className={`swarm-iso-chip iso-${node.isolation}`}>{node.isolation}</span>
                      <span className={`swarm-status-text status-${node.status}`}>
                        {node.awaitingDecision ? "Needs decision" : STATUS_LABEL[node.status] || node.status}
                      </span>
                    </div>
                    <div className="swarm-board-node-task">{node.agent.task || "(no task)"}</div>
                  </button>
                ))}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}
