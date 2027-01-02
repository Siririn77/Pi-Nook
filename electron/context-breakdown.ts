/**
 * Context Breakdown — read-only session extraction for Pi Nook (main process).
 *
 * Pure Node (no Electron imports) so it can be bundled and unit-tested with
 * esbuild. Reads the active session JSONL without mutating it, ignores corrupt
 * lines, bounds work on large files (tail-safe read), enforces a session-root
 * path guard, and never returns raw message/file contents or secrets.
 *
 * The extraction produces per-bucket token estimates that mirror Pi's own
 * chars/4 estimate, extracts the last provider usage when available, and hands
 * everything to the pure calculator in `src/lib/context-breakdown.ts`, which
 * reconciles bucket totals against actual usage.
 */

import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { NOOK_CORE_PROMPT } from "../agent/extensions/prompt.ts";
import { buildRichMediaGuide } from "../agent/extensions/rich-media.ts";
import {
  CORE_CONTEXT_BUCKET_IDS,
  ESTIMATED_IMAGE_TOKENS,
  buildContextBreakdown,
  estimateJsonTokens,
  estimateTextTokens,
  estimateToolCatalogTokens,
  type ContextBreakdownBucketInput,
  type ContextBreakdownCounts,
  type ContextBreakdownDetails,
  type ContextBreakdownItem,
  type ContextBreakdownLargestItem,
  type ContextBreakdownResult,
  type ContextBreakdownTopTool,
  type ContextBucketId,
} from "../src/lib/context-breakdown.ts";

export const DEFAULT_MAX_SESSION_BYTES = 12 * 1024 * 1024;
export const MAX_DOC_BYTES = 96 * 1024;

export interface ContextBreakdownModelOption {
  provider?: string;
  id?: string;
  name?: string;
  contextWindow?: number;
}

export interface ContextBreakdownCompactionOption {
  enabled?: boolean;
  reserveTokens?: number;
  keepRecentTokens?: number;
  limit?: number;
  contextWindow?: number;
  modelKey?: string | null;
}

export interface ContextBreakdownUsageOption {
  tokens?: number | null;
  contextWindow?: number;
  percent?: number | null;
  estimated?: boolean;
}

export interface ContextBreakdownSessionOptions {
  agentDir?: string;
  baseAgentDir?: string;
  sessionRoot?: string;
  sessionPath?: string | null;
  cwd?: string;
  model?: ContextBreakdownModelOption | null;
  contextWindow?: number;
  usage?: ContextBreakdownUsageOption | null;
  compaction?: ContextBreakdownCompactionOption | null;
  /** Maximum bytes read from the tail of the session file. */
  maxBytes?: number;
  /** Deterministic timestamp override (defaults to new Date().toISOString()). */
  now?: string;
}

export interface SessionBranchReadResult {
  sessionPath: string;
  entries: any[];
  branch: any[];
  sessionId: string | null;
  cwd: string | null;
  model: { provider?: string; modelId?: string } | null;
  truncated: boolean;
  truncatedHead: boolean;
  corruptLines: number;
  bytesRead: number;
  sizeBytes: number;
}

const DEFAULT_TOOL_NAMES = [
  "read",
  "bash",
  "edit",
  "write",
  "todo",
  "plan",
  "memory",
  "subagent",
  "swarm",
  "swarm_control",
  "plugins",
  "routines",
  "theme",
  "lsp",
  "nook_config",
];

const SNAPSHOT_LABELS: Record<string, string> = {
  "nook/memory_context": "Memory snapshot",
  "nook/project_context": "Project context snapshot",
  "nook/environment": "Environment snapshot",
  "nook/runtime_state": "Runtime state snapshot",
};

const SECTION_LABELS: Record<string, string> = {
  preamble: "Base prompt",
  rules: "Tool guidelines",
  docs: "Docs pointer",
  rich_media: "Rich media guide",
  model: "Model section",
  cwd: "Workspace",
  skills: "Skills",
  addendum: "Runtime state",
  project_context: "Project context (system section)",
  tools_catalog: "Tool catalog (system section)",
};

function toFiniteNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function toNonNegativeInt(value: unknown): number | null {
  const number = toFiniteNumber(value);
  if (number == null) return null;
  return Math.max(0, Math.round(number));
}

