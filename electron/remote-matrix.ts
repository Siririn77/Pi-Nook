/**
 * Matrix adapter for Remote Access.
 *
 * Official matrix-js-sdk integration loaded lazily (no hard dependency; when
 * the SDK is absent the adapter reports `missing_dependency` instead of
 * failing the app). E2EE is MANDATORY for encrypted rooms: the adapter
 * initializes Rust crypto when available and REFUSES to process or send in
 * encrypted rooms when crypto is unavailable — there is no plaintext fallback.
 *
 * Config metadata: homeserverUrl, userId, roomAllowlist (no secrets).
 * Access token: write-only in the encrypted RemoteVault (`access-token`).
 * All inbound messages route through manager dispatch (single auth gate).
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
  adapterConfigFromContext,
  adapterLog,
  adapterOptionsFromContext,
  boundRecentIds,
  clampText,
  formatRemoteReply,
  loadAdapterState,
  normalizeChatCommand,
  readAdapterSecret,
  redactWithSecrets,
  resolveInboundDeviceToken,
  safeErrorText,
  saveAdapterState,
} from "./remote-adapter-util.ts";

const MAX_SEEN_EVENT_IDS = 1000;
/** Events older than adapter start minus this skew are initial-sync history, not live. */
const HISTORICAL_SKEW_MS = 30_000;

export interface MatrixAdapterOptions {
  /** Mock/injected SDK loader; defaults to lazy `import("matrix-js-sdk")`. */
  loadSdk?: () => Promise<any> | any;
  /** Direct client factory shorthand (tests or custom hosts). */
  createClient?: (options: { baseUrl: string; userId: string; accessToken: string }) => any;
  now?: () => number;
}

export interface MatrixTimelineHandleResult {
  processed: boolean;
  refused?: boolean;
  ignored?: boolean;
  duplicate?: boolean;
  historical?: boolean;
  errorCode?: string;
}

export interface MatrixRoomLike {
  roomId?: string;
  room_id?: string;
  encrypted?: boolean;
  hasEncryptionStateEvent?: () => boolean;
  currentState?: { hasEncryptionStateEvent?: () => boolean };
  getClient?: () => any;
}

export interface MatrixEventLike {
  type?: string;
  sender?: string;
  content?: Record<string, any>;
  encrypted?: boolean;
  room_id?: string;
  event_id?: string;
  ts?: number;
  getType?: () => string;
  getSender?: () => string;
  getContent?: () => Record<string, any>;
  getId?: () => string;
  getRoomId?: () => string;
  getTs?: () => number;
  isEncrypted?: () => boolean;
  isDecryptionFailure?: () => boolean;
}

function eventType(event: MatrixEventLike | null | undefined): string {
  if (!event) return "";
  try {
    if (typeof event.getType === "function") return String(event.getType() || "");
  } catch {
    // fall through
  }
  return typeof event.type === "string" ? event.type : "";
}

function eventSender(event: MatrixEventLike | null | undefined): string {
  if (!event) return "";
  try {
    if (typeof event.getSender === "function") return String(event.getSender() || "");
  } catch {
    // fall through
  }
  return typeof event.sender === "string" ? event.sender : "";
}

function eventContent(event: MatrixEventLike | null | undefined): Record<string, any> {
  if (!event) return {};
  try {
    if (typeof event.getContent === "function") {
      const content = event.getContent();
      return content && typeof content === "object" ? content : {};
    }
  } catch {
    // fall through
  }
  return event.content && typeof event.content === "object" ? event.content : {};
}

function eventId(event: MatrixEventLike | null | undefined): string {
  if (!event) return "";
  try {
    if (typeof event.getId === "function") {
      const id = String(event.getId() || "").trim();
      if (id) return id;
    }
  } catch {
    // fall through
  }
  return typeof event.event_id === "string" ? event.event_id.trim() : "";
}

function eventTimestamp(event: MatrixEventLike | null | undefined): number {
  if (!event) return NaN;
  try {
    if (typeof event.getTs === "function") {
      const ts = Number(event.getTs());
      if (Number.isFinite(ts)) return ts;
    }
  } catch {
    // fall through
  }
  const ts = Number(event.ts);
  return Number.isFinite(ts) ? ts : NaN;
}

