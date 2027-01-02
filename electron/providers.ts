/**
 * Provider Hub backend: catalog, credential storage, custom endpoints and
 * model discovery. Secrets never leave the main process; renderer only gets
 * masked key status and provider/model metadata.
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
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { applyPiSettings, getPiSettings, mutatePiSettingsRaw } from "./pi-settings.ts";
import { isPlainRecord, readJsonStore, withFileLockAsync } from "./safe-json-store.ts";
import {
  detectModelModalities,
  readModalityOverrides,
  readPiInput,
  type ModelModalities,
  type ModelModalityOverrides,
  type ModelModalitiesResolution,
  type ModelModalitySource,
} from "../src/lib/model-modalities.ts";

export type ProviderKind = "builtin" | "gateway" | "local" | "custom";
export type ProviderAuthMode = "api_key" | "env" | "custom" | "local";
export type ProviderSource = "stored" | "env" | "config" | "oauth" | "none";

export interface ProviderPreset {
  id: string;
  name: string;
  description: string;
  kind: ProviderKind;
  envVars: string[];
  baseUrl?: string;
  api?: string;
  testStyle?: "openai" | "anthropic" | "google";
  local?: boolean;
  requiresKey?: boolean;
  hint?: string;
}

export interface ProviderModelDef {
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  /**
   * Explicit Pi Nook input-modality override `{ image?, audio?, video? }`.
   * Pass null to clear the override and return to automatic detection.
   */
  modalities?: ModelModalityOverrides | null;
}

export type ProviderModelModalitiesSource = ModelModalitySource | "mixed";

export interface ProviderModelInfo {
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  /** Effective input modalities (text is always true). */
  modalities?: ModelModalities;
  /** Explicit override vs Pi models.json metadata vs heuristic auto-detection. */
  modalitiesSource?: ProviderModelModalitiesSource;
  /** Stored explicit Nook override when present (all three keys materialized). */
  modalityOverrides?: Required<ModelModalityOverrides>;
}

interface StoredProviderModelDef extends ProviderModelDef {
  /** Pi-compatible `input` array read from models.json (not a Nook override). */
  piInput?: Array<"text" | "image"> | null;
  /** Marker written when stored `input` was auto-derived and may be re-detected. */
  modalitiesAuto?: boolean;
  /** Legacy Pi Nook models.json entry with hardcoded `input: ["text"]`. */
  legacyInput?: boolean;
}

export interface ProviderInfo {
  id: string;
  name: string;
  description: string;
  kind: ProviderKind;
  configured: boolean;
  source: ProviderSource;
  envVars: string[];
  envConfigured: string[];
  baseUrl?: string;
  api?: string;
  keyMasked?: string;
  envVar?: string;
  missingEnvVar?: string;
  stored: boolean;
  local: boolean;
  requiresKey: boolean;
  preset: boolean;
  models: ProviderModelInfo[];
  hint?: string;
}

export interface ProviderListResult {
  providers: ProviderInfo[];
  defaultProvider: string | null;
  defaultModel: string | null;
  authPath: string;
  modelsPath: string;
}

export interface ProviderTestInput {
  providerId?: string;
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  token?: string;
  clearApiKey?: boolean;
  envVar?: string;
  mode?: ProviderAuthMode;
}

export interface ProviderTestResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  models: ProviderModelInfo[];
  error?: string;
  hint?: string;
}

export interface ProviderSaveInput {
  providerId: string;
  name?: string;
  mode: ProviderAuthMode;
  apiKey?: string;
  token?: string;
  clearApiKey?: boolean;
  envVar?: string;
  baseUrl?: string;
  api?: string;
  models?: ProviderModelDef[];
  defaultModel?: string;
  setDefault?: boolean;
}

export interface ProviderSaveResult {
  ok: boolean;
  providerId: string;
  defaultProvider?: string | null;
  defaultModel?: string | null;
  models: ProviderModelInfo[];
  restartRequired: boolean;
}

export interface ProviderRemoveResult {
  ok: boolean;
  providerId: string;
}

export interface ProviderRefreshResult {
  ok: boolean;
  providerId: string;
  models: ProviderModelInfo[];
  persisted: boolean;
  latencyMs: number;
  error?: string;
  hint?: string;
}

