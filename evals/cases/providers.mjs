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
const localFetch = async (url) => {
  assert(String(url) === "http://127.0.0.1:8000/v1/models", "custom test URL");
  return new Response(JSON.stringify({ data: [{ id: "qwen-coder" }] }), { status: 200 });
};
const localTest = await mod.testProvider({ agentDir, env, fetchImpl: localFetch }, { providerId: "custom-vllm" });
assert(localTest.ok && localTest.models[0].id === "qwen-coder", "custom test ok");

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

// Invalid inputs
let threw = false;
try { await mod.saveProviderConfig({ agentDir, env }, { providerId: "Bad ID!", mode: "api_key", apiKey: "x" }); } catch { threw = true; }
assert(threw, "rejects bad provider id");
threw = false;
try { await mod.saveProviderConfig({ agentDir, env }, { providerId: "custom-nourl", mode: "local", models: [{ id: "m" }] }); } catch { threw = true; }
assert(threw, "rejects custom without baseUrl");

console.log("PROVIDERS_OK");
process.exit(0);
