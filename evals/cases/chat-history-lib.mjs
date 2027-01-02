/**
 * chat-history-lib — unit contract for the pure Chat History model.
 *
 * Covers visible-message filtering, user-message list building (previews,
 * attachments, images, ordinals, timestamps), filtering by text and #ordinal,
 * stats, transcript notice/tool summaries and secret redaction.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const lib = await jiti.import(new URL("../../src/lib/chat-history.ts", import.meta.url).pathname);
const attachments = await jiti.import(new URL("../../src/lib/attachments.ts", import.meta.url).pathname);
const sessionHistory = await jiti.import(new URL("../../electron/session-history.ts", import.meta.url).pathname);

let checks = 0;
const failures = [];
const ok = (cond, msg) => {
  checks += 1;
  if (!cond) failures.push(msg);
  return Boolean(cond);
};

const user1Text = `First prompt ${"very long words ".repeat(30)}`;
const messages = [
  { key: "sys-1", role: "system", content: "System rules", timestamp: 1 },
  { key: "m-1", role: "user", content: [{ type: "text", text: user1Text }], timestamp: 1000 },
  {
    key: "m-2",
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Secret chain of thought" },
      { type: "text", text: "First answer with markdown." },
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/app.ts" } },
    ],
    timestamp: 2000,
  },
  { key: "m-3", role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "file data" }], timestamp: 2100 },
  { key: "m-4", role: "compactionSummary", summary: "Compacted earlier context", content: [], timestamp: 2500 },
  {
    key: "m-5",
    role: "user",
    content: [
      { type: "text", text: attachments.formatPromptWithAttachments("Please inspect @src/a.ts and @src/b.png", [
        { name: "a.ts", path: "src/a.ts", relativePath: "src/a.ts", mimeType: "text/typescript", size: 42, kind: "text", text: "export const a = 1;" },
        { name: "b.png", path: "src/b.png", relativePath: "src/b.png", mimeType: "image/png", size: 10, kind: "image" },
      ]) },
    ],
    timestamp: 3000,
  },
  { key: "m-6", role: "assistant", content: [{ type: "text", text: "Second answer" }], timestamp: 4000 },
  { key: "m-7", role: "bashExecution", command: "echo hello", output: "hello", exitCode: 0, timestamp: 4500 },
  { key: "m-8", role: "custom", customType: "nook/custom", display: true, content: "Custom notice", timestamp: 5000 },
  { key: "m-9", role: "custom", customType: "hidden/custom", display: false, content: "Hidden notice", timestamp: 5100 },
  { key: "m-10", role: "user", content: [{ type: "image", data: "AAAA", mimeType: "image/png" }], timestamp: 6000 },
  { key: "m-11", role: "user", content: "", timestamp: 7000 },
];

const visible = lib.getChatHistoryMessages(messages);
ok(visible.map((m) => m.key).join(",") === "m-1,m-2,m-4,m-5,m-6,m-7,m-8,m-10,m-11", "visible projection excludes system/toolResult/hidden custom and keeps order");
ok(lib.isChatHistoryMessage({ key: "x", role: "user", content: "", timestamp: 0 }) && !lib.isChatHistoryMessage({ key: "x", role: "toolResult", content: "", timestamp: 0 }), "isChatHistoryMessage classifies roles");
ok(!lib.isChatHistoryMessage(null) && !lib.isChatHistoryMessage({ key: "x", role: "custom", display: false, content: "", timestamp: 0 }), "isChatHistoryMessage rejects hidden/null");
ok(lib.getChatHistoryEntryKind({ role: "user" }) === "user" && lib.getChatHistoryEntryKind({ role: "assistant" }) === "assistant" && lib.getChatHistoryEntryKind({ role: "bashExecution" }) === "notice", "entry kind mapping");

const stats = lib.getChatHistoryStats(messages);
ok(stats.total === 9 && stats.user === 4 && stats.assistant === 2 && stats.notices === 3, "stats count visible user/assistant/notices: " + JSON.stringify(stats));

const items = lib.buildChatHistoryUserItems(messages);
ok(items.length === 4 && items.map((i) => i.ordinal).join(",") === "1,2,3,4", "user items are chronologically ordinal");
ok(items[0].key === "m-1" && items[0].timestamp === 1000 && items[0].preview.endsWith("…") && items[0].preview.length <= lib.CHAT_HISTORY_PREVIEW_MAX, "first user item has timestamp and bounded preview");
ok(items[1].key === "m-5" && items[1].text === "Please inspect @src/a.ts and @src/b.png" && items[1].attachmentCount === 2, "attachment block is stripped from text and counted");
ok(items[1].preview.includes("@src/a.ts") && !items[1].preview.includes("pi_nook_attachments"), "attachment metadata does not leak into preview");
ok(items[2].key === "m-10" && items[2].text === "[image]" && items[2].imageCount === 1 && items[2].attachmentCount === 1, "image-only message gets fallback text/counts");
ok(items[3].key === "m-11" && items[3].text === "[empty message]" && items[3].attachmentCount === 0, "empty user message gets fallback text");

const longPreview = lib.truncateChatHistoryPreview("x".repeat(300), 80);
ok(longPreview.length === 80 && longPreview.endsWith("…"), "truncateChatHistoryPreview respects max and ellipsis");
ok(lib.collapseWhitespace("  a\n\t b  ") === "a b", "collapseWhitespace normalizes whitespace");

const filteredText = lib.filterChatHistoryUserItems(items, "INSPECT @SRC/A.TS");
ok(filteredText.length === 1 && filteredText[0].key === "m-5", "filter matches case-insensitive tokens");
const filteredOrdinal = lib.filterChatHistoryUserItems(items, "#3");
ok(filteredOrdinal.length === 1 && filteredOrdinal[0].key === "m-10", "filter supports #ordinal");
const filteredNone = lib.filterChatHistoryUserItems(items, "does-not-exist");
ok(filteredNone.length === 0, "filter returns empty for no match");
ok(lib.filterChatHistoryUserItems(items, "   ").length === 4, "blank query returns all items copy");
ok(lib.matchesChatHistoryQuery(items[0], "") && !lib.matchesChatHistoryQuery(items[0], "#2"), "matchesChatHistoryQuery empty/mismatch");

const body = lib.getUserMessageBody(messages[5]);
ok(body.text === "Please inspect @src/a.ts and @src/b.png" && body.attachments.length === 2 && body.images.length === 0, "getUserMessageBody extracts text/attachments/images");
ok(lib.getChatHistoryStats([]).total === 0 && lib.buildChatHistoryUserItems(null).length === 0, "null/empty inputs are safe");

ok(lib.chatHistoryNoticeText(messages[4]) === "Compacted earlier context", "compaction notice text uses summary");
ok(lib.chatHistoryNoticeText(messages[7]).includes("echo hello") && lib.chatHistoryNoticeText(messages[7]).includes("hello"), "bash notice text includes command/output");
const toolSummary = lib.summarizeChatHistoryToolCall({ name: "read", arguments: { path: "src/app.ts" } });
ok(toolSummary === "read src/app.ts", "tool call summary formats name and args: " + toolSummary);
const secretTool = lib.summarizeChatHistoryToolCall({ name: "bash", arguments: { command: "curl --token SECRET_TOKEN_VALUE" } });
ok(secretTool.startsWith("bash ") && !secretTool.includes("SECRET_TOKEN_VALUE"), "tool call summary redacts sensitive args: " + secretTool);

// ---------------------------------------------------------------------------
// Full-history search: full body beyond preview, attachment names/paths, #ordinal
// ---------------------------------------------------------------------------
const longSearchBody = `${'prefix words '.repeat(30)}UNIQUE_TAIL_TOKEN`;
const attachmentOnlyPrompt = attachments.formatPromptWithAttachments("Check the attached document", [
  {
    name: "quarterly-report.txt",
    path: "docs/quarterly-report.txt",
    relativePath: "docs/quarterly-report.txt",
    mimeType: "text/plain",
    size: 5000,
    kind: "text",
    text: "ATTACHMENT_BODY_SHOULD_NOT_BE_NEEDED_FOR_SEARCH",
  },
  { name: "screenshot.png", path: "docs/screenshot.png", relativePath: "docs/screenshot.png", mimeType: "image/png", size: 12, kind: "image" },
]);
const searchMessages = [
  { key: "u-a", role: "user", content: [{ type: "text", text: attachmentOnlyPrompt }], timestamp: 10000 },
  { key: "u-b", role: "user", content: [{ type: "text", text: longSearchBody }], timestamp: 11000 },
  { key: "u-c", role: "user", content: [{ type: "text", text: "Third user prompt" }], timestamp: 12000 },
];
const searchItems = lib.buildChatHistoryUserItems(searchMessages);
ok(searchItems.length === 3 && searchItems.map((item) => item.ordinal).join(",") === "1,2,3", "three user prompts build ordered items");
ok(
  searchItems[0].text === "Check the attached document" &&
    searchItems[0].attachmentCount === 2 &&
    searchItems[0].attachmentNames.includes("quarterly-report.txt") &&
    searchItems[0].attachmentNames.includes("screenshot.png"),
  "attachment metadata names are recorded separately from the prompt body",
);
ok(
  lib.filterChatHistoryUserItems(searchItems, "quarterly-report.txt").length === 1 &&
    lib.filterChatHistoryUserItems(searchItems, "quarterly-report.txt")[0].key === "u-a",
  "search matches attachment names not present in the prompt body",
);
ok(
  lib.filterChatHistoryUserItems(searchItems, "docs/screenshot.png").length === 1 &&
    lib.filterChatHistoryUserItems(searchItems, "SCREENSHOT.PNG").length === 1,
  "search matches attachment paths case-insensitively",
);
ok(
  lib.filterChatHistoryUserItems(searchItems, "UNIQUE_TAIL_TOKEN").length === 1 &&
    lib.filterChatHistoryUserItems(searchItems, "UNIQUE_TAIL_TOKEN")[0].key === "u-b" &&
    !searchItems[1].preview.includes("UNIQUE_TAIL_TOKEN"),
  "search matches full user body tokens beyond the preview truncation",
);
ok(
  lib.filterChatHistoryUserItems(searchItems, "#2").length === 1 &&
    lib.filterChatHistoryUserItems(searchItems, "#2")[0].key === "u-b" &&
    lib.filterChatHistoryUserItems(searchItems, "THIRD #3").length === 1,
  "search matches #ordinal combined with body tokens",
);
const searchStats = lib.getChatHistoryStats(searchMessages);
ok(searchStats.total === 3 && searchStats.user === 3, "stats count all user history messages");

// ---------------------------------------------------------------------------
// Reconcile disk history with live Pi context (key reuse + streaming append)
// ---------------------------------------------------------------------------
const diskHistory = [
  { key: "entry:u1", role: "user", content: "PRE_COMPACTION_PROMPT_ONE", timestamp: 1000 },
  { key: "entry:a1", role: "assistant", content: [{ type: "text", text: "First answer" }], timestamp: 2000 },
  { key: "entry:u2", role: "user", content: "PRE_COMPACTION_PROMPT_TWO", timestamp: 3000 },
  { key: "entry:cmp", role: "compactionSummary", summary: "Compaction summary text", content: "", timestamp: 4000 },
  { key: "entry:bs", role: "branchSummary", summary: "Branch summary text", content: "", timestamp: 4100 },
  { key: "entry:u3", role: "user", content: "Third user prompt", timestamp: 12000 },
  { key: "entry:a3", role: "assistant", content: [{ type: "text", text: "Third answer" }], timestamp: 12500 },
  { key: "entry:bash", role: "bashExecution", command: "echo hi", output: "hi", exitCode: 0, timestamp: 12600 },
];
const liveContext = [
  { key: "live-u3", role: "user", content: "Third user prompt", timestamp: 12000 },
  { key: "live-a3", role: "assistant", content: [{ type: "text", text: "Third answer" }], timestamp: 12500 },
  { key: "live-bash", role: "bashExecution", command: "echo hi", output: "hi", exitCode: 0, timestamp: 12600 },
  { key: "live-stream", role: "assistant", content: [{ type: "text", text: "Streaming…" }], timestamp: 13000, streaming: true },
];
const reconciled = lib.reconcileChatHistoryMessages(diskHistory, liveContext);
const reconciledUsers = reconciled.filter((message) => message.role === "user");
ok(
  reconciledUsers.map((message) => message.key).join(",") === "entry:u1,entry:u2,live-u3",
  "reconcile keeps pre-compaction user keys and reuses live key for shared user message: " + reconciledUsers.map((m) => m.key).join(","),
);
ok(
  reconciled.find((message) => message.key === "live-a3")?.timestamp === 12500 &&
    reconciled.find((message) => message.key === "live-bash")?.role === "bashExecution" &&
    reconciled.some((message) => message.key === "entry:cmp" && message.role === "compactionSummary") &&
    reconciled.some((message) => message.key === "entry:bs" && message.role === "branchSummary"),
  "reconcile reuses live keys for shared assistant/notice entries and keeps disk-only notices",
);
ok(
  reconciled[reconciled.length - 1]?.key === "live-stream" &&
    reconciled.filter((message) => message.key === "live-stream").length === 1,
  "reconcile appends streaming live message once at the end",
);
ok(
  reconciled.every((message, index) => reconciled.findIndex((other) => other.key === message.key) === index) &&
    reconciled.filter((message) => message.role === "user").length === 3,
  "reconcile produces unique keys and keeps every history user message",
);
ok(
  lib.reconcileChatHistoryMessages([], liveContext).map((message) => message.key).join(",") === "live-u3,live-a3,live-bash,live-stream",
  "reconcile with empty disk history falls back to live messages",
);
ok(
  lib.reconcileChatHistoryMessages(diskHistory, []).map((message) => message.key).join(",") === diskHistory.map((message) => message.key).join(","),
  "reconcile with empty live context keeps all disk history messages",
);

// ---------------------------------------------------------------------------
// Full session JSONL active-branch reader (pre-compaction, attachments, caps)
// ---------------------------------------------------------------------------
const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "nook-chat-history-lib-"));
try {
  const sessionRoot = path.join(tmpRoot, "sessions");
  const ws = path.join(tmpRoot, "workspace");
  mkdirSync(path.join(sessionRoot, "--ws--"), { recursive: true });
  mkdirSync(ws, { recursive: true });
  const baseTs = 1767225600000;
  const iso = (offsetMs) => new Date(baseTs + offsetMs).toISOString();
  const line = (entry) => `${JSON.stringify(entry)}\n`;
  const sessionPath = path.join(sessionRoot, "--ws--", "2026-01-01T00-00-00-000Z_hist.jsonl");
  const hugeImageData = "BASE64_IMAGE_DATA_MARKER".repeat(200);
  const hugeAttachmentBody = "ATTACHMENT_BODY_SECRET_MARKER".repeat(120);
  const attachmentPrompt = attachments.formatPromptWithAttachments("PRE_TWO: inspect files", [
    {
      name: "hidden-attachment-name.txt",
      path: "docs/hidden-attachment-name.txt",
      relativePath: "docs/hidden-attachment-name.txt",
      mimeType: "text/plain",
      size: hugeAttachmentBody.length,
      kind: "text",
      text: hugeAttachmentBody,
    },
  ]);
  const entries = [
    { type: "session", version: 3, id: "sess-hist", timestamp: iso(0), cwd: ws },
    { type: "model_change", id: "m1", parentId: null, timestamp: iso(1), provider: "mock", modelId: "mock-model" },
    {
      type: "message",
      id: "u1",
      parentId: "m1",
      timestamp: iso(1000),
      message: { role: "user", content: [{ type: "text", text: "PRE_ONE: first prompt" }], timestamp: baseTs + 1000 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: iso(2000),
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Short thinking for the first answer" },
          { type: "text", text: "Assistant one" },
          { type: "toolCall", id: "call-1", name: "read", arguments: { path: "README.md" } },
        ],
        timestamp: baseTs + 2000,
      },
    },
    { type: "message", id: "b1", parentId: "a1", timestamp: iso(2100), message: { role: "user", content: "ABANDONED_BRANCH_MARKER", timestamp: baseTs + 2100 } },
    {
      type: "message",
      id: "t1",
      parentId: "a1",
      timestamp: iso(2200),
      message: { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "tool output" }], isError: false, timestamp: baseTs + 2200 },
    },
    {
      type: "message",
      id: "u2",
      parentId: "t1",
      timestamp: iso(3000),
      message: {
        role: "user",
        content: [
          { type: "text", text: attachmentPrompt },
          { type: "image", data: hugeImageData, mimeType: "image/png" },
        ],
        timestamp: baseTs + 3000,
      },
    },
    {
      type: "compaction",
      id: "cmp1",
      parentId: "u2",
      timestamp: iso(3500),
      summary: "COMPACTION_SUMMARY_MARKER: summary of earlier context",
      firstKeptEntryId: "u2",
      tokensBefore: 5000,
    },
    {
      type: "message",
      id: "u3",
      parentId: "cmp1",
      timestamp: iso(4000),
      message: { role: "user", content: [{ type: "text", text: "POST_COMPACTION_PROMPT: third user" }], timestamp: baseTs + 4000 },
    },
    {
      type: "message",
      id: "a3",
      parentId: "u3",
      timestamp: iso(5000),
      message: {
        role: "assistant",
        content: [
          { type: "text", text: `${'A'.repeat(30000)}ASSISTANT_TAIL_MARKER` },
          { type: "thinking", thinking: "T".repeat(50000) },
          { type: "toolCall", id: "call-huge", name: "bash", arguments: { command: `echo ${'x'.repeat(5000)}` } },
        ],
        timestamp: baseTs + 5000,
      },
    },
    {
      type: "branch_summary",
      id: "bs1",
      parentId: "a3",
      timestamp: iso(5500),
      fromId: "b1",
      summary: "BRANCH_SUMMARY_MARKER: abandoned path summary",
    },
    {
      type: "message",
      id: "u4",
      parentId: "bs1",
      timestamp: iso(6000),
      message: { role: "user", content: [{ type: "text", text: "FOURTH_USER_MESSAGE" }], timestamp: baseTs + 6000 },
    },
  ];
  const malformedLine = '{"type":"message","id":"broken",';
  writeFileSync(sessionPath, entries.map(line).join("") + `${malformedLine}\n`);

  // Path guard: outside root / traversal / non-jsonl / missing are rejected.
  ok((await sessionHistory.getSessionHistory(sessionRoot, path.join(tmpRoot, "outside.jsonl"))) === null, "path guard rejects outside session root");
  ok((await sessionHistory.getSessionHistory(sessionRoot, path.join(sessionRoot, "..", "escape.jsonl"))) === null, "path guard rejects traversal");
  ok((await sessionHistory.getSessionHistory(sessionRoot, path.join(sessionRoot, "--ws--", "not-jsonl.txt"))) === null, "path guard rejects non-jsonl");
  ok((await sessionHistory.getSessionHistory(sessionRoot, path.join(sessionRoot, "--ws--", "missing.jsonl"))) === null, "missing session returns null");

  const hist = await sessionHistory.getSessionHistory(sessionRoot, sessionPath);
  ok(Boolean(hist) && hist.sessionId === "sess-hist" && hist.branchEntries === 10, "active branch walks parentId chain through metadata/toolResult entries: " + JSON.stringify({ branchEntries: hist?.branchEntries }));
  ok(hist.corruptLines === 1, "malformed JSONL line is skipped and counted: " + hist.corruptLines);
  const histUsers = hist.messages.filter((message) => message.role === "user");
  ok(
    histUsers.length === 4 && histUsers.map((message) => message.key).join(",") === "entry:u1,entry:u2,entry:u3,entry:u4",
    "every active-branch user message is returned including pre-compaction " + histUsers.map((m) => m.key).join(","),
  );
  ok(hist.userMessages === 4 && hist.branchEntries === 10, "history counts report all active branch user messages");
  ok(
    histUsers[0].content === "PRE_ONE: first prompt" && histUsers[2].content === "POST_COMPACTION_PROMPT: third user" && histUsers[3].content === "FOURTH_USER_MESSAGE",
    "user prompt text is returned in full without truncation",
  );
  const histU2Body = lib.getUserMessageBody(histUsers[1]);
  ok(
    histU2Body.text === "PRE_TWO: inspect files" &&
      histU2Body.attachments.length === 1 &&
      histU2Body.attachments[0].name === "hidden-attachment-name.txt" &&
      histU2Body.images.length === 1 &&
      histU2Body.images[0].data === "",
    "attachment metadata is preserved while embedded attachment body and image base64 are omitted",
  );
  const histJson = JSON.stringify(hist);
  ok(!histJson.includes("ABANDONED_BRANCH_MARKER"), "abandoned branch entry is excluded from the active branch");
  ok(!histJson.includes("BASE64_IMAGE_DATA_MARKER") && !histJson.includes("ATTACHMENT_BODY_SECRET_MARKER"), "history payload omits embedded image base64 and attachment file bodies");
  ok(histJson.includes("COMPACTION_SUMMARY_MARKER") && histJson.includes("BRANCH_SUMMARY_MARKER"), "compaction and branch summary entries are included");
  ok(
    hist.messages.some((message) => message.role === "compactionSummary" && message.key === "entry:cmp1") &&
      hist.messages.some((message) => message.role === "branchSummary" && message.key === "entry:bs1"),
    "compaction/branch summary entries keep chronological entry keys",
  );
  ok(!hist.messages.some((message) => message.role === "toolResult" || message.role === "system"), "toolResult/system entries are not projected into visible history");
  ok(hist.truncated === true, "truncated flag is set when oversized fields or images are capped");
  const assistantA3 = hist.messages.find((message) => message.key === "entry:a3");
  const a3Text = assistantA3?.content?.find?.((block) => block.type === "text")?.text || "";
  const a3Thinking = assistantA3?.content?.find?.((block) => block.type === "thinking")?.thinking || "";
  const a3Tool = assistantA3?.content?.find?.((block) => block.type === "toolCall");
  ok(
    a3Text.length <= sessionHistory.SESSION_HISTORY_MAX_ASSISTANT_TEXT_CHARS &&
      a3Text.startsWith("AAAA") &&
      !a3Text.includes("ASSISTANT_TAIL_MARKER") &&
      a3Thinking.length <= sessionHistory.SESSION_HISTORY_MAX_THINKING_CHARS &&
      (a3Tool?.arguments?.command || "").length <= sessionHistory.SESSION_HISTORY_MAX_TOOL_ARG_CHARS,
    "assistant text/thinking/tool args are capped per field",
  );
  const histItems = lib.buildChatHistoryUserItems(hist.messages);
  ok(histItems.length === 4 && histItems.map((item) => item.ordinal).join(",") === "1,2,3,4", "all history user messages become sidebar items");
  ok(
    lib.filterChatHistoryUserItems(histItems, "PRE_ONE").length === 1 &&
      lib.filterChatHistoryUserItems(histItems, "PRE_ONE")[0].key === "entry:u1",
    "search finds old pre-compaction user message body",
  );
  ok(
    lib.filterChatHistoryUserItems(histItems, "hidden-attachment-name.txt").length === 1 &&
      lib.filterChatHistoryUserItems(histItems, "hidden-attachment-name.txt")[0].ordinal === 2,
    "search finds attachment name of pre-compaction user message",
  );
  ok(lib.filterChatHistoryUserItems(histItems, "#4").length === 1 && lib.filterChatHistoryUserItems(histItems, "#4")[0].key === "entry:u4", "search by #ordinal covers full history");
  const histStats = lib.getChatHistoryStats(hist.messages);
  ok(
    histStats.user === 4 && histStats.assistant === 2 && histStats.notices === 2 && histStats.total === 8,
    "stats reflect all-history user/assistant/notice counts: " + JSON.stringify(histStats),
  );
  ok(hist.payloadBytes > 0 && hist.payloadBytes <= sessionHistory.SESSION_HISTORY_MAX_PAYLOAD_BYTES, "default payload stays within budget");

  // Incremental cache: append a new message, then a rename entry as the new leaf.
  appendFileSync(
    sessionPath,
    line({
      type: "message",
      id: "u5",
      parentId: "u4",
      timestamp: iso(7000),
      message: { role: "user", content: [{ type: "text", text: "APPENDED_FIFTH_MESSAGE" }], timestamp: baseTs + 7000 },
    }) +
      line({ type: "session_info", id: "si1", parentId: "u5", timestamp: iso(7100), name: "Renamed history session" }),
  );
  const hist2 = await sessionHistory.getSessionHistory(sessionRoot, sessionPath);
  ok(
    hist2.messages.filter((message) => message.role === "user").length === 5 &&
      hist2.messages.filter((message) => message.role === "user")[4].content === "APPENDED_FIFTH_MESSAGE" &&
      hist2.title === "Renamed history session",
    "incremental refresh reads appended bytes and walks through a session_info leaf",
  );
  ok(hist2.corruptLines === 1, "incremental refresh keeps corrupt line count stable");

  // Truncated tail recovery: an incomplete trailing line is ignored, then counted as corrupt after a newline.
  const tailPath = path.join(sessionRoot, "--ws--", "tail.jsonl");
  writeFileSync(
    tailPath,
    line({ type: "session", version: 3, id: "sess-tail", timestamp: iso(0), cwd: ws }) +
      line({ type: "message", id: "tu1", parentId: null, timestamp: iso(1), message: { role: "user", content: "TAIL_FIRST", timestamp: baseTs + 1 } }) +
      '{"type":"message","id":"trunc",',
  );
  const tail1 = await sessionHistory.getSessionHistory(sessionRoot, tailPath);
  ok(tail1 && tail1.messages.length === 1 && tail1.corruptLines === 0, "truncated trailing line is ignored without failing the read");
  appendFileSync(
    tailPath,
    `\n${line({ type: "message", id: "tu2", parentId: "tu1", timestamp: iso(2), message: { role: "user", content: "TAIL_SECOND", timestamp: baseTs + 2 } })}`,
  );
  const tail2 = await sessionHistory.getSessionHistory(sessionRoot, tailPath);
  ok(
    tail2 &&
      tail2.messages.filter((message) => message.role === "user").map((message) => message.content).join(",") === "TAIL_FIRST,TAIL_SECOND" &&
      tail2.corruptLines === 1,
    "pending truncated line resolves as corrupt when a newline arrives and later entries still parse",
  );

  // Payload budget scaling: non-user content shrinks, every user message stays intact.
  const budgetPath = path.join(sessionRoot, "--ws--", "budget.jsonl");
  const budgetEntries = [{ type: "session", version: 3, id: "sess-budget", timestamp: iso(0), cwd: ws }];
  let parent = null;
  for (let i = 1; i <= 8; i += 1) {
    const userId = `bu${i}`;
    budgetEntries.push({
      type: "message",
      id: userId,
      parentId: parent,
      timestamp: iso(i * 10000),
      message: { role: "user", content: [{ type: "text", text: `BUDGET_USER_${i}: full user prompt body` }], timestamp: baseTs + i * 10000 },
    });
    parent = userId;
    for (let j = 1; j <= 8; j += 1) {
      const assistantId = `ba${i}-${j}`;
      budgetEntries.push({
        type: "message",
        id: assistantId,
        parentId: parent,
        timestamp: iso(i * 10000 + j),
        message: { role: "assistant", content: [{ type: "text", text: `${'B'.repeat(40000)}BUDGET_HUGE_TAIL` }], timestamp: baseTs + i * 10000 + j },
      });
      parent = assistantId;
    }
  }
  writeFileSync(budgetPath, budgetEntries.map(line).join(""));
  const budgetBytes = 64_000;
  const budget = await sessionHistory.getSessionHistory(sessionRoot, budgetPath, { maxPayloadBytes: budgetBytes });
  const budgetUsers = budget.messages.filter((message) => message.role === "user");
  ok(
    budget.messages.length === 8 + 64 && budgetUsers.length === 8 && budgetUsers.every((message, index) => message.content.includes(`BUDGET_USER_${index + 1}`)),
    "payload scaling keeps every user message intact",
  );
  ok(
    budget.truncated === true &&
      budget.payloadBytes <= budgetBytes &&
      Buffer.byteLength(JSON.stringify(budget.messages)) <= budgetBytes + 2048 &&
      !JSON.stringify(budget.messages).includes("BUDGET_HUGE_TAIL"),
    `payload scaling bounds IPC size (${budget.payloadBytes} <= ${budgetBytes}) while capping non-user content`,
  );

  // Hidden custom messages are skipped; visible custom messages and compactionSummary message roles survive.
  const customHidden = sessionHistory.projectSessionHistoryEntry({
    type: "message",
    id: "ch",
    timestamp: iso(1),
    message: { role: "custom", customType: "hidden/custom", display: false, content: "HIDDEN_CUSTOM", timestamp: baseTs + 1 },
  });
  const customVisible = sessionHistory.projectSessionHistoryEntry({
    type: "custom_message",
    id: "cv",
    timestamp: iso(2),
    customType: "nook/visible",
    display: true,
    content: [{ type: "text", text: "VISIBLE_CUSTOM" }],
  });
  ok(customHidden === null && customVisible?.role === "custom" && customVisible?.customType === "nook/visible", "hidden custom messages are skipped and visible custom_message entries project");
  sessionHistory.resetSessionHistoryCache();
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Static wiring: IPC handler, preload bridge, types, store hydration, modal
// ---------------------------------------------------------------------------
{
  const readRoot = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
  const mainSource = readRoot("electron/main.ts");
  const preloadSource = readRoot("electron/preload.ts");
  const typesSource = readRoot("src/types.ts");
  const storeSource = readRoot("src/state/store.ts");
  const modalSource = readRoot("src/components/ChatHistoryModal.tsx");
  ok(
    /ipcMain\.handle\("sessions:history"/.test(mainSource) &&
      /getSessionHistory\(resolveSessionRoot\(getAgentDir\(\)\),\s*String\(sessionPath \|\| ""\)\)/.test(mainSource),
    "main wires sessions:history to the session-root-guarded history reader",
  );
  ok(
    /history: \(sessionPath: string\) => ipcRenderer\.invoke\("sessions:history"/.test(preloadSource) &&
      /history: \(sessionPath: string\) => Promise<SessionHistoryResult \| null>/.test(typesSource) &&
      /export interface SessionHistoryResult/.test(typesSource),
    "preload and renderer types expose window.piDesktop.sessions.history",
  );
  ok(
    /loadChatHistory: async/.test(storeSource) &&
      /api\.history\(sessionPath\)/.test(storeSource) &&
      /chatHistory: null/.test(storeSource),
    "store hydrates chatHistory state from the sessions:history IPC",
  );
  ok(
    /loadChatHistory\(\{ force: true \}\)/.test(modalSource) &&
      /reconcileChatHistoryMessages\(projectedHistory, messages\)/.test(modalSource) &&
      /data-chat-history-truncated="true"/.test(modalSource),
    "ChatHistoryModal hydrates disk history, reconciles live keys and exposes the truncated notice",
  );
}

if (failures.length > 0) {
  for (const failure of failures) console.error("FAIL", failure);
  console.error("CHAT_HISTORY_LIB_FAIL", failures.length);
  process.exit(1);
}
console.log("CHAT_HISTORY_LIB_OK", JSON.stringify({ checks }));
