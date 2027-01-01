/**
 * Settings registry — pure, renderer-safe canonical model for Pi Nook settings.
 *
 * This module has no DOM/Node/React dependencies (only the pure reading helpers)
 * so it can be bundled into both the renderer and the Electron main process. It owns:
 *   - the ordered Settings 3.0 category/section catalog and legacy mappings;
 *   - deterministic category/section search and deep-link validation;
 *   - UiPrefs defaults, lenient load normalization and strict IPC patch parsing.
 */
import {
  DEFAULT_READING_PREFS,
  isReadingLetterSpacing,
  isReadingLineHeight,
  isReadingWidth,
  isValidReaderFontSize,
  type ReadingLetterSpacing,
  type ReadingLineHeight,
  type ReadingWidth,
} from "./reading";

export type SettingsCategoryId =
  | "general"
  | "appearance"
  | "focus"
  | "language"
  | "chat"
  | "agent"
  | "routines"
  | "models"
  | "permissions"
  | "secrets"
  | "memory"
  | "extensions"
  | "integrations"
  | "editor"
  | "voice"
  | "accessibility"
  | "remote"
  | "about";

export const LEGACY_SETTINGS_CATEGORY_IDS = ["diagnostics", "advanced"] as const;
export type LegacySettingsCategoryId = (typeof LEGACY_SETTINGS_CATEGORY_IDS)[number];

export const LEGACY_SETTINGS_CATEGORY_MAP: Readonly<Record<LegacySettingsCategoryId, SettingsCategoryId>> = {
  diagnostics: "about",
  advanced: "about",
};

export interface SettingsSectionDef {
  id: string;
  title: string;
  description?: string;
  keywords?: string[];
  /** Reserved for future surface sections shipped in a later step. */
  shell?: boolean;
}

