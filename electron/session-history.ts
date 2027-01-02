/**
 * Session history — read-only full active-branch history for the Chat History
 * modal (pure Node, no Electron imports).
 *
 * Pi's RPC `get_messages` only returns the current LLM context (post-compaction).
 * The session JSONL keeps the full active branch as a parentId chain ending at
 * the last/current entry. This module incrementally parses the JSONL file with
 * a byte-offset cache (bounded LRU), reconstructs the active branch including
 * pre-compaction messages and compaction/branch-summary notices, and projects
 * it into a bounded `SessionHistoryResult` for the renderer.
 *
 * Bounds:
 *   - Every user message on the active branch is kept with its full prompt text.
 *     Embedded `<pi_nook_attachments>` file bodies are reduced to metadata tags
 *     (names/paths/sizes are preserved for display and search).
 *   - Historical image base64 data is replaced by a compact omitted placeholder.
 *   - Assistant text/thinking/tool-call arguments and notice/bash/custom fields
 *     are per-field capped; if any field is capped or payload scaling kicks in,
 *     `truncated` is true.
 *   - The final IPC payload is scaled down (non-user fields first) to stay under
 *     `SESSION_HISTORY_MAX_PAYLOAD_BYTES` (16 MB). User text is never dropped or
 *     truncated by the scaler.
 */