function roomIdOf(room: MatrixRoomLike | null | undefined, event?: MatrixEventLike | null): string {
  if (room) {
    if (typeof room.roomId === "string" && room.roomId) return room.roomId;
    if (typeof room.room_id === "string" && room.room_id) return room.room_id;
  }
  if (event) {
    try {
      if (typeof event.getRoomId === "function") return String(event.getRoomId() || "");
    } catch {
      // fall through
    }
    if (typeof event.room_id === "string") return event.room_id;
  }
  return "";
}

function isEncryptedRoom(room: MatrixRoomLike | null | undefined): boolean {
  if (!room) return false;
  try {
    if (typeof room.hasEncryptionStateEvent === "function" && room.hasEncryptionStateEvent()) return true;
    if (room.currentState && typeof room.currentState.hasEncryptionStateEvent === "function" && room.currentState.hasEncryptionStateEvent()) return true;
  } catch {
    // fall through
  }
  return room.encrypted === true;
}

function isEncryptedEvent(event: MatrixEventLike | null | undefined, room: MatrixRoomLike | null | undefined): boolean {
  if (isEncryptedRoom(room)) return true;
  if (!event) return false;
  try {
    if (typeof event.isEncrypted === "function" && event.isEncrypted()) return true;
  } catch {
    // fall through
  }
  if (event.encrypted === true) return true;
  return eventType(event) === "m.room.encrypted";
}

export class MatrixAdapter implements RemoteAdapter {
  readonly id: RemotePlatform = "matrix";
  readonly label = "Matrix";

  private readonly loadSdkOption?: () => Promise<any> | any;
  private readonly createClientOption?: (options: { baseUrl: string; userId: string; accessToken: string }) => any;
  private readonly now: () => number;

  private ctx: RemoteAdapterContext | null = null;
  private client: any = null;
  private running = false;
  private token: string | null = null;
  private userId = "";
  private roomAllowlist: string[] = [];
  private cryptoAvailable = false;
  private cryptoError: string | undefined;
  private startedAtMs = 0;
  private seenEventIds = new Set<string>();
  private state: RemoteAdapterRuntimeState = "stopped";
  private detail: string | undefined;
  private lastError: string | undefined;
  private lastEventAt: number | undefined;
  private timelineHandler: ((event: MatrixEventLike, room?: MatrixRoomLike, toStartOfTimeline?: boolean) => void) | null = null;
  private syncHandler: ((state?: string) => void) | null = null;

  constructor(options: MatrixAdapterOptions = {}) {
    this.loadSdkOption = options.loadSdk;
    this.createClientOption = options.createClient;
    this.now = options.now || (() => Date.now());
  }

  private secrets(): string[] {
    return this.token ? [this.token] : [];
  }

  private log(message: string): void {
    adapterLog(this.ctx, message, this.secrets());
  }

  private async loadSdk(): Promise<any> {
    try {
      if (typeof this.createClientOption === "function") {
        return { createClient: this.createClientOption };
      }
      let mod: any;
      if (typeof this.loadSdkOption === "function") {
        mod = await this.loadSdkOption();
      } else {
        const moduleName = "matrix-js-sdk";
        mod = await import(/* @vite-ignore */ moduleName);
      }
      const sdk = mod && typeof mod.createClient === "function" ? mod : mod?.default;
      if (!sdk || typeof sdk.createClient !== "function") {
        throw new Error("matrix-js-sdk createClient export is missing");
      }
      return sdk;
    } catch (error) {
      if (error instanceof RemoteError && error.code === "MISSING_DEPENDENCY") throw error;
      throw new RemoteError(
        "MISSING_DEPENDENCY",
        `matrix-js-sdk is not available; Matrix adapter requires matrix-js-sdk with E2EE crypto support (${safeErrorText(error, this.secrets(), 120)})`,
      );
    }
  }

  private async initCryptoOn(
    client: any,
    secrets: string[],
  ): Promise<{ available: boolean; error?: string }> {
    if (!client || typeof client !== "object") return { available: false };
    let error: string | undefined;
    try {
      if (typeof client.initRustCrypto === "function") {
        await client.initRustCrypto();
      } else if (typeof client.initCrypto === "function") {
        await client.initCrypto();
      }
    } catch (caught) {
      error = safeErrorText(caught, secrets);
    }
    let cryptoObject: any = null;
    try {
      if (typeof client.getCrypto === "function") cryptoObject = client.getCrypto();
      else if (client.crypto !== undefined) cryptoObject = client.crypto;
    } catch {
      cryptoObject = null;
    }
    if (error) {
      adapterLog(this.ctx, `matrix E2EE unavailable: ${error}`, secrets);
      return { available: false, error };
    }
    return { available: Boolean(cryptoObject) };
  }

