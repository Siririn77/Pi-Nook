/**
 * todo-extension — unit contract for the visible todo tool.
 *
 * Covers batch completion of several verified tasks in one call
 * (`complete` + `completions: [{id, report}, ...]`), atomic validation
 * (duplicate ids, missing/unknown ids, already-done tasks, short reports,
 * mixed single+batch args), legacy single completion/reopen, result details,
 * renderer output, message summaries and model-facing prompt/description copy.
 *
 * Standalone Node ESM; no Electron/build/network.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const todoMod = await jiti.import(new URL("../../agent/extensions/todo.ts", import.meta.url).pathname, { default: true });
const todoExtension = todoMod.default ?? todoMod;
const messages = await jiti.import(new URL("../../src/lib/messages.ts", import.meta.url).pathname);

let checks = 0;
const failures = [];
const ok = (cond, msg) => {
  checks += 1;
  if (!cond) failures.push(msg);
  return Boolean(cond);
};
const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};

const tools = {};
const shortcuts = {};
const commands = {};
const hooks = {};
const pi = {
  on(event, handler) {
    (hooks[event] ||= []).push(handler);
  },
  registerShortcut(key, def) {
    shortcuts[key] = def;
  },
  registerCommand(name, def) {
    commands[name] = def;
  },
  registerTool(def) {
    tools[def.name] = def;
  },
};
todoExtension(pi);
const tool = tools.todo;
assert(Boolean(tool), "todo tool registered");
assert(Boolean(shortcuts.f2 && commands.todo && commands.todos), "todo shortcut/commands registered");

const ctx = { sessionManager: { getBranch: () => [] }, ui: { notify() {}, setStatus() {} } };
const execute = (args) => tool.execute("call", args, undefined, undefined, ctx);
const list = async () => (await execute({ action: "list" })).details.items;
const throws = async (args, pattern, label) => {
  try {
    await execute(args);
    ok(false, `${label}: expected error`);
  } catch (error) {
    ok(error instanceof Error && pattern.test(error.message), `${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
};
const report = (n) => `Verified step ${n}: files changed and tests pass.`;

// 1. Schema and model-facing guidance expose batch completion.
const schemaJson = JSON.stringify(tool.parameters);
ok(schemaJson.includes('"completions"') && /completions/.test(tool.description), "schema and description advertise completions");
ok(Array.isArray(tool.promptGuidelines) && tool.promptGuidelines.some((line) => /completions/.test(line)), "prompt guidelines mention batch completions");
ok(/#2,#3/.test(messages.toolSummary("todo", { action: "complete", completions: [{ id: 2, report: report(2) }, { id: 3, report: report(3) }] })), "tool summary mentions completion ids");
ok(messages.toolSummary("todo", { action: "complete", completions: [{ id: 2, report: report(2) }, { id: 3, report: report(3) }] }) === "complete [#2,#3]", "tool summary formats batch completion ids");
ok(messages.toolSummary("todo", { action: "complete", id: 1, report: report(1) }) === "complete #1", "tool summary keeps single completion format");

// 2. Set four tasks; complete one single and then two more in one call.
await execute({
  action: "set",
  items: [
    { title: "Step one", details: "First detailed step with files and verification." },
    { title: "Step two", details: "Second detailed step with files and verification." },
    { title: "Step three", details: "Third detailed step with files and verification." },
    { title: "Step four", details: "Fourth detailed step with files and verification." },
  ],
});
await execute({ action: "start", id: 1 });
const single = await execute({ action: "complete", id: 1, report: report(1) });
ok(single.details.action === "complete" && single.details.completedId === 1 && single.details.completedIds.join(",") === "1", "single completion details keep legacy id fields");
ok(single.details.completed.length === 1 && single.details.completed[0].id === 1 && single.details.completed[0].report === report(1), "single completion details include completed array");

const batch = await execute({
  action: "complete",
  completions: [
    { id: 2, report: report(2) },
    { id: 3, report: report(3) },
  ],
});
const batchItems = batch.details.items;
ok(batch.details.action === "complete" && batch.details.completedIds.join(",") === "2,3", "batch completion returns completedIds in order");
ok(batch.details.completed.length === 2 && batch.details.completed[0].id === 2 && batch.details.completed[1].id === 3, "batch completion records each completed task");
ok(batch.details.completed[0].report === report(2) && batch.details.completed[1].report === report(3), "batch completion keeps a separate report per task");
ok(batchItems.find((item) => item.id === 2).status === "done" && batchItems.find((item) => item.id === 2).report === report(2), "batch completion updates task 2 state/report");
ok(batchItems.find((item) => item.id === 3).status === "done" && batchItems.find((item) => item.id === 3).startedAt > 0 && batchItems.find((item) => item.id === 3).completedAt > 0, "batch completion updates task 3 status/timestamps");
ok(batchItems.find((item) => item.id === 4).status === "pending" && batchItems.find((item) => item.id === 4).report === undefined, "batch completion leaves remaining pending task untouched");
const batchText = batch.content[0].text;
ok(/Completed 2 tasks in one call: #2 "Step two", #3 "Step three"/.test(batchText), "batch text lists completed tasks");
ok(batchText.includes(`#2 "Step two": ${report(2)}`) && batchText.includes(`#3 "Step three": ${report(3)}`), "batch text echoes saved reports");
ok(batchText.includes("Progress: 3/4 done (75%)") && batchText.includes('Next pending: #4 "Step four"'), "batch text reports progress and next pending task");
ok(/then call todo start for the next task/.test(batchText), "batch text prompts to start the next pending task");

// 3. Validation is atomic: invalid batches leave state untouched.
await throws(
  { action: "complete", completions: [{ id: 4, report: report(4) }, { id: 4, report: report(4) }] },
  /duplicate task id #4/,
  "duplicate ids rejected",
);
ok((await list()).find((item) => item.id === 4).status === "pending", "duplicate batch leaves state unchanged");
await throws(
  { action: "complete", completions: [{ id: 4, report: "short" }] },
  /completion report for #4.*at least 12 characters/,
  "short batch report rejected",
);
ok((await list()).find((item) => item.id === 4).status === "pending", "short report leaves state unchanged");
await throws(
  { action: "complete", completions: [{ id: 4, report: report(4) }, { id: 2, report: report(2) }] },
  /task #2 "Step two" is already done/,
  "already-done task in batch rejected",
);
ok((await list()).find((item) => item.id === 4).status === "pending", "already-done rejection leaves state unchanged");
await throws(
  { action: "complete", completions: [{ id: 4, report: report(4) }, { id: 99, report: report(99) }] },
  /task #99 was not found/,
  "unknown id in batch rejected",
);
ok((await list()).find((item) => item.id === 4).status === "pending", "unknown id rejection leaves state unchanged");
await throws(
  { action: "complete", completions: [{ report: report(4) }] },
  /completions\[0\]\.id must be a number/,
  "missing id in batch rejected",
);
await throws({ action: "complete", completions: [] }, /non-empty array/, "empty completions rejected");
await throws(
  { action: "complete", id: 4, report: report(4), completions: [{ id: 4, report: report(4) }] },
  /use either `id` \+ `report` or `completions`/,
  "mixed single and batch rejected",
);
ok((await list()).find((item) => item.id === 4).status === "pending", "mixed args leave state unchanged");

// 4. Single-item completions array works; legacy single still requires a report.
await throws({ action: "complete", id: 4 }, /completion report is required/, "single completion still requires report");
const singleBatch = await execute({ action: "complete", completions: [{ id: 4, report: report(4) }] });
ok(singleBatch.details.completedIds.join(",") === "4" && singleBatch.details.completed.length === 1, "single-entry completions array accepted");
ok(singleBatch.details.items.every((item) => item.status === "done"), "all four tasks done after final batch");
ok(singleBatch.content[0].text.includes("Next pending: none") && !/then call todo start/.test(singleBatch.content[0].text), "final batch omits next-task instruction");

// 5. Reopen then close via single-entry batch; rendering covers batch cards and expanded reports.
await execute({ action: "reopen", id: 4 });
ok((await list()).find((item) => item.id === 4).status === "pending", "reopen clears done state");
const finalBatch = await execute({ action: "complete", completions: [{ id: 4, report: report(4) }] });
ok(finalBatch.details.completedIds.join(",") === "4" && finalBatch.content[0].text.includes("Completed 1 task in one call"), "single-entry batch closes reopened task");
const theme = { fg: (_color, text) => String(text) };
const callLine = tool.renderCall({ action: "complete", completions: [{ id: 2, report: report(2) }, { id: 3, report: report(3) }] }, theme, { outputPad: 2 }).render(120).join("\n");
ok(/todo/.test(callLine) && /complete #2, #3/.test(callLine), "renderCall shows batch completion ids");
const resultLine = tool.renderResult(batch, { expanded: false, isPartial: false }, theme, { outputPad: 2 }).render(160).join("\n");
ok(/#2, #3/.test(resultLine) && /2 tasks completed/.test(resultLine) && /2 reports/.test(resultLine), "renderResult summarizes batch completion");
const expandedLine = tool.renderResult(batch, { expanded: true, isPartial: false }, theme, { outputPad: 2 }).render(200).join("\n");
ok(expandedLine.includes("#2 Step two") && expandedLine.includes(`Report: ${report(2)}`) && expandedLine.includes("#3 Step three") && expandedLine.includes(`Report: ${report(3)}`), "expanded batch result lists every report");

if (failures.length > 0) {
  for (const failure of failures) console.error("FAIL", failure);
  console.error("TODO_EXTENSION_FAIL", failures.length);
  process.exit(1);
}
console.log("TODO_EXTENSION_OK", JSON.stringify({ checks }));
