/**
 * Routines bridge: loopback HTTP server (127.0.0.1, bearer token) used by
 * agent/extensions/routines.ts so the agent can inspect and manage validated
 * local Pi Nook routines without touching files or Electron directly.
 *
 * Routes (all require Authorization: Bearer <token> and an active-profile
 * header matching the current profile; stale/missing -> 409 PROFILE_CHANGED):
 *   GET  /health
 *   GET  /list
 *   GET  /get?id=<routineId>  | POST /get  { id }
 *   POST /create              { name, description?, trigger, action, workspace? }
 *   POST /update              { id, ...patch } (or { id, patch })
 *   POST /delete              { id }
 *   POST /enable              { id, confirm: true }
 *   POST /disable             { id }
 *   POST /run                 { id }
 *   GET  /history?routineId=&status=&limit=  | POST /history { routineId?, status?, limit? }
 *
 * Enabling requires explicit confirmation: without `confirm: true` the bridge
 * returns 409 `{ ok:false, code:"CONFIRMATION_REQUIRED", warning }`. Routines
 * are always created disabled; enable is the only path to scheduling. Service
 * mutations broadcast `routines:changed`.
 */
import crypto from "node:crypto";
import http from "node:http";
import { ROUTINES_MAX_FILE_BYTES, type RoutinesService } from "./routines.ts";

const MAX_BRIDGE_BODY = ROUTINES_MAX_FILE_BYTES + 1024 * 1024;

const ENABLE_WARNING =
  "Enabling a routine allows Pi Nook to run its configured local action automatically while the app is open (prompt to an existing Pi session, inbox note, or desktop notification). Pi permissions and sandbox rules always apply; shell commands are never run by routines.";

export interface RoutinesBridgeOptions {
  service: RoutinesService;
  getActiveProfileId: () => string;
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

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && typeof (error as any).code === "string") return String((error as any).code);
  return "";
}

function errorStatus(error: unknown): number {
  const code = errorCode(error);
  if (code === "ENOENT") return 404;
  if (code === "ECONFIRM" || code === "EFULL") return 409;
  if (code === "ETOOLARGE") return 413;
  if (code === "EIO") return 500;
  return 400;
}

export class RoutinesBridge {
  private server: http.Server | null = null;
  private url = "";
  private started = false;
  private readonly token: string;
  private readonly service: RoutinesService;
  private readonly getActiveProfileId: () => string;
  private readonly log?: (message: string) => void;