export interface SettingsCategoryDef {
  id: SettingsCategoryId;
  label: string;
  description: string;
  icon: string;
  keywords: string[];
  sections: SettingsSectionDef[];
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryDef[] = [
  {
    id: "general",
    label: "General",
    description: "Startup, notifications and application updates.",
    icon: "adjustments",
    keywords: ["general", "startup", "notifications", "updates", "basics", "preferences"],
    sections: [
      {
        id: "startup",
        title: "Startup",
        description: "Startup behavior, restore last session and launch options.",
        keywords: ["launch", "boot", "restore", "last session", "workspace", "open"],
      },
      {
        id: "notifications",
        title: "Notifications",
        description: "Native desktop notifications and alert behavior.",
        keywords: ["native", "alerts", "toasts", "sound", "desktop"],
      },
      {
        id: "updates",
        title: "Updates",
        description: "Application updates, release channel and what's new.",
        keywords: ["upgrade", "release", "changelog", "whats new", "version"],
      },
    ],
  },
  {
    id: "appearance",
    label: "Appearance & Themes",
    description: "Themes, Theme Studio, Nook style and interface density.",
    icon: "palette",
    keywords: ["appearance", "theme", "themes", "look", "colors", "palette", "style", "density"],
    sections: [
      {
        id: "themes",
        title: "Themes",
        description: "App theme, color scheme and surface palette.",
        keywords: ["theme", "dark", "light", "palette", "nocturne", "color", "scheme"],
      },
      {
        id: "theme-studio",
        title: "Theme Studio",
        description: "Create and customize theme tokens with live preview.",
        keywords: ["studio", "editor", "custom", "tokens", "preview", "design", "colors"],
      },
      {
        id: "nook-style",
        title: "Nook Style",
        description: "Nook companion and Nook Office palette customization.",
        keywords: ["nook", "companion", "office", "palette", "colors", "presets"],
      },
      {
        id: "density",
        title: "Density",
        description: "Interface spacing and compactness.",
        keywords: ["compact", "comfortable", "spacious", "spacing", "layout"],
      },
    ],
  },
  {
    id: "focus",
    label: "Focus & Coach",
    description: "Next action, session focus and quiet notifications.",
    icon: "target",
    keywords: ["focus", "coach", "next action", "sessions", "quiet", "productivity"],
    sections: [
      {
        id: "next-action",
        title: "Next Action",
        description: "Focus strip and suggested next action.",
        keywords: ["focus", "next", "action", "strip", "coach", "suggestion"],
      },
      {
        id: "sessions",
        title: "Sessions",
        description: "Session focus behavior and running states.",
        keywords: ["session", "running", "busy", "active"],
      },
      {
        id: "notifications",
        title: "Focus Notifications",
        description: "Quiet notifications while focusing.",
        keywords: ["quiet", "dnd", "alerts", "mute"],
      },
    ],
  },
  {
    id: "language",
    label: "Language & Region",
    description: "UI language, locale packs and regional formats.",
    icon: "language",
    keywords: ["language", "locale", "region", "translation", "i18n", "formats"],
    sections: [
      {
        id: "ui-language",
        title: "UI Language",
        description: "Language of the Pi Nook interface.",
        keywords: ["language", "locale", "english", "russian", "chinese", "translation", "i18n"],
      },
      {
        id: "locale-packs",
        title: "Locale Packs",
        description: "Install and manage language packs.",
        keywords: ["language", "pack", "translation", "download", "custom", "locale"],
      },
      {
        id: "formats",
        title: "Formats",
        description: "Date, time, number and region formats.",
        keywords: ["date", "time", "number", "timezone", "region", "currency", "format"],
      },
    ],
  },
  {
    id: "chat",
    label: "Chat & Composer",
    description: "Composer layout, messages, context usage and chat behavior.",
    icon: "message",
    keywords: ["chat", "composer", "messages", "context", "conversation", "prompt"],
    sections: [
      {
        id: "composer",
        title: "Composer",
        description: "Composer layout, attachments and send behavior.",
        keywords: ["input", "prompt", "attachments", "send", "steer", "queue", "editor"],
      },
      {
        id: "messages",
        title: "Messages",
        description: "Message rendering, markdown and code blocks.",
        keywords: ["markdown", "code", "rendering", "stream", "bubbles", "message"],
      },
      {
        id: "context-usage",
        title: "Context Usage",
        description: "Context meter and token usage display.",
        keywords: ["tokens", "context", "usage", "meter", "budget", "window"],
      },
      {
        id: "behavior",
        title: "Chat Behavior",
        description: "Auto-scroll, editing, retries and conversation defaults.",
        keywords: ["scroll", "edit", "retry", "history", "behavior", "defaults"],
      },
    ],
  },
  {
    id: "agent",
    label: "Agent & Delegation",
    description: "Delegation, permissions summary, tools and agent loop.",
    icon: "bot",
    keywords: ["agent", "delegation", "swarm", "subagent", "tools", "loop", "thinking"],
    sections: [
      {
        id: "delegation",
        title: "Delegation",
        description: "Swarm and subagent delegation behavior.",
        keywords: ["swarm", "subagent", "agents", "concurrency", "isolation", "delegate"],
      },
      {
        id: "permissions-summary",
        title: "Permissions Summary",
        description: "Overview of active permission and sandbox policy.",
        keywords: ["policy", "approval", "sandbox", "safety", "permissions"],
      },
      {
        id: "tools",
        title: "Tools",
        description: "Tool availability and tool catalog behavior.",
        keywords: ["catalog", "tool", "selection", "capabilities", "codemode"],
      },
      {
        id: "loop",
        title: "Agent Loop",
        description: "Agent loop, steering, follow-up modes and thinking.",
        keywords: ["steering", "followup", "follow-up", "thinking", "loop", "streaming"],
      },
    ],
  },
  {
    id: "routines",
    label: "Routines & Automations",
    description: "Scheduled routines, triggers and run history.",
    icon: "clock",
    keywords: ["routines", "automations", "schedules", "triggers", "jobs"],
    sections: [
      {
        id: "list",
        title: "Routines",
        description: "Scheduled and automated routines.",
        keywords: ["automation", "tasks", "schedule", "jobs", "routine"],
      },
      {
        id: "triggers",
        title: "Triggers",
        description: "Triggers that start routines automatically.",
        keywords: ["events", "cron", "webhook", "trigger"],
      },
      {
        id: "run-history",
        title: "Run History",
        description: "History of routine runs and outcomes.",
        keywords: ["runs", "log", "history", "results"],
        shell: true,
      },
    ],
  },
  {
    id: "models",
    label: "Models & Providers",
    description: "Default models, providers and routing.",
    icon: "cpu",
    keywords: ["models", "providers", "llm", "defaults", "routing", "thinking"],
    sections: [
      {
        id: "defaults",
        title: "Defaults",
        description: "Default provider, model and thinking level.",
        keywords: ["provider", "model", "thinking", "default", "session"],
      },
      {
        id: "providers",
        title: "Providers",
        description: "Provider connections, API keys and model discovery.",
        keywords: ["openai", "anthropic", "ollama", "api key", "endpoint", "models", "provider"],
      },
      {
        id: "routing",
        title: "Model Routing",
        description: "Task-based model routing rules and local usage budgets.",
        keywords: ["route", "fallback", "task", "rules", "routing", "usage", "budget", "cost"],
      },
    ],
  },
  {
    id: "permissions",
    label: "Permissions & Sandbox",
    description: "Permission modes, tool rules, Bash presets and sandbox.",
    icon: "shield",
    keywords: ["permissions", "sandbox", "approval", "rules", "bash", "policy", "security"],
    sections: [
      {
        id: "mode",
        title: "Permission Mode",
        description: "Ask, smart or never-ask approval mode.",
        keywords: ["approval", "ask", "smart", "never-ask", "policy", "mode"],
      },
      {
        id: "tool-rules",
        title: "Tool Rules",
        description: "Per-tool allow, ask and deny rules.",
        keywords: ["allow", "deny", "tools", "rules", "decision"],
      },
      {
        id: "bash-presets",
        title: "Bash Presets",
        description: "Command presets and shell rules.",
        keywords: ["shell", "command", "presets", "bash", "rules"],
      },
      {
        id: "sandbox",
        title: "Sandbox",
        description: "Filesystem and network sandbox settings.",
        keywords: ["bwrap", "network", "filesystem", "read-only", "workspace-write", "isolation"],
      },
    ],
  },
  {
    id: "secrets",
    label: "Secrets & Vault",
    description: "Secrets vault, environment, SSH/FTP access profiles and backup.",
    icon: "key",
    keywords: ["secrets", "vault", "keys", "tokens", "credentials", "env", "backup", "ssh", "ftp", "sftp", "ftps", "access vault", "connections"],
    sections: [
      {
        id: "vault",
        title: "Vault",
        description: "Encrypted secrets vault for provider keys and tokens.",
        keywords: ["secrets", "keys", "tokens", "credentials", "vault", "encrypted"],
      },
      {
        id: "env",
        title: "Environment",
        description: "Environment variables exposed to the agent.",
        keywords: ["env", "variables", "api key", "environment"],
      },
      {
        id: "backup",
        title: "Backup",
        description: "Backup and restore secrets safely.",
        keywords: ["export", "import", "restore", "backup"],
      },
      {
        id: "access-vault",
        title: "SSH & FTP Access Vault",
        description: "Write-only encrypted SSH, SFTP, FTP and FTPS connection profiles.",
        keywords: ["ssh", "sftp", "ftp", "ftps", "access vault", "connections", "hosts", "servers", "credentials", "private key", "password", "write-only"],
      },
    ],
  },
  {
    id: "memory",
    label: "Memory & Context",
    description: "Memory docs, facts, project map and context.",
    icon: "brain",
    keywords: ["memory", "context", "facts", "project map", "docs", "knowledge"],
    sections: [
      {
        id: "memory-docs",
        title: "Memory Docs",
        description: "Protected memory documents and core context.",
        keywords: ["soul", "user", "agents", "docs", "protected", "memory"],
      },
      {
        id: "facts",
        title: "Facts",
        description: "Durable memory facts, search and curation.",
        keywords: ["facts", "knowledge", "sqlite", "curation", "tags"],
      },
      {
        id: "project-map",
        title: "Project Map",
        description: "Deterministic repository map and regeneration.",
        keywords: ["map", "project", "init", "scan", "repository"],
      },
      {
        id: "context",
        title: "Context",
        description: "Context snapshots and injection behavior.",
        keywords: ["snapshot", "injection", "prompt", "context"],
      },
    ],
  },
  {
    id: "extensions",
    label: "Extensions (Skills/Plugins/MCP/LSP)",
    description: "Skills, plugins, MCP servers and language servers.",
    icon: "puzzle",
    keywords: ["extensions", "skills", "plugins", "mcp", "lsp", "tools", "language server"],
    sections: [
      {
        id: "skills",
        title: "Skills",
        description: "Installed skills and skill sources.",
        keywords: ["skill", "skills", "capabilities", "trust", "sources"],
      },
      {
        id: "plugins",
        title: "Plugins",
        description: "Plugin installation and management.",
        keywords: ["plugin", "plugins", "package", "install", "extensions"],
        shell: true,
      },
      {
        id: "mcp",
        title: "MCP",
        description: "Model Context Protocol servers and tool exposure.",
        keywords: ["mcp", "servers", "tools", "stdio", "http", "context protocol"],
      },
      {
        id: "lsp",
        title: "LSP",
        description: "Language servers and diagnostics.",
        keywords: ["lsp", "language server", "diagnostics", "code"],
      },
    ],
  },
  {
    id: "integrations",
    label: "Integrations",
    description: "Provider hub, browser and search integrations.",
    icon: "plug",
    keywords: ["integrations", "providers", "browser", "search", "connections"],
    sections: [
      {
        id: "providers",
        title: "Providers & Models",
        description: "LLM provider hub and connections.",
        keywords: ["provider", "hub", "llm", "models", "api key", "connections"],
      },
      {
        id: "browser",
        title: "Browser",
        description: "Embedded browser, homepage and search settings.",
        keywords: ["web", "tabs", "homepage", "proxy", "browser"],
      },
      {
        id: "search",
        title: "Search",
        description: "Web search providers and cache.",
        keywords: ["searxng", "duckduckgo", "web search", "cache", "search"],
      },
    ],
  },
  {
    id: "editor",
    label: "Editor & IDE",
    description: "Workspace, editor preferences and inline AI.",
    icon: "code",
    keywords: ["editor", "ide", "workspace", "code", "files", "inline ai"],
    sections: [
      {
        id: "workspace",
        title: "Workspace",
        description: "Workspace folders, trust and recent projects.",
        keywords: ["folder", "project", "trust", "files", "workspace"],
      },
      {
        id: "editor-prefs",
        title: "Editor Preferences",
        description: "Word wrap, font size, tab size and auto-save.",
        keywords: ["font", "wrap", "tabs", "syntax", "autosave", "editor"],
        shell: true,
      },
      {
        id: "inline-ai",
        title: "Inline AI",
        description: "Inline completions and AI editing actions.",
        keywords: ["autocomplete", "completion", "inline", "ai", "suggestions"],
        shell: true,
      },
    ],
  },
  {
    id: "voice",
    label: "Voice & Speech",
    description: "Dictation, speech-to-text and read aloud.",
    icon: "microphone",
    keywords: ["voice", "speech", "dictation", "stt", "tts", "audio", "local", "tinyasr", "whisper"],
    sections: [
      {
        id: "dictation",
        title: "Dictation",
        description: "Local voice dictation, privacy and speech behavior.",
        keywords: ["speech", "microphone", "dictation", "input", "local", "privacy"],
      },
      {
        id: "stt",
        title: "Speech-to-Text",
        description: "Local speech-to-text providers and models (TinyASR, whisper.cpp).",
        keywords: ["stt", "transcription", "tinyasr", "whisper", "speech", "local"],
      },
      {
        id: "read-aloud",
        title: "Read Aloud",
        description: "Text-to-speech and read aloud voices.",
        keywords: ["tts", "read aloud", "voice", "speech"],
        shell: true,
      },
    ],
  },
  {
    id: "accessibility",
    label: "Accessibility & Reading",
    description: "Dyslexia support, reading mode, motion and contrast.",
    icon: "accessibility",
    keywords: ["accessibility", "reading", "dyslexia", "motion", "contrast", "a11y"],
    sections: [
      {
        id: "dyslexia",
        title: "Dyslexia",
        description: "Dyslexia-friendly typography and spacing.",
        keywords: ["dyslexia", "font", "readability", "spacing"],
      },
      {
        id: "reading-mode",
        title: "Reading Mode",
        description: "Focused reading layout and width.",
        keywords: ["reading", "layout", "width", "focus", "reader", "bionic", "ruler"],
      },
      {
        id: "motion",
        title: "Motion",
        description: "Reduced motion and animation settings.",
        keywords: ["motion", "animation", "reduced", "transitions"],
      },
      {
        id: "contrast",
        title: "Contrast",
        description: "High contrast and color legibility.",
        keywords: ["contrast", "high contrast", "visibility", "colors"],
      },
    ],
  },
  {
    id: "remote",
    label: "Remote Access",
    description: "Remote accounts, device pairing and audit.",
    icon: "radio",
    keywords: ["remote", "access", "accounts", "pairing", "sync", "devices"],
    sections: [
      {
        id: "accounts",
        title: "Remote Accounts",
        description: "Connected remote accounts and access tokens.",
        keywords: ["account", "sign in", "login", "token", "remote"],
        shell: true,
      },
      {
        id: "pairing",
        title: "Device Pairing",
        description: "Pair remote devices and companions.",
        keywords: ["pair", "device", "qr", "sync", "mobile"],
        shell: true,
      },
      {
        id: "audit",
        title: "Remote Audit",
        description: "Audit log of remote access activity.",
        keywords: ["audit", "log", "activity", "security"],
        shell: true,
      },
    ],
  },
  {
    id: "about",
    label: "Data, Diagnostics & About",
    description: "Local data, diagnostics, migration and version info.",
    icon: "info",
    keywords: ["about", "data", "diagnostics", "migration", "version", "doctor"],
    sections: [
      {
        id: "data",
        title: "Data",
        description: "Local data, storage locations and reset options.",
        keywords: ["storage", "reset", "export", "import", "data"],
      },
      {
        id: "diagnostics",
        title: "Diagnostics",
        description: "Health checks, logs and troubleshooting.",
        keywords: ["doctor", "health", "logs", "debug", "troubleshoot"],
      },
      {
        id: "migration",
        title: "Migration",
        description: "Import sessions and legacy Pi configuration.",
        keywords: ["import", "legacy", "pi", "sessions", "upgrade"],
      },
      {
        id: "version",
        title: "Version",
        description: "App version, runtime info and credits.",
        keywords: ["about", "release", "build", "license", "version"],
      },
    ],
  },
];

export const SETTINGS_CATEGORY_IDS: readonly SettingsCategoryId[] = SETTINGS_CATEGORIES.map(
  (category) => category.id,
);

export function canonicalSettingsCategory(value: unknown): SettingsCategoryId | null {
  if (typeof value !== "string") return null;
  if (Object.prototype.hasOwnProperty.call(LEGACY_SETTINGS_CATEGORY_MAP, value)) {
    return LEGACY_SETTINGS_CATEGORY_MAP[value as LegacySettingsCategoryId];
  }
  return SETTINGS_CATEGORY_IDS.includes(value as SettingsCategoryId) ? (value as SettingsCategoryId) : null;
}

export function getSettingsCategory(id: unknown): SettingsCategoryDef | null {
  const canonical = canonicalSettingsCategory(id);
  if (!canonical) return null;
  return SETTINGS_CATEGORIES.find((category) => category.id === canonical) || null;
}

export interface SettingsSearchResult {
  category: SettingsCategoryId;
  categoryLabel: string;
  sectionId?: string;
  sectionTitle?: string;
  score: number;
}

interface FieldWeights {
  exact: number;
  startsWith: number;
  includes: number;
  multi: number;
}

const CATEGORY_LABEL_WEIGHTS: FieldWeights = { exact: 120, startsWith: 95, includes: 80, multi: 55 };
const CATEGORY_DESCRIPTION_WEIGHTS: FieldWeights = { exact: 60, startsWith: 45, includes: 35, multi: 20 };
const CATEGORY_KEYWORD_WEIGHTS: FieldWeights = { exact: 70, startsWith: 60, includes: 50, multi: 30 };
const SECTION_TITLE_WEIGHTS: FieldWeights = { exact: 100, startsWith: 85, includes: 70, multi: 45 };
const SECTION_DESCRIPTION_WEIGHTS: FieldWeights = { exact: 50, startsWith: 40, includes: 30, multi: 18 };
const SECTION_KEYWORD_WEIGHTS: FieldWeights = { exact: 60, startsWith: 50, includes: 42, multi: 25 };

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function textMatchScore(
  text: string | undefined,
  query: string,
  tokens: string[],
  weights: FieldWeights,
): number {
  if (!text) return 0;
  const haystack = normalizeSearchText(text);
  if (!haystack) return 0;
  if (haystack === query) return weights.exact;
  if (haystack.startsWith(query)) return weights.startsWith;
  if (haystack.includes(query)) return weights.includes;
  if (tokens.length > 1 && tokens.every((token) => haystack.includes(token))) return weights.multi;
  return 0;
}

function listMatchScore(
  items: string[] | undefined,
  query: string,
  tokens: string[],
  weights: FieldWeights,
): number {
  if (!items || items.length === 0) return 0;
  let total = 0;
  for (const item of items) total += textMatchScore(item, query, tokens, weights);
  return total;
}

function combinedTokenScore(parts: Array<string | undefined>, tokens: string[]): number {
  if (tokens.length <= 1) return 0;
  const haystack = normalizeSearchText(parts.filter(Boolean).join(" "));
  if (!haystack) return 0;
  return tokens.every((token) => haystack.includes(token)) ? 25 : 0;
}

/**
 * Search categories and sections. Matches are case-insensitive, scored and
 * returned in deterministic descending-score order (catalog order breaks ties).
 */
export function searchSettings(query: string, limit = 20): SettingsSearchResult[] {
  const normalizedQuery = normalizeSearchText(String(query ?? ""));
  if (!normalizedQuery) return [];
  const max = Number.isFinite(limit) ? Math.max(0, Math.min(100, Math.floor(limit))) : 20;
  if (max === 0) return [];
  const tokens = normalizedQuery.split(" ").filter(Boolean);

  const matches: Array<SettingsSearchResult & { order: number }> = [];
  let order = 0;
  for (const category of SETTINGS_CATEGORIES) {
    let categoryScore =
      textMatchScore(category.label, normalizedQuery, tokens, CATEGORY_LABEL_WEIGHTS) +
      textMatchScore(category.description, normalizedQuery, tokens, CATEGORY_DESCRIPTION_WEIGHTS) +
      listMatchScore(category.keywords, normalizedQuery, tokens, CATEGORY_KEYWORD_WEIGHTS);
    if (categoryScore === 0) {
      categoryScore = combinedTokenScore(
        [category.label, category.description, ...category.keywords],
        tokens,
      );
    }
    if (categoryScore > 0) {
      matches.push({
        category: category.id,
        categoryLabel: category.label,
        score: categoryScore,
        order: order++,
      });
    }
    for (const section of category.sections) {
      let sectionScore =
        textMatchScore(section.title, normalizedQuery, tokens, SECTION_TITLE_WEIGHTS) +
        textMatchScore(section.description, normalizedQuery, tokens, SECTION_DESCRIPTION_WEIGHTS) +
        listMatchScore(section.keywords, normalizedQuery, tokens, SECTION_KEYWORD_WEIGHTS);
      if (sectionScore === 0) {
        sectionScore = combinedTokenScore(
          [section.title, section.description, ...(section.keywords || [])],
          tokens,
        );
      }
      if (sectionScore > 0) {
        matches.push({
          category: category.id,
          categoryLabel: category.label,
          sectionId: section.id,
          sectionTitle: section.title,
          score: sectionScore,
          order: order++,
        });
      }
    }
  }

  matches.sort((a, b) => b.score - a.score || a.order - b.order);
  return matches.slice(0, max).map(({ order: _order, ...match }) => match);
}

export interface SettingsDeepLink {
  category: SettingsCategoryId;
  section?: string;
}

/**
 * Validate a `{ category, section? }` deep link. Legacy Settings 2.0 ids are
 * canonicalized (`diagnostics`/`advanced` -> `about`) and the section is checked
 * against the resolved category.
 */
export function settingsDeepLink(input: unknown): SettingsDeepLink | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const category = canonicalSettingsCategory(record.category);
  if (!category) return null;
  const def = getSettingsCategory(category);
  if (!def) return null;
  const rawSection = record.section;
  if (rawSection === undefined || rawSection === null) return { category };
  if (typeof rawSection !== "string" || rawSection.length === 0) return null;
  if (!def.sections.some((section) => section.id === rawSection)) return null;
  return { category, section: rawSection };
}

