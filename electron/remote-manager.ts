/**
 * Adapter-agnostic Remote Access manager.
 *
 * Owns config, encrypted vault, pairing, device auth, structured command
 * dispatch (never raw shell), workspace containment, approvals gate, audit
 * redaction and the adapter lifecycle. Pure Node (no Electron imports): the
 * main process injects a safeStorage-backed RemoteSecretBox and a
 * RemoteHostBridge built on Pi Nook sessions/RPC/permission primitives.
 */
import crypto from "node:crypto";
import {
  REMOTE_ADAPTER_OPTION_KEYS,
  REMOTE_ADAPTER_SECRET_KEYS,
  REMOTE_ADAPTER_SECRET_MAX_LENGTH,
  REMOTE_HELP_COMMANDS,
  REMOTE_PAIRING_HINT,
  RemoteError,
  adapterSecretName,
  isAllowedAdapterSecretKey,
  isAllowedIdentity,
  isRemotePlatform,
  isValidDeviceId,
  normalizeRemoteId,
  parseRemoteCommand,
  publicDevice,
  publicRemoteConfig,
  redactSecretString,
  remoteErrorCode,
  remoteErrorMessage,
  secretNameForDevice,
  validateAdapterOptions,
  type RemoteAdapter,
  type RemoteAdapterConfig,
  type RemoteAdapterContext,
  type RemoteAdapterStatus,
  type RemoteAdapterTestResult,
  type RemoteCommand,
  type RemoteConfigPatch,
  type RemoteDevicePublic,
  type RemoteDeviceRecord,
  type RemoteDispatchResult,
  type RemoteErrorCode,
  type RemoteHostBridge,
  type RemoteInbound,
  type RemoteManagerStatus,
  type RemotePermissionDecision,
  type RemotePlatform,
  type RemotePublicConfig,
  type RemoteSecretBox,
  type RemoteSessionDetail,
  type RemoteSessionSummary,
  type RemoteVaultStatus,
  type RemoteAuditQuery,
  type RemoteAuditQueryResult,
  type RemoteAuditStats,
} from "../src/lib/remote-spec.ts";
import {
  isSessionWorkspaceAllowed,
  loadRemoteAdapterState,
  loadRemoteConfig,
  normalizeExistingWorkspaceRoot,
  resolveAllowedWorkspace,
  resolveExistingDirectory,
  remoteAuditFile,
  remoteConfigFile,
  remoteSecretsFile,
  saveRemoteAdapterState,
  saveRemoteConfig,
  updateRemoteConfig,
  type RemoteConfigUpdateResult,
} from "./remote-config.ts";
import { RemoteVault } from "./remote-vault.ts";
import { RemotePairingService, type PairingCodeInfo } from "./remote-pairing.ts";
import { appendAudit, auditStats as computeAuditStats, queryAudit as queryRemoteAudit } from "./remote-audit.ts";
import { RemoteAdapterRegistry } from "./remote-adapters.ts";

export interface RemoteManagerOptions {
  baseAgentDir: string;
  vaultBox: RemoteSecretBox;
  host: RemoteHostBridge;
  now?: () => number;
  randomBytes?: (size: number) => Buffer;
  log?: (message: string) => void;
  onChanged?: (payload?: { changedAt: number }) => void;
  audit?: { maxFileBytes?: number };
  rateLimit?: { windowMs?: number; maxRequests?: number };
  pairing?: {
    defaultTtlMs?: number;
    maxAttempts?: number;
    maxActiveCodes?: number;
    maxDevices?: number;
    rateWindowMs?: number;
    maxFailures?: number;
    maxCodesPerWindow?: number;
  };
}

export interface RemoteConfigUpdateResponse {
  ok: true;
  config: RemotePublicConfig;
  status: RemoteManagerStatus;
}

export interface RemoteAdapterMutationResult {
  ok: true;
  adapter: RemoteAdapterStatus;
  status: RemoteManagerStatus;
}

export interface RemoteAdapterConfigUpdateResponse extends RemoteAdapterMutationResult {
  config: RemotePublicConfig;
}

export interface RemoteAdapterSecretClearResult extends RemoteAdapterMutationResult {
  cleared: boolean;
}

export interface RemoteAdapterActionResult {
  ok: boolean;
  adapter?: RemoteAdapterStatus;
  status: RemoteManagerStatus;
  errorCode?: RemoteErrorCode;
  error?: string;
  detail?: string;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeHostError(error: unknown): { code: RemoteErrorCode; message: string } {
  if (error instanceof RemoteError) return { code: error.code, message: error.message };
  const raw = error instanceof Error ? error.message : String(error);
  const message = redactSecretString(raw).slice(0, 300) || "Host bridge error";
  if (/not\s+(?:supported|implemented)|unsupported/i.test(raw)) return { code: "HOST_UNSUPPORTED", message };
  if (/not\s+(?:available|running|ready)|unavailable|disabled/i.test(raw)) return { code: "HOST_UNAVAILABLE", message };
  return { code: "HOST_ERROR", message };
}

function safeErrorCode(error: unknown): RemoteErrorCode {
  const code = remoteErrorCode(error);
  if (code) return code;
  if (error instanceof Error && /not\s+(?:supported|implemented)|unsupported/i.test(error.message)) return "HOST_UNSUPPORTED";
  return "HOST_ERROR";
}

export function safeSessionSummary(session: RemoteSessionSummary, workspace: string): Record<string, unknown> {
  return {
    id: String(session.id),
    title: typeof session.title === "string" ? session.title : "",
    workspace,
    messageCount: typeof session.messageCount === "number" && Number.isFinite(session.messageCount) ? Math.max(0, Math.floor(session.messageCount)) : 0,
    busy: Boolean(session.busy),
    updatedAt: session.updatedAt ?? null,
  };
}

export class RemoteManager {
  readonly baseAgentDir: string;
  readonly vault: RemoteVault;
  readonly pairing: RemotePairingService;
  private readonly host: RemoteHostBridge;
  private readonly registry = new RemoteAdapterRegistry();
  private readonly now: () => number;
  private readonly randomBytes: (size: number) => Buffer;
  private readonly log?: (message: string) => void;
  private readonly onChanged?: (payload?: { changedAt: number }) => void;
  private readonly auditMaxBytes?: number;
  private readonly rateWindowMs: number;
  private readonly rateMaxRequests: number;
  private readonly rateLog = new Map<string, number[]>();
  private started = false;
  private reconcileChain: Promise<void> = Promise.resolve();
  constructor(options: RemoteManagerOptions) {
    this.baseAgentDir = options.baseAgentDir;
    this.now = options.now || (() => Date.now());
    this.randomBytes = options.randomBytes || ((size: number) => crypto.randomBytes(size));
    this.log = options.log;
    this.onChanged = options.onChanged;
    this.auditMaxBytes = options.audit?.maxFileBytes;
    this.rateWindowMs = options.rateLimit?.windowMs ?? 60_000;
    this.rateMaxRequests = options.rateLimit?.maxRequests ?? 120;
    this.vault = new RemoteVault({ baseAgentDir: options.baseAgentDir, box: options.vaultBox, now: this.now });
    this.host = options.host;
    this.pairing = new RemotePairingService({
      vault: this.vault,
      listDevices: () => loadRemoteConfig(this.baseAgentDir).devices,
      saveDevices: (devices) => {
        const current = loadRemoteConfig(this.baseAgentDir);
        saveRemoteConfig(this.baseAgentDir, { ...current, devices });
      },
      normalizeWorkspaceRoot: normalizeExistingWorkspaceRoot,
      now: this.now,
      randomBytes: this.randomBytes,
      ...(options.pairing || {}),
    });
  }

