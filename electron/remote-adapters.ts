/**
 * Adapter registry for Remote Access (step 12 plugs Telegram / Matrix /
 * Mattermost / WeCom adapters in here). Step 11 ships the lifecycle and
 * metadata only — no network adapters are registered by default.
 *
 * Pure Node (no Electron imports).
 */
import {
  REMOTE_PLATFORM_IDS,
  REMOTE_PLATFORM_LABELS,
  RemoteError,
  isRemotePlatform,
  redactSecretString,
  type RemoteAdapter,
  type RemoteAdapterConfig,
  type RemoteAdapterContext,
  type RemoteAdapterStatus,
  type RemotePlatform,
} from "../src/lib/remote-spec.ts";

export type RemoteAdapterState = "stopped" | "running" | "error";

interface RuntimeEntry {
  adapter: RemoteAdapter;
  state: RemoteAdapterState;
  error?: string;
}

function safeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const redacted = redactSecretString(text);
  return redacted.length > 200 ? `${redacted.slice(0, 200)}…` : redacted;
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

  stateOf(id: RemotePlatform): RemoteAdapterState | "unregistered" {
    const entry = this.entries.get(id);
    return entry ? entry.state : "unregistered";
  }

  async startAdapter(adapter: RemoteAdapter, ctx: RemoteAdapterContext): Promise<void> {
    const entry = this.entries.get(adapter.id);
    if (!entry || entry.adapter !== adapter) return;
    try {
      await adapter.start(ctx);
      entry.state = "running";
      delete entry.error;
    } catch (error) {
      entry.state = "error";
      entry.error = safeErrorText(error);
    }
  }

  async stopAdapter(adapter: RemoteAdapter): Promise<void> {
    const entry = this.entries.get(adapter.id);
    if (!entry || entry.adapter !== adapter) return;
    try {
      await adapter.stop();
      if (entry.state !== "error") entry.state = "stopped";
      delete entry.error;
    } catch (error) {
      entry.state = "error";
      entry.error = safeErrorText(error);
    }
  }

  async startAll(contextFor: (adapter: RemoteAdapter) => RemoteAdapterContext): Promise<void> {
    for (const entry of this.entries.values()) {
      if (entry.state === "running") continue;
      await this.startAdapter(entry.adapter, contextFor(entry.adapter));
    }
  }

  async stopAll(): Promise<void> {
    for (const entry of this.entries.values()) {
      await this.stopAdapter(entry.adapter);
    }
  }

  describe(id: RemotePlatform, config: RemoteAdapterConfig): RemoteAdapterStatus {
    const entry = this.entries.get(id);
    const status: RemoteAdapterStatus = {
      id,
      label: entry?.adapter.label || REMOTE_PLATFORM_LABELS[id],
      registered: Boolean(entry),
      state: entry ? entry.state : "unregistered",
      config: {
        enabled: config.enabled,
        allowedUserIds: [...config.allowedUserIds],
        allowedChatIds: [...config.allowedChatIds],
      },
    };
    if (entry?.error) status.error = entry.error;
    if (entry) {
      try {
        const detail = entry.adapter.status?.();
        const text = typeof detail === "string" ? detail : detail && typeof detail.detail === "string" ? detail.detail : "";
        if (text) {
          const redacted = redactSecretString(text);
          status.detail = redacted.length > 200 ? `${redacted.slice(0, 200)}…` : redacted;
        }
      } catch {
        // Adapter status must never break manager status.
      }
    }
    return status;
  }

  describeAll(adaptersConfig: Record<RemotePlatform, RemoteAdapterConfig>): RemoteAdapterStatus[] {
    return REMOTE_PLATFORM_IDS.map((platform) => this.describe(platform, adaptersConfig[platform]));
  }
}
