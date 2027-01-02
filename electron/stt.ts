/**
 * Fully local speech-to-text backend for Pi Nook (v0.5.0 step 26).
 *
 * Pure Node (no Electron imports) so it can be unit-tested in isolation and
 * reused from the main process. Storage lives under `<configRoot>/stt/`
 * (`configRoot` is `<config>/pi-nook`, the same root as inbox/focus/router):
 *
 *   <configRoot>/stt/config.json   0600 atomic config (max 256 KB)
 *   <configRoot>/stt/tmp/          0700 temporary WAV / whisper output (deleted)
 *   <configRoot>/stt/models/       0700 downloaded TinyASR model packs + helpers (0600)
 *   <configRoot>/stt/bin/          0700 installed local TinyASR runtime (0600/0700)
 *
 * HARD PRIVACY REQUIREMENTS:
 *  - Audio is processed ONLY by local executables (Telegram TinyASR primary,
 *    local whisper.cpp fallback). There is no cloud/remote/OpenAI-compatible
 *    STT provider, no API-key or URL config fields, and transcription NEVER
 *    touches the network (`downloadTinyasrModel` / `installTinyasr` are the
 *    only network calls and only run on an explicit user action to fetch
 *    model weights and the official local TinyASR runtime).
 *  - Audio, temporary WAVs and transcripts are never logged, audited, stored
 *    or returned in error messages. Temporary files are removed in `finally`.
 *  - `autoSend` defaults to false: transcripts go back to the composer for
 *    review unless the user explicitly opts in.
 *  - Subprocesses are spawned with `execFile` and fixed argv arrays — never a
 *    shell — with a 60 s timeout and a 2 MB stdout cap.
 *
 * TinyASR CLI contract (https://github.com/dkaraush/tinyasr, Apache-2.0):
 *   tinyasr --model <pack.tzf.gz> --language <code|auto> --input <file.wav> --json
 *   stdout: JSON `{ "text": "...", "language": "en", "words": [...] }` or plain text.
 * Models and binaries are NOT bundled and nothing is auto-downloaded. The
 * user can either install the local runtime manually (`PI_NOOK_TINYASR_BIN` /
 * `tinyasr.binPath`) or explicitly click "Download TinyASR", which downloads
 * the official cross-platform TinyASR WebAssembly build from dkaraush/tinyasr
 * (pinned commit) plus official model packs/helpers from
 * https://huggingface.co/TelegramMessenger/TinyASR into `<config>/stt/` and
 * writes the local config paths. The installed runtime is executed locally by
 * Node/Electron with no network access.
 *
 * whisper.cpp CLI contract (local fallback):
 *   whisper-cli -m <ggml-model.bin> -f <file.wav> -nt -oj -of <outBase> [-l <code>]
 *   output: `<outBase>.json` (`{ transcription: [{ text }] }`) or `<outBase>.txt`.
 */
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { execFile as nodeExecFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import {
  WavError,
  base64ToBytes,
  convertToSttWav,
  isStrictBase64,
  WAV_MAX_BYTES,
} from "../src/lib/wav.ts";
import { STT_TINYASR_RUNNER_SOURCE } from "./tinyasr-runner-source.ts";

export { STT_TINYASR_RUNNER_SOURCE };

export const STT_SCHEMA_VERSION = 1;
export const STT_CONFIG_FILENAME = "config.json";
export const STT_TMP_DIRNAME = "tmp";
export const STT_MODELS_DIRNAME = "models";
export const STT_BIN_DIRNAME = "bin";
export const STT_TINYASR_RUNNER_FILENAME = "tinyasr-runner.mjs";
export const STT_TINYASR_WASM_FILENAME = "tinyasr.wasm";
export const STT_MAX_CONFIG_BYTES = 256 * 1024;
export const STT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
export const STT_TRANSCRIBE_TIMEOUT_MS = 60_000;
export const STT_DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;
export const STT_DOWNLOAD_TOTAL_TIMEOUT_MS = 10 * 60_000;
export const STT_MAX_MODEL_BYTES = 64 * 1024 * 1024;
export const STT_MAX_HELPER_BYTES = 8 * 1024 * 1024;
export const STT_MAX_BINARY_BYTES = 4 * 1024 * 1024;
export const STT_MAX_MODEL_REDIRECTS = 3;
export const STT_MAX_PATH_CHARS = 1024;

export const STT_PROVIDERS = ["auto", "telegram-tinyasr", "whisper-cpp"] as const;
export type SttProvider = (typeof STT_PROVIDERS)[number];
export const STT_CONCRETE_PROVIDERS = ["telegram-tinyasr", "whisper-cpp"] as const;
export type SttConcreteProvider = (typeof STT_CONCRETE_PROVIDERS)[number];

export const STT_MODEL_PACK_RE = /^[a-z0-9][a-z0-9-]{0,31}\.tzf\.gz$/;
export const STT_LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/;
export const STT_TINYASR_REPO_URL = "https://github.com/dkaraush/tinyasr";
export const STT_TINYASR_MODEL_REPO_URL = "https://huggingface.co/TelegramMessenger/TinyASR";
/**
 * Pinned Hugging Face repo revision for official TinyASR model/helper artifacts.
 * Pinning the commit makes `resolve/<revision>` immutable (no mutable `main`
 * ref). Per-file SHA-256 manifest verification is not implemented yet because
 * upstream does not publish stable hashes for arbitrary model packs; downloads
 * remain restricted to allowlisted HTTPS hosts + gzip magic + size caps.
 */
export const STT_TINYASR_MODEL_REVISION = "688bb321efd4609a4ff1378647faba0a6ce4e48e";
export const STT_TINYASR_MODEL_BASE_URL = `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${STT_TINYASR_MODEL_REVISION}/models/`;
/**
 * Pinned official TinyASR WebAssembly build (dkaraush/tinyasr commit
 * caecfc07cc1ebc5cc13337642ae7641c56455a6d, web/tinyasr.wasm). Upstream does
 * not publish native per-platform CLI releases; this official artifact is
 * cross-platform and runs locally under Node/Electron with no network.
 */
export const STT_TINYASR_WASM_COMMIT = "caecfc07cc1ebc5cc13337642ae7641c56455a6d";
export const STT_TINYASR_WASM_URL = `https://raw.githubusercontent.com/dkaraush/tinyasr/${STT_TINYASR_WASM_COMMIT}/web/tinyasr.wasm`;
/** Default real official model pack (English + Russian + Ukrainian, ~33 MiB). */
export const STT_TINYASR_DEFAULT_PACK = "en-ru-uk.tzf.gz";
/** Helper models from the same official repository required by the runtime. */
export const STT_TINYASR_HELPER_PACKS = ["silero_vad.onnx.gz", "tinylid.bin.gz"] as const;
/** Hosts allowed for the pinned official TinyASR runtime artifact and redirects (HTTPS only). */
export const STT_TINYASR_BINARY_ALLOWED_HOSTS = [
  "raw.githubusercontent.com",
  "github.com",
  "objects.githubusercontent.com",
] as const;
/** Hosts allowed for model-pack downloads and their redirects (HTTPS only). */
export const STT_MODEL_ALLOWED_HOSTS = [
  "huggingface.co",
  "cdn-lfs.huggingface.co",
  "cdn-lfs-us-1.hf.co",
  "us.aws.cdn.hf.co",
  "cas-bridge.xethub.hf.co",
  "objects.githubusercontent.com",
] as const;
export const STT_WHISPER_BIN_NAMES = ["whisper-cli", "whisper", "main"] as const;

export type SttErrorCode =
  | "EINVAL"
  | "ESECRET"
  | "ETOOLARGE"
  | "EIO"
  | "STT_BUSY"
  | "STT_INVALID_AUDIO"
  | "STT_UNAVAILABLE"
  | "STT_EMPTY_TEXT"
  | "STT_MODEL_DOWNLOAD_FAILED"
  | "STT_BINARY_DOWNLOAD_FAILED"
  | "STT_BAD_MAGIC"
  | "STT_CANCELLED"
  | "STT_TIMEOUT"
  | "TINYASR_UNAVAILABLE"
  | "TINYASR_FAILED"
  | "WHISPER_UNAVAILABLE"
  | "WHISPER_FAILED"
  | "MODEL_MISSING";

export class SttError extends Error {
  code: SttErrorCode;
  attempts?: SttAttempt[];
  constructor(message: string, code: SttErrorCode = "EINVAL", attempts?: SttAttempt[]) {
    super(message);
    this.name = "SttError";
    this.code = code;
    if (attempts) this.attempts = attempts;
  }
}

export interface SttTinyasrConfig {
  binPath?: string;
  modelDir?: string;
  modelPack?: string;
}

export interface SttWhisperConfig {
  binPath?: string;
  modelPath?: string;
}

export interface SttConfig {
  version: 1;
  provider: SttProvider;
  fallbackEnabled: boolean;
  language: string;
  autoSend: boolean;
  tinyasr: SttTinyasrConfig;
  whisper: SttWhisperConfig;
}

export interface SttAttempt {
  provider: SttConcreteProvider;
  ok: boolean;
  /** Provider was skipped because its local binary/model is missing. */
  skipped?: boolean;
  code?: string;
  /** Sanitized setup/failure message (never contains audio or transcript text). */
  error?: string;
  elapsedMs?: number;
}

export interface SttTranscribeSuccess {
  ok: true;
  text: string;
  provider: SttConcreteProvider;
  language?: string;
  /** Audio duration in milliseconds (from the validated WAV). */
  durationMs: number;
  /** Wall-clock processing time in milliseconds. */
  elapsedMs: number;
  attempts: SttAttempt[];
}

export interface SttTranscribeFailure {
  ok: false;
  code: string;
  error: string;
  durationMs?: number;
  elapsedMs?: number;
  attempts: SttAttempt[];
}

export type SttTranscribeResult = SttTranscribeSuccess | SttTranscribeFailure;

export interface SttProviderStatus {
  id: SttConcreteProvider;
  label: string;
  available: boolean;
  binFound: boolean;
  binPath?: string;
  binSource?: "env" | "config" | "path";
  modelFound: boolean;
  modelPath?: string;
  modelDir?: string;
  modelPack?: string;
  installedModels?: string[];
  errorCode?: "TINYASR_UNAVAILABLE" | "WHISPER_UNAVAILABLE" | "MODEL_MISSING";
  error?: string;
}

export interface SttStatus {
  localOnly: true;
  config: SttConfig;
  autoSend: boolean;
  chain: SttConcreteProvider[];
  activeChain: SttConcreteProvider[];
  modelsDir: string;
  tinyasr: SttProviderStatus;
  whisper: SttProviderStatus;
}

export interface SttDownloadResult {
  ok: true;
  pack: string;
  filePath: string;
  modelDir: string;
  bytes: number;
  /** Present when the one-click TinyASR install also installed the local runtime. */
  binaryPath?: string;
  binDir?: string;
  binaryBytes?: number;
  helpers?: string[];
  platform?: string;
}

export type SttInstallStep = "binary" | "helpers" | "model" | "configure" | "done";

export interface SttInstallOptions {
  onStep?: (step: SttInstallStep) => void;
}

export interface SttExecOptions {
  timeoutMs: number;
  maxBuffer: number;
  env?: Record<string, string | undefined>;
}

export interface SttExecResult {
  stdout: string;
  stderr?: string;
}

export interface SttExecHandle {
  promise: Promise<SttExecResult>;
  kill: () => void;
}

export type SttExec = (file: string, args: string[], options: SttExecOptions) => SttExecHandle;

export interface SttFetchResponse {
  status: number;
  ok?: boolean;
  url?: string;
  headers?: { get?: (name: string) => string | null } | Record<string, string | undefined>;
  body?: {
    getReader?: () => {
      read: () => Promise<{ done?: boolean; value?: Uint8Array | ArrayBuffer | null }>;
      cancel?: () => Promise<unknown>;
      releaseLock?: () => void;
    };
  } | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

export type SttFetch = (
  url: string,
  init?: { redirect?: "manual" | "follow" | "error"; headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<SttFetchResponse>;

export interface SttDownloadDeps {
  fetch?: SttFetch;
  now?: () => number;
  timeoutMs?: number;
  totalTimeoutMs?: number;
}

export interface SttServiceOptions {
  configRoot: string | (() => string);
  env?: Record<string, string | undefined>;
  exec?: SttExec;
  fetch?: SttFetch;
  now?: () => number;
}

export interface SttDeps {
  env: Record<string, string | undefined>;
  exec: SttExec;
  fetch?: SttFetch;
  now: () => number;
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|password)\s*[:=]\s*["']?[A-Za-z0-9._+/=-]{12,}/i,
];

export function containsSttSecret(value: string): boolean {
  const text = String(value || "");
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeRoot(configRoot: unknown): string {
  if (typeof configRoot !== "string" || !configRoot.trim()) throw new SttError("STT config root is required", "EINVAL");
  const raw = configRoot.trim();
  if (raw.includes("\0")) throw new SttError("STT config root is invalid", "EINVAL");
  return path.resolve(raw);
}

export function sttDir(configRoot: string): string {
  return path.join(normalizeRoot(configRoot), "stt");
}

export function sttConfigPath(configRoot: string): string {
  return path.join(sttDir(configRoot), STT_CONFIG_FILENAME);
}

export function sttTmpDir(configRoot: string): string {
  return path.join(sttDir(configRoot), STT_TMP_DIRNAME);
}

/**
 * Remove crash-leftover temporary WAV/whisper files under `<configRoot>/stt/tmp`.
 * Called on service startup/init and before each transcription. Best effort:
 * errors and locked/foreign entries are ignored and never throw.
 */
export function sweepStaleSttTmpFiles(configRoot: string): number {
  let dir: string;
  try {
    dir = sttTmpDir(configRoot);
  } catch {
    return 0;
  }
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) continue;
    try {
      rmSync(path.join(dir, name), { recursive: true, force: true });
      removed += 1;
    } catch {
      // best effort; stale entries must never break local STT startup
    }
  }
  return removed;
}

export function sttModelsDir(configRoot: string): string {
  return path.join(sttDir(configRoot), STT_MODELS_DIRNAME);
}

export function sttBinDir(configRoot: string): string {
  return path.join(sttDir(configRoot), STT_BIN_DIRNAME);
}

export function isTinyasrRunnerPath(configRoot: string, binPath: unknown): boolean {
  if (typeof binPath !== "string" || !binPath.trim()) return false;
  try {
    return path.resolve(binPath) === path.resolve(sttBinDir(configRoot), STT_TINYASR_RUNNER_FILENAME);
  } catch {
    return false;
  }
}

export function defaultSttConfig(): SttConfig {
  return {
    version: STT_SCHEMA_VERSION,
    provider: "auto",
    fallbackEnabled: true,
    language: "auto",
    autoSend: false,
    tinyasr: {},
    whisper: {},
  };
}

function assertKnownKeys(input: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new SttError(`Unknown ${label} field: ${key}`, "EINVAL");
  }
}

const TOP_LEVEL_KEYS = new Set(["version", "provider", "fallbackEnabled", "language", "autoSend", "tinyasr", "whisper"]);
const TINYASR_KEYS = new Set(["binPath", "modelDir", "modelPack"]);
const WHISPER_KEYS = new Set(["binPath", "modelPath"]);

function normalizeBooleanField(value: unknown, fallback: boolean, field: string): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw new SttError(`STT ${field} must be a boolean`, "EINVAL");
  return value;
}

function normalizeLocalPath(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new SttError(`STT ${field} must be a string`, "EINVAL");
  const raw = value.trim();
  if (!raw) return undefined;
  if (raw.includes("\0")) throw new SttError(`STT ${field} is invalid`, "EINVAL");
  if (containsSttSecret(raw)) throw new SttError("STT config must not contain secrets or credentials", "ESECRET");
  if (raw.length > STT_MAX_PATH_CHARS) throw new SttError(`STT ${field} is too long`, "EINVAL");
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    throw new SttError(`STT ${field} must be a local filesystem path (remote URLs are not supported)`, "EINVAL");
  }
  if (!path.isAbsolute(raw)) throw new SttError(`STT ${field} must be an absolute path`, "EINVAL");
  if (raw.split(/[\\/]+/).includes("..")) throw new SttError(`STT ${field} must not contain parent segments`, "EINVAL");
  return path.normalize(raw);
}

