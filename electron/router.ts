/**
 * Model Router + Usage/Cost Guard backend for Pi Nook (v0.5.0 step 21).
 *
 * Pure Node (no Electron imports) so it can be unit-tested directly with an
 * injected clock and reused from the main process. Storage lives under
 * `<configRoot>/router.json` and `<configRoot>/usage-ledger.json`, where
 * `configRoot` is `<config>/pi-nook` (the same root as inbox/focus/routines).
 *
 * Invariants:
 *  - router and guard are disabled by default: loading a missing/corrupt file
 *    returns the disabled defaults and never changes behavior;
 *  - config dir is 0700, files are 0600 atomic (same-dir temp + fsync + rename
 *    + dir fsync), max 2 MB per file, temp artifacts cleaned on failure;
 *  - strict config schema validation rejects unknown fields/secrets, bad ids,
 *    negative prices/limits and more than 50 rules;
 *  - usage ledger is bounded to 5000 entries and 90 days, stores only token
 *    counts/cost estimates metadata — never prompt bodies, messages or secrets;
 *  - unknown pricing never fabricates cost (0 + estimated:true);
 *  - preview prompts stay in memory only and are never persisted.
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
import { isPlainRecord, quarantineStoreFile, readJsonStore, withFileLockSync } from "./safe-json-store.ts";
import {
  ROUTER_CLASSIFY_MAX_CHARS,
  ROUTER_MAX_AVAILABLE_MODELS,
  ROUTER_MAX_FILE_BYTES,
  ROUTER_MAX_PREVIEW_PROMPT_CHARS,
  ROUTER_PROVIDER_ID_RE,
  ROUTER_SCHEMA_VERSION,
  ROUTER_THINKING_LEVELS,
  ROUTER_USAGE_MAX_AGE_DAYS,
  ROUTER_USAGE_MAX_ENTRIES,
  RouterError,
  buildUsageSummary,
  containsRouterSecret,
  defaultRouterConfig,
  estimateCostUsd,
  evaluateGuard,
  getModelPricing,
  modelKey,
  normalizeRouterConfig,
  routePrompt,
  type RouterAvailableModel,
  type RouterConfig,
  type RouterGuardConfig,
  type RouterRouteInput,
  type RouterRouteResult,
  type RouterUsageEntry,
  type RouterUsageSummary,
  type RouterUsageSummaryResult,
} from "../src/lib/model-router.ts";

export { RouterError, defaultRouterConfig, normalizeRouterConfig, validateRouterConfig } from "../src/lib/model-router.ts";
export type { RouterConfig, RouterGuardConfig, RouterRouteInput, RouterRouteResult, RouterUsageEntry, RouterUsageSummary, RouterUsageSummaryResult } from "../src/lib/model-router.ts";

export const ROUTER_CONFIG_FILENAME = "router.json";
export const ROUTER_USAGE_FILENAME = "usage-ledger.json";

export interface RouterUsageRecordResult {
  ok: true;
  entry: RouterUsageEntry;
  count: number;
  summary: RouterUsageSummaryResult;
}

export interface RouterUsageResetResult {
  ok: true;
  cleared: number;
  summary: RouterUsageSummaryResult;
}

export interface RouterStoreOptions {
  now?: number;
}

function normalizeRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) throw new RouterError("Router config root is required", "EINVAL");
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new RouterError("Router config root is invalid", "EINVAL");
  return path.resolve(raw);
}

export function routerConfigPath(configRoot: string): string {
  return path.join(normalizeRoot(configRoot), ROUTER_CONFIG_FILENAME);
}

export function usageLedgerPath(configRoot: string): string {
  return path.join(normalizeRoot(configRoot), ROUTER_USAGE_FILENAME);
}

function normalizeNow(value: unknown): number {
  if (value === undefined || value === null) return Date.now();
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RouterError("Router clock must be a finite timestamp", "EINVAL");
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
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

function ensureRouterDir(configRoot: string): string {
  const dir = normalizeRoot(configRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  return dir;
}

function readBoundedJson(file: string, maxBytes: number): unknown | null {
  const result = readJsonStore(file, { maxBytes });
  return result.status === "ok" ? result.raw : null;
}

function writeJsonAtomic(configRoot: string, filename: string, data: unknown): void {
  const dir = ensureRouterDir(configRoot);
  const file = path.join(dir, filename);
  const body = `${JSON.stringify(data, null, 2)}\n`;
  if (Buffer.byteLength(body, "utf8") > ROUTER_MAX_FILE_BYTES) {
    throw new RouterError(`${filename} is too large`, "ETOOLARGE");
  }
  const tmp = path.join(dir, `.${filename}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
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
    if (error instanceof RouterError) throw error;
    throw new RouterError(`Could not write ${filename}`, "EIO");
  }
}

// ---------------------------------------------------------------------------
// Router config store
// ---------------------------------------------------------------------------

/** Load the router config; missing/corrupt/invalid files fall back to disabled defaults. */
export function loadRouterConfig(configRoot: string): RouterConfig {
  const file = routerConfigPath(configRoot);
  const raw = readBoundedJson(file, ROUTER_MAX_FILE_BYTES);
  if (raw === null) return defaultRouterConfig();
  try {
    return normalizeRouterConfig(raw);
  } catch {
    quarantineStoreFile(file, "corrupt");
    return defaultRouterConfig();
  }
}

