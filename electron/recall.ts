/**
 * Total Recall service — main-process owner of the worker, watcher and IPC
 * surface. Search queries run directly against the WAL SQLite database; file
 * indexing is coalesced in the worker thread.
 */
import { Worker } from "node:worker_threads";
import { existsSync, readdirSync, watch } from "node:fs";
import path from "node:path";
import {
  closeRecallDb,
  openRecallDb,
  recallDbPath,
  recallStats,
  searchRecall,
  type RecallProgress,
  type RecallSearchResult,
  type RecallStats,
} from "./recall-indexer.ts";

export interface RecallSearchOptions {
  query: string;
  workspace?: string | null;
  role?: string | null;
  limit?: number;
}

interface RecallServiceOptions {
  agentDir: string;
  sessionRoot: string;
  onProgress?: (progress: RecallProgress & { indexing?: boolean }) => void;
  log?: (message: string) => void;
}

function watchSessionRoot(root: string, onChange: () => void): () => void {
  const watchers: any[] = [];
  let timer: NodeJS.Timeout | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, 650);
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
  const watchedDirs = new Set<string>();
  if (existsSync(root)) {
    watchDir(root);
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== "swarm") {
          const dir = path.join(root, entry.name);
          watchedDirs.add(dir);
          watchDir(dir);
        }
      }
    } catch {}
  }
  const poll = setInterval(() => {
    if (!existsSync(root)) return;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === "swarm") continue;
        const dir = path.join(root, entry.name);
        if (watchedDirs.has(dir)) continue;
        watchedDirs.add(dir);
        watchDir(dir);
        schedule();
      }
    } catch {}
  }, 4000);
  return () => {
    if (timer) clearTimeout(timer);
    clearInterval(poll);
    for (const watcher of watchers) {
      try {
        watcher.close();
      } catch {}
    }
  };
}

export class RecallService {
  private readonly agentDir: string;
  private readonly sessionRoot: string;
  private readonly dbPath: string;
  private readonly onProgress?: (progress: RecallProgress & { indexing?: boolean }) => void;
  private readonly log?: (message: string) => void;
  private db: any = null;
  private worker: Worker | null = null;
  private stopWatch: (() => void) | null = null;
  private indexing = false;
  private lastProgress: RecallProgress | null = null;
  private stopped = false;

  constructor(options: RecallServiceOptions) {
    this.agentDir = options.agentDir;
    this.sessionRoot = options.sessionRoot;
    this.dbPath = recallDbPath(options.agentDir);
    this.onProgress = options.onProgress;
    this.log = options.log;
  }

  private ensureDb(): any {
    if (!this.db) this.db = openRecallDb(this.dbPath);
    return this.db;
  }

  private emitProgress(progress: RecallProgress): void {
    this.lastProgress = progress;
    if (progress.phase === "done" || progress.phase === "error") {
      this.indexing = false;
    } else {
      this.indexing = true;
    }
    try {
      this.onProgress?.({ ...progress, indexing: this.indexing });
    } catch {}
  }

  private startWorker(): void {
    if (this.worker || this.stopped) return;
    try {
      const workerUrl = new URL("./recall-worker.mjs", import.meta.url);
      this.worker = new Worker(workerUrl, {
        workerData: { agentDir: this.agentDir, sessionRoot: this.sessionRoot, dbPath: this.dbPath },
      });
      this.worker.on("message", (message: any) => {
        if (!message || typeof message !== "object") return;
        if (message.type === "progress") {
          const { type, reason, full, ...progress } = message;
          this.emitProgress(progress as RecallProgress);
        } else if (message.type === "done") {
          this.indexing = false;
          const stats = message.stats as RecallStats;
          this.emitProgress({
            phase: "done",
            current: stats?.sessions || 0,
            total: stats?.sessions || 0,
            sessions: stats?.sessions || 0,
            messages: stats?.messages || 0,
          });
        } else if (message.type === "error") {
          this.indexing = false;
          this.emitProgress({
            phase: "error",
            current: 0,
            total: 0,
            sessions: 0,
            messages: 0,
            error: message.error,
          });
          this.log?.(`recall worker error: ${message.error}`);
        }
      });
      this.worker.on("error", (error) => {
        this.indexing = false;
        this.log?.(`recall worker failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      this.worker.on("exit", () => {
        this.worker = null;
      });
      this.worker.unref?.();
    } catch (error) {
      this.log?.(`recall worker could not start: ${error instanceof Error ? error.message : String(error)}`);
      this.worker = null;
    }
  }

  private scan(reason = "watch"): void {
    if (this.stopped) return;
    this.indexing = true;
    try {
      this.worker?.postMessage({ type: "scan", reason });
    } catch {}
  }

  start(): void {
    if (this.stopped) return;
    // Open the DB in main before starting the worker so search works immediately.
    this.indexing = true;
    this.ensureDb();
    this.startWorker();
    try {
      this.stopWatch = watchSessionRoot(this.sessionRoot, () => this.scan("watch"));
    } catch {
      this.stopWatch = null;
    }
  }

  search(options: RecallSearchOptions): RecallSearchResult[] {
    try {
      return searchRecall(this.ensureDb(), {
        query: String(options?.query || ""),
        workspace: options?.workspace || null,
        role: options?.role || null,
        limit: options?.limit,
      });
    } catch (error) {
      this.log?.(`recall search failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  stats(): RecallStats & { indexing: boolean; progress: RecallProgress | null } {
    const base = recallStats(this.ensureDb(), this.dbPath);
    return { ...base, indexing: this.indexing, progress: this.lastProgress };
  }

  reindex(): { started: boolean } {
    if (this.stopped) return { started: false };
    this.indexing = true;
    if (!this.worker) this.startWorker();
    try {
      this.worker?.postMessage({ type: "reindex", reason: "manual" });
      return { started: true };
    } catch {
      return { started: false };
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.stopWatch) {
      try {
        this.stopWatch();
      } catch {}
      this.stopWatch = null;
    }
    if (this.worker) {
      try {
        this.worker.postMessage({ type: "stop" });
      } catch {}
      try {
        void this.worker.terminate();
      } catch {}
      this.worker = null;
    }
    closeRecallDb(this.db);
    this.db = null;
  }
}
