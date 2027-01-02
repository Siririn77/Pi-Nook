/**
 * Flight Recorder — read-only unified timeline of agent work.
 *
 * Reads the active branch of a Pi session JSONL file locally (incremental
 * byte-offset cache, never `get_entries`), joins matching shadow checkpoints
 * by toolCallId/entryId, and returns bounded summaries with lazy details.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import type { CheckpointInfo } from "./checkpoints.ts";

export type FlightEventKind =
  | "message"
  | "tool_call"
  | "tool_result"
  | "checkpoint"
  | "plan"
  | "todo"
  | "mode"
  | "swarm"
  | "compaction"
  | "model"
  | "thinking"
  | "custom";

export type FlightEventGroup = "messages" | "tools" | "files" | "state";

export interface FlightEventSummary {
  id: string;
  sessionPath: string;
  entryId: string | null;
  parentId: string | null;
  ts: number;
  timestamp: string;
  kind: FlightEventKind;
  group: FlightEventGroup;
  role: string;
  title: string;
  summary: string;
  toolName?: string | null;
  toolCallId?: string | null;
  checkpointId?: string | null;
  status?: string | null;
  customType?: string | null;
}

export interface FlightEventDetailData {
  text?: string;
  args?: string;
  result?: string;
  details?: string;
  customData?: string;
  plan?: string;
  todo?: Array<{ id?: string; title?: string; status?: string; details?: string; report?: string }>;
  mode?: string;
  checkpoint?: CheckpointInfo | null;
}

export interface FlightEventDetailResult {
  event: FlightEventSummary;
  detail: FlightEventDetailData;
}

export interface FlightTimelineOptions {
  sessionPath: string;
  cursor?: string | number | null;
  limit?: number;
  filter?: string | null;
}

export interface FlightTimelineResult {
  sessionPath: string;
  sessionId: string | null;
  title: string;
  cwd: string | null;
  leafId: string | null;
  events: FlightEventSummary[];
  nextCursor: string | null;
  total: number;
  filteredTotal: number;
  filter: string;
  limit: number;
  checkpointsLinked: number;
  branchEntries: number;
}

export interface FlightCheckpointSource {
  listCheckpoints(options?: { cwd?: string; sessionId?: string }): Promise<CheckpointInfo[]>;
  listCheckpointsForSession?(options: { sessionId?: string | null; sessionFile?: string | null }): Promise<CheckpointInfo[]>;
  getRevision?(): number;
}

export interface FlightRecorderOptions {
  sessionRoot: string;
  checkpoints: FlightCheckpointSource;
  log?: (message: string) => void;
}

const MAX_EVENT_BYTES = 2048;
const MAX_TIMELINE_LIMIT = 100;
const MAX_SUMMARY_BYTES = 420;
const MAX_DETAIL_CHARS = 32_000;
const MAX_ARGS_CHARS = 16_000;
const SAMPLE_BYTES = 4096;
const MAX_SESSION_CACHE_ENTRIES = 8;
const MAX_SESSION_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_BUILT_CACHE_ENTRIES = 8;
const MAX_DETAIL_CACHE_ENTRIES = 32;

interface SessionCache {
  path: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  /** Bytes consumed from the file (always == last read size). */
  offset: number;
  /** Incomplete trailing bytes not yet terminated by a newline. */
  pending: Buffer;
  entries: Map<string, any>;
  lastId: string | null;
  sessionId: string | null;
  cwd: string | null;
  title: string;
  firstUserText: string;
  prefixSample: Buffer;
  tailSample: Buffer;
}

type DetailRecipe =
  | { type: "model"; entry: any }
  | { type: "thinking"; entry: any }
  | { type: "compactionEntry"; entry: any }
  | { type: "messageText"; message: any }
  | { type: "summaryMessage"; message: any }
  | { type: "custom"; data: any; planMode: boolean }
  | { type: "toolCall"; block: any; checkpoint: CheckpointInfo | null }
  | { type: "plan"; message: any; details: any }
  | { type: "todo"; message: any; items: any[] }
  | { type: "toolResult"; message: any; details: any }
  | { type: "bash"; message: any }
  | { type: "checkpoint"; checkpoint: CheckpointInfo };

interface BuiltEvent {
  summary: FlightEventSummary;
  recipe: DetailRecipe | null;
  order: number;
}

interface BuiltSessionCache {
  path: string;
  sessionStamp: string;
  checkpointKey: string;
  checkpoints: CheckpointInfo[];
  events: BuiltEvent[];
  recipes: Map<string, DetailRecipe>;
  details: Map<string, FlightEventDetailData>;
  linked: number;
  branchEntries: number;
}

const sessionCache = new Map<string, SessionCache>();
const builtEventsCache = new Map<string, BuiltSessionCache>();

export function sessionStampMatches(
  cachedMtimeMs: number,
  cachedCtimeMs: number,
  mtimeMs: number,
  ctimeMs: number,
): boolean {
  return cachedMtimeMs === mtimeMs && cachedCtimeMs === ctimeMs;
}

export function resetFlightCache(): void {
  sessionCache.clear();
  builtEventsCache.clear();
}

