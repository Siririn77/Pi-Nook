/**
 * Encrypted backup backend for Pi Nook (v0.5.0 step 22).
 *
 * Pure Node (no Electron imports), testable with esbuild. Reads selected
 * non-secret stores from `<configRoot>` (the same `<config>/pi-nook` root as
 * inbox/routines/themes/locales/plugins), optionally includes vault secrets
 * (explicit `includeSecrets`), and encrypts the payload with a passphrase:
 *
 *   scrypt(passphrase, salt, 32, {N:16384,r:8,p:1}) -> AES-256-GCM (AAD v1)
 *
 * File format `.nookbackup` (JSON):
 *   { format:"pi-nook-backup", version:1, createdAt,
 *     kdf:{name:"scrypt",N,r,p,keyLen,salt:b64},
 *     cipher:{alg:"aes-256-gcm",iv:b64,tag:b64}, ciphertext:b64 }
 *
 * Safety invariants:
 *   - no plaintext is ever written to disk or temp files; the backup file is
 *     atomic 0600 and contains only the encrypted envelope;
 *   - passphrases are never stored/logged; wrong passphrase, tampering and
 *     unsupported versions fail closed with clear error codes;
 *   - secrets are only included when `includeSecrets: true` AND the vault is
 *     available (otherwise `VAULT_UNAVAILABLE`), and are imported only with
 *     explicit `overwriteSecrets: true`;
 *   - backup paths and section payload paths are validated (absolute, no `..`,
 *     no sensitive system directories, bounded sizes ≤50 MB file / ≤20 MB
 *     plaintext payload).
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
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import path from "node:path";
import type { VaultBackupSecretEntry } from "./secrets-vault.ts";
import type { AccessBackupConnectionEntry } from "./access-vault.ts";
import { containsAccessSecretPattern } from "./access-vault.ts";
import { normalizeLocalePack } from "../src/lib/locale-spec.ts";
import { parsePluginJson, validatePluginFiles } from "../src/lib/plugin-spec.ts";
import { normalizeRouterConfig } from "../src/lib/model-router.ts";
import { THEME_BUILTINS, normalizeThemeSpec, normalizeThemeTokens } from "../src/lib/theme-spec.ts";

export const BACKUP_FORMAT = "pi-nook-backup";
export const BACKUP_PAYLOAD_FORMAT = "pi-nook-backup-payload";
export const BACKUP_VERSION = 1;
export const BACKUP_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const BACKUP_MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
export const BACKUP_MIN_PASSPHRASE_CHARS = 8;
export const BACKUP_MAX_PASSPHRASE_CHARS = 1024;
export const BACKUP_DEFAULT_SCRYPT = { name: "scrypt", N: 16384, r: 8, p: 1, keyLen: 32 } as const;
export const BACKUP_SCRYPT_BOUNDS = { minN: 16384, maxN: 131072, maxR: 16, maxP: 4, keyLen: 32 } as const;
export const BACKUP_MAX_SECTION_BYTES = 4 * 1024 * 1024;

export const BACKUP_SECTION_IDS = [
  "preferences",
  "themes",
  "locales",
  "inbox",
  "routines",
  "router",
  "focus",
  "ide-comments",
  "plugins",
  "vault",
  "access-vault",
] as const;

export const BACKUP_NON_SECRET_SECTION_IDS = [
  "preferences",
  "themes",
  "locales",
  "inbox",
  "routines",
  "router",
  "focus",
  "ide-comments",
  "plugins",
] as const;

export type BackupNonSecretSectionId = (typeof BACKUP_NON_SECRET_SECTION_IDS)[number];
export type BackupSectionId = (typeof BACKUP_SECTION_IDS)[number];

export type BackupErrorCode =
  | "WRONG_PASSPHRASE_OR_CORRUPT"
  | "UNSUPPORTED_BACKUP_VERSION"
  | "INVALID_BACKUP"
  | "INVALID_PASSPHRASE"
  | "VAULT_UNAVAILABLE"
  | "EVAULT_OVERWRITE_REQUIRED"
  | "EACCESS_OVERWRITE_REQUIRED"
  | "EEXIST"
  | "ETOOLARGE"
  | "EINVAL"
  | "EIO";

export class BackupError extends Error {
  code: BackupErrorCode;

  constructor(message: string, code: BackupErrorCode = "INVALID_BACKUP") {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

export interface BackupVaultAdapter {
  available(): boolean;
  exportSecretsForBackup(): { entries: VaultBackupSecretEntry[] };
  importSecretsFromBackup(entries: unknown, options?: { overwrite?: boolean }): { imported: number; skipped: number; total: number };
  /** Optional exact-state snapshot used to roll back cross-vault apply failures. */
  createBackupRollbackSnapshot?(): unknown;
  restoreBackupRollbackSnapshot?(snapshot: unknown): void;
}

export interface BackupAccessVaultAdapter {
  available(): boolean;
  exportConnectionsForBackup(): { entries: AccessBackupConnectionEntry[] };
  importConnectionsFromBackup(entries: unknown, options?: { overwrite?: boolean }): { imported: number; skipped: number; total: number };
  /** Optional exact-state snapshot used to roll back cross-vault apply failures. */
  createBackupRollbackSnapshot?(): unknown;
  restoreBackupRollbackSnapshot?(snapshot: unknown): void;
}

export interface BackupDeps {
  now?: () => number;
  appVersion?: string;
  vault?: BackupVaultAdapter;
  accessVault?: BackupAccessVaultAdapter;
}

export interface BackupExportOptions {
  configRoot: string;
  targetPath: string;
  passphrase: string;
  sections?: unknown;
  includeSecrets?: unknown;
  overwrite?: unknown;
}

export interface BackupExportResult {
  ok: true;
  path: string;
  sizeBytes: number;
  sections: BackupSectionId[];
  includeSecrets: boolean;
  counts: Partial<Record<BackupSectionId, number>>;
  skipped: Array<{ section: BackupSectionId; reason: string }>;
}

export interface BackupPreviewSection {
  id: BackupSectionId;
  count: number;
  bytes: number;
}

export interface BackupPreview {
  createdAt: string;
  appVersion?: string;
  includeSecrets: boolean;
  sections: BackupPreviewSection[];
  totalBytes: number;
}

export interface BackupApplyOptions {
  configRoot: string;
  sections?: unknown;
  overwriteSecrets?: unknown;
}

export interface BackupApplyResult {
  ok: true;
  createdAt: string;
  applied: BackupPreviewSection[];
  skipped: Array<{ section: BackupSectionId; reason: string }>;
  includeSecrets: boolean;
  vaultImported: boolean;
  accessVaultImported: boolean;
  counts: Partial<Record<BackupSectionId, number>>;
}

interface BackupPayload {
  format: typeof BACKUP_PAYLOAD_FORMAT;
  version: typeof BACKUP_VERSION;
  createdAt: string;
  appVersion?: string;
  sections: Partial<Record<BackupSectionId, any>>;
}

interface BackupEnvelope {
  format: string;
  version: number;
  createdAt: string;
  kdf: { name: string; N: number; r: number; p: number; keyLen: number; salt: string };
  cipher: { alg: string; iv: string; tag: string };
  ciphertext: string;
}

interface BackupFileOp {
  absPath: string;
  content: string;
  mode: number;
}

const FORBIDDEN_ROOTS = ["/etc", "/usr", "/bin", "/sbin", "/boot", "/dev", "/proc", "/sys", "/lib", "/lib64", "/var/lib"];

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeConfigRoot(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new BackupError("Backup config root is required", "EINVAL");
  const raw = value.trim();
  if (raw.includes("\0")) throw new BackupError("Backup config root is invalid", "EINVAL");
  return path.resolve(raw);
}