export interface ProviderRuntimeOptions {
  agentDir: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "openai",
    name: "OpenAI",
    description: "GPT models via OpenAI API.",
    kind: "builtin",
    envVars: ["OPENAI_API_KEY"],
    baseUrl: "https://api.openai.com/v1",
    api: "openai-responses",
    testStyle: "openai",
    requiresKey: true,
  },
  {
    id: "anthropic",
    name: "Anthropic",
    description: "Claude models via Anthropic API.",
    kind: "builtin",
    envVars: ["ANTHROPIC_API_KEY"],
    baseUrl: "https://api.anthropic.com/v1",
    api: "anthropic-messages",
    testStyle: "anthropic",
    requiresKey: true,
  },
  {
    id: "google",
    name: "Google Gemini",
    description: "Gemini models via Gemini API key.",
    kind: "builtin",
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    api: "google-generative-ai",
    testStyle: "google",
    requiresKey: true,
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    description: "One API key for hundreds of hosted models.",
    kind: "gateway",
    envVars: ["OPENROUTER_API_KEY"],
    baseUrl: "https://openrouter.ai/api/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "vercel-ai-gateway",
    name: "Vercel AI Gateway",
    description: "Gateway to many providers with unified billing.",
    kind: "gateway",
    envVars: ["AI_GATEWAY_API_KEY"],
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    description: "DeepSeek chat and reasoning models.",
    kind: "builtin",
    envVars: ["DEEPSEEK_API_KEY"],
    baseUrl: "https://api.deepseek.com/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "groq",
    name: "Groq",
    description: "Fast hosted open models.",
    kind: "builtin",
    envVars: ["GROQ_API_KEY"],
    baseUrl: "https://api.groq.com/openai/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "xai",
    name: "xAI Grok",
    description: "Grok models via xAI API.",
    kind: "builtin",
    envVars: ["XAI_API_KEY"],
    baseUrl: "https://api.x.ai/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "mistral",
    name: "Mistral",
    description: "Mistral hosted models.",
    kind: "builtin",
    envVars: ["MISTRAL_API_KEY"],
    baseUrl: "https://api.mistral.ai/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "together",
    name: "Together AI",
    description: "Open models hosted by Together.",
    kind: "builtin",
    envVars: ["TOGETHER_API_KEY"],
    baseUrl: "https://api.together.xyz/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    description: "Fast open-model inference.",
    kind: "builtin",
    envVars: ["FIREWORKS_API_KEY"],
    baseUrl: "https://api.fireworks.ai/inference/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    description: "NVIDIA hosted models.",
    kind: "builtin",
    envVars: ["NVIDIA_API_KEY"],
    baseUrl: "https://integrate.api.nvidia.com/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "kimi-coding",
    name: "Kimi / Moonshot",
    description: "Kimi coding models.",
    kind: "builtin",
    envVars: ["KIMI_API_KEY"],
    baseUrl: "https://api.moonshot.ai/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "zai",
    name: "Z.ai / GLM",
    description: "GLM models via Z.ai.",
    kind: "builtin",
    envVars: ["GLM_API_KEY", "ZAI_API_KEY"],
    baseUrl: "https://api.z.ai/api/paas/v4",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "minimax",
    name: "MiniMax",
    description: "MiniMax hosted models.",
    kind: "builtin",
    envVars: ["MINIMAX_API_KEY"],
    baseUrl: "https://api.minimax.io/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    description: "Inference providers routed through Hugging Face.",
    kind: "builtin",
    envVars: ["HF_TOKEN"],
    baseUrl: "https://router.huggingface.co/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "cerebras",
    name: "Cerebras",
    description: "Fast inference on Cerebras hardware.",
    kind: "builtin",
    envVars: ["CEREBRAS_API_KEY"],
    baseUrl: "https://api.cerebras.ai/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "baseten",
    name: "Baseten",
    description: "Hosted open models via Baseten.",
    kind: "builtin",
    envVars: ["BASETEN_API_KEY"],
    baseUrl: "https://inference.baseten.co/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "moonshotai",
    name: "Moonshot AI (Kimi)",
    description: "Kimi models from the global Moonshot AI platform.",
    kind: "builtin",
    envVars: ["MOONSHOT_API_KEY"],
    baseUrl: "https://api.moonshot.ai/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "moonshotai-cn",
    name: "Moonshot AI CN",
    description: "Kimi models from the Moonshot AI China platform.",
    kind: "builtin",
    envVars: ["MOONSHOT_API_KEY"],
    baseUrl: "https://api.moonshot.cn/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "minimax-cn",
    name: "MiniMax CN",
    description: "MiniMax China endpoint (Anthropic Messages API).",
    kind: "builtin",
    envVars: ["MINIMAX_CN_API_KEY"],
    baseUrl: "https://api.minimaxi.com/anthropic",
    api: "anthropic-messages",
    requiresKey: true,
  },
  {
    id: "zai-coding-cn",
    name: "Z.AI Coding CN",
    description: "GLM coding plan on Z.AI China.",
    kind: "builtin",
    envVars: ["ZAI_CODING_CN_API_KEY"],
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "ant-ling",
    name: "Ant Ling",
    description: "Ant Ling hosted models.",
    kind: "builtin",
    envVars: ["ANT_LING_API_KEY"],
    baseUrl: "https://api.ant-ling.com/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "meta",
    name: "Meta",
    description: "Meta Model API (OpenAI Responses).",
    kind: "builtin",
    envVars: ["META_API_KEY"],
    baseUrl: "https://api.meta.ai/v1",
    api: "openai-responses",
    requiresKey: true,
  },
  {
    id: "qwen-token-plan",
    name: "Qwen Token Plan Team",
    description: "Qwen Token Plan team endpoint.",
    kind: "builtin",
    envVars: ["QWEN_TOKEN_PLAN_TEAM_API_KEY", "QWEN_TOKEN_PLAN_API_KEY"],
    baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "xiaomi-token-plan-sgp",
    name: "Xiaomi Token Plan SGP",
    description: "Xiaomi MiMo Token Plan (Singapore).",
    kind: "builtin",
    envVars: ["XIAOMI_TOKEN_PLAN_SGP_API_KEY"],
    baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "ollama-cloud",
    name: "Ollama Cloud",
    description: "Cloud-hosted Ollama API.",
    kind: "gateway",
    envVars: ["OLLAMA_API_KEY"],
    baseUrl: "https://ollama.com/v1",
    api: "openai-completions",
    requiresKey: true,
  },
  {
    id: "ollama",
    name: "Ollama (local)",
    description: "Local Ollama server on this machine.",
    kind: "local",
    envVars: [],
    baseUrl: "http://localhost:11434/v1",
    api: "openai-completions",
    local: true,
    requiresKey: false,
  },
  {
    id: "lmstudio",
    name: "LM Studio (local)",
    description: "Local LM Studio OpenAI-compatible server.",
    kind: "local",
    envVars: [],
    baseUrl: "http://localhost:1234/v1",
    api: "openai-completions",
    local: true,
    requiresKey: false,
  },
  {
    id: "vllm",
    name: "vLLM (local)",
    description: "Local vLLM OpenAI-compatible server.",
    kind: "local",
    envVars: [],
    baseUrl: "http://localhost:8000/v1",
    api: "openai-completions",
    local: true,
    requiresKey: false,
  },
];

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SECRET_RE = /^(sk|pk|key|tok|gsk|xai|hf|AIza)[-_A-Za-z0-9]{8,}$/;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function redactError(text: string, secret?: string): string {
  let output = String(text || "").replace(/\s+/g, " ").trim();
  if (secret) {
    output = output.split(secret).join("••••");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) output = output.split(encoded).join("••••");
  }
  return output.slice(0, 300);
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readJsonObject(file: string): Record<string, any> {
  const result = readJsonStore(file, { maxBytes: 2 * 1024 * 1024, validate: isPlainRecord });
  if (result.status === "missing") return {};
  if (result.status === "ok" && isPlainRecord(result.raw)) return result.raw as Record<string, any>;
  const label = path.basename(file);
  const detail = "error" in result ? result.error : result.status;
  throw new Error(`${label} is ${result.status}: ${detail}. Restore a backup or remove the damaged file before retrying.`);
}

/** models.json must be a JSON object whose optional `providers` field is a plain record. */
function isModelsJsonShape(raw: unknown): boolean {
  return isPlainRecord(raw) && (raw.providers === undefined || isPlainRecord(raw.providers));
}

function readModelsObject(file: string): Record<string, any> {
  const result = readJsonStore(file, { maxBytes: 2 * 1024 * 1024, validate: isModelsJsonShape });
  if (result.status === "missing") return {};
  if (result.status === "ok" && isModelsJsonShape(result.raw)) return result.raw as Record<string, any>;
  const detail = "error" in result ? result.error : result.status;
  throw new Error(`models.json is ${result.status}: ${detail}. Restore a backup or remove the damaged file before retrying.`);
}