  private async initCrypto(client: any): Promise<boolean> {
    this.cryptoError = undefined;
    const result = await this.initCryptoOn(client, this.secrets());
    this.cryptoError = result.error;
    return result.available;
  }

  private attachListeners(client: any): void {
    if (typeof client?.on !== "function") return;
    this.timelineHandler = (event: MatrixEventLike, room?: MatrixRoomLike, toStartOfTimeline?: boolean) => {
      if (toStartOfTimeline) return;
      void this.handleTimelineEvent(event, room).catch((error) => {
        this.log(`matrix timeline handler failed: ${safeErrorText(error, this.secrets())}`);
      });
    };
    this.syncHandler = (syncState?: string) => {
      if (!this.running) return;
      if (syncState === "PREPARED" || syncState === "SYNCING" || syncState === "RECONNECTING") {
        if (syncState !== "RECONNECTING") {
          this.state = "connected";
          delete this.lastError;
        }
      }
    };
    client.on("Room.timeline", this.timelineHandler);
    client.on("sync", this.syncHandler);
  }

  private detachListeners(client: any): void {
    if (!client) return;
    const remove = (event: string, handler: any) => {
      if (!handler) return;
      try {
        if (typeof client.off === "function") client.off(event, handler);
        else if (typeof client.removeListener === "function") client.removeListener(event, handler);
      } catch {
        // listener cleanup is best effort
      }
    };
    remove("Room.timeline", this.timelineHandler);
    remove("sync", this.syncHandler);
    this.timelineHandler = null;
    this.syncHandler = null;
  }

  async start(ctx: RemoteAdapterContext): Promise<void> {
    this.ctx = ctx;
    if (this.running) return;
    const config = adapterConfigFromContext(ctx);
    if (!config.enabled) {
      this.state = "stopped";
      this.detail = "Matrix adapter is disabled";
      this.running = false;
      this.token = null;
      delete this.lastError;
      return;
    }
    const validation = validateAdapterOptions("matrix", adapterOptionsFromContext(ctx));
    if (!validation.ok) {
      this.state = "unconfigured";
      this.lastError = validation.error || "Invalid Matrix adapter configuration";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
    }
    const options = validation.options as { homeserverUrl?: string; userId?: string; roomAllowlist?: string[] };
    if (!options.homeserverUrl || !options.userId) {
      this.state = "unconfigured";
      this.lastError = "Matrix homeserverUrl and userId are required";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
    }
    const token = readAdapterSecret(ctx, "access-token");
    if (!token) {
      this.state = "unconfigured";
      this.lastError = "Matrix access token is not configured";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_SECRET_MISSING", this.lastError);
    }
    this.token = token;
    this.userId = options.userId;
    this.roomAllowlist = Array.isArray(options.roomAllowlist) ? [...options.roomAllowlist] : [];
    const persisted = loadAdapterState<{ seenEventIds?: unknown }>(ctx);
    if (persisted && Array.isArray(persisted.seenEventIds)) {
      const ids = persisted.seenEventIds.filter((id): id is string => typeof id === "string" && id.length > 0);
      this.seenEventIds = new Set(boundRecentIds(ids, MAX_SEEN_EVENT_IDS));
    }
    this.startedAtMs = this.now();
    const sdk = await this.loadSdk();
    let client: any;
    try {
      client = sdk.createClient({
        baseUrl: options.homeserverUrl,
        userId: options.userId,
        accessToken: token,
      });
    } catch (error) {
      this.state = "error";
      this.lastError = safeErrorText(error, [token]);
      this.detail = "Matrix client creation failed";
      throw new RemoteError("ADAPTER_ERROR", this.lastError);
    }
    if (!client || typeof client !== "object") {
      this.state = "error";
      this.lastError = "Matrix SDK did not return a client";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_ERROR", this.lastError);
    }
    this.client = client;
    this.cryptoAvailable = await this.initCrypto(client);
    this.attachListeners(client);
    try {
      if (typeof client.startClient === "function") {
        await client.startClient({ initialSyncLimit: 10, lazyLoadMembers: true });
      }
    } catch (error) {
      this.detachListeners(client);
      this.client = null;
      this.state = "error";
      this.lastError = safeErrorText(error, [token]);
      this.detail = "Matrix sync start failed";
      throw new RemoteError("ADAPTER_ERROR", this.lastError);
    }
    this.running = true;
    this.state = "connected";
    this.detail = this.cryptoAvailable
      ? "Matrix sync active (E2EE ready)"
      : "Matrix sync active (E2EE unavailable: encrypted rooms refused)";
    if (this.cryptoError) this.lastError = `E2EE unavailable: ${this.cryptoError}`;
    else delete this.lastError;
  }

