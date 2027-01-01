/**
 * Agentic IDE backend: workspace-guarded file operations, atomic saves,
 * persisted inline comments and reviewable edit proposals.
 *
 * Security invariants:
 *  - every path is resolved relative to a realpath-resolved workspace root;
 *    absolute paths, `..` segments, NUL bytes and symlinks escaping the
 *    workspace are rejected (write targets may not be symlinks at all);
 *  - saves are atomic (temp file in the same directory + fsync + rename) and
 *    never write outside the workspace;
 *  - proposals are held in memory and NEVER touch disk on creation; only an
 *    explicit `acceptProposal` (user Accept) writes, after re-validating the
 *    workspace containment and the base content hash. A stale proposal fails
 *    with ECONFLICT and leaves the file untouched.
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { isPlainRecord, readJsonStore, unknownKeys, withFileLockSync } from "./safe-json-store.ts";

export const IDE_MAX_READ_BYTES = 2 * 1024 * 1024;
export const IDE_MAX_WRITE_BYTES = 4 * 1024 * 1024;
export const IDE_MAX_TREE_FILES = 2000;
export const IDE_MAX_TREE_DEPTH = 8;
export const IDE_MAX_COMMENTS = 500;
export const IDE_MAX_COMMENT_CHARS = 4000;
export const IDE_MAX_COMMENTS_FILE_BYTES = 1024 * 1024;
export const IDE_MAX_PROPOSALS = 64;

const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "dist-electron", "release", "vendor", ".next", "coverage", ".cache", ".turbo"]);

export type IdeErrorCode = "EINVAL" | "ENOWORKSPACE" | "EESCAPE" | "ENOENT" | "EBINARY" | "ETOOLARGE" | "ECONFLICT" | "EIO";

export class IdeError extends Error {
  code: IdeErrorCode;
  constructor(message: string, code: IdeErrorCode = "EINVAL") {
    super(message);
    this.name = "IdeError";
    this.code = code;
  }
}

export interface IdeTreeEntry {
  path: string;
  name: string;
  type: "file" | "dir";
  depth: number;
  size?: number;
  tooLarge?: boolean;
}

export interface IdeTreeResult {
  workspaceRoot: string;
  entries: IdeTreeEntry[];
  truncated: boolean;
  fileCount: number;
}

export interface IdeFileReadResult {
  workspaceRoot: string;
  path: string;
  relativePath: string;
  name: string;
  size: number;
  mtimeMs: number;
  mtime: string;
  hash: string;
  text: string;
}

export interface IdeFileSaveResult {
  workspaceRoot: string;
  path: string;
  relativePath: string;
  name: string;
  size: number;
  mtimeMs: number;
  mtime: string;
  hash: string;
  created: boolean;
}

export interface IdeComment {
  id: string;
  workspaceRoot: string;
  filePath: string;
  line: number;
  anchor?: string;
  text: string;
  author: "user" | "agent";
  resolved?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface IdeProposal {
  id: string;
  workspaceRoot: string;
  filePath: string;
  baseHash: string | null;
  oldText: string;
  newText: string;
  title: string;
  source: "agent" | "inline-ai";
  createdAt: string;
  additions: number;
  deletions: number;
  isNewFile: boolean;
}

export interface IdeProposalInput {
  workspaceRoot: string;
  filePath: string;
  newText: string;
  oldText?: string;
  baseHash?: string | null;
  title?: string;
  source?: "agent" | "inline-ai";
}

export interface IdeProposalAcceptResult {
  ok: true;
  proposal: IdeProposal;
  file: IdeFileSaveResult;
}

export interface IdeChangedPayload {
  workspaceRoot: string;
  kind: "file" | "comments" | "proposals";
  filePath?: string;
  proposalId?: string;
}

function sha256(input: Buffer | string): string {
  return createHash("sha256").update(input).digest("hex");
}

function isInside(rootReal: string, candidate: string): boolean {
  return candidate === rootReal || candidate.startsWith(`${rootReal}${path.sep}`);
}

export function resolveWorkspaceRoot(workspaceRoot: unknown): string {
  const raw = typeof workspaceRoot === "string" ? workspaceRoot.trim() : "";
  if (!raw || raw.includes("\0")) throw new IdeError("Workspace root is required", "ENOWORKSPACE");
  let real: string;
  try {
    real = realpathSync(path.resolve(raw));
  } catch {
    throw new IdeError("Workspace directory not found", "ENOWORKSPACE");
  }
  let st;
  try {
    st = statSync(real);
  } catch {
    throw new IdeError("Workspace directory not found", "ENOWORKSPACE");
  }
  if (!st.isDirectory()) throw new IdeError("Workspace path is not a directory", "ENOWORKSPACE");
  return real;
}

/** Validate and normalize a workspace-relative file path (no traversal, no absolute, no NUL). */
export function normalizeWorkspaceRelativePath(input: unknown): string {
  if (typeof input !== "string") throw new IdeError("File path is required", "EINVAL");
  const raw = input.replace(/\\/g, "/").trim();
  if (!raw) throw new IdeError("File path is required", "EINVAL");
  if (raw.includes("\0")) throw new IdeError("Invalid file path", "EINVAL");
  if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) {
    throw new IdeError("Only workspace-relative paths are allowed", "EESCAPE");
  }
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (!parts.length) throw new IdeError("File path is required", "EINVAL");
  for (const part of parts) {
    if (part === "..") throw new IdeError("Path traversal is not allowed", "EESCAPE");
    if (part.includes("\0")) throw new IdeError("Invalid file path", "EINVAL");
  }
  return parts.join("/");
}

