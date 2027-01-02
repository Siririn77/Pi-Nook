/**
 * File checkpoints (Rewind) — shadow Git snapshots that never touch the user's
 * real index or working tree while capturing.
 *
 * Capture: an alternate GIT_INDEX_FILE is seeded from HEAD (or empty for a
 * repo without commits), `git add -A` stages the whole non-ignored working
 * tree into that shadow index, `git write-tree` + `git commit-tree` create a
 * commit and a hidden ref `refs/pi-nook/checkpoints/<session>/<seq>`. Ignored
 * files are never staged or removed. Metadata lives in a sidecar JSON file
 * under $XDG_CONFIG_HOME/pi-nook/checkpoints/ (0600, atomic writes).
 *
 * Restore: captures a mandatory safety snapshot first, deletes non-ignored
 * files that did not exist in the checkpoint, materializes the checkpoint tree
 * through another shadow index + checkout-index, then resets the real index to
 * HEAD so changes show as ordinary unstaged/untracked changes.
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { piNookConfigDir } from "./pi-binary.ts";
import { isPlainRecord, readJsonStore, withFileLockAsync, writeTextAtomic } from "./safe-json-store.ts";

export interface CheckpointFileStat {
  path: string;
  status: string;
  additions: number | null;
  deletions: number | null;
}

export interface CheckpointInfo {
  id: string;
  sessionId: string;
  sessionFile?: string;
  toolName?: string;
  toolCallId?: string;
  entryId?: string;
  label: string;
  cwd: string;
  repoRoot: string;
  createdAt: number;
  tree: string;
  commit: string;
  parentCommit: string | null;
  ref: string;
  files: CheckpointFileStat[];
  additions: number;
  deletions: number;
  fileCount: number;
  deduped?: boolean;
  restoredFromId?: string;
  restoredFromLabel?: string;
  restoredFiles?: string[];
}

export interface CreateCheckpointInput {
  cwd: string;
  sessionId?: string;
  sessionFile?: string;
  toolName?: string;
  toolCallId?: string;
  entryId?: string;
  label?: string;
  /** Internal: skip the short-window dedupe (used for safety snapshots). */
  dedupe?: boolean;
  restoredFromId?: string;
  restoredFromLabel?: string;
  restoredFiles?: string[];
}

export interface CheckpointDiff {
  checkpointId: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
  files: CheckpointFileStat[];
}

export interface CheckpointPairDiff {
  fromId: string;
  toId: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
}

export interface RestoreCheckpointResult {
  restored: CheckpointInfo;
  safety: CheckpointInfo;
  restoredFiles: string[];
  deletedFiles: string[];
  mode?: "full" | "files";
  files?: string[];
}

export interface CheckpointServiceOptions {
  checkpointsDir?: string;
  onChange?: () => void;
  log?: (message: string) => void;
  maxCheckpointsPerRepo?: number;
}

interface SidecarState {
  version: 1;
  repoRoot: string;
  checkpoints: CheckpointInfo[];
}

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number;
  missing: boolean;
}

const GIT_TIMEOUT_MS = 15_000;
const MAX_DIFF_CHARS = 240_000;
const MAX_DIFF_UNTRACKED_FILES = 40;
const DEFAULT_MAX_CHECKPOINTS = 80;
export const CHECKPOINTS_MAX_SIDECAR_BYTES = 4 * 1024 * 1024;
const DEDUPE_WINDOW_MS = 10_000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_CACHED_SIDECARS = 64;
const MAX_CACHED_SIDECAR_BYTES = 32 * 1024 * 1024;

interface CachedSidecar {
  file: string;
  stamp: string;
  repoRoot: string;
  checkpoints: CheckpointInfo[];
  bytes: number;
  byId: Map<string, CheckpointInfo>;
  byToolCallId: Map<string, CheckpointInfo[]>;
  bySessionId: Map<string, CheckpointInfo[]>;
  bySessionFile: Map<string, CheckpointInfo[]>;
}

/** Lightweight metadata for every known sidecar file; never bounded. */
interface SidecarFileMeta {
  stamp: string;
  bytes: number;
}

function cachedSidecarStamp(file: string): { stamp: string; bytes: number } | null {
  try {
    const stat = statSync(file, { bigint: true });
    return {
      stamp: `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`,
      bytes: Number(stat.size) || 0,
    };
  } catch {
    return null;
  }
}

function cloneCheckpointRaw(checkpoint: CheckpointInfo): CheckpointInfo {
  const copy: CheckpointInfo = { ...checkpoint };
  if (Array.isArray(checkpoint.files)) copy.files = checkpoint.files.map((file) => ({ ...file }));
  if (Array.isArray(checkpoint.restoredFiles)) copy.restoredFiles = [...checkpoint.restoredFiles];
  return copy;
}

function cloneCheckpointForList(checkpoint: CheckpointInfo): CheckpointInfo {
  const copy = cloneCheckpointRaw(checkpoint);
  if (!Array.isArray(copy.files)) copy.files = [];
  return copy;
}

function buildCachedSidecar(file: string, raw: Record<string, unknown>, stamp: string, bytes: number): CachedSidecar {
  const repoRoot = typeof raw.repoRoot === "string" ? raw.repoRoot : "";
  const checkpoints = (Array.isArray(raw.checkpoints) ? raw.checkpoints : []).filter(
    (item: any) => item && typeof item.id === "string",
  ) as CheckpointInfo[];
  const byId = new Map<string, CheckpointInfo>();
  const byToolCallId = new Map<string, CheckpointInfo[]>();
  const bySessionId = new Map<string, CheckpointInfo[]>();
  const bySessionFile = new Map<string, CheckpointInfo[]>();
  const pushGrouped = (map: Map<string, CheckpointInfo[]>, key: string, checkpoint: CheckpointInfo): void => {
    const list = map.get(key);
    if (list) list.push(checkpoint);
    else map.set(key, [checkpoint]);
  };
  for (const checkpoint of checkpoints) {
    if (!byId.has(checkpoint.id)) byId.set(checkpoint.id, checkpoint);
    if (checkpoint.toolCallId) pushGrouped(byToolCallId, String(checkpoint.toolCallId), checkpoint);
    if (checkpoint.sessionId) pushGrouped(bySessionId, String(checkpoint.sessionId), checkpoint);
    if (checkpoint.sessionFile) {
      let key = String(checkpoint.sessionFile);
      try {
        key = path.resolve(key);
      } catch {}
      pushGrouped(bySessionFile, key, checkpoint);
    }
  }
  return { file, stamp, repoRoot, checkpoints, bytes, byId, byToolCallId, bySessionId, bySessionFile };
}

