/**
 * Append-only Remote Access audit log.
 *
 * `<configRoot>/remote/audit.jsonl` (dir 0700, file 0600, bounded rotation to
 * `audit.jsonl.1`). Entries carry safe metadata only: device tokens, pairing
 * codes, passwords, API tokens and prompt/message bodies are deep-redacted or
 * rejected before writing. Corrupt lines are ignored on read. Pure Node.
 */
import { chmodSync, closeSync, constants as fsConstants, existsSync, fchmodSync, lstatSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import crypto from "node:crypto";
import {
  AUDIT_MAX_FILE_BYTES,
  MAX_REMOTE_ID_LENGTH,
  RemoteError,
  clampAuditLimit,
  isRemotePlatform,
  isValidAuditAction,
  redactSecretString,
  sanitizeAuditMeta,
  type RemoteAuditEntry,
  type RemoteAuditQuery,
  type RemoteAuditQueryResult,
  type RemoteAuditStats,
  type RemotePlatform,
} from "../src/lib/remote-spec.ts";
import { ensureRemoteDir, remoteAuditFile, remoteAuditRotatedFile } from "./remote-config.ts";

const AUDIT_ID_RE = /^aud-[a-z0-9-]{6,64}$/;
const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export interface AppendRemoteAuditInput {
  action: string;
  ok: boolean;
  platform?: RemotePlatform;
  deviceId?: string;
  errorCode?: string;
  meta?: Record<string, unknown>;
}

export interface RemoteAuditOptions {
  now?: () => number;
  randomBytes?: (size: number) => Buffer;
  maxFileBytes?: number;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeEntry(raw: unknown): RemoteAuditEntry | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== "string" || !AUDIT_ID_RE.test(raw.id)) return null;
  if (typeof raw.timestamp !== "string" || Number.isNaN(Date.parse(raw.timestamp))) return null;
  if (!isValidAuditAction(raw.action)) return null;
  if (typeof raw.ok !== "boolean") return null;
  const entry: RemoteAuditEntry = {
    id: raw.id,
    timestamp: raw.timestamp,
    action: raw.action,
    ok: raw.ok,
  };
  if (isRemotePlatform(raw.platform)) entry.platform = raw.platform;
  if (typeof raw.deviceId === "string" && raw.deviceId.trim() && raw.deviceId.length <= MAX_REMOTE_ID_LENGTH) {
    entry.deviceId = raw.deviceId.trim();
  }
  if (typeof raw.errorCode === "string" && ERROR_CODE_RE.test(raw.errorCode)) entry.errorCode = raw.errorCode;
  const meta = sanitizeAuditMeta(raw.meta);
  if (meta) entry.meta = meta;
  return entry;
}

function readFileEntries(file: string, maxFileBytes: number): RemoteAuditEntry[] {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) return [];
    const rawBytes = readFileSync(file);
    const bytes = rawBytes.length > maxFileBytes ? rawBytes.subarray(rawBytes.length - maxFileBytes) : rawBytes;
    const text = bytes.toString("utf8");
    const entries: RemoteAuditEntry[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = normalizeEntry(parsed);
      if (entry) entries.push(entry);
    }
    return entries;
  } catch {
    return [];
  }
}

function rotateIfNeeded(baseAgentDir: string, incomingBytes: number, maxFileBytes: number): void {
  const file = remoteAuditFile(baseAgentDir);
  let size = 0;
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) return;
    size = stat.size;
  } catch {
    return;
  }
  if (size <= 0 || size + incomingBytes <= maxFileBytes) return;
  const rotated = remoteAuditRotatedFile(baseAgentDir);
  try {
    if (existsSync(rotated)) unlinkSync(rotated);
  } catch {
    // best effort replacement
  }
  try {
    renameSync(file, rotated);
    try {
      chmodSync(rotated, 0o600);
    } catch {
      // best effort
    }
  } catch {
    // rotation failure must not block audit writes
  }
}

