/**
 * providers — Provider Hub backend: presets, credential storage, masked API,
 * local/custom endpoints, defaults, locking, removal and connection test.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, readFileSync, statSync, existsSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

await build({
  entryPoints: ["electron/providers.ts"],
  bundle: true,
  format: "esm",
  outfile: "/tmp/providers-mod.mjs",
  platform: "node",
});
const mod = await import(pathToFileURL("/tmp/providers-mod.mjs").href);
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-providers-"));
const agentDir = path.join(tmp, "agent");
const env = { OLLAMA_API_KEY: "", OPENROUTER_API_KEY: "env-openrouter-secret-key" };
const SECRET = "sk-test-secret-1234567890abcdef";

const catalog = mod.providerCatalog();
assert(catalog.length >= 20, "catalog has presets");
assert(catalog.some((p) => p.id === "openai" && p.kind === "builtin"), "openai preset");
assert(catalog.some((p) => p.id === "openrouter" && p.kind === "gateway"), "openrouter gateway preset");
assert(catalog.some((p) => p.kind === "local" && p.local), "local presets present");
for (const preset of catalog) {
  assert(typeof preset.name === "string" && preset.name.length > 0, "preset name");
  assert(typeof preset.description === "string" && preset.description.length > 0, "preset description");
}

let list = mod.listProviders({ agentDir, env });
assert(list.providers.length >= catalog.length, "list includes presets");
assert(list.providers.filter((p) => p.configured).every((p) => p.source === "env"), "only env-detected providers configured initially");
const envOpenrouter = list.providers.find((p) => p.id === "openrouter");
assert(envOpenrouter.envConfigured.includes("OPENROUTER_API_KEY") && envOpenrouter.configured && envOpenrouter.source === "env", "env detection marked configured");

// Save OpenAI API key
const saved = await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "openai", mode: "api_key", apiKey: SECRET, defaultModel: "gpt-5.2", setDefault: true },
);
assert(saved.ok && saved.restartRequired === true, "save returns ok + restartRequired");
assert(saved.defaultProvider === "openai" && saved.defaultModel === "gpt-5.2", "default set");
const authFile = path.join(agentDir, "auth.json");
const auth = JSON.parse(readFileSync(authFile, "utf8"));
assert(auth.openai?.type === "api_key" && auth.openai.key === SECRET, "key stored in auth.json");
assert((statSync(authFile).mode & 0o777) === 0o600, "auth.json mode 0600");
const settings = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
assert(settings.defaultProvider === "openai" && settings.defaultModel === "gpt-5.2", "settings defaults");

list = mod.listProviders({ agentDir, env });
const publicJson = JSON.stringify(list);
assert(!publicJson.includes(SECRET), "secret never exposed in public list");
const openai = list.providers.find((p) => p.id === "openai");
assert(openai.configured && openai.source === "stored" && openai.keyMasked && openai.keyMasked.startsWith("••••"), "masked key status");
assert(list.defaultProvider === "openai" && list.defaultModel === "gpt-5.2", "list reports defaults");

// Test connection (stored key) with mock fetch
let seenAuth = "";
let seenUrl = "";
const fetchImpl = async (url, init) => {
  seenUrl = String(url);
  seenAuth = String(init?.headers?.Authorization || "");
  return new Response(JSON.stringify({ data: [{ id: "gpt-5.2" }, { id: "gpt-5.2-mini", name: "Mini" }] }), { status: 200, headers: { "content-type": "application/json" } });
};
const test = await mod.testProvider({ agentDir, env, fetchImpl }, { providerId: "openai" });
assert(test.ok && test.models.length === 2 && test.models[0].id === "gpt-5.2", "test returns models");
assert(seenUrl === "https://api.openai.com/v1/models", "test hits /models");
assert(seenAuth === `Bearer ${SECRET}`, "test uses stored key header");

// Failing test redacts key and gives hint
const failFetch = async () => new Response(JSON.stringify({ error: { message: `bad key ${SECRET}` } }), { status: 401, statusText: "Unauthorized" });
const failed = await mod.testProvider({ agentDir, env, fetchImpl: failFetch }, { providerId: "openai" });
assert(!failed.ok && failed.status === 401, "failed test status");
assert(!JSON.stringify(failed).includes(SECRET), "failed test redacts key");
assert(failed.hint && /API key/.test(failed.hint), "failed test hint");

// Edit existing key: blank keeps stored key
await mod.saveProviderConfig({ agentDir, env }, { providerId: "openai", mode: "api_key", apiKey: "", defaultModel: "gpt-5.2" });
assert(JSON.parse(readFileSync(authFile, "utf8")).openai.key === SECRET, "blank edit keeps key");

// Env mode for OpenRouter
await mod.saveProviderConfig({ agentDir, env }, { providerId: "openrouter", mode: "env", envVar: "OPENROUTER_API_KEY" });
const modelsJson = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
assert(modelsJson.providers.openrouter.apiKey === "$OPENROUTER_API_KEY", "env mode stored in models.json");
assert(!("openrouter" in JSON.parse(readFileSync(authFile, "utf8"))), "env mode writes no auth entry");
list = mod.listProviders({ agentDir, env });
assert(list.providers.find((p) => p.id === "openrouter").configured, "env provider configured");
assert(list.providers.find((p) => p.id === "openrouter").source === "env", "env source");

// Custom endpoint save
const custom = await mod.saveProviderConfig(
  { agentDir, env },
  {
    providerId: "custom-vllm",
    name: "Local vLLM",
    mode: "local",
    baseUrl: "http://127.0.0.1:8000/v1/",
    api: "openai-completions",
    models: [{ id: "qwen-coder", name: "Qwen Coder", reasoning: true, contextWindow: 32768, maxTokens: 8192 }],
    defaultModel: "qwen-coder",
    setDefault: true,
  },
);
assert(custom.ok && custom.defaultProvider === "custom-vllm", "custom saved as default");
const models2 = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
assert(models2.providers["custom-vllm"].baseUrl === "http://127.0.0.1:8000/v1", "base URL normalized");
assert(models2.providers["custom-vllm"].models[0].id === "qwen-coder", "model saved");
assert(models2.providers["custom-vllm"].models[0].name === "Qwen Coder", "model name saved");
assert(models2.providers["custom-vllm"].models[0].contextWindow === 32768, "context window saved");
assert(models2.providers["custom-vllm"].models[0].maxTokens === 8192, "maxTokens saved");
list = mod.listProviders({ agentDir, env });
const customInfo = list.providers.find((p) => p.id === "custom-vllm");
assert(customInfo && customInfo.kind === "custom" && customInfo.configured && customInfo.local, "custom listed");
assert(customInfo.models.some((m) => m.id === "qwen-coder"), "custom model listed");
const customModelInfo = customInfo.models.find((m) => m.id === "qwen-coder");
assert(customModelInfo.name === "Qwen Coder" && customModelInfo.reasoning === true && customModelInfo.contextWindow === 32768 && customModelInfo.maxTokens === 8192, "listed model exposes full metadata incl maxTokens");

// PROV-1: server-side merge keeps metadata when edit sends ids only; save without models keeps catalog.
await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "custom-vllm", mode: "local", baseUrl: "http://127.0.0.1:8000/v1", api: "openai-completions", models: [{ id: "qwen-coder" }] },
);
let mergedModelJson = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
let mergedModel = mergedModelJson.providers["custom-vllm"].models[0];
assert(mergedModel.name === "Qwen Coder" && mergedModel.reasoning === true && mergedModel.contextWindow === 32768 && mergedModel.maxTokens === 8192, "save merges omitted model metadata by id");
await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "custom-vllm", mode: "local", baseUrl: "http://127.0.0.1:8000/v1", api: "openai-completions" },
);
mergedModelJson = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
mergedModel = mergedModelJson.providers["custom-vllm"].models[0];
assert(mergedModelJson.providers["custom-vllm"].models.length === 1 && mergedModel.name === "Qwen Coder" && mergedModel.reasoning === true && mergedModel.contextWindow === 32768 && mergedModel.maxTokens === 8192, "save without models preserves model metadata and maxTokens");

// Custom test (no key, localhost allowed)
let localTestHeaders = {};
const localFetch = async (url, init) => {
  assert(String(url) === "http://127.0.0.1:8000/v1/models", "custom test URL");
  localTestHeaders = init?.headers || {};
  return new Response(JSON.stringify({ data: [{ id: "qwen-coder" }] }), { status: 200 });
};
const localTest = await mod.testProvider({ agentDir, env, fetchImpl: localFetch }, { providerId: "custom-vllm" });
assert(localTest.ok && localTest.models[0].id === "qwen-coder", "custom test ok");
assert(!localTestHeaders.Authorization, "keyless local custom endpoint sends no dummy bearer");

// Anthropic style header test
await mod.saveProviderConfig({ agentDir, env }, { providerId: "anthropic", mode: "api_key", apiKey: "sk-ant-secret-key-1234567890" });
let seenHeaders = {};
await mod.testProvider(
  { agentDir, env, fetchImpl: async (_url, init) => { seenHeaders = init?.headers || {}; return new Response(JSON.stringify({ data: [{ id: "models/claude-x" }] }), { status: 200 }); } },
  { providerId: "anthropic" },
);
assert(seenHeaders["x-api-key"] === "sk-ant-secret-key-1234567890" && seenHeaders["anthropic-version"] === "2023-06-01", "anthropic headers");
assert(!JSON.stringify(seenHeaders).includes("Bearer"), "anthropic no bearer");

// Concurrent saves use lock and keep both providers
await Promise.all([
  mod.saveProviderConfig({ agentDir, env }, { providerId: "groq", mode: "api_key", apiKey: "gsk-groq-secret-123456789" }),
  mod.saveProviderConfig({ agentDir, env }, { providerId: "deepseek", mode: "api_key", apiKey: "sk-deepseek-secret-123456" }),
]);
const authAfter = JSON.parse(readFileSync(authFile, "utf8"));
assert(authAfter.groq && authAfter.deepseek && authAfter.openai, "concurrent writes preserved all keys");
assert((statSync(authFile).mode & 0o777) === 0o600, "auth mode stays 0600 after concurrent writes");

// Provider Hub v2: refresh models (custom persists + preserves metadata; preset not persisted)
const refreshFetch = async (url) => {
  assert(String(url) === "http://127.0.0.1:8000/v1/models", "refresh custom URL");
  return new Response(JSON.stringify({ data: [{ id: "qwen-coder" }, { id: "qwen-max", name: "Qwen Max", contextWindow: 131072 }] }), { status: 200 });
};
const refreshed = await mod.refreshProviderModels({ agentDir, env, fetchImpl: refreshFetch }, "custom-vllm");
assert(refreshed.ok && refreshed.persisted && refreshed.models.length === 2, "refresh custom discovers and persists");
const refreshedCoder = refreshed.models.find((m) => m.id === "qwen-coder");
assert(refreshedCoder.contextWindow === 32768 && refreshedCoder.reasoning === true && refreshedCoder.name === "Qwen Coder" && refreshedCoder.maxTokens === 8192, "refresh preserves existing model metadata incl maxTokens");
assert(refreshed.models.some((m) => m.id === "qwen-max" && m.name === "Qwen Max"), "refresh adds new models");
const modelsRefresh = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
const persistedCoder = modelsRefresh.providers["custom-vllm"].models.find((m) => m.id === "qwen-coder");
assert(persistedCoder.maxTokens === 8192 && persistedCoder.name === "Qwen Coder", "refresh persists maxTokens/metadata");
assert(modelsRefresh.providers["custom-vllm"].models.length === 2 && modelsRefresh.providers["custom-vllm"].baseUrl === "http://127.0.0.1:8000/v1", "refresh writes models.json");
const refreshedPreset = await mod.refreshProviderModels({ agentDir, env, fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "gpt-5.2" }, { id: "gpt-5.3" }] }), { status: 200 }) }, "openai");
assert(refreshedPreset.ok && refreshedPreset.persisted === false && refreshedPreset.models.length === 2, "preset refresh returns live list without rewriting models.json");
assert(!JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8")).providers.openai?.models, "preset models.json untouched by refresh");
let refreshThrew = false;
try { await mod.refreshProviderModels({ agentDir, env }, "mistral"); } catch { refreshThrew = true; }
assert(refreshThrew, "refresh rejects unconfigured provider");
const refreshFail = await mod.refreshProviderModels({ agentDir, env, fetchImpl: async () => new Response(JSON.stringify({ error: { message: "nope" } }), { status: 401 }) }, "openai");
assert(!refreshFail.ok && refreshFail.error && !JSON.stringify(refreshFail).includes(SECRET), "refresh failure redacts secrets");

// Remove provider deletes creds and clears default
await mod.removeProvider({ agentDir, env }, "custom-vllm");
list = mod.listProviders({ agentDir, env });
assert(!list.providers.some((p) => p.id === "custom-vllm" && p.configured), "custom removed");
assert(!list.defaultProvider, "default cleared when removing default provider");
const models3 = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
assert(!models3.providers?.["custom-vllm"], "models entry removed");

// Custom endpoint token: write-only auth.json persistence, masking, Bearer/protocol auth, replace & clear
const CUSTOM_SECRET = "sk-custom-endpoint-secret-1234567890";
const customToken = await mod.saveProviderConfig(
  { agentDir, env },
  {
    providerId: "custom-cloud",
    name: "Custom Cloud",
    mode: "custom",
    baseUrl: "https://api.custom.example/v1/",
    api: "openai-completions",
    apiKey: CUSTOM_SECRET,
    models: [{ id: "cloud-model" }],
  },
);
assert(customToken.ok && customToken.providerId === "custom-cloud", "custom token endpoint saved");
const authCustom = JSON.parse(readFileSync(authFile, "utf8"));
assert(authCustom["custom-cloud"]?.type === "api_key" && authCustom["custom-cloud"]?.key === CUSTOM_SECRET, "custom token stored in auth.json");
assert((statSync(authFile).mode & 0o777) === 0o600, "auth.json stays 0600 with custom token");
const modelsCustom = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
assert(modelsCustom.providers["custom-cloud"].baseUrl === "https://api.custom.example/v1", "custom token base URL normalized");
assert(!JSON.stringify(modelsCustom).includes(CUSTOM_SECRET), "custom token not written to models.json");
list = mod.listProviders({ agentDir, env });
const customTokenInfo = list.providers.find((p) => p.id === "custom-cloud");
assert(customTokenInfo && customTokenInfo.configured && customTokenInfo.source === "stored" && customTokenInfo.stored, "custom token provider listed as stored");
assert(customTokenInfo.keyMasked === "••••7890", "custom token masked on list: " + customTokenInfo.keyMasked);
assert(!JSON.stringify(list).includes(CUSTOM_SECRET), "custom token never exposed in public list");

// Test connection with stored custom token
let customSeenUrl = "";
let customSeenHeaders = {};
const customFetch = async (url, init) => {
  customSeenUrl = String(url);
  customSeenHeaders = init?.headers || {};
  return new Response(JSON.stringify({ data: [{ id: "cloud-model" }] }), { status: 200 });
};
const customStoredTest = await mod.testProvider({ agentDir, env, fetchImpl: customFetch }, { providerId: "custom-cloud" });
assert(customStoredTest.ok && customStoredTest.models[0].id === "cloud-model", "custom endpoint test with stored token succeeds");
assert(customSeenUrl === "https://api.custom.example/v1/models", "custom token test hits /models");
assert(customSeenHeaders.Authorization === `Bearer ${CUSTOM_SECRET}`, "custom stored token sent as Bearer");
assert(!JSON.stringify(customStoredTest).includes(CUSTOM_SECRET), "custom test result never contains token");

// Test connection with typed token before saving and overriding a stored token
const ENTERED_SECRET = "sk-entered-custom-token-abcdef1234";
let enteredUrl = "";
let enteredHeaders = {};
const enteredTest = await mod.testProvider(
  { agentDir, env, fetchImpl: async (url, init) => { enteredUrl = String(url); enteredHeaders = init?.headers || {}; return new Response(JSON.stringify({ data: [{ id: "cloud-model" }] }), { status: 200 }); } },
  { baseUrl: "https://api.custom.example/v1", api: "openai-completions", apiKey: ENTERED_SECRET, mode: "custom" },
);
assert(enteredTest.ok && enteredUrl === "https://api.custom.example/v1/models", "custom endpoint test with entered token");
assert(enteredHeaders.Authorization === `Bearer ${ENTERED_SECRET}`, "entered custom token used before saving");
let overrideHeaders = {};
const overrideTest = await mod.testProvider(
  { agentDir, env, fetchImpl: async (_url, init) => { overrideHeaders = init?.headers || {}; return new Response(JSON.stringify({ data: [{ id: "cloud-model" }] }), { status: 200 }); } },
  { providerId: "custom-cloud", apiKey: ENTERED_SECRET, mode: "custom" },
);
assert(overrideTest.ok && overrideHeaders.Authorization === `Bearer ${ENTERED_SECRET}`, "entered token overrides stored token for test connection");

// Custom endpoint failures redact the token
const customFail = await mod.testProvider(
  { agentDir, env, fetchImpl: async () => new Response(JSON.stringify({ error: { message: `invalid token ${CUSTOM_SECRET}` } }), { status: 401, statusText: "Unauthorized" }) },
  { providerId: "custom-cloud" },
);
assert(!customFail.ok && customFail.status === 401 && !JSON.stringify(customFail).includes(CUSTOM_SECRET), "custom token failure redacts secret");
const googleSecret = "AIza-custom-google-secret-1234567890";
const googleFail = await mod.testProvider(
  { agentDir, env, fetchImpl: async (url) => { throw new Error(`connect ECONNREFUSED ${url}`); } },
  { baseUrl: "https://generativelanguage.googleapis.com/v1beta", api: "google-generative-ai", apiKey: googleSecret, mode: "custom" },
);
assert(!googleFail.ok && !JSON.stringify(googleFail).includes(googleSecret) && !JSON.stringify(googleFail).includes(encodeURIComponent(googleSecret)), "custom google error redacts query token");

// Custom endpoint protocol auth: Anthropic x-api-key and Google key query
const CLAUDE_CUSTOM_SECRET = "sk-ant-custom-secret-123456";
await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "custom-claude", mode: "custom", baseUrl: "https://api.custom.example/anthropic", api: "anthropic-messages", apiKey: CLAUDE_CUSTOM_SECRET, models: [{ id: "claude-custom" }] },
);
let customAnthropicHeaders = {};
let customAnthropicUrl = "";
const customAnthropicTest = await mod.testProvider(
  { agentDir, env, fetchImpl: async (url, init) => { customAnthropicUrl = String(url); customAnthropicHeaders = init?.headers || {}; return new Response(JSON.stringify({ data: [{ id: "claude-custom" }] }), { status: 200 }); } },
  { providerId: "custom-claude" },
);
assert(customAnthropicTest.ok, "custom anthropic endpoint test ok");
assert(customAnthropicUrl === "https://api.custom.example/anthropic/models", "custom anthropic test URL");
assert(customAnthropicHeaders["x-api-key"] === CLAUDE_CUSTOM_SECRET && customAnthropicHeaders["anthropic-version"] === "2023-06-01", "custom anthropic endpoint uses x-api-key");
assert(!JSON.stringify(customAnthropicHeaders).includes("Bearer"), "custom anthropic endpoint sends no bearer");
let googleSeenUrl = "";
const customGoogleTest = await mod.testProvider(
  { agentDir, env, fetchImpl: async (url) => { googleSeenUrl = String(url); return new Response(JSON.stringify({ models: [{ name: "models/gemini-custom" }] }), { status: 200 }); } },
  { baseUrl: "https://generativelanguage.googleapis.com/v1beta", api: "google-generative-ai", apiKey: googleSecret, mode: "custom" },
);
assert(customGoogleTest.ok && customGoogleTest.models[0].id === "gemini-custom", "custom google endpoint test ok");
assert(googleSeenUrl.includes(`?key=${encodeURIComponent(googleSecret)}`), "custom google endpoint uses key query");

// Blank edit keeps token; typing replaces it; clear removes it
await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "custom-cloud", mode: "custom", baseUrl: "https://api.custom.example/v1", api: "openai-completions", apiKey: "", models: [{ id: "cloud-model" }] },
);
assert(JSON.parse(readFileSync(authFile, "utf8"))["custom-cloud"].key === CUSTOM_SECRET, "blank custom edit keeps stored token");
const REPLACED_SECRET = "sk-replaced-custom-secret-0987654321";
await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "custom-cloud", mode: "custom", baseUrl: "https://api.custom.example/v1", api: "openai-completions", apiKey: REPLACED_SECRET, models: [{ id: "cloud-model" }] },
);
assert(JSON.parse(readFileSync(authFile, "utf8"))["custom-cloud"].key === REPLACED_SECRET, "custom token replaced");
list = mod.listProviders({ agentDir, env });
assert(list.providers.find((p) => p.id === "custom-cloud").keyMasked === "••••4321", "replaced token masked");
await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "custom-cloud", mode: "custom", baseUrl: "https://api.custom.example/v1", api: "openai-completions", clearApiKey: true, models: [{ id: "cloud-model" }] },
);
const authCleared = JSON.parse(readFileSync(authFile, "utf8"));
assert(authCleared["custom-cloud"]?.key !== REPLACED_SECRET && authCleared["custom-cloud"]?.key !== CUSTOM_SECRET, "custom token cleared from auth.json");
assert(authCleared["custom-cloud"]?.key === "local", "cleared custom endpoint falls back to local sentinel credential");
list = mod.listProviders({ agentDir, env });
const clearedInfo = list.providers.find((p) => p.id === "custom-cloud");
assert(clearedInfo && clearedInfo.configured && !clearedInfo.keyMasked && !clearedInfo.stored, "cleared custom endpoint has no masked/stored key");
assert(!JSON.stringify(list).includes(REPLACED_SECRET) && !JSON.stringify(list).includes(CUSTOM_SECRET), "cleared list leaks no token");
let clearedFetchCalled = false;
const clearedTest = await mod.testProvider(
  { agentDir, env, fetchImpl: async () => { clearedFetchCalled = true; return new Response("{}", { status: 200 }); } },
  { providerId: "custom-cloud" },
);
assert(!clearedTest.ok && /API key is required/.test(clearedTest.error || ""), "cleared remote custom endpoint test requires API key");
assert(!clearedFetchCalled, "cleared remote custom endpoint test sends no dummy bearer request");
const AFTER_CLEAR_SECRET = "sk-after-clear-secret-11223344";
await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "custom-cloud", mode: "custom", baseUrl: "https://api.custom.example/v1", api: "openai-completions", apiKey: AFTER_CLEAR_SECRET, clearApiKey: true, models: [{ id: "cloud-model" }] },
);
assert(JSON.parse(readFileSync(authFile, "utf8"))["custom-cloud"].key === AFTER_CLEAR_SECRET, "new custom token wins over clear flag");

// Custom endpoint env-var auth
const CUSTOM_ENV_SECRET = "env-custom-endpoint-secret-555555";
const customEnv = { ...env, CUSTOM_ENDPOINT_API_KEY: CUSTOM_ENV_SECRET };
await mod.saveProviderConfig(
  { agentDir, env: customEnv },
  { providerId: "custom-env", mode: "env", envVar: "CUSTOM_ENDPOINT_API_KEY", baseUrl: "https://api.env.example/v1", api: "openai-completions", models: [{ id: "env-model" }] },
);
const authAfterEnv = JSON.parse(readFileSync(authFile, "utf8"));
assert(!("custom-env" in authAfterEnv), "custom env mode stores no auth.json secret");
const modelsEnv = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
assert(modelsEnv.providers["custom-env"].apiKey === "$CUSTOM_ENDPOINT_API_KEY", "custom env mode writes env reference to models.json");
assert(!JSON.stringify(modelsEnv).includes(CUSTOM_ENV_SECRET) && !JSON.stringify(authAfterEnv).includes(CUSTOM_ENV_SECRET), "custom env secret never written to disk");
list = mod.listProviders({ agentDir, env: customEnv });
const envCustomInfo = list.providers.find((p) => p.id === "custom-env");
assert(envCustomInfo && envCustomInfo.configured && envCustomInfo.envVar === "CUSTOM_ENDPOINT_API_KEY" && envCustomInfo.envConfigured.includes("CUSTOM_ENDPOINT_API_KEY"), "custom env provider exposes env var name only");
assert(!envCustomInfo.keyMasked && !JSON.stringify(list).includes(CUSTOM_ENV_SECRET), "custom env provider exposes no secret");
let envSeenAuth = "";
const envCustomTest = await mod.testProvider(
  { agentDir, env: customEnv, fetchImpl: async (_url, init) => { envSeenAuth = String(init?.headers?.Authorization || ""); return new Response(JSON.stringify({ data: [{ id: "env-model" }] }), { status: 200 }); } },
  { providerId: "custom-env" },
);
assert(envCustomTest.ok && envSeenAuth === `Bearer ${CUSTOM_ENV_SECRET}`, "custom env provider test uses env token");
let envOnlyAuth = "";
const envOnlyTest = await mod.testProvider(
  { agentDir, env: customEnv, fetchImpl: async (_url, init) => { envOnlyAuth = String(init?.headers?.Authorization || ""); return new Response(JSON.stringify({ data: [{ id: "env-model" }] }), { status: 200 }); } },
  { providerId: "custom-env", mode: "env", envVar: "CUSTOM_ENDPOINT_API_KEY", apiKey: "sk-stale-typed-token-123456" },
);
assert(envOnlyTest.ok && envOnlyAuth === `Bearer ${CUSTOM_ENV_SECRET}`, "custom env mode test ignores stale typed token");

// Custom api_key mode requires a token; token alias works
let customKeyThrew = false;
try { await mod.saveProviderConfig({ agentDir, env }, { providerId: "custom-key-missing", mode: "api_key", baseUrl: "https://api.missing.example/v1", models: [{ id: "m" }] }); } catch { customKeyThrew = true; }
assert(customKeyThrew, "custom api_key mode requires a token");
await mod.saveProviderConfig(
  { agentDir, env },
  { providerId: "custom-token-alias", mode: "custom", baseUrl: "https://api.alias.example/v1", api: "openai-completions", token: CUSTOM_SECRET, models: [{ id: "alias-model" }] },
);
assert(JSON.parse(readFileSync(authFile, "utf8"))["custom-token-alias"].key === CUSTOM_SECRET, "custom token alias persisted in auth.json");

// Invalid inputs
let threw = false;
try { await mod.saveProviderConfig({ agentDir, env }, { providerId: "Bad ID!", mode: "api_key", apiKey: "x" }); } catch { threw = true; }
assert(threw, "rejects bad provider id");
threw = false;
try { await mod.saveProviderConfig({ agentDir, env }, { providerId: "custom-nourl", mode: "local", models: [{ id: "m" }] }); } catch { threw = true; }
assert(threw, "rejects custom without baseUrl");

// PROV-2: explicit unresolved $VAR custom endpoint is unconfigured; keyless custom stays configured.
const missingEnvDir = path.join(tmp, "agent-missing-env");
mkdirSync(missingEnvDir, { recursive: true });
writeFileSync(
  path.join(missingEnvDir, "models.json"),
  JSON.stringify({
    providers: {
      "custom-missing": { baseUrl: "https://api.missing.example/v1", api: "openai-completions", apiKey: "$MISSING_KEY", models: [{ id: "m" }] },
      "custom-keyless": { baseUrl: "https://api.keyless.example/v1", api: "openai-completions", models: [{ id: "k" }] },
    },
  }),
  "utf8",
);
list = mod.listProviders({ agentDir: missingEnvDir, env: {} });
const missingInfo = list.providers.find((p) => p.id === "custom-missing");
assert(missingInfo.configured === false && missingInfo.source === "none", "$MISSING custom endpoint reports unconfigured/none");
assert(missingInfo.missingEnvVar === "MISSING_KEY" && missingInfo.envVar === "MISSING_KEY", "$MISSING exposes missing env var name");
const keylessInfo = list.providers.find((p) => p.id === "custom-keyless");
assert(keylessInfo.configured === true && keylessInfo.source === "config" && !keylessInfo.missingEnvVar, "keyless custom endpoint stays configured");
list = mod.listProviders({ agentDir: missingEnvDir, env: { MISSING_KEY: "present-secret-value" } });
const resolvedMissing = list.providers.find((p) => p.id === "custom-missing");
assert(resolvedMissing.configured === true && resolvedMissing.source === "config" && resolvedMissing.envConfigured.includes("MISSING_KEY"), "$MISSING becomes configured when env is present");

// PROV-3: preset env override keeps custom env var name and envConfigured.
const presetEnv = { ...env, MY_OPENAI_KEY: "env-my-openai-secret-123" };
await mod.saveProviderConfig({ agentDir, env: presetEnv }, { providerId: "openai", mode: "env", envVar: "MY_OPENAI_KEY" });
list = mod.listProviders({ agentDir, env: presetEnv });
let openaiEnvInfo = list.providers.find((p) => p.id === "openai");
assert(openaiEnvInfo.envVar === "MY_OPENAI_KEY" && openaiEnvInfo.envConfigured.includes("MY_OPENAI_KEY") && !openaiEnvInfo.envConfigured.includes("OPENAI_API_KEY"), "preset env override returns envVar and envConfigured");
assert(openaiEnvInfo.configured && openaiEnvInfo.source === "env", "preset env override configured from env");
await mod.saveProviderConfig({ agentDir, env: presetEnv }, { providerId: "openai", mode: "env" });
const presetEnvModels = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
assert(presetEnvModels.providers.openai.apiKey === "$MY_OPENAI_KEY", "save without envVar keeps preset env override");
list = mod.listProviders({ agentDir, env: {} });
openaiEnvInfo = list.providers.find((p) => p.id === "openai");
assert(openaiEnvInfo.envVar === "MY_OPENAI_KEY" && openaiEnvInfo.configured === false && openaiEnvInfo.source === "none" && openaiEnvInfo.missingEnvVar === "MY_OPENAI_KEY", "missing preset env override exposed and unconfigured");

// PROV-4: explicit envVar never falls back to preset env; api_key mode never uses env.
const envDir = path.join(tmp, "agent-env-fallback");
let envFetchCalled = false;
const envGuardFetch = async () => {
  envFetchCalled = true;
  return new Response(JSON.stringify({ data: [{ id: "x" }] }), { status: 200 });
};
const envPreset = { OPENAI_API_KEY: "env-openai-valid-123", MISTRAL_API_KEY: "env-mistral-valid-123" };
const missingExplicit = await mod.testProvider({ agentDir: envDir, env: envPreset, fetchImpl: envGuardFetch }, { providerId: "openai", mode: "env", envVar: "MY_MISSING_KEY" });
assert(!missingExplicit.ok && /MY_MISSING_KEY/.test(missingExplicit.error || "") && /MY_MISSING_KEY/.test(missingExplicit.hint || "") && !envFetchCalled, "explicit missing envVar fails with named hint and no preset fallback");
const apiKeyWithEnv = await mod.testProvider({ agentDir: envDir, env: envPreset, fetchImpl: envGuardFetch }, { providerId: "openai", mode: "api_key" });
assert(!apiKeyWithEnv.ok && /API key is required/.test(apiKeyWithEnv.error || "") && !envFetchCalled, "api_key mode without key does not silently use env");
const apiKeyWithEnvVar = await mod.testProvider({ agentDir: envDir, env: envPreset, fetchImpl: envGuardFetch }, { providerId: "mistral", mode: "api_key", envVar: "MISTRAL_API_KEY" });
assert(!apiKeyWithEnvVar.ok && /API key is required/.test(apiKeyWithEnvVar.error || "") && !envFetchCalled, "api_key mode ignores envVar payload");
let envModeAuth = "";
const envModeOk = await mod.testProvider(
  { agentDir: envDir, env: envPreset, fetchImpl: async (_url, init) => { envModeAuth = String(init?.headers?.Authorization || ""); return new Response(JSON.stringify({ data: [{ id: "x" }] }), { status: 200 }); } },
  { providerId: "openai", mode: "env", envVar: "OPENAI_API_KEY" },
);
assert(envModeOk.ok && envModeAuth === "Bearer env-openai-valid-123", "env mode uses named env var when present");

// PROV-5: switching default provider without defaultModel never leaves old provider model; unknown custom model rejected.
const defaultsDir = path.join(tmp, "agent-defaults");
await mod.saveProviderConfig({ agentDir: defaultsDir, env: {} }, { providerId: "openai", mode: "api_key", apiKey: SECRET, defaultModel: "gpt-5.2", setDefault: true });
const customDefault = await mod.saveProviderConfig(
  { agentDir: defaultsDir, env: {} },
  { providerId: "custom-def", name: "Custom Def", mode: "api_key", apiKey: "sk-default-custom-1234567890", baseUrl: "https://api.defaults.example/v1", api: "openai-completions", models: [{ id: "def-a" }, { id: "def-b" }], setDefault: true },
);
assert(customDefault.defaultProvider === "custom-def" && customDefault.defaultModel === "def-a", "setDefault without defaultModel picks a valid provider model");
let defaultsList = mod.listProviders({ agentDir: defaultsDir, env: {} });
assert(defaultsList.defaultProvider === "custom-def" && defaultsList.defaultModel === "def-a" && defaultsList.defaultModel !== "gpt-5.2", "settings pair atomic after provider switch");
const presetSwitch = await mod.saveProviderConfig({ agentDir: defaultsDir, env: {} }, { providerId: "anthropic", mode: "api_key", apiKey: "sk-ant-default-1234567890", setDefault: true });
assert(presetSwitch.defaultProvider === "anthropic" && presetSwitch.defaultModel === null, "provider switch without catalog clears stale defaultModel");
const defaultsSettings = JSON.parse(readFileSync(path.join(defaultsDir, "settings.json"), "utf8"));
assert(defaultsSettings.defaultProvider === "anthropic" && !("defaultModel" in defaultsSettings), "stale defaultModel removed from settings.json");
let unknownModelThrew = false;
try {
  await mod.saveProviderConfig({ agentDir: defaultsDir, env: {} }, { providerId: "custom-def", mode: "api_key", apiKey: "", baseUrl: "https://api.defaults.example/v1", api: "openai-completions", models: [{ id: "def-a" }, { id: "def-b" }], defaultModel: "nonexistent-model", setDefault: true });
} catch (error) {
  unknownModelThrew = /Unknown model/.test(String(error?.message || error));
}
assert(unknownModelThrew, "save rejects unknown defaultModel for custom provider catalog");
defaultsList = mod.listProviders({ agentDir: defaultsDir, env: {} });
assert(defaultsList.defaultProvider === "anthropic" && defaultsList.defaultModel === null, "rejected unknown model leaves defaults unchanged");

// PROV-7: preset override clear vs omitted roundtrip.
const overridesDir = path.join(tmp, "agent-overrides");
await mod.saveProviderConfig({ agentDir: overridesDir, env: {} }, { providerId: "openai", mode: "api_key", apiKey: SECRET, baseUrl: "https://proxy.example/v1", api: "openai-completions", defaultModel: "gpt-5.2", setDefault: true });
let overrideOpenai = mod.listProviders({ agentDir: overridesDir, env: {} }).providers.find((p) => p.id === "openai");
assert(overrideOpenai.baseUrl === "https://proxy.example/v1" && overrideOpenai.api === "openai-completions", "preset baseUrl/api overrides saved");
await mod.saveProviderConfig({ agentDir: overridesDir, env: {} }, { providerId: "openai", mode: "api_key", apiKey: "" });
overrideOpenai = mod.listProviders({ agentDir: overridesDir, env: {} }).providers.find((p) => p.id === "openai");
assert(overrideOpenai.baseUrl === "https://proxy.example/v1" && overrideOpenai.api === "openai-completions", "omitted baseUrl/api preserves existing overrides");
await mod.saveProviderConfig({ agentDir: overridesDir, env: {} }, { providerId: "openai", mode: "api_key", apiKey: "", baseUrl: "", api: "openai-responses" });
overrideOpenai = mod.listProviders({ agentDir: overridesDir, env: {} }).providers.find((p) => p.id === "openai");
assert(overrideOpenai.baseUrl === "https://api.openai.com/v1" && overrideOpenai.api === "openai-responses", "explicit empty baseUrl and preset api clear overrides");
const overrideModels = JSON.parse(readFileSync(path.join(overridesDir, "models.json"), "utf8"));
assert(!overrideModels.providers?.openai?.baseUrl && !overrideModels.providers?.openai?.api, "cleared overrides removed from models.json");

// PROV-8: malformed models.json providers shape fails closed (detail coverage in store-integrity).
const shapeDir = path.join(tmp, "agent-models-shape");
mkdirSync(shapeDir, { recursive: true });
const shapeBytes = JSON.stringify({ providers: [] });
writeFileSync(path.join(shapeDir, "models.json"), shapeBytes, "utf8");
let shapeListThrew = false;
try { mod.listProviders({ agentDir: shapeDir, env: {} }); } catch (error) { shapeListThrew = /models\.json/.test(String(error?.message || error)); }
assert(shapeListThrew, "models.json array providers fails closed on list");
let shapeSaveThrew = false;
try { await mod.saveProviderConfig({ agentDir: shapeDir, env: {} }, { providerId: "custom-shape", mode: "api_key", apiKey: "sk-shape-1234567890", baseUrl: "https://api.shape.example/v1", models: [{ id: "m" }] }); } catch (error) { shapeSaveThrew = /models\.json/.test(String(error?.message || error)); }
assert(shapeSaveThrew && readFileSync(path.join(shapeDir, "models.json"), "utf8") === shapeBytes, "models.json array providers fails closed on save with bytes unchanged");

// PROV-1/6/7 UI source regression checks (ProviderHub).
const providerHubSrc = readFileSync("src/components/ProviderHub.tsx", "utf8");
assert(/mergeModelLists/.test(providerHubSrc) && /meta\?\.maxTokens/.test(providerHubSrc), "ProviderHub sends full model metadata incl maxTokens");
assert(/setRefreshedModels\(/.test(providerHubSrc) && /refreshedModels\[/.test(providerHubSrc), "ProviderHub stores refreshed models for setup/default-model select");
assert(/baseUrl:\s*baseUrl\.trim\(\)/.test(providerHubSrc) && /api:\s*apiProtocol/.test(providerHubSrc), "ProviderHub sends explicit baseUrl/api so override reset roundtrips");

// SEC-V-7: auth.json / models.json atomic writer uses wx temp + fsync + dir fsync.
const providersSrc = readFileSync("electron/providers.ts", "utf8");
const writeJsonStart = providersSrc.indexOf("function writeJsonAtomic");
assert(writeJsonStart >= 0, "providers defines writeJsonAtomic");
const writeJsonBody = providersSrc.slice(writeJsonStart, providersSrc.indexOf("async function withFileLock", writeJsonStart));
assert(writeJsonBody.includes('openSync(tmp, "wx", mode)'), "writeJsonAtomic opens exclusive temp file");
assert(/fsyncSync\(fd\)/.test(writeJsonBody) && /openSync\(dir, "r"\)[\s\S]{0,100}fsyncSync\(dfd\)/.test(writeJsonBody), "writeJsonAtomic fsyncs temp file and parent directory");
assert(writeJsonBody.includes("renameSync(tmp, file)") && !writeJsonBody.includes("writeFileSync"), "writeJsonAtomic renames temp file without direct writeFileSync");

console.log("PROVIDERS_OK");
process.exit(0);
