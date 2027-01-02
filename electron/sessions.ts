import { accessSync, appendFileSync, closeSync, constants as fsConstants, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { shell } from "electron";
import { resolveSessionRoot } from "./pi-binary.ts";

export interface SessionInfo {
  path: string;
  id: string;
  name: string | null;
  title: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  preview: string;
  size: number;
  parentSession?: string;
}

export interface SessionBranchState {
  plan: { active: boolean; mode: "ask" | "plan" | "build"; plan: string; title: string; updatedAt: number | null };
  todo: any[];
  swarmActive: boolean;
}

interface ParseState {
  id: string;
  cwd: string;
  createdAt: string;
  name: string | null;
  firstUserText: string;
  preview: string;
  messageCount: number;
  parentSession?: string;
}

interface PlanModeEffect {
  mode: "ask" | "plan" | "build";
  plan?: string;
  title?: string;
  updatedAt?: number;
}

interface PlanToolEffect {
  plan: string;
  title?: string;
  updatedAt?: number;
}

interface BranchNode {
  parentId: string | null;
  planMode?: PlanModeEffect;
  swarmMode?: boolean;
  todoItems?: any[];
  planTool?: PlanToolEffect;
}

interface BranchState {
  byId: Map<string, BranchNode>;
  lastId: string | null;
  lastNonEmptyId: string | null;
}

interface CacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  offset: number;
  tailBytes: Buffer;
  prefixSample: Buffer;
  tailSample: Buffer;
  state: ParseState;
  branch: BranchState;
  info: SessionInfo;
}

const cache = new Map<string, CacheEntry>();
const SAMPLE_BYTES = 64;

function cleanText(value: string, max = 90): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block: any) => {
        if (block?.type === "text" && typeof block.text === "string") return block.text;
        if (block?.type === "image") return "[image]";
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function createState(filePath: string, stat: ReturnType<typeof statSync>): ParseState {
  return {
    id: path.basename(filePath, ".jsonl"),
    cwd: "",
    createdAt: stat.birthtime.toISOString(),
    name: null,
    firstUserText: "",
    preview: "",
    messageCount: 0,
  };
}

function createBranchState(): BranchState {
  return { byId: new Map(), lastId: null, lastNonEmptyId: null };
}

function ingestEntry(state: ParseState, branch: BranchState, entry: any): void {
  if (entry.type === "session") {
    if (typeof entry.id === "string") state.id = entry.id;
    if (typeof entry.cwd === "string") state.cwd = entry.cwd;
    if (typeof entry.timestamp === "string") state.createdAt = entry.timestamp;
    if (typeof entry.parentSession === "string") state.parentSession = entry.parentSession;
  } else if (entry.type === "session_info") {
    if (typeof entry.name === "string" && entry.name.trim()) state.name = entry.name.trim();
  } else if (entry.type === "message") {
    const message = entry.message;
    if (message && message.role !== "system") {
      state.messageCount += 1;
      if (!state.firstUserText && message.role === "user") {
        state.firstUserText = contentToText(message.content);
        state.preview = cleanText(state.firstUserText, 180);
      }
    }
  }
  if (typeof entry.id !== "string") return;
  const id = entry.id;
  const parentId = typeof entry.parentId === "string" && entry.parentId ? entry.parentId : null;
  const node: BranchNode = { parentId };
  if (entry.type === "custom" && entry.customType === "plan-mode" && entry.data && typeof entry.data === "object") {
    const data = entry.data;
    const rawMode = data.mode;
    const mode = rawMode === "ask" || rawMode === "plan" || rawMode === "build" ? rawMode : data.active ? "plan" : "build";
    const effect: PlanModeEffect = { mode };
    if (typeof data.plan === "string") effect.plan = data.plan;
    if (typeof data.title === "string") effect.title = data.title;
    if (typeof data.updatedAt === "number") effect.updatedAt = data.updatedAt;
    node.planMode = effect;
  } else if (entry.type === "custom" && entry.customType === "swarm-mode" && entry.data && typeof entry.data === "object") {
    node.swarmMode = Boolean(entry.data.active);
  } else if (entry.type === "message" && entry.message?.role === "toolResult") {
    const details = entry.message.details;
    if (entry.message.toolName === "todo" && Array.isArray(details?.items)) {
      node.todoItems = details.items;
    }
    if (entry.message.toolName === "plan" && typeof details?.plan === "string") {
      const effect: PlanToolEffect = { plan: details.plan };
      if (typeof details.title === "string") effect.title = details.title;
      if (typeof details.updatedAt === "number") effect.updatedAt = details.updatedAt;
      node.planTool = effect;
    }
  }
  branch.byId.set(id, node);
  branch.lastId = id;
  if (id) branch.lastNonEmptyId = id;
}

function finalizeInfo(filePath: string, stat: ReturnType<typeof statSync>, state: ParseState): SessionInfo {
  const title = state.name || cleanText(state.firstUserText, 72) || `New chat · ${path.basename(state.cwd || "session")}`;
  return {
    path: filePath,
    id: state.id,
    name: state.name,
    title,
    cwd: state.cwd || "",
    createdAt: state.createdAt,
    updatedAt: stat.mtime.toISOString(),
    messageCount: state.messageCount,
    preview: state.preview,
    size: Number(stat.size),
    parentSession: state.parentSession,
  };
}

function readRange(filePath: string, start: number, end: number): Buffer {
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
  } finally {
    closeSync(fd);
  }
  return buffer;
}

