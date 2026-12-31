/**
 * plugins-tool — plugins bridge + agent `plugins` tool:
 * auth 401, health, profile guard 409, list/get/templates/create/update/delete/
 * enable/disable/import/export, code-plugin confirmation gate + warning,
 * invalid JSON, unknown route 404, Pi TUI unavailable, permissions matrix
 * (catalog `plugins`/Extensions/write/ask, smart/never-ask/always-ask/plan/ask/
 * read-only sandbox), plan/ask block, runtime-state tool filter.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const tmp = mkdtempSync(path.join(os.tmpdir(), "plugins-tool-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = tmp;
const baseDir = path.join(tmp, "pi-nook", "agent");
mkdirSync(baseDir, { recursive: true });
writeFileSync(path.join(baseDir, "profile.json"), JSON.stringify({ name: "Default", createdAt: "2026-01-01T00:00:00.000Z" }) + "\n");
const registryPath = path.join(tmp, "pi-nook", "plugins.json");
let bridge;
let bridgeModule;
const savedEnv = {
  url: process.env.PI_NOOK_PLUGINS_URL,
  token: process.env.PI_NOOK_PLUGINS_TOKEN,
  profile: process.env.PI_NOOK_PROFILE_ID,
};
const resetEnv = () => {
  for (const [key, value] of [
    ["PI_NOOK_PLUGINS_URL", savedEnv.url],
    ["PI_NOOK_PLUGINS_TOKEN", savedEnv.token],
    ["PI_NOOK_PROFILE_ID", savedEnv.profile],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};

try {
  await build({
    entryPoints: ["electron/plugins-bridge.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "plugins-bridge.mjs"),
    platform: "node",
  });
  bridgeModule = await import(pathToFileURL(path.join(tmp, "plugins-bridge.mjs")).href);
  const events = [];
  let mutations = 0;
  bridge = new bridgeModule.PluginsBridge({
    getBaseAgentDir: () => baseDir,
    broadcast: (channel, payload) => events.push({ channel, payload }),
    token: "plugins-test-token",
    onMutation: () => { mutations += 1; },
  });
  const info = await bridge.start();
  ok(bridge.available && /^http:\/\/127\.0\.0\.1:\d+$/.test(info.url) && info.token === "plugins-test-token", "bridge listens on loopback with bearer token");
  ok(info.url === bridge.bridgeUrl && bridge.bridgeToken === "plugins-test-token", "bridge exposes url/token");

  const request = async (route, { method = "POST", body, token = "plugins-test-token", profile = "default" } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (profile !== null) headers["x-pi-nook-profile-id"] = profile;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(info.url + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const payload = await res.json().catch(() => null);
    return { status: res.status, payload };
  };
  const authMissing = await request("/list", { method: "GET", token: null });
  ok(authMissing.status === 401 && authMissing.payload.ok === false, "bridge rejects missing auth");
  const authWrong = await request("/list", { method: "GET", token: "wrong" });
  ok(authWrong.status === 401, "bridge rejects wrong token");
  const health = await request("/health", { method: "GET" });
  ok(health.status === 200 && health.payload.service === "pi-nook-plugins" && health.payload.activeProfileId === "default", "health route works with auth");

  // Profile guard rejects stale/missing profile headers before any write.
  const staleCreate = await request("/create", { body: { name: "Stale Plugin" }, profile: "other" });
  ok(staleCreate.status === 409 && staleCreate.payload.code === "PROFILE_CHANGED" && /Active profile changed/.test(staleCreate.payload.error), "active-profile guard rejects stale profile header");
  const missingProfile = await request("/create", { body: { name: "Missing Profile" }, profile: null });
  ok(missingProfile.status === 409 && /Missing active-profile header/.test(missingProfile.payload.error), "active-profile guard requires profile header");
  ok(!existsSync(path.join(tmp, "pi-nook", "plugins")), "rejected profile request wrote no plugins");

  process.env.PI_NOOK_PLUGINS_URL = info.url;
  process.env.PI_NOOK_PLUGINS_TOKEN = info.token;
  process.env.PI_NOOK_PROFILE_ID = "default";
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const mod = await jiti.import(new URL("../../agent/extensions/plugins.ts", import.meta.url).pathname, { default: true });
  const pluginsExtension = mod.default ?? mod;
  const tools = {};
  pluginsExtension({ registerTool(def) { tools[def.name] = def; } });
  const tool = tools.plugins;
  ok(tool && typeof tool.execute === "function", "plugins tool registered");
  ok(tool.parameters?.properties?.action && tool.parameters?.properties?.confirmExtension && tool.parameters?.properties?.files && tool.parameters?.properties?.commands, "plugins tool schema exposes actions/confirmExtension/files/commands");
  ok(/Pi Nook/.test(tool.description) && /not OS-sandboxed/i.test(tool.description) && /confirmExtension/.test(tool.description) && /disabled by default/.test(tool.description), "plugins tool description states desktop-only, warning, confirmation, disabled default");
  const guidelines = (tool.promptGuidelines || []).join("\n");
  ok(/not OS-sandboxed/i.test(guidelines) && /confirmExtension/.test(guidelines) && /restartRequired/.test(guidelines), "plugins tool guidelines cover code warning/confirmation/restart");
  const exec = async (params) => {
    const result = await tool.execute("call-1", params);
    return { text: result?.content?.[0]?.text || "", details: result?.details };
  };
  const execError = async (params) => {
    let error = null;
    try { await tool.execute("call-err", params); } catch (caught) { error = caught; }
    return error;
  };

  // list empty
  const list0 = await exec({ action: "list" });
  ok(list0.details.plugins.length === 0 && list0.details.enabled.length === 0 && list0.details.maxPlugins === 32 && /Plugins \(0 total/.test(list0.text), "list returns empty library");

  // templates
  const templates = await exec({ action: "templates" });
  const templateIds = templates.details.templates.map((item) => item.id);
  ok(same(templateIds, ["empty", "skill-pack", "slash-commands", "extension-tool"]), "templates returns required templates: " + JSON.stringify(templateIds));
  const codeTemplate = templates.details.templates.find((item) => item.id === "extension-tool");
  ok(codeTemplate.runsCode === true && /not OS-sandboxed/i.test(codeTemplate.warning || "") && codeTemplate.manifest.entry === "index.ts" && codeTemplate.files["index.ts"], "extension-tool template has code entry + warning");
  ok(templates.details.templates.filter((item) => item.id !== "extension-tool").every((item) => item.runsCode === false && !item.warning), "data-only templates have no code/warning");
  ok(/runs local code/.test(templates.text) && /Warning \(extension-tool\)/.test(templates.text), "templates text mentions code warning");

  // create data plugin
  events.length = 0;
  const created = await exec({
    action: "create",
    name: "Tool Data",
    description: "Created by tool",
    tags: ["tool"],
    skills: ["skills/tool.md"],
    commands: [{ name: "tool-cmd", description: "Tool command", prompt: "Tool prompt" }],
    files: { "skills/tool.md": "---\nname: tool-skill\ndescription: Tool skill\n---\n# Tool\n" },
  });
  ok(created.details.plugin.id === "tool-data" && created.details.created === true && created.details.restartRequired === true, "create returns plugin/created/restartRequired");
  ok(created.details.plugin.enabled === false && created.details.plugin.runsCode === false && !created.details.warning, "created data plugin disabled by default");
  ok(/Plugin created: tool-data/.test(created.text) && /disabled by default/.test(created.text), "create text reports disabled default");
  ok(existsSync(path.join(tmp, "pi-nook", "plugins", "tool-data", "plugin.json")), "create stores plugin.json under global plugins dir");
  ok((statSync(path.join(tmp, "pi-nook", "plugins", "tool-data", "plugin.json")).mode & 0o777) === 0o600, "created manifest 0600");
  ok(!existsSync(registryPath), "create does not auto-enable/write registry");
  ok(events.some((e) => e.channel === "plugins:changed" && e.payload.restartRequired === true && e.payload.id === "tool-data"), "create broadcasts plugins:changed");
  ok(mutations >= 1, "create triggers onMutation callback");

  // get/update
  const got = await exec({ action: "get", id: "tool-data" });
  ok(got.details.plugin.id === "tool-data" && got.details.files["skills/tool.md"].includes("Tool skill") && /Plugin: tool-data/.test(got.text), "get returns manifest + files");
  const missingGet = await execError({ action: "get", id: "nope" });
  ok(missingGet && /Plugin not found: nope/.test(missingGet.message), "get missing plugin errors clearly");
  const createdTimestamp = created.details.plugin.createdAt;
  const updated = await exec({
    action: "update",
    id: "tool-data",
    name: "Tool Data Updated",
    commands: [{ name: "tool-cmd", description: "Updated", prompt: "Updated prompt" }],
  });
  ok(updated.details.plugin.id === "tool-data" && updated.details.plugin.name === "Tool Data Updated" && updated.details.plugin.createdAt === createdTimestamp, "update preserves id/createdAt");
  ok(/Plugin updated: tool-data/.test(updated.text), "update text reports plugin");
  const updateMissing = await execError({ action: "update", name: "No Id" });
  ok(updateMissing && /requires id|id is required/i.test(updateMissing.message), "update requires id");
  const updateUnknown = await execError({ action: "update", id: "missing-plugin", name: "Missing" });
  ok(updateUnknown && /Unknown plugin/.test(updateUnknown.message), "update unknown plugin rejected");

  // create code plugin
  events.length = 0;
  const codeCreated = await exec({
    action: "create",
    name: "Tool Code",
    description: "Runs code",
    entry: "index.ts",
    files: { "index.ts": "export default function plugin(pi) {}\n" },
  });
  const codeId = codeCreated.details.plugin.id;
  ok(codeId === "tool-code" && codeCreated.details.plugin.runsCode === true && codeCreated.details.plugin.hasEntry === true, "code plugin flagged runsCode/hasEntry");
  ok(/not OS-sandboxed/i.test(codeCreated.details.warning || "") && /Warning:/.test(codeCreated.text), "create code plugin returns warning");
  ok(events.some((e) => e.channel === "plugins:changed" && e.payload.id === codeId), "code create broadcasts plugins:changed");

  // enable code plugin requires confirmExtension
  const unconfirmed = await execError({ action: "enable", id: codeId });
  ok(unconfirmed && /confirmExtension/.test(unconfirmed.message) && /not OS-sandboxed/i.test(unconfirmed.message) && /local extension code/i.test(unconfirmed.message), "tool enable code plugin without confirm errors with warning");
  ok(!existsSync(registryPath), "unconfirmed enable wrote no registry");
  const listAfterUnconfirmed = await exec({ action: "list" });
  ok(!listAfterUnconfirmed.details.enabled.includes(codeId), "unconfirmed enable leaves plugin disabled");
  events.length = 0;
  const confirmed = await exec({ action: "enable", id: codeId, confirmExtension: true });
  ok(confirmed.details.plugin.enabled === true && confirmed.details.restartRequired === true && /not OS-sandboxed/i.test(confirmed.details.warning || ""), "confirmed enable succeeds with warning/restartRequired");
  ok(/Plugin enabled: tool-code/.test(confirmed.text) && /Restart active chats/.test(confirmed.text) && /Warning:/.test(confirmed.text), "enable text reports restart + warning");
  ok(events.some((e) => e.channel === "plugins:changed" && e.payload.id === codeId && e.payload.enabled === true && e.payload.restartRequired === true), "enable broadcasts plugins:changed");
  ok(existsSync(registryPath) && JSON.parse(readFileSync(registryPath, "utf8")).enabled.includes(codeId), "enable persists registry");

  // direct bridge: confirmation gate status/code/warning
  const directUnconfirmed = await request("/enable", { body: { id: codeId } });
  ok(directUnconfirmed.status === 409 && directUnconfirmed.payload.ok === false && directUnconfirmed.payload.code === "CONFIRMATION_REQUIRED", "bridge /enable unconfirmed returns 409 CONFIRMATION_REQUIRED");
  ok(/confirmExtension/i.test(directUnconfirmed.payload.error) && /not OS-sandboxed/i.test(directUnconfirmed.payload.warning || ""), "bridge confirmation error carries warning");
  const directConfirmed = await request("/enable", { body: { id: codeId, confirmExtension: true } });
  ok(directConfirmed.status === 200 && directConfirmed.payload.plugin.enabled === true, "bridge /enable confirm succeeds");

  // disable
  const disabled = await exec({ action: "disable", id: codeId });
  ok(disabled.details.plugin.enabled === false && disabled.details.restartRequired === true && /Plugin disabled: tool-code/.test(disabled.text), "disable plugin works without confirmation");
  ok(!JSON.parse(readFileSync(registryPath, "utf8")).enabled.includes(codeId), "disable removes id from registry");

  // enable data plugin without confirmation
  const enableData = await exec({ action: "enable", id: "tool-data" });
  ok(enableData.details.plugin.enabled === true && !enableData.details.warning, "data-only plugin enables without confirmExtension");
  const directDisable = await request("/disable", { body: { id: "tool-data" } });
  ok(directDisable.status === 200 && directDisable.payload.plugin.enabled === false, "bridge /disable works");
  const disableMissing = await execError({ action: "disable", id: "nope" });
  ok(disableMissing && /Unknown plugin/.test(disableMissing.message), "disable unknown plugin errors");

  // export (tool + bridge)
  const exported = await exec({ action: "export" });
  const bundle = JSON.parse(exported.details.json);
  ok(exported.details.count === 2 && bundle.schema === 1 && bundle.plugins.length === 2, "tool export returns bundle with two plugins");
  ok(bundle.plugins.every((plugin) => !("enabled" in plugin)) && /Exported 2 plugin/.test(exported.text), "export keeps plugins disabled (no enabled field) and reports count");
  const exportSubset = await request("/export", { body: { ids: [codeId] } });
  ok(exportSubset.status === 200 && exportSubset.payload.count === 1 && JSON.parse(exportSubset.payload.json).plugins[0].id === codeId, "bridge /export subset works");
  const exportUnknown = await request("/export", { body: { ids: ["nope"] } });
  ok(exportUnknown.status === 400 && /Unknown plugin/.test(exportUnknown.payload.error), "bridge /export unknown id errors");

  // direct bridge get (GET query + POST body) and list/templates
  const getQuery = await request(`/get?id=${encodeURIComponent("tool-data")}`, { method: "GET" });
  ok(getQuery.status === 200 && getQuery.payload.plugin.id === "tool-data", "bridge GET /get?id works");
  const getPost = await request("/get", { body: { id: "tool-data" } });
  ok(getPost.status === 200 && getPost.payload.plugin.id === "tool-data", "bridge POST /get works");
  const get404 = await request("/get?id=nope", { method: "GET" });
  ok(get404.status === 404 && get404.payload.ok === false, "bridge /get missing returns 404");
  const directList = await request("/list", { method: "GET" });
  ok(directList.status === 200 && directList.payload.plugins.length === 2 && directList.payload.maxPlugins === 32, "bridge /list returns library");
  const directTemplates = await request("/templates", { method: "GET" });
  ok(directTemplates.status === 200 && directTemplates.payload.templates.length === 4, "bridge /templates returns templates");

  // delete via tool
  const deleted = await exec({ action: "delete", id: "tool-data" });
  ok(deleted.details.deleted === true && deleted.details.plugins.length === 1 && /Deleted plugin: tool-data/.test(deleted.text), "delete removes plugin via tool");
  const deleteMissing = await exec({ action: "delete", id: "tool-data" });
  ok(deleteMissing.details.deleted === false && /Plugin not found/.test(deleteMissing.text), "delete missing reports not found");

  // import via tool: bundle skips existing, imports missing; no auto-enable
  events.length = 0;
  const imported = await exec({ action: "import", json: exported.details.json });
  ok(imported.details.imported.length === 1 && imported.details.imported[0].id === "tool-data" && imported.details.skipped.length === 1, "tool import bundle imports deleted plugin and skips existing");
  ok(imported.details.skipped[0].id === codeId && /already exists/i.test(imported.details.skipped[0].reason), "import skip reason reports existing");
  ok(imported.details.enabled.length === 0 && imported.details.plugins.every((plugin) => !plugin.enabled), "import never auto-enables plugins");
  ok(/Imported 1 plugin/.test(imported.text) && /stay disabled/.test(imported.text), "import text mentions disabled default");
  ok(events.some((e) => e.channel === "plugins:changed" && Array.isArray(e.payload.imported)), "import broadcasts plugins:changed");
  const importedSingle = await exec({ action: "import", data: { id: "imported-single", name: "Imported Single", description: "x" } });
  ok(importedSingle.details.imported.length === 1 && importedSingle.details.imported[0].id === "imported-single", "tool import single data object");
  const importBad = await execError({ action: "import", json: "{broken" });
  ok(importBad && /Invalid plugin import JSON/.test(importBad.message), "tool import invalid JSON errors");
  const importNoData = await execError({ action: "import" });
  ok(importNoData && /import requires json/.test(importNoData.message), "tool import requires payload");

  // unknown route / invalid JSON body
  const unknownRoute = await request("/nope", { body: {} });
  ok(unknownRoute.status === 404 && unknownRoute.payload.ok === false, "unknown bridge route returns 404");
  const badJson = await fetch(info.url + "/create", {
    method: "POST",
    headers: { Authorization: "Bearer plugins-test-token", "x-pi-nook-profile-id": "default", "content-type": "application/json" },
    body: "{not json",
  }).then((r) => r.json());
  ok(badJson.ok === false && /Invalid JSON/.test(badJson.error), "invalid JSON body rejected");

  // unknown action
  const unknownAction = await execError({ action: "explode" });
  ok(unknownAction && /Unknown plugins action/.test(unknownAction.message), "unknown tool action rejected");

  // Pi TUI unavailable (no bridge env)
  delete process.env.PI_NOOK_PLUGINS_URL;
  delete process.env.PI_NOOK_PLUGINS_TOKEN;
  const unavailable = await execError({ action: "list" });
  ok(unavailable && /only available inside Pi Nook desktop/.test(unavailable.message), "tool fails clearly without bridge (Pi TUI)");
  resetEnv();

  // Permissions policy matrix for plugins.
  const policy = await jiti.import(new URL("../../agent/extensions/ui/permission-policy.ts", import.meta.url).pathname);
  const permissionsModel = await jiti.import(new URL("../../src/components/permissions/model.ts", import.meta.url).pathname);
  const baseConfig = policy.normalizePermissionsConfig({
    version: 1,
    mode: "smart",
    tools: {},
    bash: { activePresetIds: [], presets: [], customRules: [] },
    sandbox: { mode: "off", network: "off", failClosed: false, extraWritablePaths: [] },
  });
  const entry = policy.buildToolCatalog().find((item) => item.name === "plugins");
  ok(entry && entry.risk === "write" && entry.defaultDecision === "ask" && entry.group === "Extensions", "plugins catalogued as write/ask in Extensions");
  const fallbackEntry = (permissionsModel.FALLBACK_CATALOG || []).find((item) => item.name === "plugins");
  ok(fallbackEntry && fallbackEntry.group === "Extensions" && fallbackEntry.risk === "write" && fallbackEntry.defaultDecision === "ask", "plugins present in FALLBACK_CATALOG Extensions/write/ask");
  const smartVerdict = policy.resolveToolDecision("plugins", baseConfig, { phase: "build" });
  ok(smartVerdict.decision === "ask" && /requires approval in smart mode/.test(smartVerdict.reason), "smart mode asks for plugins");
  const neverAsk = policy.resolveToolDecision("plugins", { ...baseConfig, mode: "never-ask" }, { phase: "build" });
  ok(neverAsk.decision === "allow", "never-ask allows plugins");
  const alwaysAsk = policy.resolveToolDecision("plugins", { ...baseConfig, mode: "always-ask" }, { phase: "build" });
  ok(alwaysAsk.decision === "ask", "always-ask asks for plugins");
  const planDenied = policy.resolveToolDecision("plugins", { ...baseConfig, mode: "never-ask" }, { phase: "plan" });
  ok(planDenied.decision === "deny" && /blocked in plan mode/.test(planDenied.reason), "Plan mode denies plugins even in never-ask");
  const askDenied = policy.resolveToolDecision("plugins", { ...baseConfig, mode: "never-ask" }, { phase: "ask" });
  ok(askDenied.decision === "deny" && /blocked in ask mode/.test(askDenied.reason), "Ask mode denies plugins");
  const explicitAllow = policy.resolveToolDecision("plugins", { ...baseConfig, tools: { plugins: "allow" } }, { phase: "build" });
  ok(explicitAllow.decision === "allow", "explicit allow rule permits plugins");
  const readOnlySandbox = policy.resolveToolDecision("plugins", { ...baseConfig, sandbox: { ...baseConfig.sandbox, mode: "read-only" } }, { phase: "build" });
  ok(readOnlySandbox.decision === "deny" && /read-only sandbox/.test(readOnlySandbox.reason), "read-only sandbox denies plugins");

  // runtime-state filter and plan/ask guard.
  const runtimeState = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname);
  const planFiltered = runtimeState.filterToolsForMode(["read", "edit", "plugins", "theme"], "plan", "sole");
  ok(!planFiltered.includes("plugins") && !planFiltered.includes("theme") && planFiltered.includes("read"), "runtime-state filter hides plugins in plan");
  const askFiltered = runtimeState.filterToolsForMode(["read", "edit", "plugins"], "ask", "sole");
  ok(!askFiltered.includes("plugins"), "runtime-state filter hides plugins in ask");
  const buildFiltered = runtimeState.filterToolsForMode(["read", "edit", "plugins"], "build", "sole");
  ok(buildFiltered.includes("plugins"), "runtime-state filter keeps plugins in build");

  const planMod = await jiti.import(new URL("../../agent/extensions/plan.ts", import.meta.url).pathname, { default: true });
  const planExtension = planMod.default ?? planMod;
  const hooks = {};
  const commands = {};
  const harnessTools = {};
  let activeTools = ["read", "edit", "write", "plugins"];
  const pi = {
    on(event, handler) { (hooks[event] ||= []).push(handler); },
    registerShortcut() {},
    registerCommand(name, def) { commands[name] = def; },
    registerTool(def) { harnessTools[def.name] = def; },
    getActiveTools() { return [...activeTools]; },
    setActiveTools(names) { activeTools = [...names]; },
    getAllTools() { return activeTools.map((name) => ({ name })); },
    appendEntry() {},
    sendUserMessage() {},
  };
  const ctx = {
    hasUI: true,
    mode: "rpc",
    ui: { notify() {}, setStatus() {} },
    sessionManager: { getBranch() { return []; } },
    isIdle() { return true; },
  };
  planExtension(pi);
  const emitToolCall = async (toolName) => {
    for (const handler of hooks.tool_call || []) {
      const res = await handler({ toolName, input: {}, toolCallId: "tc-1" }, ctx);
      if (res !== undefined) return res;
    }
    return undefined;
  };
  await commands.plan.handler("on", ctx);
  const planBlock = await emitToolCall("plugins");
  ok(planBlock && planBlock.block === true && /strictly read-only/i.test(planBlock.reason), "plan extension blocks plugins tool in Plan mode");
  await commands.plan.handler("off", ctx);
  await commands.mode.handler("ask", ctx);
  const askBlock = await emitToolCall("plugins");
  ok(askBlock && askBlock.block === true, "plan extension blocks plugins tool in Ask mode");
  await commands.mode.handler("build", ctx);
  ok((await emitToolCall("plugins")) === undefined, "plan extension allows plugins tool in Build mode");

  console.log("PLUGINS_TOOL_OK " + JSON.stringify({ checks }));
} finally {
  try { bridge?.stop(); } catch {}
  resetEnv();
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = oldXdg;
  rmSync(tmp, { recursive: true, force: true });
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
