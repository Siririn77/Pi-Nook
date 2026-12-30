import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { startFixtureServer } from "../lib/fixture-server.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};

const root = mkdtempSync(path.join(os.tmpdir(), "search-eval-"));
const agentDir = path.join(root, "agent");
const server = await startFixtureServer();
try {
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const search = await jiti.import(new URL("../../electron/search.ts", import.meta.url).pathname);

  const initial = search.getPublicSearchConfig(agentDir);
  assert(initial.providers.find((p) => p.id === "searxng").configured === false, "searxng unconfigured by default");
  assert(initial.providers.find((p) => p.id === "duckduckgo").configured === true, "duckduckgo keyless fallback ready");
  assert(initial.scrape.hostedOptIn === false, "hosted scrape opt-in defaults off");

  const service = new search.SearchService(agentDir, { cacheTtlMs: 60_000, cacheMax: 10 });
  const empty = await service.query("   ");
  assert(empty.ok === false && empty.errors[0] === "Empty search query", "empty query rejected");

  const updated = search.updateSearchConfig(agentDir, {
    order: ["searxng", "exa", "duckduckgo"],
    providers: {
      searxng: { baseUrl: `${server.url}/searxng` },
      exa: { apiKey: "exa-secret-1234", baseUrl: `${server.url}/exa` },
    },
  });
  const file = search.webSearchConfigPath(agentDir);
  assert((statSync(file).mode & 0o777) === 0o600, "web-search.json mode is 0600");
  const publicJson = JSON.stringify(updated);
  assert(!publicJson.includes("exa-secret-1234"), "public config never leaks keys");
  const exaPublic = updated.providers.find((p) => p.id === "exa");
  assert(exaPublic.configured && exaPublic.keyMasked === "••••••••1234" && exaPublic.source === "config", "masked key metadata");
  assert(readFileSync(file, "utf8").includes("exa-secret-1234"), "key is stored in main-process config");

  const first = await service.query("quartz needle", { limit: 5 });
  assert(first.ok && first.provider === "searxng" && first.results.length === 2, "searxng query: " + JSON.stringify(first));
  assert(first.results[0].title === "Quartz Result One" && first.results[0].domain === "127.0.0.1", "normalized result fields");
  assert(first.results.some((r) => r.title === "Quartz Result Two" && r.url.endsWith("/readable")), "second result present");
  const cached = await service.query("quartz needle", { limit: 5 });
  assert(cached.cached === true && cached.results.length === 2, "second identical query hits cache");
  assert(server.requests.filter((r) => r.path === "/searxng/search").length === 1, "cache avoids duplicate upstream call");

  // Broken primary provider falls through to the next configured provider.
  search.updateSearchConfig(agentDir, { providers: { searxng: { baseUrl: `${server.url}/fail` } } });
  service.clearCache();
  const fallback = await service.query("fallback probe", { limit: 5 });
  assert(fallback.ok && fallback.provider === "exa" && fallback.results.length === 1, "chain falls back to exa: " + JSON.stringify(fallback));
  assert(fallback.attempts[0].provider === "searxng" && fallback.attempts[0].ok === false, "failed attempt recorded");
  assert(fallback.attempts[1].provider === "exa" && fallback.attempts[1].ok === true, "successful attempt recorded");
  assert(fallback.results[0].title === "Exa Quartz Result", "exa result normalized");

  // Keyless DuckDuckGo fallback.
  search.updateSearchConfig(agentDir, { order: ["duckduckgo"], providers: { duckduckgo: { baseUrl: `${server.url}/ddg/html` } } });
  service.clearCache();
  const ddg = await service.query("ddg probe", { limit: 5 });
  assert(ddg.ok && ddg.provider === "duckduckgo" && ddg.results.length === 1, "ddg fallback: " + JSON.stringify(ddg));
  assert(ddg.results[0].title === "DDG ddg probe" && ddg.results[0].url.includes("/target?from=ddg"), "ddg html parsed");

  const testFail = await service.testProvider("searxng");
  assert(testFail.ok === false && Boolean(testFail.error), "provider test reports failure");
  search.updateSearchConfig(agentDir, { providers: { searxng: { baseUrl: `${server.url}/searxng` } } });
  const testOk = await service.testProvider("searxng");
  assert(testOk.ok === true && testOk.count === 2, "provider test passes: " + JSON.stringify(testOk));

  // Hosted scrape setting round-trips and updates scrape options.
  search.updateSearchConfig(agentDir, { scrape: { hostedOptIn: true, timeoutMs: 1200, maxBytes: 4096 } });
  const scrapeOptions = search.scrapeOptionsFromSearchConfig(agentDir);
  assert(scrapeOptions.hostedOptIn === true && scrapeOptions.timeoutMs === 1200 && scrapeOptions.maxBytes === 4096, "scrape options read from config");
  assert(scrapeOptions.jinaApiKey === undefined && scrapeOptions.firecrawlApiKey === undefined, "hosted keys stay optional");

  // Reset clears keys and restores defaults.
  service.updateConfig({ reset: true });
  const resetConfig = search.getPublicSearchConfig(agentDir);
  assert(resetConfig.providers.find((p) => p.id === "exa").configured === false, "reset clears api keys");
  assert(!readFileSync(file, "utf8").includes("exa-secret-1234"), "reset removes secret from disk");

  // Forced provider that is not configured fails cleanly without hitting network.
  const forced = await service.query("anything", { provider: "brave" });
  assert(forced.ok === false && forced.attempts[0].skipped === true, "unconfigured forced provider skipped");
  console.log("SEARCH_OK");
} finally {
  await server.close();
  rmSync(root, { recursive: true, force: true });
}
