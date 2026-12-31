/**
 * Context Breakdown — pure, deterministic calculator for Pi Nook.
 *
 * Zero Node / Electron / React imports so it can be bundled anywhere
 * (renderer, Electron main, unit evals). Token estimates mirror Pi's own
 * chars/4 heuristic (`estimateTokens` in @earendil-works/pi-coding-agent)
 * and are reconciled against Pi's reported context usage when available.
 *
 * Budget model:
 *   contextWindow = usedTokens + freeTokens + autocompactBuffer   (normally)
 *
 * - `usedTokens` is the sum of the category buckets (system, tools, memory,
 *   messages, tool_outputs, attachments, optional other/residual).
 * - `autocompactBuffer` is the reserve kept before auto-compaction triggers
 *   (Pi's `compaction.reserveTokens`, default 16384; 0 when auto-compaction
 *   is disabled). Compaction triggers when usedTokens > contextWindow - buffer.
 * - `freeTokens` is genuinely usable free space before that threshold:
 *   max(0, contextWindow - autocompactBuffer - usedTokens). It never includes
 *   the reserved buffer and is never double-counted in usedTokens.
 * - If usage exceeds the compaction limit (auto-compaction disabled/pending),
 *   freeTokens is 0 and usedTokens + autocompactBuffer may exceed the window;
 *   the buffer is a threshold reservation, not extra capacity.
 *
 * Percentages are relative to `contextWindow` and rounded to 0.1% for display
 * convenience; bar widths in the UI use exact token ratios so rounding never
 * changes the visible composition. Bucket percentages + freePercent +
 * autocompactBufferPercent therefore sum to ~100% (within 0.2% rounding).
 *
 * Reconciliation:
 * - Exact Pi usage provided (`usedTokens` or non-estimated `usage.tokens`):
 *   raw bucket estimates are reconciled to the exact total. If raw > actual,
 *   buckets are scaled proportionally down; if raw < actual, the difference is
 *   added to the `other` residual bucket. The result is `mixed` when any bucket
 *   estimate remains (actual total + estimated distribution), or `actual` when
 *   no estimated distribution exists.
 * - No exact usage: buckets keep their raw estimates and source is `estimated`.
 */

export type ContextBreakdownSource = "actual" | "estimated" | "mixed";

export type ContextBucketId =
  | "system"
  | "tools"
  | "memory"
  | "messages"
  | "tool_outputs"
  | "attachments"
  | "other";

export interface ContextBucketMeta {
  id: ContextBucketId;
  label: string;
  color: string;
  description: string;
}

export const CORE_CONTEXT_BUCKET_IDS: readonly ContextBucketId[] = [
  "system",
  "tools",
  "memory",
  "messages",
  "tool_outputs",
  "attachments",
];

export const CONTEXT_BUCKET_IDS: readonly ContextBucketId[] = [
  ...CORE_CONTEXT_BUCKET_IDS,
  "other",
];

export const CONTEXT_BUCKET_META: Record<ContextBucketId, ContextBucketMeta> = {
  system: {
    id: "system",
    label: "System prompt",
    color: "var(--accent)",
    description: "Core instructions, guidelines, docs pointer and runtime state.",
  },
  tools: {
    id: "tools",
    label: "Tool definitions",
    color: "var(--lavender)",
    description: "Tool catalog and JSON schemas sent to the model.",
  },
  memory: {
    id: "memory",
    label: "Memory & context files",
    color: "var(--teal)",
    description: "Memory snapshots, project docs, environment and context markers.",
  },
  messages: {
    id: "messages",
    label: "Messages",
    color: "color-mix(in srgb, var(--accent) 55%, var(--teal))",
    description: "User and assistant turns, thinking blocks and tool calls.",
  },
  tool_outputs: {
    id: "tool_outputs",
    label: "Tool output",
    color: "var(--amber)",
    description: "Tool results, bash output and command results kept in context.",
  },
  attachments: {
    id: "attachments",
    label: "Attachments",
    color: "color-mix(in srgb, var(--lavender) 60%, var(--amber))",
    description: "Images and file attachments in user, assistant or tool content.",
  },
  other: {
    id: "other",
    label: "Other / residual",
    color: "var(--muted)",
    description: "Unattributed tokens, reconciliation residual and other content.",
  },
};

