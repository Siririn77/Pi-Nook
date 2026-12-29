import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync, type Dirent } from "node:fs";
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
    return existsSync(file) && statSync(file).isFile();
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

function copyFileIfMissing(source: string, destination: string): boolean {
  if (!isFile(source) || existsSync(destination)) return false;
  try {
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    return true;
  } catch {
    return false;
  }
}

function copyDirIfMissing(source: string, destination: string): boolean {
  if (!isDir(source) || existsSync(destination)) return false;
  try {
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(source, destination, { recursive: true });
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

function writeDefaultSettings(destination: string): void {
  if (existsSync(destination)) return;
  try {
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`, "utf8");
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
 */
export function ensurePiNookAgentDir(agentDir: string): { created: boolean; seeded: string[] } {
  const existed = existsSync(agentDir);
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(path.join(agentDir, "memory"), { recursive: true });
  mkdirSync(resolveSessionRoot(agentDir), { recursive: true });

  const seeded: string[] = [];
  const isDefaultDir = path.resolve(agentDir) === path.resolve(defaultPiNookAgentDir());
  const settingsDest = path.join(agentDir, "settings.json");
  const fresh = !existsSync(settingsDest) && !existsSync(path.join(agentDir, "auth.json")) && !existsSync(path.join(agentDir, "models.json"));
  const legacy = legacyPiAgentDir();

  if (isDefaultDir && fresh && isDir(legacy)) {
    const legacySettings = sanitizeLegacySettings(path.join(legacy, "settings.json"));
    if (legacySettings) {
      try {
        writeFileSync(settingsDest, `${JSON.stringify(legacySettings, null, 2)}\n`, "utf8");
        seeded.push("settings.json");
      } catch {
        // ignore
      }
    }

    for (const filename of ["auth.json", "models.json", "models-store.json", "AGENTS.md"]) {
      if (copyFileIfMissing(path.join(legacy, filename), path.join(agentDir, filename))) {
        seeded.push(filename);
      }
    }

    const legacyMemory = path.join(legacy, "memory");
    if (isDir(legacyMemory)) {
      try {
        let copiedMemory = 0;
        for (const entry of readdirSync(legacyMemory, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          if (copyFileIfMissing(path.join(legacyMemory, entry.name), path.join(agentDir, "memory", entry.name))) {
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
      if (copyDirIfMissing(path.join(legacy, "npm"), path.join(agentDir, "npm"))) {
        seeded.push("npm/");
      }
    }
  }

  if (!existsSync(settingsDest)) writeDefaultSettings(settingsDest);
  if (!isDefaultDir && fresh) writeDefaultSettings(settingsDest);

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

/** Copy all sessions from legacy Pi into Pi Nook's session directory (existing files are skipped). */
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
      if (existsSync(dest)) {
        result.skipped++;
        continue;
      }
      try {
        mkdirSync(path.dirname(dest), { recursive: true });
        copyFileSync(src, dest);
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
