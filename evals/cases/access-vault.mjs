/**
 * access-vault — SSH & FTP write-only access vault contract:
 * encrypted storage under <configRoot>/access-vault (0700 dir / 0600 atomic
 * metadata + ciphertext files), injected secret box fail-closed
 * (VAULT_UNAVAILABLE, no plaintext fallback), write-only metadata API,
 * protocol/auth/port validation, secret rotation/replacement, metadata-only
 * updates keep ciphertext, main-only clipboard copy, corrupt/oversized
 * fallback, limits, backup integration (includeSecrets opt-in, overwrite
 * confirmation, wrong passphrase/tamper fail closed) and static wiring across
 * main/preload/types/store/UI/CSS/registry/help/i18n/docs.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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

function expectThrow(fn, code, label, re) {
  let err = null;
  try {
    fn();
  } catch (error) {
    err = error;
  }
  ok(err instanceof Error, "throws: " + label);
  ok(err && err.code === code, `${label} code ${code} (got ${err ? err.code : "none"}: ${err ? err.message : ""})`);
  if (re) ok(err && re.test(err.message), `${label} message matches ${re}: ${err ? err.message : ""}`);
  if (err) ok(!String(err.message).includes("SENTINEL"), `${label} error message contains no secret sentinel`);
}

const root = process.env.PI_NOOK_EVAL_ROOT || path.resolve(new URL("../..", import.meta.url).pathname);
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const tmp = mkdtempSync(path.join(os.tmpdir(), "access-vault-unit-"));
const configRoot = path.join(tmp, "config", "pi-nook");
const backupsDir = path.join(tmp, "backups");
const modeOf = (file) => statSync(file).mode & 0o777;
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

const SECRET_PW = "SENTINEL_PASSWORD_VALUE_9f3a7c1d";
const SECRET_PW_2 = "SENTINEL_UPDATED_PASSWORD_44b1";
const SECRET_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nSENTINEL_KEY_MATERIAL_7c2a\n-----END OPENSSH PRIVATE KEY-----";
const SECRET_KEY_2 = "-----BEGIN OPENSSH PRIVATE KEY-----\nSENTINEL_KEY_MATERIAL_ROTATED_91de\n-----END OPENSSH PRIVATE KEY-----";
const SECRET_PASS = "SENTINEL_PASSPHRASE_55ef";
const SECRET_PASS_2 = "SENTINEL_PASSPHRASE_NEW_77ab";
const BACKUP_PASSWORD = "Correct-Horse-Battery-Access-42!";

function makeMockBox(state = { available: true }) {
  return {
    backend: "mock-safeStorage",
    state,
    available() {
      return state.available === true;
    },
    encrypt(plain) {
      if (!state.available) throw Object.assign(new Error("unavailable"), { code: "VAULT_UNAVAILABLE" });
      return Buffer.from(`MOCKENC:${plain}`, "utf8").toString("base64");
    },
    decrypt(cipher) {
      if (!state.available) throw Object.assign(new Error("unavailable"), { code: "VAULT_UNAVAILABLE" });
      const decoded = Buffer.from(cipher, "base64").toString("utf8");
      if (!decoded.startsWith("MOCKENC:")) throw new Error("bad cipher");
      return decoded.slice("MOCKENC:".length);
    },
  };
}

function fakeVault(available = true, entries = [{ name: "OPENAI_API_KEY", value: "SENTINEL_VAULT_SECRET_1234", category: "api_key", env: false }]) {
  const state = { available, entries, imported: [], exportCalls: 0 };
  return {
    state,
    available() {
      return state.available;
    },
    exportSecretsForBackup() {
      state.exportCalls += 1;
      if (!state.available) throw Object.assign(new Error("Vault unavailable"), { code: "VAULT_UNAVAILABLE" });
      return { entries: state.entries };
    },
    importSecretsFromBackup(list, options = {}) {
      if (!state.available) throw Object.assign(new Error("Vault unavailable"), { code: "VAULT_UNAVAILABLE" });
      state.imported.push({ list, options });
      return { imported: list.length, skipped: 0, total: list.length };
    },
  };
}

try {
  mkdirSync(backupsDir, { recursive: true });
  await build({ entryPoints: ["electron/access-vault.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "access-vault.mjs"), platform: "node" });
  await build({ entryPoints: ["electron/backup.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "backup.mjs"), platform: "node" });
  const av = await import(pathToFileURL(path.join(tmp, "access-vault.mjs")).href);
  const backup = await import(pathToFileURL(path.join(tmp, "backup.mjs")).href);
  const {
    ACCESS_VAULT_SCHEMA_VERSION,
    ACCESS_MAX_CONNECTIONS,
    ACCESS_MAX_FILE_BYTES,
    ACCESS_MAX_PASSWORD_CHARS,
    ACCESS_MAX_PRIVATE_KEY_CHARS,
    ACCESS_MAX_PASSPHRASE_CHARS,
    ACCESS_MAX_LABEL_CHARS,
    ACCESS_MAX_HOST_CHARS,
    ACCESS_MAX_USERNAME_CHARS,
    ACCESS_MAX_NOTES_CHARS,
    ACCESS_ID_RE,
    ACCESS_PROTOCOLS,
    ACCESS_AUTH_METHODS,
    ACCESS_SECRET_FIELDS,
    ACCESS_DEFAULT_PORTS,
    AccessVaultError,
    AccessVault,
    createAccessVaultSecretBox,
    createSafeStorageAccessVaultBox,
    containsAccessSecretPattern,
    accessVaultDir,
    accessVaultMetadataPath,
    accessVaultSecretsPath,
  } = av;
  const {
    BACKUP_SECTION_IDS,
    BACKUP_NON_SECRET_SECTION_IDS,
    BackupError,
    exportBackup,
    previewBackup,
    applyBackup,
  } = backup;

  // 1. Constants + paths.
  ok(ACCESS_VAULT_SCHEMA_VERSION === 1, "schema version 1");
  ok(ACCESS_MAX_CONNECTIONS === 200, "max 200 connections");
  ok(ACCESS_MAX_FILE_BYTES === 2 * 1024 * 1024, "file cap 2 MB");
  ok(ACCESS_MAX_PASSWORD_CHARS === 4096 && ACCESS_MAX_PRIVATE_KEY_CHARS === 32 * 1024 && ACCESS_MAX_PASSPHRASE_CHARS === 4096, "secret size caps");
  ok(ACCESS_MAX_LABEL_CHARS === 80 && ACCESS_MAX_HOST_CHARS === 253 && ACCESS_MAX_USERNAME_CHARS === 128 && ACCESS_MAX_NOTES_CHARS === 240, "metadata size caps");
  ok(ACCESS_PROTOCOLS.join(",") === "ssh,sftp,ftp,ftps", "protocols ssh/sftp/ftp/ftps");
  ok(ACCESS_AUTH_METHODS.join(",") === "password,privateKey,agent", "auth methods password/privateKey/agent");
  ok(ACCESS_SECRET_FIELDS.join(",") === "password,privateKey,passphrase", "secret fields");
  ok(ACCESS_DEFAULT_PORTS.ssh === 22 && ACCESS_DEFAULT_PORTS.sftp === 22 && ACCESS_DEFAULT_PORTS.ftp === 21 && ACCESS_DEFAULT_PORTS.ftps === 21, "default ports");
  ok(ACCESS_ID_RE.test("conn-abcdef0123456789") && !ACCESS_ID_RE.test("conn-XYZ") && !ACCESS_ID_RE.test("sec_abcdef0123456789") && !ACCESS_ID_RE.test("conn-short"), "connection id regex");
  ok(containsAccessSecretPattern(SECRET_KEY) && containsAccessSecretPattern("sk-abcdefghijklmnopqrstuvwxyz123456") && !containsAccessSecretPattern("Production web server"), "secret pattern helper");
  // SEC-V-5: unified secret-pattern matrix for metadata rejection.
  for (const sample of [
    "passphrase: SENTINEL_PASS_PHRASE_918273",
    '"passphrase": "SENTINEL_PASS_PHRASE_918273"',
    "credential=SENTINEL_CREDENTIAL_918273",
    '"credential": "SENTINEL_CREDENTIAL_918273"',
    "privateKey: SENTINEL_PRIVATE_KEY_918273",
    '"privateKey": "SENTINEL_PRIVATE_KEY_918273"',
    "private_key=SENTINEL_PRIVATE_KEY_918273",
    '"vaultSecret":"SENTINEL_VAULT_SECRET_918273"',
    "token: SENTINEL_TOKEN_918273",
    '"apiKey": "SENTINEL_JSON_API_KEY_918273"',
    "ghp_SENTINEL_GITHUB_TOKEN_918273",
    "github_pat_SENTINEL_FINE_GRAINED_918273",
    "AKIAIOSFODNN7EXAMPLE",
    "xoxb-SENTINEL-SLACK-TOKEN-918273",
    "Bearer SENTINEL_BEARER_TOKEN_918273",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJTRU5USU5FTCJ9.SENTINEL_SIGNATURE_1234",
  ]) {
    ok(containsAccessSecretPattern(sample), "unified access pattern detects: " + sample);
  }
  ok(!containsAccessSecretPattern('"maxTokens": 4096') && !containsAccessSecretPattern("Production web server"), "benign access metadata is not flagged");
  expectThrow(() => accessVaultDir(""), "EINVAL", "empty config root rejected");
  expectThrow(() => accessVaultDir("/tmp/bad\0root"), "EINVAL", "NUL config root rejected");
  ok(accessVaultDir(configRoot) === path.join(configRoot, "access-vault"), "access vault dir is <configRoot>/access-vault");
  ok(accessVaultMetadataPath(configRoot) === path.join(configRoot, "access-vault", "metadata.json"), "metadata path");
  ok(accessVaultSecretsPath(configRoot) === path.join(configRoot, "access-vault", "secrets.json"), "secrets path");

  // 2. Fail-closed when unavailable (no plaintext fallback).
  const mockState = { available: false };
  const box = makeMockBox(mockState);
  let now = 1700000000000;
  const vault = new AccessVault({ configRoot, box, now: () => now });
  ok(vault.available() === false, "vault unavailable when box unavailable");
  ok(vault.status().available === false && vault.status().count === 0 && vault.status().maxConnections === 200, "status reports unavailable/empty");
  ok(vault.status().backend === "mock-safeStorage", "status exposes backend name");
  const validInput = {
    protocol: "ssh",
    label: "Prod web",
    host: "prod.example.com",
    username: "deploy",
    authMethod: "password",
    password: SECRET_PW,
    notes: "Production server",
  };
  expectThrow(() => vault.saveConnection(validInput), "VAULT_UNAVAILABLE", "save fails closed when unavailable");
  ok(!existsSync(accessVaultDir(configRoot)), "unavailable save writes no access vault directory");
  expectThrow(() => vault.copySecretToClipboard("conn-12345678", "password", { writeText() {} }), "VAULT_UNAVAILABLE", "copy fails closed when unavailable");
  expectThrow(() => vault.exportConnectionsForBackup(), "VAULT_UNAVAILABLE", "export for backup fails closed when unavailable");
  expectThrow(() => vault.importConnectionsFromBackup([], { overwrite: true }), "VAULT_UNAVAILABLE", "import fails closed when unavailable");

  // 3. Create SSH password connection: write-only metadata, encrypted-only files, 0700/0600.
  mockState.available = true;
  const meta = vault.saveConnection(validInput);
  ok(/^conn-[a-z0-9]{16}$/.test(meta.id), "generated stable id conn-<hex>: " + meta.id);
  ok(meta.protocol === "ssh" && meta.label === "Prod web" && meta.host === "prod.example.com" && meta.port === 22, "metadata fields + default ssh port");
  ok(meta.username === "deploy" && meta.authMethod === "password" && meta.notes === "Production server", "username/authMethod/notes stored");
  ok(meta.hasPassword === true && meta.hasPrivateKey === false && meta.hasPassphrase === false, "secret presence flags");
  ok(meta.createdAt === now && meta.updatedAt === now, "timestamps stored");
  ok(!("password" in meta) && !("privateKey" in meta) && !("passphrase" in meta) && !JSON.stringify(meta).includes(SECRET_PW), "returned metadata never contains secret");
  ok(existsSync(accessVaultDir(configRoot)) && existsSync(accessVaultMetadataPath(configRoot)) && existsSync(accessVaultSecretsPath(configRoot)), "access vault files created");
  ok(modeOf(accessVaultDir(configRoot)) === 0o700, "access vault dir is 0700");
  ok(modeOf(accessVaultMetadataPath(configRoot)) === 0o600 && modeOf(accessVaultSecretsPath(configRoot)) === 0o600, "access vault files are 0600");
  ok(readdirSync(accessVaultDir(configRoot)).every((name) => !name.includes(".tmp")), "atomic write leaves no temp files");
  const metaRaw = readFileSync(accessVaultMetadataPath(configRoot), "utf8");
  const secretsRaw = readFileSync(accessVaultSecretsPath(configRoot), "utf8");
  ok(!metaRaw.includes(SECRET_PW) && !secretsRaw.includes(SECRET_PW), "plaintext password never appears in vault files");
  ok(!metaRaw.toLowerCase().includes("ciphertext") && !metaRaw.includes(Buffer.from(`MOCKENC:${SECRET_PW}`).toString("base64")), "metadata file contains no ciphertext");
  const metaDisk = JSON.parse(metaRaw);
  const secretsDisk = JSON.parse(secretsRaw);
  ok(metaDisk.version === 1 && Array.isArray(metaDisk.connections) && metaDisk.connections.length === 1 && metaDisk.connections[0].id === meta.id, "metadata disk shape");
  ok(secretsDisk.version === 1 && secretsDisk.entries[meta.id] && typeof secretsDisk.entries[meta.id].password.ciphertext === "string", "secrets disk shape ciphertext map");
  ok(secretsDisk.entries[meta.id].password.ciphertext === Buffer.from(`MOCKENC:${SECRET_PW}`, "utf8").toString("base64"), "password encrypted via secret box");
  ok(!("privateKey" in secretsDisk.entries[meta.id]) && !("passphrase" in secretsDisk.entries[meta.id]), "only applicable secret fields stored");
  const listed = vault.list();
  ok(listed.length === 1 && listed[0].id === meta.id && !JSON.stringify(listed).includes(SECRET_PW), "list returns metadata only");
  ok(vault.getMetadata(meta.id)?.label === "Prod web" && vault.getMetadata("bad-id") === null, "getMetadata works and rejects invalid ids");
  ok(vault.status().count === 1 && vault.status().available === true, "status count 1");

  // 4. Protocol/auth variants: sftp private key + passphrase, ftp, ftps, ssh agent.
  now += 1000;
  const sftp = vault.saveConnection({
    protocol: "sftp",
    label: "Backup SFTP",
    host: "sftp.example.com",
    port: 2222,
    username: "backup",
    authMethod: "privateKey",
    privateKey: SECRET_KEY,
    passphrase: SECRET_PASS,
  });
  ok(sftp.port === 2222 && sftp.hasPrivateKey === true && sftp.hasPassphrase === true && sftp.hasPassword === false, "sftp privateKey + passphrase flags");
  const sftpCipher = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[sftp.id];
  ok(Object.keys(sftpCipher).sort().join(",") === "passphrase,privateKey", "sftp stores privateKey + passphrase ciphertext only");
  ok(!readFileSync(accessVaultSecretsPath(configRoot), "utf8").includes("SENTINEL_KEY_MATERIAL") && !readFileSync(accessVaultSecretsPath(configRoot), "utf8").includes(SECRET_PASS), "private key/passphrase never plaintext on disk");
  const ftp = vault.saveConnection({ protocol: "ftp", label: "Legacy FTP", host: "ftp.example.com", username: "ftpuser", password: SECRET_PW_2 });
  ok(ftp.port === 21 && ftp.authMethod === "password" && ftp.hasPassword === true, "ftp defaults to port 21/password auth");
  const ftps = vault.saveConnection({ protocol: "ftps", label: "Secure FTP", host: "ftps.example.com", username: "ftpuser", authMethod: "password", password: SECRET_PW });
  ok(ftps.port === 21 && ftps.protocol === "ftps", "ftps defaults to port 21");
  const agent = vault.saveConnection({ protocol: "ssh", label: "Agent host", host: "agent.example.com", username: "ops", authMethod: "agent" });
  ok(agent.port === 22 && agent.hasPassword === false && agent.hasPrivateKey === false && agent.hasPassphrase === false, "ssh agent stores no secret flags");
  ok(!(agent.id in JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries), "ssh agent has no secrets entry");
  ok(vault.list().length === 5 && new Set(vault.list().map((item) => item.id)).size === 5, "ids unique across connections");

  // 5. Validation / limits / secret-free errors / unknown keys.
  const beforeCount = vault.list().length;
  expectThrow(() => vault.saveConnection({ ...validInput, protocol: "telnet" }), "EINVAL", "invalid protocol rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, protocol: "SSH" }), "EINVAL", "uppercase protocol rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, protocol: undefined }), "EINVAL", "create requires protocol");
  expectThrow(() => vault.saveConnection({ ...validInput, label: "" }), "EINVAL", "empty label rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, label: "x".repeat(81) }), "EINVAL", "overlong label rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, label: "bad\nlabel" }), "EINVAL", "control chars in label rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, label: "sk-abcdefghijklmnopqrstuvwxyz123456" }), "ESECRET", "secret-looking label rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, host: "" }), "EINVAL", "empty host rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, host: "bad host" }), "EINVAL", "host with whitespace rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, host: "user@host" }), "EINVAL", "host with @ rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, host: "host/path" }), "EINVAL", "host with slash rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, host: "https://host" }), "EINVAL", "host with scheme rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, host: "x".repeat(254) }), "EINVAL", "overlong host rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, host: "sk-abcdefghijklmnopqrstuvwxyz123456" }), "ESECRET", "secret-looking host rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, port: 0 }), "EINVAL", "port 0 rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, port: 65536 }), "EINVAL", "port 65536 rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, port: "22" }), "EINVAL", "string port rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, port: 22.5 }), "EINVAL", "fractional port rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, username: "" }), "EINVAL", "empty username rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, username: "bad user" }), "EINVAL", "username with whitespace rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, username: "x".repeat(129) }), "EINVAL", "overlong username rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, username: "sk-abcdefghijklmnopqrstuvwxyz123456" }), "ESECRET", "secret-looking username rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, notes: "x".repeat(241) }), "EINVAL", "overlong notes rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, notes: "password: SENTINEL_PASSWORD_VALUE" }), "ESECRET", "secret-looking notes rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, authMethod: "token" }), "EINVAL", "invalid auth method rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, protocol: "ftp", authMethod: "privateKey" }), "EINVAL", "ftp rejects privateKey auth");
  expectThrow(() => vault.saveConnection({ ...validInput, protocol: "ftps", authMethod: "agent" }), "EINVAL", "ftps rejects agent auth");
  expectThrow(() => vault.saveConnection({ ...validInput, password: "" }), "EINVAL", "create requires password for password auth");
  expectThrow(() => vault.saveConnection({ ...validInput, password: undefined }), "EINVAL", "create requires password field");
  expectThrow(() => vault.saveConnection({ ...validInput, password: "x".repeat(ACCESS_MAX_PASSWORD_CHARS + 1) }), "EINVAL", "overlong password rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, password: "abc\0def" }), "EINVAL", "NUL password rejected");
  expectThrow(() => vault.saveConnection({ protocol: "ssh", label: "Key host", host: "key.example.com", username: "ops", authMethod: "privateKey" }), "EINVAL", "privateKey auth requires key");
  expectThrow(() => vault.saveConnection({ protocol: "ssh", label: "Key host", host: "key.example.com", username: "ops", authMethod: "privateKey", privateKey: "x".repeat(ACCESS_MAX_PRIVATE_KEY_CHARS + 1) }), "EINVAL", "overlong private key rejected");
  expectThrow(() => vault.saveConnection({ protocol: "ssh", label: "Key host", host: "key.example.com", username: "ops", authMethod: "privateKey", privateKey: "abc\0def" }), "EINVAL", "NUL private key rejected");
  expectThrow(() => vault.saveConnection({ protocol: "ssh", label: "Key host", host: "key.example.com", username: "ops", authMethod: "privateKey", privateKey: "key", passphrase: "x".repeat(ACCESS_MAX_PASSPHRASE_CHARS + 1) }), "EINVAL", "overlong passphrase rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, extra: "nope" }), "EINVAL", "unknown field rejected");
  expectThrow(() => vault.saveConnection({ id: "conn-0000000000000000", password: SECRET_PW }), "ENOENT", "update unknown id rejected");
  expectThrow(() => vault.saveConnection({ ...validInput, id: "bad-id" }), "EINVAL", "invalid id rejected");
  expectThrow(() => vault.deleteConnection("bad-id"), "EINVAL", "delete invalid id rejected");
  expectThrow(() => vault.copySecretToClipboard("bad-id", "password", { writeText() {} }), "EINVAL", "copy invalid id rejected");
  ok(vault.list().length === beforeCount, "failed validations do not add or remove connections");

  // 6. Update: metadata-only keeps ciphertext; new secret replaces; empty string keeps; auth switch prunes.
  now += 1000;
  const beforeUpdateCipher = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[meta.id].password.ciphertext;
  const kept = vault.saveConnection({ id: meta.id, protocol: "ssh", label: "Prod web", host: "prod2.example.com", port: 2200, username: "deploy", authMethod: "password", password: "", notes: "Updated note" });
  ok(kept.id === meta.id && kept.host === "prod2.example.com" && kept.port === 2200 && kept.notes === "Updated note", "metadata update works");
  ok(kept.hasPassword === true && kept.createdAt === meta.createdAt && kept.updatedAt === now, "metadata update preserves createdAt + secret flag");
  let afterUpdateCipher = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[meta.id].password.ciphertext;
  ok(afterUpdateCipher === beforeUpdateCipher, "blank/empty password preserves existing ciphertext");
  ok(!JSON.stringify(kept).includes(SECRET_PW), "update result never contains secret");
  now += 1000;
  const rotated = vault.saveConnection({ id: meta.id, password: SECRET_PW_2 });
  ok(rotated.id === meta.id && rotated.label === "Prod web" && rotated.updatedAt === now, "partial update keeps existing metadata (label)");
  afterUpdateCipher = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[meta.id].password.ciphertext;
  ok(afterUpdateCipher !== beforeUpdateCipher && !afterUpdateCipher.includes(SECRET_PW_2), "password rotation re-encrypts ciphertext");
  ok(box.decrypt(afterUpdateCipher) === SECRET_PW_2, "rotated ciphertext decrypts to new password via box");
  ok(!readFileSync(accessVaultSecretsPath(configRoot), "utf8").includes(SECRET_PW_2), "rotated password never plaintext");
  // Switching password -> privateKey requires key and prunes password.
  expectThrow(() => vault.saveConnection({ id: meta.id, authMethod: "privateKey" }), "EINVAL", "switching to privateKey requires key");
  const switchedKey = vault.saveConnection({ id: meta.id, authMethod: "privateKey", privateKey: SECRET_KEY_2, passphrase: SECRET_PASS });
  ok(switchedKey.hasPassword === false && switchedKey.hasPrivateKey === true && switchedKey.hasPassphrase === true, "switch to privateKey prunes password/adds key+passphrase");
  let entry = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[meta.id];
  ok(Object.keys(entry).sort().join(",") === "passphrase,privateKey" && !("password" in entry), "old password ciphertext removed on auth switch");
  const keyCipherBefore = entry.privateKey.ciphertext;
  // Metadata edit with key auth keeps key + passphrase when both blank.
  const editedKey = vault.saveConnection({ id: meta.id, notes: "Key host note" });
  entry = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[meta.id];
  ok(editedKey.hasPrivateKey === true && editedKey.hasPassphrase === true && entry.privateKey.ciphertext === keyCipherBefore && entry.passphrase, "metadata edit keeps key + passphrase");
  // Replacing the private key with blank passphrase clears the stored passphrase.
  const replacedKey = vault.saveConnection({ id: meta.id, privateKey: SECRET_KEY });
  entry = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[meta.id];
  ok(replacedKey.hasPrivateKey === true && replacedKey.hasPassphrase === false && !("passphrase" in entry), "replacing key with blank passphrase clears stored passphrase");
  ok(box.decrypt(entry.privateKey.ciphertext) === SECRET_KEY, "replaced private key decrypts to new key");
  // Replace passphrase explicitly.
  const withPass = vault.saveConnection({ id: meta.id, passphrase: SECRET_PASS_2 });
  entry = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[meta.id];
  ok(withPass.hasPassphrase === true && box.decrypt(entry.passphrase.ciphertext) === SECRET_PASS_2, "passphrase rotation replaces stored passphrase");
  // Switch privateKey -> agent removes all secrets.
  const toAgent = vault.saveConnection({ id: meta.id, authMethod: "agent" });
  entry = JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries[meta.id];
  ok(toAgent.hasPassword === false && toAgent.hasPrivateKey === false && toAgent.hasPassphrase === false && entry === undefined, "switch to agent prunes all secrets");
  // Switch agent -> password requires password; notes null clears.
  expectThrow(() => vault.saveConnection({ id: meta.id, authMethod: "password" }), "EINVAL", "switching agent->password requires password");
  const backToPassword = vault.saveConnection({ id: meta.id, protocol: "ftp", authMethod: "password", username: "ftpdeploy", password: SECRET_PW, port: 2121, notes: "FTP now" });
  ok(backToPassword.protocol === "ftp" && backToPassword.port === 2121 && backToPassword.hasPassword === true && backToPassword.notes === "FTP now", "protocol switch validates + stores password");
  const clearedNotes = vault.saveConnection({ id: meta.id, notes: null });
  ok(!("notes" in clearedNotes), "notes null clears notes");
  // Protocol change without port uses new protocol default.
  const ftpDefault = vault.saveConnection({ id: meta.id, protocol: "ssh", port: undefined, authMethod: "password", password: SECRET_PW, username: "deploy" });
  ok(ftpDefault.protocol === "ssh" && ftpDefault.port === 22, "protocol switch without port uses new default port");
  now += 1000;

  // 7. Copy: main-only clipboard write; returns only ok; supports password/privateKey/passphrase.
  const copied = [];
  const copyResult = vault.copySecretToClipboard(meta.id, "password", { writeText: (text) => copied.push(text) });
  ok(copyResult.ok === true && Object.keys(copyResult).join(",") === "ok", "copy result is only {ok:true}");
  ok(copied[0] === SECRET_PW && !JSON.stringify(copyResult).includes(SECRET_PW), "copy writes decrypted password to injected clipboard, not result");
  const autoCopy = [];
  vault.copySecret(meta.id, { writeText: (text) => autoCopy.push(text) });
  ok(autoCopy[0] === SECRET_PW, "copySecret alias supports auto field/clipboard signature");
  vault.saveConnection({ id: sftp.id, host: "sftp2.example.com" });
  const copiedKey = [];
  const copiedPass = [];
  vault.copySecretToClipboard(sftp.id, "privateKey", { writeText: (text) => copiedKey.push(text) });
  vault.copySecretToClipboard(sftp.id, "passphrase", { writeText: (text) => copiedPass.push(text) });
  ok(copiedKey[0] === SECRET_KEY && copiedPass[0] === SECRET_PASS, "copy supports privateKey and passphrase fields");
  expectThrow(() => vault.copySecretToClipboard(meta.id, "passphrase", { writeText() {} }), "ENOENT", "copy missing secret field rejected");
  expectThrow(() => vault.copySecretToClipboard("conn-0000000000000000", "password", { writeText() {} }), "ENOENT", "copy unknown connection rejected");
  expectThrow(() => vault.copySecretToClipboard(meta.id, "password", {}), "VAULT_ERROR", "copy without clipboard rejected");
  expectThrow(() => vault.copySecretToClipboard(meta.id, "bogus", { writeText() {} }), "EINVAL", "copy invalid secret field rejected");
  expectThrow(() => vault.copySecretToClipboard(agent.id, "password", { writeText() {} }), "ENOENT", "copy agent connection (no secret) rejected");

  // 8. Delete + corrupt/oversized fallback.
  const del = vault.deleteConnection(agent.id);
  ok(del.deleted === true && del.id === agent.id, "delete removes connection");
  ok(!vault.list().some((item) => item.id === agent.id), "deleted connection absent from list");
  ok(!(agent.id in JSON.parse(readFileSync(accessVaultSecretsPath(configRoot), "utf8")).entries), "deleted connection secrets absent");
  ok(vault.deleteConnection(agent.id).deleted === false, "deleting missing connection returns false");
  const corruptRoot = path.join(tmp, "corrupt", "pi-nook");
  const corruptVault = new AccessVault({ configRoot: corruptRoot, box, now: () => now });
  const c1 = corruptVault.saveConnection(validInput);
  writeFileSync(accessVaultMetadataPath(corruptRoot), "{corrupt", "utf8");
  chmodSync(accessVaultMetadataPath(corruptRoot), 0o600);
  ok(Array.isArray(corruptVault.list()) && corruptVault.list().length === 0, "corrupt metadata falls back safely to empty list");
  writeFileSync(accessVaultMetadataPath(corruptRoot), "x".repeat(ACCESS_MAX_FILE_BYTES + 10), "utf8");
  ok(corruptVault.list().length === 0, "oversized metadata ignored safely");
  writeFileSync(accessVaultMetadataPath(corruptRoot), JSON.stringify({ version: 1, connections: [JSON.parse(readFileSync(accessVaultMetadataPath(configRoot), "utf8")).connections.find((c) => c.id === meta.id)] }), { mode: 0o600 });
  chmodSync(accessVaultMetadataPath(corruptRoot), 0o600);
  writeFileSync(accessVaultSecretsPath(corruptRoot), "{corrupt", "utf8");
  chmodSync(accessVaultSecretsPath(corruptRoot), 0o600);
  const afterCorruptSecrets = corruptVault.list();
  ok(afterCorruptSecrets.length === 1 && afterCorruptSecrets[0].hasPassword === false, "corrupt secrets leaves metadata with false flags");
  expectThrow(() => corruptVault.copySecretToClipboard(c1.id, "password", { writeText() {} }), "ENOENT", "copy with corrupt secrets fails closed");
  writeFileSync(accessVaultSecretsPath(corruptRoot), "y".repeat(ACCESS_MAX_FILE_BYTES + 10), "utf8");
  ok(corruptVault.list().length === 1 && corruptVault.list()[0].hasPassword === false, "oversized secrets ignored safely");

  // 9. Limit: 200 connections max.
  const fillRoot = path.join(tmp, "fill", "pi-nook");
  const fillVault = new AccessVault({ configRoot: fillRoot, box, now: () => now });
  for (let i = 0; i < 200; i += 1) {
    fillVault.saveConnection({ protocol: "ssh", label: `Host ${i}`, host: `host${i}.example.com`, username: "ops", authMethod: "agent" });
  }
  ok(fillVault.list().length === 200, "vault accepts 200 connections");
  expectThrow(() => fillVault.saveConnection({ protocol: "ssh", label: "Over", host: "over.example.com", username: "ops", authMethod: "agent" }), "EFULL", "201st connection rejected");
  expectThrow(() => fillVault.importConnectionsFromBackup(new Array(201).fill({ protocol: "ssh", label: "X", host: "x.example.com", username: "u", authMethod: "agent" }), { overwrite: true }), "EFULL", "oversized backup connection list rejected");

  // SEC-V-2: access vault write cap projection (save + import) fails closed without losing existing connections.
  const nearRoot = path.join(tmp, "near-cap", "pi-nook");
  const nearVault = new AccessVault({ configRoot: nearRoot, box, now: () => now });
  const MAX_KEY = "K".repeat(ACCESS_MAX_PRIVATE_KEY_CHARS);
  let nearAccepted = 0;
  let nearError = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      nearVault.saveConnection({
        protocol: "ssh",
        label: `Near ${i}`,
        host: `near${i}.example.com`,
        username: "ops",
        authMethod: "privateKey",
        privateKey: MAX_KEY,
      });
      nearAccepted += 1;
    } catch (error) {
      nearError = error;
      break;
    }
  }
  ok(nearError instanceof Error && (nearError.code === "ETOOLARGE" || nearError.code === "EFULL"), "access near-cap save rejects with ETOOLARGE/EFULL: " + (nearError && nearError.code));
  ok(nearAccepted >= 40 && nearAccepted <= 49, "access vault accepts connections up to just below 2 MiB cap: " + nearAccepted);
  ok(statSync(accessVaultSecretsPath(nearRoot)).size <= ACCESS_MAX_FILE_BYTES, "access secrets file stays within 2 MiB cap");
  ok(statSync(accessVaultMetadataPath(nearRoot)).size <= ACCESS_MAX_FILE_BYTES, "access metadata file stays within 2 MiB cap");
  const nearList = nearVault.list();
  ok(nearList.length === nearAccepted && nearList.every((connection) => connection.hasPrivateKey === true), "access connections survive rejected overflow write with secret flags intact");
  const nearCopy = [];
  nearVault.copySecretToClipboard(nearList[0].id, "privateKey", { writeText: (t) => nearCopy.push(t) });
  ok(nearCopy[0] === MAX_KEY, "existing near-cap connection key still decrypts/copies after rejected overflow");
  const importNearRoot = path.join(tmp, "import-near-cap", "pi-nook");
  const importNearVault = new AccessVault({ configRoot: importNearRoot, box, now: () => now });
  const keepConn = importNearVault.saveConnection({ protocol: "ssh", label: "Keep", host: "keep.example.com", username: "ops", authMethod: "password", password: SECRET_PW });
  const beforeNearImport = readFileSync(accessVaultSecretsPath(importNearRoot), "utf8");
  const tooManyConnections = Array.from({ length: 60 }, (_, i) => ({
    protocol: "ssh",
    label: `Bulk ${i}`,
    host: `bulk${i}.example.com`,
    username: "ops",
    authMethod: "privateKey",
    privateKey: MAX_KEY,
  }));
  expectThrow(() => importNearVault.importConnectionsFromBackup(tooManyConnections, { overwrite: true }), "ETOOLARGE", "access near-cap import rejected without modifying state");
  ok(readFileSync(accessVaultSecretsPath(importNearRoot), "utf8") === beforeNearImport, "rejected near-cap access import leaves secrets file untouched");
  ok(importNearVault.list().length === 1 && importNearVault.list()[0].id === keepConn.id, "existing access connections survive rejected near-cap import");

  // 10. Backup export/import integration with includeSecrets + overwrite + fail closed.
  const srcRoot = path.join(tmp, "backup-src", "pi-nook");
  const srcVault = new AccessVault({ configRoot: srcRoot, box, now: () => now });
  const srcConn1 = srcVault.saveConnection({ protocol: "ssh", label: "Backup SSH", host: "backup.example.com", port: 22, username: "deploy", authMethod: "password", password: SECRET_PW, notes: "Prod" });
  const srcConn2 = srcVault.saveConnection({ protocol: "sftp", label: "Backup SFTP", host: "sftp.example.com", port: 2202, username: "files", authMethod: "privateKey", privateKey: SECRET_KEY, passphrase: SECRET_PASS });
  srcVault.saveConnection({ protocol: "ssh", label: "Agent Backup", host: "agent.example.com", username: "ops", authMethod: "agent" });
  const vaultAdapter = fakeVault(true);
  const backupPassphrase = BACKUP_PASSWORD;
  const nowMs = Date.parse("2027-01-02T03:04:05.000Z");
  const backupNoSecrets = path.join(backupsDir, "no-secrets.nookbackup");
  let accessExportCalls = 0;
  const countingAccess = {
    available: () => srcVault.available(),
    exportConnectionsForBackup: () => {
      accessExportCalls += 1;
      return srcVault.exportConnectionsForBackup();
    },
    importConnectionsFromBackup: (entries, options) => srcVault.importConnectionsFromBackup(entries, options),
  };
  // synchronous API throws before returning
  let noSecretErr = null;
  try {
    exportBackup(
      { configRoot: srcRoot, targetPath: backupNoSecrets, passphrase: backupPassphrase, sections: ["access-vault"] },
      { now: () => nowMs, vault: vaultAdapter, accessVault: countingAccess },
    );
  } catch (error) {
    noSecretErr = error;
  }
  ok(noSecretErr instanceof BackupError && noSecretErr.code === "EINVAL", "explicit access-vault section without includeSecrets rejected");
  ok(accessExportCalls === 0 && !existsSync(backupNoSecrets), "access vault not exported without includeSecrets");
  ok(!BACKUP_NON_SECRET_SECTION_IDS.includes("access-vault") && BACKUP_SECTION_IDS.includes("access-vault"), "backup section ids include access-vault as secret-gated");
  // Default non-secret export never calls access vault.
  const expDefault = exportBackup(
    { configRoot: srcRoot, targetPath: backupNoSecrets, passphrase: backupPassphrase, sections: [] },
    { now: () => nowMs, vault: vaultAdapter, accessVault: countingAccess },
  );
  ok(expDefault.includeSecrets === false && !expDefault.sections.includes("access-vault") && accessExportCalls === 0, "empty section export excludes access vault and doesn't call adapter");
  // Include secrets export: both vault + access vault inside outer AES-GCM.
  const backupWithSecrets = path.join(backupsDir, "with-secrets.nookbackup");
  const expSecrets = exportBackup(
    { configRoot: srcRoot, targetPath: backupWithSecrets, passphrase: backupPassphrase, sections: ["vault", "access-vault"], includeSecrets: true },
    { now: () => nowMs, appVersion: "0.5.0-test", vault: vaultAdapter, accessVault: srcVault },
  );
  ok(expSecrets.ok === true && expSecrets.includeSecrets === true && expSecrets.sections.includes("access-vault") && expSecrets.counts["access-vault"] === 3, "includeSecrets exports access-vault section/count");
  ok(expSecrets.counts.vault === 1 && accessExportCalls === 0, "vault secrets still exported alongside access vault");
  const rawBackup = readFileSync(backupWithSecrets, "utf8");
  ok(modeOf(backupWithSecrets) === 0o600 && !rawBackup.includes(SECRET_PW) && !rawBackup.includes("SENTINEL_KEY_MATERIAL") && !rawBackup.includes(SECRET_PASS) && !rawBackup.includes("SENTINEL_VAULT_SECRET_1234"), "backup file 0600 with no plaintext secrets");
  ok(!readdirSync(backupsDir).some((name) => name.includes(".tmp")), "no plaintext temp artifacts after access vault export");
  const preview = previewBackup(readFileSync(backupWithSecrets), backupPassphrase);
  ok(preview.includeSecrets === true && preview.sections.some((s) => s.id === "access-vault" && s.count === 3) && preview.sections.some((s) => s.id === "vault" && s.count === 1), "preview reports access-vault + vault counts");
  ok(!JSON.stringify(preview).includes(SECRET_PW) && !JSON.stringify(preview).includes("SENTINEL_KEY_MATERIAL"), "preview never returns secret values");
  expectThrow(() => previewBackup(readFileSync(backupWithSecrets), "wrong passphrase value"), "WRONG_PASSPHRASE_OR_CORRUPT", "wrong passphrase fails closed");
  const tampered = readJson(backupWithSecrets);
  const tamperBytes = Buffer.from(tampered.ciphertext, "base64");
  tamperBytes[0] ^= 0xff;
  tampered.ciphertext = tamperBytes.toString("base64");
  const tamperedPath = path.join(backupsDir, "tampered.nookbackup");
  writeFileSync(tamperedPath, JSON.stringify(tampered), { mode: 0o600 });
  expectThrow(() => previewBackup(readFileSync(tamperedPath), backupPassphrase), "WRONG_PASSPHRASE_OR_CORRUPT", "tampered access-vault backup fails closed");
  // No connections -> skipped, not exported.
  const emptyRoot = path.join(tmp, "empty-src", "pi-nook");
  const emptyVault = new AccessVault({ configRoot: emptyRoot, box, now: () => now });
  const emptyBackup = path.join(backupsDir, "empty-access.nookbackup");
  const expEmpty = exportBackup(
    { configRoot: emptyRoot, targetPath: emptyBackup, passphrase: backupPassphrase, sections: ["access-vault"], includeSecrets: true },
    { now: () => nowMs, vault: fakeVault(true, []), accessVault: emptyVault },
  );
  ok(!expEmpty.sections.includes("access-vault") && expEmpty.skipped.some((s) => s.section === "access-vault"), "empty access vault is skipped in export");
  // Unavailable access vault fails closed.
  const unavailableBox = { available: false, encrypt() { throw new Error("x"); }, decrypt() { throw new Error("x"); } };
  const unavailableVault = new AccessVault({ configRoot: srcRoot, box: unavailableBox, now: () => nowMs });
  expectThrow(
    () =>
      exportBackup(
        { configRoot: srcRoot, targetPath: path.join(backupsDir, "unavail.nookbackup"), passphrase: backupPassphrase, sections: ["access-vault"], includeSecrets: true },
        { now: () => nowMs, accessVault: unavailableVault },
      ),
    "VAULT_UNAVAILABLE",
    "includeSecrets fails closed when access vault unavailable",
  );
  // Missing adapter skips access-vault (keeps legacy backup tests compatible).
  const expNoAdapter = exportBackup(
    { configRoot: srcRoot, targetPath: path.join(backupsDir, "no-adapter.nookbackup"), passphrase: backupPassphrase, sections: ["access-vault"], includeSecrets: true },
    { now: () => nowMs, vault: fakeVault(true) },
  );
  ok(!expNoAdapter.sections.includes("access-vault") && expNoAdapter.skipped.some((s) => s.section === "access-vault"), "missing access adapter skips section");
  // Adapter returning invalid connection rejected before writing.
  const badAdapter = {
    available: () => true,
    exportConnectionsForBackup: () => ({ entries: [{ protocol: "ssh", label: "Bad", host: "bad host", username: "u", authMethod: "password", password: "x" }] }),
    importConnectionsFromBackup: () => ({ imported: 0, skipped: 0, total: 0 }),
  };
  expectThrow(
    () =>
      exportBackup(
        { configRoot: srcRoot, targetPath: path.join(backupsDir, "bad-adapter.nookbackup"), passphrase: backupPassphrase, sections: ["access-vault"], includeSecrets: true },
        { now: () => nowMs, accessVault: badAdapter },
      ),
    "INVALID_BACKUP",
    "invalid exported access connection rejected",
  );
  ok(!existsSync(path.join(backupsDir, "bad-adapter.nookbackup")), "failed invalid export writes no file");

  // Import: overwrite confirmation required before any write.
  const dstRoot = path.join(tmp, "backup-dst", "pi-nook");
  const dstVault = new AccessVault({ configRoot: dstRoot, box, now: () => nowMs });
  const dstFakeVault = fakeVault(true);
  expectThrow(
    () => applyBackup(readFileSync(backupWithSecrets), backupPassphrase, { configRoot: dstRoot, sections: ["access-vault"] }, { vault: dstFakeVault, accessVault: dstVault }),
    "EACCESS_OVERWRITE_REQUIRED",
    "access-vault import requires explicit overwrite confirmation",
  );
  ok(!existsSync(accessVaultDir(dstRoot)), "required-overwrite error happens before any access vault write");
  const unavailableDstVault = new AccessVault({ configRoot: dstRoot, box: unavailableBox, now: () => nowMs });
  expectThrow(
    () => applyBackup(readFileSync(backupWithSecrets), backupPassphrase, { configRoot: dstRoot, sections: ["access-vault"], overwriteSecrets: true }, { vault: dstFakeVault, accessVault: unavailableDstVault }),
    "VAULT_UNAVAILABLE",
    "access-vault import fails closed when vault unavailable",
  );
  ok(!existsSync(accessVaultDir(dstRoot)), "unavailable import writes nothing");
  const applied = applyBackup(
    readFileSync(backupWithSecrets),
    backupPassphrase,
    { configRoot: dstRoot, sections: ["access-vault"], overwriteSecrets: true },
    { now: () => nowMs + 1000, vault: dstFakeVault, accessVault: dstVault },
  );
  ok(applied.ok === true && applied.accessVaultImported === true && applied.counts["access-vault"] === 3 && applied.vaultImported === false, "explicit overwrite imports access connections");
  const importedList = dstVault.list();
  ok(importedList.length === 3 && importedList.find((c) => c.label === "Backup SSH")?.hasPassword === true && importedList.find((c) => c.label === "Backup SFTP")?.hasPrivateKey === true, "imported connections retain metadata + secret flags");
  ok(importedList.find((c) => c.label === "Backup SSH")?.id === srcConn1.id && importedList.find((c) => c.label === "Backup SFTP")?.id === srcConn2.id, "imported connections preserve stable ids when free");
  const dstSecretsRaw = readFileSync(accessVaultSecretsPath(dstRoot), "utf8");
  ok(!dstSecretsRaw.includes(SECRET_PW) && !dstSecretsRaw.includes("SENTINEL_KEY_MATERIAL") && !dstSecretsRaw.includes(SECRET_PASS), "imported secrets stored ciphertext-only");
  const dstMetaRaw = readFileSync(accessVaultMetadataPath(dstRoot), "utf8");
  ok(!dstMetaRaw.includes(SECRET_PW) && !dstMetaRaw.includes("SENTINEL_KEY_MATERIAL") && !dstMetaRaw.includes("SENTINEL"), "imported metadata contains no secrets");
  const dstCopied = [];
  dstVault.copySecretToClipboard(srcConn1.id, "password", { writeText: (t) => dstCopied.push(t) });
  dstVault.copySecretToClipboard(srcConn2.id, "privateKey", { writeText: (t) => dstCopied.push(t) });
  dstVault.copySecretToClipboard(srcConn2.id, "passphrase", { writeText: (t) => dstCopied.push(t) });
  ok(dstCopied[0] === SECRET_PW && dstCopied[1] === SECRET_KEY && dstCopied[2] === SECRET_PASS, "imported ciphertext decrypts to original credentials");
  // Direct import skip/overwrite semantics.
  const directRoot = path.join(tmp, "direct-import", "pi-nook");
  const directVault = new AccessVault({ configRoot: directRoot, box, now: () => nowMs });
  directVault.saveConnection({ protocol: "ssh", label: "Existing", host: "backup.example.com", port: 22, username: "deploy", authMethod: "password", password: SECRET_PW_2 });
  const exportedEntries = srcVault.exportConnectionsForBackup().entries;
  ok(exportedEntries.length === 3 && exportedEntries.some((e) => e.password === SECRET_PW) && exportedEntries.some((e) => e.privateKey === SECRET_KEY), "main-only export returns plaintext entries for outer encrypted backup only");
  const skippedImport = directVault.importConnectionsFromBackup(exportedEntries, { overwrite: false });
  ok(skippedImport.total === 3 && skippedImport.imported === 2 && skippedImport.skipped === 1, "import without overwrite skips existing natural match and adds new");
  ok(!JSON.stringify(skippedImport).includes(SECRET_PW) && !JSON.stringify(skippedImport).includes("SENTINEL_KEY_MATERIAL"), "import result contains no values");
  ok(directVault.list().length === 3, "direct import adds 2 without duplicating existing");
  const overwriteImport = directVault.importConnectionsFromBackup(exportedEntries, { overwrite: true });
  ok(overwriteImport.imported === 3 && overwriteImport.skipped === 0, "import with overwrite replaces existing");
  ok(directVault.list().length === 3, "overwrite does not duplicate existing connection");
  const directCopied = [];
  const directSsh = directVault.list().find((connection) => connection.label === "Backup SSH");
  directVault.copySecretToClipboard(directSsh.id, "password", { writeText: (t) => directCopied.push(t) });
  ok(directCopied[0] === SECRET_PW, "overwrite replaced existing password with backup value");

  // P1-3: duplicate natural keys with distinct ids/secrets survive import + backup apply.
  const dupSrcRoot = path.join(tmp, "dup-natural-src", "pi-nook");
  const dupSrcVault = new AccessVault({ configRoot: dupSrcRoot, box, now: () => now });
  const dupConn1 = dupSrcVault.saveConnection({ protocol: "ssh", label: "Dup One", host: "dup.example.com", port: 22, username: "ops", authMethod: "password", password: SECRET_PW });
  const dupConn2 = dupSrcVault.saveConnection({ protocol: "ssh", label: "Dup Two", host: "dup.example.com", port: 22, username: "ops", authMethod: "password", password: SECRET_PW_2 });
  ok(dupConn1.id !== dupConn2.id, "source vault keeps two connections sharing a natural key");
  const dupEntries = dupSrcVault.exportConnectionsForBackup().entries;
  ok(dupEntries.length === 2 && dupEntries.every((entry) => typeof entry.id === "string") && dupEntries[0].id !== dupEntries[1].id, "export preserves both duplicate-natural-key entries with distinct ids");
  const dupDstRoot = path.join(tmp, "dup-natural-dst", "pi-nook");
  const dupDstVault = new AccessVault({ configRoot: dupDstRoot, box, now: () => now });
  const dupImport = dupDstVault.importConnectionsFromBackup(dupEntries, { overwrite: true });
  ok(dupImport.imported === 2 && dupImport.skipped === 0 && dupImport.total === 2, "duplicate natural-key import reports both imported");
  const dupList = dupDstVault.list();
  ok(
    dupList.length === 2 &&
      dupList.some((connection) => connection.id === dupConn1.id && connection.label === "Dup One") &&
      dupList.some((connection) => connection.id === dupConn2.id && connection.label === "Dup Two"),
    "both duplicate-natural-key connections survive with distinct ids",
  );
  const dupCopied = [];
  dupDstVault.copySecretToClipboard(dupConn1.id, "password", { writeText: (t) => dupCopied.push(t) });
  dupDstVault.copySecretToClipboard(dupConn2.id, "password", { writeText: (t) => dupCopied.push(t) });
  ok(dupCopied[0] === SECRET_PW && dupCopied[1] === SECRET_PW_2, "both duplicate-natural-key secrets survive import");
  // Same via encrypted backup apply roundtrip.
  const dupBackupFile = path.join(backupsDir, "dup-natural.nookbackup");
  exportBackup(
    { configRoot: dupSrcRoot, targetPath: dupBackupFile, passphrase: backupPassphrase, includeSecrets: true, sections: ["access-vault"] },
    { now: () => nowMs + 500, vault: fakeVault(true), accessVault: dupSrcVault },
  );
  const dupBackupDstRoot = path.join(tmp, "dup-natural-backup-dst", "pi-nook");
  const dupBackupDstVault = new AccessVault({ configRoot: dupBackupDstRoot, box, now: () => now });
  const dupApplied = applyBackup(
    readFileSync(dupBackupFile),
    backupPassphrase,
    { configRoot: dupBackupDstRoot, sections: ["access-vault"], overwriteSecrets: true },
    { now: () => nowMs + 600, vault: fakeVault(true), accessVault: dupBackupDstVault },
  );
  ok(dupApplied.ok === true && dupApplied.accessVaultImported === true && dupBackupDstVault.list().length === 2, "encrypted backup apply restores both duplicate-natural-key connections");
  const dupBackupCopied = [];
  dupBackupDstVault.copySecretToClipboard(dupConn1.id, "password", { writeText: (t) => dupBackupCopied.push(t) });
  dupBackupDstVault.copySecretToClipboard(dupConn2.id, "password", { writeText: (t) => dupBackupCopied.push(t) });
  ok(dupBackupCopied[0] === SECRET_PW && dupBackupCopied[1] === SECRET_PW_2, "backup-restored duplicate-natural-key secrets both intact");
  // Id-less fallback only matches pre-existing untouched destination entries.
  const idlessVaultRoot = path.join(tmp, "idless-natural", "pi-nook");
  const idlessVault = new AccessVault({ configRoot: idlessVaultRoot, box, now: () => now });
  const preexisting = idlessVault.saveConnection({ protocol: "ssh", label: "Existing Dup", host: "dup.example.com", port: 22, username: "ops", authMethod: "password", password: "SENTINEL_PREEXISTING_PW" });
  const idlessEntries = dupEntries.map(({ id, ...rest }) => rest);
  const idlessResult = idlessVault.importConnectionsFromBackup(idlessEntries, { overwrite: true });
  const idlessList = idlessVault.list();
  ok(idlessResult.imported === 2 && idlessList.length === 2, "id-less duplicate-natural-key entries keep both connections (one pre-existing matched, one created)");
  ok(
    idlessList.some((connection) => connection.id === preexisting.id) && idlessList.some((connection) => connection.id !== preexisting.id),
    "id-less natural fallback matches pre-existing untouched entry and creates a separate one for the second",
  );
  // Invalid backup import entries rejected before touching storage.
  const beforeBadImport = readFileSync(accessVaultSecretsPath(directRoot), "utf8");
  expectThrow(() => directVault.importConnectionsFromBackup([{ protocol: "ssh", label: "OK", host: "ok.example.com", username: "u", authMethod: "password", password: "x" }, { protocol: "ftp", label: "Bad", host: "bad.example.com", username: "u", authMethod: "privateKey", privateKey: "k" }], { overwrite: true }), "EINVAL", "invalid import entry rejects whole batch");
  ok(readFileSync(accessVaultSecretsPath(directRoot), "utf8") === beforeBadImport, "failed import batch leaves storage untouched");
  expectThrow(() => directVault.importConnectionsFromBackup([{ protocol: "ssh", label: "X", host: "x.example.com", username: "u", authMethod: "password", password: "x", extra: 1 }], { overwrite: true }), "EINVAL", "unknown import field rejected");
  expectThrow(() => directVault.importConnectionsFromBackup([{ protocol: "ssh", label: "X", host: "x.example.com", username: "u", authMethod: "password", password: "x", passphrase: "y" }], { overwrite: true }), "EINVAL", "unexpected passphrase for password auth rejected");
  expectThrow(() => directVault.importConnectionsFromBackup([{ protocol: "ssh", label: "X", host: "x.example.com", username: "u", authMethod: "privateKey", privateKey: "" }], { overwrite: true }), "EINVAL", "empty imported private key rejected");
  expectThrow(() => directVault.importConnectionsFromBackup([{ protocol: "ssh", label: "password: SENTINEL123", host: "x.example.com", username: "u", authMethod: "agent" }], { overwrite: true }), "ESECRET", "secret-looking imported label rejected");

  // 11. safeStorage adapter.
  const fakeSafeStorage = {
    state: { available: false },
    isEncryptionAvailable() {
      if (this.state.throw) throw new Error("keyring boom");
      return this.state.available;
    },
    encryptString(value) {
      return Buffer.from(`MOCKENC:${value}`, "utf8");
    },
    decryptString(buffer) {
      const decoded = buffer.toString("utf8");
      if (!decoded.startsWith("MOCKENC:")) throw new Error("bad");
      return decoded.slice("MOCKENC:".length);
    },
  };
  const adapter = createAccessVaultSecretBox(fakeSafeStorage);
  ok(createSafeStorageAccessVaultBox === createAccessVaultSecretBox, "createSafeStorageAccessVaultBox alias exported");
  ok(adapter.available() === false && adapter.backend === "electron-safeStorage", "adapter unavailable by default");
  expectThrow(() => adapter.encrypt("x"), "VAULT_UNAVAILABLE", "adapter encrypt fails closed");
  expectThrow(() => adapter.decrypt("eA=="), "VAULT_UNAVAILABLE", "adapter decrypt fails closed");
  fakeSafeStorage.state.available = true;
  const enc = adapter.encrypt(SECRET_PW);
  ok(enc !== SECRET_PW && Buffer.from(enc, "base64").toString("utf8") === `MOCKENC:${SECRET_PW}`, "adapter encrypt produces base64 ciphertext");
  ok(adapter.decrypt(enc) === SECRET_PW, "adapter decrypt roundtrip");
  fakeSafeStorage.state.throw = true;
  ok(adapter.available() === false, "adapter availability errors fail closed");

  // 12. Static wiring checks.
  const files = {
    main: read("electron/main.ts"),
    preload: read("electron/preload.ts"),
    types: read("src/types.ts"),
    store: read("src/state/store.ts"),
    entry: read("src/main.tsx"),
    settingsModal: read("src/components/SettingsModal.tsx"),
    ui: read("src/components/AccessVaultSettings.tsx"),
    css: read("src/styles/access-vault.css"),
    registry: read("src/lib/settings-registry.ts"),
    help: read("src/lib/help-content.ts"),
    backup: read("electron/backup.ts"),
    backend: read("electron/access-vault.ts"),
    readme: read("README.md"),
    security: read("docs/security.md"),
    architecture: read("docs/architecture.md"),
    changelog: read("CHANGELOG.md"),
    en: read("src/locales/en.ts"),
    ru: read("src/locales/ru.ts"),
  };
  for (const channel of ["access-vault:status", "access-vault:list", "access-vault:save", "access-vault:delete", "access-vault:copy"]) {
    ok(files.main.includes(`ipcMain.handle("${channel}"`), `main IPC handler: ${channel}`);
    ok(files.preload.includes(`ipcRenderer.invoke("${channel}"`), `preload invoke: ${channel}`);
  }
  ok(/createAccessVaultSecretBox\(safeStorage\)/.test(files.main) && /new AccessVault\(/.test(files.main), "main wires Electron safeStorage + AccessVault");
  ok(/broadcastToWindows\("access-vault:changed"/.test(files.main) && /ipcRenderer\.on\("access-vault:changed"/.test(files.preload), "access-vault:changed broadcast wired");
  ok(/accessVault:\s*getAccessVault\(\)/.test(files.main), "backup main wiring passes access vault adapter");
  ok(/accessVault:\s*\{/.test(files.preload) && /onChanged:\s*\(callback/.test(files.preload), "preload exposes accessVault API + onChanged");
  ok(/accessVault\?:\s*\{/.test(files.types) && /AccessConnectionMetadata/.test(files.types) && /AccessVaultSaveInput/.test(files.types), "types declare access vault API + metadata");
  ok(/BackupSectionId[\s\S]*"access-vault"/.test(files.types), "types include access-vault backup section");
  for (const action of ["loadAccessVault", "saveAccessConnection", "deleteAccessConnection", "copyAccessSecret"]) {
    ok(files.store.includes(`${action}:`), `store implements ${action}`);
  }
  ok(/accessVaultStatus/.test(files.store) && /accessConnections/.test(files.store) && /accessVaultError/.test(files.store), "store state includes access vault");
  ok(/window\.piDesktop\?\.accessVault\?\.onChanged/.test(files.entry) && /loadAccessVault\(\)/.test(files.entry), "renderer listens for access-vault:changed");
  ok(files.entry.indexOf("access-vault.css") > files.entry.indexOf("secrets-vault.css") && files.entry.indexOf("access-vault.css") < files.entry.indexOf("theme-coverage.css"), "main.tsx imports access-vault.css before theme-coverage.css");
  ok(!/ipcMain\.handle\("access-vault:[^"]*(get|reveal|value|resolve)/.test(files.main), "no access-vault IPC channel returns secret values");
  ok(!/getSecret\b|revealSecret|decryptSecret/i.test(files.preload) && !/getSecret\b|revealSecret/i.test(files.types) && !/getSecret\b|revealSecret/i.test(files.store), "no access vault getter/reveal exposed to preload/types/store");
  ok(!/console\.(log|info|warn|error)\(/i.test(files.backend) && !/console\.(log|info|warn|error)\(/i.test(files.backup), "access-vault/backup modules never log secrets");
  ok(!/console\.(log|info|warn|error)\([^)]*(password|privateKey|passphrase|secret)/i.test(files.main), "main verbose logging never records credentials");
  // UI invariants.
  const confirmDialogUi = read("src/components/ConfirmDialog.tsx");
  ok(/AccessVaultSettings/.test(files.settingsModal) && /case "secrets":[\s\S]*?<AccessVaultSettings \/>/.test(files.settingsModal), "Settings secrets renders AccessVaultSettings");
  ok(/HarnessSelect/.test(files.ui) && !/<\s*\/?\s*(?:select|option)\b/i.test(files.ui), "UI uses HarnessSelect with zero native select/option");
  ok(/type="password"/.test(files.ui) && /autoComplete="new-password"/.test(files.ui), "secret inputs are password fields with new-password autocomplete");
  ok(/type="password"[\s\S]*?access-vault-password-input/.test(files.ui) || /access-vault-password-input[\s\S]*?type="password"/.test(files.ui), "password input is write-only password type");
  ok(/textarea[\s\S]*access-vault-privatekey-input/.test(files.ui) && /autoComplete="new-password"/.test(files.ui), "private key input uses textarea with new-password autocomplete");
  ok(!/reveal/i.test(files.ui) && !/value\s*=\s*\{[^}]*(?:connection|existing|metadata|row)\??\.(?:password|privateKey|passphrase)/.test(files.ui), "UI has no reveal control and never renders stored secrets");
  ok(/setEditor\(null\)/.test(files.ui) && /password:\s*""/.test(files.ui), "UI clears editor/secret state after save");
  ok(
    /from "\.\/ConfirmDialog"/.test(files.ui) &&
      /<ConfirmDialog\b/.test(files.ui) &&
      /role="alertdialog"/.test(confirmDialogUi) &&
      /busy=\{accessVaultSaving\}/.test(files.ui) &&
      /access-vault-confirm-dialog/.test(files.ui),
    "UI uses shared ConfirmDialog alertdialog with busy delete state and access-vault-confirm-dialog hook",
  );
  for (const cls of ["access-vault-settings", "access-vault-section", "access-vault-hero", "access-vault-row", "access-vault-form", "access-vault-confirm-dialog", "access-vault-fail-closed"]) {
    ok(files.ui.includes(cls) && files.css.includes(`.${cls}`), `UI + CSS expose stable hook .${cls}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(files.css) && !/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(files.css), "CSS uses color-mix and no thin scrollbar overrides");
  ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[0-9]|hsla?\(\s*[0-9]/.test(files.css), "CSS has no hardcoded numeric colors");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(files.css) && /direction:\s*ltr/.test(files.css), "CSS uses logical properties + LTR for hosts/keys");
  // Settings registry search/deep-link.
  ok(/id:\s*"access-vault"/.test(files.registry) && /"ssh"/.test(files.registry) && /"ftp"/.test(files.registry) && /"access vault"/.test(files.registry), "settings registry defines access-vault section + SSH/FTP keywords");
  await build({ entryPoints: ["src/lib/settings-registry.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "registry.mjs"), platform: "node" });
  const registry = await import(pathToFileURL(path.join(tmp, "registry.mjs")).href);
  for (const query of ["SSH", "FTP", "SFTP", "FTPS", "access vault"]) {
    const hits = registry.searchSettings(query);
    ok(hits.some((hit) => hit.category === "secrets" && hit.sectionId === "access-vault"), `settings search finds access-vault for '${query}'`);
  }
  const deep = registry.settingsDeepLink({ category: "secrets", section: "access-vault" });
  ok(deep && deep.category === "secrets" && deep.section === "access-vault", "settings deep link resolves secrets/access-vault");
  // Help content.
  ok(/id:\s*"ssh-ftp-vault"/.test(files.help) && /id:\s*"settings-access-vault"/.test(files.help), "help content adds SSH/FTP topic + quick action");
  // Locales: new keys in en + ru, parity handled by i18n eval too.
  ok(files.en.includes('"accessVault.securityTitle"') && files.ru.includes('"accessVault.securityTitle"') && files.en.includes('"backup.section.access-vault"') && files.ru.includes('"backup.section.access-vault"'), "en/ru locales define access vault keys");
  ok(files.en.includes('"help.topic.ssh-ftp-vault.title"') && files.en.includes('"help.quick.accessVault"'), "en locale defines help keys");
  // Docs.
  ok(/SSH & FTP Access Vault|access-vault|accessVault/.test(files.security) && /write-only|safeStorage/i.test(files.security), "docs/security.md documents access vault model");
  ok(/access-vault|Access Vault|accessVault/i.test(files.architecture), "docs/architecture.md documents access vault");
  ok(/SSH.*FTP|FTP.*SSH/i.test(files.readme) && /access vault|SSH/i.test(files.readme), "README documents SSH/FTP access vault");
  ok(/## (Unreleased|v0\.5\.0)/.test(files.changelog) && /SSH.*FTP|access vault/i.test(files.changelog), "CHANGELOG documents the SSH/FTP access vault");

  console.log("ACCESS_VAULT_OK checks=" + checks);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
