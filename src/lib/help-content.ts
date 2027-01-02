/**
 * Help Center, Onboarding and What's New content + pure helpers (v0.5.0 step 24).
 *
 * Pure data and deterministic helpers only: no React, DOM, Node or Electron
 * imports. The renderer bundles this module for the Help Center, Onboarding
 * wizard and What's New modal, the Electron main process uses the Help state
 * validators / auto-open gating, and unit evals test it directly.
 *
 * Content is local-first: no network requests, no external fonts and no
 * secrets. Long-form article bodies are English defaults; titles/summaries and
 * UI chrome are localized through `help.*` / `onboarding.*` / `whatsNew.*`
 * i18n keys with English fallback.
 */
import { KEYMAP } from "./keymap";

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export const LATEST_APP_VERSION = "1.0.0";
export const LATEST_ONBOARDING_VERSION = "1.0.0";
export const LATEST_WHATS_NEW_VERSION = "1.0.0";
export const APP_CODENAME = "Glee";

const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,20})?$/;
const MAX_VERSION_LENGTH = 32;
const MAX_TIMESTAMP_LENGTH = 40;

export function isValidHelpVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_VERSION_LENGTH &&
    VERSION_RE.test(value)
  );
}

export function isValidHelpTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_TIMESTAMP_LENGTH) return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

export function parseVersionParts(version: string): number[] {
  const core = String(version || "").replace(/^v/i, "").split(/[-+]/)[0] || "";
  return core.split(".").map((part) => {
    const value = Number.parseInt(part, 10);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  });
}

/** Compare two semantic versions; returns negative when a < b. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersionParts(a);
  const right = parseVersionParts(b);
  const length = Math.max(left.length, right.length, 3);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export function isVersionOlder(version: string, target: string): boolean {
  return isValidHelpVersion(version) && compareVersions(version, target) < 0;
}

export function hasSeenWhatsNew(seenVersion: string | undefined | null, latest = LATEST_WHATS_NEW_VERSION): boolean {
  return isValidHelpVersion(seenVersion) && compareVersions(seenVersion, latest) >= 0;
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

export type OnboardingStepId = "welcome" | "modes" | "providers" | "privacy" | "workflow" | "done";

export interface OnboardingStepDef {
  id: OnboardingStepId;
  icon: string;
  titleKey: string;
  bodyKey: string;
  pointKeys: string[];
  /** Optional inline action rendered with the step (Provider Hub quick connect). */
  action?: "providers";
}

export const ONBOARDING_STEPS: readonly OnboardingStepDef[] = [
  {
    id: "welcome",
    icon: "sparkles",
    titleKey: "onboarding.step.welcome.title",
    bodyKey: "onboarding.step.welcome.body",
    pointKeys: ["onboarding.step.welcome.point1", "onboarding.step.welcome.point2"],
  },
  {
    id: "modes",
    icon: "map",
    titleKey: "onboarding.step.modes.title",
    bodyKey: "onboarding.step.modes.body",
    pointKeys: [
      "onboarding.step.modes.point1",
      "onboarding.step.modes.point2",
      "onboarding.step.modes.point3",
    ],
  },
  {
    id: "providers",
    icon: "plug",
    titleKey: "onboarding.step.providers.title",
    bodyKey: "onboarding.step.providers.body",
    pointKeys: ["onboarding.step.providers.point1", "onboarding.step.providers.point2"],
    action: "providers",
  },
  {
    id: "privacy",
    icon: "shield",
    titleKey: "onboarding.step.privacy.title",
    bodyKey: "onboarding.step.privacy.body",
    pointKeys: [
      "onboarding.step.privacy.point1",
      "onboarding.step.privacy.point2",
      "onboarding.step.privacy.point3",
    ],
  },
  {
    id: "workflow",
    icon: "command",
    titleKey: "onboarding.step.workflow.title",
    bodyKey: "onboarding.step.workflow.body",
    pointKeys: [
      "onboarding.step.workflow.point1",
      "onboarding.step.workflow.point2",
      "onboarding.step.workflow.point3",
      "onboarding.step.workflow.point4",
    ],
  },
  {
    id: "done",
    icon: "check",
    titleKey: "onboarding.step.done.title",
    bodyKey: "onboarding.step.done.body",
    pointKeys: ["onboarding.step.done.point1", "onboarding.step.done.point2"],
  },
];

export const ONBOARDING_STEP_IDS: readonly OnboardingStepId[] = ONBOARDING_STEPS.map((step) => step.id);

export function getOnboardingSteps(): OnboardingStepDef[] {
  return ONBOARDING_STEPS.map((step) => ({ ...step, pointKeys: [...step.pointKeys] }));
}

// ---------------------------------------------------------------------------
// What's New
// ---------------------------------------------------------------------------

export interface WhatsNewHighlight {
  id: string;
  icon: string;
  titleKey: string;
  bodyKey: string;
  shortcut?: string;
}

export interface WhatsNewRelease {
  version: string;
  date: string;
  nameKey: string;
  subtitleKey: string;
  highlights: WhatsNewHighlight[];
}

export const WHATS_NEW_RELEASES: readonly WhatsNewRelease[] = [
  {
    version: "1.0.0",
    date: "2027-01-02",
    nameKey: "whatsNew.release.1_0_0.title",
    subtitleKey: "whatsNew.release.1_0_0.subtitle",
    highlights: [
      {
        id: "files",
        icon: "paperclip",
        titleKey: "whatsNew.h.files.title",
        bodyKey: "whatsNew.h.files.body",
      },
      {
        id: "audio",
        icon: "volume",
        titleKey: "whatsNew.h.audio.title",
        bodyKey: "whatsNew.h.audio.body",
      },
      {
        id: "mentions",
        icon: "at",
        titleKey: "whatsNew.h.mentions.title",
        bodyKey: "whatsNew.h.mentions.body",
      },
      {
        id: "startup",
        icon: "moon",
        titleKey: "whatsNew.h.startup.title",
        bodyKey: "whatsNew.h.startup.body",
      },
      {
        id: "polish",
        icon: "sparkles",
        titleKey: "whatsNew.h.polish.title",
        bodyKey: "whatsNew.h.polish.body",
      },
    ],
  },
  {
    version: "0.5.0",
    date: "2027-01-01",
    nameKey: "whatsNew.release.0_5_0.title",
    subtitleKey: "whatsNew.release.0_5_0.subtitle",
    highlights: [
      {
        id: "spotlight",
        icon: "search",
        titleKey: "whatsNew.h.spotlight.title",
        bodyKey: "whatsNew.h.spotlight.body",
        shortcut: "Ctrl/Cmd + K",
      },
      {
        id: "routines",
        icon: "clock",
        titleKey: "whatsNew.h.routines.title",
        bodyKey: "whatsNew.h.routines.body",
      },
      {
        id: "focus",
        icon: "target",
        titleKey: "whatsNew.h.focus.title",
        bodyKey: "whatsNew.h.focus.body",
      },
      {
        id: "visual",
        icon: "camera",
        titleKey: "whatsNew.h.visual.title",
        bodyKey: "whatsNew.h.visual.body",
        shortcut: "Ctrl/Cmd + Shift + 4",
      },
      {
        id: "router",
        icon: "route",
        titleKey: "whatsNew.h.router.title",
        bodyKey: "whatsNew.h.router.body",
      },
      {
        id: "vault",
        icon: "key",
        titleKey: "whatsNew.h.vault.title",
        bodyKey: "whatsNew.h.vault.body",
      },
      {
        id: "reading",
        icon: "book",
        titleKey: "whatsNew.h.reading.title",
        bodyKey: "whatsNew.h.reading.body",
        shortcut: "Ctrl/Cmd + Shift + M",
      },
      {
        id: "help",
        icon: "help",
        titleKey: "whatsNew.h.help.title",
        bodyKey: "whatsNew.h.help.body",
        shortcut: "Ctrl/Cmd + Shift + H",
      },
    ],
  },
  {
    version: "0.4.0",
    date: "2026-12-31",
    nameKey: "whatsNew.release.0_4_0.title",
    subtitleKey: "whatsNew.release.0_4_0.subtitle",
    highlights: [
      {
        id: "settings",
        icon: "adjustments",
        titleKey: "whatsNew.h.settings.title",
        bodyKey: "whatsNew.h.settings.body",
      },
      {
        id: "themes",
        icon: "palette",
        titleKey: "whatsNew.h.themes.title",
        bodyKey: "whatsNew.h.themes.body",
      },
      {
        id: "locales",
        icon: "language",
        titleKey: "whatsNew.h.locales.title",
        bodyKey: "whatsNew.h.locales.body",
      },
      {
        id: "plugins",
        icon: "puzzle",
        titleKey: "whatsNew.h.plugins.title",
        bodyKey: "whatsNew.h.plugins.body",
      },
      {
        id: "context",
        icon: "chart",
        titleKey: "whatsNew.h.context.title",
        bodyKey: "whatsNew.h.context.body",
      },
      {
        id: "remote",
        icon: "radio",
        titleKey: "whatsNew.h.remote.title",
        bodyKey: "whatsNew.h.remote.body",
      },
      {
        id: "git",
        icon: "git",
        titleKey: "whatsNew.h.git.title",
        bodyKey: "whatsNew.h.git.body",
      },
      {
        id: "ide",
        icon: "code",
        titleKey: "whatsNew.h.ide.title",
        bodyKey: "whatsNew.h.ide.body",
      },
    ],
  },
];

