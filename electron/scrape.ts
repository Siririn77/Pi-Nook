/**
 * Scrape / readable extraction for the browser + search layer.
 *
 * Network access is guarded against SSRF: only http(s), no credentials, every
 * hostname is resolved and all resolved addresses must be public; each redirect
 * is revalidated with the same rules and the actual TCP connection is pinned to
 * the validated address via a custom lookup. Response size, timeout and
 * content-type are bounded.
 */
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

export const SCRAPE_TIMEOUT_MS = 10_000;
export const SCRAPE_MAX_BYTES = 8 * 1024 * 1024;
export const SCRAPE_MAX_REDIRECTS = 5;
export const SCRAPE_MAX_CHARS = 160_000;

const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

export interface ScrapeOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  maxChars?: number;
  /** Test/internal hook only: allows loopback/private hosts for fixture tests. */
  allowPrivateHosts?: boolean;
  hostedProvider?: "jina" | "firecrawl" | null;
  hostedOptIn?: boolean;
  jinaApiKey?: string;
  firecrawlApiKey?: string;
  firecrawlBaseUrl?: string;
}

export interface ScrapeLink {
  text: string;
  url: string;
}

export interface ScrapeResult {
  url: string;
  finalUrl: string;
  title: string;
  byline: string;
  excerpt: string;
  markdown: string;
  text: string;
  links: ScrapeLink[];
  contentType: string;
  bytes: number;
  truncated: boolean;
  hosted: boolean;
  fetchedAt: number;
}

export interface ValidatedScrapeUrl {
  url: URL;
  hostname: string;
  address: string;
  family: 4 | 6;
  addresses: Array<{ address: string; family: 4 | 6 }>;
}

function parseIPv4(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    nums.push(num);
  }
  return nums;
}

export function isPrivateIPv4(value: string): boolean {
  const parts = parseIPv4(value);
  if (!parts) return false;
  const [a, b] = parts;
  if (a === 0) return true; // unspecified / "this network"
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && parts[2] === 100) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function parseIPv6Bytes(value: string): number[] | null {
  let input = value.trim().toLowerCase();
  if (!input) return null;
  const zoneIndex = input.indexOf("%");
  if (zoneIndex >= 0) input = input.slice(0, zoneIndex);
  if (input.includes(".")) {
    const lastColon = input.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = parseIPv4(input.slice(lastColon + 1));
    if (!v4) return null;
    input = `${input.slice(0, lastColon)}:${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const doubleColon = input.indexOf("::");
  let head: string[];
  let tail: string[];
  if (doubleColon >= 0) {
    const left = input.slice(0, doubleColon);
    const right = input.slice(doubleColon + 2);
    head = left ? left.split(":") : [];
    tail = right ? right.split(":") : [];
  } else {
    head = input.split(":");
    tail = [];
  }
  const groups = [...head, ...tail];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  const total = groups.length;
  const missing = 8 - total;
  if (doubleColon < 0 && missing !== 0) return null;
  if (doubleColon >= 0 && missing < 1) return null;
  const full = [...head, ...Array(Math.max(1, missing)).fill("0"), ...tail];
  if (full.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of full) {
    const num = parseInt(group, 16);
    bytes.push((num >> 8) & 0xff, num & 0xff);
  }
  return bytes;
}

export function isPrivateIPv6(value: string): boolean {
  const bytes = parseIPv6Bytes(value);
  if (!bytes) return false;
  const allZero = bytes.every((b) => b === 0);
  if (allZero) return true;
  // ::1 loopback
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) return true;
  if ((bytes[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (bytes[0] === 0xff) return true; // multicast
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  const prefixZero = bytes.slice(0, 10).every((b) => b === 0);
  if (prefixZero && ((bytes[10] === 0xff && bytes[11] === 0xff) || (bytes[10] === 0 && bytes[11] === 0))) {
    const v4 = `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
    if (isPrivateIPv4(v4)) return true;
  }
  // 6to4 2002::/16 embeds IPv4 in bytes 2..5
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    const v4 = `${bytes[2]}.${bytes[3]}.${bytes[4]}.${bytes[5]}`;
    if (isPrivateIPv4(v4)) return true;
  }
  // Documentation range 2001:db8::/32
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  return false;
}

