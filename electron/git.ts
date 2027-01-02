import { execFile } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, statSync } from "node:fs";
import path from "node:path";

export interface GitFileChange {
  path: string;
  origPath?: string;
  index: string;
  worktree: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  additions: number | null;
  deletions: number | null;
  stagedAdditions: number | null;
  stagedDeletions: number | null;
  worktreeAdditions: number | null;
  worktreeDeletions: number | null;
  binary: boolean;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  refs: string[];
}

export interface GitRemote {
  name: string;
  url: string;
}

export interface GitBranch {
  name: string;
  current: boolean;
  upstream: string;
  hash: string;
}

export interface GitStash {
  ref: string;
  message: string;
}

export interface GitStats {
  files: number;
  additions: number;
  deletions: number;
}

export interface GitInfo {
  available: boolean;
  isRepo: boolean;
  error?: string;
  root?: string;
  branch: string;
  head: string;
  detached: boolean;
  upstream: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  changedCount: number;
  insertions: number;
  deletions: number;
  stats: GitStats;
  commits: GitCommit[];
  remotes: GitRemote[];
  branches: GitBranch[];
  tags: string[];
  stashes: GitStash[];
  fetchedAt: number;
}

export interface GitQuickInfo {
  available: boolean;
  isRepo: boolean;
  error?: string;
  root?: string;
  branch: string;
  head: string;
  detached: boolean;
  upstream: string;
  ahead: number;
  behind: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  changedCount: number;
  insertions: number;
  deletions: number;
  fetchedAt: number;
}

export interface GitFileDiff {
  path: string;
  staged: boolean;
  untracked: boolean;
  binary: boolean;
  truncated: boolean;
  diff: string;
}

export interface GitCommitDiff {
  hash: string;
  binary: boolean;
  truncated: boolean;
  diff: string;
}

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number;
  missing: boolean;
}

const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_DIFF_CHARS = 240_000;
const GIT_TIMEOUT_MS = 10_000;

// Untracked files are read-only and bounded: the Git modal refreshes every 5s,
// so huge untracked trees must never stall the main process.
const MAX_UNTRACKED_FILES = 250;
const MAX_UNTRACKED_FILE_BYTES = 2 * 1024 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 8 * 1024 * 1024;
const UNTRACKED_CHUNK_BYTES = 64 * 1024;
const BINARY_SNIFF_BYTES = 8000;
const GIT_CACHE_TTL_MS = 1000;
const UNTRACKED_STAT_CACHE_LIMIT = 512;

interface RepoRootResolution {
  root?: string;
  error?: string;
  missing?: boolean;
}

interface UntrackedCacheEntry {
  size: number;
  mtimeMs: number;
  bytesConsumed: number;
  stat: UntrackedStat;
}

const repoRootCache = new Map<string, { at: number; value: RepoRootResolution }>();
const repoRootInFlight = new Map<string, Promise<RepoRootResolution>>();
const gitInfoCache = new Map<string, { at: number; stateKey: string; value: GitInfo }>();
const gitInfoInFlight = new Map<string, Promise<GitInfo>>();
const gitQuickCache = new Map<string, { at: number; stateKey: string; value: GitQuickInfo }>();
const gitQuickInFlight = new Map<string, Promise<GitQuickInfo>>();
const untrackedStatCache = new Map<string, UntrackedCacheEntry>();

function runGit(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
          LC_ALL: "C",
        },
      },
      (error: any, stdout: string, stderr: string) => {
        if (error) {
          resolve({
            ok: false,
            stdout: stdout ?? "",
            stderr: stderr || String(error.message || error),
            code: typeof error.code === "number" ? error.code : -1,
            missing: error.code === "ENOENT",
          });
          return;
        }
        resolve({ ok: true, stdout: stdout ?? "", stderr: stderr ?? "", code: 0, missing: false });
      },
    );
  });
}

