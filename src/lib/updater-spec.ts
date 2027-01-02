/**
 * updater-spec — pure shared contract for the in-app GitHub updater.
 *
 * No Electron or Node imports: this module is bundled into both the main
 * process service (`electron/updater.ts`) and the renderer UI.
 */

export const GITHUB_REPO = "Siririn77/Pi-Nook";
export const GITHUB_API_LATEST_URL = "https://api.github.com/repos/Siririn77/Pi-Nook/releases/latest";
export const GITHUB_API_LATEST_RELEASE_URL = GITHUB_API_LATEST_URL;
export const GITHUB_RELEASES_PAGE_URL = "https://github.com/Siririn77/Pi-Nook/releases";
export const GITHUB_RELEASES_LATEST_URL = "https://github.com/Siririn77/Pi-Nook/releases/latest";
export const CHECKSUM_ASSET_NAME = "SHA256SUMS.txt";

export const ALLOWED_UPDATE_HOSTS = [
  "api.github.com",
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
] as const;

export const RELEASE_PAYLOAD_MAX_BYTES = 2 * 1024 * 1024;
export const CHECKSUM_MAX_BYTES = 200 * 1024;
export const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
export const CHECK_TIMEOUT_MS = 15_000;
export const DOWNLOAD_HEADERS_TIMEOUT_MS = 30_000;
export const DOWNLOAD_BODY_IDLE_TIMEOUT_MS = 30_000;
export const DOWNLOAD_BODY_TOTAL_TIMEOUT_MS = 15 * 60_000;
export const MAX_REDIRECTS = 3;
export const MAX_RELEASE_NOTES_LENGTH = 20_000;
export const MAX_ASSET_FILENAME_LENGTH = 240;

export const UPDATE_ERROR_CODES = {
  NO_RELEASE: "ENO_RELEASE",
  RATE_LIMIT: "E_RATE_LIMIT",
  NETWORK: "E_NETWORK",
  TIMEOUT: "E_TIMEOUT",
  HTTP: "E_HTTP",
  INVALID_URL: "E_INVALID_URL",
  TOO_MANY_REDIRECTS: "E_REDIRECTS",
  INVALID_RELEASE: "E_INVALID_RELEASE",
  INVALID_VERSION: "E_INVALID_VERSION",
  INVALID_ASSET: "E_INVALID_ASSET",
  ASSET_TOO_LARGE: "E_DOWNLOAD_TOO_LARGE",
  CHECKSUM_MISSING: "E_CHECKSUM_MISSING",
  CHECKSUM_MISMATCH: "E_CHECKSUM_MISMATCH",
  CHECKSUM_TOO_LARGE: "E_CHECKSUM_TOO_LARGE",
  DOWNLOAD_FAILED: "E_DOWNLOAD_FAILED",
  DOWNLOAD_CANCELLED: "E_CANCELLED",
  INSTALL_FAILED: "E_INSTALL_FAILED",
  MANUAL_INSTALL: "E_MANUAL_INSTALL",
  DEV_BUILD: "E_DEV_BUILD",
  NOT_READY: "E_NOT_READY",
  UNSUPPORTED_PLATFORM: "E_UNSUPPORTED_PLATFORM",
} as const;

export type UpdateErrorCode = (typeof UPDATE_ERROR_CODES)[keyof typeof UPDATE_ERROR_CODES];

export type UpdatePlatform = "linux" | "darwin" | "win32";
export type UpdateInstallKind = "appimage" | "nsis" | "mac-zip" | "deb" | "rpm" | "dmg" | "win-zip" | "manual";
export type UpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "verifying"
  | "ready"
  | "installing"
  | "error";

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
  contentType?: string;
}

export interface ReleaseInfo {
  version: string;
  tagName: string;
  releaseName: string;
  notes: string;
  publishedAt: string | null;
  htmlUrl: string;
  assets: ReleaseAsset[];
}

export type UpdateAsset = ReleaseAsset;
export type UpdateRelease = ReleaseInfo;

export interface AssetSelectionOptions {
  platform: string;
  arch: string;
  installKind?: string | null;
  appImagePath?: string | null;
}