function forEachCompleteLine(buffer: Buffer, onLine: (line: Buffer) => void): Buffer {
  let start = 0;
  let index = buffer.indexOf(0x0a, start);
  while (index >= 0) {
    if (index > start) onLine(buffer.subarray(start, index));
    start = index + 1;
    index = buffer.indexOf(0x0a, start);
  }
  return buffer.subarray(start);
}

function applyBufferLine(state: ParseState, branch: BranchState, line: Buffer): void {
  if (line.length === 0) return;
  const text = line.toString("utf8");
  if (!text.trim()) return;
  let entry: any;
  try {
    entry = JSON.parse(text);
  } catch {
    return;
  }
  if (entry && typeof entry === "object") ingestEntry(state, branch, entry);
}

/**
 * Ingest a trailing line without newline when it is complete JSON.
 * Returns true when the tail is fully consumed (including blank/whitespace).
 */
function applyCompleteTail(state: ParseState, branch: BranchState, trailing: Buffer): boolean {
  if (trailing.length === 0) return true;
  const text = trailing.toString("utf8");
  if (!text.trim()) return true;
  let entry: any;
  try {
    entry = JSON.parse(text);
  } catch {
    return false;
  }
  if (entry && typeof entry === "object") ingestEntry(state, branch, entry);
  return true;
}

function parseFull(filePath: string, stat: ReturnType<typeof statSync>): CacheEntry {
  const state = createState(filePath, stat);
  const branch = createBranchState();
  let buffer = Buffer.alloc(0);
  try {
    buffer = readFileSync(filePath);
  } catch {
    // keep fallback metadata for unreadable/partially written files
  }
  const trailing = forEachCompleteLine(buffer, (line) => applyBufferLine(state, branch, line));
  let tailBytes = trailing.length > 0 && !applyCompleteTail(state, branch, trailing) ? Buffer.from(trailing) : Buffer.alloc(0);
  const offset = buffer.length;
  const info = finalizeInfo(filePath, stat, state);
  const sampleLength = Math.min(SAMPLE_BYTES, buffer.length);
  const prefixSample = sampleLength > 0 ? Buffer.from(buffer.subarray(0, sampleLength)) : Buffer.alloc(0);
  const tailStart = Math.max(0, offset - sampleLength);
  const tailSample = sampleLength > 0 ? Buffer.from(buffer.subarray(tailStart, offset)) : Buffer.alloc(0);
  return {
    mtimeMs: Number(stat.mtimeMs),
    ctimeMs: Number(stat.ctimeMs),
    size: Number(stat.size),
    offset,
    tailBytes,
    prefixSample,
    tailSample,
    state,
    branch,
    info,
  };
}