export function appendAudit(baseAgentDir: string, input: AppendRemoteAuditInput, options: RemoteAuditOptions = {}): RemoteAuditEntry {
  if (!isPlainObject(input)) throw new RemoteError("AUDIT_ERROR", "Invalid audit entry");
  if (!isValidAuditAction(input.action)) throw new RemoteError("AUDIT_ERROR", "Invalid audit action");
  if (typeof input.ok !== "boolean") throw new RemoteError("AUDIT_ERROR", "Audit entry requires ok boolean");
  const now = options.now ? options.now() : Date.now();
  const randomBytes = options.randomBytes || ((size: number) => crypto.randomBytes(size));
  const maxFileBytes = typeof options.maxFileBytes === "number" && Number.isFinite(options.maxFileBytes) && options.maxFileBytes >= 256
    ? Math.floor(options.maxFileBytes)
    : AUDIT_MAX_FILE_BYTES;
  const entry: RemoteAuditEntry = {
    id: `aud-${now.toString(36)}-${randomBytes(6).toString("hex")}`,
    timestamp: new Date(now).toISOString(),
    action: input.action,
    ok: input.ok,
  };
  if (isRemotePlatform(input.platform)) entry.platform = input.platform;
  if (typeof input.deviceId === "string" && input.deviceId.trim() && input.deviceId.length <= MAX_REMOTE_ID_LENGTH) {
    entry.deviceId = input.deviceId.trim();
  }
  if (typeof input.errorCode === "string" && ERROR_CODE_RE.test(input.errorCode)) entry.errorCode = input.errorCode;
  const meta = sanitizeAuditMeta(input.meta);
  if (meta) entry.meta = meta;
  const line = `${JSON.stringify(entry)}\n`;
  const lineBytes = Buffer.byteLength(line, "utf8");
  ensureRemoteDir(baseAgentDir);
  const file = remoteAuditFile(baseAgentDir);
  // Fail closed on symlink/non-regular audit files (consistent with read/rotate).
  try {
    const existing = lstatSync(file);
    if (existing.isSymbolicLink()) throw new RemoteError("AUDIT_ERROR", "Remote audit log must not be a symbolic link");
    if (!existing.isFile()) throw new RemoteError("AUDIT_ERROR", "Remote audit log must be a regular file");
  } catch (error: any) {
    if (error instanceof RemoteError) throw error;
    if (error?.code !== "ENOENT") throw new RemoteError("AUDIT_ERROR", "Remote audit log path is unsafe");
  }
  rotateIfNeeded(baseAgentDir, lineBytes, maxFileBytes);
  let fd: number | null = null;
  try {
    const openFlags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | (fsConstants.O_NOFOLLOW ?? 0);
    fd = openSync(file, openFlags, 0o600);
    writeFileSync(fd, line, { encoding: "utf8" });
    try {
      fchmodSync(fd, 0o600);
    } catch {
      // best effort on platforms without fchmod
    }
    closeSync(fd);
    fd = null;
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    throw error instanceof RemoteError ? error : new RemoteError("AUDIT_ERROR", "Failed to append Remote Access audit entry");
  }
  return entry;
}

export function queryAudit(
  baseAgentDir: string,
  query: RemoteAuditQuery = {},
  options: RemoteAuditOptions = {},
): RemoteAuditQueryResult {
  const maxFileBytes = typeof options.maxFileBytes === "number" && Number.isFinite(options.maxFileBytes) && options.maxFileBytes >= 256
    ? Math.floor(options.maxFileBytes)
    : AUDIT_MAX_FILE_BYTES;
  const limit = clampAuditLimit(query.limit);
  const actionFilter = typeof query.action === "string" && query.action.trim() ? query.action.trim() : null;
  const current = readFileEntries(remoteAuditFile(baseAgentDir), maxFileBytes);
  const rotated = readFileEntries(remoteAuditRotatedFile(baseAgentDir), maxFileBytes);
  const newestFirst = [...current].reverse().concat([...rotated].reverse());
  let filtered = actionFilter ? newestFirst.filter((entry) => entry.action === actionFilter) : newestFirst;
  if (query.before !== undefined && query.before !== null && String(query.before).trim()) {
    const before = String(query.before).trim();
    const index = filtered.findIndex((entry) => entry.id === before);
    if (index >= 0) {
      filtered = filtered.slice(index + 1);
    } else {
      const cursorMs = /^\d+$/.test(before) ? Number(before) : Date.parse(before);
      if (Number.isFinite(cursorMs)) {
        filtered = filtered.filter((entry) => Date.parse(entry.timestamp) < cursorMs);
      } else {
        filtered = [];
      }
    }
  }
  const hasMore = filtered.length > limit;
  const entries = filtered.slice(0, limit);
  return {
    entries,
    nextBefore: hasMore && entries.length > 0 ? entries[entries.length - 1].id : null,
    hasMore,
  };
}

export function auditStats(baseAgentDir: string, options: RemoteAuditOptions = {}): RemoteAuditStats {
  const maxFileBytes = typeof options.maxFileBytes === "number" && Number.isFinite(options.maxFileBytes) && options.maxFileBytes >= 256
    ? Math.floor(options.maxFileBytes)
    : AUDIT_MAX_FILE_BYTES;
  const files = [remoteAuditFile(baseAgentDir), remoteAuditRotatedFile(baseAgentDir)];
  let entries = 0;
  let failures = 0;
  let bytes = 0;
  for (const file of files) {
    try {
      const stat = statSync(file);
      bytes += stat.size;
    } catch {
      // missing rotated/current file
    }
    const fileEntries = readFileEntries(file, maxFileBytes);
    entries += fileEntries.length;
    for (const entry of fileEntries) if (!entry.ok) failures += 1;
  }
  return { entries, failures, bytes };
}

export function redactAuditSample(value: unknown): string {
  return redactSecretString(typeof value === "string" ? value : JSON.stringify(value));
}
