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

export interface NookSessionIdentity {
  sessionPath?: string | null;
  sessionId?: string | null;
}

function normalizeSessionPath(value: unknown): string {
  let text = String(value ?? "").trim();
  if (!text) return "";
  text = text.replace(/\\/g, "/").replace(/\/+/g, "/");
  if (text.length > 1) text = text.replace(/\/+$/, "");
  return text;
}

/**
 * True when a swarm group belongs to the given chat session. Groups carry the
 * parent session's path/id (`SwarmGroupState.sessionPath` / `sessionId`); legacy
 * groups without attribution stay visible rather than hiding active work.
 */
export function swarmGroupMatchesSession(
  group: SwarmGroupState | null | undefined,
  identity?: NookSessionIdentity | null,
): boolean {
  if (!group) return false;
  const activePath = normalizeSessionPath(identity?.sessionPath);
  const activeId = String(identity?.sessionId ?? "").trim();
  const groupPath = normalizeSessionPath(group.sessionPath);
  const groupId = String(group.sessionId ?? "").trim();
  if (activePath && groupPath && activePath === groupPath) return true;
  if (activeId && groupId && activeId === groupId) return true;
  if (!groupPath && !groupId) return true;
  return false;
}

/** Filter swarm groups to the active chat session (undefined identity keeps all). */
export function swarmGroupsForSession(
  groups: SwarmGroupState[] | null | undefined,
  identity?: NookSessionIdentity | null,
): SwarmGroupState[] {
  const list = Array.isArray(groups) ? groups : [];
  if (!identity) return list;
  return list.filter((group) => swarmGroupMatchesSession(group, identity));
}

export interface NookSessionSnapshot {
  busy: boolean;
  compacting: boolean;
  toolExec: Record<string, ToolExecution>;
  swarmGroups: SwarmGroupState[];
  /** Active chat identity: swarm visual state is scoped to this session. */
  sessionPath?: string | null;
  sessionId?: string | null;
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
  const scopedGroups =
    snapshot.sessionPath !== undefined || snapshot.sessionId !== undefined
      ? swarmGroupsForSession(snapshot.swarmGroups, {
          sessionPath: snapshot.sessionPath,
          sessionId: snapshot.sessionId,
        })
      : snapshot.swarmGroups;
  const swarmRunning =
    scopedGroups.some((group) => group?.status === "running") || runningTools.some((name) => SWARM_TOOLS.has(name));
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
