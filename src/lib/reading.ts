/**
 * Pure reading & accessibility helpers (v0.5.0 step 23).
 *
 * No React/DOM/Node imports: shared by the settings registry (main + renderer),
 * the Reader overlay, chat Markdown and unit evals. Every function is
 * deterministic and never mutates its input.
 */

export type ReadingWidth = "narrow" | "medium" | "wide";
export type ReadingLineHeight = "normal" | "relaxed" | "loose";
export type ReadingLetterSpacing = "normal" | "wide";

export interface ReadingPrefs {
  dyslexiaFont: boolean;
  readingMode: boolean;
  readingWidth: ReadingWidth;
  readingLineHeight: ReadingLineHeight;
  readingLetterSpacing: ReadingLetterSpacing;
  bionicReading: boolean;
  readingRuler: boolean;
  readerFontSize: number;
}

export const READING_WIDTHS: readonly ReadingWidth[] = ["narrow", "medium", "wide"];
export const READING_LINE_HEIGHTS: readonly ReadingLineHeight[] = ["normal", "relaxed", "loose"];
export const READING_LETTER_SPACINGS: readonly ReadingLetterSpacing[] = ["normal", "wide"];
export const READER_FONT_SIZE_MIN = 14;
export const READER_FONT_SIZE_MAX = 28;
export const READER_FONT_SIZE_DEFAULT = 18;

/** localStorage mirror key; prefs.json remains the source of truth. */
export const READING_STORAGE_KEY = "pi-nook.reading.prefs";

export const DEFAULT_READING_PREFS: ReadingPrefs = {
  dyslexiaFont: false,
  readingMode: false,
  readingWidth: "medium",
  readingLineHeight: "normal",
  readingLetterSpacing: "normal",
  bionicReading: false,
  readingRuler: false,
  readerFontSize: READER_FONT_SIZE_DEFAULT,
};

export const READING_PREF_KEYS = [
  "dyslexiaFont",
  "readingMode",
  "readingWidth",
  "readingLineHeight",
  "readingLetterSpacing",
  "bionicReading",
  "readingRuler",
  "readerFontSize",
] as const;

export function isReadingWidth(value: unknown): value is ReadingWidth {
  return typeof value === "string" && (READING_WIDTHS as readonly string[]).includes(value);
}

export function isReadingLineHeight(value: unknown): value is ReadingLineHeight {
  return typeof value === "string" && (READING_LINE_HEIGHTS as readonly string[]).includes(value);
}

export function isReadingLetterSpacing(value: unknown): value is ReadingLetterSpacing {
  return typeof value === "string" && (READING_LETTER_SPACINGS as readonly string[]).includes(value);
}

