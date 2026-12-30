import type { CompactionSettingsResult, ModelInfo, SessionStats, UIMessage } from "../types";

export interface ContextMeter {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
  estimated: boolean;
  available: boolean;
}

export interface ContextBudget {
  window: number;
  limit: number;
  reserveTokens: number;
  autoCompaction: boolean;
  hasSettings: boolean;
  modelKey: string | null;
}

const ESTIMATED_IMAGE_CHARS = 4800;

function estimateContentChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") chars += block.text.length;
    else if (block.type === "thinking" && typeof block.thinking === "string") chars += block.thinking.length;
    else if (block.type === "toolCall") {
      chars += String(block.name || "").length;
      try {
        chars += JSON.stringify(block.arguments ?? {}).length;
      } catch {
        // ignore unserializable arguments
      }
    } else if (block.type === "image") chars += ESTIMATED_IMAGE_CHARS;
  }
  return chars;
}

/** Mirrors Pi's own chars/4 context estimate, used only when provider usage is unavailable. */
export function estimateMessageTokens(messages: UIMessage[]): number {
  let chars = 0;
  for (const message of messages) {
    chars += estimateContentChars(message.content);
    if (typeof message.summary === "string") chars += message.summary.length;
    if (typeof message.output === "string") chars += message.output.length;
  }
  return Math.ceil(chars / 4);
}

export function effectiveContextBudget(
  model: ModelInfo | null | undefined,
  settings: CompactionSettingsResult | null | undefined,
  windowOverride?: number,
): ContextBudget {
  const window = Math.max(0, Number(model?.contextWindow || settings?.contextWindow || windowOverride || 0));
  const modelKey = model?.provider && model?.id ? `${model.provider}/${model.id}` : settings?.modelKey || null;
  const matchesModel = Boolean(
    settings &&
      settings.limit > 0 &&
      (!modelKey || !settings.modelKey || settings.modelKey === modelKey),
  );
  if (matchesModel && settings) {
    return {
      window,
      limit: Math.max(0, settings.limit),
      reserveTokens: settings.reserveTokens,
      autoCompaction: settings.enabled,
      hasSettings: true,
      modelKey,
    };
  }
  return {
    window,
    limit: window,
    reserveTokens: 0,
    autoCompaction: settings?.enabled ?? true,
    hasSettings: false,
    modelKey,
  };
}

/**
 * Resolve the context meter shown in the ring and Context panel.
 * Provider-backed usage always wins; after compaction or before the first
 * response Pi reports `tokens: null`, so we show a clearly labelled estimate
 * from the projected messages instead of a stuck dash.
 */
export function computeContextMeter(
  stats: SessionStats | null | undefined,
  messages: UIMessage[],
  model: ModelInfo | null | undefined,
): ContextMeter {
  const usage = stats?.contextUsage;
  const contextWindow = usage?.contextWindow || model?.contextWindow || 0;
  if (!contextWindow || contextWindow <= 0) {
    return { tokens: usage?.tokens ?? null, contextWindow: 0, percent: usage?.percent ?? null, estimated: false, available: false };
  }
  if (usage && typeof usage.tokens === "number" && Number.isFinite(usage.tokens)) {
    const percent = typeof usage.percent === "number" ? usage.percent : (usage.tokens / contextWindow) * 100;
    return { tokens: usage.tokens, contextWindow, percent, estimated: false, available: true };
  }
  const tokens = estimateMessageTokens(messages);
  return {
    tokens,
    contextWindow,
    percent: (tokens / contextWindow) * 100,
    estimated: true,
    available: true,
  };
}
