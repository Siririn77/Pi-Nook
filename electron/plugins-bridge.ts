/**
 * Plugins bridge: loopback HTTP server (127.0.0.1, bearer token) used by
 * agent/extensions/plugins.ts so the agent can inspect and manage validated
 * local Pi Nook plugins without touching files or Electron directly.
 *
 * Routes (all require Authorization: Bearer <token> and an active-profile
 * header matching the current profile; stale/missing -> 409 PROFILE_CHANGED):
 *   GET  /health
 *   GET  /list
 *   GET  /get?id=<pluginId>   | POST /get     { id }
 *   GET  /templates
 *   POST /create              { ...manifestFields, files?, confirmExtension? }
 *   POST /update              { id, ...manifestFields, files?, confirmExtension? }
 *   POST /delete              { id }
 *   POST /enable              { id, confirmExtension? }
 *   POST /disable             { id }
 *   POST /import              { json? | data?, overwrite? }
 *   POST /export              { ids? }
 *
 * Enabling a plugin with an extension entry requires `confirmExtension: true`;
 * otherwise the bridge returns 409 `{ ok:false, code:"CONFIRMATION_REQUIRED", warning }`.
 * Mutations broadcast `plugins:changed` (`{ restartRequired: true, id?, enabled? }`).
 */
import crypto from "node:crypto";
import http from "node:http";
import {
  MAX_PLUGIN_IMPORT_BYTES,
  PluginConfirmationRequiredError,
  deletePlugin,
  exportPlugins,
  getPlugin,
  importPlugins,
  listPluginTemplates,
  listPlugins,
  savePlugin,
  setPluginEnabled,
} from "./plugins.ts";
import { getActiveProfileId } from "./profiles.ts";

const MAX_BRIDGE_BODY = MAX_PLUGIN_IMPORT_BYTES + 1024 * 1024;

export interface PluginsBridgeOptions {
  getBaseAgentDir: () => string;
  broadcast: (channel: string, payload: unknown) => void;
  log?: (message: string) => void;
  token?: string;
  onMutation?: () => void;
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

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function activeProfileId(baseAgentDir: string): string {
  try {
    return getActiveProfileId(baseAgentDir);
  } catch {
    return "default";
  }
}

export class PluginsBridge {
  private server: http.Server | null = null;
  private url = "";
  private started = false;
  private readonly token: string;
  private readonly getBaseAgentDir: () => string;
  private readonly broadcast: (channel: string, payload: unknown) => void;
  private readonly log?: (message: string) => void;
  private readonly onMutation?: () => void;

  constructor(options: PluginsBridgeOptions) {
    this.getBaseAgentDir = options.getBaseAgentDir;
    this.broadcast = options.broadcast;
    this.log = options.log;
    this.onMutation = options.onMutation;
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

  private notifyMutation(): void {
    try {
      this.onMutation?.();
    } catch {
      // best effort; idle pooled RPC cleanup must never break the request
    }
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

  private readBody(req: http.IncomingMessage): Promise<Record<string, any>> {
    return new Promise((resolve, reject) => {
      let total = 0;
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BRIDGE_BODY) {
          reject(new Error("Request body too large"));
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
            reject(new Error("JSON body must be an object"));
            return;
          }
          resolve(parsed);
        } catch {
          reject(new Error("Invalid JSON body"));
        }
      });
      req.on("error", (error) => reject(error));
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.checkAuth(req)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }
    const baseAgentDir = this.getBaseAgentDir();
    const activeId = activeProfileId(baseAgentDir);
    const caller = this.callerProfile(req);
    if (!caller || caller !== activeId) {
      sendJson(res, 409, {
        ok: false,
        code: "PROFILE_CHANGED",
        error: caller
          ? `Active profile changed to "${activeId}"; refusing plugin management from "${caller}"`
          : "Missing active-profile header; refusing plugin management",
        activeProfileId: activeId,
      });
      return;
    }