function sanitizeToolName(value: unknown): string {
  const text = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "tool";
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

function compactMessageText(value: unknown, max = 80): string {
  const flat = String(value ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
void compactMessageText;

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

/** Resolve the session root the same way electron/pi-binary.ts does, without Electron imports. */
export function resolveContextSessionRoot(agentDir: string): string {
  const dir = path.resolve(String(agentDir || ""));
  if (process.env.PI_NOOK_SESSION_DIR) return path.resolve(process.env.PI_NOOK_SESSION_DIR);
  try {
    const settingsFile = path.join(dir, "settings.json");
    if (existsSync(settingsFile)) {
      let raw = readFileSync(settingsFile, "utf8");
      if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
      const parsed = JSON.parse(raw);
      if (typeof parsed?.sessionDir === "string" && parsed.sessionDir.trim()) {
        return path.resolve(dir, parsed.sessionDir);
      }
    }
  } catch {
    // ignore malformed settings
  }
  return path.join(dir, "sessions");
}

/** Lexical + (when both exist) realpath guard: only `.jsonl` files under the session root are readable. */
export function isAllowedSessionPath(sessionRoot: string, sessionPath: string | null | undefined): boolean {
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

function readBytesRange(filePath: string, start: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const fd = openSync(filePath, "r");
  try {
    let offset = 0;
    while (offset < length) {
      const read = readSync(fd, buffer, offset, length - offset, start + offset);
      if (read <= 0) break;
      offset += read;
    }
    return offset === length ? buffer : buffer.subarray(0, offset);
  } finally {
    try {
      closeSync(fd);
    } catch {
      // ignore close errors
    }
  }
}

function applyCompactionProjection(branch: any[], options?: { truncated?: boolean }): any[] {
  let compactionIndex = -1;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    if (branch[index]?.type === "compaction") {
      compactionIndex = index;
      break;
    }
  }
  if (compactionIndex < 0) return branch;
  const compaction = branch[compactionIndex];
  const firstKept = typeof compaction?.firstKeptEntryId === "string" ? compaction.firstKeptEntryId : null;
  const out: any[] = [compaction];
  if (firstKept) {
    let found = false;
    for (let index = 0; index < compactionIndex; index += 1) {
      const entry = branch[index];
      if (entry?.id === firstKept) found = true;
      if (found && !(entry?.type === "message" && entry?.message?.role === "system")) out.push(entry);
    }
    if (!found && options?.truncated) {
      // The tail read cut the branch before firstKeptEntryId; every retained
      // pre-compaction entry is chronologically after that boundary and is kept.
      for (let index = 0; index < compactionIndex; index += 1) {
        const entry = branch[index];
        if (!(entry?.type === "message" && entry?.message?.role === "system")) out.push(entry);
      }
    }
  }
  for (let index = compactionIndex + 1; index < branch.length; index += 1) out.push(branch[index]);
  return out;
}

/**
 * Read the active branch from a session JSONL file. Bounded to a tail window
 * for large files; corrupt lines are ignored and counted. Never mutates.
 */
export function readSessionBranch(
  sessionPath: string,
  options?: { maxBytes?: number; sessionRoot?: string },
): SessionBranchReadResult {
  const target = path.resolve(String(sessionPath || ""));
  if (options?.sessionRoot && !isAllowedSessionPath(options.sessionRoot, target)) {
    throw new Error("Session path is outside the allowed session directory");
  }
  let stat;
  try {
    stat = statSync(target);
  } catch {
    throw new Error("Session file not found");
  }
  if (!stat.isFile()) throw new Error("Session file is not a regular file");
  const sizeBytes = Number(stat.size) || 0;
  const maxBytes = Math.max(256, Math.min(DEFAULT_MAX_SESSION_BYTES * 4, toNonNegativeInt(options?.maxBytes) || DEFAULT_MAX_SESSION_BYTES));
  const start = sizeBytes > maxBytes ? sizeBytes - maxBytes : 0;
  const truncated = start > 0;
  let buffer = readBytesRange(target, start, sizeBytes - start);
  if (truncated) {
    const newline = buffer.indexOf(10);
    buffer = newline >= 0 ? buffer.subarray(newline + 1) : Buffer.alloc(0);
  }
  const text = buffer.toString("utf8");
  const lines = text.split("\n");
  const rawEntries: any[] = [];
  let corruptLines = 0;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, "");
    if (!line.trim()) continue;
    let entry: any;
    try {
      entry = JSON.parse(line);
    } catch {
      corruptLines += 1;
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      corruptLines += 1;
      continue;
    }
    rawEntries.push(entry);
  }

  let sessionId: string | null = null;
  let cwd: string | null = null;
  let model: { provider?: string; modelId?: string } | null = null;
  const byId = new Map<string, any>();
  const linear: any[] = [];
  let lastId: string | null = null;
  for (const entry of rawEntries) {
    if (entry.type === "session") {
      if (typeof entry.id === "string" && entry.id) sessionId = entry.id;
      if (typeof entry.cwd === "string" && entry.cwd) cwd = entry.cwd;
      continue;
    }
    if (entry.type === "model_change" && typeof entry.modelId === "string") {
      model = {
        provider: typeof entry.provider === "string" ? entry.provider : undefined,
        modelId: entry.modelId,
      };
    }
    linear.push(entry);
    if (typeof entry.id === "string" && entry.id) {
      byId.set(entry.id, entry);
      lastId = entry.id;
    }
  }

  let branch: any[] = [];
  if (lastId && byId.has(lastId)) {
    const seen = new Set<string>();
    let current: any = byId.get(lastId);
    while (current && typeof current.id === "string" && !seen.has(current.id)) {
      seen.add(current.id);
      branch.push(current);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    branch.reverse();
  }
  if (branch.length === 0) branch = linear;
  const headEntry = branch[0];
  const truncatedHead =
    truncated &&
    Boolean(
      headEntry &&
        typeof headEntry.parentId === "string" &&
        headEntry.parentId &&
        !byId.has(headEntry.parentId),
    );
  const activeEntries = applyCompactionProjection(branch, { truncated });
  return {
    sessionPath: target,
    entries: activeEntries,
    branch,
    sessionId,
    cwd,
    model,
    truncated,
    truncatedHead,
    corruptLines,
    bytesRead: buffer.length,
    sizeBytes,
  };
}

interface ContentMeasure {
  textTokens: number;
  textChars: number;
  imageCount: number;
  imageTokens: number;
  fileTokens: number;
  totalTokens: number;
}

function measureContent(content: unknown): ContentMeasure {
  let chars = 0;
  let imageCount = 0;
  let fileChars = 0;
  if (typeof content === "string") {
    chars += content.length;
  } else if (Array.isArray(content)) {
    for (const block of content as any[]) {
      if (typeof block === "string") {
        chars += block.length;
        continue;
      }
      if (!block || typeof block !== "object") continue;
      const type = String(block.type || "");
      if (type === "text" && typeof block.text === "string") chars += block.text.length;
      else if (type === "image") imageCount += 1;
      else if (type === "file" || type === "document" || type === "attachment" || type === "resource") {
        try {
          fileChars += JSON.stringify(block).length;
        } catch {
          fileChars += 64;
        }
      } else if (type === "thinking" && typeof block.thinking === "string") {
        // Assistant thinking is measured block-by-block by the caller.
      } else if (block.text != null) {
        chars += String(block.text).length;
      }
    }
  } else if (content && typeof content === "object") {
    try {
      fileChars += JSON.stringify(content).length;
    } catch {
      fileChars += 16;
    }
  }
  const textTokens = chars > 0 ? Math.ceil(chars / 4) : 0;
  const imageTokens = imageCount * ESTIMATED_IMAGE_TOKENS;
  const fileTokens = fileChars > 0 ? Math.ceil(fileChars / 4) : 0;
  return {
    textTokens,
    textChars: chars,
    imageCount,
    imageTokens,
    fileTokens,
    totalTokens: textTokens + imageTokens + fileTokens,
  };
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content as any[]) {
    if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block?.type === "thinking" && typeof block.thinking === "string") parts.push(block.thinking);
  }
  return parts.join("\n");
}

