/**
 * Pure helpers for the Chat History modal (Unreleased).
 *
 * Builds the chronological "your messages" navigation list and the full
 * active-branch transcript model from UIMessage records. No React/DOM/Node
 * imports so unit evals can cover filtering, previews, attachments and stats.
 */
import type { UIMessage } from "../types";
import { contentImages, contentTextBlocks, contentToText, toolSummary } from "./messages";
import { parsePromptAttachments } from "./attachments";

export const CHAT_HISTORY_PREVIEW_MAX = 160;

export interface ChatHistoryUserItem {
  key: string;
  ordinal: number;
  timestamp: number;
  text: string;
  preview: string;
  attachmentCount: number;
  attachmentNames: string[];
  attachmentPaths: string[];
  imageCount: number;
}

export interface ChatHistoryStats {
  total: number;
  user: number;
  assistant: number;
  notices: number;
}

const HISTORY_ROLES = new Set(["user", "assistant", "compactionSummary", "branchSummary", "bashExecution", "custom"]);

export function isChatHistoryMessage(message: UIMessage | null | undefined): boolean {
  if (!message || typeof message !== "object") return false;
  const role = String(message.role || "");
  if (!HISTORY_ROLES.has(role)) return false;
  if (role === "custom" && message.display === false) return false;
  return true;
}

/** Same visible-message projection as MessageList (no system/toolResult rows). */
export function getChatHistoryMessages(messages: UIMessage[] | null | undefined): UIMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages.filter(isChatHistoryMessage);
}

export function getChatHistoryEntryKind(message: UIMessage | null | undefined): "user" | "assistant" | "notice" {
  if (message?.role === "user") return "user";
  if (message?.role === "assistant") return "assistant";
  return "notice";
}

export function collapseWhitespace(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function truncateChatHistoryPreview(text: string, max = CHAT_HISTORY_PREVIEW_MAX): string {
  const clean = collapseWhitespace(text);
  const limit = Math.max(12, Math.floor(Number(max) || CHAT_HISTORY_PREVIEW_MAX));
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit - 1).trimEnd()}…`;
}

export interface ChatHistoryUserBody {
  text: string;
  attachments: ReturnType<typeof parsePromptAttachments>["attachments"];
  images: { data: string; mimeType: string }[];
}

export function getUserMessageBody(message: UIMessage): ChatHistoryUserBody {
  const rawText = contentTextBlocks(message?.content) || contentToText(message?.content);
  const parsed = parsePromptAttachments(rawText);
  const images = contentImages(message?.content);
  const text = collapseWhitespace(parsed.text) || collapseWhitespace(rawText);
  return { text, attachments: parsed.attachments, images };
}

export function buildChatHistoryUserItems(messages: UIMessage[] | null | undefined): ChatHistoryUserItem[] {
  const users = getChatHistoryMessages(messages).filter((message) => message.role === "user");
  return users.map((message, index) => {
    const body = getUserMessageBody(message);
    const fallback =
      body.images.length > 0
        ? body.images.length === 1
          ? "[image]"
          : `[${body.images.length} images]`
        : body.attachments.length > 0
          ? body.attachments.map((attachment) => attachment.name).join(", ")
          : "[empty message]";
    const text = body.text || fallback;
    const timestamp = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : 0;
    return {
      key: message.key,
      ordinal: index + 1,
      timestamp,
      text,
      preview: truncateChatHistoryPreview(text),
      attachmentCount: body.attachments.length + body.images.length,
      attachmentNames: body.attachments.map((attachment) => attachment.name).filter(Boolean),
      attachmentPaths: body.attachments.map((attachment) => attachment.path || attachment.name).filter(Boolean),
      imageCount: body.images.length,
    };
  });
}

export function normalizeChatHistoryQuery(query: unknown): string {
  return collapseWhitespace(query).toLowerCase();
}

export function matchesChatHistoryQuery(item: ChatHistoryUserItem, query: unknown): boolean {
  const q = normalizeChatHistoryQuery(query);
  if (!q) return true;
  const attachmentText = [...(item.attachmentNames || []), ...(item.attachmentPaths || [])].join(" ");
  const haystack = `${item.text} ${item.preview} ${attachmentText} #${item.ordinal}`.toLowerCase();
  for (const token of q.split(/\s+/).filter(Boolean)) {
    if (token.startsWith("#")) {
      const ordinal = Number(token.slice(1));
      if (Number.isFinite(ordinal) && ordinal === item.ordinal) continue;
    }
    if (!haystack.includes(token)) return false;
  }
  return true;
}

export function filterChatHistoryUserItems(items: ChatHistoryUserItem[], query: unknown): ChatHistoryUserItem[] {
  const q = normalizeChatHistoryQuery(query);
  if (!q) return Array.isArray(items) ? items.slice() : [];
  if (!Array.isArray(items)) return [];
  return items.filter((item) => matchesChatHistoryQuery(item, q));
}

export function getChatHistoryStats(messages: UIMessage[] | null | undefined): ChatHistoryStats {
  const visible = getChatHistoryMessages(messages);
  let user = 0;
  let assistant = 0;
  let notices = 0;
  for (const message of visible) {
    if (message.role === "user") user += 1;
    else if (message.role === "assistant") assistant += 1;
    else notices += 1;
  }
  return { total: visible.length, user, assistant, notices };
}

