import React, { useEffect, useMemo, useState } from "react";
import { diffLines } from "diff";
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconBrain,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCircleCheck,
  IconCircleX,
  IconClipboardList,
  IconCopy,
  IconFilePencil,
  IconFilePlus,
  IconFileText,
  IconFolder,
  IconFolderSearch,
  IconGlobe,
  IconLink,
  IconListCheck,
  IconLoader2,
  IconMap,
  IconMessageCircleQuestion,
  IconSearch,
  IconTerminal2,
  IconTool,
} from "@tabler/icons-react";
import { cleanLabel, formatDuration } from "../../lib/format";
import { contentImages, contentToText, toolSummary } from "../../lib/messages";
import type { ToolExecution, UIMessage } from "../../types";
import { Markdown } from "./Markdown";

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

function DiffView({ oldText, newText }: { oldText: string; newText: string }) {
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
}

function TodoInline({ items }: { items: any[] }) {
  return (
    <div className="todo-inline">
      {items.map((item) => (
        <div key={item.id} className={`todo-inline-row status-${item.status}`}>
          {item.status === "done" ? (
            <IconCircleCheck size={15} />
          ) : item.status === "in_progress" ? (
            <IconLoader2 size={15} className="spin" />
          ) : item.status === "blocked" ? (
            <IconAlertTriangle size={15} />
          ) : (
            <span className="todo-pending-dot" />
          )}
          <div className="todo-inline-text">
            <div className="todo-inline-title">
              {!/^\s*#?\d+[.)]?\s/.test(String(item.title || "")) && <span className="todo-id">#{item.id}</span>}{" "}
              {item.title}
            </div>
            {item.details && <div className="todo-inline-details">{item.details}</div>}
            {item.report && (
              <div className="todo-inline-report">
                <span className="todo-report-tag">Report</span>
                <span className="todo-report-text">{item.report}</span>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export interface ToolCardProps {
  block: any;
  message: UIMessage;
  toolResult?: UIMessage;
  execution?: ToolExecution;
  onOpenPlan?: () => void;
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
}

/** Renders a batch of consecutive `todo` tool calls from one assistant message as a single tool card. */
export function TodoGroupCard({ blocks, message, toolResults, toolExec }: TodoGroupCardProps) {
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

  const [open, setOpen] = useState(anyError);
  useEffect(() => {
    if (anyError) setOpen(true);
  }, [anyError]);

  const showBody = open && (todoItems.length > 0 || errors.length > 0 || Boolean(fallbackText));

  return (
    <div className={`tool-card tool-card-group ${open ? "is-open" : ""} status-${status} ${anyError ? "is-error" : ""}`}>
      <div className="tool-card-head">
        <button className="tool-card-toggle" onClick={() => setOpen((value) => !value)} type="button" aria-expanded={open}>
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
            <IconLoader2 size={15} className="spin tool-spinner" />
          ) : anyError ? (
            <IconCircleX size={16} className="tool-error-icon" />
          ) : (
            <IconCircleCheck size={16} className="tool-check-icon" />
          )}
        </div>
      </div>

      {todoItems.length > 0 && (
        <div className="todo-progress-mini" aria-hidden="true">
          <span style={{ width: `${progressPct}%` }} />
        </div>
      )}

      {todoItems.length > 0 && !open && (
        <div className="tool-card-preview">
          <TodoInline items={todoItems.slice(0, 2)} />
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

export function ToolCard({ block, message, toolResult, execution, onOpenPlan }: ToolCardProps) {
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
  const summary = toolSummary(name, args);
  const images = contentImages(resultContent);
  const isError = status === "error" || Boolean(result?.isError);
  const [open, setOpen] = useState(isError);

  useEffect(() => {
    if (isError) setOpen(true);
  }, [isError]);

  const isPlan = name === "plan";
  const isTodo = name === "todo";
  const planMarkdown = typeof details?.plan === "string" ? details.plan : typeof args?.plan === "string" ? args.plan : "";
  const planTitle = details?.title || args?.title || "Plan";
  const todoItems = Array.isArray(details?.items) ? details.items : [];
  const todoDone = todoItems.filter((item: any) => item.status === "done").length;
  const todoProgressPct = todoItems.length > 0 ? Math.round((todoDone / todoItems.length) * 100) : 0;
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

  const showBody =
    open &&
    (isPlan
      ? Boolean(planMarkdown)
      : isTodo
        ? todoItems.length > 0
        : name === "bash"
          ? Boolean(bashOutput)
          : name === "edit"
            ? editParts.length > 0 || Boolean(resultText)
            : name === "write"
              ? Boolean(writeContent) || Boolean(resultText)
              : Boolean(resultText) || images.length > 0 || Boolean(args && Object.keys(args).length));

  return (
    <div className={`tool-card ${open ? "is-open" : ""} status-${status} ${isError ? "is-error" : ""}`}>
      <div className="tool-card-head">
        <button className="tool-card-toggle" onClick={() => setOpen((v) => !v)} type="button" aria-expanded={open}>
          <span className="tool-chevron">{open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>
          <span className="tool-icon">
            <ToolIcon name={name} />
          </span>
          <span className="tool-name">{cleanLabel(name)}</span>
          {summary ? <span className="tool-summary">{summary}</span> : null}
        </button>
        <div className="tool-card-meta">
          {isTodo && todoItems.length > 0 && (
            <span className="tool-progress-count" title={`${todoDone} of ${todoItems.length} done`}>
              {todoDone}/{todoItems.length}
            </span>
          )}
          {duration && <span className="tool-duration">{duration}</span>}
          {status === "running" ? (
            <IconLoader2 size={15} className="spin tool-spinner" />
          ) : isError ? (
            <IconCircleX size={16} className="tool-error-icon" />
          ) : (
            <IconCircleCheck size={16} className="tool-check-icon" />
          )}
        </div>
      </div>

      {isTodo && todoItems.length > 0 && (
        <div className="todo-progress-mini" aria-hidden="true">
          <span style={{ width: `${todoProgressPct}%` }} />
        </div>
      )}

      {isTodo && todoItems.length > 0 && !open && (
        <div className="tool-card-preview">
          <TodoInline items={todoItems.slice(0, 2)} />
          {todoItems.length > 2 && <div className="tool-more-note">+{todoItems.length - 2} more…</div>}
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

          {!isPlan && !isTodo && name !== "bash" && name !== "edit" && name !== "write" && (
            <>
              {name === "read" && images.length === 0 && resultText ? (
                <pre className="tool-output-pre">{resultText}</pre>
              ) : resultText ? (
                <pre className="tool-output-pre">{resultText}</pre>
              ) : (
                <div className="tool-args-empty">
                  <pre className="tool-output-pre">{JSON.stringify(args, null, 2)}</pre>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
