/**
 * routines-tool — routines bridge + agent `routines` tool:
 * loopback bearer auth 401, health, profile guard 409, list/get/create/update/
 * delete/enable(confirm)/disable/run/history, disabled defaults, confirmation
 * gate, redacted run history, invalid JSON/unknown routes, standalone Pi TUI
 * error, permissions matrix (`routines` Automation/write/ask), runtime-state
 * filters, plan/ask block and subagent exclusions/env zeroing.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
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

const tmp = mkdtempSync(path.join(os.tmpdir(), "routines-tool-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = tmp;
const configRoot = path.join(tmp, "pi-nook");
const workspace = path.join(tmp, "workspace");
mkdirSync(workspace, { recursive: true });
let bridge;
const savedEnv = {
  url: process.env.PI_NOOK_ROUTINES_URL,
  token: process.env.PI_NOOK_ROUTINES_TOKEN,
  profile: process.env.PI_NOOK_PROFILE_ID,
};
const resetEnv = () => {
  for (const [key, value] of [
    ["PI_NOOK_ROUTINES_URL", savedEnv.url],
    ["PI_NOOK_ROUTINES_TOKEN", savedEnv.token],
    ["PI_NOOK_PROFILE_ID", savedEnv.profile],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};

try {
  await build({ entryPoints: ["electron/routines.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "routines.mjs"), platform: "node" });
  await build({ entryPoints: ["electron/routines-bridge.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "routines-bridge.mjs"), platform: "node" });
  const routinesModule = await import(pathToFileURL(path.join(tmp, "routines.mjs")).href);
  const bridgeModule = await import(pathToFileURL(path.join(tmp, "routines-bridge.mjs")).href);

  let clock = Date.parse("2027-01-06T10:00:00.000Z");
  const events = [];
  const runnerCalls = [];
  let runnerImpl = async (routine, context) => {
    runnerCalls.push({ id: routine.id, manual: context.manual, actionType: routine.action.type });
    return { ok: true, status: "ok" };
  };
  const service = new routinesModule.RoutinesService({
    getConfigRoot: () => configRoot,
    runner: (routine, context) => runnerImpl(routine, context),
    now: () => clock,
    tickIntervalMs: 30_000,
    broadcast: (channel, payload) => events.push({ channel, payload }),
    autoTickOnStart: false,
  });
  ok(service.running === false && service.intervalMs === 30_000, "service created stopped with 30s tick");

  bridge = new bridgeModule.RoutinesBridge({
    service,
    getActiveProfileId: () => "default",
    token: "routines-test-token",
  });
  const info = await bridge.start();
  ok(bridge.available && /^http:\/\/127\.0\.0\.1:\d+$/.test(info.url) && info.token === "routines-test-token", "bridge listens on loopback with bearer token");
  ok(info.url === bridge.bridgeUrl && bridge.bridgeToken === "routines-test-token", "bridge exposes url/token");

  const request = async (route, { method = "POST", body, token = "routines-test-token", profile = "default", rawBody } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (profile !== null) headers["x-pi-nook-profile-id"] = profile;
    if (body !== undefined || rawBody !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(info.url + route, {
      method,
      headers,
      body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await res.json().catch(() => null);
    return { status: res.status, payload };
  };

  // 1. Auth, health, profile guard, bad JSON, unknown routes.
  const authMissing = await request("/list", { method: "GET", token: null });
  ok(authMissing.status === 401 && authMissing.payload.ok === false, "bridge rejects missing auth");
  const authWrong = await request("/list", { method: "GET", token: "wrong" });
  ok(authWrong.status === 401, "bridge rejects wrong token");
  const health = await request("/health", { method: "GET" });
  ok(health.status === 200 && health.payload.service === "pi-nook-routines" && health.payload.activeProfileId === "default", "health route works with auth");
  const stale = await request("/create", {
    body: { name: "Stale", trigger: { type: "interval", intervalMinutes: 30 }, action: { type: "inbox_note", text: "x" } },
    profile: "other",
  });
  ok(stale.status === 409 && stale.payload.code === "PROFILE_CHANGED" && /Active profile changed/.test(stale.payload.error), "profile guard rejects stale header");
  const missingProfile = await request("/create", {
    body: { name: "Missing", trigger: { type: "interval", intervalMinutes: 30 }, action: { type: "inbox_note", text: "x" } },
    profile: null,
  });
  ok(missingProfile.status === 409 && /Missing active-profile header/.test(missingProfile.payload.error), "profile guard requires profile header");
  ok(!existsSync(path.join(configRoot, "routines.json")), "rejected profile requests wrote no routines");
  const badJson = await request("/create", { rawBody: "{ nope" });
  ok(badJson.status === 400 && badJson.payload.ok === false, "invalid JSON returns 400");
  const unknownRoute = await request("/nope", { method: "GET" });
  ok(unknownRoute.status === 404 && /Unknown routines bridge route/.test(unknownRoute.payload.error), "unknown bridge route returns 404");

  // 2. Agent tool standalone error before env is set.
  process.env.PI_NOOK_ROUTINES_URL = info.url;
  process.env.PI_NOOK_ROUTINES_TOKEN = info.token;
  process.env.PI_NOOK_PROFILE_ID = "default";
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const mod = await jiti.import(new URL("../../agent/extensions/routines.ts", import.meta.url).pathname, { default: true });
  const routinesExtension = mod.default ?? mod;
  const tools = {};
  routinesExtension({ registerTool(def) { tools[def.name] = def; } });
  const tool = tools.routines;
  ok(tool && typeof tool.execute === "function", "routines tool registered");
  const props = tool.parameters?.properties || {};
  ok(props.action && props.id && props.name && props.trigger && props.routineAction && props.confirm && props.routineId && props.status && props.limit, "routines tool schema exposes strict fields");
  const actionEnum = props.action?.enum || [];
  ok(["list", "create", "update", "delete", "enable", "disable", "run", "history"].every((name) => actionEnum.includes(name)), "routines tool actions match contract: " + actionEnum.join(","));
  ok(/Pi Nook/.test(tool.description) && /created disabled/i.test(tool.description) && /confirm: true/.test(tool.description), "tool description states desktop-only, disabled default and confirmation");
  ok(/never shell|no shell|never shell, exec or network/i.test(tool.description), "tool description states no shell/exec/network actions");
  ok(/History never stores prompts/i.test(tool.description), "tool description documents redacted history");
  const guidelines = (tool.promptGuidelines || []).join("\n");
  ok(/confirm: true/.test(guidelines) && /prompt_session/.test(guidelines) && /missed executions are not replayed/i.test(guidelines), "guidelines cover confirmation, actions and missed runs");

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
  delete process.env.PI_NOOK_ROUTINES_URL;
  delete process.env.PI_NOOK_ROUTINES_TOKEN;
  const standalone = await execError({ action: "list" });
  ok(standalone instanceof Error && /only available inside Pi Nook desktop/.test(standalone.message), "standalone TUI error mentions desktop-only");
  process.env.PI_NOOK_ROUTINES_URL = info.url;
  process.env.PI_NOOK_ROUTINES_TOKEN = info.token;
  process.env.PI_NOOK_PROFILE_ID = "default";

  // 3. list empty; invalid action.
  const list0 = await exec({ action: "list" });
  ok(Array.isArray(list0.details.routines) && list0.details.routines.length === 0 && list0.details.maxRoutines === 50 && list0.details.schedulerRunning === false, "list returns empty routine library");
  ok(/Routines \(0 total/.test(list0.text) && /disabled by default/i.test(list0.text), "empty list text explains disabled defaults");
  const unknownAction = await execError({ action: "bogus" });
  ok(unknownAction instanceof Error && /Unknown routines action/.test(unknownAction.message), "unknown tool action rejected");

  // 4. create via tool: defaults disabled, validation, broadcast.
  events.length = 0;
  const created = await exec({
    action: "create",
    name: "Tool Notify",
    description: "Notify from tool",
    trigger: { type: "interval", intervalMinutes: 15 },
    routineAction: { type: "notify", title: "Ping", body: "Routine body" },
    workspace,
  });
  const r1 = created.details.routine;
  ok(r1 && r1.enabled === false && r1.trigger.intervalMinutes === 15 && r1.action.type === "notify", "create returns disabled notify routine");
  ok(/disabled by default/.test(created.text) && /confirm: true/.test(created.text), "create text instructs explicit enable confirmation");
  ok(events.some((e) => e.channel === "routines:changed" && e.payload.reason === "create" && e.payload.id === r1.id), "create broadcasts routines:changed");
  const storeFile = path.join(configRoot, "routines.json");
  ok(existsSync(storeFile) && (statSync(storeFile).mode & 0o777) === 0o600, "routines.json persisted 0600");
  ok((statSync(configRoot).mode & 0o777) === 0o700, "configRoot dir 0700");

  const shellErr = await execError({
    action: "create",
    name: "Shell",
    trigger: { type: "interval", intervalMinutes: 15 },
    routineAction: { type: "shell", command: "rm -rf /" },
  });
  ok(shellErr instanceof Error && /not supported|action type/i.test(shellErr.message), "shell action rejected via tool/bridge");
  const missingName = await execError({ action: "create", trigger: { type: "interval", intervalMinutes: 15 }, routineAction: { type: "notify", title: "x", body: "y" } });
  ok(missingName instanceof Error && /create requires name/.test(missingName.message), "create requires name");

  // 5. get/list/update via tool & bridge.
  const list1 = await exec({ action: "list" });
  ok(list1.details.routines.length === 1 && /Tool Notify \[disabled\]/.test(list1.text), "list shows created routine disabled");
  const got = await request(`/get?id=${encodeURIComponent(r1.id)}`, { method: "GET" });
  ok(got.status === 200 && got.payload.routine.id === r1.id, "bridge /get returns routine");
  const gotMissing = await request("/get?id=rtn_missing", { method: "GET" });
  ok(gotMissing.status === 404 && gotMissing.payload.code === "ENOENT", "bridge /get missing returns 404");
  const updated = await exec({
    action: "update",
    id: r1.id,
    name: "Tool Daily",
    trigger: { type: "daily", time: "08:15" },
    routineAction: { type: "inbox_note", text: "Daily capture", kind: "task" },
  });
  ok(updated.details.routine.name === "Tool Daily" && updated.details.routine.trigger.type === "daily" && updated.details.routine.action.type === "inbox_note", "update changes name/trigger/action");
  ok(updated.details.routine.enabled === false, "update never enables routine");
  const updateEmpty = await execError({ action: "update", id: r1.id });
  ok(updateEmpty instanceof Error && /at least one of/.test(updateEmpty.message), "update requires a patch field");

  // 6. enable confirmation gate (tool + bridge).
  const enableNoConfirm = await execError({ action: "enable", id: r1.id });
  ok(enableNoConfirm instanceof Error && /explicit user agreement/.test(enableNoConfirm.message) && /confirm: true/.test(enableNoConfirm.message), "tool enable without confirm explains confirmation");
  ok(service.get(r1.id).enabled === false, "rejected enable leaves routine disabled");
  const bridgeEnableNoConfirm = await request("/enable", { body: { id: r1.id } });
  ok(bridgeEnableNoConfirm.status === 409 && bridgeEnableNoConfirm.payload.code === "CONFIRMATION_REQUIRED" && /Enabling a routine requires explicit confirmation/.test(bridgeEnableNoConfirm.payload.error), "bridge enable without confirm returns 409 CONFIRMATION_REQUIRED");
  ok(service.get(r1.id).enabled === false, "bridge rejected enable leaves routine disabled");
  const enabled = await exec({ action: "enable", id: r1.id, confirm: true });
  ok(enabled.details.routine.enabled === true && Date.parse(enabled.details.routine.nextRunAt) > clock, "enable with confirm schedules nextRunAt");
  ok(/Pi permissions/.test(enabled.text) && /only while Pi Nook is open/i.test(enabled.text), "enable text states local-only + permissions");
  ok(events.some((e) => e.channel === "routines:changed" && e.payload.reason === "enable" && e.payload.enabled === true), "enable broadcasts routines:changed");
  const disabled = await exec({ action: "disable", id: r1.id });
  ok(disabled.details.routine.enabled === false && disabled.details.routine.nextRunAt === undefined, "disable clears enabled/nextRunAt");

  // 7. manual run via tool + history redaction/filters.
  events.length = 0;
  const runResult = await exec({ action: "run", id: r1.id });
  ok(runResult.details.result.status === "ok" && runResult.details.result.routineId === r1.id, "run executes injected runner");
  ok(runnerCalls.length === 1 && runnerCalls[0].manual === true && runnerCalls[0].actionType === "inbox_note", "manual run calls runner with manual=true");
  ok(runResult.details.result.routine.enabled === false && service.get(r1.id).enabled === false, "manual run never enables disabled routine");
  ok(/Manual runs are audited/.test(runResult.text) && /ok/.test(runResult.text), "run text reports status and auditing");
  ok(events.some((e) => e.channel === "routines:changed" && e.payload.reason === "run" && e.payload.status === "ok"), "manual run broadcasts routines:changed");
  const history = await exec({ action: "history", routineId: r1.id, limit: 10 });
  ok(history.details.entries.length === 1 && history.details.entries[0].status === "ok" && history.details.entries[0].meta.actionType === "inbox_note", "history returns run entry with meta");
  ok(!JSON.stringify(history.details).includes("Daily capture") && !history.text.includes("Daily capture"), "history never exposes inbox note text");
  ok(history.details.entries[0].meta.chars === "Daily capture".length, "history meta records chars only");
  const historyDisk = readFileSync(path.join(configRoot, "routines-history.jsonl"), "utf8");
  ok(!historyDisk.includes("Daily capture"), "history JSONL on disk contains no message body");
  ok((statSync(path.join(configRoot, "routines-history.jsonl")).mode & 0o777) === 0o600, "history JSONL 0600");

  runnerImpl = async () => {
    throw Object.assign(new Error("runner failed Bearer abcdefghijklmnopqrstuvwxyz012345 sk-secret1234567890"), { code: "ESECRET" });
  };
  const errRun = await exec({ action: "run", id: r1.id });
  ok(errRun.details.result.status === "error" && errRun.details.result.errorCode === "ESECRET", "runner error surfaces status/code");
  ok(!errRun.text.includes("sk-secret1234567890") && !errRun.text.includes("abcdefghijklmnopqrstuvwxyz012345"), "runner error text redacts secrets");
  ok(!("error" in errRun.details.result.entry), "history entry has no error text field");
  const historyErr = await exec({ action: "history", routineId: r1.id, status: "error" });
  ok(historyErr.details.entries.length === 1 && historyErr.details.entries[0].status === "error" && historyErr.details.entries[0].errorCode === "ESECRET", "history status filter returns error run with code only");

  // 8. delete via tool; bridge validation errors.
  const deleted = await exec({ action: "delete", id: r1.id });
  ok(deleted.details.deleted === true && /Deleted routine/.test(deleted.text), "delete removes routine");
  ok((await exec({ action: "delete", id: r1.id })).details.deleted === false, "delete missing returns deleted=false");
  const updatedMissing = await request("/update", { body: { id: "rtn_missing", name: "x" } });
  ok(updatedMissing.status === 404 && updatedMissing.payload.code === "ENOENT", "bridge update missing returns 404");
  const runMissing = await request("/run", { body: { id: "rtn_missing" } });
  ok(runMissing.status === 404 && runMissing.payload.code === "ENOENT", "bridge run missing returns 404");
  const historyBad = await request("/history", { body: { limit: 0 } });
  ok(historyBad.status === 400, "bridge history invalid limit returns 400");

  // 9. Permissions policy matrix: Automation/write/ask.
  const policy = await jiti.import(new URL("../../agent/extensions/ui/permission-policy.ts", import.meta.url).pathname);
  const permissionsModel = await jiti.import(new URL("../../src/components/permissions/model.ts", import.meta.url).pathname);
  const baseConfig = policy.normalizePermissionsConfig({
    version: 1,
    mode: "smart",
    tools: {},
    bash: { activePresetIds: [], presets: [], customRules: [] },
    sandbox: { mode: "off", network: "off", failClosed: false, extraWritablePaths: [] },
  });
  const catalogEntry = policy.buildToolCatalog().find((item) => item.name === "routines");
  ok(catalogEntry && catalogEntry.risk === "write" && catalogEntry.defaultDecision === "ask" && catalogEntry.group === "Automation", "routines catalogued as write/ask in Automation");
  const fallbackEntry = (permissionsModel.FALLBACK_CATALOG || []).find((item) => item.name === "routines");
  ok(fallbackEntry && fallbackEntry.group === "Automation" && fallbackEntry.risk === "write" && fallbackEntry.defaultDecision === "ask", "routines present in FALLBACK_CATALOG Automation/write/ask");
  const smartVerdict = policy.resolveToolDecision("routines", baseConfig, { phase: "build" });
  ok(smartVerdict.decision === "ask" && /requires approval in smart mode/.test(smartVerdict.reason), "smart mode asks for routines");
  const neverAsk = policy.resolveToolDecision("routines", { ...baseConfig, mode: "never-ask" }, { phase: "build" });
  ok(neverAsk.decision === "allow", "never-ask allows routines");
  const alwaysAsk = policy.resolveToolDecision("routines", { ...baseConfig, mode: "always-ask" }, { phase: "build" });
  ok(alwaysAsk.decision === "ask", "always-ask asks for routines");
  const planDenied = policy.resolveToolDecision("routines", { ...baseConfig, mode: "never-ask" }, { phase: "plan" });
  ok(planDenied.decision === "deny" && /blocked in plan mode/.test(planDenied.reason), "Plan mode denies routines even in never-ask");
  const askDenied = policy.resolveToolDecision("routines", { ...baseConfig, mode: "never-ask" }, { phase: "ask" });
  ok(askDenied.decision === "deny" && /blocked in ask mode/.test(askDenied.reason), "Ask mode denies routines");
  const explicitAllow = policy.resolveToolDecision("routines", { ...baseConfig, tools: { routines: "allow" } }, { phase: "build" });
  ok(explicitAllow.decision === "allow", "explicit allow rule permits routines");
  const readOnlySandbox = policy.resolveToolDecision("routines", { ...baseConfig, sandbox: { ...baseConfig.sandbox, mode: "read-only" } }, { phase: "build" });
  ok(readOnlySandbox.decision === "deny" && /read-only sandbox/.test(readOnlySandbox.reason), "read-only sandbox denies routines");

  // 10. runtime-state filter and plan/ask guard.
  const runtimeState = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname);
  const planFiltered = runtimeState.filterToolsForMode(["read", "edit", "routines", "plugins"], "plan", "sole");
  ok(!planFiltered.includes("routines") && !planFiltered.includes("plugins") && planFiltered.includes("read"), "runtime-state filter hides routines in plan");
  const askFiltered = runtimeState.filterToolsForMode(["read", "edit", "routines"], "ask", "sole");
  ok(!askFiltered.includes("routines"), "runtime-state filter hides routines in ask");
  const buildFiltered = runtimeState.filterToolsForMode(["read", "edit", "routines"], "build", "sole");
  ok(buildFiltered.includes("routines"), "runtime-state filter keeps routines in build");

  const planMod = await jiti.import(new URL("../../agent/extensions/plan.ts", import.meta.url).pathname, { default: true });
  const planExtension = planMod.default ?? planMod;
  const hooks = {};
  const commands = {};
  let activeTools = ["read", "edit", "write", "routines"];
  const pi = {
    on(event, handler) {
      (hooks[event] ||= []).push(handler);
    },
    registerShortcut() {},
    registerCommand(name, def) {
      commands[name] = def;
    },
    registerTool() {},
    getActiveTools() {
      return [...activeTools];
    },
    setActiveTools(names) {
      activeTools = [...names];
    },
    getAllTools() {
      return activeTools.map((name) => ({ name }));
    },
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
  const planBlock = await emitToolCall("routines");
  ok(planBlock && planBlock.block === true && /strictly read-only/i.test(planBlock.reason), "plan extension blocks routines tool in Plan mode");
  await commands.plan.handler("off", ctx);
  await commands.mode.handler("ask", ctx);
  const askBlock = await emitToolCall("routines");
  ok(askBlock && askBlock.block === true, "plan extension blocks routines tool in Ask mode");
  await commands.mode.handler("build", ctx);
  ok((await emitToolCall("routines")) === undefined, "plan extension allows routines tool in Build mode");

  // 11. Permissions extension blocks routines outside Build (shared tool-policy list).
  const toolPolicy = await jiti.import(new URL("../../agent/extensions/ui/tool-policy.ts", import.meta.url).pathname);
  ok(Array.isArray(toolPolicy.NON_BUILD_BLOCKED_TOOL_NAMES) && toolPolicy.NON_BUILD_BLOCKED_TOOL_NAMES.includes("routines"), "shared tool-policy lists routines in non-build blocked tools");
  ok(toolPolicy.isToolBlockedInReadOnlyMode("routines") === true, "shared tool-policy blocks routines outside build");
  const permissionsExtSrc = readFileSync("agent/extensions/permissions.ts", "utf8");
  ok(permissionsExtSrc.includes("isToolBlockedInReadOnlyMode") && /isToolBlockedInReadOnlyMode\(\s*toolName\s*\)/.test(permissionsExtSrc), "permissions extension enforces shared non-build blocked tools");
  const planSrc = readFileSync("agent/extensions/plan.ts", "utf8");
  ok(planSrc.includes("NON_BUILD_BLOCKED_TOOL_NAMES") && planSrc.includes("isToolBlockedInReadOnlyMode"), "plan extension enforces shared non-build blocked tools");
  const runtimeSrc = readFileSync("agent/extensions/ui/runtime-state.ts", "utf8");
  ok(runtimeSrc.includes("isToolBlockedInReadOnlyMode"), "runtime-state hides routines outside build via shared policy");
  const runtimeMainSrc = readFileSync("electron/pi-runtime.ts", "utf8");
  ok(runtimeMainSrc.includes('"routines.ts"'), "pi-runtime bundles routines extension");
  const swarmSrc = readFileSync("electron/swarm.ts", "utf8");
  const swarmMod = await jiti.import(new URL("../../electron/swarm.ts", import.meta.url).pathname);
  const coderArgs = swarmMod.buildSubagentToolArgs(["read", "bash", "edit", "routines"], false);
  const excludeIndex = coderArgs.indexOf("--exclude-tools");
  const excludedTools = excludeIndex >= 0 ? String(coderArgs[excludeIndex + 1] || "").split(",") : [];
  ok(excludedTools.includes("routines") && !coderArgs.includes("routines"), "swarm buildSubagentToolArgs excludes routines tool from subagents");
  ok(swarmSrc.includes("BASE_EXCLUDED_SUBAGENT_TOOLS") && /BASE_EXCLUDED_SUBAGENT_TOOLS\s*=\s*\[[^\]]*"routines"/.test(swarmSrc), "BASE_EXCLUDED_SUBAGENT_TOOLS includes routines");
  ok(swarmSrc.includes('PI_NOOK_ROUTINES_URL: ""') && swarmSrc.includes('PI_NOOK_ROUTINES_TOKEN: ""'), "swarm zeroes routines bridge env for subagents");
  const contextBdSrc = readFileSync("electron/context-breakdown.ts", "utf8");
  ok(contextBdSrc.includes('"routines"'), "context-breakdown recognizes routines tool name");

  console.log("ROUTINES_TOOL_OK " + JSON.stringify({ checks }));
} catch (error) {
  console.error("ROUTINES_TOOL_FAIL " + (error && error.stack ? error.stack : error));
  process.exitCode = 1;
} finally {
  try {
    bridge?.stop();
  } catch {}
  resetEnv();
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = oldXdg;
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
  console.log(`${checks > 0 ? "ROUTINES_TOOL_DONE" : "ROUTINES_TOOL_DONE"} ${JSON.stringify({ checks })}`);
  if (process.exitCode) process.exit(process.exitCode);
}
