/**
 * Official WeChat / WeCom adapter for Remote Access.
 *
 * ONLY official integrations are supported:
 *   1. WeCom self-built app: corpId + agentId + corp-secret; access token
 *      fetch/cache; `message/send` outbound; callback signature + AES-CBC
 *      decrypt/encrypt XML.
 *   2. WeChat Official Account webhook: appId + app-secret; access token
 *      fetch/cache; passive encrypted/plain XML reply or customer-service
 *      `message/custom/send` outbound; SHA1 signature verification and
 *      AES-CBC XML decrypt/encrypt.
 *
 * Unofficial personal WeChat modes (hooks, iPad protocols, personal-account
 * automation) are explicitly rejected with `UNOFFICIAL_WECHAT_UNSUPPORTED`.
 *
 * Secrets (corp-secret, callback-token, encoding-aes-key, app-secret) are
 * write-only in the encrypted RemoteVault and never logged/returned.
 * Inbound messages route through manager dispatch (single auth gate).
 *
 * Pure Node with injectable fetch/clock; no real network in unit tests.
 */
import crypto from "node:crypto";
import http from "node:http";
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
  type RemoteWecomMode,
  type RemoteWecomOptions,
} from "../src/lib/remote-spec.ts";
import {
  adapterConfigFromContext,
  adapterLog,
  adapterOptionsFromContext,
  clampText,
  formatRemoteReply,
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

export const WECOM_API_BASE = "https://qyapi.weixin.qq.com";
export const OFFICIAL_ACCOUNT_API_BASE = "https://api.weixin.qq.com";
const MAX_CALLBACK_BODY_BYTES = 256 * 1024;
const DEFAULT_TOKEN_EXPIRES_SEC = 7200;
const TOKEN_REFRESH_MARGIN_MS = 60_000;
export const WECOM_CALLBACK_MAX_SKEW_MS = 5 * 60_000;
export const WECOM_MSG_DEDUPE_TTL_MS = 10 * 60_000;
const MAX_SEEN_MESSAGES = 500;

/* ------------------------------------------------------------------ */
/* Official WeChat/WeCom crypto + XML helpers                          */
/* ------------------------------------------------------------------ */

function wecomCryptoError(message: string): RemoteError {
  return new RemoteError("WECOM_CRYPTO_ERROR", message);
}

/** SHA1 over the lexicographically sorted token/timestamp/nonce[/encrypt]. */
export function computeWechatSignature(token: string, timestamp: string, nonce: string, encrypt?: string): string {
  const parts = [String(token ?? ""), String(timestamp ?? ""), String(nonce ?? "")];
  if (encrypt !== undefined) parts.push(String(encrypt));
  parts.sort();
  return crypto.createHash("sha1").update(parts.join(""), "utf8").digest("hex");
}

export function verifyWechatSignature(
  token: string,
  timestamp: string,
  nonce: string,
  signature: string,
  encrypt?: string,
): boolean {
  if (typeof signature !== "string" || !/^[a-f0-9]{40}$/i.test(signature)) return false;
  const expected = computeWechatSignature(token, timestamp, nonce, encrypt);
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(signature.toLowerCase(), "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** WeChat timestamps are epoch seconds (ms also tolerated); reject stale/future callbacks. */
export function isFreshWechatTimestamp(
  timestamp: unknown,
  nowMs: number,
  maxSkewMs: number = WECOM_CALLBACK_MAX_SKEW_MS,
): boolean {
  const raw = typeof timestamp === "string" ? timestamp.trim() : typeof timestamp === "number" ? String(timestamp) : "";
  if (!/^\d{1,14}$/.test(raw)) return false;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return false;
  const tsMs = raw.length >= 12 ? value : value * 1000;
  return Math.abs(nowMs - tsMs) <= maxSkewMs;
}

function envelopeFingerprint(value: string): string {
  return crypto.createHash("sha1").update(String(value ?? ""), "utf8").digest("hex");
}

/** EncodingAESKey is 43 base64 chars (no padding) representing a 32-byte AES key. */
export function decodeEncodingAesKey(encodingAESKey: string): Buffer {
  if (typeof encodingAESKey !== "string" || encodingAESKey.length !== 43 || !/^[A-Za-z0-9+/]{43}$/.test(encodingAESKey)) {
    throw wecomCryptoError("encodingAESKey must be 43 base64 characters");
  }
  const key = Buffer.from(`${encodingAESKey}=`, "base64");
  if (key.length !== 32) throw wecomCryptoError("Invalid encodingAESKey length");
  return key;
}

function pkcs7Pad(data: Buffer, blockSize = 32): Buffer {
  const amount = blockSize - (data.length % blockSize);
  const pad = Buffer.alloc(amount, amount);
  return Buffer.concat([data, pad]);
}

function pkcs7Unpad(data: Buffer, blockSize = 32): Buffer {
  if (!data.length || data.length % blockSize !== 0) throw wecomCryptoError("Invalid padded payload length");
  const amount = data[data.length - 1];
  if (amount < 1 || amount > blockSize || amount > data.length) throw wecomCryptoError("Invalid PKCS#7 padding");
  for (let i = data.length - amount; i < data.length; i += 1) {
    if (data[i] !== amount) throw wecomCryptoError("Invalid PKCS#7 padding");
  }
  return data.subarray(0, data.length - amount);
}

/**
 * Encrypt a plaintext message per WeChat/WeCom AES-256-CBC scheme:
 * random(16) + uint32be(len) + message + receiveId, PKCS#7 padded to 32 bytes.
 */
export function encryptWechatMessage(
  message: string,
  encodingAESKey: string,
  receiveId: string,
  random16?: Buffer,
): string {
  const key = decodeEncodingAesKey(encodingAESKey);
  const iv = key.subarray(0, 16);
  const messageBuffer = Buffer.from(String(message ?? ""), "utf8");
  const random = random16 && random16.length >= 16 ? Buffer.from(random16.subarray(0, 16)) : crypto.randomBytes(16);
  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(messageBuffer.length, 0);
  const receiveBuffer = Buffer.from(String(receiveId ?? ""), "utf8");
  const plain = Buffer.concat([random, lengthBuffer, messageBuffer, receiveBuffer]);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(pkcs7Pad(plain, 32)), cipher.final()]);
  return encrypted.toString("base64");
}

export interface DecryptedWechatMessage {
  message: string;
  receiveId: string;
  random: Buffer;
}

/** Decrypt a WeChat/WeCom AES-CBC payload and verify the receive id. */
export function decryptWechatMessage(
  encrypt: string,
  encodingAESKey: string,
  expectedReceiveId?: string,
): DecryptedWechatMessage {
  const key = decodeEncodingAesKey(encodingAESKey);
  const iv = key.subarray(0, 16);
  const rawInput = String(encrypt ?? "").trim();
  if (!rawInput || !/^[A-Za-z0-9+/]+=*$/.test(rawInput)) throw wecomCryptoError("Invalid encrypted payload");
  const raw = Buffer.from(rawInput, "base64");
  if (!raw.length || raw.length % 16 !== 0) throw wecomCryptoError("Invalid encrypted payload length");
  let plain: Buffer;
  try {
    const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
    decipher.setAutoPadding(false);
    plain = Buffer.concat([decipher.update(raw), decipher.final()]);
  } catch {
    throw wecomCryptoError("Failed to decrypt payload");
  }
  const unpadded = pkcs7Unpad(plain, 32);
  if (unpadded.length < 20) throw wecomCryptoError("Decrypted payload is too short");
  const random = Buffer.from(unpadded.subarray(0, 16));
  const messageLength = unpadded.readUInt32BE(16);
  const messageStart = 20;
  const messageEnd = messageStart + messageLength;
  if (messageEnd > unpadded.length) throw wecomCryptoError("Invalid decrypted message length");
  const message = unpadded.subarray(messageStart, messageEnd).toString("utf8");
  const receiveId = unpadded.subarray(messageEnd).toString("utf8");
  if (expectedReceiveId !== undefined && receiveId !== expectedReceiveId) {
    throw wecomCryptoError("Receive id mismatch");
  }
  return { message, receiveId, random };
}

function escapeCdata(text: string): string {
  return String(text ?? "").replace(/]]>/g, "]]]]><![CDATA[>");
}

