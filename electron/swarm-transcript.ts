/**
 * Read-only transcript reader for Swarm child sessions.
 *
 * Child Pi sessions live under `<sessionRoot>/swarm/*.jsonl` and are
 * append-only. This reader parses the JSONL incrementally (byte-offset cache)
 * into a compact event list for the Mission Control / Nook Office agent chat
 * drawer. It never executes anything and path-guards every read inside the
 * swarm session root.
 */

import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { resolveSessionRoot } from "./pi-binary.ts";

export interface SwarmTranscriptEvent {
  id: string;
  kind: "user" | "assistant" | "thinking" | "tool_call" | "tool_result" | "error" | "meta";
  timestamp: number;
  role?: string;
  text?: string;
  toolName?: string;
  toolCallId?: string;
  args?: string;
  output?: string;
  isError?: boolean;
  stopReason?: string;
  errorMessage?: string;
  model?: string;
  provider?: string;
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost?: number;
}

export interface SwarmTranscriptResult {
  sessionPath: string;
  events: SwarmTranscriptEvent[];
  error?: string;
}

interface TranscriptCacheEntry {
  /** Bytes consumed from the file (always == last read size). */
  offset: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  /** Incomplete trailing bytes; kept raw so split UTF-8 is never corrupted. */
  remainder: Buffer;
  events: SwarmTranscriptEvent[];
  inode?: number;
  prefixSample: Buffer;
  tailSample: Buffer;
}

const MAX_TEXT_CHARS = 16_000;
const MAX_ARGS_CHARS = 4_000;
const MAX_OUTPUT_CHARS = 8_000;
const MAX_TRANSCRIPT_EVENTS = 600;
const SAMPLE_BYTES = 64;

const transcriptCache = new Map<string, TranscriptCacheEntry>();
const MAX_TRANSCRIPT_CACHE_ENTRIES = 64;

function setCachedTranscript(key: string, entry: TranscriptCacheEntry): void {
  transcriptCache.delete(key);
  transcriptCache.set(key, entry);
  while (transcriptCache.size > MAX_TRANSCRIPT_CACHE_ENTRIES) {
    const oldest = transcriptCache.keys().next().value;
    if (oldest === undefined) break;
    transcriptCache.delete(oldest);
  }
}

export function resetSwarmTranscriptCache(): void {
  transcriptCache.clear();
}

function swarmSessionRoot(agentDir: string): string {
  return path.resolve(resolveSessionRoot(agentDir), "swarm");
}

/**
 * Resolve a child session path, returning null when it escapes the swarm
 * session root or is not a `.jsonl` file. Symlinks are checked with realpath
 * when the file exists.
 */
export function resolveSwarmTranscriptPath(agentDir: string, sessionPath: unknown): string | null {
  if (typeof sessionPath !== "string" || !sessionPath.trim()) return null;
  const root = swarmSessionRoot(agentDir);
  const candidate = path.resolve(sessionPath.trim());
  if (!candidate.endsWith(".jsonl")) return null;
  const rootPrefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (!candidate.startsWith(rootPrefix)) return null;
  if (existsSync(candidate)) {
    try {
      const realRoot = existsSync(root) ? realpathSync(root) : root;
      const realCandidate = realpathSync(candidate);
      const realPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
      if (!realCandidate.startsWith(realPrefix)) return null;
      return candidate;
    } catch {
      return null;
    }
  }
  return candidate;
}

function capText(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : String(value ?? "");
  return text.length > max ? `${text.slice(0, max)}\n…[truncated]` : text;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as any;
    if (typeof item.text === "string" && item.text) parts.push(item.text);
  }
  return parts.join("\n\n");
}

