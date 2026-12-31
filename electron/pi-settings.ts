/**
 * Pi settings store: safe read/modify/write access to `<agentDir>/settings.json`.
 *
 * Pi owns settings.json and stores many keys beyond the UI-exposed subset
 * (compaction, packages, skills, theme, custom flags, ...). Writes preserve every
 * unknown key verbatim while exposing only a whitelisted snapshot to callers.
 * Writes are serialized with a lock directory and applied atomically via a
 * unique temp file + rename, preserving the existing file mode (or 0600).
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export const PI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];

export const PI_STEERING_MODES = ["all", "one-at-a-time"] as const;
export type PiSteeringMode = (typeof PI_STEERING_MODES)[number];

export const PI_FOLLOW_UP_MODES = ["all", "one-at-a-time"] as const;
export type PiFollowUpMode = (typeof PI_FOLLOW_UP_MODES)[number];

export const PI_CACHE_WARMING_MODES = ["off", "streaming", "idle"] as const;
export type PiCacheWarmingMode = (typeof PI_CACHE_WARMING_MODES)[number];

export interface PiSettingsSnapshot {
  path: string;
  exists: boolean;
  defaultProvider: string | null;
  defaultModel: string | null;
  defaultThinkingLevel: PiThinkingLevel;
  hideThinkingBlock: boolean;
  steeringMode: PiSteeringMode;
  followUpMode: PiFollowUpMode;
  cacheWarming: PiCacheWarmingMode;
  enabledModels: string[] | null;
}

export interface PiSettingsPatch {
  defaultProvider?: string | null;
  defaultModel?: string | null;
  defaultThinkingLevel?: PiThinkingLevel;
  hideThinkingBlock?: boolean;
  steeringMode?: PiSteeringMode;
  followUpMode?: PiFollowUpMode;
  cacheWarming?: PiCacheWarmingMode;
  enabledModels?: string[] | null;
}

export interface PiSettingsValidationOptions {
  validateProvider?: (provider: string) => boolean;
  validateModel?: (provider: string, model: string) => boolean;
}

const DEFAULT_THINKING_LEVEL: PiThinkingLevel = "medium";
const DEFAULT_HIDE_THINKING_BLOCK = false;
const DEFAULT_STEERING_MODE: PiSteeringMode = "one-at-a-time";
const DEFAULT_FOLLOW_UP_MODE: PiFollowUpMode = "one-at-a-time";
const DEFAULT_CACHE_WARMING: PiCacheWarmingMode = "idle";

const MAX_PROVIDER_LENGTH = 64;
const MAX_MODEL_LENGTH = 200;
const MAX_ENABLED_MODELS = 128;
const MAX_ENABLED_MODEL_LENGTH = 200;
const LOCK_ATTEMPTS = 40;
const LOCK_RETRY_MS = 50;
const LOCK_STALE_MS = 15_000;

const SETTINGS_FIELDS = new Set([
  "defaultProvider",
  "defaultModel",
  "defaultThinkingLevel",
  "hideThinkingBlock",
  "steeringMode",
  "followUpMode",
  "cacheWarming",
  "enabledModels",
]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const lockWaitBuffer =
  typeof SharedArrayBuffer === "function" ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSync(ms: number): void {
  if (lockWaitBuffer) {
    Atomics.wait(lockWaitBuffer, 0, 0, ms);
    return;
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // fallback busy wait when SharedArrayBuffer is unavailable
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function piSettingsFile(agentDir: string): string {
  return path.join(path.resolve(String(agentDir || "")), "settings.json");
}

function readSettingsRaw(agentDir: string): {
  file: string;
  exists: boolean;
  raw: Record<string, unknown>;
} {
  const file = piSettingsFile(agentDir);
  if (!existsSync(file)) return { file, exists: false, raw: {} };
  let text = readFileSync(file, "utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`settings.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("settings.json must contain a JSON object");
  }
  return { file, exists: true, raw: parsed as Record<string, unknown> };
}

function assertEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new Error(`settings.json field "${field}" must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function assertBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`settings.json field "${field}" must be a boolean`);
  }
  return value;
}

function normalizeOptionalString(value: unknown, field: string, maxLength: number): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new Error(`settings.json field "${field}" must be a string or null`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new Error(`settings.json field "${field}" is too long (max ${maxLength} characters)`);
  }
  return trimmed;
}

function normalizeEnabledModels(value: unknown): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) {
    throw new Error('settings.json field "enabledModels" must be an array of strings or null');
  }
  if (value.length > MAX_ENABLED_MODELS) {
    throw new Error(`settings.json field "enabledModels" supports at most ${MAX_ENABLED_MODELS} entries`);
  }
  const models: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new Error('settings.json field "enabledModels" entries must be strings');
    }
    if (!item.trim()) {
      throw new Error('settings.json field "enabledModels" entries must be non-empty strings');
    }
    if (item.length > MAX_ENABLED_MODEL_LENGTH) {
      throw new Error(
        `settings.json field "enabledModels" entries must be at most ${MAX_ENABLED_MODEL_LENGTH} characters`,
      );
    }
    models.push(item);
  }
  return models;
}

function snapshotFromRaw(
  file: string,
  exists: boolean,
  raw: Record<string, unknown>,
): PiSettingsSnapshot {
  const defaultProvider =
    raw.defaultProvider === undefined
      ? null
      : normalizeOptionalString(raw.defaultProvider, "defaultProvider", MAX_PROVIDER_LENGTH);
  const defaultModel =
    raw.defaultModel === undefined
      ? null
      : normalizeOptionalString(raw.defaultModel, "defaultModel", MAX_MODEL_LENGTH);
  const defaultThinkingLevel =
    raw.defaultThinkingLevel === undefined
      ? DEFAULT_THINKING_LEVEL
      : assertEnum(raw.defaultThinkingLevel, PI_THINKING_LEVELS, "defaultThinkingLevel");
  const hideThinkingBlock =
    raw.hideThinkingBlock === undefined
      ? DEFAULT_HIDE_THINKING_BLOCK
      : assertBoolean(raw.hideThinkingBlock, "hideThinkingBlock");
  const steeringMode =
    raw.steeringMode === undefined
      ? DEFAULT_STEERING_MODE
      : assertEnum(raw.steeringMode, PI_STEERING_MODES, "steeringMode");
  const followUpMode =
    raw.followUpMode === undefined
      ? DEFAULT_FOLLOW_UP_MODE
      : assertEnum(raw.followUpMode, PI_FOLLOW_UP_MODES, "followUpMode");
  const cacheWarming =
    raw.cacheWarming === undefined
      ? DEFAULT_CACHE_WARMING
      : assertEnum(raw.cacheWarming, PI_CACHE_WARMING_MODES, "cacheWarming");
  const enabledModels =
    raw.enabledModels === undefined ? null : normalizeEnabledModels(raw.enabledModels);

  return {
    path: file,
    exists,
    defaultProvider,
    defaultModel,
    defaultThinkingLevel,
    hideThinkingBlock,
    steeringMode,
    followUpMode,
    cacheWarming,
    enabledModels,
  };
}

function validatePatch(raw: unknown): {
  patch: PiSettingsPatch;
  present: Set<string>;
} {
  if (!isPlainObject(raw)) throw new Error("settings patch must be a plain object");
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    throw new Error("Unsupported settings field: symbol key");
  }
  const keys = Object.keys(raw);
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key) || !SETTINGS_FIELDS.has(key)) {
      throw new Error(`Unsupported settings field: ${key}`);
    }
  }
  const patch: PiSettingsPatch = {};
  const present = new Set<string>();
  for (const key of keys) {
    const value = raw[key];
    present.add(key);
    switch (key) {
      case "defaultProvider":
        patch.defaultProvider = normalizeOptionalString(value, "defaultProvider", MAX_PROVIDER_LENGTH);
        break;
      case "defaultModel":
        patch.defaultModel = normalizeOptionalString(value, "defaultModel", MAX_MODEL_LENGTH);
        break;
      case "defaultThinkingLevel":
        patch.defaultThinkingLevel = assertEnum(value, PI_THINKING_LEVELS, "defaultThinkingLevel");
        break;
      case "hideThinkingBlock":
        patch.hideThinkingBlock = assertBoolean(value, "hideThinkingBlock");
        break;
      case "steeringMode":
        patch.steeringMode = assertEnum(value, PI_STEERING_MODES, "steeringMode");
        break;
      case "followUpMode":
        patch.followUpMode = assertEnum(value, PI_FOLLOW_UP_MODES, "followUpMode");
        break;
      case "cacheWarming":
        patch.cacheWarming = assertEnum(value, PI_CACHE_WARMING_MODES, "cacheWarming");
        break;
      case "enabledModels":
        patch.enabledModels = normalizeEnabledModels(value);
        break;
    }
  }
  return { patch, present };
}

function writeSettingsAtomic(file: string, data: Record<string, unknown>): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let mode = 0o600;
  try {
    if (existsSync(file)) mode = statSync(file).mode & 0o777;
  } catch {
    // keep default mode
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode });
    try {
      chmodSync(tmp, mode);
    } catch {
      // best effort chmod
    }
    renameSync(tmp, file);
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function withSettingsLock<T>(file: string, fn: () => T): T {
  const lockDir = `${file}.lock`;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let acquired = false;
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
    try {
      mkdirSync(lockDir);
      acquired = true;
      break;
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const age = Date.now() - statSync(lockDir).mtimeMs;
        if (age > LOCK_STALE_MS) rmdirSync(lockDir);
      } catch {
        // lock raced away
      }
      if (attempt < LOCK_ATTEMPTS - 1) sleepSync(LOCK_RETRY_MS);
    }
  }
  if (!acquired) throw new Error("Timed out waiting for settings.json lock");
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lockDir);
    } catch {
      // already released
    }
  }
}

/** Read a whitelisted snapshot of `<agentDir>/settings.json`. Never returns unknown keys. */
export function getPiSettings(agentDir: string): PiSettingsSnapshot {
  const { file, exists, raw } = readSettingsRaw(agentDir);
  return snapshotFromRaw(file, exists, raw);
}