  constructor(options: RoutinesBridgeOptions) {
    this.service = options.service;
    this.getActiveProfileId = options.getActiveProfileId;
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

  private parseHistoryQuery(input: Record<string, any>): { routineId?: string; status?: string; limit?: number } {
    const out: { routineId?: string; status?: string; limit?: number } = {};
    for (const key of Object.keys(input)) {
      if (!["routineId", "status", "limit"].includes(key)) {
        throw new Error(`Invalid routine history query field: ${key}`);
      }
    }
    if (input.routineId !== undefined && input.routineId !== null && input.routineId !== "") {
      if (typeof input.routineId !== "string") throw new Error("Invalid routineId filter");
      out.routineId = input.routineId;
    }
    if (input.status !== undefined && input.status !== null && input.status !== "") {
      if (typeof input.status !== "string") throw new Error("Invalid status filter");
      out.status = input.status;
    }
    if (input.limit !== undefined && input.limit !== null && input.limit !== "") {
      const numeric = typeof input.limit === "number" ? input.limit : Number(input.limit);
      if (!Number.isInteger(numeric) || numeric < 1) throw new Error("Invalid limit filter");
      out.limit = numeric;
    }
    return out;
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
          ? `Active profile changed to "${activeId}"; refusing routine management from "${caller}"`
          : "Missing active-profile header; refusing routine management",
        activeProfileId: activeId,
      });
      return;
    }

    const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
    const method = String(req.method || "GET").toUpperCase();
    try {
      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pi-nook-routines", activeProfileId: activeId });
        return;
      }
      if (method === "GET" && url.pathname === "/list") {
        sendJson(res, 200, { ok: true, ...this.service.list() });
        return;
      }
      if (url.pathname === "/get" && (method === "GET" || method === "POST")) {
        const body = method === "POST" ? await this.readBody(req) : {};
        const id = pickString(url.searchParams.get("id"), body.id, body.routineId);
        if (!id) throw new Error("id is required");
        const routine = this.service.get(id);
        if (!routine) {
          sendJson(res, 404, { ok: false, code: "ENOENT", error: `Routine not found: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true, routine });
        return;
      }
      if (method === "POST" && url.pathname === "/create") {
        const body = await this.readBody(req);
        const routine = this.service.create(body);
        sendJson(res, 200, { ok: true, routine });
        return;
      }
      if (method === "POST" && url.pathname === "/update") {
        const body = await this.readBody(req);
        const id = pickString(body.id, body.routineId);
        if (!id) throw new Error("id is required for update");
        const patch = isPlainObject(body.patch)
          ? body.patch
          : Object.fromEntries(Object.entries(body).filter(([key]) => key !== "id" && key !== "routineId"));
        const routine = this.service.update(id, patch);
        sendJson(res, 200, { ok: true, routine });
        return;
      }
      if (method === "POST" && url.pathname === "/delete") {
        const body = await this.readBody(req);
        const id = pickString(body.id, body.routineId);
        if (!id) throw new Error("id is required");
        const result = this.service.delete(id);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && url.pathname === "/enable") {
        const body = await this.readBody(req);
        const id = pickString(body.id, body.routineId);
        if (!id) throw new Error("id is required");
        if (body.confirm !== true) {
          sendJson(res, 409, {
            ok: false,
            code: "CONFIRMATION_REQUIRED",
            error:
              "Enabling a routine requires explicit confirmation: explain what the routine will do and re-run with confirm: true after the user agrees.",
            warning: ENABLE_WARNING,
          });
          return;
        }
        const routine = this.service.setEnabled(id, true);
        sendJson(res, 200, { ok: true, routine });
        return;
      }
      if (method === "POST" && url.pathname === "/disable") {
        const body = await this.readBody(req);
        const id = pickString(body.id, body.routineId);
        if (!id) throw new Error("id is required");
        const routine = this.service.setEnabled(id, false);
        sendJson(res, 200, { ok: true, routine });
        return;
      }
      if (method === "POST" && url.pathname === "/run") {
        const body = await this.readBody(req);
        const id = pickString(body.id, body.routineId);
        if (!id) throw new Error("id is required");
        const result = await this.service.runRoutine(id, { manual: true });
        sendJson(res, 200, { ok: true, result });
        return;
      }
      if (url.pathname === "/history" && (method === "GET" || method === "POST")) {
        const input: Record<string, any> = {};
        if (method === "POST") Object.assign(input, await this.readBody(req));
        for (const key of ["routineId", "status", "limit"]) {
          const raw = url.searchParams.get(key);
          if (raw !== null && input[key] === undefined) input[key] = key === "limit" ? Number(raw) : raw;
        }
        const query = this.parseHistoryQuery(input);
        sendJson(res, 200, { ok: true, ...this.service.history(query) });
        return;
      }
      sendJson(res, 404, { ok: false, error: `Unknown routines bridge route: ${method} ${url.pathname}` });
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
          this.log?.(`routines bridge handler failed: ${error instanceof Error ? error.message : String(error)}`);
          sendJson(res, 500, { ok: false, error: "Internal routines bridge error" });
        });
      });
      server.on("error", (error) => reject(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        this.server = server;
        this.url = `http://127.0.0.1:${port}`;
        this.started = true;
        this.log?.(`routines bridge listening on ${this.url}`);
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