export interface AssetSelection {
  asset: ReleaseAsset | null;
  installKind: UpdateInstallKind;
  canAutoInstall: boolean;
  manualRequired: boolean;
  reason: string | null;
}

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releaseName: string | null;
  notes: string | null;
  publishedAt: string | null;
  htmlUrl: string | null;
  releasePageUrl: string;
  assetName: string | null;
  assetSize: number | null;
  downloadedBytes: number;
  progress: number;
  errorCode: string | null;
  errorMessage: string | null;
  canAutoInstall: boolean;
  manualRequired: boolean;
  installKind: UpdateInstallKind | null;
  platform: string;
  arch: string;
  checkedAt: string | null;
}

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  build: string[];
  normalized: string;
}

const VERSION_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Parse a semver-like version string (optional leading `v`, prerelease/build). */
export function parseVersion(input: unknown): ParsedVersion | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 120) return null;
  const match = VERSION_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every((part) => Number.isSafeInteger(part) && part >= 0)) return null;
  const prerelease = match[4] ? match[4].split(".") : [];
  const build = match[5] ? match[5].split(".") : [];
  // Numeric prerelease identifiers must not have leading zeroes per semver.
  for (const id of prerelease) {
    if (/^\d+$/.test(id) && id.length > 1 && id.startsWith("0")) return null;
  }
  const normalized = `${major}.${minor}.${patch}${prerelease.length ? `-${prerelease.join(".")}` : ""}`;
  return { major, minor, patch, prerelease, build, normalized };
}

export function normalizeVersion(input: unknown): string | null {
  const parsed = parseVersion(input);
  return parsed ? parsed.normalized : null;
}

function comparePrereleaseIds(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) {
    const diff = Number(a) - Number(b);
    return diff < 0 ? -1 : diff > 0 ? 1 : 0;
  }
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare two semver-like versions. Returns null when either side is invalid. */
export function compareVersions(a: unknown, b: unknown): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return 1;
  if (!right.prerelease.length) return -1;
  const max = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < max; i += 1) {
    if (left.prerelease[i] === undefined) return -1;
    if (right.prerelease[i] === undefined) return 1;
    const diff = comparePrereleaseIds(left.prerelease[i], right.prerelease[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** True only when `latest` parses, `current` parses, and `latest > current`. */
export function isNewerVersion(latest: unknown, current: unknown): boolean {
  const comparison = compareVersions(latest, current);
  return comparison !== null && comparison > 0;
}

/** Reject path traversal and non-basename asset names. */
export function sanitizeAssetFilename(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_ASSET_FILENAME_LENGTH) return null;
  if (trimmed === "." || trimmed === "..") return null;
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (!SAFE_FILENAME_RE.test(trimmed)) return null;
  return trimmed;
}

export function isSafeAssetFilename(name: unknown): boolean {
  return sanitizeAssetFilename(name) !== null;
}

export function isAllowedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (ALLOWED_UPDATE_HOSTS as readonly string[]).includes(host);
}

/** Validate an HTTPS URL against the allowlisted GitHub hosts. */
export function parseAllowedUrl(input: unknown): URL | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  if (!isAllowedHost(url.hostname)) return null;
  return url;
}

export function isAllowedDownloadUrl(input: unknown): boolean {
  return parseAllowedUrl(input) !== null;
}

export function isAllowedReleasePageUrl(input: unknown): boolean {
  const url = parseAllowedUrl(input);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return host === "github.com";
}

export function isAllowedReleaseApiUrl(input: unknown): boolean {
  const url = parseAllowedUrl(input);
  return Boolean(url && url.hostname.toLowerCase() === "api.github.com");
}

