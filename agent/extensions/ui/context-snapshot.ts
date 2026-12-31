/**
 * Durable, change-only context snapshots for Pi Nook.
 *
 * Large or changing context (environment, project docs, memory index) is sent
 * as user-role custom messages instead of system prompt sections. Each snapshot
 * carries a key + content hash; it is injected only when the active branch does
 * not already contain that exact snapshot (or when it was cut by compaction).
 */

import { createHash } from "node:crypto";
import { vlog } from "./verbose-log.ts";

export const CONTEXT_SNAPSHOT_TYPE = "nook-context";
export const CONTEXT_SNAPSHOT_MARKER_TYPE = "nook-context-marker";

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
		if (entry?.type === "custom_message" && entry?.customType === CONTEXT_SNAPSHOT_TYPE) {
			if (entry?.details?.key === key && entry?.details?.hash === hash) return true;
		} else if (entry?.type === "custom" && entry?.customType === CONTEXT_SNAPSHOT_MARKER_TYPE) {
			if (entry?.data?.key === key && entry?.data?.hash === hash) return true;
		}
	}
	return false;
}

/**
 * Latest snapshot hash for a key since the last compaction/branch summary.
 * Runtime state snapshots use this instead of hasCurrentSnapshot: when state
 * cycles A -> B -> A, the newest snapshot is B and A must be re-injected so
 * the latest persisted snapshot never contradicts the live state.
 */
function latestSnapshotHash(ctx: SnapshotContext | undefined, key: string): string | null {
	let branch: any[] = [];
	try {
		branch = ctx?.sessionManager?.getBranch?.() || [];
	} catch {
		return null;
	}
	let start = 0;
	for (let index = 0; index < branch.length; index += 1) {
		const type = branch[index]?.type;
		if (type === "compaction" || type === "branch_summary") start = index + 1;
	}
	let latest: string | null = null;
	for (let index = start; index < branch.length; index += 1) {
		const entry = branch[index];
		if (entry?.type === "custom_message" && entry?.customType === CONTEXT_SNAPSHOT_TYPE) {
			if (entry?.details?.key === key && typeof entry?.details?.hash === "string") latest = entry.details.hash;
		} else if (entry?.type === "custom" && entry?.customType === CONTEXT_SNAPSHOT_MARKER_TYPE) {
			if (entry?.data?.key === key && typeof entry?.data?.hash === "string") latest = entry.data.hash;
		}
	}
	return latest;
}

/** Persist a branch-local marker so the same snapshot is not injected again. */
export function recordContextSnapshot(
	pi: { appendEntry?: (customType: string, data: unknown) => unknown } | undefined,
	message: { details?: { key: string; hash: string } } | null | undefined,
): void {
	if (!message?.details || !pi?.appendEntry) return;
	try {
		pi.appendEntry(CONTEXT_SNAPSHOT_MARKER_TYPE, message.details);
		vlog("snapshot_marker", { key: message.details.key, hash: message.details.hash });
	} catch (error) {
		// Best effort: if persistence fails the snapshot will be re-injected next turn.
		vlog("snapshot_marker_failed", {
			key: message.details.key,
			hash: message.details.hash,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

export function buildContextSnapshot(
	ctx: SnapshotContext | undefined,
	key: string,
	content: string,
	options?: { latestOnly?: boolean },
): { customType: string; content: string; display: false; details: { key: string; hash: string } } | null {
	const body = content.trim();
	if (!body) return null;
	const hash = hashText(body);
	const shouldSkip = options?.latestOnly ? latestSnapshotHash(ctx, key) === hash : hasCurrentSnapshot(ctx, key, hash);
	if (shouldSkip) {
		vlog("snapshot_dedupe", { key, hash, chars: body.length });
		return null;
	}
	vlog("snapshot_inject", { key, hash, chars: body.length, preview: body.slice(0, 180) });
	return {
		customType: CONTEXT_SNAPSHOT_TYPE,
		content: `<!-- pi-nook:context:${key}:start -->\n${body}\n<!-- pi-nook:context:${key}:end -->`,
		display: false,
		details: { key, hash },
	};
}
