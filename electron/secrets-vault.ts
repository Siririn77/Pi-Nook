/**
 * Secrets & Env Vault backend for Pi Nook (v0.5.0 step 22).
 *
 * Pure Node (no Electron imports) so it can be unit-tested with esbuild and
 * reused from the main process. Storage lives under `<configRoot>/vault/`:
 *   - `metadata.json` (0600, atomic) — non-secret metadata only;
 *   - `secrets.json`  (0600, atomic) — base64 ciphertext entries keyed by id.
 *
 * Security invariants:
 *   - Encryption is delegated to an injected secret box (`available`,
 *     `encrypt`, `decrypt`). Main wires Electron `safeStorage`; unavailable
 *     fails closed with `VAULT_UNAVAILABLE` — there is NO plaintext fallback.
 *   - Secret values never appear in metadata, list/status results, errors or
 *     logs, and never leave the main process except main-only clipboard writes
 *     and explicit passphrase-encrypted backups.
 *   - The vault directory is 0700; files are written atomically at 0600 using
 *     same-dir temp + fsync + rename (temp only ever holds ciphertext/metadata).
 *   - Corrupt files fall back safely (never crash the app).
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

export const VAULT_SCHEMA_VERSION = 1;
export const VAULT_MAX_SECRETS = 200;
export const VAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const VAULT_MAX_VALUE_CHARS = 32 * 1024;
export const VAULT_MAX_CIPHER_CHARS = 512 * 1024;
export const VAULT_MAX_DESCRIPTION_CHARS = 240;
export const VAULT_MAX_NAME_CHARS = 64;
export const VAULT_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const VAULT_ID_RE = /^sec_[a-z0-9]{8,32}$/;
export const VAULT_CATEGORIES = ["api_key", "token", "env", "other"] as const;

export type VaultCategory = (typeof VAULT_CATEGORIES)[number];

export type VaultErrorCode =
  | "EINVAL"
  | "ENOENT"
  | "EFULL"
  | "ETOOLARGE"
  | "ESECRET"
  | "VAULT_UNAVAILABLE"
  | "VAULT_ERROR"
  | "EIO";

export class VaultError extends Error {
  code: VaultErrorCode;

  constructor(message: string, code: VaultErrorCode = "EINVAL") {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

export interface VaultSecretBox {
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

export interface VaultSecretMetadata {
  id: string;
  name: string;
  description?: string;
  category: VaultCategory;
  env: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface VaultStatus {
  available: boolean;
  backend: string;
  count: number;
  envEnabledCount: number;
  maxSecrets: number;
  path: string;
}

export interface VaultSetInput {
  id?: unknown;
  name?: unknown;
  value?: unknown;
  description?: unknown;
  category?: unknown;
  env?: unknown;
}

export interface VaultMutationResult {
  ok: boolean;
  errorCode?: string;
  error?: string;
}

export interface VaultDeleteResult {
  deleted: boolean;
  id: string;
}

export interface VaultCopyResult {
  ok: boolean;
}

export interface VaultBackupSecretEntry {
  name: string;
  value: string;
  description?: string;
  category: VaultCategory;
  env: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export interface VaultImportResult {
  imported: number;
  skipped: number;
  total: number;
}

export interface VaultClipboardLike {
  writeText(text: string): void;
}

interface StoredMetadataFile {
  version: 1;
  entries: VaultSecretMetadata[];
}

interface StoredSecretEntry {
  ciphertext: string;
  updatedAt: number;
}

interface StoredSecretsFile {
  version: 1;
  entries: Record<string, StoredSecretEntry>;
}

interface VaultState {
  metadata: VaultSecretMetadata[];
  ciphertexts: Record<string, StoredSecretEntry>;
}

/**
 * Adapt Electron safeStorage to VaultSecretBox without importing Electron.
 * Availability is checked on every call; unavailable never falls back to
 * plaintext.
 */
