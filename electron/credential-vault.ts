/**
 * Credential Vault — the single encrypted store for every Pi Nook credential
 * (providers, OAuth tokens, web search keys, MCP auth, env vars, SSH/FTP
 * connections, remote-access tokens).
 *
 * Layout under `<configRoot>/vault/` (dir 0700, files 0600, atomic):
 *   - `index.json`  — non-secret `CredentialMeta[]` (never holds a secret);
 *   - `secrets.enc` — ONE base64 ciphertext: safeStorage.encryptString() of
 *     `{ [id]: secret }`.
 *
 * Security invariants:
 *   - Encryption is delegated to an injected secret box; unavailable fails
 *     closed with `VAULT_UNAVAILABLE` and writes nothing (no plaintext fallback).
 *   - Secret values never appear in metadata, list/status/export-without-secrets
 *     results, errors or logs; `use(id, fn)` is the only read path.
 *   - Every mutation runs under a cross-process file lock (read-modify-write).
 *   - Pure Node (no Electron imports) so it is unit-testable with esbuild.
 */
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ensurePrivateDir, isPlainRecord, withFileLockSync, writeJsonAtomic, writeTextAtomic } from "./safe-json-store.ts";
import { VaultError, type VaultSecretBox } from "./secrets-vault.ts";

export const CREDENTIAL_SCHEMA_VERSION = 1 as const;
export const CREDENTIAL_MAX_ENTRIES = 1000;
export const CREDENTIAL_MAX_VALUE_CHARS = 32 * 1024;
export const CREDENTIAL_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const CREDENTIAL_MAX_LABEL_CHARS = 100;
export const CREDENTIAL_MAX_SCOPE_CHARS = 100;
export const CREDENTIAL_MAX_META_FIELDS = 24;
export const CREDENTIAL_MAX_META_VALUE_CHARS = 240;
export const CREDENTIAL_KINDS = [
  "provider_key",
  "oauth",
  "search_key",
  "mcp_auth",
  "env",
  "ssh",
  "ftp",
  "remote_token",
] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];
/** `provider:openai`, `search:brave`, `mcp:foo`, `env:API_KEY`, `remote:name`, `conn-abc123`. */
export const CREDENTIAL_ID_RE = /^[a-z][a-z0-9-]*(?::[A-Za-z0-9._:-]{1,120})?$/;
export const CREDENTIAL_ID_MAX_CHARS = 140;

export type CredentialMetaValue = string | number | boolean;
export type CredentialMetaBag = Record<string, CredentialMetaValue>;

export interface CredentialMeta {
  id: string;
  kind: CredentialKind;
  label: string;
  scope?: string;
  env?: boolean;
  meta?: CredentialMetaBag;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

export interface CredentialVaultOptions {
  configRoot: string;
  box: VaultSecretBox;
  now?: () => number;
}

export interface CredentialAddInput {
  id?: string;
  kind: CredentialKind | string;
  label: string;
  secret: string;
  meta?: unknown;
  env?: boolean;
  scope?: string;
}

export interface CredentialStatus {
  available: boolean;
  backend: string;
  count: number;
}

export interface CredentialBackup {
  version: 1;
  credentials: CredentialMeta[];
  secrets?: Record<string, string>;
}

function normalizeConfigRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) throw new VaultError("Vault config root is required", "EINVAL");
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new VaultError("Vault config root is invalid", "EINVAL");
  return path.resolve(raw);
}

export function credentialVaultDir(configRoot: string): string {
  return path.join(normalizeConfigRoot(configRoot), "vault");
}

export function credentialVaultIndexPath(configRoot: string): string {
  return path.join(credentialVaultDir(configRoot), "index.json");
}

export function credentialVaultSecretsPath(configRoot: string): string {
  return path.join(credentialVaultDir(configRoot), "secrets.enc");
}

export function isCredentialKind(value: unknown): value is CredentialKind {
  return typeof value === "string" && (CREDENTIAL_KINDS as readonly string[]).includes(value);
}