export function isValidReaderFontSize(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= READER_FONT_SIZE_MIN &&
    value <= READER_FONT_SIZE_MAX
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Lenient normalization: valid reading fields override defaults, invalid/unknown are dropped. */
export function normalizeReadingPrefs(raw: unknown): ReadingPrefs {
  const next: ReadingPrefs = { ...DEFAULT_READING_PREFS };
  if (!isRecord(raw)) return next;
  if (typeof raw.dyslexiaFont === "boolean") next.dyslexiaFont = raw.dyslexiaFont;
  if (typeof raw.readingMode === "boolean") next.readingMode = raw.readingMode;
  if (isReadingWidth(raw.readingWidth)) next.readingWidth = raw.readingWidth;
  if (isReadingLineHeight(raw.readingLineHeight)) next.readingLineHeight = raw.readingLineHeight;
  if (isReadingLetterSpacing(raw.readingLetterSpacing)) next.readingLetterSpacing = raw.readingLetterSpacing;
  if (typeof raw.bionicReading === "boolean") next.bionicReading = raw.bionicReading;
  if (typeof raw.readingRuler === "boolean") next.readingRuler = raw.readingRuler;
  if (isValidReaderFontSize(raw.readerFontSize)) next.readerFontSize = raw.readerFontSize;
  return next;
}

export type ReadingValidation =
  | { ok: true; prefs: ReadingPrefs }
  | { ok: false; errors: string[] };

/**
 * Strict validation of a complete reading-preferences object. Every reading
 * key must be present with a valid value; unknown keys are rejected. Returns a
 * fresh object so callers never share or mutate input state.
 */
export function validateReadingPrefs(raw: unknown): ReadingValidation {
  if (!isRecord(raw)) return { ok: false, errors: ["reading preferences must be a plain object"] };
  const errors: string[] = [];
  const known = new Set<string>(READING_PREF_KEYS);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) errors.push(`unknown key: ${key}`);
  }
  for (const key of READING_PREF_KEYS) {
    if (!(key in raw)) errors.push(`missing key: ${key}`);
  }
  const prefs = { ...DEFAULT_READING_PREFS };
  if (typeof raw.dyslexiaFont === "boolean") prefs.dyslexiaFont = raw.dyslexiaFont;
  else if ("dyslexiaFont" in raw) errors.push("dyslexiaFont must be a boolean");
  if (typeof raw.readingMode === "boolean") prefs.readingMode = raw.readingMode;
  else if ("readingMode" in raw) errors.push("readingMode must be a boolean");
  if (isReadingWidth(raw.readingWidth)) prefs.readingWidth = raw.readingWidth;
  else if ("readingWidth" in raw) errors.push('readingWidth must be "narrow", "medium" or "wide"');
  if (isReadingLineHeight(raw.readingLineHeight)) prefs.readingLineHeight = raw.readingLineHeight;
  else if ("readingLineHeight" in raw) errors.push('readingLineHeight must be "normal", "relaxed" or "loose"');
  if (isReadingLetterSpacing(raw.readingLetterSpacing)) prefs.readingLetterSpacing = raw.readingLetterSpacing;
  else if ("readingLetterSpacing" in raw) errors.push('readingLetterSpacing must be "normal" or "wide"');
  if (typeof raw.bionicReading === "boolean") prefs.bionicReading = raw.bionicReading;
  else if ("bionicReading" in raw) errors.push("bionicReading must be a boolean");
  if (typeof raw.readingRuler === "boolean") prefs.readingRuler = raw.readingRuler;
  else if ("readingRuler" in raw) errors.push("readingRuler must be a boolean");
  if (isValidReaderFontSize(raw.readerFontSize)) prefs.readerFontSize = raw.readerFontSize;
  else if ("readerFontSize" in raw) errors.push("readerFontSize must be an integer between 14 and 28");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, prefs };
}

/**
 * Map reading prefs onto DOM data attributes applied to `.app` and
 * `document.documentElement`. Defaults (all off) keep the current UI intact.
 */
export function readingCssAttrs(raw: Partial<ReadingPrefs> | null | undefined): Record<string, string> {
  const prefs = normalizeReadingPrefs(raw);
  return {
    "data-reading-mode": prefs.readingMode ? "true" : "false",
    "data-dyslexia-font": prefs.dyslexiaFont ? "true" : "false",
    "data-reading-width": prefs.readingWidth,
    "data-reading-line-height": prefs.readingLineHeight,
    "data-reading-letter-spacing": prefs.readingLetterSpacing,
    "data-bionic-reading": prefs.bionicReading ? "true" : "false",
    "data-reading-ruler": prefs.readingRuler ? "true" : "false",
  };
}

/* --------------------------------------------------------------------------
 * Bionic reading
 * ------------------------------------------------------------------------ */

export interface BionicSegment {
  text: string;
  bold: boolean;
}

export interface BionicWordSplit {
  lead: string;
  bold: string;
  tail: string;
}

export const MAX_BIONIC_WORD_LENGTH = 32;
const BIONIC_BOLD_RATIO = 0.45;

type GraphemeSegmenter = { segment(input: string): Iterable<{ segment: string }> };

let graphemeSegmenter: GraphemeSegmenter | null | undefined;

