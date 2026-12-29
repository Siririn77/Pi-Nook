import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export interface Prefs {
  windowBounds?: WindowBounds;
  lastSessionPath?: string | null;
  lastWorkspace?: string | null;
  recentWorkspaces?: string[];
  piBinary?: string;
  agentDir?: string;
}

export function prefsFile(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
  return path.join(base, "pi-nook", "prefs.json");
}

export function loadPrefs(): Prefs {
  try {
    const file = prefsFile();
    if (!existsSync(file)) return {};
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object") return {};
    const prefs: Prefs = {};
    if (raw.windowBounds && typeof raw.windowBounds === "object") {
      const b = raw.windowBounds;
      const width = Number(b.width);
      const height = Number(b.height);
      if (Number.isFinite(width) && Number.isFinite(height) && width >= 800 && height >= 500) {
        prefs.windowBounds = {
          width: Math.round(width),
          height: Math.round(height),
          x: Number.isFinite(Number(b.x)) ? Math.round(Number(b.x)) : undefined,
          y: Number.isFinite(Number(b.y)) ? Math.round(Number(b.y)) : undefined,
          maximized: Boolean(b.maximized),
        };
      }
    }
    if (typeof raw.lastSessionPath === "string" || raw.lastSessionPath === null) {
      prefs.lastSessionPath = raw.lastSessionPath;
    }
    if (typeof raw.lastWorkspace === "string") prefs.lastWorkspace = raw.lastWorkspace;
    if (Array.isArray(raw.recentWorkspaces)) {
      prefs.recentWorkspaces = raw.recentWorkspaces.filter((v: unknown): v is string => typeof v === "string").slice(0, 12);
    }
    if (typeof raw.piBinary === "string") prefs.piBinary = raw.piBinary;
    if (typeof raw.agentDir === "string") prefs.agentDir = raw.agentDir;
    return prefs;
  } catch {
    return {};
  }
}

export function savePrefs(prefs: Prefs): Prefs {
  const merged = { ...loadPrefs(), ...prefs };
  try {
    const file = prefsFile();
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    renameSync(tmp, file);
  } catch (error) {
    process.stderr.write(`[prefs] save failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return merged;
}

export function updatePrefs(patch: Partial<Prefs>): Prefs {
  return savePrefs(patch);
}
