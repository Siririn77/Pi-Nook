/**
 * nook_config — safe Pi Nook self-configuration tool.
 *
 * Works only inside Pi Nook desktop: the main process exposes a loopback
 * bridge (PI_NOOK_CONFIG_URL + PI_NOOK_CONFIG_TOKEN) bound to the active
 * profile (PI_NOOK_PROFILE_ID). All mutations go through validated
 * main-process stores — never raw files, shell or Electron APIs.
 *
 * Domains:
 *   providers   list / save (API keys are write-only, never echoed back)
 *   permissions get / update (modes, tool rules, bash rules, sandbox)
 *   settings    get / update (strict whitelisted Pi + UI prefs)
 *   skills      list / create / toggle / remove under user or project scope
 *   vault       status / list / set / delete (write-only values; no reveal/copy)
 *
 * Hidden in Ask/Plan modes and excluded from subagents; standalone Pi TUI has
 * no bridge and the tool fails with a clear message.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const ACTIONS = [
	"providers.list",
	"providers.save",
	"permissions.get",
	"permissions.update",
	"settings.get",
	"settings.update",
	"skills.list",
	"skills.create",
	"skills.toggle",
	"skills.remove",
	"vault.status",
	"vault.list",
	"vault.set",
	"vault.delete",
] as const;

function bridgeConfig(): { url: string; token: string; profileId: string; workspace: string } | null {
	const url = (process.env.PI_NOOK_CONFIG_URL || "").trim().replace(/\/+$/, "");
	const token = (process.env.PI_NOOK_CONFIG_TOKEN || "").trim();
	const profileId = (process.env.PI_NOOK_PROFILE_ID || "").trim();
	const workspace = (process.env.PI_NOOK_CONFIG_WORKSPACE || process.cwd() || "").trim();
	if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !token) return null;
	return { url, token, profileId, workspace };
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
			"Nook configuration is only available inside Pi Nook desktop (nook-config bridge unavailable in Pi TUI or headless runs).",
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
				...(config.workspace ? { "x-pi-nook-workspace": config.workspace } : {}),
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
			const message = payload?.error || `nook-config bridge HTTP ${response.status}`;
			throw new Error(String(message));
		}
		return payload || {};
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw new Error(`nook-config bridge request timed out after ${timeoutMs}ms`);
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

function textResult(text: string, details?: any) {
	return { content: [{ type: "text" as const, text }], ...(details ? { details } : {}) };
}

function formatProvidersList(data: any): string {
	const providers = Array.isArray(data?.providers) ? data.providers : [];
	const configured = providers.filter((provider: any) => provider?.configured).length;
	const defaults = `default: ${data?.defaultProvider || "—"}${data?.defaultModel ? ` / ${data.defaultModel}` : ""}`;
	const lines = [`Providers (${providers.length} total · ${configured} configured · ${defaults})`];
	for (const provider of providers.slice(0, 120)) {
		const state = provider?.configured ? "configured" : "not configured";
		const source = provider?.source && provider.source !== "none" ? ` · ${provider.source}` : "";
		const key = provider?.keyMasked ? ` · key ${provider.keyMasked}` : "";
		const base = provider?.baseUrl ? ` · ${provider.baseUrl}` : "";
		const models = Array.isArray(provider?.models) && provider.models.length ? ` · ${provider.models.length} model(s)` : "";
		const hint = provider?.hint ? ` — ${provider.hint}` : "";
		lines.push(`- ${provider?.id} · ${provider?.name || provider?.id} [${provider?.kind || "?"}] ${state}${source}${key}${base}${models}${hint}`);
	}
	if (providers.length > 120) lines.push(`… and ${providers.length - 120} more`);
	lines.push("API keys are stored write-only in the main process and are never shown; omit apiKey to keep an existing stored key.");
	return lines.join("\n");
}

function formatProviderSaved(data: any): string {
	const provider = data?.provider || {};
	const lines = [
		`Provider saved: ${data?.providerId}${provider?.name ? ` · ${provider.name}` : ""}`,
		`Key stored: ${data?.keyStored ? "yes (write-only, never displayed)" : "no stored key"}`,
	];
	if (provider?.baseUrl) lines.push(`Base URL: ${provider.baseUrl}`);
	if (provider?.api) lines.push(`API: ${provider.api}`);
	if (Array.isArray(data?.models) && data.models.length) {
		lines.push(`Models: ${data.models.map((model: any) => model?.id).filter(Boolean).join(", ")}`);
	}
	if (data?.defaultProvider) lines.push(`Default: ${data.defaultProvider}${data.defaultModel ? ` / ${data.defaultModel}` : ""}`);
	lines.push("Restart active chats (or start a new one) to use the new provider/model.");
	return lines.join("\n");
}

function formatPermissions(data: any): string {
	const config = data?.config || {};
	const sandbox = data?.sandbox || config.sandbox || {};
	const tools = config.tools && typeof config.tools === "object" ? config.tools : {};
	const toolRules = Object.entries(tools);
	const bash = config.bash || {};
	const presets = Array.isArray(bash.presets) ? bash.presets : [];
	const active = new Set(Array.isArray(bash.activePresetIds) ? bash.activePresetIds : []);
	const customRules = Array.isArray(bash.customRules) ? bash.customRules : [];
	const lines = [
		`Permissions: mode=${config.mode || "smart"} · sandbox=${sandbox.mode || "off"} (network ${sandbox.network || "off"}, failClosed ${sandbox.failClosed !== false})`,
		`Tool rules (${toolRules.length}): ${toolRules.length ? toolRules.map(([name, decision]) => `${name}=${decision}`).join(", ") : "none"}`,
		`Bash presets: ${presets.map((preset: any) => `${preset.id}${active.has(preset.id) ? "*" : ""}`).join(", ") || "none"} (* active)`,
		`Bash custom rules (${customRules.length}):`,
	];
	for (const rule of customRules) {
		lines.push(`- ${rule.id} · ${rule.decision} · /${rule.match}/${rule.note ? ` — ${rule.note}` : ""}`);
	}
	if (customRules.length === 0) lines.push("- none");
	const extra = Array.isArray(sandbox.extraWritablePaths) ? sandbox.extraWritablePaths : [];
	if (extra.length) lines.push(`Extra writable paths: ${extra.join(", ")}`);
	if (sandbox.available === false) lines.push(`Sandbox backend: ${sandbox.backend || "none"}${sandbox.detail ? ` — ${sandbox.detail}` : ""}`);
	lines.push("Policy stays authoritative: Ask/Plan hard-block mutating tools, and sandbox read-only still blocks file writes.");
	return lines.join("\n");
}

function formatSettings(data: any): string {
	const pi = data?.pi || {};
	const ui = data?.ui || {};
	const lines = [
		`Settings (profile: ${data?.profileId || "default"})`,
		"Pi:",
		`- defaultProvider: ${pi.defaultProvider ?? "—"} · defaultModel: ${pi.defaultModel ?? "—"}`,
		`- defaultThinkingLevel: ${pi.defaultThinkingLevel ?? "—"} · hideThinkingBlock: ${Boolean(pi.hideThinkingBlock)}`,
		`- steeringMode: ${pi.steeringMode ?? "—"} · followUpMode: ${pi.followUpMode ?? "—"} · cacheWarming: ${pi.cacheWarming ?? "—"}`,
		`- enabledModels: ${Array.isArray(pi.enabledModels) ? pi.enabledModels.join(", ") : "all"}`,
		"UI:",
		`- uiLanguage: ${ui.uiLanguage ?? "—"} · density: ${ui.density ?? "—"} · contrast: ${ui.contrast ?? "—"} · fontScale: ${ui.fontScale ?? "—"}`,
		`- focusMode: ${ui.focusMode ?? "—"} · reducedMotion: ${Boolean(ui.reducedMotion)} · dyslexiaFont: ${Boolean(ui.dyslexiaFont)}`,
		`- readingMode: ${Boolean(ui.readingMode)} · readingWidth: ${ui.readingWidth ?? "—"} · readingLineHeight: ${ui.readingLineHeight ?? "—"} · readingLetterSpacing: ${ui.readingLetterSpacing ?? "—"}`,
		`- bionicReading: ${Boolean(ui.bionicReading)} · readingRuler: ${Boolean(ui.readingRuler)} · readerFontSize: ${ui.readerFontSize ?? "—"}`,
		`- notifications: ${Boolean(ui.notifications)} · showNewChatSections: ${Boolean(ui.showNewChatSections)}`,
		`- ide: wordWrap=${Boolean(ui.ide?.wordWrap)} fontSize=${ui.ide?.fontSize ?? "—"} tabSize=${ui.ide?.tabSize ?? "—"} autoSave=${Boolean(ui.ide?.autoSave)}`,
		`- themeId: ${ui.themeId ?? "—"} (managed by the theme tool / Theme Studio)`,
	];
	return lines.join("\n");
}

function formatSkills(data: any): string {
	const skills = Array.isArray(data?.skills) ? data.skills : [];
	const sources = Array.isArray(data?.sources) ? data.sources : [];
	const counts = { builtin: 0, user: 0, project: 0, package: 0, other: 0 };
	for (const skill of skills) {
		if (skill?.source === "builtin") counts.builtin += 1;
		else if (skill?.source === "user" || skill?.source === "settings" || skill?.source === "agents") counts.user += 1;
		else if (skill?.source === "project") counts.project += 1;
		else if (skill?.source === "package") counts.package += 1;
		else counts.other += 1;
	}
	const lines = [
		`Skills (${skills.length} total · builtin ${counts.builtin} · user ${counts.user} · project ${counts.project} · package ${counts.package}${counts.other ? ` · other ${counts.other}` : ""})`,
		`Workspace: ${data?.cwd || "—"} · projectTrusted: ${Boolean(data?.projectTrusted)}${data?.hasUntrustedProjectSkills && !data?.projectTrusted ? " (project skills hidden until trusted)" : ""}`,
	];
	if (sources.length) {
		lines.push(`Sources: ${sources.map((source: any) => `${source.label} [${source.kind}] ${source.count}`).join(" · ")}`);
	}
	for (const skill of skills) {
		const tags = [
			skill?.source || "?",
			skill?.alwaysOn ? "always on" : "",
			skill?.enabled === false ? "disabled" : "",
			skill?.status === "invalid" ? "invalid" : "",
		]
			.filter(Boolean)
			.join(" · ");
		lines.push(`- ${skill?.name} (${tags}) — ${skill?.description || "no description"} · ${skill?.path}`);
	}
	if (skills.length === 0) lines.push("No skills found.");
	return lines.join("\n");
}

function formatVaultStatus(data: any): string {
	const status = data?.status || data || {};
	return [
		`Secrets vault: ${status.available ? "available" : "unavailable"} · backend ${status.backend || "—"}`,
		`${status.count ?? 0}/${status.maxSecrets ?? 200} secrets · env-injected ${status.envEnabledCount ?? 0}`,
		"Secret values are write-only and are never returned, logged or shown. There is no reveal or clipboard action.",
	].join("\n");
}

function formatVaultList(data: any): string {
	const status = data?.status || {};
	const secrets = Array.isArray(data?.secrets) ? data.secrets : [];
	const lines = [`Vault secrets (${secrets.length} · ${status.available ? "available" : "unavailable"})`];
	for (const secret of secrets.slice(0, 200)) {
		const tags = [secret?.category || "other", secret?.env ? "env injected" : ""].filter(Boolean).join(" · ");
		lines.push(
			`- ${secret?.name} [${tags}]${secret?.description ? ` — ${secret.description}` : ""} · ${secret?.id}`,
		);
	}
	if (secrets.length === 0) lines.push("No secrets stored.");
	lines.push("Values are metadata-only here: never shown and never readable through nook_config.");
	return lines.join("\n");
}

function formatVaultSaved(data: any): string {
	const secret = data?.secret || {};
	const lines = [
		`Secret saved: ${secret.name || "?"} (${secret.id || "?"})`,
		`Category: ${secret.category || "other"} · env injected: ${secret.env ? "yes" : "no"}`,
	];
	if (secret.description) lines.push(`Description: ${secret.description}`);
	lines.push("The secret value was stored write-only and is never returned or logged.");
	if (secret.env) lines.push("Env injection is enabled: start a new chat so Pi receives the updated environment.");
	return lines.join("\n");
}

function definedObject(entries: Array<[string, unknown]>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of entries) {
		if (value !== undefined) out[key] = value;
	}
	return out;
}

function nookConfigExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "nook_config",
		label: "Nook configuration",
		description:
			"Configure Pi Nook itself through validated main-process stores. Actions: providers.list, providers.save, permissions.get, permissions.update, settings.get, settings.update, skills.list, skills.create, skills.toggle, skills.remove, vault.status, vault.list, vault.set, vault.delete. Provider API keys and vault secret values are write-only: pass apiKey/vaultSecret once, it is never logged/echoed or returned, and later saves can omit it to keep the stored value. Permissions updates validate modes, tool decisions and bash regex rules (allow rules are checked against dangerous commands); settings use strict whitelists (Pi settings.json subset + UI prefs); skills create/edit/remove only under user (<agentDir>/skills) or project (<workspace>/.pi/skills) scope with path guards, and always-on built-in customization skills are read-only; vault status/list expose non-secret metadata only (no reveal/copy), env:true cannot be enabled via the agent, and vault.delete requires confirm: true. Never edit auth.json, permissions.json, settings.json, prefs.json, vault files or skill paths directly for these domains when this tool is available. Only available inside Pi Nook desktop (Build mode; hidden in Ask/Plan and subagents).",
		promptSnippet:
			"Configure Pi Nook itself: providers (write-only keys), permission rules, whitelisted settings/UI prefs, user/project skills, and write-only Secrets Vault entries (status/list/set/delete; no value reveal)",
		promptGuidelines: [
			"Use nook_config when the user asks to change Nook's own configuration: add/switch a provider or custom endpoint, adjust permission rules or sandbox, change whitelisted Pi/UI settings, or create/toggle/remove skills.",
			"Provider flow: call providers.list first; save custom endpoints with providers.save (providerId, name, mode, baseUrl, api, models, optional defaultModel/setDefault). Model entries accept optional explicit modalities { image, audio, video } (null returns to auto-detection; missing metadata auto-detects conservatively). Paste-key flow: put the user's key in apiKey once — it is stored write-only in the main process, never echoed back, and must never be copied into files, memory or chat. For later edits omit apiKey to keep the existing stored key. Prefer mode=env (envVar) when the user keeps credentials in an env var; mode=local for keyless local servers.",
			"Permission changes: read permissions.get first, make the smallest change (specific tool rule, specific bash rule). Allow bash rules are validated against dangerous patterns; never broaden to never-ask, remove deny rules, or disable the sandbox unless the user explicitly asks and understands the risk. Pi's plan/ask hard blocks and sandbox remain authoritative regardless of config.",
			"Settings changes: use settings.get to inspect, then settings.update with only the fields to change (pi: defaultProvider/defaultModel/defaultThinkingLevel/hideThinkingBlock/steeringMode/followUpMode/cacheWarming/enabledModels; ui: uiLanguage/density/contrast/focusMode/notifications/reducedMotion/fontScale/showNewChatSections/dyslexiaFont/readingMode/readingWidth/readingLineHeight/readingLetterSpacing/bionicReading/readingRuler/readerFontSize/ide.*). Use the theme tool for themes and settings.ui.themeId is rejected here.",
			"Skills: use skills.list first. skills.create writes a validated SKILL.md under user scope (<agentDir>/skills) or project scope (<workspace>/.pi/skills; project must be trusted). Names must match lowercase-hyphen slugs; always-on built-in names are reserved. Toggle base built-in or user/project skills with skills.toggle; always-on customization skills cannot be disabled. skills.remove deletes the files and REQUIRES explicit user agreement plus confirm: true. New or toggled skills load in new chats (existing chats keep their startup skill list).",
			"Secrets Vault: use vault.status or vault.list to inspect non-secret metadata. vault.set stores a credential write-only: pass vaultName (uppercase env-style name) and vaultSecret on create, or vaultId to update/rotate (omit vaultSecret to keep the existing value; pass vaultSecret to rotate). vaultDescription and vaultCategory are optional; vaultCategory is api_key, token, env or other. vaultEnv:true is rejected because env injection is a sensitive UI-only setting (ask the user to enable it in Settings → Secrets & Vault); vaultEnv:false can disable injection. vault.delete permanently deletes a secret and REQUIRES explicit user agreement plus confirm: true. There is no reveal, resolve or clipboard action: never repeat vaultSecret in replies, files, memory, logs or commands. Access Vault, remote tokens and STT secrets still use the Settings UI.",
			"Do not use nook_config for themes (use theme), routines (use routines), plugins (use plugins), IDE edit proposals (use propose_edit), memory/docs (use memory), or Access Vault/remote/STT secrets (use the Settings UI). Never read or print auth.json, permissions.json, settings.json, prefs.json or vault files to discover secrets; this tool never returns credentials.",
		],
		parameters: Type.Object({
			action: Type.String({
				enum: [...ACTIONS],
				description: "Nook configuration action",
			}),
			// Providers
			providerId: Type.Optional(Type.String({ description: "providers.save: provider id (lowercase letters, digits, dot, dash, underscore)" })),
			name: Type.Optional(Type.String({ description: "providers.save: optional display name" })),
			mode: Type.Optional(Type.String({ description: "providers.save: api_key | env | custom | local" })),
			apiKey: Type.Optional(Type.String({ description: "providers.save: write-only API key (never returned; omit to keep an existing stored key)" })),
			envVar: Type.Optional(Type.String({ description: "providers.save: env var name for mode=env" })),
			baseUrl: Type.Optional(Type.String({ description: "providers.save: base URL for custom/local/overrides" })),
			api: Type.Optional(Type.String({ description: "providers.save: API style, e.g. openai-completions or anthropic-messages" })),
			models: Type.Optional(
				Type.Array(
					Type.Object({
						id: Type.String({ description: "Model id" }),
						name: Type.Optional(Type.String({ description: "Display name" })),
						reasoning: Type.Optional(Type.Boolean({ description: "Reasoning-capable model" })),
						contextWindow: Type.Optional(Type.Number({ description: "Context window tokens" })),
						modalities: Type.Optional(
							Type.Any({
								description:
								"Explicit input modalities override: { image?: boolean, audio?: boolean, video?: boolean } or null to return to auto-detection (missing = auto-detected)",
							}),
						),
					}),
					{ description: "providers.save: model list for custom/local providers" },
				),
			),
			defaultModel: Type.Optional(Type.String({ description: "providers.save: model to set when setDefault=true" })),
			setDefault: Type.Optional(Type.Boolean({ description: "providers.save: set as default provider/model" })),
			// Permissions
			permissionMode: Type.Optional(Type.String({ description: "permissions.update: always-ask | smart | never-ask" })),
			tools: Type.Optional(
				Type.Any({
					description:
						"permissions.update: map of tool name/glob to allow|ask|deny, or null to remove a rule (e.g. { \"bash\": \"ask\", \"mcp__*\": \"deny\" })",
				}),
			),
			bash: Type.Optional(
				Type.Any({
					description:
						"permissions.update: { activePresetIds?: string[], addCustomRules?: [{ match, decision, id?, note? }], removeCustomRuleIds?: string[] }",
				}),
			),
			sandbox: Type.Optional(
				Type.Any({
					description:
						"permissions.update: { mode?: off|read-only|workspace-write, network?: off|on, failClosed?: boolean, extraWritablePaths?: string[] }",
				}),
			),
			reset: Type.Optional(Type.Boolean({ description: "permissions.update: reset all permission rules to defaults" })),
			// Settings
			pi: Type.Optional(
				Type.Any({
					description:
						"settings.update: Pi settings patch (defaultProvider/defaultModel/defaultThinkingLevel/hideThinkingBlock/steeringMode/followUpMode/cacheWarming/enabledModels)",
				}),
			),
			ui: Type.Optional(
				Type.Any({
					description:
						"settings.update: UI prefs patch (uiLanguage/density/contrast/focusMode/notifications/reducedMotion/fontScale/showNewChatSections/dyslexiaFont/readingMode/readingWidth/readingLineHeight/readingLetterSpacing/bionicReading/readingRuler/readerFontSize/ide)",
				}),
			),
			// Skills
			skillScope: Type.Optional(Type.String({ description: "skills.create: user | project (default user)" })),
			skillName: Type.Optional(Type.String({ description: "skills.create: lowercase-hyphen skill name (max 64 chars)" })),
			skillDescription: Type.Optional(Type.String({ description: "skills.create: routing description (max 1024 chars)" })),
			skillBody: Type.Optional(Type.String({ description: "skills.create: markdown instructions for SKILL.md" })),
			skillOverwrite: Type.Optional(Type.Boolean({ description: "skills.create: overwrite an existing skill with the same name" })),
			skillPath: Type.Optional(Type.String({ description: "skills.toggle / skills.remove: skill path from skills.list" })),
			enabled: Type.Optional(Type.Boolean({ description: "skills.toggle: true to enable, false to disable" })),
			confirm: Type.Optional(Type.Boolean({ description: "skills.remove / vault.delete: explicit user confirmation (required true)" })),
			// Secrets Vault
			vaultId: Type.Optional(Type.String({ description: "vault.set / vault.delete: existing secret id (sec_...)" })),
			vaultName: Type.Optional(
				Type.String({ description: "vault.set: secret name in uppercase env style (A-Z, 0-9, _, max 64 chars)" }),
			),
			vaultSecret: Type.Optional(
				Type.String({
					description:
						"vault.set: write-only secret value (never returned, logged or echoed; omit to keep existing value on update)",
				}),
			),
			vaultDescription: Type.Optional(
				Type.String({ description: "vault.set: optional non-secret description (max 240 chars)" }),
			),
			vaultCategory: Type.Optional(Type.String({ description: "vault.set: api_key | token | env | other" })),
			vaultEnv: Type.Optional(
				Type.Boolean({
					description:
						"vault.set: env injection flag; only false/omitted is allowed here (enable env injection in Settings → Secrets & Vault)",
				}),
			),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const action = String(params?.action || "").trim();
			if (!(ACTIONS as readonly string[]).includes(action)) {
				throw new Error(`Unknown nook_config action. Use: ${ACTIONS.join(", ")}`);
			}
			if (action === "providers.list") {
				const data = await bridgeRequest("/providers");
				return textResult(formatProvidersList(data), data);
			}
			if (action === "providers.save") {
				const body = definedObject([
					["providerId", params?.providerId],
					["name", params?.name],
					["mode", params?.mode],
					["apiKey", params?.apiKey],
					["envVar", params?.envVar],
					["baseUrl", params?.baseUrl],
					["api", params?.api],
					["models", params?.models],
					["defaultModel", params?.defaultModel],
					["setDefault", params?.setDefault],
				]);
				if (!body.providerId) throw new Error("providers.save requires providerId");
				const data = await bridgeRequest("/providers/save", { body });
				return textResult(formatProviderSaved(data), data);
			}
			if (action === "permissions.get") {
				const data = await bridgeRequest("/permissions");
				return textResult(formatPermissions(data), data);
			}
			if (action === "permissions.update") {
				const body = definedObject([
					["reset", params?.reset],
					["mode", params?.permissionMode],
					["tools", params?.tools],
					["sandbox", params?.sandbox],
					["bash", params?.bash],
				]);
				if (Object.keys(body).length === 0) {
					throw new Error("permissions.update requires at least one of permissionMode, tools, sandbox, bash or reset");
				}
				const data = await bridgeRequest("/permissions/update", { body });
				return textResult(`Permissions updated.\n${formatPermissions(data)}`, data);
			}
			if (action === "settings.get") {
				const data = await bridgeRequest("/settings");
				return textResult(formatSettings(data), data);
			}
			if (action === "settings.update") {
				const body = definedObject([
					["pi", params?.pi],
					["ui", params?.ui],
				]);
				if (Object.keys(body).length === 0) throw new Error("settings.update requires pi and/or ui");
				const data = await bridgeRequest("/settings/update", { body });
				const changed = [...(data?.pi ? ["pi"] : []), ...(data?.ui ? ["ui"] : [])].join(", ");
				return textResult(`Settings saved (${changed}).\n${formatSettings(data)}`, data);
			}
			if (action === "skills.list") {
				const data = await bridgeRequest("/skills");
				return textResult(formatSkills(data), data);
			}
			if (action === "skills.create") {
				const body = definedObject([
					["scope", params?.skillScope],
					["name", params?.skillName],
					["description", params?.skillDescription],
					["body", params?.skillBody],
					["overwrite", params?.skillOverwrite],
				]);
				if (!body.name) throw new Error("skills.create requires skillName");
				if (!body.description) throw new Error("skills.create requires skillDescription");
				if (!body.body) throw new Error("skills.create requires skillBody");
				const data = await bridgeRequest("/skills/create", { body });
				return textResult(
					`Skill ${data?.overwritten ? "updated" : "created"}: ${data?.name} (${data?.scope})\nPath: ${data?.path}\nStart a new chat (or reload) so Pi loads the new skill; built-in skills stay available.`,
					data,
				);
			}
			if (action === "skills.toggle") {
				if (!params?.skillPath) throw new Error("skills.toggle requires skillPath");
				if (typeof params?.enabled !== "boolean") throw new Error("skills.toggle requires enabled: true|false");
				const data = await bridgeRequest("/skills/toggle", {
					body: { path: params.skillPath, enabled: params.enabled },
				});
				const skill = data?.skill || {};
				return textResult(
					`Skill ${params.enabled ? "enabled" : "disabled"}: ${skill?.name || params.skillPath}${data?.changed === false ? " (unchanged)" : ""}
Start a new chat so Pi picks up the updated skill list.`,
					data,
				);
			}
			if (action === "vault.status") {
				const data = await bridgeRequest("/vault");
				return textResult(formatVaultStatus(data), data);
			}
			if (action === "vault.list") {
				const data = await bridgeRequest("/vault/secrets");
				return textResult(formatVaultList(data), data);
			}
			if (action === "vault.set") {
				const body = definedObject([
					["id", params?.vaultId],
					["name", params?.vaultName],
					["value", params?.vaultSecret],
					["description", params?.vaultDescription],
					["category", params?.vaultCategory],
					["env", params?.vaultEnv],
				]);
				const hasId = typeof body.id === "string" && body.id.trim().length > 0;
				if (!hasId && !body.name) {
					throw new Error("vault.set requires vaultName (and vaultSecret) to create a secret, or vaultId to update one");
				}
				if (!hasId && (typeof body.value !== "string" || body.value.length === 0)) {
					throw new Error("vaultSecret is required to create a new secret");
				}
				if (hasId && Object.keys(body).length === 1) {
					throw new Error("vault.set with vaultId requires at least one field to update");
				}
				const data = await bridgeRequest("/vault/secrets/save", { body });
				return textResult(formatVaultSaved(data), data);
			}
			if (action === "vault.delete") {
				if (!params?.vaultId) throw new Error("vault.delete requires vaultId");
				if (params?.confirm !== true) {
					throw new Error(
						"vault.delete permanently deletes a stored secret. Explain the deletion to the user and re-run with confirm: true after they agree.",
					);
				}
				const data = await bridgeRequest("/vault/secrets/delete", {
					body: { id: params.vaultId, confirm: true },
				});
				return textResult(`Deleted vault secret: ${data?.id || params.vaultId}`, data);
			}
			if (!params?.skillPath) throw new Error("skills.remove requires skillPath");
			if (params?.confirm !== true) {
				throw new Error(
					"skills.remove deletes the skill's SKILL.md and directory. Explain the deletion to the user and re-run with confirm: true after they agree.",
				);
			}
			const data = await bridgeRequest("/skills/remove", {
				body: { path: params.skillPath, confirm: true },
			});
			return textResult(`Removed skill: ${data?.name || params.skillPath} (${data?.scope})\nPath: ${data?.path}`, data);
		},
	});
}

export default nookConfigExtension;
