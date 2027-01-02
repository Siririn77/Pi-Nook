/**
 * Theme authoring bridge: loopback HTTP server (127.0.0.1, bearer token) used
 * by agent/extensions/theme.ts so the agent can inspect, create, preview and
 * apply validated Nook themes without touching files or Electron directly.
 *
 * Routes (all require Authorization: Bearer <token> and an active-profile
 * header matching the current profile):
 *   GET  /health
 *   GET  /list
 *   POST /create              { name, description?, spec? | seeds/style/nook, apply? }
 *   POST /apply               { themeId }
 *   POST /preview             { themeId } | { name, description?, spec? | seeds/style/nook, timeoutMs? }
 *   POST /delete              { themeId }
 *   POST /use-preset          { preset }
 *   POST /clear-profile-nook
 *
 * Preview uses the shared ThemePreviewBroker (monotonic revision numbers) so
 * the renderer's preview bar Keep/Discard drives the outcome. Applying a theme
 * broadcasts `themes:applied` for the renderer's 10s Undo toast.
 */
import crypto from "node:crypto";
import http from "node:http";
import {
  NOCTURNE_THEME_SPEC,
  THEME_BUILTINS,
  deriveThemeTokens,
  normalizeThemeSpec,
  normalizeThemeTokens,
  auditThemeContrast,
  type ThemeAppliedPayload,
  type ThemePreviewPayload,
  type ThemeRecord,
  type ThemeSpec,
} from "../src/lib/theme-spec.ts";
import {
  activeProfileId,
  deleteTheme,
  listThemes,
  saveTheme,
  setActiveTheme,
  themePreviewBroker,
} from "./themes.ts";
export { themePreviewBroker } from "./themes.ts";
import { listProfiles, setProfileNookTheme } from "./profiles.ts";

const MAX_BRIDGE_BODY = 256 * 1024;
const PREVIEW_TIMEOUT_DEFAULT = 10_000;
const PREVIEW_TIMEOUT_MIN = 1_000;
const PREVIEW_TIMEOUT_MAX = 30_000;
const UNDO_MS = 10_000;

