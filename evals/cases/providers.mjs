/**
 * providers — Provider Hub backend: presets, credential storage, masked API,
 * local/custom endpoints, defaults, locking, removal and connection test.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, readFileSync, statSync, existsSync, writeFileSync, chmodSync } from "node:fs";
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
    models: [{ id: "qwen-coder", reasoning: true, contextWindow: 32768 }],
    defaultModel: "qwen-coder",
    setDefault: true,
  },
);
assert(custom.ok && custom.defaultProvider === "custom-vllm", "custom saved as default");
const models2 = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
assert(models2.providers["custom-vllm"].baseUrl === "http://127.0.0.1:8000/v1", "base URL normalized");
assert(models2.providers["custom-vllm"].models[0].id === "qwen-coder", "model saved");
assert(models2.providers["custom-vllm"].models[0].contextWindow === 32768, "context window saved");
list = mod.listProviders({ agentDir, env });
const customInfo = list.providers.find((p) => p.id === "custom-vllm");
assert(customInfo && customInfo.kind === "custom" && customInfo.configured && customInfo.local, "custom listed");
assert(customInfo.models.some((m) => m.id === "qwen-coder"), "custom model listed");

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
assert(refreshedCoder.contextWindow === 32768 && refreshedCoder.reasoning === true, "refresh preserves existing model metadata");
assert(refreshed.models.some((m) => m.id === "qwen-max" && m.name === "Qwen Max"), "refresh adds new models");
const modelsRefresh = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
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
