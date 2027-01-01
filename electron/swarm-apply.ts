/**
 * Review + apply helpers for Swarm worktree agents.
 *
 * Worktree agents keep their worktree after finishing so their changes can be
 * inspected, applied to the main workspace (with a mandatory safety checkpoint)
 * or discarded. Conflicts (main workspace has diverged for a selected file)
 * are reported and nothing is written.
 *
 * Worktree changes are computed relative to the worktree's creation base commit
 * when known, so committed, staged, unstaged and untracked work is all visible
 * and applyable.
 */
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import { CheckpointService, runGitCheckpoint } from "./checkpoints.ts";

export const MAX_AGENT_DIFF_CHARS = 240_000;
const MAX_WORKTREE_STATUS_ENTRIES = 10_000;
const MAX_WORKTREE_CHANGED_FILES = 10_000;

export interface WorktreeStatusEntry {
  path: string;
  xy: string;
  /** Rename/copy source path from porcelain v1 `-z` (second NUL token). */
  origPath?: string;
}

export interface WorktreeDiffResult {
  ok: boolean;
  diff: string;
  binary: boolean;
  truncated: boolean;
  files: string[];
  error?: string;
}

export interface WorktreeStatusResult {
  ok: boolean;
  entries: WorktreeStatusEntry[];
  truncated: boolean;
  error?: string;
}

export interface WorktreeChangedFilesResult {
  ok: boolean;
  files: string[];
  truncated: boolean;
  error?: string;
}

export interface ApplyWorktreeOptions {
  repoRoot: string;
  worktreePath: string;
  /** Full changed-file list reported by the worktree. */
  files?: string[];
  /** Optional subset to apply; defaults to all changed files. */
  selectedFiles?: string[];
  /** Worktree creation base commit; enables committed+staged+unstaged diffing. */
  baseSha?: string;
  checkpoints: CheckpointService;
  sessionId?: string;
  agentId?: string;
}

export interface ApplyWorktreeResult {
  ok: boolean;
  appliedFiles: string[];
  safetyCheckpointId?: string;
  conflicts?: string[];
  error?: string;
}

function assertRealPathInside(root: string, absolute: string, relative: string): void {
  try {
    const realRoot = realpathSync(root);
    const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    let probe = absolute;
    const tail: string[] = [];
    // Walk up to the deepest existing ancestor (lstat, so broken symlinks are
    // still detected) and resolve symlinks to confirm the target stays in root.
    while (true) {
      try {
        lstatSync(probe);
        break;
      } catch {
        const parent = path.dirname(probe);
        if (parent === probe) throw new Error(`Unsafe path: ${relative}`);
        tail.unshift(path.basename(probe));
        probe = parent;
      }
    }
    const realExisting = realpathSync(probe);
    const resolved = tail.length ? path.resolve(realExisting, ...tail) : realExisting;
    if (resolved !== realRoot && !resolved.startsWith(prefix)) {
      throw new Error(`Path escapes repository via symlink: ${relative}`);
    }
  } catch (error) {
    if (error instanceof Error && (error.message.startsWith("Path escapes") || error.message.startsWith("Unsafe path"))) throw error;
    throw new Error(`Unsafe path (unresolvable symlink/ancestor): ${relative}`);
  }
}

function resolveInside(root: string, relative: string): string {
  const clean = String(relative || "").replace(/\\/g, "/");
  if (!clean || clean.startsWith("/") || clean.split("/").some((part) => part === "..")) {
    throw new Error(`Unsafe path: ${relative}`);
  }
  const absolute = path.resolve(root, clean);
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (absolute !== root && !absolute.startsWith(rootWithSep)) throw new Error(`Path escapes directory: ${relative}`);
  assertRealPathInside(root, absolute, relative);
  return absolute;
}

function parseWorktreeStatusZ(stdout: string): { entries: WorktreeStatusEntry[]; truncated: boolean } {
  const tokens = stdout.split("\0");
  const entries: WorktreeStatusEntry[] = [];
  let truncated = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const xy = token.slice(0, 2);
    const filePath = token.slice(3);
    let origPath: string | undefined;
    if (xy.includes("R") || xy.includes("C")) {
      const orig = tokens[i + 1];
      if (orig) origPath = orig;
      i += 1;
    }
    if (!filePath) continue;
    if (entries.length >= MAX_WORKTREE_STATUS_ENTRIES) {
      truncated = true;
      break;
    }
    entries.push(origPath ? { path: filePath, xy, origPath } : { path: filePath, xy });
  }
  return { entries, truncated };
}