export function createVaultSecretBox(safeStorage: SafeStorageLike): VaultSecretBox {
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
      if (!available()) throw new VaultError("Electron safeStorage is unavailable; secrets cannot be stored", "VAULT_UNAVAILABLE");
      try {
        const encrypted = safeStorage.encryptString(plain);
        if (!encrypted || encrypted.length === 0) throw new Error("empty ciphertext");
        return Buffer.from(encrypted).toString("base64");
      } catch (error) {
        if (error instanceof VaultError) throw error;
        throw new VaultError("Failed to encrypt secret", "VAULT_ERROR");
      }
    },
    decrypt(cipher: string): string {
      if (!available()) throw new VaultError("Electron safeStorage is unavailable; secrets cannot be read", "VAULT_UNAVAILABLE");
      try {
        const buffer = Buffer.from(String(cipher || ""), "base64");
        if (buffer.length === 0) throw new Error("empty ciphertext");
        return safeStorage.decryptString(buffer);
      } catch (error) {
        if (error instanceof VaultError) throw error;
        throw new VaultError("Failed to decrypt secret", "VAULT_ERROR");
      }
    },
  };
}

export function containsVaultSecretPattern(value: string): boolean {
  return containsSecretPattern(value);
}

export function isReservedRuntimeEnvKey(name: unknown): boolean {
  const key = String(name ?? "");
  return /^(?:PI_NOOK_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|NODE_PATH$)/i.test(key);
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeConfigRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) throw new VaultError("Vault config root is required", "EINVAL");
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new VaultError("Vault config root is invalid", "EINVAL");
  return path.resolve(raw);
}

export function vaultDir(configRoot: string): string {
  return path.join(normalizeConfigRoot(configRoot), "vault");
}

export function vaultMetadataPath(configRoot: string): string {
  return path.join(vaultDir(configRoot), "metadata.json");
}

export function vaultSecretsPath(configRoot: string): string {
  return path.join(vaultDir(configRoot), "secrets.json");
}

function ensureVaultDir(dir: string): string {
  if (existsSync(dir)) {
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new VaultError("Vault directory is not a directory", "VAULT_ERROR");
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError("Failed to inspect vault directory", "VAULT_ERROR");
    }
  } else {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch {
      throw new VaultError("Failed to create vault directory", "VAULT_ERROR");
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
  ensureVaultDir(dir);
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
    if (error instanceof VaultError) throw error;
    throw new VaultError("Failed to write vault storage", "VAULT_ERROR");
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

function normalizeId(value: unknown): string {
  if (typeof value !== "string" || !VAULT_ID_RE.test(value.trim())) throw new VaultError("Invalid vault secret id", "EINVAL");
  return value.trim();
}

function normalizeName(value: unknown): string {
  if (typeof value !== "string") throw new VaultError("Secret name is required", "EINVAL");
  const name = value.trim();
  if (!VAULT_NAME_RE.test(name)) {
    throw new VaultError("Secret name must be uppercase letters, digits or underscore (start with a letter, max 64 chars)", "EINVAL");
  }
  return name;
}

function normalizeValue(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null) {
    if (required) throw new VaultError("Secret value is required", "EINVAL");
    return null;
  }
  if (typeof value !== "string") throw new VaultError("Secret value must be a string", "EINVAL");
  if (value === "") {
    if (required) throw new VaultError("Secret value is required", "EINVAL");
    return null;
  }
  if (value.length > VAULT_MAX_VALUE_CHARS) {
    throw new VaultError(`Secret value is too long (max ${VAULT_MAX_VALUE_CHARS} chars)`, "EINVAL");
  }
  if (value.includes("\0")) throw new VaultError("Secret value contains invalid characters", "EINVAL");
  return value;
}

function normalizeDescription(value: unknown, fallback?: string): string | undefined {
  if (value === undefined) return fallback;
  if (value === null) return undefined;
  if (typeof value !== "string") throw new VaultError("Secret description must be a string", "EINVAL");
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return undefined;
  if (trimmed.length > VAULT_MAX_DESCRIPTION_CHARS) {
    throw new VaultError(`Secret description is too long (max ${VAULT_MAX_DESCRIPTION_CHARS} chars)`, "EINVAL");
  }
  if (trimmed.includes("\0")) throw new VaultError("Secret description contains invalid characters", "EINVAL");
  if (containsVaultSecretPattern(trimmed)) {
    throw new VaultError("Secret descriptions must not contain credentials or secret values", "ESECRET");
  }
  return trimmed;
}

function normalizeCategory(value: unknown, fallback: VaultCategory): VaultCategory {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !(VAULT_CATEGORIES as readonly string[]).includes(value)) {
    throw new VaultError(`Invalid secret category (expected ${VAULT_CATEGORIES.join(", ")})`, "EINVAL");
  }
  return value as VaultCategory;
}