/** Strictly validate and atomically persist the router config (0600, 2 MB cap). */
export function saveRouterConfig(configRoot: string, input: unknown): RouterConfig {
  const normalized = normalizeRouterConfig(input);
  const file = routerConfigPath(configRoot);
  withFileLockSync(file, () => {
    // Preserve damaged/oversized/invalid bytes before replacing the config.
    loadRouterConfig(configRoot);
    writeJsonAtomic(configRoot, ROUTER_CONFIG_FILENAME, normalized);
  });
  return normalized;
}

// ---------------------------------------------------------------------------
// Usage ledger store
// ---------------------------------------------------------------------------

interface StoredLedger {
  version: number;
  entries: RouterUsageEntry[];
}

const LEDGER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;

function normalizeTimestamp(value: unknown): { iso: string; ms: number } | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return { iso: new Date(value).toISOString(), ms: value };
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return { iso: new Date(ms).toISOString(), ms };
}

function sanitizeTokenField(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > 10_000_000) return null;
  return value;
}

/** Lenient parse of a stored ledger entry; malformed entries are skipped. */
function parseLedgerEntry(raw: unknown): RouterUsageEntry | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id || !LEDGER_ID_RE.test(id)) return null;
  const ts = normalizeTimestamp(raw.timestamp);
  if (!ts) return null;
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
  const modelId = typeof raw.modelId === "string" ? raw.modelId.trim() : "";
  if (!provider || !ROUTER_PROVIDER_ID_RE.test(provider) || !modelId || modelId.length > 200) return null;
  if (containsRouterSecret(provider) || containsRouterSecret(modelId)) return null;
  const inputTokens = sanitizeTokenField(raw.inputTokens);
  const outputTokens = sanitizeTokenField(raw.outputTokens);
  const cacheReadTokens = sanitizeTokenField(raw.cacheReadTokens);
  const cacheWriteTokens = sanitizeTokenField(raw.cacheWriteTokens);
  if (inputTokens === null || outputTokens === null || cacheReadTokens === null || cacheWriteTokens === null) return null;
  let sessionId: string | undefined;
  if (raw.sessionId !== undefined && raw.sessionId !== null) {
    if (typeof raw.sessionId !== "string") return null;
    const candidate = raw.sessionId.trim();
    if (candidate.length > 120 || /[\u0000-\u001f\u007f]/.test(candidate) || containsRouterSecret(candidate)) return null;
    if (candidate) sessionId = candidate;
  }
  let costUsd: number | undefined;
  if (raw.costUsd !== undefined && raw.costUsd !== null) {
    if (typeof raw.costUsd !== "number" || !Number.isFinite(raw.costUsd) || raw.costUsd < 0 || raw.costUsd > 1_000_000_000) return null;
    costUsd = raw.costUsd;
  }
  let durationMs: number | undefined;
  if (raw.durationMs !== undefined && raw.durationMs !== null) {
    if (typeof raw.durationMs !== "number" || !Number.isFinite(raw.durationMs) || raw.durationMs < 0) return null;
    durationMs = raw.durationMs;
  }
  const entry: RouterUsageEntry = {
    id,
    timestamp: ts.iso,
    provider,
    modelId,
    ...(sessionId ? { sessionId } : {}),
    inputTokens,
    outputTokens,
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(raw.estimated === true ? { estimated: true } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
  return entry;
}

function pruneEntries(entries: RouterUsageEntry[], now: number): RouterUsageEntry[] {
  const cutoff = now - ROUTER_USAGE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  const kept = entries.filter((entry) => {
    const ms = Date.parse(entry.timestamp);
    return Number.isFinite(ms) && ms >= cutoff && ms <= now + 24 * 60 * 60 * 1000;
  });
  kept.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) || a.id.localeCompare(b.id));
  return kept.length > ROUTER_USAGE_MAX_ENTRIES ? kept.slice(-ROUTER_USAGE_MAX_ENTRIES) : kept;
}

