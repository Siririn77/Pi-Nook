/**
 * credentials-vault — G3 unit contract for `electron/credential-vault.ts`:
 * one encrypted store (`vault/index.json` + `vault/secrets.enc`), fail-closed
 * when the secret box is unavailable, validation/limits, add/use/rotate/remove,
 * lastUsedAt, backup export, corrupt fallback, and a no-plaintext guarantee
 * (metadata, list, status, files and errors never carry the secret value).
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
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

function expectThrow(fn, code, label) {
  let err = null;
  try {
    fn();
  } catch (error) {
    err = error;
  }
  ok(err instanceof Error, "throws: " + label);
  ok(err && err.code === code, `${label} code ${code} (got ${err ? err.code : "none"}: ${err ? err.message : ""})`);
}

const root = process.env.PI_NOOK_EVAL_ROOT || path.resolve(new URL("../..", import.meta.url).pathname);
const tmp = mkdtempSync(path.join(os.tmpdir(), "credentials-vault-unit-"));
const configRoot = path.join(tmp, "config", "pi-nook");
const SENTINEL = "SENTINEL_CREDENTIAL_VALUE_5e8c2a91";
const SENTINEL_2 = "SENTINEL_ROTATED_VALUE_71b0";
const modeOf = (file) => statSync(file).mode & 0o777;

function makeMockBox(state = { available: true }) {
  return {
    backend: "mock-safeStorage",
    state,
    available() {
      return state.available === true;
    },
    encrypt(plain) {
      if (!this.available()) throw new Error("unavailable");
      return "mock:" + Buffer.from("v1:" + plain, "utf8").toString("base64");
    },
    decrypt(cipher) {
      if (!this.available()) throw new Error("unavailable");
      if (!String(cipher).startsWith("mock:")) throw new Error("bad ciphertext");
      const text = Buffer.from(String(cipher).slice(5), "base64").toString("utf8");
      if (!text.startsWith("v1:")) throw new Error("bad payload");
      return text.slice(3);
    },
  };
}

async function main() {
  await build({
    entryPoints: ["electron/credential-vault.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "credential-vault.mjs"),
    platform: "node",
  });
  const mod = await import(pathToFileURL(path.join(tmp, "credential-vault.mjs")).href);
  const {
    CREDENTIAL_SCHEMA_VERSION,
    CREDENTIAL_MAX_ENTRIES,
    CREDENTIAL_MAX_VALUE_CHARS,
    CREDENTIAL_MAX_FILE_BYTES,
    CREDENTIAL_MAX_LABEL_CHARS,
    CREDENTIAL_KINDS,
    CREDENTIAL_ID_RE,
    CredentialVault,
    credentialVaultDir,
    credentialVaultIndexPath,
    credentialVaultSecretsPath,
    isCredentialId,
    isCredentialKind,
  } = mod;

  // 1. Constants, kinds, ids and paths.
  ok(CREDENTIAL_SCHEMA_VERSION === 1, "schema version 1");
  ok(CREDENTIAL_MAX_ENTRIES === 1000, "max 1000 entries");
  ok(CREDENTIAL_MAX_VALUE_CHARS === 32 * 1024, "value cap 32 KiB");
  ok(CREDENTIAL_MAX_FILE_BYTES === 2 * 1024 * 1024, "file cap 2 MiB");
  ok(CREDENTIAL_MAX_LABEL_CHARS === 100, "label cap 100");
  ok(
    ["provider_key", "oauth", "search_key", "mcp_auth", "env", "ssh", "ftp", "remote_token"].every((k) => CREDENTIAL_KINDS.includes(k)),
    "all eight credential kinds declared",
  );
  ok(
    CREDENTIAL_ID_RE.test("provider:openai") &&
      CREDENTIAL_ID_RE.test("env:OPENAI_API_KEY") &&
      CREDENTIAL_ID_RE.test("remote:relay-1") &&
      CREDENTIAL_ID_RE.test("conn-abc123") &&
      CREDENTIAL_ID_RE.test("mcp:my-server"),
    "id regex accepts the documented id shapes",
  );
  ok(!CREDENTIAL_ID_RE.test("Provider:openai") && !CREDENTIAL_ID_RE.test(":openai") && !CREDENTIAL_ID_RE.test("provider:") && !CREDENTIAL_ID_RE.test(""), "id regex rejects malformed ids");
  ok(isCredentialId("search:brave") && !isCredentialId("search:" + "x".repeat(200)), "isCredentialId length cap");
  ok(isCredentialKind("oauth") && !isCredentialKind("password"), "isCredentialKind");
  ok(credentialVaultDir(configRoot) === path.join(configRoot, "vault"), "vault dir is <configRoot>/vault");
  ok(credentialVaultIndexPath(configRoot) === path.join(configRoot, "vault", "index.json"), "index path");
  ok(credentialVaultSecretsPath(configRoot) === path.join(configRoot, "vault", "secrets.enc"), "secrets path");

  // 2. Empty vault status/list.
  const box = makeMockBox();
  let clock = 1_700_000_000_000;
  const vault = new CredentialVault({ configRoot, box, now: () => clock });
  ok(vault.available() === true && vault.backend() === "mock-safeStorage", "status reports box availability/backend");
  ok(vault.status().count === 0 && vault.list().length === 0, "fresh vault is empty");
  ok(vault.has("provider:openai") === false && vault.getMeta("provider:openai") === null, "missing id lookups");

  // 3. Add → files, modes, metadata only.
  const added = vault.add({
    id: "provider:openai",
    kind: "provider_key",
    label: "OpenAI",
    secret: SENTINEL,
    meta: { baseUrl: "https://api.openai.com/v1" },
  });
  ok(added.id === "provider:openai" && added.kind === "provider_key" && added.label === "OpenAI", "add returns meta");
  ok(added.createdAt === clock && added.updatedAt === clock, "add stamps createdAt/updatedAt");
  ok(added.meta && added.meta.baseUrl === "https://api.openai.com/v1", "meta stored");
  ok(vault.has("provider:openai") && vault.list().length === 1, "has/list after add");
  ok(JSON.stringify(vault.list()).includes("provider:openai") && !JSON.stringify(vault.list()).includes(SENTINEL), "list never carries the secret");
  ok(!JSON.stringify(vault.status()).includes(SENTINEL), "status never carries the secret");
  const indexPath = credentialVaultIndexPath(configRoot);
  const secretsPath = credentialVaultSecretsPath(configRoot);
  ok(existsSync(indexPath) && existsSync(secretsPath), "index.json + secrets.enc exist");
  ok(modeOf(indexPath) === 0o600 && modeOf(secretsPath) === 0o600, "vault files are 0600");
  ok((statSync(credentialVaultDir(configRoot)).mode & 0o777) === 0o700, "vault dir is 0700");
  const indexText = readFileSync(indexPath, "utf8");
  const secretsText = readFileSync(secretsPath, "utf8");
  ok(!indexText.includes(SENTINEL), "index.json has no plaintext secret");
  ok(!secretsText.includes(SENTINEL) && !secretsText.includes(Buffer.from(SENTINEL).toString("base64")), "secrets.enc is ciphertext, not plaintext/base64");
  ok(secretsText.trim().startsWith("mock:"), "secrets.enc holds one box ciphertext");
  ok(JSON.parse(indexText).version === 1 && Array.isArray(JSON.parse(indexText).credentials), "index.json shape");

  // 4. Validation.
  expectThrow(() => vault.add({ id: "provider:openai", kind: "provider_key", label: "Dup", secret: "x" }), "EINVAL", "duplicate id rejected");
  expectThrow(() => vault.add({ id: "Bad Id", kind: "provider_key", label: "X", secret: "x" }), "EINVAL", "bad id rejected");
  expectThrow(() => vault.add({ kind: "nope", label: "X", secret: "x" }), "EINVAL", "bad kind rejected");
  expectThrow(() => vault.add({ kind: "env", label: "   ", secret: "x" }), "EINVAL", "empty label rejected");
  expectThrow(() => vault.add({ kind: "env", label: "X".repeat(101), secret: "x" }), "EINVAL", "overlong label rejected");
  expectThrow(() => vault.add({ kind: "env", label: "X", secret: "" }), "EINVAL", "empty secret rejected");
  expectThrow(() => vault.add({ kind: "env", label: "X", secret: "x".repeat(32 * 1024 + 1) }), "ETOOLARGE", "overlong secret rejected");
  expectThrow(() => vault.add({ kind: "env", label: "X", secret: "x", env: "yes" }), "EINVAL", "non-boolean env rejected");
  const generated = vault.add({ kind: "env", label: "MY_VAR", secret: "value-1", env: true });
  ok(/^env:[a-f0-9]{12}$/.test(generated.id) && generated.env === true, "env add generates env:<hex> id and keeps env flag");
  const generatedConn = vault.add({ kind: "ssh", label: "Box", secret: "pwd" });
  ok(/^conn-[a-f0-9]{12}$/.test(generatedConn.id), "ssh add generates conn-<hex> id");
  ok(vault.list({ kind: "env" }).length === 1 && vault.list({ kind: "provider_key" }).length === 1, "list filter by kind");

  // 5. use() marks lastUsedAt, rotate replaces, update patches meta.
  clock += 1000;
  const used = vault.use("provider:openai", (secret) => secret === SENTINEL);
  ok(used === true, "use() hands the secret to the callback");
  ok(vault.getMeta("provider:openai").lastUsedAt === clock, "use() marks lastUsedAt");
  expectThrow(() => vault.use("provider:missing", () => 1), "ENOENT", "use() on missing id");
  clock += 1000;
  const rotated = vault.rotate("provider:openai", SENTINEL_2);
  ok(rotated.updatedAt === clock, "rotate bumps updatedAt");
  ok(vault.use("provider:openai", (secret) => secret) === SENTINEL_2, "rotate replaced the secret");
  ok(!readFileSync(secretsPath, "utf8").includes(SENTINEL_2), "rotated secret is not plaintext on disk");
  clock += 1000;
  const updated = vault.update("provider:openai", { label: "OpenAI (work)", env: true, meta: { baseUrl: "https://example.test/v1" } });
  ok(updated.label === "OpenAI (work)" && updated.env === true && updated.updatedAt === clock, "update patches label/env/updatedAt");
  ok(updated.meta.baseUrl === "https://example.test/v1", "update replaces meta");
  const cleared = vault.update("provider:openai", { meta: null, env: false });
  ok(cleared.meta === undefined && cleared.env === undefined, "update clears meta/env with null/false");
  expectThrow(() => vault.update("missing:x", { label: "X" }), "ENOENT", "update on missing id");

  // 6. Backup export.
  const metaOnly = vault.exportForBackup();
  ok(metaOnly.version === 1 && metaOnly.credentials.length === 3 && metaOnly.secrets === undefined, "exportForBackup omits secrets by default");
  ok(JSON.stringify(metaOnly).includes(SENTINEL) === false, "meta-only backup carries no secret");
  const full = vault.exportForBackup({ includeSecrets: true });
  ok(full.secrets && full.secrets["provider:openai"] === SENTINEL_2 && Object.keys(full.secrets).length === 3, "includeSecrets exports secrets");
  ok(vault.revealForMaterialize("provider:openai") === SENTINEL_2, "revealForMaterialize");

  // 7. Remove.
  clock += 1000;
  ok(vault.remove("provider:openai").removed === true, "remove returns removed:true");
  ok(vault.remove("provider:openai").removed === false, "second remove returns removed:false");
  ok(!vault.has("provider:openai") && vault.list().length === 2, "removed entry gone from list");
  ok(!("provider:openai" in vault.exportForBackup({ includeSecrets: true }).secrets), "removed entry gone from secrets");
  expectThrow(() => vault.remove("Bad Id"), "EINVAL", "remove validates id");
  ok(!JSON.stringify(vault.exportForBackup({ includeSecrets: true })).includes(SENTINEL_2), "removed secret no longer in vault");

  // 8. Fail-closed when the box is unavailable.
  const offlineRoot = path.join(tmp, "offline", "pi-nook");
  const offlineBox = makeMockBox({ available: false });
  const offline = new CredentialVault({ configRoot: offlineRoot, box: offlineBox });
  ok(offline.available() === false && offline.status().available === false, "unavailable box is reported");
  expectThrow(() => offline.add({ kind: "env", label: "K", secret: SENTINEL }), "VAULT_UNAVAILABLE", "add fails closed");
  ok(!existsSync(path.join(offlineRoot, "vault")) || offline.list().length === 0, "failed add wrote nothing");
  expectThrow(() => offline.use("env:X", (s) => s), "VAULT_UNAVAILABLE", "use fails closed");
  expectThrow(() => offline.rotate("env:X", "y"), "VAULT_UNAVAILABLE", "rotate fails closed");
  expectThrow(() => offline.exportForBackup({ includeSecrets: true }), "VAULT_UNAVAILABLE", "secret export fails closed");
  ok(offline.exportForBackup().credentials.length === 0, "metadata-only export still works");

  // 9. Availability restored → usable again (checks availability on every call).
  offlineBox.state.available = true;
  const late = offline.add({ kind: "env", label: "LATE", secret: "late-value" });
  ok(late.id.startsWith("env:") && offline.list().length === 1, "vault becomes usable when the keyring arrives");

  // 10. Limits: EFULL from a pre-filled index; corrupt index falls back to empty.
  const fullRoot = path.join(tmp, "full", "pi-nook");
  mkdirSync(path.join(fullRoot, "vault"), { recursive: true });
  const fullEntries = Array.from({ length: 1000 }, (_, i) => ({
    id: `env:K${i}`,
    kind: "env",
    label: `K${i}`,
    createdAt: 1,
    updatedAt: 1,
  }));
  writeFileSync(path.join(fullRoot, "vault", "index.json"), JSON.stringify({ version: 1, credentials: fullEntries }));
  const fullVault = new CredentialVault({ configRoot: fullRoot, box: makeMockBox() });
  ok(fullVault.list().length === 1000, "1000-entry index loads");
  expectThrow(() => fullVault.add({ kind: "env", label: "OVERFLOW", secret: "x" }), "EFULL", "add rejects the 1001st entry");

  const corruptRoot = path.join(tmp, "corrupt", "pi-nook");
  mkdirSync(path.join(corruptRoot, "vault"), { recursive: true });
  writeFileSync(path.join(corruptRoot, "vault", "index.json"), "{not json");
  writeFileSync(path.join(corruptRoot, "vault", "secrets.enc"), "not-a-ciphertext");
  const corruptVault = new CredentialVault({ configRoot: corruptRoot, box: makeMockBox() });
  ok(corruptVault.list().length === 0, "corrupt index falls back to empty list");
  expectThrow(() => corruptVault.use("env:X", (s) => s), "VAULT_ERROR", "corrupt vault fails closed on read");
  expectThrow(() => corruptVault.add({ kind: "env", label: "X", secret: "x" }), "VAULT_ERROR", "corrupt secrets.enc blocks writes (no silent overwrite)");

  console.log(`CREDENTIALS_VAULT_OK ${JSON.stringify({ checks })}`);
}

try {
  await main();
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}