export type UiDensity = "compact" | "comfortable" | "spacious";
export type UiContrast = "normal" | "high";
export type UiFocusMode = "off" | "outline" | "dim";
export type UiFontScale = "small" | "medium" | "large";

export interface UiIdePrefs {
  wordWrap: boolean;
  fontSize: number;
  tabSize: number;
  autoSave: boolean;
}

export type UiPrefs = {
  themeId: string;
  uiLanguage: string;
  density: UiDensity;
  contrast: UiContrast;
  focusMode: UiFocusMode;
  focusNextAction: boolean;
  focusSuggestBusy: boolean;
  notifications: boolean;
  reducedMotion: boolean;
  fontScale: UiFontScale;
  showNewChatSections: boolean;
  onboardingVersion: number;
  whatsNewSeenVersion: string;
  ide: UiIdePrefs;
  dyslexiaFont: boolean;
  readingMode: boolean;
  readingWidth: ReadingWidth;
  readingLineHeight: ReadingLineHeight;
  readingLetterSpacing: ReadingLetterSpacing;
  bionicReading: boolean;
  readingRuler: boolean;
  readerFontSize: number;
};

export const DEFAULT_UI_PREFS: UiPrefs = {
  themeId: "nocturne",
  uiLanguage: "en",
  density: "comfortable",
  contrast: "normal",
  focusMode: "off",
  focusNextAction: true,
  focusSuggestBusy: false,
  notifications: true,
  reducedMotion: false,
  fontScale: "medium",
  showNewChatSections: true,
  onboardingVersion: 0,
  whatsNewSeenVersion: "",
  ide: {
    wordWrap: false,
    fontSize: 14,
    tabSize: 2,
    autoSave: true,
  },
  dyslexiaFont: DEFAULT_READING_PREFS.dyslexiaFont,
  readingMode: DEFAULT_READING_PREFS.readingMode,
  readingWidth: DEFAULT_READING_PREFS.readingWidth,
  readingLineHeight: DEFAULT_READING_PREFS.readingLineHeight,
  readingLetterSpacing: DEFAULT_READING_PREFS.readingLetterSpacing,
  bionicReading: DEFAULT_READING_PREFS.bionicReading,
  readingRuler: DEFAULT_READING_PREFS.readingRuler,
  readerFontSize: DEFAULT_READING_PREFS.readerFontSize,
};

