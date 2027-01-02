/**
 * Split streaming Markdown into already-complete top-level blocks plus the
 * in-progress tail. Completed blocks can be memoized, so each pacing frame
 * only re-parses the small active tail instead of the whole response.
 *
 * The splitter is deliberately conservative: blank lines inside fenced code,
 * loose lists / list continuations and indented continuation blocks stay in
 * the tail until the block is definitely closed.
 */
export interface MarkdownSplit {
  blocks: string[];
  tail: string;
}

interface LineSlice {
  text: string;
  start: number;
  end: number;
}

const LIST_ITEM_RE = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])(?:\s+|$)/;
const INDENTED_RE = /^(?: {2,}|\t)/;
const FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/;
// Link reference definitions are document-scoped in Markdown, so a block
// parsed in isolation cannot resolve `[text][ref]` links whose definition
// lives in another block. Keep such sources in a single parse unit.
const REFERENCE_DEFINITION_RE = /^[ \t]{0,3}\[[^\]\n]+\]:/;

function sliceLines(source: string): LineSlice[] {
  const lines: LineSlice[] = [];
  let start = 0;
  for (let i = 0; i <= source.length; i += 1) {
    if (i === source.length || source.charCodeAt(i) === 10) {
      const end = i;
      const text = source.slice(start, end).replace(/\r$/, "");
      lines.push({ text, start, end: end - (source.charCodeAt(end - 1) === 13 ? 1 : 0) });
      start = i + 1;
      if (i === source.length) break;
    }
  }
  return lines;
}

function openFence(line: string): { char: string; length: number } | null {
  const match = FENCE_OPEN_RE.exec(line);
  if (!match) return null;
  const marker = match[1];
  // CommonMark backtick fences cannot carry a backtick in the info string.
  if (marker[0] === "`" && line.slice(match.index + match[0].length).includes("`")) return null;
  return { char: marker[0], length: marker.length };
}

function closesFence(line: string, fence: { char: string; length: number }): boolean {
  const match = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.length);
}

export function splitMarkdownBlocks(source: string): MarkdownSplit {
  const text = String(source ?? "");
  if (!text) return { blocks: [], tail: "" };
  const lines = sliceLines(text);
  const blocks: string[] = [];
  let blockStart = -1;
  let blockIsList = false;
  let fence: { char: string; length: number } | null = null;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].text;
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      i += 1;
      continue;
    }
    const opened = openFence(line);
    if (opened) {
      if (blockStart < 0) {
        blockStart = i;
        blockIsList = false;
      }
      fence = opened;
      i += 1;
      continue;
    }
    if (REFERENCE_DEFINITION_RE.test(line)) {
      // Reference definitions can be referenced from earlier or later blocks;
      // fall back to one ReactMarkdown parse for the whole source.
      return { blocks: [], tail: text };
    }
    if (line.trim() === "") {
      if (blockStart < 0) {
        i += 1;
        continue;
      }
      let next = i + 1;
      while (next < lines.length && lines[next].text.trim() === "") next += 1;
      if (next >= lines.length) {
        // Trailing blank line(s). Complete calm blocks; keep lists open in
        // case the next delta adds another item or continuation.
        const lastLine = lines[i - 1]?.text ?? "";
        if (!blockIsList && !INDENTED_RE.test(lastLine)) {
          blocks.push(text.slice(lines[blockStart].start, lines[i - 1].end));
          blockStart = -1;
          blockIsList = false;
        }
        break;
      }
      const nextLine = lines[next].text;
      const continuesList = blockIsList && (LIST_ITEM_RE.test(nextLine) || INDENTED_RE.test(nextLine));
      if (!continuesList) {
        blocks.push(text.slice(lines[blockStart].start, lines[i - 1].end));
        blockStart = next;
        blockIsList = LIST_ITEM_RE.test(nextLine);
        i = next;
        continue;
      }
      i += 1;
      continue;
    }
    if (blockStart < 0) {
      blockStart = i;
      blockIsList = LIST_ITEM_RE.test(line);
    }
    i += 1;
  }

  const tail = blockStart >= 0 ? text.slice(lines[blockStart].start) : "";
  return { blocks, tail };
}

