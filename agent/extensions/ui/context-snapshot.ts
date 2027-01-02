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

interface SnapshotSessionManager {
	getBranch?: () => any[];
	getLeafId?: () => string | null;
	getEntryCount?: () => number;
}

interface SnapshotContext {
	sessionManager?: SnapshotSessionManager;
}

interface BranchCacheEntry {
	leafId: string | null;
	count: number;
	latest: Map<unknown, string>;
}

const branchCache = new WeakMap<object, BranchCacheEntry>();
const hashCache = new Map<string, { body: string; hash: string }>();
const MAX_HASH_CACHE_KEYS = 16;

interface SharedSnapshotCache {
	branch: WeakMap<object, BranchCacheEntry>;
	hash: Map<string, { body: string; hash: string }>;
}

// Extensions are loaded with separate jiti caches, so share across copies of
// this module (like runtime-state.ts) while keeping entries weakly keyed by
// the active SessionManager instance.
const CACHE_SYMBOL = Symbol.for("pi.nook.context-snapshot.cache.v1");
const sharedSnapshotCache: SharedSnapshotCache = (() => {
	const g = globalThis as any;
	const existing = g[CACHE_SYMBOL];
	if (existing && existing.branch instanceof WeakMap && existing.hash instanceof Map) return existing as SharedSnapshotCache;
	const created: SharedSnapshotCache = { branch: branchCache, hash: hashCache };
	g[CACHE_SYMBOL] = created;
	return created;
})();

function hashText(text: string): string {
	return createHash("sha1").update(text).digest("hex").slice(0, 16);
}

function readBranch(ctx: SnapshotContext | undefined): any[] | null {
	try {
		const branch = ctx?.sessionManager?.getBranch?.() || [];
		return Array.isArray(branch) ? branch : [];
	} catch {
		return null;
	}
}

function readLeafState(sm: SnapshotSessionManager | undefined): { leafId: string | null; count: number } | null {
	if (!sm || typeof sm.getLeafId !== "function" || typeof sm.getEntryCount !== "function") return null;
	try {
		const rawLeafId = sm.getLeafId();
		const count = sm.getEntryCount();
		if (typeof count !== "number" || !Number.isFinite(count)) return null;
		return { leafId: rawLeafId == null ? null : String(rawLeafId), count };
	} catch {
		return null;
	}
}

/**
 * Latest snapshot hash for every key in the active model context, computed in
 * a single pass. Comparing with the newest snapshot (not any earlier one) means
 * state cycles A -> B -> A re-inject A, so the latest persisted snapshot never
 * contradicts the live context.
 *
 * Pi keeps entries from `firstKeptEntryId` through the latest compaction entry
 * in the model context, so snapshots inside that kept range are still active
 * and must dedupe instead of being re-injected.
 */
function computeLatestMap(branch: any[]): Map<unknown, string> {
	const latest = new Map<unknown, string>();
	let lastBoundary = -1;
	let lastBoundaryType: string | null = null;
	for (let index = 0; index < branch.length; index += 1) {
		const type = branch[index]?.type;
		if (type === "compaction" || type === "branch_summary") {
			lastBoundary = index;
			lastBoundaryType = type;
		}
	}
	const scanRange = (from: number, to: number) => {
		for (let index = from; index < to; index += 1) {
			const entry = branch[index];
			if (entry?.type === "custom_message" && entry?.customType === CONTEXT_SNAPSHOT_TYPE) {
				if (typeof entry?.details?.hash === "string") latest.set(entry.details.key, entry.details.hash);
			} else if (entry?.type === "custom" && entry?.customType === CONTEXT_SNAPSHOT_MARKER_TYPE) {
				if (typeof entry?.data?.hash === "string") latest.set(entry.data.key, entry.data.hash);
			}
		}
	};
	if (lastBoundary < 0) {
		scanRange(0, branch.length);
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
		scanRange(start, lastBoundary);
		scanRange(lastBoundary + 1, branch.length);
	} else {
		scanRange(lastBoundary + 1, branch.length);
	}
	return latest;
}

/**
 * Share one getBranch() pass across all snapshot users in the same turn.
 * Real Pi SessionManagers expose O(1) getLeafId()/getEntryCount(), so the
 * cached branch is reused only while the active leaf and entry count match;
 * marker appends performed by recordContextSnapshot advance the cached state.
 * Session managers without those methods (eval fakes) stay uncached.
 */
function getLatestMap(ctx: SnapshotContext | undefined): Map<unknown, string> | null {
	const sm = ctx?.sessionManager;
	const state = readLeafState(sm);
	if (sm && state) {
		const key = sm as object;
		const cached = sharedSnapshotCache.branch.get(key);
		if (cached && cached.leafId === state.leafId && cached.count === state.count) return cached.latest;
		const branch = readBranch(ctx);
		if (!branch) return null;
		const latest = computeLatestMap(branch);
		sharedSnapshotCache.branch.set(key, { leafId: state.leafId, count: state.count, latest });
		return latest;
	}
	const branch = readBranch(ctx);
	if (!branch) return null;
	return computeLatestMap(branch);
}

/** Whether an active (compaction-projected) snapshot for `key` exists in context. */
export function hasActiveContextSnapshot(ctx: SnapshotContext | undefined, key: string): boolean {
	const latest = getLatestMap(ctx);
	return (latest?.get(key) ?? null) !== null;
}

/** Persist a branch-local marker so the same snapshot is not injected again. */
export function recordContextSnapshot(
	pi: { appendEntry?: (customType: string, data: unknown) => unknown } | undefined,
	message: { details?: { key: string; hash: string } } | null | undefined,
	ctx?: SnapshotContext,
): void {
	if (!message?.details || !pi?.appendEntry) return;
	try {
		pi.appendEntry(CONTEXT_SNAPSHOT_MARKER_TYPE, message.details);
		const sm = ctx?.sessionManager;
		if (sm) {
			const cached = sharedSnapshotCache.branch.get(sm as object);
			const state = readLeafState(sm);
			if (cached && state && (cached.leafId !== state.leafId || cached.count !== state.count)) {
				cached.leafId = state.leafId;
				cached.count = state.count;
				cached.latest.set(message.details.key, message.details.hash);
			}
		}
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
	const cachedHash = sharedSnapshotCache.hash.get(key);
	let hash: string;
	if (cachedHash && cachedHash.body === body) {
		hash = cachedHash.hash;
	} else {
		hash = hashText(body);
		if (sharedSnapshotCache.hash.size >= MAX_HASH_CACHE_KEYS) sharedSnapshotCache.hash.clear();
		sharedSnapshotCache.hash.set(key, { body, hash });
	}
	const latest = getLatestMap(ctx);
	if ((latest?.get(key) ?? null) === hash) {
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
