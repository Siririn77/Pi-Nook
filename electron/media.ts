/**
 * Remote image fetching for rich assistant messages.
 *
 * Follows the same SSRF discipline as scrape.ts: http(s) only, no credentials,
 * every hostname is resolved and all addresses must be public, each redirect is
 * revalidated, and the TCP connection is pinned to the validated address.
 * Only raster image MIME types are accepted (SVG is rejected), response size,
 * timeout and redirects are bounded, and successful results are kept in a
 * small in-memory LRU cache.
 */
import { requestPinned, validateScrapeUrl } from "./scrape.ts";

export const MEDIA_TIMEOUT_MS = 10_000;
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const MEDIA_MAX_REDIRECTS = 5;
export const MEDIA_CACHE_LIMIT = 32;
export const MEDIA_CACHE_MAX_BYTES = 48 * 1024 * 1024;

export const REMOTE_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
]);

export interface RemoteImageOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Test/internal hook only: allows loopback/private hosts for fixture tests. */
  allowPrivateHosts?: boolean;
}

export interface RemoteImageResult {
  url: string;
  finalUrl: string;
  mimeType: string;
  bytes: number;
  dataUrl: string;
  cached?: boolean;
}

export function normalizeImageMime(value: string): string {
  const mime = String(value || "").split(";")[0].trim().toLowerCase();
  if (mime === "image/jpg" || mime === "image/pjpeg") return "image/jpeg";
  if (mime === "image/x-png") return "image/png";
  if (mime === "image/x-ms-bmp" || mime === "image/x-windows-bmp") return "image/bmp";
  return mime;
}

export function sniffImageMime(body: Buffer): string | null {
  if (!Buffer.isBuffer(body) || body.length < 2) return null;
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "image/jpeg";
  if (body.length >= 6) {
    const gif = body.toString("ascii", 0, 6);
    if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  }
  if (body.length >= 12 && body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  if (body.length >= 2 && body.toString("ascii", 0, 2) === "BM") return "image/bmp";
  if (body.length >= 12 && body.toString("ascii", 4, 8) === "ftyp") {
    const brands = body.subarray(8, Math.min(body.length, 40)).toString("ascii").toLowerCase();
    if (brands.includes("avif") || brands.includes("avis")) return "image/avif";
  }
  return null;
}

export class RemoteImageService {
  private cache = new Map<string, RemoteImageResult>();
  private cachedBytes = 0;
  private inflight = new Map<string, Promise<RemoteImageResult>>();

  clearCache(): void {
    this.cache.clear();
    this.cachedBytes = 0;
  }

  private getCached(key: string): RemoteImageResult | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry;
  }

  private putCached(key: string, result: RemoteImageResult): void {
    const existing = this.cache.get(key);
    if (existing) {
      this.cachedBytes -= existing.bytes;
      this.cache.delete(key);
    }
    this.cache.set(key, result);
    this.cachedBytes += result.bytes;
    while (this.cache.size > MEDIA_CACHE_LIMIT || (this.cache.size > 1 && this.cachedBytes > MEDIA_CACHE_MAX_BYTES)) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      if (oldest) this.cachedBytes -= oldest.bytes;
      this.cache.delete(oldestKey);
    }
  }

  async fetchImage(rawUrl: string, options: RemoteImageOptions = {}): Promise<RemoteImageResult> {
    const requested = String(rawUrl || "").trim();
    if (!requested) throw new Error("Image URL is required");
    const cached = this.getCached(requested);
    if (cached) return { ...cached, url: requested, cached: true };
    const running = this.inflight.get(requested);
    if (running) {
      const result = await running;
      return { ...result, url: requested, cached: true };
    }
    const job = this.fetchImageUncached(requested, options);
    this.inflight.set(requested, job);
    try {
      return await job;
    } finally {
      if (this.inflight.get(requested) === job) this.inflight.delete(requested);
    }
  }

  private async fetchImageUncached(requested: string, options: RemoteImageOptions): Promise<RemoteImageResult> {
    const timeoutMs = Math.max(500, Math.min(60_000, Number(options.timeoutMs) || MEDIA_TIMEOUT_MS));
    const maxBytes = Math.max(1024, Math.min(32 * 1024 * 1024, Number(options.maxBytes) || MEDIA_MAX_BYTES));
    const maxRedirects = Math.max(
      0,
      Math.min(10, Number.isFinite(options.maxRedirects) ? Number(options.maxRedirects) : MEDIA_MAX_REDIRECTS),
    );

    let currentUrl = requested;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const validated = await validateScrapeUrl(currentUrl, { allowPrivateHosts: options.allowPrivateHosts });
      const response = await requestPinned(validated, "GET", {
        timeoutMs,
        maxBytes,
        headers: {
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/bmp;q=0.9,*/*;q=0.1",
          "Accept-Encoding": "identity",
        },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.location;
        if (!location || Array.isArray(location)) {
          throw new Error(`Redirect ${response.status} without a valid Location header`);
        }
        if (hop === maxRedirects) throw new Error(`Too many redirects (max ${maxRedirects})`);
        currentUrl = new URL(location, validated.url).toString();
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`HTTP ${response.status} while fetching image ${validated.url.href}`);
      }
      if (response.truncated || response.body.length > maxBytes) {
        throw new Error(`Image exceeds the ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
      }
      if (response.body.length === 0) throw new Error("Image response is empty");
      const rawContentType = response.headers["content-type"];
      const contentTypeHeader = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType || "";
      const headerMime = normalizeImageMime(contentTypeHeader);
      if (!headerMime || !REMOTE_IMAGE_MIME_TYPES.has(headerMime)) {
        throw new Error(`Unsupported image content type: ${headerMime || "unknown"}`);
      }
      const sniffed = sniffImageMime(response.body);
      if (!sniffed || !REMOTE_IMAGE_MIME_TYPES.has(sniffed)) throw new Error("Response is not a raster image");
      if (sniffed !== headerMime) throw new Error(`Image content type mismatch: ${headerMime} vs ${sniffed}`);
      const result: RemoteImageResult = {
        url: requested,
        finalUrl: validated.url.href,
        mimeType: sniffed,
        bytes: response.body.length,
        dataUrl: `data:${sniffed};base64,${response.body.toString("base64")}`,
      };
      this.putCached(requested, result);
      return result;
    }
    throw new Error(`Too many redirects (max ${maxRedirects})`);
  }
}

export async function fetchRemoteImage(rawUrl: string, options: RemoteImageOptions = {}): Promise<RemoteImageResult> {
  return new RemoteImageService().fetchImage(rawUrl, options);
}
