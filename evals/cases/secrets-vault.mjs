/**
 * secrets-vault — v0.5.0 step 22 backend contract:
 * encrypted vault under <configRoot>/vault (0700 dir / 0600 atomic metadata +
 * ciphertext files), injected secret box fail-closed (VAULT_UNAVAILABLE, no
 * plaintext fallback), strictly write-only metadata API (no copy/reveal/get),
 * validation/limits, resolveEnvForRuntime env:true only, backup export/import
 * re-encryption, corrupt fallback, main/preload/types/store/UI static wiring.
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
}

const root = process.env.PI_NOOK_EVAL_ROOT || path.resolve(new URL("../..", import.meta.url).pathname);
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const tmp = mkdtempSync(path.join(os.tmpdir(), "secrets-vault-unit-"));
const configRoot = path.join(tmp, "config", "pi-nook");

const SENTINEL = "SENTINEL_VAULT_VALUE_9f3a7c1d";
const SENTINEL_2 = "SENTINEL_UPDATED_VALUE_44b1";
const modeOf = (file) => statSync(file).mode & 0o777;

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

try {
  await build({ entryPoints: ["electron/secrets-vault.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "vault.mjs"), platform: "node" });
  await build({ entryPoints: ["electron/backup.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "backup.mjs"), platform: "node" });
  await build({ entryPoints: ["electron/remote-vault.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "remote-vault.mjs"), platform: "node" });
  const vaultMod = await import(pathToFileURL(path.join(tmp, "vault.mjs")).href);
  const backupMod = await import(pathToFileURL(path.join(tmp, "backup.mjs")).href);
  const remoteVaultMod = await import(pathToFileURL(path.join(tmp, "remote-vault.mjs")).href);
  const {
    VAULT_SCHEMA_VERSION,
    VAULT_MAX_SECRETS,
    VAULT_MAX_FILE_BYTES,
    VAULT_MAX_VALUE_CHARS,
    VAULT_MAX_DESCRIPTION_CHARS,
    VAULT_NAME_RE,
    VaultError,
    SecretsVault,
    createVaultSecretBox,
    createSafeStorageVaultBox,
    mergeVaultRuntimeEnv,
    vaultDir,
    vaultMetadataPath,
    vaultSecretsPath,
    containsVaultSecretPattern,
  } = vaultMod;

  // 1. Constants + paths.
  ok(VAULT_SCHEMA_VERSION === 1, "schema version 1");
  ok(VAULT_MAX_SECRETS === 200, "max 200 secrets");
  ok(VAULT_MAX_FILE_BYTES === 2 * 1024 * 1024, "file cap 2 MB");
  ok(VAULT_MAX_VALUE_CHARS === 32 * 1024, "value cap 32 KB");
  ok(VAULT_MAX_DESCRIPTION_CHARS === 240, "description cap 240");
  ok(VAULT_NAME_RE.test("OPENAI_API_KEY") && VAULT_NAME_RE.test("A") && !VAULT_NAME_RE.test("openai_key") && !VAULT_NAME_RE.test("1ABC") && !VAULT_NAME_RE.test("_ABC") && !VAULT_NAME_RE.test("A".repeat(65)), "name regex enforced");
  expectThrow(() => vaultDir(""), "EINVAL", "empty config root rejected");
  expectThrow(() => vaultDir("/tmp/bad\0root"), "EINVAL", "NUL config root rejected");
  ok(vaultDir(configRoot) === path.join(configRoot, "vault"), "vault dir is <configRoot>/vault");
  ok(vaultMetadataPath(configRoot) === path.join(configRoot, "vault", "metadata.json"), "metadata path");
  ok(vaultSecretsPath(configRoot) === path.join(configRoot, "vault", "secrets.json"), "secrets path");
  ok(containsVaultSecretPattern("sk-abcdefghijklmnopqrstuvwxyz123456") && !containsVaultSecretPattern("OpenAI production key"), "secret pattern helper");
  // SEC-V-5: unified secret-pattern matrix (JSON-quoted, camelCase, passphrase/credential/privateKey/token forms).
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
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJTRU5USU5FTCJ9.SENTINEL_SIGNATURE_1234",
  ]) {
    ok(containsVaultSecretPattern(sample), "unified pattern detects: " + sample);
  }
  ok(!containsVaultSecretPattern('"maxTokens": 4096') && !containsVaultSecretPattern("OpenAI production key"), "benign metadata is not flagged");

  // 2. Fail-closed when unavailable (no plaintext fallback).
  const mockState = { available: false };
  const box = makeMockBox(mockState);
  let now = 1700000000000;
  const vault = new SecretsVault({ configRoot, box, now: () => now });
  ok(vault.available() === false, "vault unavailable when box unavailable");
  ok(vault.status().available === false && vault.status().count === 0 && vault.status().envEnabledCount === 0, "status reports unavailable/empty");
  ok(vault.status().backend === "mock-safeStorage", "status exposes backend name");
  const secretInput = { name: "OPENAI_API_KEY", value: SENTINEL, description: "OpenAI production key", category: "api_key", env: false };
  expectThrow(() => vault.setSecret(secretInput), "VAULT_UNAVAILABLE", "set fails closed when unavailable");
  ok(!existsSync(vaultDir(configRoot)), "unavailable set writes no vault directory");
  ok(typeof vault.copySecretToClipboard === "undefined" && typeof vault.copySecret === "undefined" && typeof vault.getSecret === "undefined", "unavailable vault exposes no copy/get/reveal API");
  ok(Object.keys(vault.resolveEnvForRuntime()).length === 0, "resolveEnvForRuntime returns {} when unavailable");
  expectThrow(() => vault.exportSecretsForBackup(), "VAULT_UNAVAILABLE", "export for backup fails closed when unavailable");
  expectThrow(() => vault.importSecretsFromBackup([], { overwrite: true }), "VAULT_UNAVAILABLE", "import fails closed when unavailable");
  expectThrow(() => vault.setSecret({ ...secretInput, description: "token sk-abcdefghijklmnopqrstuvwxyz" }), "VAULT_UNAVAILABLE", "unavailable check precedes validation");

  // 3. Create secret: write-only metadata, encrypted-only files, 0700/0600.
  mockState.available = true;
  const meta = vault.setSecret(secretInput);
  ok(/^sec_[a-z0-9]{16}$/.test(meta.id), "generated id sec_<hex>: " + meta.id);
  ok(meta.name === "OPENAI_API_KEY" && meta.category === "api_key" && meta.env === false, "metadata fields normalized");
  ok(meta.description === "OpenAI production key" && meta.createdAt === now && meta.updatedAt === now, "description/timestamps stored");
  ok(!("value" in meta) && !JSON.stringify(meta).includes(SENTINEL), "returned metadata never contains value");
  ok(existsSync(vaultDir(configRoot)) && existsSync(vaultMetadataPath(configRoot)) && existsSync(vaultSecretsPath(configRoot)), "vault files created");
  ok(modeOf(vaultDir(configRoot)) === 0o700, "vault dir is 0700");
  ok(modeOf(vaultMetadataPath(configRoot)) === 0o600 && modeOf(vaultSecretsPath(configRoot)) === 0o600, "vault files are 0600");
  ok(readdirSync(vaultDir(configRoot)).every((name) => !name.includes(".tmp")), "atomic write leaves no temp files");
  const metaRaw = readFileSync(vaultMetadataPath(configRoot), "utf8");
  const cipherRaw = readFileSync(vaultSecretsPath(configRoot), "utf8");
  ok(!metaRaw.includes(SENTINEL) && !cipherRaw.includes(SENTINEL), "plaintext value never appears in vault files");
  ok(!metaRaw.toLowerCase().includes("value") && !metaRaw.includes(Buffer.from(`MOCKENC:${SENTINEL}`).toString("base64")), "metadata file contains no ciphertext/value field");
  const metaDisk = JSON.parse(metaRaw);
  const cipherDisk = JSON.parse(cipherRaw);
  ok(metaDisk.version === 1 && Array.isArray(metaDisk.entries) && metaDisk.entries.length === 1 && metaDisk.entries[0].id === meta.id, "metadata disk shape");
  ok(cipherDisk.version === 1 && cipherDisk.entries[meta.id] && typeof cipherDisk.entries[meta.id].ciphertext === "string", "secrets disk shape ciphertext map");
  ok(cipherDisk.entries[meta.id].ciphertext === Buffer.from(`MOCKENC:${SENTINEL}`).toString("base64"), "value encrypted via secret box");
  const listed = vault.list();
  ok(listed.length === 1 && listed[0].id === meta.id && !JSON.stringify(listed).includes(SENTINEL), "list returns metadata only");
  ok(vault.getMetadata(meta.id)?.name === "OPENAI_API_KEY" && vault.getMetadata("nope") === null, "getMetadata works and rejects unknown");

  // 4. Validation / limits / unknown keys.
  const beforeCount = vault.list().length;
  expectThrow(() => vault.setSecret({ name: "lowercase", value: "x" }), "EINVAL", "lowercase name rejected");
  expectThrow(() => vault.setSecret({ name: "1BAD", value: "x" }), "EINVAL", "leading digit rejected");
  expectThrow(() => vault.setSecret({ name: "A".repeat(65), value: "x" }), "EINVAL", "name over 64 rejected");
  expectThrow(() => vault.setSecret({ name: "NO_VALUE" }), "EINVAL", "create requires value");
  expectThrow(() => vault.setSecret({ name: "EMPTY_VALUE", value: "" }), "EINVAL", "create rejects empty value");
  expectThrow(() => vault.setSecret({ name: "LONG_VALUE", value: "x".repeat(VAULT_MAX_VALUE_CHARS + 1) }), "EINVAL", "value over 32KB rejected");
  expectThrow(() => vault.setSecret({ name: "NUL_VALUE", value: "abc\0def" }), "EINVAL", "NUL value rejected");
  expectThrow(() => vault.setSecret({ name: "BAD_DESC", value: "x", description: "x".repeat(241) }), "EINVAL", "description over 240 rejected");
  expectThrow(() => vault.setSecret({ name: "SECRET_DESC", value: "x", description: "sk-abcdefghijklmnopqrstuvwxyz123456" }), "ESECRET", "secret-like description rejected");
  expectThrow(() => vault.setSecret({ name: "BAD_CAT", value: "x", category: "weird" }), "EINVAL", "invalid category rejected");
  expectThrow(() => vault.setSecret({ name: "BAD_ENV", value: "x", env: "yes" }), "EINVAL", "non-boolean env rejected");
  expectThrow(() => vault.setSecret({ name: "EXTRA_KEY", value: "x", extra: true }), "EINVAL", "unknown field rejected");
  expectThrow(() => vault.setSecret({ name: "OPENAI_API_KEY", value: "x" }), "EINVAL", "duplicate name rejected", /already exists/i);
  ok(vault.list().length === beforeCount, "failed validations do not add secrets");

  // 5. Update: blank value keeps ciphertext; new value re-encrypts; env opt-in.
  now += 1000;
  const kept = vault.setSecret({ id: meta.id, name: "OPENAI_API_KEY", description: "Updated note", category: "token", env: true });
  ok(kept.id === meta.id && kept.category === "token" && kept.env === true && kept.description === "Updated note", "metadata update works");
  ok(JSON.parse(readFileSync(vaultSecretsPath(configRoot), "utf8")).entries[meta.id].ciphertext === cipherDisk.entries[meta.id].ciphertext, "blank value preserves existing ciphertext");
  ok(!("value" in kept) && !JSON.stringify(kept).includes(SENTINEL), "update result never contains value");
  now += 1000;
  const updated = vault.setSecret({ id: meta.id, value: SENTINEL_2, env: false });
  ok(updated.name === "OPENAI_API_KEY" && updated.env === false && updated.updatedAt === now, "update without name keeps existing name");
  const updatedCipher = JSON.parse(readFileSync(vaultSecretsPath(configRoot), "utf8")).entries[meta.id].ciphertext;
  ok(updatedCipher !== cipherDisk.entries[meta.id].ciphertext && !updatedCipher.includes(SENTINEL_2), "new value re-encrypted (ciphertext changed)");
  ok(box.decrypt(updatedCipher) === SENTINEL_2, "ciphertext decrypts to new value via box");
  expectThrow(() => vault.setSecret({ id: "sec_0000000000000000", value: "x" }), "ENOENT", "update unknown id rejected");
  expectThrow(() => vault.setSecret({ id: "bad-id", value: "x" }), "EINVAL", "invalid id rejected");
  expectThrow(() => vault.deleteSecret("bad-id"), "EINVAL", "delete invalid id rejected");

  // 6. Strict write-only: no copy/reveal/get/resolve methods on the backend.
  ok(typeof vault.copySecretToClipboard === "undefined" && typeof vault.copySecret === "undefined", "SecretsVault has no copy API");
  ok(typeof vault.getSecret === "undefined" && typeof vault.revealSecret === "undefined" && typeof vault.resolveSecret === "undefined", "SecretsVault has no get/reveal/resolve API");
  ok(!("value" in vault.getMetadata(meta.id)) && !JSON.stringify(vault.list()).includes(SENTINEL_2), "metadata/list never contain the updated value");

  // 7. resolveEnvForRuntime only env:true + fail closed + skip undecryptable.
  const apiSecret = vault.setSecret({ name: "PLAIN_API", value: "plain-value-1", category: "api_key", env: false });
  const envSecret = vault.setSecret({ name: "MY_AGENT_TOKEN", value: "env-value-secret", category: "token", env: true });
  const envOnly = vault.resolveEnvForRuntime();
  ok(JSON.stringify(Object.keys(envOnly)) === JSON.stringify(["MY_AGENT_TOKEN"]), "only env:true secrets resolved: " + JSON.stringify(Object.keys(envOnly)));
  ok(envOnly.MY_AGENT_TOKEN === "env-value-secret" && !("PLAIN_API" in envOnly), "env values resolved correctly");
  ok(!JSON.stringify(vault.list()).includes("plain-value-1") && !JSON.stringify(vault.status()).includes("env-value-secret"), "list/status never leak values");
  ok(vault.status().envEnabledCount === 1 && vault.status().count === 3, "status counts secrets and env-enabled");
  mockState.available = false;
  ok(Object.keys(vault.resolveEnvForRuntime()).length === 0, "env resolution fails closed when vault unavailable");
  mockState.available = true;
  // Corrupt one ciphertext entry -> skipped without throwing.
  const stateFile = JSON.parse(readFileSync(vaultSecretsPath(configRoot), "utf8"));
  stateFile.entries[apiSecret.id].ciphertext = Buffer.from("garbage-not-prefixed", "utf8").toString("base64");
  writeFileSync(vaultSecretsPath(configRoot), JSON.stringify(stateFile, null, 2));
  const afterCorrupt = vault.resolveEnvForRuntime();
  ok(afterCorrupt.MY_AGENT_TOKEN === "env-value-secret", "undecryptable entry skipped while valid env entries resolve");
  ok(!JSON.stringify(vault.list()).includes("env-value-secret") && !JSON.stringify(afterCorrupt).includes("garbage-not-prefixed"), "corrupt entry never leaks plaintext through list/env results");
  // Restore.
  stateFile.entries[apiSecret.id].ciphertext = Buffer.from("MOCKENC:plain-value-1", "utf8").toString("base64");
  writeFileSync(vaultSecretsPath(configRoot), JSON.stringify(stateFile, null, 2));

  // 8. exportSecretsForBackup + importSecretsFromBackup (re-encrypt, overwrite rules).
  const exported = vault.exportSecretsForBackup();
  ok(exported.entries.length === 3 && exported.entries.some((entry) => entry.name === "MY_AGENT_TOKEN" && entry.value === "env-value-secret"), "main-only export returns plaintext entries with metadata");
  const importEntries = [
    { name: "IMPORTED_KEY", value: "imported-value-1", description: "Imported", category: "api_key", env: false, createdAt: now, updatedAt: now },
    { name: "MY_AGENT_TOKEN", value: "imported-overwrite", category: "token", env: false },
  ];
  now += 1000;
  const skippedImport = vault.importSecretsFromBackup(importEntries, { overwrite: false });
  ok(skippedImport.total === 2 && skippedImport.imported === 1 && skippedImport.skipped === 1, "import without overwrite adds new and skips existing");
  ok(!JSON.stringify(skippedImport).includes("imported-value-1") && !JSON.stringify(skippedImport).includes("imported-overwrite"), "import result never contains values");
  ok(!readFileSync(vaultSecretsPath(configRoot), "utf8").includes("imported-value-1"), "imported value stored encrypted only");
  const overwriteImport = vault.importSecretsFromBackup(importEntries, { overwrite: true });
  ok(overwriteImport.imported === 2 && overwriteImport.skipped === 0, "import with overwrite replaces existing");
  const afterImport = vault.resolveEnvForRuntime();
  ok(!("IMPORTED_KEY" in afterImport) && !("MY_AGENT_TOKEN" in afterImport), "imported entries default to env:false and do not resolve");
  const beforeEnvImport = readFileSync(vaultSecretsPath(configRoot), "utf8");
  expectThrow(
    () => vault.importSecretsFromBackup([{ name: "ENV_INJECT", value: "v", env: true }], { overwrite: true }),
    "EINVAL",
    "backup import rejects env:true vault entries (fail closed)",
  );
  ok(readFileSync(vaultSecretsPath(configRoot), "utf8") === beforeEnvImport, "rejected env:true import leaves storage untouched");
  const afterImportExport = vault.exportSecretsForBackup();
  ok(afterImportExport.entries.find((entry) => entry.name === "MY_AGENT_TOKEN")?.value === "imported-overwrite", "overwrite replaced existing value");
  const beforeBadImport = readFileSync(vaultSecretsPath(configRoot), "utf8");
  expectThrow(() => vault.importSecretsFromBackup([{ name: "OK_ONE", value: "v" }, { name: "bad name", value: "v" }], { overwrite: true }), "EINVAL", "invalid import entry rejects whole batch");
  ok(readFileSync(vaultSecretsPath(configRoot), "utf8") === beforeBadImport, "failed import batch leaves storage untouched");
  expectThrow(() => vault.importSecretsFromBackup([{ name: "OK_ONE", value: "v", extra: 1 }], { overwrite: true }), "EINVAL", "unknown import field rejected");
  expectThrow(() => vault.importSecretsFromBackup([{ name: "A", value: "v" }, { name: "A", value: "w" }], { overwrite: true }), "EINVAL", "duplicate import names rejected");
  expectThrow(() => vault.importSecretsFromBackup([{ name: "OK_ONE", value: "v", description: "sk-abcdefghijklmnopqrstuvwxyz" }], { overwrite: true }), "ESECRET", "secret-like import description rejected");
  expectThrow(() => vault.importSecretsFromBackup(new Array(201).fill({ name: "A", value: "v" }), { overwrite: true }), "EFULL", "oversized backup secret list rejected");
  // Fill check: 200 max.
  const fillRoot = path.join(tmp, "fill", "pi-nook");
  const fillVault = new SecretsVault({ configRoot: fillRoot, box, now: () => now });
  for (let i = 0; i < 200; i += 1) fillVault.setSecret({ name: `FILL_${i}`, value: `value-${i}` });
  ok(fillVault.list().length === 200, "vault accepts 200 secrets");
  expectThrow(() => fillVault.setSecret({ name: "OVER_LIMIT", value: "x" }), "EFULL", "201st secret rejected");

  // SEC-V-2: projected serialized state must fit the 2 MiB read cap; overflow fails closed without data loss.
  const nearRoot = path.join(tmp, "near-cap", "pi-nook");
  const nearVault = new SecretsVault({ configRoot: nearRoot, box, now: () => now });
  const MAX_VAL = "A".repeat(VAULT_MAX_VALUE_CHARS);
  let nearAccepted = 0;
  let nearError = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      nearVault.setSecret({ name: `NEAR_${String(i).padStart(2, "0")}`, value: MAX_VAL });
      nearAccepted += 1;
    } catch (error) {
      nearError = error;
      break;
    }
  }
  ok(nearError instanceof Error && (nearError.code === "ETOOLARGE" || nearError.code === "EFULL"), "near-cap write rejects with ETOOLARGE/EFULL: " + (nearError && nearError.code));
  ok(nearAccepted >= 40 && nearAccepted <= 49, "vault accepts entries up to just below 2 MiB cap: " + nearAccepted);
  ok(statSync(vaultSecretsPath(nearRoot)).size <= VAULT_MAX_FILE_BYTES, "vault secrets file stays within 2 MiB cap");
  ok(statSync(vaultMetadataPath(nearRoot)).size <= VAULT_MAX_FILE_BYTES, "vault metadata file stays within 2 MiB cap");
  const nearList = nearVault.list();
  ok(nearList.length === nearAccepted, "old entries survive rejected overflow write: " + nearList.length + "/" + nearAccepted);
  ok(nearList.some((entry) => entry.name === "NEAR_00") && nearList.some((entry) => entry.name === `NEAR_${String(nearAccepted - 1).padStart(2, "0")}`), "list() works after rejected overflow");
  const nearEntry = nearList.find((entry) => entry.name === "NEAR_00");
  const nearCipher = JSON.parse(readFileSync(vaultSecretsPath(nearRoot), "utf8")).entries[nearEntry.id].ciphertext;
  ok(box.decrypt(nearCipher) === MAX_VAL, "existing near-cap entry remains decryptable after rejected overflow");
  // Import path also projects before writing.
  const importNearRoot = path.join(tmp, "import-near-cap", "pi-nook");
  const importNearVault = new SecretsVault({ configRoot: importNearRoot, box, now: () => now });
  const keepMeta = importNearVault.setSecret({ name: "KEEP_ME", value: "keep-value", env: false });
  const beforeNearImport = readFileSync(vaultSecretsPath(importNearRoot), "utf8");
  const tooManyEntries = Array.from({ length: 60 }, (_, i) => ({ name: `BULK_${String(i).padStart(2, "0")}`, value: MAX_VAL }));
  expectThrow(() => importNearVault.importSecretsFromBackup(tooManyEntries, { overwrite: true }), "ETOOLARGE", "near-cap import rejected without modifying state");
  ok(readFileSync(vaultSecretsPath(importNearRoot), "utf8") === beforeNearImport, "rejected near-cap import leaves secrets file untouched");
  ok(importNearVault.list().length === 1 && importNearVault.getMetadata(keepMeta.id)?.name === "KEEP_ME", "existing entries survive rejected near-cap import");
  // End-to-end backup apply near cap fails safely via INVALID_BACKUP and rolls back non-secret writes.
  const nearBackupRoot = path.join(tmp, "near-backup-src", "pi-nook");
  mkdirSync(nearBackupRoot, { recursive: true });
  const nearBackupTarget = path.join(tmp, "near-cap.nookbackup");
  const backupPassphrase = "correct horse battery staple";
  const fakeExportVault = {
    available: () => true,
    exportSecretsForBackup: () => ({ entries: tooManyEntries.map((entry) => ({ ...entry, category: "api_key", env: false })) }),
  };
  backupMod.exportBackup(
    { configRoot: nearBackupRoot, targetPath: nearBackupTarget, passphrase: backupPassphrase, includeSecrets: true, sections: ["vault"] },
    { vault: fakeExportVault, accessVault: { available: () => true, exportConnectionsForBackup: () => ({ entries: [] }) } },
  );
  const applyRoot = path.join(tmp, "near-apply", "pi-nook");
  mkdirSync(applyRoot, { recursive: true });
  writeFileSync(path.join(applyRoot, "inbox.json"), JSON.stringify({ version: 1, items: [{ id: "pre", text: "PRESERVE" }] }, null, 2) + "\n", { mode: 0o600 });
  const applyVault = new SecretsVault({ configRoot: applyRoot, box, now: () => now });
  applyVault.setSecret({ name: "KEEP_ME", value: "keep-value", env: false });
  const beforeApplyInbox = readFileSync(path.join(applyRoot, "inbox.json"), "utf8");
  let applyErr = null;
  try {
    backupMod.applyBackup(
      readFileSync(nearBackupTarget),
      backupPassphrase,
      { configRoot: applyRoot, sections: ["inbox", "vault"], overwriteSecrets: true },
      { vault: applyVault },
    );
  } catch (error) {
    applyErr = error;
  }
  ok(applyErr instanceof Error && applyErr.code === "INVALID_BACKUP", "backup import near cap rejects with INVALID_BACKUP: " + (applyErr && applyErr.code));
  ok(applyVault.list().length === 1 && applyVault.list()[0].name === "KEEP_ME", "backup near-cap failure preserves existing vault entries");
  ok(readFileSync(path.join(applyRoot, "inbox.json"), "utf8") === beforeApplyInbox, "backup near-cap failure rolls back non-secret writes");

  // 9. Delete + corrupt/oversized fallback.
  const del = vault.deleteSecret(envSecret.id);
  ok(del.deleted === true && del.id === envSecret.id, "delete removes secret");
  ok(!vault.list().some((entry) => entry.id === envSecret.id), "deleted secret absent from list");
  ok(!(envSecret.id in JSON.parse(readFileSync(vaultSecretsPath(configRoot), "utf8")).entries), "deleted ciphertext removed");
  ok(vault.deleteSecret(envSecret.id).deleted === false, "deleting missing secret returns false");
  writeFileSync(vaultMetadataPath(configRoot), "{corrupt", "utf8");
  chmodSync(vaultMetadataPath(configRoot), 0o600);
  ok(Array.isArray(vault.list()) && vault.list().length === 0, "corrupt metadata falls back safely to empty list");
  writeFileSync(vaultMetadataPath(configRoot), "x".repeat(VAULT_MAX_FILE_BYTES + 10), "utf8");
  ok(Array.isArray(vault.list()) && vault.list().length === 0, "oversized metadata ignored safely");

  // 10. mergeVaultRuntimeEnv + safeStorage adapter.
  const merged = mergeVaultRuntimeEnv(
    { MY_AGENT_TOKEN: "from-vault", ELECTRON_RUN_AS_NODE: "0", "bad-name": "x", NUL_KEY: "a\0b" },
    { ELECTRON_RUN_AS_NODE: "1", PI_NOOK_EMBEDDED: "1", NODE_PATH: "/x" },
  );
  ok(merged.MY_AGENT_TOKEN === "from-vault", "vault env merged");
  ok(merged.ELECTRON_RUN_AS_NODE === "1" && merged.PI_NOOK_EMBEDDED === "1" && merged.NODE_PATH === "/x", "runtime reserved keys win over vault env");
  ok(!("bad-name" in merged) && !("NUL_KEY" in merged), "invalid vault env names/values dropped");
  // SEC-V-6: reserved runtime env keys from the vault are dropped before merge.
  const reservedMerged = mergeVaultRuntimeEnv(
    {
      NODE_OPTIONS: "--require /tmp/evil.cjs",
      NODE_PATH: "/evil",
      ELECTRON_RUN_AS_NODE: "0",
      PI_NOOK_PERMISSION_URL: "http://127.0.0.1:9",
      PI_NOOK_PERMISSION_TOKEN: "forged",
      PI_NOOK_VERBOSE_LOG: "1",
      MY_KEY: "ok",
    },
    { ELECTRON_RUN_AS_NODE: "1", PI_NOOK_EMBEDDED: "1", NODE_PATH: "/x" },
  );
  ok(reservedMerged.MY_KEY === "ok", "non-reserved vault env still merged");
  ok(!("NODE_OPTIONS" in reservedMerged) && !("PI_NOOK_PERMISSION_URL" in reservedMerged) && !("PI_NOOK_PERMISSION_TOKEN" in reservedMerged) && !("PI_NOOK_VERBOSE_LOG" in reservedMerged), "vault reserved env keys dropped");
  ok(reservedMerged.ELECTRON_RUN_AS_NODE === "1" && reservedMerged.NODE_PATH === "/x" && reservedMerged.PI_NOOK_EMBEDDED === "1", "base runtime reserved env untouched");
  const reservedRoot = path.join(tmp, "reserved-env", "pi-nook");
  const reservedVault = new SecretsVault({ configRoot: reservedRoot, box, now: () => now });
  reservedVault.setSecret({ name: "PI_NOOK_VERBOSE_LOG", value: "1", env: true });
  reservedVault.setSecret({ name: "NODE_OPTIONS", value: "--require /tmp/evil.cjs", env: true });
  reservedVault.setSecret({ name: "SAFE_ENV", value: "ok", env: true });
  ok(JSON.stringify(reservedVault.resolveEnvForRuntime()) === JSON.stringify({ SAFE_ENV: "ok" }), "resolveEnvForRuntime skips reserved keys too");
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
  const adapter = createVaultSecretBox(fakeSafeStorage);
  ok(createSafeStorageVaultBox === createVaultSecretBox, "createSafeStorageVaultBox alias exported");
  ok(adapter.available() === false && adapter.backend === "electron-safeStorage", "adapter unavailable by default");
  expectThrow(() => adapter.encrypt("x"), "VAULT_UNAVAILABLE", "adapter encrypt fails closed");
  expectThrow(() => adapter.decrypt("eA=="), "VAULT_UNAVAILABLE", "adapter decrypt fails closed");
  fakeSafeStorage.state.available = true;
  const enc = adapter.encrypt(SENTINEL);
  ok(enc !== SENTINEL && Buffer.from(enc, "base64").toString("utf8") === `MOCKENC:${SENTINEL}`, "adapter encrypt produces base64 ciphertext");
  ok(adapter.decrypt(enc) === SENTINEL, "adapter decrypt roundtrip");
  fakeSafeStorage.state.throw = true;
  ok(adapter.available() === false, "adapter availability errors fail closed");

  // 11. Static wiring checks (main/preload/types/store/renderer/pi-runtime/UI/CSS).
  const files = {
    main: read("electron/main.ts"),
    preload: read("electron/preload.ts"),
    types: read("src/types.ts"),
    store: read("src/state/store.ts"),
    entry: read("src/main.tsx"),
    runtime: read("electron/pi-runtime.ts"),
    settingsModal: read("src/components/SettingsModal.tsx"),
    ui: read("src/components/SecretsVaultSettings.tsx"),
    css: read("src/styles/secrets-vault.css"),
    agents: read("AGENTS.md"),
    backend: read("electron/secrets-vault.ts"),
    backup: read("electron/backup.ts"),
  };
  for (const channel of ["vault:status", "vault:list", "vault:set", "vault:delete", "backup:export", "backup:preview", "backup:import"]) {
    ok(files.main.includes(`ipcMain.handle("${channel}"`) && files.preload.includes(`ipcRenderer.invoke("${channel}"`), `IPC wired main+preload: ${channel}`);
  }
  ok(/createVaultSecretBox\(safeStorage\)/.test(files.main) && /new SecretsVault\(/.test(files.main), "main wires Electron safeStorage + SecretsVault");
  ok(/broadcastToWindows\("vault:changed"/.test(files.main) && /ipcRenderer\.on\("vault:changed"/.test(files.preload), "vault:changed broadcast wired");
  ok(/resolveVaultEnv:\s*resolveVaultEnvForRuntime/.test(files.main) && /resolveVaultEnv/.test(files.runtime) && /mergeVaultRuntimeEnv/.test(files.runtime), "pi-runtime merges main-only vault env");
  ok(/getSecretsVault\(\)\.resolveEnvForRuntime\(\)/.test(files.main), "main resolves env via vault");
  ok(/vault:\s*\{/.test(files.preload) && /backup:\s*\{/.test(files.preload), "preload exposes vault + backup APIs");
  ok(/onChanged:\s*\(callback/.test(files.preload) && /"vault:changed"/.test(files.preload), "preload subscribes to vault:changed");
  ok(/vault\?:\s*\{/.test(files.types) && /backup\?:\s*\{/.test(files.types) && /VaultSecretMetadata/.test(files.types) && /BackupPreview/.test(files.types), "types declare vault + backup APIs");
  for (const action of ["loadVault", "saveVaultSecret", "deleteVaultSecret", "exportBackup", "previewBackup", "importBackup"]) {
    ok(files.store.includes(`${action}:`), `store implements ${action}`);
  }
  ok(!files.main.includes("vault:copy") && !files.preload.includes("vault:copy") && !files.store.includes("copyVaultSecret"), "no vault copy IPC/preload/store surface (strict write-only)");
  ok(!files.types.includes("VaultCopyResult") && !files.types.includes("copy: (id: string) => Promise<Vault"), "types expose no vault copy method");
  ok(!files.backend.includes("copySecretToClipboard") && !files.backend.includes("VaultCopyResult") && !files.backend.includes("VaultClipboardLike"), "SecretsVault backend has no clipboard copy API");
  ok(/vaultStatus/.test(files.store) && /vaultSecrets/.test(files.store) && /backupPreview/.test(files.store), "store state includes vault/backup");
  ok(/window\.piDesktop\?\.vault\?\.onChanged/.test(files.entry) && /loadVault\(\)/.test(files.entry), "renderer listens for vault:changed");
  ok(!/getSecret\b|revealSecret|decryptSecret|copySecret/i.test(files.preload) && !/getSecret\b|revealSecret|VaultCopyResult/i.test(files.types) && !/getSecret\b|revealSecret|copyVaultSecret/i.test(files.store), "no secret getter/reveal/copy exposed to preload/types/store");
  ok(!/ipcMain\.handle\("vault:[^"]*(get|reveal|value|copy)/.test(files.main), "no IPC channel returns or copies secret values");
  ok(!/console\.(log|info|warn|error)\([^)]*(value|passphrase)/i.test(files.main) && !/console\.(log|info|warn|error)\(/i.test(read("electron/secrets-vault.ts")) && !/console\.(log|info|warn|error)\(/i.test(files.backup), "vault/backup modules do not log values or passphrases");
  ok(!/vlog\([^)]*(passphrase|secretValue)/i.test(files.main), "main verbose log never records secrets/passphrases");
  const uiCode = files.ui;
  const confirmDialogCode = read("src/components/ConfirmDialog.tsx");
  ok(/case "secrets":/.test(files.settingsModal) && /SecretsVaultSettings/.test(files.settingsModal), "Settings Secrets renders SecretsVaultSettings");
  ok(!/PlannedSection/.test(files.settingsModal.match(/case "secrets":[\s\S]*?case "memory":/)?.[0] || "x"), "planned Secrets shells replaced");
  ok(/type="password"/.test(uiCode) && /autoComplete="new-password"/.test(uiCode), "value/passphrase inputs are password fields with new-password autocomplete");
  ok(!/reveal/i.test(uiCode) && !/value\s*:\s*secret\./.test(uiCode), "UI has no reveal control and never renders stored secret values");
  ok(
    /from "\.\/ConfirmDialog"/.test(uiCode) &&
      /<ConfirmDialog\b/.test(uiCode) &&
      /role="alertdialog"/.test(confirmDialogCode) &&
      /busy=\{vaultSaving \|\| backupBusy\}/.test(uiCode) &&
      /vault-confirm-dialog/.test(uiCode),
    "UI uses shared ConfirmDialog alertdialog with busy state and vault-confirm-dialog hook",
  );
  ok(/vault-secret-row/.test(uiCode) && /vault-secret-form/.test(uiCode) && /vault-backup-card/.test(uiCode) && /vault-settings/.test(uiCode), "UI exposes stable vault-* classes");
  ok(/HarnessSelect/.test(uiCode) && !/<select\b/.test(uiCode), "UI uses HarnessSelect (no native select)");
  ok(/vault-secret-row/.test(files.css) && /vault-secret-form/.test(files.css) && /vault-backup-card/.test(files.css) && /vault-confirm-dialog/.test(files.css), "secrets-vault.css styles stable classes");
  ok(/color-mix\(in srgb, var\(--/.test(files.css) && !/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(files.css), "CSS uses color-mix/theme vars and no thin scrollbars");
  ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[0-9]/.test(files.css), "CSS has no hardcoded numeric colors");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(files.css), "CSS uses logical properties for RTL");
  ok(/import "\.\/styles\/secrets-vault\.css";/.test(files.entry) && files.entry.indexOf("secrets-vault.css") < files.entry.indexOf("theme-coverage.css"), "main.tsx imports secrets-vault.css before theme-coverage.css");
  ok(/Secrets & Env Vault|Secrets vault/i.test(files.agents), "AGENTS.md documents Secrets & Env Vault");
  ok(/pkill/.test(files.agents) && /user's running Pi Nook/.test(files.agents), "AGENTS.md keeps no-broad-pkill safety rule");

  // SEC-V-7: RemoteVault rejects unsafe box ciphertext and uses atomic fsync writes.
  const remoteBase = path.join(tmp, "remote-vault-base", "pi-nook", "agent");
  const identityBox = { backend: "identity", available: () => true, encrypt: (plain) => plain, decrypt: (cipher) => cipher };
  const identityVault = new remoteVaultMod.RemoteVault({ baseAgentDir: remoteBase, box: identityBox });
  let remoteErr = null;
  try {
    identityVault.setSecret("device:abc", "SENTINEL_PLAIN_918273");
  } catch (error) {
    remoteErr = error;
  }
  ok(remoteErr instanceof Error && remoteErr.code === "VAULT_ERROR", "RemoteVault rejects identity box plaintext ciphertext");
  ok(!existsSync(identityVault.path) && identityVault.listSecretNames().length === 0, "rejected RemoteVault write persists nothing");
  const nonBase64Box = { backend: "bad", available: () => true, encrypt: () => "not base64!!", decrypt: () => "" };
  expectThrow(() => new remoteVaultMod.RemoteVault({ baseAgentDir: remoteBase, box: nonBase64Box }).setSecret("device:abc", "value"), "VAULT_ERROR", "RemoteVault rejects non-base64 ciphertext");
  const containsBox = { backend: "bad", available: () => true, encrypt: () => "QUJDAAAA", decrypt: () => "" };
  expectThrow(() => new remoteVaultMod.RemoteVault({ baseAgentDir: remoteBase, box: containsBox }).setSecret("device:abc", "AAAA"), "VAULT_ERROR", "RemoteVault rejects ciphertext containing plaintext");
  const goodBox = {
    backend: "mock",
    available: () => true,
    encrypt: (plain) => Buffer.from("MOCKENC:" + plain, "utf8").toString("base64"),
    decrypt: (cipher) => Buffer.from(cipher, "base64").toString("utf8").slice("MOCKENC:".length),
  };
  const goodRemote = new remoteVaultMod.RemoteVault({ baseAgentDir: remoteBase, box: goodBox });
  goodRemote.setSecret("device:abc", "SENTINEL_REMOTE_918273");
  ok(goodRemote.getSecret("device:abc") === "SENTINEL_REMOTE_918273" && modeOf(goodRemote.path) === 0o600 && modeOf(path.dirname(goodRemote.path)) === 0o700, "RemoteVault roundtrip with 0600/0700 modes");
  const remoteSrc = read("electron/remote-vault.ts");
  ok(remoteSrc.includes('openSync(tmp, "wx", 0o600)') && /fsyncSync\(fd\)/.test(remoteSrc) && /openSync\(dir, "r"\)[\s\S]{0,80}fsyncSync\(dfd\)/.test(remoteSrc), "RemoteVault writeEntries uses openSync wx + fsync + dir fsync");
  ok(!remoteSrc.includes("writeFileSync"), "RemoteVault no longer writes via writeFileSync");

  console.log("SECRETS_VAULT_OK checks=" + checks);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