function readTextFileBounded(filePath: string, maxBytes = MAX_DOC_BYTES): string | null {
  try {
    if (!existsSync(filePath)) return null;
    const stat = statSync(filePath);
    if (!stat.isFile()) return null;
    const size = Number(stat.size) || 0;
    if (size <= 0) return "";
    const buffer = readBytesRange(filePath, 0, Math.min(size, maxBytes));
    return buffer.toString("utf8");
  } catch {
    return null;
  }
}

function snapshotLabel(key: string): string {
  return SNAPSHOT_LABELS[key] || key.replace(/^nook\//, "").replace(/[_-]+/g, " ");
}

function humanizeSection(name: string): string {
  return (
    SECTION_LABELS[name] ||
    name
      .replace(/[_-]+/g, " ")
      .replace(/^\w/, (char) => char.toUpperCase())
  );
}

interface ItemAccumulator {
  key: string;
  label: string;
  tokens: number;
  detail?: string;
}

interface ExtractedBreakdown {
  raw: Record<string, number>;
  buckets: ContextBreakdownBucketInput[];
  counts: ContextBreakdownCounts;
  topTools: ContextBreakdownTopTool[];
  largestMessages: ContextBreakdownLargestItem[];
  messagesCount: number;
  sessionActual: number | null;
  observedTools: string[];
  snapshotKeys: Set<string>;
}

function extractFromEntries(entries: any[], branch: any[], branchIndex: Map<any, number>, options: ContextBreakdownSessionOptions): ExtractedBreakdown {
  const raw: Record<string, number> = {
    system: 0,
    tools: 0,
    memory: 0,
    messages: 0,
    tool_outputs: 0,
    attachments: 0,
  };
  const itemMaps = new Map<string, Map<string, ItemAccumulator>>();
  const counts: ContextBreakdownCounts = {
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolResults: 0,
    thinkingBlocks: 0,
    images: 0,
    snapshots: 0,
  };
  const toolUsage = new Map<string, { name: string; calls: number; tokens: number; results: number }>();
  const toolCallNames = new Map<string, string>();
  const resultCounts = new Map<string, number>();
  const largest: ContextBreakdownLargestItem[] = [];
  const snapshotKeys = new Set<string>();
  const observedToolNames = new Set<string>();
  let messagesCount = 0;

  const addTokens = (
    bucket: ContextBucketId | string,
    tokens: number,
    item?: { key: string; label: string; detail?: string },
  ): void => {
    const value = Math.max(0, Math.round(toFiniteNumber(tokens) ?? 0));
    if (value <= 0 && !item) return;
    raw[bucket] = (raw[bucket] || 0) + value;
    if (!item) return;
    let map = itemMaps.get(bucket);
    if (!map) {
      map = new Map();
      itemMaps.set(bucket, map);
    }
    const existing = map.get(item.key);
    if (existing) {
      existing.tokens += value;
      if (item.detail && !existing.detail) existing.detail = item.detail;
    } else {
      map.set(item.key, {
        key: item.key,
        label: item.label,
        tokens: value,
        ...(item.detail ? { detail: item.detail } : {}),
      });
    }
  };

  const recordLargest = (role: string, label: string, tokens: number): void => {
    const value = Math.max(0, Math.round(tokens));
    if (value <= 0) return;
    largest.push({ role, label, tokens: value });
  };

  const addImages = (imageCount: number, imageTokens: number): void => {
    if (imageCount <= 0) return;
    counts.images = (counts.images || 0) + imageCount;
    addTokens("attachments", imageTokens, {
      key: "images",
      label: "Images",
      detail: `${counts.images} image${counts.images === 1 ? "" : "s"} · ~${ESTIMATED_IMAGE_TOKENS.toLocaleString("en-US")} tokens each`,
    });
  };

  const addFiles = (fileTokens: number): void => {
    if (fileTokens <= 0) return;
    addTokens("attachments", fileTokens, { key: "files", label: "Files & documents" });
  };

  const toolEntry = (name: string) => {
    let entry = toolUsage.get(name);
    if (!entry) {
      entry = { name, calls: 0, tokens: 0, results: 0 };
      toolUsage.set(name, entry);
    }
    return entry;
  };

  const entryTokens: Array<{ branchIndex: number; tokens: number }> = [];
  let lastAssistantUsage: { tokens: number; branchIndex: number } | null = null;

  const branchIndexOf = (entry: any, fallback: number): number => branchIndex.get(entry) ?? fallback;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry || typeof entry !== "object") continue;
    let tokensForEntry = 0;
    const entryBranchIndex = branchIndexOf(entry, index);

    if (entry.type === "custom_message") {
      const customType = typeof entry.customType === "string" ? entry.customType : "";
      const key = typeof entry.details?.key === "string" ? entry.details.key : customType;
      const measure = measureContent(entry.content);
      const isSnapshot = customType === "nook-context" || (typeof entry.details?.key === "string" && entry.details.key.startsWith("nook/"));
      if (isSnapshot) {
        const label = snapshotLabel(key || "nook-context");
        addTokens("memory", measure.textTokens, {
          key: `snapshot:${key || "nook-context"}`,
          label,
          detail: "Context snapshot injected into the active branch",
        });
        addTokens("memory", measure.fileTokens, { key: `snapshot-file:${key}`, label: `${label} attachments` });
        counts.snapshots = (counts.snapshots || 0) + 1;
        if (key) snapshotKeys.add(key);
      } else {
        addTokens("messages", measure.textTokens, {
          key: "custom_messages",
          label: "Custom messages",
          detail: customType ? `Extension message: ${customType}` : undefined,
        });
        addTokens("messages", measure.fileTokens, { key: "custom_files", label: "Custom attachments" });
      }
      addImages(measure.imageCount, measure.imageTokens);
      tokensForEntry += measure.totalTokens;
    } else if (entry.type === "message") {
      const message = entry.message;
      if (message && typeof message === "object") {
        const role = String(message.role || "");
        if (role === "user") {
          counts.userMessages = (counts.userMessages || 0) + 1;
          messagesCount += 1;
          const measure = measureContent(message.content);
          addTokens("messages", measure.textTokens, {
            key: "user",
            label: "User messages",
            detail: `${counts.userMessages} message${counts.userMessages === 1 ? "" : "s"}`,
          });
          addTokens("messages", measure.fileTokens, { key: "user_files", label: "User file content" });
          addImages(measure.imageCount, measure.imageTokens);
          tokensForEntry += measure.totalTokens;
          recordLargest("user", `User message #${counts.userMessages}`, measure.totalTokens);
        } else if (role === "assistant") {
          counts.assistantMessages = (counts.assistantMessages || 0) + 1;
          messagesCount += 1;
          let textChars = 0;
          let thinkingChars = 0;
          let thinkingBlocks = 0;
          let callTokens = 0;
          let imageCount = 0;
          let imageTokens = 0;
          let fileTokens = 0;
          const content = message.content;
          if (typeof content === "string") {
            textChars += content.length;
          } else if (Array.isArray(content)) {
            for (const block of content as any[]) {
              if (!block || typeof block !== "object") continue;
              if (block.type === "text" && typeof block.text === "string") {
                textChars += block.text.length;
              } else if (block.type === "thinking" && typeof block.thinking === "string") {
                thinkingChars += block.thinking.length;
                thinkingBlocks += 1;
                counts.thinkingBlocks = (counts.thinkingBlocks || 0) + 1;
              } else if (block.type === "toolCall") {
                const name = sanitizeToolName(block.name);
                const args = block.arguments ?? block.input ?? {};
                let chars = name.length;
                try {
                  chars += JSON.stringify(args).length;
                } catch {
                  // ignore unserializable arguments
                }
                const tokens = chars > 0 ? Math.ceil(chars / 4) : 0;
                callTokens += tokens;
                counts.toolCalls = (counts.toolCalls || 0) + 1;
                observedToolNames.add(name);
                const usage = toolEntry(name);
                usage.calls += 1;
                usage.tokens += tokens;
                if (typeof block.id === "string" && block.id) toolCallNames.set(block.id, name);
              } else if (block.type === "image") {
                imageCount += 1;
                imageTokens += ESTIMATED_IMAGE_TOKENS;
              } else if (block.type === "file" || block.type === "document" || block.type === "attachment") {
                try {
                  fileTokens += Math.ceil(JSON.stringify(block).length / 4);
                } catch {
                  fileTokens += 16;
                }
              }
            }
          } else if (content != null) {
            const measure = measureContent(content);
            fileTokens += measure.fileTokens;
          }
          const textTokens = textChars > 0 ? Math.ceil(textChars / 4) : 0;
          const thinkingTokens = thinkingChars > 0 ? Math.ceil(thinkingChars / 4) : 0;
          addTokens("messages", textTokens, {
            key: "assistant",
            label: "Assistant messages",
            detail: `${counts.assistantMessages} message${counts.assistantMessages === 1 ? "" : "s"}`,
          });
          addTokens("messages", thinkingTokens, {
            key: "thinking",
            label: "Thinking",
            detail: `${thinkingBlocks} block${thinkingBlocks === 1 ? "" : "s"}`,
          });
          addTokens("messages", callTokens, {
            key: "tool_calls",
            label: "Tool calls",
            detail: `${counts.toolCalls} call${counts.toolCalls === 1 ? "" : "s"}`,
          });
          addTokens("messages", fileTokens, { key: "assistant_files", label: "Assistant attachments" });
          addImages(imageCount, imageTokens);
          const messageTokens = textTokens + thinkingTokens + callTokens + fileTokens + imageTokens;
          tokensForEntry += messageTokens;
          recordLargest("assistant", `Assistant message #${counts.assistantMessages}`, messageTokens);

          if (message.usage && typeof message.usage === "object") {
            const stopReason = String(message.stopReason || "");
            const usage = message.usage as Record<string, any>;
            const total = toFiniteNumber(usage.totalTokens);
            const components =
              (toFiniteNumber(usage.input) || 0) +
              (toFiniteNumber(usage.output) || 0) +
              (toFiniteNumber(usage.cacheRead) || 0) +
              (toFiniteNumber(usage.cacheWrite) || 0);
            const usageTokens = total && total > 0 ? total : components;
            if (stopReason !== "aborted" && stopReason !== "error" && usageTokens > 0) {
              if (!lastAssistantUsage || entryBranchIndex >= lastAssistantUsage.branchIndex) {
                lastAssistantUsage = { tokens: usageTokens, branchIndex: entryBranchIndex };
              }
            }
          }
        } else if (role === "toolResult") {
          counts.toolResults = (counts.toolResults || 0) + 1;
          messagesCount += 1;
          const toolCallId = typeof message.toolCallId === "string" ? message.toolCallId : "";
          const toolName = sanitizeToolName(
            (typeof message.toolName === "string" && message.toolName) || toolCallNames.get(toolCallId) || "tool",
          );
          observedToolNames.add(toolName);
          const measure = measureContent(message.content);
          addTokens("tool_outputs", measure.textTokens, { key: `tool:${toolName}`, label: toolName });
          addTokens("tool_outputs", measure.fileTokens, { key: `tool-file:${toolName}`, label: `${toolName} attachments` });
          addImages(measure.imageCount, measure.imageTokens);
          const usage = toolEntry(toolName);
          usage.results += 1;
          resultCounts.set(toolName, (resultCounts.get(toolName) || 0) + 1);
          if (!toolCallId || !toolCallNames.has(toolCallId)) usage.calls += 1;
          usage.tokens += measure.textTokens + measure.imageTokens + measure.fileTokens;
          tokensForEntry += measure.totalTokens;
          recordLargest("tool", `${toolName} result #${counts.toolResults}`, measure.totalTokens);
        } else if (role === "bashExecution") {
          messagesCount += 1;
          if (!message.excludeFromContext) {
            const command = typeof message.command === "string" ? message.command : "";
            const output = typeof message.output === "string" ? message.output : "";
            const tokens = command.length + output.length > 0 ? Math.ceil((command.length + output.length) / 4) : 0;
            addTokens("tool_outputs", tokens, { key: "tool:bash", label: "bash" });
            const usage = toolEntry("bash");
            usage.results += 1;
            usage.calls += 1;
            usage.tokens += tokens;
            resultCounts.set("bash", (resultCounts.get("bash") || 0) + 1);
            tokensForEntry += tokens;
            recordLargest("bash", "bash execution", tokens);
          }
        } else if (role === "compactionSummary" || role === "branchSummary") {
          messagesCount += 1;
          const text = String(message.summary || textFromContent(message.content) || "");
          const tokens = estimateTextTokens(text);
          const label = role === "branchSummary" ? "Branch summary" : "Compaction summary";
          addTokens("messages", tokens, { key: "summary", label });
          tokensForEntry += tokens;
          recordLargest("summary", label, tokens);
        } else if (role === "system") {
          const measure = measureContent(message.content);
          addTokens("system", measure.textTokens, { key: "system-message", label: "System message" });
          addImages(measure.imageCount, measure.imageTokens);
          tokensForEntry += measure.totalTokens;
        } else if (role) {
          // Unknown message role: count it under messages so nothing is silently dropped.
          messagesCount += 1;
          const measure = measureContent(message.content);
          addTokens("messages", measure.textTokens, { key: "other_messages", label: "Other messages" });
          addImages(measure.imageCount, measure.imageTokens);
          tokensForEntry += measure.totalTokens;
        }
      }
    } else if (entry.type === "compaction") {
      const summary = typeof entry.summary === "string" ? entry.summary : "";
      const tokens = estimateTextTokens(summary);
      if (tokens > 0) {
        addTokens("messages", tokens, { key: "compaction_summary", label: "Compaction summary" });
        tokensForEntry += tokens;
        recordLargest("summary", "Compaction summary", tokens);
      }
    } else if (entry.type === "branch_summary") {
      const summary = typeof entry.summary === "string" ? entry.summary : "";
      const tokens = estimateTextTokens(summary);
      if (tokens > 0) {
        addTokens("messages", tokens, { key: "branch_summary", label: "Branch summary" });
        tokensForEntry += tokens;
        recordLargest("summary", "Branch summary", tokens);
      }
    }

    entryTokens.push({ branchIndex: entryBranchIndex, tokens: tokensForEntry });
  }

  // Persisted system prompt from the latest compaction entry (exact section/tool sizes when available).
  let persistedSystem: any = null;
  let persistedProjectContext = false;
  for (const entry of entries) {
    if (entry?.type === "compaction" && entry.systemMessage && typeof entry.systemMessage === "object") {
      persistedSystem = entry.systemMessage;
    }
  }
  if (persistedSystem) {
    if (persistedSystem.content != null) {
      const measure = measureContent(persistedSystem.content);
      addTokens("system", measure.textTokens, {
        key: "system-core",
        label: "Base prompt",
        detail: "Persisted system prompt",
      });
      addImages(measure.imageCount, measure.imageTokens);
    }
    if (persistedSystem.sections && typeof persistedSystem.sections === "object") {
      for (const [name, rawText] of Object.entries(persistedSystem.sections)) {
        if (typeof rawText !== "string" || !rawText) continue;
        const tokens = estimateTextTokens(rawText);
        if (name === "tools_catalog") {
          addTokens("tools", tokens, { key: "tools-catalog", label: humanizeSection(name) });
        } else if (name === "project_context") {
          persistedProjectContext = true;
          addTokens("memory", tokens, { key: "system-project-context", label: humanizeSection(name) });
        } else {
          addTokens("system", tokens, { key: `section:${name}`, label: humanizeSection(name) });
        }
      }
    }
    if (Array.isArray(persistedSystem.toolsAdded) && persistedSystem.toolsAdded.length > 0) {
      const tokens = estimateJsonTokens(persistedSystem.toolsAdded);
      addTokens("tools", tokens, {
        key: "tools-definitions",
        label: "Tool definitions",
        detail: `${persistedSystem.toolsAdded.length} tool${persistedSystem.toolsAdded.length === 1 ? "" : "s"} from persisted system state`,
      });
      for (const tool of persistedSystem.toolsAdded) {
        if (typeof tool?.name === "string" && tool.name.trim()) observedToolNames.add(sanitizeToolName(tool.name));
      }
    }
    if (Array.isArray(persistedSystem.toolsRemoved)) {
      for (const tool of persistedSystem.toolsRemoved) {
        if (typeof tool?.name === "string" && tool.name.trim()) observedToolNames.add(sanitizeToolName(tool.name));
      }
    }
  } else {
    const coreTokens = estimateTextTokens(NOOK_CORE_PROMPT);
    addTokens("system", coreTokens, {
      key: "core-prompt",
      label: "Core instructions",
      detail: "Pi Nook Prompt v2 (agent/extensions/prompt.ts)",
    });
    const richMediaTokens = estimateTextTokens(buildRichMediaGuide());
    addTokens("system", richMediaTokens, { key: "rich-media", label: "Rich media guide" });
    addTokens("system", 220, { key: "tool-guidelines", label: "Tool guidelines" });
    addTokens("system", 60, { key: "docs-pointer", label: "Docs pointer" });
    addTokens("system", 240, { key: "runtime-state", label: "Runtime state" });
    addTokens("system", 32, { key: "model-workspace", label: "Model & workspace" });

    const tools = new Set<string>(DEFAULT_TOOL_NAMES);
    for (const name of observedToolNames) tools.add(name);
    const toolNames = Array.from(tools).sort();
    const toolTokens = estimateToolCatalogTokens(toolNames);
    addTokens("tools", toolTokens, {
      key: "tools-estimated",
      label: "Tool catalog & definitions",
      detail: `${toolNames.length} active tool${toolNames.length === 1 ? "" : "s"} · estimated`,
    });
  }
  if (persistedSystem && !Array.isArray(persistedSystem.toolsAdded) && !persistedSystem.sections?.tools_catalog) {
    const tools = new Set<string>(DEFAULT_TOOL_NAMES);
    for (const name of observedToolNames) tools.add(name);
    const toolNames = Array.from(tools).sort();
    addTokens("tools", estimateToolCatalogTokens(toolNames), {
      key: "tools-estimated",
      label: "Tool catalog & definitions",
      detail: `${toolNames.length} active tool${toolNames.length === 1 ? "" : "s"} · estimated`,
    });
  }

  // Memory / project docs fallback (agent docs + workspace docs) when the session has no snapshot.
  const agentDir = typeof options.agentDir === "string" ? path.resolve(options.agentDir) : "";
  const cwd = typeof options.cwd === "string" && options.cwd.trim() ? path.resolve(options.cwd) : "";
  const addDocItem = (key: string, label: string, content: string, detail?: string): void => {
    const trimmed = content.length > 16_000 ? content.slice(0, 16_000) : content;
    const tokens = estimateTextTokens(trimmed);
    if (tokens > 0) addTokens("memory", tokens, { key, label, ...(detail ? { detail } : {}) });
  };
  if (agentDir) {
    if (!persistedProjectContext) {
      const agentAgents = readTextFileBounded(path.join(agentDir, "AGENTS.md"));
      if (agentAgents && agentAgents.trim()) {
        addDocItem("doc:agent-agents", "Agent instructions (AGENTS.md)", agentAgents.slice(0, 12_000), "Global agent instructions");
      }
    }
    if (!snapshotKeys.has("nook/memory_context")) {
      const soul =
        readTextFileBounded(path.join(agentDir, "memory", "soul.md")) ??
        readTextFileBounded(path.join(agentDir, "soul.md")) ??
        readTextFileBounded(path.join(agentDir, "SOUL.md"));
      const user =
        readTextFileBounded(path.join(agentDir, "memory", "01-user.md")) ??
        readTextFileBounded(path.join(agentDir, "01-user.md")) ??
        readTextFileBounded(path.join(agentDir, "USER.md"));
      if (soul && soul.trim()) addDocItem("doc:soul", "soul.md", soul, "Protected profile document");
      if (user && user.trim()) addDocItem("doc:user", "01-user.md", user, "Protected profile document");
    }
  }
  if (cwd && !snapshotKeys.has("nook/project_context")) {
    const override = path.join(cwd, "AGENTS.override.md");
    const agentsFile = existsSync(override) ? override : path.join(cwd, "AGENTS.md");
    const agents = readTextFileBounded(agentsFile);
    if (agents && agents.trim()) {
      addDocItem("doc:workspace-agents", "Workspace AGENTS.md", agents.slice(0, 12_000), path.basename(agentsFile));
    }
    const map = readTextFileBounded(path.join(cwd, "PROJECT-MAP.md"));
    if (map && map.trim()) addDocItem("doc:project-map", "Project map", map.slice(0, 16_000), "PROJECT-MAP.md");
  }

  const buckets: ContextBreakdownBucketInput[] = [];
  for (const id of CORE_CONTEXT_BUCKET_IDS) {
    const map = itemMaps.get(id);
    const items: ContextBreakdownItem[] | undefined = map
      ? Array.from(map.values())
          .map((item) => ({ label: item.label, tokens: item.tokens, ...(item.detail ? { detail: item.detail } : {}) }))
          .filter((item) => item.tokens > 0)
      : undefined;
    buckets.push({
      id,
      tokens: raw[id] || 0,
      estimated: true,
      ...(items && items.length > 0 ? { items } : {}),
    });
  }

  // Finalize per-tool output item details now that result counts are known.
  const toolBucket = buckets.find((bucket) => bucket.id === "tool_outputs");
  if (toolBucket?.items) {
    toolBucket.items = toolBucket.items.map((item) => {
      const results = resultCounts.get(item.label) || 0;
      const calls = toolUsage.get(item.label)?.calls || 0;
      const detailParts: string[] = [];
      if (results > 0) detailParts.push(`${results} result${results === 1 ? "" : "s"}`);
      if (calls > 0) detailParts.push(`${calls} call${calls === 1 ? "" : "s"}`);
      return detailParts.length > 0 ? { ...item, detail: detailParts.join(" · ") } : item;
    });
  }

  const topTools: ContextBreakdownTopTool[] = Array.from(toolUsage.values())
    .map((tool) => ({ name: tool.name, calls: tool.calls, tokens: Math.round(tool.tokens) }))
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.name.localeCompare(b.name))
    .slice(0, 6);
  const largestMessages = largest
    .slice()
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label))
    .slice(0, 5);

  let sessionActual: number | null = null;
  let latestCompactionIndex = -1;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    if (branch[index]?.type === "compaction") {
      latestCompactionIndex = index;
      break;
    }
  }
  if (lastAssistantUsage) {
    const invalidated = latestCompactionIndex >= 0 && lastAssistantUsage.branchIndex < latestCompactionIndex;
    if (!invalidated) {
      let trailing = 0;
      for (const part of entryTokens) {
        if (part.branchIndex > lastAssistantUsage.branchIndex) trailing += part.tokens;
      }
      sessionActual = lastAssistantUsage.tokens + trailing;
    }
  }

  const observedTools = Array.from(observedToolNames).sort();
  return {
    raw,
    buckets,
    counts,
    topTools,
    largestMessages,
    messagesCount,
    sessionActual,
    observedTools,
    snapshotKeys,
  };
}