/** Resolve symlinks in the longest existing prefix so apply writes use a canonical root. */
function canonicalConfigRoot(configRoot: string): string {
  const resolved = path.resolve(configRoot);
  const tail: string[] = [];
  let current = resolved;
  for (;;) {
    try {
      const real = realpathSync(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw new BackupError("Backup config root cannot be resolved", "INVALID_BACKUP");
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isInsideConfigRoot(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

function assertSafeDirectoryPath(root: string, dir: string): void {
  const resolved = path.resolve(dir);
  if (!isInsideConfigRoot(root, resolved)) throw new BackupError("Backup target directory escapes the config root", "INVALID_BACKUP");
  const parts = path.relative(root, resolved).split(path.sep).filter(Boolean);
  let current = root;
  for (const part of parts) {
    if (part === "." || part === "..") throw new BackupError("Backup target directory is unsafe", "INVALID_BACKUP");
    current = path.join(current, part);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch (error: any) {
      if (error?.code === "ENOENT") return;
      throw new BackupError("Backup target directory cannot be inspected", "INVALID_BACKUP");
    }
    if (stat.isSymbolicLink()) throw new BackupError("Backup target directory must not be a symbolic link", "INVALID_BACKUP");
    if (!stat.isDirectory()) throw new BackupError("Backup target directory is not a directory", "INVALID_BACKUP");
  }
}

function assertSafeTargetPath(root: string, absPath: string): void {
  const resolved = path.resolve(absPath);
  if (!isInsideConfigRoot(root, resolved) || resolved === root) {
    throw new BackupError("Backup target path escapes the config root", "INVALID_BACKUP");
  }
  const parts = path.relative(root, resolved).split(path.sep).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part === "." || part === "..")) {
    throw new BackupError("Backup target path is unsafe", "INVALID_BACKUP");
  }
  let current = root;
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch (error: any) {
      if (error?.code === "ENOENT") return;
      throw new BackupError("Backup target path cannot be inspected", "INVALID_BACKUP");
    }
    if (stat.isSymbolicLink()) throw new BackupError("Backup target path must not traverse symbolic links", "INVALID_BACKUP");
    if (i < parts.length - 1) {
      if (!stat.isDirectory()) throw new BackupError("Backup target parent is not a directory", "INVALID_BACKUP");
    } else if (!stat.isFile()) {
      throw new BackupError("Backup target path is unsafe", "INVALID_BACKUP");
    }
  }
}

function ensureSafeDir(root: string, dir: string): void {
  const resolved = path.resolve(dir);
  if (!isInsideConfigRoot(root, resolved)) throw new BackupError("Backup target directory escapes the config root", "INVALID_BACKUP");
  const parts = path.relative(root, resolved).split(path.sep).filter(Boolean);
  let current = root;
  try {
    const rootStat = lstatSync(current);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new BackupError("Backup config root is unsafe", "INVALID_BACKUP");
  } catch (error: any) {
    if (error instanceof BackupError) throw error;
    if (error?.code !== "ENOENT") throw new BackupError("Backup config root cannot be inspected", "INVALID_BACKUP");
    try {
      mkdirSync(current, { recursive: true, mode: 0o700 });
    } catch {
      throw new BackupError("Failed to create backup config root", "EIO");
    }
  }
  for (const part of parts) {
    if (part === "." || part === "..") throw new BackupError("Backup target directory is unsafe", "INVALID_BACKUP");
    current = path.join(current, part);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw new BackupError("Backup target directory cannot be inspected", "INVALID_BACKUP");
      try {
        mkdirSync(current, { mode: 0o700 });
        stat = lstatSync(current);
      } catch {
        throw new BackupError("Failed to create backup target directory", "EIO");
      }
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new BackupError("Backup target directory is unsafe", "INVALID_BACKUP");
    try {
      chmodSync(current, 0o700);
    } catch {
      // best effort
    }
  }
}

export function validatePassphrase(value: unknown): string {
  if (typeof value !== "string") throw new BackupError("Backup passphrase is required", "INVALID_PASSPHRASE");
  if (value.length < BACKUP_MIN_PASSPHRASE_CHARS) {
    throw new BackupError(`Backup passphrase must be at least ${BACKUP_MIN_PASSPHRASE_CHARS} characters`, "INVALID_PASSPHRASE");
  }
  if (value.length > BACKUP_MAX_PASSPHRASE_CHARS) {
    throw new BackupError(`Backup passphrase must be at most ${BACKUP_MAX_PASSPHRASE_CHARS} characters`, "INVALID_PASSPHRASE");
  }
  if (value.includes("\0")) throw new BackupError("Backup passphrase contains invalid characters", "INVALID_PASSPHRASE");
  return value;
}

export function validateBackupPath(value: unknown): string {
  if (typeof value !== "string") throw new BackupError("Backup path must be a string", "EINVAL");
  const raw = value.trim();
  if (!raw) throw new BackupError("Backup path is required", "EINVAL");
  if (raw.includes("\0")) throw new BackupError("Backup path contains invalid characters", "EINVAL");
  if (raw.length > 1024) throw new BackupError("Backup path is too long", "EINVAL");
  if (!path.isAbsolute(raw)) throw new BackupError("Backup path must be absolute", "EINVAL");
  if (raw.split(/[\\/]+/).includes("..")) throw new BackupError("Backup path must not contain parent segments", "EINVAL");
  const resolved = path.resolve(raw);
  if (resolved === path.parse(resolved).root) throw new BackupError("Backup path must not be a filesystem root", "EINVAL");
  for (const root of FORBIDDEN_ROOTS) {
    if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) {
      throw new BackupError("Backup path must not point into a system directory", "EINVAL");
    }
  }
  try {
    if (existsSync(resolved)) {
      const stat = lstatSync(resolved);
      if (stat.isDirectory()) throw new BackupError("Backup path points to a directory", "EINVAL");
      if (stat.isSymbolicLink()) throw new BackupError("Backup path must not be a symbolic link", "EINVAL");
    }
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError("Failed to inspect backup path", "EIO");
  }
  return resolved;
}

function readBackupFileBounded(filePath: unknown): Buffer {
  const resolved = validateBackupPath(filePath);
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(resolved);
  } catch {
    throw new BackupError("Backup file not found", "EINVAL");
  }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new BackupError("Backup file is not a regular file", "INVALID_BACKUP");
  if (stat.size <= 0) throw new BackupError("Backup file is empty", "INVALID_BACKUP");
  if (stat.size > BACKUP_MAX_FILE_BYTES) throw new BackupError("Backup file is too large (max 50 MB)", "ETOOLARGE");
  try {
    return readFileSync(resolved);
  } catch {
    throw new BackupError("Failed to read backup file", "EIO");
  }
}

export function readBackupFile(filePath: unknown): Buffer {
  return readBackupFileBounded(filePath);
}

function decodeBase64Field(value: unknown, label: string, minBytes: number, maxBytes: number): Buffer {
  if (typeof value !== "string" || !value || value.length > BACKUP_MAX_FILE_BYTES || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new BackupError(`Invalid backup ${label}`, "INVALID_BACKUP");
  }
  let buffer: Buffer;
  try {
    buffer = Buffer.from(value, "base64");
  } catch {
    throw new BackupError(`Invalid backup ${label}`, "INVALID_BACKUP");
  }
  if (buffer.length < minBytes || buffer.length > maxBytes) throw new BackupError(`Invalid backup ${label}`, "INVALID_BACKUP");
  return buffer;
}

function isPowerOfTwo(value: number): boolean {
  return Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

function deriveKey(passphrase: string, salt: Buffer, N: number, r: number, p: number, keyLen: number): Buffer {
  try {
    return scryptSync(passphrase, salt, keyLen, { N, r, p, maxmem: 256 * 1024 * 1024 });
  } catch {
    throw new BackupError("Failed to derive backup key", "INVALID_BACKUP");
  }
}

function encryptPayload(payload: BackupPayload, passphrase: string): BackupEnvelope {
  const createdAt = payload.createdAt;
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const { N, r, p, keyLen } = BACKUP_DEFAULT_SCRYPT;
  const key = deriveKey(passphrase, salt, N, r, p, keyLen);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  if (plaintext.length > BACKUP_MAX_UNCOMPRESSED_BYTES) {
    throw new BackupError("Backup content is too large (max 20 MB)", "ETOOLARGE");
  }
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(`${BACKUP_FORMAT}:${BACKUP_VERSION}`, "utf8"));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      createdAt,
      kdf: { name: "scrypt", N, r, p, keyLen, salt: salt.toString("base64") },
      cipher: { alg: "aes-256-gcm", iv: iv.toString("base64"), tag: tag.toString("base64") },
      ciphertext: encrypted.toString("base64"),
    };
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError("Failed to encrypt backup", "EIO");
  }
}

function parseEnvelope(input: Buffer | string): BackupEnvelope {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(String(input ?? ""), "utf8");
  if (buffer.length <= 0) throw new BackupError("Backup is empty", "INVALID_BACKUP");
  if (buffer.length > BACKUP_MAX_FILE_BYTES) throw new BackupError("Backup file is too large (max 50 MB)", "ETOOLARGE");
  let parsed: unknown;
  try {
    parsed = JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new BackupError("Backup file is not valid JSON", "INVALID_BACKUP");
  }
  if (!isPlainObject(parsed)) throw new BackupError("Backup file is invalid", "INVALID_BACKUP");
  if (parsed.format !== BACKUP_FORMAT) throw new BackupError("Backup file format is not pi-nook-backup", "INVALID_BACKUP");
  if (parsed.version !== BACKUP_VERSION) {
    throw new BackupError("This backup version is not supported", "UNSUPPORTED_BACKUP_VERSION");
  }
  const allowed = new Set(["format", "version", "createdAt", "kdf", "cipher", "ciphertext"]);
  for (const key of Object.keys(parsed)) {
    if (!allowed.has(key)) throw new BackupError("Backup file contains unknown fields", "INVALID_BACKUP");
  }
  if (typeof parsed.createdAt !== "string" || !Number.isFinite(Date.parse(parsed.createdAt))) {
    throw new BackupError("Invalid backup timestamp", "INVALID_BACKUP");
  }
  const kdf = parsed.kdf;
  if (!isPlainObject(kdf) || kdf.name !== "scrypt") throw new BackupError("Invalid backup KDF", "INVALID_BACKUP");
  const kdfKeys = new Set(["name", "N", "r", "p", "keyLen", "salt"]);
  for (const key of Object.keys(kdf)) if (!kdfKeys.has(key)) throw new BackupError("Invalid backup KDF", "INVALID_BACKUP");
  const bounds = BACKUP_SCRYPT_BOUNDS;
  if (
    !isPowerOfTwo(kdf.N) ||
    kdf.N < bounds.minN ||
    kdf.N > bounds.maxN ||
    !Number.isInteger(kdf.r) ||
    kdf.r < 1 ||
    kdf.r > bounds.maxR ||
    !Number.isInteger(kdf.p) ||
    kdf.p < 1 ||
    kdf.p > bounds.maxP ||
    kdf.keyLen !== bounds.keyLen
  ) {
    throw new BackupError("Invalid backup KDF parameters", "INVALID_BACKUP");
  }
  const salt = decodeBase64Field(kdf.salt, "salt", 8, 64);
  const cipher = parsed.cipher;
  if (!isPlainObject(cipher) || cipher.alg !== "aes-256-gcm") throw new BackupError("Invalid backup cipher", "INVALID_BACKUP");
  const cipherKeys = new Set(["alg", "iv", "tag"]);
  for (const key of Object.keys(cipher)) if (!cipherKeys.has(key)) throw new BackupError("Invalid backup cipher", "INVALID_BACKUP");
  const iv = decodeBase64Field(cipher.iv, "IV", 12, 16);
  const tag = decodeBase64Field(cipher.tag, "auth tag", 16, 16);
  const ciphertext = decodeBase64Field(parsed.ciphertext, "ciphertext", 1, BACKUP_MAX_UNCOMPRESSED_BYTES + 1024 * 1024);
  void salt;
  void iv;
  void tag;
  void ciphertext;
  return {
    format: parsed.format,
    version: parsed.version,
    createdAt: parsed.createdAt,
    kdf: { name: kdf.name, N: kdf.N, r: kdf.r, p: kdf.p, keyLen: kdf.keyLen, salt: kdf.salt },
    cipher: { alg: cipher.alg, iv: cipher.iv, tag: cipher.tag },
    ciphertext: parsed.ciphertext,
  };
}

