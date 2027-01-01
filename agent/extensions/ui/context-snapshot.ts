/**
 * Durable, change-only context snapshots for Pi Nook.
 *
 * Large or changing context (environment, project docs, memory index) is sent
 * as user-role custom messages instead of system prompt sections. Each snapshot
 * carries a key + content hash; it is injected only when the newest snapshot on
 * the active branch does not already match (or when it was cut by compaction).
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

/**
 * Latest snapshot hash for a key in the active model context.
 * Comparing with the newest snapshot (not any earlier one) means state cycles
 * A -> B -> A re-inject A, so the latest persisted snapshot never contradicts
 * the live context.
 *
 * Pi keeps entries from `firstKeptEntryId` through the latest compaction entry
 * in the model context, so snapshots inside that kept range are still active
 * and must dedupe instead of being re-injected.
 */
function latestSnapshotHash(ctx: SnapshotContext | undefined, key: string): string | null {
	let branch: any[] = [];
	try {
		branch = ctx?.sessionManager?.getBranch?.() || [];
	} catch {
		return null;
	}
	let lastBoundary = -1;
	let lastBoundaryType: string | null = null;
	for (let index = 0; index < branch.length; index += 1) {
		const type = branch[index]?.type;
		if (type === "compaction" || type === "branch_summary") {
			lastBoundary = index;
			lastBoundaryType = type;
		}
	}
	const indices: number[] = [];
	if (lastBoundary < 0) {
		for (let index = 0; index < branch.length; index += 1) indices.push(index);
	} else if (lastBoundaryType === "compaction") {
		const compaction = branch[lastBoundary];
		const firstKept = typeof compaction?.firstKeptEntryId === "string" ? compaction.firstKeptEntryId : null;
		let start = lastBoundary;
		if (firstKept) {
			for (let index = 0; index < lastBoundary; index += 1) {
				if (branch[index]?.id === firstKept) {
					start = index;
					break;
				}
			}
		}
		for (let index = start; index < lastBoundary; index += 1) indices.push(index);
		for (let index = lastBoundary + 1; index < branch.length; index += 1) indices.push(index);
	} else {
		for (let index = lastBoundary + 1; index < branch.length; index += 1) indices.push(index);
	}
	let latest: string | null = null;
	for (const index of indices) {
		const entry = branch[index];
		if (entry?.type === "custom_message" && entry?.customType === CONTEXT_SNAPSHOT_TYPE) {
			if (entry?.details?.key === key && typeof entry?.details?.hash === "string") latest = entry.details.hash;
		} else if (entry?.type === "custom" && entry?.customType === CONTEXT_SNAPSHOT_MARKER_TYPE) {
			if (entry?.data?.key === key && typeof entry?.data?.hash === "string") latest = entry.data.hash;
		}
	}
	return latest;
}

/** Whether an active (compaction-projected) snapshot for `key` exists in context. */
export function hasActiveContextSnapshot(ctx: SnapshotContext | undefined, key: string): boolean {
	return latestSnapshotHash(ctx, key) !== null;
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
): { customType: string; content: string; display: false; details: { key: string; hash: string } } | null {
	const body = content.trim();
	if (!body) return null;
	const hash = hashText(body);
	if (latestSnapshotHash(ctx, key) === hash) {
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
