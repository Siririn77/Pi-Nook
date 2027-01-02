/**
 * Embedded Chromium browser manager for Pi Nook.
 *
 * - Lazy WebContentsView per tab (max 8), attached to the main window only for
 *   the active tab; bounds/layout are driven by the renderer placeholder.
 * - Sandboxed, context-isolated, no Node integration; http(s) navigation only;
 *   window.open opens a new tab; permissions denied by default; downloads are
 *   opt-in; invalid certificates rejected.
 * - Stealth profile (realistic Chrome UA, webdriver/window.chrome patches,
 *   WebRTC non-proxied UDP disabled), optional proxy/locale/timezone.
 * - CDP debugger used for console/network buffers and real input events
 *   (mousePressed/Released, insertText, key events) for the agent bridge.
 * - History persisted in <agentDir>/browser.db (SQLite WAL + FTS5).
 */
import { app, BrowserWindow, WebContentsView } from "electron";
import type { NativeImage } from "electron";
import { DatabaseSync } from "node:sqlite";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { validateAgentBrowserUrl } from "./browser-bridge.ts";
import { isPrivateAddress, scrapePage, extractReadable } from "./scrape.ts";
import {
  cancelElementPickerScript,
  isPngBuffer,
  pickBrowserElement,
  pngDimensions,
  type VisualBrowserPickResult,
} from "./visual-context.ts";

export const MAX_BROWSER_TABS = 8;
export const BROWSER_UA_VERSION = "136.0.0.0";
const MAX_NETWORK_ENTRIES = 200;
const MAX_CONSOLE_ENTRIES = 500;

export interface BrowserSettings {
  homepage: string;
  searchProvider: string;
  profile: string;
  stealth: boolean;
  proxy: string;
  locale: string;
  timezone: string;
  downloads: boolean;
}

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  homepage: "",
  searchProvider: "auto",
  profile: "default",
  stealth: true,
  proxy: "",
  locale: "en-US",
  timezone: "",
  downloads: false,
};

export interface BrowserTabInfo {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  createdAt: number;
  error: string | null;
  isActive: boolean;
}

export interface BrowserBounds {
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserState {
  tabs: BrowserTabInfo[];
  activeTabId: string | null;
  viewVisible: boolean;
  bounds: BrowserBounds | null;
  settings: BrowserSettings;
}

export interface BrowserHistoryEntry {
  id: number;
  url: string;
  title: string;
  visitedAt: number;
  domain: string;
}

export interface BrowserConsoleEntry {
  id: number;
  tabId: string;
  level: string;
  text: string;
  timestamp: number;
  url: string;
}

export interface BrowserNetworkEntry {
  id: number;
  tabId: string;
  requestId: string;
  method: string;
  url: string;
  status: number | null;
  type: string;
  mimeType: string;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
}

export interface BrowserSnapshotElement {
  ref: string;
  tag: string;
  role: string;
  name: string;
  value?: string;
  type?: string;
  placeholder?: string;
  href?: string;
  checked?: boolean;
  disabled?: boolean;
}

export interface BrowserSnapshot {
  tabId: string;
  title: string;
  url: string;
  text: string;
  elements: BrowserSnapshotElement[];
  truncated: boolean;
}

export interface BrowserClickResult {
  ok: boolean;
  ref: string;
  tabId: string;
  url: string;
  title: string;
}

export interface BrowserTypeResult {
  ok: boolean;
  ref: string;
  tabId: string;
  url: string;
  title: string;
}

export interface BrowserWaitResult {
  ok: boolean;
  matched: boolean;
  waitedMs: number;
  tabId: string;
  url: string;
  title: string;
}

export interface BrowserScreenshotResult {
  tabId: string;
  data: string;
  mimeType: "image/png";
  width: number;
  height: number;
  url: string;
  title: string;
}

export interface BrowserExtractResult {
  tabId: string;
  url: string;
  title: string;
  byline: string;
  excerpt: string;
  markdown: string;
  text: string;
  links: Array<{ text: string; url: string }>;
  truncated: boolean;
  source: "page" | "scrape";
}

export interface BrowserManagerOptions {
  agentDir: string;
  onState?: (state: BrowserState) => void;
  onOpenRequested?: () => void;
  log?: (message: string) => void;
  /** Explicit opt-in for private/loopback hosts (defaults to PI_NOOK_BROWSER_ALLOW_PRIVATE=1). */
  allowPrivateHosts?: boolean;
}

interface TabRecord {
  id: string;
  view: WebContentsView;
  title: string;
  url: string;
  loading: boolean;
  error: string | null;
  createdAt: number;
  zoom: number;
  lastVisitAt: number;
  debuggerAttached: boolean;
  attachedToWindow: boolean;
  console: BrowserConsoleEntry[];
  network: BrowserNetworkEntry[];
  networkByRequest: Map<string, BrowserNetworkEntry>;
  refs: Map<string, string>;
  navigationSeq: number;
}

let tabCounter = 0;
let entryCounter = 0;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

const DEFAULT_SCREENSHOT_VIEWPORT = { width: 800, height: 600 };
const MAX_SCREENSHOT_VIEWPORT = 10_000;
const SCREENSHOT_CDP_TIMEOUT_MS = 5_000;
const SCREENSHOT_NATIVE_TIMEOUT_MS = 5_000;
const SCREENSHOT_VIEWPORT_TIMEOUT_MS = 4_000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function normalizeScreenshotViewport(raw: unknown): { width: number; height: number } {
  const record = raw && typeof raw === "object" ? (raw as { width?: unknown; height?: unknown }) : {};
  const dimension = (value: unknown, fallback: number): number => {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return fallback;
    return Math.max(1, Math.min(MAX_SCREENSHOT_VIEWPORT, Math.round(num)));
  };
  return {
    width: dimension(record.width, DEFAULT_SCREENSHOT_VIEWPORT.width),
    height: dimension(record.height, DEFAULT_SCREENSHOT_VIEWPORT.height),
  };
}

function screenshotPngFromBase64(raw: unknown): Buffer | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const png = Buffer.from(raw, "base64");
    if (png.length <= 100 || !isPngBuffer(png)) return null;
    return png;
  } catch {
    return null;
  }
}

function navigationErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return /^Blocked navigation/i.test(text) ? text : `Blocked navigation: ${text.slice(0, 160)}`;
}

function isSynchronouslyBlockedNavigation(rawUrl: string, allowPrivateHosts: boolean): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;
    if (parsed.username || parsed.password) return true;
    if (allowPrivateHosts) return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
    return isPrivateAddress(host);
  } catch {
    return true;
  }
}

function sanitizeProfile(profile: unknown): string {
  const raw = String(profile ?? "default").trim().toLowerCase();
  if (!raw || raw === "default") return "default";
  const cleaned = raw.replace(/[^a-z0-9_-]+/g, "-").slice(0, 32);
  return cleaned || "default";
}

function partitionForProfile(profile: string): string {
  const safe = sanitizeProfile(profile);
  return safe === "default" ? "persist:pinook-browser" : `persist:pinook-browser-${safe}`;
}

function defaultStealthUserAgent(): string {
  const chrome = String(process.versions.chrome || BROWSER_UA_VERSION);
  const major = chrome.split(".")[0] || "136";
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function browserSettingsPath(agentDir: string): string {
  return path.join(agentDir, "browser-settings.json");
}

export function loadBrowserSettings(agentDir: string): BrowserSettings {
  const file = browserSettingsPath(agentDir);
  if (!existsSync(file)) return { ...DEFAULT_BROWSER_SETTINGS };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_BROWSER_SETTINGS };
    const settings = { ...DEFAULT_BROWSER_SETTINGS };
    if (typeof parsed.homepage === "string") settings.homepage = parsed.homepage.trim().slice(0, 2048);
    if (typeof parsed.searchProvider === "string") settings.searchProvider = parsed.searchProvider.trim() || "auto";
    settings.profile = sanitizeProfile(parsed.profile);
    if (typeof parsed.stealth === "boolean") settings.stealth = parsed.stealth;
    if (typeof parsed.proxy === "string") settings.proxy = parsed.proxy.trim().slice(0, 1024);
    if (typeof parsed.locale === "string") settings.locale = parsed.locale.trim().slice(0, 64) || "en-US";
    if (typeof parsed.timezone === "string") settings.timezone = parsed.timezone.trim().slice(0, 96);
    if (typeof parsed.downloads === "boolean") settings.downloads = parsed.downloads;
    return settings;
  } catch {
    return { ...DEFAULT_BROWSER_SETTINGS };
  }
}

