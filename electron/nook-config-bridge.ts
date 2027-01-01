/**
 * Nook Config bridge: loopback HTTP server (127.0.0.1, bearer token) used by
 * agent/extensions/nook-config.ts so the agent can self-configure Pi Nook
 * through validated main-process stores (providers, permission rules, settings
 * and skills) without touching files or Electron directly.
 *
 * Routes (all require Authorization: Bearer <token> and an active-profile
 * header matching the current profile; stale/missing -> 409 PROFILE_CHANGED):
 *   GET  /health
 *   GET  /providers
 *   POST /providers/save        { providerId, name?, mode, apiKey?, envVar?, baseUrl?, api?, models?, defaultModel?, setDefault? }
 *   GET  /permissions
 *   POST /permissions/update    { reset? | mode?, tools?, sandbox?, bash? }
 *   GET  /settings
 *   POST /settings/update       { pi?, ui? } (strict whitelists; themeId managed by theme tool)
 *   POST /settings/pi           Pi settings patch (strict whitelist)
 *   POST /settings/ui           UI prefs patch (strict whitelist; themeId managed by theme tool)
 *   GET  /skills                (x-pi-nook-workspace header required)
 *   POST /skills/create         { scope?, name, description, body, overwrite? }
 *   POST /skills/toggle         { path, enabled }
 *   POST /skills/remove         { path, confirm: true }
 *   GET  /vault                 Secrets vault metadata status (no values)
 *   GET  /vault/secrets         Secret metadata list + status (no values)
 *   POST /vault/secrets/save    { id?, name?, value?, description?, category?, env? }
 *   POST /vault/secrets/delete  { id, confirm: true }
 *
 * Provider API keys and vault secret values are write-only: accepted in the
 * request body, never logged, echoed or returned. Responses include only
 * masked provider metadata and non-secret vault metadata/status.
 */
import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { NookConfigError, type NookConfigService } from "./nook-config.ts";

const MAX_BRIDGE_BODY = 512 * 1024;

export interface NookConfigBridgeOptions {
  service: NookConfigService;
  getActiveProfileId: () => string;
  getAgentDir?: () => string;
  log?: (message: string) => void;
  token?: string;
}

function timingSafeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a || "");
  const right = Buffer.from(b || "");
  if (left.length !== right.length) return false;
  try {
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  try {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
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

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && typeof (error as any).code === "string") return String((error as any).code);
  return "";
}

function errorStatus(error: unknown): number {
  const code = errorCode(error);
  if (code === "ENOENT") return 404;
  if (code === "ECONFIRM" || code === "ECONFLICT" || code === "PROFILE_CHANGED") return 409;
  if (code === "EFORBIDDEN") return 403;
  if (code === "ETOOLARGE") return 413;
  if (code === "EVUNAVAILABLE") return 503;
  if (code === "EFULL") return 409;
  return 400;
}

export class NookConfigBridge {
  private server: http.Server | null = null;
  private url = "";
  private started = false;
  private readonly token: string;
  private readonly service: NookConfigService;
  private readonly getActiveProfileId: () => string;
  private readonly getAgentDir?: () => string;
  private readonly log?: (message: string) => void;

  constructor(options: NookConfigBridgeOptions) {
    this.service = options.service;
    this.getActiveProfileId = options.getActiveProfileId;
    this.getAgentDir = options.getAgentDir;
    this.log = options.log;
    this.token = options.token || crypto.randomBytes(24).toString("hex");
  }

  get bridgeUrl(): string {
    return this.url;
  }

  get bridgeToken(): string {
    return this.token;
  }

  get available(): boolean {
    return this.started && Boolean(this.url);
  }

  private checkAuth(req: http.IncomingMessage): boolean {
    const header = String(req.headers.authorization || "");
    if (!header.startsWith("Bearer ")) return false;
    return timingSafeEqualText(header.slice("Bearer ".length), this.token);
  }

  private callerProfile(req: http.IncomingMessage): string {
    const raw = req.headers["x-pi-nook-profile-id"];
    if (Array.isArray(raw)) return String(raw[0] || "").trim();
    return String(raw || "").trim();
  }

  private callerWorkspace(req: http.IncomingMessage): string {
    const raw = req.headers["x-pi-nook-workspace"];
    if (Array.isArray(raw)) return String(raw[0] || "").trim();
    return String(raw || "").trim();
  }