const THEME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const CUSTOM_LOCALE_ID_PATTERN = /^locale-[a-z0-9][a-z0-9-]{0,40}$/;
const MAX_LANGUAGE_LENGTH = 24;
const MAX_CUSTOM_LOCALE_ID_LENGTH = 48;
const MAX_WHATS_NEW_LENGTH = 40;
const MAX_ONBOARDING_VERSION = 100000;
const VALID_DENSITIES: readonly UiDensity[] = ["compact", "comfortable", "spacious"];
const VALID_CONTRASTS: readonly UiContrast[] = ["normal", "high"];
const VALID_FOCUS_MODES: readonly UiFocusMode[] = ["off", "outline", "dim"];
const VALID_FONT_SCALES: readonly UiFontScale[] = ["small", "medium", "large"];
const VALID_IDE_TAB_SIZES: readonly number[] = [2, 4, 8];
const UI_PREF_KEYS = new Set([
  "themeId",
  "uiLanguage",
  "density",
  "contrast",
  "focusMode",
  "focusNextAction",
  "focusSuggestBusy",
  "notifications",
  "reducedMotion",
  "fontScale",
  "showNewChatSections",
  "onboardingVersion",
  "whatsNewSeenVersion",
  "ide",
  "dyslexiaFont",
  "readingMode",
  "readingWidth",
  "readingLineHeight",
  "readingLetterSpacing",
  "bionicReading",
  "readingRuler",
  "readerFontSize",
]);
const IDE_PREF_KEYS = new Set(["wordWrap", "fontSize", "tabSize", "autoSave"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isValidUiThemeId(value: unknown): value is string {
  return typeof value === "string" && THEME_ID_PATTERN.test(value);
}

function isValidUiLanguage(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.startsWith("locale-")) {
    return value.length <= MAX_CUSTOM_LOCALE_ID_LENGTH && CUSTOM_LOCALE_ID_PATTERN.test(value);
  }
  return value.length <= MAX_LANGUAGE_LENGTH && LANGUAGE_PATTERN.test(value);
}

function isValidUiDensity(value: unknown): value is UiDensity {
  return typeof value === "string" && VALID_DENSITIES.includes(value as UiDensity);
}

function isValidUiContrast(value: unknown): value is UiContrast {
  return typeof value === "string" && VALID_CONTRASTS.includes(value as UiContrast);
}

function isValidUiFocusMode(value: unknown): value is UiFocusMode {
  return typeof value === "string" && VALID_FOCUS_MODES.includes(value as UiFocusMode);
}

function isValidUiFontScale(value: unknown): value is UiFontScale {
  return typeof value === "string" && VALID_FONT_SCALES.includes(value as UiFontScale);
}

function isValidIdeFontSize(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 10 && value <= 24;
}

function isValidIdeTabSize(value: unknown): value is number {
  return typeof value === "number" && VALID_IDE_TAB_SIZES.includes(value);
}

function isValidOnboardingVersion(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_ONBOARDING_VERSION
  );
}

function isValidWhatsNewSeenVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_WHATS_NEW_LENGTH;
}

function cloneUiIdePrefs(raw: UiIdePrefs): UiIdePrefs {
  return {
    wordWrap: raw.wordWrap,
    fontSize: raw.fontSize,
    tabSize: raw.tabSize,
    autoSave: raw.autoSave,
  };
}

/**
 * Lenient load normalization: merge valid fields over defaults and silently
 * drop unknown or invalid values. The input is never mutated.
 */
export function normalizeUiPrefs(raw: unknown): UiPrefs {
  const next: UiPrefs = {
    ...DEFAULT_UI_PREFS,
    ide: cloneUiIdePrefs(DEFAULT_UI_PREFS.ide),
  };
  if (!isPlainRecord(raw)) return next;

  if (isValidUiThemeId(raw.themeId)) next.themeId = raw.themeId;
  if (isValidUiLanguage(raw.uiLanguage)) next.uiLanguage = raw.uiLanguage;
  if (isValidUiDensity(raw.density)) next.density = raw.density;
  if (isValidUiContrast(raw.contrast)) next.contrast = raw.contrast;
  if (isValidUiFocusMode(raw.focusMode)) next.focusMode = raw.focusMode;
  if (typeof raw.focusNextAction === "boolean") next.focusNextAction = raw.focusNextAction;
  if (typeof raw.focusSuggestBusy === "boolean") next.focusSuggestBusy = raw.focusSuggestBusy;
  if (typeof raw.notifications === "boolean") next.notifications = raw.notifications;
  if (typeof raw.reducedMotion === "boolean") next.reducedMotion = raw.reducedMotion;
  if (isValidUiFontScale(raw.fontScale)) next.fontScale = raw.fontScale;
  if (typeof raw.showNewChatSections === "boolean") next.showNewChatSections = raw.showNewChatSections;
  if (isValidOnboardingVersion(raw.onboardingVersion)) next.onboardingVersion = raw.onboardingVersion;
  if (isValidWhatsNewSeenVersion(raw.whatsNewSeenVersion)) next.whatsNewSeenVersion = raw.whatsNewSeenVersion;
  if (typeof raw.dyslexiaFont === "boolean") next.dyslexiaFont = raw.dyslexiaFont;
  if (typeof raw.readingMode === "boolean") next.readingMode = raw.readingMode;
  if (isReadingWidth(raw.readingWidth)) next.readingWidth = raw.readingWidth;
  if (isReadingLineHeight(raw.readingLineHeight)) next.readingLineHeight = raw.readingLineHeight;
  if (isReadingLetterSpacing(raw.readingLetterSpacing)) next.readingLetterSpacing = raw.readingLetterSpacing;
  if (typeof raw.bionicReading === "boolean") next.bionicReading = raw.bionicReading;
  if (typeof raw.readingRuler === "boolean") next.readingRuler = raw.readingRuler;
  if (isValidReaderFontSize(raw.readerFontSize)) next.readerFontSize = raw.readerFontSize;

  if (isPlainRecord(raw.ide)) {
    const ide = raw.ide;
    if (typeof ide.wordWrap === "boolean") next.ide.wordWrap = ide.wordWrap;
    if (isValidIdeFontSize(ide.fontSize)) next.ide.fontSize = ide.fontSize;
    if (isValidIdeTabSize(ide.tabSize)) next.ide.tabSize = ide.tabSize;
    if (typeof ide.autoSave === "boolean") next.ide.autoSave = ide.autoSave;
  }
  return next;
}

