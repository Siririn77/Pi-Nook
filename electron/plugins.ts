/**
 * Local plugin backend for Pi Nook.
 *
 * Storage layout (global, shared across profiles):
 *   <configRoot(baseAgentDir)>/plugins/<id>/plugin.json   (0600, dir 0700)
 *   <configRoot(baseAgentDir)>/plugins/<id>/.meta.json    (createdAt/updatedAt)
 *   <configRoot(baseAgentDir)>/plugins/<id>/<skill|entry> (0600)
 *   <configRoot(baseAgentDir)>/plugins.json               ({version:1,enabled:[],updatedAt})
 *   <configRoot(baseAgentDir)>/plugin-runtime/prompt-templates/<plugin>__<command>.md
 *
 * Plugins are disabled by default. Skills and prompt commands are data-only;
 * an extension entry (`entry`) runs local code in the Pi runtime (not
 * OS-sandboxed) and enabling such a plugin requires explicit confirmation.
 *
 * This module is pure Node (no Electron imports) and is testable with esbuild.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";
import { resolveServiceConfigRoot } from "./config-root.ts";
import { isPlainRecord, readJsonStore, unknownKeys, writeTextAtomic as writeSafeTextAtomic } from "./safe-json-store.ts";
import {
  MAX_PLUGINS,
  MAX_PLUGIN_ENTRY_BYTES,
  MAX_PLUGIN_MANIFEST_BYTES,
  MAX_PLUGIN_SKILL_BYTES,
  MAX_PLUGIN_TOTAL_BYTES,
  PLUGIN_MANIFEST_KEYS,
  PLUGIN_SCHEMA_VERSION,
  PLUGIN_TEMPLATES,
  isSafePluginEntryPath,
  isSafePluginSkillPath,
  isValidPluginId,
  parsePluginJson,
  pluginHasCode,
  pluginIdFromName,
  pluginRuntimeArgs,
  pluginWarning,
  utf8ByteLength,
  validatePluginFiles,
  validatePluginManifest,
  type PluginCommand,
  type PluginDeleteResult,
  type PluginExportPayload,
  type PluginExportResult,
  type PluginFiles,
  type PluginGetResult,
  type PluginImportResult,
  type PluginImportSkip,
  type PluginListResult,
  type PluginManifest,
  type PluginRecord,
  type PluginRuntimeLoadout,
  type PluginRuntimePromptTemplate,
  type PluginSaveResult,
  type PluginSetEnabledResult,
  type PluginTemplate,
  type PluginTemplateListResult,
} from "../src/lib/plugin-spec.ts";

export { pluginRuntimeArgs } from "../src/lib/plugin-spec.ts";
export type { PluginRuntimeLoadout, PluginRuntimePromptTemplate } from "../src/lib/plugin-spec.ts";

export const MAX_PLUGIN_IMPORT_BYTES = 8 * 1024 * 1024;
const LOCK_STALE_MS = 30_000;
const META_MAX_BYTES = 4096;

export class PluginConfirmationRequiredError extends Error {
  readonly code = "PLUGIN_CONFIRMATION_REQUIRED";
  readonly warning: string;

  constructor(message: string, warning: string) {
    super(message);
    this.name = "PluginConfirmationRequiredError";
    this.warning = warning;
  }
}

interface StoredPlugin {
  manifest: PluginManifest;
  files: PluginFiles;
  createdAt: number;
  updatedAt: number;
}

interface EnabledRegistry {
  enabled: string[];
  updatedAt?: number;
  unsupportedVersion?: unknown;
}

const PLUGINS_REGISTRY_KEYS = new Set(["version", "enabled", "updatedAt"]);

interface EnabledRegistryData extends EnabledRegistry {
  extra: Record<string, unknown>;
  unsupportedVersion?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function configRoot(baseAgentDir: string): string {
  return resolveServiceConfigRoot(String(baseAgentDir || ""));
}

export function pluginsDir(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "plugins");
}

export function pluginsRegistryFile(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "plugins.json");
}

export function pluginDir(baseAgentDir: string, id: string): string {
  return path.join(pluginsDir(baseAgentDir), id);
}

export function pluginManifestFile(baseAgentDir: string, id: string): string {
  return path.join(pluginDir(baseAgentDir, id), "plugin.json");
}

export function pluginMetaFile(baseAgentDir: string, id: string): string {
  return path.join(pluginDir(baseAgentDir, id), ".meta.json");
}

export function pluginRuntimeRoot(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "plugin-runtime");
}

export function pluginPromptTemplatesDir(baseAgentDir: string): string {
  return path.join(pluginRuntimeRoot(baseAgentDir), "prompt-templates");
}

export function pluginPromptTemplateName(pluginId: string, commandName: string): string {
  return `${pluginId}__${commandName}`;
}

export function pluginPromptTemplateFile(baseAgentDir: string, pluginId: string, commandName: string): string {
  return path.join(pluginPromptTemplatesDir(baseAgentDir), `${pluginPromptTemplateName(pluginId, commandName)}.md`);
}

function isWithin(parentReal: string, childReal: string): boolean {
  return childReal === parentReal || childReal.startsWith(parentReal + path.sep);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function lockDir(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), ".plugins.lock");
}

function withPluginLock<T>(baseAgentDir: string, fn: () => T): T {
  const root = configRoot(baseAgentDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = lockDir(baseAgentDir);
  let acquired = false;
  for (let attempt = 0; attempt < 2 && !acquired; attempt += 1) {
    try {
      mkdirSync(lock, { mode: 0o700 });
      acquired = true;
    } catch (error: any) {
      if (error?.code !== "EEXIST") throw error;
      let stale = false;
      try {
        const stat = lstatSync(lock);
        if (!stat.isSymbolicLink() && stat.isDirectory() && Date.now() - stat.mtimeMs > LOCK_STALE_MS) stale = true;
      } catch {
        // lock disappeared; retry
        stale = true;
      }
      if (stale) {
        try {
          const stat = lstatSync(lock);
          if (stat.isSymbolicLink()) throw new Error("Plugin store lock must not be a symbolic link");
          rmSync(lock, { recursive: true, force: true });
        } catch (cleanupError: any) {
          if (cleanupError?.code === "ENOENT") continue;
          if (cleanupError instanceof Error && /symbolic link/.test(cleanupError.message)) throw cleanupError;
          throw new Error("Plugin store is busy; try again");
        }
        continue;
      }
      throw new Error("Plugin store is busy; try again");
    }
  }
  if (!acquired) throw new Error("Plugin store is busy; try again");
  try {
    return fn();
  } finally {
    try {
      rmSync(lock, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
}

function ensureDirSafe(dir: string, mode = 0o700): void {
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink()) throw new Error(`Refusing symbolic link directory: ${dir}`);
    if (!stat.isDirectory()) throw new Error(`Not a directory: ${dir}`);
    try {
      chmodSync(dir, mode);
    } catch {
      // best effort
    }
    return;
  } catch (error: any) {
    if (error?.code !== "ENOENT") throw error;
  }
  mkdirSync(dir, { recursive: true, mode });
  try {
    chmodSync(dir, mode);
  } catch {
    // best effort
  }
}

function assertNotSymlink(file: string, label: string): void {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link`);
  } catch (error: any) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
}

function writeTextAtomic(file: string, content: string, mode = 0o600): void {
  writeSafeTextAtomic(file, content, { mode, ensureDir: false });
}

function cloneManifest(manifest: PluginManifest): PluginManifest {
  const out: PluginManifest = {
    schema: PLUGIN_SCHEMA_VERSION,
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
  };
  if (manifest.author) out.author = manifest.author;
  if (manifest.tags?.length) out.tags = [...manifest.tags];
  if (manifest.skills?.length) out.skills = [...manifest.skills];
  if (manifest.commands?.length) {
    out.commands = manifest.commands.map((command) => ({
      name: command.name,
      description: command.description,
      prompt: command.prompt,
    }));
  }
  if (manifest.entry) out.entry = manifest.entry;
  return out;
}

function cloneFiles(files: PluginFiles): PluginFiles {
  const out: PluginFiles = {};
  for (const [rel, content] of Object.entries(files)) out[rel] = content;
  return out;
}

function toRecord(stored: StoredPlugin, enabled: boolean): PluginRecord {
  const record: PluginRecord = {
    ...cloneManifest(stored.manifest),
    enabled,
    runsCode: pluginHasCode(stored.manifest),
    hasEntry: Boolean(stored.manifest.entry),
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };
  const warning = pluginWarning(stored.manifest);
  if (warning) record.warning = warning;
  return record;
}

function readEnabledRegistryData(baseAgentDir: string): EnabledRegistryData {
  const file = pluginsRegistryFile(baseAgentDir);
  const result = readJsonStore(file, {
    maxBytes: 256 * 1024,
    rejectSymlink: true,
    validate: (raw) =>
      isPlainRecord(raw) &&
      (Array.isArray(raw.enabled) || (raw.version !== undefined && raw.version !== PLUGIN_SCHEMA_VERSION)),
  });
  if (result.status !== "ok" || !isPlainRecord(result.raw)) return { enabled: [], extra: {} };
  const raw = result.raw;
  const extra = unknownKeys(raw, PLUGINS_REGISTRY_KEYS);
  if (raw.version !== undefined && raw.version !== PLUGIN_SCHEMA_VERSION) {
    return { enabled: [], extra, unsupportedVersion: raw.version };
  }
  if (raw.version === undefined) return { enabled: [], extra };
  const seen = new Set<string>();
  const enabled: string[] = [];
  const rawEnabled = Array.isArray(raw.enabled) ? raw.enabled : [];
  for (const item of rawEnabled) {
    if (typeof item !== "string" || !isValidPluginId(item) || seen.has(item)) continue;
    seen.add(item);
    enabled.push(item);
  }
  const updatedAt =
    typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? Math.floor(raw.updatedAt)
      : undefined;
  return { enabled, ...(updatedAt === undefined ? {} : { updatedAt }), extra };
}

function readEnabledRegistry(baseAgentDir: string): EnabledRegistry {
  const data = readEnabledRegistryData(baseAgentDir);
  return {
    enabled: data.enabled,
    ...(data.updatedAt === undefined ? {} : { updatedAt: data.updatedAt }),
    ...(data.unsupportedVersion === undefined ? {} : { unsupportedVersion: data.unsupportedVersion }),
  };
}

function writeEnabledRegistry(baseAgentDir: string, enabledIds: string[]): void {
  const existing = readEnabledRegistryData(baseAgentDir);
  if (existing.unsupportedVersion !== undefined) {
    throw new Error(`Unsupported plugins registry schema version ${String(existing.unsupportedVersion)}; refusing to overwrite`);
  }
  const file = pluginsRegistryFile(baseAgentDir);
  const root = configRoot(baseAgentDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  assertNotSymlink(file, "plugins.json");
  const enabled = Array.from(new Set(enabledIds.filter((id) => isValidPluginId(id)))).sort();
  const payload = {
    ...existing.extra,
    version: PLUGIN_SCHEMA_VERSION,
    enabled,
    updatedAt: Date.now(),
  };
  writeTextAtomic(file, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
}

function readStoredPlugin(baseAgentDir: string, id: string): StoredPlugin | null {
  if (!isValidPluginId(id)) return null;
  const dir = pluginDir(baseAgentDir, id);
  try {
    const pluginsRoot = pluginsDir(baseAgentDir);
    const rootStat = lstatSync(pluginsRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
    const pluginsReal = realpathSync(pluginsRoot);
    const dirStat = lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    const dirReal = realpathSync(dir);
    if (path.dirname(dirReal) !== pluginsReal || path.basename(dirReal) !== id) return null;

    const manifestPath = pluginManifestFile(baseAgentDir, id);
    const manifestStat = lstatSync(manifestPath);
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) return null;
    if (manifestStat.size > MAX_PLUGIN_MANIFEST_BYTES) return null;
    const manifestRaw = readFileSync(manifestPath, "utf8");
    const manifest = parsePluginJson(manifestRaw);
    if (!manifest || manifest.id !== id) return null;

    const referenced = [...(manifest.skills || []), ...(manifest.entry ? [manifest.entry] : [])];
    const files: PluginFiles = {};
    let totalBytes = 0;
    for (const rel of referenced) {
      const validPath = rel === manifest.entry ? isSafePluginEntryPath(rel) : isSafePluginSkillPath(rel);
      if (!validPath) return null;
      const segments = rel.split("/");
      let cursor = dir;
      let filePath = "";
      for (let index = 0; index < segments.length; index += 1) {
        cursor = path.join(cursor, segments[index]);
        const segmentStat = lstatSync(cursor);
        if (segmentStat.isSymbolicLink()) return null;
        const last = index === segments.length - 1;
        if (last) {
          if (!segmentStat.isFile()) return null;
          filePath = cursor;
        } else if (!segmentStat.isDirectory()) {
          return null;
        }
      }
      if (!filePath) return null;
      const realFile = realpathSync(filePath);
      if (!isWithin(dirReal, realFile) || realFile === dirReal) return null;
      const fileStat = lstatSync(filePath);
      const maxBytes = rel === manifest.entry ? MAX_PLUGIN_ENTRY_BYTES : MAX_PLUGIN_SKILL_BYTES;
      if (fileStat.size > maxBytes) return null;
      totalBytes += fileStat.size;
      if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) return null;
      const content = readFileSync(filePath, "utf8");
      if (content.includes("\0")) return null;
      files[rel] = content;
    }
    const validated = validatePluginFiles(manifest, files);
    if (!validated.files) return null;

    let createdAt = Math.floor(manifestStat.mtimeMs);
    let updatedAt = Math.floor(manifestStat.mtimeMs);
    try {
      const metaPath = pluginMetaFile(baseAgentDir, id);
      const metaStat = lstatSync(metaPath);
      if (!metaStat.isSymbolicLink() && metaStat.isFile() && metaStat.size <= META_MAX_BYTES) {
        const meta = JSON.parse(readFileSync(metaPath, "utf8"));
        if (isPlainObject(meta)) {
          if (typeof meta.createdAt === "number" && Number.isFinite(meta.createdAt) && meta.createdAt >= 0) {
            createdAt = Math.floor(meta.createdAt);
          }
          if (typeof meta.updatedAt === "number" && Number.isFinite(meta.updatedAt) && meta.updatedAt >= 0) {
            updatedAt = Math.floor(meta.updatedAt);
          }
        }
      }
    } catch {
      // missing/malformed meta falls back to manifest mtime
    }
    return { manifest, files: validated.files, createdAt, updatedAt };
  } catch {
    return null;
  }
}

function readStoredPlugins(baseAgentDir: string): StoredPlugin[] {
  const dir = pluginsDir(baseAgentDir);
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return [];
  } catch {
    return [];
  }
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: StoredPlugin[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (out.length >= MAX_PLUGINS) break;
    if (!isValidPluginId(entry.name)) continue;
    const stored = readStoredPlugin(baseAgentDir, entry.name);
    if (!stored) continue;
    out.push(stored);
  }
  return out;
}

function cloneRecord(record: PluginRecord): PluginRecord {
  const out: PluginRecord = {
    ...cloneManifest(record),
    enabled: record.enabled,
    runsCode: record.runsCode,
    hasEntry: record.hasEntry,
  };
  if (record.warning) out.warning = record.warning;
  if (record.createdAt !== undefined) out.createdAt = record.createdAt;
  if (record.updatedAt !== undefined) out.updatedAt = record.updatedAt;
  return out;
}

export function listPlugins(baseAgentDir: string): PluginListResult {
  const stored = readStoredPlugins(baseAgentDir);
  const registry = readEnabledRegistry(baseAgentDir);
  const enabledSet = new Set(registry.enabled);
  const plugins = stored.map((item) => cloneRecord(toRecord(item, enabledSet.has(item.manifest.id))));
  const enabled = plugins.filter((plugin) => plugin.enabled).map((plugin) => plugin.id);
  return { plugins, enabled, maxPlugins: MAX_PLUGINS };
}

export function getPlugin(baseAgentDir: string, idInput: unknown): PluginGetResult | null {
  if (typeof idInput !== "string" || !idInput.trim()) throw new Error("Plugin id is required");
  const id = idInput.trim();
  if (!isValidPluginId(id)) throw new Error(`Invalid plugin id: ${id}`);
  const stored = readStoredPlugin(baseAgentDir, id);
  if (!stored) return null;
  const registry = readEnabledRegistry(baseAgentDir);
  return {
    plugin: cloneRecord(toRecord(stored, registry.enabled.includes(id))),
    files: cloneFiles(stored.files),
  };
}

function writeStoredPlugin(
  baseAgentDir: string,
  manifest: PluginManifest,
  files: PluginFiles,
  timestamps: { createdAt: number; updatedAt: number },
): void {
  const root = pluginsDir(baseAgentDir);
  ensureDirSafe(root, 0o700);
  const target = pluginDir(baseAgentDir, manifest.id);
  assertNotSymlink(target, "Plugin directory");
  const pluginsReal = realpathSync(root);
  if (existsSync(target)) {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) throw new Error("Plugin directory must not be a symbolic link");
    if (!stat.isDirectory()) throw new Error(`Plugin target is not a directory: ${manifest.id}`);
    const targetReal = realpathSync(target);
    if (path.dirname(targetReal) !== pluginsReal || path.basename(targetReal) !== manifest.id) {
      throw new Error("Plugin directory escapes the plugins root");
    }
  }
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const temp = path.join(root, `.tmp-${manifest.id}-${token}`);
  const backup = path.join(root, `.old-${manifest.id}-${token}`);
  mkdirSync(temp, { mode: 0o700 });
  try {
    chmodSync(temp, 0o700);
  } catch {
    // best effort
  }
  let movedOld = false;
  try {
    writeTextAtomic(path.join(temp, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
    writeTextAtomic(
      path.join(temp, ".meta.json"),
      `${JSON.stringify({ createdAt: timestamps.createdAt, updatedAt: timestamps.updatedAt }, null, 2)}\n`,
      0o600,
    );
    for (const rel of [...(manifest.skills || []), ...(manifest.entry ? [manifest.entry] : [])]) {
      const content = files[rel];
      if (typeof content !== "string") throw new Error(`Missing file content for "${rel}"`);
      const segments = rel.split("/");
      let cursor = temp;
      for (let index = 0; index < segments.length - 1; index += 1) {
        cursor = path.join(cursor, segments[index]);
        ensureDirSafe(cursor, 0o700);
      }
      const filePath = path.join(cursor, segments[segments.length - 1]);
      const resolved = path.resolve(filePath);
      if (!isWithin(temp, resolved)) throw new Error(`Plugin file path escapes plugin directory: ${rel}`);
      writeTextAtomic(resolved, content, 0o600);
    }
    if (existsSync(target)) {
      renameSync(target, backup);
      movedOld = true;
    }
    renameSync(temp, target);
    if (movedOld) {
      try {
        rmSync(backup, { recursive: true, force: true });
      } catch {
        // best effort cleanup
      }
      movedOld = false;
    }
    try {
      chmodSync(pluginManifestFile(baseAgentDir, manifest.id), 0o600);
    } catch {
      // best effort
    }
  } catch (error) {
    try {
      if (existsSync(temp)) rmSync(temp, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
    if (movedOld && existsSync(backup) && !existsSync(target)) {
      try {
        renameSync(backup, target);
      } catch {
        // ignore restore failure
      }
    }
    throw error;
  }
}

function validateSaveInput(inputUnknown: unknown): {
  manifest: PluginManifest;
  files: PluginFiles;
  confirmExtension: boolean;
  missingId: boolean;
} {
  if (!isPlainObject(inputUnknown)) throw new Error("Invalid plugin: payload must be an object");
  const input = inputUnknown;
  const manifestKeys = new Set<string>(PLUGIN_MANIFEST_KEYS);
  for (const key of Object.keys(input)) {
    if (!manifestKeys.has(key) && key !== "files" && key !== "confirmExtension") {
      throw new Error(`Invalid plugin: unsupported field "${key}"`);
    }
  }
  if (input.confirmExtension !== undefined && typeof input.confirmExtension !== "boolean") {
    throw new Error("Invalid plugin: confirmExtension must be a boolean");
  }
  const manifestInput: Record<string, unknown> = {};
  for (const key of PLUGIN_MANIFEST_KEYS) {
    if (input[key] !== undefined) manifestInput[key] = input[key];
  }
  const missingId = input.id === undefined;
  const manifestResult = validatePluginManifest(manifestInput, { allowMissingId: missingId });
  if (!manifestResult.manifest) {
    throw new Error(`Invalid plugin: ${manifestResult.error || "invalid plugin manifest"}`);
  }
  const manifest = manifestResult.manifest;
  const filesResult = validatePluginFiles(manifest, input.files);
  if (!filesResult.files) {
    throw new Error(`Invalid plugin: ${filesResult.error || "invalid plugin files"}`);
  }
  return {
    manifest,
    files: filesResult.files,
    confirmExtension: input.confirmExtension === true,
    missingId,
  };
}

function confirmationError(id: string, warning: string, context: string): PluginConfirmationRequiredError {
  return new PluginConfirmationRequiredError(
    `${context} plugin "${id}" runs local extension code inside the Pi runtime. Extension code is not OS-sandboxed and requires explicit confirmation: pass confirmExtension: true to proceed. ${warning}`.trim(),
    warning,
  );
}

export function savePlugin(baseAgentDir: string, inputUnknown: unknown): PluginSaveResult {
  const parsed = validateSaveInput(inputUnknown);
  const manifest = parsed.manifest;
  return withPluginLock(baseAgentDir, () => {
    const stored = readStoredPlugins(baseAgentDir);
    const existingIds = stored.map((item) => item.manifest.id);
    if (parsed.missingId) {
      manifest.id = pluginIdFromName(manifest.name, existingIds);
      if (utf8ByteLength(JSON.stringify(manifest)) > MAX_PLUGIN_MANIFEST_BYTES) {
        throw new Error(`Invalid plugin: manifest is too large (max ${MAX_PLUGIN_MANIFEST_BYTES} bytes)`);
      }
    }
    const existingIndex = stored.findIndex((item) => item.manifest.id === manifest.id);
    if (existingIndex < 0 && stored.length >= MAX_PLUGINS) {
      throw new Error(`Plugin limit reached (${MAX_PLUGINS} plugins)`);
    }
    const existing = existingIndex >= 0 ? stored[existingIndex] : null;
    const warning = pluginWarning(manifest);
    if (existing) {
      const registry = readEnabledRegistry(baseAgentDir);
      const wasEnabled = registry.enabled.includes(existing.manifest.id);
      const wasCode = pluginHasCode(existing.manifest);
      const isCode = pluginHasCode(manifest);
      if (wasEnabled && !wasCode && isCode && !parsed.confirmExtension) {
        throw confirmationError(
          manifest.id,
          warning,
          "Updating enabled",
        );
      }
    }
    const now = Date.now();
    const createdAt = existing ? existing.createdAt : now;
    writeStoredPlugin(baseAgentDir, manifest, parsed.files, { createdAt, updatedAt: now });
    const list = listPlugins(baseAgentDir);
    const plugin = list.plugins.find((item) => item.id === manifest.id);
    if (!plugin) throw new Error(`Failed to read saved plugin: ${manifest.id}`);
    const result: PluginSaveResult = {
      ...list,
      plugin,
      created: !existing,
      restartRequired: true,
    };
    if (warning) result.warning = warning;
    return result;
  });
}

function removePromptTemplatesForPlugin(baseAgentDir: string, id: string): void {
  const dir = pluginPromptTemplatesDir(baseAgentDir);
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return;
    const dirReal = realpathSync(dir);
    for (const name of readdirSync(dir)) {
      if (!(name.startsWith(`${id}__`) && name.endsWith(".md"))) continue;
      const full = path.join(dir, name);
      try {
        const fileStat = lstatSync(full);
        if (fileStat.isSymbolicLink() || !fileStat.isFile()) continue;
        if (!isWithin(dirReal, realpathSync(full))) continue;
        unlinkSync(full);
      } catch {
        // ignore individual cleanup failure
      }
    }
  } catch {
    // runtime dir missing or unreadable; nothing to prune
  }
}

export function deletePlugin(baseAgentDir: string, idInput: unknown): PluginDeleteResult {
  if (typeof idInput !== "string" || !idInput.trim()) throw new Error("Plugin id is required");
  const id = idInput.trim();
  if (!isValidPluginId(id)) throw new Error(`Invalid plugin id: ${id}`);
  return withPluginLock(baseAgentDir, () => {
    const dir = pluginDir(baseAgentDir, id);
    let exists = true;
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink()) throw new Error("Plugin directory must not be a symbolic link");
      if (!stat.isDirectory()) {
        // A stray file under plugins/<id> is not a valid plugin; refuse to touch it.
        throw new Error(`Plugin path is not a directory: ${id}`);
      }
      const pluginsRoot = pluginsDir(baseAgentDir);
      const rootStat = lstatSync(pluginsRoot);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("Plugins directory must not be a symbolic link");
      const pluginsReal = realpathSync(pluginsRoot);
      const dirReal = realpathSync(dir);
      if (path.dirname(dirReal) !== pluginsReal || path.basename(dirReal) !== id) {
        throw new Error("Plugin directory escapes the plugins root");
      }
    } catch (error: any) {
      if (error?.code === "ENOENT") exists = false;
      else throw error;
    }
    let deleted = false;
    if (exists) {
      rmSync(dir, { recursive: true, force: true });
      deleted = true;
      const registry = readEnabledRegistry(baseAgentDir);
      if (registry.enabled.includes(id)) {
        writeEnabledRegistry(
          baseAgentDir,
          registry.enabled.filter((item) => item !== id),
        );
      }
      removePromptTemplatesForPlugin(baseAgentDir, id);
    }
    return {
      deleted,
      restartRequired: deleted,
      ...listPlugins(baseAgentDir),
    };
  });
}

function parseSetEnabledArgs(
  inputUnknown: unknown,
  enabledInput?: unknown,
  options?: { confirmExtension?: boolean },
): { id: string; enabled: boolean; confirmExtension: boolean } {
  let idRaw: unknown;
  let enabledRaw: unknown;
  let confirmExtension = false;
  if (isPlainObject(inputUnknown) && ("id" in inputUnknown || "enabled" in inputUnknown)) {
    for (const key of Object.keys(inputUnknown)) {
      if (key !== "id" && key !== "enabled" && key !== "confirmExtension") {
        throw new Error(`Invalid plugin enable payload: unsupported field "${key}"`);
      }
    }
    idRaw = inputUnknown.id;
    enabledRaw = inputUnknown.enabled;
    confirmExtension = inputUnknown.confirmExtension === true;
  } else {
    idRaw = inputUnknown;
    enabledRaw = enabledInput;
    confirmExtension = options?.confirmExtension === true;
  }
  if (typeof idRaw !== "string" || !idRaw.trim()) throw new Error("Plugin id is required");
  const id = idRaw.trim();
  if (!isValidPluginId(id)) throw new Error(`Invalid plugin id: ${id}`);
  if (typeof enabledRaw !== "boolean") throw new Error("enabled must be a boolean");
  return { id, enabled: enabledRaw, confirmExtension };
}

export function setPluginEnabled(
  baseAgentDir: string,
  inputUnknown: unknown,
  enabledInput?: unknown,
  options?: { confirmExtension?: boolean },
): PluginSetEnabledResult {
  const { id, enabled, confirmExtension } = parseSetEnabledArgs(inputUnknown, enabledInput, options);
  return withPluginLock(baseAgentDir, () => {
    const stored = readStoredPlugin(baseAgentDir, id);
    if (!stored) throw new Error(`Unknown plugin: ${id}`);
    const warning = pluginWarning(stored.manifest);
    if (enabled && pluginHasCode(stored.manifest) && !confirmExtension) {
      throw confirmationError(id, warning, "Enabling");
    }
    const registry = readEnabledRegistry(baseAgentDir);
    if (registry.unsupportedVersion !== undefined) {
      throw new Error(`Unsupported plugins registry schema version ${String(registry.unsupportedVersion)}; refusing to overwrite`);
    }
    const existingIds = new Set(readStoredPlugins(baseAgentDir).map((item) => item.manifest.id));
    const nextSet = new Set(registry.enabled.filter((item) => existingIds.has(item)));
    if (enabled) nextSet.add(id);
    else nextSet.delete(id);
    const nextEnabled = [...nextSet].sort();
    const changed =
      nextEnabled.length !== registry.enabled.length || nextEnabled.some((item, index) => item !== registry.enabled[index]);
    if (changed || enabled) {
      writeEnabledRegistry(baseAgentDir, nextEnabled);
    }
    const list = listPlugins(baseAgentDir);
    const plugin = list.plugins.find((item) => item.id === id);
    if (!plugin) throw new Error(`Unknown plugin: ${id}`);
    const result: PluginSetEnabledResult = {
      ...list,
      plugin,
      restartRequired: true,
    };
    if (warning) result.warning = warning;
    return result;
  });
}

function parseImportData(payloadUnknown: unknown): { data: unknown; overwrite: boolean } {
  let data: unknown = payloadUnknown;
  let overwrite = false;
  if (
    isPlainObject(payloadUnknown) &&
    ("json" in payloadUnknown || "data" in payloadUnknown || "overwrite" in payloadUnknown)
  ) {
    for (const key of Object.keys(payloadUnknown)) {
      if (key !== "json" && key !== "data" && key !== "overwrite") {
        throw new Error(`Invalid plugin import payload: unsupported field "${key}"`);
      }
    }
    overwrite = payloadUnknown.overwrite === true;
    if (payloadUnknown.json !== undefined) {
      if (typeof payloadUnknown.json !== "string") throw new Error("Plugin import json must be a string");
      if (utf8ByteLength(payloadUnknown.json) > MAX_PLUGIN_IMPORT_BYTES) throw new Error("Plugin import is too large");
      try {
        data = JSON.parse(payloadUnknown.json);
      } catch {
        throw new Error("Invalid plugin import JSON");
      }
    } else {
      data = payloadUnknown.data;
    }
  }
  if (typeof data === "string") {
    if (utf8ByteLength(data) > MAX_PLUGIN_IMPORT_BYTES) throw new Error("Plugin import is too large");
    try {
      data = JSON.parse(data);
    } catch {
      throw new Error("Invalid plugin import JSON");
    }
  }
  if (data === undefined) throw new Error("Plugin import must contain plugin data");
  try {
    const serialized = JSON.stringify(data);
    if (typeof serialized === "string" && utf8ByteLength(serialized) > MAX_PLUGIN_IMPORT_BYTES) {
      throw new Error("Plugin import is too large");
    }
  } catch (error) {
    if (error instanceof Error && error.message === "Plugin import is too large") throw error;
    throw new Error("Invalid plugin import data");
  }
  return { data, overwrite };
}

function isSinglePluginLike(data: Record<string, unknown>): boolean {
  return (
    "files" in data ||
    "name" in data ||
    "manifest" in data ||
    "skills" in data ||
    "commands" in data ||
    "entry" in data
  );
}

export function importPlugins(baseAgentDir: string, payloadUnknown: unknown): PluginImportResult {
  const { data, overwrite } = parseImportData(payloadUnknown);
  let rawEntries: unknown[];
  if (Array.isArray(data)) {
    rawEntries = data;
  } else if (isPlainObject(data)) {
    if (Array.isArray(data.plugins)) {
      if (data.schema !== undefined && data.schema !== PLUGIN_SCHEMA_VERSION) {
        throw new Error(`Unsupported plugin bundle schema: ${String(data.schema)}`);
      }
      rawEntries = data.plugins;
    } else if ("plugins" in data) {
      if (data.schema !== undefined && data.schema !== PLUGIN_SCHEMA_VERSION) {
        throw new Error(`Unsupported plugin bundle schema: ${String(data.schema)}`);
      }
      throw new Error("Plugin import contains no plugins");
    } else if (isSinglePluginLike(data)) {
      rawEntries = [data];
    } else if (data.schema !== undefined && data.schema !== PLUGIN_SCHEMA_VERSION) {
      throw new Error(`Unsupported plugin bundle schema: ${String(data.schema)}`);
    } else {
      throw new Error("Plugin import contains no plugins");
    }
  } else {
    throw new Error("Plugin import must contain plugin data");
  }
  if (rawEntries.length === 0) throw new Error("Plugin import contains no plugins");
  if (rawEntries.length > MAX_PLUGINS) {
    throw new Error(`Plugin import exceeds the limit of ${MAX_PLUGINS} plugins`);
  }

  return withPluginLock(baseAgentDir, () => {
    const stored = readStoredPlugins(baseAgentDir);
    const nextById = new Map<string, StoredPlugin>(stored.map((item) => [item.manifest.id, item]));
    const usedIds = new Set<string>(stored.map((item) => item.manifest.id));
    const registry = readEnabledRegistry(baseAgentDir);
    const enabledSet = new Set(registry.enabled);
    let enabledChanged = false;
    const importedIds: string[] = [];
    const skipped: PluginImportSkip[] = [];
    const now = Date.now();
    const skip = (reason: string, raw: unknown) => {
      const item = isPlainObject(raw) ? raw : {};
      skipped.push({
        ...(typeof item.id === "string" && item.id ? { id: item.id } : {}),
        ...(typeof item.name === "string" && item.name ? { name: item.name } : {}),
        reason,
      });
    };

    for (const raw of rawEntries) {
      if (!isPlainObject(raw)) {
        skip("Invalid plugin entry", raw);
        continue;
      }
      const manifestKeys = new Set<string>(PLUGIN_MANIFEST_KEYS);
      let unsupported = "";
      for (const key of Object.keys(raw)) {
        if (!manifestKeys.has(key) && key !== "files") {
          unsupported = key;
          break;
        }
      }
      if (unsupported) {
        skip(`Invalid plugin: unsupported field "${unsupported}"`, raw);
        continue;
      }
      const manifestInput: Record<string, unknown> = {};
      for (const key of PLUGIN_MANIFEST_KEYS) {
        if (raw[key] !== undefined) manifestInput[key] = raw[key];
      }
      const missingId = raw.id === undefined;
      const manifestResult = validatePluginManifest(manifestInput, { allowMissingId: missingId });
      if (!manifestResult.manifest) {
        skip(`Invalid plugin: ${manifestResult.error || "invalid plugin manifest"}`, raw);
        continue;
      }
      const manifest = manifestResult.manifest;
      const filesResult = validatePluginFiles(manifest, raw.files);
      if (!filesResult.files) {
        skip(`Invalid plugin: ${filesResult.error || "invalid plugin files"}`, raw);
        continue;
      }
      if (missingId) {
        manifest.id = pluginIdFromName(manifest.name, usedIds);
        if (utf8ByteLength(JSON.stringify(manifest)) > MAX_PLUGIN_MANIFEST_BYTES) {
          skip(`Invalid plugin: manifest is too large (max ${MAX_PLUGIN_MANIFEST_BYTES} bytes)`, raw);
          continue;
        }
      }
      const existing = nextById.get(manifest.id) || null;
      if (existing && !overwrite) {
        skip(`Plugin "${manifest.id}" already exists`, raw);
        continue;
      }
      if (!existing && nextById.size >= MAX_PLUGINS) {
        skip(`Plugin limit reached (${MAX_PLUGINS} plugins)`, raw);
        continue;
      }
      const createdAt = existing ? existing.createdAt : now;
      try {
        writeStoredPlugin(baseAgentDir, manifest, filesResult.files, { createdAt, updatedAt: now });
      } catch (error) {
        skip(`Failed to save plugin: ${errorMessage(error)}`, raw);
        continue;
      }
      const storedItem: StoredPlugin = {
        manifest,
        files: filesResult.files,
        createdAt,
        updatedAt: now,
      };
      nextById.set(manifest.id, storedItem);
      usedIds.add(manifest.id);
      if (existing && enabledSet.has(manifest.id) && !pluginHasCode(existing.manifest) && pluginHasCode(manifest)) {
        enabledSet.delete(manifest.id);
        enabledChanged = true;
      }
      importedIds.push(manifest.id);
    }

    if (enabledChanged) {
      writeEnabledRegistry(baseAgentDir, [...enabledSet]);
    }
    const list = listPlugins(baseAgentDir);
    const imported = importedIds
      .map((id) => list.plugins.find((plugin) => plugin.id === id))
      .filter((plugin): plugin is PluginRecord => Boolean(plugin))
      .map(cloneRecord);
    return {
      imported,
      skipped,
      restartRequired: imported.length > 0,
      ...list,
    };
  });
}

export function exportPlugins(baseAgentDir: string, payload?: PluginExportPayload): PluginExportResult {
  let targetIds: string[] | null = null;
  if (payload !== undefined) {
    if (!isPlainObject(payload)) throw new Error("Plugin export payload must be an object");
    for (const key of Object.keys(payload)) {
      if (key !== "ids") throw new Error(`Invalid plugin export payload: unsupported field "${key}"`);
    }
    if (payload.ids !== undefined) {
      if (!Array.isArray(payload.ids) || payload.ids.some((id) => typeof id !== "string")) {
        throw new Error("Plugin export ids must be an array of strings");
      }
      targetIds = payload.ids.map((id) => id.trim()).filter(Boolean);
    }
  }
  const stored = readStoredPlugins(baseAgentDir);
  const byId = new Map(stored.map((item) => [item.manifest.id, item]));
  let targets: StoredPlugin[];
  if (targetIds) {
    targets = targetIds.map((id) => {
      const found = byId.get(id);
      if (!found) throw new Error(`Unknown plugin: ${id}`);
      return found;
    });
  } else {
    targets = stored;
  }
  const unique = new Map<string, StoredPlugin>();
  for (const item of targets) unique.set(item.manifest.id, item);
  const plugins = [...unique.values()].map((item) => ({
    ...cloneManifest(item.manifest),
    files: cloneFiles(item.files),
  }));
  return {
    json: JSON.stringify({ schema: PLUGIN_SCHEMA_VERSION, exportedAt: Date.now(), plugins }, null, 2),
    count: plugins.length,
  };
}

export function listPluginTemplates(): PluginTemplateListResult {
  const templates: PluginTemplate[] = PLUGIN_TEMPLATES.map((definition) => {
    const built = definition.create();
    const template: PluginTemplate = {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      runsCode: definition.runsCode,
      manifest: built.manifest,
      files: built.files,
    };
    if (definition.warning) template.warning = definition.warning;
    return template;
  });
  return { templates };
}

function renderPromptTemplate(command: PluginCommand): string {
  const description = command.description || command.name;
  const lines = [
    "---",
    `description: ${JSON.stringify(description)}`,
    "---",
    command.prompt.trim(),
    "",
  ];
  return lines.join("\n");
}

function materializePromptTemplates(baseAgentDir: string, expected: Map<string, string>): void {
  const dir = pluginPromptTemplatesDir(baseAgentDir);
  let exists = true;
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink()) throw new Error("Plugin prompt-template runtime directory must not be a symbolic link");
    if (!stat.isDirectory()) throw new Error("Plugin prompt-template runtime path is not a directory");
  } catch (error: any) {
    if (error?.code === "ENOENT") exists = false;
    else throw error;
  }
  if (!exists && expected.size === 0) return;

  if (expected.size > 0) {
    ensureDirSafe(pluginRuntimeRoot(baseAgentDir), 0o700);
    ensureDirSafe(dir, 0o700);
    const rootReal = realpathSync(pluginRuntimeRoot(baseAgentDir));
    const dirReal = realpathSync(dir);
    if (dirReal !== path.join(rootReal, "prompt-templates") || !isWithin(rootReal, dirReal)) {
      throw new Error("Plugin prompt-template runtime directory escapes the plugin runtime root");
    }
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      let stat;
      try {
        stat = lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) throw new Error(`Refusing symbolic link in plugin prompt-template directory: ${name}`);
      if (!stat.isFile()) continue;
      if (!expected.has(name) && (name.endsWith(".md") || name.startsWith(".tmp-"))) {
        if (!isWithin(dirReal, realpathSync(full))) continue;
        unlinkSync(full);
      }
    }
    for (const [name, content] of expected) {
      const target = path.join(dir, name);
      try {
        const stat = lstatSync(target);
        if (stat.isSymbolicLink()) throw new Error(`Refusing symbolic link: ${name}`);
        if (!stat.isFile()) throw new Error(`Not a file: ${name}`);
      } catch (error: any) {
        if (error?.code !== "ENOENT") throw error;
      }
      writeTextAtomic(target, content, 0o600);
    }
    try {
      chmodSync(dir, 0o700);
    } catch {
      // best effort
    }
    return;
  }

  // No expected templates: remove stale generated files if the runtime dir exists.
  const dirReal = realpathSync(dir);
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) throw new Error(`Refusing symbolic link in plugin prompt-template directory: ${name}`);
    if (!stat.isFile()) continue;
    if (name.endsWith(".md") || name.startsWith(".tmp-")) {
      if (!isWithin(dirReal, realpathSync(full))) continue;
      unlinkSync(full);
    }
  }
}

export function resolvePluginRuntimeLoadout(baseAgentDir: string): PluginRuntimeLoadout {
  const stored = readStoredPlugins(baseAgentDir);
  const registry = readEnabledRegistry(baseAgentDir);
  const enabledSet = new Set(registry.enabled);
  const skills: string[] = [];
  const extensions: string[] = [];
  const promptTemplates: PluginRuntimePromptTemplate[] = [];
  const pluginIds: string[] = [];
  const warnings: string[] = [];
  const expectedTemplates = new Map<string, string>();
  const storedById = new Map(stored.map((item) => [item.manifest.id, item]));

  for (const enabledId of [...enabledSet].sort()) {
    if (!storedById.has(enabledId)) warnings.push(`Enabled plugin "${enabledId}" is missing or invalid and was skipped`);
  }

  for (const item of stored) {
    const id = item.manifest.id;
    if (!enabledSet.has(id)) continue;
    const dir = pluginDir(baseAgentDir, id);
    let dirReal = "";
    try {
      dirReal = realpathSync(dir);
    } catch {
      warnings.push(`Enabled plugin "${id}" directory is unavailable and was skipped`);
      continue;
    }
    pluginIds.push(id);
    const warning = pluginWarning(item.manifest);
    if (warning) warnings.push(`${id}: ${warning}`);

    for (const rel of item.manifest.skills || []) {
      const abs = path.resolve(dir, ...rel.split("/"));
      try {
        const stat = lstatSync(abs);
        if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("not a regular file");
        const real = realpathSync(abs);
        if (!isWithin(dirReal, real) || real === dirReal) throw new Error("escapes plugin directory");
        skills.push(abs);
      } catch (error) {
        warnings.push(`${id}: skipped skill "${rel}" (${errorMessage(error)})`);
      }
    }
    if (item.manifest.entry) {
      const rel = item.manifest.entry;
      const abs = path.resolve(dir, ...rel.split("/"));
      try {
        const stat = lstatSync(abs);
        if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("not a regular file");
        const real = realpathSync(abs);
        if (!isWithin(dirReal, real) || real === dirReal) throw new Error("escapes plugin directory");
        extensions.push(abs);
      } catch (error) {
        warnings.push(`${id}: skipped entry "${rel}" (${errorMessage(error)})`);
      }
    }
    for (const command of item.manifest.commands || []) {
      const fileName = `${pluginPromptTemplateName(id, command.name)}.md`;
      expectedTemplates.set(fileName, renderPromptTemplate(command));
      promptTemplates.push({
        name: pluginPromptTemplateName(id, command.name),
        description: command.description,
        prompt: command.prompt,
        path: path.join(pluginPromptTemplatesDir(baseAgentDir), fileName),
      });
    }
  }

  materializePromptTemplates(baseAgentDir, expectedTemplates);
  return { skills, promptTemplates, extensions, pluginIds, warnings };
}
