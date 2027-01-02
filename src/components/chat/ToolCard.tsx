import React, { useMemo, useState } from "react";
import { diffLines } from "diff";
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowForwardUp,
  IconBrain,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCircleCheck,
  IconCircleX,
  IconClipboardList,
  IconClock,
  IconClockPlus,
  IconCopy,
  IconFilePencil,
  IconFilePlus,
  IconFileText,
  IconFolder,
  IconFolderSearch,
  IconGlobe,
  IconLink,
  IconListCheck,
  IconMap,
  IconMessageCircleQuestion,
  IconPlayerStop,
  IconSearch,
  IconSend,
  IconSitemap,
  IconTerminal2,
  IconTool,
} from "@tabler/icons-react";
import { cleanLabel, formatDuration, formatNumber } from "../../lib/format";
import { contentImages, contentToText, toolSummary } from "../../lib/messages";
import type { ToolExecution, UIMessage } from "../../types";
import { Markdown } from "./Markdown";
import { Spinner } from "../Spinner";
import { ProgressBar } from "../ui";
import { useApp } from "../../state/store";
import { hasTaskNumberPrefix } from "../../lib/todo";
import { redactPreviewText } from "../permissions/model";
import {
  getToolCollapseOverride,
  nextToolCollapseOverride,
  resolveToolCollapse,
  setToolCollapseOverride,
} from "../../lib/tool-collapse";

function ToolIcon({ name, size = 15 }: { name: string; size?: number }) {
  switch (name) {
    case "bash":
      return <IconTerminal2 size={size} />;
    case "read":
      return <IconFileText size={size} />;
    case "write":
      return <IconFilePlus size={size} />;
    case "edit":
      return <IconFilePencil size={size} />;
    case "grep":
      return <IconSearch size={size} />;
    case "find":
      return <IconFolderSearch size={size} />;
    case "ls":
      return <IconFolder size={size} />;
    case "todo":
      return <IconListCheck size={size} />;
    case "plan":
      return <IconMap size={size} />;
    case "memory":
      return <IconBrain size={size} />;
    case "subagent":
    case "swarm":
      return <IconSitemap size={size} />;
    case "web_search":
    case "ollama_web_search":
      return <IconGlobe size={size} />;
    case "fetch_content":
    case "ollama_web_fetch":
      return <IconLink size={size} />;
    case "ask_user_question":
      return <IconMessageCircleQuestion size={size} />;
    default:
      return <IconTool size={size} />;
  }
}

const DiffView = React.memo(function DiffView({ oldText, newText }: { oldText: string; newText: string }) {
  const parts = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  return (
    <div className="diff-view">
      {parts.map((part, idx) => {
        const lines = part.value.replace(/\n$/, "").split("\n");
        const cls = part.added ? "diff-added" : part.removed ? "diff-removed" : "diff-context";
        const sign = part.added ? "+" : part.removed ? "-" : " ";
        return lines.map((line, lineIdx) => (
          <div key={`${idx}-${lineIdx}`} className={`diff-line ${cls}`}>
            <span className="diff-sign">{sign}</span>
            <span className="diff-text">{line || " "}</span>
          </div>
        ));
      })}
    </div>
  );
});

const TODO_STATUS_LABEL: Record<string, string> = {
  pending: "Pending",
  in_progress: "In progress",
  done: "Done",
  blocked: "Blocked",
};

