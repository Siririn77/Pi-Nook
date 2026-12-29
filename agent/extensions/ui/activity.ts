/**
 * Live agent activity state machine.
 * Fed by pi lifecycle events from cockpit.ts; no timers or UI here.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { firstLine, inlineText, textOfResult } from "./kit.ts";

export type ActivityPhase =
	| "idle"
	| "thinking"
	| "writing"
	| "tool"
	| "waiting"
	| "compacting"
	| "stopped"
	| "error";

export interface ActiveTool {
	id: string;
	name: string;
	argsSummary: string;
	startedAt: number;
}

export interface ActivityCore {
	phase: ActivityPhase;
	icon: string;
	label: string;
	detail: string;
	elapsedMs: number | null;
	busy: boolean;
	waiting: boolean;
	waitingTitle: string;
	turn: number;
	activeTools: ActiveTool[];
	lastError: string | null;
	recent: Array<{ name: string; ok: boolean; durationMs?: number; at: number }>;
}

function argSummary(name: string, args: any): string {
	if (!args || typeof args !== "object") return "";
	const compact = (v: unknown, max = 48) => inlineText(v, max);
	switch (name) {
		case "bash":
			return compact(args.command, 52);
		case "read":
		case "write":
		case "edit":
			return compact(args.path, 52);
		case "grep":
		case "find":
			return compact(args.pattern, 40) + (args.path ? ` · ${compact(args.path, 28)}` : "");
		case "ls":
			return compact(args.path ?? ".", 40);
		case "plan":
			return compact(args.title ?? "plan", 40);
		case "todo": {
			const action = compact(args.action ?? "todo", 20);
			if (Array.isArray(args.items)) return `${action} · ${args.items.length} tasks`;
			if (typeof args.id === "number") return `${action} #${args.id}`;
			return action;
		}
		case "memory": {
			const action = compact(args.action ?? "memory", 16);
			return args.file ? `${action} ${compact(args.file, 34)}` : action;
		}
		case "web_search":
		case "ollama_web_search":
			return compact(args.query ?? args.queries?.[0] ?? "", 48);
		default:
			for (const key of ["query", "path", "command", "url", "pattern", "file"]) {
				if (typeof args[key] === "string") return compact(args[key], 48);
			}
			return "";
	}
}

const PHASE_META: Record<ActivityPhase, { icon: string; label: string }> = {
	idle: { icon: "○", label: "READY" },
	thinking: { icon: "◐", label: "THINKING" },
	writing: { icon: "●", label: "WRITING" },
	tool: { icon: "▸", label: "RUNNING" },
	waiting: { icon: "◇", label: "WAITING" },
	compacting: { icon: "▸", label: "COMPACTING" },
	stopped: { icon: "■", label: "STOPPED" },
	error: { icon: "✗", label: "ERROR" },
};

export class ActivityStore {
	private phase: ActivityPhase = "idle";
	private busy = false;
	private waiting = false;
	private waitingTitle = "";
	private startedAt: number | null = null;
	private turn = 0;
	private activeTools = new Map<string, ActiveTool>();
	private lastError: string | null = null;
	private runHadError = false;
	private recent: Array<{ name: string; ok: boolean; durationMs?: number; at: number }> = [];
	private updatedAt = Date.now();

	private setPhase(next: ActivityPhase): boolean {
		if (this.phase === next) return false;
		this.phase = next;
		this.updatedAt = Date.now();
		return true;
	}

	reset(): void {
		this.phase = "idle";
		this.busy = false;
		this.waiting = false;
		this.waitingTitle = "";
		this.startedAt = null;
		this.turn = 0;
		this.activeTools.clear();
		this.lastError = null;
		this.runHadError = false;
		this.recent = [];
		this.updatedAt = Date.now();
	}

	onAgentStart(): boolean {
		this.busy = true;
		this.waiting = false;
		this.waitingTitle = "";
		this.startedAt = Date.now();
		this.runHadError = false;
		this.lastError = null;
		this.turn = 0;
		this.activeTools.clear();
		const changed = this.setPhase("thinking");
		this.updatedAt = Date.now();
		return changed || true;
	}

	onTurnStart(event: any): boolean {
		const index = typeof event?.turnIndex === "number" ? event.turnIndex + 1 : this.turn + 1;
		this.turn = index;
		this.updatedAt = Date.now();
		return true;
	}

	onMessageUpdate(event: any): boolean {
		if (!this.busy) return false;
		const t = String(event?.assistantMessageEvent?.type ?? "");
		if (t.startsWith("thinking_")) return this.setPhase("thinking");
		if (t.startsWith("text_")) return this.setPhase("writing");
		return false;
	}

	onMessageEnd(event: any): boolean {
		const msg = event?.message;
		if (!msg || msg.role !== "assistant") return false;
		if (msg.stopReason === "error") {
			this.runHadError = true;
			this.lastError = firstLine(msg.errorMessage ?? msg.error ?? "Request failed", 90) || "Request failed";
			this.setPhase("error");
			return true;
		}
		if (msg.stopReason === "aborted") {
			this.setPhase("stopped");
			return true;
		}
		return false;
	}

	onToolStart(event: any): boolean {
		this.busy = true;
		if (this.startedAt == null) this.startedAt = Date.now();
		const id = String(event?.toolCallId ?? "");
		const name = String(event?.toolName ?? "tool");
		this.activeTools.set(id, {
			id,
			name,
			argsSummary: argSummary(name, event?.args),
			startedAt: Date.now(),
		});
		this.updatedAt = Date.now();
		return this.setPhase("tool") || true;
	}

	onToolUpdate(event: any): boolean {
		// Partial output does not change phase; keep elapsed fresh.
		this.updatedAt = Date.now();
		return false;
	}

	onToolEnd(event: any): boolean {
		const id = String(event?.toolCallId ?? "");
		const before = this.activeTools.get(id);
		const name = String(event?.toolName ?? before?.name ?? "tool");
		this.activeTools.delete(id);
		const isError = Boolean(event?.isError);
		this.recent.push({
			name,
			ok: !isError,
			durationMs: typeof event?.durationMs === "number" ? event.durationMs : undefined,
			at: Date.now(),
		});
		if (this.recent.length > 6) this.recent = this.recent.slice(-6);
		if (isError) {
			this.runHadError = true;
			const text = firstLine(textOfResult(event?.result), 90);
			this.lastError = `${name}${text ? `: ${text}` : " failed"}`;
		}
		this.updatedAt = Date.now();
		if (this.activeTools.size > 0) return this.setPhase("tool");
		return this.setPhase(this.busy ? "thinking" : this.runHadError ? "error" : "idle");
	}

	onAgentSettled(event: any): boolean {
		this.busy = false;
		this.waiting = false;
		this.waitingTitle = "";
		this.activeTools.clear();
		const aborted = Boolean(event?.aborted);
		this.updatedAt = Date.now();
		if (aborted) return this.setPhase("stopped");
		return this.setPhase(this.runHadError ? "error" : "idle");
	}

	onUiPromptStart(event: any): boolean {
		// Our own idle overlays/dialogs are not agent activity.
		if (!this.busy) return false;
		this.waiting = true;
		const title = typeof event?.title === "string" ? event.title : "";
		this.waitingTitle = title || String(event?.kind ?? "prompt");
		this.setPhase("waiting");
		this.updatedAt = Date.now();
		return true;
	}

	onUiPromptEnd(): boolean {
		if (!this.waiting) return false;
		this.waiting = false;
		this.waitingTitle = "";
		const next: ActivityPhase = this.busy
			? this.activeTools.size > 0
				? "tool"
				: "thinking"
			: "idle";
		this.setPhase(next);
		this.updatedAt = Date.now();
		return true;
	}

	markCompacting(): void {
		this.busy = true;
		this.startedAt = this.startedAt ?? Date.now();
		this.setPhase("compacting");
		this.updatedAt = Date.now();
	}

	finishCompacting(ok: boolean, error?: string): void {
		this.busy = false;
		if (!ok) {
			this.lastError = error || "Compaction failed";
			this.runHadError = true;
			this.setPhase("error");
		} else {
			this.setPhase("idle");
		}
		this.updatedAt = Date.now();
	}

	get isBusy(): boolean {
		return this.busy;
	}

	get isWaiting(): boolean {
		return this.waiting;
	}

	snapshot(): ActivityCore {
		const meta = PHASE_META[this.phase];
		const active = Array.from(this.activeTools.values());
		let detail = "";
		if (this.waiting && this.waitingTitle) {
			detail = this.waitingTitle;
		} else if (active.length === 1) {
			const t = active[0]!;
			detail = t.argsSummary ? `${t.name} · ${t.argsSummary}` : t.name;
		} else if (active.length > 1) {
			detail = `${active.length} tools · ${active.map((t) => t.name).join(", ")}`;
		} else if (this.phase === "error" && this.lastError) {
			detail = this.lastError;
		} else if (this.phase === "stopped") {
			detail = "Interrupted by user";
		} else if (this.phase === "compacting") {
			detail = "Compacting context…";
		}
		const elapsedMs = this.busy && this.startedAt != null ? Date.now() - this.startedAt : null;
		return {
			phase: this.phase,
			icon: meta.icon,
			label: meta.label,
			detail,
			elapsedMs,
			busy: this.busy,
			waiting: this.waiting,
			waitingTitle: this.waitingTitle,
			turn: this.turn,
			activeTools: active,
			lastError: this.lastError,
			recent: this.recent.slice(),
		};
	}

	/** Human-readable tool summary from the latest tool event args (for widgets). */
	static argSummary = argSummary;
}
