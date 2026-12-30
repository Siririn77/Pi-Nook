/**
 * Durable, change-only context snapshots for Pi Nook.
 *
 * Large or changing context (environment, project docs, memory index) is sent
 * as user-role custom messages instead of system prompt sections. Each snapshot
 * carries a key + content hash; it is injected only when the active branch does
 * not already contain that exact snapshot (or when it was cut by compaction).
 */

import { createHash } from "node:crypto";

export const CONTEXT_SNAPSHOT_TYPE = "nook-context";

interface SnapshotContext {
	sessionManager?: { getBranch?: () => any[] };
}

function hashText(text: string): string {
	return createHash("sha1").update(text).digest("hex").slice(0, 16);
}

function hasCurrentSnapshot(ctx: SnapshotContext | undefined, key: string, hash: string): boolean {
	let branch: any[] = [];
	try {
		branch = ctx?.sessionManager?.getBranch?.() || [];
	} catch {
		return false;
	}
	let start = 0;
	for (let index = 0; index < branch.length; index += 1) {
		const type = branch[index]?.type;
		if (type === "compaction" || type === "branch_summary") start = index + 1;
	}
	for (let index = start; index < branch.length; index += 1) {
		const entry = branch[index];
		if (entry?.type !== "custom_message" || entry?.customType !== CONTEXT_SNAPSHOT_TYPE) continue;
		if (entry?.details?.key === key && entry?.details?.hash === hash) return true;
	}
	return false;
}

export function buildContextSnapshot(
	ctx: SnapshotContext | undefined,
	key: string,
	content: string,
): { customType: string; content: string; display: false; details: { key: string; hash: string } } | null {
	const body = content.trim();
	if (!body) return null;
	const hash = hashText(body);
	if (hasCurrentSnapshot(ctx, key, hash)) return null;
	return {
		customType: CONTEXT_SNAPSHOT_TYPE,
		content: `<!-- pi-nook:context:${key}:start -->\n${body}\n<!-- pi-nook:context:${key}:end -->`,
		display: false,
		details: { key, hash },
	};
}