export function isCredentialId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= CREDENTIAL_ID_MAX_CHARS &&
    CREDENTIAL_ID_RE.test(value)
  );
}

function normalizeLabel(value: unknown): string {
  if (typeof value !== "string") throw new VaultError("Credential label must be a string", "EINVAL");
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new VaultError("Credential label contains control characters", "EINVAL");
  const label = value.trim();
  if (!label) throw new VaultError("Credential label is required", "EINVAL");
  if (label.length > CREDENTIAL_MAX_LABEL_CHARS) {
    throw new VaultError(`Credential label is too long (max ${CREDENTIAL_MAX_LABEL_CHARS} chars)`, "EINVAL");
  }
  return label;
}

function normalizeScope(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new VaultError("Credential scope must be a string", "EINVAL");
  const scope = value.trim();
  if (!scope) return undefined;
  if (scope.length > CREDENTIAL_MAX_SCOPE_CHARS) throw new VaultError("Credential scope is too long", "EINVAL");
  if (/[\u0000-\u001f\u007f]/.test(scope)) throw new VaultError("Credential scope contains control characters", "EINVAL");
  return scope;
}

function normalizeSecret(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new VaultError("Credential secret is required", "EINVAL");
  if (value.length > CREDENTIAL_MAX_VALUE_CHARS) {
    throw new VaultError(`Credential secret is too large (max ${CREDENTIAL_MAX_VALUE_CHARS} chars)`, "ETOOLARGE");
  }
  return value;
}

