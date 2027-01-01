/**
 * SSH & FTP Access Vault backend for Pi Nook.
 *
 * Pure Node (no Electron imports) so it can be unit-tested with esbuild and
 * reused from the main process. Storage lives under `<configRoot>/access-vault/`:
 *   - `metadata.json` (0600, atomic) — non-secret connection metadata only;
 *   - `secrets.json`  (0600, atomic) — base64 ciphertext entries keyed by
 *     connection id and secret field (`password`, `privateKey`, `passphrase`).
 *
 * Security invariants:
 *   - Encryption is delegated to an injected secret box (`available`,
 *     `encrypt`, `decrypt`). Main wires Electron `safeStorage`; unavailable
 *     fails closed with `VAULT_UNAVAILABLE` — there is NO plaintext fallback.
 *   - Stored passwords, private keys and passphrases never appear in metadata,
 *     list/status results, errors or logs, and never leave the main process
 *     except main-only clipboard writes and explicit passphrase-encrypted
 *     backups. There is no get/reveal/resolve API.
 *   - The vault directory is 0700; files are written atomically at 0600 using
 *     same-dir temp + fsync + rename + dir fsync (temp only ever holds
 *     ciphertext/metadata).
 *   - Corrupt/oversized files fall back safely (never crash the app).
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { containsSecretPattern } from "../agent/extensions/ui/secret-redaction.ts";

export const ACCESS_VAULT_SCHEMA_VERSION = 1;
export const ACCESS_MAX_CONNECTIONS = 200;
export const ACCESS_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const ACCESS_MAX_PASSWORD_CHARS = 4096;
export const ACCESS_MAX_PRIVATE_KEY_CHARS = 32 * 1024;
export const ACCESS_MAX_PASSPHRASE_CHARS = 4096;
export const ACCESS_MAX_CIPHER_CHARS = 512 * 1024;
export const ACCESS_MAX_LABEL_CHARS = 80;
export const ACCESS_MAX_HOST_CHARS = 253;
export const ACCESS_MAX_USERNAME_CHARS = 128;
export const ACCESS_MAX_NOTES_CHARS = 240;
export const ACCESS_ID_RE = /^conn-[a-z0-9]{8,32}$/;
export const ACCESS_PROTOCOLS = ["ssh", "sftp", "ftp", "ftps"] as const;
export const ACCESS_AUTH_METHODS = ["password", "privateKey", "agent"] as const;
export const ACCESS_SECRET_FIELDS = ["password", "privateKey", "passphrase"] as const;
export const ACCESS_DEFAULT_PORTS: Record<AccessProtocol, number> = {
  ssh: 22,
  sftp: 22,
  ftp: 21,
  ftps: 21,
};

export type AccessProtocol = (typeof ACCESS_PROTOCOLS)[number];
export type AccessAuthMethod = (typeof ACCESS_AUTH_METHODS)[number];
export type AccessSecretField = (typeof ACCESS_SECRET_FIELDS)[number];

export type AccessVaultErrorCode =
  | "EINVAL"
  | "ENOENT"
  | "EFULL"
  | "ETOOLARGE"
  | "ESECRET"
  | "VAULT_UNAVAILABLE"
  | "VAULT_ERROR"
  | "EIO";

export class AccessVaultError extends Error {
  code: AccessVaultErrorCode;

  constructor(message: string, code: AccessVaultErrorCode = "EINVAL") {
    super(message);
    this.name = "AccessVaultError";
    this.code = code;
  }
}

export interface AccessVaultSecretBox {
  backend?: string;
  available(): boolean;
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface AccessConnectionMetadata {
  id: string;
  protocol: AccessProtocol;
  label: string;
  host: string;
  port: number;
  username: string;
  authMethod: AccessAuthMethod;
  notes?: string;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPassphrase: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AccessVaultStatus {
  available: boolean;
  backend: string;
  count: number;
  maxConnections: number;
  path: string;
}

export interface AccessConnectionInput {
  id?: unknown;
  protocol?: unknown;
  label?: unknown;
  host?: unknown;
  port?: unknown;
  username?: unknown;
  authMethod?: unknown;
  notes?: unknown;
  password?: unknown;
  privateKey?: unknown;
  passphrase?: unknown;
}

export interface AccessDeleteResult {
  deleted: boolean;
  id: string;
}

export interface AccessCopyResult {
  ok: boolean;
}

export interface AccessVaultClipboardLike {
  writeText(text: string): void;
}

export interface AccessBackupConnectionEntry {
  id?: string;
  protocol: AccessProtocol;
  label: string;
  host: string;
  port: number;
  username: string;
  authMethod: AccessAuthMethod;
  notes?: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface AccessImportResult {
  imported: number;
  skipped: number;
  total: number;
}

interface StoredMetadataFile {
  version: 1;
  connections: AccessConnectionMetadata[];
}

interface StoredSecretEntry {
  ciphertext: string;
  updatedAt: number;
}

type StoredConnectionSecrets = Partial<Record<AccessSecretField, StoredSecretEntry>>;

interface StoredSecretsFile {
  version: 1;
  entries: Record<string, StoredConnectionSecrets>;
}

interface AccessVaultState {
  metadata: AccessConnectionMetadata[];
  ciphertexts: Record<string, StoredConnectionSecrets>;
}

/**
 * Adapt Electron safeStorage to AccessVaultSecretBox without importing
 * Electron. Availability is checked on every call; unavailable never falls
 * back to plaintext.
 */