// --- Streaming block fade-in (HAST transform + plain segmenter) -------------
// While a message streams, displayed text accumulates in ~0.1s blocks and each
// new block fades in as one unit (500ms opacity, no per-word stagger). Prose
// words are wrapped in spans so the fade is layout-stable; code blocks/code
// spans stay untouched. Old words keep their spans without the animation class
// once their shared fade completes, so re-parsing Markdown never replays a fade.
// Reasoning uses segmentStreamText, the plain-text counterpart with the same
// shared fade lifecycle.

export const STREAM_WORD_FADE_MS = 500;
export const STREAM_WORD_SKIP_TAGS = new Set(["pre", "code", "svg", "math", "annotation"]);

export interface StreamWordTracker {
  committedChars: number;
  active: Map<number, number>;
  nextChars: number;
  nextActive: Map<number, number>;
}

export function createStreamWordTracker(): StreamWordTracker {
  return {
    committedChars: 0,
    active: new Map(),
    nextChars: 0,
    nextActive: new Map(),
  };
}

export function resetStreamWordTracker(tracker: StreamWordTracker): void {
  tracker.committedChars = 0;
  tracker.active.clear();
  tracker.nextChars = 0;
  tracker.nextActive.clear();
}

export function commitStreamWordTracker(tracker: StreamWordTracker): void {
  tracker.committedChars = tracker.nextChars;
  tracker.active = new Map(tracker.nextActive);
}

interface HastNode {
  type?: string;
  tagName?: string;
  value?: unknown;
  children?: HastNode[];
  properties?: Record<string, unknown>;
}

function countHastText(node: HastNode | null | undefined): number {
  if (!node) return 0;
  if (node.type === "text") return String(node.value ?? "").length;
  if (!Array.isArray(node.children)) return 0;
  let total = 0;
  for (const child of node.children) total += countHastText(child);
  return total;
}

/**
 * Mutate a HAST tree in place: wrap prose words in `span.stream-word` and tag
 * the ones that arrived since the previous committed render with `.is-new`.
 * `tracker.nextChars` / `.nextActive` stage the result; commit it in a layout
 * effect after React actually mounts the tree (abandoned renders are safe).
 */
export function transformStreamWords(
  tree: HastNode,
  tracker: StreamWordTracker,
  nowMs: number,
  fadeMs: number = STREAM_WORD_FADE_MS,
  wrapOld: boolean = true,
): HastNode {
  let offset = 0;
  const committed = tracker.committedChars;
  const active = tracker.active;
  const nextActive = new Map<number, number>();

  const transformChildren = (children: HastNode[], skipAnimation: boolean): HastNode[] => {
    const result: HastNode[] = [];
    for (const child of children || []) {
      if (!child) continue;
      if (child.type === "text") {
        const value = String(child.value ?? "");
        if (!value) continue;
        if (skipAnimation) {
          offset += value.length;
          result.push(child);
          continue;
        }
        const parts = value.match(/\s+|\S+/g) || [];
        for (const part of parts) {
          if (/^\s+$/.test(part)) {
            offset += part.length;
            result.push({ type: "text", value: part });
            continue;
          }
          const start = offset;
          offset += part.length;
          const existingUntil = active.get(start);
          const stillActive = existingUntil !== undefined && existingUntil > nowMs;
          const isNew = start >= committed || stillActive;
          // Every word in a newly revealed block fades together (no stagger):
          // the whole block materialises from transparent to text colour.
          if (isNew) nextActive.set(start, stillActive ? (existingUntil as number) : nowMs + fadeMs);
          if (!isNew && !wrapOld) {
            // Growing tail: already-faded words render as plain text instead of
            // recreating stable spans on every pacing tick.
            result.push({ type: "text", value: part });
            continue;
          }
          result.push({
            type: "element",
            tagName: "span",
            properties: {
              className: isNew ? ["stream-word", "is-new"] : ["stream-word"],
              "data-stream-word": isNew ? "new" : "old",
            },
            children: [{ type: "text", value: part }],
          });
        }
        continue;
      }
      if (child.type === "element") {
        const tag = String(child.tagName || "").toLowerCase();
        if (skipAnimation || STREAM_WORD_SKIP_TAGS.has(tag)) {
          offset += countHastText(child);
          result.push(child);
          continue;
        }
        if (Array.isArray(child.children)) {
          result.push({ ...child, children: transformChildren(child.children, false) });
          continue;
        }
      }
      result.push(child);
    }
    return result;
  };

  tree.children = transformChildren(tree.children || [], false);
  tracker.nextChars = offset;
  tracker.nextActive = nextActive;
  return tree;
}