    const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
    const method = String(req.method || "GET").toUpperCase();
    try {
      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pi-nook-plugins", activeProfileId: activeId });
        return;
      }
      if (method === "GET" && url.pathname === "/list") {
        sendJson(res, 200, { ok: true, ...listPlugins(baseAgentDir) });
        return;
      }
      if (url.pathname === "/get" && (method === "GET" || method === "POST")) {
        const body = method === "POST" ? await this.readBody(req) : {};
        const id = pickString(url.searchParams.get("id"), body.id, body.pluginId);
        if (!id) throw new Error("id is required");
        const result = getPlugin(baseAgentDir, id);
        if (!result) {
          sendJson(res, 404, { ok: false, error: `Plugin not found: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "GET" && url.pathname === "/templates") {
        sendJson(res, 200, { ok: true, ...listPluginTemplates() });
        return;
      }
      if (method === "POST" && url.pathname === "/create") {
        const body = await this.readBody(req);
        const result = savePlugin(baseAgentDir, body);
        this.broadcast("plugins:changed", { restartRequired: true, id: result.plugin.id, enabled: false });
        this.notifyMutation();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/update") {
        const body = await this.readBody(req);
        const id = pickString(body.id);
        if (!id) throw new Error("id is required for update");
        if (!getPlugin(baseAgentDir, id)) throw new Error(`Unknown plugin: ${id}`);
        const result = savePlugin(baseAgentDir, body);
        this.broadcast("plugins:changed", { restartRequired: true, id: result.plugin.id, enabled: result.plugin.enabled });
        this.notifyMutation();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/delete") {
        const body = await this.readBody(req);
        const id = pickString(body.id, body.pluginId);
        if (!id) throw new Error("id is required");
        const result = deletePlugin(baseAgentDir, id);
        if (result.deleted) {
          this.broadcast("plugins:changed", { restartRequired: true, id });
          this.notifyMutation();
        }
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/enable") {
        const body = await this.readBody(req);
        const id = pickString(body.id, body.pluginId);
        if (!id) throw new Error("id is required");
        const result = setPluginEnabled(baseAgentDir, {
          id,
          enabled: true,
          confirmExtension: body.confirmExtension === true,
        });
        this.broadcast("plugins:changed", { restartRequired: true, id: result.plugin.id, enabled: true });
        this.notifyMutation();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/disable") {
        const body = await this.readBody(req);
        const id = pickString(body.id, body.pluginId);
        if (!id) throw new Error("id is required");
        const result = setPluginEnabled(baseAgentDir, { id, enabled: false });
        this.broadcast("plugins:changed", { restartRequired: true, id: result.plugin.id, enabled: false });
        this.notifyMutation();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/import") {
        const body = await this.readBody(req);
        const result = importPlugins(baseAgentDir, body);
        if (result.imported.length > 0) {
          this.broadcast("plugins:changed", {
            restartRequired: true,
            imported: result.imported.map((plugin) => plugin.id),
          });
          this.notifyMutation();
        }
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if ((method === "POST" || method === "GET") && url.pathname === "/export") {
        const body = method === "POST" ? await this.readBody(req) : {};
        let payload: { ids?: string[] } | undefined;
        if (body.ids !== undefined) payload = { ids: body.ids };
        else if (method === "POST" && Object.keys(body).length > 0) {
          const unsupported = Object.keys(body).find((key) => key !== "ids");
          if (unsupported) throw new Error(`Invalid plugin export payload: unsupported field "${unsupported}"`);
        }
        const result = exportPlugins(baseAgentDir, payload);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      sendJson(res, 404, { ok: false, error: `Unknown plugins bridge route: ${method} ${url.pathname}` });
    } catch (error) {
      if (error instanceof PluginConfirmationRequiredError || (isPlainObject(error) && error.code === "PLUGIN_CONFIRMATION_REQUIRED")) {
        const warning = error instanceof PluginConfirmationRequiredError ? error.warning : String((error as any).warning || "");
        sendJson(res, 409, {
          ok: false,
          code: "CONFIRMATION_REQUIRED",
          error: error instanceof Error ? error.message : String(error),
          ...(warning ? { warning } : {}),
        });
        return;
      }
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  start(): Promise<{ url: string; token: string }> {
    if (this.started) return Promise.resolve({ url: this.url, token: this.token });
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch((error) => {
          this.log?.(`plugins bridge handler failed: ${error instanceof Error ? error.message : String(error)}`);
          sendJson(res, 500, { ok: false, error: "Internal plugins bridge error" });
        });
      });
      server.on("error", (error) => reject(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        this.server = server;
        this.url = `http://127.0.0.1:${port}`;
        this.started = true;
        this.log?.(`plugins bridge listening on ${this.url}`);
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