function resolveContextWindowFromAgent(agentDir: string, model: { provider?: string; modelId?: string } | null): number {
  if (!agentDir) return 0;
  try {
    const settingsFile = path.join(agentDir, "settings.json");
    if (!existsSync(settingsFile)) return 0;
    let raw = readFileSync(settingsFile, "utf8");
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
    const settings = JSON.parse(raw);
    const provider = model?.provider || settings?.defaultProvider;
    const modelId = model?.modelId || settings?.defaultModel;
    if (!provider || !modelId) return 0;
    const modelsFile = path.join(agentDir, "models.json");
    if (!existsSync(modelsFile)) return 0;
    const models = JSON.parse(readFileSync(modelsFile, "utf8"));
    const list = models?.providers?.[provider]?.models;
    if (!Array.isArray(list)) return 0;
    const found = list.find((item: any) => item && item.id === modelId);
    const contextWindow = toFiniteNumber(found?.contextWindow);
    return contextWindow && contextWindow > 0 ? Math.round(contextWindow) : 0;
  } catch {
    return 0;
  }
}

function resolveContextWindow(options: ContextBreakdownSessionOptions, sessionModel?: { provider?: string; modelId?: string } | null): number {
  const candidates = [
    options.contextWindow,
    options.model?.contextWindow,
    options.usage?.contextWindow,
    options.compaction?.contextWindow,
  ];
  for (const candidate of candidates) {
    const number = toNonNegativeInt(candidate);
    if (number != null && number > 0) return number;
  }
  return resolveContextWindowFromAgent(typeof options.agentDir === "string" ? options.agentDir : "", options.model?.id ? { provider: options.model.provider, modelId: options.model.id } : sessionModel);
}

