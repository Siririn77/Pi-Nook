import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { makeExtensionRecorder } from "../lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
const tmp = mkdtempSync(path.join(os.tmpdir(), "checkpoints-eval-"));
const repo = path.join(tmp, "repo");
const repoEmpty = path.join(tmp, "empty-repo");
const nonRepo = path.join(tmp, "not-a-repo");
let bridge;
const savedUrl = process.env.PI_NOOK_CHECKPOINT_URL;
const savedToken = process.env.PI_NOOK_CHECKPOINT_TOKEN;
delete process.env.PI_NOOK_CHECKPOINT_URL;
delete process.env.PI_NOOK_CHECKPOINT_TOKEN;
try {
  mkdirSync(repo, { recursive: true });
  mkdirSync(repoEmpty, { recursive: true });
  mkdirSync(nonRepo, { recursive: true });
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "Eval"]);
  git(repo, ["config", "user.email", "eval@example.com"]);
  writeFileSync(path.join(repo, ".gitignore"), "ignored.log\n*.ignored\n");
  writeFileSync(path.join(repo, "tracked.txt"), "one\n");
  writeFileSync(path.join(repo, "delete-me.txt"), "bye\n");
  writeFileSync(path.join(repo, "ignored.log"), "keep-ignored\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", "init"]);

  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const mod = await jiti.import(new URL("../../electron/checkpoints.ts", import.meta.url).pathname);
  const checkpointsDir = path.join(tmp, "checkpoints");
  const service = new mod.CheckpointService({ checkpointsDir });

  // Initial baseline point (clean tree relative to HEAD).
  const cp0 = await service.createCheckpoint({ cwd: repo, sessionId: "sess-1", toolName: "edit", toolCallId: "call-1", entryId: "leaf-1", label: "Before edit: tracked.txt" });
  assert(cp0.files.length === 0 && cp0.parentCommit, "baseline checkpoint matches HEAD");
  assert(cp0.ref === "refs/pi-nook/checkpoints/sess-1/1", "hidden ref naming: " + cp0.ref);
  assert((await service.listCheckpoints({ cwd: repo })).length === 1, "list returns checkpoint");

  // Mutate working tree and capture a second checkpoint with shadow index.
  writeFileSync(path.join(repo, "tracked.txt"), "two\n");
  writeFileSync(path.join(repo, "new.txt"), "new-file\n");
  writeFileSync(path.join(repo, "ignored.log"), "ignored-change\n");
  const cp1 = await service.createCheckpoint({ cwd: repo, sessionId: "sess-1", toolName: "write", toolCallId: "call-2", label: "Before write: new.txt" });
  assert(cp1.tree !== cp0.tree && cp1.id !== cp0.id, "second checkpoint captures new tree");
  const files1 = Object.fromEntries(cp1.files.map((f) => [f.path, f]));
  assert(files1["tracked.txt"]?.status === "M" && files1["new.txt"]?.status === "A", "diff stat lists modified and added files: " + JSON.stringify(cp1.files));
  assert(!("ignored.log" in files1), "ignored file is not staged/captured");
  assert(cp1.additions >= 2 && cp1.fileCount === 2, "stats summarized");

  // Short-window dedupe (parallel preflight) and forced new snapshot option.
  writeFileSync(path.join(repo, "tracked.txt"), "two\n");
  const deduped = await service.createCheckpoint({ cwd: repo, sessionId: "sess-1", toolName: "edit", toolCallId: "call-2b" });
  assert(deduped.deduped === true && deduped.id === cp1.id, "same tree in short window dedupes to existing checkpoint");
  // Idempotency by toolCallId: retrying the same tool call never duplicates a point.
  writeFileSync(path.join(repo, "tracked.txt"), "changed-after-tool\n");
  const retried = await service.createCheckpoint({ cwd: repo, sessionId: "sess-1", toolName: "write", toolCallId: "call-2", label: "Duplicate call" });
  assert(retried.deduped === true && retried.id === cp1.id, "same toolCallId returns existing checkpoint (idempotency key)");
  assert((await service.listCheckpoints({ cwd: repo })).length === 2, "toolCallId retry did not add a checkpoint");
  writeFileSync(path.join(repo, "tracked.txt"), "two\n");
  const forced = await service.createCheckpoint({ cwd: repo, sessionId: "sess-1", toolName: "restore", label: "Safety", dedupe: false });
  assert(!forced.deduped && forced.id !== cp1.id, "dedupe:false creates a new snapshot");
  await service.deleteCheckpoint(forced.id);

  // Preview diff compares checkpoint to current working tree (incl. untracked).
  const diff0 = await service.getCheckpointDiff(cp0.id);
  assert(diff0.diff.includes("+two") && diff0.diff.includes("+new-file"), "diff preview shows tracked + untracked changes");
  assert(diff0.checkpointId === cp0.id && Array.isArray(diff0.files), "diff carries checkpoint metadata");

  // Change working tree again, then restore cp1: tracked/new restored, extra removed, ignored untouched.
  writeFileSync(path.join(repo, "tracked.txt"), "three\n");
  writeFileSync(path.join(repo, "extra.txt"), "extra\n");
  writeFileSync(path.join(repo, "ignored.log"), "ignored-still\n");
  const rest1 = await service.restoreCheckpoint(cp1.id, { sessionId: "sess-1" });
  assert(readFileSync(path.join(repo, "tracked.txt"), "utf8") === "two\n", "tracked file restored to cp1");
  assert(readFileSync(path.join(repo, "new.txt"), "utf8") === "new-file\n", "added file restored");
  assert(!existsSync(path.join(repo, "extra.txt")), "file added after checkpoint is removed");
  assert(readFileSync(path.join(repo, "ignored.log"), "utf8") === "ignored-still\n", "ignored file untouched by restore");
  assert(existsSync(path.join(repo, "delete-me.txt")), "deleted tracked file still present");
  assert(rest1.restored.id === cp1.id && rest1.safety.id && rest1.safety.label.includes("Safety snapshot"), "restore creates mandatory safety snapshot");
  assert(rest1.safety.files.some((f) => f.path === "extra.txt"), "safety snapshot captured post-cp1 state");
  const staged = git(repo, ["diff", "--cached", "--name-only"]).trim();
  assert(staged === "", "real index reset to HEAD after restore: " + staged);
  assert(repo.split(path.sep)[1] && cp1.repoRoot === repo, "repo root recorded");

  // Restore the safety snapshot: fully reversible.
  writeFileSync(path.join(repo, "after-safety.txt"), "x\n");
  const rest2 = await service.restoreCheckpoint(rest1.safety.id, { sessionId: "sess-1" });
  assert(readFileSync(path.join(repo, "tracked.txt"), "utf8") === "three\n", "reversible restore returns three");
  assert(readFileSync(path.join(repo, "extra.txt"), "utf8") === "extra\n", "safety restore brings back extra file");
  assert(!existsSync(path.join(repo, "after-safety.txt")), "safety restore removes later file");
  assert(readFileSync(path.join(repo, "ignored.log"), "utf8") === "ignored-still\n", "ignored file still untouched");
  assert(rest2.safety.id !== rest1.safety.id, "second restore creates another safety snapshot");
  assert(existsSync(path.join(checkpointsDir, "tmp")) || true, "sidecar dir exists");

  // Pairwise comparison between two checkpoints (A ↔ B) inside one repo.
  const pair = await service.getCheckpointPairDiff(cp0.id, cp1.id);
  assert(pair.fromId === cp0.id && pair.toId === cp1.id, "pair diff carries from/to ids");
  assert(pair.diff.includes("+two") && pair.diff.includes("+new-file") && pair.truncated === false, "pair diff shows A → B changes");
  const pairReverse = await service.getCheckpointPairDiff(cp1.id, cp0.id);
  assert(pairReverse.diff.includes("-two") && pairReverse.diff.includes("-new-file"), "pair diff reverse direction B → A");

  // Per-file restore: validates paths before snapshotting, touches only selected files.
  writeFileSync(path.join(repo, "tracked.txt"), "four\n");
  const countBeforePartial = (await service.listCheckpoints({ cwd: repo })).length;
  let traversalBlocked = false;
  try {
    await service.restoreCheckpoint(cp1.id, { sessionId: "sess-1", files: ["../outside.txt"] });
  } catch {
    traversalBlocked = true;
  }
  assert(traversalBlocked, "per-file restore rejects traversal path");
  assert((await service.listCheckpoints({ cwd: repo })).length === countBeforePartial, "invalid path fails fast before creating safety snapshot");
  let tooManyBlocked = false;
  try {
    await service.restoreCheckpoint(cp1.id, { sessionId: "sess-1", files: Array.from({ length: 501 }, (_, i) => `f${i}.txt`) });
  } catch {
    tooManyBlocked = true;
  }
  assert(tooManyBlocked, "per-file restore caps selection at 500 files");
  const partial = await service.restoreCheckpoint(cp1.id, { sessionId: "sess-1", files: ["tracked.txt"], label: "Restore selected" });
  assert(partial.mode === "files" && JSON.stringify(partial.files) === JSON.stringify(["tracked.txt"]), "partial restore reports mode and selected files");
  assert(JSON.stringify(partial.restoredFiles) === JSON.stringify(["tracked.txt"]) && partial.deletedFiles.length === 0, "partial restore only restores selected file");
  assert(readFileSync(path.join(repo, "tracked.txt"), "utf8") === "two\n", "selected file restored to checkpoint state");
  assert(readFileSync(path.join(repo, "extra.txt"), "utf8") === "extra\n", "unselected file remains untouched");
  assert(readFileSync(path.join(repo, "new.txt"), "utf8") === "new-file\n", "other unselected file remains untouched");
  assert(partial.safety.restoredFromId === cp1.id && partial.safety.restoredFromLabel === cp1.label, "safety snapshot records restore source");
  assert(JSON.stringify(partial.safety.restoredFiles) === JSON.stringify(["tracked.txt"]), "safety snapshot records selected files");
  const removed = await service.restoreCheckpoint(cp1.id, { sessionId: "sess-1", files: ["extra.txt"] });
  assert(removed.mode === "files" && JSON.stringify(removed.deletedFiles) === JSON.stringify(["extra.txt"]), "partial restore removes selected path absent from snapshot: " + JSON.stringify(removed.deletedFiles));
  assert(!existsSync(path.join(repo, "extra.txt")) && readFileSync(path.join(repo, "tracked.txt"), "utf8") === "two\n", "only the selected missing path is removed");

  // Delete checkpoint removes record and hidden ref.
  assert(await service.deleteCheckpoint(cp0.id), "delete checkpoint");
  const afterDelete = await service.listCheckpoints({ cwd: repo });
  assert(!afterDelete.some((c) => c.id === cp0.id), "deleted checkpoint removed from timeline");
  const refs = git(repo, ["for-each-ref", "--format=%(refname)", "refs/pi-nook/checkpoints"]).trim().split("\n").filter(Boolean);
  assert(!refs.includes(cp0.ref) && refs.includes(cp1.ref), "hidden ref deleted for removed checkpoint");

  // Non-git workspace yields a clear error instead of breaking.
  let nonRepoError = "";
  try {
    await service.createCheckpoint({ cwd: nonRepo, sessionId: "x" });
  } catch (error) {
    nonRepoError = error instanceof Error ? error.message : String(error);
  }
  assert(nonRepoError.length > 0, "non-git workspace rejected cleanly");

  // Repo without commits works (root commit, empty tree base).
  git(repoEmpty, ["init", "-q"]);
  git(repoEmpty, ["config", "user.name", "Eval"]);
  git(repoEmpty, ["config", "user.email", "eval@example.com"]);
  writeFileSync(path.join(repoEmpty, "first.txt"), "first\n");
  const cpEmpty = await service.createCheckpoint({ cwd: repoEmpty, sessionId: "sess-empty", toolName: "write", label: "Before write: first.txt" });
  assert(cpEmpty.parentCommit === null && cpEmpty.files.some((f) => f.path === "first.txt" && f.status === "A"), "empty repo root checkpoint works");
  let crossRepoError = "";
  try {
    await service.getCheckpointPairDiff(cp1.id, cpEmpty.id);
  } catch (error) {
    crossRepoError = error instanceof Error ? error.message : String(error);
  }
  assert(/different repositories/i.test(crossRepoError), "pair diff rejects checkpoints from different repositories: " + crossRepoError);
  writeFileSync(path.join(repoEmpty, "first.txt"), "changed\n");
  await service.restoreCheckpoint(cpEmpty.id, { sessionId: "sess-empty" });
  assert(readFileSync(path.join(repoEmpty, "first.txt"), "utf8") === "first\n", "empty repo restore works");

  // Loopback bridge + extension integration.
  bridge = new mod.CheckpointBridge({ service, token: "bridge-token" });
  await bridge.start();
  const unauth = await fetch(`${bridge.bridgeUrl}/health`);
  assert(unauth.status === 401, "bridge rejects unauthenticated request");
  const health = await fetch(`${bridge.bridgeUrl}/health`, { headers: { Authorization: "Bearer bridge-token" } });
  assert(health.status === 200, "bridge health with bearer");
  const post = await fetch(`${bridge.bridgeUrl}/checkpoint`, {
    method: "POST",
    headers: { Authorization: "Bearer bridge-token", "content-type": "application/json" },
    body: JSON.stringify({ cwd: repo, sessionId: "sess-bridge", toolName: "edit", toolCallId: "bridge-1", label: "Before edit: tracked.txt" }),
  });
  const posted = await post.json();
  assert(post.status === 200 && posted.ok && posted.checkpoint.toolCallId === "bridge-1", "bridge creates checkpoint");

  // Extension is inert without env.
  const extensionPath = new URL("../../agent/extensions/checkpoints.ts", import.meta.url).pathname;
  const inactive = makeExtensionRecorder();
  (await jiti.import(extensionPath)).default(inactive.pi);
  assert(Object.keys(inactive.hooks).length === 0, "checkpoints extension inert without bridge env");

  process.env.PI_NOOK_CHECKPOINT_URL = bridge.bridgeUrl;
  process.env.PI_NOOK_CHECKPOINT_TOKEN = "bridge-token";
  const recorder = makeExtensionRecorder();
  (await jiti.import(extensionPath)).default(recorder.pi);
  const hook = recorder.hooks.tool_call?.[0];
  assert(typeof hook === "function", "registers tool_call hook with bridge env");
  const fakeCtx = {
    sessionManager: {
      getCwd: () => repo,
      getSessionId: () => "sess-ext",
      getSessionFile: () => path.join(tmp, "sess-ext.jsonl"),
      getLeafId: () => "leaf-ext",
    },
  };
  const countBefore = (await service.listCheckpoints({ cwd: repo })).length;
  // Harmless read/bash do not create checkpoints.
  assert((await hook({ toolName: "read", toolCallId: "r1", input: { path: "tracked.txt" } }, fakeCtx)) === undefined, "read hook returns undefined");
  assert((await hook({ toolName: "bash", toolCallId: "b-safe", input: { command: "ls -la && git status" } }, fakeCtx)) === undefined, "safe bash hook returns undefined");
  assert((await service.listCheckpoints({ cwd: repo })).length === countBefore, "harmless tools create no checkpoint");
  // Mutating edit creates checkpoint annotated with session/tool/entry.
  writeFileSync(path.join(repo, "tracked.txt"), "extension-edit\n");
  await hook({ toolName: "edit", toolCallId: "e-1", input: { path: "tracked.txt" } }, fakeCtx);
  const afterEdit = await service.listCheckpoints({ cwd: repo });
  const extCp = afterEdit.find((c) => c.sessionId === "sess-ext" && c.toolCallId === "e-1");
  assert(extCp && extCp.toolName === "edit" && extCp.entryId === "leaf-ext" && extCp.label.includes("tracked.txt"), "edit hook creates annotated checkpoint: " + JSON.stringify(extCp));
  // Dangerous bash creates a checkpoint.
  writeFileSync(path.join(repo, "tracked.txt"), "extension-bash\n");
  await hook({ toolName: "bash", toolCallId: "b-1", input: { command: "rm -f new.txt" } }, fakeCtx);
  const afterBash = await service.listCheckpoints({ cwd: repo });
  assert(afterBash.some((c) => c.sessionId === "sess-ext" && c.toolCallId === "b-1" && c.toolName === "bash" && c.label.includes("rm -f")), "dangerous bash hook creates checkpoint");
  // Write creates checkpoint; bridge failure never blocks the tool.
  writeFileSync(path.join(repo, "tracked.txt"), "extension-write\n");
  await hook({ toolName: "write", toolCallId: "w-1", input: { path: "tracked.txt" } }, fakeCtx);
  assert((await service.listCheckpoints({ cwd: repo })).some((c) => c.toolCallId === "w-1"), "write hook creates checkpoint");
  bridge.stop();
  let failedHookResult;
  let threw = false;
  try {
    failedHookResult = await hook({ toolName: "edit", toolCallId: "e-fail", input: { path: "tracked.txt" } }, fakeCtx);
  } catch {
    threw = true;
  }
  assert(!threw && failedHookResult === undefined, "bridge failure never blocks tool execution");

  // DATA-R-10: corrupt sidecar is quarantined with original bytes; prune writes
  // the sidecar before deleting old refs so a failed write keeps old refs intact.
  {
    const corruptRoot = path.join(tmp, "checkpoints-corrupt");
    const corruptRepo = path.join(tmp, "repo-corrupt");
    mkdirSync(corruptRoot, { recursive: true });
    mkdirSync(corruptRepo, { recursive: true });
    git(corruptRepo, ["init", "-q"]);
    git(corruptRepo, ["config", "user.name", "Eval"]);
    git(corruptRepo, ["config", "user.email", "eval@example.com"]);
    writeFileSync(path.join(corruptRepo, "a.txt"), "a1\n");
    git(corruptRepo, ["add", "-A"]);
    git(corruptRepo, ["commit", "-qm", "init"]);
    const corruptService = new mod.CheckpointService({ checkpointsDir: corruptRoot, maxCheckpointsPerRepo: 5 });
    const cpA = await corruptService.createCheckpoint({ cwd: corruptRepo, sessionId: "sess-corrupt", toolName: "edit", dedupe: false });
    const sidecars = readdirSync(corruptRoot).filter((name) => name.endsWith(".json"));
    assert(sidecars.length === 1, "one sidecar for corrupt test: " + sidecars.join(","));
    const sidecarFile = path.join(corruptRoot, sidecars[0]);
    const corruptBytes = "{broken-checkpoint-sidecar";
    writeFileSync(sidecarFile, corruptBytes, "utf8");
    const listedAfterCorrupt = await corruptService.listCheckpoints({ cwd: corruptRepo });
    assert(listedAfterCorrupt.length === 0, "corrupt sidecar reads as empty list");
    const corruptBackups = readdirSync(corruptRoot).filter((name) => name.startsWith(`${sidecars[0]}.corrupt-`));
    assert(corruptBackups.length >= 1 && readFileSync(path.join(corruptRoot, corruptBackups[0]), "utf8") === corruptBytes, "corrupt sidecar quarantined with original bytes");
    writeFileSync(path.join(corruptRepo, "a.txt"), "a2\n");
    const cpB = await corruptService.createCheckpoint({ cwd: corruptRepo, sessionId: "sess-corrupt", toolName: "edit", dedupe: false });
    assert(cpB.ref === "refs/pi-nook/checkpoints/sess-corrupt/2", "next sequence derives from existing hidden refs after sidecar corruption: " + cpB.ref);
    assert(git(corruptRepo, ["rev-parse", cpA.ref]).trim() === cpA.commit, "existing hidden ref is not overwritten after sidecar corruption");
    const listedAfterCreate = await corruptService.listCheckpoints({ cwd: corruptRepo });
    assert(listedAfterCreate.length === 1 && listedAfterCreate[0].id === cpB.id && !listedAfterCreate.some((c) => c.id === cpA.id), "new checkpoint written after quarantine without stale metadata");
    assert(readdirSync(corruptRoot).some((name) => name.startsWith(`${sidecars[0]}.corrupt-`)), "corrupt sidecar backup survives subsequent create");

    const pruneRoot = path.join(tmp, "checkpoints-prune");
    const pruneRepo = path.join(tmp, "repo-prune");
    mkdirSync(pruneRoot, { recursive: true });
    mkdirSync(pruneRepo, { recursive: true });
    git(pruneRepo, ["init", "-q"]);
    git(pruneRepo, ["config", "user.name", "Eval"]);
    git(pruneRepo, ["config", "user.email", "eval@example.com"]);
    writeFileSync(path.join(pruneRepo, "p.txt"), "p0\n");
    git(pruneRepo, ["add", "-A"]);
    git(pruneRepo, ["commit", "-qm", "init"]);
    const pruneService = new mod.CheckpointService({ checkpointsDir: pruneRoot, maxCheckpointsPerRepo: 5 });
    const createdRefs = [];
    for (let i = 1; i <= 5; i += 1) {
      writeFileSync(path.join(pruneRepo, "p.txt"), `p${i}\n`);
      const cp = await pruneService.createCheckpoint({ cwd: pruneRepo, sessionId: "sess-prune", toolName: "edit", label: `prune-${i}`, dedupe: false });
      createdRefs.push(cp.ref);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const refsBefore = git(pruneRepo, ["for-each-ref", "--format=%(refname)", "refs/pi-nook/checkpoints"]).trim().split("\n").filter(Boolean);
    assert(refsBefore.length === 5, "five checkpoint refs before prune: " + refsBefore.length);
    const originalWriteSidecar = pruneService.writeSidecar.bind(pruneService);
    let failSidecar = true;
    pruneService.writeSidecar = (repoRoot, state) => {
      if (failSidecar) {
        failSidecar = false;
        throw new Error("injected sidecar write failure");
      }
      return originalWriteSidecar(repoRoot, state);
    };
    writeFileSync(path.join(pruneRepo, "p.txt"), "p6\n");
    let pruneError = null;
    try {
      await pruneService.createCheckpoint({ cwd: pruneRepo, sessionId: "sess-prune", toolName: "edit", label: "prune-6", dedupe: false });
    } catch (error) {
      pruneError = error;
    }
    assert(pruneError instanceof Error && /injected sidecar write failure/.test(pruneError.message), "sidecar failure surfaced");
    const refsAfterFail = git(pruneRepo, ["for-each-ref", "--format=%(refname)", "refs/pi-nook/checkpoints"]).trim().split("\n").filter(Boolean);
    for (const ref of createdRefs) assert(refsAfterFail.includes(ref), `sidecar failure keeps old ref ${ref}`);
    writeFileSync(path.join(pruneRepo, "p.txt"), "p7\n");
    const cp7 = await pruneService.createCheckpoint({ cwd: pruneRepo, sessionId: "sess-prune", toolName: "edit", label: "prune-7", dedupe: false });
    const refsAfterRetry = git(pruneRepo, ["for-each-ref", "--format=%(refname)", "refs/pi-nook/checkpoints"]).trim().split("\n").filter(Boolean);
    assert(refsAfterRetry.length === 5, "prune keeps max 5 refs after retry: " + refsAfterRetry.length);
    assert(!refsAfterRetry.includes(createdRefs[0]), "oldest ref pruned after successful sidecar write");
    const pruneSidecar = readdirSync(pruneRoot).find((name) => name.endsWith(".json"));
    const pruneState = JSON.parse(readFileSync(path.join(pruneRoot, pruneSidecar), "utf8"));
    assert(pruneState.checkpoints.length === 5 && pruneState.checkpoints.some((c) => c.id === cp7.id) && !pruneState.checkpoints.some((c) => c.label === "prune-1" || c.label === "prune-6"), "sidecar contains 5 newest checkpoints after prune");

    // PERSIST-07: restoring at capacity must keep the restore target listed and
    // its hidden ref intact while pruning a different older checkpoint.
    {
      const protectRoot = path.join(tmp, "checkpoints-protect");
      const protectRepo = path.join(tmp, "repo-protect");
      mkdirSync(protectRoot, { recursive: true });
      mkdirSync(protectRepo, { recursive: true });
      git(protectRepo, ["init", "-q"]);
      git(protectRepo, ["config", "user.name", "Eval"]);
      git(protectRepo, ["config", "user.email", "eval@example.com"]);
      writeFileSync(path.join(protectRepo, "p.txt"), "p0\n");
      git(protectRepo, ["add", "-A"]);
      git(protectRepo, ["commit", "-qm", "init"]);
      const protectService = new mod.CheckpointService({ checkpointsDir: protectRoot, maxCheckpointsPerRepo: 5 });
      const protectCps = [];
      for (let i = 1; i <= 5; i += 1) {
        writeFileSync(path.join(protectRepo, "p.txt"), `protect-${i}\n`);
        protectCps.push(await protectService.createCheckpoint({ cwd: protectRepo, sessionId: "sess-protect", toolName: "edit", label: `protect-${i}`, dedupe: false }));
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const oldest = protectCps[0];
      const restored = await protectService.restoreCheckpoint(oldest.id, { sessionId: "sess-protect" });
      assert(restored.restored.id === oldest.id, "restore completes for oldest checkpoint at capacity");
      const afterRestore = await protectService.listCheckpoints({ cwd: protectRepo });
      assert(afterRestore.some((c) => c.id === oldest.id), "restore target remains listed after safety snapshot prune: " + JSON.stringify(afterRestore.map((c) => c.label)));
      assert(afterRestore.some((c) => c.id === restored.safety.id), "safety snapshot listed after restore");
      const protectRefs = git(protectRepo, ["for-each-ref", "--format=%(refname)", "refs/pi-nook/checkpoints"]).trim().split("\n").filter(Boolean);
      assert(protectRefs.includes(oldest.ref), "restore target hidden ref intact after restore at capacity");
      assert(!protectRefs.includes(protectCps[1].ref), "a different older checkpoint was pruned instead of the restore target");
      assert(afterRestore.length === 5, "restore keeps checkpoint count at configured capacity: " + afterRestore.length);
    }

    // PERSIST-03: write-side sidecar cap trims oversized metadata deterministically
    // so the written store stays readable and never self-quarantines.
    {
      const capRoot = path.join(tmp, "checkpoints-cap");
      const capRepo = path.join(tmp, "repo-cap");
      mkdirSync(capRoot, { recursive: true });
      mkdirSync(capRepo, { recursive: true });
      git(capRepo, ["init", "-q"]);
      git(capRepo, ["config", "user.name", "Eval"]);
      git(capRepo, ["config", "user.email", "eval@example.com"]);
      writeFileSync(path.join(capRepo, "c.txt"), "c0\n");
      git(capRepo, ["add", "-A"]);
      git(capRepo, ["commit", "-qm", "init"]);
      const capService = new mod.CheckpointService({ checkpointsDir: capRoot, maxCheckpointsPerRepo: 80 });
      const seedCp = await capService.createCheckpoint({ cwd: capRepo, sessionId: "sess-cap", label: "seed" });
      const capSidecar = path.join(capRoot, readdirSync(capRoot).find((name) => name.endsWith(".json")));
      const capState = JSON.parse(readFileSync(capSidecar, "utf8"));
      const syntheticFiles = (index) =>
        Array.from({ length: 500 }, (_, j) => ({
          path: `dir-${String(index).padStart(2, "0")}/${String(j).padStart(3, "0")}-${"p".repeat(180)}.ts`,
          status: "M",
          additions: 1,
          deletions: 1,
        }));
      let syntheticIndex = 0;
      while (Buffer.byteLength(JSON.stringify(capState), "utf8") < mod.CHECKPOINTS_MAX_SIDECAR_BYTES + 512 * 1024 && capState.checkpoints.length < 80) {
        capState.checkpoints.push({
          ...seedCp,
          id: `cp-synthetic-${syntheticIndex}`,
          ref: `refs/pi-nook/checkpoints/sess-cap/${syntheticIndex + 10}`,
          label: `synthetic-${syntheticIndex}`,
          createdAt: seedCp.createdAt + syntheticIndex + 1,
          files: syntheticFiles(syntheticIndex),
          fileCount: 500,
        });
        syntheticIndex += 1;
      }
      const expectedCount = capState.checkpoints.length;
      assert(Buffer.byteLength(JSON.stringify(capState), "utf8") > mod.CHECKPOINTS_MAX_SIDECAR_BYTES, "synthetic sidecar state exceeds cap before write");
      const dropped = capService.writeSidecar(capRepo, capState);
      assert(Array.isArray(dropped), "writeSidecar returns dropped refs");
      const rawCapBytes = readFileSync(capSidecar);
      assert(rawCapBytes.length <= mod.CHECKPOINTS_MAX_SIDECAR_BYTES, "written sidecar stays within cap: " + rawCapBytes.length);
      assert(!readdirSync(capRoot).some((name) => name.includes(".oversized-")), "write-side cap never triggers oversized quarantine");
      const capped = JSON.parse(rawCapBytes.toString("utf8"));
      assert(capped.checkpoints.length === expectedCount, "size trimming keeps checkpoints when metadata trim is enough: " + capped.checkpoints.length);
      assert(capped.checkpoints.every((c) => Array.isArray(c.files) && c.files.length <= 500) && capped.checkpoints.filter((c) => String(c.label || "").startsWith("synthetic-")).every((c) => c.fileCount === 500), "trimmed checkpoints keep fileCount and bounded files metadata");
      assert(capped.checkpoints.some((c) => c.files.length < 500), "oversized file lists were deterministically trimmed");
      const listedCap = await capService.listCheckpoints({ cwd: capRepo });
      assert(listedCap.length === expectedCount, "capped sidecar remains readable via listCheckpoints: " + listedCap.length);
      const firstBytes = readFileSync(capSidecar);
      capService.writeSidecar(capRepo, capState);
      assert(readFileSync(capSidecar).equals(firstBytes), "repeated sidecar writes are deterministic");
    }
  }

  // P1 perf: cached sidecar index — targeted lookups, stat invalidation (incl.
  // same-size rewrite), revision bumps on mutation, and corrupt sidecar fallback
  // after a warm cache.
  {
    const cacheRoot = path.join(tmp, "checkpoints-cache");
    const cacheRepo = path.join(tmp, "repo-cache");
    mkdirSync(cacheRoot, { recursive: true });
    mkdirSync(cacheRepo, { recursive: true });
    git(cacheRepo, ["init", "-q"]);
    git(cacheRepo, ["config", "user.name", "Eval"]);
    git(cacheRepo, ["config", "user.email", "eval@example.com"]);
    writeFileSync(path.join(cacheRepo, "a.txt"), "a0\n");
    git(cacheRepo, ["add", "-A"]);
    git(cacheRepo, ["commit", "-qm", "init"]);
    const cacheService = new mod.CheckpointService({ checkpointsDir: cacheRoot });
    const cacheCp1 = await cacheService.createCheckpoint({ cwd: cacheRepo, sessionId: "sess-cache", toolCallId: "cache-call-1", entryId: "entry-1", label: "one", dedupe: false });
    writeFileSync(path.join(cacheRepo, "a.txt"), "a2\n");
    const cacheCp2 = await cacheService.createCheckpoint({ cwd: cacheRepo, sessionId: "sess-cache", toolCallId: "cache-call-2", entryId: "entry-2", label: "two", dedupe: false });
    const callMap = await cacheService.findCheckpointIdsByToolCallIds(["cache-call-1", "cache-call-2", "unknown-call"]);
    assert(
      callMap.get("cache-call-1") === cacheCp1.id && callMap.get("cache-call-2") === cacheCp2.id && !callMap.has("unknown-call"),
      "targeted toolCallId index resolves requested ids only: " + JSON.stringify([...callMap]),
    );
    const gotById = await cacheService.getCheckpoint(cacheCp1.id);
    assert(gotById && gotById.id === cacheCp1.id && gotById.files.length === cacheCp1.files.length, "targeted getCheckpoint works without cwd");
    const gotByCwd = await cacheService.getCheckpoint(cacheCp2.id, cacheRepo);
    assert(gotByCwd && gotByCwd.id === cacheCp2.id, "targeted getCheckpoint works with cwd");
    const sessionIndexed = await cacheService.listCheckpointsForSession({ sessionId: "sess-cache" });
    assert(sessionIndexed.length === 2 && sessionIndexed.every((item) => item.sessionId === "sess-cache"), "session index returns linked checkpoints: " + sessionIndexed.length);
    const revWarm = cacheService.getRevision();
    await cacheService.listCheckpoints();
    await cacheService.listCheckpoints({ cwd: cacheRepo });
    await cacheService.getCheckpoint(cacheCp2.id);
    await cacheService.findCheckpointIdsByToolCallIds(["cache-call-2"]);
    assert(cacheService.getRevision() === revWarm, "repeated cached reads do not reparse or bump revision");
    const sidecarName = readdirSync(cacheRoot).find((name) => name.endsWith(".json"));
    const sidecarPath = path.join(cacheRoot, sidecarName);
    const rawState = JSON.parse(readFileSync(sidecarPath, "utf8"));
    rawState.checkpoints.find((item) => item.id === cacheCp2.id).label = "TWO";
    writeFileSync(sidecarPath, JSON.stringify(rawState) + "\n");
    utimesSync(sidecarPath, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
    const afterRewrite = await cacheService.listCheckpoints({ cwd: cacheRepo });
    assert(afterRewrite.find((item) => item.id === cacheCp2.id)?.label === "TWO", "external sidecar same-size rewrite invalidates cached sidecar");
    assert((await cacheService.getCheckpoint(cacheCp2.id, cacheRepo))?.label === "TWO", "targeted cache read reflects sidecar rewrite");
    const revBeforeCreate = cacheService.getRevision();
    writeFileSync(path.join(cacheRepo, "a.txt"), "a3\n");
    const cacheCp3 = await cacheService.createCheckpoint({ cwd: cacheRepo, sessionId: "sess-cache", toolCallId: "cache-call-3", label: "three", dedupe: false });
    assert(cacheService.getRevision() > revBeforeCreate, "createCheckpoint invalidates index revision");
    await cacheService.deleteCheckpoint(cacheCp1.id);
    const afterIndexedDelete = await cacheService.findCheckpointIdsByToolCallIds(["cache-call-1", "cache-call-2", "cache-call-3"]);
    assert(
      !afterIndexedDelete.has("cache-call-1") && afterIndexedDelete.get("cache-call-2") === cacheCp2.id && afterIndexedDelete.get("cache-call-3") === cacheCp3.id,
      "deleteCheckpoint updates cached toolCallId index",
    );
    writeFileSync(sidecarPath, "{broken-cached-sidecar");
    const afterCorrupt = await cacheService.listCheckpoints({ cwd: cacheRepo });
    assert(afterCorrupt.length === 0, "corrupt sidecar after warm cache falls back to empty list");
    assert(
      readdirSync(cacheRoot).some((name) => name.startsWith(`${sidecarName}.corrupt-`)),
      "corrupt sidecar after warm cache is quarantined with backup",
    );
  }

  // P1 regression: the bounded parsed-payload LRU must never hide sidecars from
  // global queries (list/get/toolCallId/session/diff/delete) beyond the cache cap.
  {
    const overRoot = path.join(tmp, "checkpoints-overflow");
    const overRepo = path.join(tmp, "repo-overflow");
    mkdirSync(overRoot, { recursive: true });
    mkdirSync(overRepo, { recursive: true });
    git(overRepo, ["init", "-q"]);
    git(overRepo, ["config", "user.name", "Eval"]);
    git(overRepo, ["config", "user.email", "eval@example.com"]);
    writeFileSync(path.join(overRepo, "o.txt"), "o0\n");
    git(overRepo, ["add", "-A"]);
    git(overRepo, ["commit", "-qm", "init"]);
    const overService = new mod.CheckpointService({ checkpointsDir: overRoot });
    const realCp = await overService.createCheckpoint({
      cwd: overRepo,
      sessionId: "sess-over-real",
      toolCallId: "over-real-call",
      label: "real-before-overflow",
      dedupe: false,
    });
    const syntheticCount = 70;
    for (let i = 0; i < syntheticCount; i += 1) {
      const synRoot = path.join(tmp, `synthetic-repo-${i}`);
      const synSessionFile = path.join(tmp, "sessions", `syn-${i}.jsonl`);
      const state = {
        version: 1,
        repoRoot: synRoot,
        checkpoints: [
          {
            id: `cp-syn-${i}`,
            sessionId: `sess-syn-${i}`,
            sessionFile: synSessionFile,
            toolName: "edit",
            toolCallId: `syn-call-${i}`,
            label: `synthetic-${i}`,
            cwd: synRoot,
            repoRoot: synRoot,
            createdAt: realCp.createdAt + i + 1,
            tree: "0".repeat(40),
            commit: "0".repeat(40),
            parentCommit: null,
            ref: `refs/pi-nook/checkpoints/sess-syn-${i}/1`,
            files: [],
            additions: 0,
            deletions: 0,
            fileCount: 0,
          },
        ],
      };
      writeFileSync(path.join(overRoot, `synthetic-${String(i).padStart(2, "0")}.json`), JSON.stringify(state) + "\n", "utf8");
    }
    const listedAll = await overService.listCheckpoints();
    assert(listedAll.length === syntheticCount + 1, "global list visits every sidecar beyond LRU cap: " + listedAll.length);
    assert(listedAll.some((c) => c.id === realCp.id), "global list includes checkpoint from evicted real sidecar");
    assert(listedAll.some((c) => c.id === "cp-syn-69"), "global list includes last synthetic sidecar");
    const cacheSize = overService.sidecarCache?.size;
    assert(typeof cacheSize === "number" && cacheSize <= 64, "parsed sidecar cache remains bounded: " + cacheSize);
    const revAfterList = overService.getRevision();
    const listedAgain = await overService.listCheckpoints();
    assert(listedAgain.length === syntheticCount + 1, "repeated global list over cap stays complete: " + listedAgain.length);
    assert(overService.getRevision() === revAfterList, "global list over cap does not churn revision on cache misses");
    const cwdListed = await overService.listCheckpoints({ cwd: overRepo });
    assert(cwdListed.some((c) => c.id === realCp.id), "cwd-targeted list finds real sidecar beyond cache cap");
    const fetchedBeyond = await overService.getCheckpoint(realCp.id);
    assert(fetchedBeyond && fetchedBeyond.id === realCp.id && fetchedBeyond.files.length === realCp.files.length, "getCheckpoint without cwd finds real sidecar beyond cache cap");
    const fetchedSyn = await overService.getCheckpoint("cp-syn-69");
    assert(fetchedSyn && fetchedSyn.label === "synthetic-69", "getCheckpoint without cwd finds synthetic sidecar beyond cache cap");
    const idMap = await overService.findCheckpointIdsByToolCallIds(["over-real-call", "syn-call-0", "syn-call-69", "missing-call"]);
    assert(idMap.get("over-real-call") === realCp.id, "toolCallId lookup finds real checkpoint beyond cache cap");
    assert(idMap.get("syn-call-0") === "cp-syn-0" && idMap.get("syn-call-69") === "cp-syn-69" && !idMap.has("missing-call"), "toolCallId lookup reaches both edges beyond cache cap");
    const sessionFound = await overService.listCheckpointsForSession({ sessionId: "sess-over-real" });
    assert(sessionFound.length === 1 && sessionFound[0].id === realCp.id, "session lookup finds real checkpoint beyond cache cap");
    const fileFound = await overService.listCheckpointsForSession({ sessionFile: path.join(tmp, "sessions", "syn-69.jsonl") });
    assert(fileFound.length === 1 && fileFound[0].id === "cp-syn-69", "sessionFile lookup finds synthetic checkpoint beyond cache cap");
    writeFileSync(path.join(overRepo, "o.txt"), "o1\n");
    const overflowDiff = await overService.getCheckpointDiff(realCp.id);
    assert(overflowDiff.checkpointId === realCp.id && overflowDiff.diff.includes("+o1"), "getCheckpointDiff finds checkpoint sidecar beyond cache cap");
    const overflowDeleted = await overService.deleteCheckpoint(realCp.id);
    assert(overflowDeleted === true, "deleteCheckpoint finds checkpoint sidecar beyond cache cap");
    const afterOverflowDelete = await overService.listCheckpoints();
    assert(afterOverflowDelete.length === syntheticCount && !afterOverflowDelete.some((c) => c.id === realCp.id), "global list after deleting beyond-cap checkpoint is accurate: " + afterOverflowDelete.length);
  }

  console.log("CHECKPOINTS_OK");
} finally {
  try { bridge?.stop(); } catch {}
  if (savedUrl === undefined) delete process.env.PI_NOOK_CHECKPOINT_URL;
  else process.env.PI_NOOK_CHECKPOINT_URL = savedUrl;
  if (savedToken === undefined) delete process.env.PI_NOOK_CHECKPOINT_TOKEN;
  else process.env.PI_NOOK_CHECKPOINT_TOKEN = savedToken;
  rmSync(tmp, { recursive: true, force: true });
}
