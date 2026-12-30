import type { UIMessage } from "../types";
import { parsePromptAttachments } from "./attachments";
import { contentTextBlocks } from "./messages";

const CONTEXT_SNAPSHOT_RE = /^\s*<!--\s*pi-nook:(?:context|mode)(?:[:\s]|-->)/;

/**
 * Build the composer's up/down history from prompts already sent in this
 * conversation branch. Context snapshots and attachment payloads are skipped;
 * `extra` carries prompts sent this mount that have not landed in messages yet.
 */
export function promptHistoryFromMessages(messages: UIMessage[], extra: string[] = []): string[] {
  const entries: string[] = [];
  const push = (raw: string) => {
    const text = String(raw || "").trim();
    if (!text || CONTEXT_SNAPSHOT_RE.test(text)) return;
    if (entries[entries.length - 1] === text) return;
    entries.push(text);
  };

  for (const message of messages) {
    if (message.role !== "user") continue;
    const raw = contentTextBlocks(message.content);
    push(parsePromptAttachments(raw).text);
  }

  const seen = new Set(entries);
  for (const item of extra) {
    const text = String(item || "").trim();
    if (!text || CONTEXT_SNAPSHOT_RE.test(text) || seen.has(text)) continue;
    push(text);
    seen.add(text);
  }

  return entries;
}
