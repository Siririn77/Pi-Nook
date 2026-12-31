/**
 * plugins — local Pi Nook plugin management tool.
 *
 * Works only inside Pi Nook desktop: the main process exposes a loopback
 * bridge (PI_NOOK_PLUGINS_URL + PI_NOOK_PLUGINS_TOKEN) bound to the active
 * profile (PI_NOOK_PROFILE_ID). Plugins are strict data plus optional
 * user-supplied skill/entry text. Skills and prompt commands are data-only;
 * an extension entry runs local code inside the Pi runtime (not OS-sandboxed)
 * and enabling it requires explicit `confirmExtension: true` confirmation.
 * Standalone Pi TUI has no bridge and the tool fails with a clear message.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const ACTIONS = [
	"list",
	"get",
	"templates",
	"create",
	"update",
	"delete",
	"enable",
	"disable",
	"import",
	"export",
] as const;

function bridgeConfig(): { url: string; token: string; profileId: string } | null {
	const url = (process.env.PI_NOOK_PLUGINS_URL || "").trim().replace(/\/+$/, "");
	const token = (process.env.PI_NOOK_PLUGINS_TOKEN || "").trim();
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
		throw new Error("Plugin management is only available inside Pi Nook desktop (plugins bridge unavailable in Pi TUI or headless runs).");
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
			const message = payload?.error || `Plugins bridge HTTP ${response.status}`;
			throw new Error(String(message));
		}
		return payload || {};
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw new Error(`Plugins bridge request timed out after ${timeoutMs}ms`);
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

function textResult(text: string, details?: any) {
	return { content: [{ type: "text" as const, text }], ...(details ? { details } : {}) };
}

function formatPluginLine(plugin: any): string {
	const state = plugin?.enabled ? "enabled" : "disabled";
	const kind = plugin?.runsCode ? "runs local code" : "data-only";
	const description = plugin?.description ? ` — ${plugin.description}` : "";
	const version = plugin?.version ? ` v${plugin.version}` : "";
	return `- ${plugin?.id} · ${plugin?.name || plugin?.id}${version} [${state}] (${kind})${description}`;
}

function formatList(data: any): string {
	const plugins = Array.isArray(data?.plugins) ? data.plugins : [];
	const enabled = Array.isArray(data?.enabled) ? data.enabled : [];
	const maxPlugins = Number(data?.maxPlugins) || 32;
	const lines = [
		`Plugins (${plugins.length} total · ${enabled.length} enabled · max ${maxPlugins})`,
		...plugins.map((plugin: any) => formatPluginLine(plugin)),
	];
	if (plugins.some((plugin: any) => plugin?.runsCode)) {
		lines.push("Note: plugins with an extension entry run local code inside the Pi runtime (not OS-sandboxed); enabling them requires confirmExtension: true.");
	}
	return lines.join("\n");
}

function formatGet(data: any): string {
	const plugin = data?.plugin || {};
	const files = data?.files && typeof data.files === "object" ? Object.keys(data.files) : [];
	const lines = [
		`Plugin: ${plugin.id} · ${plugin.name || plugin.id}${plugin.version ? ` v${plugin.version}` : ""}`,
		`State: ${plugin.enabled ? "enabled" : "disabled"} · ${plugin.runsCode ? "runs local code" : "data-only"}`,
	];
	if (plugin.description) lines.push(`Description: ${plugin.description}`);
	if (plugin.author) lines.push(`Author: ${plugin.author}`);
	if (Array.isArray(plugin.tags) && plugin.tags.length) lines.push(`Tags: ${plugin.tags.join(", ")}`);
	if (Array.isArray(plugin.skills) && plugin.skills.length) lines.push(`Skills: ${plugin.skills.join(", ")}`);
	if (Array.isArray(plugin.commands) && plugin.commands.length) {
		lines.push(`Commands: ${plugin.commands.map((command: any) => `${command.name}${command.description ? ` (${command.description})` : ""}`).join("; ")}`);
	}
	if (plugin.entry) lines.push(`Entry: ${plugin.entry}`);
	if (files.length) lines.push(`Files: ${files.join(", ")}`);
	if (plugin.warning) lines.push(`Warning: ${plugin.warning}`);
	return lines.join("\n");
}

function formatTemplates(data: any): string {
	const templates = Array.isArray(data?.templates) ? data.templates : [];
	const lines = [
		`Plugin templates (${templates.length})`,
		...templates.map((template: any) => {
			const code = template?.runsCode ? " — runs local code (requires confirmation)" : " — data-only";
			const description = template?.description ? `: ${template.description}` : "";
			return `- ${template?.id} · ${template?.name}${description}${code}`;
		}),
	];
	const codeTemplate = templates.find((template: any) => template?.runsCode && template?.warning);
	if (codeTemplate) lines.push(`Warning (${codeTemplate.id}): ${codeTemplate.warning}`);
	return lines.join("\n");
}

function manifestBody(params: any): Record<string, unknown> {
	const body: Record<string, unknown> = {};
	for (const key of ["id", "name", "version", "description", "author", "tags", "skills", "commands", "entry", "files"]) {
		if (params?.[key] !== undefined) body[key] = params[key];
	}
	if (params?.confirmExtension === true) body.confirmExtension = true;
	return body;
}

function pluginsExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "plugins",
		label: "Plugin management",
		description:
			"Manage local Pi Nook plugins (stored globally under the Pi Nook config directory). Actions: list, get, templates, create, update, delete, enable, disable, import, export. Plugins are disabled by default and creating/importing never auto-enables them. Skills and prompt commands are strict data-only; an optional extension entry runs local code inside the Pi runtime (not OS-sandboxed). Enabling a plugin with an entry REQUIRES confirmExtension: true after presenting the warning to the user. Changes require restarting active chats (restartRequired). Only available inside Pi Nook desktop (Build mode).",
		promptSnippet: "List/create/update/delete/enable/disable/import/export local Pi Nook plugins (code plugins need explicit confirmation)",
		promptGuidelines: [
			"Use action=list or action=templates first to inspect plugins and available templates (empty, skill-pack, slash-commands, extension-tool).",
			"Skills and prompt commands are data-only. Only plugins with an `entry` field execute local code inside the Pi runtime; that code is NOT OS-sandboxed. Before enabling such a plugin (or updating an enabled data-only plugin to add an entry), explain the warning to the user and only pass confirmExtension: true when the user explicitly agrees.",
			"Creating, updating and importing plugins never enables them. Use action=enable or action=disable; mutations report restartRequired: true because already-running chat processes keep their original plugin flags.",
			"Import accepts an exported bundle JSON string, a { plugins: [...] } bundle, an array of plugins, or a single plugin object; overwrite defaults to false and skipped entries include reasons. Export returns a JSON bundle.",
			"Never try to write plugin files directly outside the plugins tool/bridge; manifests, paths and file sizes are strictly validated. Plugin management is unavailable in standalone Pi TUI and blocked in Ask/Plan modes.",
		],
		parameters: Type.Object({
			action: Type.String({
				enum: [...ACTIONS],
				description: "Plugin action",
			}),
			id: Type.Optional(Type.String({ description: "Plugin id (get/update/delete/enable/disable)" })),
			name: Type.Optional(Type.String({ description: "Plugin name (create/update)" })),
			version: Type.Optional(Type.String({ description: "Plugin version (default 1.0.0)" })),
			description: Type.Optional(Type.String({ description: "Plugin description" })),
			author: Type.Optional(Type.String({ description: "Optional author" })),
			tags: Type.Optional(Type.Array(Type.String(), { description: "Optional tags (max 12 × 24 chars)" })),
			skills: Type.Optional(Type.Array(Type.String(), { description: "Relative .md skill paths (max 24)" })),
			commands: Type.Optional(
				Type.Array(
					Type.Object({
						name: Type.String({ description: "Command name: lowercase letters, digits, hyphens" }),
						description: Type.Optional(Type.String({ description: "Command description" })),
						prompt: Type.String({ description: "Prompt template text (max 4000 chars)" }),
					}),
				),
				{ description: "Prompt commands (max 32, unique names)" },
			),
			entry: Type.Optional(Type.String({ description: "Optional relative extension entry path (.ts/.mjs/.js)" })),
			files: Type.Optional(
				Type.Any({
					description: "Map of relative skill/entry paths to UTF-8 text content (only files referenced by the manifest)",
				}),
			),
			confirmExtension: Type.Optional(
				Type.Boolean({ description: "Explicit confirmation required to enable a plugin whose entry runs local code" }),
			),
			json: Type.Optional(Type.String({ description: "import: exported bundle JSON string" })),
			data: Type.Optional(Type.Any({ description: "import: bundle/array/single plugin object" })),
			overwrite: Type.Optional(Type.Boolean({ description: "import: overwrite existing plugins with the same id" })),
			ids: Type.Optional(Type.Array(Type.String(), { description: "export: plugin ids to export (default all)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const action = String(params?.action || "").trim();
			if (!(ACTIONS as readonly string[]).includes(action)) {
				throw new Error(`Unknown plugins action. Use: ${ACTIONS.join(", ")}`);
			}
			if (action === "list") {
				const data = await bridgeRequest("/list");
				return textResult(formatList(data), data);
			}
			if (action === "templates") {
				const data = await bridgeRequest("/templates");
				return textResult(formatTemplates(data), data);
			}
			if (action === "get") {
				const id = String(params?.id || "").trim();
				if (!id) throw new Error("get requires id");
				const data = await bridgeRequest(`/get?id=${encodeURIComponent(id)}`);
				return textResult(formatGet(data), data);
			}
			if (action === "create") {
				if (!String(params?.name || "").trim()) throw new Error("create requires name");
				const body = manifestBody(params);
				const data = await bridgeRequest("/create", { body });
				const warning = data?.warning ? `\nWarning: ${data.warning}` : "";
				return textResult(
					`Plugin created: ${data?.plugin?.id} · ${data?.plugin?.name || data?.plugin?.id} (disabled by default; use action=enable to enable)\nRestart active chats to load plugin changes.${warning}`,
					data,
				);
			}
			if (action === "update") {
				const id = String(params?.id || "").trim();
				if (!id) throw new Error("update requires id");
				const body = manifestBody(params);
				const data = await bridgeRequest("/update", { body });
				const warning = data?.warning ? `\nWarning: ${data.warning}` : "";
				return textResult(
					`Plugin updated: ${data?.plugin?.id} · ${data?.plugin?.name || data?.plugin?.id}\nRestart active chats to load plugin changes.${warning}`,
					data,
				);
			}
			if (action === "delete") {
				const id = String(params?.id || "").trim();
				if (!id) throw new Error("delete requires id");
				const data = await bridgeRequest("/delete", { body: { id } });
				return textResult(
					data?.deleted
						? `Deleted plugin: ${id}\nRestart active chats to stop loading its resources.`
						: `Plugin not found: ${id}`,
					data,
				);
			}
			if (action === "enable" || action === "disable") {
				const id = String(params?.id || "").trim();
				if (!id) throw new Error(`${action} requires id`);
				if (action === "enable") {
					const info = await bridgeRequest(`/get?id=${encodeURIComponent(id)}`);
					const plugin = info?.plugin || {};
					if (plugin.runsCode && params?.confirmExtension !== true) {
						const warning = plugin.warning ? `\n${plugin.warning}` : "";
						throw new Error(
							`Enabling plugin "${id}" runs local extension code inside the Pi runtime (not OS-sandboxed). This requires explicit confirmation: explain the warning to the user and re-run with confirmExtension: true.${warning}`,
						);
					}
					const data = await bridgeRequest("/enable", {
						body: { id, confirmExtension: params?.confirmExtension === true },
					});
					const warning = data?.warning ? `\nWarning: ${data.warning}` : "";
					return textResult(
						`Plugin enabled: ${id} · ${data?.plugin?.name || id}${data?.plugin?.runsCode ? " (runs local extension code)" : " (data-only)"}\nRestart active chats to load plugin changes.${warning}`,
						data,
					);
				}
				const data = await bridgeRequest("/disable", { body: { id } });
				return textResult(`Plugin disabled: ${id}\nRestart active chats to unload its resources.`, data);
			}
			if (action === "import") {
				const body: Record<string, unknown> = {};
				if (typeof params?.json === "string") body.json = params.json;
				else if (params?.data !== undefined) body.data = params.data;
				else throw new Error("import requires json (JSON string) or data (bundle/plugin object)");
				if (params?.overwrite !== undefined) body.overwrite = params.overwrite === true;
				const data = await bridgeRequest("/import", { body });
				const imported = Array.isArray(data?.imported) ? data.imported : [];
				const skipped = Array.isArray(data?.skipped) ? data.skipped : [];
				const lines = [
					`Imported ${imported.length} plugin(s), skipped ${skipped.length}. Plugins stay disabled until enabled explicitly.`,
					...imported.map((plugin: any) => `- imported ${plugin.id} · ${plugin.name || plugin.id}`),
					...skipped.slice(0, 10).map((item: any) => `- skipped ${item.id || item.name || "entry"}: ${item.reason}`),
				];
				if (skipped.length > 10) lines.push(`… and ${skipped.length - 10} more skipped entries`);
				if (imported.length > 0) lines.push("Restart active chats to load plugin changes.");
				return textResult(lines.join("\n"), data);
			}
			const body: Record<string, unknown> = {};
			if (params?.ids !== undefined) body.ids = params.ids;
			const data = await bridgeRequest("/export", { body });
			const json = typeof data?.json === "string" ? data.json : "{}";
			const text =
				json.length <= 18_000
					? `Exported ${Number(data?.count) || 0} plugin(s):\n${json}`
					: `Exported ${Number(data?.count) || 0} plugin(s); JSON is ${json.length} chars (full bundle in details.json).`;
			return textResult(text, data);
		},
	});
}

export default pluginsExtension;