/** Parse a flat WeChat XML document (CDATA or plain text tags) into fields. */
export function parseWechatXml(xml: string, maxLength = MAX_CALLBACK_BODY_BYTES): Record<string, string> {
  if (typeof xml !== "string" || !xml.trim() || xml.length > maxLength) throw wecomCryptoError("Invalid XML payload");
  const root = /<xml>([\s\S]*)<\/xml>/.exec(xml);
  const body = root ? root[1] : xml;
  const out: Record<string, string> = {};
  const re = /<([A-Za-z_][A-Za-z0-9_.-]*)>([\s\S]*?)<\/\1>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body))) {
    const key = match[1];
    const raw = match[2];
    if (raw.includes("<![CDATA[")) {
      const parts: string[] = [];
      const cdataRe = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
      let cdata: RegExpExecArray | null;
      while ((cdata = cdataRe.exec(raw))) parts.push(cdata[1]);
      out[key] = parts.length > 0 ? parts.join("") : raw.trim();
    } else {
      out[key] = raw.trim();
    }
  }
  if (Object.keys(out).length === 0) throw wecomCryptoError("Unrecognized XML payload");
  return out;
}

export function buildWechatXml(fields: Record<string, string>): string {
  let inner = "";
  for (const [key, value] of Object.entries(fields)) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) continue;
    inner += `<${key}><![CDATA[${escapeCdata(String(value ?? ""))}]]></${key}>`;
  }
  return `<xml>${inner}</xml>`;
}

