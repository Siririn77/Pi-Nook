/**
 * Loopback HTTP bridge for the browser agent tools. Binds 127.0.0.1 with a
 * random bearer token passed to RPC sessions via PI_NOOK_BROWSER_URL/TOKEN.
 * The bridge exposes high-level browser operations only — never arbitrary
 * page evaluation.
 */
import crypto from "node:crypto";
import dns from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import { isPrivateAddress } from "./scrape.ts";
import { comparePngBuffers } from "./vision.ts";

export interface BrowserBridgeBrowser {
  openUrl(url: string, options?: { newTab?: boolean }): Promise<any>;
  snapshot(tabId?: string | null): Promise<any>;
  click(ref: string, tabId?: string | null): Promise<any>;
  type(ref: string, text: string, options?: { clear?: boolean; submit?: boolean }, tabId?: string | null): Promise<any>;
  press(key: string, tabId?: string | null): Promise<any>;
  scroll(
    options?: { direction?: string; deltaX?: number; deltaY?: number; amount?: number },
    tabId?: string | null,
  ): Promise<any>;
  waitFor(
    options?: { selector?: string; text?: string; ms?: number; timeoutMs?: number },
    tabId?: string | null,
  ): Promise<any>;
  screenshot(tabId?: string | null): Promise<any>;
  extract(tabId?: string | null): Promise<any>;
  consoleEntries(tabId?: string | null, options?: { level?: string; limit?: number }): any[];
  networkEntries(tabId?: string | null, options?: { limit?: number; filter?: string }): any[];
  tabsList(): any[];
  activateTab(tabId: string): Promise<any>;
  createTab(options?: { url?: string; activate?: boolean }): Promise<any>;
  closeTab(tabId: string): Promise<void>;
  goBack(tabId?: string | null): Promise<any>;
  goForward(tabId?: string | null): Promise<any>;
  reload(tabId?: string | null): Promise<any>;
  getState?(): any;
}

export interface BrowserBridgeSearch {
  query(query: string, options?: { provider?: string | null; limit?: number }): Promise<any>;
}

