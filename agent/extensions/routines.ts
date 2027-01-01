/**
 * routines — local Pi Nook Routines & Automations tool.
 *
 * Works only inside Pi Nook desktop: the main process exposes a loopback
 * bridge (PI_NOOK_ROUTINES_URL + PI_NOOK_ROUTINES_TOKEN) bound to the active
 * profile (PI_NOOK_PROFILE_ID). Routines are local-first scheduled actions
 * restricted to prompt_session / inbox_note / notify — never shell, exec or
 * network commands. Routines are created disabled; enabling requires explicit
 * user confirmation and `confirm: true`. History never stores prompts or
 * session paths. Standalone Pi TUI has no bridge and the tool fails clearly.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const ACTIONS = ["list", "create", "update", "delete", "enable", "disable", "run", "history"] as const;

function bridgeConfig(): { url: string; token: string; profileId: string } | null {
	const url = (process.env.PI_NOOK_ROUTINES_URL || "").trim().replace(/\/+$/, "");
	const token = (process.env.PI_NOOK_ROUTINES_TOKEN || "").trim();
	const profileId = (process.env.PI_NOOK_PROFILE_ID || "").trim();
	if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !token) return null;
	return { url, token, profileId };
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
			"Routine management is only available inside Pi Nook desktop (routines bridge unavailable in Pi TUI or headless runs).",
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
			const code = payload?.code ? ` [${payload.code}]` : "";
			const warning = payload?.warning ? ` ${payload.warning}` : "";
			const message = payload?.error || `Routines bridge HTTP ${response.status}`;
			throw new Error(`${message}${code}${warning}`);
		}
		return payload || {};
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw new Error(`Routines bridge request timed out after ${timeoutMs}ms`);
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

function textResult(text: string, details?: any) {
	return { content: [{ type: "text" as const, text }], ...(details ? { details } : {}) };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function describeTrigger(trigger: any): string {
	const type = trigger?.type;
	if (type === "interval") return `every ${Number(trigger?.intervalMinutes) || 0} min`;
	if (type === "daily") return `daily at ${trigger?.time || "??:??"}`;
	if (type === "weekly") {
		const days = Array.isArray(trigger?.days)
			? trigger.days.map((day: any) => WEEKDAYS[Number(day)] || String(day)).join(", ")
			: "";
		return `weekly on ${days || "?"} at ${trigger?.time || "??:??"}`;
	}
	return String(type || "unknown");
}

function describeAction(action: any): string {
	if (action?.type === "prompt_session") return "prompt session";
	if (action?.type === "inbox_note") return "inbox note";
	if (action?.type === "notify") return "notification";
	return String(action?.type || "unknown");
}

function routineLine(routine: any): string {
	const state = routine?.enabled ? "enabled" : "disabled";
	const next = routine?.nextRunAt ? ` · next ${routine.nextRunAt}` : "";
	const last = routine?.lastRunAt
		? ` · last ${routine.lastRunAt} ${routine.lastRunStatus || "ok"}${routine.lastError ? ` (${routine.lastError})` : ""}`
		: "";
	return `- ${routine?.id} · ${routine?.name || routine?.id} [${state}] · ${describeTrigger(routine?.trigger)} · ${describeAction(
		routine?.action,
	)}${next}${last}`;
}

function formatList(data: any): string {
	const routines = Array.isArray(data?.routines) ? data.routines : [];
	const enabled = routines.filter((routine: any) => routine?.enabled === true).length;
	const maxRoutines = Number(data?.maxRoutines) || 50;
	const running = data?.schedulerRunning ? "running" : "stopped";
	const lines = [
		`Routines (${routines.length} total · ${enabled} enabled · max ${maxRoutines} · scheduler ${running})`,
		...routines.map((routine: any) => routineLine(routine)),
	];
	if (routines.length === 0) lines.push("No routines yet. Create one with action=create; new routines are disabled by default.");
	lines.push(
		"Routines run only while Pi Nook is open; actions are prompt_session / inbox_note / notify only (no shell or network commands).",
	);
	return lines.join("\n");
}

function formatHistory(data: any): string {
	const entries = Array.isArray(data?.entries) ? data.entries : [];
	const total = Number(data?.total) || entries.length;
	const maxEntries = Number(data?.maxEntries) || 500;
	const lines = [`Routine history (${entries.length} shown · ${total} matched · max ${maxEntries})`];
	for (const entry of entries) {
		const meta = entry?.meta || {};
		const extra = [
			entry?.errorCode ? `error=${entry.errorCode}` : "",
			meta?.actionType ? `action=${meta.actionType}` : "",
			typeof meta?.chars === "number" ? `chars=${meta.chars}` : "",
			meta?.workspace ? `workspace=${meta.workspace}` : "",
		]
			.filter(Boolean)
			.join(" · ");
		lines.push(
			`- ${entry?.startedAt || "?"} · ${entry?.routineName || entry?.routineId} (${entry?.routineId}) · ${entry?.status || "?"}${
				extra ? ` · ${extra}` : ""
			}`,
		);
	}
	if (entries.length === 0) lines.push("No history entries match.");
	lines.push("History never stores prompts, message bodies or session paths.");
	return lines.join("\n");
}

function routineBody(params: any): Record<string, unknown> {
	const body: Record<string, unknown> = {};
	for (const key of ["name", "description", "trigger", "workspace"]) {
		if (params?.[key] !== undefined) body[key] = params[key];
	}
	if (params?.routineAction !== undefined) body.action = params.routineAction;
	return body;
}

function routinesExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "routines",
		label: "Routines & automations",
		description:
			"Manage local Pi Nook routines (stored globally under the Pi Nook config directory). Actions: list, create, update, delete, enable, disable, run, history. Routines are scheduled local actions — prompt_session (send a prompt to an existing Pi session), inbox_note (add an Inbox note) or notify (desktop notification) — never shell, exec or network commands. New routines are created disabled; create/update/manual run never enable them. Enabling a routine REQUIRES explicit user agreement and confirm: true; routines only run while Pi Nook is open, missed runs are skipped without burst catch-up and Pi permissions/sandbox rules always apply. History never stores prompts, message bodies or session paths. Only available inside Pi Nook desktop (Build mode).",
		promptSnippet: "List/create/update/delete/enable/disable/run local Pi Nook routines and read redacted run history",
		promptGuidelines: [
			"Use action=list first to inspect routines, schedules and last-run status; action=history reads bounded newest-first history with filters (routineId, status, limit).",
			"Routine actions are restricted to prompt_session, inbox_note and notify. Shell/exec/network actions are rejected; never claim a routine can run commands.",
			"Create with action=create (name, trigger: {type: interval|daily|weekly, ...}, routineAction: {type: prompt_session|inbox_note|notify, ...}, optional workspace). New routines are always disabled; creating or updating never enables them.",
			"Before enabling a routine with action=enable, explain its schedule and action to the user and wait for explicit agreement; then pass confirm: true. Disabling needs no confirmation.",
			"action=run performs an audited manual run (allowed for disabled routines and never enables them). Routines run only while Pi Nook desktop is open; missed executions are not replayed in a burst and Pi permissions always apply.",
			"History is redacted: it records routine name, status, errorCode and action metadata only — never prompt text, message bodies or session paths. Do not try to read or write routine files directly; the bridge validates everything.",
		],
		parameters: Type.Object({
			action: Type.String({
				enum: [...ACTIONS],
				description: "Routine action",
			}),
			id: Type.Optional(Type.String({ description: "Routine id (update/delete/enable/disable/run)" })),
			name: Type.Optional(Type.String({ description: "Routine name (1–80 chars, create/update)" })),
			description: Type.Optional(Type.String({ description: "Optional routine description (max 240 chars)" })),
			trigger: Type.Optional(
				Type.Any({
					description:
						"Trigger: { type: 'interval', intervalMinutes: 5..10080 } | { type: 'daily', time: 'HH:MM' } | { type: 'weekly', days: [0..6], time: 'HH:MM' }",
				}),
			),
			routineAction: Type.Optional(
				Type.Any({
					description:
						"Action: { type: 'prompt_session', sessionPath?, prompt } | { type: 'inbox_note', text, kind? } | { type: 'notify', title, body }",
				}),
			),
			workspace: Type.Optional(Type.String({ description: "Optional existing absolute workspace directory" })),
			confirm: Type.Optional(
				Type.Boolean({ description: "Explicit user confirmation required to enable a routine" }),
			),
			routineId: Type.Optional(Type.String({ description: "history: filter by routine id" })),
			status: Type.Optional(
				Type.String({ description: "history: filter by status (ok, error, skipped, all)" }),
			),
			limit: Type.Optional(Type.Number({ description: "history: max entries (1–500)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const action = String(params?.action || "").trim();
			if (!(ACTIONS as readonly string[]).includes(action)) {
				throw new Error(`Unknown routines action. Use: ${ACTIONS.join(", ")}`);
			}
			if (action === "list") {
				const data = await bridgeRequest("/list");
				return textResult(formatList(data), data);
			}
			if (action === "create") {
				if (!String(params?.name || "").trim()) throw new Error("create requires name");
				if (params?.trigger === undefined) throw new Error("create requires trigger");
				if (params?.routineAction === undefined) throw new Error("create requires routineAction");
				const body = routineBody(params);
				const data = await bridgeRequest("/create", { body });
				const routine = data?.routine || {};
				return textResult(
					`Routine created: ${routine.id} · ${routine.name || routine.id} (disabled by default; use action=enable with confirm: true after the user explicitly agrees)\nSchedule: ${describeTrigger(
						routine.trigger,
					)} · Action: ${describeAction(routine.action)}`,
					data,
				);
			}
			if (action === "update") {
				const id = String(params?.id || "").trim();
				if (!id) throw new Error("update requires id");
				const body = routineBody(params);
				if (Object.keys(body).length === 0) {
					throw new Error("update requires at least one of name, description, trigger, routineAction or workspace");
				}
				const data = await bridgeRequest("/update", { body: { id, ...body } });
				const routine = data?.routine || {};
				return textResult(
					`Routine updated: ${routine.id} · ${routine.name || routine.id} [${routine.enabled ? "enabled" : "disabled"}]\nSchedule: ${describeTrigger(
						routine.trigger,
					)} · Action: ${describeAction(routine.action)}`,
					data,
				);
			}
			if (action === "delete") {
				const id = String(params?.id || "").trim();
				if (!id) throw new Error("delete requires id");
				const data = await bridgeRequest("/delete", { body: { id } });
				return textResult(data?.deleted ? `Deleted routine: ${id}` : `Routine not found: ${id}`, data);
			}
			if (action === "enable" || action === "disable") {
				const id = String(params?.id || "").trim();
				if (!id) throw new Error(`${action} requires id`);
				if (action === "enable") {
					if (params?.confirm !== true) {
						throw new Error(
							`Enabling routine "${id}" allows Pi Nook to run its configured local action automatically while the app is open (prompt to an existing Pi session, inbox note or desktop notification; Pi permissions always apply). This requires explicit user agreement: explain the schedule and action, then re-run with confirm: true.`,
						);
					}
					const data = await bridgeRequest("/enable", { body: { id, confirm: true } });
					const routine = data?.routine || {};
					return textResult(
						`Routine enabled: ${id} · ${routine.name || id} (next run: ${
							routine.nextRunAt || "scheduled"
						})\nLocal routines run only while Pi Nook is open; Pi permissions and sandbox rules always apply.`,
						data,
					);
				}
				const data = await bridgeRequest("/disable", { body: { id } });
				const routine = data?.routine || {};
				return textResult(`Routine disabled: ${id} · ${routine.name || id} (next run cleared)`, data);
			}
			if (action === "run") {
				const id = String(params?.id || "").trim();
				if (!id) throw new Error("run requires id");
				const data = await bridgeRequest("/run", { body: { id } });
				const result = data?.result || {};
				const errorBits = [
					result?.errorCode ? `errorCode=${result.errorCode}` : "",
					result?.error ? `error=${result.error}` : "",
				]
					.filter(Boolean)
					.join(" · ");
				return textResult(
					`Routine run: ${result?.routineId || id} · ${result?.routineName || id} → ${result?.status || "unknown"}${
						errorBits ? ` (${errorBits})` : ""
					}\nManual runs are audited and never enable a disabled routine.`,
					data,
				);
			}
			const body: Record<string, unknown> = {};
			if (params?.routineId !== undefined) body.routineId = params.routineId;
			if (params?.status !== undefined) body.status = params.status;
			if (params?.limit !== undefined) body.limit = params.limit;
			const data = await bridgeRequest("/history", { body });
			return textResult(formatHistory(data), data);
		},
	});
}

export default routinesExtension;
