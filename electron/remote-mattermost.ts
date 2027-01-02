/**
 * Mattermost adapter for Remote Access (official REST API v4 + WebSocket).
 *
 * - Config metadata: baseUrl, teamId?, channelAllowlist (no secrets).
 * - Access token: write-only in the encrypted RemoteVault (`access-token`),
 *   sent only in Authorization / WebSocket auth frames, never logged or
 *   returned by status.
 * - REST posts for replies; WebSocket `posted` events for inbound messages.
 * - When WebSocket is unavailable/closed the adapter falls back to bounded
 *   REST polling for configured channels.
 * - Inbound messages route through manager dispatch (single auth gate).
 *
 * Pure Node with injectable fetch/WebSocket/clock for deterministic tests.
 */
import {
  RemoteError,
  remoteErrorCode,
  validateAdapterOptions,
  type RemoteAdapter,
  type RemoteAdapterContext,
  type RemoteAdapterRuntimeState,
  type RemoteAdapterStatusDetail,
  type RemoteAdapterTestResult,
  type RemoteDispatchResult,
  type RemotePlatform,
} from "../src/lib/remote-spec.ts";
import {
  AdapterHttpError,
  abortableSleep,
  adapterConfigFromContext,
  adapterLog,
  adapterOptionsFromContext,
  asRecord,
  boundRecentIds,
  clampText,
  formatRemoteReply,
  isAbortError,
  loadAdapterState,
  normalizeChatCommand,
  parseJsonSafe,
  readAdapterSecret,
  redactWithSecrets,
  resolveFetch,
  resolveInboundDeviceToken,
  safeErrorText,
  saveAdapterState,
  type FetchLike,
} from "./remote-adapter-util.ts";

const MATTERMOST_API = "/api/v4";
const DEFAULT_POLL_INTERVAL_MS = 3000;
const DEFAULT_BACKOFF_BASE_MS = 1000;
const DEFAULT_BACKOFF_MAX_MS = 30_000;
const MAX_SEEN_POSTS = 1000;

export interface MattermostAdapterOptions {
  fetch?: FetchLike;
  /** WebSocket constructor; `null` forces REST polling fallback. Defaults to globalThis.WebSocket. */
  WebSocket?: any;
  now?: () => number;
  autoLoop?: boolean;
  pollIntervalMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

export interface MattermostPostLike {
  id?: string;
  channel_id?: string;
  user_id?: string;
  message?: string;
  create_at?: number;
  props?: Record<string, any>;
  type?: string;
}

export interface MattermostPollResult {
  ok: boolean;
  channels: number;
  processed: number;
  backoffMs: number;
  aborted?: boolean;
  errorCode?: string;
  error?: string;
}

class MattermostApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "MattermostApiError";
    if (status !== undefined) this.status = status;
  }
}

export class MattermostAdapter implements RemoteAdapter {
  readonly id: RemotePlatform = "mattermost";
  readonly label = "Mattermost";

  private readonly fetchOption?: FetchLike;
  private readonly webSocketOption: any;
  private readonly now: () => number;
  private readonly autoLoop: boolean;
  private readonly pollIntervalMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;

  private ctx: RemoteAdapterContext | null = null;
  private token: string | null = null;
  private baseUrl = "";
  private teamId: string | undefined;
  private channelAllowlist: string[] = [];
  private allowedChatIds: string[] = [];
  private botUserId: string | null = null;
  private botUsername: string | null = null;
  private running = false;
  private abort: AbortController | null = null;
  private ws: any = null;
  private wsConnected = false;
  private pollingMode = false;
  private pollLoopPromise: Promise<void> | null = null;
  private seenPostIds = new Set<string>();
  private sinceByChannel = new Map<string, number>();
  private startedAtMs = 0;
  private backoffMs = 0;
  private state: RemoteAdapterRuntimeState = "stopped";
  private detail: string | undefined;
  private lastError: string | undefined;
  private lastEventAt: number | undefined;

