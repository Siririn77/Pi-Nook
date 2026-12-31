/**
 * ide — Agentic IDE edit proposals.
 *
 * Works only inside Pi Nook desktop: the main process exposes a loopback
 * bridge (PI_NOOK_IDE_URL + PI_NOOK_IDE_TOKEN) bound to the active profile
 * (PI_NOOK_PROFILE_ID). The `propose_edit` tool submits a proposed change to
 * the IDE UI and returns a pending proposal id. It NEVER writes to disk: the
 * user must explicitly Accept (or Reject) the diff in Pi Nook before any file
 * is touched. Standalone Pi TUI has no bridge and the tool fails clearly.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const MAX_PROPOSAL_BYTES = 4 * 1024 * 1024;

function bridgeConfig(): { url: string; token: string; profileId: string; workspaceRoot: string } | null {
	const url = (process.env.PI_NOOK_IDE_URL || "").trim().replace(/\/+$/, "");
	const token = (process.env.PI_NOOK_IDE_TOKEN || "").trim();
	const profileId = (process.env.PI_NOOK_PROFILE_ID || "").trim();
	const workspaceRoot = (process.env.PI_NOOK_IDE_WORKSPACE || process.cwd() || "").trim();
	if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !token) return null;
	return { url, token, profileId, workspaceRoot };
}

interface BridgeRequestOptions {
	method?: "GET" | "POST";
	body?: Record<string, unknown>;
	timeoutMs?: number;
}

async function bridgeRequest(path: string, options: BridgeRequestOptions = {}): Promise<any> {
	const config = bridgeConfig();
	if (!config) {
		throw new Error(
			"Proposing edits is only available inside Pi Nook desktop (IDE bridge unavailable in Pi TUI or headless runs).",
		);
	}
	const controller = new AbortController();
	const timeoutMs = Math.max(1_000, options.timeoutMs ?? 30_000);
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetch(`${config.url}${path}`, {
			method: options.method || (options.body ? "POST" : "GET"),
			headers: {
				Authorization: `Bearer ${config.token}`,
				"x-pi-nook-profile-id": config.profileId,
				...(options.body ? { "content-type": "application/json" } : {}),
			},
			body: options.body ? JSON.stringify(options.body) : undefined,
			signal: controller.signal,
		});
		let payload: any = null;
		try {
			payload = await response.json();
		} catch {}
		if (!response.ok || payload?.ok === false) {
			const message = payload?.error || `IDE bridge HTTP ${response.status}`;
			throw new Error(String(message));
		}
		return payload || {};
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw new Error(`IDE bridge request timed out after ${timeoutMs}ms`);
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

function textResult(text: string, details?: any) {
	return { content: [{ type: "text" as const, text }], ...(details ? { details } : {}) };
}

function validateRelativePath(value: unknown): string {
	const raw = String(value ?? "").trim().replace(/\\/g, "/");
	if (!raw) throw new Error("filePath is required (workspace-relative path)");
	if (raw.includes("\0")) throw new Error("filePath contains an invalid character");
	if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) {
		throw new Error("filePath must be relative to the workspace (absolute paths are not allowed)");
	}
	const segments = raw.split("/").filter((part) => part !== "" && part !== ".");
	if (!segments.length || segments.some((part) => part === "..")) {
		throw new Error("filePath must stay inside the workspace (no '..' traversal)");
	}
	return segments.join("/");
}

function ideExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "propose_edit",
		label: "Propose edit",
		description:
			"Propose a reviewable edit to a workspace file in Pi Nook IDE. Submits oldText/newText (or full newText) to the editor as a pending diff proposal and returns its proposal id. NEVER writes to disk: the file stays unchanged until the user explicitly clicks Accept in Pi Nook (Reject discards). Only available inside Pi Nook desktop; standalone Pi TUI errors. Prefer precise oldText replacements; read the file first so oldText matches exactly.",
		promptSnippet: "Propose a reviewable edit for the user to Accept/Reject in Pi Nook IDE (never writes by itself)",
		promptGuidelines: [
			"Use propose_edit for code changes the user should review in the IDE; always pass a workspace-relative filePath.",
			"Prefer oldText + newText with an exact oldText snippet from the current file; omit oldText only for a full-file replacement, or for a new file (oldText must be empty).",
			"The tool only creates a pending proposal — it never modifies the file. Tell the user the proposal is waiting in the IDE and requires Accept.",
			"propose_edit is unavailable in standalone Pi TUI, read-only modes (Ask/Plan), and subagents; do not claim an edit was applied until the user accepts it.",
		],
		parameters: Type.Object({
			filePath: Type.String({ description: "Workspace-relative file path (no leading slash, no '..')" }),
			newText: Type.String({ description: "Replacement text (or full file content when oldText is omitted)" }),
			oldText: Type.Optional(
				Type.String({ description: "Exact existing text to replace; omit for full-file replacement or a new file" }),
			),
			baseHash: Type.Optional(Type.String({ description: "Optional hash returned by read_file to detect stale edits" })),
			title: Type.Optional(Type.String({ description: "Short human-readable proposal title" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const config = bridgeConfig();
			if (!config) {
				throw new Error(
					"Proposing edits is only available inside Pi Nook desktop (IDE bridge unavailable in Pi TUI or headless runs).",
				);
			}
			const filePath = validateRelativePath(params?.filePath);
			if (typeof params?.newText !== "string") throw new Error("newText is required");
			if (params?.oldText !== undefined && typeof params.oldText !== "string") {
				throw new Error("oldText must be a string");
			}
			if (Buffer.byteLength(params.newText, "utf8") > MAX_PROPOSAL_BYTES) {
				throw new Error("newText is too large (max 4 MB)");
			}
			if (typeof params?.oldText === "string" && Buffer.byteLength(params.oldText, "utf8") > MAX_PROPOSAL_BYTES) {
				throw new Error("oldText is too large (max 4 MB)");
			}
			const body: Record<string, unknown> = {
				workspaceRoot: config.workspaceRoot,
				filePath,
				newText: params.newText,
			};
			if (typeof params?.oldText === "string") body.oldText = params.oldText;
			if (typeof params?.baseHash === "string" && params.baseHash.trim()) body.baseHash = params.baseHash.trim();
			if (typeof params?.title === "string" && params.title.trim()) body.title = params.title.trim().slice(0, 200);
			const data = await bridgeRequest("/propose-edit", { body });
			const proposal = data?.proposal || {};
			const id = String(proposal.id || "");
			if (!id) throw new Error("IDE bridge returned no proposal id");
			const summary = `${Number(proposal.additions) || 0} addition(s), ${Number(proposal.deletions) || 0} deletion(s)`;
			return textResult(
				[
					`Proposal created (pending user review): ${id}`,
					`File: ${proposal.filePath || filePath} · ${summary}${proposal.isNewFile ? " · new file" : ""}`,
					"The file has NOT been modified. The user must open Pi Nook IDE and click Accept to apply this proposal (Reject discards it).",
				].join("\n"),
				{ pending: true, proposal },
			);
		},
	});
}

export default ideExtension;