/** Validate and normalize a GitHub `/releases/latest` payload. */
export function parseReleasePayload(payload: unknown): ReleaseInfo | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const raw = payload as Record<string, unknown>;
  if (raw.draft === true) return null;
  if (raw.prerelease === true) return null;
  if (typeof raw.tag_name !== "string") return null;
  const version = normalizeVersion(raw.tag_name);
  if (!version) return null;
  if (!Array.isArray(raw.assets)) return null;

  const assets: ReleaseAsset[] = [];
  for (const item of raw.assets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const asset = item as Record<string, unknown>;
    const name = sanitizeAssetFilename(asset.name);
    if (!name) return null;
    const url = typeof asset.browser_download_url === "string" ? asset.browser_download_url.trim() : "";
    if (!isAllowedDownloadUrl(url)) return null;
    const rawSize = asset.size;
    const size = typeof rawSize === "number" && Number.isFinite(rawSize) && rawSize >= 0 ? Math.floor(rawSize) : 0;
    const contentType = typeof asset.content_type === "string" && asset.content_type.trim() ? asset.content_type.trim() : undefined;
    assets.push({ name, url, size, ...(contentType ? { contentType } : {}) });
  }

  const releaseName =
    typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 200) : `Pi Nook v${version}`;
  const notes =
    typeof raw.body === "string" ? raw.body.slice(0, MAX_RELEASE_NOTES_LENGTH) : "";
  const publishedAt =
    typeof raw.published_at === "string" && raw.published_at.trim() ? raw.published_at.trim() : null;
  const htmlUrl =
    typeof raw.html_url === "string" && isAllowedReleasePageUrl(raw.html_url)
      ? raw.html_url.trim()
      : GITHUB_RELEASES_PAGE_URL;
  return { version, tagName: raw.tag_name.trim(), releaseName, notes, publishedAt, htmlUrl, assets };
}

export function normalizePlatform(platform: unknown): UpdatePlatform | null {
  if (typeof platform !== "string") return null;
  const value = platform.trim().toLowerCase();
  if (value === "linux") return "linux";
  if (value === "darwin" || value === "mac" || value === "macos" || value === "osx") return "darwin";
  if (value === "win32" || value === "windows" || value === "win") return "win32";
  return null;
}

/** Normalize CPU architectures used in release asset names. */
export function normalizeArch(arch: unknown): "x64" | "arm64" | null {
  if (typeof arch !== "string") return null;
  const value = arch.trim().toLowerCase();
  if (value === "x64" || value === "x86_64" || value === "x86-64" || value === "amd64") return "x64";
  if (value === "arm64" || value === "aarch64") return "arm64";
  return null;
}

function archAliases(arch: unknown): string[] {
  const normalized = normalizeArch(arch);
  if (normalized === "x64") return ["x64", "x86_64", "x86-64", "amd64"];
  if (normalized === "arm64") return ["arm64", "aarch64"];
  return [];
}

