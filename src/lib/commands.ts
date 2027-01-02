export interface CommandDefinition {
  id: string;
  label: string;
  keywords?: string[];
  shortcut?: string;
  group?: string;
}

export interface CommandContext {
  browserOpen: boolean;
  terminalOpen: boolean;
  planActive: boolean;
  swarmModeActive: boolean;
}

export interface CommandSpec extends CommandDefinition {
  keywords: string[];
  group: string;
  dynamicLabel?: (ctx: CommandContext) => string;
}

export type DeckMode = "all" | "actions" | "files" | "facts";

export interface DeckQuery {
  mode: DeckMode;
  query: string;
}

export const RECENT_COMMANDS_KEY = "pi-nook-command-recents-v1";
export const RECENT_COMMANDS_LIMIT = 12;

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let index = 0;
  for (let i = 0; i < haystack.length && index < needle.length; i += 1) {
    if (haystack[i] === needle[index]) index += 1;
  }
  return index === needle.length;
}

/** Lightweight matcher used by the palette and reused by the v0.3 Command Deck. */
export function matchesCommandQuery(query: string, fields: string[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  const haystack = fields.join(" ").toLowerCase();
  return tokens.every((token) => haystack.includes(token) || isSubsequence(token, haystack));
}

/** Prefix parser for the Command Deck: `>action`, `@file`, `#fact` or free text. */
export function parseDeckQuery(raw: string): DeckQuery {
  const value = String(raw || "").trimStart();
  if (value.startsWith(">")) return { mode: "actions", query: value.slice(1).trim() };
  if (value.startsWith("@")) return { mode: "files", query: value.slice(1).trim() };
  if (value.startsWith("#")) return { mode: "facts", query: value.slice(1).trim() };
  return { mode: "all", query: value.trim() };
}

export const COMMAND_SPECS: CommandSpec[] = [
  { id: "new", label: "New chat", keywords: ["new", "session", "chat", "create"], shortcut: "Ctrl+N", group: "Session" },
  { id: "recall", label: "Search all chats (Recall)", keywords: ["recall", "search", "history", "chats", "find"], shortcut: "Ctrl+Shift+F", group: "Search" },
  { id: "chat-history", label: "Open chat history", keywords: ["chat", "history", "transcript", "messages", "conversation", "your messages"], group: "Search" },
  { id: "spotlight", label: "Spotlight", keywords: ["spotlight", "search", "command", "palette", "everything", "actions", "settings", "inbox"], shortcut: "Ctrl+K", group: "Search" },
  { id: "quick-capture", label: "Quick Capture", keywords: ["quick", "capture", "note", "task", "link", "idea", "snippet", "inbox", "jot"], shortcut: "Ctrl+Shift+Space", group: "Capture" },
  { id: "inbox", label: "Open Inbox", keywords: ["inbox", "notes", "tasks", "links", "ideas", "snippets", "capture"], group: "Capture" },
  { id: "reader", label: "Reading Mode", keywords: ["reader", "reading", "read", "bionic", "ruler", "dyslexia", "accessibility", "focus"], shortcut: "Ctrl+Shift+M", group: "View" },
  { id: "workbench", label: "Open Workbench", keywords: ["workbench", "inspector", "files", "changes", "diagnostics", "memory", "history"], group: "Inspect" },
  { id: "workbench-files", label: "Workbench: Files", keywords: ["workbench", "files", "workspace", "browse"], group: "Inspect" },
  { id: "workbench-changes", label: "Workbench: Changes", keywords: ["workbench", "git", "changes", "diff"], group: "Inspect" },
  { id: "workbench-diagnostics", label: "Workbench: Diagnostics", keywords: ["workbench", "diagnostics", "lsp", "errors"], group: "Inspect" },
  { id: "workbench-memory", label: "Workbench: Memory", keywords: ["workbench", "memory", "facts"], group: "Inspect" },
  { id: "workbench-history", label: "Workbench: History", keywords: ["workbench", "history", "timeline", "flight", "recall"], group: "Inspect" },
  { id: "browser", label: "Open browser", keywords: ["browser", "web", "toggle"], shortcut: "Ctrl+Shift+B", group: "Panels", dynamicLabel: (ctx) => (ctx.browserOpen ? "Hide browser" : "Open browser") },
  { id: "workspace", label: "Open workspace folder…", keywords: ["workspace", "folder", "project", "directory"], group: "Workspace" },
  { id: "sidebar", label: "Toggle sidebar", keywords: ["sidebar", "toggle", "layout"], shortcut: "Ctrl+B", group: "View" },
  { id: "plan", label: "Enter plan mode", keywords: ["plan", "mode", "toggle", "build"], shortcut: "F3", group: "Modes", dynamicLabel: (ctx) => (ctx.planActive ? "Exit plan mode" : "Enter plan mode") },
  { id: "plan-view", label: "Open plan", keywords: ["plan", "view", "open"], shortcut: "Ctrl+1 · F4", group: "Panels" },
  { id: "todo", label: "Open todo", keywords: ["todo", "tasks", "open"], shortcut: "Ctrl+2 · F2", group: "Panels" },
  { id: "memory", label: "Open memory editor", keywords: ["memory", "facts", "docs", "editor", "open"], shortcut: "Ctrl+3", group: "Panels" },
  { id: "context", label: "Open context", keywords: ["context", "tokens", "usage", "compaction"], shortcut: "Ctrl+4", group: "Panels" },
  { id: "git", label: "Open git repository", keywords: ["git", "repository", "branch", "commits"], shortcut: "Ctrl+5", group: "Panels" },
  { id: "rewind", label: "Open file checkpoints (Rewind)", keywords: ["rewind", "checkpoints", "restore", "files", "history"], shortcut: "Ctrl+6", group: "Panels" },
  { id: "stage", label: "Open Nocturne Stage", keywords: ["stage", "rehearsal", "worktree", "promote", "discard", "take"], group: "Panels" },
  { id: "chronicle", label: "Open Chronicle timeline", keywords: ["chronicle", "timeline", "tree", "scrub", "branch", "history"], group: "Panels" },
  { id: "flight", label: "Open Flight Recorder", keywords: ["flight", "recorder", "timeline", "history", "trace"], shortcut: "Ctrl+7", group: "Panels" },
  { id: "mcp", label: "Open MCP servers", keywords: ["mcp", "servers", "integrations"], group: "Integrations" },
  { id: "diagnostics", label: "Open LSP diagnostics", keywords: ["diagnostics", "lsp", "errors", "warnings", "integrations"], group: "Integrations" },
  { id: "skills", label: "Open skills", keywords: ["skills", "integrations", "agent"], group: "Integrations" },
  { id: "terminal", label: "Open terminal", keywords: ["terminal", "bash", "shell", "toggle"], shortcut: "Ctrl+`", group: "Panels", dynamicLabel: (ctx) => (ctx.terminalOpen ? "Hide terminal" : "Open terminal") },
  { id: "swarm", label: "Open Swarm Mission Control", keywords: ["swarm", "mission", "control", "agents", "subagents"], shortcut: "F6", group: "Swarm" },
  { id: "swarm-office", label: "Open Nook Office", keywords: ["swarm", "office", "nook", "agents", "subagents"], shortcut: "F6", group: "Swarm" },
  { id: "swarm-mode", label: "Turn on Swarm mode", keywords: ["swarm", "mode", "toggle", "sole", "delegation"], group: "Swarm", dynamicLabel: (ctx) => (ctx.swarmModeActive ? "Turn off Swarm mode" : "Turn on Swarm mode") },
  { id: "providers", label: "Providers & Models…", keywords: ["provider", "providers", "llm", "api key", "gateway", "models", "setup", "connect"], group: "Agent" },
  { id: "profiles", label: "Agent profiles…", keywords: ["profile", "profiles", "persona", "soul", "identity", "clone", "agent"], group: "Agent" },
  { id: "doctor", label: "Run Doctor", keywords: ["doctor", "health", "diagnostics", "check", "troubleshoot", "config"], group: "App" },
  { id: "model", label: "Switch model…", keywords: ["model", "provider", "switch"], group: "Agent" },
  { id: "thinking", label: "Switch reasoning level…", keywords: ["reasoning", "thinking", "level", "switch"], group: "Agent" },
  { id: "rename", label: "Rename chat…", keywords: ["rename", "title", "chat"], group: "Session" },
  { id: "clone", label: "Clone session", keywords: ["clone", "duplicate", "session"], group: "Session" },
  { id: "fork", label: "Fork from a prompt…", keywords: ["fork", "branch", "prompt", "session"], group: "Session" },
  { id: "compact", label: "Compact context", keywords: ["compact", "context", "compress", "summarize"], group: "Context" },
  { id: "export", label: "Export session as HTML", keywords: ["export", "html", "save", "session"], group: "Session" },
  { id: "stats", label: "Refresh stats", keywords: ["stats", "refresh", "tokens", "cost"], group: "Context" },
  { id: "import-sessions", label: "Import sessions from Pi", keywords: ["import", "migrate", "sessions", "pi"], group: "Workspace" },
  { id: "reload", label: "Reload Pi Nook", keywords: ["reload", "restart", "refresh"], shortcut: "F5", group: "App" },
  { id: "shortcuts", label: "Keyboard shortcuts", keywords: ["keyboard", "shortcuts", "keys", "help"], group: "App" },
  { id: "help", label: "Help Center", keywords: ["help", "docs", "guide", "documentation", "manual", "support", "faq"], shortcut: "Ctrl+Shift+H", group: "Help" },
  { id: "whats-new", label: "What's new", keywords: ["whats new", "what's new", "release", "changelog", "updates", "highlights"], group: "Help" },
  { id: "replay-onboarding", label: "Replay onboarding", keywords: ["onboarding", "tour", "replay", "welcome", "walkthrough"], group: "Help" },
  { id: "theme-studio", label: "Theme Studio", keywords: ["theme", "themes", "appearance", "palette", "colors", "studio", "customize"], group: "App" },
  { id: "settings", label: "Settings", keywords: ["settings", "preferences", "config"], shortcut: "Ctrl+,", group: "App" },
  { id: "about", label: "About Pi Nook", keywords: ["about", "version", "credit"], group: "App" },
];

export const COMMAND_BY_ID: Record<string, CommandSpec> = Object.fromEntries(COMMAND_SPECS.map((spec) => [spec.id, spec]));

export function commandLabel(spec: CommandSpec, ctx: CommandContext): string {
  return spec.dynamicLabel ? spec.dynamicLabel(ctx) : spec.label;
}

function commandMatchScore(spec: CommandSpec, ctx: CommandContext, q: string): number {
  const label = commandLabel(spec, ctx).toLowerCase();
  const baseLabel = spec.label.toLowerCase();
  const id = spec.id.toLowerCase();
  const keywords = (spec.keywords || []).map((keyword) => keyword.toLowerCase());
  if (label === q || baseLabel === q || id === q) return 0;
  if (label.startsWith(q) || baseLabel.startsWith(q)) return 1;
  if (keywords.some((keyword) => keyword === q)) return 2;
  if (id.startsWith(q) || keywords.some((keyword) => keyword.startsWith(q))) return 3;
  if (label.includes(q) || baseLabel.includes(q)) return 4;
  if (keywords.some((keyword) => keyword.includes(q))) return 5;
  if (id.includes(q)) return 6;
  if (!matchesCommandQuery(q, [label, baseLabel, id, spec.group, ...keywords])) return -1;
  return 7;
}

export function filterCommandSpecs(query: string, ctx: CommandContext, specs: CommandSpec[] = COMMAND_SPECS): CommandSpec[] {
  const q = query.trim().toLowerCase();
  if (!q) return specs.slice();
  const scored: Array<{ spec: CommandSpec; score: number; index: number }> = [];
  specs.forEach((spec, index) => {
    const score = commandMatchScore(spec, ctx, q);
    if (score >= 0) scored.push({ spec, score, index });
  });
  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.map((entry) => entry.spec);
}

export function rememberRecentCommand(current: string[], id: string, limit = RECENT_COMMANDS_LIMIT): string[] {
  if (!id) return current.slice(0, limit);
  const next = [id, ...current.filter((item) => item !== id)];
  return next.slice(0, Math.max(0, limit));
}

type RecentStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

function defaultRecentStorage(): RecentStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadRecentCommands(storage: RecentStorage | null = defaultRecentStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_COMMANDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const value of parsed) {
      if (typeof value !== "string" || !value || seen.has(value)) continue;
      seen.add(value);
      ids.push(value);
      if (ids.length >= RECENT_COMMANDS_LIMIT) break;
    }
    return ids;
  } catch {
    return [];
  }
}

export function saveRecentCommands(storage: RecentStorage | null, ids: string[]): void {
  if (!storage) return;
  try {
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const value of ids) {
      if (typeof value !== "string" || !value || seen.has(value)) continue;
      seen.add(value);
      clean.push(value);
      if (clean.length >= RECENT_COMMANDS_LIMIT) break;
    }
    storage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(clean));
  } catch {}
}

export function recordRecentCommand(id: string, storage: RecentStorage | null = defaultRecentStorage()): string[] {
  const next = rememberRecentCommand(loadRecentCommands(storage), id);
  saveRecentCommands(storage, next);
  return next;
}
