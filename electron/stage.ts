/**
 * Nocturne Stage v1 — rehearsal in an isolated git worktree.
 *
 * A take is created detached at HEAD under <stageRoot>/<repoKey>/<takeId>;
 * the real workspace is untouched until an explicit Promote, which reuses the
 * Swarm apply pipeline (conflict check + mandatory safety checkpoint).
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CheckpointService, resolveGitRepoRoot, runGitCheckpoint } from "./checkpoints.ts";
import { applyWorktreeChanges, getWorktreeDiff, listWorktreeStatus, type ApplyWorktreeResult, type WorktreeDiffResult } from "./swarm-apply.ts";

export type StageTakeStatus = "rehearsing" | "promoted" | "discarded";

export interface StageTake {
  id: string;
  repoRoot: string;
  baseCommit: string;
  worktreePath: string;
  label: string;
  createdAt: string;
  status: StageTakeStatus;
  changedFiles?: number;
  exists?: boolean;
  model?: string;
  prompt?: string;
}

export interface StageTakeListResult {
  ok: boolean;
  repoRoot?: string;
  takes: StageTake[];
  error?: string;
}

export interface StageCreateResult {
  ok: boolean;
  take?: StageTake;
  error?: string;
}

export interface StageDiffResult extends WorktreeDiffResult {
  takeId?: string;
  baseCommit?: string;
}

export interface StagePromoteResult extends ApplyWorktreeResult {
  takeId?: string;
  status?: StageTakeStatus;
}

export interface StageDiscardResult {
  ok: boolean;
  takeId: string;
  status?: StageTakeStatus;
  error?: string;
}

export interface StageServiceOptions {
  stageRoot: string;
  checkpoints: CheckpointService;
  log?: (message: string, fields?: Record<string, unknown>) => void;
  onChange?: () => void;
  maxTakesPerRepo?: number;
}

interface SidecarState {
  version: 1;
  repoRoot: string;
  takes: StageTake[];
}

const TAKE_ID_RE = /^take-[a-z0-9]+-[a-z0-9]+$/;
const GIT_TIMEOUT_MS = 20_000;

function repoKey(repoRoot: string): string {
  return createHash("sha1").update(path.resolve(repoRoot)).digest("hex").slice(0, 16);
}

function shortSha(value: string): string {
  return value.trim().slice(0, 12);
}

export class StageService {
  private readonly stageRoot: string;
  private readonly checkpoints: CheckpointService;
  private readonly log?: (message: string, fields?: Record<string, unknown>) => void;
  private readonly onChange?: () => void;
  private readonly maxTakes: number;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(options: StageServiceOptions) {
    this.stageRoot = path.resolve(options.stageRoot);
    this.checkpoints = options.checkpoints;
    this.log = options.log;
    this.onChange = options.onChange;
    this.maxTakes = Math.max(5, Math.min(100, Number(options.maxTakesPerRepo) || 40));
  }

  get stageDir(): string {
    return this.stageRoot;
  }

  /** Serialize all sidecar mutations per repository; callers re-read state inside the lock. */
  private withRepoLock<T>(repoRoot: string, task: () => Promise<T>): Promise<T> {
    const key = path.resolve(repoRoot);
    const previous = this.locks.get(key) || Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    void tail.finally(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return run;
  }

  private notify(): void {
    try {
      this.onChange?.();
    } catch {
      // listeners must never break stage operations
    }
  }

  private sidecarPath(repoRoot: string): string {
    return path.join(this.stageRoot, `${repoKey(repoRoot)}.json`);
  }

  private readSidecar(repoRoot: string): SidecarState {
    const file = this.sidecarPath(repoRoot);
    if (!existsSync(file)) return { version: 1, repoRoot, takes: [] };
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.takes)) return { version: 1, repoRoot, takes: [] };
      const root = path.resolve(repoRoot);
      const takes = parsed.takes.filter((take: any) => {
        if (!take || typeof take.id !== "string" || !TAKE_ID_RE.test(take.id)) return false;
        if (typeof take.worktreePath !== "string") return false;
        const wt = path.resolve(take.worktreePath);
        const rel = path.relative(this.stageRoot, wt);
        return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
      });
      return { version: 1, repoRoot: root, takes };
    } catch (error) {
      this.log?.("stage_sidecar_unreadable", { error: error instanceof Error ? error.message : String(error) });
      return { version: 1, repoRoot, takes: [] };
    }
  }

  private writeSidecar(repoRoot: string, state: SidecarState): void {
    mkdirSync(this.stageRoot, { recursive: true, mode: 0o700 });
    const file = this.sidecarPath(repoRoot);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {}
    renameSync(tmp, file);
    try {
      chmodSync(file, 0o600);
    } catch {}
  }

  private pruneTakes(state: SidecarState): SidecarState {
    if (state.takes.length <= this.maxTakes) return state;
    const sorted = [...state.takes].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const kept = sorted.slice(0, this.maxTakes);
    for (const dropped of sorted.slice(this.maxTakes)) {
      if (dropped.status === "rehearsing") this.removeWorktree(dropped.repoRoot, dropped.worktreePath);
    }
    state.takes = kept;
    return state;
  }

  private removeWorktree(repoRoot: string, worktreePath: string): void {
    if (!worktreePath || !existsSync(worktreePath)) return;
    const rel = path.relative(this.stageRoot, path.resolve(worktreePath));
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
    // Fire-and-forget git cleanup is awaited by callers when needed.
    void runGitCheckpoint(repoRoot, ["worktree", "remove", "--force", worktreePath], { timeoutMs: GIT_TIMEOUT_MS });
  }

  private findTake(takeId: string): { state: SidecarState; take: StageTake } | null {
    const id = String(takeId || "").trim();
    if (!TAKE_ID_RE.test(id)) return null;
    const dir = this.stageRoot;
    if (!existsSync(dir)) return null;
    // Take ids are unique; scan repo sidecars inside stageRoot.
    let entries: string[] = [];
    try {
      entries = readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch {
      return null;
    }
    for (const name of entries) {
      try {
        const parsed = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
        if (!parsed || !Array.isArray(parsed.takes) || typeof parsed.repoRoot !== "string") continue;
        const index = parsed.takes.findIndex((take: any) => take?.id === id);
        if (index >= 0) {
          const repoRoot = path.resolve(parsed.repoRoot);
          const state = this.readSidecar(repoRoot);
          const take = state.takes.find((item) => item.id === id);
          if (take) return { state, take };
        }
      } catch {
        // ignore unreadable sidecars
      }
    }
    return null;
  }

  private withStatus(take: StageTake): StageTake {
    return { ...take, exists: existsSync(take.worktreePath), changedFiles: take.changedFiles ?? 0 };
  }

  async listTakes(cwd: string): Promise<StageTakeListResult> {
    const repo = await resolveGitRepoRoot(cwd);
    if ("error" in repo) return { ok: false, takes: [], error: repo.error };
    const state = this.readSidecar(repo.root);
    const takes: StageTake[] = [];
    for (const take of state.takes) {
      const exists = existsSync(take.worktreePath);
      let changedFiles = take.changedFiles || 0;
      if (take.status === "rehearsing" && exists) {
        try {
          changedFiles = (await listWorktreeStatus(take.worktreePath)).length;
        } catch {
          // keep cached value
        }
      }
      takes.push({ ...take, exists, changedFiles });
    }
    takes.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { ok: true, repoRoot: repo.root, takes };
  }

  async createTake(input: { cwd: string; label?: string; model?: string; prompt?: string }): Promise<StageCreateResult> {
    const repo = await resolveGitRepoRoot(input.cwd);
    if ("error" in repo) return { ok: false, error: repo.error };
    return await this.withRepoLock(repo.root, async () => {
    const head = await runGitCheckpoint(repo.root, ["rev-parse", "--verify", "HEAD"], { timeoutMs: GIT_TIMEOUT_MS });
    if (!head.ok) return { ok: false, error: "Repository has no commits yet; commit something before starting a Stage rehearsal." };
    const baseCommit = head.stdout.trim();
    const state = this.readSidecar(repo.root);
    const active = state.takes.filter((take) => take.status === "rehearsing").length;
    if (active >= 5) return { ok: false, error: "Too many active Stage rehearsals (5); promote or discard one first." };
    const id = `take-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
    const key = repoKey(repo.root);
    const worktreePath = path.join(this.stageRoot, key, id);
    const rel = path.relative(this.stageRoot, worktreePath);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return { ok: false, error: "Invalid stage worktree path" };
    mkdirSync(path.dirname(worktreePath), { recursive: true, mode: 0o700 });
    const added = await runGitCheckpoint(repo.root, ["worktree", "add", "--detach", worktreePath, "HEAD"], {
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (!added.ok) {
      try {
        rmdirSync(worktreePath);
      } catch {}
      return { ok: false, error: `git worktree add failed: ${added.stderr.trim() || added.stdout.trim() || "unknown error"}` };
    }
    const take: StageTake = {
      id,
      repoRoot: repo.root,
      baseCommit,
      worktreePath,
      label: String(input.label || "").trim().slice(0, 120) || `Take at ${shortSha(baseCommit)}`,
      createdAt: new Date().toISOString(),
      status: "rehearsing",
      changedFiles: 0,
      ...(input.model ? { model: String(input.model).slice(0, 120) } : {}),
      ...(input.prompt ? { prompt: String(input.prompt).slice(0, 500) } : {}),
    };
    state.takes.push(take);
    this.pruneTakes(state);
    this.writeSidecar(repo.root, state);
    this.log?.("stage_take_created", { takeId: id, repoRoot: repo.root, baseCommit: shortSha(baseCommit), worktreePath });
    this.notify();
    return { ok: true, take: this.withStatus(take) };
    });
  }

  async getTakeDiff(takeId: string): Promise<StageDiffResult> {
    const found = this.findTake(takeId);
    if (!found) return { ok: false, diff: "", binary: false, truncated: false, files: [], error: "Unknown Stage take" };
    const diff = await getWorktreeDiff(found.take.worktreePath);
    return { ...diff, takeId: found.take.id, baseCommit: found.take.baseCommit };
  }

  async promoteTake(takeId: string, options: { files?: string[]; sessionId?: string } = {}): Promise<StagePromoteResult> {
    const initial = this.findTake(takeId);
    if (!initial) return { ok: false, appliedFiles: [], error: "Unknown Stage take", takeId };
    return await this.withRepoLock(initial.take.repoRoot, async () => {
    const found = this.findTake(takeId);
    if (!found) return { ok: false, appliedFiles: [], error: "Unknown Stage take", takeId };
    const { state, take } = found;
    if (take.status !== "rehearsing") {
      return { ok: false, appliedFiles: [], error: `Take is already ${take.status}`, takeId: take.id, status: take.status };
    }
    if (!existsSync(take.worktreePath)) {
      return { ok: false, appliedFiles: [], error: "Stage worktree no longer exists on disk", takeId: take.id };
    }
    const result = await applyWorktreeChanges({
      repoRoot: take.repoRoot,
      worktreePath: take.worktreePath,
      files: options.files,
      selectedFiles: options.files,
      checkpoints: this.checkpoints,
      sessionId: options.sessionId || "stage",
      agentId: take.id,
    });
    if (!result.ok) {
      this.log?.("stage_promote_failed", { takeId: take.id, conflicts: result.conflicts || [], error: result.error });
      return { ...result, takeId: take.id, status: take.status };
    }
    take.status = "promoted";
    take.changedFiles = result.appliedFiles.length;
    this.writeSidecar(take.repoRoot, state);
    await runGitCheckpoint(take.repoRoot, ["worktree", "remove", "--force", take.worktreePath], { timeoutMs: GIT_TIMEOUT_MS });
    await runGitCheckpoint(take.repoRoot, ["worktree", "prune"], { timeoutMs: GIT_TIMEOUT_MS });
    this.log?.("stage_promoted", { takeId: take.id, appliedFiles: result.appliedFiles.length, safetyCheckpointId: result.safetyCheckpointId });
    this.notify();
    return { ...result, takeId: take.id, status: take.status };
    });
  }

  async compareTakes(takeIds: string[]): Promise<{ ok: boolean; takes: Array<{ id: string; label: string; status: StageTakeStatus; model?: string; prompt?: string; files: string[]; diffChars: number; truncated: boolean; binary: boolean; error?: string }>; error?: string }> {
    const ids = [...new Set((Array.isArray(takeIds) ? takeIds : []).map(String).filter(Boolean))].slice(0, 4);
    if (ids.length < 2) return { ok: false, takes: [], error: "Select at least two takes to compare" };
    const takes: Array<{ id: string; label: string; status: StageTakeStatus; model?: string; prompt?: string; files: string[]; diffChars: number; truncated: boolean; binary: boolean; error?: string }> = [];
    for (const id of ids) {
      const found = this.findTake(id);
      if (!found) {
        takes.push({ id, label: id, status: "discarded", files: [], diffChars: 0, truncated: false, binary: false, error: "Unknown Stage take" });
        continue;
      }
      const diff = await getWorktreeDiff(found.take.worktreePath);
      takes.push({
        id: found.take.id,
        label: found.take.label,
        status: found.take.status,
        ...(found.take.model ? { model: found.take.model } : {}),
        ...(found.take.prompt ? { prompt: found.take.prompt } : {}),
        files: diff.files,
        diffChars: diff.diff.length,
        truncated: diff.truncated,
        binary: diff.binary,
        ...(diff.error ? { error: diff.error } : {}),
      });
    }
    return { ok: true, takes };
  }

  async discardTake(takeId: string): Promise<StageDiscardResult> {
    const initial = this.findTake(takeId);
    if (!initial) return { ok: false, takeId, error: "Unknown Stage take" };
    return await this.withRepoLock(initial.take.repoRoot, async () => {
    const found = this.findTake(takeId);
    if (!found) return { ok: false, takeId, error: "Unknown Stage take" };
    const { state, take } = found;
    if (take.status !== "rehearsing") {
      return { ok: false, takeId: take.id, status: take.status, error: `Take is already ${take.status}` };
    }
    if (existsSync(take.worktreePath)) {
      const removed = await runGitCheckpoint(take.repoRoot, ["worktree", "remove", "--force", take.worktreePath], { timeoutMs: GIT_TIMEOUT_MS });
      if (!removed.ok && existsSync(take.worktreePath)) {
        return { ok: false, takeId: take.id, error: `git worktree remove failed: ${removed.stderr.trim() || "unknown error"}` };
      }
    }
    await runGitCheckpoint(take.repoRoot, ["worktree", "prune"], { timeoutMs: GIT_TIMEOUT_MS });
    take.status = "discarded";
    this.writeSidecar(take.repoRoot, state);
    this.log?.("stage_discarded", { takeId: take.id });
    this.notify();
    return { ok: true, takeId: take.id, status: take.status };
    });
  }
}