export const CONTEXT_BUCKET_LABELS: Record<ContextBucketId, string> = Object.fromEntries(
  CONTEXT_BUCKET_IDS.map((id) => [id, CONTEXT_BUCKET_META[id].label]),
) as Record<ContextBucketId, string>;

export const CONTEXT_BUCKET_COLORS: Record<ContextBucketId, string> = Object.fromEntries(
  CONTEXT_BUCKET_IDS.map((id) => [id, CONTEXT_BUCKET_META[id].color]),
) as Record<ContextBucketId, string>;

/** Pi's default `compaction.reserveTokens` (electron/compaction.ts + Pi settings-defaults). */
export const DEFAULT_AUTOCOMPACT_BUFFER = 16384;

/** Pi counts each image block as 4800 characters in its chars/4 estimate. */
export const ESTIMATED_IMAGE_CHARS = 4800;
export const ESTIMATED_IMAGE_TOKENS = ESTIMATED_IMAGE_CHARS / 4;

/** Conservative per-tool estimate when only a tool name is known. */
export const DEFAULT_TOOL_DEFINITION_TOKENS = 320;
export const DEFAULT_TOOL_CATALOG_HEADER_TOKENS = 90;

export interface ContextBreakdownItem {
  label: string;
  tokens: number;
  detail?: string;
}

export interface ContextBreakdownBucket {
  id: ContextBucketId | string;
  label: string;
  tokens: number;
  percent: number;
  color?: string;
  estimated: boolean;
  items?: ContextBreakdownItem[];
  note?: string;
}

export interface ContextBreakdownTopTool {
  name: string;
  calls: number;
  tokens: number;
}

export interface ContextBreakdownLargestItem {
  role: string;
  label: string;
  tokens: number;
  preview?: string;
}

export interface ContextBreakdownCounts {
  userMessages?: number;
  assistantMessages?: number;
  toolCalls?: number;
  toolResults?: number;
  thinkingBlocks?: number;
  images?: number;
  snapshots?: number;
}

export interface ContextBreakdownDetails {
  topTools?: ContextBreakdownTopTool[];
  largestMessages?: ContextBreakdownLargestItem[];
  counts?: ContextBreakdownCounts;
}

export interface ContextBreakdownResult {
  contextWindow: number;
  usedTokens: number;
  freeTokens: number;
  autocompactBuffer: number;
  usedPercent: number;
  source: ContextBreakdownSource;
  buckets: ContextBreakdownBucket[];
  messagesCount?: number;
  generatedAt?: string;
  /** Display helpers (derived, relative to contextWindow). */
  freePercent?: number;
  autocompactBufferPercent?: number;
  compactionLimit?: number;
  autocompactEnabled?: boolean;
  details?: ContextBreakdownDetails;
  warnings?: string[];
  notes?: string[];
  error?: string;
}

export interface ContextBreakdownCompactionInput {
  enabled?: boolean;
  reserveTokens?: number;
  keepRecentTokens?: number;
  limit?: number;
}

export interface ContextBreakdownUsageInput {
  tokens?: number | null;
  contextWindow?: number;
  percent?: number | null;
  estimated?: boolean;
}

export interface ContextBreakdownBucketInput {
  id: string;
  label?: string;
  tokens?: number;
  percent?: number;
  color?: string;
  estimated?: boolean;
  items?: ContextBreakdownItem[];
  note?: string;
}

export interface ContextBreakdownRawTokens {
  system?: number;
  tools?: number;
  memory?: number;
  messages?: number;
  tool_outputs?: number;
  attachments?: number;
  other?: number;
}

export interface ContextBreakdownInput {
  contextWindow?: number;
  /** Exact used-token total override (wins over usage.tokens). */
  usedTokens?: number | null;
  usage?: ContextBreakdownUsageInput | null;
  raw?: ContextBreakdownRawTokens | null;
  buckets?: ContextBreakdownBucketInput[] | null;
  items?: Partial<Record<string, ContextBreakdownItem[]>> | null;
  compaction?: ContextBreakdownCompactionInput | null;
  autocompactBuffer?: number | null;
  autocompactEnabled?: boolean;
  messagesCount?: number;
  details?: ContextBreakdownDetails;
  generatedAt?: string;
  warnings?: string[];
  notes?: string[];
  error?: string;
}

function toFiniteNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function toNonNegativeNumber(value: unknown): number | null {
  const number = toFiniteNumber(value);
  if (number == null) return null;
  return Math.max(0, number);
}

function roundPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function formatTokenCount(tokens: number): string {
  const number = toFiniteNumber(tokens);
  if (number == null) return "—";
  const rounded = Math.round(number);
  const sign = rounded < 0 ? "-" : "";
  const digits = String(Math.abs(rounded));
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

export function formatPercent(percent: number, digits = 1): string {
  const number = toFiniteNumber(percent);
  if (number == null) return "—";
  const places = Math.max(0, Math.min(6, Math.floor(Number.isFinite(Number(digits)) ? Number(digits) : 1)));
  const rounded = Number(number.toFixed(places));
  return `${Object.is(rounded, -0) ? 0 : rounded.toFixed(places)}%`;
}

/** Estimate tokens from text using Pi's chars/4 heuristic. */
export function estimateTextTokens(text: unknown): number {
  if (typeof text !== "string" || text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

/** Estimate tokens for any JSON-serializable value. */
export function estimateJsonTokens(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "string") return estimateTextTokens(value);
  try {
    return estimateTextTokens(JSON.stringify(value));
  } catch {
    return estimateTextTokens(String(value));
  }
}

export function estimateImageTokens(count = 1, tokensPerImage = ESTIMATED_IMAGE_TOKENS): number {
  const n = toNonNegativeNumber(count) ?? 0;
  const each = toNonNegativeNumber(tokensPerImage) ?? ESTIMATED_IMAGE_TOKENS;
  return Math.round(n * each);
}

function imageChars(tokensPerImage = ESTIMATED_IMAGE_TOKENS): number {
  return Math.max(0, (toNonNegativeNumber(tokensPerImage) ?? ESTIMATED_IMAGE_TOKENS) * 4);
}

function charCountForContent(content: unknown, tokensPerImage = ESTIMATED_IMAGE_TOKENS): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content as any[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") chars += block.text.length;
    else if (block.type === "thinking" && typeof block.thinking === "string") chars += block.thinking.length;
    else if (block.type === "image") chars += imageChars(tokensPerImage);
    else if (block.type === "toolCall") {
      chars += String(block.name || "").length;
      try {
        chars += JSON.stringify(block.arguments ?? block.input ?? {}).length;
      } catch {
        // ignore unserializable arguments
      }
    } else if (block.type === "file" || block.type === "document" || block.type === "attachment") {
      try {
        chars += JSON.stringify(block).length;
      } catch {
        // ignore unserializable file blocks
      }
    }
  }
  return chars;
}

/** Estimate tokens for user/custom/tool-result content (text, images, files). */
export function estimateContentTokens(content: unknown, options?: { imageTokens?: number }): number {
  const chars = charCountForContent(content, options?.imageTokens ?? ESTIMATED_IMAGE_TOKENS);
  return chars > 0 ? Math.ceil(chars / 4) : 0;
}

/**
 * Estimate tokens for a single message, mirroring Pi's `estimateTokens`:
 * system content + sections + toolsAdded, user/custom/toolResult content,
 * assistant text + thinking + toolCall, bashExecution command/output,
 * branch/compaction summaries.
 */
export function estimateMessageTokens(message: unknown, options?: { imageTokens?: number }): number {
  const imageTokens = options?.imageTokens ?? ESTIMATED_IMAGE_TOKENS;
  if (typeof message === "string") return estimateTextTokens(message);
  if (!message || typeof message !== "object") return 0;
  const value = message as Record<string, any>;
  const role = String(value.role || "");
  if (role === "system") {
    let chars = charCountForContent(value.content, imageTokens);
    if (value.sections && typeof value.sections === "object") {
      for (const section of Object.values(value.sections)) {
        if (typeof section === "string") chars += section.length;
      }
    }
    if (value.toolsAdded) {
      try {
        chars += JSON.stringify(value.toolsAdded).length;
      } catch {
        // ignore unserializable tool definitions
      }
    }
    return chars > 0 ? Math.ceil(chars / 4) : 0;
  }
  if (role === "user" || role === "custom" || role === "toolResult") {
    return estimateContentTokens(value.content, { imageTokens });
  }
  if (role === "assistant") {
    if (typeof value.content === "string") return estimateTextTokens(value.content);
    if (!Array.isArray(value.content)) return 0;
    let chars = 0;
    for (const block of value.content as any[]) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.text === "string") chars += block.text.length;
      else if (block.type === "thinking" && typeof block.thinking === "string") chars += block.thinking.length;
      else if (block.type === "toolCall") {
        chars += String(block.name || "").length;
        try {
          chars += JSON.stringify(block.arguments ?? block.input ?? {}).length;
        } catch {
          // ignore unserializable arguments
        }
      }
    }
    return chars > 0 ? Math.ceil(chars / 4) : 0;
  }
  if (role === "bashExecution") {
    if (value.excludeFromContext) return 0;
    const command = typeof value.command === "string" ? value.command : "";
    const output = typeof value.output === "string" ? value.output : "";
    const chars = command.length + output.length;
    return chars > 0 ? Math.ceil(chars / 4) : 0;
  }
  if (role === "branchSummary" || role === "compactionSummary") {
    return estimateTextTokens(typeof value.summary === "string" ? value.summary : "");
  }
  return estimateContentTokens(value.content, { imageTokens });
}

