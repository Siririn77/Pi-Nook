/**
 * Routines & Automations backend for Pi Nook.
 *
 * Pure Node (no Electron imports) so it can be unit-tested directly and reused
 * from the main process. Storage lives under `<configRoot>/routines.json` and
 * `<configRoot>/routines-history.jsonl` where `configRoot` is `<config>/pi-nook`
 * (the same root as inbox/locales/themes).
 *
 * Safety invariants:
 *  - routines are local-first and created disabled; enabling is an explicit
 *    action (never implied by create/update/manual run);
 *  - actions are limited to prompt_session, inbox_note and notify — no shell,
 *    exec, network or arbitrary command action types exist;
 *  - secrets/credentials are rejected in every user string field;
 *  - the scheduler only runs while the app is open, at most one due run per
 *    routine per tick, never overlaps runs and skips missed bursts (nextRunAt
 *    is always recomputed strictly from the current clock);
 *  - history never stores prompt/message bodies or session paths; it has a
 *    bounded JSONL file with `.1` rotation, 0600 atomic writes and bounded
 *    newest-first listing;
 *  - config dir 0700, routines.json 0600 atomic, history 0600, corrupt files
 *    fall back safely (never crash the app).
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
import { isPlainRecord, quarantineStoreFile, readJsonStore, unknownKeys, withFileLockSync } from "./safe-json-store.ts";

export const ROUTINES_SCHEMA_VERSION = 1;
export const ROUTINES_MAX_ROUTINES = 50;
export const ROUTINES_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const ROUTINES_HISTORY_MAX_ENTRIES = 500;
export const ROUTINES_HISTORY_MAX_BYTES = 512 * 1024;
export const ROUTINES_DEFAULT_TICK_MS = 30_000;

export const ROUTINE_NAME_MAX_CHARS = 80;
export const ROUTINE_DESCRIPTION_MAX_CHARS = 240;
export const ROUTINE_PROMPT_MAX_CHARS = 8000;
export const ROUTINE_INBOX_TEXT_MAX_CHARS = 4000;
export const ROUTINE_NOTIFY_TITLE_MAX_CHARS = 120;
export const ROUTINE_NOTIFY_BODY_MAX_CHARS = 1000;
export const ROUTINE_ERROR_MAX_CHARS = 240;
export const ROUTINE_PATH_MAX_CHARS = 1024;

export const ROUTINE_INTERVAL_MIN_MINUTES = 5;
export const ROUTINE_INTERVAL_MAX_MINUTES = 10080;

export const ROUTINE_TRIGGER_TYPES = ["interval", "daily", "weekly"] as const;
export const ROUTINE_ACTION_TYPES = ["prompt_session", "inbox_note", "notify"] as const;
export const ROUTINE_RUN_STATUSES = ["ok", "error", "skipped"] as const;
export const ROUTINE_INBOX_KINDS = ["note", "task", "link", "idea", "snippet"] as const;

export type RoutineTriggerType = (typeof ROUTINE_TRIGGER_TYPES)[number];
export type RoutineActionType = (typeof ROUTINE_ACTION_TYPES)[number];
export type RoutineRunStatus = (typeof ROUTINE_RUN_STATUSES)[number];
export type RoutineInboxKind = (typeof ROUTINE_INBOX_KINDS)[number];

export type RoutineTrigger =
  | { type: "interval"; intervalMinutes: number }
  | { type: "daily"; time: string }
  | { type: "weekly"; days: number[]; time: string };

export type RoutineAction =
  | { type: "prompt_session"; sessionPath?: string; prompt: string }
  | { type: "inbox_note"; text: string; kind?: RoutineInboxKind }
  | { type: "notify"; title: string; body: string };

export interface Routine {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  trigger: RoutineTrigger;
  action: RoutineAction;
  workspace?: string;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  lastRunStatus?: RoutineRunStatus;
  lastError?: string;
  nextRunAt?: string;
}

export interface RoutineHistoryMeta {
  actionType: RoutineActionType;
  sessionPath?: string;
  workspace?: string;
  chars?: number;
}

export interface RoutineHistoryEntry {
  id: string;
  routineId: string;
  routineName: string;
  startedAt: string;
  finishedAt: string;
  status: RoutineRunStatus;
  errorCode?: string;
  meta: RoutineHistoryMeta;
}

export interface RoutineListResult {
  routines: Routine[];
  maxRoutines: number;
  schedulerRunning: boolean;
  tickIntervalMs: number;
}

export interface RoutineRunResult {
  ok: boolean;
  routineId: string;
  routineName: string;
  status: RoutineRunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  errorCode?: string;
  error?: string;
  entry: RoutineHistoryEntry;
  routine: Routine;
}

export interface RoutineHistoryQuery {
  routineId?: unknown;
  status?: unknown;
  limit?: unknown;
}

export interface RoutineHistoryResult {
  entries: RoutineHistoryEntry[];
  total: number;
  limit: number;
  maxEntries: number;
  maxBytes: number;
}

export interface RoutineRunnerResult {
  ok?: boolean;
  status?: RoutineRunStatus;
  errorCode?: string;
  error?: string;
}

export type RoutineRunner = (
  routine: Routine,
  context: { manual: boolean },
) => RoutineRunnerResult | void | Promise<RoutineRunnerResult | void>;

export type RoutineErrorCode =
  | "EINVAL"
  | "ENOENT"
  | "EFULL"
  | "ETOOLARGE"
  | "ESECRET"
  | "ECONFIRM"
  | "EIO";

export class RoutinesError extends Error {
  code: RoutineErrorCode;
  constructor(message: string, code: RoutineErrorCode = "EINVAL") {
    super(message);
    this.name = "RoutinesError";
    this.code = code;
  }
}

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{0,31}$/;

const CREATE_KEYS = new Set(["name", "description", "trigger", "action", "workspace", "enabled"]);
const UPDATE_KEYS = new Set(["name", "description", "trigger", "action", "workspace"]);
const STORED_KEYS = new Set([
  "id",
  "name",
  "description",
  "enabled",
  "trigger",
  "action",
  "workspace",
  "createdAt",
  "updatedAt",
  "lastRunAt",
  "lastRunStatus",
  "lastError",
  "nextRunAt",
]);
const TRIGGER_KEYS: Record<RoutineTriggerType, Set<string>> = {
  interval: new Set(["type", "intervalMinutes"]),
  daily: new Set(["type", "time"]),
  weekly: new Set(["type", "days", "time"]),
};
const ACTION_KEYS: Record<RoutineActionType, Set<string>> = {
  prompt_session: new Set(["type", "sessionPath", "prompt"]),
  inbox_note: new Set(["type", "text", "kind"]),
  notify: new Set(["type", "title", "body"]),
};
const HISTORY_KEYS = new Set([
  "id",
  "routineId",
  "routineName",
  "startedAt",
  "finishedAt",
  "status",
  "errorCode",
  "meta",
]);
const HISTORY_META_KEYS = new Set(["actionType", "sessionPath", "workspace", "chars"]);

/**
 * High-confidence credential patterns. Generic prose like "rotate the API key"
 * is allowed; assigned tokens/private keys are rejected so routines never
 * become a plaintext secret store or leak secrets into history.
 */
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|token|secret|password|passwd)\s*[:=]\s*["']?[A-Za-z0-9._+/=-]{12,}/i,
];

