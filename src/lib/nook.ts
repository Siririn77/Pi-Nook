import type { SwarmGroupState, ToolExecution } from "../types";

export type NookState = "rest" | "think" | "work-type" | "work-study" | "work-plan" | "swarm";

export const NOOK_LABELS: Record<NookState, string> = {
  rest: "Rest",
  think: "Think",
  "work-type": "Work · Type",
  "work-study": "Work · Study",
  "work-plan": "Work · Plan",
  swarm: "Swarm",
};

const WORK_TYPE_TOOLS = new Set(["edit", "write", "bash"]);
const WORK_STUDY_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "web_search",
  "ollama_web_search",
  "fetch_content",
  "ollama_web_fetch",
  "web_fetch",
  "source_check",
  "get_search_content",
]);
const WORK_PLAN_TOOLS = new Set(["plan", "todo", "memory"]);
const SWARM_TOOLS = new Set(["swarm", "subagent"]);

function stateForTool(name: string): NookState {
  if (SWARM_TOOLS.has(name)) return "swarm";
  if (WORK_PLAN_TOOLS.has(name)) return "work-plan";
  if (WORK_TYPE_TOOLS.has(name)) return "work-type";
  if (WORK_STUDY_TOOLS.has(name)) return "work-study";
  return "think";
}

export interface NookSessionSnapshot {
  busy: boolean;
  compacting: boolean;
  toolExec: Record<string, ToolExecution>;
  swarmGroups: SwarmGroupState[];
}

/**
 * Nook only shows real session state: no timers, no fake busy.
 * Active tools are checked newest-last; an active swarm wins over a single tool.
 */
export function nookStateFromSession(snapshot: NookSessionSnapshot): NookState {
  const runningTools: string[] = [];
  for (const entry of Object.values(snapshot.toolExec || {})) {
    if (entry && entry.status === "running") runningTools.push(entry.name || "tool");
  }
  const swarmRunning =
    snapshot.swarmGroups.some((group) => group?.status === "running") || runningTools.some((name) => SWARM_TOOLS.has(name));
  if (swarmRunning) return "swarm";
  if (snapshot.compacting) return "think";
  if (!snapshot.busy) return "rest";
  for (let index = runningTools.length - 1; index >= 0; index--) {
    return stateForTool(runningTools[index]);
  }
  // No tool activity yet — the model is thinking/streaming.
  return "think";
}
