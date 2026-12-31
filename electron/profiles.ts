/**
 * Agent Profiles v2 — isolated personas/configs living in sibling profile
 * directories. Canonical protected docs are the runtime memory docs
 * (memory/soul.md, memory/01-user.md) and AGENTS.md; legacy root mirrors
 * (SOUL.md / USER.md / soul.md / 01-user.md) are still read and migrated.
 * Secrets are never cloned into exports/imports; runtime activation inherits
 * missing default auth via a symlink so a fresh profile can run immediately.
 */
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveSessionRoot } from "./pi-binary.ts";

export interface ProfileInfo {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  active: boolean;
  agentDir: string;
  createdAt: string;
  docs: { soul: boolean; user: boolean; agents: boolean };
  hasMemory: boolean;
  sessionCount: number;
}

export interface ProfileExport {
  schema: 1;
  exportedAt: string;
  profile: { id: string; name: string; description: string };
  docs: { "SOUL.md": string; "USER.md": string; "AGENTS.md": string };
}

interface ProfilesState {
  version: 1;
  activeId: string;
}

interface ProfileMeta {
  id: string;
  name: string;
  description: string;
  createdAt: string;
}

export interface ResolvedProfile {
  id: string;
  name: string;
  agentDir: string;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const DOC_NAMES = ["SOUL.md", "USER.md", "AGENTS.md"] as const;
const LEGACY_ALIAS: Record<string, string> = { "SOUL.md": "soul.md", "USER.md": "01-user.md", "AGENTS.md": "AGENTS.md" };

function configRoot(baseAgentDir: string): string {
  return path.dirname(path.resolve(baseAgentDir));
}

function profilesRoot(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "profiles");
}

function statePath(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "profiles.json");
}

function writeAtomic(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch {}
}

function readState(baseAgentDir: string): ProfilesState {
  try {
    const raw = JSON.parse(readFileSync(statePath(baseAgentDir), "utf8"));
    const activeId = typeof raw?.activeId === "string" && ID_RE.test(raw.activeId) ? raw.activeId : "default";
    return { version: 1, activeId };
  } catch {
    return { version: 1, activeId: "default" };
  }
}

function profileDir(baseAgentDir: string, id: string): string {
  if (!ID_RE.test(id)) throw new Error("Invalid profile id (lowercase letters, digits, dash; max 32)");
  const dir = id === "default" ? path.resolve(baseAgentDir) : path.join(profilesRoot(baseAgentDir), id);
  const root = path.resolve(profilesRoot(baseAgentDir));
  const rel = path.relative(root, dir);
  if (id !== "default" && (!rel || rel.startsWith("..") || path.isAbsolute(rel))) throw new Error("Profile path escapes profiles root");
  return dir;
}

function readMeta(agentDir: string, id: string): ProfileMeta {
  try {
    const raw = JSON.parse(readFileSync(path.join(agentDir, "profile.json"), "utf8"));
    return {
      id,
      name: typeof raw?.name === "string" && raw.name.trim() ? raw.name.trim() : id,
      description: typeof raw?.description === "string" ? raw.description : "",
      createdAt: typeof raw?.createdAt === "string" ? raw.createdAt : "",
    };
  } catch {
    return { id, name: id === "default" ? "Default" : id, description: "", createdAt: "" };
  }
}

function writeMeta(agentDir: string, meta: ProfileMeta): void {
  writeAtomic(path.join(agentDir, "profile.json"), `${JSON.stringify(meta, null, 2)}\n`);
}

function canonicalDocPath(agentDir: string, canonical: string): string {
  if (canonical === "AGENTS.md") return path.join(agentDir, "AGENTS.md");
  return path.join(agentDir, "memory", LEGACY_ALIAS[canonical] || canonical);
}

function docCandidates(agentDir: string, canonical: string): string[] {
  if (canonical === "AGENTS.md") return [path.join(agentDir, "AGENTS.md")];
  const legacyName = LEGACY_ALIAS[canonical] || canonical;
  return [
    path.join(agentDir, "memory", legacyName),
    path.join(agentDir, legacyName),
    path.join(agentDir, canonical),
  ];
}

function docFile(agentDir: string, canonical: string): string {
  const candidates = docCandidates(agentDir, canonical);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return canonicalDocPath(agentDir, canonical);
}

