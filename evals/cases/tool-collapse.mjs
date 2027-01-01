/**
 * tool-collapse — pure contract for tool-card auto-collapse:
 * live turns keep tool cards expanded, settled turns collapse them, manual
 * overrides win and persist in session UI memory, and live-turn key detection
 * starts at the last user message while the store is busy.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  if (!cond) throw new Error("ASSERT: " + msg);
};
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  checks += 1;
  if (a !== b) throw new Error(`ASSERT: ${msg}\n  actual:   ${a}\n  expected: ${b}`);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "tool-collapse-unit-"));
try {
  await build({
    entryPoints: ["src/lib/tool-collapse.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "tool-collapse.mjs"),
    platform: "node",
  });
  const mod = await import(pathToFileURL(path.join(tmp, "tool-collapse.mjs")).href);

  // 1. Automatic state: live turn or live execution expands; settled collapses.
  eq(mod.resolveToolCollapse(), { open: false, collapsed: true, auto: true }, "default/empty input collapses");
  eq(
    mod.resolveToolCollapse({ liveTurn: true, running: false, override: null }),
    { open: true, collapsed: false, auto: true },
    "live turn keeps tool card expanded",
  );
  eq(
    mod.resolveToolCollapse({ liveTurn: false, running: true, override: null }),
    { open: true, collapsed: false, auto: true },
    "running execution stays expanded even without live turn flag",
  );
  eq(
    mod.resolveToolCollapse({ liveTurn: false, running: false, override: null }),
    { open: false, collapsed: true, auto: true },
    "settled completed tool collapses",
  );
  eq(
    mod.resolveToolCollapse({ liveTurn: true, running: true, override: true }),
    { open: true, collapsed: false, auto: false },
    "manual open override wins on live running tool",
  );

  // 2. Manual override precedence + toggling.
  eq(
    mod.resolveToolCollapse({ liveTurn: false, running: false, override: true }),
    { open: true, collapsed: false, auto: false },
    "manual open persists after turn settles",
  );
  eq(
    mod.resolveToolCollapse({ liveTurn: true, running: true, override: false }),
    { open: false, collapsed: true, auto: false },
    "manual collapse wins while live/running",
  );
  eq(mod.nextToolCollapseOverride(false), true, "toggle expands a collapsed row");
  eq(mod.nextToolCollapseOverride(true), false, "toggle collapses an expanded row");

  // 3. Live-turn message keys stop at the last user message while busy.
  const messages = [
    { key: "u1", role: "user" },
    { key: "a1", role: "assistant" },
    { key: "r1", role: "toolResult" },
    { key: "u2", role: "user" },
    { key: "a2", role: "assistant" },
    { key: "a3", role: "assistant" },
  ];
  eq(
    [...mod.liveTurnMessageKeys(messages, true)],
    ["u2", "a2", "a3"],
    "active turn keys include messages after the last user message",
  );
  eq([...mod.liveTurnMessageKeys(messages, false)], [], "settled store has no live turn keys");
  eq([...mod.liveTurnMessageKeys([], true)], [], "empty message list has no live turn keys");
  eq(
    [...mod.liveTurnMessageKeys([{ key: "a1", role: "assistant" }, { key: "a2", role: "assistant" }], true)],
    ["a1", "a2"],
    "busy list without a user message treats all messages as live",
  );
  eq(
    [...mod.liveTurnMessageKeys([{ key: "u1", role: "user" }, { key: "", role: "assistant" }, { role: "assistant" }], true)],
    ["u1"],
    "missing/empty keys are ignored",
  );

  // 4. Session override persistence store.
  const key = "call_collapse_unit";
  eq(mod.getToolCollapseOverride(key), null, "no override by default");
  mod.setToolCollapseOverride(key, true);
  eq(mod.getToolCollapseOverride(key), true, "manual open override stored");
  mod.setToolCollapseOverride(key, false);
  eq(mod.getToolCollapseOverride(key), false, "manual collapse override stored");
  mod.setToolCollapseOverride(key, null);
  eq(mod.getToolCollapseOverride(key), null, "null override clears stored state");
  mod.setToolCollapseOverride("", true);
  eq(mod.getToolCollapseOverride(""), null, "empty key is ignored");
  mod.setToolCollapseOverride("call_clear_a", true);
  mod.setToolCollapseOverride("call_clear_b", false);
  mod.clearToolCollapseOverrides();
  eq(mod.getToolCollapseOverride("call_clear_a"), null, "clear resets first override");
  eq(mod.getToolCollapseOverride("call_clear_b"), null, "clear resets second override");
  for (let i = 0; i < 505; i++) mod.setToolCollapseOverride(`call_cap_${i}`, true);
  eq(mod.getToolCollapseOverride("call_cap_0"), null, "oldest override evicted past cap");
  eq(mod.getToolCollapseOverride("call_cap_504"), true, "newest override kept under cap");

  console.log(`TOOL_COLLAPSE_OK ${checks}`);
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}
