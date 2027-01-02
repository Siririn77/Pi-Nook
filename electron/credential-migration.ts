/**
 * One-shot, idempotent migration of every legacy credential store into the
 * unified Credential Vault (G3).
 *
 * Sources:
 *   1. `<configRoot>/vault/metadata.json` + `secrets.json` (old Secrets & Env Vault);
 *   2. `<configRoot>/access-vault/` connections (SSH/FTP);
 *   3. `<configRoot>/remote/secrets.json` (Remote Access tokens);
 *   4. `<agentDir>/auth.json` provider keys / OAuth tokens;
 *   5. `<agentDir>/web-search.json` provider API keys;
 *   6. `<agentDir>/mcp.json` HTTP `auth` + secret headers.
 *
 * Order of operations (fail-closed): first import everything into the vault
 * (`has(id)` → skip, so a re-run never overwrites an existing credential),
 * only then rewrite the sources that must stop carrying secrets
 * (web-search.json, mcp.json) and rename legacy vault files to `*.legacy.bak`
 * (never delete). Any error returns `{ ok: false, error }` and leaves the
 * remaining legacy files untouched.
 */
import { existsSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { accessVaultMetadataPath, accessVaultSecretsPath, AccessVault } from "./access-vault.ts";
import {
  credentialVaultDir,
  isCredentialId,
  CredentialVault,
  type CredentialKind,
} from "./credential-vault.ts";
import { RemoteVault } from "./remote-vault.ts";
import { SecretsVault, type VaultSecretBox } from "./secrets-vault.ts";
import { isPlainRecord, withFileLockSync, writeJsonAtomic } from "./safe-json-store.ts";

export const MIGRATION_MARKER_VERSION = 1;

export interface LegacyMigrationResult {
  ok: boolean;
  imported: number;
  skipped: number;
  sources: string[];
  backups: string[];
  error?: string;
}

export interface LegacyMigrationOptions {
  configRoot: string;
  agentDir: string;
  vault: CredentialVault;
  box: VaultSecretBox;
  now?: () => number;
}

function readJsonObject(file: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function backupLegacyFile(file: string, backups: string[], now: () => number): void {
  if (!existsSync(file)) return;
  let target = `${file}.legacy.bak`;
  if (existsSync(target)) target = `${file}.legacy.bak.${now()}`;
  renameSync(file, target);
  backups.push(target);
}

/** Legacy vault files are only safe to retire after every import succeeded. */
function backupSecretsVault(configRoot: string, backups: string[], now: () => number): void {
  const dir = credentialVaultDir(configRoot);
  backupLegacyFile(path.join(dir, "secrets.json"), backups, now);
  backupLegacyFile(path.join(dir, "metadata.json"), backups, now);
}

function backupAccessVault(configRoot: string, backups: string[], now: () => number): void {
  backupLegacyFile(accessVaultSecretsPath(configRoot), backups, now);
  backupLegacyFile(accessVaultMetadataPath(configRoot), backups, now);
}

function importAuthJson(agentDir: string, vault: CredentialVault, result: LegacyMigrationResult): void {
  const file = path.join(agentDir, "auth.json");
  if (!existsSync(file)) return;
  const raw = readJsonObject(file);
  if (!raw) return;
  for (const [providerId, credential] of Object.entries(raw)) {
    if (!isPlainRecord(credential)) continue;
    const id = `provider:${providerId}`;
    if (!isCredentialId(id)) continue;
    if (credential.type === "api_key" && typeof credential.key === "string" && credential.key.length > 0) {
      addImport(vault, { id, kind: "provider_key", label: providerId, secret: credential.key }, result);
    } else if (credential.type === "oauth") {
      addImport(vault, { id, kind: "oauth", label: providerId, secret: JSON.stringify(credential) }, result);
    }
  }
  result.sources.push("auth.json");
}

function importWebSearch(agentDir: string, vault: CredentialVault, result: LegacyMigrationResult): void {
  const file = path.join(agentDir, "web-search.json");
  if (!existsSync(file)) return;
  const doc = readJsonObject(file);
  if (!doc || !isPlainRecord(doc.providers)) return;
  let changed = false;
  let touched = false;
  for (const [providerId, provider] of Object.entries(doc.providers)) {
    if (!isPlainRecord(provider)) continue;
    const apiKey = typeof provider.apiKey === "string" ? provider.apiKey.trim() : "";
    if (!apiKey) continue;
    touched = true;
    const id = `search:${providerId}`;
    if (isCredentialId(id)) {
      const meta: Record<string, string> = {};
      if (typeof provider.baseUrl === "string" && provider.baseUrl) meta.baseUrl = provider.baseUrl;
      addImport(
        vault,
        { id, kind: "search_key", label: providerId, secret: apiKey, ...(Object.keys(meta).length ? { meta } : {}) },
        result,
      );
    }
    delete provider.apiKey;
    changed = true;
  }
  if (changed) writeJsonAtomic(file, doc, { mode: 0o600 });
  if (touched) result.sources.push("web-search.json");
}

const SECRET_HEADER_RE = /^(?:authorization|proxy-authorization|x-api-key|api-key|x-auth-token|.*-(?:api-key|token|secret))$/i;

function importMcp(agentDir: string, vault: CredentialVault, result: LegacyMigrationResult): void {
  const file = path.join(agentDir, "mcp.json");
  if (!existsSync(file)) return;
  const doc = readJsonObject(file);
  if (!doc || !isPlainRecord(doc.mcpServers)) return;
  let changed = false;
  let touched = false;
  for (const [name, server] of Object.entries(doc.mcpServers)) {
    if (!isPlainRecord(server)) continue;
    const id = `mcp:${name}`;
    if (!isCredentialId(id)) continue;
    const bundle: Record<string, unknown> = {};
    if (server.auth !== undefined) bundle.auth = server.auth;
    const headers = isPlainRecord(server.headers) ? server.headers : null;
    if (headers) {
      const secretHeaders: Record<string, string> = {};
      for (const [header, value] of Object.entries(headers)) {
        if (typeof value === "string" && SECRET_HEADER_RE.test(header) && !value.startsWith("!")) secretHeaders[header] = value;
      }
      if (Object.keys(secretHeaders).length > 0) bundle.headers = secretHeaders;
    }
    if (Object.keys(bundle).length === 0) continue;
    touched = true;
    addImport(vault, { id, kind: "mcp_auth", label: name, secret: JSON.stringify(bundle) }, result);
    delete server.auth;
    if (headers && isPlainRecord(bundle.headers)) {
      for (const header of Object.keys(bundle.headers as Record<string, string>)) delete headers[header];
    }
    if (Object.keys(bundle.headers ?? {}).length > 0 || bundle.auth !== undefined) server.authVaultRef = id;
    changed = true;
  }
  if (changed) writeJsonAtomic(file, doc, { mode: 0o600 });
  if (touched) result.sources.push("mcp.json");
}

function addImport(
  vault: CredentialVault,
  input: { id: string; kind: CredentialKind; label: string; secret: string; env?: boolean; meta?: Record<string, string | number | boolean> },
  result: LegacyMigrationResult,
): void {
  if (vault.has(input.id)) {
    result.skipped += 1;
    return;
  }
  vault.add(input);
  result.imported += 1;
}

function importLegacySecretsVault(options: LegacyMigrationOptions, result: LegacyMigrationResult, backups: string[], now: () => number): void {
  const dir = credentialVaultDir(options.configRoot);
  const metadataFile = path.join(dir, "metadata.json");
  const secretsFile = path.join(dir, "secrets.json");
  if (!existsSync(metadataFile) && !existsSync(secretsFile)) return;
  const legacy = new SecretsVault({ configRoot: options.configRoot, box: options.box, now });
  if (legacy.list().length > 0) {
    const { entries } = legacy.exportSecretsForBackup();
    for (const entry of entries) {
      const id = `env:${entry.name}`;
      if (!isCredentialId(id)) continue;
      addImport(
        options.vault,
        {
          id,
          kind: "env",
          label: entry.name,
          secret: entry.value,
          ...(entry.env === true ? { env: true } : {}),
          meta: { legacy: "secrets-vault", category: entry.category },
        },
        result,
      );
    }
  }
  backupSecretsVault(options.configRoot, backups, now);
  result.sources.push("secrets-vault");
}

function importAccessVault(options: LegacyMigrationOptions, result: LegacyMigrationResult, backups: string[], now: () => number): void {
  const metadataFile = accessVaultMetadataPath(options.configRoot);
  const secretsFile = accessVaultSecretsPath(options.configRoot);
  if (!existsSync(metadataFile) && !existsSync(secretsFile)) return;
  const legacy = new AccessVault({ configRoot: options.configRoot, box: options.box, now });
  const { entries } = legacy.exportConnectionsForBackup();
  for (const entry of entries) {
    const id = entry.id;
    if (!isCredentialId(id)) continue;
    const secrets: Record<string, string> = {};
    if (typeof entry.password === "string" && entry.password) secrets.password = entry.password;
    if (typeof entry.privateKey === "string" && entry.privateKey) secrets.privateKey = entry.privateKey;
    if (typeof entry.passphrase === "string" && entry.passphrase) secrets.passphrase = entry.passphrase;
    const meta: Record<string, string | number | boolean> = {
      host: entry.host,
      port: entry.port,
      username: entry.username,
      protocol: entry.protocol,
      authMethod: entry.authMethod,
    };
    if (entry.notes) meta.notes = entry.notes;
    const ftp = entry.protocol === "ftp" || entry.protocol === "ftps";
    addImport(options.vault, { id, kind: ftp ? "ftp" : "ssh", label: entry.label, secret: JSON.stringify(secrets), meta }, result);
  }
  backupAccessVault(options.configRoot, backups, now);
  result.sources.push("access-vault");
}

function importRemoteVault(options: LegacyMigrationOptions, result: LegacyMigrationResult, backups: string[], now: () => number): void {
  const legacy = new RemoteVault({ baseAgentDir: options.agentDir, box: options.box, now });
  if (!existsSync(legacy.path)) return;
  for (const name of legacy.listSecretNames()) {
    const secret = legacy.getSecret(name);
    if (typeof secret !== "string") continue;
    const id = `remote:${name}`;
    if (!isCredentialId(id)) continue;
    addImport(options.vault, { id, kind: "remote_token", label: name, secret }, result);
  }
  backupLegacyFile(legacy.path, backups, now);
  result.sources.push("remote-secrets");
}

export function migrateLegacyVaults(options: LegacyMigrationOptions): LegacyMigrationResult {
  const now = options.now || (() => Date.now());
  const result: LegacyMigrationResult = { ok: true, imported: 0, skipped: 0, sources: [], backups: [] };
  const dir = credentialVaultDir(options.configRoot);
  let lockError: string | null = null;
  try {
    withFileLockSync(path.join(dir, "migration.json"), () => {
      try {
        importLegacySecretsVault(options, result, result.backups, now);
        importAccessVault(options, result, result.backups, now);
        importRemoteVault(options, result, result.backups, now);
        importAuthJson(options.agentDir, options.vault, result);
        importWebSearch(options.agentDir, options.vault, result);
        importMcp(options.agentDir, options.vault, result);
        writeJsonAtomic(
          path.join(dir, "migration.json"),
          {
            version: MIGRATION_MARKER_VERSION,
            doneAt: now(),
            imported: result.imported,
            skipped: result.skipped,
            sources: result.sources,
          },
          { mode: 0o600 },
        );
      } catch (error) {
        result.ok = false;
        result.error = error instanceof Error ? error.message : String(error);
      }
    });
  } catch (error) {
    lockError = error instanceof Error ? error.message : String(error);
  }
  if (lockError) {
    result.ok = false;
    result.error = result.error || lockError;
  }
  return result;
}

/** True when every credential in `auth.json`/`web-search.json`/`mcp.json` is also in the vault. */
export function plaintextCredentialSources(options: { agentDir: string; vault: CredentialVault }): {
  auth: string[];
  webSearch: string[];
  mcp: string[];
} {
  const out = { auth: [] as string[], webSearch: [] as string[], mcp: [] as string[] };
  const auth = readJsonObject(path.join(options.agentDir, "auth.json"));
  if (auth) {
    for (const [providerId, credential] of Object.entries(auth)) {
      if (!isPlainRecord(credential)) continue;
      const id = `provider:${providerId}`;
      const hasSecret =
        (credential.type === "api_key" && typeof credential.key === "string" && credential.key.length > 0) ||
        credential.type === "oauth";
      if (hasSecret && !options.vault.has(id)) out.auth.push(providerId);
    }
  }
  const search = readJsonObject(path.join(options.agentDir, "web-search.json"));
  if (search && isPlainRecord(search.providers)) {
    for (const [providerId, provider] of Object.entries(search.providers)) {
      if (!isPlainRecord(provider)) continue;
      if (typeof provider.apiKey === "string" && provider.apiKey.trim() && !options.vault.has(`search:${providerId}`)) {
        out.webSearch.push(providerId);
      }
    }
  }
  const mcp = readJsonObject(path.join(options.agentDir, "mcp.json"));
  if (mcp && isPlainRecord(mcp.mcpServers)) {
    for (const [name, server] of Object.entries(mcp.mcpServers)) {
      if (!isPlainRecord(server)) continue;
      const headers = isPlainRecord(server.headers) ? server.headers : {};
      const hasSecretHeader = Object.keys(headers).some((key) => SECRET_HEADER_RE.test(key));
      if ((server.auth !== undefined || hasSecretHeader) && !options.vault.has(`mcp:${name}`)) {
        out.mcp.push(name);
      }
    }
  }
  return out;
}
