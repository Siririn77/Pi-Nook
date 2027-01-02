/**
 * Adapter registry for Remote Access: lifecycle + safe status for the
 * platform adapters (Telegram / Matrix / Mattermost / WeCom).
 *
 * Pure Node (no Electron imports). The registry only calls start()/stop() and
 * reads adapter-reported status; all auth/workspace/approval decisions remain
 * inside RemoteManager.dispatch().
 */
import {
  REMOTE_PLATFORM_IDS,
  REMOTE_PLATFORM_LABELS,
  RemoteError,
  isRemotePlatform,
  redactSecretString,
  remoteErrorCode,
  type RemoteAdapter,
  type RemoteAdapterConfig,
  type RemoteAdapterContext,
  type RemoteAdapterRuntimeState,
  type RemoteAdapterStatus,
  type RemoteAdapterStatusDetail,
  type RemotePlatform,
} from "../src/lib/remote-spec.ts";

export type RemoteAdapterState = RemoteAdapterRuntimeState;

export interface RemoteAdapterStatusExtras {
  secrets?: Record<string, boolean>;
}

interface RuntimeEntry {
  adapter: RemoteAdapter;
  state: RemoteAdapterState;
  error?: string;
  errorCode?: string;
  lastError?: string;
  lastEventAt?: number;
}

const ADAPTER_REPORTED_STATES = new Set<RemoteAdapterState>([
  "stopped",
  "starting",
  "running",
  "connected",
  "error",
  "missing_dependency",
  "unconfigured",
]);

function safeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const redacted = redactSecretString(text);
  return redacted.length > 200 ? `${redacted.slice(0, 200)}…` : redacted;
}

function normalizeReportedState(value: unknown): RemoteAdapterState | null {
  return typeof value === "string" && ADAPTER_REPORTED_STATES.has(value as RemoteAdapterState)
    ? (value as RemoteAdapterState)
    : null;
}

function errorStateFor(error: unknown): RemoteAdapterState {
  const code = remoteErrorCode(error);
  if (code === "MISSING_DEPENDENCY") return "missing_dependency";
  if (code === "ADAPTER_UNCONFIGURED" || code === "ADAPTER_SECRET_MISSING") return "unconfigured";
  return "error";
}

export class RemoteAdapterRegistry {
  private readonly entries = new Map<RemotePlatform, RuntimeEntry>();

  register(adapter: RemoteAdapter): void {
    if (!adapter || !isRemotePlatform(adapter.id)) {
      throw new RemoteError("INVALID_PLATFORM", "Remote adapter id must be a known platform");
    }
    if (typeof adapter.label !== "string" || !adapter.label.trim()) {
      throw new RemoteError("ADAPTER_ERROR", "Remote adapter label is required");
    }
    if (typeof adapter.start !== "function" || typeof adapter.stop !== "function") {
      throw new RemoteError("ADAPTER_ERROR", "Remote adapter requires start() and stop()");
    }
    if (this.entries.has(adapter.id)) {
      throw new RemoteError("ADAPTER_ALREADY_REGISTERED", `Remote adapter "${adapter.id}" is already registered`);
    }
    this.entries.set(adapter.id, { adapter, state: "stopped" });
  }

