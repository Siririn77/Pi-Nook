import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  // RT-05: symlinked parent escape, ignored-file conflicts, checkpoint restore guard.
  const repo2 = path.join(tmp, "repo2");
  const outside = path.join(tmp, "outside");
  mkdirSync(repo2, { recursive: true });
  mkdirSync(outside, { recursive: true });
  git(repo2, ["init", "-q"]);
  git(repo2, ["config", "user.name", "Eval"]);
  git(repo2, ["config", "user.email", "eval@example.com"]);
  writeFileSync(path.join(repo2, ".gitignore"), "out\nsecret.txt\nignored-new.txt\n");
  writeFileSync(path.join(repo2, "base.txt"), "base\n");
  git(repo2, ["add", "-A"]);
  git(repo2, ["commit", "-qm", "init"]);
  symlinkSync(outside, path.join(repo2, "out"));
  writeFileSync(path.join(repo2, "secret.txt"), "ORIGINAL_SECRET\n");
  const wtRt05 = path.join(tmp, "worktrees-rt05", "r2", "a");
  mkdirSync(path.dirname(wtRt05), { recursive: true });
  git(repo2, ["worktree", "add", "--detach", wtRt05, "HEAD"]);
  writeFileSync(path.join(wtRt05, ".gitignore"), "base-ignore-only\n");
  mkdirSync(path.join(wtRt05, "out"), { recursive: true });
  writeFileSync(path.join(wtRt05, "out", "evil.txt"), "EVIL\n");
  writeFileSync(path.join(wtRt05, "secret.txt"), "OVERWRITE_SECRET\n");
  writeFileSync(path.join(wtRt05, "ignored-new.txt"), "IGNORED_NEW\n");
  const statusRt = await applyMod.listWorktreeStatus(wtRt05);
  assert(statusRt.some((e) => e.path === "out/evil.txt") && statusRt.some((e) => e.path === "secret.txt") && statusRt.some((e) => e.path === "ignored-new.txt"), "worktree reports RT-05 fixture paths: " + JSON.stringify(statusRt.map((e) => e.path)));
  const symApply = await applyMod.applyWorktreeChanges({ repoRoot: repo2, worktreePath: wtRt05, selectedFiles: ["out/evil.txt"], checkpoints: service });
  assert(!symApply.ok && symApply.conflicts?.includes("out/evil.txt"), "symlinked parent apply rejected: " + JSON.stringify(symApply));
  assert(!existsSync(path.join(outside, "evil.txt")), "symlinked parent writes nothing outside repo");
  const ignoredApply = await applyMod.applyWorktreeChanges({ repoRoot: repo2, worktreePath: wtRt05, selectedFiles: ["secret.txt"], checkpoints: service });
  assert(!ignoredApply.ok && ignoredApply.conflicts?.includes("secret.txt"), "existing ignored destination conflict: " + JSON.stringify(ignoredApply));
  assert(readFileSync(path.join(repo2, "secret.txt"), "utf8") === "ORIGINAL_SECRET\n", "existing ignored file untouched");
  const newIgnored = await applyMod.applyWorktreeChanges({ repoRoot: repo2, worktreePath: wtRt05, selectedFiles: ["ignored-new.txt"], checkpoints: service });
  assert(!newIgnored.ok && newIgnored.conflicts?.includes("ignored-new.txt"), "new ignored destination fails closed: " + JSON.stringify(newIgnored));
  assert(!existsSync(path.join(repo2, "ignored-new.txt")), "new ignored destination not written");
  const conflictsPre = await applyMod.findWorktreeConflicts(repo2, wtRt05, ["out/evil.txt", "secret.txt", "ignored-new.txt"]);
  assert(conflictsPre.length === 3, "findWorktreeConflicts reports all RT-05 conflicts: " + JSON.stringify(conflictsPre));

  const repo3 = path.join(tmp, "repo3");
  mkdirSync(path.join(repo3, "sub"), { recursive: true });
  git(repo3, ["init", "-q"]);
  git(repo3, ["config", "user.name", "Eval"]);
  git(repo3, ["config", "user.email", "eval@example.com"]);
  writeFileSync(path.join(repo3, "sub", "file.txt"), "v1\n");
  git(repo3, ["add", "-A"]);
  git(repo3, ["commit", "-qm", "init"]);
  const cp3 = await service.createCheckpoint({ cwd: repo3, sessionId: "rt05", toolName: "edit", label: "rt05 base" });
  rmSync(path.join(repo3, "sub"), { recursive: true, force: true });
  symlinkSync(outside, path.join(repo3, "sub"));
  let restoreRejected = false;
  try {
    await service.restoreCheckpoint(cp3.id, { files: ["sub/file.txt"] });
  } catch (error) {
    restoreRejected = /symlink|Unsafe|escapes/i.test(String(error?.message || error));
  }
  assert(restoreRejected, "partial checkpoint restore rejects symlinked parent escape");
  assert(!existsSync(path.join(outside, "file.txt")), "checkpoint restore writes nothing outside repo");

  // Rename + copy porcelain handling: git mv must delete old and copy new, include
  // both paths in changed files/diff, and conflict when main's old path diverged.
  const repoRename = path.join(tmp, "repo-rename");
  mkdirSync(repoRename, { recursive: true });
  git(repoRename, ["init", "-q"]);
  git(repoRename, ["config", "user.name", "Eval"]);
  git(repoRename, ["config", "user.email", "eval@example.com"]);
  writeFileSync(path.join(repoRename, "old.txt"), "old-content\n");
  writeFileSync(path.join(repoRename, "stay.txt"), "stay\n");
  git(repoRename, ["add", "-A"]);
  git(repoRename, ["commit", "-qm", "init"]);
  const baseRename = git(repoRename, ["rev-parse", "HEAD"]).trim();
  const wtRename = path.join(tmp, "worktrees-rename", "r1", "a");
  const wtRenameDirty = path.join(tmp, "worktrees-rename", "r1", "b");
  mkdirSync(path.dirname(wtRename), { recursive: true });
  git(repoRename, ["worktree", "add", "--detach", wtRename, "HEAD"]);
  git(repoRename, ["worktree", "add", "--detach", wtRenameDirty, "HEAD"]);
  git(wtRename, ["mv", "old.txt", "renamed.txt"]);
  writeFileSync(path.join(wtRename, "renamed.txt"), "renamed-content\n");
  git(wtRenameDirty, ["mv", "old.txt", "dirty-new.txt"]);
  const statusRename = await applyMod.listWorktreeStatus(wtRename);
  const renameEntry = statusRename.find((entry) => entry.path === "renamed.txt");
  assert(Boolean(renameEntry && renameEntry.origPath === "old.txt"), "porcelain rename entry records origPath: " + JSON.stringify(statusRename));
  const renameDiff = await applyMod.getWorktreeDiff(wtRename, baseRename);
  assert(renameDiff.ok && renameDiff.files.includes("renamed.txt") && renameDiff.files.includes("old.txt"), "rename diff lists destination and deletion source: " + JSON.stringify(renameDiff.files));
  const renameChanged = await applyMod.listWorktreeChangedFiles(wtRename, baseRename);
  assert(renameChanged.ok && renameChanged.files.includes("renamed.txt") && renameChanged.files.includes("old.txt"), "rename changed-file union includes both paths: " + JSON.stringify(renameChanged.files));

  // Main's old path diverged -> conflict, nothing applied.
  writeFileSync(path.join(repoRename, "old.txt"), "main-diverged\n");
  const renameConflict = await applyMod.applyWorktreeChanges({ repoRoot: repoRename, worktreePath: wtRenameDirty, baseSha: baseRename, checkpoints: service });
  assert(!renameConflict.ok && renameConflict.conflicts?.includes("old.txt") && !renameConflict.appliedFiles.length, "rename source conflict reported: " + JSON.stringify(renameConflict));
  assert(!existsSync(path.join(repoRename, "dirty-new.txt")), "rename conflict writes nothing");
  assert(readFileSync(path.join(repoRename, "old.txt"), "utf8") === "main-diverged\n", "rename conflict keeps main old file");
  writeFileSync(path.join(repoRename, "old.txt"), "old-content\n");

  const renameApply = await applyMod.applyWorktreeChanges({ repoRoot: repoRename, worktreePath: wtRename, baseSha: baseRename, checkpoints: service });
  assert(renameApply.ok && renameApply.appliedFiles.includes("renamed.txt") && renameApply.appliedFiles.includes("old.txt"), "rename apply handles new and old path: " + JSON.stringify(renameApply));
  assert(!existsSync(path.join(repoRename, "old.txt")), "rename apply deletes main old path");
  assert(readFileSync(path.join(repoRename, "renamed.txt"), "utf8") === "renamed-content\n", "rename apply copies new content");
  assert(readFileSync(path.join(repoRename, "stay.txt"), "utf8") === "stay\n", "rename apply leaves unrelated files untouched");

  // Commit inside the worktree: committed + staged + unstaged + untracked changes
  // are visible relative to the creation base commit and applyable.
  const repoCommit = path.join(tmp, "repo-commit");
  mkdirSync(repoCommit, { recursive: true });
  git(repoCommit, ["init", "-q"]);
  git(repoCommit, ["config", "user.name", "Eval"]);
  git(repoCommit, ["config", "user.email", "eval@example.com"]);
  writeFileSync(path.join(repoCommit, "commit.txt"), "base\n");
  writeFileSync(path.join(repoCommit, "deleted.txt"), "delete-me\n");
  git(repoCommit, ["add", "-A"]);
  git(repoCommit, ["commit", "-qm", "init"]);
  const baseCommit = git(repoCommit, ["rev-parse", "HEAD"]).trim();
  const wtCommit = path.join(tmp, "worktrees-commit", "c1", "a");
  mkdirSync(path.dirname(wtCommit), { recursive: true });
  git(repoCommit, ["worktree", "add", "--detach", wtCommit, "HEAD"]);
  writeFileSync(path.join(wtCommit, "commit.txt"), "committed-change\n");
  rmSync(path.join(wtCommit, "deleted.txt"), { force: true });
  writeFileSync(path.join(wtCommit, "added.txt"), "added-committed\n");
  git(wtCommit, ["add", "-A"]);
  git(wtCommit, ["-c", "user.name=Eval", "-c", "user.email=eval@example.com", "commit", "-qm", "wip in worktree"]);
  assert(git(wtCommit, ["status", "--porcelain"]).trim() === "", "worktree is clean after commit");
  assert(git(wtCommit, ["rev-parse", "HEAD"]).trim() !== baseCommit, "worktree HEAD differs from creation base");
  const commitChanged = await applyMod.listWorktreeChangedFiles(wtCommit, baseCommit);
  assert(commitChanged.ok && commitChanged.files.includes("commit.txt") && commitChanged.files.includes("deleted.txt") && commitChanged.files.includes("added.txt"), "committed worktree changes detected vs base: " + JSON.stringify(commitChanged.files));
  const commitDiff = await applyMod.getWorktreeDiff(wtCommit, baseCommit);
  assert(commitDiff.ok && commitDiff.diff.includes("+committed-change") && commitDiff.diff.includes("+added-committed"), "committed worktree diff shown vs base: " + JSON.stringify(commitDiff).slice(0, 300));
  assert(commitDiff.files.includes("commit.txt") && commitDiff.files.includes("deleted.txt") && commitDiff.files.includes("added.txt"), "committed diff files union");
  const commitApply = await applyMod.applyWorktreeChanges({ repoRoot: repoCommit, worktreePath: wtCommit, baseSha: baseCommit, checkpoints: service });
  assert(commitApply.ok && commitApply.appliedFiles.length === 3, "committed worktree changes applied: " + JSON.stringify(commitApply));
  assert(readFileSync(path.join(repoCommit, "commit.txt"), "utf8") === "committed-change\n", "committed modification applied");
  assert(!existsSync(path.join(repoCommit, "deleted.txt")), "committed deletion applied");
  assert(readFileSync(path.join(repoCommit, "added.txt"), "utf8") === "added-committed\n", "committed addition applied");

  // 201 changed files must not be silently truncated at the old 200-entry cap.
  const repoMany = path.join(tmp, "repo-many");
  mkdirSync(repoMany, { recursive: true });
  git(repoMany, ["init", "-q"]);
  git(repoMany, ["config", "user.name", "Eval"]);
  git(repoMany, ["config", "user.email", "eval@example.com"]);
  const manyNames = [];
  for (let i = 0; i < 201; i++) {
    const name = `f${String(i).padStart(3, "0")}.txt`;
    manyNames.push(name);
    writeFileSync(path.join(repoMany, name), `v1-${i}\n`);
  }
  git(repoMany, ["add", "-A"]);
  git(repoMany, ["commit", "-qm", "init"]);
  const wtMany = path.join(tmp, "worktrees-many", "m1", "a");
  mkdirSync(path.dirname(wtMany), { recursive: true });
  git(repoMany, ["worktree", "add", "--detach", wtMany, "HEAD"]);
  for (let i = 0; i < 201; i++) {
    writeFileSync(path.join(wtMany, manyNames[i]), `v2-${i}\n`);
  }
  const statusMany = await applyMod.listWorktreeStatus(wtMany);
  assert(statusMany.length === 201, "worktree status returns all 201 entries: " + statusMany.length);
  const changedMany = await applyMod.listWorktreeChangedFiles(wtMany);
  assert(changedMany.ok && changedMany.truncated === false && changedMany.files.length === 201, "changed-file union returns all 201 files: " + JSON.stringify({ ok: changedMany.ok, n: changedMany.files.length, truncated: changedMany.truncated }));
  const applyMany = await applyMod.applyWorktreeChanges({ repoRoot: repoMany, worktreePath: wtMany, checkpoints: service });
  assert(applyMany.ok && applyMany.appliedFiles.length === 201, "all 201 files applied: " + JSON.stringify({ ok: applyMany.ok, n: applyMany.appliedFiles?.length, error: applyMany.error }));
  assert(readFileSync(path.join(repoMany, manyNames[0]), "utf8") === "v2-0\n" && readFileSync(path.join(repoMany, manyNames[200]), "utf8") === "v2-200\n", "first and 201st files applied in main");

  // Runtime history persistence + apply/discard through the public API.
  const wt2 = path.join(tmp, "worktrees", "hist-group", "hist-agent");
  mkdirSync(path.dirname(wt2), { recursive: true });
  git(repo, ["worktree", "add", "--detach", wt2, "HEAD"]);
  writeFileSync(path.join(wt2, "history.txt"), "from-history\n");
  writeFileSync(path.join(wt2, "history2.txt"), "from-history-2\n");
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
            changedFiles: ["history.txt", "history2.txt"],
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
  assert(histDiff.ok && histDiff.files.includes("history.txt") && histDiff.files.includes("history2.txt"), "runtime getAgentDiff works on retained worktree");
  const histPartial = await runtime.applyAgent("hist-group", "hist-agent", ["history.txt"]);
  assert(histPartial.ok && histPartial.appliedFiles.includes("history.txt") && histPartial.agent?.applied === false, "partial selection never marks agent.applied=true: " + JSON.stringify(histPartial.agent?.applied));
  assert(!existsSync(path.join(repo, "history2.txt")), "partial apply leaves unselected file out of main");
  const histApply = await runtime.applyAgent("hist-group", "hist-agent");
  assert(histApply.ok && histApply.appliedFiles.includes("history.txt") && histApply.appliedFiles.includes("history2.txt") && histApply.agent?.applied === true, "runtime applyAgent applies and marks agent");
  assert(readFileSync(path.join(repo, "history.txt"), "utf8") === "from-history\n", "applied history file present in main");
  assert(readFileSync(path.join(repo, "history2.txt"), "utf8") === "from-history-2\n", "applied second history file present in main");
  const persistedAfterApply = JSON.parse(readFileSync(path.join(agentDir, "swarm-history.json"), "utf8"));
  assert(persistedAfterApply.groups[0].agents[0].applied === true && persistedAfterApply.groups[0].agents[0].appliedFiles.includes("history.txt") && persistedAfterApply.groups[0].agents[0].appliedFiles.includes("history2.txt"), "apply state persisted to history");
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