function hasToken(name: string, token: string): boolean {
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(token.toLowerCase())}(?=$|[^a-z0-9])`, "i");
  return re.test(name);
}

function assetMatchesArch(name: string, arch: unknown): boolean {
  return archAliases(arch).some((alias) => hasToken(name, alias));
}

function assetIsUniversal(name: string): boolean {
  return hasToken(name, "universal");
}

function assetMatchesVersion(name: string, version: string): boolean {
  const re = new RegExp(`(?:^|[^0-9A-Za-z])v?${escapeRegExp(version)}(?=$|[^0-9A-Za-z])`, "i");
  return re.test(name);
}

function assetIsMac(name: string): boolean {
  return hasToken(name, "mac") || hasToken(name, "macos") || hasToken(name, "darwin") || hasToken(name, "osx");
}

function assetIsAppImage(name: string): boolean {
  return /\.appimage$/i.test(name);
}

function assetIsDeb(name: string): boolean {
  return /\.deb$/i.test(name);
}

function assetIsRpm(name: string): boolean {
  return /\.rpm$/i.test(name);
}

function assetIsExe(name: string): boolean {
  return /\.exe$/i.test(name);
}

function assetIsZip(name: string): boolean {
  return /\.zip$/i.test(name);
}

function assetIsDmg(name: string): boolean {
  return /\.dmg$/i.test(name);
}

function manualSelection(reason: string, asset: ReleaseAsset | null = null, installKind: UpdateInstallKind = "manual"): AssetSelection {
  return { asset, installKind, canAutoInstall: false, manualRequired: true, reason };
}

/**
 * Pick the best release asset for the running platform/architecture/build.
 * Auto-install is only promised for Linux AppImage, Windows NSIS and macOS zip;
 * other formats return `manualRequired` with a release-page fallback.
 */
export function selectReleaseAsset(release: ReleaseInfo, options: AssetSelectionOptions): AssetSelection {
  const platform = normalizePlatform(options?.platform);
  if (!platform) return manualSelection(`Unsupported platform: ${String(options?.platform)}`);
  const arch = normalizeArch(options?.arch);
  if (!arch) return manualSelection(`Unsupported architecture: ${String(options?.arch)}`);

  const versioned = release.assets.filter(
    (asset) => assetMatchesVersion(asset.name, release.version) && isSafeAssetFilename(asset.name) && isAllowedDownloadUrl(asset.url),
  );

  if (platform === "linux") {
    const appImageMode =
      String(options.installKind || "").toLowerCase() === "appimage" || Boolean(options.appImagePath);
    const matching = versioned.filter((asset) => assetMatchesArch(asset.name, arch));
    if (appImageMode) {
      const appImage = matching.find((asset) => assetIsAppImage(asset.name));
      if (appImage) {
        return { asset: appImage, installKind: "appimage", canAutoInstall: true, manualRequired: false, reason: null };
      }
      const deb = matching.find((asset) => assetIsDeb(asset.name));
      const rpm = matching.find((asset) => assetIsRpm(asset.name));
      const fallback = deb || rpm;
      return manualSelection(
        fallback
          ? "No AppImage asset matches this architecture; download the Linux package manually."
          : `No Linux asset matches version ${release.version} and architecture ${arch}.`,
        fallback || null,
        fallback ? (deb ? "deb" : "rpm") : "manual",
      );
    }
    const kindHint = String(options.installKind || "").toLowerCase();
    const deb = matching.find((asset) => assetIsDeb(asset.name));
    const rpm = matching.find((asset) => assetIsRpm(asset.name));
    const preferred = kindHint === "rpm" ? rpm || deb : deb || rpm;
    if (preferred) {
      return manualSelection(
        "Linux package builds (deb/rpm) need manual installation; use the AppImage build for in-app updates.",
        preferred,
        preferred === deb ? "deb" : "rpm",
      );
    }
    return manualSelection(`No Linux asset matches version ${release.version} and architecture ${arch}.`);
  }

  if (platform === "win32") {
    const matching = versioned.filter((asset) => assetMatchesArch(asset.name, arch));
    const exe = matching.find((asset) => assetIsExe(asset.name));
    if (exe) {
      return { asset: exe, installKind: "nsis", canAutoInstall: true, manualRequired: false, reason: null };
    }
    const zip = matching.find((asset) => assetIsZip(asset.name) && !assetIsMac(asset.name));
    if (zip) {
      return manualSelection(
        "Portable Windows zip builds need manual replacement; no NSIS installer asset was published.",
        zip,
        "win-zip",
      );
    }
    return manualSelection(`No Windows asset matches version ${release.version} and architecture ${arch}.`);
  }

  // macOS
  const exact = versioned.filter((asset) => assetMatchesArch(asset.name, arch) || assetIsUniversal(asset.name));
  const exactArch = exact.filter((asset) => assetMatchesArch(asset.name, arch));
  const ordered = [...exactArch, ...exact.filter((asset) => !assetMatchesArch(asset.name, arch))];
  const macAssets = ordered.filter((asset) => assetIsMac(asset.name) || assetIsDmg(asset.name));
  const zip = macAssets.find((asset) => assetIsZip(asset.name));
  if (zip) {
    return { asset: zip, installKind: "mac-zip", canAutoInstall: true, manualRequired: false, reason: null };
  }
  const dmg = macAssets.find((asset) => assetIsDmg(asset.name));
  if (dmg) {
    return manualSelection(
      "DMG images need manual installation; no macOS zip bundle asset was published.",
      dmg,
      "dmg",
    );
  }
  return manualSelection(`No macOS asset matches version ${release.version} and architecture ${arch}.`);
}

/**
 * Parse `SHA256SUMS.txt` (`<64-hex>  <filename>`). Invalid lines and unsafe
 * filenames are ignored; filenames are stored as basenames only.
 */
export function parseSha256Sums(text: unknown): Record<string, string> {
  const sums: Record<string, string> = {};
  if (typeof text !== "string") return sums;
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const filename = sanitizeAssetFilename(match[2].trim());
    if (!filename) continue;
    sums[filename] = hash;
  }
  return sums;
}

export function formatBytes(bytes: unknown): string {
  const value = typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let scaled = value / 1024;
  let index = 0;
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return `${scaled.toFixed(digits)} ${units[index]}`;
}

export function progressPercent(downloadedBytes: number, totalBytes: number): number {
  if (!Number.isFinite(downloadedBytes) || downloadedBytes <= 0) return 0;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((downloadedBytes / totalBytes) * 100)));
}

export function isUpdateInProgress(status: UpdateStatus | string | null | undefined): boolean {
  return status === "checking" || status === "downloading" || status === "verifying" || status === "installing";
}

const RETRYABLE_DOWNLOAD_ERROR_CODES = new Set<string>([
  UPDATE_ERROR_CODES.CHECKSUM_MISMATCH,
  UPDATE_ERROR_CODES.CHECKSUM_MISSING,
  UPDATE_ERROR_CODES.CHECKSUM_TOO_LARGE,
  UPDATE_ERROR_CODES.DOWNLOAD_FAILED,
  UPDATE_ERROR_CODES.ASSET_TOO_LARGE,
  UPDATE_ERROR_CODES.NETWORK,
  UPDATE_ERROR_CODES.TIMEOUT,
  UPDATE_ERROR_CODES.HTTP,
  UPDATE_ERROR_CODES.RATE_LIMIT,
]);

/** True when a failed download can be retried with the existing explicit download action. */
export function isRetryableDownloadError(code: unknown): boolean {
  return typeof code === "string" && RETRYABLE_DOWNLOAD_ERROR_CODES.has(code);
}

/** True when an install failure kept the verified staged artifact for an explicit retry. */
export function isRetryableInstallError(code: unknown): boolean {
  return code === UPDATE_ERROR_CODES.INSTALL_FAILED;
}

const TRANSIENT_CHECK_ERROR_CODES = new Set<string>([
  UPDATE_ERROR_CODES.NETWORK,
  UPDATE_ERROR_CODES.TIMEOUT,
  UPDATE_ERROR_CODES.RATE_LIMIT,
  UPDATE_ERROR_CODES.HTTP,
]);

/** True when a failed release check should keep the last known release metadata. */
export function isTransientCheckError(code: unknown): boolean {
  return typeof code === "string" && TRANSIENT_CHECK_ERROR_CODES.has(code);
}

export function createInitialUpdateState(overrides: Partial<UpdateState> = {}): UpdateState {
  const base: UpdateState = {
    status: "idle",
    currentVersion: "0.0.0",
    latestVersion: null,
    releaseName: null,
    notes: null,
    publishedAt: null,
    htmlUrl: null,
    releasePageUrl: GITHUB_RELEASES_PAGE_URL,
    assetName: null,
    assetSize: null,
    downloadedBytes: 0,
    progress: 0,
    errorCode: null,
    errorMessage: null,
    canAutoInstall: false,
    manualRequired: false,
    installKind: null,
    platform: "linux",
    arch: "x64",
    checkedAt: null,
  };
  return { ...base, ...overrides };
}

/**
 * Launch updater auto-check is opt-in: the Settings toggle
 * (`prefs.updates.autoCheck === true`) or `PI_NOOK_UPDATER_AUTOCHECK=1`.
 * `PI_NOOK_UPDATER_AUTOCHECK=0` is a hard off; headless evals never hit the
 * network unless a loopback mock URL is configured (then they behave like a
 * normal user-enabled check).
 */
export function launchAutoCheckEnabled(input: {
  prefsAutoCheck?: boolean | null;
  envValue?: string | null;
  headlessEval?: boolean;
  mockBase?: string | null;
}): boolean {
  if (input.envValue === "0") return false;
  const headless = input.headlessEval === true;
  const mock = Boolean(input.mockBase);
  if (headless && !mock) return false;
  if (input.prefsAutoCheck === true || input.envValue === "1") return true;
  return headless && mock;
}