function normalizeEnv(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new VaultError("Secret env flag must be a boolean", "EINVAL");
  return value;
}

function normalizeTimestamp(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function cloneMetadata(entry: VaultSecretMetadata): VaultSecretMetadata {
  const out: VaultSecretMetadata = {
    id: entry.id,
    name: entry.name,
    category: entry.category,
    env: entry.env,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  if (entry.description) out.description = entry.description;
  return out;
}

function isCipherString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= VAULT_MAX_CIPHER_CHARS && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function parseMetadataEntries(raw: unknown): VaultSecretMetadata[] {
  if (!isPlainObject(raw) || raw.version !== VAULT_SCHEMA_VERSION || !Array.isArray(raw.entries)) return [];
  const out: VaultSecretMetadata[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (const item of raw.entries) {
    if (out.length >= VAULT_MAX_SECRETS) break;
    if (!isPlainObject(item)) continue;
    if (typeof item.id !== "string" || !VAULT_ID_RE.test(item.id) || seenIds.has(item.id)) continue;
    if (typeof item.name !== "string" || !VAULT_NAME_RE.test(item.name)) continue;
    if (seenNames.has(item.name.toUpperCase())) continue;
    let description: string | undefined;
    if (item.description !== undefined) {
      if (typeof item.description !== "string" || item.description.length > VAULT_MAX_DESCRIPTION_CHARS) continue;
      const trimmed = item.description.trim();
      if (trimmed) description = trimmed;
    }
    const category: VaultCategory = (VAULT_CATEGORIES as readonly string[]).includes(item.category) ? item.category : "other";
    const env = item.env === true;
    const createdAt = normalizeTimestamp(item.createdAt, 0);
    const updatedAt = normalizeTimestamp(item.updatedAt, createdAt);
    const entry: VaultSecretMetadata = { id: item.id, name: item.name, category, env, createdAt, updatedAt };
    if (description) entry.description = description;
    seenIds.add(item.id);
    seenNames.add(entry.name.toUpperCase());
    out.push(entry);
  }
  return out;
}

function parseCipherEntries(raw: unknown): Record<string, StoredSecretEntry> {
  const out: Record<string, StoredSecretEntry> = {};
  if (!isPlainObject(raw) || raw.version !== VAULT_SCHEMA_VERSION || !isPlainObject(raw.entries)) return out;
  for (const [id, entry] of Object.entries(raw.entries)) {
    if (!VAULT_ID_RE.test(id) || !isPlainObject(entry)) continue;
    if (!isCipherString(entry.ciphertext)) continue;
    const updatedAt = normalizeTimestamp(entry.updatedAt, 0);
    out[id] = { ciphertext: entry.ciphertext, updatedAt };
  }
  return out;
}

export interface SecretsVaultOptions {
  configRoot: string;
  box: VaultSecretBox;
  now?: () => number;
}

export class SecretsVault {
  readonly dir: string;
  readonly metadataPath: string;
  readonly secretsPath: string;
  private readonly box: VaultSecretBox;
  private readonly now: () => number;

  constructor(options: SecretsVaultOptions) {
    this.dir = vaultDir(options.configRoot);
    this.metadataPath = vaultMetadataPath(options.configRoot);
    this.secretsPath = vaultSecretsPath(options.configRoot);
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

  private readState(): VaultState {
    const metadata = parseMetadataEntries(readBoundedJson(this.metadataPath, VAULT_MAX_FILE_BYTES));
    const ciphertexts = parseCipherEntries(readBoundedJson(this.secretsPath, VAULT_MAX_FILE_BYTES));
    // Reconcile both files: only entries with metadata AND ciphertext survive.
    const reconciled = metadata.filter((entry) => Boolean(ciphertexts[entry.id]));
    const ids = new Set(reconciled.map((entry) => entry.id));
    const keptCiphertexts: Record<string, StoredSecretEntry> = {};
    for (const id of ids) keptCiphertexts[id] = ciphertexts[id];
    return { metadata: reconciled, ciphertexts: keptCiphertexts };
  }

  private writeState(state: VaultState): void {
    const cipherFile: StoredSecretsFile = { version: VAULT_SCHEMA_VERSION, entries: state.ciphertexts };
    const metaFile: StoredMetadataFile = { version: VAULT_SCHEMA_VERSION, entries: state.metadata.map(cloneMetadata) };
    const secretsText = `${JSON.stringify(cipherFile, null, 2)}\n`;
    const metadataText = `${JSON.stringify(metaFile, null, 2)}\n`;
    // Project the exact serialized bytes before touching disk. Exceeding the
    // read cap would make readBoundedJson treat the vault as empty on the next
    // read, silently dropping every stored secret/ciphertext.
    if (Buffer.byteLength(secretsText, "utf8") > VAULT_MAX_FILE_BYTES) {
      throw new VaultError(`Secrets vault storage would exceed the ${VAULT_MAX_FILE_BYTES} byte file limit`, "ETOOLARGE");
    }
    if (Buffer.byteLength(metadataText, "utf8") > VAULT_MAX_FILE_BYTES) {
      throw new VaultError(`Secrets vault metadata would exceed the ${VAULT_MAX_FILE_BYTES} byte file limit`, "ETOOLARGE");
    }
    // Secrets first, metadata second: a crash between writes reconciles safely.
    writeAtomic(this.dir, this.secretsPath, secretsText, 0o600);
    writeAtomic(this.dir, this.metadataPath, metadataText, 0o600);
  }

  private encryptValue(plain: string): string {
    if (!this.available()) {
      throw new VaultError("Secret storage is unavailable (safeStorage not ready); secrets cannot be stored", "VAULT_UNAVAILABLE");
    }
    let ciphertext: string;
    try {
      ciphertext = this.box.encrypt(plain);
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError("Failed to encrypt secret", "VAULT_ERROR");
    }
    if (!isCipherString(ciphertext)) {
      throw new VaultError("Secret box returned invalid ciphertext", "VAULT_ERROR");
    }
    if (ciphertext === plain || (plain.length >= 4 && ciphertext.includes(plain))) {
      throw new VaultError("Secret box returned unsafe ciphertext", "VAULT_ERROR");
    }
    return ciphertext;
  }

  private decryptValue(ciphertext: string): string {
    if (!this.available()) {
      throw new VaultError("Secret storage is unavailable (safeStorage not ready); secrets cannot be read", "VAULT_UNAVAILABLE");
    }
    try {
      const plain = this.box.decrypt(ciphertext);
      if (typeof plain !== "string") throw new Error("invalid plaintext");
      return plain;
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError("Failed to decrypt secret", "VAULT_ERROR");
    }
  }

  status(): VaultStatus {
    const available = this.available();
    const state = this.readState();
    return {
      available,
      backend: this.backend(),
      count: state.metadata.length,
      envEnabledCount: state.metadata.filter((entry) => entry.env).length,
      maxSecrets: VAULT_MAX_SECRETS,
      path: this.dir,
    };
  }

  list(): VaultSecretMetadata[] {
    const state = this.readState();
    return state.metadata.map(cloneMetadata).sort((a, b) => a.name.localeCompare(b.name));
  }

  getMetadata(id: unknown): VaultSecretMetadata | null {
    if (typeof id !== "string" || !VAULT_ID_RE.test(id)) return null;
    const entry = this.readState().metadata.find((item) => item.id === id);
    return entry ? cloneMetadata(entry) : null;
  }

  setSecret(input: VaultSetInput): VaultSecretMetadata {
    if (!isPlainObject(input)) throw new VaultError("Secret input must be an object", "EINVAL");
    const allowed = new Set(["id", "name", "value", "description", "category", "env"]);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) throw new VaultError(`Unknown secret field: ${key}`, "EINVAL");
    }
    if (!this.available()) {
      throw new VaultError("Secret storage is unavailable (safeStorage not ready); secrets cannot be stored", "VAULT_UNAVAILABLE");
    }
    const state = this.readState();
    const existingId = input.id === undefined || input.id === null || input.id === "" ? null : normalizeId(input.id);
    let existing: VaultSecretMetadata | undefined;
    if (existingId) {
      existing = state.metadata.find((entry) => entry.id === existingId);
      if (!existing) throw new VaultError("Secret not found", "ENOENT");
    }
    const now = Math.floor(this.now());
    const name = input.name === undefined && existing ? existing.name : normalizeName(input.name);
    const duplicate = state.metadata.find((entry) => entry.id !== existing?.id && entry.name.toUpperCase() === name.toUpperCase());
    if (duplicate) throw new VaultError("A secret with this name already exists", "EINVAL");
    const description = normalizeDescription(input.description, existing?.description);
    const category = normalizeCategory(input.category, existing?.category || "other");
    const env = normalizeEnv(input.env, existing?.env || false);
    const value = normalizeValue(input.value, !existing);

    let id: string;
    let ciphertext: string;
    let createdAt: number;
    if (existing) {
      id = existing.id;
      createdAt = existing.createdAt || now;
      const previous = state.ciphertexts[id];
      ciphertext = value !== null ? this.encryptValue(value) : previous.ciphertext;
    } else {
      if (state.metadata.length >= VAULT_MAX_SECRETS) {
        throw new VaultError(`Secrets vault is full (max ${VAULT_MAX_SECRETS} secrets)`, "EFULL");
      }
      id = `sec_${randomBytes(8).toString("hex")}`;
      while (state.metadata.some((entry) => entry.id === id)) id = `sec_${randomBytes(8).toString("hex")}`;
      if (value === null) throw new VaultError("Secret value is required", "EINVAL");
      ciphertext = this.encryptValue(value);
      createdAt = now;
    }
    const nextMetadata: VaultSecretMetadata = { id, name, category, env, createdAt, updatedAt: now };
    if (description) nextMetadata.description = description;
    const nextState: VaultState = {
      metadata: existing
        ? state.metadata.map((entry) => (entry.id === id ? nextMetadata : entry))
        : [...state.metadata, nextMetadata],
      ciphertexts: { ...state.ciphertexts, [id]: { ciphertext, updatedAt: now } },
    };
    this.writeState(nextState);
    return cloneMetadata(nextMetadata);
  }

  deleteSecret(id: unknown): VaultDeleteResult {
    const secretId = normalizeId(id);
    const state = this.readState();
    if (!state.metadata.some((entry) => entry.id === secretId)) return { deleted: false, id: secretId };
    const nextMetadata = state.metadata.filter((entry) => entry.id !== secretId);
    const nextCiphertexts = { ...state.ciphertexts };
    delete nextCiphertexts[secretId];
    this.writeState({ metadata: nextMetadata, ciphertexts: nextCiphertexts });
    return { deleted: true, id: secretId };
  }

  copySecretToClipboard(id: unknown, clipboard: VaultClipboardLike): VaultCopyResult {
    const secretId = normalizeId(id);
    if (!this.available()) {
      throw new VaultError("Secret storage is unavailable (safeStorage not ready); secrets cannot be copied", "VAULT_UNAVAILABLE");
    }
    if (!clipboard || typeof clipboard.writeText !== "function") {
      throw new VaultError("Clipboard is unavailable", "VAULT_ERROR");
    }
    const state = this.readState();
    const cipherEntry = state.ciphertexts[secretId];
    if (!cipherEntry || !state.metadata.some((entry) => entry.id === secretId)) {
      throw new VaultError("Secret not found", "ENOENT");
    }
    const plain = this.decryptValue(cipherEntry.ciphertext);
    try {
      clipboard.writeText(plain);
    } catch {
      throw new VaultError("Failed to copy secret to clipboard", "VAULT_ERROR");
    }
    return { ok: true };
  }

  /**
   * Main-only: returns env vars for secrets explicitly marked `env: true`.
   * Unavailable vault returns {} (fail closed); undecryptable entries are
   * skipped without logging values.
   */
  resolveEnvForRuntime(): Record<string, string> {
    if (!this.available()) return {};
    const state = this.readState();
    const out: Record<string, string> = {};
    for (const entry of state.metadata) {
      if (!entry.env) continue;
      if (!VAULT_NAME_RE.test(entry.name)) continue;
      if (isReservedRuntimeEnvKey(entry.name)) continue;
      const cipherEntry = state.ciphertexts[entry.id];
      if (!cipherEntry) continue;
      try {
        const plain = this.box.decrypt(cipherEntry.ciphertext);
        if (typeof plain === "string" && !plain.includes("\0")) out[entry.name] = plain;
      } catch {
        // skip undecryptable entries; never log values
      }
    }
    const sorted: Record<string, string> = {};
    for (const key of Object.keys(out).sort()) sorted[key] = out[key];
    return sorted;
  }

  /**
   * Main-only: plaintext export for passphrase-encrypted backups only.
   * Never exposed over IPC; fails closed when the vault is unavailable.
   */
  exportSecretsForBackup(): { entries: VaultBackupSecretEntry[] } {
    if (!this.available()) {
      throw new VaultError("Secret storage is unavailable (safeStorage not ready); vault secrets cannot be exported", "VAULT_UNAVAILABLE");
    }
    const state = this.readState();
    const entries: VaultBackupSecretEntry[] = [];
    for (const entry of [...state.metadata].sort((a, b) => a.name.localeCompare(b.name))) {
      const cipherEntry = state.ciphertexts[entry.id];
      if (!cipherEntry) throw new VaultError("Failed to read secret for export", "VAULT_ERROR");
      const value = this.decryptValue(cipherEntry.ciphertext);
      const item: VaultBackupSecretEntry = {
        name: entry.name,
        value,
        category: entry.category,
        env: entry.env,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      };
      if (entry.description) item.description = entry.description;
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
      throw new VaultError("Failed to snapshot vault state for rollback", "VAULT_ERROR");
    }
  }

  restoreBackupRollbackSnapshot(snapshot: unknown): void {
    if (!snapshot || typeof snapshot !== "object") throw new VaultError("Invalid vault rollback snapshot", "EINVAL");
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
   * Re-encrypts backup secret entries via the secret box and writes atomically.
   * Validates every entry before touching storage; never returns values.
   */
  importSecretsFromBackup(entries: unknown, options: { overwrite?: unknown } = {}): VaultImportResult {
    if (!isPlainObject(options)) throw new VaultError("Import options must be an object", "EINVAL");
    for (const key of Object.keys(options)) {
      if (key !== "overwrite") throw new VaultError(`Unknown import option: ${key}`, "EINVAL");
    }
    if (options.overwrite !== undefined && typeof options.overwrite !== "boolean") {
      throw new VaultError("Import overwrite option must be a boolean", "EINVAL");
    }
    const overwrite = options.overwrite === true;
    if (!this.available()) {
      throw new VaultError("Secret storage is unavailable (safeStorage not ready); vault secrets cannot be imported", "VAULT_UNAVAILABLE");
    }
    if (!Array.isArray(entries)) throw new VaultError("Backup secrets must be an array", "EINVAL");
    if (entries.length > VAULT_MAX_SECRETS) {
      throw new VaultError(`Backup contains too many secrets (max ${VAULT_MAX_SECRETS})`, "EFULL");
    }
    const allowed = new Set(["name", "value", "description", "category", "env", "createdAt", "updatedAt"]);
    const normalized: Array<{
      name: string;
      value: string;
      description?: string;
      category: VaultCategory;
      env: boolean;
      createdAt?: number;
      updatedAt?: number;
    }> = [];
    const seen = new Set<string>();
    for (const raw of entries) {
      if (!isPlainObject(raw)) throw new VaultError("Backup secret entry must be an object", "EINVAL");
      for (const key of Object.keys(raw)) {
        if (!allowed.has(key)) throw new VaultError(`Unknown backup secret field: ${key}`, "EINVAL");
      }
      const name = normalizeName(raw.name);
      if (seen.has(name.toUpperCase())) throw new VaultError("Backup contains duplicate secret names", "EINVAL");
      seen.add(name.toUpperCase());
      const value = normalizeValue(raw.value, true);
      if (value === null) throw new VaultError("Backup secret value is required", "EINVAL");
      const description = normalizeDescription(raw.description);
      const category = normalizeCategory(raw.category, "other");
      const env = normalizeEnv(raw.env, false);
      if (env) {
        throw new VaultError("Backup vault secrets cannot enable env injection; enable it explicitly in Settings after import", "EINVAL");
      }
      const createdAt = raw.createdAt !== undefined ? normalizeTimestamp(raw.createdAt, 0) : undefined;
      const updatedAt = raw.updatedAt !== undefined ? normalizeTimestamp(raw.updatedAt, 0) : undefined;
      normalized.push({ name, value, description, category, env, createdAt, updatedAt });
    }
    const state = this.readState();
    const byName = new Map(state.metadata.map((entry) => [entry.name.toUpperCase(), entry]));
    const now = Math.floor(this.now());
    const nextMetadata = state.metadata.map(cloneMetadata);
    const nextCiphertexts: Record<string, StoredSecretEntry> = { ...state.ciphertexts };
    const pendingWrites: Array<{ metadata: VaultSecretMetadata; ciphertext: string }> = [];
    let imported = 0;
    let skipped = 0;
    let projectedCount = nextMetadata.length;
    for (const item of normalized) {
      const existing = byName.get(item.name.toUpperCase());
      if (existing && !overwrite) {
        skipped += 1;
        continue;
      }
      const ciphertext = this.encryptValue(item.value);
      if (existing) {
        const updated: VaultSecretMetadata = {
          id: existing.id,
          name: existing.name,
          category: item.category,
          env: item.env,
          createdAt: existing.createdAt || item.createdAt || now,
          updatedAt: now,
        };
        if (item.description) updated.description = item.description;
        pendingWrites.push({ metadata: updated, ciphertext });
        byName.set(existing.name.toUpperCase(), updated);
      } else {
        if (projectedCount >= VAULT_MAX_SECRETS) {
          throw new VaultError(`Secrets vault is full (max ${VAULT_MAX_SECRETS} secrets)`, "EFULL");
        }
        let id = `sec_${randomBytes(8).toString("hex")}`;
        while (nextMetadata.some((entry) => entry.id === id) || pendingWrites.some((write) => write.metadata.id === id)) {
          id = `sec_${randomBytes(8).toString("hex")}`;
        }
        const created: VaultSecretMetadata = {
          id,
          name: item.name,
          category: item.category,
          env: item.env,
          createdAt: item.createdAt || now,
          updatedAt: now,
        };
        if (item.description) created.description = item.description;
        pendingWrites.push({ metadata: created, ciphertext });
        byName.set(created.name.toUpperCase(), created);
        projectedCount += 1;
      }
      imported += 1;
    }
    if (pendingWrites.length > 0) {
      for (const write of pendingWrites) {
        const index = nextMetadata.findIndex((entry) => entry.id === write.metadata.id);
        if (index >= 0) nextMetadata[index] = write.metadata;
        else nextMetadata.push(write.metadata);
        nextCiphertexts[write.metadata.id] = { ciphertext: write.ciphertext, updatedAt: now };
      }
      this.writeState({ metadata: nextMetadata.slice(0, VAULT_MAX_SECRETS), ciphertexts: nextCiphertexts });
    }
    return { imported, skipped, total: normalized.length };
  }
}

/**
 * Merge vault-provided env vars under the base runtime env: reserved runtime
 * keys (ELECTRON_RUN_AS_NODE, NODE_PATH, PI_NOOK_*) always win over vault
 * secrets so a secret can never hijack the runtime or bridges. Invalid names
 * and values containing NUL are dropped.
 */
export function mergeVaultRuntimeEnv(
  vaultEnv: Record<string, string> | null | undefined,
  baseEnv: Record<string, string> | null | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (vaultEnv && typeof vaultEnv === "object") {
    for (const [name, value] of Object.entries(vaultEnv)) {
      if (!VAULT_NAME_RE.test(name)) continue;
      if (isReservedRuntimeEnvKey(name)) continue;
      if (typeof value !== "string" || value.includes("\0")) continue;
      out[name] = value;
    }
  }
  if (baseEnv && typeof baseEnv === "object") {
    for (const [name, value] of Object.entries(baseEnv)) {
      if (typeof value === "string") out[name] = value;
    }
  }
  return out;
}

export const createSafeStorageVaultBox = createVaultSecretBox;
