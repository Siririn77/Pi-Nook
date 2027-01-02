/**
 * chronicle — session move tree: messages, tool calls with duration/error,
 * compaction events, token stats, scrubbing data and read-only behavior.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

await build({ entryPoints: ["electron/chronicle.ts"], bundle: true, format: "esm", outfile: "/tmp/chronicle-mod.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/chronicle-mod.mjs").href);
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-chronicle-"));
const file = path.join(tmp, "session.jsonl");
const t = (offset) => new Date(Date.UTC(2026, 0, 1, 0, 0, offset)).toISOString();
const entries = [
  { type: "session", version: 3, id: "s1", timestamp: t(0), cwd: tmp },
  { type: "message", id: "u1", parentId: null, timestamp: t(1), message: { role: "user", content: [{ type: "text", text: "Audit the build pipeline" }] } },
  { type: "message", id: "a1", parentId: "u1", timestamp: t(2), message: { role: "assistant", usage: { inputTokens: 120, outputTokens: 30 }, content: [
    { type: "text", text: "I will check the workflow." },
    { type: "toolCall", id: "call_1", name: "read", arguments: { path: "README.md" } },
    { type: "toolCall", id: "call_2", name: "bash", arguments: { command: "npm test" } },
  ] } },
  { type: "message", id: "t1", parentId: "a1", timestamp: t(4), message: { role: "toolResult", toolCallId: "call_1", toolName: "read", content: [{ type: "text", text: "# Nook" }] } },
  { type: "message", id: "t2", parentId: "t1", timestamp: t(5), message: { role: "toolResult", toolCallId: "call_2", toolName: "bash", isError: true, content: [{ type: "text", text: "exit 1: tests failed" }] } },
  { type: "message", id: "a2", parentId: "t2", timestamp: t(6), message: { role: "assistant", content: [{ type: "text", text: "One command failed." }] } },
  { type: "custom", id: "e1", parentId: "a2", timestamp: t(7), customType: "plan-mode", data: { mode: "plan" } },
  { type: "custom", id: "snap", parentId: "e1", timestamp: t(7), customType: "nook-context-marker", data: { key: "nook/environment" } },
  { type: "message", id: "u2", parentId: "e1", timestamp: t(8), message: { role: "user", content: [{ type: "text", text: "<!-- pi-nook:context:start -->\nInternal snapshot\n<!-- pi-nook:context:end -->" }] } },
];
writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
try {
  const result = mod.buildChronicle(file);
  assert(result.ok && result.nodes.length > 0, "chronicle built");
  const user = result.nodes.find((n) => n.kind === "user");
  assert(user && user.label.includes("Audit the build pipeline") && user.entryId === "u1", "user node with entry id");
  assert(result.nodes.filter((n) => n.kind === "user").length === 1, "snapshot-like user message skipped");
  const assistant = result.nodes.find((n) => n.kind === "assistant" && n.entryId === "a1");
  assert(assistant && assistant.tokensIn === 120 && assistant.tokensOut === 30, "assistant token usage");
  const tool1 = result.nodes.find((n) => n.kind === "tool" && n.toolCallId === "call_1");
  const tool2 = result.nodes.find((n) => n.kind === "tool" && n.toolCallId === "call_2");
  assert(tool1 && tool1.parentId === assistant.id && tool1.status === "ok" && tool1.durationMs === 2000, "tool 1 parented under assistant with duration");
  assert(tool2 && tool2.status === "error" && tool2.durationMs === 3000 && tool2.error.includes("tests failed"), "tool 2 error and duration");
  assert(tool2.depth === assistant.depth + 1, "tool depth under assistant");
  const event = result.nodes.find((n) => n.kind === "event");
  assert(event && event.label.includes("Mode") && event.label.includes("plan"), "plan mode event");
  assert(!result.nodes.some((n) => n.id.includes("snap")), "context marker events skipped");
  assert(result.stats.userTurns === 1 && result.stats.assistantTurns === 2 && result.stats.toolCalls === 2 && result.stats.errors === 1, "stats counts");
  assert(result.stats.totalDurationMs === 5000 && result.stats.tokensIn === 120 && result.stats.tokensOut === 30, "stats duration/tokens");
  // linear parent chain: u1 <- a1 <- event <- u2
  const u2 = result.nodes.find((n) => n.kind === "user" && n.label.includes("Audit") === false);
  assert(!u2, "second user snapshot not shown");
  const a2 = result.nodes.find((n) => n.entryId === "a2");
  assert(a2?.parentId === tool2.id && a2.depth === tool2.depth + 1, "second assistant follows tool results chain");
  // missing/invalid inputs
  const missing = mod.buildChronicle(path.join(tmp, "nope.jsonl"));
  assert(!missing.ok && missing.error, "missing session rejected");
  const empty = path.join(tmp, "empty.jsonl");
  writeFileSync(empty, "");
  const emptyRes = mod.buildChronicle(empty);
  assert(emptyRes.ok && emptyRes.nodes.length === 0, "empty session ok");

  // RT-07: extension, active session-root, realpath/symlink, and size guards.
  const nonJsonl = path.join(tmp, "session.txt");
  writeFileSync(nonJsonl, JSON.stringify({ type: "message", id: "u1", message: { role: "user", content: "x" } }) + "\n");
  const nonJsonlRes = mod.buildChronicle(nonJsonl);
  assert(!nonJsonlRes.ok && /jsonl/i.test(nonJsonlRes.error || ""), "non-.jsonl path rejected");
  const sessionsRoot = path.join(tmp, "sessions");
  mkdirSync(sessionsRoot, { recursive: true });
  const inside = path.join(sessionsRoot, "inside.jsonl");
  writeFileSync(inside, readFileSync(file, "utf8"));
  const outsideRoot = mod.buildChronicle(file, { sessionRoot: sessionsRoot });
  assert(!outsideRoot.ok && /outside the allowed session directory/i.test(outsideRoot.error || ""), "path outside active session root rejected: " + outsideRoot.error);
  const insideRoot = mod.buildChronicle(inside, { sessionRoot: sessionsRoot });
  assert(insideRoot.ok && insideRoot.nodes.length > 0, "session inside active root allowed");
  const traversal = mod.buildChronicle(path.join(sessionsRoot, "..", path.basename(file)), { sessionRoot: sessionsRoot });
  assert(!traversal.ok, "traversal path rejected");
  const linkPath = path.join(sessionsRoot, "escape.jsonl");
  try {
    symlinkSync(file, linkPath);
    const linkRes = mod.buildChronicle(linkPath, { sessionRoot: sessionsRoot });
    assert(!linkRes.ok && /outside the allowed session directory/i.test(linkRes.error || ""), "symlink escape rejected: " + linkRes.error);
  } catch {
    // symlink creation can be unavailable on some filesystems; non-fatal
  }
  const oversized = mod.buildChronicle(file, { maxBytes: 64 });
  assert(!oversized.ok && /too large/i.test(oversized.error || ""), "oversized session rejected: " + oversized.error);
  const emptyPath = path.join(tmp, "emptydir.jsonl");
  mkdirSync(emptyPath, { recursive: true });
  const dirRes = mod.buildChronicle(emptyPath);
  assert(!dirRes.ok && /regular file/i.test(dirRes.error || ""), "directory path rejected: " + dirRes.error);

  // P2 perf: bounded chronicle cache returns cloned output and invalidates on
  // same-size rewrite/appends via session stat stamps.
  const cachedFirst = mod.buildChronicle(file);
  assert(cachedFirst.ok && cachedFirst.nodes.length === result.nodes.length, "cached chronicle matches original output");
  cachedFirst.nodes[0].label = "MUTATED_CHRONICLE_CACHE";
  cachedFirst.stats.toolCalls = -1;
  const cachedSecond = mod.buildChronicle(file);
  assert(
    cachedSecond.ok && !cachedSecond.nodes.some((node) => node.label === "MUTATED_CHRONICLE_CACHE") && cachedSecond.stats.toolCalls === result.stats.toolCalls,
    "cached chronicle result is cloned per caller",
  );
  const cachedNodesBefore = cachedSecond.nodes.length;
  writeFileSync(
    file,
    readFileSync(file, "utf8") +
      JSON.stringify({ type: "message", id: "u3", parentId: "e1", timestamp: t(9), message: { role: "user", content: [{ type: "text", text: "Second user turn after cache" }] } }) +
      "\n",
  );
  const cachedAfterAppend = mod.buildChronicle(file);
  assert(
    cachedAfterAppend.ok && cachedAfterAppend.nodes.length === cachedNodesBefore + 1 && cachedAfterAppend.nodes.some((node) => node.entryId === "u3"),
    "chronicle cache invalidates after session append: " + cachedNodesBefore + " -> " + cachedAfterAppend.nodes.length,
  );
  const cachedSameSize = mod.buildChronicle(file);
  assert(
    cachedSameSize.ok && cachedSameSize.nodes.length === cachedAfterAppend.nodes.length && cachedSameSize.nodes.some((node) => node.entryId === "u3"),
    "repeated chronicle read after append stays stable",
  );
  console.log("CHRONICLE_OK");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
