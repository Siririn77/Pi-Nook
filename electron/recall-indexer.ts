/**
 * Total Recall indexer — pure Node/SQLite layer shared by the worker thread and
 * tests. Indexes every message in every branch of Pi session JSONL files into
 * <agentDir>/recall.db (WAL + FTS5 unicode61) incrementally by byte offset.
 */
import { DatabaseSync } from "node:sqlite";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from "node:fs";
import path from "node:path";

export const RECALL_SCHEMA_VERSION = 1;
export const MAX_RECALL_ENTRY_CHARS = 12_000;
export const RECALL_HIGHLIGHT_OPEN = "⟦";
export const RECALL_HIGHLIGHT_CLOSE = "⟧";

export interface RecallMessageRow {
  sessionPath: string;
  entryId: string;
  role: string;
  timestamp: string | null;
  text: string;
  toolName: string | null;
  toolCallId: string | null;
  cwd: string | null;
}

export interface RecallSearchResult {
  sessionPath: string;
  sessionId: string;
  sessionTitle: string;
  cwd: string | null;
  entryId: string;
  role: string;
  timestamp: string | null;
  text: string;
  toolName: string | null;
  toolCallId: string | null;
  snippet: string;
  score: number;
}

export interface RecallStats {
  sessions: number;
  messages: number;
  dbBytes: number;
  dbPath: string;
  indexedAt: number | null;
}

export interface RecallProgress {
  phase: "scanning" | "indexing" | "done" | "error";
  current: number;
  total: number;
  file?: string;
  sessions: number;
  messages: number;
  error?: string;
}

interface SessionStateRow {
  session_path: string;
  session_id: string | null;
  title: string | null;
  cwd: string | null;
  created_at: string | null;
  updated_at: string | null;
  mtime_ms: number | null;
  size: number | null;
  offset: number | null;
  tail: string | null;
}