export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPrivateIPv4(address);
  if (family === 6) return isPrivateIPv6(address);
  return false;
}

function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
}

export async function validateScrapeUrl(rawUrl: string, options: ScrapeOptions = {}): Promise<ValidatedScrapeUrl> {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Invalid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with credentials are not allowed");
  }
  if (!parsed.hostname) throw new Error("URL has no hostname");
  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) throw new Error("URL has no hostname");
  if (!options.allowPrivateHosts) {
    if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
      throw new Error(`Blocked private host: ${hostname}`);
    }
  }
  const literalFamily = net.isIP(hostname);
  if (literalFamily === 4 || literalFamily === 6) {
    if (!options.allowPrivateHosts && isPrivateAddress(hostname)) {
      throw new Error(`Blocked private address: ${hostname}`);
    }
    return {
      url: parsed,
      hostname,
      address: hostname,
      family: literalFamily,
      addresses: [{ address: hostname, family: literalFamily }],
    };
  }
  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new Error(`DNS lookup failed for ${hostname}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!resolved || resolved.length === 0) throw new Error(`DNS lookup returned no addresses for ${hostname}`);
  const addresses: Array<{ address: string; family: 4 | 6 }> = [];
  for (const entry of resolved) {
    const family = entry.family === 6 ? 6 : 4;
    if (!options.allowPrivateHosts && isPrivateAddress(entry.address)) {
      throw new Error(`Blocked private address for ${hostname}: ${entry.address}`);
    }
    addresses.push({ address: entry.address, family });
  }
  const first = addresses[0];
  return { url: parsed, hostname, address: first.address, family: first.family, addresses };
}

interface RawFetchResult {
  url: string;
  status: number;
  contentType: string;
  body: Buffer;
  truncated: boolean;
}

export function requestPinned(
  validated: ValidatedScrapeUrl,
  method: string,
  options: { timeoutMs: number; maxBytes: number; headers?: Record<string, string> },
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const target = validated.url;
    const port = target.port ? Number(target.port) : target.protocol === "https:" ? 443 : 80;
    const lib = target.protocol === "https:" ? https : http;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const req = lib.request(
      {
        hostname: validated.hostname,
        port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: {
          Host: target.host,
          "User-Agent": BROWSER_UA,
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": "identity",
          ...(options.headers || {}),
        },
        servername: target.protocol === "https:" && !net.isIP(validated.hostname) ? validated.hostname : undefined,
        lookup: (_hostname: string, lookupOptions: any, callback: any) => {
          const opts = typeof lookupOptions === "function" ? {} : lookupOptions || {};
          if (opts && opts.all) {
            (typeof lookupOptions === "function" ? lookupOptions : callback)(null, [{ address: validated.address, family: validated.family }]);
          } else {
            (typeof lookupOptions === "function" ? lookupOptions : callback)(null, validated.address, validated.family);
          }
        },
        timeout: options.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        res.on("data", (chunk: Buffer) => {
          if (truncated) return;
          const remaining = options.maxBytes - total;
          if (chunk.length > remaining) {
            if (remaining > 0) {
              chunks.push(chunk.subarray(0, remaining));
              total += remaining;
            }
            truncated = true;
            res.destroy();
            return;
          }
          chunks.push(chunk);
          total += chunk.length;
        });
        res.on("end", () => {
          finish(() =>
            resolve({
              status: res.statusCode || 0,
              headers: res.headers as Record<string, string | string[] | undefined>,
              body: Buffer.concat(chunks),
              truncated,
            }),
          );
        });
        res.on("close", () => {
          if (settled) return;
          finish(() =>
            resolve({
              status: res.statusCode || 0,
              headers: res.headers as Record<string, string | string[] | undefined>,
              body: Buffer.concat(chunks),
              truncated,
            }),
          );
        });
        res.on("error", (error) => finish(() => reject(error)));
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${options.timeoutMs}ms`));
    });
    req.on("error", (error) => finish(() => reject(error)));
    req.end();
  });
}

