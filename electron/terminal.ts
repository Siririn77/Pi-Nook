import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

export interface TerminalCreateRequest {
  cwd?: string;
  cols?: number;
  rows?: number;
}

export interface TerminalSessionInfo {
  id: string;
  cwd: string;
  shell: string;
  pid: number;
  cols: number;
  rows: number;
}

export interface TerminalDataEvent {
  id: string;
  data: string;
}

export interface TerminalExitEvent {
  id: string;
  exitCode: number;
  signal?: number;
}

export interface TerminalManagerOptions {
  projectRoot: string;
  isPackaged: boolean;
  resourcesPath: string;
  onData: (event: TerminalDataEvent) => void;
  onExit: (event: TerminalExitEvent) => void;
  log?: (message: string) => void;
  maxTerminals?: number;
}

interface PtyProcess {
  pid: number;
  cols: number;
  rows: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(callback: (data: string) => void): { dispose?: () => void };
  onExit(callback: (event: { exitCode: number; signal?: number }) => void): { dispose?: () => void };
}

interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
      encoding?: string | null;
    },
  ): PtyProcess;
}

interface SessionEntry {
  id: string;
  info: TerminalSessionInfo;
  pty: PtyProcess;
  exited: boolean;
}

const DEFAULT_COLS = 100;
const DEFAULT_ROWS = 24;
const MAX_TERMINALS = 8;
const MAX_INPUT_CHARS = 1024 * 1024;
const MIN_COLS = 2;
const MAX_COLS = 500;
const MIN_ROWS = 1;
const MAX_ROWS = 300;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function isDirectory(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

export function resolveTerminalCwd(input?: string): string {
  const home = homedir() || "/";
  if (typeof input === "string" && input.trim()) {
    const resolved = path.resolve(input.trim());
    if (isDirectory(resolved)) return resolved;
  }
  return home;
}

export interface TerminalShellResolution {
  executable: string;
  args: string[];
  label: string;
}

type ShellExists = (candidate: string) => boolean;

function fileExists(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() !== lower) continue;
    const value = env[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function windowsBasename(candidate: string): string {
  return path.win32.basename(candidate);
}

function argsForShell(label: string): string[] {
  const lower = label.toLowerCase();
  if (lower === "bash" || lower === "bash.exe" || lower === "zsh" || lower === "zsh.exe") return ["-l"];
  if (lower === "cmd" || lower === "cmd.exe") return ["/d"];
  if (lower === "pwsh" || lower === "pwsh.exe" || lower === "powershell" || lower === "powershell.exe") return ["-NoLogo"];
  return [];
}

function windowsExtensions(env: NodeJS.ProcessEnv): string[] {
  const raw = envValue(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD";
  const exts = raw.split(";").map((value) => value.trim()).filter(Boolean);
  if (!exts.some((ext) => ext.toLowerCase() === ".exe")) exts.push(".EXE");
  return exts;
}

function resolveWindowsExecutable(candidate: string, env: NodeJS.ProcessEnv, exists: ShellExists): string | null {
  const cleaned = candidate.trim().replace(/^"|"$/g, "");
  if (!cleaned) return null;
  const exts = windowsExtensions(env);
  const basename = path.win32.basename(cleaned);
  const candidateHasExt = /\.[a-zA-Z0-9]+$/.test(basename);
  const withExtensions = (base: string): string | null => {
    const variants = candidateHasExt ? [base] : [base, ...exts.map((ext) => `${base}${ext}`)];
    for (const variant of variants) {
      if (exists(variant)) return variant;
    }
    return null;
  };
  if (/[\\/]/.test(cleaned) || /^[a-zA-Z]:/.test(cleaned)) {
    return withExtensions(cleaned);
  }
  const pathValue = envValue(env, "PATH") || "";
  const dirs = pathValue
    .split(";")
    .map((entry) => entry.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  for (const dir of dirs) {
    const found = withExtensions(path.win32.join(dir, cleaned));
    if (found) return found;
  }
  return null;
}

/**
 * Resolve the interactive shell for the current platform.
 *
 * Windows never falls back to POSIX bash: explicit PI_NOOK_TERMINAL_SHELL,
 * then ComSpec/cmd.exe, then PowerShell/pwsh, then cmd.exe as the last resort.
 * POSIX keeps the existing bash/zsh/$SHELL resolution order.
 */
export function resolveTerminalShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: ShellExists = fileExists,
): TerminalShellResolution {
  if (platform === "win32") {
    const configured = envValue(env, "PI_NOOK_TERMINAL_SHELL");
    if (configured) {
      const resolved = resolveWindowsExecutable(configured, env, exists);
      if (resolved) {
        const label = windowsBasename(resolved);
        return { executable: resolved, args: argsForShell(label), label };
      }
    }
    const comspec = envValue(env, "ComSpec");
    if (comspec) {
      const resolved = resolveWindowsExecutable(comspec, env, exists);
      if (resolved) {
        const label = windowsBasename(resolved);
        return { executable: resolved, args: argsForShell(label), label };
      }
    }
    const systemRoot = envValue(env, "SystemRoot") || envValue(env, "WINDIR");
    if (systemRoot) {
      const cmdPath = path.win32.join(systemRoot, "System32", "cmd.exe");
      if (exists(cmdPath)) return { executable: cmdPath, args: ["/d"], label: "cmd.exe" };
    }
    const cmdOnPath = resolveWindowsExecutable("cmd.exe", env, exists);
    if (cmdOnPath) {
      return { executable: cmdOnPath, args: ["/d"], label: windowsBasename(cmdOnPath) || "cmd.exe" };
    }
    for (const name of ["pwsh.exe", "pwsh", "powershell.exe", "powershell"]) {
      const resolved = resolveWindowsExecutable(name, env, exists);
      if (resolved) {
        const label = windowsBasename(resolved);
        return { executable: resolved, args: argsForShell(label), label };
      }
    }
    if (systemRoot) {
      const psPath = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      if (exists(psPath)) return { executable: psPath, args: ["-NoLogo"], label: "powershell.exe" };
    }
    // Last resort: let the OS resolve cmd.exe from PATH. Never use bash on Windows.
    const fallback = comspec && exists(comspec) ? comspec : "cmd.exe";
    return { executable: fallback, args: ["/d"], label: "cmd.exe" };
  }
  const candidates = [env.PI_NOOK_TERMINAL_SHELL, "/bin/bash", env.SHELL, "/bin/sh"].filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  for (const candidate of candidates) {
    if (!exists(candidate)) continue;
    const label = path.basename(candidate);
    const login = label === "bash" || label === "zsh";
    return { executable: candidate, args: login ? ["-l"] : [], label };
  }
  // Last resort: let the OS resolve from PATH.
  return { executable: "bash", args: ["-l"], label: "bash" };
}

function terminalEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  // The shell should behave like a normal user shell, not inherit internal runtime flags.
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  delete env.PI_NOOK_EMBEDDED;
  delete env.PI_NOOK_SWARM_URL;
  delete env.PI_NOOK_SWARM_TOKEN;
  delete env.PI_NOOK_SWARM_PARENT;
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.TERM_PROGRAM = "PiNook";
  return env;
}

export class TerminalManager {
  private readonly options: TerminalManagerOptions;
  private readonly sessions = new Map<string, SessionEntry>();
  private ptyModule: PtyModule | null = null;
  private readonly maxTerminals: number;

  constructor(options: TerminalManagerOptions) {
    this.options = options;
    this.maxTerminals = Math.max(1, options.maxTerminals ?? MAX_TERMINALS);
  }

  private log(message: string): void {
    this.options.log?.(message);
  }

  private loadPty(): PtyModule {
    if (this.ptyModule) return this.ptyModule;
    try {
      const base = this.options.isPackaged
        ? path.join(this.options.resourcesPath, "terminal", "index.cjs")
        : path.join(this.options.projectRoot, "index.cjs");
      const req = createRequire(base);
      const mod = req("@lydell/node-pty") as PtyModule;
      if (!mod || typeof mod.spawn !== "function") {
        throw new Error("@lydell/node-pty did not export spawn()");
      }
      this.ptyModule = mod;
      return mod;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Terminal runtime unavailable: ${message}`);
    }
  }

  create(request: TerminalCreateRequest = {}): TerminalSessionInfo {
    const pty = this.loadPty();
    const cwd = resolveTerminalCwd(request.cwd);
    const cols = clampInt(request.cols, MIN_COLS, MAX_COLS, DEFAULT_COLS);
    const rows = clampInt(request.rows, MIN_ROWS, MAX_ROWS, DEFAULT_ROWS);
    const shell = resolveTerminalShell();
    const id = randomUUID();
    let child: PtyProcess;
    try {
      child = pty.spawn(shell.executable, shell.args, {
        name: "xterm-256color",
        cols,
        rows,
        cwd,
        env: terminalEnv(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to start ${shell.label}: ${message}`);
    }

    const info: TerminalSessionInfo = {
      id,
      cwd,
      shell: shell.label,
      pid: child.pid,
      cols,
      rows,
    };
    const entry: SessionEntry = { id, info, pty: child, exited: false };
    this.sessions.set(id, entry);

    child.onData((data) => {
      if (typeof data === "string" && data.length > 0) {
        this.options.onData({ id, data });
      }
    });
    child.onExit((event) => {
      if (entry.exited) return;
      entry.exited = true;
      if (this.sessions.get(id) === entry) this.sessions.delete(id);
      const exitCode = Number.isFinite(Number(event?.exitCode)) ? Number(event.exitCode) : 0;
      const signal = Number.isFinite(Number(event?.signal)) ? Number(event.signal) : undefined;
      this.options.onExit({ id, exitCode, signal });
    });

    // Keep the number of live shells bounded.
    while (this.sessions.size > this.maxTerminals) {
      const oldestId = this.sessions.keys().next().value as string | undefined;
      if (!oldestId || oldestId === id) break;
      this.kill(oldestId);
    }
    return info;
  }

  write(id: string, data: string): boolean {
    if (typeof id !== "string" || typeof data !== "string" || data.length === 0) return false;
    if (data.length > MAX_INPUT_CHARS) return false;
    const entry = this.sessions.get(id);
    if (!entry || entry.exited) return false;
    try {
      entry.pty.write(data);
      return true;
    } catch (error) {
      this.log(`write failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  resize(id: string, cols: unknown, rows: unknown): boolean {
    if (typeof id !== "string") return false;
    const entry = this.sessions.get(id);
    if (!entry || entry.exited) return false;
    const nextCols = clampInt(cols, MIN_COLS, MAX_COLS, entry.info.cols);
    const nextRows = clampInt(rows, MIN_ROWS, MAX_ROWS, entry.info.rows);
    if (nextCols === entry.info.cols && nextRows === entry.info.rows) return true;
    try {
      entry.pty.resize(nextCols, nextRows);
      entry.info.cols = nextCols;
      entry.info.rows = nextRows;
      return true;
    } catch (error) {
      this.log(`resize failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  kill(id: string): boolean {
    if (typeof id !== "string") return false;
    const entry = this.sessions.get(id);
    if (!entry) return false;
    this.sessions.delete(id);
    try {
      entry.pty.kill();
    } catch (error) {
      entry.exited = true;
      this.log(`kill failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return true;
  }

  killAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.kill(id);
    }
  }

  list(): TerminalSessionInfo[] {
    return [...this.sessions.values()].map((entry) => ({ ...entry.info }));
  }
}
