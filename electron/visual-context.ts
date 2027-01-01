/**
 * Visual Context Capture backend (v0.5.0 step 20).
 *
 * Pure Node helpers (no Electron imports) so everything is unit-testable and
 * injectable from `main.ts`:
 *  - bounded desktop source listing / capture validation (`desktopCapturer` injected);
 *  - bounded temp capture artifact store under `<configRoot>/captures` (dir 0700,
 *    files 0600 atomic, PNG magic + size/dimension checks, id regex + path guard,
 *    max 100 files / 50 MB with oldest-first pruning, no metadata sidecars);
 *  - PNG-only clipboard copy/read helpers (`clipboard`/`nativeImage` injected);
 *  - embedded-browser element picker overlay script (idempotent; hover outline +
 *    tooltip; click resolves; Escape/right-click cancels; ignores its own overlay;
 *    never reads form control values; password fields are blocked);
 *  - picker payload sanitizer (strict whitelist, text/selector caps, secret
 *    redaction, password rejection, URL scheme validation) and caption builder;
 *  - `pickBrowserElement(webContents, ...)` orchestrator with 60s timeout, crop
 *    via `capturePage(rect)`, full-page fallback and PNG size validation.
 *
 * Security/privacy:
 *  - captures happen only on explicit user action; no background/timer capture;
 *  - nothing is uploaded or logged; capture bytes stay local;
 *  - renderer can never pass arbitrary filesystem paths — only validated source
 *    ids, PNG data URLs and capture ids.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";

export const VISUAL_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const VISUAL_MAX_IMAGE_DIMENSION = 4096;
export const VISUAL_MAX_CAPTURE_FILES = 100;
export const VISUAL_MAX_CAPTURE_TOTAL_BYTES = 50 * 1024 * 1024;
export const VISUAL_SOURCE_THUMB_WIDTH = 480;
export const VISUAL_SOURCE_THUMB_HEIGHT = 270;
export const VISUAL_SOURCES_TIMEOUT_MS = 8_000;
export const VISUAL_CAPTURE_TIMEOUT_MS = 10_000;
export const VISUAL_PICK_TIMEOUT_MS = 60_000;
export const VISUAL_MAX_SELECTOR_CHARS = 200;
export const VISUAL_MAX_TEXT_CHARS = 200;
export const VISUAL_MAX_CAPTION_CHARS = 320;
export const VISUAL_MAX_URL_CHARS = 500;
export const VISUAL_MAX_TITLE_CHARS = 200;
export const VISUAL_CAPTURE_ID_RE = /^cap-[a-z0-9]{6,32}$/;
export const VISUAL_PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SOURCE_ID_RE = /^(screen|window):[A-Za-z0-9_.-]{1,80}(?::[A-Za-z0-9_.-]{1,40}){0,2}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

/** High-confidence secret patterns; element text/labels must never leak them. */
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|password|passwd|secret)\s*[:=]\s*["']?[A-Za-z0-9._+/=-]{8,}/gi,
];

export function redactVisualSecrets(value: string): string {
  let out = String(value ?? "");
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, "[redacted]");
  }
  return out;
}

export function cleanVisualText(value: unknown, maxChars: number): string {
  const cleaned = String(value ?? "").replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, Math.max(0, maxChars));
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return cleanVisualText(error.message, 200) || fallback;
  }
  if (typeof error === "string" && error) return cleanVisualText(error, 200) || fallback;
  return fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

// ---------------------------------------------------------------------------
// PNG / data URL validation
// ---------------------------------------------------------------------------

export function pngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !isPngBuffer(buffer)) return null;
  // IHDR must be the first chunk: 8-byte signature, 4-byte length, "IHDR", 13-byte data.
  if (buffer.toString("ascii", 12, 16) !== "IHDR") return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height) return null;
  return { width, height };
}

export function isPngBuffer(buffer: Buffer): boolean {
  return Buffer.isBuffer(buffer) && buffer.length >= 8 && buffer.subarray(0, 8).equals(VISUAL_PNG_SIGNATURE);
}

export interface DecodedPngDataUrl {
  buffer: Buffer;
  base64: string;
  bytes: number;
  width: number;
  height: number;
}

export function decodePngDataUrl(
  dataUrl: unknown,
  options: { maxBytes?: number; maxDimension?: number } = {},
): DecodedPngDataUrl {
  const maxBytes = clampNumber(options.maxBytes, 1024, 64 * 1024 * 1024, VISUAL_MAX_IMAGE_BYTES);
  const maxDimension = clampNumber(options.maxDimension, 16, 16384, VISUAL_MAX_IMAGE_DIMENSION);
  const raw = typeof dataUrl === "string" ? dataUrl.trim() : "";
  if (!raw) throw new Error("PNG data URL is required");
  if (raw.length > Math.ceil((maxBytes * 4) / 3) + 128) throw new Error("Image exceeds the 10 MB limit");
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw);
  if (!match) throw new Error("Only PNG data URLs are supported");
  const base64 = match[1];
  if (!base64 || base64.length % 4 !== 0) throw new Error("Invalid base64 image data");
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length === 0) throw new Error("Image is empty");
  if (buffer.length > maxBytes) throw new Error("Image exceeds the 10 MB limit");
  if (!isPngBuffer(buffer)) throw new Error("Invalid PNG signature");
  const dims = pngDimensions(buffer);
  if (!dims) throw new Error("Invalid PNG header");
  if (dims.width > maxDimension || dims.height > maxDimension) {
    throw new Error(`Image dimensions exceed ${maxDimension}px`);
  }
  return { buffer, base64, bytes: buffer.length, width: dims.width, height: dims.height };
}

export function pngDataUrlFromBuffer(buffer: Buffer, options: { maxBytes?: number; maxDimension?: number } = {}): string {
  if (!Buffer.isBuffer(buffer) || !isPngBuffer(buffer)) throw new Error("Not a PNG image");
  const maxBytes = clampNumber(options.maxBytes, 1024, 64 * 1024 * 1024, VISUAL_MAX_IMAGE_BYTES);
  const maxDimension = clampNumber(options.maxDimension, 16, 16384, VISUAL_MAX_IMAGE_DIMENSION);
  if (buffer.length > maxBytes) throw new Error("Image exceeds the 10 MB limit");
  const dims = pngDimensions(buffer);
  if (!dims) throw new Error("Invalid PNG header");
  if (dims.width > maxDimension || dims.height > maxDimension) {
    throw new Error(`Image dimensions exceed ${maxDimension}px`);
  }
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

// ---------------------------------------------------------------------------
// Source id validation / metadata
// ---------------------------------------------------------------------------

export function validateSourceId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!id || id.length > 160) return null;
  if (/[\u0000-\u001f]/.test(id)) return null;
  if (!SOURCE_ID_RE.test(id)) return null;
  return id;
}

