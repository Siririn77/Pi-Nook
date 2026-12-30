import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";
await build({ entryPoints: ["src/lib/nook.ts"], bundle: true, format: "esm", outfile: "/tmp/nook-lib.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/nook-lib.mjs").href);
const run = (snapshot) => mod.nookStateFromSession({ busy: false, compacting: false, toolExec: {}, swarmGroups: [], ...snapshot });
const cases = [
  ["rest", { busy: false }],
  ["think", { busy: true }],
  ["think", { busy: true, compacting: true }],
  ["work-type", { busy: true, toolExec: { a: { status: "running", name: "edit" } } }],
  ["work-study", { busy: true, toolExec: { a: { status: "running", name: "read" } } }],
  ["work-plan", { busy: true, toolExec: { a: { status: "running", name: "plan" } } }],
  ["swarm", { busy: true, toolExec: { a: { status: "running", name: "subagent" } } }],
  ["swarm", { busy: true, swarmGroups: [{ status: "running" }] }],
  ["rest", { busy: false, toolExec: { a: { status: "running", name: "edit" } } }],
  ["work-study", { busy: true, toolExec: { a: { status: "done", name: "edit" }, b: { status: "running", name: "grep" } } }],
];
let fail = 0;
for (const [expected, snapshot] of cases) {
  const actual = run(snapshot);
  if (actual !== expected) { fail++; console.log("FAIL", expected, actual, snapshot); }
}
console.log(fail ? `FAILED ${fail}` : "NOOK_LIB_OK");
process.exit(fail ? 1 : 0);
