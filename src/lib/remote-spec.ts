/**
 * Pi Nook Remote Access core spec — pure shared types, schema validation,
 * structured command parsing and redaction helpers.
 *
 * Remote Access is a controlled remote control surface for Pi Nook sessions,
 * NOT a shell/RDP surface. This module is intentionally free of Node, Electron
 * and React imports so it can be bundled for renderer and unit tests.
 */

export const REMOTE_SCHEMA_VERSION = 1;
export const REMOTE_PLATFORM_IDS = ["telegram", "matrix", "mattermost", "wecom"] as const;
export type RemotePlatform = (typeof REMOTE_PLATFORM_IDS)[number];

export const REMOTE_PLATFORM_LABELS: Record<RemotePlatform, string> = {
  telegram: "Telegram",
  matrix: "Matrix",
  mattermost: "Mattermost",
  wecom: "WeCom",
};

export const MAX_WORKSPACE_ROOTS = 16;
export const MAX_WORKSPACE_ROOT_LENGTH = 1024;
export const MAX_REMOTE_DEVICES = 64;
export const MAX_DEVICE_ID_LENGTH = 64;
export const MAX_REMOTE_ID_LENGTH = 128;
export const MAX_DEVICE_NAME_LENGTH = 80;
export const MAX_ADAPTER_ALLOWLIST_ITEMS = 64;
export const MAX_ADAPTER_ALLOWLIST_ID_LENGTH = 128;

export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 8;
export const DEFAULT_PAIRING_TTL_MS = 10 * 60 * 1000;
export const MIN_PAIRING_TTL_MS = 30_000;
export const MAX_PAIRING_TTL_MS = 60 * 60 * 1000;
export const DEFAULT_PAIRING_MAX_ATTEMPTS = 5;
export const DEFAULT_MAX_ACTIVE_PAIRING_CODES = 16;
export const DEFAULT_PAIRING_RATE_WINDOW_MS = 60_000;
export const DEFAULT_PAIRING_MAX_FAILURES = 10;
export const DEFAULT_PAIRING_MAX_CODES_PER_WINDOW = 20;

export const DEVICE_TOKEN_PREFIX = "rt_";
export const DEVICE_TOKEN_BYTES = 32;

export const MAX_PROMPT_CHARS = 32_000;
export const MAX_COMMAND_CHARS = MAX_PROMPT_CHARS + 2048;
export const MAX_SESSION_ID_LENGTH = 256;
export const MAX_REQUEST_ID_LENGTH = 256;
export const MAX_AUDIT_ACTION_LENGTH = 64;
export const AUDIT_DEFAULT_LIMIT = 100;
export const AUDIT_MAX_LIMIT = 500;
export const AUDIT_MAX_FILE_BYTES = 512 * 1024;
export const AUDIT_MAX_META_KEYS = 24;
export const AUDIT_MAX_META_DEPTH = 3;
export const AUDIT_MAX_META_ARRAY = 32;
export const AUDIT_MAX_STRING_LENGTH = 300;
export const SECRET_NAME_MAX_LENGTH = 80;

const SECRET_NAME_RE = /^[a-z0-9][a-z0-9._:-]{0,79}$/;
const DEVICE_ID_RE = /^dev-[a-f0-9]{8,32}$/;
const DEVICE_TOKEN_RE = /^rt_[a-f0-9]{64}$/;
const AUDIT_ACTION_RE = /^[a-z][a-z0-9._-]{0,63}$/;
const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export type RemoteErrorCode =
  | "REMOTE_DISABLED"
  | "ADAPTER_DISABLED"
  | "ADAPTER_ALREADY_REGISTERED"
  | "ADAPTER_NOT_REGISTERED"
  | "ADAPTER_UNCONFIGURED"
  | "ADAPTER_SECRET_MISSING"
  | "ADAPTER_CONFIG_INVALID"
  | "MISSING_DEPENDENCY"
  | "E2EE_REQUIRED"
  | "WECOM_CRYPTO_ERROR"
  | "UNOFFICIAL_WECHAT_UNSUPPORTED"
  | "ADAPTER_ERROR"
  | "INVALID_PLATFORM"
  | "INVALID_CONFIG"
  | "UNAUTHORIZED"
  | "PAIRING_REQUIRED"
  | "PAIRING_CODE_INVALID"
  | "PAIRING_CODE_EXPIRED"
  | "PAIRING_CODE_USED"
  | "PAIRING_TOO_MANY_ATTEMPTS"
  | "PAIRING_RATE_LIMITED"
  | "DEVICE_REVOKED"
  | "DEVICE_NOT_FOUND"
  | "DEVICE_LIMIT_REACHED"
  | "DEVICE_ALREADY_PAIRED"
  | "WORKSPACE_INVALID"
  | "WORKSPACE_NOT_ALLOWED"
  | "SESSION_NOT_FOUND"
  | "SESSION_NOT_ALLOWED"
  | "PROMPT_EMPTY"
  | "PROMPT_TOO_LARGE"
  | "COMMAND_INVALID"
  | "UNKNOWN_COMMAND"
  | "RAW_SHELL_REJECTED"
  | "REMOTE_APPROVALS_DISABLED"
  | "PERMISSION_REQUEST_NOT_FOUND"
  | "PERMISSION_NOT_ALLOWED"
  | "RATE_LIMITED"
  | "HOST_ERROR"
  | "HOST_UNAVAILABLE"
  | "HOST_UNSUPPORTED"
  | "VAULT_UNAVAILABLE"
  | "VAULT_ERROR"
  | "AUDIT_ERROR";

export class RemoteError extends Error {
  readonly code: RemoteErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: RemoteErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "RemoteError";
    this.code = code;
    if (details) this.details = details;
  }
}

export function isRemoteError(error: unknown, code?: RemoteErrorCode): error is RemoteError {
  if (!(error instanceof RemoteError)) {
    return Boolean(error && typeof error === "object" && (error as any).name === "RemoteError" && typeof (error as any).code === "string");
  }
  return !code || error.code === code;
}

export function remoteErrorCode(error: unknown): RemoteErrorCode | null {
  if (error instanceof RemoteError) return error.code;
  const maybe = (error as any)?.code;
  return typeof maybe === "string" && ERROR_CODE_RE.test(maybe) ? (maybe as RemoteErrorCode) : null;
}

export function remoteErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? "Remote error");
}

/* ------------------------------------------------------------------ */
/* Platforms / adapters                                                */
/* ------------------------------------------------------------------ */

export function isRemotePlatform(value: unknown): value is RemotePlatform {
  return typeof value === "string" && (REMOTE_PLATFORM_IDS as readonly string[]).includes(value);
}

export interface RemoteTelegramOptions {
  botUsername?: string;
  pollTimeoutSec?: number;
}

export interface RemoteMatrixOptions {
  homeserverUrl?: string;
  userId?: string;
  roomAllowlist?: string[];
}

export interface RemoteMattermostOptions {
  baseUrl?: string;
  teamId?: string;
  channelAllowlist?: string[];
}

export type RemoteWecomMode = "wecom" | "official-account";

export interface RemoteWecomOptions {
  mode?: RemoteWecomMode;
  corpId?: string;
  agentId?: string;
  appId?: string;
  callbackPort?: number;
  callbackPath?: string;
  /** Explicit opt-in for unauthenticated Official Account plaintext XML callbacks (not recommended). */
  allowPlaintextCallbacks?: boolean;
}

export interface RemoteAdapterOptionsByPlatform {
  telegram: RemoteTelegramOptions;
  matrix: RemoteMatrixOptions;
  mattermost: RemoteMattermostOptions;
  wecom: RemoteWecomOptions;
}

/**
 * Non-secret per-platform metadata stored in config.json. Secrets are NEVER
 * accepted here — they live write-only in the encrypted vault keyed by
 * `adapter:<platform>:<key>`.
 */
export const REMOTE_ADAPTER_OPTION_KEYS: Record<RemotePlatform, readonly string[]> = {
  telegram: ["botUsername", "pollTimeoutSec"],
  matrix: ["homeserverUrl", "userId", "roomAllowlist"],
  mattermost: ["baseUrl", "teamId", "channelAllowlist"],
  wecom: ["mode", "corpId", "agentId", "appId", "callbackPort", "callbackPath", "allowPlaintextCallbacks"],
};