function decryptPayload(input: Buffer | string, passphraseInput: unknown): BackupPayload {
  const passphrase = validatePassphrase(passphraseInput);
  const envelope = parseEnvelope(input);
  const salt = Buffer.from(envelope.kdf.salt, "base64");
  const iv = Buffer.from(envelope.cipher.iv, "base64");
  const tag = Buffer.from(envelope.cipher.tag, "base64");
  const ciphertext = Buffer.from(envelope.ciphertext, "base64");
  const key = deriveKey(passphrase, salt, envelope.kdf.N, envelope.kdf.r, envelope.kdf.p, envelope.kdf.keyLen);
  let plaintext: Buffer;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(`${BACKUP_FORMAT}:${BACKUP_VERSION}`, "utf8"));
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BackupError("Wrong passphrase or corrupted backup file", "WRONG_PASSPHRASE_OR_CORRUPT");
  }
  if (plaintext.length > BACKUP_MAX_UNCOMPRESSED_BYTES) {
    throw new BackupError("Backup content is too large (max 20 MB)", "ETOOLARGE");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new BackupError("Backup payload is corrupted", "INVALID_BACKUP");
  }
  return validatePayload(parsed);
}

function assertSectionObject(value: unknown, label: string, allowedKeys: string[]): Record<string, any> {
  if (!isPlainObject(value)) throw new BackupError(`Invalid ${label} section`, "INVALID_BACKUP");
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new BackupError(`Invalid ${label} section`, "INVALID_BACKUP");
  }
  return value;
}

function validateSimpleDataSection(value: unknown, label: string): { data: Record<string, any> } {
  const section = assertSectionObject(value, label, ["data"]);
  if (!isPlainObject(section.data)) throw new BackupError(`Invalid ${label} section data`, "INVALID_BACKUP");
  assertSimpleSectionData(label, section.data);
  return { data: section.data };
}

const LOCALE_ID_RE = /^locale-[a-z0-9][a-z0-9-]{0,40}$/;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VAULT_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const VAULT_CATEGORIES = ["api_key", "token", "env", "other"];

function isSafeRelativePath(value: unknown, maxLen = 160): value is string {
  if (typeof value !== "string" || !value || value.length > maxLen) return false;
  if (value.includes("\0") || value.includes("\\") || value.startsWith("/")) return false;
  const parts = value.split("/");
  return parts.every((part) => part && part !== "." && part !== "..");
}

const THEME_ID_RE = /^theme-[a-z0-9][a-z0-9-]{0,56}$/;
const ROUTINE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const ROUTINE_TRIGGER_TYPES = ["interval", "daily", "weekly"];
const ROUTINE_ACTION_TYPES = ["prompt_session", "inbox_note", "notify"];
const ROUTINE_INBOX_KINDS = ["note", "task", "link", "idea", "snippet"];
const FOCUS_PHASES = ["focus", "short_break", "long_break"];
const FOCUS_ID_RE = /^[A-Za-z0-9_-]+$/;
const INBOX_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const INBOX_KINDS = ["note", "task", "link", "idea", "snippet"];
const INBOX_SOURCES = ["quick-capture", "spotlight", "manual", "assistant", "routine", "cli", "api"];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function invalidSectionData(label: string): never {
  throw new BackupError(`Invalid ${label} section data`, "INVALID_BACKUP");
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim()) && Number.isFinite(Date.parse(value));
}

function isOptionalString(value: unknown, maxLen: number): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === "string" && value.length <= maxLen && !value.includes("\0");
}

function validatePreferencesData(data: Record<string, any>): void {
  if (data.ui !== undefined && !isPlainObject(data.ui)) invalidSectionData("preferences");
  if (data.profiles !== undefined && !isPlainObject(data.profiles)) invalidSectionData("preferences");
  if (data.help !== undefined && !isPlainObject(data.help)) invalidSectionData("preferences");
  if (data.windowBounds !== undefined && !isPlainObject(data.windowBounds)) invalidSectionData("preferences");
  if (data.recentWorkspaces !== undefined && (!Array.isArray(data.recentWorkspaces) || data.recentWorkspaces.some((item) => typeof item !== "string"))) {
    invalidSectionData("preferences");
  }
}

function validateThemesData(data: Record<string, any>): void {
  if (data.version !== undefined && data.version !== 1) invalidSectionData("themes");
  if (!Array.isArray(data.themes) || data.themes.length > 48) invalidSectionData("themes");
  const builtinIds = new Set(THEME_BUILTINS.map((theme) => theme.id));
  const seen = new Set<string>();
  for (const raw of data.themes) {
    if (!isPlainObject(raw)) invalidSectionData("themes");
    if (typeof raw.id !== "string" || !THEME_ID_RE.test(raw.id) || builtinIds.has(raw.id) || seen.has(raw.id)) invalidSectionData("themes");
    if (typeof raw.name !== "string") invalidSectionData("themes");
    const name = raw.name.trim();
    if (name.length < 1 || name.length > 80) invalidSectionData("themes");
    if (raw.description !== undefined && (typeof raw.description !== "string" || raw.description.trim().length > 400)) invalidSectionData("themes");
    if (raw.source !== undefined && raw.source !== "custom" && raw.source !== "nook") invalidSectionData("themes");
    if (!normalizeThemeTokens(raw.tokens)) invalidSectionData("themes");
    if (raw.spec !== undefined && !normalizeThemeSpec(raw.spec)) invalidSectionData("themes");
    for (const key of ["createdAt", "updatedAt"]) {
      const value = raw[key];
      if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) invalidSectionData("themes");
    }
    seen.add(raw.id);
  }
}

function validateRoutinesData(data: Record<string, any>): void {
  if (data.version !== 1 || !Array.isArray(data.routines) || data.routines.length > 50) invalidSectionData("routines");
  const seen = new Set<string>();
  for (const raw of data.routines) {
    if (!isPlainObject(raw)) invalidSectionData("routines");
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || !ROUTINE_ID_RE.test(id) || seen.has(id)) invalidSectionData("routines");
    if (typeof raw.name !== "string") invalidSectionData("routines");
    const name = raw.name.replace(/\s+/g, " ").trim();
    if (!name || name.length > 80 || name.includes("\0")) invalidSectionData("routines");
    if (typeof raw.enabled !== "boolean") invalidSectionData("routines");
    if (!isIsoTimestamp(raw.createdAt) || raw.trigger === undefined || raw.action === undefined) invalidSectionData("routines");
    if (raw.updatedAt !== undefined && !isIsoTimestamp(raw.updatedAt)) invalidSectionData("routines");
    if (raw.description !== undefined && (typeof raw.description !== "string" || raw.description.length > 240)) invalidSectionData("routines");
    if (raw.workspace !== undefined && raw.workspace !== null) {
      if (typeof raw.workspace !== "string") invalidSectionData("routines");
      const workspace = raw.workspace.trim();
      if (!workspace || workspace.length > 1024 || workspace.includes("\0")) invalidSectionData("routines");
      if (!path.isAbsolute(workspace) || workspace.split(/[\\/]+/).includes("..")) invalidSectionData("routines");
    }
    if (raw.trigger !== undefined) {
      const trigger = raw.trigger;
      if (!isPlainObject(trigger) || typeof trigger.type !== "string" || !ROUTINE_TRIGGER_TYPES.includes(trigger.type)) invalidSectionData("routines");
      if (trigger.type === "interval") {
        if (typeof trigger.intervalMinutes !== "number" || !Number.isInteger(trigger.intervalMinutes) || trigger.intervalMinutes < 5 || trigger.intervalMinutes > 10080) {
          invalidSectionData("routines");
        }
      } else if (trigger.type === "daily") {
        if (typeof trigger.time !== "string" || !TIME_RE.test(trigger.time.trim())) invalidSectionData("routines");
      } else {
        if (!Array.isArray(trigger.days) || trigger.days.length === 0 || trigger.days.length > 7) invalidSectionData("routines");
        const days = new Set<number>();
        for (const day of trigger.days) {
          if (typeof day !== "number" || !Number.isInteger(day) || day < 0 || day > 6 || days.has(day)) invalidSectionData("routines");
          days.add(day);
        }
        if (typeof trigger.time !== "string" || !TIME_RE.test(trigger.time.trim())) invalidSectionData("routines");
      }
    }
    if (raw.action !== undefined) {
      const action = raw.action;
      if (!isPlainObject(action) || typeof action.type !== "string" || !ROUTINE_ACTION_TYPES.includes(action.type)) invalidSectionData("routines");
      if (action.type === "prompt_session") {
        if (typeof action.prompt !== "string" || !action.prompt.trim() || action.prompt.length > 8000 || action.prompt.includes("\0")) {
          invalidSectionData("routines");
        }
        if (action.sessionPath !== undefined && action.sessionPath !== null) {
          if (typeof action.sessionPath !== "string") invalidSectionData("routines");
          const sessionPath = action.sessionPath.trim();
          if (!sessionPath || sessionPath.length > 1024 || sessionPath.includes("\0")) invalidSectionData("routines");
          if (!path.isAbsolute(sessionPath) || sessionPath.split(/[\\/]+/).includes("..")) invalidSectionData("routines");
        }
      } else if (action.type === "inbox_note") {
        if (typeof action.text !== "string" || !action.text.trim() || action.text.length > 4000 || action.text.includes("\0")) invalidSectionData("routines");
        if (action.kind !== undefined && action.kind !== null && action.kind !== "" && (typeof action.kind !== "string" || !ROUTINE_INBOX_KINDS.includes(action.kind))) {
          invalidSectionData("routines");
        }
      } else {
        if (typeof action.title !== "string" || !action.title.trim() || action.title.length > 120 || action.title.includes("\0")) invalidSectionData("routines");
        if (typeof action.body !== "string" || !action.body.trim() || action.body.length > 1000 || action.body.includes("\0")) invalidSectionData("routines");
      }
    }
    seen.add(id);
  }
}