function writeJsonAtomic(file: string, data: unknown, mode = 0o600): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let fd: number | undefined;
  try {
    fd = openSync(tmp, "wx", mode);
    writeSync(fd, `${JSON.stringify(data, null, 2)}\n`, null, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    try {
      chmodSync(tmp, mode);
    } catch {
      // best effort
    }
    renameSync(tmp, file);
    try {
      chmodSync(file, mode);
    } catch {
      // best effort
    }
    try {
      const dfd = openSync(dir, "r");
      fsyncSync(dfd);
      closeSync(dfd);
    } catch {
      // dir fsync best effort
    }
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore cleanup failure
      }
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

async function withFileLock<T>(file: string, fn: () => Promise<T> | T): Promise<T> {
  return await withFileLockAsync(file, fn, { timeoutMs: 2000, retryMs: 50, staleMs: 15_000 });
}

/**
 * Inherited profile auth starts as a symlink to the base agent auth.json so a
 * fresh profile can read shared credentials without copying secrets. The
 * first profile-local provider write (save / env mode / remove) replaces that
 * symlink with a regular 0600 profile file containing the merged snapshot;
 * the shared default auth.json is never mutated through the inherited link.
 */
async function withAuthFileLock<T>(authFile: string, fn: () => Promise<T> | T): Promise<T> {
  return await withFileLock(authFile, fn);
}

function writeAuthFileContents(authFile: string, auth: Record<string, any>): void {
  // writeJsonAtomic writes a same-dir temp file then renames over authFile; rename
  // replaces an inherited symlink itself (never following it), so the profile's
  // local snapshot swaps in atomically and the shared base auth is untouched.
  writeJsonAtomic(authFile, auth, 0o600);
  try {
    chmodSync(authFile, 0o600);
  } catch {
    // best effort
  }
}

function authPath(agentDir: string): string {
  return path.join(agentDir, "auth.json");
}

function modelsPath(agentDir: string): string {
  return path.join(agentDir, "models.json");
}

function settingsPath(agentDir: string): string {
  return path.join(agentDir, "settings.json");
}

function maskKey(key: string): string {
  const value = String(key || "");
  if (!value) return "••••";
  if (value.length <= 4) return "••••";
  return `••••${value.slice(-4)}`;
}

function normalizeBaseUrl(value: string): string {
  const trimmed = String(value || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Base URL is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Base URL must use http or https");
  if (url.username || url.password) throw new Error("Base URL must not contain credentials");
  return trimmed;
}

function isLocalHost(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

function resolvePreset(providerId: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((item) => item.id === providerId);
}

function normalizeModels(input: any, options: { storedInput?: boolean } = {}): StoredProviderModelDef[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: StoredProviderModelDef[] = [];
  for (const item of input.slice(0, 120)) {
    const id = String(typeof item === "string" ? item : item?.id || "").trim();
    if (!id || id.length > 200 || seen.has(id)) continue;
    seen.add(id);
    const def: StoredProviderModelDef = { id };
    if (item && typeof item === "object") {
      if (typeof item.name === "string" && item.name.trim()) def.name = item.name.trim().slice(0, 120);
      if (item.reasoning === true) def.reasoning = true;
      if (typeof item.contextWindow === "number" && item.contextWindow >= 1024) def.contextWindow = Math.floor(item.contextWindow);
      if (typeof item.maxTokens === "number" && item.maxTokens >= 128) def.maxTokens = Math.floor(item.maxTokens);
      if (options.storedInput) {
        // Stored models.json entries carry Pi `input`/Nook `modalities` metadata;
        // parse them through modelDefFromConfigItem instead of treating them as
        // an incoming explicit override.
      } else if ("modalities" in item) {
        if (item.modalities === null) {
          def.modalities = null;
        } else {
          const overrides = readModalityOverrides(item.modalities);
          if (overrides) def.modalities = overrides;
        }
      } else if (Array.isArray(item.input)) {
        // Pi-compatible `input: ["text", "image"]` alias on save; audio/video stay auto-detected.
        const piInput = readPiInput(item.input);
        if (piInput) def.modalities = { image: piInput.includes("image") };
      }
    }
    out.push(def);
  }
  return out;
}

const LEGACY_NOOK_MODEL_KEYS = new Set(["type", "id", "name", "reasoning", "input", "cost", "contextWindow", "maxTokens"]);

/**
 * Older Pi Nook versions always wrote `input: ["text"]` plus a zero cost table
 * regardless of the model. Treat that exact legacy shape as "modalities not
 * defined" so auto-detection can upgrade it; hand-authored `input` entries are
 * honored as explicit metadata instead.
 */
function isLegacyNookModelEntry(item: any): boolean {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  if ("modalities" in item || item.modalitiesAuto === true) return false;
  if (item.type !== undefined && item.type !== "chat") return false;
  if (!Array.isArray(item.input) || item.input.length !== 1 || item.input[0] !== "text") return false;
  for (const key of Object.keys(item)) if (!LEGACY_NOOK_MODEL_KEYS.has(key)) return false;
  const cost = item.cost;
  if (!cost || typeof cost !== "object" || Array.isArray(cost)) return false;
  return [cost.input, cost.output, cost.cacheRead, cost.cacheWrite].every((value) => value === 0);
}

function modelDefFromConfigItem(item: any): StoredProviderModelDef | null {
  if (!item || typeof item !== "object" || typeof item.id !== "string") return null;
  const id = item.id.trim();
  if (!id) return null;
  const def: StoredProviderModelDef = { id };
  if (typeof item.name === "string" && item.name.trim() && item.name.trim() !== id) def.name = item.name.trim().slice(0, 120);
  if (item.reasoning === true) def.reasoning = true;
  if (typeof item.contextWindow === "number" && item.contextWindow >= 1024) def.contextWindow = Math.floor(item.contextWindow);
  if (typeof item.maxTokens === "number" && item.maxTokens >= 128) def.maxTokens = Math.floor(item.maxTokens);
  const piInput = readPiInput(item.input);
  if (piInput) def.piInput = piInput;
  const overrides = readModalityOverrides(item.modalities);
  if (overrides) def.modalities = overrides;
  if (item.modalitiesAuto === true) def.modalitiesAuto = true;
  if (isLegacyNookModelEntry(item)) def.legacyInput = true;
  return def;
}

/**
 * Merge incoming model defs with metadata already stored for the same ids so
 * omitted fields (name/reasoning/contextWindow/maxTokens/modalities) are
 * preserved. Explicit incoming fields always win, including reasoning:false
 * and modalities:null (clear explicit modality override).
 */
function mergeModelDefs(rawInput: any, existingEntry: any, options: { storedInput?: boolean } = {}): StoredProviderModelDef[] {
  const normalized = normalizeModels(rawInput, options);
  const rawById = new Map<string, any>();
  if (Array.isArray(rawInput)) {
    for (const item of rawInput) {
      if (!item || typeof item !== "object" || typeof item.id !== "string") continue;
      const id = item.id.trim();
      if (id) rawById.set(id, item);
    }
  }
  const oldById = new Map<string, StoredProviderModelDef>();
  if (Array.isArray(existingEntry?.models)) {
    for (const item of existingEntry.models) {
      const def = modelDefFromConfigItem(item);
      if (def) oldById.set(def.id, def);
    }
  }
  return normalized.map((def) => {
    const raw = rawById.get(def.id);
    const old = oldById.get(def.id);
    if (!old) return def;
    const out: StoredProviderModelDef = { ...def };
    if ((!raw || typeof raw.name !== "string" || !raw.name.trim()) && !out.name && old.name) out.name = old.name;
    if (!raw || typeof raw.reasoning !== "boolean") {
      if (old.reasoning) out.reasoning = true;
    } else if (raw.reasoning === false) {
      delete out.reasoning;
    }
    if ((!raw || typeof raw.contextWindow !== "number") && typeof old.contextWindow === "number") out.contextWindow = old.contextWindow;
    if ((!raw || typeof raw.maxTokens !== "number") && typeof old.maxTokens === "number") out.maxTokens = old.maxTokens;
    if (out.modalities === undefined && old.modalities !== undefined) out.modalities = old.modalities;
    if (old.piInput !== undefined) out.piInput = old.piInput;
    if (old.modalitiesAuto === true) out.modalitiesAuto = true;
    if (old.legacyInput === true) out.legacyInput = true;
    return out;
  });
}

function resolveStoredModelDef(def: StoredProviderModelDef, providerId?: string): ModelModalitiesResolution {
  const explicit = def.modalities && typeof def.modalities === "object" ? def.modalities : undefined;
  const cleared = def.modalities === null;
  return detectModelModalities(def.id, {
    name: def.name,
    providerId,
    modalities: explicit,
    input: cleared ? undefined : def.piInput,
    modalitiesAuto: cleared ? true : def.modalitiesAuto,
    legacyInput: def.legacyInput,
  });
}

function providerModelInfoFromDef(def: StoredProviderModelDef, providerId?: string): ProviderModelInfo {
  const resolution = resolveStoredModelDef(def, providerId);
  const info: ProviderModelInfo = { id: def.id };
  if (def.name) info.name = def.name;
  if (def.reasoning) info.reasoning = true;
  if (typeof def.contextWindow === "number") info.contextWindow = def.contextWindow;
  if (typeof def.maxTokens === "number") info.maxTokens = def.maxTokens;
  info.modalities = resolution.modalities;
  info.modalitiesSource = resolution.source;
  if (resolution.overrides) info.modalityOverrides = resolution.overrides;
  return info;
}

function isEnvReferenceValue(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.startsWith("$") && !trimmed.startsWith("$$") && !trimmed.startsWith("$!");
}

function modelDefToConfig(def: StoredProviderModelDef, providerId?: string): Record<string, any> {
  const resolution = resolveStoredModelDef(def, providerId);
  const explicit = Boolean(def.modalities && typeof def.modalities === "object" && resolution.overrides);
  const autoDerived =
    !explicit &&
    (def.modalities === null ||
      def.modalitiesAuto === true ||
      def.legacyInput === true ||
      !def.piInput);
  const config: Record<string, any> = {
    type: "chat",
    id: def.id,
    name: def.name || def.id,
    reasoning: Boolean(def.reasoning),
    input: resolution.piInput,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: def.contextWindow || 128000,
    maxTokens: def.maxTokens || 16384,
  };
  if (explicit && resolution.overrides) {
    config.modalities = {
      image: resolution.overrides.image,
      audio: resolution.overrides.audio,
      video: resolution.overrides.video,
    };
  } else if (autoDerived) {
    config.modalitiesAuto = true;
  }
  return config;
}

function envConfiguredFor(preset: ProviderPreset | undefined, env: Record<string, string | undefined>): string[] {
  if (!preset) return [];
  return preset.envVars.filter((name) => Boolean(env[name]));
}

function providerModelsFromConfig(providerId: string, entry: any): ProviderModelInfo[] {
  if (!Array.isArray(entry?.models)) return [];
  const out: ProviderModelInfo[] = [];
  for (const item of entry.models) {
    const def = modelDefFromConfigItem(item);
    if (def) out.push(providerModelInfoFromDef(def, providerId));
  }
  return out;
}

function configEnvVarName(entry: any): string {
  const raw = entry?.apiKey;
  if (typeof raw !== "string") return "";
  const value = raw.trim();
  if (!value.startsWith("$") || value.startsWith("$$") || value.startsWith("$!")) return "";
  return value.replace(/^\$\{?/, "").replace(/\}?$/, "");
}

function configKeyStatus(entry: any, env: Record<string, string | undefined>): "none" | "env" | "literal" | "command" {
  const raw = entry?.apiKey;
  if (typeof raw !== "string" || !raw.trim()) return "none";
  const value = raw.trim();
  if (value.startsWith("!")) return "command";
  if (value.startsWith("$$") || value.startsWith("$!")) return "literal";
  if (value.startsWith("$")) {
    const name = value.replace(/^\$\{?/, "").replace(/\}?$/, "");
    return env[name] ? "env" : "none";
  }
  return "literal";
}

export function listProviders(options: ProviderRuntimeOptions): ProviderListResult {
  const env = options.env || process.env;
  const auth = readJsonObject(authPath(options.agentDir));
  const modelsJson = readModelsObject(modelsPath(options.agentDir));
  const piSettings = getPiSettings(options.agentDir);
  const configuredProviders: Record<string, any> = isPlainRecord(modelsJson.providers)
    ? (modelsJson.providers as Record<string, any>)
    : {};
  const byId = new Map<string, ProviderInfo>();

  const buildInfo = (preset: ProviderPreset): ProviderInfo => {
    const credential = auth[preset.id];
    const config = configuredProviders[preset.id];
    const storedKey = credential?.type === "api_key" && typeof credential.key === "string" ? credential.key : "";
    const oauth = credential?.type === "oauth";
    const configKey = configKeyStatus(config, env);
    const configEnvVar = configEnvVarName(config);
    const hasConfigEnvRef = Boolean(configEnvVar) || isEnvReferenceValue(config?.apiKey);
    const envConfigured = hasConfigEnvRef
      ? configEnvVar && env[configEnvVar]
        ? [configEnvVar]
        : []
      : envConfiguredFor(preset, env);
    let source: ProviderSource = "none";
    let keyMasked: string | undefined;
    if (credential?.type === "api_key" && storedKey) {
      source = "stored";
      keyMasked = storedKey === "local" ? undefined : maskKey(storedKey);
    } else if (oauth) {
      source = "oauth";
    } else if (envConfigured.length > 0) {
      source = "env";
    } else if (config && configKey !== "none") {
      source = "config";
      if (configKey === "literal") keyMasked = maskKey(String(config.apiKey));
    }
    const baseUrl = typeof config?.baseUrl === "string" && config.baseUrl ? config.baseUrl : preset.baseUrl;
    const api = typeof config?.api === "string" && config.api ? config.api : preset.api;
    const models = providerModelsFromConfig(preset.id, config);
    const localConfigPresent = Boolean(preset.local && config && typeof config === "object" && (config.baseUrl || models.length > 0));
    if (source === "none" && localConfigPresent && !hasConfigEnvRef) source = "config";
    const configured = source !== "none";
    const envVar = configEnvVar || (source === "env" ? envConfigured[0] : "") || undefined;
    const missingEnvVar =
      hasConfigEnvRef && source === "none" && !storedKey && !oauth
        ? configEnvVar || String(config?.apiKey || "").trim()
        : undefined;
    return {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      kind: preset.kind,
      configured,
      source,
      envVars: preset.envVars,
      envConfigured,
      baseUrl,
      api,
      keyMasked,
      envVar,
      ...(missingEnvVar ? { missingEnvVar } : {}),
      stored: Boolean(storedKey) || oauth,
      local: Boolean(preset.local),
      requiresKey: preset.requiresKey !== false,
      preset: true,
      models,
      hint: preset.hint,
    };
  };

  for (const preset of PROVIDER_PRESETS) byId.set(preset.id, buildInfo(preset));

  // Surface user-defined providers from models.json / auth.json that are not presets.
  const extraIds = new Set<string>();
  for (const id of Object.keys(configuredProviders)) if (!byId.has(id)) extraIds.add(id);
  for (const id of Object.keys(auth)) if (!byId.has(id)) extraIds.add(id);
  for (const id of extraIds) {
    if (!PROVIDER_ID_RE.test(id)) continue;
    const config = configuredProviders[id];
    const credential = auth[id];
    const storedKey = credential?.type === "api_key" && typeof credential.key === "string" ? credential.key : "";
    const hasStoredKey = Boolean(storedKey && storedKey !== "local");
    const oauth = credential?.type === "oauth";
    const configKey = configKeyStatus(config, env);
    const envVar = configEnvVarName(config);
    const rawConfigKey = typeof config?.apiKey === "string" ? config.apiKey.trim() : "";
    const explicitEnvRef = isEnvReferenceValue(rawConfigKey);
    const envConfigured = envVar && env[envVar] ? [envVar] : [];
    const models = providerModelsFromConfig(id, config);
    const configPresent = Boolean(config && typeof config === "object" && (config.baseUrl || models.length > 0));
    let source: ProviderSource;
    if (hasStoredKey) source = "stored";
    else if (oauth) source = "oauth";
    else if (configKey !== "none") source = "config";
    else if (explicitEnvRef) source = "none";
    else source = configPresent ? "config" : "none";
    const missingEnvVar = explicitEnvRef && source === "none" ? envVar || rawConfigKey : undefined;
    byId.set(id, {
      id,
      name: typeof config?.name === "string" && config.name ? config.name : id,
      description: "Custom OpenAI-compatible endpoint.",
      kind: "custom",
      configured: source !== "none",
      source,
      envVars: [],
      envConfigured,
      envVar: envVar || undefined,
      ...(missingEnvVar ? { missingEnvVar } : {}),
      baseUrl: typeof config?.baseUrl === "string" ? config.baseUrl : undefined,
      api: typeof config?.api === "string" ? config.api : "openai-completions",
      keyMasked: hasStoredKey ? maskKey(storedKey) : configKey === "literal" && rawConfigKey && rawConfigKey !== "local" ? maskKey(rawConfigKey) : undefined,
      stored: hasStoredKey || oauth,
      local: typeof config?.baseUrl === "string" ? isLocalHost(config.baseUrl) : false,
      requiresKey: false,
      preset: false,
      models,
    });
  }

  const providers = Array.from(byId.values()).sort((a, b) => {
    if (a.configured !== b.configured) return a.configured ? -1 : 1;
    if (a.preset !== b.preset) return a.preset ? -1 : 1;
    const orderA = PROVIDER_PRESETS.findIndex((item) => item.id === a.id);
    const orderB = PROVIDER_PRESETS.findIndex((item) => item.id === b.id);
    if (orderA !== orderB && orderA >= 0 && orderB >= 0) return orderA - orderB;
    return a.name.localeCompare(b.name);
  });

  return {
    providers,
    defaultProvider: typeof piSettings.defaultProvider === "string" ? piSettings.defaultProvider : null,
    defaultModel: typeof piSettings.defaultModel === "string" ? piSettings.defaultModel : null,
    authPath: authPath(options.agentDir),
    modelsPath: modelsPath(options.agentDir),
  };
}

function resolveTestContext(input: ProviderTestInput, options: ProviderRuntimeOptions) {
  const env = options.env || process.env;
  const preset = input.providerId ? resolvePreset(input.providerId) : undefined;
  const auth = readJsonObject(authPath(options.agentDir));
  const modelsJson = readModelsObject(modelsPath(options.agentDir));
  const configuredProviders: Record<string, any> = isPlainRecord(modelsJson.providers)
    ? (modelsJson.providers as Record<string, any>)
    : {};
  const config = input.providerId ? configuredProviders[input.providerId] : undefined;
  const credential = input.providerId ? auth[input.providerId] : undefined;
  const baseUrl = normalizeBaseUrl(input.baseUrl || (typeof config?.baseUrl === "string" ? config.baseUrl : "") || preset?.baseUrl || "");
  const api = input.api || (typeof config?.api === "string" ? config.api : "") || preset?.api || "openai-completions";
  const mode = input.mode;
  const clearStored = input.clearApiKey === true;
  const allowStoredKey = mode !== "env" && !clearStored;
  const enteredKey = typeof input.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : typeof input.token === "string" ? input.token.trim() : "";
  let key = mode === "env" ? "" : enteredKey;
  if (!key && allowStoredKey && credential?.type === "api_key" && typeof credential.key === "string" && credential.key !== "local") {
    key = credential.key;
  }
  const rawConfigKey = typeof config?.apiKey === "string" ? config.apiKey.trim() : "";
  if (!key && allowStoredKey && rawConfigKey && !rawConfigKey.startsWith("$") && !rawConfigKey.startsWith("!") && rawConfigKey !== "local") {
    key = rawConfigKey;
  }
  // Env lookup is only for explicit env mode or the detect flow (no mode).
  // api_key/custom/local modes must never silently borrow an environment key.
  const allowEnvLookup = mode === "env" || !mode;
  const explicitEnv = typeof input.envVar === "string" ? input.envVar.trim() : "";
  const configEnvVar = configEnvVarName(config);
  let missingEnvVar = "";
  if (!key && allowEnvLookup) {
    if (explicitEnv) {
      // An explicitly named variable is authoritative; never fall back to preset vars.
      if (env[explicitEnv]) key = String(env[explicitEnv]);
      else missingEnvVar = explicitEnv;
    } else if (configEnvVar) {
      if (env[configEnvVar]) key = String(env[configEnvVar]);
      else missingEnvVar = configEnvVar;
    } else if (isEnvReferenceValue(rawConfigKey)) {
      missingEnvVar = rawConfigKey;
    } else {
      for (const name of preset?.envVars || []) {
        if (env[name]) {
          key = String(env[name]);
          break;
        }
      }
    }
  }
  const local = Boolean(preset?.local) || isLocalHost(baseUrl);
  return { preset, baseUrl, api, key, local, missingEnvVar, envConfigured: envConfiguredFor(preset, env) };
}

function extractModelIds(payload: any): ProviderModelInfo[] {
  const out: ProviderModelInfo[] = [];
  const seen = new Set<string>();
  const push = (id: any, name?: any) => {
    let value = String(id || "").trim();
    if (value.startsWith("models/")) value = value.slice("models/".length);
    if (!value || value.length > 200 || seen.has(value)) return;
    seen.add(value);
    const resolution = detectModelModalities(value, name && typeof name === "string" ? { name } : undefined);
    out.push({
      id: value,
      ...(name && typeof name === "string" ? { name: name.slice(0, 120) } : {}),
      modalities: resolution.modalities,
      modalitiesSource: resolution.source,
    });
  };
  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (typeof item === "string") push(item);
      else if (item && typeof item === "object") push(item.id || item.name, item.name || item.display_name);
    }
    return out;
  }
  if (Array.isArray(payload?.data)) return extractModelIds(payload.data);
  if (Array.isArray(payload?.models)) return extractModelIds(payload.models);
  return out;
}

export async function testProvider(options: ProviderRuntimeOptions, input: ProviderTestInput): Promise<ProviderTestResult> {
  const started = Date.now();
  let key = "";
  try {
    const context = resolveTestContext(input, options);
    key = context.key;
    const { preset, baseUrl, api, local, missingEnvVar } = context;
    if (!baseUrl) return { ok: false, latencyMs: Date.now() - started, models: [], error: "Base URL is required" };
    const style = preset?.testStyle || (api === "anthropic-messages" ? "anthropic" : api === "google-generative-ai" ? "google" : "openai");
    if (!key && missingEnvVar) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        models: [],
        error: `Environment variable ${missingEnvVar} is not set`,
        hint: `Set ${missingEnvVar} in the environment, or enter an API key instead.`,
      };
    }
    if (!key && !local) {
      return { ok: false, latencyMs: Date.now() - started, models: [], error: "API key is required" };
    }
    const headers: Record<string, string> = { Accept: "application/json" };
    let url = `${baseUrl}/models`;
    if (style === "anthropic") {
      if (key) headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
    } else if (style === "google") {
      if (key) url += `?key=${encodeURIComponent(key)}`;
    } else if (key) {
      headers.Authorization = `Bearer ${key}`;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
    const fetchImpl = options.fetchImpl || fetch;
    let response: Response;
    try {
      response = await fetchImpl(url, { method: "GET", headers, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
    const raw = await response.text().catch(() => "");
    let parsed: any = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const detail = typeof parsed?.error === "string" ? parsed.error : typeof parsed?.error?.message === "string" ? parsed.error.message : raw;
      return {
        ok: false,
        status: response.status,
        latencyMs: Date.now() - started,
        models: [],
        error: redactError(`${response.status} ${response.statusText}: ${detail || "request failed"}`, key),
        hint:
          response.status === 404
            ? "Models endpoint not found. For custom endpoints, save a model ID manually."
            : response.status === 401 || response.status === 403
              ? "Check the API key or choose the env-var mode."
              : response.status === 429
                ? "Rate limited; try again later."
                : undefined,
      };
    }
    const models = extractModelIds(parsed).slice(0, 200);
    return { ok: true, status: response.status, latencyMs: Date.now() - started, models };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      latencyMs: Date.now() - started,
      models: [],
      error: redactError(message.toLowerCase().includes("abort") ? "Connection timed out" : message, key),
      hint: "Check the base URL, network and API key.",
    };
  }
}

export async function saveProviderConfig(options: ProviderRuntimeOptions, input: ProviderSaveInput): Promise<ProviderSaveResult> {
  const providerId = String(input?.providerId || "").trim();
  if (!PROVIDER_ID_RE.test(providerId)) throw new Error("Provider id must be lowercase letters, digits, dot, dash or underscore");
  const preset = resolvePreset(providerId);
  if (!preset && !providerId.startsWith("custom") && providerId !== "custom") {
    // Allow user-selected custom ids only when an explicit baseUrl is provided.
    if (!input.baseUrl) throw new Error("Unknown provider id; choose a preset or provide a custom endpoint base URL");
  }
  const mode: ProviderAuthMode = input.mode || (preset?.local ? "local" : "api_key");
  const env = options.env || process.env;
  const apiKey = String(input.apiKey || input.token || "").trim();
  const clearApiKey = input.clearApiKey === true;
  const authFile = authPath(options.agentDir);
  const modelsFile = modelsPath(options.agentDir);
  // Fail closed before any mutation if a target store is corrupt/oversized/misshapen.
  const existingAuth = readJsonObject(authFile);
  const modelsJsonPre = readModelsObject(modelsFile);
  const piSettingsPre = getPiSettings(options.agentDir);
  const preEntryRaw = isPlainRecord(modelsJsonPre.providers) ? modelsJsonPre.providers[providerId] : undefined;
  const preEntry = isPlainRecord(preEntryRaw) ? preEntryRaw : undefined;
  const existingConfigEnvVar = configEnvVarName(preEntry);
  const inputEnvVar = typeof input.envVar === "string" ? input.envVar.trim() : "";
  const envVar = String(inputEnvVar || existingConfigEnvVar || preset?.envVars?.[0] || "").trim();
  const existingRawKey = existingAuth[providerId]?.type === "api_key" && typeof existingAuth[providerId].key === "string" ? existingAuth[providerId].key : "";
  const existingStoredKey = existingRawKey && existingRawKey !== "local" ? existingRawKey : "";
  if (mode === "api_key" && !apiKey && (clearApiKey || !existingStoredKey)) throw new Error("API key is required");
  if (mode === "env" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envVar)) throw new Error("Environment variable name is invalid");
  const hasExplicitBaseUrl = typeof input.baseUrl === "string";
  const explicitBaseValue = hasExplicitBaseUrl ? String(input.baseUrl).trim() : undefined;
  const rawBaseUrl = hasExplicitBaseUrl && explicitBaseValue ? explicitBaseValue : preset?.baseUrl || "";
  const baseUrl = rawBaseUrl ? normalizeBaseUrl(rawBaseUrl) : "";
  const customish = !preset || preset.kind === "custom" || preset.kind === "local" || preset.local;
  if (customish && !baseUrl) throw new Error("Base URL is required for custom and local providers");
  const hasExplicitApi = typeof input.api === "string";
  const explicitApiValue = hasExplicitApi ? String(input.api).trim() : undefined;
  const api = explicitApiValue || preset?.api || "openai-completions";
  const rawModelsInput = input.models !== undefined ? input.models : preEntry?.models;
  const models = mergeModelDefs(rawModelsInput, preEntry, { storedInput: input.models === undefined });
  if (customish && models.length === 0) {
    throw new Error("At least one model id is required for custom and local providers");
  }
  const requestedModel = input.setDefault && input.defaultModel && input.defaultModel.trim() ? input.defaultModel.trim() : "";
  if (requestedModel && customish && !models.some((model) => model.id === requestedModel)) {
    throw new Error(`Unknown model: ${requestedModel} for provider ${providerId}`);
  }

  await withAuthFileLock(authFile, async () => {
    const auth = readJsonObject(authFile);
    if (mode === "env") {
      delete auth[providerId];
    } else if (mode === "api_key") {
      const nextKey = apiKey || existingStoredKey;
      if (nextKey) auth[providerId] = { type: "api_key", key: nextKey };
    } else {
      // Custom endpoints and local servers may be keyless; a blank key keeps a stored one unless explicitly cleared.
      if (apiKey) auth[providerId] = { type: "api_key", key: apiKey };
      else if (!clearApiKey && existingStoredKey) auth[providerId] = { type: "api_key", key: existingStoredKey };
      else auth[providerId] = { type: "api_key", key: "local" };
    }
    writeAuthFileContents(authFile, auth);
  });

  let effectiveModels = models;
  await withFileLock(modelsFile, async () => {
    const modelsJson = readModelsObject(modelsFile);
    if (!isPlainRecord(modelsJson.providers)) modelsJson.providers = {};
    if (!modelsJson.$schema) modelsJson.$schema = "https://pi.dev/schemas/models.schema.json";
    const existingRaw = modelsJson.providers[providerId];
    const existing = isPlainRecord(existingRaw) ? existingRaw : {};
    const existingKeysPresent = Object.keys(existing).length > 0;
    const next: Record<string, any> = { ...existing };
    if (input.name) next.name = input.name.trim().slice(0, 120);
    else if (!next.name && preset) next.name = preset.name;
    if (customish) {
      const lockedRawModels = input.models !== undefined ? input.models : existing.models;
      const lockedModels = mergeModelDefs(lockedRawModels, existing, { storedInput: input.models === undefined });
      if (lockedModels.length === 0) throw new Error("At least one model id is required for custom and local providers");
      effectiveModels = lockedModels;
      next.baseUrl = baseUrl;
      next.api = api;
      next.models = lockedModels.map((model) => modelDefToConfig(model, providerId));
      if (mode === "env" && envVar) next.apiKey = `$${envVar}`;
      else delete next.apiKey;
      modelsJson.providers[providerId] = next;
      writeJsonAtomic(modelsFile, modelsJson, 0o600);
    } else {
      let touched = false;
      if (input.name) next.name = input.name.trim().slice(0, 120);
      else if (existingKeysPresent && !next.name && preset) next.name = preset.name;
      if (hasExplicitBaseUrl) {
        if (explicitBaseValue && baseUrl && baseUrl !== preset?.baseUrl) {
          if (next.baseUrl !== baseUrl) touched = true;
          next.baseUrl = baseUrl;
        } else if ("baseUrl" in next) {
          delete next.baseUrl;
          touched = true;
        }
      }
      if (hasExplicitApi) {
        if (explicitApiValue && explicitApiValue !== (preset?.api || "")) {
          if (next.api !== explicitApiValue) touched = true;
          next.api = explicitApiValue;
        } else if ("api" in next) {
          delete next.api;
          touched = true;
        }
      }
      if (mode === "env" && envVar) {
        if (next.apiKey !== `$${envVar}`) touched = true;
        next.apiKey = `$${envVar}`;
      } else if (next.apiKey && String(next.apiKey).startsWith("$")) {
        delete next.apiKey;
        touched = true;
      }
      if (touched || existingKeysPresent || mode === "env") {
        if (Object.keys(next).length > 0) modelsJson.providers[providerId] = next;
        else delete modelsJson.providers[providerId];
        writeJsonAtomic(modelsFile, modelsJson, 0o600);
      }
    }
  });

  let defaultProvider: string | null = null;
  let defaultModel: string | null = null;
  if (input.setDefault) {
    const knownModelIds = customish ? effectiveModels.map((model) => model.id) : providerModelsFromConfig(providerId, preEntry).map((model) => model.id);
    let resolvedModel: string | null = null;
    if (requestedModel) resolvedModel = requestedModel;
    else if (piSettingsPre.defaultProvider === providerId && piSettingsPre.defaultModel && (knownModelIds.length === 0 || knownModelIds.includes(piSettingsPre.defaultModel))) {
      resolvedModel = piSettingsPre.defaultModel;
    } else if (piSettingsPre.defaultModel && knownModelIds.includes(piSettingsPre.defaultModel)) {
      resolvedModel = piSettingsPre.defaultModel;
    } else if (knownModelIds.length > 0) {
      resolvedModel = knownModelIds[0];
    } else {
      resolvedModel = null;
    }
    const patch: Record<string, unknown> = { defaultProvider: providerId, defaultModel: resolvedModel };
    const next = applyPiSettings(options.agentDir, patch, {
      validateModel: (provider, model) => {
        if (provider !== providerId) return false;
        if (!customish) return true;
        return effectiveModels.some((item) => item.id === model);
      },
    });
    defaultProvider = next.defaultProvider;
    defaultModel = next.defaultModel || null;
  } else {
    const piSettings = getPiSettings(options.agentDir);
    defaultProvider = typeof piSettings.defaultProvider === "string" ? piSettings.defaultProvider : null;
    defaultModel = typeof piSettings.defaultModel === "string" ? piSettings.defaultModel : null;
  }

  const listed = listProviders(options).providers.find((item) => item.id === providerId);
  return {
    ok: true,
    providerId,
    defaultProvider,
    defaultModel,
    models: listed?.models?.length
      ? listed.models
      : effectiveModels.map((model) => providerModelInfoFromDef(model, providerId)),
    restartRequired: true,
  };
}

