/**
 * Focus Sessions backend for Pi Nook.
 *
 * Pure Node (no Electron imports) so it can be unit-tested directly with an
 * injected clock and reused from the main process. Storage lives at
 * `<configRoot>/focus-sessions.json` where `configRoot` is `<config>/pi-nook`
 * (the same root as inbox/routines/locales/themes).
 *
 * Invariants:
 *  - config dir is created/kept at 0700, the file is atomic at 0600 (same-dir
 *    temp + fsync + rename + dir fsync);
 *  - the store is bounded to 1 MB and 200 history entries; corrupt files or
 *    malformed entries fall back safely (never crash the app);
 *  - timers are timestamp-based (startedAt/endsAt/pausedAt/pausedTotalMs), so
 *    setInterval drift and app restarts never lose elapsed time;
 *  - no prompt bodies, messages or credentials are stored; high-confidence
 *    secret patterns are rejected and labels are length-bounded.
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { readJsonStore, unknownKeys, withFileLockSync } from "./safe-json-store.ts";

export const FOCUS_SCHEMA_VERSION = 1;
export const FOCUS_MAX_HISTORY = 200;
export const FOCUS_MAX_FILE_BYTES = 1024 * 1024;
export const FOCUS_MIN_MINUTES = 5;
export const FOCUS_MAX_MINUTES = 180;
export const FOCUS_DEFAULT_MINUTES = 25;
export const FOCUS_DEFAULT_BREAK_MINUTES = 5;
export const FOCUS_MIN_BREAK_MINUTES = 1;
export const FOCUS_MAX_BREAK_MINUTES = 60;
export const FOCUS_LABEL_MAX_CHARS = 120;
export const FOCUS_ID_FIELD_MAX_CHARS = 120;
export const FOCUS_PATH_MAX_CHARS = 1024;

export const FOCUS_PHASES = ["focus", "short_break", "long_break"] as const;
export type FocusPhase = (typeof FOCUS_PHASES)[number];

export type FocusErrorCode = "EINVAL" | "EBUSY" | "ENOENT" | "EFULL" | "ETOOLARGE" | "ESECRET" | "EIO";

export class FocusError extends Error {
  code: FocusErrorCode;
  constructor(message: string, code: FocusErrorCode = "EINVAL") {
    super(message);
    this.name = "FocusError";
    this.code = code;
  }
}

export interface FocusActiveRecord {
  id: string;
  label?: string;
  taskId?: string;
  plannedMinutes: number;
  breakMinutes: number;
  startedAt: number;
  endsAt: number;
  pausedAt?: number;
  pausedTotalMs: number;
  phase: FocusPhase;
  sessionPath?: string;
}

export interface FocusActiveView extends FocusActiveRecord {
  remainingMs: number;
  elapsedMs: number;
  totalMs: number;
  paused: boolean;
  expired: boolean;
}

export interface FocusHistoryEntry {
  id: string;
  label?: string;
  taskId?: string;
  sessionPath?: string;
  startedAt: number;
  endedAt: number;
  plannedMinutes: number;
  actualMinutes: number;
  completed: boolean;
  phase: FocusPhase;
  breakMinutes?: number;
}

export interface FocusStats {
  now: number;
  todaySessions: number;
  todayMinutes: number;
  weekSessions: number;
  weekMinutes: number;
  totalSessions: number;
  totalMinutes: number;
  streakDays: number;
  abandoned: number;
  abandonedToday: number;
}

export interface FocusSnapshot {
  now: number;
  active: FocusActiveView | null;
  history: FocusHistoryEntry[];
  stats: FocusStats;
}

export interface FocusMutationResult extends FocusSnapshot {
  finalized?: FocusHistoryEntry | null;
  completed?: boolean;
  breakMinutes?: number;
}

export interface FocusStartInput {
  label?: unknown;
  taskId?: unknown;
  plannedMinutes?: unknown;
  breakMinutes?: unknown;
  sessionPath?: unknown;
}

export interface FocusFinishInput {
  completed?: unknown;
}

export interface FocusBreakInput {
  label?: unknown;
  taskId?: unknown;
  breakMinutes?: unknown;
  long?: unknown;
  sessionPath?: unknown;
}

export interface FocusHistoryQuery {
  limit?: unknown;
}

export interface FocusStatsOptions {
  now?: unknown;
}

interface StoredFocus {
  version: number;
  active?: FocusActiveRecord;
  history: FocusHistoryEntry[];
  fileExtra?: Record<string, unknown>;
  fileVersion?: number;
  unsupportedVersion?: unknown;
}

const FOCUS_FILE_KEYS = new Set(["version", "active", "history"]);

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

export function containsFocusSecret(value: string): boolean {
  const text = String(value || "");
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) throw new FocusError("Focus config root is required", "EINVAL");
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new FocusError("Focus config root is invalid", "EINVAL");
  return path.resolve(raw);
}

export function focusFilePath(configRoot: string): string {
  return path.join(normalizeRoot(configRoot), "focus-sessions.json");
}

function assertKnownKeys(input: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new FocusError(`Unknown ${label} field: ${key}`, "EINVAL");
  }
}

function normalizeOptionalText(value: unknown, field: string, maxChars: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new FocusError(`Focus ${field} must be a string`, "EINVAL");
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  if (text.includes("\0")) throw new FocusError(`Focus ${field} contains invalid characters`, "EINVAL");
  if (containsFocusSecret(text)) throw new FocusError("Focus session fields must not contain secrets or credentials", "ESECRET");
  if (text.length > maxChars) throw new FocusError(`Focus ${field} is too long (max ${maxChars} chars)`, "EINVAL");
  return text;
}

function normalizeOptionalPath(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new FocusError("Focus sessionPath must be a string", "EINVAL");
  const raw = value.trim();
  if (!raw) return undefined;
  if (raw.includes("\0")) throw new FocusError("Focus sessionPath is invalid", "EINVAL");
  if (containsFocusSecret(raw)) throw new FocusError("Focus session fields must not contain secrets or credentials", "ESECRET");
  if (raw.length > FOCUS_PATH_MAX_CHARS) throw new FocusError("Focus sessionPath is too long", "EINVAL");
  if (!path.isAbsolute(raw)) throw new FocusError("Focus sessionPath must be an absolute path", "EINVAL");
  if (raw.split(/[\\/]+/).includes("..")) throw new FocusError("Focus sessionPath must not contain parent segments", "EINVAL");
  return path.normalize(raw);
}

function normalizeMinutes(value: unknown, fallback: number, min: number, max: number, field: string): number {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new FocusError(`Focus ${field} must be an integer`, "EINVAL");
  }
  if (value < min || value > max) {
    throw new FocusError(`Focus ${field} must be between ${min} and ${max} minutes`, "EINVAL");
  }
  return value;
}

function normalizeBoolean(value: unknown, fallback: boolean, field: string): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw new FocusError(`Focus ${field} must be a boolean`, "EINVAL");
  return value;
}

function newId(): string {
  return `foc_${randomBytes(8).toString("hex")}`;
}

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFocusPhase(value: unknown): value is FocusPhase {
  return typeof value === "string" && (FOCUS_PHASES as readonly string[]).includes(value);
}

function validId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!id || id.length > 80 || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  return id;
}

function parseActiveRecord(raw: unknown): FocusActiveRecord | null {
  if (!isPlainObject(raw)) return null;
  try {
    const id = validId(raw.id);
    if (!id) return null;
    if (!isFocusPhase(raw.phase)) return null;
    if (!isFiniteTimestamp(raw.startedAt) || !isFiniteTimestamp(raw.endsAt)) return null;
    if (!isFiniteTimestamp(raw.pausedTotalMs)) return null;
    if (raw.pausedAt !== undefined && !isFiniteTimestamp(raw.pausedAt)) return null;
    if (typeof raw.plannedMinutes !== "number" || !Number.isInteger(raw.plannedMinutes)) return null;
    if (raw.plannedMinutes < 1 || raw.plannedMinutes > FOCUS_MAX_MINUTES) return null;
    const breakMinutes =
      typeof raw.breakMinutes === "number" && Number.isInteger(raw.breakMinutes) && raw.breakMinutes >= 1 && raw.breakMinutes <= FOCUS_MAX_BREAK_MINUTES
        ? raw.breakMinutes
        : FOCUS_DEFAULT_BREAK_MINUTES;
    const label = normalizeOptionalText(raw.label, "label", FOCUS_LABEL_MAX_CHARS);
    const taskId = normalizeOptionalText(raw.taskId, "taskId", FOCUS_ID_FIELD_MAX_CHARS);
    const sessionPath = normalizeOptionalPath(raw.sessionPath);
    const record: FocusActiveRecord = {
      id,
      plannedMinutes: raw.plannedMinutes,
      breakMinutes,
      startedAt: raw.startedAt,
      endsAt: raw.endsAt,
      pausedTotalMs: raw.pausedTotalMs,
      phase: raw.phase,
    };
    if (raw.pausedAt !== undefined) record.pausedAt = raw.pausedAt as number;
    if (label) record.label = label;
    if (taskId) record.taskId = taskId;
    if (sessionPath) record.sessionPath = sessionPath;
    return record;
  } catch {
    return null;
  }
}

function parseHistoryEntry(raw: unknown): FocusHistoryEntry | null {
  if (!isPlainObject(raw)) return null;
  try {
    const id = validId(raw.id);
    if (!id) return null;
    if (!isFocusPhase(raw.phase)) return null;
    if (!isFiniteTimestamp(raw.startedAt) || !isFiniteTimestamp(raw.endedAt)) return null;
    if (typeof raw.plannedMinutes !== "number" || !Number.isFinite(raw.plannedMinutes) || raw.plannedMinutes < 0) return null;
    if (typeof raw.actualMinutes !== "number" || !Number.isFinite(raw.actualMinutes) || raw.actualMinutes < 0) return null;
    if (typeof raw.completed !== "boolean") return null;
    const label = normalizeOptionalText(raw.label, "label", FOCUS_LABEL_MAX_CHARS);
    const taskId = normalizeOptionalText(raw.taskId, "taskId", FOCUS_ID_FIELD_MAX_CHARS);
    const sessionPath = normalizeOptionalPath(raw.sessionPath);
    const entry: FocusHistoryEntry = {
      id,
      startedAt: raw.startedAt,
      endedAt: raw.endedAt,
      plannedMinutes: raw.plannedMinutes,
      actualMinutes: raw.actualMinutes,
      completed: raw.completed,
      phase: raw.phase,
    };
    if (label) entry.label = label;
    if (taskId) entry.taskId = taskId;
    if (sessionPath) entry.sessionPath = sessionPath;
    if (typeof raw.breakMinutes === "number" && Number.isFinite(raw.breakMinutes) && raw.breakMinutes >= 0) {
      entry.breakMinutes = raw.breakMinutes;
    }
    return entry;
  } catch {
    return null;
  }
}

function sortHistory(entries: FocusHistoryEntry[]): FocusHistoryEntry[] {
  return entries.slice().sort((a, b) => b.endedAt - a.endedAt || b.startedAt - a.startedAt || b.id.localeCompare(a.id));
}

function loadFocus(configRoot: string): StoredFocus {
  const empty: StoredFocus = { version: FOCUS_SCHEMA_VERSION, history: [] };
  const file = focusFilePath(configRoot);
  const result = readJsonStore(file, {
    maxBytes: FOCUS_MAX_FILE_BYTES,
    validate: (raw) =>
      isPlainObject(raw) &&
      (Array.isArray(raw.history) || (raw.version !== undefined && raw.version !== FOCUS_SCHEMA_VERSION)),
  });
  if (result.status !== "ok" || !isPlainObject(result.raw)) return empty;
  const parsed = result.raw;
  const fileExtra = unknownKeys(parsed, FOCUS_FILE_KEYS);
  if (!Array.isArray(parsed.history)) {
    if (parsed.version !== undefined && parsed.version !== FOCUS_SCHEMA_VERSION) {
      return {
        version: FOCUS_SCHEMA_VERSION,
        history: [],
        fileExtra,
        unsupportedVersion: parsed.version,
        ...(typeof parsed.version === "number" ? { fileVersion: parsed.version } : {}),
      };
    }
    return empty;
  }
  if (parsed.version !== undefined && parsed.version !== FOCUS_SCHEMA_VERSION) {
    return {
      version: FOCUS_SCHEMA_VERSION,
      history: [],
      fileExtra,
      unsupportedVersion: parsed.version,
      ...(typeof parsed.version === "number" ? { fileVersion: parsed.version } : {}),
    };
  }
  if (parsed.version === undefined) {
    return { version: FOCUS_SCHEMA_VERSION, history: [], fileExtra };
  }
  const active = parsed.active !== undefined ? parseActiveRecord(parsed.active) || undefined : undefined;
  const rawHistory = Array.isArray(parsed.history) ? parsed.history : [];
  const history: FocusHistoryEntry[] = [];
  const seen = new Set<string>();
  for (const raw of rawHistory) {
    if (history.length >= FOCUS_MAX_HISTORY) break;
    const entry = parseHistoryEntry(raw);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    history.push(entry);
  }
  return {
    version: FOCUS_SCHEMA_VERSION,
    ...(active ? { active } : {}),
    history: sortHistory(history),
    fileExtra,
    fileVersion: FOCUS_SCHEMA_VERSION,
  };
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

function ensureFocusDir(configRoot: string): string {
  const dir = normalizeRoot(configRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  return dir;
}

function saveFocus(configRoot: string, state: StoredFocus): void {
  if (state.unsupportedVersion !== undefined) {
    throw new FocusError(`Unsupported focus store schema version ${String(state.unsupportedVersion)}; refusing to overwrite`, "EINVAL");
  }
  const dir = ensureFocusDir(configRoot);
  const file = path.join(dir, "focus-sessions.json");
  let history = sortHistory(state.history).slice(0, FOCUS_MAX_HISTORY);
  const fileVersion = typeof state.fileVersion === "number" ? state.fileVersion : FOCUS_SCHEMA_VERSION;
  const buildBody = () =>
    `${JSON.stringify(
      {
        ...(state.fileExtra || {}),
        version: fileVersion,
        ...(state.active ? { active: state.active } : {}),
        history,
      },
      null,
      2,
    )}\n`;
  let body = buildBody();
  while (Buffer.byteLength(body, "utf8") > FOCUS_MAX_FILE_BYTES && history.length > 0) {
    history = history.slice(0, -1);
    body = buildBody();
  }
  if (Buffer.byteLength(body, "utf8") > FOCUS_MAX_FILE_BYTES) {
    throw new FocusError("Focus session store is too large", "ETOOLARGE");
  }
  const tmp = path.join(dir, `.focus-sessions.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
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
    if (error instanceof FocusError) throw error;
    throw new FocusError("Could not write Focus session store", "EIO");
  }
}

function activeTotalMs(active: FocusActiveRecord): number {
  return Math.max(0, active.plannedMinutes * 60_000);
}

/** Derive the active view from timestamps (no interval drift, paused frozen). */
export function viewActive(active: FocusActiveRecord | undefined | null, now: number): FocusActiveView | null {
  if (!active) return null;
  const totalMs = activeTotalMs(active);
  const paused = active.pausedAt !== undefined;
  if (paused) {
    const ref = active.pausedAt as number;
    const remainingMs = Math.max(0, active.endsAt - ref);
    const elapsedMs = Math.min(totalMs, Math.max(0, ref - active.startedAt - active.pausedTotalMs));
    return {
      ...active,
      remainingMs,
      elapsedMs,
      totalMs,
      paused: true,
      expired: false,
    };
  }
  const remainingMs = Math.max(0, active.endsAt - now);
  const elapsedMs = Math.min(totalMs, Math.max(0, Math.min(now, active.endsAt) - active.startedAt - active.pausedTotalMs));
  return {
    ...active,
    remainingMs,
    elapsedMs,
    totalMs,
    paused: false,
    expired: now >= active.endsAt,
  };
}

function dayKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).getTime();
}

function startOfLocalWeek(ms: number): number {
  const date = new Date(ms);
  const day = date.getDay();
  const diff = (day + 6) % 7; // Monday = 0
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - diff, 0, 0, 0, 0).getTime();
}

function addLocalDays(ms: number, delta: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta, 12, 0, 0, 0).getTime();
}

function roundMinutes(value: number): number {
  return Math.round(value * 10) / 10;
}

export function computeFocusStats(history: FocusHistoryEntry[], now: number): FocusStats {
  const focusEntries = (Array.isArray(history) ? history : []).filter((entry) => entry && entry.phase === "focus");
  const completed = focusEntries.filter((entry) => entry.completed);
  const today = dayKey(now);
  const todayStart = startOfLocalDay(now);
  const weekStart = startOfLocalWeek(now);
  const todayEntries = completed.filter((entry) => entry.endedAt >= todayStart && dayKey(entry.endedAt) === today);
  const weekEntries = completed.filter((entry) => entry.endedAt >= weekStart && entry.endedAt <= now);
  const abandonedEntries = focusEntries.filter((entry) => !entry.completed);
  const sumMinutes = (entries: FocusHistoryEntry[]) => roundMinutes(entries.reduce((sum, entry) => sum + (Number(entry.actualMinutes) || 0), 0));
  const completedDays = new Set(completed.map((entry) => dayKey(entry.endedAt)));
  let offset = completedDays.has(today) ? 0 : 1;
  let streakDays = 0;
  while (offset < 3660 && completedDays.has(dayKey(addLocalDays(now, -offset)))) {
    streakDays += 1;
    offset += 1;
  }
  return {
    now,
    todaySessions: todayEntries.length,
    todayMinutes: sumMinutes(todayEntries),
    weekSessions: weekEntries.length,
    weekMinutes: sumMinutes(weekEntries),
    totalSessions: completed.length,
    totalMinutes: sumMinutes(completed),
    streakDays,
    abandoned: abandonedEntries.length,
    abandonedToday: abandonedEntries.filter((entry) => entry.endedAt >= todayStart && dayKey(entry.endedAt) === today).length,
  };
}