function cleanInline(value: string, max = 120): string {
  const flat = String(value || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function truncateText(value: string, max = MAX_RECALL_ENTRY_CHARS): string {
  const text = String(value || "").trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max)} …`;
}

function toIsoTimestamp(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    try {
      return new Date(value).toISOString();
    } catch {
      return null;
    }
  }
  return null;
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") parts.push("[image]");
    // thinking blocks and toolCall blocks are handled separately / skipped as noise
  }
  return parts.join("\n").trim();
}

function toolCallRows(entry: any, sessionPath: string, cwd: string | null): RecallMessageRow[] {
  const content = entry?.message?.content;
  if (!Array.isArray(content)) return [];
  const rows: RecallMessageRow[] = [];
  const timestamp = toIsoTimestamp(entry.timestamp ?? entry.message?.timestamp);
  let index = 0;
  for (const block of content as any[]) {
    if (!block || typeof block !== "object" || block.type !== "toolCall") {
      index += 1;
      continue;
    }
    const name = typeof block.name === "string" && block.name ? block.name : "tool";
    const rawArgs = block.arguments ?? block.input ?? block.args ?? {};
    let argsText = "";
    try {
      argsText = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {});
    } catch {
      argsText = String(rawArgs ?? "");
    }
    const callId = typeof block.id === "string" && block.id ? block.id : null;
    const entryId = `${entry.id}:tool:${callId || index}`;
    rows.push({
      sessionPath,
      entryId,
      role: "toolCall",
      timestamp,
      text: truncateText(`${name} ${argsText}`),
      toolName: name,
      toolCallId: callId,
      cwd,
    });
    index += 1;
  }
  return rows;
}

export function extractRecallRows(entry: any, sessionPath: string, cwd: string | null): RecallMessageRow[] {
  if (!entry || typeof entry !== "object") return [];
  if (entry.type === "compaction" && typeof entry.summary === "string" && entry.summary.trim()) {
    return [
      {
        sessionPath,
        entryId: String(entry.id || `compaction:${entry.timestamp || Date.now()}`),
        role: "summary",
        timestamp: toIsoTimestamp(entry.timestamp),
        text: truncateText(entry.summary),
        toolName: null,
        toolCallId: null,
        cwd,
      },
    ];
  }
  if (entry.type === "branch_summary" && typeof entry.summary === "string" && entry.summary.trim()) {
    return [
      {
        sessionPath,
        entryId: String(entry.id || `branch:${entry.timestamp || Date.now()}`),
        role: "summary",
        timestamp: toIsoTimestamp(entry.timestamp),
        text: truncateText(entry.summary),
        toolName: null,
        toolCallId: null,
        cwd,
      },
    ];
  }
  if (entry.type !== "message") return [];
  const message = entry.message;
  if (!message || typeof message !== "object") return [];
  const role = typeof message.role === "string" ? message.role : "";
  if (!role || role === "system") return [];
  const timestamp = toIsoTimestamp(entry.timestamp ?? message.timestamp);
  const entryId = String(entry.id || `${role}:${entry.timestamp || ""}:${message.timestamp || ""}`);
  if (role === "user") {
    const text = truncateText(textFromContent(message.content));
    if (!text) return [];
    return [{ sessionPath, entryId, role: "user", timestamp, text, toolName: null, toolCallId: null, cwd }];
  }
  if (role === "assistant") {
    const rows: RecallMessageRow[] = [];
    const text = truncateText(textFromContent(message.content));
    if (text) {
      rows.push({ sessionPath, entryId, role: "assistant", timestamp, text, toolName: null, toolCallId: null, cwd });
    }
    rows.push(...toolCallRows(entry, sessionPath, cwd));
    return rows;
  }
  if (role === "toolResult") {
    const text = truncateText(textFromContent(message.content));
    if (!text) return [];
    return [
      {
        sessionPath,
        entryId,
        role: "toolResult",
        timestamp,
        text,
        toolName: typeof message.toolName === "string" ? message.toolName : null,
        toolCallId: typeof message.toolCallId === "string" ? message.toolCallId : null,
        cwd,
      },
    ];
  }
  if (role === "bashExecution") {
    const command = typeof message.command === "string" ? message.command : "";
    const output = typeof message.output === "string" ? message.output : "";
    const text = truncateText([command, output].filter(Boolean).join("\n"));
    if (!text) return [];
    return [
      {
        sessionPath,
        entryId,
        role: "bashExecution",
        timestamp,
        text,
        toolName: "bash",
        toolCallId: null,
        cwd,
      },
    ];
  }
  if (role === "compactionSummary" || role === "branchSummary") {
    const summary = truncateText(String(message.summary || textFromContent(message.content) || ""));
    if (!summary) return [];
    return [{ sessionPath, entryId, role: "summary", timestamp, text: summary, toolName: null, toolCallId: null, cwd }];
  }
  return [];
}

export function recallDbPath(agentDir: string): string {
  return path.join(agentDir, "recall.db");
}

export function ensureRecallSchema(db: DatabaseSync): void {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      session_path TEXT PRIMARY KEY,
      session_id TEXT,
      title TEXT,
      cwd TEXT,
      created_at TEXT,
      updated_at TEXT,
      mtime_ms REAL DEFAULT 0,
      size INTEGER DEFAULT 0,
      offset INTEGER DEFAULT 0,
      tail TEXT DEFAULT '',
      indexed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_path TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      role TEXT NOT NULL,
      timestamp TEXT,
      text TEXT NOT NULL,
      tool_name TEXT,
      tool_call_id TEXT,
      cwd TEXT,
      UNIQUE(session_path, entry_id)
    );
    CREATE INDEX IF NOT EXISTS idx_recall_messages_session ON messages(session_path);
    CREATE INDEX IF NOT EXISTS idx_recall_messages_role ON messages(role);
    CREATE INDEX IF NOT EXISTS idx_recall_messages_cwd ON messages(cwd);
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      text,
      content='messages',
      content_rowid='id',
      tokenize='unicode61'
    );
    CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
    END;
    CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
    END;
    CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
      INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
    END;
  `);
  db.prepare("INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', ?)").run(String(RECALL_SCHEMA_VERSION));
}

export function openRecallDb(dbPath: string): DatabaseSync {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureRecallSchema(db);
  return db;
}

export function closeRecallDb(db: DatabaseSync | null | undefined): void {
  try {
    db?.close();
  } catch {}
}

function walkSessionFiles(root: string): string[] {
  const files: string[] = [];
  if (!existsSync(root)) return files;
  const visit = (dir: string, depth: number) => {
    if (depth > 6) return;
    let entries: any[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "swarm" || entry.name.startsWith(".")) continue;
        visit(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        files.push(full);
      }
    }
  };
  visit(root, 0);
  return files;
}