function getGraphemeSegmenter(): GraphemeSegmenter | null {
  if (graphemeSegmenter !== undefined) return graphemeSegmenter;
  try {
    const IntlWithSegmenter = Intl as unknown as {
      Segmenter?: new (locales?: string | string[], options?: { granularity?: string }) => GraphemeSegmenter;
    };
    graphemeSegmenter = IntlWithSegmenter.Segmenter
      ? new IntlWithSegmenter.Segmenter("en", { granularity: "grapheme" })
      : null;
  } catch {
    graphemeSegmenter = null;
  }
  return graphemeSegmenter;
}

function splitGraphemes(text: string): string[] {
  const segmenter = getGraphemeSegmenter();
  if (!segmenter) return Array.from(text);
  const out: string[] = [];
  for (const part of segmenter.segment(text)) out.push(part.segment);
  return out;
}

const LETTER_RUN_RE = /^\p{L}[\p{L}\p{M}]*$/u;
const URL_LIKE_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:)/i;

function stripOuterPunctuation(token: string): string {
  return token
    .replace(/^[\s([{"'`<]+/u, "")
    .replace(/[\s)\]}"'`>.,;:!?]+$/u, "");
}

/** True for URL-like tokens that bionic reading must leave untouched. */
export function isUrlLikeToken(token: string): boolean {
  if (typeof token !== "string") return false;
  const core = stripOuterPunctuation(token);
  if (!core) return false;
  return URL_LIKE_RE.test(core);
}

/**
 * Split a word (or a punctuation-wrapped word token) into lead + bold + tail.
 * `lead + bold + tail === word` always holds for non-null results.
 * Returns null for pure punctuation/numbers/emoji, URLs, single-letter words
 * and words longer than MAX_BIONIC_WORD_LENGTH graphemes.
 */
export function splitBionicWord(word: string): BionicWordSplit | null {
  if (typeof word !== "string" || word.length === 0) return null;
  if (word.length > MAX_BIONIC_WORD_LENGTH * 4) return null;
  if (isUrlLikeToken(word)) return null;
  const graphemes = splitGraphemes(word);
  let start = 0;
  let end = graphemes.length;
  let hasLetter = false;
  while (start < end) {
    const isLetter = /^\p{L}\p{M}*$/u.test(graphemes[start]);
    const isMark = /^\p{M}+$/u.test(graphemes[start]);
    if (isLetter) hasLetter = true;
    if (isLetter || isMark) break;
    start += 1;
  }
  while (end > start) {
    const isLetter = /^\p{L}\p{M}*$/u.test(graphemes[end - 1]);
    const isMark = /^\p{M}+$/u.test(graphemes[end - 1]);
    if (isLetter) hasLetter = true;
    if (isLetter || isMark) break;
    end -= 1;
  }
  if (!hasLetter || end <= start) return null;
  const core = graphemes.slice(start, end);
  const coreText = core.join("");
  if (!LETTER_RUN_RE.test(coreText)) return null;
  if (core.length < 2 || core.length > MAX_BIONIC_WORD_LENGTH) return null;
  const boldCount = Math.max(1, Math.min(core.length - 1, Math.round(core.length * BIONIC_BOLD_RATIO)));
  return {
    lead: graphemes.slice(0, start).join(""),
    bold: core.slice(0, boldCount).join(""),
    tail: graphemes.slice(start + boldCount).join(""),
  };
}

/**
 * Split text into bold/plain segments for Bionic reading. Whitespace,
 * punctuation, numbers, emoji and URL-like tokens stay plain. Joining all
 * segment texts always reproduces the original input exactly.
 */
export function bionicSegments(text: string): BionicSegment[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const segments: BionicSegment[] = [];
  const push = (value: string, bold: boolean) => {
    if (!value) return;
    const last = segments[segments.length - 1];
    if (last && last.bold === bold) last.text += value;
    else segments.push({ text: value, bold });
  };
  for (const match of text.matchAll(/\S+|\s+/gu)) {
    const token = match[0];
    if (/^\s+$/u.test(token) || isUrlLikeToken(token)) {
      push(token, false);
      continue;
    }
    let cursor = 0;
    for (const run of token.matchAll(/\p{L}[\p{L}\p{M}]*/gu)) {
      const index = run.index ?? 0;
      if (index > cursor) push(token.slice(cursor, index), false);
      const split = splitBionicWord(run[0]);
      if (split) {
        push(split.lead, false);
        push(split.bold, true);
        push(split.tail, false);
      } else {
        push(run[0], false);
      }
      cursor = index + run[0].length;
    }
    if (cursor < token.length) push(token.slice(cursor), false);
  }
  return segments;
}

export type BionicInlinePart =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; href: string };

/**
 * Split inline markdown-ish text into plain text, `code` spans and
 * [label](href) links so BionicText can keep code and links non-bionic.
 * Joining the parts' text never invents content; unknown syntax stays text.
 */
export function splitBionicInline(text: string): BionicInlinePart[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const parts: BionicInlinePart[] = [];
  const pushText = (value: string) => {
    if (!value) return;
    const last = parts[parts.length - 1];
    if (last && last.kind === "text") last.text += value;
    else parts.push({ kind: "text", text: value });
  };
  const re = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match.index > last) pushText(text.slice(last, match.index));
    if (match[1] !== undefined) parts.push({ kind: "code", text: match[1] });
    else parts.push({ kind: "link", text: match[2] || "", href: match[3] || "" });
    last = match.index + match[0].length;
  }
  if (last < text.length) pushText(text.slice(last));
  return parts;
}

/* --------------------------------------------------------------------------
 * Reader document extraction
 * ------------------------------------------------------------------------ */

export type ReadingBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "code"; language: string; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "divider" };

