/**
 * remote-adapters — Remote Access v0.4.0 step 12 unit suite (no network,
 * no Electron): Telegram Bot API polling/offset/reply/pairing/backoff/secret
 * masking; Matrix mock SDK routing/pairing/E2EE refusal without crypto/missing
 * dependency; Mattermost REST+WebSocket/polling fallback/pairing; WeCom official
 * self-built app + WeChat Official Account signature/AES/XML/send/access-token
 * cache + unofficial mode rejection; manager config/secret write-only API;
 * lifecycle start/stop/test; audit/log/status no-leak; wiring static checks;
 * remote-manager.ts trailing-EOF fix.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import crypto from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};
const modeOf = (file) => statSync(file).mode & 0o777;

const root = process.env.PI_NOOK_EVAL_ROOT || path.resolve(new URL("../..", import.meta.url).pathname);
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

const tmp = mkdtempSync(path.join(os.tmpdir(), "remote-adapters-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = path.join(tmp, "xdg");

const waitFor = async (fn, timeoutMs = 2000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
};

function makeMockBox(options = {}) {
  let available = options.available !== false;
  return {
    backend: "mock-secret-box",
    available: () => available,
    setAvailable: (value) => {
      available = Boolean(value);
    },
    encrypt(plain) {
      if (!available) throw new Error("box unavailable");
      return Buffer.from(`mockenc:${Buffer.from(String(plain), "utf8").toString("hex")}`, "utf8").toString("base64");
    },
    decrypt(cipher) {
      if (!available) throw new Error("box unavailable");
      const raw = Buffer.from(String(cipher), "base64").toString("utf8");
      if (!raw.startsWith("mockenc:")) throw new Error("bad ciphertext");
      return Buffer.from(raw.slice("mockenc:".length), "hex").toString("utf8");
    },
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const call = {
      url: String(url),
      method: String(init?.method || "GET").toUpperCase(),
      headers: init?.headers ? { ...init.headers } : {},
      body: typeof init?.body === "string" ? init.body : init?.body === undefined ? undefined : String(init.body),
    };
    calls.push(call);
    return handler(call, init);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const makeBase = (name) => {
  const dir = path.join(tmp, name, "pi-nook", "agent");
  mkdirSync(dir, { recursive: true });
  return dir;
};

const makeDir = (...parts) => {
  const dir = path.join(tmp, "workspaces", ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const expectRemote = (fn, code, label) => {
  let err = null;
  try {
    fn();
  } catch (error) {
    err = error;
  }
  ok(Boolean(err) && err.code === code, `${label} → ${code} (got ${err ? err.code || err.message : "none"})`);
  return err;
};

async function expectRemoteAsync(fn, code, label) {
  let err = null;
  try {
    await fn();
  } catch (error) {
    err = error;
  }
  ok(Boolean(err) && err.code === code, `${label} → ${code} (got ${err ? err.code || err.message : "none"})`);
  return err;
}

function createHost(workspace, sessions = []) {
  const calls = [];
  const list = sessions.length > 0
    ? sessions
    : [{ id: "sess-a", title: "Allowed", workspace, cwd: workspace, messageCount: 2, busy: false, updatedAt: "2026-01-01T00:00:00.000Z" }];
  return {
    calls,
    host: {
      listSessions() {
        calls.push({ method: "listSessions" });
        return list.map((item) => ({ ...item }));
      },
      getSession(id) {
        calls.push({ method: "getSession", id });
        const found = list.find((item) => item.id === id);
        return found ? { ...found, cwd: found.workspace } : null;
      },
      createSession({ workspace: target }) {
        calls.push({ method: "createSession", workspace: target });
        const id = `sess-new-${list.length + 1}`;
        list.push({ id, title: "New remote session", workspace: target, cwd: target, messageCount: 0, busy: false, updatedAt: null });
        return { sessionId: id, workspace: target };
      },
      sendPrompt({ sessionId, text }) {
        calls.push({ method: "sendPrompt", sessionId, text });
        return { ok: true, queued: false };
      },
      stopRun({ sessionId }) {
        calls.push({ method: "stopRun", sessionId });
        return { stopped: true };
      },
      respondPermission({ requestId, decision, sessionId }) {
        calls.push({ method: "respondPermission", requestId, decision, sessionId });
        return { ok: true };
      },
      getPermissionRequest() {
        return null;
      },
    },
  };
}

function makeManager(mods, name, workspace, options = {}) {
  const base = makeBase(name);
  const logs = [];
  const { host, calls } = createHost(workspace);
  const manager = new mods["remote-manager"].RemoteManager({
    baseAgentDir: base,
    vaultBox: options.box || makeMockBox(),
    host,
    now: options.now || (() => Date.now()),
    log: (message) => logs.push(message),
    pairing: { maxFailures: 50, maxActiveCodes: 20, maxCodesPerWindow: 100 },
    ...options.extra,
  });
  return {
    base,
    manager,
    logs,
    hostCalls: calls,
    remoteDir: path.join(tmp, name, "pi-nook", "remote"),
    auditFile: path.join(tmp, name, "pi-nook", "remote", "audit.jsonl"),
    configFile: path.join(tmp, name, "pi-nook", "remote", "config.json"),
    secretsFile: path.join(tmp, name, "pi-nook", "remote", "secrets.json"),
  };
}

const allSecretSentinels = [];

try {
  const entries = [
    "src/lib/remote-spec.ts",
    "electron/remote-vault.ts",
    "electron/remote-config.ts",
    "electron/remote-pairing.ts",
    "electron/remote-audit.ts",
    "electron/remote-adapters.ts",
    "electron/remote-manager.ts",
    "electron/remote-adapter-util.ts",
    "electron/remote-telegram.ts",
    "electron/remote-matrix.ts",
    "electron/remote-mattermost.ts",
    "electron/remote-wecom.ts",
  ];
  const mods = {};
  for (const entry of entries) {
    const name = path.basename(entry, ".ts");
    const outfile = path.join(tmp, `${name}.mjs`);
    await build({ entryPoints: [entry], bundle: true, format: "esm", outfile, platform: "node" });
    mods[name] = await import(pathToFileURL(outfile).href);
  }
  const spec = mods["remote-spec"];
  const rootA = realpathSync(makeDir("alpha"));
  const rootB = realpathSync(makeDir("beta"));

  // ------------------------------------------------------------------
  // 1. Spec/config/secret write-only API + strict validation.
  // ------------------------------------------------------------------
  const sec = makeManager(mods, "secrets", rootA);
  const secCodeToken = "TELEGRAM_BOT_TOKEN_SENTINEL_123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  allSecretSentinels.push(secCodeToken);
  sec.manager.updateConfig({ enabled: true, workspaceRoots: [rootA], adapters: { telegram: { enabled: true } } });
  expectRemote(() => sec.manager.updateAdapterConfig("telegram", { token: "x" }), "INVALID_CONFIG", "adapter config rejects secret token field");
  expectRemote(() => sec.manager.updateAdapterConfig("telegram", { botToken: "x" }), "INVALID_CONFIG", "adapter config rejects camelCase secret field");
  expectRemote(() => sec.manager.updateAdapterConfig("wecom", { mode: "personal" }), "UNOFFICIAL_WECHAT_UNSUPPORTED", "wecom rejects personal mode");
  expectRemote(() => sec.manager.updateAdapterConfig("wecom", { mode: "wechat-personal" }), "UNOFFICIAL_WECHAT_UNSUPPORTED", "wecom rejects wechat-personal mode");
  expectRemote(() => sec.manager.updateAdapterConfig("wecom", { mode: "unofficial" }), "UNOFFICIAL_WECHAT_UNSUPPORTED", "wecom rejects unofficial mode");
  expectRemote(() => sec.manager.updateAdapterConfig("wecom", { personalAccount: true }), "UNOFFICIAL_WECHAT_UNSUPPORTED", "wecom rejects personalAccount option");
  expectRemote(() => sec.manager.updateAdapterConfig("wecom", { wechaty: "x" }), "UNOFFICIAL_WECHAT_UNSUPPORTED", "wecom rejects wechaty option");
  expectRemote(() => sec.manager.updateAdapterConfig("matrix", { homeserverUrl: "ftp://bad.example.org" }), "INVALID_CONFIG", "matrix rejects ftp URL");
  expectRemote(() => sec.manager.updateAdapterConfig("matrix", { homeserverUrl: "https://user:pass@matrix.example.org" }), "INVALID_CONFIG", "matrix rejects URL credentials");
  expectRemote(() => sec.manager.updateAdapterConfig("matrix", { homeserverUrl: "https://matrix.example.org", userId: "not-a-user" }), "INVALID_CONFIG", "matrix rejects bad userId");
  expectRemote(() => sec.manager.updateAdapterConfig("mattermost", { baseUrl: "https://mm.example.org", channelAllowlist: ["bad channel"] }), "INVALID_CONFIG", "mattermost rejects bad channel allowlist");
  expectRemote(() => sec.manager.updateAdapterConfig("wecom", { mode: "wecom", corpId: "ww1", agentId: "abc" }), "INVALID_CONFIG", "wecom rejects non-numeric agentId");
  expectRemote(() => sec.manager.setAdapterSecret("telegram", "access-token", "x"), "ADAPTER_CONFIG_INVALID", "secret key must be allowed for platform");
  expectRemote(() => sec.manager.setAdapterSecret("telegram", "bot-token", ""), "ADAPTER_CONFIG_INVALID", "empty secret rejected");
  expectRemote(() => sec.manager.setAdapterSecret("telegram", "bot-token", "line1\nline2"), "ADAPTER_CONFIG_INVALID", "control chars in secret rejected");
  expectRemote(() => sec.manager.setAdapterSecret("slack", "bot-token", "x"), "INVALID_PLATFORM", "unknown platform secret rejected");
  const stored = sec.manager.setAdapterSecret("telegram", "bot-token", secCodeToken);
  ok(stored.ok === true && stored.adapter.secrets["bot-token"] === true, "adapter secret presence flag true");
  ok(!JSON.stringify(stored).includes(secCodeToken), "setAdapterSecret result never contains secret value");
  ok(sec.manager.getAdapterSecret("telegram", "bot-token") === secCodeToken, "main-only getAdapterSecret reads vault value");
  const secStatusJson = JSON.stringify(sec.manager.getStatus());
  ok(!secStatusJson.includes(secCodeToken), "manager status never contains adapter secret value");
  ok(!JSON.stringify(sec.manager.listAdapters()).includes(secCodeToken), "adapter list never contains secret value");
  ok(secStatusJson.includes('"bot-token":true'), "status exposes masked presence flag only");
  const secConfigRaw = readFileSync(sec.configFile, "utf8");
  ok(!/token|secret|password/i.test(secConfigRaw), "config.json has no secret fields/words");
  const secVaultRaw = readFileSync(sec.secretsFile, "utf8");
  ok(!secVaultRaw.includes(secCodeToken) && !secVaultRaw.includes("SENTINEL"), "secrets.json stores ciphertext only");
  ok(modeOf(sec.secretsFile) === 0o600 && modeOf(sec.remoteDir) === 0o700 && modeOf(sec.configFile) === 0o600, "remote files 0600 in 0700 dir");
  const secAuditRaw = readFileSync(sec.auditFile, "utf8");
  ok(secAuditRaw.includes("adapter.secret.set") && !secAuditRaw.includes(secCodeToken), "audit records secret set without value");
  const cfgUpdate = sec.manager.updateAdapterConfig("telegram", { enabled: true, allowedUserIds: ["u1"], botUsername: "@PinookBot", pollTimeoutSec: 5 });
  ok(cfgUpdate.ok && cfgUpdate.adapter.enabled === true, "updateAdapterConfig updates enabled/allowlist");
  ok(cfgUpdate.adapter.config.options.botUsername === "PinookBot" && cfgUpdate.adapter.config.options.pollTimeoutSec === 5, "flattened platform options normalized");
  ok(!JSON.stringify(cfgUpdate).includes(secCodeToken), "config update result has no secret value");
  const cleared = sec.manager.clearAdapterSecret("telegram", "bot-token");
  ok(cleared.ok && cleared.cleared === true && cleared.adapter.secrets["bot-token"] === false, "clearAdapterSecret removes presence");
  ok(sec.manager.getAdapterSecret("telegram", "bot-token") === null, "cleared secret gone from vault");
  ok(sec.manager.clearAdapterSecret("telegram", "bot-token").cleared === false, "clearing missing secret reports false");
  const secConfigReload = spec.publicRemoteConfig(JSON.parse(readFileSync(sec.configFile, "utf8")));
  ok(secConfigReload.adapters.telegram.options.botUsername === "PinookBot", "options persisted in config");

  // Trailing EOF fix check (step 11 follow-up).
  const managerRaw = read("electron/remote-manager.ts");
  ok(managerRaw.endsWith("\n") && !managerRaw.endsWith("\n\n"), "remote-manager.ts ends with single newline (no trailing blank line)");

  // ------------------------------------------------------------------
  // 2. Telegram adapter: polling/offset/reply/pairing/backoff/security.
  // ------------------------------------------------------------------
  const tgToken = "123456789:TELEGRAM_BOT_TOKEN_SENTINEL_abcdefghijklmnop";
  allSecretSentinels.push(tgToken);
  let tgClock = 1750000000000;
  const tg = makeManager(mods, "telegram", rootA, { now: () => tgClock });
  tg.manager.updateConfig({
    enabled: true,
    workspaceRoots: [rootA],
    adapters: { telegram: { enabled: true, allowedUserIds: [], allowedChatIds: [] } },
  });
  tg.manager.setAdapterSecret("telegram", "bot-token", tgToken);
  const tgUpdates = [];
  const tgSent = [];
  let tgMode = "updates";
  const tgFetch = makeFetch(async (call) => {
    if (call.url.endsWith(`/bot${tgToken}/getUpdates`)) {
      const body = JSON.parse(call.body || "{}");
      tgUpdates.push(body);
      if (tgMode === "fail") throw new Error(`network down for https://api.telegram.org/bot${tgToken}/getUpdates`);
      if (tgMode === "429") {
        return jsonResponse({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 1 } }, 429);
      }
      if (tgMode === "empty") return jsonResponse({ ok: true, result: [] });
      return jsonResponse({ ok: true, result: tgUpdates.length === 1 ? [tgNextPairUpdate] : [tgNextStatusUpdate] });
    }
    if (call.url.endsWith(`/bot${tgToken}/sendMessage`)) {
      const body = JSON.parse(call.body || "{}");
      tgSent.push(body);
      return jsonResponse({ ok: true, result: { message_id: tgSent.length + 100 } });
    }
    if (call.url.endsWith(`/bot${tgToken}/getMe`)) {
      return jsonResponse({ ok: true, result: { id: 123, username: "pinook_bot" } });
    }
    throw new Error("unexpected Telegram URL");
  });
  let tgNextPairUpdate;
  let tgNextStatusUpdate;
  const tgAdapter = new mods["remote-telegram"].TelegramAdapter({
    fetch: tgFetch,
    now: () => tgClock,
    autoLoop: false,
    backoffBaseMs: 100,
    backoffMaxMs: 500,
  });
  tg.manager.registerAdapter(tgAdapter);
  await tg.manager.start();
  ok(tg.manager.getStatus().adapters.find((a) => a.id === "telegram")?.state === "connected", "telegram adapter connected on manager.start");
  const tgCode = tg.manager.createPairingCode({ platform: "telegram", ttlMs: 300000 });
  const tgCodeText = tgCode.code;
  tgNextPairUpdate = {
    update_id: 100,
    message: { message_id: 1, from: { id: 555, username: "alice" }, chat: { id: 777 }, text: `/pair ${tgCodeText}` },
  };
  tgNextStatusUpdate = {
    update_id: 101,
    message: { message_id: 2, from: { id: 555, username: "alice" }, chat: { id: 777 }, text: "status" },
  };
  tg.hostCalls.length = 0;
  const tgPoll1 = await tgAdapter.pollOnce();
  ok(tgPoll1.ok && tgPoll1.updates === 1 && tgPoll1.dispatched === 1, "telegram first poll dispatched pairing message");
  ok(tgUpdates.length === 1 && tgUpdates[0].offset === undefined && tgUpdates[0].timeout === 25, "telegram getUpdates first poll has no offset");
  ok(tgSent.length === 1 && tgSent[0].chat_id === "777" && /Paired successfully/.test(tgSent[0].text), "telegram sendMessage pairing reply");
  ok(!tgSent[0].text.includes(tgCodeText) && !tgSent[0].text.includes(tgToken), "telegram pairing reply never echoes code/token");
  ok(tg.hostCalls.length === 0, "telegram pairing never reaches host bridge");
  ok(tg.manager.listDevices().length === 1, "telegram pairing created device via manager");
  const tgPoll2 = await tgAdapter.pollOnce();
  ok(tgPoll2.ok && tgPoll2.dispatched === 1, "telegram second poll dispatched paired status");
  ok(tgUpdates.length === 2 && tgUpdates[1].offset === 101, "telegram offset advanced to update_id + 1");
  ok(tgSent.length === 2 && /Remote Access status/.test(tgSent[1].text) && /Remote approvals: off/.test(tgSent[1].text), "telegram paired status reply routed through manager");
  const tgDevice = tg.manager.listDevices()[0];
  const tgDeviceToken = tg.manager.getDeviceToken(tgDevice.id);
  ok(!tgSent[1].text.includes(tgDeviceToken) && !tgSent[1].text.includes(tgToken), "telegram status reply has no device/bot token");
  // Unpaired sender gets pairing hint; invalid pairing code error not echoed.
  tgMode = "empty";
  tgFetch.calls.length = 0;
  tgSent.length = 0;
  const unpairedUpdate = {
    update_id: 102,
    message: { message_id: 3, from: { id: 999, username: "mallory" }, chat: { id: 888 }, text: "status" },
  };
  const tgHandleUnpaired = await tgAdapter.handleUpdate(unpairedUpdate);
  ok(tgHandleUnpaired === true && tgSent.length === 1 && /not paired/i.test(tgSent[0].text) && /pair <code>/i.test(tgSent[0].text), "unpaired telegram sender receives pairing hint");
  ok(tg.hostCalls.length === 0, "unpaired telegram sender never reaches host bridge");
  tgSent.length = 0;
  const badPairUpdate = {
    update_id: 103,
    message: { message_id: 4, from: { id: 999, username: "mallory" }, chat: { id: 888 }, text: "/pair ZZZZ9999" },
  };
  await tgAdapter.handleUpdate(badPairUpdate);
  ok(tgSent.length === 1 && !tgSent[0].text.includes("ZZZZ9999"), "telegram invalid pairing reply never echoes code");
  // Direct send + backoff/429/error redaction.
  tgSent.length = 0;
  await tgAdapter.sendText("777", "direct hello");
  ok(tgSent.length === 1 && tgSent[0].text === "direct hello", "telegram direct sendText works");
  tgFetch.calls.length = 0;
  tgMode = "fail";
  const fail1 = await tgAdapter.pollOnce();
  ok(!fail1.ok && fail1.backoffMs === 100 && !String(fail1.error).includes(tgToken) && fail1.error.includes("[redacted]"), "telegram poll failure backoff+redaction");
  const fail2 = await tgAdapter.pollOnce();
  ok(!fail2.ok && fail2.backoffMs === 200, "telegram backoff doubles on repeated failure");
  ok(tgAdapter.status().state === "error", "telegram error state exposed");
  tgMode = "429";
  const rate = await tgAdapter.pollOnce();
  ok(!rate.ok && rate.backoffMs === 1000, "telegram 429 honors retry_after");
  tgMode = "empty";
  const recovered = await tgAdapter.pollOnce();
  ok(recovered.ok && recovered.backoffMs === 0 && tgAdapter.status().state === "connected" && !tgAdapter.status().lastError, "telegram success resets backoff/error");
  ok(!tg.logs.join("\n").includes(tgToken) && !tg.logs.join("\n").includes(tgCodeText) && !tg.logs.join("\n").includes(tgDeviceToken), "telegram logs never contain token/pairing code/device token");
  ok(!readFileSync(tg.auditFile, "utf8").includes(tgToken) && !readFileSync(tg.auditFile, "utf8").includes(tgCodeText), "telegram audit never contains token/pairing code");
  // Lifecycle: disabled start rejected, missing secret unconfigured, testAdapter/restart/stop.
  await tg.manager.stop();
  ok(tg.manager.getStatus().adapters.find((a) => a.id === "telegram")?.state === "stopped", "telegram manager.stop stops adapter");
  tg.manager.updateAdapterConfig("telegram", { enabled: false });
  await expectRemoteAsync(() => tg.manager.startAdapter("telegram"), "ADAPTER_DISABLED", "startAdapter rejects disabled adapter");
  tg.manager.updateAdapterConfig("telegram", { enabled: true });
  tg.manager.clearAdapterSecret("telegram", "bot-token");
  const tgUnconfigured = await tg.manager.startAdapter("telegram");
  ok(!tgUnconfigured.ok && tgUnconfigured.errorCode === "ADAPTER_SECRET_MISSING" && tgUnconfigured.adapter.state === "unconfigured", "telegram enabled without token → unconfigured");
  tg.manager.setAdapterSecret("telegram", "bot-token", tgToken);
  const tgStartedAgain = await tg.manager.startAdapter("telegram");
  ok(tgStartedAgain.ok && tgStartedAgain.adapter.state === "connected", "telegram startAdapter works after secret set");
  const tgTest = await tg.manager.testAdapter("telegram");
  ok(tgTest.ok && /pinook_bot/.test(tgTest.detail || "") && !JSON.stringify(tgTest).includes(tgToken), "telegram testAdapter safe result");
  const tgStopped = await tg.manager.stopAdapter("telegram");
  ok(tgStopped.ok && tgStopped.adapter.state === "stopped", "telegram stopAdapter");
  const tgRestarted = await tg.manager.restartAdapter("telegram");
  ok(tgRestarted.ok && tgRestarted.adapter.state === "connected", "telegram restartAdapter");
  await tg.manager.stopAdapter("telegram");
  await expectRemoteAsync(() => tg.manager.startAdapter("matrix"), "ADAPTER_NOT_REGISTERED", "startAdapter unregistered rejected");
  await expectRemoteAsync(() => tg.manager.stopAdapter("matrix"), "ADAPTER_NOT_REGISTERED", "stopAdapter unregistered rejected");
  await expectRemoteAsync(() => tg.manager.testAdapter("matrix"), "ADAPTER_NOT_REGISTERED", "testAdapter unregistered rejected");

  // Telegram restart/replay: persisted offset + update-id dedupe survive restart.
  const tgr = makeManager(mods, "telegram-restart", rootA, { now: () => tgClock });
  tgr.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  tgr.manager.updateAdapterConfig("telegram", { enabled: true });
  tgr.manager.setAdapterSecret("telegram", "bot-token", tgToken);
  const tgRestartCode = tgr.manager.createPairingCode({ platform: "telegram", ttlMs: 300000 });
  const tgRestartPairUpdate = {
    update_id: 500,
    message: { message_id: 10, from: { id: 555, username: "alice" }, chat: { id: 777 }, text: `/pair ${tgRestartCode.code}` },
  };
  const tgRestartStatusUpdate = {
    update_id: 501,
    message: { message_id: 11, from: { id: 555, username: "alice" }, chat: { id: 777 }, text: "status" },
  };
  const tgrUpdates = [];
  const tgRestartSent = [];
  let tgrServerBatch = [tgRestartPairUpdate];
  const tgRestartFetch = makeFetch(async (call) => {
    if (call.url.endsWith(`/bot${tgToken}/getUpdates`)) {
      tgUpdates.length = 0;
      tgUpdates.push(JSON.parse(call.body || "{}"));
      return jsonResponse({ ok: true, result: tgrServerBatch });
    }
    if (call.url.endsWith(`/bot${tgToken}/sendMessage`)) {
      const body = JSON.parse(call.body || "{}");
      tgRestartSent.push(body);
      return jsonResponse({ ok: true, result: { message_id: tgRestartSent.length + 200 } });
    }
    throw new Error("unexpected Telegram URL");
  });
  const makeTgRestartAdapter = () =>
    new mods["remote-telegram"].TelegramAdapter({ fetch: tgRestartFetch, now: () => tgClock, autoLoop: false, backoffBaseMs: 100, backoffMaxMs: 500 });
  let tgRestartAdapter = makeTgRestartAdapter();
  tgr.manager.registerAdapter(tgRestartAdapter);
  await tgr.manager.start();
  const tgrPoll1 = await tgRestartAdapter.pollOnce();
  ok(tgrPoll1.ok && tgrPoll1.dispatched === 1 && tgRestartSent.length === 1 && /Paired successfully/.test(tgRestartSent[0].text), "telegram restart fixture first poll pairs");
  ok(tgr.manager.getStatus().adapters.find((a) => a.id === "telegram")?.state === "connected", "telegram restart fixture connected");
  ok(existsSync(path.join(tgr.remoteDir, "adapter-state-telegram.json")), "telegram persisted offset state file exists");
  await tgr.manager.stop();
  await tgr.manager.unregisterAdapter("telegram");
  tgrServerBatch = [tgRestartPairUpdate, tgRestartStatusUpdate];
  tgUpdates.length = 0;
  tgRestartAdapter = makeTgRestartAdapter();
  tgr.manager.registerAdapter(tgRestartAdapter);
  await tgr.manager.start();
  const tgrPoll2 = await tgRestartAdapter.pollOnce();
  ok(tgUpdates.length === 1 && tgUpdates[0].offset === 501, "telegram restart sends persisted confirming offset: " + tgUpdates[0]?.offset);
  ok(tgrPoll2.ok && tgrPoll2.dispatched === 1, "telegram redelivered batch dispatches only new update");
  ok(tgRestartSent.length === 2 && /Remote Access status/.test(tgRestartSent[1].text), "telegram replay does not duplicate pairing reply");
  ok(tgr.manager.listDevices().length === 1, "telegram restart replay does not create a duplicate device");
  await tgr.manager.stop();

  // ------------------------------------------------------------------
  // 3. Matrix adapter: mock SDK, routing, pairing, E2EE fail-closed.
  // ------------------------------------------------------------------
  function makeMatrixClient({ cryptoEnabled = true } = {}) {
    const listeners = new Map();
    const calls = { sent: [], initCrypto: 0, start: 0, stop: 0, off: [], rooms: {} };
    const client = {
      _crypto: null,
      _listeners: listeners,
      calls,
      ...(cryptoEnabled
        ? {
            async initRustCrypto() {
              calls.initCrypto += 1;
              this._crypto = { ready: true };
            },
          }
        : {}),
      getCrypto() {
        return this._crypto || null;
      },
      on(event, handler) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
      },
      off(event, handler) {
        listeners.get(event)?.delete(handler);
        calls.off.push(event);
      },
      emit(event, ...args) {
        for (const handler of [...(listeners.get(event) || [])]) handler(...args);
      },
      listenerCount(event) {
        return listeners.get(event)?.size || 0;
      },
      async startClient(opts) {
        calls.start += 1;
        calls.startOpts = opts;
      },
      async stopClient() {
        calls.stop += 1;
      },
      async sendMessage(roomId, content) {
        calls.sent.push({ roomId, content });
        return { event_id: `$ev${calls.sent.length}` };
      },
      getRoom(roomId) {
        return calls.rooms[roomId] || null;
      },
    };
    return client;
  }
  const matrixToken = "MATRIX_ACCESS_TOKEN_SENTINEL_syt_abcdefghijklmnop";
  allSecretSentinels.push(matrixToken);
  let matrixClock = 1760000000000;
  const mx = makeManager(mods, "matrix", rootA, { now: () => matrixClock });
  mx.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mx.manager.updateAdapterConfig("matrix", {
    enabled: true,
    homeserverUrl: "https://matrix.example.org/",
    userId: "@pinook:example.org",
    roomAllowlist: ["!allowed:example.org", "!enc:example.org", "!allowed:example.org"],
  });
  mx.manager.setAdapterSecret("matrix", "access-token", matrixToken);
  const mxSdkCalls = { created: [] };
  let mxClient = null;
  const mxSdk = {
    createClient(opts) {
      mxSdkCalls.created.push(opts);
      mxClient = makeMatrixClient({ cryptoEnabled: true });
      return mxClient;
    },
  };
  const mxAdapter = new mods["remote-matrix"].MatrixAdapter({ loadSdk: async () => mxSdk, now: () => matrixClock });
  mx.manager.registerAdapter(mxAdapter);
  await mx.manager.start();
  const mxStatus = mx.manager.getStatus().adapters.find((a) => a.id === "matrix");
  ok(mxStatus.state === "connected" && /E2EE ready/.test(mxStatus.detail || ""), "matrix adapter connected with E2EE");
  ok(mxSdkCalls.created.length === 1 && mxSdkCalls.created[0].baseUrl === "https://matrix.example.org" && mxSdkCalls.created[0].userId === "@pinook:example.org" && mxSdkCalls.created[0].accessToken === matrixToken, "matrix SDK createClient args");
  ok(mxClient.calls.initCrypto === 1 && mxClient.calls.start === 1, "matrix initRustCrypto + startClient invoked");
  ok(mxAdapter.hasCrypto() === true, "matrix crypto detected");
  ok(!JSON.stringify(mx.manager.getStatus()).includes(matrixToken), "matrix status has no access token");
  const mxAllowedRoom = { roomId: "!allowed:example.org", hasEncryptionStateEvent: () => false };
  const mxEncryptedRoom = { roomId: "!enc:example.org", hasEncryptionStateEvent: () => true };
  const mxBlockedRoom = { roomId: "!blocked:example.org", hasEncryptionStateEvent: () => false };
  let mxEventCounter = 0;
  const mxEvent = (sender, body, roomId, extra = {}) => {
    mxEventCounter += 1;
    return {
      type: extra.type || "m.room.message",
      sender,
      getType: () => extra.type || "m.room.message",
      getSender: () => sender,
      getContent: () => ({ msgtype: "m.text", body, ...(extra.content || {}) }),
      getId: () => extra.id || `$ev-${mxEventCounter}`,
      getTs: () => (extra.ts !== undefined ? extra.ts : NaN),
      getRoomId: () => roomId,
      isEncrypted: () => Boolean(extra.encrypted),
      isDecryptionFailure: () => Boolean(extra.decryptionFailure),
    };
  };
  const mxPairCode = mx.manager.createPairingCode({ platform: "matrix", ttlMs: 300000 });
  mx.hostCalls.length = 0;
  const mxPairRes = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", `!pair ${mxPairCode.code}`, "!allowed:example.org"),
    mxAllowedRoom,
  );
  ok(mxPairRes.processed === true && mxClient.calls.sent.length === 1, "matrix pairing event processed");
  ok(/Paired successfully/.test(mxClient.calls.sent[0].content.body) && !mxClient.calls.sent[0].content.body.includes(mxPairCode.code), "matrix pairing reply safe");
  ok(mx.hostCalls.length === 0, "matrix pairing route through manager");
  const mxStatusRes = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!allowed:example.org"),
    mxAllowedRoom,
  );
  ok(mxStatusRes.processed === true && mxClient.calls.sent.length === 2 && /Remote Access status/.test(mxClient.calls.sent[1].content.body), "matrix paired status routed");
  ok(!mxClient.calls.sent[1].content.body.includes(matrixToken) && !mxClient.calls.sent[1].content.body.includes(mx.manager.getDeviceToken(mx.manager.listDevices()[0].id)), "matrix reply has no tokens");
  const mxBlockedRes = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!blocked:example.org"),
    mxBlockedRoom,
  );
  ok(mxBlockedRes.processed === false && mxBlockedRes.ignored === true && mxClient.calls.sent.length === 2, "matrix room allowlist blocks inbound");
  const mxOwnRes = await mxAdapter.handleTimelineEvent(
    mxEvent("@pinook:example.org", "status", "!allowed:example.org"),
    mxAllowedRoom,
  );
  ok(mxOwnRes.processed === false && mxClient.calls.sent.length === 2, "matrix ignores own messages");
  mxClient.emit("Room.timeline", mxEvent("@alice:example.org", "sessions", "!allowed:example.org"), mxAllowedRoom, false);
  ok(await waitFor(() => mxClient.calls.sent.length === 3), "matrix listener emit routes through handleTimelineEvent");
  ok(/Sessions/.test(mxClient.calls.sent[2].content.body), "matrix sessions reply");
  const mxEncWithCrypto = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!enc:example.org"),
    mxEncryptedRoom,
  );
  ok(mxEncWithCrypto.processed === true && mxClient.calls.sent.length === 4 && mxClient.calls.sent[3].roomId === "!enc:example.org", "matrix encrypted room allowed when E2EE crypto available");
  // Event-id dedupe + historical initial-sync age ignore.
  const mxDupId = "$dup-event-1";
  const mxSentBeforeDup = mxClient.calls.sent.length;
  const mxDup1 = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!allowed:example.org", { id: mxDupId, ts: matrixClock + 5000 }),
    mxAllowedRoom,
  );
  const mxDup2 = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!allowed:example.org", { id: mxDupId, ts: matrixClock + 5000 }),
    mxAllowedRoom,
  );
  ok(mxDup1.processed === true && mxDup2.processed === false && mxDup2.duplicate === true && mxClient.calls.sent.length === mxSentBeforeDup + 1, "matrix dedupes event ids across replay");
  const mxOld = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!allowed:example.org", { ts: matrixClock - 120000 }),
    mxAllowedRoom,
  );
  ok(mxOld.processed === false && mxOld.historical === true && mxClient.calls.sent.length === mxSentBeforeDup + 1, "matrix ignores historical initial-sync events by age");
  await expectRemoteAsync(() => mxAdapter.sendText("!blocked:example.org", "hi"), "UNAUTHORIZED", "matrix sendText outside allowlist rejected");

  // Encrypted-room refusal without crypto (no plaintext fallback).
  const mxNoCryptoToken = "MATRIX_ACCESS_TOKEN_SENTINEL_no_crypto_xyz";
  allSecretSentinels.push(mxNoCryptoToken);
  const mxNo = makeManager(mods, "matrix-nocrypto", rootA);
  mxNo.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mxNo.manager.updateAdapterConfig("matrix", {
    enabled: true,
    homeserverUrl: "https://matrix.example.org",
    userId: "@pinook:example.org",
    roomAllowlist: ["!allowed:example.org", "!enc:example.org"],
  });
  mxNo.manager.setAdapterSecret("matrix", "access-token", mxNoCryptoToken);
  let mxNoClient = null;
  const mxNoAdapter = new mods["remote-matrix"].MatrixAdapter({
    loadSdk: async () => ({ createClient: () => (mxNoClient = makeMatrixClient({ cryptoEnabled: false })) }),
  });
  mxNo.manager.registerAdapter(mxNoAdapter);
  await mxNo.manager.start();
  const mxNoStatus = mxNo.manager.getStatus().adapters.find((a) => a.id === "matrix");
  ok(mxNoStatus.state === "connected" && /E2EE unavailable/.test(mxNoStatus.detail || ""), "matrix connects without crypto but flags E2EE unavailable");
  ok(mxNoAdapter.hasCrypto() === false && mxNoClient.calls.initCrypto === 0, "matrix crypto unavailable detected");
  const mxNoPair = mxNo.manager.createPairingCode({ platform: "matrix", ttlMs: 300000 });
  const mxNoPairRes = await mxNoAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", `pair ${mxNoPair.code}`, "!allowed:example.org"),
    mxAllowedRoom,
  );
  ok(mxNoPairRes.processed === true && mxNoClient.calls.sent.length === 1, "matrix unencrypted room still works without crypto");
  mxNo.hostCalls.length = 0;
  const mxRefused = await mxNoAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!enc:example.org"),
    mxEncryptedRoom,
  );
  ok(mxRefused.processed === false && mxRefused.refused === true && mxRefused.errorCode === "E2EE_REQUIRED", "matrix encrypted room refused without crypto");
  ok(mxNoClient.calls.sent.length === 1 && mxNo.hostCalls.length === 0, "matrix encrypted refusal never dispatches or sends plaintext");
  ok(/E2EE/.test(mxNoAdapter.status().lastError || ""), "matrix refusal recorded in status");
  const mxEncryptedEventFlag = await mxNoAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!allowed:example.org", { encrypted: true }),
    mxAllowedRoom,
  );
  ok(mxEncryptedEventFlag.refused === true && mxNoClient.calls.sent.length === 1, "matrix encrypted event flag refused without crypto");
  await expectRemoteAsync(() => mxNoAdapter.sendText("!enc:example.org", "hello", mxEncryptedRoom), "E2EE_REQUIRED", "matrix encrypted sendText refused without crypto");
  await expectRemoteAsync(() => mxNoAdapter.sendText("!allowed:example.org", "hello"), "E2EE_REQUIRED", "matrix sendText with unverifiable room state fails closed without crypto");
  ok(mxNoClient.calls.sent.length === 1, "matrix encrypted sendText did not send plaintext");
  await mxNo.manager.stop();
  ok(mxNoClient.calls.stop === 1 && mxNoClient.listenerCount("Room.timeline") === 0, "matrix stop cleanup stops client + removes listeners");
  const mxNoBefore = mxNoClient.calls.sent.length;
  mxNoClient.emit("Room.timeline", mxEvent("@alice:example.org", "sessions", "!allowed:example.org"), mxAllowedRoom, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  ok(mxNoClient.calls.sent.length === mxNoBefore, "matrix stopped adapter ignores events");

  // Missing dependency (injected loader + default lazy loader).
  const mxMissing = makeManager(mods, "matrix-missing", rootA);
  mxMissing.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mxMissing.manager.updateAdapterConfig("matrix", {
    enabled: true,
    homeserverUrl: "https://matrix.example.org",
    userId: "@pinook:example.org",
  });
  mxMissing.manager.setAdapterSecret("matrix", "access-token", mxNoCryptoToken);
  const mxMissingAdapter = new mods["remote-matrix"].MatrixAdapter({
    loadSdk: async () => {
      const error = new Error("Cannot find package 'matrix-js-sdk'");
      error.code = "ERR_MODULE_NOT_FOUND";
      throw error;
    },
  });
  mxMissing.manager.registerAdapter(mxMissingAdapter);
  await mxMissing.manager.start();
  const mxMissingStatus = mxMissing.manager.getStatus().adapters.find((a) => a.id === "matrix");
  ok(mxMissingStatus.state === "missing_dependency" && mxMissingStatus.errorCode === "MISSING_DEPENDENCY", "matrix missing dependency state/errorCode");
  ok(/matrix-js-sdk/.test(mxMissingStatus.lastError || "") && !JSON.stringify(mxMissingStatus).includes(mxNoCryptoToken), "matrix missing dependency message safe");
  const mxMissingTest = await mxMissing.manager.testAdapter("matrix");
  ok(!mxMissingTest.ok && mxMissingTest.errorCode === "MISSING_DEPENDENCY" && !JSON.stringify(mxMissingTest).includes(mxNoCryptoToken), "matrix testAdapter reports missing dependency safely");
  // Default lazy loader path (matrix-js-sdk is not installed in this repo).
  const mxLazy = makeManager(mods, "matrix-lazy", rootA);
  mxLazy.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mxLazy.manager.updateAdapterConfig("matrix", { enabled: true, homeserverUrl: "https://matrix.example.org", userId: "@pinook:example.org" });
  mxLazy.manager.setAdapterSecret("matrix", "access-token", mxNoCryptoToken);
  mxLazy.manager.registerAdapter(new mods["remote-matrix"].MatrixAdapter());
  await mxLazy.manager.start();
  const mxLazyStatus = mxLazy.manager.getStatus().adapters.find((a) => a.id === "matrix");
  ok(mxLazyStatus.state === "missing_dependency" && mxLazyStatus.errorCode === "MISSING_DEPENDENCY", "matrix default loader reports missing_dependency");
  await mx.manager.stop();
  ok(mxClient.calls.stop === 1 && mxClient.listenerCount("Room.timeline") === 0, "matrix stop cleanup on crypto client");
  const mxSentBeforeRestart = mxClient.calls.sent.length;
  await mx.manager.start();
  ok(mxSdkCalls.created.length === 2 && mxClient.calls.stop === 0, "matrix restart creates fresh client");
  const mxReplayAfterRestart = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!allowed:example.org", { id: mxDupId, ts: matrixClock + 9000 }),
    mxAllowedRoom,
  );
  ok(mxReplayAfterRestart.processed === false && mxReplayAfterRestart.duplicate === true && mxClient.calls.sent.length === 0, "matrix persisted event dedupe blocks replay after restart");
  const mxHistoricalAfterRestart = await mxAdapter.handleTimelineEvent(
    mxEvent("@alice:example.org", "status", "!allowed:example.org", { ts: matrixClock - 60000 }),
    mxAllowedRoom,
  );
  ok(mxHistoricalAfterRestart.processed === false && mxHistoricalAfterRestart.historical === true && mxClient.calls.sent.length === 0, "matrix fresh client ignores historical timeline events");
  await mx.manager.stop();
  ok(mxClient.calls.stop === 1 && mxClient.listenerCount("Room.timeline") === 0, "matrix stop cleanup after restart");
  ok(!mx.logs.join("\n").includes(matrixToken) && !mx.logs.join("\n").includes(mx.manager.getDeviceToken(mx.manager.listDevices()[0].id)), "matrix logs no token");

  // Matrix test(): disposable client is stopped and live adapter state is not mutated across await.
  const mxTestMgr = makeManager(mods, "matrix-test", rootA, { now: () => matrixClock });
  mxTestMgr.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mxTestMgr.manager.updateAdapterConfig("matrix", {
    enabled: true,
    homeserverUrl: "https://matrix.example.org",
    userId: "@pinook:example.org",
    roomAllowlist: ["!allowed:example.org"],
  });
  mxTestMgr.manager.setAdapterSecret("matrix", "access-token", matrixToken);
  const mxTestClients = [];
  const mxTestAdapter = new mods["remote-matrix"].MatrixAdapter({
    createClient: () => {
      const client = makeMatrixClient({ cryptoEnabled: true });
      const originalInit = client.initRustCrypto.bind(client);
      client.initRustCrypto = async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return originalInit();
      };
      mxTestClients.push(client);
      return client;
    },
    now: () => matrixClock,
  });
  mxTestMgr.manager.registerAdapter(mxTestAdapter);
  await mxTestMgr.manager.start();
  const mxLiveClient = mxTestClients[0];
  ok(Boolean(mxLiveClient) && mxLiveClient.calls.start === 1, "matrix test fixture live client started");
  const mxTestPromise = mxTestMgr.manager.testAdapter("matrix");
  await new Promise((resolve) => setTimeout(resolve, 5));
  await mxTestAdapter.sendText("!allowed:example.org", "during-test", mxAllowedRoom);
  ok(mxLiveClient.calls.sent.length === 1, "matrix test() does not mutate live client across await");
  const mxTestResult = await mxTestPromise;
  const mxTempClient = mxTestClients[1];
  ok(mxTestResult.ok && Boolean(mxTempClient) && mxTempClient !== mxLiveClient, "matrix testAdapter creates disposable client");
  ok(mxTempClient.calls.stop === 1 && mxLiveClient.calls.stop === 0, "matrix test() stops disposable client in finally and keeps live client running");
  await mxTestMgr.manager.stop();


  // ------------------------------------------------------------------
  // 4. Mattermost adapter: REST + WebSocket + polling fallback.
  // ------------------------------------------------------------------
  const mmToken = "MATTERMOST_ACCESS_TOKEN_SENTINEL_xxxxxxxxxxxx";
  allSecretSentinels.push(mmToken);
  class MockWebSocket {
    static instances = [];
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.closed = false;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      MockWebSocket.instances.push(this);
    }
    send(data) {
      this.sent.push(String(data));
    }
    close() {
      this.closed = true;
      if (typeof this.onclose === "function") this.onclose();
    }
    open() {
      if (typeof this.onopen === "function") this.onopen();
    }
    message(payload) {
      if (typeof this.onmessage === "function") this.onmessage({ data: typeof payload === "string" ? payload : JSON.stringify(payload) });
    }
  }
  let mmClock = 1770000000000;
  const mm = makeManager(mods, "mattermost", rootA, { now: () => mmClock });
  mm.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mm.manager.updateAdapterConfig("mattermost", {
    enabled: true,
    baseUrl: "https://mm.example.org/",
    teamId: "team-1",
    channelAllowlist: ["chan-1"],
  });
  mm.manager.setAdapterSecret("mattermost", "access-token", mmToken);
  const mmPosts = [];
  const mmFetch = makeFetch(async (call) => {
    if (call.method === "GET" && call.url.endsWith("/api/v4/users/me")) {
      return jsonResponse({ id: "bot-user", username: "pinook" });
    }
    if (call.method === "POST" && call.url.endsWith("/api/v4/posts")) {
      const body = JSON.parse(call.body || "{}");
      const post = { id: `post-${mmPosts.length + 1}`, channel_id: body.channel_id, message: body.message, user_id: "bot-user", create_at: mmClock };
      mmPosts.push({ body, headers: call.headers, post });
      return jsonResponse(post);
    }
    if (call.method === "GET" && call.url.includes("/api/v4/channels/chan-1/posts")) {
      return jsonResponse({
        order: ["p2", "p5"],
        posts: {
          p2: { id: "p2", channel_id: "chan-1", user_id: "user-1", message: "status", create_at: mmClock + 2000 },
          p5: { id: "p5", channel_id: "chan-1", user_id: "user-1", message: "status", create_at: mmClock + 5000 },
        },
      });
    }
    throw new Error("unexpected mattermost URL: " + call.method + " " + (call.url.includes("/api/v4/") ? call.url.split("/api/v4/")[1] : "unknown"));
  });
  const mmAdapter = new mods["remote-mattermost"].MattermostAdapter({
    fetch: mmFetch,
    WebSocket: MockWebSocket,
    now: () => mmClock,
    autoLoop: false,
    backoffBaseMs: 100,
    backoffMaxMs: 500,
  });
  MockWebSocket.instances.length = 0;
  mm.manager.registerAdapter(mmAdapter);
  await mm.manager.start();
  ok(MockWebSocket.instances.length === 1 && MockWebSocket.instances[0].url === "wss://mm.example.org/api/v4/websocket", "mattermost WebSocket URL built from baseUrl");
  const mmWs = MockWebSocket.instances[0];
  ok(mm.manager.getStatus().adapters.find((a) => a.id === "mattermost")?.state === "starting", "mattermost state starting before socket open");
  mmWs.open();
  const mmAuth = JSON.parse(mmWs.sent[0] || "{}");
  ok(mmAuth.action === "authentication_challenge" && mmAuth.data?.token === mmToken, "mattermost WebSocket auth challenge sent");
  ok(mm.manager.getStatus().adapters.find((a) => a.id === "mattermost")?.state === "connected", "mattermost state connected after socket open");
  const mmCode = mm.manager.createPairingCode({ platform: "mattermost", ttlMs: 300000 });
  mm.hostCalls.length = 0;
  mmWs.message({
    event: "posted",
    data: { post: JSON.stringify({ id: "p1", channel_id: "chan-1", user_id: "user-1", message: `!pair ${mmCode.code}`, create_at: mmClock + 1000 }) },
  });
  ok(await waitFor(() => mmPosts.length === 1), "mattermost WebSocket posted event created reply");
  ok(/Paired successfully/.test(mmPosts[0].body.message) && !mmPosts[0].body.message.includes(mmCode.code), "mattermost pairing reply safe");
  ok(/Bearer /.test(mmPosts[0].headers.Authorization || "") && mmPosts[0].headers.Authorization.includes(mmToken), "mattermost REST uses bearer token (mock capture only)");
  ok(mm.hostCalls.length === 0, "mattermost pairing never hits host bridge");
  ok(mm.manager.listDevices().length === 1, "mattermost pairing created device");
  mmWs.message({
    event: "posted",
    data: { post: JSON.stringify({ id: "p2", channel_id: "chan-1", user_id: "user-1", message: "status", create_at: mmClock + 2000 }) },
  });
  ok(await waitFor(() => mmPosts.length === 2), "mattermost paired status reply");
  ok(/Remote Access status/.test(mmPosts[1].body.message), "mattermost status reply routed through manager");
  const mmDeviceToken = mm.manager.getDeviceToken(mm.manager.listDevices()[0].id);
  ok(!mmPosts[1].body.message.includes(mmToken) && !mmPosts[1].body.message.includes(mmDeviceToken), "mattermost reply has no tokens");
  mmWs.message({
    event: "posted",
    data: { post: JSON.stringify({ id: "p3", channel_id: "chan-1", user_id: "bot-user", message: "status", create_at: mmClock + 3000 }) },
  });
  mmWs.message({
    event: "posted",
    data: { post: JSON.stringify({ id: "p4", channel_id: "chan-999", user_id: "user-1", message: "status", create_at: mmClock + 4000 }) },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  ok(mmPosts.length === 2, "mattermost ignores own posts and non-allowlisted channels");
  await mmAdapter.sendText("chan-1", "direct hello");
  ok(mmPosts.length === 3 && mmPosts[2].body.message === "direct hello", "mattermost direct sendText");
  // WebSocket close → REST fallback must keep dedupe (p2 replay skipped, p5 new processed).
  mmWs.close();
  ok(await waitFor(() => /polling/i.test(mm.manager.getStatus().adapters.find((a) => a.id === "mattermost")?.detail || "")), "mattermost WS close starts polling fallback");
  const mmFallbackPoll = await mmAdapter.pollOnce();
  ok(mmFallbackPoll.ok && mmFallbackPoll.processed === 1 && mmPosts.length === 4 && /Remote Access status/.test(mmPosts[3].body.message), "mattermost WS fallback keeps dedupe and processes only new post");
  ok(!mm.logs.join("\n").includes(mmToken) && !JSON.stringify(mm.manager.getStatus()).includes(mmToken) && !readFileSync(mm.auditFile, "utf8").includes(mmToken), "mattermost token never logged/status/audit");
  const mmTest = await mm.manager.testAdapter("mattermost");
  ok(mmTest.ok && /pinook/.test(mmTest.detail || "") && !JSON.stringify(mmTest).includes(mmToken), "mattermost testAdapter safe result");
  await mm.manager.stop();
  ok(mmWs.closed === true && mm.manager.getStatus().adapters.find((a) => a.id === "mattermost")?.state === "stopped", "mattermost stop closes WebSocket");

  // Polling fallback without WebSocket.
  const mmPollToken = "MATTERMOST_ACCESS_TOKEN_SENTINEL_polling_yyyy";
  allSecretSentinels.push(mmPollToken);
  let mmPollClock = 1800000000000;
  const mmp = makeManager(mods, "mattermost-poll", rootA, { now: () => mmPollClock });
  mmp.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mmp.manager.updateAdapterConfig("mattermost", {
    enabled: true,
    baseUrl: "https://mm.example.org",
    channelAllowlist: ["chan-1"],
  });
  mmp.manager.setAdapterSecret("mattermost", "access-token", mmPollToken);
  const mmPollPosts = [];
  const mmPollUrls = [];
  let mmpMode = "posts";
  let mmpCall = 0;
  let mmpReplay = false;
  const mmpFetch = makeFetch(async (call) => {
    if (call.method === "GET" && call.url.endsWith("/api/v4/users/me")) {
      return jsonResponse({ id: "bot-user", username: "pinook" });
    }
    if (call.method === "POST" && call.url.endsWith("/api/v4/posts")) {
      const body = JSON.parse(call.body || "{}");
      mmPollPosts.push(body);
      return jsonResponse({ id: `poll-post-${mmPollPosts.length}`, channel_id: body.channel_id, message: body.message, user_id: "bot-user" });
    }
    if (call.method === "GET" && call.url.includes("/api/v4/channels/chan-1/posts")) {
      mmPollUrls.push(call.url);
      if (mmpMode === "fail") throw new Error(`poll failed for ${call.url}`);
      if (mmpReplay) {
        return jsonResponse({
          order: ["p10"],
          posts: { p10: { id: "p10", channel_id: "chan-1", user_id: "user-1", message: `!pair ${mmPollCode.code}`, create_at: mmPollClock + 50000 } },
        });
      }
      mmpCall += 1;
      const since = new URL(call.url).searchParams.get("since");
      if (mmpCall === 1) {
        return jsonResponse({
          order: ["p10"],
          posts: { p10: { id: "p10", channel_id: "chan-1", user_id: "user-1", message: `!pair ${mmPollCode.code}`, create_at: mmPollClock + 1000 } },
        });
      }
      if (mmpCall === 2) {
        return jsonResponse({
          order: ["p10"],
          posts: { p10: { id: "p10", channel_id: "chan-1", user_id: "user-1", message: `!pair ${mmPollCode.code}`, create_at: mmPollClock + 1000 } },
        });
      }
      if (mmpCall === 3) {
        return jsonResponse({
          order: ["p11"],
          posts: { p11: { id: "p11", channel_id: "chan-1", user_id: "user-1", message: "status", create_at: mmPollClock + 2000 } },
        });
      }
      ok(
        since === String(mmPollClock) || since === String(mmPollClock + 1000) || since === String(mmPollClock + 2000),
        "mattermost poll since parameter seeded from start time and advanced: " + since,
      );
      return jsonResponse({ order: [], posts: {} });
    }
    throw new Error("unexpected mattermost poll URL");
  });
  const mmpAdapter = new mods["remote-mattermost"].MattermostAdapter({
    fetch: mmpFetch,
    WebSocket: null,
    now: () => mmPollClock,
    autoLoop: false,
    backoffBaseMs: 100,
    backoffMaxMs: 500,
  });
  mmp.manager.registerAdapter(mmpAdapter);
  await mmp.manager.start();
  const mmpStatus = mmp.manager.getStatus().adapters.find((a) => a.id === "mattermost");
  ok(mmpStatus.state === "connected" && /polling/i.test(mmpStatus.detail || ""), "mattermost polling fallback state");
  const mmPollCode = mmp.manager.createPairingCode({ platform: "mattermost", ttlMs: 300000 });
  mmp.hostCalls.length = 0;
  const mmp1 = await mmpAdapter.pollOnce();
  ok(mmp1.ok && mmp1.processed === 1 && mmPollPosts.length === 1 && /Paired successfully/.test(mmPollPosts[0].message), "mattermost polling pairing");
  const mmp2 = await mmpAdapter.pollOnce();
  ok(mmp2.ok && mmp2.processed === 0 && mmPollPosts.length === 1, "mattermost polling dedupes seen post ids");
  const mmp3 = await mmpAdapter.pollOnce();
  ok(mmp3.ok && mmp3.processed === 1 && mmPollPosts.length === 2 && /Remote Access status/.test(mmPollPosts[1].message), "mattermost polling paired status");
  ok(mmp.hostCalls.length === 0, "mattermost polling pairing never hits host bridge");
  ok(mmPollUrls.length >= 3 && /since=/.test(mmPollUrls[0]) && !/[?&]since=0(&|$)/.test(mmPollUrls[0]), "mattermost polling seeds since from start time (never since=0)");
  mmpMode = "fail";
  const mmpFail1 = await mmpAdapter.pollOnce();
  ok(!mmpFail1.ok && mmpFail1.backoffMs === 100 && !String(mmpFail1.error).includes(mmPollToken), "mattermost poll failure redacted + backoff");
  const mmpFail2 = await mmpAdapter.pollOnce();
  ok(!mmpFail2.ok && mmpFail2.backoffMs === 200, "mattermost poll backoff doubles");
  mmpMode = "posts";
  mmpCall = 10;
  const mmpRecover = await mmpAdapter.pollOnce();
  ok(mmpRecover.ok && mmpRecover.backoffMs === 0, "mattermost poll success resets backoff");
  ok(!mmp.logs.join("\n").includes(mmPollToken) && !readFileSync(mmp.auditFile, "utf8").includes(mmPollToken), "mattermost polling logs/audit no token");
  await mmp.manager.stop();
  ok(mmp.manager.getStatus().adapters.find((a) => a.id === "mattermost")?.state === "stopped", "mattermost polling stop");
  // Restart persistence: seen post ids survive new adapter instance on same state dir.
  await mmp.manager.unregisterAdapter("mattermost");
  ok(existsSync(path.join(mmp.remoteDir, "adapter-state-mattermost.json")), "mattermost persisted dedupe state file exists");
  const mmPollPostsBeforeRestart = mmPollPosts.length;
  mmpReplay = true;
  mmpMode = "posts";
  const mmpRestartAdapter = new mods["remote-mattermost"].MattermostAdapter({
    fetch: mmpFetch,
    WebSocket: null,
    now: () => mmPollClock,
    autoLoop: false,
  });
  mmp.manager.registerAdapter(mmpRestartAdapter);
  await mmp.manager.start();
  const mmpRestartPoll = await mmpRestartAdapter.pollOnce();
  ok(mmpRestartPoll.ok && mmpRestartPoll.processed === 0 && mmPollPosts.length === mmPollPostsBeforeRestart, "mattermost persisted seen ids block replay after restart");
  await mmp.manager.stop();

  // Fresh start ignores historical posts (first poll cursor = start time).
  const mmHist = makeManager(mods, "mattermost-history", rootA, { now: () => mmPollClock });
  mmHist.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mmHist.manager.updateAdapterConfig("mattermost", { enabled: true, baseUrl: "https://mm.example.org", channelAllowlist: ["chan-hist"] });
  mmHist.manager.setAdapterSecret("mattermost", "access-token", mmPollToken);
  const mmHistUrls = [];
  let mmHistReplies = 0;
  const mmHistFetch = makeFetch(async (call) => {
    if (call.method === "GET" && call.url.endsWith("/api/v4/users/me")) return jsonResponse({ id: "bot-user", username: "pinook" });
    if (call.method === "POST" && call.url.endsWith("/api/v4/posts")) {
      mmHistReplies += 1;
      return jsonResponse({ id: "hist-reply" });
    }
    if (call.method === "GET" && call.url.includes("/api/v4/channels/chan-hist/posts")) {
      mmHistUrls.push(call.url);
      return jsonResponse({
        order: ["old-1"],
        posts: { "old-1": { id: "old-1", channel_id: "chan-hist", user_id: "user-1", message: "status", create_at: mmPollClock - 60000 } },
      });
    }
    throw new Error("unexpected mattermost history URL");
  });
  const mmHistAdapter = new mods["remote-mattermost"].MattermostAdapter({ fetch: mmHistFetch, WebSocket: null, now: () => mmPollClock, autoLoop: false });
  mmHist.manager.registerAdapter(mmHistAdapter);
  await mmHist.manager.start();
  const mmHistPoll = await mmHistAdapter.pollOnce();
  ok(mmHistPoll.ok && mmHistPoll.processed === 0 && mmHistReplies === 0 && mmHistUrls.length === 1 && !/[?&]since=0(&|$)/.test(mmHistUrls[0]), "mattermost fresh start ignores historical posts and never polls since=0");
  await mmHist.manager.stop();

  // autoLoop polling start/stop cleanup.
  const mmLoop = makeManager(mods, "mattermost-loop", rootA);
  mmLoop.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mmLoop.manager.updateAdapterConfig("mattermost", { enabled: true, baseUrl: "https://mm.example.org", channelAllowlist: ["chan-loop"] });
  mmLoop.manager.setAdapterSecret("mattermost", "access-token", mmPollToken);
  let mmLoopCalls = 0;
  const mmLoopFetch = makeFetch(async (call) => {
    if (call.url.endsWith("/api/v4/users/me")) return jsonResponse({ id: "bot-user", username: "pinook" });
    if (call.url.includes("/api/v4/channels/chan-loop/posts")) {
      mmLoopCalls += 1;
      return jsonResponse({ order: [], posts: {} });
    }
    return jsonResponse({});
  });
  const mmLoopAdapter = new mods["remote-mattermost"].MattermostAdapter({
    fetch: mmLoopFetch,
    WebSocket: null,
    autoLoop: true,
    pollIntervalMs: 10,
  });
  mmLoop.manager.registerAdapter(mmLoopAdapter);
  await mmLoop.manager.start();
  ok(await waitFor(() => mmLoopCalls >= 1), "mattermost polling loop runs");
  await mmLoop.manager.stop();
  ok(mmLoop.manager.getStatus().adapters.find((a) => a.id === "mattermost")?.state === "stopped", "mattermost polling loop stops cleanly");

  // WebSocket unavailable + no channels → explicit error state.
  const mmNoChannels = makeManager(mods, "mattermost-nochannels", rootA);
  mmNoChannels.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  mmNoChannels.manager.updateAdapterConfig("mattermost", { enabled: true, baseUrl: "https://mm.example.org", channelAllowlist: [] });
  mmNoChannels.manager.setAdapterSecret("mattermost", "access-token", mmPollToken);
  mmNoChannels.manager.registerAdapter(
    new mods["remote-mattermost"].MattermostAdapter({ fetch: mmLoopFetch, WebSocket: null, autoLoop: false }),
  );
  await mmNoChannels.manager.start();
  const mmNoChStatus = mmNoChannels.manager.getStatus().adapters.find((a) => a.id === "mattermost");
  ok(mmNoChStatus.state === "error" && /no channels/i.test(mmNoChStatus.lastError || ""), "mattermost WS-unavailable without channels reports error");
  // Failed fallback resets running state so a later Start after fixing config works.
  mmNoChannels.manager.updateAdapterConfig("mattermost", { channelAllowlist: ["chan-retry"] });
  await mmNoChannels.manager.waitForReconcile();
  const mmRetryStart = await mmNoChannels.manager.startAdapter("mattermost");
  ok(mmRetryStart.ok && mmRetryStart.adapter.state === "connected", "mattermost retry Start succeeds after no-channel fallback error");
  await mmNoChannels.manager.stop();

  // ------------------------------------------------------------------
  // 5. WeCom official integrations + crypto + unofficial rejection.
  // ------------------------------------------------------------------
  const wecom = mods["remote-wecom"];
  const aesKey = Buffer.from(Array.from({ length: 32 }, (_, index) => index + 1)).toString("base64").replace(/=+$/, "");
  const callbackToken = "CALLBACK_TOKEN_SENTINEL_dummy";
  const corpSecret = "WECOM_CORP_SECRET_SENTINEL_dummy";
  const appSecret = "WECOM_APP_SECRET_SENTINEL_dummy";
  const corpId = "ww1234567890abcdef";
  const agentId = "1000002";
  const appId = "wx1234567890abcdef";
  const wecomAccessToken = "WECOM_ACCESS_TOKEN_SENTINEL_dummy";
  const oaAccessToken = "OA_ACCESS_TOKEN_SENTINEL_dummy";
  allSecretSentinels.push(callbackToken, corpSecret, appSecret, wecomAccessToken, oaAccessToken);
  ok(aesKey.length === 43, "encodingAESKey fixture is 43 chars");
  // Crypto helpers.
  const manualSig = crypto.createHash("sha1").update(["123", "abc", "tok"].sort().join("")).digest("hex");
  ok(wecom.computeWechatSignature("tok", "123", "abc") === manualSig, "wechat signature sorted sha1");
  ok(wecom.computeWechatSignature("tok", "123", "abc", "enc") !== manualSig, "wechat signature includes encrypt");
  ok(wecom.verifyWechatSignature("tok", "123", "abc", manualSig) === true, "wechat signature verifies");
  ok(wecom.verifyWechatSignature("tok", "123", "abc", "0".repeat(40)) === false, "wechat signature rejects wrong hash");
  const fixedRandom = Buffer.alloc(16, 0x0a);
  const encrypted = wecom.encryptWechatMessage("<xml><Content><![CDATA[hello]]></Content></xml>", aesKey, corpId, fixedRandom);
  ok(encrypted.length > 20 && !encrypted.includes("hello"), "wechat encrypt hides plaintext");
  const decrypted = wecom.decryptWechatMessage(encrypted, aesKey, corpId);
  ok(decrypted.message === "<xml><Content><![CDATA[hello]]></Content></xml>" && decrypted.receiveId === corpId, "wechat decrypt roundtrip");
  expectRemote(() => wecom.decryptWechatMessage(encrypted, aesKey, "ww-wrong-receive-id"), "WECOM_CRYPTO_ERROR", "wechat decrypt rejects wrong receiveId");
  expectRemote(() => wecom.decryptWechatMessage(encrypted.slice(0, -4) + "AAAA", aesKey, corpId), "WECOM_CRYPTO_ERROR", "wechat decrypt rejects tampered ciphertext");
  expectRemote(() => wecom.decodeEncodingAesKey("short"), "WECOM_CRYPTO_ERROR", "wechat rejects short EncodingAESKey");
  const cdataXml = wecom.buildWechatXml({ ToUserName: "to", Content: "a]]>b", MsgType: "text" });
  ok(cdataXml.includes("]]]]><![CDATA[>"), "wechat xml escapes CDATA terminator");
  ok(wecom.parseWechatXml(cdataXml).Content === "a]]>b", "wechat xml parser handles split CDATA");
  ok(wecom.parseWechatXml("<xml><A><![CDATA[1]]></A><B>2</B></xml>").B === "2", "wechat xml parser handles plain tags");
  expectRemote(() => wecom.parseWechatXml("<not-xml"), "WECOM_CRYPTO_ERROR", "wechat xml parser rejects invalid xml");

  // --- WeCom self-built app ---
  let wClock = 1780000000000;
  const w = makeManager(mods, "wecom", rootA, { now: () => wClock });
  w.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  w.manager.updateAdapterConfig("wecom", { enabled: true, mode: "wecom", corpId, agentId });
  w.manager.setAdapterSecret("wecom", "corp-secret", corpSecret);
  w.manager.setAdapterSecret("wecom", "callback-token", callbackToken);
  w.manager.setAdapterSecret("wecom", "encoding-aes-key", aesKey);
  const wStatus0 = w.manager.getStatus().adapters.find((a) => a.id === "wecom");
  ok(wStatus0.state === "unregistered" && wStatus0.enabled === true, "wecom configured before adapter registration");
  ok(wStatus0.secrets["corp-secret"] === true && wStatus0.secrets["callback-token"] === true && wStatus0.secrets["encoding-aes-key"] === true && wStatus0.secrets["app-secret"] === false, "wecom secret presence flags");
  const wTokenCalls = [];
  const wSendCalls = [];
  let wMode = "ok";
  const wFetch = makeFetch(async (call) => {
    if (call.url.includes("/cgi-bin/gettoken")) {
      wTokenCalls.push(call.url);
      if (wMode === "token-fail") throw new Error(`gettoken failed ${call.url}`);
      return jsonResponse({ errcode: 0, errmsg: "ok", access_token: wecomAccessToken, expires_in: 7200 });
    }
    if (call.url.includes("/cgi-bin/message/send")) {
      wSendCalls.push(call);
      if (wMode === "send-fail") return jsonResponse({ errcode: 40001, errmsg: "invalid credential" });
      return jsonResponse({ errcode: 0, errmsg: "ok" });
    }
    throw new Error("unexpected WeCom URL");
  });
  const wAdapter = new wecom.WeComAdapter({ fetch: wFetch, now: () => wClock });
  w.manager.registerAdapter(wAdapter);
  await w.manager.start();
  const wStatus = w.manager.getStatus().adapters.find((a) => a.id === "wecom");
  ok(wStatus.state === "connected" && /WeCom self-built app ready/.test(wStatus.detail || "") && /callback ready/.test(wStatus.detail || ""), "wecom adapter connected + callback ready");
  ok(wTokenCalls.length === 0, "wecom access token fetched lazily");
  const token1 = await wAdapter.getAccessToken();
  const token2 = await wAdapter.getAccessToken();
  ok(token1 === wecomAccessToken && token2 === wecomAccessToken && wTokenCalls.length === 1, "wecom access token cached");
  ok(wTokenCalls[0].includes(`corpid=${corpId}`) && wTokenCalls[0].includes(`corpsecret=${corpSecret}`), "wecom gettoken URL built with app credentials");
  wClock += 7_200_000 - 30_000;
  const token3 = await wAdapter.getAccessToken();
  ok(token3 === wecomAccessToken && wTokenCalls.length === 2, "wecom access token refreshes near expiry");
  await wAdapter.getAccessToken(true);
  ok(wTokenCalls.length === 3, "wecom access token forceRefresh bypasses cache");
  wMode = "send-fail";
  await expectRemoteAsync(() => wAdapter.sendText("user-1", "hello"), "ADAPTER_ERROR", "wecom send API errcode rejected");
  wMode = "ok";
  await wAdapter.sendText("user-1", "hello wecom");
  ok(wSendCalls.length === 2, "wecom send API called");
  const wSendBody = JSON.parse(wSendCalls[1].body || "{}");
  ok(wSendBody.touser === "user-1" && wSendBody.msgtype === "text" && wSendBody.agentid === agentId && wSendBody.text?.content === "hello wecom", "wecom message/send payload");
  ok(wSendCalls[1].url.includes(`access_token=${wecomAccessToken}`), "wecom send URL uses access token");
  ok(!w.logs.join("\n").includes(corpSecret) && !w.logs.join("\n").includes(wecomAccessToken) && !w.logs.join("\n").includes(callbackToken), "wecom logs no secrets/tokens");
  wMode = "token-fail";
  const tokenErr = await expectRemoteAsync(() => wAdapter.getAccessToken(true), "ADAPTER_ERROR", "wecom token network error sanitized");
  ok(!String(tokenErr?.message || "").includes(corpSecret) && !String(tokenErr?.message || "").includes(wecomAccessToken), "wecom token error no secret/token");
  wMode = "ok";
  wAdapter.clearTokenCache();
  // WeCom callback URL verification (encrypted echostr).
  const echoPlain = "wecom-echo-plain-123";
  const echoEncrypted = wecom.encryptWechatMessage(echoPlain, aesKey, corpId, fixedRandom);
  const wTs = String(Math.floor(wClock / 1000));
  const wNonce = "nonce-1";
  const wEchoSig = wecom.computeWechatSignature(callbackToken, wTs, wNonce, echoEncrypted);
  const wVerifyResp = await wAdapter.handleWebhook({
    method: "GET",
    query: { msg_signature: wEchoSig, timestamp: wTs, nonce: wNonce, echostr: echoEncrypted },
  });
  ok(wVerifyResp.status === 200 && wVerifyResp.body === echoPlain, "wecom callback GET verification decrypts echostr");
  const wStaleTs = String(Math.floor(wClock / 1000) - 3600);
  const wStaleSig = wecom.computeWechatSignature(callbackToken, wStaleTs, wNonce, echoEncrypted);
  const wStaleVerify = await wAdapter.handleWebhook({
    method: "GET",
    query: { msg_signature: wStaleSig, timestamp: wStaleTs, nonce: wNonce, echostr: echoEncrypted },
  });
  ok(wStaleVerify.status === 403 && /stale/i.test(wStaleVerify.body), "wecom callback rejects stale timestamp replay");
  const wFutureTs = String(Math.floor(wClock / 1000) + 3600);
  const wFutureSig = wecom.computeWechatSignature(callbackToken, wFutureTs, wNonce, echoEncrypted);
  const wFutureVerify = await wAdapter.handleWebhook({
    method: "GET",
    query: { msg_signature: wFutureSig, timestamp: wFutureTs, nonce: wNonce, echostr: echoEncrypted },
  });
  ok(wFutureVerify.status === 403, "wecom callback rejects future timestamp");
  const wVerifyBad = await wAdapter.handleWebhook({
    method: "GET",
    query: { msg_signature: "0".repeat(40), timestamp: wTs, nonce: wNonce, echostr: echoEncrypted },
  });
  ok(wVerifyBad.status === 403, "wecom callback GET rejects bad signature");
  // WeCom callback inbound pairing message (encrypted XML).
  const wPairCode = w.manager.createPairingCode({ platform: "wecom", ttlMs: 300000 });
  w.hostCalls.length = 0;
  const wInnerPair = wecom.buildWechatXml({
    ToUserName: corpId,
    FromUserName: "zhangsan",
    CreateTime: wTs,
    MsgType: "text",
    Content: `pair ${wPairCode.code}`,
    MsgId: "1001",
    AgentID: agentId,
  });
  const wEncPair = wecom.encryptWechatMessage(wInnerPair, aesKey, corpId, fixedRandom);
  const wPairSig = wecom.computeWechatSignature(callbackToken, wTs, wNonce, wEncPair);
  const wPairBody = wecom.buildEncryptedEnvelopeXml({ encrypt: wEncPair, signature: wPairSig, timestamp: wTs, nonce: wNonce });
  const wPairResp = await wAdapter.handleWebhook({
    method: "POST",
    query: { msg_signature: wPairSig, timestamp: wTs, nonce: wNonce },
    body: wPairBody,
  });
  ok(wPairResp.status === 200 && /application\/xml/.test(wPairResp.headers["content-type"] || ""), "wecom callback POST pairing responds XML");
  const wRespOuter = wecom.parseWechatXml(wPairResp.body);
  ok(wecom.verifyWechatSignature(callbackToken, wRespOuter.TimeStamp, wRespOuter.Nonce, wRespOuter.MsgSignature, wRespOuter.Encrypt) === true, "wecom encrypted reply signature verifies");
  const wRespInner = wecom.decryptWechatMessage(wRespOuter.Encrypt, aesKey, corpId).message;
  const wRespFields = wecom.parseWechatXml(wRespInner);
  ok(wRespFields.ToUserName === "zhangsan" && wRespFields.MsgType === "text" && /Paired successfully/.test(wRespFields.Content), "wecom encrypted reply contents");
  ok(!wRespFields.Content.includes(wPairCode.code) && !wRespInner.includes(corpSecret), "wecom reply no pairing code/secret");
  ok(w.hostCalls.length === 0 && w.manager.listDevices().length === 1, "wecom pairing dispatched via manager only");
  // Replay of the exact captured envelope must not re-dispatch/re-pair.
  const wReplayPair = await wAdapter.handleWebhook({
    method: "POST",
    query: { msg_signature: wPairSig, timestamp: wTs, nonce: wNonce },
    body: wPairBody,
  });
  ok(wReplayPair.status === 200 && wReplayPair.body === "" && w.manager.listDevices().length === 1, "wecom repeated encrypted callback envelope is deduped");
  // Paired status via encrypted callback.
  const wInnerStatus = wecom.buildWechatXml({
    ToUserName: corpId,
    FromUserName: "zhangsan",
    CreateTime: wTs,
    MsgType: "text",
    Content: "status",
    MsgId: "1002",
    AgentID: agentId,
  });
  const wEncStatus = wecom.encryptWechatMessage(wInnerStatus, aesKey, corpId, fixedRandom);
  const wStatusSig = wecom.computeWechatSignature(callbackToken, wTs, wNonce, wEncStatus);
  const wStatusResp = await wAdapter.handleWebhook({
    method: "POST",
    query: { msg_signature: wStatusSig, timestamp: wTs, nonce: wNonce },
    body: wecom.buildEncryptedEnvelopeXml({ encrypt: wEncStatus, signature: wStatusSig, timestamp: wTs, nonce: wNonce }),
  });
  ok(wStatusResp.status === 200, "wecom paired encrypted callback accepted");
  const wStatusOuter = wecom.parseWechatXml(wStatusResp.body);
  const wStatusInner = wecom.decryptWechatMessage(wStatusOuter.Encrypt, aesKey, corpId).message;
  const wStatusFields = wecom.parseWechatXml(wStatusInner);
  ok(/Remote Access status/.test(wStatusFields.Content) && /Remote approvals: off/.test(wStatusFields.Content), "wecom paired status reply");
  const wDeviceToken = w.manager.getDeviceToken(w.manager.listDevices()[0].id);
  ok(!wStatusFields.Content.includes(wecomAccessToken) && !wStatusFields.Content.includes(wDeviceToken) && !wStatusFields.Content.includes(corpSecret), "wecom status reply no tokens/secrets");
  // Same MsgId with a fresh signature/timestamp is still deduped.
  const wSameMsgTs = String(Math.floor(wClock / 1000) + 1);
  const wSameMsgNonce = "nonce-2";
  const wSameMsgSig = wecom.computeWechatSignature(callbackToken, wSameMsgTs, wSameMsgNonce, wEncStatus);
  const wSameMsgResp = await wAdapter.handleWebhook({
    method: "POST",
    query: { msg_signature: wSameMsgSig, timestamp: wSameMsgTs, nonce: wSameMsgNonce },
    body: wecom.buildEncryptedEnvelopeXml({ encrypt: wEncStatus, signature: wSameMsgSig, timestamp: wSameMsgTs, nonce: wSameMsgNonce }),
  });
  ok(wSameMsgResp.status === 200 && wSameMsgResp.body === "", "wecom duplicate MsgId is deduped per TTL");
  const wTamperedResp = await wAdapter.handleWebhook({
    method: "POST",
    query: { msg_signature: "f".repeat(40), timestamp: wTs, nonce: wNonce },
    body: wPairBody,
  });
  ok(wTamperedResp.status === 403, "wecom callback rejects tampered signature");
  const wTamperedEncrypt = wEncStatus.slice(0, -4) + "AAAA";
  const wTamperedEncSig = wecom.computeWechatSignature(callbackToken, wTs, wNonce, wTamperedEncrypt);
  const wBadEncResp = await wAdapter.handleWebhook({
    method: "POST",
    query: { msg_signature: wTamperedEncSig, timestamp: wTs, nonce: wNonce },
    body: wecom.buildEncryptedEnvelopeXml({ encrypt: wTamperedEncrypt, signature: wTamperedEncSig, timestamp: wTs, nonce: wNonce }),
  });
  ok(wBadEncResp.status === 400, "wecom callback rejects undecryptable payload");
  const wTest = await w.manager.testAdapter("wecom");
  ok(wTest.ok && /access token/i.test(wTest.detail || "") && !JSON.stringify(wTest).includes(corpSecret), "wecom testAdapter safe");
  const wAudit = readFileSync(w.auditFile, "utf8");
  for (const secret of [corpSecret, callbackToken, aesKey, wecomAccessToken, wDeviceToken, wPairCode.code]) {
    ok(!wAudit.includes(secret), `wecom audit no secret ${secret.slice(0, 12)}`);
    ok(!w.logs.join("\n").includes(secret), `wecom logs no secret ${secret.slice(0, 12)}`);
    ok(!JSON.stringify(w.manager.getStatus()).includes(secret), `wecom status no secret ${secret.slice(0, 12)}`);
    ok(!readFileSync(w.secretsFile, "utf8").includes(secret), `wecom vault ciphertext no secret ${secret.slice(0, 12)}`);
  }
  await w.manager.stop();
  ok(w.manager.getStatus().adapters.find((a) => a.id === "wecom")?.state === "stopped", "wecom stop state");

  // --- WeChat Official Account webhook ---
  let oaClock = 1790000000000;
  const oaTs = String(Math.floor(oaClock / 1000));
  const oa = makeManager(mods, "wechat-oa", rootA, { now: () => oaClock });
  oa.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  oa.manager.updateAdapterConfig("wecom", { enabled: true, mode: "official-account", appId });
  oa.manager.setAdapterSecret("wecom", "app-secret", appSecret);
  oa.manager.setAdapterSecret("wecom", "callback-token", callbackToken);
  oa.manager.setAdapterSecret("wecom", "encoding-aes-key", aesKey);
  const oaTokenCalls = [];
  const oaSendCalls = [];
  const oaFetch = makeFetch(async (call) => {
    if (call.url.includes("/cgi-bin/token?")) {
      oaTokenCalls.push(call.url);
      return jsonResponse({ access_token: oaAccessToken, expires_in: 7200 });
    }
    if (call.url.includes("/cgi-bin/message/custom/send")) {
      oaSendCalls.push(call);
      return jsonResponse({ errcode: 0, errmsg: "ok" });
    }
    throw new Error("unexpected Official Account URL");
  });
  const oaAdapter = new wecom.WeComAdapter({ fetch: oaFetch, now: () => oaClock });
  oa.manager.registerAdapter(oaAdapter);
  await oa.manager.start();
  const oaStatus = oa.manager.getStatus().adapters.find((a) => a.id === "wecom");
  ok(oaStatus.state === "connected" && /WeChat Official Account ready/.test(oaStatus.detail || ""), "official account adapter connected");
  await oaAdapter.sendText("openid-1", "hello official");
  await oaAdapter.sendText("openid-1", "second");
  ok(oaTokenCalls.length === 1 && oaSendCalls.length === 2, "official account token cache + custom send");
  ok(oaTokenCalls[0].includes(`appid=${appId}`) && oaTokenCalls[0].includes(`secret=${appSecret}`), "official account token URL params");
  const oaSendBody = JSON.parse(oaSendCalls[0].body || "{}");
  ok(oaSendBody.touser === "openid-1" && oaSendBody.msgtype === "text" && oaSendBody.text?.content === "hello official", "official account custom send payload");
  ok(oaSendCalls[0].url.includes(`access_token=${oaAccessToken}`), "official account send uses access token");
  const oaEchoSig = wecom.computeWechatSignature(callbackToken, oaTs, wNonce);
  const oaVerify = await oaAdapter.handleWebhook({
    method: "GET",
    query: { signature: oaEchoSig, timestamp: oaTs, nonce: wNonce, echostr: "oa-echo-plain" },
  });
  ok(oaVerify.status === 200 && oaVerify.body === "oa-echo-plain", "official account GET verification returns echostr");
  const oaVerifyBad = await oaAdapter.handleWebhook({
    method: "GET",
    query: { signature: "a".repeat(40), timestamp: oaTs, nonce: wNonce, echostr: "oa-echo-plain" },
  });
  ok(oaVerifyBad.status === 403, "official account GET rejects bad signature");
  // Plaintext webhook is fail-closed by default (body is not signature-bound); opt-in is explicit.
  const oaPairCode = oa.manager.createPairingCode({ platform: "wecom", ttlMs: 300000 });
  oa.hostCalls.length = 0;
  const oaPlainBody = wecom.buildWechatXml({
    ToUserName: "gh_account",
    FromUserName: "openid-user",
    CreateTime: oaTs,
    MsgType: "text",
    Content: `/pair ${oaPairCode.code}`,
    MsgId: "2001",
  });
  const oaPlainRejected = await oaAdapter.handleWebhook({
    method: "POST",
    query: { signature: oaEchoSig, timestamp: oaTs, nonce: wNonce, encrypt_type: "raw" },
    body: oaPlainBody,
  });
  ok(oaPlainRejected.status === 403 && /plaintext/i.test(oaPlainRejected.body) && oa.manager.listDevices().length === 0, "official account plaintext webhook rejected unless explicitly opted in");
  const oaPlainOptIn = oa.manager.updateAdapterConfig("wecom", { allowPlaintextCallbacks: true });
  ok(oaPlainOptIn.ok === true && oaPlainOptIn.adapter.config.options.allowPlaintextCallbacks === true, "official account plaintext opt-in persists");
  const oaPlainResp = await oaAdapter.handleWebhook({
    method: "POST",
    query: { signature: oaEchoSig, timestamp: oaTs, nonce: wNonce, encrypt_type: "raw" },
    body: oaPlainBody,
  });
  ok(oaPlainResp.status === 200 && /application\/xml/.test(oaPlainResp.headers["content-type"] || ""), "official account plaintext webhook responds XML when opted in");
  ok(!oaPlainResp.body.includes("<Encrypt>"), "official account plaintext reply is not encrypted");
  const oaPlainFields = wecom.parseWechatXml(oaPlainResp.body);
  ok(oaPlainFields.ToUserName === "openid-user" && oaPlainFields.FromUserName === "gh_account" && /Paired successfully/.test(oaPlainFields.Content), "official account passive reply fields");
  ok(!oaPlainFields.Content.includes(oaPairCode.code), "official account reply never echoes pairing code");
  // Replay of the opted-in plaintext body with a valid signed query is deduped by MsgId.
  const oaPlainReplay = await oaAdapter.handleWebhook({
    method: "POST",
    query: { signature: oaEchoSig, timestamp: oaTs, nonce: wNonce, encrypt_type: "raw" },
    body: oaPlainBody,
  });
  ok(oaPlainReplay.status === 200 && oaPlainReplay.body === "" && oa.manager.listDevices().length === 1, "official account plaintext replay is deduped by MsgId");
  const oaPlainBad = await oaAdapter.handleWebhook({
    method: "POST",
    query: { signature: "b".repeat(40), timestamp: oaTs, nonce: wNonce },
    body: oaPlainBody,
  });
  ok(oaPlainBad.status === 403, "official account plaintext rejects bad signature");
  // Safe-mode encrypted webhook status.
  const oaInner = wecom.buildWechatXml({
    ToUserName: "gh_account",
    FromUserName: "openid-user",
    CreateTime: oaTs,
    MsgType: "text",
    Content: "status",
    MsgId: "2002",
  });
  const oaEnc = wecom.encryptWechatMessage(oaInner, aesKey, appId, fixedRandom);
  const oaMsgSig = wecom.computeWechatSignature(callbackToken, oaTs, wNonce, oaEnc);
  const oaEncResp = await oaAdapter.handleWebhook({
    method: "POST",
    query: { signature: oaMsgSig, msg_signature: oaMsgSig, timestamp: oaTs, nonce: wNonce, encrypt_type: "aes" },
    body: wecom.buildEncryptedEnvelopeXml({ encrypt: oaEnc, signature: oaMsgSig, timestamp: oaTs, nonce: wNonce }),
  });
  ok(oaEncResp.status === 200, "official account encrypted webhook accepted");
  const oaRespOuter = wecom.parseWechatXml(oaEncResp.body);
  ok(wecom.verifyWechatSignature(callbackToken, oaRespOuter.TimeStamp, oaRespOuter.Nonce, oaRespOuter.MsgSignature, oaRespOuter.Encrypt) === true, "official account encrypted reply signature verifies");
  const oaRespInner = wecom.decryptWechatMessage(oaRespOuter.Encrypt, aesKey, appId).message;
  const oaRespFields = wecom.parseWechatXml(oaRespInner);
  ok(/Remote Access status/.test(oaRespFields.Content) && /Remote approvals: off/.test(oaRespFields.Content), "official account encrypted status reply");
  ok(!oaRespFields.Content.includes(oaAccessToken) && !oaRespFields.Content.includes(appSecret), "official account status reply no secrets");
  const oaEncBad = await oaAdapter.handleWebhook({
    method: "POST",
    query: { signature: "c".repeat(40), msg_signature: "c".repeat(40), timestamp: oaTs, nonce: wNonce, encrypt_type: "aes" },
    body: wecom.buildEncryptedEnvelopeXml({ encrypt: oaEnc, signature: oaMsgSig, timestamp: oaTs, nonce: wNonce }),
  });
  ok(oaEncBad.status === 403, "official account encrypted rejects bad signature");
  const oaTest = await oa.manager.testAdapter("wecom");
  ok(oaTest.ok && /Official Account/.test(oaTest.detail || "") && !JSON.stringify(oaTest).includes(appSecret), "official account testAdapter safe");
  const oaAudit = readFileSync(oa.auditFile, "utf8");
  for (const secret of [appSecret, callbackToken, aesKey, oaAccessToken, oaPairCode.code]) {
    ok(!oaAudit.includes(secret), `official account audit no secret ${secret.slice(0, 12)}`);
    ok(!oa.logs.join("\n").includes(secret), `official account logs no secret ${secret.slice(0, 12)}`);
    ok(!JSON.stringify(oa.manager.getStatus()).includes(secret), `official account status no secret ${secret.slice(0, 12)}`);
  }
  await oa.manager.stop();

  // Unofficial WeChat runtime rejection + missing secret state.
  const unofficialAdapter = new wecom.WeComAdapter({ fetch: async () => jsonResponse({}) });
  const fakeCtx = {
    platform: "wecom",
    dispatch: async () => ({ ok: true }),
    getStatus: () => ({ adapters: [] }),
    getAdapterConfig: () => ({
      enabled: true,
      allowedUserIds: [],
      allowedChatIds: [],
      options: { mode: "personal", appId: "wx1234567890abcdef" },
    }),
    getSecret: () => "dummy-secret",
  };
  await expectRemoteAsync(() => unofficialAdapter.start(fakeCtx), "UNOFFICIAL_WECHAT_UNSUPPORTED", "wecom adapter runtime rejects unofficial mode");
  const wecomMissing = makeManager(mods, "wecom-missing", rootA);
  wecomMissing.manager.updateConfig({ enabled: true, workspaceRoots: [rootA] });
  wecomMissing.manager.updateAdapterConfig("wecom", { enabled: true, mode: "wecom", corpId, agentId });
  wecomMissing.manager.registerAdapter(new wecom.WeComAdapter({ fetch: async () => jsonResponse({}) }));
  await wecomMissing.manager.start();
  const wmStatus = wecomMissing.manager.getStatus().adapters.find((a) => a.id === "wecom");
  ok(wmStatus.state === "unconfigured" && wmStatus.errorCode === "ADAPTER_SECRET_MISSING", "wecom missing secret → unconfigured");
  const wmTest = await wecomMissing.manager.testAdapter("wecom");
  ok(!wmTest.ok && wmTest.errorCode === "ADAPTER_SECRET_MISSING", "wecom missing secret testAdapter");

  // ------------------------------------------------------------------
  // 6. Static wiring/write-only checks + final no-leak sweep.
  // ------------------------------------------------------------------
  const sources = {
    util: read("electron/remote-adapter-util.ts"),
    telegram: read("electron/remote-telegram.ts"),
    matrix: read("electron/remote-matrix.ts"),
    mattermost: read("electron/remote-mattermost.ts"),
    wecom: read("electron/remote-wecom.ts"),
    main: read("electron/main.ts"),
    preload: read("electron/preload.ts"),
    types: read("src/types.ts"),
    store: read("src/state/store.ts"),
    entry: read("src/main.tsx"),
    agents: read("AGENTS.md"),
  };
  for (const [name, source] of Object.entries(sources)) {
    if (["util", "telegram", "matrix", "mattermost", "wecom"].includes(name)) {
      ok(!/from\s+["']electron["']/.test(source), `${name} adapter has no Electron import`);
      ok(!/from\s+["']react/.test(source), `${name} adapter has no React import`);
      ok(!/child_process|\bexecSync\b|\bexecFileSync\b|\bspawnSync\b/.test(source), `${name} adapter never shells out`);
      ok(!/from\s+["'](?:wechaty|@wechaty|wechat4u|padlocal)/.test(source), `${name} has no unofficial WeChat imports`);
    }
  }
  ok(/import\(.*moduleName\)/.test(sources.matrix) || /import\(moduleName\)/.test(sources.matrix), "matrix SDK is loaded via lazy dynamic import variable");
  for (const channel of [
    "remote:adapters:list",
    "remote:adapters:config",
    "remote:adapters:set-secret",
    "remote:adapters:clear-secret",
    "remote:adapters:start",
    "remote:adapters:stop",
    "remote:adapters:test",
  ]) {
    ok(sources.main.includes(`ipcMain.handle("${channel}"`), `main IPC channel: ${channel}`);
    ok(sources.preload.includes(`ipcRenderer.invoke("${channel}"`), `preload IPC channel: ${channel}`);
  }
  ok(/new TelegramAdapter\(\)/.test(sources.main) && /new MatrixAdapter\(\)/.test(sources.main) && /new MattermostAdapter\(\)/.test(sources.main) && /new WeComAdapter\(\)/.test(sources.main), "main registers all four platform adapters");
  ok(/adapters:\s*\{/.test(sources.preload) && /updateConfig:/.test(sources.preload) && /setSecret:/.test(sources.preload) && /clearSecret:/.test(sources.preload), "preload exposes remote.adapters APIs");
  ok(/RemoteAdapterStatus/.test(sources.types) && /adapters\?:/.test(sources.types) && /setSecret:/.test(sources.types), "types declare remote adapters API");
  ok(/remoteAdapters:\s*RemoteAdapterStatus\[\]/.test(sources.store), "store state remoteAdapters");
  for (const action of [
    "refreshRemoteAdapters",
    "updateRemoteAdapterConfig",
    "setRemoteAdapterSecret",
    "clearRemoteAdapterSecret",
    "startRemoteAdapter",
    "stopRemoteAdapter",
    "testRemoteAdapter",
  ]) {
    ok(sources.store.includes(`${action}:`), `store action ${action}`);
  }
  ok(/remoteAdapters:\s*Array\.isArray\(remoteHydration\.status\?\.adapters\)/.test(sources.store), "store boot hydrates remoteAdapters");
  ok(/window\.piDesktop\?\.remote\?\.onChanged/.test(sources.entry) && /refreshRemote\(true\)/.test(sources.entry), "renderer refreshes remote on remote:changed");
  ok(!/getAdapterSecret/.test(sources.preload) && !/getAdapterSecret/.test(sources.types) && !/getAdapterSecret/.test(sources.store), "adapter secret getter never exposed to renderer");
  ok(!/getDeviceToken/.test(sources.preload) && !/getDeviceToken/.test(sources.types) && !/getDeviceToken/.test(sources.store), "device token getter never exposed to renderer");
  ok(!/ipcMain\.handle\("remote:[^"]*(?:token|secret-value)/.test(sources.main), "no IPC channel exposes secret values");
  ok(/Remote Access platform adapters|Remote adapters/i.test(sources.agents), "AGENTS.md documents Remote adapters");
  ok(/pkill/.test(sources.agents) && /user's running Pi Nook/.test(sources.agents), "AGENTS.md keeps no-broad-pkill rule");

  // Final no-leak sweep over every secret sentinel in the main secrets/config/audit files created above.
  for (const sentinel of allSecretSentinels) {
    const files = [sec.configFile, sec.secretsFile, sec.auditFile, tg.configFile, tg.secretsFile, tg.auditFile, mx.configFile, mx.secretsFile, mx.auditFile, mm.configFile, mm.secretsFile, mm.auditFile, w.configFile, w.secretsFile, w.auditFile, oa.configFile, oa.secretsFile, oa.auditFile];
    for (const file of files) {
      if (!existsSync(file)) continue;
      const raw = readFileSync(file, "utf8");
      ok(!raw.includes(sentinel), `no plaintext secret ${sentinel.slice(0, 10)} in ${path.basename(file)}`);
    }
  }
  for (const item of [sec, tg, mx, mm, mmp, mmLoop, mmNoChannels, w, oa, wecomMissing]) {
    const logsText = item.logs.join("\n");
    for (const sentinel of allSecretSentinels) {
      ok(!logsText.includes(sentinel), `no secret ${sentinel.slice(0, 10)} in captured logs`);
    }
    ok(!JSON.stringify(item.manager.getStatus()).includes("rt_"), "status never exposes device token prefix");
  }

  console.log(`remote-adapters: ${checks} checks passed`);
} catch (error) {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
} finally {
  try {
    process.env.XDG_CONFIG_HOME = oldXdg;
  } catch {}
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}