export function latestWhatsNewVersion(): string {
  return LATEST_WHATS_NEW_VERSION;
}

export function getLatestWhatsNew(): WhatsNewRelease {
  return cloneRelease(WHATS_NEW_RELEASES[0]);
}

function cloneRelease(release: WhatsNewRelease): WhatsNewRelease {
  return {
    ...release,
    highlights: release.highlights.map((highlight) => ({ ...highlight })),
  };
}

export function getWhatsNew(version: string): WhatsNewRelease | null {
  const release = WHATS_NEW_RELEASES.find((entry) => entry.version === String(version || "").trim());
  return release ? cloneRelease(release) : null;
}

export function getPreviousWhatsNewReleases(): WhatsNewRelease[] {
  return WHATS_NEW_RELEASES.slice(1).map(cloneRelease);
}

// ---------------------------------------------------------------------------
// Help Center: categories + topics
// ---------------------------------------------------------------------------

export type HelpCategoryId =
  | "basics"
  | "agent"
  | "workspace"
  | "productivity"
  | "security"
  | "reference";

export interface HelpCategory {
  id: HelpCategoryId;
  labelKey: string;
  icon: string;
}

export const HELP_CATEGORIES: readonly HelpCategory[] = [
  { id: "basics", labelKey: "help.category.basics", icon: "compass" },
  { id: "agent", labelKey: "help.category.agent", icon: "robot" },
  { id: "workspace", labelKey: "help.category.workspace", icon: "folder" },
  { id: "productivity", labelKey: "help.category.productivity", icon: "bolt" },
  { id: "security", labelKey: "help.category.security", icon: "shield" },
  { id: "reference", labelKey: "help.category.reference", icon: "book" },
];

export const HELP_CATEGORY_IDS: readonly HelpCategoryId[] = HELP_CATEGORIES.map((category) => category.id);

export type HelpActionId =
  | "replay-onboarding"
  | "open-whats-new"
  | "open-doctor"
  | "open-settings"
  | "open-spotlight"
  | "open-quick-capture"
  | "open-inbox"
  | "open-focus"
  | "open-reader"
  | "open-visual-capture"
  | "open-providers"
  | "open-help"
  | "open-command-deck"
  | "open-swarm"
  | "open-git"
  | "open-profiles"
  | "open-shortcuts";

export interface HelpRelatedLink {
  label: string;
  labelKey?: string;
  action?: HelpActionId;
  topicId?: string;
  category?: string;
  section?: string;
  /** Only http/https URLs are allowed; the renderer validates before openExternal. */
  url?: string;
}

export interface HelpTopic {
  id: string;
  category: HelpCategoryId;
  icon: string;
  titleKey: string;
  summaryKey: string;
  title: string;
  summary: string;
  keywords: string[];
  body: string[];
  steps?: string[];
  tips?: string[];
  related?: HelpRelatedLink[];
}

