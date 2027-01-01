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
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { applyPiSettings, getPiSettings, mutatePiSettingsRaw } from "./pi-settings.ts";
import { isPlainRecord, readJsonStore, withFileLockAsync } from "./safe-json-store.ts";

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
}

export interface ProviderModelInfo {
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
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
 * Inherited profile auth is a symlink to the base agent auth.json. Provider
 * saves/removes write through the link target atomically instead of replacing
 * the symlink with a regular file containing copies of every base secret.
 * This keeps a single shared credential store for inherited profiles.
 */
function resolveAuthWriteTarget(authFile: string): string {
  try {
    if (lstatSync(authFile).isSymbolicLink()) {
      const target = realpathSync(authFile);
      if (statSync(target).isFile()) return target;
    }
  } catch {
    // missing or unreadable link: fall back to direct path handling
  }
  return authFile;
}

async function withAuthFileLock<T>(authFile: string, fn: () => Promise<T> | T): Promise<T> {
  return await withFileLock(resolveAuthWriteTarget(authFile), fn);
}

function writeAuthFileContents(authFile: string, auth: Record<string, any>): void {
  const target = resolveAuthWriteTarget(authFile);
  writeJsonAtomic(target, auth, 0o600);
  try {
    chmodSync(target, 0o600);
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

function normalizeModels(input: any): ProviderModelDef[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: ProviderModelDef[] = [];
  for (const item of input.slice(0, 120)) {
    const id = String(typeof item === "string" ? item : item?.id || "").trim();
    if (!id || id.length > 200 || seen.has(id)) continue;
    seen.add(id);
    const def: ProviderModelDef = { id };
    if (item && typeof item === "object") {
      if (typeof item.name === "string" && item.name.trim()) def.name = item.name.trim().slice(0, 120);
      if (item.reasoning === true) def.reasoning = true;
      if (typeof item.contextWindow === "number" && item.contextWindow >= 1024) def.contextWindow = Math.floor(item.contextWindow);
      if (typeof item.maxTokens === "number" && item.maxTokens >= 128) def.maxTokens = Math.floor(item.maxTokens);
    }
    out.push(def);
  }
  return out;
}

function modelDefToConfig(def: ProviderModelDef): Record<string, any> {
  return {
    type: "chat",
    id: def.id,
    name: def.name || def.id,
    reasoning: Boolean(def.reasoning),
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: def.contextWindow || 128000,
    maxTokens: def.maxTokens || 16384,
  };
}

function envConfiguredFor(preset: ProviderPreset | undefined, env: Record<string, string | undefined>): string[] {
  if (!preset) return [];
  return preset.envVars.filter((name) => Boolean(env[name]));
}

function providerModelsFromConfig(entry: any): ProviderModelInfo[] {
  if (!Array.isArray(entry?.models)) return [];
  return entry.models
    .filter((item: any) => item && typeof item.id === "string")
    .map((item: any) => ({
      id: item.id,
      ...(item.name ? { name: item.name } : {}),
      ...(item.reasoning ? { reasoning: true } : {}),
      ...(typeof item.contextWindow === "number" ? { contextWindow: item.contextWindow } : {}),
    }));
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
  const modelsJson = readJsonObject(modelsPath(options.agentDir));
  const piSettings = getPiSettings(options.agentDir);
  const configuredProviders = modelsJson.providers && typeof modelsJson.providers === "object" ? modelsJson.providers : {};
  const byId = new Map<string, ProviderInfo>();

  const buildInfo = (preset: ProviderPreset): ProviderInfo => {
    const credential = auth[preset.id];
    const config = configuredProviders[preset.id];
    const envConfigured = envConfiguredFor(preset, env);
    const storedKey = credential?.type === "api_key" && typeof credential.key === "string" ? credential.key : "";
    const oauth = credential?.type === "oauth";
    const configKey = configKeyStatus(config, env);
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
    const models = providerModelsFromConfig(config);
    const localConfigPresent = Boolean(preset.local && config && typeof config === "object" && (config.baseUrl || models.length > 0));
    if (source === "none" && localConfigPresent) source = "config";
    const configured = source !== "none";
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
    const envConfigured = envVar && env[envVar] ? [envVar] : [];
    const models = providerModelsFromConfig(config);
    const configPresent = Boolean(config && typeof config === "object" && (config.baseUrl || models.length > 0));
    const source: ProviderSource = hasStoredKey ? "stored" : oauth ? "oauth" : configKey !== "none" ? "config" : configPresent ? "config" : "none";
    const rawConfigKey = typeof config?.apiKey === "string" ? config.apiKey.trim() : "";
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
  const modelsJson = readJsonObject(modelsPath(options.agentDir));
  const config = input.providerId && modelsJson.providers ? modelsJson.providers[input.providerId] : undefined;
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
  const allowEnvLookup = mode === "env" || !mode || (mode === "api_key" && Boolean(preset));
  if (!key && allowEnvLookup) {
    const explicitEnv = typeof input.envVar === "string" ? input.envVar.trim() : "";
    if (explicitEnv && env[explicitEnv]) key = String(env[explicitEnv]);
    if (!key) {
      const candidates = explicitEnv ? (preset?.envVars || []) : [configEnvVarName(config), ...(preset?.envVars || [])].filter(Boolean);
      for (const name of candidates) {
        if (env[name]) {
          key = String(env[name]);
          break;
        }
      }
    }
  }
  const local = Boolean(preset?.local) || isLocalHost(baseUrl);
  return { preset, baseUrl, api, key, local, envConfigured: envConfiguredFor(preset, env) };
}

function extractModelIds(payload: any): ProviderModelInfo[] {
  const out: ProviderModelInfo[] = [];
  const seen = new Set<string>();
  const push = (id: any, name?: any) => {
    let value = String(id || "").trim();
    if (value.startsWith("models/")) value = value.slice("models/".length);
    if (!value || value.length > 200 || seen.has(value)) return;
    seen.add(value);
    out.push({ id: value, ...(name && typeof name === "string" ? { name: name.slice(0, 120) } : {}) });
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
    const { preset, baseUrl, api, local } = context;
    if (!baseUrl) return { ok: false, latencyMs: Date.now() - started, models: [], error: "Base URL is required" };
    const style = preset?.testStyle || (api === "anthropic-messages" ? "anthropic" : api === "google-generative-ai" ? "google" : "openai");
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
  const envVar = String(input.envVar || preset?.envVars?.[0] || "").trim();
  const apiKey = String(input.apiKey || input.token || "").trim();
  const clearApiKey = input.clearApiKey === true;
  const existingAuth = readJsonObject(authPath(options.agentDir));
  const modelsFile = modelsPath(options.agentDir);
  // Fail closed before any mutation if a target store is corrupt/oversized.
  readJsonObject(modelsFile);
  getPiSettings(options.agentDir);
  const existingRawKey = existingAuth[providerId]?.type === "api_key" && typeof existingAuth[providerId].key === "string" ? existingAuth[providerId].key : "";
  const existingStoredKey = existingRawKey && existingRawKey !== "local" ? existingRawKey : "";
  if (mode === "api_key" && !apiKey && (clearApiKey || !existingStoredKey)) throw new Error("API key is required");
  if (mode === "env" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envVar)) throw new Error("Environment variable name is invalid");
  const rawBaseUrl = input.baseUrl || preset?.baseUrl || "";
  const baseUrl = rawBaseUrl ? normalizeBaseUrl(rawBaseUrl) : "";
  const isCustomConfig = !preset || preset.kind === "custom" || preset.kind === "local" || preset.local;
  if (isCustomConfig && !baseUrl) throw new Error("Base URL is required for custom and local providers");
  const api = input.api || preset?.api || "openai-completions";
  const models = normalizeModels(input.models);
  if (isCustomConfig && models.length === 0 && preset?.kind !== "builtin" && preset?.kind !== "gateway") {
    throw new Error("At least one model id is required for custom and local providers");
  }

  const authFile = authPath(options.agentDir);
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

  await withFileLock(modelsFile, async () => {
    const modelsJson = readJsonObject(modelsFile);
    if (!modelsJson.providers || typeof modelsJson.providers !== "object") modelsJson.providers = {};
    if (!modelsJson.$schema) modelsJson.$schema = "https://pi.dev/schemas/models.schema.json";
    const existing = modelsJson.providers[providerId] && typeof modelsJson.providers[providerId] === "object" ? modelsJson.providers[providerId] : {};
    const existingKeysPresent = Object.keys(existing).length > 0;
    const next: Record<string, any> = { ...existing };
    if (input.name) next.name = input.name.trim().slice(0, 120);
    else if (!next.name && preset) next.name = preset.name;
    const customish = !preset || preset.kind === "custom" || preset.kind === "local" || preset.local;
    if (customish) {
      next.baseUrl = baseUrl;
      next.api = api;
      next.models = models.map(modelDefToConfig);
      if (mode === "env" && envVar) next.apiKey = `$${envVar}`;
      else delete next.apiKey;
      modelsJson.providers[providerId] = next;
      writeJsonAtomic(modelsFile, modelsJson, 0o600);
    } else if (existingKeysPresent || (input.baseUrl && baseUrl && baseUrl !== preset?.baseUrl) || input.api || mode === "env") {
      const hadOwn = Object.keys(existing).length > 0;
      if (hadOwn && !next.name && preset) next.name = preset.name;
      if (input.baseUrl && baseUrl && baseUrl !== preset?.baseUrl) next.baseUrl = baseUrl;
      if (input.api) next.api = api;
      if (mode === "env" && envVar) next.apiKey = `$${envVar}`;
      else if (next.apiKey && String(next.apiKey).startsWith("$") && mode === "api_key") delete next.apiKey;
      if (Object.keys(next).length > 0) modelsJson.providers[providerId] = next;
      writeJsonAtomic(modelsFile, modelsJson, 0o600);
    }
  });

  let defaultProvider: string | null = null;
  let defaultModel: string | null = null;
  if (input.setDefault) {
    const patch: Record<string, unknown> = { defaultProvider: providerId };
    if (input.defaultModel && input.defaultModel.trim()) patch.defaultModel = input.defaultModel.trim();
    const next = applyPiSettings(options.agentDir, patch);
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
    models: listed?.models?.length ? listed.models : models.map((model) => ({ id: model.id, ...(model.name ? { name: model.name } : {}), ...(model.reasoning ? { reasoning: true } : {}), ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}) })),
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
  const existingById = new Map(info.models.map((model) => [model.id, model]));
  const merged: ProviderModelInfo[] = result.models.map((model) => {
    const old = existingById.get(model.id);
    return {
      id: model.id,
      ...(model.name || old?.name ? { name: model.name || old?.name } : {}),
      ...(model.reasoning || old?.reasoning ? { reasoning: true } : {}),
      ...(model.contextWindow || old?.contextWindow ? { contextWindow: model.contextWindow || old?.contextWindow } : {}),
    };
  });
  const preset = resolvePreset(providerId);
  const customish = !preset || preset.kind === "custom" || preset.kind === "local" || preset.local;
  let persisted = false;
  if (customish) {
    const modelsFile = modelsPath(options.agentDir);
    await withFileLock(modelsFile, async () => {
      const modelsJson = readJsonObject(modelsFile);
      if (!modelsJson.providers || typeof modelsJson.providers !== "object") modelsJson.providers = {};
      if (!modelsJson.$schema) modelsJson.$schema = "https://pi.dev/schemas/models.schema.json";
      const existing = modelsJson.providers[providerId] && typeof modelsJson.providers[providerId] === "object" ? modelsJson.providers[providerId] : {};
      const next: Record<string, any> = { ...existing };
      if (!next.name) next.name = info.name || providerId;
      if (!next.baseUrl && (info.baseUrl || overrides.baseUrl)) next.baseUrl = info.baseUrl || overrides.baseUrl;
      if (!next.api) next.api = info.api || "openai-completions";
      next.models = normalizeModels(merged).map(modelDefToConfig);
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
  if (existsSync(modelsFile)) readJsonObject(modelsFile);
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
      const modelsJson = readJsonObject(modelsFile);
      const entry = modelsJson.providers && typeof modelsJson.providers === "object" ? modelsJson.providers[providerId] : undefined;
      if (entry && typeof entry === "object") {
        if (customish) {
          delete modelsJson.providers[providerId];
        } else {
          delete entry.apiKey;
          delete entry.baseUrl;
          delete entry.api;
          if (Object.keys(entry).length === 0) delete modelsJson.providers[providerId];
        }
        if (modelsJson.providers && Object.keys(modelsJson.providers).length === 0) delete modelsJson.providers;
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
