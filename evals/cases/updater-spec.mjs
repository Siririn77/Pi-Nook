/**
 * updater-spec — pure GitHub updater contract + service behavior with injected
 * fetch/fs/spawn/app/shell mocks (no real network, no Electron).
 */
import { createHash } from "node:crypto";
import * as fsPromises from "node:fs/promises";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "../../node_modules/esbuild/lib/main.js";

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  if (!cond) throw new Error("ASSERT: " + msg);
};
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  checks += 1;
  if (a !== b) throw new Error(`ASSERT: ${msg}\n  actual:   ${a}\n  expected: ${b}`);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "updater-spec-"));
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const modeOf = (file) => statSync(file).mode & 0o777;
const jsonResponse = (payload, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
const API_URL = "https://api.github.com/repos/Siririn77/Pi-Nook/releases/latest";
const RELEASES_PAGE = "https://github.com/Siririn77/Pi-Nook/releases";
const assetUrlFor = (name, version) =>
  `https://github.com/Siririn77/Pi-Nook/releases/download/v${version}/${name}`;

function makeRawPayload(version, names, extra = {}) {
  return {
    tag_name: `v${version}`,
    name: `Pi Nook v${version}`,
    body: "Release notes body",
    draft: false,
    prerelease: false,
    published_at: "2027-01-01T00:00:00Z",
    html_url: `https://github.com/Siririn77/Pi-Nook/releases/tag/v${version}`,
    assets: names.map((name) => ({
      name,
      size: extra.sizes?.[name] ?? 0,
      browser_download_url: assetUrlFor(name, version),
    })),
    ...extra.payload,
  };
}

function makeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init });
    if (init?.signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    const handler = routes instanceof Map ? routes.get(target) : routes[target];
    if (!handler) throw new Error("Unexpected fetch URL in eval: " + target);
    return typeof handler === "function" ? await handler(target, init) : handler;
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function makeFixture(version, specs, opts = {}) {
  const checksumUrl = assetUrlFor("SHA256SUMS.txt", version);
  const assets = specs.map((s) => ({
    name: s.name,
    size: s.size ?? (s.bytes ? s.bytes.length : 0),
    browser_download_url: s.url ?? assetUrlFor(s.name, version),
  }));
  if (opts.includeChecksumAsset !== false) {
    assets.push({ name: "SHA256SUMS.txt", size: 0, browser_download_url: checksumUrl });
  }
  const payload = {
    tag_name: `v${version}`,
    name: `Pi Nook v${version}`,
    body: opts.body ?? "Release notes body",
    draft: false,
    prerelease: false,
    published_at: "2027-01-01T00:00:00Z",
    html_url: `https://github.com/Siririn77/Pi-Nook/releases/tag/v${version}`,
    assets,
  };
  const sumsText =
    opts.sumsText ??
    specs
      .filter((s) => s.bytes)
      .map((s) => `${sha256Hex(s.bytes)}  ${s.name}`)
      .join("\n") + "\n";
  const routes = new Map();
  routes.set(API_URL, () => jsonResponse(payload));
  if (opts.includeChecksumAsset !== false) {
    routes.set(checksumUrl, opts.checksumRoute ?? (() => new Response(sumsText, { status: 200 })));
  }
  for (const s of specs) {
    const url = s.url ?? assetUrlFor(s.name, version);
    if (s.route) routes.set(url, s.route);
    else if (s.bytes) {
      routes.set(url, () => new Response(new Uint8Array(s.bytes), {
        status: 200,
        headers: { "content-length": String(s.bytes.length) },
      }));
    }
  }
  return { payload, routes, sumsText, checksumUrl, assetUrl: (name) => assetUrlFor(name, version) };
}

function makeApp() {
  return {
    relaunchCalls: 0,
    relaunchOptions: [],
    exitCalls: [],
    quitCalls: 0,
    relaunch(options) {
      this.relaunchCalls += 1;
      this.relaunchOptions.push(options);
    },
    exit(code) {
      this.exitCalls.push(code);
    },
    quit() {
      this.quitCalls += 1;
    },
  };
}

function makeShell() {
  return {
    opened: [],
    async openExternal(url) {
      this.opened.push(url);
    },
  };
}

function makeSpawnStub() {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    const entry = { cmd, args, opts, events: {}, unrefCalled: false };
    calls.push(entry);
    return {
      pid: 4321,
      unref() {
        entry.unrefCalled = true;
      },
      once(event, cb) {
        entry.events[event] = cb;
        if (event === "spawn") setImmediate(() => entry.events.spawn?.());
      },
      on(event, cb) {
        entry.events[event] = cb;
        if (event === "close") setImmediate(() => entry.events.close?.(0));
      },
    };
  };
  return { spawnImpl, calls };
}