async function readWorktreeStatus(worktreePath: string): Promise<WorktreeStatusResult> {
  const res = await runGitCheckpoint(worktreePath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    maxBuffer: 16 * 1024 * 1024,
  });
  if (!res.ok) return { ok: false, entries: [], truncated: false, error: res.stderr.trim() || "git status failed" };
  const parsed = parseWorktreeStatusZ(res.stdout);
  return { ok: true, entries: parsed.entries, truncated: parsed.truncated };
}

export async function listWorktreeStatus(worktreePath: string): Promise<WorktreeStatusEntry[]> {
  const result = await readWorktreeStatus(worktreePath);
  if (result.truncated) {
    throw new Error(`Too many worktree status entries (more than ${MAX_WORKTREE_STATUS_ENTRIES}); refusing to return a partial list`);
  }
  return result.entries;
}

function parseNameStatusZ(stdout: string): string[] {
  const tokens = stdout.split("\0");
  const files: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i++];
    if (!status) continue;
    if (status.startsWith("R") || status.startsWith("C")) {
      const source = tokens[i++] || "";
      const dest = tokens[i++] || "";
      if (dest) files.push(dest);
      // Renames delete their source path in the worktree; copies keep it.
      if (!status.startsWith("C") && source) files.push(source);
    } else {
      const filePath = tokens[i++] || "";
      if (filePath) files.push(filePath);
    }
  }
  return files;
}

/**
 * Complete changed-file union for a worktree: committed + staged + unstaged +
 * untracked (relative to baseSha when available), plus porcelain status paths
 * (rename sources are included as deletion candidates, copy sources are not).
 */