interface ResolvedTarget {
  rootReal: string;
  relativePath: string;
  absPath: string;
  realPath: string;
  exists: boolean;
}

function resolveReadTarget(workspaceRoot: unknown, relPath: unknown): ResolvedTarget {
  const rootReal = resolveWorkspaceRoot(workspaceRoot);
  const relativePath = normalizeWorkspaceRelativePath(relPath);
  const absPath = path.resolve(rootReal, relativePath);
  if (!isInside(rootReal, absPath) || absPath === rootReal) {
    throw new IdeError("File is outside the workspace", "EESCAPE");
  }
  if (!existsSync(absPath)) throw new IdeError(`File not found: ${relativePath}`, "ENOENT");
  let realPath: string;
  try {
    realPath = realpathSync(absPath);
  } catch {
    throw new IdeError(`File not found: ${relativePath}`, "ENOENT");
  }
  if (!isInside(rootReal, realPath) || realPath === rootReal) {
    throw new IdeError("File is outside the workspace", "EESCAPE");
  }
  let st;
  try {
    st = statSync(realPath);
  } catch {
    throw new IdeError(`File not found: ${relativePath}`, "ENOENT");
  }
  if (!st.isFile()) throw new IdeError("Not a regular file", "EINVAL");
  return { rootReal, relativePath, absPath, realPath, exists: true };
}

function resolveWriteTarget(workspaceRoot: unknown, relPath: unknown): ResolvedTarget {
  const rootReal = resolveWorkspaceRoot(workspaceRoot);
  const relativePath = normalizeWorkspaceRelativePath(relPath);
  const absPath = path.resolve(rootReal, relativePath);
  if (!isInside(rootReal, absPath) || absPath === rootReal) {
    throw new IdeError("File is outside the workspace", "EESCAPE");
  }
  const parent = path.dirname(absPath);
  let parentReal: string;
  try {
    parentReal = realpathSync(parent);
  } catch {
    throw new IdeError(`Directory not found: ${path.posix.dirname(relativePath)}`, "ENOENT");
  }
  if (!isInside(rootReal, parentReal)) {
    throw new IdeError("File is outside the workspace", "EESCAPE");
  }
  if (!statSync(parentReal).isDirectory()) throw new IdeError("Parent is not a directory", "EINVAL");
  let exists = false;
  let lst = null;
  try {
    lst = lstatSync(absPath);
    exists = true;
  } catch {
    exists = false;
  }
  if (lst) {
    if (lst.isSymbolicLink()) throw new IdeError("Refusing to write through a symlink", "EESCAPE");
    if (lst.isDirectory()) throw new IdeError("Target is a directory", "EINVAL");
    const realPath = realpathSync(absPath);
    if (!isInside(rootReal, realPath)) throw new IdeError("File is outside the workspace", "EESCAPE");
    return { rootReal, relativePath, absPath, realPath, exists: true };
  }
  // New file: the nearest existing parent is verified above; reject paths whose
  // existing ancestor resolves outside (e.g. symlinked directory).
  return { rootReal, relativePath, absPath, realPath: absPath, exists: false };
}