function emptyInfo(overrides: Partial<GitInfo>): GitInfo {
  return {
    available: true,
    isRepo: false,
    branch: "",
    head: "",
    detached: false,
    upstream: "",
    ahead: 0,
    behind: 0,
    files: [],
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    conflictedCount: 0,
    changedCount: 0,
    insertions: 0,
    deletions: 0,
    stats: { files: 0, additions: 0, deletions: 0 },
    commits: [],
    remotes: [],
    branches: [],
    tags: [],
    stashes: [],
    fetchedAt: Date.now(),
    ...overrides,
  };
}

function checkWorkspace(cwd: string): { dir: string; error?: string } {
  if (typeof cwd !== "string" || !cwd.trim()) return { dir: "", error: "No workspace folder selected" };
  const dir = path.resolve(cwd);
  if (!existsSync(dir)) return { dir, error: "Workspace folder does not exist" };
  try {
    if (!statSync(dir).isDirectory()) return { dir, error: "Workspace path is not a folder" };
  } catch {
    return { dir, error: "Workspace folder is not readable" };
  }
  return { dir };
}

async function resolveRepoRoot(cwd: string): Promise<RepoRootResolution> {
  const workspace = checkWorkspace(cwd);
  if (workspace.error) return { error: workspace.error };
  const key = workspace.dir;
  const cached = repoRootCache.get(key);
  if (cached && Date.now() - cached.at < GIT_CACHE_TTL_MS) return cached.value;
  const existing = repoRootInFlight.get(key);
  if (existing) return existing;
  const promise = (async (): Promise<RepoRootResolution> => {
    const top = await runGit(key, ["rev-parse", "--show-toplevel"]);
    if (!top.ok) {
      if (top.missing) return { error: "git is not installed", missing: true };
      return { error: "Not a git repository" };
    }
    const root = top.stdout.trim();
    if (!root) return { error: "Not a git repository" };
    return { root };
  })();
  const tracked = promise.then(
    (value) => {
      repoRootCache.set(key, { at: Date.now(), value });
      if (repoRootCache.size > 64) {
        const oldest = repoRootCache.keys().next().value;
        if (oldest !== undefined) repoRootCache.delete(oldest);
      }
      repoRootInFlight.delete(key);
      return value;
    },
    (error) => {
      repoRootInFlight.delete(key);
      throw error;
    },
  );
  repoRootInFlight.set(key, tracked);
  return tracked;
}

function resolveGitDir(root: string): string {
  const dotGit = path.join(root, ".git");
  try {
    const info = statSync(dotGit);
    if (info.isDirectory()) return dotGit;
    if (info.isFile()) {
      const text = readFileSync(dotGit, "utf8");
      const match = /^gitdir:\s*(.+)$/m.exec(text);
      if (match?.[1]) return path.resolve(root, match[1].trim());
    }
  } catch {}
  return dotGit;
}

// Cheap fingerprint of HEAD/index/ref state so commits, stages, checkouts and
// ref changes invalidate the short-lived snapshot cache immediately. Working
// tree content edits are covered by the bounded TTL.
function repoStateFingerprint(root: string): string {
  const gitDir = resolveGitDir(root);
  let commonDir = gitDir;
  try {
    const common = readFileSync(path.join(gitDir, "commondir"), "utf8").trim();
    if (common) commonDir = path.resolve(gitDir, common);
  } catch {}
  const parts: string[] = [];
  const addFile = (file: string) => {
    try {
      const info = statSync(file);
      parts.push(`${info.mtimeMs}:${info.size}`);
    } catch {
      parts.push("-");
    }
  };
  addFile(path.join(gitDir, "HEAD"));
  addFile(path.join(gitDir, "index"));
  addFile(path.join(gitDir, "packed-refs"));
  if (commonDir !== gitDir) addFile(path.join(commonDir, "packed-refs"));
  for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REBASE_HEAD", "REVERT_HEAD"]) addFile(path.join(gitDir, marker));
  try {
    const headText = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    parts.push(`head:${headText}`);
    const match = /^ref:\s*(.+)$/.exec(headText);
    if (match?.[1]) {
      const ref = match[1].trim();
      addFile(path.join(gitDir, ref));
      addFile(path.join(commonDir, ref));
      addFile(path.join(commonDir, "logs", ref));
    }
  } catch {
    parts.push("head:-");
  }
  return parts.join("|");
}

