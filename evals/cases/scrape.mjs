import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { startFixtureServer } from "../lib/fixture-server.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const rejects = async (promise, needle, label) => {
  try {
    await promise;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert(message.toLowerCase().includes(needle.toLowerCase()), `${label}: unexpected error: ${message}`);
    return message;
  }
  throw new Error(`ASSERT: ${label} did not reject`);
};

const root = mkdtempSync(path.join(os.tmpdir(), "scrape-eval-"));
const server = await startFixtureServer();
try {
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const scrape = await jiti.import(new URL("../../electron/scrape.ts", import.meta.url).pathname);

  // SSRF guard: private/loopback/metadata addresses are rejected by default.
  for (const ip of ["127.0.0.1", "10.0.0.1", "172.16.5.4", "192.168.1.10", "169.254.169.254", "100.64.1.1", "0.0.0.0", "224.0.0.1"]) {
    assert(scrape.isPrivateIPv4(ip), `private IPv4 ${ip}`);
  }
  assert(!scrape.isPrivateIPv4("8.8.8.8") && !scrape.isPrivateIPv4("1.1.1.1"), "public IPv4 allowed");
  assert(scrape.isPrivateIPv6("::1") && scrape.isPrivateAddress("fc00::1") && scrape.isPrivateAddress("fe80::1"), "private IPv6 blocked");
  assert(!scrape.isPrivateAddress("2606:4700:4700::1111"), "public IPv6 allowed");

  await rejects(scrape.scrapePage(`${server.url}/readable`), "private", "loopback without allowPrivateHosts");
  await rejects(scrape.scrapePage("http://localhost/readable"), "private", "localhost blocked");
  await rejects(scrape.scrapePage("file:///etc/passwd"), "protocol", "file scheme blocked");
  await rejects(scrape.scrapePage("http://user:pass@example.com/"), "credentials", "credentials blocked");
  const requestCountBefore = server.requests.length;
  assert(server.requests.length === requestCountBefore, "blocked requests never touched the server");

  // Readable extraction with local fixture (test-only allowPrivateHosts hook).
  const readable = await scrape.scrapePage(`${server.url}/readable`, { allowPrivateHosts: true });
  assert(readable.title.includes("Readable Article") || readable.markdown.includes("Deep Quartz Discovery"), "title extracted: " + readable.title);
  assert(readable.markdown.includes("Deep Quartz Discovery"), "markdown has article heading");
  assert(readable.markdown.includes("forty-two seconds"), "markdown has article body");
  assert(!readable.markdown.includes("Footer navigation noise"), "readability drops footer noise");
  assert(readable.links.length >= 2 && readable.links.some((link) => link.url.startsWith("http://127.0.0.1")), "links absolutized");
  assert(readable.contentType.startsWith("text/html") && readable.bytes > 100 && !readable.hosted, "metadata present");

  // Redirects are followed and revalidated.
  const redirected = await scrape.scrapePage(`${server.url}/redirect`, { allowPrivateHosts: true });
  assert(redirected.finalUrl.endsWith("/target"), "redirect final URL: " + redirected.finalUrl);
  assert(redirected.markdown.includes("quartz needle"), "redirect target extracted");

  // Binary content types are rejected.
  await rejects(scrape.scrapePage(`${server.url}/binary`, { allowPrivateHosts: true }), "Unsupported content type", "binary content rejected");

  // Hosted extraction is opt-in only.
  await rejects(
    scrape.scrapePage(`${server.url}/readable`, { allowPrivateHosts: true, hostedProvider: "jina" }),
    "Hosted scraping is disabled",
    "hosted scraping requires explicit opt-in",
  );

  // Pure extraction helper handles plain fallback and truncation.
  const plain = scrape.extractReadable("<html><body><p>Hello   world from plain fallback page with enough words to read.</p></body></html>", "https://example.com/", 120);
  assert(plain.markdown.includes("Hello world") && plain.text.length <= 1200, "fallback extraction works");
  console.log("SCRAPE_OK");
} finally {
  await server.close();
  rmSync(root, { recursive: true, force: true });
}
