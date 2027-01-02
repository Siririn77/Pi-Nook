import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const root = mkdtempSync(path.join(os.tmpdir(), "flight-recorder-"));
const sessionRoot = path.join(root, "sessions");
const workspace = path.join(root, "workspace");
mkdirSync(path.join(sessionRoot, "--ws--"), { recursive: true });
mkdirSync(workspace, { recursive: true });

try {
  const sessionFile = path.join(sessionRoot, "--ws--", "2026-01-01T00-00-00-000Z_flight.jsonl");
  const baseTs = 1767225600000;
  const iso = (offset) => new Date(baseTs + offset * 1000).toISOString();
  const lines = [
    { type: "session", version: 3, id: "sess-flight", timestamp: iso(0), cwd: workspace },
    { type: "model_change", id: "e1", parentId: null, timestamp: iso(1), provider: "mock", modelId: "mock-model" },
    { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: iso(2), thinkingLevel: "off" },
    { type: "message", id: "u1", parentId: "e2", timestamp: iso(3), message: { role: "user", content: [{ type: "text", text: "Please edit the quartz file" }] } },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: iso(4),
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Editing a.txt now" },
          { type: "toolCall", id: "call-1", name: "edit", arguments: { path: "a.txt", oldText: "old", newText: "new" } },
        ],
      },
    },
    // Abandoned branch: not on the active leaf path.
    { type: "message", id: "b1", parentId: "a1", timestamp: iso(5), message: { role: "user", content: [{ type: "text", text: "ABANDONED_BRANCH_MARKER" }] } },
    {
      type: "message",
      id: "t1",
      parentId: "a1",
      timestamp: iso(6),
      message: { role: "toolResult", toolCallId: "call-1", toolName: "edit", content: [{ type: "text", text: "Edited a.txt successfully" }] },
    },
    {
      type: "message",
      id: "p1",
      parentId: "t1",
      timestamp: iso(7),
      message: {
        role: "toolResult",
        toolCallId: "call-plan",
        toolName: "plan",
        content: [{ type: "text", text: "Plan set" }],
        details: { plan: "# Demo plan\n\n- Step one\n- Step two", title: "Demo plan" },
      },
    },
    {
      type: "message",
      id: "td1",
      parentId: "p1",
      timestamp: iso(8),
      message: {
        role: "toolResult",
        toolCallId: "call-todo",
        toolName: "todo",
        content: [{ type: "text", text: "Todo updated" }],
        details: {
          items: [
            { id: 1, title: "Write code", status: "done", report: "Done ok" },
            { id: 2, title: "Verify tests", status: "in_progress" },
            { id: 3, title: "Blocked item", status: "blocked" },
          ],
        },
      },
    },
    { type: "custom", id: "pm", parentId: "td1", timestamp: iso(9), customType: "plan-mode", data: { mode: "plan", title: "Demo plan", plan: "# Demo plan\n- Step one" } },
    { type: "custom", id: "sm", parentId: "pm", timestamp: iso(10), customType: "swarm-mode", data: { active: true } },
    { type: "custom", id: "cn", parentId: "sm", timestamp: iso(11), customType: "nook-note", data: { text: "custom marker" } },
    { type: "model_change", id: "mc", parentId: "cn", timestamp: iso(12), provider: "mock", modelId: "mock-pro" },
    { type: "thinking_level_change", id: "th", parentId: "mc", timestamp: iso(13), thinkingLevel: "high" },
    { type: "compaction", id: "cmp", parentId: "th", timestamp: iso(14), summary: "Compacted summary of earlier work" },
    { type: "message", id: "u2", parentId: "cmp", timestamp: iso(15), message: { role: "user", content: [{ type: "text", text: "Final question" }] } },
    { type: "message", id: "a2", parentId: "u2", timestamp: iso(16), message: { role: "assistant", content: [{ type: "text", text: "Final answer" }] } },
  ];
  writeFileSync(sessionFile, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");

  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const mod = await jiti.import(new URL("../../electron/flight-recorder.ts", import.meta.url).pathname);
  assert(mod.FlightRecorder && typeof mod.resolveFlightSessionPath === "function", "exports FlightRecorder and path resolver");

  // Path guard: only existing .jsonl files inside sessionRoot.
  const rejected = async (badPath) => {
    try {
      mod.resolveFlightSessionPath(sessionRoot, badPath);
      return false;
    } catch {
      return true;
    }
  };
  assert(await rejected(path.join(root, "outside.jsonl")), "rejects sessions outside session root");
  assert(await rejected(path.join(sessionRoot, "..", "escape.jsonl")), "rejects traversal");
  assert(await rejected(path.join(sessionRoot, "--ws--", "not-jsonl.txt")), "rejects non-jsonl extension");
  assert(await rejected(path.join(sessionRoot, "--ws--", "missing.jsonl")), "rejects missing session");
  assert(mod.resolveFlightSessionPath(sessionRoot, sessionFile) === path.resolve(sessionFile), "accepts session inside root");

  const checkpoints = [
    {
      id: "cp-1",
      sessionId: "sess-flight",
      sessionFile,
      toolName: "edit",
      toolCallId: "call-1",
      entryId: "a1",
      label: "Before edit: a.txt",
      cwd: workspace,
      repoRoot: workspace,
      createdAt: baseTs + 5000,
      tree: "tree-1",
      commit: "commit-1",
      parentCommit: null,
      ref: "refs/pi-nook/checkpoints/sess-flight/1",
      files: [{ path: "a.txt", status: "M", additions: 2, deletions: 1 }],
      additions: 2,
      deletions: 1,
      fileCount: 1,
    },
    {
      id: "cp-2",
      sessionId: "sess-flight",
      sessionFile,
      toolName: "bash",
      label: "Safety snapshot before restoring a.txt",
      restoredFromLabel: "Before edit: a.txt",
      cwd: workspace,
      repoRoot: workspace,
      createdAt: baseTs + 17000,
      tree: "tree-2",
      commit: "commit-2",
      parentCommit: "commit-1",
      ref: "refs/pi-nook/checkpoints/sess-flight/2",
      files: [],
      additions: 0,
      deletions: 0,
      fileCount: 0,
    },
  ];
  const recorder = new mod.FlightRecorder({ sessionRoot, checkpoints: { listCheckpoints: async () => checkpoints } });

  const all = await recorder.timeline({ sessionPath: sessionFile, limit: 100 });
  const ids = all.events.map((event) => event.id);
  console.log("FLIGHT_INFO", JSON.stringify({ total: all.total, linked: all.checkpointsLinked, branchEntries: all.branchEntries, kinds: [...new Set(all.events.map((e) => e.kind))] }));
  assert(all.sessionId === "sess-flight" && all.cwd === workspace, "session metadata populated");
  assert(all.title.includes("Please edit the quartz file"), "title derived from first user text: " + all.title);
  assert(all.leafId === "a2", "leaf is the last entry");
  assert(!ids.includes("entry:b1") && !JSON.stringify(all.events).includes("ABANDONED_BRANCH_MARKER"), "abandoned branch entry is not included");
  const kinds = new Set(all.events.map((event) => event.kind));
  for (const kind of ["message", "tool_call", "tool_result", "plan", "todo", "mode", "swarm", "custom", "model", "thinking", "compaction", "checkpoint"]) {
    assert(kinds.has(kind), "timeline includes kind " + kind);
  }
  assert(all.events.every((event, index, arr) => index === 0 || arr[index - 1].ts <= event.ts), "events sorted by timestamp");
  assert(all.checkpointsLinked === 1, "checkpoint linked to tool call: " + all.checkpointsLinked);
  assert(all.branchEntries === lines.length - 1 - 1, "branch entries count excludes session line and abandoned branch: " + all.branchEntries);

  const callEvent = all.events.find((event) => event.id === "entry:a1:call:call-1");
  assert(callEvent && callEvent.kind === "tool_call" && callEvent.toolName === "edit" && callEvent.checkpointId === "cp-1", "tool call joined with checkpoint by toolCallId");
  const planEvent = all.events.find((event) => event.kind === "plan");
  assert(planEvent && /Demo plan/.test(planEvent.summary), "plan tool result recognized as plan event: " + planEvent?.summary);
  const todoEvent = all.events.find((event) => event.kind === "todo");
  assert(todoEvent && /1\/3 done/.test(todoEvent.summary) && /blocked/.test(todoEvent.summary), "todo tool result recognized: " + todoEvent?.summary);
  const modeEvent = all.events.find((event) => event.id === "entry:pm");
  assert(modeEvent && modeEvent.kind === "mode" && modeEvent.status === "plan", "plan-mode custom entry becomes mode event");
  const swarmEvent = all.events.find((event) => event.id === "entry:sm");
  assert(swarmEvent && swarmEvent.kind === "swarm" && swarmEvent.status === "swarm", "swarm-mode custom entry becomes swarm event");
  const customEvent = all.events.find((event) => event.id === "entry:cn");
  assert(customEvent && customEvent.kind === "custom" && customEvent.customType === "nook-note", "other custom entries become custom events");
  const standalone = all.events.find((event) => event.id === "checkpoint:cp-2");
  assert(standalone && standalone.kind === "checkpoint" && /before restoring/i.test(standalone.summary), "unlinked checkpoint appears as standalone file event");
  assert(!ids.some((id) => id === "checkpoint:cp-1"), "linked checkpoint is not duplicated as standalone event");

  // Lazy details.
  const detailPlan = await recorder.event({ sessionPath: sessionFile, eventId: planEvent.id });
  assert(detailPlan && detailPlan.detail.plan?.includes("- Step two"), "plan detail carries full plan text");
  const detailTodo = await recorder.event({ sessionPath: sessionFile, eventId: todoEvent.id });
  assert(detailTodo?.detail.todo?.length === 3 && detailTodo.detail.todo[0].report === "Done ok", "todo detail carries items and reports");
  const detailCall = await recorder.event({ sessionPath: sessionFile, eventId: "entry:a1:call:call-1" });
  assert(detailCall?.detail.args?.includes("a.txt") && detailCall.detail.checkpoint?.id === "cp-1", "tool call detail carries arguments and checkpoint");
  const detailCheckpoint = await recorder.event({ sessionPath: sessionFile, eventId: "checkpoint:cp-2" });
  assert(detailCheckpoint?.detail.checkpoint?.id === "cp-2", "checkpoint event detail carries full checkpoint");
  assert((await recorder.event({ sessionPath: sessionFile, eventId: "no-such-event" })) === null, "unknown event returns null");
  // Lazy detail materialization covers every event kind after the recipe refactor.
  const detailModel = await recorder.event({ sessionPath: sessionFile, eventId: "entry:e1" });
  assert(
    detailModel?.detail.text?.includes("Provider: mock") && detailModel.detail.text?.includes("Model: mock-model"),
    "model detail materializes lazily: " + JSON.stringify(detailModel?.detail),
  );
  const detailThinking = await recorder.event({ sessionPath: sessionFile, eventId: "entry:e2" });
  assert(detailThinking?.detail.text === "Thinking level: off", "thinking detail materializes lazily");
  const detailCompaction = await recorder.event({ sessionPath: sessionFile, eventId: "entry:cmp" });
  assert(detailCompaction?.detail.text?.includes("Compacted summary"), "compaction detail materializes lazily");
  const detailUser = await recorder.event({ sessionPath: sessionFile, eventId: "entry:u1" });
  assert(detailUser?.detail.text?.includes("quartz file"), "user message detail materializes lazily");
  const detailMode = await recorder.event({ sessionPath: sessionFile, eventId: "entry:pm" });
  assert(
    detailMode?.detail.mode === "plan" && detailMode.detail.plan?.includes("Step one") && String(detailMode.detail.customData || "").includes("plan"),
    "plan-mode custom detail materializes lazily",
  );
  const detailCustom = await recorder.event({ sessionPath: sessionFile, eventId: "entry:cn" });
  assert(detailCustom?.detail.customData?.includes("custom marker"), "custom event detail materializes lazily");

  // Filters.
  const toolsFilter = await recorder.timeline({ sessionPath: sessionFile, filter: "tools", limit: 100 });
  assert(toolsFilter.events.length > 0 && toolsFilter.events.every((event) => event.kind === "tool_call" || event.kind === "tool_result"), "tools filter");
  const filesFilter = await recorder.timeline({ sessionPath: sessionFile, filter: "files", limit: 100 });
  assert(filesFilter.events.some((event) => event.checkpointId === "cp-1") && filesFilter.events.some((event) => event.kind === "checkpoint"), "files filter includes linked and standalone checkpoints");
  const messagesFilter = await recorder.timeline({ sessionPath: sessionFile, filter: "messages", limit: 100 });
  assert(messagesFilter.events.length > 0 && messagesFilter.events.every((event) => event.kind === "message"), "messages filter");
  const stateFilter = await recorder.timeline({ sessionPath: sessionFile, filter: "state", limit: 100 });
  assert(stateFilter.events.every((event) => event.group === "state"), "state filter");
  const planFilter = await recorder.timeline({ sessionPath: sessionFile, filter: "plan", limit: 100 });
  assert(planFilter.events.length === 1 && planFilter.events[0].kind === "plan", "kind filter by plan");
  const roleFilter = await recorder.timeline({ sessionPath: sessionFile, filter: "assistant", limit: 100 });
  assert(roleFilter.events.length > 0 && roleFilter.events.every((event) => event.role === "assistant"), "role filter assistant");

  // Cursor pagination walks the filtered list without gaps or duplicates.
  const paged = [];
  let cursor = null;
  let pages = 0;
  let lastPage = null;
  do {
    lastPage = await recorder.timeline({ sessionPath: sessionFile, limit: 3, cursor });
    paged.push(...lastPage.events.map((event) => event.id));
    cursor = lastPage.nextCursor;
    pages += 1;
  } while (cursor && pages < 40);
  assert(pages > 1 && paged.length === lastPage.total, "cursor pagination returns all events: " + paged.length + "/" + lastPage.total);
  assert(new Set(paged).size === paged.length, "no duplicate events across pages");
  const clamped = await recorder.timeline({ sessionPath: sessionFile, limit: 500 });
  assert(clamped.limit === 100 && clamped.events.length <= 100, "limit clamps to 100");
  const badCursor = await recorder.timeline({ sessionPath: sessionFile, limit: 5, cursor: "garbage" });
  assert(badCursor.events.length === 5 && badCursor.events[0].id === all.events[0].id, "invalid cursor restarts from beginning");

  // Incremental append: new bytes are read without duplicates and without get_entries.
  appendFileSync(
    sessionFile,
    JSON.stringify({ type: "message", id: "u3", parentId: "a2", timestamp: iso(30), message: { role: "user", content: [{ type: "text", text: "Incremental followup marker" }] } }) + "\n",
  );
  const afterAppend = await recorder.timeline({ sessionPath: sessionFile, limit: 100 });
  assert(afterAppend.total === all.total + 1 && afterAppend.events.some((event) => event.id === "entry:u3"), "incremental append picked up new entry");
  assert(new Set(afterAppend.events.map((event) => event.id)).size === afterAppend.events.length, "append introduces no duplicates");
  const again = await recorder.timeline({ sessionPath: sessionFile, limit: 100 });
  assert(again.total === afterAppend.total, "repeat timeline is stable");

  // Hardened incremental cache (RT-04): no-newline tail, same-size rewrite,
  // truncate+regrow larger, and split multibyte tail.
  const headerFor = (id) => JSON.stringify({ type: "session", version: 3, id, timestamp: iso(0), cwd: workspace });
  const msgFor = (id, text, parentId = null) => JSON.stringify({ type: "message", id, parentId, timestamp: iso(1), message: { role: "user", content: [{ type: "text", text }] } });
  const tailNoNl = path.join(sessionRoot, "--ws--", "2026-01-03T00-00-00-000Z_tailnonl.jsonl");
  writeFileSync(tailNoNl, `${headerFor("sess-nonl")}\n${msgFor("nl1", "NO_NEWLINE_TAIL " + "z".repeat(300))}`);
  const noNl1 = await recorder.timeline({ sessionPath: tailNoNl, limit: 100 });
  assert(noNl1.events.some((event) => event.id === "entry:nl1"), "final complete JSON entry without newline is ingested");
  const noNl2 = await recorder.timeline({ sessionPath: tailNoNl, limit: 100 });
  const noNl3 = await recorder.timeline({ sessionPath: tailNoNl, limit: 100 });
  assert(noNl2.total === noNl1.total && noNl3.total === noNl1.total && new Set(noNl3.events.map((event) => event.id)).size === noNl3.events.length, "repeated reads with no trailing newline are stable: " + [noNl1.total, noNl2.total, noNl3.total].join("/"));
  const noNlDetail = await recorder.event({ sessionPath: tailNoNl, eventId: "entry:nl1" });
  assert(noNlDetail && noNlDetail.detail.text && noNlDetail.detail.text.includes("NO_NEWLINE_TAIL"), "detail reads trailing no-newline entry repeatedly");
  appendFileSync(tailNoNl, "\n" + JSON.stringify({ type: "message", id: "nl2", parentId: "nl1", timestamp: iso(2), message: { role: "assistant", content: [{ type: "text", text: "AFTER_NO_NEWLINE" }] } }) + "\n");
  const noNl4 = await recorder.timeline({ sessionPath: tailNoNl, limit: 100 });
  assert(noNl4.events.some((event) => event.id === "entry:nl2") && noNl4.total === noNl1.total + 1, "append after no-newline tail works");

  const rewriteFile = path.join(sessionRoot, "--ws--", "2026-01-04T00-00-00-000Z_rewrite.jsonl");
  const firstBuf = `${headerFor("sess-rw")}\n${msgFor("rw1", "ALPHA_FIRST " + "a".repeat(40))}\n`;
  const secondBuf = `${headerFor("sess-rw")}\n${msgFor("rw1", "OMEGA_SECOND" + "b".repeat(40))}\n`;
  assert(Buffer.byteLength(firstBuf) === Buffer.byteLength(secondBuf), "same-size rewrite fixture equal bytes");
  writeFileSync(rewriteFile, firstBuf);
  const rwFirst = await recorder.timeline({ sessionPath: rewriteFile, limit: 100 });
  assert(rwFirst.events.some((event) => event.id === "entry:rw1"), "rewrite fixture initial read");
  writeFileSync(rewriteFile, secondBuf);
  utimesSync(rewriteFile, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
  const rwSecond = await recorder.timeline({ sessionPath: rewriteFile, limit: 100 });
  const rwDetail = await recorder.event({ sessionPath: rewriteFile, eventId: "entry:rw1" });
  assert(rwSecond.total === 1 && rwDetail?.detail.text?.includes("OMEGA_SECOND"), "same-size rewrite invalidates cache: " + JSON.stringify(rwDetail?.detail.text?.slice(0, 30)));

  // P2: same-millisecond same-size rewrite must still invalidate; the cache fast
  // path compares exact mtimeMs/ctimeMs (no Math.floor flooring).
  {
    const flightSource = readFileSync(new URL("../../electron/flight-recorder.ts", import.meta.url), "utf8");
    assert(!/Math\.floor\(cache\.mtimeMs\)/.test(flightSource) && /cachedMtimeMs === mtimeMs/.test(flightSource) && /cachedCtimeMs === ctimeMs/.test(flightSource) && /sessionStampMatches\(cache\.mtimeMs, cache\.ctimeMs, mtimeMs, ctimeMs\)/.test(flightSource), "loadSessionCache fast path compares exact mtime/ctime stamps");
    const stampMatches = mod.sessionStampMatches;
    assert(typeof stampMatches === "function", "sessionStampMatches helper exported for deterministic cache-stamp checks");
    assert(stampMatches(1000.1, 2000.2, 1000.9, 2000.2) === false, "equal floored mtime but different exact mtime invalidates cache");
    assert(stampMatches(1000.1, 2000.2, 1000.1, 2000.9) === false, "equal floored ctime but different exact ctime invalidates cache");
    assert(stampMatches(1000.1, 2000.2, 1000.1, 2000.2) === true, "identical exact mtime/ctime stamps reuse cache");
    const sameMsFile = path.join(sessionRoot, "--ws--", "2026-01-07T00-00-00-000Z_samems.jsonl");
    const msFirst = `${headerFor("sess-ms")}\n${msgFor("ms1", "FIRST_MS  " + "c".repeat(30))}\n`;
    const msSecond = `${headerFor("sess-ms")}\n${msgFor("ms1", "SECOND_MS " + "d".repeat(30))}\n`;
    assert(Buffer.byteLength(msFirst) === Buffer.byteLength(msSecond), "same-ms rewrite fixture equal bytes");
    writeFileSync(sameMsFile, msFirst);
    const msRead1 = await recorder.timeline({ sessionPath: sameMsFile, limit: 100 });
    assert(msRead1.events.some((event) => event.id === "entry:ms1"), "same-ms fixture initial read");
    writeFileSync(sameMsFile, msSecond);
    const msRead2 = await recorder.timeline({ sessionPath: sameMsFile, limit: 100 });
    const msDetail = await recorder.event({ sessionPath: sameMsFile, eventId: "entry:ms1" });
    assert(msRead2.total === 1 && msDetail?.detail.text?.includes("SECOND_MS") && !msDetail?.detail.text?.includes("FIRST_MS"), `same-size rewrite invalidates cache: ${JSON.stringify(msDetail?.detail.text?.slice(0, 30))}`);
  }

  const small = `${headerFor("sess-small")}\n${msgFor("s1", "SMALL_CONTENT")}\n`;
  writeFileSync(rewriteFile, small);
  utimesSync(rewriteFile, new Date(Date.now() + 4000), new Date(Date.now() + 4000));
  const smallRead = await recorder.timeline({ sessionPath: rewriteFile, limit: 100 });
  assert(smallRead.events.some((event) => event.id === "entry:s1"), "small fixture read");
  const regrown = [headerFor("sess-big"), msgFor("big1", "REGROWN_ONE " + "x".repeat(80)), msgFor("big2", "REGROWN_TWO", "big1"), msgFor("big3", "REGROWN_THREE", "big2")].join("\n") + "\n";
  assert(Buffer.byteLength(regrown) > Buffer.byteLength(small), "regrown fixture larger than old offset");
  writeFileSync(rewriteFile, regrown);
  utimesSync(rewriteFile, new Date(Date.now() + 6000), new Date(Date.now() + 6000));
  const regrownRead = await recorder.timeline({ sessionPath: rewriteFile, limit: 100 });
  const regrownIds = regrownRead.events.map((event) => event.id);
  assert(regrownRead.total === 3 && regrownIds.includes("entry:big1") && regrownIds.includes("entry:big3") && !regrownIds.includes("entry:s1"), "truncate+regrow past old offset rebuilds from byte 0: " + JSON.stringify(regrownIds));

  const multiFile = path.join(sessionRoot, "--ws--", "2026-01-05T00-00-00-000Z_multi.jsonl");
  const multiText = "Привет мир 🚀 — multibyte tail";
  const multiFull = Buffer.from(`${headerFor("sess-multi")}\n${msgFor("m1", multiText)}`, "utf8");
  const emojiPos = multiFull.indexOf(Buffer.from("🚀", "utf8"));
  assert(emojiPos > 0, "multibyte fixture contains emoji marker");
  writeFileSync(multiFile, multiFull.subarray(0, emojiPos + 2));
  const multiPartial = await recorder.timeline({ sessionPath: multiFile, limit: 100 });
  assert(multiPartial.total === 0, "partial split multibyte tail is not ingested prematurely");
  writeFileSync(multiFile, multiFull);
  utimesSync(multiFile, new Date(Date.now() + 8000), new Date(Date.now() + 8000));
  const multiComplete = await recorder.timeline({ sessionPath: multiFile, limit: 100 });
  assert(multiComplete.total === 1 && multiComplete.events[0].id === "entry:m1", "multibyte tail ingested after completion");
  const multiDetail = await recorder.event({ sessionPath: multiFile, eventId: "entry:m1" });
  assert(multiDetail?.detail.text === multiText, "split multibyte tail decoded without corruption: " + JSON.stringify(multiDetail?.detail.text));

  // Summary byte cap on large events + detail truncation.
  const hugeFile = path.join(sessionRoot, "--ws--", "2026-01-02T00-00-00-000Z_huge.jsonl");
  const hugeText = "HUGE_MARKER " + "lorem ipsum dolor sit amet ".repeat(4000);
  writeFileSync(
    hugeFile,
    [
      { type: "session", version: 3, id: "sess-huge", timestamp: iso(0), cwd: workspace },
      { type: "message", id: "h1", parentId: null, timestamp: iso(1), message: { role: "user", content: [{ type: "text", text: hugeText }] } },
    ].map((line) => JSON.stringify(line)).join("\n") + "\n",
  );
  const huge = await recorder.timeline({ sessionPath: hugeFile, limit: 100 });
  assert(huge.events.length === 1, "huge session has one event");
  const serialized = Buffer.byteLength(JSON.stringify(huge.events[0]));
  assert(serialized <= 2048, "event summary capped to <= 2048 bytes: " + serialized);
  const hugeDetail = await recorder.event({ sessionPath: hugeFile, eventId: huge.events[0].id });
  assert(hugeDetail && hugeDetail.detail.text && hugeDetail.detail.text.length <= 32_000 + 32, "detail text capped: " + hugeDetail?.detail.text?.length);
  assert(hugeDetail.detail.text.includes("HUGE_MARKER"), "detail keeps head of content");

  // summarize helper.
  assert(/^\[.*\] User: /.test(mod.summarizeFlightEvent(huge.events[0])), "summarizeFlightEvent formats timestamp/title/summary");
  mod.resetFlightCache();
  const afterReset = await recorder.timeline({ sessionPath: sessionFile, limit: 100 });
  assert(afterReset.total === afterAppend.total, "cache reset re-reads session correctly");

  // P1 perf: built-event cache reuse, checkpoint revision/append invalidation,
  // targeted checkpoint lookup and lazy detail cache.
  const checkpointCalls = { list: 0, session: 0 };
  let checkpointRevision = 1;
  const mutableCheckpoints = checkpoints.map((item) => ({ ...item }));
  const trackedSource = {
    listCheckpoints: async () => {
      checkpointCalls.list += 1;
      return mutableCheckpoints;
    },
    listCheckpointsForSession: async (options) => {
      checkpointCalls.session += 1;
      const sessionId = options?.sessionId ? String(options.sessionId) : "";
      const sessionFile = options?.sessionFile ? path.resolve(String(options.sessionFile)) : "";
      return mutableCheckpoints.filter(
        (cp) => (cp.sessionFile && path.resolve(String(cp.sessionFile)) === sessionFile) || Boolean(sessionId && cp.sessionId === sessionId),
      );
    },
    getRevision: () => checkpointRevision,
  };
  const trackedRecorder = new mod.FlightRecorder({ sessionRoot, checkpoints: trackedSource });
  const tracked1 = await trackedRecorder.timeline({ sessionPath: sessionFile, limit: 100 });
  assert(checkpointCalls.session === 1 && checkpointCalls.list === 0, "timeline uses targeted session checkpoint lookup: " + JSON.stringify(checkpointCalls));
  assert(tracked1.total === afterReset.total, "tracked timeline matches reset timeline");
  const tracked2 = await trackedRecorder.timeline({ sessionPath: sessionFile, filter: "tools", limit: 100 });
  assert(checkpointCalls.session === 1 && checkpointCalls.list === 0, "built timeline cache hit skips checkpoint fetch: " + JSON.stringify(checkpointCalls));
  const trackedDetail = await trackedRecorder.event({ sessionPath: sessionFile, eventId: "entry:a1:call:call-1" });
  assert(trackedDetail?.detail.checkpoint?.id === "cp-1" && checkpointCalls.session === 1, "event cache hit skips checkpoint fetch and materializes target detail");
  const trackedDetailAgain = await trackedRecorder.event({ sessionPath: sessionFile, eventId: "entry:a1:call:call-1" });
  assert(trackedDetailAgain?.detail.checkpoint?.id === "cp-1" && checkpointCalls.session === 1, "repeated event call uses built detail cache");
  checkpointRevision += 1;
  mutableCheckpoints.push({
    ...checkpoints[1],
    id: "cp-3",
    label: "Later checkpoint",
    createdAt: baseTs + 40000,
    toolCallId: "call-late",
    entryId: "late-entry",
  });
  const tracked3 = await trackedRecorder.timeline({ sessionPath: sessionFile, limit: 100 });
  assert(checkpointCalls.session === 2 && tracked3.events.some((event) => event.id === "checkpoint:cp-3"), "checkpoint revision change rebuilds timeline: " + JSON.stringify(checkpointCalls));
  appendFileSync(
    sessionFile,
    JSON.stringify({ type: "message", id: "u4", parentId: "u3", timestamp: iso(40), message: { role: "user", content: [{ type: "text", text: "Tracked cache followup" }] } }) + "\n",
  );
  const tracked4 = await trackedRecorder.timeline({ sessionPath: sessionFile, limit: 100 });
  assert(checkpointCalls.session === 2 && tracked4.total === tracked3.total + 1, "session append rebuilds events without refetching checkpoints: " + JSON.stringify(checkpointCalls));
  const trackedTail = await trackedRecorder.timeline({ sessionPath: sessionFile, limit: 100 });
  assert(checkpointCalls.session === 2 && trackedTail.total === tracked4.total, "repeated timeline after append is stable");

  // P1 perf: session and built caches are bounded LRU and reset clears both.
  mod.resetFlightCache();
  const boundedPaths = [];
  for (let index = 0; index < 10; index += 1) {
    const boundedFile = path.join(sessionRoot, "--ws--", `2026-01-06T00-00-${String(index).padStart(2, "0")}-000Z_bounded${index}.jsonl`);
    writeFileSync(boundedFile, `${headerFor(`sess-bounded-${index}`)}\n${msgFor(`b${index}`, `BOUNDED_${index}`)}\n`);
    boundedPaths.push(boundedFile);
    await recorder.timeline({ sessionPath: boundedFile, limit: 10 });
  }
  const boundedStats = mod.getFlightCacheStats();
  assert(
    typeof boundedStats?.sessions === "number" && boundedStats.sessions > 0 && boundedStats.sessions <= boundedStats.maxSessions && boundedStats.maxSessions <= 8,
    "session cache is bounded: " + JSON.stringify(boundedStats),
  );
  assert(
    typeof boundedStats?.built === "number" && boundedStats.built > 0 && boundedStats.built <= boundedStats.maxBuilt && boundedStats.maxBuilt <= 8,
    "built event cache is bounded: " + JSON.stringify(boundedStats),
  );
  const evictedReread = await recorder.timeline({ sessionPath: boundedPaths[0], limit: 10 });
  assert(evictedReread.total === 1 && evictedReread.events[0].id === "entry:b0", "LRU-evicted session re-reads correctly");
  mod.resetFlightCache();
  const resetStats = mod.getFlightCacheStats();
  assert(resetStats.sessions === 0 && resetStats.built === 0, "resetFlightCache clears bounded caches: " + JSON.stringify(resetStats));
  console.log("FLIGHT_RECORDER_OK");
} finally {
  rmSync(root, { recursive: true, force: true });
}
