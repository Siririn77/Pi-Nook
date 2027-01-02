/**
 * visual-context — Visual Context Capture (v0.5.0 step 20) backend contract:
 * bounded PNG/data URL validation, temp capture store (>configRoot/captures,
 * 0700 dir / 0600 atomic files, id regex + path guard, prune/delete), clipboard
 * copy/read helpers (legacy sync + Electron 45 async ClipboardItem mocks,
 * invalid/oversized rejection), desktop source listing/capture validation mocks,
 * embedded-browser picker overlay script contract, metadata sanitizer (no
 * password values, secret redaction, selector/text caps), picker orchestration
 * (crop/fallback/timeout/cancel/errors), and IPC/preload/UI/i18n wiring.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};

function crc32(buf) {
  const table = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePng(width, height, options = {}) {
  const { color = [255, 0, 0], pad = 0, varied = false } = options;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowLen = 1 + width * 3;
  const pixels = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * rowLen;
    pixels[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const off = row + 1 + x * 3;
      pixels[off] = varied ? (x * 37 + y * 11) & 0xff : color[0];
      pixels[off + 1] = varied ? (x * 17 + y * 29) & 0xff : color[1];
      pixels[off + 2] = varied ? (x * 53 + y * 7) & 0xff : color[2];
    }
  }
  const chunks = [pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(pixels))];
  if (pad > 0) chunks.push(pngChunk("tEXt", Buffer.from("Comment\0" + "x".repeat(pad), "utf8")));
  chunks.push(pngChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat([PNG_SIG, ...chunks]);
}

function headerOnlyPng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("IEND", Buffer.alloc(0))]);
}

const dataUrlOf = (buffer) => `data:image/png;base64,${buffer.toString("base64")}`;

const tmp = mkdtempSync(path.join(os.tmpdir(), "visual-context-unit-"));
const bundleFile = path.join(tmp, "visual-context.mjs");

function mockImage(options = {}) {
  const {
    png = makePng(8, 8, { pad: 160 }),
    width = 8,
    height = 8,
    empty = false,
    uniform = true,
    varied = false,
    dataUrl = null,
    onResize = null,
  } = options;
  const state = { width, height, empty, png };
  const image = {
    isEmpty: () => state.empty,
    getSize: () => ({ width: state.width, height: state.height }),
    toPNG: () => state.png,
    toBitmap: () => {
      if (uniform && !varied) return Buffer.alloc(64);
      const bitmap = Buffer.alloc(64);
      for (let i = 0; i < bitmap.length; i += 1) bitmap[i] = (i * 7) & 0xff;
      return bitmap;
    },
    toDataURL: () => dataUrl || dataUrlOf(state.png),
    resize(opts) {
      state.width = opts.width || state.width;
      state.height = opts.height || state.height;
      state.png = makePng(Math.min(16, state.width), Math.min(16, state.height), { pad: 160 });
      if (onResize) onResize(opts, image);
      return image;
    },
  };
  return image;
}

try {
  await build({ entryPoints: ["electron/visual-context.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const vc = await import(pathToFileURL(bundleFile).href);
  const {
    VISUAL_MAX_IMAGE_BYTES,
    VISUAL_MAX_IMAGE_DIMENSION,
    VISUAL_MAX_CAPTURE_FILES,
    VISUAL_MAX_CAPTURE_TOTAL_BYTES,
    VISUAL_MAX_SELECTOR_CHARS,
    VISUAL_MAX_TEXT_CHARS,
    VISUAL_MAX_CAPTION_CHARS,
    VISUAL_MAX_URL_CHARS,
    VISUAL_MAX_TITLE_CHARS,
    VISUAL_CAPTURE_ID_RE,
    redactVisualSecrets,
    cleanVisualText,
    isPngBuffer,
    pngDimensions,
    decodePngDataUrl,
    pngDataUrlFromBuffer,
    validateSourceId,
    sourceKindFromId,
    sanitizeSourceName,
    capturesDir,
    isCaptureId,
    captureFilePath,
    pruneCaptures,
    saveCaptureArtifact,
    deleteCaptureArtifact,
    listCaptureArtifacts,
    listCaptureSources,
    captureSourceWithDeps,
    copyPngToClipboard,
    readClipboardPng,
    buildElementPickerScript,
    cancelElementPickerScript,
    sanitizeBrowserUrl,
    isPasswordPickerResult,
    sanitizeBrowserElementMetadata,
    buildElementCaption,
    pickBrowserElement,
    VisualContextService,
  } = vc;

  // 1. Constants and pure PNG helpers.
  ok(VISUAL_MAX_IMAGE_BYTES === 10 * 1024 * 1024, "max image bytes 10 MB");
  ok(VISUAL_MAX_IMAGE_DIMENSION === 4096, "max image dimension 4096");
  ok(VISUAL_MAX_CAPTURE_FILES === 100 && VISUAL_MAX_CAPTURE_TOTAL_BYTES === 50 * 1024 * 1024, "capture store caps 100 files / 50 MB");
  ok(VISUAL_MAX_SELECTOR_CHARS === 200 && VISUAL_MAX_TEXT_CHARS === 200 && VISUAL_MAX_TITLE_CHARS === 200 && VISUAL_MAX_URL_CHARS === 500, "selector/text/title/url caps");
  ok(VISUAL_MAX_CAPTION_CHARS === 320, "caption cap 320");
  ok(VISUAL_CAPTURE_ID_RE.test("cap-abc123") && VISUAL_CAPTURE_ID_RE.test("cap-0123456789abcdef") && !VISUAL_CAPTURE_ID_RE.test("cap-AB") && !VISUAL_CAPTURE_ID_RE.test("../cap-abc123") && !VISUAL_CAPTURE_ID_RE.test("cap-abc123.png"), "capture id regex");

  const png = makePng(16, 12, { pad: 160, varied: true });
  ok(isPngBuffer(png), "valid PNG signature detected");
  ok(!isPngBuffer(Buffer.from("not a png at all")), "non-PNG rejected by signature");
  ok(!isPngBuffer(Buffer.alloc(0)) && !isPngBuffer(null), "empty/null rejected by signature");
  const dims = pngDimensions(png);
  ok(dims && dims.width === 16 && dims.height === 12, "pngDimensions reads IHDR");
  ok(pngDimensions(Buffer.from("short")) === null, "pngDimensions rejects short buffers");
  ok(pngDimensions(headerOnlyPng(0, 10)) === null, "pngDimensions rejects zero dims");
  ok(pngDimensions(Buffer.concat([PNG_SIG, Buffer.alloc(40)])) === null, "pngDimensions rejects missing IHDR");

  const decoded = decodePngDataUrl(dataUrlOf(png));
  ok(decoded.width === 16 && decoded.height === 12 && decoded.bytes === png.length, "decodePngDataUrl returns dims/bytes");
  ok(decoded.buffer.equals(png) && decoded.base64 === png.toString("base64"), "decodePngDataUrl returns exact bytes/base64");
  ok(pngDataUrlFromBuffer(png) === dataUrlOf(png), "pngDataUrlFromBuffer roundtrip");
  ok(pngDataUrlFromBuffer(makePng(4, 4, { pad: 160 })).startsWith("data:image/png;base64,"), "pngDataUrlFromBuffer emits PNG data URL");

  function expectDecodeError(input, label, re, options) {
    let err = null;
    try {
      decodePngDataUrl(input, options);
    } catch (error) {
      err = error;
    }
    ok(err instanceof Error && (!re || re.test(err.message)), "decode rejects " + label + (err ? ` (${err.message})` : ""));
  }
  expectDecodeError("", "empty data URL", /required/);
  expectDecodeError(null, "null data URL", /required/);
  expectDecodeError("data:image/jpeg;base64,AAAA", "non-PNG data URL", /Only PNG/);
  expectDecodeError("data:text/plain;base64,AAAA", "text data URL", /Only PNG/);
  expectDecodeError("data:image/png;base64,!!!!", "invalid base64 alphabet", /Only PNG|Invalid base64/);
  expectDecodeError("data:image/png;base64,AAA", "bad base64 length", /Invalid base64/);
  expectDecodeError(dataUrlOf(Buffer.from("not a png")), "invalid signature", /Invalid PNG signature/);
  expectDecodeError(dataUrlOf(headerOnlyPng(5000, 10)), "oversized width", /dimensions exceed 4096px/);
  expectDecodeError(dataUrlOf(headerOnlyPng(10, 5000)), "oversized height", /dimensions exceed 4096px/);
  expectDecodeError(dataUrlOf(makePng(8, 8, { pad: 1400 })), "payload over custom maxBytes", /10 MB limit/, { maxBytes: 1200 });
  expectDecodeError(dataUrlOf(headerOnlyPng(65, 65)), "dims over custom maxDimension", /dimensions exceed 64px/, { maxDimension: 64 });

  // 2. Secret redaction and text cleaning.
  const secrets = [
    "sk-1234567890abcdef1234567890",
    "ghp_1234567890abcdef1234567890abcdef",
    "github_pat_1234567890abcdefghijklmnop",
    "AKIA1234567890ABCDEF",
    "xoxb-1234567890-abcdef",
    "Bearer abcdefghijklmnopqrstuvwxyz123456",
    "api_key=1234567890abcdef",
    "password: hunter2hunter2",
    "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
  ];
  for (const secret of secrets) {
    const redacted = redactVisualSecrets(`prefix ${secret} suffix`);
    ok(redacted.includes("[redacted]") && !redacted.includes(secret.split("\n")[0]), `redactVisualSecrets hides ${secret.slice(0, 12)}…`);
  }
  ok(redactVisualSecrets("ordinary text") === "ordinary text", "redactVisualSecrets leaves plain text");
  ok(cleanVisualText("  a\u0000b\n\tc  ", 20) === "a b c", "cleanVisualText strips control chars and collapses whitespace");
  ok(cleanVisualText("abcdefghij", 4) === "abcd" && cleanVisualText("abcdefghij", 0) === "", "cleanVisualText caps length");
  ok(cleanVisualText(null, 10) === "", "cleanVisualText handles null");

  // 3. Source id validation.
  ok(validateSourceId("screen:0:0") === "screen:0:0", "screen source id accepted");
  ok(validateSourceId("window:12345:0") === "window:12345:0", "window source id accepted");
  ok(validateSourceId("  screen:1  ") === "screen:1", "source id trimmed");
  ok(validateSourceId("") === null && validateSourceId(null) === null && validateSourceId(42) === null, "empty/null/number source ids rejected");
  ok(validateSourceId("screen:") === null, "empty source suffix rejected");
  ok(validateSourceId("display:0") === null, "unknown source prefix rejected");
  ok(validateSourceId("screen:0/../etc") === null, "path-like source id rejected");
  ok(validateSourceId("screen:0\u0000") === null, "control char source id rejected");
  ok(validateSourceId("screen:" + "a".repeat(161)) === null, "overlong source id rejected");
  ok(sourceKindFromId("screen:0:0") === "screen" && sourceKindFromId("window:1:0") === "window" && sourceKindFromId("bad") === null, "sourceKindFromId");
  ok(sanitizeSourceName("\u0000Window  Title\n", "window") === "Window Title", "sanitizeSourceName cleans control chars");
  ok(sanitizeSourceName("", "screen") === "Screen" && sanitizeSourceName("   ", "window") === "Window", "sanitizeSourceName fallbacks");
  ok(sanitizeSourceName("x".repeat(300), "window").length === 120, "sanitizeSourceName caps at 120");

  // 4. Temp capture store: 0700/0600 atomic, path guard, prune, delete.
  const configRoot = path.join(tmp, "config", "pi-nook");
  const dir = capturesDir(configRoot);
  ok(dir === path.join(configRoot, "captures"), "capturesDir is <configRoot>/captures");
  let missingRootErr = null;
  try {
    capturesDir("");
  } catch (error) {
    missingRootErr = error;
  }
  ok(missingRootErr instanceof Error, "capturesDir requires a config root");
  ok(isCaptureId("cap-abc123") && !isCaptureId("cap-abc123.png") && !isCaptureId("../cap-abc123") && !isCaptureId(undefined), "isCaptureId guards ids");
  let guardErr = null;
  try {
    captureFilePath(configRoot, "../evil");
  } catch (error) {
    guardErr = error;
  }
  ok(guardErr instanceof Error && /Invalid capture id/.test(guardErr.message), "captureFilePath rejects traversal ids");
  ok(captureFilePath(configRoot, "cap-abc123") === path.join(dir, "cap-abc123.png"), "captureFilePath resolves inside captures dir");

  const artifact = saveCaptureArtifact(configRoot, { dataUrl: dataUrlOf(png), name: "\u0000Test Capture\n" }, { id: "cap-abc123", now: () => 1_700_000_000_000 });
  ok(artifact.id === "cap-abc123" && artifact.width === 16 && artifact.height === 12 && artifact.bytes === png.length, "saveCaptureArtifact returns artifact metadata");
  ok(artifact.name === "Test Capture" && artifact.path === path.join(dir, "cap-abc123.png"), "saveCaptureArtifact sanitizes name and path");
  ok(artifact.dataUrl === dataUrlOf(png) && artifact.createdAt === 1_700_000_000_000, "saveCaptureArtifact echoes dataUrl/createdAt");
  ok(existsSync(dir) && (statSync(dir).mode & 0o777) === 0o700, "captures dir is 0700");
  ok((statSync(artifact.path).mode & 0o777) === 0o600, "capture file is 0600");
  ok(readFileSync(artifact.path).equals(png), "capture file bytes match PNG");
  ok(readdirSync(dir).every((name) => !name.endsWith(".tmp")), "atomic write leaves no temp files");
  ok(!existsSync(path.join(dir, "cap-abc123.json")), "no metadata sidecar written");
  ok(listCaptureArtifacts(configRoot).length === 1 && listCaptureArtifacts(configRoot)[0].id === "cap-abc123", "listCaptureArtifacts lists saved capture");
  ok(listCaptureArtifacts(configRoot)[0].bytes === png.length, "listCaptureArtifacts reports bytes");

  const autoSaved = saveCaptureArtifact(configRoot, { dataUrl: dataUrlOf(makePng(6, 6, { pad: 160 })), name: "auto" }, { now: () => 1_700_000_001_000 });
  ok(VISUAL_CAPTURE_ID_RE.test(autoSaved.id) && autoSaved.id !== artifact.id, "auto capture id matches regex and is unique");
  ok((statSync(autoSaved.path).mode & 0o777) === 0o600, "auto-saved capture file is 0600");

  let invalidSaveErr = null;
  try {
    saveCaptureArtifact(configRoot, { dataUrl: "data:text/plain;base64,AAAA" });
  } catch (error) {
    invalidSaveErr = error;
  }
  ok(invalidSaveErr instanceof Error, "saveCaptureArtifact rejects non-PNG data URLs");
  let invalidIdErr = null;
  try {
    saveCaptureArtifact(configRoot, { dataUrl: dataUrlOf(png) }, { id: "../evil" });
  } catch (error) {
    invalidIdErr = error;
  }
  ok(invalidIdErr instanceof Error && /Invalid capture id/.test(invalidIdErr.message), "saveCaptureArtifact rejects invalid explicit ids");

  const deleted = deleteCaptureArtifact(configRoot, autoSaved.id);
  ok(deleted.deleted === true && deleted.id === autoSaved.id && !existsSync(autoSaved.path), "deleteCaptureArtifact removes file");
  const deletedAgain = deleteCaptureArtifact(configRoot, autoSaved.id);
  ok(deletedAgain.deleted === false, "deleteCaptureArtifact reports missing file");
  let deleteGuardErr = null;
  try {
    deleteCaptureArtifact(configRoot, "../evil");
  } catch (error) {
    deleteGuardErr = error;
  }
  ok(deleteGuardErr instanceof Error && /Invalid capture id/.test(deleteGuardErr.message), "deleteCaptureArtifact rejects traversal ids");

  // Prune: oldest-first, respects maxFiles, keeps at least one file, ignores unrelated files.
  const pruneRoot = path.join(tmp, "prune-config");
  const pruneDir = capturesDir(pruneRoot);
  mkdirSync(pruneDir, { recursive: true, mode: 0o700 });
  const prunePng = makePng(4, 4, { pad: 160 });
  const baseTime = 1_700_000_000_000;
  for (let i = 0; i < 5; i += 1) {
    const file = path.join(pruneDir, `cap-prune${i}.png`);
    writeFileSync(file, prunePng, { mode: 0o600 });
    const stamp = (baseTime + i * 1000) / 1000;
    utimesSync(file, stamp, stamp);
  }
  writeFileSync(path.join(pruneDir, "notes.txt"), "unrelated", { mode: 0o600 });
  writeFileSync(path.join(pruneDir, "cap-upper.png"), "x", { mode: 0o600 });
  const pruned = pruneCaptures(pruneRoot, { maxFiles: 2 });
  ok(pruned.removed === 3 && pruned.files === 2, "pruneCaptures removes oldest files beyond maxFiles");
  const remaining = listCaptureArtifacts(pruneRoot).map((entry) => entry.id).sort();
  ok(remaining.length === 2 && remaining.includes("cap-prune3") && remaining.includes("cap-prune4"), "prune keeps newest captures");
  ok(existsSync(path.join(pruneDir, "notes.txt")) && existsSync(path.join(pruneDir, "cap-upper.png")), "prune ignores unrelated/invalid files");
  const prunedToZero = pruneCaptures(pruneRoot, { maxFiles: 1, maxTotalBytes: 1024 });
  ok(prunedToZero.files === 1, "pruneCaptures keeps at least one file");
  const pruneBytesRoot = path.join(tmp, "prune-bytes");
  const pruneBytesDir = capturesDir(pruneBytesRoot);
  mkdirSync(pruneBytesDir, { recursive: true, mode: 0o700 });
  const bigPng = makePng(8, 8, { pad: 2000 });
  for (let i = 0; i < 3; i += 1) {
    const file = path.join(pruneBytesDir, `cap-bytes${i}.png`);
    writeFileSync(file, bigPng, { mode: 0o600 });
    const stamp = (baseTime + i * 1000) / 1000;
    utimesSync(file, stamp, stamp);
  }
  const prunedBytes = pruneCaptures(pruneBytesRoot, { maxFiles: 10, maxTotalBytes: bigPng.length + 10 });
  ok(prunedBytes.removed === 2 && prunedBytes.files === 1 && prunedBytes.bytes <= bigPng.length + 10, "pruneCaptures enforces maxTotalBytes oldest-first");
  const savePruneRoot = path.join(tmp, "save-prune");
  saveCaptureArtifact(savePruneRoot, { dataUrl: dataUrlOf(png), name: "one" }, { id: "cap-one111", maxFiles: 1 });
  saveCaptureArtifact(savePruneRoot, { dataUrl: dataUrlOf(png), name: "two" }, { id: "cap-two222", maxFiles: 1 });
  ok(listCaptureArtifacts(savePruneRoot).length === 1, "saveCaptureArtifact prunes to maxFiles after write");

  // 5. Desktop sources/capture validation with injectable mocks.
  const thumbPng = makePng(32, 18, { pad: 160 });
  const sourceMocks = [
    { id: "window:200:0", name: "  Editor\n", thumbnail: mockImage({ png: thumbPng, width: 32, height: 18, dataUrl: dataUrlOf(thumbPng) }), appIcon: mockImage({ png: thumbPng, dataUrl: dataUrlOf(thumbPng) }) },
    { id: "screen:0:0", name: "Screen 1", thumbnail: mockImage({ png: thumbPng, dataUrl: dataUrlOf(thumbPng) }) },
    { id: "screen:0:0", name: "Duplicate", thumbnail: mockImage({ png: thumbPng, dataUrl: dataUrlOf(thumbPng) }) },
    { id: "bogus:1", name: "Bogus", thumbnail: mockImage({ png: thumbPng, dataUrl: dataUrlOf(thumbPng) }) },
    { id: "window:300:0", name: "", thumbnail: mockImage({ png: thumbPng, dataUrl: "data:text/html;base64,AAAA" }) },
  ];
  let getSourcesCalls = [];
  const desktopCapturer = {
    async getSources(options) {
      getSourcesCalls.push(options);
      return sourceMocks;
    },
  };
  const listed = await listCaptureSources({ desktopCapturer });
  ok(listed.ok === true && listed.sources.length === 3, "listCaptureSources filters invalid/duplicate sources");
  ok(listed.sources[0].kind === "screen" && listed.sources[0].id === "screen:0:0" && listed.sources[0].name === "Screen 1", "sources sorted screens first with sanitized names");
  ok(listed.sources.some((s) => s.id === "window:200:0" && s.name === "Editor" && s.thumbnailDataUrl === dataUrlOf(thumbPng) && s.appIcon === dataUrlOf(thumbPng)), "window source includes sanitized thumbnail/icon");
  const sanitizedWindow = listed.sources.find((s) => s.id === "window:300:0");
  ok(sanitizedWindow.name === "Window" && sanitizedWindow.thumbnailDataUrl === "" && sanitizedWindow.appIcon === undefined, "invalid thumbnail data URL dropped and empty name falls back");
  ok(getSourcesCalls.length === 1 && getSourcesCalls[0].types.join(",") === "screen,window" && getSourcesCalls[0].thumbnailSize.width === 480 && getSourcesCalls[0].fetchWindowIcons === true, "getSources called with bounded thumbnail size and both types");
  const noCapturer = await listCaptureSources({ desktopCapturer: null });
  ok(noCapturer.ok === false && noCapturer.sources.length === 0 && /not available/.test(noCapturer.error || ""), "missing desktopCapturer returns unavailable error");
  const throwing = await listCaptureSources({ desktopCapturer: { getSources: async () => { throw new Error("denied"); } } });
  ok(throwing.ok === false && /denied/.test(throwing.error || "") && throwing.sources.length === 0, "desktopCapturer errors are sanitized into result");
  const slow = await listCaptureSources({ desktopCapturer: { getSources: () => new Promise(() => {}) }, sourcesTimeoutMs: 100 });
  ok(slow.ok === false && /Timed out/.test(slow.error || ""), "slow desktopCapturer times out");

  const fullPng = makePng(160, 90, { pad: 160, varied: true });
  const screenMock = { getPrimaryDisplay: () => ({ size: { width: 160, height: 90 } }) };
  const captureCalls = [];
  const captureCapturer = {
    async getSources(options) {
      captureCalls.push(options);
      return [{ id: "screen:0:0", name: "Main Screen", thumbnail: mockImage({ png: fullPng, width: 160, height: 90, varied: true }) }];
    },
  };
  const captured = await captureSourceWithDeps({ desktopCapturer: captureCapturer, screen: screenMock }, "screen:0:0");
  ok(captured.ok === true && captured.id === "screen:0:0" && captured.kind === "screen" && captured.name === "Main Screen", "captureSourceWithDeps returns captured source metadata");
  ok(captured.dataUrl === dataUrlOf(fullPng) && captured.width === 160 && captured.height === 90 && captured.bytes === fullPng.length, "captureSourceWithDeps returns bounded PNG data URL");
  ok(captureCalls[0].types.join(",") === "screen" && captureCalls[0].thumbnailSize.width === 320 && captureCalls[0].thumbnailSize.height === 240, "capture requests only the source kind at display size");
  const badIdCapture = await captureSourceWithDeps({ desktopCapturer: captureCapturer }, "../etc");
  ok(badIdCapture.ok === false && badIdCapture.code === "EINVAL", "capture rejects invalid source id");
  const noCapturerCapture = await captureSourceWithDeps({ desktopCapturer: null }, "screen:0:0");
  ok(noCapturerCapture.ok === false && noCapturerCapture.code === "EUNAVAILABLE", "capture reports unavailable without desktopCapturer");
  const missingSource = await captureSourceWithDeps({ desktopCapturer: { getSources: async () => [] } }, "screen:0:0");
  ok(missingSource.ok === false && missingSource.code === "ENOENT", "capture reports missing source");
  const emptyCapture = await captureSourceWithDeps({ desktopCapturer: { getSources: async () => [{ id: "screen:0:0", name: "S", thumbnail: mockImage({ empty: true }) }] } }, "screen:0:0");
  ok(emptyCapture.ok === false && emptyCapture.code === "ECAPTURE", "capture rejects empty image");
  const invalidPngCapture = await captureSourceWithDeps({ desktopCapturer: { getSources: async () => [{ id: "screen:0:0", name: "S", thumbnail: { toPNG: () => Buffer.from("nope") } }] } }, "screen:0:0");
  ok(invalidPngCapture.ok === false && invalidPngCapture.code === "EINVAL", "capture rejects non-PNG bytes");
  const hugeDimsCapture = await captureSourceWithDeps({ desktopCapturer: { getSources: async () => [{ id: "screen:0:0", name: "S", thumbnail: mockImage({ png: headerOnlyPng(5000, 10), width: 5000, height: 10 }) }] } }, "screen:0:0");
  ok(hugeDimsCapture.ok === false && hugeDimsCapture.code === "ETOOLARGE", "capture rejects oversized dimensions");
  const noThumbCapture = await captureSourceWithDeps({ desktopCapturer: { getSources: async () => [{ id: "screen:0:0", name: "S", thumbnail: null }] } }, "screen:0:0");
  ok(noThumbCapture.ok === false && noThumbCapture.code === "ECAPTURE", "capture rejects missing thumbnail");
  const timeoutCapture = await captureSourceWithDeps({ desktopCapturer: { getSources: () => new Promise(() => {}) }, captureTimeoutMs: 100 }, "screen:0:0");
  ok(timeoutCapture.ok === false && timeoutCapture.code === "ECAPTURE" && /Timed out/.test(timeoutCapture.error || ""), "capture times out");
  const clampedCapture = await captureSourceWithDeps(
    { desktopCapturer: { getSources: async (options) => { captureCalls.push(options); return [{ id: "window:9:0", name: "W", thumbnail: mockImage({ png: fullPng, width: 160, height: 90 }) }]; } }, screen: { getPrimaryDisplay: () => ({ size: { width: 99999, height: 99999 } }) } },
    "window:9:0",
    { maxWidth: 10000, maxHeight: 40 },
  );
  const clampedCall = captureCalls[captureCalls.length - 1];
  ok(clampedCall.thumbnailSize.width === 4096 && clampedCall.thumbnailSize.height === 64, "capture clamps requested dimensions to 64..4096");
  ok(clampedCapture.ok === true && clampedCapture.kind === "window", "window capture succeeds");

  // 6. Clipboard helpers: legacy sync mocks.
  const legacyPng = makePng(10, 10, { pad: 160 });
  const legacyUrl = dataUrlOf(legacyPng);
  const writtenImages = [];
  const createdBuffers = [];
  const legacyNativeImage = {
    createFromBuffer(buffer) {
      createdBuffers.push(buffer);
      return mockImage({ png: buffer, width: 10, height: 10 });
    },
  };
  const legacyClipboard = {
    writeImage(image) {
      writtenImages.push(image);
    },
    readImage() {
      return mockImage({ png: legacyPng, width: 10, height: 10 });
    },
  };
  const copiedLegacy = await copyPngToClipboard(legacyUrl, { clipboard: legacyClipboard, nativeImage: legacyNativeImage });
  ok(copiedLegacy.ok === true && copiedLegacy.bytes === legacyPng.length, "legacy clipboard copy succeeds");
  ok(writtenImages.length === 1 && createdBuffers.length === 1 && createdBuffers[0].equals(legacyPng), "legacy writeImage receives nativeImage created from PNG bytes");
  const badCopy = await copyPngToClipboard("data:image/png;base64,AAAA", { clipboard: legacyClipboard, nativeImage: legacyNativeImage });
  ok(badCopy.ok === false && /Invalid|signature|PNG/i.test(badCopy.error || "") && writtenImages.length === 1, "copy rejects invalid PNG without writing clipboard");
  const oversizedCopy = await copyPngToClipboard("data:image/png;base64," + "A".repeat(14 * 1024 * 1024), { clipboard: legacyClipboard, nativeImage: legacyNativeImage });
  ok(oversizedCopy.ok === false && /10 MB limit/.test(oversizedCopy.error || "") && writtenImages.length === 1, "copy rejects oversized PNG without writing clipboard");
  const noClipboardCopy = await copyPngToClipboard(legacyUrl, { clipboard: null, nativeImage: legacyNativeImage });
  ok(noClipboardCopy.ok === false && /not available/.test(noClipboardCopy.error || ""), "copy reports unavailable clipboard");
  const emptyImageCopy = await copyPngToClipboard(legacyUrl, { clipboard: legacyClipboard, nativeImage: { createFromBuffer: () => mockImage({ empty: true }) } });
  ok(emptyImageCopy.ok === false && /prepare image/.test(emptyImageCopy.error || ""), "copy rejects empty native image");
  const throwingCopy = await copyPngToClipboard(legacyUrl, { clipboard: { writeImage: () => { throw new Error("boom"); } }, nativeImage: legacyNativeImage });
  ok(throwingCopy.ok === false && /boom/.test(throwingCopy.error || ""), "copy catches clipboard errors");
  const legacyRead = await readClipboardPng({ clipboard: legacyClipboard, nativeImage: legacyNativeImage });
  ok(legacyRead === legacyUrl, "legacy readImage returns PNG data URL");
  const emptyRead = await readClipboardPng({ clipboard: { readImage: () => mockImage({ empty: true }) }, nativeImage: legacyNativeImage });
  ok(emptyRead === null, "legacy readImage rejects empty image");
  const missingRead = await readClipboardPng({ clipboard: { readImage: () => null }, nativeImage: legacyNativeImage });
  ok(missingRead === null, "legacy readImage rejects null image");
  const invalidRead = await readClipboardPng({ clipboard: { readImage: () => mockImage({ png: Buffer.from("nope") }) }, nativeImage: legacyNativeImage });
  ok(invalidRead === null, "legacy readImage rejects invalid PNG bytes");
  let resizedDims = null;
  const hugeRead = await readClipboardPng({
    clipboard: {
      readImage: () =>
        mockImage({
          png: headerOnlyPng(5000, 2500),
          width: 5000,
          height: 2500,
          onResize: (opts) => {
            resizedDims = opts;
          },
        }),
    },
    nativeImage: legacyNativeImage,
  });
  ok(hugeRead && hugeRead.startsWith("data:image/png;base64,"), "legacy readImage resizes oversized dimensions");
  ok(resizedDims && resizedDims.width === 4096 && resizedDims.height === 2048, "legacy readImage resize is bounded to 4096px");
  const noReadClipboard = await readClipboardPng({ clipboard: null });
  ok(noReadClipboard === null, "read returns null without clipboard");

  // 7. Clipboard helpers: Electron 45 async ClipboardItem mocks.
  const asyncWritten = [];
  class FakeClipboardItem {
    constructor(items) {
      this.items = items;
      this.types = Object.keys(items);
    }
    async getType(type) {
      return this.items[type];
    }
  }
  const asyncClipboard = {
    async write(items) {
      asyncWritten.push(...items);
    },
    async read() {
      return [
        new FakeClipboardItem({ "text/plain": new Blob(["plain text"], { type: "text/plain" }) }),
        new FakeClipboardItem({ "image/png": new Blob([legacyPng], { type: "image/png" }) }),
      ];
    },
  };
  const copiedAsync = await copyPngToClipboard(legacyUrl, { clipboard: asyncClipboard, clipboardItem: FakeClipboardItem });
  ok(copiedAsync.ok === true && copiedAsync.bytes === legacyPng.length, "async clipboard copy succeeds");
  ok(asyncWritten.length === 1 && asyncWritten[0] instanceof FakeClipboardItem, "async write receives a ClipboardItem");
  ok(asyncWritten[0].types.join(",") === "image/png", "ClipboardItem carries image/png");
  const writtenBlob = asyncWritten[0].items["image/png"];
  ok(writtenBlob instanceof Blob && writtenBlob.size === legacyPng.length && writtenBlob.type === "image/png", "ClipboardItem blob wraps PNG bytes");
  const blobBytes = Buffer.from(await writtenBlob.arrayBuffer());
  ok(blobBytes.equals(legacyPng), "ClipboardItem blob bytes are the original PNG");
  const asyncRead = await readClipboardPng({ clipboard: asyncClipboard });
  ok(asyncRead === legacyUrl, "async read() extracts image/png ClipboardItem");
  const asyncInvalid = await readClipboardPng({
    clipboard: { async read() { return [new FakeClipboardItem({ "image/png": new Blob([Buffer.from("not png")], { type: "image/png" }) })]; } },
  });
  ok(asyncInvalid === null, "async read rejects invalid PNG blob");
  const asyncEmpty = await readClipboardPng({ clipboard: { async read() { return []; } } });
  ok(asyncEmpty === null, "async read handles empty clipboard");
  const asyncNoPng = await readClipboardPng({ clipboard: { async read() { return [new FakeClipboardItem({ "text/plain": new Blob(["x"]) })]; } } });
  ok(asyncNoPng === null, "async read ignores non-image items");
  const asyncOversized = await readClipboardPng({
    clipboard: { async read() { return [new FakeClipboardItem({ "image/png": new Blob([headerOnlyPng(5000, 5000)], { type: "image/png" }) })]; } },
  });
  ok(asyncOversized === null, "async read rejects oversized dimensions without nativeImage resize");
  const asyncMissingCtor = await copyPngToClipboard(legacyUrl, { clipboard: asyncClipboard, clipboardItem: null });
  ok(asyncMissingCtor.ok === false && /not available/.test(asyncMissingCtor.error || ""), "async copy reports unavailable without ClipboardItem constructor");
  const asyncThrowing = await copyPngToClipboard(legacyUrl, { clipboard: { write: async () => { throw new Error("denied"); } }, clipboardItem: FakeClipboardItem });
  ok(asyncThrowing.ok === false && /denied/.test(asyncThrowing.error || ""), "async copy catches write errors");

  // 8. Picker overlay script contract.
  const overlayScript = buildElementPickerScript();
  const cancelScript = cancelElementPickerScript();
  ok(typeof overlayScript === "string" && overlayScript.length > 2000, "overlay script is generated");
  ok(overlayScript.includes('data-pi-nook-picker') && overlayScript.includes("aria-hidden"), "overlay uses marker attribute and hides from a11y tree");
  ok(/pointer-events:\s*none/.test(overlayScript), "overlay never intercepts real mouse events");
  ok(overlayScript.includes("mousemove") && overlayScript.includes("click") && overlayScript.includes("keydown") && overlayScript.includes("contextmenu") && overlayScript.includes("scroll"), "overlay listens to hover/click/Esc/right-click/scroll");
  ok(overlayScript.includes('event.key === "Escape"') && overlayScript.includes('finish({ cancelled: true, reason: "escape" })'), "Escape cancels selection");
  ok(overlayScript.includes('finish({ cancelled: true, reason: "contextmenu" })'), "right-click cancels selection");
  ok(overlayScript.includes("event.preventDefault()") && overlayScript.includes("stopImmediatePropagation"), "overlay suppresses page click handlers");
  ok(overlayScript.includes("isOverlay") && overlayScript.includes("closest("), "overlay ignores its own elements");
  ok(overlayScript.includes("isPasswordField") && /type === "password"/.test(overlayScript) && overlayScript.includes("password field blocked"), "overlay detects and blocks password fields");
  ok(!/\.value\b/.test(overlayScript), "overlay never reads form control values");
  ok(overlayScript.includes('tag === "input" || tag === "textarea" || tag === "select"') && overlayScript.includes("Never read form control values"), "overlay skips text for form controls");
  ok(overlayScript.includes("CSS.escape") && overlayScript.includes(":nth-of-type(") && overlayScript.includes('parts.join(" > ")'), "overlay builds stable unique selectors");
  ok(overlayScript.includes("window.__piNookElementPicker") && overlayScript.includes('const PICKER_ID = "__pi_nook_picker_v1"'), "overlay exposes idempotent picker handle");
  ok(overlayScript.includes("window.__piNookElementPicker =") && overlayScript.includes("if (existing && typeof existing.cancel") && overlayScript.includes("delete window.__piNookElementPicker"), "overlay cleans up previous instance and handle");
  ok(overlayScript.includes(String(VISUAL_MAX_TEXT_CHARS)) && overlayScript.includes(String(VISUAL_MAX_SELECTOR_CHARS)) && overlayScript.includes(String(VISUAL_MAX_URL_CHARS)) && overlayScript.includes(String(VISUAL_MAX_TITLE_CHARS)), "overlay interpolates metadata caps");
  ok(overlayScript.includes("document.title") && overlayScript.includes("location.href"), "overlay reads page title/url");
  ok(cancelScript.includes("window.__piNookElementPicker") && cancelScript.includes("picker.cancel()") && cancelScript.includes("return true"), "cancel script invokes active picker handle");

  // 9. URL + metadata sanitizer.
  ok(sanitizeBrowserUrl("https://example.com/a/b?x=1#frag") === "https://example.com/a/b?x=1#frag", "https URL accepted");
  ok(sanitizeBrowserUrl("http://127.0.0.1:8080/page") === "http://127.0.0.1:8080/page", "http URL accepted");
  ok(sanitizeBrowserUrl("https://user:pass@example.com/path") === "https://example.com/path", "URL credentials stripped");
  ok(sanitizeBrowserUrl("javascript:alert(1)") === "" && sanitizeBrowserUrl("file:///etc/passwd") === "" && sanitizeBrowserUrl("data:text/html,x") === "" && sanitizeBrowserUrl("") === "", "non-http(s) URLs rejected");
  ok(sanitizeBrowserUrl("https://example.com/" + "a".repeat(1000)).length === VISUAL_MAX_URL_CHARS, "URL capped at 500 chars");
  ok(sanitizeBrowserUrl(null) === "" && sanitizeBrowserUrl("not a url") === "", "malformed URLs rejected");

  const pickerRaw = {
    tagName: "BUTTON",
    selector: "button#pick-target.primary",
    text: "  Open sk-1234567890abcdef1234567890 settings  ",
    role: " button ",
    ariaLabel: "Open api_key=1234567890abcdef settings",
    rect: { x: 10.4, y: 20.6, width: 120.2, height: 32.8 },
    pageUrl: "https://user:pass@example.com/page",
    pageTitle: "Fixture sk-1234567890abcdef1234567890",
  };
  const sanitized = sanitizeBrowserElementMetadata(pickerRaw);
  ok(sanitized && sanitized.tagName === "button" && sanitized.selector === "button#pick-target.primary", "metadata keeps safe tag/selector");
  ok(sanitized.text === "Open [redacted] settings", "metadata redacts secrets in text");
  ok(sanitized.role === "button" && sanitized.ariaLabel === "Open [redacted] settings", "metadata trims role and redacts aria-label");
  ok(sanitized.rect.x === 10 && sanitized.rect.y === 21 && sanitized.rect.width === 120 && sanitized.rect.height === 33, "metadata rounds/clamps rect");
  ok(sanitized.pageUrl === "https://example.com/page", "metadata strips URL credentials");
  ok(sanitized.pageTitle === "Fixture [redacted]", "metadata redacts page title secrets");
  ok(!("value" in sanitized) && !("inputType" in sanitized), "metadata whitelist drops unknown fields");

  const longMeta = sanitizeBrowserElementMetadata({
    tagName: "div><img onerror=1",
    selector: "a".repeat(500),
    text: "b".repeat(500),
    ariaLabel: "c".repeat(500),
    pageTitle: "d".repeat(500),
    pageUrl: "https://example.com/" + "e".repeat(800),
    rect: { x: -999999, y: 999999, width: -5, height: 999999 },
  });
  ok(longMeta && longMeta.tagName === "div", "invalid tag fallback to div");
  ok(longMeta.selector.length === VISUAL_MAX_SELECTOR_CHARS && longMeta.text.length === VISUAL_MAX_TEXT_CHARS, "selector/text caps enforced");
  ok(longMeta.ariaLabel.length === 120 && longMeta.pageTitle.length === VISUAL_MAX_TITLE_CHARS && longMeta.pageUrl.length === VISUAL_MAX_URL_CHARS, "aria/page title/url caps enforced");
  ok(longMeta.rect.x === -10000 && longMeta.rect.y === 100000 && longMeta.rect.width === 0 && longMeta.rect.height === 100000, "rect bounds clamped");
  ok(sanitizeBrowserElementMetadata(null) === null && sanitizeBrowserElementMetadata([]) === null && sanitizeBrowserElementMetadata("x") === null, "non-object metadata rejected");
  ok(sanitizeBrowserElementMetadata({ tagName: "input", text: "secret", inputType: "password" }) === null, "password input metadata rejected (inputType)");
  ok(sanitizeBrowserElementMetadata({ tagName: "input", type: "password" }) === null, "password input metadata rejected (type)");
  ok(sanitizeBrowserElementMetadata({ tagName: "INPUT", isPassword: true }) === null, "password input metadata rejected (isPassword)");
  const inputMeta = sanitizeBrowserElementMetadata({ tagName: "input", text: "typed secret value", ariaLabel: "Email" });
  ok(inputMeta && inputMeta.text === "" && inputMeta.ariaLabel === "Email", "form control text values are dropped");
  ok(isPasswordPickerResult({ blocked: true, reason: "password" }) === true && isPasswordPickerResult({ metadata: { tagName: "input", type: "password" } }) === true && isPasswordPickerResult({ metadata: { tagName: "button" } }) === false && isPasswordPickerResult(null) === false, "isPasswordPickerResult variants");
  const caption = buildElementCaption(sanitized);
  ok(caption === 'Element: button#pick-target.primary — "Open [redacted] settings"', "buildElementCaption composes selector + redacted text");
  ok(buildElementCaption({ selector: "s".repeat(500), text: "t".repeat(500) }).length <= VISUAL_MAX_CAPTION_CHARS, "buildElementCaption caps at 320");
  ok(buildElementCaption(null) === "", "buildElementCaption handles null");

  // 10. Picker orchestration.
  const cropPng = makePng(120, 32, { pad: 160, varied: true });
  const fullPngPick = makePng(640, 400, { pad: 160, varied: true });
  const pickCalls = [];
  const selection = {
    cancelled: false,
    blocked: false,
    metadata: {
      tagName: "button",
      selector: "button#pick-target.primary",
      text: "Open settings",
      role: "button",
      ariaLabel: "Open settings",
      rect: { x: 10, y: 20, width: 120, height: 32 },
      pageUrl: "https://user:pass@example.com/ignored",
      pageTitle: "ignored title",
    },
  };
  function makeWebContents(options = {}) {
    const calls = { executed: [], captures: [] };
    const wc = {
      async executeJavaScript(script) {
        calls.executed.push(script);
        if (options.execute) return await options.execute(script);
        return selection;
      },
      async capturePage(rect) {
        calls.captures.push(rect);
        if (options.capture) return await options.capture(rect);
        return mockImage({ png: rect ? cropPng : fullPngPick, width: rect ? 120 : 640, height: rect ? 32 : 400, varied: true });
      },
      getURL: () => options.url ?? "https://example.com/form",
      getTitle: () => options.title ?? "Fixture Form",
      isDestroyed: () => Boolean(options.destroyed),
    };
    return { wc, calls };
  }
  const pickerNone = await pickBrowserElement(null);
  ok(pickerNone.ok === false && pickerNone.code === "ENOBROWSER", "picker rejects missing webContents");
  const pickerDestroyed = await pickBrowserElement(makeWebContents({ destroyed: true }).wc);
  ok(pickerDestroyed.ok === false && pickerDestroyed.code === "ENOBROWSER" && /closed/.test(pickerDestroyed.error || ""), "picker rejects destroyed webContents");
  const pickerNoPage = await pickBrowserElement(makeWebContents({ url: "about:blank" }).wc);
  ok(pickerNoPage.ok === false && pickerNoPage.code === "ENOPAGE", "picker rejects non-http(s) page");
  const pickerBadUrl = await pickBrowserElement(makeWebContents({ url: "javascript:alert(1)", title: "x" }).wc);
  ok(pickerBadUrl.ok === false && pickerBadUrl.code === "ENOPAGE", "picker rejects javascript: URL");
  const pickerOk = await pickBrowserElement(makeWebContents().wc);
  ok(pickerOk.ok === true && pickerOk.cancelled === undefined, "picker resolves metadata + screenshot");
  ok(pickerOk.metadata.tagName === "button" && pickerOk.metadata.selector === "button#pick-target.primary" && pickerOk.metadata.text === "Open settings", "picker sanitizes metadata fields");
  ok(pickerOk.metadata.pageUrl === "https://example.com/form" && pickerOk.metadata.pageTitle === "Fixture Form", "picker overrides page URL/title with live view values");
  ok(pickerOk.screenshotDataUrl === dataUrlOf(cropPng) && pickerOk.width === 120 && pickerOk.height === 32 && pickerOk.bytes === cropPng.length, "picker returns cropped PNG data URL");
  ok(pickerOk.caption === 'Element: button#pick-target.primary — "Open settings"', "picker returns caption suggestion");
  const pickerCtx = makeWebContents();
  await pickBrowserElement(pickerCtx.wc);
  ok(pickerCtx.calls.executed.length === 1 && pickerCtx.calls.executed[0].includes("__pi_nook_picker_v1"), "picker injects overlay script once");
  ok(pickerCtx.calls.captures.length === 1 && pickerCtx.calls.captures[0].x === 10 && pickerCtx.calls.captures[0].y === 20 && pickerCtx.calls.captures[0].width === 120 && pickerCtx.calls.captures[0].height === 32, "picker calls capturePage with element rect");

  const pickerCancelled = await pickBrowserElement(makeWebContents({ execute: async () => ({ cancelled: true, reason: "escape" }) }).wc);
  ok(pickerCancelled.ok === false && pickerCancelled.cancelled === true && pickerCancelled.code === "ECANCELLED", "picker maps cancelled selection");
  const pickerPasswordBlocked = await pickBrowserElement(makeWebContents({ execute: async () => ({ cancelled: false, blocked: true, reason: "password" }) }).wc);
  ok(pickerPasswordBlocked.ok === false && pickerPasswordBlocked.code === "EPASSWORD" && /Password/.test(pickerPasswordBlocked.error || ""), "picker blocks password fields (blocked flag)");
  const passwordCtx = makeWebContents({ execute: async () => ({ cancelled: false, blocked: false, metadata: { tagName: "input", type: "password", text: "hunter2", rect: { x: 0, y: 0, width: 10, height: 10 } } }) });
  const pickerPasswordMeta = await pickBrowserElement(passwordCtx.wc);
  ok(pickerPasswordMeta.ok === false && pickerPasswordMeta.code === "EPASSWORD" && passwordCtx.calls.captures.length === 0, "picker blocks password metadata without capturing");
  ok(!JSON.stringify(pickerPasswordMeta).includes("hunter2"), "password field value never appears in picker result");
  const pickerNoData = await pickBrowserElement(makeWebContents({ execute: async () => null }).wc);
  ok(pickerNoData.ok === false && pickerNoData.code === "EINVAL", "picker rejects empty selection result");
  const pickerBadMeta = await pickBrowserElement(makeWebContents({ execute: async () => ({ cancelled: false, metadata: { tagName: "input", isPassword: true } }) }).wc);
  ok(pickerBadMeta.ok === false && pickerBadMeta.code === "EPASSWORD", "picker rejects isPassword metadata");
  const pickerEmptyMeta = await pickBrowserElement(makeWebContents({ execute: async () => ({ cancelled: false, metadata: null }) }).wc);
  ok(pickerEmptyMeta.ok === false && pickerEmptyMeta.code === "EINVAL", "picker rejects missing metadata");
  const pickerThrow = await pickBrowserElement(makeWebContents({ execute: async () => { throw new Error("Script failed"); } }).wc);
  ok(pickerThrow.ok === false && pickerThrow.code === "ECLOSED", "picker maps script errors to closed/changed page");

  // Uniform crop falls back to full-page capture.
  const fallbackCtx = makeWebContents({
    capture: async (rect) => (rect ? mockImage({ empty: true }) : mockImage({ png: fullPngPick, width: 640, height: 400, varied: true })),
  });
  const pickerFallback = await pickBrowserElement(fallbackCtx.wc);
  ok(pickerFallback.ok === true && pickerFallback.screenshotDataUrl === dataUrlOf(fullPngPick), "picker falls back to full capture when crop is unusable");
  ok(fallbackCtx.calls.captures.length === 2 && fallbackCtx.calls.captures[0] && fallbackCtx.calls.captures[1] === undefined, "fallback calls capturePage(rect) then capturePage()");
  const uniformCtx = makeWebContents({
    capture: async (rect) => (rect ? mockImage({ png: cropPng, width: 120, height: 32, uniform: true }) : mockImage({ png: fullPngPick, width: 640, height: 400, varied: true })),
  });
  const pickerUniform = await pickBrowserElement(uniformCtx.wc);
  ok(pickerUniform.ok === true && pickerUniform.screenshotDataUrl === dataUrlOf(fullPngPick), "uniform crop falls back to full capture");
  const allEmptyCtx = makeWebContents({ capture: async () => mockImage({ empty: true }) });
  const pickerEmpty = await pickBrowserElement(allEmptyCtx.wc);
  ok(pickerEmpty.ok === false && pickerEmpty.code === "ECAPTURE", "picker reports ECAPTURE when no pixels captured");

  // CDP-style fallback when native capturePage cannot grab a surface (hidden/offscreen windows).
  const fallbackCalls = [];
  const fallbackCropCtx = makeWebContents({ capture: async () => { throw new Error("UnknownVizError"); } });
  const pickerFallbackCrop = await pickBrowserElement(fallbackCropCtx.wc, {
    captureFallback: async (rect) => {
      fallbackCalls.push(rect);
      return cropPng;
    },
  });
  ok(pickerFallbackCrop.ok === true && pickerFallbackCrop.screenshotDataUrl === dataUrlOf(cropPng), "picker uses captureFallback crop when capturePage throws");
  ok(fallbackCalls.length === 1 && fallbackCalls[0].x === 10 && fallbackCalls[0].y === 20 && fallbackCalls[0].width === 120 && fallbackCalls[0].height === 32, "captureFallback receives the element crop rect");
  const fallbackCalls2 = [];
  const fallbackFullCtx = makeWebContents({ capture: async () => mockImage({ empty: true }) });
  const pickerFallbackFull = await pickBrowserElement(fallbackFullCtx.wc, {
    captureFallback: async (rect) => {
      fallbackCalls2.push(rect);
      return rect ? Buffer.from("bad") : fullPngPick;
    },
  });
  ok(pickerFallbackFull.ok === true && pickerFallbackFull.screenshotDataUrl === dataUrlOf(fullPngPick), "picker falls back to full captureFallback when crop fallback is invalid");
  ok(fallbackCalls2.length === 2 && fallbackCalls2[0] && fallbackCalls2[1] === null, "captureFallback called with rect then null");
  const pickerFallbackBad = await pickBrowserElement(makeWebContents({ capture: async () => { throw new Error("cap"); } }).wc, {
    captureFallback: async () => Buffer.from("not a png"),
  });
  ok(pickerFallbackBad.ok === false && pickerFallbackBad.code === "ECAPTURE", "picker reports ECAPTURE when fallback also fails");
  const pickerFallbackThrows = await pickBrowserElement(makeWebContents({ capture: async () => { throw new Error("cap"); } }).wc, {
    captureFallback: async () => { throw new Error("cdp down"); },
  });
  ok(pickerFallbackThrows.ok === false && pickerFallbackThrows.code === "ECAPTURE", "picker catches captureFallback errors");
  const tinyCtx = makeWebContents({ execute: async () => ({ cancelled: false, metadata: { tagName: "span", selector: "span", text: "x", rect: { x: 5, y: 5, width: 1, height: 1 }, pageUrl: "https://example.com", pageTitle: "T" } }), capture: async () => mockImage({ png: fullPngPick, width: 640, height: 400, varied: true }) });
  const pickerTiny = await pickBrowserElement(tinyCtx.wc);
  ok(pickerTiny.ok === true && tinyCtx.calls.captures.length === 1 && tinyCtx.calls.captures[0] === undefined, "tiny/zero-size rect skips crop and captures full page");
  const negativeRectCtx = makeWebContents({
    execute: async () => ({ cancelled: false, metadata: { tagName: "div", selector: "div", text: "", rect: { x: -20, y: -5, width: 50, height: 40 }, pageUrl: "https://example.com", pageTitle: "T" } }),
  });
  await pickBrowserElement(negativeRectCtx.wc);
  ok(negativeRectCtx.calls.captures[0].x === 0 && negativeRectCtx.calls.captures[0].y === 0, "negative rect coordinates are clamped for capturePage");
  const titleCtx = makeWebContents({ title: "Fixture Bearer abcdefghijklmnopqrstuvwxyz123456" });
  const pickerTitle = await pickBrowserElement(titleCtx.wc);
  ok(pickerTitle.ok === true && pickerTitle.metadata.pageTitle === "Fixture [redacted]", "live page title is redacted");

  // Timeout (clamped to >=100ms) cancels the picker script and returns ETIMEDOUT.
  const timeoutExecuted = [];
  const timeoutCtx = makeWebContents({
    execute: (script) => {
      timeoutExecuted.push(script);
      if (script.includes("const PICKER_ID")) return new Promise(() => {});
      return true;
    },
  });
  const pickerTimeout = await pickBrowserElement(timeoutCtx.wc, { timeoutMs: 100 });
  ok(pickerTimeout.ok === false && pickerTimeout.code === "ETIMEDOUT" && /Timed out/.test(pickerTimeout.error || ""), "picker times out with ETIMEDOUT");
  ok(timeoutExecuted.length === 2 && timeoutExecuted[1].includes("__piNookElementPicker"), "picker timeout injects cancel script");

  // 11. Service wrapper (all injectable deps).
  const serviceRoot = path.join(tmp, "service-config");
  const service = new VisualContextService({
    configRoot: serviceRoot,
    desktopCapturer: { getSources: async () => [{ id: "screen:0:0", name: "Service Screen", thumbnail: mockImage({ png: fullPng, width: 160, height: 90, varied: true }) }] },
    clipboard: legacyClipboard,
    clipboardItem: FakeClipboardItem,
    nativeImage: legacyNativeImage,
    screen: screenMock,
  });
  ok(typeof service.listSources === "function" && typeof service.captureSource === "function" && typeof service.saveCapture === "function" && typeof service.deleteCapture === "function" && typeof service.copyClipboard === "function" && typeof service.readClipboard === "function", "VisualContextService exposes the full API");
  const svcSources = await service.listSources();
  ok(svcSources.ok === true && svcSources.sources.length === 1, "service lists sources");
  const svcCapture = await service.captureSource("screen:0:0");
  ok(svcCapture.ok === true && svcCapture.id === "screen:0:0", "service captures source");
  const svcSaved = service.saveCapture({ dataUrl: dataUrlOf(fullPng), name: "Service Shot" });
  ok(svcSaved.id && existsSync(svcSaved.path) && (statSync(svcSaved.path).mode & 0o777) === 0o600, "service saves capture to temp store");
  const svcCopy = await service.copyClipboard(dataUrlOf(fullPng));
  ok(svcCopy.ok === true, "service copies to clipboard");
  const svcRead = await service.readClipboard();
  ok(svcRead === legacyUrl, "service reads clipboard");
  const svcDeleted = service.deleteCapture(svcSaved.id);
  ok(svcDeleted.deleted === true && !existsSync(svcSaved.path), "service deletes capture");

  // 12. IPC / preload / browser / store / UI / i18n wiring.
  const mainTs = readFileSync("electron/main.ts", "utf8");
  const preloadTs = readFileSync("electron/preload.ts", "utf8");
  const browserTs = readFileSync("electron/browser.ts", "utf8");
  const typesTs = readFileSync("src/types.ts", "utf8");
  const storeTs = readFileSync("src/state/store.ts", "utf8");
  const composerTsx = readFileSync("src/components/Composer.tsx", "utf8");
  const visualTsx = readFileSync("src/components/VisualCapture.tsx", "utf8");
  const visualCss = readFileSync("src/styles/visual-capture.css", "utf8");
  const mainTsx = readFileSync("src/main.tsx", "utf8");
  const appTsx = readFileSync("src/App.tsx", "utf8");
  const modalHostTsx = readFileSync("src/components/ModalHost.tsx", "utf8");
  const moreMenuTsx = readFileSync("src/components/MoreMenu.tsx", "utf8");
  const spotlightTs = readFileSync("src/lib/spotlight.ts", "utf8");
  const keymapTs = readFileSync("src/lib/keymap.ts", "utf8");

  for (const channel of [
    "visual:sources",
    "visual:capture-source",
    "visual:save-capture",
    "visual:copy-clipboard",
    "visual:read-clipboard",
    "visual:delete-capture",
    "visual:pick-browser-element",
    "visual:cancel-pick",
  ]) {
    ok(mainTs.includes(`ipcMain.handle("${channel}"`), `main registers ${channel}`);
    ok(preloadTs.includes(`ipcRenderer.invoke("${channel}"`), `preload invokes ${channel}`);
  }
  ok(preloadTs.includes("visual: {") && preloadTs.includes("sources:") && preloadTs.includes("captureSource:") && preloadTs.includes("saveCapture:") && preloadTs.includes("copyClipboard:") && preloadTs.includes("readClipboard:") && preloadTs.includes("deleteCapture:") && preloadTs.includes("pickBrowserElement:") && preloadTs.includes("cancelPick:"), "preload exposes window.piDesktop.visual methods");
  ok(mainTs.includes("VisualContextService") && mainTs.includes("getVisualContextService") && mainTs.includes("clipboardItem: ClipboardItem"), "main wires VisualContextService with Electron clipboard/nativeImage/desktopCapturer/screen");
  const visualIpcStart = mainTs.indexOf("// ---- Visual Context Capture");
  const visualIpcEnd = mainTs.indexOf('ipcMain.handle("routines:list"');
  const visualIpcSection = visualIpcStart >= 0 && visualIpcEnd > visualIpcStart ? mainTs.slice(visualIpcStart, visualIpcEnd) : "";
  ok(visualIpcSection.length > 500, "main has a dedicated visual IPC section");
  ok(visualIpcSection.includes("safeVisualError") && !/payload\??\.(?:path|filePath|file)\b/.test(visualIpcSection), "main sanitizes visual errors and accepts no arbitrary renderer paths");
  ok(browserTs.includes("import {") && browserTs.includes("pickBrowserElement") && browserTs.includes("cancelElementPickerScript"), "browser.ts imports visual-context picker helpers");
  ok(browserTs.includes("async pickElement(") && browserTs.includes("async cancelPick(") && browserTs.includes("hideAfterPick()") && browserTs.includes("captureFallback") && browserTs.includes("Page.captureScreenshot"), "BrowserManager exposes pickElement/cancelPick, CDP capture fallback and hides the view after picking");
  ok(typesTs.includes("visual: {") && typesTs.includes("pickBrowserElement:") && typesTs.includes("VisualCaptu") && typesTs.includes("VisualComposerAttachment"), "renderer types declare the visual API and attachment payload");
  ok(storeTs.includes("visualCapture") && storeTs.includes("visualAttach") && storeTs.includes("attachVisualToComposer") && storeTs.includes("clearVisualAttach"), "store owns visual modal + composer attach handoff");
  ok(composerTsx.includes("visualAttach") && composerTsx.includes("visualCapture") && composerTsx.includes("composer-visual-btn"), "Composer exposes the entry button and consumes visualAttach");
  ok(/kind: "image"/.test(composerTsx) && composerTsx.includes("images.push({ type: \"image\", data: att.data, mimeType: att.mimeType })"), "Composer sends attached images through the existing image payload flow");
  ok(appTsx.includes('case "visualCapture"') && modalHostTsx.includes('case "visualCapture"') && moreMenuTsx.includes('kind: "visualCapture"'), "keymap dispatch, ModalHost and More menu open the visual capture modal");
  ok(spotlightTs.includes("open-visual-capture") && spotlightTs.includes("pick-browser-element") && keymapTs.includes('id: "visualCapture"') && keymapTs.includes("Capture visual context"), "Spotlight actions and keymap shortcut registered");
  ok(mainTsx.includes('import "./styles/visual-capture.css";'), "visual-capture.css imported");
  const idxVisualCss = mainTsx.indexOf('import "./styles/visual-capture.css";');
  const idxCoverageCss = mainTsx.indexOf('import "./styles/theme-coverage.css";');
  ok(idxVisualCss > 0 && idxVisualCss < idxCoverageCss, "visual-capture.css loads before theme-coverage.css");

  for (const tool of ["rect", "arrow", "pen", "highlight", "text", "redact"]) {
    ok(visualTsx.includes(`data-tool="${tool}"`) || visualTsx.includes(`id: "${tool}"`), `VisualCapture defines ${tool} tool`);
  }
  ok(visualTsx.includes('id: "screen"') && visualTsx.includes('id: "windows"') && visualTsx.includes('id: "browser"') && visualTsx.includes('id: "paste"'), "VisualCapture defines Screen/Windows/Browser/Paste tabs");
  ok(visualTsx.includes("fillStyle = \"#000000\"") && visualTsx.includes('ann.tool === "redact"'), "redact tool paints opaque black and flattens");
  ok(!/globalCompositeOperation\s*=\s*"destination-out"/.test(visualTsx), "redact is opaque flattening, not alpha erase");
  ok(visualTsx.includes("setAnnotations((prev) => prev.slice(0, -1))") && visualTsx.includes("setAnnotations([])"), "Undo and Clear implemented");
  ok(visualTsx.includes("api.copyClipboard") && visualTsx.includes("api.saveCapture") && visualTsx.includes("api.readClipboard") && visualTsx.includes("api.captureSource") && visualTsx.includes("api.sources()"), "VisualCapture calls all capture/copy/paste/save APIs");
  ok(visualTsx.includes("api.pickBrowserElement") && visualTsx.includes("cancelPick") && visualTsx.includes("ETIMEDOUT") && visualTsx.includes("EPASSWORD") && visualTsx.includes("visual.pickTimedOut"), "embedded-browser picker waiting/cancel/timeout/error handling present");
  ok(visualTsx.includes('dir="ltr"') && visualTsx.includes("data-phase={phase}"), "canvas is LTR-safe and modal exposes phase attribute");
  ok(visualTsx.includes("attachVisualToComposer(") && visualTsx.includes("caption.trim()"), "Attach hands the flattened PNG + caption to the composer");
  ok(visualTsx.includes("toDataURL(\"image/png\")") && visualTsx.includes("renderComposite("), "annotation export flattens via composite PNG canvas");
  ok(visualTsx.includes("browserReady === false") && visualTsx.includes("visual.browserHint"), "picker button shows disabled hint without an active browser page");
  ok(!/<\s*(select|option)\b/i.test(visualTsx) && !/<\s*(select|option)\b/i.test(visualCss), "no native select/option in visual capture UI");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(visualCss), "visual-capture.css has no native thin scrollbar overrides");
  ok(!/#[0-9a-fA-F]{3,8}\b/.test(visualCss.replace(/\/\*[\s\S]*?\*\//g, "")) && !/rgba?\(/.test(visualCss.replace(/\/\*[\s\S]*?\*\//g, "")), "visual-capture.css uses theme variables only (no hardcoded palette)");
  ok(/color-mix\(in srgb, var\(--/.test(visualCss), "visual-capture.css derives tints with color-mix over theme vars");
  ok(/border-inline-start/.test(visualCss) && /margin-inline-start/.test(visualCss), "visual-capture.css uses logical properties for RTL");
  for (const selector of [".visual-capture", ".visual-sources", ".visual-source-card", ".visual-annotation", ".visual-toolbar", ".visual-annotation-tool", ".visual-attach-actions", ".visual-picker-waiting"]) {
    ok(visualCss.includes(selector), `visual-capture.css covers ${selector}`);
  }

  // 13. i18n: all visual.* keys exist in English and all 12 locales stay in exact parity.
  const localeFiles = ["en", "zh-CN", "hi", "es", "fr", "ar", "pt-BR", "ru", "bn", "ur", "id", "de"];
  const localeTexts = Object.fromEntries(localeFiles.map((id) => [id, readFileSync(`src/locales/${id}.ts`, "utf8")]));
  const localeKeys = (text) => new Set([...text.matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]));
  const enKeys = localeKeys(localeTexts.en);
  const visualKeysInUi = new Set([...visualTsx.matchAll(/t\("(visual\.[^"]+)"/g)].map((m) => m[1]));
  for (const match of visualTsx.matchAll(/labelKey:\s*"(visual\.[^"]+)"/g)) visualKeysInUi.add(match[1]);
  for (const key of ["visual.tab.screen", "visual.tab.windows", "visual.tab.browser", "visual.tab.paste"]) visualKeysInUi.add(key);
  const missingVisualInEn = [...visualKeysInUi].filter((key) => !enKeys.has(key));
  ok(missingVisualInEn.length === 0, "English locale defines every visual.* key used by the UI (" + missingVisualInEn.slice(0, 3).join(", ") + ")");
  ok(enKeys.has("visual.pickTimedOut") && enKeys.has("visual.open") && enKeys.has("visual.tool.redact"), "English locale includes pick timeout/open/redact keys");
  ok(enKeys.size === 2745, "English locale has 2745 keys (" + enKeys.size + ")");
  for (const id of localeFiles) {
    const keys = localeKeys(localeTexts[id]);
    const missing = [...enKeys].filter((key) => !keys.has(key));
    const extra = [...keys].filter((key) => !enKeys.has(key));
    ok(missing.length === 0 && extra.length === 0, `${id} locale parity (missing=${missing.slice(0, 2)}, extra=${extra.slice(0, 2)})`);
    ok(keys.size === 2745, `${id} locale has 2745 keys`);
  }
  const i18nUi = readFileSync("evals/cases/i18n-ui.mjs", "utf8");
  ok(/\/2745\/\.test\(editorState\.stringCount/.test(i18nUi), "i18n-ui count assertion updated to 2745");
  const themeCoverage = readFileSync("evals/cases/theme-coverage.mjs", "utf8");
  ok(themeCoverage.includes("visual-capture.css") && themeCoverage.includes("visualCss"), "theme-coverage covers visual-capture.css");

  console.log(`VISUAL_CONTEXT_OK ${checks} checks`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
