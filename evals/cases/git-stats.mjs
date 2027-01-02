/**
 * git-stats — v0.4.0 step 14 Git diff line stats backend contract:
 * staged + unstaged numstat merged without double counting, untracked text
 * additions, binary null stats, renames, ignored files, clean/unborn/non-repo
 * safety and repository `stats` totals.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
let checks = 0;
const ok = (cond, message) => {
  assert(cond, message);
  checks += 1;
};

const git = (cwd, args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });

const initRepo = (dir) => {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Eval"]);
  git(dir, ["config", "user.email", "eval@example.com"]);
};

const write = (dir, file, content) => {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
};

const byPath = (info) => Object.fromEntries(info.files.map((file) => [file.path, file]));
const sum = (values) => values.reduce((total, value) => total + value, 0);

const tmp = mkdtempSync(path.join(os.tmpdir(), "git-stats-unit-"));
try {
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const { getGitInfo, getGitQuick } = await jiti.import(new URL("../../electron/git.ts", import.meta.url).pathname);

  // 1. Non-repository, missing folder and empty path are safe and zeroed.
  const nonRepo = path.join(tmp, "not-a-repo");
  mkdirSync(nonRepo, { recursive: true });
  const nonRepoInfo = await getGitInfo(nonRepo);
  ok(nonRepoInfo.isRepo === false && nonRepoInfo.files.length === 0, "non-repo returns no files");
  ok(nonRepoInfo.stats.files === 0 && nonRepoInfo.stats.additions === 0 && nonRepoInfo.stats.deletions === 0, "non-repo stats are zeroed");
  ok(nonRepoInfo.insertions === 0 && nonRepoInfo.deletions === 0, "non-repo legacy totals are zeroed");
  const missingInfo = await getGitInfo(path.join(tmp, "missing-dir"));
  ok(missingInfo.isRepo === false && missingInfo.stats.additions === 0 && missingInfo.stats.deletions === 0, "missing workspace is safe");
  const emptyInfo = await getGitInfo("");
  ok(emptyInfo.isRepo === false && typeof emptyInfo.error === "string" && emptyInfo.error.length > 0, "empty workspace path returns a clear error");

  // 2. Clean repository: zero totals and no files.
  const cleanRepo = path.join(tmp, "clean-repo");
  initRepo(cleanRepo);
  write(cleanRepo, "clean.txt", "c1\nc2\n");
  git(cleanRepo, ["add", "-A"]);
  git(cleanRepo, ["commit", "-qm", "init"]);
  const cleanInfo = await getGitInfo(cleanRepo);
  ok(cleanInfo.isRepo === true && cleanInfo.changedCount === 0 && cleanInfo.files.length === 0, "clean repo has no changed files");
  ok(cleanInfo.stats.files === 0 && cleanInfo.stats.additions === 0 && cleanInfo.stats.deletions === 0, "clean repo stats are zeroed");
  ok(cleanInfo.insertions === 0 && cleanInfo.deletions === 0, "clean repo legacy totals are zeroed");

  // 3. Main fixture: staged, unstaged, both, untracked text/binary/empty, rename, binary, ignored.
  const repo = path.join(tmp, "stats-repo");
  initRepo(repo);
  write(repo, ".gitignore", "ignored.log\n");
  write(repo, "staged.txt", "s1\ns2\ns3\n");
  write(repo, "both.txt", "b1\nb2\nb3\nb4\nb5\n");
  write(repo, "unstaged.txt", "u1\nu2\nu3\nu4\n");
  write(repo, "delete.txt", "d1\nd2\nd3\n");
  write(repo, "staged-delete.txt", "sd1\nsd2\n");
  write(repo, "old-name.txt", "r1\nr2\nr3\nr4\n");
  write(repo, "bin.dat", Buffer.concat([Buffer.from("bin"), Buffer.from([0]), Buffer.from("data\n")]));
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", "init"]);

  // Staged changes.
  write(repo, "staged.txt", "S1\ns2\ns3\ns4\ns5\n"); // +3 -1
  write(repo, "both.txt", "b1\nB2\nb3\nb4\nb5\nb6\n"); // +2 -1 staged
  git(repo, ["add", "staged.txt", "both.txt"]);
  write(repo, "added.txt", "a1\na2\na3\na4\n"); // +4 -0
  git(repo, ["add", "added.txt"]);
  git(repo, ["rm", "-q", "staged-delete.txt"]); // +0 -2
  write(repo, "bin.dat", Buffer.concat([Buffer.from("bin2"), Buffer.from([0]), Buffer.from("more\n")]));
  git(repo, ["add", "bin.dat"]); // binary
  git(repo, ["mv", "old-name.txt", "renamed.txt"]);
  write(repo, "renamed.txt", "r1\nR2\nr3\nr4\nr5\n"); // rename +2 -1
  git(repo, ["add", "renamed.txt"]);

  // Unstaged changes (both.txt is intentionally modified after being staged).
  write(repo, "both.txt", "b1\nB2\nB3\nb4\nb5\nb6\nb7\n"); // +2 -1 worktree
  write(repo, "unstaged.txt", "u1\nU2\nu3\nu4\nu5\n"); // +2 -1
  rmSync(path.join(repo, "delete.txt")); // +0 -3

  // Untracked files: text (with/without newline, empty, nested, space) + binary + ignored.
  write(repo, "untracked.txt", "n1\nn2\nn3\n"); // +3
  write(repo, "untracked-no-newline.txt", "n1\nn2"); // +2
  write(repo, "untracked-empty.txt", ""); // +0
  write(repo, "dir/nested-untracked.md", "m1\nm2\nm3\nm4\n"); // +4
  write(repo, "untracked space.txt", "sp\n"); // +1
  write(repo, "untracked-binary.bin", Buffer.concat([Buffer.from("x"), Buffer.from([0]), Buffer.from("y\n")]));
  write(repo, "ignored.log", "ignored\nignored\n");

  const info = await getGitInfo(repo);
  const files = byPath(info);
  ok(info.isRepo === true && info.changedCount === 14 && info.files.length === 14, `fixture lists 14 changed files (got ${info.changedCount})`);
  ok(info.stagedCount === 6 && info.unstagedCount === 3 && info.untrackedCount === 6 && info.conflictedCount === 0, `fixture status counts: ${info.stagedCount}/${info.unstagedCount}/${info.untrackedCount}/${info.conflictedCount}`);
  ok(!("ignored.log" in files), "ignored untracked file is excluded");
  ok(!("old-name.txt" in files) && Boolean(files["renamed.txt"]), "rename is reported under the new path");

  // Per-file side stats and combined totals.
  const staged = files["staged.txt"];
  ok(staged && staged.additions === 3 && staged.deletions === 1, "staged.txt total +3 -1: " + JSON.stringify(staged));
  ok(staged && staged.stagedAdditions === 3 && staged.stagedDeletions === 1 && staged.worktreeAdditions === null && staged.worktreeDeletions === null, "staged.txt side stats");
  const both = files["both.txt"];
  ok(both && both.additions === 4 && both.deletions === 2, "both.txt combined +4 -2 without double counting: " + JSON.stringify(both));
  ok(both && both.stagedAdditions === 2 && both.stagedDeletions === 1, "both.txt staged +2 -1");
  ok(both && both.worktreeAdditions === 2 && both.worktreeDeletions === 1, "both.txt worktree +2 -1");
  const unstaged = files["unstaged.txt"];
  ok(unstaged && unstaged.additions === 2 && unstaged.deletions === 1, "unstaged.txt +2 -1");
  ok(unstaged && unstaged.stagedAdditions === null && unstaged.worktreeAdditions === 2 && unstaged.worktreeDeletions === 1, "unstaged.txt side stats");
  const deleted = files["delete.txt"];
  ok(deleted && deleted.additions === 0 && deleted.deletions === 3 && deleted.worktreeDeletions === 3, "delete.txt +0 -3");
  const renamed = files["renamed.txt"];
  ok(renamed && renamed.origPath === "old-name.txt" && renamed.index === "R", "renamed.txt carries origPath and R status: " + JSON.stringify(renamed));
  ok(renamed && renamed.additions === 2 && renamed.deletions === 1 && renamed.stagedAdditions === 2 && renamed.stagedDeletions === 1, "renamed.txt stats +2 -1");
  const added = files["added.txt"];
  ok(added && added.additions === 4 && added.deletions === 0, "added.txt +4 -0");
  const stagedDeleted = files["staged-delete.txt"];
  ok(stagedDeleted && stagedDeleted.additions === 0 && stagedDeleted.deletions === 2, "staged-delete.txt +0 -2");

  // Binary files are flagged and carry null stats.
  for (const name of ["bin.dat", "untracked-binary.bin"]) {
    const file = files[name];
    ok(file && file.binary === true && file.additions === null && file.deletions === null, `${name} is binary with null stats: ${JSON.stringify(file)}`);
  }
  ok(files["bin.dat"].stagedAdditions === null && files["bin.dat"].stagedDeletions === null, "staged binary side stats are null");
  ok(files["untracked-binary.bin"].untracked === true, "untracked binary is still marked untracked");

  // Untracked text counts as additions.
  const untrackedChecks = {
    "untracked.txt": 3,
    "untracked-no-newline.txt": 2,
    "untracked-empty.txt": 0,
    "dir/nested-untracked.md": 4,
    "untracked space.txt": 1,
  };
  for (const [name, expected] of Object.entries(untrackedChecks)) {
    const file = files[name];
    ok(file && file.untracked === true && file.binary === false && file.additions === expected && file.deletions === 0, `${name} untracked +${expected}; got ${JSON.stringify(file)}`);
    ok(file && file.stagedAdditions === null && file.worktreeAdditions === null, `${name} untracked side stats stay null`);
  }

  // Repository totals: 11 staged adds + 4 unstaged adds + 10 untracked adds = 25; 5 + 5 = 10 deletions.
  ok(info.stats.files === 14 && info.stats.additions === 25 && info.stats.deletions === 10, `repo stats ${JSON.stringify(info.stats)}`);
  ok(info.insertions === 25 && info.deletions === 10, "legacy insertions/deletions mirror stats");
  const quick = await getGitQuick(repo);
  ok(quick.isRepo === true && quick.branch === info.branch && quick.changedCount === info.changedCount, `quick git snapshot matches branch/count: ${JSON.stringify({ branch: quick.branch, changedCount: quick.changedCount })}`);
  ok(quick.insertions === 25 && quick.deletions === 10, `quick git snapshot carries line totals +25 -10: ${JSON.stringify({ insertions: quick.insertions, deletions: quick.deletions })}`);
  const cleanQuick = await getGitQuick(cleanRepo);
  ok(cleanQuick.isRepo === true && cleanQuick.insertions === 0 && cleanQuick.deletions === 0, "clean quick snapshot has zero line totals");
  const nonRepoQuick = await getGitQuick(nonRepo);
  ok(nonRepoQuick.isRepo === false && nonRepoQuick.insertions === 0 && nonRepoQuick.deletions === 0, "non-repo quick snapshot has zero line totals");
  const perFileAdds = sum(info.files.filter((file) => !file.binary && file.additions != null).map((file) => file.additions));
  const perFileDels = sum(info.files.filter((file) => !file.binary && file.deletions != null).map((file) => file.deletions));
  ok(perFileAdds === info.stats.additions && perFileDels === info.stats.deletions, `per-file stats sum to repository totals (${perFileAdds}/${perFileDels})`);

  // 4. Staged then edited again: combined diff counts the line once, not twice.
  const overlapRepo = path.join(tmp, "overlap-repo");
  initRepo(overlapRepo);
  write(overlapRepo, "overlap.txt", "o1\no2\n");
  git(overlapRepo, ["add", "-A"]);
  git(overlapRepo, ["commit", "-qm", "init"]);
  write(overlapRepo, "overlap.txt", "o1\nO2\n");
  git(overlapRepo, ["add", "overlap.txt"]);
  write(overlapRepo, "overlap.txt", "o1\nO2x\n");
  const overlapInfo = await getGitInfo(overlapRepo);
  const overlap = overlapInfo.files[0];
  ok(overlap && overlap.path === "overlap.txt" && overlap.stagedAdditions === 1 && overlap.stagedDeletions === 1, "overlap staged +1 -1");
  ok(overlap && overlap.worktreeAdditions === 1 && overlap.worktreeDeletions === 1, "overlap worktree +1 -1");
  ok(overlap && overlap.additions === 1 && overlap.deletions === 1, "overlap combined totals do not double count: " + JSON.stringify(overlap));
  ok(overlapInfo.stats.files === 1 && overlapInfo.stats.additions === 1 && overlapInfo.stats.deletions === 1, `overlap repo stats ${JSON.stringify(overlapInfo.stats)}`);

  // 5. Unborn branch (no HEAD) falls back to staged + worktree + untracked.
  const unbornRepo = path.join(tmp, "unborn-repo");
  initRepo(unbornRepo);
  write(unbornRepo, "first.txt", "f1\nf2\n");
  git(unbornRepo, ["add", "first.txt"]);
  write(unbornRepo, "unborn-untracked.txt", "u1\n");
  const unbornInfo = await getGitInfo(unbornRepo);
  const unbornFiles = byPath(unbornInfo);
  ok(unbornInfo.isRepo === true && unbornInfo.head === "", "unborn repo has empty HEAD");
  ok(unbornFiles["first.txt"]?.stagedAdditions === 2 && unbornFiles["first.txt"]?.additions === 2, "unborn staged file +2");
  ok(unbornFiles["unborn-untracked.txt"]?.untracked === true && unbornFiles["unborn-untracked.txt"]?.additions === 1, "unborn untracked file +1");
  ok(unbornInfo.stats.files === 2 && unbornInfo.stats.additions === 3 && unbornInfo.stats.deletions === 0, `unborn repo stats ${JSON.stringify(unbornInfo.stats)}`);
  const unbornQuick = await getGitQuick(unbornRepo);
  ok(unbornQuick.isRepo === true && unbornQuick.insertions === 3 && unbornQuick.deletions === 0, `unborn quick snapshot falls back to staged + untracked totals: ${JSON.stringify({ insertions: unbornQuick.insertions, deletions: unbornQuick.deletions })}`);

  // 6. Caching, in-flight dedupe, fingerprint invalidation and bounded TTL.
  const shimDir = path.join(tmp, "git-shim");
  mkdirSync(shimDir, { recursive: true });
  const gitLog = path.join(tmp, "git-calls.log");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const shimFile = path.join(shimDir, "git");
  writeFileSync(shimFile, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(gitLog)}\nexec ${JSON.stringify(realGit)} "$@"\n`);
  chmodSync(shimFile, 0o755);
  const savedPath = process.env.PATH || "";
  const callCount = () => {
    try {
      return readFileSync(gitLog, "utf8").split("\n").filter(Boolean).length;
    } catch {
      return 0;
    }
  };
  const resetGitLog = () => {
    try {
      writeFileSync(gitLog, "");
    } catch {}
  };
  try {
    process.env.PATH = `${shimDir}${path.delimiter}${savedPath}`;
    const cacheRepo = path.join(tmp, "cache-repo");
    initRepo(cacheRepo);
    write(cacheRepo, "cache.txt", "line1\n");
    git(cacheRepo, ["add", "-A"]);
    git(cacheRepo, ["commit", "-qm", "init"]);

    resetGitLog();
    const [cachedA, cachedB] = await Promise.all([getGitInfo(cacheRepo), getGitInfo(cacheRepo)]);
    const infoSpawnCount = callCount();
    ok(cachedA === cachedB, "concurrent getGitInfo calls share one in-flight snapshot");
    ok(infoSpawnCount >= 12 && infoSpawnCount <= 14, `in-flight getGitInfo runs one git batch (${infoSpawnCount} spawns)`);
    const beforeRepeat = callCount();
    const cachedC = await getGitInfo(cacheRepo);
    ok(cachedC === cachedA && callCount() === beforeRepeat, "fresh getGitInfo cache returns without spawning git");
    const cachedQuick = await getGitQuick(cacheRepo);
    ok(callCount() === beforeRepeat, "getGitQuick reuses fresh cached getGitInfo without spawning git");
    const quickFields = [
      "available",
      "isRepo",
      "error",
      "root",
      "branch",
      "head",
      "detached",
      "upstream",
      "ahead",
      "behind",
      "stagedCount",
      "unstagedCount",
      "untrackedCount",
      "conflictedCount",
      "changedCount",
      "insertions",
      "deletions",
    ];
    ok(quickFields.every((key) => cachedQuick[key] === cachedA[key]), "quick snapshot derived from info matches info parity fields");

    // Index/HEAD fingerprint invalidates immediately after staging.
    write(cacheRepo, "cache.txt", "line1\nline2\n");
    git(cacheRepo, ["add", "cache.txt"]);
    resetGitLog();
    const stagedInfo = await getGitInfo(cacheRepo);
    const stagedFile = stagedInfo.files.find((file) => file.path === "cache.txt");
    ok(callCount() > 0, "HEAD/index fingerprint invalidates cache immediately after stage");
    ok(stagedFile && stagedFile.staged === true && stagedFile.additions === 1, `staged snapshot reflects new index state: ${JSON.stringify(stagedFile)}`);

    // Working-tree edits and untracked files refresh after the bounded TTL.
    write(cacheRepo, "cache.txt", "line1\nline2\nline3\n");
    write(cacheRepo, "untracked-u.txt", "u1\n");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    resetGitLog();
    const afterTtl = await getGitQuick(cacheRepo);
    const quickSpawns = callCount();
    ok(afterTtl.untrackedCount === 1 && afterTtl.insertions === 3 && afterTtl.deletions === 0, `worktree/untracked changes appear after TTL: ${JSON.stringify({ untrackedCount: afterTtl.untrackedCount, insertions: afterTtl.insertions, deletions: afterTtl.deletions })}`);
    ok(quickSpawns >= 5 && quickSpawns <= 6, `quick snapshot after TTL uses one bounded git batch (${quickSpawns} spawns)`);

    // Untracked per-file cache is keyed by size+mtime, so rewritten files recount.
    write(cacheRepo, "cache.txt", "line1\nline2\nline3\nline4\n");
    write(cacheRepo, "untracked-u.txt", "u1\nu2\nu3\n");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    resetGitLog();
    const afterRewrite = await getGitInfo(cacheRepo);
    const rewrittenUntracked = afterRewrite.files.find((file) => file.path === "untracked-u.txt");
    ok(afterRewrite.insertions === 6 && rewrittenUntracked?.additions === 3 && rewrittenUntracked?.deletions === 0, `rewritten untracked stat is re-read: ${JSON.stringify(rewrittenUntracked)}`);
    ok(callCount() >= 12 && callCount() <= 14, `full refresh after TTL uses one git batch (${callCount()} spawns)`);

    // Concurrent quick-only calls dedupe too.
    const quickRepo = path.join(tmp, "quick-repo");
    initRepo(quickRepo);
    write(quickRepo, "quick.txt", "q1\n");
    git(quickRepo, ["add", "-A"]);
    git(quickRepo, ["commit", "-qm", "init"]);
    resetGitLog();
    const [quickA, quickB] = await Promise.all([getGitQuick(quickRepo), getGitQuick(quickRepo)]);
    const quickOnlySpawns = callCount();
    ok(quickA === quickB, "concurrent getGitQuick calls share one in-flight snapshot");
    ok(quickOnlySpawns >= 5 && quickOnlySpawns <= 6, `single getGitQuick batch spawns bounded processes (${quickOnlySpawns})`);

    // Untracked line counting/binary sniff semantics across chunks and caps.
    const untrackedRepo = path.join(tmp, "untracked-semantics");
    initRepo(untrackedRepo);
    write(untrackedRepo, "README.md", "seed\n");
    git(untrackedRepo, ["add", "-A"]);
    git(untrackedRepo, ["commit", "-qm", "init"]);
    write(untrackedRepo, "multi-chunk.txt", "line\n".repeat(20_000) + "tail");
    const zeroAfterSniff = Buffer.alloc(9000, 65);
    zeroAfterSniff[8500] = 0;
    zeroAfterSniff[8999] = 10;
    write(untrackedRepo, "zero-after-sniff.bin", zeroAfterSniff);
    write(untrackedRepo, "prefix-zero.bin", Buffer.concat([Buffer.from("abc"), Buffer.from([0]), Buffer.from("def\n")]));
    write(untrackedRepo, "big-cap.txt", "z\n".repeat(1_100_000));
    const untrackedInfo = await getGitInfo(untrackedRepo);
    const untrackedFiles = byPath(untrackedInfo);
    ok(untrackedFiles["multi-chunk.txt"]?.additions === 20_001 && untrackedFiles["multi-chunk.txt"]?.binary === false, `multi-chunk untracked text counts all newlines plus final line: ${JSON.stringify(untrackedFiles["multi-chunk.txt"])}`);
    ok(untrackedFiles["zero-after-sniff.bin"]?.binary === false && untrackedFiles["zero-after-sniff.bin"]?.additions === 1, `binary sniff remains limited to first 8000 bytes: ${JSON.stringify(untrackedFiles["zero-after-sniff.bin"])}`);
    ok(untrackedFiles["prefix-zero.bin"]?.binary === true && untrackedFiles["prefix-zero.bin"]?.additions === null, `prefix NUL stays binary with null stats: ${JSON.stringify(untrackedFiles["prefix-zero.bin"])}`);
    ok(untrackedFiles["big-cap.txt"]?.additions === 1_048_576 && untrackedFiles["big-cap.txt"]?.binary === false, `2 MB untracked cap counts prefix newlines only: ${JSON.stringify(untrackedFiles["big-cap.txt"])}`);
  } finally {
    process.env.PATH = savedPath;
  }

  console.log("GIT_STATS_OK " + JSON.stringify({ checks, stats: info.stats, files: info.files.length }));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