export function saveBrowserSettings(agentDir: string, settings: BrowserSettings): void {
  const file = browserSettingsPath(agentDir);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {}
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {}
}

export function normalizeBrowserUrl(input: string): string {
  const raw = String(input ?? "").trim();
  if (!raw) throw new Error("Empty URL");
  if (raw === "about:blank") return raw;
  let candidate = raw;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    // Looks like a host/path without a scheme; default to https.
    if (/\s/.test(candidate)) throw new Error("Invalid URL");
    candidate = `https://${candidate}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Invalid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "about:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  if (parsed.protocol === "about:" && parsed.href !== "about:blank") {
    throw new Error("Unsupported about: URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with credentials are not allowed");
  }
  return parsed.href;
}

export function looksLikeBrowserUrl(input: string): boolean {
  const raw = String(input ?? "").trim();
  if (!raw || /\s/.test(raw)) return false;
  if (/^https?:\/\//i.test(raw)) return true;
  if (/^about:blank$/i.test(raw)) return true;
  return /^(?:localhost|\[[0-9a-f:]+\]|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#].*)?$/i.test(raw);
}

const STEALTH_SCRIPT = `
(() => {
  try {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => undefined, configurable: true });
  } catch {}
  try {
    if (!window.chrome) {
      Object.defineProperty(window, 'chrome', {
        value: { runtime: {}, loadTimes: () => ({}), csi: () => ({}) },
        writable: true,
        configurable: true,
      });
    }
  } catch {}
  try {
    const langs = Array.isArray(navigator.languages) && navigator.languages.length ? navigator.languages : ['en-US', 'en'];
    Object.defineProperty(Navigator.prototype, 'languages', { get: () => langs, configurable: true });
    Object.defineProperty(Navigator.prototype, 'plugins', {
      get: () => [
        { name: 'PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
        { name: 'Chrome PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
        { name: 'Chromium PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
      ],
      configurable: true,
    });
  } catch {}
})();
`;

function formatHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function ftsQueryForHistory(query: string): string {
  const tokens = String(query || "")
    .replace(/["'()*:^~{}[\]!+\-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 8);
  if (tokens.length === 0) return "";
  return tokens
    .map((token, index) => {
      const escaped = token.replace(/"/g, '""');
      return index === tokens.length - 1 ? `"${escaped}"*` : `"${escaped}"`;
    })
    .join(" AND ");
}

export class BrowserManager {
  private readonly agentDir: string;
  private readonly onState?: (state: BrowserState) => void;
  private readonly onOpenRequested?: () => void;
  private readonly log?: (message: string) => void;
  private readonly allowPrivateHosts: boolean;
  private window: BrowserWindow | null = null;
  private windowResizeHandler: (() => void) | null = null;
  private tabs = new Map<string, TabRecord>();
  private activeTabId: string | null = null;
  private settings: BrowserSettings;
  private layout: BrowserBounds | null = null;
  private viewVisible = false;
  private db: DatabaseSync | null = null;
  private settingsApplied = new Set<string>();
  private pendingLayoutResolve: (() => void) | null = null;
  private stopped = false;
  private readonly certificateHandler: (...args: any[]) => void;
  private stateEmitTimer: NodeJS.Timeout | null = null;

  constructor(options: BrowserManagerOptions) {
    this.agentDir = options.agentDir;
    this.onState = options.onState;
    this.onOpenRequested = options.onOpenRequested;
    this.log = options.log;
    this.allowPrivateHosts = options.allowPrivateHosts === true || process.env.PI_NOOK_BROWSER_ALLOW_PRIVATE === "1";
    this.settings = loadBrowserSettings(options.agentDir);
    this.openHistoryDb();
    this.certificateHandler = (event: any, webContents: any, _url: string, _error: string, _cert: any, callback: (ok: boolean) => void) => {
      const isBrowserContents = [...this.tabs.values()].some((tab) => tab.view.webContents === webContents);
      if (!isBrowserContents) return;
      event.preventDefault();
      callback(false);
    };
    try {
      app.on("certificate-error", this.certificateHandler);
    } catch {}
  }

  // ---------- history SQLite ----------

  private openHistoryDb(): void {
    try {
      const dbPath = path.join(this.agentDir, "browser.db");
      mkdirSync(path.dirname(dbPath), { recursive: true });
      const db = new DatabaseSync(dbPath);
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA busy_timeout = 5000;");
      db.exec("PRAGMA synchronous = NORMAL;");
      db.exec(`
        CREATE TABLE IF NOT EXISTS visits (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          url TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          domain TEXT NOT NULL DEFAULT '',
          visited_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_browser_visits_time ON visits(visited_at DESC);
        CREATE INDEX IF NOT EXISTS idx_browser_visits_url ON visits(url);
        CREATE VIRTUAL TABLE IF NOT EXISTS visits_fts USING fts5(
          url,
          title,
          content='visits',
          content_rowid='id',
          tokenize='unicode61'
        );
        CREATE TRIGGER IF NOT EXISTS visits_ai AFTER INSERT ON visits BEGIN
          INSERT INTO visits_fts(rowid, url, title) VALUES (new.id, new.url, new.title);
        END;
        CREATE TRIGGER IF NOT EXISTS visits_ad AFTER DELETE ON visits BEGIN
          INSERT INTO visits_fts(visits_fts, rowid, url, title) VALUES('delete', old.id, old.url, old.title);
        END;
        CREATE TRIGGER IF NOT EXISTS visits_au AFTER UPDATE ON visits BEGIN
          INSERT INTO visits_fts(visits_fts, rowid, url, title) VALUES('delete', old.id, old.url, old.title);
          INSERT INTO visits_fts(rowid, url, title) VALUES (new.id, new.url, new.title);
        END;
      `);
      this.db = db;
    } catch (error) {
      this.log?.(`history db unavailable: ${error instanceof Error ? error.message : String(error)}`);
      this.db = null;
    }
  }

  private recordVisit(url: string, title: string): void {
    if (!this.db) return;
    if (!/^https?:\/\//i.test(url)) return;
    const now = Date.now();
    try {
      const last = this.db.prepare("SELECT id, url, visited_at FROM visits ORDER BY visited_at DESC LIMIT 1").get() as any;
      if (last && last.url === url && now - Number(last.visited_at) < 5000) {
        this.db.prepare("UPDATE visits SET title = ?, visited_at = ? WHERE id = ?").run(title || "", now, last.id);
        return;
      }
      this.db
        .prepare("INSERT INTO visits(url, title, domain, visited_at) VALUES (?, ?, ?, ?)")
        .run(url, title || "", formatHost(url), now);
    } catch (error) {
      this.log?.(`history write failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  history(query = "", limit = 10): BrowserHistoryEntry[] {
    if (!this.db) return [];
    const max = clamp(Number(limit) || 10, 1, 50);
    const q = String(query || "").trim();
    try {
      if (!q) {
        const rows = this.db
          .prepare("SELECT id, url, title, visited_at AS visitedAt, domain FROM visits ORDER BY visited_at DESC LIMIT ?")
          .all(max) as any[];
        return rows.map((row) => ({
          id: Number(row.id),
          url: String(row.url),
          title: String(row.title || ""),
          visitedAt: Number(row.visitedAt),
          domain: String(row.domain || ""),
        }));
      }
      const match = ftsQueryForHistory(q);
      if (match) {
        try {
          const rows = this.db
            .prepare(
              `SELECT v.id AS id, v.url AS url, v.title AS title, v.visited_at AS visitedAt, v.domain AS domain
               FROM visits_fts f JOIN visits v ON v.id = f.rowid
               WHERE visits_fts MATCH ?
               ORDER BY v.visited_at DESC LIMIT ?`,
            )
            .all(match, max) as any[];
          if (rows.length > 0) {
            return rows.map((row) => ({
              id: Number(row.id),
              url: String(row.url),
              title: String(row.title || ""),
              visitedAt: Number(row.visitedAt),
              domain: String(row.domain || ""),
            }));
          }
        } catch {}
      }
      const like = `%${q.replace(/[%_]/g, (ch) => `\\${ch}`)}%`;
      const rows = this.db
        .prepare(
          `SELECT id, url, title, visited_at AS visitedAt, domain FROM visits
           WHERE url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\'
           ORDER BY visited_at DESC LIMIT ?`,
        )
        .all(like, like, max) as any[];
      return rows.map((row) => ({
        id: Number(row.id),
        url: String(row.url),
        title: String(row.title || ""),
        visitedAt: Number(row.visitedAt),
        domain: String(row.domain || ""),
      }));
    } catch {
      return [];
    }
  }

  clearHistory(): void {
    try {
      this.db?.exec("DELETE FROM visits");
    } catch {}
  }

  // ---------- settings ----------

  getSettings(): BrowserSettings {
    return { ...this.settings };
  }

  updateSettings(patch: Partial<BrowserSettings>): BrowserSettings {
    const next: BrowserSettings = { ...this.settings };
    if (typeof patch.homepage === "string") next.homepage = patch.homepage.trim().slice(0, 2048);
    if (typeof patch.searchProvider === "string") next.searchProvider = patch.searchProvider.trim() || "auto";
    if (typeof patch.profile === "string") next.profile = sanitizeProfile(patch.profile);
    if (typeof patch.stealth === "boolean") next.stealth = patch.stealth;
    if (typeof patch.proxy === "string") next.proxy = patch.proxy.trim().slice(0, 1024);
    if (typeof patch.locale === "string") next.locale = patch.locale.trim().slice(0, 64) || "en-US";
    if (typeof patch.timezone === "string") next.timezone = patch.timezone.trim().slice(0, 96);
    if (typeof patch.downloads === "boolean") next.downloads = patch.downloads;
    this.settings = next;
    try {
      saveBrowserSettings(this.agentDir, next);
    } catch (error) {
      this.log?.(`settings save failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.applySettingsToExistingTabs();
    this.emitState();
    return { ...this.settings };
  }

  private applySettingsToExistingTabs(): void {
    const sessions = new Set<any>();
    for (const tab of this.tabs.values()) {
      try {
        const wc = tab.view.webContents;
        sessions.add(wc.session);
        wc.setUserAgent(this.settings.stealth ? defaultStealthUserAgent() : "");
        try {
          if (this.settings.stealth) (wc as any).setWebRTCIPHandlingPolicy?.("disable_non_proxied_udp");
          else (wc as any).setWebRTCIPHandlingPolicy?.("default");
        } catch {}
        void this.sendCdp(tab, "Emulation.setTimezoneOverride", { timezoneId: this.settings.timezone || "" }).catch(() => {});
        if (this.settings.locale) {
          void this.sendCdp(tab, "Emulation.setLocaleOverride", { locale: this.settings.locale }).catch(() => {});
        }
      } catch {}
    }
    for (const session of sessions) {
      try {
        if (this.settings.proxy) void session.setProxy({ proxyRules: this.settings.proxy }).catch(() => {});
        else void session.setProxy({ mode: "direct" }).catch(() => {});
      } catch {}
    }
  }

  // ---------- window / layout ----------

  attachWindow(window: BrowserWindow): void {
    if (this.windowResizeHandler && this.window) {
      try {
        this.window.removeListener("resize", this.windowResizeHandler);
      } catch {}
      this.windowResizeHandler = null;
    }
    this.window = window;
    const onResize = () => {
      if (this.layout && this.layout.visible && !this.layoutFromRenderer) {
        this.layout = this.fallbackLayout();
        this.applyActiveViewLayout();
      }
    };
    this.windowResizeHandler = onResize;
    window.on("resize", onResize);
  }

  private layoutFromRenderer = false;

  private fallbackLayout(): BrowserBounds {
    let width = 1440;
    let height = 920;
    try {
      if (this.window && !this.window.isDestroyed()) {
        const [w, h] = this.window.getContentSize();
        width = w;
        height = h;
      }
    } catch {}
    const browserWidth = Math.max(320, Math.min(720, Math.round(width * 0.42)));
    return { visible: true, x: width - browserWidth, y: 0, width: browserWidth, height };
  }

  setLayout(layout: BrowserBounds | null): void {
    if (!layout) {
      this.layout = { visible: false, x: 0, y: 0, width: 1, height: 1 };
      this.viewVisible = false;
      this.layoutFromRenderer = false;
    } else {
      this.layoutFromRenderer = true;
      this.layout = {
        visible: Boolean(layout.visible),
        x: Math.round(Number(layout.x) || 0),
        y: Math.round(Number(layout.y) || 0),
        width: Math.max(1, Math.round(Number(layout.width) || 1)),
        height: Math.max(1, Math.round(Number(layout.height) || 1)),
      };
      this.viewVisible = this.layout.visible;
    }
    this.applyActiveViewLayout();
    if (this.pendingLayoutResolve) {
      const resolve = this.pendingLayoutResolve;
      this.pendingLayoutResolve = null;
      resolve();
    }
    this.emitState();
  }

  private applyActiveViewLayout(): void {
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (!active || !this.window || this.window.isDestroyed()) {
      this.viewVisible = false;
      return;
    }
    const layout = this.layout;
    if (!layout) {
      active.view.setVisible(false);
      this.viewVisible = false;
      return;
    }
    try {
      active.view.setBounds({ x: layout.x, y: layout.y, width: layout.width, height: layout.height });
      active.view.setBorderRadius(10);
      active.view.setVisible(Boolean(layout.visible));
      this.viewVisible = Boolean(layout.visible);
    } catch {
      this.viewVisible = false;
    }
  }

  private attachActiveView(): void {
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (!active || !this.window || this.window.isDestroyed()) return;
    for (const tab of this.tabs.values()) {
      if (tab.attachedToWindow && tab.id !== active.id) {
        try {
          this.window.contentView.removeChildView(tab.view);
        } catch {}
        tab.attachedToWindow = false;
      }
    }
    if (!active.attachedToWindow) {
      try {
        this.window.contentView.addChildView(active.view);
        active.attachedToWindow = true;
      } catch (error) {
        this.log?.(`attach view failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (this.layout && this.layout.visible) this.applyActiveViewLayout();
    else {
      try {
        active.view.setVisible(false);
      } catch {}
    }
  }

  private ensureShown(timeoutMs = 1600): Promise<void> {
    if (this.layout && this.layout.visible && this.layoutFromRenderer) {
      this.applyActiveViewLayout();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (this.pendingLayoutResolve === done) this.pendingLayoutResolve = null;
        resolve();
      };
      this.pendingLayoutResolve = done;
      try {
        this.onOpenRequested?.();
      } catch {}
      setTimeout(() => {
        if (settled) return;
        if (!this.layout || !this.layout.visible || !this.layoutFromRenderer) {
          this.layout = this.fallbackLayout();
          this.applyActiveViewLayout();
        }
        done();
      }, timeoutMs);
    });
  }

  // ---------- state ----------

  private tabInfo(tab: TabRecord): BrowserTabInfo {
    let canGoBack = false;
    let canGoForward = false;
    try {
      const history = (tab.view.webContents as any).navigationHistory;
      canGoBack = Boolean(history?.canGoBack?.());
      canGoForward = Boolean(history?.canGoForward?.());
    } catch {}
    return {
      id: tab.id,
      title: tab.title || "New tab",
      url: tab.url,
      loading: tab.loading,
      canGoBack,
      canGoForward,
      zoom: tab.zoom,
      createdAt: tab.createdAt,
      error: tab.error,
      isActive: tab.id === this.activeTabId,
    };
  }

  getState(): BrowserState {
    return {
      tabs: [...this.tabs.values()].map((tab) => this.tabInfo(tab)),
      activeTabId: this.activeTabId,
      viewVisible: this.viewVisible,
      bounds: this.layout ? { ...this.layout } : null,
      settings: { ...this.settings },
    };
  }

  private emitState(): void {
    if (!this.onState) return;
    if (this.stateEmitTimer) return;
    this.stateEmitTimer = setTimeout(() => {
      this.stateEmitTimer = null;
      try {
        this.onState?.(this.getState());
      } catch {}
    }, 30);
  }

  private emitStateNow(): void {
    if (this.stateEmitTimer) {
      clearTimeout(this.stateEmitTimer);
      this.stateEmitTimer = null;
    }
    try {
      this.onState?.(this.getState());
    } catch {}
  }

  // ---------- session / tabs ----------

  private ensureSessionSettings(session: any, partition: string): void {
    if (this.settingsApplied.has(partition)) return;
    try {
      session.setPermissionRequestHandler((_wc: any, _permission: string, callback: (granted: boolean) => void) => callback(false));
      session.setPermissionCheckHandler?.(() => false);
      // Validate frame navigations (including subframes, whose redirects cannot be
      // resumed after async validation in will-navigate/will-redirect) before the
      // request is sent, using the same SSRF + DNS policy as the agent bridge.
      try {
        session.webRequest?.onBeforeRequest?.(
          { urls: ["<all_urls>"], types: ["mainFrame", "subFrame"] },
          (details: any, callback: (response: { cancel?: boolean }) => void) => {
            const target = String(details?.url || "");
            if (target === "about:blank") {
              callback({});
              return;
            }
            if (!/^https?:\/\//i.test(target)) {
              callback({ cancel: true });
              this.recordBlockedNavigation(
                typeof details?.webContentsId === "number" ? details.webContentsId : undefined,
                `Blocked navigation: ${target.slice(0, 80)}`,
              );
              return;
            }
            void this.validateNavigationUrl(target).then(
              () => callback({}),
              (error) => {
                callback({ cancel: true });
                this.recordBlockedNavigation(
                  typeof details?.webContentsId === "number" ? details.webContentsId : undefined,
                  navigationErrorMessage(error),
                );
              },
            );
          },
        );
      } catch {}
      session.on("will-download", (event: any, item: any) => {
        if (!this.settings.downloads) {
          event.preventDefault();
          return;
        }
        try {
          const downloadsDir = app.getPath("downloads");
          item.setSavePath(path.join(downloadsDir, String(item.getFilename() || "download")));
        } catch {
          event.preventDefault();
        }
      });
      const proxy = this.settings.proxy;
      if (proxy) {
        void session.setProxy({ proxyRules: proxy }).catch(() => {});
      } else {
        void session.setProxy({ mode: "direct" }).catch(() => {});
      }
      this.settingsApplied.add(partition);
    } catch (error) {
      this.log?.(`session settings failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async attachDebugger(tab: TabRecord): Promise<void> {
    if (tab.debuggerAttached) return;
    const wc = tab.view.webContents;
    try {
      wc.debugger.attach("1.3");
      tab.debuggerAttached = true;
    } catch (error) {
      this.log?.(`debugger attach failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    wc.debugger.on("message", (_event: any, method: string, params: any) => {
      this.onDebuggerMessage(tab, method, params);
    });
    wc.debugger.on("detach", () => {
      tab.debuggerAttached = false;
    });
    const commands: Array<[string, any?]> = [
      ["Runtime.enable"],
      ["Log.enable"],
      ["Network.enable", { maxTotalBufferSize: 2_000_000, maxResourceBufferSize: 1_000_000 }],
      ["Page.enable"],
    ];
    const sendWithTimeout = async (method: string, params?: any, timeoutMs = 1500): Promise<void> => {
      let timer: NodeJS.Timeout | null = null;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
        });
        await Promise.race([wc.debugger.sendCommand(method, params), timeout]);
      } catch (error) {
        this.log?.(`debugger ${method} failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    for (const [method, params] of commands) {
      await sendWithTimeout(method, params);
    }
    if (this.settings.stealth) {
      await sendWithTimeout("Page.addScriptToEvaluateOnNewDocument", { source: STEALTH_SCRIPT }, 2000);
    }
    if (this.settings.locale) {
      await sendWithTimeout("Emulation.setLocaleOverride", { locale: this.settings.locale });
    }
    if (this.settings.timezone) {
      await sendWithTimeout("Emulation.setTimezoneOverride", { timezoneId: this.settings.timezone });
    }
  }

  private async sendCdp(tab: TabRecord, method: string, params: Record<string, unknown> = {}, timeoutMs = 8000): Promise<any> {
    if (!tab.debuggerAttached) await this.attachDebugger(tab);
    const wc = tab.view.webContents;
    if (!tab.debuggerAttached) throw new Error("Browser debugger is not attached");
    let timer: NodeJS.Timeout | null = null;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`CDP ${method} timed out`)), timeoutMs);
      });
      return await Promise.race([wc.debugger.sendCommand(method, params), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private onDebuggerMessage(tab: TabRecord, method: string, params: any): void {
    if (method === "Runtime.consoleAPICalled") {
      const level = String(params?.type || "log");
      const text = (Array.isArray(params?.args) ? params.args : [])
        .map((arg: any) => (arg?.value !== undefined ? String(arg.value) : arg?.description !== undefined ? String(arg.description) : arg?.type || ""))
        .join(" ")
        .slice(0, 2000);
      this.pushConsole(tab, level, text);
    } else if (method === "Log.entryAdded") {
      const entry = params?.entry || {};
      this.pushConsole(tab, String(entry.level || "info"), String(entry.text || "").slice(0, 2000), String(entry.url || ""));
    } else if (method === "Runtime.exceptionThrown") {
      const details = params?.exceptionDetails || {};
      this.pushConsole(tab, "error", `${details.text || "Exception"} ${details.exception?.description || ""}`.trim().slice(0, 2000));
    } else if (method === "Network.requestWillBeSent") {
      const request = params?.request || {};
      const entry: BrowserNetworkEntry = {
        id: ++entryCounter,
        tabId: tab.id,
        requestId: String(params?.requestId || ""),
        method: String(request.method || "GET"),
        url: String(request.url || ""),
        status: null,
        type: String(params?.type || ""),
        mimeType: "",
        error: null,
        startedAt: Date.now(),
        endedAt: null,
      };
      if (tab.network.length >= MAX_NETWORK_ENTRIES) tab.network.shift();
      tab.network.push(entry);
      tab.networkByRequest.delete(entry.requestId);
      tab.networkByRequest.set(entry.requestId, entry);
      while (tab.networkByRequest.size > MAX_NETWORK_ENTRIES) {
        const oldest = tab.networkByRequest.keys().next().value;
        if (oldest === undefined) break;
        tab.networkByRequest.delete(oldest);
      }
    } else if (method === "Network.responseReceived") {
      const response = params?.response || {};
      const entry = tab.networkByRequest.get(String(params?.requestId || ""));
      if (entry) {
        entry.status = Number(response.status) || null;
        entry.mimeType = String(response.mimeType || "");
        entry.type = String(params?.type || entry.type);
        entry.endedAt = Date.now();
      }
    } else if (method === "Network.loadingFailed") {
      const requestId = String(params?.requestId || "");
      const entry = tab.networkByRequest.get(requestId);
      if (entry) {
        entry.error = String(params?.errorText || "failed");
        entry.endedAt = Date.now();
      }
      tab.networkByRequest.delete(requestId);
    } else if (method === "Network.loadingFinished") {
      const requestId = String(params?.requestId || "");
      const entry = tab.networkByRequest.get(requestId);
      if (entry && entry.endedAt === null) entry.endedAt = Date.now();
      tab.networkByRequest.delete(requestId);
    }
  }

  private pushConsole(tab: TabRecord, level: string, text: string, url = ""): void {
    if (!text) return;
    if (tab.console.length >= MAX_CONSOLE_ENTRIES) tab.console.shift();
    tab.console.push({
      id: ++entryCounter,
      tabId: tab.id,
      level,
      text,
      timestamp: Date.now(),
      url: url || tab.url,
    });
  }

  private async validateNavigationUrl(rawUrl: string): Promise<string> {
    return await validateAgentBrowserUrl(rawUrl, { allowPrivateHosts: this.allowPrivateHosts });
  }

  private recordBlockedNavigation(webContentsId: number | undefined, message: string): void {
    let target: TabRecord | undefined;
    if (typeof webContentsId === "number") {
      for (const tab of this.tabs.values()) {
        if ((tab.view.webContents as any).id === webContentsId) {
          target = tab;
          break;
        }
      }
    }
    const tab = target || (this.activeTabId ? this.tabs.get(this.activeTabId) : undefined) || [...this.tabs.values()][0];
    if (!tab) return;
    tab.error = message;
    tab.loading = false;
    this.emitState();
  }

  private async loadUrlInTab(tab: TabRecord, safeUrl: string): Promise<BrowserTabInfo> {
    tab.navigationSeq += 1;
    tab.error = null;
    tab.loading = true;
    tab.url = safeUrl;
    this.emitState();
    try {
      await tab.view.webContents.loadURL(safeUrl);
    } catch (error) {
      // did-fail-load usually reports details; keep a readable fallback.
      if (!tab.error) tab.error = error instanceof Error ? error.message : String(error);
      tab.loading = false;
      this.emitState();
    }
    return this.tabInfo(tab);
  }

  async createTab(options: { url?: string; activate?: boolean } = {}): Promise<BrowserTabInfo> {
    if (this.stopped) throw new Error("Browser is stopped");
    if (this.tabs.size >= MAX_BROWSER_TABS) {
      throw new Error(`Maximum ${MAX_BROWSER_TABS} browser tabs are open`);
    }
    const initialUrl = options.url ? await this.validateNavigationUrl(normalizeBrowserUrl(options.url)) : undefined;
    const id = `tab-${++tabCounter}`;
    const partition = partitionForProfile(this.settings.profile);
    const view = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    try {
      view.setBackgroundColor("#08152e");
    } catch {}
    const wc = view.webContents;
    this.ensureSessionSettings(wc.session, partition);
    if (this.settings.stealth) {
      try {
        wc.setUserAgent(defaultStealthUserAgent());
      } catch {}
      try {
        (wc as any).setWebRTCIPHandlingPolicy?.("disable_non_proxied_udp");
      } catch {}
    }
    const tab: TabRecord = {
      id,
      view,
      title: "New tab",
      url: "",
      loading: false,
      error: null,
      createdAt: Date.now(),
      zoom: 1,
      lastVisitAt: 0,
      debuggerAttached: false,
      attachedToWindow: false,
      console: [],
      network: [],
      networkByRequest: new Map(),
      refs: new Map(),
      navigationSeq: 0,
    };
    this.tabs.set(id, tab);

    wc.on("did-start-loading", () => {
      tab.loading = true;
      tab.error = null;
      this.emitState();
    });
    const normalizeLoadedUrl = (raw: string): string => (raw && raw !== "about:blank" ? raw : "");
    wc.on("did-stop-loading", () => {
      tab.loading = false;
      const loaded = normalizeLoadedUrl(wc.getURL() || "");
      if (loaded) tab.url = loaded;
      if (!tab.title || tab.title === "New tab") {
        const title = loaded ? wc.getTitle() : "";
        if (title) tab.title = title;
      }
      this.emitState();
    });
    wc.on("did-finish-load", () => {
      tab.loading = false;
      const loaded = normalizeLoadedUrl(wc.getURL() || "");
      if (loaded) {
        tab.url = loaded;
        tab.title = wc.getTitle() || tab.title;
        tab.error = null;
        tab.lastVisitAt = Date.now();
        this.recordVisit(tab.url, tab.title);
      } else if (tab.url === "about:blank") {
        tab.url = "";
      }
      this.emitState();
    });
    wc.on("did-fail-load", (_event: any, errorCode: number, errorDescription: string, validatedURL: string, isMainFrame: boolean) => {
      if (!isMainFrame || errorCode === -3) return;
      tab.loading = false;
      tab.error = `${errorDescription || "Load failed"} (${errorCode})`;
      if (validatedURL) tab.url = validatedURL;
      this.emitState();
    });
    wc.on("did-navigate", (_event: any, url: string) => {
      tab.url = normalizeLoadedUrl(url);
      tab.error = null;
      this.emitState();
    });
    wc.on("did-navigate-in-page", (_event: any, url: string) => {
      const next = normalizeLoadedUrl(url);
      if (next) tab.url = next;
      this.emitState();
    });
    wc.on("page-title-updated", (_event: any, title: string) => {
      tab.title = title || tab.title;
      this.emitState();
    });
    const blockTabNavigation = (message: string) => {
      tab.error = message;
      tab.loading = false;
      this.emitState();
    };
    const onNavigation = (event: any, legacyUrl?: string, _isInPlace?: boolean, legacyIsMainFrame?: boolean) => {
      const url = String(event?.url ?? legacyUrl ?? "");
      if (!url || url === "about:blank") return;
      if (!/^https?:\/\//i.test(url)) {
        event.preventDefault();
        blockTabNavigation(`Blocked navigation: ${url.slice(0, 80)}`);
        return;
      }
      if (event?.isMainFrame === false || legacyIsMainFrame === false) {
        // Subframe navigation cannot be resumed after async validation without
        // hijacking the main frame; session.webRequest validates the request with
        // the full SSRF/DNS policy before it is sent. Block obvious literal/private
        // targets synchronously as well so stubs without webRequest stay safe.
        if (isSynchronouslyBlockedNavigation(url, this.allowPrivateHosts)) {
          event.preventDefault();
          blockTabNavigation(`Blocked navigation: ${url.slice(0, 80)}`);
        }
        return;
      }
      // Validate every main-frame page-initiated navigation/redirect (links, forms, JS
      // location changes, server redirects) with the same SSRF + DNS policy as the
      // agent bridge. Electron does not await async handlers, so prevent the
      // navigation synchronously and load the validated URL afterwards.
      event.preventDefault();
      const seq = ++tab.navigationSeq;
      void (async () => {
        try {
          const safeUrl = await this.validateNavigationUrl(url);
          if (tab.navigationSeq !== seq || !this.tabs.has(tab.id)) return;
          if (tab.view.webContents.isDestroyed?.()) return;
          await this.loadUrlInTab(tab, safeUrl);
        } catch (error) {
          if (tab.navigationSeq !== seq || !this.tabs.has(tab.id)) return;
          if (tab.view.webContents.isDestroyed?.()) return;
          blockTabNavigation(navigationErrorMessage(error));
        }
      })();
    };
    wc.on("will-navigate", onNavigation);
    wc.on("will-redirect", onNavigation);
    wc.setWindowOpenHandler((details: any) => {
      const target = String(details?.url || "");
      if (/^https?:\/\//i.test(target)) {
        void (async () => {
          try {
            const safeUrl = await this.validateNavigationUrl(target);
            if (this.tabs.size < MAX_BROWSER_TABS) {
              await this.createTab({ url: safeUrl, activate: true });
            }
          } catch (error) {
            blockTabNavigation(navigationErrorMessage(error));
          }
        })();
      } else if (target && target !== "about:blank") {
        blockTabNavigation(`Blocked navigation: ${target.slice(0, 80)}`);
      }
      return { action: "deny" };
    });
    wc.on("destroyed", () => {
      this.tabs.delete(id);
      if (this.activeTabId === id) {
        this.activeTabId = [...this.tabs.keys()][0] || null;
        this.attachActiveView();
      }
      this.emitState();
    });

    if (this.activeTabId === null || options.activate !== false) {
      this.activeTabId = id;
      this.attachActiveView();
      if (!this.layout) this.layout = this.layoutFromRenderer ? { visible: false, x: 0, y: 0, width: 1, height: 1 } : null;
      this.applyActiveViewLayout();
    }
    this.emitStateNow();
    // Materialize the renderer once so CDP domains initialize before the real
    // navigation; attaching to a never-loaded WebContentsView can leave
    // debugger commands pending until the first commit.
    try {
      await wc.loadURL("about:blank");
    } catch {}
    await this.attachDebugger(tab);
    this.emitStateNow();
    if (initialUrl) {
      await this.navigate(id, initialUrl);
    }
    return this.tabInfo(tab);
  }

  private resolveTab(tabId?: string | null): TabRecord {
    const id = tabId || this.activeTabId;
    const tab = id ? this.tabs.get(id) : null;
    if (!tab) throw new Error("No active browser tab");
    return tab;
  }

  async activateTab(tabId: string): Promise<BrowserTabInfo> {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error(`Unknown tab: ${tabId}`);
    this.activeTabId = tabId;
    this.attachActiveView();
    this.emitStateNow();
    return this.tabInfo(tab);
  }

  async closeTab(tabId: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    try {
      void tab.view.webContents.executeJavaScript(cancelElementPickerScript(), true).catch(() => {});
    } catch {}
    try {
      if (tab.attachedToWindow && this.window && !this.window.isDestroyed()) {
        this.window.contentView.removeChildView(tab.view);
        tab.attachedToWindow = false;
      }
    } catch {}
    try {
      if (tab.debuggerAttached) tab.view.webContents.debugger.detach();
    } catch {}
    try {
      (tab.view.webContents as any).close?.();
    } catch {}
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) {
      this.activeTabId = [...this.tabs.keys()][0] || null;
      this.attachActiveView();
    }
    this.emitStateNow();
  }

  async navigate(tabId: string | null | undefined, rawUrl: string): Promise<BrowserTabInfo> {
    const tab = this.resolveTab(tabId);
    const url = normalizeBrowserUrl(rawUrl);
    let safeUrl: string;
    try {
      safeUrl = await this.validateNavigationUrl(url);
    } catch (error) {
      tab.error = navigationErrorMessage(error);
      tab.loading = false;
      this.emitState();
      throw new Error(tab.error);
    }
    return await this.loadUrlInTab(tab, safeUrl);
  }

  async openUrl(rawUrl: string, options: { newTab?: boolean } = {}): Promise<BrowserTabInfo> {
    const url = normalizeBrowserUrl(rawUrl);
    const safeUrl = await this.validateNavigationUrl(url);
    let tab: BrowserTabInfo;
    if (options.newTab || this.tabs.size === 0 || !this.activeTabId) {
      tab = await this.createTab({ url: safeUrl, activate: true });
    } else {
      tab = await this.navigate(this.activeTabId, safeUrl);
    }
    await this.ensureShown();
    this.applyActiveViewLayout();
    return tab;
  }

  async pickElement(tabId?: string | null): Promise<VisualBrowserPickResult> {
    let tab: TabRecord;
    try {
      tab = this.resolveTab(tabId);
    } catch {
      return { ok: false, code: "ENOBROWSER", error: "Open a page in the embedded browser first" };
    }
    if (tabId) {
      this.activeTabId = tab.id;
      this.attachActiveView();
      this.emitStateNow();
    }
    await this.ensureShown();
    this.applyActiveViewLayout();
    try {
      const wc = tab.view.webContents;
      const url = wc.getURL() || tab.url;
      if (!/^https?:\/\//i.test(url)) {
        return { ok: false, code: "ENOPAGE", error: "Open a web page in the embedded browser first" };
      }
      // Hidden/offscreen windows cannot always produce a native capturePage surface;
      // fall back to a CDP clipped screenshot (same path as BrowserManager.screenshot).
      const captureFallback = async (rect: { x: number; y: number; width: number; height: number } | null): Promise<Buffer | null> => {
        try {
          let result: any = null;
          if (rect) {
            result = await this.sendCdp(
              tab,
              "Page.captureScreenshot",
              { format: "png", clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } },
              10_000,
            );
          }
          if (!result?.data) {
            result = await this.sendCdp(tab, "Page.captureScreenshot", { format: "png" }, 10_000);
          }
          if (!result?.data) return null;
          return Buffer.from(String(result.data), "base64");
        } catch {
          return null;
        }
      };
      return await pickBrowserElement(wc as any, { timeoutMs: 60_000, captureFallback });
    } finally {
      this.hideAfterPick();
    }
  }

  async cancelPick(): Promise<{ ok: boolean }> {
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (!tab) return { ok: true };
    try {
      await tab.view.webContents.executeJavaScript(cancelElementPickerScript(), true);
    } catch {}
    this.hideAfterPick();
    return { ok: true };
  }

  /** Hide the native view again once a visual picker session ends (the modal is still open). */
  private hideAfterPick(): void {
    if (!this.window || this.window.isDestroyed()) return;
    try {
      this.setLayout({ visible: false, x: 0, y: 0, width: 1, height: 1 });
    } catch {}
  }

  private async validateHistoryTarget(tab: TabRecord, offset: -1 | 1): Promise<boolean> {
    try {
      const history = (tab.view.webContents as any).navigationHistory;
      if (!history) return true;
      const index = Number(history.getActiveIndex?.()) + offset;
      const entry = Number.isFinite(index) ? history.getEntryAtIndex?.(index) : null;
      const target = String(entry?.url || "");
      if (target && target !== "about:blank") await this.validateNavigationUrl(target);
      return true;
    } catch (error) {
      tab.error = navigationErrorMessage(error);
      this.emitState();
      return false;
    }
  }

  async goBack(tabId?: string | null): Promise<BrowserTabInfo> {
    const tab = this.resolveTab(tabId);
    if (!(await this.validateHistoryTarget(tab, -1))) return this.tabInfo(tab);
    try {
      (tab.view.webContents as any).navigationHistory?.goBack?.();
    } catch {}
    return this.tabInfo(tab);
  }

  async goForward(tabId?: string | null): Promise<BrowserTabInfo> {
    const tab = this.resolveTab(tabId);
    if (!(await this.validateHistoryTarget(tab, 1))) return this.tabInfo(tab);
    try {
      (tab.view.webContents as any).navigationHistory?.goForward?.();
    } catch {}
    return this.tabInfo(tab);
  }

  async reload(tabId?: string | null): Promise<BrowserTabInfo> {
    const tab = this.resolveTab(tabId);
    try {
      const current = String(tab.view.webContents.getURL?.() || tab.url || "");
      if (current && current !== "about:blank") await this.validateNavigationUrl(current);
      tab.view.webContents.reload();
    } catch (error) {
      tab.error = navigationErrorMessage(error);
      this.emitState();
    }
    return this.tabInfo(tab);
  }

  async stop(tabId?: string | null): Promise<BrowserTabInfo> {
    const tab = this.resolveTab(tabId);
    try {
      tab.view.webContents.stop();
    } catch {}
    tab.loading = false;
    return this.tabInfo(tab);
  }

  async setZoom(tabId: string | null | undefined, factor: number): Promise<BrowserTabInfo> {
    const tab = this.resolveTab(tabId);
    const zoom = clamp(Number(factor) || 1, 0.5, 3);
    tab.zoom = Math.round(zoom * 100) / 100;
    try {
      tab.view.webContents.setZoomFactor(tab.zoom);
    } catch {}
    this.emitState();
    return this.tabInfo(tab);
  }

  async findInPage(
    tabId: string | null | undefined,
    text: string,
    options: { forward?: boolean; findNext?: boolean } = {},
  ): Promise<{ matches: number; activeMatch: number; query: string }> {
    const tab = this.resolveTab(tabId);
    const query = String(text || "");
    if (!query) {
      try {
        tab.view.webContents.stopFindInPage("clearSelection");
      } catch {}
      return { matches: 0, activeMatch: 0, query: "" };
    }
    return await new Promise((resolve) => {
      let settled = false;
      const finish = (result: { matches: number; activeMatch: number }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          tab.view.webContents.removeListener("found-in-page", listener);
        } catch {}
        resolve({ ...result, query });
      };
      const listener = (_event: any, result: any) => {
        finish({ matches: Number(result?.matches) || 0, activeMatch: Number(result?.activeMatchOrdinal) || 0 });
      };
      const timer = setTimeout(() => finish({ matches: 0, activeMatch: 0 }), 1500);
      tab.view.webContents.on("found-in-page", listener);
      try {
        tab.view.webContents.findInPage(query, { forward: options.forward !== false, findNext: Boolean(options.findNext) });
      } catch {
        finish({ matches: 0, activeMatch: 0 });
      }
    });
  }

  stopFind(tabId?: string | null): void {
    try {
      this.resolveTab(tabId).view.webContents.stopFindInPage("clearSelection");
    } catch {}
  }

  // ---------- agent / CDP automation ----------

  async snapshot(tabId?: string | null): Promise<BrowserSnapshot> {
    const tab = this.resolveTab(tabId);
    const result = await this.executeSnapshot(tab);
    return {
      tabId: tab.id,
      title: result.title || tab.title,
      url: result.url || tab.url,
      text: result.text || "",
      elements: result.elements || [],
      truncated: Boolean(result.truncated),
    };
  }

  private async executeSnapshot(tab: TabRecord): Promise<any> {
    const script = `(() => {
      const interactive = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="menuitem"],[contenteditable="true"],summary';
      const nodes = [];
      const seen = new Set();
      for (const el of Array.from(document.querySelectorAll(interactive))) {
        if (seen.has(el)) continue;
        seen.add(el);
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (rect.width < 1 || rect.height < 1 || style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
        nodes.push(el);
        if (nodes.length >= 200) break;
      }
      const elements = nodes.map((el, index) => {
        const ref = 'e' + (index + 1);
        try { el.setAttribute('data-pi-nook-ref', ref); } catch {}
        const tag = (el.tagName || '').toLowerCase();
        const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'input' ? (el.type || 'textbox') : tag);
        const rawName = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || (el.innerText || '') || el.value || el.getAttribute('alt') || el.id || '';
        const name = String(rawName).replace(/\\s+/g, ' ').trim().slice(0, 100);
        const item = { ref, tag, role, name };
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
          item.value = String(el.value ?? '').slice(0, 120);
          if (el.type) item.type = String(el.type);
          if (el.getAttribute('placeholder')) item.placeholder = String(el.getAttribute('placeholder')).slice(0, 80);
          if (el.type === 'checkbox' || el.type === 'radio') item.checked = Boolean(el.checked);
        }
        if (tag === 'a' && el.href) item.href = String(el.href).slice(0, 300);
        if (el.disabled) item.disabled = true;
        return item;
      });
      const text = String(document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 4000);
      return { title: document.title, url: location.href, text, elements, truncated: nodes.length >= 200 };
    })()`;
    try {
      const result = await tab.view.webContents.executeJavaScript(script, true);
      return result || { title: tab.title, url: tab.url, text: "", elements: [], truncated: false };
    } catch (error) {
      throw new Error(`Snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private refSelector(ref: string): string {
    if (!/^e\d{1,5}$/.test(ref)) throw new Error(`Invalid element ref: ${ref}`);
    return `[data-pi-nook-ref="${ref}"]`;
  }

  private async elementCenter(tab: TabRecord, ref: string): Promise<{ x: number; y: number }> {
    const selector = this.refSelector(ref);
    const script = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, x0: r.left, y0: r.top };
    })()`;
    const rect = await tab.view.webContents.executeJavaScript(script, true);
    if (!rect) throw new Error(`Element ${ref} is not on the page (take a fresh snapshot)`);
    return { x: Math.round(Number(rect.x) || 0), y: Math.round(Number(rect.y) || 0) };
  }

  private async dispatchClick(tab: TabRecord, x: number, y: number): Promise<void> {
    await this.sendCdp(tab, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
    await sleep(30);
    await this.sendCdp(tab, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(45);
    await this.sendCdp(tab, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  }

  async click(ref: string, tabId?: string | null): Promise<BrowserClickResult> {
    const tab = this.resolveTab(tabId);
    const center = await this.elementCenter(tab, ref);
    const beforeUrl = tab.view.webContents.getURL();
    await this.dispatchClick(tab, center.x, center.y);
    // Give same-tab navigations a short grace period so click results reflect the destination.
    let navigated = false;
    for (let i = 0; i < 20; i += 1) {
      await sleep(i === 0 ? 140 : 40);
      const current = tab.view.webContents.getURL();
      if (current && current !== beforeUrl) { navigated = true; break; }
    }
    // Hidden/headless windows may not receive synthetic CDP input; fall back to a DOM click there.
    if (!navigated && this.window && !this.window.isVisible()) {
      const selector = this.refSelector(ref);
      await tab.view.webContents.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el) el.click(); })()`, true).catch(() => {});
      for (let i = 0; i < 12; i += 1) {
        await sleep(50);
        const current = tab.view.webContents.getURL();
        if (current && current !== beforeUrl) break;
      }
    }
    return { ok: true, ref, tabId: tab.id, url: tab.view.webContents.getURL() || tab.url, title: tab.view.webContents.getTitle() || tab.title };
  }

  async type(ref: string, text: string, options: { clear?: boolean; submit?: boolean } = {}, tabId?: string | null): Promise<BrowserTypeResult> {
    const tab = this.resolveTab(tabId);
    const center = await this.elementCenter(tab, ref);
    if (this.window && !this.window.isVisible()) {
      const selector = this.refSelector(ref);
      const value = String(text ?? "");
      await tab.view.webContents.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return;
        el.focus();
        if (${options.clear ? "true" : "false"}) el.value = "";
        if (el.value !== undefined) {
          el.value = (el.value || "") + ${JSON.stringify(value)};
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
        if (${options.submit ? "true" : "false"} && el.form) el.form.requestSubmit?.();
      })()`, true).catch(() => {});
      await sleep(80);
      return { ok: true, ref, tabId: tab.id, url: tab.view.webContents.getURL() || tab.url, title: tab.view.webContents.getTitle() || tab.title };
    }
    await this.dispatchClick(tab, center.x, center.y);
    await sleep(60);
    if (options.clear) {
      await this.sendKey(tab, "a", { ctrl: true });
      await sleep(20);
      await this.sendKey(tab, "Backspace");
      await sleep(20);
    }
    const value = String(text ?? "");
    if (value) {
      await this.sendCdp(tab, "Input.insertText", { text: value });
      await sleep(60);
    }
    if (options.submit) {
      await this.pressKey(tab, "Enter");
      await sleep(140);
    }
    return { ok: true, ref, tabId: tab.id, url: tab.view.webContents.getURL() || tab.url, title: tab.view.webContents.getTitle() || tab.title };
  }

  private keyDefinition(key: string): { key: string; code: string; keyCode: number; text?: string } {
    const normalized = String(key || "");
    const lower = normalized.toLowerCase();
    const map: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
      enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
      tab: { key: "Tab", code: "Tab", keyCode: 9 },
      escape: { key: "Escape", code: "Escape", keyCode: 27 },
      esc: { key: "Escape", code: "Escape", keyCode: 27 },
      backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
      delete: { key: "Delete", code: "Delete", keyCode: 46 },
      arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
      arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
      arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
      arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
      down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
      up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
      left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
      right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
      pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
      pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
      home: { key: "Home", code: "Home", keyCode: 36 },
      end: { key: "End", code: "End", keyCode: 35 },
      space: { key: " ", code: "Space", keyCode: 32, text: " " },
      " ": { key: " ", code: "Space", keyCode: 32, text: " " },
    };
    if (map[lower]) return map[lower];
    if (normalized.length === 1) {
      const upper = normalized.toUpperCase();
      const code = /[a-z]/i.test(normalized) ? `Key${upper}` : /[0-9]/.test(normalized) ? `Digit${normalized}` : normalized;
      const keyCode = upper.charCodeAt(0);
      return { key: normalized, code, keyCode, text: normalized };
    }
    throw new Error(`Unsupported key: ${key}`);
  }

  private async sendKey(tab: TabRecord, key: string, modifiers: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): Promise<void> {
    const def = this.keyDefinition(key);
    let mask = 0;
    if (modifiers.alt) mask |= 1;
    if (modifiers.ctrl) mask |= 2;
    if (modifiers.shift) mask |= 8;
    const isShortcut = Object.values(modifiers).some(Boolean);
    await this.sendCdp(tab, "Input.dispatchKeyEvent", {
      type: isShortcut ? "rawKeyDown" : def.text ? "keyDown" : "rawKeyDown",
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
      nativeVirtualKeyCode: def.keyCode,
      modifiers: mask,
      ...(def.text && !isShortcut ? { text: def.text } : {}),
    });
    await this.sendCdp(tab, "Input.dispatchKeyEvent", {
      type: "keyUp",
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
      nativeVirtualKeyCode: def.keyCode,
      modifiers: mask,
    });
  }

  private async pressKey(tab: TabRecord, key: string): Promise<void> {
    await this.sendKey(tab, key);
  }

  async press(key: string, tabId?: string | null): Promise<{ ok: boolean; key: string; tabId: string; url: string; title: string }> {
    const tab = this.resolveTab(tabId);
    await this.pressKey(tab, key);
    await sleep(80);
    return { ok: true, key, tabId: tab.id, url: tab.view.webContents.getURL() || tab.url, title: tab.view.webContents.getTitle() || tab.title };
  }

  async scroll(
    options: { direction?: string; deltaX?: number; deltaY?: number; amount?: number } = {},
    tabId?: string | null,
  ): Promise<{ ok: boolean; deltaX: number; deltaY: number; tabId: string; url: string }> {
    const tab = this.resolveTab(tabId);
    const amount = Math.max(10, Math.min(10_000, Number(options.amount) || 600));
    const direction = String(options.direction || "").toLowerCase();
    let deltaX = Number(options.deltaX) || 0;
    let deltaY = Number(options.deltaY) || 0;
    if (direction === "down") deltaY = amount;
    else if (direction === "up") deltaY = -amount;
    else if (direction === "right") deltaX = amount;
    else if (direction === "left") deltaX = -amount;
    else if (!deltaX && !deltaY) deltaY = amount;
    const viewport = await tab.view.webContents
      .executeJavaScript("({ width: window.innerWidth || 800, height: window.innerHeight || 600 })", true)
      .catch(() => ({ width: 800, height: 600 }));
    const x = Math.round((Number(viewport?.width) || 800) / 2);
    const y = Math.round((Number(viewport?.height) || 600) / 2);
    if (this.window && !this.window.isVisible()) {
      await tab.view.webContents.executeJavaScript(`window.scrollBy(${deltaX}, ${deltaY}); true`, true).catch(() => {});
    } else {
      await this.sendCdp(tab, "Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY });
    }
    await sleep(120);
    return { ok: true, deltaX, deltaY, tabId: tab.id, url: tab.view.webContents.getURL() || tab.url };
  }

  async waitFor(
    options: { selector?: string; text?: string; ms?: number; timeoutMs?: number } = {},
    tabId?: string | null,
  ): Promise<BrowserWaitResult> {
    const tab = this.resolveTab(tabId);
    const started = Date.now();
    const timeoutMs = clamp(Number(options.timeoutMs) || 8000, 100, 20_000);
    const selector = options.selector ? String(options.selector) : "";
    const text = options.text ? String(options.text) : "";
    if (!selector && !text) {
      const ms = clamp(Number(options.ms) || 300, 0, 10_000);
      await sleep(ms);
      return {
        ok: true,
        matched: true,
        waitedMs: Date.now() - started,
        tabId: tab.id,
        url: tab.view.webContents.getURL() || tab.url,
        title: tab.view.webContents.getTitle() || tab.title,
      };
    }
    let matched = false;
    while (Date.now() - started < timeoutMs) {
      const script = `(() => {
        const selector = ${JSON.stringify(selector)};
        const text = ${JSON.stringify(text)};
        if (selector) {
          const el = document.querySelector(selector);
          if (!el) return false;
          if (text) return String(el.innerText || el.textContent || '').includes(text) || String(document.body?.innerText || '').includes(text);
          return true;
        }
        if (text) return String(document.body?.innerText || '').includes(text);
        return true;
      })()`;
      try {
        matched = Boolean(await tab.view.webContents.executeJavaScript(script, true));
      } catch {
        matched = false;
      }
      if (matched) break;
      await sleep(100);
    }
    return {
      ok: true,
      matched,
      waitedMs: Date.now() - started,
      tabId: tab.id,
      url: tab.view.webContents.getURL() || tab.url,
      title: tab.view.webContents.getTitle() || tab.title,
    };
  }

  async screenshot(tabId?: string | null): Promise<BrowserScreenshotResult> {
    const tab = this.resolveTab(tabId);
    if (tabId) {
      this.activeTabId = tab.id;
      this.attachActiveView();
    }
    await this.ensureShown();
    this.applyActiveViewLayout();
    await sleep(160);
    const nativePngResult = (image: NativeImage): BrowserScreenshotResult | null => {
      try {
        if (!image || (typeof image.isEmpty === "function" && image.isEmpty())) return null;
        const png = image.toPNG();
        if (!Buffer.isBuffer(png) || png.length <= 100 || !isPngBuffer(png)) return null;
        const dims = pngDimensions(png);
        if (!dims || dims.width <= 0 || dims.height <= 0) return null;
        const size = image.getSize();
        const width = dims.width > 0 ? dims.width : Number(size?.width) || 0;
        const height = dims.height > 0 ? dims.height : Number(size?.height) || 0;
        if (width <= 0 || height <= 0) return null;
        return {
          tabId: tab.id,
          data: png.toString("base64"),
          mimeType: "image/png",
          width,
          height,
          url: tab.view.webContents.getURL() || tab.url,
          title: tab.view.webContents.getTitle() || tab.title,
        };
      } catch {
        return null;
      }
    };
    let nativeFailure = "empty native capture";
    try {
      const image = await withTimeout(
        tab.view.webContents.capturePage(),
        SCREENSHOT_NATIVE_TIMEOUT_MS,
        `native capturePage timed out after ${SCREENSHOT_NATIVE_TIMEOUT_MS}ms`,
      );
      const result = nativePngResult(image);
      if (result) return result;
      nativeFailure = "invalid native PNG payload";
    } catch (error) {
      nativeFailure = error instanceof Error ? error.message : String(error);
    }
    // Hidden/headless/offscreen windows cannot always produce a native no-arg capturePage
    // surface (UnknownVizError), but a rect-scoped native capturePage(rect) still works
    // headlessly (the proven element-picker path). Try that before CDP PNG capture.
    let viewport: { width: number; height: number } = { ...DEFAULT_SCREENSHOT_VIEWPORT };
    try {
      const raw = await withTimeout(
        tab.view.webContents.executeJavaScript("({ width: window.innerWidth, height: window.innerHeight })", true),
        SCREENSHOT_VIEWPORT_TIMEOUT_MS,
        `viewport probe timed out after ${SCREENSHOT_VIEWPORT_TIMEOUT_MS}ms`,
      );
      viewport = normalizeScreenshotViewport(raw);
    } catch {}
    const failures: string[] = [`native: ${nativeFailure.slice(0, 160)}`];
    try {
      const image = await withTimeout(
        tab.view.webContents.capturePage({
          x: 0,
          y: 0,
          width: viewport.width,
          height: viewport.height,
        }),
        SCREENSHOT_NATIVE_TIMEOUT_MS,
        `rect native capturePage timed out after ${SCREENSHOT_NATIVE_TIMEOUT_MS}ms`,
      );
      const result = nativePngResult(image);
      if (result) return result;
      failures.push("rect-native: invalid native PNG payload");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`rect-native: ${message.slice(0, 160)}`);
    }
    // Last-resort CDP PNG capture: clipped viewport matches the element-picker fallback;
    // no-clip covers remaining desktops. Short timeout keeps the failure path bounded.
    const attempts: Array<{ label: string; params: Record<string, unknown> }> = [
      {
        label: "clipped",
        params: { format: "png", clip: { x: 0, y: 0, width: viewport.width, height: viewport.height, scale: 1 } },
      },
      { label: "no-clip", params: { format: "png" } },
    ];
    for (const attempt of attempts) {
      try {
        const result = await this.sendCdp(tab, "Page.captureScreenshot", attempt.params, SCREENSHOT_CDP_TIMEOUT_MS);
        const png = screenshotPngFromBase64(result?.data);
        if (png) {
          const dims = pngDimensions(png);
          return {
            tabId: tab.id,
            data: png.toString("base64"),
            mimeType: "image/png",
            width: dims?.width || viewport.width,
            height: dims?.height || viewport.height,
            url: tab.view.webContents.getURL() || tab.url,
            title: tab.view.webContents.getTitle() || tab.title,
          };
        }
        failures.push(`${attempt.label}: no valid PNG data`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${attempt.label}: ${message.slice(0, 160)}`);
      }
    }
    const detail = failures.join("; ");
    this.log?.(`screenshot failed (${detail})`);
    throw new Error(`Screenshot failed: ${detail}`);
  }

  async extract(tabId?: string | null): Promise<BrowserExtractResult> {
    const tab = this.resolveTab(tabId);
    const url = tab.view.webContents.getURL() || tab.url;
    let html = "";
    let title = tab.title;
    let source: "page" | "scrape" = "page";
    try {
      html = String(await tab.view.webContents.executeJavaScript("document.documentElement.outerHTML", true));
      title = String(await tab.view.webContents.executeJavaScript("document.title", true)) || title;
    } catch {}
    if (/^https?:\/\//i.test(url) && html.trim().length < 40) {
      const scraped = await scrapePage(url);
      source = "scrape";
      return {
        tabId: tab.id,
        url,
        title: scraped.title || title,
        byline: scraped.byline,
        excerpt: scraped.excerpt,
        markdown: scraped.markdown,
        text: scraped.text,
        links: scraped.links,
        truncated: scraped.truncated,
        source,
      };
    }
    const extracted = extractReadable(html, url);
    return {
      tabId: tab.id,
      url,
      title: extracted.title || title,
      byline: extracted.byline,
      excerpt: extracted.excerpt,
      markdown: extracted.markdown,
      text: extracted.text,
      links: extracted.links,
      truncated: extracted.truncated,
      source,
    };
  }

  consoleEntries(tabId?: string | null, options: { level?: string; limit?: number } = {}): BrowserConsoleEntry[] {
    const tab = this.resolveTab(tabId);
    const limit = clamp(Number(options.limit) || 100, 1, 500);
    let entries = [...tab.console];
    if (options.level) {
      const level = String(options.level).toLowerCase();
      entries = entries.filter((entry) => entry.level.toLowerCase() === level || (level === "error" && entry.level === "assert"));
    }
    return entries.slice(-limit);
  }

  networkEntries(tabId?: string | null, options: { limit?: number; filter?: string } = {}): BrowserNetworkEntry[] {
    const tab = this.resolveTab(tabId);
    const limit = clamp(Number(options.limit) || 100, 1, 200);
    let entries = [...tab.network];
    if (options.filter) {
      const needle = String(options.filter).toLowerCase();
      entries = entries.filter((entry) => entry.url.toLowerCase().includes(needle) || entry.method.toLowerCase() === needle);
    }
    return entries.slice(-limit).map((entry) => ({ ...entry }));
  }

  tabsList(): BrowserTabInfo[] {
    return this.getState().tabs;
  }

  // ---------- lifecycle ----------

  stopManager(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.windowResizeHandler && this.window) {
      try {
        this.window.removeListener("resize", this.windowResizeHandler);
      } catch {}
    }
    this.windowResizeHandler = null;
    if (this.stateEmitTimer) {
      clearTimeout(this.stateEmitTimer);
      this.stateEmitTimer = null;
    }
    for (const tab of [...this.tabs.values()]) {
      try {
        if (tab.attachedToWindow && this.window && !this.window.isDestroyed()) {
          this.window.contentView.removeChildView(tab.view);
        }
      } catch {}
      try {
        if (tab.debuggerAttached) tab.view.webContents.debugger.detach();
      } catch {}
      try {
        (tab.view.webContents as any).close?.();
      } catch {}
    }
    this.tabs.clear();
    this.activeTabId = null;
    try {
      app.removeListener("certificate-error", this.certificateHandler);
    } catch {}
    try {
      this.db?.close();
    } catch {}
    this.db = null;
    this.window = null;
  }
}