const TodoInline = React.memo(function TodoInline({ items, animateInProgress = true }: { items: any[]; animateInProgress?: boolean }) {
  return (
    <div className="todo-inline">
      {items.map((item) => (
        <div key={item.id} className={`todo-inline-row status-${item.status}`} title={String(item.title || "")}>
          {item.status === "done" ? (
            <IconCircleCheck size={15} />
          ) : item.status === "in_progress" ? (
            <Spinner size={15} animated={animateInProgress} />
          ) : item.status === "blocked" ? (
            <IconAlertTriangle size={15} />
          ) : (
            <span className="todo-pending-dot" />
          )}
          <span className="todo-inline-title">
            {!hasTaskNumberPrefix(String(item.title || "")) && <span className="todo-id">#{item.id}</span>}
            <span className="todo-inline-name">{item.title}</span>
          </span>
          <span className="todo-inline-status">{TODO_STATUS_LABEL[item.status] || item.status}</span>
        </div>
      ))}
    </div>
  );
});

export interface ToolCardProps {
  block: any;
  message: UIMessage;
  toolResult?: UIMessage;
  execution?: ToolExecution;
  onOpenPlan?: () => void;
  liveTurn?: boolean;
}

function toolStatus(
  execution: ToolExecution | undefined,
  result: UIMessage | undefined,
  message: UIMessage,
): "running" | "done" | "error" {
  if (execution) return execution.status;
  if (result) return result.isError ? "error" : "done";
  return message.streaming ? "running" : "done";
}

const SWARM_AGENT_STATUS_LABEL: Record<string, string> = {
  queued: "Queued",
  pending: "Pending",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  aborted: "Aborted",
  skipped: "Skipped",
};

function SwarmAgentGlyph({ status }: { status: string }) {
  if (status === "running") return <Spinner size={13} />;
  if (status === "completed") return <IconCircleCheck size={14} />;
  if (status === "failed" || status === "aborted") return <IconCircleX size={14} />;
  if (status === "cancelled" || status === "skipped") return <IconAlertTriangle size={14} />;
  return <IconClock size={14} />;
}

function summarizeTodoGroup(calls: Array<{ args: any; summary: string }>): string {
  if (calls.length === 0) return "";
  const actions = calls.map((call) => (typeof call.args?.action === "string" ? call.args.action.trim() : ""));
  const sameAction = actions[0] !== "" && actions.every((action) => action === actions[0]);
  if (sameAction) {
    const ids = calls.map((call) => call.args?.id);
    const hasAllIds = ids.every((id) => id !== undefined && id !== null && String(id).trim() !== "");
    if (hasAllIds) {
      const labels = ids.map((id) => `#${String(id).trim()}`);
      if (labels.length <= 4) return `${actions[0]} ${labels.join(", ")}`;
      return `${actions[0]} ${labels.slice(0, 4).join(", ")} +${labels.length - 4}`;
    }
    return `${actions[0]} ×${calls.length}`;
  }
  const parts = calls.map((call) => call.summary).filter(Boolean);
  return parts.join(" · ") || `${calls.length} actions`;
}

export interface TodoGroupCardProps {
  blocks: any[];
  message: UIMessage;
  toolResults: Record<string, UIMessage>;
  toolExec: Record<string, ToolExecution>;
  liveTurn?: boolean;
}

/** Renders a batch of consecutive `todo` tool calls from one assistant message as a single tool card. */
function TodoGroupCardInner({ blocks, message, toolResults, toolExec, liveTurn = false }: TodoGroupCardProps) {
  const calls = useMemo(
    () =>
      blocks.map((block, index) => {
        const id = String(block?.id || "");
        const execution = id ? toolExec[id] : undefined;
        const result = id ? toolResults[id] : undefined;
        const args = execution?.args ?? block?.arguments ?? {};
        const status = toolStatus(execution, result, message);
        const summary = toolSummary("todo", args);
        const details = execution?.details ?? result?.details;
        const resultText = execution?.resultText ?? contentToText(execution?.resultContent ?? result?.content);
        const isError = status === "error" || Boolean(result?.isError);
        return { id, index, block, execution, result, args, status, summary, details, resultText, isError };
      }),
    [blocks, message, toolExec, toolResults],
  );

  const anyError = calls.some((call) => call.isError);
  const anyRunning = calls.some((call) => call.status === "running");
  const status: "running" | "done" | "error" = anyError ? "error" : anyRunning ? "running" : "done";
  const summary = summarizeTodoGroup(calls);
  const durations = calls
    .map((call) => call.execution?.durationMs)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const duration = durations.length > 0 ? formatDuration(durations.reduce((sum, value) => sum + value, 0)) : "";

  let todoItems: any[] = [];
  for (const call of calls) {
    if (Array.isArray(call.details?.items)) todoItems = call.details.items;
  }
  const errors = calls.filter((call) => call.isError);
  const fallbackText = [...calls].reverse().find((call) => call.resultText)?.resultText || "";
  const doneCount = todoItems.filter((item: any) => item.status === "done").length;
  const progressPct = todoItems.length > 0 ? Math.round((doneCount / todoItems.length) * 100) : 0;
  const progressValue = Number.isFinite(progressPct) ? Math.max(0, Math.min(100, progressPct)) : 0;

  const collapseKey = String(blocks[0]?.id || "");
  const [override, setOverride] = useState<boolean | null>(() => getToolCollapseOverride(collapseKey));
  const collapse = resolveToolCollapse({ liveTurn, running: anyRunning, override });
  const open = collapse.open;
  const toggleOpen = () => {
    const next = nextToolCollapseOverride(open);
    setOverride(next);
    if (collapseKey) setToolCollapseOverride(collapseKey, next);
  };

  const showBody = open && (todoItems.length > 0 || errors.length > 0 || Boolean(fallbackText));

  return (
    <div
      className={`tool-card tool-card-group ${open ? "is-open" : "is-collapsed"} status-${status} ${anyError ? "is-error" : ""}`}
      data-collapsed={open ? "false" : "true"}
      data-tool-status={status}
    >
      <div
        className="tool-card-head"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button, a, input, select, textarea")) return;
          toggleOpen();
        }}
      >
        <button
          className="tool-card-toggle"
          onClick={toggleOpen}
          type="button"
          aria-expanded={open}
          title={open ? "Collapse tool details" : "Expand tool details"}
        >
          <span className="tool-chevron">{open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>
          <span className="tool-icon">
            <ToolIcon name="todo" />
          </span>
          <span className="tool-name">Todo</span>
          {summary ? (
            <span className="tool-summary" title={summary}>
              {summary}
            </span>
          ) : null}
        </button>
        <div className="tool-card-meta">
          {todoItems.length > 0 && (
            <span className="tool-progress-count" title={`${doneCount} of ${todoItems.length} done`}>
              {doneCount}/{todoItems.length}
            </span>
          )}
          {duration && <span className="tool-duration">{duration}</span>}
          {status === "running" ? (
            <Spinner size={15} className="tool-spinner" />
          ) : anyError ? (
            <IconCircleX size={16} className="tool-error-icon" aria-label="Failed" />
          ) : (
            <IconCircleCheck size={16} className="tool-check-icon" />
          )}
        </div>
      </div>

      {todoItems.length > 0 && (
        <ProgressBar
          bare
          barAs="span"
          className="todo-progress-mini"
          value={progressValue}
          role="progressbar"
          aria-label={`Todo progress: ${doneCount} of ${todoItems.length} done`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressValue}
        />
      )}

      {todoItems.length > 0 && !open && (
        <div className="tool-card-preview">
          <TodoInline items={todoItems.slice(0, 2)} animateInProgress={false} />
          {todoItems.length > 2 && <div className="tool-more-note">+{todoItems.length - 2} more…</div>}
        </div>
      )}

      {showBody && (
        <div className="tool-card-body">
          {todoItems.length > 0 && <TodoInline items={todoItems} />}
          {errors.length > 0 && (
            <pre className="tool-output-pre">
              {errors
                .map((call) => [call.summary || "Todo error", call.resultText].filter(Boolean).join("\n"))
                .join("\n\n")}
            </pre>
          )}
          {todoItems.length === 0 && errors.length === 0 && fallbackText && (
            <pre className="tool-output-pre">{fallbackText}</pre>
          )}
        </div>
      )}
    </div>
  );
}