function makeSnapshot(state: StoredFocus, now: number): FocusSnapshot {
  return {
    now,
    active: viewActive(state.active, now),
    history: sortHistory(state.history).slice(0, FOCUS_MAX_HISTORY),
    stats: computeFocusStats(state.history, now),
  };
}

function isExpiredActive(active: FocusActiveRecord | undefined, now: number): boolean {
  return Boolean(active && active.pausedAt === undefined && now >= active.endsAt);
}

function finalizeRecord(active: FocusActiveRecord, now: number, completed: boolean): FocusHistoryEntry {
  const stopAt = active.pausedAt !== undefined ? active.pausedAt : Math.min(now, active.endsAt);
  const elapsedMs = Math.max(0, stopAt - active.startedAt - active.pausedTotalMs);
  const plannedMs = active.plannedMinutes * 60_000;
  const actualMinutes = completed && elapsedMs >= plannedMs ? active.plannedMinutes : roundMinutes(elapsedMs / 60_000);
  // A completed session that reached its timer ends at endsAt, not at the
  // later sweep/reopen wall-clock time (keeps day/week/streak attribution correct).
  const endedAt = completed && active.pausedAt === undefined && now >= active.endsAt ? stopAt : now;
  const entry: FocusHistoryEntry = {
    id: active.id,
    startedAt: active.startedAt,
    endedAt,
    plannedMinutes: active.plannedMinutes,
    actualMinutes,
    completed,
    phase: active.phase,
    breakMinutes: active.phase === "focus" ? active.breakMinutes : active.plannedMinutes,
  };
  if (active.label) entry.label = active.label;
  if (active.taskId) entry.taskId = active.taskId;
  if (active.sessionPath) entry.sessionPath = active.sessionPath;
  return entry;
}