export function sourceKindFromId(id: string): "screen" | "window" | null {
  if (!validateSourceId(id)) return null;
  return id.startsWith("screen:") ? "screen" : "window";
}

export function sanitizeSourceName(raw: unknown, kind: "screen" | "window" = "window"): string {
  const cleaned = cleanVisualText(raw, 120);
  if (cleaned) return cleaned;
  return kind === "screen" ? "Screen" : "Window";
}

// ---------------------------------------------------------------------------
// Capture artifact store (<configRoot>/captures)
// ---------------------------------------------------------------------------

function normalizeConfigRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) throw new Error("Capture config root is required");
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new Error("Capture config root is invalid");
  return path.resolve(raw);
}

export function capturesDir(configRoot: string): string {
  return path.join(normalizeConfigRoot(configRoot), "captures");
}

function ensureDir0700(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {}
}

export function isCaptureId(id: unknown): id is string {
  return typeof id === "string" && VISUAL_CAPTURE_ID_RE.test(id);
}

export function captureFilePath(configRoot: string, id: string): string {
  if (!isCaptureId(id)) throw new Error("Invalid capture id");
  const dir = capturesDir(configRoot);
  const file = path.resolve(dir, `${id}.png`);
  const relative = path.relative(dir, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Capture path is outside the captures directory");
  }
  return file;
}

function fsyncDir(dir: string): void {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {}
}

function atomicWrite0600(file: string, data: Buffer): void {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    try {
      chmodSync(tmp, 0o600);
    } catch {}
    renameSync(tmp, file);
    try {
      chmodSync(file, 0o600);
    } catch {}
    fsyncDir(dir);
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {}
    throw error;
  }
}

interface CaptureFileInfo {
  id: string;
  file: string;
  bytes: number;
  mtimeMs: number;
}

function listCaptureFiles(configRoot: string): CaptureFileInfo[] {
  const dir = capturesDir(configRoot);
  if (!existsSync(dir)) return [];
  const entries: CaptureFileInfo[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  for (const name of names) {
    const match = /^(cap-[a-z0-9]{6,32})\.png$/.exec(name);
    if (!match) continue;
    const file = path.join(dir, name);
    try {
      const st = statSync(file);
      if (!st.isFile()) continue;
      entries.push({ id: match[1], file, bytes: st.size, mtimeMs: st.mtimeMs });
    } catch {}
  }
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs || a.id.localeCompare(b.id));
  return entries;
}

export interface PruneCapturesResult {
  removed: number;
  files: number;
  bytes: number;
}

export function pruneCaptures(
  configRoot: string,
  options: { maxFiles?: number; maxTotalBytes?: number } = {},
): PruneCapturesResult {
  const maxFiles = clampNumber(options.maxFiles, 1, 10_000, VISUAL_MAX_CAPTURE_FILES);
  const maxTotalBytes = clampNumber(options.maxTotalBytes, 1024, 1024 * 1024 * 1024, VISUAL_MAX_CAPTURE_TOTAL_BYTES);
  const entries = listCaptureFiles(configRoot);
  let removed = 0;
  let count = entries.length;
  let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  for (const entry of entries) {
    if (count <= maxFiles && bytes <= maxTotalBytes) break;
    if (count <= 1) break;
    try {
      unlinkSync(entry.file);
      removed += 1;
      count -= 1;
      bytes -= entry.bytes;
    } catch {}
  }
  return { removed, files: count, bytes: Math.max(0, bytes) };
}

export interface SaveCaptureInput {
  dataUrl?: unknown;
  name?: unknown;
}

export interface SaveCaptureOptions {
  maxBytes?: number;
  maxFiles?: number;
  maxTotalBytes?: number;
  /** Test hook: deterministic id (must match VISUAL_CAPTURE_ID_RE). */
  id?: string;
  now?: () => number;
}

export interface CaptureArtifact {
  id: string;
  name: string;
  path: string;
  dataUrl: string;
  bytes: number;
  width: number;
  height: number;
  createdAt: number;
}

export function saveCaptureArtifact(configRoot: string, input: SaveCaptureInput, options: SaveCaptureOptions = {}): CaptureArtifact {
  const decoded = decodePngDataUrl(input?.dataUrl, { maxBytes: options.maxBytes });
  const dir = capturesDir(configRoot);
  ensureDir0700(dir);
  const now = typeof options.now === "function" ? options.now() : Date.now();
  let id = options.id;
  if (id !== undefined) {
    if (!isCaptureId(id)) throw new Error("Invalid capture id");
  } else {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const candidate = `cap-${now.toString(36)}${randomBytes(4).toString("hex")}`.toLowerCase();
      if (!existsSync(path.join(dir, `${candidate}.png`))) {
        id = candidate;
        break;
      }
    }
    if (!id) throw new Error("Could not allocate capture id");
  }
  const file = captureFilePath(configRoot, id);
  atomicWrite0600(file, decoded.buffer);
  pruneCaptures(configRoot, { maxFiles: options.maxFiles, maxTotalBytes: options.maxTotalBytes });
  const existsAfter = existsSync(file);
  return {
    id,
    name: sanitizeSourceName(input?.name, "window"),
    path: file,
    dataUrl: existsAfter ? `data:image/png;base64,${decoded.base64}` : `data:image/png;base64,${decoded.base64}`,
    bytes: decoded.bytes,
    width: decoded.width,
    height: decoded.height,
    createdAt: now,
  };
}

export function deleteCaptureArtifact(configRoot: string, rawId: unknown): { deleted: boolean; id: string } {
  if (!isCaptureId(rawId)) throw new Error("Invalid capture id");
  const file = captureFilePath(configRoot, rawId);
  if (!existsSync(file)) return { deleted: false, id: rawId };
  unlinkSync(file);
  return { deleted: true, id: rawId };
}