interface BuildContextBreakdownInput {
  contextWindow: number;
  buckets: ContextBreakdownBucketInput[];
  actualUsed: number | null;
  estimatedFallback?: number | null;
  compaction?: ContextBreakdownCompactionOption | null;
  messagesCount?: number;
  details?: ContextBreakdownDetails;
  generatedAt: string;
  warnings?: string[];
  error?: string;
}

function finalizeExtraction(
  extracted: ExtractedBreakdown | null,
  options: ContextBreakdownSessionOptions,
  contextWindow: number,
  generatedAt: string,
  extra?: { warnings?: string[]; error?: string; forceEstimated?: boolean },
): ContextBreakdownResult {
  const raw = extracted?.raw || {
    system: 0,
    tools: 0,
    memory: 0,
    messages: 0,
    tool_outputs: 0,
    attachments: 0,
  };
  const buckets: ContextBreakdownBucketInput[] = extracted?.buckets || CORE_CONTEXT_BUCKET_IDS.map((id) => ({ id, tokens: raw[id] || 0, estimated: true }));
  const usageTokens = toFiniteNumber(options.usage?.tokens);
  const usageEstimated = options.usage?.estimated === true;
  let actualUsed: number | null = null;
  if (!extra?.forceEstimated) {
    if (usageTokens != null && usageTokens >= 0 && !usageEstimated) actualUsed = usageTokens;
    else if (extracted?.sessionActual != null && extracted.sessionActual > 0) actualUsed = extracted.sessionActual;
  }
  const details: ContextBreakdownDetails | undefined = extracted
    ? {
        topTools: extracted.topTools,
        largestMessages: extracted.largestMessages,
        counts: extracted.counts,
      }
    : undefined;
  const warnings = [...(extra?.warnings || [])];
  if (options.usage && usageEstimated) {
    // Pi's store fallback estimate is not provider usage; we trust our own extraction instead.
    warnings.push("Pi context usage is estimated until the next model response.");
  }
  return buildContextBreakdown({
    contextWindow,
    usedTokens: actualUsed ?? undefined,
    buckets,
    compaction: options.compaction
      ? {
          enabled: options.compaction.enabled,
          reserveTokens: options.compaction.reserveTokens,
          keepRecentTokens: options.compaction.keepRecentTokens,
          limit: options.compaction.limit,
        }
      : null,
    messagesCount: extracted?.messagesCount,
    generatedAt,
    details,
    warnings: warnings.length > 0 ? warnings : undefined,
    error: extra?.error,
  });
}

