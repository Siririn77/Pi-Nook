/**
 * remote-core — Remote Access core unit suite (v0.4.0 step 11):
 * spec/schema/config/workspace roots, encrypted vault (mock box + fail closed),
 * atomic 0600/0700 storage, pairing TTL/single-use/attempts/revocation/device
 * auth, structured command parsing (no raw shell), remote approvals default OFF
 * then explicit opt-in, workspace containment, host bridge invocation/error
 * mapping, audit redaction/bounds/rotation, manager lifecycle/adapter registry,
 * unpaired sender restrictions and zero plaintext secret leakage.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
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
const noTempArtifacts = (dir) => {
  if (!existsSync(dir)) return true;
  return !readdirSync(dir).some((name) => /\.tmp-|\.lock$/.test(name));
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "remote-core-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = path.join(tmp, "xdg");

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

function makeMockBox(options = {}) {
  let available = options.available !== false;
  const stats = { encrypts: 0, decrypts: 0 };
  return {
    backend: "mock-secret-box",
    stats,
    available: () => available,
    setAvailable: (value) => {
      available = Boolean(value);
    },
    encrypt(plain) {
      if (!available) throw new Error("box unavailable");
      stats.encrypts += 1;
      return Buffer.from(`mockenc:${Buffer.from(String(plain), "utf8").toString("hex")}`, "utf8").toString("base64");
    },
    decrypt(cipher) {
      if (!available) throw new Error("box unavailable");
      stats.decrypts += 1;
      const raw = Buffer.from(String(cipher), "base64").toString("utf8");
      if (!raw.startsWith("mockenc:")) throw new Error("bad ciphertext");
      return Buffer.from(raw.slice("mockenc:".length), "hex").toString("utf8");
    },
  };
}

const expectRemote = (fn, code, label) => {
  let err = null;
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      throw new Error("expected synchronous throw, got promise");
    }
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

try {
  const entries = [
    "src/lib/remote-spec.ts",
    "electron/remote-vault.ts",
    "electron/remote-config.ts",
    "electron/remote-pairing.ts",
    "electron/remote-audit.ts",
    "electron/remote-manager.ts",
    "electron/remote-adapters.ts",
  ];
  const mods = {};
  for (const entry of entries) {
    const name = path.basename(entry, ".ts");
    const outfile = path.join(tmp, `${name}.mjs`);
    await build({ entryPoints: [entry], bundle: true, format: "esm", outfile, platform: "node" });
    mods[name] = await import(pathToFileURL(outfile).href);
  }
  const spec = mods["remote-spec"];
  const vaultMod = mods["remote-vault"];
  const configMod = mods["remote-config"];
  const pairingMod = mods["remote-pairing"];
  const auditMod = mods["remote-audit"];
  const managerMod = mods["remote-manager"];

  // ------------------------------------------------------------------
  // 1. Spec constants, workspace roots and config validation (pure).
  // ------------------------------------------------------------------
  ok(spec.REMOTE_SCHEMA_VERSION === 1, "schema version is 1");
  ok(spec.REMOTE_PLATFORM_IDS.join(",") === "telegram,matrix,mattermost,wecom", "known platforms");
  ok(spec.MAX_WORKSPACE_ROOTS === 16 && spec.MAX_WORKSPACE_ROOT_LENGTH === 1024, "workspace root limits");
  ok(spec.DEFAULT_PAIRING_TTL_MS === 10 * 60 * 1000, "default pairing TTL 10 minutes");
  ok(spec.PAIRING_CODE_LENGTH === 8 && spec.PAIRING_CODE_ALPHABET.length === 32, "pairing code alphabet/length");
  ok(!/[IO01]/.test(spec.PAIRING_CODE_ALPHABET), "pairing alphabet excludes ambiguous I/O/0/1");
  ok(spec.AUDIT_DEFAULT_LIMIT === 100 && spec.AUDIT_MAX_LIMIT === 500, "audit limits 100/500");

  const defaults = spec.defaultRemoteConfig();
  ok(defaults.enabled === false && defaults.remoteApprovals === false, "defaults: disabled + remote approvals OFF");
  ok(defaults.workspaceRoots.length === 0 && defaults.devices.length === 0, "defaults: no roots/devices");
  ok(spec.REMOTE_PLATFORM_IDS.every((id) => defaults.adapters[id].enabled === false), "defaults: adapters disabled");
  ok(spec.normalizeWorkspaceRootPath("/home/user/project") === "/home/user/project", "absolute path accepted");
  ok(spec.normalizeWorkspaceRootPath("/home/user/project/") === "/home/user/project", "trailing slash stripped");
  ok(spec.normalizeWorkspaceRootPath("relative/path") === null, "relative path rejected");
  ok(spec.normalizeWorkspaceRootPath("/home/../etc") === null, ".. segment rejected");
  ok(spec.normalizeWorkspaceRootPath("/home/./user") === null, ". segment rejected");
  ok(spec.normalizeWorkspaceRootPath("/") === null, "filesystem root rejected");
  ok(spec.normalizeWorkspaceRootPath(`/${"x".repeat(1025)}`) === null, "overlong root rejected");
  ok(spec.normalizeWorkspaceRootPath("/bad\0path") === null, "NUL path rejected");

  const rootPure = spec.publicRemoteConfig(defaults);
  const patched = spec.applyRemoteConfigPatch(rootPure, { enabled: true, remoteApprovals: false, workspaceRoots: ["/a", "/a", "/b"] }, (v) => spec.normalizeWorkspaceRootPath(v));
  ok(patched.ok && same(patched.config.workspaceRoots, ["/a", "/b"]) && patched.config.enabled === true, "patch normalizes/dedupes roots");
  ok(!spec.applyRemoteConfigPatch(rootPure, { devices: [] }).ok, "config patch rejects devices field");
  ok(!spec.applyRemoteConfigPatch(rootPure, { secret: "x" }).ok, "config patch rejects unknown field");
  ok(!spec.applyRemoteConfigPatch(rootPure, { enabled: "yes" }).ok, "config patch rejects non-boolean enabled");
  ok(!spec.applyRemoteConfigPatch(rootPure, { remoteApprovals: 1 }).ok, "config patch rejects non-boolean approvals");
  ok(!spec.applyRemoteConfigPatch(rootPure, { workspaceRoots: ["relative"] }).ok, "config patch rejects relative root");
  ok(!spec.applyRemoteConfigPatch(rootPure, { workspaceRoots: Array.from({ length: 17 }, (_, i) => `/r${i}`) }).ok, "config patch rejects >16 roots");
  ok(!spec.applyRemoteConfigPatch(rootPure, { adapters: { slack: { enabled: true } } }).ok, "config patch rejects unknown platform");
  ok(!spec.applyRemoteConfigPatch(rootPure, { adapters: { telegram: { token: "x" } } }).ok, "adapter config rejects secrets/unknown fields");
  const adapterPatch = spec.applyRemoteConfigPatch(rootPure, { adapters: { telegram: { enabled: true, allowedUserIds: ["u1", "u1", " u2 "], allowedChatIds: ["c1"] } } });
  ok(adapterPatch.ok && adapterPatch.config.adapters.telegram.enabled && same(adapterPatch.config.adapters.telegram.allowedUserIds, ["u1", "u2"]), "adapter allowlists normalized");

  // ------------------------------------------------------------------
  // 2. Vault: encryption via mock box, 0600/0700 atomic, fail closed.
  // ------------------------------------------------------------------
  const vaultBase = makeBase("vault");
  const box = makeMockBox();
  const vault = new vaultMod.RemoteVault({ baseAgentDir: vaultBase, box, now: () => 1700000000000 });
  ok(vault.available() && vault.backend() === "mock-secret-box", "vault reports mock box");
  const vaultPath = path.join(tmp, "vault", "pi-nook", "remote", "secrets.json");
  ok(vault.path === vaultPath, "vault path under configRoot/remote/secrets.json");
  ok(vault.status().entries === 0 && vault.status().available === true, "vault initial status");
  expectRemote(() => vault.setSecret("../evil", "x"), "VAULT_ERROR", "vault rejects unsafe secret name");
  expectRemote(() => vault.setSecret("device:dev-abc", ""), "VAULT_ERROR", "vault rejects empty secret");
  vault.setSecret("device:dev-0123456789abcdef", "rt_deadbeef");
  ok(modeOf(vaultPath) === 0o600, "secrets.json mode 0600");
  ok(modeOf(path.dirname(vaultPath)) === 0o700, "remote dir mode 0700");
  ok(noTempArtifacts(path.dirname(vaultPath)), "vault leaves no tmp artifacts");
  const vaultRaw = readFileSync(vaultPath, "utf8");
  ok(!vaultRaw.includes("rt_deadbeef") && !vaultRaw.includes("deadbeef"), "secrets.json has no plaintext token");
  const vaultJson = JSON.parse(vaultRaw);
  ok(vaultJson.version === 1 && typeof vaultJson.entries["device:dev-0123456789abcdef"].ciphertext === "string", "vault file versioned ciphertext entries");
  ok(Buffer.from(vaultJson.entries["device:dev-0123456789abcdef"].ciphertext, "base64").toString("utf8").startsWith("mockenc:"), "ciphertext written by injected box");
  ok(vault.getSecret("device:dev-0123456789abcdef") === "rt_deadbeef", "vault decrypts secret");
  ok(vault.listSecretNames().length === 1 && vault.hasSecret("device:dev-0123456789abcdef"), "vault lists names without values");
  ok(vault.getSecret("missing") === null, "missing secret returns null");
  ok(vault.deleteSecret("device:dev-0123456789abcdef") === true, "vault deletes secret");
  ok(vault.deleteSecret("device:dev-0123456789abcdef") === false, "delete missing secret false");
  ok(!readFileSync(vaultPath, "utf8").includes("rt_deadbeef"), "deleted secret gone from disk");

  const unavailableBox = makeMockBox({ available: false });
  const vaultUnavailable = new vaultMod.RemoteVault({ baseAgentDir: makeBase("vault-unavailable"), box: unavailableBox });
  ok(vaultUnavailable.available() === false, "unavailable box reports unavailable");
  expectRemote(() => vaultUnavailable.setSecret("device:dev-aaaaaaaaaaaaaaaa", "rt_plain"), "VAULT_UNAVAILABLE", "unavailable vault set fails closed");
  ok(!existsSync(vaultUnavailable.path), "fail-closed set writes no file");
  const corruptVaultBase = makeBase("vault-corrupt");
  mkdirSync(path.join(tmp, "vault-corrupt", "pi-nook", "remote"), { recursive: true });
  writeFileSync(path.join(tmp, "vault-corrupt", "pi-nook", "remote", "secrets.json"), "{not json", { mode: 0o600 });
  const corruptVault = new vaultMod.RemoteVault({ baseAgentDir: corruptVaultBase, box: makeMockBox() });
  ok(corruptVault.status().entries === 0 && corruptVault.getSecret("x") === null, "corrupt vault ignored");

  // safeStorage adapter isolation + fail closed.
  let ssAvailable = false;
  const fakeSafeStorage = {
    isEncryptionAvailable: () => ssAvailable,
    encryptString: (plain) => Buffer.from(`ss:${plain}`, "utf8"),
    decryptString: (buf) => {
      const text = Buffer.from(buf).toString("utf8");
      if (!text.startsWith("ss:")) throw new Error("bad");
      return text.slice(3);
    },
  };
  const ssBox = vaultMod.createSafeStorageSecretBox(fakeSafeStorage);
  ok(ssBox.available() === false, "safeStorage box unavailable before keyring ready");
  expectRemote(() => ssBox.encrypt("x"), "VAULT_UNAVAILABLE", "safeStorage encrypt fails closed when unavailable");
  expectRemote(() => ssBox.decrypt("eA=="), "VAULT_UNAVAILABLE", "safeStorage decrypt fails closed when unavailable");
  ssAvailable = true;
  ok(ssBox.available() === true, "safeStorage box available after ready");
  const ssCipher = ssBox.encrypt("rt_roundtrip");
  ok(!ssCipher.includes("rt_roundtrip") && ssBox.decrypt(ssCipher) === "rt_roundtrip", "safeStorage box roundtrip via base64");
  ssAvailable = false;
  expectRemote(() => ssBox.decrypt(ssCipher), "VAULT_UNAVAILABLE", "safeStorage unavailable at read time fails closed");

  // ------------------------------------------------------------------
  // 3. Config storage: strict save, corrupt fallback, existing roots only.
  // ------------------------------------------------------------------
  const rootA = makeDir("alpha");
  const rootAChild = makeDir("alpha", "project");
  const rootB = makeDir("beta");
  const outside = makeDir("outside");
  const realRootA = realpathSync(rootA);
  const realRootAChild = realpathSync(rootAChild);
  const realRootB = realpathSync(rootB);
  const realOutside = realpathSync(outside);
  const configBase = makeBase("config");
  const defaultLoaded = configMod.loadRemoteConfig(configBase);
  ok(defaultLoaded.enabled === false && defaultLoaded.remoteApprovals === false, "missing config falls back to disabled defaults");
  ok(configMod.normalizeExistingWorkspaceRoot(rootA) === realRootA, "existing workspace root resolved");
  ok(configMod.normalizeExistingWorkspaceRoot(path.join(rootA, "missing")) === null, "missing root rejected");
  ok(configMod.normalizeExistingWorkspaceRoot(`${rootA}/../beta`) === null, ".. root rejected");
  ok(configMod.normalizeExistingWorkspaceRoot("/") === null, "filesystem root rejected");
  const fileInside = path.join(rootA, "note.txt");
  writeFileSync(fileInside, "x");
  ok(configMod.normalizeExistingWorkspaceRoot(fileInside) === null, "file root rejected");
  expectRemote(
    () => configMod.updateRemoteConfig(configBase, { workspaceRoots: [realOutside, "relative"] }),
    "INVALID_CONFIG",
    "config update rejects relative root",
  );
  expectRemote(
    () => configMod.updateRemoteConfig(configBase, { workspaceRoots: [rootA, path.join(rootA, "missing")] }),
    "INVALID_CONFIG",
    "config update rejects nonexistent root",
  );
  expectRemote(() => configMod.updateRemoteConfig(configBase, { devices: [] }), "INVALID_CONFIG", "config update rejects devices patch");
  const updatedCfg = configMod.updateRemoteConfig(configBase, {
    enabled: true,
    remoteApprovals: false,
    workspaceRoots: [rootA, rootB, rootA],
    adapters: { telegram: { enabled: true, allowedUserIds: ["u1"] } },
  });
  ok(updatedCfg.config.enabled === true && updatedCfg.config.remoteApprovals === false, "config update flags");
  ok(same(updatedCfg.config.workspaceRoots, [realRootA, realRootB]), "config stores canonical existing roots without dupes");
  const configPath = path.join(tmp, "config", "pi-nook", "remote", "config.json");
  ok(modeOf(configPath) === 0o600 && modeOf(path.dirname(configPath)) === 0o700, "config.json 0600 in 0700 dir");
  ok(noTempArtifacts(path.dirname(configPath)), "config write leaves no tmp artifacts");
  const configRaw = readFileSync(configPath, "utf8");
  ok(!configRaw.includes("token") && !configRaw.includes("secret") && !configRaw.includes("password"), "config has no secret fields");
  const reloaded = configMod.loadRemoteConfig(configBase);
  ok(reloaded.enabled && reloaded.adapters.telegram.enabled && reloaded.workspaceRoots.length === 2, "config reloads");
  // Corrupt config ignored/fallback.
  const corruptBase = makeBase("config-corrupt");
  mkdirSync(path.join(tmp, "config-corrupt", "pi-nook", "remote"), { recursive: true });
  writeFileSync(path.join(tmp, "config-corrupt", "pi-nook", "remote", "config.json"), "{broken", { mode: 0o600 });
  ok(configMod.loadRemoteConfig(corruptBase).enabled === false, "corrupt config ignored → defaults");
  writeFileSync(path.join(tmp, "config-corrupt", "pi-nook", "remote", "config.json"), JSON.stringify({ version: 2, enabled: true }), { mode: 0o600 });
  ok(configMod.loadRemoteConfig(corruptBase).enabled === false, "wrong schema version ignored → defaults");
  // Symlink escape check.
  const symlinkBase = makeBase("symlink");
  const linkPath = path.join(rootA, "link-outside");
  try {
    symlinkSync(realOutside, linkPath);
  } catch {
    // symlink may not be permitted on some filesystems; skip that sub-check
  }
  if (existsSync(linkPath)) {
    const resolvedLink = configMod.resolveExistingDirectory(linkPath);
    ok(resolvedLink === realOutside, "symlinked workspace resolves to real target");
    ok(!configMod.isSessionWorkspaceAllowed([realRootA], linkPath), "symlink escaping root is not allowed");
  }

  // ------------------------------------------------------------------
  // 4. Structured command parsing + raw shell rejection + size limits.
  // ------------------------------------------------------------------
  const parsedPair = spec.parseRemoteCommand({ type: "pair", code: "abcd-2345", displayName: " Phone " });
  ok(parsedPair.ok && parsedPair.command.type === "pair" && parsedPair.command.code === "ABCD2345" && parsedPair.command.displayName === "Phone", "pair structured command normalized");
  ok(spec.parseRemoteCommand({ command: "sessions" }).command?.type === "list_sessions", "sessions alias");
  ok(spec.parseRemoteCommand({ type: "session", id: "s-1" }).command?.sessionId === "s-1", "session alias + id field");
  ok(spec.parseRemoteCommand({ type: "new", workspace: rootA }).errorCode === "UNKNOWN_COMMAND", "new_session alias removed (not implemented by production host)");
  ok(spec.parseRemoteCommand({ type: "new_session", workspace: rootA }).errorCode === "UNKNOWN_COMMAND", "new_session command not accepted");
  ok(spec.parseRemoteCommand({ type: "send", sessionId: "s-1", text: "hello" }).command?.text === "hello", "send alias");
  ok(spec.parseRemoteCommand({ type: "stop", sessionId: "s-1" }).command?.type === "stop_run", "stop alias");
  ok(spec.parseRemoteCommand({ type: "respond_permission", requestId: "r-1", decision: "allow_once" }).command?.decision === "allow-once", "respond permission decision normalized");
  ok(spec.parseRemoteCommand({ type: "devices" }).command?.type === "list_devices", "devices alias");
  ok(spec.parseRemoteCommand({ type: "help" }).command?.type === "help", "help command");
  ok(spec.parseRemoteCommand("status").command?.type === "status", "text status command");
  ok(spec.parseRemoteCommand("sessions").command?.type === "list_sessions", "text sessions command");
  ok(spec.parseRemoteCommand("session s-1").command?.sessionId === "s-1", "text session command");
  ok(spec.parseRemoteCommand("send s-1 hello there\nsecond line").command?.text === "hello there\nsecond line", "text send keeps multiline prompt");
  ok(spec.parseRemoteCommand(`new ${rootA}`).errorCode === "UNKNOWN_COMMAND", "text new workspace command removed");
  ok(spec.parseRemoteCommand("respond r-1 deny").command?.decision === "deny", "text respond command");
  const shellCases = ["rm -rf /", "sudo ls", "bash -c 'echo hi'", "$(cat /etc/passwd)", "status; rm -rf /", "echo hi | sh", { type: "bash", command: "rm -rf /" }, { type: "exec", argv: ["ls"] }, { type: "shell", cmd: "id" }];
  for (const shellCase of shellCases) {
    const result = spec.parseRemoteCommand(shellCase);
    ok(!result.ok && result.errorCode === "RAW_SHELL_REJECTED", `raw shell rejected: ${typeof shellCase === "string" ? shellCase : JSON.stringify(shellCase)} (got ${result.errorCode})`);
  }
  const unknown = spec.parseRemoteCommand({ type: "sudo" });
  ok(!unknown.ok && ["RAW_SHELL_REJECTED", "UNKNOWN_COMMAND"].includes(unknown.errorCode), "unknown/shell command rejected");
  ok(spec.parseRemoteCommand({ type: "teleport" }).errorCode === "UNKNOWN_COMMAND", "unknown command");
  ok(spec.parseRemoteCommand({ type: "status", extra: true }).errorCode === "COMMAND_INVALID", "unknown field rejected");
  ok(spec.parseRemoteCommand({ type: "status", command: "help" }).errorCode === "COMMAND_INVALID", "conflicting type/command rejected");
  ok(spec.parseRemoteCommand({ type: "pair", code: "IIII0000" }).errorCode === "PAIRING_CODE_INVALID", "ambiguous pairing code rejected");
  ok(spec.parseRemoteCommand({ type: "send_prompt", sessionId: "s-1", text: "   " }).errorCode === "PROMPT_EMPTY", "empty prompt rejected");
  ok(spec.parseRemoteCommand({ type: "send_prompt", sessionId: "s-1", text: "x".repeat(spec.MAX_PROMPT_CHARS + 1) }).errorCode === "PROMPT_TOO_LARGE", "too large prompt rejected");
  ok(spec.parseRemoteCommand({ type: "new_session", workspace: "../relative" }).errorCode === "UNKNOWN_COMMAND", "removed new_session rejected before workspace validation");
  ok(spec.parseRemoteCommand(null).errorCode === "COMMAND_INVALID", "non-object/non-string rejected");
  ok(spec.parseRemoteCommand({ type: "respond_permission", requestId: "r", decision: "always" }).errorCode === "COMMAND_INVALID", "bad permission decision rejected");

  // Redaction helpers.
  const sampleToken = `rt_${"ab".repeat(32)}`;
  const sampleCode = "ABCD2345";
  const redacted = spec.redactSecretString(`Authorization: Bearer abc.def token=xyz ${sampleToken} sk-1234567890abcdef code=${sampleCode}`);
  ok(!redacted.includes(sampleToken) && !redacted.includes("xyz") && !redacted.includes("sk-1234567890abcdef") && !redacted.includes(sampleCode), "redactSecretString removes tokens/codes");
  ok(!spec.redactSecretString("pair ABCD-EFGH").includes("ABCD-EFGH"), "formatted pairing code redacted");
  const meta = spec.sanitizeAuditMeta({
    sessionId: "s-1",
    text: "secret prompt body",
    prompt: "secret prompt body",
    textChars: 5,
    deviceToken: sampleToken,
    pairingCode: sampleCode,
    nested: { password: "hunter2", apiKey: "sk-xyz", safe: "ok", token: "t" },
    errorCode: "PAIRING_CODE_INVALID",
  });
  ok(meta.sessionId === "s-1" && meta.textChars === 5 && meta.errorCode === "PAIRING_CODE_INVALID", "audit meta keeps safe fields");
  const metaText = JSON.stringify(meta);
  for (const bad of ["secret prompt body", sampleToken, sampleCode, "hunter2", "sk-xyz", '"t"']) {
    ok(!metaText.includes(bad), `audit meta redacts ${bad}`);
  }
  ok(meta.text === "[redacted]" && meta.prompt === "[redacted]" && meta.nested.password === "[redacted]", "sensitive keys redacted");

  // ------------------------------------------------------------------
  // 5. Pairing service: TTL, single-use, attempts, rate limit, revoke.
  // ------------------------------------------------------------------
  let clock = 1700000000000;
  const pairingBase = makeBase("pairing");
  const pBox = makeMockBox();
  const pVault = new vaultMod.RemoteVault({ baseAgentDir: pairingBase, box: pBox, now: () => clock });
  let devices = [];
  const pairing = new pairingMod.RemotePairingService({
    vault: pVault,
    listDevices: () => devices,
    saveDevices: (next) => {
      devices = next;
    },
    now: () => clock,
    maxAttempts: 3,
    maxFailures: 3,
    maxActiveCodes: 2,
    maxCodesPerWindow: 6,
    rateWindowMs: 60_000,
  });
  const codeInfo = pairing.createPairingCode({ platform: "telegram" });
  ok(codeInfo.code.length === 8 && /^[A-HJ-NP-Z2-9]{8}$/.test(codeInfo.code), "pairing code format: " + codeInfo.code);
  ok(codeInfo.expiresAt === clock + spec.DEFAULT_PAIRING_TTL_MS && codeInfo.ttlMs === spec.DEFAULT_PAIRING_TTL_MS, "pairing TTL default 10 min");
  ok(pairing.pendingCount() === 1, "pending code counted");
  const pairingRemoteDir = path.join(tmp, "pairing", "pi-nook", "remote");
  const codesOnDisk = existsSync(pairingRemoteDir) ? readdirSync(pairingRemoteDir) : [];
  ok(!codesOnDisk.some((name) => name.includes("pairing") || name.includes("code")), "pairing codes are not persisted in plaintext files");
  // Wrong code → structured error.
  expectRemote(() => pairing.redeemPairingCode({ code: "ZZZZ9999", platform: "telegram", remoteUserId: "u1", chatId: "c1" }), "PAIRING_CODE_INVALID", "wrong pairing code");
  // Wrong platform → invalid (platform-bound hash).
  expectRemote(() => pairing.redeemPairingCode({ code: codeInfo.code, platform: "matrix", remoteUserId: "u1", chatId: "c1" }), "PAIRING_CODE_INVALID", "code bound to platform");
  // Redeem success.
  const redeemed = pairing.redeemPairingCode({ code: codeInfo.code, platform: "telegram", remoteUserId: "u1", chatId: "c1", displayName: "Alice phone" });
  ok(redeemed.device.id.startsWith("dev-") && redeemed.device.platform === "telegram" && redeemed.device.remoteUserId === "u1" && redeemed.device.chatId === "c1" && redeemed.device.displayName === "Alice phone", "device record created");
  ok(redeemed.device.revokedAt === undefined && redeemed.device.lastSeenAt === undefined, "new device active/unseen");
  ok(spec.isValidDeviceToken(redeemed.deviceToken) && redeemed.deviceToken.startsWith("rt_"), "device token format");
  ok(devices.length === 1 && devices[0].id === redeemed.device.id, "device persisted via callback");
  ok(!JSON.stringify(devices).includes(redeemed.deviceToken), "device metadata has no token");
  const secretsText = readFileSync(pVault.path, "utf8");
  ok(!secretsText.includes(redeemed.deviceToken) && !secretsText.includes(redeemed.deviceToken.slice(3)), "device token encrypted in vault (no plaintext)");
  ok(pairing.pendingCount() === 0, "used code not counted pending");
  // Single use.
  expectRemote(() => pairing.redeemPairingCode({ code: codeInfo.code, platform: "telegram", remoteUserId: "u1", chatId: "c1" }), "PAIRING_CODE_USED", "used pairing code rejected");
  // Duplicate active identity rejected with a fresh code.
  const dupCode = pairing.createPairingCode({ platform: "telegram" });
  expectRemote(() => pairing.redeemPairingCode({ code: dupCode.code, platform: "telegram", remoteUserId: "u1", chatId: "c1" }), "DEVICE_ALREADY_PAIRED", "duplicate active device rejected");
  // Device auth.
  const authDevice = pairing.authenticateDevice({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken: redeemed.deviceToken });
  ok(authDevice.id === redeemed.device.id && authDevice.lastSeenAt === clock, "device auth succeeds + lastSeenAt updated");
  expectRemote(() => pairing.authenticateDevice({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken: `rt_${"ff".repeat(32)}` }), "UNAUTHORIZED", "wrong device token");
  expectRemote(() => pairing.authenticateDevice({ platform: "telegram", remoteUserId: "u1", chatId: "c1" }), "UNAUTHORIZED", "missing device token");
  expectRemote(() => pairing.authenticateDevice({ platform: "telegram", remoteUserId: "u2", chatId: "c1", deviceToken: redeemed.deviceToken }), "PAIRING_REQUIRED", "unknown sender requires pairing");
  expectRemote(() => pairing.authenticateDevice({ platform: "telegram", remoteUserId: "u1", chatId: "c2", deviceToken: redeemed.deviceToken }), "PAIRING_REQUIRED", "different chat requires pairing");
  // TTL expiry with injected clock.
  const expCode = pairing.createPairingCode({ platform: "matrix", ttlMs: 5_000 });
  ok(expCode.expiresAt === clock + 5_000, "custom pairing ttl");
  clock += 5_001;
  expectRemote(() => pairing.redeemPairingCode({ code: expCode.code, platform: "matrix", remoteUserId: "m1", chatId: "mc" }), "PAIRING_CODE_EXPIRED", "expired pairing code rejected");
  clock += 20_000;
  // Max attempts: 3 failed workspace redeems invalidate code.
  const attCode = pairing.createPairingCode({ platform: "matrix", ttlMs: 600_000 });
  expectRemote(() => pairing.redeemPairingCode({ code: attCode.code, platform: "matrix", remoteUserId: "m2", chatId: "mc2", workspaceRoot: path.join(tmp, "missing-root") }), "WORKSPACE_INVALID", "invalid workspace attempt 1");
  expectRemote(() => pairing.redeemPairingCode({ code: attCode.code, platform: "matrix", remoteUserId: "m2", chatId: "mc2", workspaceRoot: path.join(tmp, "missing-root") }), "WORKSPACE_INVALID", "invalid workspace attempt 2");
  expectRemote(() => pairing.redeemPairingCode({ code: attCode.code, platform: "matrix", remoteUserId: "m2", chatId: "mc2", workspaceRoot: path.join(tmp, "missing-root") }), "PAIRING_TOO_MANY_ATTEMPTS", "third attempt invalidates code");
  clock += 61_000;
  expectRemote(() => pairing.redeemPairingCode({ code: attCode.code, platform: "matrix", remoteUserId: "m2", chatId: "mc2" }), "PAIRING_CODE_INVALID", "invalidated code is gone");
  // Rate limiting failures per identity.
  clock += 120_000;
  for (let i = 0; i < 3; i += 1) {
    expectRemote(() => pairing.redeemPairingCode({ code: "ZZZZ9999", platform: "matrix", remoteUserId: "spam", chatId: "spamchat" }), "PAIRING_CODE_INVALID", `spam attempt ${i + 1}`);
  }
  expectRemote(() => pairing.redeemPairingCode({ code: "ZZZZ9999", platform: "matrix", remoteUserId: "spam", chatId: "spamchat" }), "PAIRING_RATE_LIMITED", "pairing failure rate limit");
  // Revocation invalidates token and allows re-pair.
  const revoked = pairing.revokeDevice(redeemed.device.id);
  ok(revoked.revokedAt === clock, "revocation timestamp set");
  expectRemote(() => pairing.authenticateDevice({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken: redeemed.deviceToken }), "DEVICE_REVOKED", "revoked device rejected");
  expectRemote(() => pairing.revokeDevice("dev-0000000000000000"), "DEVICE_NOT_FOUND", "revoke unknown device");
  ok(!pVault.hasSecret(spec.secretNameForDevice(redeemed.device.id)), "revocation deletes vault secret");
  const reCode = pairing.createPairingCode({ platform: "telegram" });
  const reRedeemed = pairing.redeemPairingCode({ code: reCode.code, platform: "telegram", remoteUserId: "u1", chatId: "c1", workspaceRoot: rootA });
  ok(reRedeemed.device.id !== redeemed.device.id && reRedeemed.device.workspaceRoot === realRootA, "re-pair after revoke works with workspaceRoot");
  ok(pairing.listDevices().length === 2, "revoked + new device listed");
  // Active identity lookup/auth must prefer the re-paired device over the revoked record.
  const reAuth = pairing.authenticateDevice({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken: reRedeemed.deviceToken });
  ok(reAuth.id === reRedeemed.device.id, "re-paired device authenticates with the new token");
  ok(pairing.findDeviceByIdentity("telegram", "u1", "c1")?.id === reRedeemed.device.id, "identity lookup prefers the active device after revoke");
  expectRemote(() => pairing.authenticateDevice({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken: redeemed.deviceToken }), "UNAUTHORIZED", "old revoked token rejected after re-pair");
  // Vault unavailable fails closed during redeem.
  const uvBase = makeBase("pairing-unavailable");
  const uvBox = makeMockBox({ available: false });
  const uvVault = new vaultMod.RemoteVault({ baseAgentDir: uvBase, box: uvBox });
  const uvCodes = [];
  let uvDevices = [];
  const uvPairing = new pairingMod.RemotePairingService({ vault: uvVault, listDevices: () => uvDevices, saveDevices: (next) => { uvDevices = next; } });
  const uvCode = uvPairing.createPairingCode({ platform: "wecom" });
  expectRemote(() => uvPairing.redeemPairingCode({ code: uvCode.code, platform: "wecom", remoteUserId: "w1", chatId: "wc1" }), "VAULT_UNAVAILABLE", "vault unavailable blocks pairing");
  ok(uvDevices.length === 0, "no device created when vault unavailable");
  // max devices limit.
  let oneDevice = [{ id: "dev-1111111111111111", platform: "telegram", remoteUserId: "x", chatId: "y", displayName: "x", createdAt: 1 }];
  const oneVault = new vaultMod.RemoteVault({ baseAgentDir: makeBase("pairing-limit"), box: makeMockBox() });
  const limitPairing = new pairingMod.RemotePairingService({ vault: oneVault, listDevices: () => oneDevice, saveDevices: (next) => { oneDevice = next; }, maxDevices: 1 });
  const limitCode = limitPairing.createPairingCode({ platform: "telegram" });
  expectRemote(() => limitPairing.redeemPairingCode({ code: limitCode.code, platform: "telegram", remoteUserId: "z", chatId: "w" }), "DEVICE_LIMIT_REACHED", "device limit enforced");

  // ------------------------------------------------------------------
  // 6. Audit: append/query/redaction/rotation/corrupt lines.
  // ------------------------------------------------------------------
  const auditBase = makeBase("audit");
  let auditClock = 1710000000000;
  let auditCounter = 0;
  const auditOpts = { now: () => auditClock, randomBytes: (n) => Buffer.alloc(n, ++auditCounter), maxFileBytes: 64 * 1024 };
  const auditPath = path.join(tmp, "audit", "pi-nook", "remote", "audit.jsonl");
  expectRemote(() => auditMod.appendAudit(auditBase, { action: "Bad Action!", ok: true }), "AUDIT_ERROR", "invalid audit action rejected");
  expectRemote(() => auditMod.appendAudit(auditBase, { action: "command.status", ok: "yes" }), "AUDIT_ERROR", "non-boolean ok rejected");
  for (let i = 1; i <= 5; i += 1) {
    auditClock += 1000;
    auditMod.appendAudit(
      auditBase,
      {
        action: i % 2 === 0 ? "command.status" : "command.send_prompt",
        ok: i !== 4,
        platform: "telegram",
        deviceId: "dev-0123456789abcdef",
        errorCode: i === 4 ? "HOST_ERROR" : undefined,
        meta: { sessionId: `s-${i}`, textChars: i * 10, text: `PROMPT_BODY_SENTINEL_${i}`, token: sampleToken, code: sampleCode, password: "hunter2", nested: { secret: "deep-secret" } },
      },
      auditOpts,
    );
  }
  ok(modeOf(auditPath) === 0o600 && modeOf(path.dirname(auditPath)) === 0o700, "audit.jsonl 0600 in 0700 dir");
  const auditRaw = readFileSync(auditPath, "utf8");
  for (const needle of ["PROMPT_BODY_SENTINEL", sampleToken, sampleCode, "hunter2", "deep-secret"]) {
    ok(!auditRaw.includes(needle), `audit file never contains ${needle}`);
  }
  ok(auditRaw.trim().split("\n").length === 5, "five audit lines appended");
  const parsedLine = JSON.parse(auditRaw.trim().split("\n")[0]);
  ok(parsedLine.id.startsWith("aud-") && parsedLine.timestamp && parsedLine.action === "command.send_prompt" && parsedLine.ok === true && parsedLine.platform === "telegram" && parsedLine.deviceId === "dev-0123456789abcdef", "audit entry shape");
  ok(same(Object.keys(parsedLine.meta).sort(), ["code", "nested", "password", "sessionId", "text", "textChars", "token"]), "audit meta keys preserved after redaction");
  ok(parsedLine.meta.sessionId === "s-1" && parsedLine.meta.textChars === 10 && parsedLine.meta.text === "[redacted]" && parsedLine.meta.code === "[redacted]", "audit meta safe fields kept, secret fields redacted");
  // Corrupt lines ignored.
  writeFileSync(auditPath, `not json at all\n${readFileSync(auditPath, "utf8")}\n{"id":"bad"}\n`, { mode: 0o600 });
  const page1 = auditMod.queryAudit(auditBase, { limit: 2 }, auditOpts);
  ok(page1.entries.length === 2 && page1.entries[0].meta.sessionId === "s-5" && page1.entries[1].meta.sessionId === "s-4", "audit newest-first + corrupt lines ignored");
  ok(page1.hasMore === true && typeof page1.nextBefore === "string", "audit pagination hasMore/nextBefore");
  const page2 = auditMod.queryAudit(auditBase, { limit: 2, before: page1.nextBefore }, auditOpts);
  ok(page2.entries[0].meta.sessionId === "s-3" && page2.entries[1].meta.sessionId === "s-2", "audit before cursor pagination");
  const filtered = auditMod.queryAudit(auditBase, { action: "command.send_prompt", limit: 10 }, auditOpts);
  ok(filtered.entries.length === 3 && filtered.entries.every((entry) => entry.action === "command.send_prompt"), "audit action filter");
  ok(filtered.entries.some((entry) => entry.meta.sessionId === "s-1") && filtered.entries.some((entry) => entry.meta.sessionId === "s-3") && filtered.entries.some((entry) => entry.meta.sessionId === "s-5"), "filter returns all matching entries");
  const clamped = auditMod.queryAudit(auditBase, { limit: 9999 }, auditOpts);
  ok(clamped.entries.length === 5, "audit query limit bounded");
  const stats = auditMod.auditStats(auditBase, auditOpts);
  ok(stats.entries === 5 && stats.failures === 1 && stats.bytes > 0, "audit stats count entries/failures/bytes");
  // Rotation with tiny maxFileBytes.
  const rotBase = makeBase("audit-rot");
  const rotOpts = { now: () => auditClock, randomBytes: (n) => Buffer.alloc(n, 0x7a), maxFileBytes: 1200 };
  const rotPath = path.join(tmp, "audit-rot", "pi-nook", "remote", "audit.jsonl");
  for (let i = 0; i < 12; i += 1) {
    auditClock += 10;
    auditMod.appendAudit(rotBase, { action: "command.status", ok: true, meta: { sessionId: `rot-${i}`, note: "x".repeat(120) } }, rotOpts);
  }
  ok(existsSync(`${rotPath}.1`), "audit rotation creates audit.jsonl.1");
  ok(statSync(rotPath).size <= 1200 + 600, "rotated audit current file bounded: " + statSync(rotPath).size);
  const rotQuery = auditMod.queryAudit(rotBase, { limit: 500 }, rotOpts);
  ok(rotQuery.entries.length >= 8 && rotQuery.entries.length <= 24, "rotated audit query reads current + rotated bounded: " + rotQuery.entries.length);
  ok(rotQuery.entries[0].meta.sessionId.startsWith("rot-"), "rotated audit newest first");
  // P2-7: append must fail closed on a symlinked audit.jsonl and leave target untouched.
  const symBase = makeBase("audit-symlink");
  const symRemoteDir = path.join(tmp, "audit-symlink", "pi-nook", "remote");
  mkdirSync(symRemoteDir, { recursive: true });
  const symTarget = path.join(tmp, "audit-symlink", "target.txt");
  writeFileSync(symTarget, "UNTOUCHED\n", { mode: 0o644 });
  chmodSync(symTarget, 0o644);
  symlinkSync(symTarget, path.join(symRemoteDir, "audit.jsonl"));
  expectRemote(() => auditMod.appendAudit(symBase, { action: "command.status", ok: true }, auditOpts), "AUDIT_ERROR", "symlinked audit.jsonl append fails closed");
  ok(readFileSync(symTarget, "utf8") === "UNTOUCHED\n" && modeOf(symTarget) === 0o644, "symlinked audit target untouched (content + mode)");
  ok(lstatSync(path.join(symRemoteDir, "audit.jsonl")).isSymbolicLink(), "audit symlink remains untouched");

  // ------------------------------------------------------------------
  // 7. Manager: dispatch, unpaired restrictions, approvals, workspace, host.
  // ------------------------------------------------------------------
  const mgrBase = makeBase("manager");
  const mgrBox = makeMockBox();
  let mgrClock = 1720000000000;
  let changedCount = 0;
  const pendingPermissions = new Map();
  const hostState = {
    failSend: null,
    failCreate: null,
    sessions: [
      { id: "sess-a", title: "Allowed A", workspace: realRootA, cwd: realRootA, messageCount: 3, busy: false, updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "sess-child", title: "Allowed child", workspace: realRootAChild, cwd: realRootAChild, messageCount: 1, busy: true, updatedAt: "2026-01-02T00:00:00.000Z" },
      { id: "sess-b", title: "Allowed B", workspace: realRootB, cwd: realRootB, messageCount: 0, busy: false, updatedAt: null },
      { id: "sess-out", title: "Outside", workspace: realOutside, cwd: realOutside, messageCount: 9, busy: false, updatedAt: null },
    ],
    calls: [],
  };
  const host = {
    listSessions() {
      hostState.calls.push({ method: "listSessions" });
      return hostState.sessions.map((s) => ({ ...s }));
    },
    getSession(id) {
      hostState.calls.push({ method: "getSession", id });
      const found = hostState.sessions.find((s) => s.id === id);
      return found ? { ...found, cwd: found.workspace } : null;
    },
    createSession({ workspace }) {
      hostState.calls.push({ method: "createSession", workspace });
      if (hostState.failCreate) throw hostState.failCreate;
      const id = `sess-new-${hostState.sessions.length + 1}`;
      hostState.sessions.push({ id, title: "New remote session", workspace, cwd: workspace, messageCount: 0, busy: false, updatedAt: null });
      return { sessionId: id, workspace };
    },
    sendPrompt({ sessionId, text }) {
      hostState.calls.push({ method: "sendPrompt", sessionId, text });
      if (hostState.failSend) throw hostState.failSend;
      return { ok: true, queued: false };
    },
    stopRun({ sessionId }) {
      hostState.calls.push({ method: "stopRun", sessionId });
      return { stopped: true };
    },
    respondPermission({ requestId, decision, sessionId }) {
      hostState.calls.push({ method: "respondPermission", requestId, decision, sessionId });
      pendingPermissions.delete(requestId);
      return { ok: true };
    },
    getPermissionRequest(requestId) {
      hostState.calls.push({ method: "getPermissionRequest", requestId });
      return pendingPermissions.get(requestId) || null;
    },
  };
  const manager = new managerMod.RemoteManager({
    baseAgentDir: mgrBase,
    vaultBox: mgrBox,
    host,
    now: () => mgrClock,
    audit: { maxFileBytes: 256 * 1024 },
    onChanged: () => {
      changedCount += 1;
    },
    pairing: { maxFailures: 20, maxActiveCodes: 8, maxCodesPerWindow: 30 },
  });

  const mgrConfig = manager.getConfig();
  ok(mgrConfig.enabled === false && mgrConfig.remoteApprovals === false, "manager default config disabled");
  ok(manager.getStatus().running === false && manager.getStatus().enabled === false, "manager status default");
  // Disabled blocks pairing + dispatch.
  expectRemote(() => manager.createPairingCode({ platform: "telegram" }), "REMOTE_DISABLED", "pairing code requires remote enabled");
  const disabledDispatch = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", text: "status" });
  ok(!disabledDispatch.ok && disabledDispatch.errorCode === "REMOTE_DISABLED", "dispatch blocked when remote disabled");
  // Invalid config patch rejected + audited.
  expectRemote(() => manager.updateConfig({ workspaceRoots: [path.join(tmp, "no-such-root")] }), "INVALID_CONFIG", "manager rejects invalid root");
  // Enable remote + adapter, workspace roots.
  const upd = manager.updateConfig({ enabled: true, workspaceRoots: [rootA, rootB], adapters: { telegram: { enabled: true } } });
  ok(upd.ok && upd.config.enabled === true && upd.config.remoteApprovals === false, "manager update config");
  ok(changedCount >= 1, "manager onChanged fired");
  expectRemote(() => manager.createPairingCode({ platform: "matrix" }), "ADAPTER_DISABLED", "pairing code requires adapter enabled");
  // Unpaired sender gets pairing hint only; raw shell not executed; host untouched.
  hostState.calls.length = 0;
  const unpairedStatus = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", text: "status" });
  ok(!unpairedStatus.ok && unpairedStatus.errorCode === "PAIRING_REQUIRED" && unpairedStatus.pairingRequired === true && /pair/i.test(unpairedStatus.message || ""), "unpaired sender gets pairing hint");
  const unpairedShell = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", text: "rm -rf /" });
  ok(!unpairedShell.ok && unpairedShell.errorCode === "PAIRING_REQUIRED", "unpaired raw shell gets pairing hint only");
  const unpairedUnknown = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", command: { type: "status" } });
  ok(!unpairedUnknown.ok && unpairedUnknown.errorCode === "PAIRING_REQUIRED" && unpairedUnknown.pairingRequired, "unpaired structured command requires pairing");
  ok(hostState.calls.length === 0, "unpaired senders never reach host bridge");
  // Pair via dispatch.
  const pairInfo = manager.createPairingCode({ platform: "telegram", ttlMs: 300_000 });
  ok(pairInfo.code.length === 8 && pairInfo.ttlMs === 300_000, "manager pairing code");
  const badPair = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", text: "pair ZZZZ9999" });
  ok(!badPair.ok && badPair.errorCode === "PAIRING_CODE_INVALID" && badPair.pairingRequired, "dispatch rejects wrong pairing code");
  const paired = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", text: `pair ${pairInfo.code}`, displayName: "Remote phone" });
  ok(paired.ok && paired.command === "pair" && paired.data?.device?.id?.startsWith("dev-"), "dispatch redeems pairing code");
  ok(!JSON.stringify(paired).includes("rt_") && !JSON.stringify(paired).includes(pairInfo.code), "pair dispatch result has no token/code");
  const device = paired.data.device;
  const deviceToken = manager.getDeviceToken(device.id);
  ok(spec.isValidDeviceToken(deviceToken), "manager can resolve device token in main only");
  ok(!JSON.stringify(manager.getStatus()).includes(deviceToken) && !JSON.stringify(manager.getStatus()).includes(pairInfo.code), "status never contains token/code");
  const statusAfterPair = manager.getStatus();
  ok(statusAfterPair.devices.length === 1 && statusAfterPair.devices[0].active === true && statusAfterPair.vault.entries === 1, "status lists public device + vault entry count");
  ok(statusAfterPair.audit.entries > 0 && statusAfterPair.pairing.pending === 0, "status includes audit counts + pending pairing");
  ok(statusAfterPair.adapters.find((a) => a.id === "telegram")?.registered === false, "no platform adapter registered in step 11");
  // Paired structured commands.
  const statusCmd = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, text: "status" });
  ok(statusCmd.ok && statusCmd.command === "status" && statusCmd.data.remoteApprovals === false && statusCmd.data.device.id === device.id, "paired status command");
  const sessionList = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, text: "sessions" });
  ok(sessionList.ok && sessionList.data.sessions.length === 3, "list_sessions filters outside workspace: " + sessionList.data.sessions.length);
  ok(sessionList.data.sessions.every((s) => s.id !== "sess-out"), "outside session not listed");
  ok(!JSON.stringify(sessionList).includes("preview") && sessionList.data.sessions.some((s) => s.id === "sess-child" && s.busy === true), "session summaries safe/busy");
  const getOut = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "get_session", sessionId: "sess-out" } });
  ok(!getOut.ok && getOut.errorCode === "SESSION_NOT_ALLOWED", "get_session outside root rejected");
  const getMissing = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "get_session", sessionId: "nope" } });
  ok(!getMissing.ok && getMissing.errorCode === "SESSION_NOT_FOUND", "get_session missing session");
  // Removed new_session is not advertised or executed (production host never implemented it).
  const newOutside = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "new_session", workspace: realOutside } });
  ok(!newOutside.ok && newOutside.errorCode === "UNKNOWN_COMMAND", "new_session structured command rejected");
  const newRelative = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, text: "new ../relative" });
  ok(!newRelative.ok && newRelative.errorCode === "UNKNOWN_COMMAND", "new_session text command rejected");
  hostState.calls.length = 0;
  // send_prompt + stop_run + audit prompt body not logged.
  const promptSentinel = "SECRET_PROMPT_SENTINEL_do_not_log_me";
  hostState.calls.length = 0;
  const sent = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "send_prompt", sessionId: "sess-a", text: promptSentinel } });
  ok(sent.ok && sent.data.accepted === true && sent.data.textChars === promptSentinel.length, "send_prompt accepted via host bridge");
  ok(hostState.calls.some((c) => c.method === "sendPrompt" && c.sessionId === "sess-a" && c.text === promptSentinel), "host.sendPrompt invoked with prompt");
  const sentOut = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "send_prompt", sessionId: "sess-out", text: promptSentinel } });
  ok(!sentOut.ok && sentOut.errorCode === "SESSION_NOT_ALLOWED", "send_prompt outside root rejected");
  const sentEmpty = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "send_prompt", sessionId: "sess-a", text: "   " } });
  ok(!sentEmpty.ok && sentEmpty.errorCode === "PROMPT_EMPTY", "empty prompt rejected");
  const sentLarge = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "send_prompt", sessionId: "sess-a", text: "x".repeat(spec.MAX_PROMPT_CHARS + 1) } });
  ok(!sentLarge.ok && sentLarge.errorCode === "PROMPT_TOO_LARGE", "large prompt rejected");
  const stopped = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "stop_run", sessionId: "sess-b" } });
  ok(stopped.ok && stopped.data.stopped === true, "stop_run via host bridge");
  // Raw shell/unknown from paired device.
  const pairedShell = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, text: "rm -rf /" });
  ok(!pairedShell.ok && pairedShell.errorCode === "RAW_SHELL_REJECTED", "paired raw shell rejected");
  const pairedShellObj = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "bash", command: "id" } });
  ok(!pairedShellObj.ok && pairedShellObj.errorCode === "RAW_SHELL_REJECTED", "paired structured shell rejected");
  const pairedUnknown = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, text: "teleport" });
  ok(!pairedUnknown.ok && pairedUnknown.errorCode === "UNKNOWN_COMMAND", "paired unknown command rejected");
  // Remote approvals default OFF.
  pendingPermissions.set("perm-1", { requestId: "perm-1", sessionId: "sess-a", cwd: realRootA, toolName: "bash" });
  hostState.calls.length = 0;
  const approvalOff = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "respond_permission", requestId: "perm-1", decision: "allow-once" } });
  ok(!approvalOff.ok && approvalOff.errorCode === "REMOTE_APPROVALS_DISABLED", "remote approvals OFF by default rejects allow-once");
  ok(!hostState.calls.some((c) => c.method === "respondPermission"), "host respondPermission not called when approvals disabled");
  const approvalOffDeny = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "respond_permission", requestId: "perm-1", decision: "deny" } });
  ok(!approvalOffDeny.ok && approvalOffDeny.errorCode === "REMOTE_APPROVALS_DISABLED", "remote approvals OFF rejects deny too");
  ok(pendingPermissions.has("perm-1"), "permission request remains pending while approvals off");
  // Explicit opt-in.
  const approvalsOn = manager.updateConfig({ remoteApprovals: true });
  ok(approvalsOn.ok && approvalsOn.config.remoteApprovals === true, "remote approvals opt-in saved");
  hostState.calls.length = 0;
  const approvalOn = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "respond_permission", requestId: "perm-1", decision: "allow-once" } });
  ok(approvalOn.ok && approvalOn.data.ok === true, "explicit opt-in allows permission response");
  ok(hostState.calls.some((c) => c.method === "respondPermission" && c.requestId === "perm-1" && c.decision === "allow-once" && c.sessionId === "sess-a"), "host.respondPermission invoked after opt-in");
  pendingPermissions.set("perm-out", { requestId: "perm-out", sessionId: "sess-out", cwd: realOutside, toolName: "bash" });
  const approvalOutside = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "respond_permission", requestId: "perm-out", decision: "deny" } });
  ok(!approvalOutside.ok && approvalOutside.errorCode === "PERMISSION_NOT_ALLOWED", "permission request outside workspace rejected");
  pendingPermissions.set("perm-2", { requestId: "perm-2", sessionId: "sess-a", cwd: realRootA, toolName: "bash" });
  const approvalMissing = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "respond_permission", requestId: "perm-nope", decision: "deny" } });
  ok(!approvalMissing.ok && approvalMissing.errorCode === "PERMISSION_REQUEST_NOT_FOUND", "missing permission request rejected");
  // Host error mapping.
  hostState.failSend = new Error("Pi RPC is not available");
  const hostUnavailable = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "send_prompt", sessionId: "sess-a", text: "hi" } });
  ok(!hostUnavailable.ok && hostUnavailable.errorCode === "HOST_UNAVAILABLE", "host unavailable mapped: " + hostUnavailable.errorCode);
  hostState.failSend = new Error("feature not supported yet");
  const hostUnsupported = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "send_prompt", sessionId: "sess-a", text: "hi" } });
  ok(!hostUnsupported.ok && hostUnsupported.errorCode === "HOST_UNSUPPORTED", "host unsupported mapped: " + hostUnsupported.errorCode);
  hostState.failSend = new Error("boom with token=abc123");
  const hostError = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, command: { type: "send_prompt", sessionId: "sess-a", text: "hi" } });
  ok(!hostError.ok && hostError.errorCode === "HOST_ERROR" && !String(hostError.message).includes("abc123"), "host error mapped + message redacted");
  hostState.failSend = null;
  // Adapter allowlist.
  manager.updateConfig({ adapters: { telegram: { allowedUserIds: ["u1"], allowedChatIds: ["c1"] } } });
  const allowlisted = await manager.dispatch({ platform: "telegram", remoteUserId: "u2", chatId: "c1", text: "status" });
  ok(!allowlisted.ok && allowlisted.errorCode === "UNAUTHORIZED", "allowlist blocks non-listed user");
  manager.updateConfig({ adapters: { telegram: { allowedUserIds: [], allowedChatIds: [] } } });
  // Device workspaceRoot narrowing: re-pair another identity with workspaceRoot rootAChild.
  const narrowCode = manager.createPairingCode({ platform: "telegram" });
  const narrowedPair = await manager.dispatch({ platform: "telegram", remoteUserId: "u2", chatId: "c2", command: { type: "pair", code: narrowCode.code, workspaceRoot: rootAChild } });
  ok(narrowedPair.ok && narrowedPair.data.device.workspaceRoot === realRootAChild, "pair with narrowing workspaceRoot");
  const narrowToken = manager.getDeviceToken(narrowedPair.data.device.id);
  const narrowList = await manager.dispatch({ platform: "telegram", remoteUserId: "u2", chatId: "c2", deviceToken: narrowToken, text: "sessions" });
  ok(narrowList.ok && narrowList.data.sessions.some((s) => s.id === "sess-child") && !narrowList.data.sessions.some((s) => s.id === "sess-a" || s.id === "sess-b"), "narrowed device lists only its workspace sessions");
  // Revocation through manager invalidates access.
  const revokedPublic = manager.revokeDevice(device.id);
  ok(revokedPublic.revokedAt !== undefined && revokedPublic.active === false, "manager revoke marks device revoked");
  const afterRevoke = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, text: "status" });
  ok(!afterRevoke.ok && afterRevoke.errorCode === "DEVICE_REVOKED", "revoked device access denied");
  expectRemote(() => manager.revokeDevice("dev-ffffffffffffffff"), "DEVICE_NOT_FOUND", "revoke unknown device via manager");
  // Re-pair the same sender after revoke: new token works, old token fails.
  const rePairInfo = manager.createPairingCode({ platform: "telegram" });
  const rePairedDispatch = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", text: `pair ${rePairInfo.code}`, displayName: "Replacement phone" });
  ok(rePairedDispatch.ok && rePairedDispatch.data?.device?.id?.startsWith("dev-") && rePairedDispatch.data.device.id !== device.id, "manager re-pair after revoke creates a new device");
  const rePairedToken = manager.getDeviceToken(rePairedDispatch.data.device.id);
  ok(spec.isValidDeviceToken(rePairedToken) && rePairedToken !== deviceToken, "manager resolves the new active device token");
  const rePairedStatus = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken: rePairedToken, text: "status" });
  ok(rePairedStatus.ok, "manager dispatch succeeds with the re-paired device token");
  const oldTokenDispatch = await manager.dispatch({ platform: "telegram", remoteUserId: "u1", chatId: "c1", deviceToken, text: "status" });
  ok(!oldTokenDispatch.ok && oldTokenDispatch.errorCode === "UNAUTHORIZED", "old token fails after re-pair");
  // Help + devices commands still work for active narrowed device.
  const help = await manager.dispatch({ platform: "telegram", remoteUserId: "u2", chatId: "c2", deviceToken: narrowToken, text: "help" });
  ok(help.ok && Array.isArray(help.data.commands) && help.data.commands.some((c) => c.type === "send_prompt"), "help lists structured commands only");
  ok(!help.data.commands.some((c) => c.type === "new_session" || /new <workspace>/i.test(c.usage || "")), "help does not advertise unsupported new_session");
  const devicesCmd = await manager.dispatch({ platform: "telegram", remoteUserId: "u2", chatId: "c2", deviceToken: narrowToken, text: "devices" });
  ok(devicesCmd.ok && devicesCmd.data.devices.every((d) => d.platform === "telegram" && d.remoteUserId === "u2"), "devices command scoped to sender");
  // Adapter start/stop lifecycle + registry.
  let adapterStarted = 0;
  let adapterStopped = 0;
  let adapterContext = null;
  const adapter = {
    id: "telegram",
    label: "Telegram",
    start(ctx) {
      adapterStarted += 1;
      adapterContext = ctx;
    },
    stop() {
      adapterStopped += 1;
    },
    status() {
      return { detail: "mock adapter ready" };
    },
  };
  manager.registerAdapter(adapter);
  expectRemote(() => manager.registerAdapter({ ...adapter }), "ADAPTER_ALREADY_REGISTERED", "duplicate adapter rejected");
  ok(typeof manager.start === "function", "manager exposes start()");
  await manager.start();
  ok(adapterStarted === 1 && manager.getStatus().running === true, "manager start starts registered adapter");
  ok(manager.getStatus().adapters.find((a) => a.id === "telegram")?.state === "running", "adapter status running");
  ok(manager.getStatus().adapters.find((a) => a.id === "telegram")?.detail === "mock adapter ready", "adapter detail exposed safely");
  ok(adapterContext && adapterContext.platform === "telegram" && typeof adapterContext.dispatch === "function" && typeof adapterContext.getStatus === "function", "adapter context exposes dispatch/getStatus");
  ok(adapterContext.getDeviceToken("u1", "c1") === rePairedToken, "adapter token resolution uses the active device after revoke + re-pair");
  const adapterDispatch = await adapterContext.dispatch({ platform: "telegram", remoteUserId: "u2", chatId: "c2", deviceToken: narrowToken, text: "status" });
  ok(adapterDispatch.ok, "adapter dispatch routes through manager");
  await manager.stop();
  ok(adapterStopped === 1 && manager.getStatus().running === false, "manager stop stops adapter");
  await manager.unregisterAdapter("telegram");
  ok(manager.getStatus().adapters.find((a) => a.id === "telegram")?.registered === false, "adapter unregistered");
  const failingAdapter = {
    id: "matrix",
    label: "Matrix",
    start() {
      throw new Error("network disabled in step 11 token=abc");
    },
    stop() {},
  };
  manager.updateConfig({ adapters: { matrix: { enabled: true } } });
  await manager.waitForReconcile();
  manager.registerAdapter(failingAdapter);
  await manager.start();
  const failingStatus = manager.getStatus().adapters.find((a) => a.id === "matrix");
  ok(failingStatus.state === "error" && failingStatus.error && !failingStatus.error.includes("abc"), "adapter start failure captured/redacted");
  await manager.stop();

  // P1-1: global master switch gates adapter lifecycle and reconciles running adapters.
  const gateManager = new managerMod.RemoteManager({
    baseAgentDir: makeBase("manager-gate"),
    vaultBox: makeMockBox(),
    host,
    now: () => mgrClock,
  });
  let gateStarted = 0;
  let gateStopped = 0;
  let gateContext = null;
  const gateAdapter = {
    id: "telegram",
    label: "Telegram",
    start(ctx) {
      gateStarted += 1;
      gateContext = ctx;
    },
    stop() {
      gateStopped += 1;
    },
  };
  gateManager.updateConfig({ enabled: false, adapters: { telegram: { enabled: true } } });
  gateManager.registerAdapter(gateAdapter);
  await gateManager.start();
  ok(gateStarted === 0, "master OFF: manager.start does not start enabled adapter");
  await expectRemoteAsync(() => gateManager.startAdapter("telegram"), "REMOTE_DISABLED", "master OFF: startAdapter rejected with REMOTE_DISABLED");
  gateManager.updateConfig({ enabled: true });
  await gateManager.waitForReconcile();
  ok(gateStarted === 1 && gateManager.getStatus().adapters.find((a) => a.id === "telegram")?.state === "running", "master ON reconciles enabled adapter start");
  ok(gateContext && gateContext.getAdapterConfig().enabled === true, "adapter context enabled while master ON");
  gateManager.updateConfig({ enabled: false });
  await gateManager.waitForReconcile();
  ok(gateStopped === 1 && gateManager.getStatus().adapters.find((a) => a.id === "telegram")?.state === "stopped", "master OFF stops running adapter");
  ok(gateContext && gateContext.getAdapterConfig().enabled === false, "adapter context sees master OFF as disabled");
  gateManager.updateConfig({ enabled: true });
  await gateManager.waitForReconcile();
  ok(gateStarted === 2, "master ON starts enabled adapter again");
  gateManager.updateConfig({ adapters: { telegram: { enabled: false } } });
  await gateManager.waitForReconcile();
  ok(gateStopped === 2 && gateManager.getStatus().adapters.find((a) => a.id === "telegram")?.state === "stopped", "adapter disable stops running adapter");
  await gateManager.stop();
  // Fresh manager with global OFF + adapter enabled must never auto-start (register + start).
  const gate2 = new managerMod.RemoteManager({ baseAgentDir: makeBase("manager-gate2"), vaultBox: makeMockBox(), host, now: () => mgrClock });
  let gate2Started = 0;
  gate2.updateConfig({ enabled: false, adapters: { telegram: { enabled: true } } });
  gate2.registerAdapter({ id: "telegram", label: "Telegram", start() { gate2Started += 1; }, stop() {} });
  await gate2.start();
  ok(gate2Started === 0, "global OFF + adapter enabled never starts on manager start/register");
  await gate2.stop();

  // Global manager audit: prompt body / token / pairing codes never logged.
  const mgrAuditText = readFileSync(path.join(tmp, "manager", "pi-nook", "remote", "audit.jsonl"), "utf8");
  for (const needle of [promptSentinel, deviceToken, narrowToken, rePairedToken, pairInfo.code, narrowCode.code, rePairInfo.code, "rt_", "SECRET_PROMPT"]) {
    ok(!mgrAuditText.includes(needle), `manager audit never contains ${needle === "rt_" ? "device token prefix" : "secret/prompt sentinel"}`);
  }
  ok(mgrAuditText.includes("command.send_prompt") && mgrAuditText.includes("pairing.redeem") && mgrAuditText.includes("pairing.create") && mgrAuditText.includes("config.update") && mgrAuditText.includes("device.revoke"), "manager audits pairing/config/device/commands");
  ok(mgrAuditText.includes('"textChars"') && !mgrAuditText.includes("SECRET_PROMPT_SENTINEL_do_not_log_me"), "audit logs prompt char count only");
  ok(modeOf(path.join(tmp, "manager", "pi-nook", "remote", "audit.jsonl")) === 0o600, "manager audit 0600");
  ok(modeOf(path.join(tmp, "manager", "pi-nook", "remote", "config.json")) === 0o600, "manager config 0600");
  ok(modeOf(path.join(tmp, "manager", "pi-nook", "remote")) === 0o700, "manager remote dir 0700");
  // Query audit via manager + redaction.
  const mgrAudit = manager.queryAudit({ limit: 5 });
  ok(mgrAudit.entries.length === 5 && mgrAudit.entries.every((entry) => entry.id && entry.action && typeof entry.ok === "boolean"), "manager queryAudit newest-first");
  ok(!JSON.stringify(mgrAudit).includes(deviceToken), "manager audit query safe");
  // Rate limit test with a tiny manager.
  const rlBase = makeBase("manager-ratelimit");
  const rlManager = new managerMod.RemoteManager({
    baseAgentDir: rlBase,
    vaultBox: makeMockBox(),
    host,
    rateLimit: { windowMs: 60_000, maxRequests: 2 },
  });
  rlManager.updateConfig({ enabled: true, workspaceRoots: [rootA], adapters: { telegram: { enabled: true } } });
  const rl1 = await rlManager.dispatch({ platform: "telegram", remoteUserId: "r", chatId: "c", text: "status" });
  const rl2 = await rlManager.dispatch({ platform: "telegram", remoteUserId: "r", chatId: "c", text: "status" });
  const rl3 = await rlManager.dispatch({ platform: "telegram", remoteUserId: "r", chatId: "c", text: "status" });
  ok(!rl1.ok && rl1.errorCode === "PAIRING_REQUIRED" && !rl2.ok && !rl3.ok && rl3.errorCode === "RATE_LIMITED", "manager rate limit enforced");

  // 8. Status is JSON-safe and contains no secret values.
  const statusJson = JSON.stringify(manager.getStatus());
  for (const needle of [deviceToken, narrowToken, pairInfo.code, narrowCode.code, "rt_", promptSentinel]) {
    ok(!statusJson.includes(needle), `status never contains secret ${needle === "rt_" ? "prefix" : "value"}`);
  }
  ok(manager.getVaultStatus().available === true && manager.getVaultStatus().entries >= 1, "vault status available + entry count only");
  ok(!("entries" in manager.getVaultStatus() && typeof manager.getVaultStatus().entries === "string"), "vault status entries is count, not values");

  // Cleanup sanity.
  ok(noTempArtifacts(path.join(tmp, "manager", "pi-nook", "remote")), "manager remote dir leaves no tmp artifacts");

  console.log(`remote-core: ${checks} checks passed`);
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
