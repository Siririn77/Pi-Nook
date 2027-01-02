/**
 * Local loopback API for the Pi Nook `nook` CLI and optional MCP stdio bridge.
 *
 * Security model:
 * - Binds 127.0.0.1 only (ephemeral port by default), never exposes the token
 *   to the renderer or logs.
 * - Every `/v1/*` call requires `Authorization: Bearer <token>` compared in
 *   constant time. The token is 32 random bytes (base64url), rotated on every
 *   launch, and written only to `<configRoot>/local-api.json` (dir 0700, file
 *   0600, atomic).
 * - No CORS headers, any `Origin` header is rejected, and the `Host` header
 *   must match `127.0.0.1:<port>`/`localhost:<port>` to prevent DNS rebinding.
 * - Method/path allowlist, 1 MB JSON body cap with timeout, fixed-window rate
 *   limit (120 req/min per authenticated token after auth; unauthenticated /
 *   invalid requests use a separate higher failure bucket so 401 storms cannot
 *   starve authorized CLI/MCP), 429 + Retry-After, structured JSON errors
 *   without stack traces or secrets.
 * - Control surface only: maps to injected services (inbox, focus, routines,
 *   router, safe session summaries). No raw RPC/shell/exec/FS endpoints, no
 *   prompt-body persistence or logging, no renderer access.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { readJsonStore, writeTextAtomic } from "./safe-json-store.ts";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const LOCAL_API_SCHEMA_VERSION = 1;
export const LOCAL_API_INFO_FILENAME = "local-api.json";
export const LOCAL_API_BIND_HOST = "127.0.0.1";
export const LOCAL_API_MAX_BODY_BYTES = 1024 * 1024;
export const LOCAL_API_BODY_TIMEOUT_MS = 10_000;
export const LOCAL_API_RATE_LIMIT_MAX = 120;
export const LOCAL_API_RATE_LIMIT_WINDOW_MS = 60_000;
export const LOCAL_API_ROUTINE_IDEMPOTENCY_TTL_MS = 60_000;
export const LOCAL_API_ROUTINE_IN_FLIGHT_MAX = 64;

export interface LocalApiInfo {
  version: 1;
  url: string;
  port: number;
  token: string;
  pid: number;
  startedAt: string;
}

export interface LocalApiSessionSummary {
  id: string;
  title: string;
  workspace: string;
  busy: boolean;
  updatedAt: string;
}

export interface LocalApiInboxFilter {
  kind?: string;
  archived?: boolean | "all";
  done?: boolean | "all";
  limit?: number;
  query?: string;
}

export interface LocalApiInboxAdd {
  text: string;
  title?: unknown;
  kind?: unknown;
  tags?: unknown;
  source: "cli" | "api";
}

export interface LocalApiServices {
  inbox: {
    list(filter: LocalApiInboxFilter): unknown;
    add(input: LocalApiInboxAdd): unknown;
    setDone(id: string, done: boolean): unknown;
    setArchived(id: string, archived: boolean): unknown;
    remove(id: string): unknown;
  };
  focus: {
    snapshot(): unknown;
    start(input: Record<string, unknown>): unknown;
    pause(): unknown;
    resume(): unknown;
    finish(input: Record<string, unknown>): unknown;
    stop(): unknown;
  };
  routines: {
    list(): unknown;
    run(id: string): Promise<unknown> | unknown;
  };
  router: {
    preview(input: Record<string, unknown>): unknown;
    usage(input: { sessionId?: string }): unknown;
  };
  sessions: {
    list(): LocalApiSessionSummary[];
  };
}

export interface LocalApiServerOptions {
  services: LocalApiServices;
  version: string;
  configRoot?: string | (() => string);
  now?: () => number;
  pid?: number;
  /** Preferred port; 0 (default) asks the OS for an ephemeral port. Falls back to 0 when busy. */
  port?: number;
  log?: (message: string) => void;
  rateLimit?: { max?: number; windowMs?: number };
  maxBodyBytes?: number;
  bodyTimeoutMs?: number;
}

export interface LocalApiServerStatus {
  state: "stopped" | "starting" | "running" | "error";
  running: boolean;
  url: string | null;
  port: number | null;
  error?: string;
}

type JsonRecord = Record<string, any>;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,512}$/;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,39}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

const STATUS_BY_CODE: Record<string, number> = {
  EINVAL: 400,
  EINVALID_JSON: 400,
  ESECRET: 400,
  UNAUTHORIZED: 401,
  ENOENT: 404,
  EBUSY: 409,
  EFULL: 409,
  ECONFIRM: 409,
  EDISABLED: 409,
  ETOOLARGE: 413,
  ETIMEDOUT: 408,
  EIO: 500,
};

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/gi,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|authorization)\b(\s*[:=]\s*)([^\s"']+)/gi,
];

function isPlainObject(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord {
  return isPlainObject(value) ? value : {};
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function cleanString(value: unknown, max = 300): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

/** Stable Pi Nook config root: PI_NOOK_CONFIG_DIR > $XDG_CONFIG_HOME/pi-nook > ~/.config/pi-nook. */
export function resolveStableConfigRoot(env: NodeJS.ProcessEnv = process.env, home?: string): string {
  const explicit = typeof env.PI_NOOK_CONFIG_DIR === "string" ? env.PI_NOOK_CONFIG_DIR.trim() : "";
  if (explicit) return path.resolve(explicit);
  const xdg = typeof env.XDG_CONFIG_HOME === "string" ? env.XDG_CONFIG_HOME.trim() : "";
  if (xdg) return path.resolve(xdg, "pi-nook");
  return path.resolve(home || os.homedir(), ".config", "pi-nook");
}

function normalizeRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim() || configRoot.includes("\0")) {
    throw new Error("Local API config root is unavailable");
  }
  return path.resolve(configRoot.trim());
}

export function localApiInfoPath(configRoot: string): string {
  return path.join(normalizeRoot(configRoot), LOCAL_API_INFO_FILENAME);
}

function normalizeInfo(value: unknown): LocalApiInfo | null {
  if (!isPlainObject(value)) return null;
  if (value.version !== LOCAL_API_SCHEMA_VERSION) return null;
  const port = value.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof value.url !== "string" || value.url !== `http://${LOCAL_API_BIND_HOST}:${port}`) return null;
  if (typeof value.token !== "string" || !TOKEN_PATTERN.test(value.token)) return null;
  if (typeof value.pid !== "number" || !Number.isInteger(value.pid) || value.pid <= 0) return null;
  if (typeof value.startedAt !== "string" || !value.startedAt.trim()) return null;
  return {
    version: 1,
    url: value.url,
    port,
    token: value.token,
    pid: value.pid,
    startedAt: value.startedAt,
  };
}

