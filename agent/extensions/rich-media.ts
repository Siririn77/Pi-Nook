/**
 * rich-media — tell the embedded Pi Nook model how to embed images and Mermaid
 * diagrams in assistant responses. Only active inside Pi Nook (PI_NOOK_EMBEDDED=1);
 * the TUI Pi agent is left untouched.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SECTION_NAME = "rich_media";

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
}