function timestampOf(entry: any, fallback: number): number {
  if (typeof entry?.timestamp === "number" && Number.isFinite(entry.timestamp)) return entry.timestamp;
  if (typeof entry?.timestamp === "string") {
    const parsed = Date.parse(entry.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizeUsage(usage: any): SwarmTranscriptEvent["usage"] | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const input = Number(usage.input ?? usage.prompt_tokens) || 0;
  const output = Number(usage.output ?? usage.completion_tokens) || 0;
  const cacheRead = Number(usage.cacheRead) || 0;
  const cacheWrite = Number(usage.cacheWrite) || 0;
  const total = Number(usage.totalTokens ?? usage.total_tokens ?? usage.total) || input + output + cacheRead + cacheWrite;
  if (!input && !output && !cacheRead && !cacheWrite && !total) return undefined;
  return { input, output, cacheRead, cacheWrite, total };
}

function entriesToEvents(entries: any[], baseTime: number): SwarmTranscriptEvent[] {
  const events: SwarmTranscriptEvent[] = [];
  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const entry = entries[entryIndex];
    if (!entry || typeof entry !== "object") continue;
    const entryId = typeof entry.id === "string" && entry.id ? entry.id : `entry-${entryIndex}`;
    const timestamp = timestampOf(entry, baseTime + entryIndex);
    if (entry.type === "custom") {
      const customType = typeof entry.customType === "string" ? entry.customType : "custom";
      if (customType === "nook-context-marker") continue;
      events.push({ id: `${entryId}:custom`, kind: "meta", timestamp, role: "custom", text: `${customType}`, toolName: customType });
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (!message || typeof message !== "object") continue;
    const role = String(message.role || "");
    if (role === "system") continue;
    if (role === "user") {
      const text = capText(contentText(message.content), MAX_TEXT_CHARS);
      events.push({ id: `${entryId}:user`, kind: "user", timestamp, role: "user", text });
      continue;
    }
    if (role === "assistant") {
      const content = Array.isArray(message.content) ? message.content : [];
      const usage = normalizeUsage(message.usage);
      const cost = typeof message.usage?.cost === "number" ? message.usage.cost : Number(message.usage?.cost?.total) || undefined;
      const meta = {
        model: typeof message.model === "string" ? message.model : undefined,
        provider: typeof message.provider === "string" ? message.provider : undefined,
        usage,
        cost: cost && Number.isFinite(cost) ? cost : undefined,
        stopReason: typeof message.stopReason === "string" ? message.stopReason : undefined,
        errorMessage: typeof message.errorMessage === "string" ? message.errorMessage : undefined,
      };
      let blockIndex = 0;
      let emittedText = false;
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const item = block as any;
        const blockId = `${entryId}:${blockIndex}`;
        blockIndex += 1;
        if (item.type === "thinking" && typeof item.thinking === "string" && item.thinking.trim()) {
          events.push({ id: `${blockId}:thinking`, kind: "thinking", timestamp, role: "assistant", text: capText(item.thinking, MAX_TEXT_CHARS) });
        } else if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
          emittedText = true;
          events.push({
            id: `${blockId}:text`,
            kind: "assistant",
            timestamp,
            role: "assistant",
            text: capText(item.text, MAX_TEXT_CHARS),
            ...meta,
          });
        } else if (item.type === "toolCall") {
          let args = "";
          try {
            args = typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {});
          } catch {
            args = String(item.arguments ?? "");
          }
          events.push({
            id: `${blockId}:tool_call`,
            kind: "tool_call",
            timestamp,
            role: "assistant",
            toolName: typeof item.name === "string" ? item.name : "tool",
            toolCallId: typeof item.id === "string" ? item.id : undefined,
            args: capText(args, MAX_ARGS_CHARS),
          });
        }
      }
      if (!emittedText && (meta.stopReason || meta.errorMessage || usage)) {
        events.push({ id: `${entryId}:meta`, kind: "assistant", timestamp, role: "assistant", text: "", ...meta });
      }
      if (meta.errorMessage) {
        events.push({
          id: `${entryId}:error`,
          kind: "error",
          timestamp,
          role: "assistant",
          text: capText(meta.errorMessage, MAX_TEXT_CHARS),
          errorMessage: meta.errorMessage,
          isError: true,
        });
      }
      continue;
    }
    if (role === "toolResult") {
      const text = capText(contentText(message.content), MAX_OUTPUT_CHARS);
      const detailsError = Boolean(message.isError || message.details?.isError || message.error);
      const event: SwarmTranscriptEvent = {
        id: `${entryId}:tool_result`,
        kind: "tool_result",
        timestamp,
        role: "tool",
        toolName: typeof message.toolName === "string" ? message.toolName : undefined,
        toolCallId: typeof message.toolCallId === "string" ? message.toolCallId : undefined,
        output: text,
        isError: detailsError,
      };
      events.push(event);
      continue;
    }
    // Any other role: surface as meta when it has text.
    const text = capText(contentText(message.content), MAX_TEXT_CHARS);
    if (text) events.push({ id: `${entryId}:${role || "meta"}`, kind: "meta", timestamp, role: role || "meta", text });
  }
  return events;
}