export async function listWorktreeChangedFiles(
  worktreePath: string,
  baseSha?: string,
): Promise<WorktreeChangedFilesResult> {
  if (!worktreePath || !existsSync(worktreePath)) {
    return { ok: false, files: [], truncated: false, error: "Worktree no longer exists on disk" };
  }
  const status = await readWorktreeStatus(worktreePath);
  if (!status.ok) return { ok: false, files: [], truncated: false, error: status.error || "git status failed" };
  if (status.truncated) {
    return {
      ok: false,
      files: status.entries.map((entry) => entry.path),
      truncated: true,
      error: `Too many changed files in worktree (more than ${MAX_WORKTREE_STATUS_ENTRIES})`,
    };
  }
  const files: string[] = [];
  for (const entry of status.entries) {
    if (entry.path) files.push(entry.path);
    if (entry.origPath && entry.xy.includes("R") && !entry.xy.includes("C")) files.push(entry.origPath);
  }
  if (baseSha) {
    const diff = await runGitCheckpoint(worktreePath, ["diff", "--name-status", "-z", "--no-renames", baseSha, "--"], {
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!diff.ok) return { ok: false, files: [], truncated: false, error: diff.stderr.trim() || `git diff ${baseSha} failed` };
    files.push(...parseNameStatusZ(diff.stdout));
    const untracked = await runGitCheckpoint(worktreePath, ["ls-files", "--others", "--exclude-standard", "-z"], {
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!untracked.ok) {
      return { ok: false, files: [], truncated: false, error: untracked.stderr.trim() || "git ls-files failed" };
    }
    for (const token of untracked.stdout.split("\0")) if (token) files.push(token);
  }
  const unique = [...new Set(files.filter(Boolean))];
  if (unique.length > MAX_WORKTREE_CHANGED_FILES) {
    return {
      ok: false,
      files: unique.slice(0, MAX_WORKTREE_CHANGED_FILES),
      truncated: true,
      error: `Too many changed files (${unique.length} > ${MAX_WORKTREE_CHANGED_FILES})`,
    };
  }
  return { ok: true, files: unique, truncated: false };
}

export async function getWorktreeDiff(worktreePath: string, baseSha?: string): Promise<WorktreeDiffResult> {
  if (!worktreePath || !existsSync(worktreePath)) {
    return { ok: false, diff: "", binary: false, truncated: false, files: [], error: "Worktree no longer exists on disk" };
  }
  const changed = await listWorktreeChangedFiles(worktreePath, baseSha);
  if (!changed.ok) {
    return {
      ok: false,
      diff: "",
      binary: false,
      truncated: changed.truncated,
      files: changed.files,
      error: changed.error || "Cannot read worktree changes",
    };
  }
  const files = changed.files;
  if (!files.length) return { ok: true, diff: "", binary: false, truncated: false, files: [] };
  const status = await readWorktreeStatus(worktreePath);
  const diffBase = baseSha || "HEAD";
  const tracked = await runGitCheckpoint(
    worktreePath,
    ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--unified=3", diffBase, "--"],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  if (!tracked.ok) {
    return {
      ok: false,
      diff: "",
      binary: false,
      truncated: false,
      files,
      error: tracked.stderr.trim() || `git diff ${diffBase} failed`,
    };
  }
  let diff = tracked.stdout;
  let binary = /Binary files .* differ/.test(diff);
  // Git diff against base/HEAD does not include untracked files; add them explicitly.
  for (const entry of status.entries) {
    if (entry.xy !== "??") continue;
    const absolute = path.resolve(worktreePath, entry.path);
    let size = 0;
    let isDir = false;
    try {
      const stat = lstatSync(absolute);
      size = stat.size;
      isDir = stat.isDirectory();
    } catch {
      continue;
    }
    if (isDir || size > 1024 * 1024) continue;
    const piece = await runGitCheckpoint(worktreePath, ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--no-index", "--unified=3", "--", "/dev/null", entry.path], {
      maxBuffer: 4 * 1024 * 1024,
    });
    const chunk = piece.stdout || "";
    if (chunk) {
      diff += `\n${chunk}`;
      if (/Binary files .* differ/.test(chunk)) binary = true;
    }
  }
  const truncated = diff.length > MAX_AGENT_DIFF_CHARS;
  if (truncated) diff = diff.slice(0, MAX_AGENT_DIFF_CHARS);
  return { ok: true, diff, binary, truncated, files };
}

function sameFileContent(leftPath: string, rightPath: string): boolean {
  try {
    const leftStat = lstatSync(leftPath);
    const rightStat = lstatSync(rightPath);
    if (leftStat.isSymbolicLink() || rightStat.isSymbolicLink()) {
      if (!leftStat.isSymbolicLink() || !rightStat.isSymbolicLink()) return false;
      return readlinkSync(leftPath) === readlinkSync(rightPath);
    }
    if (!leftStat.isFile() || !rightStat.isFile()) return false;
    if (leftStat.size !== rightStat.size) return false;
    return readFileSync(leftPath).equals(readFileSync(rightPath));
  } catch {
    return false;
  }
}

function fileExists(pathname: string): boolean {
  try {
    lstatSync(pathname);
    return true;
  } catch {
    return false;
  }
}

function pruneEmptyParents(root: string, filePath: string): void {
  let parent = path.dirname(filePath);
  while (parent !== root && parent.startsWith(root)) {
    try {
      const entries = readdirSync(parent);
      if (entries.length > 0) break;
      rmdirSync(parent);
    } catch {
      break;
    }
    parent = path.dirname(parent);
  }
}

/**
 * Check selected worktree files for conflicts against the main workspace
 * without creating a checkpoint or writing anything. Used both before a
 * single-agent apply and for group pre-checks.
 */
export async function findWorktreeConflicts(
  repoRoot: string,
  worktreePath: string,
  selected: string[],
  baseSha?: string,
): Promise<string[]> {
  const conflicts: string[] = [];
  for (const relative of selected) {
    let mainPath: string;
    let worktreeFile: string;
    try {
      resolveInside(worktreePath, relative);
      resolveInside(repoRoot, relative);
      mainPath = resolveInside(repoRoot, relative);
      worktreeFile = resolveInside(worktreePath, relative);
    } catch {
      conflicts.push(relative);
      continue;
    }
    const proposedExists = fileExists(worktreeFile);
    const mainExists = fileExists(mainPath);
    if (!proposedExists && !mainExists) continue; // nothing to write or delete
    if (proposedExists && mainExists && sameFileContent(worktreeFile, mainPath)) continue;
    const mainStatus = await runGitCheckpoint(repoRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", relative]);
    const mainDirty = mainStatus.ok && mainStatus.stdout.replace(/\0/g, "").trim().length > 0;
    let mainTracked = false;
    if (mainExists) {
      const trackedProbe = await runGitCheckpoint(repoRoot, ["ls-files", "--error-unmatch", "--", relative]);
      mainTracked = trackedProbe.ok;
    }
    // Existing untracked/ignored destinations are protected even though git
    // status does not report ignored files and safety checkpoints (git add -A)
    // cannot capture them. Clean tracked files are the normal apply case.
    const unprotectedExisting = mainExists && !mainTracked;
    if (!proposedExists && mainExists && baseSha) {
      // Deleting a rename/deletion source in main is only safe while main's
      // working tree still matches the worktree base commit.
      const baseDiff = await runGitCheckpoint(repoRoot, ["diff", "--quiet", baseSha, "--", relative]);
      if (baseDiff.code !== 0) {
        conflicts.push(relative);
        continue;
      }
    }
    if (!mainDirty && !unprotectedExisting) {
      // Refuse to create a new destination that main's ignore rules exclude:
      // the safety checkpoint would not be able to restore/remove it.
      const ignoredProbe = await runGitCheckpoint(repoRoot, ["check-ignore", "-q", "--", relative]);
      if (ignoredProbe.ok) {
        conflicts.push(relative);
        continue;
      }
      continue;
    }
    conflicts.push(relative);
  }
  return conflicts;
}

export async function applyWorktreeChanges(options: ApplyWorktreeOptions): Promise<ApplyWorktreeResult> {
  const repoRoot = path.resolve(options.repoRoot);
  const worktreePath = path.resolve(options.worktreePath);
  if (!worktreePath || !existsSync(worktreePath)) {
    return { ok: false, appliedFiles: [], error: "Worktree no longer exists on disk" };
  }
  const changedResult = await listWorktreeChangedFiles(worktreePath, options.baseSha);
  if (!changedResult.ok) {
    return { ok: false, appliedFiles: [], error: changedResult.error || "Cannot read worktree changes" };
  }
  const changed = changedResult.files;
  const changedSet = new Set(changed);
  if (!changed.length) return { ok: false, appliedFiles: [], error: "This subagent did not change any files" };

  let selected: string[];
  if (options.selectedFiles && options.selectedFiles.length) {
    selected = [...new Set(options.selectedFiles.map(String))];
    const invalid = selected.filter((file) => !changedSet.has(file));
    if (invalid.length) return { ok: false, appliedFiles: [], error: `Not a changed file in this worktree: ${invalid.join(", ")}` };
  } else {
    selected = changed;
  }
  if (!selected.length) return { ok: false, appliedFiles: [], error: "No changed files selected" };

  // Validate paths first (reject traversal and symlinked-parent escapes).
  const unsafePaths: string[] = [];
  let firstUnsafeError: string | null = null;
  for (const relative of selected) {
    try {
      resolveInside(worktreePath, relative);
      resolveInside(repoRoot, relative);
    } catch (error) {
      unsafePaths.push(relative);
      if (!firstUnsafeError) firstUnsafeError = error instanceof Error ? error.message : String(error);
    }
  }
  if (unsafePaths.length) {
    return { ok: false, appliedFiles: [], conflicts: unsafePaths, error: firstUnsafeError || `Unsafe path: ${unsafePaths.join(", ")}` };
  }

  // Conflict detection against the current main workspace.
  const conflicts = await findWorktreeConflicts(repoRoot, worktreePath, selected, options.baseSha);
  if (conflicts.length) {
    return {
      ok: false,
      appliedFiles: [],
      conflicts,
      error: `Main workspace has uncommitted changes in: ${conflicts.join(", ")}. Resolve or revert them before applying.`,
    };
  }

  // Mandatory safety snapshot before writing anything.
  let safetyCheckpointId: string;
  try {
    const safety = await options.checkpoints.createCheckpoint({
      cwd: repoRoot,
      sessionId: options.sessionId || "swarm",
      toolName: "swarm-apply",
      label: `Safety snapshot before applying ${options.agentId || "subagent"} changes`,
      dedupe: false,
    });
    safetyCheckpointId = safety.id;
  } catch (error) {
    return {
      ok: false,
      appliedFiles: [],
      error: `Safety snapshot failed; nothing was applied: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const appliedFiles: string[] = [];
  try {
    for (const relative of selected) {
      const mainPath = resolveInside(repoRoot, relative);
      const worktreeFile = resolveInside(worktreePath, relative);
      const sourceExists = fileExists(worktreeFile);
      if (!sourceExists) {
        // Deletion (including the source path of a rename): remove the main
        // file if present, prune empty dirs.
        try {
          const stat = lstatSync(mainPath);
          if (stat.isDirectory()) throw new Error(`Cannot delete directory ${relative}`);
          unlinkSync(mainPath);
        } catch (error: any) {
          if (error?.code !== "ENOENT") throw error;
        }
        pruneEmptyParents(repoRoot, mainPath);
        appliedFiles.push(relative);
        continue;
      }
      const stat = lstatSync(worktreeFile);
      mkdirSync(path.dirname(mainPath), { recursive: true });
      try {
        if (lstatSync(mainPath).isSymbolicLink() || lstatSync(mainPath).isFile()) unlinkSync(mainPath);
      } catch {}
      if (stat.isSymbolicLink()) {
        const target = readlinkSync(worktreeFile);
        try {
          unlinkSync(mainPath);
        } catch {}
        symlinkSync(target, mainPath);
      } else if (stat.isFile()) {
        copyFileSync(worktreeFile, mainPath);
        try {
          chmodSync(mainPath, stat.mode & 0o777);
        } catch {}
      } else {
        throw new Error(`Unsupported file type for ${relative}`);
      }
      appliedFiles.push(relative);
    }
    return { ok: true, appliedFiles, safetyCheckpointId };
  } catch (error) {
    return {
      ok: false,
      appliedFiles,
      safetyCheckpointId,
      error: `Apply failed after ${appliedFiles.length} file(s): ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
