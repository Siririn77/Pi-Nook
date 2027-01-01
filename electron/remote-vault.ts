/**
 * Encrypted secret vault for Remote Access.
 *
 * Stores `<configRoot>/remote/secrets.json` (dir 0700, file 0600, atomic) with
 * versioned base64 ciphertext entries keyed by safe names. Encryption is
 * delegated to an injected RemoteSecretBox so unit tests can use a mock and the
 * Electron main process can wire safeStorage. There is NO plaintext fallback:
 * when the box reports unavailable every encrypt/decrypt fails closed.
 *
 * Pure Node (no Electron imports) so it can be bundled and tested with esbuild.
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
import {
  RemoteError,
  isValidSecretName,
  type RemoteSecretBox,
  type RemoteSecretVaultLike,
  type RemoteVaultStatus,
} from "../src/lib/remote-spec.ts";
import { ensureRemoteDir, remoteSecretsFile } from "./remote-config.ts";

export const VAULT_SCHEMA_VERSION = 1;
const VAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const VAULT_MAX_SECRET_CHARS = 64 * 1024;
const VAULT_MAX_CIPHER_CHARS = 512 * 1024;

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Adapt Electron's safeStorage to RemoteSecretBox without importing Electron.
 * Availability is checked on every call (Linux keyring may become available
 * only after app ready); unavailable never falls back to plaintext.
 */
export function createSafeStorageSecretBox(safeStorage: SafeStorageLike): RemoteSecretBox {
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
      if (!available()) throw new RemoteError("VAULT_UNAVAILABLE", "Electron safeStorage is unavailable; Remote Access secrets cannot be stored");
      try {
        const encrypted = safeStorage.encryptString(plain);
        if (!encrypted || encrypted.length === 0) throw new Error("empty ciphertext");
        return Buffer.from(encrypted).toString("base64");
      } catch (error) {
        if (error instanceof RemoteError) throw error;
        throw new RemoteError("VAULT_ERROR", "Failed to encrypt Remote Access secret");
      }
    },
    decrypt(cipher: string): string {
      if (!available()) throw new RemoteError("VAULT_UNAVAILABLE", "Electron safeStorage is unavailable; Remote Access secrets cannot be read");
      try {
        const buffer = Buffer.from(String(cipher || ""), "base64");
        if (buffer.length === 0) throw new Error("empty ciphertext");
        return safeStorage.decryptString(buffer);
      } catch (error) {
        if (error instanceof RemoteError) throw error;
        throw new RemoteError("VAULT_ERROR", "Failed to decrypt Remote Access secret");
      }
    },
  };
}

interface VaultEntry {
  ciphertext: string;
  updatedAt: number;
}

interface VaultFile {
  version: 1;
  entries: Record<string, VaultEntry>;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export interface RemoteVaultOptions {
  baseAgentDir: string;
  box: RemoteSecretBox;
  now?: () => number;
}

export class RemoteVault implements RemoteSecretVaultLike {
  readonly path: string;
  private readonly baseAgentDir: string;
  private readonly box: RemoteSecretBox;
  private readonly now: () => number;

