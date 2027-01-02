import type { PromptAttachment, PromptImageAttachment, WorkspaceFileReadResult } from "../types";

export const MAX_ATTACHMENTS = 8;
export const MAX_TEXT_FILE_CHARS = 200_000;
export const MAX_TEXT_FILE_BYTES = 512 * 1024;
export const MAX_TEXT_TOTAL_CHARS = 400_000;
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_BINARY_BYTES = 25 * 1024 * 1024;

export const ATTACHMENT_START = "<pi_nook_attachments>";
export const ATTACHMENT_END = "</pi_nook_attachments>";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".mdx", ".rst", ".adoc", ".csv", ".tsv", ".log", ".ini", ".cfg", ".conf", ".env",
  ".json", ".jsonc", ".json5", ".yaml", ".yml", ".toml", ".xml", ".html", ".htm", ".css", ".scss", ".sass", ".less",
  ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte", ".astro",
  ".py", ".pyi", ".rb", ".php", ".go", ".rs", ".java", ".kt", ".kts", ".scala", ".swift", ".m", ".mm",
  ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".cs", ".fs", ".lua", ".pl", ".pm", ".r", ".jl",
  ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".cmd", ".sql", ".graphql", ".gql", ".proto",
  ".gitignore", ".gitattributes", ".editorconfig", ".npmrc", ".prettierrc", ".eslintrc", ".babelrc", ".lock",
  ".svg", ".gitmodules", ".tex", ".bib", ".org", ".nix", ".tf", ".hcl", ".ex", ".exs", ".erl", ".clj",
  ".cljs", ".edn", ".elm", ".dart", ".zig", ".nim", ".v", ".sol",
]);
const BINARY_EXTENSIONS = new Set([
  ".pdf", ".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".tar", ".jar", ".war", ".class", ".wasm", ".o",
  ".a", ".so", ".dylib", ".dll", ".exe", ".msi", ".dmg", ".iso", ".img", ".bin", ".dat", ".db", ".sqlite", ".sqlite3",
  ".mp3", ".wav", ".flac", ".ogg", ".oga", ".m4a", ".aac", ".mp4", ".m4v", ".mov", ".avi", ".mkv", ".webm",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".rtf", ".epub",
  ".ttf", ".otf", ".woff", ".woff2", ".eot", ".ico", ".icns",
]);

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".js": "text/javascript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".html": "text/html",
  ".css": "text/css",
  ".py": "text/x-python",
  ".sh": "text/x-shellscript",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".wasm": "application/wasm",
};

let attachCounter = 1;

export function nextAttachmentId(prefix = "att"): string {
  return `${prefix}-${attachCounter++}`;
}

function extensionOf(name: string): string {
  const clean = String(name || "").toLowerCase();
  const idx = clean.lastIndexOf(".");
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (idx <= slash || idx < 0) return "";
  return clean.slice(idx);
}

export function mimeTypeForFile(name: string, declared?: string): string {
  if (declared && declared !== "application/octet-stream") return declared;
  return MIME_BY_EXT[extensionOf(name)] || declared || "application/octet-stream";
}

export function isImageFile(file: { name: string; type: string }): boolean {
  if (file.type.startsWith("image/")) return true;
  return IMAGE_EXTENSIONS.has(extensionOf(file.name));
}

export function isImagePath(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(extensionOf(filePath));
}

function isTextExtension(ext: string): boolean {
  return TEXT_EXTENSIONS.has(ext);
}