function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
    GIT_AUTHOR_NAME: "Pi Nook",
    GIT_AUTHOR_EMAIL: "pi-nook@localhost",
    GIT_COMMITTER_NAME: "Pi Nook",
    GIT_COMMITTER_EMAIL: "pi-nook@localhost",
    ...extra,
  };
}

export function runGitCheckpoint(cwd: string, args: string[], options: { env?: Record<string, string>; timeoutMs?: number; maxBuffer?: number } = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd,
        env: gitEnv(options.env),
        timeout: Math.max(1000, options.timeoutMs ?? GIT_TIMEOUT_MS),
        maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
        encoding: "utf8",
      },
      (error: any, stdout, stderr) => {
        const code = typeof error?.code === "number" ? error.code : error ? 1 : 0;
        resolve({
          ok: !error || code === 1 && false,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? (error ? error.message : "")),
          code,
          missing: error?.code === "ENOENT",
        });
      },
    );
  });
}

async function gitOk(cwd: string, args: string[], options: { env?: Record<string, string>; timeoutMs?: number } = {}): Promise<GitResult> {
  return await runGitCheckpoint(cwd, args, options);
}

export async function resolveGitRepoRoot(cwd: string): Promise<{ ok: true; root: string } | { ok: false; error: string }> {
  const dir = path.resolve(String(cwd || ""));
  if (!dir || !existsSync(dir)) return { ok: false, error: `Workspace does not exist: ${cwd}` };
  try {
    if (!lstatSync(dir).isDirectory()) return { ok: false, error: `Workspace is not a directory: ${cwd}` };
  } catch {
    return { ok: false, error: `Cannot read workspace: ${cwd}` };
  }
  const res = await runGitCheckpoint(dir, ["rev-parse", "--show-toplevel"]);
  if (res.missing) return { ok: false, error: "git is not installed or not on PATH" };
  if (!res.ok) return { ok: false, error: res.stderr.trim() || "Not a git repository" };
  const root = path.resolve(res.stdout.trim());
  if (!root || !existsSync(root)) return { ok: false, error: "Not a git repository" };
  return { ok: true, root };
}

function sanitizeSessionId(raw: unknown): string {
  const value = String(raw ?? "").trim() || "session";
  const cleaned = value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^[.-]+/, "").slice(0, 64);
  return cleaned || "session";
}

function repoKey(repoRoot: string): string {
  return crypto.createHash("sha1").update(repoRoot).digest("hex").slice(0, 16);
}

