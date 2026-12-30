import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, watch, type FSWatcher } from "node:fs";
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
  size: number;
  offset: number;
  tail: string;
  state: ParseState;
  info: SessionInfo;
}

const cache = new Map<string, CacheEntry>();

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
  const fd = openSync(filePath, "r");
  try {
    readSync(fd, buffer, 0, length, start);
  } finally {
    closeSync(fd);
  }
  return buffer;
}

function parseFull(filePath: string, stat: ReturnType<typeof statSync>): CacheEntry {
  const state = createState(filePath, stat);
  let text = "";
  try {
    text = readFileSync(filePath, "utf8");
  } catch {
    // keep fallback metadata for unreadable/partially written files
  }
  const parts = text.split("\n");
  const tail = parts.pop() ?? "";
  for (const line of parts) applyLine(state, line);
  const offset = Buffer.byteLength(text, "utf8");
  const info = finalizeInfo(filePath, stat, state);
  return { mtimeMs: Number(stat.mtimeMs), size: Number(stat.size), offset, tail, state, info };
}

function parseIncremental(filePath: string, stat: ReturnType<typeof statSync>, cached: CacheEntry): CacheEntry {
  const size = Number(stat.size);
  const mtimeMs = Number(stat.mtimeMs);
  if (size < cached.offset) {
    return parseFull(filePath, stat);
  }
  if (size === cached.offset) {
    cached.mtimeMs = mtimeMs;
    cached.info = { ...cached.info, updatedAt: stat.mtime.toISOString(), size };
    return cached;
  }
  let chunk = "";
  try {
    chunk = readRange(filePath, cached.offset, size).toString("utf8");
  } catch {
    return cached;
  }
  const text = `${cached.tail}${chunk}`;
  const parts = text.split("\n");
  const tail = parts.pop() ?? "";
  for (const line of parts) applyLine(cached.state, line);
  cached.offset = size;
  cached.tail = tail;
  cached.mtimeMs = mtimeMs;
  cached.size = size;
  cached.info = finalizeInfo(filePath, stat, cached.state);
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
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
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
