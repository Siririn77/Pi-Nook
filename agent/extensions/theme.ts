/**
 * theme — Nook theme authoring tool.
 *
 * Works only inside Pi Nook desktop: the main process exposes a loopback
 * bridge (PI_NOOK_THEME_URL + PI_NOOK_THEME_TOKEN) bound to the active
 * profile (PI_NOOK_PROFILE_ID). All themes are validated semantic token data:
 * no arbitrary CSS or JS. Standalone Pi TUI has no bridge and the tool fails
 * with a clear message.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

function bridgeConfig(): { url: string; token: string; profileId: string } | null {
	const url = (process.env.PI_NOOK_THEME_URL || "").trim().replace(/\/+$/, "");
	const token = (process.env.PI_NOOK_THEME_TOKEN || "").trim();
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
		throw new Error("Theme authoring is only available inside Pi Nook desktop (theme bridge unavailable in Pi TUI or headless runs).");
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
			const message = payload?.error || `Theme bridge HTTP ${response.status}`;
			throw new Error(String(message));
		}
		return payload || {};
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw new Error(`Theme bridge request timed out after ${timeoutMs}ms`);
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

function textResult(text: string, details?: any) {
	return { content: [{ type: "text" as const, text }], ...(details ? { details } : {}) };
}

function formatThemeLine(theme: any, activeThemeId: string): string {
	const source = theme?.source || "custom";
	const active = theme?.id === activeThemeId ? " (active)" : "";
	const description = theme?.description ? ` — ${theme.description}` : "";
	const tokens = theme?.tokens || {};
	const colors = ["bg", "surface", "accent", "accentAlt"]
		.map((key) => (tokens[key] ? `${key} ${tokens[key]}` : ""))
		.filter(Boolean)
		.join(", ");
	return `- ${theme?.id} · ${theme?.name}${active} [${source}]${description}${colors ? ` · ${colors}` : ""}`;
}

function formatList(data: any, header = "Themes"): string {
	const themes = Array.isArray(data?.themes) ? data.themes : [];
	const activeThemeId = String(data?.activeThemeId || "");
	const lines = [
		`${header} (${themes.length} total · active: ${activeThemeId} · profile: ${data?.activeProfileId || data?.activeProfileId || "active"})`,
		...themes.map((theme: any) => formatThemeLine(theme, activeThemeId)),
	];
	return lines.join("\n");
}

function formatSaved(data: any): string {
	const theme = data?.theme || {};
	const lines = [
		`Theme saved: ${theme.id} · ${theme.name} (${theme.source || "nook"})`,
		`Active theme: ${data?.activeThemeId || "nocturne"}`,
	];
	if (data?.applied) {
		lines.push(`Applied live (Undo toast for ${Math.round((Number(data.undoMs) || 10000) / 1000)}s): previous was ${data?.previousThemeId || "nocturne"}`);
	}
	return lines.join("\n");
}

function themeExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "theme",
		label: "Theme authoring",
		description:
			"Author, preview and apply validated Pi Nook themes. Actions: list, create, apply, preview, delete, use_preset, clear_profile_nook. Themes are semantic theme specs (seeds + style + Nook palette), never arbitrary CSS/JS; WCAG contrast is enforced and themes failing the audit are rejected. Applying a theme shows the user a 10s Undo toast. preview waits up to timeoutMs for the user's Keep/Discard in the preview bar; Keep applies (and saves unsaved previews). Only available inside Pi Nook desktop (Build mode).",
		promptSnippet: "Author or apply validated Nook themes (specs only; contrast-audited; preview with Keep/Discard; 10s Undo)",
		promptGuidelines: [
			"Use action=list first to see built-in and custom themes; prefer built-in presets (nocturne, neon-arcade, ember-forge, glacier-bloom, sakura-dusk, forest-terminal, solar-flare, deep-ocean) when the user wants a ready-made look.",
			"Create nook themes from 4 seed hex colors (background, surface, accent, accentAlt) plus optional style (surfaceTone, accentIntensity, glow, radius, backdrop) and Nook palette; keep contrast readable — the bridge rejects failing themes with the failing contrast checks.",
			"Use preview for a live look: the user clicks Keep or Discard in the preview bar. Use apply or create with apply:true to activate a saved theme; the renderer shows a 10-second Undo toast.",
			"clear_profile_nook removes the per-profile custom Nook palette override so the active theme's Nook palette applies again.",
			"Never try to inject CSS/JS: tokens and specs are strict whitelisted data. Theme authoring is unavailable in standalone Pi TUI and blocked in Ask/Plan modes.",
		],
		parameters: Type.Object({
			action: Type.String({
				enum: ["list", "create", "apply", "preview", "delete", "use_preset", "clear_profile_nook"],
				description: "Theme action",
			}),
			name: Type.Optional(Type.String({ description: "Theme name (create/preview)" })),
			description: Type.Optional(Type.String({ description: "Optional theme description" })),
			id: Type.Optional(Type.String({ description: "Optional custom theme id (theme-<slug>) to overwrite" })),
			themeId: Type.Optional(Type.String({ description: "Theme id (apply/preview/delete)" })),
			preset: Type.Optional(Type.String({ description: "Built-in preset id or name (use_preset)" })),
			background: Type.Optional(Type.String({ description: "#rrggbb background seed" })),
			surface: Type.Optional(Type.String({ description: "#rrggbb surface seed" })),
			accent: Type.Optional(Type.String({ description: "#rrggbb accent seed" })),
			accentAlt: Type.Optional(Type.String({ description: "#rrggbb accentAlt seed" })),
			seeds: Type.Optional(
				Type.Object({
					background: Type.Optional(Type.String({ description: "#rrggbb" })),
					surface: Type.Optional(Type.String({ description: "#rrggbb" })),
					accent: Type.Optional(Type.String({ description: "#rrggbb" })),
					accentAlt: Type.Optional(Type.String({ description: "#rrggbb" })),
				}),
			),
			style: Type.Optional(
				Type.Object({
					surfaceTone: Type.Optional(Type.String({ description: "deep | balanced | flat" })),
					accentIntensity: Type.Optional(Type.String({ description: "soft | balanced | vivid" })),
					glow: Type.Optional(Type.Boolean({ description: "true = strong, false = off" })),
					radius: Type.Optional(Type.String({ description: "sharp | rounded | soft" })),
					backdrop: Type.Optional(Type.String({ description: "solid | tinted | glass" })),
				}),
			),
			nook: Type.Optional(
				Type.Object({
					primary: Type.Optional(Type.String({ description: "#rrggbb" })),
					secondary: Type.Optional(Type.String({ description: "#rrggbb" })),
					accent: Type.Optional(Type.String({ description: "#rrggbb" })),
					eyes: Type.Optional(Type.String({ description: "#rrggbb" })),
				}),
			),
			spec: Type.Optional(Type.Any({ description: "Advanced: complete ThemeSpec {schema:1,seeds,style}" })),
			tokens: Type.Optional(Type.Any({ description: "Advanced: validated ThemeTokens object" })),
			apply: Type.Optional(Type.Boolean({ description: "create: apply immediately (default false)" })),
			timeoutMs: Type.Optional(Type.Number({ description: "preview: Keep/Discard timeout in ms (1000..30000, default 10000)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const action = String(params?.action || "").trim();
			if (!["list", "create", "apply", "preview", "delete", "use_preset", "clear_profile_nook"].includes(action)) {
				throw new Error("Unknown theme action. Use: list, create, apply, preview, delete, use_preset, clear_profile_nook");
			}
			if (action === "list") {
				const data = await bridgeRequest("/list");
				return textResult(formatList(data), data);
			}
			if (action === "create") {
				const body: Record<string, unknown> = {};
				for (const key of [
					"name",
					"description",
					"id",
					"background",
					"surface",
					"accent",
					"accentAlt",
					"seeds",
					"style",
					"nook",
					"spec",
					"tokens",
					"apply",
				]) {
					if (params?.[key] !== undefined) body[key] = params[key];
				}
				const data = await bridgeRequest("/create", { body });
				return textResult(formatSaved(data), data);
			}
			if (action === "apply") {
				const themeId = String(params?.themeId || params?.id || "").trim();
				if (!themeId) throw new Error("apply requires themeId");
				const data = await bridgeRequest("/apply", { body: { themeId } });
				return textResult(
					`Applied theme: ${data.name || themeId} (${themeId})\nPrevious: ${data.previousThemeId || "nocturne"} · Undo toast ${Math.round((Number(data.undoMs) || 10000) / 1000)}s`,
					data,
				);
			}
			if (action === "use_preset") {
				const preset = String(params?.preset || params?.name || params?.themeId || "").trim();
				if (!preset) throw new Error("use_preset requires preset id or name");
				const data = await bridgeRequest("/use-preset", { body: { preset } });
				return textResult(
					`Preset applied: ${data.name || preset} (${data.themeId})\nPrevious: ${data.previousThemeId || "nocturne"} · Undo toast ${Math.round((Number(data.undoMs) || 10000) / 1000)}s`,
					data,
				);
			}
			if (action === "preview") {
				const body: Record<string, unknown> = {};
				for (const key of [
					"themeId",
					"id",
					"name",
					"description",
					"background",
					"surface",
					"accent",
					"accentAlt",
					"seeds",
					"style",
					"nook",
					"spec",
					"timeoutMs",
				]) {
					if (params?.[key] !== undefined && params?.[key] !== "") body[key] = params[key];
				}
				if (!body.themeId && !body.id && !body.name && !body.spec && !body.seeds) {
					throw new Error("preview requires themeId or theme spec/name");
				}
				const previewTimeout = Math.max(1000, Math.min(30_000, Math.floor(Number(params?.timeoutMs) || 10_000)));
				const data = await bridgeRequest("/preview", { body, timeoutMs: previewTimeout + 15_000 });
				if (data?.action === "keep" && data?.applied) {
					return textResult(
						`Preview kept and applied: ${data.name || data.themeId} (${data.themeId})\nPrevious: ${data.previousThemeId || "nocturne"} · Undo toast ${Math.round((Number(data.undoMs) || 10000) / 1000)}s`,
						data,
					);
				}
				return textResult(
					`Preview discarded: ${data?.name || data?.themeId || "theme"} (active theme unchanged)`,
					data,
				);
			}
			if (action === "delete") {
				const themeId = String(params?.themeId || params?.id || "").trim();
				if (!themeId) throw new Error("delete requires themeId");
				const data = await bridgeRequest("/delete", { body: { themeId } });
				return textResult(
					data.deleted
						? `Deleted theme: ${themeId}${data.fallbackApplied ? ` — reverted to ${data.activeThemeId}` : ""}`
						: `Theme not found: ${themeId}`,
					data,
				);
			}
			const data = await bridgeRequest("/clear-profile-nook", { body: {} });
			return textResult(
				`Cleared per-profile Nook palette override for profile "${data.activeProfileId || "active"}"; the active theme's Nook palette now applies.`,
				data,
			);
		},
	});
}

export default themeExtension;
