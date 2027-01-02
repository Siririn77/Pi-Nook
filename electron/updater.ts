/**
 * updater — cross-platform in-app GitHub updater service.
 *
 * Pure Node (no Electron imports) so it can be unit-tested with injected
 * fetch/fs/spawn/app/shell dependencies. Electron wiring lives in `main.ts`.
 *
 * Safety model:
 *  - only allowlisted HTTPS GitHub hosts (manual redirects, max 3 hops);
 *  - fail closed if SHA256SUMS.txt is missing or the digest does not match;
 *  - never shell-interpolate asset names or URLs;
 *  - no automatic download/install without an explicit user action;
 *  - no automatic installation in dev / unpackaged runs.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  CHECKSUM_ASSET_NAME,
  CHECKSUM_MAX_BYTES,
  CHECK_TIMEOUT_MS,
  DOWNLOAD_BODY_IDLE_TIMEOUT_MS,
  DOWNLOAD_BODY_TOTAL_TIMEOUT_MS,
  DOWNLOAD_HEADERS_TIMEOUT_MS,
  GITHUB_API_LATEST_URL,
  GITHUB_RELEASES_PAGE_URL,
  MAX_DOWNLOAD_BYTES,
  MAX_REDIRECTS,
  RELEASE_PAYLOAD_MAX_BYTES,
  UPDATE_ERROR_CODES,
  compareVersions,
  createInitialUpdateState,
  formatBytes,
  isAllowedDownloadUrl,
  isAllowedReleasePageUrl,
  isRetryableDownloadError,
  isTransientCheckError,
  normalizePlatform,
  parseAllowedUrl,
  parseReleasePayload,
  parseSha256Sums,
  progressPercent,
  sanitizeAssetFilename,
  selectReleaseAsset,
  type AssetSelection,
  type ReleaseAsset,
  type ReleaseInfo,
  type UpdateInstallKind,
  type UpdateState,
  type UpdateStatus,
} from "../src/lib/updater-spec.ts";

export type FetchLike = (input: string, init?: any) => Promise<any>;

export interface UpdaterFileHandle {
  write(data: Uint8Array): Promise<any>;
  close(): Promise<void>;
}

export interface UpdaterFs {
  mkdir(path: string, options?: any): Promise<any>;
  readdir(path: string, options?: any): Promise<any>;
  rm(path: string, options?: any): Promise<void>;
  stat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean; size: number }>;
  chmod(path: string, mode: number): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  copyFile(src: string, dest: string): Promise<void>;
  writeFile(path: string, data: any, options?: any): Promise<void>;
  readFile(path: string, encoding?: any): Promise<any>;
  open(path: string, flags: string, mode?: number): Promise<UpdaterFileHandle>;
  access(path: string, mode?: number): Promise<void>;
}

export interface UpdaterChildLike {
  pid?: number;
  once?(event: string, listener: (...args: any[]) => void): unknown;
  on?(event: string, listener: (...args: any[]) => void): unknown;
  unref?(): void;
}

export type SpawnLike = (command: string, args: string[], options?: any) => UpdaterChildLike;

export interface UpdaterRelaunchOptions {
  execPath?: string;
  args?: string[];
}

export interface UpdaterAppLike {
  getVersion?(): string;
  isPackaged?: boolean;
  getAppPath?(): string;
  relaunch(options?: UpdaterRelaunchOptions): void;
  exit(code?: number): void;
  quit(): void;
}

export interface UpdaterShellLike {
  openExternal(url: string): Promise<unknown> | unknown;
}

export interface UpdaterDeps {
  fetchImpl?: FetchLike;
  fs?: UpdaterFs;
  spawnImpl?: SpawnLike;
  extractMacZip?: (zipPath: string, destDir: string) => Promise<void>;
  platform?: string;
  arch?: string;
  currentVersion?: string;
  isPackaged?: boolean;
  env?: NodeJS.ProcessEnv;
  argv?: string[];
  app?: UpdaterAppLike;
  shell?: UpdaterShellLike;
  appPath?: string;
  configDir?: string | (() => string);
  bodyIdleTimeoutMs?: number;
  bodyTotalTimeoutMs?: number;
  pid?: number;
  now?: () => number;
  onState?: (state: UpdateState) => void;
}

export class UpdaterError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "UpdaterError";
    this.code = code;
  }
}

class ManualFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManualFallbackError";
  }
}

interface PendingRelease {
  release: ReleaseInfo;
  selection: AssetSelection;
  asset: ReleaseAsset | null;
}

interface VerifiedAsset {
  asset: ReleaseAsset;
  path: string;
  release: ReleaseInfo;
  expectedHash: string;
  expectedSize: number;
}

interface DownloadAttempt {
  id: number;
  cancelled: boolean;
  abort: AbortController | null;
  /** Resolves once this attempt has fully settled (cleanup completed). */
  settled: Promise<void>;
  resolveSettled: () => void;
}

function createDownloadAttempt(id: number): DownloadAttempt {
  let resolveSettled: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  return { id, cancelled: false, abort: null, settled, resolveSettled };
}

interface Capability {
  canAutoInstall: boolean;
  installKind: UpdateInstallKind;
}

interface CheckSnapshot {
  state: UpdateState;
  pending: PendingRelease | null;
  verified: VerifiedAsset | null;
  capability: Capability;
}

interface RedirectFetchResult {
  response: any;
  finalUrl: string;
  signal: AbortSignal;
  clearHeaderTimer: () => void;
  armTimeout: (timeoutMs: number) => void;
  timeout: () => void;
  isTimedOut: () => boolean;
  dispose: () => void;
}

const WRITE_ACCESS_MODE = fsConstants?.W_OK ?? 2;
const DEFAULT_FS = fsPromises as unknown as UpdaterFs;
const MAC_HELPER_WAIT_TRIES = 300;
const RATE_LIMIT_FALLBACK_COOLDOWN_MS = 60_000;
const RATE_LIMIT_MAX_COOLDOWN_MS = 2 * 60 * 60_000;

let quittingForUpdate = false;

/**
 * True once an in-app update install has initiated app quit/relaunch.
 *
 * PLAT-05 main.ts wiring (must be added where BrowserWindows/contents are
 * created; main.ts is outside updater ownership):
 *
 *   import { isQuittingForUpdate } from "./updater.ts";
 *   app.on("web-contents-created", (_event, contents) => {
 *     contents.on("will-prevent-unload", (event) => {
 *       if (isQuittingForUpdate()) event.preventDefault();
 *     });
 *   });
 *
 * Calling event.preventDefault() on `will-prevent-unload` bypasses renderer
 * `beforeunload` handlers (e.g. dirty IDE tabs) so an update-initiated
 * `app.quit()` cannot hang on Windows/macOS/Linux.
 */
export function isQuittingForUpdate(): boolean {
  return quittingForUpdate;
}

/** Set/clear the quitting-for-update signal (exported for service/test wiring). */
export function setQuittingForUpdate(value: boolean): void {
  quittingForUpdate = Boolean(value);
}

/** Static macOS helper: waits for the old PID (bounded), swaps the `.app` with rollback, then opens it. */
export const MAC_UPDATE_HELPER_SCRIPT = [
  'pid="$PI_NOOK_UPDATE_PID"',
  'target="$PI_NOOK_UPDATE_TARGET"',
  'source="$PI_NOOK_UPDATE_SOURCE"',
  'backup="$PI_NOOK_UPDATE_BACKUP"',
  'if [ -z "$pid" ] || [ -z "$target" ] || [ -z "$source" ] || [ -z "$backup" ]; then exit 2; fi',
  `tries=0`,
  `while kill -0 "$pid" 2>/dev/null; do`,
  `  tries=$((tries + 1))`,
  `  if [ "$tries" -ge ${MAC_HELPER_WAIT_TRIES} ]; then exit 3; fi`,
  '  sleep 0.2',
  'done',
  'rm -rf "$backup"',
  'if [ -e "$target" ]; then mv "$target" "$backup" || exit 1; fi',
  'if mv "$source" "$target"; then',
  "  rm -rf \"$backup\"",
  '  open "$target"',
  "else",
  '  rm -rf "$target" 2>/dev/null',
  '  if [ -e "$backup" ]; then mv "$backup" "$target"; fi',
  "  exit 1",
  "fi",
].join("\n");