export function getFlightCacheStats(): {
  sessions: number;
  built: number;
  maxSessions: number;
  maxBuilt: number;
  maxSessionBytes: number;
} {
  return {
    sessions: sessionCache.size,
    built: builtEventsCache.size,
    maxSessions: MAX_SESSION_CACHE_ENTRIES,
    maxBuilt: MAX_BUILT_CACHE_ENTRIES,
    maxSessionBytes: MAX_SESSION_CACHE_BYTES,
  };
}

function sessionCacheStamp(cache: SessionCache): string {
  return `${cache.size}|${cache.mtimeMs}|${cache.ctimeMs}|${cache.offset}|${cache.pending.length}|${cache.lastId ?? ""}|${cache.entries.size}`;
}

function touchSessionCache(targetPath: string, cache: SessionCache): void {
  if (sessionCache.has(targetPath)) sessionCache.delete(targetPath);
  sessionCache.set(targetPath, cache);
  let totalBytes = 0;
  for (const item of sessionCache.values()) totalBytes += Math.max(0, item.size);
  while (
    sessionCache.size > 1 &&
    (sessionCache.size > MAX_SESSION_CACHE_ENTRIES || totalBytes > MAX_SESSION_CACHE_BYTES)
  ) {
    const oldest = sessionCache.keys().next().value as string | undefined;
    if (oldest === undefined || oldest === targetPath) break;
    const removed = sessionCache.get(oldest);
    sessionCache.delete(oldest);
    builtEventsCache.delete(oldest);
    totalBytes -= Math.max(0, removed?.size ?? 0);
  }
}

function touchBuiltCache(entry: BuiltSessionCache): void {
  if (builtEventsCache.has(entry.path)) builtEventsCache.delete(entry.path);
  builtEventsCache.set(entry.path, entry);
  while (builtEventsCache.size > MAX_BUILT_CACHE_ENTRIES) {
    const oldest = builtEventsCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    builtEventsCache.delete(oldest);
  }
}

function checkpointFingerprint(checkpoints: CheckpointInfo[]): string {
  let text = "";
  try {
    text = JSON.stringify(checkpoints);
  } catch {
    text = String(checkpoints.length);
  }
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${checkpoints.length}:${text.length}:${(hash >>> 0).toString(16)}`;
}

export function resolveFlightSessionPath(sessionRoot: string, sessionPath: string): string {
  const root = path.resolve(String(sessionRoot || ""));
  const target = path.resolve(String(sessionPath || ""));
  if (!target.endsWith(".jsonl") || !(target === root || target.startsWith(`${root}${path.sep}`))) {
    throw new Error("Refusing to read a session outside the session directory");
  }
  if (!existsSync(target)) throw new Error("Session file not found");
  return target;
}

function compactText(value: unknown, max = 220): string {
  const flat = String(value ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function truncateChars(value: unknown, max = MAX_DETAIL_CHARS): string {
  const text = String(value ?? "");
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n… (truncated)`;
}

function truncateBytes(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value) <= maxBytes) return value;
  const buffer = Buffer.from(value);
  const slice = buffer.subarray(0, Math.max(0, maxBytes - 3)).toString("utf8").replace(/\uFFFD+$/g, "");
  return `${slice}…`;
}

function cleanTitle(value: string, max = 120): string {
  const flat = String(value || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function toMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function isoFromMs(ms: number): string {
  try {
    return new Date(ms).toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") parts.push("[image]");
  }
  return parts.join("\n").trim();
}

function safeJson(value: unknown, max = MAX_ARGS_CHARS): string {
  let text = "";
  try {
    text = typeof value === "string" ? value : JSON.stringify(value ?? {}, null, 2);
  } catch {
    text = String(value ?? "");
  }
  return truncateChars(text, max);
}

function argsSummary(input: any): string {
  if (!input || typeof input !== "object") return compactText(input, 120);
  const pathValue = input.path || input.filePath || input.file || input.target;
  if (pathValue) return compactText(pathValue, 120);
  const command = input.command || input.cmd;
  if (command) return compactText(command, 140);
  const query = input.query || input.pattern || input.url || input.prompt || input.task;
  if (query) return compactText(query, 120);
  const keys = Object.keys(input).slice(0, 3);
  if (!keys.length) return "";
  return compactText(keys.map((key) => `${key}=${compactText(input[key], 40)}`).join(" "), 160);
}

function toolTitle(toolName: string | null | undefined): string {
  const name = String(toolName || "").trim();
  if (!name) return "Tool";
  return name.length <= 24 ? name : `${name.slice(0, 23)}…`;
}

function readRange(targetPath: string, start: number, end: number): Buffer {
  const length = Math.max(0, end - start);
  const buffer = Buffer.alloc(length);
  if (length === 0) return buffer;
  const fd = openSync(targetPath, "r");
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

function forEachCompleteLine(buffer: Buffer, onLine: (line: Buffer) => void): Buffer {
  let start = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] !== 0x0a) continue;
    onLine(buffer.subarray(start, i));
    start = i + 1;
  }
  return buffer.subarray(start);
}