  async stop(): Promise<void> {
    this.running = false;
    const client = this.client;
    this.detachListeners(client);
    this.client = null;
    if (client && typeof client.stopClient === "function") {
      try {
        await client.stopClient();
      } catch {
        // stop errors are non-fatal
      }
    }
    this.token = null;
    this.userId = "";
    this.roomAllowlist = [];
    this.cryptoAvailable = false;
    this.cryptoError = undefined;
    this.startedAtMs = 0;
    // Keep seen event ids (persisted) so reconnect/initial sync cannot replay.
    this.persistState();
    this.state = "stopped";
    this.detail = undefined;
    delete this.lastError;
  }

  private rememberEventId(id: string): void {
    if (!id) return;
    this.seenEventIds.add(id);
    while (this.seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const first = this.seenEventIds.values().next().value;
      if (typeof first !== "string") break;
      this.seenEventIds.delete(first);
    }
    this.persistState();
  }

  private persistState(): void {
    saveAdapterState(this.ctx, {
      seenEventIds: boundRecentIds(this.seenEventIds, MAX_SEEN_EVENT_IDS),
    });
  }

  status(): RemoteAdapterStatusDetail {
    const out: RemoteAdapterStatusDetail = { state: this.state };
    if (this.detail) out.detail = this.detail;
    if (this.lastError) out.lastError = this.lastError;
    if (this.lastEventAt !== undefined) out.lastEventAt = this.lastEventAt;
    return out;
  }

  /** True when Rust/legacy crypto was initialized and exposed by the client. */
  hasCrypto(): boolean {
    return this.cryptoAvailable;
  }

  /**
   * Process one Room.timeline event. Encrypted rooms are refused unless E2EE
   * crypto is available — no plaintext fallback is ever attempted.
   */
  async handleTimelineEvent(event: MatrixEventLike, room?: MatrixRoomLike): Promise<MatrixTimelineHandleResult> {
    const ctx = this.ctx;
    if (!ctx || !this.running) return { processed: false, ignored: true };
    const roomId = roomIdOf(room, event);
    const sender = eventSender(event);
    if (!roomId || !sender || sender === this.userId) return { processed: false, ignored: true };
    if (this.roomAllowlist.length > 0 && !this.roomAllowlist.includes(roomId)) {
      return { processed: false, ignored: true };
    }
    const id = eventId(event);
    if (id && this.seenEventIds.has(id)) {
      return { processed: false, ignored: true, duplicate: true };
    }
    const ts = eventTimestamp(event);
    if (Number.isFinite(ts) && this.startedAtMs > 0 && ts < this.startedAtMs - HISTORICAL_SKEW_MS) {
      // Initial-sync / reconnect historical event: record for dedupe but never dispatch.
      if (id) this.rememberEventId(id);
      return { processed: false, ignored: true, historical: true };
    }
    if (isEncryptedEvent(event, room) && !this.cryptoAvailable) {
      this.lastError = "Encrypted room refused: E2EE crypto is unavailable";
      this.detail = "Matrix sync active (E2EE unavailable: encrypted rooms refused)";
      this.log("matrix refused encrypted room event: E2EE crypto is unavailable");
      return { processed: false, refused: true, errorCode: "E2EE_REQUIRED" };
    }
    try {
      if (typeof event?.isDecryptionFailure === "function" && event.isDecryptionFailure()) {
        return { processed: false, ignored: true };
      }
    } catch {
      // ignore
    }
    if (eventType(event) !== "m.room.message") return { processed: false, ignored: true };
    const content = eventContent(event);
    const text = typeof content.body === "string" ? content.body : "";
    if (!text.trim() || (content.msgtype !== "m.text" && content.msgtype !== "m.notice")) {
      return { processed: false, ignored: true };
    }
    const normalized = normalizeChatCommand(text);
    if (!normalized) return { processed: false, ignored: true };
    if (id) this.rememberEventId(id);
    const deviceToken = resolveInboundDeviceToken(ctx, sender, roomId);
    let result: RemoteDispatchResult;
    try {
      result = await ctx.dispatch({
        platform: "matrix",
        remoteUserId: sender,
        chatId: roomId,
        ...(deviceToken ? { deviceToken } : {}),
        text: normalized,
        displayName: sender,
      });
    } catch (error) {
      result = { ok: false, errorCode: "HOST_ERROR", message: safeErrorText(error, this.secrets()) };
    }
    this.lastEventAt = this.now();
    const reply = formatRemoteReply(result);
    try {
      await this.sendText(roomId, reply, room);
    } catch (error) {
      this.log(`matrix reply failed: ${safeErrorText(error, this.secrets())}`);
    }
    return { processed: true };
  }

