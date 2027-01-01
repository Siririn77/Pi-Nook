import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { withFileLockSync } from "./safe-json-store.ts";

export const COMPACTION_DEFAULTS = {
  enabled: true,
  reserveTokens: 16384,
  keepRecentTokens: 20000,
} as const;

// Pi's SettingsManager serializes settings.json writes with proper-lockfile on
// `<settings.json>.lock` (mkdir lock dir). Reuse the same lock path/protocol so
// compaction writes never race Pi's read-modify-write and lose fields.
const SETTINGS_LOCK_OPTIONS = { timeoutMs: 3_000, retryMs: 25, staleMs: 15_000 };

export interface CompactionModelOverride {
  reserveTokens?: number;
  keepRecentTokens?: number;
}

export interface CompactionSettingsInput {
  provider?: string;
  modelId?: string;
  contextWindow?: number;
}

export interface CompactionSettingsResult {
  modelKey: string | null;
  provider: string;
  modelId: string;
  contextWindow: number;
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  limit: number;
  hasOverride: boolean;
  override: { reserveTokens?: number; keepRecentTokens?: number } | null;
  globals: {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
  };
  defaults: {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
  };
}

export interface CompactionUpdateInput extends CompactionSettingsInput {
  limit?: number;
  keepRecentTokens?: number;
  reset?: boolean;
}

