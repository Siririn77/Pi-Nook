/**
 * Global Remote Access config + path helpers for Pi Nook.
 *
 * Storage layout (global, shared across profiles, baseAgentDir = getBaseAgentDir()):
 *   <configRoot(baseAgentDir)>/remote/                  (0700 dir)
 *   <configRoot(baseAgentDir)>/remote/config.json        (0600, atomic)
 *   <configRoot(baseAgentDir)>/remote/secrets.json       (0600, atomic, encrypted entries only)
 *   <configRoot(baseAgentDir)>/remote/audit.jsonl        (0600 append-only, bounded rotation)
 *
 * Pure Node (no Electron imports) so it can be bundled and tested with esbuild.
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { resolveServiceConfigRoot } from "./config-root.ts";
import {
  RemoteError,
  defaultRemoteConfig,
  MAX_REMOTE_DEVICES,
  applyRemoteConfigPatch,
  normalizeLoadedRemoteConfig,
  normalizeRemoteDeviceRecord,
  normalizeWorkspaceRootPath,
  publicRemoteConfig,
  type RemoteConfigPatch,
  type RemoteConfigV1,
  type RemoteDeviceRecord,
  type RemotePublicConfig,
} from "../src/lib/remote-spec.ts";

export const REMOTE_CONFIG_MAX_BYTES = 256 * 1024;
export const REMOTE_ADAPTER_STATE_MAX_BYTES = 128 * 1024;

export function configRoot(baseAgentDir: string): string {
  return resolveServiceConfigRoot(String(baseAgentDir || ""));
}

export function remoteDir(baseAgentDir: string): string {
  return path.join(configRoot(baseAgentDir), "remote");
}

export function remoteConfigFile(baseAgentDir: string): string {
  return path.join(remoteDir(baseAgentDir), "config.json");
}

export function remoteSecretsFile(baseAgentDir: string): string {
  return path.join(remoteDir(baseAgentDir), "secrets.json");
}

export function remoteAuditFile(baseAgentDir: string): string {
  return path.join(remoteDir(baseAgentDir), "audit.jsonl");
}

export function remoteAuditRotatedFile(baseAgentDir: string): string {
  return path.join(remoteDir(baseAgentDir), "audit.jsonl.1");
}

export function remoteAdapterStateFile(baseAgentDir: string, platform: string): string {
  const safe = String(platform || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 32);
  return path.join(remoteDir(baseAgentDir), `adapter-state-${safe || "unknown"}.json`);
}

/** Bounded, symlink-safe read of persisted per-adapter cursors/dedupe state. */
export function loadRemoteAdapterState(baseAgentDir: string, platform: string): unknown {
  return readJsonFileSafe(remoteAdapterStateFile(baseAgentDir, platform), REMOTE_ADAPTER_STATE_MAX_BYTES);
}

/** Atomic 0600 write of bounded per-adapter cursors/dedupe state under remote/ (0700). */
export function saveRemoteAdapterState(baseAgentDir: string, platform: string, state: unknown): void {
  const serialized = `${JSON.stringify(state ?? {})}\n`;
  if (Buffer.byteLength(serialized, "utf8") > REMOTE_ADAPTER_STATE_MAX_BYTES) {
    throw new RemoteError("INVALID_CONFIG", "Adapter state exceeds the bounded storage limit");
  }
  ensureRemoteDir(baseAgentDir);
  writePrivateFileAtomic(remoteAdapterStateFile(baseAgentDir, platform), serialized, 0o600);
}

export function ensureRemoteDir(baseAgentDir: string): string {
  const dir = remoteDir(baseAgentDir);
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink()) throw new RemoteError("INVALID_CONFIG", "Remote storage directory must not be a symbolic link");
    if (!stat.isDirectory()) throw new RemoteError("INVALID_CONFIG", "Remote storage path is not a directory");
    try {
      chmodSync(dir, 0o700);
    } catch {
      // best effort
    }
    return dir;
  } catch (error: any) {
    if (error?.code !== "ENOENT") throw error;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  return dir;
}

export function writePrivateFileAtomic(file: string, content: string, mode = 0o600): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  const tmp = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode });
    try {
      chmodSync(tmp, mode);
    } catch {
      // best effort
    }
    renameSync(tmp, file);
    try {
      chmodSync(file, mode);
    } catch {
      // best effort
    }
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readJsonFileSafe(file: string, maxBytes: number): unknown {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) return undefined;
    let raw = readFileSync(file, "utf8");
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
    if (!raw.trim()) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Filesystem-backed workspace root normalizer: must be an existing absolute
 * directory without `.`/`..` segments, not a symlink escape or filesystem root.
 * Returns the canonical real path.
 */
