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
      return Buffer.from("v1:" + plain, "utf8").toString("base64");
    },
    decrypt(cipher) {
      if (!this.available()) throw new Error("unavailable");
      const text = Buffer.from(String(cipher), "base64").toString("utf8");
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
  ok(/^[A-Za-z0-9+/]+={0,2}$/.test(secretsText.trim()), "secrets.enc holds one base64 box ciphertext");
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

  // 11. Migration of all six legacy sources (idempotent, fail-closed, cleaned sources).
  await build({
    entryPoints: ["electron/secrets-vault.ts", "electron/access-vault.ts", "electron/remote-vault.ts", "electron/credential-migration.ts"],
    outdir: path.join(tmp, "mig-build"),
    bundle: true,
    format: "esm",
    platform: "node",
    outExtension: { ".js": ".mjs" },
  });
  const SV = await import(pathToFileURL(path.join(tmp, "mig-build", "secrets-vault.mjs")).href);
  const AV = await import(pathToFileURL(path.join(tmp, "mig-build", "access-vault.mjs")).href);
  const RV = await import(pathToFileURL(path.join(tmp, "mig-build", "remote-vault.mjs")).href);
  const MIG = await import(pathToFileURL(path.join(tmp, "mig-build", "credential-migration.mjs")).href);

  const migRoot = path.join(tmp, "mig", "pi-nook");
  const migAgent = path.join(migRoot, "agent");
  mkdirSync(migAgent, { recursive: true });
  const legacyBox = makeMockBox();
  const oldSecrets = new SV.SecretsVault({ configRoot: migRoot, box: legacyBox });
  oldSecrets.setSecret({ name: "OPENAI_API_KEY", value: "env-key-1", env: true, description: "OpenAI env" });
  oldSecrets.setSecret({ name: "BUILD_TOKEN", value: "tok-2", category: "token" });
  const oldAccess = new AV.AccessVault({ configRoot: migRoot, box: legacyBox });
  const conn = oldAccess.saveConnection({
    protocol: "ssh",
    label: "Prod box",
    host: "prod.example.com",
    port: 22,
    username: "deploy",
    authMethod: "password",
    password: "ssh-pass-1",
  });
  const oldRemote = new RV.RemoteVault({ baseAgentDir: migAgent, box: legacyBox });
  oldRemote.setSecret("relay1", "remote-token-1");
  writeFileSync(
    path.join(migAgent, "auth.json"),
    JSON.stringify({
      openai: { type: "api_key", key: "sk-auth-1" },
      "github-copilot": { type: "oauth", access: "oauth-access-1", refresh: "oauth-refresh-1", expires: 123 },
    }),
  );
  writeFileSync(
    path.join(migAgent, "web-search.json"),
    JSON.stringify({ order: ["brave"], providers: { brave: { apiKey: "brave-key-1", baseUrl: "https://api.search.brave.com" } } }),
  );
  writeFileSync(
    path.join(migAgent, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        docs: { url: "https://docs.example.com/mcp", headers: { Authorization: "Bearer mcp-token-1", "X-Trace": "plain" } },
        local: { command: "node", args: ["s.js"] },
      },
    }),
  );

  const prevConfigDir = process.env.PI_NOOK_CONFIG_DIR;
  process.env.PI_NOOK_CONFIG_DIR = migRoot;
  let migration;
  let migration2;
  try {
    const migVault = new CredentialVault({ configRoot: migRoot, box: makeMockBox(), now: () => clock });
    migration = MIG.migrateLegacyVaults({ configRoot: migRoot, agentDir: migAgent, vault: migVault, box: legacyBox, now: () => clock });
    ok(migration.ok === true, "migration ok: " + (migration.error || ""));
    ok(migration.imported === 8, "migration imported all eight credentials (got " + migration.imported + ")");
    ok(migration.skipped === 0, "fresh migration skips nothing");
    ok(migration.sources.includes("secrets-vault") && migration.sources.includes("access-vault") && migration.sources.includes("remote-secrets"), "legacy vault sources recorded");
    ok(migration.sources.includes("auth.json") && migration.sources.includes("web-search.json") && migration.sources.includes("mcp.json"), "config file sources recorded");

    ok(migVault.has("env:OPENAI_API_KEY") && migVault.getMeta("env:OPENAI_API_KEY").env === true, "old env secret migrated as env:<NAME> with env flag");
    ok(migVault.use("env:OPENAI_API_KEY", (s) => s) === "env-key-1", "old env secret value preserved");
    ok(migVault.has("env:BUILD_TOKEN") && migVault.getMeta("env:BUILD_TOKEN").env === undefined, "non-env secret migrates without env flag");
    ok(migVault.use("env:BUILD_TOKEN", (s) => s) === "tok-2", "non-env secret value preserved");
    ok(migVault.has(conn.id) && migVault.getMeta(conn.id).kind === "ssh", "access connection migrated with its conn id");
    const connSecret = JSON.parse(migVault.use(conn.id, (s) => s));
    ok(connSecret.password === "ssh-pass-1" && connSecret.privateKey === undefined, "access secret bundle holds only present fields");
    ok(migVault.getMeta(conn.id).meta.host === "prod.example.com" && migVault.getMeta(conn.id).meta.port === 22, "access meta keeps host/port");
    ok(migVault.has("remote:relay1") && migVault.getMeta("remote:relay1").kind === "remote_token", "remote token migrated");
    ok(migVault.use("remote:relay1", (s) => s) === "remote-token-1", "remote token value preserved");
    ok(migVault.use("provider:openai", (s) => s) === "sk-auth-1" && migVault.getMeta("provider:openai").kind === "provider_key", "auth.json api key migrated");
    ok(migVault.getMeta("provider:github-copilot").kind === "oauth" && JSON.parse(migVault.use("provider:github-copilot", (s) => s)).access === "oauth-access-1", "auth.json oauth entry migrated as JSON secret");
    ok(migVault.use("search:brave", (s) => s) === "brave-key-1" && migVault.getMeta("search:brave").kind === "search_key", "web-search key migrated");
    ok(migVault.getMeta("search:brave").meta.baseUrl === "https://api.search.brave.com", "search meta keeps non-secret baseUrl");
    const mcpBundle = JSON.parse(migVault.use("mcp:docs", (s) => s));
    ok(mcpBundle.headers.Authorization === "Bearer mcp-token-1" && mcpBundle.headers["X-Trace"] === undefined, "mcp secret bundle holds only secret headers");
    ok(migVault.list().length === 8, "vault holds exactly the eight migrated credentials");

    const wsAfter = JSON.parse(readFileSync(path.join(migAgent, "web-search.json"), "utf8"));
    ok(wsAfter.providers.brave.apiKey === undefined && wsAfter.providers.brave.baseUrl === "https://api.search.brave.com", "web-search.json no longer carries the key");
    const mcpAfter = JSON.parse(readFileSync(path.join(migAgent, "mcp.json"), "utf8"));
    ok(mcpAfter.mcpServers.docs.headers.Authorization === undefined && mcpAfter.mcpServers.docs.headers["X-Trace"] === "plain", "mcp.json secret header removed, plain header kept");
    ok(mcpAfter.mcpServers.docs.authVaultRef === "mcp:docs" && mcpAfter.mcpServers.local.authVaultRef === undefined, "mcp.json points at the vault");
    ok(mcpAfter.mcpServers.local.headers === undefined, "non-auth mcp server untouched");

    const vaultDir = path.join(migRoot, "vault");
    ok(!existsSync(path.join(vaultDir, "secrets.json")) && existsSync(path.join(vaultDir, "secrets.json.legacy.bak")), "old secrets.json renamed to .legacy.bak");
    ok(!existsSync(path.join(vaultDir, "metadata.json")) && existsSync(path.join(vaultDir, "metadata.json.legacy.bak")), "old metadata.json renamed to .legacy.bak");
    ok(existsSync(path.join(migRoot, "access-vault", "secrets.json.legacy.bak")), "access-vault renamed");
    ok(existsSync(path.join(migRoot, "remote", "secrets.json.legacy.bak")), "remote secrets renamed");
    const marker = JSON.parse(readFileSync(path.join(vaultDir, "migration.json"), "utf8"));
    ok(marker.version === MIG.MIGRATION_MARKER_VERSION && marker.doneAt === clock && marker.imported === 8, "migration marker written");

    const plain = MIG.plaintextCredentialSources({ agentDir: migAgent, vault: migVault });
    ok(plain.auth.length === 0 && plain.webSearch.length === 0 && plain.mcp.length === 0, "no unmigrated plaintext credential remains");

    migration2 = MIG.migrateLegacyVaults({ configRoot: migRoot, agentDir: migAgent, vault: migVault, box: legacyBox, now: () => clock + 1 });
    ok(migration2.ok === true && migration2.imported === 0, "second migration is a no-op");
    ok(migration2.skipped === 2, "second migration skips the two auth.json credentials already in the vault");
    ok(migVault.list().length === 8, "second migration does not duplicate entries");
    ok(readFileSync(path.join(vaultDir, "secrets.json.legacy.bak"), "utf8").length > 0, "legacy backup is preserved");
  } finally {
    if (prevConfigDir === undefined) delete process.env.PI_NOOK_CONFIG_DIR;
    else process.env.PI_NOOK_CONFIG_DIR = prevConfigDir;
  }

  // 12. Fail-closed migration: an unreadable/unavailable legacy vault returns ok:false and keeps files.
  const brokenRoot = path.join(tmp, "broken", "pi-nook");
  const brokenAgent = path.join(brokenRoot, "agent");
  mkdirSync(brokenAgent, { recursive: true });
  writeFileSync(path.join(brokenAgent, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-keep" } }));
  writeFileSync(path.join(brokenAgent, "web-search.json"), JSON.stringify({ providers: { brave: { apiKey: "brave-keep" } } }));
  const brokenVault = new CredentialVault({ configRoot: brokenRoot, box: makeMockBox({ available: false }) });
  const broken = MIG.migrateLegacyVaults({ configRoot: brokenRoot, agentDir: brokenAgent, vault: brokenVault, box: makeMockBox({ available: false }) });
  ok(broken.ok === false && typeof broken.error === "string", "unavailable vault fails migration closed");
  ok(JSON.parse(readFileSync(path.join(brokenAgent, "web-search.json"), "utf8")).providers.brave.apiKey === "brave-keep", "failed migration leaves web-search.json untouched");
  ok(broken.imported === 0, "failed migration imports nothing");

  console.log(`CREDENTIALS_VAULT_OK ${JSON.stringify({ checks })}`);
}

try {
  await main();
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}