function insertRows(db: DatabaseSync, rows: RecallMessageRow[]): number {
  if (rows.length === 0) return 0;
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO messages(session_path, entry_id, role, timestamp, text, tool_name, tool_call_id, cwd)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let inserted = 0;
  for (const row of rows) {
    const result = stmt.run(
      row.sessionPath,
      row.entryId,
      row.role,
      row.timestamp,
      row.text,
      row.toolName,
      row.toolCallId,
      row.cwd,
    );
    if (Number(result?.changes || 0) > 0) inserted += 1;
  }
  return inserted;
}

function deleteSession(db: DatabaseSync, sessionPath: string): void {
  db.prepare("DELETE FROM messages WHERE session_path = ?").run(sessionPath);
  db.prepare("DELETE FROM sessions WHERE session_path = ?").run(sessionPath);
}

function processEntryMetadata(entry: any, session: { sessionId?: string; cwd?: string; createdAt?: string; name?: string; firstUserText?: string }) {
  if (!entry || typeof entry !== "object") return;
  if (entry.type === "session") {
    if (typeof entry.id === "string") session.sessionId = entry.id;
    if (typeof entry.cwd === "string") session.cwd = entry.cwd;
    if (typeof entry.timestamp === "string") session.createdAt = entry.timestamp;
    return;
  }
  if (entry.type === "session_info") {
    if (typeof entry.name === "string") session.name = entry.name.trim();
    return;
  }
  if (entry.type === "message" && entry.message?.role === "user" && !session.firstUserText) {
    const text = textFromContent(entry.message.content);
    if (text) session.firstUserText = cleanInline(text, 120);
  }
}