export function isTranslocatedPath(target: string): boolean {
  return /\/AppTranslocation\//i.test(String(target || ""));
}

/** Resolve the enclosing `.app` bundle path from an app path or executable path. */
export function resolveMacAppBundlePath(appPathOrExec: string | null | undefined): string | null {
  if (!appPathOrExec || typeof appPathOrExec !== "string") return null;
  const resolved = path.resolve(appPathOrExec.trim());
  if (!resolved) return null;
  const parsed = path.parse(resolved);
  const segments = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  for (let i = segments.length; i > 0; i -= 1) {
    if (segments[i - 1].toLowerCase().endsWith(".app")) {
      return path.join(parsed.root, ...segments.slice(0, i));
    }
  }
  return null;
}

function defaultConfigRoot(platform: string, env: NodeJS.ProcessEnv): string {
  if (platform === "win32") {
    const appData = env.APPDATA && env.APPDATA.trim() ? env.APPDATA.trim() : path.join(homedir(), "AppData", "Roaming");
    return path.join(appData, "pi-nook");
  }
  if (platform === "darwin") {
    return path.join(homedir(), "Library", "Application Support", "pi-nook");
  }
  const xdg = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() ? env.XDG_CONFIG_HOME.trim() : path.join(homedir(), ".config");
  return path.join(xdg, "pi-nook");
}

function headerValue(response: any, name: string): string {
  try {
    if (response?.headers?.get) {
      const value = response.headers.get(name);
      if (value !== null && value !== undefined) return String(value);
    }
  } catch {
    // ignore malformed headers
  }
  return "";
}

function responseStatus(response: any): number {
  const status = Number(response?.status);
  return Number.isFinite(status) ? status : 0;
}

function responseOk(response: any): boolean {
  if (typeof response?.ok === "boolean") return response.ok;
  const status = responseStatus(response);
  return status >= 200 && status < 300;
}

function parseContentLength(response: any): number {
  const raw = headerValue(response, "content-length");
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function concatUint8(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function readBodyLimited(response: any, maxBytes: number, tooLargeCode: string, tooLargeMessage: string): Promise<string> {
  const declared = parseContentLength(response);
  if (declared > maxBytes) throw new UpdaterError(tooLargeCode, tooLargeMessage);
  if (response?.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel failure
          }
          throw new UpdaterError(tooLargeCode, tooLargeMessage);
        }
        chunks.push(chunk);
      }
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        // ignore
      }
    }
    return new TextDecoder().decode(concatUint8(chunks));
  }
  if (typeof response?.arrayBuffer === "function") {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new UpdaterError(tooLargeCode, tooLargeMessage);
    return new TextDecoder().decode(buffer);
  }
  const text = String((await response?.text?.()) ?? "");
  if (text.length > maxBytes) throw new UpdaterError(tooLargeCode, tooLargeMessage);
  return text;
}

async function writeAll(handle: UpdaterFileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const result = await handle.write(chunk.subarray(offset));
    const written =
      typeof result?.bytesWritten === "number" && result.bytesWritten > 0 ? result.bytesWritten : chunk.byteLength - offset;
    offset += written;
  }
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error || "Unknown error");
}

export class UpdaterService {
  private readonly opts: UpdaterDeps;
  private readonly fetchImpl: FetchLike;
  private readonly fs: UpdaterFs;
  private readonly spawnImpl: SpawnLike;
  private readonly extractMacZipImpl: (zipPath: string, destDir: string) => Promise<void>;
  private readonly app: UpdaterAppLike;
  private readonly shell?: UpdaterShellLike;
  private readonly env: NodeJS.ProcessEnv;
  private readonly relaunchArgs: string[];
  private readonly platformRaw: string;
  private readonly platform: string;
  private readonly arch: string;
  private readonly currentVersion: string;
  private readonly isPackaged: boolean;
  private readonly pid: number;
  private readonly now: () => number;
  private readonly configDirOption?: string | (() => string);
  private readonly bodyIdleTimeoutMs: number;
  private readonly bodyTotalTimeoutMs: number;
  private state: UpdateState;
  private pending: PendingRelease | null = null;
  private verified: VerifiedAsset | null = null;
  private capability: Capability = { canAutoInstall: false, installKind: "manual" };
  private currentDownload: DownloadAttempt | null = null;
  private downloadAttemptSeq = 0;
  /** In-flight install single-flight lock (set before async verification). */
  private installInFlight = false;
  /** Last successful GitHub release metadata + ETag for conditional checks. */
  private releaseCache: { etag: string; release: ReleaseInfo } | null = null;
  /** Unix-ms timestamp until which GitHub rate-limited requests are not retried. */
  private rateLimitResetAt: number | null = null;

  constructor(deps: UpdaterDeps = {}) {
    this.opts = deps;
    this.fetchImpl = deps.fetchImpl ?? ((globalThis as any).fetch as FetchLike);
    if (typeof this.fetchImpl !== "function") {
      throw new Error("UpdaterService requires a fetch implementation");
    }
    this.fs = deps.fs ?? DEFAULT_FS;
    this.spawnImpl = deps.spawnImpl ?? (nodeSpawn as unknown as SpawnLike);
    this.env = deps.env ?? process.env;
    this.relaunchArgs = Array.isArray(deps.argv)
      ? deps.argv.map((arg) => String(arg))
      : Array.isArray((process as any).argv)
        ? (process as any).argv.slice(1).map((arg: unknown) => String(arg))
        : [];
    this.platformRaw = String(deps.platform ?? process.platform);
    this.platform = normalizePlatform(this.platformRaw) ?? this.platformRaw;
    this.arch = String(deps.arch ?? process.arch);
    this.currentVersion = String(deps.currentVersion ?? deps.app?.getVersion?.() ?? "0.0.0");
    this.isPackaged = Boolean(deps.isPackaged ?? deps.app?.isPackaged ?? false);
    this.app = deps.app ?? {
      relaunch: () => {},
      exit: () => {},
      quit: () => {},
    };
    this.shell = deps.shell;
    this.pid = Number.isFinite(deps.pid) ? Number(deps.pid) : process.pid;
    this.now = deps.now ?? (() => Date.now());
    this.configDirOption = deps.configDir;
    this.bodyIdleTimeoutMs =
      typeof deps.bodyIdleTimeoutMs === "number" && Number.isFinite(deps.bodyIdleTimeoutMs) && deps.bodyIdleTimeoutMs > 0
        ? deps.bodyIdleTimeoutMs
        : DOWNLOAD_BODY_IDLE_TIMEOUT_MS;
    this.bodyTotalTimeoutMs =
      typeof deps.bodyTotalTimeoutMs === "number" && Number.isFinite(deps.bodyTotalTimeoutMs) && deps.bodyTotalTimeoutMs > 0
        ? deps.bodyTotalTimeoutMs
        : DOWNLOAD_BODY_TOTAL_TIMEOUT_MS;
    this.extractMacZipImpl =
      deps.extractMacZip ??
      ((zipPath, destDir) => this.runDittoExtraction(zipPath, destDir));
    this.state = createInitialUpdateState({
      status: "idle",
      currentVersion: this.currentVersion,
      platform: this.platform,
      arch: this.arch,
      releasePageUrl: GITHUB_RELEASES_PAGE_URL,
    });
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString();
  }

  private setState(patch: Partial<UpdateState>, notify = true): void {
    this.state = { ...this.state, ...patch };
    if (notify) {
      try {
        this.opts.onState?.(this.getState());
      } catch {
        // listeners must never break the updater
      }
    }
  }

  private configRoot(): string {
    const option = this.configDirOption;
    if (typeof option === "function") return path.resolve(String(option() || ""));
    if (typeof option === "string" && option.trim()) return path.resolve(option);
    return path.resolve(defaultConfigRoot(this.platform, this.env));
  }

  private updatesDir(): string {
    return path.join(this.configRoot(), "updates");
  }

  private getAppPath(): string | undefined {
    if (this.opts.appPath) return this.opts.appPath;
    try {
      const fromApp = this.app?.getAppPath?.();
      if (fromApp) return fromApp;
    } catch {
      // ignore
    }
    return (process as any).execPath;
  }

