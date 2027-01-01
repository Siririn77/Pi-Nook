/**
 * Spotlight — pure universal command palette helpers.
 *
 * No Node, Electron or React imports: this module is bundled into the renderer
 * and unit-tested directly. It owns:
 *   - query parsing (`> commands`, `@ files`, `# facts`, plain universal);
 *   - deterministic ranking (exact/prefix > substring > fuzzy subsequence,
 *     recent-item boost, light timestamp recency, per-section caps);
 *   - highlighted match ranges and safe HTML escaping helpers;
 *   - result builders for actions, commands, settings, sessions, inbox, files
 *     and memory facts from injected providers;
 *   - localStorage helpers for spotlight recents.
 */
import { COMMAND_SPECS, commandLabel, type CommandContext, type CommandSpec } from "./commands";
import {
  SETTINGS_CATEGORIES,
  getSettingsCategory,
  searchSettings,
  type SettingsCategoryId,
  type SettingsSearchResult,
} from "./settings-registry";

export type SpotlightSection = "actions" | "sessions" | "settings" | "files" | "inbox" | "commands" | "recent";

export const SPOTLIGHT_SECTION_ORDER: SpotlightSection[] = [
  "recent",
  "actions",
  "commands",
  "inbox",
  "sessions",
  "files",
  "settings",
];

export type SpotlightMode = "all" | "actions" | "files" | "facts";

export interface SpotlightQuery {
  mode: SpotlightMode;
  query: string;
}

export interface HighlightRange {
  start: number;
  end: number;
}

export type SpotlightResultAction =
  | { type: "new-chat" }
  | { type: "quick-capture"; text?: string; kind?: string }
  | { type: "open-inbox"; itemId?: string }
  | { type: "open-settings"; category?: string; section?: string }
  | { type: "open-focus" }
  | { type: "start-focus" }
  | { type: "open-visual-capture"; tab?: "screen" | "windows" | "browser" | "paste"; startPicker?: boolean }
  | { type: "open-theme-studio" }
  | { type: "open-remote" }
  | { type: "open-ide" }
  | { type: "open-git" }
  | { type: "toggle-plan" }
  | { type: "open-command-deck" }
  | { type: "open-help"; topicId?: string }
  | { type: "open-whats-new"; version?: string }
  | { type: "replay-onboarding" }
  | { type: "command"; commandId: string }
  | {
      type: "open-session";
      sessionPath?: string | null;
      cwd: string;
      sessionId?: string | null;
      title?: string;
      name?: string | null;
    }
  | { type: "open-file"; path: string }
  | { type: "open-memory-fact"; factId: string }
  | { type: "search-recall"; query: string }
  | { type: "insert-composer"; text: string; itemId: string; itemKind: string }
  | { type: "toggle-inbox-item"; itemId: string };

export interface SpotlightResult {
  id: string;
  section: SpotlightSection;
  title: string;
  subtitle?: string;
  icon?: string;
  keywords?: string[];
  shortcut?: string;
  action: SpotlightResultAction;
  /** Legacy Command Deck `data-kind` compatibility marker. */
  dataKind?: string;
  highlights?: HighlightRange[];
  /** Optional group label override (e.g. "Search" for the Recall fallback). */
  groupLabel?: string;
  score?: number;
  /** Optional timestamp for recency boost (sessions/inbox). */
  updatedAt?: string;
}

export interface SpotlightActionDef {
  id: string;
  title: string;
  subtitle?: string;
  keywords?: string[];
  shortcut?: string;
  action: SpotlightResultAction;
  dataKind?: string;
}

export interface SpotlightSessionLite {
  path: string;
  id?: string;
  title?: string;
  name?: string | null;
  cwd: string;
  preview?: string;
  updatedAt?: string;
}

export interface SpotlightInboxLite {
  id: string;
  kind: string;
  text: string;
  title?: string;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
  done?: boolean;
  archived?: boolean;
}

export interface SpotlightFactLite {
  id: string;
  title: string;
  tags?: string[];
  snippet?: string;
  updatedAt?: string;
}