/** Allowed write-only secret keys per platform (vault names only). */
export const REMOTE_ADAPTER_SECRET_KEYS: Record<RemotePlatform, readonly string[]> = {
  telegram: ["bot-token"],
  matrix: ["access-token"],
  mattermost: ["access-token"],
  wecom: ["corp-secret", "callback-token", "encoding-aes-key", "app-secret"],
};

export const REMOTE_ADAPTER_SECRET_MAX_LENGTH = 8192;

export function adapterSecretName(platform: RemotePlatform, key: string): string {
  return `adapter:${platform}:${key}`;
}

export function isAllowedAdapterSecretKey(platform: RemotePlatform, key: unknown): key is string {
  return typeof key === "string" && (REMOTE_ADAPTER_SECRET_KEYS[platform] || []).includes(key);
}

export interface RemoteAdapterConfig {
  enabled: boolean;
  allowedUserIds: string[];
  allowedChatIds: string[];
  /** Strictly validated non-secret platform metadata (see validateAdapterOptions). */
  options?: Record<string, unknown>;
}

export type RemoteAdaptersConfig = Record<RemotePlatform, RemoteAdapterConfig>;

export function defaultRemoteAdapterConfig(): RemoteAdapterConfig {
  return { enabled: false, allowedUserIds: [], allowedChatIds: [] };
}

export function defaultRemoteAdapters(): RemoteAdaptersConfig {
  const out = {} as RemoteAdaptersConfig;
  for (const platform of REMOTE_PLATFORM_IDS) out[platform] = defaultRemoteAdapterConfig();
  return out;
}

export interface RemoteDeviceRecord {
  id: string;
  platform: RemotePlatform;
  remoteUserId: string;
  chatId: string;
  displayName: string;
  workspaceRoot?: string;
  createdAt: number;
  lastSeenAt?: number;
  revokedAt?: number;
}

export interface RemoteDevicePublic extends RemoteDeviceRecord {
  active: boolean;
}

export interface RemoteConfigV1 {
  version: 1;
  enabled: boolean;
  workspaceRoots: string[];
  remoteApprovals: boolean;
  adapters: RemoteAdaptersConfig;
  devices: RemoteDeviceRecord[];
}

export type RemotePublicConfig = Omit<RemoteConfigV1, "devices">;

export interface RemoteConfigPatch {
  enabled?: boolean;
  workspaceRoots?: string[];
  remoteApprovals?: boolean;
  adapters?: Partial<Record<RemotePlatform, Partial<RemoteAdapterConfig>>>;
}

export function defaultRemoteConfig(): RemoteConfigV1 {
  return {
    version: REMOTE_SCHEMA_VERSION,
    enabled: false,
    workspaceRoots: [],
    remoteApprovals: false,
    adapters: defaultRemoteAdapters(),
    devices: [],
  };
}

export function publicRemoteConfig(config: RemoteConfigV1): RemotePublicConfig {
  return {
    version: 1,
    enabled: Boolean(config.enabled),
    workspaceRoots: [...(config.workspaceRoots || [])],
    remoteApprovals: Boolean(config.remoteApprovals),
    adapters: normalizeAdaptersTolerant(config.adapters),
  };
}

export function publicDevice(device: RemoteDeviceRecord): RemoteDevicePublic {
  const out: RemoteDevicePublic = {
    id: device.id,
    platform: device.platform,
    remoteUserId: device.remoteUserId,
    chatId: device.chatId,
    displayName: device.displayName,
    createdAt: device.createdAt,
    active: device.revokedAt === undefined,
  };
  if (device.workspaceRoot) out.workspaceRoot = device.workspaceRoot;
  if (device.lastSeenAt !== undefined) out.lastSeenAt = device.lastSeenAt;
  if (device.revokedAt !== undefined) out.revokedAt = device.revokedAt;
  return out;
}

export function isAllowedIdentity(allowlist: string[] | undefined, id: string): boolean {
  if (!allowlist || allowlist.length === 0) return true;
  return allowlist.includes(id);
}

/* ------------------------------------------------------------------ */
/* Per-platform non-secret adapter options (strict validation)          */
/* ------------------------------------------------------------------ */

export interface AdapterOptionsValidation {
  ok: boolean;
  options: Record<string, unknown>;
  error?: string;
  errorCode?: RemoteErrorCode;
}

const UNOFFICIAL_WECOM_KEY_RE = /(?:personal|unofficial|wechaty|ipad|padlocal|webprotocol|^(?:hooks?|wechat|weixin|personalaccount)$)/i;
const UNOFFICIAL_WECOM_MODE_RE = /personal|unofficial|wechat|weixin|ipad|hook|web|pad/i;
const MATRIX_USER_RE = /^@[^\s:]{1,128}:[^\s:]{1,128}$/;
const ROOM_ID_RE = /^[!#][^\s]{1,127}$/;
const GENERIC_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const TEAM_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const CORP_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const AGENT_ID_RE = /^\d{1,20}$/;
const APP_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const CALLBACK_PATH_RE = /^\/[A-Za-z0-9._~\/-]{0,127}$/;

function optionString(value: unknown, label: string, maxLength: number): { ok: boolean; value?: string; error?: string } {
  if (value === null || value === "") return { ok: true, value: undefined };
  if (typeof value !== "string") return { ok: false, error: `${label} must be a string` };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (trimmed.length > maxLength) return { ok: false, error: `${label} is too long` };
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, error: `${label} contains control characters` };
  return { ok: true, value: trimmed };
}

function optionUrl(value: unknown, label: string): { ok: boolean; value?: string; error?: string } {
  const raw = optionString(value, label, 2048);
  if (!raw.ok || raw.value === undefined) return raw;
  let parsed: URL;
  try {
    parsed = new URL(raw.value);
  } catch {
    return { ok: false, error: `${label} must be an http(s) URL` };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: `${label} must use http or https` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: `${label} must not include credentials` };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: `${label} must not include a query string or fragment` };
  }
  const clean = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  if (clean.length > 2048) return { ok: false, error: `${label} is too long` };
  return { ok: true, value: clean };
}

function optionAllowlist(value: unknown, label: string, pattern: RegExp): { ok: boolean; value?: string[]; error?: string } {
  if (value === null) return { ok: true, value: [] };
  if (!Array.isArray(value)) return { ok: false, error: `${label} must be an array` };
  if (value.length > MAX_ADAPTER_ALLOWLIST_ITEMS) {
    return { ok: false, error: `${label} allows at most ${MAX_ADAPTER_ALLOWLIST_ITEMS} entries` };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return { ok: false, error: `${label} entries must be strings` };
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_ADAPTER_ALLOWLIST_ID_LENGTH) {
      return { ok: false, error: `${label} entries must be short non-empty strings` };
    }
    if (!pattern.test(trimmed)) return { ok: false, error: `${label} contains an invalid entry` };
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return { ok: true, value: out };
}

function validateTelegramOptions(raw: Record<string, unknown>): AdapterOptionsValidation {
  const out: Record<string, unknown> = {};
  if ("botUsername" in raw) {
    const username = optionString(raw.botUsername, "botUsername", 64);
    if (!username.ok) return { ok: false, options: {}, error: username.error, errorCode: "INVALID_CONFIG" };
    if (username.value !== undefined) {
      const clean = username.value.replace(/^@/, "");
      if (!/^[A-Za-z0-9_]{3,64}$/.test(clean)) {
        return { ok: false, options: {}, error: "botUsername must be a Telegram username", errorCode: "INVALID_CONFIG" };
      }
      out.botUsername = clean;
    }
  }
  if ("pollTimeoutSec" in raw) {
    if (raw.pollTimeoutSec === null) {
      // reset to default
    } else if (typeof raw.pollTimeoutSec !== "number" || !Number.isFinite(raw.pollTimeoutSec)) {
      return { ok: false, options: {}, error: "pollTimeoutSec must be a number", errorCode: "INVALID_CONFIG" };
    } else {
      const value = Math.floor(raw.pollTimeoutSec);
      if (value < 1 || value > 60) return { ok: false, options: {}, error: "pollTimeoutSec must be between 1 and 60", errorCode: "INVALID_CONFIG" };
      out.pollTimeoutSec = value;
    }
  }
  return { ok: true, options: out };
}