/** Estimate a single tool definition (name, description, JSON schemas). */
export function estimateToolSchemaTokens(tool: unknown): number {
  if (typeof tool === "string") return DEFAULT_TOOL_DEFINITION_TOKENS;
  if (!tool || typeof tool !== "object") return DEFAULT_TOOL_DEFINITION_TOKENS;
  const value = tool as Record<string, any>;
  const name = typeof value.name === "string" ? value.name : "";
  const label = typeof value.label === "string" ? value.label : "";
  const description = typeof value.description === "string" ? value.description : "";
  const schema = value.parameters ?? value.inputSchema ?? value.input_schema ?? {};
  const outputSchema = value.outputSchema ?? value.output_schema ?? null;
  let chars = name.length + label.length + description.length;
  try {
    chars += JSON.stringify(schema).length;
    if (outputSchema) chars += JSON.stringify(outputSchema).length;
  } catch {
    // ignore unserializable schemas
  }
  return Math.max(24, Math.ceil(chars / 4));
}

/**
 * Estimate a tool catalog (name-only strings get a conservative per-tool
 * estimate; full tool objects are serialized). Includes the catalog header.
 */
export function estimateToolCatalogTokens(tools: unknown[]): number {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  let tokens = DEFAULT_TOOL_CATALOG_HEADER_TOKENS;
  for (const tool of tools) {
    tokens += typeof tool === "string" ? DEFAULT_TOOL_DEFINITION_TOKENS : estimateToolSchemaTokens(tool);
  }
  return tokens;
}

/**
 * Resolve the auto-compaction reserve for a context window.
 * Disabled auto-compaction reserves 0; missing settings fall back to Pi's
 * 16384-token default, clamped to the window.
 */
export function computeAutocompactBuffer(
  contextWindow: number,
  compaction?: ContextBreakdownCompactionInput | null,
  override?: number | null,
  enabledOverride?: boolean,
): number {
  const window = Math.max(0, Math.round(toFiniteNumber(contextWindow) ?? 0));
  if (window <= 0) return 0;
  const enabled = enabledOverride !== undefined ? Boolean(enabledOverride) : compaction?.enabled !== false;
  if (!enabled) return 0;
  let reserve: number;
  const overrideNumber = toFiniteNumber(override);
  const reserveNumber = toFiniteNumber(compaction?.reserveTokens);
  const limitNumber = toFiniteNumber(compaction?.limit);
  if (overrideNumber != null && overrideNumber >= 0) reserve = overrideNumber;
  else if (reserveNumber != null && reserveNumber >= 0) reserve = reserveNumber;
  else if (limitNumber != null && limitNumber > 0) reserve = Math.max(0, window - limitNumber);
  else reserve = DEFAULT_AUTOCOMPACT_BUFFER;
  return Math.min(Math.round(reserve), window);
}

