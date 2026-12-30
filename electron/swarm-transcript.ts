/**
 * Read-only transcript reader for Swarm child sessions.
 *
 * Child Pi sessions live under `<agentDir>/sessions/swarm/*.jsonl` and are
 * append-only. This reader parses the JSONL incrementally (byte-offset cache)
 * into a compact event list for the Mission Control / Nook Office agent chat
 * drawer. It never executes anything and path-guards every read inside the
 * swarm session root.
 */

import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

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
  offset: number;
  size: number;
  remainder: string;
  events: SwarmTranscriptEvent[];
  inode?: number;
}

const MAX_TEXT_CHARS = 16_000;
const MAX_ARGS_CHARS = 4_000;
const MAX_OUTPUT_CHARS = 8_000;
const MAX_TRANSCRIPT_EVENTS = 600;

const transcriptCache = new Map<string, TranscriptCacheEntry>();

export function resetSwarmTranscriptCache(): void {
  transcriptCache.clear();
}

function swarmSessionRoot(agentDir: string): string {
  return path.resolve(agentDir, "sessions", "swarm");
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
 * validated against `<agentDir>/sessions/swarm`; invalid paths return an error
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
  let cached = transcriptCache.get(resolved);
  if (!cached || stat.size < cached.offset || (cached.inode !== undefined && stat.ino !== 0 && cached.inode !== stat.ino)) {
    cached = { offset: 0, size: 0, remainder: "", events: [], inode: stat.ino };
    transcriptCache.set(resolved, cached);
  }
  if (stat.size > cached.offset) {
    try {
      const length = stat.size - cached.offset;
      const buffer = Buffer.alloc(length);
      const fd = openSync(resolved, "r");
      try {
        readSync(fd, buffer, 0, length, cached.offset);
      } finally {
        closeSync(fd);
      }
      const chunk = Buffer.concat([Buffer.from(cached.remainder, "utf8"), buffer]).toString("utf8");
      const lines = chunk.split("\n");
      cached.remainder = lines.pop() || "";
      const entries: any[] = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          entries.push(JSON.parse(trimmed));
        } catch {
          // ignore partial/corrupt line
        }
      }
      if (entries.length > 0) {
        cached.events.push(...entriesToEvents(entries, Date.now()));
        if (cached.events.length > MAX_TRANSCRIPT_EVENTS) {
          cached.events = cached.events.slice(-MAX_TRANSCRIPT_EVENTS);
        }
      }
      cached.offset = stat.size;
      cached.size = stat.size;
    } catch (error) {
      return { sessionPath: resolved, events: [...cached.events], error: error instanceof Error ? error.message : String(error) };
    }
  }
  return { sessionPath: resolved, events: [...cached.events] };
}
