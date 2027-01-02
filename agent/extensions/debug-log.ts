/**
 * debug-log — verbose diagnostics for mode awareness, prompt sections, tools,
 * session tree, compaction and the real provider payload. Opt-in via
 * PI_NOOK_VERBOSE_LOG=1 (or settings.json verboseLog: true).
 */
import { clipText, isVerboseEnabled, redactValue, safeJson, shortHash, summarizeText, vlog, vlogPayload } from "./ui/verbose-log.ts";
import { getRuntimeState, renderRuntimeStateBlock } from "./ui/runtime-state.ts";
import { redactSecretText } from "./ui/secret-redaction.ts";

const MAX_PAYLOAD_MESSAGES = 80;

function safeCall<T>(fn: () => T, fallback: T): T {
	try {
		return fn();
	} catch {
		return fallback;
	}
}

function safeName(value: any): string {
	return typeof value === "string" ? value : "";
}

function toolNames(pi: any): { active: string[]; all: string[]; hidden: string[] } {
	const allRaw = safeCall(() => pi?.getAllTools?.() || [], []);
	const all = Array.isArray(allRaw) ? allRaw.map((tool: any) => safeName(tool?.name)).filter(Boolean) : [];
	const activeRaw = safeCall(() => pi?.getActiveTools?.() || [], []);
	const active = Array.isArray(activeRaw) ? activeRaw.map(String) : [];
	const activeSet = new Set(active);
	const hidden = all.filter((name: string) => !activeSet.has(name));
	return { active, all, hidden };
}

function modelInfo(ctx: any): Record<string, unknown> {
	const model = ctx?.model;
	if (!model) return { model: null };
	return {
		provider: safeName(model.provider),
		id: safeName(model.id),
		name: safeName(model.name),
		api: safeName(model.api),
		reasoning: Boolean(model.reasoning),
		input: Array.isArray(model.input) ? model.input : undefined,
		contextWindow: typeof model.contextWindow === "number" ? model.contextWindow : undefined,
		maxTokens: typeof model.maxTokens === "number" ? model.maxTokens : undefined,
		capabilities: safeCall(() => ctx?.modelRegistry?.getCapabilities?.(model) ?? undefined, undefined),
	};
}

function sessionInfo(ctx: any): Record<string, unknown> {
	const sm = ctx?.sessionManager;
	if (!sm) return { session: null };
	const branch = safeCall(() => sm.getBranch?.() || [], []);
	const entries = Array.isArray(branch) ? branch : [];
	const typeCounts: Record<string, number> = {};
	let last: any = null;
	for (const entry of entries) {
		const key = `${entry?.type || "unknown"}${entry?.customType ? `:${entry.customType}` : ""}`;
		typeCounts[key] = (typeCounts[key] || 0) + 1;
		last = entry;
	}
	return {
		sessionId: safeCall(() => sm.getSessionId?.() ?? sm.getSessionFile?.() ?? null, null),
		sessionFile: safeCall(() => sm.getSessionFile?.() ?? null, null),
		cwd: safeCall(() => ctx?.cwd ?? sm.getCwd?.() ?? null, null),
		branchEntries: entries.length,
		typeCounts,
		lastEntry: last
			? {
					id: last.id,
					parentId: last.parentId ?? null,
					type: last.type,
					customType: last.customType,
				}
			: null,
	};
}

function sectionSummaries(options: any): Record<string, unknown> {
	const sections = options?.sections && typeof options.sections === "object" ? options.sections : {};
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(sections)) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		out[key] = summarizeText(text, 160);
	}
	return out;
}

function guidelinesSummary(guidelines: any): Record<string, unknown> {
	if (!guidelines || typeof guidelines !== "object") return {};
	const out: Record<string, unknown> = {};
	for (const [tool, value] of Object.entries(guidelines)) {
		if (Array.isArray(value)) out[tool] = { count: value.length, chars: value.join("\n").length };
	}
	return out;
}

