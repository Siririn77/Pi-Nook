/**
 * Nocturne Search — provider chain with secret-safe config, TTL/LRU cache and
 * normalized results. All API keys stay in the main process; the renderer only
 * ever sees masked metadata. Config lives in <agentDir>/web-search.json (0600).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SEARCH_PROVIDER_IDS = [
  "searxng",
  "exa",
  "brave",
  "tavily",
  "ollama",
  "firecrawl",
  "jina",
  "duckduckgo",
] as const;
export type SearchProviderId = (typeof SEARCH_PROVIDER_IDS)[number];

export const DEFAULT_SEARCH_ORDER: SearchProviderId[] = [...SEARCH_PROVIDER_IDS];
const PROVIDER_LABELS: Record<SearchProviderId, string> = {
  searxng: "SearXNG",
  exa: "Exa",
  brave: "Brave Search",
  tavily: "Tavily",
  ollama: "Ollama Web Search",
  firecrawl: "Firecrawl",
  jina: "Jina Search",
  duckduckgo: "DuckDuckGo (keyless fallback)",
};
const ENV_KEYS: Record<SearchProviderId, { key?: string; base?: string[] }> = {
  searxng: { base: ["SEARXNG_BASE_URL", "SEARXNG_URL"] },
  exa: { key: "EXA_API_KEY", base: ["EXA_BASE_URL"] },
  brave: { key: "BRAVE_API_KEY", base: ["BRAVE_SEARCH_BASE_URL"] },
  tavily: { key: "TAVILY_API_KEY", base: ["TAVILY_BASE_URL"] },
  ollama: { key: "OLLAMA_API_KEY", base: ["OLLAMA_BASE_URL"] },
  firecrawl: { key: "FIRECRAWL_API_KEY", base: ["FIRECRAWL_BASE_URL"] },
  jina: { key: "JINA_API_KEY", base: ["JINA_SEARCH_BASE_URL"] },
  duckduckgo: { base: ["DUCKDUCKGO_BASE_URL"] },
};
const DEFAULT_BASES: Record<SearchProviderId, string> = {
  searxng: "",
  exa: "https://api.exa.ai",
  brave: "https://api.search.brave.com/res/v1",
  tavily: "https://api.tavily.com",
  ollama: "https://ollama.com",
  firecrawl: "https://api.firecrawl.dev",
  jina: "https://s.jina.ai",
  duckduckgo: "https://html.duckduckgo.com/html/",
};
const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

export interface SearchProviderConfig {
  apiKey?: string;
  baseUrl?: string;
  enabled?: boolean;
}

export interface SearchConfigFile {
  order?: string[];
  providers?: Record<string, SearchProviderConfig>;
  /** Legacy aliases from pi-web-access style configs. */
  searxngBaseUrl?: string;
  searxngUrl?: string;
  scrape?: { hostedOptIn?: boolean; timeoutMs?: number; maxBytes?: number };
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  provider: SearchProviderId;
  domain: string;
}

export interface SearchAttempt {
  provider: SearchProviderId;
  ok: boolean;
  ms: number;
  count: number;
  error?: string;
  skipped?: boolean;
}

export interface SearchQueryResult {
  ok: boolean;
  query: string;
  provider: SearchProviderId | "";
  results: SearchResultItem[];
  attempts: SearchAttempt[];
  cached: boolean;
  tookMs: number;
  errors: string[];
}

export interface PublicProviderInfo {
  id: SearchProviderId;
  label: string;
  configured: boolean;
  enabled: boolean;
  source: "config" | "env" | "none";
  keyMasked: string;
  baseUrl: string;
  needsKey: boolean;
}

export interface PublicSearchConfig {
  order: SearchProviderId[];
  providers: PublicProviderInfo[];
  scrape: { hostedOptIn: boolean; timeoutMs: number; maxBytes: number };
  configPath: string;
  parseError: string | null;
}