export function createAccessVaultSecretBox(safeStorage: SafeStorageLike): AccessVaultSecretBox {
  const backend = "electron-safeStorage";
  const available = (): boolean => {
    try {
      return Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === "function" && safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  };
  return {
    backend,
    available,
    encrypt(plain: string): string {
      if (!available()) throw new AccessVaultError("Electron safeStorage is unavailable; credentials cannot be stored", "VAULT_UNAVAILABLE");
      try {
        const encrypted = safeStorage.encryptString(plain);
        if (!encrypted || encrypted.length === 0) throw new Error("empty ciphertext");
        return Buffer.from(encrypted).toString("base64");
      } catch (error) {
        if (error instanceof AccessVaultError) throw error;
        throw new AccessVaultError("Failed to encrypt credential", "VAULT_ERROR");
      }
    },
    decrypt(cipher: string): string {
      if (!available()) throw new AccessVaultError("Electron safeStorage is unavailable; credentials cannot be read", "VAULT_UNAVAILABLE");
      try {
        const buffer = Buffer.from(String(cipher || ""), "base64");
        if (buffer.length === 0) throw new Error("empty ciphertext");
        return safeStorage.decryptString(buffer);
      } catch (error) {
        if (error instanceof AccessVaultError) throw error;
        throw new AccessVaultError("Failed to decrypt credential", "VAULT_ERROR");
      }
    },
  };
}

export function containsAccessSecretPattern(value: string): boolean {
  return containsSecretPattern(value);
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeConfigRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) throw new AccessVaultError("Access vault config root is required", "EINVAL");
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new AccessVaultError("Access vault config root is invalid", "EINVAL");
  return path.resolve(raw);
}

export function accessVaultDir(configRoot: string): string {
  return path.join(normalizeConfigRoot(configRoot), "access-vault");
}

export function accessVaultMetadataPath(configRoot: string): string {
  return path.join(accessVaultDir(configRoot), "metadata.json");
}

export function accessVaultSecretsPath(configRoot: string): string {
  return path.join(accessVaultDir(configRoot), "secrets.json");
}

function ensureAccessVaultDir(dir: string): string {
  if (existsSync(dir)) {
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new AccessVaultError("Access vault directory is not a directory", "VAULT_ERROR");
    } catch (error) {
      if (error instanceof AccessVaultError) throw error;
      throw new AccessVaultError("Failed to inspect access vault directory", "VAULT_ERROR");
    }
  } else {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch {
      throw new AccessVaultError("Failed to create access vault directory", "VAULT_ERROR");
    }
  }
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  return dir;
}

function writeAtomic(dir: string, file: string, content: string, mode = 0o600): void {
  ensureAccessVaultDir(dir);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, "wx", mode);
    writeSync(fd, content, null, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    try {
      chmodSync(tmp, mode);
    } catch {
      // best effort
    }
    renameSync(tmp, file);
    try {
      chmodSync(file, mode);
    } catch {
      // best effort
    }
    try {
      const dfd = openSync(dir, "r");
      fsyncSync(dfd);
      closeSync(dfd);
    } catch {
      // dir fsync best effort
    }
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore cleanup failure
      }
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    if (error instanceof AccessVaultError) throw error;
    throw new AccessVaultError("Failed to write access vault storage", "VAULT_ERROR");
  }
}