export function listCaptureArtifacts(configRoot: string): Array<{ id: string; path: string; bytes: number; mtimeMs: number }> {
  return listCaptureFiles(configRoot).map((entry) => ({ id: entry.id, path: entry.file, bytes: entry.bytes, mtimeMs: entry.mtimeMs }));
}

// ---------------------------------------------------------------------------
// Injected Electron-like interfaces
// ---------------------------------------------------------------------------

export interface NativeImageLike {
  isEmpty?(): boolean;
  getSize?(): { width: number; height: number };
  toPNG?(): Buffer;
  toBitmap?(): Buffer;
  toDataURL?(): string;
  resize?(options: { width?: number; height?: number; quality?: string }): NativeImageLike;
}

export interface DesktopCapturerSourceLike {
  id?: unknown;
  name?: unknown;
  thumbnail?: NativeImageLike | null;
  appIcon?: NativeImageLike | null;
}

export interface DesktopCapturerLike {
  getSources(options: {
    types: Array<"screen" | "window">;
    thumbnailSize: { width: number; height: number };
    fetchWindowIcons?: boolean;
  }): Promise<DesktopCapturerSourceLike[]>;
}

export interface VisualClipboardItemLike {
  types?: string[];
  getType?(type: string): Promise<unknown> | unknown;
}

/**
 * Clipboard surface across Electron versions:
 *  - Electron <= 44 exposes synchronous `writeImage` / `readImage`;
 *  - Electron 45+ exposes the async W3C-style `write([ClipboardItem])` / `read()`.
 * Both paths stay injectable for unit tests.
 */
export interface ClipboardLike {
  writeImage?(image: any): void;
  readImage?(): NativeImageLike | null | undefined;
  write?(items: any[]): Promise<void> | void;
  read?(): Promise<VisualClipboardItemLike[]> | VisualClipboardItemLike[];
}

export interface ClipboardItemCtor {
  new (items: Record<string, unknown>): VisualClipboardItemLike;
}

export interface NativeImageModuleLike {
  createFromBuffer(buffer: Buffer): NativeImageLike;
  createFromDataURL?(dataUrl: string): NativeImageLike;
}

export interface ScreenLike {
  getPrimaryDisplay?(): {
    size?: { width?: number; height?: number };
    workAreaSize?: { width?: number; height?: number };
    bounds?: { width?: number; height?: number };
  };
}

export interface VisualCaptureSource {
  id: string;
  name: string;
  kind: "screen" | "window";
  thumbnailDataUrl: string;
  appIcon?: string;
}

export interface VisualSourceListResult {
  ok: boolean;
  sources: VisualCaptureSource[];
  error?: string;
}

export interface VisualCaptureResult {
  ok: boolean;
  id?: string;
  name?: string;
  kind?: "screen" | "window";
  dataUrl?: string;
  width?: number;
  height?: number;
  bytes?: number;
  error?: string;
  code?: string;
}

export interface VisualClipboardResult {
  ok: boolean;
  bytes?: number;
  error?: string;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      timer = null;
      reject(new Error(message));
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (timer) clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (timer) clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function safeImageDataUrl(image: NativeImageLike | null | undefined, maxChars: number): string {
  try {
    if (!image || typeof image.toDataURL !== "function") return "";
    const url = String(image.toDataURL() || "");
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(url)) return "";
    if (url.length > maxChars) return "";
    return url;
  } catch {
    return "";
  }
}

function displaySizeFor(screen: ScreenLike | null | undefined): { width: number; height: number } {
  try {
    const display = screen?.getPrimaryDisplay?.();
    const size = display?.size || display?.bounds || display?.workAreaSize;
    const width = clampNumber(size?.width, 320, VISUAL_MAX_IMAGE_DIMENSION, 1920);
    const height = clampNumber(size?.height, 240, VISUAL_MAX_IMAGE_DIMENSION, 1080);
    return { width: Math.round(width), height: Math.round(height) };
  } catch {
    return { width: 1920, height: 1080 };
  }
}

// ---------------------------------------------------------------------------
// Desktop sources / capture
// ---------------------------------------------------------------------------

export interface VisualServiceDeps {
  configRoot: string;
  desktopCapturer?: DesktopCapturerLike | null;
  clipboard?: ClipboardLike | null;
  clipboardItem?: ClipboardItemCtor | null;
  nativeImage?: NativeImageModuleLike | null;
  screen?: ScreenLike | null;
  sourcesTimeoutMs?: number;
  captureTimeoutMs?: number;
}

export async function listCaptureSources(deps: {
  desktopCapturer?: DesktopCapturerLike | null;
  sourcesTimeoutMs?: number;
}): Promise<VisualSourceListResult> {
  if (!deps?.desktopCapturer || typeof deps.desktopCapturer.getSources !== "function") {
    return { ok: false, sources: [], error: "Screen capture is not available on this system" };
  }
  const timeoutMs = clampNumber(deps.sourcesTimeoutMs, 100, 60_000, VISUAL_SOURCES_TIMEOUT_MS);
  try {
    const raw = await withTimeout(
      deps.desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: VISUAL_SOURCE_THUMB_WIDTH, height: VISUAL_SOURCE_THUMB_HEIGHT },
        fetchWindowIcons: true,
      }),
      timeoutMs,
      "Timed out listing capture sources",
    );
    const sources: VisualCaptureSource[] = [];
    const seen = new Set<string>();
    for (const item of Array.isArray(raw) ? raw : []) {
      const id = validateSourceId(item?.id);
      if (!id || seen.has(id)) continue;
      const kind = sourceKindFromId(id);
      if (!kind) continue;
      seen.add(id);
      const thumbnailDataUrl = safeImageDataUrl(item?.thumbnail, 2 * 1024 * 1024);
      const appIcon = kind === "window" ? safeImageDataUrl(item?.appIcon, 256 * 1024) : "";
      sources.push({
        id,
        name: sanitizeSourceName(item?.name, kind),
        kind,
        thumbnailDataUrl,
        ...(appIcon ? { appIcon } : {}),
      });
    }
    sources.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "screen" ? -1 : 1));
    return { ok: true, sources };
  } catch (error) {
    return { ok: false, sources: [], error: safeErrorMessage(error, "Screen capture is not available") };
  }
}