function runtimeStateData(ctx: any): Record<string, unknown> {
	const state = getRuntimeState();
	const block = renderRuntimeStateBlock();
	return {
		state,
		blockChars: block.length,
		blockSha1: shortHash(block),
		// Exact authoritative runtime lines (small, no secrets).
		block: clipText(block, 2400),
		model: modelInfo(ctx),
	};
}

function systemMessagesFromPayload(payload: any): Array<{ role: string; chars: number; sha1: string; text: string }> {
	const out: Array<{ role: string; chars: number; sha1: string; text: string }> = [];
	const push = (role: string, value: any) => {
		const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
		if (!text) return;
		out.push({ role, chars: text.length, sha1: shortHash(text), text: clipText(text, 2600) });
	};
	if (payload?.system) push("system", payload.system);
	if (payload?.systemInstruction) push("systemInstruction", payload.systemInstruction);
	if (Array.isArray(payload?.messages)) {
		for (const message of payload.messages) {
			if (!message || typeof message !== "object") continue;
			const role = String(message.role || "");
			if (role === "system" || role === "developer") push(role, message.content);
		}
	}
	if (Array.isArray(payload?.contents)) {
		for (const content of payload.contents) {
			if (content?.role === "system") push("contents.system", content.parts ?? content);
		}
	}
	return out;
}

function messageSummary(message: any): Record<string, unknown> {
	const role = String(message?.role || message?.type || "unknown");
	const content = message?.content ?? message?.parts ?? message?.text;
	let kind = typeof content;
	let chars = 0;
	let hash = "";
	let preview = "";
	if (typeof content === "string") {
		chars = content.length;
		hash = shortHash(content);
		preview = redactSecretText(content, "***").slice(0, 220);
	} else if (Array.isArray(content)) {
		kind = "blocks";
		const pieces: string[] = [];
		for (const block of content) {
			if (!block || typeof block !== "object") {
				pieces.push(String(block));
				continue;
			}
			if (typeof block.text === "string") pieces.push(block.text);
			else if (typeof block.thinking === "string") pieces.push(block.thinking);
			else if (block.type === "image") pieces.push("[image]");
			else if (block.type === "tool_use") pieces.push(`[tool_use:${block.name}] ${JSON.stringify(block.input ?? {})}`);
			else if (block.type === "tool_result") pieces.push(`[tool_result] ${JSON.stringify(block.content ?? "")}`);
			else pieces.push(`[${block.type || "block"}]`);
		}
		const joined = pieces.join("\n");
		chars = joined.length;
		hash = shortHash(joined);
		preview = redactSecretText(joined, "***").slice(0, 220);
	} else if (content && typeof content === "object") {
		kind = "object";
		const joined = JSON.stringify(content);
		chars = joined.length;
		hash = shortHash(joined);
		preview = redactSecretText(joined, "***").slice(0, 220);
	}
	return { role, kind, chars, sha1: hash, preview, toolCallId: message?.tool_call_id ?? message?.toolCallId, name: message?.name };
}

function payloadSummary(payload: any): Record<string, unknown> {
	const messages = Array.isArray(payload?.messages)
		? payload.messages
		: Array.isArray(payload?.contents)
			? payload.contents
			: Array.isArray(payload?.input)
				? payload.input
				: [];
	const summaries = messages.slice(-MAX_PAYLOAD_MESSAGES).map(messageSummary);
	const tools = Array.isArray(payload?.tools)
		? payload.tools.map((tool: any) => safeName(tool?.name || tool?.function?.name)).filter(Boolean)
		: undefined;
	const userMessages = summaries.filter((item) => item.role === "user");
	const rawPayload = JSON.stringify(payload ?? {});
	const modeReminderMatch = /<!--\s*pi-nook:mode:start\s*-->[\s\S]*?<!--\s*pi-nook:mode:end\s*-->/.exec(rawPayload);
	return {
		modeReminderPresent: Boolean(modeReminderMatch),
		modeReminder: modeReminderMatch ? clipText(modeReminderMatch[0], 1400) : null,
		payloadKeys: payload && typeof payload === "object" ? Object.keys(payload) : [],
		model: payload?.model,
		stream: payload?.stream,
		max_tokens: payload?.max_tokens ?? payload?.max_output_tokens ?? payload?.maxTokens,
		temperature: payload?.temperature,
		payloadChars: JSON.stringify(payload ?? {}).length,
		payloadSha1: shortHash(payload),
		messageCount: messages.length,
		roles: summaries.map((item) => `${item.role}(${item.chars})`).join(","),
		systemMessages: systemMessagesFromPayload(payload),
		toolsCount: tools?.length,
		toolNames: tools?.slice(0, 80),
		lastUser: userMessages.length > 0 ? userMessages[userMessages.length - 1] : null,
		tailMessages: summaries.slice(-6),
	};
}