try {
  await build({ entryPoints: ["src/lib/updater-spec.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "spec.mjs"), platform: "node" });
  await build({ entryPoints: ["electron/updater.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "updater.mjs"), platform: "node" });
  const spec = await import(pathToFileURL(path.join(tmp, "spec.mjs")).href);
  const updater = await import(pathToFileURL(path.join(tmp, "updater.mjs")).href);
  const { UpdaterService } = updater;

  // 1. Pure constants and version comparison.
  ok(spec.GITHUB_REPO === "Siririn77/Pi-Nook", "repo constant");
  ok(spec.GITHUB_API_LATEST_URL === API_URL, "latest release API URL");
  ok(spec.GITHUB_RELEASES_PAGE_URL === RELEASES_PAGE, "releases page URL");
  ok(spec.ALLOWED_UPDATE_HOSTS.includes("api.github.com") && spec.ALLOWED_UPDATE_HOSTS.includes("objects.githubusercontent.com"), "allowed hosts include API and asset CDN");
  ok(spec.compareVersions("v0.5.1", "0.5.0") === 1, "v-prefixed newer version compares greater");
  ok(spec.compareVersions("0.5.0", "v0.5.0") === 0, "v prefix stripped for equality");
  ok(spec.isNewerVersion("0.6.0", "0.5.0") === true, "isNewerVersion true for newer");
  ok(spec.isNewerVersion("0.5.0", "0.5.0") === false, "isNewerVersion false for equal");
  ok(spec.isNewerVersion("0.4.9", "0.5.0") === false, "isNewerVersion false for older");
  ok(spec.compareVersions("0.6.0-beta.1", "0.6.0") === -1, "prerelease older than stable");
  ok(spec.compareVersions("0.6.0-beta.2", "0.6.0-beta.1") === 1, "prerelease numeric ordering");
  ok(spec.compareVersions("0.6.0-alpha.1", "0.6.0-beta.1") === -1, "prerelease lexical ordering");
  ok(spec.compareVersions("0.6.0-beta", "0.6.0-beta.1") === -1, "shorter prerelease lower precedence");
  ok(spec.compareVersions("0.6.0+build.5", "0.6.0") === 0, "build metadata ignored");
  ok(spec.isNewerVersion("1.0.0", "0.9.9") === true, "major bump newer");
  ok(spec.compareVersions("latest", "0.5.0") === null, "non-semver rejected");
  ok(spec.compareVersions("1.2", "1.2.0") === null, "two-part version rejected");
  ok(spec.compareVersions("1.2.3.4", "1.2.3") === null, "four-part version rejected");
  ok(spec.compareVersions("../1.2.3", "1.2.3") === null, "path-like version rejected");
  ok(spec.isNewerVersion("1.2.3-01", "1.2.3") === false, "leading-zero prerelease rejected");
  ok(spec.normalizeVersion(" v1.2.3 ") === "1.2.3", "normalizeVersion trims and strips v");

  // 2. Release payload validation.
  const validRelease = spec.parseReleasePayload(
    makeRawPayload("0.6.0", ["Pi-Nook-0.6.0-x64.AppImage", "SHA256SUMS.txt"], {
      sizes: { "Pi-Nook-0.6.0-x64.AppImage": 1234 },
    }),
  );
  ok(validRelease && validRelease.version === "0.6.0" && validRelease.tagName === "v0.6.0", "parse valid release");
  ok(validRelease.releaseName === "Pi Nook v0.6.0" && validRelease.notes === "Release notes body", "parse release name/notes");
  ok(validRelease.htmlUrl === "https://github.com/Siririn77/Pi-Nook/releases/tag/v0.6.0", "parse release html_url");
  ok(validRelease.assets.length === 2 && validRelease.assets[0].size === 1234, "parse assets with size");
  ok(spec.parseReleasePayload(makeRawPayload("0.6.0", [], { payload: { draft: true } })) === null, "draft release rejected");
  ok(spec.parseReleasePayload(makeRawPayload("0.6.0", [], { payload: { prerelease: true } })) === null, "prerelease rejected");
  ok(spec.parseReleasePayload({ tag_name: "v0.6.0", assets: "nope" }) === null, "assets array required");
  ok(spec.parseReleasePayload({ tag_name: "v0.6.0" }) === null, "missing assets array rejected");
  ok(spec.parseReleasePayload({ tag_name: "weird", assets: [] }) === null, "invalid tag_name rejected");
  ok(spec.parseReleasePayload({ tag_name: "v0.6.0", assets: [{ name: "../evil.AppImage", browser_download_url: assetUrlFor("x", "0.6.0") }] }) === null, "traversal asset name rejected");
  ok(spec.parseReleasePayload({ tag_name: "v0.6.0", assets: [{ name: "Pi-Nook-0.6.0-x64.AppImage", browser_download_url: "https://evil.example/x.AppImage" }] }) === null, "non-allowlisted asset host rejected");
  ok(spec.parseReleasePayload({ tag_name: "v0.6.0", assets: [{ name: "Pi-Nook-0.6.0-x64.AppImage", browser_download_url: "http://github.com/x" }] }) === null, "non-HTTPS asset URL rejected");
  const safeHtml = spec.parseReleasePayload({
    tag_name: "v0.6.0",
    html_url: "javascript:alert(1)",
    assets: [],
  });
  ok(safeHtml && safeHtml.htmlUrl === RELEASES_PAGE, "unsafe html_url falls back to releases page");

  // 3. URL allowlist, filename sanitization, SHA256SUMS parsing, formatting.
  ok(spec.isAllowedDownloadUrl("https://api.github.com/repos/Siririn77/Pi-Nook/releases/latest"), "api.github.com allowed");
  ok(spec.isAllowedDownloadUrl("https://github.com/Siririn77/Pi-Nook/releases/download/v0.6.0/x"), "github.com allowed");
  ok(spec.isAllowedDownloadUrl("https://objects.githubusercontent.com/abc"), "objects.githubusercontent.com allowed");
  ok(spec.isAllowedDownloadUrl("https://release-assets.githubusercontent.com/abc"), "release-assets.githubusercontent.com allowed");
  ok(!spec.isAllowedDownloadUrl("http://github.com/x"), "http rejected");
  ok(!spec.isAllowedDownloadUrl("https://evil.example/x"), "unknown host rejected");
  ok(!spec.isAllowedDownloadUrl("https://github.com.evil.example/x"), "suffix host rejected");
  ok(!spec.isAllowedDownloadUrl("https://user:pass@github.com/x"), "URL credentials rejected");
  ok(!spec.isAllowedDownloadUrl("https://github.com:8443/x"), "non-default port rejected");
  ok(spec.sanitizeAssetFilename("Pi-Nook-0.6.0-x64.AppImage") === "Pi-Nook-0.6.0-x64.AppImage", "normal filename accepted");
  ok(spec.sanitizeAssetFilename("../evil.AppImage") === null, "parent traversal rejected");
  ok(spec.sanitizeAssetFilename("a/b.AppImage") === null, "slash rejected");
  ok(spec.sanitizeAssetFilename("a\\b.AppImage") === null, "backslash rejected");
  ok(spec.sanitizeAssetFilename("..") === null && spec.sanitizeAssetFilename(".hidden") === null, "dot names rejected");
  ok(spec.sanitizeAssetFilename("name\nrm -rf") === null, "control chars rejected");
  const hashA = "a".repeat(64);
  const hashB = "B".repeat(64);
  const sums = spec.parseSha256Sums(
    `${hashA}  Pi-Nook-0.6.0-x64.AppImage\n${hashB} *Pi-Nook-0.6.0-x64.exe\nnot-a-line\n${hashA}  ../escape\n# comment\n`,
  );
  eq(sums, {
    "Pi-Nook-0.6.0-x64.AppImage": hashA,
    "Pi-Nook-0.6.0-x64.exe": "b".repeat(64),
  }, "SHA256SUMS parsed with binary marker, lowercased hash, unsafe lines skipped");
  ok(spec.formatBytes(0) === "0 B" && spec.formatBytes(1536) === "1.50 KB" && spec.formatBytes(12 * 1024 * 1024) === "12.0 MB", "formatBytes");
  ok(spec.progressPercent(50, 200) === 25 && spec.progressPercent(0, 0) === 0 && spec.progressPercent(500, 100) === 100, "progressPercent clamps");
  const initial = spec.createInitialUpdateState({ currentVersion: "0.5.0", platform: "linux", arch: "x64" });
  ok(initial.status === "idle" && initial.currentVersion === "0.5.0" && initial.progress === 0 && initial.releasePageUrl === RELEASES_PAGE, "initial update state defaults");

  // 4. Asset selection matrix.
  const matrix = spec.parseReleasePayload(
    makeRawPayload("0.6.0", [
      "Pi-Nook-0.5.0-x64.AppImage",
      "Pi-Nook-0.6.0-x64.AppImage",
      "Pi-Nook-0.6.0-amd64.deb",
      "Pi-Nook-0.6.0-x86_64.rpm",
      "Pi-Nook-0.6.0-x64.exe",
      "Pi-Nook-0.6.0-arm64.exe",
      "Pi-Nook-0.6.0-x64.zip",
      "Pi-Nook-0.6.0-arm64.zip",
      "Pi-Nook-0.6.0-mac-x64.zip",
      "Pi-Nook-0.6.0-mac-arm64.zip",
      "Pi-Nook-0.6.0-x64.dmg",
      "Pi-Nook-0.6.0-arm64.dmg",
      "SHA256SUMS.txt",
    ]),
  );
  {
    const sel = spec.selectReleaseAsset(matrix, { platform: "linux", arch: "x64", appImagePath: "/opt/Pi-Nook.AppImage" });
    ok(sel.asset?.name === "Pi-Nook-0.6.0-x64.AppImage" && sel.installKind === "appimage" && sel.canAutoInstall && !sel.manualRequired, "linux AppImage preferred when running AppImage");
    const selAlias = spec.selectReleaseAsset(matrix, { platform: "linux", arch: "x86_64", appImagePath: "/opt/Pi-Nook.AppImage" });
    ok(selAlias.asset?.name === "Pi-Nook-0.6.0-x64.AppImage", "linux x86_64 arch alias matches x64 AppImage");
    const selDeb = spec.selectReleaseAsset(matrix, { platform: "linux", arch: "x86_64" });
    ok(selDeb.asset?.name === "Pi-Nook-0.6.0-amd64.deb" && selDeb.installKind === "deb" && !selDeb.canAutoInstall && selDeb.manualRequired, "linux non-AppImage falls back to deb/manual");
    const selRpm = spec.selectReleaseAsset(matrix, { platform: "linux", arch: "amd64", installKind: "rpm" });
    ok(selRpm.asset?.name === "Pi-Nook-0.6.0-x86_64.rpm" && selRpm.installKind === "rpm" && selRpm.manualRequired, "linux rpm hint selects rpm manual");
    const selLinuxArm = spec.selectReleaseAsset(matrix, { platform: "linux", arch: "arm64", appImagePath: "/opt/Pi-Nook.AppImage" });
    ok(selLinuxArm.asset === null && selLinuxArm.manualRequired && !selLinuxArm.canAutoInstall, "linux arm64 without assets falls back to manual");
    const selWin = spec.selectReleaseAsset(matrix, { platform: "win32", arch: "x64" });
    ok(selWin.asset?.name === "Pi-Nook-0.6.0-x64.exe" && selWin.installKind === "nsis" && selWin.canAutoInstall, "windows x64 prefers NSIS exe");
    const selWinArm = spec.selectReleaseAsset(matrix, { platform: "win32", arch: "arm64" });
    ok(selWinArm.asset?.name === "Pi-Nook-0.6.0-arm64.exe" && selWinArm.installKind === "nsis" && selWinArm.canAutoInstall, "windows arm64 prefers arm64 NSIS exe");
    const selMacX64 = spec.selectReleaseAsset(matrix, { platform: "darwin", arch: "x64" });
    ok(selMacX64.asset?.name === "Pi-Nook-0.6.0-mac-x64.zip" && selMacX64.installKind === "mac-zip" && selMacX64.canAutoInstall, "macOS x64 prefers mac zip");
    const selMacArm = spec.selectReleaseAsset(matrix, { platform: "darwin", arch: "arm64" });
    ok(selMacArm.asset?.name === "Pi-Nook-0.6.0-mac-arm64.zip" && selMacArm.installKind === "mac-zip" && selMacArm.canAutoInstall, "macOS arm64 prefers arm64 mac zip");
    ok(!selMacArm.asset.name.includes("arm64.zip") || selMacArm.asset.name.includes("-mac-"), "macOS selection never picks the Windows zip");
  }
  {
    const winZipRelease = spec.parseReleasePayload(makeRawPayload("0.6.0", ["Pi-Nook-0.6.0-x64.zip"]));
    const sel = spec.selectReleaseAsset(winZipRelease, { platform: "win32", arch: "x64" });
    ok(sel.asset?.name === "Pi-Nook-0.6.0-x64.zip" && sel.installKind === "win-zip" && !sel.canAutoInstall && sel.manualRequired, "windows zip fallback is manual");
    const macDmgRelease = spec.parseReleasePayload(makeRawPayload("0.6.0", ["Pi-Nook-0.6.0-x64.dmg"]));
    const dmg = spec.selectReleaseAsset(macDmgRelease, { platform: "darwin", arch: "x64" });
    ok(dmg.asset?.name === "Pi-Nook-0.6.0-x64.dmg" && dmg.installKind === "dmg" && dmg.manualRequired && !dmg.canAutoInstall, "macOS dmg fallback is manual");
    const universalRelease = spec.parseReleasePayload(makeRawPayload("0.6.0", ["Pi-Nook-0.6.0-mac-universal.zip"]));
    const universal = spec.selectReleaseAsset(universalRelease, { platform: "darwin", arch: "arm64" });
    ok(universal.asset?.name === "Pi-Nook-0.6.0-mac-universal.zip" && universal.canAutoInstall, "macOS universal zip matches arch");
    const missing = spec.selectReleaseAsset(spec.parseReleasePayload(makeRawPayload("0.6.0", ["Pi-Nook-0.6.0-x64.AppImage"])), { platform: "win32", arch: "x64" });
    ok(missing.asset === null && missing.manualRequired, "missing platform asset returns manual with no asset");
  }
  {
    // Real v1.0.0 published asset names/format must stay compatible.
    const v100Names = [
      "Pi-Nook-1.0.0-amd64.deb",
      "Pi-Nook-1.0.0-arm64.dmg",
      "Pi-Nook-1.0.0-mac-arm64.zip",
      "Pi-Nook-1.0.0-mac-x64.zip",
      "Pi-Nook-1.0.0-x64.dmg",
      "Pi-Nook-1.0.0-x64.exe",
      "Pi-Nook-1.0.0-x64.zip",
      "Pi-Nook-1.0.0-x86_64.AppImage",
      "SHA256SUMS.txt",
    ];
    const v100 = spec.parseReleasePayload(makeRawPayload("1.0.0", v100Names));
    ok(v100 && v100.version === "1.0.0", "real v1.0.0 release payload parses");
    const v100App = spec.selectReleaseAsset(v100, { platform: "linux", arch: "x64", appImagePath: "/opt/Pi-Nook.AppImage" });
    ok(v100App.asset?.name === "Pi-Nook-1.0.0-x86_64.AppImage" && v100App.canAutoInstall, "real v1.0.0 x86_64 AppImage matches x64");
    const v100Deb = spec.selectReleaseAsset(v100, { platform: "linux", arch: "x64" });
    ok(v100Deb.asset?.name === "Pi-Nook-1.0.0-amd64.deb" && v100Deb.manualRequired, "real v1.0.0 amd64 deb matches x64 manual fallback");
    const v100Win = spec.selectReleaseAsset(v100, { platform: "win32", arch: "x64" });
    ok(v100Win.asset?.name === "Pi-Nook-1.0.0-x64.exe" && v100Win.canAutoInstall, "real v1.0.0 Windows exe matches NSIS");
    const v100MacArm = spec.selectReleaseAsset(v100, { platform: "darwin", arch: "arm64" });
    const v100MacX64 = spec.selectReleaseAsset(v100, { platform: "darwin", arch: "x64" });
    ok(v100MacArm.asset?.name === "Pi-Nook-1.0.0-mac-arm64.zip" && v100MacX64.asset?.name === "Pi-Nook-1.0.0-mac-x64.zip", "real v1.0.0 macOS zips select by arch");
    const realSums = [
      "bb2b753184fd978d1ac104141ece8a3e5ae7d43c5ea20527a66942dc05277af3  Pi-Nook-1.0.0-amd64.deb",
      "8b71ed7bef8a9d6828c509139ca153731abeeccd604ef1d806fa23de1515358a  Pi-Nook-1.0.0-arm64.dmg",
      "335dd4417ee27341deb61314bce3b01b2d4891aab1d596615636c4542ce48c22  Pi-Nook-1.0.0-mac-arm64.zip",
      "a3019d98db5dd08200dd167f4823327441f8e8c7146ce35ddec8c62cb46e1296  Pi-Nook-1.0.0-mac-x64.zip",
      "32a340d0dc6be6447151b4440d4da34aa63eab823b7a22e91a74d3a609717d4a  Pi-Nook-1.0.0-x64.dmg",
      "034b697f9e8f4a3561c08621d1c793c997edb8b0d87429e10431b05ece6bb7e9  Pi-Nook-1.0.0-x64.exe",
      "b55fdb6002951618414da4ac1210544e19a3eb05b18c03c9b1d55cb07501be23  Pi-Nook-1.0.0-x64.zip",
      "cdd23017ca9b11aa0dd11f735a991a023393fa0babbdff076dcf92e16b5c15e1  Pi-Nook-1.0.0-x86_64.AppImage",
    ].join("\n") + "\n";
    const sums = spec.parseSha256Sums(realSums);
    eq(Object.keys(sums).length, 8, "real v1.0.0 SHA256SUMS.txt parses all 8 artifacts");
    eq(sums["Pi-Nook-1.0.0-x86_64.AppImage"], "cdd23017ca9b11aa0dd11f735a991a023393fa0babbdff076dcf92e16b5c15e1", "real v1.0.0 AppImage checksum parsed");
    eq(sums["Pi-Nook-1.0.0-amd64.deb"], "bb2b753184fd978d1ac104141ece8a3e5ae7d43c5ea20527a66942dc05277af3", "real v1.0.0 deb checksum parsed");
  }

  // 5. Service: 404 draft release -> structured ENO_RELEASE (not up-to-date).
  {
    const app = makeApp();
    const shell = makeShell();
    const fetchImpl = makeFetch(new Map([[API_URL, () => new Response("{}", { status: 404 })]]));
    const svc = new UpdaterService({
      fetchImpl,
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      configDir: path.join(tmp, "s404"),
      app,
      shell,
    });
    const state = await svc.check();
    eq(state.status, "error", "404 maps to error state");
    eq(state.errorCode, "ENO_RELEASE", "404 maps to ENO_RELEASE");
    ok(/No published release yet/.test(state.errorMessage || ""), "404 message mentions no published release yet");
    ok(state.checkedAt && state.manualRequired && !state.canAutoInstall, "404 state exposes checkedAt/manual fallback");
    ok(fetchImpl.calls.length === 1 && fetchImpl.calls[0].init.redirect === "manual", "check uses manual redirect fetch");
    const opened = await svc.openReleasePage();
    ok(opened && shell.opened[0] === RELEASES_PAGE, "openReleasePage falls back to releases page");
  }

  // 6. Service: rate limit + invalid release + up-to-date + disallowed redirect.
  {
    const fetchImpl = makeFetch(new Map([[API_URL, () => new Response("API rate limit exceeded", { status: 403, headers: { "x-ratelimit-remaining": "0" } })]]));
    const svc = new UpdaterService({ fetchImpl, platform: "linux", arch: "x64", currentVersion: "0.5.0", isPackaged: true, configDir: path.join(tmp, "s-rate") });
    const state = await svc.check();
    eq(state.errorCode, "E_RATE_LIMIT", "rate limit mapped to E_RATE_LIMIT");
  }
  {
    const fetchImpl = makeFetch(new Map([[API_URL, () => jsonResponse(makeRawPayload("0.6.0", ["Pi-Nook-0.6.0-x64.AppImage"], { payload: { draft: true } }))]]));
    const svc = new UpdaterService({ fetchImpl, platform: "linux", arch: "x64", currentVersion: "0.5.0", isPackaged: true, configDir: path.join(tmp, "s-draft") });
    const state = await svc.check();
    eq(state.errorCode, "E_INVALID_RELEASE", "unexpected draft payload rejected");
  }
  {
    const fetchImpl = makeFetch(new Map([[API_URL, () => jsonResponse(makeRawPayload("0.5.0", ["Pi-Nook-0.5.0-x64.AppImage"]))]]));
    const svc = new UpdaterService({ fetchImpl, platform: "linux", arch: "x64", currentVersion: "0.5.0", isPackaged: true, configDir: path.join(tmp, "s-uptodate") });
    const state = await svc.check();
    eq(state.status, "up_to_date", "same version is up_to_date");
    eq(state.latestVersion, "0.5.0", "up_to_date exposes latest version");
    ok(!state.canAutoInstall && !state.manualRequired, "up_to_date has no install/manual flags");
  }
  {
    const fetchImpl = makeFetch(new Map([[API_URL, () => new Response(null, { status: 302, headers: { location: "https://evil.example/release" } })]]));
    const svc = new UpdaterService({ fetchImpl, platform: "linux", arch: "x64", currentVersion: "0.5.0", isPackaged: true, configDir: path.join(tmp, "s-redirect") });
    const state = await svc.check();
    eq(state.errorCode, "E_INVALID_URL", "redirect to non-allowlisted host rejected");
  }

  // 6b. Service: ETag/If-None-Match conditional check reuses cached release metadata on 304.
  {
    const dir = path.join(tmp, "etag-cache");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("etag-appimage");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    let apiRequests = 0;
    const routes = new Map(fixture.routes);
    routes.set(API_URL, (_url, init) => {
      apiRequests += 1;
      if (apiRequests === 1) {
        return new Response(JSON.stringify(fixture.payload), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"release-etag-1"' },
        });
      }
      ok(init?.headers?.["If-None-Match"] === '"release-etag-1"', "conditional check sends stored ETag");
      return new Response(null, { status: 304, headers: { etag: '"release-etag-1"' } });
    });
    const fetchImpl = makeFetch(routes);
    const svc = new UpdaterService({
      fetchImpl,
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app: makeApp(),
      shell: makeShell(),
      pid: 5592,
    });
    const first = await svc.check();
    eq(first.status, "available", "first ETag check available");
    const second = await svc.check();
    eq(apiRequests, 2, "second check used one conditional request");
    eq(fetchImpl.calls[1].init.headers["If-None-Match"], '"release-etag-1"', "second check sends If-None-Match");
    eq(second.status, "available", "304 reuses cached release state");
    eq(second.latestVersion, "0.6.0", "304 keeps cached latestVersion");
    eq(second.releaseName, first.releaseName, "304 keeps cached releaseName");
    eq(second.notes, first.notes, "304 keeps cached release notes");
    eq(second.htmlUrl, first.htmlUrl, "304 keeps cached htmlUrl");
    eq(second.assetName, first.assetName, "304 keeps cached asset selection");
    ok(!second.errorCode, "304 is not an error");
    const bareFetch = makeFetch(new Map([[API_URL, () => new Response(null, { status: 304 })]]));
    const bareSvc = new UpdaterService({
      fetchImpl: bareFetch,
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      configDir: path.join(dir, "bare-config"),
      app: makeApp(),
      pid: 5592,
    });
    const bare = await bareSvc.check();
    eq(bare.errorCode, "E_INVALID_RELEASE", "304 without cached metadata fails closed");
    eq(bareFetch.calls.length, 1, "bare 304 used one request");
  }

  // 6c. Service: 403 rate-limit cooldown uses x-ratelimit-reset, preserves metadata and skips repeat fetches.
  {
    const dir = path.join(tmp, "rate-cooldown");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("rate-appimage");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    let clock = 1_800_000_000_000;
    let apiRequests = 0;
    let rateLimited = false;
    const routes = new Map(fixture.routes);
    routes.set(API_URL, () => {
      apiRequests += 1;
      if (rateLimited) {
        return new Response("API rate limit exceeded", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor(clock / 1000) + 120),
          },
        });
      }
      return jsonResponse(fixture.payload);
    });
    const fetchImpl = makeFetch(routes);
    const svc = new UpdaterService({
      fetchImpl,
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app: makeApp(),
      shell: makeShell(),
      now: () => clock,
      pid: 5593,
    });
    const first = await svc.check();
    eq(first.status, "available", "initial check succeeds before 403");
    rateLimited = true;
    const limited = await svc.check();
    eq(limited.errorCode, "E_RATE_LIMIT", "403 rate limit maps to E_RATE_LIMIT");
    eq(apiRequests, 2, "403 consumed one request");
    eq(limited.latestVersion, "0.6.0", "rate-limit error preserves last known latestVersion");
    eq(limited.assetName, "Pi-Nook-0.6.0-x64.AppImage", "rate-limit error preserves selected asset");
    ok(limited.canAutoInstall && !limited.manualRequired, "rate-limit error preserves capability state");
    const immediate = await svc.check();
    eq(immediate.errorCode, "E_RATE_LIMIT", "repeat check inside cooldown stays rate-limited");
    eq(apiRequests, 2, "cooldown prevents an immediate repeat GitHub request");
    eq(fetchImpl.calls.length, 2, "no extra fetch while rate-limit cooldown is active");
    clock += 121_000;
    rateLimited = false;
    const recovered = await svc.check();
    eq(recovered.status, "available", "check resumes after rate-limit reset time");
    eq(apiRequests, 3, "request made after cooldown expiry");
  }

  // 6d. Service: transient network errors preserve metadata; 404 still clears to ENO_RELEASE.
  {
    const dir = path.join(tmp, "transient-metadata");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("transient-appimage");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }], { body: "Preserved notes" });
    let mode = "ok";
    const routes = new Map(fixture.routes);
    routes.set(API_URL, () => {
      if (mode === "network") throw new TypeError("fetch failed");
      if (mode === "404") return new Response("{}", { status: 404 });
      return jsonResponse(fixture.payload);
    });
    const svc = new UpdaterService({
      fetchImpl: makeFetch(routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app: makeApp(),
      shell: makeShell(),
      pid: 5594,
    });
    const okState = await svc.check();
    eq(okState.status, "available", "initial release metadata check succeeds");
    mode = "network";
    const failed = await svc.check();
    eq(failed.status, "error", "network error maps to error state");
    eq(failed.errorCode, "E_NETWORK", "network error code");
    ok(/Could not reach GitHub|fetch failed/.test(failed.errorMessage || ""), "network error message kept");
    eq(failed.latestVersion, "0.6.0", "transient error preserves latestVersion");
    eq(failed.releaseName, okState.releaseName, "transient error preserves releaseName");
    eq(failed.notes, "Preserved notes", "transient error preserves release notes");
    eq(failed.publishedAt, okState.publishedAt, "transient error preserves publishedAt");
    eq(failed.htmlUrl, okState.htmlUrl, "transient error preserves htmlUrl");
    eq(failed.assetName, "Pi-Nook-0.6.0-x64.AppImage", "transient error preserves selected asset");
    ok(failed.canAutoInstall && !failed.manualRequired, "transient error preserves capability flags");
    const ready = await svc.download();
    eq(ready.status, "ready", "download still works from preserved pending release after transient error");
    mode = "404";
    const gone = await svc.check();
    eq(gone.status, "error", "404 after release clears state to error");
    eq(gone.errorCode, "ENO_RELEASE", "404 stays ENO_RELEASE");
    eq(gone.latestVersion, null, "404 clears last known latestVersion");
    eq(gone.assetName, null, "404 clears selected asset");
    ok(!gone.canAutoInstall && gone.manualRequired, "404 resets capability/manual state");
  }

  // 7. Service: Linux AppImage happy path (redirects, SHA-256, atomic swap, relaunch).
  {
    const dir = path.join(tmp, "linux-ok");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const configDir = path.join(dir, "config");
    const bytes = Buffer.from("new-appimage-binary-".repeat(200));
    const fixture = makeFixture("0.6.0", [
      { name: "Pi-Nook-0.6.0-x64.AppImage", bytes },
      { name: "Pi-Nook-0.6.0-x64.deb", bytes: Buffer.from("deb") },
    ]);
    const redirectUrl = "https://objects.githubusercontent.com/github-production-release-asset/123";
    fixture.routes.delete(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"));
    fixture.routes.set(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"), () =>
      new Response(null, { status: 302, headers: { location: redirectUrl } }),
    );
    fixture.routes.set(redirectUrl, () =>
      new Response(new Uint8Array(bytes), { status: 200, headers: { "content-length": String(bytes.length) } }),
    );
    const app = makeApp();
    const shell = makeShell();
    const fetchImpl = makeFetch(fixture.routes);
    const statuses = [];
    const relaunchEnv = { APPIMAGE: appImagePath, PI_NOOK_EXTRA_ENV: "preserved" };
    const svc = new UpdaterService({
      fetchImpl,
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: relaunchEnv,
      argv: ["--open", "/tmp/note.md"],
      configDir,
      app,
      shell,
      pid: 5555,
      onState: (state) => statuses.push(state.status),
    });
    const available = await svc.check();
    eq(available.status, "available", "linux available state");
    eq(available.latestVersion, "0.6.0", "latest version set");
    eq(available.releaseName, "Pi Nook v0.6.0", "release name set");
    eq(available.notes, "Release notes body", "release notes set");
    eq(available.htmlUrl, "https://github.com/Siririn77/Pi-Nook/releases/tag/v0.6.0", "release htmlUrl set");
    eq(available.assetName, "Pi-Nook-0.6.0-x64.AppImage", "AppImage asset selected");
    eq(available.assetSize, bytes.length, "asset size from payload");
    ok(available.canAutoInstall && !available.manualRequired && available.installKind === "appimage", "AppImage is auto-installable");
    ok(available.releasePageUrl === available.htmlUrl, "releasePageUrl uses release page");
    const ready = await svc.download();
    eq(ready.status, "ready", "download reaches ready");
    eq(ready.progress, 100, "download progress 100");
    eq(ready.downloadedBytes, bytes.length, "downloaded bytes recorded");
    eq(ready.assetSize, bytes.length, "asset size retained");
    ok(ready.canAutoInstall && !ready.manualRequired && !ready.errorCode, "ready keeps auto-install capability");
    const updatesDir = path.join(configDir, "updates");
    const stagedPath = path.join(updatesDir, "Pi-Nook-0.6.0-x64.AppImage");
    ok(existsSync(stagedPath), "verified asset staged under <configDir>/updates");
    ok(modeOf(updatesDir) === 0o700 && modeOf(stagedPath) === 0o600, "updates dir 0700 and staged file 0600");
    ok(!readdirSync(updatesDir).some((name) => name.endsWith(".part")), "no .part temp files after verification");
    ok(fetchImpl.calls.some((c) => c.url === redirectUrl), "allowlisted asset redirect followed");
    ok(statuses.includes("checking") && statuses.includes("available") && statuses.includes("downloading") && statuses.includes("verifying") && statuses.includes("ready"), "state machine emits check/download/verify/ready transitions");
    const installed = await svc.install();
    eq(installed.status, "installing", "install enters installing state");
    eq(readFileSync(appImagePath).toString(), bytes.toString(), "AppImage replaced with verified download");
    ok(modeOf(appImagePath) === 0o755, "AppImage chmod 0755");
    ok(!existsSync(`${appImagePath}.backup-5555`) && !existsSync(`${appImagePath}.update-5555`), "backup and temp sibling cleaned");
    eq(app.relaunchCalls, 1, "app.relaunch called");
    ok(app.relaunchOptions[0]?.execPath === appImagePath, "AppImage relaunch targets the APPIMAGE path, not process.execPath");
    eq(app.relaunchOptions[0]?.args, ["--open", "/tmp/note.md"], "AppImage relaunch preserves user argv");
    ok(relaunchEnv.APPIMAGE === appImagePath && relaunchEnv.PI_NOOK_EXTRA_ENV === "preserved", "AppImage relaunch keeps the process environment intact");
    eq(app.quitCalls, 1, "Linux install prefers graceful app.quit()");
    eq(app.exitCalls.length, 0, "Linux install does not call app.exit(0)");
    await svc.cleanupStaging();
    ok(existsSync(stagedPath), "cleanupStaging skips while installing");
    await svc.cleanupStaging({ force: true });
    ok(!existsSync(stagedPath), "forced cleanup removes staged asset");
    ok((await svc.openReleasePage()) && shell.opened[0] === available.htmlUrl, "openReleasePage opens release htmlUrl");
  }

  // 7b. Service: Linux AppImage capability requires a writable parent directory.
  {
    const dir = path.join(tmp, "linux-parent-readonly");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("new-appimage-parent-check");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    const fs = {
      ...fsPromises,
      async access(target, mode) {
        if (target === path.dirname(appImagePath)) {
          const error = new Error("EACCES: permission denied");
          error.code = "EACCES";
          throw error;
        }
        return fsPromises.access(target, mode);
      },
    };
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app: makeApp(),
      shell: makeShell(),
      fs,
      pid: 5590,
    });
    const state = await svc.check();
    eq(state.status, "available", "parent-dir readonly still sees available release");
    eq(state.assetName, "Pi-Nook-0.6.0-x64.AppImage", "AppImage still selected for manual download");
    ok(!state.canAutoInstall && state.manualRequired && state.installKind === "appimage", "unwritable AppImage parent dir disables auto-install");
  }

  // 8. Service: checksum mismatch fails closed (asset never downloaded, install impossible).
  {
    const dir = path.join(tmp, "linux-mismatch");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("tampered-binary");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }], {
      sumsText: `${"0".repeat(64)}  Pi-Nook-0.6.0-x64.AppImage\n`,
    });
    let checksumRequested = false;
    const checksumRoute = fixture.routes.get(fixture.checksumUrl);
    fixture.routes.set(fixture.checksumUrl, (...args) => {
      checksumRequested = true;
      return checksumRoute(...args);
    });
    const app = makeApp();
    const shell = makeShell();
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app,
      shell,
      pid: 5556,
    });
    await svc.check();
    const failed = await svc.download();
    eq(failed.status, "error", "checksum mismatch error state");
    eq(failed.errorCode, "E_CHECKSUM_MISMATCH", "checksum mismatch code");
    ok(/checksum mismatch/i.test(failed.errorMessage || ""), "checksum mismatch message");
    eq(failed.downloadedBytes, 0, "mismatch resets downloaded bytes");
    ok(failed.canAutoInstall && !failed.manualRequired && failed.installKind === "appimage", "download failure keeps auto-install capability for retry");
    ok(checksumRequested, "SHA256SUMS.txt is fetched before streaming the asset");
    const updatesDir = path.join(dir, "config", "updates");
    const leftovers = existsSync(updatesDir) ? readdirSync(updatesDir) : [];
    ok(!leftovers.some((name) => name === "Pi-Nook-0.6.0-x64.AppImage" || name.endsWith(".part")), "no staged/verified file after mismatch");
    const installAttempt = await svc.install();
    eq(installAttempt.status, "error", "install unavailable after checksum failure");
    eq(app.relaunchCalls, 0, "no relaunch after checksum failure");
    eq(app.exitCalls.length, 0, "no exit after checksum failure");
    eq(readFileSync(appImagePath).toString(), "old", "AppImage untouched after checksum failure");
  }

  // 8b. Service: staged artifact is re-hashed before install; tampering fails closed.
  {
    const dir = path.join(tmp, "linux-rehash");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const configDir = path.join(dir, "config");
    const bytes = Buffer.from("verified-appimage-binary-".repeat(50));
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    const app = makeApp();
    const shell = makeShell();
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir,
      app,
      shell,
      pid: 5571,
    });
    await svc.check();
    const ready = await svc.download();
    eq(ready.status, "ready", "rehash fixture reaches ready");
    const stagedPath = path.join(configDir, "updates", "Pi-Nook-0.6.0-x64.AppImage");
    ok(existsSync(stagedPath), "staged artifact exists before tamper");
    writeFileSync(stagedPath, Buffer.from("tampered-staged-bytes"));
    const tampered = await svc.install();
    eq(tampered.status, "error", "tampered staged artifact install error");
    eq(tampered.errorCode, "E_CHECKSUM_MISMATCH", "tampered staged artifact code");
    ok(/pre-install/i.test(tampered.errorMessage || ""), "tamper message mentions pre-install verification");
    ok(tampered.canAutoInstall && !tampered.manualRequired && tampered.installKind === "appimage", "pre-install mismatch keeps capability for retry download");
    ok(!existsSync(stagedPath), "tampered staged artifact deleted");
    const leftovers = existsSync(path.join(configDir, "updates")) ? readdirSync(path.join(configDir, "updates")) : [];
    ok(leftovers.length === 0, "no staging leftovers after tampered install: " + JSON.stringify(leftovers));
    eq(readFileSync(appImagePath).toString(), "old-appimage", "tampered install leaves target AppImage untouched");
    ok(!existsSync(`${appImagePath}.update-5571`) && !existsSync(`${appImagePath}.backup-5571`), "tampered install creates no sibling files");
    eq(app.relaunchCalls + app.exitCalls.length + app.quitCalls, 0, "tampered install never relaunches/quits/exits");
    // Missing staged artifact after ready also fails closed.
    const retryReady = await svc.download();
    eq(retryReady.status, "ready", "retry download reaches ready");
    ok(existsSync(stagedPath), "retry download stages fresh artifact");
    rmSync(stagedPath, { force: true });
    const missing = await svc.install();
    eq(missing.status, "error", "missing staged artifact install error");
    eq(missing.errorCode, "E_CHECKSUM_MISMATCH", "missing staged artifact code");
    eq(readFileSync(appImagePath).toString(), "old-appimage", "missing staged artifact leaves AppImage untouched");
    eq(app.relaunchCalls + app.exitCalls.length + app.quitCalls, 0, "missing staged artifact never relaunches/quits/exits");
  }
  {
    const dir = path.join(tmp, "win-rehash");
    mkdirSync(dir, { recursive: true });
    const configDir = path.join(dir, "config");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.exe", bytes: Buffer.from("nsis-installer-bytes") }]);
    const app = makeApp();
    const shell = makeShell();
    const spawn = makeSpawnStub();
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "win32",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: {},
      configDir,
      app,
      shell,
      spawnImpl: spawn.spawnImpl,
      pid: 5572,
    });
    await svc.check();
    const ready = await svc.download();
    eq(ready.status, "ready", "windows rehash fixture reaches ready");
    const stagedPath = path.join(configDir, "updates", "Pi-Nook-0.6.0-x64.exe");
    writeFileSync(stagedPath, Buffer.from("tampered-installer"));
    const result = await svc.install();
    eq(result.status, "error", "tampered Windows installer error");
    eq(result.errorCode, "E_CHECKSUM_MISMATCH", "tampered Windows installer code");
    eq(spawn.calls.length, 0, "tampered Windows installer never spawned");
    eq(app.quitCalls, 0, "tampered Windows install never quits");
    ok(!existsSync(stagedPath), "tampered Windows installer deleted");
  }

  // 9. Service: missing SHA256SUMS.txt fails closed.
  {
    const dir = path.join(tmp, "linux-nosums");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("binary-without-checksum");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }], { includeChecksumAsset: false });
    let assetRequested = false;
    const originalRoute = fixture.routes.get(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"));
    fixture.routes.set(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"), (...args) => {
      assetRequested = true;
      return originalRoute(...args);
    });
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app: makeApp(),
      pid: 5557,
    });
    await svc.check();
    const failed = await svc.download();
    eq(failed.status, "error", "missing checksum error state");
    eq(failed.errorCode, "E_CHECKSUM_MISSING", "missing checksum code");
    ok(!assetRequested, "asset not downloaded when checksum asset is missing");
  }

  // 10. Service: cancel in-flight download returns to available and cleans temp.
  {
    const dir = path.join(tmp, "linux-cancel");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("cancel-me");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    let firstChunkSent = false;
    fixture.routes.set(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"), (_url, init) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes.subarray(0, 4)));
          firstChunkSent = true;
          const abort = () => {
            try {
              controller.error(Object.assign(new Error("Aborted"), { name: "AbortError" }));
            } catch {
              // ignore
            }
          };
          if (init?.signal?.aborted) abort();
          else init?.signal?.addEventListener("abort", abort, { once: true });
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": String(bytes.length) } });
    });
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app: makeApp(),
      pid: 5558,
    });
    await svc.check();
    const pending = svc.download();
    const start = Date.now();
    while (!firstChunkSent && Date.now() - start < 2000) await new Promise((r) => setTimeout(r, 5));
    ok(firstChunkSent, "download stream started before cancel");
    const cancelled = svc.cancel();
    eq(cancelled.status, "available", "cancel returns available state");
    const final = await pending;
    eq(final.status, "available", "in-flight download settles back to available");
    eq(final.errorCode, null, "cancel is not an error");
    eq(final.progress, 0, "cancel resets progress");
    const updatesDir = path.join(dir, "config", "updates");
    const leftovers = existsSync(updatesDir) ? readdirSync(updatesDir) : [];
    ok(leftovers.length === 0, "cancel removes staging temp files: " + JSON.stringify(leftovers));
    eq(readFileSync(appImagePath).toString(), "old", "cancel never replaces AppImage");
  }

  // 10b. Service: stalled download body times out with E_TIMEOUT and cleans .part.
  {
    const dir = path.join(tmp, "linux-stall");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const bytes = Buffer.from("stalled-body");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    fixture.routes.delete(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"));
    fixture.routes.set(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"), () =>
      new Response(new ReadableStream({ start() {} }), { status: 200 }),
    );
    const app = makeApp();
    const shell = makeShell();
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app,
      shell,
      pid: 5573,
      bodyIdleTimeoutMs: 60,
      bodyTotalTimeoutMs: 5000,
    });
    await svc.check();
    const keepAlive = setInterval(() => {}, 1000);
    try {
      const started = Date.now();
      const result = await svc.download();
      ok(Date.now() - started < 3000, "stalled body timeout returns promptly");
      eq(result.status, "error", "stalled body timeout error state");
      eq(result.errorCode, "E_TIMEOUT", "stalled body maps to E_TIMEOUT");
      ok(spec.isRetryableDownloadError(result.errorCode), "stalled body timeout is retryable");
      const updatesDir = path.join(dir, "config", "updates");
      const leftovers = existsSync(updatesDir) ? readdirSync(updatesDir) : [];
      ok(leftovers.length === 0, "stalled body timeout cleans .part: " + JSON.stringify(leftovers));
      eq(readFileSync(appImagePath).toString(), "old-appimage", "stalled body timeout never touches target");
      eq(app.relaunchCalls + app.exitCalls.length + app.quitCalls, 0, "stalled body timeout never restarts");
    } finally {
      clearInterval(keepAlive);
    }
  }

  // 10c. Service: overall body deadline stops a continuously trickling response.
  {
    const dir = path.join(tmp, "linux-trickle");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const bytes = Buffer.from("trickle-body");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    let trickleTimer = null;
    fixture.routes.delete(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"));
    fixture.routes.set(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"), () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([7]));
            trickleTimer = setInterval(() => {
              try {
                controller.enqueue(new Uint8Array([7]));
              } catch {
                // stream closed
              }
            }, 10);
          },
          cancel() {
            if (trickleTimer) clearInterval(trickleTimer);
          },
        }),
        { status: 200 },
      ),
    );
    try {
      const app = makeApp();
      const svc = new UpdaterService({
        fetchImpl: makeFetch(fixture.routes),
        platform: "linux",
        arch: "x64",
        currentVersion: "0.5.0",
        isPackaged: true,
        env: { APPIMAGE: appImagePath },
        configDir: path.join(dir, "config"),
        app,
        shell: makeShell(),
        pid: 5574,
        bodyIdleTimeoutMs: 500,
        bodyTotalTimeoutMs: 90,
      });
      await svc.check();
      const result = await svc.download();
      eq(result.status, "error", "overall body deadline error state");
      eq(result.errorCode, "E_TIMEOUT", "overall body deadline maps to E_TIMEOUT");
      const updatesDir = path.join(dir, "config", "updates");
      const leftovers = existsSync(updatesDir) ? readdirSync(updatesDir) : [];
      ok(leftovers.length === 0, "overall body deadline cleans .part: " + JSON.stringify(leftovers));
      eq(readFileSync(appImagePath).toString(), "old-appimage", "overall body deadline never touches target");
    } finally {
      if (trickleTimer) clearInterval(trickleTimer);
    }
  }

  // 10d. Service: cancel during SHA256SUMS fetch aborts immediately and allows an immediate retry.
  {
    const dir = path.join(tmp, "linux-cancel-checksum");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("checksum-cancel-appimage");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    const originalChecksumRoute = fixture.routes.get(fixture.checksumUrl);
    let checksumRequests = 0;
    let checksumSignalAborted = false;
    let checksumStarted = false;
    const routes = new Map(fixture.routes);
    routes.set(fixture.checksumUrl, (url, init) => {
      checksumRequests += 1;
      if (checksumRequests === 1) {
        checksumStarted = true;
        return new Promise((_resolve, reject) => {
          const abort = () => {
            checksumSignalAborted = true;
            const error = new Error("Aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (init?.signal?.aborted) abort();
          else init?.signal?.addEventListener("abort", abort, { once: true });
        });
      }
      return originalChecksumRoute(url, init);
    });
    const app = makeApp();
    const svc = new UpdaterService({
      fetchImpl: makeFetch(routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app,
      shell: makeShell(),
      pid: 5591,
    });
    await svc.check();
    const pending = svc.download();
    const waitStart = Date.now();
    while (!checksumStarted && Date.now() - waitStart < 2000) await new Promise((r) => setTimeout(r, 5));
    ok(checksumStarted, "checksum fetch started before cancel");
    const cancelAt = Date.now();
    const cancelled = svc.cancel();
    eq(cancelled.status, "available", "cancel during checksum fetch returns available");
    const first = await pending;
    ok(Date.now() - cancelAt < 500, "cancel during checksum fetch settles promptly (no 15s timeout wait)");
    eq(first.status, "available", "cancelled checksum fetch settles to available");
    ok(checksumSignalAborted, "checksum fetch AbortSignal was aborted");
    const retryStart = Date.now();
    const ready = await svc.download();
    ok(Date.now() - retryStart < 1000, "next download starts immediately after cancelled checksum fetch");
    eq(ready.status, "ready", "retry after cancelled checksum fetch reaches ready");
    eq(checksumRequests, 2, "retry fetched SHA256SUMS.txt again");
    eq(readFileSync(appImagePath).toString(), "old", "cancelled checksum fetch never touched AppImage");
    eq(app.relaunchCalls + app.quitCalls + app.exitCalls.length, 0, "cancelled checksum fetch never restarts");
  }

  // 11. Service: Linux non-AppImage (deb) manual fallback + release-page open.
  {
    const dir = path.join(tmp, "linux-deb");
    mkdirSync(dir, { recursive: true });
    const debBytes = Buffer.from("deb-package-bytes");
    const appImageBytes = Buffer.from("appimage-bytes");
    const fixture = makeFixture("0.6.0", [
      { name: "Pi-Nook-0.6.0-x64.AppImage", bytes: appImageBytes },
      { name: "Pi-Nook-0.6.0-amd64.deb", bytes: debBytes },
    ]);
    const app = makeApp();
    const shell = makeShell();
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: {},
      configDir: path.join(dir, "config"),
      app,
      shell,
      pid: 5559,
    });
    const available = await svc.check();
    eq(available.status, "available", "deb build sees available release");
    eq(available.assetName, "Pi-Nook-0.6.0-amd64.deb", "deb selected for non-AppImage Linux");
    eq(available.installKind, "deb", "deb install kind");
    ok(available.manualRequired && !available.canAutoInstall, "deb requires manual install");
    const ready = await svc.download();
    eq(ready.status, "ready", "deb asset can still be downloaded");
    ok(ready.manualRequired && !ready.canAutoInstall, "ready deb stays manual");
    const result = await svc.install();
    eq(result.status, "error", "install on deb returns manual error");
    eq(result.errorCode, "E_MANUAL_INSTALL", "manual install error code");
    ok(result.manualRequired && !result.canAutoInstall, "manual fallback flags");
    ok(shell.opened.includes("https://github.com/Siririn77/Pi-Nook/releases/tag/v0.6.0"), "manual fallback opens release page");
    eq(app.relaunchCalls + app.exitCalls.length + app.quitCalls, 0, "no app restart on manual fallback");
  }

  // 12. Service: Windows NSIS installer spawn semantics.
  {
    const dir = path.join(tmp, "win-nsis");
    mkdirSync(dir, { recursive: true });
    const exeBytes = Buffer.from("nsis-installer-bytes");
    const zipBytes = Buffer.from("zip-bytes");
    const fixture = makeFixture("0.6.0", [
      { name: "Pi-Nook-0.6.0-x64.exe", bytes: exeBytes },
      { name: "Pi-Nook-0.6.0-x64.zip", bytes: zipBytes },
    ]);
    const app = makeApp();
    const shell = makeShell();
    const spawn = makeSpawnStub();
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "win32",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: {},
      configDir: path.join(dir, "config"),
      app,
      shell,
      spawnImpl: spawn.spawnImpl,
      extractMacZip: async () => {},
      pid: 5560,
    });
    const available = await svc.check();
    eq(available.assetName, "Pi-Nook-0.6.0-x64.exe", "windows selects NSIS exe");
    eq(available.installKind, "nsis", "windows install kind");
    ok(available.canAutoInstall && !available.manualRequired, "windows NSIS auto-installable");
    const ready = await svc.download();
    eq(ready.status, "ready", "windows exe downloaded");
    const installed = await svc.install();
    eq(installed.status, "installing", "windows install enters installing");
    eq(spawn.calls.length, 1, "windows install spawns one installer");
    const call = spawn.calls[0];
    ok(call.cmd.endsWith("Pi-Nook-0.6.0-x64.exe") && call.cmd.includes(path.join("config", "updates")), "spawns verified exe path directly without shell");
    eq(call.args, ["/S", "--updated", "--force-run"], "NSIS silent update args");
    ok(call.opts.detached === true && call.opts.stdio === "ignore" && call.unrefCalled, "installer spawned detached/unref");
    eq(app.quitCalls, 1, "app.quit called after spawning installer");
    eq(app.relaunchCalls, 0, "windows does not call relaunch");
    await svc.cleanupStaging();
    ok(existsSync(path.join(dir, "config", "updates", "Pi-Nook-0.6.0-x64.exe")), "staging kept while installing (installer still running)");
  }

  // 13. Service: macOS zip extraction + static helper env (no interpolation).
  {
    const dir = path.join(tmp, "mac-ok");
    mkdirSync(dir, { recursive: true });
    const zipBytes = Buffer.from("mac-zip-bytes");
    const dmgBytes = Buffer.from("mac-dmg-bytes");
    const fixture = makeFixture("0.6.0", [
      { name: "Pi-Nook-0.6.0-mac-arm64.zip", bytes: zipBytes },
      { name: "Pi-Nook-0.6.0-arm64.dmg", bytes: dmgBytes },
    ]);
    const app = makeApp();
    const shell = makeShell();
    const spawn = makeSpawnStub();
    const fs = {
      ...fsPromises,
      async access(target, mode) {
        if (target === "/Applications") return;
        return fsPromises.access(target, mode);
      },
    };
    let extractArgs = null;
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "darwin",
      arch: "arm64",
      currentVersion: "0.5.0",
      isPackaged: true,
      appPath: "/Applications/Pi Nook.app/Contents/Resources/app.asar",
      env: {},
      configDir: path.join(dir, "config"),
      app,
      shell,
      fs,
      spawnImpl: spawn.spawnImpl,
      extractMacZip: async (zipPath, destDir) => {
        extractArgs = { zipPath, destDir };
        mkdirSync(path.join(destDir, "Pi Nook.app", "Contents", "MacOS"), { recursive: true });
        writeFileSync(path.join(destDir, "Pi Nook.app", "Contents", "MacOS", "Pi Nook"), "binary");
      },
      pid: 5561,
    });
    const available = await svc.check();
    eq(available.assetName, "Pi-Nook-0.6.0-mac-arm64.zip", "macOS selects zip bundle");
    eq(available.installKind, "mac-zip", "macOS install kind");
    ok(available.canAutoInstall && !available.manualRequired, "macOS zip auto-installable");
    const ready = await svc.download();
    eq(ready.status, "ready", "macOS zip downloaded");
    const installed = await svc.install();
    eq(installed.status, "installing", "macOS install enters installing");
    ok(extractArgs && extractArgs.zipPath.endsWith("Pi-Nook-0.6.0-mac-arm64.zip") && extractArgs.destDir.endsWith("extract-5561"), "ditto extraction targets staging dir");
    eq(spawn.calls.length, 1, "macOS helper spawned once");
    const call = spawn.calls[0];
    eq(call.cmd, "/bin/sh", "macOS helper uses static /bin/sh");
    eq(call.args[0], "-c", "macOS helper runs static script via -c");
    ok(call.args[1] === updater.MAC_UPDATE_HELPER_SCRIPT, "macOS helper script is the exported static constant");
    ok(!call.args[1].includes("/Applications") && !call.args[1].includes("Pi-Nook-0.6.0"), "helper script contains no interpolated paths/asset names");
    ok(call.args[1].includes('"$target"') && call.args[1].includes("kill -0") && call.args[1].includes("open"), "helper waits for PID, swaps with backup and opens app");
    ok(call.args[1].includes("tries") && call.args[1].includes("exit 3"), "macOS helper PID wait is bounded by a timeout");
    eq(call.opts.env.PI_NOOK_UPDATE_PID, "5561", "helper PID passed via env");
    eq(call.opts.env.PI_NOOK_UPDATE_TARGET, "/Applications/Pi Nook.app", "helper target passed via env");
    ok(call.opts.env.PI_NOOK_UPDATE_SOURCE.includes(path.join("config", "updates", "extract-5561", "Pi Nook.app")), "helper source passed via env");
    eq(call.opts.env.PI_NOOK_UPDATE_BACKUP, "/Applications/Pi Nook.app.pi-nook-backup-5561", "helper backup passed via env");
    ok(call.opts.detached === true, "macOS helper spawned detached");
    eq(app.quitCalls, 1, "app.quit called after spawning mac helper");
  }

  // 14. Service: macOS App Translocation -> manual fallback + release page.
  {
    const dir = path.join(tmp, "mac-translocated");
    mkdirSync(dir, { recursive: true });
    const zipBytes = Buffer.from("mac-zip-bytes");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-mac-arm64.zip", bytes: zipBytes }]);
    const app = makeApp();
    const shell = makeShell();
    const spawn = makeSpawnStub();
    let extractCalled = false;
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "darwin",
      arch: "arm64",
      currentVersion: "0.5.0",
      isPackaged: true,
      appPath: "/private/var/folders/ab/AppTranslocation/123/d/Pi Nook.app/Contents/MacOS/Pi Nook",
      env: {},
      configDir: path.join(dir, "config"),
      app,
      shell,
      spawnImpl: spawn.spawnImpl,
      extractMacZip: async () => {
        extractCalled = true;
      },
      pid: 5562,
    });
    const available = await svc.check();
    eq(available.status, "available", "translocated mac still sees release");
    ok(!available.canAutoInstall && available.manualRequired, "translocated app cannot auto-install");
    const ready = await svc.download();
    eq(ready.status, "ready", "translocated mac can download");
    ok(ready.manualRequired && !ready.canAutoInstall, "ready stays manual on translocation");
    const result = await svc.install();
    eq(result.status, "error", "translocated install returns error");
    eq(result.errorCode, "E_MANUAL_INSTALL", "translocated install manual code");
    ok(!extractCalled && spawn.calls.length === 0, "no extraction/helper on translocated app");
    ok(shell.opened.includes("https://github.com/Siririn77/Pi-Nook/releases/tag/v0.6.0"), "translocated fallback opens release page");
    eq(app.quitCalls + app.relaunchCalls + app.exitCalls.length, 0, "no app restart on translocated fallback");
  }

  // 15. Service: dev/unpackaged build never installs.
  {
    const dir = path.join(tmp, "dev-build");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old");
    const bytes = Buffer.from("appimage-bytes");
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    const app = makeApp();
    const shell = makeShell();
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: false,
      env: { APPIMAGE: appImagePath },
      configDir: path.join(dir, "config"),
      app,
      shell,
      pid: 5563,
    });
    const available = await svc.check();
    eq(available.status, "available", "dev build sees available release");
    ok(!available.canAutoInstall && available.manualRequired, "dev build disables auto-install at check");
    const ready = await svc.download();
    eq(ready.status, "ready", "dev build can stage verified download");
    ok(ready.manualRequired && !ready.canAutoInstall, "dev build ready is manual");
    const result = await svc.install();
    eq(result.status, "error", "dev install rejected");
    eq(result.errorCode, "E_DEV_BUILD", "dev install error code");
    eq(app.relaunchCalls + app.exitCalls.length + app.quitCalls, 0, "dev build never relaunches/exits");
    eq(readFileSync(appImagePath).toString(), "old", "dev build never touches AppImage");
  }

  // 8c. Service: install is single-flight (lock before async verification).
  {
    const dir = path.join(tmp, "linux-single-flight");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const configDir = path.join(dir, "config");
    const bytes = Buffer.from("single-flight-appimage-".repeat(120));
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    const app = makeApp();
    const fetchImpl = makeFetch(fixture.routes);
    const stagedPath = path.join(configDir, "updates", "Pi-Nook-0.6.0-x64.AppImage");
    let verifyEntered = false;
    let releaseVerify;
    const verifyGate = new Promise((resolve) => {
      releaseVerify = resolve;
    });
    const baseFs = fsPromises;
    const fs = {
      ...baseFs,
      async open(target, flags, mode) {
        if (flags === "r" && target === stagedPath) {
          verifyEntered = true;
          await verifyGate;
        }
        return baseFs.open(target, flags, mode);
      },
    };
    const svc = new UpdaterService({
      fetchImpl,
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir,
      app,
      shell: makeShell(),
      fs,
      pid: 5580,
    });
    await svc.check();
    eq((await svc.download()).status, "ready", "single-flight fixture ready");
    const fetchCallsBefore = fetchImpl.calls.length;
    const first = svc.install();
    const waitStart = Date.now();
    while (!verifyEntered && Date.now() - waitStart < 2000) await new Promise((r) => setTimeout(r, 5));
    ok(verifyEntered, "pre-install verification entered before lock check");
    eq(svc.getState().status, "installing", "installing state set before async verification completes");
    const second = await svc.install();
    eq(second.status, "installing", "concurrent install returns installing state");
    const duringCheck = await svc.check();
    eq(duringCheck.status, "installing", "check during install returns installing state");
    eq(fetchImpl.calls.length, fetchCallsBefore, "check during install performs no network fetch");
    eq(app.relaunchCalls, 0, "no relaunch while verification gated");
    releaseVerify();
    const firstResult = await first;
    eq(firstResult.status, "installing", "first install completes into installing state");
    eq(app.relaunchCalls, 1, "single-flight install relaunches exactly once");
    eq(app.quitCalls, 1, "single-flight install quits exactly once");
    eq(app.exitCalls.length, 0, "single-flight Linux install uses graceful quit");
    ok(updater.isQuittingForUpdate() === true, "install sets exported quitting-for-update flag");
    eq(readFileSync(appImagePath).toString(), bytes.toString(), "single-flight install replaced AppImage once");
  }

  // 8d. Service: cancel during finalize is terminal (never ready, staged file removed).
  {
    const dir = path.join(tmp, "linux-cancel-finalize");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const configDir = path.join(dir, "config");
    const bytes = Buffer.from("finalize-cancel-appimage-".repeat(60));
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    const stagedPath = path.join(configDir, "updates", "Pi-Nook-0.6.0-x64.AppImage");
    let renameEntered = false;
    let releaseRename;
    const renameGate = new Promise((resolve) => {
      releaseRename = resolve;
    });
    const fs = {
      ...fsPromises,
      async rename(oldPath, newPath) {
        if (String(oldPath).endsWith(".part") && newPath === stagedPath) {
          renameEntered = true;
          await renameGate;
        }
        return fsPromises.rename(oldPath, newPath);
      },
    };
    const statuses = [];
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir,
      app: makeApp(),
      shell: makeShell(),
      fs,
      pid: 5581,
      onState: (state) => statuses.push(state.status),
    });
    await svc.check();
    const pending = svc.download();
    const waitStart = Date.now();
    while (!renameEntered && Date.now() - waitStart < 2000) await new Promise((r) => setTimeout(r, 5));
    ok(renameEntered, "finalize rename entered");
    const cancelled = svc.cancel();
    eq(cancelled.status, "available", "cancel during finalize returns available immediately");
    releaseRename();
    const final = await pending;
    eq(final.status, "available", "cancelled finalize settles to available, not ready");
    ok(!statuses.includes("ready"), "cancelled finalize never emits ready state");
    const updatesDir = path.join(configDir, "updates");
    const leftovers = existsSync(updatesDir) ? readdirSync(updatesDir) : [];
    ok(leftovers.length === 0, "cancelled finalize removes staged artifact: " + JSON.stringify(leftovers));
    const installAttempt = await svc.install();
    eq(installAttempt.errorCode, "E_NOT_READY", "install impossible after cancelled finalize");
    eq(readFileSync(appImagePath).toString(), "old-appimage", "cancel during finalize leaves AppImage untouched");
  }

  // 8e. Service: cancel→retry uses unique temp paths and serializes cleanup.
  {
    const dir = path.join(tmp, "linux-cancel-retry");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const configDir = path.join(dir, "config");
    const bytes = Buffer.from("retry-appimage-bytes-".repeat(40));
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    let assetRequests = 0;
    let firstChunkSent = false;
    fixture.routes.set(fixture.assetUrl("Pi-Nook-0.6.0-x64.AppImage"), (_url, init) => {
      assetRequests += 1;
      if (assetRequests === 1) {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(bytes.subarray(0, 5)));
            firstChunkSent = true;
            const abort = () => {
              try {
                controller.error(Object.assign(new Error("Aborted"), { name: "AbortError" }));
              } catch {
                // ignore
              }
            };
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          },
        });
        return new Response(stream, { status: 200, headers: { "content-length": String(bytes.length) } });
      }
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { "content-length": String(bytes.length) },
      });
    });
    const events = [];
    const tempPaths = [];
    const openedTemps = new Set();
    let checksumRequests = 0;
    const rawFetch = makeFetch(fixture.routes);
    const fetchImpl = async (url, init) => {
      if (String(url) === fixture.checksumUrl) {
        checksumRequests += 1;
        if (checksumRequests === 2) events.push("second-checksum-fetch");
      }
      return rawFetch(url, init);
    };
    const fs = {
      ...fsPromises,
      async open(target, flags, mode) {
        const handle = await fsPromises.open(target, flags, mode);
        if (flags === "wx" && String(target).endsWith(".part")) {
          tempPaths.push(String(target));
          openedTemps.add(String(target));
        }
        return handle;
      },
      async rm(target, options) {
        if (openedTemps.has(String(target))) {
          const label = String(target);
          openedTemps.delete(label);
          events.push("cleanup-start:" + path.basename(label));
          await new Promise((r) => setTimeout(r, 60));
          const result = await fsPromises.rm(target, options);
          events.push("cleanup-end:" + path.basename(label));
          return result;
        }
        return fsPromises.rm(target, options);
      },
    };
    const svc = new UpdaterService({
      fetchImpl,
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir,
      app: makeApp(),
      shell: makeShell(),
      fs,
      pid: 5582,
    });
    await svc.check();
    const first = svc.download();
    const waitStart = Date.now();
    while (!firstChunkSent && Date.now() - waitStart < 2000) await new Promise((r) => setTimeout(r, 5));
    ok(firstChunkSent, "first download stream started");
    svc.cancel();
    const second = svc.download();
    const final = await second;
    await first;
    eq(final.status, "ready", "retry after cancel settles ready");
    eq(assetRequests, 2, "retry performed a fresh asset request");
    ok(tempPaths.length === 2 && tempPaths[0] !== tempPaths[1], "each download attempt uses a unique .part temp path");
    const cleanupEndIndex = events.indexOf("cleanup-end:" + path.basename(tempPaths[0]));
    const secondFetchIndex = events.indexOf("second-checksum-fetch");
    ok(cleanupEndIndex >= 0 && secondFetchIndex >= 0 && cleanupEndIndex < secondFetchIndex, "retry waits for old attempt cleanup before starting: " + JSON.stringify(events));
    const stagedPath = path.join(configDir, "updates", "Pi-Nook-0.6.0-x64.AppImage");
    eq(readFileSync(stagedPath).toString(), bytes.toString(), "retry staged complete verified artifact");
    const leftovers = readdirSync(path.join(configDir, "updates"));
    eq(leftovers, ["Pi-Nook-0.6.0-x64.AppImage"], "only verified asset remains after cancel→retry");
  }

  // 8f. Service: AppImage swap failure keeps ready state/staged artifact and retries without re-download.
  {
    const dir = path.join(tmp, "linux-atomic-fail");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const configDir = path.join(dir, "config");
    const bytes = Buffer.from("new-atomic-appimage-".repeat(50));
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    const stagedPath = path.join(configDir, "updates", "Pi-Nook-0.6.0-x64.AppImage");
    const app = makeApp();
    const tempPath = `${appImagePath}.update-5583`;
    const backupPath = `${appImagePath}.backup-5583`;
    let failedSwap = false;
    let rehashCount = 0;
    const fetchImpl = makeFetch(fixture.routes);
    const fs = {
      ...fsPromises,
      async rename(oldPath, newPath) {
        if (!failedSwap && oldPath === tempPath && newPath === appImagePath) {
          failedSwap = true;
          throw new Error("simulated atomic rename failure");
        }
        return fsPromises.rename(oldPath, newPath);
      },
      async open(target, flags, mode) {
        if (flags === "r" && target === stagedPath) rehashCount += 1;
        return fsPromises.open(target, flags, mode);
      },
    };
    const svc = new UpdaterService({
      fetchImpl,
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      argv: ["--recheck"],
      configDir,
      app,
      shell: makeShell(),
      fs,
      pid: 5583,
    });
    await svc.check();
    await svc.download();
    const result = await svc.install();
    eq(result.status, "ready", "atomic swap failure returns install-retryable ready state");
    eq(result.errorCode, "E_INSTALL_FAILED", "atomic swap failure code");
    ok(/simulated atomic rename failure/.test(result.errorMessage || ""), "install failure message is surfaced");
    ok(result.canAutoInstall && !result.manualRequired && result.installKind === "appimage", "install failure keeps capability state");
    eq(result.downloadedBytes, bytes.length, "install failure retains downloaded bytes");
    eq(rehashCount, 1, "first install ran pre-install SHA-256 recheck");
    ok(existsSync(stagedPath) && readFileSync(stagedPath).toString() === bytes.toString(), "failed install retains the verified staged artifact");
    eq(readFileSync(appImagePath).toString(), "old-appimage", "target AppImage intact after failed atomic swap");
    ok(!existsSync(tempPath) && !existsSync(backupPath), "failed swap cleans temp and backup siblings");
    eq(app.relaunchCalls + app.quitCalls + app.exitCalls.length, 0, "failed swap never relaunches/quits");
    const fetchCallsAfterFailure = fetchImpl.calls.length;
    const retry = await svc.install();
    eq(retry.status, "installing", "retry install from ready failure succeeds");
    eq(rehashCount, 2, "retry install re-runs the pre-install SHA-256 recheck");
    eq(fetchImpl.calls.length, fetchCallsAfterFailure, "retry install performs no network re-download");
    eq(readFileSync(appImagePath).toString(), bytes.toString(), "retry install replaces the AppImage");
    ok(!existsSync(tempPath) && !existsSync(backupPath), "retry install cleans swap siblings");
    eq(app.relaunchCalls, 1, "retry install relaunches once");
    eq(app.relaunchOptions[0]?.execPath, appImagePath, "retry relaunch targets the AppImage path");
    eq(app.relaunchOptions[0]?.args, ["--recheck"], "retry relaunch preserves argv");
    eq(app.quitCalls, 1, "retry install quits once");
    eq(app.exitCalls.length, 0, "retry install uses graceful quit");
  }

  // 8g. Service: chmod failure after atomic rename rolls back from backup and remains retryable.
  {
    const dir = path.join(tmp, "linux-swap-rollback");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    writeFileSync(appImagePath, "old-appimage");
    const configDir = path.join(dir, "config");
    const bytes = Buffer.from("rollback-appimage-".repeat(50));
    const fixture = makeFixture("0.6.0", [{ name: "Pi-Nook-0.6.0-x64.AppImage", bytes }]);
    const app = makeApp();
    const tempPath = `${appImagePath}.update-5585`;
    const backupPath = `${appImagePath}.backup-5585`;
    const stagedPath = path.join(configDir, "updates", "Pi-Nook-0.6.0-x64.AppImage");
    let replaced = false;
    let failedChmod = false;
    const fs = {
      ...fsPromises,
      async rename(oldPath, newPath) {
        const result = await fsPromises.rename(oldPath, newPath);
        if (oldPath === tempPath && newPath === appImagePath) replaced = true;
        return result;
      },
      async chmod(target, mode) {
        if (target === appImagePath && replaced && !failedChmod) {
          failedChmod = true;
          throw new Error("simulated chmod failure");
        }
        return fsPromises.chmod(target, mode);
      },
    };
    const svc = new UpdaterService({
      fetchImpl: makeFetch(fixture.routes),
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir,
      app,
      shell: makeShell(),
      fs,
      pid: 5585,
    });
    await svc.check();
    await svc.download();
    const result = await svc.install();
    eq(result.status, "ready", "chmod failure after swap returns retryable ready state");
    eq(result.errorCode, "E_INSTALL_FAILED", "chmod failure code");
    ok(result.canAutoInstall && !result.manualRequired, "chmod failure keeps capability state");
    ok(existsSync(stagedPath), "chmod failure retains staged artifact for retry");
    eq(readFileSync(appImagePath).toString(), "old-appimage", "backup restored after post-rename failure");
    ok(!existsSync(tempPath) && !existsSync(backupPath), "rollback leaves no swap siblings");
    eq(app.relaunchCalls + app.quitCalls + app.exitCalls.length, 0, "rollback never relaunches/quits");
    const retry = await svc.install();
    eq(retry.status, "installing", "retry after rollback succeeds");
    eq(readFileSync(appImagePath).toString(), bytes.toString(), "retry after rollback replaces AppImage");
    eq(app.relaunchCalls, 1, "retry after rollback relaunches once");
  }

  // 8h. Service: cleanup recovers a stray AppImage backup when the target is missing.
  {
    const dir = path.join(tmp, "appimage-recovery");
    mkdirSync(dir, { recursive: true });
    const appImagePath = path.join(dir, "Pi-Nook.AppImage");
    const configDir = path.join(dir, "config");
    writeFileSync(`${appImagePath}.backup-4242`, "recovered-appimage");
    writeFileSync(`${appImagePath}.update-4242`, "stale-new-appimage");
    const svc = new UpdaterService({
      fetchImpl: async () => {
        throw new Error("no fetch expected");
      },
      platform: "linux",
      arch: "x64",
      currentVersion: "0.5.0",
      isPackaged: true,
      env: { APPIMAGE: appImagePath },
      configDir,
      app: makeApp(),
      shell: makeShell(),
      pid: 5584,
    });
    await svc.cleanupStaging();
    eq(readFileSync(appImagePath).toString(), "recovered-appimage", "cleanup restores missing AppImage from stray backup");
    ok(!existsSync(`${appImagePath}.backup-4242`) && !existsSync(`${appImagePath}.update-4242`), "recovery removes stale swap siblings");
    writeFileSync(appImagePath, "current-appimage");
    writeFileSync(`${appImagePath}.backup-777`, "stale-backup");
    writeFileSync(`${appImagePath}.update-777`, "stale-update");
    await svc.cleanupStaging();
    eq(readFileSync(appImagePath).toString(), "current-appimage", "existing AppImage is not overwritten during stale cleanup");
    ok(!existsSync(`${appImagePath}.backup-777`) && !existsSync(`${appImagePath}.update-777`), "stale swap siblings removed when target exists");
  }

  // 17. Static: launch auto-check is opt-in, metadata-only and headless/mock gated; docs match.
  {
    const mainSrc = readFileSync("electron/main.ts", "utf8");
    const start = mainSrc.indexOf("function scheduleUpdaterAutoCheck");
    ok(start >= 0, "main defines scheduleUpdaterAutoCheck");
    const block = mainSrc.slice(start, start + 1600);
    ok(block.includes("PI_NOOK_UPDATER_AUTOCHECK"), "launch auto-check honors PI_NOOK_UPDATER_AUTOCHECK");
    ok(
      block.includes("launchAutoCheckEnabled(") && block.includes("loadPrefs().updates?.autoCheck === true"),
      "launch auto-check is opt-in via prefs.updates.autoCheck",
    );
    ok(!block.includes('PI_NOOK_UPDATER_AUTOCHECK !== "0"'), "launch auto-check no longer defaults on");
    ok(block.includes("headlessUpdaterMockBaseUrl()"), "launch auto-check uses eval-only loopback mock helper");
    ok(
      block.includes(".check()") && !block.includes(".download()") && !block.includes(".install()"),
      "launch auto-check calls only check(), never download()/install()",
    );
    ok(
      block.includes("setInterval(") &&
        block.includes("UPDATER_AUTO_CHECK_INTERVAL_MS") &&
        block.includes("browser-window-focus") &&
        block.includes("UPDATER_AUTO_CHECK_FOCUS_MIN_MS"),
      "launch auto-check adds throttled periodic and focus metadata checks",
    );
    ok(
      mainSrc.includes("syncUpdaterAutoCheckFromPrefs();") && mainSrc.includes('if ("updates" in globalPatch)'),
      "Settings autoCheck persistence re-evaluates the auto-check scheduler",
    );
    const serviceStart = mainSrc.indexOf("function getUpdaterService");
    const serviceBlock = mainSrc.slice(serviceStart, mainSrc.indexOf("function scheduleUpdaterAutoCheck", serviceStart));
    ok(
      serviceBlock.includes("argv: process.argv.slice(1)") &&
        serviceBlock.includes("relaunch: (options?: { execPath?: string; args?: string[] }) =>") &&
        serviceBlock.includes("app.relaunch(options)"),
      "main updater wiring forwards relaunch execPath/argv and preserves the APPIMAGE fallback",
    );
    const releaseYml = readFileSync(".github/workflows/release.yml", "utf8");
    ok(
      releaseYml.includes("electron-builder --linux AppImage deb rpm --x64 --publish never"),
      "release workflow builds Linux AppImage/deb/rpm x64",
    );
    ok(
      releaseYml.includes("electron-builder --win nsis zip --x64 --arm64 --publish never"),
      "release workflow builds Windows NSIS/zip x64 and arm64",
    );
    ok(
      releaseYml.includes('sha256sum "${files[@]}" | sort -k2 > SHA256SUMS.txt'),
      "release workflow writes the two-space sha256sum checksum format",
    );
    const builderYml = readFileSync("electron-builder.yml", "utf8");
    const linuxBlock = builderYml.slice(builderYml.indexOf("linux:"), builderYml.indexOf("\nwin:"));
    ok(
      /AppImage/.test(linuxBlock) && /\bdeb\b/.test(linuxBlock) && /\brpm\b/.test(linuxBlock),
      "electron-builder Linux targets include AppImage, deb and rpm",
    );
    ok(mainSrc.includes("scheduleUpdaterAutoCheck();"), "main invokes launch auto-check at startup");
    ok(
      spec.launchAutoCheckEnabled({ prefsAutoCheck: false, envValue: undefined, headlessEval: false, mockBase: null }) === false,
      "launch auto-check is off by default",
    );
    ok(spec.launchAutoCheckEnabled({ prefsAutoCheck: true }) === true, "prefs.updates.autoCheck opts in");
    ok(spec.launchAutoCheckEnabled({ envValue: "1" }) === true, "PI_NOOK_UPDATER_AUTOCHECK=1 opts in");
    ok(spec.launchAutoCheckEnabled({ prefsAutoCheck: true, envValue: "0" }) === false, "PI_NOOK_UPDATER_AUTOCHECK=0 is a hard off");
    ok(
      spec.launchAutoCheckEnabled({ headlessEval: true, mockBase: null, prefsAutoCheck: true }) === false,
      "headless eval never checks without a loopback mock",
    );
    ok(
      spec.launchAutoCheckEnabled({ headlessEval: true, mockBase: "http://127.0.0.1:1" }) === true,
      "headless eval with a loopback mock auto-checks",
    );
    const docsSrc = readFileSync("docs/security.md", "utf8");
    ok(
      docsSrc.includes("metadata-only launch check") &&
        docsSrc.includes("PI_NOOK_UPDATER_AUTOCHECK=1") &&
        /off by default/i.test(docsSrc),
      "security docs describe the opt-in metadata-only launch check (off by default, =1 to force)",
    );
    const updaterSrc = readFileSync("electron/updater.ts", "utf8");
    ok(updaterSrc.includes("export function isQuittingForUpdate") && updaterSrc.includes("will-prevent-unload"), "updater exports quitting-for-update signal and documents main will-prevent-unload wiring");
    ok(/installWindowsNsis[\s\S]*?this\.quitForUpdate\(\)/.test(updaterSrc) && /installMacZip[\s\S]*?this\.quitForUpdate\(\)/.test(updaterSrc), "Windows/macOS installs quit through quitForUpdate()");
    ok(/quitForUpdate\(\)[\s\S]*?setQuittingForUpdate\(true\)[\s\S]*?this\.app\.quit\(\)[\s\S]*?this\.app\.exit\(0\)/.test(updaterSrc), "quitForUpdate sets signal, prefers app.quit() and has bounded exit fallback");
    ok(updaterSrc.includes("isQuittingForUpdate()"), "updater exposes isQuittingForUpdate() for main.ts");
    const installSh = readFileSync("scripts/install-linux.sh", "utf8");
    ok(installSh.includes('Exec="$BIN_DIR/pi-nook" %U'), "install-linux desktop Exec quotes the launcher path");
    ok(installSh.includes("PI_NOOK_NO_SANDBOX") && installSh.includes('if [ "\\${PI_NOOK_NO_SANDBOX:-}" = "1" ]; then'), "install-linux sandbox is opt-in via PI_NOOK_NO_SANDBOX");
    ok(installSh.includes('exec "$ROOT/node_modules/.bin/electron" "$ROOT" "\\$@"'), "install-linux default exec has no --no-sandbox");
    const sandboxLines = installSh.split("\n").filter((line) => line.includes("--no-sandbox"));
    ok(sandboxLines.length === 1 && installSh.indexOf('if [ "\\${PI_NOOK_NO_SANDBOX:-}" = "1" ]; then') >= 0 && installSh.indexOf('if [ "\\${PI_NOOK_NO_SANDBOX:-}" = "1" ]; then') < installSh.indexOf("--no-sandbox"), "install-linux --no-sandbox only inside explicit opt-in branch");
    const devSrc = readFileSync("scripts/dev.mjs", "utf8");
    ok(devSrc.includes('join(root, "node_modules", "electron", "cli.js")') && devSrc.includes("spawn(process.execPath, [electronCli"), "dev.mjs spawns electron/cli.js through Node on every platform");
  }

  // 16. Pure helper: mac app bundle path resolution.
  ok(
    updater.resolveMacAppBundlePath("/Applications/Pi Nook.app/Contents/Resources/app.asar") === "/Applications/Pi Nook.app",
    "resolveMacAppBundlePath climbs from app.asar",
  );
  ok(
    updater.resolveMacAppBundlePath("/Applications/Pi Nook.app/Contents/MacOS/Pi Nook") === "/Applications/Pi Nook.app",
    "resolveMacAppBundlePath climbs from executable",
  );
  ok(updater.resolveMacAppBundlePath("/usr/bin/pi-nook") === null, "resolveMacAppBundlePath returns null outside .app");
  ok(spec.isRetryableInstallError("E_INSTALL_FAILED") && !spec.isRetryableInstallError("E_CHECKSUM_MISMATCH"), "isRetryableInstallError recognizes E_INSTALL_FAILED only");
  ok(
    spec.isTransientCheckError("E_NETWORK") &&
      spec.isTransientCheckError("E_TIMEOUT") &&
      spec.isTransientCheckError("E_RATE_LIMIT") &&
      spec.isTransientCheckError("E_HTTP") &&
      !spec.isTransientCheckError("ENO_RELEASE") &&
      !spec.isTransientCheckError("E_INVALID_RELEASE"),
    "isTransientCheckError covers network/timeout/rate-limit/HTTP but not 404/invalid payload",
  );
  ok(updater.isTranslocatedPath("/private/var/folders/x/AppTranslocation/abc/d/Pi Nook.app") === true, "isTranslocatedPath detects AppTranslocation");
  ok(updater.isTranslocatedPath("/Applications/Pi Nook.app") === false, "isTranslocatedPath false for Applications");
} catch (error) {
  console.error("UPDATER-SPEC FAILED:", error instanceof Error ? error.stack || error.message : String(error));
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
  process.exit(1);
}
try {
  rmSync(tmp, { recursive: true, force: true });
} catch {}
console.log(`updater-spec: ${checks} checks passed`);