import { closeSync, existsSync, openSync, readSync, realpathSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import path from "node:path";
import { ATTACHMENT_END, ATTACHMENT_START } from "../src/lib/attachments.ts";
import type { SessionHistoryResult, UIMessage } from "../src/types.ts";

export const SESSION_HISTORY_MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
export const SESSION_HISTORY_MAX_ASSISTANT_TEXT_CHARS = 12_000;
export const SESSION_HISTORY_MAX_THINKING_CHARS = 8_000;
export const SESSION_HISTORY_MAX_NOTICE_CHARS = 16_000;
export const SESSION_HISTORY_MAX_BASH_COMMAND_CHARS = 2_000;
export const SESSION_HISTORY_MAX_BASH_OUTPUT_CHARS = 8_000;
export const SESSION_HISTORY_MAX_CUSTOM_CHARS = 8_000;
export const SESSION_HISTORY_MAX_ERROR_CHARS = 2_000;
export const SESSION_HISTORY_MAX_TOOL_ARG_CHARS = 400;
export const SESSION_HISTORY_MAX_TOOL_ARGS_KEYS = 16;
export const SESSION_HISTORY_MAX_TOOL_ARRAY_ITEMS = 8;
export const SESSION_HISTORY_READ_CHUNK_BYTES = 2 * 1024 * 1024;
export const SESSION_HISTORY_CACHE_ENTRIES = 4;
export const SESSION_HISTORY_CACHE_PROJECTED_BYTES = 128 * 1024 * 1024;

const SAMPLE_BYTES = 4096;

export type SessionHistoryNodeRole =
  | "user"
  | "assistant"
  | "compactionSummary"
  | "branchSummary"
  | "bashExecution"
  | "custom";

export interface SessionHistoryNode {
  role: SessionHistoryNodeRole;
  timestamp: number;
  content: any;
  summary?: string;
  command?: string;
  output?: string;
  exitCode?: number;
  customType?: string;
  display?: boolean;
  tokensBefore?: number;
  fromId?: string | null;
  errorMessage?: string;
  /** True when a displayed field (text/thinking/tool args/notice/image) was capped or omitted. */
  capped: boolean;
}

export interface GetSessionHistoryOptions {
  /** Override the IPC payload budget (bytes). Main tests use a small value. */
  maxPayloadBytes?: number;
}

interface HistoryIndexNode {
  parentId: string | null;
  record: SessionHistoryNode | null;
}

interface HistorySessionCache {
  path: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  /** Bytes consumed from the file (includes any incomplete trailing line bytes). */
  offset: number;
  /** Incomplete trailing bytes not yet terminated by a newline. */
  pending: Buffer;
  prefixSample: Buffer;
  tailSample: Buffer;
  nodes: Map<string, HistoryIndexNode>;
  lastId: string | null;
  anonCounter: number;
  sessionId: string | null;
  cwd: string | null;
  name: string | null;
  firstUserText: string;
  corruptLines: number;
  projectedBytes: number;
}

const cache = new Map<string, HistorySessionCache>();
const pathLocks = new Map<string, Promise<unknown>>();

function realOrResolved(target: string): string {
  const resolved = path.resolve(target);
  try {
    return realpathSync.native(resolved);
  } catch {
    try {
      return realpathSync(resolved);
    } catch {
      return resolved;
    }
  }
}

/** Lexical + realpath guard: only existing `.jsonl` files strictly inside the session root. */
export function isAllowedSessionHistoryPath(sessionRoot: string | null | undefined, sessionPath: string | null | undefined): boolean {
  if (!sessionRoot || !sessionPath) return false;
  const root = path.resolve(String(sessionRoot));
  const target = path.resolve(String(sessionPath));
  if (!target.toLowerCase().endsWith(".jsonl")) return false;
  if (target === root) return false;
  if (!target.startsWith(`${root}${path.sep}`)) return false;
  try {
    if (existsSync(root) && existsSync(target)) {
      const realRoot = realOrResolved(root);
      const realTarget = realOrResolved(target);
      if (!realTarget.startsWith(`${realRoot}${path.sep}`)) return false;
    }
  } catch {
    return false;
  }
  return true;
}

function readRangeSync(targetPath: string, start: number, end: number): Buffer {
  const length = Math.max(0, end - start);
  const buffer = Buffer.alloc(length);
  if (length === 0) return buffer;
  let fd: number | null = null;
  try {
    fd = openSync(targetPath, "r");
    let offset = 0;
    while (offset < length) {
      const bytes = readSync(fd, buffer, offset, length - offset, start + offset);
      if (bytes <= 0) break;
      offset += bytes;
    }
    return offset === length ? buffer : buffer.subarray(0, offset);
  } catch {
    return Buffer.alloc(0);
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

function matchesCachedRegion(targetPath: string, cached: HistorySessionCache): boolean {
  try {
    if (cached.prefixSample.length > 0) {
      const current = readRangeSync(targetPath, 0, cached.prefixSample.length);
      if (!current.equals(cached.prefixSample)) return false;
    }
    if (cached.pending.length > 0) {
      const start = cached.offset - cached.pending.length;
      if (start < 0) return false;
      const currentTail = readRangeSync(targetPath, start, cached.offset);
      if (!currentTail.equals(cached.pending)) return false;
    }
    if (cached.tailSample.length > 0) {
      const start = cached.offset - cached.tailSample.length;
      if (start < 0) return false;
      const current = readRangeSync(targetPath, start, cached.offset);
      if (!current.equals(cached.tailSample)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function createEmptyCache(targetPath: string): HistorySessionCache {
  return {
    path: targetPath,
    size: 0,
    mtimeMs: 0,
    ctimeMs: 0,
    offset: 0,
    pending: Buffer.alloc(0),
    prefixSample: Buffer.alloc(0),
    tailSample: Buffer.alloc(0),
    nodes: new Map(),
    lastId: null,
    anonCounter: 0,
    sessionId: null,
    cwd: null,
    name: null,
    firstUserText: "",
    corruptLines: 0,
    projectedBytes: 0,
  };
}

function touchCache(entry: HistorySessionCache): void {
  if (cache.has(entry.path)) cache.delete(entry.path);
  cache.set(entry.path, entry);
  let totalBytes = 0;
  for (const item of cache.values()) totalBytes += item.projectedBytes;
  while (
    cache.size > 1 &&
    (cache.size > SESSION_HISTORY_CACHE_ENTRIES || totalBytes > SESSION_HISTORY_CACHE_PROJECTED_BYTES)
  ) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest === undefined || oldest === entry.path) break;
    const removed = cache.get(oldest);
    cache.delete(oldest);
    totalBytes -= Math.max(0, removed?.projectedBytes ?? 0);
  }
}

function capText(value: unknown, max: number): { text: string; capped: boolean } {
  const text = typeof value === "string" ? value : String(value ?? "");
  if (!Number.isFinite(max) || max <= 0) return { text: "", capped: text.length > 0 };
  if (text.length <= max) return { text, capped: false };
  return { text: `${text.slice(0, Math.max(0, max - 1))}…`, capped: true };
}

function cleanTitle(value: unknown, max = 90): string {
  const flat = String(value ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function resolveTimestamp(messageTimestamp: unknown, entryTimestamp: unknown): number {
  if (typeof messageTimestamp === "number" && Number.isFinite(messageTimestamp) && messageTimestamp > 0) return messageTimestamp;
  if (typeof messageTimestamp === "string" && messageTimestamp.trim()) {
    const parsed = Date.parse(messageTimestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof entryTimestamp === "string" && entryTimestamp.trim()) {
    const parsed = Date.parse(entryTimestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof entryTimestamp === "number" && Number.isFinite(entryTimestamp)) return entryTimestamp;
  return 0;
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content as any[]) {
    if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n\n");
}

/**
 * Keep prompt text untouched, but collapse the embedded `<pi_nook_attachments>`
 * block to its metadata tags so large text attachments do not bloat history
 * payloads. `parsePromptAttachments` only needs the opening tags + wrapper.
 */
function compactAttachmentBlock(raw: string): string {
  const start = raw.lastIndexOf(ATTACHMENT_START);
  if (start < 0) return raw;
  const end = raw.indexOf(ATTACHMENT_END, start + ATTACHMENT_START.length);
  if (end < 0) return raw;
  const block = raw.slice(start + ATTACHMENT_START.length, end);
  const tags = block.match(/<attachment\s+[^>]*?>/g) || [];
  if (tags.length === 0) return raw;
  const rebuiltTags = tags.map((tag) => (tag.endsWith("/>") ? tag : `${tag.slice(0, -1)} />`));
  const rebuilt = [ATTACHMENT_START, ...rebuiltTags, ATTACHMENT_END].join("\n");
  if (rebuilt.length >= block.length) return raw;
  return `${raw.slice(0, start)}${rebuilt}${raw.slice(end + ATTACHMENT_END.length)}`;
}

function imagePlaceholder(block: any): { block: any; omitted: boolean } {
  const mimeType = typeof block?.mimeType === "string" && block.mimeType.startsWith("image/") ? block.mimeType : "image/png";
  const hasData = typeof block?.data === "string" && block.data.length > 0;
  return {
    block: { type: "image", mimeType, data: "", omitted: true },
    omitted: hasData || block?.data === "",
  };
}

function normalizeUserContent(content: unknown): { content: any; capped: boolean } {
  if (typeof content === "string") {
    return { content: compactAttachmentBlock(content), capped: false };
  }
  if (!Array.isArray(content)) return { content: "", capped: false };
  const blocks: any[] = [];
  let capped = false;
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      blocks.push({ type: "text", text: compactAttachmentBlock(block.text) });
    } else if (block.type === "image") {
      const placeholder = imagePlaceholder(block);
      blocks.push(placeholder.block);
      capped = true;
    }
  }
  if (blocks.length === 0) return { content: "", capped };
  if (blocks.length === 1 && blocks[0].type === "text") return { content: blocks[0].text, capped };
  return { content: blocks, capped };
}

function normalizeCustomContent(content: unknown): { content: any; capped: boolean } {
  if (typeof content === "string") {
    const result = capText(compactAttachmentBlock(content), SESSION_HISTORY_MAX_CUSTOM_CHARS);
    return { content: result.text, capped: result.capped };
  }
  if (!Array.isArray(content)) return { content: "", capped: false };
  const blocks: any[] = [];
  let capped = false;
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      const result = capText(compactAttachmentBlock(block.text), SESSION_HISTORY_MAX_CUSTOM_CHARS);
      if (result.text) blocks.push({ type: "text", text: result.text });
      capped ||= result.capped;
    } else if (block.type === "image") {
      blocks.push(imagePlaceholder(block).block);
      capped = true;
    }
  }
  return { content: blocks, capped };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value ?? {});
  } catch {
    return String(value ?? "");
  }
}

function compactToolArguments(raw: unknown): { value: Record<string, any>; capped: boolean } {
  let parsed: any = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) parsed = {};
    else {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = trimmed;
      }
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (typeof parsed === "string" && parsed) {
      const result = capText(parsed, SESSION_HISTORY_MAX_TOOL_ARG_CHARS);
      return { value: { input: result.text }, capped: result.capped };
    }
    return { value: {}, capped: false };
  }
  const out: Record<string, any> = {};
  let capped = false;
  let count = 0;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (count >= SESSION_HISTORY_MAX_TOOL_ARGS_KEYS) {
      capped = true;
      break;
    }
    if (typeof value === "string") {
      const result = capText(value, SESSION_HISTORY_MAX_TOOL_ARG_CHARS);
      out[key] = result.text;
      capped ||= result.capped;
    } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
      out[key] = value;
    } else if (Array.isArray(value)) {
      if (value.length > SESSION_HISTORY_MAX_TOOL_ARRAY_ITEMS) capped = true;
      out[key] = value.slice(0, SESSION_HISTORY_MAX_TOOL_ARRAY_ITEMS).map((item) => {
        if (typeof item === "string") return capText(item, 120).text;
        if (typeof item === "number" || typeof item === "boolean" || item === null) return item;
        if (item && typeof item === "object") return capText(safeStringify(item), 160).text;
        return "";
      });
    } else if (typeof value === "object") {
      const result = capText(safeStringify(value), SESSION_HISTORY_MAX_TOOL_ARG_CHARS);
      out[key] = result.text;
      capped = true;
    }
    count += 1;
  }
  return { value: out, capped };
}

