/**
 * Total Recall indexer — pure Node/SQLite layer shared by the worker thread and
 * tests. Indexes every message in every branch of Pi session JSONL files into
 * <agentDir>/recall.db (WAL + FTS5 unicode61) incrementally by byte offset.
 */
import { DatabaseSync } from "node:sqlite";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { redactSecretText } from "../agent/extensions/ui/secret-redaction.ts";

export const RECALL_SCHEMA_VERSION = 2;
export const MAX_RECALL_ENTRY_CHARS = 12_000;
export const MAX_RECALL_ARGS_CHARS = 4_000;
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
  kind: string;
  toolArgs: string | null;
  checkpointId: string | null;
  customType: string | null;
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
  kind: string;
  toolArgs: string | null;
  checkpointId: string | null;
  customType: string | null;
  snippet: string;
  score: number;
}

export interface RecallSearchOptions {
  query: string;
  workspace?: string | null;
  role?: string | null;
  tool?: string | null;
  sessionPath?: string | null;
  from?: string | null;
  to?: string | null;
  kind?: string | null;
  cursor?: string | number | null;
  limit?: number;
}

export interface RecallSearchPage {
  results: RecallSearchResult[];
  nextCursor: string | null;
  total: number;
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

function baseRow(partial: Partial<RecallMessageRow> & { sessionPath: string; entryId: string; role: string; text: string; cwd: string | null }): RecallMessageRow {
  return {
    sessionPath: partial.sessionPath,
    entryId: partial.entryId,
    role: partial.role,
    timestamp: partial.timestamp ?? null,
    text: redactSecretText(partial.text, "••••"),
    toolName: partial.toolName ?? null,
    toolCallId: partial.toolCallId ?? null,
    cwd: partial.cwd ?? null,
    kind: partial.kind ?? partial.role,
    toolArgs: partial.toolArgs == null ? null : redactSecretText(partial.toolArgs, "••••"),
    checkpointId: partial.checkpointId ?? null,
    customType: partial.customType ?? null,
  };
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
    // Redact secret-bearing tool arguments before they ever reach SQLite/FTS.
    argsText = redactSecretText(argsText, "••••");
    const callId = typeof block.id === "string" && block.id ? block.id : null;
    const entryId = `${entry.id}:tool:${callId || index}`;
    rows.push(
      baseRow({
        sessionPath,
        entryId,
        role: "toolCall",
        timestamp,
        text: truncateText(`${name} ${argsText}`),
        toolName: name,
        toolCallId: callId,
        cwd,
        kind: "tool_call",
        toolArgs: truncateText(argsText, MAX_RECALL_ARGS_CHARS),
      }),
    );
    index += 1;
  }
  return rows;
}