  constructor(options: MattermostAdapterOptions = {}) {
    this.fetchOption = options.fetch;
    this.webSocketOption = options.WebSocket;
    this.now = options.now || (() => Date.now());
    this.autoLoop = options.autoLoop !== false;
    this.pollIntervalMs = Math.max(50, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.backoffBaseMs = Math.max(10, options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS);
    this.backoffMaxMs = Math.max(this.backoffBaseMs, options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS);
  }

  private secrets(): string[] {
    return this.token ? [this.token] : [];
  }

  private log(message: string): void {
    adapterLog(this.ctx, message, this.secrets());
  }

  private websocketCtor(): any {
    if (this.webSocketOption === null) return null;
    if (typeof this.webSocketOption === "function") return this.webSocketOption;
    const globalWs = (globalThis as any).WebSocket;
    return typeof globalWs === "function" ? globalWs : null;
  }

  private channelsForPolling(): string[] {
    if (this.channelAllowlist.length > 0) return [...this.channelAllowlist];
    return [...this.allowedChatIds];
  }

  private async apiRequest(method: string, apiPath: string, body?: unknown, signal?: AbortSignal, tokenOverride?: string, baseUrlOverride?: string): Promise<any> {
    const token = tokenOverride ?? this.token;
    const baseUrl = baseUrlOverride ?? this.baseUrl;
    if (!token) throw new RemoteError("ADAPTER_SECRET_MISSING", "Mattermost access token is not configured");
    if (!baseUrl) throw new RemoteError("ADAPTER_UNCONFIGURED", "Mattermost baseUrl is not configured");
    const fetchImpl = resolveFetch(this.fetchOption);
    const url = `${baseUrl}${MATTERMOST_API}${apiPath}`;
    let response: any;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      throw new MattermostApiError(`Mattermost request failed: ${safeErrorText(error, [token])}`);
    }
    const status = typeof response?.status === "number" ? response.status : 200;
    const httpOk = typeof response?.ok === "boolean" ? response.ok : true;
    let payload: any = null;
    if (typeof response?.json === "function") {
      payload = await response.json().catch(() => null);
    } else if (typeof response?.text === "function") {
      payload = parseJsonSafe(await response.text().catch(() => ""));
    } else {
      payload = response;
    }
    if (!httpOk || status >= 400) {
      const message = typeof payload?.message === "string" ? payload.message : "request failed";
      throw new MattermostApiError(`Mattermost API HTTP ${status}: ${safeErrorText(message, [token])}`, status);
    }
    return payload;
  }

