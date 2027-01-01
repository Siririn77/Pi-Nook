/**
 * Pi Nook Model Router + Usage/Cost Guard — pure shared contract.
 *
 * This module has no Node/Electron/React imports so it can be bundled into the
 * renderer, Electron main and unit evals. It owns:
 *   - strict router config schema validation (unknown fields/secrets rejected);
 *   - deterministic task classification heuristics (quick/coding/research/
 *     vision/long_context/general) from prompt + image flags + context tokens;
 *   - deterministic routePrompt() with priority/order rules, transparent
 *     fallback chains and original-default fallback;
 *   - cost estimation from configured pricing or provider model cost metadata
 *     (unknown pricing -> null, never fabricated);
 *   - usage ledger types + local-time day/month/session/provider/model rollups;
 *   - budget guard evaluation (warnAtPercent, warn/block/downgrade, no div/0);
 *   - preview redaction helpers (no prompt bodies are ever persisted).
 */

export const ROUTER_SCHEMA_VERSION = 1;
export const ROUTER_MAX_RULES = 50;
export const ROUTER_MAX_FALLBACKS = 3;
export const ROUTER_MAX_KEYWORDS = 20;
export const ROUTER_KEYWORD_MAX_CHARS = 64;
export const ROUTER_RULE_NAME_MAX_CHARS = 80;
export const ROUTER_MODEL_ID_MAX_CHARS = 200;
export const ROUTER_PATTERN_MAX_CHARS = 120;
export const ROUTER_RULE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const ROUTER_PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const ROUTER_PRIORITY_MIN = -1000;
export const ROUTER_PRIORITY_MAX = 1000;
export const ROUTER_WARN_AT_PERCENT_DEFAULT = 80;
export const ROUTER_CLASSIFY_MAX_CHARS = 8000;
export const ROUTER_LONG_CONTEXT_TOKENS = 32000;
export const ROUTER_LONG_PROMPT_CHARS = 12000;
export const ROUTER_QUICK_MAX_CHARS = 160;
export const ROUTER_MAX_PRICE_PER_MILLION = 1_000_000;
export const ROUTER_MAX_LIMIT_USD = 1_000_000;
export const ROUTER_USAGE_MAX_ENTRIES = 5000;
export const ROUTER_USAGE_MAX_AGE_DAYS = 90;
export const ROUTER_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const ROUTER_MAX_PRICING_ENTRIES = 200;
export const ROUTER_MAX_PREVIEW_PROMPT_CHARS = 200_000;
export const ROUTER_MAX_AVAILABLE_MODELS = 500;

export const ROUTER_TASKS = ["quick", "coding", "research", "vision", "long_context", "general"] as const;
export type RouterTask = (typeof ROUTER_TASKS)[number];

export const ROUTER_GUARD_ACTIONS = ["warn", "block", "downgrade"] as const;
export type RouterGuardAction = (typeof ROUTER_GUARD_ACTIONS)[number];

export const ROUTER_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type RouterThinkingLevel = (typeof ROUTER_THINKING_LEVELS)[number];

export type RouterErrorCode = "EINVAL" | "ESECRET" | "ETOOLARGE" | "EIO";

export class RouterError extends Error {
  code: RouterErrorCode;
  constructor(message: string, code: RouterErrorCode = "EINVAL") {
    super(message);
    this.name = "RouterError";
    this.code = code;
  }
}

export interface RouterModelPricing {
  inputPerMillion?: number;
  outputPerMillion?: number;
  cacheReadPerMillion?: number;
  cacheWritePerMillion?: number;
}

export interface RouterTargetSpec {
  provider?: string;
  modelId?: string;
  thinking?: RouterThinkingLevel;
}

export interface RouterRuleMatch {
  task?: RouterTask;
  keywords?: string[];
  minContextTokens?: number;
  maxContextTokens?: number;
  provider?: string;
  modelPattern?: string;
}

export interface RouterRule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  match: RouterRuleMatch;
  target: RouterTargetSpec;
  fallback?: Array<{ provider?: string; modelId?: string }>;
}

export interface RouterDowngradeTarget {
  provider?: string;
  modelId?: string;
}

export interface RouterGuardConfig {
  enabled: boolean;
  dailyLimitUsd: number | null;
  monthlyLimitUsd: number | null;
  perSessionLimitUsd: number | null;
  warnAtPercent: number;
  action: RouterGuardAction;
  downgrade: RouterDowngradeTarget | null;
}

export interface RouterConfig {
  version: 1;
  enabled: boolean;
  rules: RouterRule[];
  guard: RouterGuardConfig;
  pricing?: Record<string, RouterModelPricing>;
}

export interface RouterAvailableModel {
  provider: string;
  id?: string;
  modelId?: string;
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
  enabled?: boolean;
  pricing?: RouterModelPricing;
  cost?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    inputPerMillion?: number;
    outputPerMillion?: number;
    cacheReadPerMillion?: number;
    cacheWritePerMillion?: number;
  };
}

export interface RouterRouteInput {
  prompt: string;
  hasImages?: boolean;
  imageCount?: number;
  attachments?: number | Array<{ type?: string; mimeType?: string; kind?: string }>;
  contextTokens?: number;
  provider?: string | null;
  modelId?: string | null;
  thinking?: string | null;
  sessionId?: string | null;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
  estimatedCacheReadTokens?: number;
  estimatedCacheWriteTokens?: number;
}

export interface RouterTarget {
  provider: string;
  modelId: string;
  thinking?: RouterThinkingLevel;
}

export interface RouterClassifyInput {
  prompt: string;
  hasImages?: boolean;
  imageCount?: number;
  attachments?: number | Array<{ type?: string; mimeType?: string; kind?: string }>;
  contextTokens?: number;
}

export interface RouterClassification {
  task: RouterTask;
  promptChars: number;
  contextTokens: number;
  estimatedContextTokens: number;
  truncated: boolean;
  scores: {
    quick: number;
    coding: number;
    research: number;
    vision: number;
    longContext: number;
  };
}

export interface RouterUsageEntry {
  id: string;
  timestamp: string;
  provider: string;
  modelId: string;
  sessionId?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  estimated?: boolean;
  durationMs?: number;
}