function quickFromInfo(info: GitInfo): GitQuickInfo {
  return {
    available: info.available,
    isRepo: info.isRepo,
    ...(info.error !== undefined ? { error: info.error } : {}),
    ...(info.root !== undefined ? { root: info.root } : {}),
    branch: info.branch,
    head: info.head,
    detached: info.detached,
    upstream: info.upstream,
    ahead: info.ahead,
    behind: info.behind,
    stagedCount: info.stagedCount,
    unstagedCount: info.unstagedCount,
    untrackedCount: info.untrackedCount,
    conflictedCount: info.conflictedCount,
    changedCount: info.changedCount,
    insertions: info.insertions,
    deletions: info.deletions,
    fetchedAt: info.fetchedAt,
  };
}

function parseNumstatZ(stdout: string): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const map = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const firstTab = token.indexOf("\t");
    const secondTab = token.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const rawAdd = token.slice(0, firstTab);
    const rawDel = token.slice(firstTab + 1, firstTab + 1 + (secondTab - firstTab - 1));
    const rest = token.slice(secondTab + 1);
    const binary = rawAdd === "-" || rawDel === "-";
    const additions = binary ? 0 : Number(rawAdd) || 0;
    const deletions = binary ? 0 : Number(rawDel) || 0;
    let target = rest;
    if (!rest) {
      const oldPath = tokens[++i] ?? "";
      const newPath = tokens[++i] ?? "";
      target = newPath || oldPath;
    }
    if (target) map.set(target, { additions, deletions, binary });
  }
  return map;
}

function parseStatusZ(stdout: string): GitFileChange[] {
  const files: GitFileChange[] = [];
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const record = tokens[i];
    if (!record || record.length < 4) continue;
    const index = record[0] || " ";
    const worktree = record[1] || " ";
    const filePath = record.slice(3);
    if (!filePath) continue;
    if (index === "!" && worktree === "!") continue;
    let origPath: string | undefined;
    if (index === "R" || index === "C" || worktree === "R" || worktree === "C") {
      origPath = tokens[++i] || undefined;
    }
    const xy = `${index}${worktree}`;
    const conflicted = xy.includes("U") || xy === "AA" || xy === "DD";
    const untracked = xy === "??";
    const staged = !untracked && index !== " " && index !== "?" && index !== "!";
    const unstaged = !untracked && worktree !== " " && worktree !== "?" && worktree !== "!";
    files.push({
      path: filePath,
      ...(origPath ? { origPath } : {}),
      index,
      worktree,
      staged,
      unstaged,
      untracked,
      conflicted,
      additions: null,
      deletions: null,
      stagedAdditions: null,
      stagedDeletions: null,
      worktreeAdditions: null,
      worktreeDeletions: null,
      binary: false,
    });
  }
  return files;
}

interface UntrackedStat {
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

function resolveRepoFilePath(root: string, relativePath: string): string | null {
  if (!relativePath || relativePath.includes("\0")) return null;
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized === ".git" || normalized.startsWith(".git/")) return null;
  const abs = path.resolve(root, relativePath);
  const relative = path.relative(root, abs);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return abs;
}