export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    id: "getting-started",
    category: "basics",
    icon: "sparkles",
    titleKey: "help.topic.gettingStarted.title",
    summaryKey: "help.topic.gettingStarted.summary",
    title: "Getting started",
    summary: "Open a chat, choose a workspace and learn the three modes before your first prompt.",
    keywords: ["start", "first", "welcome", "basics", "chat", "workspace", "onboarding", "tour"],
    body: [
      "Pi Nook is a local desktop harness for the Pi coding agent. A chat lives in a workspace folder; the agent can read files, run tools and answer questions there while every action stays governed by the permission mode you choose.",
      "Start from the composer: pick a workspace in the sidebar or Session menu, choose a mode (Ask, Plan or Build), and type a prompt. Pi replies stream into the thread, tool calls appear as compact cards and the status bar shows when the agent is ready or busy.",
      "Everything is stored locally: sessions and agent files live in your agent directory, app preferences in prefs.json and optional secrets only in main-process storage. Pi Nook sends no telemetry.",
    ],
    steps: [
      "Open or create a workspace folder in the sidebar.",
      "Choose Ask for read-only questions, Plan for a plan-first workflow, or Build for edits and tools.",
      "Send a prompt; expand tool cards to inspect changes and use Ctrl/Cmd+Z in editors to undo edits.",
      "Open Settings (Ctrl/Cmd+,) to connect a provider, pick a theme or change the UI language.",
    ],
    tips: [
      "Press Ctrl/Cmd+K to open Spotlight and reach almost any action or setting by name.",
      "Replay this tour from Help Center → Quick actions → Replay onboarding.",
    ],
    related: [
      { label: "Replay onboarding", labelKey: "help.replayOnboarding", action: "replay-onboarding" },
      { label: "Ask, Plan and Build modes", topicId: "modes" },
      { label: "Connect a provider", topicId: "providers" },
    ],
  },
  {
    id: "modes",
    category: "agent",
    icon: "map",
    titleKey: "help.topic.modes.title",
    summaryKey: "help.topic.modes.summary",
    title: "Ask, Plan and Build modes",
    summary: "Ask is read-only, Plan drafts before changing, Build has full tools with permissions.",
    keywords: ["ask", "plan", "build", "mode", "read-only", "permission", "f3", "safety"],
    body: [
      "Modes control what the agent may do in a run. Ask and Plan are strictly read-only for edits and shell: edit, write, bash and mutating tools are hidden and blocked, and the runtime state reminds the model of the active mode on every call. With Swarm selected, Ask and Plan allow read-only research delegation (researcher/reviewer roles, readonly isolation only); coder/tester and mutating tasks are rejected before spawn. Build enables the full tool set while Pi permissions and sandbox rules still apply.",
      "Ask is for questions, explanations and code reading. Plan is for research and a written plan before making changes. Build is the normal working mode for implementing, running tests and delegating tasks.",
      "Switch modes from the composer mode dropdown, the TopBar mode badge or F3 (toggles Plan/Build). The active mode is shown in the runtime state and the tools catalog so the model always knows what is allowed.",
    ],
    steps: [
      "Open the mode dropdown in the composer or press F3 to toggle Plan/Build.",
      "Pick Ask when you only want an answer without any edits.",
      "Pick Plan to inspect and draft a plan; approve or exit plan mode before building.",
      "Pick Build for implementation work; sensitive tools still follow Pi permissions and sandbox rules.",
    ],
    tips: [
      "Ask and Plan keep read-only web research tools available for documentation lookups.",
      "Subagents inherit the mode restrictions: with Swarm in Ask/Plan they run read-only research with an inspection-only tool allowlist; delegation stays disabled in Sole.",
    ],
    related: [
      { label: "Permissions and sandbox", topicId: "permissions" },
      { label: "Sole and Swarm delegation", topicId: "delegation" },
    ],
  },
  {
    id: "permissions",
    category: "security",
    icon: "shield",
    titleKey: "help.topic.permissions.title",
    summaryKey: "help.topic.permissions.summary",
    title: "Permissions and sandbox",
    summary: "Control which tools run freely and which need approval, with optional OS sandboxing.",
    keywords: ["permission", "sandbox", "approval", "allow", "deny", "tool", "bash", "policy"],
    body: [
      "Permissions decide how tool calls are approved. The default mode asks before sensitive actions; smart policies auto-allow safe reads and request approval for edits, shell commands and risky paths. Session approvals can remember a decision for the current run.",
      "Policies can match tool names, bash command segments and path guards. Bash presets cover common read-only and build commands, and the policy tester previews a decision locally before you save.",
      "Sandboxing adds OS-level isolation (bubblewrap on Linux, sandbox-exec on macOS) for bash and background processes. Read-only and workspace-write profiles, network access and sensitive paths are configured per profile; when a sandbox is unavailable Pi Nook fails closed with a clear error instead of silently running unsandboxed.",
    ],
    steps: [
      "Open Settings → Permissions & Sandbox.",
      "Choose a permission mode and add tool or path rules as needed.",
      "Use the policy tester to check a command before relying on a preset.",
      "Enable sandboxing and pick read-only or workspace-write with network and sensitive path rules.",
    ],
    tips: [
      "Pi Nook always preserves Pi's own approval flow; remote and routine actions never bypass permissions.",
      "Secrets entered in the vault are never auto-approved into prompts; you decide when to expose an env var.",
    ],
    related: [
      { label: "Open Permissions settings", action: "open-settings", category: "permissions" },
      { label: "Secrets vault and backup", topicId: "vault" },
    ],
  },
  {
    id: "delegation",
    category: "agent",
    icon: "sitemap",
    titleKey: "help.topic.delegation.title",
    summaryKey: "help.topic.delegation.summary",
    title: "Sole and Swarm delegation",
    summary: "Work solo by default; switch to Swarm to run parallel subagents with roles and budgets.",
    keywords: ["sole", "swarm", "subagent", "delegation", "agent", "parallel", "mission", "office"],
    body: [
      "Sole mode keeps one agent handling the task directly. Swarm mode exposes the subagent and swarm tools so the lead agent can delegate independent slices to child agents in parallel worktrees or shared contexts.",
      "Swarm children inherit the active mode, permissions and sandbox. Ask and Plan allow read-only research delegation in Swarm (researcher/reviewer, readonly isolation, inspection-only tools); coder/tester and mutating tasks are rejected before spawn. Mission Control and Nook Office show running groups, agent roles, files and progress; you can steer, extend or recall a child without losing the main thread.",
      "Use Swarm for independent research, reviews or implementation slices; keep tiny single-step tasks in Sole to avoid overhead.",
    ],
    steps: [
      "Toggle Swarm mode from the composer agent dropdown, More menu or command palette.",
      "Describe independent tasks and let the lead agent delegate them; inspect progress in Mission Control (F6).",
      "Steer, extend or recall a running child from the panel when the work needs a change of direction.",
    ],
    tips: [
      "Subagents exclude dangerous authoring tools such as plugins, themes, IDE proposals and routines.",
      "Worktree isolation keeps each child's file changes separate until you apply them.",
    ],
    related: [
      { label: "Ask, Plan and Build modes", topicId: "modes" },
      { label: "Open Swarm Mission Control", action: "open-swarm" },
    ],
  },
  {
    id: "providers",
    category: "basics",
    icon: "plug",
    titleKey: "help.topic.providers.title",
    summaryKey: "help.topic.providers.summary",
    title: "Providers and models",
    summary: "Connect OpenAI-compatible, Anthropic, Google and local endpoints; keys stay in the main process.",
    keywords: ["provider", "model", "api key", "openai", "anthropic", "ollama", "local", "auth"],
    body: [
      "Providers & Models connects Pi to LLM backends: hosted providers, OpenAI/Anthropic/Google-compatible gateways and local servers such as Ollama, LM Studio or vLLM. Presets fill in endpoints and model suggestions; custom endpoints accept your own base URL and protocol.",
      "API keys are stored in the agent auth file with 0600 permissions and never returned to the renderer after saving. Local endpoints can use a dummy credential and environment-variable auth is available when you prefer not to store a key.",
      "After saving a provider you can test the connection, fetch available models and choose the default model for new chats. Changes hot-reload idle chats; a busy run is never interrupted.",
    ],
    steps: [
      "Open Settings → Models & Providers and click Connect a provider (or press the button in onboarding).",
      "Pick a preset or enter a custom base URL, API key or env variable and model IDs.",
      "Test the connection, save, and choose your default model.",
    ],
    tips: [
      "Open Provider Hub from Settings, Spotlight or the model picker when no model is configured.",
      "Provider credentials are never included in profile export or backups.",
    ],
    related: [
      { label: "Open Providers & Models", action: "open-settings", category: "models" },
      { label: "Model router and cost guard", topicId: "router" },
    ],
  },
  {
    id: "themes",
    category: "basics",
    icon: "palette",
    titleKey: "help.topic.themes.title",
    summaryKey: "help.topic.themes.summary",
    title: "Themes and Theme Studio",
    summary: "Pick built-in themes or design your own with WCAG contrast checks and live preview.",
    keywords: ["theme", "appearance", "studio", "palette", "contrast", "nocturne", "forest", "colors"],
    body: [
      "Themes change app chrome through semantic CSS variables. Built-in themes include Nocturne, Neon Arcade, Ember Forge, Glacier Bloom, Sakura Dusk, Forest Terminal, Solar Flare and Deep Ocean; the active theme is saved per profile.",
      "Theme Studio lets you create and edit themes from seeds and style options. Every theme runs a WCAG contrast audit with auto-fix, and live preview updates the interface before you keep or discard the change.",
      "Per-profile Nook colors override only the companion and Nook Office palette, so you can personalize Nook without changing the app theme.",
    ],
    steps: [
      "Open Settings → Appearance & Themes to pick a built-in theme.",
      "Open Theme Studio to create, import, export or edit a custom theme.",
      "Review the contrast audit, keep the preview and optionally save the Nook palette from a profile.",
    ],
    tips: [
      "The theme agent tool can create, apply or preview themes through the same validated contract.",
      "Theme Studio restores the previous theme if you close without saving.",
    ],
    related: [
      { label: "Open Appearance settings", action: "open-settings", category: "appearance" },
      { label: "Accessibility and Reading Mode", topicId: "reading" },
    ],
  },
  {
    id: "plugins",
    category: "workspace",
    icon: "puzzle",
    titleKey: "help.topic.plugins.title",
    summaryKey: "help.topic.plugins.summary",
    title: "Plugins and launchpad",
    summary: "Ship skills, slash commands and optional code extensions; code plugins stay disabled until confirmed.",
    keywords: ["plugin", "extension", "skill", "command", "launchpad", "template", "import"],
    body: [
      "Plugins package skills, prompt templates, slash commands or a code extension into a small reusable bundle. Create one from a template or import a JSON export, then enable it when you are ready.",
      "Data-only plugins (skills, commands, prompt templates) are safe to enable directly. Plugins with an entry file run code inside the Pi runtime and are not OS-sandboxed, so Pi Nook keeps them disabled until you confirm the warning.",
      "Enabled plugins load into new Pi spawns; active runs are never interrupted. Use Reload app if a notice asks you to restart idle sessions.",
    ],
    steps: [
      "Open Settings → Extensions → Plugins.",
      "Pick a template or import a plugin file.",
      "Edit skills or commands, save, then enable; confirm the code plugin warning when shown.",
      "Use the new-chat launchpad to see available skills, plugins, MCP and LSP status.",
    ],
    tips: [
      "Imports are size-checked and never auto-enable.",
      "Plugin storage is local under the Pi Nook config directory.",
    ],
    related: [
      { label: "Open Extensions settings", action: "open-settings", category: "extensions", section: "plugins" },
      { label: "Troubleshooting and Doctor", topicId: "troubleshooting" },
    ],
  },
  {
    id: "context-breakdown",
    category: "workspace",
    icon: "chart",
    titleKey: "help.topic.contextBreakdown.title",
    summaryKey: "help.topic.contextBreakdown.summary",
    title: "Context Breakdown",
    summary: "See where tokens go (system, tools, memory, messages, attachments) and how close compaction is.",
    keywords: ["context", "tokens", "breakdown", "compaction", "usage", "window", "memory", "budget"],
    body: [
      "Context Breakdown explains what fills the model window. It splits usage into system, tools, memory, messages, tool outputs and attachments, with a residual other bucket and exact Pi usage taking priority when available.",
      "The stacked bar shows used tokens, free space and the auto-compaction buffer with a threshold marker. Bucket cards expand into the largest items and top tools so you can find what to trim.",
      "Use it together with the context ring in the composer: when usage climbs, compact the session or start a new chat to free space.",
    ],
    steps: [
      "Open the context ring or Settings → Memory & Context to view the breakdown.",
      "Expand buckets and inspect the largest items or top tools.",
      "Compact context or start a new chat when usage approaches the threshold.",
    ],
    tips: [
      "The breakdown is read-only and never calls the model.",
      "Exact Pi usage wins; estimates are labeled as estimated.",
    ],
    related: [
      { label: "Open Memory & Context settings", action: "open-settings", category: "memory" },
      { label: "Keyboard shortcuts", topicId: "shortcuts" },
    ],
  },
  {
    id: "remote",
    category: "security",
    icon: "radio",
    titleKey: "help.topic.remote.title",
    summaryKey: "help.topic.remote.summary",
    title: "Remote Access security",
    summary: "Opt-in control surface for chat platforms with pairing codes, allowlists and an audit log.",
    keywords: ["remote", "telegram", "matrix", "mattermost", "wecom", "pairing", "device", "security", "audit"],
    body: [
      "Remote Access lets you message paired devices from chat platforms such as Telegram, Matrix, Mattermost or WeCom. It is a control surface only — there is no raw shell or remote desktop, and every action still goes through Pi permissions and sandbox rules.",
      "Remote access and remote approvals are both off by default. Turning access on requires an explicit audited confirmation; pairing codes are short-lived, single-use and hashed in memory. Device tokens live in the main-process vault and never cross IPC.",
      "Only configured workspaces are reachable, and a device can be narrowed further. The audit log records redacted actions (never tokens, pairing codes or prompt bodies).",
    ],
    steps: [
      "Open Settings → Remote Access and enable the control surface only when you need it.",
      "Configure an adapter and its allowlists; store adapter secrets write-only.",
      "Create a pairing code, send /pair CODE from the platform and verify the device appears.",
      "Keep remote approvals off unless you explicitly want permission prompts answered remotely.",
    ],
    tips: [
      "Matrix encrypted rooms require the optional matrix-js-sdk or are refused with E2EE_REQUIRED.",
      "Creating remote sessions is not available yet; paired devices can use existing sessions.",
    ],
    related: [
      { label: "Open Remote Access settings", action: "open-settings", category: "remote" },
      { label: "Secrets vault and backup", topicId: "vault" },
    ],
  },
  {
    id: "ide",
    category: "workspace",
    icon: "code",
    titleKey: "help.topic.ide.title",
    summaryKey: "help.topic.ide.summary",
    title: "IDE Mode and propose_edit",
    summary: "An in-app editor with file tree, comments and agent proposals that never write on their own.",
    keywords: ["ide", "editor", "propose_edit", "proposal", "comment", "file", "diff", "save"],
    body: [
      "IDE Mode opens a workspace-guarded editor with a file tree, tabs, line numbers, comments and inline AI. It can run in the main window or a separate detachable window, and files are saved atomically with conflict detection.",
      "The propose_edit tool lets the agent suggest a change as a pending proposal. Proposals never write by themselves: you review the unified diff and choose Accept or Reject. Accept re-validates the workspace path and base hash; stale proposals return ECONFLICT and leave the file untouched.",
      "Comments are stored locally and can be resolved or reused as context. Editor preferences such as word wrap, font size, tab size and auto-save live in Settings → Editor & IDE.",
    ],
    steps: [
      "Open IDE Mode from Settings → Editor & IDE, Spotlight or the Workbench.",
      "Ask the agent to propose an edit; review the diff card and accept or reject it.",
      "Add comments on lines, edit and save with Ctrl/Cmd+S or auto-save.",
    ],
    tips: [
      "Ask and Plan cannot call propose_edit; subagents never receive it.",
      "Editor code, diffs and line numbers stay LTR even in RTL languages.",
    ],
    related: [
      { label: "Open Editor & IDE settings", action: "open-settings", category: "editor" },
      { label: "Git stats and checkpoints", topicId: "git" },
    ],
  },
  {
    id: "git",
    category: "workspace",
    icon: "git",
    titleKey: "help.topic.git.title",
    summaryKey: "help.topic.git.summary",
    title: "Git stats and checkpoints",
    summary: "Inspect status, per-file diff line stats, commits, checkpoints and safe rewind.",
    keywords: ["git", "diff", "stats", "commit", "branch", "checkpoint", "rewind", "restore"],
    body: [
      "The Git panel is read-only for repository inspection: branch and detached HEAD, changed files, per-file additions/deletions, and recent commits with diffs. Binary files report no line stats instead of fabricated numbers.",
      "File checkpoints capture edits made by tools so you can rewind individual files or a whole turn. Restoring creates a safety snapshot first, so a rewind itself can be reversed.",
      "Rewind and checkpoint data stay local in the Pi Nook config directory. Nothing is pushed to a remote by Pi Nook.",
    ],
    steps: [
      "Open Git from the TopBar or press Ctrl/Cmd+5.",
      "Select a changed file or commit to inspect the diff and line stats.",
      "Open Rewind (Ctrl/Cmd+6) to preview and restore checkpoints with a safety snapshot.",
    ],
    tips: [
      "Untracked text files count toward additions; binary files are shown with a dash.",
      "Git stats follow the active theme and mirror correctly in RTL.",
    ],
    related: [
      { label: "IDE Mode and propose_edit", topicId: "ide" },
      { label: "Open Git", action: "open-git" },
    ],
  },
  {
    id: "routines",
    category: "productivity",
    icon: "clock",
    titleKey: "help.topic.routines.title",
    summaryKey: "help.topic.routines.summary",
    title: "Routines and automations",
    summary: "Schedule interval, daily or weekly actions that run only while Pi Nook is open.",
    keywords: ["routine", "schedule", "automation", "cron", "trigger", "notify", "inbox", "prompt"],
    body: [
      "Routines run a small set of safe actions on a schedule: leave an Inbox note, send a local notification or prompt an existing session. Triggers can be interval, daily or weekly in local time. Shell commands and network actions are not part of routines.",
      "New routines start disabled. Enabling one shows a confirmation explaining exactly what will run and reminds you that Pi permissions and sandbox always apply. The scheduler only runs while Pi Nook is open and never bursts missed runs.",
      "Run history stores bounded, redacted entries (status, action type, error code) without prompts, message bodies or session paths. You can run a disabled routine manually for testing without enabling it.",
    ],
    steps: [
      "Open Settings → Routines & Automations.",
      "Create a routine, choose a trigger and action, and save it disabled.",
      "Enable it with confirmation; use Run now to test without enabling.",
      "Review bounded run history and disable or edit at any time.",
    ],
    tips: [
      "Routine runs reuse the active session's permissions; no shell action exists.",
      "Overlapping runs are skipped with EBUSY and recorded in history.",
    ],
    related: [
      { label: "Open Routines settings", action: "open-settings", category: "routines" },
      { label: "Focus Coach", topicId: "focus" },
    ],
  },
  {
    id: "focus",
    category: "productivity",
    icon: "target",
    titleKey: "help.topic.focus.title",
    summaryKey: "help.topic.focus.summary",
    title: "Focus Coach",
    summary: "A local focus timer with breaks, stats and history.",
    keywords: ["focus", "coach", "timer", "break", "pomodoro", "session", "history", "productivity"],
    body: [
      "Focus Coach runs local focus sessions with a label and duration (5 to 180 minutes). The timer survives reloads, offers short breaks and tracks today/week statistics and history. No model call and no network are involved.",
      "Start a session from Settings → Focus & Coach, the More menu or Spotlight. While a session runs, Chrome dims gently without overwriting your saved focus-mode preference.",
      "Focus HUD shows the remaining time in the TopBar or Settings, and history stores only bounded session metadata — labels, durations and timestamps — never prompts or message bodies.",
    ],
    steps: [
      "Start a focus session from Settings → Focus & Coach, the More menu or Spotlight.",
      "Pause, resume, finish early or start a break; review stats and history.",
      "Open the Focus HUD in the TopBar or Settings to return to the active session.",
    ],
    tips: [
      "Labels stay local and are never sent to the model.",
      "Focus HUD shows the remaining time in the TopBar or Settings.",
    ],
    related: [
      { label: "Open Focus settings", action: "open-settings", category: "focus" },
      { label: "Spotlight, Quick Capture and Inbox", topicId: "capture" },
    ],
  },
  {
    id: "capture",
    category: "productivity",
    icon: "search",
    titleKey: "help.topic.capture.title",
    summaryKey: "help.topic.capture.summary",
    title: "Spotlight, Quick Capture and Inbox",
    summary: "Search actions, settings, chats, files and facts; capture notes, tasks and links into a local Inbox.",
    keywords: ["spotlight", "command palette", "quick capture", "inbox", "note", "task", "link", "idea", "snippet", "search"],
    body: [
      "Spotlight (Ctrl/Cmd+K) is the universal palette: it ranks actions, commands, settings, chats, files, memory facts and Inbox items, with recent items boosted and keyboard navigation throughout. Prefix a query with > for commands, @ for files or # for facts.",
      "Quick Capture (Ctrl/Cmd+Shift+Space) is a compact HUD for notes, tasks, links, ideas and snippets. A URL is detected as a link automatically; Ctrl/Cmd+Enter saves, and a toast lets you open the Inbox right away.",
      "The Inbox keeps captured items locally with filters, search, done toggles, inline edit, archive/delete, insert into composer or start a chat. Nothing leaves your machine.",
    ],
    steps: [
      "Press Ctrl/Cmd+K and type an action, setting or file name.",
      "Press Ctrl/Cmd+Shift+Space to capture a thought into the Inbox.",
      "Open the Inbox from the TopBar, sidebar or Spotlight to process items.",
    ],
    tips: [
      "F1 still opens the classic Command Deck with >, @ and # scopes.",
      "Spotlight results show keyboard shortcuts and match highlights.",
    ],
    related: [
      { label: "Open Spotlight", action: "open-spotlight" },
      { label: "Quick Capture", action: "open-quick-capture", labelKey: "help.quickCapture" },
      { label: "Open Inbox", action: "open-inbox", labelKey: "help.openInbox" },
    ],
  },
  {
    id: "visual",
    category: "productivity",
    icon: "camera",
    titleKey: "help.topic.visual.title",
    summaryKey: "help.topic.visual.summary",
    title: "Visual context capture",
    summary: "Capture a screen, window, clipboard image or browser element; annotate and attach locally.",
    keywords: ["visual", "screenshot", "capture", "annotate", "redact", "clipboard", "browser", "picker", "image"],
    body: [
      "Visual Context Capture is always user-initiated: Pi Nook never captures in the background. Choose a screen or window, paste an image from the clipboard, import a local PNG, or pick an element in the embedded browser.",
      "Annotate with rectangle, arrow, pen, highlight, text and redact tools. Redaction flattens content to opaque black; the flattened PNG is what gets attached to the composer as a normal image attachment with an optional caption.",
      "Captured temporary files stay under the Pi Nook config directory with bounded size and retention. Browser element picking extracts safe metadata only and blocks password fields.",
    ],
    steps: [
      "Press Ctrl/Cmd+Shift+4 or open Visual Capture from the composer or Spotlight.",
      "Pick a source or paste/import an image; annotate or redact as needed.",
      "Add a caption, then Copy image, Save capture or Attach to composer.",
    ],
    tips: [
      "Redact sensitive text with the Redact tool before attaching or saving.",
      "Saved captures are pruned oldest-first and can be deleted from the panel.",
    ],
    related: [
      { label: "Open visual capture", action: "open-visual-capture" },
      { label: "Secrets vault and backup", topicId: "vault" },
    ],
  },
  {
    id: "router",
    category: "agent",
    icon: "route",
    titleKey: "help.topic.router.title",
    summaryKey: "help.topic.router.summary",
    title: "Model router and cost guard",
    summary: "Route tasks to suitable models with transparent fallbacks and local spend limits.",
    keywords: ["router", "model", "cost", "budget", "guard", "usage", "fallback", "pricing", "tokens"],
    body: [
      "Model Router picks a model per task using local rules (task class, keywords, context size, provider or model pattern). Rules have priority and optional fallbacks; when nothing matches, your current model is used. Both router and guard are off by default.",
      "Usage is recorded locally per message with provider, model, tokens, estimated cost and duration — never prompt text. Usage cards show today, this month and this session with per-model breakdown; unknown pricing is shown as unknown rather than fabricated.",
      "Cost Guard can warn, block or downgrade before a send when a daily, monthly or per-session limit is reached. The guard never bypasses Pi permissions.",
    ],
    steps: [
      "Open Settings → Models & Providers → Routing.",
      "Turn on the router and add rules with a task, keywords, target model and optional fallbacks.",
      "Optionally enable Cost Guard, set limits and pick warn/block/downgrade, then test with Preview.",
    ],
    tips: [
      "Preview route decisions before sending; prompts are not persisted.",
      "Reset usage from the guard card when starting a new budget period early.",
    ],
    related: [
      { label: "Open Models & Providers", action: "open-settings", category: "models", section: "routing" },
      { label: "Providers and models", topicId: "providers" },
    ],
  },
  {
    id: "vault",
    category: "security",
    icon: "key",
    titleKey: "help.topic.vault.title",
    summaryKey: "help.topic.vault.summary",
    title: "Secrets vault and encrypted backup",
    summary: "Store provider keys and env vars write-only with OS encryption; export passphrase-protected backups.",
    keywords: ["vault", "secrets", "backup", "passphrase", "encryption", "env", "api key", "safeStorage"],
    body: [
      "Secrets & Env Vault stores values encrypted by the OS safeStorage key in the main process. The renderer sees metadata only: there is no reveal button. Copying a secret uses the main-process clipboard and values are never logged or sent to prompts automatically.",
      "Environment variables are opt-in per secret and are injected only into embedded Pi spawns; reserved runtime keys always win. If the OS vault is unavailable Pi Nook fails closed and disables secret actions instead of writing plaintext.",
      "Encrypted Backup exports selected local sections (preferences, themes, locales, inbox, routines, router, focus, comments, plugins and optionally vault secrets plus SSH/FTP access profiles) into a passphrase-protected .nookbackup file. Preview first, then import with explicit confirmation; secrets and SSH/FTP accesses require an explicit overwrite opt-in.",
      "SSH and FTP access profiles live in a separate write-only Access Vault under Settings → Secrets & Vault → SSH & FTP Access Vault. Passwords, private keys and passphrases are ciphertext-only and can only be copied in the main process; there is no reveal control.",
    ],
    steps: [
      "Open Settings → Secrets & Vault.",
      "Add a secret with name, value, category and optional env injection; save write-only.",
      "Use Backup to export with a strong passphrase, and Preview before importing a backup.",
    ],
    tips: [
      "Backups never include sessions, auth.json, provider credentials or remote tokens.",
      "The passphrase is never stored; losing it makes the backup unrecoverable.",
    ],
    related: [
      { label: "Open Secrets & Vault settings", action: "open-settings", category: "secrets" },
      { label: "SSH and FTP access vault", topicId: "ssh-ftp-vault" },
      { label: "Remote Access security", topicId: "remote" },
    ],
  },
  {
    id: "ssh-ftp-vault",
    category: "security",
    icon: "shield",
    titleKey: "help.topic.ssh-ftp-vault.title",
    summaryKey: "help.topic.ssh-ftp-vault.summary",
    title: "SSH and FTP access vault",
    summary: "Store SSH, SFTP, FTP and FTPS connection profiles write-only with encrypted passwords, keys and passphrases.",
    keywords: ["ssh", "sftp", "ftp", "ftps", "access vault", "connections", "private key", "passphrase", "password", "write-only"],
    body: [
      "The SSH & FTP Access Vault keeps connection metadata (label, protocol, host, port, username, auth method and optional notes) in plain text but stores every password, private key and passphrase as safeStorage ciphertext in the main process. The renderer only receives metadata and stored-secret badges — never values.",
      "Editing a connection with blank secret fields keeps the existing stored credentials; typing a new value replaces it. Copying a secret or passphrase decrypts in the main process and writes straight to the OS clipboard, so the value never enters the renderer, DOM or logs. There is no reveal or export-to-UI control.",
      "If OS safeStorage is unavailable the access vault fails closed with VAULT_UNAVAILABLE and disables adding, editing, copying, deleting and secret backups; there is no plaintext fallback. Encrypted backups include access profiles only when you explicitly opt into secrets and confirm overwrite on import.",
    ],
    steps: [
      "Open Settings → Secrets & Vault → SSH & FTP Access Vault.",
      "Add a connection: choose SSH, SFTP, FTP or FTPS, set host/port/username and authentication, enter the write-only credential and save.",
      "Use Copy password, Copy private key, Copy passphrase or Copy connection hint — stored values never return to the UI.",
    ],
    tips: [
      "Only put non-secret metadata (label, host, username, notes) in metadata fields; secret-looking values are rejected.",
      "Replacing a private key clears its stored passphrase unless you enter a new passphrase in the same save.",
      "Backups include SSH/FTP access profiles only when include secrets is enabled; the .nookbackup file remains scrypt + AES-256-GCM encrypted.",
    ],
    related: [
      { label: "Open SSH & FTP Access Vault", action: "open-settings", category: "secrets", section: "access-vault" },
      { label: "Secrets vault and encrypted backup", topicId: "vault" },
    ],
  },
  {
    id: "reading",
    category: "productivity",
    icon: "book",
    titleKey: "help.topic.reading.title",
    summaryKey: "help.topic.reading.summary",
    title: "Reading Mode and accessibility",
    summary: "Calmer chat typography, a focused Reader, dyslexia-friendly fonts, bionic reading and a ruler.",
    keywords: ["accessibility", "reading", "reader", "dyslexia", "bionic", "ruler", "font", "contrast", "reduced motion"],
    body: [
      "Reading Mode adjusts chat typography with a calmer measure, taller lines and lighter decoration. The full-screen Reader (Ctrl/Cmd+Shift+M) shows the latest messages in a focused reading layout with font size, width, line height and letter spacing controls.",
      "Accessibility options are local-only: a dyslexia-friendly system font stack, Bionic reading (bold word prefixes that skip code and links), a horizontal reading ruler, reduced motion, high contrast and font scale. No fonts are downloaded.",
      "Reader supports keyboard navigation (PageUp/PageDown, Home/End) and works with RTL languages while code blocks and line numbers stay LTR.",
    ],
    steps: [
      "Open Settings → Accessibility & Reading to tune typography and preview live.",
      "Press Ctrl/Cmd+Shift+M or click the TopBar book icon to open Reader.",
      "Use the Reader toolbar to adjust size, width, spacing, bionic reading or the ruler; reset to defaults at any time.",
    ],
    tips: [
      "All reading options default to off/neutral, so the default chat look is unchanged.",
      "Reduced motion also calms modal and streaming animations.",
    ],
    related: [
      { label: "Open Accessibility settings", action: "open-settings", category: "accessibility" },
      { label: "Open Reader", action: "open-reader", labelKey: "help.openReader" },
    ],
  },
  {
    id: "profiles",
    category: "agent",
    icon: "user",
    titleKey: "help.topic.profiles.title",
    summaryKey: "help.topic.profiles.summary",
    title: "Agent profiles",
    summary: "Separate chats, memory, docs, providers and permissions per profile; switch live without restarting.",
    keywords: ["profile", "agent", "switch", "clone", "memory", "soul", "export", "import", "palette"],
    body: [
      "Profiles keep separate agent directories: each has its own sessions, memory database, canonical docs (memory/soul.md, memory/01-user.md, AGENTS.md), provider config, permissions and checkpoints. The default profile uses the base agent directory.",
      "Switching profiles is live: the active RPC stops, services rebind to the target profile and the previous profile is restored if anything fails. Cloning copies docs, the Nook palette and a WAL-safe memory DB, never secrets or config.",
      "Export/import carries persona docs plus the optional Nook palette only — no auth, models, settings, sessions or memory. Each profile can also override the Nook companion colors.",
    ],
    steps: [
      "Open the profile switcher at the bottom of the sidebar or Agent profiles in Spotlight.",
      "Create or clone a profile, then switch with Use profile.",
      "Edit Nook colors per profile or export/import persona docs.",
    ],
    tips: [
      "Per-profile preferences store the last session and workspace; global window bounds are shared.",
      "The active profile name appears in the app data attributes and RPC environment.",
    ],
    related: [
      { label: "Open Agent profiles", action: "open-profiles" },
      { label: "Themes and Theme Studio", topicId: "themes" },
    ],
  },
  {
    id: "shortcuts",
    category: "reference",
    icon: "keyboard",
    titleKey: "help.topic.shortcuts.title",
    summaryKey: "help.topic.shortcuts.summary",
    title: "Keyboard shortcuts",
    summary: "Global shortcuts for Spotlight, capture, modes, panels, Reading Mode and Help Center.",
    keywords: ["keyboard", "shortcuts", "keys", "hotkey", "shortcut", "f1", "escape", "help"],
    body: [
      "Global shortcuts work anywhere in Pi Nook unless a dialog is open and captures the key. On macOS the Ctrl/Cmd labels use Command; elsewhere Ctrl. F1 remains the classic Command Deck, and F2 to F6 open Todo, toggle Plan/Build, open Plan, reload and open Swarm.",
      "Ctrl/Cmd+K opens Spotlight; Ctrl/Cmd+Shift+Space opens Quick Capture; Ctrl/Cmd+Shift+4 captures visual context; Ctrl/Cmd+Shift+M opens Reading Mode; Ctrl/Cmd+Shift+H opens Help Center. Ctrl/Cmd+1..7 open panels and Ctrl/Cmd+, opens Settings.",
      "Inside dialogs, Tab and Shift+Tab cycle focus, Esc closes the dialog (or returns from an article to the Help list) and ModalShell restores focus to the opener when it closes.",
    ],
    steps: [
      "Open the Keyboard shortcuts tab in Help Center for the searchable full list.",
      "Use Ctrl/Cmd+K to reach commands and settings without memorizing shortcuts.",
      "Press Esc to leave dialogs, or F3 to switch between Plan and Build.",
    ],
    tips: [
      "The Shortcuts modal (Command palette → Keyboard shortcuts) shows the same keymap rows.",
      "Shortcut keys and code blocks stay LTR in RTL languages.",
    ],
    related: [
      { label: "Open Help shortcuts tab", action: "open-help" },
      { label: "Spotlight, Quick Capture and Inbox", topicId: "capture" },
    ],
  },
  {
    id: "troubleshooting",
    category: "reference",
    icon: "stethoscope",
    titleKey: "help.topic.troubleshooting.title",
    summaryKey: "help.topic.troubleshooting.summary",
    title: "Troubleshooting and Doctor",
    summary: "Use Doctor, logs and the provider/plugin checks to diagnose common setup problems.",
    keywords: ["troubleshoot", "doctor", "diagnostics", "error", "fix", "health", "logs", "provider", "runtime"],
    body: [
      "If Pi Nook cannot connect, chat or run a tool, start with Doctor (Settings → Data, Diagnostics & About → Open Doctor, or Spotlight 'Doctor'). Doctor checks runtime, permissions, agent directory, config files, vault availability and more, then produces a redacted report.",
      "Provider issues: open Providers & Models, test the connection and verify the default model. A missing runtime can be fixed by letting Pi Nook install the embedded runtime; external pi binaries are unsupported because they skip Nook's bundled safety extensions (permissions and Ask/Plan enforcement) and require an explicit PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI=1 opt-in.",
      "When reporting a problem, copy the redacted Doctor report and check the verbose log if you enabled it. Never share API keys, tokens or vault values; Pi Nook logs and reports redact secrets.",
    ],
    steps: [
      "Open Doctor and run the checks.",
      "Copy the redacted report if you need to ask for help.",
      "For tool or permission problems, open Settings → Permissions & Sandbox and test the command with the policy tester.",
      "Reload the app (F5) after changing plugins or provider settings if a notice asks for it.",
    ],
    tips: [
      "Headless evals never open onboarding or What's New automatically; manual Help entries still work.",
      "Open Help Center with Ctrl/Cmd+Shift+H from any screen.",
    ],
    related: [
      { label: "Open Doctor", labelKey: "help.openDoctor", action: "open-doctor" },
      { label: "Open Settings", labelKey: "help.openSettings", action: "open-settings", category: "about" },
      { label: "Pi documentation", url: "https://pi.dev" },
      { label: "Pi on GitHub", url: "https://github.com/earendil-works/pi" },
    ],
  },
];

