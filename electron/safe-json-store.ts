/**
 * Shared safe JSON persistence primitives for Pi Nook stores.
 *
 * Pure Node (no Electron imports) so every backend store and unit eval can use
 * it directly. Provides:
 *  - bounded, symlink-aware JSON reads with corrupt/oversized quarantine:
 *    the damaged original bytes are copied next to the store as
 *    `<file>.corrupt-<ts>` / `<file>.oversized-<ts>` before any fallback or
 *    mutation can overwrite them;
 *  - atomic writes: exclusive (`wx`) temp file in the target directory, full
 *    write loop, fsync(fd), chmod, rename, chmod final file, best-effort
 *    directory fsync, and temp cleanup on every error path;
 *  - cross-process file/dir locks with an owner token so an expired holder can
 *    never delete a newer holder's lock.
 */
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

export const DEFAULT_STORE_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
export const DEFAULT_LOCK_RETRY_MS = 50;
export const DEFAULT_LOCK_STALE_MS = 15_000;

export interface WriteTextOptions {
  mode?: number;
  preserveMode?: boolean;
  dirMode?: number;
  chmodDir?: boolean;
  ensureDir?: boolean;
  fsyncDir?: boolean;
  rejectSymlink?: boolean;
}

export interface WriteJsonOptions extends WriteTextOptions {
  indent?: string | number;
}

export type JsonStoreFailureStatus = "corrupt" | "oversized" | "unsafe";

export type JsonStoreReadResult =
  | { status: "ok"; file: string; raw: unknown; text: string; bytes: number }
  | { status: "missing"; file: string }
  | { status: JsonStoreFailureStatus; file: string; error: string; backupPath?: string };

export interface ReadJsonStoreOptions {
  maxBytes?: number;
  /** Reject symlinks instead of following them (for token/secret pointer files). */
  rejectSymlink?: boolean;
  /** Copy damaged/oversized bytes to a `.corrupt-*`/`.oversized-*` sibling. Default true. */
  quarantine?: boolean;
  /** Structural validator applied after JSON.parse; failure is treated as corrupt. */
  validate?: (raw: unknown) => boolean;
  /** Optional suffix label for logs/errors. */
  label?: string;
}