function readUntrackedStat(root: string, relativePath: string, budget: { files: number; bytes: number }): UntrackedStat | null {
  if (budget.files >= MAX_UNTRACKED_FILES || budget.bytes <= 0) return null;
  const abs = resolveRepoFilePath(root, relativePath);
  if (!abs) return null;
  budget.files += 1;
  let info;
  try {
    info = lstatSync(abs);
  } catch {
    return null;
  }
  if (info.isSymbolicLink()) {
    try {
      return { additions: readlinkSync(abs).length > 0 ? 1 : 0, deletions: 0, binary: false };
    } catch {
      return null;
    }
  }
  if (!info.isFile()) return null;
  const fullLimit = Math.min(info.size, MAX_UNTRACKED_FILE_BYTES);
  const cached = untrackedStatCache.get(abs);
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs && budget.bytes >= cached.bytesConsumed) {
    budget.bytes -= cached.bytesConsumed;
    return { additions: cached.stat.additions, deletions: cached.stat.deletions, binary: cached.stat.binary };
  }
  const limit = Math.min(fullLimit, budget.bytes);
  let fd = -1;
  try {
    fd = openSync(abs, "r");
    const buffer = Buffer.allocUnsafe(Math.max(1, Math.min(UNTRACKED_CHUNK_BYTES, limit || 1)));
    let totalRead = 0;
    let bytesConsumed = 0;
    let newlines = 0;
    let lastByte = -1;
    let binary = false;
    while (totalRead < limit) {
      const want = Math.min(buffer.length, limit - totalRead);
      const n = readSync(fd, buffer, 0, want, null);
      if (n <= 0) break;
      const sniffEnd = Math.min(n, Math.max(0, BINARY_SNIFF_BYTES - totalRead));
      let chunkNewlines = 0;
      let foundNul = false;
      for (let i = 0; i < sniffEnd; i++) {
        const byte = buffer[i];
        if (byte === 0) {
          foundNul = true;
          break;
        }
        if (byte === 10) chunkNewlines += 1;
      }
      if (foundNul) {
        binary = true;
      } else {
        for (let i = sniffEnd; i < n; i++) {
          if (buffer[i] === 10) chunkNewlines += 1;
        }
        newlines += chunkNewlines;
      }
      budget.bytes -= n;
      bytesConsumed += n;
      if (binary) break;
      lastByte = buffer[n - 1];
      totalRead += n;
    }
    const result: UntrackedStat = binary
      ? { additions: null, deletions: null, binary: true }
      : {
          additions: newlines + (info.size <= totalRead && totalRead > 0 && lastByte !== 10 ? 1 : 0),
          deletions: 0,
          binary: false,
        };
    // Only cache runs that saw the full per-file prefix; budget-truncated
    // results depend on remaining global budget and must not poison the cache.
    if (limit === fullLimit) {
      untrackedStatCache.delete(abs);
      untrackedStatCache.set(abs, { size: info.size, mtimeMs: info.mtimeMs, bytesConsumed, stat: result });
      if (untrackedStatCache.size > UNTRACKED_STAT_CACHE_LIMIT) {
        const oldest = untrackedStatCache.keys().next().value;
        if (oldest !== undefined) untrackedStatCache.delete(oldest);
      }
    }
    return result;
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

function parseCommits(stdout: string): GitCommit[] {
  const commits: GitCommit[] = [];
  for (const raw of stdout.split("\x1e")) {
    const record = raw.replace(/^\n+/, "");
    if (!record) continue;
    const parts = record.split("\x1f");
    if (parts.length < 2) continue;
    const [hash, shortHash, subject, author, date, refs] = parts;
    commits.push({
      hash: hash || shortHash || "",
      shortHash: shortHash || (hash ? hash.slice(0, 7) : ""),
      subject: subject || "(no subject)",
      author: author || "",
      date: date || "",
      refs: (refs || "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean),
    });
  }
  return commits;
}

function parseRemotes(stdout: string): GitRemote[] {
  const map = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\S+)\s+(.+?)\s+\((fetch|push)\)$/.exec(trimmed);
    if (!match) continue;
    const [, name, url, kind] = match;
    if (kind === "fetch" || !map.has(name)) map.set(name, url);
  }
  return Array.from(map.entries()).map(([name, url]) => ({ name, url }));
}