export interface BrowserBridgeOptions {
  browser: BrowserBridgeBrowser;
  search: BrowserBridgeSearch;
  token?: string;
  allowPrivateHosts?: boolean;
  log?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

const PRIVATE_HOST_BLOCKED_PREFIX = "Blocked navigation to private or loopback";

/**
 * Validate a URL requested by the agent-facing browser bridge. Blocks loopback,
 * private, link-local and metadata endpoints (SSRF protection) unless the user
 * explicitly opts in for local development via PI_NOOK_BROWSER_ALLOW_PRIVATE=1.
 */
export async function validateAgentBrowserUrl(rawUrl: string, opts?: { allowPrivateHosts?: boolean }): Promise<string> {
  const raw = String(rawUrl ?? "").trim();
  if (!raw) throw new Error("url is required");
  if (raw === "about:blank") return raw;
  let candidate = raw;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    if (/\s/.test(candidate)) throw new Error("Invalid URL");
    candidate = `https://${candidate}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Invalid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with credentials are not allowed");
  }
  if (opts?.allowPrivateHosts) return parsed.href;
  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (!host) throw new Error("Invalid URL host");
  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new Error(`${PRIVATE_HOST_BLOCKED_PREFIX} host: ${host}`);
  }
  if (isPrivateAddress(host)) {
    throw new Error(`${PRIVATE_HOST_BLOCKED_PREFIX} address: ${host}`);
  }
  if (!net.isIP(host)) {
    let records: Array<{ address: string; family: number }>;
    try {
      records = await dns.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new Error(`Cannot resolve host: ${host}`);
    }
    if (!records.length) throw new Error(`Cannot resolve host: ${host}`);
    for (const record of records) {
      if (isPrivateAddress(record.address)) {
        throw new Error(`${PRIVATE_HOST_BLOCKED_PREFIX} address: ${host}`);
      }
    }
  }
  return parsed.href;
}

const MAX_BODY_BYTES = 1024 * 1024;
const defaultSleep = (ms: number): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function timingSafeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  try {
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

export class BrowserBridge {
  private readonly browser: BrowserBridgeBrowser;
  private readonly search: BrowserBridgeSearch;
  private readonly log?: (message: string) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly token: string;
  private readonly allowPrivateHosts: boolean;
  private server: http.Server | null = null;
  private url = "";
  private started = false;

  constructor(options: BrowserBridgeOptions) {
    this.browser = options.browser;
    this.search = options.search;
    this.log = options.log;
    this.sleep = options.sleep || defaultSleep;
    this.token = options.token || crypto.randomBytes(24).toString("hex");
    this.allowPrivateHosts = options.allowPrivateHosts === true || process.env.PI_NOOK_BROWSER_ALLOW_PRIVATE === "1";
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

  private readBody(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<any> {
    return new Promise((resolve, reject) => {
      let total = 0;
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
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
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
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
    const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
    const pathname = url.pathname;
    const method = String(req.method || "GET").toUpperCase();
    const query = Object.fromEntries(url.searchParams);
    try {
      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pi-nook-browser" });
        return;
      }
      if (method === "GET" && pathname === "/state") {
        sendJson(res, 200, { ok: true, state: this.browser.getState?.() || { tabs: this.browser.tabsList() } });
        return;
      }
      if (method === "GET" && pathname === "/tabs") {
        sendJson(res, 200, { ok: true, tabs: this.browser.tabsList() });
        return;
      }
      if (method === "POST" && pathname === "/tab/new") {
        const body = await this.readBody(req);
        let safeUrl: string | undefined;
        if (body.url) {
          try {
            safeUrl = await validateAgentBrowserUrl(String(body.url), { allowPrivateHosts: this.allowPrivateHosts });
          } catch (error) {
            sendJson(res, 400, { ok: false, error: errorMessage(error) });
            return;
          }
        }
        const tab = await this.browser.createTab({ url: safeUrl, activate: body.activate !== false });
        sendJson(res, 200, { ok: true, tab });
        return;
      }
      if (method === "POST" && pathname === "/tab/activate") {
        const body = await this.readBody(req);
        const tab = await this.browser.activateTab(String(body.tabId || ""));
        sendJson(res, 200, { ok: true, tab });
        return;
      }
      if (method === "POST" && pathname === "/tab/close") {
        const body = await this.readBody(req);
        await this.browser.closeTab(String(body.tabId || ""));
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === "POST" && pathname === "/open") {
        const body = await this.readBody(req);
        const targetUrl = String(body.url || "").trim();
        if (!targetUrl) {
          sendJson(res, 400, { ok: false, error: "url is required" });
          return;
        }
        let safeUrl: string;
        try {
          safeUrl = await validateAgentBrowserUrl(targetUrl, { allowPrivateHosts: this.allowPrivateHosts });
        } catch (error) {
          sendJson(res, 400, { ok: false, error: errorMessage(error) });
          return;
        }
        const tab = await this.browser.openUrl(safeUrl, { newTab: Boolean(body.newTab) });
        let snapshot: any = null;
        try {
          snapshot = await this.browser.snapshot(tab?.id);
        } catch {}
        sendJson(res, 200, { ok: true, tab, snapshot });
        return;
      }
      if (method === "POST" && pathname === "/search") {
        const body = await this.readBody(req);
        const query = String(body.query || "").trim();
        if (!query) {
          sendJson(res, 400, { ok: false, error: "query is required" });
          return;
        }
        const result = await this.search.query(query, {
          limit: body.limit ? Number(body.limit) : undefined,
          provider: body.provider ? String(body.provider) : undefined,
        });
        sendJson(res, 200, { ok: result.ok, ...result });
        return;
      }
      if (method === "GET" && pathname === "/snapshot") {
        const snapshot = await this.browser.snapshot(query.tabId || null);
        sendJson(res, 200, { ok: true, snapshot });
        return;
      }
      if (method === "POST" && pathname === "/click") {
        const body = await this.readBody(req);
        const result = await this.browser.click(String(body.ref || ""), body.tabId ? String(body.tabId) : null);
        await this.sleep(140);
        let snapshot: any = null;
        try {
          snapshot = await this.browser.snapshot(body.tabId ? String(body.tabId) : null);
        } catch {}
        sendJson(res, 200, { ok: true, result, snapshot });
        return;
      }
      if (method === "POST" && pathname === "/type") {
        const body = await this.readBody(req);
        const result = await this.browser.type(
          String(body.ref || ""),
          String(body.text ?? ""),
          { clear: Boolean(body.clear), submit: Boolean(body.submit) },
          body.tabId ? String(body.tabId) : null,
        );
        await this.sleep(80);
        let snapshot: any = null;
        try {
          snapshot = await this.browser.snapshot(body.tabId ? String(body.tabId) : null);
        } catch {}
        sendJson(res, 200, { ok: true, result, snapshot });
        return;
      }
      if (method === "POST" && pathname === "/press") {
        const body = await this.readBody(req);
        const result = await this.browser.press(String(body.key || ""), body.tabId ? String(body.tabId) : null);
        await this.sleep(80);
        let snapshot: any = null;
        try {
          snapshot = await this.browser.snapshot(body.tabId ? String(body.tabId) : null);
        } catch {}
        sendJson(res, 200, { ok: true, result, snapshot });
        return;
      }
      if (method === "POST" && pathname === "/scroll") {
        const body = await this.readBody(req);
        const result = await this.browser.scroll(
          {
            direction: body.direction ? String(body.direction) : undefined,
            deltaX: body.deltaX !== undefined ? Number(body.deltaX) : undefined,
            deltaY: body.deltaY !== undefined ? Number(body.deltaY) : undefined,
            amount: body.amount !== undefined ? Number(body.amount) : undefined,
          },
          body.tabId ? String(body.tabId) : null,
        );
        sendJson(res, 200, { ok: true, result });
        return;
      }
      if (method === "POST" && pathname === "/wait") {
        const body = await this.readBody(req);
        const result = await this.browser.waitFor(
          {
            selector: body.selector ? String(body.selector) : undefined,
            text: body.text ? String(body.text) : undefined,
            ms: body.ms !== undefined ? Number(body.ms) : undefined,
            timeoutMs: body.timeoutMs !== undefined ? Number(body.timeoutMs) : undefined,
          },
          body.tabId ? String(body.tabId) : null,
        );
        sendJson(res, 200, { ok: true, result });
        return;
      }
      if (method === "POST" && pathname === "/screenshot") {
        const body = await this.readBody(req);
        const result = await this.browser.screenshot(body.tabId ? String(body.tabId) : null);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && pathname === "/vision/diff") {
        const body = await this.readBody(req, 16 * 1024 * 1024);
        const before = typeof body.beforePngBase64 === "string" ? body.beforePngBase64 : "";
        const after = typeof body.afterPngBase64 === "string" ? body.afterPngBase64 : "";
        if (!before || !after) {
          sendJson(res, 400, { ok: false, error: "beforePngBase64 and afterPngBase64 are required" });
          return;
        }
        let beforeBuf: Buffer;
        let afterBuf: Buffer;
        try {
          beforeBuf = Buffer.from(before, "base64");
          afterBuf = Buffer.from(after, "base64");
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid base64 screenshot data" });
          return;
        }
        if (beforeBuf.length > 12 * 1024 * 1024 || afterBuf.length > 12 * 1024 * 1024) {
          sendJson(res, 413, { ok: false, error: "Screenshot too large for Vision diff (max 12 MB per image)" });
          return;
        }
        const result = comparePngBuffers(beforeBuf, afterBuf, {
          threshold: Number(body.threshold) || 24,
          includeDiffImage: body.includeDiffImage !== false,
        });
        sendJson(res, 200, result);
        return;
      }
      if (method === "POST" && pathname === "/extract") {
        const body = await this.readBody(req);
        const result = await this.browser.extract(body.tabId ? String(body.tabId) : null);
        const maxChars = Math.max(2000, Math.min(200_000, Number(body.maxChars) || 24_000));
        const trimmed = {
          ...result,
          markdown: String(result.markdown || "").slice(0, maxChars),
          text: String(result.text || "").slice(0, maxChars),
          truncated: Boolean(result.truncated) || String(result.markdown || "").length > maxChars,
        };
        sendJson(res, 200, { ok: true, ...trimmed });
        return;
      }
      if (method === "GET" && pathname === "/console") {
        const entries = this.browser.consoleEntries(query.tabId || null, {
          level: query.level || undefined,
          limit: query.limit ? Number(query.limit) : undefined,
        });
        sendJson(res, 200, { ok: true, entries });
        return;
      }
      if (method === "GET" && pathname === "/network") {
        const entries = this.browser.networkEntries(query.tabId || null, {
          limit: query.limit ? Number(query.limit) : undefined,
          filter: query.filter || undefined,
        });
        sendJson(res, 200, { ok: true, entries });
        return;
      }
      if (method === "POST" && pathname === "/back") {
        const body = await this.readBody(req);
        const tab = await this.browser.goBack(body.tabId ? String(body.tabId) : null);
        sendJson(res, 200, { ok: true, tab });
        return;
      }
      if (method === "POST" && pathname === "/forward") {
        const body = await this.readBody(req);
        const tab = await this.browser.goForward(body.tabId ? String(body.tabId) : null);
        sendJson(res, 200, { ok: true, tab });
        return;
      }
      if (method === "POST" && pathname === "/reload") {
        const body = await this.readBody(req);
        const tab = await this.browser.reload(body.tabId ? String(body.tabId) : null);
        sendJson(res, 200, { ok: true, tab });
        return;
      }
      sendJson(res, 404, { ok: false, error: `Unknown browser bridge route: ${method} ${pathname}` });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: errorMessage(error) });
    }
  }

  start(): Promise<{ url: string; token: string }> {
    if (this.started) return Promise.resolve({ url: this.url, token: this.token });
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch((error) => {
          this.log?.(`bridge handler failed: ${errorMessage(error)}`);
          sendJson(res, 500, { ok: false, error: "Internal bridge error" });
        });
      });
      server.on("error", (error) => reject(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        this.server = server;
        this.url = `http://127.0.0.1:${port}`;
        this.started = true;
        this.log?.(`browser bridge listening on ${this.url}`);
        resolve({ url: this.url, token: this.token });
      });
    });
  }

  stop(): void {
    if (this.server) {
      try {
        this.server.close();
      } catch {}
      this.server = null;
    }
    this.started = false;
  }
}