function pushHistory(state: StoredFocus, entry: FocusHistoryEntry): void {
  const seen = new Set<string>([entry.id]);
  const next: FocusHistoryEntry[] = [entry];
  for (const item of sortHistory(state.history)) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    next.push(item);
    if (next.length >= FOCUS_MAX_HISTORY) break;
  }
  state.history = next;
}

function normalizeNow(value: unknown): number {
  if (value === undefined || value === null) return Date.now();
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new FocusError("Focus clock must be a finite timestamp", "EINVAL");
  }
  return value;
}

/** Read current state (derived view) without mutating storage. */
export function getFocusSnapshot(configRoot: string, nowInput?: number): FocusSnapshot {
  const now = normalizeNow(nowInput);
  const state = loadFocus(configRoot);
  return makeSnapshot(state, now);
}

export function getFocusStats(configRoot: string, options: FocusStatsOptions = {}): FocusStats {
  if (options !== undefined && !isPlainObject(options)) throw new FocusError("Focus stats options must be an object", "EINVAL");
  const now = normalizeNow((options as FocusStatsOptions)?.now);
  const state = loadFocus(configRoot);
  return computeFocusStats(state.history, now);
}

/**
 * Finalize an expired active session as completed. Used by `focus:get` so a
 * session that finished while the app was closed is recorded on restart.
 */
