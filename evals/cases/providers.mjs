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
await build({
  entryPoints: ["src/lib/model-modalities.ts"],
  bundle: true,
  format: "esm",
  outfile: "/tmp/model-modalities-mod.mjs",
  platform: "node",
});
const modalitiesMod = await import(pathToFileURL("/tmp/model-modalities-mod.mjs").href);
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

// Model input modalities: conservative deterministic heuristic.
const detectionCases = [
  ["gpt-4o", true, false, false, "GPT-4o vision"],
  ["gpt-4o-mini", true, false, false, "GPT-4o mini vision"],
  ["gpt-4.1", true, false, false, "GPT-4.1 vision"],
  ["gpt-5.2", true, false, false, "GPT-5 vision"],
  ["gpt-4o-audio-preview", false, true, false, "GPT-4o audio"],
  ["gpt-realtime", true, true, false, "GPT realtime audio"],
  ["gpt-3.5-turbo", false, false, false, "GPT-3.5 text-only"],
  ["gpt-4", false, false, false, "base GPT-4 text-only"],
  ["o4-mini", true, false, false, "o4-mini vision"],
  ["o1-mini", false, false, false, "o1-mini text-only"],
  ["claude-3-5-sonnet-20241022", true, false, false, "Claude 3.5 vision"],
  ["claude-sonnet-4-5", true, false, false, "Claude 4 vision"],
  ["claude-2.1", false, false, false, "Claude 2 text-only"],
  ["gemini-1.5-pro", true, true, true, "Gemini 1.5 image/audio/video"],
  ["gemini-2.5-pro", true, true, true, "Gemini 2.5 image/audio/video"],
  ["gemini-2.5-flash-image", true, false, false, "Gemini image model"],
  ["gemini-pro", false, false, false, "Gemini 1.0 text-only"],
  ["llama-3.2-11b-vision-instruct", true, false, false, "Llama 3.2 vision"],
  ["llama-3.1-8b-instruct", false, false, false, "Llama 3.1 text-only"],
  ["llama-4-scout-17b", true, false, false, "Llama 4 vision"],
  ["qwen2.5-vl-7b-instruct", true, false, false, "Qwen VL vision"],
  ["qwen2.5-coder:7b", false, false, false, "Qwen coder text-only"],
  ["qwen2.5-omni-7b", true, true, true, "Qwen omni image/audio/video"],
  ["pixtral-large-latest", true, false, false, "Pixtral vision"],
  ["mistral-large-latest", false, false, false, "Mistral large text-only"],
  ["grok-2-vision-1212", true, false, false, "Grok vision"],
  ["grok-2-1212", false, false, false, "Grok 2 text-only"],
  ["grok-4", true, false, false, "Grok 4 vision"],
  ["grok-3-mini", false, false, false, "Grok 3 mini text-only"],
  ["deepseek-chat", false, false, false, "DeepSeek chat text-only"],
  ["deepseek-vl2", true, false, false, "DeepSeek VL vision"],
  ["glm-4.5v", true, false, false, "GLM vision"],
  ["phi-4-multimodal", true, true, false, "Phi-4 multimodal"],
  ["phi-4", false, false, false, "Phi-4 text-only"],
  ["openrouter/anthropic/claude-3.5-sonnet", true, false, false, "OpenRouter prefixed Claude"],
  ["text-embedding-3-large", false, false, false, "embedding model text-only"],
  ["gpt-4o-transcribe", false, false, false, "transcription model not chat vision"],
  ["unknown-model-x", false, false, false, "unknown model conservative text-only"],
];
for (const [id, image, audio, video, label] of detectionCases) {
  const resolved = modalitiesMod.detectModelModalities(id);
  assert(resolved.modalities.text === true, `${label}: text always true`);
  assert(
    resolved.modalities.image === image && resolved.modalities.audio === audio && resolved.modalities.video === video,
    `${label}: expected image/audio/video=${image}/${audio}/${video} got ${JSON.stringify(resolved.modalities)}`,
  );
  assert(resolved.source === "detected", `${label}: fresh model source is auto-detected`);
  assert(
    resolved.piInput.join(",") === (image ? "text,image" : "text"),
    `${label}: Pi input list stays text/image (${resolved.piInput.join(",")})`,
  );
}
const unnamedDetection = modalitiesMod.detectModelModalities("acme-1", { name: "Vision Pro" });
assert(unnamedDetection.modalities.image === true && unnamedDetection.source === "detected", "model name hint contributes to detection");
const metadataImage = modalitiesMod.detectModelModalities("acme-1", { input: ["text", "image"] });
assert(metadataImage.modalities.image === true && metadataImage.sources.image === "metadata", "explicit Pi input image metadata honored over heuristic");
const metadataText = modalitiesMod.detectModelModalities("gpt-4o", { input: ["text"] });
assert(metadataText.modalities.image === false && metadataText.sources.image === "metadata", "explicit Pi text-only input honored over vision heuristic");
const explicitOverride = modalitiesMod.detectModelModalities("gpt-4o", {
  input: ["text", "image"],
  modalities: { image: false, audio: true, video: false },
});
assert(
  explicitOverride.modalities.image === false && explicitOverride.modalities.audio === true && explicitOverride.modalities.video === false,
  "explicit Nook override wins over metadata and heuristic",
);
assert(explicitOverride.source === "explicit" && explicitOverride.piInput.join(",") === "text", "explicit override sets source + Pi input");
const partialOverride = modalitiesMod.detectModelModalities("gpt-4o", { modalities: { audio: true } });
assert(partialOverride.modalities.image === true && partialOverride.modalities.audio === true && partialOverride.source === "mixed", "partial override mixes explicit + detected");
const legacyAuto = modalitiesMod.detectModelModalities("gpt-4o", { input: ["text"], legacyInput: true });
assert(legacyAuto.modalities.image === true && legacyAuto.source === "detected", "legacy hardcoded text input re-runs auto-detection");
const autoStored = modalitiesMod.detectModelModalities("unknown-model-x", { input: ["text", "image"], modalitiesAuto: true });
assert(autoStored.modalities.image === false && autoStored.source === "detected", "auto-derived stored input is re-detected rather than frozen");
const bareOverride = modalitiesMod.detectModelModalities("gpt-4o", { image: false, audio: true, video: false });
assert(bareOverride.modalities.image === false && bareOverride.source === "explicit", "bare override object is accepted as explicit modalities");
const bareArray = modalitiesMod.detectModelModalities("acme-1", ["text", "image"]);
assert(bareArray.modalities.image === true && bareArray.sources.image === "metadata", "bare Pi input array is honored as metadata");
assert(modalitiesMod.modalitiesToPiInput({ image: true }).join(",") === "text,image" && modalitiesMod.modalitiesToPiInput({ image: false }).join(",") === "text", "modalitiesToPiInput maps image flag only");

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

