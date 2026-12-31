import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const STATE_TYPE = "nook-branch-point";
const ACTIONS = ["edit-user", "rollback-user", "retract-user", "rollback-assistant"] as const;
type Action = (typeof ACTIONS)[number];
const USAGE =
	"Usage: /nook-message edit-user|rollback-user|retract-user|rollback-assistant <n> [timestamp] (n counts from the end of that role)";

function messageRole(entry: any): string | null {
	if (!entry || entry.type !== "message") return null;
	const role = entry.message?.role;
	return typeof role === "string" ? role : null;
}

function parseArgs(raw: string): { action: Action; ordinal: number; timestamp: number | null } {
	const parts = String(raw ?? "").trim().split(/\s+/).filter(Boolean);
	const action = parts[0] as Action | undefined;
	const ordinal = Number(parts[1]);
	if (!action || !ACTIONS.includes(action) || !Number.isInteger(ordinal) || ordinal < 1) {
		throw new Error(USAGE);
	}
	let timestamp: number | null = null;
	if (parts[2] !== undefined) {
		timestamp = Number(parts[2]);
		if (!Number.isFinite(timestamp) || timestamp <= 0) {
			throw new Error(USAGE);
		}
	}
	return { action, ordinal, timestamp };
}

function entryTimestamp(entry: any): number | null {
	const raw = entry?.message?.timestamp ?? entry?.timestamp;
	if (typeof raw === "number" && Number.isFinite(raw)) return raw;
	if (typeof raw === "string" && raw) {
		const parsed = Date.parse(raw);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}

function resolveEntry(entries: any[], ordinal: number, timestamp: number | null): any {
	const ordinalEntry = entries[entries.length - ordinal];
	if (timestamp === null) return ordinalEntry;
	const matches = entries
		.map((entry, index) => ({ entry, index, ts: entryTimestamp(entry) }))
		.filter((item) => item.ts === timestamp);
	if (matches.length === 0) return ordinalEntry;
	const exact = matches.find((item) => entries.length - item.index === ordinal);
	return (exact || matches[matches.length - 1]).entry;
}

function friendlyNavigateError(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	if (/stream|compaction|navigat|busy|idle/i.test(message)) {
		return "Stop the current run or wait for compaction to finish before editing messages";
	}
	return message || "Could not navigate the session tree";
}

export default function chatControlExtension(pi: ExtensionAPI) {
	pi.registerCommand("nook-message", {
		description: "Internal: edit or roll back messages via the native Pi session tree",
		handler: async (args: string, ctx: any) => {
			const { action, ordinal, timestamp } = parseArgs(args);
			if (typeof ctx?.navigateTree !== "function") {
				throw new Error("Session tree navigation is not available in this environment");
			}
			if (typeof ctx?.isIdle === "function" && !ctx.isIdle()) {
				throw new Error("Stop the current run or wait for compaction to finish before editing messages");
			}
			const sessionManager = ctx.sessionManager;
			if (!sessionManager || typeof sessionManager.getBranch !== "function") {
				throw new Error("Session branch is not available");
			}

			const branch = sessionManager.getBranch();
			const fromLeaf = typeof sessionManager.getLeafId === "function" ? sessionManager.getLeafId() : null;
			const role = action === "rollback-assistant" ? "assistant" : "user";
			const entries = branch.filter((entry: any) => messageRole(entry) === role);
			if (ordinal > entries.length) {
				throw new Error(`No ${role} message #${ordinal} from the end (found ${entries.length})`);
			}
			const entry = resolveEntry(entries, ordinal, timestamp);
			let target = entry;

			if (action === "rollback-assistant") {
				// Rolling back an assistant response removes the whole turn: find the
				// user message that started it so navigateTree moves the leaf before it.
				const index = branch.findIndex((item: any) => item?.id === entry.id);
				let userEntry: any = null;
				for (let i = index - 1; i >= 0; i--) {
					if (messageRole(branch[i]) === "user") {
						userEntry = branch[i];
						break;
					}
				}
				if (userEntry) {
					target = userEntry;
				} else if (entry.parentId) {
					const parent = branch.find((item: any) => item?.id === entry.parentId);
					if (parent) target = parent;
				}
			}

			let result: { cancelled?: boolean } | undefined;
			try {
				result = await ctx.navigateTree(target.id, { summarize: false });
			} catch (error) {
				throw new Error(friendlyNavigateError(error));
			}
			if (result?.cancelled) {
				throw new Error("Session tree navigation was cancelled");
			}

			// Persist the new leaf even if no message is sent right away; old branches
			// stay append-only in the session JSONL.
			pi.appendEntry(STATE_TYPE, {
				action,
				role,
				ordinal,
				...(timestamp !== null ? { timestamp } : {}),
				from: fromLeaf,
				entryId: entry.id,
				targetId: target.id,
				at: Date.now(),
			});

			if (action === "edit-user") {
				ctx.ui?.notify?.("Message restored to the composer", "info");
			} else if (action === "rollback-assistant") {
				ctx.ui?.notify?.("Turn rolled back — earlier branches stay in the session file", "info");
			} else if (action === "retract-user") {
				ctx.ui?.notify?.("Message retracted — earlier branches stay in the session file", "info");
			} else {
				ctx.ui?.notify?.("Message rolled back — earlier branches stay in the session file", "info");
			}
		},
	});
}