export interface RouterUsageBucket {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface RouterUsageSummary {
  generatedAt: number;
  today: RouterUsageBucket;
  month: RouterUsageBucket;
  session: RouterUsageBucket;
  byProvider: Record<string, RouterUsageBucket>;
  byModel: Record<string, RouterUsageBucket>;
  sessionId?: string | null;
}

export interface RouterGuardCheck {
  limitUsd: number | null;
  spentUsd: number;
  remainingUsd: number | null;
  percent: number | null;
  exceeded: boolean;
  warning: boolean;
}

export type RouterGuardStatus = "disabled" | "ok" | "warning" | "limit" | "downgrade" | "downgrade_unavailable";

export interface RouterGuardEvaluation {
  enabled: boolean;
  status: RouterGuardStatus;
  action: RouterGuardAction;
  warnAtPercent: number;
  period: "daily" | "monthly" | "session" | null;
  exceeded: boolean;
  limitUsd: number | null;
  spentUsd: number;
  remainingUsd: number | null;
  percent: number | null;
  downgraded: boolean;
  downgradeTarget: { provider: string; modelId: string } | null;
  checks: {
    daily: RouterGuardCheck;
    monthly: RouterGuardCheck;
    session: RouterGuardCheck;
  };
}

export type RouterDecision = "allow" | "warn" | "block" | "downgrade";

export type RouterReasonCode =
  | "router_disabled"
  | "no_match"
  | "rule_match"
  | "fallback_used"
  | "fallback_default"
  | "target_unavailable"
  | "guard_disabled"
  | "guard_ok"
  | "guard_warn"
  | "guard_limit_warn"
  | "guard_limit_block"
  | "guard_limit_downgrade"
  | "guard_downgrade_unavailable";

export interface RouterCandidate {
  provider: string;
  modelId: string;
  source: "rule" | "fallback" | "default" | "downgrade";
  available: boolean;
}

export interface RouterRouteResult {
  decision: RouterDecision;
  target: RouterTarget | null;
  routedTarget: RouterTarget | null;
  reasonCode: RouterReasonCode;
  reason: string;
  matchedRuleId?: string;
  task: RouterTask;
  fallbackUsed: boolean;
  candidates: RouterCandidate[];
  guard: RouterGuardEvaluation;
  estimatedCostUsd: number | null;
  promptChars: number;
  evaluatedAt: number;
}

export interface RouterUsageSummaryResult extends RouterUsageSummary {
  guard: RouterGuardEvaluation;
}

const SECRET_FIELD_RE = /^(?:api[_-]?key|secret|token|password|passwd|credential|credentials|authorization|auth|prompt|promptBody|message|text)$/i;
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

export function containsRouterSecret(value: string): boolean {
  const text = String(value || "");
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

/** Redact high-confidence secrets from a short preview string (never persists prompt bodies). */
export function redactRouterSecrets(value: string): string {
  let text = String(value || "");
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`), "[redacted]");
  }
  return text;
}

/** Collapse whitespace, redact secrets and truncate a preview label. */
export function redactPromptForPreview(prompt: string, maxChars = 120): string {
  const limit = Math.max(8, Math.min(2000, Math.floor(Number(maxChars) || 120)));
  const collapsed = redactRouterSecrets(String(prompt || ""))
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (collapsed.length <= limit) return collapsed;
  return `${collapsed.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertKnownKeys(input: Record<string, unknown>, allowed: Set<string>, label: string, allowPromptFields = false): void {
  for (const key of Object.keys(input)) {
    if (allowed.has(key)) continue;
    if (!allowPromptFields && SECRET_FIELD_RE.test(key)) {
      throw new RouterError(`${label} must not contain secrets or prompt bodies (${key})`, "ESECRET");
    }
    throw new RouterError(`Unknown ${label} field: ${key}`, "EINVAL");
  }
}

function assertNoControl(value: string, label: string): void {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new RouterError(`${label} contains invalid control characters`, "EINVAL");
}

function assertNoSecret(value: string, label: string): void {
  if (containsRouterSecret(value)) throw new RouterError(`${label} must not contain secrets or credentials`, "ESECRET");
}

function normalizeName(value: unknown, label: string, maxChars: number): string {
  if (typeof value !== "string") throw new RouterError(`${label} must be a string`, "EINVAL");
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) throw new RouterError(`${label} is required`, "EINVAL");
  assertNoControl(text, label);
  assertNoSecret(text, label);
  if (text.length > maxChars) throw new RouterError(`${label} is too long (max ${maxChars} chars)`, "EINVAL");
  return text;
}

function normalizeOptionalModelId(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new RouterError(`${label} must be a string`, "EINVAL");
  const text = value.trim();
  if (!text) return undefined;
  assertNoControl(text, label);
  assertNoSecret(text, label);
  if (text.length > ROUTER_MODEL_ID_MAX_CHARS) throw new RouterError(`${label} is too long (max ${ROUTER_MODEL_ID_MAX_CHARS} chars)`, "EINVAL");
  return text;
}

function normalizeProviderId(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new RouterError(`${label} must be a string`, "EINVAL");
  const text = value.trim();
  if (!text) return undefined;
  assertNoControl(text, label);
  assertNoSecret(text, label);
  if (!ROUTER_PROVIDER_ID_RE.test(text)) {
    throw new RouterError(`${label} must use lowercase letters, digits, dot, dash or underscore (max 64 chars)`, "EINVAL");
  }
  return text;
}

function normalizeThinking(value: unknown, label: string): RouterThinkingLevel | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !(ROUTER_THINKING_LEVELS as readonly string[]).includes(value)) {
    throw new RouterError(`${label} must be one of: ${ROUTER_THINKING_LEVELS.join(", ")}`, "EINVAL");
  }
  return value as RouterThinkingLevel;
}

function normalizeBoolean(value: unknown, fallback: boolean, label: string): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw new RouterError(`${label} must be a boolean`, "EINVAL");
  return value;
}

function normalizeFiniteNumber(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new RouterError(`${label} must be a finite number`, "EINVAL");
  if (value < min || value > max) throw new RouterError(`${label} must be between ${min} and ${max}`, "EINVAL");
  return value;
}

function normalizeLimit(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new RouterError(`${label} must be a finite number or null`, "EINVAL");
  if (value < 0) throw new RouterError(`${label} must not be negative`, "EINVAL");
  if (value > ROUTER_MAX_LIMIT_USD) throw new RouterError(`${label} is too large (max ${ROUTER_MAX_LIMIT_USD})`, "EINVAL");
  return value;
}

function normalizeTokenCount(value: unknown, label: string, max = 10_000_000): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new RouterError(`${label} must be an integer`, "EINVAL");
  }
  if (value < 0 || value > max) throw new RouterError(`${label} is out of range`, "EINVAL");
  return value;
}

function normalizeTask(value: unknown, label: string): RouterTask | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new RouterError(`${label} must be a string`, "EINVAL");
  const normalized = value.trim().toLowerCase();
  if (normalized === "any" || normalized === "all") return undefined;
  if (!(ROUTER_TASKS as readonly string[]).includes(normalized)) {
    throw new RouterError(`${label} must be one of: ${ROUTER_TASKS.join(", ")}`, "EINVAL");
  }
  return normalized as RouterTask;
}

function normalizeKeywords(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new RouterError("Rule keywords must be an array", "EINVAL");
  if (value.length > ROUTER_MAX_KEYWORDS) throw new RouterError(`Rule keywords are limited to ${ROUTER_MAX_KEYWORDS}`, "EINVAL");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new RouterError("Rule keywords must be strings", "EINVAL");
    const keyword = item.replace(/\s+/g, " ").trim();
    if (!keyword) continue;
    assertNoControl(keyword, "Rule keyword");
    assertNoSecret(keyword, "Rule keyword");
    if (keyword.length > ROUTER_KEYWORD_MAX_CHARS) {
      throw new RouterError(`Rule keyword is too long (max ${ROUTER_KEYWORD_MAX_CHARS} chars)`, "EINVAL");
    }
    const key = keyword.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(keyword);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeMatch(value: unknown): RouterRuleMatch {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) throw new RouterError("Rule match must be an object", "EINVAL");
  assertKnownKeys(value, new Set(["task", "keywords", "minContextTokens", "maxContextTokens", "provider", "modelPattern"]), "rule match");
  const match: RouterRuleMatch = {};
  const task = normalizeTask(value.task, "Rule match task");
  if (task) match.task = task;
  const keywords = normalizeKeywords(value.keywords);
  if (keywords) match.keywords = keywords;
  if (value.minContextTokens !== undefined && value.minContextTokens !== null) {
    match.minContextTokens = normalizeTokenCount(value.minContextTokens, "Rule minContextTokens");
  }
  if (value.maxContextTokens !== undefined && value.maxContextTokens !== null) {
    match.maxContextTokens = normalizeTokenCount(value.maxContextTokens, "Rule maxContextTokens");
  }
  if (match.minContextTokens !== undefined && match.maxContextTokens !== undefined && match.minContextTokens > match.maxContextTokens) {
    throw new RouterError("Rule minContextTokens must not exceed maxContextTokens", "EINVAL");
  }
  const provider = normalizeProviderId(value.provider, "Rule match provider");
  if (provider) match.provider = provider;
  if (value.modelPattern !== undefined && value.modelPattern !== null) {
    if (typeof value.modelPattern !== "string") throw new RouterError("Rule modelPattern must be a string", "EINVAL");
    const pattern = value.modelPattern.trim();
    if (pattern) {
      assertNoControl(pattern, "Rule modelPattern");
      assertNoSecret(pattern, "Rule modelPattern");
      if (pattern.length > ROUTER_PATTERN_MAX_CHARS) {
        throw new RouterError(`Rule modelPattern is too long (max ${ROUTER_PATTERN_MAX_CHARS} chars)`, "EINVAL");
      }
      match.modelPattern = pattern;
    }
  }
  return match;
}