// Model modalities persistence/normalization: Pi-compatible input + Nook audio/video metadata.
const modDir = path.join(tmp, "agent-modalities");
const modSaved = await mod.saveProviderConfig(
  { agentDir: modDir, env: {} },
  {
    providerId: "custom-mod",
    name: "Modalities Endpoint",
    mode: "local",
    baseUrl: "http://127.0.0.1:8100/v1",
    api: "openai-completions",
    models: [
      { id: "gpt-4o-mini" },
      { id: "unknown-text" },
      { id: "qwen2.5-omni-7b", modalities: { image: true, audio: true, video: true } },
      { id: "qwen2.5-coder:7b", modalities: { image: true, audio: false, video: false } },
    ],
    defaultModel: "gpt-4o-mini",
    setDefault: true,
  },
);
assert(modSaved.ok && modSaved.models.length === 4, "modalities provider saved with four models");
let modDisk = JSON.parse(readFileSync(path.join(modDir, "models.json"), "utf8"));
let modDiskBy = Object.fromEntries(modDisk.providers["custom-mod"].models.map((model) => [model.id, model]));
assert(
  modDiskBy["gpt-4o-mini"].input.join(",") === "text,image" && modDiskBy["gpt-4o-mini"].modalitiesAuto === true && !modDiskBy["gpt-4o-mini"].modalities,
  "auto-detected vision model writes Pi input text+image + modalitiesAuto marker without explicit override",
);
assert(
  modDiskBy["unknown-text"].input.join(",") === "text" && modDiskBy["unknown-text"].modalitiesAuto === true,
  "unknown model auto-detects conservatively to text-only",
);
assert(
  modDiskBy["qwen2.5-omni-7b"].input.join(",") === "text,image" &&
    modDiskBy["qwen2.5-omni-7b"].modalities?.image === true &&
    modDiskBy["qwen2.5-omni-7b"].modalities?.audio === true &&
    modDiskBy["qwen2.5-omni-7b"].modalities?.video === true &&
    !modDiskBy["qwen2.5-omni-7b"].modalitiesAuto,
  "audio/video flags persist in Nook modalities while Pi input stays text/image",
);
for (const entry of modDisk.providers["custom-mod"].models) {
  assert(
    Array.isArray(entry.input) && entry.input.every((value) => value === "text" || value === "image"),
    "persisted models.json input only contains Pi-supported text/image values",
  );
}
assert(
  modDiskBy["qwen2.5-coder:7b"].modalities?.image === true && modDiskBy["qwen2.5-coder:7b"].input.join(",") === "text,image",
  "explicit override persists and updates Pi input",
);
let modList = mod.listProviders({ agentDir: modDir, env: {} });
let modInfo = modList.providers.find((p) => p.id === "custom-mod");
let modInfoBy = Object.fromEntries(modInfo.models.map((model) => [model.id, model]));
assert(
  modInfoBy["gpt-4o-mini"].modalities?.text === true &&
    modInfoBy["gpt-4o-mini"].modalities?.image === true &&
    modInfoBy["gpt-4o-mini"].modalities?.audio === false &&
    modInfoBy["gpt-4o-mini"].modalities?.video === false &&
    modInfoBy["gpt-4o-mini"].modalitiesSource === "detected" &&
    !modInfoBy["gpt-4o-mini"].modalityOverrides,
  "listed model exposes auto-detected modalities + source",
);
assert(
  modInfoBy["unknown-text"].modalities?.image === false && modInfoBy["unknown-text"].modalitiesSource === "detected",
  "unknown model lists as text-only auto-detected",
);
assert(
  modInfoBy["qwen2.5-omni-7b"].modalities?.audio === true &&
    modInfoBy["qwen2.5-omni-7b"].modalities?.video === true &&
    modInfoBy["qwen2.5-omni-7b"].modalitiesSource === "explicit" &&
    modInfoBy["qwen2.5-omni-7b"].modalityOverrides?.audio === true &&
    modInfoBy["qwen2.5-omni-7b"].modalityOverrides?.video === true,
  "listed model exposes explicit modalities + overrides",
);