function sweepExpiredFocusUnlocked(configRoot: string, nowInput?: number): FocusMutationResult {
  const now = normalizeNow(nowInput);
  const state = loadFocus(configRoot);
  if (!isExpiredActive(state.active, now)) {
    return { ...makeSnapshot(state, now), finalized: null, completed: false };
  }
  const active = state.active as FocusActiveRecord;
  const entry = finalizeRecord(active, now, true);
  pushHistory(state, entry);
  delete state.active;
  saveFocus(configRoot, state);
  return {
    ...makeSnapshot(state, now),
    finalized: entry,
    completed: true,
    breakMinutes: active.breakMinutes,
  };
}

function startFocusUnlocked(configRoot: string, input: FocusStartInput = {}, nowInput?: number): FocusMutationResult {
  if (!isPlainObject(input)) throw new FocusError("Focus start input must be an object", "EINVAL");
  assertKnownKeys(
    input,
    new Set(["label", "taskId", "plannedMinutes", "breakMinutes", "sessionPath"]),
    "focus start",
  );
  const now = normalizeNow(nowInput);
  const label = normalizeOptionalText(input.label, "label", FOCUS_LABEL_MAX_CHARS);
  const taskId = normalizeOptionalText(input.taskId, "taskId", FOCUS_ID_FIELD_MAX_CHARS);
  const sessionPath = normalizeOptionalPath(input.sessionPath);
  const plannedMinutes = normalizeMinutes(input.plannedMinutes, FOCUS_DEFAULT_MINUTES, FOCUS_MIN_MINUTES, FOCUS_MAX_MINUTES, "plannedMinutes");
  const breakMinutes = normalizeMinutes(
    input.breakMinutes,
    FOCUS_DEFAULT_BREAK_MINUTES,
    FOCUS_MIN_BREAK_MINUTES,
    FOCUS_MAX_BREAK_MINUTES,
    "breakMinutes",
  );
  const state = loadFocus(configRoot);
  let autoFinalized: FocusHistoryEntry | null = null;
  if (state.active && !isExpiredActive(state.active, now)) {
    throw new FocusError("A focus session is already active", "EBUSY");
  }
  if (state.active) {
    autoFinalized = finalizeRecord(state.active, now, true);
    pushHistory(state, autoFinalized);
    delete state.active;
  }
  const active: FocusActiveRecord = {
    id: newId(),
    plannedMinutes,
    breakMinutes,
    startedAt: now,
    endsAt: now + plannedMinutes * 60_000,
    pausedTotalMs: 0,
    phase: "focus",
  };
  if (label) active.label = label;
  if (taskId) active.taskId = taskId;
  if (sessionPath) active.sessionPath = sessionPath;
  state.active = active;
  saveFocus(configRoot, state);
  return { ...makeSnapshot(state, now), finalized: autoFinalized, completed: false, breakMinutes };
}