function parseBranches(stdout: string): GitBranch[] {
  const branches: GitBranch[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const [name, marker, upstream, hash] = line.split("\t");
    if (!name) continue;
    branches.push({
      name,
      current: marker === "*",
      upstream: upstream || "",
      hash: hash || "",
    });
  }
  return branches;
}

function parseStashes(stdout: string): GitStash[] {
  const stashes: GitStash[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const [ref, message] = line.split("\x1f");
    if (!ref) continue;
    stashes.push({ ref, message: message || "(no message)" });
  }
  return stashes;
}

function parseAheadBehind(stdout: string): { ahead: number; behind: number } {
  const [left, right] = stdout.trim().split(/\s+/).map((value) => Number(value) || 0);
  return { ahead: left || 0, behind: right || 0 };
}

async function collectGitInfo(root: string): Promise<GitInfo> {
  const [branchRes, headRes, upstreamRes, statusRes, stagedStatRes, worktreeStatRes, combinedStatRes, logRes, remotesRes, branchesRes, tagsRes, stashesRes] =
    await Promise.all([
      runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]),
      runGit(root, ["rev-parse", "--short", "HEAD"]),
      runGit(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
      runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
      runGit(root, ["diff", "--cached", "-M", "--numstat", "-z"]),
      runGit(root, ["diff", "-M", "--numstat", "-z"]),
      runGit(root, ["diff", "HEAD", "-M", "--numstat", "-z"]),
      runGit(root, ["log", "-n", "20", "--date=iso-strict", "--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%D%x1e"]),
      runGit(root, ["remote", "-v"]),
      runGit(root, ["for-each-ref", "--format=%(refname:short)%09%(HEAD)%09%(upstream:short)%09%(objectname:short)", "refs/heads"]),
      runGit(root, ["tag", "--list", "--sort=-creatordate"]),
      runGit(root, ["stash", "list", "--pretty=format:%gd%x1f%s"]),
    ]);

  const upstream = upstreamRes.ok ? upstreamRes.stdout.trim() : "";
  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const ab = await runGit(root, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
    if (ab.ok) {
      const parsed = parseAheadBehind(ab.stdout);
      ahead = parsed.ahead;
      behind = parsed.behind;
    }
  }

  const branch = branchRes.ok ? branchRes.stdout.trim() : "";
  const head = headRes.ok ? headRes.stdout.trim() : "";
  const detached = !branch && Boolean(head);
  const files = statusRes.ok ? parseStatusZ(statusRes.stdout) : [];
  const stagedStats = stagedStatRes.ok ? parseNumstatZ(stagedStatRes.stdout) : new Map();
  const worktreeStats = worktreeStatRes.ok ? parseNumstatZ(worktreeStatRes.stdout) : new Map();
  // Combined HEAD -> working tree numstat merges staged + unstaged changes
  // without double counting a line that was staged and then edited again.
  // It is unavailable on unborn branches; fall back to stage + worktree sums.
  const combinedStats = combinedStatRes.ok ? parseNumstatZ(combinedStatRes.stdout) : new Map();
  const untrackedBudget = { files: 0, bytes: MAX_UNTRACKED_TOTAL_BYTES };

  for (const file of files) {
    if (file.untracked) {
      const stat = readUntrackedStat(root, file.path, untrackedBudget);
      if (!stat) continue;
      file.binary = stat.binary;
      file.additions = stat.additions;
      file.deletions = stat.deletions;
      continue;
    }
    const staged = stagedStats.get(file.path);
    const worktree = worktreeStats.get(file.path);
    const combined = combinedStats.get(file.path);
    if (!staged && !worktree && !combined) continue;
    const binary = Boolean(staged?.binary || worktree?.binary || combined?.binary);
    const stagedAdds = staged ? staged.additions : 0;
    const stagedDels = staged ? staged.deletions : 0;
    const worktreeAdds = worktree ? worktree.additions : 0;
    const worktreeDels = worktree ? worktree.deletions : 0;
    const adds = combined ? combined.additions : stagedAdds + worktreeAdds;
    const dels = combined ? combined.deletions : stagedDels + worktreeDels;
    file.binary = binary;
    file.additions = binary ? null : adds;
    file.deletions = binary ? null : dels;
    file.stagedAdditions = staged ? (staged.binary ? null : staged.additions) : null;
    file.stagedDeletions = staged ? (staged.binary ? null : staged.deletions) : null;
    file.worktreeAdditions = worktree ? (worktree.binary ? null : worktree.additions) : null;
    file.worktreeDeletions = worktree ? (worktree.binary ? null : worktree.deletions) : null;
  }

  let insertions = 0;
  let deletions = 0;
  for (const file of files) {
    if (file.binary) continue;
    if (file.additions != null) insertions += file.additions;
    if (file.deletions != null) deletions += file.deletions;
  }

  const filesSorted = [...files].sort((a, b) => {
    const bucket = (file: GitFileChange) => (file.conflicted ? 0 : file.staged ? 1 : file.unstaged ? 2 : 3);
    const diff = bucket(a) - bucket(b);
    return diff !== 0 ? diff : a.path.localeCompare(b.path);
  });

  return {
    available: true,
    isRepo: true,
    root,
    branch: detached ? "HEAD" : branch || "HEAD",
    head,
    detached,
    upstream,
    ahead,
    behind,
    files: filesSorted,
    stagedCount: filesSorted.filter((file) => file.staged).length,
    unstagedCount: filesSorted.filter((file) => file.unstaged).length,
    untrackedCount: filesSorted.filter((file) => file.untracked).length,
    conflictedCount: filesSorted.filter((file) => file.conflicted).length,
    changedCount: filesSorted.length,
    insertions,
    deletions,
    stats: { files: filesSorted.length, additions: insertions, deletions },
    commits: logRes.ok ? parseCommits(logRes.stdout) : [],
    remotes: remotesRes.ok ? parseRemotes(remotesRes.stdout) : [],
    branches: branchesRes.ok ? parseBranches(branchesRes.stdout) : [],
    tags: tagsRes.ok ? tagsRes.stdout.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 40) : [],
    stashes: stashesRes.ok ? parseStashes(stashesRes.stdout) : [],
    fetchedAt: Date.now(),
  };
}

