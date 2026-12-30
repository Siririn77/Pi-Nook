import type { SwarmAgentState } from "../types";

export interface SwarmGraphNode {
  id: string;
  displayName: string;
  role: string;
  status: SwarmAgentState["status"];
  activity?: string;
  isolation: string;
  awaitingDecision: boolean;
  layer: number;
  row: number;
  x: number;
  y: number;
  agent: SwarmAgentState;
}

export interface SwarmGraphEdge {
  id: string;
  from: string;
  to: string;
  path: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  active: boolean;
}

export interface SwarmGraph {
  nodes: SwarmGraphNode[];
  edges: SwarmGraphEdge[];
  layers: number;
  width: number;
  height: number;
  awaitingCount: number;
  runningCount: number;
  completedCount: number;
  failedCount: number;
}

const COL_WIDTH = 248;
const ROW_HEIGHT = 106;
const NODE_PAD_X = 124;
const NODE_PAD_Y = 58;
const NODE_WIDTH = 196;
const NODE_HEIGHT = 76;

function isFailureStatus(status: SwarmAgentState["status"]): boolean {
  return status === "failed" || status === "aborted" || status === "cancelled" || status === "skipped";
}

function isDoneStatus(status: SwarmAgentState["status"]): boolean {
  return status === "completed" || status === "recalled";
}

/**
 * Deterministic layered DAG layout for the Swarm Board.
 *
 * Layers follow `dependsOn` (longest path); independent roots sit in layer 0.
 * Coordinates are in SVG viewBox units. The function is pure and tolerant of
 * missing/cyclic dependencies (cycles are broken by input order).
 */
export function buildSwarmGraph(agents: SwarmAgentState[]): SwarmGraph {
  const list = Array.isArray(agents) ? agents : [];
  const byId = new Map(list.map((agent) => [agent.id, agent]));
  const layerMemo = new Map<string, number>();
  const visiting = new Set<string>();

  const layerOf = (agent: SwarmAgentState): number => {
    const cached = layerMemo.get(agent.id);
    if (cached !== undefined) return cached;
    if (visiting.has(agent.id)) return 0;
    visiting.add(agent.id);
    let layer = 0;
    for (const depId of agent.dependsOn || []) {
      const dep = byId.get(depId);
      if (!dep) continue;
      layer = Math.max(layer, layerOf(dep) + 1);
    }
    visiting.delete(agent.id);
    layerMemo.set(agent.id, layer);
    return layer;
  };

  const withLayer = list.map((agent, index) => ({ agent, index, layer: layerOf(agent) }));
  const layerCount = withLayer.reduce((max, item) => Math.max(max, item.layer + 1), 0);
  const rowsByLayer = new Map<number, number>();
  const positioned: SwarmGraphNode[] = withLayer.map(({ agent, layer, index }) => {
    const row = rowsByLayer.get(layer) ?? 0;
    rowsByLayer.set(layer, row + 1);
    return {
      id: agent.id,
      displayName: agent.displayName || agent.id,
      role: agent.role,
      status: agent.status,
      activity: agent.activity,
      isolation: agent.isolation,
      awaitingDecision: Boolean(agent.awaitingDecision),
      layer,
      row,
      x: NODE_PAD_X + layer * COL_WIDTH,
      y: NODE_PAD_Y + row * ROW_HEIGHT,
      agent,
      _index: index,
    } as SwarmGraphNode & { _index: number };
  });
  const nodeById = new Map(positioned.map((node) => [node.id, node]));
  const edges: SwarmGraphEdge[] = [];
  for (const node of positioned) {
    for (const depId of node.agent.dependsOn || []) {
      const from = nodeById.get(depId);
      if (!from) continue;
      const fromX = from.x + NODE_WIDTH;
      const fromY = from.y + NODE_HEIGHT / 2;
      const toX = node.x;
      const toY = node.y + NODE_HEIGHT / 2;
      const dx = Math.max(48, (toX - fromX) / 2);
      const path = `M ${fromX} ${fromY} C ${fromX + dx} ${fromY}, ${toX - dx} ${toY}, ${toX} ${toY}`;
      edges.push({
        id: `${from.id}->${node.id}`,
        from: from.id,
        to: node.id,
        path,
        fromX,
        fromY,
        toX,
        toY,
        active: from.status === "completed" && (node.status === "running" || node.status === "queued" || node.awaitingDecision),
      });
    }
  }
  const maxRows = Math.max(1, ...Array.from(rowsByLayer.values()));
  const maxLayer = Math.max(1, layerCount);
  const width = Math.max(NODE_WIDTH + NODE_PAD_X * 2, NODE_PAD_X * 2 + (maxLayer - 1) * COL_WIDTH + NODE_WIDTH);
  const height = Math.max(160, NODE_PAD_Y * 2 + (maxRows - 1) * ROW_HEIGHT + NODE_HEIGHT);
  return {
    nodes: positioned.map((node) => {
      const { _index, ...rest } = node as SwarmGraphNode & { _index: number };
      void _index;
      return rest;
    }),
    edges,
    layers: maxLayer,
    width,
    height,
    awaitingCount: list.filter((agent) => agent.awaitingDecision).length,
    runningCount: list.filter((agent) => agent.status === "running" && !agent.awaitingDecision).length,
    completedCount: list.filter((agent) => isDoneStatus(agent.status)).length,
    failedCount: list.filter((agent) => isFailureStatus(agent.status)).length,
  };
}

export const SWARM_GRAPH_NODE_WIDTH = NODE_WIDTH;
export const SWARM_GRAPH_NODE_HEIGHT = NODE_HEIGHT;
