/**
 * Chronicle / Rewind tree — builds a session move tree (messages, tool calls,
 * durations, errors, tokens) from a session JSONL transcript for visual
 * scrubbing and branching. Read-only; never mutates the session file.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export type ChronicleNodeKind = "user" | "assistant" | "tool" | "event" | "compaction";

export interface ChronicleNode {
  id: string;
  parentId: string | null;
  depth: number;
  kind: ChronicleNodeKind;
  label: string;
  detail: string;
  timestamp: string | null;
  timestampMs: number | null;
  durationMs: number | null;
  status: "ok" | "error" | "running" | "info";
  entryId: string | null;
  toolCallId?: string;
  toolName?: string;
  tokensIn?: number;
  tokensOut?: number;
  checkpointId?: string;
  error?: string;
}

export interface ChronicleStats {
  entries: number;
  nodes: number;
  userTurns: number;
  assistantTurns: number;
  toolCalls: number;
  errors: number;
  totalDurationMs: number;
  tokensIn: number;
  tokensOut: number;
}

export interface ChronicleResult {
  ok: boolean;
  sessionPath: string;
  nodes: ChronicleNode[];
  roots: string[];
  stats: ChronicleStats;
  error?: string;
}

interface RawToolCall {
  id: string;
  name: string;
  input: string;
}

function clipText(value: unknown, max = 220): string {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function parseTimestamp(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as Record<string, any>;
    if (item.type === "text" && typeof item.text === "string") parts.push(item.text);
    else if (item.type === "thinking" && typeof item.thinking === "string") parts.push(item.thinking);
    else if (item.type === "toolCall") parts.push(`${item.name || "tool"}(${clipText(JSON.stringify(item.arguments ?? item.input ?? {}), 80)})`);
  }
  return parts.join("\n");
}

function toolCallsFrom(content: unknown): RawToolCall[] {
  if (!Array.isArray(content)) return [];
  const out: RawToolCall[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as Record<string, any>;
    if (item.type !== "toolCall") continue;
    const id = String(item.id || item.toolCallId || "").trim();
    const name = String(item.name || item.toolName || "tool").trim();
    const input = clipText(JSON.stringify(item.arguments ?? item.input ?? {}), 160);
    if (name) out.push({ id: id || `call-${out.length + 1}`, name, input });
  }
  return out;
}

export interface ChronicleOptions {
  /** Active session root; when set, only `.jsonl` files inside it are readable. */
  sessionRoot?: string;
  /** Maximum readable session size in bytes (default 12 MiB). */
  maxBytes?: number;
}

const DEFAULT_MAX_CHRONICLE_BYTES = 12 * 1024 * 1024;
const MAX_CHRONICLE_CACHE_ENTRIES = 8;
const chronicleCache = new Map<string, ChronicleResult>();

function chronicleFileStamp(file: string): string {
  try {
    const info = statSync(file, { bigint: true });
    return `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`;
  } catch {
    return "";
  }
}

function cloneChronicleResult(result: ChronicleResult): ChronicleResult {
  return {
    ...result,
    nodes: result.nodes.map((node) => ({ ...node })),
    roots: [...result.roots],
    stats: { ...result.stats },
  };
}

function realOrResolved(target: string): string {
  const resolved = path.resolve(target);
  try {
    return path.normalize(realpathSync.native(resolved));
  } catch {
    try {
      return path.normalize(realpathSync(resolved));
    } catch {
      return resolved;
    }
  }
}

/** Same lexical + realpath guard as context-breakdown: only `.jsonl` under the active session root. */
function isAllowedChroniclePath(sessionRoot: string, sessionPath: string): boolean {
  if (!sessionPath || !sessionRoot) return false;
  const root = path.resolve(String(sessionRoot));
  const target = path.resolve(String(sessionPath));
  if (!target.toLowerCase().endsWith(".jsonl")) return false;
  if (target === root) return false;
  if (!target.startsWith(`${root}${path.sep}`)) return false;
  if (existsSync(root) && existsSync(target)) {
    const realRoot = realOrResolved(root);
    const realTarget = realOrResolved(target);
    if (!realTarget.startsWith(`${realRoot}${path.sep}`)) return false;
  }
  return true;
}