/** Only plain http(s) links are allowed to reach the shell.openExternal bridge. */
export function isSafeHelpUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  if (!url || url.length > 2048) return false;
  if (/[\u0000-\u001f\s]/.test(url)) return false;
  return /^https?:\/\/[^/?#@\s]+(?:[/?#][^\s]*)?$/i.test(url);
}

/** Quick actions shown at the top of the Help Center. */
export interface HelpQuickActionDef {
  id: string;
  labelKey: string;
  icon: string;
  action: HelpActionId;
  category?: string;
  section?: string;
}

export const HELP_QUICK_ACTIONS: readonly HelpQuickActionDef[] = [
  { id: "replay-onboarding", labelKey: "help.quick.replayOnboarding", icon: "sparkles", action: "replay-onboarding" },
  { id: "whats-new", labelKey: "help.quick.whatsNew", icon: "bell", action: "open-whats-new" },
  { id: "doctor", labelKey: "help.quick.doctor", icon: "stethoscope", action: "open-doctor" },
  { id: "settings-general", labelKey: "help.quick.settings", icon: "settings", action: "open-settings", category: "general" },
  { id: "settings-providers", labelKey: "help.quick.providers", icon: "cpu", action: "open-settings", category: "models", section: "providers" },
  { id: "settings-permissions", labelKey: "help.quick.permissions", icon: "shield", action: "open-settings", category: "permissions" },
  { id: "settings-appearance", labelKey: "help.quick.appearance", icon: "palette", action: "open-settings", category: "appearance" },
  { id: "settings-remote", labelKey: "help.quick.remote", icon: "radio", action: "open-settings", category: "remote" },
  { id: "settings-secrets", labelKey: "help.quick.secrets", icon: "key", action: "open-settings", category: "secrets" },
  { id: "settings-access-vault", labelKey: "help.quick.accessVault", icon: "shield", action: "open-settings", category: "secrets", section: "access-vault" },
  { id: "settings-accessibility", labelKey: "help.quick.accessibility", icon: "accessible", action: "open-settings", category: "accessibility" },
  { id: "shortcuts", labelKey: "help.quick.shortcuts", icon: "keyboard", action: "open-shortcuts" },
];