function sanitizeMeta(raw: unknown): CredentialMetaBag | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainRecord(raw)) throw new VaultError("Credential meta must be an object", "EINVAL");
  const out: CredentialMetaBag = {};
  let fields = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,40}$/.test(key)) continue;
    if (fields >= CREDENTIAL_MAX_META_FIELDS) break;
    if (typeof value === "string") {
      if (value.length > CREDENTIAL_MAX_META_VALUE_CHARS || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) continue;
      out[key] = value;
      fields += 1;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
      fields += 1;
    } else if (typeof value === "boolean") {
      out[key] = value;
      fields += 1;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function cloneMeta(entry: CredentialMeta): CredentialMeta {
  const out: CredentialMeta = {
    id: entry.id,
    kind: entry.kind,
    label: entry.label,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  if (entry.scope) out.scope = entry.scope;
  if (entry.env !== undefined) out.env = entry.env;
  if (entry.meta) out.meta = { ...entry.meta };
  if (entry.lastUsedAt !== undefined) out.lastUsedAt = entry.lastUsedAt;
  return out;
}

function parseMeta(raw: unknown): CredentialMeta | null {
  if (!isPlainRecord(raw)) return null;
  if (!isCredentialId(raw.id)) return null;
  if (!isCredentialKind(raw.kind)) return null;
  let label: string;
  try {
    label = normalizeLabel(raw.label);
  } catch {
    return null;
  }
  const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? Math.floor(raw.createdAt) : 0;
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? Math.floor(raw.updatedAt) : createdAt;
  const entry: CredentialMeta = { id: raw.id, kind: raw.kind, label, createdAt, updatedAt };
  try {
    const scope = normalizeScope(raw.scope);
    if (scope) entry.scope = scope;
  } catch {
    // drop invalid optional scope
  }
  if (typeof raw.env === "boolean") entry.env = raw.env;
  try {
    const meta = sanitizeMeta(raw.meta);
    if (meta) entry.meta = meta;
  } catch {
    // drop invalid optional meta
  }
  if (typeof raw.lastUsedAt === "number" && Number.isFinite(raw.lastUsedAt) && raw.lastUsedAt > 0) {
    entry.lastUsedAt = Math.floor(raw.lastUsedAt);
  }
  return entry;
}

function generatedId(kind: CredentialKind): string {
  const hex = randomBytes(6).toString("hex");
  if (kind === "ssh" || kind === "ftp") return `conn-${hex}`;
  const prefix: Record<CredentialKind, string> = {
    provider_key: "provider",
    oauth: "provider",
    search_key: "search",
    mcp_auth: "mcp",
    env: "env",
    ssh: "conn",
    ftp: "conn",
    remote_token: "remote",
  };
  return `${prefix[kind]}:${hex}`;
}

export class CredentialVault {
  readonly dir: string;
  readonly indexPath: string;
  readonly secretsPath: string;
  private readonly box: VaultSecretBox;
  private readonly now: () => number;

  constructor(options: CredentialVaultOptions) {
    this.dir = credentialVaultDir(options.configRoot);
    this.indexPath = credentialVaultIndexPath(options.configRoot);
    this.secretsPath = credentialVaultSecretsPath(options.configRoot);
    this.box = options.box;
    this.now = options.now || (() => Date.now());
  }

  available(): boolean {
    try {
      return Boolean(this.box.available());
    } catch {
      return false;
    }
  }

  backend(): string {
    return typeof this.box.backend === "string" && this.box.backend ? this.box.backend : "custom";
  }

  status(): CredentialStatus {
    return { available: this.available(), backend: this.backend(), count: this.readIndex().length };
  }

  list(filter: { kind?: CredentialKind } = {}): CredentialMeta[] {
    const metas = this.readIndex();
    const out = filter.kind ? metas.filter((entry) => entry.kind === filter.kind) : metas;
    return out.map(cloneMeta);
  }

  getMeta(id: string): CredentialMeta | null {
    const meta = this.readIndex().find((entry) => entry.id === id);
    return meta ? cloneMeta(meta) : null;
  }

  has(id: string): boolean {
    return this.readIndex().some((entry) => entry.id === id);
  }

  private assertAvailable(action: string): void {
    if (!this.available()) {
      throw new VaultError(`Credential vault is unavailable (safeStorage not ready); cannot ${action}`, "VAULT_UNAVAILABLE");
    }
  }

  private ensureDir(): void {
    if (existsSync(this.dir)) {
      let stat;
      try {
        stat = lstatSync(this.dir);
      } catch {
        throw new VaultError("Failed to inspect credential vault directory", "EIO");
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new VaultError("Credential vault directory is not a directory", "EIO");
      }
    } else {
      try {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      } catch {
        throw new VaultError("Failed to create credential vault directory", "EIO");
      }
    }
    try {
      ensurePrivateDir(this.dir, 0o700);
    } catch {
      throw new VaultError("Failed to secure credential vault directory", "EIO");
    }
  }

  private readIndex(): CredentialMeta[] {
    if (!existsSync(this.indexPath)) return [];
    let raw: unknown;
    try {
      const text = readFileSync(this.indexPath, "utf8");
      if (Buffer.byteLength(text, "utf8") > CREDENTIAL_MAX_FILE_BYTES) return [];
      raw = JSON.parse(text);
    } catch {
      return [];
    }
    if (!isPlainRecord(raw) || !Array.isArray(raw.credentials)) return [];
    const out: CredentialMeta[] = [];
    const seen = new Set<string>();
    for (const item of raw.credentials) {
      if (out.length >= CREDENTIAL_MAX_ENTRIES) break;
      const meta = parseMeta(item);
      if (!meta || seen.has(meta.id)) continue;
      seen.add(meta.id);
      out.push(meta);
    }
    return out;
  }

  private readSecrets(): Record<string, string> {
    if (!existsSync(this.secretsPath)) return {};
    if (!this.available()) {
      throw new VaultError("Credential vault is unavailable (safeStorage not ready); credentials cannot be read", "VAULT_UNAVAILABLE");
    }
    let text: string;
    try {
      text = readFileSync(this.secretsPath, "utf8").trim();
    } catch {
      throw new VaultError("Failed to read credential vault", "EIO");
    }
    if (!text) return {};
    if (text.length > CREDENTIAL_MAX_FILE_BYTES) throw new VaultError("Credential vault storage is too large", "ETOOLARGE");
    let plain: string;
    try {
      plain = this.box.decrypt(text);
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError("Failed to decrypt credential vault", "VAULT_ERROR");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(plain);
    } catch {
      throw new VaultError("Credential vault secrets are corrupt", "VAULT_ERROR");
    }
    if (!isPlainRecord(parsed)) throw new VaultError("Credential vault secrets are corrupt", "VAULT_ERROR");
    const out: Record<string, string> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[id] = value;
    }
    return out;
  }

  private writeAll(metas: CredentialMeta[], secrets: Record<string, string>): void {
    const cleaned: Record<string, string> = {};
    for (const meta of metas) {
      const secret = secrets[meta.id];
      if (typeof secret !== "string") continue;
      cleaned[meta.id] = secret;
    }
    let cipher: string;
    try {
      cipher = this.box.encrypt(JSON.stringify(cleaned));
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError("Failed to encrypt credential vault", "VAULT_ERROR");
    }
    if (Buffer.byteLength(cipher, "utf8") > CREDENTIAL_MAX_FILE_BYTES) {
      throw new VaultError(`Credential vault storage would exceed the ${CREDENTIAL_MAX_FILE_BYTES} byte file limit`, "ETOOLARGE");
    }
    const indexText = JSON.stringify({ version: CREDENTIAL_SCHEMA_VERSION, credentials: metas.map(cloneMeta) }, null, 2) + "\n";
    if (Buffer.byteLength(indexText, "utf8") > CREDENTIAL_MAX_FILE_BYTES) {
      throw new VaultError(`Credential vault index would exceed the ${CREDENTIAL_MAX_FILE_BYTES} byte file limit`, "ETOOLARGE");
    }
    this.ensureDir();
    try {
      writeTextAtomic(this.secretsPath, `${cipher}\n`, { mode: 0o600, ensureDir: false });
      writeJsonAtomic(this.indexPath, { version: CREDENTIAL_SCHEMA_VERSION, credentials: metas.map(cloneMeta) }, { mode: 0o600 });
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError("Failed to write credential vault", "EIO");
    }
  }

  private mutate<T>(fn: (metas: CredentialMeta[], secrets: Record<string, string>) => T): T {
    this.ensureDir();
    return withFileLockSync(this.indexPath, () => {
      const metas = this.readIndex();
      const secrets = this.readSecrets();
      const result = fn(metas, secrets);
      this.writeAll(metas, secrets);
      return result;
    });
  }

  add(input: CredentialAddInput): CredentialMeta {
    this.assertAvailable("store credentials");
    if (!isPlainRecord(input)) throw new VaultError("Credential input must be an object", "EINVAL");
    const kind = input.kind;
    if (!isCredentialKind(kind)) {
      throw new VaultError(`Invalid credential kind (expected ${CREDENTIAL_KINDS.join(", ")})`, "EINVAL");
    }
    const label = normalizeLabel(input.label);
    const secret = normalizeSecret(input.secret);
    const scope = normalizeScope(input.scope);
    const meta = sanitizeMeta(input.meta);
    if (input.env !== undefined && typeof input.env !== "boolean") throw new VaultError("Credential env flag must be a boolean", "EINVAL");
    const id = input.id === undefined ? generatedId(kind) : input.id;
    if (!isCredentialId(id)) throw new VaultError("Invalid credential id", "EINVAL");
    const now = this.now();
    return this.mutate((metas, secrets) => {
      if (metas.some((entry) => entry.id === id)) throw new VaultError("Credential id already exists", "EINVAL");
      if (metas.length >= CREDENTIAL_MAX_ENTRIES) {
        throw new VaultError(`Credential vault is full (max ${CREDENTIAL_MAX_ENTRIES} entries)`, "EFULL");
      }
      const entry: CredentialMeta = { id, kind, label, createdAt: now, updatedAt: now };
      if (scope) entry.scope = scope;
      if (input.env === true) entry.env = true;
      if (meta) entry.meta = meta;
      metas.push(entry);
      secrets[id] = secret;
      return cloneMeta(entry);
    });
  }

  update(id: string, patch: Partial<Pick<CredentialMeta, "label" | "meta" | "env">>): CredentialMeta {
    if (!isCredentialId(id)) throw new VaultError("Invalid credential id", "EINVAL");
    if (!isPlainRecord(patch)) throw new VaultError("Credential update must be an object", "EINVAL");
    const nextLabel = patch.label !== undefined ? normalizeLabel(patch.label) : undefined;
    const nextMeta = patch.meta !== undefined ? sanitizeMeta(patch.meta) : undefined;
    if (patch.env !== undefined && typeof patch.env !== "boolean") throw new VaultError("Credential env flag must be a boolean", "EINVAL");
    return this.mutate((metas) => {
      const entry = metas.find((item) => item.id === id);
      if (!entry) throw new VaultError("Credential not found", "ENOENT");
      if (nextLabel !== undefined) entry.label = nextLabel;
      if (patch.meta !== undefined) {
        if (nextMeta) entry.meta = nextMeta;
        else delete entry.meta;
      }
      if (patch.env !== undefined) {
        if (patch.env) entry.env = true;
        else delete entry.env;
      }
      entry.updatedAt = this.now();
      return cloneMeta(entry);
    });
  }

  rotate(id: string, secret: string): CredentialMeta {
    this.assertAvailable("rotate credentials");
    if (!isCredentialId(id)) throw new VaultError("Invalid credential id", "EINVAL");
    const next = normalizeSecret(secret);
    return this.mutate((metas, secrets) => {
      const entry = metas.find((item) => item.id === id);
      if (!entry) throw new VaultError("Credential not found", "ENOENT");
      secrets[id] = next;
      entry.updatedAt = this.now();
      return cloneMeta(entry);
    });
  }

  remove(id: string): { removed: boolean } {
    if (!isCredentialId(id)) throw new VaultError("Invalid credential id", "EINVAL");
    return this.mutate((metas, secrets) => {
      const index = metas.findIndex((entry) => entry.id === id);
      if (index < 0) return { removed: false };
      metas.splice(index, 1);
      delete secrets[id];
      return { removed: true };
    });
  }

  /**
   * The only read path: marks `lastUsedAt` and hands the secret to `fn`.
   * Callers must not keep the value beyond the callback (never send it to the
   * renderer or write it to logs).
   */
  use<T>(id: string, fn: (secret: string) => T): T {
    this.assertAvailable("read credentials");
    if (!isCredentialId(id)) throw new VaultError("Invalid credential id", "EINVAL");
    return this.mutate((metas, secrets) => {
      const entry = metas.find((item) => item.id === id);
      if (!entry) throw new VaultError("Credential not found", "ENOENT");
      const secret = secrets[id];
      if (typeof secret !== "string") throw new VaultError("Credential secret is missing", "ENOENT");
      entry.lastUsedAt = this.now();
      const result = fn(secret);
      if (result && typeof (result as { then?: unknown }).then === "function") {
        throw new VaultError("CredentialVault.use callback must be synchronous", "EINVAL");
      }
      return result;
    });
  }

  exportForBackup(opts: { includeSecrets?: boolean } = {}): CredentialBackup {
    const metas = this.readIndex();
    const out: CredentialBackup = { version: 1, credentials: metas.map(cloneMeta) };
    if (opts.includeSecrets === true) {
      this.assertAvailable("export credentials");
      const secrets = this.readSecrets();
      const kept: Record<string, string> = {};
      for (const meta of metas) {
        if (typeof secrets[meta.id] === "string") kept[meta.id] = secrets[meta.id];
      }
      out.secrets = kept;
    }
    return out;
  }

  /** Raw secret for main-only materializers (auth.json). Prefer `use()` for anything else. */
  revealForMaterialize(id: string): string {
    this.assertAvailable("read credentials");
    if (!isCredentialId(id)) throw new VaultError("Invalid credential id", "EINVAL");
    const secrets = this.readSecrets();
    const secret = secrets[id];
    if (typeof secret !== "string") throw new VaultError("Credential not found", "ENOENT");
    return secret;
  }
}
