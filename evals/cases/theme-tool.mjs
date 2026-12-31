/**
 * theme-tool — Nook theme authoring bridge + agent `theme` tool:
 * auth, active-profile guard, create/apply/preview/delete/use_preset/clear_profile_nook,
 * monotonic preview revisions, Undo broadcast payload, validation, Pi TUI unavailable,
 * permissions (Build-only, smart ask, never-ask allow).
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks += 1; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tmp = mkdtempSync(path.join(os.tmpdir(), "theme-tool-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = tmp;
const baseDir = path.join(tmp, "pi-nook", "agent");
mkdirSync(baseDir, { recursive: true });
writeFileSync(path.join(baseDir, "profile.json"), JSON.stringify({ name: "Default", createdAt: "2026-01-01T00:00:00.000Z" }) + "\n");
const themesPath = path.join(tmp, "pi-nook", "themes.json");
const prefsPath = path.join(tmp, "pi-nook", "prefs.json");
let bridge;
let bridgeModule;
const savedEnv = {
  url: process.env.PI_NOOK_THEME_URL,
  token: process.env.PI_NOOK_THEME_TOKEN,
  profile: process.env.PI_NOOK_PROFILE_ID,
};

const resetEnv = () => {
  for (const [key, value] of [
    ["PI_NOOK_THEME_URL", savedEnv.url],
    ["PI_NOOK_THEME_TOKEN", savedEnv.token],
    ["PI_NOOK_PROFILE_ID", savedEnv.profile],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};

try {
  await build({ entryPoints: ["electron/theme-bridge.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "theme-bridge.mjs"), platform: "node" });
  bridgeModule = await import(pathToFileURL(path.join(tmp, "theme-bridge.mjs")).href);
  const events = [];
  bridge = new bridgeModule.ThemeBridge({
    getBaseAgentDir: () => baseDir,
    broadcast: (channel, payload) => events.push({ channel, payload }),
    token: "theme-test-token",
  });
  const info = await bridge.start();
  ok(bridge.available && /^http:\/\/127\.0\.0\.1:\d+$/.test(info.url) && info.token === "theme-test-token", "bridge listens on loopback with bearer token");
  ok(info.url === bridge.bridgeUrl, "bridge url exposes loopback url");

  const request = async (route, { method = "POST", body, token = "theme-test-token", profile = "default" } = {}) => {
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
  ok(health.status === 200 && health.payload.service === "pi-nook-theme" && health.payload.activeProfileId === "default", "health route works with auth");

  process.env.PI_NOOK_THEME_URL = info.url;
  process.env.PI_NOOK_THEME_TOKEN = info.token;
  process.env.PI_NOOK_PROFILE_ID = "default";
  const jiti = createJiti(import.meta.url, { interopDefault: true });
  const mod = await jiti.import(new URL("../../agent/extensions/theme.ts", import.meta.url).pathname, { default: true });
  const themeExtension = mod.default ?? mod;
  const tools = {};
  themeExtension({ registerTool(def) { tools[def.name] = def; } });
  const tool = tools.theme;
  ok(tool && typeof tool.execute === "function", "theme tool registered");
  ok(tool.parameters && tool.parameters.properties && tool.parameters.properties.action && tool.parameters.properties.seeds, "theme tool schema exposes actions and seeds");
  ok(/Pi Nook/.test(tool.description) && /CSS/.test(tool.description), "theme tool description states desktop-only + no arbitrary CSS");
  const exec = async (params) => {
    const result = await tool.execute("call-1", params);
    return { text: result?.content?.[0]?.text || "", details: result?.details };
  };
  const execError = async (params) => {
    let error = null;
    try { await tool.execute("call-err", params); } catch (errorCaught) { error = errorCaught; }
    return error;
  };

  // Active-profile guard: stale/missing profile headers are rejected before any write.
  const staleCreate = await request("/create", { body: { name: "Stale Theme", background: "#071326" }, profile: "other" });
  ok(staleCreate.status === 409 && staleCreate.payload.code === "PROFILE_CHANGED" && /Active profile changed/.test(staleCreate.payload.error), "active-profile guard rejects stale profile header");
  const missingProfile = await request("/create", { body: { name: "Missing Profile" }, profile: null });
  ok(missingProfile.status === 409 && /Missing active-profile header/.test(missingProfile.payload.error), "active-profile guard requires profile header");
  ok(!existsSync(themesPath), "rejected request wrote no themes file");

  // list
  const list = await exec({ action: "list" });
  ok(list.details.themes.length === 8 && list.details.activeThemeId === "nocturne" && /Neon Arcade/.test(list.text), "list returns built-ins and active theme");
  ok(/active: nocturne/.test(list.text) && /profile: default/.test(list.text), "list text includes active/profile");

  // create valid nook theme
  const created = await exec({
    action: "create",
    name: "Nook Aurora",
    description: "Agent authored aurora",
    seeds: { background: "#071326", surface: "#0f2440", accent: "#7dd3fc", accentAlt: "#d8b4fe" },
    style: { surfaceTone: "deep", accentIntensity: "vivid", glow: true, radius: "rounded", backdrop: "tinted" },
    nook: { primary: "#d8b4fe", secondary: "#7dd3fc", accent: "#7ff0d4", eyes: "#04101c" },
  });
  const auroraId = created.details?.theme?.id;
  ok(auroraId === "theme-nook-aurora", "create returns slug id (got " + auroraId + ")");
  ok(created.details.theme.source === "nook" && created.details.theme.spec && created.details.theme.tokens.bg.startsWith("#"), "created theme has nook source, spec and derived tokens");
  ok(!created.details.applied && created.details.activeThemeId === "nocturne", "create does not apply unless requested");
  ok(existsSync(themesPath) && (statSync(themesPath).mode & 0o777) === 0o600, "themes.json written 0600");
  ok(readFileSync(themesPath, "utf8").includes("Nook Aurora"), "themes.json contains created theme");
  ok(events.some((e) => e.channel === "themes:changed" && e.payload.activeThemeId === "nocturne"), "create broadcasts themes:changed");
  ok(/Theme saved: theme-nook-aurora/.test(created.text), "create text reports saved theme");

  // invalid theme (low contrast) rejected by bridge
  const bad = await execError({ action: "create", name: "Bad Contrast", background: "#777777", surface: "#808080", accent: "#888888", accentAlt: "#999999" });
  ok(bad && /contrast/i.test(bad.message), "low-contrast theme rejected (" + (bad ? bad.message : "no error") + ")");
  const badSpec = await execError({ action: "create", name: "Bad Spec", background: "red" });
  ok(badSpec && /Invalid theme spec|invalid|hex/i.test(badSpec.message), "invalid color rejected");
  const afterBad = await request("/list", { method: "GET" });
  ok(afterBad.payload.themes.length === 9, "rejected themes were not saved");

  // apply + undo toast payload
  events.length = 0;
  const applied = await exec({ action: "apply", themeId: auroraId });
  ok(applied.details.activeThemeId === auroraId && applied.details.previousThemeId === "nocturne", "apply switches active theme and reports previous");
  ok(applied.details.undoMs === 10000 && applied.details.undo && applied.details.undo.undoMs === 10000 && applied.details.undo.revision === 1, "apply returns 10s undo payload metadata");
  const appliedEvent = events.find((e) => e.channel === "themes:applied");
  ok(appliedEvent && appliedEvent.payload.themeId === auroraId && appliedEvent.payload.previousThemeId === "nocturne" && appliedEvent.payload.name === "Nook Aurora" && appliedEvent.payload.undoMs === 10000 && appliedEvent.payload.revision === 1, "themes:applied broadcast carries undo payload");
  ok(/Undo toast 10s/.test(applied.text), "apply text mentions 10s Undo toast");
  ok(JSON.parse(readFileSync(prefsPath, "utf8")).profiles.default.themeId === auroraId, "active theme persisted per profile");
  ok(events.some((e) => e.channel === "themes:changed" && e.payload.activeThemeId === auroraId), "apply broadcasts themes:changed");

  // apply via create with apply:true also emits undo payload
  events.length = 0;
  const createdApplied = await exec({ action: "create", name: "Nook Applied", background: "#081a1f", surface: "#102a33", accent: "#5eead4", accentAlt: "#f0abfc", apply: true });
  ok(createdApplied.details.applied && createdApplied.details.activeThemeId === createdApplied.details.theme.id, "create apply:true applies");
  const createdEvent = events.find((e) => e.channel === "themes:applied");
  ok(createdEvent && createdEvent.payload.previousThemeId === auroraId && createdEvent.payload.revision === 2, "create apply:true broadcasts applied with monotonic revision");
  // undo by applying previous (simulates renderer Undo button calling setActiveTheme)
  const undone = await exec({ action: "apply", themeId: auroraId });
  ok(undone.details.previousThemeId === createdApplied.details.theme.id && undone.details.activeThemeId === auroraId, "undo target previous theme id restores aurora");
  ok(undone.details.undo.revision === 3, "applied revisions stay monotonic");

  // preview existing theme: keep applies + undo payload
  events.length = 0;
  const previewPromise = exec({ action: "preview", themeId: "neon-arcade", timeoutMs: 2000 });
  let previewEvent = null;
  for (let i = 0; i < 80 && !previewEvent; i += 1) {
    previewEvent = events.find((e) => e.channel === "themes:preview");
    if (!previewEvent) await sleep(25);
  }
  ok(previewEvent && previewEvent.payload.theme.id === "neon-arcade" && previewEvent.payload.revision === 1 && typeof previewEvent.payload.previewId === "string", "preview broadcasts theme with preview revision 1");
  const responded = bridgeModule.themePreviewBroker.respond({ previewId: previewEvent.payload.previewId, action: "keep" });
  ok(responded.ok && responded.action === "keep", "preview broker accepts keep");
  const previewResult = await previewPromise;
  ok(previewResult.details.action === "keep" && previewResult.details.applied === true && previewResult.details.themeId === "neon-arcade", "preview keep applies existing theme");
  ok(previewResult.details.previousThemeId === auroraId && previewResult.details.undoMs === 10000, "preview keep returns undo metadata");
  ok(events.some((e) => e.channel === "themes:applied" && e.payload.themeId === "neon-arcade" && e.payload.previousThemeId === auroraId), "preview keep broadcasts themes:applied");
  ok(JSON.parse(readFileSync(prefsPath, "utf8")).profiles.default.themeId === "neon-arcade", "preview keep persists active theme");

  // second preview: discard, revision monotonic
  events.length = 0;
  const previewDiscardPromise = exec({ action: "preview", themeId: "deep-ocean", timeoutMs: 2000 });
  let previewEvent2 = null;
  for (let i = 0; i < 80 && !previewEvent2; i += 1) {
    previewEvent2 = events.find((e) => e.channel === "themes:preview");
    if (!previewEvent2) await sleep(25);
  }
  ok(previewEvent2 && previewEvent2.payload.revision === 2 && previewEvent2.payload.revision > previewEvent.payload.revision, "preview revisions are monotonic");
  bridgeModule.themePreviewBroker.respond({ previewId: previewEvent2.payload.previewId, action: "discard" });
  const previewDiscard = await previewDiscardPromise;
  ok(previewDiscard.details.action === "discard" && previewDiscard.details.applied === false && /Preview discarded/.test(previewDiscard.text), "preview discard leaves active theme");
  ok(!events.some((e) => e.channel === "themes:applied"), "discard broadcasts no applied event");
  ok(JSON.parse(readFileSync(prefsPath, "utf8")).profiles.default.themeId === "neon-arcade", "discard leaves active theme persisted");

  // preview unsaved theme: keep saves and applies
  events.length = 0;
  const previewNewPromise = exec({ action: "preview", name: "Preview Bloom", background: "#1b1030", surface: "#27183f", accent: "#ff9ad5", accentAlt: "#8be9fd", timeoutMs: 2000 });
  let previewEvent3 = null;
  for (let i = 0; i < 80 && !previewEvent3; i += 1) {
    previewEvent3 = events.find((e) => e.channel === "themes:preview");
    if (!previewEvent3) await sleep(25);
  }
  ok(previewEvent3 && previewEvent3.payload.revision === 3 && previewEvent3.payload.theme.name === "Preview Bloom", "unsaved preview broadcast revision 3");
  bridgeModule.themePreviewBroker.respond({ previewId: previewEvent3.payload.previewId, action: "keep" });
  const previewNew = await previewNewPromise;
  ok(previewNew.details.action === "keep" && previewNew.details.applied === true && previewNew.details.themeId === "theme-preview-bloom", "preview keep saves unsaved theme");
  ok(readFileSync(themesPath, "utf8").includes("Preview Bloom") && JSON.parse(readFileSync(prefsPath, "utf8")).profiles.default.themeId === "theme-preview-bloom", "unsaved preview keep saves + activates");
  ok(events.some((e) => e.channel === "themes:applied" && e.payload.themeId === "theme-preview-bloom" && e.payload.previousThemeId === "neon-arcade"), "unsaved preview keep broadcasts undo payload");

  // preview timeout auto-discard
  const previewTimeout = await exec({ action: "preview", themeId: "solar-flare", timeoutMs: 1000 });
  ok(previewTimeout.details.action === "discard" && previewTimeout.details.applied === false, "preview timeout auto-discards");
  ok(JSON.parse(readFileSync(prefsPath, "utf8")).profiles.default.themeId === "theme-preview-bloom", "timeout leaves active theme");

  // delete active theme falls back to nocturne
  events.length = 0;
  const deleted = await exec({ action: "delete", themeId: "theme-preview-bloom" });
  ok(deleted.details.deleted === true && deleted.details.fallbackApplied === true && deleted.details.activeThemeId === "nocturne", "deleting active custom theme reverts to Nocturne");
  ok(!events.some((e) => e.channel === "themes:applied"), "fallback deletion does not emit an invalid Undo toast payload");
  ok(!readFileSync(themesPath, "utf8").includes("Preview Bloom"), "deleted theme removed from themes.json");
  const deleteMissing = await exec({ action: "delete", themeId: "theme-does-not-exist" });
  ok(deleteMissing.details.deleted === false && /not found/i.test(deleteMissing.text), "delete missing reports not found");

  // use_preset by name and id + error
  const presetByName = await exec({ action: "use_preset", preset: "Neon Arcade" });
  ok(presetByName.details.themeId === "neon-arcade" && presetByName.details.activeThemeId === "neon-arcade" && /Preset applied: Neon Arcade/.test(presetByName.text), "use_preset resolves built-in name");
  const presetById = await exec({ action: "use_preset", preset: "forest-terminal" });
  ok(presetById.details.themeId === "forest-terminal" && presetById.details.activeThemeId === "forest-terminal", "use_preset resolves built-in id");
  const presetBad = await execError({ action: "use_preset", preset: "nope" });
  ok(presetBad && /Unknown preset/.test(presetBad.message), "use_preset rejects unknown preset");

  // clear_profile_nook
  const profileFile = path.join(baseDir, "profile.json");
  writeFileSync(profileFile, JSON.stringify({ name: "Default", createdAt: "2026-01-01T00:00:00.000Z", nook: { primary: "#ff0000", secondary: "#00ff00", accent: "#0000ff", eyes: "#000000" } }) + "\n", { mode: 0o600 });
  events.length = 0;
  const cleared = await exec({ action: "clear_profile_nook" });
  ok(cleared.details.profile && cleared.details.profile.nookCustom === false && cleared.details.profile.name === "Default", "clear_profile_nook clears custom palette");
  ok(!("nook" in JSON.parse(readFileSync(profileFile, "utf8"))), "profile.json nook override removed");
  ok(events.some((e) => e.channel === "profiles:changed" && e.payload.activeId === "default"), "clear_profile_nook broadcasts profiles:changed");

  // unknown action / invalid requests
  const unknownAction = await execError({ action: "explode" });
  ok(unknownAction && /Unknown theme action/.test(unknownAction.message), "unknown action rejected");
  const missingApplyId = await execError({ action: "apply" });
  ok(missingApplyId && /themeId/.test(missingApplyId.message), "apply requires themeId");
  const unknownRoute = await request("/nope", { body: {} });
  ok(unknownRoute.status === 404 && unknownRoute.payload.ok === false, "unknown bridge route returns 404");
  const badJson = await fetch(info.url + "/create", { method: "POST", headers: { Authorization: "Bearer theme-test-token", "x-pi-nook-profile-id": "default", "content-type": "application/json" }, body: "{not json" }).then((r) => r.json());
  ok(badJson.ok === false && /Invalid JSON/.test(badJson.error), "invalid JSON body rejected");

  // Pi TUI unavailable (no bridge env)
  delete process.env.PI_NOOK_THEME_URL;
  delete process.env.PI_NOOK_THEME_TOKEN;
  const unavailable = await execError({ action: "list" });
  ok(unavailable && /only available inside Pi Nook desktop/.test(unavailable.message), "tool fails clearly without bridge (Pi TUI)");
  resetEnv();

  // Permissions policy: theme is Build-only, smart ask, never-ask allowed.
  const jitiPolicy = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const policy = await jitiPolicy.import(new URL("../../agent/extensions/ui/permission-policy.ts", import.meta.url).pathname);
  const baseConfig = policy.normalizePermissionsConfig({
    version: 1,
    mode: "smart",
    tools: {},
    bash: { activePresetIds: [], presets: [], customRules: [] },
    sandbox: { mode: "off", network: "off", failClosed: false, extraWritablePaths: [] },
  });
  const entry = policy.buildToolCatalog().find((item) => item.name === "theme");
  ok(entry && entry.risk === "write" && entry.defaultDecision === "ask" && entry.group === "Appearance", "theme catalogued as write/ask in Appearance");
  const smartVerdict = policy.resolveToolDecision("theme", baseConfig, { phase: "build" });
  ok(smartVerdict.decision === "ask" && /requires approval in smart mode/.test(smartVerdict.reason), "smart mode asks for theme");
  const neverAsk = policy.resolveToolDecision("theme", { ...baseConfig, mode: "never-ask" }, { phase: "build" });
  ok(neverAsk.decision === "allow", "never-ask allows theme");
  const alwaysAsk = policy.resolveToolDecision("theme", { ...baseConfig, mode: "always-ask" }, { phase: "build" });
  ok(alwaysAsk.decision === "ask", "always-ask asks for theme");
  const planDenied = policy.resolveToolDecision("theme", { ...baseConfig, mode: "never-ask" }, { phase: "plan" });
  ok(planDenied.decision === "deny" && /blocked in plan mode/.test(planDenied.reason), "Plan mode denies theme even in never-ask");
  const askDenied = policy.resolveToolDecision("theme", { ...baseConfig, mode: "never-ask" }, { phase: "ask" });
  ok(askDenied.decision === "deny" && /blocked in ask mode/.test(askDenied.reason), "Ask mode denies theme");
  const explicitAllow = policy.resolveToolDecision("theme", { ...baseConfig, tools: { theme: "allow" } }, { phase: "build" });
  ok(explicitAllow.decision === "allow", "explicit allow rule permits theme");
  const readOnlySandbox = policy.resolveToolDecision("theme", { ...baseConfig, sandbox: { ...baseConfig.sandbox, mode: "read-only" } }, { phase: "build" });
  ok(readOnlySandbox.decision === "deny" && /read-only sandbox/.test(readOnlySandbox.reason), "read-only sandbox denies theme writes");

  console.log("THEME_TOOL_OK " + JSON.stringify({ checks }));
} finally {
  try { bridge?.stop(); } catch {}
  resetEnv();
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = oldXdg;
  rmSync(tmp, { recursive: true, force: true });
}