function normalizeAssistantContent(content: unknown): { content: any; capped: boolean } {
  if (typeof content === "string") {
    const result = capText(content, SESSION_HISTORY_MAX_ASSISTANT_TEXT_CHARS);
    return { content: result.text, capped: result.capped };
  }
  if (!Array.isArray(content)) return { content: [], capped: false };
  const blocks: any[] = [];
  let capped = false;
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      const result = capText(block.text, SESSION_HISTORY_MAX_ASSISTANT_TEXT_CHARS);
      if (result.text) blocks.push({ type: "text", text: result.text });
      capped ||= result.capped;
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      const result = capText(block.thinking, SESSION_HISTORY_MAX_THINKING_CHARS);
      if (result.text) blocks.push({ type: "thinking", thinking: result.text });
      capped ||= result.capped;
    } else if (block.type === "toolCall") {
      const name = typeof block.name === "string" && block.name ? block.name : "";
      if (!name) continue;
      const args = compactToolArguments(block.arguments ?? block.input ?? block.args ?? {});
      capped ||= args.capped;
      blocks.push({
        type: "toolCall",
        id: typeof block.id === "string" ? block.id : "",
        name: capText(name, 120).text,
        arguments: args.value,
      });
    } else if (block.type === "image") {
      blocks.push(imagePlaceholder(block).block);
      capped = true;
    }
  }
  return { content: blocks, capped };
}