function validateFocusData(data: Record<string, any>): void {
  if (data.version !== 1) invalidSectionData("focus");
  if (data.history !== undefined && !Array.isArray(data.history)) invalidSectionData("focus");
  if ((data.history?.length || 0) > 200) invalidSectionData("focus");
  const validId = (value: unknown): boolean =>
    typeof value === "string" && value.trim().length > 0 && value.trim().length <= 80 && FOCUS_ID_RE.test(value.trim());
  const validTimestamp = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (data.active !== undefined && data.active !== null) {
    const active = data.active;
    if (!isPlainObject(active) || !validId(active.id) || typeof active.phase !== "string" || !FOCUS_PHASES.includes(active.phase)) invalidSectionData("focus");
    if (!validTimestamp(active.startedAt) || !validTimestamp(active.endsAt) || !validTimestamp(active.pausedTotalMs)) invalidSectionData("focus");
    if (typeof active.plannedMinutes !== "number" || !Number.isInteger(active.plannedMinutes) || active.plannedMinutes < 1 || active.plannedMinutes > 180) {
      invalidSectionData("focus");
    }
  }
  for (const raw of data.history || []) {
    if (!isPlainObject(raw) || !validId(raw.id) || typeof raw.phase !== "string" || !FOCUS_PHASES.includes(raw.phase)) invalidSectionData("focus");
    if (!validTimestamp(raw.startedAt) || !validTimestamp(raw.endedAt)) invalidSectionData("focus");
    if (typeof raw.plannedMinutes !== "number" || !Number.isFinite(raw.plannedMinutes) || raw.plannedMinutes < 0) invalidSectionData("focus");
    if (typeof raw.actualMinutes !== "number" || !Number.isFinite(raw.actualMinutes) || raw.actualMinutes < 0) invalidSectionData("focus");
    if (typeof raw.completed !== "boolean") invalidSectionData("focus");
  }
}

function validateInboxData(data: Record<string, any>): void {
  if (data.version !== undefined && data.version !== 1) invalidSectionData("inbox");
  if (data.items !== undefined && !Array.isArray(data.items)) invalidSectionData("inbox");
  if ((data.items?.length || 0) > 500) invalidSectionData("inbox");
  for (const raw of data.items || []) {
    if (!isPlainObject(raw)) invalidSectionData("inbox");
    if (typeof raw.id !== "string" || !INBOX_ID_RE.test(raw.id.trim())) invalidSectionData("inbox");
    if (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > 10000 || raw.text.includes("\0")) invalidSectionData("inbox");
    if (raw.kind !== undefined && (typeof raw.kind !== "string" || !INBOX_KINDS.includes(raw.kind))) invalidSectionData("inbox");
    if (raw.source !== undefined && raw.source !== null && raw.source !== "" && (typeof raw.source !== "string" || !INBOX_SOURCES.includes(raw.source))) {
      invalidSectionData("inbox");
    }
    if (raw.tags !== undefined) {
      if (!Array.isArray(raw.tags) || raw.tags.length > 12 || raw.tags.some((tag) => typeof tag !== "string" || tag.length > 64)) invalidSectionData("inbox");
    }
    if (raw.createdAt !== undefined && !isIsoTimestamp(raw.createdAt)) invalidSectionData("inbox");
    if (raw.updatedAt !== undefined && !isIsoTimestamp(raw.updatedAt)) invalidSectionData("inbox");
    if (raw.done !== undefined && typeof raw.done !== "boolean") invalidSectionData("inbox");
    if (raw.archived !== undefined && typeof raw.archived !== "boolean") invalidSectionData("inbox");
    if (!isOptionalString(raw.title, 200) || !isOptionalString(raw.sessionPath, 1024) || !isOptionalString(raw.workspace, 1024)) invalidSectionData("inbox");
  }
}

function validateIdeCommentsData(data: Record<string, any>): void {
  if (data.version !== undefined && data.version !== 1) invalidSectionData("ide-comments");
  if (data.comments !== undefined && !Array.isArray(data.comments)) invalidSectionData("ide-comments");
  if ((data.comments?.length || 0) > 500) invalidSectionData("ide-comments");
  for (const raw of data.comments || []) {
    if (!isPlainObject(raw)) invalidSectionData("ide-comments");
    if (typeof raw.id !== "string" || !raw.id.trim()) invalidSectionData("ide-comments");
    if (typeof raw.filePath !== "string" || !isSafeRelativePath(raw.filePath, 1024)) invalidSectionData("ide-comments");
    if (typeof raw.line !== "number" || !Number.isInteger(raw.line) || raw.line < 1 || raw.line > 1_000_000) invalidSectionData("ide-comments");
    if (typeof raw.text !== "string") invalidSectionData("ide-comments");
    const text = raw.text.replace(/\0/g, "").trim();
    if (!text || text.length > 4000) invalidSectionData("ide-comments");
    if (raw.resolved !== undefined && typeof raw.resolved !== "boolean") invalidSectionData("ide-comments");
    if (raw.author !== undefined && raw.author !== "user" && raw.author !== "agent") invalidSectionData("ide-comments");
    if (raw.workspaceRoot === undefined || typeof raw.workspaceRoot !== "string" || !path.isAbsolute(raw.workspaceRoot) || raw.workspaceRoot.includes("\0")) invalidSectionData("ide-comments");
    if (raw.createdAt !== undefined && typeof raw.createdAt !== "string") invalidSectionData("ide-comments");
    if (raw.updatedAt !== undefined && typeof raw.updatedAt !== "string") invalidSectionData("ide-comments");
    if (raw.anchor !== undefined && typeof raw.anchor !== "string") invalidSectionData("ide-comments");
  }
}

function validateRouterData(data: Record<string, any>): void {
  try {
    normalizeRouterConfig(data);
  } catch {
    invalidSectionData("router");
  }
}

function assertSimpleSectionData(id: string, data: Record<string, any>): void {
  switch (id) {
    case "preferences":
      validatePreferencesData(data);
      return;
    case "themes":
      validateThemesData(data);
      return;
    case "inbox":
      validateInboxData(data);
      return;
    case "routines":
      validateRoutinesData(data);
      return;
    case "router":
      validateRouterData(data);
      return;
    case "focus":
      validateFocusData(data);
      return;
    case "ide-comments":
      validateIdeCommentsData(data);
      return;
    default:
      invalidSectionData(id);
  }
}

function validateLocalesSection(value: unknown): { files: Array<{ id: string; data: Record<string, any> }> } {
  const section = assertSectionObject(value, "locales", ["files"]);
  if (!Array.isArray(section.files) || section.files.length > 32) throw new BackupError("Invalid locales section", "INVALID_BACKUP");
  const ids = new Set<string>();
  const files: Array<{ id: string; data: Record<string, any> }> = [];
  for (const item of section.files) {
    if (!isPlainObject(item)) throw new BackupError("Invalid locales section", "INVALID_BACKUP");
    for (const key of Object.keys(item)) if (key !== "id" && key !== "data") throw new BackupError("Invalid locales section", "INVALID_BACKUP");
    if (typeof item.id !== "string" || !LOCALE_ID_RE.test(item.id) || ids.has(item.id)) {
      throw new BackupError("Invalid locale pack id in backup", "INVALID_BACKUP");
    }
    if (!isPlainObject(item.data)) throw new BackupError("Invalid locale pack data in backup", "INVALID_BACKUP");
    const pack = normalizeLocalePack(item.data);
    if (!pack || pack.id !== item.id) throw new BackupError("Invalid locale pack data in backup", "INVALID_BACKUP");
    ids.add(item.id);
    files.push({ id: item.id, data: item.data });
  }
  return { files };
}

function validatePluginsSection(value: unknown): { plugins: Array<{ id: string; files: Array<{ name: string; content: string }> }>; enabled: string[] } {
  const section = assertSectionObject(value, "plugins", ["plugins", "enabled"]);
  if (!Array.isArray(section.plugins) || section.plugins.length > 32) throw new BackupError("Invalid plugins section", "INVALID_BACKUP");
  if (!Array.isArray(section.enabled)) throw new BackupError("Invalid plugins section", "INVALID_BACKUP");
  const plugins: Array<{ id: string; files: Array<{ name: string; content: string }> }> = [];
  const ids = new Set<string>();
  let totalBytes = 0;
  for (const item of section.plugins) {
    if (!isPlainObject(item)) throw new BackupError("Invalid plugin entry in backup", "INVALID_BACKUP");
    for (const key of Object.keys(item)) if (key !== "id" && key !== "files") throw new BackupError("Invalid plugin entry in backup", "INVALID_BACKUP");
    if (typeof item.id !== "string" || !PLUGIN_ID_RE.test(item.id) || ids.has(item.id)) {
      throw new BackupError("Invalid plugin id in backup", "INVALID_BACKUP");
    }
    if (!Array.isArray(item.files) || item.files.length === 0 || item.files.length > 32) {
      throw new BackupError("Invalid plugin files in backup", "INVALID_BACKUP");
    }
    const names = new Set<string>();
    const files: Array<{ name: string; content: string }> = [];
    for (const file of item.files) {
      if (!isPlainObject(file)) throw new BackupError("Invalid plugin file in backup", "INVALID_BACKUP");
      for (const key of Object.keys(file)) if (key !== "name" && key !== "content") throw new BackupError("Invalid plugin file in backup", "INVALID_BACKUP");
      if (!isSafeRelativePath(file.name) || names.has(file.name)) throw new BackupError("Invalid plugin file path in backup", "INVALID_BACKUP");
      if (typeof file.content !== "string" || file.content.length > 256 * 1024 || file.content.includes("\0")) {
        throw new BackupError("Invalid plugin file content in backup", "INVALID_BACKUP");
      }
      totalBytes += Buffer.byteLength(file.content);
      if (totalBytes > BACKUP_MAX_SECTION_BYTES) throw new BackupError("Plugins section is too large", "INVALID_BACKUP");
      names.add(file.name);
      files.push({ name: file.name, content: file.content });
    }
    const manifestFile = files.find((file) => file.name === "plugin.json");
    if (!manifestFile) throw new BackupError("Invalid plugin entry in backup", "INVALID_BACKUP");
    const manifest = parsePluginJson(manifestFile.content);
    if (!manifest || manifest.id !== item.id) throw new BackupError("Invalid plugin manifest in backup", "INVALID_BACKUP");
    if (manifest.entry) throw new BackupError("Code plugins are not supported in backups", "INVALID_BACKUP");
    const pluginFiles: Record<string, string> = {};
    for (const file of files) if (file.name !== "plugin.json") pluginFiles[file.name] = file.content;
    if (!validatePluginFiles(manifest, pluginFiles).files) throw new BackupError("Invalid plugin files in backup", "INVALID_BACKUP");
    ids.add(item.id);
    plugins.push({ id: item.id, files });
  }
  const enabled: string[] = [];
  for (const id of section.enabled) {
    if (typeof id !== "string" || !PLUGIN_ID_RE.test(id)) throw new BackupError("Invalid enabled plugin id in backup", "INVALID_BACKUP");
    if (!enabled.includes(id)) enabled.push(id);
  }
  return { plugins, enabled };
}

