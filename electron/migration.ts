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

function readJsonFileObject(file: string): Record<string, unknown> | null {
  try {
    const stat = lstatSync(file);
    const info = stat.isSymbolicLink() ? statSync(file) : stat;
    if (!info.isFile() || info.size === 0 || info.size > MAX_MIGRATION_JSON_BYTES) return null;
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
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
  if (kind === "json") return readJsonFileObject(dest) !== null;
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
  if (isUsableDestination(source, destination, kind)) return false;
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
  try {
    const raw = JSON.parse(readFileSync(source, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const settings: Record<string, unknown> = { ...raw };
    // TUI-only / old-Pi bookkeeping fields don't apply to Pi Nook.
    delete settings.theme;
    delete settings.tuiMode;
    delete settings.lastChangelogVersion;
    delete settings.extensionChangelogVersions;
    return settings;
  } catch {
    return null;
  }
}

function isSameJsonValue(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function writeDefaultSettings(destination: string): void {
  if (readJsonFileObject(destination) !== null) return;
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
  mkdirSync(resolveSessionRoot(agentDir), { recursive: true });

  const seeded: string[] = [];
  const isDefaultDir = path.resolve(agentDir) === path.resolve(defaultPiNookAgentDir());
  const settingsDest = path.join(agentDir, "settings.json");
  const legacy = legacyPiAgentDir();

  if (isDefaultDir && isDir(legacy)) {
    const legacySettings = sanitizeLegacySettings(path.join(legacy, "settings.json"));
    const existingSettings = readJsonFileObject(settingsDest);
    const existingIsAutoDefault = existingSettings !== null && isSameJsonValue(existingSettings, DEFAULT_SETTINGS);
    if (legacySettings && (!existingSettings || existingIsAutoDefault)) {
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

  writeDefaultSettings(settingsDest);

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