export function containsRoutineSecret(value: string): boolean {
  const text = String(value || "");
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

function assertNoSecrets(values: Array<string | undefined>): void {
  for (const value of values) {
    if (value && containsRoutineSecret(value)) {
      throw new RoutinesError("Routines must not contain secrets or credentials", "ESECRET");
    }
  }
}

function redactSecrets(text: string): string {
  let out = String(text || "");
  for (const pattern of SECRET_PATTERNS) {
    const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
    try {
      out = out.replace(new RegExp(pattern.source, flags), "[redacted]");
    } catch {
      // ignore malformed replacement
    }
  }
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]");
  out = out.replace(
    /\b(api[_-]?key|token|secret|password|passwd|authorization)\b(\s*[:=]\s*)([^\s"']+)/gi,
    "$1$2[redacted]",
  );
  return out;
}

/**
 * Sanitize an error message for `lastError` / run results: redact credential
 * patterns plus any routine-owned sensitive strings (prompt/body/session path),
 * collapse whitespace and bound to 240 chars. Never echoes secret material.
 */
export function sanitizeRoutineError(
  value: unknown,
  redactValues: Array<string | undefined> = [],
  max = ROUTINE_ERROR_MAX_CHARS,
): string {
  let text = "";
  if (value instanceof Error) text = value.message || value.name || "";
  else if (typeof value === "string") text = value;
  else if (value != null) text = String(value);
  for (const raw of redactValues) {
    const needle = typeof raw === "string" ? raw.trim() : "";
    if (needle.length >= 3) text = text.split(needle).join("[redacted]");
  }
  text = redactSecrets(text);
  text = text.replace(/\s+/g, " ").trim();
  const limit = Math.max(1, Math.min(ROUTINE_ERROR_MAX_CHARS, Math.floor(max) || ROUTINE_ERROR_MAX_CHARS));
  if (text.length > limit) text = text.slice(0, Math.max(1, limit - 1)).trimEnd() + "…";
  return text || "Routine run failed";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const ROUTINE_EXTRA = Symbol("routineExtra");
const ROUTINES_FILE_EXTRA = Symbol("routinesFileExtra");
const ROUTINES_FILE_META = Symbol("routinesFileMeta");
const ROUTINES_SKIPPED_EXTRA = Symbol("routinesSkippedExtra");
const ROUTINES_FILE_KEYS = new Set(["version", "routines"]);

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

function getSkippedRaw(list: unknown): unknown[] {
  const skipped = (list as any)?.[ROUTINES_SKIPPED_EXTRA];
  return Array.isArray(skipped) ? skipped : [];
}

function attachSkippedRaw<T extends Routine[]>(list: T, skipped: unknown[]): T {
  if (skipped.length > 0) {
    Object.defineProperty(list, ROUTINES_SKIPPED_EXTRA, { value: skipped.slice(), enumerable: false, configurable: true });
  }
  return list;
}

function attachRoutinesFileMeta<T extends Routine[]>(list: T, unsupportedVersion: unknown): T {
  if (unsupportedVersion !== undefined) {
    Object.defineProperty(list, ROUTINES_FILE_META, { value: { unsupportedVersion }, enumerable: false, configurable: true });
  }
  return list;
}

function routinesUnsupportedVersion(list: Routine[]): unknown {
  return (list as any)?.[ROUTINES_FILE_META]?.unsupportedVersion;
}

function normalizeRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) {
    throw new RoutinesError("Routines config root is required", "EINVAL");
  }
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new RoutinesError("Routines config root is invalid", "EINVAL");
  return path.resolve(raw);
}

export function routinesFilePath(configRoot: string): string {
  return path.join(normalizeRoot(configRoot), "routines.json");
}

export function routinesHistoryFilePath(configRoot: string): string {
  return path.join(normalizeRoot(configRoot), "routines-history.jsonl");
}

function routinesHistoryRotatedPath(configRoot: string): string {
  return `${routinesHistoryFilePath(configRoot)}.1`;
}

function assertKnownKeys(input: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new RoutinesError(`Unknown ${label} field: ${key}`, "EINVAL");
  }
}

function isValidIso(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  return Number.isFinite(Date.parse(value));
}

function normalizeId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id || !ID_RE.test(id)) throw new RoutinesError("Invalid routine id", "EINVAL");
  return id;
}

function normalizeName(value: unknown): string {
  if (typeof value !== "string") throw new RoutinesError("Routine name is required", "EINVAL");
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) throw new RoutinesError("Routine name is required", "EINVAL");
  if (name.includes("\0")) throw new RoutinesError("Routine name contains invalid characters", "EINVAL");
  if (name.length > ROUTINE_NAME_MAX_CHARS) {
    throw new RoutinesError(`Routine name is too long (max ${ROUTINE_NAME_MAX_CHARS} chars)`, "EINVAL");
  }
  return name;
}

function normalizeDescription(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new RoutinesError("Routine description must be a string", "EINVAL");
  const description = value.replace(/\s+/g, " ").trim();
  if (!description) return undefined;
  if (description.includes("\0")) throw new RoutinesError("Routine description contains invalid characters", "EINVAL");
  if (description.length > ROUTINE_DESCRIPTION_MAX_CHARS) {
    throw new RoutinesError(`Routine description is too long (max ${ROUTINE_DESCRIPTION_MAX_CHARS} chars)`, "EINVAL");
  }
  return description;
}

function workspaceDirectoryExists(resolved: string): boolean {
  try {
    return existsSync(resolved) && statSync(resolved).isDirectory();
  } catch {
    return false;
  }
}

function normalizeWorkspace(value: unknown, options: { requireExisting?: boolean } = {}): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new RoutinesError("Routine workspace must be a string", "EINVAL");
  const raw = value.trim();
  if (!raw) return undefined;
  if (raw.includes("\0")) throw new RoutinesError("Routine workspace is invalid", "EINVAL");
  if (raw.length > ROUTINE_PATH_MAX_CHARS) throw new RoutinesError("Routine workspace is too long", "EINVAL");
  if (!path.isAbsolute(raw)) throw new RoutinesError("Routine workspace must be an absolute path", "EINVAL");
  if (raw.split(/[\\/]+/).includes("..")) {
    throw new RoutinesError("Routine workspace must not contain parent segments", "EINVAL");
  }
  const resolved = path.normalize(raw);
  if (options.requireExisting !== false && !workspaceDirectoryExists(resolved)) {
    throw new RoutinesError("Routine workspace must be an existing directory", "EINVAL");
  }
  return resolved;
}

function normalizeSessionPath(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new RoutinesError("Routine sessionPath must be a string", "EINVAL");
  const raw = value.trim();
  if (!raw) return undefined;
  if (raw.includes("\0")) throw new RoutinesError("Routine sessionPath is invalid", "EINVAL");
  if (raw.length > ROUTINE_PATH_MAX_CHARS) throw new RoutinesError("Routine sessionPath is too long", "EINVAL");
  if (!path.isAbsolute(raw)) throw new RoutinesError("Routine sessionPath must be an absolute path", "EINVAL");
  if (raw.split(/[\\/]+/).includes("..")) {
    throw new RoutinesError("Routine sessionPath must not contain parent segments", "EINVAL");
  }
  return path.normalize(raw);
}

function normalizeTime(value: unknown, label = "time"): string {
  if (typeof value !== "string") throw new RoutinesError(`Routine ${label} is required (HH:MM)`, "EINVAL");
  const time = value.trim();
  if (!TIME_RE.test(time)) throw new RoutinesError(`Routine ${label} must be HH:MM (00:00–23:59)`, "EINVAL");
  return time;
}