  private getAppImagePath(): string | null {
    const raw = typeof this.env.APPIMAGE === "string" ? this.env.APPIMAGE.trim() : "";
    if (!raw || !path.isAbsolute(raw)) return null;
    return raw;
  }

  private async isWritable(target: string): Promise<boolean> {
    try {
      await this.fs.access(target, WRITE_ACCESS_MODE);
      return true;
    } catch {
      return false;
    }
  }

  private async cleanupUpdatesDir(): Promise<void> {
    const dir = this.updatesDir();
    let entries: any[] = [];
    try {
      entries = await this.fs.readdir(dir);
    } catch {
      return;
    }
    for (const entry of entries || []) {
      const name = typeof entry === "string" ? entry : String(entry?.name ?? "");
      if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) continue;
      try {
        await this.fs.rm(path.join(dir, name), { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
  }

  private cancelActiveDownload(): void {
    const attempt = this.currentDownload;
    if (!attempt) return;
    attempt.cancelled = true;
    try {
      attempt.abort?.abort();
    } catch {
      // ignore
    }
  }

  /**
   * Recover crash-interrupted AppImage swaps: if the running AppImage file is
   * missing but a `.backup-<pid>` sibling exists, atomically restore the newest
   * backup. When the target exists, remove stale `.backup-*`/`.update-*`
   * siblings left by an interrupted swap. Best effort only.
   */
  private async recoverStrayAppImageFiles(): Promise<void> {
    const appImage = this.getAppImagePath();
    if (!appImage) return;
    const dir = path.dirname(appImage);
    const base = path.basename(appImage);
    let entries: any[] = [];
    try {
      entries = await this.fs.readdir(dir);
    } catch {
      return;
    }
    const names = (Array.isArray(entries) ? entries : []).map((entry) =>
      typeof entry === "string" ? entry : String(entry?.name ?? ""),
    );
    const backups = names
      .filter((name) => name.startsWith(`${base}.backup-`))
      .sort((a, b) => {
        const an = Number(a.slice(`${base}.backup-`.length));
        const bn = Number(b.slice(`${base}.backup-`.length));
        if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return bn - an;
        return b.localeCompare(a);
      });
    const temps = names.filter((name) => name.startsWith(`${base}.update-`));
    const targetIsPresent = async (): Promise<boolean> => {
      try {
        const stat = await this.fs.stat(appImage);
        return stat.isFile() || stat.isDirectory();
      } catch {
        return false;
      }
    };
    let targetPresent = await targetIsPresent();
    if (!targetPresent) {
      for (const backupName of backups) {
        const candidate = path.join(dir, backupName);
        try {
          const stat = await this.fs.stat(candidate);
          if (!stat.isFile() || stat.size <= 0) continue;
          await this.fs.rename(candidate, appImage);
          try {
            await this.fs.chmod(appImage, 0o755);
          } catch {
            // best effort mode restore
          }
          targetPresent = true;
          break;
        } catch {
          // try the next candidate backup
        }
      }
    }
    if (!targetPresent) return;
    for (const name of [...backups, ...temps]) {
      try {
        await this.fs.rm(path.join(dir, name), { force: true });
      } catch {
        // best effort stale sibling cleanup
      }
    }
  }

  /** Remove staged downloads. Skips while installing so the installer/helper can finish. */
  async cleanupStaging(options: { force?: boolean } = {}): Promise<void> {
    if (!options.force && (this.state.status === "installing" || this.installInFlight)) return;
    if (this.state.status === "downloading" || this.state.status === "verifying") {
      const active = this.currentDownload;
      this.cancelActiveDownload();
      if (active) {
        try {
          await active.settled;
        } catch {
          // ignore cleanup/settlement failures
        }
      }
    }
    await this.cleanupUpdatesDir();
    this.verified = null;
    if (!this.installInFlight && this.state.status !== "installing") {
      await this.recoverStrayAppImageFiles();
    }
  }

  private makeAbortError(): UpdaterError {
    return new UpdaterError(UPDATE_ERROR_CODES.TIMEOUT, "The GitHub request timed out.");
  }

  private async fetchWithRedirects(
    url: string,
    options: {
      timeoutMs: number;
      headers?: Record<string, string>;
      signal?: AbortSignal;
      maxRedirects?: number;
    },
  ): Promise<RedirectFetchResult> {
    const maxRedirects = Math.max(0, Math.min(MAX_REDIRECTS, options.maxRedirects ?? MAX_REDIRECTS));
    let current = String(url || "");
    if (!isAllowedDownloadUrl(current)) {
      throw new UpdaterError(
        UPDATE_ERROR_CODES.INVALID_URL,
        "Release URL is not an allowlisted HTTPS GitHub address.",
      );
    }
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const external = options.signal;
    const onExternalAbort = () => {
      try {
        controller.abort();
      } catch {
        // ignore
      }
    };
    if (external) {
      if (external.aborted) {
        throw new UpdaterError(UPDATE_ERROR_CODES.DOWNLOAD_CANCELLED, "The update was cancelled.");
      }
      external.addEventListener?.("abort", onExternalAbort, { once: true });
    }
    const clearHeaderTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const forceTimeout = () => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        // ignore
      }
    };
    const armTimeout = (timeoutMs: number) => {
      clearHeaderTimer();
      const delay = Number.isFinite(timeoutMs) ? Math.max(1, timeoutMs) : 1000;
      timer = setTimeout(forceTimeout, delay);
      (timer as any)?.unref?.();
    };
    const dispose = () => {
      clearHeaderTimer();
      if (external) {
        try {
          external.removeEventListener?.("abort", onExternalAbort);
        } catch {
          // ignore
        }
      }
    };
    armTimeout(Math.max(1000, options.timeoutMs));

    try {
      for (let hop = 0; hop <= maxRedirects; hop += 1) {
        let response: any;
        try {
          response = await this.fetchImpl(current, {
            method: "GET",
            redirect: "manual",
            headers: {
              "User-Agent": "Pi-Nook-Updater",
              Accept: "application/vnd.github+json",
              ...(options.headers || {}),
            },
            signal: controller.signal,
          });
        } catch (error) {
          if (timedOut) throw new UpdaterError(UPDATE_ERROR_CODES.TIMEOUT, "The GitHub request timed out.");
          if (external?.aborted) {
            throw new UpdaterError(UPDATE_ERROR_CODES.DOWNLOAD_CANCELLED, "The update was cancelled.");
          }
          if (error instanceof UpdaterError) throw error;
          throw new UpdaterError(
            UPDATE_ERROR_CODES.NETWORK,
            `Could not reach GitHub: ${errorMessageOf(error)}`,
          );
        }
        const status = responseStatus(response);
        if ([301, 302, 303, 307, 308].includes(status)) {
          const location = headerValue(response, "location").trim();
          if (!location) {
            throw new UpdaterError(UPDATE_ERROR_CODES.HTTP, `GitHub returned HTTP ${status} without a redirect location.`);
          }
          let next: string;
          try {
            next = new URL(location, current).toString();
          } catch {
            throw new UpdaterError(UPDATE_ERROR_CODES.INVALID_URL, "GitHub returned an invalid redirect URL.");
          }
          if (!isAllowedDownloadUrl(next)) {
            throw new UpdaterError(
              UPDATE_ERROR_CODES.INVALID_URL,
              "GitHub redirected to a host outside the updater allowlist.",
            );
          }
          if (hop >= maxRedirects) {
            throw new UpdaterError(UPDATE_ERROR_CODES.TOO_MANY_REDIRECTS, "Too many redirects while downloading the update.");
          }
          current = next;
          continue;
        }
        return {
          response,
          finalUrl: current,
          signal: controller.signal,
          clearHeaderTimer,
          armTimeout,
          timeout: forceTimeout,
          isTimedOut: () => timedOut,
          dispose,
        };
      }
      throw new UpdaterError(UPDATE_ERROR_CODES.TOO_MANY_REDIRECTS, "Too many redirects while downloading the update.");
    } catch (error) {
      dispose();
      throw error;
    }
  }

  private fail(code: string, message: string, patch: Partial<UpdateState> = {}): UpdateState {
    this.setState({
      status: "error",
      errorCode: code,
      errorMessage: message,
      downloadedBytes: 0,
      progress: 0,
      canAutoInstall: false,
      manualRequired: true,
      ...patch,
    });
    return this.getState();
  }

  private capabilityPatch(): Partial<UpdateState> {
    if (!this.pending) {
      return { canAutoInstall: false, manualRequired: true, installKind: null };
    }
    return {
      canAutoInstall: this.capability.canAutoInstall,
      manualRequired: !this.capability.canAutoInstall,
      installKind: this.capability.installKind,
    };
  }

  private recordRateLimitCooldown(resetHeader: string, retryAfterHeader: string): void {
    const nowMs = this.now();
    let until = 0;
    const resetSeconds = Number(String(resetHeader || "").trim());
    if (Number.isFinite(resetSeconds) && resetSeconds > 0) {
      const resetMs = Math.floor(resetSeconds * 1000);
      if (resetMs > nowMs) until = resetMs;
    }
    if (!until) {
      const retrySeconds = Number(String(retryAfterHeader || "").trim());
      if (Number.isFinite(retrySeconds) && retrySeconds > 0) until = nowMs + Math.floor(retrySeconds * 1000);
    }
    if (!until) until = nowMs + RATE_LIMIT_FALLBACK_COOLDOWN_MS;
    this.rateLimitResetAt = Math.min(until, nowMs + RATE_LIMIT_MAX_COOLDOWN_MS);
  }

  private checkError(code: string, message: string): UpdateState {
    this.pending = null;
    this.verified = null;
    this.capability = { canAutoInstall: false, installKind: "manual" };
    this.releaseCache = null;
    return this.fail(code, message, {
      checkedAt: this.isoNow(),
      latestVersion: null,
      releaseName: null,
      notes: null,
      publishedAt: null,
      htmlUrl: null,
      releasePageUrl: GITHUB_RELEASES_PAGE_URL,
      assetName: null,
      assetSize: null,
      installKind: null,
    });
  }

  private transientCheckError(code: string, message: string, previous: CheckSnapshot): UpdateState {
    this.pending = previous.pending;
    this.verified = previous.verified;
    this.capability = { ...previous.capability };
    const cached = this.releaseCache?.release;
    const prev = previous.state;
    const keepReady = prev.status === "ready" && Boolean(previous.verified) && Boolean(previous.pending);
    const metadataPatch: Partial<UpdateState> = {
      latestVersion: prev.latestVersion ?? cached?.version ?? null,
      releaseName: prev.releaseName ?? cached?.releaseName ?? null,
      notes: prev.notes ?? cached?.notes ?? null,
      publishedAt: prev.publishedAt ?? cached?.publishedAt ?? null,
      htmlUrl: prev.htmlUrl ?? cached?.htmlUrl ?? null,
      releasePageUrl: prev.releasePageUrl || cached?.htmlUrl || GITHUB_RELEASES_PAGE_URL,
      assetName: prev.assetName,
      assetSize: prev.assetSize,
      installKind: previous.pending ? this.capability.installKind : prev.installKind,
      checkedAt: this.isoNow(),
      errorCode: code,
      errorMessage: message,
    };
    if (keepReady) {
      this.setState({
        ...prev,
        ...metadataPatch,
        status: "ready",
        canAutoInstall: this.capability.canAutoInstall,
        manualRequired: !this.capability.canAutoInstall,
      });
      return this.getState();
    }
    this.setState({
      ...metadataPatch,
      status: "error",
      downloadedBytes: prev.downloadedBytes,
      progress: prev.progress,
      canAutoInstall: previous.pending ? this.capability.canAutoInstall : false,
      manualRequired: previous.pending ? !this.capability.canAutoInstall : prev.manualRequired,
    });
    return this.getState();
  }

  private async applyRelease(release: ReleaseInfo, checkedAt: string, previous: CheckSnapshot): Promise<UpdateState> {
    const comparison = compareVersions(release.version, this.currentVersion);
    if (comparison === null) {
      return this.checkError(
        UPDATE_ERROR_CODES.INVALID_VERSION,
        `Could not compare release version ${release.version} with current version ${this.currentVersion}.`,
      );
    }
    const basePatch: Partial<UpdateState> = {
      latestVersion: release.version,
      releaseName: release.releaseName,
      notes: release.notes,
      publishedAt: release.publishedAt,
      htmlUrl: release.htmlUrl,
      releasePageUrl: release.htmlUrl || GITHUB_RELEASES_PAGE_URL,
      checkedAt,
      errorCode: null,
      errorMessage: null,
      downloadedBytes: 0,
      progress: 0,
    };
    if (comparison <= 0) {
      this.pending = null;
      this.verified = null;
      this.capability = { canAutoInstall: false, installKind: "manual" };
      this.setState({
        ...basePatch,
        status: "up_to_date",
        assetName: null,
        assetSize: null,
        canAutoInstall: false,
        manualRequired: false,
        installKind: null,
      });
      return this.getState();
    }

    const selection = selectReleaseAsset(release, {
      platform: this.platform,
      arch: this.arch,
      installKind: this.platform === "linux" && this.getAppImagePath() ? "appimage" : null,
      appImagePath: this.platform === "linux" ? this.getAppImagePath() : null,
    });
    const appImagePath = this.platform === "linux" ? this.getAppImagePath() : null;
    let canAutoInstall = Boolean(selection.canAutoInstall && this.isPackaged);
    if (selection.canAutoInstall && this.isPackaged) {
      if (this.platform === "linux") {
        if (!appImagePath || !(await this.isWritable(appImagePath)) || !(await this.isWritable(path.dirname(appImagePath)))) {
          canAutoInstall = false;
        }
      } else if (this.platform === "darwin") {
        const appBundle = resolveMacAppBundlePath(this.getAppPath());
        if (!appBundle || isTranslocatedPath(appBundle) || !(await this.isWritable(path.dirname(appBundle)))) {
          canAutoInstall = false;
        }
      } else if (this.platform !== "win32") {
        canAutoInstall = false;
      }
    }
    const previousVerified = previous.verified;
    const previousPending = previous.pending;
    const keepVerified = Boolean(
      previous.state.status === "ready" &&
        previousVerified &&
        previousPending &&
        selection.asset &&
        previousPending.release.version === release.version &&
        previousVerified.asset.name === selection.asset.name,
    );
    this.pending = { release, selection, asset: selection.asset };
    this.capability = {
      canAutoInstall,
      installKind: selection.installKind,
    };
    if (keepVerified && previousVerified && selection.asset) {
      this.verified = { ...previousVerified, asset: selection.asset, release };
      this.setState({
        ...basePatch,
        status: "ready",
        assetName: selection.asset.name,
        assetSize: selection.asset.size,
        downloadedBytes: previousVerified.expectedSize,
        progress: 100,
        canAutoInstall,
        manualRequired: !canAutoInstall,
        installKind: selection.installKind,
      });
      return this.getState();
    }
    this.verified = null;
    this.setState({
      ...basePatch,
      status: "available",
      assetName: selection.asset?.name ?? null,
      assetSize: selection.asset ? selection.asset.size : null,
      canAutoInstall,
      manualRequired: !canAutoInstall,
      installKind: selection.installKind,
    });
    return this.getState();
  }

  /** Check GitHub for the latest published release. Never downloads anything. */
  async check(): Promise<UpdateState> {
    if (
      this.state.status === "checking" ||
      this.state.status === "downloading" ||
      this.state.status === "verifying" ||
      this.state.status === "installing" ||
      this.installInFlight
    ) {
      return this.getState();
    }
    const previous: CheckSnapshot = {
      state: { ...this.state },
      pending: this.pending,
      verified: this.verified,
      capability: { ...this.capability },
    };
    if (this.rateLimitResetAt !== null) {
      if (this.now() < this.rateLimitResetAt) {
        return this.transientCheckError(
          UPDATE_ERROR_CODES.RATE_LIMIT,
          "GitHub API rate limit reached. Try again later.",
          previous,
        );
      }
      this.rateLimitResetAt = null;
    }
    this.setState({
      status: "checking",
      downloadedBytes: 0,
      progress: 0,
      errorCode: null,
      errorMessage: null,
      canAutoInstall: false,
      manualRequired: false,
      installKind: null,
    });

    let fetchResult: RedirectFetchResult | null = null;
    try {
      const headers: Record<string, string> = {};
      if (this.releaseCache?.etag) headers["If-None-Match"] = this.releaseCache.etag;
      fetchResult = await this.fetchWithRedirects(GITHUB_API_LATEST_URL, {
        timeoutMs: CHECK_TIMEOUT_MS,
        headers,
      });
      const response = fetchResult.response;
      const status = responseStatus(response);
      if (status === 404) {
        return this.checkError(
          UPDATE_ERROR_CODES.NO_RELEASE,
          "No published release yet. The latest release may still be a draft.",
        );
      }
      if (status === 304) {
        if (!this.releaseCache?.release) {
          return this.checkError(
            UPDATE_ERROR_CODES.INVALID_RELEASE,
            "GitHub returned 304 Not Modified without cached release metadata.",
          );
        }
        const nextEtag = headerValue(response, "etag").trim();
        if (nextEtag) this.releaseCache = { etag: nextEtag, release: this.releaseCache.release };
        return await this.applyRelease(this.releaseCache.release, this.isoNow(), previous);
      }
      if (status === 429 || status === 403) {
        let body = "";
        try {
          body = await readBodyLimited(response, 8192, UPDATE_ERROR_CODES.INVALID_RELEASE, "GitHub response is too large.");
        } catch {
          body = "";
        }
        const remaining = headerValue(response, "x-ratelimit-remaining").trim();
        if (status === 429 || remaining === "0" || /rate limit/i.test(body)) {
          this.recordRateLimitCooldown(
            headerValue(response, "x-ratelimit-reset"),
            headerValue(response, "retry-after"),
          );
          return this.transientCheckError(
            UPDATE_ERROR_CODES.RATE_LIMIT,
            "GitHub API rate limit reached. Try again later.",
            previous,
          );
        }
        return this.transientCheckError(
          UPDATE_ERROR_CODES.HTTP,
          `GitHub API request failed with HTTP ${status}.`,
          previous,
        );
      }
      if (!responseOk(response)) {
        return this.transientCheckError(
          UPDATE_ERROR_CODES.HTTP,
          `GitHub API request failed with HTTP ${status || "unknown"}.`,
          previous,
        );
      }
      const text = await readBodyLimited(
        response,
        RELEASE_PAYLOAD_MAX_BYTES,
        UPDATE_ERROR_CODES.INVALID_RELEASE,
        "The GitHub release payload is unexpectedly large.",
      );
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        return this.checkError(UPDATE_ERROR_CODES.INVALID_RELEASE, "GitHub returned an invalid release payload.");
      }
      const release = parseReleasePayload(payload);
      if (!release) {
        return this.checkError(
          UPDATE_ERROR_CODES.INVALID_RELEASE,
          "The latest GitHub release is a draft, prerelease, or has invalid assets.",
        );
      }
      this.rateLimitResetAt = null;
      const etag = headerValue(response, "etag").trim();
      this.releaseCache = etag ? { etag, release } : null;
      return await this.applyRelease(release, this.isoNow(), previous);
    } catch (error) {
      if (error instanceof UpdaterError) {
        if (isTransientCheckError(error.code)) {
          return this.transientCheckError(error.code, error.message, previous);
        }
        return this.checkError(error.code, error.message);
      }
      return this.transientCheckError(
        UPDATE_ERROR_CODES.NETWORK,
        `Could not check for updates: ${errorMessageOf(error)}`,
        previous,
      );
    } finally {
      fetchResult?.dispose();
    }
  }

