/**
 * Unsent composer prompt draft persistence.
 *
 * Pure schema/key/cap helpers plus a thin, failure-tolerant localStorage
 * adapter. Drafts are keyed by stable chat identity:
 *   - existing chat: `session:<session path>`
 *   - unsent new chat: `new:<normalized workspace path>`
 *
 * Storage payload (localStorage key `pi-nook-composer-drafts-v1`):
 *   { "version": 1, "drafts": { "<key>": { "text": string, "updatedAt": number } } }
 *
 * Caps: max 100 drafts, ~200 KB (100k UTF-16 chars) per draft and ~1 MB
 * (500k chars) total. Newest entries win when caps are exceeded.
 */

export const COMPOSER_DRAFTS_STORAGE_KEY = "pi-nook-composer-drafts-v1";
export const COMPOSER_DRAFTS_VERSION = 1;

export const MAX_COMPOSER_DRAFTS = 100;
export const MAX_COMPOSER_DRAFT_CHARS = 100_000;
export const MAX_COMPOSER_DRAFTS_TOTAL_CHARS = 500_000;
export const MAX_COMPOSER_DRAFT_KEY_CHARS = 512;

export interface ComposerDraftEntry {
  text: string;
  updatedAt: number;
}

export interface ComposerDraftsState {
  version: number;
  drafts: Record<string, ComposerDraftEntry>;
}

export interface ComposerDraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export function emptyComposerDrafts(): ComposerDraftsState {
  return { version: COMPOSER_DRAFTS_VERSION, drafts: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Normalize a workspace path for workspace-scoped new-chat draft keys. */
export function normalizeDraftWorkspace(cwd: string | null | undefined): string {
  let value = String(cwd ?? "").trim();
  if (!value) return "";
  value = value.replace(/\\/g, "/").replace(/\/+/g, "/");
  if (value.length > 1) value = value.replace(/\/+$/, "");
  return value || "/";
}

/** Validate and normalize a draft key; returns "" when the key is unusable. */
export function normalizeDraftKey(key: string | null | undefined): string {
  const value = String(key ?? "").trim();
  if (!value || value.length > MAX_COMPOSER_DRAFT_KEY_CHARS) return "";
  return value;
}

export function sessionDraftKey(sessionPath: string | null | undefined): string {
  const path = String(sessionPath ?? "").trim();
  if (!path) return "";
  return normalizeDraftKey(`session:${path}`);
}

export function newChatDraftKey(cwd: string | null | undefined): string {
  const workspace = normalizeDraftWorkspace(cwd);
  if (!workspace) return "";
  return normalizeDraftKey(`new:${workspace}`);
}

export function composerDraftKey(
  sessionPath: string | null | undefined,
  cwd?: string | null,
): string {
  const path = String(sessionPath ?? "").trim();
  if (path) return sessionDraftKey(path);
  return newChatDraftKey(cwd);
}

export function isSessionDraftKey(key: string | null | undefined): boolean {
  return normalizeDraftKey(key).startsWith("session:");
}

export function isNewChatDraftKey(key: string | null | undefined): boolean {
  return normalizeDraftKey(key).startsWith("new:");
}

function capDraftText(text: string): string {
  if (text.length <= MAX_COMPOSER_DRAFT_CHARS) return text;
  return text.slice(0, MAX_COMPOSER_DRAFT_CHARS);
}

/** Bound drafts by count, per-draft length and total length; newest win. */
export function pruneComposerDrafts(state: ComposerDraftsState): ComposerDraftsState {
  const entries = Object.entries(isRecord(state?.drafts) ? state.drafts : {})
    .map(([key, entry]) => {
      const normalizedKey = normalizeDraftKey(key);
      if (!normalizedKey) return null;
      if (!isRecord(entry)) return null;
      const rawText = typeof entry.text === "string" ? entry.text : "";
      if (!rawText.trim()) return null;
      const text = capDraftText(rawText);
      const updatedAt = Number.isFinite(entry.updatedAt) && Number(entry.updatedAt) >= 0 ? Number(entry.updatedAt) : 0;
      return { key: normalizedKey, text, updatedAt };
    })
    .filter((entry): entry is { key: string; text: string; updatedAt: number } => Boolean(entry))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));

