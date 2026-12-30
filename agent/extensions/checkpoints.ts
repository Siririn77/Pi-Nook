/**
 * checkpoints — capture a shadow Git snapshot before file-mutating tool calls
 * (edit / write / dangerous bash) through Pi Nook's loopback checkpoint bridge.
 *
 * Only active when the main process exposes PI_NOOK_CHECKPOINT_URL +
 * PI_NOOK_CHECKPOINT_TOKEN. Failures never block tool execution.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const BRIDGE_URL = (process.env.PI_NOOK_CHECKPOINT_URL || "").trim().replace(/\/+$/, "");
const BRIDGE_TOKEN = (process.env.PI_NOOK_CHECKPOINT_TOKEN || "").trim();
const BRIDGE_AVAILABLE = /^http:\/\/127\.0\.0\.1:\d+$/.test(BRIDGE_URL) && BRIDGE_TOKEN.length > 0;

const MUTATING_TOOLS = new Set(["edit", "write"]);

// Conservative detector for bash commands likely to mutate workspace files.
// Ordinary inspection/build/test commands are ignored; a snapshot is taken
// before commands such as rm/mv/cp/git checkout/reset/restore/apply, in-place
// sed/perl, installs and shell redirections.
const DANGEROUS_BASH_RE =
	/(?:^|[;&|]\s*|\s)(?:sudo\s+)?(?:rm|rmdir|mv|cp|mkdir|touch|chmod|chown|ln|tee|truncate|dd|patch|unzip|tar\s+(?:-[a-z]*x|x)|rsync|install)\b|(?:^|[;&|]\s*|\s)(?:sed|perl)\s+[^;&|]*\s-i\b|(?:^|[;&|]\s*|\s)git\s+(?:checkout|switch|reset|clean|restore|apply|stash|merge|rebase|cherry-pick|pull|submodule)\b|(?:^|[;&|]\s*|\s)(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|remove|uninstall|update|up|link)\b|(?:^|[;&|]\s*|\s)(?:pip|pip3|python3?\s+-m\s+pip)\s+install\b|(?:^|[;&|]\s*|\s)cargo\s+(?:add|remove|fix)\b|(?:^|[;&|]\s*|\s)go\s+(?:get|mod\s+(?:tidy|download))\b|(?:^|[;&|]\s*|\s)find\b[^;&|]*-delete\b|(?:^|[^<>=])(?:>>?)(?![&>])\s*[^\s&|]+/;

function compact(value: unknown, max = 70): string {
	const flat = String(value ?? "").replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function labelForTool(toolName: string, input: any): string | null {
	if (MUTATING_TOOLS.has(toolName)) {
		const target = compact(input?.path || input?.filePath || input?.file || "");
		return target ? `Before ${toolName}: ${target}` : `Before ${toolName}`;
	}
	if (toolName === "bash") {
		const command = String(input?.command || "");
		if (!DANGEROUS_BASH_RE.test(command)) return null;
		return `Before bash: ${compact(command)}`;
	}
	return null;
}

async function postCheckpoint(payload: Record<string, unknown>): Promise<void> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 12_000);
	try {
		const response = await fetch(`${BRIDGE_URL}/checkpoint`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${BRIDGE_TOKEN}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(payload),
			signal: controller.signal,
		});
		if (!response.ok) {
			// Read body to free the connection; never throw into the tool hook.
			try {
				await response.text();
			} catch {}
		} else {
			try {
				await response.json();
			} catch {}
		}
	} finally {
		clearTimeout(timeout);
	}
}

export default function checkpointsExtension(pi: ExtensionAPI): void {
	if (!BRIDGE_AVAILABLE) return;

	pi.on("tool_call", async (event: any, ctx: any) => {
		try {
			const toolName = String(event?.toolName || "");
			const label = labelForTool(toolName, event?.input || {});
			if (!label) return;
			const sessionManager = ctx?.sessionManager;
			const cwd = String(sessionManager?.getCwd?.() || process.cwd());
			const payload: Record<string, unknown> = {
				cwd,
				sessionId: sessionManager?.getSessionId?.() || undefined,
				sessionFile: sessionManager?.getSessionFile?.() || undefined,
				toolName,
				toolCallId: event?.toolCallId || event?.callId || undefined,
				entryId: sessionManager?.getLeafId?.() || undefined,
				label,
			};
			await postCheckpoint(payload);
		} catch {
			// Checkpoints are best-effort: a bridge failure must never block the tool.
		}
		return undefined;
	});
}
