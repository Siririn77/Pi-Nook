import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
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

interface CacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  offset: number;
  tailBytes: Buffer;
  prefixSample: Buffer;
  tailSample: Buffer;
  state: ParseState;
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

function applyLine(state: ParseState, line: string): void {
  if (!line.trim()) return;
  let entry: any;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  if (!entry || typeof entry !== "object") return;
  if (entry.type === "session") {
    if (typeof entry.id === "string") state.id = entry.id;
    if (typeof entry.cwd === "string") state.cwd = entry.cwd;
    if (typeof entry.timestamp === "string") state.createdAt = entry.timestamp;
    if (typeof entry.parentSession === "string") state.parentSession = entry.parentSession;
  } else if (entry.type === "session_info") {
    if (typeof entry.name === "string" && entry.name.trim()) state.name = entry.name.trim();
  } else if (entry.type === "message") {
    const message = entry.message;
    if (!message || message.role === "system") return;
    state.messageCount += 1;
    if (!state.firstUserText && message.role === "user") {
      state.firstUserText = contentToText(message.content);
      state.preview = cleanText(state.firstUserText, 180);
    }
  }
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
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] !== 0x0a) continue;
    onLine(buffer.subarray(start, i));
    start = i + 1;
  }
  return buffer.subarray(start);
}

function applyBufferLine(state: ParseState, line: Buffer): void {
  const text = line.toString("utf8");
  if (text.trim()) applyLine(state, text);
}

function isCompleteJsonLine(line: Buffer): boolean {
  if (line.length === 0) return true;
  const text = line.toString("utf8");
  if (!text.trim()) return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function parseFull(filePath: string, stat: ReturnType<typeof statSync>): CacheEntry {
  const state = createState(filePath, stat);
  let buffer = Buffer.alloc(0);
  try {
    buffer = readFileSync(filePath);
  } catch {
    // keep fallback metadata for unreadable/partially written files
  }
  const trailing = forEachCompleteLine(buffer, (line) => applyBufferLine(state, line));
  let tailBytes = Buffer.from(trailing);
  if (tailBytes.length > 0 && isCompleteJsonLine(tailBytes)) {
    applyBufferLine(state, tailBytes);
    tailBytes = Buffer.alloc(0);
  }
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
  const trailing = forEachCompleteLine(combined, (line) => applyBufferLine(cached.state, line));
  let tailBytes = Buffer.from(trailing);
  if (tailBytes.length > 0 && isCompleteJsonLine(tailBytes)) {
    applyBufferLine(cached.state, tailBytes);
    tailBytes = Buffer.alloc(0);
  }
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
      const cached = cache.get(filePath);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.ctimeMs === stat.ctimeMs && cached.size === stat.size) {
        results.push(cached.info);
        return;
      }
      const entry = cached ? parseIncremental(filePath, stat, cached) : parseFull(filePath, stat);
      cache.set(filePath, entry);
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
 * multi-megabyte get_entries payload over RPC. Reading and parsing the active
 * file locally takes tens of milliseconds even for large sessions.
 */
export function getSessionBranchState(agentDir: string, sessionPath: string): SessionBranchState | null {
  try {
    const root = path.resolve(getSessionRoot(agentDir));
    const target = path.resolve(String(sessionPath || ""));
    if (!target.endsWith(".jsonl") || !(target === root || target.startsWith(`${root}${path.sep}`))) return null;
    if (!existsSync(target)) return null;
    const raw = readFileSync(target, "utf8");
    const entries = new Map<string, any>();
    let lastId: string | null = null;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let entry: any;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry && typeof entry === "object" && typeof entry.id === "string") {
        entries.set(entry.id, entry);
        lastId = entry.id;
      }
    }
    if (!lastId) return null;
    const branch: any[] = [];
    const guard = new Set<string>();
    let current = entries.get(lastId);
    while (current && typeof current.id === "string" && !guard.has(current.id)) {
      guard.add(current.id);
      branch.push(current);
      current = current.parentId ? entries.get(current.parentId) : null;
    }
    branch.reverse();

    let plan: SessionBranchState["plan"] = { active: false, mode: "build", plan: "", title: "", updatedAt: null };
    let todo: any[] = [];
    let swarmActive = false;
    for (const entry of branch) {
      if (entry.type === "custom" && entry.customType === "plan-mode" && entry.data && typeof entry.data === "object") {
        const rawMode = entry.data.mode;
        const mode = rawMode === "ask" || rawMode === "plan" || rawMode === "build" ? rawMode : entry.data.active ? "plan" : "build";
        plan = {
          active: mode === "plan",
          mode,
          plan: typeof entry.data.plan === "string" ? entry.data.plan : plan.plan,
          title: typeof entry.data.title === "string" ? entry.data.title : plan.title,
          updatedAt: typeof entry.data.updatedAt === "number" ? entry.data.updatedAt : plan.updatedAt,
        };
      } else if (entry.type === "custom" && entry.customType === "swarm-mode" && entry.data && typeof entry.data === "object") {
        swarmActive = Boolean(entry.data.active);
      } else if (entry.type === "message" && entry.message?.role === "toolResult") {
        const details = entry.message.details;
        if (entry.message.toolName === "todo" && Array.isArray(details?.items)) {
          todo = details.items;
        }
        if (entry.message.toolName === "plan" && typeof details?.plan === "string") {
          plan = {
            active: plan.active,
            mode: plan.mode,
            plan: details.plan,
            title: typeof details.title === "string" ? details.title : plan.title,
            updatedAt: typeof details.updatedAt === "number" ? details.updatedAt : plan.updatedAt,
          };
        }
      }
    }
    return { plan, todo, swarmActive };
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
  let raw = "";
  try {
    raw = readFileSync(realFile, "utf8");
  } catch {
    throw new Error("Session file is not readable");
  }
  let parentId: string | null = null;
  const lines = raw.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === "object" && typeof entry.id === "string" && entry.id) {
        parentId = entry.id;
      }
    } catch {
      // ignore malformed trailing line and keep looking for the leaf id
    }
    if (parentId) break;
  }
  const entry = {
    type: "session_info",
    id: randomUUID(),
    parentId,
    timestamp: new Date().toISOString(),
    name: trimmed,
  };
  const prefix = raw.length > 0 && !raw.endsWith("\n") ? "\n" : "";
  appendFileSync(realFile, `${prefix}${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
  const updatedStat = statSync(realFile);
  const parsed = parseFull(realFile, updatedStat);
  cache.set(realFile, parsed);
  cache.delete(candidate);
  return parsed.info;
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