export async function getGitInfo(cwd: string): Promise<GitInfo> {
  const resolved = await resolveRepoRoot(cwd);
  if (!resolved.root) {
    return emptyInfo({
      available: !resolved.missing,
      error: resolved.error || "Not a git repository",
      fetchedAt: Date.now(),
    });
  }
  const root = resolved.root;
  const stateKey = repoStateFingerprint(root);
  const cached = gitInfoCache.get(root);
  if (cached && cached.stateKey === stateKey && Date.now() - cached.at < GIT_CACHE_TTL_MS) return cached.value;
  const flightKey = `${root}\0${stateKey}`;
  const existing = gitInfoInFlight.get(flightKey);
  if (existing) return existing;
  const tracked = collectGitInfo(root).then(
    (value) => {
      gitInfoCache.set(root, { at: Date.now(), stateKey, value });
      if (gitInfoCache.size > 64) {
        const oldest = gitInfoCache.keys().next().value;
        if (oldest !== undefined) gitInfoCache.delete(oldest);
      }
      gitInfoInFlight.delete(flightKey);
      return value;
    },
    (error) => {
      gitInfoInFlight.delete(flightKey);
      throw error;
    },
  );
  gitInfoInFlight.set(flightKey, tracked);
  return tracked;
}

/**
 * Lightweight repo snapshot for the background refresh after tool calls:
 * branch/head/status only (no log, remotes, branches, tags, stashes or
 * numstat). The full inspector runs when the Git modal is opened.
 */