function validateVaultSection(value: unknown): { entries: VaultBackupSecretEntry[] } {
  const section = assertSectionObject(value, "vault", ["entries"]);
  if (!Array.isArray(section.entries) || section.entries.length > 200) throw new BackupError("Invalid vault section", "INVALID_BACKUP");
  const allowed = new Set(["name", "value", "description", "category", "env", "createdAt", "updatedAt"]);
  const names = new Set<string>();
  const entries: VaultBackupSecretEntry[] = [];
  for (const item of section.entries) {
    if (!isPlainObject(item)) throw new BackupError("Invalid vault secret in backup", "INVALID_BACKUP");
    for (const key of Object.keys(item)) if (!allowed.has(key)) throw new BackupError("Invalid vault secret field in backup", "INVALID_BACKUP");
    if (typeof item.name !== "string" || !VAULT_NAME_RE.test(item.name) || names.has(item.name.toUpperCase())) {
      throw new BackupError("Invalid vault secret name in backup", "INVALID_BACKUP");
    }
    if (typeof item.value !== "string" || item.value.length === 0 || item.value.length > 32 * 1024 || item.value.includes("\0")) {
      throw new BackupError("Invalid vault secret value in backup", "INVALID_BACKUP");
    }
    if (item.description !== undefined && (typeof item.description !== "string" || item.description.length > 240)) {
      throw new BackupError("Invalid vault secret description in backup", "INVALID_BACKUP");
    }
    if (item.category !== undefined && (typeof item.category !== "string" || !VAULT_CATEGORIES.includes(item.category))) {
      throw new BackupError("Invalid vault secret category in backup", "INVALID_BACKUP");
    }
    if (item.env !== undefined && typeof item.env !== "boolean") throw new BackupError("Invalid vault secret env flag in backup", "INVALID_BACKUP");
    if (item.createdAt !== undefined && (typeof item.createdAt !== "number" || !Number.isFinite(item.createdAt) || item.createdAt < 0)) {
      throw new BackupError("Invalid vault secret timestamp in backup", "INVALID_BACKUP");
    }
    if (item.updatedAt !== undefined && (typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt) || item.updatedAt < 0)) {
      throw new BackupError("Invalid vault secret timestamp in backup", "INVALID_BACKUP");
    }
    const entry: VaultBackupSecretEntry = {
      name: item.name,
      value: item.value,
      category: (item.category || "other") as VaultBackupSecretEntry["category"],
      env: item.env === true,
    };
    if (item.description) entry.description = item.description;
    if (item.createdAt !== undefined) entry.createdAt = Math.floor(item.createdAt);
    if (item.updatedAt !== undefined) entry.updatedAt = Math.floor(item.updatedAt);
    names.add(entry.name.toUpperCase());
    entries.push(entry);
  }
  return { entries };
}

const ACCESS_PROTOCOLS = ["ssh", "sftp", "ftp", "ftps"];
const ACCESS_AUTH_METHODS = ["password", "privateKey", "agent"];
const ACCESS_ID_RE = /^conn-[a-z0-9]{8,32}$/;
const ACCESS_PORT_DEFAULTS: Record<string, number> = { ssh: 22, sftp: 22, ftp: 21, ftps: 21 };

function validateAccessVaultSection(value: unknown): { entries: AccessBackupConnectionEntry[] } {
  const section = assertSectionObject(value, "access-vault", ["entries"]);
  if (!Array.isArray(section.entries) || section.entries.length > 200) throw new BackupError("Invalid access vault section", "INVALID_BACKUP");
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
  const ids = new Set<string>();
  const entries: AccessBackupConnectionEntry[] = [];
  for (const item of section.entries) {
    if (!isPlainObject(item)) throw new BackupError("Invalid access vault connection in backup", "INVALID_BACKUP");
    for (const key of Object.keys(item)) if (!allowed.has(key)) throw new BackupError("Invalid access vault connection field in backup", "INVALID_BACKUP");
    let id: string | undefined;
    if (item.id !== undefined) {
      if (typeof item.id !== "string" || !ACCESS_ID_RE.test(item.id) || ids.has(item.id)) {
        throw new BackupError("Invalid access vault connection id in backup", "INVALID_BACKUP");
      }
      id = item.id;
      ids.add(id);
    }
    if (typeof item.protocol !== "string" || !ACCESS_PROTOCOLS.includes(item.protocol)) {
      throw new BackupError("Invalid access vault protocol in backup", "INVALID_BACKUP");
    }
    const protocol = item.protocol as AccessBackupConnectionEntry["protocol"];
    if (typeof item.label !== "string" || !item.label.trim() || item.label.length > 80 || /[\u0000-\u001f\u007f]/.test(item.label) || containsAccessSecretPattern(item.label)) {
      throw new BackupError("Invalid access vault label in backup", "INVALID_BACKUP");
    }
    if (typeof item.host !== "string" || !item.host.trim() || item.host.length > 253 || /[\s\u0000-\u001f\u007f/\\@?#]/.test(item.host) || item.host.includes("://") || containsAccessSecretPattern(item.host)) {
      throw new BackupError("Invalid access vault host in backup", "INVALID_BACKUP");
    }
    let port: number;
    if (item.port === undefined) port = ACCESS_PORT_DEFAULTS[protocol];
    else if (typeof item.port === "number" && Number.isInteger(item.port) && item.port >= 1 && item.port <= 65535) port = item.port;
    else throw new BackupError("Invalid access vault port in backup", "INVALID_BACKUP");
    if (typeof item.username !== "string" || !item.username.trim() || item.username.length > 128 || /[\s\u0000-\u001f\u007f]/.test(item.username) || containsAccessSecretPattern(item.username)) {
      throw new BackupError("Invalid access vault username in backup", "INVALID_BACKUP");
    }
    if (typeof item.authMethod !== "string" || !ACCESS_AUTH_METHODS.includes(item.authMethod)) {
      throw new BackupError("Invalid access vault auth method in backup", "INVALID_BACKUP");
    }
    const authMethod = item.authMethod as AccessBackupConnectionEntry["authMethod"];
    if ((protocol === "ftp" || protocol === "ftps") && authMethod !== "password") {
      throw new BackupError("Invalid access vault auth method in backup", "INVALID_BACKUP");
    }
    if (item.notes !== undefined) {
      if (typeof item.notes !== "string" || item.notes.length > 240 || item.notes.includes("\0") || containsAccessSecretPattern(item.notes)) {
        throw new BackupError("Invalid access vault notes in backup", "INVALID_BACKUP");
      }
    }
    const secretLimits: Array<["password" | "privateKey" | "passphrase", number]> = [
      ["password", 4096],
      ["privateKey", 32 * 1024],
      ["passphrase", 4096],
    ];
    const secrets: Partial<Record<"password" | "privateKey" | "passphrase", string>> = {};
    for (const [field, limit] of secretLimits) {
      if (item[field] === undefined) continue;
      if (typeof item[field] !== "string" || item[field].length === 0 || item[field].length > limit || item[field].includes("\0")) {
        throw new BackupError("Invalid access vault credential in backup", "INVALID_BACKUP");
      }
      secrets[field] = item[field];
    }
    if (secrets.password !== undefined && authMethod !== "password") {
      throw new BackupError("Invalid access vault credential in backup", "INVALID_BACKUP");
    }
    if ((secrets.privateKey !== undefined || secrets.passphrase !== undefined) && authMethod !== "privateKey") {
      throw new BackupError("Invalid access vault credential in backup", "INVALID_BACKUP");
    }
    if (authMethod === "password" && secrets.password === undefined) {
      throw new BackupError("Access vault password is missing in backup", "INVALID_BACKUP");
    }
    if (authMethod === "privateKey" && secrets.privateKey === undefined) {
      throw new BackupError("Access vault private key is missing in backup", "INVALID_BACKUP");
    }
    if (item.createdAt !== undefined && (typeof item.createdAt !== "number" || !Number.isFinite(item.createdAt) || item.createdAt < 0)) {
      throw new BackupError("Invalid access vault timestamp in backup", "INVALID_BACKUP");
    }
    if (item.updatedAt !== undefined && (typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt) || item.updatedAt < 0)) {
      throw new BackupError("Invalid access vault timestamp in backup", "INVALID_BACKUP");
    }
    const entry: AccessBackupConnectionEntry = {
      protocol,
      label: item.label,
      host: item.host,
      port,
      username: item.username,
      authMethod,
    };
    if (id) entry.id = id;
    if (item.notes) entry.notes = item.notes;
    if (secrets.password !== undefined) entry.password = secrets.password;
    if (secrets.privateKey !== undefined) entry.privateKey = secrets.privateKey;
    if (secrets.passphrase !== undefined) entry.passphrase = secrets.passphrase;
    if (item.createdAt !== undefined) entry.createdAt = Math.floor(item.createdAt);
    if (item.updatedAt !== undefined) entry.updatedAt = Math.floor(item.updatedAt);
    entries.push(entry);
  }
  return { entries };
}

