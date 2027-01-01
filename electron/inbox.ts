/**
 * Quick Capture Inbox backend for Pi Nook.
 *
 * Pure Node (no Electron imports) so it can be unit-tested directly and reused
 * from the main process. Global storage lives in `<configRoot>/inbox.json`
 * where `configRoot` is `<config>/pi-nook` (the same root as themes/locales).
 *
 * Invariants:
 *  - the config dir is created/kept at 0700 and the file is atomic at 0600;
 *  - the file is bounded to 2 MB and 500 items;
 *  - corrupt files or malformed entries are ignored (never crash the app);
 *  - every write validates kinds, text/title/tags sizes, path fields and
 *    rejects high-confidence credential/secret material (no secrets stored);
 *  - no network, no shell, no raw HTML injection.
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { isPlainRecord, readJsonStore, unknownKeys, withFileLockSync } from "./safe-json-store.ts";

export const INBOX_SCHEMA_VERSION = 1;
export const INBOX_MAX_ITEMS = 500;
export const INBOX_MAX_TEXT_CHARS = 10000;
export const INBOX_MAX_TITLE_CHARS = 200;
export const INBOX_MAX_TAG_CHARS = 32;
export const INBOX_MAX_TAGS = 12;
export const INBOX_MAX_PATH_CHARS = 1024;
export const INBOX_MAX_FILE_BYTES = 2 * 1024 * 1024;

export const INBOX_KINDS = ["note", "task", "link", "idea", "snippet"] as const;
export const INBOX_SOURCES = ["quick-capture", "spotlight", "manual", "assistant", "routine", "cli", "api"] as const;

export type InboxKind = (typeof INBOX_KINDS)[number];
export type InboxSource = (typeof INBOX_SOURCES)[number];

export interface InboxItem {
  id: string;
  kind: InboxKind;
  text: string;
  title?: string;
  source: InboxSource;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  done: boolean;
  archived: boolean;
  sessionPath?: string;
  workspace?: string;
}

export interface InboxAddInput {
  kind?: unknown;
  text?: unknown;
  title?: unknown;
  source?: unknown;
  tags?: unknown;
  done?: unknown;
  archived?: unknown;
  sessionPath?: unknown;
  workspace?: unknown;
}

export interface InboxUpdateInput {
  kind?: unknown;
  text?: unknown;
  title?: unknown;
  source?: unknown;
  tags?: unknown;
  done?: unknown;
  archived?: unknown;
  sessionPath?: unknown;
  workspace?: unknown;
}

export interface InboxListFilter {
  kind?: InboxKind | "all";
  archived?: boolean | "all";
  done?: boolean | "all";
  query?: string;
}

export interface InboxCounts {
  total: number;
  /** Non-archived items (active inbox). */
  active: number;
  /** Non-archived and not done — used for the open badge. */
  open: number;
  archived: number;
  /** Non-archived done items (tasks completed). */
  done: number;
  byKind: Record<InboxKind, number>;
}

export interface InboxListResult {
  items: InboxItem[];
  counts: InboxCounts;
}

export interface InboxDeleteResult {
  removed: boolean;
  id: string;
}

export interface InboxClearArchivedResult {
  removed: number;
}

export type InboxErrorCode = "EINVAL" | "ENOENT" | "EFULL" | "ETOOLARGE" | "ESECRET" | "EIO";

export class InboxError extends Error {
  code: InboxErrorCode;
  constructor(message: string, code: InboxErrorCode = "EINVAL") {
    super(message);
    this.name = "InboxError";
    this.code = code;
  }
}

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const ADD_KEYS = new Set(["kind", "text", "title", "source", "tags", "done", "archived", "sessionPath", "workspace"]);
const UPDATE_KEYS = new Set(["kind", "text", "title", "source", "tags", "done", "archived", "sessionPath", "workspace"]);

/**
 * High-confidence credential patterns. Generic prose like "rotate the API key"
 * is allowed; assigned tokens/private keys are rejected so the Inbox never
 * becomes a plaintext secret store.
 */
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|password)\s*[:=]\s*["']?[A-Za-z0-9._+/=-]{12,}/i,
];

