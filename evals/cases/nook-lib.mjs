import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";
await build({ entryPoints: ["src/lib/nook.ts"], bundle: true, format: "esm", outfile: "/tmp/nook-lib.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/nook-lib.mjs").href);
const run = (snapshot) => mod.nookStateFromSession({ busy: false, compacting: false, toolExec: {}, swarmGroups: [], ...snapshot });
const cases = [
  ["rest", { busy: false }],
  ["sleep", { busy: false, idle: true }],
  ["browser", { busy: false, idle: true, browserOpen: true }],
  ["terminal", { busy: false, terminalOpen: true }],
  ["browser", { busy: false, browserOpen: true }],
  ["think", { busy: true }],
  ["compact", { busy: true, compacting: true }],
  ["ask", { busy: false, dialogs: [{ id: "d1" }] }],
  ["ask", { busy: true, toolExec: { a: { status: "running", name: "ask_user_question" } } }],
  ["work-type", { busy: true, toolExec: { a: { status: "running", name: "edit" } } }],
  ["work-type", { busy: true, toolExec: { a: { status: "running", name: "write" } } }],
  ["terminal", { busy: true, toolExec: { a: { status: "running", name: "bash" } } }],
  ["work-study", { busy: true, toolExec: { a: { status: "running", name: "read" } } }],
  ["work-study", { busy: true, toolExec: { a: { status: "running", name: "web_search" } } }],
  ["work-plan", { busy: true, toolExec: { a: { status: "running", name: "plan" } } }],
  ["browser", { busy: true, toolExec: { a: { status: "running", name: "browser_open" } } }],
  ["swarm", { busy: true, toolExec: { a: { status: "running", name: "subagent" } } }],
  ["swarm", { busy: true, swarmGroups: [{ status: "running" }] }],
  ["error", { busy: false, lastOutcome: "error", done: true }],
  ["done", { busy: false, lastOutcome: "ok", done: true }],
  ["rest", { busy: false, lastOutcome: "aborted", done: true }],
  ["done", { busy: false, done: true, browserOpen: true }],
  ["rest", { busy: false, toolExec: { a: { status: "running", name: "edit" } } }],
  ["work-study", { busy: true, toolExec: { a: { status: "done", name: "edit" }, b: { status: "running", name: "grep" } } }],
  ["compact", { busy: true, compacting: true, dialogs: [{ id: "d1" }] }],
  ["compact", { busy: true, compacting: true, toolExec: { a: { status: "running", name: "bash" } } }],
  ["swarm", { busy: true, compacting: true, swarmGroups: [{ status: "running" }] }],
];
let fail = 0;
for (const [expected, snapshot] of cases) {
  const actual = run(snapshot);
  if (actual !== expected) {
    fail++;
    console.log("FAIL", expected, actual, snapshot);
  }
}

// --- Session-scoped swarm visual state -------------------------------------
const swarmGroup = (overrides = {}) => ({
  id: "g1",
  title: "Group",
  cwd: "/repo",
  createdAt: 1,
  updatedAt: 1,
  status: "running",
  concurrency: 2,
  maxDepth: 2,
  depth: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  cost: 0,
  agents: [],
  ...overrides,
});
const groupA = swarmGroup({ id: "ga", sessionId: "session-a", sessionPath: "/sessions/a.jsonl" });
const groupB = swarmGroup({ id: "gb", sessionId: "session-b", sessionPath: "/sessions/b.jsonl", status: "completed" });
const legacyGroup = swarmGroup({ id: "legacy" });
const sessionCases = [
  ["rest", { busy: false, swarmGroups: [groupA], sessionPath: "/sessions/b.jsonl", sessionId: "session-b" }],
  ["think", { busy: true, swarmGroups: [groupA], sessionPath: "/sessions/b.jsonl", sessionId: "session-b" }],
  ["swarm", { busy: true, swarmGroups: [groupA], sessionPath: "/sessions/a.jsonl", sessionId: "session-a" }],
  ["swarm", { busy: true, swarmGroups: [groupA], sessionPath: null, sessionId: "session-a" }],
  ["swarm", { busy: true, swarmGroups: [groupA], sessionPath: "/sessions/a.jsonl", sessionId: null }],
  ["rest", { busy: false, swarmGroups: [groupA, groupB], sessionPath: "/sessions/b.jsonl", sessionId: "session-b" }],
  ["swarm", { busy: false, swarmGroups: [groupA, swarmGroup({ id: "gb2", sessionId: "session-b", sessionPath: "/sessions/b.jsonl" })], sessionPath: "/sessions/b.jsonl", sessionId: "session-b" }],
  ["swarm", { busy: true, swarmGroups: [legacyGroup], sessionPath: "/sessions/b.jsonl", sessionId: "session-b" }],
  ["rest", { busy: false, swarmGroups: [groupA], sessionPath: null, sessionId: null }],
];
for (const [expected, snapshot] of sessionCases) {
  const actual = run(snapshot);
  if (actual !== expected) {
    fail++;
    console.log("FAIL session", expected, actual, JSON.stringify(snapshot));
  }
}
if (typeof mod.swarmGroupsForSession !== "function" || typeof mod.swarmGroupMatchesSession !== "function") {
  fail++;
  console.log("FAIL session helpers missing");
} else {
  const onlyB = mod.swarmGroupsForSession([groupA, groupB, legacyGroup], {
    sessionPath: "/sessions/b.jsonl/",
    sessionId: "session-b",
  });
  const onlyBIds = onlyB.map((group) => group.id).sort().join(",");
  if (onlyBIds !== "gb,legacy") {
    fail++;
    console.log("FAIL session filter", onlyBIds);
  }
  const winPath = mod.swarmGroupsForSession(
    [swarmGroup({ id: "win", sessionPath: "C:\\Work\\B.jsonl" })],
    { sessionPath: "C:/Work/B.jsonl/" },
  );
  if (winPath.length !== 1 || winPath[0].id !== "win") {
    fail++;
    console.log("FAIL normalized path match", JSON.stringify(winPath));
  }
}
console.log(fail ? `FAILED ${fail}` : `NOOK_LIB_OK ${cases.length + sessionCases.length}`);
process.exit(fail ? 1 : 0);