// Id-only update preserves both explicit overrides and auto-detection markers.
await mod.saveProviderConfig(
  { agentDir: modDir, env: {} },
  {
    providerId: "custom-mod",
    mode: "local",
    baseUrl: "http://127.0.0.1:8100/v1",
    api: "openai-completions",
    models: [{ id: "gpt-4o-mini" }, { id: "qwen2.5-omni-7b" }],
  },
);
modDisk = JSON.parse(readFileSync(path.join(modDir, "models.json"), "utf8"));
modDiskBy = Object.fromEntries(modDisk.providers["custom-mod"].models.map((model) => [model.id, model]));
assert(
  modDiskBy["gpt-4o-mini"].modalitiesAuto === true && modDiskBy["gpt-4o-mini"].input.join(",") === "text,image",
  "id-only update preserves auto-detected model metadata",
);
assert(
  modDiskBy["qwen2.5-omni-7b"].modalities?.audio === true && modDiskBy["qwen2.5-omni-7b"].modalities?.video === true,
  "id-only update preserves explicit audio/video override",
);

// modalities:null clears an explicit override and returns to auto-detection.
await mod.saveProviderConfig(
  { agentDir: modDir, env: {} },
  {
    providerId: "custom-mod",
    mode: "local",
    baseUrl: "http://127.0.0.1:8100/v1",
    api: "openai-completions",
    models: [{ id: "gpt-4o-mini" }, { id: "qwen2.5-omni-7b", modalities: null }],
  },
);
modDisk = JSON.parse(readFileSync(path.join(modDir, "models.json"), "utf8"));
modDiskBy = Object.fromEntries(modDisk.providers["custom-mod"].models.map((model) => [model.id, model]));
assert(
  !modDiskBy["qwen2.5-omni-7b"].modalities && modDiskBy["qwen2.5-omni-7b"].modalitiesAuto === true,
  "modalities:null clears explicit override and marks auto-detection",
);
modList = mod.listProviders({ agentDir: modDir, env: {} });
modInfoBy = Object.fromEntries(modList.providers.find((p) => p.id === "custom-mod").models.map((model) => [model.id, model]));
assert(
  modInfoBy["qwen2.5-omni-7b"].modalities?.image === true &&
    modInfoBy["qwen2.5-omni-7b"].modalities?.audio === true &&
    modInfoBy["qwen2.5-omni-7b"].modalities?.video === true &&
    modInfoBy["qwen2.5-omni-7b"].modalitiesSource === "detected" &&
    !modInfoBy["qwen2.5-omni-7b"].modalityOverrides,
  "cleared override re-runs heuristic after save",
);