export interface SearchConfigPatch {
  order?: string[];
  providers?: Record<string, { apiKey?: string; baseUrl?: string; enabled?: boolean; clearKey?: boolean }>;
  scrape?: { hostedOptIn?: boolean; timeoutMs?: number; maxBytes?: number };
  reset?: boolean;
}

export interface ProviderTestResult {
  ok: boolean;
  provider: SearchProviderId;
  ms: number;
  count: number;
  error?: string;
  titles?: string[];
}

export function webSearchConfigPath(agentDir: string): string {
  return path.join(agentDir, "web-search.json");
}

function readConfigFile(agentDir: string): { config: SearchConfigFile; error: string | null } {
  const file = webSearchConfigPath(agentDir);
  if (!existsSync(file)) return { config: {}, error: null };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { config: {}, error: "web-search.json must contain a JSON object" };
    }
    return { config: parsed as SearchConfigFile, error: null };
  } catch (error) {
    return { config: {}, error: `Invalid web-search.json: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function writeConfigFile(agentDir: string, config: SearchConfigFile): void {
  const file = webSearchConfigPath(agentDir);
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {}
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {}
}

export function normalizeProviderId(value: unknown): SearchProviderId | null {
  const id = String(value ?? "").trim().toLowerCase();
  return (SEARCH_PROVIDER_IDS as readonly string[]).includes(id) ? (id as SearchProviderId) : null;
}

export function normalizeBaseUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (parsed.username || parsed.password) return "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function envValue(names?: string[]): string {
  if (!names) return "";
  for (const name of names) {
    const value = process.env[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function resolveProviderRuntime(agentDir: string, id: SearchProviderId): {
  apiKey: string;
  baseUrl: string;
  enabled: boolean;
  source: "config" | "env" | "none";
  needsKey: boolean;
} {
  const { config } = readConfigFile(agentDir);
  const entry = config.providers?.[id] || {};
  const env = ENV_KEYS[id];
  const configKey = typeof entry.apiKey === "string" ? entry.apiKey.trim() : "";
  const envKey = envValue(env.key ? [env.key] : undefined);
  const apiKey = configKey || envKey;
  let configBase = normalizeBaseUrl(entry.baseUrl);
  if (!configBase && id === "searxng") {
    configBase = normalizeBaseUrl(config.searxngBaseUrl || config.searxngUrl);
  }
  const envBase = normalizeBaseUrl(envValue(env.base));
  const baseUrl = configBase || envBase || DEFAULT_BASES[id];
  const source: "config" | "env" | "none" = configKey
    ? "config"
    : envKey
      ? "env"
      : id === "searxng" && configBase
        ? "config"
        : id === "searxng" && envBase
          ? "env"
          : "none";
  const enabled = entry.enabled !== false;
  const needsKey = id !== "searxng" && id !== "duckduckgo";
  return { apiKey, baseUrl, enabled, source, needsKey };
}

function maskKey(key: string): string {
  if (!key) return "";
  if (key.length <= 4) return "••••••••";
  return `••••••••${key.slice(-4)}`;
}

export function getPublicSearchConfig(agentDir: string): PublicSearchConfig {
  const { config, error } = readConfigFile(agentDir);
  const savedOrder = Array.isArray(config.order) ? config.order.map(normalizeProviderId).filter(Boolean) as SearchProviderId[] : [];
  const order = [...new Set([...savedOrder, ...DEFAULT_SEARCH_ORDER])];
  const providers = SEARCH_PROVIDER_IDS.map((id) => {
    const runtime = resolveProviderRuntime(agentDir, id);
    const configured = runtime.needsKey ? Boolean(runtime.apiKey) : id === "searxng" ? Boolean(runtime.baseUrl) : true;
    return {
      id,
      label: PROVIDER_LABELS[id],
      configured,
      enabled: runtime.enabled,
      source: runtime.source,
      keyMasked: maskKey(runtime.apiKey),
      baseUrl: runtime.baseUrl,
      needsKey: runtime.needsKey,
    };
  });
  return {
    order,
    providers,
    scrape: {
      hostedOptIn: Boolean(config.scrape?.hostedOptIn),
      timeoutMs: Number(config.scrape?.timeoutMs) || 0,
      maxBytes: Number(config.scrape?.maxBytes) || 0,
    },
    configPath: webSearchConfigPath(agentDir),
    parseError: error,
  };
}

export function updateSearchConfig(agentDir: string, patch: SearchConfigPatch): PublicSearchConfig {
  const { config } = readConfigFile(agentDir);
  const next: SearchConfigFile = {
    ...config,
    providers: { ...(config.providers || {}) },
    scrape: { ...(config.scrape || {}) },
  };
  if (patch?.reset) {
    const resetProviders: Record<string, SearchProviderConfig> = {};
    // Reset returns to defaults; API keys are cleared as requested by reset.
    next.order = [...DEFAULT_SEARCH_ORDER];
    next.providers = resetProviders;
    next.scrape = {};
  } else {
    if (Array.isArray(patch?.order)) {
      const normalized = patch.order.map(normalizeProviderId).filter(Boolean) as SearchProviderId[];
      const seen = new Set<string>();
      const order: SearchProviderId[] = [];
      for (const id of normalized) {
        if (seen.has(id)) continue;
        seen.add(id);
        order.push(id);
      }
      for (const id of DEFAULT_SEARCH_ORDER) {
        if (!seen.has(id)) order.push(id);
      }
      next.order = order;
    }
    if (patch?.providers && typeof patch.providers === "object") {
      for (const [rawId, rawPatch] of Object.entries(patch.providers)) {
        const id = normalizeProviderId(rawId);
        if (!id || !rawPatch || typeof rawPatch !== "object") continue;
        const current: SearchProviderConfig = { ...(next.providers?.[id] || {}) };
        if (rawPatch.clearKey) {
          delete current.apiKey;
        } else if (typeof rawPatch.apiKey === "string" && rawPatch.apiKey.trim()) {
          current.apiKey = rawPatch.apiKey.trim();
        }
        if (typeof rawPatch.baseUrl === "string") {
          const normalized = normalizeBaseUrl(rawPatch.baseUrl);
          if (normalized) current.baseUrl = normalized;
          else delete current.baseUrl;
        }
        if (typeof rawPatch.enabled === "boolean") current.enabled = rawPatch.enabled;
        if (Object.keys(current).length === 0) delete next.providers?.[id];
        else next.providers![id] = current;
      }
    }
    if (patch?.scrape && typeof patch.scrape === "object") {
      if (typeof patch.scrape.hostedOptIn === "boolean") next.scrape!.hostedOptIn = patch.scrape.hostedOptIn;
      if (typeof patch.scrape.timeoutMs === "number" && Number.isFinite(patch.scrape.timeoutMs)) {
        next.scrape!.timeoutMs = Math.max(500, Math.min(60_000, Math.round(patch.scrape.timeoutMs)));
      }
      if (typeof patch.scrape.maxBytes === "number" && Number.isFinite(patch.scrape.maxBytes)) {
        next.scrape!.maxBytes = Math.max(1024, Math.min(16 * 1024 * 1024, Math.round(patch.scrape.maxBytes)));
      }
    }
    if (patch?.order === undefined && !config.order) next.order = [...DEFAULT_SEARCH_ORDER];
  }
  writeConfigFile(agentDir, next);
  return getPublicSearchConfig(agentDir);
}

function decodeHtmlEntities(value: string): string {
  return String(value || "")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return "";
      }
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function cleanSnippet(value: unknown, max = 320): string {
  return decodeHtmlEntities(String(value ?? "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function normalizeResult(provider: SearchProviderId, raw: any): SearchResultItem | null {
  if (!raw || typeof raw !== "object") return null;
  const url = String(raw.url || raw.link || raw.href || "").trim();
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const title = cleanSnippet(raw.title || raw.name || parsed.hostname, 180) || parsed.hostname;
  const snippet = cleanSnippet(
    raw.snippet ?? raw.content ?? raw.description ?? raw.text ?? raw.summary ?? (Array.isArray(raw.highlights) ? raw.highlights.join(" ") : ""),
    360,
  );
  return { title, url: parsed.href, snippet, provider, domain: hostnameOf(parsed.href) };
}

function dedupeResults(items: Array<SearchResultItem | null>, limit: number): SearchResultItem[] {
  const seen = new Set<string>();
  const out: SearchResultItem[] = [];
  for (const item of items) {
    if (!item) continue;
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 9000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error(`Request timed out after ${timeoutMs}ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url: string, init: RequestInit, timeoutMs?: number): Promise<any> {
  const response = await fetchWithTimeout(url, init, timeoutMs);
  if (!response.ok) {
    const details = await response.text().catch(() => "");
    throw new Error(`HTTP ${response.status}${details ? `: ${details.slice(0, 180)}` : ""}`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error("Provider returned invalid JSON");
  }
}

async function runProvider(agentDir: string, id: SearchProviderId, query: string, limit: number): Promise<SearchResultItem[]> {
  const runtime = resolveProviderRuntime(agentDir, id);
  const base = runtime.baseUrl.replace(/\/+$/, "");
  const q = query.trim();
  const count = Math.max(1, Math.min(10, limit || 8));
  if (id === "searxng") {
    if (!runtime.baseUrl) throw new Error("SearXNG base URL is not configured");
    const url = new URL(`${base}/search`);
    url.searchParams.set("q", q);
    url.searchParams.set("format", "json");
    url.searchParams.set("language", "en");
    const data = await fetchJson(url.toString(), { headers: { Accept: "application/json", "User-Agent": BROWSER_UA } });
    const rows = Array.isArray(data?.results) ? data.results : [];
    return dedupeResults(rows.map((row: any) => normalizeResult(id, row)), count);
  }
  if (id === "duckduckgo") {
    const url = new URL(runtime.baseUrl || DEFAULT_BASES.duckduckgo);
    url.searchParams.set("q", q);
    const response = await fetchWithTimeout(url.toString(), {
      headers: { Accept: "text/html", "User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    const results: Array<SearchResultItem | null> = [];
    const anchorRe = /<a\b[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    const snippets: string[] = [];
    const snippetRe = /class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div)>/gi;
    let match: RegExpExecArray | null;
    while ((match = snippetRe.exec(html))) snippets.push(cleanSnippet(match[1], 360));
    let index = 0;
    while ((match = anchorRe.exec(html))) {
      let href = decodeHtmlEntities(match[1]);
      try {
        const parsed = new URL(href);
        if (parsed.hostname.endsWith("duckduckgo.com") && parsed.searchParams.get("uddg")) {
          href = decodeURIComponent(parsed.searchParams.get("uddg") || href);
        }
      } catch {}
      results.push(normalizeResult(id, { title: match[2], url: href, snippet: snippets[index] || "" }));
      index += 1;
      if (results.length >= count) break;
    }
    return dedupeResults(results, count);
  }
  if (!runtime.apiKey) throw new Error(`${PROVIDER_LABELS[id]} API key is not configured`);
  if (id === "exa") {
    const data = await fetchJson(`${base}/search`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": runtime.apiKey },
      body: JSON.stringify({ query: q, numResults: count, type: "auto" }),
    });
    const rows = Array.isArray(data?.results) ? data.results : [];
    return dedupeResults(rows.map((row: any) => normalizeResult(id, row)), count);
  }
  if (id === "brave") {
    const url = new URL(`${base}/web/search`);
    url.searchParams.set("q", q);
    url.searchParams.set("count", String(count));
    const data = await fetchJson(url.toString(), {
      headers: { Accept: "application/json", "X-Subscription-Token": runtime.apiKey },
    });
    const rows = Array.isArray(data?.web?.results) ? data.web.results : [];
    return dedupeResults(
      rows.map((row: any) =>
        normalizeResult(id, { ...row, snippet: row.description || (Array.isArray(row.extra_snippets) ? row.extra_snippets.join(" ") : "") }),
      ),
      count,
    );
  }
  if (id === "tavily") {
    const data = await fetchJson(`${base}/search`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${runtime.apiKey}` },
      body: JSON.stringify({ api_key: runtime.apiKey, query: q, max_results: count }),
    });
    const rows = Array.isArray(data?.results) ? data.results : [];
    return dedupeResults(rows.map((row: any) => normalizeResult(id, { ...row, snippet: row.content || row.snippet })), count);
  }
  if (id === "ollama") {
    const data = await fetchJson(`${base}/api/web_search`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${runtime.apiKey}` },
      body: JSON.stringify({ query: q, max_results: count }),
    });
    const rows = Array.isArray(data?.results) ? data.results : [];
    return dedupeResults(rows.map((row: any) => normalizeResult(id, { ...row, snippet: row.content || row.snippet })), count);
  }
  if (id === "firecrawl") {
    const data = await fetchJson(`${base}/v2/search`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${runtime.apiKey}` },
      body: JSON.stringify({ query: q, limit: count, sources: ["web"] }),
    });
    const rows = Array.isArray(data?.data?.web)
      ? data.data.web
      : Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.web)
          ? data.web
          : [];
    return dedupeResults(rows.map((row: any) => normalizeResult(id, { ...row, snippet: row.description || row.snippet })), count);
  }
  if (id === "jina") {
    const url = `${base}/${encodeURIComponent(q)}?count=${count}`;
    const data = await fetchJson(url, {
      headers: { Accept: "application/json", Authorization: `Bearer ${runtime.apiKey}` },
    });
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data?.results) ? data.results : [];
    return dedupeResults(rows.map((row: any) => normalizeResult(id, { ...row, snippet: row.description || row.content })), count);
  }
  throw new Error(`Unknown search provider: ${id}`);
}

function providerReady(agentDir: string, id: SearchProviderId): boolean {
  const runtime = resolveProviderRuntime(agentDir, id);
  if (!runtime.enabled) return false;
  if (id === "searxng") return Boolean(runtime.baseUrl);
  if (id === "duckduckgo") return true;
  return Boolean(runtime.apiKey);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SearchService {
  private readonly agentDir: string;
  private readonly cacheTtlMs: number;
  private readonly cacheMax: number;
  private cache = new Map<string, { at: number; result: SearchQueryResult }>();

  constructor(agentDir: string, options: { cacheTtlMs?: number; cacheMax?: number } = {}) {
    this.agentDir = agentDir;
    this.cacheTtlMs = Math.max(1000, options.cacheTtlMs || 10 * 60 * 1000);
    this.cacheMax = Math.max(1, options.cacheMax || 120);
  }

  get configPath(): string {
    return webSearchConfigPath(this.agentDir);
  }

  getConfig(): PublicSearchConfig {
    return getPublicSearchConfig(this.agentDir);
  }

  updateConfig(patch: SearchConfigPatch): PublicSearchConfig {
    const result = updateSearchConfig(this.agentDir, patch);
    this.cache.clear();
    return result;
  }

  clearCache(): void {
    this.cache.clear();
  }

  private cacheGet(key: string): SearchQueryResult | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > this.cacheTtlMs) {
      this.cache.delete(key);
      return null;
    }
    // Refresh LRU order.
    this.cache.delete(key);
    this.cache.set(key, entry);
    return { ...entry.result, cached: true };
  }

  private cacheSet(key: string, result: SearchQueryResult): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, { at: Date.now(), result });
    while (this.cache.size > this.cacheMax) {
      const first = this.cache.keys().next().value;
      if (first === undefined) break;
      this.cache.delete(first);
    }
  }

  async query(query: string, options: { provider?: string | null; limit?: number } = {}): Promise<SearchQueryResult> {
    const q = String(query ?? "").trim().slice(0, 500);
    const started = Date.now();
    const limit = Math.max(1, Math.min(10, Number(options.limit) || 8));
    if (!q) {
      return { ok: false, query: "", provider: "", results: [], attempts: [], cached: false, tookMs: 0, errors: ["Empty search query"] };
    }
    const configState = readConfigFile(this.agentDir);
    const forced = options.provider ? normalizeProviderId(options.provider) : null;
    const cacheKey = `${forced || "auto"}:${limit}:${q.toLowerCase()}`;
    const cached = this.cacheGet(cacheKey);
    if (cached) return cached;
    const order: SearchProviderId[] = forced
      ? [forced]
      : ([...(configState.config.order || []).map(normalizeProviderId).filter(Boolean) as SearchProviderId[], ...DEFAULT_SEARCH_ORDER].filter(
          (id, index, arr) => arr.indexOf(id) === index,
        ));
    const attempts: SearchAttempt[] = [];
    const errors: string[] = [];
    if (configState.error) errors.push(configState.error);
    for (const id of order) {
      if (!providerReady(this.agentDir, id)) {
        attempts.push({ provider: id, ok: false, ms: 0, count: 0, skipped: true, error: "not configured" });
        continue;
      }
      const attemptStart = Date.now();
      try {
        const results = await runProvider(this.agentDir, id, q, limit);
        const ms = Date.now() - attemptStart;
        attempts.push({ provider: id, ok: true, ms, count: results.length });
        if (results.length > 0) {
          const result: SearchQueryResult = {
            ok: true,
            query: q,
            provider: id,
            results,
            attempts,
            cached: false,
            tookMs: Date.now() - started,
            errors,
          };
          this.cacheSet(cacheKey, result);
          return result;
        }
        errors.push(`${PROVIDER_LABELS[id]}: no results`);
      } catch (error) {
        const ms = Date.now() - attemptStart;
        const message = errorMessage(error);
        attempts.push({ provider: id, ok: false, ms, count: 0, error: message });
        errors.push(`${PROVIDER_LABELS[id]}: ${message}`);
      }
    }
    return {
      ok: false,
      query: q,
      provider: "",
      results: [],
      attempts,
      cached: false,
      tookMs: Date.now() - started,
      errors: errors.length > 0 ? errors : ["No search providers are configured"],
    };
  }

  async testProvider(provider: string, query = "pi nook test"): Promise<ProviderTestResult> {
    const id = normalizeProviderId(provider);
    const started = Date.now();
    if (!id) return { ok: false, provider: "searxng", ms: 0, count: 0, error: `Unknown provider: ${provider}` };
    if (!providerReady(this.agentDir, id)) {
      return { ok: false, provider: id, ms: 0, count: 0, error: `${PROVIDER_LABELS[id]} is not configured` };
    }
    try {
      const results = await runProvider(this.agentDir, id, query, 3);
      return {
        ok: results.length > 0,
        provider: id,
        ms: Date.now() - started,
        count: results.length,
        error: results.length > 0 ? undefined : "Provider returned no results",
        titles: results.slice(0, 3).map((r) => r.title),
      };
    } catch (error) {
      return { ok: false, provider: id, ms: Date.now() - started, count: 0, error: errorMessage(error) };
    }
  }
}

export function scrapeOptionsFromSearchConfig(agentDir: string): { hostedOptIn: boolean; timeoutMs?: number; maxBytes?: number; jinaApiKey?: string; firecrawlApiKey?: string; firecrawlBaseUrl?: string } {
  const { config } = readConfigFile(agentDir);
  const jina = resolveProviderRuntime(agentDir, "jina");
  const firecrawl = resolveProviderRuntime(agentDir, "firecrawl");
  return {
    hostedOptIn: Boolean(config.scrape?.hostedOptIn),
    timeoutMs: Number(config.scrape?.timeoutMs) || undefined,
    maxBytes: Number(config.scrape?.maxBytes) || undefined,
    jinaApiKey: jina.apiKey || undefined,
    firecrawlApiKey: firecrawl.apiKey || undefined,
    firecrawlBaseUrl: firecrawl.baseUrl || undefined,
  };
}