/** Project one raw JSONL entry into a compact history node (null when not visible in Chat History). */
export function projectSessionHistoryEntry(entry: any): SessionHistoryNode | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const entryTs = entry.timestamp;

  if (entry.type === "compaction") {
    const summary = capText(String(entry.summary ?? entry.message?.summary ?? ""), SESSION_HISTORY_MAX_NOTICE_CHARS);
    if (!summary.text.trim()) return null;
    const node: SessionHistoryNode = {
      role: "compactionSummary",
      timestamp: resolveTimestamp(undefined, entryTs),
      content: "",
      summary: summary.text,
      capped: summary.capped,
    };
    if (typeof entry.tokensBefore === "number" && Number.isFinite(entry.tokensBefore)) node.tokensBefore = entry.tokensBefore;
    return node;
  }

  if (entry.type === "branch_summary") {
    const summary = capText(String(entry.summary ?? ""), SESSION_HISTORY_MAX_NOTICE_CHARS);
    if (!summary.text.trim()) return null;
    const node: SessionHistoryNode = {
      role: "branchSummary",
      timestamp: resolveTimestamp(undefined, entryTs),
      content: "",
      summary: summary.text,
      capped: summary.capped,
    };
    if (typeof entry.fromId === "string" || entry.fromId === null) node.fromId = entry.fromId ?? null;
    return node;
  }

  if (entry.type === "custom_message") {
    if (entry.display === false) return null;
    const customType = capText(typeof entry.customType === "string" ? entry.customType : "", 120);
    const normalized = normalizeCustomContent(entry.content);
    const node: SessionHistoryNode = {
      role: "custom",
      timestamp: resolveTimestamp(undefined, entryTs),
      content: normalized.content,
      customType: customType.text || undefined,
      display: true,
      capped: normalized.capped || customType.capped,
    };
    return node;
  }

  if (entry.type !== "message") return null;
  const message = entry.message;
  if (!message || typeof message !== "object") return null;
  const role = typeof message.role === "string" ? message.role : "";
  const timestamp = resolveTimestamp(message.timestamp, entryTs);

  if (role === "user") {
    const normalized = normalizeUserContent(message.content);
    return { role: "user", timestamp, content: normalized.content, capped: normalized.capped };
  }

  if (role === "assistant") {
    const normalized = normalizeAssistantContent(message.content);
    let capped = normalized.capped;
    const node: SessionHistoryNode = { role: "assistant", timestamp, content: normalized.content, capped };
    if (typeof message.errorMessage === "string" && message.errorMessage.trim()) {
      const error = capText(message.errorMessage, SESSION_HISTORY_MAX_ERROR_CHARS);
      node.errorMessage = error.text;
      capped ||= error.capped;
      node.capped = capped;
    }
    return node;
  }

  if (role === "compactionSummary" || role === "branchSummary") {
    const rawSummary =
      typeof message.summary === "string" && message.summary ? message.summary : textFromContent(message.content);
    const summary = capText(rawSummary, SESSION_HISTORY_MAX_NOTICE_CHARS);
    const node: SessionHistoryNode = {
      role,
      timestamp,
      content: "",
      summary: summary.text,
      capped: summary.capped,
    };
    if (typeof message.tokensBefore === "number" && Number.isFinite(message.tokensBefore)) node.tokensBefore = message.tokensBefore;
    if (typeof message.fromId === "string" || message.fromId === null) node.fromId = message.fromId ?? null;
    return node;
  }

  if (role === "bashExecution") {
    const command = capText(message.command ?? "", SESSION_HISTORY_MAX_BASH_COMMAND_CHARS);
    const output = capText(message.output ?? "", SESSION_HISTORY_MAX_BASH_OUTPUT_CHARS);
    const node: SessionHistoryNode = {
      role: "bashExecution",
      timestamp,
      content: "",
      command: command.text,
      output: output.text,
      capped: command.capped || output.capped,
    };
    if (typeof message.exitCode === "number" && Number.isFinite(message.exitCode)) node.exitCode = message.exitCode;
    return node;
  }

  if (role === "custom") {
    if (message.display === false) return null;
    const customType = capText(typeof message.customType === "string" ? message.customType : "", 120);
    const normalized = normalizeCustomContent(message.content);
    return {
      role: "custom",
      timestamp,
      content: normalized.content,
      customType: customType.text || undefined,
      display: true,
      capped: normalized.capped || customType.capped,
    };
  }

  return null;
}