export async function fetchScrape(rawUrl: string, options: ScrapeOptions = {}): Promise<RawFetchResult> {
  const timeoutMs = Math.max(500, Math.min(60_000, Number(options.timeoutMs) || SCRAPE_TIMEOUT_MS));
  const maxBytes = Math.max(1024, Math.min(64 * 1024 * 1024, Number(options.maxBytes) || SCRAPE_MAX_BYTES));
  const maxRedirects = Math.max(0, Math.min(10, Number.isFinite(options.maxRedirects) ? Number(options.maxRedirects) : SCRAPE_MAX_REDIRECTS));
  let currentUrl = rawUrl;
  let method = "GET";
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await validateScrapeUrl(currentUrl, options);
    const response = await requestPinned(validated, method, { timeoutMs, maxBytes });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location;
      if (!location || Array.isArray(location)) {
        throw new Error(`Redirect ${response.status} without a valid Location header`);
      }
      if (hop === maxRedirects) throw new Error(`Too many redirects (max ${maxRedirects})`);
      const next = new URL(location, validated.url).toString();
      currentUrl = next;
      if (response.status === 303) method = "GET";
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`HTTP ${response.status} while fetching ${validated.url.href}`);
    }
    const contentTypeHeader = response.headers["content-type"];
    const contentType = (Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : contentTypeHeader || "").split(";")[0].trim().toLowerCase();
    if (!contentType || !/^(text\/html|application\/xhtml\+xml|text\/plain)$/.test(contentType)) {
      throw new Error(`Unsupported content type: ${contentType || "unknown"}`);
    }
    return {
      url: validated.url.href,
      status: response.status,
      contentType,
      body: response.body,
      truncated: response.truncated,
    };
  }
  throw new Error(`Too many redirects (max ${maxRedirects})`);
}