interface NormalizedBucketSeed extends ContextBreakdownBucket {
  tokens: number;
}

function bucketMeta(id: string): { label: string; color: string } {
  const meta = CONTEXT_BUCKET_META[id as ContextBucketId];
  return meta ? { label: meta.label, color: meta.color } : { label: id, color: "var(--muted)" };
}

function normalizeBucketInputs(input: ContextBreakdownInput): NormalizedBucketSeed[] {
  const provided = new Map<string, ContextBreakdownBucketInput>();
  for (const bucket of input.buckets || []) {
    if (!bucket || typeof bucket !== "object" || typeof bucket.id !== "string") continue;
    provided.set(bucket.id, bucket);
  }
  if (input.raw && typeof input.raw === "object") {
    for (const [id, value] of Object.entries(input.raw)) {
      if (provided.has(id)) continue;
      provided.set(id, { id, tokens: value });
    }
  }
  const ids: string[] = [...CORE_CONTEXT_BUCKET_IDS];
  for (const id of Array.from(provided.keys())) {
    if (!ids.includes(id)) ids.push(id);
  }
  // The residual bucket only appears when the caller provides it or has tokens.
  const result: NormalizedBucketSeed[] = [];
  for (const id of ids) {
    const bucket = provided.get(id);
    if (id === "other" && !bucket) continue;
    const meta = bucketMeta(id);
    const tokens = Math.max(0, Math.round(toNonNegativeNumber(bucket?.tokens) ?? 0));
    if (id === "other" && tokens === 0 && !bucket?.items?.length) continue;
    const items = Array.isArray(bucket?.items)
      ? bucket!.items
          .filter((item) => item && typeof item === "object")
          .map((item) => ({
            label: String(item.label ?? ""),
            tokens: Math.max(0, Math.round(toNonNegativeNumber(item.tokens) ?? 0)),
            ...(typeof item.detail === "string" && item.detail ? { detail: item.detail } : {}),
          }))
      : Array.isArray(input.items?.[id])
        ? input.items![id]!
        : undefined;
    result.push({
      id,
      label: typeof bucket?.label === "string" && bucket.label.trim() ? bucket.label : meta.label,
      color: typeof bucket?.color === "string" && bucket.color.trim() ? bucket.color : meta.color,
      tokens,
      percent: 0,
      estimated: bucket?.estimated !== false,
      ...(items && items.length > 0 ? { items } : {}),
      ...(typeof bucket?.note === "string" && bucket.note ? { note: bucket.note } : {}),
    });
  }
  return result;
}

function ensureOtherBucket(
  buckets: NormalizedBucketSeed[],
  tokens: number,
  note: string,
  estimated: boolean,
): NormalizedBucketSeed[] {
  const value = Math.max(0, Math.round(tokens));
  if (value <= 0) return buckets;
  const index = buckets.findIndex((bucket) => bucket.id === "other");
  if (index >= 0) {
    const existing = buckets[index];
    const nextTokens = existing.tokens + value;
    const items = existing.items ? [...existing.items] : [];
    items.push({ label: "Unattributed / residual", tokens: value, detail: note });
    const next = buckets.slice();
    next[index] = { ...existing, tokens: nextTokens, estimated: true, items, note: existing.note || note };
    return next;
  }
  const meta = CONTEXT_BUCKET_META.other;
  return [
    ...buckets,
    {
      id: "other",
      label: meta.label,
      color: meta.color,
      tokens: value,
      percent: 0,
      estimated,
      note,
      items: [{ label: "Unattributed / residual", tokens: value, detail: note }],
    },
  ];
}