// Explicit override can enable vision on a model the heuristic treats as text-only.
await mod.saveProviderConfig(
  { agentDir: modDir, env: {} },
  {
    providerId: "custom-mod",
    mode: "local",
    baseUrl: "http://127.0.0.1:8100/v1",
    api: "openai-completions",
    models: [{ id: "unknown-text", modalities: { image: true, audio: false, video: false } }],
  },
);
modDisk = JSON.parse(readFileSync(path.join(modDir, "models.json"), "utf8"));
assert(
  modDisk.providers["custom-mod"].models[0].input.join(",") === "text,image" &&
    modDisk.providers["custom-mod"].models[0].modalities?.image === true,
  "explicit override can add image capability to a text-only model",
);

// Hand-authored models.json metadata is honored; legacy Pi Nook default input is migrated.
const metaDir = path.join(tmp, "agent-meta-modalities");
mkdirSync(metaDir, { recursive: true });
writeFileSync(
  path.join(metaDir, "models.json"),
  JSON.stringify({
    providers: {
      "custom-meta": {
        baseUrl: "http://127.0.0.1:8101/v1",
        api: "openai-completions",
        models: [
          { id: "acme-1", input: ["text", "image"], contextWindow: 64000 },
          { id: "gpt-4o", input: ["text"], contextWindow: 64000 },
          {
            type: "chat",
            id: "claude-3-5-sonnet",
            name: "claude-3-5-sonnet",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 16384,
          },
        ],
      },
    },
  }),
  "utf8",
);
const metaInfo = mod.listProviders({ agentDir: metaDir, env: {} }).providers.find((p) => p.id === "custom-meta");
const metaBy = Object.fromEntries(metaInfo.models.map((model) => [model.id, model]));
assert(metaBy["acme-1"].modalities?.image === true && !metaBy["acme-1"].modalityOverrides, "hand-authored Pi input image metadata honored without heuristic");
assert(metaBy["gpt-4o"].modalities?.image === false, "hand-authored Pi input text-only metadata honored over vision heuristic");
assert(
  metaBy["claude-3-5-sonnet"].modalities?.image === true && metaBy["claude-3-5-sonnet"].modalitiesSource === "detected",
  "legacy Pi Nook hardcoded input:[\"text\"] entry auto-detects vision",
);
const discoverMod = await mod.testProvider(
  { agentDir: metaDir, env: {}, fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "gemini-2.5-pro" }] }), { status: 200 }) },
  { providerId: "custom-meta" },
);
assert(
  discoverMod.ok &&
    discoverMod.models[0].modalities?.image === true &&
    discoverMod.models[0].modalities?.audio === true &&
    discoverMod.models[0].modalities?.video === true &&
    discoverMod.models[0].modalitiesSource === "detected",
  "test connection returns auto-detected modalities for discovered models",
);
await mod.saveProviderConfig(
  { agentDir: metaDir, env: {} },
  { providerId: "custom-meta", mode: "local", baseUrl: "http://127.0.0.1:8101/v1", api: "openai-completions" },
);
const metaDisk = JSON.parse(readFileSync(path.join(metaDir, "models.json"), "utf8"));
const metaDiskBy = Object.fromEntries(metaDisk.providers["custom-meta"].models.map((model) => [model.id, model]));
assert(
  metaDiskBy["claude-3-5-sonnet"].modalitiesAuto === true && metaDiskBy["claude-3-5-sonnet"].input.join(",") === "text,image",
  "saving migrates legacy entry to auto marker + updated Pi input",
);
assert(
  !metaDiskBy["acme-1"].modalitiesAuto && metaDiskBy["acme-1"].input.join(",") === "text,image",
  "saving preserves hand-authored metadata image capability",
);
assert(
  !metaDiskBy["gpt-4o"].modalitiesAuto && metaDiskBy["gpt-4o"].input.join(",") === "text",
  "saving preserves hand-authored text-only metadata",
);