export interface ReadingMessage {
  key: string;
  role: "user" | "assistant";
  timestamp: number | null;
  markdown: string;
  blocks: ReadingBlock[];
  chars: number;
}

export interface ReadingDocument {
  messages: ReadingMessage[];
  totalChars: number;
  skippedMessages: number;
  truncated: boolean;
}

export interface BuildReadingDocumentOptions {
  maxMessages?: number;
  maxChars?: number;
  maxBlocksPerMessage?: number;
}

export const DEFAULT_READING_MAX_MESSAGES = 40;
export const DEFAULT_READING_MAX_CHARS = 120_000;
export const DEFAULT_READING_MAX_BLOCKS_PER_MESSAGE = 400;
export const MAX_READING_MESSAGES_LIMIT = 200;
export const MAX_READING_CHARS_LIMIT = 400_000;

export interface ReadingMessageInput {
  key?: string;
  role?: string;
  content?: unknown;
  timestamp?: number;
  display?: boolean;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const record = block as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string" && record.text.trim().length > 0) {
      parts.push(record.text);
    }
  }
  return parts.join("\n\n");
}

function cleanInline(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .trim();
}

const LIST_LINE_RE = /^\s{0,3}([-*+]|\d{1,9}[.)])\s+(.*)$/;
const HEADING_LINE_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_LINE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const DIVIDER_LINE_RE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_LINE_RE = /^\s{0,3}>\s?/;

function isBlockStart(line: string): boolean {
  return (
    FENCE_LINE_RE.test(line) ||
    HEADING_LINE_RE.test(line) ||
    DIVIDER_LINE_RE.test(line) ||
    QUOTE_LINE_RE.test(line) ||
    LIST_LINE_RE.test(line)
  );
}

