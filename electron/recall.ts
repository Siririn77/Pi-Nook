/**
 * Total Recall service — main-process owner of the worker, watcher and IPC
 * surface. Search queries run directly against the WAL SQLite database; file
 * indexing is coalesced in the worker thread.
 */
import { Worker } from "node:worker_threads";
import { existsSync, readdirSync, watch } from "node:fs";
import path from "node:path";
import {
  buildRecallExport,
  closeRecallDb,
  openRecallDb,
  recallDbPath,
  recallStats,
  searchRecallPage,
  type RecallProgress,
  type RecallSearchOptions,
  type RecallSearchPage,
  type RecallSearchResult,
  type RecallStats,
} from "./recall-indexer.ts";

interface RecallCheckpointSource {
  listCheckpoints: (options?: { cwd?: string; sessionId?: string }) => Promise<any[]>;
  findCheckpointIdsByToolCallIds?: (toolCallIds: string[]) => Promise<Map<string, string>>;
}

interface RecallServiceOptions {
  agentDir: string;
  sessionRoot: string;
  checkpoints?: RecallCheckpointSource;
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
        if (entry.isDirectory() && !entry.name.startsWith(".")) {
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
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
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
  private readonly checkpoints?: RecallCheckpointSource;
  private db: any = null;
  private worker: Worker | null = null;
  private stopWatch: (() => void) | null = null;
  private indexing = false;
  private lastProgress: RecallProgress | null = null;
  private stopped = false;
  private stopPromise: Promise<void> | null = null;

  constructor(options: RecallServiceOptions) {
    this.agentDir = options.agentDir;
    this.sessionRoot = options.sessionRoot;
    this.dbPath = recallDbPath(options.agentDir);
    this.onProgress = options.onProgress;
    this.log = options.log;
    this.checkpoints = options.checkpoints;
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

  private async checkpointMap(toolCallIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!this.checkpoints || !toolCallIds.length) return map;
    try {
      if (typeof this.checkpoints.findCheckpointIdsByToolCallIds === "function") {
        const found = await this.checkpoints.findCheckpointIdsByToolCallIds(toolCallIds);
        if (found) {
          for (const [toolCallId, checkpointId] of found) {
            if (toolCallId && checkpointId && !map.has(String(toolCallId))) {
              map.set(String(toolCallId), String(checkpointId));
            }
          }
        }
        return map;
      }
      const list = await this.checkpoints.listCheckpoints();
      for (const checkpoint of Array.isArray(list) ? list : []) {
        if (!checkpoint?.toolCallId || !checkpoint?.id) continue;
        const key = String(checkpoint.toolCallId);
        if (!map.has(key)) map.set(key, String(checkpoint.id));
      }
    } catch {}
    return map;
  }

  private async enrichResults(results: RecallSearchResult[]): Promise<RecallSearchResult[]> {
    if (!results.length) return results;
    const toolCallIds: string[] = [];
    const seen = new Set<string>();
    for (const result of results) {
      if (result.checkpointId || !result.toolCallId) continue;
      const id = String(result.toolCallId);
      if (!seen.has(id)) {
        seen.add(id);
        toolCallIds.push(id);
      }
    }
    if (!toolCallIds.length) return results;
    const map = await this.checkpointMap(toolCallIds);
    if (!map.size) return results;
    return results.map((result) => {
      if (result.checkpointId || !result.toolCallId) return result;
      const checkpointId = map.get(result.toolCallId);
      return checkpointId ? { ...result, checkpointId } : result;
    });
  }

  async searchPage(options: RecallSearchOptions): Promise<RecallSearchPage> {
    try {
      const page = searchRecallPage(this.ensureDb(), {
        query: String(options?.query || ""),
        workspace: options?.workspace || null,
        role: options?.role || null,
        tool: options?.tool || null,
        sessionPath: options?.sessionPath || null,
        from: options?.from || null,
        to: options?.to || null,
        kind: options?.kind || null,
        cursor: options?.cursor,
        limit: options?.limit,
      });
      return { ...page, results: await this.enrichResults(page.results) };
    } catch (error) {
      this.log?.(`recall search failed: ${error instanceof Error ? error.message : String(error)}`);
      return { results: [], nextCursor: null, total: 0 };
    }
  }

  async search(options: RecallSearchOptions): Promise<RecallSearchResult[]> {
    const page = await this.searchPage(options);
    return page.results;
  }

  async exportTrail(options: RecallSearchOptions & { format?: string }): Promise<{
    content: string;
    format: "json" | "md";
    extension: string;
    defaultName: string;
    count: number;
  }> {
    const format = options?.format === "json" ? "json" : "md";
    const page = await this.searchPage({ ...options, limit: Math.max(1, Math.min(500, Number(options?.limit) || 500)) });
    const filters: Record<string, unknown> = {};
    for (const key of ["workspace", "role", "tool", "sessionPath", "from", "to", "kind"] as const) {
      const value = options?.[key];
      if (value !== null && value !== undefined && String(value).trim() !== "") filters[key] = value;
    }
    const content = buildRecallExport(page.results, {
      format,
      query: String(options?.query || ""),
      filters,
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    return {
      content,
      format,
      extension: format === "json" ? "json" : "md",
      defaultName: `pi-nook-recall-${stamp}.${format === "json" ? "json" : "md"}`,
      count: page.results.length,
    };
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
      const worker = this.worker;
      this.worker = null;
      try {
        worker.postMessage({ type: "stop" });
      } catch {}
      try {
        this.stopPromise = worker.terminate().then(() => undefined, () => undefined);
      } catch {
        this.stopPromise = Promise.resolve();
      }
    }
    closeRecallDb(this.db);
    this.db = null;
  }

  /** Stop and wait for the indexing worker to exit (used before deleting a profile dir). */
  async stopAndWait(): Promise<void> {
    this.stop();
    if (!this.stopPromise) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.stopPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 2500);
          if (typeof timer.unref === "function") timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