export interface ThemeBridgeOptions {
  getBaseAgentDir: () => string;
  broadcast: (channel: string, payload: unknown) => void;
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

function pickColor(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function buildSpecFromBody(body: Record<string, any>): ThemeSpec {
  if (body.spec !== undefined) {
    const spec = normalizeThemeSpec(body.spec);
    if (!spec) throw new Error("Invalid theme spec (check seeds hex values and style enums)");
    return spec;
  }
  const seedsIn = isPlainObject(body.seeds) ? body.seeds : {};
  const styleIn = isPlainObject(body.style) ? body.style : {};
  const nookIn = isPlainObject(body.nook) ? body.nook : isPlainObject(seedsIn.nook) ? seedsIn.nook : {};
  const base = NOCTURNE_THEME_SPEC;
  const seeds = {
    background: pickColor(body.background, seedsIn.background) || base.seeds.background,
    surface: pickColor(body.surface, seedsIn.surface) || base.seeds.surface,
    accent: pickColor(body.accent, seedsIn.accent) || base.seeds.accent,
    accentAlt: pickColor(body.accentAlt, seedsIn.accentAlt) || base.seeds.accentAlt,
    nook: {
      primary: pickColor(body.nookPrimary, nookIn.primary) || base.seeds.nook.primary,
      secondary: pickColor(body.nookSecondary, nookIn.secondary) || base.seeds.nook.secondary,
      accent: pickColor(body.nookAccent, nookIn.nookAccent, nookIn.accent) || base.seeds.nook.accent,
      eyes: pickColor(body.nookEyes, nookIn.eyes) || base.seeds.nook.eyes,
    },
  };
  const style = {
    surfaceTone: pickString(body.surfaceTone, styleIn.surfaceTone) || base.style.surfaceTone,
    accentIntensity: pickString(body.accentIntensity, styleIn.accentIntensity) || base.style.accentIntensity,
    glow: typeof body.glow === "boolean" ? (body.glow ? "strong" : "off") : typeof styleIn.glow === "boolean" ? (styleIn.glow ? "strong" : "off") : pickString(styleIn.glow, base.style.glow),
    radius: pickString(body.radius, styleIn.radius) || base.style.radius,
    backdrop: pickString(body.backdrop, styleIn.backdrop) || base.style.backdrop,
  };
  const spec = normalizeThemeSpec({ schema: 1, seeds, style });
  if (!spec) {
    throw new Error(
      "Invalid theme spec: use #rrggbb colors and valid style values (surfaceTone deep|balanced|flat, accentIntensity soft|balanced|vivid, glow off|subtle|strong, radius sharp|rounded|soft, backdrop solid|tinted|glass)",
    );
  }
  return spec;
}

function resolvePreviewTheme(
  baseAgentDir: string,
  profileId: string,
  body: Record<string, any>,
  now: number,
): { theme: ThemeRecord; existing: boolean } {
  const themeId = pickString(body.themeId, body.id);
  if (themeId) {
    const list = listThemes(baseAgentDir, profileId);
    const found = list.themes.find((theme) => theme.id === themeId);
    if (!found) throw new Error(`Unknown theme: ${themeId}`);
    return { theme: found, existing: true };
  }
  const name = pickString(body.name) || "Nook preview";
  const description = pickString(body.description);
  const spec = buildSpecFromBody(body);
  const tokens = deriveThemeTokens(spec, { name, description, source: "nook" });
  const audit = auditThemeContrast(tokens);
  if (!audit.pass) {
    const detail = audit.failures
      .slice(0, 3)
      .map((failure) => `${failure.id} (${failure.ratio.toFixed(2)} < ${failure.required})`)
      .join(", ");
    throw new Error(`Theme contrast check failed: ${detail}`);
  }
  const theme: ThemeRecord = {
    id: "theme-preview",
    name,
    tokens,
    spec,
    source: "nook",
    createdAt: now,
    updatedAt: now,
  };
  if (description) theme.description = description;
  return { theme, existing: false };
}

export class ThemeBridge {
  private server: http.Server | null = null;
  private url = "";
  private started = false;
  private readonly token: string;
  private readonly getBaseAgentDir: () => string;
  private readonly broadcast: (channel: string, payload: unknown) => void;
  private readonly log?: (message: string) => void;
  private previewRevision = 0;
  private appliedRevision = 0;

  constructor(options: ThemeBridgeOptions) {
    this.getBaseAgentDir = options.getBaseAgentDir;
    this.broadcast = options.broadcast;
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

  private emitApplied(baseAgentDir: string, profileId: string, previousThemeId: string, themeId: string, name: string): ThemeAppliedPayload {
    const list = listThemes(baseAgentDir, profileId);
    const theme = list.themes.find((item) => item.id === themeId);
    const payload: ThemeAppliedPayload = {
      themeId,
      name: name || theme?.name || themeId,
      previousThemeId,
      source: theme?.source || "custom",
      undoMs: UNDO_MS,
      revision: ++this.appliedRevision,
    };
    this.broadcast("themes:changed", { activeThemeId: themeId });
    this.broadcast("themes:applied", payload);
    return payload;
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
          ? `Active profile changed to "${activeId}"; refusing theme authoring from "${caller}"`
          : "Missing active-profile header; refusing theme authoring",
        activeProfileId: activeId,
      });
      return;
    }

    const url = new URL(req.url || "/", this.url || "http://127.0.0.1");
    const method = String(req.method || "GET").toUpperCase();
    try {
      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pi-nook-theme", activeProfileId: activeId });
        return;
      }
      if (method === "GET" && url.pathname === "/list") {
        const list = listThemes(baseAgentDir, activeId);
        sendJson(res, 200, { ok: true, ...list });
        return;
      }
      if (method === "POST" && url.pathname === "/create") {
        const body = await this.readBody(req);
        const name = pickString(body.name);
        if (!name) throw new Error("Theme name is required");
        const input: Record<string, unknown> = { name, source: "nook" };
        const description = pickString(body.description);
        if (description) input.description = description;
        const id = pickString(body.id);
        if (id) input.id = id;
        if (body.tokens !== undefined) {
          const tokens = normalizeThemeTokens(body.tokens);
          if (!tokens) throw new Error("Invalid theme tokens");
          input.tokens = body.tokens;
          if (body.spec !== undefined) {
            const spec = normalizeThemeSpec(body.spec);
            if (!spec) throw new Error("Invalid theme spec");
            input.spec = spec;
          }
        } else {
          input.spec = buildSpecFromBody(body);
        }
        const before = listThemes(baseAgentDir, activeId);
        const saved = saveTheme(baseAgentDir, input, activeId);
        this.broadcast("themes:changed", { activeThemeId: saved.activeThemeId });
        let applied = false;
        let undo: ThemeAppliedPayload | undefined;
        let activeThemeId = saved.activeThemeId;
        if (body.apply === true) {
          const active = setActiveTheme(baseAgentDir, saved.theme.id, activeId);
          activeThemeId = active.activeThemeId;
          applied = true;
          undo = this.emitApplied(baseAgentDir, activeId, before.activeThemeId, saved.theme.id, saved.theme.name);
        }
        sendJson(res, 200, {
          ok: true,
          theme: saved.theme,
          themes: saved.themes,
          activeThemeId,
          applied,
          previousThemeId: before.activeThemeId,
          undoMs: applied ? UNDO_MS : undefined,
          undo,
        });
        return;
      }
      if (method === "POST" && url.pathname === "/apply") {
        const body = await this.readBody(req);
        const themeId = pickString(body.themeId, body.id);
        if (!themeId) throw new Error("themeId is required");
        const before = listThemes(baseAgentDir, activeId);
        const list = setActiveTheme(baseAgentDir, themeId, activeId);
        const appliedTheme = list.themes.find((theme) => theme.id === themeId);
        const undo = this.emitApplied(baseAgentDir, activeId, before.activeThemeId, themeId, appliedTheme?.name || themeId);
        sendJson(res, 200, {
          ok: true,
          themeId,
          name: appliedTheme?.name || themeId,
          previousThemeId: before.activeThemeId,
          activeThemeId: list.activeThemeId,
          themes: list.themes,
          undoMs: UNDO_MS,
          undo,
        });
        return;
      }
      if (method === "POST" && url.pathname === "/use-preset") {
        const body = await this.readBody(req);
        const raw = pickString(body.preset, body.themeId, body.id, body.name);
        if (!raw) throw new Error("preset name or id is required");
        const needle = raw.toLowerCase();
        const preset = THEME_BUILTINS.find(
          (theme) => theme.id.toLowerCase() === needle || theme.name.toLowerCase() === needle,
        );
        if (!preset) {
          throw new Error(`Unknown preset "${raw}". Available: ${THEME_BUILTINS.map((theme) => theme.id).join(", ")}`);
        }
        const before = listThemes(baseAgentDir, activeId);
        const list = setActiveTheme(baseAgentDir, preset.id, activeId);
        const undo = this.emitApplied(baseAgentDir, activeId, before.activeThemeId, preset.id, preset.name);
        sendJson(res, 200, {
          ok: true,
          themeId: preset.id,
          name: preset.name,
          previousThemeId: before.activeThemeId,
          activeThemeId: list.activeThemeId,
          themes: list.themes,
          undoMs: UNDO_MS,
          undo,
        });
        return;
      }
      if (method === "POST" && url.pathname === "/preview") {
        const body = await this.readBody(req);
        const now = Date.now();
        const { theme, existing } = resolvePreviewTheme(baseAgentDir, activeId, body, now);
        const timeoutMs = Math.max(
          PREVIEW_TIMEOUT_MIN,
          Math.min(PREVIEW_TIMEOUT_MAX, Math.floor(Number(body.timeoutMs) || PREVIEW_TIMEOUT_DEFAULT)),
        );
        const previewRevision = ++this.previewRevision;
        const previewTheme: ThemeRecord = existing ? theme : { ...theme, id: `theme-preview-${previewRevision}` };
        const actionPromise = themePreviewBroker.request(
          previewTheme,
          (payload: ThemePreviewPayload) => {
            this.broadcast("themes:preview", { ...payload, revision: previewRevision });
          },
          timeoutMs,
          activeId,
        );
        const action = await actionPromise;
        const currentProfileId = activeProfileId(baseAgentDir);
        if (currentProfileId !== activeId) {
          sendJson(res, 409, {
            ok: false,
            code: "PROFILE_CHANGED",
            error: `Active profile changed to "${currentProfileId}"; preview for "${activeId}" was discarded`,
            activeProfileId: currentProfileId,
            action: "discard",
            applied: false,
            previewRevision,
            themeId: existing ? theme.id : undefined,
            name: theme.name,
          });
          return;
        }
        if (action !== "keep") {
          sendJson(res, 200, {
            ok: true,
            action: "discard",
            applied: false,
            previewRevision,
            themeId: existing ? theme.id : undefined,
            name: theme.name,
            message: "Preview discarded; the active theme was not changed.",
          });
          return;
        }
        const before = listThemes(baseAgentDir, activeId);
        let finalThemeId = theme.id;
        if (!existing) {
          const saved = saveTheme(
            baseAgentDir,
            {
              name: theme.name,
              description: theme.description,
              spec: theme.spec,
              source: "nook",
            },
            activeId,
          );
          finalThemeId = saved.theme.id;
        }
        const list = setActiveTheme(baseAgentDir, finalThemeId, activeId);
        const undo = this.emitApplied(baseAgentDir, activeId, before.activeThemeId, finalThemeId, theme.name);
        sendJson(res, 200, {
          ok: true,
          action: "keep",
          applied: true,
          previewRevision,
          themeId: finalThemeId,
          name: theme.name,
          previousThemeId: before.activeThemeId,
          activeThemeId: list.activeThemeId,
          themes: list.themes,
          undoMs: UNDO_MS,
          undo,
        });
        return;
      }
      if (method === "POST" && url.pathname === "/delete") {
        const body = await this.readBody(req);
        const themeId = pickString(body.themeId, body.id);
        if (!themeId) throw new Error("themeId is required");
        const before = listThemes(baseAgentDir, activeId);
        const result = deleteTheme(baseAgentDir, themeId, activeId);
        this.broadcast("themes:changed", { activeThemeId: result.activeThemeId });
        const fallbackApplied = result.deleted && before.activeThemeId === themeId;
        sendJson(res, 200, {
          ok: true,
          deleted: result.deleted,
          themeId,
          activeThemeId: result.activeThemeId,
          themes: result.themes,
          previousThemeId: before.activeThemeId,
          fallbackApplied,
        });
        return;
      }
      if (method === "POST" && url.pathname === "/clear-profile-nook") {
        const profile = setProfileNookTheme(baseAgentDir, activeId, null);
        const listing = listProfiles(baseAgentDir);
        this.broadcast("profiles:changed", { activeId: listing.activeId, profiles: listing.profiles });
        sendJson(res, 200, { ok: true, profile, activeProfileId: activeId });
        return;
      }
      sendJson(res, 404, { ok: false, error: `Unknown theme bridge route: ${method} ${url.pathname}` });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  start(): Promise<{ url: string; token: string }> {
    if (this.started) return Promise.resolve({ url: this.url, token: this.token });
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch((error) => {
          this.log?.(`theme bridge handler failed: ${error instanceof Error ? error.message : String(error)}`);
          sendJson(res, 500, { ok: false, error: "Internal theme bridge error" });
        });
      });
      server.on("error", (error) => reject(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        this.server = server;
        this.url = `http://127.0.0.1:${port}`;
        this.started = true;
        this.log?.(`theme bridge listening on ${this.url}`);
        resolve({ url: this.url, token: this.token });
      });
    });
  }

  stop(): void {
    themePreviewBroker.cancelAll();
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