  private audit(entry: {
    action: string;
    ok: boolean;
    platform?: RemotePlatform;
    deviceId?: string;
    errorCode?: string;
    meta?: Record<string, unknown>;
  }): void {
    try {
      appendAudit(this.baseAgentDir, entry, { now: this.now, randomBytes: this.randomBytes, maxFileBytes: this.auditMaxBytes });
    } catch (error) {
      this.logSafe(`audit append failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private logSafe(message: string): void {
    if (!this.log) return;
    const text = redactSecretString(String(message ?? ""));
    this.log(text.length > 300 ? `${text.slice(0, 300)}…` : text);
  }

  private notify(): void {
    try {
      this.onChanged?.({ changedAt: this.now() });
    } catch {
      // Listener failures must not break remote operations.
    }
  }

  private errorResult(code: RemoteErrorCode, message: string): RemoteDispatchResult {
    return { ok: false, errorCode: code, message };
  }

  private checkRateLimit(platform: RemotePlatform, remoteUserId: string, chatId: string): boolean {
    const key = `${platform}\u0000${remoteUserId}\u0000${chatId}`;
    const now = this.now();
    const list = (this.rateLog.get(key) || []).filter((timestamp) => now - timestamp < this.rateWindowMs);
    if (list.length >= this.rateMaxRequests) {
      this.rateLog.set(key, list);
      return false;
    }
    list.push(now);
    this.rateLog.set(key, list);
    return true;
  }

  /* ---------------------------- config/status --------------------------- */

  getConfig(): RemotePublicConfig {
    return publicRemoteConfig(loadRemoteConfig(this.baseAgentDir));
  }

  getStatus(): RemoteManagerStatus {
    const config = loadRemoteConfig(this.baseAgentDir);
    let vaultStatus: RemoteVaultStatus;
    try {
      vaultStatus = this.vault.status();
    } catch {
      vaultStatus = { available: false, backend: this.vault.backend(), entries: 0, path: this.vault.path };
    }
    let audit: RemoteAuditStats;
    try {
      audit = computeAuditStats(this.baseAgentDir, { maxFileBytes: this.auditMaxBytes });
    } catch {
      audit = { entries: 0, failures: 0, bytes: 0 };
    }
    let pending = 0;
    try {
      pending = this.pairing.pendingCount();
    } catch {
      pending = 0;
    }
    return {
      enabled: Boolean(config.enabled),
      remoteApprovals: Boolean(config.remoteApprovals),
      workspaceRoots: [...config.workspaceRoots],
      adapters: this.registry.describeAll(config.adapters, (id) => ({ secrets: this.adapterSecretPresence(id) })),
      devices: config.devices.map(publicDevice),
      vault: vaultStatus,
      audit,
      pairing: { pending },
      running: this.started,
      paths: {
        config: remoteConfigFile(this.baseAgentDir),
        audit: remoteAuditFile(this.baseAgentDir),
        secrets: remoteSecretsFile(this.baseAgentDir),
      },
    };
  }

  status(): RemoteManagerStatus {
    return this.getStatus();
  }

  getVaultStatus(): RemoteVaultStatus {
    try {
      return this.vault.status();
    } catch {
      return { available: false, backend: this.vault.backend(), entries: 0, path: this.vault.path };
    }
  }

  updateConfig(patch: RemoteConfigPatch | unknown): RemoteConfigUpdateResponse {
    const keys = patch && typeof patch === "object" && !Array.isArray(patch) ? Object.keys(patch as Record<string, unknown>).slice(0, 16) : [];
    try {
      const before = loadRemoteConfig(this.baseAgentDir);
      const result: RemoteConfigUpdateResult = updateRemoteConfig(this.baseAgentDir, patch);
      this.audit({
        action: "config.update",
        ok: true,
        meta: {
          fields: keys,
          enabled: result.config.enabled,
          remoteApprovals: result.config.remoteApprovals,
          workspaceRoots: result.config.workspaceRoots.length,
          adapters: Object.keys(result.config.adapters),
        },
      });
      this.scheduleReconcile(before, result.record);
      this.notify();
      return { ok: true, config: result.config, status: this.getStatus() };
    } catch (error) {
      const code = error instanceof RemoteError ? error.code : "INVALID_CONFIG";
      const err = error instanceof RemoteError ? error : new RemoteError("INVALID_CONFIG", remoteErrorMessage(error));
      this.audit({ action: "config.update", ok: false, errorCode: code, meta: { fields: keys } });
      throw err;
    }
  }

  /** Await pending config reconciliation (adapter stops/starts); used by tests and shutdown. */
  waitForReconcile(): Promise<void> {
    return this.reconcileChain;
  }

  /** Apply lifecycle transitions after a config change: master OFF stops all, adapter disable stops it. */
  private scheduleReconcile(before: ReturnType<typeof loadRemoteConfig>, after: ReturnType<typeof loadRemoteConfig>): void {
    const jobs: Promise<void>[] = [];
    const masterFlippedOff = Boolean(before.enabled) && !after.enabled;
    const masterFlippedOn = !before.enabled && Boolean(after.enabled);
    for (const adapter of this.registry.list()) {
      const platform = adapter.id;
      const wasEnabled = before.adapters[platform]?.enabled === true;
      const isEnabled = after.adapters[platform]?.enabled === true;
      if (masterFlippedOff) {
        jobs.push(this.registry.stopAdapter(adapter));
        continue;
      }
      if (wasEnabled && !isEnabled) {
        jobs.push(this.registry.stopAdapter(adapter));
        continue;
      }
      if (after.enabled && isEnabled && (masterFlippedOn || (!wasEnabled && isEnabled))) {
        if (this.started) jobs.push(this.registry.startAdapter(adapter, this.adapterContext(adapter)));
      }
    }
    if (jobs.length === 0) return;
    this.reconcileChain = this.reconcileChain
      .then(async () => {
        await Promise.all(jobs);
      })
      .catch((error) => {
        this.logSafe(`adapter reconcile failed: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  /* ------------------------------- pairing ------------------------------ */

  createPairingCode(input: { platform: RemotePlatform; ttlMs?: number }): PairingCodeInfo {
    const platform = input?.platform;
    if (!isRemotePlatform(platform)) {
      this.audit({ action: "pairing.create", ok: false, errorCode: "INVALID_PLATFORM" });
      throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    }
    try {
      const config = loadRemoteConfig(this.baseAgentDir);
      if (!config.enabled) throw new RemoteError("REMOTE_DISABLED", "Remote Access is disabled in Pi Nook");
      if (!config.adapters[platform].enabled) throw new RemoteError("ADAPTER_DISABLED", `Remote platform "${platform}" is disabled`);
      const ttlMs = input?.ttlMs === undefined ? undefined : Number(input.ttlMs);
      const info = this.pairing.createPairingCode({ platform, ...(ttlMs !== undefined ? { ttlMs } : {}) });
      this.audit({ action: "pairing.create", ok: true, platform, meta: { ttlMs: info.ttlMs } });
      this.notify();
      return info;
    } catch (error) {
      const code = error instanceof RemoteError ? error.code : "COMMAND_INVALID";
      this.audit({ action: "pairing.create", ok: false, platform, errorCode: code });
      throw error instanceof RemoteError ? error : new RemoteError("COMMAND_INVALID", remoteErrorMessage(error));
    }
  }

  listDevices(): RemoteDevicePublic[] {
    return loadRemoteConfig(this.baseAgentDir).devices.map(publicDevice);
  }

  revokeDevice(deviceId: unknown): RemoteDevicePublic {
    const id = typeof deviceId === "string" ? deviceId.trim() : "";
    try {
      const updated = this.pairing.revokeDevice(id);
      this.audit({ action: "device.revoke", ok: true, platform: updated.platform, deviceId: updated.id });
      this.notify();
      return publicDevice(updated);
    } catch (error) {
      const code = error instanceof RemoteError ? error.code : "DEVICE_NOT_FOUND";
      this.audit({
        action: "device.revoke",
        ok: false,
        errorCode: code,
        ...(id && id.length <= 64 ? { deviceId: id } : {}),
      });
      throw error instanceof RemoteError ? error : new RemoteError("DEVICE_NOT_FOUND", remoteErrorMessage(error));
    }
  }

  /** Main-process only: adapters may need the token they bound; never expose over IPC/logs. */
  getDeviceToken(deviceId: string): string | null {
    try {
      if (!isValidDeviceId(deviceId)) return null;
      const device = loadRemoteConfig(this.baseAgentDir).devices.find((item) => item.id === deviceId);
      if (!device || device.revokedAt !== undefined) return null;
      return this.vault.getSecret(secretNameForDevice(device.id));
    } catch {
      return null;
    }
  }

  /* ------------------------------- adapters ----------------------------- */

  private adapterSecretPresence(platform: RemotePlatform): Record<string, boolean> {
    let names = new Set<string>();
    try {
      const listed = this.vault.listSecretNames();
      if (Array.isArray(listed)) names = new Set(listed);
    } catch {
      names = new Set();
    }
    const out: Record<string, boolean> = {};
    for (const key of REMOTE_ADAPTER_SECRET_KEYS[platform] || []) {
      out[key] = names.has(adapterSecretName(platform, key));
    }
    return out;
  }

  private getAdapterConfigFor(platform: RemotePlatform): RemoteAdapterConfig {
    const globalConfig = loadRemoteConfig(this.baseAgentDir);
    const config = globalConfig.adapters[platform];
    if (!config) return { enabled: false, allowedUserIds: [], allowedChatIds: [] };
    const out: RemoteAdapterConfig = {
      // The master switch gates adapters: OFF means every adapter sees disabled.
      enabled: Boolean(globalConfig.enabled && config.enabled),
      allowedUserIds: [...config.allowedUserIds],
      allowedChatIds: [...config.allowedChatIds],
    };
    if (config.options && Object.keys(config.options).length > 0) out.options = { ...config.options };
    return out;
  }

  private resolveAdapterDeviceTokenFor(platform: RemotePlatform, remoteUserId: string, chatId: string): string | null {
    try {
      const userId = normalizeRemoteId(remoteUserId);
      const chat = normalizeRemoteId(chatId);
      if (!userId || !chat) return null;
      const device = this.pairing.findDeviceByIdentity(platform, userId, chat);
      if (!device || device.revokedAt !== undefined) return null;
      return this.vault.getSecret(secretNameForDevice(device.id));
    } catch {
      return null;
    }
  }

  private loadAdapterStateFor(platform: RemotePlatform): unknown {
    try {
      return loadRemoteAdapterState(this.baseAgentDir, platform);
    } catch {
      return undefined;
    }
  }

  private saveAdapterStateFor(platform: RemotePlatform, state: unknown): void {
    try {
      saveRemoteAdapterState(this.baseAgentDir, platform, state);
    } catch (error) {
      this.logSafe(`adapter state save failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private adapterContext(adapter: RemoteAdapter): RemoteAdapterContext {
    return {
      platform: adapter.id,
      dispatch: (inbound) => this.dispatch(inbound),
      getStatus: () => this.getStatus(),
      log: (message) => this.logSafe(message),
      getAdapterConfig: () => this.getAdapterConfigFor(adapter.id),
      getSecret: (key) => this.getAdapterSecret(adapter.id, key),
      getDeviceToken: (remoteUserId, chatId) => this.resolveAdapterDeviceTokenFor(adapter.id, remoteUserId, chatId),
      notifyChanged: () => this.notify(),
      loadState: () => this.loadAdapterStateFor(adapter.id),
      saveState: (state) => this.saveAdapterStateFor(adapter.id, state),
    };
  }

  /** Main-process only: adapters read their write-only secrets through the vault. */
  getAdapterSecret(platform: RemotePlatform, key: string): string | null {
    if (!isRemotePlatform(platform) || !isAllowedAdapterSecretKey(platform, key)) return null;
    try {
      return this.vault.getSecret(adapterSecretName(platform, key));
    } catch {
      return null;
    }
  }

  listAdapters(): RemoteAdapterStatus[] {
    return this.getStatus().adapters;
  }

  private adapterStatusOf(platform: RemotePlatform): RemoteAdapterStatus {
    return this.getStatus().adapters.find((adapter) => adapter.id === platform) as RemoteAdapterStatus;
  }

  /**
   * Strictly update non-secret adapter config (allowlists + platform options).
   * Secret fields are rejected here; use setAdapterSecret (write-only).
   */
  updateAdapterConfig(platform: RemotePlatform, input: unknown): RemoteAdapterConfigUpdateResponse {
    if (!isRemotePlatform(platform)) {
      this.audit({ action: "adapter.config.update", ok: false, errorCode: "INVALID_PLATFORM" });
      throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    }
    const keys = isPlainObject(input) ? Object.keys(input).slice(0, 16) : [];
    let auditedFailure = false;
    const fail = (code: RemoteErrorCode, message: string, meta?: Record<string, unknown>): never => {
      if (!auditedFailure) {
        auditedFailure = true;
        this.audit({ action: "adapter.config.update", ok: false, platform, errorCode: code, ...(meta ? { meta } : {}) });
      }
      throw new RemoteError(code, message);
    };
    try {
      if (!isPlainObject(input)) fail("INVALID_CONFIG", "Adapter config must be an object", { fields: keys });
      const config: Record<string, any> = input as Record<string, any>;
      const optionKeys = new Set<string>(REMOTE_ADAPTER_OPTION_KEYS[platform] || []);
      const optionInput: Record<string, unknown> = {};
      let sawOptionsField = false;
      for (const key of Object.keys(config)) {
        if (key === "enabled" || key === "allowedUserIds" || key === "allowedChatIds") continue;
        if (key === "options") {
          if (!isPlainObject(config.options)) fail("INVALID_CONFIG", "Adapter options must be an object", { fields: keys });
          sawOptionsField = true;
          for (const [optionKey, optionValue] of Object.entries(config.options)) {
            if (Object.prototype.hasOwnProperty.call(optionInput, optionKey)) {
              fail("INVALID_CONFIG", `Duplicate adapter option "${optionKey.slice(0, 60)}"`, { fields: keys });
            }
            optionInput[optionKey] = optionValue;
          }
          continue;
        }
        if (optionKeys.has(key) || platform === "wecom") {
          if (Object.prototype.hasOwnProperty.call(optionInput, key)) {
            fail("INVALID_CONFIG", `Duplicate adapter option "${key.slice(0, 60)}"`, { fields: keys });
          }
          optionInput[key] = config[key];
          continue;
        }
        fail("INVALID_CONFIG", `Unsupported adapter field "${key.slice(0, 60)}"; secrets are write-only via setAdapterSecret`, { fields: keys });
      }
      const current = loadRemoteConfig(this.baseAgentDir);
      const currentOptions = current.adapters[platform].options || {};
      const touchedOptions = sawOptionsField || Object.keys(optionInput).length > 0;
      let mergedOptions: Record<string, unknown> | undefined;
      if (touchedOptions) {
        const mergedInput = { ...currentOptions, ...optionInput };
        const validation = validateAdapterOptions(platform, mergedInput);
        if (!validation.ok) {
          fail(validation.errorCode || "INVALID_CONFIG", validation.error || "Invalid adapter options", { fields: keys });
        }
        mergedOptions = validation.options;
      }
      const adapterPatch: Record<string, unknown> = {};
      if ("enabled" in config) adapterPatch.enabled = config.enabled;
      if ("allowedUserIds" in config) adapterPatch.allowedUserIds = config.allowedUserIds;
      if ("allowedChatIds" in config) adapterPatch.allowedChatIds = config.allowedChatIds;
      if (touchedOptions) adapterPatch.options = mergedOptions || {};
      let result: RemoteConfigUpdateResponse;
      try {
        result = this.updateConfig({ adapters: { [platform]: adapterPatch } });
      } catch (error) {
        auditedFailure = true; // updateConfig already audited config.update failure
        this.audit({
          action: "adapter.config.update",
          ok: false,
          platform,
          errorCode: remoteErrorCode(error) || "INVALID_CONFIG",
          meta: { fields: keys },
        });
        throw error;
      }
      this.audit({
        action: "adapter.config.update",
        ok: true,
        platform,
        meta: { fields: keys, optionKeys: Object.keys(mergedOptions || {}).slice(0, 16) },
      });
      this.notify();
      const status = this.getStatus();
      const adapter = status.adapters.find((item) => item.id === platform) as RemoteAdapterStatus;
      return { ok: true, config: result.config, adapter, status };
    } catch (error) {
      if (error instanceof RemoteError) throw error;
      throw new RemoteError("INVALID_CONFIG", remoteErrorMessage(error));
    }
  }

  /** Write-only secret storage: values are never returned, logged or audited. */
  setAdapterSecret(platform: RemotePlatform, key: unknown, value: unknown): RemoteAdapterMutationResult {
    if (!isRemotePlatform(platform)) {
      this.audit({ action: "adapter.secret.set", ok: false, errorCode: "INVALID_PLATFORM" });
      throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    }
    if (!isAllowedAdapterSecretKey(platform, key)) {
      this.audit({ action: "adapter.secret.set", ok: false, platform, errorCode: "ADAPTER_CONFIG_INVALID" });
      throw new RemoteError("ADAPTER_CONFIG_INVALID", `Unknown secret key for "${platform}"`);
    }
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > REMOTE_ADAPTER_SECRET_MAX_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      this.audit({ action: "adapter.secret.set", ok: false, platform, errorCode: "ADAPTER_CONFIG_INVALID", meta: { key } });
      throw new RemoteError("ADAPTER_CONFIG_INVALID", "Adapter secret value must be a non-empty string without control characters");
    }
    try {
      this.vault.setSecret(adapterSecretName(platform, key), value);
      this.audit({ action: "adapter.secret.set", ok: true, platform, meta: { key } });
      this.notify();
      const status = this.getStatus();
      return { ok: true, adapter: status.adapters.find((item) => item.id === platform) as RemoteAdapterStatus, status };
    } catch (error) {
      const code = remoteErrorCode(error) || "VAULT_ERROR";
      this.audit({ action: "adapter.secret.set", ok: false, platform, errorCode: code, meta: { key } });
      throw error instanceof RemoteError ? error : new RemoteError("VAULT_ERROR", "Failed to store adapter secret");
    }
  }

  clearAdapterSecret(platform: RemotePlatform, key: unknown): RemoteAdapterSecretClearResult {
    if (!isRemotePlatform(platform)) {
      this.audit({ action: "adapter.secret.clear", ok: false, errorCode: "INVALID_PLATFORM" });
      throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    }
    if (!isAllowedAdapterSecretKey(platform, key)) {
      this.audit({ action: "adapter.secret.clear", ok: false, platform, errorCode: "ADAPTER_CONFIG_INVALID" });
      throw new RemoteError("ADAPTER_CONFIG_INVALID", `Unknown secret key for "${platform}"`);
    }
    let cleared = false;
    try {
      cleared = this.vault.deleteSecret(adapterSecretName(platform, key));
    } catch {
      cleared = false;
    }
    this.audit({ action: "adapter.secret.clear", ok: true, platform, meta: { key, cleared } });
    this.notify();
    const status = this.getStatus();
    return { ok: true, cleared, adapter: status.adapters.find((item) => item.id === platform) as RemoteAdapterStatus, status };
  }

  async startAdapter(platform: RemotePlatform): Promise<RemoteAdapterActionResult> {
    if (!isRemotePlatform(platform)) throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    const adapter = this.registry.get(platform);
    if (!adapter) {
      this.audit({ action: "adapter.start", ok: false, platform, errorCode: "ADAPTER_NOT_REGISTERED" });
      throw new RemoteError("ADAPTER_NOT_REGISTERED", `Remote adapter "${platform}" is not registered`);
    }
    const config = loadRemoteConfig(this.baseAgentDir);
    if (!config.enabled) {
      this.audit({ action: "adapter.start", ok: false, platform, errorCode: "REMOTE_DISABLED" });
      throw new RemoteError("REMOTE_DISABLED", "Remote Access is disabled in Pi Nook");
    }
    if (!config.adapters[platform].enabled) {
      this.audit({ action: "adapter.start", ok: false, platform, errorCode: "ADAPTER_DISABLED" });
      throw new RemoteError("ADAPTER_DISABLED", `Remote platform "${platform}" is disabled`);
    }
    await this.registry.startAdapter(adapter, this.adapterContext(adapter));
    const status = this.getStatus();
    const adapterStatus = status.adapters.find((item) => item.id === platform) as RemoteAdapterStatus;
    const ok = adapterStatus.state === "running" || adapterStatus.state === "connected" || adapterStatus.state === "starting";
    let errorCode: RemoteErrorCode | undefined;
    if (!ok) {
      if (adapterStatus.errorCode) errorCode = adapterStatus.errorCode as RemoteErrorCode;
      else if (adapterStatus.state === "unconfigured") errorCode = "ADAPTER_UNCONFIGURED";
      else if (adapterStatus.state === "missing_dependency") errorCode = "MISSING_DEPENDENCY";
      else errorCode = "ADAPTER_ERROR";
    }
    this.audit({ action: "adapter.start", ok, platform, ...(errorCode ? { errorCode } : {}) });
    this.notify();
    const out: RemoteAdapterActionResult = { ok, adapter: adapterStatus, status };
    if (!ok) {
      out.errorCode = errorCode;
      out.error = adapterStatus.lastError || adapterStatus.error || "Adapter failed to start";
    }
    return out;
  }

  async stopAdapter(platform: RemotePlatform): Promise<RemoteAdapterActionResult> {
    if (!isRemotePlatform(platform)) throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    const adapter = this.registry.get(platform);
    if (!adapter) {
      this.audit({ action: "adapter.stop", ok: false, platform, errorCode: "ADAPTER_NOT_REGISTERED" });
      throw new RemoteError("ADAPTER_NOT_REGISTERED", `Remote adapter "${platform}" is not registered`);
    }
    await this.registry.stopAdapter(adapter);
    const status = this.getStatus();
    const adapterStatus = status.adapters.find((item) => item.id === platform) as RemoteAdapterStatus;
    const ok = adapterStatus.state === "stopped";
    const errorCode = ok ? undefined : (adapterStatus.errorCode as RemoteErrorCode | undefined) || "ADAPTER_ERROR";
    this.audit({ action: "adapter.stop", ok, platform, ...(errorCode ? { errorCode } : {}) });
    this.notify();
    const out: RemoteAdapterActionResult = { ok, adapter: adapterStatus, status };
    if (!ok) {
      out.errorCode = errorCode;
      out.error = adapterStatus.lastError || adapterStatus.error || "Adapter failed to stop";
    }
    return out;
  }

  async restartAdapter(platform: RemotePlatform): Promise<RemoteAdapterActionResult> {
    if (!isRemotePlatform(platform)) throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    await this.stopAdapter(platform);
    return this.startAdapter(platform);
  }

  async testAdapter(platform: RemotePlatform): Promise<RemoteAdapterActionResult> {
    if (!isRemotePlatform(platform)) throw new RemoteError("INVALID_PLATFORM", "Unknown remote platform");
    const adapter = this.registry.get(platform);
    if (!adapter) {
      this.audit({ action: "adapter.test", ok: false, platform, errorCode: "ADAPTER_NOT_REGISTERED" });
      throw new RemoteError("ADAPTER_NOT_REGISTERED", `Remote adapter "${platform}" is not registered`);
    }
    const statusBefore = this.getStatus();
    const adapterBefore = statusBefore.adapters.find((item) => item.id === platform) as RemoteAdapterStatus;
    if (!adapterBefore.enabled) {
      this.audit({ action: "adapter.test", ok: false, platform, errorCode: "ADAPTER_DISABLED" });
      return { ok: false, adapter: adapterBefore, status: statusBefore, errorCode: "ADAPTER_DISABLED", error: "Adapter is disabled" };
    }
    let result: RemoteAdapterTestResult;
    try {
      if (typeof adapter.test === "function") {
        result = await adapter.test(this.adapterContext(adapter));
      } else {
        result = { ok: true, detail: adapterBefore.detail || "Adapter registered" };
      }
    } catch (error) {
      result = {
        ok: false,
        errorCode: remoteErrorCode(error) || "ADAPTER_ERROR",
        error: redactSecretString(remoteErrorMessage(error)).slice(0, 300),
      };
    }
    const errorCode = result.ok ? undefined : ((result.errorCode as RemoteErrorCode | undefined) || "ADAPTER_ERROR");
    this.audit({ action: "adapter.test", ok: Boolean(result.ok), platform, ...(errorCode ? { errorCode } : {}) });
    this.notify();
    const status = this.getStatus();
    const adapterStatus = status.adapters.find((item) => item.id === platform) as RemoteAdapterStatus;
    const out: RemoteAdapterActionResult = { ok: Boolean(result.ok), adapter: adapterStatus, status };
    if (result.detail) out.detail = redactSecretString(result.detail).slice(0, 300);
    if (!result.ok) {
      out.errorCode = errorCode;
      out.error = redactSecretString(result.error || "Adapter test failed").slice(0, 300);
    }
    return out;
  }

  registerAdapter(adapter: RemoteAdapter): void {
    this.registry.register(adapter);
    this.audit({ action: "adapter.register", ok: true, platform: adapter.id });
    if (this.started) {
      const config = loadRemoteConfig(this.baseAgentDir);
      if (config.enabled && config.adapters[adapter.id]?.enabled === true) {
        void this.registry.startAdapter(adapter, this.adapterContext(adapter));
      }
    }
    this.notify();
  }

  async unregisterAdapter(id: RemotePlatform): Promise<boolean> {
    const adapter = this.registry.get(id);
    if (!adapter) return false;
    await this.registry.stopAdapter(adapter);
    this.registry.unregister(id);
    this.audit({ action: "adapter.unregister", ok: true, platform: id });
    this.notify();
    return true;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const config = loadRemoteConfig(this.baseAgentDir);
    if (config.enabled) {
      await this.registry.startAll(
        (adapter) => this.adapterContext(adapter),
        (adapter) => config.adapters[adapter.id]?.enabled === true,
      );
    }
    this.audit({ action: "manager.start", ok: true, meta: { adapters: this.registry.list().length, enabled: Boolean(config.enabled) } });
    this.notify();
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    // Let any in-flight config reconciliation settle, then stop every adapter so
    // a pending reconcile start cannot leave an adapter running after stop().
    await this.reconcileChain;
    await this.registry.stopAll();
    this.audit({ action: "manager.stop", ok: true });
    this.notify();
  }

  isRunning(): boolean {
    return this.started;
  }

  /* ------------------------------- dispatch ----------------------------- */

  handleInbound(inbound: RemoteInbound): Promise<RemoteDispatchResult> {
    return this.dispatch(inbound);
  }

  async dispatch(inbound: RemoteInbound, commandOverride?: unknown): Promise<RemoteDispatchResult> {
    const platform = inbound?.platform;
    const platformValid = isRemotePlatform(platform);
    const remoteUserId = normalizeRemoteId(inbound?.remoteUserId);
    const chatId = normalizeRemoteId(inbound?.chatId);
    if (!platformValid || !remoteUserId || !chatId) {
      this.audit({ action: "inbound.rejected", ok: false, errorCode: "COMMAND_INVALID", ...(platformValid ? { platform } : {}) });
      return this.errorResult("COMMAND_INVALID", "Invalid remote sender identity");
    }
    if (!this.checkRateLimit(platform, remoteUserId, chatId)) {
      this.audit({ action: "rate.limited", ok: false, platform, errorCode: "RATE_LIMITED" });
      return this.errorResult("RATE_LIMITED", "Too many remote requests; slow down");
    }
    const config = loadRemoteConfig(this.baseAgentDir);
    if (!config.enabled) {
      this.audit({ action: "command.rejected", ok: false, platform, errorCode: "REMOTE_DISABLED" });
      return this.errorResult("REMOTE_DISABLED", "Remote Access is disabled in Pi Nook");
    }
    const adapter = config.adapters[platform];
    if (!adapter.enabled) {
      this.audit({ action: "command.rejected", ok: false, platform, errorCode: "ADAPTER_DISABLED" });
      return this.errorResult("ADAPTER_DISABLED", `Remote platform "${platform}" is disabled`);
    }
    if (!isAllowedIdentity(adapter.allowedUserIds, remoteUserId) || !isAllowedIdentity(adapter.allowedChatIds, chatId)) {
      this.audit({ action: "auth.rejected", ok: false, platform, errorCode: "UNAUTHORIZED", meta: { allowlist: true } });
      return this.errorResult("UNAUTHORIZED", "This remote sender is not allowed by the adapter allowlist");
    }
    const rawCommand = commandOverride !== undefined ? commandOverride : inbound.command !== undefined ? inbound.command : inbound.text;
    const rawCommandChars = typeof rawCommand === "string" ? rawCommand.length : undefined;
    const parsed = parseRemoteCommand(rawCommand);
    const existingDevice = this.pairing.findDeviceByIdentity(platform, remoteUserId, chatId);
    if (!parsed.ok) {
      if (parsed.errorCode === "PAIRING_CODE_INVALID") {
        this.audit({ action: "pairing.redeem", ok: false, platform, errorCode: parsed.errorCode });
        return { ...this.errorResult(parsed.errorCode, parsed.message!), pairingRequired: true };
      }
      if (!existingDevice) {
        this.audit({
          action: "command.rejected",
          ok: false,
          platform,
          errorCode: "PAIRING_REQUIRED",
          ...(rawCommandChars !== undefined ? { meta: { reason: parsed.errorCode, commandChars: rawCommandChars } } : {}),
        });
        return { ...this.errorResult("PAIRING_REQUIRED", REMOTE_PAIRING_HINT), pairingRequired: true };
      }
      if (existingDevice.revokedAt !== undefined) {
        this.audit({ action: "auth.rejected", ok: false, platform, deviceId: existingDevice.id, errorCode: "DEVICE_REVOKED" });
        return this.errorResult("DEVICE_REVOKED", "This device has been revoked");
      }
      this.audit({
        action: "command.invalid",
        ok: false,
        platform,
        deviceId: existingDevice.id,
        errorCode: parsed.errorCode,
        ...(rawCommandChars !== undefined ? { meta: { commandChars: rawCommandChars } } : {}),
      });
      return this.errorResult(parsed.errorCode as RemoteErrorCode, parsed.message!);
    }
    const command = parsed.command as RemoteCommand;
    if (command.type === "pair") {
      return this.handlePairCommand(platform, { remoteUserId, chatId, displayName: inbound.displayName }, command);
    }
    let device: RemoteDeviceRecord;
    try {
      device = this.pairing.authenticateDevice({ platform, remoteUserId, chatId, deviceToken: inbound.deviceToken });
    } catch (error) {
      const code = remoteErrorCode(error) || "UNAUTHORIZED";
      const action = code === "VAULT_UNAVAILABLE" || code === "VAULT_ERROR" ? "auth.error" : code === "PAIRING_REQUIRED" ? "command.rejected" : "auth.rejected";
      this.audit({
        action,
        ok: false,
        platform,
        ...(existingDevice ? { deviceId: existingDevice.id } : {}),
        errorCode: code,
      });
      if (code === "PAIRING_REQUIRED") {
        return { ...this.errorResult("PAIRING_REQUIRED", REMOTE_PAIRING_HINT), pairingRequired: true };
      }
      return this.errorResult(code as RemoteErrorCode, remoteErrorMessage(error));
    }
    return this.executeCommand(device, command, config);
  }

  private handlePairCommand(
    platform: RemotePlatform,
    inbound: { remoteUserId: string; chatId: string; displayName?: string },
    command: Extract<RemoteCommand, { type: "pair" }>,
  ): RemoteDispatchResult {
    const config = loadRemoteConfig(this.baseAgentDir);
    let workspaceRoot: string | undefined;
    if (command.workspaceRoot) {
      const check = resolveAllowedWorkspace(config.workspaceRoots, command.workspaceRoot);
      if (!check.ok) {
        this.audit({ action: "pairing.redeem", ok: false, platform, errorCode: check.errorCode, meta: { workspaceTargeted: true } });
        return { ...this.errorResult(check.errorCode!, check.message!), pairingRequired: true };
      }
      workspaceRoot = check.path!;
    }
    try {
      const { device } = this.pairing.redeemPairingCode({
        code: command.code,
        platform,
        remoteUserId: inbound.remoteUserId,
        chatId: inbound.chatId,
        displayName: command.displayName || inbound.displayName,
        ...(workspaceRoot ? { workspaceRoot } : {}),
      });
      this.audit({
        action: "pairing.redeem",
        ok: true,
        platform,
        deviceId: device.id,
        ...(device.workspaceRoot ? { meta: { workspaceRoot: device.workspaceRoot } } : {}),
      });
      this.notify();
      return { ok: true, command: "pair", data: { device: publicDevice(device) } };
    } catch (error) {
      const code = (remoteErrorCode(error) || "COMMAND_INVALID") as RemoteErrorCode;
      this.audit({
        action: "pairing.redeem",
        ok: false,
        platform,
        errorCode: code,
        ...(command.workspaceRoot ? { meta: { workspaceTargeted: true } } : {}),
      });
      const pairingRequired = code.startsWith("PAIRING_") || code === "DEVICE_ALREADY_PAIRED" || code === "VAULT_UNAVAILABLE";
      return { ...this.errorResult(code, remoteErrorMessage(error)), ...(pairingRequired ? { pairingRequired: true } : {}) };
    }
  }

  private async loadSessionForDevice(
    device: RemoteDeviceRecord,
    config: ReturnType<typeof loadRemoteConfig>,
    sessionId: string,
  ): Promise<{ ok: boolean; session?: RemoteSessionDetail; workspace?: string; code?: RemoteErrorCode; message?: string }> {
    let session: RemoteSessionDetail | null = null;
    try {
      session = await this.host.getSession(sessionId);
    } catch (error) {
      return { ok: false, ...safeHostError(error) };
    }
    if (!session || typeof session !== "object") {
      return { ok: false, code: "SESSION_NOT_FOUND", message: "Session was not found" };
    }
    const rawWorkspace = typeof session.workspace === "string" && session.workspace.trim()
      ? session.workspace
      : typeof session.cwd === "string"
        ? session.cwd
        : "";
    if (!isSessionWorkspaceAllowed(config.workspaceRoots, rawWorkspace, device.workspaceRoot)) {
      return { ok: false, code: "SESSION_NOT_ALLOWED", message: "Session is outside the allowed workspace roots" };
    }
    const workspace = resolveExistingDirectory(rawWorkspace) || rawWorkspace.trim();
    return { ok: true, session, workspace };
  }

  private async executeCommand(
    device: RemoteDeviceRecord,
    command: Exclude<RemoteCommand, { type: "pair" }>,
    config: ReturnType<typeof loadRemoteConfig>,
  ): Promise<RemoteDispatchResult> {
    const action = `command.${command.type}`;
    const base = { platform: device.platform, deviceId: device.id };
    const fail = (code: RemoteErrorCode, message: string, meta?: Record<string, unknown>): RemoteDispatchResult => {
      this.audit({ action, ok: false, ...base, errorCode: code, ...(meta ? { meta } : {}) });
      return this.errorResult(code, message);
    };
    const succeed = (data: unknown, meta?: Record<string, unknown>): RemoteDispatchResult => {
      this.audit({ action, ok: true, ...base, ...(meta ? { meta } : {}) });
      return { ok: true, command: command.type, data };
    };

    switch (command.type) {
      case "status": {
        return succeed({
          enabled: config.enabled,
          remoteApprovals: config.remoteApprovals,
          approvalsNote: config.remoteApprovals
            ? "Remote approvals are explicitly enabled."
            : "Remote approvals are off by default.",
          workspaceRoots: device.workspaceRoot ? [device.workspaceRoot] : [...config.workspaceRoots],
          device: publicDevice(device),
          running: this.started,
        });
      }
      case "help": {
        return succeed({
          commands: REMOTE_HELP_COMMANDS,
          note: "Remote Access is a structured control surface, not a shell. Remote approvals are off by default.",
        });
      }
      case "list_devices": {
        const devices = config.devices
          .filter((item) => item.platform === device.platform && item.remoteUserId === device.remoteUserId)
          .map(publicDevice);
        return succeed({ devices }, { count: devices.length });
      }
      case "list_sessions": {
        let sessions: RemoteSessionSummary[] = [];
        try {
          const listed = await this.host.listSessions();
          sessions = Array.isArray(listed) ? listed : [];
        } catch (error) {
          const mapped = safeHostError(error);
          return fail(mapped.code, mapped.message);
        }
        const safe: Record<string, unknown>[] = [];
        for (const session of sessions) {
          if (!session || typeof session !== "object") continue;
          const rawWorkspace = typeof session.workspace === "string" && session.workspace.trim()
            ? session.workspace
            : typeof session.cwd === "string"
              ? session.cwd
              : "";
          if (!isSessionWorkspaceAllowed(config.workspaceRoots, rawWorkspace, device.workspaceRoot)) continue;
          const workspace = resolveExistingDirectory(rawWorkspace) || rawWorkspace.trim();
          safe.push(safeSessionSummary(session, workspace));
          if (safe.length >= 100) break;
        }
        return succeed({ sessions: safe }, { count: safe.length });
      }
      case "get_session": {
        const loaded = await this.loadSessionForDevice(device, config, command.sessionId);
        if (!loaded.ok) return fail(loaded.code!, loaded.message!, { sessionId: command.sessionId });
        return succeed(safeSessionSummary(loaded.session!, loaded.workspace!), { sessionId: command.sessionId, workspace: loaded.workspace });
      }
      case "new_session": {
        const check = resolveAllowedWorkspace(config.workspaceRoots, command.workspace, device.workspaceRoot);
        if (!check.ok) return fail(check.errorCode!, check.message!, { workspaceTargeted: true });
        let created: { sessionId?: unknown; workspace?: unknown };
        try {
          created = (await this.host.createSession({ workspace: check.path! })) || {};
        } catch (error) {
          const mapped = safeHostError(error);
          return fail(mapped.code, mapped.message, { workspace: check.path });
        }
        const sessionId = typeof created.sessionId === "string" ? created.sessionId.trim() : "";
        if (!sessionId) return fail("HOST_ERROR", "Host bridge did not return a session id", { workspace: check.path });
        return succeed({ sessionId, workspace: check.path }, { sessionId, workspace: check.path });
      }
      case "send_prompt": {
        const loaded = await this.loadSessionForDevice(device, config, command.sessionId);
        if (!loaded.ok) return fail(loaded.code!, loaded.message!, { sessionId: command.sessionId });
        const meta = { sessionId: command.sessionId, workspace: loaded.workspace!, textChars: command.text.length };
        let result: { ok?: boolean; queued?: boolean; runId?: string } | void;
        try {
          result = await this.host.sendPrompt({ sessionId: command.sessionId, text: command.text });
        } catch (error) {
          const mapped = safeHostError(error);
          return fail(mapped.code, mapped.message, meta);
        }
        return succeed(
          { sessionId: command.sessionId, accepted: true, textChars: command.text.length, queued: Boolean(result && result.queued) },
          { ...meta, queued: Boolean(result && result.queued) },
        );
      }
      case "stop_run": {
        const loaded = await this.loadSessionForDevice(device, config, command.sessionId);
        if (!loaded.ok) return fail(loaded.code!, loaded.message!, { sessionId: command.sessionId });
        let result: { stopped?: boolean } | void;
        try {
          result = await this.host.stopRun({ sessionId: command.sessionId });
        } catch (error) {
          const mapped = safeHostError(error);
          return fail(mapped.code, mapped.message, { sessionId: command.sessionId, workspace: loaded.workspace });
        }
        const stopped = !(result && result.stopped === false);
        return succeed({ sessionId: command.sessionId, stopped }, { sessionId: command.sessionId, workspace: loaded.workspace, stopped });
      }
      case "respond_permission": {
        const meta: Record<string, unknown> = { requestId: command.requestId, decision: command.decision };
        if (!config.remoteApprovals) {
          return fail("REMOTE_APPROVALS_DISABLED", "Remote approvals are disabled; enable them explicitly in Pi Nook settings first", meta);
        }
        let pendingSessionId: string | undefined;
        let workspace: string | undefined;
        if (typeof this.host.getPermissionRequest === "function") {
          let pending = null;
          try {
            pending = await this.host.getPermissionRequest(command.requestId);
          } catch (error) {
            const mapped = safeHostError(error);
            return fail(mapped.code, mapped.message, meta);
          }
          if (!pending) return fail("PERMISSION_REQUEST_NOT_FOUND", "Permission request was not found", meta);
          if (typeof pending.cwd === "string" && pending.cwd.trim()) {
            if (!isSessionWorkspaceAllowed(config.workspaceRoots, pending.cwd, device.workspaceRoot)) {
              return fail("PERMISSION_NOT_ALLOWED", "Permission request is outside the allowed workspace roots", meta);
            }
            workspace = resolveExistingDirectory(pending.cwd) || pending.cwd.trim();
          }
          if (typeof pending.sessionId === "string" && pending.sessionId.trim()) {
            pendingSessionId = pending.sessionId.trim();
            if (!workspace) {
              const loaded = await this.loadSessionForDevice(device, config, pendingSessionId);
              if (!loaded.ok) return fail(loaded.code === "SESSION_NOT_FOUND" ? "PERMISSION_NOT_ALLOWED" : loaded.code!, loaded.message!, meta);
              workspace = loaded.workspace;
            }
          }
          if (!workspace) return fail("PERMISSION_NOT_ALLOWED", "Permission request has no workspace context", meta);
        }
        let result: { ok: boolean; error?: string } | undefined;
        try {
          result = await this.host.respondPermission({
            requestId: command.requestId,
            decision: command.decision as RemotePermissionDecision,
            ...(pendingSessionId ? { sessionId: pendingSessionId } : {}),
          });
        } catch (error) {
          const mapped = safeHostError(error);
          return fail(mapped.code, mapped.message, meta);
        }
        if (result && result.ok === false) {
          const code: RemoteErrorCode = /no pending|not found/i.test(String(result.error || "")) ? "PERMISSION_REQUEST_NOT_FOUND" : "HOST_ERROR";
          return fail(code, redactSecretString(String(result.error || "Permission response failed")).slice(0, 300), meta);
        }
        return succeed(
          { requestId: command.requestId, decision: command.decision, ok: true },
          { ...meta, ...(workspace ? { workspace } : {}), ...(pendingSessionId ? { sessionId: pendingSessionId } : {}) },
        );
      }
      default:
        return fail("UNKNOWN_COMMAND", "Unknown remote command");
    }
  }

  /* -------------------------------- audit ------------------------------- */

  queryAudit(query: RemoteAuditQuery = {}): RemoteAuditQueryResult {
    return queryRemoteAudit(this.baseAgentDir, query, { maxFileBytes: this.auditMaxBytes });
  }

  auditStats(): RemoteAuditStats {
    return computeAuditStats(this.baseAgentDir, { maxFileBytes: this.auditMaxBytes });
  }
}
