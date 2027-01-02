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
  const haystack = `${item.text} ${item.preview} #${item.ordinal}`.toLowerCase();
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