const LOCAL_API_INFO_MAX_BYTES = 16 * 1024;

/** Read connection info; rejects symlinks/oversized/corrupt files. */
export function readLocalApiInfo(configRoot: string): LocalApiInfo | null {
  try {
    const file = localApiInfoPath(configRoot);
    const result = readJsonStore(file, { maxBytes: LOCAL_API_INFO_MAX_BYTES, rejectSymlink: true });
    if (result.status !== "ok") return null;
    return normalizeInfo(result.raw);
  } catch {
    return null;
  }
}

/** Constant-time token comparison (length-independent via SHA-256 digests). */
export function timingSafeTokenEqual(provided: unknown, expected: unknown): boolean {
  if (typeof provided !== "string" || typeof expected !== "string" || !provided || !expected) return false;
  const left = crypto.createHash("sha256").update(provided, "utf8").digest();
  const right = crypto.createHash("sha256").update(expected, "utf8").digest();
  try {
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

function redactPatterns(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (...args) => {
      const match = String(args[0] ?? "");
      const groups = args.slice(1, -2);
      if (groups.length >= 2 && typeof groups[1] === "string" && groups[1]) {
        return `${match.slice(0, match.length - groups[1].length)}[redacted]`;
      }
      return "[redacted]";
    });
  }
  return out;
}

/** Sanitize error text: no stack frames, no token, no credential patterns, bounded length. */
function sanitizeErrorMessage(value: unknown, token?: string): string {
  let text = "";
  if (value instanceof Error) text = value.message || value.name || "";
  else if (typeof value === "string") text = value;
  else if (value != null) text = String(value);
  text = text
    .split("\n")
    .filter((line) => !/^\s+at\s/.test(line))
    .join(" ")
    .trim();
  if (token && token.length >= 8) text = text.split(token).join("[redacted]");
  text = redactPatterns(text);
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > 300) text = text.slice(0, 299).trimEnd() + "…";
  return text || "Request failed";
}

function normalizeErrorCode(value: unknown, fallback = "EAPI"): string {
  return typeof value === "string" && ERROR_CODE_PATTERN.test(value) ? value : fallback;
}

function writePrivateJsonAtomic(file: string, payload: unknown): void {
  // Preserve corrupt/oversized token files before replacing them; refuse symlinks.
  readJsonStore(file, { maxBytes: LOCAL_API_INFO_MAX_BYTES, rejectSymlink: true });
  // Never chmod an existing parent/config root we do not own (e.g. dirname(custom PI_NOOK_AGENT_DIR)).
  // Newly created directories still get 0700 from mkdirSync({ recursive, mode: 0700 }).
  writeTextAtomic(file, JSON.stringify(payload, null, 2) + "\n", {
    mode: 0o600,
    dirMode: 0o700,
    chmodDir: false,
    rejectSymlink: true,
  });
}

function allowedKeysCheck(input: JsonRecord, allowed: string[]): string | null {
  const set = new Set(allowed);
  for (const key of Object.keys(input)) {
    if (!set.has(key)) return `Unknown field: ${key}`;
  }
  return null;
}

function sanitizeTrigger(value: unknown): unknown {
  if (!isPlainObject(value)) return value ?? null;
  if (value.type === "interval") return { type: "interval", intervalMinutes: value.intervalMinutes };
  if (value.type === "daily") return { type: "daily", time: value.time };
  if (value.type === "weekly") return { type: "weekly", days: Array.isArray(value.days) ? value.days.slice(0, 7) : [], time: value.time };
  return { type: cleanString(value.type, 20) };
}

function sanitizeRoutineAction(value: unknown): unknown {
  if (!isPlainObject(value)) return null;
  if (value.type === "prompt_session") {
    const out: JsonRecord = { type: "prompt_session" };
    if (typeof value.sessionPath === "string") out.sessionPath = value.sessionPath.slice(0, 1024);
    return out;
  }
  if (value.type === "inbox_note") {
    return { type: "inbox_note", ...(typeof value.kind === "string" ? { kind: value.kind } : {}) };
  }
  if (value.type === "notify") return { type: "notify" };
  return { type: cleanString(value.type, 20) };
}

/** Strip routine action content (prompt/body/text) before exposing routines over the API. */
function sanitizeRoutine(value: unknown): JsonRecord | null {
  if (!isPlainObject(value) || typeof value.id !== "string") return null;
  const out: JsonRecord = {
    id: value.id,
    name: cleanString(value.name, 80),
    enabled: value.enabled === true,
    trigger: sanitizeTrigger(value.trigger),
    action: sanitizeRoutineAction(value.action),
  };
  if (typeof value.description === "string") out.description = value.description.slice(0, 240);
  if (typeof value.workspace === "string") out.workspace = value.workspace.slice(0, 1024);
  if (typeof value.createdAt === "string") out.createdAt = value.createdAt;
  if (typeof value.updatedAt === "string") out.updatedAt = value.updatedAt;
  if (typeof value.lastRunAt === "string") out.lastRunAt = value.lastRunAt;
  if (typeof value.lastRunStatus === "string") out.lastRunStatus = value.lastRunStatus;
  if (typeof value.lastError === "string") out.lastError = value.lastError.slice(0, 240);
  if (typeof value.nextRunAt === "string") out.nextRunAt = value.nextRunAt;
  return out;
}

function sanitizeHistoryEntry(value: unknown): JsonRecord | null {
  if (!isPlainObject(value)) return null;
  const meta = asRecord(value.meta);
  return {
    id: cleanString(value.id, 80),
    routineId: cleanString(value.routineId, 80),
    routineName: cleanString(value.routineName, 120),
    startedAt: cleanString(value.startedAt, 60),
    finishedAt: cleanString(value.finishedAt, 60),
    status: cleanString(value.status, 20),
    ...(typeof value.errorCode === "string" ? { errorCode: normalizeErrorCode(value.errorCode, "ERUNNER") } : {}),
    meta: {
      ...(typeof meta.actionType === "string" ? { actionType: meta.actionType } : {}),
      ...(typeof meta.sessionPath === "string" ? { sessionPath: meta.sessionPath.slice(0, 1024) } : {}),
      ...(typeof meta.workspace === "string" ? { workspace: meta.workspace.slice(0, 1024) } : {}),
      ...(typeof meta.chars === "number" ? { chars: meta.chars } : {}),
    },
  };
}

const ROUTER_PRESERVE_FIELDS = new Set([
  "decision",
  "reasonCode",
  "task",
  "status",
  "action",
  "period",
  "guardStatus",
  "source",
  "provider",
  "modelId",
  "thinking",
  "matchedRuleId",
  "type",
]);