function normalizeModelPack(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new SttError("STT tinyasr.modelPack must be a string", "EINVAL");
  const raw = value.trim();
  if (!raw) return undefined;
  if (!STT_MODEL_PACK_RE.test(raw)) throw new SttError("STT tinyasr.modelPack must be a local .tzf.gz pack name", "EINVAL");
  return raw;
}

function normalizeLanguage(value: unknown): string {
  if (value === undefined || value === null || value === "") return "auto";
  if (typeof value !== "string") throw new SttError("STT language must be a string", "EINVAL");
  const raw = value.trim();
  if (!raw || raw === "auto") return "auto";
  if (!STT_LANGUAGE_RE.test(raw)) throw new SttError("STT language must be 'auto' or a language code such as en/ru", "EINVAL");
  return raw;
}

function normalizeProvider(value: unknown): SttProvider {
  if (value === undefined || value === null || value === "") return "auto";
  if (typeof value !== "string" || !(STT_PROVIDERS as readonly string[]).includes(value)) {
    throw new SttError("STT provider must be one of auto, telegram-tinyasr, whisper-cpp (local providers only)", "EINVAL");
  }
  return value as SttProvider;
}

/** Strictly validate and normalize an STT config (unknown/remote/secret fields rejected). */
export function normalizeSttConfig(input: unknown): SttConfig {
  if (!isPlainObject(input)) throw new SttError("STT config must be an object", "EINVAL");
  assertKnownKeys(input, TOP_LEVEL_KEYS, "STT config");
  if (input.version !== undefined && input.version !== null && input.version !== STT_SCHEMA_VERSION) {
    throw new SttError(`STT config version must be ${STT_SCHEMA_VERSION}`, "EINVAL");
  }
  const provider = normalizeProvider(input.provider);
  const fallbackEnabled = normalizeBooleanField(input.fallbackEnabled, true, "fallbackEnabled");
  const language = normalizeLanguage(input.language);
  const autoSend = normalizeBooleanField(input.autoSend, false, "autoSend");

  let tinyasr: SttTinyasrConfig = {};
  if (input.tinyasr !== undefined && input.tinyasr !== null) {
    if (!isPlainObject(input.tinyasr)) throw new SttError("STT tinyasr config must be an object", "EINVAL");
    assertKnownKeys(input.tinyasr, TINYASR_KEYS, "STT tinyasr");
    const binPath = normalizeLocalPath(input.tinyasr.binPath, "tinyasr.binPath");
    const modelDir = normalizeLocalPath(input.tinyasr.modelDir, "tinyasr.modelDir");
    const modelPack = normalizeModelPack(input.tinyasr.modelPack);
    tinyasr = {
      ...(binPath ? { binPath } : {}),
      ...(modelDir ? { modelDir } : {}),
      ...(modelPack ? { modelPack } : {}),
    };
  }

  let whisper: SttWhisperConfig = {};
  if (input.whisper !== undefined && input.whisper !== null) {
    if (!isPlainObject(input.whisper)) throw new SttError("STT whisper config must be an object", "EINVAL");
    assertKnownKeys(input.whisper, WHISPER_KEYS, "STT whisper");
    const binPath = normalizeLocalPath(input.whisper.binPath, "whisper.binPath");
    const modelPath = normalizeLocalPath(input.whisper.modelPath, "whisper.modelPath");
    whisper = {
      ...(binPath ? { binPath } : {}),
      ...(modelPath ? { modelPath } : {}),
    };
  }

  return {
    version: STT_SCHEMA_VERSION,
    provider,
    fallbackEnabled,
    language,
    autoSend,
    tinyasr,
    whisper,
  };
}