function readBoundedJson(file: string, maxBytes: number): unknown | null {
  try {
    if (!existsSync(file)) return null;
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes || stat.size === 0) return null;
    let raw = readFileSync(file, "utf8");
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
    if (!raw.trim()) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isProtocol(value: unknown): value is AccessProtocol {
  return typeof value === "string" && (ACCESS_PROTOCOLS as readonly string[]).includes(value);
}

function isSecretField(value: unknown): value is AccessSecretField {
  return typeof value === "string" && (ACCESS_SECRET_FIELDS as readonly string[]).includes(value);
}

function authMethodAllowed(protocol: AccessProtocol, method: AccessAuthMethod): boolean {
  if (protocol === "ftp" || protocol === "ftps") return method === "password";
  return method === "password" || method === "privateKey" || method === "agent";
}

function normalizeId(value: unknown): string {
  if (typeof value !== "string" || !ACCESS_ID_RE.test(value.trim())) throw new AccessVaultError("Invalid connection id", "EINVAL");
  return value.trim();
}

function normalizeProtocol(value: unknown, fallback?: AccessProtocol): AccessProtocol {
  if (value === undefined) {
    if (fallback) return fallback;
    throw new AccessVaultError("Connection protocol is required", "EINVAL");
  }
  if (!isProtocol(value)) {
    throw new AccessVaultError(`Invalid protocol (expected ${ACCESS_PROTOCOLS.join(", ")})`, "EINVAL");
  }
  return value;
}

function normalizeAuthMethod(protocol: AccessProtocol, value: unknown, fallback?: AccessAuthMethod): AccessAuthMethod {
  if (value === undefined) {
    if (fallback && authMethodAllowed(protocol, fallback)) return fallback;
    return "password";
  }
  if (typeof value !== "string" || !(ACCESS_AUTH_METHODS as readonly string[]).includes(value)) {
    throw new AccessVaultError(`Invalid authentication method (expected ${ACCESS_AUTH_METHODS.join(", ")})`, "EINVAL");
  }
  const method = value as AccessAuthMethod;
  if (!authMethodAllowed(protocol, method)) {
    throw new AccessVaultError("FTP and FTPS connections support password authentication only", "EINVAL");
  }
  return method;
}

function normalizeLabel(value: unknown, fallback?: string): string {
  if (value === undefined) {
    if (fallback) return fallback;
    throw new AccessVaultError("Connection label is required", "EINVAL");
  }
  if (typeof value !== "string") throw new AccessVaultError("Connection label must be a string", "EINVAL");
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new AccessVaultError("Connection label contains control characters", "EINVAL");
  const label = value.replace(/\s+/g, " ").trim();
  if (!label) throw new AccessVaultError("Connection label is required", "EINVAL");
  if (label.length > ACCESS_MAX_LABEL_CHARS) {
    throw new AccessVaultError(`Connection label is too long (max ${ACCESS_MAX_LABEL_CHARS} chars)`, "EINVAL");
  }
  if (containsAccessSecretPattern(label)) throw new AccessVaultError("Connection label must not contain credentials or secret values", "ESECRET");
  return label;
}

function normalizeHost(value: unknown, fallback?: string): string {
  if (value === undefined) {
    if (fallback) return fallback;
    throw new AccessVaultError("Host is required", "EINVAL");
  }
  if (typeof value !== "string") throw new AccessVaultError("Host must be a string", "EINVAL");
  const host = value.trim();
  if (!host) throw new AccessVaultError("Host is required", "EINVAL");
  if (host.length > ACCESS_MAX_HOST_CHARS) {
    throw new AccessVaultError(`Host is too long (max ${ACCESS_MAX_HOST_CHARS} chars)`, "EINVAL");
  }
  if (/[\s\u0000-\u001f\u007f/\\@?#]/.test(host) || host.includes("://")) {
    throw new AccessVaultError("Host must not contain whitespace, control characters, slashes or an @ sign", "EINVAL");
  }
  if (containsAccessSecretPattern(host)) throw new AccessVaultError("Host must not contain credentials or secret values", "ESECRET");
  return host;
}

function normalizePort(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new AccessVaultError("Port must be an integer between 1 and 65535", "EINVAL");
  }
  return value;
}

function normalizeUsername(value: unknown, fallback?: string): string {
  if (value === undefined) {
    if (fallback) return fallback;
    throw new AccessVaultError("Username is required", "EINVAL");
  }
  if (typeof value !== "string") throw new AccessVaultError("Username must be a string", "EINVAL");
  const username = value.trim();
  if (!username) throw new AccessVaultError("Username is required", "EINVAL");
  if (username.length > ACCESS_MAX_USERNAME_CHARS) {
    throw new AccessVaultError(`Username is too long (max ${ACCESS_MAX_USERNAME_CHARS} chars)`, "EINVAL");
  }
  if (/[\s\u0000-\u001f\u007f]/.test(username)) {
    throw new AccessVaultError("Username must not contain whitespace or control characters", "EINVAL");
  }
  if (containsAccessSecretPattern(username)) throw new AccessVaultError("Username must not contain credentials or secret values", "ESECRET");
  return username;
}

function normalizeNotes(value: unknown, fallback?: string): string | undefined {
  if (value === undefined) return fallback;
  if (value === null) return undefined;
  if (typeof value !== "string") throw new AccessVaultError("Notes must be a string", "EINVAL");
  if (value.includes("\0")) throw new AccessVaultError("Notes contain invalid characters", "EINVAL");
  const notes = value.replace(/\s+/g, " ").trim();
  if (!notes) return undefined;
  if (notes.length > ACCESS_MAX_NOTES_CHARS) {
    throw new AccessVaultError(`Notes are too long (max ${ACCESS_MAX_NOTES_CHARS} chars)`, "EINVAL");
  }
  if (containsAccessSecretPattern(notes)) throw new AccessVaultError("Notes must not contain credentials or secret values", "ESECRET");
  return notes;
}

function normalizeSecretValue(value: unknown, field: AccessSecretField): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new AccessVaultError(`${secretFieldLabel(field)} must be a string`, "EINVAL");
  const max =
    field === "privateKey" ? ACCESS_MAX_PRIVATE_KEY_CHARS : field === "passphrase" ? ACCESS_MAX_PASSPHRASE_CHARS : ACCESS_MAX_PASSWORD_CHARS;
  if (value.length > max) {
    throw new AccessVaultError(`${secretFieldLabel(field)} is too long (max ${max} chars)`, "EINVAL");
  }
  if (value.includes("\0")) throw new AccessVaultError(`${secretFieldLabel(field)} contains invalid characters`, "EINVAL");
  return value;
}

function secretFieldLabel(field: AccessSecretField): string {
  if (field === "privateKey") return "Private key";
  if (field === "passphrase") return "Passphrase";
  return "Password";
}

function normalizeSecretField(value: unknown): AccessSecretField {
  if (!isSecretField(value)) throw new AccessVaultError("Invalid secret field", "EINVAL");
  return value;
}

function normalizeTimestamp(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function normalizeOptionalTimestamp(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new AccessVaultError(`Invalid ${label} timestamp`, "EINVAL");
  }
  return Math.floor(value);
}

