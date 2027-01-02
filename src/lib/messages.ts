import type { QueueState, UIMessage } from "../types";
import { composerDraftKey } from "./composer-drafts";
import { isSensitiveKey, redactSecretText } from "../../agent/extensions/ui/secret-redaction";

let keyCounter = 1;
export function nextKey(prefix = "m"): string {
  return `${prefix}-${Date.now().toString(36)}-${keyCounter++}`;
}

export function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "thinking" && typeof block.thinking === "string") parts.push(block.thinking);
    else if (block.type === "image") parts.push("[image]");
  }
  return parts.join("\n\n");
}

export function contentTextBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as any[])
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n\n");
}

export function contentImages(content: unknown): { data: string; mimeType: string }[] {
  if (!Array.isArray(content)) return [];
  return (content as any[])
    .filter((b) => b?.type === "image" && typeof b.data === "string")
    .map((b) => ({ data: b.data, mimeType: typeof b.mimeType === "string" ? b.mimeType : "image/png" }));
}

export function normalizeAssistantContent(content: unknown): any[] {
  if (Array.isArray(content)) return content as any[];
  if (typeof content === "string") return [{ type: "text", text: content }];
  return [];
}

export function uiMessageFromRaw(raw: any, keyPrefix = "m"): UIMessage {
  const role = typeof raw?.role === "string" ? raw.role : "unknown";
  return {
    key: nextKey(keyPrefix),
    role,
    content: raw?.content ?? (role === "assistant" ? [] : ""),
    timestamp: typeof raw?.timestamp === "number" ? raw.timestamp : Date.now(),
    model: raw?.model,
    provider: raw?.provider,
    stopReason: raw?.stopReason,
    errorMessage: raw?.errorMessage,
    usage: raw?.usage,
    thinkingLevel: raw?.thinkingLevel,
    toolCallId: raw?.toolCallId,
    toolName: raw?.toolName,
    details: raw?.details,
    isError: raw?.isError,
    customType: raw?.customType,
    display: raw?.display,
    command: raw?.command,
    output: raw?.output,
    exitCode: raw?.exitCode,
    summary: raw?.summary,
    fromId: raw?.fromId,
    tokensBefore: raw?.tokensBefore,
    nestedCalls: raw?.nestedCalls,
  };
}

export const EMPTY_QUEUE_STATE: QueueState = { steering: [], followUp: [] };

/**
 * Stable per-session runtime key matching the composer draft/pool scheme:
 * existing chats are keyed by `session:<path>`, unsent new chats by
 * `new:<normalized workspace>`.
 */
export function sessionRuntimeKey(sessionPath: string | null | undefined, cwd?: string | null): string {
  return composerDraftKey(sessionPath, cwd);
}

export function cloneQueueState(queues: Partial<QueueState> | null | undefined): QueueState {
  const texts = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.map((item) => String(item ?? "")).filter((item) => item.trim().length > 0)
      : [];
  return {
    steering: texts(queues?.steering),
    followUp: texts(queues?.followUp),
  };
}

/**
 * Reconcile a restored/current queue snapshot with Pi's live
 * `pendingMessageCount` from `get_state`. When the session ran in the
 * background, queued messages may have been consumed while it was inactive;
 * drop the oldest entries (steering drains before follow-up) so the visible
 * queue stays truthful. Unknown counts leave the snapshot untouched.
 */
export function reconcileSessionQueues(
  queues: Partial<QueueState> | null | undefined,
  pendingMessageCount: unknown,
): QueueState {
  const next = cloneQueueState(queues);
  const pending =
    typeof pendingMessageCount === "number" && Number.isFinite(pendingMessageCount) && pendingMessageCount >= 0
      ? Math.floor(pendingMessageCount)
      : null;
  if (pending === null) return next;
  let excess = next.steering.length + next.followUp.length - pending;
  while (excess > 0 && next.steering.length > 0) {
    next.steering.shift();
    excess -= 1;
  }
  while (excess > 0 && next.followUp.length > 0) {
    next.followUp.shift();
    excess -= 1;
  }
  return next;
}

export function queueToTexts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object") {
        const content = (item as any).content ?? (item as any).message ?? (item as any).text;
        return contentToText(content);
      }
      return "";
    })
    .filter((s) => s.trim().length > 0);
}

function rawToolSummary(name: string, args: any): string {
  if (!args || typeof args !== "object") return "";
  const pick = (...keys: string[]) => {
    for (const key of keys) if (typeof args[key] === "string" && args[key].trim()) return args[key] as string;
    return "";
  };
  switch (name) {
    case "bash":
      return pick("command");
    case "read":
    case "write":
    case "edit":
      return pick("path", "file_path", "filePath");
    case "grep":
      return pick("pattern", "query");
    case "find":
      return pick("pattern", "glob", "path");
    case "ls":
      return pick("path");
    case "todo": {
      const completionIds = Array.isArray(args.completions)
        ? args.completions
            .map((entry: any) => (typeof entry?.id === "number" ? `#${entry.id}` : ""))
            .filter(Boolean)
            .join(",")
        : "";
      const target = typeof args.id === "number" ? `#${args.id}` : completionIds ? `[${completionIds}]` : "";
      return [pick("action"), target, pick("title")].filter(Boolean).join(" ");
    }
    case "plan":
      return pick("title") || "drafting plan…";
    case "memory":
      return pick("action", "file");
    case "nook_config":
      return pick("action");
    case "web_search":
    case "ollama_web_search":
      return pick("query", "queries");
    case "fetch_content":
    case "ollama_web_fetch":
      return pick("url");
    case "ask_user_question":
      return Array.isArray(args.questions) ? `${args.questions.length} question(s)` : "";
    case "subagent": {
      const role = pick("role") || "coder";
      const task = pick("task");
      return task ? `${role} · ${task}` : role;
    }
    case "swarm": {
      const count = Array.isArray(args.tasks) ? args.tasks.length : 0;
      const title = pick("title");
      return `${count} task${count === 1 ? "" : "s"}${title ? ` · ${title}` : ""}`;
    }
    default: {
      let sensitiveOnly = false;
      for (const [key, value] of Object.entries(args)) {
        if (typeof value !== "string" || !value.trim()) continue;
        if (isSensitiveKey(key)) {
          sensitiveOnly = true;
          continue;
        }
        return value;
      }
      return sensitiveOnly ? "••••" : "";
    }
  }
}

export function toolSummary(name: string, args: any): string {
  return redactSecretText(rawToolSummary(name, args), "••••");
}