function validateMatrixOptions(raw: Record<string, unknown>): AdapterOptionsValidation {
  const out: Record<string, unknown> = {};
  if ("homeserverUrl" in raw) {
    const url = optionUrl(raw.homeserverUrl, "homeserverUrl");
    if (!url.ok) return { ok: false, options: {}, error: url.error, errorCode: "INVALID_CONFIG" };
    if (url.value !== undefined) out.homeserverUrl = url.value;
  }
  if ("userId" in raw) {
    const userId = optionString(raw.userId, "userId", 256);
    if (!userId.ok) return { ok: false, options: {}, error: userId.error, errorCode: "INVALID_CONFIG" };
    if (userId.value !== undefined) {
      if (!MATRIX_USER_RE.test(userId.value)) {
        return { ok: false, options: {}, error: "userId must be a Matrix user id like @bot:example.org", errorCode: "INVALID_CONFIG" };
      }
      out.userId = userId.value;
    }
  }
  if ("roomAllowlist" in raw) {
    const rooms = optionAllowlist(raw.roomAllowlist, "roomAllowlist", ROOM_ID_RE);
    if (!rooms.ok) return { ok: false, options: {}, error: rooms.error, errorCode: "INVALID_CONFIG" };
    out.roomAllowlist = rooms.value || [];
  }
  return { ok: true, options: out };
}

function validateMattermostOptions(raw: Record<string, unknown>): AdapterOptionsValidation {
  const out: Record<string, unknown> = {};
  if ("baseUrl" in raw) {
    const url = optionUrl(raw.baseUrl, "baseUrl");
    if (!url.ok) return { ok: false, options: {}, error: url.error, errorCode: "INVALID_CONFIG" };
    if (url.value !== undefined) out.baseUrl = url.value;
  }
  if ("teamId" in raw) {
    const teamId = optionString(raw.teamId, "teamId", 64);
    if (!teamId.ok) return { ok: false, options: {}, error: teamId.error, errorCode: "INVALID_CONFIG" };
    if (teamId.value !== undefined) {
      if (!TEAM_ID_RE.test(teamId.value)) {
        return { ok: false, options: {}, error: "teamId contains invalid characters", errorCode: "INVALID_CONFIG" };
      }
      out.teamId = teamId.value;
    }
  }
  if ("channelAllowlist" in raw) {
    const channels = optionAllowlist(raw.channelAllowlist, "channelAllowlist", GENERIC_ID_RE);
    if (!channels.ok) return { ok: false, options: {}, error: channels.error, errorCode: "INVALID_CONFIG" };
    out.channelAllowlist = channels.value || [];
  }
  return { ok: true, options: out };
}

function validateWecomOptions(raw: Record<string, unknown>): AdapterOptionsValidation {
  for (const key of Object.keys(raw)) {
    if ((REMOTE_ADAPTER_OPTION_KEYS.wecom as readonly string[]).includes(key)) continue;
    if (UNOFFICIAL_WECOM_KEY_RE.test(key)) {
      return {
        ok: false,
        options: {},
        error: "Unofficial personal WeChat integration is not supported; use an official WeCom self-built app or WeChat Official Account webhook",
        errorCode: "UNOFFICIAL_WECHAT_UNSUPPORTED",
      };
    }
    return { ok: false, options: {}, error: `Unsupported adapter option \"${key.slice(0, 60)}\"`, errorCode: "INVALID_CONFIG" };
  }
  const out: Record<string, unknown> = {};
  if ("mode" in raw) {
    const mode = optionString(raw.mode, "mode", 40);
    if (!mode.ok) return { ok: false, options: {}, error: mode.error, errorCode: "INVALID_CONFIG" };
    if (mode.value !== undefined) {
      if (mode.value !== "wecom" && mode.value !== "official-account") {
        if (UNOFFICIAL_WECOM_MODE_RE.test(mode.value)) {
          return {
            ok: false,
            options: {},
            error: "Unofficial personal WeChat mode is not supported; only official WeCom self-built apps and WeChat Official Account webhooks are available",
            errorCode: "UNOFFICIAL_WECHAT_UNSUPPORTED",
          };
        }
        return { ok: false, options: {}, error: 'mode must be "wecom" or "official-account"', errorCode: "INVALID_CONFIG" };
      }
      out.mode = mode.value;
    }
  }
  if ("corpId" in raw) {
    const corpId = optionString(raw.corpId, "corpId", 64);
    if (!corpId.ok) return { ok: false, options: {}, error: corpId.error, errorCode: "INVALID_CONFIG" };
    if (corpId.value !== undefined) {
      if (!CORP_ID_RE.test(corpId.value)) return { ok: false, options: {}, error: "corpId contains invalid characters", errorCode: "INVALID_CONFIG" };
      out.corpId = corpId.value;
    }
  }
  if ("agentId" in raw) {
    const rawAgent = raw.agentId;
    if (rawAgent === null || rawAgent === "") {
      // cleared
    } else if (typeof rawAgent === "number" && Number.isInteger(rawAgent) && rawAgent > 0 && rawAgent <= Number.MAX_SAFE_INTEGER) {
      out.agentId = String(rawAgent);
    } else {
      const agentId = optionString(rawAgent, "agentId", 20);
      if (!agentId.ok) return { ok: false, options: {}, error: agentId.error, errorCode: "INVALID_CONFIG" };
      if (agentId.value !== undefined) {
        if (!AGENT_ID_RE.test(agentId.value)) return { ok: false, options: {}, error: "agentId must be a numeric WeCom agent id", errorCode: "INVALID_CONFIG" };
        out.agentId = agentId.value;
      }
    }
  }
  if ("appId" in raw) {
    const appId = optionString(raw.appId, "appId", 64);
    if (!appId.ok) return { ok: false, options: {}, error: appId.error, errorCode: "INVALID_CONFIG" };
    if (appId.value !== undefined) {
      if (!APP_ID_RE.test(appId.value)) return { ok: false, options: {}, error: "appId contains invalid characters", errorCode: "INVALID_CONFIG" };
      out.appId = appId.value;
    }
  }
  if ("callbackPort" in raw) {
    if (raw.callbackPort === null) {
      // cleared
    } else if (typeof raw.callbackPort !== "number" || !Number.isInteger(raw.callbackPort) || raw.callbackPort < 1 || raw.callbackPort > 65535) {
      return { ok: false, options: {}, error: "callbackPort must be an integer between 1 and 65535", errorCode: "INVALID_CONFIG" };
    } else {
      out.callbackPort = raw.callbackPort;
    }
  }
  if ("callbackPath" in raw) {
    const callbackPath = optionString(raw.callbackPath, "callbackPath", 128);
    if (!callbackPath.ok) return { ok: false, options: {}, error: callbackPath.error, errorCode: "INVALID_CONFIG" };
    if (callbackPath.value !== undefined) {
      if (!CALLBACK_PATH_RE.test(callbackPath.value) || callbackPath.value.includes("//") || callbackPath.value.includes("..")) {
        return { ok: false, options: {}, error: "callbackPath must be an absolute path without .. segments", errorCode: "INVALID_CONFIG" };
      }
      out.callbackPath = callbackPath.value;
    }
  }
  if ("allowPlaintextCallbacks" in raw) {
    if (raw.allowPlaintextCallbacks === null) {
      // cleared (default fail-closed)
    } else if (typeof raw.allowPlaintextCallbacks !== "boolean") {
      return { ok: false, options: {}, error: "allowPlaintextCallbacks must be a boolean", errorCode: "INVALID_CONFIG" };
    } else if (raw.allowPlaintextCallbacks === true) {
      out.allowPlaintextCallbacks = true;
    }
  }
  return { ok: true, options: out };
}