export function buildEncryptedEnvelopeXml(input: {
  encrypt: string;
  signature: string;
  timestamp: string;
  nonce: string;
}): string {
  return `<xml><Encrypt><![CDATA[${escapeCdata(input.encrypt)}]]></Encrypt><MsgSignature><![CDATA[${escapeCdata(input.signature)}]]></MsgSignature><TimeStamp>${escapeCdata(input.timestamp)}</TimeStamp><Nonce><![CDATA[${escapeCdata(input.nonce)}]]></Nonce></xml>`;
}

export function encryptWechatReplyXml(input: {
  innerXml: string;
  encodingAESKey: string;
  receiveId: string;
  token: string;
  timestamp: string;
  nonce: string;
  random16?: Buffer;
}): { xml: string; encrypt: string; signature: string } {
  const encrypt = encryptWechatMessage(input.innerXml, input.encodingAESKey, input.receiveId, input.random16);
  const signature = computeWechatSignature(input.token, input.timestamp, input.nonce, encrypt);
  return {
    encrypt,
    signature,
    xml: buildEncryptedEnvelopeXml({
      encrypt,
      signature,
      timestamp: input.timestamp,
      nonce: input.nonce,
    }),
  };
}

/* ------------------------------------------------------------------ */
/* Adapter                                                             */
/* ------------------------------------------------------------------ */

export interface WeComAdapterOptions {
  fetch?: FetchLike;
  now?: () => number;
  tokenRefreshMarginMs?: number;
}

export interface WecomWebhookRequest {
  method: "GET" | "POST";
  query?: Record<string, string | string[] | undefined>;
  body?: string;
}

export interface WecomWebhookResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface WecomInboundFields {
  ToUserName?: string;
  FromUserName?: string;
  CreateTime?: string;
  MsgType?: string;
  Content?: string;
  MsgId?: string;
  AgentID?: string;
  Event?: string;
}

const UNOFFICIAL_WECOM_MODE_MESSAGE =
  "Unofficial personal WeChat integration is not supported; only official WeCom self-built apps and WeChat Official Account webhooks are available";

function resolveWecomMode(options: RemoteWecomOptions): RemoteWecomMode | null {
  if (options.mode === "wecom" || options.mode === "official-account") return options.mode;
  if (options.appId) return "official-account";
  if (options.corpId || options.agentId) return "wecom";
  return null;
}

function queryValue(query: WecomWebhookRequest["query"], key: string): string {
  if (!query) return "";
  const raw = query[key];
  if (Array.isArray(raw)) return typeof raw[0] === "string" ? raw[0] : "";
  return typeof raw === "string" ? raw : "";
}

function secondsNow(now: () => number): string {
  return String(Math.floor(now() / 1000));
}

function randomNonce(): string {
  return crypto.randomBytes(8).toString("hex");
}

export class WeComAdapter implements RemoteAdapter {
  readonly id: RemotePlatform = "wecom";
  readonly label = "WeCom";

  private readonly fetchOption?: FetchLike;
  private readonly now: () => number;
  private readonly tokenRefreshMarginMs: number;

  private ctx: RemoteAdapterContext | null = null;
  private running = false;
  private mode: RemoteWecomMode | null = null;
  private options: RemoteWecomOptions = {};
  private corpId = "";
  private agentId = "";
  private appId = "";
  private corpSecret: string | null = null;
  private appSecret: string | null = null;
  private callbackToken: string | null = null;
  private encodingAESKey: string | null = null;
  private accessToken: string | null = null;
  private accessTokenExpiresAt = 0;
  private state: RemoteAdapterRuntimeState = "stopped";
  private detail: string | undefined;
  private lastError: string | undefined;
  private lastEventAt: number | undefined;
  private callbackServer: http.Server | null = null;
  private seenMessages = new Map<string, number>();

  constructor(options: WeComAdapterOptions = {}) {
    this.fetchOption = options.fetch;
    this.now = options.now || (() => Date.now());
    this.tokenRefreshMarginMs = Math.max(0, options.tokenRefreshMarginMs ?? TOKEN_REFRESH_MARGIN_MS);
  }

  private secrets(): string[] {
    return [this.corpSecret, this.appSecret, this.callbackToken, this.encodingAESKey, this.accessToken].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
  }

  private log(message: string): void {
    adapterLog(this.ctx, message, this.secrets());
  }

  private callbackCryptoReady(): boolean {
    const receiveId = this.mode === "wecom" ? this.corpId : this.appId;
    return Boolean(this.callbackToken && this.encodingAESKey && receiveId);
  }