/**
 * Field-aware router preview sanitizer: enums/status/decision/task/guard fields
 * are never substring-corrupted by short prompts; free-text values only redact
 * long prompt echoes (>= 8 chars) and prompt-named keys are dropped entirely.
 */
function sanitizeRouterPreviewValue(value: unknown, prompt: string, key = "", depth = 0): unknown {
  if (depth > 8) return null;
  if (typeof value === "string") {
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 2000);
    if (!ROUTER_PRESERVE_FIELDS.has(key) && prompt.length >= 8 && cleaned.includes(prompt)) {
      return cleaned.split(prompt).join("[redacted]");
    }
    return cleaned;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 200).map((item) => sanitizeRouterPreviewValue(item, prompt, "", depth + 1));
  }
  if (isPlainObject(value)) {
    const out: JsonRecord = {};
    for (const [itemKey, item] of Object.entries(value)) {
      if (/^prompt(body|text)?$/i.test(itemKey)) continue;
      out[itemKey] = sanitizeRouterPreviewValue(item, prompt, itemKey, depth + 1);
    }
    return out;
  }
  return null;
}

export class LocalApiServer {
  private readonly services: LocalApiServices;
  private readonly version: string;
  private readonly getConfigRoot: () => string;
  private readonly now: () => number;
  private readonly pid: number;
  private readonly preferredPort: number;
  private readonly log?: (message: string) => void;
  private readonly rateMax: number;
  private readonly rateWindowMs: number;
  private readonly maxBodyBytes: number;
  private readonly bodyTimeoutMs: number;

  private server: http.Server | null = null;
  private sockets = new Set<any>();
  private info: LocalApiInfo | null = null;
  private infoFile: string | null = null;
  private tokenValue = "";
  private port = 0;
  private url = "";
  private startedAtMs = 0;
  private state: LocalApiServerStatus["state"] = "stopped";
  private lastError: string | undefined;
  private rateBuckets = new Map<string, { windowStart: number; count: number }>();
  private routineInFlight = new Map<string, Promise<JsonRecord>>();
  private routineCompleted = new Map<string, { expiresAt: number; payload: JsonRecord }>();

  constructor(options: LocalApiServerOptions) {
    if (!options || !options.services) throw new Error("Local API services are required");
    this.services = options.services;
    this.version = typeof options.version === "string" && options.version.trim() ? options.version.trim() : "0.0.0";
    const rootOption = options.configRoot;
    this.getConfigRoot =
      typeof rootOption === "function"
        ? () => normalizeRoot(rootOption())
        : rootOption === undefined
          ? () => resolveStableConfigRoot()
          : () => normalizeRoot(rootOption);
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.pid = typeof options.pid === "number" && Number.isInteger(options.pid) && options.pid > 0 ? options.pid : process.pid;
    const preferred = Number(options.port);
    this.preferredPort = Number.isInteger(preferred) && preferred > 0 && preferred < 65536 ? preferred : 0;
    this.log = options.log;
    const rateMax = Number(options.rateLimit?.max);
    this.rateMax = Number.isFinite(rateMax) && rateMax >= 1 ? Math.floor(rateMax) : LOCAL_API_RATE_LIMIT_MAX;
    const windowMs = Number(options.rateLimit?.windowMs);
    this.rateWindowMs =
      Number.isFinite(windowMs) && windowMs >= 10 ? Math.floor(windowMs) : LOCAL_API_RATE_LIMIT_WINDOW_MS;
    const maxBody = Number(options.maxBodyBytes);
    this.maxBodyBytes = Number.isFinite(maxBody) && maxBody >= 1 ? Math.floor(maxBody) : LOCAL_API_MAX_BODY_BYTES;
    const bodyTimeout = Number(options.bodyTimeoutMs);
    this.bodyTimeoutMs = Number.isFinite(bodyTimeout) && bodyTimeout >= 1 ? Math.floor(bodyTimeout) : LOCAL_API_BODY_TIMEOUT_MS;
  }

  get status(): LocalApiServerStatus {
    const status: LocalApiServerStatus = {
      state: this.state,
      running: this.state === "running" && Boolean(this.server),
      url: this.state === "running" && this.url ? this.url : null,
      port: this.state === "running" && this.port ? this.port : null,
    };
    if (this.lastError && this.state === "error") status.error = this.lastError;
    return status;
  }

  get token(): string {
    return this.tokenValue;
  }

  get portNumber(): number {
    return this.port;
  }

  get baseUrl(): string {
    return this.url;
  }

  get connectionInfo(): LocalApiInfo | null {
    return this.info ? { ...this.info } : null;
  }

  private logSafe(message: string): void {
    try {
      this.log?.(sanitizeErrorMessage(message, this.tokenValue));
    } catch {
      // logging must never break the API
    }
  }

  private failStart(message: string): never {
    const safe = sanitizeErrorMessage(message, this.tokenValue);
    this.state = "error";
    this.lastError = safe;
    this.logSafe(`failed to start: ${safe}`);
    throw new Error(`Local API failed to start: ${safe}`);
  }

  async start(): Promise<LocalApiInfo> {
    if (this.server && this.info) return { ...this.info };
    this.state = "starting";
    this.lastError = undefined;
    let configRoot: string;
    try {
      configRoot = this.getConfigRoot();
    } catch (error) {
      this.failStart(error instanceof Error ? error.message : "config root is unavailable");
    }
    const now = this.now();
    this.startedAtMs = now;
    this.tokenValue = crypto.randomBytes(32).toString("base64url");
    this.rateBuckets.clear();
    this.routineInFlight.clear();
    this.routineCompleted.clear();
    this.sockets.clear();

    let bound: { server: http.Server; port: number };
    try {
      bound = await this.listenOnce(this.preferredPort).catch(async (error) => {
        if (this.preferredPort !== 0) return this.listenOnce(0);
        throw error;
      });
    } catch (error) {
      this.closeServerSync();
      this.failStart(error instanceof Error ? error.message : "listen failed");
    }

    void bound;
    const info: LocalApiInfo = {
      version: LOCAL_API_SCHEMA_VERSION,
      url: this.url,
      port: this.port,
      token: this.tokenValue,
      pid: this.pid,
      startedAt: new Date(now).toISOString(),
    };
    try {
      writePrivateJsonAtomic(localApiInfoPath(configRoot), info);
      this.infoFile = localApiInfoPath(configRoot);
    } catch (error) {
      this.closeServerSync();
      this.failStart(error instanceof Error ? error.message : "failed to write connection info");
    }
    this.info = info;
    this.state = "running";
    this.logSafe(`listening on ${LOCAL_API_BIND_HOST}:${this.port}`);
    return { ...info };
  }