export function containsSecret(value: string): boolean {
  const text = String(value || "");
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

function assertNoSecrets(values: Array<string | undefined>): void {
  for (const value of values) {
    if (value && containsSecret(value)) {
      throw new InboxError("Inbox items must not contain secrets or credentials", "ESECRET");
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) throw new InboxError("Inbox config root is required", "EINVAL");
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new InboxError("Inbox config root is invalid", "EINVAL");
  return path.resolve(raw);
}

export function inboxFilePath(configRoot: string): string {
  return path.join(normalizeRoot(configRoot), "inbox.json");
}

function inboxDir(configRoot: string): string {
  return normalizeRoot(configRoot);
}

function normalizeId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id || !ID_RE.test(id)) throw new InboxError("Invalid inbox item id", "EINVAL");
  return id;
}

function normalizeKind(value: unknown, fallback?: InboxKind): InboxKind {
  if (value === undefined || value === null || value === "") {
    if (fallback) return fallback;
    throw new InboxError("Inbox item kind is required", "EINVAL");
  }
  if (typeof value !== "string" || !(INBOX_KINDS as readonly string[]).includes(value)) {
    throw new InboxError(`Invalid inbox kind (expected ${INBOX_KINDS.join(", ")})`, "EINVAL");
  }
  return value as InboxKind;
}

function normalizeSource(value: unknown): InboxSource {
  if (value === undefined || value === null || value === "") return "manual";
  if (typeof value !== "string" || !(INBOX_SOURCES as readonly string[]).includes(value)) {
    throw new InboxError(`Invalid inbox source (expected ${INBOX_SOURCES.join(", ")})`, "EINVAL");
  }
  return value as InboxSource;
}

function normalizeText(value: unknown): string {
  if (typeof value !== "string") throw new InboxError("Inbox item text is required", "EINVAL");
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text) throw new InboxError("Inbox item text is required", "EINVAL");
  if (text.length > INBOX_MAX_TEXT_CHARS) {
    throw new InboxError(`Inbox text is too long (max ${INBOX_MAX_TEXT_CHARS} chars)`, "EINVAL");
  }
  if (text.includes("\0")) throw new InboxError("Inbox text contains invalid characters", "EINVAL");
  return text;
}

function normalizeTitle(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new InboxError("Inbox title must be a string", "EINVAL");
  const title = value.replace(/\s+/g, " ").trim();
  if (!title) return undefined;
  if (title.length > INBOX_MAX_TITLE_CHARS) {
    throw new InboxError(`Inbox title is too long (max ${INBOX_MAX_TITLE_CHARS} chars)`, "EINVAL");
  }
  if (title.includes("\0")) throw new InboxError("Inbox title contains invalid characters", "EINVAL");
  return title;
}

function normalizeTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new InboxError("Inbox tags must be an array", "EINVAL");
  if (value.length > INBOX_MAX_TAGS) throw new InboxError(`Use at most ${INBOX_MAX_TAGS} tags`, "EINVAL");
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== "string") throw new InboxError("Inbox tags must be strings", "EINVAL");
    const tag = raw.replace(/^#+/, "").replace(/\s+/g, " ").trim();
    if (!tag) continue;
    if (tag.length > INBOX_MAX_TAG_CHARS) {
      throw new InboxError(`Inbox tag is too long (max ${INBOX_MAX_TAG_CHARS} chars)`, "EINVAL");
    }
    if (tag.includes("\0")) throw new InboxError("Inbox tag contains invalid characters", "EINVAL");
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length > INBOX_MAX_TAGS) throw new InboxError(`Use at most ${INBOX_MAX_TAGS} tags`, "EINVAL");
  }
  return tags;
}

function normalizeBool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw new InboxError("Inbox flags must be booleans", "EINVAL");
  return value;
}

function normalizePathField(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new InboxError(`Inbox ${field} must be a string`, "EINVAL");
  const raw = value.trim();
  if (!raw) return undefined;
  if (raw.includes("\0")) throw new InboxError(`Inbox ${field} is invalid`, "EINVAL");
  if (raw.length > INBOX_MAX_PATH_CHARS) throw new InboxError(`Inbox ${field} is too long`, "EINVAL");
  if (!path.isAbsolute(raw)) throw new InboxError(`Inbox ${field} must be an absolute path`, "EINVAL");
  if (raw.split(/[\\/]+/).includes("..")) throw new InboxError(`Inbox ${field} must not contain parent segments`, "EINVAL");
  return path.normalize(raw);
}

function assertKnownKeys(input: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new InboxError(`Unknown ${label} field: ${key}`, "EINVAL");
  }
}