  unregister(id: RemotePlatform): RemoteAdapter | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    this.entries.delete(id);
    return entry.adapter;
  }

  get(id: RemotePlatform): RemoteAdapter | null {
    return this.entries.get(id)?.adapter || null;
  }

  has(id: RemotePlatform): boolean {
    return this.entries.has(id);
  }

  list(): RemoteAdapter[] {
    return [...this.entries.values()].map((entry) => entry.adapter);
  }

  stateOf(id: RemotePlatform): RemoteAdapterState {
    const entry = this.entries.get(id);
    return entry ? entry.state : "unregistered";
  }

  errorCodeOf(id: RemotePlatform): string | undefined {
    return this.entries.get(id)?.errorCode;
  }

  private readReported(adapter: RemoteAdapter): {
    state?: RemoteAdapterState;
    detail?: string;
    lastError?: string;
    lastEventAt?: number;
  } {
    let raw: RemoteAdapterStatusDetail | string | null | undefined;
    try {
      raw = adapter.status?.();
    } catch {
      return {};
    }
    if (raw === null || raw === undefined) return {};
    if (typeof raw === "string") return { detail: raw };
    if (typeof raw !== "object") return {};
    const out: { state?: RemoteAdapterState; detail?: string; lastError?: string; lastEventAt?: number } = {};
    const state = normalizeReportedState(raw.state);
    if (state) out.state = state;
    if (typeof raw.detail === "string" && raw.detail) out.detail = raw.detail;
    if (typeof raw.lastError === "string" && raw.lastError) out.lastError = raw.lastError;
    if (typeof raw.lastEventAt === "number" && Number.isFinite(raw.lastEventAt)) out.lastEventAt = raw.lastEventAt;
    return out;
  }

  async startAdapter(adapter: RemoteAdapter, ctx: RemoteAdapterContext): Promise<void> {
    const entry = this.entries.get(adapter.id);
    if (!entry || entry.adapter !== adapter) return;
    entry.state = "starting";
    entry.error = undefined;
    entry.errorCode = undefined;
    entry.lastError = undefined;
    try {
      await adapter.start(ctx);
      const reported = this.readReported(adapter);
      entry.state = reported.state || "running";
      if (reported.lastError) entry.lastError = reported.lastError;
      if (reported.lastEventAt !== undefined) entry.lastEventAt = reported.lastEventAt;
    } catch (error) {
      entry.state = errorStateFor(error);
      entry.error = safeErrorText(error);
      entry.lastError = entry.error;
      const code = remoteErrorCode(error);
      if (code) entry.errorCode = code;
    }
  }

  async stopAdapter(adapter: RemoteAdapter): Promise<void> {
    const entry = this.entries.get(adapter.id);
    if (!entry || entry.adapter !== adapter) return;
    try {
      const pending = adapter.stop();
      // adapter.stop() stops loops/timers synchronously before awaiting cleanup;
      // reflect the terminal state immediately so config reconciliation is visible.
      entry.state = "stopped";
      delete entry.error;
      delete entry.errorCode;
      delete entry.lastError;
      delete entry.lastEventAt;
      await pending;
    } catch (error) {
      entry.state = "error";
      entry.error = safeErrorText(error);
      entry.lastError = entry.error;
      const code = remoteErrorCode(error);
      if (code) entry.errorCode = code;
    }
  }

  async startAll(
    contextFor: (adapter: RemoteAdapter) => RemoteAdapterContext,
    shouldStart?: (adapter: RemoteAdapter) => boolean,
  ): Promise<void> {
    for (const entry of this.entries.values()) {
      if (shouldStart && !shouldStart(entry.adapter)) continue;
      if (entry.state === "running" || entry.state === "connected") continue;
      await this.startAdapter(entry.adapter, contextFor(entry.adapter));
    }
  }

  async stopAll(): Promise<void> {
    for (const entry of this.entries.values()) {
      await this.stopAdapter(entry.adapter);
    }
  }

  describe(id: RemotePlatform, config: RemoteAdapterConfig, extras?: RemoteAdapterStatusExtras): RemoteAdapterStatus {
    const entry = this.entries.get(id);
    const reported = entry ? this.readReported(entry.adapter) : {};
    const caughtTerminal = Boolean(
      entry && (entry.state === "error" || entry.state === "missing_dependency" || entry.state === "unconfigured"),
    );
    const state: RemoteAdapterState = caughtTerminal ? entry!.state : reported.state || (entry ? entry.state : "unregistered");
    const baseConfig: RemoteAdapterConfig = {
      enabled: Boolean(config.enabled),
      allowedUserIds: [...config.allowedUserIds],
      allowedChatIds: [...config.allowedChatIds],
    };
    if (config.options && Object.keys(config.options).length > 0) baseConfig.options = { ...config.options };
    const status: RemoteAdapterStatus = {
      id,
      label: entry?.adapter.label || REMOTE_PLATFORM_LABELS[id],
      registered: Boolean(entry),
      enabled: Boolean(config.enabled),
      state,
      config: baseConfig,
    };
    const error = entry?.error || reported.lastError;
    if (error) status.error = error;
    if (entry?.errorCode) status.errorCode = entry.errorCode;
    const lastError = reported.lastError || entry?.lastError || entry?.error;
    if (lastError) status.lastError = lastError;
    const lastEventAt = reported.lastEventAt ?? entry?.lastEventAt;
    if (lastEventAt !== undefined) status.lastEventAt = lastEventAt;
    if (reported.detail) {
      const redacted = redactSecretString(reported.detail);
      status.detail = redacted.length > 200 ? `${redacted.slice(0, 200)}…` : redacted;
    }
    if (extras?.secrets) {
      status.secrets = { ...extras.secrets };
    }
    return status;
  }

  describeAll(
    adaptersConfig: Record<RemotePlatform, RemoteAdapterConfig>,
    extrasFor?: (id: RemotePlatform) => RemoteAdapterStatusExtras | undefined,
  ): RemoteAdapterStatus[] {
    return REMOTE_PLATFORM_IDS.map((platform) =>
      this.describe(platform, adaptersConfig[platform], extrasFor ? extrasFor(platform) : undefined),
    );
  }
}