/** Strict validation of non-secret adapter options for a platform. */
export function validateAdapterOptions(platform: RemotePlatform, raw: unknown): AdapterOptionsValidation {
  if (!isRemotePlatform(platform)) return { ok: false, options: {}, error: "Unknown remote platform", errorCode: "INVALID_PLATFORM" };
  if (raw === undefined || raw === null) return { ok: true, options: {} };
  if (!isPlainObject(raw)) return { ok: false, options: {}, error: "Adapter options must be an object", errorCode: "INVALID_CONFIG" };
  const allowed = REMOTE_ADAPTER_OPTION_KEYS[platform];
  if (platform === "wecom") return validateWecomOptions(raw);
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      return { ok: false, options: {}, error: `Unsupported adapter option \"${key.slice(0, 60)}\"`, errorCode: "INVALID_CONFIG" };
    }
  }
  if (platform === "telegram") return validateTelegramOptions(raw);
  if (platform === "matrix") return validateMatrixOptions(raw);
  return validateMattermostOptions(raw);
}

export function normalizeAllowlist(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_ADAPTER_ALLOWLIST_ID_LENGTH) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_ADAPTER_ALLOWLIST_ITEMS) break;
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeAdapterConfigTolerant(platform: RemotePlatform, raw: unknown): RemoteAdapterConfig {
  const base = defaultRemoteAdapterConfig();
  if (!isPlainObject(raw)) return base;
  const config: RemoteAdapterConfig = {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : false,
    allowedUserIds: normalizeAllowlist(raw.allowedUserIds),
    allowedChatIds: normalizeAllowlist(raw.allowedChatIds),
  };
  const options = validateAdapterOptions(platform, raw.options);
  if (options.ok && Object.keys(options.options).length > 0) config.options = options.options;
  return config;
}

function normalizeAdaptersTolerant(raw: unknown): RemoteAdaptersConfig {
  const out = defaultRemoteAdapters();
  if (!isPlainObject(raw)) return out;
  for (const platform of REMOTE_PLATFORM_IDS) {
    out[platform] = normalizeAdapterConfigTolerant(platform, raw[platform]);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Workspace roots (pure path shape; filesystem checks live in Electron) */
/* ------------------------------------------------------------------ */

export function isAbsolutePathLike(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

/**
 * Pure workspace root shape validation: absolute path, no `.`/`..` segments,
 * no NUL, bounded length, not a filesystem root. Returns a normalized path
 * with forward slashes and without a trailing slash, or null when invalid.
 */
export function normalizeWorkspaceRootPath(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (!raw || raw.length > MAX_WORKSPACE_ROOT_LENGTH) return null;
  if (raw.includes("\0")) return null;
  if (!isAbsolutePathLike(raw)) return null;
  if (raw.startsWith("\\\\")) return null; // UNC roots are not supported
  const normalizedSlashes = raw.replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!normalizedSlashes.startsWith("/") && !/^[A-Za-z]:\//.test(normalizedSlashes)) return null;
  const segments = normalizedSlashes.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (segment === "." || segment === "..") return null;
  }
  let normalized = normalizedSlashes.length > 1 && normalizedSlashes.endsWith("/")
    ? normalizedSlashes.slice(0, -1)
    : normalizedSlashes;
  if (normalized === "/" || /^[A-Za-z]:\/$/.test(normalized)) return null;
  if (normalized.length > MAX_WORKSPACE_ROOT_LENGTH) return null;
  return normalized;
}

export function normalizeWorkspaceRootList(value: unknown, normalizeRoot?: (value: unknown) => string | null): string[] {
  if (!Array.isArray(value)) return [];
  const normalize = normalizeRoot || normalizeWorkspaceRootPath;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const normalized = normalize(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= MAX_WORKSPACE_ROOTS) break;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Devices                                                             */
/* ------------------------------------------------------------------ */

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_DEVICE_ID_LENGTH && DEVICE_ID_RE.test(value);
}

export function isValidDeviceToken(value: unknown): value is string {
  return typeof value === "string" && DEVICE_TOKEN_RE.test(value);
}

export function isValidSecretName(value: unknown): value is string {
  return typeof value === "string" && value.length <= SECRET_NAME_MAX_LENGTH && SECRET_NAME_RE.test(value);
}

export function normalizeRemoteId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_REMOTE_ID_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

export function normalizeDeviceName(value: unknown): string {
  if (typeof value !== "string") return "Remote device";
  const trimmed = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!trimmed) return "Remote device";
  return trimmed.length > MAX_DEVICE_NAME_LENGTH ? trimmed.slice(0, MAX_DEVICE_NAME_LENGTH) : trimmed;
}

export function normalizeRemoteDeviceRecord(raw: unknown): RemoteDeviceRecord | null {
  if (!isPlainObject(raw)) return null;
  if (!isValidDeviceId(raw.id)) return null;
  if (!isRemotePlatform(raw.platform)) return null;
  const remoteUserId = normalizeRemoteId(raw.remoteUserId);
  const chatId = normalizeRemoteId(raw.chatId);
  if (!remoteUserId || !chatId) return null;
  const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) && raw.createdAt >= 0 ? Math.floor(raw.createdAt) : null;
  if (createdAt === null) return null;
  const record: RemoteDeviceRecord = {
    id: raw.id,
    platform: raw.platform,
    remoteUserId,
    chatId,
    displayName: normalizeDeviceName(raw.displayName),
    createdAt,
  };
  if (raw.workspaceRoot !== undefined && raw.workspaceRoot !== null) {
    const root = normalizeWorkspaceRootPath(raw.workspaceRoot);
    if (root) record.workspaceRoot = root;
  }
  if (raw.lastSeenAt !== undefined && typeof raw.lastSeenAt === "number" && Number.isFinite(raw.lastSeenAt) && raw.lastSeenAt >= 0) {
    record.lastSeenAt = Math.floor(raw.lastSeenAt);
  }
  if (raw.revokedAt !== undefined && typeof raw.revokedAt === "number" && Number.isFinite(raw.revokedAt) && raw.revokedAt >= 0) {
    record.revokedAt = Math.floor(raw.revokedAt);
  }
  return record;
}