/**
 * Apply a strict whitelisted patch to `<agentDir>/settings.json`, preserving all
 * unknown keys, under a file lock with an atomic temp-file rename.
 */
export function applyPiSettings(
  agentDir: string,
  patchUnknown: unknown,
  opts: PiSettingsValidationOptions = {},
): PiSettingsSnapshot {
  const { patch, present } = validatePatch(patchUnknown);
  const file = piSettingsFile(agentDir);
  return withSettingsLock(file, () => {
    const { file: resolvedFile, exists, raw } = readSettingsRaw(agentDir);
    const current = snapshotFromRaw(resolvedFile, exists, raw);
    const next: Record<string, unknown> = { ...raw };

    const hasProvider = present.has("defaultProvider");
    const hasModel = present.has("defaultModel");
    let effectiveProvider = current.defaultProvider;
    let effectiveModel = current.defaultModel;

    if (hasProvider) {
      const provider = patch.defaultProvider ?? null;
      effectiveProvider = provider;
      if (provider === null) delete next.defaultProvider;
      else next.defaultProvider = provider;
    }
    if (hasModel) {
      const model = patch.defaultModel ?? null;
      effectiveModel = model;
      if (model === null) delete next.defaultModel;
      else next.defaultModel = model;
    }
    if (hasProvider && effectiveProvider !== null && opts.validateProvider) {
      if (!opts.validateProvider(effectiveProvider)) {
        throw new Error(`Unknown provider: ${effectiveProvider}`);
      }
    }
    if ((hasProvider || hasModel) && effectiveProvider && effectiveModel && opts.validateModel) {
      if (!opts.validateModel(effectiveProvider, effectiveModel)) {
        throw new Error(`Unknown model: ${effectiveModel} for provider ${effectiveProvider}`);
      }
    }

    if (present.has("defaultThinkingLevel") && patch.defaultThinkingLevel !== undefined) {
      next.defaultThinkingLevel = patch.defaultThinkingLevel;
    }
    if (present.has("hideThinkingBlock") && patch.hideThinkingBlock !== undefined) {
      next.hideThinkingBlock = patch.hideThinkingBlock;
    }
    if (present.has("steeringMode") && patch.steeringMode !== undefined) {
      next.steeringMode = patch.steeringMode;
    }
    if (present.has("followUpMode") && patch.followUpMode !== undefined) {
      next.followUpMode = patch.followUpMode;
    }
    if (present.has("cacheWarming") && patch.cacheWarming !== undefined) {
      next.cacheWarming = patch.cacheWarming;
    }
    if (present.has("enabledModels")) {
      const models = patch.enabledModels ?? null;
      if (models === null) delete next.enabledModels;
      else next.enabledModels = [...models];
    }

    writeSettingsAtomic(resolvedFile, next);
    return getPiSettings(agentDir);
  });
}
