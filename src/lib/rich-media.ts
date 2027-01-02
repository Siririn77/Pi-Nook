/**
 * Rich-media helpers shared by Markdown rendering, Mermaid diagrams and tests.
 * Kept free of DOM/Electron imports so it can be unit-tested directly.
 */

export type ImageSrcKind = "data" | "remote" | "local" | "unsafe" | "empty";

export interface ClassifiedImageSrc {
  kind: ImageSrcKind;
  src: string;
  url?: string;
  path?: string;
  mimeType?: string;
  reason?: string;
}

const RASTER_DATA_RE = /^data:image\/(png|jpe?g|gif|webp|avif|bmp)((?:;[^,]*)?;base64,)([A-Za-z0-9+/=\s]+)$/i;

function normalizeDataMime(type: string): string {
  const lower = type.toLowerCase();
  if (lower === "jpg" || lower === "jpeg") return "jpeg";
  return lower;
}

export function classifyImageSrc(raw: unknown): ClassifiedImageSrc {
  const src = String(raw ?? "").trim();
  if (!src) return { kind: "empty", src: "", reason: "Missing image source" };
  if (/[\u0000-\u001f\u007f]/.test(src)) return { kind: "unsafe", src, reason: "Invalid image source" };
  if (src.startsWith("//")) return { kind: "unsafe", src, reason: "Protocol-relative image URLs are not allowed" };

  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(src);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === "http" || scheme === "https") {
      let url: URL;
      try {
        url = new URL(src);
      } catch {
        return { kind: "unsafe", src, reason: "Invalid image URL" };
      }
      if (!url.hostname) return { kind: "unsafe", src, reason: "Image URL has no hostname" };
      if (url.username || url.password) return { kind: "unsafe", src, reason: "URLs with credentials are not allowed" };
      return { kind: "remote", src, url: url.toString() };
    }
    if (scheme === "data") {
      const match = RASTER_DATA_RE.exec(src);
      if (!match) return { kind: "unsafe", src, reason: "Only raster data:image URLs are allowed" };
      const mimeType = `image/${normalizeDataMime(match[1])}`;
      return { kind: "data", src, mimeType };
    }
    if (scheme === "file") return { kind: "unsafe", src, reason: "Local file URLs are not allowed" };
    return { kind: "unsafe", src, reason: `Unsupported image URL scheme: ${scheme}` };
  }

  if (src.startsWith("/") || /^[A-Za-z]:[\\/]/.test(src) || src.startsWith("\\") || src.startsWith("~")) {
    return { kind: "unsafe", src, reason: "Use a workspace-relative image path" };
  }
  let candidate = src;
  try {
    candidate = decodeURIComponent(src);
  } catch {
    // Keep the raw path when it is not percent-encoded.
  }
  candidate = candidate.replace(/^\.\//, "");
  if (!candidate) return { kind: "empty", src, reason: "Missing image source" };
  if (candidate.includes("\\")) return { kind: "unsafe", src, reason: "Use forward slashes in workspace paths" };
  const segments = candidate.split("/");
  if (segments.some((segment) => segment === "..")) return { kind: "unsafe", src, reason: "Image path escapes the workspace" };
  if (segments.some((segment) => segment === "")) return { kind: "unsafe", src, reason: "Invalid workspace image path" };
  return { kind: "local", src, path: candidate };
}

export function isMermaidLanguage(language: unknown): boolean {
  const value = String(language || "").trim().toLowerCase();
  return value === "mermaid" || value === "mmd";
}

export type AttachmentKind = "audio" | "image" | "pdf" | "archive" | "code" | "document" | "file";

export interface ClassifiedAttachment {
  kind: AttachmentKind;
  mimeType: string;
  isAudio: boolean;
}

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

export const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

