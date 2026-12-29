import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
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

interface CacheEntry {
  mtimeMs: number;
  size: number;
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

function parseSessionFile(filePath: string, stat: ReturnType<typeof statSync>): SessionInfo {
  const fallbackTitle = path.basename(filePath, ".jsonl");
  let id = fallbackTitle;
  let cwd = "";
  let createdAt = stat.birthtime.toISOString();
  let name: string | null = null;
  let firstUserText = "";
  let preview = "";
  let messageCount = 0;
  let parentSession: string | undefined;

  try {
    const raw = readFileSync(filePath, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let entry: any;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      if (entry.type === "session") {
        if (typeof entry.id === "string") id = entry.id;
        if (typeof entry.cwd === "string") cwd = entry.cwd;
        if (typeof entry.timestamp === "string") createdAt = entry.timestamp;
        if (typeof entry.parentSession === "string") parentSession = entry.parentSession;
      } else if (entry.type === "session_info") {
        if (typeof entry.name === "string" && entry.name.trim()) name = entry.name.trim();
      } else if (entry.type === "message") {
        const message = entry.message;
        if (!message || message.role === "system") continue;
        messageCount += 1;
        if (!firstUserText && message.role === "user") {
          firstUserText = contentToText(message.content);
          preview = cleanText(firstUserText, 180);
        }
      }
    }
  } catch {
    // keep fallback metadata for unreadable/partially written files
  }

  const title = name || cleanText(firstUserText, 72) || `New chat · ${path.basename(cwd || "session")}`;
  return {
    path: filePath,
    id,
    name,
    title,
    cwd: cwd || "",
    createdAt,
    updatedAt: stat.mtime.toISOString(),
    messageCount,
    preview,
    size: Number(stat.size),
    parentSession,
  };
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
      const info = parseSessionFile(filePath, stat);
      cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, info });
      results.push(info);
    } catch {
      // ignore files disappearing during list
    }
  };

  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const full = path.join(root, entry.name);
      if (entry.isDirectory()) {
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
        if (entry.isDirectory()) watchDir(path.join(root, entry.name));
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
        if (entry.isDirectory()) watchedDirs.add(path.join(root, entry.name));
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
          if (entry.isDirectory()) {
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