export interface StreamTextSegment {
  text: string;
  isWord: boolean;
  isNew: boolean;
  start: number;
}

/**
 * Plain-text counterpart to transformStreamWords (used for reasoning/thinking,
 * which is never parsed as Markdown). Returns whitespace as raw text and prose
 * words as segments tagged with the same shared block fade lifecycle.
 */
export function segmentStreamText(
  text: string,
  tracker: StreamWordTracker,
  nowMs: number,
  fadeMs: number = STREAM_WORD_FADE_MS,
): StreamTextSegment[] {
  let offset = 0;
  const committed = tracker.committedChars;
  const active = tracker.active;
  const nextActive = new Map<number, number>();
  const segments: StreamTextSegment[] = [];
  const parts = String(text ?? "").match(/\s+|\S+/g) || [];
  for (const part of parts) {
    if (/^\s+$/.test(part)) {
      segments.push({ text: part, isWord: false, isNew: false, start: offset });
      offset += part.length;
      continue;
    }
    const start = offset;
    offset += part.length;
    const existingUntil = active.get(start);
    const stillActive = existingUntil !== undefined && existingUntil > nowMs;
    const isNew = start >= committed || stillActive;
    if (isNew) nextActive.set(start, stillActive ? (existingUntil as number) : nowMs + fadeMs);
    segments.push({ text: part, isWord: true, isNew, start });
  }
  tracker.nextChars = offset;
  tracker.nextActive = nextActive;
  return segments;
}

export interface StreamTextTail {
  /** Already-settled plain prefix that keeps its DOM text node stable. */
  prefix: string;
  /** Fading tail segments; absolute `start` offsets stay stable across ticks. */
  segments: StreamTextSegment[];
}

/**
 * Streaming plain-text counterpart that only segments the fading suffix.
 * Everything before the earliest still-active word (and before the committed
 * offset) is returned as a plain prefix string, so long reasoning blocks do
 * not rebuild thousands of word spans on every pacing tick.
 */
export function segmentStreamTextTail(
  text: string,
  tracker: StreamWordTracker,
  nowMs: number,
  fadeMs: number = STREAM_WORD_FADE_MS,
): StreamTextTail {
  const source = String(text ?? "");
  const committed = tracker.committedChars;
  const active = tracker.active;
  let earliestActive = source.length;
  for (const [start, until] of active) {
    if (until > nowMs && start < earliestActive) earliestActive = start;
  }
  let limit = Math.min(committed, earliestActive);
  if (limit > source.length) limit = source.length;
  if (limit < 0) limit = 0;
  let prefixLen = limit;
  // Never slice a word in half: back up unless the cut is at a word edge.
  while (
    prefixLen > 0 &&
    prefixLen < source.length &&
    !/\s/.test(source[prefixLen - 1]) &&
    !/\s/.test(source[prefixLen])
  ) {
    prefixLen -= 1;
  }
  const nextActive = new Map<number, number>();
  const segments: StreamTextSegment[] = [];
  const parts = source.slice(prefixLen).match(/\s+|\S+/g) || [];
  let offset = prefixLen;
  for (const part of parts) {
    if (/^\s+$/.test(part)) {
      segments.push({ text: part, isWord: false, isNew: false, start: offset });
      offset += part.length;
      continue;
    }
    const start = offset;
    offset += part.length;
    const existingUntil = active.get(start);
    const stillActive = existingUntil !== undefined && existingUntil > nowMs;
    const isNew = start >= committed || stillActive;
    if (isNew) nextActive.set(start, stillActive ? (existingUntil as number) : nowMs + fadeMs);
    segments.push({ text: part, isWord: true, isNew, start });
  }
  tracker.nextChars = offset;
  tracker.nextActive = nextActive;
  return { prefix: source.slice(0, prefixLen), segments };
}

/**
 * Build a rehype plugin usable by react-markdown. One tracker belongs to one
 * rendered block instance; reset it when a new Markdown block becomes the tail.
 */
export function createStreamWordPlugin(
  tracker: StreamWordTracker,
  fadeMs: number = STREAM_WORD_FADE_MS,
  wrapOld: boolean = true,
) {
  return () => (tree: HastNode) => {
    const now = typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
    transformStreamWords(tree, tracker, now, fadeMs, wrapOld);
    return tree;
  };
}