// Refresh models preserves explicit modalities and auto-detection on newly discovered ids.
const refreshModDir = path.join(tmp, "agent-refresh-modalities");
await mod.saveProviderConfig(
  { agentDir: refreshModDir, env: {} },
  {
    providerId: "custom-refresh-mod",
    mode: "local",
    baseUrl: "http://127.0.0.1:8102/v1",
    api: "openai-completions",
    models: [
      { id: "qwen2.5-coder:7b", modalities: { image: true, audio: false, video: false } },
      { id: "gpt-4o-mini" },
    ],
  },
);
const refreshMod = await mod.refreshProviderModels(
  {
    agentDir: refreshModDir,
    env: {},
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ data: [{ id: "qwen2.5-coder:7b" }, { id: "gpt-4o-mini" }, { id: "claude-3-5-sonnet" }] }),
        { status: 200 },
      ),
  },
  "custom-refresh-mod",
);
assert(refreshMod.ok && refreshMod.persisted && refreshMod.models.length === 3, "modalities refresh persists discovered models");
const refreshBy = Object.fromEntries(refreshMod.models.map((model) => [model.id, model]));
assert(
  refreshBy["qwen2.5-coder:7b"].modalities?.image === true &&
    refreshBy["qwen2.5-coder:7b"].modalitiesSource === "explicit",
  "refresh preserves explicit override",
);
assert(
  refreshBy["gpt-4o-mini"].modalities?.image === true && refreshBy["gpt-4o-mini"].modalitiesSource === "detected",
  "refresh preserves auto-detected metadata",
);
assert(
  refreshBy["claude-3-5-sonnet"].modalities?.image === true && refreshBy["claude-3-5-sonnet"].modalitiesSource === "detected",
  "refresh auto-detects new vision model",
);
const refreshModDisk = JSON.parse(readFileSync(path.join(refreshModDir, "models.json"), "utf8"));
const refreshDiskBy = Object.fromEntries(refreshModDisk.providers["custom-refresh-mod"].models.map((model) => [model.id, model]));
assert(
  refreshDiskBy["qwen2.5-coder:7b"].modalities?.image === true &&
    refreshDiskBy["qwen2.5-coder:7b"].input.join(",") === "text,image",
  "refresh persists explicit modalities",
);
assert(
  refreshDiskBy["claude-3-5-sonnet"].modalitiesAuto === true && refreshDiskBy["claude-3-5-sonnet"].input.join(",") === "text,image",
  "refresh persists auto-detected vision as Pi input + marker",
);

// PROV-1/6/7 UI source regression checks (ProviderHub).
const providerHubSrc = readFileSync("src/components/ProviderHub.tsx", "utf8");
assert(/mergeModelLists/.test(providerHubSrc) && /meta\?\.maxTokens/.test(providerHubSrc), "ProviderHub sends full model metadata incl maxTokens");
assert(/setRefreshedModels\(/.test(providerHubSrc) && /refreshedModels\[/.test(providerHubSrc), "ProviderHub stores refreshed models for setup/default-model select");
assert(/baseUrl:\s*baseUrl\.trim\(\)/.test(providerHubSrc) && /api:\s*apiProtocol/.test(providerHubSrc), "ProviderHub sends explicit baseUrl/api so override reset roundtrips");
assert(
  /provider-modality-card/.test(providerHubSrc) &&
    /provider-modality-source/.test(providerHubSrc) &&
    /provider-modality-badge/.test(providerHubSrc) &&
    /import \{ Toggle \} from "\.\/ui"/.test(providerHubSrc) &&
    /<Toggle/.test(providerHubSrc),
  "ProviderHub renders accessible Toggle modality controls and modality badges",
);
assert(
  /aria-label=\{`\$\{label\} input for \$\{item\.id\}`\}/.test(providerHubSrc) &&
    /modalities: null/.test(providerHubSrc) &&
    /modalityOverrides/.test(providerHubSrc),
  "ProviderHub exposes accessible modality labels, explicit override save and Auto reset",
);
const signatureCss = readFileSync("src/styles/signature.css", "utf8");
assert(
  /\.provider-modality-card\s*\{/.test(signatureCss) &&
    /\.provider-modality-source\.is-detected\s*\{/.test(signatureCss) &&
    /\.provider-model-modalities\s*\{/.test(signatureCss),
  "signature.css defines provider modality card/source/badge styles",
);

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