function estimateRecordBytes(record: SessionHistoryNode): number {
  const stringSize = (value: unknown): number => {
    if (typeof value === "string") return value.length;
    if (Array.isArray(value)) {
      let total = 0;
      for (const item of value) total += stringSize(item);
      return total;
    }
    if (value && typeof value === "object") {
      let total = 0;
      for (const item of Object.values(value as Record<string, unknown>)) total += stringSize(item);
      return total;
    }
    return 0;
  };
  return 256 + stringSize(record.content) + stringSize(record.summary) + stringSize(record.command) + stringSize(record.output);
}

function applyEntry(cacheEntry: HistorySessionCache, entry: any): void {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    cacheEntry.corruptLines += 1;
    return;
  }
  if (entry.type === "session") {
    if (typeof entry.id === "string" && entry.id) cacheEntry.sessionId = entry.id;
    if (typeof entry.cwd === "string") cacheEntry.cwd = entry.cwd;
    return;
  }
  if (entry.type === "session_info" && typeof entry.name === "string" && entry.name.trim()) {
    cacheEntry.name = entry.name.trim();
  }
  if (entry.type === "message" && entry.message?.role === "user" && !cacheEntry.firstUserText) {
    const text = cleanTitle(textFromContent(entry.message.content), 120);
    if (text) cacheEntry.firstUserText = text;
  }
  let id = typeof entry.id === "string" && entry.id ? entry.id : null;
  let parentId = typeof entry.parentId === "string" && entry.parentId ? entry.parentId : null;
  if (!id) {
    // Legacy v1 linear sessions have no ids: treat entries as an append-only chain.
    id = `~anon-${++cacheEntry.anonCounter}`;
    parentId = cacheEntry.lastId;
  }
  const record = projectSessionHistoryEntry(entry);
  cacheEntry.nodes.set(id, { parentId, record });
  cacheEntry.lastId = id;
  if (record) cacheEntry.projectedBytes += estimateRecordBytes(record);
}

function ingestLine(cacheEntry: HistorySessionCache, line: Buffer | string): void {
  const text = typeof line === "string" ? line : line.toString("utf8");
  const trimmed = text.replace(/\r$/, "");
  if (!trimmed.trim()) return;
  let entry: any;
  try {
    entry = JSON.parse(trimmed);
  } catch {
    cacheEntry.corruptLines += 1;
    return;
  }
  applyEntry(cacheEntry, entry);
}