function hasBinaryNul(file: string): boolean {
  let fd = -1;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.allocUnsafe(8192);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    for (let index = 0; index < bytes; index++) {
      if (buffer[index] === 0) return true;
    }
    return false;
  } catch {
    return true;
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

export function listWorkspaceTree(workspaceRoot: unknown): IdeTreeResult {
  const rootReal = resolveWorkspaceRoot(workspaceRoot);
  const entries: IdeTreeEntry[] = [];
  let truncated = false;
  let fileCount = 0;
  const walk = (dir: string, relativeDir: string, depth: number) => {
    if (depth > IDE_MAX_TREE_DEPTH || truncated) return;
    let list;
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    list.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const item of list) {
      if (entries.length >= IDE_MAX_TREE_FILES) {
        truncated = true;
        return;
      }
      const name = item.name;
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        if (IGNORED_DIRS.has(name)) continue;
        const relative = relativeDir ? `${relativeDir}/${name}` : name;
        entries.push({ path: relative, name, type: "dir", depth });
        walk(path.join(dir, name), relative, depth + 1);
        continue;
      }
      if (!item.isFile()) continue;
      const relative = relativeDir ? `${relativeDir}/${name}` : name;
      const full = path.join(dir, name);
      let size = 0;
      try {
        size = statSync(full).size;
      } catch {
        continue;
      }
      if (hasBinaryNul(full)) continue;
      entries.push({ path: relative, name, type: "file", depth, size, ...(size > IDE_MAX_READ_BYTES ? { tooLarge: true } : {}) });
      fileCount += 1;
    }
  };
  walk(rootReal, "", 0);
  return { workspaceRoot: rootReal, entries, truncated, fileCount };
}

export function readWorkspaceText(workspaceRoot: unknown, relPath: unknown): IdeFileReadResult {
  const target = resolveReadTarget(workspaceRoot, relPath);
  const st = statSync(target.realPath);
  if (st.size > IDE_MAX_READ_BYTES) {
    throw new IdeError(`File is too large (max ${Math.round(IDE_MAX_READ_BYTES / 1024 / 1024)} MB)`, "ETOOLARGE");
  }
  if (hasBinaryNul(target.realPath)) throw new IdeError("Binary file — read-only", "EBINARY");
  const buffer = readFileSync(target.realPath);
  if (buffer.length > IDE_MAX_READ_BYTES) throw new IdeError("File is too large", "ETOOLARGE");
  const text = buffer.toString("utf8");
  return {
    workspaceRoot: target.rootReal,
    path: target.relativePath,
    relativePath: target.relativePath,
    name: path.posix.basename(target.relativePath),
    size: buffer.length,
    mtimeMs: st.mtimeMs,
    mtime: new Date(st.mtimeMs).toISOString(),
    hash: sha256(buffer),
    text,
  };
}