function normalizeTarget(value: unknown, label: string): RouterTargetSpec {
  if (!isPlainObject(value)) throw new RouterError(`${label} must be an object`, "EINVAL");
  assertKnownKeys(value, new Set(["provider", "modelId", "thinking"]), label);
  const target: RouterTargetSpec = {};
  const provider = normalizeProviderId(value.provider, `${label} provider`);
  if (provider) target.provider = provider;
  const modelId = normalizeOptionalModelId(value.modelId, `${label} modelId`);
  if (modelId) target.modelId = modelId;
  const thinking = normalizeThinking(value.thinking, `${label} thinking`);
  if (thinking) target.thinking = thinking;
  if (!target.provider && !target.modelId && !target.thinking) {
    throw new RouterError(`${label} must set provider, modelId or thinking`, "EINVAL");
  }
  return target;
}

function normalizeFallback(value: unknown): Array<{ provider?: string; modelId?: string }> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new RouterError("Rule fallback must be an array", "EINVAL");
  if (value.length > ROUTER_MAX_FALLBACKS) throw new RouterError(`Rule fallback is limited to ${ROUTER_MAX_FALLBACKS} entries`, "EINVAL");
  const out: Array<{ provider?: string; modelId?: string }> = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) throw new RouterError("Rule fallback entries must be objects", "EINVAL");
    assertKnownKeys(entry, new Set(["provider", "modelId"]), "fallback entry");
    const provider = normalizeProviderId(entry.provider, "Fallback provider");
    const modelId = normalizeOptionalModelId(entry.modelId, "Fallback modelId");
    if (!provider && !modelId) throw new RouterError("Fallback entry must set provider or modelId", "EINVAL");
    out.push({ ...(provider ? { provider } : {}), ...(modelId ? { modelId } : {}) });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeRule(raw: unknown, index: number): RouterRule {
  if (!isPlainObject(raw)) throw new RouterError(`Rule #${index + 1} must be an object`, "EINVAL");
  assertKnownKeys(raw, new Set(["id", "name", "enabled", "priority", "match", "target", "fallback"]), `rule #${index + 1}`);
  if (typeof raw.id !== "string" || !ROUTER_RULE_ID_RE.test(raw.id.trim())) {
    throw new RouterError("Rule id must match [a-z0-9][a-z0-9-]{0,39}", "EINVAL");
  }
  const id = raw.id.trim();
  const name = normalizeName(raw.name, "Rule name", ROUTER_RULE_NAME_MAX_CHARS);
  const enabled = normalizeBoolean(raw.enabled, true, "Rule enabled");
  let priority = 0;
  if (raw.priority !== undefined && raw.priority !== null) {
    priority = normalizeFiniteNumber(raw.priority, "Rule priority", ROUTER_PRIORITY_MIN, ROUTER_PRIORITY_MAX);
    if (!Number.isInteger(priority)) throw new RouterError("Rule priority must be an integer", "EINVAL");
  }
  const match = normalizeMatch(raw.match);
  const target = normalizeTarget(raw.target, "Rule target");
  const fallback = normalizeFallback(raw.fallback);
  return {
    id,
    name,
    enabled,
    priority,
    match,
    target,
    ...(fallback ? { fallback } : {}),
  };
}

function normalizeGuard(raw: unknown): RouterGuardConfig {
  if (raw === undefined || raw === null) {
    return {
      enabled: false,
      dailyLimitUsd: null,
      monthlyLimitUsd: null,
      perSessionLimitUsd: null,
      warnAtPercent: ROUTER_WARN_AT_PERCENT_DEFAULT,
      action: "warn",
      downgrade: null,
    };
  }
  if (!isPlainObject(raw)) throw new RouterError("Guard config must be an object", "EINVAL");
  assertKnownKeys(
    raw,
    new Set(["enabled", "dailyLimitUsd", "monthlyLimitUsd", "perSessionLimitUsd", "warnAtPercent", "action", "downgrade"]),
    "guard",
  );
  const enabled = normalizeBoolean(raw.enabled, false, "Guard enabled");
  const dailyLimitUsd = normalizeLimit(raw.dailyLimitUsd, "Daily limit");
  const monthlyLimitUsd = normalizeLimit(raw.monthlyLimitUsd, "Monthly limit");
  const perSessionLimitUsd = normalizeLimit(raw.perSessionLimitUsd, "Per-session limit");
  let warnAtPercent = ROUTER_WARN_AT_PERCENT_DEFAULT;
  if (raw.warnAtPercent !== undefined && raw.warnAtPercent !== null) {
    warnAtPercent = normalizeFiniteNumber(raw.warnAtPercent, "Guard warnAtPercent", 1, 100);
    if (!Number.isInteger(warnAtPercent)) throw new RouterError("Guard warnAtPercent must be an integer", "EINVAL");
  }
  let action: RouterGuardAction = "warn";
  if (raw.action !== undefined && raw.action !== null && raw.action !== "") {
    if (typeof raw.action !== "string" || !(ROUTER_GUARD_ACTIONS as readonly string[]).includes(raw.action)) {
      throw new RouterError(`Guard action must be one of: ${ROUTER_GUARD_ACTIONS.join(", ")}`, "EINVAL");
    }
    action = raw.action as RouterGuardAction;
  }
  let downgrade: RouterDowngradeTarget | null = null;
  if (raw.downgrade !== undefined && raw.downgrade !== null) {
    if (!isPlainObject(raw.downgrade)) throw new RouterError("Guard downgrade must be an object or null", "EINVAL");
    assertKnownKeys(raw.downgrade, new Set(["provider", "modelId"]), "guard downgrade");
    const provider = normalizeProviderId(raw.downgrade.provider, "Downgrade provider");
    const modelId = normalizeOptionalModelId(raw.downgrade.modelId, "Downgrade modelId");
    if (!provider && !modelId) throw new RouterError("Guard downgrade must set provider or modelId", "EINVAL");
    downgrade = { ...(provider ? { provider } : {}), ...(modelId ? { modelId } : {}) };
  }
  return { enabled, dailyLimitUsd, monthlyLimitUsd, perSessionLimitUsd, warnAtPercent, action, downgrade };
}