export function normalizeExistingWorkspaceRoot(value: unknown): string | null {
  const normalized = normalizeWorkspaceRootPath(value);
  if (!normalized) return null;
  if (!path.isAbsolute(normalized)) return null;
  let resolved: string;
  try {
    resolved = path.resolve(normalized);
  } catch {
    return null;
  }
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch {
    return null;
  }
  try {
    const stat = statSync(real);
    if (!stat.isDirectory()) return null;
  } catch {
    return null;
  }
  const parsed = path.parse(real);
  if (real === parsed.root) return null;
  if (real.length > 1024) return null;
  return real;
}

/** Resolve an existing directory strictly (no fallback) for new workspace/session targets. */
export function resolveExistingDirectory(value: unknown): string | null {
  const normalized = normalizeWorkspaceRootPath(value);
  if (!normalized || !path.isAbsolute(normalized)) return null;
  let real: string;
  try {
    real = realpathSync(path.resolve(normalized));
  } catch {
    return null;
  }
  try {
    if (!statSync(real).isDirectory()) return null;
  } catch {
    return null;
  }
  const parsed = path.parse(real);
  if (real === parsed.root) return null;
  return real;
}

export function isPathWithinRoot(target: string, root: string): boolean {
  if (!target || !root) return false;
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export interface WorkspaceCheck {
  ok: boolean;
  path?: string;
  errorCode?: "WORKSPACE_INVALID" | "WORKSPACE_NOT_ALLOWED";
  message?: string;
}

/**
 * Resolve a workspace candidate (must exist as a directory) and require it to
 * be inside at least one configured workspace root and, when provided, the
 * device's narrowing workspaceRoot. Symlinks are canonicalized before checks.
 */
export function resolveAllowedWorkspace(
  roots: string[],
  candidate: unknown,
  extraRoot?: string | null,
): WorkspaceCheck {
  const resolved = resolveExistingDirectory(candidate);
  if (!resolved) {
    return { ok: false, errorCode: "WORKSPACE_INVALID", message: "Workspace must be an existing absolute directory" };
  }
  const normalizedRoots = (roots || []).map((root) => normalizeExistingWorkspaceRoot(root)).filter((root): root is string => Boolean(root));
  if (normalizedRoots.length === 0) {
    return { ok: false, errorCode: "WORKSPACE_NOT_ALLOWED", message: "No Remote Access workspace roots are configured" };
  }
  if (!normalizedRoots.some((root) => isPathWithinRoot(resolved, root))) {
    return { ok: false, errorCode: "WORKSPACE_NOT_ALLOWED", message: "Workspace is outside the configured Remote Access roots" };
  }
  if (extraRoot) {
    const narrowed = normalizeExistingWorkspaceRoot(extraRoot) || normalizeWorkspaceRootPath(extraRoot);
    if (!narrowed || !isPathWithinRoot(resolved, narrowed)) {
      return { ok: false, errorCode: "WORKSPACE_NOT_ALLOWED", message: "Workspace is outside this device's allowed workspace root" };
    }
  }
  return { ok: true, path: resolved };
}

/**
 * Check whether a session's workspace/cwd is allowed. Existing directories are
 * canonicalized; missing directories fall back to lexical containment so
 * deleted workspaces do not silently escape the configured roots.
 */
export function isSessionWorkspaceAllowed(roots: string[], candidate: unknown, extraRoot?: string | null): boolean {
  if (typeof candidate !== "string" || !candidate.trim()) return false;
  const existing = resolveExistingDirectory(candidate);
  const normalized = existing || normalizeWorkspaceRootPath(candidate);
  if (!normalized || !path.isAbsolute(normalized)) return false;
  const candidatePath = existing || path.resolve(normalized);
  const normalizedRoots = (roots || [])
    .map((root) => normalizeExistingWorkspaceRoot(root) || normalizeWorkspaceRootPath(root))
    .filter((root): root is string => Boolean(root));
  if (normalizedRoots.length === 0) return false;
  if (!normalizedRoots.some((root) => isPathWithinRoot(candidatePath, root))) return false;
  if (extraRoot) {
    const narrowed = normalizeExistingWorkspaceRoot(extraRoot) || normalizeWorkspaceRootPath(extraRoot);
    if (!narrowed || !isPathWithinRoot(candidatePath, narrowed)) return false;
  }
  return true;
}

/** Load remote config; corrupt/malformed files fall back to safe defaults. */
export function loadRemoteConfig(baseAgentDir: string): RemoteConfigV1 {
  const raw = readJsonFileSafe(remoteConfigFile(baseAgentDir), REMOTE_CONFIG_MAX_BYTES);
  if (raw === undefined) return defaultRemoteConfig();
  return normalizeLoadedRemoteConfig(raw, normalizeExistingWorkspaceRoot);
}

function normalizeDevicesStrict(value: unknown): RemoteDeviceRecord[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new RemoteError("INVALID_CONFIG", 'Field "devices" must be an array');
  if (value.length > MAX_REMOTE_DEVICES) throw new RemoteError("INVALID_CONFIG", `At most ${MAX_REMOTE_DEVICES} paired devices are allowed`);
  const seen = new Set<string>();
  const out: RemoteDeviceRecord[] = [];
  for (const item of value) {
    const record = normalizeRemoteDeviceRecord(item);
    if (!record) throw new RemoteError("INVALID_CONFIG", "Invalid paired device record");
    if (seen.has(record.id)) throw new RemoteError("INVALID_CONFIG", `Duplicate device id "${record.id}"`);
    seen.add(record.id);
    out.push(record);
  }
  return out;
}

/** Strictly validate and canonicalize a full config before writing. */
export function canonicalizeRemoteConfig(input: unknown): RemoteConfigV1 {
  if (!isPlainObject(input)) throw new RemoteError("INVALID_CONFIG", "Remote config must be an object");
  if (input.version !== undefined && input.version !== 1) throw new RemoteError("INVALID_CONFIG", "Unsupported remote config version");
  const base = defaultRemoteConfig();
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw new RemoteError("INVALID_CONFIG", 'Field "enabled" must be a boolean');
  if (input.remoteApprovals !== undefined && typeof input.remoteApprovals !== "boolean") throw new RemoteError("INVALID_CONFIG", 'Field "remoteApprovals" must be a boolean');
  let roots: string[] = [];
  if (input.workspaceRoots !== undefined) {
    if (!Array.isArray(input.workspaceRoots)) throw new RemoteError("INVALID_CONFIG", 'Field "workspaceRoots" must be an array');
    if (input.workspaceRoots.length > 16) throw new RemoteError("INVALID_CONFIG", "At most 16 workspace roots are allowed");
    const seen = new Set<string>();
    for (const item of input.workspaceRoots) {
      const normalized = normalizeExistingWorkspaceRoot(item);
      if (!normalized) throw new RemoteError("INVALID_CONFIG", "Workspace roots must be existing absolute directories");
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      roots.push(normalized);
    }
  }
  // Adapters are normalized through the patch validator to keep schema strict.
  const patchAdapters: Record<string, unknown> = {};
  if (input.adapters !== undefined) {
    if (!isPlainObject(input.adapters)) throw new RemoteError("INVALID_CONFIG", 'Field "adapters" must be an object');
    for (const [platform, adapter] of Object.entries(input.adapters)) {
      if (!isPlainObject(adapter)) throw new RemoteError("INVALID_CONFIG", `Adapter "${platform}" must be an object`);
      patchAdapters[platform] = adapter;
    }
  }
  const patched = applyRemoteConfigPatch(
    { ...publicRemoteConfig(base), workspaceRoots: roots, enabled: Boolean(input.enabled), remoteApprovals: Boolean(input.remoteApprovals) },
    { adapters: patchAdapters },
    normalizeExistingWorkspaceRoot,
  );
  if (!patched.ok) throw new RemoteError(patched.errorCode || "INVALID_CONFIG", patched.error!);
  const config: RemoteConfigV1 = {
    version: 1,
    enabled: patched.config!.enabled,
    workspaceRoots: patched.config!.workspaceRoots,
    remoteApprovals: patched.config!.remoteApprovals,
    adapters: patched.config!.adapters,
    devices: normalizeDevicesStrict(input.devices),
  };
  return config;
}

export function saveRemoteConfig(baseAgentDir: string, input: unknown): RemoteConfigV1 {
  const config = canonicalizeRemoteConfig(input);
  ensureRemoteDir(baseAgentDir);
  writePrivateFileAtomic(remoteConfigFile(baseAgentDir), `${JSON.stringify(config, null, 2)}\n`, 0o600);
  return config;
}

export interface RemoteConfigUpdateResult {
  config: RemotePublicConfig;
  record: RemoteConfigV1;
}

/** Apply a strict partial patch (enabled/workspaceRoots/remoteApprovals/adapters). */
export function updateRemoteConfig(baseAgentDir: string, patch: RemoteConfigPatch | unknown): RemoteConfigUpdateResult {
  const current = loadRemoteConfig(baseAgentDir);
  const result = applyRemoteConfigPatch(publicRemoteConfig(current), patch, normalizeExistingWorkspaceRoot);
  if (!result.ok) throw new RemoteError(result.errorCode || "INVALID_CONFIG", result.error!);
  const record: RemoteConfigV1 = {
    ...current,
    ...result.config!,
    devices: current.devices,
  };
  const saved = saveRemoteConfig(baseAgentDir, record);
  return { config: publicRemoteConfig(saved), record: saved };
}

export function saveRemoteDevices(baseAgentDir: string, devices: RemoteDeviceRecord[]): RemoteConfigV1 {
  const current = loadRemoteConfig(baseAgentDir);
  return saveRemoteConfig(baseAgentDir, { ...current, devices });
}