export async function captureSourceWithDeps(
  deps: {
    desktopCapturer?: DesktopCapturerLike | null;
    screen?: ScreenLike | null;
    captureTimeoutMs?: number;
  },
  rawSourceId: unknown,
  options: { maxWidth?: number; maxHeight?: number } = {},
): Promise<VisualCaptureResult> {
  const sourceId = validateSourceId(rawSourceId);
  if (!sourceId) return { ok: false, error: "Invalid capture source", code: "EINVAL" };
  const kind = sourceKindFromId(sourceId);
  if (!kind) return { ok: false, error: "Invalid capture source", code: "EINVAL" };
  if (!deps?.desktopCapturer || typeof deps.desktopCapturer.getSources !== "function") {
    return { ok: false, error: "Screen capture is not available on this system", code: "EUNAVAILABLE" };
  }
  const display = displaySizeFor(deps.screen);
  const width = Math.round(
    clampNumber(options.maxWidth ?? display.width, 64, VISUAL_MAX_IMAGE_DIMENSION, display.width),
  );
  const height = Math.round(
    clampNumber(options.maxHeight ?? display.height, 64, VISUAL_MAX_IMAGE_DIMENSION, display.height),
  );
  const timeoutMs = clampNumber(deps.captureTimeoutMs, 100, 60_000, VISUAL_CAPTURE_TIMEOUT_MS);
  try {
    const raw = await withTimeout(
      deps.desktopCapturer.getSources({
        types: [kind],
        thumbnailSize: { width, height },
        fetchWindowIcons: false,
      }),
      timeoutMs,
      "Timed out capturing the selected source",
    );
    const match = (Array.isArray(raw) ? raw : []).find((item) => item && item.id === sourceId);
    if (!match) return { ok: false, error: "Capture source is no longer available", code: "ENOENT" };
    let image = match.thumbnail;
    if (!image || typeof image.toPNG !== "function") {
      return { ok: false, error: "Capture returned no image", code: "ECAPTURE" };
    }
    if (typeof image.isEmpty === "function" && image.isEmpty()) {
      return { ok: false, error: "Capture returned an empty image", code: "ECAPTURE" };
    }
    const size = typeof image.getSize === "function" ? image.getSize() : null;
    if (size && (size.width > VISUAL_MAX_IMAGE_DIMENSION || size.height > VISUAL_MAX_IMAGE_DIMENSION)) {
      return { ok: false, error: "Capture exceeds the 4096px dimension limit", code: "ETOOLARGE" };
    }
    let png: Buffer;
    try {
      png = image.toPNG();
    } catch {
      return { ok: false, error: "Capture returned no image", code: "ECAPTURE" };
    }
    if (!isPngBuffer(png)) return { ok: false, error: "Capture returned an invalid image", code: "EINVAL" };
    if (png.length > VISUAL_MAX_IMAGE_BYTES) {
      return { ok: false, error: "Capture exceeds the 10 MB limit", code: "ETOOLARGE" };
    }
    const dims = pngDimensions(png);
    if (!dims) return { ok: false, error: "Capture returned an invalid image", code: "EINVAL" };
    if (dims.width > VISUAL_MAX_IMAGE_DIMENSION || dims.height > VISUAL_MAX_IMAGE_DIMENSION) {
      return { ok: false, error: "Capture exceeds the 4096px dimension limit", code: "ETOOLARGE" };
    }
    return {
      ok: true,
      id: sourceId,
      name: sanitizeSourceName(match.name, kind),
      kind,
      dataUrl: `data:image/png;base64,${png.toString("base64")}`,
      width: dims.width,
      height: dims.height,
      bytes: png.length,
    };
  } catch (error) {
    return { ok: false, error: safeErrorMessage(error, "Could not capture the selected source"), code: "ECAPTURE" };
  }
}

// ---------------------------------------------------------------------------
// Clipboard helpers (explicit button actions only)
// ---------------------------------------------------------------------------

function nativeImageToClipboardDataUrl(
  rawImage: NativeImageLike | null | undefined,
): string | null {
  try {
    let image = rawImage;
    if (!image) return null;
    if (typeof image.isEmpty === "function" && image.isEmpty()) return null;
    let size = typeof image.getSize === "function" ? image.getSize() : null;
    if (size && (size.width > VISUAL_MAX_IMAGE_DIMENSION || size.height > VISUAL_MAX_IMAGE_DIMENSION)) {
      if (typeof image.resize !== "function") return null;
      const scale = Math.min(VISUAL_MAX_IMAGE_DIMENSION / size.width, VISUAL_MAX_IMAGE_DIMENSION / size.height);
      image = image.resize({
        width: Math.max(1, Math.min(VISUAL_MAX_IMAGE_DIMENSION, Math.floor(size.width * scale))),
        height: Math.max(1, Math.min(VISUAL_MAX_IMAGE_DIMENSION, Math.floor(size.height * scale))),
        quality: "good",
      });
      size = typeof image.getSize === "function" ? image.getSize() : null;
    }
    if (typeof image.toPNG !== "function") return null;
    const png = image.toPNG();
    if (!Buffer.isBuffer(png) || png.length === 0 || png.length > VISUAL_MAX_IMAGE_BYTES) return null;
    if (!isPngBuffer(png)) return null;
    const dims = pngDimensions(png);
    if (!dims || dims.width > VISUAL_MAX_IMAGE_DIMENSION || dims.height > VISUAL_MAX_IMAGE_DIMENSION) return null;
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return null;
  }
}

async function clipboardBlobToBuffer(payload: unknown): Promise<Buffer | null> {
  if (!payload || typeof payload !== "object") return null;
  try {
    if (payload instanceof Uint8Array) return Buffer.from(payload);
    const candidate = payload as { arrayBuffer?: () => Promise<ArrayBuffer | Uint8Array> };
    if (typeof candidate.arrayBuffer === "function") {
      const raw = await candidate.arrayBuffer();
      if (raw instanceof Uint8Array) return Buffer.from(raw);
      if (raw instanceof ArrayBuffer) return Buffer.from(new Uint8Array(raw));
    }
  } catch {
    return null;
  }
  return null;
}