export const HELP_TOPIC_IDS: readonly string[] = HELP_TOPICS.map((topic) => topic.id);

export function getHelpTopic(id: string): HelpTopic | null {
  const found = HELP_TOPICS.find((topic) => topic.id === String(id || "").trim());
  return found ? cloneTopic(found) : null;
}

function cloneTopic(topic: HelpTopic): HelpTopic {
  return {
    ...topic,
    keywords: [...topic.keywords],
    body: [...topic.body],
    ...(topic.steps ? { steps: [...topic.steps] } : {}),
    ...(topic.tips ? { tips: [...topic.tips] } : {}),
    ...(topic.related ? { related: topic.related.map((link) => ({ ...link })) } : {}),
  };
}

export function getHelpTopics(): HelpTopic[] {
  return HELP_TOPICS.map(cloneTopic);
}

export const HELP_SEARCH_LIMIT = 40;
export const HELP_SEARCH_MAX_LIMIT = 50;

export interface HelpSearchOptions {
  translate?: (key: string) => string;
  limit?: number;
}

export interface HelpSearchResult {
  topic: HelpTopic;
  score: number;
  matchedIn: string[];
}

function translateOr(translate: ((key: string) => string) | undefined, key: string, fallback: string): string {
  if (!translate) return fallback;
  try {
    const value = translate(key);
    return value && value !== key ? value : fallback;
  } catch {
    return fallback;
  }
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return false;
  let index = 0;
  for (let i = 0; i < haystack.length && index < needle.length; i += 1) {
    if (haystack[i] === needle[index]) index += 1;
  }
  return index === needle.length;
}