async function collectGitQuick(root: string): Promise<GitQuickInfo> {
  const [branchRes, headRes, upstreamRes, statusRes, combinedStatRes] = await Promise.all([
    runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]),
    runGit(root, ["rev-parse", "--short", "HEAD"]),
    runGit(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
    runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    runGit(root, ["diff", "HEAD", "-M", "--numstat", "-z"]),
  ]);
  const upstream = upstreamRes.ok ? upstreamRes.stdout.trim() : "";
  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const ab = await runGit(root, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
    if (ab.ok) {
      const parsed = parseAheadBehind(ab.stdout);
      ahead = parsed.ahead;
      behind = parsed.behind;
    }
  }
  const branch = branchRes.ok ? branchRes.stdout.trim() : "";
  const head = headRes.ok ? headRes.stdout.trim() : "";
  const detached = !branch && Boolean(head);
  const files = statusRes.ok ? parseStatusZ(statusRes.stdout) : [];
  const combinedStats = combinedStatRes.ok ? parseNumstatZ(combinedStatRes.stdout) : new Map();
  let stagedStats = new Map();
  let worktreeStats = new Map();
  if (!combinedStatRes.ok && files.length > 0) {
    const [stagedRes, worktreeRes] = await Promise.all([
      runGit(root, ["diff", "--cached", "-M", "--numstat", "-z"]),
      runGit(root, ["diff", "-M", "--numstat", "-z"]),
    ]);
    stagedStats = stagedRes.ok ? parseNumstatZ(stagedRes.stdout) : new Map();
    worktreeStats = worktreeRes.ok ? parseNumstatZ(worktreeRes.stdout) : new Map();
  }
  const untrackedBudget = { files: 0, bytes: MAX_UNTRACKED_TOTAL_BYTES };
  let insertions = 0;
  let deletions = 0;
  for (const file of files) {
    if (file.untracked) {
      const stat = readUntrackedStat(root, file.path, untrackedBudget);
      if (!stat || stat.binary) continue;
      insertions += stat.additions;
      deletions += stat.deletions;
      continue;
    }
    const combined = combinedStats.get(file.path);
    if (combined) {
      if (combined.binary) continue;
      insertions += combined.additions;
      deletions += combined.deletions;
      continue;
    }
    const staged = stagedStats.get(file.path);
    const worktree = worktreeStats.get(file.path);
    if (!staged && !worktree) continue;
    if (staged?.binary || worktree?.binary) continue;
    insertions += (staged?.additions ?? 0) + (worktree?.additions ?? 0);
    deletions += (staged?.deletions ?? 0) + (worktree?.deletions ?? 0);
  }
  return {
    available: true,
    isRepo: true,
    root,
    branch: detached ? "HEAD" : branch || "HEAD",
    head,
    detached,
    upstream,
    ahead,
    behind,
    stagedCount: files.filter((file) => file.staged).length,
    unstagedCount: files.filter((file) => file.unstaged).length,
    untrackedCount: files.filter((file) => file.untracked).length,
    conflictedCount: files.filter((file) => file.conflicted).length,
    changedCount: files.length,
    insertions,
    deletions,
    fetchedAt: Date.now(),
  };
}