/**
 * Provider Hub v2: re-discover models for an already configured provider without
 * re-entering credentials. Custom/local provider models are persisted (merged
 * with previous metadata); built-in presets return the live list without
 * rewriting models.json.
 */
export async function refreshProviderModels(
  options: ProviderRuntimeOptions,
  providerIdInput: string,
  overrides: Partial<Pick<ProviderTestInput, "apiKey" | "baseUrl" | "api" | "envVar" | "mode">> = {},
): Promise<ProviderRefreshResult> {
  const providerId = String(providerIdInput || "").trim();
  if (!PROVIDER_ID_RE.test(providerId)) throw new Error("Invalid provider id");
  const listed = listProviders(options);
  const info = listed.providers.find((item) => item.id === providerId);
  if (!info) throw new Error(`Unknown provider: ${providerId}`);
  if (!info.configured) throw new Error(`Provider "${providerId}" is not configured; add credentials or a base URL first.`);
  const result = await testProvider(options, { providerId, ...overrides });
  if (!result.ok) {
    return { ok: false, providerId, models: [], persisted: false, latencyMs: result.latencyMs, error: result.error || "Connection failed", hint: result.hint };
  }
  if (!result.models.length) {
    return { ok: false, providerId, models: [], persisted: false, latencyMs: result.latencyMs, error: "Provider returned no models", hint: "Check that the endpoint exposes a /models listing or add model ids manually." };
  }
  const modelsFile = modelsPath(options.agentDir);
  const modelsJsonPre = readModelsObject(modelsFile);
  const preEntry = isPlainRecord(modelsJsonPre.providers) ? modelsJsonPre.providers[providerId] : undefined;
  const discovered = result.models.map((model) => ({ id: model.id, ...(model.name ? { name: model.name } : {}) }));
  let merged = mergeModelDefs(discovered, preEntry).map((def) => providerModelInfoFromDef(def, providerId));
  const preset = resolvePreset(providerId);
  const customish = !preset || preset.kind === "custom" || preset.kind === "local" || preset.local;
  let persisted = false;
  if (customish) {
    await withFileLock(modelsFile, async () => {
      const modelsJson = readModelsObject(modelsFile);
      if (!isPlainRecord(modelsJson.providers)) modelsJson.providers = {};
      if (!modelsJson.$schema) modelsJson.$schema = "https://pi.dev/schemas/models.schema.json";
      const existingRaw = modelsJson.providers[providerId];
      const existing = isPlainRecord(existingRaw) ? existingRaw : {};
      const next: Record<string, any> = { ...existing };
      if (!next.name) next.name = info.name || providerId;
      if (!next.baseUrl && (info.baseUrl || overrides.baseUrl)) next.baseUrl = info.baseUrl || overrides.baseUrl;
      if (!next.api) next.api = info.api || "openai-completions";
      const lockedModels = mergeModelDefs(discovered, existing);
      next.models = lockedModels.map((def) => modelDefToConfig(def, providerId));
      merged = lockedModels.map((def) => providerModelInfoFromDef(def, providerId));
      modelsJson.providers[providerId] = next;
      writeJsonAtomic(modelsFile, modelsJson, 0o600);
    });
    persisted = true;
  }
  return { ok: true, providerId, models: merged, persisted, latencyMs: result.latencyMs };
}