/** Parse markdown source into a bounded list of plain reading blocks. */
export function parseReadingBlocks(source: string, maxBlocks = DEFAULT_READING_MAX_BLOCKS_PER_MESSAGE): ReadingBlock[] {
  const blocks: ReadingBlock[] = [];
  if (typeof source !== "string" || source.length === 0) return blocks;
  const limit = Math.max(1, maxBlocks);
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && blocks.length < limit) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = FENCE_LINE_RE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const markerLen = fence[1].length;
      const language = (fence[2] || "text").toLowerCase();
      const closeRe = new RegExp(`^\\s{0,3}${marker === "`" ? "`" : "~"}{${markerLen},}\\s*$`);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        if (closeRe.test(lines[i])) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ kind: "code", language, text: codeLines.join("\n") });
      continue;
    }
    const heading = HEADING_LINE_RE.exec(line);
    if (heading) {
      const text = cleanInline(heading[2] || "");
      if (text) blocks.push({ kind: "heading", level: Math.min(3, heading[1].length) as 1 | 2 | 3, text });
      i += 1;
      continue;
    }
    if (DIVIDER_LINE_RE.test(line)) {
      blocks.push({ kind: "divider" });
      i += 1;
      continue;
    }
    if (QUOTE_LINE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && QUOTE_LINE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(QUOTE_LINE_RE, ""));
        i += 1;
      }
      const text = cleanInline(quoteLines.join("\n"));
      if (text) blocks.push({ kind: "quote", text });
      continue;
    }
    const list = LIST_LINE_RE.exec(line);
    if (list) {
      const ordered = /\d/.test(list[1]);
      const items: string[] = [];
      while (i < lines.length && blocks.length < limit) {
        const item = LIST_LINE_RE.exec(lines[i]);
        if (!item) break;
        const text = cleanInline(item[2] || "");
        if (text) items.push(text);
        i += 1;
      }
      if (items.length > 0) blocks.push({ kind: "list", ordered, items });
      continue;
    }
    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length === 0) {
      // Defensive: unusual syntax that looked like a block start but was not handled above.
      paraLines.push(lines[i].trim());
      i += 1;
    }
    const text = cleanInline(paraLines.join(" "));
    if (text) blocks.push({ kind: "paragraph", text });
  }
  return blocks;
}

/**
 * Extract safe reader blocks from Pi UI messages. Roles other than user and
 * assistant, non-text blocks (thinking/tool calls/images) and empty messages
 * are skipped; raw HTML is never interpreted here (React escapes text).
 * When caps apply, the most recent messages/text win so Reader opens on the
 * current part of the conversation.
 */
export function buildReadingDocument(
  messages: readonly ReadingMessageInput[] | null | undefined,
  options: BuildReadingDocumentOptions = {},
): ReadingDocument {
  const input = Array.isArray(messages) ? messages : [];
  const maxMessages = clampInt(options.maxMessages, DEFAULT_READING_MAX_MESSAGES, 1, MAX_READING_MESSAGES_LIMIT);
  const maxChars = clampInt(options.maxChars, DEFAULT_READING_MAX_CHARS, 200, MAX_READING_CHARS_LIMIT);
  const maxBlocks = clampInt(options.maxBlocksPerMessage, DEFAULT_READING_MAX_BLOCKS_PER_MESSAGE, 1, 2000);

  const renderable: Array<{ key: string; role: "user" | "assistant"; timestamp: number | null; text: string }> = [];
  input.forEach((message, index) => {
    if (!message || typeof message !== "object") return;
    const role = message.role;
    if (role !== "user" && role !== "assistant") return;
    const text = extractText(message.content).trim();
    if (!text) return;
    const key = typeof message.key === "string" && message.key ? message.key : `reading-message-${index}`;
    const timestamp =
      typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : null;
    renderable.push({ key, role, timestamp, text });
  });
  const skippedMessages = input.length - renderable.length;
  let truncated = false;
  let selected = renderable;
  if (selected.length > maxMessages) {
    selected = selected.slice(selected.length - maxMessages);
    truncated = true;
  }

  let totalChars = 0;
  const out: ReadingMessage[] = [];
  for (let index = selected.length - 1; index >= 0; index -= 1) {
    const item = selected[index];
    if (totalChars >= maxChars) {
      truncated = true;
      break;
    }
    const remaining = maxChars - totalChars;
    let text = item.text;
    if (text.length > remaining) {
      text = text.slice(0, remaining);
      truncated = true;
    }
    if (!text.trim()) continue;
    totalChars += text.length;
    out.push({
      key: item.key,
      role: item.role,
      timestamp: item.timestamp,
      markdown: text,
      blocks: parseReadingBlocks(text, maxBlocks),
      chars: text.length,
    });
  }
  out.reverse();
  return { messages: out, totalChars, skippedMessages, truncated };
}