function isValidIso(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  return Number.isFinite(Date.parse(value));
}

const INBOX_ITEM_EXTRA = Symbol("inboxItemExtra");
const INBOX_FILE_EXTRA = Symbol("inboxFileExtra");
const INBOX_FILE_META = Symbol("inboxFileMeta");
const INBOX_ITEM_KEYS = new Set([
  "id",
  "kind",
  "text",
  "title",
  "source",
  "tags",
  "createdAt",
  "updatedAt",
  "done",
  "archived",
  "sessionPath",
  "workspace",
]);
const INBOX_FILE_KEYS = new Set(["version", "items"]);

function getExtra(value: unknown, symbol: symbol): Record<string, unknown> | undefined {
  const extra = (value as any)?.[symbol];
  return isPlainRecord(extra) ? extra : undefined;
}

function attachExtra<T extends object>(target: T, symbol: symbol, extra: Record<string, unknown> | undefined): T {
  if (extra && Object.keys(extra).length > 0) {
    Object.defineProperty(target, symbol, { value: { ...extra }, enumerable: false, configurable: true });
  }
  return target;
}

function getFileMeta(items: InboxItem[]): { version: number; unsupportedVersion?: unknown } | undefined {
  const meta = (items as any)?.[INBOX_FILE_META];
  return isPlainRecord(meta) ? (meta as { version: number; unsupportedVersion?: unknown }) : undefined;
}

function attachFileMeta<T extends InboxItem[]>(items: T, meta: { version: number; unsupportedVersion?: unknown }): T {
  Object.defineProperty(items, INBOX_FILE_META, {
    value: { version: meta.version, ...(meta.unsupportedVersion !== undefined ? { unsupportedVersion: meta.unsupportedVersion } : {}) },
    enumerable: false,
    configurable: true,
  });
  return items;
}

function carryInboxFileMeta<T extends InboxItem[]>(source: InboxItem[], target: T): T {
  const extra = getExtra(source, INBOX_FILE_EXTRA);
  attachExtra(target, INBOX_FILE_EXTRA, extra);
  const meta = getFileMeta(source);
  if (meta) attachFileMeta(target, meta);
  return target;
}

function cloneItem(item: InboxItem): InboxItem {
  return attachExtra(
    {
      ...item,
      tags: [...item.tags],
    },
    INBOX_ITEM_EXTRA,
    getExtra(item, INBOX_ITEM_EXTRA),
  );
}

/** Lenient parser used only when reading the stored file: invalid entries are skipped. */
function assertInboxWritable(items: InboxItem[]): void {
  const meta = getFileMeta(items);
  if (meta && meta.unsupportedVersion !== undefined) {
    throw new InboxError(`Unsupported inbox store schema version ${String(meta.unsupportedVersion)}; refusing to overwrite`, "EINVAL");
  }
}

function parseStoredItem(raw: unknown): InboxItem | null {
  if (!isPlainObject(raw)) return null;
  try {
    const id = typeof raw.id === "string" && ID_RE.test(raw.id) ? raw.id : "";
    if (!id) return null;
    const kind = normalizeKind(raw.kind);
    const text = normalizeText(raw.text);
    const source = normalizeSource(raw.source);
    const title = normalizeTitle(raw.title);
    const tags = normalizeTags(Array.isArray(raw.tags) ? raw.tags : []);
    assertNoSecrets([text, title, ...tags]);
    const createdAt = isValidIso(raw.createdAt) ? new Date(raw.createdAt).toISOString() : new Date(0).toISOString();
    const updatedAt = isValidIso(raw.updatedAt) ? new Date(raw.updatedAt).toISOString() : createdAt;
    const item: InboxItem = {
      id,
      kind,
      text,
      source,
      tags,
      createdAt,
      updatedAt,
      done: raw.done === true,
      archived: raw.archived === true,
    };
    if (title) item.title = title;
    try {
      const sessionPath = normalizePathField(raw.sessionPath, "sessionPath");
      if (sessionPath) item.sessionPath = sessionPath;
    } catch {
      // ignore malformed optional path field
    }
    try {
      const workspace = normalizePathField(raw.workspace, "workspace");
      if (workspace) item.workspace = workspace;
    } catch {
      // ignore malformed optional path field
    }
    return attachExtra(item, INBOX_ITEM_EXTRA, unknownKeys(raw as Record<string, unknown>, INBOX_ITEM_KEYS));
  } catch {
    return null;
  }
}