async function parseRange(cacheEntry: HistorySessionCache, targetPath: string, startOffset: number, endSize: number): Promise<void> {
  if (endSize <= startOffset) {
    cacheEntry.offset = Math.max(cacheEntry.offset, startOffset);
    return;
  }
  let handle;
  try {
    handle = await open(targetPath, "r");
  } catch {
    return;
  }
  let pendingParts: Buffer[] = cacheEntry.pending.length > 0 ? [cacheEntry.pending] : [];
  let pos = startOffset;
  try {
    while (pos < endSize) {
      const want = Math.min(SESSION_HISTORY_READ_CHUNK_BYTES, endSize - pos);
      const buffer = Buffer.allocUnsafe(want);
      let got = 0;
      while (got < want) {
        const { bytesRead } = await handle.read(buffer, got, want - got, pos + got);
        if (bytesRead <= 0) break;
        got += bytesRead;
      }
      if (got <= 0) break;
      pos += got;
      const chunk = got === want ? buffer : buffer.subarray(0, got);
      let cursor = 0;
      if (pendingParts.length > 0) {
        const newline = chunk.indexOf(0x0a);
        if (newline < 0) {
          pendingParts.push(Buffer.from(chunk));
          continue;
        }
        const parts = [...pendingParts, chunk.subarray(0, newline)];
        pendingParts = [];
        ingestLine(cacheEntry, Buffer.concat(parts));
        cursor = newline + 1;
      }
      while (cursor < chunk.length) {
        const newline = chunk.indexOf(0x0a, cursor);
        if (newline < 0) break;
        if (newline > cursor) ingestLine(cacheEntry, chunk.subarray(cursor, newline));
        cursor = newline + 1;
      }
      if (cursor < chunk.length) {
        pendingParts.push(Buffer.from(chunk.subarray(cursor)));
      }
      // Yield between chunks so a first-time parse of a ~290 MB session does not
      // starve other main-process IPC while still being chunked/incremental.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  } finally {
    try {
      await handle.close();
    } catch {
      // ignore close errors
    }
  }

  let pending = pendingParts.length > 0 ? Buffer.concat(pendingParts) : Buffer.alloc(0);
  if (pending.length > 0) {
    const text = pending.toString("utf8").replace(/\r$/, "");
    if (!text.trim()) {
      pending = Buffer.alloc(0);
    } else {
      try {
        const entry = JSON.parse(text);
        applyEntry(cacheEntry, entry);
        pending = Buffer.alloc(0);
      } catch {
        // Incomplete/truncated trailing line: keep pending for the next append.
      }
    }
  }

  cacheEntry.offset = pos;
  cacheEntry.pending = pending;
  cacheEntry.size = Math.max(pos, endSize);
  cacheEntry.prefixSample =
    cacheEntry.offset > 0
      ? readRangeSync(targetPath, 0, Math.min(SAMPLE_BYTES, cacheEntry.offset))
      : Buffer.alloc(0);
  const tailStart = Math.max(0, cacheEntry.offset - SAMPLE_BYTES);
  cacheEntry.tailSample = cacheEntry.offset > 0 ? readRangeSync(targetPath, tailStart, cacheEntry.offset) : Buffer.alloc(0);
}

async function loadCacheEntry(targetPath: string): Promise<HistorySessionCache | null> {
  let fileStat;
  try {
    fileStat = await stat(targetPath);
  } catch {
    cache.delete(targetPath);
    return null;
  }
  if (!fileStat.isFile()) return null;
  const size = Number(fileStat.size) || 0;
  const mtimeMs = Number(fileStat.mtimeMs) || 0;
  const ctimeMs = Number(fileStat.ctimeMs) || mtimeMs;
  const cached = cache.get(targetPath);
  if (cached) {
    if (size === cached.offset && matchesCachedRegion(targetPath, cached)) {
      cached.mtimeMs = mtimeMs;
      cached.ctimeMs = ctimeMs;
      cached.size = size;
      touchCache(cached);
      return cached;
    }
    if (size > cached.offset && cached.offset > 0 && matchesCachedRegion(targetPath, cached)) {
      await parseRange(cached, targetPath, cached.offset, size);
      cached.mtimeMs = mtimeMs;
      cached.ctimeMs = ctimeMs;
      cached.size = size;
      touchCache(cached);
      return cached;
    }
  }
  const fresh = createEmptyCache(targetPath);
  await parseRange(fresh, targetPath, 0, size);
  fresh.mtimeMs = mtimeMs;
  fresh.ctimeMs = ctimeMs;
  fresh.size = size;
  touchCache(fresh);
  return fresh;
}

interface BranchHistoryRecord {
  id: string;
  record: SessionHistoryNode;
}

function collectActiveBranch(cacheEntry: HistorySessionCache): { records: BranchHistoryRecord[]; branchEntries: number } {
  if (!cacheEntry.lastId) return { records: [], branchEntries: 0 };
  const chain: BranchHistoryRecord[] = [];
  const seen = new Set<string>();
  let branchEntries = 0;
  let currentId: string | null = cacheEntry.lastId;
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const node = cacheEntry.nodes.get(currentId);
    if (!node) break;
    branchEntries += 1;
    if (node.record) chain.push({ id: currentId, record: node.record });
    currentId = node.parentId;
  }
  chain.reverse();
  return { records: chain, branchEntries };
}