  const drafts: Record<string, ComposerDraftEntry> = {};
  let kept = 0;
  let totalChars = 0;
  for (const entry of entries) {
    if (kept >= MAX_COMPOSER_DRAFTS) break;
    if (totalChars + entry.text.length > MAX_COMPOSER_DRAFTS_TOTAL_CHARS) continue;
    if (hasOwn(drafts, entry.key)) continue;
    drafts[entry.key] = { text: entry.text, updatedAt: entry.updatedAt };
    kept += 1;
    totalChars += entry.text.length;
  }
  return { version: COMPOSER_DRAFTS_VERSION, drafts };
}

/** Safe parse of persisted JSON. Any malformed/unknown payload yields empty state. */
export function parseComposerDrafts(raw: string | null | undefined): ComposerDraftsState {
  if (typeof raw !== "string" || !raw.trim()) return emptyComposerDrafts();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyComposerDrafts();
  }
  if (!isRecord(parsed)) return emptyComposerDrafts();
  if (parsed.version !== COMPOSER_DRAFTS_VERSION) return emptyComposerDrafts();
  if (!isRecord(parsed.drafts)) return emptyComposerDrafts();

  const drafts: Record<string, ComposerDraftEntry> = {};
  for (const [key, value] of Object.entries(parsed.drafts)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const normalizedKey = normalizeDraftKey(key);
    if (!normalizedKey || typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    if (typeof record.text !== "string") continue;
    if (!record.text.trim()) continue;
    const updatedAt =
      typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) && record.updatedAt >= 0
        ? record.updatedAt
        : 0;
    drafts[normalizedKey] = { text: capDraftText(record.text), updatedAt };
  }
  return pruneComposerDrafts({ version: COMPOSER_DRAFTS_VERSION, drafts });
}

export function getComposerDraft(state: ComposerDraftsState, key: string | null | undefined): string {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return "";
  const entry = state?.drafts?.[normalizedKey];
  return entry && typeof entry.text === "string" ? entry.text : "";
}

export function setComposerDraft(
  state: ComposerDraftsState,
  key: string | null | undefined,
  rawText: string,
  now: number = Date.now(),
): ComposerDraftsState {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return state;
  const text = typeof rawText === "string" ? rawText : String(rawText ?? "");
  if (!text.trim()) return removeComposerDraft(state, normalizedKey);
  const updatedAt = Number.isFinite(now) && now >= 0 ? now : Date.now();
  const drafts: Record<string, ComposerDraftEntry> = {};
  for (const [entryKey, entry] of Object.entries(state?.drafts || {})) {
    if (entryKey === normalizedKey) continue;
    drafts[entryKey] = { ...entry };
  }
  drafts[normalizedKey] = { text: capDraftText(text), updatedAt };
  return pruneComposerDrafts({ version: COMPOSER_DRAFTS_VERSION, drafts });
}

export function removeComposerDraft(state: ComposerDraftsState, key: string | null | undefined): ComposerDraftsState {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey || !state?.drafts || !hasOwn(state.drafts, normalizedKey)) return state;
  const drafts: Record<string, ComposerDraftEntry> = {};
  for (const [entryKey, entry] of Object.entries(state.drafts)) {
    if (entryKey === normalizedKey) continue;
    drafts[entryKey] = { ...entry };
  }
  return { version: COMPOSER_DRAFTS_VERSION, drafts };
}

/**
 * Move a draft to a new identity (e.g. new chat -> materialized session).
 * The source key is always removed; target wins if it is at least as new.
 */