function fsyncDirectoryBestEffort(dir: string): void {
  let fd = -1;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // best-effort on platforms that forbid directory fsync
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

export function saveWorkspaceText(
  workspaceRoot: unknown,
  relPath: unknown,
  content: unknown,
  options: { expectedHash?: string | null } = {},
): IdeFileSaveResult {
  if (typeof content !== "string") throw new IdeError("File content must be a string", "EINVAL");
  if (content.includes("\0")) throw new IdeError("Binary content is not allowed", "EBINARY");
  const buffer = Buffer.from(content, "utf8");
  if (buffer.length > IDE_MAX_WRITE_BYTES) {
    throw new IdeError(`File is too large to save (max ${Math.round(IDE_MAX_WRITE_BYTES / 1024 / 1024)} MB)`, "ETOOLARGE");
  }
  const target = resolveWriteTarget(workspaceRoot, relPath);
  const expectedHash = options.expectedHash;
  let existingMode: number | null = null;
  let currentHash: string | null = null;
  if (target.exists) {
    const st = lstatSync(target.absPath);
    existingMode = st.mode & 0o777;
    const current = readFileSync(target.absPath);
    currentHash = sha256(current);
  }
  if (typeof expectedHash === "string" && expectedHash.length > 0) {
    if (!target.exists || currentHash !== expectedHash) {
      throw new IdeError("File changed on disk since it was opened. Reload before saving.", "ECONFLICT");
    }
  } else if (expectedHash === null) {
    if (target.exists) throw new IdeError("File already exists on disk.", "ECONFLICT");
  }

  const dir = path.dirname(target.absPath);
  const mode = existingMode ?? 0o644;
  const tmp = path.join(dir, `.${path.basename(target.absPath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd = -1;
  try {
    fd = openSync(tmp, "wx", mode);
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
      // ignore chmod failures; temp file was created with the mode
    }
    renameSync(tmp, target.absPath);
    fsyncDirectoryBestEffort(dir);
  } catch (error) {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
    if (error instanceof IdeError) throw error;
    throw new IdeError(`Could not save file: ${error instanceof Error ? error.message : String(error)}`, "EIO");
  }
  const st = statSync(target.absPath);
  return {
    workspaceRoot: target.rootReal,
    path: target.relativePath,
    relativePath: target.relativePath,
    name: path.posix.basename(target.relativePath),
    size: buffer.length,
    mtimeMs: st.mtimeMs,
    mtime: new Date(st.mtimeMs).toISOString(),
    hash: sha256(buffer),
    created: !target.exists,
  };
}

/* ------------------------------------------------------------------ */
/* Comments store                                                      */
/* ------------------------------------------------------------------ */

interface CommentsFile {
  version: 1;
  comments: IdeComment[];
  fileExtra?: Record<string, unknown>;
  unsupportedVersion?: unknown;
}

const COMMENTS_FILE_KEYS = new Set(["version", "comments"]);

function commentsDir(configRoot: string): string {
  return path.join(path.resolve(String(configRoot || "")), "ide");
}

function commentsPath(configRoot: string): string {
  return path.join(commentsDir(configRoot), "comments.json");
}

function normalizeAuthor(value: unknown, fallback: "user" | "agent"): "user" | "agent" {
  return value === "agent" || value === "user" ? value : fallback;
}

function normalizeLine(value: unknown): number {
  const line = Math.floor(Number(value));
  if (!Number.isFinite(line) || line < 1 || line > 1_000_000) throw new IdeError("Comment line must be a positive integer", "EINVAL");
  return line;
}

function normalizeCommentText(value: unknown): string {
  if (typeof value !== "string") throw new IdeError("Comment text is required", "EINVAL");
  const text = value.replace(/\0/g, "").trim();
  if (!text) throw new IdeError("Comment text is required", "EINVAL");
  if (text.length > IDE_MAX_COMMENT_CHARS) throw new IdeError(`Comment is too long (max ${IDE_MAX_COMMENT_CHARS} chars)`, "EINVAL");
  return text;
}

function loadComments(configRoot: string): CommentsFile {
  const file = commentsPath(configRoot);
  const result = readJsonStore(file, {
    maxBytes: IDE_MAX_COMMENTS_FILE_BYTES,
    validate: (raw) =>
      isPlainRecord(raw) &&
      (raw.comments === undefined || Array.isArray(raw.comments) || (raw.version !== undefined && raw.version !== 1)),
  });
  if (result.status !== "ok" || !isPlainRecord(result.raw)) return { version: 1, comments: [] };
  const parsed: any = result.raw;
  const fileExtra = unknownKeys(parsed, COMMENTS_FILE_KEYS);
  if (parsed.version !== undefined && parsed.version !== 1) {
    return { version: 1, comments: [], fileExtra, unsupportedVersion: parsed.version };
  }
  const list = Array.isArray(parsed?.comments) ? parsed.comments : [];
  const comments: IdeComment[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    try {
      const workspaceRoot = typeof item.workspaceRoot === "string" ? item.workspaceRoot : "";
      if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) continue;
      const filePath = normalizeWorkspaceRelativePath(item.filePath);
      const line = normalizeLine(item.line);
      const text = normalizeCommentText(item.text);
      const id = typeof item.id === "string" && item.id ? item.id : "";
      if (!id) continue;
      const comment: IdeComment = {
        id,
        workspaceRoot,
        filePath,
        line,
        text,
        author: normalizeAuthor(item.author, "user"),
        createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date(0).toISOString(),
      };
      if (typeof item.anchor === "string" && item.anchor.trim()) comment.anchor = item.anchor.trim().slice(0, 200);
      if (typeof item.updatedAt === "string") comment.updatedAt = item.updatedAt;
      if (typeof item.resolved === "boolean") comment.resolved = item.resolved;
      comments.push(comment);
    } catch {
      // skip malformed entries
    }
    if (comments.length >= IDE_MAX_COMMENTS) break;
  }
  return { version: 1, comments, fileExtra };
}

function saveComments(configRoot: string, data: CommentsFile): void {
  if (data.unsupportedVersion !== undefined) {
    throw new IdeError(`Unsupported comments store schema version ${String(data.unsupportedVersion)}; refusing to overwrite`, "EINVAL");
  }
  const dir = commentsDir(configRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // ignore chmod failures
  }
  const file = commentsPath(configRoot);
  const body = JSON.stringify({ ...(data.fileExtra || {}), version: 1, comments: data.comments.slice(0, IDE_MAX_COMMENTS) }, null, 2) + "\n";
  if (Buffer.byteLength(body, "utf8") > IDE_MAX_COMMENTS_FILE_BYTES) throw new IdeError("Comments store is too large", "ETOOLARGE");
  const tmp = path.join(dir, `.comments.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd = -1;
  try {
    fd = openSync(tmp, "wx", 0o600);
    const buf = Buffer.from(body, "utf8");
    let offset = 0;
    while (offset < buf.length) offset += writeSync(fd, buf, offset, buf.length - offset);
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    renameSync(tmp, file);
    try {
      chmodSync(file, 0o600);
    } catch {
      // ignore
    }
    fsyncDirectoryBestEffort(dir);
  } catch (error) {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw error;
  }
}

export function listIdeComments(configRoot: string, options: { workspaceRoot: unknown; filePath?: unknown }): IdeComment[] {
  const rootReal = resolveWorkspaceRoot(options.workspaceRoot);
  let filterPath: string | null = null;
  if (options.filePath !== undefined && options.filePath !== null && options.filePath !== "") {
    filterPath = normalizeWorkspaceRelativePath(options.filePath);
  }
  return loadComments(configRoot)
    .comments.filter((comment) => comment.workspaceRoot === rootReal && (!filterPath || comment.filePath === filterPath))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function addIdeComment(
  configRoot: string,
  input: { workspaceRoot: unknown; filePath: unknown; line: unknown; text: unknown; author?: unknown; anchor?: unknown },
): IdeComment {
  const target = resolveReadTarget(input.workspaceRoot, input.filePath);
  const line = normalizeLine(input.line);
  const text = normalizeCommentText(input.text);
  const author = normalizeAuthor(input.author, "user");
  return withFileLockSync(commentsPath(configRoot), () => {
    const data = loadComments(configRoot);
    if (data.comments.length >= IDE_MAX_COMMENTS) throw new IdeError("Maximum number of comments reached", "ETOOLARGE");
    const now = new Date().toISOString();
    const comment: IdeComment = {
      id: `comment-${randomUUID()}`,
      workspaceRoot: target.rootReal,
      filePath: target.relativePath,
      line,
      text,
      author,
      createdAt: now,
    };
    if (typeof input.anchor === "string" && input.anchor.trim()) comment.anchor = input.anchor.trim().slice(0, 200);
    data.comments.push(comment);
    saveComments(configRoot, data);
    return comment;
  });
}

export function updateIdeComment(
  configRoot: string,
  input: { id: unknown; text?: unknown; line?: unknown; resolved?: unknown },
): IdeComment {
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!id) throw new IdeError("Comment id is required", "EINVAL");
  return withFileLockSync(commentsPath(configRoot), () => {
    const data = loadComments(configRoot);
    const found = data.comments.find((comment) => comment.id === id);
    if (!found) throw new IdeError("Comment not found", "ENOENT");
    if (input.text !== undefined) found.text = normalizeCommentText(input.text);
    if (input.line !== undefined) found.line = normalizeLine(input.line);
    if (input.resolved !== undefined) {
      if (typeof input.resolved !== "boolean") throw new IdeError("resolved must be a boolean", "EINVAL");
      found.resolved = input.resolved;
    }
    found.updatedAt = new Date().toISOString();
    saveComments(configRoot, data);
    return found;
  });
}

export function deleteIdeComment(configRoot: string, input: { id: unknown }): { removed: boolean; id: string } {
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!id) throw new IdeError("Comment id is required", "EINVAL");
  return withFileLockSync(commentsPath(configRoot), () => {
    const data = loadComments(configRoot);
    const index = data.comments.findIndex((comment) => comment.id === id);
    if (index < 0) return { removed: false, id };
    data.comments.splice(index, 1);
    saveComments(configRoot, data);
    return { removed: true, id };
  });
}

/* ------------------------------------------------------------------ */
/* Diff summary                                                        */
/* ------------------------------------------------------------------ */

export function summarizeDiff(oldText: string, newText: string): { additions: number; deletions: number } {
  const a = String(oldText ?? "").split("\n");
  const b = String(newText ?? "").split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }
  return { additions: Math.max(0, endB - start + 1), deletions: Math.max(0, endA - start + 1) };
}