function validatePayload(raw: unknown): BackupPayload {
  if (!isPlainObject(raw)) throw new BackupError("Backup payload is invalid", "INVALID_BACKUP");
  if (raw.format !== BACKUP_PAYLOAD_FORMAT) throw new BackupError("Backup payload format is invalid", "INVALID_BACKUP");
  if (raw.version !== BACKUP_VERSION) throw new BackupError("Backup payload version is not supported", "UNSUPPORTED_BACKUP_VERSION");
  const allowed = new Set(["format", "version", "createdAt", "appVersion", "sections"]);
  for (const key of Object.keys(raw)) if (!allowed.has(key)) throw new BackupError("Backup payload contains unknown fields", "INVALID_BACKUP");
  if (typeof raw.createdAt !== "string" || !Number.isFinite(Date.parse(raw.createdAt))) {
    throw new BackupError("Invalid backup payload timestamp", "INVALID_BACKUP");
  }
  let appVersion: string | undefined;
  if (raw.appVersion !== undefined) {
    if (typeof raw.appVersion !== "string" || raw.appVersion.length > 64) throw new BackupError("Invalid backup app version", "INVALID_BACKUP");
    appVersion = raw.appVersion;
  }
  if (!isPlainObject(raw.sections)) throw new BackupError("Backup payload sections are invalid", "INVALID_BACKUP");
  const sections: Partial<Record<BackupSectionId, any>> = {};
  let totalBytes = 0;
  for (const [id, value] of Object.entries(raw.sections)) {
    if (!(BACKUP_SECTION_IDS as readonly string[]).includes(id)) throw new BackupError("Backup contains an unknown section", "INVALID_BACKUP");
    const sectionId = id as BackupSectionId;
    let normalized: any;
    if (sectionId === "locales") normalized = validateLocalesSection(value);
    else if (sectionId === "plugins") normalized = validatePluginsSection(value);
    else if (sectionId === "vault") normalized = validateVaultSection(value);
    else if (sectionId === "access-vault") normalized = validateAccessVaultSection(value);
    else normalized = validateSimpleDataSection(value, sectionId);
    const bytes = Buffer.byteLength(JSON.stringify(normalized), "utf8");
    if (bytes > BACKUP_MAX_SECTION_BYTES) throw new BackupError(`Backup section ${sectionId} is too large`, "INVALID_BACKUP");
    totalBytes += bytes;
    if (totalBytes > BACKUP_MAX_UNCOMPRESSED_BYTES) throw new BackupError("Backup content is too large (max 20 MB)", "ETOOLARGE");
    sections[sectionId] = normalized;
  }
  const payload: BackupPayload = {
    format: BACKUP_PAYLOAD_FORMAT,
    version: BACKUP_VERSION,
    createdAt: raw.createdAt,
    sections,
  };
  if (appVersion) payload.appVersion = appVersion;
  return payload;
}

function sectionCount(id: BackupSectionId, section: any): number {
  if (!section) return 0;
  if (id === "locales") return Array.isArray(section.files) ? section.files.length : 0;
  if (id === "plugins") return Array.isArray(section.plugins) ? section.plugins.length : 0;
  if (id === "vault") return Array.isArray(section.entries) ? section.entries.length : 0;
  if (id === "access-vault") return Array.isArray(section.entries) ? section.entries.length : 0;
  return 1;
}

function sectionBytes(section: any): number {
  try {
    return Buffer.byteLength(JSON.stringify(section), "utf8");
  } catch {
    return 0;
  }
}

function normalizeSelectedSections(raw: unknown, includeSecrets: boolean): BackupSectionId[] {
  if (raw === undefined) {
    const selected: BackupSectionId[] = [...BACKUP_NON_SECRET_SECTION_IDS];
    if (includeSecrets) selected.push("vault", "access-vault");
    return selected;
  }
  if (!Array.isArray(raw)) throw new BackupError("Backup sections must be an array", "EINVAL");
  const selected: BackupSectionId[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !(BACKUP_SECTION_IDS as readonly string[]).includes(item)) {
      throw new BackupError("Unknown backup section", "EINVAL");
    }
    const id = item as BackupSectionId;
    if (id === "vault" && !includeSecrets) throw new BackupError("Vault secrets require includeSecrets", "EINVAL");
    if (id === "access-vault" && !includeSecrets) throw new BackupError("SSH/FTP access profiles require includeSecrets", "EINVAL");
    if (!selected.includes(id)) selected.push(id);
  }
  if (includeSecrets && !selected.includes("vault")) selected.push("vault");
  if (includeSecrets && !selected.includes("access-vault")) selected.push("access-vault");
  return selected;
}