function sameTodoGroupProps(prev: TodoGroupCardProps, next: TodoGroupCardProps): boolean {
  if (Boolean(prev.liveTurn) !== Boolean(next.liveTurn)) return false;
  if (Boolean(prev.message?.streaming) !== Boolean(next.message?.streaming)) return false;
  if (prev.blocks.length !== next.blocks.length) return false;
  for (let i = 0; i < prev.blocks.length; i++) {
    if (prev.blocks[i] !== next.blocks[i]) return false;
  }
  if (prev.toolExec !== next.toolExec) {
    for (const block of next.blocks) {
      const id = String(block?.id || "");
      if (id && prev.toolExec[id] !== next.toolExec[id]) return false;
    }
  }
  if (prev.toolResults !== next.toolResults) {
    for (const block of next.blocks) {
      const id = String(block?.id || "");
      if (id && prev.toolResults[id] !== next.toolResults[id]) return false;
    }
  }
  return true;
}

export const TodoGroupCard = React.memo(TodoGroupCardInner, sameTodoGroupProps);

function ToolCardInner({ block, message, toolResult, execution, onOpenPlan, liveTurn = false }: ToolCardProps) {
  const id = String(block?.id || "");
  const name = String(block?.name || execution?.name || toolResult?.toolName || "tool");
  const args = execution?.args ?? block?.arguments ?? {};
  const result = toolResult;
  const resultContent = execution?.resultContent ?? result?.content;
  const resultText = execution?.resultText ?? contentToText(resultContent);
  const details = execution?.details ?? result?.details;
  const status: "running" | "done" | "error" = execution
    ? execution.status
    : result
      ? result.isError
        ? "error"
        : "done"
      : message.streaming
        ? "running"
        : "done";
  const partialText = execution?.partialText || "";
  const duration = formatDuration(execution?.durationMs);
  const summary = redactPreviewText(toolSummary(name, args));
  const images = contentImages(resultContent);
  const isError = status === "error" || Boolean(result?.isError);
  const [override, setOverride] = useState<boolean | null>(() => getToolCollapseOverride(id));
  const collapse = resolveToolCollapse({ liveTurn, running: status === "running", override });
  const open = collapse.open;
  const toggleOpen = () => {
    const next = nextToolCollapseOverride(open);
    setOverride(next);
    if (id) setToolCollapseOverride(id, next);
  };

  const isPlan = name === "plan";
  const isTodo = name === "todo";
  const isSwarm = name === "subagent" || name === "swarm";
  const swarmGroups = useApp((state) => state.swarmGroups);
  const swarmGroupId = String(details?.groupId || "");
  const liveSwarmGroup = isSwarm && swarmGroupId ? swarmGroups.find((group) => group.id === swarmGroupId) || null : null;
  const swarmMode = String(details?.mode || name);
  const swarmGroupStatus = String(liveSwarmGroup?.status || details?.status || status);
  const swarmAwaiting = Boolean(liveSwarmGroup?.awaitingDecision || details?.awaitingDecision);
  const swarmDetailsAgents: any[] = Array.isArray(liveSwarmGroup?.agents)
    ? liveSwarmGroup!.agents
    : Array.isArray(details?.agents)
      ? details.agents
      : [];
  const [cardSteerAgent, setCardSteerAgent] = useState<string | null>(null);
  const [cardSteerText, setCardSteerText] = useState("");
  const swarmRequestTasks: any[] = Array.isArray(args?.tasks)
    ? args.tasks
    : args?.task
      ? [{ id: "t1", role: args.role || "coder", task: args.task, isolation: args.isolation }]
      : [];
  const swarmItems = (swarmDetailsAgents.length > 0 ? swarmDetailsAgents : swarmRequestTasks).map((item: any, idx: number) => ({
    id: String(item?.id || `t${idx + 1}`),
    displayName: typeof item?.displayName === "string" ? item.displayName : "",
    role: String(item?.role || "coder"),
    task: String(item?.task || ""),
    status: String(item?.status || (isError ? "failed" : status === "running" ? "queued" : "pending")),
    isolation: typeof item?.isolation === "string" ? item.isolation : "",
    tokens: Number(item?.tokens?.total || 0),
    durationMs: typeof item?.durationMs === "number" ? item.durationMs : undefined,
    output: String(item?.output || item?.outputPreview || item?.lastText || ""),
    activity: String(item?.activity || ""),
    awaitingDecision: Boolean(item?.awaitingDecision),
    error: String(item?.error || ""),
    changedFiles: Array.isArray(item?.changedFiles) ? item.changedFiles.map(String) : [],
    briefWarnings: Array.isArray(item?.briefWarnings) ? item.briefWarnings.map(String) : [],
    reportWarnings: Array.isArray(item?.reportWarnings) ? item.reportWarnings.map(String) : [],
    finalReport: item?.finalReport && typeof item.finalReport === "object" ? item.finalReport : null,
  }));
  const planMarkdown = typeof details?.plan === "string" ? details.plan : typeof args?.plan === "string" ? args.plan : "";
  const planTitle = details?.title || args?.title || "Plan";
  const todoItems = Array.isArray(details?.items) ? details.items : [];
  const todoDone = todoItems.filter((item: any) => item.status === "done").length;
  const todoProgressPct = todoItems.length > 0 ? Math.round((todoDone / todoItems.length) * 100) : 0;
  const todoProgressValue = Number.isFinite(todoProgressPct) ? Math.max(0, Math.min(100, todoProgressPct)) : 0;
  const bashOutput = status === "running" ? partialText || resultText : resultText;
  const editParts: { oldText: string; newText: string }[] = [];
  if (name === "edit") {
    if (Array.isArray(args?.edits)) {
      for (const edit of args.edits) {
        if (typeof edit?.oldText === "string" || typeof edit?.old_text === "string") {
          editParts.push({
            oldText: String(edit.oldText ?? edit.old_text ?? ""),
            newText: String(edit.newText ?? edit.new_text ?? ""),
          });
        }
      }
    }
    if (typeof args?.oldText === "string" || typeof args?.old_text === "string") {
      editParts.push({
        oldText: String(args.oldText ?? args.old_text ?? ""),
        newText: String(args.newText ?? args.new_text ?? ""),
      });
    }
  }
  const writeContent = typeof args?.content === "string" ? args.content : "";

  const filePath = typeof args?.path === "string" ? args.path : "";
  const canOpenFile = Boolean(filePath) && (name === "read" || name === "write" || name === "edit");

  const showBody =
    open &&
    (isPlan
      ? Boolean(planMarkdown)
      : isTodo
        ? todoItems.length > 0
        : name === "bash"
          ? Boolean(bashOutput) || status === "running"
          : name === "edit"
            ? editParts.length > 0 || Boolean(resultText)
            : name === "write"
              ? Boolean(writeContent) || Boolean(resultText)
              : isSwarm
                ? swarmItems.length > 0 || Boolean(resultText) || Boolean(details?.error)
                : Boolean(resultText) || images.length > 0 || Boolean(args && Object.keys(args).length));

  return (
    <div
      className={`tool-card ${open ? "is-open" : "is-collapsed"} status-${status} ${isError ? "is-error" : ""}`}
      data-collapsed={open ? "false" : "true"}
      data-tool-status={status}
    >
      <div
        className="tool-card-head"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button, a, input, select, textarea")) return;
          toggleOpen();
        }}
      >
        <button
          className="tool-card-toggle"
          onClick={toggleOpen}
          type="button"
          aria-expanded={open}
          title={open ? "Collapse tool details" : "Expand tool details"}
        >
          <span className="tool-chevron">{open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>
          <span className="tool-icon">
            <ToolIcon name={name} />
          </span>
          <span className="tool-name">{cleanLabel(name)}</span>
          {summary ? <span className="tool-summary">{summary}</span> : null}
        </button>
        <div className="tool-card-meta">
          {canOpenFile && (
            <button
              type="button"
              className="tool-file-open icon-btn"
              title="Open file in Workbench"
              aria-label={`Open ${filePath} in Workbench`}
              onClick={(event) => {
                event.stopPropagation();
                useApp.getState().openWorkbench("files", { file: filePath });
              }}
            >
              <IconFileText size={13} />
            </button>
          )}
          {isTodo && todoItems.length > 0 && (
            <span className="tool-progress-count" title={`${todoDone} of ${todoItems.length} done`}>
              {todoDone}/{todoItems.length}
            </span>
          )}
          {duration && <span className="tool-duration">{duration}</span>}
          {status === "running" ? (
            <Spinner size={15} className="tool-spinner" />
          ) : isError ? (
            <IconCircleX size={16} className="tool-error-icon" aria-label="Failed" />
          ) : (
            <IconCircleCheck size={16} className="tool-check-icon" />
          )}
        </div>
      </div>

      {isTodo && todoItems.length > 0 && (
        <ProgressBar
          bare
          barAs="span"
          className="todo-progress-mini"
          value={todoProgressValue}
          role="progressbar"
          aria-label={`Todo progress: ${todoDone} of ${todoItems.length} done`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={todoProgressValue}
        />
      )}

      {isTodo && todoItems.length > 0 && !open && (
        <div className="tool-card-preview">
          <TodoInline items={todoItems.slice(0, 2)} animateInProgress={false} />
          {todoItems.length > 2 && <div className="tool-more-note">+{todoItems.length - 2} more…</div>}
        </div>
      )}

      {isSwarm && swarmItems.length > 0 && !open && (
        <div className="tool-card-preview swarm-tool-preview">
          {swarmItems.slice(0, 3).map((item) => (
            <div key={item.id} className={`swarm-tool-agent-line status-${item.status}`}>
              <span className="swarm-tool-agent-glyph">
                <SwarmAgentGlyph status={item.status} />
              </span>
              {item.displayName && <span className="swarm-agent-name">{item.displayName}</span>}
              <span className="swarm-role-chip">{item.role}</span>
              <span className="swarm-tool-line-task">{item.task || item.id}</span>
              {item.isolation && <span className={`swarm-iso-chip iso-${item.isolation}`}>{item.isolation}</span>}
              <span className={`swarm-status-text status-${item.status}`}>
                {SWARM_AGENT_STATUS_LABEL[item.status] || item.status}
              </span>
            </div>
          ))}
          {swarmItems.length > 3 && <div className="tool-more-note">+{swarmItems.length - 3} more…</div>}
        </div>
      )}

      {showBody && (
        <div className="tool-card-body">
          {isPlan && (
            <div className="plan-card">
              <div className="plan-card-head">
                <div>
                  <div className="plan-card-eyebrow">Saved plan</div>
                  <div className="plan-card-title">{planTitle}</div>
                </div>
                {onOpenPlan && (
                  <button className="btn btn-ghost btn-small" onClick={onOpenPlan}>
                    Open plan
                  </button>
                )}
              </div>
              {planMarkdown && <Markdown>{planMarkdown}</Markdown>}
            </div>
          )}

          {isTodo && todoItems.length > 0 && <TodoInline items={todoItems} />}

          {isSwarm && (
            <div className="swarm-tool-body">
              <div className="swarm-tool-head">
                <span className="swarm-tool-mode">
                  {swarmMode === "subagent" ? "Subagent" : "Swarm"}
                  <span className="dot-sep">·</span>
                  {swarmItems.length} agent{swarmItems.length === 1 ? "" : "s"}
                </span>
                {details?.groupId && (
                  <code className="swarm-tool-group" title={String(details.groupId)}>
                    {String(details.groupId).replace(/^swarm-/, "")}
                  </code>
                )}
                {swarmAwaiting && (
                  <span className="swarm-decision-chip swarm-tool-decision">
                    <IconAlertTriangle size={12} /> Needs decision
                  </span>
                )}
                <span className={`swarm-status-text status-${swarmGroupStatus}`}>
                  {SWARM_AGENT_STATUS_LABEL[swarmGroupStatus] || swarmGroupStatus}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-small swarm-tool-open"
                  onClick={() => useApp.getState().setModal({ kind: "swarm" })}
                >
                  Open Mission Control
                </button>
                {swarmGroupId && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small swarm-tool-office"
                    onClick={() => useApp.getState().setModal({ kind: "swarm", payload: { view: "office", groupId: swarmGroupId } })}
                    title="Open this run in Nook Office"
                  >
                    Open Office
                  </button>
                )}
              </div>
              {swarmItems.length > 0 && (
                <div className="swarm-tool-agents">
                  {swarmItems.map((item) => (
                    <div key={item.id} className={`swarm-tool-agent status-${item.status}`}>
                      <div className="swarm-tool-agent-head">
                        <span className="swarm-tool-agent-glyph">
                          <SwarmAgentGlyph status={item.status} />
                        </span>
                        {item.displayName && <span className="swarm-agent-name">{item.displayName}</span>}
                        <span className="swarm-role-chip">{item.role}</span>
                        <span className="swarm-agent-id">{item.id}</span>
                        <span className="swarm-tool-agent-task">{item.task || "(no task)"}</span>
                        <span className="swarm-tool-agent-meta">
                          {item.isolation && <span className={`swarm-iso-chip iso-${item.isolation}`}>{item.isolation}</span>}
                          {item.activity && <span className="swarm-tool-activity">{item.activity}</span>}
                          {item.durationMs != null && <span>{formatDuration(item.durationMs)}</span>}
                          {item.tokens > 0 && <span>{formatNumber(item.tokens)} tok</span>}
                          <span className={`swarm-status-text status-${item.status}`}>
                            {SWARM_AGENT_STATUS_LABEL[item.status] || item.status}
                          </span>
                        </span>
                      </div>
                      {swarmGroupId && (
                        <div className="swarm-tool-agent-actions">
                          {item.awaitingDecision && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small swarm-card-extend"
                              onClick={() => void useApp.getState().extendSwarmAgent(swarmGroupId, item.id)}
                              title="Extend this subagent's soft deadline by 5 minutes"
                            >
                              <IconClockPlus size={12} /> Extend +5m
                            </button>
                          )}
                          {(item.status === "running" || item.awaitingDecision) && (
                            <>
                              <button
                                type="button"
                                className="btn btn-ghost btn-small swarm-card-steer"
                                onClick={() => setCardSteerAgent((current) => (current === item.id ? null : item.id))}
                                title="Send steering guidance to this subagent"
                              >
                                <IconArrowForwardUp size={12} /> Steer
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-small swarm-card-cancel"
                                onClick={() => void useApp.getState().cancelSwarmAgent(swarmGroupId, item.id)}
                                title="Stop this subagent"
                              >
                                <IconPlayerStop size={12} /> Cancel
                              </button>
                            </>
                          )}
                          {item.awaitingDecision && (
                            <button
                              type="button"
                              className="btn btn-primary btn-small swarm-card-recall"
                              onClick={() => void useApp.getState().recallSwarmAgent(swarmGroupId, item.id)}
                              title="Stop now and keep the best partial result"
                            >
                              <IconArrowBackUp size={12} /> Recall partial
                            </button>
                          )}
                          {(item.status === "running" || item.awaitingDecision) && !item.awaitingDecision && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small swarm-card-recall-ghost"
                              onClick={() => void useApp.getState().recallSwarmAgent(swarmGroupId, item.id)}
                              title="Stop and keep partial result"
                            >
                              <IconArrowBackUp size={12} /> Recall
                            </button>
                          )}
                        </div>
                      )}
                      {cardSteerAgent === item.id && (
                        <form
                          className="swarm-tool-steer-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const text = cardSteerText.trim();
                            if (!text) return;
                            void useApp.getState().steerSwarmAgent(swarmGroupId, item.id, text).then((ok) => {
                              if (ok) {
                                setCardSteerText("");
                                setCardSteerAgent(null);
                              }
                            });
                          }}
                        >
                          <input
                            type="text"
                            className="input swarm-tool-steer-input"
                            placeholder="Steer this subagent…"
                            value={cardSteerText}
                            onChange={(event) => setCardSteerText(event.target.value)}
                            autoFocus
                            aria-label="Steer subagent"
                          />
                          <button type="submit" className="btn btn-primary btn-small" disabled={!cardSteerText.trim()}>
                            <IconSend size={12} /> Send
                          </button>
                        </form>
                      )}
                      {item.error && (
                        <div className="swarm-tool-agent-error">
                          <IconAlertTriangle size={13} /> {item.error}
                        </div>
                      )}
                      {item.output && (
                        <pre className="swarm-tool-agent-output">
                          {item.output.length > 3000 ? `${item.output.slice(0, 3000)}…` : item.output}
                        </pre>
                      )}
                      {item.changedFiles.length > 0 && (
                        <div className="swarm-tool-agent-files">Changed: {item.changedFiles.join(", ")}</div>
                      )}
                      {(item.briefWarnings.length > 0 || item.reportWarnings.length > 0) && (
                        <div className="swarm-agent-warnings">
                          {item.briefWarnings.map((warning: string) => <div key={`brief-${warning}`}>Brief: {warning}</div>)}
                          {item.reportWarnings.map((warning: string) => <div key={`report-${warning}`}>Report: {warning}</div>)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {swarmItems.length === 0 && resultText && <pre className="tool-output-pre">{resultText}</pre>}
            </div>
          )}

          {name === "bash" && (bashOutput || status === "running") && (
            <div className="terminal-block">
              <div className="terminal-head">
                <span className="terminal-dot" />
                <span className="terminal-label">output</span>
                {resultText && (
                  <button
                    className="terminal-copy"
                    onClick={() => void navigator.clipboard?.writeText(resultText)}
                    title="Copy output"
                  >
                    <IconCopy size={13} />
                  </button>
                )}
              </div>
              <pre className="terminal-output">
                {bashOutput || "…"}
                {status === "running" && <span className="stream-caret" />}
              </pre>
            </div>
          )}

          {name === "edit" && (
            <div className="edit-body">
              {editParts.length > 0 && editParts.map((part, idx) => <DiffView key={idx} oldText={part.oldText} newText={part.newText} />)}
              {!editParts.length && resultText && <pre className="tool-output-pre">{resultText}</pre>}
            </div>
          )}

          {name === "write" && (
            <div className="write-body">
              {writeContent ? (
                <div className="code-block">
                  <div className="code-block-head">
                    <span className="code-lang">{String(args?.path || "file")}</span>
                  </div>
                  <pre className="code-pre">
                    <code>{writeContent}</code>
                  </pre>
                </div>
              ) : (
                resultText && <pre className="tool-output-pre">{resultText}</pre>
              )}
            </div>
          )}

          {images.length > 0 && (
            <div className="tool-images">
              {images.map((image, idx) => (
                <img
                  key={idx}
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt="Tool image output"
                />
              ))}
            </div>
          )}

          {!isPlan && !isTodo && !isSwarm && name !== "bash" && name !== "edit" && name !== "write" && (
            <>
              {name === "read" && images.length === 0 && resultText ? (
                <pre className="tool-output-pre">{resultText}</pre>
              ) : resultText ? (
                <pre className="tool-output-pre">{resultText}</pre>
              ) : (
                <div className="tool-args-empty">
                  <pre className="tool-output-pre">{redactPreviewText(JSON.stringify(args, null, 2), 4000)}</pre>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function sameToolCardProps(prev: ToolCardProps, next: ToolCardProps): boolean {
  if (Boolean(prev.liveTurn) !== Boolean(next.liveTurn)) return false;
  if (prev.onOpenPlan !== next.onOpenPlan) return false;
  if (prev.toolResult !== next.toolResult || prev.execution !== next.execution) return false;
  if (prev.block !== next.block) return false;
  if (prev.message !== next.message && Boolean(prev.message?.streaming) !== Boolean(next.message?.streaming)) return false;
  return true;
}

export const ToolCard = React.memo(ToolCardInner, sameToolCardProps);
