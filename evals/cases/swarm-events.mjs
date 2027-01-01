import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const assert = (cond, message) => {
  if (!cond) throw new Error(`SWARM_EVENTS_FAIL: ${message}`);
};
const tmp = mkdtempSync(path.join(os.tmpdir(), "swarm-events-"));
const bundleDir = path.join(tmp, "bundles");
try {
  await build({
    entryPoints: [
      path.join(root, "src/lib/swarm-events.ts"),
      path.join(root, "src/lib/swarm-graph.ts"),
      path.join(root, "src/lib/office.ts"),
      path.join(root, "src/lib/swarm-review.ts"),
      path.join(root, "electron/swarm-transcript.ts"),
    ],
    outdir: bundleDir,
    outbase: root,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
  const eventsLib = await import(pathToFileURL(path.join(bundleDir, "src/lib/swarm-events.js")).href);
  const graphLib = await import(pathToFileURL(path.join(bundleDir, "src/lib/swarm-graph.js")).href);
  const officeLib = await import(pathToFileURL(path.join(bundleDir, "src/lib/office.js")).href);
  const reviewLib = await import(pathToFileURL(path.join(bundleDir, "src/lib/swarm-review.js")).href);
  const transcriptLib = await import(pathToFileURL(path.join(bundleDir, "electron/swarm-transcript.js")).href);

  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const agent = (overrides = {}) => ({
    id: "a",
    groupId: "g1",
    index: 0,
    displayName: "Zippy Archibald",
    task: "Do work in electron/swarm.ts",
    role: "coder",
    isolation: "worktree",
    tools: ["read", "edit"],
    cwd: "/repo",
    dependsOn: [],
    status: "queued",
    depth: 1,
    createdAt: 1,
    tokens: usage,
    cost: 0,
    turns: 0,
    toolCalls: 0,
    lastText: "",
    output: "full output ".repeat(300),
    changedFiles: [],
    ...overrides,
  });
  const group = (agents, overrides = {}) => ({
    id: "g1",
    title: "Group",
    cwd: "/repo",
    createdAt: 10,
    updatedAt: 10,
    status: "running",
    concurrency: 4,
    maxDepth: 2,
    depth: 0,
    tokens: usage,
    cost: 0,
    agents,
    ...overrides,
  });

  // mergeSwarmGroups / applySwarmState regression: single group update must not drop others
  const g1 = group([agent({ output: "full ".repeat(1000), outputPreview: "full …", status: "running" })], { id: "g1", createdAt: 20 });
  const g2 = group([agent({ groupId: "g2", id: "b", status: "completed" })], { id: "g2", createdAt: 10 });
  const mergedSingle = eventsLib.mergeSwarmGroups([g1, g2], [group([agent({ output: "short...[truncated]", outputPreview: "short", status: "completed" })], { id: "g1", createdAt: 20, status: "completed" })], false);
  assert(mergedSingle.length === 2, "single-group update keeps existing groups: " + mergedSingle.length);
  const mergedG1 = mergedSingle.find((g) => g.id === "g1");
  assert(mergedG1.status === "completed", "incoming group fields win");
  assert(mergedG1.agents[0].output.startsWith("full "), "truncated slim output does not overwrite full output");
  const replaced = eventsLib.mergeSwarmGroups([g1, g2], [g2], true);
  assert(replaced.length === 1 && replaced[0].id === "g2", "replace mode drops groups missing from full state");

  // events merge: dedupe, order, cap, agent filter
  const ev = (seq, extra = {}) => ({ seq, groupId: "g1", recordType: "tool_start", timestamp: 100 + seq, ...extra });
  const mergedEvents = eventsLib.mergeSwarmEvents(
    [ev(2), ev(1)],
    [ev(2, { toolName: "edit" }), ev(3)],
    2,
  );
  assert(mergedEvents.length === 2, "events merge caps list: " + mergedEvents.length);
  assert(mergedEvents[0].seq === 2 && mergedEvents[0].toolName === "edit" && mergedEvents[1].seq === 3, "events merge dedupes and keeps latest payload/order");
  const filtered = eventsLib.swarmEventsForAgent([ev(1, { agentId: "a" }), ev(2, { agentId: "b" }), ev(3, {})], "g1", "a");
  assert(filtered.length === 2 && filtered.some((e) => !e.agentId), "agent event filter keeps own + group-level events");
  assert(eventsLib.swarmEventsForAgent([ev(1, { agentId: "b" })], "g1", "a").length === 0, "agent event filter excludes other agents");
  assert(/tool edit started/.test(eventsLib.swarmEventSummary(ev(1, { recordType: "tool_start", toolName: "edit" }))), "event summary describes tool start");
  assert(/soft deadline/.test(eventsLib.swarmEventSummary(ev(2, { recordType: "timeout" }))), "event summary describes timeout");
  assert(/provider retry 1\/3 in 2s/.test(eventsLib.swarmEventSummary(ev(3, { recordType: "auto_retry", attempt: 1, maxAttempts: 3, delayMs: 2000 }))), "event summary describes Pi auto retry");
  assert(/retrying subagent 2\/3 in 4s/.test(eventsLib.swarmEventSummary(ev(4, { recordType: "agent_retry", attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: "upstream hiccup" }))), "event summary describes swarm-level retry");
  const idleGroup = group([agent({ status: "completed" })], { id: "g3", status: "completed" });
  assert(eventsLib.activeSwarmAgents([idleGroup, g2]).length === 0, "only running groups expose active agents");
  const activeGroups = eventsLib.activeSwarmAgents([group([agent({ status: "running" }), agent({ id: "q", status: "queued" }), agent({ id: "d", status: "completed" })], { status: "running" })]);
  assert(activeGroups.length === 2, "activeSwarmAgents counts running/queued/awaiting agents");

  // swarm graph layers / edges / cycles / empty
  const graph = graphLib.buildSwarmGraph([
    agent({ id: "a", status: "completed", dependsOn: [] }),
    agent({ id: "b", status: "running", dependsOn: ["a"] }),
    agent({ id: "c", status: "awaiting_decision", dependsOn: ["a"], awaitingDecision: true }),
    agent({ id: "d", status: "queued", dependsOn: ["b", "c"] }),
  ]);
  const node = (id) => graph.nodes.find((n) => n.id === id);
  assert(node("a").layer === 0 && node("b").layer === 1 && node("c").layer === 1 && node("d").layer === 2, "graph layers follow dependsOn: " + JSON.stringify(graph.nodes.map((n) => [n.id, n.layer])));
  assert(graph.edges.length === 4, "graph edges count: " + graph.edges.length);
  assert(graph.edges.some((e) => e.from === "b" && e.to === "d" && e.path.startsWith("M ")), "graph edges carry svg paths");
  assert(graph.awaitingCount === 1 && graph.runningCount === 1 && graph.completedCount === 1, "graph stats reflect statuses");
  assert(node("a").x < node("b").x && node("b").x < node("d").x, "graph nodes advance left-to-right by layer");
  const emptyGraph = graphLib.buildSwarmGraph([]);
  assert(emptyGraph.nodes.length === 0 && emptyGraph.edges.length === 0 && emptyGraph.layers === 1, "empty graph is safe");
  const cyclic = graphLib.buildSwarmGraph([agent({ id: "x", dependsOn: ["y"] }), agent({ id: "y", dependsOn: ["x"] })]);
  assert(cyclic.nodes.length === 2 && cyclic.edges.length === 2, "cyclic graph does not hang and keeps edges");

  // office scene mapping
  const officeAgents = [
    agent({ id: "run", status: "running", activity: "tool edit", dependsOn: [] }),
    agent({ id: "wait", status: "running", activity: "thinking", dependsOn: [] }),
    agent({ id: "ask", status: "running", awaitingDecision: true, activity: "awaiting decision", dependsOn: [] }),
    agent({ id: "queued", status: "queued", dependsOn: [] }),
    agent({ id: "fail", status: "failed", error: "boom", dependsOn: [] }),
    agent({ id: "done", status: "completed", dependsOn: [] }),
    agent({ id: "recall", status: "recalled", dependsOn: [] }),
    agent({ id: "cancel", status: "cancelled", dependsOn: [] }),
  ];
  const scene = officeLib.buildOfficeScene([group(officeAgents)]);
  const place = (id) => scene.placements.find((p) => p.agentId === id);
  assert(place("run").zone === "desk" && place("run").pose === "work-type", "running edit Nook works at desk: " + JSON.stringify(place("run")));
  assert(place("wait").zone === "desk" && place("wait").pose === "think", "running think Nook thinks at desk");
  assert(place("ask").zone === "board" && place("ask").pose === "ask" && place("ask").awaitingDecision, "awaited Nook stands at decision board");
  assert(place("queued").zone === "lounge" && place("queued").pose === "rest" && !place("queued").sleeping, "queued Nook waits in lounge");
  assert(place("fail").zone === "corner" && place("fail").pose === "error", "failed Nook in corner");
  assert(place("done").zone === "bed" && place("done").pose === "sleep" && place("done").sleeping === true, "completed Nook sleeps in bed");
  assert(place("recall").zone === "couch" && place("recall").pose === "rest" && !place("recall").sleeping, "recalled Nook sits on couch (not asleep)");
  assert(place("cancel").zone === "couch" && place("cancel").pose === "rest", "cancelled Nook sits on couch");
  assert(scene.active === true && scene.live === true && scene.awaitingCount === 1 && scene.runningCount === 2 && scene.sleepingCount === 1, "office scene stats: " + JSON.stringify({ active: scene.active, live: scene.live, awaiting: scene.awaitingCount, running: scene.runningCount, sleeping: scene.sleepingCount }));
  assert(scene.zones.desk.length === 2 && scene.zones.bed.length === 1, "office zone buckets populated");
  const idleScene = officeLib.buildOfficeScene([group([agent({ status: "completed" })], { status: "completed" })]);
  assert(idleScene.live === false && idleScene.active === false, "completed-only office is idle (0 live animations)");
  const bashScene = officeLib.buildOfficeScene([group([agent({ status: "running", activity: "tool bash" })])]);
  assert(bashScene.placements[0].pose === "terminal", "bash tool shows terminal pose");
  const studyScene = officeLib.buildOfficeScene([group([agent({ status: "running", activity: "tool read" })])]);
  assert(studyScene.placements[0].pose === "work-study", "read tool shows study pose");

  // review per-file diff parser
  const sampleDiff = [
    "diff --git a/src/one.ts b/src/one.ts",
    "index 111..222 100644",
    "--- a/src/one.ts",
    "+++ b/src/one.ts",
    "@@ -1 +1,2 @@",
    "-old",
    "+new",
    "+more",
    "diff --git a/asset.png b/asset.png",
    "new file mode 100644",
    "Binary files /dev/null and b/asset.png differ",
    "diff --git a/old.txt b/old.txt",
    "deleted file mode 100644",
    "--- a/old.txt",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-gone",
  ].join("\n");
  const parsedDiff = reviewLib.parseFileDiffs(`\n${sampleDiff}\n`);
  assert(parsedDiff.length === 3, "parser splits per-file diffs and ignores blank preamble: " + parsedDiff.length);
  const one = parsedDiff.find((d) => d.file === "src/one.ts");
  const binary = parsedDiff.find((d) => d.file === "asset.png");
  const deleted = parsedDiff.find((d) => d.file === "old.txt");
  assert(one && one.additions === 2 && one.deletions === 1 && one.diff.includes("src/one.ts"), "text file stats parsed");
  assert(binary && binary.binary === true && binary.isNew === true, "binary new file parsed");
  assert(deleted && deleted.isDeleted === true && deleted.deletions === 1, "deleted file parsed");
  assert(reviewLib.parseFileDiffs("").length === 0, "empty diff returns no files");
  const byPath = reviewLib.parseFileDiffsByPath(sampleDiff);
  assert(byPath["src/one.ts"] && byPath["asset.png"], "byPath index covers files");

  // transcript path guard + parsing + caps + incremental append
  const agentDir = path.join(tmp, "agent");
  const swarmDir = path.join(agentDir, "sessions", "swarm");
  mkdirSync(swarmDir, { recursive: true });
  const sessionPath = path.join(swarmDir, "child.jsonl");
  const lines = [
    { type: "session", version: 3, id: "sess", timestamp: "2026-01-01T00:00:00.000Z" },
    { type: "message", id: "e1", timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Goal: inspect electron/swarm.ts" }] } },
    { type: "message", id: "e2", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", model: "mock-model", stopReason: "toolUse", content: [{ type: "thinking", thinking: "Let me check the file" }, { type: "text", text: "Checking now" }, { type: "toolCall", id: "call1", name: "read", arguments: { path: "electron/swarm.ts", pad: "x".repeat(5000) } }] } },
    { type: "message", id: "e3", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "toolResult", toolCallId: "call1", toolName: "read", content: [{ type: "text", text: "R".repeat(10000) }], isError: false } },
    { type: "custom", id: "e4", customType: "nook-note", timestamp: "2026-01-01T00:00:04.000Z", data: { ok: true } },
  ];
  writeFileSync(sessionPath, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const transcript = transcriptLib.readSwarmTranscript(agentDir, sessionPath);
  assert(!transcript.error, "valid transcript reads without error: " + transcript.error);
  const kinds = transcript.events.map((e) => e.kind);
  assert(kinds.includes("user") && kinds.includes("thinking") && kinds.includes("assistant") && kinds.includes("tool_call") && kinds.includes("tool_result") && kinds.includes("meta"), "transcript exposes all entry kinds: " + JSON.stringify(kinds));
  const toolCall = transcript.events.find((e) => e.kind === "tool_call");
  assert(toolCall.toolName === "read" && toolCall.toolCallId === "call1" && toolCall.args.length <= 4020, "tool call args are capped: " + (toolCall.args || "").length);
  assert(/truncated/.test(toolCall.args), "long tool args marked truncated");
  const toolResult = transcript.events.find((e) => e.kind === "tool_result");
  assert(toolResult.output.length <= 8020 && /truncated/.test(toolResult.output), "tool result output capped at 8KB: " + toolResult.output.length);
  // incremental append: cached reader picks up only new lines
  writeFileSync(sessionPath, readFileSync(sessionPath, "utf8") + JSON.stringify({ type: "message", id: "e5", timestamp: "2026-01-01T00:00:05.000Z", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "APPENDED_FINAL" }] } }) + "\n");
  const transcript2 = transcriptLib.readSwarmTranscript(agentDir, sessionPath);
  assert(transcript2.events.length === transcript.events.length + 1, "incremental read appends new entries: " + transcript.events.length + " -> " + transcript2.events.length);
  assert(transcript2.events.some((e) => e.text === "APPENDED_FINAL"), "incremental transcript sees appended text");
  // path guards
  const outside = path.join(tmp, "outside.jsonl");
  writeFileSync(outside, "{}\n");
  assert(transcriptLib.readSwarmTranscript(agentDir, outside).error, "outside path rejected");
  assert(transcriptLib.readSwarmTranscript(agentDir, path.join(swarmDir, "..", "..", "outside.jsonl")).error, "traversal rejected");
  assert(transcriptLib.readSwarmTranscript(agentDir, path.join(swarmDir, "child.txt")).error, "non-jsonl rejected");
  const escapeLink = path.join(swarmDir, "escape.jsonl");
  try {
    symlinkSync(outside, escapeLink);
    assert(transcriptLib.readSwarmTranscript(agentDir, escapeLink).error, "symlink escape rejected");
  } catch {
    // symlink creation can be unavailable on some filesystems; non-fatal
  }
  assert(transcriptLib.resolveSwarmTranscriptPath(agentDir, sessionPath) === path.resolve(sessionPath), "resolve valid transcript path");
  const customAgentDir = path.join(tmp, "custom-agent");
  const customSwarmDir = path.join(customAgentDir, "custom-sessions", "swarm");
  mkdirSync(customSwarmDir, { recursive: true });
  writeFileSync(path.join(customAgentDir, "settings.json"), JSON.stringify({ sessionDir: "custom-sessions" }));
  const customSession = path.join(customSwarmDir, "custom.jsonl");
  writeFileSync(customSession, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const customTranscript = transcriptLib.readSwarmTranscript(customAgentDir, customSession);
  assert(!customTranscript.error && customTranscript.events.length > 0, "swarm transcript honors settings.sessionDir: " + customTranscript.error);
  const defaultRootForCustom = path.join(customAgentDir, "sessions", "swarm", "custom.jsonl");
  assert(transcriptLib.readSwarmTranscript(customAgentDir, defaultRootForCustom).error, "non-custom session root rejected when settings.sessionDir is set");
  transcriptLib.resetSwarmTranscriptCache();
  const transcript3 = transcriptLib.readSwarmTranscript(agentDir, sessionPath);
  assert(transcript3.events.length === transcript2.events.length, "reset cache re-reads full transcript deterministically");

  // Hardened cache (RT-06): no-newline tail, same-size rewrite,
  // truncate+regrow larger, split multibyte UTF-8 across reads.
  const noNlPath = path.join(swarmDir, "nonl.jsonl");
  writeFileSync(noNlPath, JSON.stringify({ type: "session", version: 3, id: "no-nl", timestamp: "2026-01-01T00:00:00.000Z" }) + "\n" + JSON.stringify({ type: "message", id: "n1", timestamp: "2026-01-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text: "NO_NEWLINE_FINAL" }] } }));
  const noNl1 = transcriptLib.readSwarmTranscript(agentDir, noNlPath);
  assert(!noNl1.error && noNl1.events.some((e) => e.text === "NO_NEWLINE_FINAL"), "complete trailing JSON entry without newline is surfaced");
  const noNl2 = transcriptLib.readSwarmTranscript(agentDir, noNlPath);
  assert(noNl2.events.length === noNl1.events.length, "repeated read of no-newline transcript is stable");

  const rwPath = path.join(swarmDir, "rewrite.jsonl");
  const rwHeader = JSON.stringify({ type: "session", version: 3, id: "rw", timestamp: "2026-01-01T00:00:00.000Z" });
  const rwLine = (id, text) => JSON.stringify({ type: "message", id, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text }] } });
  const rwFirst = `${rwHeader}\n${rwLine("r1", "ALPHA_FIRST " + "a".repeat(40))}\n`;
  const rwSecond = `${rwHeader}\n${rwLine("r1", "OMEGA_SECOND" + "b".repeat(40))}\n`;
  assert(Buffer.byteLength(rwFirst) === Buffer.byteLength(rwSecond), "same-size rewrite fixture equal bytes");
  writeFileSync(rwPath, rwFirst);
  const rwRead1 = transcriptLib.readSwarmTranscript(agentDir, rwPath);
  assert(rwRead1.events.some((e) => e.text === "ALPHA_FIRST " + "a".repeat(40)), "rewrite fixture initial read");
  writeFileSync(rwPath, rwSecond);
  utimesSync(rwPath, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
  const rwRead2 = transcriptLib.readSwarmTranscript(agentDir, rwPath);
  assert(rwRead2.events.length === 1 && rwRead2.events[0].text === "OMEGA_SECOND" + "b".repeat(40), "same-size rewrite invalidates transcript cache: " + JSON.stringify(rwRead2.events.map((e) => e.text)));

  const regrowPath = path.join(swarmDir, "regrow.jsonl");
  const smallBuf = `${rwHeader}\n${rwLine("s1", "SMALL_CONTENT")}\n`;
  writeFileSync(regrowPath, smallBuf);
  const regrow1 = transcriptLib.readSwarmTranscript(agentDir, regrowPath);
  assert(regrow1.events.length === 1 && regrow1.events[0].text === "SMALL_CONTENT", "regrow fixture initial read");
  const regrownBuf = [
    rwHeader,
    rwLine("g1", "REGROWN_ONE " + "x".repeat(80)),
    rwLine("g2", "REGROWN_TWO"),
    rwLine("g3", "REGROWN_THREE"),
  ].join("\n") + "\n";
  assert(Buffer.byteLength(regrownBuf) > Buffer.byteLength(smallBuf), "regrown transcript fixture larger than old offset");
  writeFileSync(regrowPath, regrownBuf);
  utimesSync(regrowPath, new Date(Date.now() + 4000), new Date(Date.now() + 4000));
  const regrow2 = transcriptLib.readSwarmTranscript(agentDir, regrowPath);
  const regrowTexts = regrow2.events.map((e) => e.text);
  assert(regrow2.events.length === 3 && regrowTexts.some((t) => String(t).startsWith("REGROWN_ONE")) && regrowTexts.some((t) => t === "REGROWN_THREE") && !regrowTexts.includes("SMALL_CONTENT"), "truncate+regrow transcript rebuilds without stale events: " + JSON.stringify(regrowTexts));

  const multiPath = path.join(swarmDir, "multibyte.jsonl");
  const multiText = "Привет мир 🚀 — split tail";
  const multiFull = Buffer.from(`${rwHeader}\n${rwLine("m1", multiText)}`, "utf8");
  const emojiPos = multiFull.indexOf(Buffer.from("🚀", "utf8"));
  assert(emojiPos > 0, "multibyte transcript fixture contains emoji marker");
  writeFileSync(multiPath, multiFull.subarray(0, emojiPos + 2));
  const multiPartial = transcriptLib.readSwarmTranscript(agentDir, multiPath);
  assert(!multiPartial.error && multiPartial.events.length === 0, "partial split multibyte tail is not surfaced yet");
  writeFileSync(multiPath, multiFull);
  utimesSync(multiPath, new Date(Date.now() + 6000), new Date(Date.now() + 6000));
  const multiComplete = transcriptLib.readSwarmTranscript(agentDir, multiPath);
  assert(multiComplete.events.length === 1 && multiComplete.events[0].text === multiText, "split multibyte transcript tail decoded without corruption: " + JSON.stringify(multiComplete.events.map((e) => e.text)));
  assert(transcriptLib.readSwarmTranscript(agentDir, path.join(swarmDir, "missing.jsonl")).error, "missing file returns error");
  console.log("SWARM_EVENTS_OK", JSON.stringify({
    graphNodes: graph.nodes.length,
    graphEdges: graph.edges.length,
    officePlacements: scene.placements.length,
    parsedFiles: parsedDiff.length,
    transcriptEvents: transcript3.events.length,
  }));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
