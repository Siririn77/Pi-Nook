import type { SwarmAgentState, SwarmGroupState, SwarmTimelineEvent } from "../types";

function truncationMarked(text: string): boolean {
  return text.includes("...[truncated]") || text.endsWith("…");
}

function pickText(previous: string | undefined, incoming: string | undefined): string | undefined {
  if (!incoming) return previous;
  if (!previous) return incoming;
  if (incoming.length >= previous.length) return incoming;
  if (truncationMarked(incoming)) return previous;
  return incoming;
}

/**
 * Merge a slim state update into a previously known group. Preserves full
 * outputs when the incoming payload only carries a 2KB state preview, and
 * keeps previously loaded fields for agents that arrive partially.
 */
export function mergeSwarmGroup(before: SwarmGroupState | undefined, incoming: SwarmGroupState): SwarmGroupState {
  if (!before) return incoming;
  const prevAgents = new Map(before.agents.map((agent) => [agent.id, agent]));
  const agents: SwarmAgentState[] = incoming.agents.map((agent) => {
    const prev = prevAgents.get(agent.id);
    if (!prev) return agent;
    const output = pickText(prev.output, agent.output) || "";
    const provisionalText = pickText(prev.provisionalText, agent.provisionalText);
    return {
      ...prev,
      ...agent,
      output,
      outputPreview: agent.outputPreview ?? prev.outputPreview,
      provisionalText,
    };
  });
  return {
    ...before,
    ...incoming,
    agents,
  };
}

export function mergeSwarmGroups(
  previous: SwarmGroupState[],
  incoming: SwarmGroupState[],
  replace = false,
): SwarmGroupState[] {
  const prevById = new Map((previous || []).map((group) => [group.id, group]));
  const next = new Map<string, SwarmGroupState>();
  if (!replace) {
    for (const group of previous || []) next.set(group.id, group);
  }
  for (const group of incoming || []) {
    if (!group || typeof group.id !== "string") continue;
    next.set(group.id, mergeSwarmGroup(prevById.get(group.id), group));
  }
  return [...next.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export function swarmEventKey(event: SwarmTimelineEvent): string {
  if (typeof event.seq === "number" && event.groupId) return `${event.groupId}:${event.seq}`;
  return `${event.groupId || ""}:${event.agentId || ""}:${event.recordType || ""}:${event.timestamp || 0}`;
}

export function mergeSwarmEvents(
  existing: SwarmTimelineEvent[],
  incoming: SwarmTimelineEvent[],
  max = 600,
): SwarmTimelineEvent[] {
  const map = new Map<string, SwarmTimelineEvent>();
  for (const event of existing || []) {
    if (event && typeof event === "object") map.set(swarmEventKey(event), event);
  }
  for (const event of incoming || []) {
    if (!event || typeof event !== "object" || typeof event.recordType !== "string") continue;
    map.set(swarmEventKey(event), event);
  }
  const list = [...map.values()].sort((a, b) => {
    const ta = Number(a.timestamp) || 0;
    const tb = Number(b.timestamp) || 0;
    if (ta !== tb) return ta - tb;
    return (Number(a.seq) || 0) - (Number(b.seq) || 0);
  });
  return list.length > max ? list.slice(-max) : list;
}

export function swarmEventsForAgent(
  events: SwarmTimelineEvent[],
  groupId: string,
  agentId: string,
): SwarmTimelineEvent[] {
  return (events || [])
    .filter((event) => event.groupId === groupId && (!event.agentId || event.agentId === agentId))
    .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
}

export function activeSwarmAgents(groups: SwarmGroupState[]): SwarmAgentState[] {
  const out: SwarmAgentState[] = [];
  for (const group of groups || []) {
    if (group.status !== "running") continue;
    for (const agent of group.agents || []) {
      if (agent.status === "running" || agent.status === "queued" || agent.awaitingDecision) out.push(agent);
    }
  }
  return out;
}

export function swarmEventSummary(event: SwarmTimelineEvent): string {
  const type = event.recordType;
  if (type === "tool_start") return `tool ${event.toolName || "tool"} started`;
  if (type === "tool_end") return `tool ${event.toolName || "tool"} ${event.isError ? "failed" : "finished"}`;
  if (type === "message_end") return `message · ${event.stopReason || "turn"}${event.toolCalls ? ` · ${event.toolCalls} tool call${event.toolCalls === 1 ? "" : "s"}` : ""}`;
  if (type === "auto_retry") {
    const attempt = event.attempt ? ` ${event.attempt}${event.maxAttempts ? `/${event.maxAttempts}` : ""}` : "";
    const delay = event.delayMs ? ` in ${Math.max(1, Math.round(event.delayMs / 1000))}s` : "";
    return `provider retry${attempt}${delay}`;
  }
  if (type === "agent_retry") {
    const attempt = event.attempt ? ` ${event.attempt}${event.maxAttempts ? `/${event.maxAttempts}` : ""}` : "";
    const delay = event.delayMs ? ` in ${Math.max(1, Math.round(event.delayMs / 1000))}s` : "";
    return `retrying subagent${attempt}${delay}${event.errorMessage ? ` · ${String(event.errorMessage).slice(0, 120)}` : ""}`;
  }
  if (type === "timeout") return `soft deadline · awaiting decision${event.extensionCount ? ` · extended ${event.extensionCount}x` : ""}`;
  if (type === "extend") return `extended${event.extensionMs ? ` by ${Math.round(event.extensionMs / 60000)}m` : ""}`;
  if (type === "steer") return `steer: ${event.message || ""}`;
  if (type === "recall") return `recalled · partial result retained`;
  if (type === "cancel") return `cancelled${event.message ? ` · ${event.message}` : ""}`;
  if (type === "agent_start") return `started${event.message ? ` · ${event.message}` : ""}`;
  if (type === "agent_end") return `finished · ${event.status || "done"}${event.message ? ` · ${event.message}` : ""}`;
  if (type === "group_start") return `group started${event.message ? ` · ${event.message}` : ""}`;
  if (type === "group_end") return `group ${event.status || "finished"}${event.partial ? " · partial" : ""}`;
  if (type === "budget_error") return `budget error${event.errorMessage ? ` · ${event.errorMessage}` : ""}`;
  return type;
}