export async function copyPngToClipboard(
  dataUrl: unknown,
  deps: {
    clipboard?: ClipboardLike | null;
    nativeImage?: NativeImageModuleLike | null;
    clipboardItem?: ClipboardItemCtor | null;
  },
): Promise<VisualClipboardResult> {
  let decoded: DecodedPngDataUrl;
  try {
    decoded = decodePngDataUrl(dataUrl);
  } catch (error) {
    return { ok: false, error: safeErrorMessage(error, "Invalid image") };
  }
  if (!deps?.clipboard) {
    return { ok: false, error: "Clipboard is not available" };
  }
  try {
    if (typeof deps.clipboard.writeImage === "function" && deps.nativeImage) {
      const image = deps.nativeImage.createFromBuffer(decoded.buffer);
      if (!image || (typeof image.isEmpty === "function" && image.isEmpty())) {
        return { ok: false, error: "Could not prepare image for the clipboard" };
      }
      deps.clipboard.writeImage(image);
      return { ok: true, bytes: decoded.bytes };
    }
    if (typeof deps.clipboard.write === "function") {
      const ItemCtor = deps.clipboardItem;
      const BlobCtor = typeof Blob === "function" ? Blob : null;
      if (!ItemCtor || !BlobCtor) return { ok: false, error: "Clipboard is not available" };
      const blob = new BlobCtor([Uint8Array.from(decoded.buffer)], { type: "image/png" });
      await deps.clipboard.write([new ItemCtor({ "image/png": blob })]);
      return { ok: true, bytes: decoded.bytes };
    }
    return { ok: false, error: "Clipboard is not available" };
  } catch (error) {
    return { ok: false, error: safeErrorMessage(error, "Could not copy image to the clipboard") };
  }
}

