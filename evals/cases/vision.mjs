/**
 * vision — Vision QA pixel diff: PNG decode/encode round-trip, pixel diff stats,
 * bbox/threshold/dimension/invalid handling, diff PNG output, and the
 * authenticated loopback bridge route /vision/diff.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";

await build({ entryPoints: ["electron/vision.ts"], bundle: true, format: "esm", outfile: "/tmp/vision-mod.mjs", platform: "node" });
await build({ entryPoints: ["electron/browser-bridge.ts"], bundle: true, format: "esm", outfile: "/tmp/browser-bridge-mod.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/vision-mod.mjs").href);
const bridgeMod = await import(pathToFileURL("/tmp/browser-bridge-mod.mjs").href);
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };

function solid(width, height, rgba) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set(rgba, i * 4);
  return { width, height, data };
}

// Encode/decode round-trip
const base = solid(4, 4, [20, 40, 80, 255]);
const png = mod.encodePng(base);
assert(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), "PNG signature");
const decoded = mod.decodePng(png);
assert(decoded.width === 4 && decoded.height === 4 && decoded.data[0] === 20 && decoded.data[1] === 40 && decoded.data[2] === 80 && decoded.data[3] === 255, "round-trip pixels");

// Identical images → 0% diff
const same = mod.comparePngBuffers(png, png, {});
assert(same.ok && same.changedPixels === 0 && same.changedPercent === 0 && same.bbox === null && same.diffPngBase64, "identical diff is zero with image");

// One changed pixel → bbox + rose highlight in diff PNG
const changed = solid(4, 4, [20, 40, 80, 255]);
changed.data.set([255, 255, 255, 255], (1 * 4 + 2) * 4);
const changedPng = mod.encodePng(changed);
const one = mod.comparePngBuffers(png, changedPng, { threshold: 24 });
assert(one.ok && one.changedPixels === 1 && one.changedPixels === one.totalPixels * (1 / 16) && one.bbox.x === 2 && one.bbox.y === 1 && one.bbox.width === 1 && one.bbox.height === 1, "single pixel bbox: " + JSON.stringify(one));
assert(one.changedPercent === 6.25 && one.meanDelta > 0, "changed percent + mean delta");
const diffDecoded = mod.decodePng(Buffer.from(one.diffPngBase64, "base64"));
const diffPixel = (1 * 4 + 2) * 4;
assert(diffDecoded.data[diffPixel] === 255 && diffDecoded.data[diffPixel + 1] === 122 && diffDecoded.data[diffPixel + 2] === 144, "diff image highlights changed pixel");
assert(diffDecoded.data[0] !== 255, "unchanged pixel is dimmed");

// High threshold ignores subtle delta; low threshold catches it
const subtle = solid(4, 4, [25, 45, 85, 255]);
const subtlePng = mod.encodePng(subtle);
const high = mod.comparePngBuffers(png, subtlePng, { threshold: 40, includeDiffImage: false });
assert(high.ok && high.changedPixels === 0 && high.diffPngBase64 === undefined, "threshold suppresses tiny delta and omits image");
const low = mod.comparePngBuffers(png, subtlePng, { threshold: 10 });
assert(low.ok && low.changedPixels === 16, "low threshold detects delta");

// Errors
const mismatch = mod.comparePngBuffers(png, mod.encodePng(solid(3, 3, [0, 0, 0, 255])), {});
assert(!mismatch.ok && mismatch.error.includes("dimensions changed"), "dimension mismatch rejected");
const invalid = mod.comparePngBuffers(Buffer.from("not a png"), png, {});
assert(!invalid.ok && invalid.error.includes("Not a PNG"), "invalid PNG rejected");
let decodeThrew = false;
try { mod.decodePng(Buffer.from("garbage")); } catch { decodeThrew = true; }
assert(decodeThrew, "decodePng throws on garbage");

// Bridge route auth + response
const dummyBrowser = new Proxy({}, { get: () => async () => ({}) });
const bridge = new bridgeMod.BrowserBridge({ browser: dummyBrowser, search: { query: async () => ({}) }, token: "vision-test-token" });
await bridge.start();
try {
  const url = `${bridge.bridgeUrl}/vision/diff`;
  const body = JSON.stringify({ beforePngBase64: png.toString("base64"), afterPngBase64: changedPng.toString("base64"), threshold: 24 });
  const unauth = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
  assert(unauth.status === 401, "bridge requires bearer token");
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer vision-test-token" }, body });
  const payload = await res.json();
  assert(res.status === 200 && payload.ok && payload.changedPixels === 1 && payload.diffPngBase64, "bridge returns diff");
  const missing = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer vision-test-token" }, body: JSON.stringify({ beforePngBase64: "" }) });
  assert(missing.status === 400, "bridge validates screenshot payload");
} finally {
  await bridge.stop?.();
}
console.log("VISION_OK");