export async function removeProvider(options: ProviderRuntimeOptions, providerIdInput: string): Promise<ProviderRemoveResult> {
  const providerId = String(providerIdInput || "").trim();
  if (!PROVIDER_ID_RE.test(providerId)) throw new Error("Invalid provider id");
  const preset = resolvePreset(providerId);
  const authFile = authPath(options.agentDir);
  const modelsFile = modelsPath(options.agentDir);
  const settingsFile = settingsPath(options.agentDir);
  // Preflight every target store before removing anything.
  readJsonObject(authFile);
  if (existsSync(modelsFile)) readModelsObject(modelsFile);
  if (existsSync(settingsFile)) getPiSettings(options.agentDir);
  await withAuthFileLock(authFile, async () => {
    const auth = readJsonObject(authFile);
    if (providerId in auth) {
      delete auth[providerId];
      writeAuthFileContents(authFile, auth);
    }
  });
  const customish = !preset || preset.kind === "local" || preset.local;
  if (existsSync(modelsFile)) {
    await withFileLock(modelsFile, async () => {
      const modelsJson = readModelsObject(modelsFile);
      if (!isPlainRecord(modelsJson.providers)) return;
      const entry = modelsJson.providers[providerId];
      if (isPlainRecord(entry)) {
        if (customish) {
          delete modelsJson.providers[providerId];
        } else {
          delete entry.apiKey;
          delete entry.baseUrl;
          delete entry.api;
          if (Object.keys(entry).length === 0) delete modelsJson.providers[providerId];
        }
        if (Object.keys(modelsJson.providers).length === 0) delete modelsJson.providers;
        writeJsonAtomic(modelsFile, modelsJson, 0o600);
      }
    });
  }
  if (existsSync(settingsFile)) {
    mutatePiSettingsRaw(options.agentDir, (raw) => {
      if (raw.defaultProvider !== providerId) return null;
      const next = { ...raw };
      delete next.defaultProvider;
      delete next.defaultModel;
      return next;
    });
  }
  return { ok: true, providerId };
}

export function providerCatalog(): ProviderPreset[] {
  return PROVIDER_PRESETS.map((preset) => ({ ...preset, envVars: [...preset.envVars] }));
}