/**
 * Read (and incrementally cache) a Swarm child transcript. The session path is
 * validated against `<sessionRoot>/swarm`; invalid paths return an error
 * result with no events.
 */
export function readSwarmTranscript(agentDir: string, sessionPath: unknown): SwarmTranscriptResult {
  const resolved = resolveSwarmTranscriptPath(agentDir, sessionPath);
  if (!resolved) {
    return { sessionPath: typeof sessionPath === "string" ? sessionPath : "", events: [], error: "Session path is outside the swarm session root or is not a .jsonl file" };
  }
  if (!existsSync(resolved)) {
    return { sessionPath: resolved, events: [], error: "Session file not found" };
  }
  let stat;
  try {
    stat = statSync(resolved);
  } catch (error) {
    return { sessionPath: resolved, events: [], error: error instanceof Error ? error.message : String(error) };
  }
  const size = Number(stat.size) || 0;
  const mtimeMs = Number(stat.mtimeMs) || 0;
  const ctimeMs = Number(stat.ctimeMs) || mtimeMs;
  let cached = transcriptCache.get(resolved);
  const inodeChanged = Boolean(cached && cached.inode !== undefined && stat.ino !== 0 && cached.inode !== stat.ino);
  if (!cached || inodeChanged || size < cached.offset) {
    cached = parseSwarmTranscriptFull(resolved, stat);
    setCachedTranscript(resolved, cached);
    return { sessionPath: resolved, events: [...cached.events] };
  }
  const stampChanged = Math.floor(cached.mtimeMs) !== Math.floor(mtimeMs) || Math.floor(cached.ctimeMs) !== Math.floor(ctimeMs);
  if (size === cached.offset) {
    // Same-size rewrite (mtime/ctime changed) invalidates the whole cache.
    if (stampChanged) {
      cached = parseSwarmTranscriptFull(resolved, stat);
      setCachedTranscript(resolved, cached);
    } else {
      cached.mtimeMs = mtimeMs;
      cached.ctimeMs = ctimeMs;
      cached.size = size;
    }
    return { sessionPath: resolved, events: [...cached.events] };
  }
  // A truncate+regrow past the old offset can arrive with size > offset;
  // compare the cached prefix/tail region before trusting incremental reads.
  if (stampChanged && !matchesCachedTranscriptRegion(resolved, cached)) {
    cached = parseSwarmTranscriptFull(resolved, stat);
    setCachedTranscript(resolved, cached);
    return { sessionPath: resolved, events: [...cached.events] };
  }
  try {
    const chunk = readTranscriptRange(resolved, cached.offset, size);
    const combined = cached.remainder.length > 0 ? Buffer.concat([cached.remainder, chunk]) : chunk;
    const { entries, remainder } = consumeTranscriptBuffer(combined);
    cached.remainder = remainder;
    if (entries.length > 0) {
      cached.events.push(...entriesToEvents(entries, Date.now()));
      if (cached.events.length > MAX_TRANSCRIPT_EVENTS) {
        cached.events = cached.events.slice(-MAX_TRANSCRIPT_EVENTS);
      }
    }
    cached.offset = size;
    cached.size = size;
    cached.mtimeMs = mtimeMs;
    cached.ctimeMs = ctimeMs;
    try {
      const sampleLength = Math.min(SAMPLE_BYTES, size);
      cached.tailSample = sampleLength > 0 ? readTranscriptRange(resolved, size - sampleLength, size) : Buffer.alloc(0);
      if (cached.prefixSample.length === 0 && sampleLength > 0) {
        cached.prefixSample = readTranscriptRange(resolved, 0, sampleLength);
      }
    } catch {
      // samples are only an invalidation heuristic
    }
  } catch (error) {
    return { sessionPath: resolved, events: [...cached.events], error: error instanceof Error ? error.message : String(error) };
  }
  return { sessionPath: resolved, events: [...cached.events] };
}