function readDoc(agentDir: string, canonical: string): string {
  const file = docFile(agentDir, canonical);
  try {
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
}

function writeDoc(agentDir: string, canonical: string, content: string): void {
  writeAtomic(canonicalDocPath(agentDir, canonical), content);
}

/**
 * Create/migrate protected docs in the canonical runtime location. Legacy
 * profile v1 root files are copied into memory/ without deleting originals.
 */
export function ensureProfileDocs(agentDir: string, sourceDir?: string): void {
  const defaults: Record<string, string> = {
    "SOUL.md": "# Soul\n\nStable core of personality and values.\n",
    "USER.md": "# User\n\nPreferences and collaboration notes.\n",
    "AGENTS.md": "# Agent Working Notes\n",
  };
  for (const name of DOC_NAMES) {
    const existing = readDoc(agentDir, name).trim();
    const fromSource = sourceDir && path.resolve(sourceDir) !== path.resolve(agentDir) ? readDoc(sourceDir, name).trim() : "";
    const value = existing || fromSource || defaults[name];
    writeDoc(agentDir, name, value.endsWith("\n") ? value : `${value}\n`);
  }
}

function validIdOrThrow(id: string): string {
  const value = String(id || "").trim();
  if (!ID_RE.test(value)) throw new Error("Invalid profile id (lowercase letters, digits, dash; max 32)");
  return value;
}

function countSessions(agentDir: string): number {
  let root: string;
  try {
    root = resolveSessionRoot(agentDir);
  } catch {
    root = path.join(agentDir, "sessions");
  }
  if (!existsSync(root)) return 0;
  let count = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) count += 1;
      else if (entry.isDirectory() && entry.name !== "swarm" && entry.name !== "node_modules") walk(path.join(dir, entry.name), depth + 1);
    }
  };
  walk(root, 0);
  return count;
}

function cloneMemoryDatabase(srcDb: string, destDb: string): void {
  mkdirSync(path.dirname(destDb), { recursive: true, mode: 0o700 });
  const existingDest = existsSync(destDb);
  if (existingDest) rmSync(destDb, { force: true });
  try {
    const db = new DatabaseSync(srcDb);
    try {
      const escaped = destDb.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
    } finally {
      db.close();
    }
    try { chmodSync(destDb, 0o600); } catch {}
    return;
  } catch {
    if (existsSync(destDb)) rmSync(destDb, { force: true });
    // Non-SQLite fixture or legacy DB fallback: copy the main file and any WAL/SHM sidecars.
    for (const suffix of ["", "-wal", "-shm"]) {
      const src = `${srcDb}${suffix}`;
      const dst = `${destDb}${suffix}`;
      if (existsSync(src)) {
        cpSync(src, dst);
        try { chmodSync(dst, 0o600); } catch {}
      }
    }
  }
}

function inheritFile(baseDir: string, destDir: string, name: string, link: boolean): void {
  const src = path.join(baseDir, name);
  const dst = path.join(destDir, name);
  if (existsSync(dst) || !existsSync(src)) return;
  try {
    if (link) {
      try {
        symlinkSync(src, dst, "file");
        return;
      } catch {
        // Fallback to a private copy when symlinks are unavailable.
      }
    }
    copyFileSync(src, dst);
    try { chmodSync(dst, name === "auth.json" || name === "permissions.json" ? 0o600 : 0o644); } catch {}
  } catch {
    // Inheritance is best-effort; the profile can still be configured manually.
  }
}

export function getActiveProfileId(baseAgentDir: string): string {
  const state = readState(baseAgentDir);
  if (state.activeId === "default") return "default";
  try {
    if (existsSync(profileDir(baseAgentDir, state.activeId))) return state.activeId;
  } catch {}
  return "default";
}

export function resolveActiveAgentDir(baseAgentDir: string): string {
  const id = getActiveProfileId(baseAgentDir);
  if (id === "default") return path.resolve(baseAgentDir);
  return profileDir(baseAgentDir, id);
}

export function checkpointsDirForProfile(baseAgentDir: string, idInput: string): string {
  const id = validIdOrThrow(idInput || "default");
  if (id === "default") return path.join(configRoot(baseAgentDir), "checkpoints");
  return path.join(profileDir(baseAgentDir, id), "checkpoints");
}