  private readBody(req: http.IncomingMessage): Promise<Record<string, any>> {
    return new Promise((resolve, reject) => {
      let total = 0;
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BRIDGE_BODY) {
          reject(new NookConfigError("Request body too large", "ETOOLARGE"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          resolve({});
          return;
        }
        try {
          const parsed = JSON.parse(raw);
          if (!isPlainObject(parsed)) {
            reject(new NookConfigError("JSON body must be an object", "EINVAL"));
            return;
          }
          resolve(parsed);
        } catch {
          reject(new NookConfigError("Invalid JSON body", "EINVAL"));
        }
      });
      req.on("error", (error) => reject(error));
    });
  }

  private readAgentDir(): string | undefined {
    try {
      const value = this.getAgentDir?.();
      return typeof value === "string" && value.trim() ? path.resolve(value) : undefined;
    } catch {
      return undefined;
    }
  }

  private assertProfileUnchanged(expectedId: string, expectedAgentDir?: string): void {
    const activeId = this.getActiveProfileId();
    if (activeId !== expectedId) {
      throw new NookConfigError(
        `Active profile changed to "${activeId}"; refusing Nook config management from "${expectedId}"`,
        "PROFILE_CHANGED",
      );
    }
    if (expectedAgentDir) {
      const current = this.readAgentDir();
      if (!current || current !== expectedAgentDir) {
        throw new NookConfigError(
          "Active profile changed while reading the request; refusing stale Nook config management",
          "PROFILE_CHANGED",
        );
      }
    }
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.checkAuth(req)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }
    const activeId = this.getActiveProfileId();
    const caller = this.callerProfile(req);
    if (!caller || caller !== activeId) {
      sendJson(res, 409, {
        ok: false,
        code: "PROFILE_CHANGED",
        error: caller
          ? `Active profile changed to "${activeId}"; refusing Nook config management from "${caller}"`
          : "Missing active-profile header; refusing Nook config management",
        activeProfileId: activeId,
      });
      return;
    }
    const capturedAgentDir = this.readAgentDir();
    // Bind the service view to the profile/agentDir captured before any await.
    const service =
      typeof (this.service as any)?.withContext === "function"
        ? this.service.withContext({
            profileId: activeId,
            ...(capturedAgentDir ? { agentDir: capturedAgentDir } : {}),
          })
        : this.service;

    const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
    const method = String(req.method || "GET").toUpperCase();
    try {
      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pi-nook-config", activeProfileId: activeId });
        return;
      }
      if (method === "GET" && url.pathname === "/providers") {
        sendJson(res, 200, { ok: true, ...service.providersList() });
        return;
      }
      if (method === "POST" && url.pathname === "/providers/save") {
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = await service.providersSave(body);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "GET" && url.pathname === "/permissions") {
        sendJson(res, 200, { ok: true, ...service.permissionsGet() });
        return;
      }
      if (method === "POST" && url.pathname === "/permissions/update") {
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.permissionsUpdate(body);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "GET" && url.pathname === "/settings") {
        sendJson(res, 200, { ok: true, ...service.settingsGet() });
        return;
      }
      if (method === "POST" && url.pathname === "/settings/update") {
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.settingsUpdate(body);
        sendJson(res, 200, { ok: true, ...result, ...service.settingsGet() });
        return;
      }
      if (method === "POST" && url.pathname === "/settings/pi") {
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.settingsUpdate({ pi: body });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/settings/ui") {
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.settingsUpdate({ ui: body });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "GET" && url.pathname === "/skills") {
        const workspace = this.callerWorkspace(req);
        const state = service.skillsList(workspace);
        sendJson(res, 200, { ok: true, ...state });
        return;
      }
      if (method === "POST" && url.pathname === "/skills/create") {
        const workspace = this.callerWorkspace(req);
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.skillsCreate(workspace, body);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/skills/toggle") {
        const workspace = this.callerWorkspace(req);
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.skillsToggle(workspace, body);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/skills/remove") {
        const workspace = this.callerWorkspace(req);
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.skillsRemove(workspace, body);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "GET" && url.pathname === "/vault") {
        sendJson(res, 200, { ok: true, ...service.vaultStatus() });
        return;
      }
      if (method === "GET" && url.pathname === "/vault/secrets") {
        sendJson(res, 200, { ok: true, ...service.vaultList() });
        return;
      }
      if (method === "POST" && url.pathname === "/vault/secrets/save") {
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.vaultSet(body);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/vault/secrets/delete") {
        const body = await this.readBody(req);
        this.assertProfileUnchanged(activeId, capturedAgentDir);
        const result = service.vaultDelete(body);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      sendJson(res, 404, { ok: false, error: `Unknown nook-config bridge route: ${method} ${url.pathname}` });
    } catch (error) {
      const code = errorCode(error);
      sendJson(res, errorStatus(error), {
        ok: false,
        code: code || undefined,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  start(): Promise<{ url: string; token: string }> {
    if (this.started) return Promise.resolve({ url: this.url, token: this.token });
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch((error) => {
          this.log?.(`nook-config bridge handler failed: ${error instanceof Error ? error.message : String(error)}`);
          sendJson(res, 500, { ok: false, error: "Internal nook-config bridge error" });
        });
      });
      server.on("error", (error) => reject(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        this.server = server;
        this.url = `http://127.0.0.1:${port}`;
        this.started = true;
        this.log?.(`nook-config bridge listening on ${this.url}`);
        resolve({ url: this.url, token: this.token });
      });
    });
  }

  stop(): void {
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // ignore
      }
      this.server = null;
    }
    this.started = false;
  }
}