type HelpFieldName = "title" | "keywords" | "summary" | "body" | "steps" | "tips";

interface HelpSearchField {
  name: HelpFieldName;
  text: string;
  base: number;
}

function topicSearchFields(topic: HelpTopic, translate?: (key: string) => string): HelpSearchField[] {
  const title = translateOr(translate, topic.titleKey, topic.title);
  const summary = translateOr(translate, topic.summaryKey, topic.summary);
  const fields: HelpSearchField[] = [
    { name: "title", text: `${title} ${topic.title}`.toLowerCase(), base: 100 },
    { name: "keywords", text: topic.keywords.join(" ").toLowerCase(), base: 46 },
    { name: "summary", text: `${summary} ${topic.summary}`.toLowerCase(), base: 30 },
    { name: "body", text: topic.body.join(" ").toLowerCase(), base: 22 },
  ];
  if (topic.steps?.length) fields.push({ name: "steps", text: topic.steps.join(" ").toLowerCase(), base: 18 });
  if (topic.tips?.length) fields.push({ name: "tips", text: topic.tips.join(" ").toLowerCase(), base: 18 });
  return fields;
}

function scoreTokenInField(token: string, field: HelpSearchField): { score: number; exact: boolean } {
  const text = field.text;
  if (!text) return { score: 0, exact: false };
  if (text === token) return { score: field.base + 20, exact: true };
  const words = text.split(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff\u0600-\u06ff]+/i).filter(Boolean);
  if (words.includes(token)) return { score: field.base + 10, exact: false };
  if (text.startsWith(token)) return { score: field.base + 5, exact: false };
  if (words.some((word) => word.startsWith(token))) return { score: field.base, exact: false };
  if (text.includes(token)) return { score: Math.max(1, field.base - 12), exact: false };
  if (token.length >= 3 && isSubsequence(token, text)) return { score: Math.max(1, field.base - 26), exact: false };
  return { score: 0, exact: false };
}