export function listProfiles(baseAgentDir: string): { profiles: ProfileInfo[]; activeId: string } {
  const activeId = getActiveProfileId(baseAgentDir);
  const ids = new Set<string>(["default"]);
  const root = profilesRoot(baseAgentDir);
  if (existsSync(root)) {
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && ID_RE.test(entry.name)) ids.add(entry.name);
      }
    } catch {}
  }
  const profiles: ProfileInfo[] = [];
  for (const id of [...ids].sort((a, b) => (a === "default" ? -1 : b === "default" ? 1 : a.localeCompare(b)))) {
    let dir: string;
    try { dir = profileDir(baseAgentDir, id); } catch { continue; }
    if (!existsSync(dir)) continue;
    const meta = readMeta(dir, id);
    profiles.push({
      id,
      name: id === "default" && meta.name === "default" ? "Default" : meta.name,
      description: meta.description,
      isDefault: id === "default",
      active: id === activeId,
      agentDir: dir,
      createdAt: meta.createdAt,
      docs: {
        soul: docCandidates(dir, "SOUL.md").some((file) => existsSync(file)),
        user: docCandidates(dir, "USER.md").some((file) => existsSync(file)),
        agents: existsSync(path.join(dir, "AGENTS.md")),
      },
      hasMemory: existsSync(path.join(dir, "memory", "memory.db")),
      sessionCount: countSessions(dir),
    });
  }
  return { profiles, activeId };
}

export function resolveProfile(baseAgentDir: string, refInput: string): ResolvedProfile {
  const query = String(refInput || "").trim();
  if (!query) throw new Error("Profile reference is required");
  const { profiles } = listProfiles(baseAgentDir);
  const byId = profiles.find((profile) => profile.id === query);
  const match = byId || profiles.find((profile) => profile.id.toLowerCase() === query.toLowerCase() || profile.name.toLowerCase() === query.toLowerCase());
  if (!match) throw new Error(`Unknown profile: ${query}`);
  return { id: match.id, name: match.name, agentDir: match.agentDir };
}

/**
 * Prepare a profile directory for runtime use: canonical docs/migration,
 * sessions/memory dirs, and best-effort inheritance of missing default
 * provider/config files (auth via symlink so no secret bytes are duplicated).
 */
export function prepareProfileRuntime(baseAgentDir: string, idInput: string): string {
  const id = validIdOrThrow(idInput || "default");
  const dir = profileDir(baseAgentDir, id);
  if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  ensureProfileDocs(dir);
  if (id !== "default") {
    const base = path.resolve(baseAgentDir);
    if (base !== path.resolve(dir)) {
      inheritFile(base, dir, "auth.json", true);
      inheritFile(base, dir, "models.json", false);
      inheritFile(base, dir, "models-store.json", false);
      inheritFile(base, dir, "settings.json", false);
      inheritFile(base, dir, "permissions.json", false);
    }
  }
  mkdirSync(path.join(dir, "memory"), { recursive: true, mode: 0o700 });
  mkdirSync(resolveSessionRoot(dir), { recursive: true });
  return dir;
}