  async start(ctx: RemoteAdapterContext): Promise<void> {
    this.ctx = ctx;
    if (this.running) return;
    const config = adapterConfigFromContext(ctx);
    if (!config.enabled) {
      this.state = "stopped";
      this.detail = "WeCom adapter is disabled";
      this.running = false;
      this.resetBoundState();
      return;
    }
    const validation = validateAdapterOptions("wecom", adapterOptionsFromContext(ctx));
    if (!validation.ok) {
      if (validation.errorCode === "UNOFFICIAL_WECHAT_UNSUPPORTED") {
        this.state = "error";
        this.lastError = UNOFFICIAL_WECOM_MODE_MESSAGE;
        this.detail = this.lastError;
        throw new RemoteError("UNOFFICIAL_WECHAT_UNSUPPORTED", UNOFFICIAL_WECOM_MODE_MESSAGE);
      }
      this.state = "unconfigured";
      this.lastError = validation.error || "Invalid WeCom adapter configuration";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
    }
    const options = validation.options as RemoteWecomOptions;
    const mode = resolveWecomMode(options);
    if (!mode) {
      this.state = "unconfigured";
      this.lastError = "WeCom mode is required: use \"wecom\" or \"official-account\"";
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
    }
    if (mode === "wecom") {
      if (!options.corpId || !options.agentId) {
        this.state = "unconfigured";
        this.lastError = "WeCom self-built app requires corpId and agentId";
        this.detail = this.lastError;
        throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
      }
      const corpSecret = readAdapterSecret(ctx, "corp-secret");
      if (!corpSecret) {
        this.state = "unconfigured";
        this.lastError = "WeCom corp-secret is not configured";
        this.detail = this.lastError;
        throw new RemoteError("ADAPTER_SECRET_MISSING", this.lastError);
      }
      this.mode = "wecom";
      this.options = options;
      this.corpId = options.corpId;
      this.agentId = options.agentId;
      this.appId = "";
      this.corpSecret = corpSecret;
      this.appSecret = null;
    } else {
      if (!options.appId) {
        this.state = "unconfigured";
        this.lastError = "WeChat Official Account requires appId";
        this.detail = this.lastError;
        throw new RemoteError("ADAPTER_UNCONFIGURED", this.lastError);
      }
      const appSecret = readAdapterSecret(ctx, "app-secret");
      if (!appSecret) {
        this.state = "unconfigured";
        this.lastError = "WeChat Official Account app-secret is not configured";
        this.detail = this.lastError;
        throw new RemoteError("ADAPTER_SECRET_MISSING", this.lastError);
      }
      this.mode = "official-account";
      this.options = options;
      this.corpId = "";
      this.agentId = "";
      this.appId = options.appId;
      this.corpSecret = null;
      this.appSecret = appSecret;
    }
    this.callbackToken = readAdapterSecret(ctx, "callback-token");
    this.encodingAESKey = readAdapterSecret(ctx, "encoding-aes-key");
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
    const persisted = loadAdapterState<{ seenMessages?: unknown }>(ctx);
    if (persisted && persisted.seenMessages && typeof persisted.seenMessages === "object" && !Array.isArray(persisted.seenMessages)) {
      const now = this.now();
      for (const [key, raw] of Object.entries(persisted.seenMessages as Record<string, unknown>)) {
        const expiry = Number(raw);
        if (key && Number.isFinite(expiry) && expiry > now) this.seenMessages.set(key, Math.trunc(expiry));
      }
    }
    this.pruneSeenMessages();
    this.running = true;
    delete this.lastError;
    this.lastEventAt = undefined;
    if (options.callbackPort) {
      try {
        await this.startCallbackServer(options.callbackPort, options.callbackPath || (this.mode === "wecom" ? "/wecom/callback" : "/wechat/callback"));
      } catch (error) {
        this.running = false;
        throw error;
      }
    }
    this.state = "connected";
    const callbackNote = this.callbackCryptoReady() ? "callback ready" : "callback crypto not configured";
    const plaintextNote =
      this.mode === "official-account" && options.allowPlaintextCallbacks === true
        ? "; plaintext callbacks enabled (body not authenticated)"
        : "";
    this.detail =
      this.mode === "wecom"
        ? `WeCom self-built app ready (${callbackNote})`
        : `WeChat Official Account ready (${callbackNote}${plaintextNote})`;
  }

  private pruneSeenMessages(): void {
    const now = this.now();
    for (const [key, expiry] of this.seenMessages) {
      if (!Number.isFinite(expiry) || expiry <= now) this.seenMessages.delete(key);
    }
    while (this.seenMessages.size > MAX_SEEN_MESSAGES) {
      const first = this.seenMessages.keys().next().value;
      if (typeof first !== "string") break;
      this.seenMessages.delete(first);
    }
  }

  private persistState(): void {
    this.pruneSeenMessages();
    const seenMessages: Record<string, number> = {};
    for (const [key, expiry] of this.seenMessages) seenMessages[key] = expiry;
    saveAdapterState(this.ctx, { seenMessages });
  }

  private resetBoundState(): void {
    this.mode = null;
    this.options = {};
    this.corpId = "";
    this.agentId = "";
    this.appId = "";
    this.corpSecret = null;
    this.appSecret = null;
    this.callbackToken = null;
    this.encodingAESKey = null;
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
  }

