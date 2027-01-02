import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

await build({ entryPoints: ["src/lib/rich-media.ts"], bundle: true, format: "esm", outfile: "/tmp/rich-media-lib.mjs", platform: "node" });
const lib = await import(pathToFileURL("/tmp/rich-media-lib.mjs").href);

let fail = 0;
const ok = (cond, message) => {
  if (!cond) {
    fail++;
    console.log("FAIL", message);
  }
};
const rejectsSync = (fn, needle, label) => {
  try {
    const result = fn();
    ok(false, `${label}: expected error, got ${JSON.stringify(result)}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ok(message.toLowerCase().includes(needle.toLowerCase()), `${label}: unexpected error ${message}`);
  }
};

// ----- classifyImageSrc -----
const local = lib.classifyImageSrc("docs/chart.png");
ok(local.kind === "local" && local.path === "docs/chart.png", "relative workspace path");
ok(lib.classifyImageSrc("./assets/logo.png").path === "assets/logo.png", "strips leading ./");
ok(lib.classifyImageSrc("docs/my%20shot.png").path === "docs/my shot.png", "decodes percent-encoded spaces");
const remote = lib.classifyImageSrc("https://example.com/a.png?x=1");
ok(remote.kind === "remote" && remote.url.startsWith("https://example.com/a.png"), "https remote image");
const data = lib.classifyImageSrc("data:image/jpg;base64,AAAA");
ok(data.kind === "data" && data.mimeType === "image/jpeg", "data jpg normalized to jpeg");
ok(lib.classifyImageSrc("data:image/png;base64,iVBORw0KGgo=").kind === "data", "data png allowed");
ok(lib.classifyImageSrc("").kind === "empty" && lib.classifyImageSrc("   ").kind === "empty", "empty sources");
for (const [value, label] of [
  ["javascript:alert(1)", "javascript scheme"],
  ["file:///etc/passwd", "file scheme"],
  ["blob:https://example.com/1", "blob scheme"],
  ["data:image/svg+xml;base64,PHN2Zz4=", "data svg"],
  ["data:text/html;base64,PGgxPg==", "data html"],
  ["//cdn.example.com/a.png", "protocol relative"],
  ["https://user:pass@example.com/a.png", "credentials"],
  ["/etc/passwd", "absolute posix"],
  ["C:\\Windows\\a.png", "absolute windows"],
  ["../secret.png", "parent traversal"],
  ["docs/../../secret.png", "nested traversal"],
  ["docs\\a.png", "backslash path"],
  ["~/Pictures/a.png", "home path"],
  ["http://", "missing host"],
]) {
  const result = lib.classifyImageSrc(value);
  ok(result.kind === "unsafe" && typeof result.reason === "string", label + " rejected as unsafe");
}

// ----- Mermaid helpers -----
ok(lib.isMermaidLanguage("mermaid") && lib.isMermaidLanguage("MMD") && !lib.isMermaidLanguage("json"), "mermaid language detection");
const cfg = lib.buildMermaidConfig();
ok(cfg.securityLevel === "strict" && cfg.theme === "base" && cfg.startOnLoad === false, "strict mermaid config");
ok(cfg.themeVariables.darkMode === true && cfg.themeVariables.primaryColor === "#14274a" && cfg.themeVariables.primaryTextColor === "#eaf2ff", "Nocturne palette variables");
ok(cfg.themeVariables.lineColor === "#8fb4ff", "accent line color");
const custom = lib.buildMermaidConfig({ primaryColor: "#123456", fontFamily: "Test Mono" });
ok(custom.themeVariables.primaryColor === "#123456" && custom.fontFamily === "Test Mono", "palette override");
ok(lib.MERMAID_CACHE_LIMIT === 32, "cache limit is 32");
const lru = new lib.LruCache(3);
lru.set("a", 1); lru.set("b", 2); lru.set("c", 3);
ok(lru.get("a") === 1, "lru get");
lru.set("d", 4);
ok(lru.get("b") === undefined && lru.keys().join(",") === "c,a,d", "lru evicts least recently used");
lru.set("a", 9); ok(lru.get("a") === 9 && lru.keys().join(",") === "c,d,a", "lru set refreshes order");
ok(lru.delete("c") && lru.size === 2, "lru delete");
lru.clear(); ok(lru.size === 0, "lru clear");

// ----- attachment classifier -----
const audioMimeExpect = [
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".oga", "audio/ogg"],
  [".m4a", "audio/mp4"],
  [".aac", "audio/aac"],
  [".flac", "audio/flac"],
  [".opus", "audio/ogg"],
  [".weba", "audio/webm"],
];
for (const [ext, mime] of audioMimeExpect) {
  const result = lib.classifyAttachmentFile(`clips/sample${ext}`);
  ok(result.kind === "audio" && result.isAudio === true && result.mimeType === mime, `classify audio ${ext} -> ${mime}: ${JSON.stringify(result)}`);
}
ok(lib.isAudioAttachment("dir/song.MP3") && lib.isAudioAttachment("blob.bin", "audio/wav") && !lib.isAudioAttachment("notes.txt") && !lib.isAudioAttachment("pic.png", "image/png"), "isAudioAttachment audio/mime detection");
ok(lib.classifyAttachmentFile("pic.png").kind === "image" && lib.classifyAttachmentFile("pic.png").mimeType === "image/png", "classify image");
ok(lib.classifyAttachmentFile("report.pdf").kind === "pdf" && lib.classifyAttachmentFile("report.pdf").mimeType === "application/pdf", "classify pdf");
ok(lib.classifyAttachmentFile("bundle.zip").kind === "archive" && lib.classifyAttachmentFile("data.tar.gz").kind === "archive" && lib.classifyAttachmentFile("archive.7z").kind === "archive", "classify archive");
ok(lib.classifyAttachmentFile("index.ts").kind === "code" && lib.classifyAttachmentFile("README.md").kind === "code" && lib.classifyAttachmentFile("notes.txt").kind === "code", "classify code/common text");
ok(lib.classifyAttachmentFile("report.docx").kind === "document" && lib.classifyAttachmentFile("sheet.ods").kind === "document" && lib.classifyAttachmentFile("deck.pptx").kind === "document", "classify document");
const fallbackAttachment = lib.classifyAttachmentFile("mystery.xyz");
ok(fallbackAttachment.kind === "file" && fallbackAttachment.isAudio === false && fallbackAttachment.mimeType === "application/octet-stream", "classify fallback file");
ok(lib.AUDIO_MIME_BY_EXT[".wav"] === "audio/wav" && lib.ATTACHMENT_MIME_BY_EXT[".pdf"] === "application/pdf", "attachment MIME maps exported");

// ----- media.ts + fixture server -----
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const requests = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  requests.push(url.pathname);
  if (url.pathname === "/pixel.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PNG);
    return;
  }
  if (url.pathname === "/redirect") {
    res.writeHead(302, { location: "/pixel.png" });
    res.end();
    return;
  }
  if (url.pathname === "/pixel.svg") {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    res.end("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    return;
  }
  if (url.pathname === "/pixel.svg-disguised") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
    return;
  }
  if (url.pathname === "/mismatch") {
    res.writeHead(200, { "content-type": "image/jpeg" });
    res.end(PNG);
    return;
  }
  if (url.pathname === "/html") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>not an image</body></html>");
    return;
  }
  if (url.pathname === "/big.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(Buffer.concat([PNG, Buffer.alloc(4096)]));
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("missing");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

try {
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const media = await jiti.import(new URL("../../electron/media.ts", import.meta.url).pathname);
  ok(media.MEDIA_MAX_BYTES === 10 * 1024 * 1024 && media.MEDIA_CACHE_LIMIT === 32, "media limits");
  ok(media.normalizeImageMime("image/jpg; charset=x") === "image/jpeg", "normalize jpg alias");
  ok(media.normalizeImageMime("image/x-png") === "image/png", "normalize x-png");
  ok(media.sniffImageMime(PNG) === "image/png", "sniff png");
  ok(media.sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])) === "image/jpeg", "sniff jpeg");
  ok(media.sniffImageMime(Buffer.from("GIF89a......")) === "image/gif", "sniff gif");
  ok(media.sniffImageMime(Buffer.from("RIFF1234WEBPVP8 ")) === "image/webp", "sniff webp");
  ok(media.sniffImageMime(Buffer.from("BM123456")) === "image/bmp", "sniff bmp");
  ok(media.sniffImageMime(Buffer.from("<svg></svg>")) === null, "svg not raster");
  ok(media.sniffImageMime(Buffer.from("hello")) === null, "plain text is not an image");

  const service = new media.RemoteImageService();
  await (async () => {
    try {
      await service.fetchImage(`${base}/pixel.png`);
      ok(false, "loopback blocked without allowPrivateHosts");
    } catch (error) {
      ok(String(error).toLowerCase().includes("private"), "loopback blocked by SSRF guard");
    }
  })();
  let before = requests.length;
  ok(requests.length === before && before === 0, "blocked loopback request never reached server");

  const fetched = await service.fetchImage(`${base}/pixel.png`, { allowPrivateHosts: true });
  ok(fetched.mimeType === "image/png" && fetched.bytes === PNG.length && fetched.dataUrl.startsWith("data:image/png;base64,"), "fetched png returns data URL");
  ok(fetched.finalUrl === `${base}/pixel.png`, "final URL recorded");
  const afterFirst = requests.filter((p) => p === "/pixel.png").length;
  const cached = await service.fetchImage(`${base}/pixel.png`, { allowPrivateHosts: true });
  ok(cached.cached === true && requests.filter((p) => p === "/pixel.png").length === afterFirst, "second fetch served from LRU cache");

  const redirected = await service.fetchImage(`${base}/redirect`, { allowPrivateHosts: true });
  ok(redirected.finalUrl.endsWith("/pixel.png") && redirected.mimeType === "image/png", "redirect followed and revalidated");

  for (const [route, needle, label] of [
    ["/pixel.svg", "content type", "svg content type rejected"],
    ["/pixel.svg-disguised", "not a raster image", "disguised svg rejected by magic bytes"],
    ["/mismatch", "mismatch", "mime mismatch rejected"],
    ["/html", "content type", "html content rejected"],
  ]) {
    try {
      await service.fetchImage(`${base}${route}`, { allowPrivateHosts: true });
      ok(false, label);
    } catch (error) {
      ok(String(error).toLowerCase().includes(needle), `${label}: ${String(error)}`);
    }
  }
  try {
    await service.fetchImage(`${base}/big.png`, { allowPrivateHosts: true, maxBytes: 1024 });
    ok(false, "oversized image rejected");
  } catch (error) {
    ok(String(error).toLowerCase().includes("limit") || String(error).toLowerCase().includes("exceeds"), "oversized image rejected: " + String(error));
  }
  for (const [url, needle, label] of [
    ["file:///etc/passwd", "protocol", "file scheme"],
    ["http://user:pass@example.com/a.png", "credentials", "credentials"],
    ["http://169.254.169.254/latest/meta-data", "private", "metadata address"],
  ]) {
    try {
      await service.fetchImage(url, { allowPrivateHosts: false });
      ok(false, label);
    } catch (error) {
      ok(String(error).toLowerCase().includes(needle), `${label}: ${String(error)}`);
    }
  }

  // ----- agent extension guide (embedded only) -----
  const ext = await jiti.import(new URL("../../agent/extensions/rich-media.ts", import.meta.url).pathname);
  const hooks = {};
  const pi = { on(event, handler) { (hooks[event] ||= []).push(handler); } };
  ext.default(pi);
  ok(hooks.before_agent_start?.length === 1, "extension registers before_agent_start");
  const previous = process.env.PI_NOOK_EMBEDDED;
  delete process.env.PI_NOOK_EMBEDDED;
  const tui = { sections: {} };
  await hooks.before_agent_start[0]({ systemPromptOptions: tui });
  ok(!tui.sections.rich_media, "guide is inert outside Pi Nook");
  process.env.PI_NOOK_EMBEDDED = "1";
  const app = { sections: { keep: "me" } };
  await hooks.before_agent_start[0]({ systemPromptOptions: app });
  const guide = app.sections.rich_media;
  ok(typeof guide === "string" && guide.includes("![short alt](relative/path.png)") && guide.includes("```mermaid") && guide.includes("security") === false, "embedded guide written");
  ok(guide.includes("10 MB") && guide.includes("file://") && guide.includes("flowchart LR"), "guide documents images, limits and mermaid");
  ok(guide.includes("attach_file") && /audio/i.test(guide) && /player/i.test(guide) && /workspace-relative/i.test(guide), "guide documents attach_file cards and audio player");
  ok(app.sections.keep === "me", "guide preserves other sections");
  if (previous === undefined) delete process.env.PI_NOOK_EMBEDDED;
  else process.env.PI_NOOK_EMBEDDED = previous;

  // ----- attach_file tool (embedded runtime only) -----
  const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-attach-"));
  const outsideDir = mkdtempSync(path.join(os.tmpdir(), "nook-attach-out-"));
  const previousCwd = process.cwd();
  const previousToolEnv = process.env.PI_NOOK_EMBEDDED;
  try {
    mkdirSync(path.join(tmp, "nested"), { recursive: true });
    writeFileSync(path.join(tmp, "report.pdf"), "%PDF-1.4\n");
    writeFileSync(path.join(tmp, "tone.wav"), Buffer.from("RIFF0000WAVEfmt "));
    writeFileSync(path.join(tmp, "nested", "notes.txt"), "hello\n");
    writeFileSync(path.join(tmp, ".env"), "SECRET=1\n");
    writeFileSync(path.join(outsideDir, "leak.txt"), "outside\n");
    symlinkSync(path.join(outsideDir, "leak.txt"), path.join(tmp, "escape.txt"));
    const registered = [];
    process.env.PI_NOOK_EMBEDDED = "1";
    process.chdir(tmp);
    ext.default({ on() {}, registerTool(definition) { registered.push(definition); } });
    const tool = registered.find((entry) => entry.name === "attach_file");
    ok(Boolean(tool) && tool.label === "Attach file" && tool.defaultActive === true && tool.executionMode === "sequential", "attach_file tool registered in embedded runtime");
    ok(tool?.parameters?.properties?.path?.type === "string" && tool?.parameters?.required?.includes("path") && tool?.parameters?.properties?.title?.type === "string", "attach_file schema has path and optional title");
    ok(typeof tool.description === "string" && tool.description.length > 20 && Array.isArray(tool.promptGuidelines) && tool.promptGuidelines.length >= 2 && typeof tool.promptSnippet === "string", "attach_file has prompt metadata");
    const pdf = await tool.execute("c1", { path: "./report.pdf", title: "Quarterly report" });
    const pdfAtt = pdf?.details?.attachment;
    ok(pdfAtt?.path === "report.pdf" && pdfAtt?.name === "report.pdf" && pdfAtt?.title === "Quarterly report" && pdfAtt?.mimeType === "application/pdf" && pdfAtt?.kind === "file" && pdfAtt?.size > 0, "attach_file pdf metadata: " + JSON.stringify(pdfAtt));
    ok(!JSON.stringify(pdf).includes(tmp), "attach_file result omits absolute workspace path");
    const wav = await tool.execute("c2", { path: "tone.wav" });
    ok(wav?.details?.attachment?.kind === "audio" && wav?.details?.attachment?.mimeType === "audio/wav" && /audio/i.test(wav?.content?.[0]?.text || ""), "attach_file detects audio metadata");
    const nested = await tool.execute("c3", { path: "nested/notes.txt" });
    ok(nested?.details?.attachment?.path === "nested/notes.txt" && nested?.details?.attachment?.kind === "file", "attach_file nested relative path");
    for (const [bad, needle, label] of [
      ["", "required", "empty path"],
      ["/etc/passwd", "relative", "absolute path"],
      ["../outside.txt", "escapes", "parent traversal"],
      ["nested/../../outside.txt", "escapes", "nested traversal"],
      ["nested\\notes.txt", "forward slashes", "backslash path"],
      ["missing.pdf", "not found", "missing file"],
      ["nested", "regular file", "directory"],
      [".env", "sensitive", "sensitive .env"],
      ["nested/.git/config", "sensitive", "sensitive .git internals"],
      ["escape.txt", "outside", "symlink escape"],
    ]) {
      try {
        await tool.execute("bad", { path: bad });
        ok(false, `attach_file rejects ${label}`);
      } catch (error) {
        ok(String(error?.message || error).toLowerCase().includes(needle), `attach_file rejects ${label}: ${error}`);
      }
    }
    delete process.env.PI_NOOK_EMBEDDED;
    const tuiTools = [];
    ext.default({ on() {}, registerTool(definition) { tuiTools.push(definition); } });
    ok(tuiTools.length === 0, "attach_file tool not registered outside Pi Nook");
  } finally {
    process.chdir(previousCwd);
    if (previousToolEnv === undefined) delete process.env.PI_NOOK_EMBEDDED;
    else process.env.PI_NOOK_EMBEDDED = previousToolEnv;
    rmSync(tmp, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
} finally {
  await new Promise((resolve) => server.close(() => resolve()));
}

console.log(fail ? `FAILED ${fail}` : "RICH_MEDIA_LIB_OK");
process.exit(fail ? 1 : 0);
