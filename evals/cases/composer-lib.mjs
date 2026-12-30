/**
 * composer-lib — todo numbering guard and composer prompt history helpers.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const todoMod = await jiti.import(new URL("../../src/lib/todo.ts", import.meta.url).pathname);
const historyMod = await jiti.import(new URL("../../src/lib/prompt-history.ts", import.meta.url).pathname);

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

console.log("COMPOSER_LIB_OK");