export interface SpotlightProviders {
  actions?: SpotlightActionDef[];
  commands?: CommandSpec[] | false;
  commandContext?: CommandContext;
  settings?: boolean | ((query: string, limit: number) => SettingsSearchResult[] | null);
  sessions?: SpotlightSessionLite[];
  inbox?: SpotlightInboxLite[];
  files?: string[];
  facts?: SpotlightFactLite[];
  recents?: string[];
  now?: number;
}

export interface SpotlightBuildOptions {
  perSection?: Partial<Record<SpotlightSection, number>>;
  includeQueryFallback?: boolean;
}

export const DEFAULT_SECTION_CAPS: Record<SpotlightSection, number> = {
  recent: 5,
  actions: 8,
  // Keep the full command catalog discoverable on an empty query so legacy
  // Command Deck entries (MCP, LSP, Skills, Swarm, …) remain reachable.
  commands: 48,
  inbox: 4,
  sessions: 4,
  files: 4,
  settings: 5,
};

const LEGACY_MODE_CAPS: Partial<Record<SpotlightSection, number>> = { commands: 20, files: 20 };
const FACT_MODE_CAPS: Partial<Record<SpotlightSection, number>> = { files: 30 };

const DEFAULT_COMMAND_CONTEXT: CommandContext = {
  browserOpen: false,
  terminalOpen: false,
  planActive: false,
  swarmModeActive: false,
};

export const SPOTLIGHT_RECENTS_KEY = "pi-nook-spotlight-recents-v1";
export const SPOTLIGHT_RECENTS_LIMIT = 16;
/** Prefix parser mirroring the Command Deck: `>commands`, `@files`, `#facts`. */
export function parseSpotlightQuery(raw: string): SpotlightQuery {
  const value = String(raw ?? "").trimStart();
  if (value.startsWith(">")) return { mode: "actions", query: value.slice(1).trim() };
  if (value.startsWith("@")) return { mode: "files", query: value.slice(1).trim() };
  if (value.startsWith("#")) return { mode: "facts", query: value.slice(1).trim() };
  return { mode: "all", query: value.trim() };
}

