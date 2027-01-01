/**
 * browser — embedded Chromium browser tools for Pi Nook.
 *
 * Only registers when the main process exposes the loopback browser bridge
 * (PI_NOOK_BROWSER_URL + PI_NOOK_BROWSER_TOKEN). All actions go through high
 * level routes: navigation, compact snapshots with element refs, real input
 * events, screenshots, readable extraction, console/network buffers and tabs.
 * There is intentionally no arbitrary evaluate/script tool.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const BRIDGE_URL = (process.env.PI_NOOK_BROWSER_URL || "").trim().replace(/\/+$/, "");
const BRIDGE_TOKEN = (process.env.PI_NOOK_BROWSER_TOKEN || "").trim();
const BRIDGE_AVAILABLE = /^http:\/\/127\.0\.0\.1:\d+$/.test(BRIDGE_URL) && BRIDGE_TOKEN.length > 0;

interface BridgeRequestOptions {
	method?: "GET" | "POST";
	body?: Record<string, unknown>;
	query?: Record<string, string | number | boolean | undefined>;
	timeoutMs?: number;
}

async function bridgeRequest(path: string, options: BridgeRequestOptions = {}): Promise<any> {
	if (!BRIDGE_AVAILABLE) throw new Error("Browser bridge is not available in this session");
	const url = new URL(`${BRIDGE_URL}${path}`);
	for (const [key, value] of Object.entries(options.query || {})) {
		if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
	}
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), Math.max(1000, options.timeoutMs ?? 30_000));
	try {
		const response = await fetch(url, {
			method: options.method || (options.body ? "POST" : "GET"),
			headers: {
				Authorization: `Bearer ${BRIDGE_TOKEN}`,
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
			const message = payload?.error || `Browser bridge HTTP ${response.status}`;
			throw new Error(String(message));
		}
		return payload || {};
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") throw new Error(`Browser request timed out after ${options.timeoutMs ?? 30_000}ms`);
		throw error;
	} finally {
		clearTimeout(timeout);
	}
}


interface VisualBaseline {
	name: string;
	data: string;
	width: number;
	height: number;
	url: string;
	title: string;
	savedAt: number;
	tabId?: string;
}

const visualBaselines = new Map<string, VisualBaseline>();

function compactText(value: unknown, max = 120): string {
	const flat = String(value ?? "").replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function formatSnapshot(snapshot: any, maxChars = 8000): string {
	if (!snapshot || typeof snapshot !== "object") return "No snapshot available.";
	const lines: string[] = [];
	lines.push(`Title: ${compactText(snapshot.title || "", 160) || "(untitled)"}`);
	lines.push(`URL: ${snapshot.url || ""}`);
	if (snapshot.text) lines.push(`Text: ${compactText(snapshot.text, 1200)}`);
	const elements = Array.isArray(snapshot.elements) ? snapshot.elements : [];
	if (elements.length === 0) {
		lines.push("Interactive elements: none found");
	} else {
		lines.push(`Interactive elements (${elements.length}${snapshot.truncated ? "+" : ""}):`);
		for (const element of elements) {
			const parts = [`[${element.ref}]`, element.role || element.tag || "element"];
			if (element.name) parts.push(JSON.stringify(compactText(element.name, 80)));
			if (element.value !== undefined && element.value !== "") parts.push(`value=${JSON.stringify(compactText(element.value, 60))}`);
			if (element.type && element.type !== "text") parts.push(`type=${element.type}`);
			if (element.placeholder) parts.push(`placeholder=${JSON.stringify(compactText(element.placeholder, 50))}`);
			if (element.href) parts.push(`href=${compactText(element.href, 120)}`);
			if (element.checked !== undefined) parts.push(`checked=${element.checked}`);
			if (element.disabled) parts.push("disabled");
			lines.push(`  ${parts.join(" ")}`);
		}
	}
	let text = lines.join("\n");
	if (text.length > maxChars) text = `${text.slice(0, maxChars - 20)}\n… (truncated)`;
	return text;
}

function formatTab(tab: any): string {
	if (!tab) return "No active tab.";
	return `${tab.title || "New tab"} — ${tab.url || "about:blank"}${tab.loading ? " (loading)" : ""}`;
}

function textResult(text: string, details?: any) {
	return { content: [{ type: "text" as const, text }], ...(details ? { details } : {}) };
}

function browserExtension(pi: ExtensionAPI): void {
	if (!BRIDGE_AVAILABLE) return;

	pi.registerTool({
		name: "browser_open",
		label: "Open URL",
		description: "Open a URL in Pi Nook's embedded browser (http/https only), show the browser panel and return a compact snapshot of the page.",
		promptSnippet: "Open a URL in the embedded browser and get a compact page snapshot",
		promptGuidelines: [
			"Use browser_open to load a page before snapshot/click/type; it opens the browser panel and returns element refs.",
			"Prefer browser_extract for long readable content and browser_screenshot for visual checks.",
		],
		parameters: Type.Object({
			url: Type.String({ description: "http(s) URL to open" }),
			newTab: Type.Optional(Type.Boolean({ description: "Open in a new tab (default: navigate current tab)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/open", { body: { url: String(params?.url || ""), newTab: Boolean(params?.newTab) }, timeoutMs: 45_000 });
			const text = `Opened ${data.tab?.url || params?.url || ""}\n${formatSnapshot(data.snapshot)}`;
			return textResult(text, { tab: data.tab, snapshot: data.snapshot });
		},
	});

	pi.registerTool({
		name: "browser_search",
		label: "Web search",
		description: "Search the web with Pi Nook's configured provider chain (SearXNG, Exa, Brave, Tavily, Ollama, Firecrawl, Jina, DuckDuckGo fallback) and return normalized results.",
		promptSnippet: "Search the web with the configured Pi Nook search providers",
		promptGuidelines: [
			"Use browser_search for web discovery; when browser_open is active (Build mode), open a promising result URL, otherwise rely on search results and the read-only page inspection tools.",
			"Results include title, url, domain, snippet and the provider that answered; cite sources in answers.",
		],
		parameters: Type.Object({
			query: Type.String({ description: "Search query" }),
			limit: Type.Optional(Type.Number({ description: "Max results 1..10 (default 8)" })),
			provider: Type.Optional(Type.String({ description: "Optional specific provider id (searxng, exa, brave, tavily, ollama, firecrawl, jina, duckduckgo)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/search", {
				body: { query: String(params?.query || ""), limit: params?.limit, provider: params?.provider },
				timeoutMs: 45_000,
			});
			const results = Array.isArray(data.results) ? data.results : [];
			const lines: string[] = [];
			lines.push(`Search: ${data.query || params?.query || ""}`);
			lines.push(`Provider: ${data.provider || "none"}${data.cached ? " (cached)" : ""} · ${results.length} result${results.length === 1 ? "" : "s"} · ${data.tookMs ?? 0}ms`);
			if (results.length === 0 && Array.isArray(data.errors) && data.errors.length > 0) {
				lines.push(`Errors: ${data.errors.join("; ")}`);
			}
			results.forEach((result: any, index: number) => {
				lines.push(`${index + 1}. ${result.title}`);
				lines.push(`   ${result.url}`);
				if (result.snippet) lines.push(`   ${result.snippet}`);
			});
			return textResult(lines.join("\n"), { provider: data.provider, results, errors: data.errors || [] });
		},
	});

	pi.registerTool({
		name: "browser_snapshot",
		label: "Snapshot page",
		description: "Return a compact snapshot of the active browser tab: title, URL, page text excerpt and up to 200 interactive elements with stable refs (e1, e2, …). Interaction actions are available only in Build mode.",
		promptSnippet: "Read a compact snapshot with interactive element refs from the active browser tab",
		promptGuidelines: [
			"Take a fresh snapshot to read the active tab; when browser_click and browser_type are active (Build mode), use the latest refs because refs are reassigned on every snapshot.",
		],
		parameters: Type.Object({
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/snapshot", { query: { tabId: params?.tabId }, timeoutMs: 20_000 });
			return textResult(formatSnapshot(data.snapshot), { snapshot: data.snapshot });
		},
	});

	pi.registerTool({
		name: "browser_click",
		label: "Click element",
		description: "Click an interactive element by its snapshot ref (e1, e2, …) using real mouse events, then return the updated snapshot.",
		promptSnippet: "Click an element ref in the embedded browser with real input events",
		promptGuidelines: ["Use refs from the latest browser_snapshot/browser_open response; call browser_wait after navigation or async updates."],
		parameters: Type.Object({
			ref: Type.String({ description: "Element ref from snapshot, e.g. e3" }),
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/click", { body: { ref: String(params?.ref || ""), tabId: params?.tabId }, timeoutMs: 20_000 });
			const text = `Clicked ${params?.ref} → ${data.result?.url || ""} "${data.result?.title || ""}"` + (data.snapshot ? `\n${formatSnapshot(data.snapshot)}` : "");
			return textResult(text, data);
		},
	});

	pi.registerTool({
		name: "browser_type",
		label: "Type into element",
		description: "Focus an input/textarea/contenteditable by snapshot ref, type text with real input events, optionally clear or submit (Enter), and return the updated snapshot.",
		promptSnippet: "Type text into a browser element ref using real keyboard events",
		promptGuidelines: ["Take a snapshot first to find input refs; use submit:true to press Enter after typing."],
		parameters: Type.Object({
			ref: Type.String({ description: "Element ref from snapshot" }),
			text: Type.String({ description: "Text to type" }),
			clear: Type.Optional(Type.Boolean({ description: "Clear existing value first" })),
			submit: Type.Optional(Type.Boolean({ description: "Press Enter after typing" })),
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/type", {
				body: {
					ref: String(params?.ref || ""),
					text: String(params?.text ?? ""),
					clear: Boolean(params?.clear),
					submit: Boolean(params?.submit),
					tabId: params?.tabId,
				},
				timeoutMs: 20_000,
			});
			const text = `Typed into ${params?.ref} → ${data.result?.url || ""}` + (data.snapshot ? `\n${formatSnapshot(data.snapshot)}` : "");
			return textResult(text, data);
		},
	});

	pi.registerTool({
		name: "browser_press",
		label: "Press key",
		description: "Press a key in the active browser tab (Enter, Tab, Escape, ArrowDown/Up/Left/Right, Backspace, PageDown/Up, Home/End, Space or a single character).",
		promptSnippet: "Press a keyboard key in the embedded browser",
		promptGuidelines: ["Use browser_press for Enter/Tab/Escape/arrows rather than typing literal key names."],
		parameters: Type.Object({
			key: Type.String({ description: "Key name, e.g. Enter, Tab, Escape, ArrowDown" }),
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/press", { body: { key: String(params?.key || ""), tabId: params?.tabId }, timeoutMs: 15_000 });
			const text = `Pressed ${params?.key} → ${data.result?.url || ""}` + (data.snapshot ? `\n${formatSnapshot(data.snapshot)}` : "");
			return textResult(text, data);
		},
	});

	pi.registerTool({
		name: "browser_scroll",
		label: "Scroll page",
		description: "Scroll the active browser tab with mouse wheel events: direction up/down/left/right (default down) and amount in pixels (default 600).",
		promptSnippet: "Scroll the embedded browser page with mouse wheel events",
		promptGuidelines: ["Use browser_scroll then browser_snapshot to reach content below the fold."],
		parameters: Type.Object({
			direction: Type.Optional(Type.String({ description: "up | down | left | right" })),
			amount: Type.Optional(Type.Number({ description: "Pixels (default 600)" })),
			deltaX: Type.Optional(Type.Number({ description: "Explicit horizontal delta" })),
			deltaY: Type.Optional(Type.Number({ description: "Explicit vertical delta" })),
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/scroll", {
				body: {
					direction: params?.direction,
					amount: params?.amount,
					deltaX: params?.deltaX,
					deltaY: params?.deltaY,
					tabId: params?.tabId,
				},
				timeoutMs: 15_000,
			});
			const r = data.result || {};
			return textResult(`Scrolled dx=${r.deltaX ?? 0} dy=${r.deltaY ?? 0} · ${r.url || ""}`, data);
		},
	});

	pi.registerTool({
		name: "browser_wait",
		label: "Wait",
		description: "Wait for a CSS selector or page text to appear (polling), or simply sleep for ms when no selector/text is given.",
		promptSnippet: "Wait for a selector, text or a short delay in the embedded browser",
		promptGuidelines: ["After clicking a link/button that navigates, call browser_wait with selector or text before taking a snapshot."],
		parameters: Type.Object({
			selector: Type.Optional(Type.String({ description: "CSS selector to wait for" })),
			text: Type.Optional(Type.String({ description: "Text to wait for in the page body" })),
			ms: Type.Optional(Type.Number({ description: "Plain delay in ms if no selector/text" })),
			timeoutMs: Type.Optional(Type.Number({ description: "Max wait ms (default 8000)" })),
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/wait", {
				body: {
					selector: params?.selector,
					text: params?.text,
					ms: params?.ms,
					timeoutMs: params?.timeoutMs,
					tabId: params?.tabId,
				},
				timeoutMs: 25_000,
			});
			const r = data.result || {};
			return textResult(`Wait ${r.matched ? "matched" : "timed out"} after ${r.waitedMs ?? 0}ms · ${r.title || ""} — ${r.url || ""}`, data);
		},
	});

	pi.registerTool({
		name: "browser_screenshot",
		label: "Screenshot",
		description: "Capture a PNG screenshot of the active browser tab (opens/shows the browser panel) and return it as an image for visual inspection / Vision QA.",
		promptSnippet: "Capture a PNG screenshot of the embedded browser page",
		promptGuidelines: ["Use browser_screenshot together with browser_console and browser_network for visual + functional QA."],
		parameters: Type.Object({
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/screenshot", { body: { tabId: params?.tabId }, timeoutMs: 30_000 });
			const text = `Screenshot ${data.width}x${data.height} · ${data.title || ""} — ${data.url || ""}`;
			return {
				content: [
					{ type: "text" as const, text },
					...(data.data ? [{ type: "image" as const, data: String(data.data), mimeType: "image/png" }] : []),
				],
				details: { tabId: data.tabId, url: data.url, title: data.title, width: data.width, height: data.height },
			};
		},
	});


	pi.registerTool({
		name: "browser_visual_diff",
		label: "Visual diff",
		description:
			"Vision QA pixel diff between browser screenshots. Actions: save (capture a named baseline of the active tab), compare (capture the current tab and diff it against a saved baseline; returns changed pixels/percent, mean delta, bounding box, and a diff PNG image), list baselines, clear (one name or all). Baselines are session-scoped in memory (max 8, oldest evicted); compare requires identical screenshot dimensions.",
		promptSnippet: "Save/compare browser screenshot baselines with Vision QA pixel diff",
		promptGuidelines: [
			"Use browser_visual_diff save before an interaction and compare afterwards to verify visual changes objectively; combine with browser_console/browser_network for functional QA.",
			"Diff images highlight changed pixels in rose on a dimmed background; a 0% diff means the screenshots are pixel-identical within the threshold.",
		],
		parameters: Type.Object({
			action: Type.Union(
				[Type.Literal("save"), Type.Literal("compare"), Type.Literal("list"), Type.Literal("clear")],
				{ description: "save | compare | list | clear" },
			),
			name: Type.Optional(Type.String({ description: "Baseline name (default: default)" })),
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
			threshold: Type.Optional(Type.Number({ description: "Per-pixel channel-delta threshold for compare (0-1020, default 24)" })),
			includeImage: Type.Optional(Type.Boolean({ description: "Include the diff PNG in compare output (default true)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const action = String(params?.action || "").trim().toLowerCase();
			const name = String(params?.name || "default").trim().slice(0, 80) || "default";
			if (action === "save") {
				const shot = await bridgeRequest("/screenshot", { body: { tabId: params?.tabId }, timeoutMs: 30_000 });
				if (!shot?.data) throw new Error("Browser bridge returned no screenshot data");
				if (visualBaselines.size >= 8 && !visualBaselines.has(name)) {
					const oldest = visualBaselines.keys().next().value;
					if (oldest !== undefined) visualBaselines.delete(oldest);
				}
				const baseline: VisualBaseline = {
					name,
					data: String(shot.data),
					width: Number(shot.width) || 0,
					height: Number(shot.height) || 0,
					url: String(shot.url || ""),
					title: String(shot.title || ""),
					savedAt: Date.now(),
					...(shot.tabId ? { tabId: String(shot.tabId) } : {}),
				};
				visualBaselines.set(name, baseline);
				return textResult(`Saved Vision baseline "${name}" · ${baseline.width}x${baseline.height} · ${baseline.url || baseline.title || "current tab"} · ${visualBaselines.size}/8 baselines`, {
					action,
					name,
					width: baseline.width,
					height: baseline.height,
					url: baseline.url,
					count: visualBaselines.size,
				});
			}
			if (action === "compare") {
				const baseline = visualBaselines.get(name);
				if (!baseline) throw new Error(`No Vision baseline named "${name}". Save one first with action save.`);
				const shot = await bridgeRequest("/screenshot", { body: { tabId: params?.tabId }, timeoutMs: 30_000 });
				if (!shot?.data) throw new Error("Browser bridge returned no screenshot data");
				const includeImage = params?.includeImage !== false;
				const diff = await bridgeRequest("/vision/diff", {
					body: {
						beforePngBase64: baseline.data,
						afterPngBase64: String(shot.data),
						threshold: params?.threshold ?? 24,
						includeDiffImage: includeImage,
					},
					timeoutMs: 30_000,
				});
				if (diff?.ok === false) throw new Error(String(diff.error || "Vision diff failed"));
				const bbox = diff.bbox ? ` · bbox ${diff.bbox.x},${diff.bbox.y} ${diff.bbox.width}x${diff.bbox.height}` : "";
				const text = `Vision diff "${name}": ${diff.changedPercent}% pixels changed (${diff.changedPixels}/${diff.totalPixels}) · mean delta ${diff.meanDelta} · ${diff.width}x${diff.height}${bbox} · ${baseline.url || "baseline"} → ${shot.url || "current"}`;
				return {
					content: [
						{ type: "text" as const, text },
						...(includeImage && diff.diffPngBase64 ? [{ type: "image" as const, data: String(diff.diffPngBase64), mimeType: "image/png" }] : []),
					],
					details: {
						action,
						name,
						changedPixels: diff.changedPixels,
						totalPixels: diff.totalPixels,
						changedPercent: diff.changedPercent,
						meanDelta: diff.meanDelta,
						bbox: diff.bbox ?? null,
						width: diff.width,
						height: diff.height,
						baselineUrl: baseline.url,
						currentUrl: shot.url,
					},
				};
			}
			if (action === "list") {
				if (visualBaselines.size === 0) return textResult("No Vision baselines saved in this session.", { action, count: 0, baselines: [] });
				const lines = [...visualBaselines.values()].map((item) => `- ${item.name} · ${item.width}x${item.height} · ${item.url || item.title || "untitled"} · saved ${new Date(item.savedAt).toISOString()}`);
				return textResult(`Vision baselines (${visualBaselines.size}):\n${lines.join("\n")}`, {
					action,
					count: visualBaselines.size,
					baselines: [...visualBaselines.values()].map((item) => ({ name: item.name, width: item.width, height: item.height, url: item.url, savedAt: item.savedAt })),
				});
			}
			if (action === "clear") {
				const cleared = params?.name ? (visualBaselines.delete(name) ? 1 : 0) : visualBaselines.size;
				if (!params?.name) visualBaselines.clear();
				return textResult(cleared > 0 ? `Cleared ${cleared} Vision baseline${cleared === 1 ? "" : "s"}.` : `No Vision baseline named "${name}".`, { action, cleared });
			}
			throw new Error(`Unknown browser_visual_diff action: ${action || "(empty)"}. Use save|compare|list|clear.`);
		},
	});

	pi.registerTool({
		name: "browser_extract",
		label: "Extract readable",
		description: "Extract the active page's main content as clean markdown using Readability + Turndown (title, excerpt, links, markdown).",
		promptSnippet: "Extract the active browser page as clean readable markdown",
		promptGuidelines: ["Use browser_extract when you need to read an article/page as text instead of a snapshot."],
		parameters: Type.Object({
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
			maxChars: Type.Optional(Type.Number({ description: "Max markdown chars (default 24000)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/extract", {
				body: { tabId: params?.tabId, maxChars: params?.maxChars },
				timeoutMs: 25_000,
			});
			const lines: string[] = [];
			lines.push(`Title: ${data.title || ""}`);
			lines.push(`URL: ${data.url || ""}`);
			if (data.byline) lines.push(`Byline: ${data.byline}`);
			if (data.excerpt) lines.push(`Excerpt: ${data.excerpt}`);
			lines.push("");
			lines.push(String(data.markdown || data.text || "").slice(0, Math.max(2000, Math.min(200_000, Number(params?.maxChars) || 24_000))));
			if (data.truncated) lines.push("\n… (truncated)");
			return textResult(lines.join("\n"), {
				title: data.title,
				url: data.url,
				truncated: data.truncated,
				links: Array.isArray(data.links) ? data.links.slice(0, 20) : [],
			});
		},
	});

	pi.registerTool({
		name: "browser_console",
		label: "Console log",
		description: "Read the ring buffer of console messages/errors from the active browser tab (up to 500 entries).",
		promptSnippet: "Read console messages and errors from the embedded browser tab",
		promptGuidelines: ["Use browser_console to read console messages and errors on the active tab; combine with browser_network and browser_screenshot for inspection and Vision QA."],
		parameters: Type.Object({
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
			level: Type.Optional(Type.String({ description: "Filter by level: error, warning, log, info…" })),
			limit: Type.Optional(Type.Number({ description: "Max entries (default 100)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/console", {
				query: { tabId: params?.tabId, level: params?.level, limit: params?.limit },
				timeoutMs: 15_000,
			});
			const entries = Array.isArray(data.entries) ? data.entries : [];
			const text = entries.length
				? entries.map((entry: any) => `[${entry.level}] ${entry.text}${entry.url ? ` (${entry.url})` : ""}`).join("\n")
				: "No console entries.";
			return textResult(text, { entries });
		},
	});

	pi.registerTool({
		name: "browser_network",
		label: "Network log",
		description: "Read the ring buffer of network requests/responses for the active browser tab (method, url, status, mime, errors; up to 200 entries).",
		promptSnippet: "Read network requests and failures from the embedded browser tab",
		promptGuidelines: ["Use browser_network to diagnose failed requests or verify API calls made by the page."],
		parameters: Type.Object({
			tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
			filter: Type.Optional(Type.String({ description: "Substring to match in URL or method" })),
			limit: Type.Optional(Type.Number({ description: "Max entries (default 100)" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const data = await bridgeRequest("/network", {
				query: { tabId: params?.tabId, filter: params?.filter, limit: params?.limit },
				timeoutMs: 15_000,
			});
			const entries = Array.isArray(data.entries) ? data.entries : [];
			const text = entries.length
				? entries
						.map((entry: any) => {
							const status = entry.status != null ? String(entry.status) : entry.error ? `ERR ${entry.error}` : "pending";
							const duration = entry.endedAt && entry.startedAt ? ` ${Math.max(0, entry.endedAt - entry.startedAt)}ms` : "";
							return `${entry.method} ${entry.url} → ${status}${entry.mimeType ? ` ${entry.mimeType}` : ""}${duration}`;
						})
						.join("\n")
				: "No network requests.";
			return textResult(text, { entries });
		},
	});

	pi.registerTool({
		name: "browser_tabs",
		label: "Browser tabs",
		description: "List browser tabs, or create/activate/close tabs (action list|new|activate|close).",
		promptSnippet: "List and manage tabs in the embedded browser",
		promptGuidelines: ["Use browser_tabs to list open tabs; creating, activating or closing tabs is available in Build mode."],
		parameters: Type.Object({
			action: Type.Optional(Type.String({ description: "list (default) | new | activate | close" })),
			tabId: Type.Optional(Type.String({ description: "Tab id for activate/close" })),
			url: Type.Optional(Type.String({ description: "URL for action new" })),
		}),
		defaultActive: true,
		executionMode: "sequential",
		async execute(_toolCallId: string, params: any) {
			const action = String(params?.action || "list").toLowerCase();
			if (action === "new") {
				const data = await bridgeRequest("/tab/new", { body: { url: params?.url ? String(params.url) : undefined, activate: true }, timeoutMs: 30_000 });
				return textResult(`Opened tab ${data.tab?.id || ""} — ${formatTab(data.tab)}`, data);
			}
			if (action === "activate") {
				const data = await bridgeRequest("/tab/activate", { body: { tabId: String(params?.tabId || "") }, timeoutMs: 15_000 });
				return textResult(`Activated ${formatTab(data.tab)}`, data);
			}
			if (action === "close") {
				const data = await bridgeRequest("/tab/close", { body: { tabId: String(params?.tabId || "") }, timeoutMs: 15_000 });
				const state = await bridgeRequest("/state", { timeoutMs: 10_000 });
				const tabs = Array.isArray(state.state?.tabs) ? state.state.tabs : [];
				return textResult(`Closed tab ${params?.tabId || ""}. Open tabs: ${tabs.length}`, data);
			}
			const data = await bridgeRequest("/tabs", { timeoutMs: 10_000 });
			const tabs = Array.isArray(data.tabs) ? data.tabs : [];
			const text = tabs.length
				? tabs.map((tab: any) => `${tab.isActive ? "*" : " "} ${tab.id} · ${tab.title || "New tab"} — ${tab.url || "about:blank"}${tab.loading ? " (loading)" : ""}`).join("\n")
				: "No browser tabs.";
			return textResult(text, { tabs });
		},
	});

	for (const [name, label, path, description, snippet] of [
		["browser_back", "Back", "/back", "Go back in the active browser tab's history.", "Navigate back in the embedded browser"],
		["browser_forward", "Forward", "/forward", "Go forward in the active browser tab's history.", "Navigate forward in the embedded browser"],
		["browser_reload", "Reload", "/reload", "Reload the active browser tab.", "Reload the embedded browser page"],
	] as const) {
		pi.registerTool({
			name,
			label,
			description,
			promptSnippet: snippet,
			promptGuidelines: ["After back/forward/reload, wait or snapshot before reading the page."],
			parameters: Type.Object({
				tabId: Type.Optional(Type.String({ description: "Tab id (default: active tab)" })),
			}),
			defaultActive: true,
			executionMode: "sequential",
			async execute(_toolCallId: string, params: any) {
				const data = await bridgeRequest(path, { body: { tabId: params?.tabId }, timeoutMs: 20_000 });
				return textResult(`${label}: ${formatTab(data.tab)}`, data);
			},
		});
	}
}

export default browserExtension;