  async start(ctx: RemoteAdapterContext): Promise<void> {
    this.ctx = ctx;
    if (this.running) return;
    const config = adapterConfigFromContext(ctx);
    if (!config.enabled) {
      this.state = "stopped";
      this.detail = "Mattermost adapter is disabled";
      this.running = false;
      this.token = null;
      delete this.lastError;
      return;
    }
    const validation = validateAdapterOptions("mattermost", adapterOptionsFromContext(ctx));
    if (!validation.ok) {
      this.state = "unconfigured";
      this.lastError = validation.error || "Invalid Mattermost adapter configuration";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
    }
    const options = validation.options as { baseUrl?: string; teamId?: string; channelAllowlist?: string[] };
    if (!options.baseUrl) {
      this.state = "unconfigured";
      this.lastError = "Mattermost baseUrl is required";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
    }
    const token = readAdapterSecret(ctx, "access-token");
    if (!token) {
      this.state = "unconfigured";
      this.lastError = "Mattermost access token is not configured";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_SECRET_MISSING", this.lastError);
    }
    this.token = token;
    this.baseUrl = options.baseUrl;
    this.teamId = options.teamId;
    this.channelAllowlist = Array.isArray(options.channelAllowlist) ? [...options.channelAllowlist] : [];
    this.allowedChatIds = [...config.allowedChatIds];
    this.botUserId = null;
    this.botUsername = null;
    // Restore bounded dedupe + cursors across stop/restart; never seed since=0.
    const persisted = loadAdapterState<{ seenPostIds?: unknown; sinceByChannel?: unknown }>(ctx);
    if (persisted && Array.isArray(persisted.seenPostIds)) {
      const ids = persisted.seenPostIds.filter((id): id is string => typeof id === "string" && id.length > 0);
      this.seenPostIds = new Set(boundRecentIds(ids, MAX_SEEN_POSTS));
    }
    if (persisted && persisted.sinceByChannel && typeof persisted.sinceByChannel === "object" && !Array.isArray(persisted.sinceByChannel)) {
      for (const [channelId, raw] of Object.entries(persisted.sinceByChannel as Record<string, unknown>)) {
        const value = Number(raw);
        if (channelId && Number.isFinite(value) && value >= 0) this.sinceByChannel.set(channelId, Math.trunc(value));
      }
    }
    // Seed the first poll from adapter start time (server-time approximation) rather than since=0.
    this.startedAtMs = this.now();
    this.backoffMs = 0;
    this.running = true;
    this.abort = new AbortController();
    delete this.lastError;

    // Best-effort bot identity lookup so own posts are ignored.
    try {
      const me = await this.apiRequest("GET", "/users/me");
      if (me && typeof me.id === "string") this.botUserId = me.id;
      if (me && typeof me.username === "string") this.botUsername = me.username;
    } catch (error) {
      this.log(`mattermost identity lookup failed: ${safeErrorText(error, this.secrets())}`);
    }

    const Ctor = this.websocketCtor();
    if (Ctor) {
      try {
        this.connectWebSocket(Ctor);
        this.state = "starting";
        this.detail = "Mattermost WebSocket connecting";
        return;
      } catch (error) {
        this.log(`mattermost websocket unavailable: ${safeErrorText(error, this.secrets())}`);
      }
    }
    // No WebSocket (or constructor failed) → REST polling fallback.
    this.startPollingFallback("WebSocket unavailable");
  }

  private startPollingFallback(reason: string): void {
    const channels = this.channelsForPolling();
    if (channels.length === 0) {
      const message = `${reason}; no channels configured for polling`;
      this.resetAfterFailure(message);
      throw new RemoteError("ADAPTER_ERROR", message);
    }
    this.pollingMode = true;
    this.state = "connected";
    this.detail = `Mattermost polling active (${reason})`;
    this.ensurePollLoop();
  }