/** Load the bounded local usage ledger; corrupt files fall back to an empty ledger. */
export function loadUsageLedger(configRoot: string, options: RouterStoreOptions = {}): StoredLedger {
  const file = usageLedgerPath(configRoot);
  const raw = readBoundedJson(file, ROUTER_MAX_FILE_BYTES);
  if (!isPlainRecord(raw) || raw.version !== ROUTER_SCHEMA_VERSION || !Array.isArray(raw.entries)) {
    if (raw !== null) quarantineStoreFile(file, "corrupt");
    return { version: ROUTER_SCHEMA_VERSION, entries: [] };
  }
  let now: number;
  try {
    now = normalizeNow(options.now);
  } catch {
    now = Date.now();
  }
  const seen = new Set<string>();
  const entries: RouterUsageEntry[] = [];
  for (const item of raw.entries.slice(0, ROUTER_USAGE_MAX_ENTRIES * 2)) {
    const entry = parseLedgerEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  return { version: ROUTER_SCHEMA_VERSION, entries: pruneEntries(entries, now) };
}

function saveUsageLedger(configRoot: string, ledger: StoredLedger, now: number): StoredLedger {
  let entries = pruneEntries(ledger.entries, now);
  const buildBody = (list: RouterUsageEntry[]) =>
    `${JSON.stringify({ version: ROUTER_SCHEMA_VERSION, entries: list }, null, 2)}\n`;
  let body = buildBody(entries);
  while (Buffer.byteLength(body, "utf8") > ROUTER_MAX_FILE_BYTES && entries.length > 0) {
    entries = entries.slice(1);
    body = buildBody(entries);
  }
  if (Buffer.byteLength(body, "utf8") > ROUTER_MAX_FILE_BYTES) {
    throw new RouterError("Usage ledger is too large", "ETOOLARGE");
  }
  writeJsonAtomic(configRoot, ROUTER_USAGE_FILENAME, { version: ROUTER_SCHEMA_VERSION, entries });
  return { version: ROUTER_SCHEMA_VERSION, entries };
}

function summaryFor(config: RouterConfig, entries: RouterUsageEntry[], now: number, sessionId?: string | null): RouterUsageSummaryResult {
  const summary = buildUsageSummary(entries, { now, sessionId });
  const guard = evaluateGuard(config.guard, summary, { validateDowngrade: false });
  return { ...summary, guard };
}

export interface RouterUsageRecordInput {
  provider?: unknown;
  modelId?: unknown;
  sessionId?: unknown;
  inputTokens?: unknown;
  outputTokens?: unknown;
  cacheReadTokens?: unknown;
  cacheWriteTokens?: unknown;
  costUsd?: unknown;
  estimated?: unknown;
  durationMs?: unknown;
}

const RECORD_USAGE_KEYS = new Set([
  "provider",
  "modelId",
  "sessionId",
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "costUsd",
  "estimated",
  "durationMs",
]);

/** Validate and append one usage entry (no prompt bodies or secrets accepted). */
export function recordUsage(configRoot: string, input: unknown, options: RouterStoreOptions = {}): RouterUsageRecordResult {
  if (!isPlainObject(input)) throw new RouterError("Usage entry must be an object", "EINVAL");
  for (const key of Object.keys(input)) {
    if (RECORD_USAGE_KEYS.has(key)) continue;
    if (/^(?:prompt|promptBody|message|messages|text|body|content|apiKey|secret|token|password)$/i.test(key)) {
      throw new RouterError(`Usage entries must not contain prompt bodies or secrets (${key})`, "ESECRET");
    }
    throw new RouterError(`Unknown usage entry field: ${key}`, "EINVAL");
  }
  const now = normalizeNow(options.now);
  const provider = typeof input.provider === "string" ? input.provider.trim() : "";
  if (!provider || !ROUTER_PROVIDER_ID_RE.test(provider)) throw new RouterError("Usage provider id is invalid", "EINVAL");
  if (containsRouterSecret(provider)) throw new RouterError("Usage entries must not contain secrets", "ESECRET");
  if (typeof input.modelId !== "string") throw new RouterError("Usage modelId must be a string", "EINVAL");
  const modelId = input.modelId.trim();
  if (!modelId || modelId.length > 200 || /[\u0000-\u001f\u007f]/.test(modelId)) throw new RouterError("Usage modelId is invalid", "EINVAL");
  if (containsRouterSecret(modelId)) throw new RouterError("Usage entries must not contain secrets", "ESECRET");
  let sessionId: string | undefined;
  if (input.sessionId !== undefined && input.sessionId !== null) {
    if (typeof input.sessionId !== "string") throw new RouterError("Usage sessionId must be a string", "EINVAL");
    const candidate = input.sessionId.trim();
    if (candidate.length > 120 || /[\u0000-\u001f\u007f]/.test(candidate)) throw new RouterError("Usage sessionId is invalid", "EINVAL");
    if (containsRouterSecret(candidate)) throw new RouterError("Usage entries must not contain secrets", "ESECRET");
    if (candidate) sessionId = candidate;
  }
  const tokenField = (value: unknown, field: string): number => {
    if (value === undefined || value === null) return 0;
    if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > 10_000_000) {
      throw new RouterError(`Usage ${field} must be a non-negative integer`, "EINVAL");
    }
    return value;
  };
  const inputTokens = tokenField(input.inputTokens, "inputTokens");
  const outputTokens = tokenField(input.outputTokens, "outputTokens");
  const cacheReadTokens = tokenField(input.cacheReadTokens, "cacheReadTokens");
  const cacheWriteTokens = tokenField(input.cacheWriteTokens, "cacheWriteTokens");
  let costUsd: number | undefined;
  if (input.costUsd !== undefined && input.costUsd !== null) {
    if (typeof input.costUsd !== "number" || !Number.isFinite(input.costUsd) || input.costUsd < 0 || input.costUsd > 1_000_000_000) {
      throw new RouterError("Usage costUsd must be a non-negative finite number", "EINVAL");
    }
    costUsd = input.costUsd;
  }
  let durationMs: number | undefined;
  if (input.durationMs !== undefined && input.durationMs !== null) {
    if (typeof input.durationMs !== "number" || !Number.isFinite(input.durationMs) || input.durationMs < 0) {
      throw new RouterError("Usage durationMs must be a non-negative number", "EINVAL");
    }
    durationMs = input.durationMs;
  }
  if (input.estimated !== undefined && typeof input.estimated !== "boolean") {
    throw new RouterError("Usage estimated must be a boolean", "EINVAL");
  }
  const config = loadRouterConfig(configRoot);
  let estimated = input.estimated === true;
  if (costUsd === undefined) {
    const pricing = getModelPricing(config, { provider, id: modelId });
    const computed = estimateCostUsd(pricing, { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
    if (computed === null) {
      costUsd = 0;
      estimated = true;
    } else {
      costUsd = computed;
      estimated = true;
    }
  }
  const entry: RouterUsageEntry = {
    id: `usg_${randomBytes(8).toString("hex")}`,
    timestamp: new Date(now).toISOString(),
    provider,
    modelId,
    ...(sessionId ? { sessionId } : {}),
    inputTokens,
    outputTokens,
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    costUsd,
    ...(estimated ? { estimated: true } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
  const { ledger: nextLedger } = withFileLockSync(usageLedgerPath(configRoot), () => {
    const ledger = loadUsageLedger(configRoot, { now });
    const next = saveUsageLedger(configRoot, { version: ROUTER_SCHEMA_VERSION, entries: [...ledger.entries, entry] }, now);
    return { ledger: next };
  });
  return {
    ok: true,
    entry,
    count: nextLedger.entries.length,
    summary: summaryFor(config, nextLedger.entries, now, sessionId ?? null),
  };
}

/** Return today/month/session/provider/model totals plus the current guard evaluation. */
export function getUsageSummary(
  configRoot: string,
  options: { now?: number; sessionId?: string | null } = {},
): RouterUsageSummaryResult {
  const now = normalizeNow(options.now);
  let sessionId: string | null = null;
  if (options.sessionId !== undefined && options.sessionId !== null) {
    if (typeof options.sessionId !== "string") throw new RouterError("Usage sessionId must be a string", "EINVAL");
    const candidate = options.sessionId.trim();
    if (candidate.length > 120 || /[\u0000-\u001f\u007f]/.test(candidate)) throw new RouterError("Usage sessionId is invalid", "EINVAL");
    sessionId = candidate || null;
  }
  const config = loadRouterConfig(configRoot);
  const ledger = loadUsageLedger(configRoot, { now });
  return summaryFor(config, ledger.entries, now, sessionId);
}

/** Explicitly clear the local usage ledger. */
export function resetUsage(configRoot: string, options: RouterStoreOptions = {}): RouterUsageResetResult {
  const now = normalizeNow(options.now);
  const config = loadRouterConfig(configRoot);
  const cleared = withFileLockSync(usageLedgerPath(configRoot), () => {
    const ledger = loadUsageLedger(configRoot, { now });
    saveUsageLedger(configRoot, { version: ROUTER_SCHEMA_VERSION, entries: [] }, now);
    return ledger.entries.length;
  });
  return { ok: true, cleared, summary: summaryFor(config, [], now, null) };
}

// ---------------------------------------------------------------------------
// Preview (route without persisting the prompt)
// ---------------------------------------------------------------------------

const PREVIEW_KEYS = new Set([
  "prompt",
  "hasImages",
  "imageCount",
  "attachments",
  "contextTokens",
  "provider",
  "modelId",
  "thinking",
  "sessionId",
  "estimatedInputTokens",
  "estimatedOutputTokens",
  "estimatedCacheReadTokens",
  "estimatedCacheWriteTokens",
  "availableModels",
]);

function sanitizeAvailableModels(raw: unknown): RouterAvailableModel[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new RouterError("availableModels must be an array", "EINVAL");
  if (raw.length > ROUTER_MAX_AVAILABLE_MODELS * 2) throw new RouterError("availableModels is too large", "EINVAL");
  const out: RouterAvailableModel[] = [];
  for (const item of raw.slice(0, ROUTER_MAX_AVAILABLE_MODELS)) {
    if (!isPlainObject(item)) continue;
    const provider = typeof item.provider === "string" ? item.provider.trim() : "";
    const id = typeof item.id === "string" ? item.id.trim() : typeof item.modelId === "string" ? item.modelId.trim() : "";
    if (!provider || !id || !ROUTER_PROVIDER_ID_RE.test(provider) || id.length > 200) continue;
    const model: RouterAvailableModel = { provider, id };
    if (typeof item.name === "string" && item.name.trim()) model.name = item.name.trim().slice(0, 120);
    if (typeof item.contextWindow === "number" && Number.isFinite(item.contextWindow) && item.contextWindow >= 0) model.contextWindow = Math.floor(item.contextWindow);
    if (item.reasoning === true) model.reasoning = true;
    if (typeof item.enabled === "boolean") model.enabled = item.enabled;
    if (isPlainObject(item.pricing)) {
      const pricing: RouterAvailableModel["pricing"] = {};
      for (const field of ["inputPerMillion", "outputPerMillion", "cacheReadPerMillion", "cacheWritePerMillion"] as const) {
        const value = item.pricing[field];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000) pricing[field] = value;
      }
      if (Object.keys(pricing).length > 0) model.pricing = pricing;
    }
    if (isPlainObject(item.cost)) {
      const cost: NonNullable<RouterAvailableModel["cost"]> = {};
      for (const field of ["input", "output", "cacheRead", "cacheWrite", "inputPerMillion", "outputPerMillion", "cacheReadPerMillion", "cacheWritePerMillion"] as const) {
        const value = item.cost[field];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000) cost[field] = value;
      }
      if (Object.keys(cost).length > 0) model.cost = cost;
    }
    out.push(model);
  }
  return out;
}

function sanitizeAttachments(raw: unknown): RouterRouteInput["attachments"] {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0 || raw > 100) throw new RouterError("attachments count is out of range", "EINVAL");
    return Math.floor(raw);
  }
  if (!Array.isArray(raw)) throw new RouterError("attachments must be a number or array", "EINVAL");
  if (raw.length > 100) throw new RouterError("attachments is limited to 100 entries", "EINVAL");
  return raw.slice(0, 100).map((item) => {
    if (!isPlainObject(item)) return {};
    const entry: { type?: string; mimeType?: string; kind?: string } = {};
    if (typeof item.type === "string") entry.type = item.type.slice(0, 60);
    if (typeof item.mimeType === "string") entry.mimeType = item.mimeType.slice(0, 120);
    if (typeof item.kind === "string") entry.kind = item.kind.slice(0, 60);
    return entry;
  });
}