function assertNoForbiddenKeys(record: Record<string, unknown>, label: string): void {
  if (Object.getOwnPropertySymbols(record).length > 0) {
    throw new Error(`Unsupported UI preference in ${label}: symbol keys are not allowed`);
  }
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`Unsupported UI preference in ${label}: ${key}`);
    }
  }
}

function invalidUiPref(key: string, message: string): Error {
  return new Error(`Invalid UI preference "${key}": ${message}`);
}

export type UiPrefsPatch = Partial<Omit<UiPrefs, "ide">> & { ide?: Partial<UiIdePrefs> };

/**
 * Strict IPC patch parser. Throws on non-objects, unknown/prototype keys and
 * invalid types/values. Returns a sanitized partial including a partial `ide`
 * object (nested merge semantics are applied by the caller). Input is never
 * mutated.
 */
export function parseUiPrefsPatch(raw: unknown): UiPrefsPatch {
  if (!isPlainRecord(raw)) {
    throw new Error("UI preferences patch must be a plain object");
  }
  assertNoForbiddenKeys(raw, "patch");
  const patch: UiPrefsPatch = {};

  for (const key of Object.keys(raw)) {
    if (!UI_PREF_KEYS.has(key)) {
      throw new Error(`Unsupported UI preference: ${key}`);
    }
    const value = raw[key];
    switch (key) {
      case "themeId":
        if (!isValidUiThemeId(value)) {
          throw invalidUiPref(key, "must match /^[a-z0-9][a-z0-9-]{0,63}$/");
        }
        patch.themeId = value;
        break;
      case "uiLanguage":
        if (!isValidUiLanguage(value)) {
          throw invalidUiPref(key, "must be a locale id like en, ru, zh-CN or pt-BR (max 24 chars) or a custom locale-<slug> pack id");
        }
        patch.uiLanguage = value;
        break;
      case "density":
        if (!isValidUiDensity(value)) {
          throw invalidUiPref(key, 'must be "compact", "comfortable" or "spacious"');
        }
        patch.density = value;
        break;
      case "contrast":
        if (!isValidUiContrast(value)) {
          throw invalidUiPref(key, 'must be "normal" or "high"');
        }
        patch.contrast = value;
        break;
      case "focusMode":
        if (!isValidUiFocusMode(value)) {
          throw invalidUiPref(key, 'must be "off", "outline" or "dim"');
        }
        patch.focusMode = value;
        break;
      case "focusNextAction":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.focusNextAction = value;
        break;
      case "focusSuggestBusy":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.focusSuggestBusy = value;
        break;
      case "notifications":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.notifications = value;
        break;
      case "reducedMotion":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.reducedMotion = value;
        break;
      case "fontScale":
        if (!isValidUiFontScale(value)) {
          throw invalidUiPref(key, 'must be "small", "medium" or "large"');
        }
        patch.fontScale = value;
        break;
      case "showNewChatSections":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.showNewChatSections = value;
        break;
      case "onboardingVersion":
        if (!isValidOnboardingVersion(value)) {
          throw invalidUiPref(key, "must be an integer between 0 and 100000");
        }
        patch.onboardingVersion = value;
        break;
      case "whatsNewSeenVersion":
        if (!isValidWhatsNewSeenVersion(value)) {
          throw invalidUiPref(key, "must be a string of at most 40 characters");
        }
        patch.whatsNewSeenVersion = value;
        break;
      case "dyslexiaFont":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.dyslexiaFont = value;
        break;
      case "readingMode":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.readingMode = value;
        break;
      case "readingWidth":
        if (!isReadingWidth(value)) throw invalidUiPref(key, 'must be "narrow", "medium" or "wide"');
        patch.readingWidth = value;
        break;
      case "readingLineHeight":
        if (!isReadingLineHeight(value)) throw invalidUiPref(key, 'must be "normal", "relaxed" or "loose"');
        patch.readingLineHeight = value;
        break;
      case "readingLetterSpacing":
        if (!isReadingLetterSpacing(value)) throw invalidUiPref(key, 'must be "normal" or "wide"');
        patch.readingLetterSpacing = value;
        break;
      case "bionicReading":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.bionicReading = value;
        break;
      case "readingRuler":
        if (typeof value !== "boolean") throw invalidUiPref(key, "must be a boolean");
        patch.readingRuler = value;
        break;
      case "readerFontSize":
        if (!isValidReaderFontSize(value)) {
          throw invalidUiPref(key, "must be an integer between 14 and 28");
        }
        patch.readerFontSize = value;
        break;
      case "ide": {
        if (!isPlainRecord(value)) {
          throw invalidUiPref(key, "must be a plain object");
        }
        assertNoForbiddenKeys(value, "ide");
        const idePatch: Partial<UiIdePrefs> = {};
        for (const ideKey of Object.keys(value)) {
          if (!IDE_PREF_KEYS.has(ideKey)) {
            throw new Error(`Unsupported UI preference in ide: ${ideKey}`);
          }
          const ideValue = value[ideKey];
          switch (ideKey) {
            case "wordWrap":
              if (typeof ideValue !== "boolean") throw invalidUiPref("ide.wordWrap", "must be a boolean");
              idePatch.wordWrap = ideValue;
              break;
            case "fontSize":
              if (!isValidIdeFontSize(ideValue)) {
                throw invalidUiPref("ide.fontSize", "must be an integer between 10 and 24");
              }
              idePatch.fontSize = ideValue;
              break;
            case "tabSize":
              if (!isValidIdeTabSize(ideValue)) {
                throw invalidUiPref("ide.tabSize", "must be 2, 4 or 8");
              }
              idePatch.tabSize = ideValue;
              break;
            case "autoSave":
              if (typeof ideValue !== "boolean") throw invalidUiPref("ide.autoSave", "must be a boolean");
              idePatch.autoSave = ideValue;
              break;
          }
        }
        patch.ide = idePatch;
        break;
      }
    }
  }
  return patch;
}
