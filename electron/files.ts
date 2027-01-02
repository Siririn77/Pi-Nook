import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, promises as fsPromises } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

export const MAX_TEXT_CHARS = 200_000;
export const MAX_TEXT_BYTES = 512 * 1024;
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_STAGE_BYTES = 25 * 1024 * 1024;
const MAX_LIST_FILES = 5000;
const MAX_LIST_DEPTH = 8;
const LIST_CACHE_MS = 10_000;
const LIST_CACHE_MAX_ENTRIES = 64;
const STAGE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "dist-electron",
  "vendor",
  "release",
  ".next",
  "coverage",
  ".cache",
  ".venv",
  "venv",
  "target",
  "__pycache__",
  ".turbo",
  ".parcel-cache",
]);

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".mdx", ".rst", ".adoc", ".csv", ".tsv", ".log", ".ini", ".cfg", ".conf", ".env",
  ".json", ".jsonc", ".json5", ".yaml", ".yml", ".toml", ".xml", ".html", ".htm", ".css", ".scss", ".sass", ".less",
  ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte", ".astro",
  ".py", ".pyi", ".rb", ".php", ".go", ".rs", ".java", ".kt", ".kts", ".scala", ".groovy", ".swift", ".m", ".mm",
  ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".cs", ".fs", ".fsx", ".vb", ".lua", ".pl", ".pm", ".r", ".jl",
  ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".cmd", ".sql", ".graphql", ".gql", ".proto", ".dockerfile",
  ".gitignore", ".gitattributes", ".editorconfig", ".npmrc", ".prettierrc", ".eslintrc", ".babelrc", ".lock",
  ".svg", ".gitmodules", ".tex", ".bib", ".org", ".nix", ".tf", ".hcl", ".ex", ".exs", ".erl", ".hrl",
  ".clj", ".cljs", ".edn", ".elm", ".dart", ".zig", ".nim", ".v", ".sol",
]);

const BINARY_EXTENSIONS = new Set([
  ".pdf", ".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".tar", ".jar", ".war", ".class", ".wasm", ".o",
  ".a", ".so", ".dylib", ".dll", ".exe", ".msi", ".dmg", ".iso", ".img", ".bin", ".dat", ".db", ".sqlite", ".sqlite3",
  ".mp3", ".wav", ".flac", ".ogg", ".oga", ".m4a", ".aac", ".mp4", ".m4v", ".mov", ".avi", ".mkv", ".webm",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".rtf", ".epub",
  ".ttf", ".otf", ".woff", ".woff2", ".eot", ".ico", ".icns",
]);

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

export const AUDIO_MIME_BY_EXT: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".opus": "audio/ogg",
  ".weba": "audio/webm",
};

const MIME_BY_EXT: Record<string, string> = {
  ...IMAGE_MIME,
  ...AUDIO_MIME_BY_EXT,
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".jsonc": "application/json",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".jsx": "text/javascript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".scss": "text/x-scss",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".py": "text/x-python",
  ".sh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".zsh": "text/x-shellscript",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".tar": "application/x-tar",
  ".bz2": "application/x-bzip2",
  ".xz": "application/x-xz",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".rtf": "application/rtf",
  ".epub": "application/epub+zip",
  ".wasm": "application/wasm",
};

export interface WorkspaceFileList {
  files: string[];
  truncated: boolean;
}

export interface WorkspaceFileReadResult {
  path: string;
  relativePath: string;
  name: string;
  size: number;
  mimeType: string;
  kind: "image" | "text" | "binary";
  text?: string;
  data?: string;
  preview?: string;
  truncated?: boolean;
}

export interface WorkspaceAudioReadResult {
  name: string;
  relativePath: string;
  mimeType: string;
  size: number;
  dataBase64: string;
}

/** Resolve a workspace-relative path to its real absolute path, rejecting escapes. */
export function resolveWorkspaceFilePath(cwd: string, relPath: string): string {
  const root = assertDirectory(cwd);
  const rootReal = realpathSync(root);
  const requested = String(relPath || "").trim();
  if (isSensitiveWorkspacePath(requested)) throw new Error("Access to sensitive files is not allowed");
  const file = resolveInsideWorkspace(rootReal, relPath);
  const realRelative = path.relative(rootReal, file).split(path.sep).join("/");
  if (isSensitiveWorkspacePath(realRelative)) throw new Error("Access to sensitive files is not allowed");
  const st = statSync(file);
  if (!st.isFile()) throw new Error("Not a file");
  return file;
}

const SENSITIVE_BASENAME_PATTERNS = [
  /^\.env($|\.)/i,
  /^auth\.json$/i,
  /^credentials/i,
  /^secrets/i,
  /\.(pem|key|p12|pfx)$/i,
  /^id_rsa/i,
  /^id_ed25519/i,
];
const SENSITIVE_PATH_SEGMENTS = new Set([".ssh", ".gnupg", ".git"]);

function isSensitiveWorkspacePath(relPath: string): boolean {
  const segments = String(relPath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (segments.some((segment) => SENSITIVE_PATH_SEGMENTS.has(segment.toLowerCase()))) return true;
  const base = segments[segments.length - 1] || "";
  return SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(base));
}

