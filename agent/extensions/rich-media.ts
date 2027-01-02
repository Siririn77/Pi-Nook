/**
 * rich-media — tell the embedded Pi Nook model how to embed images, Mermaid
 * diagrams and attach workspace files/audio to assistant replies. Only active
 * inside Pi Nook (PI_NOOK_EMBEDDED=1); the TUI Pi agent is left untouched.
 */

import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const SECTION_NAME = "rich_media";

const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".ogg", ".oga", ".m4a", ".aac", ".flac", ".opus", ".weba"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif", ".svg", ".ico"]);

const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".oga": "audio/ogg",
	".m4a": "audio/mp4",
	".aac": "audio/aac",
	".flac": "audio/flac",
	".opus": "audio/ogg",
	".weba": "audio/webm",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".bmp": "image/bmp",
	".avif": "image/avif",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".pdf": "application/pdf",
	".zip": "application/zip",
	".gz": "application/gzip",
	".tgz": "application/gzip",
	".tar": "application/x-tar",
	".bz2": "application/x-bzip2",
	".xz": "application/x-xz",
	".7z": "application/x-7z-compressed",
	".rar": "application/vnd.rar",
	".txt": "text/plain",
	".md": "text/markdown",
	".markdown": "text/markdown",
	".csv": "text/csv",
	".json": "application/json",
	".yaml": "application/yaml",
	".yml": "application/yaml",
	".toml": "application/toml",
	".xml": "application/xml",
	".html": "text/html",
	".htm": "text/html",
	".css": "text/css",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".cjs": "text/javascript",
	".jsx": "text/javascript",
	".ts": "text/typescript",
	".tsx": "text/typescript",
	".py": "text/x-python",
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

const SENSITIVE_BASENAME_PATTERNS = [
	/^\.env($|\.)/i,
	/^auth\.json$/i,
	/^credentials/i,
	/^secrets/i,
	/\.(pem|key|p12|pfx)$/i,
	/^id_rsa/i,
	/^id_ed25519/i,
];
const SENSITIVE_SEGMENTS = new Set([".ssh", ".gnupg", ".git"]);

function isSensitiveAttachmentPath(relPath: string): boolean {
	const segments = String(relPath || "").replace(/\\/g, "/").split("/").filter(Boolean);
	if (segments.some((segment) => SENSITIVE_SEGMENTS.has(segment.toLowerCase()))) return true;
	const base = segments[segments.length - 1] || "";
	return SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(base));
}

function normalizeAttachmentPath(raw: unknown): string {
	const input = String(raw ?? "").trim();
	if (!input) throw new Error("A workspace-relative file path is required");
	if (input.includes("\0")) throw new Error("Invalid file path");
	if (input.includes("\\")) throw new Error("Use forward slashes in workspace paths");
	if (path.isAbsolute(input) || input.startsWith("/") || /^[A-Za-z]:/.test(input) || input.startsWith("~")) {
		throw new Error("Only workspace-relative paths are allowed");
	}
	const normalized = input.replace(/^\.\/+/, "");
	const segments = normalized.split("/");
	if (segments.some((segment) => segment === "..")) throw new Error("File path escapes the workspace");
	if (!normalized || segments.some((segment) => segment === "")) throw new Error("Invalid workspace file path");
	return normalized;
}

function attachmentKindAndMime(name: string): { kind: "audio" | "image" | "file"; mimeType: string } {
	const ext = path.extname(name).toLowerCase();
	const mapped = ATTACHMENT_MIME_BY_EXT[ext] || "application/octet-stream";
	if (AUDIO_EXTENSIONS.has(ext) || mapped.startsWith("audio/")) return { kind: "audio", mimeType: mapped };
	if (IMAGE_EXTENSIONS.has(ext) || mapped.startsWith("image/")) return { kind: "image", mimeType: mapped };
	return { kind: "file", mimeType: mapped };
}

function formatAttachmentSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function resolveAttachmentFile(rawPath: unknown, root = process.cwd()) {
	const relativePath = normalizeAttachmentPath(rawPath);
	if (isSensitiveAttachmentPath(relativePath)) throw new Error("Refusing to attach sensitive files (env, keys, credentials or repository internals)");
	let rootReal: string;
	try {
		rootReal = realpathSync(root);
	} catch {
		throw new Error("Workspace directory not found");
	}
	if (!statSync(rootReal).isDirectory()) throw new Error("Workspace directory not found");
	const candidate = path.resolve(rootReal, relativePath);
	if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${path.sep}`)) throw new Error("File is outside the workspace");
	if (!existsSync(candidate)) throw new Error("File not found");
	let realPath: string;
	try {
		realPath = realpathSync(candidate);
	} catch {
		throw new Error("File not found");
	}
	if (realPath !== rootReal && !realPath.startsWith(`${rootReal}${path.sep}`)) throw new Error("File is outside the workspace");
	const realRelative = path.relative(rootReal, realPath).split(path.sep).join("/");
	if (isSensitiveAttachmentPath(realRelative)) throw new Error("Refusing to attach sensitive files (env, keys, credentials or repository internals)");
	let stats;
	try {
		stats = statSync(realPath);
	} catch {
		throw new Error("File not found");
	}
	if (!stats.isFile()) throw new Error("Not a regular file");
	const name = path.basename(relativePath);
	const { kind, mimeType } = attachmentKindAndMime(name);
	return { relativePath, realPath, name, size: stats.size, kind, mimeType };
}

function registerAttachFileTool(pi: ExtensionAPI): void {
	if (typeof (pi as any)?.registerTool !== "function") return;
	pi.registerTool({
		name: "attach_file",
		label: "Attach file",
		description: "Attach a workspace file to your assistant reply as a clickable file card, with a native inline audio player for audio files.",
		promptSnippet: "Attach a workspace file (document, PDF, archive, code, image or audio) to your reply",
		promptGuidelines: [
			"Call attach_file with a workspace-relative path (optional title) to show a clickable file card in your reply; Pi Nook renders the card and audio player automatically, so never paste absolute paths or file contents.",
			"Works for any file type in the workspace, including audio you generate or save there (WAV, MP3, OGG, M4A, AAC, FLAC, OPUS) — audio plays inline in Pi Nook.",
			"Never attach .env files, keys, credentials or other sensitive files; paths that are absolute, traverse outside the workspace or do not exist are rejected.",
		],
		parameters: Type.Object({
			path: Type.String({ description: "Workspace-relative file path" }),
			title: Type.Optional(Type.String({ description: "Optional display title/caption" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const resolved = resolveAttachmentFile(params?.path);
			const title = String(params?.title ?? "").trim().slice(0, 200);
			const kindLabel = resolved.kind === "audio" ? "audio" : resolved.kind === "image" ? "image" : "file";
			const text = `Attached ${resolved.name} (${kindLabel}, ${formatAttachmentSize(resolved.size)}) as a Pi Nook attachment. Pi Nook renders it automatically as a clickable file card${resolved.kind === "audio" ? " with a native inline audio player" : ""}; do not paste the file contents or an absolute path.`;
			return {
				content: [{ type: "text" as const, text }],
				details: {
					attachment: {
						path: resolved.relativePath,
						name: resolved.name,
						title: title || "",
						mimeType: resolved.mimeType,
						size: resolved.size,
						kind: resolved.kind,
					},
				},
			};
		},
	});
}

export { resolveAttachmentFile, normalizeAttachmentPath, isSensitiveAttachmentPath };


export function buildRichMediaGuide(): string {
	const lines: string[] = [];
	lines.push("## Rich media in Pi Nook");
	lines.push("");
	lines.push(
		"Pi Nook renders Markdown images and Mermaid diagrams inside assistant messages. Use them when a visual genuinely helps; keep explanations concise.",
	);
	lines.push("");
	lines.push("Images (standard Markdown only — do not write raw HTML `<img>`):");
	lines.push("- Workspace file: `![short alt](relative/path.png)` — relative to the project root, inside the workspace (e.g. `docs/diagram.png`).");
	lines.push("- Remote raster image: `![short alt](https://example.com/picture.png)` — PNG, JPEG, GIF, WebP, AVIF or BMP, up to 10 MB; private/loopback hosts, SVG and URL credentials are blocked.");
	lines.push("- Inline data URL: `![short alt](data:image/png;base64,...)` — raster base64 only.");
	lines.push("- Always write a meaningful `alt` text: it becomes the caption and fallback label.");
	lines.push("- Never use `file://`, absolute filesystem paths, `javascript:`, SVG images, or paths containing `..`.");
	lines.push("");
	lines.push("Mermaid diagrams (fenced ```mermaid block):");
	lines.push("- Supported: `flowchart TD`, `sequenceDiagram`, `stateDiagram-v2`, `classDiagram`, `erDiagram`, `gantt`, `pie`, `journey`, etc.");
	lines.push("- Keep node labels short and wrap tricky labels in double quotes; use simple ASCII identifiers.");
	lines.push("- A diagram renders after the response finishes streaming. If the syntax is invalid, Pi Nook falls back to showing the code block with the parse error, so prefer valid, small diagrams.");
	lines.push("");
	lines.push("Example:");
	lines.push("");
	lines.push("```mermaid");
	lines.push("flowchart LR");
	lines.push("  A[Request] --> B[Plan]");
	lines.push("  B --> C[Build]");
	lines.push("  C --> D[Verify]");
	lines.push("```");
	lines.push("");
	lines.push("## Attaching files and audio to your reply");
	lines.push("");
	lines.push("Pi Nook can render clickable file cards and a native inline audio player directly in your assistant reply. Call the `attach_file` tool with a workspace-relative `path` (and an optional `title`):");
	lines.push("- Works for any file type inside the workspace: documents, PDFs, archives, code, images and audio.");
	lines.push("- Pi Nook renders the file card or inline audio player automatically — never paste absolute paths and never copy the file contents into your reply.");
	lines.push("- Use it for files you want the user to open or download, including audio you generate or save in the workspace (WAV, MP3, OGG, M4A, AAC, FLAC, OPUS).");
	lines.push("- Never attach `.env` files, keys, credentials or other sensitive files; paths outside the workspace, absolute paths and `..` traversal are rejected.");
	return lines.join("\n");
}

export default function richMediaExtension(pi: ExtensionAPI): void {
	pi.on("before_agent_start", (event: any) => {
		if (process.env.PI_NOOK_EMBEDDED !== "1") return;
		const options = event?.systemPromptOptions;
		if (!options || typeof options !== "object") return;
		if (!options.sections || typeof options.sections !== "object") options.sections = {};
		options.sections[SECTION_NAME] = buildRichMediaGuide();
	});
	if (process.env.PI_NOOK_EMBEDDED === "1") {
		registerAttachFileTool(pi);
	}
}