function cloneMetadata(entry: AccessConnectionMetadata): AccessConnectionMetadata {
  const out: AccessConnectionMetadata = {
    id: entry.id,
    protocol: entry.protocol,
    label: entry.label,
    host: entry.host,
    port: entry.port,
    username: entry.username,
    authMethod: entry.authMethod,
    hasPassword: entry.hasPassword,
    hasPrivateKey: entry.hasPrivateKey,
    hasPassphrase: entry.hasPassphrase,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  if (entry.notes) out.notes = entry.notes;
  return out;
}

function isCipherString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= ACCESS_MAX_CIPHER_CHARS && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function secretFieldsForAuth(method: AccessAuthMethod): AccessSecretField[] {
  if (method === "password") return ["password"];
  if (method === "privateKey") return ["privateKey", "passphrase"];
  return [];
}

function parseMetadataEntries(raw: unknown): AccessConnectionMetadata[] {
  if (!isPlainObject(raw) || raw.version !== ACCESS_VAULT_SCHEMA_VERSION || !Array.isArray(raw.connections)) return [];
  const out: AccessConnectionMetadata[] = [];
  const seenIds = new Set<string>();
  for (const item of raw.connections) {
    if (out.length >= ACCESS_MAX_CONNECTIONS) break;
    if (!isPlainObject(item)) continue;
    if (typeof item.id !== "string" || !ACCESS_ID_RE.test(item.id) || seenIds.has(item.id)) continue;
    if (!isProtocol(item.protocol)) continue;
    if (typeof item.label !== "string" || !item.label.trim() || item.label.length > ACCESS_MAX_LABEL_CHARS) continue;
    if (/[\u0000-\u001f\u007f]/.test(item.label) || containsAccessSecretPattern(item.label)) continue;
    if (typeof item.host !== "string" || !item.host.trim() || item.host.length > ACCESS_MAX_HOST_CHARS) continue;
    if (/[\s\u0000-\u001f\u007f/\\@?#]/.test(item.host) || item.host.includes("://") || containsAccessSecretPattern(item.host)) continue;
    if (typeof item.port !== "number" || !Number.isInteger(item.port) || item.port < 1 || item.port > 65535) continue;
    if (typeof item.username !== "string" || !item.username.trim() || item.username.length > ACCESS_MAX_USERNAME_CHARS) continue;
    if (/[\s\u0000-\u001f\u007f]/.test(item.username) || containsAccessSecretPattern(item.username)) continue;
    if (typeof item.authMethod !== "string" || !authMethodAllowed(item.protocol, item.authMethod as AccessAuthMethod)) continue;
    let notes: string | undefined;
    if (item.notes !== undefined) {
      if (typeof item.notes !== "string" || item.notes.length > ACCESS_MAX_NOTES_CHARS) continue;
      if (item.notes.includes("\0") || containsAccessSecretPattern(item.notes)) continue;
      const trimmed = item.notes.trim();
      if (trimmed) notes = trimmed;
    }
    const authMethod = item.authMethod as AccessAuthMethod;
    const allowed = secretFieldsForAuth(authMethod);
    const createdAt = normalizeTimestamp(item.createdAt, 0);
    const updatedAt = normalizeTimestamp(item.updatedAt, createdAt);
    const entry: AccessConnectionMetadata = {
      id: item.id,
      protocol: item.protocol,
      label: item.label,
      host: item.host,
      port: item.port,
      username: item.username,
      authMethod,
      hasPassword: allowed.includes("password") && item.hasPassword === true,
      hasPrivateKey: allowed.includes("privateKey") && item.hasPrivateKey === true,
      hasPassphrase: allowed.includes("passphrase") && item.hasPassphrase === true,
      createdAt,
      updatedAt,
    };
    if (notes) entry.notes = notes;
    seenIds.add(item.id);
    out.push(entry);
  }
  return out;
}

function parseCipherEntries(raw: unknown): Record<string, StoredConnectionSecrets> {
  const out: Record<string, StoredConnectionSecrets> = {};
  if (!isPlainObject(raw) || raw.version !== ACCESS_VAULT_SCHEMA_VERSION || !isPlainObject(raw.entries)) return out;
  let count = 0;
  for (const [id, entry] of Object.entries(raw.entries)) {
    if (count >= ACCESS_MAX_CONNECTIONS) break;
    if (!ACCESS_ID_RE.test(id) || !isPlainObject(entry)) continue;
    const normalized: StoredConnectionSecrets = {};
    let hasAny = false;
    for (const field of ACCESS_SECRET_FIELDS) {
      const value = entry[field];
      if (!isPlainObject(value) || !isCipherString(value.ciphertext)) continue;
      normalized[field] = { ciphertext: value.ciphertext, updatedAt: normalizeTimestamp(value.updatedAt, 0) };
      hasAny = true;
    }
    if (!hasAny) continue;
    out[id] = normalized;
    count += 1;
  }
  return out;
}

function reconcileState(metadata: AccessConnectionMetadata[], ciphertexts: Record<string, StoredConnectionSecrets>): AccessVaultState {
  const reconciled: AccessConnectionMetadata[] = [];
  const keptCiphertexts: Record<string, StoredConnectionSecrets> = {};
  for (const entry of metadata) {
    const stored = ciphertexts[entry.id] || {};
    const allowed = secretFieldsForAuth(entry.authMethod);
    const next: AccessConnectionMetadata = {
      ...entry,
      hasPassword: allowed.includes("password") && Boolean(stored.password),
      hasPrivateKey: allowed.includes("privateKey") && Boolean(stored.privateKey),
      hasPassphrase: allowed.includes("passphrase") && Boolean(stored.passphrase),
    };
    reconciled.push(next);
    const filtered: StoredConnectionSecrets = {};
    for (const field of allowed) {
      if (stored[field]) filtered[field] = stored[field];
    }
    if (Object.keys(filtered).length > 0) keptCiphertexts[entry.id] = filtered;
  }
  return { metadata: reconciled, ciphertexts: keptCiphertexts };
}

export interface AccessVaultOptions {
  configRoot: string;
  box: AccessVaultSecretBox;
  now?: () => number;
}

export class AccessVault {
  readonly dir: string;
  readonly metadataPath: string;
  readonly secretsPath: string;
  private readonly box: AccessVaultSecretBox;
  private readonly now: () => number;

  constructor(options: AccessVaultOptions) {
    this.dir = accessVaultDir(options.configRoot);
    this.metadataPath = accessVaultMetadataPath(options.configRoot);
    this.secretsPath = accessVaultSecretsPath(options.configRoot);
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

  private readState(): AccessVaultState {
    const metadata = parseMetadataEntries(readBoundedJson(this.metadataPath, ACCESS_MAX_FILE_BYTES));
    const ciphertexts = parseCipherEntries(readBoundedJson(this.secretsPath, ACCESS_MAX_FILE_BYTES));
    return reconcileState(metadata, ciphertexts);
  }

  private writeState(state: AccessVaultState): void {
    const cipherFile: StoredSecretsFile = { version: ACCESS_VAULT_SCHEMA_VERSION, entries: state.ciphertexts };
    const metaFile: StoredMetadataFile = {
      version: ACCESS_VAULT_SCHEMA_VERSION,
      connections: state.metadata.map(cloneMetadata),
    };
    const secretsText = `${JSON.stringify(cipherFile, null, 2)}\n`;
    const metadataText = `${JSON.stringify(metaFile, null, 2)}\n`;
    // Project the exact serialized bytes before touching disk. Exceeding the
    // read cap would make readBoundedJson treat the vault as empty on the next
    // read, silently dropping all stored connection credentials.
    if (Buffer.byteLength(secretsText, "utf8") > ACCESS_MAX_FILE_BYTES) {
      throw new AccessVaultError(`Access vault storage would exceed the ${ACCESS_MAX_FILE_BYTES} byte file limit`, "ETOOLARGE");
    }
    if (Buffer.byteLength(metadataText, "utf8") > ACCESS_MAX_FILE_BYTES) {
      throw new AccessVaultError(`Access vault metadata would exceed the ${ACCESS_MAX_FILE_BYTES} byte file limit`, "ETOOLARGE");
    }
    // Secrets first, metadata second: a crash between writes reconciles safely.
    writeAtomic(this.dir, this.secretsPath, secretsText, 0o600);
    writeAtomic(this.dir, this.metadataPath, metadataText, 0o600);
  }

  private encryptValue(plain: string): string {
    if (!this.available()) {
      throw new AccessVaultError("Access vault is unavailable (safeStorage not ready); credentials cannot be stored", "VAULT_UNAVAILABLE");
    }
    let ciphertext: string;
    try {
      ciphertext = this.box.encrypt(plain);
    } catch (error) {
      if (error instanceof AccessVaultError) throw error;
      throw new AccessVaultError("Failed to encrypt credential", "VAULT_ERROR");
    }
    if (!isCipherString(ciphertext)) {
      throw new AccessVaultError("Secret box returned invalid ciphertext", "VAULT_ERROR");
    }
    if (ciphertext === plain || (plain.length >= 4 && ciphertext.includes(plain))) {
      throw new AccessVaultError("Secret box returned unsafe ciphertext", "VAULT_ERROR");
    }
    return ciphertext;
  }

  private decryptValue(ciphertext: string): string {
    if (!this.available()) {
      throw new AccessVaultError("Access vault is unavailable (safeStorage not ready); credentials cannot be read", "VAULT_UNAVAILABLE");
    }
    try {
      const plain = this.box.decrypt(ciphertext);
      if (typeof plain !== "string") throw new Error("invalid plaintext");
      return plain;
    } catch (error) {
      if (error instanceof AccessVaultError) throw error;
      throw new AccessVaultError("Failed to decrypt credential", "VAULT_ERROR");
    }
  }

  status(): AccessVaultStatus {
    const available = this.available();
    const state = this.readState();
    return {
      available,
      backend: this.backend(),
      count: state.metadata.length,
      maxConnections: ACCESS_MAX_CONNECTIONS,
      path: this.dir,
    };
  }

  list(): AccessConnectionMetadata[] {
    const state = this.readState();
    return state.metadata
      .map(cloneMetadata)
      .sort((a, b) => a.label.localeCompare(b.label) || a.host.localeCompare(b.host) || a.id.localeCompare(b.id));
  }

  getMetadata(id: unknown): AccessConnectionMetadata | null {
    if (typeof id !== "string" || !ACCESS_ID_RE.test(id)) return null;
    const entry = this.readState().metadata.find((item) => item.id === id);
    return entry ? cloneMetadata(entry) : null;
  }

  saveConnection(input: AccessConnectionInput): AccessConnectionMetadata {
    if (!isPlainObject(input)) throw new AccessVaultError("Connection input must be an object", "EINVAL");
    const allowed = new Set([
      "id",
      "protocol",
      "label",
      "host",
      "port",
      "username",
      "authMethod",
      "notes",
      "password",
      "privateKey",
      "passphrase",
    ]);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) throw new AccessVaultError("Unknown connection field", "EINVAL");
    }
    if (!this.available()) {
      throw new AccessVaultError("Access vault is unavailable (safeStorage not ready); credentials cannot be stored", "VAULT_UNAVAILABLE");
    }
    const state = this.readState();
    const existingId = input.id === undefined || input.id === null || input.id === "" ? null : normalizeId(input.id);
    let existing: AccessConnectionMetadata | undefined;
    if (existingId) {
      existing = state.metadata.find((entry) => entry.id === existingId);
      if (!existing) throw new AccessVaultError("Connection not found", "ENOENT");
    }
    const now = Math.floor(this.now());
    const protocol = normalizeProtocol(input.protocol, existing?.protocol);
    const label = normalizeLabel(input.label, existing?.label);
    const host = normalizeHost(input.host, existing?.host);
    const username = normalizeUsername(input.username, existing?.username);
    const authMethod = normalizeAuthMethod(protocol, input.authMethod, existing?.authMethod);
    const portFallback = existing && existing.protocol === protocol ? existing.port : ACCESS_DEFAULT_PORTS[protocol];
    const port = normalizePort(input.port, portFallback);
    const notes = normalizeNotes(input.notes, existing?.notes);
    const passwordInput = normalizeSecretValue(input.password, "password");
    const privateKeyInput = normalizeSecretValue(input.privateKey, "privateKey");
    const passphraseInput = normalizeSecretValue(input.passphrase, "passphrase");
    const existingCipher: StoredConnectionSecrets = existing ? state.ciphertexts[existing.id] || {} : {};

    const nextCipher: StoredConnectionSecrets = {};
    if (authMethod === "password") {
      if (passwordInput !== null) {
        nextCipher.password = { ciphertext: this.encryptValue(passwordInput), updatedAt: now };
      } else if (existingCipher.password) {
        nextCipher.password = { ...existingCipher.password };
      } else {
        throw new AccessVaultError("Password is required for password authentication", "EINVAL");
      }
    } else if (authMethod === "privateKey") {
      let keyReplaced = false;
      if (privateKeyInput !== null) {
        nextCipher.privateKey = { ciphertext: this.encryptValue(privateKeyInput), updatedAt: now };
        keyReplaced = true;
      } else if (existingCipher.privateKey) {
        nextCipher.privateKey = { ...existingCipher.privateKey };
      } else {
        throw new AccessVaultError("Private key is required for private key authentication", "EINVAL");
      }
      if (passphraseInput !== null) {
        nextCipher.passphrase = { ciphertext: this.encryptValue(passphraseInput), updatedAt: now };
      } else if (!keyReplaced && existingCipher.passphrase) {
        nextCipher.passphrase = { ...existingCipher.passphrase };
      }
    } else {
      // SSH agent: no secret material is stored for this connection.
    }

    let id: string;
    let createdAt: number;
    if (existing) {
      id = existing.id;
      createdAt = existing.createdAt || now;
    } else {
      if (state.metadata.length >= ACCESS_MAX_CONNECTIONS) {
        throw new AccessVaultError(`Access vault is full (max ${ACCESS_MAX_CONNECTIONS} connections)`, "EFULL");
      }
      id = `conn-${randomBytes(8).toString("hex")}`;
      while (state.metadata.some((entry) => entry.id === id)) id = `conn-${randomBytes(8).toString("hex")}`;
      createdAt = now;
    }
    const nextMetadata: AccessConnectionMetadata = {
      id,
      protocol,
      label,
      host,
      port,
      username,
      authMethod,
      hasPassword: Boolean(nextCipher.password),
      hasPrivateKey: Boolean(nextCipher.privateKey),
      hasPassphrase: Boolean(nextCipher.passphrase),
      createdAt,
      updatedAt: now,
    };
    if (notes) nextMetadata.notes = notes;
    const nextState: AccessVaultState = {
      metadata: existing ? state.metadata.map((entry) => (entry.id === id ? nextMetadata : entry)) : [...state.metadata, nextMetadata],
      ciphertexts: { ...state.ciphertexts },
    };
    if (Object.keys(nextCipher).length > 0) nextState.ciphertexts[id] = nextCipher;
    else delete nextState.ciphertexts[id];
    this.writeState(nextState);
    return cloneMetadata(nextMetadata);
  }

  deleteConnection(id: unknown): AccessDeleteResult {
    const connectionId = normalizeId(id);
    const state = this.readState();
    if (!state.metadata.some((entry) => entry.id === connectionId)) return { deleted: false, id: connectionId };
    const nextMetadata = state.metadata.filter((entry) => entry.id !== connectionId);
    const nextCiphertexts = { ...state.ciphertexts };
    delete nextCiphertexts[connectionId];
    this.writeState({ metadata: nextMetadata, ciphertexts: nextCiphertexts });
    return { deleted: true, id: connectionId };
  }

  copySecretToClipboard(
    id: unknown,
    fieldOrClipboard: unknown,
    maybeClipboard?: AccessVaultClipboardLike,
  ): AccessCopyResult {
    const connectionId = normalizeId(id);
    let field: AccessSecretField | "auto" = "auto";
    let clipboard: AccessVaultClipboardLike | null = null;
    if (typeof fieldOrClipboard === "string") {
      field = normalizeSecretField(fieldOrClipboard);
      clipboard = (maybeClipboard || null) as AccessVaultClipboardLike | null;
    } else {
      clipboard = (fieldOrClipboard || null) as AccessVaultClipboardLike | null;
    }
    if (!this.available()) {
      throw new AccessVaultError("Access vault is unavailable (safeStorage not ready); credentials cannot be copied", "VAULT_UNAVAILABLE");
    }
    if (!clipboard || typeof clipboard.writeText !== "function") {
      throw new AccessVaultError("Clipboard is unavailable", "VAULT_ERROR");
    }
    const state = this.readState();
    if (!state.metadata.some((entry) => entry.id === connectionId)) {
      throw new AccessVaultError("Connection not found", "ENOENT");
    }
    const cipherEntry = state.ciphertexts[connectionId];
    if (!cipherEntry) throw new AccessVaultError("Stored credential not found", "ENOENT");
    let resolvedField: AccessSecretField;
    if (field === "auto") {
      if (cipherEntry.password) resolvedField = "password";
      else if (cipherEntry.privateKey) resolvedField = "privateKey";
      else if (cipherEntry.passphrase) resolvedField = "passphrase";
      else throw new AccessVaultError("Stored credential not found", "ENOENT");
    } else {
      resolvedField = field;
    }
    const secret = cipherEntry[resolvedField];
    if (!secret) throw new AccessVaultError("Stored credential not found", "ENOENT");
    const plain = this.decryptValue(secret.ciphertext);
    try {
      clipboard.writeText(plain);
    } catch {
      throw new AccessVaultError("Failed to copy credential to clipboard", "VAULT_ERROR");
    }
    return { ok: true };
  }

  /** Alias for `copySecretToClipboard`; copy runs in the main process only. */
  copySecret(id: unknown, fieldOrClipboard: unknown, maybeClipboard?: AccessVaultClipboardLike): AccessCopyResult {
    return this.copySecretToClipboard(id, fieldOrClipboard, maybeClipboard);
  }

  /** Short alias for `saveConnection` (create or update; blank secrets keep stored values). */
  save(input: AccessConnectionInput): AccessConnectionMetadata {
    return this.saveConnection(input);
  }

  /** Alias for `saveConnection`. */
  upsert(input: AccessConnectionInput): AccessConnectionMetadata {
    return this.saveConnection(input);
  }

  /** Short alias for `deleteConnection` (removes metadata and stored ciphertext). */
  delete(id: unknown): AccessDeleteResult {
    return this.deleteConnection(id);
  }

  /** Short alias for `copySecretToClipboard`. */
  copy(id: unknown, fieldOrClipboard?: unknown, maybeClipboard?: AccessVaultClipboardLike): AccessCopyResult {
    return this.copySecretToClipboard(id, fieldOrClipboard, maybeClipboard);
  }

  /**
   * Main-only: plaintext export for passphrase-encrypted backups only.
   * Never exposed over IPC; fails closed when the vault is unavailable.
   */
  exportConnectionsForBackup(): { entries: AccessBackupConnectionEntry[] } {
    if (!this.available()) {
      throw new AccessVaultError("Access vault is unavailable (safeStorage not ready); SSH/FTP connections cannot be exported", "VAULT_UNAVAILABLE");
    }
    const state = this.readState();
    const entries: AccessBackupConnectionEntry[] = [];
    const sorted = [...state.metadata].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
    for (const entry of sorted) {
      const stored = state.ciphertexts[entry.id] || {};
      const item: AccessBackupConnectionEntry = {
        id: entry.id,
        protocol: entry.protocol,
        label: entry.label,
        host: entry.host,
        port: entry.port,
        username: entry.username,
        authMethod: entry.authMethod,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      };
      if (entry.notes) item.notes = entry.notes;
      if (stored.password) item.password = this.decryptValue(stored.password.ciphertext);
      if (stored.privateKey) item.privateKey = this.decryptValue(stored.privateKey.ciphertext);
      if (stored.passphrase) item.passphrase = this.decryptValue(stored.passphrase.ciphertext);
      entries.push(item);
    }
    return { entries };
  }

  /** Main-only: raw state bytes for backup apply rollback (never exposed). */
  createBackupRollbackSnapshot(): { metadata?: Buffer; secrets?: Buffer } {
    const snapshot: { metadata?: Buffer; secrets?: Buffer } = {};
    try {
      if (existsSync(this.metadataPath)) snapshot.metadata = readFileSync(this.metadataPath);
      if (existsSync(this.secretsPath)) snapshot.secrets = readFileSync(this.secretsPath);
      return snapshot;
    } catch {
      throw new AccessVaultError("Failed to snapshot access vault state for rollback", "VAULT_ERROR");
    }
  }

  restoreBackupRollbackSnapshot(snapshot: unknown): void {
    if (!snapshot || typeof snapshot !== "object") throw new AccessVaultError("Invalid access vault rollback snapshot", "EINVAL");
    const snap = snapshot as { metadata?: Buffer | string; secrets?: Buffer | string };
    const restoreFile = (file: string, data: Buffer | string | undefined): void => {
      if (data === undefined) {
        try {
          if (existsSync(file)) unlinkSync(file);
        } catch {
          // best effort removal
        }
        return;
      }
      const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
      writeAtomic(this.dir, file, text, 0o600);
    };
    restoreFile(this.secretsPath, snap.secrets);
    restoreFile(this.metadataPath, snap.metadata);
  }

  /**
   * Re-encrypts backup connection entries via the secret box and writes
   * atomically. Validates every entry before touching storage; never returns
   * secret values. Existing connections are matched by id first, then by
   * protocol+host+port+username only against pre-existing destination entries
   * that were not matched earlier in the same import. Entries created or
   * matched during the import never become natural-key targets, so distinct
   * ids sharing a natural key are all preserved; `overwrite: false` skips matches.
   */
  importConnectionsFromBackup(entries: unknown, options: { overwrite?: unknown } = {}): AccessImportResult {
    if (!isPlainObject(options)) throw new AccessVaultError("Import options must be an object", "EINVAL");
    for (const key of Object.keys(options)) {
      if (key !== "overwrite") throw new AccessVaultError("Unknown import option", "EINVAL");
    }
    if (options.overwrite !== undefined && typeof options.overwrite !== "boolean") {
      throw new AccessVaultError("Import overwrite option must be a boolean", "EINVAL");
    }
    const overwrite = options.overwrite === true;
    if (!this.available()) {
      throw new AccessVaultError("Access vault is unavailable (safeStorage not ready); SSH/FTP connections cannot be imported", "VAULT_UNAVAILABLE");
    }
    if (!Array.isArray(entries)) throw new AccessVaultError("Backup connections must be an array", "EINVAL");
    if (entries.length > ACCESS_MAX_CONNECTIONS) {
      throw new AccessVaultError(`Backup contains too many connections (max ${ACCESS_MAX_CONNECTIONS})`, "EFULL");
    }
    const allowed = new Set([
      "id",
      "protocol",
      "label",
      "host",
      "port",
      "username",
      "authMethod",
      "notes",
      "password",
      "privateKey",
      "passphrase",
      "createdAt",
      "updatedAt",
    ]);
    const normalized: Array<{
      id?: string;
      protocol: AccessProtocol;
      label: string;
      host: string;
      port: number;
      username: string;
      authMethod: AccessAuthMethod;
      notes?: string;
      password: string | null;
      privateKey: string | null;
      passphrase: string | null;
      createdAt?: number;
      updatedAt?: number;
    }> = [];
    const seenIds = new Set<string>();
    for (const raw of entries) {
      if (!isPlainObject(raw)) throw new AccessVaultError("Backup connection entry must be an object", "EINVAL");
      for (const key of Object.keys(raw)) {
        if (!allowed.has(key)) throw new AccessVaultError("Unknown backup connection field", "EINVAL");
      }
      const id = raw.id === undefined || raw.id === null || raw.id === "" ? undefined : normalizeId(raw.id);
      if (id) {
        if (seenIds.has(id)) throw new AccessVaultError("Backup contains duplicate connection ids", "EINVAL");
        seenIds.add(id);
      }
      const protocol = normalizeProtocol(raw.protocol);
      const label = normalizeLabel(raw.label);
      const host = normalizeHost(raw.host);
      const port = normalizePort(raw.port, ACCESS_DEFAULT_PORTS[protocol]);
      const username = normalizeUsername(raw.username);
      const authMethod = normalizeAuthMethod(protocol, raw.authMethod);
      const notes = normalizeNotes(raw.notes);
      const password = normalizeSecretValue(raw.password, "password");
      const privateKey = normalizeSecretValue(raw.privateKey, "privateKey");
      const passphrase = normalizeSecretValue(raw.passphrase, "passphrase");
      if (password !== null && authMethod !== "password") {
        throw new AccessVaultError("Backup connection contains an unexpected password", "EINVAL");
      }
      if ((privateKey !== null || passphrase !== null) && authMethod !== "privateKey") {
        throw new AccessVaultError("Backup connection contains an unexpected private key or passphrase", "EINVAL");
      }
      if (authMethod === "password" && password === null) {
        throw new AccessVaultError("Backup connection is missing its password", "EINVAL");
      }
      if (authMethod === "privateKey" && privateKey === null) {
        throw new AccessVaultError("Backup connection is missing its private key", "EINVAL");
      }
      const createdAt = normalizeOptionalTimestamp(raw.createdAt, "createdAt");
      const updatedAt = normalizeOptionalTimestamp(raw.updatedAt, "updatedAt");
      normalized.push({ id, protocol, label, host, port, username, authMethod, notes, password, privateKey, passphrase, createdAt, updatedAt });
    }

    const state = this.readState();
    const now = Math.floor(this.now());
    const nextMetadata = state.metadata.map(cloneMetadata);
    const nextCiphertexts: Record<string, StoredConnectionSecrets> = { ...state.ciphertexts };
    const byId = new Map(nextMetadata.map((entry) => [entry.id, entry]));
    const backupIds = new Set<string>(normalized.map((item) => item.id).filter((id): id is string => Boolean(id)));
    const naturalKey = (item: { protocol: AccessProtocol; host: string; port: number; username: string }): string =>
      `${item.protocol}|${item.host.toLowerCase()}|${item.port}|${item.username.toLowerCase()}`;
    // Only pre-existing destination entries are natural-key targets. Entries
    // created or updated during this import are tracked as touched and never
    // matched again, so duplicate natural keys with distinct ids all survive.
    const byNatural = new Map<string, string[]>();
    for (const entry of state.metadata) {
      const key = naturalKey(entry);
      const list = byNatural.get(key);
      if (list) list.push(entry.id);
      else byNatural.set(key, [entry.id]);
    }
    const touchedIds = new Set<string>();
    const naturalCandidate = (item: { protocol: AccessProtocol; host: string; port: number; username: string }): AccessConnectionMetadata | undefined => {
      const ids = byNatural.get(naturalKey(item));
      if (!ids) return undefined;
      for (const id of ids) {
        if (touchedIds.has(id)) continue;
        const entry = byId.get(id);
        if (entry) return entry;
      }
      return undefined;
    };
    let imported = 0;
    let skipped = 0;
    let projectedCount = nextMetadata.length;
    const pendingWrites: Array<{ metadata: AccessConnectionMetadata; secrets: StoredConnectionSecrets }> = [];
    for (const item of normalized) {
      const byIdMatch = item.id ? byId.get(item.id) : undefined;
      const existing = byIdMatch || naturalCandidate(item);
      if (existing && !overwrite) {
        touchedIds.add(existing.id);
        skipped += 1;
        continue;
      }
      const secrets: StoredConnectionSecrets = {};
      if (item.authMethod === "password" && item.password !== null) {
        secrets.password = { ciphertext: this.encryptValue(item.password), updatedAt: now };
      } else if (item.authMethod === "privateKey" && item.privateKey !== null) {
        secrets.privateKey = { ciphertext: this.encryptValue(item.privateKey), updatedAt: now };
        if (item.passphrase !== null) secrets.passphrase = { ciphertext: this.encryptValue(item.passphrase), updatedAt: now };
      }
      if (existing) {
        const updated: AccessConnectionMetadata = {
          id: existing.id,
          protocol: item.protocol,
          label: item.label,
          host: item.host,
          port: item.port,
          username: item.username,
          authMethod: item.authMethod,
          hasPassword: Boolean(secrets.password),
          hasPrivateKey: Boolean(secrets.privateKey),
          hasPassphrase: Boolean(secrets.passphrase),
          createdAt: existing.createdAt || item.createdAt || now,
          updatedAt: now,
        };
        if (item.notes) updated.notes = item.notes;
        pendingWrites.push({ metadata: updated, secrets });
        byId.set(updated.id, updated);
        touchedIds.add(updated.id);
        imported += 1;
        continue;
      }
      if (projectedCount >= ACCESS_MAX_CONNECTIONS) {
        throw new AccessVaultError(`Access vault is full (max ${ACCESS_MAX_CONNECTIONS} connections)`, "EFULL");
      }
      let id = "";
      if (item.id && ACCESS_ID_RE.test(item.id) && !byId.has(item.id)) {
        id = item.id;
      } else {
        do {
          id = `conn-${randomBytes(8).toString("hex")}`;
        } while (byId.has(id) || backupIds.has(id));
      }
      const created: AccessConnectionMetadata = {
        id,
        protocol: item.protocol,
        label: item.label,
        host: item.host,
        port: item.port,
        username: item.username,
        authMethod: item.authMethod,
        hasPassword: Boolean(secrets.password),
        hasPrivateKey: Boolean(secrets.privateKey),
        hasPassphrase: Boolean(secrets.passphrase),
        createdAt: item.createdAt || now,
        updatedAt: now,
      };
      if (item.notes) created.notes = item.notes;
      pendingWrites.push({ metadata: created, secrets });
      byId.set(created.id, created);
      touchedIds.add(created.id);
      projectedCount += 1;
      imported += 1;
    }
    if (pendingWrites.length > 0) {
      for (const write of pendingWrites) {
        const index = nextMetadata.findIndex((entry) => entry.id === write.metadata.id);
        if (index >= 0) nextMetadata[index] = write.metadata;
        else nextMetadata.push(write.metadata);
        if (Object.keys(write.secrets).length > 0) nextCiphertexts[write.metadata.id] = write.secrets;
        else delete nextCiphertexts[write.metadata.id];
      }
      const keptIds = new Set(nextMetadata.slice(0, ACCESS_MAX_CONNECTIONS).map((entry) => entry.id));
      const boundedSecrets: Record<string, StoredConnectionSecrets> = {};
      for (const [id, value] of Object.entries(nextCiphertexts)) {
        if (keptIds.has(id)) boundedSecrets[id] = value;
      }
      this.writeState({ metadata: nextMetadata.slice(0, ACCESS_MAX_CONNECTIONS), ciphertexts: boundedSecrets });
    }
    return { imported, skipped, total: normalized.length };
  }
}

export const createSafeStorageAccessVaultBox = createAccessVaultSecretBox;