/* ------------------------------------------------------------------ */
/* Proposal service                                                    */
/* ------------------------------------------------------------------ */

export interface IdeServiceOptions {
  configRoot: string | (() => string);
  broadcast?: (channel: string, payload: unknown) => void;
}

export class IdeService {
  private readonly proposals = new Map<string, IdeProposal>();
  private readonly getConfigRoot: () => string;
  private readonly broadcast?: (channel: string, payload: unknown) => void;

  constructor(options: IdeServiceOptions) {
    this.getConfigRoot = typeof options.configRoot === "function" ? options.configRoot : () => options.configRoot as string;
    this.broadcast = options.broadcast;
  }

  private emit(changed: IdeChangedPayload): void {
    this.broadcast?.("ide:changed", changed);
  }

  listTree(workspaceRoot: unknown): IdeTreeResult {
    return listWorkspaceTree(workspaceRoot);
  }

  readFile(workspaceRoot: unknown, relPath: unknown): IdeFileReadResult {
    return readWorkspaceText(workspaceRoot, relPath);
  }

  saveFile(workspaceRoot: unknown, relPath: unknown, content: unknown, options: { expectedHash?: string | null } = {}): IdeFileSaveResult {
    const result = saveWorkspaceText(workspaceRoot, relPath, content, options);
    this.emit({ workspaceRoot: result.workspaceRoot, kind: "file", filePath: result.relativePath });
    return result;
  }

