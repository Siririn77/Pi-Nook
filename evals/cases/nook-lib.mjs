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
console.log(fail ? `FAILED ${fail}` : `NOOK_LIB_OK ${cases.length}`);
process.exit(fail ? 1 : 0);