function assertRealPathInsideRoot(root: string, absolute: string, relative: string): void {
  try {
    const realRoot = realpathSync(root);
    const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    let probe = absolute;
    const tail: string[] = [];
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

function resolveInsideRoot(root: string, relative: string): string {
  const clean = String(relative || "").replace(/\\/g, "/");
  if (!clean || clean.startsWith("/") || clean.split("/").some((part) => part === "..")) {
    throw new Error(`Unsafe path: ${relative}`);
  }
  const absolute = path.resolve(root, clean);
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (absolute !== root && !absolute.startsWith(rootWithSep)) throw new Error(`Path escapes repository: ${relative}`);
  assertRealPathInsideRoot(root, absolute, relative);
  return absolute;
}

function parseNumstatZ(raw: string): Map<string, { additions: number | null; deletions: number | null }> {
  const map = new Map<string, { additions: number | null; deletions: number | null }>();
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const parts = token.split("\t");
    if (parts.length < 3) continue;
    const adds = parts[0] === "-" ? null : Number(parts[0]);
    const dels = parts[1] === "-" ? null : Number(parts[1]);
    const filePath = parts[2];
    if (filePath) map.set(filePath, { additions: Number.isFinite(adds as number) ? adds : null, deletions: Number.isFinite(dels as number) ? dels : null });
  }
  return map;
}

function parseNameStatusZ(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  const tokens = raw.split("\0").filter((token) => token.length > 0);
  for (let i = 0; i < tokens.length; i++) {
    const statusToken = tokens[i];
    if (statusToken.length > 2 && /^[A-Z]\d*$/.test(statusToken.slice(0, 2)) && statusToken[1] && /\d/.test(statusToken[1])) {
      // Combined format safety; normal tokens look like "M", "A", "D", "R100".
    }
    const status = (statusToken.match(/^[A-Z]/) || ["M"])[0];
    const filePath = tokens[i + 1];
    if (!filePath) break;
    map.set(filePath, status);
    if (status === "R" || status === "C" || /^[RC]\d+$/.test(statusToken)) {
      i += 1; // skip old path
    }
    i += 1;
  }
  return map;
}

async function diffTreeFiles(repoRoot: string, baseCommit: string | null, commit: string): Promise<CheckpointFileStat[]> {
  const range = baseCommit ? [baseCommit, commit] : ["--root", commit];
  const [numstat, nameStatus] = await Promise.all([
    runGitCheckpoint(repoRoot, ["diff-tree", "--no-commit-id", "-r", "--numstat", "-z", ...range]),
    runGitCheckpoint(repoRoot, ["diff-tree", "--no-commit-id", "-r", "--name-status", "-z", ...range]),
  ]);
  if (!numstat.ok) return [];
  const stats = parseNumstatZ(numstat.stdout);
  const statuses = nameStatus.ok ? parseNameStatusZ(nameStatus.stdout) : new Map<string, string>();
  const files: CheckpointFileStat[] = [];
  for (const [filePath, stat] of stats) {
    files.push({
      path: filePath,
      status: statuses.get(filePath) || "M",
      additions: stat.additions,
      deletions: stat.deletions,
    });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files.slice(0, 500);
}

function buildLabel(input: CreateCheckpointInput): string {
  if (input.label && input.label.trim()) return input.label.trim().slice(0, 160);
  const tool = (input.toolName || "").trim();
  if (tool) return `Before ${tool}`;
  return "Checkpoint";
}

function summarizeFileList(files: CheckpointFileStat[]): string {
  return files.slice(0, 30).map((file) => `${file.status} ${file.path}`).join("\n");
}

export class CheckpointService {
  private dir: string;
  private readonly onChange?: () => void;
  private readonly log?: (message: string) => void;
  private readonly maxPerRepo: number;
  private readonly locks = new Map<string, Promise<unknown>>();
  /** Complete metadata index over all sidecar files; payloads load on demand. */
  private readonly sidecarIndex = new Map<string, SidecarFileMeta>();
  /** Bounded LRU of parsed sidecar payloads (heavy file lists). */
  private readonly sidecarCache = new Map<string, CachedSidecar>();
  private sidecarCacheBytes = 0;
  private revision = 0;

  constructor(options: CheckpointServiceOptions = {}) {
    this.dir = options.checkpointsDir || path.join(piNookConfigDir(), "checkpoints");
    this.onChange = options.onChange;
    this.log = options.log;
    this.maxPerRepo = Math.max(5, Math.min(500, Number(options.maxCheckpointsPerRepo) || DEFAULT_MAX_CHECKPOINTS));
  }

  get checkpointsDir(): string {
    return this.dir;
  }

  setBaseDir(dir: string): void {
    if (!dir || typeof dir !== "string") return;
    this.dir = path.resolve(dir);
    this.sidecarIndex.clear();
    this.sidecarCache.clear();
    this.sidecarCacheBytes = 0;
    this.revision += 1;
    try {
      mkdirSync(this.dir, { recursive: true });
    } catch {
      // Best effort: the directory is also created on write.
    }
  }

  /** Monotonic revision of the cached sidecar index (bumped on mutations/external reloads). */
  getRevision(): number {
    return this.revision;
  }

  private dropCachedSidecar(file: string): boolean {
    const existing = this.sidecarCache.get(file);
    if (!existing) return false;
    this.sidecarCache.delete(file);
    this.sidecarCacheBytes = Math.max(0, this.sidecarCacheBytes - existing.bytes);
    return true;
  }

  private storeCachedSidecar(entry: CachedSidecar): void {
    const existing = this.sidecarCache.get(entry.file);
    if (existing) {
      this.sidecarCache.delete(entry.file);
      this.sidecarCacheBytes = Math.max(0, this.sidecarCacheBytes - existing.bytes);
    }
    this.sidecarCache.set(entry.file, entry);
    this.sidecarCacheBytes += entry.bytes;
    while (
      this.sidecarCache.size > 1 &&
      (this.sidecarCache.size > MAX_CACHED_SIDECARS || this.sidecarCacheBytes > MAX_CACHED_SIDECAR_BYTES)
    ) {
      const oldest = this.sidecarCache.keys().next().value as string | undefined;
      if (oldest === undefined || oldest === entry.file) break;
      const removed = this.sidecarCache.get(oldest);
      this.sidecarCache.delete(oldest);
      this.sidecarCacheBytes = Math.max(0, this.sidecarCacheBytes - (removed?.bytes ?? 0));
    }
  }

  private invalidateSidecarFile(file: string): void {
    this.dropCachedSidecar(file);
    const stat = cachedSidecarStamp(file);
    if (stat) this.sidecarIndex.set(file, { stamp: stat.stamp, bytes: stat.bytes });
    else this.sidecarIndex.delete(file);
    this.revision += 1;
  }

  private loadCachedSidecar(file: string): CachedSidecar | null {
    const stat = cachedSidecarStamp(file);
    if (!stat) {
      const changed = this.sidecarIndex.delete(file) || this.dropCachedSidecar(file);
      if (changed) this.revision += 1;
      return null;
    }
    const cached = this.sidecarCache.get(file);
    if (cached && cached.stamp === stat.stamp) {
      const meta = this.sidecarIndex.get(file);
      if (!meta || meta.stamp !== stat.stamp) {
        this.sidecarIndex.set(file, { stamp: stat.stamp, bytes: stat.bytes });
      }
      this.storeCachedSidecar(cached);
      return cached;
    }
    const priorMeta = this.sidecarIndex.get(file);
    const result = readJsonStore(file, {
      maxBytes: CHECKPOINTS_MAX_SIDECAR_BYTES,
      validate: (raw) => isPlainRecord(raw) && Array.isArray(raw.checkpoints),
    });
    if (result.status === "missing") {
      const changed = this.sidecarIndex.delete(file) || this.dropCachedSidecar(file);
      if (changed) this.revision += 1;
      return null;
    }
    if (result.status !== "ok" || !isPlainRecord(result.raw)) {
      this.log?.(`checkpoint sidecar unreadable: ${result.status === "ok" ? "invalid" : result.error}`);
      // Corrupt/unsafe stores are treated as absent; invalidate any stale
      // payload and known metadata once so retries do not churn revision.
      const hadIndex = this.sidecarIndex.delete(file);
      const hadCache = this.dropCachedSidecar(file);
      const changed = hadIndex || hadCache || !priorMeta || priorMeta.stamp !== stat.stamp;
      if (changed) this.revision += 1;
      return null;
    }
    const entry = buildCachedSidecar(file, result.raw, stat.stamp, stat.bytes);
    this.sidecarIndex.set(file, { stamp: stat.stamp, bytes: stat.bytes });
    this.storeCachedSidecar(entry);
    // Reparsing a known, unchanged sidecar after LRU eviction is not a change;
    // only new or modified files advance the revision.
    if (!priorMeta || priorMeta.stamp !== stat.stamp) this.revision += 1;
    return entry;
  }

  private refreshSidecarIndex(): void {
    if (!existsSync(this.dir)) {
      if (this.sidecarIndex.size > 0 || this.sidecarCache.size > 0) {
        this.sidecarIndex.clear();
        this.sidecarCache.clear();
        this.sidecarCacheBytes = 0;
        this.revision += 1;
      }
      return;
    }
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    const present = new Set<string>();
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(this.dir, name);
      present.add(file);
      const stat = cachedSidecarStamp(file);
      if (!stat) {
        const changed = this.sidecarIndex.delete(file) || this.dropCachedSidecar(file);
        if (changed) this.revision += 1;
        continue;
      }
      const meta = this.sidecarIndex.get(file);
      if (meta && meta.stamp === stat.stamp) {
        // Keep hot parsed entries warm without reading or parsing the file.
        const cached = this.sidecarCache.get(file);
        if (cached && cached.stamp === stat.stamp) this.storeCachedSidecar(cached);
        continue;
      }
      // New or externally modified sidecar: record lightweight metadata now
      // and let payload parsing happen on demand with the bounded LRU.
      this.sidecarIndex.set(file, { stamp: stat.stamp, bytes: stat.bytes });
      this.dropCachedSidecar(file);
      this.revision += 1;
    }
    for (const file of [...this.sidecarIndex.keys()]) {
      if (!present.has(file)) {
        this.sidecarIndex.delete(file);
        this.dropCachedSidecar(file);
        this.revision += 1;
      }
    }
    for (const file of [...this.sidecarCache.keys()]) {
      if (!present.has(file)) this.dropCachedSidecar(file);
    }
  }

  /**
   * Visit every sidecar file known to the directory, loading parsed payloads
   * on demand from the bounded LRU (or disk on cache miss). Returning `false`
   * from the visitor stops the scan early.
   */
  private forEachSidecar(visit: (entry: CachedSidecar) => boolean | void): void {
    this.refreshSidecarIndex();
    for (const file of [...this.sidecarIndex.keys()]) {
      const entry = this.loadCachedSidecar(file);
      if (!entry) continue;
      if (visit(entry) === false) return;
    }
  }

  private sidecarPath(repoRoot: string): string {
    return path.join(this.dir, `${repoKey(repoRoot)}.json`);
  }

  private readSidecar(repoRoot: string): SidecarState {
    return this.readSidecarDetailed(repoRoot).state;
  }

  private readSidecarDetailed(repoRoot: string): { state: SidecarState; readable: boolean } {
    const file = this.sidecarPath(repoRoot);
    const entry = this.loadCachedSidecar(file);
    if (!entry) return { state: { version: 1, repoRoot, checkpoints: [] }, readable: false };
    return {
      state: {
        version: 1,
        repoRoot,
        checkpoints: entry.checkpoints.map(cloneCheckpointRaw),
      },
      readable: true,
    };
  }

  private writeSidecar(repoRoot: string, state: SidecarState, options: { protectIds?: Set<string> } = {}): string[] {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = this.sidecarPath(repoRoot);
    const droppedRefs: string[] = [];
    const protectedIds = new Set<string>(options.protectIds ? [...options.protectIds] : []);
    const bytes = () => Buffer.byteLength(JSON.stringify(state), "utf8") + 1; // + trailing newline written below
    let guard = 0;
    while (bytes() > CHECKPOINTS_MAX_SIDECAR_BYTES && guard < 10_000) {
      guard += 1;
      // Trim diff metadata deterministically (halve the largest file lists first)
      // before dropping whole checkpoints.
      let maxFiles = 0;
      for (const item of state.checkpoints) {
        maxFiles = Math.max(maxFiles, Array.isArray(item.files) ? item.files.length : 0);
      }
      if (maxFiles > 0) {
        const limit = Math.floor(maxFiles / 2);
        for (const item of state.checkpoints) {
          if (Array.isArray(item.files) && item.files.length > limit) item.files = item.files.slice(0, limit);
        }
        continue;
      }
      let maxRestored = 0;
      for (const item of state.checkpoints) {
        maxRestored = Math.max(maxRestored, Array.isArray(item.restoredFiles) ? item.restoredFiles.length : 0);
      }
      if (maxRestored > 0) {
        const limit = Math.floor(maxRestored / 2);
        for (const item of state.checkpoints) {
          if (Array.isArray(item.restoredFiles) && item.restoredFiles.length > limit) {
            item.restoredFiles = item.restoredFiles.slice(0, limit);
          }
        }
        continue;
      }
      const sorted = [...state.checkpoints].sort(
        (a, b) => a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id)),
      );
      const victim = sorted.find((item) => !protectedIds.has(item.id));
      if (!victim) break;
      if (victim.ref) droppedRefs.push(victim.ref);
      state.checkpoints = state.checkpoints.filter((item) => item.id !== victim.id);
    }
    const body = JSON.stringify(state);
    if (Buffer.byteLength(`${body}\n`, "utf8") > CHECKPOINTS_MAX_SIDECAR_BYTES) {
      throw new Error(`Checkpoint sidecar exceeds size cap (${CHECKPOINTS_MAX_SIDECAR_BYTES} bytes)`);
    }
    writeTextAtomic(file, `${body}\n`, { mode: 0o600, dirMode: 0o700, chmodDir: true });
    this.invalidateSidecarFile(file);
    return droppedRefs;
  }

  private notify(): void {
    try {
      this.onChange?.();
    } catch {}
  }

  private withRepoLock<T>(repoRoot: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(repoRoot) || Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.catch(() => undefined);
    this.locks.set(repoRoot, tail);
    void tail.finally(() => {
      if (this.locks.get(repoRoot) === tail) this.locks.delete(repoRoot);
    });
    return run;
  }

  private tempIndexPath(): string {
    mkdirSync(path.join(this.dir, "tmp"), { recursive: true });
    return path.join(this.dir, "tmp", `index-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`);
  }

  private removeTempIndex(indexPath: string): void {
    for (const candidate of [indexPath, `${indexPath}.lock`]) {
      try {
        if (existsSync(candidate)) unlinkSync(candidate);
      } catch {}
    }
  }

  private async headCommit(repoRoot: string): Promise<string | null> {
    const res = await runGitCheckpoint(repoRoot, ["rev-parse", "--verify", "HEAD"]);
    return res.ok && res.stdout.trim() ? res.stdout.trim() : null;
  }

  async listCheckpoints(options: { cwd?: string; sessionId?: string } = {}): Promise<CheckpointInfo[]> {
    const all: CheckpointInfo[] = [];
    if (options.cwd) {
      const resolved = await resolveGitRepoRoot(options.cwd);
      if (!resolved.ok) return [];
      const entry = this.loadCachedSidecar(this.sidecarPath(resolved.root));
      if (entry) all.push(...entry.checkpoints);
    } else {
      if (!existsSync(this.dir)) {
        if (this.sidecarIndex.size > 0 || this.sidecarCache.size > 0) {
          this.sidecarIndex.clear();
          this.sidecarCache.clear();
          this.sidecarCacheBytes = 0;
          this.revision += 1;
        }
        return [];
      }
      this.forEachSidecar((entry) => {
        all.push(...entry.checkpoints);
      });
    }
    const session = options.sessionId ? String(options.sessionId) : "";
    return all
      .filter((item) => !session || item.sessionId === session)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((item) => cloneCheckpointForList(item));
  }

  async getCheckpoint(id: string, cwd?: string): Promise<CheckpointInfo | null> {
    const key = String(id ?? "");
    if (cwd) {
      const resolved = await resolveGitRepoRoot(cwd);
      if (!resolved.ok) return null;
      const entry = this.loadCachedSidecar(this.sidecarPath(resolved.root));
      const found = entry?.byId.get(key);
      return found ? cloneCheckpointForList(found) : null;
    }
    if (!existsSync(this.dir)) return null;
    let best: CheckpointInfo | null = null;
    this.forEachSidecar((entry) => {
      const found = entry.byId.get(key);
      if (found && (!best || found.createdAt > best.createdAt)) best = found;
    });
    return best ? cloneCheckpointForList(best) : null;
  }

  /** Targeted Lookup: map the requested toolCallIds to checkpoint ids (newest first). */
  async findCheckpointIdsByToolCallIds(toolCallIds: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const wanted = new Set<string>();
    for (const raw of Array.isArray(toolCallIds) ? toolCallIds : []) {
      const id = String(raw ?? "");
      if (id) wanted.add(id);
    }
    if (!wanted.size || !existsSync(this.dir)) return result;
    const bestByCall = new Map<string, CheckpointInfo>();
    this.forEachSidecar((entry) => {
      for (const [toolCallId, list] of entry.byToolCallId) {
        if (!wanted.has(toolCallId)) continue;
        for (const checkpoint of list) {
          const best = bestByCall.get(toolCallId);
          if (!best || checkpoint.createdAt > best.createdAt) bestByCall.set(toolCallId, checkpoint);
        }
      }
    });
    for (const [toolCallId, checkpoint] of bestByCall) {
      if (checkpoint?.id) result.set(toolCallId, String(checkpoint.id));
    }
    return result;
  }

  /** Targeted Lookup: checkpoints linked to a session by id or session file (cached index, no full JSON rescan). */
  async listCheckpointsForSession(options: { sessionId?: string | null; sessionFile?: string | null } = {}): Promise<CheckpointInfo[]> {
    const sessionId = options.sessionId ? String(options.sessionId) : "";
    const sessionFile = options.sessionFile ? path.resolve(String(options.sessionFile)) : "";
    if (!sessionId && !sessionFile) return [];
    if (!existsSync(this.dir)) return [];
    const found = new Map<string, CheckpointInfo>();
    this.forEachSidecar((entry) => {
      if (sessionId) {
        for (const checkpoint of entry.bySessionId.get(sessionId) || []) {
          if (!found.has(checkpoint.id)) found.set(checkpoint.id, checkpoint);
        }
      }
      if (sessionFile) {
        for (const checkpoint of entry.bySessionFile.get(sessionFile) || []) {
          if (!found.has(checkpoint.id)) found.set(checkpoint.id, checkpoint);
        }
      }
    });
    return Array.from(found.values(), cloneCheckpointRaw);
  }

  private async findCheckpointAcrossRepos(id: string): Promise<{ checkpoint: CheckpointInfo; state: SidecarState; repoRoot: string } | null> {
    if (!existsSync(this.dir)) return null;
    let result: { checkpoint: CheckpointInfo; state: SidecarState; repoRoot: string } | null = null;
    this.forEachSidecar((entry) => {
      const found = entry.byId.get(id);
      if (!found || typeof found.repoRoot !== "string") return;
      result = {
        checkpoint: cloneCheckpointRaw(found),
        state: { version: 1, repoRoot: found.repoRoot, checkpoints: entry.checkpoints.slice() },
        repoRoot: found.repoRoot,
      };
      return false;
    });
    return result;
  }

  async createCheckpoint(input: CreateCheckpointInput): Promise<CheckpointInfo> {
    const resolved = await resolveGitRepoRoot(input.cwd);
    if (!resolved.ok) throw new Error("error" in resolved ? resolved.error : "Not a git repository");
    return await withFileLockAsync(this.sidecarPath(resolved.root), () =>
      this.withRepoLock(resolved.root, () => this.createCheckpointUnlocked(resolved.root, input)),
    );
  }

  private async createCheckpointUnlocked(repoRoot: string, input: CreateCheckpointInput): Promise<CheckpointInfo> {
    {
      const sessionId = sanitizeSessionId(input.sessionId);
      if (input.toolCallId) {
        const existingState = this.readSidecar(repoRoot);
        const existing = existingState.checkpoints.find(
          (item) => item.sessionId === sessionId && item.toolCallId === input.toolCallId,
        );
        if (existing) return { ...existing, deduped: true };
      }
      const head = await this.headCommit(repoRoot);
      const sidecarRead = this.readSidecarDetailed(repoRoot);
      const indexPath = this.tempIndexPath();
      try {
        const readTree = head
          ? await runGitCheckpoint(repoRoot, ["read-tree", head], { env: { GIT_INDEX_FILE: indexPath } })
          : await runGitCheckpoint(repoRoot, ["read-tree", "--empty"], { env: { GIT_INDEX_FILE: indexPath } });
        if (!readTree.ok) throw new Error(readTree.stderr.trim() || "git read-tree failed");
        const add = await runGitCheckpoint(repoRoot, ["add", "-A"], { env: { GIT_INDEX_FILE: indexPath } });
        if (!add.ok) throw new Error(add.stderr.trim() || "git add -A failed");
        const writeTree = await runGitCheckpoint(repoRoot, ["write-tree"], { env: { GIT_INDEX_FILE: indexPath } });
        if (!writeTree.ok) throw new Error(writeTree.stderr.trim() || "git write-tree failed");
        const tree = writeTree.stdout.trim();
        if (!tree) throw new Error("git write-tree returned an empty tree id");

        const state = sidecarRead.state;
        const latest = state.checkpoints
          .filter((item) => item.sessionId === sessionId)
          .sort((a, b) => b.createdAt - a.createdAt)[0];
        if (input.dedupe !== false && latest && latest.tree === tree && Date.now() - latest.createdAt < DEDUPE_WINDOW_MS) {
          return { ...latest, deduped: true };
        }

        let maxSeq = state.checkpoints.reduce((max, item) => Math.max(max, Number(String(item.ref).split("/").pop()) || 0), 0);
        // The sidecar may be missing or unreadable (e.g. quarantined); hidden
        // refs survive in Git, so derive the next sequence from them too and
        // never overwrite an existing checkpoint ref.
        const refPrefix = `refs/pi-nook/checkpoints/${sessionId}/`;
        const sessionRefs: string[] = [];
        const refsResult = await runGitCheckpoint(repoRoot, ["for-each-ref", "--format=%(refname)", "refs/pi-nook/checkpoints"]);
        if (refsResult.ok) {
          for (const line of refsResult.stdout.split(/\r?\n/)) {
            const refName = line.trim();
            if (!refName.startsWith(refPrefix)) continue;
            sessionRefs.push(refName);
            const tail = refName.slice(refPrefix.length);
            if (/^\d+$/.test(tail)) maxSeq = Math.max(maxSeq, Number(tail));
          }
        }
        const seq = maxSeq + 1;
        const commitArgs = ["commit-tree", tree];
        if (head) commitArgs.push("-p", head);
        commitArgs.push("-m", `pi-nook checkpoint ${sessionId} #${seq}: ${buildLabel(input)}`);
        const commitTree = await runGitCheckpoint(repoRoot, commitArgs);
        if (!commitTree.ok) throw new Error(commitTree.stderr.trim() || "git commit-tree failed");
        const commit = commitTree.stdout.trim();
        if (!commit) throw new Error("git commit-tree returned an empty commit id");
        const ref = `refs/pi-nook/checkpoints/${sessionId}/${seq}`;
        const updateRef = await runGitCheckpoint(repoRoot, ["update-ref", ref, commit]);
        if (!updateRef.ok) throw new Error(updateRef.stderr.trim() || "git update-ref failed");

        const files = await diffTreeFiles(repoRoot, head, commit);
        const additions = files.reduce((sum, file) => sum + (file.additions || 0), 0);
        const deletions = files.reduce((sum, file) => sum + (file.deletions || 0), 0);
        const checkpoint: CheckpointInfo = {
          id: `cp-${Date.now().toString(36)}-${seq}`,
          sessionId,
          sessionFile: input.sessionFile ? String(input.sessionFile).slice(0, 1024) : undefined,
          toolName: input.toolName ? String(input.toolName).slice(0, 64) : undefined,
          toolCallId: input.toolCallId ? String(input.toolCallId).slice(0, 128) : undefined,
          entryId: input.entryId ? String(input.entryId).slice(0, 128) : undefined,
          label: buildLabel(input),
          cwd: path.resolve(String(input.cwd || repoRoot)),
          repoRoot,
          createdAt: Date.now(),
          tree,
          commit,
          parentCommit: head || null,
          ref,
          files,
          additions,
          deletions,
          fileCount: files.length,
          restoredFromId: input.restoredFromId ? String(input.restoredFromId).slice(0, 128) : undefined,
          restoredFromLabel: input.restoredFromLabel ? String(input.restoredFromLabel).slice(0, 160) : undefined,
          restoredFiles: Array.isArray(input.restoredFiles) && input.restoredFiles.length ? input.restoredFiles.map((item) => String(item).slice(0, 1024)).slice(0, 500) : undefined,
        };
        state.checkpoints.push(checkpoint);
        const pruneRefs: string[] = [];
        const protectIds = new Set<string>([checkpoint.id]);
        // During restore the safety snapshot is created while the restore target
        // is still needed; never prune the checkpoint being restored.
        if (input.restoredFromId) protectIds.add(String(input.restoredFromId).slice(0, 128));
        if (state.checkpoints.length > this.maxPerRepo) {
          const excess = state.checkpoints.length - this.maxPerRepo;
          const sorted = [...state.checkpoints].sort(
            (a, b) => a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id)),
          );
          const remove: CheckpointInfo[] = [];
          for (const item of sorted) {
            if (remove.length >= excess) break;
            if (protectIds.has(item.id)) continue;
            remove.push(item);
          }
          for (const old of remove) {
            if (old.ref) pruneRefs.push(old.ref);
          }
          const removeIds = new Set(remove.map((item) => item.id));
          state.checkpoints = state.checkpoints.filter((item) => !removeIds.has(item.id));
        }
        // Persist metadata before pruning refs: a failed sidecar write leaves the
        // old checkpoints and their refs intact instead of dangling entries.
        const droppedBySize = this.writeSidecar(repoRoot, state, { protectIds }) || [];
        pruneRefs.push(...droppedBySize);
        // When the sidecar was readable, remove hidden refs for this session
        // that are no longer referenced (e.g. orphans left by a failed write).
        // Unreadable sidecars keep all refs intact so recovery remains possible.
        const refsToDelete = new Set(pruneRefs);
        if (sidecarRead.readable) {
          const liveRefs = new Set(state.checkpoints.map((item) => item.ref).filter(Boolean));
          for (const refName of sessionRefs) {
            if (!liveRefs.has(refName)) refsToDelete.add(refName);
          }
        }
        for (const ref of refsToDelete) {
          try {
            await runGitCheckpoint(repoRoot, ["update-ref", "-d", ref]);
          } catch {
            // Best effort: an orphan ref is harmless and the sidecar no longer references it.
          }
        }
        this.notify();
        return checkpoint;
      } finally {
        this.removeTempIndex(indexPath);
      }
    }
  }

  async getCheckpointDiff(id: string): Promise<CheckpointDiff> {
    const found = await this.findCheckpointAcrossRepos(id);
    if (!found) throw new Error(`Checkpoint not found: ${id}`);
    const { checkpoint, repoRoot } = found;
    const resolved = await resolveGitRepoRoot(repoRoot);
    if (!resolved.ok) throw new Error("error" in resolved ? resolved.error : "Not a git repository");
    const root = resolved.root;
    const tracked = await runGitCheckpoint(root, ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--unified=3", checkpoint.commit, "--"], {
      maxBuffer: 32 * 1024 * 1024,
    });
    let diff = tracked.stdout;
    let binary = /Binary files .* differ/.test(diff);
    const untracked = await runGitCheckpoint(root, ["ls-files", "-z", "--others", "--exclude-standard"]);
    if (untracked.ok && untracked.stdout) {
      const paths = untracked.stdout.split("\0").filter(Boolean).slice(0, MAX_DIFF_UNTRACKED_FILES);
      for (const relative of paths) {
        try {
          const absolute = resolveInsideRoot(root, relative);
          const stat = lstatSync(absolute);
          if (stat.size > 1024 * 1024) continue;
          const piece = await runGitCheckpoint(root, ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--no-index", "--unified=3", "--", "/dev/null", relative], {
            maxBuffer: 4 * 1024 * 1024,
          });
          // diff --no-index exits with code 1 when differences exist.
          const chunk = piece.stdout || "";
          if (chunk) {
            diff += `\n${chunk}`;
            if (/Binary files .* differ/.test(chunk)) binary = true;
          }
        } catch {}
      }
    }
    const truncated = diff.length > MAX_DIFF_CHARS;
    if (truncated) diff = diff.slice(0, MAX_DIFF_CHARS);
    return { checkpointId: checkpoint.id, diff, binary, truncated, files: checkpoint.files || [] };
  }

  async getCheckpointPairDiff(fromId: string, toId: string): Promise<CheckpointPairDiff> {
    const fromFound = await this.findCheckpointAcrossRepos(String(fromId || ""));
    const toFound = await this.findCheckpointAcrossRepos(String(toId || ""));
    if (!fromFound) throw new Error(`Checkpoint not found: ${fromId}`);
    if (!toFound) throw new Error(`Checkpoint not found: ${toId}`);
    if (path.resolve(fromFound.repoRoot) !== path.resolve(toFound.repoRoot)) {
      throw new Error("Checkpoints belong to different repositories");
    }
    const resolved = await resolveGitRepoRoot(fromFound.repoRoot);
    if (!resolved.ok) throw new Error("error" in resolved ? resolved.error : "Not a git repository");
    const diffResult = await runGitCheckpoint(
      resolved.root,
      ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--unified=3", fromFound.checkpoint.commit, toFound.checkpoint.commit, "--"],
      { maxBuffer: 32 * 1024 * 1024 },
    );
    let diff = diffResult.stdout || "";
    const binary = /Binary files .* differ/.test(diff);
    const truncated = diff.length > MAX_DIFF_CHARS;
    if (truncated) diff = diff.slice(0, MAX_DIFF_CHARS);
    return { fromId: fromFound.checkpoint.id, toId: toFound.checkpoint.id, diff, binary, truncated };
  }

  async restoreCheckpoint(id: string, options: { sessionId?: string; cwd?: string; label?: string; files?: string[] } = {}): Promise<RestoreCheckpointResult> {
    const found = await this.findCheckpointAcrossRepos(id);
    if (!found) throw new Error(`Checkpoint not found: ${id}`);
    const checkpoint = found.checkpoint;
    const resolved = await resolveGitRepoRoot(found.repoRoot);
    if (!resolved.ok) throw new Error("error" in resolved ? resolved.error : "Not a git repository");
    const root = resolved.root;
    const requestedRaw = Array.isArray(options.files) ? options.files : [];
    const partialRequested = requestedRaw.length > 0;
    const selectedFiles: string[] = [];
    if (partialRequested) {
      if (requestedRaw.length > 500) throw new Error("Too many files selected for restore (max 500)");
      const seen = new Set<string>();
      for (const raw of requestedRaw) {
        const clean = String(raw || "").replace(/\\/g, "/").trim();
        if (!clean) continue;
        resolveInsideRoot(root, clean); // throws on absolute / traversal paths before any snapshot
        if (!seen.has(clean)) {
          seen.add(clean);
          selectedFiles.push(clean);
        }
      }
      selectedFiles.sort();
    }
    return await withFileLockAsync(this.sidecarPath(root), () =>
      this.withRepoLock(root, async () => {
        let safety: CheckpointInfo;
      try {
        safety = await this.createCheckpointUnlocked(root, {
          cwd: root,
          sessionId: options.sessionId || checkpoint.sessionId,
          label: options.label || `Safety snapshot before restoring ${checkpoint.label}`,
          toolName: "restore",
          dedupe: false,
          restoredFromId: checkpoint.id,
          restoredFromLabel: checkpoint.label,
          restoredFiles: partialRequested ? selectedFiles : undefined,
        });
      } catch (error) {
        throw new Error(`Safety snapshot failed; nothing was restored: ${error instanceof Error ? error.message : String(error)}`);
      }
      const indexPath = this.tempIndexPath();
      try {
        const snapshotList = await runGitCheckpoint(root, ["ls-tree", "-r", "-z", "--name-only", checkpoint.commit]);
        if (!snapshotList.ok) throw new Error(snapshotList.stderr.trim() || "cannot read checkpoint tree");
        const snapshotFiles = new Set(snapshotList.stdout.split("\0").filter(Boolean));
        const currentList = await runGitCheckpoint(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
        if (!currentList.ok) throw new Error(currentList.stderr.trim() || "cannot list current files");
        const currentFiles = [...new Set(currentList.stdout.split("\0").filter(Boolean))];

        const readTree = await runGitCheckpoint(root, ["read-tree", checkpoint.commit], { env: { GIT_INDEX_FILE: indexPath } });
        if (!readTree.ok) throw new Error(readTree.stderr.trim() || "git read-tree failed during restore");

        const restoreTargets = partialRequested ? selectedFiles : [...snapshotFiles];
        const restoreSet = new Set(restoreTargets);
        const deletedFiles: string[] = [];
        const removedTargets = partialRequested
          ? restoreTargets.filter((relative) => !snapshotFiles.has(relative))
          : currentFiles.filter((relative) => !snapshotFiles.has(relative));
        for (const relative of removedTargets) {
          if (partialRequested && !restoreSet.has(relative)) continue;
          let absolute: string;
          try {
            absolute = resolveInsideRoot(root, relative);
          } catch {
            continue;
          }
          if (!existsSync(absolute)) continue;
          try {
            const stat = lstatSync(absolute);
            if (stat.isDirectory()) {
              rmdirSync(absolute);
            } else {
              unlinkSync(absolute);
            }
            deletedFiles.push(relative);
            let parent = path.dirname(absolute);
            while (parent !== root && parent.startsWith(root)) {
              try {
                rmdirSync(parent);
              } catch {
                break;
              }
              parent = path.dirname(parent);
            }
          } catch {}
        }

        const restoredFiles: string[] = [];
        if (partialRequested) {
          for (const relative of restoreTargets) {
            if (!snapshotFiles.has(relative)) continue;
            const absolute = resolveInsideRoot(root, relative);
            mkdirSync(path.dirname(absolute), { recursive: true });
            const checkout = await runGitCheckpoint(root, ["checkout-index", "-f", "--", relative], { env: { GIT_INDEX_FILE: indexPath } });
            if (!checkout.ok) throw new Error(checkout.stderr.trim() || `git checkout-index failed for ${relative}`);
            restoredFiles.push(relative);
          }
        } else {
          const checkout = await runGitCheckpoint(root, ["checkout-index", "-a", "-f"], { env: { GIT_INDEX_FILE: indexPath } });
          if (!checkout.ok) throw new Error(checkout.stderr.trim() || "git checkout-index failed during restore");
          restoredFiles.push(...snapshotFiles);
        }

        // Reset the real index to HEAD (or empty) so restored files appear as
        // ordinary unstaged/untracked changes without touching history.
        const head = await this.headCommit(root);
        const resetIndex = head
          ? await runGitCheckpoint(root, ["read-tree", "--reset", head])
          : await runGitCheckpoint(root, ["read-tree", "--empty"]);
        if (!resetIndex.ok) throw new Error(resetIndex.stderr.trim() || "git read-tree reset failed");

        this.notify();
        return {
          restored: checkpoint,
          safety,
          restoredFiles: restoredFiles.sort(),
          deletedFiles: deletedFiles.sort(),
          mode: partialRequested ? "files" : "full",
          files: partialRequested ? selectedFiles : undefined,
        };
      } finally {
        this.removeTempIndex(indexPath);
      }
      }),
    );
  }

  async deleteCheckpoint(id: string): Promise<boolean> {
    const found = await this.findCheckpointAcrossRepos(id);
    if (!found) return false;
    const { checkpoint, repoRoot } = found;
    return await withFileLockAsync(this.sidecarPath(repoRoot), () =>
      this.withRepoLock(repoRoot, async () => {
        const latest = this.readSidecar(repoRoot);
        const remaining = latest.checkpoints.filter((item: any) => item?.id !== id);
        this.writeSidecar(repoRoot, { ...latest, repoRoot, checkpoints: remaining });
        if (checkpoint.ref) {
          try {
            await runGitCheckpoint(repoRoot, ["update-ref", "-d", checkpoint.ref]);
          } catch {
            // Best effort after metadata is persisted.
          }
        }
        this.notify();
        return true;
      }),
    );
  }

  describe(checkpoint: CheckpointInfo): string {
    const stats = checkpoint.files.length ? summarizeFileList(checkpoint.files) : "Working tree matches HEAD";
    return `${checkpoint.label} (${checkpoint.files.length} file${checkpoint.files.length === 1 ? "" : "s"})\n${stats}`;
  }
}

