/**
 * composer-lib — todo numbering guard, composer prompt history and draft persistence helpers.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const todoMod = await jiti.import(new URL("../../src/lib/todo.ts", import.meta.url).pathname);
const historyMod = await jiti.import(new URL("../../src/lib/prompt-history.ts", import.meta.url).pathname);
const draftsMod = await jiti.import(new URL("../../src/lib/composer-drafts.ts", import.meta.url).pathname);

// --- Task number prefix detection ---
for (const title of ["0.1: Единый verbose-логгер", "1. First step", "1) Step", "#3 Step", "10.1: Later step"]) {
  assert(todoMod.hasTaskNumberPrefix(title), `prefix detected: ${title}`);
}
for (const title of ["Plain title", "2026 roadmap", "3.14 is pi", "Fix #12 later", ""]) {
  assert(!todoMod.hasTaskNumberPrefix(title), `no prefix: ${title}`);
}

// --- Prompt history ---
const attachmentPrompt = "Inspect this\n\n<pi_nook_attachments>\n<attachment name=\"a.txt\" path=\"a.txt\" mime=\"text/plain\" size=\"3\" kind=\"text\">\nhi\n</attachment>\n</pi_nook_attachments>";
const messages = [
  { key: "1", role: "user", content: [{ type: "text", text: "first prompt" }], timestamp: 1 },
  { key: "2", role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 2 },
  { key: "3", role: "user", content: "second prompt", timestamp: 3 },
  { key: "4", role: "user", content: [{ type: "text", text: "<!-- pi-nook:context:nook/mode_state:start -->\nmode\n<!-- pi-nook:context:nook/mode_state:end -->" }], timestamp: 4 },
  { key: "5", role: "user", content: [{ type: "text", text: "second prompt" }], timestamp: 5 },
  { key: "6", role: "user", content: [{ type: "text", text: attachmentPrompt }], timestamp: 6 },
];
const history = historyMod.promptHistoryFromMessages(messages, ["second prompt", "pending prompt", "pending prompt"]);
assert(JSON.stringify(history) === JSON.stringify(["first prompt", "second prompt", "Inspect this", "pending prompt"]), `history order/dedupe: ${JSON.stringify(history)}`);
const withExtraOnly = historyMod.promptHistoryFromMessages([], ["one", "two", "one"]);
assert(JSON.stringify(withExtraOnly) === JSON.stringify(["one", "two"]), "extra-only history dedupes already-seen prompts");

// --- Composer drafts: keys ---
assert(draftsMod.COMPOSER_DRAFTS_STORAGE_KEY === "pi-nook-composer-drafts-v1", "stable storage key");
assert(draftsMod.COMPOSER_DRAFTS_VERSION === 1, "schema version is 1");
assert(draftsMod.MAX_COMPOSER_DRAFTS === 100, "max drafts cap is 100");
assert(draftsMod.composerDraftKey("/tmp/sessions/a.jsonl", "/repo") === "session:/tmp/sessions/a.jsonl", "existing chat keyed by session path");
assert(draftsMod.composerDraftKey(null, "/repo/") === "new:/repo", "new chat keyed by normalized workspace");
assert(draftsMod.composerDraftKey(undefined, "C:\\Work\\Proj\\") === "new:C:/Work/Proj", "workspace key normalizes slashes");
assert(draftsMod.composerDraftKey(null, "   ") === "", "empty workspace has no key");
assert(draftsMod.sessionDraftKey("") === "" && draftsMod.newChatDraftKey("") === "", "empty identities have no key");
assert(draftsMod.sessionDraftKey("/" + "a".repeat(600)) === "", "overlong draft key rejected");
assert(draftsMod.isSessionDraftKey("session:/a") && !draftsMod.isSessionDraftKey("new:/a"), "session key classification");
assert(draftsMod.isNewChatDraftKey("new:/a") && !draftsMod.isNewChatDraftKey("session:/a"), "new-chat key classification");

// --- Composer drafts: set/get/empty cleanup/truncation ---
let draftState = draftsMod.emptyComposerDrafts();
draftState = draftsMod.setComposerDraft(draftState, "session:/a", "hello world", 1000);
assert(draftsMod.getComposerDraft(draftState, "session:/a") === "hello world", "draft roundtrip");
assert(draftsMod.getComposerDraft(draftState, "session:/missing") === "", "missing draft is empty");
assert(draftsMod.setComposerDraft(draftState, "", "ignored", 1001) === draftState, "invalid key ignored");
const trimmedState = draftsMod.setComposerDraft(draftState, "session:/a", "  \n\t ", 2000);
assert(draftsMod.getComposerDraft(trimmedState, "session:/a") === "", "whitespace-only draft removed");
assert(Object.keys(trimmedState.drafts).length === 0, "empty cleanup removes entry");
const preservedWhitespace = draftsMod.setComposerDraft(draftState, "session:/b", "  leading\n", 1500);
assert(draftsMod.getComposerDraft(preservedWhitespace, "session:/b") === "  leading\n", "draft text keeps user whitespace");
const hugeDraft = "x".repeat(draftsMod.MAX_COMPOSER_DRAFT_CHARS + 250);
const truncatedState = draftsMod.setComposerDraft(draftsMod.emptyComposerDrafts(), "session:/big", hugeDraft, 10);
assert(draftsMod.getComposerDraft(truncatedState, "session:/big").length === draftsMod.MAX_COMPOSER_DRAFT_CHARS, "per-draft cap truncates");

// --- Composer drafts: count and total caps (newest win) ---
let manyDrafts = draftsMod.emptyComposerDrafts();
for (let i = 1; i <= 105; i++) {
  manyDrafts = draftsMod.setComposerDraft(manyDrafts, `session:/s${i}`, `draft-${i}`, i);
}
assert(Object.keys(manyDrafts.drafts).length === draftsMod.MAX_COMPOSER_DRAFTS, "draft count capped at 100");
assert(draftsMod.getComposerDraft(manyDrafts, "session:/s105") === "draft-105", "newest draft kept");
assert(draftsMod.getComposerDraft(manyDrafts, "session:/s5") === "", "oldest draft evicted");
assert(draftsMod.getComposerDraft(manyDrafts, "session:/s6") === "draft-6", "oldest surviving draft kept");
let hugeDrafts = draftsMod.emptyComposerDrafts();
const chunk = "y".repeat(draftsMod.MAX_COMPOSER_DRAFT_CHARS);
for (let i = 1; i <= 6; i++) {
  hugeDrafts = draftsMod.setComposerDraft(hugeDrafts, `session:/h${i}`, chunk, i);
}
const totalChars = Object.values(hugeDrafts.drafts).reduce((sum, entry) => sum + entry.text.length, 0);
assert(totalChars <= draftsMod.MAX_COMPOSER_DRAFTS_TOTAL_CHARS, "total draft chars bounded");
assert(draftsMod.getComposerDraft(hugeDrafts, "session:/h1") === "", "oldest huge draft dropped");
assert(draftsMod.getComposerDraft(hugeDrafts, "session:/h6") === chunk, "newest huge draft kept");

// --- Composer drafts: safe parsing/versioning ---
assert(JSON.stringify(draftsMod.parseComposerDrafts(null)) === JSON.stringify({ version: 1, drafts: {} }), "null payload -> empty");
assert(Object.keys(draftsMod.parseComposerDrafts("{not json").drafts).length === 0, "malformed JSON -> empty");
assert(Object.keys(draftsMod.parseComposerDrafts(JSON.stringify({ version: 2, drafts: { "session:/a": { text: "x", updatedAt: 1 } } })).drafts).length === 0, "unknown version -> empty");
assert(Object.keys(draftsMod.parseComposerDrafts(JSON.stringify({ version: 1, drafts: [] })).drafts).length === 0, "array drafts -> empty");
assert(Object.keys(draftsMod.parseComposerDrafts(JSON.stringify(["x"])).drafts).length === 0, "array payload -> empty");
const longKey = "session:/" + "z".repeat(draftsMod.MAX_COMPOSER_DRAFT_KEY_CHARS + 5);
const parsedMixed = draftsMod.parseComposerDrafts(JSON.stringify({
  version: 1,
  drafts: {
    "session:/ok": { text: "ok", updatedAt: 5 },
    "": { text: "blank key", updatedAt: 5 },
    "session:/empty": { text: "   \n", updatedAt: 5 },
    "session:/num": { text: 123, updatedAt: 5 },
    "session:/arr": { text: ["no"], updatedAt: 5 },
    "session:/no-date": { text: "undated" },
    "session:/bad-date": { text: "bad date", updatedAt: -4 },
    "__proto__": { text: "nope", updatedAt: 99 },
    [longKey]: { text: "too long", updatedAt: 99 },
  },
}));
assert(JSON.stringify(Object.keys(parsedMixed.drafts).sort()) === JSON.stringify(["session:/bad-date", "session:/no-date", "session:/ok"]), "malformed/unsafe entries skipped: " + JSON.stringify(Object.keys(parsedMixed.drafts)));
assert(parsedMixed.drafts["session:/no-date"].updatedAt === 0 && parsedMixed.drafts["session:/bad-date"].updatedAt === 0, "bad timestamps normalize to 0");
const roundtrip = draftsMod.parseComposerDrafts(JSON.stringify(manyDrafts));
assert(JSON.stringify(roundtrip) === JSON.stringify(manyDrafts), "serialize/parse roundtrip");

// --- Composer drafts: migration and deleted-session cleanup ---
let migrated = draftsMod.setComposerDraft(draftsMod.emptyComposerDrafts(), "new:/repo", "unsent", 10);
migrated = draftsMod.migrateComposerDraft(migrated, "new:/repo", "session:/repo/a.jsonl", 50);
assert(draftsMod.getComposerDraft(migrated, "new:/repo") === "", "migration removes new-chat source");
assert(draftsMod.getComposerDraft(migrated, "session:/repo/a.jsonl") === "unsent", "migration preserves text under session key");
assert(migrated.drafts["session:/repo/a.jsonl"].updatedAt >= 50, "migration refreshes timestamp");
let targetNewer = draftsMod.emptyComposerDrafts();
targetNewer = draftsMod.setComposerDraft(targetNewer, "new:/repo", "older new", 10);
targetNewer = draftsMod.setComposerDraft(targetNewer, "session:/s", "newer session", 99);
targetNewer = draftsMod.migrateComposerDraft(targetNewer, "new:/repo", "session:/s", 5);
assert(draftsMod.getComposerDraft(targetNewer, "new:/repo") === "", "migration always clears source");
assert(draftsMod.getComposerDraft(targetNewer, "session:/s") === "newer session", "newer target draft wins");
let sourceNewer = draftsMod.emptyComposerDrafts();
sourceNewer = draftsMod.setComposerDraft(sourceNewer, "new:/repo", "newer new", 100);
sourceNewer = draftsMod.setComposerDraft(sourceNewer, "session:/s", "older session", 10);
sourceNewer = draftsMod.migrateComposerDraft(sourceNewer, "new:/repo", "session:/s", 120);
assert(draftsMod.getComposerDraft(sourceNewer, "session:/s") === "newer new", "newer source overwrites stale target");
let pruned = draftsMod.emptyComposerDrafts();
pruned = draftsMod.setComposerDraft(pruned, "session:/keep", "keep", 1);
pruned = draftsMod.setComposerDraft(pruned, "session:/gone", "gone", 2);
pruned = draftsMod.setComposerDraft(pruned, "new:/repo", "new draft", 3);
pruned = draftsMod.pruneDeletedSessionDrafts(pruned, ["/gone"]);
assert(draftsMod.getComposerDraft(pruned, "session:/keep") === "keep", "prune keeps other sessions");
assert(draftsMod.getComposerDraft(pruned, "session:/gone") === "", "prune removes deleted session draft");
assert(draftsMod.getComposerDraft(pruned, "new:/repo") === "new draft", "prune keeps new-chat drafts");

// --- Composer drafts: storage adapter (safe/failure-tolerant) ---
const makeStorage = (initial = {}) => {
  const data = { ...initial };
  return {
    data,
    getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem(key, value) { data[key] = String(value); },
    removeItem(key) { delete data[key]; },
  };
};
const storage = makeStorage();
draftsMod.writeStoredComposerDraft("session:/a", "hi", 1000, storage);
assert(draftsMod.readStoredComposerDraft("session:/a", storage) === "hi", "stored draft roundtrip");
assert(Boolean(storage.data[draftsMod.COMPOSER_DRAFTS_STORAGE_KEY]), "draft payload persisted under storage key");
draftsMod.writeStoredComposerDraft("session:/a", "   ", 2000, storage);
assert(draftsMod.readStoredComposerDraft("session:/a", storage) === "", "empty stored draft cleared");
const corruptStorage = makeStorage({ [draftsMod.COMPOSER_DRAFTS_STORAGE_KEY]: "{bad json" });
assert(draftsMod.readStoredComposerDraft("session:/a", corruptStorage) === "", "corrupt storage tolerated");
draftsMod.writeStoredComposerDraft("session:/a", "works", 3000, corruptStorage);
assert(draftsMod.readStoredComposerDraft("session:/a", corruptStorage) === "works", "storage recovers after corrupt payload");
const throwingStorage = { getItem() { return null; }, setItem() { throw new Error("quota"); } };
draftsMod.writeStoredComposerDraft("session:/a", "x", 1, throwingStorage);
assert(draftsMod.readStoredComposerDraft("session:/a", throwingStorage) === "", "quota failure tolerated");
const migrateStorage = makeStorage();
draftsMod.writeStoredComposerDraft("new:/repo", "draft", 1, migrateStorage);
draftsMod.migrateStoredComposerDraft("new:/repo", "session:/p", 5, migrateStorage);
assert(draftsMod.readStoredComposerDraft("new:/repo", migrateStorage) === "", "stored migration removes source");
assert(draftsMod.readStoredComposerDraft("session:/p", migrateStorage) === "draft", "stored migration writes target");
draftsMod.pruneDeletedStoredDrafts(["/p"], migrateStorage);
assert(draftsMod.readStoredComposerDraft("session:/p", migrateStorage) === "", "stored prune removes deleted session");
assert(draftsMod.writeComposerDrafts(draftsMod.emptyComposerDrafts(), null) === false, "missing storage fails safely");
assert(draftsMod.writeComposerDrafts(draftsMod.emptyComposerDrafts(), throwingStorage) === false, "throwing storage fails safely");

console.log("COMPOSER_LIB_OK");