/** Read audio bytes from a workspace file for the native inline audio player. */
export async function readWorkspaceAudio(cwd: string, relPath: string): Promise<WorkspaceAudioReadResult> {
  const root = assertDirectory(cwd);
  const rootReal = realpathSync(root);
  const requested = String(relPath || "").trim();
  if (isSensitiveWorkspacePath(requested)) throw new Error("Access to sensitive files is not allowed");
  const file = resolveInsideWorkspace(rootReal, relPath);
  const realRelative = path.relative(rootReal, file).split(path.sep).join("/");
  if (isSensitiveWorkspacePath(realRelative)) throw new Error("Access to sensitive files is not allowed");
  const st = statSync(file);
  if (!st.isFile()) throw new Error("Not a file");
  const relativePath = realRelative;
  const name = path.basename(file);
  const requestedExt = path.extname(path.basename(requested)).toLowerCase();
  const ext = path.extname(name).toLowerCase();
  const mimeForExt = AUDIO_MIME_BY_EXT[ext] || AUDIO_MIME_BY_EXT[requestedExt];
  const mapped = mimeForName(name);
  const isAudio = Boolean(mimeForExt) || mapped.startsWith("audio/");
  if (!isAudio) throw new Error("Not an audio file");
  if (st.size > MAX_STAGE_BYTES) throw new Error(`Audio is too large (max ${Math.round(MAX_STAGE_BYTES / 1024 / 1024)} MB)`);
  const mimeType = mimeForExt || mapped;
  const dataBase64 = (await readFileSafe(file)).toString("base64");
  return { name, relativePath, mimeType, size: st.size, dataBase64 };
}

export interface StagedAttachment {
  path: string;
  name: string;
  size: number;
  mimeType: string;
}

const listCache = new Map<string, { at: number; mtimeMs: number; result: WorkspaceFileList }>();
const listInFlight = new Map<string, Promise<WorkspaceFileList>>();

export function clearWorkspaceFileListCache(cwd?: string): void {
  if (cwd) listCache.delete(path.resolve(cwd));
  else listCache.clear();
}

export function mimeForName(name: string, fallback = "application/octet-stream"): string {
  const ext = path.extname(name).toLowerCase();
  return MIME_BY_EXT[ext] || fallback;
}

function isImageExtension(ext: string): boolean {
  return ext in IMAGE_MIME;
}

function isTextExtension(ext: string): boolean {
  if (TEXT_EXTENSIONS.has(ext)) return true;
  const base = path.basename(ext);
  return base.length > 0 && TEXT_EXTENSIONS.has(base);
}

function isBinaryExtension(ext: string): boolean {
  return BINARY_EXTENSIONS.has(ext);
}

function assertDirectory(dir: string): string {
  const resolved = path.resolve(String(dir || ""));
  if (!resolved || !existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error("Workspace directory not found");
  }
  return resolved;
}