export function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeRegExp(value: string): string {
  return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mergeRanges(ranges: HighlightRange[]): HighlightRange[] {
  if (ranges.length <= 1) return ranges.filter((range) => range.end > range.start).map((range) => ({ ...range }));
  const sorted = ranges
    .filter((range) => range.end > range.start)
    .slice()
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: HighlightRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function fuzzyIndices(needle: string, haystack: string): number[] {
  if (!needle) return [];
  const positions: number[] = [];
  let index = 0;
  for (let i = 0; i < haystack.length && index < needle.length; i += 1) {
    if (haystack[i] === needle[index]) {
      positions.push(i);
      index += 1;
    }
  }
  return index === needle.length ? positions : [];
}

/**
 * Compute highlight ranges for a query against text.
 * Substring occurrences win; when nothing is a contiguous substring, a fuzzy
 * subsequence match marks the matched characters. Never returns overlapping
 * or out-of-bounds ranges.
 */
export function highlightRanges(text: string, query: string): HighlightRange[] {
  const source = String(text ?? "");
  const q = String(query ?? "").trim().toLowerCase();
  if (!source || !q) return [];
  const lower = source.toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  const ranges: HighlightRange[] = [];
  for (const token of tokens) {
    let from = 0;
    while (from < lower.length) {
      const at = lower.indexOf(token, from);
      if (at < 0) break;
      ranges.push({ start: at, end: at + token.length });
      from = at + Math.max(1, token.length);
    }
  }
  if (ranges.length > 0) return mergeRanges(ranges);
  const positions = fuzzyIndices(q.replace(/\s+/g, ""), lower);
  if (positions.length === 0) return [];
  const chars: HighlightRange[] = positions.map((position) => ({ start: position, end: position + 1 }));
  return mergeRanges(chars);
}

export interface MatchScore {
  /** Lower is better; -1 means no match. */
  score: number;
  matched: boolean;
}

function tokenScore(token: string, field: string, category: "title" | "keyword" | "subtitle"): number {
  const value = field.toLowerCase();
  if (!value || !token) return -1;
  const base = category === "title" ? 0 : category === "keyword" ? 14 : 30;
  if (value === token) return base;
  if (value.startsWith(token)) return base + 4;
  const wordStart = new RegExp(`(?:^|[\\s/_.:—-])${escapeRegExp(token)}`).test(value);
  if (wordStart) return base + 9;
  const at = value.indexOf(token);
  if (at >= 0) return base + 18;
  const positions = fuzzyIndices(token, value);
  if (positions.length > 0) {
    const gaps = positions.length > 1 ? positions[positions.length - 1] - positions[0] - (positions.length - 1) : 0;
    return base + 46 + Math.min(gaps, 12);
  }
  return -1;
}

/**
 * Score a candidate against a query. Lower is better; -1 = no match.
 * Ranking bands: exact/prefix (0-13) > substring (18-48) > fuzzy (46-72+).
 * Every query token must match at least one field.
 */
export function scoreSpotlightText(
  query: string,
  title: string,
  keywords: string[] = [],
  subtitle = "",
): number {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return 0;
  const tokens = q.split(/\s+/).filter(Boolean);
  let total = 0;
  for (const token of tokens) {
    let best = -1;
    const titleScore = tokenScore(token, title, "title");
    if (titleScore >= 0) best = titleScore;
    for (const keyword of keywords) {
      const score = tokenScore(token, keyword, "keyword");
      if (score >= 0 && (best < 0 || score < best)) best = score;
    }
    const subtitleScore = tokenScore(token, subtitle, "subtitle");
    if (subtitleScore >= 0 && (best < 0 || subtitleScore < best)) best = subtitleScore;
    if (best < 0) return -1;
    total += best;
  }
  if (String(title ?? "").trim().toLowerCase() === q) total -= 12;
  if (tokens.length > 1) {
    const hay = `${title} ${keywords.join(" ")} ${subtitle}`.toLowerCase();
    if (tokens.every((token) => hay.includes(token))) total -= 4;
  }
  return Math.max(0, total);
}

function timestampValue(value: string | number | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function recencyBoost(updatedAt: string | number | undefined, now: number): number {
  const ts = timestampValue(updatedAt);
  if (!ts || !now) return 0;
  const age = Math.max(0, now - ts);
  const thirtyDays = 30 * 24 * 60 * 60 * 1000;
  if (age >= thirtyDays) return 0;
  return Math.min(3, (1 - age / thirtyDays) * 3);
}

interface RankedCandidate {
  result: SpotlightResult;
  score: number;
  order: number;
}

/**
 * Rank candidate results: score (lower better), recency/recent-id boosts, then
 * original provider order for deterministic ties. Returns all candidates sorted.
 */
export function rankSpotlightCandidates(
  candidates: SpotlightResult[],
  query: string,
  options: { recents?: string[]; now?: number } = {},
): SpotlightResult[] {
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const recentSet = new Map<string, number>();
  (options.recents || []).forEach((id, index) => {
    if (!recentSet.has(id)) recentSet.set(id, index);
  });
  const ranked: RankedCandidate[] = [];
  candidates.forEach((candidate, order) => {
    const base = scoreSpotlightText(query, candidate.title, candidate.keywords || [], candidate.subtitle || "");
    if (base < 0) return;
    let score = base;
    if (recentSet.has(candidate.id)) score -= Math.max(1, 6 - (recentSet.get(candidate.id) || 0) * 0.5);
    ranked.push({ result: candidate, score, order });
  });
  ranked.sort((a, b) => a.score - b.score || a.order - b.order);
  return ranked.map(({ result, score }) => ({
    ...result,
    score: Math.round(score * 100) / 100,
    highlights: result.highlights ?? highlightRanges(result.title, query),
  }));
}

function capResultsBySection(
  results: SpotlightResult[],
  caps: Partial<Record<SpotlightSection, number>>,
): SpotlightResult[] {
  const counts: Partial<Record<SpotlightSection, number>> = {};
  const kept: SpotlightResult[] = [];
  for (const result of results) {
    const limit = caps[result.section] ?? DEFAULT_SECTION_CAPS[result.section] ?? 10;
    const used = counts[result.section] || 0;
    if (limit <= 0 || used >= limit) continue;
    counts[result.section] = used + 1;
    kept.push(result);
  }
  return kept;
}

export function groupSpotlightResults(results: SpotlightResult[]): Array<{ section: SpotlightSection; results: SpotlightResult[] }> {
  const groups = new Map<SpotlightSection, SpotlightResult[]>();
  for (const result of results) {
    if (!groups.has(result.section)) groups.set(result.section, []);
    groups.get(result.section)!.push(result);
  }
  const ordered: Array<{ section: SpotlightSection; results: SpotlightResult[] }> = [];
  for (const section of SPOTLIGHT_SECTION_ORDER) {
    const list = groups.get(section);
    if (list && list.length) ordered.push({ section, results: list });
    groups.delete(section);
  }
  for (const [section, list] of groups.entries()) {
    if (list.length) ordered.push({ section, results: list });
  }
  return ordered;
}

// ---------------------------------------------------------------------------
// Built-in Spotlight actions (safe store actions + Settings category deep links)
// ---------------------------------------------------------------------------

export const CORE_SPOTLIGHT_ACTIONS: SpotlightActionDef[] = [
  {
    id: "new-chat",
    title: "New chat",
    subtitle: "Start a fresh conversation",
    keywords: ["new", "chat", "session", "conversation"],
    shortcut: "Ctrl+N",
    action: { type: "new-chat" },
    dataKind: "action",
  },
  {
    id: "quick-capture",
    title: "Quick Capture",
    subtitle: "Capture a note, task, link, idea or snippet without losing flow",
    keywords: ["capture", "note", "task", "inbox", "hud", "quick", "jot"],
    shortcut: "Ctrl+Shift+Space",
    action: { type: "quick-capture" },
    dataKind: "action",
  },
  {
    id: "open-inbox",
    title: "Open Inbox",
    subtitle: "Browse captured notes, tasks, links, ideas and snippets",
    keywords: ["inbox", "notes", "tasks", "links", "ideas", "snippets", "capture"],
    action: { type: "open-inbox" },
    dataKind: "action",
  },
  {
    id: "open-settings",
    title: "Open Settings",
    subtitle: "Preferences, themes, models, permissions and more",
    keywords: ["settings", "preferences", "config", "options"],
    shortcut: "Ctrl+,",
    action: { type: "open-settings" },
    dataKind: "action",
  },
  {
    id: "theme-studio",
    title: "Theme Studio",
    subtitle: "Customize theme tokens with live preview",
    keywords: ["theme", "themes", "appearance", "palette", "colors", "studio"],
    action: { type: "open-theme-studio" },
    dataKind: "action",
  },
  {
    id: "remote-access",
    title: "Remote Access",
    subtitle: "Control surface, pairing, adapters and audit",
    keywords: ["remote", "telegram", "matrix", "mattermost", "wecom", "pairing", "devices"],
    action: { type: "open-remote" },
    dataKind: "action",
  },
  {
    id: "ide-mode",
    title: "IDE Mode",
    subtitle: "In-app editor with file tree, comments and proposals",
    keywords: ["ide", "editor", "files", "code", "workbench"],
    action: { type: "open-ide" },
    dataKind: "action",
  },
  {
    id: "git",
    title: "Git",
    subtitle: "Repository status, changed files and history",
    keywords: ["git", "repository", "branch", "diff", "commits", "changes"],
    action: { type: "open-git" },
    dataKind: "action",
  },
  {
    id: "toggle-plan",
    title: "Toggle Plan / Build mode",
    subtitle: "Switch planning-first and full-access modes",
    keywords: ["plan", "build", "mode", "toggle", "ask"],
    shortcut: "F3",
    action: { type: "toggle-plan" },
    dataKind: "action",
  },
  {
    id: "command-deck",
    title: "Open Command Deck",
    subtitle: "Classic palette with > actions, @ files and # facts",
    keywords: ["command", "deck", "palette", "classic"],
    shortcut: "F1",
    action: { type: "open-command-deck" },
    dataKind: "action",
  },
  {
    id: "focus-coach",
    title: "Focus Coach",
    subtitle: "Next Action suggestions and focus sessions",
    keywords: ["focus", "coach", "next", "action", "session", "timer", "history", "productivity"],
    action: { type: "open-focus" },
    dataKind: "action",
  },
  {
    id: "focus-session",
    title: "Start focus session",
    subtitle: "Start a focus block with breaks, stats and history",
    keywords: ["focus", "session", "start", "timer", "break", "pomodoro", "deep"],
    action: { type: "start-focus" },
    dataKind: "action",
  },
  {
    id: "visual-capture",
    title: "Capture visual context",
    subtitle: "Screenshot a screen or window, annotate and attach to the composer",
    keywords: ["capture", "screenshot", "visual", "image", "annotate", "redact", "clipboard", "screen", "window"],
    shortcut: "Ctrl+Shift+4",
    action: { type: "open-visual-capture" },
    dataKind: "action",
  },
  {
    id: "pick-browser-element",
    title: "Pick browser element",
    subtitle: "Select an element in the embedded browser as visual context",
    keywords: ["pick", "element", "browser", "selector", "inspect", "capture", "visual"],
    action: { type: "open-visual-capture", tab: "browser", startPicker: true },
    dataKind: "action",
  },
  {
    id: "help-center",
    title: "Help Center",
    subtitle: "Guides, keyboard shortcuts and quick actions",
    keywords: ["help", "docs", "guide", "documentation", "manual", "support", "faq", "shortcuts"],
    shortcut: "Ctrl+Shift+H",
    action: { type: "open-help" },
    dataKind: "action",
  },
  {
    id: "whats-new",
    title: "What's new",
    subtitle: "Highlights from v0.5.0 and v0.4.0",
    keywords: ["whats new", "what's new", "release", "changelog", "updates", "highlights", "v0.5.0"],
    action: { type: "open-whats-new" },
    dataKind: "action",
  },
  {
    id: "replay-onboarding",
    title: "Replay onboarding",
    subtitle: "Walk through the first-run tour again",
    keywords: ["onboarding", "tour", "replay", "welcome", "walkthrough"],
    action: { type: "replay-onboarding" },
    dataKind: "action",
  },
];

export const SPOTLIGHT_SETTINGS_CATEGORY_ACTIONS: SpotlightActionDef[] = SETTINGS_CATEGORIES.map((category) => ({
  id: `settings-category:${category.id}`,
  title: `Settings: ${category.label}`,
  subtitle: category.description,
  keywords: ["settings", category.id, category.label, ...(category.keywords || [])],
  action: { type: "open-settings", category: category.id },
  dataKind: "action",
}));

export const SPOTLIGHT_ACTIONS: SpotlightActionDef[] = [...CORE_SPOTLIGHT_ACTIONS, ...SPOTLIGHT_SETTINGS_CATEGORY_ACTIONS];

export function actionToResult(action: SpotlightActionDef): SpotlightResult {
  return {
    id: `action:${action.id}`,
    section: "actions",
    title: action.title,
    subtitle: action.subtitle,
    keywords: action.keywords || [],
    shortcut: action.shortcut,
    action: action.action,
    dataKind: action.dataKind || "action",
  };
}

export function buildActionCandidates(actions: SpotlightActionDef[] = SPOTLIGHT_ACTIONS): SpotlightResult[] {
  return actions.map(actionToResult);
}

// ---------------------------------------------------------------------------
// Injected providers -> candidate results
// ---------------------------------------------------------------------------

export function commandContextFromState(state: {
  browserOpen?: boolean;
  terminalOpen?: boolean;
  planActive?: boolean;
  swarmModeActive?: boolean;
}): CommandContext {
  return {
    browserOpen: Boolean(state.browserOpen),
    terminalOpen: Boolean(state.terminalOpen),
    planActive: Boolean(state.planActive),
    swarmModeActive: Boolean(state.swarmModeActive),
  };
}

export function buildCommandCandidates(
  specs: CommandSpec[] = COMMAND_SPECS,
  ctx: CommandContext = DEFAULT_COMMAND_CONTEXT,
): SpotlightResult[] {
  return specs.map((spec) => ({
    id: `command:${spec.id}`,
    section: "commands",
    title: commandLabel(spec, ctx),
    subtitle: spec.group,
    keywords: [spec.label, spec.id, spec.group || "", ...(spec.keywords || [])],
    shortcut: spec.shortcut,
    action: { type: "command", commandId: spec.id },
    dataKind: "action",
  }));
}

export function buildSettingsCandidates(
  query: string,
  searchFn: (query: string, limit: number) => SettingsSearchResult[] | null = (q, limit) => searchSettings(q, limit),
): SpotlightResult[] {
  const q = String(query ?? "").trim();
  if (!q) return [];
  const matches = searchFn(q, 20) || [];
  const results: SpotlightResult[] = [];
  for (const match of matches.slice(0, 20)) {
    const category = getSettingsCategory(match.category);
    const section = match.sectionId ? category?.sections.find((entry) => entry.id === match.sectionId) : undefined;
    const description = section?.description || category?.description || "";
    const result: SpotlightResult = {
      id: match.sectionId ? `setting:${match.category}:${match.sectionId}` : `setting:${match.category}`,
      section: "settings",
      title: match.sectionTitle || match.categoryLabel,
      subtitle: match.sectionId ? `${match.categoryLabel} · ${description}` : description,
      keywords: ["settings", "preferences", match.category, match.categoryLabel, match.sectionId || ""],
      action: {
        type: "open-settings",
        category: match.category as SettingsCategoryId,
        ...(match.sectionId ? { section: match.sectionId } : {}),
      },
      dataKind: "setting",
    };
    results.push(result);
  }
  return results;
}

export function buildSessionCandidates(sessions: SpotlightSessionLite[]): SpotlightResult[] {
  return sessions.map((session) => {
    const title = String(session.title || session.name || "Untitled chat").trim() || "Untitled chat";
    return {
      id: `session:${session.path}`,
      section: "sessions",
      title,
      subtitle: session.cwd || "",
      keywords: [session.name || "", session.cwd || "", session.preview || "", "chat", "session"],
      action: {
        type: "open-session",
        sessionPath: session.path,
        sessionId: session.id,
        cwd: session.cwd,
        title,
        name: session.name ?? null,
      },
      dataKind: "chat",
      updatedAt: session.updatedAt,
    };
  });
}

export function buildInboxCandidates(items: SpotlightInboxLite[]): SpotlightResult[] {
  const results: SpotlightResult[] = [];
  for (const item of items) {
    if (item.archived) continue;
    const firstLine = String(item.text || "").split("\n")[0].trim();
    const title = String(item.title || firstLine || "Untitled").slice(0, 120);
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const meta = [item.kind, item.done ? "done" : "", tags.slice(0, 3).map((tag) => `#${tag}`).join(" ")]
      .filter(Boolean)
      .join(" · ");
    results.push({
      id: `inbox:${item.id}`,
      section: "inbox",
      title,
      subtitle: `${meta}${item.text && item.title ? ` · ${firstLine.slice(0, 80)}` : ""}`,
      keywords: [item.kind, ...tags, item.text || ""],
      action: { type: "insert-composer", text: item.text, itemId: item.id, itemKind: item.kind },
      dataKind: "inbox",
      updatedAt: item.updatedAt || item.createdAt,
    });
  }
  return results;
}

export function buildFileCandidates(files: string[]): SpotlightResult[] {
  return files.map((filePath) => ({
    id: `file:${filePath}`,
    section: "files",
    title: filePath,
    subtitle: "Open in Workbench",
    keywords: ["file", "workspace", "path", filePath],
    action: { type: "open-file", path: filePath },
    dataKind: "file",
  }));
}

export function buildFactCandidates(facts: SpotlightFactLite[]): SpotlightResult[] {
  return facts.map((fact) => ({
    id: `fact:${fact.id}`,
    section: "files",
    title: fact.title,
    subtitle: fact.snippet ? fact.snippet.replace(/\[|\]/g, "").slice(0, 90) : (fact.tags || []).slice(0, 3).join(", "),
    keywords: ["fact", "memory", ...(fact.tags || [])],
    action: { type: "open-memory-fact", factId: fact.id },
    dataKind: "fact",
  }));
}

function timestampForResult(result: SpotlightResult): string | number | undefined {
  return result.updatedAt;
}

export function buildSpotlightResults(
  rawQuery: string | SpotlightQuery,
  providers: SpotlightProviders = {},
  options: SpotlightBuildOptions = {},
): SpotlightResult[] {
  const parsed =
    typeof rawQuery === "string"
      ? parseSpotlightQuery(rawQuery)
      : { mode: rawQuery.mode, query: String(rawQuery.query ?? "").trim() };
  const mode = parsed.mode;
  const query = parsed.query;
  const now = typeof providers.now === "number" && Number.isFinite(providers.now) ? providers.now : Date.now();
  const recents = Array.isArray(providers.recents) ? providers.recents : [];
  const ctx = providers.commandContext || DEFAULT_COMMAND_CONTEXT;
  const specs = providers.commands === false ? [] : providers.commands === undefined ? COMMAND_SPECS : providers.commands;
  const settingsFn =
    providers.settings === false
      ? null
      : typeof providers.settings === "function"
        ? providers.settings
        : (q: string, limit: number) => searchSettings(q, limit);

  let candidates: SpotlightResult[] = [];
  let caps: Partial<Record<SpotlightSection, number>> = options.perSection || {};

  if (mode === "actions") {
    candidates = buildCommandCandidates(specs, ctx);
    caps = { ...LEGACY_MODE_CAPS, ...(options.perSection || {}) };
  } else if (mode === "files") {
    candidates = buildFileCandidates(providers.files || []);
    caps = { ...LEGACY_MODE_CAPS, ...(options.perSection || {}) };
  } else if (mode === "facts") {
    candidates = buildFactCandidates(providers.facts || []);
    caps = { ...FACT_MODE_CAPS, ...(options.perSection || {}) };
  } else {
    const actionCandidates = buildActionCandidates(providers.actions || SPOTLIGHT_ACTIONS);
    const commandCandidates = buildCommandCandidates(specs, ctx);
    const sessionCandidates = buildSessionCandidates(providers.sessions || []);
    const inboxCandidates = buildInboxCandidates(providers.inbox || []);
    candidates = [...actionCandidates, ...commandCandidates, ...inboxCandidates, ...sessionCandidates];
    if (query && settingsFn) candidates.push(...buildSettingsCandidates(query, settingsFn));
    if (query && providers.files && providers.files.length) candidates.push(...buildFileCandidates(providers.files));
    caps = { ...DEFAULT_SECTION_CAPS, ...(options.perSection || {}) };
  }

  // Score every candidate and attach recency/boost information.
  const recentIndex = new Map<string, number>();
  recents.forEach((id, index) => {
    if (!recentIndex.has(id)) recentIndex.set(id, index);
  });
  const scored: Array<{ result: SpotlightResult; score: number; order: number }> = [];
  candidates.forEach((candidate, order) => {
    const base = scoreSpotlightText(query, candidate.title, candidate.keywords || [], candidate.subtitle || "");
    if (base < 0) return;
    let score = base;
    if (recentIndex.has(candidate.id)) score -= Math.max(1, 6 - (recentIndex.get(candidate.id) || 0) * 0.5);
    score -= recencyBoost(timestampForResult(candidate), now);
    scored.push({ result: candidate, score, order });
  });
  scored.sort((a, b) => a.score - b.score || a.order - b.order);
  const ranked: SpotlightResult[] = scored.map(({ result, score }) => ({
    ...result,
    score: Math.round(score * 100) / 100,
    highlights: highlightRanges(result.title, query),
  }));

  // Legacy modes: cap and return directly (files mode also honors limit).
  if (mode !== "all") {
    if (mode === "files" && query) {
      // Prefer shorter/prefix-matching paths for deterministic file ranking.
      const sorted = ranked.slice();
      return capResultsBySection(sorted, caps);
    }
    return capResultsBySection(ranked, caps);
  }

  // Build a Recent group for resolved recents when the query is empty.
  const recentResults: SpotlightResult[] = [];
  if (!query && recents.length) {
    for (const id of recents) {
      const found = ranked.find((result) => result.id === id);
      if (!found) continue;
      if (recentResults.some((entry) => entry.id === id)) continue;
      recentResults.push({ ...found, section: "recent", score: found.score });
      if (recentResults.length >= (caps.recent ?? DEFAULT_SECTION_CAPS.recent)) break;
    }
  }

  const primary: SpotlightResult[] = [];
  if (recentResults.length) primary.push(...recentResults);
  // Section caps apply to non-recent sections; recent is handled above.
  const capped = capResultsBySection(ranked, { ...caps, recent: 0 });
  primary.push(...capped);

  // Keep section order deterministic: Recent first, then configured order.
  const bySection = new Map<SpotlightSection, SpotlightResult[]>();
  for (const result of primary) {
    if (!bySection.has(result.section)) bySection.set(result.section, []);
    bySection.get(result.section)!.push(result);
  }
  const ordered: SpotlightResult[] = [];
  for (const section of SPOTLIGHT_SECTION_ORDER) {
    const list = bySection.get(section);
    if (list) ordered.push(...list);
  }
  // Anything after section caps (shouldn't happen) is omitted intentionally.

  const includeFallback = options.includeQueryFallback !== false && mode === "all" && query.length > 0;
  if (includeFallback) {
    ordered.push({
      id: `recall:${query.toLowerCase()}`,
      section: "recent",
      title: `Search all chats for “${query}”`,
      subtitle: "Full-text search across every branch",
      keywords: ["recall", "search", "chats", "history", query],
      action: { type: "search-recall", query },
      dataKind: "query",
      groupLabel: "Search",
      highlights: highlightRanges(query, query),
    });
  }
  return ordered;
}

/** True when results contain at least one non-fallback match. */
export function hasPrimarySpotlightResults(results: SpotlightResult[]): boolean {
  return results.some((result) => result.dataKind !== "query");
}

export interface SpotlightRecentStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultRecentStorage(): SpotlightRecentStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSpotlightRecents(storage: SpotlightRecentStorage | null = defaultRecentStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SPOTLIGHT_RECENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const value of parsed) {
      if (typeof value !== "string" || !value || seen.has(value)) continue;
      seen.add(value);
      ids.push(value);
      if (ids.length >= SPOTLIGHT_RECENTS_LIMIT) break;
    }
    return ids;
  } catch {
    return [];
  }
}

export function saveSpotlightRecents(storage: SpotlightRecentStorage | null, ids: string[]): void {
  if (!storage) return;
  try {
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const value of ids) {
      if (typeof value !== "string" || !value || seen.has(value)) continue;
      seen.add(value);
      clean.push(value);
      if (clean.length >= SPOTLIGHT_RECENTS_LIMIT) break;
    }
    storage.setItem(SPOTLIGHT_RECENTS_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage failures
  }
}

export function rememberSpotlightRecent(current: string[], id: string, limit = SPOTLIGHT_RECENTS_LIMIT): string[] {
  if (!id) return current.slice(0, limit);
  return [id, ...current.filter((entry) => entry !== id)].slice(0, Math.max(0, limit));
}

export function recordSpotlightRecent(
  id: string,
  storage: SpotlightRecentStorage | null = defaultRecentStorage(),
): string[] {
  const next = rememberSpotlightRecent(loadSpotlightRecents(storage), id);
  saveSpotlightRecents(storage, next);
  return next;
}