function summarizeToolInput(name: string, input: string): string {
  if (!input || input === "{}") return name;
  return `${name} · ${input}`;
}

export function buildChronicle(sessionPathInput: string, options: ChronicleOptions = {}): ChronicleResult {
  const sessionPath = String(sessionPathInput || "");
  const emptyStats: ChronicleStats = { entries: 0, nodes: 0, userTurns: 0, assistantTurns: 0, toolCalls: 0, errors: 0, totalDurationMs: 0, tokensIn: 0, tokensOut: 0 };
  const fail = (error: string): ChronicleResult => ({ ok: false, sessionPath, nodes: [], roots: [], stats: emptyStats, error });
  if (!sessionPath) return fail("Session file not found");
  if (!sessionPath.toLowerCase().endsWith(".jsonl")) return fail("Session path must be a .jsonl file");
  if (options.sessionRoot && !isAllowedChroniclePath(options.sessionRoot, sessionPath)) {
    return fail("Session path is outside the allowed session directory");
  }
  if (!existsSync(sessionPath)) return fail("Session file not found");
  let stat;
  try {
    stat = statSync(sessionPath);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  if (!stat.isFile()) return fail("Session file is not a regular file");
  const maxBytes = Math.max(256, Math.min(DEFAULT_MAX_CHRONICLE_BYTES * 4, Number(options.maxBytes) || DEFAULT_MAX_CHRONICLE_BYTES));
  if (Number(stat.size) > maxBytes) return fail(`Session file is too large (${stat.size} bytes; limit ${maxBytes})`);
  const cacheKey = `${realOrResolved(sessionPath)}|${chronicleFileStamp(sessionPath)}|${maxBytes}`;
  const cached = chronicleCache.get(cacheKey);
  if (cached) {
    chronicleCache.delete(cacheKey);
    chronicleCache.set(cacheKey, cached);
    const copy = cloneChronicleResult(cached);
    copy.sessionPath = sessionPath;
    return copy;
  }
  let raw = "";
  try {
    raw = readFileSync(sessionPath, "utf8");
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const lines = raw.split(/\r?\n/).filter((line) => line.trim());
  const nodes: ChronicleNode[] = [];
  const byId = new Map<string, ChronicleNode>();
  const toolByCallId = new Map<string, ChronicleNode>();
  const entryNode = new Map<string, string>();
  let entries = 0;
  let totalDurationMs = 0;
  let lastAssistantTokens: { input?: number; output?: number } = {};

  const push = (node: ChronicleNode): ChronicleNode => {
    nodes.push(node);
    byId.set(node.id, node);
    if (node.toolCallId) toolByCallId.set(node.toolCallId, node);
    return node;
  };
  const parentFor = (rawParent: unknown, fallback: string | null): string | null => {
    if (typeof rawParent === "string" && entryNode.has(rawParent)) return entryNode.get(rawParent) || fallback;
    if (rawParent === null || rawParent === undefined) return null;
    return fallback;
  };

  let lastNodeId: string | null = null;
  let lastAssistantNodeId: string | null = null;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    let entry: any;
    try {
      entry = JSON.parse(lines[lineIndex]);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    entries += 1;
    if (entry.type === "session") continue;
    const entryId = typeof entry.id === "string" ? entry.id : `entry-${lineIndex}`;
    const tsMs = parseTimestamp(entry.timestamp ?? entry.message?.timestamp);
    const tsIso = tsMs !== null ? new Date(tsMs).toISOString() : null;
    const parentEntryId = parentFor(entry.parentId, lastNodeId);

    if (entry.type === "message") {
      const message = entry.message && typeof entry.message === "object" ? entry.message : {};
      const role = String(message.role || "unknown");
      if (role === "system") {
        entryNode.set(entryId, parentEntryId || "");
        continue;
      }
      if (role === "user") {
        const content = message.content;
        const text = clipText(contentText(content));
        if (/^\s*<!--\s*pi-nook:(?:context|mode|memory|project)/.test(text) || /<!--\s*pi-nook:context/.test(text)) {
          entryNode.set(entryId, parentEntryId || "");
          continue;
        }
        const node = push({
          id: `user:${entryId}`,
          parentId: parentEntryId,
          depth: 0,
          kind: "user",
          label: text || "User message",
          detail: contentText(content),
          timestamp: tsIso,
          timestampMs: tsMs,
          durationMs: null,
          status: "info",
          entryId,
        });
        entryNode.set(entryId, node.id);
        lastNodeId = node.id;
        lastAssistantNodeId = null;
        continue;
      }
      if (role === "assistant") {
        const content = message.content;
        const calls = toolCallsFrom(content);
        const textOnly = contentText(content);
        const usage = message.usage && typeof message.usage === "object" ? message.usage : {};
        const tokensIn = Number(usage.inputTokens ?? usage.input ?? usage.promptTokens ?? usage.prompt_tokens ?? usage.input_tokens);
        const tokensOut = Number(usage.outputTokens ?? usage.output ?? usage.completionTokens ?? usage.completion_tokens ?? usage.output_tokens);
        const node = push({
          id: `assistant:${entryId}`,
          parentId: parentEntryId,
          depth: 0,
          kind: "assistant",
          label: textOnly ? clipText(textOnly, 120) : calls.length ? `Tool calls: ${calls.map((c) => c.name).join(", ")}` : "Assistant reply",
          detail: textOnly || (calls.length ? calls.map((c) => summarizeToolInput(c.name, c.input)).join("\n") : ""),
          timestamp: tsIso,
          timestampMs: tsMs,
          durationMs: null,
          status: "ok",
          entryId,
          ...(Number.isFinite(tokensIn) ? { tokensIn } : {}),
          ...(Number.isFinite(tokensOut) ? { tokensOut } : {}),
        });
        entryNode.set(entryId, node.id);
        lastNodeId = node.id;
        lastAssistantNodeId = node.id;
        if (Number.isFinite(tokensIn) || Number.isFinite(tokensOut)) lastAssistantTokens = { input: Number.isFinite(tokensIn) ? tokensIn : 0, output: Number.isFinite(tokensOut) ? tokensOut : 0 };
        for (const call of calls) {
          if (toolByCallId.has(call.id)) continue;
          const toolNode = push({
            id: `tool:${call.id}`,
            parentId: node.id,
            depth: 0,
            kind: "tool",
            label: summarizeToolInput(call.name, call.input),
            detail: call.input,
            timestamp: tsIso,
            timestampMs: tsMs,
            durationMs: null,
            status: "running",
            entryId,
            toolCallId: call.id,
            toolName: call.name,
          });
          lastNodeId = toolNode.id;
        }
        continue;
      }
      if (role === "toolResult") {
        const callId = String(message.toolCallId || message.tool_call_id || "").trim();
        const text = clipText(contentText(message.content));
        const isError = Boolean(message.isError ?? message.is_error ?? message.error);
        const existing = callId ? toolByCallId.get(callId) : undefined;
        if (existing) {
          existing.detail = existing.detail ? `${existing.detail}\n→ ${text || "(no output)"}` : text;
          existing.status = isError ? "error" : "ok";
          existing.durationMs = tsMs !== null && existing.timestampMs !== null ? Math.max(0, tsMs - existing.timestampMs) : null;
          existing.error = isError ? text || "Tool error" : undefined;
          if (existing.durationMs) totalDurationMs += existing.durationMs;
          entryNode.set(entryId, existing.id);
        } else {
          const node = push({
            id: callId ? `tool:${callId}` : `toolResult:${entryId}`,
            parentId: lastAssistantNodeId || parentEntryId,
            depth: 0,
            kind: "tool",
            label: `${message.toolName || "tool"} result`,
            detail: text,
            timestamp: tsIso,
            timestampMs: tsMs,
            durationMs: null,
            status: isError ? "error" : "ok",
            entryId,
            toolCallId: callId || undefined,
            toolName: message.toolName || undefined,
            error: isError ? text || "Tool error" : undefined,
          });
          entryNode.set(entryId, node.id);
          lastNodeId = node.id;
        }
        continue;
      }
      entryNode.set(entryId, parentEntryId || "");
      continue;
    }

    if (entry.type === "custom" && typeof entry.customType === "string") {
      const type = entry.customType;
      if (/nook-context/i.test(type) || !/plan-mode|swarm|mode|compaction|checkpoint/.test(type)) {
        entryNode.set(entryId, parentEntryId || "");
        continue;
      }
      const data = entry.data && typeof entry.data === "object" ? entry.data : {};
      const isCompaction = /compact/i.test(type);
      const label = isCompaction
        ? "Compaction"
        : type === "plan-mode"
          ? `Mode · ${data.mode || (data.active ? "plan" : "build")}`
          : `Event · ${type}`;
      const node = push({
        id: `event:${entryId}`,
        parentId: parentEntryId,
        depth: 0,
        kind: isCompaction ? "compaction" : "event",
        label,
        detail: clipText(JSON.stringify(data), 400),
        timestamp: tsIso,
        timestampMs: tsMs,
        durationMs: null,
        status: "info",
        entryId,
      });
      entryNode.set(entryId, node.id);
      lastNodeId = node.id;
      continue;
    }

    if (entry.type === "compaction" || /compaction/i.test(String(entry.type || ""))) {
      const node = push({
        id: `compaction:${entryId}`,
        parentId: parentEntryId,
        depth: 0,
        kind: "compaction",
        label: "Compaction",
        detail: clipText(entry.summary || entry.message || ""),
        timestamp: tsIso,
        timestampMs: tsMs,
        durationMs: null,
        status: "info",
        entryId,
      });
      entryNode.set(entryId, node.id);
      lastNodeId = node.id;
      continue;
    }

    entryNode.set(entryId, parentEntryId || "");
  }

  // Compute depth from parent chain and roots.
  const roots: string[] = [];
  const depthOf = (node: ChronicleNode): number => {
    let depth = 0;
    let current: ChronicleNode | undefined = node;
    const seen = new Set<string>();
    while (current?.parentId && !seen.has(current.parentId)) {
      seen.add(current.parentId);
      const parent = byId.get(current.parentId);
      if (!parent) break;
      depth += 1;
      current = parent;
    }
    return depth;
  };
  for (const node of nodes) {
    node.depth = depthOf(node);
    if (!node.parentId || !byId.has(node.parentId)) roots.push(node.id);
  }
  const stats: ChronicleStats = {
    entries,
    nodes: nodes.length,
    userTurns: nodes.filter((n) => n.kind === "user").length,
    assistantTurns: nodes.filter((n) => n.kind === "assistant").length,
    toolCalls: nodes.filter((n) => n.kind === "tool").length,
    errors: nodes.filter((n) => n.status === "error").length,
    totalDurationMs,
    tokensIn: nodes.reduce((sum, n) => sum + (n.tokensIn || 0), 0),
    tokensOut: nodes.reduce((sum, n) => sum + (n.tokensOut || 0), 0),
  };
  const result: ChronicleResult = { ok: true, sessionPath, nodes, roots, stats };
  if (chronicleCache.has(cacheKey)) chronicleCache.delete(cacheKey);
  chronicleCache.set(cacheKey, cloneChronicleResult(result));
  while (chronicleCache.size > MAX_CHRONICLE_CACHE_ENTRIES) {
    const oldest = chronicleCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    chronicleCache.delete(oldest);
  }
  return result;
}