function readJsonFileBounded(file: string, maxBytes: number): Record<string, any> | null {
  try {
    if (!existsSync(file)) return null;
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null;
    let raw = readFileSync(file, "utf8");
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readTextFileBounded(file: string, maxBytes: number): string | null {
  try {
    if (!existsSync(file)) return null;
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null;
    const content = readFileSync(file, "utf8");
    return content.includes("\0") ? null : content;
  } catch {
    return null;
  }
}

function collectLocales(configRoot: string): { files: Array<{ id: string; data: Record<string, any> }> } | null {
  const dir = path.join(configRoot, "locales");
  let entries: string[];
  try {
    if (!existsSync(dir)) return null;
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  const files: Array<{ id: string; data: Record<string, any> }> = [];
  for (const name of entries.sort()) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!LOCALE_ID_RE.test(id)) continue;
    const data = readJsonFileBounded(path.join(dir, name), 256 * 1024);
    if (!data) continue;
    const pack = normalizeLocalePack(data);
    if (!pack || pack.id !== id) continue;
    files.push({ id, data });
    if (files.length >= 32) break;
  }
  return files.length > 0 ? { files } : null;
}

function collectPlugins(configRoot: string): { plugins: Array<{ id: string; files: Array<{ name: string; content: string }> }>; enabled: string[] } | null {
  const root = path.join(configRoot, "plugins");
  let entries: string[];
  try {
    if (!existsSync(root)) return null;
    const stat = lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    entries = readdirSync(root);
  } catch {
    return null;
  }
  const plugins: Array<{ id: string; files: Array<{ name: string; content: string }> }> = [];
  for (const id of entries.sort()) {
    if (!PLUGIN_ID_RE.test(id)) continue;
    const dir = path.join(root, id);
    try {
      const dirStat = lstatSync(dir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
    } catch {
      continue;
    }
    const manifestText = readTextFileBounded(path.join(dir, "plugin.json"), 64 * 1024);
    if (!manifestText) continue;
    const manifest = parsePluginJson(manifestText);
    if (!manifest || manifest.id !== id) continue;
    // Skip code plugins (entries execute local code); only data-only plugins are backed up.
    if (manifest.entry) continue;
    const files: Array<{ name: string; content: string }> = [{ name: "plugin.json", content: manifestText }];
    let ok = true;
    let totalBytes = Buffer.byteLength(manifestText);
    if (Array.isArray(manifest.skills)) {
      for (const rel of manifest.skills) {
        if (!isSafeRelativePath(rel) || !rel.endsWith(".md")) {
          ok = false;
          break;
        }
        const content = readTextFileBounded(path.join(dir, ...rel.split("/")), 128 * 1024);
        if (!content) {
          ok = false;
          break;
        }
        totalBytes += Buffer.byteLength(content);
        if (totalBytes > BACKUP_MAX_SECTION_BYTES) {
          ok = false;
          break;
        }
        files.push({ name: rel, content });
      }
    }
    if (!ok) continue;
    plugins.push({ id, files });
    if (plugins.length >= 32) break;
  }
  let enabled: string[] = [];
  const registry = readJsonFileBounded(path.join(configRoot, "plugins.json"), 64 * 1024);
  if (registry && Array.isArray(registry.enabled)) {
    enabled = registry.enabled.filter((id: unknown): id is string => typeof id === "string" && PLUGIN_ID_RE.test(id));
  }
  if (plugins.length === 0 && enabled.length === 0) return null;
  return { plugins, enabled: enabled.filter((id) => plugins.some((plugin) => plugin.id === id)) };
}

function writeAtomicFile(absPath: string, content: string | Buffer, mode: number, safeRoot?: string): void {
  const dir = path.dirname(absPath);
  if (safeRoot) {
    ensureSafeDir(safeRoot, dir);
    try {
      const existing = lstatSync(absPath);
      if (existing.isSymbolicLink() || !existing.isFile()) throw new BackupError("Backup target path is unsafe", "INVALID_BACKUP");
    } catch (error: any) {
      if (error instanceof BackupError) throw error;
      if (error?.code !== "ENOENT") throw new BackupError("Backup target path cannot be inspected", "INVALID_BACKUP");
    }
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      // best effort
    }
  }
  const tmp = path.join(dir, `.${path.basename(absPath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, "wx", mode);
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    let offset = 0;
    while (offset < buffer.length) {
      offset += writeSync(fd, buffer, offset, buffer.length - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    try {
      chmodSync(tmp, mode);
    } catch {
      // best effort
    }
    renameSync(tmp, absPath);
    try {
      chmodSync(absPath, mode);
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
        // ignore
      }
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw error instanceof BackupError ? error : new BackupError("Failed to write backup file", "EIO");
  }
}

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function buildExportPayload(
  configRoot: string,
  selected: BackupSectionId[],
  includeSecrets: boolean,
  deps: BackupDeps,
): { sections: Partial<Record<BackupSectionId, any>>; skipped: Array<{ section: BackupSectionId; reason: string }> } {
  const sections: Partial<Record<BackupSectionId, any>> = {};
  const skipped: Array<{ section: BackupSectionId; reason: string }> = [];
  const simpleFiles: Array<[BackupNonSecretSectionId, string]> = [
    ["preferences", "prefs.json"],
    ["themes", "themes.json"],
    ["inbox", "inbox.json"],
    ["routines", "routines.json"],
    ["router", "router.json"],
    ["focus", "focus-sessions.json"],
    ["ide-comments", "ide/comments.json"],
  ];
  for (const id of selected) {
    if (id === "vault") {
      if (!includeSecrets) throw new BackupError("Vault secrets require includeSecrets", "EINVAL");
      const vault = deps.vault;
      if (!vault || !vault.available()) throw new BackupError("Secrets vault is unavailable; cannot include secrets", "VAULT_UNAVAILABLE");
      let exported: unknown;
      try {
        exported = vault.exportSecretsForBackup();
      } catch (error) {
        if (error instanceof BackupError) throw error;
        const code = (error as any)?.code === "VAULT_UNAVAILABLE" ? "VAULT_UNAVAILABLE" : "INVALID_BACKUP";
        throw new BackupError(code === "VAULT_UNAVAILABLE" ? "Secrets vault is unavailable; cannot include secrets" : "Failed to export vault secrets", code);
      }
      const entries = isPlainObject(exported) && Array.isArray(exported.entries) ? exported.entries : null;
      if (!entries) throw new BackupError("Vault export returned invalid data", "INVALID_BACKUP");
      sections.vault = validateVaultSection({ entries });
      continue;
    }
    if (id === "access-vault") {
      if (!includeSecrets) throw new BackupError("SSH/FTP access profiles require includeSecrets", "EINVAL");
      const accessVault = deps.accessVault;
      if (!accessVault) {
        skipped.push({ section: "access-vault", reason: "No SSH/FTP access vault adapter" });
        continue;
      }
      if (!accessVault.available()) {
        throw new BackupError("Access vault is unavailable; cannot include SSH/FTP connections", "VAULT_UNAVAILABLE");
      }
      let exported: unknown;
      try {
        exported = accessVault.exportConnectionsForBackup();
      } catch (error) {
        if (error instanceof BackupError) throw error;
        const code = (error as any)?.code === "VAULT_UNAVAILABLE" ? "VAULT_UNAVAILABLE" : "INVALID_BACKUP";
        throw new BackupError(
          code === "VAULT_UNAVAILABLE" ? "Access vault is unavailable; cannot include SSH/FTP connections" : "Failed to export SSH/FTP access profiles",
          code,
        );
      }
      const entries = isPlainObject(exported) && Array.isArray(exported.entries) ? exported.entries : null;
      if (!entries) throw new BackupError("Access vault export returned invalid data", "INVALID_BACKUP");
      if (entries.length === 0) {
        skipped.push({ section: "access-vault", reason: "No SSH/FTP connections found" });
        continue;
      }
      sections["access-vault"] = validateAccessVaultSection({ entries });
      continue;
    }
    if (id === "locales") {
      const locales = collectLocales(configRoot);
      if (!locales) skipped.push({ section: "locales", reason: "No custom locale packs found" });
      else sections.locales = validateLocalesSection(locales);
      continue;
    }
    if (id === "plugins") {
      const plugins = collectPlugins(configRoot);
      if (!plugins) skipped.push({ section: "plugins", reason: "No data-only plugins found" });
      else {
        try {
          sections.plugins = validatePluginsSection(plugins);
        } catch (error) {
          if (error instanceof BackupError && /too large/i.test(error.message)) {
            throw new BackupError("Backup section plugins is too large (max 4 MB)", "ETOOLARGE");
          }
          throw error;
        }
      }
      continue;
    }
    const entry = simpleFiles.find(([fileId]) => fileId === id);
    if (!entry) {
      skipped.push({ section: id, reason: "Unsupported section" });
      continue;
    }
    const data = readJsonFileBounded(path.join(configRoot, entry[1]), BACKUP_MAX_SECTION_BYTES);
    if (!data) {
      skipped.push({ section: id, reason: "Source file missing or invalid" });
      continue;
    }
    try {
      assertSimpleSectionData(id, data);
    } catch {
      skipped.push({ section: id, reason: "Source file has an invalid schema" });
      continue;
    }
    sections[id] = { data };
  }
  // Enforce the same per-section cap as validatePayload before encrypting/writing,
  // so a backup produced by export can always be previewed and applied.
  for (const id of Object.keys(sections) as BackupSectionId[]) {
    const bytes = Buffer.byteLength(JSON.stringify(sections[id]), "utf8");
    if (bytes > BACKUP_MAX_SECTION_BYTES) {
      throw new BackupError(`Backup section ${id} is too large (max 4 MB)`, "ETOOLARGE");
    }
  }
  return { sections, skipped };
}

export function exportBackup(options: BackupExportOptions, deps: BackupDeps = {}): BackupExportResult {
  if (!isPlainObject(options)) throw new BackupError("Backup export options are required", "EINVAL");
  const allowed = new Set(["configRoot", "targetPath", "passphrase", "sections", "includeSecrets", "overwrite"]);
  for (const key of Object.keys(options)) if (!allowed.has(key)) throw new BackupError(`Unknown backup export option: ${key}`, "EINVAL");
  const configRoot = normalizeConfigRoot(options.configRoot);
  const targetPath = validateBackupPath(options.targetPath);
  const passphrase = validatePassphrase(options.passphrase);
  if (options.includeSecrets !== undefined && typeof options.includeSecrets !== "boolean") {
    throw new BackupError("includeSecrets must be a boolean", "EINVAL");
  }
  const includeSecrets = options.includeSecrets === true;
  if (options.overwrite !== undefined && typeof options.overwrite !== "boolean") {
    throw new BackupError("overwrite must be a boolean", "EINVAL");
  }
  if (existsSync(targetPath) && options.overwrite !== true) {
    throw new BackupError("Backup file already exists; confirm overwrite to replace it", "EEXIST");
  }
  const selected = normalizeSelectedSections(options.sections, includeSecrets);
  const { sections, skipped } = buildExportPayload(configRoot, selected, includeSecrets, deps);
  const now = deps.now || (() => Date.now());
  const createdAt = new Date(now()).toISOString();
  const payload: BackupPayload = {
    format: BACKUP_PAYLOAD_FORMAT,
    version: BACKUP_VERSION,
    createdAt,
    sections,
  };
  if (typeof deps.appVersion === "string" && deps.appVersion) payload.appVersion = deps.appVersion.slice(0, 64);
  const payloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
  if (payloadBytes > BACKUP_MAX_UNCOMPRESSED_BYTES) throw new BackupError("Backup content is too large (max 20 MB)", "ETOOLARGE");
  const envelope = encryptPayload(payload, passphrase);
  const text = jsonText(envelope);
  if (Buffer.byteLength(text) > BACKUP_MAX_FILE_BYTES) throw new BackupError("Backup file is too large (max 50 MB)", "ETOOLARGE");
  writeAtomicFile(targetPath, text, 0o600);
  const counts: Partial<Record<BackupSectionId, number>> = {};
  for (const id of Object.keys(sections) as BackupSectionId[]) counts[id] = sectionCount(id, sections[id]);
  return {
    ok: true,
    path: targetPath,
    sizeBytes: Buffer.byteLength(text),
    sections: BACKUP_SECTION_IDS.filter((id) => Boolean(sections[id])),
    includeSecrets: Boolean(sections.vault || sections["access-vault"]),
    counts,
    skipped,
  };
}

export function previewBackup(buffer: Buffer | string, passphrase: unknown): BackupPreview {
  const payload = decryptPayload(buffer, passphrase);
  const sections: BackupPreviewSection[] = [];
  let totalBytes = 0;
  for (const id of BACKUP_SECTION_IDS) {
    const section = payload.sections[id];
    if (!section) continue;
    const bytes = sectionBytes(section);
    totalBytes += bytes;
    sections.push({ id, count: sectionCount(id, section), bytes });
  }
  const preview: BackupPreview = {
    createdAt: payload.createdAt,
    includeSecrets: Boolean(payload.sections.vault || payload.sections["access-vault"]),
    sections,
    totalBytes,
  };
  if (payload.appVersion) preview.appVersion = payload.appVersion;
  return preview;
}

function buildApplyOps(configRoot: string, id: BackupSectionId, section: any, nowMs: number): BackupFileOp[] {
  const simplePaths: Partial<Record<BackupSectionId, string>> = {
    preferences: "prefs.json",
    themes: "themes.json",
    inbox: "inbox.json",
    routines: "routines.json",
    router: "router.json",
    focus: "focus-sessions.json",
    "ide-comments": "ide/comments.json",
  };
  const simple = simplePaths[id];
  if (simple) {
    const target = path.join(configRoot, simple);
    assertSafeTargetPath(configRoot, target);
    return [{ absPath: target, content: jsonText(section.data), mode: 0o600 }];
  }
  if (id === "locales") {
    const dir = path.join(configRoot, "locales");
    assertSafeDirectoryPath(configRoot, dir);
    return (section.files as Array<{ id: string; data: Record<string, any> }>).map((file) => {
      const target = path.join(dir, `${file.id}.json`);
      assertSafeTargetPath(configRoot, target);
      return {
        absPath: target,
        content: jsonText(file.data),
        mode: 0o600,
      };
    });
  }
  if (id === "plugins") {
    const ops: BackupFileOp[] = [];
    const pluginsRoot = path.join(configRoot, "plugins");
    assertSafeDirectoryPath(configRoot, pluginsRoot);
    for (const plugin of section.plugins as Array<{ id: string; files: Array<{ name: string; content: string }> }>) {
      const pluginDir = path.join(pluginsRoot, plugin.id);
      assertSafeDirectoryPath(configRoot, pluginDir);
      for (const file of plugin.files) {
        if (!isSafeRelativePath(file.name)) throw new BackupError("Invalid plugin file path in backup", "INVALID_BACKUP");
        const target = path.resolve(pluginDir, ...file.name.split("/"));
        const rootResolved = path.resolve(pluginDir);
        if (!target.startsWith(`${rootResolved}${path.sep}`)) throw new BackupError("Invalid plugin file path in backup", "INVALID_BACKUP");
        assertSafeTargetPath(configRoot, target);
        ops.push({ absPath: target, content: file.content, mode: 0o600 });
      }
    }
    const enabled = (section.enabled as string[]).filter((pluginId) => (section.plugins as Array<{ id: string }>).some((plugin) => plugin.id === pluginId));
    const pluginsJson = path.join(configRoot, "plugins.json");
    assertSafeTargetPath(configRoot, pluginsJson);
    ops.push({
      absPath: pluginsJson,
      content: jsonText({ version: 1, enabled, updatedAt: nowMs }),
      mode: 0o600,
    });
    return ops;
  }
  return [];
}

interface FileTransaction {
  apply(): void;
  rollback(): void;
}

function createFileTransaction(ops: BackupFileOp[], configRoot: string): FileTransaction {
  const backups = new Map<string, { exists: boolean; content?: Buffer; mode?: number }>();
  for (const op of ops) {
    assertSafeTargetPath(configRoot, op.absPath);
    if (backups.has(op.absPath)) continue;
    try {
      if (existsSync(op.absPath)) {
        const stat = lstatSync(op.absPath);
        if (stat.isSymbolicLink() || !stat.isFile()) throw new BackupError("Backup target path is unsafe", "INVALID_BACKUP");
        backups.set(op.absPath, { exists: true, content: readFileSync(op.absPath), mode: stat.mode & 0o777 });
      } else {
        backups.set(op.absPath, { exists: false });
      }
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError("Failed to prepare backup apply transaction", "EIO");
    }
  }
  const applied: string[] = [];
  return {
    apply() {
      try {
        for (const op of ops) {
          assertSafeTargetPath(configRoot, op.absPath);
          writeAtomicFile(op.absPath, op.content, op.mode, configRoot);
          applied.push(op.absPath);
        }
      } catch (error) {
        this.rollback();
        throw error instanceof BackupError ? error : new BackupError("Failed to apply backup", "EIO");
      }
    },
    rollback() {
      for (const target of applied.reverse()) {
        const previous = backups.get(target);
        try {
          assertSafeTargetPath(configRoot, target);
          if (previous?.exists && previous.content !== undefined) {
            writeAtomicFile(target, previous.content, previous.mode || 0o600, configRoot);
          } else if (previous && !previous.exists && existsSync(target)) {
            unlinkSync(target);
          }
        } catch {
          // rollback best effort
        }
      }
      applied.length = 0;
    },
  };
}

export function applyBackup(
  buffer: Buffer | string,
  passphrase: unknown,
  options: BackupApplyOptions = {} as BackupApplyOptions,
  deps: BackupDeps = {},
): BackupApplyResult {
  if (options === undefined || options === null) options = {} as BackupApplyOptions;
  if (!isPlainObject(options)) throw new BackupError("Backup import options must be an object", "EINVAL");
  const allowed = new Set(["configRoot", "sections", "overwriteSecrets"]);
  for (const key of Object.keys(options)) if (!allowed.has(key)) throw new BackupError(`Unknown backup import option: ${key}`, "EINVAL");
  const configRoot = canonicalConfigRoot(normalizeConfigRoot(options.configRoot));
  if (options.overwriteSecrets !== undefined && typeof options.overwriteSecrets !== "boolean") {
    throw new BackupError("overwriteSecrets must be a boolean", "EINVAL");
  }
  const overwriteSecrets = options.overwriteSecrets === true;
  const nowMs = Math.floor((deps.now || (() => Date.now()))());
  const payload = decryptPayload(buffer, passphrase);
  const availableNonSecret = BACKUP_NON_SECRET_SECTION_IDS.filter((id) => Boolean(payload.sections[id]));
  let selected: BackupSectionId[];
  if (options.sections === undefined) {
    selected = [...availableNonSecret];
    if (payload.sections.vault && overwriteSecrets) selected.push("vault");
    if (payload.sections["access-vault"] && overwriteSecrets) selected.push("access-vault");
  } else {
    if (!Array.isArray(options.sections)) throw new BackupError("Backup sections must be an array", "EINVAL");
    selected = [];
    for (const item of options.sections) {
      if (typeof item !== "string" || !(BACKUP_SECTION_IDS as readonly string[]).includes(item)) {
        throw new BackupError("Unknown backup section", "EINVAL");
      }
      const id = item as BackupSectionId;
      if (!selected.includes(id)) selected.push(id);
    }
  }
  const skipped: Array<{ section: BackupSectionId; reason: string }> = [];
  const toApply: Array<{ id: BackupSectionId; section: any }> = [];
  let vaultEntries: VaultBackupSecretEntry[] | null = null;
  let accessEntries: AccessBackupConnectionEntry[] | null = null;
  for (const id of selected) {
    const section = payload.sections[id];
    if (!section) {
      skipped.push({ section: id, reason: "Section not present in backup" });
      continue;
    }
    if (id === "vault") {
      if (!overwriteSecrets) {
        throw new BackupError("Importing vault secrets requires explicit overwrite confirmation", "EVAULT_OVERWRITE_REQUIRED");
      }
      const vault = deps.vault;
      if (!vault || !vault.available()) {
        throw new BackupError("Secrets vault is unavailable; cannot import vault secrets", "VAULT_UNAVAILABLE");
      }
      if (Array.isArray(section.entries)) {
        // Never enable env injection implicitly from a backup: restore values with env=false;
        // the user can explicitly opt in again in Settings → Secrets & Vault.
        vaultEntries = (section.entries as VaultBackupSecretEntry[]).map((entry) => ({ ...entry, env: false }));
      }
      continue;
    }
    if (id === "access-vault") {
      if (!overwriteSecrets) {
        throw new BackupError("Importing SSH/FTP access profiles requires explicit overwrite confirmation", "EACCESS_OVERWRITE_REQUIRED");
      }
      const accessVault = deps.accessVault;
      if (!accessVault || !accessVault.available()) {
        throw new BackupError("Access vault is unavailable; cannot import SSH/FTP connections", "VAULT_UNAVAILABLE");
      }
      accessEntries = section.entries as AccessBackupConnectionEntry[];
      continue;
    }
    toApply.push({ id, section });
  }
  // Build all file operations first so validation happens before any write.
  const ops: BackupFileOp[] = [];
  const applied: BackupPreviewSection[] = [];
  for (const item of toApply) {
    const itemOps = buildApplyOps(configRoot, item.id, item.section, nowMs);
    ops.push(...itemOps);
    applied.push({ id: item.id, count: sectionCount(item.id, item.section), bytes: sectionBytes(item.section) });
  }
  const transaction = createFileTransaction(ops, configRoot);
  // Snapshot both vault stores before mutating either so a later failure can
  // restore exact pre-import bytes. Adapters without snapshot support rely on
  // ordering: access-vault runs before vault and files, so an access failure
  // leaves the secrets vault and non-secret stores untouched.
  let vaultSnapshot: unknown;
  let hasVaultSnapshot = false;
  if (vaultEntries && typeof deps.vault!.createBackupRollbackSnapshot === "function") {
    try {
      vaultSnapshot = deps.vault!.createBackupRollbackSnapshot();
      hasVaultSnapshot = true;
    } catch {
      throw new BackupError("Failed to prepare vault rollback snapshot", "EIO");
    }
  }
  let accessSnapshot: unknown;
  let hasAccessSnapshot = false;
  if (accessEntries && typeof deps.accessVault!.createBackupRollbackSnapshot === "function") {
    try {
      accessSnapshot = deps.accessVault!.createBackupRollbackSnapshot();
      hasAccessSnapshot = true;
    } catch {
      throw new BackupError("Failed to prepare access vault rollback snapshot", "EIO");
    }
  }
  const restoreSnapshots = () => {
    if (hasAccessSnapshot && typeof deps.accessVault?.restoreBackupRollbackSnapshot === "function") {
      try {
        deps.accessVault.restoreBackupRollbackSnapshot(accessSnapshot);
      } catch {
        // best-effort compensation; original error is reported below
      }
    }
    if (hasVaultSnapshot && typeof deps.vault?.restoreBackupRollbackSnapshot === "function") {
      try {
        deps.vault.restoreBackupRollbackSnapshot(vaultSnapshot);
      } catch {
        // best-effort compensation; original error is reported below
      }
    }
  };
  let accessVaultImported = false;
  if (accessEntries) {
    try {
      const result = deps.accessVault!.importConnectionsFromBackup(accessEntries, { overwrite: true });
      accessVaultImported = result.total > 0;
    } catch (error) {
      // Restore the access vault snapshot (and the harmless pre-import vault
      // snapshot) before mapping the error.
      restoreSnapshots();
      const code = (error as any)?.code;
      if (code === "VAULT_UNAVAILABLE") throw new BackupError("Access vault is unavailable; cannot import SSH/FTP connections", "VAULT_UNAVAILABLE");
      if (code === "EFULL" || code === "ETOOLARGE" || code === "EINVAL" || code === "ESECRET") {
        throw new BackupError("Backup SSH/FTP access profiles were rejected", "INVALID_BACKUP");
      }
      throw error instanceof BackupError ? error : new BackupError("Failed to import SSH/FTP connections", "EIO");
    }
    applied.push({ id: "access-vault", count: accessEntries.length, bytes: sectionBytes(payload.sections["access-vault"]) });
  }
  let vaultImported = false;
  if (vaultEntries) {
    try {
      const result = deps.vault!.importSecretsFromBackup(vaultEntries, { overwrite: true });
      vaultImported = result.total > 0;
    } catch (error) {
      // Compensate access-vault if it succeeded before this failure.
      restoreSnapshots();
      const code = (error as any)?.code;
      if (code === "VAULT_UNAVAILABLE") throw new BackupError("Secrets vault is unavailable; cannot import vault secrets", "VAULT_UNAVAILABLE");
      if (code === "EFULL" || code === "ETOOLARGE" || code === "EINVAL" || code === "ESECRET") {
        throw new BackupError("Backup vault secrets were rejected", "INVALID_BACKUP");
      }
      throw error instanceof BackupError ? error : new BackupError("Failed to import vault secrets", "EIO");
    }
    applied.push({ id: "vault", count: vaultEntries.length, bytes: sectionBytes(payload.sections.vault) });
  }
  if (ops.length > 0) {
    try {
      transaction.apply();
    } catch (error) {
      restoreSnapshots();
      throw error;
    }
  }
  const counts: Partial<Record<BackupSectionId, number>> = {};
  for (const item of applied) counts[item.id] = item.count;
  return {
    ok: true,
    createdAt: payload.createdAt,
    applied: BACKUP_SECTION_IDS.map((id) => applied.find((item) => item.id === id)).filter(Boolean) as BackupPreviewSection[],
    skipped,
    includeSecrets: Boolean(payload.sections.vault || payload.sections["access-vault"]),
    vaultImported,
    accessVaultImported,
    counts,
  };
}