export function migrateComposerDraft(
  state: ComposerDraftsState,
  fromKey: string | null | undefined,
  toKey: string | null | undefined,
  now: number = Date.now(),
): ComposerDraftsState {
  const from = normalizeDraftKey(fromKey);
  const to = normalizeDraftKey(toKey);
  if (!from || !to || from === to) return state;
  if (!state?.drafts || !hasOwn(state.drafts, from)) return state;
  const source = state.drafts[from];
  if (!source || typeof source.text !== "string" || !source.text.trim()) {
    return removeComposerDraft(state, from);
  }
  const target = hasOwn(state.drafts, to) ? state.drafts[to] : null;
  const sourceUpdatedAt = Number.isFinite(source.updatedAt) && source.updatedAt >= 0 ? source.updatedAt : 0;
  const targetUpdatedAt = target && Number.isFinite(target.updatedAt) && target.updatedAt >= 0 ? target.updatedAt : 0;
  const normalizedNow = Number.isFinite(now) && now >= 0 ? now : Date.now();
  const drafts: Record<string, ComposerDraftEntry> = {};
  for (const [key, entry] of Object.entries(state.drafts)) {
    if (key === from || key === to) continue;
    drafts[key] = { ...entry };
  }
  if (!target || sourceUpdatedAt >= targetUpdatedAt) {
    drafts[to] = { text: capDraftText(source.text), updatedAt: Math.max(normalizedNow, sourceUpdatedAt) };
  } else {
    drafts[to] = { ...target };
  }
  return pruneComposerDrafts({ version: COMPOSER_DRAFTS_VERSION, drafts });
}

/** Remove session drafts for deleted chats; new-chat workspace drafts are kept. */
export function pruneDeletedSessionDrafts(
  state: ComposerDraftsState,
  deletedSessionPaths: Iterable<string>,
): ComposerDraftsState {
  let next = state;
  for (const sessionPath of deletedSessionPaths) {
    const key = sessionDraftKey(sessionPath);
    if (key) next = removeComposerDraft(next, key);
  }
  return next;
}

// --- localStorage adapter (failure-tolerant) --------------------------------

function resolveStorage(storage?: ComposerDraftStorage | null): ComposerDraftStorage | null {
  if (storage !== undefined) return storage;
  try {
    const candidate = (globalThis as { localStorage?: ComposerDraftStorage }).localStorage;
    return candidate || null;
  } catch {
    return null;
  }
}

export function readComposerDrafts(storage?: ComposerDraftStorage | null): ComposerDraftsState {
  const store = resolveStorage(storage);
  if (!store) return emptyComposerDrafts();
  try {
    return parseComposerDrafts(store.getItem(COMPOSER_DRAFTS_STORAGE_KEY));
  } catch {
    return emptyComposerDrafts();
  }
}

export function writeComposerDrafts(
  state: ComposerDraftsState,
  storage?: ComposerDraftStorage | null,
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(pruneComposerDrafts(state)));
    return true;
  } catch {
    return false;
  }
}

export function readStoredComposerDraft(
  key: string | null | undefined,
  storage?: ComposerDraftStorage | null,
): string {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return "";
  return getComposerDraft(readComposerDrafts(storage), normalizedKey);
}

export function writeStoredComposerDraft(
  key: string | null | undefined,
  text: string,
  now: number = Date.now(),
  storage?: ComposerDraftStorage | null,
): void {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return;
  const state = readComposerDrafts(storage);
  const next = setComposerDraft(state, normalizedKey, text, now);
  if (next === state) return;
  writeComposerDrafts(next, storage);
}

export function clearStoredComposerDraft(
  key: string | null | undefined,
  storage?: ComposerDraftStorage | null,
): void {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return;
  const state = readComposerDrafts(storage);
  const next = removeComposerDraft(state, normalizedKey);
  if (next === state) return;
  writeComposerDrafts(next, storage);
}

export function migrateStoredComposerDraft(
  fromKey: string | null | undefined,
  toKey: string | null | undefined,
  now: number = Date.now(),
  storage?: ComposerDraftStorage | null,
): void {
  const from = normalizeDraftKey(fromKey);
  const to = normalizeDraftKey(toKey);
  if (!from || !to || from === to) return;
  const state = readComposerDrafts(storage);
  const next = migrateComposerDraft(state, from, to, now);
  if (next === state) return;
  writeComposerDrafts(next, storage);
}

export function pruneDeletedStoredDrafts(
  deletedSessionPaths: Iterable<string>,
  storage?: ComposerDraftStorage | null,
): void {
  const paths = Array.from(deletedSessionPaths);
  if (paths.length === 0) return;
  const state = readComposerDrafts(storage);
  const next = pruneDeletedSessionDrafts(state, paths);
  if (next === state) return;
  writeComposerDrafts(next, storage);
}