export interface FileLockOptions {
  timeoutMs?: number;
  retryMs?: number;
  staleMs?: number;
  lockDir?: string;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function ensurePrivateDir(dir: string, mode = 0o700): void {
  mkdirSync(dir, { recursive: true, mode });
  try {
    chmodSync(dir, mode);
  } catch {
    // best effort (read-only or foreign filesystem)
  }
}

export function fsyncDirectoryBestEffort(dir: string): void {
  let fd = -1;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // best effort: some filesystems reject directory fsync
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

const quarantineCache = new Map<string, string>();

/**
 * Preserve the original bytes of a damaged/oversized store file next to it.
 * Copies (does not move) so read-only callers keep seeing the original file;
 * mutation writers overwrite the store afterwards while the backup remains.
 * Returns the backup path, or undefined when the file is missing/not copyable.
 */
export function quarantineStoreFile(
  file: string,
  kind: "corrupt" | "oversized",
  error?: string,
): string | undefined {
  try {
    const lstat = lstatSync(file);
    if (!lstat.isFile() && !lstat.isSymbolicLink()) return undefined;
    const info = lstat.isSymbolicLink() ? statSync(file) : lstat;
    if (!info.isFile()) return undefined;
    const cacheKey = `${path.resolve(file)}|${info.size}|${Math.floor(info.mtimeMs)}|${kind}`;
    const cached = quarantineCache.get(cacheKey);
    if (cached && existsSync(cached)) return cached;
    const base = `${file}.${kind}-${timestamp()}`;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;
      try {
        copyFileSync(file, candidate, fsConstants.COPYFILE_EXCL);
        try {
          chmodSync(candidate, 0o600);
        } catch {
          // best effort
        }
        quarantineCache.set(cacheKey, candidate);
        return candidate;
      } catch (copyError: any) {
        if (copyError?.code === "EEXIST") continue;
        return undefined;
      }
    }
  } catch {
    // missing/unreadable file: nothing to preserve
  }
  return undefined;
}

/**
 * Bounded JSON store read. On corrupt/invalid/oversized input, copies the
 * original bytes to `<file>.corrupt-<ts>` / `<file>.oversized-<ts>` (unless
 * `quarantine: false`) and returns an explicit failure status instead of
 * silently pretending the store was empty.
 */
export function readJsonStore(file: string, options: ReadJsonStoreOptions = {}): JsonStoreReadResult {
  const maxBytes = options.maxBytes ?? DEFAULT_STORE_MAX_BYTES;
  const quarantine = options.quarantine !== false;
  let lstat;
  try {
    lstat = lstatSync(file);
  } catch (error: any) {
    if (error?.code === "ENOENT") return { status: "missing", file };
    return { status: "unsafe", file, error: `Cannot inspect store: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (lstat.isSymbolicLink() && options.rejectSymlink) {
    return { status: "unsafe", file, error: `Refusing symbolic link store: ${path.basename(file)}` };
  }
  let info = lstat;
  if (lstat.isSymbolicLink()) {
    try {
      info = statSync(file);
    } catch (error) {
      return {
        status: "unsafe",
        file,
        error: `Cannot resolve store symlink: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  if (!info.isFile()) {
    return { status: "unsafe", file, error: `Store is not a regular file: ${path.basename(file)}` };
  }
  if (info.size > maxBytes) {
    const backupPath = quarantine ? quarantineStoreFile(file, "oversized") : undefined;
    return {
      status: "oversized",
      file,
      error: `Store is too large (${info.size} > ${maxBytes} bytes): ${path.basename(file)}`,
      ...(backupPath ? { backupPath } : {}),
    };
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return { status: "unsafe", file, error: `Cannot read store: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const message = `Store is not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
    const backupPath = quarantine ? quarantineStoreFile(file, "corrupt", message) : undefined;
    return { status: "corrupt", file, error: message, ...(backupPath ? { backupPath } : {}) };
  }
  if (options.validate && !options.validate(raw)) {
    const message = `Store has an invalid shape: ${path.basename(file)}`;
    const backupPath = quarantine ? quarantineStoreFile(file, "corrupt", message) : undefined;
    return { status: "corrupt", file, error: message, ...(backupPath ? { backupPath } : {}) };
  }
  return { status: "ok", file, raw, text, bytes: info.size };
}

/**
 * Atomic text file write: `wx` temp file, write loop, fsync(fd), chmod,
 * rename, chmod final, best-effort dir fsync, temp cleanup on all errors.
 */
export function writeTextAtomic(file: string, content: string | Buffer, options: WriteTextOptions = {}): void {
  const dir = path.dirname(file);
  if (options.ensureDir !== false) {
    mkdirSync(dir, { recursive: true, mode: options.dirMode ?? 0o700 });
    if (options.chmodDir) {
      try {
        chmodSync(dir, options.dirMode ?? 0o700);
      } catch {
        // best effort
      }
    }
  }
  let mode = options.mode ?? 0o600;
  if (options.rejectSymlink) {
    try {
      if (lstatSync(file).isSymbolicLink()) throw new Error(`Refusing to write through symbolic link: ${path.basename(file)}`);
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  if (options.preserveMode) {
    try {
      const info = lstatSync(file);
      if (info.isFile()) mode = info.mode & 0o777;
      else if (info.isSymbolicLink()) mode = statSync(file).mode & 0o777;
    } catch {
      // keep default mode
    }
  }
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd = -1;
  try {
    fd = openSync(tmp, "wx", mode);
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    let offset = 0;
    while (offset < buffer.length) {
      offset += writeSync(fd, buffer, offset, buffer.length - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    try {
      chmodSync(tmp, mode);
    } catch {
      // best effort
    }
    renameSync(tmp, file);
    try {
      chmodSync(file, mode);
    } catch {
      // best effort
    }
    if (options.fsyncDir !== false) fsyncDirectoryBestEffort(dir);
  } catch (error) {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

export function writeJsonAtomic(file: string, data: unknown, options: WriteJsonOptions = {}): void {
  const indent = options.indent ?? 2;
  writeTextAtomic(file, `${JSON.stringify(data, null, indent)}\n`, options);
}

const lockWaitBuffer =
  typeof SharedArrayBuffer === "function" ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSync(ms: number): void {
  if (lockWaitBuffer) {
    Atomics.wait(lockWaitBuffer, 0, 0, ms);
    return;
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // fallback busy wait
  }
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lockOwnerPid(lockDir: string): number | null {
  try {
    const owner = readFileSync(path.join(lockDir, "owner"), "utf8").trim();
    const pid = Number(owner.split("-")[0]);
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

function lockOwnerIsDead(lockDir: string): boolean {
  const pid = lockOwnerPid(lockDir);
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error: any) {
    // ESRCH means the owning process no longer exists; EPERM (or any other
    // error) means it may still be alive, so never steal its lock.
    return error?.code === "ESRCH";
  }
}

const OWNERLESS_LOCK_GRACE_MS = 2_000;

function tryBreakStaleLock(lockDir: string, staleMs: number): boolean {
  try {
    const first = lstatSync(lockDir);
    const ageMs = Date.now() - first.mtimeMs;
    const ownerPid = lockOwnerPid(lockDir);
    const ownerDead = lockOwnerIsDead(lockDir);
    const ownerlessExpired = ownerPid === null && !existsSync(path.join(lockDir, "owner")) && ageMs > OWNERLESS_LOCK_GRACE_MS;
    const expired = ageMs > staleMs || ownerlessExpired;
    if (!expired && !ownerDead) return false;
    if (!expired && ownerDead) {
      // Confirm the owning PID is still the same dead process before removing
      // the lock directory (guards against a fresh lock replacing a stale one).
      if (lockOwnerPid(lockDir) !== ownerPid) return false;
    }
    const second = lstatSync(lockDir);
    if (!expired && second.mtimeMs !== first.mtimeMs) return false;
    const stale = `${lockDir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
    renameSync(lockDir, stale);
    rmSync(stale, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function acquireLockDir(lockDir: string, options: Required<Pick<FileLockOptions, "timeoutMs" | "retryMs" | "staleMs">>): { token: string; ownerWritten: boolean } {
  mkdirSync(path.dirname(lockDir), { recursive: true, mode: 0o700 });
  const started = Date.now();
  const token = `${process.pid}-${randomBytes(8).toString("hex")}`;
  while (true) {
    try {
      mkdirSync(lockDir);
      let ownerWritten = false;
      try {
        writeTextAtomic(path.join(lockDir, "owner"), `${token}\n`, { mode: 0o600, ensureDir: false, fsyncDir: false });
        ownerWritten = true;
      } catch {
        // fall back to unverified ownership for this lock
      }
      return { token, ownerWritten };
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      tryBreakStaleLock(lockDir, options.staleMs);
      if (Date.now() - started >= options.timeoutMs) {
        let owner = "missing";
        try {
          owner = readFileSync(path.join(lockDir, "owner"), "utf8").trim().slice(0, 80) || "empty";
        } catch {}
        throw new Error(`Timed out waiting for store lock: ${path.basename(lockDir)} (owner=${owner})`);
      }
      sleepSync(options.retryMs);
    }
  }
}

function releaseLockDir(lockDir: string, token: string, ownerWritten: boolean): void {
  try {
    if (ownerWritten) {
      const current = readFileSync(path.join(lockDir, "owner"), "utf8").trim();
      if (current !== token) return;
    }
    rmSync(lockDir, { recursive: true, force: true });
  } catch {
    // already released or lock was replaced
  }
}

function lockOptions(options?: FileLockOptions): Required<Pick<FileLockOptions, "timeoutMs" | "retryMs" | "staleMs">> {
  return {
    timeoutMs: options?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
    retryMs: options?.retryMs ?? DEFAULT_LOCK_RETRY_MS,
    staleMs: options?.staleMs ?? DEFAULT_LOCK_STALE_MS,
  };
}

/** Synchronous cross-process lock around read-modify-write store operations. */
export function withFileLockSync<T>(file: string, fn: () => T, options?: FileLockOptions): T {
  const lockDir = options?.lockDir ?? `${file}.lock`;
  const resolved = lockOptions(options);
  const handle = acquireLockDir(lockDir, resolved);
  try {
    return fn();
  } finally {
    releaseLockDir(lockDir, handle.token, handle.ownerWritten);
  }
}

/** Async cross-process lock around read-modify-write store operations. */
export async function withFileLockAsync<T>(file: string, fn: () => T | Promise<T>, options?: FileLockOptions): Promise<T> {
  const lockDir = options?.lockDir ?? `${file}.lock`;
  const resolved = lockOptions(options);
  mkdirSync(path.dirname(lockDir), { recursive: true, mode: 0o700 });
  const started = Date.now();
  const token = `${process.pid}-${randomBytes(8).toString("hex")}`;
  let ownerWritten = false;
  while (true) {
    try {
      mkdirSync(lockDir);
      try {
        writeTextAtomic(path.join(lockDir, "owner"), `${token}\n`, { mode: 0o600, ensureDir: false, fsyncDir: false });
        ownerWritten = true;
      } catch {
        // fall back to unverified ownership for this lock
      }
      break;
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      tryBreakStaleLock(lockDir, resolved.staleMs);
      if (Date.now() - started >= resolved.timeoutMs) {
        throw new Error(`Timed out waiting for store lock: ${path.basename(lockDir)}`);
      }
      await sleepAsync(resolved.retryMs);
    }
  }
  try {
    return await fn();
  } finally {
    releaseLockDir(lockDir, token, ownerWritten);
  }
}

/** Copy unknown/future top-level keys from a stored record (known keys excluded). */
export function unknownKeys(raw: Record<string, unknown>, known: Set<string>): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) extra[key] = raw[key];
  }
  return extra;
}