  /** Send text to a room. Encrypted rooms require E2EE crypto (fail closed). */
  async sendText(roomId: string, text: string, room?: MatrixRoomLike | null): Promise<void> {
    const id = String(roomId ?? "").trim();
    if (!id) throw new RemoteError("ADAPTER_CONFIG_INVALID", "Matrix room id is required");
    if (this.roomAllowlist.length > 0 && !this.roomAllowlist.includes(id)) {
      throw new RemoteError("UNAUTHORIZED", "Matrix room is not in the room allowlist");
    }
    let roomObj: MatrixRoomLike | null | undefined = room;
    if (!roomObj && this.client && typeof this.client.getRoom === "function") {
      try {
        roomObj = this.client.getRoom(id);
      } catch {
        roomObj = null;
      }
    }
    if (!this.cryptoAvailable && !roomObj) {
      this.lastError = "Encrypted room refused: E2EE crypto is unavailable";
      throw new RemoteError("E2EE_REQUIRED", "Room encryption state cannot be verified without E2EE crypto");
    }
    if (isEncryptedRoom(roomObj) && !this.cryptoAvailable) {
      this.lastError = "Encrypted room refused: E2EE crypto is unavailable";
      throw new RemoteError("E2EE_REQUIRED", "Encrypted room refused: E2EE crypto is unavailable");
    }
    const client = this.client;
    if (!client || typeof client.sendMessage !== "function") {
      throw new RemoteError("ADAPTER_UNCONFIGURED", "Matrix client is not started");
    }
    const body = clampText(redactWithSecrets(text, this.secrets()), 4000);
    await client.sendMessage(id, { msgtype: "m.text", body });
  }

  async test(ctx: RemoteAdapterContext): Promise<RemoteAdapterTestResult> {
    const config = adapterConfigFromContext(ctx);
    if (!config.enabled) return { ok: false, errorCode: "ADAPTER_DISABLED", error: "Matrix adapter is disabled" };
    const validation = validateAdapterOptions("matrix", adapterOptionsFromContext(ctx));
    if (!validation.ok) return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: validation.error || "Invalid Matrix configuration" };
    const options = validation.options as { homeserverUrl?: string; userId?: string; roomAllowlist?: string[] };
    if (!options.homeserverUrl || !options.userId) {
      return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: "Matrix homeserverUrl and userId are required" };
    }
    const token = readAdapterSecret(ctx, "access-token");
    if (!token) return { ok: false, errorCode: "ADAPTER_SECRET_MISSING", error: "Matrix access token is not configured" };
    let sdk: any;
    try {
      sdk = await this.loadSdk();
    } catch (error) {
      const code = remoteErrorCode(error) || "MISSING_DEPENDENCY";
      return { ok: false, errorCode: code, error: safeErrorText(error, [token]) };
    }
    let client: any = null;
    try {
      client = sdk.createClient({ baseUrl: options.homeserverUrl, userId: options.userId, accessToken: token });
      if (!client || typeof client !== "object") {
        return { ok: false, errorCode: "ADAPTER_ERROR", error: "Matrix SDK did not return a client" };
      }
      // Disposable connectivity/crypto check: never touch live adapter fields across await.
      const crypto = await this.initCryptoOn(client, [token]);
      return {
        ok: true,
        detail: crypto.available
          ? "Matrix SDK available (E2EE ready)"
          : "Matrix SDK available; E2EE unavailable: encrypted rooms will be refused",
      };
    } catch (error) {
      return { ok: false, errorCode: "ADAPTER_ERROR", error: safeErrorText(error, [token]) };
    } finally {
      if (client && typeof client.stopClient === "function") {
        try {
          await client.stopClient();
        } catch {
          // cleanup errors are non-fatal
        }
      }
    }
  }
}

export function createMatrixAdapter(options: MatrixAdapterOptions = {}): MatrixAdapter {
  return new MatrixAdapter(options);
}
