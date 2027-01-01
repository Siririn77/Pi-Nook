import {
  chmodSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
  type Dirent,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { defaultPiNookAgentDir, resolveSessionRoot } from "./pi-binary.ts";
import { isPlainRecord, quarantineStoreFile, readJsonStore } from "./safe-json-store.ts";

export interface MigrationResult {
  source: string;
  destination: string;
  copied: number;
  skipped: number;
  total: number;
}

export interface MigrationInfo {
  legacyAgentDir: string;
  legacySessionRoot: string;
  nookAgentDir: string;
  nookSessionRoot: string;
  legacyAvailable: boolean;
  legacySessionCount: number;
  nookSessionCount: number;
}

const DEFAULT_SETTINGS = {
  defaultProvider: "ollama-cloud",
  defaultModel: "deepseek-v4.1-flash:1214",
  defaultThinkingLevel: "max",
  modelThinkingLevels: {
    "ollama-cloud/deepseek-v4.1-flash:1214": "max",
  },
};

const MAX_MIGRATION_JSON_BYTES = 16 * 1024 * 1024;
const PREFIX_CHUNK_BYTES = 64 * 1024;

export function legacyPiAgentDir(): string {
  return process.env.PI_NOOK_LEGACY_AGENT_DIR || path.join(homedir(), ".pi", "agent");
}

export function legacyPiSessionRoot(legacyDir = legacyPiAgentDir()): string {
  const settingsFile = path.join(legacyDir, "settings.json");
  try {
    if (existsSync(settingsFile)) {
      const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
      if (typeof settings?.sessionDir === "string" && settings.sessionDir.trim()) {
        return path.resolve(legacyDir, settings.sessionDir);
      }
    }
  } catch {
    // ignore malformed legacy settings
  }
  return path.join(legacyDir, "sessions");
}

function isFile(file: string): boolean {
  try {
    const stat = lstatSync(file);
    return stat.isFile() || (stat.isSymbolicLink() && statSync(file).isFile());
  } catch {
    return false;
  }
}

function isDir(dir: string): boolean {
  try {
    return existsSync(dir) && statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function fsyncDirectoryBestEffort(dir: string): void {
  let fd = -1;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // directory fsync is unsupported on some filesystems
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

function tempSibling(destination: string): string {
  return path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
}

function writeBytesAtomic(destination: string, data: string | Buffer, mode = 0o600): void {
  const dir = path.dirname(destination);
  mkdirSync(dir, { recursive: true });
  const tmp = tempSibling(destination);
  let fd = -1;
  try {
    fd = openSync(tmp, "wx", mode);
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    let offset = 0;
    while (offset < buffer.length) {
      offset += writeSync(fd, buffer, offset, buffer.length - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    try {
      chmodSync(tmp, mode);
    } catch {
      // best effort
    }
    renameSync(tmp, destination);
    fsyncDirectoryBestEffort(dir);
  } catch (error) {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore cleanup failure
      }
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function copyFileAtomic(source: string, destination: string, modeOverride?: number): void {
  const dir = path.dirname(destination);
  mkdirSync(dir, { recursive: true });
  let mode = modeOverride ?? 0o600;
  if (modeOverride === undefined) {
    try {
      mode = statSync(source).mode & 0o777;
    } catch {
      mode = 0o600;
    }
  }
  const tmp = tempSibling(destination);
  let fd = -1;
  try {
    copyFileSync(source, tmp);
    try {
      chmodSync(tmp, mode);
    } catch {
      // best effort
    }
    fd = openSync(tmp, "r");
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    renameSync(tmp, destination);
    try {
      chmodSync(destination, mode);
    } catch {
      // best effort
    }
    fsyncDirectoryBestEffort(dir);
  } catch (error) {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore cleanup failure
      }
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function fsyncTreeBestEffort(dir: string): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      fsyncTreeBestEffort(full);
    } else if (entry.isFile()) {
      let fd = -1;
      try {
        fd = openSync(full, "r");
        fsyncSync(fd);
      } catch {
        // best effort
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
  }
  fsyncDirectoryBestEffort(dir);
}

function atomicReplaceDir(source: string, destination: string): void {
  const parent = path.dirname(destination);
  mkdirSync(parent, { recursive: true });
  const tmp = `${tempSibling(destination)}.dir`;
  const backup = `${tempSibling(destination)}.old`;
  try {
    cpSync(source, tmp, { recursive: true });
    fsyncTreeBestEffort(tmp);
    const existing = existsSync(destination);
    if (existing) renameSync(destination, backup);
    try {
      renameSync(tmp, destination);
    } catch (error) {
      try {
        if (!existsSync(destination) && existsSync(backup)) renameSync(backup, destination);
      } catch {
        // best effort restore
      }
      throw error;
    }
    fsyncDirectoryBestEffort(parent);
    if (existsSync(backup)) {
      try {
        rmSync(backup, { recursive: true, force: true });
      } catch {
        // old directory cleanup is best effort
      }
    }
  } catch (error) {
    try {
      if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

type JsonFileInspection =
  | { status: "ok"; raw: Record<string, unknown>; text: string }
  | { status: "missing" }
  | { status: "corrupt" | "oversized" | "unsafe"; error: string; backupPath?: string };

function inspectJsonFile(
  file: string,
  options: { quarantine?: boolean; maxBytes?: number } = {},
): JsonFileInspection {
  const result = readJsonStore(file, {
    maxBytes: options.maxBytes ?? MAX_MIGRATION_JSON_BYTES,
    validate: isPlainRecord,
    quarantine: options.quarantine !== false,
  });
  if (result.status === "ok") return { status: "ok", raw: result.raw as Record<string, unknown>, text: result.text };
  if (result.status === "missing") return { status: "missing" };
  return {
    status: result.status,
    error: result.error,
    ...(result.backupPath ? { backupPath: result.backupPath } : {}),
  };
}

function jsonTextParseErrorLooksTruncated(text: string): boolean {
  const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    JSON.parse(cleaned);
    // Valid JSON with an unexpected shape (array/string) is not truncation.
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Unexpected end of JSON input|Unterminated string/i.test(message)) return true;
    const match = /at position (\d+)/i.exec(message);
    if (!match) return false;
    const position = Number(match[1]);
    const trimmedLength = cleaned.trimEnd().length;
    return Number.isFinite(position) && position >= trimmedLength - 1;
  }
}

function isRepairableDamagedJson(
  file: string,
  inspection: Exclude<JsonFileInspection, { status: "ok" | "missing" }>,
  legacySource?: string,
): boolean {
  if (inspection.status === "oversized" || inspection.status === "unsafe") return false;
  let info;
  try {
    const lstat = lstatSync(file);
    if (lstat.isSymbolicLink()) return false;
    info = lstat;
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  if (info.size === 0) return true;
  if (legacySource && isFile(legacySource)) {
    try {
      if (isTruncatedDestination(legacySource, file)) return true;
    } catch {
      // fall through to parse-error heuristic
    }
  }
  try {
    return jsonTextParseErrorLooksTruncated(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
}

function filesSharePrefix(source: string, dest: string, length: number): boolean {
  if (length <= 0) return true;
  let sourceFd = -1;
  let destFd = -1;
  try {
    sourceFd = openSync(source, "r");
    destFd = openSync(dest, "r");
    const sourceBuf = Buffer.alloc(Math.min(PREFIX_CHUNK_BYTES, length));
    const destBuf = Buffer.alloc(sourceBuf.length);
    let offset = 0;
    while (offset < length) {
      const chunk = Math.min(PREFIX_CHUNK_BYTES, length - offset);
      const sourceRead = readBytes(sourceFd, sourceBuf, chunk, offset);
      const destRead = readBytes(destFd, destBuf, chunk, offset);
      if (sourceRead !== chunk || destRead !== chunk) return false;
      if (!sourceBuf.subarray(0, chunk).equals(destBuf.subarray(0, chunk))) return false;
      offset += chunk;
    }
    return true;
  } catch {
    return false;
  } finally {
    if (sourceFd >= 0) {
      try {
        closeSync(sourceFd);
      } catch {
        // ignore
      }
    }
    if (destFd >= 0) {
      try {
        closeSync(destFd);
      } catch {
        // ignore
      }
    }
  }
}

function readBytes(fd: number, buffer: Buffer, length: number, position: number): number {
  let total = 0;
  while (total < length) {
    const bytes = readSync(fd, buffer, total, length - total, position + total);
    if (bytes <= 0) break;
    total += bytes;
  }
  return total;
}

function isTruncatedDestination(source: string, dest: string): boolean {
  try {
    const sourceStat = statSync(source);
    const destStat = lstatSync(dest);
    const destInfo = destStat.isSymbolicLink() ? statSync(dest) : destStat;
    if (!destInfo.isFile()) return true;
    if (sourceStat.size > 0 && destInfo.size === 0) return true;
    if (destInfo.size > 0 && destInfo.size < sourceStat.size && filesSharePrefix(source, dest, destInfo.size)) return true;
    return false;
  } catch {
    return true;
  }
}

function isValidJsonlFile(file: string): boolean {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size === 0) return false;
    const text = readFileSync(file, "utf8");
    let valid = 0;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        JSON.parse(line);
        valid += 1;
      } catch {
        return false;
      }
    }
    return valid > 0;
  } catch {
    return false;
  }
}

function isUsableDestination(source: string, dest: string, kind: "json" | "jsonl" | "file"): boolean {
  if (!isFile(dest)) return false;
  if (isTruncatedDestination(source, dest)) return false;
  if (kind === "json") return inspectJsonFile(dest).status === "ok";
  if (kind === "jsonl") return isValidJsonlFile(dest);
  return true;
}

function copyFileIfMissingOrInvalid(
  source: string,
  destination: string,
  kind: "json" | "jsonl" | "file",
  modeOverride?: number,
): boolean {
  if (!isFile(source)) return false;
  let destinationExists = false;
  try {
    const destInfo = lstatSync(destination);
    destinationExists = destInfo.isFile();
    if (!destinationExists) return false;
  } catch {
    destinationExists = false;
  }
  if (destinationExists) {
    if (isUsableDestination(source, destination, kind)) return false;
    let repairable = false;
    if (kind === "json") {
      const inspection = inspectJsonFile(destination);
      if (inspection.status === "ok" || inspection.status === "missing") return false;
      repairable = isRepairableDamagedJson(destination, inspection, source);
      // Preserve damaged bytes before any fallback or repair rewrite.
      if (inspection.status === "corrupt" && !inspection.backupPath) quarantineStoreFile(destination, "corrupt");
      if (inspection.status === "oversized" && !inspection.backupPath) quarantineStoreFile(destination, "oversized");
    } else {
      repairable = isTruncatedDestination(source, destination);
      quarantineStoreFile(destination, "corrupt");
    }
    // Only missing/zero-byte/prefix-truncated copies are repaired; other
    // corrupt or oversized files stay untouched after quarantine.
    if (!repairable) return false;
  }
  try {
    copyFileAtomic(source, destination, modeOverride);
    return true;
  } catch {
    return false;
  }
}

function isDirCopyComplete(source: string, dest: string): boolean {
  if (!isDir(dest)) return false;
  let entries: Dirent[];
  try {
    entries = readdirSync(source, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    const sourceChild = path.join(source, entry.name);
    const destChild = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      if (!isDirCopyComplete(sourceChild, destChild)) return false;
      continue;
    }
    if (entry.isFile()) {
      if (!isFile(destChild)) return false;
      if (isTruncatedDestination(sourceChild, destChild)) return false;
      continue;
    }
    if (entry.isSymbolicLink()) {
      try {
        lstatSync(destChild);
      } catch {
        return false;
      }
    }
  }
  return true;
}

function copyDirIfMissingOrIncomplete(source: string, destination: string): boolean {
  if (!isDir(source)) return false;
  if (isDirCopyComplete(source, destination)) return false;
  try {
    atomicReplaceDir(source, destination);
    return true;
  } catch {
    return false;
  }
}

function sanitizeLegacySettings(source: string): Record<string, unknown> | null {
  const inspection = inspectJsonFile(source, { quarantine: false });
  if (inspection.status !== "ok") return null;
  const settings: Record<string, unknown> = { ...inspection.raw };
  // TUI-only / old-Pi bookkeeping fields don't apply to Pi Nook.
  delete settings.theme;
  delete settings.tuiMode;
  delete settings.lastChangelogVersion;
  delete settings.extensionChangelogVersions;
  // Never point Nook's live session storage at the legacy Pi session directory;
  // legacyPiSessionRoot() keeps using the original value for explicit imports.
  delete settings.sessionDir;
  return settings;
}

function isSameJsonValue(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function writeDefaultSettings(destination: string, legacySource?: string): void {
  const inspection = inspectJsonFile(destination);
  if (inspection.status === "ok") return;
  if (inspection.status !== "missing") {
    // readJsonStore quarantined the damaged bytes; only missing/zero/truncated
    // settings are repaired with defaults, other damaged files stay untouched.
    if (!isRepairableDamagedJson(destination, inspection, legacySource)) return;
  }
  try {
    writeBytesAtomic(destination, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`, 0o600);
  } catch {
    // best effort
  }
}

function countSessionFiles(root: string): number {
  if (!isDir(root)) return 0;
  let count = 0;
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) count++;
    }
  };
  walk(root);
  return count;
}

/**
 * Create Pi Nook's own agent directory. On first run of the default directory we seed
 * the runtime configuration from the legacy Pi directory (credentials, models, settings,
 * packages, memory and AGENTS.md) so the app works standalone; sessions are never copied
 * here — they are imported explicitly via `importSessionsFromPi`.
 *
 * Seeding is resumable: each item is validated independently (JSON config must parse,
 * destination must not be a zero-byte/prefix-truncated copy), so a crash during a previous
 * first run repairs only the broken items instead of abandoning the remaining legacy seeds.
 */
export function ensurePiNookAgentDir(agentDir: string): { created: boolean; seeded: string[] } {
  const existed = existsSync(agentDir);
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(path.join(agentDir, "memory"), { recursive: true });

  const seeded: string[] = [];
  const isDefaultDir = path.resolve(agentDir) === path.resolve(defaultPiNookAgentDir());
  const settingsDest = path.join(agentDir, "settings.json");
  const legacy = legacyPiAgentDir();

  if (isDefaultDir && isDir(legacy)) {
    const legacySettingsSource = path.join(legacy, "settings.json");
    const legacySettings = sanitizeLegacySettings(legacySettingsSource);
    const existingInspection = inspectJsonFile(settingsDest);
    const existingSettings = existingInspection.status === "ok" ? existingInspection.raw : null;
    const existingIsAutoDefault = existingSettings !== null && isSameJsonValue(existingSettings, DEFAULT_SETTINGS);
    let canReplaceSettings = false;
    if (existingInspection.status === "missing") canReplaceSettings = true;
    else if (existingInspection.status === "ok") canReplaceSettings = existingIsAutoDefault;
    else canReplaceSettings = isRepairableDamagedJson(settingsDest, existingInspection, legacySettingsSource);
    if (legacySettings && canReplaceSettings) {
      try {
        writeBytesAtomic(settingsDest, `${JSON.stringify(legacySettings, null, 2)}\n`, 0o600);
        seeded.push("settings.json");
      } catch {
        // ignore
      }
    }

    for (const filename of ["auth.json", "models.json", "models-store.json", "AGENTS.md"]) {
      const kind = filename === "AGENTS.md" ? "file" : "json";
      const mode = filename === "auth.json" ? 0o600 : undefined;
      if (copyFileIfMissingOrInvalid(path.join(legacy, filename), path.join(agentDir, filename), kind, mode)) {
        seeded.push(filename);
      }
    }

    const legacyMemory = path.join(legacy, "memory");
    if (isDir(legacyMemory)) {
      try {
        let copiedMemory = 0;
        for (const entry of readdirSync(legacyMemory, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          if (
            copyFileIfMissingOrInvalid(
              path.join(legacyMemory, entry.name),
              path.join(agentDir, "memory", entry.name),
              "file",
              entry.name === "soul.md" || entry.name === "01-user.md" ? 0o600 : undefined,
            )
          ) {
            copiedMemory++;
          }
        }
        if (copiedMemory > 0) seeded.push(`memory/ (${copiedMemory})`);
      } catch {
        // ignore
      }
    }

    // Keep user-installed Pi packages (ask-user-question, web access, etc.) available.
    if (isDir(path.join(legacy, "npm"))) {
      if (copyDirIfMissingOrIncomplete(path.join(legacy, "npm"), path.join(agentDir, "npm"))) {
        seeded.push("npm/");
      }
    }
  }

  // Named profile dirs must never receive hardcoded defaults before
  // prepareProfileRuntime can inherit the base profile settings.
  if (isDefaultDir) writeDefaultSettings(settingsDest, path.join(legacy, "settings.json"));

  // Create the session root only after settings seeding/sanitization so a
  // legacy sessionDir never dictates Nook's storage location.
  mkdirSync(resolveSessionRoot(agentDir), { recursive: true });

  return { created: !existed, seeded };
}

export function migrationInfo(agentDir: string): MigrationInfo {
  const legacyAgentDir = legacyPiAgentDir();
  const legacySessionRoot = legacyPiSessionRoot(legacyAgentDir);
  const nookSessionRoot = resolveSessionRoot(agentDir);
  return {
    legacyAgentDir,
    legacySessionRoot,
    nookAgentDir: agentDir,
    nookSessionRoot,
    legacyAvailable: existsSync(legacySessionRoot),
    legacySessionCount: countSessionFiles(legacySessionRoot),
    nookSessionCount: countSessionFiles(nookSessionRoot),
  };
}

/** Copy all sessions from legacy Pi into Pi Nook's session directory (existing valid files are skipped; truncated/invalid copies are repaired). */
export function importSessionsFromPi(agentDir: string): MigrationResult {
  const source = legacyPiSessionRoot();
  const destination = resolveSessionRoot(agentDir);
  const result: MigrationResult = { source, destination, copied: 0, skipped: 0, total: 0 };
  if (!isDir(source)) return result;
  if (path.resolve(source) === path.resolve(destination)) return result;

  mkdirSync(destination, { recursive: true });
  const walk = (relDir: string) => {
    const sourceDir = relDir ? path.join(source, relDir) : source;
    let entries: Dirent[];
    try {
      entries = readdirSync(sourceDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relDir ? path.join(relDir, entry.name) : entry.name;
      if (entry.isDirectory()) {
        walk(rel);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      result.total++;
      const src = path.join(source, rel);
      const dest = path.join(destination, rel);
      if (isUsableDestination(src, dest, "jsonl")) {
        result.skipped++;
        continue;
      }
      try {
        mkdirSync(path.dirname(dest), { recursive: true });
        copyFileAtomic(src, dest);
        try {
          const stat = statSync(src);
          utimesSync(dest, stat.atime, stat.mtime);
        } catch {
          // timestamps are best-effort
        }
        result.copied++;
      } catch {
        result.skipped++;
      }
    }
  };
  walk("");
  return result;
}