  private listenOnce(port: number): Promise<{ server: http.Server; port: number }> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handleRequest(req, res).catch(() => {
          this.sendError(res, 500, "EINTERNAL", "Internal error");
        });
      });
      server.headersTimeout = Math.max(this.bodyTimeoutMs + 2000, 5000);
      server.requestTimeout = Math.max(this.bodyTimeoutMs + 5000, 15_000);
      server.keepAliveTimeout = 1000;
      server.on("clientError", (_error, socket) => {
        try {
          if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        } catch {
          // ignore
        }
        try {
          socket.destroy();
        } catch {
          // ignore
        }
      });
      const onError = (error: Error) => {
        try {
          server.close();
        } catch {
          // ignore
        }
        reject(error);
      };
      server.once("error", onError);
      server.listen({ host: LOCAL_API_BIND_HOST, port, exclusive: true }, () => {
        server.removeListener("error", onError);
        server.on("error", () => {
          // Never crash the app on a post-listen server error.
        });
        server.on("connection", (socket) => {
          this.sockets.add(socket);
          socket.on("close", () => this.sockets.delete(socket));
          socket.on("error", () => {
            // Swallow client resets.
          });
        });
        const address = server.address();
        const actualPort = address && typeof address === "object" ? address.port : 0;
        if (!actualPort) {
          try {
            server.close();
          } catch {
            // ignore
          }
          reject(new Error("Local API could not allocate a port"));
          return;
        }
        this.server = server;
        this.port = actualPort;
        this.url = `http://${LOCAL_API_BIND_HOST}:${actualPort}`;
        try {
          (server as any).unref?.();
        } catch {
          // ignore
        }
        resolve({ server, port: actualPort });
      });
    });
  }

  private closeServerSync(): void {
    const server = this.server;
    this.server = null;
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    if (server) {
      try {
        (server as any).closeAllConnections?.();
      } catch {
        // ignore
      }
      try {
        (server as any).closeIdleConnections?.();
      } catch {
        // ignore
      }
      try {
        server.close();
      } catch {
        // ignore
      }
    }
    this.port = 0;
    this.url = "";
  }

  private removeOwnInfo(info: LocalApiInfo | null): void {
    if (!info) return;
    let file: string;
    try {
      // Remove from the path written at start, even if the injected config root changed at runtime.
      file = this.infoFile || localApiInfoPath(this.getConfigRoot());
    } catch {
      return;
    }
    try {
      const result = readJsonStore(file, { maxBytes: LOCAL_API_INFO_MAX_BYTES, rejectSymlink: true, quarantine: false });
      if (result.status === "missing") return;
      if (result.status === "unsafe" || result.status === "oversized") return;
      const parsed: unknown = result.status === "ok" ? result.raw : null;
      if (isPlainObject(parsed) && typeof parsed.token === "string" && !timingSafeTokenEqual(parsed.token, info.token)) {
        return; // A newer instance owns the connection file; keep it.
      }
      fs.unlinkSync(file);
    } catch {
      // Missing or unreadable file: nothing to remove.
    }
  }

  async stop(): Promise<void> {
    const info = this.info;
    this.info = null;
    this.removeOwnInfo(info);
    this.infoFile = null;
    const server = this.server;
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    this.server = null;
    this.state = "stopped";
    this.lastError = undefined;
    this.port = 0;
    this.url = "";
    if (!server) return;
    try {
      (server as any).closeAllConnections?.();
    } catch {
      // ignore
    }
    try {
      (server as any).closeIdleConnections?.();
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        server.close(() => done());
      } catch {
        done();
        return;
      }
      const timer = setTimeout(done, 250);
      timer.unref?.();
    });
  }

  private consumeRateBucket(key: string, max: number, now: number): { ok: boolean; retryAfterSeconds: number } {
    let bucket = this.rateBuckets.get(key);
    const inWindow = bucket && Number.isFinite(now) && now >= bucket.windowStart && now - bucket.windowStart < this.rateWindowMs;
    if (!inWindow) {
      bucket = { windowStart: Number.isFinite(now) ? now : 0, count: 0 };
      this.rateBuckets.set(key, bucket);
    }
    const entry = bucket as { windowStart: number; count: number };
    if (entry.count >= max) {
      const remaining = entry.windowStart + this.rateWindowMs - now;
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(remaining / 1000)) };
    }
    entry.count += 1;
    if (this.rateBuckets.size > 64) this.pruneRateBuckets(now);
    return { ok: true, retryAfterSeconds: 1 };
  }

  private pruneRateBuckets(now: number): void {
    for (const [key, bucket] of this.rateBuckets) {
      if (!Number.isFinite(now) || now < bucket.windowStart || now - bucket.windowStart >= this.rateWindowMs) {
        this.rateBuckets.delete(key);
      }
    }
    while (this.rateBuckets.size > 512) {
      const first = this.rateBuckets.keys().next().value;
      if (typeof first !== "string") break;
      this.rateBuckets.delete(first);
    }
  }

  private authBucketKey(token: string): string {
    return `auth:${crypto.createHash("sha256").update(token, "utf8").digest("hex").slice(0, 24)}`;
  }

  private unauthenticatedRateMax(): number {
    return Math.max(this.rateMax * 5, 20);
  }

  private isAllowedHost(hostHeader: string): boolean {
    if (!hostHeader || !this.port) return false;
    const expectedPort = String(this.port);
    return hostHeader === `127.0.0.1:${expectedPort}` || hostHeader === `localhost:${expectedPort}`;
  }

  private extractBearer(header: unknown): string | null {
    if (typeof header !== "string") return null;
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    return match ? match[1] : null;
  }

  private sendJson(res: http.ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
    if (res.writableEnded || res.headersSent) return;
    let body: string;
    try {
      body = JSON.stringify(payload);
    } catch {
      body = JSON.stringify({ ok: false, error: { code: "EINTERNAL", message: "Internal error" } });
      status = 500;
    }
    try {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(body, "utf8")),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        Connection: "close",
        ...extraHeaders,
      });
      res.end(body);
    } catch {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
  }

  private sendError(
    res: http.ServerResponse,
    status: number,
    code: string,
    message: string,
    extraHeaders: Record<string, string> = {},
  ): void {
    this.sendJson(res, status, { ok: false, error: { code: normalizeErrorCode(code), message } }, extraHeaders);
  }

  private readJsonBody(
    req: http.IncomingMessage,
  ): Promise<{ ok: true; value: JsonRecord } | { ok: false; status: number; code: string; message: string }> {
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const chunks: Buffer[] = [];
      let size = 0;

      const finish = (result: { ok: true; value: JsonRecord } | { ok: false; status: number; code: string; message: string }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        req.removeListener("data", onData);
        req.removeListener("end", onEnd);
        req.removeListener("error", onError);
        req.removeListener("aborted", onAborted);
        resolve(result);
      };

      const onData = (chunk: Buffer) => {
        size += chunk.length;
        if (size > this.maxBodyBytes) {
          finish({ ok: false, status: 413, code: "ETOOLARGE", message: "Request body is too large" });
          try {
            req.resume();
          } catch {
            // ignore
          }
          return;
        }
        chunks.push(chunk);
      };
      const onEnd = () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          finish({ ok: true, value: {} });
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          finish({ ok: false, status: 400, code: "EINVALID_JSON", message: "Invalid JSON body" });
          return;
        }
        if (!isPlainObject(parsed)) {
          finish({ ok: false, status: 400, code: "EINVAL", message: "JSON body must be an object" });
          return;
        }
        finish({ ok: true, value: parsed });
      };
      const onError = () => finish({ ok: false, status: 400, code: "EINVAL", message: "Request stream error" });
      const onAborted = () => finish({ ok: false, status: 400, code: "EINVAL", message: "Request aborted" });

      const lengthHeader = req.headers["content-length"];
      if (lengthHeader !== undefined) {
        const declared = Number(Array.isArray(lengthHeader) ? lengthHeader[0] : lengthHeader);
        if (!Number.isFinite(declared) || !Number.isInteger(declared) || declared < 0) {
          finish({ ok: false, status: 400, code: "EINVAL", message: "Invalid Content-Length" });
          try {
            req.resume();
          } catch {
            // ignore
          }
          return;
        }
        if (declared > this.maxBodyBytes) {
          finish({ ok: false, status: 413, code: "ETOOLARGE", message: "Request body is too large" });
          try {
            req.resume();
          } catch {
            // ignore
          }
          return;
        }
      }

      timer = setTimeout(() => {
        finish({ ok: false, status: 408, code: "ETIMEDOUT", message: "Request body timed out" });
      }, this.bodyTimeoutMs);
      timer.unref?.();
      req.on("data", onData);
      req.on("end", onEnd);
      req.on("error", onError);
      req.on("aborted", onAborted);
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    req.on("error", () => {
      // Swallow malformed/aborted requests.
    });
    const now = this.now();
    const remote = req.socket.remoteAddress || "";
    if (remote !== "127.0.0.1" && remote !== "::ffff:127.0.0.1" && remote !== "::1") {
      this.sendError(res, 403, "FORBIDDEN", "Loopback connections only");
      return;
    }
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
    if (!this.isAllowedHost(hostHeader)) {
      this.sendError(res, 403, "FORBIDDEN_HOST", "Host header is not allowed");
      return;
    }
    if (req.headers.origin !== undefined) {
      this.sendError(res, 403, "FORBIDDEN_ORIGIN", "Cross-origin requests are not allowed");
      return;
    }
    const method = (req.method || "GET").toUpperCase();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      this.sendError(res, 400, "EINVAL", "Invalid request URL");
      return;
    }
    const pathname = parsedUrl.pathname;
    const isV1Path = pathname === "/v1" || pathname.startsWith("/v1/");
    if (isV1Path) {
      const provided = this.extractBearer(req.headers.authorization);
      if (!timingSafeTokenEqual(provided, this.tokenValue)) {
        // Separate, higher failure bucket: 401 storms cannot exhaust authorized CLI/MCP quota.
        const failureRate = this.consumeRateBucket("unauthenticated", this.unauthenticatedRateMax(), now);
        if (!failureRate.ok) {
          this.sendError(res, 429, "RATE_LIMITED", "Too many requests", { "Retry-After": String(failureRate.retryAfterSeconds) });
          return;
        }
        this.sendError(res, 401, "UNAUTHORIZED", "Unauthorized", { "WWW-Authenticate": "Bearer" });
        return;
      }
      // Per-token bucket after authentication so authorized clients do not share a global quota.
      const authRate = this.consumeRateBucket(this.authBucketKey(this.tokenValue), this.rateMax, now);
      if (!authRate.ok) {
        this.sendError(res, 429, "RATE_LIMITED", "Too many requests", { "Retry-After": String(authRate.retryAfterSeconds) });
        return;
      }
      if (method !== "GET" && method !== "POST") {
        this.sendError(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, POST" });
        return;
      }
      try {
        await this.dispatchRoute(req, res, method, pathname, parsedUrl);
      } catch (error) {
        this.handleServiceError(res, error);
      }
      return;
    }
    const failureRate = this.consumeRateBucket("unauthenticated", this.unauthenticatedRateMax(), now);
    if (!failureRate.ok) {
      this.sendError(res, 429, "RATE_LIMITED", "Too many requests", { "Retry-After": String(failureRate.retryAfterSeconds) });
      return;
    }
    if (method !== "GET" && method !== "POST") {
      this.sendError(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: "GET, POST" });
      return;
    }
    this.sendError(res, 404, "NOT_FOUND", "Not found");
  }

  private handleServiceError(res: http.ServerResponse, error: unknown): void {
    const record = asRecord(error);
    const rawCode = typeof record.code === "string" && ERROR_CODE_PATTERN.test(record.code) ? record.code : "";
    const status = rawCode ? STATUS_BY_CODE[rawCode] || 400 : 500;
    const message = rawCode ? sanitizeErrorMessage(error, this.tokenValue) : "Internal error";
    this.sendError(res, status, rawCode || "EINTERNAL", message);
  }

  private methodNotAllowed(res: http.ServerResponse, allow: string): void {
    this.sendError(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed", { Allow: allow });
  }

  private collectSessions(): LocalApiSessionSummary[] {
    const raw = this.services.sessions.list();
    if (!Array.isArray(raw)) return [];
    const out: LocalApiSessionSummary[] = [];
    for (const item of raw) {
      const r = asRecord(item);
      const id = cleanString(r.id, 120);
      if (!id) continue;
      out.push({
        id,
        title: cleanString(r.title, 300),
        workspace: cleanString(r.workspace, 500),
        busy: r.busy === true,
        updatedAt: cleanString(r.updatedAt, 60),
      });
    }
    return out;
  }

  private healthPayload(): JsonRecord {
    const uptimeMs = Math.max(0, this.now() - this.startedAtMs);
    return {
      ok: true,
      apiVersion: LOCAL_API_SCHEMA_VERSION,
      version: this.version,
      uptime: Math.floor(uptimeMs / 1000),
      uptimeMs,
      startedAt: new Date(this.startedAtMs).toISOString(),
    };
  }

  private statusPayload(): JsonRecord {
    const uptimeMs = Math.max(0, this.now() - this.startedAtMs);
    let sessions: { count: number; busy: number } = { count: 0, busy: 0 };
    try {
      const list = this.collectSessions();
      sessions = { count: list.length, busy: list.filter((s) => s.busy).length };
    } catch {
      // keep zero summary
    }
    let inbox = { total: 0, active: 0, open: 0, archived: 0, done: 0 };
    try {
      const result = asRecord(this.services.inbox.list({ archived: "all" }));
      const counts = asRecord(result.counts);
      if (Object.keys(counts).length) {
        inbox = {
          total: finiteNumber(counts.total),
          active: finiteNumber(counts.active),
          open: finiteNumber(counts.open),
          archived: finiteNumber(counts.archived),
          done: finiteNumber(counts.done),
        };
      } else if (Array.isArray(result.items)) {
        const items = result.items.map(asRecord);
        inbox = {
          total: items.length,
          active: items.filter((i) => i.archived !== true).length,
          open: items.filter((i) => i.archived !== true && i.done !== true).length,
          archived: items.filter((i) => i.archived === true).length,
          done: items.filter((i) => i.archived !== true && i.done === true).length,
        };
      }
    } catch {
      // keep zero summary
    }
    let focus = { active: false, todaySessions: 0, todayMinutes: 0, weekSessions: 0, weekMinutes: 0, streakDays: 0 };
    try {
      const snapshot = asRecord(this.services.focus.snapshot());
      const stats = asRecord(snapshot.stats);
      focus = {
        active: Boolean(snapshot.active),
        todaySessions: finiteNumber(stats.todaySessions),
        todayMinutes: finiteNumber(stats.todayMinutes),
        weekSessions: finiteNumber(stats.weekSessions),
        weekMinutes: finiteNumber(stats.weekMinutes),
        streakDays: finiteNumber(stats.streakDays),
      };
    } catch {
      // keep zero summary
    }
    let routines = { count: 0, enabled: 0, schedulerRunning: false };
    try {
      const result = asRecord(this.services.routines.list());
      const list = Array.isArray(result.routines) ? result.routines.map(asRecord) : [];
      routines = {
        count: list.length,
        enabled: list.filter((r) => r.enabled === true).length,
        schedulerRunning: result.schedulerRunning === true,
      };
    } catch {
      // keep zero summary
    }
    let router = { guardStatus: "unknown", todayCostUsd: 0, monthCostUsd: 0, todayRequests: 0 };
    try {
      const usage = asRecord(this.services.router.usage({}));
      const guard = asRecord(usage.guard);
      const today = asRecord(usage.today);
      const month = asRecord(usage.month);
      router = {
        guardStatus: typeof guard.status === "string" ? guard.status : "unknown",
        todayCostUsd: finiteNumber(today.costUsd),
        monthCostUsd: finiteNumber(month.costUsd),
        todayRequests: finiteNumber(today.requests),
      };
    } catch {
      // keep zero summary
    }
    return {
      ok: true,
      apiVersion: LOCAL_API_SCHEMA_VERSION,
      version: this.version,
      uptime: Math.floor(uptimeMs / 1000),
      uptimeMs,
      sessions,
      inbox,
      focus,
      routines,
      router,
    };
  }

  private async dispatchRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    method: string,
    pathname: string,
    url: URL,
  ): Promise<void> {
    if (pathname === "/v1/health") {
      if (method !== "GET") return this.methodNotAllowed(res, "GET");
      return this.sendJson(res, 200, this.healthPayload());
    }
    if (pathname === "/v1/status") {
      if (method !== "GET") return this.methodNotAllowed(res, "GET");
      return this.sendJson(res, 200, this.statusPayload());
    }
    if (pathname === "/v1/sessions") {
      if (method !== "GET") return this.methodNotAllowed(res, "GET");
      return this.sendJson(res, 200, { ok: true, sessions: this.collectSessions() });
    }
    if (pathname === "/v1/inbox") {
      if (method === "GET") return this.handleInboxList(res, url);
      if (method === "POST") return this.handleInboxAdd(req, res);
      return this.methodNotAllowed(res, "GET, POST");
    }
    if (pathname === "/v1/inbox/done") {
      if (method !== "POST") return this.methodNotAllowed(res, "POST");
      return this.handleInboxFlag(req, res, "done");
    }
    if (pathname === "/v1/inbox/archive") {
      if (method !== "POST") return this.methodNotAllowed(res, "POST");
      return this.handleInboxFlag(req, res, "archive");
    }
    if (pathname === "/v1/inbox/delete") {
      if (method !== "POST") return this.methodNotAllowed(res, "POST");
      return this.handleInboxDelete(req, res);
    }
    if (pathname === "/v1/focus") {
      if (method !== "GET") return this.methodNotAllowed(res, "GET");
      const snapshot = this.services.focus.snapshot();
      return this.sendJson(res, 200, { ok: true, ...asRecord(snapshot) });
    }
    if (pathname === "/v1/focus/start") {
      if (method !== "POST") return this.methodNotAllowed(res, "POST");
      return this.handleFocusStart(req, res);
    }
    if (pathname === "/v1/focus/pause" || pathname === "/v1/focus/resume" || pathname === "/v1/focus/stop") {
      if (method !== "POST") return this.methodNotAllowed(res, "POST");
      return this.handleFocusSimple(req, res, pathname.slice("/v1/focus/".length) as "pause" | "resume" | "stop");
    }
    if (pathname === "/v1/focus/finish") {
      if (method !== "POST") return this.methodNotAllowed(res, "POST");
      return this.handleFocusFinish(req, res);
    }
    if (pathname === "/v1/routines") {
      if (method !== "GET") return this.methodNotAllowed(res, "GET");
      return this.handleRoutinesList(res);
    }
    if (pathname === "/v1/routines/run") {
      if (method !== "POST") return this.methodNotAllowed(res, "POST");
      return this.handleRoutinesRun(req, res);
    }
    if (pathname === "/v1/router/preview") {
      if (method !== "POST") return this.methodNotAllowed(res, "POST");
      return this.handleRouterPreview(req, res);
    }
    if (pathname === "/v1/router/usage") {
      if (method !== "GET") return this.methodNotAllowed(res, "GET");
      return this.handleRouterUsage(res, url);
    }
    return this.sendError(res, 404, "NOT_FOUND", "Not found");
  }

  private async parseBodyOrError(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<JsonRecord | null> {
    const parsed = await this.readJsonBody(req);
    if (!parsed.ok) {
      const failure = parsed as { status: number; code: string; message: string };
      this.sendError(res, failure.status, failure.code, failure.message);
      return null;
    }
    return (parsed as { value: JsonRecord }).value;
  }

  private handleInboxList(res: http.ServerResponse, url: URL): void {
    const params = url.searchParams;
    const filter: LocalApiInboxFilter = {};
    const kind = params.get("kind");
    if (kind !== null && kind !== "") {
      if (!["all", "note", "task", "link", "idea", "snippet"].includes(kind)) {
        return this.sendError(res, 400, "EINVAL", "Invalid inbox kind filter");
      }
      filter.kind = kind;
    }
    const archivedRaw = params.get("archived");
    if (archivedRaw !== null && archivedRaw !== "") {
      if (archivedRaw === "all") filter.archived = "all";
      else if (archivedRaw === "true" || archivedRaw === "1") filter.archived = true;
      else if (archivedRaw === "false" || archivedRaw === "0") filter.archived = false;
      else return this.sendError(res, 400, "EINVAL", "Invalid archived filter");
    }
    const doneRaw = params.get("done");
    if (doneRaw !== null && doneRaw !== "") {
      if (doneRaw === "all") filter.done = "all";
      else if (doneRaw === "true" || doneRaw === "1") filter.done = true;
      else if (doneRaw === "false" || doneRaw === "0") filter.done = false;
      else return this.sendError(res, 400, "EINVAL", "Invalid done filter");
    }
    const limitRaw = params.get("limit");
    if (limitRaw !== null && limitRaw !== "") {
      const limit = Number(limitRaw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        return this.sendError(res, 400, "EINVAL", "Invalid limit filter");
      }
      filter.limit = limit;
    }
    const query = params.get("query");
    if (query !== null && query !== "") filter.query = query.slice(0, 200);
    const raw = asRecord(this.services.inbox.list(filter));
    let items = Array.isArray(raw.items) ? raw.items : [];
    const counts = raw.counts ?? null;
    if (filter.limit && items.length > filter.limit) items = items.slice(0, filter.limit);
    return this.sendJson(res, 200, { ok: true, items, counts });
  }

  private async handleInboxAdd(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.parseBodyOrError(req, res);
    if (!body) return;
    const keyError = allowedKeysCheck(body, ["text", "title", "kind", "tags", "source"]);
    if (keyError) return this.sendError(res, 400, "EINVAL", keyError);
    if (typeof body.text !== "string" || !body.text.trim()) {
      return this.sendError(res, 400, "EINVAL", "Inbox item text is required");
    }
    let source: "cli" | "api" = "api";
    if (body.source !== undefined) {
      if (body.source !== "cli" && body.source !== "api") {
        return this.sendError(res, 400, "EINVAL", "Invalid source (expected cli or api)");
      }
      source = body.source;
    }
    const input: LocalApiInboxAdd = { text: body.text, source };
    if (body.title !== undefined) input.title = body.title;
    if (body.kind !== undefined) input.kind = body.kind;
    if (body.tags !== undefined) input.tags = body.tags;
    const item = this.services.inbox.add(input);
    return this.sendJson(res, 201, { ok: true, item });
  }

  private async handleInboxFlag(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    kind: "done" | "archive",
  ): Promise<void> {
    const body = await this.parseBodyOrError(req, res);
    if (!body) return;
    const keyError = allowedKeysCheck(body, kind === "done" ? ["id", "done"] : ["id", "archived"]);
    if (keyError) return this.sendError(res, 400, "EINVAL", keyError);
    if (typeof body.id !== "string" || !ID_PATTERN.test(body.id)) {
      return this.sendError(res, 400, "EINVAL", "Invalid inbox item id");
    }
    const flagKey = kind === "done" ? "done" : "archived";
    let flag = true;
    if (body[flagKey] !== undefined) {
      if (typeof body[flagKey] !== "boolean") {
        return this.sendError(res, 400, "EINVAL", `Field ${flagKey} must be a boolean`);
      }
      flag = body[flagKey];
    }
    const item = kind === "done" ? this.services.inbox.setDone(body.id, flag) : this.services.inbox.setArchived(body.id, flag);
    return this.sendJson(res, 200, { ok: true, item });
  }

  private async handleInboxDelete(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.parseBodyOrError(req, res);
    if (!body) return;
    const keyError = allowedKeysCheck(body, ["id"]);
    if (keyError) return this.sendError(res, 400, "EINVAL", keyError);
    if (typeof body.id !== "string" || !ID_PATTERN.test(body.id)) {
      return this.sendError(res, 400, "EINVAL", "Invalid inbox item id");
    }
    const raw = asRecord(this.services.inbox.remove(body.id));
    return this.sendJson(res, 200, {
      ok: true,
      removed: raw.removed === true,
      id: cleanString(raw.id, 80) || body.id,
    });
  }

  private async handleFocusStart(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.parseBodyOrError(req, res);
    if (!body) return;
    const allowed = ["plannedMinutes", "label", "breakMinutes", "taskId", "sessionPath"];
    const keyError = allowedKeysCheck(body, allowed);
    if (keyError) return this.sendError(res, 400, "EINVAL", keyError);
    const input: JsonRecord = {};
    for (const key of allowed) {
      if (body[key] !== undefined) input[key] = body[key];
    }
    const result = this.services.focus.start(input);
    return this.sendJson(res, 200, { ok: true, ...asRecord(result) });
  }

  private async handleFocusSimple(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    action: "pause" | "resume" | "stop",
  ): Promise<void> {
    const body = await this.parseBodyOrError(req, res);
    if (!body) return;
    if (Object.keys(body).length > 0) return this.sendError(res, 400, "EINVAL", "Unexpected body fields");
    const result =
      action === "pause"
        ? this.services.focus.pause()
        : action === "resume"
          ? this.services.focus.resume()
          : this.services.focus.stop();
    return this.sendJson(res, 200, { ok: true, ...asRecord(result) });
  }

  private async handleFocusFinish(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.parseBodyOrError(req, res);
    if (!body) return;
    const keyError = allowedKeysCheck(body, ["completed"]);
    if (keyError) return this.sendError(res, 400, "EINVAL", keyError);
    const input: JsonRecord = {};
    if (body.completed !== undefined) {
      if (typeof body.completed !== "boolean") return this.sendError(res, 400, "EINVAL", "Field completed must be a boolean");
      input.completed = body.completed;
    }
    const result = this.services.focus.finish(input);
    return this.sendJson(res, 200, { ok: true, ...asRecord(result) });
  }

  private handleRoutinesList(res: http.ServerResponse): void {
    const raw = asRecord(this.services.routines.list());
    const routines = Array.isArray(raw.routines)
      ? raw.routines.map((item) => sanitizeRoutine(item)).filter(Boolean)
      : [];
    return this.sendJson(res, 200, {
      ok: true,
      routines,
      maxRoutines: finiteNumber(raw.maxRoutines),
      schedulerRunning: raw.schedulerRunning === true,
      tickIntervalMs: finiteNumber(raw.tickIntervalMs),
    });
  }

  private async handleRoutinesRun(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.parseBodyOrError(req, res);
    if (!body) return;
    const keyError = allowedKeysCheck(body, ["id", "idempotencyKey"]);
    if (keyError) return this.sendError(res, 400, "EINVAL", keyError);
    if (typeof body.id !== "string" || !ID_PATTERN.test(body.id)) {
      return this.sendError(res, 400, "EINVAL", "Invalid routine id");
    }
    const headerKeyRaw = req.headers["idempotency-key"];
    const headerKey = typeof headerKeyRaw === "string" ? headerKeyRaw.trim() : "";
    let idempotencyKey = "";
    if (body.idempotencyKey !== undefined) {
      if (typeof body.idempotencyKey !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(body.idempotencyKey.trim())) {
        return this.sendError(res, 400, "EINVAL", "Invalid idempotencyKey");
      }
      idempotencyKey = body.idempotencyKey.trim();
    } else if (headerKey) {
      if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(headerKey)) {
        return this.sendError(res, 400, "EINVAL", "Invalid Idempotency-Key header");
      }
      idempotencyKey = headerKey;
    }
    const result = await this.runRoutineOnce(body.id, idempotencyKey);
    return this.sendJson(res, 200, { ok: true, result });
  }

  private sanitizeRoutineRunResult(rawResult: JsonRecord): JsonRecord {
    const safe: JsonRecord = {
      ok: rawResult.ok === true,
      routineId: cleanString(rawResult.routineId, 80),
      routineName: cleanString(rawResult.routineName, 120),
      status: cleanString(rawResult.status, 20),
      startedAt: cleanString(rawResult.startedAt, 60),
      finishedAt: cleanString(rawResult.finishedAt, 60),
      durationMs: finiteNumber(rawResult.durationMs),
      entry: sanitizeHistoryEntry(rawResult.entry),
    };
    if (typeof rawResult.errorCode === "string") safe.errorCode = normalizeErrorCode(rawResult.errorCode, "ERUNNER");
    if (typeof rawResult.error === "string") safe.error = sanitizeErrorMessage(rawResult.error, this.tokenValue);
    if (rawResult.routine !== undefined) {
      const routine = sanitizeRoutine(rawResult.routine);
      if (routine) safe.routine = routine;
    }
    return safe;
  }

  /**
   * In-flight coalescing by routine id (retry after client timeout joins the
   * still-running run) plus optional idempotency-key result cache for 60s.
   */
  private async runRoutineOnce(id: string, idempotencyKey: string): Promise<JsonRecord> {
    const cacheKey = idempotencyKey ? `${id}\u0000${idempotencyKey}` : "";
    if (cacheKey) {
      const cached = this.routineCompleted.get(cacheKey);
      if (cached) {
        if (cached.expiresAt > this.now()) return cached.payload;
        this.routineCompleted.delete(cacheKey);
      }
    }
    let pending = this.routineInFlight.get(id);
    if (!pending) {
      pending = Promise.resolve()
        .then(async () => {
          const rawResult = asRecord(await Promise.resolve(this.services.routines.run(id)));
          return this.sanitizeRoutineRunResult(rawResult);
        })
        .finally(() => {
          this.routineInFlight.delete(id);
        });
      this.routineInFlight.set(id, pending);
    }
    const payload = await pending;
    if (cacheKey) {
      this.routineCompleted.set(cacheKey, { expiresAt: this.now() + LOCAL_API_ROUTINE_IDEMPOTENCY_TTL_MS, payload });
      while (this.routineCompleted.size > 256) {
        const first = this.routineCompleted.keys().next().value;
        if (typeof first !== "string") break;
        this.routineCompleted.delete(first);
      }
    }
    return payload;
  }

  private async handleRouterPreview(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.parseBodyOrError(req, res);
    if (!body) return;
    const allowed = [
      "prompt",
      "currentProvider",
      "currentModelId",
      "provider",
      "modelId",
      "thinking",
      "sessionId",
      "contextTokens",
      "hasImages",
      "imageCount",
    ];
    const keyError = allowedKeysCheck(body, allowed);
    if (keyError) return this.sendError(res, 400, "EINVAL", keyError);
    if (typeof body.prompt !== "string") {
      return this.sendError(res, 400, "EINVAL", "Preview prompt must be a string");
    }
    const input: JsonRecord = { prompt: body.prompt };
    const provider = body.currentProvider !== undefined ? body.currentProvider : body.provider;
    const modelId = body.currentModelId !== undefined ? body.currentModelId : body.modelId;
    if (provider !== undefined) input.provider = provider;
    if (modelId !== undefined) input.modelId = modelId;
    if (body.thinking !== undefined) input.thinking = body.thinking;
    if (body.sessionId !== undefined) input.sessionId = body.sessionId;
    if (body.contextTokens !== undefined) input.contextTokens = body.contextTokens;
    if (body.hasImages !== undefined) input.hasImages = body.hasImages;
    if (body.imageCount !== undefined) input.imageCount = body.imageCount;
    const raw = this.services.router.preview(input);
    if (!isPlainObject(raw)) return this.sendError(res, 500, "EINTERNAL", "Internal error");
    let safe: unknown;
    try {
      safe = sanitizeRouterPreviewValue(JSON.parse(JSON.stringify(raw)), body.prompt);
    } catch {
      safe = sanitizeRouterPreviewValue(raw, body.prompt);
    }
    return this.sendJson(res, 200, { ok: true, ...asRecord(safe) });
  }

  private handleRouterUsage(res: http.ServerResponse, url: URL): void {
    const sessionIdRaw = url.searchParams.get("sessionId");
    const input: { sessionId?: string } = {};
    if (sessionIdRaw !== null && sessionIdRaw !== "") {
      if (sessionIdRaw.length > 120) return this.sendError(res, 400, "EINVAL", "Invalid sessionId");
      input.sessionId = sessionIdRaw;
    }
    const usage = this.services.router.usage(input);
    return this.sendJson(res, 200, { ok: true, ...asRecord(usage) });
  }
}