  private async startCallbackServer(port: number, callbackPath: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleNodeRequest(req, res, callbackPath);
      });
      server.on("error", (error) => {
        this.callbackServer = null;
        reject(error);
      });
      server.listen(port, "127.0.0.1", () => {
        this.callbackServer = server;
        resolve();
      });
    }).catch((error) => {
      this.state = "error";
      this.lastError = `WeCom callback listener failed: ${safeErrorText(error, this.secrets())}`;
      this.detail = this.lastError;
      throw new RemoteError("ADAPTER_ERROR", this.lastError);
    });
  }

  private async handleNodeRequest(req: http.IncomingMessage, res: http.ServerResponse, callbackPath: string): Promise<void> {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname !== callbackPath) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }
      const method = (req.method || "GET").toUpperCase() === "POST" ? "POST" : "GET";
      let body = "";
      if (method === "POST") {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of req) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
          total += buffer.length;
          if (total > MAX_CALLBACK_BODY_BYTES) {
            res.writeHead(413, { "content-type": "text/plain; charset=utf-8" });
            res.end("payload too large");
            return;
          }
          chunks.push(buffer);
        }
        body = Buffer.concat(chunks).toString("utf8");
      }
      const query: Record<string, string> = {};
      for (const [key, value] of url.searchParams.entries()) query[key] = value;
      const result = await this.handleWebhook({ method, query, body });
      res.writeHead(result.status, result.headers);
      res.end(result.body);
    } catch (error) {
      this.log(`wecom callback request failed: ${safeErrorText(error, this.secrets())}`);
      try {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("callback error");
      } catch {
        // ignore response failure
      }
    }
  }

  private async fetchJson(url: string, init?: RequestInit): Promise<any> {
    const fetchImpl = resolveFetch(this.fetchOption);
    let response: any;
    try {
      response = await fetchImpl(url, init);
    } catch (error) {
      throw new RemoteError("ADAPTER_ERROR", `WeCom request failed: ${safeErrorText(error, this.secrets())}`);
    }
    const status = typeof response?.status === "number" ? response.status : 200;
    const httpOk = typeof response?.ok === "boolean" ? response.ok : true;
    let payload: any = null;
    if (typeof response?.json === "function") payload = await response.json().catch(() => null);
    else if (typeof response?.text === "function") payload = parseJsonSafe(await response.text().catch(() => ""));
    else payload = response;
    if (!httpOk || status >= 400) {
      const errmsg = typeof payload?.errmsg === "string" ? payload.errmsg : "request failed";
      throw new RemoteError("ADAPTER_ERROR", `WeCom API HTTP ${status}: ${safeErrorText(errmsg, this.secrets())}`);
    }
    if (!payload || typeof payload !== "object") throw new RemoteError("ADAPTER_ERROR", "WeCom API returned an invalid response");
    if (typeof payload.errcode === "number" && payload.errcode !== 0) {
      const errmsg = typeof payload.errmsg === "string" ? payload.errmsg : "API error";
      throw new RemoteError("ADAPTER_ERROR", `WeCom API error ${payload.errcode}: ${safeErrorText(errmsg, this.secrets())}`);
    }
    return payload;
  }

  /**
   * Fetch (or reuse cached) official access token. Tokens are cached in memory
   * with expiry margin; never logged or returned by status.
   */
  async getAccessToken(forceRefresh = false): Promise<string> {
    if (!this.running || !this.mode) throw new RemoteError("ADAPTER_UNCONFIGURED", "WeCom adapter is not started");
    if (this.accessToken && !forceRefresh && this.now() < this.accessTokenExpiresAt - this.tokenRefreshMarginMs) {
      return this.accessToken;
    }
    let url: string;
    if (this.mode === "wecom") {
      if (!this.corpId || !this.corpSecret) throw new RemoteError("ADAPTER_SECRET_MISSING", "WeCom corp-secret is not configured");
      url = `${WECOM_API_BASE}/cgi-bin/gettoken?corpid=${encodeURIComponent(this.corpId)}&corpsecret=${encodeURIComponent(this.corpSecret)}`;
    } else {
      if (!this.appId || !this.appSecret) throw new RemoteError("ADAPTER_SECRET_MISSING", "WeChat Official Account app-secret is not configured");
      url = `${OFFICIAL_ACCOUNT_API_BASE}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(this.appId)}&secret=${encodeURIComponent(this.appSecret)}`;
    }
    const payload = await this.fetchJson(url, { method: "GET", headers: { Accept: "application/json" } });
    const token = typeof payload.access_token === "string" ? payload.access_token : "";
    if (!token) throw new RemoteError("ADAPTER_ERROR", "WeCom API did not return an access token");
    const expiresIn =
      typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0
        ? payload.expires_in
        : DEFAULT_TOKEN_EXPIRES_SEC;
    this.accessToken = token;
    this.accessTokenExpiresAt = this.now() + expiresIn * 1000;
    return token;
  }

  clearTokenCache(): void {
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
  }

  /** Official outbound API: WeCom message/send or Official Account custom/send. */
  async sendText(recipientId: string, text: string): Promise<void> {
    if (!this.running || !this.mode) throw new RemoteError("ADAPTER_UNCONFIGURED", "WeCom adapter is not started");
    const recipient = String(recipientId ?? "").trim();
    if (!recipient) throw new RemoteError("ADAPTER_CONFIG_INVALID", "WeCom recipient id is required");
    const content = clampText(redactWithSecrets(text, this.secrets()), 2048);
    const token = await this.getAccessToken();
    if (this.mode === "wecom") {
      const url = `${WECOM_API_BASE}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`;
      await this.fetchJson(url, {
        method: "POST",
        headers: { "content-type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          touser: recipient,
          msgtype: "text",
          agentid: this.agentId,
          text: { content },
          safe: 0,
        }),
      });
      return;
    }
    const url = `${OFFICIAL_ACCOUNT_API_BASE}/cgi-bin/message/custom/send?access_token=${encodeURIComponent(token)}`;
    await this.fetchJson(url, {
      method: "POST",
      headers: { "content-type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        touser: recipient,
        msgtype: "text",
        text: { content },
      }),
    });
  }

  private async processInboundFields(fields: WecomInboundFields, envelopeKey?: string): Promise<string | null> {
    const ctx = this.ctx;
    if (!ctx || !this.running || !this.mode) return null;
    const msgType = typeof fields.MsgType === "string" ? fields.MsgType.toLowerCase() : "";
    if (msgType !== "text") return null;
    const fromUser = typeof fields.FromUserName === "string" ? fields.FromUserName.trim() : "";
    const content = typeof fields.Content === "string" ? fields.Content : "";
    if (!fromUser || !content.trim()) return null;
    const normalized = normalizeChatCommand(content);
    if (!normalized) return null;
    const msgId = typeof fields.MsgId === "string" && fields.MsgId.trim() ? fields.MsgId.trim().slice(0, 128) : "";
    const dedupeKey = msgId ? `msg:${msgId}` : envelopeKey ? `env:${envelopeKey}` : "";
    if (dedupeKey) {
      this.pruneSeenMessages();
      const now = this.now();
      const expiresAt = this.seenMessages.get(dedupeKey);
      if (expiresAt !== undefined && expiresAt > now) return null;
      this.seenMessages.set(dedupeKey, now + WECOM_MSG_DEDUPE_TTL_MS);
      this.persistState();
    }
    const chatId = fromUser;
    const deviceToken = resolveInboundDeviceToken(ctx, fromUser, chatId);
    let result: RemoteDispatchResult;
    try {
      result = await ctx.dispatch({
        platform: "wecom",
        remoteUserId: fromUser,
        chatId,
        ...(deviceToken ? { deviceToken } : {}),
        text: normalized,
        displayName: fromUser,
      });
    } catch (error) {
      result = { ok: false, errorCode: "HOST_ERROR", message: safeErrorText(error, this.secrets()) };
    }
    this.lastEventAt = this.now();
    return formatRemoteReply(result);
  }

  private buildPassiveReplyXml(toUser: string, fromUser: string, replyText: string): string {
    return buildWechatXml({
      ToUserName: toUser,
      FromUserName: fromUser,
      CreateTime: secondsNow(this.now),
      MsgType: "text",
      Content: replyText,
    });
  }

  private async handleWecomWebhook(request: WecomWebhookRequest): Promise<WecomWebhookResponse> {
    const query = request.query || {};
    const textHeaders = { "content-type": "text/plain; charset=utf-8" };
    const xmlHeaders = { "content-type": "application/xml; charset=utf-8" };
    if (!this.callbackCryptoReady() || !this.callbackToken || !this.encodingAESKey || !this.corpId) {
      return { status: 503, headers: textHeaders, body: "WeCom callback is not configured" };
    }
    if (request.method === "GET") {
      const timestamp = queryValue(query, "timestamp");
      const nonce = queryValue(query, "nonce");
      const echostr = queryValue(query, "echostr");
      const signature = queryValue(query, "msg_signature") || queryValue(query, "signature");
      if (!isFreshWechatTimestamp(timestamp, this.now())) {
        return { status: 403, headers: textHeaders, body: "stale timestamp" };
      }
      if (!echostr || !verifyWechatSignature(this.callbackToken, timestamp, nonce, signature, echostr)) {
        return { status: 403, headers: textHeaders, body: "invalid signature" };
      }
      try {
        const decrypted = decryptWechatMessage(echostr, this.encodingAESKey, this.corpId);
        return { status: 200, headers: textHeaders, body: decrypted.message };
      } catch {
        return { status: 400, headers: textHeaders, body: "invalid encrypted payload" };
      }
    }
    let outer: Record<string, string>;
    try {
      outer = parseWechatXml(request.body || "");
    } catch {
      return { status: 400, headers: textHeaders, body: "invalid xml" };
    }
    const encrypt = outer.Encrypt || outer.encrypt || "";
    if (!encrypt) return { status: 400, headers: textHeaders, body: "missing encrypted payload" };
    const timestamp = queryValue(query, "timestamp");
    const nonce = queryValue(query, "nonce");
    const signature = queryValue(query, "msg_signature") || queryValue(query, "signature");
    if (!isFreshWechatTimestamp(timestamp, this.now())) {
      return { status: 403, headers: textHeaders, body: "stale timestamp" };
    }
    if (!verifyWechatSignature(this.callbackToken, timestamp, nonce, signature, encrypt)) {
      return { status: 403, headers: textHeaders, body: "invalid signature" };
    }
    let fields: WecomInboundFields;
    try {
      const decrypted = decryptWechatMessage(encrypt, this.encodingAESKey, this.corpId);
      fields = parseWechatXml(decrypted.message) as WecomInboundFields;
    } catch {
      return { status: 400, headers: textHeaders, body: "invalid encrypted payload" };
    }
    const replyText = await this.processInboundFields(fields, envelopeFingerprint(encrypt));
    if (!replyText) return { status: 200, headers: textHeaders, body: "" };
    const toUser = String(fields.FromUserName || "");
    const fromUser = String(fields.ToUserName || this.corpId);
    const innerXml = this.buildPassiveReplyXml(toUser, fromUser, replyText);
    const replyTimestamp = secondsNow(this.now);
    const replyNonce = randomNonce();
    const encrypted = encryptWechatReplyXml({
      innerXml,
      encodingAESKey: this.encodingAESKey,
      receiveId: this.corpId,
      token: this.callbackToken,
      timestamp: replyTimestamp,
      nonce: replyNonce,
    });
    return { status: 200, headers: xmlHeaders, body: encrypted.xml };
  }

  private async handleOfficialAccountWebhook(request: WecomWebhookRequest): Promise<WecomWebhookResponse> {
    const query = request.query || {};
    const textHeaders = { "content-type": "text/plain; charset=utf-8" };
    const xmlHeaders = { "content-type": "application/xml; charset=utf-8" };
    if (!this.callbackToken) {
      return { status: 503, headers: textHeaders, body: "WeChat Official Account callback is not configured" };
    }
    if (request.method === "GET") {
      const timestamp = queryValue(query, "timestamp");
      const nonce = queryValue(query, "nonce");
      const signature = queryValue(query, "signature");
      const echostr = queryValue(query, "echostr");
      if (!isFreshWechatTimestamp(timestamp, this.now())) {
        return { status: 403, headers: textHeaders, body: "stale timestamp" };
      }
      if (!verifyWechatSignature(this.callbackToken, timestamp, nonce, signature)) {
        return { status: 403, headers: textHeaders, body: "invalid signature" };
      }
      return { status: 200, headers: textHeaders, body: echostr || "ok" };
    }
    if (!this.appId || !this.appSecret) {
      return { status: 503, headers: textHeaders, body: "WeChat Official Account is not configured" };
    }
    let outer: Record<string, string>;
    try {
      outer = parseWechatXml(request.body || "");
    } catch {
      return { status: 400, headers: textHeaders, body: "invalid xml" };
    }
    const timestamp = queryValue(query, "timestamp");
    const nonce = queryValue(query, "nonce");
    const encrypt = outer.Encrypt || outer.encrypt || "";
    let fields: WecomInboundFields;
    let encryptedMode = false;
    let envelopeKey: string;
    if (!isFreshWechatTimestamp(timestamp, this.now())) {
      return { status: 403, headers: textHeaders, body: "stale timestamp" };
    }
    if (encrypt) {
      if (!this.encodingAESKey) {
        return { status: 503, headers: textHeaders, body: "WeChat callback crypto is not configured" };
      }
      const signature = queryValue(query, "msg_signature") || queryValue(query, "signature");
      if (!verifyWechatSignature(this.callbackToken, timestamp, nonce, signature, encrypt)) {
        return { status: 403, headers: textHeaders, body: "invalid signature" };
      }
      try {
        const decrypted = decryptWechatMessage(encrypt, this.encodingAESKey, this.appId);
        fields = parseWechatXml(decrypted.message) as WecomInboundFields;
        encryptedMode = true;
        envelopeKey = envelopeFingerprint(encrypt);
      } catch {
        return { status: 400, headers: textHeaders, body: "invalid encrypted payload" };
      }
    } else {
      // Read the live adapter option so an explicit opt-in/opt-out applies without restarting.
      const liveOptions = this.ctx ? adapterOptionsFromContext(this.ctx) : this.options;
      if (liveOptions.allowPlaintextCallbacks !== true) {
        return {
          status: 403,
          headers: textHeaders,
          body: "plaintext callbacks are disabled; use encrypted official-account callbacks or explicitly opt in to allowPlaintextCallbacks",
        };
      }
      const signature = queryValue(query, "signature");
      if (!verifyWechatSignature(this.callbackToken, timestamp, nonce, signature)) {
        return { status: 403, headers: textHeaders, body: "invalid signature" };
      }
      fields = outer as WecomInboundFields;
      envelopeKey = envelopeFingerprint(request.body || "");
    }
    const replyText = await this.processInboundFields(fields, envelopeKey);
    if (!replyText) return { status: 200, headers: textHeaders, body: "" };
    const toUser = String(fields.FromUserName || "");
    const fromUser = String(fields.ToUserName || this.appId);
    const innerXml = this.buildPassiveReplyXml(toUser, fromUser, replyText);
    if (!encryptedMode) {
      return { status: 200, headers: xmlHeaders, body: innerXml };
    }
    if (!this.encodingAESKey) {
      return { status: 503, headers: textHeaders, body: "WeChat callback crypto is not configured" };
    }
    const replyTimestamp = secondsNow(this.now);
    const replyNonce = randomNonce();
    const encrypted = encryptWechatReplyXml({
      innerXml,
      encodingAESKey: this.encodingAESKey,
      receiveId: this.appId,
      token: this.callbackToken,
      timestamp: replyTimestamp,
      nonce: replyNonce,
    });
    return { status: 200, headers: xmlHeaders, body: encrypted.xml };
  }

  /** Official webhook entrypoint used by tests or an external HTTP host. */
  async handleWebhook(request: WecomWebhookRequest): Promise<WecomWebhookResponse> {
    if (!this.running || !this.mode) {
      return { status: 503, headers: { "content-type": "text/plain; charset=utf-8" }, body: "WeCom adapter is not started" };
    }
    try {
      if (this.mode === "wecom") return await this.handleWecomWebhook(request);
      return await this.handleOfficialAccountWebhook(request);
    } catch (error) {
      this.log(`wecom webhook failed: ${safeErrorText(error, this.secrets())}`);
      return { status: 500, headers: { "content-type": "text/plain; charset=utf-8" }, body: "callback error" };
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    const server = this.callbackServer;
    this.callbackServer = null;
    if (server) {
      try {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      } catch {
        // ignore close failure
      }
    }
    this.resetBoundState();
    this.persistState();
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

  /** Fetch a token for connectivity testing without touching live adapter state. */
  private async requestAccessTokenForTest(url: string, secret: string): Promise<string> {
    const payload = await this.fetchJson(url, { method: "GET", headers: { Accept: "application/json" } });
    const token = typeof payload.access_token === "string" ? payload.access_token : "";
    if (!token) throw new RemoteError("ADAPTER_ERROR", safeErrorText("WeCom API did not return an access token", [secret]));
    return token;
  }

  async test(ctx: RemoteAdapterContext): Promise<RemoteAdapterTestResult> {
    const config = adapterConfigFromContext(ctx);
    if (!config.enabled) return { ok: false, errorCode: "ADAPTER_DISABLED", error: "WeCom adapter is disabled" };
    const validation = validateAdapterOptions("wecom", adapterOptionsFromContext(ctx));
    if (!validation.ok) {
      if (validation.errorCode === "UNOFFICIAL_WECHAT_UNSUPPORTED") {
        return { ok: false, errorCode: "UNOFFICIAL_WECHAT_UNSUPPORTED", error: UNOFFICIAL_WECOM_MODE_MESSAGE };
      }
      return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: validation.error || "Invalid WeCom configuration" };
    }
    const options = validation.options as RemoteWecomOptions;
    const mode = resolveWecomMode(options);
    if (!mode) return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: "WeCom mode is required: use \"wecom\" or \"official-account\"" };
    if (mode === "wecom") {
      if (!options.corpId || !options.agentId) {
        return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: "WeCom self-built app requires corpId and agentId" };
      }
      const corpSecret = readAdapterSecret(ctx, "corp-secret");
      if (!corpSecret) return { ok: false, errorCode: "ADAPTER_SECRET_MISSING", error: "WeCom corp-secret is not configured" };
      try {
        // Test with a local request; never mutate live adapter fields while
        // callbacks/token refresh may be running.
        const url = `${WECOM_API_BASE}/cgi-bin/gettoken?corpid=${encodeURIComponent(options.corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`;
        await this.requestAccessTokenForTest(url, corpSecret);
        return { ok: true, detail: "WeCom API reachable (access token acquired)" };
      } catch (error) {
        return { ok: false, errorCode: remoteErrorCode(error) || "ADAPTER_ERROR", error: safeErrorText(error, [corpSecret]) };
      }
    }
    if (!options.appId) return { ok: false, errorCode: "ADAPTER_UNCONFIGURED", error: "WeChat Official Account requires appId" };
    const appSecret = readAdapterSecret(ctx, "app-secret");
    if (!appSecret) return { ok: false, errorCode: "ADAPTER_SECRET_MISSING", error: "WeChat Official Account app-secret is not configured" };
    try {
      const url = `${OFFICIAL_ACCOUNT_API_BASE}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(options.appId)}&secret=${encodeURIComponent(appSecret)}`;
      await this.requestAccessTokenForTest(url, appSecret);
      return { ok: true, detail: "WeChat Official Account API reachable (access token acquired)" };
    } catch (error) {
      return { ok: false, errorCode: remoteErrorCode(error) || "ADAPTER_ERROR", error: safeErrorText(error, [appSecret]) };
    }
  }
}

export function createWeComAdapter(options: WeComAdapterOptions = {}): WeComAdapter {
  return new WeComAdapter(options);
}