function fitItemsToTokens(bucket: NormalizedBucketSeed): NormalizedBucketSeed {
  if (!bucket.items || bucket.items.length === 0) return bucket;
  if (bucket.tokens <= 0) return { ...bucket, items: [] };
  const itemSum = bucket.items.reduce((sum, item) => sum + Math.max(0, item.tokens), 0);
  if (itemSum === bucket.tokens) return bucket;
  if (itemSum <= 0) {
    return { ...bucket, items: [{ label: "Total", tokens: bucket.tokens }] };
  }
  const factor = bucket.tokens / itemSum;
  const scaled = bucket.items.map((item) => {
    const exact = Math.max(0, item.tokens) * factor;
    const floor = Math.floor(exact);
    return { item, tokens: floor, frac: exact - floor };
  });
  let allocated = scaled.reduce((sum, part) => sum + part.tokens, 0);
  const order = scaled.map((_, index) => index).sort((a, b) => scaled[b].frac - scaled[a].frac);
  let remainder = bucket.tokens - allocated;
  for (let index = 0; remainder > 0 && index < order.length; index += 1, remainder -= 1) {
    scaled[order[index]].tokens += 1;
  }
  if (remainder > 0 && order.length > 0) scaled[order[0]].tokens += remainder;
  return {
    ...bucket,
    items: scaled.map((part) => ({ ...part.item, tokens: part.tokens })).filter((item) => item.tokens > 0),
  };
}

function reconcileBuckets(
  buckets: ContextBreakdownBucket[],
  actualUsed: number | null,
  estimatedFallbackUsed: number | null,
): { buckets: NormalizedBucketSeed[]; usedTokens: number; source: ContextBreakdownSource } {
  let next: NormalizedBucketSeed[] = buckets.map((bucket) => ({
    ...bucket,
    percent: 0,
    tokens: Math.max(0, Math.round(toNonNegativeNumber(bucket.tokens) ?? 0)),
  }));
  const rawSum = next.reduce((sum, bucket) => sum + bucket.tokens, 0);

  if (actualUsed == null) {
    if (rawSum === 0 && estimatedFallbackUsed != null && estimatedFallbackUsed > 0) {
      next = ensureOtherBucket(next, estimatedFallbackUsed, "Estimated usage total (no message breakdown available)", true);
      return {
        buckets: next.map(fitItemsToTokens),
        usedTokens: Math.round(estimatedFallbackUsed),
        source: "estimated",
      };
    }
    return { buckets: next.map(fitItemsToTokens), usedTokens: rawSum, source: "estimated" };
  }

  const target = Math.round(actualUsed);
  let residual = 0;
  let scaled = false;

  if (target === 0) {
    next = next.map((bucket) => ({ ...bucket, tokens: 0 }));
  } else if (rawSum === 0) {
    // Exact total only: keep it as unattributed actual usage (source: actual).
    next = ensureOtherBucket(next, target, "Pi usage total (no session breakdown available)", false);
  } else if (rawSum < target) {
    residual = target - rawSum;
    next = ensureOtherBucket(next, residual, "Unattributed overhead reconciled to Pi usage", true);
  } else if (rawSum > target) {
    scaled = true;
    const factor = target / rawSum;
    const scaledParts = next.map((bucket) => {
      const exact = bucket.tokens * factor;
      const floor = Math.floor(exact);
      return { tokens: floor, frac: exact - floor };
    });
    let allocated = scaledParts.reduce((sum, part) => sum + part.tokens, 0);
    const order = scaledParts
      .map((_, index) => index)
      .sort((a, b) => scaledParts[b].frac - scaledParts[a].frac || next[b].tokens - next[a].tokens);
    let remainder = target - allocated;
    for (let index = 0; remainder > 0 && index < order.length; index += 1, remainder -= 1) {
      scaledParts[order[index]].tokens += 1;
    }
    if (remainder > 0 && order.length > 0) scaledParts[order[0]].tokens += remainder;
    next = next.map((bucket, index) => ({
      ...bucket,
      tokens: scaledParts[index].tokens,
      estimated: true,
    }));
  }

  // Safety: force the bucket sum to match the exact target.
  let sum = next.reduce((total, bucket) => total + bucket.tokens, 0);
  if (sum !== target) {
    if (sum < target) {
      next = ensureOtherBucket(next, target - sum, "Reconciliation rounding residual", true);
      residual += target - sum;
    } else {
      let excess = sum - target;
      const order = next
        .map((_, index) => index)
        .sort((a, b) => next[b].tokens - next[a].tokens);
      for (const index of order) {
        if (excess <= 0) break;
        const cut = Math.min(next[index].tokens, excess);
        next[index] = { ...next[index], tokens: next[index].tokens - cut };
        excess -= cut;
      }
    }
    sum = next.reduce((total, bucket) => total + bucket.tokens, 0);
    if (sum !== target) {
      // Last resort: collapse into residual so the contract always holds.
      next = ensureOtherBucket([], target, "Reconciliation residual", true);
      residual = target;
    }
  }

  next = next.map(fitItemsToTokens);
  const anyEstimated = next.some((bucket) => bucket.estimated && bucket.tokens > 0);
  let source: ContextBreakdownSource;
  if (scaled || residual > 0) source = "mixed";
  else source = anyEstimated ? "mixed" : "actual";
  if (!anyEstimated && !scaled && residual === 0) source = "actual";
  return { buckets: next, usedTokens: target, source };
}