function pauseFocusUnlocked(configRoot: string, nowInput?: number): FocusMutationResult {
  const now = normalizeNow(nowInput);
  const state = loadFocus(configRoot);
  if (!state.active) throw new FocusError("No active focus session", "ENOENT");
  if (state.active.pausedAt !== undefined) return { ...makeSnapshot(state, now), finalized: null, completed: false };
  state.active.pausedAt = now;
  saveFocus(configRoot, state);
  return { ...makeSnapshot(state, now), finalized: null, completed: false };
}

function resumeFocusUnlocked(configRoot: string, nowInput?: number): FocusMutationResult {
  const now = normalizeNow(nowInput);
  const state = loadFocus(configRoot);
  if (!state.active) throw new FocusError("No active focus session", "ENOENT");
  if (state.active.pausedAt === undefined) return { ...makeSnapshot(state, now), finalized: null, completed: false };
  const delta = Math.max(0, now - state.active.pausedAt);
  state.active.endsAt += delta;
  state.active.pausedTotalMs += delta;
  delete state.active.pausedAt;
  saveFocus(configRoot, state);
  return { ...makeSnapshot(state, now), finalized: null, completed: false };
}

function finishFocusUnlocked(configRoot: string, input: FocusFinishInput = {}, nowInput?: number): FocusMutationResult {
  if (!isPlainObject(input)) throw new FocusError("Focus finish input must be an object", "EINVAL");
  assertKnownKeys(input, new Set(["completed"]), "focus finish");
  const completed = normalizeBoolean(input.completed, true, "completed");
  const now = normalizeNow(nowInput);
  const state = loadFocus(configRoot);
  if (!state.active) throw new FocusError("No active focus session", "ENOENT");
  const active = state.active;
  const entry = finalizeRecord(active, now, completed);
  pushHistory(state, entry);
  delete state.active;
  saveFocus(configRoot, state);
  return {
    ...makeSnapshot(state, now),
    finalized: entry,
    completed,
    breakMinutes: active.breakMinutes,
  };
}

