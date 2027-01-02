import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const root = mkdtempSync(path.join(os.tmpdir(), "recall-indexer-"));
try {
  const agentDir = path.join(root, "agent");
  const sessionRoot = path.join(agentDir, "sessions");
  const ws = path.join(sessionRoot, "--tmp-proj--");
  mkdirSync(ws, { recursive: true });
  const sessionFile = path.join(ws, "2026-01-01T00-00-00-000Z_test.jsonl");
  const lines = [
    { type: "session", version: 3, id: "sess-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/proj" },
    { type: "message", id: "u1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Find the hidden quartz beacon in the repo" }] } },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "2026-01-01T00:00:02.000Z",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "secret reasoning" },
          { type: "text", text: "I will inspect the beacon configuration" },
          { type: "toolCall", id: "call-1", name: "read", arguments: { path: "beacon.config", vaultSecret: "SENTINEL_VAULT_SECRET_918273", apiKey: "SENTINEL_JSON_API_KEY_918273" } },
        ],
      },
    },
    {
      type: "message",
      id: "t1",
      parentId: "a1",
      timestamp: "2026-01-01T00:00:03.000Z",
      message: { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "beacon.enabled = true\nquartz threshold 42\nAuthorization: Bearer SENTINEL_BEARER_TOKEN_918273\nghp_SENTINEL_GITHUB_TOKEN_918273" }] },
    },
    {
      type: "message",
      id: "a2",
      parentId: "t1",
      timestamp: "2026-01-01T00:00:04.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "The quartz beacon is enabled." }] },
    },
    { type: "compaction", id: "c1", parentId: "a2", timestamp: "2026-01-01T00:00:05.000Z", summary: "Compacted summary about quartz beacon and branch history" },
    { type: "message", id: "u2", parentId: "c1", timestamp: "2026-01-01T00:00:06.000Z", message: { role: "user", content: [{ type: "text", text: "Thanks, remember the amethyst fallback" }] } },
    { type: "custom", id: "cn1", parentId: "u2", timestamp: "2026-01-01T00:00:06.500Z", customType: "nook-note", data: { note: "Quartz custom marker with token sk-abcdefghijk123456 passphrase: SENTINEL_PASS_PHRASE_918273" } },
    { type: "session_info", id: "si1", parentId: "cn1", timestamp: "2026-01-01T00:00:07.000Z", name: "Beacon investigation" },
    { type: "branch_summary", id: "bs1", parentId: "si1", timestamp: "2026-01-01T00:00:08.000Z", summary: "Branch summary about the quartz branch" },
    { type: "message", id: "bash1", parentId: "bs1", timestamp: "2026-01-01T00:00:09.000Z", message: { role: "bashExecution", command: "echo quartz-bash", output: "quartz-bash-output", exitCode: 0 } },
    { type: "message", id: "custom-noop", parentId: "bash1", message: { role: "system", content: "should not index" } },
  ];
  writeFileSync(sessionFile, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const recall = await jiti.import(new URL("../../electron/recall-indexer.ts", import.meta.url).pathname);
  const dbPath = recall.recallDbPath(agentDir);
  const db = recall.openRecallDb(dbPath);
  const progress = [];
  const stats1 = recall.scanRecall(db, { sessionRoot, dbPath, onProgress: (p) => progress.push(p) });
  assert(stats1.sessions === 1 && stats1.messages === 10, "initial scan rows: " + JSON.stringify(stats1));
  // SEC-V-8: recall.db is 0600, its directory 0700, and secret sentinels are redacted before indexing.
  assert((statSync(dbPath).mode & 0o777) === 0o600, "recall.db mode is 0600 (" + (statSync(dbPath).mode & 0o777).toString(8) + ")");
  assert((statSync(agentDir).mode & 0o777) === 0o700, "recall db directory mode is 0700 (" + (statSync(agentDir).mode & 0o777).toString(8) + ")");
  const rawDbRows = db.prepare("SELECT text, COALESCE(tool_args, '') AS toolArgs FROM messages").all();
  const rawDbText = rawDbRows.map((row) => `${row.text || ""}\n${row.toolArgs || ""}`).join("\n");
  for (const sentinel of [
    "SENTINEL_VAULT_SECRET_918273",
    "SENTINEL_JSON_API_KEY_918273",
    "SENTINEL_PASS_PHRASE_918273",
    "SENTINEL_BEARER_TOKEN_918273",
    "ghp_SENTINEL_GITHUB_TOKEN_918273",
  ]) {
    assert(!rawDbText.includes(sentinel), "secret sentinel absent from recall.db rows: " + sentinel);
    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      if (!existsSync(file)) continue;
      assert(!readFileSync(file).includes(Buffer.from(sentinel, "utf8")), "secret sentinel absent from raw db file " + path.basename(file) + ": " + sentinel);
    }
  }
  assert(rawDbText.includes("••••"), "indexed rows contain redaction placeholders");
  const cols = (db.prepare("PRAGMA table_info(messages)").all() || []).map((row) => String(row?.name || ""));
  for (const col of ["kind", "tool_args", "checkpoint_id", "custom_type"]) {
    assert(cols.includes(col), "schema v2 has messages." + col);
  }
  const schemaVersion = String((db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() || {})?.value || "");
  assert(schemaVersion === "2" && recall.RECALL_SCHEMA_VERSION === 2, "schema version is 2: " + schemaVersion);
  assert(progress.some((p) => p.phase === "done"), "progress done emitted");
  const quartz = recall.searchRecall(db, { query: "quartz", limit: 20 });
  assert(quartz.length >= 3, "quartz hits user, tool result, assistant, summary: " + quartz.length);
  assert(quartz.some((r) => r.role === "toolResult" && r.toolName === "read"), "tool result row has tool name");
  assert(quartz.some((r) => r.snippet.includes(recall.RECALL_HIGHLIGHT_OPEN)), "snippet carries highlight markers");
  assert(quartz.some((r) => r.sessionTitle === "Beacon investigation"), "session_info name used as title");
  assert(!quartz.some((r) => r.text.includes("secret reasoning")), "thinking noise is not indexed");
  const prefix = recall.searchRecall(db, { query: "quart", limit: 20 });
  assert(prefix.length === quartz.length, "last-token prefix search works");
  const toolHits = recall.searchRecall(db, { query: "beacon.config", role: "tool", limit: 20 });
  assert(toolHits.length >= 1 && toolHits.every((r) => ["toolCall", "toolResult", "bashExecution"].includes(r.role)), "role=tool filter");
  assert(recall.searchRecall(db, { query: "quartz", workspace: "/tmp/other", limit: 20 }).length === 0, "workspace filter excludes");
  const assistantOnly = recall.searchRecall(db, { query: "quartz", role: "assistant", limit: 20 });
  assert(assistantOnly.length > 0 && assistantOnly.every((r) => r.role === "assistant"), "role=assistant filter");
  assert(!recall.buildRecallFtsQuery('foo "bar" (baz) OR NOT').includes(" OR "), "FTS special chars are escaped");
  assert(recall.searchRecall(db, { query: "   ", limit: 20 }).length === 0, "empty query returns nothing");

  // Structured fields: tool calls carry kind/toolArgs, custom entries and summaries are indexed.
  const toolCallPage = recall.searchRecallPage(db, { query: "beacon.config", kind: "tool_call", limit: 10 });
  assert(toolCallPage.results.length === 1, "kind=tool_call narrows to the tool call row: " + toolCallPage.results.length);
  const toolCallRow = toolCallPage.results[0];
  assert(toolCallRow.kind === "tool_call" && toolCallRow.role === "toolCall" && toolCallRow.toolName === "read", "tool call row carries kind/role/tool");
  assert(toolCallRow.entryId.includes(":tool:call-1") && String(toolCallRow.toolArgs || "").includes("beacon.config"), "tool call row carries entryId and toolArgs: " + toolCallRow.entryId + " / " + toolCallRow.toolArgs);
  const customPage = recall.searchRecallPage(db, { query: "", kind: "custom", limit: 10 });
  assert(customPage.results.length === 1, "empty query + kind=custom returns custom rows: " + customPage.results.length);
  const customRow = customPage.results[0];
  assert(customRow.kind === "custom" && customRow.role === "custom" && customRow.customType === "nook-note", "custom row carries customType");
  assert(String(customRow.toolArgs || "").includes("Quartz custom marker"), "custom row keeps JSON data in toolArgs");
  const branchPage = recall.searchRecallPage(db, { query: "", kind: "branch_summary", limit: 10 });
  assert(branchPage.results.length === 1 && branchPage.results[0].role === "summary" && branchPage.results[0].kind === "branch_summary", "branch_summary entry indexed as kind=branch_summary");
  const compactionPage = recall.searchRecallPage(db, { query: "", kind: "compaction", limit: 10 });
  assert(compactionPage.results.length === 1 && compactionPage.results[0].kind === "compaction", "compaction entry indexed as kind=compaction");
  const bashPage = recall.searchRecallPage(db, { query: "", kind: "bash", limit: 10 });
  assert(bashPage.results.length === 1 && bashPage.results[0].role === "bashExecution" && bashPage.results[0].toolName === "bash", "bashExecution row indexed as kind=bash");
  const readToolPage = recall.searchRecallPage(db, { query: "", tool: "read", limit: 10 });
  assert(readToolPage.results.length === 2 && readToolPage.results.every((r) => r.toolName === "read"), "tool filter matches call and result rows: " + readToolPage.results.length);
  const sessionFiltered = recall.searchRecallPage(db, { query: "", sessionPath: sessionFile, kind: "custom", limit: 10 });
  assert(sessionFiltered.results.length === 1 && sessionFiltered.results[0].kind === "custom", "sessionPath filter works");
  assert(recall.searchRecallPage(db, { query: "", sessionPath: path.join(ws, "other.jsonl"), kind: "custom", limit: 10 }).results.length === 0, "sessionPath filter excludes other sessions");
  const workspaceCustom = recall.searchRecallPage(db, { query: "", workspace: "/tmp/proj", kind: "custom", limit: 10 });
  assert(workspaceCustom.results.length === 1 && recall.searchRecallPage(db, { query: "", workspace: "/tmp/other", kind: "custom", limit: 10 }).results.length === 0, "workspace + kind filters combine");
  const timeFiltered = recall.searchRecallPage(db, { query: "", from: "2026-01-01T00:00:03.000Z", to: "2026-01-01T00:00:03.000Z", limit: 10 });
  assert(timeFiltered.results.length === 1 && timeFiltered.results[0].timestamp === "2026-01-01T00:00:03.000Z", "from/to filter narrows by timestamp: " + JSON.stringify(timeFiltered.results.map((r) => r.timestamp)));

  // Cursor pagination over FTS results.
  const pageIds = [];
  let pageCursor = null;
  let pageTotal = 0;
  let pageLoops = 0;
  do {
    const page = recall.searchRecallPage(db, { query: "quartz", limit: 2, cursor: pageCursor });
    pageTotal = page.total;
    pageIds.push(...page.results.map((r) => `${r.sessionPath}:${r.entryId}`));
    pageCursor = page.nextCursor;
    pageLoops += 1;
  } while (pageCursor && pageLoops < 20);
  assert(pageLoops > 1 && pageIds.length === pageTotal && new Set(pageIds).size === pageIds.length, "cursor pagination walks all FTS hits exactly once: " + pageIds.length + "/" + pageTotal + " pages=" + pageLoops);
  const firstPage = recall.searchRecallPage(db, { query: "quartz", limit: 2 });
  assert(firstPage.results.length === 2 && firstPage.results.length < firstPage.total && firstPage.nextCursor === "offset:2", "first page has nextCursor offset:2");

  // P2 perf: timestamp/order indexes exist, totals stay exact across structured
  // pagination, workspace predicate matches session fallback when m.cwd is NULL,
  // and FTS bm25 ordering is preserved.
  const indexNames = (db.prepare("PRAGMA index_list(messages)").all() || []).map((row) => String(row?.name || ""));
  assert(
    indexNames.includes("idx_recall_messages_timestamp") && indexNames.includes("idx_recall_messages_session_time"),
    "timestamp/order indexes exist: " + indexNames.join(","),
  );
  assert(
    firstPage.results.every((row, index, rows) => index === 0 || rows[index - 1].score <= row.score),
    "FTS bm25 ordering preserved: " + JSON.stringify(firstPage.results.map((row) => row.score)),
  );
  const readToolAll = recall.searchRecallPage(db, { query: "", tool: "read", limit: 10 });
  assert(
    readToolAll.results.length === 2 && readToolAll.total === 2 && readToolAll.nextCursor === null,
    "structured total derived correctly when page is short: " + JSON.stringify({ total: readToolAll.total, rows: readToolAll.results.length }),
  );
  const structuredIds = [];
  let structuredCursor = null;
  let structuredTotal = 0;
  let structuredLoops = 0;
  do {
    const page = recall.searchRecallPage(db, { query: "", sessionPath: sessionFile, limit: 2, cursor: structuredCursor });
    structuredTotal = page.total;
    structuredIds.push(...page.results.map((row) => row.entryId));
    structuredCursor = page.nextCursor;
    structuredLoops += 1;
  } while (structuredCursor && structuredLoops < 20);
  assert(
    structuredLoops > 1 && structuredIds.length === structuredTotal && structuredTotal === 10 && new Set(structuredIds).size === structuredIds.length,
    "structured cursor pagination walks all rows exactly once: " + JSON.stringify({ rows: structuredIds.length, total: structuredTotal, loops: structuredLoops }),
  );
  const beyondPage = recall.searchRecallPage(db, { query: "", sessionPath: sessionFile, limit: 5, cursor: "offset:999" });
  assert(
    beyondPage.results.length === 0 && beyondPage.total === 10 && beyondPage.nextCursor === null,
    "cursor beyond end reports exact total: " + JSON.stringify({ total: beyondPage.total, next: beyondPage.nextCursor }),
  );
  db.prepare(
    "INSERT INTO messages(session_path, entry_id, role, timestamp, text, cwd, kind) VALUES(?, ?, ?, ?, ?, NULL, ?)",
  ).run(sessionFile, "null-cwd-row", "user", "2026-01-01T00:00:10.000Z", "workspace null cwd marker", "user");
  const nullCwdHit = recall.searchRecallPage(db, { query: "workspace null cwd marker", workspace: "/tmp/proj", limit: 10 });
  assert(
    nullCwdHit.results.length === 1 && nullCwdHit.results[0].entryId === "null-cwd-row" && nullCwdHit.total === 1,
    "workspace predicate matches session fallback when message cwd is NULL: " + JSON.stringify({ total: nullCwdHit.total, rows: nullCwdHit.results.map((r) => r.entryId) }),
  );
  db.prepare("DELETE FROM messages WHERE entry_id = ?").run("null-cwd-row");

  // Redaction and export (JSON/Markdown).
  const secretText = recall.redactSensitiveText(
    "Authorization: Bearer abcdef123456 api_key=supersecret password: hunter2 https://user:pass@example.com sk-abcdefghijk123456 ghp_abcdefgh12345678",
  );
  assert(secretText.includes("••••"), "redaction masks with bullets");
  for (const leaked of ["abcdef123456", "supersecret", "hunter2", "user:pass", "sk-abcdefghijk123456", "ghp_abcdefgh12345678"]) {
    assert(!secretText.includes(leaked), "redaction hides " + leaked + ": " + secretText);
  }
  const redactedRow = recall.redactRecallResult(customRow);
  assert(redactedRow.text.includes("••••") && !redactedRow.text.includes("abcdefghijk123456") && !redactedRow.toolArgs.includes("abcdefghijk123456"), "redactRecallResult masks text and toolArgs");
  const exportJson = recall.buildRecallExport([customRow], { format: "json", query: "quartz", filters: { kind: "custom" }, exportedAt: "2026-01-01T00:00:00.000Z" });
  assert(!exportJson.includes("abcdefghijk123456") && exportJson.includes("••••"), "JSON export is redacted");
  const parsedExport = JSON.parse(exportJson);
  assert(parsedExport.redacted === true && parsedExport.count === 1 && parsedExport.results[0].customType === "nook-note" && parsedExport.filters.kind === "custom", "JSON export metadata");
  const exportMd = recall.buildRecallExport([customRow], { format: "md", query: "quartz", filters: { kind: "custom" }, exportedAt: "2026-01-01T00:00:00.000Z" });
  assert(exportMd.startsWith("# Recall trail") && exportMd.includes("Redacted") && exportMd.includes("nook-note") && !exportMd.includes("abcdefghijk123456"), "Markdown export is redacted and structured");

  // Schema v1 database is rebuilt automatically on open.
  const legacyDbPath = path.join(root, "legacy-recall.db");
  const legacy = new DatabaseSync(legacyDbPath);
  legacy.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE sessions (session_path TEXT PRIMARY KEY, session_id TEXT, title TEXT, cwd TEXT, created_at TEXT, updated_at TEXT, mtime_ms REAL DEFAULT 0, size INTEGER DEFAULT 0, offset INTEGER DEFAULT 0, tail TEXT DEFAULT '', indexed_at INTEGER);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_path TEXT NOT NULL, entry_id TEXT NOT NULL, role TEXT NOT NULL, timestamp TEXT, text TEXT NOT NULL, tool_name TEXT, tool_call_id TEXT, cwd TEXT, UNIQUE(session_path, entry_id));
    INSERT INTO meta(key, value) VALUES('schema_version', '1');
    INSERT INTO sessions(session_path, session_id, title, cwd) VALUES('/old.jsonl', 'old', 'Old', '/tmp/proj');
    INSERT INTO messages(session_path, entry_id, role, text) VALUES('/old.jsonl', 'old-1', 'user', 'stale v1 row');
  `);
  legacy.close();
  const upgraded = recall.openRecallDb(legacyDbPath);
  const upgradedCols = (upgraded.prepare("PRAGMA table_info(messages)").all() || []).map((row) => String(row?.name || ""));
  assert(upgradedCols.includes("kind") && upgradedCols.includes("custom_type"), "v1 db gains v2 columns on open");
  assert(Number((upgraded.prepare("SELECT COUNT(*) AS count FROM messages").get() || {}).count || 0) === 0, "v1 rows cleared for rebuild");
  assert(String((upgraded.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() || {}).value || "") === "2", "v1 db meta upgraded to 2");
  const upgradedStats = recall.scanRecall(upgraded, { sessionRoot, dbPath: legacyDbPath });
  assert(upgradedStats.messages === 10, "rebuilt v2 index has structured rows: " + upgradedStats.messages);
  recall.closeRecallDb(upgraded);

  // Incremental append only reads new bytes; no duplicates on rescan.
  appendFileSync(
    sessionFile,
    JSON.stringify({
      type: "message",
      id: "u3",
      parentId: "si1",
      timestamp: "2026-01-01T00:01:00.000Z",
      message: { role: "user", content: [{ type: "text", text: "A brand new emerald marker" }] },
    }) + "\n",
  );
  const stats2 = recall.scanRecall(db, { sessionRoot, dbPath });
  assert(stats2.messages === 11, "incremental append indexed: " + stats2.messages);
  assert(recall.searchRecall(db, { query: "emerald", limit: 10 }).length === 1, "appended message searchable");
  const stats3 = recall.scanRecall(db, { sessionRoot, dbPath });
  assert(stats3.messages === 11, "rescan without changes adds no duplicates");
  const stats4 = recall.scanRecall(db, { sessionRoot, dbPath, full: true });
  assert(stats4.messages === 11, "full reindex rebuilds rows: " + stats4.messages);
  recall.closeRecallDb(db);

  const db2 = recall.openRecallDb(dbPath);
  rmSync(sessionFile);
  const stats5 = recall.scanRecall(db2, { sessionRoot, dbPath });
  assert(stats5.sessions === 0 && stats5.messages === 0, "removed session pruned");

  // A 25+ MB session is indexed with truncation per entry and stays fast.
  const bigFile = path.join(ws, "2026-01-02T00-00-00-000Z_large.jsonl");
  const bigText = "LARGE_HEAD_MARKER " + "lorem ipsum dolor sit amet ".repeat(900000);
  writeFileSync(
    bigFile,
    [
      JSON.stringify({ type: "session", version: 3, id: "large-session", timestamp: "2026-01-02T00:00:00.000Z", cwd: "/tmp/proj" }),
      JSON.stringify({
        type: "message",
        id: "large-1",
        parentId: null,
        timestamp: "2026-01-02T00:00:01.000Z",
        message: { role: "user", content: [{ type: "text", text: bigText }] },
      }),
    ].join("\n") + "\n",
  );
  const largeStart = Date.now();
  const statsLarge = recall.scanRecall(db2, { sessionRoot, dbPath });
  const largeMs = Date.now() - largeStart;
  const largeHits = recall.searchRecall(db2, { query: "LARGE_HEAD_MARKER", limit: 5 });
  assert(statsLarge.messages === 1 && largeHits.length === 1, "large session indexed and searchable");
  assert(largeHits[0].text.length <= 4100 && largeMs < 5000, "large entry truncated to result cap; scan " + largeMs + "ms");
  console.log("RECALL_LARGE_INFO", JSON.stringify({ bytes: bigText.length, ms: largeMs }));
  recall.closeRecallDb(db2);
  console.log("RECALL_INDEXER_OK");
} finally {
  rmSync(root, { recursive: true, force: true });
}