function normalizeDays(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RoutinesError("Weekly trigger requires at least one weekday (0=Sunday…6=Saturday)", "EINVAL");
  }
  const seen = new Set<number>();
  const days: number[] = [];
  for (const raw of value) {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 6) {
      throw new RoutinesError("Weekday values must be integers 0–6", "EINVAL");
    }
    if (seen.has(raw)) throw new RoutinesError("Duplicate weekday in weekly trigger", "EINVAL");
    seen.add(raw);
    days.push(raw);
  }
  if (days.length > 7) throw new RoutinesError("Weekly trigger has too many weekdays", "EINVAL");
  return days.slice().sort((a, b) => a - b);
}

function normalizeTrigger(value: unknown): RoutineTrigger {
  if (!isPlainObject(value)) throw new RoutinesError("Routine trigger is required", "EINVAL");
  const type = value.type;
  if (typeof type !== "string" || !(ROUTINE_TRIGGER_TYPES as readonly string[]).includes(type)) {
    throw new RoutinesError(`Invalid routine trigger type (expected ${ROUTINE_TRIGGER_TYPES.join(", ")})`, "EINVAL");
  }
  assertKnownKeys(value, TRIGGER_KEYS[type as RoutineTriggerType], "routine trigger");
  if (type === "interval") {
    const minutes = value.intervalMinutes;
    if (
      typeof minutes !== "number" ||
      !Number.isInteger(minutes) ||
      minutes < ROUTINE_INTERVAL_MIN_MINUTES ||
      minutes > ROUTINE_INTERVAL_MAX_MINUTES
    ) {
      throw new RoutinesError(
        `Interval minutes must be an integer between ${ROUTINE_INTERVAL_MIN_MINUTES} and ${ROUTINE_INTERVAL_MAX_MINUTES}`,
        "EINVAL",
      );
    }
    return { type: "interval", intervalMinutes: minutes };
  }
  if (type === "daily") {
    return { type: "daily", time: normalizeTime(value.time) };
  }
  return { type: "weekly", days: normalizeDays(value.days), time: normalizeTime(value.time) };
}

function normalizeAction(value: unknown): RoutineAction {
  if (!isPlainObject(value)) throw new RoutinesError("Routine action is required", "EINVAL");
  const type = value.type;
  if (typeof type !== "string" || !(ROUTINE_ACTION_TYPES as readonly string[]).includes(type)) {
    throw new RoutinesError(
      `Invalid routine action type (expected ${ROUTINE_ACTION_TYPES.join(", ")}); shell, exec and network actions are not supported`,
      "EINVAL",
    );
  }
  assertKnownKeys(value, ACTION_KEYS[type as RoutineActionType], "routine action");
  if (type === "prompt_session") {
    if (typeof value.prompt !== "string") throw new RoutinesError("Prompt is required", "EINVAL");
    const prompt = value.prompt.replace(/\r\n/g, "\n").trim();
    if (!prompt) throw new RoutinesError("Prompt is required", "EINVAL");
    if (prompt.includes("\0")) throw new RoutinesError("Prompt contains invalid characters", "EINVAL");
    if (prompt.length > ROUTINE_PROMPT_MAX_CHARS) {
      throw new RoutinesError(`Prompt is too long (max ${ROUTINE_PROMPT_MAX_CHARS} chars)`, "EINVAL");
    }
    const sessionPath = normalizeSessionPath(value.sessionPath);
    return sessionPath ? { type: "prompt_session", sessionPath, prompt } : { type: "prompt_session", prompt };
  }
  if (type === "inbox_note") {
    if (typeof value.text !== "string") throw new RoutinesError("Inbox note text is required", "EINVAL");
    const text = value.text.replace(/\r\n/g, "\n").trim();
    if (!text) throw new RoutinesError("Inbox note text is required", "EINVAL");
    if (text.includes("\0")) throw new RoutinesError("Inbox note text contains invalid characters", "EINVAL");
    if (text.length > ROUTINE_INBOX_TEXT_MAX_CHARS) {
      throw new RoutinesError(`Inbox note text is too long (max ${ROUTINE_INBOX_TEXT_MAX_CHARS} chars)`, "EINVAL");
    }
    let kind: RoutineInboxKind | undefined;
    if (value.kind !== undefined && value.kind !== null && value.kind !== "") {
      if (typeof value.kind !== "string" || !(ROUTINE_INBOX_KINDS as readonly string[]).includes(value.kind)) {
        throw new RoutinesError(`Invalid inbox note kind (expected ${ROUTINE_INBOX_KINDS.join(", ")})`, "EINVAL");
      }
      kind = value.kind as RoutineInboxKind;
    }
    return kind ? { type: "inbox_note", text, kind } : { type: "inbox_note", text };
  }
  if (typeof value.title !== "string") throw new RoutinesError("Notification title is required", "EINVAL");
  const title = value.title.replace(/\s+/g, " ").trim();
  if (!title) throw new RoutinesError("Notification title is required", "EINVAL");
  if (title.includes("\0")) throw new RoutinesError("Notification title contains invalid characters", "EINVAL");
  if (title.length > ROUTINE_NOTIFY_TITLE_MAX_CHARS) {
    throw new RoutinesError(`Notification title is too long (max ${ROUTINE_NOTIFY_TITLE_MAX_CHARS} chars)`, "EINVAL");
  }
  if (typeof value.body !== "string") throw new RoutinesError("Notification body is required", "EINVAL");
  const body = value.body.replace(/\r\n/g, "\n").trim();
  if (!body) throw new RoutinesError("Notification body is required", "EINVAL");
  if (body.includes("\0")) throw new RoutinesError("Notification body contains invalid characters", "EINVAL");
  if (body.length > ROUTINE_NOTIFY_BODY_MAX_CHARS) {
    throw new RoutinesError(`Notification body is too long (max ${ROUTINE_NOTIFY_BODY_MAX_CHARS} chars)`, "EINVAL");
  }
  return { type: "notify", title, body };
}

function actionSecretValues(action: RoutineAction): Array<string | undefined> {
  if (action.type === "prompt_session") return [action.prompt, action.sessionPath];
  if (action.type === "inbox_note") return [action.text];
  return [action.title, action.body];
}

function actionContentChars(action: RoutineAction): number {
  if (action.type === "prompt_session") return action.prompt.length;
  if (action.type === "inbox_note") return action.text.length;
  return action.body.length;
}

function actionRedactionValues(action: RoutineAction): Array<string | undefined> {
  if (action.type === "prompt_session") return [action.prompt, action.sessionPath];
  if (action.type === "inbox_note") return [action.text];
  return [action.title, action.body];
}

function cloneAction(action: RoutineAction): RoutineAction {
  if (action.type === "prompt_session") {
    return {
      type: "prompt_session",
      ...(action.sessionPath ? { sessionPath: action.sessionPath } : {}),
      prompt: action.prompt,
    };
  }
  if (action.type === "inbox_note") {
    return { type: "inbox_note", text: action.text, ...(action.kind ? { kind: action.kind } : {}) };
  }
  return { type: "notify", title: action.title, body: action.body };
}

function cloneTrigger(trigger: RoutineTrigger): RoutineTrigger {
  if (trigger.type === "weekly") return { type: "weekly", days: [...trigger.days], time: trigger.time };
  if (trigger.type === "daily") return { type: "daily", time: trigger.time };
  return { type: "interval", intervalMinutes: trigger.intervalMinutes };
}