// ---------------------------------------------------------------------------
// Atomic storage helpers
// ---------------------------------------------------------------------------

function fsyncDirectory(dir: string): void {
  let fd = -1;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // best effort (some filesystems reject directory fsync)
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function ensureDir(dir: string, mode = 0o700): string {
  mkdirSync(dir, { recursive: true, mode });
  try {
    chmodSync(dir, mode);
  } catch {
    // best effort
  }
  return dir;
}

function readBoundedJson(file: string, maxBytes: number): unknown | null {
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > maxBytes) return null;
  } catch {
    return null;
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function writeAtomicFile(dir: string, filename: string, data: Uint8Array, mode = 0o600): string {
  const target = path.join(dir, filename);
  const tmp = path.join(dir, `.${filename}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd = -1;
  try {
    fd = openSync(tmp, "wx", mode);
    let offset = 0;
    while (offset < data.length) offset += writeSync(fd, data, offset, data.length - offset);
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    renameSync(tmp, target);
    try {
      chmodSync(target, mode);
    } catch {
      // ignore
    }
    fsyncDirectory(dir);
    return target;
  } catch (error) {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    if (error instanceof SttError) throw error;
    throw new SttError(`Could not write ${filename}`, "EIO");
  }
}

/** Load the STT config; missing/corrupt/invalid files fall back to local-only defaults. */
export function loadSttConfig(configRoot: string): SttConfig {
  const raw = readBoundedJson(sttConfigPath(configRoot), STT_MAX_CONFIG_BYTES);
  if (raw === null) return defaultSttConfig();
  try {
    return normalizeSttConfig(raw);
  } catch {
    return defaultSttConfig();
  }
}

/** Strictly validate and atomically persist the STT config (0700 dir, 0600 file, 256 KB cap). */
export function saveSttConfig(configRoot: string, input: unknown): SttConfig {
  const normalized = normalizeSttConfig(input);
  const body = `${JSON.stringify(normalized, null, 2)}\n`;
  if (Buffer.byteLength(body, "utf8") > STT_MAX_CONFIG_BYTES) {
    throw new SttError(`${STT_CONFIG_FILENAME} is too large`, "ETOOLARGE");
  }
  const dir = ensureDir(sttDir(configRoot), 0o700);
  writeAtomicFile(dir, STT_CONFIG_FILENAME, Buffer.from(body, "utf8"), 0o600);
  return normalized;
}

// ---------------------------------------------------------------------------
// Local binary / model detection (no network, no secrets)
// ---------------------------------------------------------------------------

function isExecutableFile(file: string | undefined): boolean {
  if (!file) return false;
  try {
    const info = statSync(file);
    if (!info.isFile()) return false;
    accessSync(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isReadableModelFile(file: string | undefined): boolean {
  if (!file) return false;
  try {
    const info = statSync(file);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

function getEnvCaseInsensitive(env: Record<string, string | undefined>, key: string): string {
  const direct = env[key];
  if (typeof direct === "string") return direct;
  const lower = key.toLowerCase();
  for (const entryKey of Object.keys(env)) {
    if (entryKey.toLowerCase() === lower && typeof env[entryKey] === "string") return env[entryKey] as string;
  }
  return "";
}

function windowsExecutableCandidateNames(name: string, env: Record<string, string | undefined>): string[] {
  const rawExts = getEnvCaseInsensitive(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD";
  const exts: string[] = [];
  for (const token of rawExts.split(";")) {
    const ext = token.trim();
    if (!/^\.[A-Za-z0-9]+$/.test(ext)) continue;
    if (!exts.some((existing) => existing.toLowerCase() === ext.toLowerCase())) exts.push(ext);
  }
  if (!exts.some((ext) => ext.toLowerCase() === ".exe")) exts.push(".exe");
  const lowerName = name.toLowerCase();
  const hasKnownExt = exts.some((ext) => lowerName.endsWith(ext.toLowerCase()));
  if (hasKnownExt) return [name];
  const names: string[] = [];
  for (const ext of exts) {
    const candidate = `${name}${ext}`;
    if (!names.some((existing) => existing.toLowerCase() === candidate.toLowerCase())) names.push(candidate);
  }
  return names;
}

/**
 * Resolve an executable on PATH. On Windows this is case-insensitive for the
 * `Path`/`PATH` key, splits on `;`, strips optional quotes and iterates PATHEXT
 * (always including `.exe`). Injectable platform/existence predicate for tests.
 */
export function resolveOnPath(
  name: string,
  env: Record<string, string | undefined>,
  platform: string = process.platform,
  isExecutable: (file: string) => boolean = isExecutableFile,
): string | undefined {
  const trimmed = String(name || "").trim();
  if (!trimmed) return undefined;
  const isWindows = platform === "win32";
  const pathApi = isWindows ? path.win32 : path;
  const pathEnv = isWindows ? getEnvCaseInsensitive(env, "PATH") : env.PATH || "";
  if (!pathEnv) return undefined;
  const candidates = isWindows ? windowsExecutableCandidateNames(trimmed, env) : [trimmed];
  const delimiter = isWindows ? ";" : path.delimiter;
  for (const rawDir of pathEnv.split(delimiter)) {
    const dir = isWindows ? rawDir.trim().replace(/^"(.*)"$/, "$1") : rawDir;
    if (!dir) continue;
    for (const candidateName of candidates) {
      const candidate = pathApi.join(dir, candidateName);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

export function isAllowedModelPack(pack: unknown): pack is string {
  return typeof pack === "string" && STT_MODEL_PACK_RE.test(pack);
}

export function isAllowedModelHost(hostname: unknown): boolean {
  if (typeof hostname !== "string") return false;
  return (STT_MODEL_ALLOWED_HOSTS as readonly string[]).includes(hostname.toLowerCase());
}

export function isAllowedHelperPack(name: unknown): name is (typeof STT_TINYASR_HELPER_PACKS)[number] {
  return typeof name === "string" && (STT_TINYASR_HELPER_PACKS as readonly string[]).includes(name);
}

export function isAllowedBinaryHost(hostname: unknown): boolean {
  if (typeof hostname !== "string") return false;
  return (STT_TINYASR_BINARY_ALLOWED_HOSTS as readonly string[]).includes(hostname.toLowerCase());
}

export function tinyasrModelUrl(pack: string): string {
  if (!isAllowedModelPack(pack)) throw new SttError("Invalid TinyASR model pack name", "EINVAL");
  return `${STT_TINYASR_MODEL_BASE_URL}${pack}`;
}

export function tinyasrHelperUrl(name: string): string {
  if (!isAllowedHelperPack(name)) throw new SttError("Invalid TinyASR helper model name", "EINVAL");
  return `${STT_TINYASR_MODEL_BASE_URL}${name}`;
}

function isTinyasrRunnerActive(configRoot: string, binSource: SttProviderStatus["binSource"], binPath: string | undefined): boolean {
  return binSource === "config" && Boolean(binPath) && isTinyasrRunnerPath(configRoot, binPath);
}

function providerChainFor(config: SttConfig): SttConcreteProvider[] {
  const primary: SttConcreteProvider = config.provider === "whisper-cpp" ? "whisper-cpp" : "telegram-tinyasr";
  if (!config.fallbackEnabled) return [primary];
  if (primary === "telegram-tinyasr") return ["telegram-tinyasr", "whisper-cpp"];
  return ["whisper-cpp"];
}

function detectTinyasr(
  configRoot: string,
  config: SttConfig,
  env: Record<string, string | undefined>,
  platform: string = process.platform,
): SttProviderStatus {
  let binPath: string | undefined;
  let binSource: SttProviderStatus["binSource"];
  const envBin = (env.PI_NOOK_TINYASR_BIN || "").trim();
  if (envBin && isExecutableFile(envBin)) {
    binPath = path.normalize(envBin);
    binSource = "env";
  } else if (config.tinyasr.binPath && isExecutableFile(config.tinyasr.binPath)) {
    binPath = config.tinyasr.binPath;
    binSource = "config";
  } else {
    const found = resolveOnPath("tinyasr", env, platform);
    if (found) {
      binPath = found;
      binSource = "path";
    }
  }
  const binFound = Boolean(binPath);
  const runnerActive = isTinyasrRunnerActive(configRoot, binSource, binPath);
  const runnerWasmFound = !runnerActive || isReadableModelFile(path.join(sttBinDir(configRoot), STT_TINYASR_WASM_FILENAME));

  const modelsDir = config.tinyasr.modelDir || sttModelsDir(configRoot);
  let installedModels: string[] = [];
  try {
    installedModels = readdirSync(modelsDir)
      .filter((name) => isAllowedModelPack(name))
      .sort();
  } catch {
    installedModels = [];
  }
  const pack = config.tinyasr.modelPack || installedModels[0];
  const modelPath = pack ? path.join(modelsDir, pack) : undefined;
  const helperFound =
    !runnerActive || STT_TINYASR_HELPER_PACKS.every((helperName) => isReadableModelFile(path.join(modelsDir, helperName)));
  const modelFound = Boolean(modelPath && isReadableModelFile(modelPath)) && helperFound;
  const runtimeFound = binFound && runnerWasmFound;

  const status: SttProviderStatus = {
    id: "telegram-tinyasr",
    label: "Telegram TinyASR",
    available: runtimeFound && modelFound,
    binFound: runtimeFound,
    modelFound,
    modelDir: modelsDir,
    installedModels,
  };
  if (binPath) status.binPath = binPath;
  if (binSource) status.binSource = binSource;
  if (pack) status.modelPack = pack;
  if (modelPath) status.modelPath = modelPath;
  if (!runtimeFound) {
    status.errorCode = "TINYASR_UNAVAILABLE";
    status.error = runnerActive && !runnerWasmFound
      ? "TinyASR runtime files are incomplete. Use Download TinyASR to reinstall the local runtime."
      : "TinyASR binary not found. Use Download TinyASR (official github.com/dkaraush/tinyasr runtime) or set a local tinyasr binary path.";
  } else if (!modelFound) {
    status.errorCode = "MODEL_MISSING";
    status.error = "No TinyASR model pack found (or required local helper model missing). Use Download TinyASR or set the model pack name.";
  }
  return status;
}

function detectWhisper(
  config: SttConfig,
  env: Record<string, string | undefined>,
  platform: string = process.platform,
): SttProviderStatus {
  let binPath: string | undefined;
  let binSource: SttProviderStatus["binSource"];
  if (config.whisper.binPath && isExecutableFile(config.whisper.binPath)) {
    binPath = config.whisper.binPath;
    binSource = "config";
  } else {
    const envBin = (env.PI_NOOK_WHISPER_BIN || "").trim();
    if (envBin && isExecutableFile(envBin)) {
      binPath = path.normalize(envBin);
      binSource = "env";
    } else {
      for (const name of STT_WHISPER_BIN_NAMES) {
        const found = resolveOnPath(name, env, platform);
        if (found) {
          binPath = found;
          binSource = "path";
          break;
        }
      }
    }
  }
  const binFound = Boolean(binPath);
  const modelPath = config.whisper.modelPath;
  const modelFound = Boolean(modelPath && isReadableModelFile(modelPath));

  const status: SttProviderStatus = {
    id: "whisper-cpp",
    label: "whisper.cpp (local)",
    available: binFound && modelFound,
    binFound,
    modelFound,
  };
  if (binPath) status.binPath = binPath;
  if (binSource) status.binSource = binSource;
  if (modelPath) status.modelPath = modelPath;
  if (!binFound) {
    status.errorCode = "WHISPER_UNAVAILABLE";
    status.error = "whisper.cpp binary not found. Install whisper-cli locally or set its path.";
  } else if (!modelFound) {
    status.errorCode = "MODEL_MISSING";
    status.error = "whisper.cpp model file not found. Set a local ggml model .bin path.";
  }
  return status;
}

/** Detect local provider availability without touching the network. */
export function buildSttStatus(
  configRoot: string,
  config: SttConfig = loadSttConfig(configRoot),
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): SttStatus {
  const tinyasr = detectTinyasr(configRoot, config, env, platform);
  const whisper = detectWhisper(config, env, platform);
  const chain = providerChainFor(config);
  const activeChain = chain.filter((id) => (id === "telegram-tinyasr" ? tinyasr.available : whisper.available));
  return {
    localOnly: true,
    config,
    autoSend: config.autoSend,
    chain,
    activeChain,
    modelsDir: config.tinyasr.modelDir || sttModelsDir(configRoot),
    tinyasr,
    whisper,
  };
}

// ---------------------------------------------------------------------------
// Subprocess adapter
// ---------------------------------------------------------------------------

function defaultExec(file: string, args: string[], options: SttExecOptions): SttExecHandle {
  let child: ReturnType<typeof nodeExecFile> | null = null;
  const promise = new Promise<SttExecResult>((resolve, reject) => {
    child = nodeExecFile(
      file,
      args,
      {
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer,
        encoding: "utf8",
        windowsHide: true,
        killSignal: "SIGKILL",
        ...(options.env ? { env: options.env } : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stdout: String(stdout || ""), stderr: String(stderr || "") }));
          return;
        }
        resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
      },
    );
  });
  return {
    promise,
    kill: () => {
      try {
        child?.kill("SIGKILL");
      } catch {
        // already exited
      }
    },
  };
}

function clampOutput(stdout: unknown): string {
  const text = typeof stdout === "string" ? stdout : String(stdout ?? "");
  if (Buffer.byteLength(text, "utf8") > STT_MAX_OUTPUT_BYTES) {
    throw new SttError(`STT output exceeded ${STT_MAX_OUTPUT_BYTES} bytes`, "ETOOLARGE");
  }
  return text;
}

function sanitizeTranscript(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
  text = text.trim();
  return text;
}

function mapExecFailure(error: unknown, label: "TinyASR" | "whisper.cpp", cancelled: boolean): SttError {
  if (error instanceof SttError) return error;
  const err = error as { code?: unknown; killed?: unknown; signal?: unknown; message?: unknown } | null;
  const rawCode = typeof err?.code === "string" ? err.code : "";
  if (rawCode === "ENOENT") {
    return new SttError(
      `${label} executable was not found locally`,
      label === "TinyASR" ? "TINYASR_UNAVAILABLE" : "WHISPER_UNAVAILABLE",
    );
  }
  if (rawCode === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return new SttError(`${label} output exceeded ${STT_MAX_OUTPUT_BYTES} bytes`, "ETOOLARGE");
  }
  if (cancelled) return new SttError("Speech recognition cancelled", "STT_CANCELLED");
  if (err?.killed || rawCode === "ETIMEDOUT" || err?.signal === "SIGKILL" || err?.signal === "SIGTERM") {
    return new SttError(`${label} timed out after ${STT_TRANSCRIBE_TIMEOUT_MS} ms`, "STT_TIMEOUT");
  }
  const numericExit = typeof err?.code === "number" ? ` (exit code ${err.code})` : "";
  return new SttError(`${label} failed${numericExit}`, label === "TinyASR" ? "TINYASR_FAILED" : "WHISPER_FAILED");
}

function parseTinyasrOutput(stdout: string): { text: string; language?: string } {
  const trimmed = clampOutput(stdout).trim();
  if (!trimmed) throw new SttError("TinyASR returned no text", "STT_EMPTY_TEXT");
  let text = "";
  let language: string | undefined;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = null;
    }
    if (isPlainObject(parsed)) {
      if (typeof parsed.text !== "string") throw new SttError("TinyASR returned no text", "STT_EMPTY_TEXT");
      text = parsed.text;
      if (typeof parsed.language === "string" && STT_LANGUAGE_RE.test(parsed.language.trim())) {
        language = parsed.language.trim();
      }
    } else if (Array.isArray(parsed)) {
      text = parsed
        .map((item) => (isPlainObject(item) && typeof item.text === "string" ? item.text.trim() : ""))
        .filter(Boolean)
        .join(" ");
    } else {
      text = trimmed;
    }
  } else {
    text = trimmed;
  }
  const clean = sanitizeTranscript(text);
  if (!clean) throw new SttError("TinyASR returned no text", "STT_EMPTY_TEXT");
  const result: { text: string; language?: string } = { text: clean };
  if (language) result.language = language;
  return result;
}

function parseWhisperOutput(outBase: string): { text: string } {
  const jsonFile = `${outBase}.json`;
  const txtFile = `${outBase}.txt`;
  let raw = "";
  if (existsSync(jsonFile)) {
    try {
      const info = statSync(jsonFile);
      if (info.size > STT_MAX_OUTPUT_BYTES) throw new SttError(`whisper.cpp output exceeded ${STT_MAX_OUTPUT_BYTES} bytes`, "ETOOLARGE");
      raw = readFileSync(jsonFile, "utf8");
    } catch (error) {
      if (error instanceof SttError) throw error;
      raw = "";
    }
    const trimmed = raw.trim();
    if (trimmed) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }
      let text = "";
      if (isPlainObject(parsed) && Array.isArray(parsed.transcription)) {
        text = parsed.transcription
          .map((item) => (isPlainObject(item) && typeof item.text === "string" ? item.text.trim() : ""))
          .filter((piece) => piece.length > 0)
          .join(" ");
      } else if (isPlainObject(parsed) && typeof parsed.text === "string") {
        text = parsed.text;
      } else if (!parsed) {
        text = trimmed;
      }
      const clean = sanitizeTranscript(text);
      if (!clean) throw new SttError("whisper.cpp returned no text", "STT_EMPTY_TEXT");
      return { text: clean };
    }
  }
  if (existsSync(txtFile)) {
    try {
      const info = statSync(txtFile);
      if (info.size > STT_MAX_OUTPUT_BYTES) throw new SttError(`whisper.cpp output exceeded ${STT_MAX_OUTPUT_BYTES} bytes`, "ETOOLARGE");
      raw = readFileSync(txtFile, "utf8");
    } catch (error) {
      if (error instanceof SttError) throw error;
      raw = "";
    }
  }
  const clean = sanitizeTranscript(raw);
  if (!clean) throw new SttError("whisper.cpp returned no text", "STT_EMPTY_TEXT");
  return { text: clean };
}

// ---------------------------------------------------------------------------
// Model pack download (explicit user action; network for model files only)
// ---------------------------------------------------------------------------

function headerValue(response: SttFetchResponse, name: string): string | null {
  const headers = response?.headers;
  if (!headers) return null;
  if (typeof (headers as { get?: unknown }).get === "function") {
    const value = (headers as { get: (key: string) => string | null }).get(name);
    return value === undefined ? null : value;
  }
  const record = headers as Record<string, string | undefined>;
  const lower = name.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) return record[key] ?? null;
  }
  return null;
}

/**
 * Download an official TinyASR model pack from the Hugging Face repo. This is
 * the ONLY network call in the STT module and it runs exclusively on an
 * explicit user action. The URL is allowlisted, redirects are host-validated,
 * the payload is streamed with a hard 64 MiB cap and idle/overall timeouts,
 * gzip magic is verified and the file is written atomically at 0600 into
 * `<configRoot>/stt/models`.
 */
export async function downloadTinyasrModel(
  configRoot: string,
  input: unknown,
  deps: SttDownloadDeps = {},
): Promise<SttDownloadResult> {
  if (!isPlainObject(input)) throw new SttError("Model download input must be an object", "EINVAL");
  assertKnownKeys(input, new Set(["pack"]), "STT model download");
  if (!isAllowedModelPack(input.pack)) {
    throw new SttError("Model pack must match ^[a-z0-9][a-z0-9-]{0,31}\\.tzf\\.gz$", "EINVAL");
  }
  const pack = input.pack;
  const fetchImpl: SttFetch | undefined = deps.fetch || (typeof globalThis.fetch === "function" ? (globalThis.fetch as unknown as SttFetch) : undefined);
  if (!fetchImpl) throw new SttError("Model download requires a local fetch implementation", "STT_MODEL_DOWNLOAD_FAILED");

  const { bytes } = await fetchOfficialBytes(
    tinyasrModelUrl(pack),
    STT_MODEL_ALLOWED_HOSTS,
    STT_MAX_MODEL_BYTES,
    fetchImpl,
    "STT_MODEL_DOWNLOAD_FAILED",
    "TinyASR model pack",
    { Accept: "application/gzip, application/octet-stream" },
    { idleTimeoutMs: deps.timeoutMs, totalTimeoutMs: deps.totalTimeoutMs },
  );
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throw new SttError("Downloaded model file is not a gzip (.tzf.gz) pack", "STT_BAD_MAGIC");
  }

  const dir = ensureDir(path.join(sttDir(configRoot), STT_MODELS_DIRNAME), 0o700);
  const filePath = writeAtomicFile(dir, pack, bytes, 0o600);
  return { ok: true, pack, filePath, modelDir: dir, bytes: bytes.length };
}

// ---------------------------------------------------------------------------
// One-click TinyASR install (explicit user action; local runtime + model pack)
// ---------------------------------------------------------------------------

function validateArtifactUrl(raw: string, allowedHosts: readonly string[], label: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SttError(`${label} download URL is invalid`, "EINVAL");
  }
  if (url.protocol !== "https:") throw new SttError(`${label} downloads must use HTTPS`, "EINVAL");
  if (!allowedHosts.includes(url.hostname.toLowerCase())) {
    throw new SttError(`${label} downloads are restricted to official hosts (${allowedHosts.join(", ")})`, "EINVAL");
  }
  return url;
}

interface SttDownloadTimeouts {
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
}

interface SttDownloadGuard {
  signal: AbortSignal;
  touch: () => void;
  timedOut: () => boolean;
  run: <T>(promise: Promise<T>) => Promise<T>;
  dispose: () => void;
}

function createSttDownloadGuard(timeouts: SttDownloadTimeouts): SttDownloadGuard {
  const idleMs =
    typeof timeouts.idleTimeoutMs === "number" && Number.isFinite(timeouts.idleTimeoutMs) && timeouts.idleTimeoutMs > 0
      ? timeouts.idleTimeoutMs
      : STT_DOWNLOAD_IDLE_TIMEOUT_MS;
  const totalMs =
    typeof timeouts.totalTimeoutMs === "number" && Number.isFinite(timeouts.totalTimeoutMs) && timeouts.totalTimeoutMs > 0
      ? timeouts.totalTimeoutMs
      : STT_DOWNLOAD_TOTAL_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  let rejectAbort: ((error: Error) => void) | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  abortPromise.catch(() => {});
  const trigger = () => {
    if (timedOut) return;
    timedOut = true;
    try {
      controller.abort();
    } catch {
      // ignore
    }
    rejectAbort?.(new Error("STT download timed out"));
  };
  const touch = () => {
    if (timedOut) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(trigger, Math.max(1, idleMs));
    (idleTimer as any)?.unref?.();
  };
  totalTimer = setTimeout(trigger, Math.max(1, totalMs));
  (totalTimer as any)?.unref?.();
  touch();
  const dispose = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (totalTimer) clearTimeout(totalTimer);
    idleTimer = null;
    totalTimer = null;
  };
  return {
    signal: controller.signal,
    touch,
    timedOut: () => timedOut,
    run: <T>(promise: Promise<T>) => Promise.race([promise, abortPromise]),
    dispose,
  };
}

function responseHasBody(response: SttFetchResponse): boolean {
  const body = response?.body as any;
  return Boolean(body && typeof body.getReader === "function") || typeof response?.arrayBuffer === "function";
}

function concatDownloadChunks(chunks: Uint8Array[]): Uint8Array {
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

async function readSttResponseBytes(
  response: SttFetchResponse,
  maxBytes: number,
  guard: SttDownloadGuard,
  label: string,
  code: SttErrorCode,
): Promise<Uint8Array> {
  const body = response?.body as any;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        guard.touch();
        let result: { done?: boolean; value?: Uint8Array | ArrayBuffer | null };
        try {
          result = await guard.run(Promise.resolve().then(() => reader.read()));
        } catch {
          if (guard.timedOut()) throw new SttError(`Could not download the ${label} (timed out)`, code);
          throw new SttError(`Could not read the downloaded ${label}`, code);
        }
        if (result?.done) break;
        const raw = result?.value;
        if (!raw || raw.byteLength === 0) continue;
        const chunk = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
        total += chunk.byteLength;
        if (total > maxBytes) {
          try {
            void reader.cancel?.();
          } catch {
            // ignore cancel failure
          }
          throw new SttError(`${label} exceeds ${maxBytes} bytes`, "ETOOLARGE");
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
    return concatDownloadChunks(chunks);
  }
  if (typeof response?.arrayBuffer === "function") {
    let buffer: ArrayBuffer;
    try {
      buffer = await guard.run(Promise.resolve().then(() => (response.arrayBuffer as () => Promise<ArrayBuffer>)()));
    } catch {
      if (guard.timedOut()) throw new SttError(`Could not download the ${label} (timed out)`, code);
      throw new SttError(`Could not read the downloaded ${label}`, code);
    }
    const bytes = new Uint8Array(buffer);
    if (bytes.length > maxBytes) throw new SttError(`${label} exceeds ${maxBytes} bytes`, "ETOOLARGE");
    return bytes;
  }
  throw new SttError(`${label} download returned no body`, code);
}

/**
 * Explicit, allowlisted HTTPS download with manual redirect validation, host
 * checks on every hop, streamed hard byte cap and idle/overall timeouts.
 * Shared by explicit model/runtime installs only; never called from status or
 * transcription.
 */
async function fetchOfficialBytes(
  initialUrl: string,
  allowedHosts: readonly string[],
  maxBytes: number,
  fetchImpl: SttFetch | undefined,
  code: SttErrorCode,
  label: string,
  headers: Record<string, string>,
  timeouts: SttDownloadTimeouts = {},
): Promise<{ bytes: Uint8Array; url: string }> {
  if (!fetchImpl) throw new SttError(`${label} download requires a local fetch implementation`, code);
  const guard = createSttDownloadGuard(timeouts);
  try {
    let currentUrl = validateArtifactUrl(initialUrl, allowedHosts, label).href;
    let response: SttFetchResponse | null = null;
    for (let hop = 0; hop <= STT_MAX_MODEL_REDIRECTS; hop += 1) {
      guard.touch();
      let next: SttFetchResponse;
      try {
        next = await guard.run(Promise.resolve().then(() => fetchImpl(currentUrl, { redirect: "manual", headers, signal: guard.signal })));
      } catch {
        if (guard.timedOut()) throw new SttError(`Could not download the ${label} (timed out)`, code);
        throw new SttError(`Could not download the ${label} (network error)`, code);
      }
      if (!next || typeof next.status !== "number") {
        throw new SttError(`${label} download returned an invalid response`, code);
      }
      if ([301, 302, 303, 307, 308].includes(next.status)) {
        if (hop === STT_MAX_MODEL_REDIRECTS) throw new SttError(`Too many redirects while downloading the ${label}`, code);
        const location = headerValue(next, "location");
        if (!location) throw new SttError(`${label} download redirect is missing a location`, code);
        let resolved: string;
        try {
          resolved = new URL(location, currentUrl).href;
        } catch {
          throw new SttError(`${label} download redirect is invalid`, code);
        }
        currentUrl = validateArtifactUrl(resolved, allowedHosts, label).href;
        continue;
      }
      if (next.status !== 200) throw new SttError(`${label} download failed (HTTP ${next.status})`, code);
      response = next;
      break;
    }
    if (!response) throw new SttError(`${label} download did not complete`, code);

    const finalUrl = response.url ? validateArtifactUrl(response.url, allowedHosts, label) : new URL(currentUrl);
    if (!allowedHosts.includes(finalUrl.hostname.toLowerCase())) {
      throw new SttError(`${label} download landed on an untrusted host`, "EINVAL");
    }
    const declared = headerValue(response, "content-length");
    if (declared !== null && declared !== "") {
      const size = Number(declared);
      if (!Number.isFinite(size) || size < 0) throw new SttError(`${label} download has an invalid content length`, code);
      if (size > maxBytes) throw new SttError(`${label} exceeds ${maxBytes} bytes`, "ETOOLARGE");
    }
    guard.touch();
    if (!responseHasBody(response)) throw new SttError(`${label} download returned no body`, code);
    const bytes = await readSttResponseBytes(response, maxBytes, guard, label, code);
    return { bytes, url: finalUrl.href };
  } finally {
    guard.dispose();
  }
}

function hasWasmMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d &&
    bytes[4] === 0x01 &&
    bytes[5] === 0x00 &&
    bytes[6] === 0x00 &&
    bytes[7] === 0x00
  );
}

function hasGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function downloadTinyasrBinary(fetchImpl: SttFetch, timeouts: SttDownloadTimeouts = {}): Promise<Uint8Array> {
  const { bytes } = await fetchOfficialBytes(
    STT_TINYASR_WASM_URL,
    STT_TINYASR_BINARY_ALLOWED_HOSTS,
    STT_MAX_BINARY_BYTES,
    fetchImpl,
    "STT_BINARY_DOWNLOAD_FAILED",
    "TinyASR binary",
    { Accept: "application/wasm, application/octet-stream" },
    timeouts,
  );
  if (!hasWasmMagic(bytes)) {
    throw new SttError("Downloaded TinyASR runtime is not a WebAssembly binary", "STT_BAD_MAGIC");
  }
  return bytes;
}

async function downloadTinyasrHelper(
  name: (typeof STT_TINYASR_HELPER_PACKS)[number],
  fetchImpl: SttFetch,
  timeouts: SttDownloadTimeouts = {},
): Promise<Uint8Array> {
  if (!isAllowedHelperPack(name)) throw new SttError("Invalid TinyASR helper model name", "EINVAL");
  const { bytes } = await fetchOfficialBytes(
    tinyasrHelperUrl(name),
    STT_MODEL_ALLOWED_HOSTS,
    STT_MAX_HELPER_BYTES,
    fetchImpl,
    "STT_MODEL_DOWNLOAD_FAILED",
    "TinyASR helper model",
    { Accept: "application/gzip, application/octet-stream" },
    timeouts,
  );
  if (!hasGzipMagic(bytes)) {
    throw new SttError("Downloaded TinyASR helper model is not a gzip pack", "STT_BAD_MAGIC");
  }
  return bytes;
}

async function downloadTinyasrModelBytes(
  pack: string,
  fetchImpl: SttFetch,
  timeouts: SttDownloadTimeouts = {},
): Promise<Uint8Array> {
  if (!isAllowedModelPack(pack)) throw new SttError("Invalid TinyASR model pack name", "EINVAL");
  const { bytes } = await fetchOfficialBytes(
    tinyasrModelUrl(pack),
    STT_MODEL_ALLOWED_HOSTS,
    STT_MAX_MODEL_BYTES,
    fetchImpl,
    "STT_MODEL_DOWNLOAD_FAILED",
    "TinyASR model pack",
    { Accept: "application/gzip, application/octet-stream" },
    timeouts,
  );
  if (!hasGzipMagic(bytes)) {
    throw new SttError("Downloaded model file is not a gzip (.tzf.gz) pack", "STT_BAD_MAGIC");
  }
  return bytes;
}

/**
 * One explicit user action: download the pinned official TinyASR runtime
 * (WebAssembly build) and helper models plus the requested official model pack,
 * validate every payload before writing anything, store them atomically under
 * `<configRoot>/stt/bin` (0700 dir, 0700 runner, 0600 wasm) and
 * `<configRoot>/stt/models` (0700 dir, 0600 files), then point the local STT
 * config at the installed runtime and model. No network happens later during
 * transcription.
 */
export async function installTinyasr(
  configRoot: string,
  input: unknown,
  deps: SttDownloadDeps & { onStep?: (step: SttInstallStep) => void } = {},
): Promise<SttDownloadResult> {
  if (!isPlainObject(input)) throw new SttError("TinyASR install input must be an object", "EINVAL");
  assertKnownKeys(input, new Set(["pack", "installBinary"]), "STT TinyASR install");
  if (input.installBinary !== undefined && typeof input.installBinary !== "boolean") {
    throw new SttError("STT installBinary must be a boolean", "EINVAL");
  }
  const rawPack = input.pack;
  const pack = rawPack === undefined || rawPack === null || rawPack === "" ? STT_TINYASR_DEFAULT_PACK : rawPack;
  if (!isAllowedModelPack(pack)) {
    throw new SttError("Model pack must match ^[a-z0-9][a-z0-9-]{0,31}\\.tzf\\.gz$", "EINVAL");
  }
  const fetchImpl: SttFetch | undefined = deps.fetch || (typeof globalThis.fetch === "function" ? (globalThis.fetch as unknown as SttFetch) : undefined);
  if (!fetchImpl) throw new SttError("TinyASR install requires a local fetch implementation", "STT_BINARY_DOWNLOAD_FAILED");
  const onStep = typeof deps.onStep === "function" ? deps.onStep : () => {};
  const root = normalizeRoot(configRoot);

  onStep("binary");
  const timeouts: SttDownloadTimeouts = { idleTimeoutMs: deps.timeoutMs, totalTimeoutMs: deps.totalTimeoutMs };
  const wasmBytes = await downloadTinyasrBinary(fetchImpl, timeouts);
  onStep("helpers");
  const vadBytes = await downloadTinyasrHelper("silero_vad.onnx.gz", fetchImpl, timeouts);
  const tinylidBytes = await downloadTinyasrHelper("tinylid.bin.gz", fetchImpl, timeouts);
  onStep("model");
  const modelBytes = await downloadTinyasrModelBytes(pack, fetchImpl, timeouts);
  onStep("configure");

  const basePath = sttDir(root);
  const baseExisted = existsSync(basePath);
  const binDirPath = path.join(basePath, STT_BIN_DIRNAME);
  const modelsDirPath = path.join(basePath, STT_MODELS_DIRNAME);
  const binExisted = existsSync(binDirPath);
  const modelsExisted = existsSync(modelsDirPath);
  let binDir = binDirPath;
  let modelsDir = modelsDirPath;
  let runnerPath = path.join(binDirPath, STT_TINYASR_RUNNER_FILENAME);
  let wasmPath = path.join(binDirPath, STT_TINYASR_WASM_FILENAME);
  let helperPaths = STT_TINYASR_HELPER_PACKS.map((name) => path.join(modelsDirPath, name));
  let modelPath = path.join(modelsDirPath, pack);
  const targets = [runnerPath, wasmPath, ...helperPaths, modelPath];
  const preexisting = new Set(targets.filter((file) => existsSync(file)));
  const written: string[] = [];
  try {
    ensureDir(basePath, 0o700);
    binDir = ensureDir(binDirPath, 0o700);
    modelsDir = ensureDir(modelsDirPath, 0o700);
    runnerPath = path.join(binDir, STT_TINYASR_RUNNER_FILENAME);
    wasmPath = path.join(binDir, STT_TINYASR_WASM_FILENAME);
    helperPaths = STT_TINYASR_HELPER_PACKS.map((name) => path.join(modelsDir, name));
    modelPath = path.join(modelsDir, pack);
    writeAtomicFile(binDir, STT_TINYASR_RUNNER_FILENAME, Buffer.from(STT_TINYASR_RUNNER_SOURCE, "utf8"), 0o700);
    written.push(runnerPath);
    writeAtomicFile(binDir, STT_TINYASR_WASM_FILENAME, wasmBytes, 0o600);
    written.push(wasmPath);
    writeAtomicFile(modelsDir, "silero_vad.onnx.gz", vadBytes, 0o600);
    written.push(helperPaths[0]);
    writeAtomicFile(modelsDir, "tinylid.bin.gz", tinylidBytes, 0o600);
    written.push(helperPaths[1]);
    writeAtomicFile(modelsDir, pack, modelBytes, 0o600);
    written.push(modelPath);

    const current = loadSttConfig(root);
    saveSttConfig(root, {
      ...current,
      provider: "telegram-tinyasr",
      tinyasr: {
        ...current.tinyasr,
        binPath: runnerPath,
        modelDir: modelsDir,
        modelPack: pack,
      },
    });
    onStep("done");
    return {
      ok: true,
      pack,
      filePath: modelPath,
      modelDir: modelsDir,
      bytes: modelBytes.length,
      binaryPath: runnerPath,
      binDir,
      binaryBytes: wasmBytes.length,
      helpers: [...STT_TINYASR_HELPER_PACKS],
      platform: `${process.platform}-${process.arch}`,
    };
  } catch (error) {
    for (const file of written) {
      if (preexisting.has(file)) continue;
      try {
        if (existsSync(file)) unlinkSync(file);
      } catch {
        // best-effort rollback of files created by this failed install
      }
    }
    try {
      if (!preexisting.has(runnerPath) && existsSync(binDir) && readdirSync(binDir).length === 0) {
        rmSync(binDir, { recursive: true, force: true });
      }
      if (!modelsExisted && existsSync(modelsDir) && readdirSync(modelsDir).length === 0) {
        rmSync(modelsDir, { recursive: true, force: true });
      }
      if (!binExisted && !baseExisted && existsSync(basePath) && readdirSync(basePath).length === 0) {
        rmSync(basePath, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup failure
    }
    if (error instanceof SttError) throw error;
    throw new SttError("Could not install TinyASR locally", "EIO");
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

interface NormalizedTranscribeInput {
  wavBase64: string;
  language?: string;
  providerOverride?: SttConcreteProvider;
}

function normalizeTranscribeInput(input: unknown): NormalizedTranscribeInput {
  if (!isPlainObject(input)) throw new SttError("Transcription input must be an object", "EINVAL");
  assertKnownKeys(input, new Set(["wavBase64", "language", "providerOverride"]), "transcription");
  if (typeof input.wavBase64 !== "string" || !input.wavBase64) {
    throw new SttError("Audio data is required", "EINVAL");
  }
  if (input.wavBase64.length > Math.ceil(WAV_MAX_BYTES / 3) * 4) {
    throw new SttError(`WAV cannot exceed ${WAV_MAX_BYTES} bytes`, "ETOOLARGE");
  }
  if (!isStrictBase64(input.wavBase64)) {
    throw new SttError("Audio data must be valid base64", "EINVAL");
  }
  let language: string | undefined;
  if (input.language !== undefined && input.language !== null && input.language !== "") {
    if (typeof input.language !== "string") throw new SttError("STT language must be a string", "EINVAL");
    const raw = input.language.trim();
    if (raw && raw !== "auto") {
      if (!STT_LANGUAGE_RE.test(raw)) throw new SttError("STT language must be 'auto' or a language code such as en/ru", "EINVAL");
      language = raw;
    }
  }
  let providerOverride: SttConcreteProvider | undefined;
  if (input.providerOverride !== undefined && input.providerOverride !== null && input.providerOverride !== "") {
    if (typeof input.providerOverride !== "string" || !(STT_CONCRETE_PROVIDERS as readonly string[]).includes(input.providerOverride)) {
      throw new SttError("providerOverride must be telegram-tinyasr or whisper-cpp (local providers only)", "EINVAL");
    }
    providerOverride = input.providerOverride as SttConcreteProvider;
  }
  return { wavBase64: input.wavBase64, ...(language ? { language } : {}), ...(providerOverride ? { providerOverride } : {}) };
}

function writeTempWav(tmpDir: string, wav: Uint8Array): string {
  ensureDir(tmpDir, 0o700);
  const file = path.join(tmpDir, `stt-${randomBytes(8).toString("hex")}.wav`);
  let fd = -1;
  try {
    fd = openSync(file, "wx", 0o600);
    let offset = 0;
    while (offset < wav.length) offset += writeSync(fd, wav, offset, wav.length - offset);
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    try {
      chmodSync(file, 0o600);
    } catch {
      // best effort
    }
    return file;
  } catch (error) {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (existsSync(file)) unlinkSync(file);
    } catch {
      // ignore
    }
    if (error instanceof SttError) throw error;
    throw new SttError("Could not write temporary audio file", "EIO");
  }
}

export class SttService {
  private readonly getRoot: () => string;
  private readonly env: Record<string, string | undefined>;
  private readonly exec: SttExec;
  private readonly fetchImpl?: SttFetch;
  private readonly now: () => number;
  private active = false;
  private cancelled = false;
  private currentHandle: SttExecHandle | null = null;

  constructor(options: SttServiceOptions) {
    const rootOption = options.configRoot;
    if (typeof rootOption === "function") this.getRoot = () => normalizeRoot(rootOption());
    else this.getRoot = () => normalizeRoot(rootOption);
    this.env = options.env || process.env;
    this.exec = options.exec || defaultExec;
    this.fetchImpl = options.fetch;
    this.now = options.now || (() => Date.now());
    this.sweepTmp();
  }

  private root(): string {
    return this.getRoot();
  }

  private sweepTmp(): void {
    try {
      sweepStaleSttTmpFiles(this.root());
    } catch {
      // stale-temp sweep must never prevent service startup
    }
  }

  getConfig(): SttConfig {
    return loadSttConfig(this.root());
  }

  setConfig(input: unknown): SttConfig {
    return saveSttConfig(this.root(), input);
  }

  status(): SttStatus {
    const root = this.root();
    return buildSttStatus(root, loadSttConfig(root), this.env);
  }

  cancel(): { cancelled: boolean } {
    if (!this.active) return { cancelled: false };
    this.cancelled = true;
    try {
      this.currentHandle?.kill();
    } catch {
      // process already exited
    }
    return { cancelled: true };
  }

  private async runTinyasr(
    binPath: string,
    modelPath: string,
    wavPath: string,
    language: string,
  ): Promise<{ text: string; language?: string }> {
    const args = ["--model", modelPath, "--language", language, "--input", wavPath, "--json"];
    // The one-click installer writes a local Node runner next to the official
    // TinyASR WebAssembly build. Spawn it with the current Node/Electron binary
    // in Node mode so it works on every OS without a system Node dependency.
    const runner = isTinyasrRunnerPath(this.root(), binPath);
    const execFile = runner ? process.execPath : binPath;
    const execArgs = runner ? [binPath, ...args] : args;
    const execOptions: SttExecOptions = { timeoutMs: STT_TRANSCRIBE_TIMEOUT_MS, maxBuffer: STT_MAX_OUTPUT_BYTES };
    if (runner) execOptions.env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    let handle: SttExecHandle;
    try {
      handle = this.exec(execFile, execArgs, execOptions);
    } catch (error) {
      throw mapExecFailure(error, "TinyASR", this.cancelled);
    }
    this.currentHandle = handle;
    try {
      const result = await handle.promise;
      return parseTinyasrOutput(result?.stdout ?? "");
    } catch (error) {
      throw mapExecFailure(error, "TinyASR", this.cancelled);
    } finally {
      if (this.currentHandle === handle) this.currentHandle = null;
    }
  }

  private async runWhisper(
    binPath: string,
    modelPath: string,
    wavPath: string,
    language: string,
  ): Promise<{ text: string }> {
    const outDir = path.join(sttTmpDir(this.root()), `whisper-${randomBytes(8).toString("hex")}`);
    ensureDir(outDir, 0o700);
    const outBase = path.join(outDir, "out");
    const args = ["-m", modelPath, "-f", wavPath, "-nt", "-oj", "-of", outBase];
    if (language && language !== "auto") args.push("-l", language);
    try {
      let handle: SttExecHandle;
      try {
        handle = this.exec(binPath, args, { timeoutMs: STT_TRANSCRIBE_TIMEOUT_MS, maxBuffer: STT_MAX_OUTPUT_BYTES });
      } catch (error) {
        throw mapExecFailure(error, "whisper.cpp", this.cancelled);
      }
      this.currentHandle = handle;
      try {
        await handle.promise;
      } catch (error) {
        throw mapExecFailure(error, "whisper.cpp", this.cancelled);
      } finally {
        if (this.currentHandle === handle) this.currentHandle = null;
      }
      return parseWhisperOutput(outBase);
    } finally {
      try {
        rmSync(outDir, { recursive: true, force: true });
      } catch {
        // best effort cleanup of temporary whisper output
      }
    }
  }

  async transcribe(input: unknown): Promise<SttTranscribeResult> {
    if (this.active) throw new SttError("Speech recognition is already running", "STT_BUSY");
    this.sweepTmp();
    const normalized = normalizeTranscribeInput(input);

    let wavBytes: Uint8Array;
    try {
      wavBytes = base64ToBytes(normalized.wavBase64);
    } catch (error) {
      if (error instanceof WavError) {
        throw new SttError(error.message, error.code === "ETOOLARGE" ? "ETOOLARGE" : "EINVAL");
      }
      throw error;
    }
    if (wavBytes.length > WAV_MAX_BYTES) throw new SttError(`WAV cannot exceed ${WAV_MAX_BYTES} bytes`, "ETOOLARGE");

    let converted: ReturnType<typeof convertToSttWav>;
    try {
      converted = convertToSttWav(wavBytes);
    } catch (error) {
      if (error instanceof WavError) {
        throw new SttError(error.message, error.code === "ETOOLARGE" ? "ETOOLARGE" : "STT_INVALID_AUDIO");
      }
      throw error;
    }

    const root = this.root();
    const config = loadSttConfig(root);
    const status = buildSttStatus(root, config, this.env);
    const resolvedLanguage = normalized.language || (config.language !== "auto" ? config.language : "auto");
    const chain: SttConcreteProvider[] = normalized.providerOverride
      ? [normalized.providerOverride]
      : providerChainFor(config);

    // If none of the selected local providers is installed, return a structured
    // setup error without creating any temporary audio file.
    const unavailable = chain.map((provider) => {
      const providerStatus = provider === "telegram-tinyasr" ? status.tinyasr : status.whisper;
      if (providerStatus.available && providerStatus.binPath && providerStatus.modelPath) return null;
      const attempt: SttAttempt = {
        provider,
        ok: false,
        skipped: true,
        code: providerStatus.errorCode || "STT_UNAVAILABLE",
        error: providerStatus.error || "Local provider is unavailable",
        elapsedMs: 0,
      };
      return attempt;
    });
    if (unavailable.every((attempt): attempt is SttAttempt => attempt !== null)) {
      const primary = unavailable[0];
      return {
        ok: false,
        code: primary.code || "STT_UNAVAILABLE",
        error: primary.error || "No local speech-to-text provider is available in this build.",
        durationMs: converted.durationMs,
        elapsedMs: 0,
        attempts: unavailable,
      };
    }

    this.active = true;
    this.cancelled = false;
    const started = this.now();
    const attempts: SttAttempt[] = [];
    let wavPath = "";
    try {
      wavPath = writeTempWav(sttTmpDir(root), converted.wav);
      for (const provider of chain) {
        if (this.cancelled) {
          attempts.push({ provider, ok: false, code: "STT_CANCELLED", error: "Speech recognition cancelled", elapsedMs: 0 });
          return {
            ok: false,
            code: "STT_CANCELLED",
            error: "Speech recognition cancelled",
            durationMs: converted.durationMs,
            elapsedMs: this.now() - started,
            attempts,
          };
        }
        const providerStatus = provider === "telegram-tinyasr" ? status.tinyasr : status.whisper;
        if (!providerStatus.available || !providerStatus.binPath) {
          attempts.push({
            provider,
            ok: false,
            skipped: true,
            code: providerStatus.errorCode || "STT_UNAVAILABLE",
            error: providerStatus.error || "Local provider is unavailable",
            elapsedMs: 0,
          });
          continue;
        }
        try {
          let text = "";
          let detectedLanguage: string | undefined;
          if (provider === "telegram-tinyasr") {
            const out = await this.runTinyasr(
              providerStatus.binPath,
              providerStatus.modelPath as string,
              wavPath,
              resolvedLanguage,
            );
            text = out.text;
            detectedLanguage = out.language;
          } else {
            const out = await this.runWhisper(
              providerStatus.binPath,
              providerStatus.modelPath as string,
              wavPath,
              resolvedLanguage,
            );
            text = out.text;
          }
          const elapsedMs = this.now() - started;
          attempts.push({ provider, ok: true, elapsedMs });
          const language = detectedLanguage || (resolvedLanguage !== "auto" ? resolvedLanguage : undefined);
          return {
            ok: true,
            text,
            provider,
            ...(language ? { language } : {}),
            durationMs: converted.durationMs,
            elapsedMs,
            attempts,
          };
        } catch (error) {
          const failure =
            error instanceof SttError
              ? error
              : new SttError("Local speech recognition failed", provider === "telegram-tinyasr" ? "TINYASR_FAILED" : "WHISPER_FAILED");
          attempts.push({
            provider,
            ok: false,
            code: failure.code,
            error: failure.message,
            elapsedMs: this.now() - started,
          });
          if (failure.code === "STT_CANCELLED" || this.cancelled) {
            return {
              ok: false,
              code: "STT_CANCELLED",
              error: "Speech recognition cancelled",
              durationMs: converted.durationMs,
              elapsedMs: this.now() - started,
              attempts,
            };
          }
        }
      }
      const lastFailure = [...attempts].reverse().find((attempt) => attempt.code !== "TINYASR_UNAVAILABLE" && attempt.code !== "WHISPER_UNAVAILABLE" && attempt.code !== "MODEL_MISSING");
      const firstSkipped = attempts.find((attempt) => attempt.skipped);
      const code = lastFailure?.code || firstSkipped?.code || "STT_UNAVAILABLE";
      const error =
        lastFailure?.error ||
        firstSkipped?.error ||
        attempts[attempts.length - 1]?.error ||
        "No local speech-to-text provider is available. Configure Telegram TinyASR or local whisper.cpp in Settings → Voice & Speech.";
      return {
        ok: false,
        code,
        error,
        durationMs: converted.durationMs,
        elapsedMs: this.now() - started,
        attempts,
      };
    } finally {
      if (wavPath) {
        try {
          if (existsSync(wavPath)) unlinkSync(wavPath);
        } catch {
          // best effort cleanup of temporary audio
        }
      }
      this.currentHandle = null;
      this.active = false;
      this.cancelled = false;
    }
  }

  async downloadModel(input: unknown, options: SttInstallOptions = {}): Promise<SttDownloadResult> {
    if (isPlainObject(input) && input.installBinary === true) {
      return installTinyasr(this.root(), input, { fetch: this.fetchImpl, now: this.now, onStep: options.onStep });
    }
    return downloadTinyasrModel(this.root(), input, { fetch: this.fetchImpl, now: this.now });
  }

  async installTinyasr(input: unknown, options: SttInstallOptions = {}): Promise<SttDownloadResult> {
    return installTinyasr(this.root(), input, {
      fetch: this.fetchImpl,
      now: this.now,
      onStep: options.onStep,
    });
  }
}

export function createSttService(options: SttServiceOptions): SttService {
  return new SttService(options);
}