export const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
  ...AUDIO_MIME_BY_EXT,
  ...IMAGE_MIME_BY_EXT,
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".tar": "application/x-tar",
  ".bz2": "application/x-bzip2",
  ".xz": "application/x-xz",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".jar": "application/java-archive",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".mdx": "text/markdown",
  ".rst": "text/x-rst",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".log": "text/plain",
  ".json": "application/json",
  ".jsonc": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".scss": "text/x-scss",
  ".less": "text/x-less",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".jsx": "text/javascript",
  ".ts": "text/typescript",
  ".mts": "text/typescript",
  ".cts": "text/typescript",
  ".tsx": "text/typescript",
  ".py": "text/x-python",
  ".rb": "text/x-ruby",
  ".php": "text/x-php",
  ".go": "text/x-go",
  ".rs": "text/x-rust",
  ".java": "text/x-java",
  ".kt": "text/x-kotlin",
  ".c": "text/x-c",
  ".h": "text/x-c",
  ".cc": "text/x-c++",
  ".cpp": "text/x-c++",
  ".hpp": "text/x-c++",
  ".cs": "text/x-csharp",
  ".swift": "text/x-swift",
  ".sh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".zsh": "text/x-shellscript",
  ".sql": "application/sql",
  ".wasm": "application/wasm",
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
};

const ATTACHMENT_IMAGE_EXTENSIONS = new Set(Object.keys(IMAGE_MIME_BY_EXT));
const ATTACHMENT_ARCHIVE_EXTENSIONS = new Set([".zip", ".gz", ".tgz", ".tar", ".bz2", ".xz", ".7z", ".rar", ".jar"]);
const ATTACHMENT_DOCUMENT_EXTENSIONS = new Set([".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".rtf", ".epub"]);
const ATTACHMENT_CODE_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".mdx", ".rst", ".csv", ".tsv", ".log", ".json", ".jsonc", ".yaml", ".yml",
  ".toml", ".xml", ".html", ".htm", ".css", ".scss", ".less", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts",
  ".cts", ".tsx", ".py", ".rb", ".php", ".go", ".rs", ".java", ".kt", ".c", ".h", ".cc", ".cpp", ".hpp",
  ".cs", ".swift", ".sh", ".bash", ".zsh", ".sql", ".wasm", ".vue", ".svelte", ".dart", ".lua", ".pl", ".r", ".scala",
]);

function attachmentExtension(nameOrPath: string): string {
  const clean = String(nameOrPath || "").trim().toLowerCase().replace(/\\/g, "/");
  const base = clean.split("/").pop() || "";
  const idx = base.lastIndexOf(".");
  if (idx <= 0 || idx === base.length - 1) return "";
  return base.slice(idx);
}

/**
 * Classify an attachment by path/name and optional declared MIME type.
 * Audio is detected from `audio/*` MIME or known audio extensions; kinds are
 * used by FileAttachmentCard for icons/labels and by tests.
 */
export function classifyAttachmentFile(nameOrPath: string, mimeType?: string): ClassifiedAttachment {
  const ext = attachmentExtension(nameOrPath);
  const declared = String(mimeType || "").trim().toLowerCase();
  const mapped = ATTACHMENT_MIME_BY_EXT[ext];
  const effectiveMime = declared && declared !== "application/octet-stream" ? declared : mapped || declared || "application/octet-stream";
  const audioExt = ext in AUDIO_MIME_BY_EXT;
  const isAudio = audioExt || effectiveMime.startsWith("audio/");
  const finalMime = isAudio && !effectiveMime.startsWith("audio/") ? AUDIO_MIME_BY_EXT[ext] || "audio/mpeg" : effectiveMime;
  const isImage = !isAudio && (ATTACHMENT_IMAGE_EXTENSIONS.has(ext) || finalMime.startsWith("image/"));
  const isPdf = !isAudio && !isImage && (ext === ".pdf" || finalMime === "application/pdf");
  const isArchive = !isAudio && !isImage && !isPdf && (ATTACHMENT_ARCHIVE_EXTENSIONS.has(ext) || /(?:zip|gzip|tar|x-bzip2|x-xz|x-7z-compressed|vnd\.rar|java-archive)/.test(finalMime));
  const isDocument = !isAudio && !isImage && !isPdf && !isArchive && (ATTACHMENT_DOCUMENT_EXTENSIONS.has(ext) || /(?:msword|officedocument|opendocument|application\/rtf|epub)/.test(finalMime));
  const isCode = !isAudio && !isImage && !isPdf && !isArchive && !isDocument && (ATTACHMENT_CODE_EXTENSIONS.has(ext) || finalMime.startsWith("text/") || /(?:json|javascript|typescript|xml|yaml|toml|sql|wasm)/.test(finalMime));
  const kind: AttachmentKind = isAudio ? "audio" : isImage ? "image" : isPdf ? "pdf" : isArchive ? "archive" : isDocument ? "document" : isCode ? "code" : "file";
  return { kind, mimeType: finalMime, isAudio };
}