  /**
   * Reset runtime state after a terminal start/fallback failure so a later
   * Start (after fixing config) is not a no-op. Persisted dedupe/cursors stay.
   */
  private resetAfterFailure(message: string): void {
    this.running = false;
    this.pollingMode = false;
    try {
      this.abort?.abort();
    } catch {
      // ignore
    }
    this.abort = null;
    const ws = this.ws;
    this.ws = null;
    this.wsConnected = false;
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (typeof ws.close === "function") ws.close();
      } catch {
        // ignore
      }
    }
    this.token = null;
    this.baseUrl = "";
    this.teamId = undefined;
    this.channelAllowlist = [];
    this.allowedChatIds = [];
    this.botUserId = null;
    this.botUsername = null;
    this.backoffMs = 0;
    this.state = "error";
    this.lastError = message;
    this.detail = "Mattermost inbound unavailable";
    this.persistState();
  }

  private ensurePollLoop(): void {
    if (!this.autoLoop || !this.running || this.pollLoopPromise) return;
    this.pollLoopPromise = this.runPollLoop();
  }

  private async runPollLoop(): Promise<void> {
    const signal = this.abort?.signal;
    while (this.running && this.pollingMode) {
      const result = await this.pollOnce();
      if (!this.running) break;
      if (!result.ok) {
        await abortableSleep(this.backoffMs, signal);
      } else {
        await abortableSleep(this.pollIntervalMs, signal);
      }
    }
  }

  private websocketUrl(): string {
    const parsed = new URL(this.baseUrl);
    const protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    const basePath = parsed.pathname.replace(/\/+$/, "");
    return `${protocol}//${parsed.host}${basePath}${MATTERMOST_API}/websocket`;
  }

  private connectWebSocket(Ctor: any): void {
    const ws = new Ctor(this.websocketUrl());
    this.ws = ws;
    this.wsConnected = false;
    ws.onopen = () => {
      if (!this.running || this.ws !== ws) return;
      this.wsConnected = true;
      this.pollingMode = false;
      this.state = "connected";
      this.detail = "Mattermost WebSocket connected";
      delete this.lastError;
      try {
        ws.send(
          JSON.stringify({
            seq: 1,
            action: "authentication_challenge",
            data: { token: this.token },
          }),
        );
      } catch (error) {
        this.log(`mattermost websocket auth failed: ${safeErrorText(error, this.secrets())}`);
      }
    };
    ws.onmessage = (event: any) => {
      if (!this.running || this.ws !== ws) return;
      const data = event && typeof event === "object" && "data" in event ? event.data : event;
      void this.handleWsMessage(data).catch((error) => {
        this.log(`mattermost event handler failed: ${safeErrorText(error, this.secrets())}`);
      });
    };
    ws.onerror = () => {
      if (!this.running || this.ws !== ws) return;
      this.lastError = "Mattermost WebSocket error";
      this.log("mattermost websocket error");
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.wsConnected = false;
      this.ws = null;
      if (!this.running) return;
      try {
        this.startPollingFallback("WebSocket closed");
      } catch (error) {
        this.log(`mattermost polling fallback failed: ${safeErrorText(error, this.secrets())}`);
      }
    };
  }

  private async handleWsMessage(raw: unknown): Promise<number> {
    let payload: any = raw;
    if (typeof raw === "string") payload = parseJsonSafe(raw);
    const record = asRecord(payload);
    if (!record || record.event !== "posted") return 0;
    const eventData = asRecord(record.data);
    if (!eventData) return 0;
    let post: any = eventData.post;
    if (typeof post === "string") post = parseJsonSafe(post);
    const postRecord = asRecord(post);
    if (!postRecord) return 0;
    return this.processPost(postRecord as MattermostPostLike);
  }

  private async processPost(post: MattermostPostLike): Promise<number> {
    const ctx = this.ctx;
    if (!ctx || !this.running) return 0;
    const postId = typeof post.id === "string" ? post.id.trim() : "";
    const channelId = typeof post.channel_id === "string" ? post.channel_id.trim() : "";
    const userId = typeof post.user_id === "string" ? post.user_id.trim() : "";
    const message = typeof post.message === "string" ? post.message : "";
    if (!channelId || !userId || !message.trim()) return 0;
    if (postId) {
      if (this.seenPostIds.has(postId)) return 0;
      this.markSeen(postId);
    }
    if (this.botUserId && userId === this.botUserId) return 0;
    const props = asRecord(post.props);
    if (props && (props.from_bot === true || props.from_bot === "true" || props.from_webhook === true || props.from_webhook === "true")) return 0;
    const channels = this.channelsForPolling();
    if (channels.length > 0 && !channels.includes(channelId)) return 0;
    const normalized = normalizeChatCommand(message, this.botUsername);
    if (!normalized) return 0;
    const deviceToken = resolveInboundDeviceToken(ctx, userId, channelId);
    let result: RemoteDispatchResult;
    try {
      result = await ctx.dispatch({
        platform: "mattermost",
        remoteUserId: userId,
        chatId: channelId,
        ...(deviceToken ? { deviceToken } : {}),
        text: normalized,
        displayName: typeof (post as any).sender_name === "string" ? (post as any).sender_name : userId,
      });
    } catch (error) {
      result = { ok: false, errorCode: "HOST_ERROR", message: safeErrorText(error, this.secrets()) };
    }
    this.lastEventAt = this.now();
    const reply = formatRemoteReply(result);
    try {
      const sent = await this.createPost(channelId, reply);
      if (sent && typeof sent.id === "string") this.markSeen(sent.id);
    } catch (error) {
      this.log(`mattermost reply failed: ${safeErrorText(error, this.secrets())}`);
    }
    return 1;
  }

  private markSeen(postId: string): void {
    if (this.seenPostIds.size >= MAX_SEEN_POSTS) {
      const first = this.seenPostIds.values().next().value;
      if (typeof first === "string") this.seenPostIds.delete(first);
    }
    this.seenPostIds.add(postId);
    this.persistState();
  }

  private persistState(): void {
    const since: Record<string, number> = {};
    for (const [channelId, value] of this.sinceByChannel) {
      if (typeof channelId === "string" && channelId && Number.isFinite(value)) since[channelId] = value;
    }
    saveAdapterState(this.ctx, {
      seenPostIds: boundRecentIds(this.seenPostIds, MAX_SEEN_POSTS),
      sinceByChannel: since,
    });
  }

  /** Perform one REST polling pass over configured channels (fallback mode). */
  async pollOnce(): Promise<MattermostPollResult> {
    if (!this.token) {
      return { ok: false, channels: 0, processed: 0, backoffMs: 0, errorCode: "ADAPTER_SECRET_MISSING", error: "Mattermost access token is not configured" };
    }
    const channels = this.channelsForPolling();
    if (channels.length === 0) {
      return { ok: false, channels: 0, processed: 0, backoffMs: 0, errorCode: "ADAPTER_UNCONFIGURED", error: "No Mattermost channels configured for polling" };
    }
    try {
      let processed = 0;
      for (const channelId of channels) {
        let since = this.sinceByChannel.get(channelId);
        if (since === undefined || !Number.isFinite(since) || since < this.startedAtMs) {
          since = this.startedAtMs > 0 ? this.startedAtMs : this.now();
          this.sinceByChannel.set(channelId, since);
          this.persistState();
        }
        const payload = await this.apiRequest(
          "GET",
          `/channels/${encodeURIComponent(channelId)}/posts?since=${encodeURIComponent(String(since))}&per_page=60`,
          undefined,
          this.abort?.signal,
        );
        const order: string[] = Array.isArray(payload?.order) ? payload.order : [];
        const postsMap = asRecord(payload?.posts) || {};
        const list: MattermostPostLike[] = [];
        if (order.length > 0) {
          for (const id of order) {
            const post = asRecord(postsMap[id]);
            if (post) list.push(post as MattermostPostLike);
          }
        } else {
          for (const value of Object.values(postsMap)) {
            const post = asRecord(value);
            if (post) list.push(post as MattermostPostLike);
          }
        }
        list.sort((a, b) => (Number(a.create_at) || 0) - (Number(b.create_at) || 0));
        for (const post of list) {
          const createdAt = Number(post.create_at);
          if (Number.isFinite(createdAt) && createdAt < since) continue;
          processed += await this.processPost(post);
          if (Number.isFinite(createdAt) && createdAt > since) {
            this.sinceByChannel.set(channelId, createdAt);
            this.persistState();
          }
        }
      }
      this.backoffMs = 0;
      if (this.pollingMode) {
        this.state = "connected";
        delete this.lastError;
      }
      return { ok: true, channels: channels.length, processed, backoffMs: 0 };
    } catch (error) {
      if (isAbortError(error) && !this.running) {
        return { ok: false, channels: channels.length, processed: 0, backoffMs: 0, aborted: true };
      }
      this.backoffMs =
        this.backoffMs > 0 ? Math.min(this.backoffMaxMs, this.backoffMs * 2) : this.backoffBaseMs;
      this.state = "error";
      this.lastError = safeErrorText(error, this.secrets());
      this.detail = "Mattermost polling error (retrying with backoff)";
      this.log(`mattermost poll failed: ${this.lastError}`);
      return {
        ok: false,
        channels: channels.length,
        processed: 0,
        backoffMs: this.backoffMs,
        errorCode: remoteErrorCode(error) || "ADAPTER_ERROR",
        error: this.lastError,
      };
    }
  }

  /** Post a text message into a Mattermost channel. */
  async createPost(channelId: string, message: string): Promise<any> {
    const channel = String(channelId ?? "").trim();
    if (!channel) throw new RemoteError("ADAPTER_CONFIG_INVALID", "Mattermost channel id is required");
    if (!this.token) throw new RemoteError("ADAPTER_SECRET_MISSING", "Mattermost access token is not configured");
    const text = clampText(redactWithSecrets(message, this.secrets()), 4000);
    return this.apiRequest("POST", "/posts", { channel_id: channel, message: text });
  }

  /** Send text directly (used by tests/direct outbound flows). */
  async sendText(channelId: string, text: string): Promise<void> {
    await this.createPost(channelId, text);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.pollingMode = false;
    try {
      this.abort?.abort();
    } catch {
      // ignore
    }
    const ws = this.ws;
    this.ws = null;
    this.wsConnected = false;
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (typeof ws.close === "function") ws.close();
      } catch {
        // close errors are non-fatal
      }
    }
    const loop = this.pollLoopPromise;
    this.pollLoopPromise = null;
    if (loop) {
      try {
        await loop;
      } catch {
        // captured in status
      }
    }
    this.abort = null;
    this.token = null;
    this.baseUrl = "";
    this.teamId = undefined;
    this.channelAllowlist = [];
    this.allowedChatIds = [];
    this.botUserId = null;
    this.botUsername = null;
    // Keep seen post ids + cursors (persisted) so restart/WS fallback cannot replay.
    this.persistState();
    this.backoffMs = 0;
    this.state = "stopped";
    this.detail = undefined;
    delete this.lastError;
  }

  status(): RemoteAdapterStatusDetail {
    const out: RemoteAdapterStatusDetail = { state: this.state };
    if (this.detail) out.detail = this.detail;
    if (this.lastError) out.lastError = this.lastError;
    if (this.lastEventAt !== undefined) out.lastEventAt = this.lastEventAt;
    return out;
  }

  async test(ctx: RemoteAdapterContext): Promise<RemoteAdapterTestResult> {
    const config = adapterConfigFromContext(ctx);
    if (!config.enabled) return { ok: false, errorCode: "ADAPTER_DISABLED", error: "Mattermost adapter is disabled" };
    const validation = validateAdapterOptions("mattermost", adapterOptionsFromContext(ctx));
    if (!validation.ok) return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: validation.error || "Invalid Mattermost configuration" };
    const options = validation.options as { baseUrl?: string };
    if (!options.baseUrl) return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: "Mattermost baseUrl is required" };
    const token = readAdapterSecret(ctx, "access-token");
    if (!token) return { ok: false, errorCode: "ADAPTER_SECRET_MISSING", error: "Mattermost access token is not configured" };
    try {
      // Test with per-request overrides; never mutate live adapter fields while
      // WebSocket/poll loops are running against the configured workspace.
      const me = await this.apiRequest("GET", "/users/me", undefined, undefined, token, options.baseUrl);
      const username = typeof me?.username === "string" ? me.username : "ok";
      return { ok: true, detail: `Mattermost API reachable (@${redactWithSecrets(username, [token])})` };
    } catch (error) {
      return { ok: false, errorCode: remoteErrorCode(error) || "ADAPTER_ERROR", error: safeErrorText(error, [token]) };
    }
  }
}

export function createMattermostAdapter(options: MattermostAdapterOptions = {}): MattermostAdapter {
  return new MattermostAdapter(options);
}