function cloneRoutine(routine: Routine): Routine {
  return attachExtra(
    {
      ...routine,
      trigger: cloneTrigger(routine.trigger),
      action: cloneAction(routine.action),
    },
    ROUTINE_EXTRA,
    getExtra(routine, ROUTINE_EXTRA),
  );
}

function normalizeErrorCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toUpperCase();
  if (!ERROR_CODE_RE.test(code)) return undefined;
  return code;
}

/* ------------------------------------------------------------------ */
/* Next-run computation (local time)                                   */
/* ------------------------------------------------------------------ */

function localTimeCandidate(baseMs: number, hh: number, mm: number, dayOffset = 0): Date {
  const base = new Date(baseMs);
  const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hh, mm, 0, 0);
  if (dayOffset) candidate.setDate(candidate.getDate() + dayOffset);
  return candidate;
}

function parseHm(time: string): { hh: number; mm: number } {
  const [hh, mm] = time.split(":").map((part) => Number(part));
  return { hh, mm };
}

/**
 * Compute the next run time strictly after `nowMs` using local wall-clock
 * time. Missed occurrences are never replayed: intervals advance from now and
 * daily/weekly triggers pick the next matching local slot in the future.
 */
export function computeNextRunAt(trigger: RoutineTrigger, nowMs: number = Date.now()): string {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (trigger.type === "interval") {
    return new Date(now + trigger.intervalMinutes * 60_000).toISOString();
  }
  const { hh, mm } = parseHm(trigger.time);
  if (trigger.type === "daily") {
    for (let offset = 0; offset <= 2; offset += 1) {
      const candidate = localTimeCandidate(now, hh, mm, offset);
      if (candidate.getTime() > now) return candidate.toISOString();
    }
    return new Date(now + 24 * 60 * 60 * 1000).toISOString();
  }
  const days = new Set(trigger.days);
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = localTimeCandidate(now, hh, mm, offset);
    if (candidate.getTime() > now && days.has(candidate.getDay())) return candidate.toISOString();
  }
  return new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString();
}

export function isRoutineDue(routine: Routine, nowMs: number = Date.now()): boolean {
  if (!routine.enabled || !routine.nextRunAt) return false;
  const due = Date.parse(routine.nextRunAt);
  return Number.isFinite(due) && due <= nowMs;
}

/* ------------------------------------------------------------------ */
/* Storage (0700 dir / 0600 atomic routines.json)                      */
/* ------------------------------------------------------------------ */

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