function matchesCachedRegion(filePath: string, cached: CacheEntry): boolean {
  try {
    if (cached.prefixSample.length > 0) {
      const current = readRange(filePath, 0, cached.prefixSample.length);
      if (!current.equals(cached.prefixSample)) return false;
    }
    if (cached.tailBytes.length > 0) {
      const start = cached.offset - cached.tailBytes.length;
      if (start < 0) return false;
      const currentTail = readRange(filePath, start, cached.offset);
      if (!currentTail.equals(cached.tailBytes)) return false;
    }
    if (cached.tailSample.length > 0) {
      const start = cached.offset - cached.tailSample.length;
      if (start < 0) return false;
      const current = readRange(filePath, start, cached.offset);
      if (!current.equals(cached.tailSample)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function parseIncremental(filePath: string, stat: ReturnType<typeof statSync>, cached: CacheEntry): CacheEntry {
  const size = Number(stat.size);
  const mtimeMs = Number(stat.mtimeMs);
  const ctimeMs = Number(stat.ctimeMs);
  const stampChanged = mtimeMs !== cached.mtimeMs || ctimeMs !== cached.ctimeMs;
  if (size < cached.offset) {
    return parseFull(filePath, stat);
  }
  if (size === cached.offset) {
    if (stampChanged) return parseFull(filePath, stat);
    cached.mtimeMs = mtimeMs;
    cached.ctimeMs = ctimeMs;
    cached.info = { ...cached.info, updatedAt: stat.mtime.toISOString(), size };
    return cached;
  }
  // A same/smaller-size rewrite or a truncate+regrow past the old offset can
  // still arrive with size > offset; compare prefix/tail samples before
  // trusting the cached parse state.
  if (stampChanged && !matchesCachedRegion(filePath, cached)) {
    return parseFull(filePath, stat);
  }
  let chunk: Buffer;
  try {
    chunk = readRange(filePath, cached.offset, size);
  } catch {
    return cached;
  }
  const combined = cached.tailBytes.length > 0 ? Buffer.concat([cached.tailBytes, chunk]) : chunk;
  const trailing = forEachCompleteLine(combined, (line) => applyBufferLine(cached.state, cached.branch, line));
  let tailBytes = trailing.length > 0 && !applyCompleteTail(cached.state, cached.branch, trailing) ? Buffer.from(trailing) : Buffer.alloc(0);
  cached.offset = size;
  cached.tailBytes = tailBytes;
  cached.mtimeMs = mtimeMs;
  cached.ctimeMs = ctimeMs;
  cached.size = size;
  cached.info = finalizeInfo(filePath, stat, cached.state);
  try {
    const sampleLength = Math.min(SAMPLE_BYTES, size);
    cached.tailSample = sampleLength > 0 ? readRange(filePath, size - sampleLength, size) : Buffer.alloc(0);
    if (cached.prefixSample.length === 0 && sampleLength > 0) {
      cached.prefixSample = readRange(filePath, 0, sampleLength);
    }
  } catch {
    // samples are only an invalidation heuristic
  }
  return cached;
}

function loadCacheEntry(filePath: string, stat: ReturnType<typeof statSync>): CacheEntry {
  const cached = cache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.ctimeMs === stat.ctimeMs && cached.size === stat.size) {
    return cached;
  }
  const entry = cached ? parseIncremental(filePath, stat, cached) : parseFull(filePath, stat);
  cache.set(filePath, entry);
  return entry;
}

export function getSessionRoot(agentDir: string): string {
  return resolveSessionRoot(agentDir);
}

export function listSessions(agentDir: string): SessionInfo[] {
  const root = getSessionRoot(agentDir);
  if (!existsSync(root)) return [];
  const seen = new Set<string>();
  const results: SessionInfo[] = [];

  const considerFile = (filePath: string) => {
    if (!filePath.endsWith(".jsonl")) return;
    try {
      const stat = statSync(filePath);
      if (!stat.isFile()) return;
      seen.add(filePath);
      const entry = loadCacheEntry(filePath, stat);
      results.push(entry.info);
    } catch {
      // ignore files disappearing during list
    }
  };

  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const full = path.join(root, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "swarm") continue; // subagent sessions live here, not in the sidebar
        try {
          for (const file of readdirSync(full, { withFileTypes: true })) {
            if (file.isFile()) considerFile(path.join(full, file.name));
          }
        } catch {
          // ignore unreadable workspace dir
        }
      } else if (entry.isFile()) {
        considerFile(full);
      }
    }
  } catch {
    return [];
  }

  for (const key of cache.keys()) {
    if (!seen.has(key)) cache.delete(key);
  }
  return results.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/**
 * Reconstruct plan/todo state from the session JSONL branch without sending a
 * multi-megabyte get_entries payload over RPC. Branch nodes are maintained by
 * the incremental cache during listSessions, so opening a session reuses
 * already-parsed state instead of re-reading the whole file.
 */
function cloneJsonValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneJsonValue(item)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      Object.defineProperty(out, key, { value: cloneJsonValue(item), enumerable: true, configurable: true, writable: true });
    }
    return out as T;
  }
  return value;
}