export function extractRecallRows(entry: any, sessionPath: string, cwd: string | null): RecallMessageRow[] {
  if (!entry || typeof entry !== "object") return [];
  if (entry.type === "compaction" && typeof entry.summary === "string" && entry.summary.trim()) {
    return [
      baseRow({
        sessionPath,
        entryId: String(entry.id || `compaction:${entry.timestamp || Date.now()}`),
        role: "summary",
        timestamp: toIsoTimestamp(entry.timestamp),
        text: truncateText(entry.summary),
        cwd,
        kind: "compaction",
      }),
    ];
  }
  if (entry.type === "branch_summary" && typeof entry.summary === "string" && entry.summary.trim()) {
    return [
      baseRow({
        sessionPath,
        entryId: String(entry.id || `branch:${entry.timestamp || Date.now()}`),
        role: "summary",
        timestamp: toIsoTimestamp(entry.timestamp),
        text: truncateText(entry.summary),
        cwd,
        kind: "branch_summary",
      }),
    ];
  }
  if (entry.type === "custom" && typeof entry.customType === "string" && entry.customType.trim()) {
    if (entry.customType === "nook-context-marker") return [];
    let dataText = "";
    try {
      dataText = typeof entry.data === "string" ? entry.data : JSON.stringify(entry.data ?? {});
    } catch {
      dataText = String(entry.data ?? "");
    }
    const text = truncateText(`${entry.customType} ${dataText}`.trim());
    if (!text) return [];
    return [
      baseRow({
        sessionPath,
        entryId: String(entry.id || `custom:${entry.customType}:${entry.timestamp || Date.now()}`),
        role: "custom",
        timestamp: toIsoTimestamp(entry.timestamp),
        text,
        cwd,
        kind: "custom",
        toolArgs: truncateText(dataText, MAX_RECALL_ARGS_CHARS),
        customType: entry.customType,
      }),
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
    return [baseRow({ sessionPath, entryId, role: "user", timestamp, text, cwd, kind: "user" })];
  }
  if (role === "assistant") {
    const rows: RecallMessageRow[] = [];
    const text = truncateText(textFromContent(message.content));
    if (text) rows.push(baseRow({ sessionPath, entryId, role: "assistant", timestamp, text, cwd, kind: "assistant" }));
    rows.push(...toolCallRows(entry, sessionPath, cwd));
    return rows;
  }
  if (role === "toolResult") {
    const text = truncateText(textFromContent(message.content));
    if (!text) return [];
    let detailsText: string | null = null;
    if (message.details && typeof message.details === "object") {
      try {
        detailsText = truncateText(JSON.stringify(message.details), MAX_RECALL_ARGS_CHARS);
      } catch {}
    }
    return [
      baseRow({
        sessionPath,
        entryId,
        role: "toolResult",
        timestamp,
        text,
        toolName: typeof message.toolName === "string" ? message.toolName : null,
        toolCallId: typeof message.toolCallId === "string" ? message.toolCallId : null,
        cwd,
        kind: "tool_result",
        toolArgs: detailsText,
      }),
    ];
  }
  if (role === "bashExecution") {
    const command = typeof message.command === "string" ? message.command : "";
    const output = typeof message.output === "string" ? message.output : "";
    const text = truncateText([command, output].filter(Boolean).join("\n"));
    if (!text) return [];
    return [
      baseRow({
        sessionPath,
        entryId,
        role: "bashExecution",
        timestamp,
        text,
        toolName: "bash",
        toolCallId: null,
        cwd,
        kind: "bash",
      }),
    ];
  }
  if (role === "compactionSummary" || role === "branchSummary") {
    const summary = truncateText(String(message.summary || textFromContent(message.content) || ""));
    if (!summary) return [];
    return [baseRow({ sessionPath, entryId, role: "summary", timestamp, text: summary, cwd, kind: "summary" })];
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
      kind TEXT,
      tool_args TEXT,
      checkpoint_id TEXT,
      custom_type TEXT,
      UNIQUE(session_path, entry_id)
    );
  `);
  const storedVersion = Number((db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as any)?.value || 0);
  const existingColumns = new Set(
    (db.prepare("PRAGMA table_info(messages)").all() as any[]).map((row) => String(row?.name || "")),
  );
  for (const [name, type] of [
    ["kind", "TEXT"],
    ["tool_args", "TEXT"],
    ["checkpoint_id", "TEXT"],
    ["custom_type", "TEXT"],
  ] as const) {
    if (!existingColumns.has(name)) db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type};`);
  }
  if (storedVersion > 0 && storedVersion < RECALL_SCHEMA_VERSION) {
    // Schema v1 rows lack structured fields; rebuild once from JSONL sources.
    // Drop the old FTS table/triggers first so deleting rows cannot corrupt the
    // external-content index on a database that never had FTS rows.
    db.exec(
      "DROP TRIGGER IF EXISTS messages_ai; DROP TRIGGER IF EXISTS messages_ad; DROP TRIGGER IF EXISTS messages_au; DROP TABLE IF EXISTS messages_fts; DELETE FROM messages; DELETE FROM sessions;",
    );
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_recall_messages_session ON messages(session_path);
    CREATE INDEX IF NOT EXISTS idx_recall_messages_role ON messages(role);
    CREATE INDEX IF NOT EXISTS idx_recall_messages_cwd ON messages(cwd);
    CREATE INDEX IF NOT EXISTS idx_recall_messages_tool ON messages(tool_name);
    CREATE INDEX IF NOT EXISTS idx_recall_messages_kind ON messages(kind);
    CREATE INDEX IF NOT EXISTS idx_recall_messages_timestamp ON messages(timestamp DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_recall_messages_session_time ON messages(session_path, timestamp DESC, id DESC);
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
  db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', ?)").run(String(RECALL_SCHEMA_VERSION));
}

export function openRecallDb(dbPath: string): DatabaseSync {
  const dir = path.dirname(dbPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  const db = new DatabaseSync(dbPath);
  try {
    ensureRecallSchema(db);
  } finally {
    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      try {
        if (existsSync(file)) chmodSync(file, 0o600);
      } catch {
        // best effort
      }
    }
  }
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
        if (entry.name.startsWith(".")) continue;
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
    `INSERT OR IGNORE INTO messages(session_path, entry_id, role, timestamp, text, tool_name, tool_call_id, cwd, kind, tool_args, checkpoint_id, custom_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      row.kind,
      row.toolArgs,
      row.checkpointId,
      row.customType,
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
        redactSecretText(title, "••••"),
        cwd || null,
        createdAt || null,
        toIsoTimestamp(mtimeMs ? new Date(mtimeMs).getTime() : Date.now()) || null,
        mtimeMs,
        size,
        completeEnd,
        redactSecretText(tail, "••••"),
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

function parseRecallCursor(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  const text = String(raw ?? "").trim();
  if (!text) return 0;
  const match = /^(?:offset:)?(\d+)$/.exec(text);
  return match ? Math.max(0, Number(match[1]) || 0) : 0;
}

function kindForRole(role: string): string {
  if (role === "toolCall") return "tool_call";
  if (role === "toolResult") return "tool_result";
  if (role === "bashExecution") return "bash";
  if (role === "custom") return "custom";
  if (role === "summary") return "summary";
  return role || "message";
}

function resultFromRow(row: any, withScore: boolean): RecallSearchResult {
  const role = String(row.role || "message");
  return {
    sessionPath: String(row.sessionPath || ""),
    sessionId: String(row.sessionId || ""),
    sessionTitle: String(row.sessionTitle || "") || cleanInline(path.basename(String(row.sessionPath || ""), ".jsonl"), 80) || "Untitled chat",
    cwd: row.cwd ? String(row.cwd) : null,
    entryId: String(row.entryId || ""),
    role,
    timestamp: row.timestamp ? String(row.timestamp) : null,
    text: String(row.text || ""),
    toolName: row.toolName ? String(row.toolName) : null,
    toolCallId: row.toolCallId ? String(row.toolCallId) : null,
    kind: row.kind ? String(row.kind) : kindForRole(role),
    toolArgs: row.toolArgs ? String(row.toolArgs) : null,
    checkpointId: row.checkpointId ? String(row.checkpointId) : null,
    customType: row.customType ? String(row.customType) : null,
    snippet: String(row.snippet || ""),
    score: withScore ? Number(row.score || 0) : 0,
  };
}

export function searchRecallPage(db: DatabaseSync, options: RecallSearchOptions): RecallSearchPage {
  const query = String(options.query || "").trim();
  const match = buildRecallFtsQuery(query);
  const workspace = options.workspace ? String(options.workspace) : "";
  const role = options.role ? String(options.role).trim().toLowerCase() : "";
  const tool = options.tool ? String(options.tool).trim() : "";
  const sessionPath = options.sessionPath ? path.resolve(String(options.sessionPath)) : "";
  const from = options.from ? String(options.from).trim() : "";
  const to = options.to ? String(options.to).trim() : "";
  const kind = options.kind ? String(options.kind).trim().toLowerCase() : "";
  const hasStructured = Boolean(workspace || role || tool || sessionPath || from || to || kind);
  if (!match && !hasStructured) return { results: [], nextCursor: null, total: 0 };
  const limit = Math.max(1, Math.min(500, Math.floor(Number(options.limit) || 50)));
  const offset = parseRecallCursor(options.cursor);
  const clauses: string[] = [];
  const params: any[] = [];
  if (match) {
    clauses.push("messages_fts MATCH ?");
    params.push(match);
  }
  if (workspace) {
    clauses.push("(m.cwd = ? OR (m.cwd IS NULL AND s.cwd = ?))");
    params.push(workspace, workspace);
  }
  if (role) {
    if (role === "tool") {
      clauses.push("m.role IN ('toolCall', 'toolResult', 'bashExecution')");
    } else if (role === "summary") {
      clauses.push("m.role = 'summary'");
    } else {
      clauses.push("m.role = ?");
      params.push(role === "custom" ? "custom" : role);
    }
  }
  if (tool) {
    clauses.push("m.tool_name = ?");
    params.push(tool);
  }
  if (sessionPath) {
    clauses.push("m.session_path = ?");
    params.push(sessionPath);
  }
  if (kind) {
    clauses.push("m.kind = ?");
    params.push(kind);
  }
  if (from) {
    clauses.push("m.timestamp >= ?");
    params.push(from);
  }
  if (to) {
    clauses.push("m.timestamp <= ?");
    params.push(to);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const countTotal = (fromSql: string): number =>
    Number((db.prepare(`SELECT COUNT(*) AS count ${fromSql} ${where}`).get(...params) as any)?.count || 0);
  const deriveTotal = (rowCount: number, fromSql: string): number => {
    if (offset === 0 && rowCount < limit) return rowCount;
    if (offset > 0 && rowCount > 0 && rowCount < limit) return offset + rowCount;
    return countTotal(fromSql);
  };
  let rows: any[];
  let total = 0;
  if (match) {
    const baseFrom = "FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid";
    const sessionsJoin = "LEFT JOIN sessions s ON s.session_path = m.session_path";
    const fromSql = `${baseFrom} ${sessionsJoin} ${where}`;
    rows = db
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
                m.kind AS kind,
                m.tool_args AS toolArgs,
                m.checkpoint_id AS checkpointId,
                m.custom_type AS customType,
                snippet(messages_fts, 0, '${RECALL_HIGHLIGHT_OPEN}', '${RECALL_HIGHLIGHT_CLOSE}', '…', 16) AS snippet,
                bm25(messages_fts) AS score
         ${fromSql}
         ORDER BY bm25(messages_fts), m.id
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as any[];
    const countFrom = clauses.length === 1 ? "FROM messages_fts" : workspace ? `${baseFrom} ${sessionsJoin}` : baseFrom;
    total = deriveTotal(rows.length, countFrom);
  } else {
    const baseFrom = "FROM messages m";
    const sessionsJoin = "LEFT JOIN sessions s ON s.session_path = m.session_path";
    const fromSql = `${baseFrom} ${sessionsJoin} ${where}`;
    rows = db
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
                m.kind AS kind,
                m.tool_args AS toolArgs,
                m.checkpoint_id AS checkpointId,
                m.custom_type AS customType,
                substr(m.text, 1, 4000) AS snippet,
                0 AS score
         ${fromSql}
         ORDER BY m.timestamp DESC, m.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as any[];
    const countFrom = workspace ? `${baseFrom} ${sessionsJoin}` : baseFrom;
    total = deriveTotal(rows.length, countFrom);
  }
  const results = rows.map((row) => resultFromRow(row, Boolean(match)));
  const nextOffset = offset + results.length;
  return {
    results,
    nextCursor: nextOffset < total ? `offset:${nextOffset}` : null,
    total,
  };
}

export function searchRecall(db: DatabaseSync, options: RecallSearchOptions): RecallSearchResult[] {
  return searchRecallPage(db, options).results;
}

export function redactSensitiveText(value: unknown): string {
  return redactSecretText(String(value ?? ""), "••••");
}

export function redactRecallResult(result: RecallSearchResult): RecallSearchResult {
  return {
    ...result,
    text: redactSensitiveText(result.text),
    snippet: redactSensitiveText(result.snippet),
    toolArgs: result.toolArgs == null ? null : redactSensitiveText(result.toolArgs),
  };
}

function recallExportRoleLabel(result: RecallSearchResult): string {
  if (result.customType) return `custom:${result.customType}`;
  if (result.toolName) return result.toolName;
  if (result.role === "toolCall") return "tool call";
  if (result.role === "toolResult") return "tool output";
  if (result.role === "bashExecution") return "bash";
  if (result.role === "summary") return "summary";
  return result.role;
}

export function buildRecallExport(
  results: RecallSearchResult[],
  options: { format: string; query?: string; filters?: Record<string, unknown>; exportedAt?: string },
): string {
  const format = options.format === "json" ? "json" : "md";
  const exportedAt = options.exportedAt || new Date().toISOString();
  const query = String(options.query || "").trim();
  const filters = options.filters || {};
  const redacted = results.map(redactRecallResult);
  if (format === "json") {
    return `${JSON.stringify(
      {
        version: 1,
        exportedAt,
        redacted: true,
        query,
        filters,
        count: redacted.length,
        results: redacted,
      },
      null,
      2,
    )}\n`;
  }
  const lines: string[] = [
    "# Recall trail",
    "",
    `- Exported: ${exportedAt}`,
    `- Query: ${query || "(filters only)"}`,
    `- Results: ${redacted.length}`,
    "- Redacted: secrets and tokens are masked",
  ];
  const filterEntries = Object.entries(filters).filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "");
  if (filterEntries.length) lines.push(`- Filters: ${filterEntries.map(([key, value]) => `${key}=${String(value)}`).join(" · ")}`);
  lines.push("");
  for (const result of redacted) {
    lines.push(`## ${result.sessionTitle || "Untitled chat"} · ${recallExportRoleLabel(result)}`);
    lines.push("");
    const meta: string[] = [];
    if (result.timestamp) meta.push(`Time: ${result.timestamp}`);
    if (result.cwd) meta.push(`Workspace: ${result.cwd}`);
    if (result.sessionPath) meta.push(`Session: ${result.sessionPath}`);
    if (result.toolName) meta.push(`Tool: ${result.toolName}`);
    if (result.checkpointId) meta.push(`Checkpoint: ${result.checkpointId}`);
    if (result.toolArgs) meta.push(`Args: ${result.toolArgs}`);
    if (meta.length) lines.push(meta.map((item) => `- ${item}`).join("\n"));
    lines.push("");
    lines.push(result.text || "");
    lines.push("");
    lines.push("---");
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function clearRecallIndex(db: DatabaseSync): void {
  db.exec("DELETE FROM messages");
  db.exec("DELETE FROM sessions");
}