interface HistoryBuildCaps {
  assistantText: number;
  thinking: number;
  toolArg: number;
  notice: number;
  bash: number;
  custom: number;
  includeThinking: boolean;
  includeTools: boolean;
}

const BUILD_PASSES: HistoryBuildCaps[] = [
  {
    assistantText: SESSION_HISTORY_MAX_ASSISTANT_TEXT_CHARS,
    thinking: SESSION_HISTORY_MAX_THINKING_CHARS,
    toolArg: SESSION_HISTORY_MAX_TOOL_ARG_CHARS,
    notice: SESSION_HISTORY_MAX_NOTICE_CHARS,
    bash: SESSION_HISTORY_MAX_BASH_OUTPUT_CHARS,
    custom: SESSION_HISTORY_MAX_CUSTOM_CHARS,
    includeThinking: true,
    includeTools: true,
  },
  { assistantText: 2000, thinking: 1000, toolArg: 200, notice: 4000, bash: 2000, custom: 2000, includeThinking: true, includeTools: true },
  { assistantText: 500, thinking: 200, toolArg: 120, notice: 1000, bash: 500, custom: 500, includeThinking: true, includeTools: true },
  { assistantText: 120, thinking: 0, toolArg: 0, notice: 240, bash: 240, custom: 240, includeThinking: false, includeTools: false },
];

function recapToolArguments(value: unknown, maxChars: number): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, any> = {};
  let count = 0;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (count >= SESSION_HISTORY_MAX_TOOL_ARGS_KEYS) break;
    if (typeof item === "string") out[key] = capText(item, maxChars).text;
    else if (typeof item === "number" || typeof item === "boolean" || item === null) out[key] = item;
    else if (Array.isArray(item)) {
      out[key] = item.slice(0, SESSION_HISTORY_MAX_TOOL_ARRAY_ITEMS).map((entry) => {
        if (typeof entry === "string") return capText(entry, 80).text;
        if (typeof entry === "number" || typeof entry === "boolean" || entry === null) return entry;
        return "";
      });
    } else if (item && typeof item === "object") {
      out[key] = capText(safeStringify(item), maxChars).text;
    }
    count += 1;
  }
  return out;
}

function recapAssistantContent(content: unknown, caps: HistoryBuildCaps): any[] {
  if (typeof content === "string") {
    const text = capText(content, caps.assistantText).text;
    return text ? [{ type: "text", text }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks: any[] = [];
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      const text = capText(block.text, caps.assistantText).text;
      if (text) blocks.push({ type: "text", text });
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      if (!caps.includeThinking || caps.thinking <= 0) continue;
      const thinking = capText(block.thinking, caps.thinking).text;
      if (thinking) blocks.push({ type: "thinking", thinking });
    } else if (block.type === "toolCall") {
      if (!caps.includeTools || caps.toolArg <= 0) continue;
      const name = capText(block.name ?? "", 120).text;
      if (!name) continue;
      blocks.push({
        type: "toolCall",
        id: typeof block.id === "string" ? block.id : "",
        name,
        arguments: recapToolArguments(block.arguments ?? {}, caps.toolArg),
      });
    } else if (block.type === "image" && block.omitted) {
      blocks.push({ type: "image", mimeType: block.mimeType || "image/png", data: "", omitted: true });
    }
  }
  return blocks;
}

function recapCustomContent(content: unknown, maxChars: number): any {
  if (typeof content === "string") return capText(content, maxChars).text;
  if (!Array.isArray(content)) return "";
  const blocks: any[] = [];
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      const text = capText(block.text, maxChars).text;
      if (text) blocks.push({ type: "text", text });
    } else if (block.type === "image" && block.omitted) {
      blocks.push({ type: "image", mimeType: block.mimeType || "image/png", data: "", omitted: true });
    }
  }
  return blocks;
}