function buildFallback(
  options: ContextBreakdownSessionOptions,
  contextWindow: number,
  generatedAt: string,
  warning: string | null,
  error?: string,
): ContextBreakdownResult {
  const extracted = extractFromEntries([], [], new Map(), options);
  return finalizeExtraction(extracted, options, contextWindow, generatedAt, {
    warnings: warning ? [warning] : undefined,
    error,
    forceEstimated: true,
  });
}

/**
 * Build the detailed context breakdown for an active session.
 * Always returns a deterministic breakdown; read failures fall back to an
 * estimated result with `source: "estimated"` instead of throwing.
 */
const MAX_CONTEXT_BREAKDOWN_CACHE_ENTRIES = 8;
const contextBreakdownCache = new Map<string, ContextBreakdownResult>();

function stableJsonKey(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJsonKey).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJsonKey(record[key])}`).join(",")}}`;
}

function sessionFileStamp(sessionPath: string): string {
  try {
    const stat = statSync(sessionPath, { bigint: true });
    return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`;
  } catch {
    return "-";
  }
}

function contextDocsFingerprint(agentDir: string, cwd: string): string {
  const files: string[] = [];
  if (agentDir) {
    files.push(
      path.join(agentDir, "AGENTS.md"),
      path.join(agentDir, "memory", "soul.md"),
      path.join(agentDir, "soul.md"),
      path.join(agentDir, "SOUL.md"),
      path.join(agentDir, "memory", "01-user.md"),
      path.join(agentDir, "01-user.md"),
      path.join(agentDir, "USER.md"),
      path.join(agentDir, "settings.json"),
      path.join(agentDir, "models.json"),
    );
  }
  if (cwd) {
    files.push(path.join(cwd, "AGENTS.override.md"), path.join(cwd, "AGENTS.md"), path.join(cwd, "PROJECT-MAP.md"));
  }
  return files.map((file) => sessionFileStamp(file)).join("|");
}

function contextBreakdownCacheKey(
  sessionPath: string,
  sessionStamp: string,
  options: ContextBreakdownSessionOptions,
  agentDir: string,
  sessionRoot: string,
): string {
  const resolvedAgentDir = agentDir ? path.resolve(agentDir) : "";
  const cwd = typeof options.cwd === "string" && options.cwd.trim() ? path.resolve(options.cwd) : "";
  const maxBytes = Math.max(
    256,
    Math.min(DEFAULT_MAX_SESSION_BYTES * 4, toNonNegativeInt(options.maxBytes) || DEFAULT_MAX_SESSION_BYTES),
  );
  return [
    sessionPath,
    sessionStamp,
    maxBytes,
    resolvedAgentDir,
    typeof options.baseAgentDir === "string" && options.baseAgentDir ? path.resolve(options.baseAgentDir) : "",
    sessionRoot,
    cwd,
    options.contextWindow ?? "",
    stableJsonKey(options.model ?? null),
    stableJsonKey(options.usage ?? null),
    stableJsonKey(options.compaction ?? null),
    contextDocsFingerprint(resolvedAgentDir, cwd),
  ].join("|");
}

function cloneBreakdownResult(result: ContextBreakdownResult): ContextBreakdownResult {
  const copy: ContextBreakdownResult = { ...result };
  copy.buckets = result.buckets.map((bucket) => ({
    ...bucket,
    ...(Array.isArray(bucket.items) ? { items: bucket.items.map((item) => ({ ...item })) } : {}),
  }));
  if (result.details) {
    copy.details = {
      ...(result.details.topTools ? { topTools: result.details.topTools.map((tool) => ({ ...tool })) } : {}),
      ...(result.details.largestMessages
        ? { largestMessages: result.details.largestMessages.map((item) => ({ ...item })) }
        : {}),
      ...(result.details.counts ? { counts: { ...result.details.counts } } : {}),
    };
  }
  if (result.warnings) copy.warnings = [...result.warnings];
  if (result.notes) copy.notes = [...result.notes];
  return copy;
}

export function buildSessionContextBreakdown(options: ContextBreakdownSessionOptions = {}): ContextBreakdownResult {
  const generatedAt = typeof options.now === "string" && options.now ? options.now : new Date().toISOString();
  const agentDir = typeof options.agentDir === "string" ? options.agentDir : "";
  const sessionRoot = options.sessionRoot
    ? path.resolve(options.sessionRoot)
    : resolveContextSessionRoot(agentDir);
  const sessionPath = typeof options.sessionPath === "string" && options.sessionPath.trim() ? path.resolve(options.sessionPath) : null;

  if (!sessionPath) {
    const contextWindow = resolveContextWindow(options);
    return buildFallback(options, contextWindow, generatedAt, null);
  }
  if (!isAllowedSessionPath(sessionRoot, sessionPath)) {
    const contextWindow = resolveContextWindow(options);
    return buildFallback(
      options,
      contextWindow,
      generatedAt,
      "Session file is outside the allowed session directory; showing an estimated breakdown.",
      "Session path is outside the allowed session directory",
    );
  }
  if (!existsSync(sessionPath)) {
    const contextWindow = resolveContextWindow(options);
    return buildFallback(
      options,
      contextWindow,
      generatedAt,
      "Session file is unavailable; showing an estimated breakdown.",
      "Session file not found",
    );
  }

  let read: SessionBranchReadResult;
  const sessionStamp = sessionFileStamp(sessionPath);
  const cacheKey =
    sessionStamp !== "-" ? contextBreakdownCacheKey(sessionPath, sessionStamp, options, agentDir, sessionRoot) : null;
  if (cacheKey) {
    const cached = contextBreakdownCache.get(cacheKey);
    if (cached) {
      contextBreakdownCache.delete(cacheKey);
      contextBreakdownCache.set(cacheKey, cached);
      const copy = cloneBreakdownResult(cached);
      copy.generatedAt = generatedAt;
      return copy;
    }
  }
  try {
    read = readSessionBranch(sessionPath, { maxBytes: options.maxBytes, sessionRoot });
  } catch {
    const contextWindow = resolveContextWindow(options);
    return buildFallback(
      options,
      contextWindow,
      generatedAt,
      "Session file could not be read; showing an estimated breakdown.",
      "Session file could not be read",
    );
  }

  try {
    const branchIndex = new Map<any, number>();
    for (let index = 0; index < read.branch.length; index += 1) branchIndex.set(read.branch[index], index);
    const extracted = extractFromEntries(read.entries, read.branch, branchIndex, options);
    const contextWindow = resolveContextWindow(options, read.model);
    const warnings: string[] = [];
    if (read.truncated) {
      const limitBytes = options.maxBytes || DEFAULT_MAX_SESSION_BYTES;
      const label =
        limitBytes >= 1024 * 1024
          ? `~${Math.max(1, Math.round(limitBytes / (1024 * 1024)))} MB`
          : `~${Math.max(1, Math.round(limitBytes / 1024))} KB`;
      warnings.push(`Session file is large; analyzed the last ${label} of the active branch.`);
      const branchCompactions = read.branch.filter((entry) => entry?.type === "compaction");
      if (branchCompactions.length === 0 && read.truncatedHead) {
        warnings.push(
          "Session tail starts mid-branch; any earlier compaction summary and kept context are outside the analyzed window.",
        );
      } else if (branchCompactions.length > 0) {
        const latestCompaction = branchCompactions[branchCompactions.length - 1];
        const firstKept = typeof latestCompaction?.firstKeptEntryId === "string" ? latestCompaction.firstKeptEntryId : null;
        if (firstKept && !read.branch.some((entry) => entry?.id === firstKept)) {
          warnings.push(
            "Compaction kept range starts before the analyzed tail; earlier kept entries are not included in this breakdown.",
          );
        }
      }
    }
    if (read.corruptLines > 0) {
      warnings.push(`Ignored ${read.corruptLines} malformed session line${read.corruptLines === 1 ? "" : "s"}.`);
    }
    const result = finalizeExtraction(extracted, options, contextWindow, generatedAt, { warnings });
    if (cacheKey) {
      if (contextBreakdownCache.has(cacheKey)) contextBreakdownCache.delete(cacheKey);
      contextBreakdownCache.set(cacheKey, cloneBreakdownResult(result));
      while (contextBreakdownCache.size > MAX_CONTEXT_BREAKDOWN_CACHE_ENTRIES) {
        const oldest = contextBreakdownCache.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        contextBreakdownCache.delete(oldest);
      }
    }
    return result;
  } catch {
    const contextWindow = resolveContextWindow(options, read.model);
    return buildFallback(
      options,
      contextWindow,
      generatedAt,
      "Session breakdown failed; showing an estimated breakdown.",
      "Session breakdown failed",
    );
  }
}

/** Alias for main-process callers that prefer the shorter name. */
export const getContextBreakdown = buildSessionContextBreakdown;

/** Extract the last assistant usage from raw session JSONL (exposed for tests/debugging). */
export function lastAssistantUsageFromSession(sessionPath: string): { tokens: number } | null {
  try {
    const read = readSessionBranch(sessionPath);
    let last: { tokens: number; index: number } | null = null;
    for (let index = 0; index < read.entries.length; index += 1) {
      const entry = read.entries[index];
      if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
      const message = entry.message;
      const usage = message.usage;
      if (!usage || typeof usage !== "object") continue;
      const stopReason = String(message.stopReason || "");
      if (stopReason === "aborted" || stopReason === "error") continue;
      const total = toFiniteNumber(usage.totalTokens);
      const components =
        (toFiniteNumber(usage.input) || 0) +
        (toFiniteNumber(usage.output) || 0) +
        (toFiniteNumber(usage.cacheRead) || 0) +
        (toFiniteNumber(usage.cacheWrite) || 0);
      const tokens = total && total > 0 ? total : components;
      if (tokens > 0) last = { tokens, index };
    }
    return last ? { tokens: last.tokens } : null;
  } catch {
    return null;
  }
}

/** Small helper used by tests: return a compact summary string without any raw session content. */
export function summarizeBreakdown(result: ContextBreakdownResult): string {
  return `${result.source} ${result.usedPercent.toFixed(1)}% (${result.usedTokens}/${result.contextWindow}) · ${result.buckets
    .map((bucket) => `${bucket.id}:${bucket.tokens}`)
    .join(" ")}`;
}