export default function debugLogExtension(pi: any): void {
	if (isVerboseEnabled()) vlog("extension_loaded", { extension: "debug-log", runtime: getRuntimeState() });

	pi.on("session_start", async (event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		vlog("session_start", {
			reason: event?.reason,
			previousSessionFile: event?.previousSessionFile ?? null,
			...sessionInfo(ctx),
			...runtimeStateData(ctx),
			tools: toolNames(pi),
		});
	});

	pi.on("session_tree", async (event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		vlog("session_tree", {
			newLeafId: event?.newLeafId ?? null,
			oldLeafId: event?.oldLeafId ?? null,
			summaryEntry: Boolean(event?.summaryEntry),
			fromExtension: Boolean(event?.fromExtension),
			...sessionInfo(ctx),
			...runtimeStateData(ctx),
		});
	});

	pi.on("session_shutdown", async (event: any) => {
		if (!isVerboseEnabled()) return;
		vlog("session_shutdown", {
			reason: event?.reason,
			targetSessionFile: event?.targetSessionFile ?? null,
			runtime: getRuntimeState(),
		});
	});

	pi.on("model_select", async (event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		vlog("model_select", {
			source: event?.source,
			model: modelInfo(ctx),
		});
	});

	pi.on("before_agent_start", async (event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		const options = event?.systemPromptOptions || {};
		const systemPrompt = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
		const runtimeBlock = renderRuntimeStateBlock();
		const appendText = String(options.appendSystemPrompt ?? "");
		const contextFiles = Array.isArray(options.contextFiles)
			? options.contextFiles.map((file: any) => ({
					path: file?.path ?? file?.filename,
					chars: typeof file?.content === "string" ? file.content.length : 0,
					sha1: typeof file?.content === "string" ? shortHash(file.content) : "",
				}))
			: [];
		vlog("before_agent_start", {
			messageType: event?.messageType,
			promptChars: typeof event?.prompt === "string" ? event.prompt.length : 0,
			promptSha1: typeof event?.prompt === "string" ? shortHash(event.prompt) : "",
			promptPreview: typeof event?.prompt === "string" ? event.prompt.slice(0, 240) : "",
			systemPromptChars: systemPrompt.length,
			systemPromptSha1: shortHash(systemPrompt),
			systemPromptTail: systemPrompt.slice(-900),
			customPrompt: summarizeText(options.customPrompt ?? ""),
			forceSystemPrompt: options.forceSystemPrompt ? summarizeText(options.forceSystemPrompt) : null,
			sections: sectionSummaries(options),
			appendSystemPrompt: summarizeText(appendText),
			appendHasRuntimeState: appendText.includes("pi-nook:runtime-state:start"),
			runtimeBlockChars: runtimeBlock.length,
			runtimeBlockSha1: shortHash(runtimeBlock),
			runtimeBlock: clipText(runtimeBlock, 2200),
			selectedTools: Array.isArray(options.selectedTools) ? options.selectedTools : undefined,
			hiddenTools: Array.isArray(options.hiddenTools) ? options.hiddenTools : undefined,
			tools: toolNames(pi),
			toolSnippets: Object.keys(options.toolSnippets || {}).length,
			toolGuidelines: guidelinesSummary(options.toolGuidelines),
			promptGuidelinesCount: Array.isArray(options.promptGuidelines) ? options.promptGuidelines.length : 0,
			contextFiles,
			skills: Array.isArray(options.skills) ? options.skills.length : 0,
			runtime: getRuntimeState(),
			model: modelInfo(ctx),
			session: sessionInfo(ctx),
		});
	});

	pi.on("agent_start", async (_event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		vlog("agent_start", { ...runtimeStateData(ctx), tools: toolNames(pi) });
	});

	pi.on("agent_end", async (event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		const messages = Array.isArray(event?.messages) ? event.messages : [];
		vlog("agent_end", {
			messages: messages.length,
			messageRoles: messages.map((message: any) => String(message?.role || "unknown")),
			runtime: getRuntimeState(),
			model: modelInfo(ctx),
		});
	});

	pi.on("agent_settled", async (event: any) => {
		if (!isVerboseEnabled()) return;
		vlog("agent_settled", { aborted: Boolean(event?.aborted), runtime: getRuntimeState() });
	});

	pi.on("tool_call", async (event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		const input = event?.input;
		const inputKeys = input && typeof input === "object" ? Object.keys(input) : [];
		vlog("tool_call", {
			toolName: event?.toolName,
			toolCallId: event?.toolCallId,
			parentToolCallId: event?.parentToolCallId,
			inputKeys,
			input: clipText(safeJson(redactValue(input ?? {})), 1200),
			runtime: getRuntimeState(),
			tools: toolNames(pi),
			model: modelInfo(ctx),
		});
	});

	pi.on("tool_result", async (event: any) => {
		if (!isVerboseEnabled()) return;
		const result = event?.content ?? event?.result ?? event?.output;
		const text = typeof result === "string" ? result : JSON.stringify(result ?? "");
		vlog("tool_result", {
			toolName: event?.toolName,
			toolCallId: event?.toolCallId,
			isError: Boolean(event?.isError || event?.details?.isError),
			result: summarizeText(text, 200),
		});
	});

	pi.on("session_before_compact", async (event: any) => {
		if (!isVerboseEnabled()) return;
		vlog("session_before_compact", {
			reason: event?.reason,
			willRetry: Boolean(event?.willRetry),
			branchEntries: Array.isArray(event?.branchEntries) ? event.branchEntries.length : undefined,
			tokensBefore: event?.preparation?.tokensBefore,
			firstKeptEntryId: event?.preparation?.firstKeptEntryId,
			customInstructionsChars: typeof event?.customInstructions === "string" ? event.customInstructions.length : 0,
		});
	});

	pi.on("session_compact", async (event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		const entry = event?.compactionEntry;
		vlog("session_compact", {
			reason: event?.reason,
			willRetry: Boolean(event?.willRetry),
			fromExtension: Boolean(event?.fromExtension),
			tokensBefore: entry?.tokensBefore,
			summaryChars: typeof entry?.summary === "string" ? entry.summary.length : undefined,
			summarySha1: typeof entry?.summary === "string" ? shortHash(entry.summary) : undefined,
			...sessionInfo(ctx),
		});
	});

	pi.on("session_compact_failed", async (event: any) => {
		if (!isVerboseEnabled()) return;
		vlog("session_compact_failed", {
			reason: event?.reason,
			willRetry: Boolean(event?.willRetry),
			aborted: Boolean(event?.aborted),
			fromExtension: Boolean(event?.fromExtension),
			errorMessage: event?.errorMessage,
		});
	});

	pi.on("before_provider_request", async (event: any, ctx: any) => {
		if (!isVerboseEnabled()) return;
		try {
			vlog("provider_request", {
				runtime: getRuntimeState(),
				model: modelInfo(ctx),
				...payloadSummary(event?.payload),
			});
			const full = String(process.env.PI_NOOK_VERBOSE_PAYLOAD || "").trim().toLowerCase();
			if (full === "1" || full === "true" || full === "full") {
				vlogPayload("provider_request_payload", {
					runtime: getRuntimeState(),
					model: modelInfo(ctx),
					payload: event?.payload,
				});
			}
		} catch {
			// never break provider requests
		}
	});

	pi.on("after_provider_response", async (event: any) => {
		if (!isVerboseEnabled()) return;
		vlog("provider_response", {
			status: event?.status,
			headers: event?.headers,
		});
	});
}
