/**
 * Editor bridge: loopback HTTP server (127.0.0.1, bearer token) used by
 * agent/extensions/ide.ts so the agent can propose edits and inspect the
 * workspace without touching files directly. Proposals never write to disk;
 * the user accepts or rejects them in the IDE UI (IPC only, never the bridge).
 *
 * Routes (all require Authorization: Bearer <token> and an active-profile
 * header matching the current profile):
 *   GET  /health
 *   POST /propose-edit     { workspaceRoot, filePath, newText, oldText?, baseHash?, title? }
 *   GET  /list-proposals?workspaceRoot=...
 *   POST /read-file        { workspaceRoot, path }
 *   GET  /comments?workspaceRoot=...&filePath=...
 *   POST /comments         { workspaceRoot, filePath, line, text, anchor? }
 */
import crypto from "node:crypto";
import http from "node:http";
import { IdeError, type IdeService } from "./ide.ts";

/**
 * Proposal payloads may carry both `oldText` and `newText` at the IDE 4 MB
 * limit each (`IDE_MAX_WRITE_BYTES`), plus JSON escaping/overhead. The bridge
 * cap must stay above the largest valid proposal body; 12 MB covers two 4 MB
 * fields with generous JSON overhead. Larger bodies get a clean 413 response.
 */
export const MAX_BRIDGE_BODY = 12 * 1024 * 1024;

export interface IdeBridgeOptions {
  service: IdeService;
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

function sendJson(res: http.ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  if (res.writableEnded) return;
  try {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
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

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && typeof (error as any).code === "string") return String((error as any).code);
  return "";
}

function errorStatus(error: unknown): number {
  const code = errorCode(error);
  if (code === "ECONFLICT") return 409;
  if (code === "ENOENT" || code === "ENOWORKSPACE") return 404;
  if (code === "EESCAPE") return 403;
  if (code === "ETOOLARGE") return 413;
  return 400;
}

export class IdeBridge {
  private server: http.Server | null = null;
  private url = "";
  private started = false;
  private readonly token: string;
  private readonly service: IdeService;
  private readonly getActiveProfileId: () => string;
  private readonly log?: (message: string) => void;

  constructor(options: IdeBridgeOptions) {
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
      let tooLarge = false;
      let settled = false;
      const chunks: Buffer[] = [];
      const rejectTooLarge = () => {
        if (tooLarge || settled) return;
        tooLarge = true;
        settled = true;
        chunks.length = 0;
        // Do NOT destroy the socket here: let the handler write a clean 413
        // response first. Remaining request bytes are drained and discarded.
        try {
          req.resume();
        } catch {
          // ignore drain failure
        }
        reject(new IdeError("Request body too large", "ETOOLARGE"));
      };
      const declaredLength = Number(req.headers["content-length"]);
      req.on("data", (chunk: Buffer) => {
        if (tooLarge) return;
        total += chunk.length;
        if (total > MAX_BRIDGE_BODY) {
          rejectTooLarge();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (tooLarge || settled) return;
        settled = true;
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          resolve({});
          return;
        }
        try {
          const parsed = JSON.parse(raw);
          if (!isPlainObject(parsed)) {
            reject(new IdeError("JSON body must be an object", "EINVAL"));
            return;
          }
          resolve(parsed);
        } catch {
          reject(new IdeError("Invalid JSON body", "EINVAL"));
        }
      });
      req.on("error", (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      if (Number.isFinite(declaredLength) && declaredLength > MAX_BRIDGE_BODY) {
        rejectTooLarge();
      }
    });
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
          ? `Active profile changed to "${activeId}"; refusing editor requests from "${caller}"`
          : "Missing active-profile header; refusing editor requests",
        activeProfileId: activeId,
      });
      return;
    }
    const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
    const method = String(req.method || "GET").toUpperCase();
    try {
      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pi-nook-ide", activeProfileId: activeId });
        return;
      }
      if (method === "POST" && url.pathname === "/propose-edit") {
        const body = await this.readBody(req);
        const workspaceRoot = pickString(body.workspaceRoot);
        if (!workspaceRoot) throw new IdeError("workspaceRoot is required", "EINVAL");
        const filePath = pickString(body.filePath, body.path);
        if (!filePath) throw new IdeError("filePath is required", "EINVAL");
        if (typeof body.newText !== "string") throw new IdeError("newText is required", "EINVAL");
        const proposal = this.service.createProposal({
          workspaceRoot,
          filePath,
          newText: body.newText,
          oldText: typeof body.oldText === "string" ? body.oldText : undefined,
          baseHash: typeof body.baseHash === "string" ? body.baseHash : body.baseHash === null ? null : undefined,
          title: typeof body.title === "string" ? body.title : undefined,
          source: "agent",
        });
        sendJson(res, 200, { ok: true, proposal });
        return;
      }
      if (method === "GET" && url.pathname === "/list-proposals") {
        const workspaceRoot = url.searchParams.get("workspaceRoot") || undefined;
        sendJson(res, 200, { ok: true, proposals: this.service.listProposals(workspaceRoot) });
        return;
      }
      if (method === "POST" && url.pathname === "/read-file") {
        const body = await this.readBody(req);
        const workspaceRoot = pickString(body.workspaceRoot);
        if (!workspaceRoot) throw new IdeError("workspaceRoot is required", "EINVAL");
        const filePath = pickString(body.path, body.filePath);
        if (!filePath) throw new IdeError("path is required", "EINVAL");
        const file = this.service.readFile(workspaceRoot, filePath);
        sendJson(res, 200, { ok: true, file });
        return;
      }
      if (method === "GET" && url.pathname === "/comments") {
        const workspaceRoot = pickString(url.searchParams.get("workspaceRoot"));
        if (!workspaceRoot) throw new IdeError("workspaceRoot is required", "EINVAL");
        const filePath = url.searchParams.get("filePath") || undefined;
        sendJson(res, 200, { ok: true, comments: this.service.listComments(workspaceRoot, filePath) });
        return;
      }
      if (method === "POST" && url.pathname === "/comments") {
        const body = await this.readBody(req);
        const workspaceRoot = pickString(body.workspaceRoot);
        if (!workspaceRoot) throw new IdeError("workspaceRoot is required", "EINVAL");
        const filePath = pickString(body.filePath, body.path);
        if (!filePath) throw new IdeError("filePath is required", "EINVAL");
        const comment = this.service.addComment({
          workspaceRoot,
          filePath,
          line: body.line,
          text: body.text,
          author: "agent",
          anchor: body.anchor,
        });
        sendJson(res, 200, { ok: true, comment });
        return;
      }
      sendJson(res, 404, { ok: false, error: `Unknown IDE bridge route: ${method} ${url.pathname}` });
    } catch (error) {
      const status = errorStatus(error);
      sendJson(
        res,
        status,
        {
          ok: false,
          code: errorCode(error) || undefined,
          error: error instanceof Error ? error.message : String(error),
        },
        status === 413 ? { Connection: "close" } : {},
      );
    }
  }

  start(): Promise<{ url: string; token: string }> {
    if (this.started) return Promise.resolve({ url: this.url, token: this.token });
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch((error) => {
          this.log?.(`ide bridge handler failed: ${error instanceof Error ? error.message : String(error)}`);
          sendJson(res, 500, { ok: false, error: "Internal IDE bridge error" });
        });
      });
      server.on("error", (error) => reject(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        this.server = server;
        this.url = `http://127.0.0.1:${port}`;
        this.started = true;
        this.log?.(`ide bridge listening on ${this.url}`);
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