function indexSessionFile(
  db: DatabaseSync,
  filePath: string,
  sessionRoot: string,
  options: { onEntry?: () => void } = {},
): { inserted: number; scannedBytes: number; reset: boolean; sessionPath: string } {
  const sessionPath = path.resolve(filePath);
  let stat;
  try {
    stat = statSync(sessionPath);
  } catch {
    deleteSession(db, sessionPath);
    return { inserted: 0, scannedBytes: 0, reset: false, sessionPath };
  }
  const existing = db.prepare("SELECT * FROM sessions WHERE session_path = ?").get(sessionPath) as unknown as SessionStateRow | undefined;
  const mtimeMs = Number(stat.mtimeMs) || 0;
  const size = Number(stat.size) || 0;

  if (
    existing &&
    size === Number(existing.size || 0) &&
    Math.floor(mtimeMs) === Math.floor(Number(existing.mtime_ms || 0)) &&
    Number(existing.offset || 0) >= size
  ) {
    return { inserted: 0, scannedBytes: 0, reset: false, sessionPath };
  }

  let reset = false;
  let offset = existing ? Number(existing.offset || 0) : 0;
  let sessionId = existing?.session_id || "";
  let cwd = existing?.cwd || "";
  let createdAt = existing?.created_at || "";
  let title = existing?.title || "";
  let tail = existing?.tail || "";
  // A truncated/rewritten file (or a file whose mtime changed while fully
  // consumed) is rebuilt from scratch. Appends only read the new bytes.
  if (existing && (size < offset || (size === offset && Math.floor(mtimeMs) !== Math.floor(Number(existing.mtime_ms || 0))))) {
    reset = true;
    offset = 0;
    sessionId = "";
    cwd = "";
    createdAt = "";
    title = "";
    tail = "";
    db.prepare("DELETE FROM messages WHERE session_path = ?").run(sessionPath);
  } else if (!existing) {
    reset = true;
  }

  const meta: { sessionId?: string; cwd?: string; createdAt?: string; name?: string; firstUserText?: string } = {};
  let inserted = 0;
  let scannedBytes = 0;
  let fd = -1;
  const chunkSize = 512 * 1024;
  try {
    fd = openSync(sessionPath, "r");
    let readPos = offset;
    let pending = Buffer.alloc(0);
    let completeEnd = offset;

    db.exec("BEGIN IMMEDIATE");
    try {
      while (readPos < size) {
        const toRead = Math.min(chunkSize, size - readPos);
        const chunk = Buffer.allocUnsafe(toRead);
        const bytesRead = readSync(fd, chunk, 0, toRead, readPos);
        if (bytesRead <= 0) break;
        readPos += bytesRead;
        scannedBytes += bytesRead;
        const current = chunk.subarray(0, bytesRead);
        const combined = pending.length > 0 ? Buffer.concat([pending, current]) : current;
        let lineStart = 0;
        for (let i = 0; i < combined.length; i++) {
          if (combined[i] !== 10) continue;
          const lineBuffer = combined.subarray(lineStart, i);
          if (lineBuffer.length > 0) {
            const line = lineBuffer.toString("utf8").replace(/\r$/, "");
            if (line.trim()) {
              let entry: any;
              try {
                entry = JSON.parse(line);
              } catch {
                entry = null;
              }
              if (entry && typeof entry === "object") {
                processEntryMetadata(entry, meta);
                const effectiveCwd = meta.cwd || cwd || null;
                const rows = extractRecallRows(entry, sessionPath, effectiveCwd);
                if (rows.length > 0) {
                  inserted += insertRows(db, rows);
                  options.onEntry?.();
                }
              }
            }
          }
          lineStart = i + 1;
        }
        completeEnd = readPos - (combined.length - lineStart);
        pending = lineStart < combined.length ? Buffer.from(combined.subarray(lineStart)) : Buffer.alloc(0);
      }

      if (meta.sessionId) sessionId = meta.sessionId;
      if (meta.cwd) cwd = meta.cwd;
      if (meta.createdAt) createdAt = meta.createdAt;
      if (meta.name) title = cleanInline(meta.name, 120);
      else if (!title && meta.firstUserText) title = meta.firstUserText;
      if (!title && meta.firstUserText) title = meta.firstUserText;
      if (!title) title = existing?.title || `New chat · ${path.basename(cwd || path.dirname(sessionPath))}`;
      tail = pending.toString("utf8");
      const indexPath = path.resolve(sessionPath);
      const relative = path.relative(sessionRoot, indexPath);
      const fallbackTitle = cleanInline(path.basename(relative, ".jsonl"), 120);
      if (!title) title = fallbackTitle;
      const timestampNow = Date.now();
      db.prepare(
        `INSERT INTO sessions(session_path, session_id, title, cwd, created_at, updated_at, mtime_ms, size, offset, tail, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_path) DO UPDATE SET
           session_id = excluded.session_id,
           title = excluded.title,
           cwd = excluded.cwd,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           mtime_ms = excluded.mtime_ms,
           size = excluded.size,
           offset = excluded.offset,
           tail = excluded.tail,
           indexed_at = excluded.indexed_at`,
      ).run(
        sessionPath,
        sessionId || null,
        title,
        cwd || null,
        createdAt || null,
        toIsoTimestamp(mtimeMs ? new Date(mtimeMs).getTime() : Date.now()) || null,
        mtimeMs,
        size,
        completeEnd,
        tail,
        timestampNow,
      );
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
  return { inserted, scannedBytes, reset, sessionPath };
}

function pruneMissingSessions(db: DatabaseSync, files: string[]): number {
  const existing = db.prepare("SELECT session_path FROM sessions").all() as Array<{ session_path: string }>;
  const alive = new Set(files.map((file) => path.resolve(file)));
  let removed = 0;
  for (const row of existing) {
    if (alive.has(path.resolve(row.session_path))) continue;
    deleteSession(db, row.session_path);
    removed += 1;
  }
  return removed;
}

export function recallStats(db: DatabaseSync, dbPath: string): RecallStats {
  const sessions = Number((db.prepare("SELECT COUNT(*) AS count FROM sessions").get() as any)?.count || 0);
  const messages = Number((db.prepare("SELECT COUNT(*) AS count FROM messages").get() as any)?.count || 0);
  let dbBytes = 0;
  try {
    dbBytes = Number(statSync(dbPath).size) || 0;
  } catch {}
  const indexedAt = Number((db.prepare("SELECT MAX(indexed_at) AS at FROM sessions").get() as any)?.at || 0) || null;
  return { sessions, messages, dbBytes, dbPath, indexedAt };
}

export function scanRecall(
  db: DatabaseSync,
  options: {
    sessionRoot: string;
    full?: boolean;
    dbPath?: string;
    onProgress?: (progress: RecallProgress) => void;
  },
): RecallStats {
  const sessionRoot = path.resolve(options.sessionRoot || "");
  const dbPath = options.dbPath || recallDbPath(path.dirname(sessionRoot));
  const files = walkSessionFiles(sessionRoot);
  const progress = options.onProgress || (() => {});
  if (options.full) {
    db.exec("DELETE FROM messages");
    db.exec("DELETE FROM sessions");
  }
  progress({ phase: "scanning", current: 0, total: files.length, sessions: files.length, messages: 0 });
  let totalInserted = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    progress({
      phase: "indexing",
      current: i,
      total: files.length,
      file: path.basename(file),
      sessions: files.length,
      messages: totalInserted,
    });
    try {
      const result = indexSessionFile(db, file, sessionRoot);
      totalInserted += result.inserted;
    } catch (error) {
      progress({
        phase: "error",
        current: i + 1,
        total: files.length,
        file: path.basename(file),
        sessions: files.length,
        messages: totalInserted,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  pruneMissingSessions(db, files);
  const stats = recallStats(db, dbPath);
  progress({
    phase: "done",
    current: files.length,
    total: files.length,
    sessions: stats.sessions,
    messages: stats.messages,
  });
  return stats;
}

export function buildRecallFtsQuery(query: string): string {
  const raw = String(query || "").trim();
  if (!raw) return "";
  const tokens = raw
    .replace(/["'()*:^~{}[\]!+\-]/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)
    .slice(0, 12);
  if (tokens.length === 0) return "";
  return tokens
    .map((token, index) => {
      const escaped = token.replace(/"/g, '""');
      const quoted = `"${escaped}"`;
      return index === tokens.length - 1 ? `${quoted}*` : quoted;
    })
    .join(" AND ");
}

export function searchRecall(
  db: DatabaseSync,
  options: { query: string; workspace?: string | null; role?: string | null; limit?: number },
): RecallSearchResult[] {
  const match = buildRecallFtsQuery(options.query);
  if (!match) return [];
  const limit = Math.max(1, Math.min(100, Number(options.limit) || 50));
  const clauses: string[] = ["messages_fts MATCH ?"];
  const params: any[] = [match];
  if (options.workspace) {
    clauses.push("m.cwd = ?");
    params.push(String(options.workspace));
  }
  if (options.role) {
    if (options.role === "tool") {
      clauses.push("m.role IN ('toolCall', 'toolResult', 'bashExecution')");
    } else {
      clauses.push("m.role = ?");
      params.push(String(options.role));
    }
  }
  params.push(limit);
  const rows = db
    .prepare(
      `SELECT m.session_path AS sessionPath,
              COALESCE(s.session_id, '') AS sessionId,
              COALESCE(s.title, '') AS sessionTitle,
              COALESCE(m.cwd, s.cwd) AS cwd,
              m.entry_id AS entryId,
              m.role AS role,
              m.timestamp AS timestamp,
              substr(m.text, 1, 4000) AS text,
              m.tool_name AS toolName,
              m.tool_call_id AS toolCallId,
              snippet(messages_fts, 0, '${RECALL_HIGHLIGHT_OPEN}', '${RECALL_HIGHLIGHT_CLOSE}', '…', 16) AS snippet,
              bm25(messages_fts) AS score
       FROM messages_fts
       JOIN messages m ON m.id = messages_fts.rowid
       LEFT JOIN sessions s ON s.session_path = m.session_path
       WHERE ${clauses.join(" AND ")}
       ORDER BY bm25(messages_fts)
       LIMIT ?`,
    )
    .all(...params) as any[];
  return rows.map((row) => ({
    sessionPath: String(row.sessionPath || ""),
    sessionId: String(row.sessionId || ""),
    sessionTitle: String(row.sessionTitle || "") || cleanInline(path.basename(String(row.sessionPath || ""), ".jsonl"), 80) || "Untitled chat",
    cwd: row.cwd ? String(row.cwd) : null,
    entryId: String(row.entryId || ""),
    role: String(row.role || "message"),
    timestamp: row.timestamp ? String(row.timestamp) : null,
    text: String(row.text || ""),
    toolName: row.toolName ? String(row.toolName) : null,
    toolCallId: row.toolCallId ? String(row.toolCallId) : null,
    snippet: String(row.snippet || ""),
    score: Number(row.score || 0),
  }));
}

export function clearRecallIndex(db: DatabaseSync): void {
  db.exec("DELETE FROM messages");
  db.exec("DELETE FROM sessions");
}
