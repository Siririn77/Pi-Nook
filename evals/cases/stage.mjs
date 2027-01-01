/**
 * stage — Nocturne Stage v1: isolated git worktree rehearsals, diff, promote
 * with safety checkpoint + conflict abort, discard, non-git handling.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

await build({
  entryPoints: ["electron/stage.ts"],
  bundle: true,
  format: "esm",
  outfile: "/tmp/stage-mod.mjs",
  platform: "node",
  external: ["electron"],
});
await build({
  entryPoints: ["electron/checkpoints.ts"],
  bundle: true,
  format: "esm",
  outfile: "/tmp/checkpoints-mod.mjs",
  platform: "node",
  external: ["electron"],
});
const mod = await import(pathToFileURL("/tmp/stage-mod.mjs").href);
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-stage-"));
const repo = path.join(tmp, "repo");
const stageRoot = path.join(tmp, "stage");
const checkpointsDir = path.join(tmp, "checkpoints");
mkdirSync(repo, { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" } });
git("init", "-q");
writeFileSync(path.join(repo, "README.md"), "hello\n");
writeFileSync(path.join(repo, "app.ts"), "export const value = 1;\n");
git("add", "-A");
git("commit", "-qm", "init");

const { CheckpointService } = await import(pathToFileURL("/tmp/checkpoints-mod.mjs").href);
const checkpoints = new CheckpointService({ checkpointsDir });
const stage = new mod.StageService({ stageRoot, checkpoints });

try {
  // non-git workspace rejected
  const plain = path.join(tmp, "plain");
  mkdirSync(plain);
  const plainList = await stage.listTakes(plain);
  assert(!plainList.ok && plainList.error, "non-git workspace rejected");

  // create take
  const created = await stage.createTake({ cwd: repo, label: "Refactor API" });
  assert(created.ok && created.take && created.take.status === "rehearsing", "take created: " + JSON.stringify(created));
  const take = created.take;
  assert(take.worktreePath.startsWith(stageRoot), "worktree lives under stage root");
  assert(existsSync(take.worktreePath) && existsSync(path.join(take.worktreePath, "README.md")), "worktree created at HEAD");
  let list = await stage.listTakes(repo);
  assert(list.ok && list.takes.length === 1 && list.takes[0].id === take.id, "list returns take");

  // edit inside worktree
  writeFileSync(path.join(take.worktreePath, "README.md"), "hello from stage\n");
  writeFileSync(path.join(take.worktreePath, "new.ts"), "export const extra = true;\n");
  const diff = await stage.getTakeDiff(take.id);
  assert(diff.ok && diff.files.includes("README.md") && diff.files.includes("new.ts"), "diff lists changed files: " + JSON.stringify(diff.files));
  assert(diff.diff.includes("hello from stage") && diff.diff.includes("extra = true"), "diff contains worktree edits");
  assert(readFileSync(path.join(repo, "README.md"), "utf8") === "hello\n", "main workspace untouched before promote");

  // promote applies files + creates safety checkpoint
  const promoted = await stage.promoteTake(take.id, { sessionId: "stage-test" });
  assert(promoted.ok && promoted.appliedFiles.length === 2 && promoted.safetyCheckpointId, "promote ok with safety checkpoint: " + JSON.stringify(promoted));
  assert(readFileSync(path.join(repo, "README.md"), "utf8") === "hello from stage\n", "promote applied README");
  assert(existsSync(path.join(repo, "new.ts")), "promote applied new file");
  assert(!existsSync(take.worktreePath), "worktree removed after promote");
  const cps = await checkpoints.listCheckpoints({ cwd: repo });
  assert(cps.some((cp) => cp.id === promoted.safetyCheckpointId), "safety checkpoint listed");
  list = await stage.listTakes(repo);
  assert(list.takes.find((t) => t.id === take.id)?.status === "promoted", "take marked promoted");

  // conflict aborts promote and leaves main intact; discard cleans worktree
  const second = await stage.createTake({ cwd: repo, label: "Conflict rehearsal" });
  assert(second.ok && second.take, "second take created");
  writeFileSync(path.join(second.take.worktreePath, "README.md"), "from second\n");
  writeFileSync(path.join(repo, "README.md"), "main local edit\n");
  const blocked = await stage.promoteTake(second.take.id);
  assert(!blocked.ok && blocked.conflicts?.includes("README.md"), "conflict aborts promote: " + JSON.stringify(blocked));
  assert(readFileSync(path.join(repo, "README.md"), "utf8") === "main local edit\n", "main unchanged on conflict");
  assert(existsSync(second.take.worktreePath), "worktree preserved after conflict");
  const discarded = await stage.discardTake(second.take.id);
  assert(discarded.ok && discarded.status === "discarded", "discard ok");
  assert(!existsSync(second.take.worktreePath), "worktree removed after discard");
  list = await stage.listTakes(repo);
  assert(list.takes.find((t) => t.id === second.take.id)?.status === "discarded", "take marked discarded");
  assert(readFileSync(path.join(repo, "README.md"), "utf8") === "main local edit\n", "main untouched by discard");

  // Takes comparison summary (Multiverse lite)
  const third = await stage.createTake({ cwd: repo, label: "Compare take", model: "mock/model-a", prompt: "Try approach A" });
  assert(third.ok && third.take.model === "mock/model-a" && third.take.prompt === "Try approach A", "take metadata model/prompt stored");
  writeFileSync(path.join(third.take.worktreePath, "README.md"), "variant A\n");
  const compared = await stage.compareTakes([second.take.id, third.take.id]);
  assert(compared.ok && compared.takes.length === 2, "compare returns takes");
  assert(compared.takes.find((t) => t.id === third.take.id)?.files.includes("README.md"), "compare reports changed files");
  assert(compared.takes.find((t) => t.id === second.take.id)?.status === "discarded", "compare reports statuses");
  const tooFew = await stage.compareTakes([third.take.id]);
  assert(!tooFew.ok && tooFew.error, "compare requires 2+ takes");
  await stage.discardTake(third.take.id);

  // RT-08: concurrent promote/discard/create serialize sidecar mutations.
  const takeA = await stage.createTake({ cwd: repo, label: "Concurrent promote" });
  const takeB = await stage.createTake({ cwd: repo, label: "Concurrent discard" });
  assert(takeA.ok && takeB.ok && takeA.take && takeB.take, "concurrency fixtures created");
  writeFileSync(path.join(takeA.take.worktreePath, "concurrent-a.txt"), "from A\n");
  writeFileSync(path.join(takeB.take.worktreePath, "concurrent-b.txt"), "from B\n");
  const [promoteRes, discardRes] = await Promise.all([
    stage.promoteTake(takeA.take.id, { sessionId: "stage-concurrency" }),
    stage.discardTake(takeB.take.id),
  ]);
  assert(promoteRes.ok && promoteRes.appliedFiles.includes("concurrent-a.txt"), "concurrent promote ok: " + JSON.stringify(promoteRes));
  assert(discardRes.ok && discardRes.status === "discarded", "concurrent discard ok: " + JSON.stringify(discardRes));
  const afterConcurrent = await stage.listTakes(repo);
  assert(afterConcurrent.takes.find((t) => t.id === takeA.take.id)?.status === "promoted", "concurrent promote status persisted");
  assert(afterConcurrent.takes.find((t) => t.id === takeB.take.id)?.status === "discarded", "concurrent discard status persisted without lost update");
  assert(!existsSync(takeA.take.worktreePath) && !existsSync(takeB.take.worktreePath), "both concurrent worktrees removed");
  const [createdA, createdB] = await Promise.all([
    stage.createTake({ cwd: repo, label: "Concurrent create A" }),
    stage.createTake({ cwd: repo, label: "Concurrent create B" }),
  ]);
  assert(createdA.ok && createdB.ok && createdA.take && createdB.take, "concurrent creates both succeed: " + JSON.stringify([createdA.error, createdB.error]));
  const afterCreates = await stage.listTakes(repo);
  assert(afterCreates.takes.some((t) => t.id === createdA.take.id) && afterCreates.takes.some((t) => t.id === createdB.take.id), "both concurrent created takes persisted in sidecar");
  await Promise.all([stage.discardTake(createdA.take.id), stage.discardTake(createdB.take.id)]);
  for (const name of readdirSync(stageRoot).filter((entry) => entry.endsWith(".json"))) {
    JSON.parse(readFileSync(path.join(stageRoot, name), "utf8"));
  }

  // unknown / invalid take ids
  const missing = await stage.getTakeDiff("take-nope-000000");
  assert(!missing.ok && missing.error, "unknown take rejected");
  const invalid = await stage.promoteTake("../../etc/passwd");
  assert(!invalid.ok, "invalid take id rejected");

  console.log("STAGE_OK");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