/** Abandon the active session (recorded as completed:false) or no-op when idle. */
function stopFocusUnlocked(configRoot: string, nowInput?: number): FocusMutationResult {
  const now = normalizeNow(nowInput);
  const state = loadFocus(configRoot);
  if (!state.active) return { ...makeSnapshot(state, now), finalized: null, completed: false };
  const active = state.active;
  const entry = finalizeRecord(active, now, false);
  pushHistory(state, entry);
  delete state.active;
  saveFocus(configRoot, state);
  return {
    ...makeSnapshot(state, now),
    finalized: entry,
    completed: false,
    breakMinutes: active.breakMinutes,
  };
}

function startBreakUnlocked(configRoot: string, input: FocusBreakInput = {}, nowInput?: number): FocusMutationResult {
  if (!isPlainObject(input)) throw new FocusError("Focus break input must be an object", "EINVAL");
  assertKnownKeys(
    input,
    new Set(["label", "taskId", "breakMinutes", "long", "sessionPath"]),
    "focus break",
  );
  const now = normalizeNow(nowInput);
  const label = normalizeOptionalText(input.label, "label", FOCUS_LABEL_MAX_CHARS);
  const taskId = normalizeOptionalText(input.taskId, "taskId", FOCUS_ID_FIELD_MAX_CHARS);
  const sessionPath = normalizeOptionalPath(input.sessionPath);
  const breakMinutes = normalizeMinutes(
    input.breakMinutes,
    FOCUS_DEFAULT_BREAK_MINUTES,
    FOCUS_MIN_BREAK_MINUTES,
    FOCUS_MAX_BREAK_MINUTES,
    "breakMinutes",
  );
  const long = normalizeBoolean(input.long, false, "long");
  const state = loadFocus(configRoot);
  let autoFinalized: FocusHistoryEntry | null = null;
  if (state.active && !isExpiredActive(state.active, now)) {
    throw new FocusError("A focus or break session is already active", "EBUSY");
  }
  if (state.active) {
    autoFinalized = finalizeRecord(state.active, now, true);
    pushHistory(state, autoFinalized);
    delete state.active;
  }
  const active: FocusActiveRecord = {
    id: newId(),
    plannedMinutes: breakMinutes,
    breakMinutes,
    startedAt: now,
    endsAt: now + breakMinutes * 60_000,
    pausedTotalMs: 0,
    phase: long ? "long_break" : "short_break",
  };
  if (label) active.label = label;
  if (taskId) active.taskId = taskId;
  if (sessionPath) active.sessionPath = sessionPath;
  state.active = active;
  saveFocus(configRoot, state);
  return { ...makeSnapshot(state, now), finalized: autoFinalized, completed: false, breakMinutes };
}

