import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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
          { type: "toolCall", id: "call-1", name: "read", arguments: { path: "beacon.config" } },
        ],
      },
    },
    {
      type: "message",
      id: "t1",
      parentId: "a1",
      timestamp: "2026-01-01T00:00:03.000Z",
      message: { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "beacon.enabled = true\nquartz threshold 42" }] },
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
    { type: "session_info", id: "si1", parentId: "u2", timestamp: "2026-01-01T00:00:07.000Z", name: "Beacon investigation" },
    { type: "message", id: "custom-noop", parentId: "si1", message: { role: "system", content: "should not index" } },
  ];
  writeFileSync(sessionFile, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const recall = await jiti.import(new URL("../../electron/recall-indexer.ts", import.meta.url).pathname);
  const dbPath = recall.recallDbPath(agentDir);
  const db = recall.openRecallDb(dbPath);
  const progress = [];
  const stats1 = recall.scanRecall(db, { sessionRoot, dbPath, onProgress: (p) => progress.push(p) });
  assert(stats1.sessions === 1 && stats1.messages === 7, "initial scan rows: " + JSON.stringify(stats1));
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
  assert(stats2.messages === 8, "incremental append indexed: " + stats2.messages);
  assert(recall.searchRecall(db, { query: "emerald", limit: 10 }).length === 1, "appended message searchable");
  const stats3 = recall.scanRecall(db, { sessionRoot, dbPath });
  assert(stats3.messages === 8, "rescan without changes adds no duplicates");
  const stats4 = recall.scanRecall(db, { sessionRoot, dbPath, full: true });
  assert(stats4.messages === 8, "full reindex rebuilds rows: " + stats4.messages);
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