function normalizePricing(raw: unknown): Record<string, RouterModelPricing> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) throw new RouterError("Router pricing must be an object", "EINVAL");
  const entries = Object.entries(raw);
  if (entries.length > ROUTER_MAX_PRICING_ENTRIES) {
    throw new RouterError(`Router pricing is limited to ${ROUTER_MAX_PRICING_ENTRIES} models`, "EINVAL");
  }
  const out: Record<string, RouterModelPricing> = {};
  for (const [key, value] of entries) {
    if (typeof key !== "string" || key.length > 400) throw new RouterError("Pricing model key is invalid", "EINVAL");
    assertNoControl(key, "Pricing model key");
    assertNoSecret(key, "Pricing model key");
    const slash = key.indexOf("/");
    if (slash <= 0 || slash === key.length - 1) throw new RouterError("Pricing key must be \"provider/modelId\"", "EINVAL");
    const provider = key.slice(0, slash);
    const modelId = key.slice(slash + 1);
    if (!ROUTER_PROVIDER_ID_RE.test(provider)) throw new RouterError("Pricing key provider id is invalid", "EINVAL");
    assertNoSecret(modelId, "Pricing model key");
    if (!isPlainObject(value)) throw new RouterError(`Pricing for ${key} must be an object`, "EINVAL");
    assertKnownKeys(value, new Set(["inputPerMillion", "outputPerMillion", "cacheReadPerMillion", "cacheWritePerMillion"]), `pricing ${key}`);
    const pricing: RouterModelPricing = {};
    for (const field of ["inputPerMillion", "outputPerMillion", "cacheReadPerMillion", "cacheWritePerMillion"] as const) {
      const rawRate = value[field];
      if (rawRate === undefined || rawRate === null) continue;
      pricing[field] = normalizeFiniteNumber(rawRate, `Pricing ${field} for ${key}`, 0, ROUTER_MAX_PRICE_PER_MILLION);
    }
    out[key] = pricing;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function defaultRouterConfig(): RouterConfig {
  return {
    version: ROUTER_SCHEMA_VERSION,
    enabled: false,
    rules: [],
    guard: {
      enabled: false,
      dailyLimitUsd: null,
      monthlyLimitUsd: null,
      perSessionLimitUsd: null,
      warnAtPercent: ROUTER_WARN_AT_PERCENT_DEFAULT,
      action: "warn",
      downgrade: null,
    },
  };
}

/** Strict config schema validation + normalization. Unknown fields/secrets reject. */
export function normalizeRouterConfig(input: unknown): RouterConfig {
  if (!isPlainObject(input)) throw new RouterError("Router config must be an object", "EINVAL");
  assertKnownKeys(input, new Set(["version", "enabled", "rules", "guard", "pricing"]), "router config");
  const version = input.version === undefined ? ROUTER_SCHEMA_VERSION : input.version;
  if (version !== ROUTER_SCHEMA_VERSION) throw new RouterError(`Unsupported router config version: ${String(version)}`, "EINVAL");
  const enabled = normalizeBoolean(input.enabled, false, "Router enabled");
  if (input.rules !== undefined && !Array.isArray(input.rules)) throw new RouterError("Router rules must be an array", "EINVAL");
  const rawRules = Array.isArray(input.rules) ? input.rules : [];
  if (rawRules.length > ROUTER_MAX_RULES) throw new RouterError(`Router rules are limited to ${ROUTER_MAX_RULES}`, "EINVAL");
  const rules: RouterRule[] = [];
  const seenIds = new Set<string>();
  rawRules.forEach((raw, index) => {
    const rule = normalizeRule(raw, index);
    if (seenIds.has(rule.id)) throw new RouterError(`Duplicate rule id: ${rule.id}`, "EINVAL");
    seenIds.add(rule.id);
    rules.push(rule);
  });
  const guard = normalizeGuard(input.guard);
  const pricing = normalizePricing(input.pricing);
  return {
    version: ROUTER_SCHEMA_VERSION,
    enabled,
    rules,
    guard,
    ...(pricing ? { pricing } : {}),
  };
}

/** Alias used by tests/backends that prefer an explicit name. */
export const validateRouterConfig = normalizeRouterConfig;

// ---------------------------------------------------------------------------
// Task classification + matching helpers
// ---------------------------------------------------------------------------

const CODING_KEYWORDS = [
  "code",
  "coding",
  "bug",
  "fix",
  "error",
  "stack trace",
  "exception",
  "traceback",
  "function",
  "class",
  "refactor",
  "typescript",
  "javascript",
  "python",
  "rust",
  "golang",
  "java",
  "c++",
  "c#",
  "sql",
  "api",
  "endpoint",
  "regex",
  "compile",
  "lint",
  "build",
  "unit test",
  "debug",
  "git",
  "commit",
  "diff",
  "patch",
  "terminal",
  "bash",
  "shell",
  "npm",
  "node",
  "react",
  "css",
  "html",
  "json",
  "yaml",
  "docker",
  "kubernetes",
  "prisma",
  "database",
  "query",
  "migration",
  "repository",
  "repo",
  "script",
  "algorithm",
  "syntax",
  "interface",
  "component",
  "package",
  "dependency",
  "webpack",
  "vite",
  "electron",
  "implement",
  "implementation",
  "types",
  "import",
  "export",
];

const RESEARCH_KEYWORDS = [
  "research",
  "explain",
  "compare",
  "comparison",
  "analysis",
  "analyze",
  "analyse",
  "summarize",
  "summary",
  "overview",
  "investigate",
  "study",
  "paper",
  "papers",
  "article",
  "source",
  "sources",
  "citation",
  "cite",
  "reference",
  "references",
  "latest",
  "news",
  "market",
  "trend",
  "history",
  "background",
  "what is",
  "how does",
  "why does",
  "who is",
  "when did",
  "where is",
  "pros and cons",
  "advantages",
  "disadvantages",
  "literature",
  "survey",
  "report on",
  "find information",
  "look up",
  "search for",
];

function isWordChar(char: string | undefined): boolean {
  return Boolean(char && /[\p{L}\p{N}_]/u.test(char));
}

function containsPhrase(text: string, phrase: string): boolean {
  if (!phrase) return false;
  let start = 0;
  while (start <= text.length) {
    const index = text.indexOf(phrase, start);
    if (index < 0) return false;
    const before = index > 0 ? text[index - 1] : undefined;
    const after = text[index + phrase.length];
    const boundaryBefore = !isWordChar(before) || !isWordChar(phrase[0]);
    const boundaryAfter = !isWordChar(after) || !isWordChar(phrase[phrase.length - 1]);
    if (boundaryBefore && boundaryAfter) return true;
    start = index + 1;
  }
  return false;
}

function normalizePromptText(prompt: string): string {
  return String(prompt || "")
    .slice(0, ROUTER_CLASSIFY_MAX_CHARS)
    .toLowerCase()
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreKeywords(text: string, keywords: readonly string[]): number {
  let score = 0;
  for (const keyword of keywords) {
    if (containsPhrase(text, keyword)) score += 1;
  }
  return score;
}

function inputHasImages(input: RouterClassifyInput): boolean {
  if (input.hasImages === true) return true;
  if (typeof input.imageCount === "number" && Number.isFinite(input.imageCount) && input.imageCount > 0) return true;
  if (Array.isArray(input.attachments)) {
    return input.attachments.some((item) => {
      if (!item || typeof item !== "object") return false;
      const mime = typeof item.mimeType === "string" ? item.mimeType.toLowerCase() : "";
      const type = typeof item.type === "string" ? item.type.toLowerCase() : "";
      const kind = typeof item.kind === "string" ? item.kind.toLowerCase() : "";
      return type === "image" || kind === "image" || mime.startsWith("image/");
    });
  }
  return false;
}

function attachmentCount(input: RouterClassifyInput): number {
  if (typeof input.attachments === "number" && Number.isFinite(input.attachments) && input.attachments > 0) return Math.floor(input.attachments);
  if (Array.isArray(input.attachments)) return input.attachments.length;
  if (typeof input.imageCount === "number" && Number.isFinite(input.imageCount) && input.imageCount > 0) return Math.floor(input.imageCount);
  return 0;
}

/** Deterministic chars/4 + attachment heuristic for classification and cost preview. */
export function estimateContextTokens(prompt: string, options: { hasImages?: boolean; imageCount?: number; attachments?: number | unknown[] } = {}): number {
  const text = String(prompt || "");
  const textTokens = Math.ceil(text.length / 4);
  const images = options.hasImages ? Math.max(1, Number.isFinite(options.imageCount) ? Math.floor(options.imageCount as number) : 1) : Number.isFinite(options.imageCount) ? Math.max(0, Math.floor(options.imageCount as number)) : 0;
  let files = 0;
  if (typeof options.attachments === "number" && Number.isFinite(options.attachments)) files = Math.max(0, Math.floor(options.attachments) - images);
  else if (Array.isArray(options.attachments)) files = Math.max(0, options.attachments.length - images);
  return textTokens + images * 1000 + files * 100;
}

export function classifyTask(input: RouterClassifyInput | string): RouterClassification {
  const normalized: RouterClassifyInput = typeof input === "string" ? { prompt: input } : input && typeof input === "object" ? input : { prompt: "" };
  const prompt = typeof normalized.prompt === "string" ? normalized.prompt : "";
  const promptChars = prompt.length;
  const truncated = promptChars > ROUTER_CLASSIFY_MAX_CHARS;
  const text = normalizePromptText(prompt);
  const hasImages = inputHasImages(normalized);
  const rawContext = typeof normalized.contextTokens === "number" && Number.isFinite(normalized.contextTokens) && normalized.contextTokens > 0
    ? Math.floor(normalized.contextTokens)
    : 0;
  const estimated = estimateContextTokens(prompt, {
    hasImages,
    imageCount: normalized.imageCount,
    attachments: normalized.attachments,
  });
  const contextTokens = rawContext > 0 ? rawContext : estimated;

  const visionScore = hasImages ? 1 : 0;
  const longContextScore = contextTokens >= ROUTER_LONG_CONTEXT_TOKENS || promptChars >= ROUTER_LONG_PROMPT_CHARS ? 1 : 0;
  let codingScore = scoreKeywords(text, CODING_KEYWORDS);
  if (text.includes("```")) codingScore += 2;
  const researchScore = scoreKeywords(text, RESEARCH_KEYWORDS);
  const attachments = attachmentCount(normalized);
  const quickScore =
    !hasImages &&
    contextTokens < 8000 &&
    codingScore === 0 &&
    researchScore === 0 &&
    prompt.trim().length > 0 &&
    prompt.trim().length <= ROUTER_QUICK_MAX_CHARS &&
    attachments === 0
      ? 1
      : 0;

  let task: RouterTask = "general";
  if (visionScore > 0) task = "vision";
  else if (longContextScore > 0) task = "long_context";
  else if (quickScore > 0) task = "quick";
  else if (codingScore > 0 && codingScore >= researchScore) task = "coding";
  else if (researchScore > 0) task = "research";
  else if (codingScore > 0) task = "coding";

  return {
    task,
    promptChars,
    contextTokens,
    estimatedContextTokens: estimated,
    truncated,
    scores: { quick: quickScore, coding: codingScore, research: researchScore, vision: visionScore, longContext: longContextScore },
  };
}

/** Wildcard glob (* and ?) matcher; patterns without wildcards match as case-insensitive substrings. */
export function matchesModelPattern(pattern: string, value: string): boolean {
  const p = String(pattern || "").trim().toLowerCase();
  const v = String(value || "").trim().toLowerCase();
  if (!p || !v) return false;
  if (!p.includes("*") && !p.includes("?")) return v.includes(p);
  const text = v;
  const pat = p;
  const memo = new Map<string, boolean>();
  const match = (pi: number, ti: number): boolean => {
    const key = `${pi}:${ti}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let result: boolean;
    if (pi === pat.length) result = ti === text.length;
    else if (pat[pi] === "*") {
      result = match(pi + 1, ti) || (ti < text.length && match(pi, ti + 1));
    } else if (ti === text.length) {
      result = false;
    } else if (pat[pi] === "?" || pat[pi] === text[ti]) {
      result = match(pi + 1, ti + 1);
    } else {
      result = false;
    }
    memo.set(key, result);
    return result;
  };
  return match(0, 0);
}

function ruleMatches(
  rule: RouterRule,
  context: { task: RouterTask; promptText: string; contextTokens: number; provider: string; modelId: string },
): boolean {
  const match = rule.match;
  if (match.task && match.task !== context.task) return false;
  if (match.keywords && match.keywords.length > 0) {
    const any = match.keywords.some((keyword) => containsPhrase(context.promptText, keyword.trim().toLowerCase().replace(/\s+/g, " ")));
    if (!any) return false;
  }
  if (match.minContextTokens !== undefined && context.contextTokens < match.minContextTokens) return false;
  if (match.maxContextTokens !== undefined && context.contextTokens > match.maxContextTokens) return false;
  if (match.provider && context.provider.toLowerCase() !== match.provider.toLowerCase()) return false;
  if (match.modelPattern) {
    const full = context.provider && context.modelId ? `${context.provider}/${context.modelId}` : context.modelId;
    const matchesId = context.modelId ? matchesModelPattern(match.modelPattern, context.modelId) : false;
    const matchesFull = full ? matchesModelPattern(match.modelPattern, full) : false;
    if (!matchesId && !matchesFull) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Available models, pricing, cost estimation
// ---------------------------------------------------------------------------

interface NormalizedModel {
  provider: string;
  modelId: string;
  enabled: boolean;
  pricing: RouterModelPricing | null;
}

function normalizeProviderCost(cost: unknown): RouterModelPricing | null {
  if (!isPlainObject(cost)) return null;
  const read = (primary: string, fallback: string): number | undefined => {
    const raw = (cost as Record<string, unknown>)[primary] ?? (cost as Record<string, unknown>)[fallback];
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
  };
  const pricing: RouterModelPricing = {};
  const input = read("inputPerMillion", "input");
  const output = read("outputPerMillion", "output");
  const cacheRead = read("cacheReadPerMillion", "cacheRead");
  const cacheWrite = read("cacheWritePerMillion", "cacheWrite");
  if (input !== undefined) pricing.inputPerMillion = input;
  if (output !== undefined) pricing.outputPerMillion = output;
  if (cacheRead !== undefined) pricing.cacheReadPerMillion = cacheRead;
  if (cacheWrite !== undefined) pricing.cacheWritePerMillion = cacheWrite;
  return Object.keys(pricing).length > 0 ? pricing : null;
}

function normalizeAvailableModels(models: unknown): NormalizedModel[] {
  if (!Array.isArray(models)) return [];
  const seen = new Set<string>();
  const out: NormalizedModel[] = [];
  for (const item of models.slice(0, ROUTER_MAX_AVAILABLE_MODELS)) {
    if (!isPlainObject(item)) continue;
    const provider = typeof item.provider === "string" ? item.provider.trim() : "";
    const rawId = typeof item.id === "string" ? item.id : typeof item.modelId === "string" ? item.modelId : "";
    const modelId = rawId.trim();
    if (!provider || !modelId || !ROUTER_PROVIDER_ID_RE.test(provider) || modelId.length > ROUTER_MODEL_ID_MAX_CHARS) continue;
    const key = `${provider}/${modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const pricing = normalizeProviderCost(item.pricing) || normalizeProviderCost(item.cost);
    out.push({ provider, modelId, enabled: item.enabled !== false, pricing });
  }
  return out;
}

export function modelKey(provider: string, modelId: string): string {
  return `${provider}/${modelId}`;
}

export function getModelPricing(
  config: Pick<RouterConfig, "pricing">,
  model: { provider: string; id?: string; modelId?: string; pricing?: RouterModelPricing; cost?: RouterAvailableModel["cost"] } | null | undefined,
): RouterModelPricing | null {
  if (!model) return null;
  const provider = typeof model.provider === "string" ? model.provider.trim() : "";
  const modelId = typeof model.id === "string" ? model.id.trim() : typeof model.modelId === "string" ? model.modelId.trim() : "";
  if (provider && modelId && config?.pricing && isPlainObject(config.pricing)) {
    const configured = config.pricing[modelKey(provider, modelId)];
    if (configured && isPlainObject(configured)) {
      const normalized = normalizeProviderCost(configured);
      if (normalized) return normalized;
    }
  }
  return normalizeProviderCost(model.pricing) || normalizeProviderCost(model.cost);
}

export function estimateCostUsd(
  pricing: RouterModelPricing | null | undefined,
  tokens: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number },
): number | null {
  if (!pricing) return null;
  const rates = [pricing.inputPerMillion, pricing.outputPerMillion, pricing.cacheReadPerMillion, pricing.cacheWritePerMillion].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0,
  );
  if (rates.length === 0) return null;
  const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
  const cost =
    (count(tokens.inputTokens) * (pricing.inputPerMillion || 0) +
      count(tokens.outputTokens) * (pricing.outputPerMillion || 0) +
      count(tokens.cacheReadTokens) * (pricing.cacheReadPerMillion || 0) +
      count(tokens.cacheWriteTokens) * (pricing.cacheWritePerMillion || 0)) /
    1_000_000;
  if (!Number.isFinite(cost) || cost < 0) return null;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

// ---------------------------------------------------------------------------
// Usage ledger rollups (injected clock, local day/month)
// ---------------------------------------------------------------------------

export function emptyUsageBucket(): RouterUsageBucket {
  return { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0 };
}

function tokenValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function costValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function addEntryToBucket(bucket: RouterUsageBucket, entry: RouterUsageEntry): void {
  const input = tokenValue(entry.inputTokens);
  const output = tokenValue(entry.outputTokens);
  const cacheRead = tokenValue(entry.cacheReadTokens);
  const cacheWrite = tokenValue(entry.cacheWriteTokens);
  bucket.requests += 1;
  bucket.inputTokens += input;
  bucket.outputTokens += output;
  bucket.cacheReadTokens += cacheRead;
  bucket.cacheWriteTokens += cacheWrite;
  bucket.totalTokens += input + output + cacheRead + cacheWrite;
  bucket.costUsd = roundUsd(bucket.costUsd + costValue(entry.costUsd));
}

export function roundUsd(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function localDayKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function localMonthKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function entryTimestampMs(entry: Pick<RouterUsageEntry, "timestamp">): number {
  const raw = entry.timestamp as unknown;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.NaN;
}

export function buildUsageSummary(
  entries: RouterUsageEntry[],
  options: { now?: number; sessionId?: string | null } = {},
): RouterUsageSummary {
  const now = typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
  const sessionId = typeof options.sessionId === "string" && options.sessionId.trim() ? options.sessionId.trim() : null;
  const today = emptyUsageBucket();
  const month = emptyUsageBucket();
  const session = emptyUsageBucket();
  const byProvider: Record<string, RouterUsageBucket> = {};
  const byModel: Record<string, RouterUsageBucket> = {};
  const todayKey = localDayKey(now);
  const monthKey = localMonthKey(now);
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.provider !== "string" || !entry.provider || typeof entry.modelId !== "string" || !entry.modelId) continue;
    const ms = entryTimestampMs(entry);
    if (!Number.isFinite(ms)) continue;
    if (ms > now + 24 * 60 * 60 * 1000) continue;
    if (localDayKey(ms) === todayKey) addEntryToBucket(today, entry);
    if (localMonthKey(ms) === monthKey) addEntryToBucket(month, entry);
    if (sessionId && typeof entry.sessionId === "string" && entry.sessionId === sessionId) addEntryToBucket(session, entry);
    const providerKey = entry.provider;
    if (!byProvider[providerKey]) byProvider[providerKey] = emptyUsageBucket();
    addEntryToBucket(byProvider[providerKey], entry);
    const modelKeyName = modelKey(entry.provider, entry.modelId);
    if (!byModel[modelKeyName]) byModel[modelKeyName] = emptyUsageBucket();
    addEntryToBucket(byModel[modelKeyName], entry);
  }
  return {
    generatedAt: now,
    today,
    month,
    session,
    byProvider,
    byModel,
    ...(sessionId ? { sessionId } : { sessionId: null }),
  };
}

// ---------------------------------------------------------------------------
// Budget guard evaluation
// ---------------------------------------------------------------------------

function evaluateGuardCheck(spentInput: unknown, limitUsd: number | null, warnAtPercent: number): RouterGuardCheck {
  const spentUsd = roundUsd(costValue(spentInput));
  if (limitUsd === null) {
    return { limitUsd: null, spentUsd, remainingUsd: null, percent: null, exceeded: false, warning: false };
  }
  let percent: number;
  let exceeded: boolean;
  if (limitUsd <= 0) {
    // Never divide by zero: a zero limit is exhausted by definition.
    percent = 100;
    exceeded = true;
  } else {
    percent = Math.round((spentUsd / limitUsd) * 100 * 100) / 100;
    exceeded = spentUsd >= limitUsd;
  }
  const remainingUsd = roundUsd(Math.max(0, limitUsd - spentUsd));
  const warning = !exceeded && percent >= warnAtPercent;
  return { limitUsd, spentUsd, remainingUsd, percent, exceeded, warning };
}

function resolveDowngradeTarget(
  downgrade: RouterDowngradeTarget | null,
  models: NormalizedModel[] | null,
): { provider: string; modelId: string } | null {
  if (!downgrade) return null;
  const provider = typeof downgrade.provider === "string" ? downgrade.provider.trim() : "";
  const modelId = typeof downgrade.modelId === "string" ? downgrade.modelId.trim() : "";
  if (!models) {
    if (!provider && !modelId) return null;
    return { provider: provider || "", modelId: modelId || "" };
  }
  if (provider && modelId) {
    const found = models.find((item) => item.provider === provider && item.modelId === modelId && item.enabled);
    return found ? { provider: found.provider, modelId: found.modelId } : null;
  }
  if (provider) {
    const found = models
      .filter((item) => item.enabled && item.provider === provider)
      .sort((a, b) => a.modelId.localeCompare(b.modelId))[0];
    return found ? { provider: found.provider, modelId: found.modelId } : null;
  }
  if (modelId) {
    const found = models
      .filter((item) => item.enabled && item.modelId === modelId)
      .sort((a, b) => a.provider.localeCompare(b.provider))[0];
    return found ? { provider: found.provider, modelId: found.modelId } : null;
  }
  return null;
}

export function evaluateGuard(
  guardInput: RouterGuardConfig,
  usage: Pick<RouterUsageSummary, "today" | "month" | "session">,
  options: { availableModels?: RouterAvailableModel[]; validateDowngrade?: boolean } = {},
): RouterGuardEvaluation {
  const guard = guardInput || {
    enabled: false,
    dailyLimitUsd: null,
    monthlyLimitUsd: null,
    perSessionLimitUsd: null,
    warnAtPercent: ROUTER_WARN_AT_PERCENT_DEFAULT,
    action: "warn" as RouterGuardAction,
    downgrade: null,
  };
  const warnAtPercent = Number.isFinite(guard.warnAtPercent) ? Math.min(100, Math.max(1, Math.round(guard.warnAtPercent))) : ROUTER_WARN_AT_PERCENT_DEFAULT;
  const checks = {
    daily: evaluateGuardCheck(usage?.today?.costUsd ?? 0, guard.dailyLimitUsd ?? null, warnAtPercent),
    monthly: evaluateGuardCheck(usage?.month?.costUsd ?? 0, guard.monthlyLimitUsd ?? null, warnAtPercent),
    session: evaluateGuardCheck(usage?.session?.costUsd ?? 0, guard.perSessionLimitUsd ?? null, warnAtPercent),
  };
  const downgradeTarget = resolveDowngradeTarget(guard.downgrade ?? null, options.validateDowngrade ? normalizeAvailableModels(options.availableModels) : null);
  const base: RouterGuardEvaluation = {
    enabled: Boolean(guard.enabled),
    status: "disabled",
    action: guard.action || "warn",
    warnAtPercent,
    period: null,
    exceeded: false,
    limitUsd: null,
    spentUsd: 0,
    remainingUsd: null,
    percent: null,
    downgraded: false,
    downgradeTarget,
    checks,
  };
  if (!guard.enabled) return base;

  const dimensions: Array<{ period: "daily" | "monthly" | "session"; check: RouterGuardCheck }> = [
    { period: "daily", check: checks.daily },
    { period: "monthly", check: checks.monthly },
    { period: "session", check: checks.session },
  ];
  const limited = dimensions.filter((item) => item.check.limitUsd !== null);
  if (limited.length === 0) {
    return { ...base, status: "ok", spentUsd: roundUsd(usage?.today?.costUsd ?? 0) };
  }
  const exceeded = limited.filter((item) => item.check.exceeded);
  const warning = limited.filter((item) => item.check.warning);
  const rank = (a: { check: RouterGuardCheck }, b: { check: RouterGuardCheck }) => {
    const ap = a.check.percent ?? 0;
    const bp = b.check.percent ?? 0;
    return bp - ap;
  };
  let worst: { period: "daily" | "monthly" | "session"; check: RouterGuardCheck };
  let status: RouterGuardStatus;
  if (exceeded.length > 0) {
    worst = exceeded.slice().sort(rank)[0];
    if (base.action === "block") status = "limit";
    else if (base.action === "warn") status = "limit";
    else status = downgradeTarget ? "downgrade" : "downgrade_unavailable";
  } else if (warning.length > 0) {
    worst = warning.slice().sort(rank)[0];
    status = "warning";
  } else {
    worst = limited.slice().sort(rank)[0];
    status = "ok";
  }
  const isExceeded = exceeded.length > 0;
  return {
    ...base,
    status,
    period: worst.period,
    exceeded: isExceeded,
    limitUsd: worst.check.limitUsd,
    spentUsd: worst.check.spentUsd,
    remainingUsd: worst.check.remainingUsd,
    percent: worst.check.percent,
    downgraded: status === "downgrade",
    downgradeTarget,
  };
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

function normalizeCurrentThinking(value: unknown): RouterThinkingLevel | undefined {
  if (typeof value !== "string") return undefined;
  return (ROUTER_THINKING_LEVELS as readonly string[]).includes(value) ? (value as RouterThinkingLevel) : undefined;
}

interface ResolvedSpec {
  target: RouterTarget;
  available: boolean;
}

function resolveTargetSpec(
  spec: RouterTargetSpec | RouterDowngradeTarget,
  current: { provider: string; modelId: string; thinking?: RouterThinkingLevel },
  models: NormalizedModel[],
  options: { preserveThinking?: boolean } = {},
): ResolvedSpec | null {
  const provider = typeof spec.provider === "string" ? spec.provider.trim() : "";
  const modelIdRaw = typeof spec.modelId === "string" ? spec.modelId.trim() : "";
  let resolvedProvider = provider;
  let resolvedModel = modelIdRaw;
  if (!provider && !modelIdRaw) {
    resolvedProvider = current.provider;
    resolvedModel = current.modelId;
  }
  if (!resolvedProvider && resolvedModel) resolvedProvider = current.provider;
  if (resolvedProvider && !resolvedModel) {
    if (current.provider === resolvedProvider && current.modelId) {
      resolvedModel = current.modelId;
    } else {
      const first = models
        .filter((item) => item.enabled && item.provider === resolvedProvider)
        .sort((a, b) => a.modelId.localeCompare(b.modelId))[0];
      if (first) resolvedModel = first.modelId;
    }
  }
  if (!resolvedProvider || !resolvedModel) return null;
  const thinking =
    ("thinking" in spec ? normalizeCurrentThinking((spec as RouterTargetSpec).thinking) : undefined) ??
    (options.preserveThinking ? current.thinking : undefined);
  const target: RouterTarget = {
    provider: resolvedProvider,
    modelId: resolvedModel,
    ...(thinking ? { thinking } : {}),
  };
  const sameAsCurrent = current.provider === target.provider && current.modelId === target.modelId;
  const entry = models.find((item) => item.provider === target.provider && item.modelId === target.modelId);
  const available = sameAsCurrent ? true : Boolean(entry && entry.enabled);
  return { target, available };
}

function availablePricing(
  config: Pick<RouterConfig, "pricing">,
  models: NormalizedModel[],
  target: RouterTarget | null,
): RouterModelPricing | null {
  if (!target) return null;
  // Explicit router pricing overrides model metadata (which may carry zero defaults).
  if (config?.pricing) {
    const configured = config.pricing[modelKey(target.provider, target.modelId)];
    if (configured) return normalizeProviderCost(configured);
  }
  const entry = models.find((item) => item.provider === target.provider && item.modelId === target.modelId);
  if (entry?.pricing) return entry.pricing;
  return null;
}

function decisionReason(code: RouterReasonCode, fallback?: string): string {
  switch (code) {
    case "router_disabled":
      return "Router disabled — current model unchanged";
    case "no_match":
      return "No routing rule matched — current model unchanged";
    case "rule_match":
      return fallback || "Matched routing rule";
    case "fallback_used":
      return fallback || "Rule target unavailable — fallback model selected";
    case "fallback_default":
      return fallback || "Rule target and fallbacks unavailable — kept current default model";
    case "target_unavailable":
      return fallback || "No available target model";
    case "guard_disabled":
      return "Usage guard disabled";
    case "guard_ok":
      return "Within budget";
    case "guard_warn":
      return "Approaching budget limit";
    case "guard_limit_warn":
      return "Budget limit reached — warning only";
    case "guard_limit_block":
      return "Budget limit reached — prompt blocked";
    case "guard_limit_downgrade":
      return "Budget limit reached — downgraded model selected";
    case "guard_downgrade_unavailable":
      return "Budget limit reached — downgrade target is unavailable";
    default:
      return "Router decision";
  }
}

function guardReason(detail: RouterGuardEvaluation): string {
  const period = detail.period || "budget";
  const limit = detail.limitUsd !== null ? `$${formatRouterUsd(detail.limitUsd, 2)}` : "unlimited";
  const spent = `$${formatRouterUsd(detail.spentUsd, 4)}`;
  const percent = detail.percent !== null ? ` (${formatRouterPercent(detail.percent)})` : "";
  if (detail.status === "limit") return `${decisionReason("guard_limit_block")}: ${period} spend ${spent} of ${limit}${percent}`;
  if (detail.status === "warning") return `${decisionReason("guard_warn")}: ${period} spend ${spent} of ${limit}${percent}`;
  if (detail.status === "downgrade") return `${decisionReason("guard_limit_downgrade")}: ${period} spend ${spent} of ${limit}${percent}`;
  if (detail.status === "downgrade_unavailable") return `${decisionReason("guard_downgrade_unavailable")}: ${period} spend ${spent} of ${limit}${percent}`;
  return decisionReason("guard_ok");
}

/**
 * Deterministic routing decision.
 *
 * Priority: rules sorted by priority desc then array order; disabled rules are
 * ignored. Rule targets that do not exist in availableModels fall through the
 * rule fallback chain (max 3) and finally to the original default model.
 * Guard limits are evaluated on the local usage summary; unknown pricing never
 * fabricates cost.
 */
export function routePrompt(
  configInput: RouterConfig,
  input: RouterRouteInput,
  availableModels: RouterAvailableModel[] = [],
  usageSummary: RouterUsageSummary | null = null,
  now = 0,
): RouterRouteResult {
  const config = normalizeRouterConfig({ ...(isPlainObject(configInput) ? configInput : {}), version: (configInput as any)?.version ?? ROUTER_SCHEMA_VERSION });
  const models = normalizeAvailableModels(availableModels);
  const rawPrompt = typeof input?.prompt === "string" ? input.prompt : "";
  const prompt = rawPrompt.slice(0, ROUTER_CLASSIFY_MAX_CHARS);
  const text = normalizePromptText(rawPrompt);
  const classification = classifyTask(input || { prompt: "" });
  const evaluationTime =
    typeof now === "number" && Number.isFinite(now) && now > 0
      ? now
      : typeof usageSummary?.generatedAt === "number" && Number.isFinite(usageSummary.generatedAt)
        ? usageSummary.generatedAt
        : 0;

  const currentProvider = typeof input?.provider === "string" ? input.provider.trim() : "";
  const currentModelId = typeof input?.modelId === "string" ? input.modelId.trim() : "";
  const currentThinking = normalizeCurrentThinking(input?.thinking);
  const current = {
    provider: currentProvider,
    modelId: currentModelId,
    ...(currentThinking ? { thinking: currentThinking } : {}),
  };
  const currentTarget: RouterTarget | null =
    currentProvider && currentModelId
      ? { provider: currentProvider, modelId: currentModelId, ...(currentThinking ? { thinking: currentThinking } : {}) }
      : null;

  const candidates: RouterCandidate[] = [];
  let matchedRuleId: string | undefined;
  let routedTarget: RouterTarget | null = currentTarget;
  let routeReasonCode: RouterReasonCode = "router_disabled";
  let routeReason = decisionReason("router_disabled");
  let fallbackUsed = false;

  if (config.enabled) {
    const sorted = config.rules
      .map((rule, index) => ({ rule, index }))
      .filter((item) => item.rule.enabled)
      .sort((a, b) => b.rule.priority - a.rule.priority || a.index - b.index);
    const matched = sorted.find(({ rule }) =>
      ruleMatches(rule, {
        task: classification.task,
        promptText: text,
        contextTokens: classification.contextTokens,
        provider: currentProvider,
        modelId: currentModelId,
      }),
    );
    if (!matched) {
      routedTarget = currentTarget;
      routeReasonCode = "no_match";
      routeReason = decisionReason("no_match");
    } else {
      const rule = matched.rule;
      matchedRuleId = rule.id;
      const primary = resolveTargetSpec(rule.target, current, models, { preserveThinking: true });
      if (primary) {
        candidates.push({ provider: primary.target.provider, modelId: primary.target.modelId, source: "rule", available: primary.available });
        if (primary.available) {
          routedTarget = primary.target;
          routeReasonCode = "rule_match";
          routeReason = `${decisionReason("rule_match")} “${rule.name}”`;
        }
      } else {
        candidates.push({ provider: rule.target.provider || currentProvider || "", modelId: rule.target.modelId || currentModelId || "", source: "rule", available: false });
      }
      if (routeReasonCode !== "rule_match") {
        let chosen: RouterTarget | null = null;
        for (const fallbackEntry of rule.fallback || []) {
          const resolved = resolveTargetSpec(fallbackEntry, current, models, { preserveThinking: true });
          if (!resolved) {
            candidates.push({ provider: fallbackEntry.provider || currentProvider || "", modelId: fallbackEntry.modelId || currentModelId || "", source: "fallback", available: false });
            continue;
          }
          candidates.push({ provider: resolved.target.provider, modelId: resolved.target.modelId, source: "fallback", available: resolved.available });
          if (resolved.available) {
            chosen = resolved.target;
            break;
          }
        }
        if (chosen) {
          routedTarget = chosen;
          fallbackUsed = true;
          routeReasonCode = "fallback_used";
          routeReason = `${decisionReason("fallback_used")} (rule “${rule.name}”)`;
        } else if (currentTarget) {
          routedTarget = currentTarget;
          fallbackUsed = true;
          candidates.push({ provider: currentTarget.provider, modelId: currentTarget.modelId, source: "default", available: true });
          routeReasonCode = "fallback_default";
          routeReason = `${decisionReason("fallback_default")} (rule “${rule.name}”)`;
        } else {
          routedTarget = null;
          fallbackUsed = true;
          routeReasonCode = "target_unavailable";
          routeReason = `${decisionReason("target_unavailable")} (rule “${rule.name}”)`;
        }
      }
    }
  }

  const summary: RouterUsageSummary = usageSummary || buildUsageSummary([], { now: evaluationTime, sessionId: input?.sessionId ?? null });
  const guard = evaluateGuard(config.guard, summary, { availableModels: models, validateDowngrade: true });

  let decision: RouterDecision = "allow";
  let finalTarget: RouterTarget | null = routedTarget;
  let reasonCode: RouterReasonCode = routeReasonCode;
  let reason = routeReason;

  if (guard.enabled) {
    if (guard.status === "warning") {
      decision = "warn";
      reasonCode = "guard_warn";
      reason = guardReason(guard);
    } else if (guard.status === "limit") {
      if (guard.action === "warn") {
        decision = "warn";
        finalTarget = routedTarget;
        reasonCode = "guard_limit_warn";
        reason = guardReason(guard);
      } else {
        decision = "block";
        finalTarget = null;
        reasonCode = "guard_limit_block";
        reason = guardReason(guard);
      }
    } else if (guard.status === "downgrade" && guard.downgradeTarget) {
      decision = "downgrade";
      finalTarget = { provider: guard.downgradeTarget.provider, modelId: guard.downgradeTarget.modelId };
      candidates.push({ provider: finalTarget.provider, modelId: finalTarget.modelId, source: "downgrade", available: true });
      reasonCode = "guard_limit_downgrade";
      reason = guardReason(guard);
    } else if (guard.status === "downgrade_unavailable") {
      decision = "block";
      finalTarget = null;
      reasonCode = "guard_downgrade_unavailable";
      reason = guardReason(guard);
    }
  }

  const costTarget = finalTarget || routedTarget;
  const pricing = availablePricing(config, models, costTarget);
  const inputTokens =
    typeof input?.estimatedInputTokens === "number" && Number.isFinite(input.estimatedInputTokens) && input.estimatedInputTokens >= 0
      ? Math.floor(input.estimatedInputTokens)
      : classification.contextTokens;
  const outputTokens =
    typeof input?.estimatedOutputTokens === "number" && Number.isFinite(input.estimatedOutputTokens) && input.estimatedOutputTokens >= 0
      ? Math.floor(input.estimatedOutputTokens)
      : 0;
  const estimatedCostUsd = costTarget
    ? estimateCostUsd(pricing, {
        inputTokens,
        outputTokens,
        cacheReadTokens: input?.estimatedCacheReadTokens,
        cacheWriteTokens: input?.estimatedCacheWriteTokens,
      })
    : null;

  return {
    decision,
    target: finalTarget,
    routedTarget,
    reasonCode,
    reason,
    ...(matchedRuleId ? { matchedRuleId } : {}),
    task: classification.task,
    fallbackUsed,
    candidates,
    guard,
    estimatedCostUsd,
    promptChars: rawPrompt.length,
    evaluatedAt: evaluationTime,
  };
}

// ---------------------------------------------------------------------------
// Formatting helpers (pure; deterministic English/grouping)
// ---------------------------------------------------------------------------

export function formatRouterUsd(value: number | null | undefined, digits = 4): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const d = Math.max(0, Math.min(6, Math.floor(Number(digits) || 0)));
  return `$${value.toFixed(d)}`;
}

export function formatRouterTokens(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return Math.max(0, Math.floor(value)).toLocaleString("en-US");
}

export function formatRouterPercent(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const rounded = Math.round(value * 10) / 10;
  return `${rounded}%`;
}