function isBinaryExtension(ext: string): boolean {
  return BINARY_EXTENSIONS.has(ext);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

async function hasNullPrefix(file: File): Promise<boolean> {
  try {
    const buffer = await file.slice(0, 8192).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    for (let index = 0; index < bytes.length; index++) {
      if (bytes[index] === 0) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export interface FileAttachmentResult {
  image?: PromptImageAttachment;
  file?: PromptAttachment;
  error?: string;
}

export async function readBrowserFileAsAttachment(file: File): Promise<FileAttachmentResult> {
  const name = file.name || "file";
  const mimeType = mimeTypeForFile(name, file.type);
  const size = file.size;
  const ext = extensionOf(name);

  if (isImageFile({ name, type: file.type })) {
    if (size > MAX_IMAGE_BYTES) {
      return { error: `${name}: image is too large (max ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB)` };
    }
    try {
      const dataUrl = await fileToDataUrl(file);
      const comma = dataUrl.indexOf(",");
      const meta = dataUrl.slice(0, comma);
      const resolvedMime = /data:([^;]+);/.exec(meta)?.[1] || mimeType || "image/png";
      const data = dataUrl.slice(comma + 1);
      return {
        image: {
          id: nextAttachmentId("img"),
          kind: "image",
          name,
          mimeType: resolvedMime,
          size,
          data,
          preview: dataUrl,
        },
      };
    } catch (error) {
      return { error: `${name}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  if (size > MAX_BINARY_BYTES) {
    return { error: `${name}: file is too large (max ${Math.round(MAX_BINARY_BYTES / 1024 / 1024)} MB)` };
  }

  const binary = isBinaryExtension(ext) || (!isTextExtension(ext) && (await hasNullPrefix(file)));
  if (binary) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const staged = await window.piDesktop.files.stage({
        name,
        mimeType,
        dataBase64: bytesToBase64(bytes),
      });
      return {
        file: {
          id: nextAttachmentId("file"),
          kind: "binary",
          name,
          mimeType,
          size,
          path: staged.path,
          truncated: false,
        },
      };
    } catch (error) {
      return { error: `${name}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  try {
    const slice = file.slice(0, MAX_TEXT_FILE_BYTES + 1);
    const bytes = new Uint8Array(await slice.arrayBuffer());
    let text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    let truncated = size > bytes.length;
    if (text.length > MAX_TEXT_FILE_CHARS) {
      text = text.slice(0, MAX_TEXT_FILE_CHARS);
      truncated = true;
    }
    return {
      file: {
        id: nextAttachmentId("file"),
        kind: "text",
        name,
        mimeType,
        size,
        text,
        truncated,
      },
    };
  } catch (error) {
    return { error: `${name}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function attachmentFromWorkspaceRead(result: WorkspaceFileReadResult): FileAttachmentResult {
  if (result.kind === "image" && typeof result.data === "string") {
    return {
      image: {
        id: nextAttachmentId("img"),
        kind: "image",
        name: result.name,
        mimeType: result.mimeType,
        size: result.size,
        data: result.data,
        preview: result.preview || `data:${result.mimeType};base64,${result.data}`,
        path: result.path,
        relativePath: result.relativePath,
      },
    };
  }
  if (result.kind === "text") {
    return {
      file: {
        id: nextAttachmentId("file"),
        kind: "text",
        name: result.name,
        mimeType: result.mimeType,
        size: result.size,
        path: result.path,
        relativePath: result.relativePath,
        text: result.text || "",
        truncated: Boolean(result.truncated),
      },
    };
  }
  return {
    file: {
      id: nextAttachmentId("file"),
      kind: "binary",
      name: result.name,
      mimeType: result.mimeType,
      size: result.size,
      path: result.path,
      relativePath: result.relativePath,
      truncated: false,
    },
  };
}

function escapeAttr(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, " ");
}

function unescapeAttr(value: string): string {
  return String(value || "")
    .replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function formatPromptWithAttachments(text: string, files?: PromptAttachment[]): string {
  const prompt = String(text || "").trim();
  if (!files || files.length === 0) return prompt;
  const lines: string[] = [ATTACHMENT_START];
  for (const file of files) {
    const pathAttr = file.relativePath || file.path || file.name;
    const attrs = [
      `name="${escapeAttr(file.name)}"`,
      `path="${escapeAttr(pathAttr)}"`,
      `mime="${escapeAttr(file.mimeType)}"`,
      `size="${Number.isFinite(file.size) ? file.size : 0}"`,
      `kind="${file.kind}"`,
      ...(file.truncated ? ["truncated=\"true\""] : []),
    ].join(" ");
    if (file.kind === "text" && typeof file.text === "string") {
      const content = file.text.replace(/<\/pi_nook_attachments>/gi, "<\\/pi_nook_attachments>");
      lines.push(`<attachment ${attrs}>`);
      lines.push(content);
      lines.push("</attachment>");
    } else {
      lines.push(`<attachment ${attrs} />`);
      if (file.path) lines.push(`Binary file: ${file.path}`);
    }
  }
  lines.push(ATTACHMENT_END);
  return [prompt, lines.join("\n")].filter(Boolean).join("\n\n");
}

export interface ParsedAttachmentMeta {
  name: string;
  path: string;
  mimeType: string;
  size: number;
  kind: string;
  truncated: boolean;
}

export interface ParsedPrompt {
  text: string;
  attachments: ParsedAttachmentMeta[];
}

export function parsePromptAttachments(raw: string): ParsedPrompt {
  const input = String(raw || "");
  const start = input.lastIndexOf(ATTACHMENT_START);
  if (start < 0) return { text: input, attachments: [] };
  const end = input.indexOf(ATTACHMENT_END, start + ATTACHMENT_START.length);
  if (end < 0) return { text: input, attachments: [] };
  const block = input.slice(start + ATTACHMENT_START.length, end);
  const text = `${input.slice(0, start)}${input.slice(end + ATTACHMENT_END.length)}`.trim();
  const attachments: ParsedAttachmentMeta[] = [];
  const openRe = /<attachment\s+([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(block))) {
    const attrs: Record<string, string> = {};
    const attrRe = /(\w+)="([^"]*)"/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(match[1]))) attrs[attrMatch[1]] = unescapeAttr(attrMatch[2]);
    if (attrs.name) {
      attachments.push({
        name: attrs.name,
        path: attrs.path || attrs.name,
        mimeType: attrs.mime || "application/octet-stream",
        size: Number(attrs.size) || 0,
        kind: attrs.kind || "file",
        truncated: attrs.truncated === "true",
      });
    }
  }
  return { text, attachments };
}

export function formatMentionText(relativePath: string): string {
  const clean = String(relativePath || "").replace(/\//g, "/");
  if (!clean) return "@";
  if (/\s/.test(clean) || clean.includes("\"")) {
    return `@"${clean.replace(/"/g, "'")}"`;
  }
  return `@${clean}`;
}

export function extractMentionTokens(text: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const re = /(^|[\s(])@(?:"([^"\n]+)"|([^\s@<>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(String(text || "")))) {
    let token = match[2] || match[3] || "";
    if (!match[2]) token = token.replace(/[.,;:!?]+$/, "");
    if (!token || seen.has(token)) continue;
    seen.add(token);
    result.push(token);
  }
  return result;
}

export interface MentionContext {
  start: number;
  end: number;
  query: string;
}

export function findMentionContext(
  value: string,
  caret: number,
  options?: { allowSpaces?: boolean },
): MentionContext | null {
  const text = String(value || "");
  const pos = Math.max(0, Math.min(text.length, caret));
  const before = text.slice(0, pos);
  const quoted = /(^|[\s(])@"([^"\n]*)$/.exec(before);
  if (quoted) {
    const query = quoted[2];
    return { start: before.length - query.length - 2, end: pos, query };
  }
  const pattern = options?.allowSpaces ? /(^|[\s(])@([^@"\n]*)$/ : /(^|[\s(])@([^\s@"\n]*)$/;
  const match = pattern.exec(before);
  if (!match) return null;
  const query = match[2];
  const start = before.length - query.length - 1;
  return { start, end: pos, query };
}

function isSubsequence(haystack: string, needle: string): boolean {
  let index = 0;
  for (const char of haystack) {
    if (char === needle[index]) index++;
    if (index === needle.length) return true;
  }
  return needle.length === 0;
}

export interface MentionAttachmentInput {
  id?: string;
  name: string;
  relativePath?: string;
  path?: string;
  kind?: string;
  mimeType?: string;
  size?: number;
}

export interface MentionCandidate {
  path: string;
  name: string;
  dir: string;
  isImage: boolean;
  attached: boolean;
  size?: number;
  mimeType?: string;
  kind?: string;
  attachmentIndex?: number;
  attachmentId?: string;
  attachmentName?: string;
}

function normalizeSlashPath(value: unknown): string {
  return String(value || "").replace(/\\/g, "/");
}

function normalizeMentionToken(token: string): string {
  let clean = String(token || "").trim();
  if (clean.startsWith("@")) clean = clean.slice(1);
  if (
    clean.length >= 2 &&
    ((clean.startsWith("\"") && clean.endsWith("\"")) || (clean.startsWith("'") && clean.endsWith("'")))
  ) {
    clean = clean.slice(1, -1);
  } else {
    clean = clean.replace(/^["']+|["']+$/g, "");
  }
  return normalizeSlashPath(clean);
}

export function attachmentMatchesMention(
  attachment: MentionAttachmentInput,
  token: string,
  assignedToken?: string,
): boolean {
  const clean = normalizeMentionToken(token);
  if (!clean) return false;
  const base = clean.split("/").pop() || clean;
  const relativePath = normalizeSlashPath(attachment.relativePath);
  const filePath = normalizeSlashPath(attachment.path);
  const name = normalizeSlashPath(attachment.name);
  if (assignedToken !== undefined) {
    const assigned = normalizeMentionToken(assignedToken);
    if (!assigned) return false;
    if (clean === assigned) return true;
    const ownBase = attachedMentionPath(attachment);
    // A disambiguated attachment (e.g. image-2.png) only answers to its own token
    // so it can never steal the base token owned by the first colliding attachment.
    if (assigned !== ownBase) {
      const assignedBase = assigned.split("/").pop() || assigned;
      return base === assignedBase;
    }
  }
  if (relativePath && relativePath === clean) return true;
  if (filePath && filePath === clean) return true;
  if (name && name === clean) return true;
  return Boolean(name && name === base);
}

function splitMentionPath(value: string): { name: string; dir: string } {
  const slash = value.lastIndexOf("/");
  if (slash < 0) return { name: value, dir: "" };
  return { name: value.slice(slash + 1), dir: value.slice(0, slash + 1) };
}

function isAbsoluteMentionPath(value: string): boolean {
  return /^([a-zA-Z]:)?\//.test(value);
}

function attachedMentionPath(attachment: MentionAttachmentInput): string {
  const relative = normalizeSlashPath(attachment.relativePath);
  if (relative && !isAbsoluteMentionPath(relative)) return relative;
  return normalizeSlashPath(attachment.name);
}

function splitTokenStem(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) return { stem: name.slice(0, dot), ext: name.slice(dot) };
  return { stem: name, ext: "" };
}

/**
 * Assign deterministic, collision-free mention tokens for a list of attachments.
 * Non-colliding attachments keep their existing relativePath/name token; colliding
 * names get a numeric suffix before the extension (image.png, image-2.png). Base
 * tokens of every attachment are reserved so a collision never renames a later
 * non-colliding file.
 */
export function assignAttachmentMentionTokens(attachments: MentionAttachmentInput[]): string[] {
  const list = Array.isArray(attachments) ? attachments : [];
  const basePaths = list.map((attachment) =>
    attachment && attachment.name ? attachedMentionPath(attachment) : "",
  );
  const reserved = new Set<string>();
  for (const base of basePaths) {
    if (base) reserved.add(base.toLowerCase());
  }
  const used = new Set<string>();
  const tokens: string[] = [];
  for (let index = 0; index < list.length; index++) {
    const base = basePaths[index];
    if (!base) {
      tokens.push("");
      continue;
    }
    const key = base.toLowerCase();
    if (!used.has(key)) {
      used.add(key);
      tokens.push(base);
      continue;
    }
    const { dir, name } = splitMentionPath(base);
    const { stem, ext } = splitTokenStem(name);
    let suffix = 2;
    let candidate = "";
    do {
      candidate = `${dir}${stem}-${suffix}${ext}`;
      suffix++;
    } while (used.has(candidate.toLowerCase()) || reserved.has(candidate.toLowerCase()));
    used.add(candidate.toLowerCase());
    tokens.push(candidate);
  }
  return tokens;
}

export interface MentionedAttachmentMatch<T extends MentionAttachmentInput = MentionAttachmentInput> {
  attachment: T;
  index: number;
  token: string;
}

/** Resolve a mention token against an attachment list, honoring disambiguated tokens. */
export function findMentionedAttachment<T extends MentionAttachmentInput>(
  attachments: T[],
  token: string,
): MentionedAttachmentMatch<T> | null {
  const list = Array.isArray(attachments) ? attachments : [];
  const tokens = assignAttachmentMentionTokens(list);
  const clean = normalizeMentionToken(token);
  if (!clean) return null;
  for (let index = 0; index < list.length; index++) {
    const assigned = tokens[index];
    if (!assigned) continue;
    if (normalizeMentionToken(assigned) === clean) {
      return { attachment: list[index], index, token: assigned };
    }
  }
  for (let index = 0; index < list.length; index++) {
    if (!tokens[index]) continue;
    if (attachmentMatchesMention(list[index], token, tokens[index])) {
      return { attachment: list[index], index, token: tokens[index] };
    }
  }
  return null;
}

function attachmentMatchesQuery(candidatePath: string, name: string, query: string): boolean {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  const haystack = `${name}\n${candidatePath}`.toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((token) => haystack.includes(token));
}

export function buildMentionCandidates(
  workspaceFiles: string[],
  attachments: MentionAttachmentInput[],
  query: string,
  limit = 12,
): MentionCandidate[] {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 12;
  if (cap === 0) return [];
  const attachmentList = Array.isArray(attachments) ? attachments : [];
  const attachmentTokens = assignAttachmentMentionTokens(attachmentList);
  const attached: MentionCandidate[] = [];
  for (let index = 0; index < attachmentList.length; index++) {
    const attachment = attachmentList[index];
    if (!attachment || !attachment.name) continue;
    const candidatePath = attachmentTokens[index];
    if (!candidatePath) continue;
    if (!attachmentMatchesQuery(candidatePath, attachment.name, query)) continue;
    const { name, dir } = splitMentionPath(candidatePath);
    const isImage =
      attachment.kind === "image" || isImagePath(candidatePath) || isImagePath(attachment.name);
    attached.push({
      path: candidatePath,
      name: name || attachment.name,
      dir,
      isImage,
      attached: true,
      size: attachment.size,
      mimeType: attachment.mimeType,
      kind: attachment.kind,
      attachmentIndex: index,
      ...(attachment.id !== undefined ? { attachmentId: attachment.id } : {}),
      attachmentName: attachment.name,
    });
  }
  if (attached.length >= cap) return attached.slice(0, cap);
  const q = String(query || "").trim();
  const files = Array.isArray(workspaceFiles) ? workspaceFiles : [];
  const matchedWorkspace = q ? filterWorkspaceFiles(files, q, Math.max(40, cap)) : files;
  const images: MentionCandidate[] = [];
  const plainFiles: MentionCandidate[] = [];
  const seenWorkspace = new Set<string>();
  for (const file of matchedWorkspace) {
    if (!file || seenWorkspace.has(file)) continue;
    if (
      attachmentList.some((attachment, index) =>
        attachmentMatchesMention(attachment, file, attachmentTokens[index] || undefined),
      )
    ) {
      continue;
    }
    seenWorkspace.add(file);
    const { name, dir } = splitMentionPath(file);
    const isImage = isImagePath(file);
    const candidate: MentionCandidate = {
      path: file,
      name,
      dir,
      isImage,
      attached: false,
      kind: isImage ? "image" : "file",
    };
    if (isImage) images.push(candidate);
    else plainFiles.push(candidate);
  }
  // Attached files lead; then workspace images, then workspace files (preserves prior grouping).
  return [...attached, ...images, ...plainFiles].slice(0, cap);
}

export function filterWorkspaceFiles(files: string[], query: string, limit = 12): string[] {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return files.slice(0, limit);
  const scored: { file: string; score: number }[] = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const base = lower.split("/").pop() || lower;
    let score = -1;
    if (base.startsWith(q)) score = 0;
    else if (base.includes(q)) score = 1;
    else if (lower.startsWith(q)) score = 2;
    else if (lower.includes(q)) score = 3;
    else if (isSubsequence(lower, q)) score = 4;
    if (score >= 0) scored.push({ file, score });
  }
  scored.sort((a, b) => a.score - b.score || a.file.length - b.file.length || a.file.localeCompare(b.file));
  return scored.slice(0, limit).map((item) => item.file);
}
