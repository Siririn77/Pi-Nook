/**
 * chat-history-lib — unit contract for the pure Chat History model.
 *
 * Covers visible-message filtering, user-message list building (previews,
 * attachments, images, ordinals, timestamps), filtering by text and #ordinal,
 * stats, transcript notice/tool summaries and secret redaction.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const lib = await jiti.import(new URL("../../src/lib/chat-history.ts", import.meta.url).pathname);
const attachments = await jiti.import(new URL("../../src/lib/attachments.ts", import.meta.url).pathname);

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

if (failures.length > 0) {
  for (const failure of failures) console.error("FAIL", failure);
  console.error("CHAT_HISTORY_LIB_FAIL", failures.length);
  process.exit(1);
}
console.log("CHAT_HISTORY_LIB_OK", JSON.stringify({ checks }));