  listComments(workspaceRoot: unknown, filePath?: unknown): IdeComment[] {
    return listIdeComments(this.getConfigRoot(), { workspaceRoot, filePath });
  }

  addComment(input: { workspaceRoot: unknown; filePath: unknown; line: unknown; text: unknown; author?: unknown; anchor?: unknown }): IdeComment {
    const comment = addIdeComment(this.getConfigRoot(), input);
    this.emit({ workspaceRoot: comment.workspaceRoot, kind: "comments", filePath: comment.filePath });
    return comment;
  }

  updateComment(input: { id: unknown; text?: unknown; line?: unknown; resolved?: unknown }): IdeComment {
    const comment = updateIdeComment(this.getConfigRoot(), input);
    this.emit({ workspaceRoot: comment.workspaceRoot, kind: "comments", filePath: comment.filePath });
    return comment;
  }

  deleteComment(input: { id: unknown }): { removed: boolean; id: string } {
    const data = loadComments(this.getConfigRoot());
    const found = data.comments.find((comment) => comment.id === String(input?.id ?? ""));
    const result = deleteIdeComment(this.getConfigRoot(), input);
    if (result.removed && found) {
      this.emit({ workspaceRoot: found.workspaceRoot, kind: "comments", filePath: found.filePath });
    }
    return result;
  }