/** Stable text signature used to match disk-history messages with live RPC messages. */
export function chatHistoryMessageSignature(message: UIMessage | null | undefined): string {
  if (!message || typeof message !== "object") return "";
  const role = String(message.role || "");
  if (role === "compactionSummary" || role === "branchSummary") {
    return `${role}:${collapseWhitespace(message.summary || contentToText(message.content))}`;
  }
  if (role === "bashExecution") {
    return `${role}:${collapseWhitespace(message.command || "")}:${collapseWhitespace(message.output || "").slice(0, 240)}`;
  }
  if (role === "custom") {
    return `${role}:${message.customType || ""}:${collapseWhitespace(contentToText(message.content))}`;
  }
  if (role === "user") {
    const body = getUserMessageBody(message);
    return `${role}:${body.text}:${body.attachments.map((attachment) => attachment.name).join(",")}:${body.images.length}`;
  }
  return `${role}:${collapseWhitespace(contentToText(message.content))}`;
}

/**
 * Reconcile full disk history with Pi's live context messages:
 * - reuse live store keys for messages present in both (so `jumpToChatMessage` and
 *   `.message-row[data-message-key]` keep working without key translation);
 * - keep stable `entry:*` keys for pre-compaction messages that are disk-only;
 * - append live streaming/optimistic messages that are not persisted yet.
 */
export function reconcileChatHistoryMessages(
  historyMessages: UIMessage[] | null | undefined,
  liveMessages: UIMessage[] | null | undefined,
): UIMessage[] {
  const history = Array.isArray(historyMessages) ? historyMessages.filter((message) => isChatHistoryMessage(message)) : [];
  const live = Array.isArray(liveMessages) ? liveMessages.filter((message) => isChatHistoryMessage(message)) : [];
  if (history.length === 0) return live.slice();
  const used = new Set<string>();
  const liveByKey = new Map(live.map((message) => [message.key, message]));
  const matched: (UIMessage | null)[] = new Array(history.length).fill(null);
  for (let index = 0; index < history.length; index += 1) {
    const message = history[index];
    const liveMatch = liveByKey.get(message.key);
    if (liveMatch && !used.has(liveMatch.key)) {
      matched[index] = liveMatch;
      used.add(liveMatch.key);
    }
  }
  const signatures = history.map(chatHistoryMessageSignature);
  const liveByRole = new Map<string, UIMessage[]>();
  for (const message of live) {
    if (used.has(message.key)) continue;
    const list = liveByRole.get(message.role) || [];
    list.push(message);
    liveByRole.set(message.role, list);
  }
  for (let index = 0; index < history.length; index += 1) {
    if (matched[index]) continue;
    const message = history[index];
    const candidates = liveByRole.get(message.role) || [];
    if (candidates.length === 0) continue;
    const timestamp = typeof message.timestamp === "number" ? message.timestamp : 0;
    let chosen: UIMessage | null = null;
    if (timestamp > 0) {
      chosen = candidates.find((candidate) => !used.has(candidate.key) && candidate.timestamp === timestamp) || null;
    }
    if (!chosen) {
      const signature = signatures[index];
      let bestDiff = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        if (used.has(candidate.key)) continue;
        if (chatHistoryMessageSignature(candidate) !== signature) continue;
        const diff = Math.abs((candidate.timestamp || 0) - timestamp);
        if (diff < bestDiff) {
          bestDiff = diff;
          chosen = candidate;
        }
      }
    }
    if (chosen) {
      matched[index] = chosen;
      used.add(chosen.key);
    }
  }
  const result: UIMessage[] = [];
  let maxHistoryTimestamp = 0;
  for (let index = 0; index < history.length; index += 1) {
    const message = history[index];
    if (typeof message.timestamp === "number") maxHistoryTimestamp = Math.max(maxHistoryTimestamp, message.timestamp);
    const liveMatch = matched[index];
    result.push(liveMatch && liveMatch.key !== message.key ? { ...message, key: liveMatch.key } : message);
  }
  for (const message of live) {
    if (used.has(message.key)) continue;
    const timestamp = typeof message.timestamp === "number" ? message.timestamp : 0;
    const fresh = message.streaming === true || timestamp > maxHistoryTimestamp;
    if (!fresh) continue;
    if (!message.streaming && signatures.includes(chatHistoryMessageSignature(message))) continue;
    result.push(message);
    used.add(message.key);
  }
  return result;
}

/** Search text shown in the transcript tool-call summary. */
export function summarizeChatHistoryToolCall(block: any): string {
  if (!block || typeof block !== "object") return "";
  const name = typeof block.name === "string" ? block.name.trim() : "";
  if (!name) return "";
  const args = block.arguments ?? block.input ?? {};
  let parsed: unknown = args;
  if (typeof args === "string") {
    try {
      parsed = JSON.parse(args);
    } catch {
      parsed = args;
    }
  }
  const summary = toolSummary(name, parsed);
  return summary ? `${name} ${summary}` : name;
}

export function chatHistoryNoticeText(message: UIMessage): string {
  const role = String(message?.role || "");
  if (role === "compactionSummary" || role === "branchSummary") {
    return collapseWhitespace(message.summary || contentToText(message.content));
  }
  if (role === "bashExecution") {
    const command = collapseWhitespace(message.command || "");
    const output = collapseWhitespace(message.output || "");
    return [command ? `$ ${command}` : "", output].filter(Boolean).join("\n").trim();
  }
  return collapseWhitespace(contentToText(message.content));
}