function buildBranchState(branch: BranchState): SessionBranchState | null {
  if (!branch.lastId) return null;
  const nodes: BranchNode[] = [];
  const guard = new Set<string>();
  let currentId: string | null = branch.lastId;
  let current = branch.byId.get(currentId);
  while (current && currentId !== null && !guard.has(currentId)) {
    guard.add(currentId);
    nodes.push(current);
    currentId = current.parentId;
    current = currentId ? branch.byId.get(currentId) : undefined;
  }
  let plan: SessionBranchState["plan"] = { active: false, mode: "build", plan: "", title: "", updatedAt: null };
  let todo: any[] = [];
  let swarmActive = false;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index];
    if (node.planMode) {
      const effect = node.planMode;
      plan = {
        active: effect.mode === "plan",
        mode: effect.mode,
        plan: effect.plan !== undefined ? effect.plan : plan.plan,
        title: effect.title !== undefined ? effect.title : plan.title,
        updatedAt: effect.updatedAt !== undefined ? effect.updatedAt : plan.updatedAt,
      };
    } else if (node.swarmMode !== undefined) {
      swarmActive = node.swarmMode;
    } else if (node.todoItems !== undefined) {
      todo = node.todoItems;
    } else if (node.planTool) {
      const effect = node.planTool;
      plan = {
        active: plan.active,
        mode: plan.mode,
        plan: effect.plan,
        title: effect.title !== undefined ? effect.title : plan.title,
        updatedAt: effect.updatedAt !== undefined ? effect.updatedAt : plan.updatedAt,
      };
    }
  }
  return { plan, todo: cloneJsonValue(todo), swarmActive };
}

export function getSessionBranchState(agentDir: string, sessionPath: string): SessionBranchState | null {
  try {
    const root = path.resolve(getSessionRoot(agentDir));
    const target = path.resolve(String(sessionPath || ""));
    if (!target.endsWith(".jsonl") || !(target === root || target.startsWith(`${root}${path.sep}`))) return null;
    if (!existsSync(target)) return null;
    const stat = statSync(target);
    if (!stat.isFile()) return null;
    const entry = loadCacheEntry(target, stat);
    return buildBranchState(entry.branch);
  } catch {
    return null;
  }
}