function buildMessage(id: string, node: SessionHistoryNode, caps: HistoryBuildCaps, passIndex: number): UIMessage {
  const base: UIMessage = {
    key: `entry:${id}`,
    role: node.role,
    content: node.content,
    timestamp: node.timestamp,
  };
  if (node.role === "user") return base;
  if (node.role === "assistant") {
    const content = passIndex === 0 ? node.content : recapAssistantContent(node.content, caps);
    if (node.errorMessage) {
      return { ...base, content, errorMessage: capText(node.errorMessage, Math.max(200, Math.min(caps.assistantText, SESSION_HISTORY_MAX_ERROR_CHARS))).text };
    }
    return { ...base, content };
  }
  if (node.role === "compactionSummary" || node.role === "branchSummary") {
    const message: UIMessage = {
      ...base,
      content: "",
      summary: capText(node.summary ?? "", caps.notice).text,
    };
    if (node.tokensBefore !== undefined) message.tokensBefore = node.tokensBefore;
    if (node.fromId !== undefined) message.fromId = node.fromId;
    return message;
  }
  if (node.role === "bashExecution") {
    const message: UIMessage = {
      ...base,
      content: "",
      command: capText(node.command ?? "", Math.max(120, Math.min(caps.bash, SESSION_HISTORY_MAX_BASH_COMMAND_CHARS))).text,
      output: capText(node.output ?? "", caps.bash).text,
    };
    if (node.exitCode !== undefined) message.exitCode = node.exitCode;
    return message;
  }
  const content = passIndex === 0 ? node.content : recapCustomContent(node.content, caps.custom);
  return {
    ...base,
    content,
    customType: node.customType,
    display: node.display,
  };
}

function payloadByteLength(messages: UIMessage[]): number {
  let total = 0;
  for (const message of messages) {
    try {
      total += Buffer.byteLength(JSON.stringify(message)) + 1;
    } catch {
      total += 256;
    }
  }
  return total;
}

function buildHistoryResult(
  targetPath: string,
  cacheEntry: HistorySessionCache,
  records: BranchHistoryRecord[],
  branchEntries: number,
  options?: GetSessionHistoryOptions,
): SessionHistoryResult {
  const maxPayload = Math.max(1024, Math.floor(Number(options?.maxPayloadBytes) || SESSION_HISTORY_MAX_PAYLOAD_BYTES));
  let chosen: UIMessage[] = [];
  let bytes = 0;
  let scaled = false;
  for (let pass = 0; pass < BUILD_PASSES.length; pass += 1) {
    const caps = BUILD_PASSES[pass];
    const messages = records.map((entry) => buildMessage(entry.id, entry.record, caps, pass));
    bytes = payloadByteLength(messages);
    chosen = messages;
    if (bytes <= maxPayload) break;
    if (pass < BUILD_PASSES.length - 1) scaled = true;
  }
  const anyCapped = records.some((entry) => entry.record.capped);
  const truncated = anyCapped || scaled || bytes > maxPayload;
  const userMessages = records.reduce((count, entry) => count + (entry.record.role === "user" ? 1 : 0), 0);
  const title = cacheEntry.name || cacheEntry.firstUserText || cleanTitle(path.basename(targetPath, ".jsonl"), 120);
  return {
    sessionPath: targetPath,
    sessionId: cacheEntry.sessionId,
    title,
    messages: chosen,
    truncated,
    branchEntries,
    userMessages,
    corruptLines: cacheEntry.corruptLines,
    sizeBytes: cacheEntry.size,
    payloadBytes: bytes,
  };
}

function withPathLock<T>(target: string, run: () => Promise<T>): Promise<T> {
  const previous = pathLocks.get(target) || Promise.resolve();
  const next = previous.catch(() => undefined).then(run);
  const tracked = next.catch(() => undefined);
  pathLocks.set(target, tracked);
  void tracked.finally(() => {
    if (pathLocks.get(target) === tracked) pathLocks.delete(target);
  });
  return next;
}

/**
 * Read the full active branch of a session JSONL file and project it for the
 * Chat History modal. Returns null for paths outside the session root, missing
 * files, or unreadable/non-file targets.
 */
export async function getSessionHistory(
  sessionRoot: string,
  sessionPath: string | null | undefined,
  options?: GetSessionHistoryOptions,
): Promise<SessionHistoryResult | null> {
  if (!isAllowedSessionHistoryPath(sessionRoot, sessionPath)) return null;
  const target = path.resolve(String(sessionPath));
  return withPathLock(target, async () => {
    const cacheEntry = await loadCacheEntry(target);
    if (!cacheEntry) return null;
    const { records, branchEntries } = collectActiveBranch(cacheEntry);
    return buildHistoryResult(target, cacheEntry, records, branchEntries, options);
  });
}

/** Test/diagnostic helper: clear the in-memory history cache. */
export function resetSessionHistoryCache(): void {
  cache.clear();
  pathLocks.clear();
}
