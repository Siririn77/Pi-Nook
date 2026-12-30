import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
const tmp = mkdtempSync(path.join(os.tmpdir(), "swarm-apply-eval-"));
const repo = path.join(tmp, "repo");
const agentDir = path.join(tmp, "agent");
let runtime;
try {
  mkdirSync(repo, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "Eval"]);
  git(repo, ["config", "user.email", "eval@example.com"]);
  writeFileSync(path.join(repo, "app.txt"), "base\n");
  writeFileSync(path.join(repo, "gone.txt"), "gone\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", "init"]);

  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const checkpointsMod = await jiti.import(new URL("../../electron/checkpoints.ts", import.meta.url).pathname);
  const applyMod = await jiti.import(new URL("../../electron/swarm-apply.ts", import.meta.url).pathname);
  const swarmMod = await jiti.import(new URL("../../electron/swarm.ts", import.meta.url).pathname);
  const service = new checkpointsMod.CheckpointService({ checkpointsDir: path.join(tmp, "checkpoints") });

  // Create an isolated worktree like the runtime does.
  const wt = path.join(tmp, "worktrees", "g1", "a1");
  mkdirSync(path.dirname(wt), { recursive: true });
  git(repo, ["worktree", "add", "--detach", wt, "HEAD"]);
  writeFileSync(path.join(wt, "app.txt"), "worktree-change\n");
  writeFileSync(path.join(wt, "new.txt"), "new-in-worktree\n");
  writeFileSync(path.join(wt, "gone.txt"), "");
  rmSync(path.join(wt, "gone.txt"), { force: true });
  writeFileSync(path.join(wt, "binary.bin"), Buffer.from([0, 1, 2, 3, 255, 0]));

  const diff = await applyMod.getWorktreeDiff(wt);
  assert(diff.ok && diff.diff.includes("+worktree-change") && diff.diff.includes("+new-in-worktree"), "worktree diff includes tracked + untracked changes");
  assert(diff.files.includes("app.txt") && diff.files.includes("new.txt") && diff.files.includes("binary.bin"), "diff lists changed files: " + JSON.stringify(diff.files));
  assert(diff.binary === true, "binary change detected");

  // Conflict: main workspace diverged on app.txt -> nothing written, no safety snapshot.
  writeFileSync(path.join(repo, "app.txt"), "main-dirty\n");
  const conflict = await applyMod.applyWorktreeChanges({ repoRoot: repo, worktreePath: wt, checkpoints: service, sessionId: "s1", agentId: "a1" });
  assert(!conflict.ok && conflict.conflicts?.includes("app.txt") && !conflict.appliedFiles.length, "conflict reported: " + JSON.stringify(conflict));
  assert(readFileSync(path.join(repo, "app.txt"), "utf8") === "main-dirty\n", "conflict leaves main untouched");
  assert(!existsSync(path.join(repo, "new.txt")), "conflict writes nothing at all");
  assert((await service.listCheckpoints({ cwd: repo })).length === 0, "conflict does not create safety snapshot");

  // Revert main; apply only one selected file first.
  writeFileSync(path.join(repo, "app.txt"), "base\n");
  const partial = await applyMod.applyWorktreeChanges({ repoRoot: repo, worktreePath: wt, selectedFiles: ["new.txt"], checkpoints: service, sessionId: "s1", agentId: "a1" });
  assert(partial.ok && partial.appliedFiles.length === 1 && partial.appliedFiles[0] === "new.txt" && partial.safetyCheckpointId, "selected file applied with safety checkpoint");
  assert(readFileSync(path.join(repo, "new.txt"), "utf8") === "new-in-worktree\n", "new file copied to main");
  assert(readFileSync(path.join(repo, "app.txt"), "utf8") === "base\n", "unselected file not applied");
  const safety1 = await service.getCheckpoint(partial.safetyCheckpointId);
  assert(safety1 && safety1.toolName === "swarm-apply" && safety1.label.includes("a1"), "safety checkpoint labeled for agent");

  // Apply the remaining files (binary, deletion, tracked modification).
  const rest = await applyMod.applyWorktreeChanges({ repoRoot: repo, worktreePath: wt, checkpoints: service, sessionId: "s1", agentId: "a1" });
  assert(rest.ok && rest.appliedFiles.includes("app.txt") && rest.appliedFiles.includes("gone.txt") && rest.appliedFiles.includes("binary.bin"), "remaining files applied: " + JSON.stringify(rest));
  assert(readFileSync(path.join(repo, "app.txt"), "utf8") === "worktree-change\n", "tracked file updated");
  assert(!existsSync(path.join(repo, "gone.txt")), "deleted file removed from main");
  assert(Buffer.compare(readFileSync(path.join(repo, "binary.bin")), Buffer.from([0, 1, 2, 3, 255, 0])) === 0, "binary content preserved");

  // Invalid selection rejected.
  const badSelection = await applyMod.applyWorktreeChanges({ repoRoot: repo, worktreePath: wt, selectedFiles: ["../escape.txt"], checkpoints: service });
  assert(!badSelection.ok && /Not a changed file|Unsafe path/.test(badSelection.error || ""), "invalid selection rejected");

  // Safety snapshot failure aborts apply.
  const failingService = { createCheckpoint: async () => { throw new Error("disk full"); } };
  writeFileSync(path.join(repo, "app.txt"), "base\n");
  writeFileSync(path.join(wt, "app.txt"), "newer\n");
  const failedSafety = await applyMod.applyWorktreeChanges({ repoRoot: repo, worktreePath: wt, selectedFiles: ["app.txt"], checkpoints: failingService });
  assert(!failedSafety.ok && /Safety snapshot failed/.test(failedSafety.error || ""), "safety snapshot failure aborts apply: " + JSON.stringify(failedSafety));
  assert(readFileSync(path.join(repo, "app.txt"), "utf8") === "base\n", "no writes after failed safety snapshot");

  // Runtime history persistence + apply/discard through the public API.
  const wt2 = path.join(tmp, "worktrees", "hist-group", "hist-agent");
  mkdirSync(path.dirname(wt2), { recursive: true });
  git(repo, ["worktree", "add", "--detach", wt2, "HEAD"]);
  writeFileSync(path.join(wt2, "history.txt"), "from-history\n");
  const now = Date.now();
  const history = {
    version: 1,
    savedAt: now,
    groups: [
      {
        id: "hist-group",
        title: "history group",
        cwd: repo,
        createdAt: now,
        updatedAt: now,
        endedAt: now,
        status: "completed",
        concurrency: 1,
        maxDepth: 2,
        depth: 0,
        tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
        cost: 0,
        agents: [
          {
            id: "hist-agent",
            groupId: "hist-group",
            index: 0,
            task: "write history.txt",
            role: "coder",
            isolation: "worktree",
            tools: ["read", "write"],
            cwd: repo,
            effectiveCwd: wt2,
            worktreePath: wt2,
            worktreeRepoRoot: repo,
            dependsOn: [],
            status: "completed",
            depth: 0,
            createdAt: now,
            endedAt: now,
            tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
            cost: 0,
            turns: 1,
            toolCalls: 1,
            lastText: "done",
            output: "done",
            changedFiles: ["history.txt"],
          },
        ],
      },
    ],
  };
  writeFileSync(path.join(agentDir, "swarm-history.json"), JSON.stringify(history, null, 2));
  runtime = new swarmMod.SwarmRuntime({
    getAgentDir: () => agentDir,
    resolveRuntime: () => { throw new Error("not used in history test"); },
    checkpoints: service,
    log: () => undefined,
  });
  await runtime.start();
  const loaded = runtime.listGroups();
  assert(loaded.length === 1 && loaded[0].id === "hist-group" && loaded[0].agents[0].worktreeAvailable === true, "completed history reloaded on start");
  const histDiff = await runtime.getAgentDiff("hist-group", "hist-agent");
  assert(histDiff.ok && histDiff.files.includes("history.txt"), "runtime getAgentDiff works on retained worktree");
  const histApply = await runtime.applyAgent("hist-group", "hist-agent");
  assert(histApply.ok && histApply.appliedFiles.includes("history.txt") && histApply.agent?.applied === true, "runtime applyAgent applies and marks agent");
  assert(readFileSync(path.join(repo, "history.txt"), "utf8") === "from-history\n", "applied history file present in main");
  const persistedAfterApply = JSON.parse(readFileSync(path.join(agentDir, "swarm-history.json"), "utf8"));
  assert(persistedAfterApply.groups[0].agents[0].applied === true && persistedAfterApply.groups[0].agents[0].appliedFiles.includes("history.txt"), "apply state persisted to history");
  const discard = await runtime.discardAgent("hist-group", "hist-agent");
  assert(discard.ok, "discardAgent ok");
  assert(!existsSync(wt2), "discardAgent removes worktree directory");
  const afterDiscard = runtime.listGroups()[0].agents[0];
  assert(afterDiscard.discarded === true && afterDiscard.worktreeAvailable === false, "discard state reflected in snapshot");
  const persistedAfterDiscard = JSON.parse(readFileSync(path.join(agentDir, "swarm-history.json"), "utf8"));
  assert(persistedAfterDiscard.groups[0].agents[0].discarded === true, "discard state persisted");
  await runtime.stop();
  runtime = undefined;
  console.log("SWARM_APPLY_OK");
} finally {
  try { await runtime?.stop(); } catch {}
  rmSync(tmp, { recursive: true, force: true });
}