/** Dismiss an active break without recording history; no-op otherwise. */
function skipBreakUnlocked(configRoot: string, nowInput?: number): FocusMutationResult {
  const now = normalizeNow(nowInput);
  const state = loadFocus(configRoot);
  if (state.active && state.active.phase !== "focus") {
    delete state.active;
    saveFocus(configRoot, state);
  }
  return { ...makeSnapshot(state, now), finalized: null, completed: false };
}

function clearFocusHistoryUnlocked(configRoot: string, nowInput?: number): FocusMutationResult {
  const now = normalizeNow(nowInput);
  const state = loadFocus(configRoot);
  state.history = [];
  saveFocus(configRoot, state);
  return { ...makeSnapshot(state, now), finalized: null, completed: false };
}

export function sweepExpiredFocus(configRoot: string, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => sweepExpiredFocusUnlocked(configRoot, nowInput));
}

export function startFocus(configRoot: string, input: FocusStartInput = {}, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => startFocusUnlocked(configRoot, input, nowInput));
}

export function pauseFocus(configRoot: string, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => pauseFocusUnlocked(configRoot, nowInput));
}

export function resumeFocus(configRoot: string, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => resumeFocusUnlocked(configRoot, nowInput));
}

export function finishFocus(configRoot: string, input: FocusFinishInput = {}, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => finishFocusUnlocked(configRoot, input, nowInput));
}

export function stopFocus(configRoot: string, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => stopFocusUnlocked(configRoot, nowInput));
}

export function startBreak(configRoot: string, input: FocusBreakInput = {}, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => startBreakUnlocked(configRoot, input, nowInput));
}

export function skipBreak(configRoot: string, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => skipBreakUnlocked(configRoot, nowInput));
}

export function clearFocusHistory(configRoot: string, nowInput?: number): FocusMutationResult {
  return withFileLockSync(focusFilePath(configRoot), () => clearFocusHistoryUnlocked(configRoot, nowInput));
}

export function listFocusHistory(configRoot: string, query: FocusHistoryQuery = {}): { entries: FocusHistoryEntry[]; stats: FocusStats } {
  if (!isPlainObject(query)) throw new FocusError("Focus history query must be an object", "EINVAL");
  let limit = FOCUS_MAX_HISTORY;
  if (query.limit !== undefined && query.limit !== null) {
    if (typeof query.limit !== "number" || !Number.isInteger(query.limit) || query.limit < 1) {
      throw new FocusError("Focus history limit must be a positive integer", "EINVAL");
    }
    limit = Math.min(FOCUS_MAX_HISTORY, query.limit);
  }
  const state = loadFocus(configRoot);
  const now = Date.now();
  return { entries: sortHistory(state.history).slice(0, limit), stats: computeFocusStats(state.history, now) };
}