function ensureRoutinesDir(configRoot: string): string {
  const dir = normalizeRoot(configRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  return dir;
}

interface StoredRoutines {
  version: number;
  routines: Routine[];
}

function parseStoredRoutine(raw: unknown, nowMs: number): { routine: Routine | null; workspaceUnavailable: boolean } {
  if (!isPlainObject(raw)) return { routine: null, workspaceUnavailable: false };
  try {
    const id = normalizeId(raw.id);
    const name = normalizeName(raw.name);
    const description = normalizeDescription(raw.description);
    const trigger = normalizeTrigger(raw.trigger);
    const action = normalizeAction(raw.action);
    // Shape-only validation for stored records: a temporarily missing workspace
    // keeps the record preserved on rewrite instead of deleting the definition.
    const workspace = normalizeWorkspace(raw.workspace, { requireExisting: false });
    assertNoSecrets([name, description, workspace, ...actionSecretValues(action)]);
    if (typeof raw.enabled !== "boolean") return { routine: null, workspaceUnavailable: false };
    if (!isValidIso(raw.createdAt)) return { routine: null, workspaceUnavailable: false };
    const createdAt = new Date(raw.createdAt).toISOString();
    const updatedAt = isValidIso(raw.updatedAt) ? new Date(raw.updatedAt).toISOString() : createdAt;
    const routine: Routine = {
      id,
      name,
      enabled: raw.enabled,
      trigger,
      action,
      createdAt,
      updatedAt,
    };
    if (description) routine.description = description;
    if (workspace) routine.workspace = workspace;
    if (isValidIso(raw.lastRunAt)) routine.lastRunAt = new Date(raw.lastRunAt).toISOString();
    if (typeof raw.lastRunStatus === "string" && (ROUTINE_RUN_STATUSES as readonly string[]).includes(raw.lastRunStatus)) {
      routine.lastRunStatus = raw.lastRunStatus as RoutineRunStatus;
    }
    if (typeof raw.lastError === "string" && raw.lastError.trim()) {
      routine.lastError = sanitizeRoutineError(raw.lastError, [workspace, ...actionRedactionValues(action)]);
    }
    if (routine.enabled) {
      routine.nextRunAt = isValidIso(raw.nextRunAt)
        ? new Date(raw.nextRunAt).toISOString()
        : computeNextRunAt(routine.trigger, nowMs);
    }
    if (workspace && !workspaceDirectoryExists(workspace)) {
      return { routine: null, workspaceUnavailable: true };
    }
    return { routine: attachExtra(routine, ROUTINE_EXTRA, unknownKeys(raw, STORED_KEYS)), workspaceUnavailable: false };
  } catch {
    return { routine: null, workspaceUnavailable: false };
  }
}

function loadRoutines(configRoot: string, nowMs: number = Date.now()): Routine[] {
  const file = routinesFilePath(configRoot);
  const result = readJsonStore(file, {
    maxBytes: ROUTINES_MAX_FILE_BYTES,
    validate: (raw) =>
      isPlainObject(raw) &&
      (Array.isArray(raw.routines) || (raw.version !== undefined && raw.version !== ROUTINES_SCHEMA_VERSION)),
  });
  if (result.status !== "ok" || !isPlainObject(result.raw)) return [];
  const parsed = result.raw;
  const extra = unknownKeys(parsed, ROUTINES_FILE_KEYS);
  if (parsed.version !== ROUTINES_SCHEMA_VERSION) {
    const empty: Routine[] = attachExtra([], ROUTINES_FILE_EXTRA, extra);
    return attachRoutinesFileMeta(empty, parsed.version !== undefined ? parsed.version : undefined);
  }
  if (!Array.isArray(parsed.routines)) return [];
  const list = Array.isArray(parsed.routines) ? parsed.routines : [];
  const routines: Routine[] = [];
  const skippedRaw: unknown[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (routines.length >= ROUTINES_MAX_ROUTINES) break;
    const parsedRoutine = parseStoredRoutine(raw, nowMs);
    if (parsedRoutine.workspaceUnavailable) {
      if (skippedRaw.length < ROUTINES_MAX_ROUTINES) skippedRaw.push(raw);
      continue;
    }
    const routine = parsedRoutine.routine;
    if (!routine || seen.has(routine.id)) continue;
    seen.add(routine.id);
    routines.push(routine);
  }
  attachExtra(routines, ROUTINES_FILE_EXTRA, extra);
  attachSkippedRaw(routines, skippedRaw);
  return routines;
}

function saveRoutines(configRoot: string, routines: Routine[]): void {
  const unsupportedVersion = routinesUnsupportedVersion(routines);
  if (unsupportedVersion !== undefined) {
    throw new RoutinesError(`Unsupported routines store schema version ${String(unsupportedVersion)}; refusing to overwrite`, "EINVAL");
  }
  const dir = ensureRoutinesDir(configRoot);
  const file = path.join(dir, "routines.json");
  const extra = getExtra(routines, ROUTINES_FILE_EXTRA);
  const storedRoutines: unknown[] = routines.slice(0, ROUTINES_MAX_ROUTINES).map((routine) => ({
    ...(getExtra(routine, ROUTINE_EXTRA) || {}),
    ...routine,
  }));
  // Preserve valid-shape records whose workspace directory is temporarily
  // missing; they stay skipped from list/execution but are never silently lost.
  const activeIds = new Set(storedRoutines.map((item: any) => (typeof item?.id === "string" ? item.id : "")));
  const skippedIds = new Set<string>();
  for (const raw of getSkippedRaw(routines)) {
    if (storedRoutines.length >= ROUTINES_MAX_ROUTINES * 2) break;
    if (!isPlainObject(raw) || typeof raw.id !== "string" || !ID_RE.test(raw.id)) continue;
    if (activeIds.has(raw.id) || skippedIds.has(raw.id)) continue;
    skippedIds.add(raw.id);
    storedRoutines.push(raw);
  }
  const body = JSON.stringify({ ...(extra || {}), version: ROUTINES_SCHEMA_VERSION, routines: storedRoutines }, null, 2) + "\n";
  if (Buffer.byteLength(body, "utf8") > ROUTINES_MAX_FILE_BYTES) {
    throw new RoutinesError("Routines store is too large", "ETOOLARGE");
  }
  const tmp = path.join(dir, `.routines.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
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
    if (error instanceof RoutinesError) throw error;
    throw new RoutinesError("Could not write routines store", "EIO");
  }
}

function nextCreatedAtIso(nowMs: number, routines: Routine[]): string {
  let max = 0;
  for (const routine of routines) {
    for (const value of [routine.createdAt, routine.updatedAt]) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed) && parsed > max) max = parsed;
    }
  }
  return new Date(Math.max(Number.isFinite(nowMs) ? nowMs : Date.now(), max + 1)).toISOString();
}

function nextUpdatedAtIso(nowMs: number, routine: Routine): string {
  const prev = Date.parse(routine.updatedAt);
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  return new Date(Number.isFinite(prev) ? Math.max(now, prev + 1) : now).toISOString();
}

/* ------------------------------------------------------------------ */
/* CRUD                                                                */
/* ------------------------------------------------------------------ */

export function listRoutines(configRoot: string, nowMs: number = Date.now()): Routine[] {
  return loadRoutines(configRoot, nowMs).map(cloneRoutine);
}

export function getRoutine(configRoot: string, idInput: unknown, nowMs: number = Date.now()): Routine | null {
  const id = normalizeId(idInput);
  const found = loadRoutines(configRoot, nowMs).find((routine) => routine.id === id);
  return found ? cloneRoutine(found) : null;
}

export function createRoutine(configRoot: string, input: unknown, nowMs: number = Date.now()): Routine {
  if (!isPlainObject(input)) throw new RoutinesError("Routine must be an object", "EINVAL");
  assertKnownKeys(input, CREATE_KEYS, "routine");
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") throw new RoutinesError("Routine enabled flag must be a boolean", "EINVAL");
    if (input.enabled) {
      throw new RoutinesError("Routines are created disabled; enable explicitly after confirmation", "ECONFIRM");
    }
  }
  const name = normalizeName(input.name);
  const description = normalizeDescription(input.description);
  const trigger = normalizeTrigger(input.trigger);
  const action = normalizeAction(input.action);
  const workspace = normalizeWorkspace(input.workspace);
  assertNoSecrets([name, description, workspace, ...actionSecretValues(action)]);

  return withFileLockSync(routinesFilePath(configRoot), () => {
  const stored = loadRoutines(configRoot, nowMs);
  if (stored.length >= ROUTINES_MAX_ROUTINES) {
    throw new RoutinesError(`Routines limit reached (max ${ROUTINES_MAX_ROUTINES})`, "EFULL");
  }
  const existing = new Set(stored.map((routine) => routine.id));
  let id = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const candidate = `rtn_${randomBytes(8).toString("hex")}`;
    if (!existing.has(candidate)) {
      id = candidate;
      break;
    }
  }
  if (!id) throw new RoutinesError("Could not allocate routine id", "EIO");
  const timestamp = nextCreatedAtIso(nowMs, stored);
  const routine: Routine = {
    id,
    name,
    enabled: false,
    trigger,
    action,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  if (description) routine.description = description;
  if (workspace) routine.workspace = workspace;
  stored.push(routine);
  saveRoutines(configRoot, stored);
  return cloneRoutine(routine);
  });
}

export function updateRoutine(configRoot: string, idInput: unknown, patch: unknown, nowMs: number = Date.now()): Routine {
  const id = normalizeId(idInput);
  if (!isPlainObject(patch)) throw new RoutinesError("Routine update must be an object", "EINVAL");
  assertKnownKeys(patch, UPDATE_KEYS, "routine update");
  return withFileLockSync(routinesFilePath(configRoot), () => {
  const stored = loadRoutines(configRoot, nowMs);
  const index = stored.findIndex((routine) => routine.id === id);
  if (index < 0) throw new RoutinesError("Routine not found", "ENOENT");
  const current = stored[index];
  const next = cloneRoutine(current);
  if ("name" in patch) next.name = normalizeName(patch.name);
  if ("description" in patch) {
    const description = normalizeDescription(patch.description);
    if (description) next.description = description;
    else delete next.description;
  }
  if ("trigger" in patch) next.trigger = normalizeTrigger(patch.trigger);
  if ("action" in patch) next.action = normalizeAction(patch.action);
  if ("workspace" in patch) {
    const workspace = normalizeWorkspace(patch.workspace);
    if (workspace) next.workspace = workspace;
    else delete next.workspace;
  }
  assertNoSecrets([next.name, next.description, next.workspace, ...actionSecretValues(next.action)]);
  if (next.enabled) next.nextRunAt = computeNextRunAt(next.trigger, nowMs);
  else delete next.nextRunAt;
  next.updatedAt = nextUpdatedAtIso(nowMs, current);
  stored[index] = next;
  saveRoutines(configRoot, stored);
  return cloneRoutine(next);
  });
}

export function setRoutineEnabled(configRoot: string, idInput: unknown, enabledInput: unknown, nowMs: number = Date.now()): Routine {
  const id = normalizeId(idInput);
  if (typeof enabledInput !== "boolean") throw new RoutinesError("Routine enabled flag must be a boolean", "EINVAL");
  return withFileLockSync(routinesFilePath(configRoot), () => {
  const stored = loadRoutines(configRoot, nowMs);
  const index = stored.findIndex((routine) => routine.id === id);
  if (index < 0) throw new RoutinesError("Routine not found", "ENOENT");
  const current = stored[index];
  const next = cloneRoutine(current);
  next.enabled = enabledInput;
  if (enabledInput) next.nextRunAt = computeNextRunAt(next.trigger, nowMs);
  else delete next.nextRunAt;
  next.updatedAt = nextUpdatedAtIso(nowMs, current);
  stored[index] = next;
  saveRoutines(configRoot, stored);
  return cloneRoutine(next);
  });
}

export function deleteRoutine(configRoot: string, idInput: unknown, nowMs: number = Date.now()): { deleted: boolean; id: string } {
  const id = normalizeId(idInput);
  return withFileLockSync(routinesFilePath(configRoot), () => {
  const stored = loadRoutines(configRoot, nowMs);
  const index = stored.findIndex((routine) => routine.id === id);
  if (index < 0) return { deleted: false, id };
  stored.splice(index, 1);
  saveRoutines(configRoot, stored);
  return { deleted: true, id };
  });
}

/* ------------------------------------------------------------------ */
/* History JSONL (0600, bounded 500 entries / 512 KB, rotation `.1`)   */
/* ------------------------------------------------------------------ */

function normalizeHistoryMeta(raw: unknown): RoutineHistoryMeta {
  if (!isPlainObject(raw)) throw new RoutinesError("Routine history meta is invalid", "EINVAL");
  assertKnownKeys(raw, HISTORY_META_KEYS, "routine history meta");
  const actionType = raw.actionType;
  if (typeof actionType !== "string" || !(ROUTINE_ACTION_TYPES as readonly string[]).includes(actionType)) {
    throw new RoutinesError("Routine history actionType is invalid", "EINVAL");
  }
  const meta: RoutineHistoryMeta = { actionType: actionType as RoutineActionType };
  if (raw.sessionPath !== undefined && raw.sessionPath !== null && raw.sessionPath !== "") {
    if (typeof raw.sessionPath !== "string" || raw.sessionPath.length > ROUTINE_PATH_MAX_CHARS) {
      throw new RoutinesError("Routine history sessionPath is invalid", "EINVAL");
    }
    meta.sessionPath = raw.sessionPath;
  }
  if (raw.workspace !== undefined && raw.workspace !== null && raw.workspace !== "") {
    if (typeof raw.workspace !== "string" || raw.workspace.length > ROUTINE_PATH_MAX_CHARS) {
      throw new RoutinesError("Routine history workspace is invalid", "EINVAL");
    }
    meta.workspace = raw.workspace;
  }
  if (raw.chars !== undefined) {
    if (typeof raw.chars !== "number" || !Number.isInteger(raw.chars) || raw.chars < 0 || raw.chars > 100000) {
      throw new RoutinesError("Routine history chars is invalid", "EINVAL");
    }
    meta.chars = raw.chars;
  }
  assertNoSecrets([meta.sessionPath, meta.workspace]);
  return meta;
}

function validateHistoryEntry(raw: unknown): RoutineHistoryEntry {
  if (!isPlainObject(raw)) throw new RoutinesError("Routine history entry must be an object", "EINVAL");
  assertKnownKeys(raw, HISTORY_KEYS, "routine history entry");
  const id = normalizeId(raw.id);
  if (!/^rhe_[A-Za-z0-9]+$/.test(id)) throw new RoutinesError("Invalid routine history id", "EINVAL");
  const routineId = normalizeId(raw.routineId);
  const routineName = normalizeName(raw.routineName);
  if (!isValidIso(raw.startedAt) || !isValidIso(raw.finishedAt)) {
    throw new RoutinesError("Routine history timestamps are invalid", "EINVAL");
  }
  if (typeof raw.status !== "string" || !(ROUTINE_RUN_STATUSES as readonly string[]).includes(raw.status)) {
    throw new RoutinesError("Routine history status is invalid", "EINVAL");
  }
  const entry: RoutineHistoryEntry = {
    id,
    routineId,
    routineName,
    startedAt: new Date(raw.startedAt).toISOString(),
    finishedAt: new Date(raw.finishedAt).toISOString(),
    status: raw.status as RoutineRunStatus,
    meta: normalizeHistoryMeta(raw.meta),
  };
  if (raw.errorCode !== undefined && raw.errorCode !== null && raw.errorCode !== "") {
    const code = normalizeErrorCode(raw.errorCode);
    if (!code) throw new RoutinesError("Routine history errorCode is invalid", "EINVAL");
    entry.errorCode = code;
  }
  assertNoSecrets([routineName, entry.meta.workspace, entry.meta.sessionPath]);
  return entry;
}

function parseHistoryLine(line: string): RoutineHistoryEntry | null {
  const text = String(line || "").trim();
  if (!text) return null;
  try {
    return validateHistoryEntry(JSON.parse(text));
  } catch {
    return null;
  }
}

function readHistoryFile(file: string): RoutineHistoryEntry[] {
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > ROUTINES_HISTORY_MAX_BYTES) {
      if (st.isFile() && st.size > ROUTINES_HISTORY_MAX_BYTES) quarantineStoreFile(file, "oversized");
      return [];
    }
  } catch {
    return [];
  }
  let raw = "";
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const entries: RoutineHistoryEntry[] = [];
  for (const line of raw.split("\n")) {
    const entry = parseHistoryLine(line);
    if (entry) entries.push(entry);
  }
  return entries;
}

function writeNewHistoryFile(file: string, lines: string[]): void {
  const dir = path.dirname(file);
  ensureRoutinesDir(dir);
  const body = lines.join("");
  if (Buffer.byteLength(body, "utf8") > ROUTINES_HISTORY_MAX_BYTES) {
    throw new RoutinesError("Routine history is too large", "ETOOLARGE");
  }
  const tmp = path.join(dir, `.routines-history.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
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
    if (error instanceof RoutinesError) throw error;
    throw new RoutinesError("Could not write routine history", "EIO");
  }
}

function appendRoutineHistoryUnlocked(configRoot: string, entryInput: unknown): RoutineHistoryEntry {
  const entry = validateHistoryEntry(entryInput);
  const root = normalizeRoot(configRoot);
  ensureRoutinesDir(root);
  const file = routinesHistoryFilePath(configRoot);
  const rotated = routinesHistoryRotatedPath(configRoot);
  const line = JSON.stringify(entry) + "\n";
  const lineBytes = Buffer.byteLength(line, "utf8");
  if (lineBytes > ROUTINES_HISTORY_MAX_BYTES) {
    throw new RoutinesError("Routine history entry is too large", "ETOOLARGE");
  }
  let currentRaw = "";
  let currentOversized = false;
  try {
    const st = statSync(file);
    if (st.isFile()) {
      if (st.size > ROUTINES_HISTORY_MAX_BYTES) currentOversized = true;
      else currentRaw = readFileSync(file, "utf8");
    }
  } catch {
    currentRaw = "";
  }
  if (currentOversized) {
    // Preserve the oversized history before starting a fresh current file.
    quarantineStoreFile(file, "oversized");
    try {
      if (existsSync(file)) unlinkSync(file);
    } catch {
      // ignore
    }
    writeNewHistoryFile(file, [line]);
    return entry;
  }
  const currentLines = currentRaw.split("\n").filter((item) => item.trim());
  const currentBytes = Buffer.byteLength(currentRaw, "utf8");
  const needsRotation =
    currentLines.length + 1 > ROUTINES_HISTORY_MAX_ENTRIES || currentBytes + lineBytes > ROUTINES_HISTORY_MAX_BYTES;
  if (!needsRotation) {
    try {
      const fd = openSync(file, "a", 0o600);
      try {
        const buf = Buffer.from(line, "utf8");
        let offset = 0;
        while (offset < buf.length) offset += writeSync(fd, buf, offset, buf.length - offset);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      try {
        chmodSync(file, 0o600);
      } catch {
        // ignore
      }
      fsyncDirectory(root);
    } catch (error) {
      if (error instanceof RoutinesError) throw error;
      throw new RoutinesError("Could not append routine history", "EIO");
    }
    return entry;
  }
  // Rotation: current becomes `.1` (bounded by 500 / 512 KB), new current holds the incoming entry.
  try {
    if (existsSync(rotated)) {
      try {
        unlinkSync(rotated);
      } catch {
        // ignore
      }
    }
    if (existsSync(file)) renameSync(file, rotated);
    try {
      chmodSync(rotated, 0o600);
    } catch {
      // ignore
    }
  } catch (error) {
    throw new RoutinesError("Could not rotate routine history", "EIO");
  }
  writeNewHistoryFile(file, [line]);
  return entry;
}

export function appendRoutineHistory(configRoot: string, entryInput: unknown): RoutineHistoryEntry {
  const root = normalizeRoot(configRoot);
  return withFileLockSync(routinesHistoryFilePath(root), () => appendRoutineHistoryUnlocked(root, entryInput));
}

export function listRoutineHistory(configRoot: string, query: RoutineHistoryQuery = {}): RoutineHistoryResult {
  if (!isPlainObject(query)) throw new RoutinesError("Routine history query must be an object", "EINVAL");
  const unknownKey = Object.keys(query).find((key) => !["routineId", "status", "limit"].includes(key));
  if (unknownKey) throw new RoutinesError(`Unknown routine history query field: ${unknownKey}`, "EINVAL");
  let routineIdFilter = "";
  if (query.routineId !== undefined && query.routineId !== null && query.routineId !== "") {
    if (typeof query.routineId !== "string") throw new RoutinesError("Invalid routineId filter", "EINVAL");
    routineIdFilter = query.routineId.trim();
    if (routineIdFilter && !ID_RE.test(routineIdFilter)) throw new RoutinesError("Invalid routineId filter", "EINVAL");
  }
  let statusFilter = "";
  if (query.status !== undefined && query.status !== null && query.status !== "" && query.status !== "all") {
    if (typeof query.status !== "string" || !(ROUTINE_RUN_STATUSES as readonly string[]).includes(query.status)) {
      throw new RoutinesError("Invalid routine history status filter", "EINVAL");
    }
    statusFilter = query.status;
  }
  let limit = 100;
  if (query.limit !== undefined && query.limit !== null) {
    if (typeof query.limit !== "number" || !Number.isInteger(query.limit) || query.limit < 1) {
      throw new RoutinesError("Invalid routine history limit", "EINVAL");
    }
    limit = Math.min(ROUTINES_HISTORY_MAX_ENTRIES, query.limit);
  }
  const root = normalizeRoot(configRoot);
  const rotated = readHistoryFile(routinesHistoryRotatedPath(root));
  const current = readHistoryFile(routinesHistoryFilePath(root));
  const seen = new Set<string>();
  const merged: RoutineHistoryEntry[] = [];
  for (const entry of [...current, ...rotated]) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    merged.push(entry);
  }
  merged.sort((a, b) => {
    const started = Date.parse(b.startedAt) - Date.parse(a.startedAt);
    if (started !== 0) return started;
    const finished = Date.parse(b.finishedAt) - Date.parse(a.finishedAt);
    if (finished !== 0) return finished;
    return b.id.localeCompare(a.id);
  });
  const filtered = merged.filter((entry) => {
    if (routineIdFilter && entry.routineId !== routineIdFilter) return false;
    if (statusFilter && entry.status !== statusFilter) return false;
    return true;
  });
  const bounded = filtered.slice(0, ROUTINES_HISTORY_MAX_ENTRIES);
  return {
    entries: bounded.slice(0, limit),
    total: bounded.length,
    limit,
    maxEntries: ROUTINES_HISTORY_MAX_ENTRIES,
    maxBytes: ROUTINES_HISTORY_MAX_BYTES,
  };
}

/* ------------------------------------------------------------------ */
/* Service: scheduler + runner + locks                                 */
/* ------------------------------------------------------------------ */

export interface RoutinesServiceOptions {
  getConfigRoot: () => string;
  runner: RoutineRunner;
  now?: () => number;
  tickIntervalMs?: number;
  broadcast?: (channel: string, payload?: unknown) => void;
  log?: (message: string) => void;
  autoTickOnStart?: boolean;
}

interface RunnerOutcome {
  status: RoutineRunStatus;
  errorCode?: string;
  error?: string;
}

export class RoutinesService {
  private readonly getConfigRoot: () => string;
  private readonly runner: RoutineRunner;
  private readonly now: () => number;
  private readonly tickIntervalMs: number;
  private readonly broadcast?: (channel: string, payload?: unknown) => void;
  private readonly log?: (message: string) => void;
  private readonly autoTickOnStart: boolean;
  private readonly runLocks = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private tickInFlight = false;

  constructor(options: RoutinesServiceOptions) {
    this.getConfigRoot = options.getConfigRoot;
    this.runner = options.runner;
    this.now = options.now || (() => Date.now());
    const interval = Number(options.tickIntervalMs);
    this.tickIntervalMs = Number.isFinite(interval) && interval >= 10 ? Math.floor(interval) : ROUTINES_DEFAULT_TICK_MS;
    this.broadcast = options.broadcast;
    this.log = options.log;
    this.autoTickOnStart = options.autoTickOnStart !== false;
  }

  get running(): boolean {
    return this.started;
  }

  get schedulerRunning(): boolean {
    return this.started;
  }

  get intervalMs(): number {
    return this.tickIntervalMs;
  }

  private root(): string {
    return this.getConfigRoot();
  }

  private emit(reason: string, payload: Record<string, unknown> = {}): void {
    try {
      this.broadcast?.("routines:changed", { reason, ...payload });
    } catch {
      // broadcast must never break routine execution
    }
  }

  private logError(message: string): void {
    try {
      this.log?.(message);
    } catch {
      // ignore
    }
  }

  list(): RoutineListResult {
    return {
      routines: listRoutines(this.root(), this.now()),
      maxRoutines: ROUTINES_MAX_ROUTINES,
      schedulerRunning: this.started,
      tickIntervalMs: this.tickIntervalMs,
    };
  }

  get(idInput: unknown): Routine | null {
    return getRoutine(this.root(), idInput, this.now());
  }

  create(input: unknown): Routine {
    const routine = createRoutine(this.root(), input, this.now());
    this.emit("create", { id: routine.id, enabled: false });
    return routine;
  }

  update(idInput: unknown, patch: unknown): Routine {
    const routine = updateRoutine(this.root(), idInput, patch, this.now());
    this.emit("update", { id: routine.id, enabled: routine.enabled });
    return routine;
  }

  delete(idInput: unknown): { deleted: boolean; id: string } {
    const result = deleteRoutine(this.root(), idInput, this.now());
    if (result.deleted) this.emit("delete", { id: result.id });
    return result;
  }

  setEnabled(idInput: unknown, enabledInput: unknown): Routine {
    const routine = setRoutineEnabled(this.root(), idInput, enabledInput, this.now());
    this.emit(enabledInput ? "enable" : "disable", { id: routine.id, enabled: routine.enabled });
    return routine;
  }

  history(query: RoutineHistoryQuery = {}): RoutineHistoryResult {
    return listRoutineHistory(this.root(), query);
  }

  runRoutine(idInput: unknown, options: { manual?: boolean } = {}): Promise<RoutineRunResult> {
    return this.executeRoutine(idInput, { manual: options.manual === true });
  }

  private async executeRoutine(idInput: unknown, options: { manual: boolean }): Promise<RoutineRunResult> {
    const id = normalizeId(idInput);
    const root = this.root();
    const nowMs = this.now();
    const stored = loadRoutines(root, nowMs);
    const current = stored.find((routine) => routine.id === id);
    if (!current) {
      const unavailable = getSkippedRaw(stored).some((raw) => isPlainObject(raw) && raw.id === id);
      if (unavailable) throw new RoutinesError("Routine workspace is unavailable", "ENOENT");
      throw new RoutinesError("Routine not found", "ENOENT");
    }

    const startedAt = new Date(nowMs).toISOString();
    const meta: RoutineHistoryMeta = {
      actionType: current.action.type,
      ...(current.workspace ? { workspace: current.workspace } : {}),
      chars: actionContentChars(current.action),
    };

    if (!options.manual && !current.enabled) {
      const finishedAt = new Date(this.now()).toISOString();
      const entry: RoutineHistoryEntry = {
        id: `rhe_${randomBytes(8).toString("hex")}`,
        routineId: current.id,
        routineName: current.name,
        startedAt,
        finishedAt,
        status: "skipped",
        errorCode: "EDISABLED",
        meta,
      };
      this.appendHistorySafe(root, entry);
      return {
        ok: false,
        routineId: current.id,
        routineName: current.name,
        status: "skipped",
        startedAt,
        finishedAt,
        durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
        errorCode: "EDISABLED",
        error: "Routine is disabled",
        entry,
        routine: cloneRoutine(current),
      };
    }

    if (this.runLocks.has(id)) {
      const finishedAt = new Date(this.now()).toISOString();
      const entry: RoutineHistoryEntry = {
        id: `rhe_${randomBytes(8).toString("hex")}`,
        routineId: current.id,
        routineName: current.name,
        startedAt,
        finishedAt,
        status: "skipped",
        errorCode: "EBUSY",
        meta,
      };
      this.appendHistorySafe(root, entry);
      return {
        ok: false,
        routineId: current.id,
        routineName: current.name,
        status: "skipped",
        startedAt,
        finishedAt,
        durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)),
        errorCode: "EBUSY",
        error: "Routine is already running",
        entry,
        routine: cloneRoutine(current),
      };
    }

    this.runLocks.add(id);
    let outcome: RunnerOutcome = { status: "ok" };
    const redactions = [current.workspace, ...actionRedactionValues(current.action)];
    try {
      const runnerResult = await Promise.resolve(this.runner(cloneRoutine(current), { manual: options.manual }));
      outcome = this.interpretRunnerResult(runnerResult, redactions);
    } catch (error) {
      const code =
        normalizeErrorCode(error && typeof error === "object" ? (error as any).code : undefined) || "ERUNNER";
      outcome = {
        status: "error",
        errorCode: code,
        error: sanitizeRoutineError(error, redactions),
      };
    } finally {
      this.runLocks.delete(id);
    }

    const finishedMs = this.now();
    const finishedAt = new Date(finishedMs).toISOString();
    const sanitizedError =
      outcome.status === "error"
        ? sanitizeRoutineError(outcome.error || "Routine run failed", redactions)
        : undefined;
    const errorCode =
      outcome.status === "ok" ? undefined : normalizeErrorCode(outcome.errorCode) || (outcome.status === "skipped" ? "ESKIPPED" : "ERUNNER");
    const entry: RoutineHistoryEntry = {
      id: `rhe_${randomBytes(8).toString("hex")}`,
      routineId: current.id,
      routineName: current.name,
      startedAt,
      finishedAt,
      status: outcome.status,
      ...(errorCode ? { errorCode } : {}),
      meta,
    };
    this.appendHistorySafe(root, entry);

    let updatedRoutine = cloneRoutine(current);
    try {
      updatedRoutine = withFileLockSync(routinesFilePath(root), () => {
        const latest = loadRoutines(root, finishedMs);
        const index = latest.findIndex((routine) => routine.id === id);
        if (index < 0) return cloneRoutine(current);
        const next = cloneRoutine(latest[index]);
        next.lastRunAt = startedAt;
        next.lastRunStatus = outcome.status;
        if (outcome.status === "error" && sanitizedError) next.lastError = sanitizedError;
        else delete next.lastError;
        if (next.enabled) next.nextRunAt = computeNextRunAt(next.trigger, finishedMs);
        else delete next.nextRunAt;
        latest[index] = next;
        saveRoutines(root, latest);
        return cloneRoutine(next);
      });
    } catch (error) {
      this.logError(`routines: failed to persist run state: ${sanitizeRoutineError(error)}`);
    }

    this.emit("run", {
      id,
      status: outcome.status,
      manual: options.manual,
      ...(updatedRoutine.enabled !== undefined ? { enabled: updatedRoutine.enabled } : {}),
    });

    return {
      ok: outcome.status === "ok",
      routineId: current.id,
      routineName: current.name,
      status: outcome.status,
      startedAt,
      finishedAt,
      durationMs: Math.max(0, finishedMs - nowMs),
      ...(errorCode ? { errorCode } : {}),
      ...(sanitizedError ? { error: sanitizedError } : {}),
      entry,
      routine: updatedRoutine,
    };
  }

  private interpretRunnerResult(result: unknown, redactions: Array<string | undefined>): RunnerOutcome {
    if (result === undefined || result === null) return { status: "ok" };
    if (typeof result === "object") {
      const value = result as RoutineRunnerResult;
      if (value.status === "skipped") {
        return { status: "skipped", errorCode: normalizeErrorCode(value.errorCode) || "ESKIPPED" };
      }
      if (value.status === "error" || value.ok === false) {
        return {
          status: "error",
          errorCode: normalizeErrorCode(value.errorCode) || "ERUNNER",
          error: sanitizeRoutineError(value.error ?? "Routine run failed", redactions),
        };
      }
    }
    return { status: "ok" };
  }

  private appendHistorySafe(root: string, entry: RoutineHistoryEntry): void {
    try {
      appendRoutineHistory(root, entry);
    } catch (error) {
      this.logError(`routines: failed to append history: ${sanitizeRoutineError(error)}`);
    }
  }

  /** Runs all enabled due routines once (at most one run per routine per tick). */
  async tick(): Promise<RoutineRunResult[]> {
    if (this.tickInFlight) return [];
    this.tickInFlight = true;
    const results: RoutineRunResult[] = [];
    try {
      const nowMs = this.now();
      const routines = listRoutines(this.root(), nowMs);
      for (const routine of routines) {
        if (!routine.enabled || !routine.nextRunAt) continue;
        if (!isRoutineDue(routine, nowMs)) continue;
        if (this.runLocks.has(routine.id)) continue;
        try {
          results.push(await this.executeRoutine(routine.id, { manual: false }));
        } catch (error) {
          this.logError(`routines: scheduled run failed: ${sanitizeRoutineError(error)}`);
        }
      }
      return results;
    } finally {
      this.tickInFlight = false;
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.timer = setInterval(() => {
      void this.tick().catch((error) => this.logError(`routines: tick failed: ${sanitizeRoutineError(error)}`));
    }, this.tickIntervalMs);
    const maybeUnref = this.timer as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === "function") maybeUnref.unref();
    if (this.autoTickOnStart) {
      void this.tick().catch((error) => this.logError(`routines: startup tick failed: ${sanitizeRoutineError(error)}`));
    }
  }

  stop(): void {
    this.started = false;
    if (this.timer) {
      try {
        clearInterval(this.timer);
      } catch {
        // ignore
      }
      this.timer = null;
    }
  }
}