function readTranscriptRange(filePath: string, start: number, end: number): Buffer {
  const length = Math.max(0, end - start);
  const buffer = Buffer.alloc(length);
  if (length === 0) return buffer;
  const fd = openSync(filePath, "r");
  try {
    let offset = 0;
    while (offset < length) {
      const bytes = readSync(fd, buffer, offset, length - offset, start + offset);
      if (bytes <= 0) break;
      offset += bytes;
    }
    return offset === length ? buffer : buffer.subarray(0, offset);
  } finally {
    try {
      closeSync(fd);
    } catch {}
  }
}

function consumeTranscriptBuffer(buffer: Buffer): { entries: any[]; remainder: Buffer } {
  const entries: any[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] !== 0x0a) continue;
    const line = buffer.subarray(start, i);
    start = i + 1;
    const text = line.toString("utf8").replace(/\r$/, "").trim();
    if (!text) continue;
    try {
      entries.push(JSON.parse(text));
    } catch {
      // ignore corrupt line
    }
  }
  let remainder = Buffer.from(buffer.subarray(start));
  if (remainder.length > 0) {
    const text = remainder.toString("utf8").replace(/\r$/, "").trim();
    if (!text) {
      remainder = Buffer.alloc(0);
    } else {
      try {
        // A complete trailing JSON entry without a newline is ingested now.
        entries.push(JSON.parse(text));
        remainder = Buffer.alloc(0);
      } catch {
        // incomplete or split multibyte tail: keep raw bytes for the next read
      }
    }
  }
  return { entries, remainder };
}

function matchesCachedTranscriptRegion(filePath: string, cached: TranscriptCacheEntry): boolean {
  try {
    if (cached.prefixSample.length > 0) {
      const current = readTranscriptRange(filePath, 0, cached.prefixSample.length);
      if (!current.equals(cached.prefixSample)) return false;
    }
    if (cached.remainder.length > 0) {
      const start = cached.offset - cached.remainder.length;
      if (start < 0) return false;
      const currentTail = readTranscriptRange(filePath, start, cached.offset);
      if (!currentTail.equals(cached.remainder)) return false;
    }
    if (cached.tailSample.length > 0) {
      const start = cached.offset - cached.tailSample.length;
      if (start < 0) return false;
      const current = readTranscriptRange(filePath, start, cached.offset);
      if (!current.equals(cached.tailSample)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function parseSwarmTranscriptFull(filePath: string, stat: ReturnType<typeof statSync>): TranscriptCacheEntry {
  let buffer: Buffer = Buffer.alloc(0);
  try {
    buffer = readTranscriptRange(filePath, 0, Number(stat.size) || 0);
  } catch {
    // keep empty cache for unreadable/partially written files
  }
  const { entries, remainder } = consumeTranscriptBuffer(buffer);
  let events: SwarmTranscriptEvent[] = entries.length > 0 ? entriesToEvents(entries, Date.now()) : [];
  if (events.length > MAX_TRANSCRIPT_EVENTS) events = events.slice(-MAX_TRANSCRIPT_EVENTS);
  const sampleLength = Math.min(SAMPLE_BYTES, buffer.length);
  return {
    offset: buffer.length,
    size: Number(stat.size) || buffer.length,
    mtimeMs: Number(stat.mtimeMs) || 0,
    ctimeMs: Number(stat.ctimeMs) || Number(stat.mtimeMs) || 0,
    remainder,
    events,
    inode: Number(stat.ino) || 0,
    prefixSample: sampleLength > 0 ? Buffer.from(buffer.subarray(0, sampleLength)) : Buffer.alloc(0),
    tailSample: sampleLength > 0 ? Buffer.from(buffer.subarray(buffer.length - sampleLength, buffer.length)) : Buffer.alloc(0),
  };
}