  createProposal(input: IdeProposalInput): IdeProposal {
    const target = resolveWriteTarget(input?.workspaceRoot, input?.filePath);
    if (typeof input?.newText !== "string") throw new IdeError("newText is required", "EINVAL");
    if (input.newText.includes("\0")) throw new IdeError("Binary content is not allowed", "EBINARY");
    if (Buffer.byteLength(input.newText, "utf8") > IDE_MAX_WRITE_BYTES) {
      throw new IdeError(`Proposed content is too large (max ${Math.round(IDE_MAX_WRITE_BYTES / 1024 / 1024)} MB)`, "ETOOLARGE");
    }
    if (input.oldText !== undefined && typeof input.oldText !== "string") throw new IdeError("oldText must be a string", "EINVAL");
    const oldText = typeof input.oldText === "string" ? input.oldText : "";
    if (oldText.includes("\0")) throw new IdeError("Binary content is not allowed", "EBINARY");
    if (Buffer.byteLength(oldText, "utf8") > IDE_MAX_WRITE_BYTES) throw new IdeError("oldText is too large", "ETOOLARGE");

    let currentText: string | null = null;
    let currentHash: string | null = null;
    if (target.exists) {
      const st = statSync(target.absPath);
      if (st.size > IDE_MAX_WRITE_BYTES) throw new IdeError("File is too large to propose an edit", "ETOOLARGE");
      const buffer = readFileSync(target.absPath);
      if (buffer.includes(0)) throw new IdeError("Binary file — cannot propose an edit", "EBINARY");
      currentText = buffer.toString("utf8");
      currentHash = sha256(buffer);
    }
    if (input.baseHash !== undefined && input.baseHash !== null) {
      if (typeof input.baseHash !== "string" || !currentHash || input.baseHash !== currentHash) {
        throw new IdeError("Stale base hash: the file changed since it was read.", "ECONFLICT");
      }
    }
    if (!target.exists) {
      if (oldText.length > 0) throw new IdeError("oldText cannot be matched because the file does not exist", "ECONFLICT");
      if (input.baseHash) throw new IdeError("Stale base hash: the file no longer exists.", "ECONFLICT");
    } else if (oldText.length > 0 && currentText !== null && !currentText.includes(oldText)) {
      throw new IdeError("oldText was not found in the current file", "ECONFLICT");
    }
    if (this.proposals.size >= IDE_MAX_PROPOSALS) {
      throw new IdeError("Too many pending edit proposals; resolve or reject some first.", "ETOOLARGE");
    }
    const before = oldText.length > 0 ? oldText : currentText ?? "";
    const summary = summarizeDiff(before, input.newText);
    const isNewFile = !target.exists;
    const proposal: IdeProposal = {
      id: `proposal-${randomUUID()}`,
      workspaceRoot: target.rootReal,
      filePath: target.relativePath,
      baseHash: currentHash,
      oldText,
      newText: input.newText,
      title: typeof input.title === "string" && input.title.trim() ? input.title.trim().slice(0, 200) : "",
      source: input.source === "inline-ai" ? "inline-ai" : "agent",
      createdAt: new Date().toISOString(),
      additions: summary.additions,
      deletions: summary.deletions,
      isNewFile,
    };
    this.proposals.set(proposal.id, proposal);
    this.broadcast?.("ide:proposal", { proposal });
    this.emit({ workspaceRoot: proposal.workspaceRoot, kind: "proposals", filePath: proposal.filePath, proposalId: proposal.id });
    return proposal;
  }