export function createProfile(baseAgentDir: string, input: { id?: string; name?: string; description?: string; cloneFrom?: string; cloneMemory?: boolean }): ProfileInfo {
  const name = String(input?.name || "").trim().slice(0, 80);
  if (!name) throw new Error("Profile name is required");
  let id = input.id ? validIdOrThrow(input.id) : name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  if (!id || !ID_RE.test(id)) throw new Error("Could not derive a profile id from the name; provide an explicit id");
  if (id === "default") throw new Error("Profile id 'default' is reserved");
  const root = profilesRoot(baseAgentDir);
  const dir = path.join(root, id);
  if (existsSync(dir)) throw new Error(`Profile "${id}" already exists`);
  const cloneFrom = input.cloneFrom ? validIdOrThrow(input.cloneFrom) : undefined;
  let sourceDir: string | undefined;
  if (cloneFrom) {
    sourceDir = profileDir(baseAgentDir, cloneFrom);
    if (!existsSync(sourceDir)) throw new Error(`Clone source profile "${cloneFrom}" not found`);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  ensureProfileDocs(dir, sourceDir);
  if (sourceDir && input.cloneMemory !== false) {
    const srcDb = path.join(sourceDir, "memory", "memory.db");
    if (existsSync(srcDb)) cloneMemoryDatabase(srcDb, path.join(dir, "memory", "memory.db"));
  }
  const meta: ProfileMeta = { id, name, description: String(input.description || "").trim().slice(0, 240), createdAt: new Date().toISOString() };
  writeMeta(dir, meta);
  return listProfiles(baseAgentDir).profiles.find((p) => p.id === id)!;
}

export function setActiveProfile(baseAgentDir: string, idInput: string): { ok: boolean; activeId: string } {
  const id = validIdOrThrow(idInput || "default");
  if (id !== "default") {
    const dir = profileDir(baseAgentDir, id);
    if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  }
  writeAtomic(statePath(baseAgentDir), `${JSON.stringify({ version: 1, activeId: id }, null, 2)}\n`);
  return { ok: true, activeId: id };
}

export function deleteProfile(baseAgentDir: string, idInput: string): { ok: boolean; activeId: string } {
  const id = validIdOrThrow(idInput);
  if (id === "default") throw new Error("The default profile cannot be deleted");
  const dir = profileDir(baseAgentDir, id);
  if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  try {
    if (!statSync(dir).isDirectory()) throw new Error("Profile path is not a directory");
  } catch (error) {
    if (error instanceof Error && error.message.includes("not a directory")) throw error;
  }
  rmSync(dir, { recursive: true, force: true });
  const state = readState(baseAgentDir);
  if (state.activeId === id) writeAtomic(statePath(baseAgentDir), `${JSON.stringify({ version: 1, activeId: "default" }, null, 2)}\n`);
  return { ok: true, activeId: getActiveProfileId(baseAgentDir) };
}

export function exportProfile(baseAgentDir: string, idInput: string): ProfileExport {
  const id = validIdOrThrow(idInput);
  const dir = profileDir(baseAgentDir, id);
  if (!existsSync(dir)) throw new Error(`Unknown profile: ${id}`);
  const meta = readMeta(dir, id);
  const data: ProfileExport = {
    schema: 1,
    exportedAt: new Date().toISOString(),
    profile: { id, name: meta.name, description: meta.description },
    docs: {
      "SOUL.md": readDoc(dir, "SOUL.md"),
      "USER.md": readDoc(dir, "USER.md"),
      "AGENTS.md": readDoc(dir, "AGENTS.md"),
    },
  };
  return data;
}

export function exportProfileJson(baseAgentDir: string, idInput: string): string {
  return `${JSON.stringify(exportProfile(baseAgentDir, idInput), null, 2)}\n`;
}

export function importProfile(baseAgentDir: string, payload: unknown): ProfileInfo {
  let data: any;
  try {
    data = typeof payload === "string" ? JSON.parse(payload) : payload;
  } catch {
    throw new Error("Profile import is not valid JSON");
  }
  if (!data || typeof data !== "object" || data.schema !== 1 || !data.profile || typeof data.profile !== "object") {
    throw new Error("Unsupported profile export format");
  }
  const name = String(data.profile.name || "").trim().slice(0, 80);
  if (!name) throw new Error("Imported profile has no name");
  const requestedId = typeof data.profile.id === "string" && ID_RE.test(data.profile.id) && data.profile.id !== "default" ? data.profile.id : undefined;
  const baseId = requestedId || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "profile";
  let id = baseId;
  let suffix = 2;
  while (id === "default" || existsSync(path.join(profilesRoot(baseAgentDir), id))) {
    id = `${baseId}-${suffix++}`.slice(0, 32);
  }
  const dir = path.join(profilesRoot(baseAgentDir), id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const docs = data.docs && typeof data.docs === "object" ? data.docs : {};
  const fallback: Record<string, string> = { "SOUL.md": "# Soul\n\nStable core of personality and values.\n", "USER.md": "# User\n", "AGENTS.md": "# Agent Working Notes\n" };
  for (const docName of DOC_NAMES) {
    const value = typeof docs[docName] === "string" && docs[docName].trim() ? docs[docName] : fallback[docName];
    writeDoc(dir, docName, value.endsWith("\n") ? value : `${value}\n`);
  }
  const meta: ProfileMeta = {
    id,
    name,
    description: String(data.profile.description || "").trim().slice(0, 240),
    createdAt: new Date().toISOString(),
  };
  writeMeta(dir, meta);
  // Import never brings auth.json, models.json, settings or sessions: only persona docs.
  return listProfiles(baseAgentDir).profiles.find((p) => p.id === id)!;
}