export async function deleteSession(agentDir: string, sessionPath: string): Promise<void> {
  const root = path.resolve(getSessionRoot(agentDir));
  const target = path.resolve(sessionPath);
  if (!target.endsWith(".jsonl") || !(target === root || target.startsWith(`${root}${path.sep}`))) {
    throw new Error("Refusing to delete a file outside the session directory");
  }
  if (!existsSync(target)) throw new Error("Session file not found");
  try {
    await shell.trashItem(target);
  } catch {
    const { unlinkSync } = await import("node:fs");
    unlinkSync(target);
  }
  cache.delete(target);
}

export function renameSession(agentDir: string, sessionPath: string, name: string): SessionInfo {
  const trimmed = String(name ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!trimmed) throw new Error("Session name cannot be empty");
  const root = getSessionRoot(agentDir);
  if (!existsSync(root)) throw new Error("Session directory not found");
  const realRoot = realpathSync(path.resolve(root));
  const candidate = path.resolve(String(sessionPath || ""));
  if (!existsSync(candidate)) throw new Error("Session file not found");
  const realFile = realpathSync(candidate);
  if (path.extname(realFile) !== ".jsonl") throw new Error("Not a session file");
  if (realFile !== realRoot && !realFile.startsWith(`${realRoot}${path.sep}`)) {
    throw new Error("Refusing to rename a file outside the session directory");
  }
  const stat = statSync(realFile);
  if (!stat.isFile()) throw new Error("Not a session file");
  try {
    accessSync(realFile, fsConstants.R_OK);
  } catch {
    throw new Error("Session file is not readable");
  }
  const before = loadCacheEntry(realFile, stat);
  const parentId = before.branch.lastNonEmptyId;
  const entry = {
    type: "session_info",
    id: randomUUID(),
    parentId,
    timestamp: new Date().toISOString(),
    name: trimmed,
  };
  let prefix = "";
  if (stat.size > 0) {
    try {
      const lastByte = readRange(realFile, stat.size - 1, stat.size);
      if (lastByte.length !== 1 || lastByte[0] !== 0x0a) prefix = "\n";
    } catch {
      prefix = "\n";
    }
  }
  appendFileSync(realFile, `${prefix}${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
  const updatedStat = statSync(realFile);
  const updated = parseIncremental(realFile, updatedStat, before);
  cache.delete(candidate);
  cache.set(realFile, updated);
  return { ...updated.info, path: realFile };
}

export function watchSessions(agentDir: string, onChange: () => void): () => void {
  const root = getSessionRoot(agentDir);
  const watchers: FSWatcher[] = [];
  let timer: NodeJS.Timeout | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, 250);
  };

  const watchDir = (dir: string) => {
    try {
      const watcher = watch(dir, { persistent: false }, schedule);
      watcher.on("error", () => undefined);
      watchers.push(watcher);
    } catch {
      // directory might not exist yet
    }
  };

  if (existsSync(root)) {
    watchDir(root);
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== "swarm") watchDir(path.join(root, entry.name));
      }
    } catch {
      // ignore
    }
  }

  // Track subdirectories we've already attached watchers to.
  const watchedDirs = new Set<string>();
  if (existsSync(root)) {
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== "swarm") watchedDirs.add(path.join(root, entry.name));
      }
    } catch {
      // ignore
    }
  }

  // Polling fallback catches newly created workspace directories while watching is coarse.
  const poll = setInterval(() => {
    if (existsSync(root)) {
      try {
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name !== "swarm") {
            const dir = path.join(root, entry.name);
            if (!watchedDirs.has(dir)) {
              watchedDirs.add(dir);
              watchDir(dir);
              schedule();
            }
          }
        }
      } catch {
        // ignore
      }
    }
  }, 4000);

  return () => {
    if (timer) clearTimeout(timer);
    clearInterval(poll);
    for (const watcher of watchers) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
  };
}