  listProposals(workspaceRoot?: unknown): IdeProposal[] {
    let filterRoot: string | null = null;
    if (workspaceRoot !== undefined && workspaceRoot !== null && workspaceRoot !== "") {
      filterRoot = resolveWorkspaceRoot(workspaceRoot);
    }
    return [...this.proposals.values()]
      .filter((proposal) => !filterRoot || proposal.workspaceRoot === filterRoot)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  getProposal(id: unknown): IdeProposal | null {
    const key = typeof id === "string" ? id : "";
    return this.proposals.get(key) || null;
  }

  rejectProposal(id: unknown): { removed: boolean; id: string } {
    const key = typeof id === "string" ? id : "";
    const proposal = this.proposals.get(key);
    if (!proposal) return { removed: false, id: key };
    this.proposals.delete(key);
    this.broadcast?.("ide:proposal", { proposal: null, removedId: key });
    this.emit({ workspaceRoot: proposal.workspaceRoot, kind: "proposals", filePath: proposal.filePath, proposalId: key });
    return { removed: true, id: key };
  }

  acceptProposal(id: unknown): IdeProposalAcceptResult {
    const key = typeof id === "string" ? id : "";
    const proposal = this.proposals.get(key);
    if (!proposal) throw new IdeError("Proposal not found or already resolved", "ENOENT");
    // Re-validate workspace containment and current file state right before any write.
    const target = resolveWriteTarget(proposal.workspaceRoot, proposal.filePath);
    if (target.rootReal !== proposal.workspaceRoot) throw new IdeError("Workspace changed since the proposal was created", "ECONFLICT");
    let currentText: string | null = null;
    let currentHash: string | null = null;
    if (target.exists) {
      const buffer = readFileSync(target.absPath);
      if (buffer.length > IDE_MAX_WRITE_BYTES) throw new IdeError("File is too large to apply this proposal", "ETOOLARGE");
      if (buffer.includes(0)) throw new IdeError("Binary file — cannot apply this proposal", "EBINARY");
      currentText = buffer.toString("utf8");
      currentHash = sha256(buffer);
    }
    if (proposal.baseHash === null) {
      if (target.exists) throw new IdeError("File already exists on disk; nothing was written.", "ECONFLICT");
    } else {
      if (!target.exists) throw new IdeError("File was removed since the proposal was created; nothing was written.", "ECONFLICT");
      if (currentHash !== proposal.baseHash) {
        throw new IdeError("File changed on disk since the proposal was created; nothing was written.", "ECONFLICT");
      }
    }
    let finalContent: string;
    if (proposal.baseHash === null) {
      finalContent = proposal.newText;
    } else if (proposal.oldText.length > 0) {
      const source = currentText ?? "";
      const index = source.indexOf(proposal.oldText);
      if (index < 0) throw new IdeError("Proposed change no longer applies to the file; nothing was written.", "ECONFLICT");
      finalContent = source.slice(0, index) + proposal.newText + source.slice(index + proposal.oldText.length);
    } else {
      finalContent = proposal.newText;
    }
    const saved = saveWorkspaceText(proposal.workspaceRoot, proposal.filePath, finalContent, {
      expectedHash: proposal.baseHash,
    });
    this.proposals.delete(key);
    this.broadcast?.("ide:proposal", { proposal: null, removedId: key });
    this.emit({ workspaceRoot: proposal.workspaceRoot, kind: "file", filePath: proposal.filePath });
    this.emit({ workspaceRoot: proposal.workspaceRoot, kind: "proposals", filePath: proposal.filePath, proposalId: key });
    return { ok: true, proposal, file: saved };
  }
}