interface ParsedCompactionSettings {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  modelOverrides: Record<string, CompactionModelOverride>;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function assertNonNegativeInteger(value: unknown, label: string): number {
  if (!isNonNegativeSafeInteger(value)) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return value;
}

export function settingsFile(agentDir: string): string {
  return path.join(path.resolve(String(agentDir || "")), "settings.json");
}

function readSettingsObject(agentDir: string): Record<string, any> {
  const file = settingsFile(agentDir);
  if (!existsSync(file)) return {};
  let raw = readFileSync(file, "utf8");
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`settings.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPlainObject(parsed)) throw new Error("settings.json must contain a JSON object");
  return parsed;
}

function writeSettingsObject(agentDir: string, settings: Record<string, any>): void {
  const file = settingsFile(agentDir);
  mkdirSync(path.dirname(file), { recursive: true });
  let mode = 0o600;
  try {
    if (existsSync(file)) mode = statSync(file).mode & 0o777;
  } catch {
    // keep default mode
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { encoding: "utf8", mode });
    renameSync(tmp, file);
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}

function readCompaction(settings: Record<string, any>): ParsedCompactionSettings {
  const raw = settings.compaction;
  if (raw === undefined) {
    return {
      enabled: COMPACTION_DEFAULTS.enabled,
      reserveTokens: COMPACTION_DEFAULTS.reserveTokens,
      keepRecentTokens: COMPACTION_DEFAULTS.keepRecentTokens,
      modelOverrides: {},
    };
  }
  if (!isPlainObject(raw)) throw new Error("compaction must be an object");
  const enabled = raw.enabled === undefined ? COMPACTION_DEFAULTS.enabled : raw.enabled;
  if (typeof enabled !== "boolean") throw new Error("compaction.enabled must be a boolean");
  const reserveTokens =
    raw.reserveTokens === undefined
      ? COMPACTION_DEFAULTS.reserveTokens
      : assertNonNegativeInteger(raw.reserveTokens, "compaction.reserveTokens");
  const keepRecentTokens =
    raw.keepRecentTokens === undefined
      ? COMPACTION_DEFAULTS.keepRecentTokens
      : assertNonNegativeInteger(raw.keepRecentTokens, "compaction.keepRecentTokens");

  const modelOverrides: Record<string, CompactionModelOverride> = {};
  if (raw.modelOverrides !== undefined) {
    if (!isPlainObject(raw.modelOverrides)) throw new Error("compaction.modelOverrides must be an object");
    for (const [key, entry] of Object.entries(raw.modelOverrides)) {
      if (!isPlainObject(entry)) {
        throw new Error(`compaction.modelOverrides["${key}"] must be an object`);
      }
      const clean: CompactionModelOverride = {};
      if (entry.reserveTokens !== undefined) {
        clean.reserveTokens = assertNonNegativeInteger(
          entry.reserveTokens,
          `compaction.modelOverrides["${key}"].reserveTokens`,
        );
      }
      if (entry.keepRecentTokens !== undefined) {
        clean.keepRecentTokens = assertNonNegativeInteger(
          entry.keepRecentTokens,
          `compaction.modelOverrides["${key}"].keepRecentTokens`,
        );
      }
      modelOverrides[key] = clean;
    }
  }
  return { enabled, reserveTokens, keepRecentTokens, modelOverrides };
}

function resolveSettings(parsed: ParsedCompactionSettings, input: CompactionSettingsInput): CompactionSettingsResult {
  const provider = String(input?.provider || "").trim();
  const modelId = String(input?.modelId || "").trim();
  const modelKey = provider && modelId ? `${provider}/${modelId}` : null;
  const rawWindow = Number(input?.contextWindow);
  const contextWindow = Number.isFinite(rawWindow) && rawWindow > 0 ? Math.round(rawWindow) : 0;
  const rawOverride = modelKey ? parsed.modelOverrides[modelKey] : undefined;
  const override =
    rawOverride && (rawOverride.reserveTokens !== undefined || rawOverride.keepRecentTokens !== undefined)
      ? {
          ...(rawOverride.reserveTokens !== undefined ? { reserveTokens: rawOverride.reserveTokens } : {}),
          ...(rawOverride.keepRecentTokens !== undefined ? { keepRecentTokens: rawOverride.keepRecentTokens } : {}),
        }
      : null;
  const reserveTokens = override?.reserveTokens ?? parsed.reserveTokens;
  const keepRecentTokens = override?.keepRecentTokens ?? parsed.keepRecentTokens;
  const limit = contextWindow > 0 ? Math.max(0, contextWindow - reserveTokens) : 0;
  return {
    modelKey,
    provider,
    modelId,
    contextWindow,
    enabled: parsed.enabled,
    reserveTokens,
    keepRecentTokens,
    limit,
    hasOverride: Boolean(override),
    override,
    globals: {
      enabled: parsed.enabled,
      reserveTokens: parsed.reserveTokens,
      keepRecentTokens: parsed.keepRecentTokens,
    },
    defaults: { ...COMPACTION_DEFAULTS },
  };
}

export function getCompactionSettings(agentDir: string, input: CompactionSettingsInput): CompactionSettingsResult {
  const settings = readSettingsObject(agentDir);
  const parsed = readCompaction(settings);
  return resolveSettings(parsed, input || {});
}

export function applyCompactionSettings(agentDir: string, input: CompactionUpdateInput): CompactionSettingsResult {
  const provider = String(input?.provider || "").trim();
  const modelId = String(input?.modelId || "").trim();
  if (!provider || !modelId) throw new Error("Model provider and id are required");
  const modelKey = `${provider}/${modelId}`;
  const file = settingsFile(agentDir);

  const applyLocked = (mutate: (settings: Record<string, any>) => Record<string, any>): CompactionSettingsResult =>
    withFileLockSync(
      file,
      () => {
        // Re-read under the shared lock so a concurrent Pi SettingsManager write
        // (compaction.enabled, model overrides, unknown keys) is merged, not lost.
        const settings = readSettingsObject(agentDir);
        readCompaction(settings);
        const next = mutate(settings);
        writeSettingsObject(agentDir, next);
        return resolveSettings(readCompaction(next), input);
      },
      SETTINGS_LOCK_OPTIONS,
    );

  if (input.reset) {
    return applyLocked((settings) => {
      const next: Record<string, any> = { ...settings };
      const existingCompaction = isPlainObject(settings.compaction) ? { ...settings.compaction } : {};
      const existingOverrides = isPlainObject(existingCompaction.modelOverrides)
        ? { ...existingCompaction.modelOverrides }
        : {};
      delete existingOverrides[modelKey];
      if (Object.keys(existingOverrides).length > 0) {
        existingCompaction.modelOverrides = existingOverrides;
        next.compaction = existingCompaction;
      } else {
        delete existingCompaction.modelOverrides;
        if (Object.keys(existingCompaction).length > 0) next.compaction = existingCompaction;
        else delete next.compaction;
      }
      return next;
    });
  }

  const contextWindow = Number(input.contextWindow);
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) {
    throw new Error("Context window is unavailable for this model");
  }
  const limit = Number(input.limit);
  const keepRecentTokens = Number(input.keepRecentTokens);
  if (!Number.isSafeInteger(limit) || limit <= 1024) {
    throw new Error("Context limit must be an integer greater than 1024 tokens");
  }
  if (limit > contextWindow - 1024) {
    throw new Error(`Context limit must be at most ${Math.max(0, contextWindow - 1024)} tokens (1024 reserve is required)`);
  }
  if (!Number.isSafeInteger(keepRecentTokens) || keepRecentTokens < 0) {
    throw new Error("Keep recent must be a non-negative integer");
  }
  if (!(keepRecentTokens < limit - 1024)) {
    throw new Error(`Keep recent must be less than context limit minus 1024 tokens (max ${Math.max(0, limit - 1025)})`);
  }
  const reserveTokens = contextWindow - limit;
  return applyLocked((settings) => {
    const next: Record<string, any> = { ...settings };
    const existingCompaction = isPlainObject(settings.compaction) ? { ...settings.compaction } : {};
    const existingOverrides = isPlainObject(existingCompaction.modelOverrides)
      ? { ...existingCompaction.modelOverrides }
      : {};
    const previous = isPlainObject(existingOverrides[modelKey]) ? existingOverrides[modelKey] : {};
    existingOverrides[modelKey] = {
      ...previous,
      reserveTokens,
      keepRecentTokens,
    };
    existingCompaction.modelOverrides = existingOverrides;
    next.compaction = existingCompaction;
    return next;
  });
}