function resolveActualUsage(input: ContextBreakdownInput): { actual: number | null; estimatedFallback: number | null } {
  const explicit = toNonNegativeNumber(input.usedTokens);
  if (explicit != null) return { actual: explicit, estimatedFallback: null };
  const usageTokens = toNonNegativeNumber(input.usage?.tokens);
  if (usageTokens == null) return { actual: null, estimatedFallback: null };
  if (input.usage?.estimated === true) return { actual: null, estimatedFallback: usageTokens };
  return { actual: usageTokens, estimatedFallback: null };
}

function resolveContextWindow(input: ContextBreakdownInput): number {
  const candidates = [
    input.contextWindow,
    input.usage?.contextWindow,
  ];
  for (const candidate of candidates) {
    const number = toNonNegativeNumber(candidate);
    if (number != null && number > 0) return Math.round(number);
  }
  return 0;
}

interface FinalizeOptions {
  contextWindow: number;
  buckets: ContextBreakdownBucket[];
  usedTokens: number;
  source: ContextBreakdownSource;
  compaction?: ContextBreakdownCompactionInput | null;
  autocompactBuffer?: number | null;
  autocompactEnabled?: boolean;
  messagesCount?: number;
  generatedAt?: string;
  details?: ContextBreakdownDetails;
  warnings?: string[];
  notes?: string[];
  error?: string;
}

function finalizeBreakdown(options: FinalizeOptions): ContextBreakdownResult {
  const contextWindow = Math.max(0, Math.round(options.contextWindow));
  const autocompactEnabled =
    options.autocompactEnabled !== undefined ? Boolean(options.autocompactEnabled) : options.compaction?.enabled !== false;
  const autocompactBuffer = computeAutocompactBuffer(
    contextWindow,
    options.compaction,
    options.autocompactBuffer,
    autocompactEnabled,
  );
  const compactionLimit = Math.max(0, contextWindow - autocompactBuffer);
  const usedTokens = Math.max(0, Math.round(options.usedTokens));
  const freeTokens = contextWindow > 0 ? Math.max(0, compactionLimit - usedTokens) : 0;
  const usedPercent = contextWindow > 0 ? roundPercent((usedTokens / contextWindow) * 100) : 0;
  const freePercent = contextWindow > 0 ? roundPercent((freeTokens / contextWindow) * 100) : 0;
  const autocompactBufferPercent = contextWindow > 0 ? roundPercent((autocompactBuffer / contextWindow) * 100) : 0;
  const buckets: ContextBreakdownBucket[] = options.buckets.map((bucket) => ({
    ...bucket,
    tokens: Math.max(0, Math.round(bucket.tokens)),
    percent: contextWindow > 0 ? roundPercent((bucket.tokens / contextWindow) * 100) : 0,
  }));
  const result: ContextBreakdownResult = {
    contextWindow,
    usedTokens,
    freeTokens,
    autocompactBuffer,
    usedPercent,
    source: options.source,
    buckets,
  };
  if (options.messagesCount !== undefined) result.messagesCount = options.messagesCount;
  if (options.generatedAt) result.generatedAt = options.generatedAt;
  result.freePercent = freePercent;
  result.autocompactBufferPercent = autocompactBufferPercent;
  result.compactionLimit = compactionLimit;
  result.autocompactEnabled = autocompactEnabled;
  if (options.details) result.details = options.details;
  if (options.warnings && options.warnings.length > 0) result.warnings = options.warnings.slice(0, 12);
  if (options.notes && options.notes.length > 0) result.notes = options.notes.slice(0, 12);
  if (options.error) result.error = options.error;
  return result;
}