  /** Download + verify the selected asset for the pending release. */
  async download(): Promise<UpdateState> {
    if (
      this.state.status === "downloading" ||
      this.state.status === "verifying" ||
      this.state.status === "installing" ||
      this.state.status === "ready" ||
      this.installInFlight
    ) {
      return this.getState();
    }
    const pending = this.pending;
    if (!pending || !pending.asset) {
      return this.fail(
        UPDATE_ERROR_CODES.NOT_READY,
        "No downloadable update is selected. Check for updates first.",
        this.capabilityPatch(),
      );
    }
    if (this.state.status !== "available" && this.state.status !== "error") {
      return this.getState();
    }
    const asset = pending.asset;
    const release = pending.release;
    const assetName = sanitizeAssetFilename(asset.name);
    if (!assetName || !isAllowedDownloadUrl(asset.url)) {
      return this.fail(UPDATE_ERROR_CODES.INVALID_ASSET, "The selected release asset is invalid.", this.capabilityPatch());
    }
    if (asset.size > MAX_DOWNLOAD_BYTES) {
      return this.fail(
        UPDATE_ERROR_CODES.ASSET_TOO_LARGE,
        `The update asset is larger than the ${formatBytes(MAX_DOWNLOAD_BYTES)} download limit.`,
        this.capabilityPatch(),
      );
    }
    // Serialize against a cancelled-but-still-settling previous attempt so its
    // cleanup can never delete this attempt's unique temp file.
    const previousAttempt = this.currentDownload;
    const attempt = createDownloadAttempt(++this.downloadAttemptSeq);
    this.currentDownload = attempt;
    this.verified = null;
    this.setState({
      status: "downloading",
      errorCode: null,
      errorMessage: null,
      downloadedBytes: 0,
      progress: 0,
      canAutoInstall: this.capability.canAutoInstall,
      manualRequired: !this.capability.canAutoInstall,
      installKind: this.capability.installKind,
    });

    const updatesDir = this.updatesDir();
    const tempPath = path.join(updatesDir, `${assetName}.${this.pid}.${attempt.id}.part`);
    const settleCancelled = (): UpdateState => {
      if (this.currentDownload === attempt && this.state.status !== "available") {
        this.setState({
          status: this.pending ? "available" : "idle",
          downloadedBytes: 0,
          progress: 0,
          errorCode: null,
          errorMessage: null,
          canAutoInstall: this.pending ? this.capability.canAutoInstall : false,
          manualRequired: this.pending ? !this.capability.canAutoInstall : false,
          installKind: this.pending ? this.capability.installKind : null,
        });
      }
      return this.getState();
    };
    let fetchResult: RedirectFetchResult | null = null;
    let handle: UpdaterFileHandle | null = null;
    const downloadAbort = new AbortController();
    let abortController: AbortController | null = downloadAbort;
    attempt.abort = downloadAbort;
    let clearBodyTimers: (() => void) | null = null;

    try {
      if (previousAttempt) {
        try {
          await previousAttempt.settled;
        } catch {
          // previous attempt settlement must not fail the new attempt
        }
        if (attempt.cancelled) return settleCancelled();
      }

      // 1. Resolve the published checksum before touching the network for the binary.
      const checksumAsset = release.assets.find(
        (candidate) => candidate.name === CHECKSUM_ASSET_NAME || candidate.name.toLowerCase() === "sha256sums.txt",
      );
      if (!checksumAsset) {
        return this.fail(
          UPDATE_ERROR_CODES.CHECKSUM_MISSING,
          "The release does not include SHA256SUMS.txt; the update was stopped.",
          this.capabilityPatch(),
        );
      }
      fetchResult = await this.fetchWithRedirects(checksumAsset.url, {
        timeoutMs: CHECK_TIMEOUT_MS,
        signal: downloadAbort.signal,
      });
      if (!responseOk(fetchResult.response)) {
        return this.fail(
          UPDATE_ERROR_CODES.CHECKSUM_MISSING,
          `Could not fetch SHA256SUMS.txt (HTTP ${responseStatus(fetchResult.response) || "unknown"}).`,
          this.capabilityPatch(),
        );
      }
      const checksumText = await readBodyLimited(
        fetchResult.response,
        CHECKSUM_MAX_BYTES,
        UPDATE_ERROR_CODES.CHECKSUM_TOO_LARGE,
        "SHA256SUMS.txt is unexpectedly large.",
      );
      fetchResult.dispose();
      fetchResult = null;
      if (attempt.cancelled) return settleCancelled();
      const checksums = parseSha256Sums(checksumText);
      const expectedHash = checksums[assetName];
      if (!expectedHash) {
        return this.fail(
          UPDATE_ERROR_CODES.CHECKSUM_MISSING,
          `No SHA-256 checksum was published for ${assetName}; the update was stopped.`,
          this.capabilityPatch(),
        );
      }

      // 2. Prepare private staging directory/file.
      await this.cleanupUpdatesDir();
      await this.fs.mkdir(updatesDir, { recursive: true, mode: 0o700 });
      try {
        await this.fs.chmod(updatesDir, 0o700);
      } catch {
        // best effort on filesystems without POSIX modes
      }
      try {
        await this.fs.rm(tempPath, { force: true });
      } catch {
        // ignore
      }
      if (attempt.cancelled) return settleCancelled();
      handle = await this.fs.open(tempPath, "wx", 0o600);

      fetchResult = await this.fetchWithRedirects(asset.url, {
        timeoutMs: DOWNLOAD_HEADERS_TIMEOUT_MS,
        signal: downloadAbort.signal,
      });
      const assetFetch = fetchResult;
      const response = assetFetch.response;
      if (!responseOk(response)) {
        throw new UpdaterError(
          UPDATE_ERROR_CODES.DOWNLOAD_FAILED,
          `Update download failed with HTTP ${responseStatus(response) || "unknown"}.`,
        );
      }
      const contentLength = parseContentLength(response);
      if (contentLength > MAX_DOWNLOAD_BYTES) {
        throw new UpdaterError(
          UPDATE_ERROR_CODES.ASSET_TOO_LARGE,
          `The update download exceeds the ${formatBytes(MAX_DOWNLOAD_BYTES)} limit.`,
        );
      }

      // Keep both an idle timeout (reset per received chunk/hop) and an
      // overall body deadline active after the response headers arrive.
      const abortRejection = new Promise<never>((_, reject) => {
        const signal = assetFetch.signal;
        const onAbort = () => {
          if (attempt.cancelled) {
            reject(new UpdaterError(UPDATE_ERROR_CODES.DOWNLOAD_CANCELLED, "The update was cancelled."));
          } else {
            reject(new UpdaterError(UPDATE_ERROR_CODES.TIMEOUT, "The update download timed out."));
          }
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
      abortRejection.catch(() => {});
      let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
      const armBodyIdleTimer = () => assetFetch.armTimeout(this.bodyIdleTimeoutMs);
      deadlineTimer = setTimeout(() => assetFetch.timeout(), Math.max(1, this.bodyTotalTimeoutMs));
      (deadlineTimer as any)?.unref?.();
      clearBodyTimers = () => {
        if (deadlineTimer) {
          clearTimeout(deadlineTimer);
          deadlineTimer = null;
        }
      };
      armBodyIdleTimer();
      const readWithAbort = (promise: Promise<any>) => Promise.race([promise, abortRejection]);

      const hash = createHash("sha256");
      let downloaded = 0;
      const expectedSize = asset.size > 0 ? asset.size : contentLength;
      let lastNotify = this.now();
      const reportProgress = (force = false) => {
        if (this.currentDownload !== attempt) return;
        this.state = {
          ...this.state,
          downloadedBytes: downloaded,
          progress: expectedSize > 0 ? progressPercent(downloaded, expectedSize) : 0,
        };
        if (force || this.now() - lastNotify >= 100) {
          lastNotify = this.now();
          this.setState({});
        }
      };

      if (response?.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        try {
          for (;;) {
            if (attempt.cancelled) {
              try {
                await reader.cancel();
              } catch {
                // ignore
              }
              throw new UpdaterError(UPDATE_ERROR_CODES.DOWNLOAD_CANCELLED, "The update was cancelled.");
            }
            armBodyIdleTimer();
            const { done, value } = await readWithAbort(reader.read());
            if (done) break;
            if (!value || !value.byteLength) continue;
            armBodyIdleTimer();
            const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
            downloaded += chunk.byteLength;
            if (downloaded > MAX_DOWNLOAD_BYTES) {
              try {
                await reader.cancel();
              } catch {
                // ignore
              }
              throw new UpdaterError(
                UPDATE_ERROR_CODES.ASSET_TOO_LARGE,
                `The update download exceeds the ${formatBytes(MAX_DOWNLOAD_BYTES)} limit.`,
              );
            }
            hash.update(chunk);
            await writeAll(handle, chunk);
            reportProgress();
            armBodyIdleTimer();
          }
        } finally {
          try {
            reader.releaseLock?.();
          } catch {
            // ignore
          }
        }
      } else if (typeof response?.arrayBuffer === "function") {
        const buffer = new Uint8Array(await readWithAbort(response.arrayBuffer()));
        if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
          throw new UpdaterError(
            UPDATE_ERROR_CODES.ASSET_TOO_LARGE,
            `The update download exceeds the ${formatBytes(MAX_DOWNLOAD_BYTES)} limit.`,
          );
        }
        downloaded = buffer.byteLength;
        hash.update(buffer);
        await writeAll(handle, buffer);
        reportProgress(true);
      } else {
        const text = String((await readWithAbort(response?.text?.() ?? Promise.resolve(""))) ?? "");
        const buffer = new TextEncoder().encode(text);
        if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
          throw new UpdaterError(
            UPDATE_ERROR_CODES.ASSET_TOO_LARGE,
            `The update download exceeds the ${formatBytes(MAX_DOWNLOAD_BYTES)} limit.`,
          );
        }
        downloaded = buffer.byteLength;
        hash.update(buffer);
        await writeAll(handle, buffer);
        reportProgress(true);
      }

      clearBodyTimers();
      fetchResult?.clearHeaderTimer();
      await handle.close().catch(() => {});
      handle = null;
      if (attempt.cancelled) {
        throw new UpdaterError(UPDATE_ERROR_CODES.DOWNLOAD_CANCELLED, "The update was cancelled.");
      }

      this.setState({
        status: "verifying",
        downloadedBytes: downloaded,
        progress: 100,
        errorCode: null,
        errorMessage: null,
      });
      const digest = hash.digest("hex");
      if (digest !== expectedHash) {
        try {
          await this.fs.rm(tempPath, { force: true });
        } catch {
          // ignore
        }
        if (this.currentDownload !== attempt) return this.getState();
        return this.fail(
          UPDATE_ERROR_CODES.CHECKSUM_MISMATCH,
          `SHA-256 checksum mismatch for ${assetName}. The update was not installed.`,
          this.capabilityPatch(),
        );
      }
      if (attempt.cancelled) {
        throw new UpdaterError(UPDATE_ERROR_CODES.DOWNLOAD_CANCELLED, "The update was cancelled.");
      }
      const finalPath = path.join(updatesDir, assetName);
      try {
        await this.fs.rm(finalPath, { force: true });
      } catch {
        // ignore
      }
      if (attempt.cancelled) return settleCancelled();
      await this.fs.rename(tempPath, finalPath);
      try {
        await this.fs.chmod(finalPath, 0o600);
      } catch {
        // best effort
      }
      // Cancellation is terminal for this attempt even if it lands during finalize.
      if (attempt.cancelled) {
        try {
          await this.fs.rm(finalPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
        this.verified = null;
        return settleCancelled();
      }
      if (this.currentDownload !== attempt) return this.getState();
      this.verified = { asset, path: finalPath, release, expectedHash, expectedSize: downloaded };
      this.setState({
        status: "ready",
        assetName,
        assetSize: asset.size > 0 ? asset.size : downloaded,
        downloadedBytes: downloaded,
        progress: 100,
        errorCode: null,
        errorMessage: null,
        canAutoInstall: this.capability.canAutoInstall,
        manualRequired: !this.capability.canAutoInstall,
        installKind: this.capability.installKind,
      });
      return this.getState();
    } catch (error) {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // ignore
        }
        handle = null;
      }
      try {
        await this.fs.rm(tempPath, { force: true });
      } catch {
        // ignore
      }
      // A newer download owns the state now; never clobber its status.
      if (this.currentDownload !== attempt) return this.getState();
      if (attempt.cancelled || (error instanceof UpdaterError && error.code === UPDATE_ERROR_CODES.DOWNLOAD_CANCELLED)) {
        return settleCancelled();
      }
      if (error instanceof UpdaterError) {
        return this.fail(error.code, error.message, this.capabilityPatch());
      }
      if (fetchResult?.isTimedOut()) {
        return this.fail(
          UPDATE_ERROR_CODES.TIMEOUT,
          "The update download timed out.",
          this.capabilityPatch(),
        );
      }
      return this.fail(
        UPDATE_ERROR_CODES.DOWNLOAD_FAILED,
        `Update download failed: ${errorMessageOf(error)}`,
        this.capabilityPatch(),
      );
    } finally {
      clearBodyTimers?.();
      fetchResult?.dispose();
      if (attempt.abort === abortController) attempt.abort = null;
      if (this.currentDownload === attempt) this.currentDownload = null;
      attempt.resolveSettled();
    }
  }

  /** Cancel an in-flight download and return to the `available` state. */
  cancel(): UpdateState {
    if (this.state.status !== "downloading" && this.state.status !== "verifying") {
      return this.getState();
    }
    this.cancelActiveDownload();
    this.setState({
      status: this.pending ? "available" : "idle",
      downloadedBytes: 0,
      progress: 0,
      errorCode: null,
      errorMessage: null,
      canAutoInstall: this.pending ? this.capability.canAutoInstall : false,
      manualRequired: this.pending ? !this.capability.canAutoInstall : false,
      installKind: this.pending ? this.capability.installKind : null,
    });
    return this.getState();
  }

  private async manualFallback(message: string, openPage = true): Promise<UpdateState> {
    this.capability = { canAutoInstall: false, installKind: this.capability.installKind };
    this.setState({
      status: "error",
      errorCode: UPDATE_ERROR_CODES.MANUAL_INSTALL,
      errorMessage: message,
      manualRequired: true,
      canAutoInstall: false,
    });
    if (openPage) {
      try {
        await this.openReleasePage();
      } catch {
        // best effort
      }
    }
    return this.getState();
  }

  /** Re-open the staged artifact and stream-hash it before any install dispatch. */
  private async verifyStagedArtifact(verified: VerifiedAsset): Promise<void> {
    const mismatchMessage = "The staged update failed its pre-install SHA-256 verification.";
    let handle: UpdaterFileHandle | null = null;
    let digest = "";
    let bytesRead = 0;
    try {
      const stat = await this.fs.stat(verified.path);
      if (!stat.isFile() || stat.size <= 0 || (verified.expectedSize > 0 && stat.size !== verified.expectedSize)) {
        throw new UpdaterError(UPDATE_ERROR_CODES.CHECKSUM_MISMATCH, mismatchMessage);
      }
      handle = await this.fs.open(verified.path, "r");
      const hash = createHash("sha256");
      const buffer = new Uint8Array(64 * 1024);
      if (typeof (handle as any).read === "function") {
        for (;;) {
          const result = await (handle as any).read(buffer, 0, buffer.length, null);
          const read = Number(result?.bytesRead ?? 0);
          if (!Number.isFinite(read) || read <= 0) break;
          bytesRead += read;
          hash.update(read === buffer.length ? buffer : buffer.subarray(0, read));
        }
      } else {
        const raw = await this.fs.readFile(verified.path);
        const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw ?? []);
        bytesRead = bytes.byteLength;
        hash.update(bytes);
      }
      digest = hash.digest("hex");
    } catch (error) {
      if (error instanceof UpdaterError) throw error;
      throw new UpdaterError(UPDATE_ERROR_CODES.CHECKSUM_MISMATCH, mismatchMessage);
    } finally {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // ignore close failure
        }
      }
    }
    if (bytesRead <= 0 || digest !== verified.expectedHash) {
      throw new UpdaterError(UPDATE_ERROR_CODES.CHECKSUM_MISMATCH, mismatchMessage);
    }
  }

  /** Install the verified update using the platform-specific safe path. */
  async install(): Promise<UpdateState> {
    if (this.installInFlight || this.state.status === "installing") return this.getState();
    if (this.state.status !== "ready" || !this.verified || !this.pending) {
      if (
        this.state.status === "error" &&
        (this.state.manualRequired || (this.pending && isRetryableDownloadError(this.state.errorCode)))
      ) {
        return this.getState();
      }
      return this.fail(UPDATE_ERROR_CODES.NOT_READY, "Download and verify an update before installing.", this.capabilityPatch());
    }
    const verified = this.verified;
    const pending = this.pending;
    if (!this.isPackaged) {
      return this.fail(
        UPDATE_ERROR_CODES.DEV_BUILD,
        "Automatic installation is disabled in development or unpackaged builds.",
        { ...this.capabilityPatch(), canAutoInstall: false, manualRequired: true },
      );
    }
    if (!this.capability.canAutoInstall || !pending.selection.canAutoInstall) {
      return this.manualFallback(
        "Automatic installation is not available for this install type. Download the release from GitHub instead.",
      );
    }
    // Single-flight: lock before the async pre-install verification so a
    // concurrent install()/check()/download() returns the installing state
    // instead of launching a second installer/helper.
    this.installInFlight = true;
    setQuittingForUpdate(false);
    this.setState({ status: "installing", errorCode: null, errorMessage: null });
    try {
      await this.verifyStagedArtifact(verified);
    } catch (error) {
      try {
        await this.fs.rm(verified.path, { force: true });
      } catch {
        // ignore cleanup failure
      }
      this.verified = null;
      this.installInFlight = false;
      const code = error instanceof UpdaterError ? error.code : UPDATE_ERROR_CODES.CHECKSUM_MISMATCH;
      const message =
        error instanceof UpdaterError ? error.message : "The staged update failed its pre-install SHA-256 verification.";
      return this.fail(code, message, this.capabilityPatch());
    }
    try {
      if (this.platform === "linux") {
        await this.installLinuxAppImage(verified);
      } else if (this.platform === "win32") {
        await this.installWindowsNsis(verified, pending);
      } else if (this.platform === "darwin") {
        await this.installMacZip(verified);
      } else {
        throw new ManualFallbackError(`Automatic installation is not supported on ${this.platform}.`);
      }
      return this.getState();
    } catch (error) {
      this.installInFlight = false;
      if (error instanceof ManualFallbackError) {
        return this.manualFallback(error.message);
      }
      // Keep the verified staged artifact and return to an install-retryable
      // ready state so the user can retry without re-downloading. The next
      // install() always re-hashes the staged file first.
      const capability = this.capabilityPatch();
      this.setState({
        status: "ready",
        errorCode: UPDATE_ERROR_CODES.INSTALL_FAILED,
        errorMessage: `Could not install the update: ${errorMessageOf(error)}`,
        downloadedBytes: this.state.downloadedBytes || verified.expectedSize || 0,
        progress: 100,
        canAutoInstall: capability.canAutoInstall ?? this.capability.canAutoInstall,
        manualRequired: capability.manualRequired ?? !this.capability.canAutoInstall,
        installKind: capability.installKind ?? this.capability.installKind,
      });
      return this.getState();
    }
  }

  private async installLinuxAppImage(verified: VerifiedAsset): Promise<void> {
    const appImage = this.getAppImagePath();
    if (!appImage) {
      throw new ManualFallbackError(
        "Not running from an AppImage. Automatic updates need a writable AppImage; download the release from GitHub.",
      );
    }
    let currentStat: { isFile(): boolean };
    try {
      currentStat = await this.fs.stat(appImage);
    } catch {
      throw new ManualFallbackError("The running AppImage could not be located; download the release from GitHub.");
    }
    if (!currentStat.isFile()) {
      throw new ManualFallbackError("The running AppImage path is not a file; download the release from GitHub.");
    }
    if (!(await this.isWritable(appImage))) {
      throw new ManualFallbackError("The running AppImage is not writable; download the release from GitHub.");
    }
    if (!(await this.isWritable(path.dirname(appImage)))) {
      throw new ManualFallbackError("The AppImage folder is not writable; download the release from GitHub.");
    }
    let verifiedStat: { isFile(): boolean; size: number };
    try {
      verifiedStat = await this.fs.stat(verified.path);
    } catch {
      throw new Error("The verified update file is missing.");
    }
    if (!verifiedStat.isFile() || verifiedStat.size <= 0) {
      throw new Error("The verified update file is empty.");
    }
    const tempPath = `${appImage}.update-${this.pid}`;
    const backupPath = `${appImage}.backup-${this.pid}`;
    await this.fs.rm(tempPath, { force: true }).catch(() => {});
    await this.fs.rm(backupPath, { force: true }).catch(() => {});
    try {
      // Stage the new binary next to the target (same filesystem) and keep a
      // recoverable backup copy of the current AppImage.
      await this.fs.copyFile(verified.path, tempPath);
      await this.fs.chmod(tempPath, 0o755);
      await this.fs.copyFile(appImage, backupPath);
      try {
        await this.fs.chmod(backupPath, 0o755);
      } catch {
        // backup mode restore is best effort
      }
    } catch (error) {
      await this.fs.rm(tempPath, { force: true }).catch(() => {});
      await this.fs.rm(backupPath, { force: true }).catch(() => {});
      throw error;
    }
    let replaced = false;
    try {
      // POSIX rename atomically replaces the existing target; there is no
      // window where the AppImage path is missing.
      await this.fs.rename(tempPath, appImage);
      replaced = true;
      try {
        await this.fs.chmod(appImage, 0o755);
      } catch (error) {
        // Roll back the replacement atomically from the backup copy.
        try {
          await this.fs.rename(backupPath, appImage);
          replaced = false;
        } catch {
          // preserve backup for manual recovery
        }
        throw error;
      }
    } catch (error) {
      await this.fs.rm(tempPath, { force: true }).catch(() => {});
      if (!replaced) {
        await this.fs.rm(backupPath, { force: true }).catch(() => {});
      }
      throw error;
    }
    await this.fs.rm(backupPath, { force: true }).catch(() => {});
    this.app.relaunch({ execPath: appImage, args: [...this.relaunchArgs] });
    this.quitForUpdate();
  }

  /**
   * Request app quit for an update. Prefer graceful `app.quit()` so
   * before-quit cleanup runs (terminals/RPC/bridges), while main.ts should
   * bypass dirty-editor beforeunload when isQuittingForUpdate() is set. A
   * bounded unref fallback force-exits if quit is blocked so installs cannot
   * hang indefinitely.
   */
  private quitForUpdate(): void {
    setQuittingForUpdate(true);
    try {
      if (typeof this.app.quit === "function") {
        this.app.quit();
        const timer = setTimeout(() => {
          try {
            this.app.exit(0);
          } catch {
            // ignore forced-exit failure
          }
        }, 8000);
        (timer as any)?.unref?.();
        return;
      }
    } catch {
      // fall through to forced exit
    }
    this.app.exit(0);
  }

  private async installWindowsNsis(verified: VerifiedAsset, pending: PendingRelease): Promise<void> {
    if (pending.selection.installKind !== "nsis" || !/\.exe$/i.test(verified.asset.name)) {
      throw new ManualFallbackError(
        "Windows automatic updates require the NSIS .exe installer. Download the release from GitHub.",
      );
    }
    let stat: { isFile(): boolean; size: number };
    try {
      stat = await this.fs.stat(verified.path);
    } catch {
      throw new Error("The verified installer is missing.");
    }
    if (!stat.isFile() || stat.size <= 0) {
      throw new Error("The verified installer is empty.");
    }
    await this.spawnDetached(verified.path, ["/S", "--updated", "--force-run"], { windowsHide: true });
    this.quitForUpdate();
  }

  private async installMacZip(verified: VerifiedAsset): Promise<void> {
    if (!/\.zip$/i.test(verified.asset.name)) {
      throw new ManualFallbackError(
        "macOS automatic updates require the app .zip archive. Download the release from GitHub.",
      );
    }
    const appBundle = resolveMacAppBundlePath(this.getAppPath());
    if (!appBundle) {
      throw new ManualFallbackError(
        "Could not locate the Pi Nook .app bundle. Download the release from GitHub and replace the app manually.",
      );
    }
    if (isTranslocatedPath(appBundle)) {
      throw new ManualFallbackError(
        "Pi Nook is running from a read-only App Translocation path. Move it to Applications and download the release from GitHub.",
      );
    }
    if (!(await this.isWritable(path.dirname(appBundle)))) {
      throw new ManualFallbackError(
        "The Applications folder is not writable. Download the release from GitHub and replace the app manually.",
      );
    }
    const extractDir = path.join(this.updatesDir(), `extract-${this.pid}`);
    await this.fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
    await this.fs.mkdir(extractDir, { recursive: true, mode: 0o700 });
    try {
      try {
        await this.extractMacZipImpl(verified.path, extractDir);
      } catch (error) {
        throw new ManualFallbackError(
          `Could not extract the macOS update archive: ${errorMessageOf(error)}. Download the release from GitHub.`,
        );
      }
      let entries: any[];
      try {
        entries = await this.fs.readdir(extractDir);
      } catch {
        entries = [];
      }
      const names = (Array.isArray(entries) ? entries : []).map((entry) =>
        typeof entry === "string" ? entry : String(entry?.name ?? ""),
      );
      const appEntry = names.find((name) => name.toLowerCase().endsWith(".app") && !name.includes("/"));
      if (!appEntry) {
        throw new ManualFallbackError(
          "The downloaded macOS archive does not contain a .app bundle. Download the release from GitHub.",
        );
      }
      const sourceApp = path.join(extractDir, appEntry);
      let sourceStat: { isDirectory(): boolean; isFile(): boolean };
      try {
        sourceStat = await this.fs.stat(sourceApp);
      } catch {
        throw new ManualFallbackError("The extracted macOS app bundle could not be found. Download the release from GitHub.");
      }
      if (!sourceStat.isDirectory()) {
        throw new ManualFallbackError(
          "The downloaded macOS archive does not contain a valid .app bundle. Download the release from GitHub.",
        );
      }
      const backupPath = `${appBundle}.pi-nook-backup-${this.pid}`;
      const helperEnv: NodeJS.ProcessEnv = {
        ...this.env,
        PI_NOOK_UPDATE_PID: String(this.pid),
        PI_NOOK_UPDATE_TARGET: appBundle,
        PI_NOOK_UPDATE_SOURCE: sourceApp,
        PI_NOOK_UPDATE_BACKUP: backupPath,
      };
      await this.spawnDetached("/bin/sh", ["-c", MAC_UPDATE_HELPER_SCRIPT], {
        env: helperEnv,
        windowsHide: true,
      });
      // The helper waits for this PID to exit, then swaps the bundle and opens it.
      this.quitForUpdate();
    } catch (error) {
      if (error instanceof ManualFallbackError) {
        await this.fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
      }
      throw error;
    }
  }

  private async spawnDetached(
    command: string,
    args: string[],
    extra: { env?: NodeJS.ProcessEnv; windowsHide?: boolean } = {},
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let child: UpdaterChildLike;
      try {
        child = this.spawnImpl(command, args, {
          detached: true,
          stdio: "ignore",
          windowsHide: extra.windowsHide ?? true,
          ...(extra.env ? { env: extra.env } : {}),
        });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (error) reject(error);
        else resolve();
      };
      try {
        if (child && typeof child.once === "function") {
          child.once("error", (error: any) => finish(error instanceof Error ? error : new Error(String(error))));
          child.once("spawn", () => finish());
          timer = setTimeout(() => finish(), 250);
          (timer as any)?.unref?.();
        } else {
          finish();
        }
        if (child && typeof child.unref === "function") child.unref();
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private async runDittoExtraction(zipPath: string, destDir: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let child: UpdaterChildLike;
      try {
        child = this.spawnImpl("/usr/bin/ditto", ["-x", "-k", zipPath, destDir], {
          stdio: "ignore",
          windowsHide: true,
        });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (!child || typeof child.on !== "function") {
        resolve();
        return;
      }
      let settled = false;
      child.on("error", (error: any) => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      });
      child.on("close", (code: number | null) => {
        if (settled) return;
        settled = true;
        if (code === 0) resolve();
        else reject(new Error(`ditto exited with code ${code ?? "unknown"}`));
      });
    });
  }

  async openReleasePage(): Promise<boolean> {
    const candidate = this.state.htmlUrl || this.state.releasePageUrl || GITHUB_RELEASES_PAGE_URL;
    const url = isAllowedReleasePageUrl(candidate) ? candidate : GITHUB_RELEASES_PAGE_URL;
    if (!this.shell || typeof this.shell.openExternal !== "function") return false;
    try {
      await this.shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  }
}

export function createUpdaterService(deps: UpdaterDeps = {}): UpdaterService {
  return new UpdaterService(deps);
}

export function isUpdaterBusy(status: UpdateStatus | string | null | undefined): boolean {
  return status === "checking" || status === "downloading" || status === "verifying" || status === "installing";
}

export { GITHUB_API_LATEST_URL, GITHUB_RELEASES_PAGE_URL, formatBytes };