export async function readClipboardPng(deps: {
  clipboard?: ClipboardLike | null;
  nativeImage?: NativeImageModuleLike | null;
}): Promise<string | null> {
  if (!deps?.clipboard) return null;
  try {
    if (typeof deps.clipboard.readImage === "function") {
      return nativeImageToClipboardDataUrl(deps.clipboard.readImage());
    }
    if (typeof deps.clipboard.read === "function") {
      const items = await deps.clipboard.read();
      if (!Array.isArray(items)) return null;
      for (const item of items) {
        const types = Array.isArray(item?.types) ? item.types : [];
        if (!types.includes("image/png") || typeof item?.getType !== "function") continue;
        const buffer = await clipboardBlobToBuffer(await item.getType("image/png"));
        if (!buffer || buffer.length === 0 || buffer.length > VISUAL_MAX_IMAGE_BYTES) continue;
        if (!isPngBuffer(buffer)) continue;
        const dims = pngDimensions(buffer);
        if (!dims) continue;
        if (dims.width <= VISUAL_MAX_IMAGE_DIMENSION && dims.height <= VISUAL_MAX_IMAGE_DIMENSION) {
          return `data:image/png;base64,${buffer.toString("base64")}`;
        }
        if (deps.nativeImage && typeof deps.nativeImage.createFromBuffer === "function") {
          const resized = nativeImageToClipboardDataUrl(deps.nativeImage.createFromBuffer(buffer));
          if (resized) return resized;
        }
        return null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Embedded-browser element picker
// ---------------------------------------------------------------------------

/**
 * Self-contained overlay script injected into the active embedded BrowserView.
 * It returns a Promise resolving to { cancelled, blocked, metadata }. The script
 * never reads form control values and blocks password inputs outright.
 */
export function buildElementPickerScript(): string {
  return `(() => {
  const PICKER_ID = "__pi_nook_picker_v1";
  const OVERLAY_ATTR = "data-pi-nook-picker";
  const MAX_TEXT = ${VISUAL_MAX_TEXT_CHARS};
  const MAX_SELECTOR = ${VISUAL_MAX_SELECTOR_CHARS};
  try {
    const existing = window.__piNookElementPicker;
    if (existing && typeof existing.cancel === "function") existing.cancel();
  } catch {}
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.setAttribute(OVERLAY_ATTR, "1");
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;background:transparent;";
    const box = document.createElement("div");
    box.setAttribute(OVERLAY_ATTR, "1");
    box.className = "pi-nook-picker-box";
    box.style.cssText = "position:fixed;pointer-events:none;border:2px solid #4f8cff;background:rgba(79,140,255,0.14);border-radius:3px;box-sizing:border-box;display:none;";
    const tip = document.createElement("div");
    tip.setAttribute(OVERLAY_ATTR, "1");
    tip.className = "pi-nook-picker-tip";
    tip.style.cssText = "position:fixed;pointer-events:none;background:#111827;color:#f9fafb;font:600 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;padding:4px 6px;border-radius:4px;max-width:320px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none;z-index:2147483647;box-shadow:0 4px 12px rgba(0,0,0,0.35);";
    overlay.appendChild(box);
    overlay.appendChild(tip);
    document.documentElement.appendChild(overlay);

    let done = false;
    let lastTarget = null;

    const isOverlay = (el) => {
      try { return Boolean(el && el.closest && el.closest("[" + OVERLAY_ATTR + "]")); } catch { return false; }
    };
    const validId = (id) => /^[A-Za-z_][A-Za-z0-9_-]{0,60}$/.test(String(id || ""));
    const cssEscape = (value) => {
      try {
        if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(value);
      } catch {}
      return String(value).replace(/[^A-Za-z0-9_-]/g, "\\\\$&");
    };
    const tagOf = (el) => {
      const tag = String((el && el.tagName) || "div").toLowerCase();
      return /^[a-z][a-z0-9-]*$/.test(tag) ? tag : "div";
    };
    const isPasswordField = (el) => {
      try {
        if (!el || !el.tagName) return false;
        if (String(el.tagName).toLowerCase() !== "input") return false;
        const type = String(el.getAttribute("type") || el.type || "").toLowerCase();
        return type === "password";
      } catch { return false; }
    };
    const classesOf = (el) => {
      let raw = "";
      try { raw = String(el.getAttribute("class") || ""); } catch { raw = ""; }
      return raw.trim().split(/\\s+/).filter((c) => /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/.test(c)).slice(0, 2);
    };
    const buildSelector = (el) => {
      const parts = [];
      let node = el;
      let depth = 0;
      while (node && node.nodeType === 1 && depth < 5) {
        const tag = tagOf(node);
        let part = tag;
        let id = "";
        try { id = String(node.getAttribute("id") || ""); } catch { id = ""; }
        if (id && validId(id)) {
          let unique = false;
          try { unique = document.querySelectorAll("#" + cssEscape(id)).length === 1; } catch { unique = false; }
          if (unique) {
            parts.unshift("#" + cssEscape(id));
            break;
          }
        }
        const classes = classesOf(node);
        if (classes.length) part += "." + classes.map(cssEscape).join(".");
        const parent = node.parentElement;
        if (parent) {
          try {
            const siblings = Array.prototype.filter.call(parent.children, (child) => child.tagName === node.tagName);
            if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(node) + 1) + ")";
          } catch {}
        }
        parts.unshift(part);
        try {
          const candidate = parts.join(" > ");
          if (document.querySelectorAll(candidate).length === 1) return candidate.slice(0, MAX_SELECTOR);
        } catch {}
        node = node.parentElement;
        depth += 1;
      }
      const selector = parts.join(" > ") || tagOf(el);
      return selector.slice(0, MAX_SELECTOR);
    };
    const elementText = (el) => {
      const tag = tagOf(el);
      // Never read form control values (password or otherwise).
      if (tag === "input" || tag === "textarea" || tag === "select") return "";
      let raw = "";
      try { raw = typeof el.innerText === "string" ? el.innerText : String(el.textContent || ""); } catch { raw = ""; }
      return String(raw || "").replace(/\\s+/g, " ").trim().slice(0, MAX_TEXT);
    };
    const hideHighlight = () => {
      box.style.display = "none";
      tip.style.display = "none";
    };
    const updateHover = (target) => {
      if (!target || isOverlay(target) || target === document.documentElement || target === document.body) {
        hideHighlight();
        lastTarget = null;
        return;
      }
      lastTarget = target;
      const r = target.getBoundingClientRect();
      box.style.left = Math.round(r.left) + "px";
      box.style.top = Math.round(r.top) + "px";
      box.style.width = Math.max(0, Math.round(r.width)) + "px";
      box.style.height = Math.max(0, Math.round(r.height)) + "px";
      box.style.display = "block";
      const tag = tagOf(target);
      let id = "";
      try { id = String(target.getAttribute("id") || ""); } catch { id = ""; }
      let label = tag + (id && validId(id) ? "#" + id : "");
      label += isPasswordField(target) ? " · password field blocked" : " · " + buildSelector(target).slice(0, 80);
      tip.textContent = label;
      tip.style.display = "block";
      const tipTop = r.bottom + 36 < window.innerHeight ? r.bottom + 8 : Math.max(4, r.top - 28);
      tip.style.left = Math.max(4, Math.min(Math.max(4, window.innerWidth - 280), r.left)) + "px";
      tip.style.top = tipTop + "px";
    };
    function onMove(event) {
      if (done) return;
      const target = event.target;
      if (!target || isOverlay(target)) return;
      updateHover(target);
    }
    function onClick(event) {
      if (done) return;
      const target = event.target;
      if (!target || isOverlay(target)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const tag = tagOf(target);
      if (isPasswordField(target)) {
        finish({ cancelled: false, blocked: true, reason: "password" });
        return;
      }
      let selector = tag;
      try { selector = buildSelector(target); } catch { selector = tag; }
      let text = "";
      try { text = elementText(target); } catch { text = ""; }
      let role = "";
      try { role = String(target.getAttribute("role") || "").replace(/\\s+/g, " ").trim().slice(0, 32); } catch { role = ""; }
      let ariaLabel = "";
      try { ariaLabel = String(target.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 120); } catch { ariaLabel = ""; }
      const r = target.getBoundingClientRect();
      finish({
        cancelled: false,
        blocked: false,
        metadata: {
          tagName: tag.slice(0, 32),
          selector: String(selector || tag).slice(0, MAX_SELECTOR),
          text: String(text || "").slice(0, MAX_TEXT),
          role: role,
          ariaLabel: ariaLabel,
          rect: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.max(0, Math.round(r.width)),
            height: Math.max(0, Math.round(r.height)),
          },
          pageUrl: String(location.href || "").slice(0, ${VISUAL_MAX_URL_CHARS}),
          pageTitle: String(document.title || "").slice(0, ${VISUAL_MAX_TITLE_CHARS}),
        },
      });
    }
    function onKey(event) {
      if (done) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        finish({ cancelled: true, reason: "escape" });
      }
    }
    function onContext(event) {
      if (done) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      finish({ cancelled: true, reason: "contextmenu" });
    }
    function onScroll() {
      if (done || !lastTarget) return;
      try { updateHover(lastTarget); } catch {}
    }
    const cleanup = () => {
      try { document.removeEventListener("mousemove", onMove, true); } catch {}
      try { document.removeEventListener("click", onClick, true); } catch {}
      try { document.removeEventListener("keydown", onKey, true); } catch {}
      try { document.removeEventListener("contextmenu", onContext, true); } catch {}
      try { window.removeEventListener("scroll", onScroll, true); } catch {}
      try { overlay.remove(); } catch {}
      try {
        if (window.__piNookElementPicker && window.__piNookElementPicker.id === PICKER_ID) delete window.__piNookElementPicker;
      } catch {}
    };
    function finish(result) {
      if (done) return;
      done = true;
      cleanup();
      resolve(result);
    }
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("contextmenu", onContext, true);
    window.addEventListener("scroll", onScroll, true);
    window.__piNookElementPicker = {
      id: PICKER_ID,
      cancel: () => finish({ cancelled: true, reason: "cancelled" }),
    };
  });
})()`;
}

export function cancelElementPickerScript(): string {
  return `(() => {
  try {
    const picker = window.__piNookElementPicker;
    if (picker && typeof picker.cancel === "function") picker.cancel();
    return true;
  } catch {
    return false;
  }
})()`;
}

export interface VisualBrowserElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisualBrowserElement {
  tagName: string;
  selector: string;
  text: string;
  role?: string;
  ariaLabel?: string;
  rect: VisualBrowserElementRect;
  pageUrl: string;
  pageTitle: string;
}

export interface VisualBrowserPickResult {
  ok: boolean;
  cancelled?: boolean;
  metadata?: VisualBrowserElement;
  screenshotDataUrl?: string;
  width?: number;
  height?: number;
  bytes?: number;
  caption?: string;
  error?: string;
  code?: string;
}

export function sanitizeBrowserUrl(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    parsed.username = "";
    parsed.password = "";
    return parsed.href.slice(0, VISUAL_MAX_URL_CHARS);
  } catch {
    return "";
  }
}

function sanitizeRect(raw: unknown): VisualBrowserElementRect {
  const rect = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const x = Math.round(clampNumber(rect.x, -10_000, 100_000, 0));
  const y = Math.round(clampNumber(rect.y, -10_000, 100_000, 0));
  const width = Math.round(clampNumber(rect.width, 0, 100_000, 0));
  const height = Math.round(clampNumber(rect.height, 0, 100_000, 0));
  return { x, y, width, height };
}

export function isPasswordPickerResult(raw: any): boolean {
  if (!raw || typeof raw !== "object") return false;
  if (raw.blocked === true && String(raw.reason || "").toLowerCase().includes("password")) return true;
  const meta = raw.metadata && typeof raw.metadata === "object" ? raw.metadata : null;
  if (!meta) return false;
  const tag = String(meta.tagName || "").toLowerCase();
  if (tag !== "input") return false;
  const type = String(meta.inputType || meta.type || meta.fieldType || "").toLowerCase();
  if (type === "password") return true;
  if (meta.password === true || meta.isPassword === true) return true;
  return false;
}

export function sanitizeBrowserElementMetadata(raw: unknown): VisualBrowserElement | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  if (isPasswordPickerResult({ metadata: input })) return null;
  const tagName = cleanVisualText(input.tagName, 32).toLowerCase();
  const safeTag = /^[a-z][a-z0-9-]*$/.test(tagName) ? tagName : "div";
  const selector = cleanVisualText(input.selector, VISUAL_MAX_SELECTOR_CHARS) || safeTag;
  const isFormControl = safeTag === "input" || safeTag === "textarea" || safeTag === "select";
  const rawText = isFormControl ? "" : redactVisualSecrets(String(input.text ?? ""));
  const text = cleanVisualText(rawText, VISUAL_MAX_TEXT_CHARS);
  const role = cleanVisualText(input.role, 32);
  const ariaLabel = cleanVisualText(redactVisualSecrets(String(input.ariaLabel ?? "")), 120);
  const rect = sanitizeRect(input.rect);
  const pageUrl = sanitizeBrowserUrl(input.pageUrl);
  const pageTitle = cleanVisualText(redactVisualSecrets(String(input.pageTitle ?? "")), VISUAL_MAX_TITLE_CHARS);
  return {
    tagName: safeTag,
    selector,
    text,
    ...(role ? { role } : {}),
    ...(ariaLabel ? { ariaLabel } : {}),
    rect,
    pageUrl,
    pageTitle,
  };
}

export function buildElementCaption(metadata: VisualBrowserElement | null | undefined): string {
  if (!metadata) return "";
  const selector = cleanVisualText(metadata.selector, VISUAL_MAX_SELECTOR_CHARS) || metadata.tagName || "element";
  const text = cleanVisualText(redactVisualSecrets(metadata.text || ""), 120);
  const suffix = text ? ` — "${text}"` : "";
  return `Element: ${selector}${suffix}`.slice(0, VISUAL_MAX_CAPTION_CHARS);
}

export interface PickerWebContentsLike {
  executeJavaScript(script: string, userGesture?: boolean): Promise<any>;
  capturePage(rect?: { x: number; y: number; width: number; height: number }): Promise<NativeImageLike>;
  getURL?: () => string;
  getTitle?: () => string;
  isDestroyed?: () => boolean;
}

export interface PickBrowserElementOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxDimension?: number;
  /**
   * Optional fallback screenshot source (PNG bytes) for hidden/headless windows
   * where `webContents.capturePage` cannot grab a surface. Called first with
   * the element rect, then with `null` for a full-page fallback.
   */
  captureFallback?: (rect: VisualBrowserElementRect | null) => Promise<Buffer | Uint8Array | null>;
}

function isUsableNativeImage(image: NativeImageLike | null | undefined): image is NativeImageLike {
  if (!image) return false;
  try {
    if (typeof image.isEmpty === "function" && image.isEmpty()) return false;
    if (typeof image.toPNG !== "function") return false;
    return true;
  } catch {
    return false;
  }
}

function isUniformImage(image: NativeImageLike): boolean {
  try {
    if (typeof image.toBitmap !== "function") return false;
    const bitmap = image.toBitmap();
    if (!Buffer.isBuffer(bitmap) || bitmap.length < 8) return true;
    const step = Math.max(4, Math.floor(bitmap.length / 2048 / 4) * 4);
    const first = bitmap.subarray(0, 4);
    for (let offset = 4; offset + 3 < bitmap.length; offset += step) {
      if (
        bitmap[offset] !== first[0] ||
        bitmap[offset + 1] !== first[1] ||
        bitmap[offset + 2] !== first[2] ||
        bitmap[offset + 3] !== first[3]
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function imageToPngDataUrl(
  image: NativeImageLike,
  maxBytes: number,
  maxDimension: number,
): { buffer: Buffer; dataUrl: string; width: number; height: number; bytes: number } | null {
  try {
    if (typeof image.toPNG !== "function") return null;
    const png = image.toPNG();
    if (!Buffer.isBuffer(png) || !isPngBuffer(png) || png.length <= 100) return null;
    if (png.length > maxBytes) return null;
    const dims = pngDimensions(png);
    if (!dims || dims.width > maxDimension || dims.height > maxDimension) return null;
    return {
      buffer: png,
      dataUrl: `data:image/png;base64,${png.toString("base64")}`,
      width: dims.width,
      height: dims.height,
      bytes: png.length,
    };
  } catch {
    return null;
  }
}

function pngBufferToCapture(
  raw: unknown,
  maxBytes: number,
  maxDimension: number,
): { buffer: Buffer; dataUrl: string; width: number; height: number; bytes: number } | null {
  try {
    if (!raw) return null;
    const buffer = Buffer.isBuffer(raw) ? raw : raw instanceof Uint8Array ? Buffer.from(raw) : null;
    if (!buffer || buffer.length <= 100 || buffer.length > maxBytes || !isPngBuffer(buffer)) return null;
    const dims = pngDimensions(buffer);
    if (!dims || dims.width > maxDimension || dims.height > maxDimension) return null;
    return {
      buffer,
      dataUrl: `data:image/png;base64,${buffer.toString("base64")}`,
      width: dims.width,
      height: dims.height,
      bytes: buffer.length,
    };
  } catch {
    return null;
  }
}

export async function pickBrowserElement(
  webContents: PickerWebContentsLike | null | undefined,
  options: PickBrowserElementOptions = {},
): Promise<VisualBrowserPickResult> {
  if (!webContents || typeof webContents.executeJavaScript !== "function" || typeof webContents.capturePage !== "function") {
    return { ok: false, code: "ENOBROWSER", error: "Embedded browser is not available" };
  }
  try {
    if (typeof webContents.isDestroyed === "function" && webContents.isDestroyed()) {
      return { ok: false, code: "ENOBROWSER", error: "Embedded browser tab is closed" };
    }
  } catch {}
  let pageUrl = "";
  let pageTitle = "";
  try {
    pageUrl = typeof webContents.getURL === "function" ? String(webContents.getURL() || "") : "";
    pageTitle = typeof webContents.getTitle === "function" ? String(webContents.getTitle() || "") : "";
  } catch {}
  const safeUrl = sanitizeBrowserUrl(pageUrl);
  if (!safeUrl) {
    return { ok: false, code: "ENOPAGE", error: "Open a web page in the embedded browser first" };
  }
  const timeoutMs = clampNumber(options.timeoutMs, 100, 120_000, VISUAL_PICK_TIMEOUT_MS);
  const maxBytes = clampNumber(options.maxBytes, 1024, 64 * 1024 * 1024, VISUAL_MAX_IMAGE_BYTES);
  const maxDimension = clampNumber(options.maxDimension, 16, 16_384, VISUAL_MAX_IMAGE_DIMENSION);

  let rawResult: any;
  try {
    const pending = webContents.executeJavaScript(buildElementPickerScript(), true);
    rawResult = await withTimeout(pending, timeoutMs, "Timed out waiting for element selection");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("Timed out waiting for element selection")) {
      try {
        void webContents.executeJavaScript(cancelElementPickerScript(), true).catch(() => {});
      } catch {}
      return { ok: false, code: "ETIMEDOUT", error: "Timed out waiting for element selection" };
    }
    return { ok: false, code: "ECLOSED", error: "Browser page changed or closed before an element was selected" };
  }
  if (!rawResult || typeof rawResult !== "object") {
    return { ok: false, code: "EINVAL", error: "Element selection returned no data" };
  }
  if (rawResult.cancelled === true) {
    return { ok: false, cancelled: true, code: "ECANCELLED", error: "Selection cancelled" };
  }
  if (isPasswordPickerResult(rawResult)) {
    return { ok: false, code: "EPASSWORD", error: "Password fields cannot be captured" };
  }
  const metadata = sanitizeBrowserElementMetadata(rawResult.metadata);
  if (!metadata) {
    return { ok: false, code: "EINVAL", error: "Could not read element metadata" };
  }
  // Prefer the live page URL/title from the browser view (sanitized, credential-free).
  if (safeUrl) metadata.pageUrl = safeUrl;
  if (pageTitle) metadata.pageTitle = cleanVisualText(redactVisualSecrets(pageTitle), VISUAL_MAX_TITLE_CHARS);

  let captured: { buffer: Buffer; dataUrl: string; width: number; height: number; bytes: number } | null = null;
  const rect = metadata.rect;
  const rectValid = rect.width >= 2 && rect.height >= 2;
  const cropRect = rectValid
    ? {
        x: Math.max(0, rect.x),
        y: Math.max(0, rect.y),
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height),
      }
    : null;
  if (cropRect) {
    try {
      const cropped = await webContents.capturePage(cropRect);
      if (isUsableNativeImage(cropped) && !isUniformImage(cropped)) {
        captured = imageToPngDataUrl(cropped, maxBytes, maxDimension);
      }
    } catch {
      captured = null;
    }
  }
  const fallback = typeof options.captureFallback === "function" ? options.captureFallback : null;
  if (!captured && fallback && cropRect) {
    try {
      captured = pngBufferToCapture(await fallback(cropRect), maxBytes, maxDimension);
    } catch {
      captured = null;
    }
  }
  if (!captured) {
    try {
      const full = await webContents.capturePage();
      if (isUsableNativeImage(full)) {
        captured = imageToPngDataUrl(full, maxBytes, maxDimension);
      }
    } catch {
      captured = null;
    }
  }
  if (!captured && fallback) {
    try {
      captured = pngBufferToCapture(await fallback(null), maxBytes, maxDimension);
    } catch {
      captured = null;
    }
  }
  if (!captured) {
    return { ok: false, code: "ECAPTURE", error: "Could not capture the selected element" };
  }
  return {
    ok: true,
    metadata,
    screenshotDataUrl: captured.dataUrl,
    width: captured.width,
    height: captured.height,
    bytes: captured.bytes,
    caption: buildElementCaption(metadata),
  };
}

// ---------------------------------------------------------------------------
// Service wrapper used by main.ts (all Electron pieces injected)
// ---------------------------------------------------------------------------

export class VisualContextService {
  private deps: VisualServiceDeps;

  constructor(deps: VisualServiceDeps) {
    this.deps = deps;
  }

  listSources(): Promise<VisualSourceListResult> {
    return listCaptureSources({
      desktopCapturer: this.deps.desktopCapturer,
      sourcesTimeoutMs: this.deps.sourcesTimeoutMs,
    });
  }

  captureSource(sourceId: unknown, options: { maxWidth?: number; maxHeight?: number } = {}): Promise<VisualCaptureResult> {
    return captureSourceWithDeps(
      {
        desktopCapturer: this.deps.desktopCapturer,
        screen: this.deps.screen,
        captureTimeoutMs: this.deps.captureTimeoutMs,
      },
      sourceId,
      options,
    );
  }

  saveCapture(input: SaveCaptureInput, options: SaveCaptureOptions = {}): CaptureArtifact {
    return saveCaptureArtifact(this.deps.configRoot, input, options);
  }

  deleteCapture(id: unknown): { deleted: boolean; id: string } {
    return deleteCaptureArtifact(this.deps.configRoot, id);
  }

  copyClipboard(dataUrl: unknown): Promise<VisualClipboardResult> {
    return copyPngToClipboard(dataUrl, {
      clipboard: this.deps.clipboard,
      nativeImage: this.deps.nativeImage,
      clipboardItem: this.deps.clipboardItem,
    });
  }

  readClipboard(): Promise<string | null> {
    return readClipboardPng({
      clipboard: this.deps.clipboard,
      nativeImage: this.deps.nativeImage,
    });
  }
}
