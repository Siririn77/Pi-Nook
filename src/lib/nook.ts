import type { SwarmGroupState, ToolExecution } from "../types";

export type NookState =
  | "rest"
  | "sleep"
  | "think"
  | "work-type"
  | "work-study"
  | "work-plan"
  | "terminal"
  | "browser"
  | "swarm"
  | "compact"
  | "ask"
  | "error"
  | "done";

export const NOOK_LABELS: Record<NookState, string> = {
  rest: "Rest",
  sleep: "Sleep",
  think: "Think",
  "work-type": "Work · Type",
  "work-study": "Work · Study",
  "work-plan": "Work · Plan",
  terminal: "Terminal",
  browser: "Browser",
  swarm: "Swarm",
  compact: "Compacting",
  ask: "Waiting",
  error: "Error",
  done: "Done",
};

export const NOOK_STATES: NookState[] = [
  "rest",
  "sleep",
  "think",
  "work-type",
  "work-study",
  "work-plan",
  "terminal",
  "browser",
  "swarm",
  "compact",
  "ask",
  "error",
  "done",
];

export type NookLastOutcome = "ok" | "error" | "aborted" | null;

const WORK_TYPE_TOOLS = new Set(["edit", "write"]);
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
  "skills",
  "lsp",
]);
const WORK_PLAN_TOOLS = new Set(["plan", "todo", "memory"]);
const SWARM_TOOLS = new Set(["swarm", "subagent"]);
const ASK_TOOLS = new Set(["ask_user_question"]);

function stateForTool(name: string): NookState {
  if (SWARM_TOOLS.has(name)) return "swarm";
  if (ASK_TOOLS.has(name)) return "ask";
  if (name === "bash") return "terminal";
  if (name.startsWith("browser_")) return "browser";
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
  /** Open extension UI dialogs (select/confirm/input/editor) or permission waits. */
  dialogs?: unknown[];
  /** Embedded browser panel is visible. */
  browserOpen?: boolean;
  /** Embedded terminal dock is visible. */
  terminalOpen?: boolean;
  /** Outcome of the last completed agent turn. */
  lastOutcome?: NookLastOutcome;
  /** Transient "done" celebration after a successful turn. */
  done?: boolean;
  /** Long idle (5+ minutes without activity). */
  idle?: boolean;
}

/**
 * Nook only shows real session state: no timers, no fake busy.
 * Active tools are checked newest-last; swarm and compaction win over a single tool.
 */
export function nookStateFromSession(snapshot: NookSessionSnapshot): NookState {
  const runningTools: string[] = [];
  for (const entry of Object.values(snapshot.toolExec || {})) {
    if (entry && entry.status === "running") runningTools.push(entry.name || "tool");
  }
  const swarmRunning =
    snapshot.swarmGroups.some((group) => group?.status === "running") || runningTools.some((name) => SWARM_TOOLS.has(name));
  if (swarmRunning) return "swarm";
  if (snapshot.compacting) return "compact";
  if ((snapshot.dialogs?.length ?? 0) > 0) return "ask";

  if (snapshot.busy) {
    for (let index = runningTools.length - 1; index >= 0; index--) {
      return stateForTool(runningTools[index]);
    }
    // No tool activity yet — the model is thinking/streaming.
    return "think";
  }

  if (snapshot.lastOutcome === "error") return "error";
  if (snapshot.done && snapshot.lastOutcome !== "aborted") return "done";
  if (snapshot.browserOpen) return "browser";
  if (snapshot.terminalOpen) return "terminal";
  if (snapshot.idle) return "sleep";
  return "rest";
}