export function isAudioAttachment(nameOrPath: string, mimeType?: string): boolean {
  return classifyAttachmentFile(nameOrPath, mimeType).isAudio;
}

export interface MermaidPalette {
  background?: string;
  mainBkg?: string;
  primaryColor?: string;
  primaryTextColor?: string;
  primaryBorderColor?: string;
  lineColor?: string;
  secondaryColor?: string;
  tertiaryColor?: string;
  edgeLabelBackground?: string;
  fontFamily?: string;
  fontSize?: string;
}

export const NOCTURNE_MERMAID_PALETTE: Required<MermaidPalette> = {
  background: "#0c1b35",
  mainBkg: "#14274a",
  primaryColor: "#14274a",
  primaryTextColor: "#eaf2ff",
  primaryBorderColor: "#8fb4ff",
  lineColor: "#8fb4ff",
  secondaryColor: "#101f3d",
  tertiaryColor: "#0c1b35",
  edgeLabelBackground: "#0c1b35",
  fontFamily: '"IBM Plex Sans", system-ui, -apple-system, sans-serif',
  fontSize: "14px",
};

export function buildMermaidConfig(palette: MermaidPalette = {}): Record<string, unknown> {
  const merged = { ...NOCTURNE_MERMAID_PALETTE, ...palette };
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    fontFamily: merged.fontFamily,
    themeVariables: {
      darkMode: true,
      background: merged.background,
      mainBkg: merged.mainBkg,
      primaryColor: merged.primaryColor,
      primaryTextColor: merged.primaryTextColor,
      primaryBorderColor: merged.primaryBorderColor,
      lineColor: merged.lineColor,
      secondaryColor: merged.secondaryColor,
      tertiaryColor: merged.tertiaryColor,
      edgeLabelBackground: merged.edgeLabelBackground,
      clusterBkg: merged.secondaryColor,
      clusterBorder: merged.primaryBorderColor,
      nodeBorder: merged.primaryBorderColor,
      actorBkg: merged.primaryColor,
      actorBorder: merged.primaryBorderColor,
      actorTextColor: merged.primaryTextColor,
      signalColor: merged.lineColor,
      signalTextColor: merged.primaryTextColor,
      labelBoxBkgColor: merged.mainBkg,
      labelBoxBorderColor: merged.primaryBorderColor,
      labelTextColor: merged.primaryTextColor,
      loopTextColor: merged.primaryTextColor,
      noteBkgColor: merged.secondaryColor,
      noteBorderColor: merged.primaryBorderColor,
      noteTextColor: merged.primaryTextColor,
      fontSize: merged.fontSize,
    },
    flowchart: {
      useMaxWidth: true,
      htmlLabels: true,
      curve: "basis",
    },
    sequence: {
      useMaxWidth: true,
      wrap: true,
    },
    gantt: {
      useMaxWidth: true,
    },
  };
}

export const MERMAID_CACHE_LIMIT = 32;

export class LruCache<T> {
  private entries = new Map<string, T>();
  constructor(readonly limit: number = MERMAID_CACHE_LIMIT) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: T): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > Math.max(1, this.limit)) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  keys(): string[] {
    return [...this.entries.keys()];
  }
}
