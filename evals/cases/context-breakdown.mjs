/**
 * context-breakdown — unit contract for the pure context breakdown calculator,
 * read-only session extraction (path guard, corrupt lines, tail bounds,
 * reconciliation, no content leaks) and IPC/preload/UI wiring.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let failures = 0;
const ok = (cond, message) => {
  if (cond) {
    console.log("OK", message);
  } else {
    failures += 1;
    console.log("FAIL", message);
  }
};
const closeEnough = (a, b, epsilon = 0.25) => Math.abs(a - b) <= epsilon;

const tmp = mkdtempSync(path.join(os.tmpdir(), "context-breakdown-unit-"));
try {
  await build({
    entryPoints: ["src/lib/context-breakdown.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "context-breakdown-lib.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["electron/context-breakdown.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "context-breakdown-backend.mjs"),
    platform: "node",
  });
  const lib = await import(pathToFileURL(path.join(tmp, "context-breakdown-lib.mjs")).href);
  const backend = await import(pathToFileURL(path.join(tmp, "context-breakdown-backend.mjs")).href);

  // -------------------------------------------------------------------------
  // 1. Pure estimation helpers + constants + formatting
  // -------------------------------------------------------------------------
  ok(lib.estimateTextTokens("a".repeat(400)) === 100, "estimateTextTokens uses chars/4");
  ok(lib.estimateTextTokens("") === 0 && lib.estimateTextTokens(null) === 0, "empty text estimates 0");
  ok(
    lib.estimateJsonTokens({ a: 1 }) === lib.estimateTextTokens(JSON.stringify({ a: 1 })),
    "estimateJsonTokens serializes JSON deterministically",
  );
  ok(lib.estimateImageTokens(2) === 2400 && lib.ESTIMATED_IMAGE_TOKENS === 1200, "images use fixed 1200-token estimate");
  ok(
    lib.estimateMessageTokens({
      role: "user",
      content: [{ type: "text", text: "x".repeat(400) }, { type: "image" }],
    }) === 1300,
    "estimateMessageTokens counts user text + image",
  );
  const assistantEstimate = lib.estimateMessageTokens({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "t".repeat(400) },
      { type: "text", text: "a".repeat(400) },
      { type: "toolCall", name: "read", arguments: { path: "file.txt" } },
    ],
  });
  ok(assistantEstimate >= 200, `estimateMessageTokens counts assistant thinking/text/toolCall (${assistantEstimate})`);
  ok(
    lib.estimateMessageTokens({ role: "bashExecution", command: "echo hi", output: "hi".repeat(100) }) ===
      Math.ceil(("echo hi".length + 200) / 4),
    "estimateMessageTokens counts bash command + output",
  );
  ok(
    lib.estimateMessageTokens({ role: "bashExecution", command: "echo hi", output: "hi".repeat(100), excludeFromContext: true }) === 0,
    "bashExecution excludeFromContext estimates 0",
  );
  ok(
    lib.estimateToolCatalogTokens(["read", "bash"]) ===
      lib.DEFAULT_TOOL_CATALOG_HEADER_TOKENS + 2 * lib.DEFAULT_TOOL_DEFINITION_TOKENS,
    "tool catalog name-only estimate is deterministic",
  );
  ok(
    lib.estimateToolSchemaTokens({ name: "read", description: "d".repeat(400), parameters: { type: "object" } }) > 100,
    "tool schema serialization is counted",
  );
  ok(lib.formatTokenCount(1234567) === "1,234,567", "formatTokenCount groups thousands");
  ok(lib.formatTokenCount(-5) === "-5" && lib.formatTokenCount(NaN) === "—", "formatTokenCount handles edge values");
  ok(lib.formatPercent(12.34) === "12.3%" && lib.formatPercent(50, 0) === "50%", "formatPercent formats digits");
  ok(lib.formatPercent(NaN) === "—", "formatPercent handles NaN");
  ok(lib.CONTEXT_BUCKET_IDS.length === 7, "seven bucket ids including residual");
  for (const id of ["system", "tools", "memory", "messages", "tool_outputs", "attachments", "other"]) {
    ok(Boolean(lib.CONTEXT_BUCKET_META[id]?.label && lib.CONTEXT_BUCKET_META[id]?.color), `bucket meta exists for ${id}`);
  }

  // -------------------------------------------------------------------------
  // 2. Pure calculator: budget model, percentages, buffers, rounding
  // -------------------------------------------------------------------------
  const raw = { system: 1000, tools: 2000, memory: 3000, messages: 4000, tool_outputs: 5000, attachments: 1000 };
  const estimated = lib.buildContextBreakdown({
    contextWindow: 100000,
    raw,
    compaction: { enabled: true, reserveTokens: 10000 },
    generatedAt: "2026-02-01T00:00:00.000Z",
  });
  const bucketSum = estimated.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0);
  const percentSum =
    estimated.buckets.reduce((sum, bucket) => sum + bucket.percent, 0) +
    estimated.freePercent +
    estimated.autocompactBufferPercent;
  ok(estimated.usedTokens === 16000 && bucketSum === 16000, "estimated buckets sum to usedTokens");
  ok(estimated.source === "estimated", "no usage snapshot yields source estimated");
  ok(estimated.usedPercent === 16, "usedPercent is relative to context window");
  ok(estimated.freeTokens === 74000 && estimated.autocompactBuffer === 10000, "free space excludes buffer");
  ok(estimated.usedTokens + estimated.freeTokens + estimated.autocompactBuffer === 100000, "used + free + buffer = window");
  ok(closeEnough(percentSum, 100), `bucket + free + buffer percentages sum to ~100 (${percentSum})`);
  ok(estimated.compactionLimit === 90000 && estimated.autocompactEnabled === true, "compaction limit derives from reserve");
  ok(estimated.buckets.length === 6 && estimated.buckets.every((bucket) => bucket.estimated === true), "core buckets present and marked estimated");
  ok(estimated.buckets.every((bucket) => bucket.label && bucket.color && typeof bucket.percent === "number"), "buckets carry label/color/percent");
  ok(estimated.generatedAt === "2026-02-01T00:00:00.000Z", "generatedAt passthrough");

  const defaultBuffer = lib.buildContextBreakdown({ contextWindow: 200000, raw: { system: 1000 } });
  ok(
    defaultBuffer.autocompactBuffer === 16384 && defaultBuffer.freeTokens === 182616,
    "missing compaction settings use Pi default reserve (16384)",
  );

  const disabledCompaction = lib.buildContextBreakdown({
    contextWindow: 100000,
    raw: { system: 1000 },
    compaction: { enabled: false, reserveTokens: 16384 },
  });
  ok(
    disabledCompaction.autocompactBuffer === 0 &&
      disabledCompaction.freeTokens === 99000 &&
      disabledCompaction.autocompactEnabled === false,
    "auto-compaction off reserves 0 and frees the full remaining window",
  );

  const clampedBuffer = lib.buildContextBreakdown({
    contextWindow: 8000,
    raw: { system: 1000 },
    compaction: { enabled: true, reserveTokens: 16384 },
  });
  ok(clampedBuffer.autocompactBuffer === 8000 && clampedBuffer.freeTokens === 0, "reserve is clamped to the context window");

  const zeroWindow = lib.buildContextBreakdown({ contextWindow: 0, raw: { system: 100 } });
  ok(
    zeroWindow.contextWindow === 0 &&
      zeroWindow.usedPercent === 0 &&
      zeroWindow.freeTokens === 0 &&
      zeroWindow.autocompactBuffer === 0,
    "zero context window is safe (no NaN/divide by zero)",
  );

  const rounded = lib.buildContextBreakdown({ contextWindow: 30000, raw: { system: 1000 } });
  ok(rounded.usedPercent === 3.3 && rounded.buckets[0].percent === 3.3, "percentages round to 0.1%");

  // -------------------------------------------------------------------------
  // 3. Reconciliation: residual, scaling, actual/mixed/estimated sources
  // -------------------------------------------------------------------------
  const residual = lib.reconcileContextBreakdown(estimated, 20000);
  const residualSum = residual.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0);
  const other = residual.buckets.find((bucket) => bucket.id === "other");
  ok(residual.usedTokens === 20000 && residualSum === 20000, "reconcile adds residual to match actual used");
  ok(residual.source === "mixed", "actual usage + estimated buckets -> mixed");
  ok(other && other.tokens === 4000 && other.items?.length >= 1, "residual is visible in the other bucket");
  ok(residual.freeTokens === 70000 && residual.autocompactBuffer === 10000, "reconcile recomputes free space");

  const itemBuckets = [
    {
      id: "messages",
      tokens: 4000,
      estimated: true,
      items: [
        { label: "User messages", tokens: 1000 },
        { label: "Assistant messages", tokens: 2000 },
        { label: "Thinking", tokens: 1000 },
      ],
    },
    { id: "tool_outputs", tokens: 2000, estimated: true, items: [{ label: "read", tokens: 2000 }] },
    { id: "memory", tokens: 2000, estimated: true, items: [{ label: "Memory snapshot", tokens: 2000 }] },
  ];
  const scaled = lib.buildContextBreakdown({
    contextWindow: 100000,
    usedTokens: 4000,
    buckets: itemBuckets,
    compaction: { enabled: true, reserveTokens: 10000 },
  });
  const scaledSum = scaled.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0);
  ok(scaled.usedTokens === 4000 && scaledSum === 4000, "over-estimated buckets scale down to exact usage");
  ok(scaled.source === "mixed", "scaled estimate is marked mixed");
  ok(scaled.freeTokens === 86000, "scaled reconciliation keeps budget partition");
  let itemsMatch = true;
  for (const bucket of scaled.buckets) {
    if (!bucket.items || bucket.items.length === 0) continue;
    const sum = bucket.items.reduce((total, item) => total + item.tokens, 0);
    if (sum !== bucket.tokens) itemsMatch = false;
  }
  ok(itemsMatch, "scaled bucket items are rescaled to match bucket tokens");

  const actualOnly = lib.buildContextBreakdown({ contextWindow: 100000, usedTokens: 5000, compaction: { enabled: false } });
  ok(
    actualOnly.source === "actual" &&
      actualOnly.usedTokens === 5000 &&
      actualOnly.buckets.find((bucket) => bucket.id === "other")?.tokens === 5000,
    "actual usage without bucket estimates yields source actual + residual",
  );

  const usageShape = lib.buildContextBreakdown({
    contextWindow: 100000,
    usage: { tokens: 25000 },
    raw: { system: 1000, tools: 2000 },
  });
  ok(usageShape.usedTokens === 25000 && usageShape.source === "mixed", "usage.tokens reconciles raw estimates");
  ok(usageShape.buckets.find((bucket) => bucket.id === "other")?.tokens === 22000, "usage residual lands in other");

  const usageEstimated = lib.buildContextBreakdown({
    usage: { tokens: 12345, contextWindow: 50000, estimated: true },
  });
  ok(
    usageEstimated.contextWindow === 50000 &&
      usageEstimated.usedTokens === 12345 &&
      usageEstimated.source === "estimated",
    "usage.estimated fallback stays estimated and supplies the window",
  );

  const zeroActual = lib.buildContextBreakdown({ contextWindow: 100000, usedTokens: 0, raw });
  ok(
    zeroActual.usedTokens === 0 &&
      zeroActual.buckets.every((bucket) => bucket.tokens === 0) &&
      zeroActual.source === "actual",
    "actual zero usage zeroes buckets",
  );

  const unchanged = lib.reconcileContextBreakdown(estimated, null);
  ok(unchanged.usedTokens === estimated.usedTokens && unchanged.source === estimated.source, "reconcile null keeps breakdown");

  // -------------------------------------------------------------------------
  // 4. Backend session extraction fixture
  // -------------------------------------------------------------------------
  const agentDir = path.join(tmp, "agent");
  const workspace = path.join(tmp, "workspace");
  const sessionRoot = path.join(agentDir, "sessions");
  const sessionDir = path.join(sessionRoot, "--workspace--");
  mkdirSync(path.join(agentDir, "memory"), { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(path.join(agentDir, "memory", "soul.md"), "Soul document content. ".repeat(80));
  writeFileSync(path.join(agentDir, "memory", "01-user.md"), "User document content. ".repeat(60));
  writeFileSync(path.join(agentDir, "AGENTS.md"), "Agent instructions. ".repeat(80));
  writeFileSync(path.join(workspace, "AGENTS.md"), "Workspace agents. ".repeat(100));
  writeFileSync(path.join(workspace, "PROJECT-MAP.md"), "Project map. ".repeat(100));

  const sessionPath = path.join(sessionDir, "2026-02-01T00-00-00-000Z_s1.jsonl");
  const lines = [
    { type: "session", version: 3, id: "s1", timestamp: "2026-02-01T00:00:00.000Z", cwd: workspace },
    { type: "model_change", id: "m1", parentId: null, timestamp: "2026-02-01T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
    { type: "thinking_level_change", id: "t1", parentId: "m1", timestamp: "2026-02-01T00:00:00.002Z", thinkingLevel: "off" },
    {
      type: "custom_message",
      id: "c1",
      parentId: "t1",
      timestamp: "2026-02-01T00:00:00.003Z",
      customType: "nook-context",
      display: false,
      details: { key: "nook/memory_context", hash: "mem-hash" },
      content: `<!-- pi-nook:context:nook/memory_context:start -->\nMemory snapshot ${"m".repeat(800)}\n<!-- pi-nook:context:nook/memory_context:end -->`,
    },
    {
      type: "custom_message",
      id: "c2",
      parentId: "c1",
      timestamp: "2026-02-01T00:00:00.004Z",
      customType: "nook-context",
      display: false,
      details: { key: "nook/project_context", hash: "proj-hash" },
      content: `Project docs ${"p".repeat(1200)}`,
    },
    {
      type: "custom",
      id: "marker",
      parentId: "c2",
      timestamp: "2026-02-01T00:00:00.005Z",
      customType: "nook-context-marker",
      data: { key: "nook/project_context", hash: "proj-hash" },
    },
    {
      type: "message",
      id: "u1",
      parentId: "marker",
      timestamp: "2026-02-01T00:00:00.006Z",
      message: {
        role: "user",
        timestamp: 1769904000006,
        content: [
          { type: "text", text: `Hello SECRET_MARKER_X ${"u".repeat(400)}` },
          { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
        ],
      },
    },
    {
      type: "message",
      id: "orphan",
      parentId: "u1",
      timestamp: "2026-02-01T00:00:00.007Z",
      message: { role: "user", content: [{ type: "text", text: `ORPHAN_SECRET ${"o".repeat(4000)}` }] },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "2026-02-01T00:00:00.008Z",
      message: {
        role: "assistant",
        stopReason: "stop",
        timestamp: 1769904000008,
        usage: { input: 4000, output: 1000, cacheRead: 0, cacheWrite: 0, totalTokens: 5000 },
        content: [
          { type: "thinking", thinking: `Think ${"k".repeat(800)}` },
          { type: "text", text: `Answer ${"a".repeat(400)}` },
          { type: "toolCall", id: "call-read", name: "read", arguments: { path: "a.txt" } },
          { type: "toolCall", id: "call-bash", name: "bash", arguments: { command: "ls -la" } },
        ],
      },
    },
    {
      type: "message",
      id: "tr1",
      parentId: "a1",
      timestamp: "2026-02-01T00:00:00.009Z",
      message: {
        role: "toolResult",
        toolCallId: "call-read",
        toolName: "read",
        content: [{ type: "text", text: `TOOL_OUTPUT_SECRET ${"r".repeat(2000)}` }],
      },
    },
    {
      type: "message",
      id: "tr2",
      parentId: "tr1",
      timestamp: "2026-02-01T00:00:00.010Z",
      message: {
        role: "toolResult",
        toolCallId: "call-bash",
        toolName: "bash",
        content: [{ type: "text", text: `BASH ${"b".repeat(1000)}` }],
      },
    },
    {
      type: "message",
      id: "a2",
      parentId: "tr2",
      timestamp: "2026-02-01T00:00:00.011Z",
      message: {
        role: "assistant",
        stopReason: "stop",
        timestamp: 1769904000011,
        usage: { input: 6000, output: 2000, cacheRead: 0, cacheWrite: 0, totalTokens: 8000 },
        content: [{ type: "text", text: `Final ${"f".repeat(200)}` }],
      },
    },
  ];
  const rawLines = lines.map((line) => JSON.stringify(line));
  // Insert a corrupt line in the middle and an unfinished line at the end.
  rawLines.splice(7, 0, "{this is not json");
  rawLines.push('{"type":"message","id":"partial"');
  writeFileSync(sessionPath, rawLines.join("\n") + "\n");

  const sessionResult = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath,
    cwd: workspace,
    contextWindow: 128000,
    compaction: { enabled: true, reserveTokens: 16384 },
    now: "2026-02-02T00:00:00.000Z",
  });
  const serialized = JSON.stringify(sessionResult);
  ok(sessionResult.contextWindow === 128000, "backend resolves context window from options");
  ok(sessionResult.source === "mixed", "backend reconciles session usage to mixed source");
  ok(sessionResult.usedTokens === 8000, `backend uses last assistant usage from session (${sessionResult.usedTokens})`);
  ok(
    sessionResult.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0) === sessionResult.usedTokens,
    "backend buckets sum exactly to actual used tokens",
  );
  ok(
    sessionResult.autocompactBuffer === 16384 && sessionResult.freeTokens === 128000 - 16384 - 8000,
    "backend free/buffer partition is exact",
  );
  ok(sessionResult.generatedAt === "2026-02-02T00:00:00.000Z", "backend generatedAt uses provided timestamp");
  const bucketIds = sessionResult.buckets.map((bucket) => bucket.id);
  ok(
    ["system", "tools", "memory", "messages", "tool_outputs", "attachments"].every((id) => bucketIds.includes(id)),
    "backend returns all core bucket ids",
  );
  const memoryBucket = sessionResult.buckets.find((bucket) => bucket.id === "memory");
  const messagesBucket = sessionResult.buckets.find((bucket) => bucket.id === "messages");
  const outputsBucket = sessionResult.buckets.find((bucket) => bucket.id === "tool_outputs");
  const attachmentsBucket = sessionResult.buckets.find((bucket) => bucket.id === "attachments");
  ok(
    memoryBucket?.items?.some((item) => item.label === "Memory snapshot") &&
      memoryBucket?.items?.some((item) => item.label === "Project context snapshot"),
    "backend extracts nook-context snapshots into memory bucket",
  );
  ok(
    messagesBucket?.items?.some((item) => item.label === "User messages") &&
      messagesBucket?.items?.some((item) => item.label === "Assistant messages") &&
      messagesBucket?.items?.some((item) => item.label === "Thinking") &&
      messagesBucket?.items?.some((item) => item.label === "Tool calls"),
    "backend extracts user/assistant/thinking/tool-call sub-items",
  );
  ok(
    outputsBucket?.items?.some((item) => item.label === "read") && outputsBucket?.items?.some((item) => item.label === "bash"),
    "backend extracts tool outputs per tool",
  );
  ok((attachmentsBucket?.tokens || 0) > 0, "backend counts image attachments");
  ok(sessionResult.details?.topTools?.some((tool) => tool.name === "read"), "backend returns top tools details");
  ok(
    sessionResult.details?.counts?.userMessages === 1 &&
      sessionResult.details?.counts?.assistantMessages === 2 &&
      sessionResult.details?.counts?.toolCalls === 2 &&
      sessionResult.details?.counts?.toolResults === 2 &&
      sessionResult.details?.counts?.thinkingBlocks === 1 &&
      sessionResult.details?.counts?.images === 1 &&
      sessionResult.details?.counts?.snapshots === 2,
    "backend counts match active branch (orphan branch excluded): " + JSON.stringify(sessionResult.details?.counts),
  );
  ok(sessionResult.messagesCount === 5, `messagesCount counts user/assistant/toolResult messages (${sessionResult.messagesCount})`);
  ok(
    sessionResult.warnings?.some((warning) => warning.includes("malformed session line")),
    "backend warns about corrupt session lines",
  );
  ok(!serialized.includes("SECRET_MARKER_X") && !serialized.includes("TOOL_OUTPUT_SECRET"), "backend never returns raw session content");
  ok(!serialized.includes("ORPHAN_SECRET"), "backend excludes off-branch entries");
  let backendItemsConsistent = true;
  for (const bucket of sessionResult.buckets) {
    if (!bucket.items || bucket.items.length === 0) continue;
    const sum = bucket.items.reduce((total, item) => total + item.tokens, 0);
    if (sum !== bucket.tokens) backendItemsConsistent = false;
  }
  ok(backendItemsConsistent, "reconciled backend bucket items sum to bucket tokens");

  const usageOverride = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath,
    cwd: workspace,
    contextWindow: 128000,
    usage: { tokens: 9000 },
    now: "2026-02-02T00:00:00.000Z",
  });
  ok(usageOverride.usedTokens === 9000 && usageOverride.source === "mixed", "Pi usage snapshot overrides session-derived usage");

  // -------------------------------------------------------------------------
  // 5. Path guard, missing session, fallback and corrupt/truncated reads
  // -------------------------------------------------------------------------
  const outsidePath = path.join(tmp, "outside.jsonl");
  writeFileSync(
    outsidePath,
    JSON.stringify({
      type: "custom_message",
      id: "x1",
      customType: "nook-context",
      details: { key: "nook/memory_context" },
      content: `OUTSIDE_SECRET ${"z".repeat(2000)}`,
    }) + "\n",
  );
  let guardResult = null;
  try {
    guardResult = backend.buildSessionContextBreakdown({
      agentDir,
      sessionRoot,
      sessionPath: outsidePath,
      cwd: workspace,
      contextWindow: 128000,
    });
  } catch {
    guardResult = null;
  }
  ok(Boolean(guardResult), "path guard returns a fallback instead of throwing");
  ok(guardResult?.source === "estimated", "path guard fallback is estimated");
  ok(
    /outside the allowed session directory/i.test(String(guardResult?.error || "")) &&
      guardResult?.warnings?.some((warning) => /outside the allowed session directory/i.test(warning)),
    "path guard explains refusal without reading outside files",
  );
  ok(!JSON.stringify(guardResult).includes("OUTSIDE_SECRET"), "path guard never leaks outside session content");
  ok(backend.isAllowedSessionPath(sessionRoot, sessionPath) === true, "isAllowedSessionPath accepts session under root");
  ok(backend.isAllowedSessionPath(sessionRoot, outsidePath) === false, "isAllowedSessionPath rejects outside path");
  ok(backend.isAllowedSessionPath(sessionRoot, path.join(sessionRoot, "..", "x.txt")) === false, "isAllowedSessionPath rejects non-jsonl");
  ok(backend.isAllowedSessionPath(sessionRoot, path.join(sessionRoot, "..", "escape.jsonl")) === false, "isAllowedSessionPath rejects traversal");

  const missing = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath: path.join(sessionDir, "missing.jsonl"),
    cwd: workspace,
    contextWindow: 128000,
  });
  ok(
    missing.source === "estimated" && missing.error === "Session file not found" && (missing.warnings?.length || 0) > 0,
    "missing session falls back to estimated breakdown",
  );

  const noSession = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath: null,
    cwd: workspace,
    contextWindow: 128000,
    compaction: { enabled: true, reserveTokens: 16384 },
  });
  ok(noSession.source === "estimated" && noSession.contextWindow === 128000, "no session path returns estimated breakdown");
  ok(
    (noSession.buckets.find((bucket) => bucket.id === "system")?.tokens || 0) > 0 &&
      (noSession.buckets.find((bucket) => bucket.id === "tools")?.tokens || 0) > 0 &&
      (noSession.buckets.find((bucket) => bucket.id === "memory")?.tokens || 0) > 0,
    "fallback estimates system/tools/memory from known prompts and docs",
  );
  ok(
    noSession.buckets.find((bucket) => bucket.id === "memory")?.items?.some((item) => item.label === "soul.md"),
    "fallback reads protected memory docs when no snapshot exists",
  );

  const truncated = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath,
    cwd: workspace,
    contextWindow: 128000,
    maxBytes: 900,
  });
  ok(
    truncated.warnings?.some((warning) => /large; analyzed/.test(warning)),
    "large session tail read is bounded and reports truncation: " + JSON.stringify(truncated.warnings),
  );
  ok(
    truncated.contextWindow === 128000 && truncated.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0) === truncated.usedTokens,
    "truncated tail read still returns a consistent breakdown",
  );

  // -------------------------------------------------------------------------
  // 6. Persisted compaction system prompt + kept entries
  // -------------------------------------------------------------------------
  const compactPath = path.join(sessionDir, "2026-02-03T00-00-00-000Z_compact.jsonl");
  const compactLines = [
    { type: "session", version: 3, id: "compact", timestamp: "2026-02-03T00:00:00.000Z", cwd: workspace },
    { type: "model_change", id: "m1", parentId: null, timestamp: "2026-02-03T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
    {
      type: "message",
      id: "old-user",
      parentId: "m1",
      timestamp: "2026-02-03T00:00:00.002Z",
      message: { role: "user", content: [{ type: "text", text: `OLD_SUMMARIZED_USER ${"x".repeat(4000)}` }] },
    },
    {
      type: "message",
      id: "old-assistant",
      parentId: "kept-user",
      timestamp: "2026-02-03T00:00:00.004Z",
      message: {
        role: "assistant",
        stopReason: "stop",
        usage: { input: 90000, output: 10000, totalTokens: 100000 },
        content: [{ type: "text", text: "old answer" }],
      },
    },
    {
      type: "message",
      id: "kept-user",
      parentId: "old-user",
      timestamp: "2026-02-03T00:00:00.003Z",
      message: { role: "user", content: [{ type: "text", text: "KEPT_USER_MARKER hello" }] },
    },
    {
      type: "compaction",
      id: "cp1",
      parentId: "old-assistant",
      timestamp: "2026-02-03T00:00:00.005Z",
      summary: `Compaction summary ${"s".repeat(400)}`,
      firstKeptEntryId: "kept-user",
      tokensBefore: 100000,
      systemMessage: {
        role: "system",
        content: "Base system prompt ".repeat(50),
        sections: {
          docs: "Docs pointer ".repeat(30),
          rules: "Rule ".repeat(60),
          tools_catalog: "Tool catalog ".repeat(100),
          project_context: "Project context ".repeat(100),
        },
        toolsAdded: [{ name: "read", description: "Read files ".repeat(60), parameters: { type: "object", properties: { path: { type: "string" } } } }],
        timestamp: 1769904000005,
      },
    },
    {
      type: "message",
      id: "new-user",
      parentId: "cp1",
      timestamp: "2026-02-03T00:00:00.006Z",
      message: { role: "user", content: [{ type: "text", text: "NEW_USER_AFTER_COMPACTION hi" }] },
    },
    {
      type: "message",
      id: "new-assistant",
      parentId: "new-user",
      timestamp: "2026-02-03T00:00:00.007Z",
      message: {
        role: "assistant",
        stopReason: "stop",
        usage: { input: 3000, output: 1000, totalTokens: 4000 },
        content: [{ type: "text", text: "answer after compaction" }],
      },
    },
  ];
  writeFileSync(compactPath, compactLines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const compactResult = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath: compactPath,
    cwd: workspace,
    contextWindow: 128000,
    compaction: { enabled: true, reserveTokens: 16384 },
    now: "2026-02-03T00:00:00.000Z",
  });
  const compactBuckets = Object.fromEntries(compactResult.buckets.map((bucket) => [bucket.id, bucket]));
  ok(compactResult.usedTokens === 4000, `post-compaction usage is trusted from the new assistant (${compactResult.usedTokens})`);
  ok(
    compactBuckets.system?.items?.some((item) => item.label === "Base prompt") &&
      compactBuckets.system?.items?.some((item) => item.label === "Docs pointer"),
    "persisted systemMessage sections populate the system bucket",
  );
  ok(
    compactBuckets.tools?.items?.some((item) => item.label === "Tool catalog (system section)") &&
      compactBuckets.tools?.items?.some((item) => item.label === "Tool definitions"),
    "persisted systemMessage tools_catalog + toolsAdded populate the tools bucket",
  );
  ok(
    compactBuckets.memory?.items?.some((item) => item.label === "Project context (system section)"),
    "persisted project_context section lands in the memory bucket",
  );
  ok(
    compactBuckets.messages?.items?.some((item) => item.label === "Compaction summary") &&
      compactBuckets.messages?.items?.some((item) => item.label === "User messages"),
    "compaction summary and kept messages are included",
  );
  ok(compactResult.messagesCount === 4, `compaction fixture counts kept + post-compaction messages (${compactResult.messagesCount})`);

  // -------------------------------------------------------------------------
  // 6b. Truncated tail + compaction projection
  // -------------------------------------------------------------------------
  const truncCompactPath = path.join(sessionDir, "2026-02-04T00-00-00-000Z_trunc-compact.jsonl");
  const truncCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const truncBaseLines = [
    { type: "session", version: 3, id: "trunc-compact", timestamp: "2026-02-04T00:00:00.000Z", cwd: workspace },
    { type: "model_change", id: "tm1", parentId: null, timestamp: "2026-02-04T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
    {
      type: "message",
      id: "old-summarized",
      parentId: "tm1",
      timestamp: "2026-02-04T00:00:00.002Z",
      message: { role: "user", content: [{ type: "text", text: `OLD_SUMMARIZED ${"o".repeat(3000)}` }] },
    },
    {
      type: "message",
      id: "kept-start",
      parentId: "old-summarized",
      timestamp: "2026-02-04T00:00:00.003Z",
      message: { role: "user", content: [{ type: "text", text: "KEPT_START_MARKER hello" }] },
    },
    {
      type: "message",
      id: "kept-tail",
      parentId: "kept-start",
      timestamp: "2026-02-04T00:00:00.004Z",
      message: { role: "user", content: [{ type: "text", text: `KEPT_TAIL_MARKER ${"k".repeat(240)}` }] },
    },
    {
      type: "compaction",
      id: "tcp1",
      parentId: "kept-tail",
      timestamp: "2026-02-04T00:00:00.005Z",
      summary: `COMPACT_SUMMARY_MARKER ${"s".repeat(300)}`,
      firstKeptEntryId: "kept-start",
      tokensBefore: 90000,
    },
    {
      type: "message",
      id: "post-user",
      parentId: "tcp1",
      timestamp: "2026-02-04T00:00:00.006Z",
      message: { role: "user", content: [{ type: "text", text: "POST_COMPACTION_USER hi" }] },
    },
    {
      type: "message",
      id: "post-assistant",
      parentId: "post-user",
      timestamp: "2026-02-04T00:00:00.007Z",
      message: {
        role: "assistant",
        stopReason: "stop",
        usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 600, cost: truncCost },
        content: [{ type: "text", text: "post compaction answer" }],
      },
    },
  ];
  const truncLineTexts = truncBaseLines.map((line) => JSON.stringify(line));
  const truncText = truncLineTexts.join("\n") + "\n";
  writeFileSync(truncCompactPath, truncText);
  const truncTotalBytes = Buffer.byteLength(truncText);
  const keptTailLineText = truncLineTexts[truncBaseLines.findIndex((line) => line.id === "kept-tail")];
  const keptTailOffset = Buffer.byteLength(truncText.slice(0, truncText.indexOf(keptTailLineText)));
  // Start one byte before the kept-tail line; readSessionBranch drops the partial
  // first line, so the retained tail begins at kept-tail while kept-start is cut.
  const truncMaxBytes = truncTotalBytes - keptTailOffset + 1;
  const truncResult = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath: truncCompactPath,
    cwd: workspace,
    contextWindow: 128000,
    maxBytes: truncMaxBytes,
    now: "2026-02-04T00:00:00.000Z",
  });
  const truncFull = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath: truncCompactPath,
    cwd: workspace,
    contextWindow: 128000,
    maxBytes: 1024 * 1024,
    now: "2026-02-04T00:00:00.000Z",
  });
  const truncMessages = truncResult.buckets.find((bucket) => bucket.id === "messages");
  ok(
    truncResult.messagesCount === 3 && truncFull.messagesCount === 4,
    `truncated tail keeps retained pre-compaction entries after a missing firstKeptEntryId (${truncResult.messagesCount} vs full ${truncFull.messagesCount})`,
  );
  ok(
    truncMessages?.items?.some((item) => item.label === "User messages") &&
      truncResult.warnings?.some((warning) => /large; analyzed/.test(warning)) &&
      truncResult.warnings?.some((warning) => /kept range starts before the analyzed tail/i.test(warning)),
    "truncated compaction projection reports the cut kept-range boundary: " + JSON.stringify(truncResult.warnings),
  );
  ok(
    truncResult.usedTokens === 600,
    `truncated compaction breakdown trusts the post-compaction assistant usage (${truncResult.usedTokens}/${truncResult.source})`,
  );

  // Compaction entry entirely outside the analyzed tail emits an explicit boundary warning.
  const outsideTailPath = path.join(sessionDir, "2026-02-04T00-00-00-001Z_compaction-outside.jsonl");
  const outsideLines = [
    { type: "session", version: 3, id: "outside-compact", timestamp: "2026-02-04T00:01:00.000Z", cwd: workspace },
    { type: "model_change", id: "om1", parentId: null, timestamp: "2026-02-04T00:01:00.001Z", provider: "mock", modelId: "mock-model" },
    {
      type: "message",
      id: "outside-old",
      parentId: "om1",
      timestamp: "2026-02-04T00:01:00.002Z",
      message: { role: "user", content: [{ type: "text", text: `OUTSIDE_OLD ${"o".repeat(3000)}` }] },
    },
    {
      type: "compaction",
      id: "ocp1",
      parentId: "outside-old",
      timestamp: "2026-02-04T00:01:00.003Z",
      summary: `OUTSIDE_COMPACTION_SUMMARY ${"s".repeat(300)}`,
      firstKeptEntryId: "outside-old",
      tokensBefore: 90000,
    },
    {
      type: "message",
      id: "outside-tail-user",
      parentId: "ocp1",
      timestamp: "2026-02-04T00:01:00.004Z",
      message: { role: "user", content: [{ type: "text", text: "OUTSIDE_TAIL_USER hi" }] },
    },
    {
      type: "message",
      id: "outside-tail-assistant",
      parentId: "outside-tail-user",
      timestamp: "2026-02-04T00:01:00.005Z",
      message: {
        role: "assistant",
        stopReason: "stop",
        usage: { input: 700, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 800, cost: truncCost },
        content: [{ type: "text", text: "outside tail answer" }],
      },
    },
  ];
  const outsideTexts = outsideLines.map((line) => JSON.stringify(line));
  const outsideText = outsideTexts.join("\n") + "\n";
  writeFileSync(outsideTailPath, outsideText);
  const outsideTailLine = outsideTexts[outsideLines.findIndex((line) => line.id === "outside-tail-user")];
  const outsideTailOffset = Buffer.byteLength(outsideText.slice(0, outsideText.indexOf(outsideTailLine)));
  const outsideMaxBytes = Buffer.byteLength(outsideText) - outsideTailOffset + 1;
  const outsideResult = backend.buildSessionContextBreakdown({
    agentDir,
    sessionRoot,
    sessionPath: outsideTailPath,
    cwd: workspace,
    contextWindow: 128000,
    maxBytes: outsideMaxBytes,
    now: "2026-02-04T00:01:00.000Z",
  });
  ok(
    outsideResult.messagesCount === 2 &&
      outsideResult.warnings?.some((warning) => /compaction summary/i.test(warning) && /outside the analyzed window/i.test(warning)),
    "compaction entry outside the analyzed tail emits an explicit boundary warning: " + JSON.stringify(outsideResult.warnings),
  );
  ok(
    !outsideResult.buckets.find((bucket) => bucket.id === "messages")?.items?.some((item) => item.label === "Compaction summary"),
    "compaction summary outside the tail is not fabricated",
  );

  // -------------------------------------------------------------------------
  // 6b. P2 perf: bounded breakdown cache keyed by session stat + inputs
  // -------------------------------------------------------------------------
  const cachePath = path.join(sessionDir, "2026-02-05T00-00-00-000Z_cache.jsonl");
  const cacheBaseLines = [
    { type: "session", version: 3, id: "cache-session", timestamp: "2026-02-05T00:00:00.000Z", cwd: workspace },
    {
      type: "message",
      id: "cache-u1",
      parentId: null,
      timestamp: "2026-02-05T00:00:01.000Z",
      message: { role: "user", content: [{ type: "text", text: "Cache behavior marker" }] },
    },
  ];
  writeFileSync(cachePath, cacheBaseLines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const cacheOptions = {
    agentDir,
    sessionRoot,
    sessionPath: cachePath,
    cwd: workspace,
    contextWindow: 128000,
    compaction: { enabled: true, reserveTokens: 16384 },
  };
  const cacheHit1 = backend.buildSessionContextBreakdown({ ...cacheOptions, now: "2026-03-01T00:00:00.000Z" });
  const cacheHit2 = backend.buildSessionContextBreakdown({ ...cacheOptions, now: "2026-03-02T00:00:00.000Z" });
  const withoutGeneratedAt = (result) => {
    const copy = { ...result };
    delete copy.generatedAt;
    return JSON.stringify(copy);
  };
  ok(
    cacheHit1.generatedAt === "2026-03-01T00:00:00.000Z" && cacheHit2.generatedAt === "2026-03-02T00:00:00.000Z",
    "cached breakdown recomputes generatedAt per call",
  );
  ok(withoutGeneratedAt(cacheHit1) === withoutGeneratedAt(cacheHit2), "repeated breakdown returns identical cached output");
  cacheHit1.usedTokens = -1;
  cacheHit1.buckets.length = 0;
  const cacheHit3 = backend.buildSessionContextBreakdown({ ...cacheOptions, now: "2026-03-03T00:00:00.000Z" });
  ok(
    cacheHit3.usedTokens === cacheHit2.usedTokens && cacheHit3.buckets.length === cacheHit2.buckets.length,
    "cached breakdown result is cloned per caller",
  );
  const cacheUsage = backend.buildSessionContextBreakdown({ ...cacheOptions, usage: { tokens: 12345 }, now: "2026-03-04T00:00:00.000Z" });
  ok(cacheUsage.usedTokens === 12345, "cache key includes usage input");
  const cacheCompaction = backend.buildSessionContextBreakdown({
    ...cacheOptions,
    compaction: { enabled: false },
    now: "2026-03-05T00:00:00.000Z",
  });
  ok(
    cacheCompaction.autocompactBuffer === 0 && cacheCompaction.usedTokens === cacheHit2.usedTokens,
    "cache key includes compaction input",
  );
  writeFileSync(
    cachePath,
    cacheBaseLines
      .concat([
        {
          type: "message",
          id: "cache-u2",
          parentId: "cache-u1",
          timestamp: "2026-02-05T00:00:02.000Z",
          message: { role: "user", content: [{ type: "text", text: "CACHE_INVALIDATION_NEW_MESSAGE" }] },
        },
      ])
      .map((line) => JSON.stringify(line))
      .join("\n") + "\n",
  );
  const cacheAfterEdit = backend.buildSessionContextBreakdown({ ...cacheOptions, now: "2026-03-06T00:00:00.000Z" });
  ok(
    cacheAfterEdit.messagesCount === cacheHit2.messagesCount + 1 && cacheAfterEdit.usedTokens > cacheHit2.usedTokens,
    "session file change invalidates breakdown cache: " + JSON.stringify({ before: cacheHit2.messagesCount, after: cacheAfterEdit.messagesCount }),
  );
  const beforeDocMemory = cacheAfterEdit.buckets.find((bucket) => bucket.id === "memory")?.tokens || 0;
  writeFileSync(path.join(workspace, "AGENTS.override.md"), "OVERRIDE_DOC_MARKER ".repeat(200));
  const cacheAfterDoc = backend.buildSessionContextBreakdown({ ...cacheOptions, now: "2026-03-07T00:00:00.000Z" });
  const afterDocMemory = cacheAfterDoc.buckets.find((bucket) => bucket.id === "memory")?.tokens || 0;
  ok(afterDocMemory !== beforeDocMemory, "workspace doc change invalidates breakdown cache: " + beforeDocMemory + " -> " + afterDocMemory);

  // -------------------------------------------------------------------------
  // 7. Wiring contracts (IPC, preload, types, store, CSS/theme, modal)
  // -------------------------------------------------------------------------
  const mainSource = readFileSync("electron/main.ts", "utf8");
  const preloadSource = readFileSync("electron/preload.ts", "utf8");
  const typesSource = readFileSync("src/types.ts", "utf8");
  const storeSource = readFileSync("src/state/store.ts", "utf8");
  const libSource = readFileSync("src/lib/context-breakdown.ts", "utf8");
  const backendSource = readFileSync("electron/context-breakdown.ts", "utf8");
  const mainTsx = readFileSync("src/main.tsx", "utf8");
  const breakdownCss = readFileSync("src/styles/context-breakdown.css", "utf8");
  const breakdownTsx = readFileSync("src/components/ContextBreakdown.tsx", "utf8");
  ok(
    mainSource.includes('ipcMain.handle("context:breakdown"') && mainSource.includes("buildSessionContextBreakdown"),
    "main registers context:breakdown IPC using the read-only backend",
  );
  ok(
    preloadSource.includes("context: {") &&
      preloadSource.includes('ipcRenderer.invoke("context:breakdown"') &&
      /breakdown:\s*\(payload/.test(preloadSource),
    "preload exposes window.piDesktop.context.breakdown",
  );
  ok(
    typesSource.includes("ContextBreakdownRequest") &&
      typesSource.includes("breakdown: (payload?: ContextBreakdownRequest) => Promise<ContextBreakdownResult>"),
    "types declare context breakdown API",
  );
  ok(
    storeSource.includes("loadContextBreakdown") &&
      storeSource.includes("refreshContextBreakdown") &&
      storeSource.includes("contextBreakdown"),
    "store wires contextBreakdown state and refresh actions",
  );
  const syncBranchStart = storeSource.indexOf("async function syncSessionAfterBranchCommand");
  const syncBranchBlock =
    syncBranchStart >= 0 ? storeSource.slice(syncBranchStart, storeSource.indexOf("let focusTickerId", syncBranchStart)) : "";
  ok(
    syncBranchBlock.includes("hydrateFromRpc") && !syncBranchBlock.includes("get().openSession("),
    "fork/clone rekeys the rebound active RPC instead of spawning a second openSession",
  );
  const compactionEndStart = storeSource.indexOf('case "compaction_end": {');
  const compactionEndBlock =
    compactionEndStart >= 0 ? storeSource.slice(compactionEndStart, storeSource.indexOf('case "auto_retry_start":', compactionEndStart)) : "";
  ok(
    /refreshMessages\(\)[\s\S]*refreshStats\(\)[\s\S]*compacting: false/.test(compactionEndBlock),
    "compaction_end refreshes messages/stats before releasing the compacting gate",
  );
  ok(
    storeSource.includes('typeof stateData?.isCompacting === "boolean"') &&
      storeSource.includes("compacting: isCompacting") &&
      /stateData\?\.isCompacting === "boolean"[\s\S]{0,1600}beginCompactionSettingsSnapshot/.test(storeSource),
    "hydrateFromRpc restores Pi isCompacting and begins the deferred settings snapshot",
  );
  ok(
    /compaction is in progress[\s\S]{0,1500}type: "get_state"[\s\S]{0,800}isCompacting/.test(storeSource),
    "sendPrompt reconciles compaction errors against live get_state.isCompacting",
  );
  ok(
    /compactSession: async \(\) => \{[\s\S]{0,300}get\(\)\.busy/.test(storeSource),
    "compactSession refuses to run while an agent run is busy",
  );
  const flushQueuedStart = storeSource.indexOf("flushQueuedPrompts: async");
  const flushQueuedBlock =
    flushQueuedStart >= 0 ? storeSource.slice(flushQueuedStart, storeSource.indexOf("refreshStats: async", flushQueuedStart)) : "";
  ok(
    flushQueuedBlock.includes("const restore =") && flushQueuedBlock.includes("pending.slice(index + 1)"),
    "flushQueuedPrompts restores remaining queued prompts when a send fails",
  );
  ok(
    /stopAgent: async \(\) => \{[\s\S]{0,500}state\.compacting/.test(storeSource),
    "stopAgent accepts cancelling a manual compaction",
  );
  const composerSource = readFileSync("src/components/Composer.tsx", "utf8");
  const moreMenuSource = readFileSync("src/components/MoreMenu.tsx", "utf8");
  const compactionSource = readFileSync("electron/compaction.ts", "utf8");
  ok(
    composerSource.includes("appState.busy || appState.compacting") &&
      composerSource.includes("disabled={disabled || compacting || busy}") &&
      composerSource.includes("busy || compacting"),
    "Composer disables Compact while busy and exposes Stop/Esc while compacting",
  );
  ok(
    moreMenuSource.includes("disabled={compacting || busy}"),
    "More menu disables Compact while a run is busy",
  );
  ok(
    compactionSource.includes("withFileLockSync") && compactionSource.includes("SETTINGS_LOCK_OPTIONS"),
    "compaction settings writes serialize on the shared settings.json lock",
  );
  ok(
    !/from\s+["'](?:node:|electron|react)/.test(libSource),
    "pure calculator has zero Node/Electron/React imports",
  );
  ok(
    !/from\s+["']electron["']/.test(backendSource) && !/from\s+["']\.\.\/src\/.*(?:react|store)/.test(backendSource),
    "backend has no Electron/React imports (esbuild-testable)",
  );
  ok(
    mainTsx.indexOf('import "./styles/context-breakdown.css";') >= 0 &&
      mainTsx.indexOf('import "./styles/context-breakdown.css";') < mainTsx.indexOf('import "./styles/theme-coverage.css";'),
    "context-breakdown.css loads before theme-coverage.css",
  );
  const colorLiterals = breakdownCss.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[0-9][^)]*\)/g) || [];
  ok(colorLiterals.length === 0, "context-breakdown.css uses theme variables only (no hex/rgb literals)");
  ok(
    !/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(breakdownCss),
    "context-breakdown.css avoids native thin scrollbar overrides",
  );
  ok(
    !/<select\b|<option\b/i.test(breakdownTsx),
    "ContextBreakdown UI uses no native select/option elements",
  );
  ok(
    breakdownCss.includes(".context-breakdown") &&
      breakdownTsx.includes("context-breakdown-bar") &&
      breakdownTsx.includes("context-breakdown-bucket") &&
      breakdownTsx.includes("context-breakdown-refresh"),
    "ContextBreakdown renders stable .context-breakdown* classes",
  );
  console.log("CONTEXT_BREAKDOWN_INFO", JSON.stringify({
    used: sessionResult.usedTokens,
    buckets: sessionResult.buckets.map((bucket) => [bucket.id, bucket.tokens]),
    compactUsed: compactResult.usedTokens,
  }));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (failures > 0) {
  console.log(`CONTEXT_BREAKDOWN_FAIL (${failures})`);
  process.exit(1);
}
console.log("CONTEXT_BREAKDOWN_OK");
process.exit(0);
