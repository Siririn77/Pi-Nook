import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface MemoryFileInfo {
  name: string;
  size: number;
  mtime: string;
  core: boolean;
  kind: "memory" | "agents";
}

const MAX_MEMORY_BYTES = 1024 * 1024;
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,80}\.(md|txt)$/u;

export function memoryRoot(agentDir: string): string {
  return path.join(agentDir, "memory");
}

function resolveMemoryTarget(agentDir: string, name: string): { file: string; kind: "memory" | "agents"; core: boolean } {
  if (name === "AGENTS.md") {
    return { file: path.join(agentDir, "AGENTS.md"), kind: "agents", core: true };
  }
  if (!NAME_RE.test(name) || name.includes("..") || path.basename(name) !== name) {
    throw new Error(`Invalid memory file name: ${name}`);
  }
  const root = path.resolve(memoryRoot(agentDir));
  const file = path.resolve(root, name);
  if (!file.startsWith(`${root}${path.sep}`)) throw new Error("Memory path escapes memory directory");
  return { file, kind: "memory", core: name === "soul.md" };
}

export function listMemory(agentDir: string): MemoryFileInfo[] {
  const items: MemoryFileInfo[] = [];
  const root = memoryRoot(agentDir);
  const push = (name: string, file: string, kind: "memory" | "agents", core: boolean) => {
    try {
      if (!existsSync(file)) return;
      const stat = statSync(file);
      if (!stat.isFile()) return;
      items.push({ name, size: stat.size, mtime: stat.mtime.toISOString(), core, kind });
    } catch {
      // ignore
    }
  };

  push("soul.md", path.join(root, "soul.md"), "memory", true);
  push("AGENTS.md", path.join(agentDir, "AGENTS.md"), "agents", true);

  if (existsSync(root)) {
    try {
      const names = readdirSync(root)
        .filter((name) => name !== "soul.md" && NAME_RE.test(name))
        .sort((a, b) => a.localeCompare(b));
      for (const name of names) push(name, path.join(root, name), "memory", false);
    } catch {
      // ignore unreadable memory dir
    }
  }
  return items;
}

export function readMemory(agentDir: string, name: string): { name: string; content: string; core: boolean; kind: "memory" | "agents" } {
  const target = resolveMemoryTarget(agentDir, name);
  if (!existsSync(target.file)) throw new Error(`Memory file not found: ${name}`);
  const content = readFileSync(target.file, "utf8");
  return { name, content, core: target.core, kind: target.kind };
}

export function writeMemory(agentDir: string, name: string, content: string): MemoryFileInfo {
  const target = resolveMemoryTarget(agentDir, name);
  if (typeof content !== "string") throw new Error("Memory content must be a string");
  if (Buffer.byteLength(content, "utf8") > MAX_MEMORY_BYTES) {
    throw new Error(`Memory file is too large (max ${MAX_MEMORY_BYTES / 1024} KB)`);
  }
  mkdirSync(path.dirname(target.file), { recursive: true });
  writeFileSync(target.file, content, "utf8");
  const stat = statSync(target.file);
  return {
    name,
    size: stat.size,
    mtime: stat.mtime.toISOString(),
    core: target.core,
    kind: target.kind,
  };
}