function resolveInsideWorkspace(rootReal: string, relPath: string): string {
  const raw = String(relPath || "").trim();
  if (!raw) throw new Error("File path is required");
  if (raw.includes("\0")) throw new Error("Invalid file path");
  if (path.isAbsolute(raw)) throw new Error("Only workspace-relative paths are allowed");
  const candidate = path.resolve(rootReal, raw);
  if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${path.sep}`)) {
    throw new Error("File is outside the workspace");
  }
  if (!existsSync(candidate)) throw new Error("File not found");
  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    throw new Error("File not found");
  }
  if (real !== rootReal && !real.startsWith(`${rootReal}${path.sep}`)) {
    throw new Error("File is outside the workspace");
  }
  return real;
}

async function hasBinaryPrefix(file: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof fsPromises.open>> | null = null;
  try {
    handle = await fsPromises.open(file, "r");
    const buffer = Buffer.allocUnsafe(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    for (let index = 0; index < bytesRead; index++) {
      if (buffer[index] === 0) return true;
    }
    return false;
  } catch {
    return true;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
  }
}

async function readTextHead(file: string, size: number): Promise<{ text: string; truncated: boolean }> {
  let handle: Awaited<ReturnType<typeof fsPromises.open>> | null = null;
  try {
    handle = await fsPromises.open(file, "r");
    const limit = Math.min(size, MAX_TEXT_BYTES);
    const buffer = Buffer.allocUnsafe(limit);
    const { bytesRead } = await handle.read(buffer, 0, limit, 0);
    let text = buffer.subarray(0, bytesRead).toString("utf8");
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS);
      return { text, truncated: true };
    }
    return { text, truncated: size > bytesRead };
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
  }
}

async function walkWorkspaceFiles(root: string): Promise<WorkspaceFileList> {
  const files: string[] = [];
  let truncated = false;
  const walk = async (dir: string, relativeDir: string, depth: number): Promise<void> => {
    if (depth > MAX_LIST_DEPTH || truncated) return;
    let entries;
    try {
      entries = await fsPromises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_LIST_FILES) {
        truncated = true;
        return;
      }
      const name = entry.name;
      const relative = relativeDir ? `${relativeDir}/${name}` : name;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(name)) continue;
        await walk(path.join(dir, name), relative, depth + 1);
        continue;
      }
      if (entry.isFile()) {
        files.push(relative);
      }
    }
  };
  await walk(root, "", 0);
  return { files, truncated };
}

export async function listWorkspaceFiles(cwd: string): Promise<WorkspaceFileList> {
  const root = assertDirectory(cwd);
  let rootMtimeMs = 0;
  try {
    rootMtimeMs = (await fsPromises.stat(root)).mtimeMs;
  } catch {}
  const cached = listCache.get(root);
  if (cached && cached.mtimeMs === rootMtimeMs && Date.now() - cached.at < LIST_CACHE_MS) return cached.result;
  const existing = listInFlight.get(root);
  if (existing) return existing;
  const tracked = (async () => {
    try {
      const result = await walkWorkspaceFiles(root);
      let afterMtimeMs = rootMtimeMs;
      try {
        afterMtimeMs = (await fsPromises.stat(root)).mtimeMs;
      } catch {}
      // Only cache when the workspace root did not change during the walk, so
      // a concurrent top-level create/delete is never hidden by the cache.
      if (afterMtimeMs === rootMtimeMs) {
        listCache.delete(root);
        listCache.set(root, { at: Date.now(), mtimeMs: afterMtimeMs, result });
        if (listCache.size > LIST_CACHE_MAX_ENTRIES) {
          const oldest = listCache.keys().next().value;
          if (oldest !== undefined) listCache.delete(oldest);
        }
      }
      return result;
    } finally {
      listInFlight.delete(root);
    }
  })();
  listInFlight.set(root, tracked);
  return tracked;
}

export async function readWorkspaceFile(cwd: string, relPath: string): Promise<WorkspaceFileReadResult> {
  const root = assertDirectory(cwd);
  const rootReal = realpathSync(root);
  const file = resolveInsideWorkspace(rootReal, relPath);
  const st = statSync(file);
  if (!st.isFile()) throw new Error("Not a file");
  const relativePath = path.relative(rootReal, file).split(path.sep).join("/");
  const name = path.basename(file);
  const ext = path.extname(name).toLowerCase();
  const size = st.size;
  const mimeType = mimeForName(name);

  if (isImageExtension(ext)) {
    if (size > MAX_IMAGE_BYTES) throw new Error(`Image is too large (max ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB)`);
    const data = (await readFileSafe(file)).toString("base64");
    return {
      path: file,
      relativePath,
      name,
      size,
      mimeType,
      kind: "image",
      data,
    };
  }

  const binary = isBinaryExtension(ext) || (!isTextExtension(ext) && (await hasBinaryPrefix(file)));
  if (binary) {
    return { path: file, relativePath, name, size, mimeType, kind: "binary" };
  }
  if (size > MAX_STAGE_BYTES) {
    // Still return a path note; do not load a huge file into the prompt.
    return { path: file, relativePath, name, size, mimeType, kind: "binary" };
  }
  const { text, truncated } = await readTextHead(file, size);
  return { path: file, relativePath, name, size, mimeType, kind: "text", text, truncated };
}

async function readFileSafe(file: string): Promise<Buffer> {
  let handle: Awaited<ReturnType<typeof fsPromises.open>> | null = null;
  try {
    handle = await fsPromises.open(file, "r");
    const size = (await handle.stat()).size;
    const buffer = Buffer.allocUnsafe(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
  }
}

function cleanupStaged(dir: string): void {
  try {
    const now = Date.now();
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      try {
        const st = statSync(file);
        if (st.isFile() && now - st.mtimeMs > STAGE_MAX_AGE_MS) unlinkSync(file);
      } catch {
        // ignore individual cleanup failures
      }
    }
  } catch {
    // ignore
  }
}

export function stageAttachment(
  agentDir: string,
  payload: { name?: string; mimeType?: string; dataBase64?: string },
): StagedAttachment {
  const rawName = String(payload?.name || "attachment");
  const safeName = rawName
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120) || "attachment";
  const mimeType = String(payload?.mimeType || mimeForName(safeName));
  const base64 = String(payload?.dataBase64 || "");
  if (!base64) throw new Error("File content is required");
  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64, "base64");
  } catch {
    throw new Error("Invalid file content");
  }
  if (!buffer.length) throw new Error("File is empty");
  if (buffer.length > MAX_STAGE_BYTES) {
    throw new Error(`File is too large (max ${Math.round(MAX_STAGE_BYTES / 1024 / 1024)} MB)`);
  }
  const dir = path.join(path.resolve(agentDir), "attachments");
  mkdirSync(dir, { recursive: true });
  cleanupStaged(dir);
  const unique = `${Date.now()}-${randomBytes(4).toString("hex")}-${safeName}`;
  const target = path.join(dir, unique);
  const tmp = `${target}.tmp-${process.pid}`;
  writeFileSync(tmp, buffer, { mode: 0o600 });
  renameSync(tmp, target);
  return { path: target, name: rawName, size: buffer.length, mimeType };
}
