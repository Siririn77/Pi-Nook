/**
 * Pairing codes + paired device registry for Remote Access.
 *
 * Pairing codes are short-lived, single-use, stored hashed (SHA-256 over
 * platform + code) and never persisted in plaintext. Devices carry only public
 * metadata; their device tokens live encrypted in the RemoteVault. Revoking a
 * device invalidates its token immediately. Pure Node (no Electron imports).
 */
import crypto from "node:crypto";
import {
  DEFAULT_MAX_ACTIVE_PAIRING_CODES,
  DEFAULT_PAIRING_MAX_ATTEMPTS,
  DEFAULT_PAIRING_MAX_CODES_PER_WINDOW,
  DEFAULT_PAIRING_MAX_FAILURES,
  DEFAULT_PAIRING_RATE_WINDOW_MS,
  DEFAULT_PAIRING_TTL_MS,
  DEVICE_TOKEN_BYTES,
  DEVICE_TOKEN_PREFIX,
  MAX_PAIRING_TTL_MS,
  MAX_REMOTE_DEVICES,
  PAIRING_CODE_LENGTH,
  RemoteError,
  generatePairingCode,
  isRemotePlatform,
  isValidDeviceToken,
  normalizeDeviceName,
  normalizePairingCode,
  normalizeRemoteId,
  secretNameForDevice,
  type RemoteDeviceRecord,
  type RemotePlatform,
  type RemoteSecretVaultLike,
} from "../src/lib/remote-spec.ts";
import { normalizeExistingWorkspaceRoot } from "./remote-config.ts";

export interface RemotePairingOptions {
  vault: RemoteSecretVaultLike;
  listDevices: () => RemoteDeviceRecord[];
  saveDevices: (devices: RemoteDeviceRecord[]) => void;
  normalizeWorkspaceRoot?: (value: unknown) => string | null;
  now?: () => number;
  randomBytes?: (size: number) => Buffer;
  defaultTtlMs?: number;
  maxAttempts?: number;
  maxActiveCodes?: number;
  maxDevices?: number;
  rateWindowMs?: number;
  maxFailures?: number;
  maxCodesPerWindow?: number;
}

export interface PairingCodeInfo {
  code: string;
  platform: RemotePlatform;
  expiresAt: number;
  ttlMs: number;
}

export interface RedeemPairingInput {
  code: string;
  platform: RemotePlatform;
  remoteUserId: string;
  chatId: string;
  displayName?: string;
  workspaceRoot?: string;
}

export interface RedeemPairingResult {
  device: RemoteDeviceRecord;
  deviceToken: string;
}

export interface AuthenticateDeviceInput {
  platform: RemotePlatform;
  remoteUserId: string;
  chatId: string;
  deviceToken?: string;
}

interface PairingCodeRecord {
  codeHash: string;
  platform: RemotePlatform;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  usedAt?: number;
  usedByDeviceId?: string;
}

function hashPairingCode(platform: RemotePlatform, code: string): string {
  return crypto.createHash("sha256").update(`${platform}:${code}`).digest("hex");
}

function safeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export class RemotePairingService {
  private readonly vault: RemoteSecretVaultLike;
  private readonly listDevicesFn: () => RemoteDeviceRecord[];
  private readonly saveDevicesFn: (devices: RemoteDeviceRecord[]) => void;
  private readonly normalizeWorkspaceRoot: (value: unknown) => string | null;
  private readonly now: () => number;
  private readonly randomBytes: (size: number) => Buffer;
  private readonly defaultTtlMs: number;
  private readonly maxAttempts: number;
  private readonly maxActiveCodes: number;
  private readonly maxDevices: number;
  private readonly rateWindowMs: number;
  private readonly maxFailures: number;
  private readonly maxCodesPerWindow: number;
  private readonly codes = new Map<string, PairingCodeRecord>();
  private readonly failures = new Map<string, number[]>();
  private readonly creates = new Map<RemotePlatform, number[]>();

  constructor(options: RemotePairingOptions) {
    this.vault = options.vault;
    this.listDevicesFn = options.listDevices;
    this.saveDevicesFn = options.saveDevices;
    this.normalizeWorkspaceRoot = options.normalizeWorkspaceRoot || normalizeExistingWorkspaceRoot;
    this.now = options.now || (() => Date.now());
    this.randomBytes = options.randomBytes || ((size: number) => crypto.randomBytes(size));
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_PAIRING_TTL_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_PAIRING_MAX_ATTEMPTS;
    this.maxActiveCodes = options.maxActiveCodes ?? DEFAULT_MAX_ACTIVE_PAIRING_CODES;
    this.maxDevices = options.maxDevices ?? MAX_REMOTE_DEVICES;
    this.rateWindowMs = options.rateWindowMs ?? DEFAULT_PAIRING_RATE_WINDOW_MS;
    this.maxFailures = options.maxFailures ?? DEFAULT_PAIRING_MAX_FAILURES;
    this.maxCodesPerWindow = options.maxCodesPerWindow ?? DEFAULT_PAIRING_MAX_CODES_PER_WINDOW;
  }

  private identityKey(platform: RemotePlatform, remoteUserId: string, chatId: string): string {
    return `${platform}\u0000${remoteUserId}\u0000${chatId}`;
  }

  private pruneTimestampList(list: number[], now: number): number[] {
    return list.filter((timestamp) => now - timestamp < this.rateWindowMs);
  }

  private checkFailureLimit(identity: string, now: number): void {
    const list = this.pruneTimestampList(this.failures.get(identity) || [], now);
    if (list.length === 0) this.failures.delete(identity);
    else this.failures.set(identity, list);
    if (list.length >= this.maxFailures) {
      throw new RemoteError("PAIRING_RATE_LIMITED", "Too many failed pairing attempts; try again later");
    }
  }

  private recordFailure(identity: string, now: number): void {
    const list = this.pruneTimestampList(this.failures.get(identity) || [], now);
    list.push(now);
    this.failures.set(identity, list);
  }

  private checkCreateRate(platform: RemotePlatform, now: number): void {
    const list = this.pruneTimestampList(this.creates.get(platform) || [], now);
    if (list.length >= this.maxCodesPerWindow) {
      this.creates.set(platform, list);
      throw new RemoteError("PAIRING_RATE_LIMITED", "Too many pairing codes requested; try again later");
    }
    list.push(now);
    this.creates.set(platform, list);
  }

  cleanup(now = this.now()): void {
    for (const [hash, record] of this.codes) {
      if (now >= record.expiresAt) this.codes.delete(hash);
    }
    for (const [key, list] of this.failures) {
      const pruned = this.pruneTimestampList(list, now);
      if (pruned.length === 0) this.failures.delete(key);
      else this.failures.set(key, pruned);
    }
    for (const [platform, list] of this.creates) {
      const pruned = this.pruneTimestampList(list, now);
      if (pruned.length === 0) this.creates.delete(platform);
      else this.creates.set(platform, pruned);
    }
  }

  pendingCount(): number {
    const now = this.now();
    this.cleanup(now);
    let count = 0;
    for (const record of this.codes.values()) {
      if (record.usedAt === undefined && now < record.expiresAt) count += 1;
    }
    return count;
  }

  createPairingCode(input: { platform: RemotePlatform; ttlMs?: number }): PairingCodeInfo {
    if (!input || !isRemotePlatform(input.platform)) {
      throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    }
    const now = this.now();
    this.cleanup(now);
    const ttlMs = input.ttlMs === undefined ? this.defaultTtlMs : Number(input.ttlMs);
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_PAIRING_TTL_MS) {
      throw new RemoteError("COMMAND_INVALID", `Pairing TTL must be between 1 and ${MAX_PAIRING_TTL_MS} ms`);
    }
    let active = 0;
    for (const record of this.codes.values()) {
      if (record.usedAt === undefined && now < record.expiresAt) active += 1;
    }
    if (active >= this.maxActiveCodes) {
      throw new RemoteError("PAIRING_RATE_LIMITED", "Too many active pairing codes; wait for one to expire");
    }
    this.checkCreateRate(input.platform, now);
    let code = "";
    let codeHash = "";
    let created = false;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      code = generatePairingCode(this.randomBytes);
      codeHash = hashPairingCode(input.platform, code);
      if (!this.codes.has(codeHash)) {
        created = true;
        break;
      }
    }
    if (!created) throw new RemoteError("PAIRING_RATE_LIMITED", "Could not allocate a unique pairing code; try again");
    const record: PairingCodeRecord = {
      codeHash,
      platform: input.platform,
      createdAt: now,
      expiresAt: now + ttlMs,
      attempts: 0,
    };
    this.codes.set(codeHash, record);
    return { code, platform: input.platform, expiresAt: record.expiresAt, ttlMs };
  }

  private failCode(codeRecord: PairingCodeRecord, identity: string, now: number, error: RemoteError): never {
    codeRecord.attempts += 1;
    this.recordFailure(identity, now);
    if (codeRecord.attempts >= this.maxAttempts) {
      this.codes.delete(codeRecord.codeHash);
      throw new RemoteError("PAIRING_TOO_MANY_ATTEMPTS", "Pairing code was invalidated after too many attempts");
    }
    throw error;
  }

  redeemPairingCode(input: RedeemPairingInput): RedeemPairingResult {
    if (!input || !isRemotePlatform(input.platform)) {
      throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    }
    const remoteUserId = normalizeRemoteId(input.remoteUserId);
    const chatId = normalizeRemoteId(input.chatId);
    if (!remoteUserId || !chatId) throw new RemoteError("COMMAND_INVALID", "remoteUserId and chatId are required");
    const identity = this.identityKey(input.platform, remoteUserId, chatId);
    const now = this.now();
    this.checkFailureLimit(identity, now);
    const code = normalizePairingCode(input.code);
    if (!code) {
      this.recordFailure(identity, now);
      throw new RemoteError("PAIRING_CODE_INVALID", "Pairing code is invalid");
    }
    const codeHash = hashPairingCode(input.platform, code);
    const record = this.codes.get(codeHash);
    if (!record) {
      this.recordFailure(identity, now);
      throw new RemoteError("PAIRING_CODE_INVALID", "Pairing code is invalid");
    }
    if (record.usedAt !== undefined) {
      throw new RemoteError("PAIRING_CODE_USED", "Pairing code has already been used");
    }
    if (now >= record.expiresAt) {
      this.codes.delete(codeHash);
      this.recordFailure(identity, now);
      throw new RemoteError("PAIRING_CODE_EXPIRED", "Pairing code has expired");
    }
    if (record.attempts >= this.maxAttempts) {
      this.codes.delete(codeHash);
      throw new RemoteError("PAIRING_TOO_MANY_ATTEMPTS", "Pairing code was invalidated after too many attempts");
    }
    let workspaceRoot: string | undefined;
    if (input.workspaceRoot !== undefined && input.workspaceRoot !== null && String(input.workspaceRoot).trim()) {
      const normalized = this.normalizeWorkspaceRoot(input.workspaceRoot);
      if (!normalized) {
        this.failCode(record, identity, now, new RemoteError("WORKSPACE_INVALID", "Device workspaceRoot must be an existing absolute directory"));
      }
      workspaceRoot = normalized;
    }
    const devices = this.listDevicesFn();
    const duplicate = devices.find(
      (device) =>
        device.platform === input.platform &&
        device.remoteUserId === remoteUserId &&
        device.chatId === chatId &&
        device.revokedAt === undefined,
    );
    if (duplicate) {
      this.failCode(record, identity, now, new RemoteError("DEVICE_ALREADY_PAIRED", "This sender already has an active paired device; revoke it first"));
    }
    if (devices.length >= this.maxDevices) {
      this.failCode(record, identity, now, new RemoteError("DEVICE_LIMIT_REACHED", `At most ${this.maxDevices} paired devices are allowed`));
    }
    if (!this.vault.available()) {
      throw new RemoteError("VAULT_UNAVAILABLE", "Secret storage is unavailable; pairing cannot store a device token");
    }
    let deviceId = "";
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = `dev-${this.randomBytes(8).toString("hex")}`;
      if (!devices.some((device) => device.id === candidate)) {
        deviceId = candidate;
        break;
      }
    }
    if (!deviceId) throw new RemoteError("VAULT_ERROR", "Could not allocate a device id");
    const deviceToken = `${DEVICE_TOKEN_PREFIX}${this.randomBytes(DEVICE_TOKEN_BYTES).toString("hex")}`;
    try {
      this.vault.setSecret(secretNameForDevice(deviceId), deviceToken);
    } catch (error) {
      if (error instanceof RemoteError && error.code === "VAULT_UNAVAILABLE") throw error;
      this.failCode(record, identity, now, new RemoteError("VAULT_ERROR", "Failed to store the device token in the secret vault"));
    }
    const device: RemoteDeviceRecord = {
      id: deviceId,
      platform: input.platform,
      remoteUserId,
      chatId,
      displayName: normalizeDeviceName(input.displayName),
      createdAt: now,
    };
    if (workspaceRoot) device.workspaceRoot = workspaceRoot;
    this.saveDevicesFn([...devices, device]);
    record.usedAt = now;
    record.usedByDeviceId = deviceId;
    this.failures.delete(identity);
    return { device, deviceToken };
  }

  findDeviceByIdentity(platform: RemotePlatform, remoteUserId: string, chatId: string): RemoteDeviceRecord | null {
    const userId = normalizeRemoteId(remoteUserId);
    const chat = normalizeRemoteId(chatId);
    if (!isRemotePlatform(platform) || !userId || !chat) return null;
    const matches = this.listDevicesFn().filter(
      (device) => device.platform === platform && device.remoteUserId === userId && device.chatId === chat,
    );
    // Prefer the active device after a revoke + re-pair; keep returning a
    // revoked record only when no active match exists so callers can report
    // DEVICE_REVOKED.
    return matches.find((device) => device.revokedAt === undefined) || matches[0] || null;
  }

  authenticateDevice(input: AuthenticateDeviceInput): RemoteDeviceRecord {
    if (!input || !isRemotePlatform(input.platform)) throw new RemoteError("UNAUTHORIZED", "Invalid remote credentials");
    const remoteUserId = normalizeRemoteId(input.remoteUserId);
    const chatId = normalizeRemoteId(input.chatId);
    if (!remoteUserId || !chatId) throw new RemoteError("UNAUTHORIZED", "Invalid remote credentials");
    const devices = this.listDevicesFn();
    const matches = devices
      .map((device, index) => ({ device, index }))
      .filter(
        ({ device }) =>
          device.platform === input.platform && device.remoteUserId === remoteUserId && device.chatId === chatId,
      );
    const active = matches.find((match) => match.device.revokedAt === undefined);
    const selected = active || matches[0];
    if (!selected) throw new RemoteError("PAIRING_REQUIRED", "Sender is not paired");
    const index = selected.index;
    const device = selected.device;
    if (device.revokedAt !== undefined) throw new RemoteError("DEVICE_REVOKED", "This device has been revoked");
    if (!isValidDeviceToken(input.deviceToken)) throw new RemoteError("UNAUTHORIZED", "A valid device token is required");
    if (!this.vault.available()) {
      throw new RemoteError("VAULT_UNAVAILABLE", "Secret storage is unavailable; device authentication cannot proceed");
    }
    let stored: string | null = null;
    try {
      stored = this.vault.getSecret(secretNameForDevice(device.id));
    } catch (error) {
      if (error instanceof RemoteError) throw error;
      throw new RemoteError("VAULT_ERROR", "Failed to read device secret");
    }
    if (!stored || !safeEqualText(stored, input.deviceToken!)) {
      throw new RemoteError("UNAUTHORIZED", "Device token is invalid");
    }
    const now = this.now();
    const updated: RemoteDeviceRecord = { ...device, lastSeenAt: now };
    const next = [...devices];
    next[index] = updated;
    this.saveDevicesFn(next);
    return updated;
  }

  revokeDevice(deviceId: string): RemoteDeviceRecord {
    const devices = this.listDevicesFn();
    const index = devices.findIndex((device) => device.id === String(deviceId || ""));
    if (index < 0) throw new RemoteError("DEVICE_NOT_FOUND", "Paired device not found");
    const current = devices[index];
    const now = this.now();
    const updated: RemoteDeviceRecord = current.revokedAt === undefined ? { ...current, revokedAt: now } : { ...current };
    if (current.revokedAt === undefined) {
      const next = [...devices];
      next[index] = updated;
      this.saveDevicesFn(next);
    }
    try {
      if (this.vault.available()) this.vault.deleteSecret(secretNameForDevice(updated.id));
    } catch {
      // Revocation is enforced by the device record; stale ciphertext stays inert.
    }
    return updated;
  }

  listDevices(): RemoteDeviceRecord[] {
    return this.listDevicesFn().map((device) => ({ ...device }));
  }
}