/** Route a prompt for preview/decision without persisting the prompt text. */
export function previewRoute(configRoot: string, input: unknown, options: RouterStoreOptions = {}): RouterRouteResult {
  if (!isPlainObject(input)) throw new RouterError("Preview input must be an object", "EINVAL");
  for (const key of Object.keys(input)) {
    if (!PREVIEW_KEYS.has(key)) throw new RouterError(`Unknown preview field: ${key}`, "EINVAL");
  }
  if (typeof input.prompt !== "string") throw new RouterError("Preview prompt must be a string", "EINVAL");
  if (input.prompt.length > ROUTER_MAX_PREVIEW_PROMPT_CHARS) throw new RouterError("Preview prompt is too long", "EINVAL");
  if (input.hasImages !== undefined && typeof input.hasImages !== "boolean") throw new RouterError("Preview hasImages must be a boolean", "EINVAL");
  let imageCount: number | undefined;
  if (input.imageCount !== undefined && input.imageCount !== null) {
    if (typeof input.imageCount !== "number" || !Number.isFinite(input.imageCount) || input.imageCount < 0 || input.imageCount > 100) {
      throw new RouterError("Preview imageCount is out of range", "EINVAL");
    }
    imageCount = Math.floor(input.imageCount);
  }
  const attachments = sanitizeAttachments(input.attachments);
  let contextTokens: number | undefined;
  if (input.contextTokens !== undefined && input.contextTokens !== null) {
    if (typeof input.contextTokens !== "number" || !Number.isFinite(input.contextTokens) || input.contextTokens < 0) {
      throw new RouterError("Preview contextTokens must be a non-negative number", "EINVAL");
    }
    contextTokens = Math.floor(input.contextTokens);
  }
  const optionalText = (value: unknown, field: string): string | undefined => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") throw new RouterError(`Preview ${field} must be a string`, "EINVAL");
    const text = value.trim();
    if (text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) throw new RouterError(`Preview ${field} is invalid`, "EINVAL");
    return text || undefined;
  };
  const provider = optionalText(input.provider, "provider");
  const modelId = optionalText(input.modelId, "modelId");
  const thinking = optionalText(input.thinking, "thinking");
  if (thinking && !(ROUTER_THINKING_LEVELS as readonly string[]).includes(thinking)) {
    throw new RouterError("Preview thinking level is invalid", "EINVAL");
  }
  const sessionId = optionalText(input.sessionId, "sessionId");
  if (sessionId && containsRouterSecret(sessionId)) throw new RouterError("Preview sessionId must not contain secrets", "ESECRET");
  const estimated = (value: unknown, field: string): number | undefined => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10_000_000) {
      throw new RouterError(`Preview ${field} must be a non-negative number`, "EINVAL");
    }
    return Math.floor(value);
  };
  const now = normalizeNow(options.now);
  const config = loadRouterConfig(configRoot);
  const ledger = loadUsageLedger(configRoot, { now });
  const summary = buildUsageSummary(ledger.entries, { now, sessionId: sessionId ?? null });
  const routeInput: RouterRouteInput = {
    prompt: input.prompt.slice(0, ROUTER_MAX_PREVIEW_PROMPT_CHARS),
    ...(input.hasImages === true ? { hasImages: true } : {}),
    ...(imageCount !== undefined ? { imageCount } : {}),
    ...(attachments !== undefined ? { attachments } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(provider ? { provider } : {}),
    ...(modelId ? { modelId } : {}),
    ...(thinking ? { thinking } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(estimated(input.estimatedInputTokens, "estimatedInputTokens") !== undefined
      ? { estimatedInputTokens: estimated(input.estimatedInputTokens, "estimatedInputTokens") }
      : {}),
    ...(estimated(input.estimatedOutputTokens, "estimatedOutputTokens") !== undefined
      ? { estimatedOutputTokens: estimated(input.estimatedOutputTokens, "estimatedOutputTokens") }
      : {}),
    ...(estimated(input.estimatedCacheReadTokens, "estimatedCacheReadTokens") !== undefined
      ? { estimatedCacheReadTokens: estimated(input.estimatedCacheReadTokens, "estimatedCacheReadTokens") }
      : {}),
    ...(estimated(input.estimatedCacheWriteTokens, "estimatedCacheWriteTokens") !== undefined
      ? { estimatedCacheWriteTokens: estimated(input.estimatedCacheWriteTokens, "estimatedCacheWriteTokens") }
      : {}),
  };
  const models = sanitizeAvailableModels(input.availableModels);
  // Keep the classification cap explicit for reviewers: the prompt is never stored.
  void ROUTER_CLASSIFY_MAX_CHARS;
  return routePrompt(config, routeInput, models, summary, now);
}

export { modelKey };