/**
 * Ranked, case-insensitive help search over title, keywords, summary, body,
 * steps and tips. Substring matches outrank fuzzy subsequence matches; every
 * query token must match at least one field. Results are bounded (default 40,
 * max 50) and deterministic. An empty query returns topics in canonical order,
 * optionally filtered by category.
 */
export function searchHelpTopics(
  query: string,
  category?: HelpCategoryId | "all" | null,
  options: HelpSearchOptions = {},
): HelpSearchResult[] {
  const rawLimit = Number(options.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(HELP_SEARCH_MAX_LIMIT, Math.floor(rawLimit))
    : HELP_SEARCH_LIMIT;
  const activeCategory = category && category !== "all" && HELP_CATEGORY_IDS.includes(category as HelpCategoryId)
    ? (category as HelpCategoryId)
    : null;
  const pool = HELP_TOPICS.filter((topic) => !activeCategory || topic.category === activeCategory);
  const normalized = String(query ?? "").trim().toLowerCase();
  if (!normalized) {
    return pool.slice(0, limit).map((topic) => ({ topic: cloneTopic(topic), score: 0, matchedIn: [] }));
  }
  const tokens = normalized.split(/\s+/).filter(Boolean).slice(0, 6);
  if (tokens.length === 0) {
    return pool.slice(0, limit).map((topic) => ({ topic: cloneTopic(topic), score: 0, matchedIn: [] }));
  }
  const scored: Array<{ topic: HelpTopic; score: number; matchedIn: string[]; index: number }> = [];
  pool.forEach((topic, index) => {
    const fields = topicSearchFields(topic, options.translate);
    let total = 0;
    let allMatched = true;
    const matched = new Set<string>();
    for (const token of tokens) {
      let best = 0;
      let bestField: HelpFieldName | null = null;
      for (const field of fields) {
        const { score } = scoreTokenInField(token, field);
        if (score > best) {
          best = score;
          bestField = field.name;
        }
      }
      if (best <= 0 || !bestField) {
        allMatched = false;
        break;
      }
      total += best;
      matched.add(bestField);
    }
    if (!allMatched) return;
    // Prefer exact title matches when scores tie.
    const titleExact = tokens.every((token) => fields[0].text.split(/\s+/).includes(token));
    if (titleExact) total += 15;
    scored.push({
      topic: cloneTopic(topic),
      score: total,
      matchedIn: Array.from(matched),
      index,
    });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, limit).map(({ topic, score, matchedIn }) => ({ topic, score, matchedIn }));
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts reference
// ---------------------------------------------------------------------------

export interface HelpShortcut {
  id: string;
  keys: string;
  label: string;
  group: string;
}

function shortcutGroup(id: string): string {
  if (id === "openHelp") return "Help";
  if (id === "newChat") return "Session";
  if (id === "commandPalette" || id === "recall" || id === "commandPaletteF1") return "Search";
  if (id === "quickCapture" || id === "visualCapture") return "Capture";
  if (id.startsWith("togglePlan") || id.startsWith("openPlan") || id === "openTodoF2") return "Modes & panels";
  if (id.startsWith("panel") || id === "openSwarmF6" || id === "toggleTerminal" || id === "toggleBrowser") return "Panels";
  if (id === "toggleSidebar" || id === "openReader") return "View";
  if (id === "reloadF5" || id === "reloadShift" || id === "settings") return "App";
  if (id === "send" || id === "newline") return "Composer";
  if (id === "escape") return "Dialogs";
  return "App";
}

const EXTRA_HELP_SHORTCUTS: readonly HelpShortcut[] = [
  { id: "focusTrap", keys: "Tab / Shift + Tab", label: "Move focus inside a dialog", group: "Dialogs" },
  { id: "spotlightNav", keys: "↑ / ↓ / Enter", label: "Navigate and run Spotlight results", group: "Dialogs" },
  { id: "onboardingNav", keys: "← / →", label: "Previous / next onboarding step", group: "Help" },
];

/** Safe static shortcut reference derived from the live keymap + dialog rows. */
export function getHelpShortcuts(): HelpShortcut[] {
  const fromKeymap: HelpShortcut[] = KEYMAP.map((def) => ({
    id: def.id,
    keys: def.keys,
    label: def.label,
    group: shortcutGroup(def.id),
  }));
  const seen = new Set(fromKeymap.map((row) => row.id));
  const extras = EXTRA_HELP_SHORTCUTS.filter((row) => !seen.has(row.id)).map((row) => ({ ...row }));
  return [...fromKeymap, ...extras];
}

export const HELP_SHORTCUT_LIMIT = 100;

export function filterHelpShortcuts(query: string, shortcuts: HelpShortcut[] = getHelpShortcuts()): HelpShortcut[] {
  const normalized = String(query ?? "").trim().toLowerCase();
  const pool = shortcuts.slice(0, HELP_SHORTCUT_LIMIT);
  if (!normalized) return pool.map((row) => ({ ...row }));
  const tokens = normalized.split(/\s+/).filter(Boolean).slice(0, 6);
  const scored: Array<{ row: HelpShortcut; score: number; index: number }> = [];
  pool.forEach((row, index) => {
    const keys = row.keys.toLowerCase();
    const label = row.label.toLowerCase();
    const group = row.group.toLowerCase();
    let total = 0;
    let matched = true;
    for (const token of tokens) {
      let best = 0;
      if (keys === token) best = 80;
      else if (keys.includes(token)) best = 60;
      else if (label.split(/\s+/).includes(token)) best = 55;
      else if (label.includes(token)) best = 40;
      else if (group.includes(token)) best = 25;
      else if (token.length >= 3 && (isSubsequence(token, label) || isSubsequence(token, keys))) best = 12;
      if (best <= 0) {
        matched = false;
        break;
      }
      total += best;
    }
    if (matched) scored.push({ row, score: total, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, HELP_SHORTCUT_LIMIT).map(({ row }) => ({ ...row }));
}

// ---------------------------------------------------------------------------
// Help state (persisted globally in prefs.json `help`)
// ---------------------------------------------------------------------------

export interface HelpState {
  onboardingCompletedVersion?: string;
  onboardingCompletedAt?: string;
  whatsNewSeenVersion?: string;
}

export interface HelpStatePatch {
  onboardingCompletedVersion?: string | null;
  onboardingCompletedAt?: string | null;
  whatsNewSeenVersion?: string | null;
}

const HELP_STATE_FIELDS = new Set(["onboardingCompletedVersion", "onboardingCompletedAt", "whatsNewSeenVersion"]);

/** Lenient read normalization: malformed fields are omitted, never thrown. */
export function normalizeHelpState(raw: unknown): HelpState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const value = raw as Record<string, unknown>;
  const state: HelpState = {};
  if (isValidHelpVersion(value.onboardingCompletedVersion)) {
    state.onboardingCompletedVersion = value.onboardingCompletedVersion;
  }
  if (isValidHelpTimestamp(value.onboardingCompletedAt)) {
    state.onboardingCompletedAt = value.onboardingCompletedAt;
  }
  if (isValidHelpVersion(value.whatsNewSeenVersion)) {
    state.whatsNewSeenVersion = value.whatsNewSeenVersion;
  }
  return state;
}

/** Strict IPC patch parsing: unknown fields or invalid values throw. */
export function parseHelpStatePatch(raw: unknown): HelpStatePatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Help state patch must be an object");
  }
  const input = raw as Record<string, unknown>;
  const patch: HelpStatePatch = {};
  for (const key of Object.keys(input)) {
    if (!HELP_STATE_FIELDS.has(key)) {
      throw new Error(`Unknown help state field "${key}"`);
    }
    const value = input[key];
    if (value === undefined) continue;
    if (value === null) {
      (patch as Record<string, unknown>)[key] = null;
      continue;
    }
    if (key === "onboardingCompletedAt") {
      if (!isValidHelpTimestamp(value)) {
        throw new Error('help field "onboardingCompletedAt" must be an ISO-8601 timestamp');
      }
      patch.onboardingCompletedAt = value;
      continue;
    }
    if (!isValidHelpVersion(value)) {
      throw new Error(`help field "${key}" must be a semantic version like 0.5.0`);
    }
    (patch as Record<string, unknown>)[key] = value;
  }
  return patch;
}

/** Apply a validated patch to the current state; null removes a field. */
export function applyHelpStatePatch(current: HelpState | null | undefined, rawPatch: unknown): HelpState {
  const next: HelpState = normalizeHelpState(current);
  const patch = parseHelpStatePatch(rawPatch);
  if (patch.onboardingCompletedVersion === null) delete next.onboardingCompletedVersion;
  else if (patch.onboardingCompletedVersion !== undefined) next.onboardingCompletedVersion = patch.onboardingCompletedVersion;
  if (patch.onboardingCompletedAt === null) delete next.onboardingCompletedAt;
  else if (patch.onboardingCompletedAt !== undefined) next.onboardingCompletedAt = patch.onboardingCompletedAt;
  if (patch.whatsNewSeenVersion === null) delete next.whatsNewSeenVersion;
  else if (patch.whatsNewSeenVersion !== undefined) next.whatsNewSeenVersion = patch.whatsNewSeenVersion;
  return normalizeHelpState(next);
}

// ---------------------------------------------------------------------------
// Auto-open gating (real app first run / unseen release, never blocking evals)
// ---------------------------------------------------------------------------

export type HelpAutoOpenKind = "onboarding" | "whats-new" | null;
export type HelpAutoOpenReason =
  | "env-force-onboarding"
  | "env-force-whats-new"
  | "headless-eval"
  | "first-run"
  | "unseen-release"
  | "up-to-date";

export interface HelpAutoOpenEnv {
  PI_NOOK_ONBOARDING?: string;
  PI_NOOK_WHATS_NEW?: string;
  PI_NOOK_EVAL_HEADLESS?: string;
}

export interface HelpAutoOpenInput {
  help?: HelpState | null;
  headless?: boolean;
  env?: HelpAutoOpenEnv | Record<string, string | undefined>;
  latestVersion?: string;
}

export interface HelpAutoOpenDecision {
  kind: HelpAutoOpenKind;
  reason: HelpAutoOpenReason;
}

export function isHelpHeadlessEval(env?: HelpAutoOpenEnv | Record<string, string | undefined>): boolean {
  return Boolean(env && (env as Record<string, string | undefined>).PI_NOOK_EVAL_HEADLESS === "1");
}

/**
 * Resolve which help surface (if any) should auto-open after boot.
 *
 * - `PI_NOOK_ONBOARDING=force` always opens onboarding (wins over everything).
 * - `PI_NOOK_WHATS_NEW=force` always opens What's New.
 * - Under headless eval (`PI_NOOK_EVAL_HEADLESS=1` or `headless: true`) normal
 *   auto-open is disabled so existing eval launches are never blocked.
 * - Otherwise: first run (no onboardingCompletedVersion) → onboarding; then an
 *   unseen release (whatsNewSeenVersion older than latest/missing) → What's New.
 */
export function resolveHelpAutoOpen(input: HelpAutoOpenInput = {}): HelpAutoOpenDecision {
  const env = (input.env || {}) as Record<string, string | undefined>;
  if (env.PI_NOOK_ONBOARDING === "force") {
    return { kind: "onboarding", reason: "env-force-onboarding" };
  }
  if (env.PI_NOOK_WHATS_NEW === "force") {
    return { kind: "whats-new", reason: "env-force-whats-new" };
  }
  if (input.headless === true || isHelpHeadlessEval(env)) {
    return { kind: null, reason: "headless-eval" };
  }
  const latest = input.latestVersion || LATEST_WHATS_NEW_VERSION;
  const help = normalizeHelpState(input.help);
  if (!help.onboardingCompletedVersion) {
    return { kind: "onboarding", reason: "first-run" };
  }
  if (!hasSeenWhatsNew(help.whatsNewSeenVersion, latest)) {
    return { kind: "whats-new", reason: "unseen-release" };
  }
  return { kind: null, reason: "up-to-date" };
}

export function shouldAutoOpenOnboarding(input: HelpAutoOpenInput = {}): boolean {
  return resolveHelpAutoOpen(input).kind === "onboarding";
}

export function shouldAutoOpenWhatsNew(input: HelpAutoOpenInput = {}): boolean {
  return resolveHelpAutoOpen(input).kind === "whats-new";
}

export function getHelpStateDefault(): HelpState {
  return {};
}
