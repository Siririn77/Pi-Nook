/**
 * Telegram Bot API adapter for Remote Access (official Bot API only).
 *
 * - Long polling `getUpdates` with offset tracking, abortable fetch and
 *   exponential backoff (429 `retry_after` respected).
 * - Replies via `sendMessage` using safe structured result text.
 * - Bot token is read write-only from the encrypted RemoteVault through the
 *   manager adapter context; it is never returned by status, IPC or logs.
 * - Inbound messages are always routed through manager dispatch (the single
 *   auth / workspace / approval gate). Pairing uses `/pair CODE` or `pair CODE`.
 *
 * Pure Node with injectable fetch/clock for deterministic unit tests.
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

export const TELEGRAM_API_BASE = "https://api.telegram.org";
const DEFAULT_POLL_TIMEOUT_SEC = 25;
const DEFAULT_BACKOFF_BASE_MS = 1000;
const DEFAULT_BACKOFF_MAX_MS = 30_000;
const MAX_SEEN_UPDATE_IDS = 500;

export interface TelegramAdapterOptions {
  fetch?: FetchLike;
  now?: () => number;
  autoLoop?: boolean;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

export interface TelegramPollResult {
  ok: boolean;
  updates: number;
  dispatched: number;
  backoffMs: number;
  aborted?: boolean;
  errorCode?: string;
  error?: string;
}

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    date?: number;
    text?: string;
    from?: { id?: number | string; username?: string; first_name?: string; last_name?: string };
    chat?: { id?: number | string; type?: string };
  };
}

class TelegramApiError extends Error {
  readonly retryAfterMs?: number;
  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = "TelegramApiError";
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

function idString(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value === "string") return value.trim();
  return "";
}

export class TelegramAdapter implements RemoteAdapter {
  readonly id: RemotePlatform = "telegram";
  readonly label = "Telegram";

  private readonly fetchOption?: FetchLike;
  private readonly now: () => number;
  private readonly autoLoop: boolean;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;

  private ctx: RemoteAdapterContext | null = null;
  private token: string | null = null;
  private botUsername: string | null = null;
  private pollTimeoutSec = DEFAULT_POLL_TIMEOUT_SEC;
  private running = false;
  private abort: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private offset: number | undefined;
  private seenUpdateIds = new Set<string>();
  private backoffMs = 0;
  private state: RemoteAdapterRuntimeState = "stopped";
  private lastError: string | undefined;
  private lastEventAt: number | undefined;
  private detail: string | undefined;

  constructor(options: TelegramAdapterOptions = {}) {
    this.fetchOption = options.fetch;
    this.now = options.now || (() => Date.now());
    this.autoLoop = options.autoLoop !== false;
    this.backoffBaseMs = Math.max(10, options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS);
    this.backoffMaxMs = Math.max(this.backoffBaseMs, options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS);
  }

  private secrets(): string[] {
    return this.token ? [this.token] : [];
  }

  private log(message: string): void {
    adapterLog(this.ctx, message, this.secrets());
  }

  private async readApiResponse(response: any): Promise<any> {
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
      const retryAfterRaw = payload?.parameters?.retry_after;
      const retryAfterMs =
        typeof retryAfterRaw === "number" && Number.isFinite(retryAfterRaw)
          ? Math.min(60_000, Math.max(0, Math.floor(retryAfterRaw * 1000)))
          : undefined;
      const description = typeof payload?.description === "string" ? payload.description : "request failed";
      throw new TelegramApiError(`Telegram API HTTP ${status}: ${description}`, retryAfterMs);
    }
    if (!payload || typeof payload !== "object" || payload.ok !== true) {
      const description = typeof payload?.description === "string" ? payload.description : "unexpected response";
      throw new TelegramApiError(`Telegram API error: ${description}`);
    }
    return payload;
  }

  private async apiPost(method: string, body: Record<string, unknown>, signal?: AbortSignal, tokenOverride?: string): Promise<any> {
    const token = tokenOverride ?? this.token;
    if (!token) throw new RemoteError("ADAPTER_SECRET_MISSING", "Telegram bot token is not configured");
    const fetchImpl = resolveFetch(this.fetchOption);
    let response: any;
    try {
      response = await fetchImpl(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (error instanceof AdapterHttpError || error instanceof RemoteError) throw error;
      throw new TelegramApiError(`Telegram request failed: ${safeErrorText(error, [token])}`);
    }
    return this.readApiResponse(response);
  }

  async start(ctx: RemoteAdapterContext): Promise<void> {
    this.ctx = ctx;
    if (this.running) return;
    const config = adapterConfigFromContext(ctx);
    if (!config.enabled) {
      this.state = "stopped";
      this.detail = "Telegram adapter is disabled";
      this.running = false;
      this.token = null;
      delete this.lastError;
      return;
    }
    const validation = validateAdapterOptions("telegram", adapterOptionsFromContext(ctx));
    if (!validation.ok) {
      this.state = "unconfigured";
      this.lastError = validation.error || "Invalid Telegram adapter configuration";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
    }
    const options = validation.options as { botUsername?: string; pollTimeoutSec?: number };
    const token = readAdapterSecret(ctx, "bot-token");
    if (!token) {
      this.state = "unconfigured";
      this.lastError = "Telegram bot token is not configured";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_SECRET_MISSING", this.lastError);
    }
    this.token = token;
    this.botUsername = typeof options.botUsername === "string" ? options.botUsername : null;
    this.pollTimeoutSec = typeof options.pollTimeoutSec === "number" ? options.pollTimeoutSec : DEFAULT_POLL_TIMEOUT_SEC;
    this.running = true;
    this.abort = new AbortController();
    this.backoffMs = 0;
    delete this.lastError;
    // Restore confirmed offset + recently processed update ids across restarts.
    const persisted = loadAdapterState<{ offset?: number | null; seenUpdateIds?: unknown }>(ctx);
    if (persisted && typeof persisted.offset === "number" && Number.isFinite(persisted.offset) && persisted.offset >= 0) {
      this.offset = Math.trunc(persisted.offset);
    }
    if (persisted && Array.isArray(persisted.seenUpdateIds)) {
      const ids = persisted.seenUpdateIds.filter((id): id is string => typeof id === "string" && id.length > 0);
      this.seenUpdateIds = new Set(boundRecentIds(ids, MAX_SEEN_UPDATE_IDS));
    }
    this.lastEventAt = undefined;
    if (!this.autoLoop) {
      this.state = "connected";
      this.detail = this.botUsername ? `Telegram adapter ready (@${this.botUsername})` : "Telegram adapter ready";
      return;
    }
    this.state = "starting";
    this.detail = "Telegram long polling starting";
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    try {
      this.abort?.abort();
    } catch {
      // ignore
    }
    const loop = this.loopPromise;
    this.loopPromise = null;
    if (loop) {
      try {
        await loop;
      } catch {
        // loop errors are captured in status
      }
    }
    this.abort = null;
    this.token = null;
    this.botUsername = null;
    // Keep offset + seen update ids: Telegram confirms an offset only on the
    // next getUpdates, and persisted dedupe prevents replay across restarts.
    this.persistState();
    this.backoffMs = 0;
    this.state = "stopped";
    this.detail = undefined;
    delete this.lastError;
  }

  private rememberUpdateId(updateId: number): void {
    this.seenUpdateIds.add(String(updateId));
    while (this.seenUpdateIds.size > MAX_SEEN_UPDATE_IDS) {
      const first = this.seenUpdateIds.values().next().value;
      if (typeof first !== "string") break;
      this.seenUpdateIds.delete(first);
    }
  }

  private persistState(): void {
    saveAdapterState(this.ctx, {
      offset: this.offset ?? null,
      seenUpdateIds: boundRecentIds(this.seenUpdateIds, MAX_SEEN_UPDATE_IDS),
    });
  }

  status(): RemoteAdapterStatusDetail {
    const out: RemoteAdapterStatusDetail = { state: this.state };
    if (this.detail) out.detail = this.detail;
    if (this.lastError) out.lastError = this.lastError;
    if (this.lastEventAt !== undefined) out.lastEventAt = this.lastEventAt;
    return out;
  }

  private async runLoop(): Promise<void> {
    const signal = this.abort?.signal;
    while (this.running) {
      const result = await this.pollOnce();
      if (!this.running || result.aborted) break;
      if (!result.ok) {
        await abortableSleep(this.backoffMs, signal);
      }
    }
  }

  /** Perform exactly one getUpdates poll and process all returned updates. */
  async pollOnce(): Promise<TelegramPollResult> {
    const token = this.token;
    if (!token) {
      return { ok: false, updates: 0, dispatched: 0, backoffMs: 0, errorCode: "ADAPTER_SECRET_MISSING", error: "Telegram bot token is not configured" };
    }
    const body: Record<string, unknown> = {
      timeout: this.pollTimeoutSec,
      allowed_updates: ["message"],
    };
    if (this.offset !== undefined) body.offset = this.offset;
    try {
      const payload = await this.apiPost("getUpdates", body, this.abort?.signal);
      const updates: TelegramUpdate[] = Array.isArray(payload.result) ? payload.result : [];
      let dispatched = 0;
      for (const update of updates) {
        const updateId = typeof update?.update_id === "number" && Number.isFinite(update.update_id) ? Math.trunc(update.update_id) : null;
        if (updateId !== null) {
          const alreadySeen = this.seenUpdateIds.has(String(updateId));
          const belowConfirmedOffset = this.offset !== undefined && updateId < this.offset;
          if (alreadySeen || belowConfirmedOffset) {
            // Redelivered after an unconfirmed offset (app restart/quit): never re-dispatch.
            if (this.offset === undefined || updateId >= this.offset) {
              this.offset = updateId + 1;
              this.rememberUpdateId(updateId);
              this.persistState();
            }
            continue;
          }
          this.offset = updateId + 1;
          this.rememberUpdateId(updateId);
          this.persistState();
        }
        const handled = await this.handleUpdate(update);
        if (handled) dispatched += 1;
      }
      this.backoffMs = 0;
      this.state = this.running || !this.autoLoop ? "connected" : "connected";
      delete this.lastError;
      if (updates.length > 0) {
        this.lastEventAt = this.now();
        this.detail = this.botUsername ? `Telegram polling active (@${this.botUsername})` : "Telegram polling active";
      } else if (!this.detail) {
        this.detail = "Telegram polling active";
      }
      return { ok: true, updates: updates.length, dispatched, backoffMs: 0 };
    } catch (error) {
      if (isAbortError(error) && !this.running) {
        return { ok: false, updates: 0, dispatched: 0, backoffMs: 0, aborted: true };
      }
      if (!this.running && this.state === "stopped") {
        return { ok: false, updates: 0, dispatched: 0, backoffMs: 0, aborted: true };
      }
      const retryAfterMs = error instanceof TelegramApiError ? error.retryAfterMs : undefined;
      this.backoffMs =
        retryAfterMs !== undefined
          ? retryAfterMs
          : this.backoffMs > 0
            ? Math.min(this.backoffMaxMs, this.backoffMs * 2)
            : this.backoffBaseMs;
      this.state = "error";
      this.lastError = safeErrorText(error, [token]);
      this.detail = "Telegram polling error (retrying with backoff)";
      this.log(`telegram poll failed: ${this.lastError}`);
      return {
        ok: false,
        updates: 0,
        dispatched: 0,
        backoffMs: this.backoffMs,
        errorCode: remoteErrorCode(error) || "ADAPTER_ERROR",
        error: this.lastError,
      };
    }
  }

  private async handleUpdate(update: TelegramUpdate): Promise<boolean> {
    const ctx = this.ctx;
    if (!ctx) return false;
    const message = update?.message;
    if (!message || typeof message !== "object") return false;
    const text = typeof message.text === "string" ? message.text : "";
    const remoteUserId = idString(message.from?.id);
    const chatId = idString(message.chat?.id);
    if (!text.trim() || !remoteUserId || !chatId) return false;
    const normalized = normalizeChatCommand(text, this.botUsername);
    if (!normalized) return false;
    const displayName =
      (typeof message.from?.username === "string" && message.from.username.trim()) ||
      [message.from?.first_name, message.from?.last_name].filter((part) => typeof part === "string" && part.trim()).join(" ").trim() ||
      undefined;
    const deviceToken = resolveInboundDeviceToken(ctx, remoteUserId, chatId);
    let result: RemoteDispatchResult;
    try {
      result = await ctx.dispatch({
        platform: "telegram",
        remoteUserId,
        chatId,
        ...(deviceToken ? { deviceToken } : {}),
        text: normalized,
        ...(displayName ? { displayName } : {}),
      });
    } catch (error) {
      result = { ok: false, errorCode: "HOST_ERROR", message: safeErrorText(error, this.secrets()) };
    }
    this.lastEventAt = this.now();
    const reply = formatRemoteReply(result);
    try {
      await this.sendMessage(chatId, reply, typeof message.message_id === "number" ? message.message_id : undefined);
    } catch (error) {
      this.log(`telegram reply failed: ${safeErrorText(error, this.secrets())}`);
    }
    return true;
  }

  /** Send a text reply to a Telegram chat (Bot API sendMessage). */
  async sendMessage(chatId: string, text: string, replyToMessageId?: number): Promise<void> {
    const chat = String(chatId ?? "").trim();
    if (!chat) throw new RemoteError("ADAPTER_CONFIG_INVALID", "Telegram chat id is required");
    const body: Record<string, unknown> = {
      chat_id: chat,
      text: clampText(redactWithSecrets(text, this.secrets()), 4000),
      disable_web_page_preview: true,
    };
    if (typeof replyToMessageId === "number" && Number.isFinite(replyToMessageId)) {
      body.reply_to_message_id = Math.trunc(replyToMessageId);
    }
    await this.apiPost("sendMessage", body);
  }

  /** Alias for direct outbound text sends (parity with other adapters). */
  async sendText(chatId: string, text: string): Promise<void> {
    await this.sendMessage(chatId, text);
  }

  /** Explicit user-triggered connectivity test; returns safe detail only. */
  async test(ctx: RemoteAdapterContext): Promise<RemoteAdapterTestResult> {
    const config = adapterConfigFromContext(ctx);
    if (!config.enabled) {
      return { ok: false, errorCode: "ADAPTER_DISABLED", error: "Telegram adapter is disabled" };
    }
    const validation = validateAdapterOptions("telegram", adapterOptionsFromContext(ctx));
    if (!validation.ok) {
      return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: validation.error || "Invalid Telegram adapter configuration" };
    }
    const token = readAdapterSecret(ctx, "bot-token");
    if (!token) return { ok: false, errorCode: "ADAPTER_SECRET_MISSING", error: "Telegram bot token is not configured" };
    try {
      // Use the candidate token only for this request; never mutate live adapter
      // credentials while a poll loop is running.
      const payload = await this.apiPost("getMe", {}, undefined, token);
      const username = typeof payload?.result?.username === "string" ? payload.result.username : "ok";
      return { ok: true, detail: `Telegram Bot API reachable (@${redactWithSecrets(username, [token])})` };
    } catch (error) {
      const message = safeErrorText(error, [token]);
      return { ok: false, errorCode: remoteErrorCode(error) || "ADAPTER_ERROR", error: message };
    }
  }
}

export function createTelegramAdapter(options: TelegramAdapterOptions = {}): TelegramAdapter {
  return new TelegramAdapter(options);
}