/**
 * Build a context breakdown from raw bucket tokens and optional exact usage.
 * Deterministic: pass `generatedAt` explicitly when needed.
 */
export function buildContextBreakdown(input: ContextBreakdownInput = {}): ContextBreakdownResult {
  const contextWindow = resolveContextWindow(input);
  const { actual, estimatedFallback } = resolveActualUsage(input);
  const bucketSeeds = normalizeBucketInputs(input);
  const reconciled = reconcileBuckets(bucketSeeds, actual, estimatedFallback);
  return finalizeBreakdown({
    contextWindow,
    buckets: reconciled.buckets,
    usedTokens: reconciled.usedTokens,
    source: reconciled.source,
    compaction: input.compaction,
    autocompactBuffer: input.autocompactBuffer,
    autocompactEnabled: input.autocompactEnabled,
    messagesCount: input.messagesCount,
    generatedAt: input.generatedAt,
    details: input.details,
    warnings: input.warnings,
    notes: input.notes,
    error: input.error,
  });
}

/** Alias kept for callers that prefer the estimate-oriented name. */
export const estimateContextBreakdown = buildContextBreakdown;

/**
 * Reconcile an existing breakdown with an exact used-token total.
 * Preserves bucket labels/items, rescales or adds the residual bucket, and
 * recomputes free space, buffer and percentages.
 */
export function reconcileContextBreakdown(
  breakdown: ContextBreakdownResult,
  actualUsedTokens?: number | null,
  options?: {
    contextWindow?: number;
    usage?: ContextBreakdownUsageInput | null;
    compaction?: ContextBreakdownCompactionInput | null;
    autocompactBuffer?: number | null;
    autocompactEnabled?: boolean;
    generatedAt?: string;
  },
): ContextBreakdownResult {
  if (!breakdown || typeof breakdown !== "object") {
    return buildContextBreakdown({ contextWindow: options?.contextWindow ?? 0, usage: options?.usage, compaction: options?.compaction });
  }
  const actual = actualUsedTokens == null ? null : toNonNegativeNumber(actualUsedTokens);
  if (actual == null && !options?.usage) return { ...breakdown };
  return buildContextBreakdown({
    contextWindow: options?.contextWindow ?? breakdown.contextWindow,
    usedTokens: actual ?? undefined,
    usage: actual == null ? options?.usage ?? null : null,
    buckets: breakdown.buckets,
    compaction: options?.compaction,
    autocompactBuffer: options?.autocompactBuffer ?? breakdown.autocompactBuffer,
    autocompactEnabled: options?.autocompactEnabled ?? breakdown.autocompactEnabled,
    messagesCount: breakdown.messagesCount,
    generatedAt: options?.generatedAt ?? breakdown.generatedAt,
    details: breakdown.details,
    warnings: breakdown.warnings,
    notes: breakdown.notes,
    error: breakdown.error,
  });
}

/** Convenience helper for empty/unavailable breakdowns (used by error fallbacks). */
export function emptyContextBreakdown(
  contextWindow = 0,
  options?: {
    compaction?: ContextBreakdownCompactionInput | null;
    usage?: ContextBreakdownUsageInput | null;
    generatedAt?: string;
    warnings?: string[];
    error?: string;
  },
): ContextBreakdownResult {
  return buildContextBreakdown({
    contextWindow,
    usage: options?.usage ?? null,
    compaction: options?.compaction ?? null,
    generatedAt: options?.generatedAt,
    warnings: options?.warnings,
    error: options?.error,
  });
}