function sortItems(items: InboxItem[]): InboxItem[] {
  return items.slice().sort((a, b) => {
    const created = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (created !== 0) return created;
    const updated = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (updated !== 0) return updated;
    return b.id.localeCompare(a.id);
  });
}

interface StoredInbox {
  version: number;
  items: InboxItem[];
}

function loadInbox(configRoot: string): StoredInbox {
  const file = inboxFilePath(configRoot);
  const result = readJsonStore(file, {
    maxBytes: INBOX_MAX_FILE_BYTES,
    validate: (raw) =>
      isPlainRecord(raw) &&
      (raw.items === undefined ||
        Array.isArray(raw.items) ||
        (raw.version !== undefined && raw.version !== INBOX_SCHEMA_VERSION)),
  });
  if (result.status !== "ok" || !isPlainRecord(result.raw)) return { version: INBOX_SCHEMA_VERSION, items: [] };
  const parsed = result.raw;
  const extra = unknownKeys(parsed, INBOX_FILE_KEYS);
  if (parsed.version !== undefined && parsed.version !== INBOX_SCHEMA_VERSION) {
    const items: InboxItem[] = attachExtra([], INBOX_FILE_EXTRA, extra);
    attachFileMeta(items, {
      version: INBOX_SCHEMA_VERSION,
      unsupportedVersion: parsed.version,
    });
    return { version: INBOX_SCHEMA_VERSION, items };
  }
  const list = Array.isArray(parsed.items) ? parsed.items : [];
  const items: InboxItem[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (items.length >= INBOX_MAX_ITEMS) break;
    const item = parseStoredItem(raw);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  attachExtra(items, INBOX_FILE_EXTRA, extra);
  attachFileMeta(items, { version: INBOX_SCHEMA_VERSION });
  return { version: INBOX_SCHEMA_VERSION, items };
}

function fsyncDirectory(dir: string): void {
  let fd = -1;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // best effort (some filesystems reject directory fsync)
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

function ensureInboxDir(configRoot: string): string {
  const dir = inboxDir(configRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  return dir;
}

function saveInbox(configRoot: string, items: InboxItem[], fileExtra?: Record<string, unknown>): void {
  const meta = getFileMeta(items);
  if (meta && meta.unsupportedVersion !== undefined) {
    throw new InboxError(`Unsupported inbox store schema version ${String(meta.unsupportedVersion)}; refusing to overwrite`, "EINVAL");
  }
  const dir = ensureInboxDir(configRoot);
  const file = path.join(dir, "inbox.json");
  const extra = fileExtra ?? getExtra(items, INBOX_FILE_EXTRA);
  const storedItems = items.slice(0, INBOX_MAX_ITEMS).map((item) => ({
    ...(getExtra(item, INBOX_ITEM_EXTRA) || {}),
    ...item,
  }));
  const body = JSON.stringify({ ...(extra || {}), version: INBOX_SCHEMA_VERSION, items: storedItems }, null, 2) + "\n";
  if (Buffer.byteLength(body, "utf8") > INBOX_MAX_FILE_BYTES) {
    throw new InboxError("Inbox store is too large", "ETOOLARGE");
  }
  const tmp = path.join(dir, `.inbox.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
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
    fsyncDirectory(dir);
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
    if (error instanceof InboxError) throw error;
    throw new InboxError("Could not write Inbox store", "EIO");
  }
}

function computeCounts(items: InboxItem[]): InboxCounts {
  const byKind: Record<InboxKind, number> = { note: 0, task: 0, link: 0, idea: 0, snippet: 0 };
  let active = 0;
  let open = 0;
  let archived = 0;
  let done = 0;
  for (const item of items) {
    if (item.archived) {
      archived += 1;
      continue;
    }
    active += 1;
    byKind[item.kind] += 1;
    if (item.done) done += 1;
    else open += 1;
  }
  return { total: items.length, active, open, archived, done, byKind };
}

export function countInboxItems(configRoot: string): InboxCounts {
  return computeCounts(loadInbox(configRoot).items);
}

export function listInbox(configRoot: string, filters: InboxListFilter = {}): InboxListResult {
  if (!isPlainObject(filters)) throw new InboxError("Inbox list filter must be an object", "EINVAL");
  const kindFilter = filters.kind === undefined ? "all" : filters.kind;
  if (kindFilter !== "all" && !(INBOX_KINDS as readonly string[]).includes(String(kindFilter))) {
    throw new InboxError("Invalid inbox kind filter", "EINVAL");
  }
  const archivedFilter = filters.archived === undefined ? false : filters.archived;
  if (archivedFilter !== "all" && typeof archivedFilter !== "boolean") {
    throw new InboxError("Invalid inbox archived filter", "EINVAL");
  }
  const doneFilter = filters.done === undefined ? "all" : filters.done;
  if (doneFilter !== "all" && typeof doneFilter !== "boolean") {
    throw new InboxError("Invalid inbox done filter", "EINVAL");
  }
  const query = typeof filters.query === "string" ? filters.query.trim().toLowerCase() : "";
  if (filters.query !== undefined && typeof filters.query !== "string") {
    throw new InboxError("Invalid inbox query filter", "EINVAL");
  }
  const tokens = query.split(/\s+/).filter(Boolean);

  const stored = loadInbox(configRoot);
  const counts = computeCounts(stored.items);
  const filtered = sortItems(
    stored.items.filter((item) => {
      if (archivedFilter !== "all" && item.archived !== archivedFilter) return false;
      if (doneFilter !== "all" && item.done !== doneFilter) return false;
      if (kindFilter !== "all" && item.kind !== kindFilter) return false;
      if (tokens.length) {
        const haystack = `${item.title || ""}\n${item.text}\n${item.tags.join(" ")}\n${item.kind}`.toLowerCase();
        if (!tokens.every((token) => haystack.includes(token))) return false;
      }
      return true;
    }),
  );
  return { items: filtered.map(cloneItem), counts };
}

function nextCreatedAt(items: InboxItem[]): string {
  let max = 0;
  for (const item of items) {
    const value = Date.parse(item.createdAt);
    if (Number.isFinite(value) && value > max) max = value;
    const updated = Date.parse(item.updatedAt);
    if (Number.isFinite(updated) && updated > max) max = updated;
  }
  return new Date(Math.max(Date.now(), max + 1)).toISOString();
}

function nextUpdatedAt(item: InboxItem): string {
  const prev = Date.parse(item.updatedAt);
  const now = Date.now();
  return new Date(Number.isFinite(prev) ? Math.max(now, prev + 1) : now).toISOString();
}

export function addInboxItem(configRoot: string, input: InboxAddInput): InboxItem {
  if (!isPlainObject(input)) throw new InboxError("Inbox item must be an object", "EINVAL");
  assertKnownKeys(input, ADD_KEYS, "inbox item");
  const kind = normalizeKind(input.kind);
  const text = normalizeText(input.text);
  const title = normalizeTitle(input.title);
  const source = normalizeSource(input.source);
  const tags = normalizeTags(input.tags);
  const done = normalizeBool(input.done, false);
  const archived = normalizeBool(input.archived, false);
  const sessionPath = normalizePathField(input.sessionPath, "sessionPath");
  const workspace = normalizePathField(input.workspace, "workspace");
  assertNoSecrets([text, title, ...tags]);

  return withFileLockSync(inboxFilePath(configRoot), () => {
  const stored = loadInbox(configRoot);
  assertInboxWritable(stored.items);
  if (stored.items.length >= INBOX_MAX_ITEMS) {
    throw new InboxError(`Inbox is full (max ${INBOX_MAX_ITEMS} items)`, "EFULL");
  }
  const existing = new Set(stored.items.map((item) => item.id));
  let id = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const candidate = `ibx_${randomBytes(8).toString("hex")}`;
    if (!existing.has(candidate)) {
      id = candidate;
      break;
    }
  }
  if (!id) throw new InboxError("Could not allocate inbox item id", "EIO");
  const timestamp = nextCreatedAt(stored.items);
  const item: InboxItem = {
    id,
    kind,
    text,
    source,
    tags,
    createdAt: timestamp,
    updatedAt: timestamp,
    done,
    archived,
  };
  if (title) item.title = title;
  if (sessionPath) item.sessionPath = sessionPath;
  if (workspace) item.workspace = workspace;
  stored.items.push(item);
  saveInbox(configRoot, stored.items);
  return cloneItem(item);
  });
}

export function updateInboxItem(configRoot: string, idInput: unknown, patch: InboxUpdateInput): InboxItem {
  const id = normalizeId(idInput);
  if (!isPlainObject(patch)) throw new InboxError("Inbox update must be an object", "EINVAL");
  assertKnownKeys(patch, UPDATE_KEYS, "inbox update");
  return withFileLockSync(inboxFilePath(configRoot), () => {
  const stored = loadInbox(configRoot);
  assertInboxWritable(stored.items);
  const index = stored.items.findIndex((item) => item.id === id);
  if (index < 0) throw new InboxError("Inbox item not found", "ENOENT");
  const current = stored.items[index];
  const next: InboxItem = cloneItem(current);
  if ("kind" in patch) next.kind = normalizeKind(patch.kind);
  if ("text" in patch) next.text = normalizeText(patch.text);
  if ("title" in patch) {
    const title = normalizeTitle(patch.title);
    if (title) next.title = title;
    else delete next.title;
  }
  if ("source" in patch) next.source = normalizeSource(patch.source);
  if ("tags" in patch) next.tags = normalizeTags(patch.tags);
  if ("done" in patch) next.done = normalizeBool(patch.done, current.done);
  if ("archived" in patch) next.archived = normalizeBool(patch.archived, current.archived);
  if ("sessionPath" in patch) {
    const sessionPath = normalizePathField(patch.sessionPath, "sessionPath");
    if (sessionPath) next.sessionPath = sessionPath;
    else delete next.sessionPath;
  }
  if ("workspace" in patch) {
    const workspace = normalizePathField(patch.workspace, "workspace");
    if (workspace) next.workspace = workspace;
    else delete next.workspace;
  }
  assertNoSecrets([next.text, next.title, ...next.tags]);
  next.updatedAt = nextUpdatedAt(current);
  stored.items[index] = next;
  saveInbox(configRoot, stored.items);
  return cloneItem(next);
  });
}

export function toggleInboxItem(configRoot: string, idInput: unknown, done?: unknown): InboxItem {
  const id = normalizeId(idInput);
  if (done !== undefined && typeof done !== "boolean") throw new InboxError("Inbox done flag must be a boolean", "EINVAL");
  return withFileLockSync(inboxFilePath(configRoot), () => {
  const stored = loadInbox(configRoot);
  assertInboxWritable(stored.items);
  const index = stored.items.findIndex((item) => item.id === id);
  if (index < 0) throw new InboxError("Inbox item not found", "ENOENT");
  const current = stored.items[index];
  const next = cloneItem(current);
  next.done = typeof done === "boolean" ? done : !current.done;
  next.updatedAt = nextUpdatedAt(current);
  stored.items[index] = next;
  saveInbox(configRoot, stored.items);
  return cloneItem(next);
  });
}

export function archiveInboxItem(configRoot: string, idInput: unknown, archived: unknown = true): InboxItem {
  const id = normalizeId(idInput);
  if (typeof archived !== "boolean") throw new InboxError("Inbox archived flag must be a boolean", "EINVAL");
  return withFileLockSync(inboxFilePath(configRoot), () => {
  const stored = loadInbox(configRoot);
  assertInboxWritable(stored.items);
  const index = stored.items.findIndex((item) => item.id === id);
  if (index < 0) throw new InboxError("Inbox item not found", "ENOENT");
  const current = stored.items[index];
  const next = cloneItem(current);
  next.archived = archived;
  next.updatedAt = nextUpdatedAt(current);
  stored.items[index] = next;
  saveInbox(configRoot, stored.items);
  return cloneItem(next);
  });
}

export function deleteInboxItem(configRoot: string, idInput: unknown): InboxDeleteResult {
  const id = normalizeId(idInput);
  return withFileLockSync(inboxFilePath(configRoot), () => {
  const stored = loadInbox(configRoot);
  assertInboxWritable(stored.items);
  const index = stored.items.findIndex((item) => item.id === id);
  if (index < 0) return { removed: false, id };
  stored.items.splice(index, 1);
  saveInbox(configRoot, stored.items);
  return { removed: true, id };
  });
}

export function clearArchivedInbox(configRoot: string): InboxClearArchivedResult {
  return withFileLockSync(inboxFilePath(configRoot), () => {
    const stored = loadInbox(configRoot);
    assertInboxWritable(stored.items);
    const kept = carryInboxFileMeta(
      stored.items,
      stored.items.filter((item) => !item.archived),
    );
    const removed = stored.items.length - kept.length;
    if (removed > 0) saveInbox(configRoot, kept);
    return { removed };
  });
}
