/**
 * nook-config — self-configuration backend + bridge + agent `nook_config` tool:
 * provider save with write-only key (never echoed/logged), permission rule
 * validation (modes, tool rules, bash allow/deny checks, sandbox), whitelisted
 * Pi/UI settings (themeId rejected, unknown keys rejected), skills CRUD with
 * path guards and project trust separation, loopback auth/profile guard,
 * Build-only/Ask-Plan/subagent wiring, permission catalog/fallback.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-config-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = tmp;
const agentDir = path.join(tmp, "pi-nook", "agent");
const workspace = path.join(tmp, "workspace");
const builtinDir = path.join(tmp, "builtin-skills");
mkdirSync(agentDir, { recursive: true });
mkdirSync(path.join(workspace, ".git"), { recursive: true });
const writeSkill = (dir, content) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), content, "utf8");
};
writeSkill(
  path.join(builtinDir, "nook-test-always"),
  "---\nname: nook-test-always\ndescription: Always-on test builtin\nalways-on: true\n---\n# Always\n",
);
writeSkill(
  path.join(builtinDir, "base-test"),
  "---\nname: base-test\ndescription: Toggleable base test builtin\n---\n# Base\n",
);

const SECRET = "sk-super-secret-1234567890";
let bridge;
const savedEnv = {
  url: process.env.PI_NOOK_CONFIG_URL,
  token: process.env.PI_NOOK_CONFIG_TOKEN,
  profile: process.env.PI_NOOK_PROFILE_ID,
  workspace: process.env.PI_NOOK_CONFIG_WORKSPACE,
};
const resetEnv = () => {
  for (const [key, value] of [
    ["PI_NOOK_CONFIG_URL", savedEnv.url],
    ["PI_NOOK_CONFIG_TOKEN", savedEnv.token],
    ["PI_NOOK_PROFILE_ID", savedEnv.profile],
    ["PI_NOOK_CONFIG_WORKSPACE", savedEnv.workspace],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};

try {
  await build({ entryPoints: ["electron/nook-config.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "nook-config.mjs"), platform: "node" });
  await build({ entryPoints: ["electron/nook-config-bridge.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "nook-config-bridge.mjs"), platform: "node" });
  const configModule = await import(pathToFileURL(path.join(tmp, "nook-config.mjs")).href);
  const bridgeModule = await import(pathToFileURL(path.join(tmp, "nook-config-bridge.mjs")).href);
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const skillsModule = await jiti.import(new URL("../../electron/skills.ts", import.meta.url).pathname);
  const trustModule = await jiti.import(new URL("../../electron/project-trust.ts", import.meta.url).pathname);
  const { NookConfigService, NookConfigError } = configModule;
  const { SkillsService } = skillsModule;
  const skillsService = new SkillsService({ agentDir, builtinSkillsDir: builtinDir });
  const vaultModule = await jiti.import(new URL("../../electron/secrets-vault.ts", import.meta.url).pathname);
  const { SecretsVault } = vaultModule;
  const vaultRoot = path.join(tmp, "pi-nook");
  const xorBox = {
    backend: "test-xor",
    available: () => true,
    encrypt: (plain) => Buffer.from([...Buffer.from(plain, "utf8")].map((byte) => byte ^ 0x5a)).toString("base64"),
    decrypt: (cipher) => Buffer.from([...Buffer.from(cipher, "base64")].map((byte) => byte ^ 0x5a)).toString("utf8"),
  };
  const lockedBox = {
    backend: "locked",
    available: () => false,
    encrypt: () => {
      throw new Error("locked");
    },
    decrypt: () => {
      throw new Error("locked");
    },
  };
  const vault = new SecretsVault({ configRoot: vaultRoot, box: xorBox });
  const lockedVault = new SecretsVault({ configRoot: vaultRoot, box: lockedBox });
  let activeVault = vault;

  const events = [];
  const service = new NookConfigService({
    getAgentDir: () => agentDir,
    getActiveProfileId: () => "default",
    getBuiltinSkillsDir: () => builtinDir,
    getSkillsService: () => skillsService,
    getSecretsVault: () => activeVault,
    onProvidersChanged: () => events.push({ type: "providers" }),
    onPermissionsChanged: () => events.push({ type: "permissions" }),
    onPiSettingsChanged: () => events.push({ type: "pi-settings" }),
    onSkillsChanged: () => events.push({ type: "skills" }),
    broadcast: (channel, payload) => events.push({ type: "broadcast", channel, payload }),
  });

  // Write settings.json with an unknown key to verify preservation.
  writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ customKeep: "verbatim", theme: "nocturne" }, null, 2) + "\n", "utf8");

  bridge = new bridgeModule.NookConfigBridge({
    service,
    getActiveProfileId: () => "default",
    token: "config-test-token",
  });
  const info = await bridge.start();
  ok(bridge.available && /^http:\/\/127\.0\.0\.1:\d+$/.test(info.url) && info.token === "config-test-token", "bridge listens on loopback with bearer token");

  const request = async (route, { method = "POST", body, token = "config-test-token", profile = "default", workspaceHeader = workspace, rawBody } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (profile !== null) headers["x-pi-nook-profile-id"] = profile;
    if (workspaceHeader !== null) headers["x-pi-nook-workspace"] = workspaceHeader;
    if (body !== undefined || rawBody !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(info.url + route, {
      method,
      headers,
      body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await res.json().catch(() => null);
    return { status: res.status, payload };
  };

  // 1. Auth, health, profile guard, bad JSON, unknown route.
  const authMissing = await request("/providers", { method: "GET", token: null });
  ok(authMissing.status === 401 && authMissing.payload.ok === false, "bridge rejects missing auth");
  const authWrong = await request("/providers", { method: "GET", token: "wrong" });
  ok(authWrong.status === 401, "bridge rejects wrong token");
  const health = await request("/health", { method: "GET" });
  ok(health.status === 200 && health.payload.service === "pi-nook-config" && health.payload.activeProfileId === "default", "health route works with auth");
  const stale = await request("/providers/save", { body: { providerId: "x" }, profile: "other" });
  ok(stale.status === 409 && stale.payload.code === "PROFILE_CHANGED" && /Active profile changed/.test(stale.payload.error), "profile guard rejects stale header");
  const missingProfile = await request("/providers", { method: "GET", profile: null });
  ok(missingProfile.status === 409 && /Missing active-profile header/.test(missingProfile.payload.error), "profile guard requires profile header");
  const badJson = await request("/providers/save", { rawBody: "{ nope" });
  ok(badJson.status === 400 && badJson.payload.ok === false, "invalid JSON returns 400");
  const unknownRoute = await request("/nope", { method: "GET" });
  ok(unknownRoute.status === 404 && /Unknown nook-config bridge route/.test(unknownRoute.payload.error), "unknown bridge route returns 404");
  const missingWorkspace = await request("/skills", { method: "GET", workspaceHeader: null });
  ok(missingWorkspace.status === 400 && /Workspace/.test(missingWorkspace.payload.error), "skills route requires a valid workspace header");

  // 2. Providers: list, save custom endpoint with write-only key, masked output, update without key.
  const providers0 = await request("/providers", { method: "GET" });
  ok(providers0.status === 200 && Array.isArray(providers0.payload.providers) && providers0.payload.providers.length > 5, "providers list returns catalog");
  const saved = await request("/providers/save", {
    body: {
      providerId: "custom-test-endpoint",
      name: "Test Endpoint",
      mode: "api_key",
      apiKey: SECRET,
      baseUrl: "https://api.example.test/v1/",
      api: "openai-completions",
      models: [{ id: "test-model", name: "Test Model", reasoning: true, contextWindow: 64000, maxTokens: 4096, modalities: { image: true, audio: false, video: false } }],
      setDefault: true,
      defaultModel: "test-model",
    },
  });
  ok(saved.status === 200 && saved.payload.ok === true && saved.payload.providerId === "custom-test-endpoint", "custom provider save succeeds: " + JSON.stringify(saved.payload.error || ""));
  ok(saved.payload.keyStored === true && saved.payload.provider?.configured === true && saved.payload.provider?.baseUrl === "https://api.example.test/v1", "saved provider is configured and baseUrl normalized");
  ok(saved.payload.provider?.keyMasked && saved.payload.provider.keyMasked !== SECRET && /••••/.test(saved.payload.provider.keyMasked), "provider key masked in result");
  ok(!JSON.stringify(saved.payload).includes(SECRET), "secret never appears in provider save response");
  ok(saved.payload.defaultProvider === "custom-test-endpoint" && saved.payload.defaultModel === "test-model", "setDefault updates settings default provider/model");
  const savedModel = saved.payload.provider?.models?.find((m) => m.id === "test-model");
  ok(savedModel?.name === "Test Model" && savedModel?.reasoning === true && savedModel?.contextWindow === 64000 && savedModel?.maxTokens === 4096, "saved provider exposes full model metadata incl maxTokens");
  ok(savedModel?.modalities?.image === true && savedModel?.modalities?.audio === false && savedModel?.modalities?.video === false && savedModel?.modalitiesSource === "explicit", "saved provider exposes explicit input modalities");
  const authFile = path.join(agentDir, "auth.json");
  ok(existsSync(authFile) && (statSync(authFile).mode & 0o777) === 0o600, "auth.json stored 0600");
  ok(readFileSync(authFile, "utf8").includes(SECRET), "main process persisted the key");
  const listAfter = await request("/providers", { method: "GET" });
  ok(!JSON.stringify(listAfter.payload).includes(SECRET), "providers list never reveals the secret");
  ok(listAfter.payload.providers.find((p) => p.id === "custom-test-endpoint")?.keyMasked?.startsWith("••••"), "providers list exposes masked key only");
  ok(events.some((e) => e.type === "providers"), "provider save notifies main callback");

  events.length = 0;
  const updated = await request("/providers/save", {
    body: {
      providerId: "custom-test-endpoint",
      baseUrl: "https://api.example.test/v2",
      models: [{ id: "test-model" }, { id: "test-model-2" }],
    },
  });
  ok(updated.status === 200 && updated.payload.keyStored === true && updated.payload.models.length === 2, "update without apiKey keeps stored key and updates models");
  const updatedTestModel = updated.payload.provider?.models?.find((m) => m.id === "test-model");
  ok(updatedTestModel?.name === "Test Model" && updatedTestModel?.reasoning === true && updatedTestModel?.contextWindow === 64000 && updatedTestModel?.maxTokens === 4096, "id-only models update preserves name/reasoning/contextWindow/maxTokens");
  ok(updatedTestModel?.modalities?.image === true && updatedTestModel?.modalityOverrides?.image === true, "id-only models update preserves explicit modalities");
  const noModelsUpdate = await request("/providers/save", { body: { providerId: "custom-test-endpoint", baseUrl: "https://api.example.test/v2" } });
  const noModelsTest = noModelsUpdate.payload?.provider?.models?.find((m) => m.id === "test-model");
  ok(noModelsUpdate.status === 200 && noModelsUpdate.payload?.provider?.models?.length === 2 && noModelsTest?.maxTokens === 4096 && noModelsTest?.name === "Test Model" && noModelsUpdate.payload.provider.models.some((m) => m.id === "test-model-2"), "providers.save without models preserves model metadata and maxTokens");
  const noModelsDisk = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
  ok(noModelsDisk.providers["custom-test-endpoint"].models.find((m) => m.id === "test-model")?.maxTokens === 4096, "maxTokens persisted in models.json after save without models");
  ok(!JSON.stringify(updated.payload).includes(SECRET), "update response never reveals stored secret");
  ok(readFileSync(authFile, "utf8").includes(SECRET), "stored key survives update without apiKey");
  const badField = await request("/providers/save", { body: { providerId: "custom-x", bogus: 1 } });
  ok(badField.status === 400 && /Unsupported Provider save field/.test(badField.payload.error), "unknown provider field rejected");
  const badMode = await request("/providers/save", { body: { providerId: "custom-x", mode: "magic" } });
  ok(badMode.status === 400 && /mode must be one of/.test(badMode.payload.error), "invalid provider mode rejected");
  const badCustom = await request("/providers/save", { body: { providerId: "custom-x", mode: "custom", baseUrl: "https://api.example.test/v1", models: [] } });
  ok(badCustom.status === 400, "custom provider requires models");
  const badModalities = await request("/providers/save", { body: { providerId: "custom-x", mode: "custom", baseUrl: "https://api.example.test/v1", models: [{ id: "m", modalities: { image: "yes" } }] } });
  ok(badModalities.status === 400 && /modality image must be a boolean/.test(badModalities.payload?.error || ""), "invalid modality value rejected by nook_config validation");
  const envMode = await request("/providers/save", { body: { providerId: "custom-test-endpoint", mode: "env", envVar: "TEST_ENDPOINT_KEY" } });
  ok(envMode.status === 200 && envMode.payload.keyStored === false, "env mode removes stored key reference: " + JSON.stringify(envMode.payload));
  ok(!readFileSync(authFile, "utf8").includes(SECRET), "env mode deletes stored key from auth.json");
  const badCustomDefault = await request("/providers/save", { body: { providerId: "custom-test-endpoint", baseUrl: "https://api.example.test/v2", setDefault: true, defaultModel: "nonexistent-model" } });
  ok(badCustomDefault.status === 400 && /Unknown model/.test(badCustomDefault.payload?.error || ""), "providers.save rejects unknown defaultModel for custom provider catalog");

  // PROV-3: preset env override keeps custom env variable through nook_config save.
  process.env.CUSTOM_PRESET_ENV = "env-preset-secret-value-123";
  const presetEnvSave = await request("/providers/save", { body: { providerId: "openai", mode: "env", envVar: "CUSTOM_PRESET_ENV" } });
  ok(presetEnvSave.status === 200 && presetEnvSave.payload.provider?.envVar === "CUSTOM_PRESET_ENV" && presetEnvSave.payload.provider?.envConfigured?.includes("CUSTOM_PRESET_ENV") && presetEnvSave.payload.provider?.source === "env", "preset envVar/envConfigured returned by nook_config provider save");
  const presetEnvResave = await request("/providers/save", { body: { providerId: "openai" } });
  ok(presetEnvResave.status === 200 && presetEnvResave.payload.provider?.envVar === "CUSTOM_PRESET_ENV" && presetEnvResave.payload.provider?.source === "env", "providers.save without mode/envVar keeps preset env override");
  delete process.env.CUSTOM_PRESET_ENV;

  // PROV-7: preset baseUrl/api overrides roundtrip and clear via nook_config.
  const presetOverride = await request("/providers/save", { body: { providerId: "deepseek", mode: "env", envVar: "DEEPSEEK_API_KEY", baseUrl: "https://proxy.example/v1", api: "openai-responses" } });
  ok(presetOverride.status === 200 && presetOverride.payload.provider?.baseUrl === "https://proxy.example/v1" && presetOverride.payload.provider?.api === "openai-responses", "preset overrides saved via nook_config");
  const presetClear = await request("/providers/save", { body: { providerId: "deepseek", mode: "env", envVar: "DEEPSEEK_API_KEY", baseUrl: "", api: "openai-completions" } });
  ok(presetClear.status === 200 && presetClear.payload.provider?.baseUrl === "https://api.deepseek.com/v1" && presetClear.payload.provider?.api === "openai-completions", "explicit empty baseUrl/preset default api clear overrides via nook_config");
  const presetClearDisk = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
  ok(!presetClearDisk.providers?.deepseek?.baseUrl && !presetClearDisk.providers?.deepseek?.api, "cleared preset overrides removed from models.json via nook_config");

  // 3. Permissions: inspect, update tool/bash/sandbox, validation, reset.
  const perm0 = await request("/permissions", { method: "GET" });
  ok(perm0.status === 200 && perm0.payload.config?.mode === "smart" && Array.isArray(perm0.payload.catalog) && perm0.payload.catalog.some((e) => e.name === "nook_config" && e.risk === "write" && e.defaultDecision === "ask"), "permissions snapshot includes nook_config catalog entry");
  const perm1 = await request("/permissions/update", {
    body: {
      mode: "smart",
      tools: { bash: "ask", "mcp__*": "deny", todo: "allow" },
      bash: {
        activePresetIds: ["dangerous-deny", "safe-readonly"],
        addCustomRules: [{ match: "^npm\\s+run\\s+test(?:\\s|$)", decision: "allow", note: "tests" }],
      },
      sandbox: { mode: "workspace-write", network: "off", failClosed: true, extraWritablePaths: ["/tmp/allowed-dir"] },
    },
  });
  ok(perm1.status === 200 && perm1.payload.changed === true, "permissions update succeeds: " + JSON.stringify(perm1.payload.error || ""));
  ok(perm1.payload.config.tools.bash === "ask" && perm1.payload.config.tools["mcp__*"] === "deny" && perm1.payload.config.tools.todo === "allow", "tool rules applied");
  ok(perm1.payload.config.bash.activePresetIds.includes("safe-readonly") && perm1.payload.config.bash.customRules.length === 1, "bash presets and custom rule applied");
  ok(perm1.payload.config.bash.customRules[0].decision === "allow" && perm1.payload.config.bash.customRules[0].note === "tests", "custom rule stored with decision/note");
  ok(perm1.payload.config.sandbox.mode === "workspace-write" && perm1.payload.config.sandbox.extraWritablePaths[0] === "/tmp/allowed-dir", "sandbox update applied");
  ok(existsSync(path.join(agentDir, "permissions.json")) && (statSync(path.join(agentDir, "permissions.json")).mode & 0o777) === 0o600, "permissions.json written 0600");
  ok(events.some((e) => e.type === "permissions"), "permissions update notifies main callback");
  const ruleId = perm1.payload.config.bash.customRules[0].id;

  const dangerousRule = await request("/permissions/update", { body: { bash: { addCustomRules: [{ match: "^rm\\s+-rf\\s+/", decision: "allow" }] } } });
  ok(dangerousRule.status === 400 && /rejected|dangerous/i.test(dangerousRule.payload.error), "dangerous allow rule rejected: " + dangerousRule.payload.error);
  const broadRule = await request("/permissions/update", { body: { bash: { addCustomRules: [{ match: "^.*$", decision: "allow" }] } } });
  ok(broadRule.status === 400, "wildcard-only allow rule rejected");
  const badRegex = await request("/permissions/update", { body: { bash: { addCustomRules: [{ match: "[unclosed", decision: "deny" }] } } });
  ok(badRegex.status === 400 && /invalid regex/i.test(badRegex.payload.error), "invalid regex rule rejected");
  const badToolName = await request("/permissions/update", { body: { tools: { "bad tool name": "allow" } } });
  ok(badToolName.status === 400 && /Invalid tool name/.test(badToolName.payload.error), "invalid tool name rejected");
  const badDecision = await request("/permissions/update", { body: { tools: { bash: "maybe" } } });
  ok(badDecision.status === 400 && /must be allow, ask, deny or null/.test(badDecision.payload.error), "invalid tool decision rejected");
  const badPreset = await request("/permissions/update", { body: { bash: { activePresetIds: ["nope"] } } });
  ok(badPreset.status === 400 && /Unknown bash preset/.test(badPreset.payload.error), "unknown bash preset rejected");
  const badSandboxPath = await request("/permissions/update", { body: { sandbox: { extraWritablePaths: ["relative/path"] } } });
  ok(badSandboxPath.status === 400 && /absolute/.test(badSandboxPath.payload.error), "relative sandbox writable path rejected");
  const traversalSandboxPath = await request("/permissions/update", { body: { sandbox: { extraWritablePaths: ["/tmp/../etc"] } } });
  ok(traversalSandboxPath.status === 400 && /parent segments/.test(traversalSandboxPath.payload.error), "sandbox path with .. rejected");
  const badMode2 = await request("/permissions/update", { body: { mode: "yolo" } });
  ok(badMode2.status === 400 && /Permission mode must be one of/.test(badMode2.payload.error), "invalid permission mode rejected");
  const removeRule = await request("/permissions/update", { body: { bash: { removeCustomRuleIds: [ruleId] }, tools: { todo: null } } });
  ok(removeRule.status === 200 && removeRule.payload.config.bash.customRules.length === 0 && !("todo" in removeRule.payload.config.tools), "custom rule and tool rule removed with null/ids");
  const missingRule = await request("/permissions/update", { body: { bash: { removeCustomRuleIds: ["missing"] } } });
  ok(missingRule.status === 404 && /not found/i.test(missingRule.payload.error), "removing unknown bash rule returns 404");
  const reset = await request("/permissions/update", { body: { reset: true } });
  ok(reset.status === 200 && reset.payload.config.mode === "smart" && Object.keys(reset.payload.config.tools).length === 0, "reset restores default permissions");
  const resetMixed = await request("/permissions/update", { body: { reset: true, mode: "never-ask" } });
  ok(resetMixed.status === 400 && /cannot be combined/.test(resetMixed.payload.error), "reset cannot be mixed with other permission changes");

  // 4. Settings: whitelisted Pi/UI prefs, unknown keys preserved/rejected, themeId rejected.
  const settings0 = await request("/settings", { method: "GET" });
  ok(settings0.status === 200 && settings0.payload.profileId === "default" && settings0.payload.pi?.defaultThinkingLevel === "medium" && settings0.payload.ui?.density === "comfortable", "settings get returns pi + ui snapshot");
  const piSet = await request("/settings/update", { body: { pi: { defaultThinkingLevel: "high", hideThinkingBlock: true, defaultProvider: "custom-test-endpoint", defaultModel: "test-model" } } });
  ok(piSet.status === 200 && piSet.payload.pi?.defaultThinkingLevel === "high" && piSet.payload.pi?.hideThinkingBlock === true, "whitelisted pi settings update succeeds: " + JSON.stringify(piSet.payload.error || ""));
  ok(piSet.payload.pi?.defaultProvider === "custom-test-endpoint" && piSet.payload.pi?.defaultModel === "test-model", "configured provider accepted for defaults");
  const badModel = await request("/settings/update", { body: { pi: { defaultProvider: "custom-test-endpoint", defaultModel: "nonexistent-model" } } });
  ok(badModel.status === 400 && /Unknown model/.test(badModel.payload?.error || ""), "unknown model rejected in settings for provider with known catalog");
  const afterBadModelDisk = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  ok(afterBadModelDisk.defaultProvider === "custom-test-endpoint" && afterBadModelDisk.defaultModel === "test-model", "rejected unknown model leaves settings defaults unchanged");
  const providerOnlySwitch = await request("/settings/update", { body: { pi: { defaultProvider: "openai" } } });
  ok(providerOnlySwitch.status === 200 && providerOnlySwitch.payload.pi?.defaultProvider === "openai" && providerOnlySwitch.payload.pi?.defaultModel === null, "provider-only settings update clears stale defaultModel");
  const restoredDefaults = await request("/settings/update", { body: { pi: { defaultProvider: "custom-test-endpoint", defaultModel: "test-model" } } });
  ok(restoredDefaults.status === 200 && restoredDefaults.payload.pi?.defaultProvider === "custom-test-endpoint" && restoredDefaults.payload.pi?.defaultModel === "test-model", "valid provider/model pair accepted after switch");
  const settingsDisk = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  ok(settingsDisk.customKeep === "verbatim" && settingsDisk.theme === "nocturne", "unknown settings.json keys preserved");
  const badPiKey = await request("/settings/update", { body: { pi: { bogus: true } } });
  ok(badPiKey.status === 400 && /Unsupported settings field/.test(badPiKey.payload.error), "unknown pi settings key rejected");
  const badProvider = await request("/settings/update", { body: { pi: { defaultProvider: "no-such-provider" } } });
  ok(badProvider.status === 400 && /Unknown provider/.test(badProvider.payload.error), "unknown provider rejected in settings");
  const badThinking = await request("/settings/update", { body: { pi: { defaultThinkingLevel: "ultra" } } });
  ok(badThinking.status === 400, "invalid thinking level rejected");
  events.length = 0;
  const uiSet = await request("/settings/update", { body: { ui: { density: "compact", reducedMotion: true, contrast: "high", uiLanguage: "ru", ide: { tabSize: 4 } } } });
  ok(uiSet.status === 200 && uiSet.payload.ui?.density === "compact" && uiSet.payload.ui?.reducedMotion === true && uiSet.payload.ui?.ide?.tabSize === 4, "whitelisted ui prefs update succeeds: " + JSON.stringify(uiSet.payload.error || ""));
  ok(uiSet.payload.ui?.uiLanguage === "ru", "uiLanguage updated");
  ok(events.some((e) => e.type === "broadcast" && e.channel === "i18n:changed" && e.payload?.uiLanguage === "ru"), "uiLanguage update broadcasts i18n:changed");
  const uiDisk = JSON.parse(readFileSync(path.join(tmp, "pi-nook", "prefs.json"), "utf8"));
  ok(uiDisk.ui?.density === "compact" && uiDisk.ui?.reducedMotion === true, "ui prefs persisted in prefs.json");
  const themeIdRejected = await request("/settings/update", { body: { ui: { themeId: "neon-arcade" } } });
  ok(themeIdRejected.status === 400 && /theme tool/.test(themeIdRejected.payload.error), "ui.themeId rejected with theme tool guidance");
  const badUiKey = await request("/settings/update", { body: { ui: { unknownPref: 1 } } });
  ok(badUiKey.status === 400 && /Unsupported UI preference/.test(badUiKey.payload.error), "unknown ui pref rejected");
  const badDensity = await request("/settings/update", { body: { ui: { density: "ultra" } } });
  ok(badDensity.status === 400, "invalid ui density rejected");
  const emptySettings = await request("/settings/update", { body: {} });
  ok(emptySettings.status === 400 && /requires pi and\/or ui/.test(emptySettings.payload.error), "empty settings update rejected");

  // 5. Skills: builtin source, create/list/toggle/remove with path guards and project trust.
  const skills0 = await request("/skills", { method: "GET" });
  ok(skills0.status === 200 && skills0.payload.skills?.some((s) => s.name === "nook-test-always" && s.source === "builtin" && s.alwaysOn === true) && skills0.payload.skills?.some((s) => s.name === "base-test" && s.source === "builtin"), "skills list includes builtin always-on and base skills");
  ok(skills0.payload.projectTrusted === false, "project starts untrusted");
  const created = await request("/skills/create", {
    body: { scope: "user", name: "my-user-skill", description: "A custom user skill", body: "# My skill\n\nDo the thing.\n" },
  });
  ok(created.status === 200 && created.payload.ok === true && created.payload.scope === "user" && created.payload.created === true, "user skill create succeeds: " + JSON.stringify(created.payload.error || ""));
  const userSkillPath = created.payload.path;
  ok(userSkillPath === path.join(agentDir, "skills", "my-user-skill", "SKILL.md"), "user skill path inside agent skills root: " + userSkillPath);
  ok(existsSync(userSkillPath) && (statSync(userSkillPath).mode & 0o777) === 0o600, "user SKILL.md written 0600");
  const skillDisk = readFileSync(userSkillPath, "utf8");
  ok(skillDisk.startsWith("---\nname: my-user-skill\ndescription: >-\n  A custom user skill\n---\n"), "skill file frontmatter is generated safely: " + JSON.stringify(skillDisk.slice(0, 80)));
  const skills1 = await request("/skills", { method: "GET" });
  const createdEntry = skills1.payload.skills.find((s) => s.name === "my-user-skill");
  ok(createdEntry && createdEntry.status === "ok" && createdEntry.enabled === true && createdEntry.source === "user" && createdEntry.scope === "user", "created skill is valid and listed");
  ok(events.some((e) => e.type === "skills"), "skill create notifies main callback");

  const dup = await request("/skills/create", { body: { scope: "user", name: "my-user-skill", description: "Dup", body: "Body" } });
  ok(dup.status === 409 && /already exists/.test(dup.payload.error), "duplicate skill rejected without overwrite");
  const overwrite = await request("/skills/create", { body: { scope: "user", name: "my-user-skill", description: "Updated", body: "Body v2", overwrite: true } });
  ok(overwrite.status === 200 && overwrite.payload.overwritten === true && readFileSync(userSkillPath, "utf8").includes("Body v2"), "overwrite updates existing skill");
  const reserved = await request("/skills/create", { body: { scope: "user", name: "nook-test-always", description: "Shadow", body: "Nope" } });
  ok(reserved.status === 409 && /reserved/.test(reserved.payload.error), "always-on builtin name is reserved");
  for (const [badName, label] of [["Bad_Name", "uppercase/underscore"], ["../escape", "traversal"], ["-leading", "leading hyphen"], ["a--b", "double hyphen"]]) {
    const bad = await request("/skills/create", { body: { scope: "user", name: badName, description: "Bad", body: "Body" } });
    ok(bad.status === 400, "invalid skill name rejected (" + label + ")");
  }
  const noDesc = await request("/skills/create", { body: { scope: "user", name: "no-desc", description: "   ", body: "Body" } });
  ok(noDesc.status === 400 && /description is required/i.test(noDesc.payload.error), "empty skill description rejected");
  const noBody = await request("/skills/create", { body: { scope: "user", name: "no-body", description: "Desc", body: "  " } });
  ok(noBody.status === 400 && /body is required/i.test(noBody.payload.error), "empty skill body rejected");

  const projectUntrusted = await request("/skills/create", { body: { scope: "project", name: "proj-skill", description: "Project skill", body: "# Project skill\n" } });
  ok(projectUntrusted.status === 403 && /not trusted/i.test(projectUntrusted.payload.error), "project skill creation requires trust");
  ok(!existsSync(path.join(workspace, ".pi", "skills", "proj-skill")), "untrusted project skill wrote nothing");
  trustModule.setProjectTrust(agentDir, workspace, true);
  const projectCreated = await request("/skills/create", { body: { scope: "project", name: "proj-skill", description: "Project skill", body: "# Project skill\n" } });
  ok(projectCreated.status === 200 && projectCreated.payload.path === path.join(workspace, ".pi", "skills", "proj-skill", "SKILL.md"), "trusted project skill created under .pi/skills");
  const skills2 = await request("/skills", { method: "GET" });
  ok(skills2.payload.skills.find((s) => s.name === "proj-skill")?.scope === "project", "project skill listed with project scope");
  trustModule.setProjectTrust(agentDir, workspace, false);
  const skillsUntrusted = await request("/skills", { method: "GET" });
  ok(!skillsUntrusted.payload.skills.some((s) => s.name === "proj-skill"), "project skill hidden again after untrust");

  // Toggle: base builtin and user skill toggleable, always-on rejected.
  const toggleAlways = await request("/skills/toggle", { body: { path: path.join(builtinDir, "nook-test-always", "SKILL.md"), enabled: false } });
  ok(toggleAlways.status === 403 && /always on/i.test(toggleAlways.payload.error), "always-on skill toggle rejected: " + JSON.stringify(toggleAlways.payload));
  const disableBase = await request("/skills/toggle", { body: { path: path.join(builtinDir, "base-test", "SKILL.md"), enabled: false } });
  ok(disableBase.status === 200 && disableBase.payload.changed === true && disableBase.payload.skill?.enabled === false, "base builtin skill disabled");
  const disableUser = await request("/skills/toggle", { body: { path: userSkillPath, enabled: false } });
  ok(disableUser.status === 200 && disableUser.payload.changed === true && disableUser.payload.skill?.enabled === false, "user skill disabled");
  const enableUser = await request("/skills/toggle", { body: { path: userSkillPath, enabled: true } });
  ok(enableUser.status === 200 && enableUser.payload.changed === true && enableUser.payload.skill?.enabled === true, "user skill re-enabled");
  const toggleMissing = await request("/skills/toggle", { body: { path: path.join(agentDir, "skills", "ghost", "SKILL.md"), enabled: false } });
  ok(toggleMissing.status === 404, "unknown skill toggle returns 404");

  // Remove: confirm gate, managed root guard, always-on guard, symlink escape guard.
  const removeNoConfirm = await request("/skills/remove", { body: { path: userSkillPath } });
  ok(removeNoConfirm.status === 409 && /confirm: true/.test(removeNoConfirm.payload.error), "skill remove requires confirm: true");
  const removeAlways = await request("/skills/remove", { body: { path: path.join(builtinDir, "nook-test-always", "SKILL.md"), confirm: true } });
  ok(removeAlways.status === 403 && /always on/i.test(removeAlways.payload.error), "always-on skill cannot be removed");
  const removeBase = await request("/skills/remove", { body: { path: path.join(builtinDir, "base-test", "SKILL.md"), confirm: true } });
  ok(removeBase.status === 403 && /read-only/.test(removeBase.payload.error), "builtin skill cannot be removed");
  const outsideSkill = path.join(tmp, "outside-skill");
  writeSkill(outsideSkill, "---\nname: outside-skill\ndescription: Outside\n---\nOutside\n");
  mkdirSync(path.join(agentDir, "skills"), { recursive: true });
  const { symlinkSync } = await import("node:fs");
  symlinkSync(outsideSkill, path.join(agentDir, "skills", "linked-out"));
  const removeEscape = await request("/skills/remove", { body: { path: path.join(agentDir, "skills", "linked-out", "SKILL.md"), confirm: true } });
  ok((removeEscape.status === 403 || removeEscape.status === 404) && removeEscape.payload.ok === false, "symlink escape skill remove rejected: " + JSON.stringify(removeEscape.payload));
  ok(existsSync(path.join(outsideSkill, "SKILL.md")), "outside skill untouched after rejected removal");
  rmSync(path.join(agentDir, "skills", "linked-out"), { force: true });
  const removeUser = await request("/skills/remove", { body: { path: userSkillPath, confirm: true } });
  ok(removeUser.status === 200 && removeUser.payload.removed === true && !existsSync(path.dirname(userSkillPath)), "user skill removed with confirm: true");
  const removeProjectUntrusted = await request("/skills/remove", { body: { path: path.join(workspace, ".pi", "skills", "proj-skill", "SKILL.md"), confirm: true } });
  ok(removeProjectUntrusted.status === 404 || removeProjectUntrusted.status === 403, "untrusted project skill remove blocked");
  trustModule.setProjectTrust(agentDir, workspace, true);
  const removeProject = await request("/skills/remove", { body: { path: path.join(workspace, ".pi", "skills", "proj-skill", "SKILL.md"), confirm: true } });
  ok(removeProject.status === 200 && removeProject.payload.removed === true && !existsSync(path.join(workspace, ".pi", "skills", "proj-skill")), "trusted project skill removed");
  trustModule.setProjectTrust(agentDir, workspace, false);

  // 5b. Secrets Vault: metadata-only status/list, write-only save/rotate/delete, env rejection, fail-closed.
  const vaultStatus0 = await request("/vault", { method: "GET" });
  ok(
    vaultStatus0.status === 200 &&
      vaultStatus0.payload.available === true &&
      vaultStatus0.payload.backend === "test-xor" &&
      vaultStatus0.payload.count === 0 &&
      vaultStatus0.payload.envEnabledCount === 0 &&
      vaultStatus0.payload.maxSecrets === 200 &&
      !("path" in vaultStatus0.payload),
    "vault status exposes non-secret metadata only: " + JSON.stringify(vaultStatus0.payload),
  );
  const vaultList0 = await request("/vault/secrets", { method: "GET" });
  ok(vaultList0.status === 200 && Array.isArray(vaultList0.payload.secrets) && vaultList0.payload.secrets.length === 0 && vaultList0.payload.status?.available === true, "vault list starts empty with status");

  const VAULT_SECRET = "ghp_vaultSecretValue1234567890";
  const ROTATED_SECRET = "ghp_rotatedSecretValue987654321";
  events.length = 0;
  const vaultSaved = await request("/vault/secrets/save", {
    body: { name: "GITHUB_TOKEN", value: VAULT_SECRET, description: "GitHub CLI token", category: "token" },
  });
  ok(
    vaultSaved.status === 200 &&
      vaultSaved.payload.ok === true &&
      /^sec_[a-z0-9]{8,32}$/.test(vaultSaved.payload.secret?.id || "") &&
      vaultSaved.payload.secret?.name === "GITHUB_TOKEN" &&
      vaultSaved.payload.secret?.category === "token" &&
      vaultSaved.payload.secret?.env === false &&
      vaultSaved.payload.secret?.description === "GitHub CLI token",
    "vault save returns non-secret metadata: " + JSON.stringify(vaultSaved.payload),
  );
  const vaultSecretId = vaultSaved.payload.secret.id;
  ok(!JSON.stringify(vaultSaved.payload).includes(VAULT_SECRET), "vault save response never contains the secret value");
  const vaultDirPath = path.join(vaultRoot, "vault");
  const vaultMetaPath = path.join(vaultDirPath, "metadata.json");
  const vaultSecretsPath = path.join(vaultDirPath, "secrets.json");
  ok(
    existsSync(vaultMetaPath) &&
      existsSync(vaultSecretsPath) &&
      (statSync(vaultDirPath).mode & 0o777) === 0o700 &&
      (statSync(vaultMetaPath).mode & 0o777) === 0o600 &&
      (statSync(vaultSecretsPath).mode & 0o777) === 0o600,
    "vault files are 0700/0600",
  );
  ok(
    !readFileSync(vaultMetaPath, "utf8").includes(VAULT_SECRET) &&
      !readFileSync(vaultSecretsPath, "utf8").includes(VAULT_SECRET),
    "vault stores ciphertext only and no plaintext value",
  );
  ok(
    events.some((e) => e.type === "broadcast" && e.channel === "vault:changed" && e.payload?.reason === "set" && e.payload?.id === vaultSecretId),
    "vault save broadcasts vault:changed",
  );
  const vaultList1 = await request("/vault/secrets", { method: "GET" });
  ok(
    vaultList1.status === 200 &&
      vaultList1.payload.secrets.length === 1 &&
      vaultList1.payload.secrets[0].id === vaultSecretId &&
      vaultList1.payload.secrets[0].name === "GITHUB_TOKEN" &&
      !JSON.stringify(vaultList1.payload).includes(VAULT_SECRET),
    "vault list returns metadata only and never the value",
  );

  const vaultDup = await request("/vault/secrets/save", { body: { name: "GITHUB_TOKEN", value: "other-value" } });
  ok(vaultDup.status === 400 && /already exists/i.test(vaultDup.payload.error) && !JSON.stringify(vaultDup.payload).includes(VAULT_SECRET), "duplicate vault name rejected");
  const vaultBadName = await request("/vault/secrets/save", { body: { name: "lowercase", value: "value-123" } });
  ok(vaultBadName.status === 400 && /Secret name must be/.test(vaultBadName.payload.error), "invalid vault name rejected");
  const vaultMissingValue = await request("/vault/secrets/save", { body: { name: "NO_VALUE" } });
  ok(vaultMissingValue.status === 400 && /vaultSecret is required/.test(vaultMissingValue.payload.error), "new vault secret requires a value");
  const vaultBadField = await request("/vault/secrets/save", { body: { name: "BAD_FIELD", value: "value-123", bogus: 1 } });
  ok(vaultBadField.status === 400 && /Unsupported Vault secret payload field/.test(vaultBadField.payload.error), "unknown vault field rejected");
  const vaultEnvReject = await request("/vault/secrets/save", { body: { name: "ENV_SECRET", value: VAULT_SECRET, env: true } });
  ok(
    vaultEnvReject.status === 403 &&
      vaultEnvReject.payload.code === "EFORBIDDEN" &&
      /Env injection/.test(vaultEnvReject.payload.error) &&
      !JSON.stringify(vaultEnvReject.payload).includes(VAULT_SECRET),
    "agent vault save rejects env:true with UI guidance",
  );
  const vaultDescSecret = await request("/vault/secrets/save", { body: { name: "DESC_BAD", value: "value-123", description: `token ${VAULT_SECRET}` } });
  ok(
    vaultDescSecret.status === 400 &&
      /must not contain credentials/i.test(vaultDescSecret.payload.error) &&
      !JSON.stringify(vaultDescSecret.payload).includes(VAULT_SECRET),
    "vault description rejects secret patterns without echoing them",
  );

  const vaultCipherBefore = JSON.parse(readFileSync(vaultSecretsPath, "utf8")).entries[vaultSecretId].ciphertext;
  const vaultMetaUpdate = await request("/vault/secrets/save", { body: { id: vaultSecretId, description: "Metadata only" } });
  const vaultCipherAfterMeta = JSON.parse(readFileSync(vaultSecretsPath, "utf8")).entries[vaultSecretId].ciphertext;
  ok(
    vaultMetaUpdate.status === 200 &&
      vaultMetaUpdate.payload.secret?.description === "Metadata only" &&
      vaultMetaUpdate.payload.secret?.name === "GITHUB_TOKEN" &&
      vaultCipherAfterMeta === vaultCipherBefore,
    "metadata-only vault update preserves ciphertext",
  );
  const vaultRotated = await request("/vault/secrets/save", { body: { id: vaultSecretId, value: ROTATED_SECRET } });
  const vaultCipherAfterRotate = JSON.parse(readFileSync(vaultSecretsPath, "utf8")).entries[vaultSecretId].ciphertext;
  ok(
    vaultRotated.status === 200 &&
      vaultRotated.payload.secret?.id === vaultSecretId &&
      vaultCipherAfterRotate !== vaultCipherBefore &&
      !JSON.stringify(vaultRotated.payload).includes(ROTATED_SECRET) &&
      !readFileSync(vaultSecretsPath, "utf8").includes(ROTATED_SECRET),
    "vault rotation re-encrypts without returning plaintext",
  );
  const vaultOnlyIdUpdate = await request("/vault/secrets/save", { body: { id: vaultSecretId } });
  ok(vaultOnlyIdUpdate.status === 400 && /at least one field to update/.test(vaultOnlyIdUpdate.payload.error), "update with id only rejected");

  activeVault = lockedVault;
  const vaultLockedStatus = await request("/vault", { method: "GET" });
  ok(vaultLockedStatus.status === 200 && vaultLockedStatus.payload.available === false && vaultLockedStatus.payload.backend === "locked", "locked vault reports available:false");
  const vaultLockedSet = await request("/vault/secrets/save", { body: { name: "LOCKED_SECRET", value: "locked-value-123" } });
  ok(vaultLockedSet.status === 503 && vaultLockedSet.payload.code === "EVUNAVAILABLE" && /unavailable/i.test(vaultLockedSet.payload.error), "locked vault fails closed with 503 EVUNAVAILABLE");
  activeVault = vault;

  const vaultDeleteNoConfirm = await request("/vault/secrets/delete", { body: { id: vaultSecretId } });
  ok(vaultDeleteNoConfirm.status === 409 && /confirm: true/.test(vaultDeleteNoConfirm.payload.error), "vault delete requires confirm: true");
  const vaultDeleteMissing = await request("/vault/secrets/delete", { body: { id: "sec_00000000", confirm: true } });
  ok(vaultDeleteMissing.status === 404 && /Secret not found/.test(vaultDeleteMissing.payload.error), "unknown vault secret delete returns 404");
  events.length = 0;
  const vaultDeleted = await request("/vault/secrets/delete", { body: { id: vaultSecretId, confirm: true } });
  ok(
    vaultDeleted.status === 200 &&
      vaultDeleted.payload.deleted === true &&
      vaultDeleted.payload.id === vaultSecretId &&
      vaultDeleted.payload.status?.count === 0,
    "vault delete removes the secret",
  );
  ok(
    events.some((e) => e.type === "broadcast" && e.channel === "vault:changed" && e.payload?.reason === "delete" && e.payload?.id === vaultSecretId),
    "vault delete broadcasts vault:changed",
  );
  const vaultListAfterDelete = await request("/vault/secrets", { method: "GET" });
  ok(vaultListAfterDelete.status === 200 && vaultListAfterDelete.payload.secrets.length === 0, "deleted secret disappears from vault list");

  // 6. Agent tool: schema, write-only secret, settings/permissions/skills/vault actions, standalone error.
  process.env.PI_NOOK_CONFIG_URL = info.url;
  process.env.PI_NOOK_CONFIG_TOKEN = info.token;
  process.env.PI_NOOK_PROFILE_ID = "default";
  process.env.PI_NOOK_CONFIG_WORKSPACE = workspace;
  const extMod = await jiti.import(new URL("../../agent/extensions/nook-config.ts", import.meta.url).pathname, { default: true });
  const nookConfigExtension = extMod.default ?? extMod;
  const tools = {};
  nookConfigExtension({ registerTool(def) { tools[def.name] = def; } });
  const tool = tools.nook_config;
  ok(tool && typeof tool.execute === "function", "nook_config tool registered");
  const props = tool.parameters?.properties || {};
  const actionEnum = props.action?.enum || [];
  ok(["providers.list", "providers.save", "permissions.get", "permissions.update", "settings.get", "settings.update", "skills.list", "skills.create", "skills.toggle", "skills.remove", "vault.status", "vault.list", "vault.set", "vault.delete"].every((name) => actionEnum.includes(name)), "nook_config actions match contract: " + actionEnum.join(","));
  ok(props.providerId && props.apiKey && props.permissionMode && props.tools && props.sandbox && props.pi && props.ui && props.skillName && props.skillBody && props.skillPath && props.vaultId && props.vaultName && props.vaultSecret && props.vaultDescription && props.vaultCategory && props.vaultEnv && props.confirm, "tool schema exposes domain params");
  ok(/write-only/i.test(tool.description) && /never logged\/echoed/i.test(tool.description), "tool description documents write-only keys");
  ok(/Ask\/Plan and subagents/i.test(tool.description), "tool description documents mode/subagent gating");
  ok(/vault\.status/.test(tool.description) && /vault\.delete/.test(tool.description) && /no reveal\/copy/i.test(tool.description), "tool description documents vault actions and write-only boundary");
  const guidelines = (tool.promptGuidelines || []).join("\n");
  ok(/providers\.list/.test(guidelines) && /never broaden to never-ask/.test(guidelines) && /theme tool/.test(guidelines) && /confirm: true/.test(guidelines), "guidelines cover provider, permission, theme and remove confirmation rules");
  ok(/Secrets Vault/.test(guidelines) && /vaultSecret/.test(guidelines) && /vaultEnv:true is rejected/.test(guidelines) && /never repeat vaultSecret/i.test(guidelines), "guidelines cover write-only vault flow and secret hygiene");

  const exec = async (params) => {
    const result = await tool.execute("call-1", params);
    return { text: result?.content?.[0]?.text || "", details: result?.details };
  };
  const execError = async (params) => {
    let error = null;
    try {
      await tool.execute("call-err", params);
    } catch (caught) {
      error = caught;
    }
    return error;
  };

  // Standalone TUI error.
  delete process.env.PI_NOOK_CONFIG_URL;
  delete process.env.PI_NOOK_CONFIG_TOKEN;
  const standalone = await execError({ action: "settings.get" });
  ok(standalone instanceof Error && /only available inside Pi Nook desktop/.test(standalone.message), "standalone TUI error mentions desktop-only");
  process.env.PI_NOOK_CONFIG_URL = info.url;
  process.env.PI_NOOK_CONFIG_TOKEN = info.token;
  process.env.PI_NOOK_PROFILE_ID = "default";

  const unknownAction = await execError({ action: "nope" });
  ok(unknownAction instanceof Error && /Unknown nook_config action/.test(unknownAction.message), "unknown tool action rejected");

  const toolSettings = await exec({ action: "settings.get" });
  ok(toolSettings.details?.pi && toolSettings.details?.ui && /Settings \(profile: default\)/.test(toolSettings.text), "settings.get returns snapshot and formatted text");

  const toolSave = await exec({
    action: "providers.save",
    providerId: "custom-tool-endpoint",
    name: "Tool Endpoint",
    mode: "api_key",
    apiKey: SECRET,
    baseUrl: "https://tool.example.test/v1",
    models: [{ id: "tool-model", modalities: { image: true, audio: false, video: false } }],
    setDefault: true,
    defaultModel: "tool-model",
  });
  ok(toolSave.details?.providerId === "custom-tool-endpoint" && toolSave.details?.keyStored === true, "tool providers.save succeeds");
  ok(toolSave.details?.provider?.models?.[0]?.modalities?.image === true && toolSave.details?.provider?.models?.[0]?.modalitiesSource === "explicit", "tool providers.save persists explicit model modalities");
  ok(!toolSave.text.includes(SECRET) && !JSON.stringify(toolSave.details).includes(SECRET), "tool result never contains secret");
  ok(/Key stored: yes \(write-only, never displayed\)/.test(toolSave.text), "tool text reports write-only key state");

  const toolPerm = await exec({ action: "permissions.update", permissionMode: "smart", tools: { browser: "deny" } });
  ok(toolPerm.details?.config?.tools?.browser === "deny" && /Permissions updated/.test(toolPerm.text), "tool permissions.update works");

  const toolSkillCreate = await exec({ action: "skills.create", skillScope: "user", skillName: "tool-skill", skillDescription: "Created by tool", skillBody: "# Tool skill\n" });
  ok(toolSkillCreate.details?.created === true && existsSync(toolSkillCreate.details.path), "tool skills.create writes skill via workspace header");
  const toolSkillList = await exec({ action: "skills.list" });
  ok(/tool-skill/.test(toolSkillList.text) && /nook-test-always/.test(toolSkillList.text), "tool skills.list shows user and builtin skills");
  const toolSkillToggle = await exec({ action: "skills.toggle", skillPath: toolSkillCreate.details.path, enabled: false });
  ok(toolSkillToggle.details?.changed === true && toolSkillToggle.details?.skill?.enabled === false, "tool skills.toggle disables skill");
  const toolSkillRemoveNoConfirm = await execError({ action: "skills.remove", skillPath: toolSkillCreate.details.path });
  ok(toolSkillRemoveNoConfirm instanceof Error && /confirm: true/.test(toolSkillRemoveNoConfirm.message), "tool skills.remove requires confirm");
  const toolSkillRemove = await exec({ action: "skills.remove", skillPath: toolSkillCreate.details.path, confirm: true });
  ok(toolSkillRemove.details?.removed === true, "tool skills.remove deletes skill");

  const TOOL_VAULT_SECRET = "ghp_toolVaultSecretValue1234567890";
  const toolVaultStatus = await exec({ action: "vault.status" });
  ok(toolVaultStatus.details?.available === true && /Secrets vault: available/.test(toolVaultStatus.text), "tool vault.status returns non-secret status");
  const toolVaultList0 = await exec({ action: "vault.list" });
  ok(Array.isArray(toolVaultList0.details?.secrets) && toolVaultList0.details.secrets.length === 0 && /No secrets stored\./.test(toolVaultList0.text), "tool vault.list starts empty");
  const toolVaultCreate = await exec({
    action: "vault.set",
    vaultName: "TOOL_TOKEN",
    vaultSecret: TOOL_VAULT_SECRET,
    vaultDescription: "Tool token",
    vaultCategory: "token",
  });
  ok(toolVaultCreate.details?.secret?.name === "TOOL_TOKEN" && toolVaultCreate.details?.secret?.description === "Tool token" && /Secret saved: TOOL_TOKEN/.test(toolVaultCreate.text), "tool vault.set creates metadata through bridge");
  ok(!toolVaultCreate.text.includes(TOOL_VAULT_SECRET) && !JSON.stringify(toolVaultCreate.details).includes(TOOL_VAULT_SECRET), "tool vault.set never returns the secret value");
  const toolVaultList1 = await exec({ action: "vault.list" });
  ok(/TOOL_TOKEN/.test(toolVaultList1.text) && /Values are metadata-only/.test(toolVaultList1.text), "tool vault.list formats metadata");
  ok(!toolVaultList1.text.includes(TOOL_VAULT_SECRET) && !JSON.stringify(toolVaultList1.details).includes(TOOL_VAULT_SECRET), "tool vault.list never contains secret values");
  const toolVaultEnvReject = await execError({ action: "vault.set", vaultName: "TOOL_ENV", vaultSecret: "value-123", vaultEnv: true });
  ok(toolVaultEnvReject instanceof Error && /Env injection/.test(toolVaultEnvReject.message), "tool vault.set rejects vaultEnv:true");
  const toolVaultMissingSecret = await execError({ action: "vault.set", vaultName: "TOOL_NO_VALUE" });
  ok(toolVaultMissingSecret instanceof Error && /vaultSecret is required/.test(toolVaultMissingSecret.message), "tool vault.set requires vaultSecret on create");
  const toolVaultId = toolVaultCreate.details.secret.id;
  const toolVaultMeta = await exec({ action: "vault.set", vaultId: toolVaultId, vaultDescription: "Updated description" });
  ok(toolVaultMeta.details?.secret?.description === "Updated description" && toolVaultMeta.details?.secret?.id === toolVaultId, "tool vault.set updates metadata without a secret value");
  const toolVaultDeleteNoConfirm = await execError({ action: "vault.delete", vaultId: toolVaultId });
  ok(toolVaultDeleteNoConfirm instanceof Error && /confirm: true/.test(toolVaultDeleteNoConfirm.message), "tool vault.delete requires explicit confirmation");
  const toolVaultDelete = await exec({ action: "vault.delete", vaultId: toolVaultId, confirm: true });
  ok(toolVaultDelete.details?.deleted === true && toolVaultDelete.details?.id === toolVaultId && /Deleted vault secret/.test(toolVaultDelete.text), "tool vault.delete removes the secret");
  const toolVaultListAfter = await exec({ action: "vault.list" });
  ok(Array.isArray(toolVaultListAfter.details?.secrets) && toolVaultListAfter.details.secrets.length === 0, "tool vault.list is empty after delete");

  // 7. Permission policy + runtime-state/plan/swarm/pi-runtime/context wiring.
  const policy = await jiti.import(new URL("../../agent/extensions/ui/permission-policy.ts", import.meta.url).pathname);
  const runtimeState = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname);
  const baseConfig = policy.normalizePermissionsConfig({});
  const smartVerdict = policy.resolveToolDecision("nook_config", baseConfig, { phase: "build" });
  ok(smartVerdict.decision === "ask" && /requires approval in smart mode/.test(smartVerdict.reason), "smart mode asks for nook_config");
  const planVerdict = policy.resolveToolDecision("nook_config", { ...baseConfig, mode: "never-ask" }, { phase: "plan" });
  ok(planVerdict.decision === "deny" && /blocked in plan mode/.test(planVerdict.reason), "Plan mode hard-blocks nook_config");
  const askVerdict = policy.resolveToolDecision("nook_config", { ...baseConfig, mode: "never-ask" }, { phase: "ask" });
  ok(askVerdict.decision === "deny" && /blocked in ask mode/.test(askVerdict.reason), "Ask mode hard-blocks nook_config");
  const readOnlySandbox = policy.resolveToolDecision("nook_config", { ...baseConfig, sandbox: { ...baseConfig.sandbox, mode: "read-only" } }, { phase: "build" });
  ok(readOnlySandbox.decision === "deny" && /read-only sandbox/.test(readOnlySandbox.reason), "read-only sandbox blocks nook_config");
  const filterPlan = runtimeState.filterToolsForMode(["read", "edit", "nook_config", "theme"], "plan", "sole");
  ok(!filterPlan.includes("nook_config") && !filterPlan.includes("theme") && filterPlan.includes("read"), "runtime-state hides nook_config outside build");
  const filterBuild = runtimeState.filterToolsForMode(["read", "edit", "nook_config"], "build", "sole");
  ok(filterBuild.includes("nook_config"), "runtime-state keeps nook_config in build");

  const src = (rel) => readFileSync(path.join(new URL("../..", import.meta.url).pathname, rel), "utf8");
  const runtimeSrc = src("electron/pi-runtime.ts");
  ok(runtimeSrc.includes('"nook-config.ts"'), "pi-runtime bundles nook-config extension");
  ok(runtimeSrc.includes("builtinRuntimeSkillPaths") && runtimeSrc.includes("bundledSkillsRoot") && runtimeSrc.includes("pi-skills"), "pi-runtime loads builtin skills via --skill");
  const mainSrc = src("electron/main.ts");
  ok(mainSrc.includes("new NookConfigBridge") && mainSrc.includes("PI_NOOK_CONFIG_URL") && mainSrc.includes("PI_NOOK_CONFIG_TOKEN") && mainSrc.includes("PI_NOOK_CONFIG_WORKSPACE"), "main wires nook-config bridge env");
  ok(mainSrc.includes("getSecretsVault: () =>") && src("electron/nook-config.ts").includes("vaultList()") && src("electron/nook-config-bridge.ts").includes("/vault/secrets/save"), "main wires write-only vault actions through nook-config");
  ok(src("agent/extensions/permissions.ts").includes("sanitizeInputValue") && src("electron/permissions-bridge.ts").includes("sanitizeInputValue") && src("agent/extensions/debug-log.ts").includes("redactValue"), "permission/debug payload redaction hardens vault and provider secrets");
  ok(mainSrc.includes("getBuiltinSkillsDir") && mainSrc.includes("pi-skills") && mainSrc.includes("builtinSkillsDir: getBuiltinSkillsDir()"), "main resolves builtin skills dir dev/packaged");
  const swarmSrc = src("electron/swarm.ts");
  ok(swarmSrc.includes('"nook_config"') && swarmSrc.includes('"--exclude-tools", "nook_config"'), "swarm excludes nook_config from subagents");
  ok(swarmSrc.includes('PI_NOOK_CONFIG_URL: ""') && swarmSrc.includes('PI_NOOK_CONFIG_TOKEN: ""') && swarmSrc.includes('PI_NOOK_CONFIG_WORKSPACE: ""'), "swarm zeroes nook-config bridge env for subagents");
  ok(src("agent/extensions/plan.ts").includes('"nook_config"'), "plan extension lists nook_config in non-build blocked tools");
  ok(src("agent/extensions/permissions.ts").includes('"nook_config"'), "permissions extension lists nook_config in non-build blocked tools");
  ok(src("agent/extensions/ui/runtime-state.ts").includes('"nook_config"'), "runtime-state lists nook_config hidden outside build");
  ok(src("electron/context-breakdown.ts").includes('"nook_config"'), "context-breakdown recognizes nook_config tool");
  const fallbackModel = src("src/components/permissions/model.ts");
  ok(fallbackModel.includes('name: "nook_config"'), "fallback permissions catalog includes nook_config");
  const permModel = await jiti.import(new URL("../../src/components/permissions/model.ts", import.meta.url).pathname);
  const previewSecret = "ghp_previewVaultSecret1234567890";
  const redactedPreview = permModel.redactPreviewText(JSON.stringify({ action: "vault.set", vaultName: "TOKEN", vaultSecret: previewSecret }));
  ok(!redactedPreview.includes(previewSecret) && /••••/.test(redactedPreview), "permission preview redacts JSON vaultSecret values: " + redactedPreview);
  const redactedPassphrasePreview = permModel.redactPreviewText('passphrase: SENTINEL_PASS_PHRASE_918273 "apiKey": "SENTINEL_JSON_API_KEY_918273"');
  ok(!redactedPassphrasePreview.includes("SENTINEL_PASS_PHRASE_918273") && !redactedPassphrasePreview.includes("SENTINEL_JSON_API_KEY_918273") && /••••/.test(redactedPassphrasePreview), "permission preview redacts passphrase and JSON apiKey");
  const messagesMod = await jiti.import(new URL("../../src/lib/messages.ts", import.meta.url).pathname);
  const bashSummary = messagesMod.toolSummary("bash", { command: 'curl -H "Authorization: Bearer SENTINEL_BEARER_TOKEN_918273" -d password=SENTINEL_PASSWORD_918273' });
  ok(!bashSummary.includes("SENTINEL_BEARER_TOKEN_918273") && !bashSummary.includes("SENTINEL_PASSWORD_918273") && /••••/.test(bashSummary), "toolSummary redacts bash Bearer/password args: " + bashSummary);
  const defaultSummary = messagesMod.toolSummary("mystery_tool", { note: "passphrase: SENTINEL_PASS_PHRASE_918273" });
  ok(!defaultSummary.includes("SENTINEL_PASS_PHRASE_918273") && /••••/.test(defaultSummary), "toolSummary redacts default first-string args: " + defaultSummary);
  const vaultSummary = messagesMod.toolSummary("mystery_tool", { vaultSecret: "SENTINEL_VAULT_SECRET_918273" });
  ok(!vaultSummary.includes("SENTINEL_VAULT_SECRET_918273") && /••••/.test(vaultSummary), "toolSummary redacts first-arg vaultSecret: " + vaultSummary);
  ok(src("src/components/chat/ToolCard.tsx").includes("redactPreviewText(toolSummary(name, args))")
    && src("src/components/chat/ToolCard.tsx").includes("redactPreviewText(JSON.stringify(args") && src("src/lib/messages.ts").includes('case "nook_config"'), "generic tool cards redact sensitive args and nook_config summaries use action only");
  const builder = src("electron-builder.yml");
  ok(builder.includes("from: agent/skills") && builder.includes("to: pi-skills"), "electron-builder packages agent/skills as pi-skills");
  ok(src("agent/extensions/tools-catalog.ts").includes("getActiveTools") && src("agent/extensions/tools-catalog.ts").includes("getAllTools"), "tools-catalog remains dynamic (picks up registered tool)");

  console.log("NOOK_CONFIG_OK");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (bridge) {
    try {
      bridge.stop();
    } catch {}
  }
  resetEnv();
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = oldXdg;
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}