  constructor(options: RemoteVaultOptions) {
    this.baseAgentDir = options.baseAgentDir;
    this.box = options.box;
    this.now = options.now || (() => Date.now());
    this.path = remoteSecretsFile(options.baseAgentDir);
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

  private readEntries(): Record<string, VaultEntry> {
    try {
      const stat = lstatSync(this.path);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > VAULT_MAX_FILE_BYTES) return {};
      let raw = readFileSync(this.path, "utf8");
      if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
      if (!raw.trim()) return {};
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed) || parsed.version !== VAULT_SCHEMA_VERSION || !isPlainObject(parsed.entries)) return {};
      const out: Record<string, VaultEntry> = {};
      for (const [name, entry] of Object.entries(parsed.entries)) {
        if (!isValidSecretName(name) || !isPlainObject(entry)) continue;
        if (typeof entry.ciphertext !== "string" || !entry.ciphertext || entry.ciphertext.length > VAULT_MAX_CIPHER_CHARS) continue;
        const updatedAt = typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) && entry.updatedAt >= 0 ? Math.floor(entry.updatedAt) : 0;
        out[name] = { ciphertext: entry.ciphertext, updatedAt };
      }
      return out;
    } catch {
      return {};
    }
  }

  private writeEntries(entries: Record<string, VaultEntry>): void {
    const payload: VaultFile = { version: VAULT_SCHEMA_VERSION, entries };
    const dir = ensureRemoteDir(this.baseAgentDir);
    const tmp = path.join(dir, `.secrets.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
    let fd: number | undefined;
    try {
      fd = openSync(tmp, "wx", 0o600);
      writeSync(fd, `${JSON.stringify(payload, null, 2)}\n`, null, "utf8");
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      try {
        chmodSync(tmp, 0o600);
      } catch {
        // best effort
      }
      renameSync(tmp, this.path);
      try {
        chmodSync(this.path, 0o600);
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
      throw error instanceof RemoteError ? error : new RemoteError("VAULT_ERROR", "Failed to write Remote Access vault");
    }
  }

  listSecretNames(): string[] {
    return Object.keys(this.readEntries()).sort();
  }

  hasSecret(name: string): boolean {
    if (!isValidSecretName(name)) return false;
    return Boolean(this.readEntries()[name]);
  }

  setSecret(name: string, plain: string): void {
    if (!isValidSecretName(name)) throw new RemoteError("VAULT_ERROR", "Invalid secret name");
    if (typeof plain !== "string" || plain.length === 0 || plain.length > VAULT_MAX_SECRET_CHARS) {
      throw new RemoteError("VAULT_ERROR", "Invalid secret value");
    }
    if (!this.available()) {
      throw new RemoteError("VAULT_UNAVAILABLE", "Secret storage is unavailable (safeStorage not ready); Remote Access secrets cannot be stored");
    }
    let ciphertext: string;
    try {
      ciphertext = this.box.encrypt(plain);
    } catch (error) {
      if (error instanceof RemoteError) throw error;
      throw new RemoteError("VAULT_ERROR", "Failed to encrypt Remote Access secret");
    }
    if (typeof ciphertext !== "string" || !ciphertext || ciphertext.length > VAULT_MAX_CIPHER_CHARS) {
      throw new RemoteError("VAULT_ERROR", "Secret box returned invalid ciphertext");
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(ciphertext) || Buffer.from(ciphertext, "base64").length === 0) {
      throw new RemoteError("VAULT_ERROR", "Secret box returned invalid base64 ciphertext");
    }
    if (ciphertext === plain || (plain.length >= 4 && ciphertext.includes(plain))) {
      throw new RemoteError("VAULT_ERROR", "Secret box returned unsafe ciphertext");
    }
    const entries = this.readEntries();
    entries[name] = { ciphertext, updatedAt: this.now() };
    this.writeEntries(entries);
  }

  getSecret(name: string): string | null {
    if (!isValidSecretName(name)) return null;
    const entry = this.readEntries()[name];
    if (!entry) return null;
    if (!this.available()) {
      throw new RemoteError("VAULT_UNAVAILABLE", "Secret storage is unavailable (safeStorage not ready); Remote Access secrets cannot be read");
    }
    try {
      const plain = this.box.decrypt(entry.ciphertext);
      return typeof plain === "string" ? plain : null;
    } catch (error) {
      if (error instanceof RemoteError) throw error;
      throw new RemoteError("VAULT_ERROR", "Failed to decrypt Remote Access secret");
    }
  }

  deleteSecret(name: string): boolean {
    if (!isValidSecretName(name)) return false;
    const entries = this.readEntries();
    if (!Object.prototype.hasOwnProperty.call(entries, name)) return false;
    delete entries[name];
    this.writeEntries(entries);
    return true;
  }

  status(): RemoteVaultStatus {
    const available = this.available();
    const entries = this.readEntries();
    return {
      available,
      backend: this.backend(),
      entries: Object.keys(entries).length,
      path: this.path,
    };
  }
}
