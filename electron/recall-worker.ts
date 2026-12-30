/**
 * Recall indexer worker. Keeps initial scans and large session files off the
 * Electron main thread; search stays a fast SQLite query in main.
 */
import { parentPort, workerData } from "node:worker_threads";
import { openRecallDb, scanRecall, recallStats, closeRecallDb, recallDbPath } from "./recall-indexer.ts";

const config = (workerData || {}) as { agentDir?: string; sessionRoot?: string; dbPath?: string };
const agentDir = String(config.agentDir || "");
const sessionRoot = String(config.sessionRoot || "");
const dbPath = String(config.dbPath || (agentDir ? recallDbPath(agentDir) : ""));

let db: any = null;
let scanning = false;
let queued: { full: boolean; reason: string } | null = null;
let stopping = false;

function post(message: any): void {
  try {
    parentPort?.postMessage(message);
  } catch {}
}

function ensureDb(): any {
  if (!db) db = openRecallDb(dbPath);
  return db;
}

function runScan(full: boolean, reason: string): void {
  if (stopping) return;
  if (scanning) {
    queued = { full: Boolean(queued?.full || full), reason };
    return;
  }
  scanning = true;
  try {
    const database = ensureDb();
    post({ type: "progress", phase: "scanning", reason, full, current: 0, total: 0, sessions: 0, messages: 0 });
    const stats = scanRecall(database, {
      sessionRoot,
      full,
      dbPath,
      onProgress: (progress) => {
        post({ type: "progress", reason, full, ...progress });
      },
    });
    post({ type: "done", reason, full, stats });
  } catch (error) {
    post({ type: "error", reason, full, error: error instanceof Error ? error.message : String(error) });
  } finally {
    scanning = false;
    if (queued && !stopping) {
      const next = queued;
      queued = null;
      runScan(next.full, next.reason);
    }
  }
}

parentPort?.on("message", (message: any) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "scan") {
    runScan(false, String(message.reason || "scan"));
  } else if (message.type === "reindex") {
    runScan(true, String(message.reason || "reindex"));
  } else if (message.type === "stats") {
    try {
      const stats = recallStats(ensureDb(), dbPath);
      post({ type: "stats", stats });
    } catch (error) {
      post({ type: "error", error: error instanceof Error ? error.message : String(error) });
    }
  } else if (message.type === "stop") {
    stopping = true;
    closeRecallDb(db);
    db = null;
    process.exit(0);
  }
});

runScan(false, "startup");