// ---------------------------------------------------------------------------
// Loopback bridge for the checkpoints extension
// ---------------------------------------------------------------------------

const MAX_BRIDGE_BODY = 256 * 1024;

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function timingSafeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  try {
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

export interface CheckpointBridgeOptions {
  service: CheckpointService;
  token?: string;
  log?: (message: string) => void;
}

export class CheckpointBridge {
  private readonly service: CheckpointService;
  private readonly log?: (message: string) => void;
  private readonly token: string;
  private server: http.Server | null = null;
  private url = "";
  private started = false;

  constructor(options: CheckpointBridgeOptions) {
    this.service = options.service;
    this.log = options.log;
    this.token = options.token || crypto.randomBytes(24).toString("hex");
  }

  get bridgeUrl(): string {
    return this.url;
  }

  get bridgeToken(): string {
    return this.token;
  }

  get available(): boolean {
    return this.started && Boolean(this.url);
  }

  private checkAuth(req: http.IncomingMessage): boolean {
    const header = String(req.headers.authorization || "");
    if (!header.startsWith("Bearer ")) return false;
    return timingSafeEqualText(header.slice("Bearer ".length), this.token);
  }

  private readBody(req: http.IncomingMessage): Promise<any> {
    return new Promise((resolve, reject) => {
      let total = 0;
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BRIDGE_BODY) {
          reject(new Error("Request body too large"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          resolve({});
          return;
        }
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            reject(new Error("JSON body must be an object"));
            return;
          }
          resolve(parsed);
        } catch {
          reject(new Error("Invalid JSON body"));
        }
      });
      req.on("error", (error) => reject(error));
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.checkAuth(req)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }
    const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
    const method = String(req.method || "GET").toUpperCase();
    try {
      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pi-nook-checkpoints" });
        return;
      }
      if (method === "POST" && url.pathname === "/checkpoint") {
        const body = await this.readBody(req);
        const cwd = String(body.cwd || "").trim();
        if (!cwd) {
          sendJson(res, 400, { ok: false, error: "cwd is required" });
          return;
        }
        const checkpoint = await this.service.createCheckpoint({
          cwd,
          sessionId: body.sessionId ? String(body.sessionId) : undefined,
          sessionFile: body.sessionFile ? String(body.sessionFile) : undefined,
          toolName: body.toolName ? String(body.toolName) : undefined,
          toolCallId: body.toolCallId ? String(body.toolCallId) : undefined,
          entryId: body.entryId ? String(body.entryId) : undefined,
          label: body.label ? String(body.label) : undefined,
        });
        sendJson(res, 200, { ok: true, checkpoint });
        return;
      }
      sendJson(res, 404, { ok: false, error: `Unknown checkpoint bridge route: ${method} ${url.pathname}` });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  start(): Promise<{ url: string; token: string }> {
    if (this.started) return Promise.resolve({ url: this.url, token: this.token });
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch((error) => {
          this.log?.(`checkpoint bridge handler failed: ${error instanceof Error ? error.message : String(error)}`);
          sendJson(res, 500, { ok: false, error: "Internal checkpoint bridge error" });
        });
      });
      server.on("error", (error) => reject(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        this.server = server;
        this.url = `http://127.0.0.1:${port}`;
        this.started = true;
        this.log?.(`checkpoint bridge listening on ${this.url}`);
        resolve({ url: this.url, token: this.token });
      });
    });
  }

  stop(): void {
    if (this.server) {
      try {
        this.server.close();
      } catch {}
      this.server = null;
    }
    this.started = false;
  }
}