function isCompleteJsonLine(line: Buffer): boolean {
  if (line.length === 0) return true;
  const text = line.toString("utf8").replace(/\r$/, "");
  if (!text.trim()) return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function applyBufferLine(cache: SessionCache, line: Buffer): void {
  const text = line.toString("utf8").replace(/\r$/, "");
  if (text.trim()) ingestEntry(cache, text);
}

function matchesCachedRegion(targetPath: string, cached: SessionCache): boolean {
  try {
    if (cached.prefixSample.length > 0) {
      const current = readRange(targetPath, 0, cached.prefixSample.length);
      if (!current.equals(cached.prefixSample)) return false;
    }
    if (cached.pending.length > 0) {
      const start = cached.offset - cached.pending.length;
      if (start < 0) return false;
      const currentTail = readRange(targetPath, start, cached.offset);
      if (!currentTail.equals(cached.pending)) return false;
    }
    if (cached.tailSample.length > 0) {
      const start = cached.offset - cached.tailSample.length;
      if (start < 0) return false;
      const current = readRange(targetPath, start, cached.offset);
      if (!current.equals(cached.tailSample)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function createEmptyCache(targetPath: string): SessionCache {
  return {
    path: targetPath,
    size: 0,
    mtimeMs: 0,
    ctimeMs: 0,
    offset: 0,
    pending: Buffer.alloc(0),
    entries: new Map(),
    lastId: null,
    sessionId: null,
    cwd: null,
    title: "",
    firstUserText: "",
    prefixSample: Buffer.alloc(0),
    tailSample: Buffer.alloc(0),
  };
}

function finalizeCacheTitle(cache: SessionCache, targetPath: string): void {
  if (cache.title) return;
  const fallback = cleanTitle(path.basename(targetPath, ".jsonl"), 120);
  cache.title = cache.firstUserText || fallback;
}

function parseFull(targetPath: string, stat: ReturnType<typeof statSync>): SessionCache {
  const cache = createEmptyCache(targetPath);
  let buffer = Buffer.alloc(0);
  try {
    buffer = readFileSync(targetPath);
  } catch {
    // keep empty cache for unreadable/partially written files
  }
  const trailing = forEachCompleteLine(buffer, (line) => applyBufferLine(cache, line));
  let pending = Buffer.from(trailing);
  // A complete trailing JSON entry without a newline is ingested immediately;
  // only a genuinely incomplete tail is kept pending for the next read.
  if (pending.length > 0 && isCompleteJsonLine(pending)) {
    applyBufferLine(cache, pending);
    pending = Buffer.alloc(0);
  }
  cache.offset = buffer.length;
  cache.size = Number(stat.size) || buffer.length;
  cache.mtimeMs = Number(stat.mtimeMs) || 0;
  cache.ctimeMs = Number(stat.ctimeMs) || cache.mtimeMs;
  cache.pending = pending;
  finalizeCacheTitle(cache, targetPath);
  const sampleLength = Math.min(SAMPLE_BYTES, buffer.length);
  cache.prefixSample = sampleLength > 0 ? Buffer.from(buffer.subarray(0, sampleLength)) : Buffer.alloc(0);
  cache.tailSample = sampleLength > 0 ? Buffer.from(buffer.subarray(buffer.length - sampleLength, buffer.length)) : Buffer.alloc(0);
  return cache;
}

function parseIncremental(targetPath: string, stat: ReturnType<typeof statSync>, cached: SessionCache): SessionCache {
  const size = Number(stat.size) || 0;
  const mtimeMs = Number(stat.mtimeMs) || 0;
  const ctimeMs = Number(stat.ctimeMs) || mtimeMs;
  const stampChanged = mtimeMs !== cached.mtimeMs || ctimeMs !== cached.ctimeMs;
  if (size < cached.offset) return parseFull(targetPath, stat);
  if (size === cached.offset) {
    if (stampChanged || !matchesCachedRegion(targetPath, cached)) return parseFull(targetPath, stat);
    cached.mtimeMs = mtimeMs;
    cached.ctimeMs = ctimeMs;
    cached.size = size;
    return cached;
  }
  // A same-size rewrite or a truncate+regrow past the old offset can still
  // arrive with size > offset; verify the cached prefix/tail region first.
  if (stampChanged && !matchesCachedRegion(targetPath, cached)) {
    return parseFull(targetPath, stat);
  }
  let chunk: Buffer;
  try {
    chunk = readRange(targetPath, cached.offset, size);
  } catch {
    return cached;
  }
  const combined = cached.pending.length > 0 ? Buffer.concat([cached.pending, chunk]) : chunk;
  const trailing = forEachCompleteLine(combined, (line) => applyBufferLine(cached, line));
  let pending = Buffer.from(trailing);
  if (pending.length > 0 && isCompleteJsonLine(pending)) {
    applyBufferLine(cached, pending);
    pending = Buffer.alloc(0);
  }
  cached.pending = pending;
  cached.offset = size;
  cached.size = size;
  cached.mtimeMs = mtimeMs;
  cached.ctimeMs = ctimeMs;
  finalizeCacheTitle(cached, targetPath);
  try {
    const sampleLength = Math.min(SAMPLE_BYTES, size);
    cached.tailSample = sampleLength > 0 ? readRange(targetPath, size - sampleLength, size) : Buffer.alloc(0);
    if (cached.prefixSample.length === 0 && sampleLength > 0) {
      cached.prefixSample = readRange(targetPath, 0, sampleLength);
    }
  } catch {
    // samples are only an invalidation heuristic
  }
  return cached;
}

function ingestEntry(cache: SessionCache, line: string): void {
  let entry: any;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  if (!entry || typeof entry !== "object") return;
  if (entry.type === "session") {
    if (typeof entry.id === "string") cache.sessionId = entry.id;
    if (typeof entry.cwd === "string") cache.cwd = entry.cwd;
    return;
  }
  if (entry.type === "session_info" && typeof entry.name === "string" && entry.name.trim()) {
    cache.title = cleanTitle(entry.name);
  }
  if (entry.type === "message" && entry.message?.role === "user" && !cache.firstUserText) {
    const text = textFromContent(entry.message.content);
    if (text) cache.firstUserText = cleanTitle(text, 120);
  }
  if (typeof entry.id === "string" && entry.id) {
    cache.entries.set(entry.id, entry);
    cache.lastId = entry.id;
  }
}

function loadSessionCache(targetPath: string): SessionCache {
  let stat;
  try {
    stat = statSync(targetPath);
  } catch {
    throw new Error("Session file not found");
  }
  const size = Number(stat.size) || 0;
  const mtimeMs = Number(stat.mtimeMs) || 0;
  const ctimeMs = Number(stat.ctimeMs) || mtimeMs;
  const cache = sessionCache.get(targetPath);
  if (!cache) {
    const created = parseFull(targetPath, stat);
    builtEventsCache.delete(targetPath);
    touchSessionCache(targetPath, created);
    return created;
  }
  if (cache.size === size && sessionStampMatches(cache.mtimeMs, cache.ctimeMs, mtimeMs, ctimeMs)) {
    if (matchesCachedRegion(targetPath, cache)) {
      touchSessionCache(targetPath, cache);
      return cache;
    }
    // Same-size rewrite inside one filesystem timestamp tick: the stamps match
    // but the bytes changed, so rebuild from scratch and drop the built-events cache.
    const rebuilt = parseFull(targetPath, stat);
    builtEventsCache.delete(targetPath);
    touchSessionCache(targetPath, rebuilt);
    return rebuilt;
  }
  const next = parseIncremental(targetPath, stat, cache);
  touchSessionCache(targetPath, next);
  return next;
}

function getBranchEntries(cache: SessionCache): any[] {
  if (!cache.lastId) return [];
  const branch: any[] = [];
  const seen = new Set<string>();
  let current = cache.entries.get(cache.lastId);
  while (current && typeof current.id === "string" && !seen.has(current.id)) {
    seen.add(current.id);
    branch.push(current);
    current = current.parentId ? cache.entries.get(current.parentId) : undefined;
  }
  branch.reverse();
  return branch;
}

function eventGroup(kind: FlightEventKind): FlightEventGroup {
  if (kind === "message") return "messages";
  if (kind === "tool_call" || kind === "tool_result") return "tools";
  if (kind === "checkpoint") return "files";
  return "state";
}

interface BuiltEvent {
  summary: FlightEventSummary;
  recipe: DetailRecipe | null;
  order: number;
}

function makeEvent(
  base: Omit<FlightEventSummary, "timestamp" | "group" | "title"> & { title?: string },
  recipe: DetailRecipe | null,
  order: number,
): BuiltEvent {
  const timestamp = isoFromMs(base.ts);
  const summary: FlightEventSummary = {
    ...base,
    timestamp,
    group: eventGroup(base.kind),
    title: base.title || base.kind,
  };
  return { summary, recipe, order };
}

function materializeDetail(recipe: DetailRecipe | null | undefined): FlightEventDetailData {
  if (!recipe) return {};
  switch (recipe.type) {
    case "model": {
      const entry = recipe.entry || {};
      return { text: `Provider: ${entry.provider || "unknown"}\nModel: ${entry.modelId || "unknown"}` };
    }
    case "thinking": {
      const entry = recipe.entry || {};
      return { text: `Thinking level: ${entry.thinkingLevel || "off"}` };
    }
    case "compactionEntry": {
      const entry = recipe.entry || {};
      const text = String(entry.summary || entry.message?.summary || "");
      return { text: truncateChars(text) };
    }
    case "messageText":
      return { text: truncateChars(textFromContent(recipe.message?.content)) };
    case "summaryMessage": {
      const message = recipe.message || {};
      const text = String(message.summary || textFromContent(message.content) || "");
      return { text: truncateChars(text) };
    }
    case "custom": {
      const data = recipe.data && typeof recipe.data === "object" ? recipe.data : {};
      const dataText = safeJson(data, 12_000);
      if (recipe.planMode) {
        const mode = data.mode === "ask" || data.mode === "plan" || data.mode === "build" ? data.mode : data.active ? "plan" : "build";
        return {
          mode: String(mode),
          plan: typeof data.plan === "string" ? truncateChars(data.plan) : undefined,
          customData: dataText,
        };
      }
      return { customData: dataText };
    }
    case "toolCall": {
      const rawArgs = recipe.block?.arguments ?? recipe.block?.input ?? recipe.block?.args ?? {};
      return { args: safeJson(rawArgs), checkpoint: recipe.checkpoint || undefined };
    }
    case "plan": {
      const planText = String(recipe.details?.plan ?? "");
      const text = textFromContent(recipe.message?.content);
      return {
        plan: truncateChars(planText),
        text: truncateChars(text),
        details: recipe.details ? safeJson(recipe.details, 8000) : undefined,
      };
    }
    case "todo": {
      const items = Array.isArray(recipe.items) ? recipe.items : [];
      const text = textFromContent(recipe.message?.content);
      return {
        todo: items.slice(0, 100).map((item) => ({
          id: item?.id != null ? String(item.id) : undefined,
          title: item?.title != null ? String(item.title) : undefined,
          status: item?.status != null ? String(item.status) : undefined,
          details: item?.details != null ? truncateChars(item.details, 4000) : undefined,
          report: item?.report != null ? truncateChars(item.report, 4000) : undefined,
        })),
        text: truncateChars(text),
      };
    }
    case "toolResult": {
      const text = textFromContent(recipe.message?.content);
      return {
        result: truncateChars(text),
        details: recipe.details ? safeJson(recipe.details, 12_000) : undefined,
      };
    }
    case "bash": {
      const command = String(recipe.message?.command || "");
      const output = String(recipe.message?.output || "");
      return { args: safeJson({ command }), result: truncateChars(output) };
    }
    case "checkpoint":
      return { checkpoint: recipe.checkpoint };
    default:
      return {};
  }
}

function capEvent(summary: FlightEventSummary): FlightEventSummary {
  const copy: FlightEventSummary = { ...summary };
  copy.summary = truncateBytes(copy.summary || "", MAX_SUMMARY_BYTES);
  let bytes = Buffer.byteLength(JSON.stringify(copy));
  if (bytes <= MAX_EVENT_BYTES) return copy;
  copy.summary = truncateBytes(copy.summary, Math.max(0, MAX_SUMMARY_BYTES - (bytes - MAX_EVENT_BYTES) - 8));
  bytes = Buffer.byteLength(JSON.stringify(copy));
  if (bytes > MAX_EVENT_BYTES) copy.summary = truncateBytes(copy.summary, Math.max(0, 120 - (bytes - MAX_EVENT_BYTES)));
  if (Buffer.byteLength(JSON.stringify(copy)) > MAX_EVENT_BYTES) copy.summary = "";
  return copy;
}

function matchesFilter(event: FlightEventSummary, filter: string): boolean {
  const value = String(filter || "all").trim().toLowerCase();
  if (!value || value === "all") return true;
  if (value === event.group) return true;
  if (value === "files" || value === "file" || value === "checkpoints" || value === "checkpoint") {
    return event.kind === "checkpoint" || Boolean(event.checkpointId);
  }
  if (value === "messages" || value === "message") return event.kind === "message";
  if (value === "tools" || value === "tool") return event.kind === "tool_call" || event.kind === "tool_result";
  if (value === "state") return event.group === "state";
  return value === event.kind || value === event.role || value === event.toolName;
}

function parseCursor(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  const text = String(raw ?? "").trim();
  if (!text) return 0;
  const match = /^(?:offset:)?(\d+)$/.exec(text);
  if (!match) return 0;
  return Math.max(0, Number(match[1]) || 0);
}

function normalizeFilter(raw: unknown): string {
  const value = String(raw ?? "all").trim().toLowerCase();
  if (!value) return "all";
  if (value === "message") return "messages";
  if (value === "tool") return "tools";
  if (value === "file" || value === "checkpoint" || value === "checkpoints") return "files";
  return value;
}

export class FlightRecorder {
  private readonly sessionRoot: string;
  private readonly checkpoints: FlightCheckpointSource;
  private readonly log?: (message: string) => void;

  constructor(options: FlightRecorderOptions) {
    this.sessionRoot = options.sessionRoot;
    this.checkpoints = options.checkpoints;
    this.log = options.log;
  }

  private async fetchRelevantCheckpoints(target: string, sessionId: string | null): Promise<CheckpointInfo[]> {
    const source = this.checkpoints;
    let list: CheckpointInfo[];
    if (typeof source.listCheckpointsForSession === "function") {
      list = await source.listCheckpointsForSession({ sessionId: sessionId || null, sessionFile: target });
    } else {
      list = await source.listCheckpoints();
    }
    return (Array.isArray(list) ? list : [])
      .filter((checkpoint) => {
        if (checkpoint.sessionFile && path.resolve(String(checkpoint.sessionFile)) === target) return true;
        return Boolean(sessionId && checkpoint.sessionId === sessionId);
      })
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  private async getBuiltSession(target: string, cache: SessionCache): Promise<BuiltSessionCache> {
    const sessionStamp = sessionCacheStamp(cache);
    const source = this.checkpoints;
    const revisionNow = typeof source.getRevision === "function" ? source.getRevision() : null;
    const existing = builtEventsCache.get(target);
    if (existing && existing.sessionStamp === sessionStamp && revisionNow != null && existing.checkpointKey === `rev:${revisionNow}`) {
      touchBuiltCache(existing);
      return existing;
    }
    let relevant: CheckpointInfo[];
    let checkpointKey: string;
    if (existing && revisionNow != null && existing.checkpointKey === `rev:${revisionNow}`) {
      relevant = existing.checkpoints;
      checkpointKey = existing.checkpointKey;
    } else {
      relevant = await this.fetchRelevantCheckpoints(target, cache.sessionId);
      const revisionAfter = typeof source.getRevision === "function" ? source.getRevision() : null;
      checkpointKey = revisionAfter != null ? `rev:${revisionAfter}` : `hash:${checkpointFingerprint(relevant)}`;
      if (existing && revisionAfter == null && existing.sessionStamp === sessionStamp && existing.checkpointKey === checkpointKey) {
        touchBuiltCache(existing);
        return existing;
      }
    }
    const built = this.buildSessionEvents(target, cache, relevant);
    const entry: BuiltSessionCache = {
      path: target,
      sessionStamp,
      checkpointKey,
      checkpoints: relevant,
      events: built.events,
      recipes: built.recipes,
      details: new Map(),
      linked: built.linked,
      branchEntries: built.branchEntries,
    };
    touchBuiltCache(entry);
    return entry;
  }

  private async loadBuilt(sessionPath: string): Promise<{ cache: SessionCache; built: BuiltSessionCache }> {
    const target = resolveFlightSessionPath(this.sessionRoot, sessionPath);
    const cache = loadSessionCache(target);
    const built = await this.getBuiltSession(target, cache);
    return { cache, built };
  }

  private buildSessionEvents(target: string, cache: SessionCache, relevantCheckpoints: CheckpointInfo[]): {
    events: BuiltEvent[];
    recipes: Map<string, DetailRecipe>;
    linked: number;
    branchEntries: number;
  } {
    const branch = getBranchEntries(cache);
    const built: BuiltEvent[] = [];
    const recipes = new Map<string, DetailRecipe>();
    let orderCounter = 0;
    const nextOrder = () => ++orderCounter;
    const byCall = new Map<string, CheckpointInfo>();
    const byEntry = new Map<string, CheckpointInfo>();
    for (const checkpoint of relevantCheckpoints) {
      if (checkpoint.toolCallId && !byCall.has(checkpoint.toolCallId)) byCall.set(checkpoint.toolCallId, checkpoint);
      if (checkpoint.entryId && !byEntry.has(checkpoint.entryId)) byEntry.set(checkpoint.entryId, checkpoint);
    }
    const linkedIds = new Set<string>();

    const push = (event: BuiltEvent) => {
      built.push(event);
      if (event.recipe) recipes.set(event.summary.id, event.recipe);
    };

    for (const entry of branch) {
      if (!entry || typeof entry !== "object") continue;
      const entryId = typeof entry.id === "string" && entry.id ? entry.id : null;
      const parentId = typeof entry.parentId === "string" && entry.parentId ? entry.parentId : null;
      const ts = toMs(entry.timestamp ?? entry.message?.timestamp);
      const base = { sessionPath: target, entryId, parentId, ts };

      if (entry.type === "model_change") {
        push(
          makeEvent(
            {
              ...base,
              id: `entry:${entryId || nextOrder()}`,
              kind: "model",
              role: "system",
              title: "Model",
              summary: `${String(entry.provider || "")}/${String(entry.modelId || "")}`.replace(/^\/+/, ""),
            },
            { type: "model", entry },
            nextOrder(),
          ),
        );
        continue;
      }
      if (entry.type === "thinking_level_change") {
        push(
          makeEvent(
            {
              ...base,
              id: `entry:${entryId || nextOrder()}`,
              kind: "thinking",
              role: "system",
              title: "Thinking",
              summary: `Level → ${String(entry.thinkingLevel || "off")}`,
            },
            { type: "thinking", entry },
            nextOrder(),
          ),
        );
        continue;
      }
      if (entry.type === "compaction" || entry.type === "branch_summary") {
        const text = String(entry.summary || entry.message?.summary || "");
        if (!text.trim()) continue;
        const isBranch = entry.type === "branch_summary";
        push(
          makeEvent(
            {
              ...base,
              id: `entry:${entryId || `${entry.type}:${ts}`}`,
              kind: "compaction",
              role: "summary",
              title: isBranch ? "Branch summary" : "Compaction",
              summary: compactText(text, 260),
            },
            { type: "compactionEntry", entry },
            nextOrder(),
          ),
        );
        continue;
      }
      if (entry.type === "custom") {
        const customType = String(entry.customType || "custom");
        if (customType === "nook-context-marker") continue;
        const data = entry.data && typeof entry.data === "object" ? entry.data : {};
        const dataText = safeJson(data, 12_000);
        if (customType === "plan-mode") {
          const mode = data.mode === "ask" || data.mode === "plan" || data.mode === "build" ? data.mode : data.active ? "plan" : "build";
          const title = typeof data.title === "string" && data.title.trim() ? ` · ${data.title.trim()}` : "";
          push(
            makeEvent(
              {
                ...base,
                id: `entry:${entryId || `custom:${customType}:${ts}`}`,
                kind: "mode",
                role: "system",
                title: "Mode",
                summary: `Mode → ${String(mode).toUpperCase()}${title}`,
                status: String(mode),
                customType,
              },
              { type: "custom", data, planMode: true },
              nextOrder(),
            ),
          );
          continue;
        }
        if (customType === "swarm-mode") {
          const active = Boolean(data.active);
          push(
            makeEvent(
              {
                ...base,
                id: `entry:${entryId || `custom:${customType}:${ts}`}`,
                kind: "swarm",
                role: "system",
                title: "Delegation",
                summary: active ? "Swarm mode → ON" : "Swarm mode → OFF (Sole Agent)",
                status: active ? "swarm" : "sole",
                customType,
              },
              { type: "custom", data, planMode: false },
              nextOrder(),
            ),
          );
          continue;
        }
        push(
          makeEvent(
            {
              ...base,
              id: `entry:${entryId || `custom:${customType}:${ts}`}`,
              kind: "custom",
              role: "system",
              title: customType,
              summary: compactText(dataText || customType, 240),
              customType,
            },
            { type: "custom", data, planMode: false },
            nextOrder(),
          ),
        );
        continue;
      }
      if (entry.type !== "message") continue;
      const message = entry.message;
      if (!message || typeof message !== "object") continue;
      const role = String(message.role || "");

      if (role === "user") {
        const text = textFromContent(message.content);
        if (!text) continue;
        push(
          makeEvent(
            {
              ...base,
              id: `entry:${entryId || `user:${ts}`}`,
              kind: "message",
              role: "user",
              title: "User",
              summary: compactText(text, 300),
            },
            { type: "messageText", message },
            nextOrder(),
          ),
        );
        continue;
      }

      if (role === "assistant") {
        const content = Array.isArray(message.content) ? message.content : [];
        const text = textFromContent(message.content);
        if (text) {
          push(
            makeEvent(
              {
                ...base,
                id: `entry:${entryId || `assistant:${ts}`}`,
                kind: "message",
                role: "assistant",
                title: "Assistant",
                summary: compactText(text, 300),
              },
              { type: "messageText", message },
              nextOrder(),
            ),
          );
        }
        let callIndex = 0;
        for (const block of content as any[]) {
          if (!block || typeof block !== "object" || block.type !== "toolCall") continue;
          const toolName = typeof block.name === "string" && block.name ? block.name : "tool";
          const callId = typeof block.id === "string" && block.id ? block.id : null;
          const rawArgs = block.arguments ?? block.input ?? block.args ?? {};
          const checkpoint = (callId && byCall.get(callId)) || (entryId && byEntry.get(entryId)) || null;
          if (checkpoint) linkedIds.add(checkpoint.id);
          const summaryText = argsSummary(rawArgs);
          push(
            makeEvent(
              {
                ...base,
                id: `entry:${entryId || `assistant:${ts}`}:call:${callId || callIndex}`,
                kind: "tool_call",
                role: "assistant",
                title: toolTitle(toolName),
                summary: `${toolName}${summaryText ? ` · ${summaryText}` : ""}`,
                toolName,
                toolCallId: callId,
                checkpointId: checkpoint?.id || null,
              },
              {
                type: "toolCall",
                block,
                checkpoint: checkpoint || null,
              },
              nextOrder(),
            ),
          );
          callIndex += 1;
        }
        continue;
      }

      if (role === "toolResult") {
        const toolName = typeof message.toolName === "string" ? message.toolName : null;
        const toolCallId = typeof message.toolCallId === "string" ? message.toolCallId : null;
        const details = message.details && typeof message.details === "object" ? message.details : undefined;
        const isTodo = toolName === "todo" && Array.isArray(details?.items);
        const isPlan = toolName === "plan" && typeof details?.plan === "string";
        if (isPlan) {
          const planText = String(details.plan);
          const planTitle = typeof details.title === "string" && details.title.trim() ? details.title.trim() : "Plan";
          const stepCount = planText.split("\n").filter((line) => /^\s*(?:[-*]|\d+[.)])\s+/.test(line)).length;
          push(
            makeEvent(
              {
                ...base,
                id: `entry:${entryId || `toolResult:${ts}`}`,
                kind: "plan",
                role: "tool",
                title: "Plan",
                summary: `${planTitle} · ${stepCount} step${stepCount === 1 ? "" : "s"}`,
                toolName,
                toolCallId,
                status: "plan",
              },
              { type: "plan", message, details },
              nextOrder(),
            ),
          );
          continue;
        }
        if (isTodo) {
          const items = details.items as any[];
          const done = items.filter((item) => item?.status === "done").length;
          const current = items.find((item) => item?.status === "in_progress");
          const blocked = items.filter((item) => item?.status === "blocked").length;
          push(
            makeEvent(
              {
                ...base,
                id: `entry:${entryId || `toolResult:${ts}`}`,
                kind: "todo",
                role: "tool",
                title: "Todo",
                summary: `${done}/${items.length} done${current ? ` · ${String(current.title || current.id || "")}` : ""}${blocked ? ` · ${blocked} blocked` : ""}`,
                toolName,
                toolCallId,
                status: blocked ? "blocked" : current ? "in_progress" : "ok",
              },
              { type: "todo", message, items },
              nextOrder(),
            ),
          );
          continue;
        }
        const text = textFromContent(message.content);
        const summaryText = compactText(text || toolName || "Tool result", 260);
        push(
          makeEvent(
            {
              ...base,
              id: `entry:${entryId || `toolResult:${ts}`}`,
              kind: "tool_result",
              role: "tool",
              title: toolName ? `${toolTitle(toolName)} result` : "Tool result",
              summary: summaryText,
              toolName,
              toolCallId,
              status: message.isError ? "error" : "ok",
            },
            { type: "toolResult", message, details },
            nextOrder(),
          ),
        );
        continue;
      }

      if (role === "bashExecution") {
        const command = String(message.command || "");
        const output = String(message.output || "");
        const text = [command, output].filter(Boolean).join("\n");
        if (!text.trim()) continue;
        push(
          makeEvent(
            {
              ...base,
              id: `entry:${entryId || `bash:${ts}`}`,
              kind: "tool_call",
              role: "bash",
              title: "bash",
              summary: `bash · ${compactText(command, 220)}`,
              toolName: "bash",
              status: message.exitCode === 0 || message.exitCode == null ? "ok" : "error",
            },
            { type: "bash", message },
            nextOrder(),
          ),
        );
        continue;
      }

      if (role === "compactionSummary" || role === "branchSummary") {
        const text = String(message.summary || textFromContent(message.content) || "");
        if (!text.trim()) continue;
        push(
          makeEvent(
            {
              ...base,
              id: `entry:${entryId || `summary:${ts}`}`,
              kind: "compaction",
              role: "summary",
              title: role === "branchSummary" ? "Branch summary" : "Compaction",
              summary: compactText(text, 260),
            },
            { type: "summaryMessage", message },
            nextOrder(),
          ),
        );
      }
    }

    for (const checkpoint of relevantCheckpoints) {
      if (linkedIds.has(checkpoint.id)) continue;
      const ts = checkpoint.createdAt || 0;
      push(
        makeEvent(
          {
            sessionPath: target,
            entryId: checkpoint.entryId || null,
            parentId: null,
            ts,
            id: `checkpoint:${checkpoint.id}`,
            kind: "checkpoint",
            role: "checkpoint",
            title: "Checkpoint",
            summary: `${checkpoint.label} · ${checkpoint.fileCount} file${checkpoint.fileCount === 1 ? "" : "s"}${
              checkpoint.additions ? ` +${checkpoint.additions}` : ""
            }${checkpoint.deletions ? ` -${checkpoint.deletions}` : ""}${checkpoint.restoredFromLabel ? ` · before restoring ${checkpoint.restoredFromLabel}` : ""}`,
            toolName: checkpoint.toolName || null,
            toolCallId: checkpoint.toolCallId || null,
            checkpointId: checkpoint.id,
            status: "captured",
          },
          { type: "checkpoint", checkpoint },
          nextOrder(),
        ),
      );
    }

    built.sort((a, b) => a.summary.ts - b.summary.ts || a.order - b.order);
    for (const event of built) {
      event.summary = capEvent(event.summary);
    }
    return { events: built, recipes, linked: linkedIds.size, branchEntries: branch.length };
  }

  async timeline(options: FlightTimelineOptions): Promise<FlightTimelineResult> {
    const filter = normalizeFilter(options.filter);
    const limit = Math.max(1, Math.min(MAX_TIMELINE_LIMIT, Math.floor(Number(options.limit) || 50)));
    const offset = parseCursor(options.cursor);
    const { cache, built } = await this.loadBuilt(options.sessionPath);
    const events = built.events;
    const target = cache.path;
    const filtered = events.filter((item) => matchesFilter(item.summary, filter));
    const page = filtered.slice(offset, offset + limit);
    const next = offset + page.length < filtered.length ? `offset:${offset + page.length}` : null;
    return {
      sessionPath: target,
      sessionId: cache.sessionId,
      title: cache.title || cleanTitle(path.basename(target, ".jsonl"), 120),
      cwd: cache.cwd,
      leafId: cache.lastId,
      events: page.map((item) => item.summary),
      nextCursor: next,
      total: events.length,
      filteredTotal: filtered.length,
      filter,
      limit,
      checkpointsLinked: built.linked,
      branchEntries: built.branchEntries,
    };
  }

  async event(options: { sessionPath: string; eventId: string }): Promise<FlightEventDetailResult | null> {
    const eventId = String(options.eventId || "").trim();
    if (!eventId) return null;
    const { built } = await this.loadBuilt(options.sessionPath);
    const found = built.events.find((item) => item.summary.id === eventId);
    if (!found) return null;
    let detail = built.details.get(eventId);
    if (detail) {
      built.details.delete(eventId);
      built.details.set(eventId, detail);
    } else {
      detail = materializeDetail(built.recipes.get(eventId) || found.recipe);
      built.details.set(eventId, detail);
      while (built.details.size > MAX_DETAIL_CACHE_ENTRIES) {
        const oldest = built.details.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        built.details.delete(oldest);
      }
    }
    return { event: found.summary, detail };
  }
}

export function summarizeFlightEvent(event: FlightEventSummary): string {
  return `[${event.timestamp}] ${event.title}: ${event.summary}`;
}