function normalizeDevicesTolerant(raw: unknown): RemoteDeviceRecord[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RemoteDeviceRecord[] = [];
  for (const item of raw) {
    const record = normalizeRemoteDeviceRecord(item);
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    out.push(record);
    if (out.length >= MAX_REMOTE_DEVICES) break;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Config load (tolerant) and patch (strict)                           */
/* ------------------------------------------------------------------ */

export function normalizeLoadedRemoteConfig(
  raw: unknown,
  normalizeRoot?: (value: unknown) => string | null,
): RemoteConfigV1 {
  const fallback = defaultRemoteConfig();
  if (!isPlainObject(raw)) return fallback;
  if (raw.version !== undefined && raw.version !== REMOTE_SCHEMA_VERSION) return fallback;
  const config: RemoteConfigV1 = {
    version: REMOTE_SCHEMA_VERSION,
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : false,
    workspaceRoots: normalizeWorkspaceRootList(raw.workspaceRoots, normalizeRoot),
    remoteApprovals: typeof raw.remoteApprovals === "boolean" ? raw.remoteApprovals : false,
    adapters: normalizeAdaptersTolerant(raw.adapters),
    devices: normalizeDevicesTolerant(raw.devices),
  };
  return config;
}

const CONFIG_PATCH_KEYS = new Set(["enabled", "workspaceRoots", "remoteApprovals", "adapters"]);
const ADAPTER_CONFIG_KEYS = new Set(["enabled", "allowedUserIds", "allowedChatIds", "options"]);

export interface ConfigPatchResult {
  ok: boolean;
  config?: RemotePublicConfig;
  error?: string;
  errorCode?: RemoteErrorCode;
}

export function applyRemoteConfigPatch(
  current: RemotePublicConfig,
  patch: unknown,
  normalizeRoot?: (value: unknown) => string | null,
): ConfigPatchResult {
  if (!isPlainObject(patch)) return { ok: false, error: "Remote config patch must be an object", errorCode: "INVALID_CONFIG" };
  for (const key of Object.keys(patch)) {
    if (!CONFIG_PATCH_KEYS.has(key)) return { ok: false, error: `Unsupported field "${key}"`, errorCode: "INVALID_CONFIG" };
  }
  const next: RemotePublicConfig = {
    version: REMOTE_SCHEMA_VERSION,
    enabled: Boolean(current.enabled),
    workspaceRoots: [...(current.workspaceRoots || [])],
    remoteApprovals: Boolean(current.remoteApprovals),
    adapters: normalizeAdaptersTolerant(current.adapters),
  };
  if ("enabled" in patch) {
    if (typeof patch.enabled !== "boolean") return { ok: false, error: 'Field "enabled" must be a boolean', errorCode: "INVALID_CONFIG" };
    next.enabled = patch.enabled;
  }
  if ("remoteApprovals" in patch) {
    if (typeof patch.remoteApprovals !== "boolean") return { ok: false, error: 'Field "remoteApprovals" must be a boolean', errorCode: "INVALID_CONFIG" };
    next.remoteApprovals = patch.remoteApprovals;
  }
  if ("workspaceRoots" in patch) {
    if (!Array.isArray(patch.workspaceRoots)) return { ok: false, error: 'Field "workspaceRoots" must be an array', errorCode: "INVALID_CONFIG" };
    if (patch.workspaceRoots.length > MAX_WORKSPACE_ROOTS) {
      return { ok: false, error: `At most ${MAX_WORKSPACE_ROOTS} workspace roots are allowed`, errorCode: "INVALID_CONFIG" };
    }
    const normalize = normalizeRoot || normalizeWorkspaceRootPath;
    const seen = new Set<string>();
    const roots: string[] = [];
    for (const item of patch.workspaceRoots) {
      if (typeof item !== "string") return { ok: false, error: "Workspace roots must be absolute paths", errorCode: "INVALID_CONFIG" };
      if (item.length > MAX_WORKSPACE_ROOT_LENGTH) return { ok: false, error: "Workspace root is too long", errorCode: "INVALID_CONFIG" };
      const normalized = normalize(item);
      if (!normalized) return { ok: false, error: `Invalid workspace root "${item.slice(0, 120)}": must be an existing absolute directory without ".." segments`, errorCode: "INVALID_CONFIG" };
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      roots.push(normalized);
    }
    next.workspaceRoots = roots;
  }
  if ("adapters" in patch) {
    if (!isPlainObject(patch.adapters)) return { ok: false, error: 'Field "adapters" must be an object', errorCode: "INVALID_CONFIG" };
    for (const platformKey of Object.keys(patch.adapters)) {
      if (!isRemotePlatform(platformKey)) return { ok: false, error: `Unknown remote platform "${platformKey}"`, errorCode: "INVALID_CONFIG" };
      const rawAdapter = patch.adapters[platformKey];
      if (!isPlainObject(rawAdapter)) return { ok: false, error: `Adapter config for "${platformKey}" must be an object`, errorCode: "INVALID_CONFIG" };
      for (const key of Object.keys(rawAdapter)) {
        if (!ADAPTER_CONFIG_KEYS.has(key)) return { ok: false, error: `Unsupported adapter field "${key}"`, errorCode: "INVALID_CONFIG" };
      }
      const target: RemoteAdapterConfig = {
        enabled: next.adapters[platformKey].enabled,
        allowedUserIds: [...next.adapters[platformKey].allowedUserIds],
        allowedChatIds: [...next.adapters[platformKey].allowedChatIds],
      };
      if (next.adapters[platformKey].options && Object.keys(next.adapters[platformKey].options!).length > 0) {
        target.options = { ...next.adapters[platformKey].options };
      }
      if ("enabled" in rawAdapter) {
        if (typeof rawAdapter.enabled !== "boolean") return { ok: false, error: `Adapter "${platformKey}" enabled must be a boolean`, errorCode: "INVALID_CONFIG" };
        target.enabled = rawAdapter.enabled;
      }
      for (const listKey of ["allowedUserIds", "allowedChatIds"] as const) {
        if (!(listKey in rawAdapter)) continue;
        const value = rawAdapter[listKey];
        if (!Array.isArray(value)) return { ok: false, error: `Adapter "${platformKey}" ${listKey} must be an array`, errorCode: "INVALID_CONFIG" };
        if (value.length > MAX_ADAPTER_ALLOWLIST_ITEMS) {
          return { ok: false, error: `Adapter "${platformKey}" ${listKey} allows at most ${MAX_ADAPTER_ALLOWLIST_ITEMS} entries`, errorCode: "INVALID_CONFIG" };
        }
        for (const item of value) {
          if (typeof item !== "string" || !item.trim() || item.trim().length > MAX_ADAPTER_ALLOWLIST_ID_LENGTH) {
            return { ok: false, error: `Adapter "${platformKey}" ${listKey} entries must be short non-empty strings`, errorCode: "INVALID_CONFIG" };
          }
        }
        target[listKey] = normalizeAllowlist(value);
      }
      if ("options" in rawAdapter) {
        const validated = validateAdapterOptions(platformKey, rawAdapter.options);
        if (!validated.ok) {
          return { ok: false, error: validated.error || "Invalid adapter options", errorCode: validated.errorCode || "INVALID_CONFIG" };
        }
        if (Object.keys(validated.options).length > 0) target.options = validated.options;
        else delete target.options;
      }
      next.adapters[platformKey] = target;
    }
  }
  return { ok: true, config: next };
}

/* ------------------------------------------------------------------ */
/* Pairing codes                                                       */
/* ------------------------------------------------------------------ */

export function formatPairingCode(code: string): string {
  const normalized = normalizePairingCode(code);
  if (!normalized) return code;
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

export function normalizePairingCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const cleaned = input.replace(/[\s-]+/g, "").toUpperCase();
  if (cleaned.length !== PAIRING_CODE_LENGTH) return null;
  for (const char of cleaned) {
    if (!PAIRING_CODE_ALPHABET.includes(char)) return null;
  }
  return cleaned;
}

export function generatePairingCode(randomBytes: (size: number) => Uint8Array | number[]): string {
  const bytes = randomBytes(PAIRING_CODE_LENGTH);
  if (!bytes || bytes.length < PAIRING_CODE_LENGTH) throw new Error("Not enough random bytes for pairing code");
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    // The alphabet is exactly 32 characters, so masking a byte is unbiased.
    code += PAIRING_CODE_ALPHABET[bytes[i] & 31];
  }
  return code;
}

/* ------------------------------------------------------------------ */
/* Structured commands                                                 */
/* ------------------------------------------------------------------ */

export type RemotePermissionDecision = "allow-once" | "allow-session" | "deny";
export const REMOTE_PERMISSION_DECISIONS: RemotePermissionDecision[] = ["allow-once", "allow-session", "deny"];

export type RemoteCommandType =
  | "pair"
  | "status"
  | "list_sessions"
  | "get_session"
  | "new_session"
  | "send_prompt"
  | "stop_run"
  | "respond_permission"
  | "help"
  | "list_devices";

export type RemoteCommand =
  | { type: "pair"; code: string; displayName?: string; workspaceRoot?: string }
  | { type: "status" }
  | { type: "list_sessions" }
  | { type: "get_session"; sessionId: string }
  | { type: "new_session"; workspace: string }
  | { type: "send_prompt"; sessionId: string; text: string }
  | { type: "stop_run"; sessionId: string }
  | { type: "respond_permission"; requestId: string; decision: RemotePermissionDecision }
  | { type: "help" }
  | { type: "list_devices" };

export interface RemoteCommandParseResult {
  ok: boolean;
  command?: RemoteCommand;
  errorCode?: RemoteErrorCode;
  message?: string;
}

const COMMAND_ALIASES: Record<string, RemoteCommandType> = {
  pair: "pair",
  pairing: "pair",
  status: "status",
  sessions: "list_sessions",
  list_sessions: "list_sessions",
  "list-sessions": "list_sessions",
  session: "get_session",
  get_session: "get_session",
  "get-session": "get_session",
  // new_session is not implemented by the production host and is intentionally
  // not advertised or accepted from text; structured callers get UNKNOWN_COMMAND.
  send: "send_prompt",
  send_prompt: "send_prompt",
  "send-prompt": "send_prompt",
  stop: "stop_run",
  stop_run: "stop_run",
  "stop-run": "stop_run",
  respond_permission: "respond_permission",
  "respond-permission": "respond_permission",
  "respond-permission-request": "respond_permission",
  respond: "respond_permission",
  help: "help",
  devices: "list_devices",
  list_devices: "list_devices",
  "list-devices": "list_devices",
};

const COMMAND_ALLOWED_KEYS: Record<RemoteCommandType, Set<string>> = {
  pair: new Set(["type", "command", "code", "displayName", "workspaceRoot"]),
  status: new Set(["type", "command"]),
  list_sessions: new Set(["type", "command"]),
  get_session: new Set(["type", "command", "sessionId", "id"]),
  new_session: new Set(["type", "command", "workspace", "root", "path"]),
  send_prompt: new Set(["type", "command", "sessionId", "id", "text", "prompt", "message"]),
  stop_run: new Set(["type", "command", "sessionId", "id"]),
  respond_permission: new Set(["type", "command", "requestId", "id", "decision"]),
  help: new Set(["type", "command"]),
  list_devices: new Set(["type", "command"]),
};

const SHELL_COMMANDS = new Set([
  "sh", "bash", "zsh", "fish", "dash", "cmd", "powershell", "pwsh", "sudo", "su", "doas",
  "rm", "mv", "cp", "dd", "mkfs", "eval", "exec", "source", "curl", "wget", "nc", "ncat",
  "chmod", "chown", "kill", "killall", "pkill", "python", "python3", "node", "perl", "ruby",
  "php", "ssh", "scp", "rsync", "systemctl", "launchctl", "reg", "del", "format",
  "echo", "cat", "ls", "id", "whoami", "env", "export", "cd", "touch", "mkdir", "rmdir",
  "shell", "terminal", "run", "command", "process", "spawn",
]);

const SHELL_META_RE = /[;&|`$><]|\$\(|\n|\r/;

function commandError(errorCode: RemoteErrorCode, message: string): RemoteCommandParseResult {
  return { ok: false, errorCode, message };
}

interface CommandTypeResolution {
  ok: boolean;
  type?: RemoteCommandType;
  result?: RemoteCommandParseResult;
}

function resolveCommandType(value: unknown): CommandTypeResolution {
  if (typeof value !== "string" || !value.trim()) {
    return { ok: false, result: commandError("COMMAND_INVALID", "Command type is required") };
  }
  const raw = value.trim();
  if (raw.length > 64) return { ok: false, result: commandError("COMMAND_INVALID", "Command type is too long") };
  const normalized = raw.toLowerCase();
  const mapped = COMMAND_ALIASES[normalized];
  if (mapped) return { ok: true, type: mapped };
  const firstToken = normalized.split(/\s+/)[0];
  if (SHELL_COMMANDS.has(firstToken) || SHELL_META_RE.test(raw) || /[^a-z0-9_-]/.test(normalized)) {
    return { ok: false, result: commandError("RAW_SHELL_REJECTED", "Raw shell/exec commands are not supported by Remote Access; use structured commands") };
  }
  return { ok: false, result: commandError("UNKNOWN_COMMAND", `Unknown remote command "${normalized.slice(0, 40)}"`) };
}

interface StringFieldResult {
  ok: boolean;
  value?: string;
  result?: RemoteCommandParseResult;
}

function readStringField(obj: Record<string, any>, keys: string[], label: string, maxLength: number): StringFieldResult {
  let found: { key: string; value: string } | null = null;
  for (const key of keys) {
    if (!(key in obj) || obj[key] === undefined) continue;
    if (typeof obj[key] !== "string") {
      return { ok: false, result: commandError("COMMAND_INVALID", `${label} must be a string`) };
    }
    const trimmed = obj[key].trim();
    if (!trimmed) return { ok: false, result: commandError("COMMAND_INVALID", `${label} is required`) };
    if (trimmed.length > maxLength) return { ok: false, result: commandError("COMMAND_INVALID", `${label} is too long`) };
    if (found && found.value !== trimmed) {
      return { ok: false, result: commandError("COMMAND_INVALID", `Conflicting values for ${label}`) };
    }
    found = { key, value: trimmed };
  }
  if (!found) return { ok: false, result: commandError("COMMAND_INVALID", `${label} is required`) };
  return { ok: true, value: found.value };
}

function normalizeDecision(value: unknown): RemotePermissionDecision | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/_/g, "-");
  if (normalized === "allow-once" || normalized === "allow-session" || normalized === "deny") return normalized;
  return null;
}

function parseStructuredCommand(input: Record<string, any>): RemoteCommandParseResult {
  const hasType = "type" in input && input.type !== undefined;
  const hasCommand = "command" in input && input.command !== undefined;
  const typeField = hasType ? input.type : input.command;
  const resolved = resolveCommandType(typeField);
  if (!resolved.ok) return resolved.result as RemoteCommandParseResult;
  if (hasType && hasCommand && input.type !== input.command) {
    return commandError("COMMAND_INVALID", 'Fields "type" and "command" must match');
  }
  const type = resolved.type as RemoteCommandType;
  const allowed = COMMAND_ALLOWED_KEYS[type];
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return commandError("COMMAND_INVALID", `Unsupported field "${key}" for command "${type}"`);
  }
  switch (type) {
    case "pair": {
      if (typeof input.code !== "string" || !input.code.trim()) return commandError("PAIRING_CODE_INVALID", "Pairing code is required");
      const code = normalizePairingCode(input.code);
      if (!code) return commandError("PAIRING_CODE_INVALID", "Pairing code must be 8 characters without ambiguous letters");
      const command: RemoteCommand = { type: "pair", code };
      if (input.displayName !== undefined) {
        if (typeof input.displayName !== "string") return commandError("COMMAND_INVALID", "displayName must be a string");
        const name = normalizeDeviceName(input.displayName);
        if (name) command.displayName = name;
      }
      if (input.workspaceRoot !== undefined) {
        if (typeof input.workspaceRoot !== "string") return commandError("COMMAND_INVALID", "workspaceRoot must be a string");
        const root = normalizeWorkspaceRootPath(input.workspaceRoot);
        if (!root) return commandError("WORKSPACE_INVALID", "workspaceRoot must be an absolute normalized directory path");
        command.workspaceRoot = root;
      }
      return { ok: true, command };
    }
    case "status":
    case "list_sessions":
    case "help":
    case "list_devices":
      return { ok: true, command: { type } };
    case "get_session": {
      const sessionId = readStringField(input, ["sessionId", "id"], "sessionId", MAX_SESSION_ID_LENGTH);
      if (!sessionId.ok) return sessionId.result!;
      return { ok: true, command: { type, sessionId: sessionId.value! } };
    }
    case "stop_run": {
      const sessionId = readStringField(input, ["sessionId", "id"], "sessionId", MAX_SESSION_ID_LENGTH);
      if (!sessionId.ok) return sessionId.result!;
      return { ok: true, command: { type, sessionId: sessionId.value! } };
    }
    case "new_session": {
      const workspace = readStringField(input, ["workspace", "root", "path"], "workspace", MAX_WORKSPACE_ROOT_LENGTH);
      if (!workspace.ok) return workspace.result!;
      const normalized = normalizeWorkspaceRootPath(workspace.value);
      if (!normalized) return commandError("WORKSPACE_INVALID", "workspace must be an absolute normalized directory path");
      return { ok: true, command: { type, workspace: normalized } };
    }
    case "send_prompt": {
      const sessionId = readStringField(input, ["sessionId", "id"], "sessionId", MAX_SESSION_ID_LENGTH);
      if (!sessionId.ok) return sessionId.result!;
      let text: string | null = null;
      for (const key of ["text", "prompt", "message"]) {
        if (!(key in input) || input[key] === undefined) continue;
        if (typeof input[key] !== "string") return commandError("COMMAND_INVALID", "text must be a string");
        if (text === null) text = input[key];
      }
      if (text === null) return commandError("PROMPT_EMPTY", "text is required");
      if (!text.trim()) return commandError("PROMPT_EMPTY", "Prompt text cannot be empty");
      if (text.length > MAX_PROMPT_CHARS) return commandError("PROMPT_TOO_LARGE", `Prompt text exceeds ${MAX_PROMPT_CHARS} characters`);
      return { ok: true, command: { type, sessionId: sessionId.value!, text } };
    }
    case "respond_permission": {
      const requestId = readStringField(input, ["requestId", "id"], "requestId", MAX_REQUEST_ID_LENGTH);
      if (!requestId.ok) return requestId.result!;
      const decision = normalizeDecision(input.decision);
      if (!decision) return commandError("COMMAND_INVALID", 'decision must be "allow-once", "allow-session" or "deny"');
      return { ok: true, command: { type, requestId: requestId.value!, decision } };
    }
    default:
      return commandError("UNKNOWN_COMMAND", "Unknown remote command");
  }
}

function parseTextCommand(text: string): RemoteCommandParseResult {
  if (text.length > MAX_COMMAND_CHARS) return commandError("PROMPT_TOO_LARGE", "Command is too long");
  const trimmed = text.trim();
  if (!trimmed) return commandError("COMMAND_INVALID", "Command is empty");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(trimmed) && !/^send\b/i.test(trimmed)) {
    return commandError("COMMAND_INVALID", "Command contains control characters");
  }
  const firstLine = trimmed.split(/\r?\n/, 1)[0];
  const spaceIndex = firstLine.search(/\s/);
  const head = (spaceIndex < 0 ? firstLine : firstLine.slice(0, spaceIndex)).toLowerCase();
  const rest = spaceIndex < 0 ? "" : trimmed.slice(spaceIndex).trim();
  if (SHELL_COMMANDS.has(head)) return commandError("RAW_SHELL_REJECTED", "Raw shell/exec commands are not supported by Remote Access; use structured commands");
  const mapped = COMMAND_ALIASES[head];
  if (!mapped) {
    if (SHELL_META_RE.test(trimmed) || /[^a-z0-9_-]/.test(head)) {
      return commandError("RAW_SHELL_REJECTED", "Raw shell/exec commands are not supported by Remote Access; use structured commands");
    }
    return commandError("UNKNOWN_COMMAND", `Unknown remote command "${head.slice(0, 40)}"`);
  }
  if (mapped !== "send_prompt" && /[\r\n]/.test(rest)) return commandError("COMMAND_INVALID", "Unexpected line break in command");
  if (mapped !== "send_prompt" && SHELL_META_RE.test(head + rest)) {
    return commandError("RAW_SHELL_REJECTED", "Raw shell/exec commands are not supported by Remote Access; use structured commands");
  }
  switch (mapped) {
    case "pair": {
      if (!rest) return commandError("PAIRING_CODE_INVALID", "Pairing code is required");
      if (/\s/.test(rest)) return commandError("COMMAND_INVALID", "Send only the pairing code: pair <code>");
      const code = normalizePairingCode(rest);
      if (!code) return commandError("PAIRING_CODE_INVALID", "Pairing code must be 8 characters without ambiguous letters");
      return { ok: true, command: { type: "pair", code } };
    }
    case "status":
    case "list_sessions":
    case "help":
    case "list_devices":
      if (rest) return commandError("COMMAND_INVALID", `Command "${head}" does not take arguments`);
      return { ok: true, command: { type: mapped } };
    case "get_session":
    case "stop_run": {
      if (!rest || /\s/.test(rest)) return commandError("COMMAND_INVALID", `Usage: ${head} <sessionId>`);
      if (rest.length > MAX_SESSION_ID_LENGTH) return commandError("COMMAND_INVALID", "sessionId is too long");
      return { ok: true, command: mapped === "get_session" ? { type: mapped, sessionId: rest } : { type: mapped, sessionId: rest } };
    }
    case "new_session": {
      if (!rest) return commandError("WORKSPACE_INVALID", "Usage: new <workspace>");
      const workspace = normalizeWorkspaceRootPath(rest);
      if (!workspace) return commandError("WORKSPACE_INVALID", "workspace must be an absolute normalized directory path");
      return { ok: true, command: { type: mapped, workspace } };
    }
    case "send_prompt": {
      const idx = rest.search(/\s/);
      if (idx < 0) {
        if (!rest) return commandError("COMMAND_INVALID", "Usage: send <sessionId> <text>");
        return commandError("PROMPT_EMPTY", "Usage: send <sessionId> <text>");
      }
      const sessionId = rest.slice(0, idx).trim();
      const promptText = rest.slice(idx).trim();
      if (!sessionId) return commandError("COMMAND_INVALID", "sessionId is required");
      if (sessionId.length > MAX_SESSION_ID_LENGTH) return commandError("COMMAND_INVALID", "sessionId is too long");
      if (!promptText) return commandError("PROMPT_EMPTY", "Prompt text cannot be empty");
      if (promptText.length > MAX_PROMPT_CHARS) return commandError("PROMPT_TOO_LARGE", `Prompt text exceeds ${MAX_PROMPT_CHARS} characters`);
      return { ok: true, command: { type: mapped, sessionId, text: promptText } };
    }
    case "respond_permission": {
      const parts = rest.split(/\s+/).filter(Boolean);
      if (parts.length !== 2) return commandError("COMMAND_INVALID", "Usage: respond <requestId> <allow-once|allow-session|deny>");
      if (parts[0].length > MAX_REQUEST_ID_LENGTH) return commandError("COMMAND_INVALID", "requestId is too long");
      const decision = normalizeDecision(parts[1]);
      if (!decision) return commandError("COMMAND_INVALID", 'decision must be "allow-once", "allow-session" or "deny"');
      return { ok: true, command: { type: mapped, requestId: parts[0], decision } };
    }
    default:
      return commandError("UNKNOWN_COMMAND", "Unknown remote command");
  }
}

/**
 * Parse a structured remote command (recommended) or a single-line text
 * command from an adapter. Raw shell input is rejected with structured error
 * codes and is never executed.
 */
export function parseRemoteCommand(input: unknown): RemoteCommandParseResult {
  if (typeof input === "string") return parseTextCommand(input);
  if (!isPlainObject(input)) {
    return commandError("COMMAND_INVALID", "Remote command must be a structured object or a command string");
  }
  const serializedSize = (() => {
    try {
      return JSON.stringify(input).length;
    } catch {
      return Number.MAX_SAFE_INTEGER;
    }
  })();
  if (serializedSize > MAX_COMMAND_CHARS + 4096) {
    return commandError("PROMPT_TOO_LARGE", "Remote command payload is too large");
  }
  return parseStructuredCommand(input);
}

/* ------------------------------------------------------------------ */
/* Redaction                                                           */
/* ------------------------------------------------------------------ */

const SECRET_KEY_RE = /(?:token|secret|password|passwd|passphrase|authorization|cookie|credential|api[-_]?key|private[-_]?key|pairing[-_]?code|device[-_]?token|session[-_]?secret|^otp$|^code$)/i;
const CONTENT_KEY_RE = /^(?:text|prompt|message|body|content|command|input|raw|payload|displayName)$/i;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

export function isContentKey(key: string): boolean {
  return CONTENT_KEY_RE.test(key);
}

export function redactSecretString(input: string): string {
  let value = String(input ?? "");
  value = value.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]");
  value = value.replace(/\b((?:access[_-]?|refresh[_-]?|device[_-]?|api[_-]?|auth[_-]?)?token|secret|corpsecret|appsecret|password|passwd|passphrase|api[_-]?key|pairing[_-]?code)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]");
  value = value.replace(/\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, "[redacted]");
  value = value.replace(/\brt_[a-f0-9]{16,}\b/gi, "rt_[redacted]");
  value = value.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
  value = value.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, "[redacted]");
  value = value.replace(/\b(?=[A-HJ-NP-Z2-9]{8}\b)(?=[A-Z0-9]*\d)[A-HJ-NP-Z2-9]{8}\b/g, "[redacted]");
  value = value.replace(/\b[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}\b/g, "[redacted]");
  return value;
}

function sanitizeValue(value: unknown, depth: number, key?: string): unknown {
  if (key && (isSecretKey(key) || isContentKey(key))) return "[redacted]";
  if (value === null || value === undefined) return value === undefined ? undefined : null;
  if (typeof value === "string") {
    const redacted = redactSecretString(value);
    return redacted.length > AUDIT_MAX_STRING_LENGTH ? `${redacted.slice(0, AUDIT_MAX_STRING_LENGTH)}…` : redacted;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    if (depth >= AUDIT_MAX_META_DEPTH) return "[truncated]";
    return value.slice(0, AUDIT_MAX_META_ARRAY).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === "object") {
    if (depth >= AUDIT_MAX_META_DEPTH) return "[truncated]";
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (count >= AUDIT_MAX_META_KEYS) break;
      const sanitized = sanitizeValue(v, depth + 1, k);
      if (sanitized === undefined) continue;
      out[k] = sanitized;
      count += 1;
    }
    return out;
  }
  return "[unsupported]";
}

export function sanitizeAuditMeta(meta: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(meta)) return undefined;
  const out = sanitizeValue(meta, 0) as Record<string, unknown>;
  return out && typeof out === "object" && Object.keys(out).length > 0 ? out : undefined;
}

export function redactSecretsDeep<T = unknown>(value: T): T {
  return sanitizeValue(value, 0) as T;
}

export function isValidAuditAction(action: unknown): action is string {
  return typeof action === "string" && action.length <= MAX_AUDIT_ACTION_LENGTH && AUDIT_ACTION_RE.test(action);
}

/* ------------------------------------------------------------------ */
/* Audit entry types                                                   */
/* ------------------------------------------------------------------ */

export interface RemoteAuditEntry {
  id: string;
  timestamp: string;
  platform?: RemotePlatform;
  deviceId?: string;
  action: string;
  ok: boolean;
  errorCode?: string;
  meta?: Record<string, unknown>;
}

export interface RemoteAuditQuery {
  limit?: number;
  before?: string | null;
  action?: string | null;
}

export interface RemoteAuditQueryResult {
  entries: RemoteAuditEntry[];
  nextBefore: string | null;
  hasMore: boolean;
}

export interface RemoteAuditStats {
  entries: number;
  failures: number;
  bytes: number;
}

export function clampAuditLimit(limit: unknown): number {
  const n = typeof limit === "number" && Number.isFinite(limit) ? Math.floor(limit) : AUDIT_DEFAULT_LIMIT;
  if (n <= 0) return AUDIT_DEFAULT_LIMIT;
  return Math.min(AUDIT_MAX_LIMIT, n);
}

/* ------------------------------------------------------------------ */
/* Vault / status / host bridge / adapter interfaces                   */
/* ------------------------------------------------------------------ */

export interface RemoteSecretBox {
  available(): boolean;
  backend?: string;
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

export interface RemoteVaultStatus {
  available: boolean;
  backend: string;
  entries: number;
  path: string;
}

export interface RemoteSecretVaultLike {
  available(): boolean;
  getSecret(name: string): string | null;
  setSecret(name: string, plain: string): void;
  deleteSecret(name: string): boolean;
  listSecretNames?(): string[];
  status?(): RemoteVaultStatus;
}

export function secretNameForDevice(deviceId: string): string {
  return `device:${deviceId}`;
}

export interface RemoteSessionSummary {
  id: string;
  title?: string;
  workspace?: string;
  cwd?: string;
  messageCount?: number;
  busy?: boolean;
  updatedAt?: string | number | null;
}

export type RemoteSessionDetail = RemoteSessionSummary;

export interface RemotePendingPermission {
  requestId: string;
  sessionId?: string;
  cwd?: string;
  toolName?: string;
  summary?: string;
}

export interface RemoteHostBridge {
  listSessions(): Promise<RemoteSessionSummary[]> | RemoteSessionSummary[];
  getSession(sessionId: string): Promise<RemoteSessionDetail | null> | RemoteSessionDetail | null;
  createSession(input: { workspace: string }): Promise<{ sessionId: string; workspace?: string }> | { sessionId: string; workspace?: string };
  sendPrompt(input: { sessionId: string; text: string }): Promise<{ ok?: boolean; queued?: boolean; runId?: string } | void> | { ok?: boolean; queued?: boolean; runId?: string } | void;
  stopRun(input: { sessionId: string }): Promise<{ stopped?: boolean } | void> | { stopped?: boolean } | void;
  respondPermission(input: { requestId: string; decision: RemotePermissionDecision; sessionId?: string }): Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
  getPermissionRequest?(requestId: string): Promise<RemotePendingPermission | null> | RemotePendingPermission | null;
}

export interface RemoteInbound {
  platform: RemotePlatform;
  remoteUserId: string;
  chatId: string;
  deviceToken?: string;
  command?: unknown;
  text?: string;
  displayName?: string;
}

export interface RemoteDispatchResult {
  ok: boolean;
  command?: string;
  data?: unknown;
  errorCode?: RemoteErrorCode;
  message?: string;
  pairingRequired?: boolean;
}

export interface RemoteAdapterStatus {
  id: RemotePlatform;
  label: string;
  registered: boolean;
  enabled: boolean;
  state: RemoteAdapterRuntimeState;
  error?: string;
  errorCode?: string;
  lastError?: string;
  lastEventAt?: number;
  detail?: string;
  config: RemoteAdapterConfig;
  /** Presence flags only (true/false) — never secret values. */
  secrets?: Record<string, boolean>;
}

export interface RemoteManagerStatus {
  enabled: boolean;
  remoteApprovals: boolean;
  workspaceRoots: string[];
  adapters: RemoteAdapterStatus[];
  devices: RemoteDevicePublic[];
  vault: RemoteVaultStatus;
  audit: RemoteAuditStats;
  pairing: { pending: number };
  running: boolean;
  paths: { config: string; audit: string; secrets: string };
}

export interface RemoteAdapterContext {
  platform: RemotePlatform;
  dispatch: (inbound: RemoteInbound) => Promise<RemoteDispatchResult>;
  getStatus: () => RemoteManagerStatus;
  log?: (message: string) => void;
  /** Main-process only helpers; adapters never expose these over IPC. */
  getAdapterConfig?: () => RemoteAdapterConfig;
  getSecret?: (key: string) => string | null;
  getDeviceToken?: (remoteUserId: string, chatId: string) => string | null;
  notifyChanged?: () => void;
  /** Main-process only bounded persistence (cursors/dedupe) under <remote>/adapter-state-*.json. */
  loadState?: () => unknown;
  saveState?: (state: unknown) => void;
}

export interface RemoteAdapter {
  id: RemotePlatform;
  label: string;
  start(ctx: RemoteAdapterContext): Promise<void> | void;
  stop(): Promise<void> | void;
  status?(): RemoteAdapterStatusDetail | string | null;
  test?(ctx: RemoteAdapterContext): Promise<RemoteAdapterTestResult> | RemoteAdapterTestResult;
}

export const REMOTE_PAIRING_HINT =
  "This sender is not paired with Pi Nook. Open Pi Nook → Settings → Remote Access to create a one-time pairing code, then send: pair <code>.";

export type RemoteAdapterRuntimeState =
  | "unregistered"
  | "stopped"
  | "starting"
  | "running"
  | "connected"
  | "error"
  | "missing_dependency"
  | "unconfigured";

export interface RemoteAdapterStatusDetail {
  state?: RemoteAdapterRuntimeState;
  detail?: string;
  lastError?: string;
  lastEventAt?: number;
}

export interface RemoteAdapterTestResult {
  ok: boolean;
  detail?: string;
  errorCode?: RemoteErrorCode;
  error?: string;
}

export const REMOTE_HELP_COMMANDS: Array<{ type: RemoteCommandType; usage: string; description: string }> = [
  { type: "pair", usage: "pair <code>", description: "Redeem a one-time pairing code from Pi Nook (the only command unpaired senders may use)." },
  { type: "status", usage: "status", description: "Show remote access status for this device." },
  { type: "list_sessions", usage: "sessions", description: "List Pi Nook sessions inside allowed workspace roots." },
  { type: "get_session", usage: "session <sessionId>", description: "Show a safe summary of one allowed session." },
  { type: "send_prompt", usage: "send <sessionId> <text>", description: "Send a prompt to an allowed session through Pi permissions." },
  { type: "stop_run", usage: "stop <sessionId>", description: "Stop the current run of an allowed session." },
  { type: "respond_permission", usage: "respond <requestId> <allow-once|allow-session|deny>", description: "Respond to a pending Pi permission request (only when remote approvals are explicitly enabled)." },
  { type: "list_devices", usage: "devices", description: "List your paired devices." },
  { type: "help", usage: "help", description: "Show available structured commands." },
];