function cleanText(value: unknown, max = 4000): string {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function extractReadable(html: string, baseUrl = "", maxChars = SCRAPE_MAX_CHARS): {
  title: string;
  byline: string;
  excerpt: string;
  markdown: string;
  text: string;
  links: ScrapeLink[];
  truncated: boolean;
} {
  const input = String(html || "");
  let document: any = null;
  try {
    const parsed = parseHTML(input);
    document = parsed.document || parsed;
  } catch {
    document = null;
  }
  let article: any = null;
  if (document) {
    try {
      const reader = new Readability(document, { charThreshold: 60, keepClasses: false, disableJSONLD: true });
      article = reader.parse();
    } catch {
      article = null;
    }
  }
  const rawTitle = cleanText(article?.title || (document?.querySelector?.("title")?.textContent ?? ""), 300);
  let fallbackTitle = rawTitle;
  if (!fallbackTitle && baseUrl) {
    try {
      fallbackTitle = new URL(baseUrl).hostname;
    } catch {}
  }
  const contentHtml = String(article?.content || document?.body?.innerHTML || input);
  let markdown = "";
  try {
    const turndown = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      bulletListMarker: "-",
    });
    turndown.remove(["script", "style", "noscript", "template", "iframe"]);
    markdown = turndown.turndown(contentHtml);
  } catch {
    markdown = "";
  }
  let text = cleanText(article?.textContent || document?.body?.textContent || input, SCRAPE_MAX_CHARS * 2);
  if (!markdown.trim()) {
    // Fallback: plain text paragraph extraction when Readability/turndown yield nothing.
    markdown = text;
  }
  markdown = markdown.replace(/\n{3,}/g, "\n\n").trim();
  if (markdown.length > maxChars) markdown = `${markdown.slice(0, maxChars)}…`;
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}…`;
  const links: ScrapeLink[] = [];
  const seen = new Set<string>();
  const anchors = document?.querySelectorAll?.("a[href]") || [];
  for (const anchor of Array.from(anchors) as any[]) {
    const href = String(anchor.getAttribute?.("href") || "").trim();
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) continue;
    let absolute = href;
    try {
      absolute = baseUrl ? new URL(href, baseUrl).toString() : new URL(href).toString();
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(absolute) || seen.has(absolute)) continue;
    seen.add(absolute);
    links.push({ text: cleanText(anchor.textContent, 160), url: absolute });
    if (links.length >= 40) break;
  }
  return {
    title: fallbackTitle || "Untitled",
    byline: cleanText(article?.byline, 200),
    excerpt: cleanText(article?.excerpt, 600),
    markdown,
    text,
    links,
    truncated: markdown.length >= maxChars || text.length >= maxChars,
  };
}

async function fetchHostedScrape(rawUrl: string, options: ScrapeOptions): Promise<ScrapeResult> {
  if (!options.hostedOptIn) {
    throw new Error("Hosted scraping is disabled by default — enable scrape.hostedOptIn to opt in");
  }
  const provider = options.hostedProvider || "jina";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || SCRAPE_TIMEOUT_MS);
  try {
    if (provider === "jina") {
      const response = await fetch(`https://r.jina.ai/${rawUrl}`, {
        method: "GET",
        headers: {
          Accept: "text/plain",
          ...(options.jinaApiKey ? { Authorization: `Bearer ${options.jinaApiKey}` } : {}),
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Jina Reader HTTP ${response.status}`);
      const markdown = (await response.text()).slice(0, options.maxChars || SCRAPE_MAX_CHARS);
      const title = cleanText(markdown.match(/^Title:\s*(.+)$/m)?.[1] || new URL(rawUrl).hostname, 300);
      return {
        url: rawUrl,
        finalUrl: rawUrl,
        title,
        byline: "",
        excerpt: "",
        markdown,
        text: cleanText(markdown, options.maxChars || SCRAPE_MAX_CHARS),
        links: [],
        contentType: "text/markdown",
        bytes: Buffer.byteLength(markdown),
        truncated: markdown.length >= (options.maxChars || SCRAPE_MAX_CHARS),
        hosted: true,
        fetchedAt: Date.now(),
      };
    }
    if (provider === "firecrawl") {
      const base = (options.firecrawlBaseUrl || "https://api.firecrawl.dev").replace(/\/+$/, "");
      const response = await fetch(`${base}/v2/scrape`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(options.firecrawlApiKey ? { Authorization: `Bearer ${options.firecrawlApiKey}` } : {}),
        },
        body: JSON.stringify({ url: rawUrl, formats: ["markdown"] }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Firecrawl HTTP ${response.status}`);
      const data: any = await response.json();
      const result = data?.data || data || {};
      const markdown = String(result.markdown || "").slice(0, options.maxChars || SCRAPE_MAX_CHARS);
      if (!markdown) throw new Error("Firecrawl returned no markdown");
      return {
        url: rawUrl,
        finalUrl: rawUrl,
        title: cleanText(result.metadata?.title || new URL(rawUrl).hostname, 300),
        byline: "",
        excerpt: cleanText(result.metadata?.description, 600),
        markdown,
        text: cleanText(markdown, options.maxChars || SCRAPE_MAX_CHARS),
        links: [],
        contentType: "text/markdown",
        bytes: Buffer.byteLength(markdown),
        truncated: markdown.length >= (options.maxChars || SCRAPE_MAX_CHARS),
        hosted: true,
        fetchedAt: Date.now(),
      };
    }
    throw new Error(`Unknown hosted scrape provider: ${provider}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function scrapePage(rawUrl: string, options: ScrapeOptions = {}): Promise<ScrapeResult> {
  if (options.hostedProvider) {
    return await fetchHostedScrape(rawUrl, options);
  }
  const fetched = await fetchScrape(rawUrl, options);
  const html = fetched.body.toString("utf8");
  const maxChars = Math.max(2000, Math.min(1_000_000, Number(options.maxChars) || SCRAPE_MAX_CHARS));
  const extracted = extractReadable(html, fetched.url, maxChars);
  return {
    url: rawUrl,
    finalUrl: fetched.url,
    title: extracted.title,
    byline: extracted.byline,
    excerpt: extracted.excerpt,
    markdown: extracted.markdown,
    text: extracted.text,
    links: extracted.links,
    contentType: fetched.contentType,
    bytes: fetched.body.length,
    truncated: fetched.truncated || extracted.truncated,
    hosted: false,
    fetchedAt: Date.now(),
  };
}