export async function getGitQuick(cwd: string): Promise<GitQuickInfo> {
  const resolved = await resolveRepoRoot(cwd);
  if (!resolved.root) {
    return {
      available: !resolved.missing,
      isRepo: false,
      error: resolved.error || "Not a git repository",
      branch: "",
      head: "",
      detached: false,
      upstream: "",
      ahead: 0,
      behind: 0,
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      conflictedCount: 0,
      changedCount: 0,
      insertions: 0,
      deletions: 0,
      fetchedAt: Date.now(),
    };
  }
  const root = resolved.root;
  const stateKey = repoStateFingerprint(root);
  const cachedInfo = gitInfoCache.get(root);
  if (cachedInfo && cachedInfo.stateKey === stateKey && Date.now() - cachedInfo.at < GIT_CACHE_TTL_MS) {
    return quickFromInfo(cachedInfo.value);
  }
  const cachedQuick = gitQuickCache.get(root);
  if (cachedQuick && cachedQuick.stateKey === stateKey && Date.now() - cachedQuick.at < GIT_CACHE_TTL_MS) return cachedQuick.value;
  const flightKey = `${root}\0${stateKey}`;
  const infoFlight = gitInfoInFlight.get(flightKey);
  if (infoFlight) return infoFlight.then((info) => quickFromInfo(info));
  const existing = gitQuickInFlight.get(flightKey);
  if (existing) return existing;
  const tracked = collectGitQuick(root).then(
    (value) => {
      gitQuickCache.set(root, { at: Date.now(), stateKey, value });
      if (gitQuickCache.size > 64) {
        const oldest = gitQuickCache.keys().next().value;
        if (oldest !== undefined) gitQuickCache.delete(oldest);
      }
      gitQuickInFlight.delete(flightKey);
      return value;
    },
    (error) => {
      gitQuickInFlight.delete(flightKey);
      throw error;
    },
  );
  gitQuickInFlight.set(flightKey, tracked);
  return tracked;
}

function capDiff(diff: string): { diff: string; truncated: boolean } {
  if (diff.length <= MAX_DIFF_CHARS) return { diff, truncated: false };
  return { diff: `${diff.slice(0, MAX_DIFF_CHARS)}\n… diff truncated …\n`, truncated: true };
}

function isBinaryDiff(diff: string): boolean {
  return /^Binary files .* differ$/m.test(diff) || /^GIT binary patch$/m.test(diff);
}

function resolveInsideRoot(root: string, filePath: string): string {
  if (typeof filePath !== "string" || !filePath.trim()) throw new Error("Invalid file path");
  const abs = path.resolve(root, filePath);
  const relative = path.relative(root, abs);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("File path escapes the repository");
  }
  return relative.split(path.sep).join("/");
}

export async function getGitFileDiff(
  cwd: string,
  filePath: string,
  options: { staged?: boolean; untracked?: boolean; origPath?: string } = {},
): Promise<GitFileDiff> {
  const resolved = await resolveRepoRoot(cwd);
  if (!resolved.root) throw new Error(resolved.error || "Not a git repository");
  const root = resolved.root;
  const relative = resolveInsideRoot(root, filePath);
  const staged = Boolean(options.staged);
  const untracked = Boolean(options.untracked);
  let diff = "";
  if (untracked) {
    const res = await runGit(root, ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", relative]);
    diff = res.stdout;
  } else {
    const args = ["--no-pager", "diff", "--no-color", "--no-ext-diff", "-M"];
    if (staged) args.push("--cached");
    args.push("--", relative);
    if (options.origPath && options.origPath !== filePath) {
      const origRelative = resolveInsideRoot(root, options.origPath);
      if (origRelative !== relative) args.push(origRelative);
    }
    const res = await runGit(root, args);
    if (!res.ok && res.missing) throw new Error("git is not installed");
    diff = res.stdout;
  }
  const capped = capDiff(diff);
  return {
    path: relative,
    staged,
    untracked,
    binary: isBinaryDiff(capped.diff),
    truncated: capped.truncated,
    diff: capped.diff,
  };
}

export async function getGitCommit(cwd: string, hash: string): Promise<GitCommitDiff> {
  if (typeof hash !== "string" || !/^[0-9a-f]{7,40}$/i.test(hash)) throw new Error("Invalid commit hash");
  const resolved = await resolveRepoRoot(cwd);
  if (!resolved.root) throw new Error(resolved.error || "Not a git repository");
  const res = await runGit(resolved.root, [
    "--no-pager",
    "show",
    "--no-color",
    "--no-ext-diff",
    "--stat",
    "--patch",
    "--format=fuller",
    hash,
  ]);
  if (!res.ok) throw new Error(res.stderr.trim() || "Failed to read commit");
  const capped = capDiff(res.stdout);
  return {
    hash,
    binary: isBinaryDiff(capped.diff),
    truncated: capped.truncated,
    diff: capped.diff,
  };
}
