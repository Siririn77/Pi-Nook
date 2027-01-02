import { create } from "zustand";
import type {
  AgentMode,
  AgentProfileInfo,
  AgentProfileListResult,
  AppInfo,
  CompactionSettingsResult,
  ExtensionDialog,
  FocusActiveState,
  FocusBreakInput,
  FocusHistoryEntry,
  FocusHistoryResult,
  FocusMutationResult,
  FocusSnapshot,
  FocusStartInput,
  FocusStats,
  GitInfo,
  InboxAddInput,
  InboxCounts,
  InboxItem,
  InboxListFilter,
  InboxListResult,
  InboxUpdateInput,
  Routine,
  RoutineAction,
  RoutineHistoryEntry,
  RoutineHistoryQuery,
  RoutineHistoryResult,
  RoutineInput,
  RoutineListResult,
  RoutineRunResult,
  RoutinesStatus,
  RoutineTrigger,
  RoutineUpdateInput,
  LspDiagnosticsSummary,
  McpState,
  MemoryFileInfo,
  MigrationResult,
  ModelInfo,
  NookPreset,
  NookTheme,
  PendingEdit,
  VisualComposerAttachment,
  ThemeDeleteResult,
  ThemeListResult,
  ThemeRecord,
  ThemeSaveInput,
  ThemeSaveResult,
  LocaleListResult,
  LocaleSaveInput,
  LocaleSaveResult,
  LocaleDeleteResult,
  LocaleImportPayload,
  LocaleImportResult,
  LocaleExportPayload,
  LocaleExportResult,
  PluginDeleteResult,
  PluginExportPayload,
  PluginExportResult,
  PluginGetResult,
  PluginImportPayload,
  PluginImportResult,
  PluginListResult,
  PluginRecord,
  PluginSaveInput,
  PluginSaveResult,
  PluginSetEnabledResult,
  PluginTemplate,
  PluginTemplateListResult,
  RemoteAdapterStatus,
  RemoteAuditQuery,
  RemoteAuditQueryResult,
  RemoteConfigPatch,
  RemoteManagerStatus,
  RemotePairingCreateResult,
  RemotePlatform,
  RemotePublicConfig,
  RemoteVaultStatus,
  PermissionMode,
  PermissionRequest,
  PermissionResponse,
  PermissionTestResult,
  PermissionsConfig,
  PermissionsSnapshot,
  PlanState,
  Prefs,
  RecallJump,
  RecallJumpTarget,
  ChatJump,
  PromptAttachment,
  RestoreCheckpointResult,
  QueueState,
  RouterPreviewRequest,
  RouterRecordUsageInput,
  RpcCommandItem,
  RpcRecord,
  SessionInfo,
  SessionChatHistoryState,
  SessionStats,
  SettingsCategory,
  SkillsState,
  StatusItem,
  SwarmApplyGroupResult,
  SwarmApplyResult,
  SwarmGroupState,
  SwarmTimelineEvent,
  ToastItem,
  WorktreeDiffResult,
  ModalPayloadMap,
  WorkbenchState,
  WorkbenchTab,
  WorkbenchTarget,
  TodoItem,
  ToolExecution,
  UIMessage,
  VaultStatus,
  VaultSecretMetadata,
  VaultSetInput,
  VaultSetResult,
  VaultDeleteResult,
  AccessConnectionMetadata,
  AccessVaultStatus,
  AccessVaultSaveInput,
  AccessVaultSaveResult,
  AccessVaultDeleteResult,
  BackupPreview,
  BackupExportOptions,
  BackupExportResult,
  BackupPreviewResult,
  BackupImportOptions,
  BackupImportResult,
  HelpAutoOpenDecision,
  HelpState,
  HelpStateResult,
  SttConfig,
  SttDownloadInput,
  SttDownloadResult,
  SttStatus,
  SttTranscribeInput,
  SttTranscribeResult,
  UpdateState,
} from "../types";
import {
  contentImages,
  contentTextBlocks,
  contentToText,
  EMPTY_QUEUE_STATE,
  nextKey,
  normalizeAssistantContent,
  queueToTexts,
  reconcileSessionQueues,
  sessionRuntimeKey,
  uiMessageFromRaw,
} from "../lib/messages";
import { estimateMessageTokens } from "../lib/context";
import { formatPromptWithAttachments, parsePromptAttachments } from "../lib/attachments";
import {
  clearStoredComposerDraft,
  migrateStoredComposerDraft,
  newChatDraftKey,
  sessionDraftKey,
} from "../lib/composer-drafts";
import { mergeSwarmEvents, mergeSwarmGroups } from "../lib/swarm-events";
import {
  DEFAULT_UI_PREFS,
  canonicalSettingsCategory,
  normalizeUiPrefs,
  type UiPrefs,
  type UiPrefsPatch,
} from "../lib/settings-registry";
import { applyLocaleToDocument, getI18nLanguage, setCustomLocalePacks, setI18nLanguage } from "../lib/i18n";
import { normalizeReadingPrefs, READING_STORAGE_KEY } from "../lib/reading";
import { LATEST_ONBOARDING_VERSION, LATEST_WHATS_NEW_VERSION } from "../lib/help-content";
import { translate as translateText } from "../lib/i18n";
import {
  formatRouterUsd,
  type RouterConfig,
  type RouterRouteResult,
  type RouterUsageSummaryResult,
} from "../lib/model-router";
import type { LocalePack } from "../lib/locale-spec";
import type { ContextBreakdownResult } from "../lib/context-breakdown";

export type ModalKind = "settings" | "themeStudio" | "shortcuts" | "about" | "model" | "thinking" | "rename" | "command" | "spotlight" | "inbox" | "quickCapture" | "focus" | "visualCapture" | "fork" | "plan" | "todo" | "memory" | "context" | "git" | "swarm" | "recall" | "chatHistory" | "rewind" | "stage" | "chronicle" | "profiles" | "flight" | "mcp" | "diagnostics" | "skills" | "workbench" | "providers" | "doctor" | "reader" | "onboarding" | "whats-new" | "help";
export type ModalState = {
  [K in ModalKind]: { kind: K; payload?: ModalPayloadMap[K] };
}[ModalKind];

function workbenchForModal(modal: ModalState | null, current: WorkbenchState): WorkbenchState {
  if (modal?.kind === "workbench") {
    const payload = modal.payload || {};
    return {
      open: true,
      tab: payload.tab || current.tab || "overview",
      target: payload.target || {},
    };
  }
  return { ...current, open: false };
}

export interface AppSettings {
  notifications: boolean;
  reducedMotion: boolean;
  fontScale: "small" | "medium" | "large";
}

const EMPTY_PLAN: PlanState = { active: false, mode: "build", plan: "", title: "", updatedAt: null };
const EMPTY_FOCUS_STATS: FocusStats = {
  now: 0,
  todaySessions: 0,
  todayMinutes: 0,
  weekSessions: 0,
  weekMinutes: 0,
  totalSessions: 0,
  totalMinutes: 0,
  streakDays: 0,
  abandoned: 0,
  abandonedToday: 0,
};

function focusSnapshotPatch(result: FocusMutationResult | null | undefined): Partial<AppState> {
  if (!result || typeof result !== "object") return { focusLoading: false, focusError: null };
  return {
    focusActive: result.active ? { ...result.active } : null,
    focusHistory: Array.isArray(result.history) ? result.history : [],
    focusStats: result.stats ? { ...result.stats } : { ...EMPTY_FOCUS_STATS },
    focusLoading: false,
    focusError: null,
  };
}
const SETTINGS_KEY = "pi-nook-settings-v1";
export const SETTINGS_CATEGORY_KEY = "pi-nook-settings-category-v1";
const TERMINAL_HEIGHT_KEY = "pi-nook-terminal-height-v1";
const DEFAULT_TERMINAL_HEIGHT = 280;
const MIN_TERMINAL_HEIGHT = 160;
const MAX_TERMINAL_HEIGHT = 1200;

function clampTerminalHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TERMINAL_HEIGHT;
  return Math.min(MAX_TERMINAL_HEIGHT, Math.max(MIN_TERMINAL_HEIGHT, Math.round(value)));
}

function loadTerminalHeight(): number {
  try {
    const raw = Number(localStorage.getItem(TERMINAL_HEIGHT_KEY));
    return Number.isFinite(raw) && raw > 0 ? clampTerminalHeight(raw) : DEFAULT_TERMINAL_HEIGHT;
  } catch {
    return DEFAULT_TERMINAL_HEIGHT;
  }
}

function loadLocalSettings(): AppSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return {
      notifications: raw.notifications !== false,
      reducedMotion: Boolean(raw.reducedMotion),
      fontScale: raw.fontScale === "small" || raw.fontScale === "large" ? raw.fontScale : "medium",
    };
  } catch {
    return { notifications: true, reducedMotion: false, fontScale: "medium" };
  }
}

function saveLocalSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage failures
  }
}

function loadLocalReadingPrefs(): ReturnType<typeof normalizeReadingPrefs> | Record<string, never> {
  try {
    const raw = localStorage.getItem(READING_STORAGE_KEY);
    if (!raw) return {};
    return normalizeReadingPrefs(JSON.parse(raw));
  } catch {
    return {};
  }
}

function saveLocalReadingPrefs(prefs: UiPrefs): void {
  try {
    localStorage.setItem(READING_STORAGE_KEY, JSON.stringify(normalizeReadingPrefs(prefs)));
  } catch {
    // ignore storage failures
  }
}

function loadSettingsCategory(): SettingsCategory {
  try {
    const raw = localStorage.getItem(SETTINGS_CATEGORY_KEY);
    // Tolerate legacy Settings 2.0 values (`diagnostics`/`advanced` -> `about`).
    return canonicalSettingsCategory(raw) || "general";
  } catch {
    return "general";
  }
}

function saveSettingsCategory(category: SettingsCategory): void {
  try {
    localStorage.setItem(SETTINGS_CATEGORY_KEY, category);
  } catch {
    // ignore storage failures
  }
}

let rpcEpoch = 0;
let profileEpoch = 0;
let toastCounter = 1;
let gitEpoch = 0;
let gitQuickEpoch = 0;
let gitRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let statsFetchSeq = 0;
let contextBreakdownSeq = 0;
let sessionsRefreshInFlight: Promise<void> | null = null;
let sessionsRefreshAgain = false;
let backupPreviewRequestSeq = 0;
let backupPreviewInFlight = false;

async function rpcCommand<T = any>(command: Record<string, unknown>): Promise<T> {
  return await window.piDesktop.rpc.command(command);
}

function hasRunningToolExec(state: AppState): boolean {
  return Object.values(state.toolExec || {}).some((entry) => entry?.status === "running");
}

function settledStoppedToolExec(state: AppState): Record<string, ToolExecution> {
  let changed = false;
  const toolExec: Record<string, ToolExecution> = {};
  for (const [id, entry] of Object.entries(state.toolExec || {})) {
    if (entry?.status === "running") {
      changed = true;
      toolExec[id] = {
        ...entry,
        status: "error",
        isError: true,
        resultText: entry.resultText || "Stopped by user",
      };
    } else {
      toolExec[id] = entry;
    }
  }
  return changed ? toolExec : state.toolExec;
}

async function waitForRpcIdle(timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const state = await rpcCommand<{ isStreaming?: boolean }>({ type: "get_state" });
      if (!state?.isStreaming) return;
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

type MessageActionKind = "edit" | "retract" | "retry";

async function prepareMessageAction(get: () => AppState, kind: MessageActionKind): Promise<boolean> {
  const state = get();
  if (state.compacting) {
    state.pushToast("Compacting context — wait for it to finish", "warning");
    return false;
  }
  if (!state.busy && !hasRunningToolExec(state)) return true;
  const label =
    kind === "edit" ? "edit this message" : kind === "retry" ? "retry this turn" : "retract this message and later turns";
  if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(`Stop the current run and ${label}?`)) {
    return false;
  }
  await get().stopAgent();
  await waitForRpcIdle();
  await new Promise((resolve) => setTimeout(resolve, 100));
  try {
    await get().refreshMessages();
  } catch {
    // keep current messages if the refresh fails
  }
  try {
    await get().refreshBranchState();
  } catch {
    // keep current branch state if the refresh fails
  }
  return true;
}

function messageCommand(action: string, ordinal: number, message?: UIMessage): string {
  const timestamp =
    typeof message?.timestamp === "number" && Number.isFinite(message.timestamp) && message.timestamp > 0
      ? ` ${message.timestamp}`
      : "";
  return `/nook-message ${action} ${ordinal}${timestamp}`;
}

async function fetchProfilesListSafe(): Promise<AgentProfileListResult | null> {
  try {
    const api = window.piDesktop?.profiles;
    if (!api?.list) return null;
    const result = await api.list();
    return result && typeof result === "object" ? result : null;
  } catch {
    return null;
  }
}

function normalizeProfiles(profiles: AgentProfileInfo[] | undefined, activeId: string): AgentProfileInfo[] {
  return (Array.isArray(profiles) ? profiles : [])
    .filter((profile): profile is AgentProfileInfo => Boolean(profile && typeof profile === "object"))
    .map((profile) => ({ ...profile, active: profile.id === activeId }));
}

function stripAnsi(value: string): string {
  return value.replace(/\x1b\[[0-9;]*m/g, "");
}

function ipcErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "").trim() || message;
}

async function invokeUpdates(method: "state" | "check" | "download" | "cancel" | "install"): Promise<UpdateState> {
  const api = window.piDesktop?.updates;
  if (!api || typeof (api as any)[method] !== "function") {
    throw new Error("Application updates are unavailable in this build.");
  }
  const result = await (api as any)[method]();
  if (!result || typeof result !== "object") {
    throw new Error("The updater returned an invalid state.");
  }
  return result as UpdateState;
}

/**
 * Pi reports `tokens: null` after compaction until the next assistant response,
 * and a fresh session has no provider usage yet. Attach a clearly marked
 * chars/4 estimate so the ring and Context panel never sit on a dead dash.
 */
function attachContextFallback(stats: SessionStats, messages: UIMessage[], model: ModelInfo | null): SessionStats {
  const usage = stats.contextUsage;
  const contextWindow = usage?.contextWindow || model?.contextWindow || 0;
  if (!contextWindow || contextWindow <= 0) return stats;
  if (usage && typeof usage.tokens === "number" && Number.isFinite(usage.tokens)) {
    const percent = typeof usage.percent === "number" ? usage.percent : (usage.tokens / contextWindow) * 100;
    return { ...stats, contextUsage: { ...usage, contextWindow, percent, estimated: false } };
  }
  const tokens = estimateMessageTokens(messages);
  return {
    ...stats,
    contextUsage: {
      tokens,
      contextWindow,
      percent: (tokens / contextWindow) * 100,
      estimated: true,
    },
  };
}

function normalizePlanState(input: Partial<PlanState> | undefined, previous: PlanState): PlanState {
  if (!input) return previous;
  const mode =
    input.mode === "ask" || input.mode === "plan" || input.mode === "build"
      ? input.mode
      : typeof input.active === "boolean"
        ? input.active
          ? "plan"
          : "build"
        : previous.mode || (previous.active ? "plan" : "build");
  return {
    active: mode === "plan",
    mode,
    plan: typeof input.plan === "string" ? input.plan : previous.plan,
    title: typeof input.title === "string" ? input.title : previous.title,
    updatedAt: input.updatedAt !== undefined ? input.updatedAt : previous.updatedAt,
  };
}

function normalizeTodoItems(raw: any): TodoItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === "object")
    .map((item, idx) => ({
      id: typeof item.id === "number" ? item.id : idx + 1,
      title: String(item.title ?? ""),
      details: String(item.details ?? ""),
      status: ["pending", "in_progress", "done", "blocked"].includes(item.status) ? item.status : "pending",
      report: typeof item.report === "string" ? item.report : undefined,
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : undefined,
      startedAt: typeof item.startedAt === "number" ? item.startedAt : undefined,
      completedAt: typeof item.completedAt === "number" ? item.completedAt : undefined,
    }));
}

function extractToolResultState(messages: UIMessage[], previousPlan: PlanState, previousTodo: TodoItem[]) {
  let plan = previousPlan;
  let todo = previousTodo;
  for (const message of messages) {
    if (message.role !== "toolResult") continue;
    const details = message.details;
    if (!details || typeof details !== "object") continue;
    if (message.toolName === "todo" && Array.isArray(details.items)) {
      todo = normalizeTodoItems(details.items);
    }
    if (message.toolName === "plan" && typeof details.plan === "string") {
      plan = normalizePlanState(
        {
          plan: details.plan,
          title: typeof details.title === "string" ? details.title : plan.title,
          updatedAt: typeof details.updatedAt === "number" ? details.updatedAt : plan.updatedAt,
        },
        plan,
      );
    }
  }
  return { plan, todo };
}

export interface QueuedPrompt {
  text: string;
  images?: { type: "image"; data: string; mimeType: string }[];
  files?: PromptAttachment[];
}

export interface AppState {
  booted: boolean;
  appReady: boolean;
  profiles: AgentProfileInfo[];
  activeProfileId: string;
  profileSwitching: boolean;
  nookPresets: NookPreset[];
  appInfo: AppInfo | null;
  prefs: Prefs | null;
  themes: ThemeRecord[];
  customLocales: LocalePack[];
  activeThemeId: string;
  plugins: PluginRecord[];
  enabledPlugins: string[];
  pluginTemplates: PluginTemplate[];
  pluginError: string | null;
  remoteStatus: RemoteManagerStatus | null;
  remoteConfig: RemotePublicConfig | null;
  remoteVault: RemoteVaultStatus | null;
  remoteAudit: RemoteAuditQueryResult | null;
  remoteAdapters: RemoteAdapterStatus[];
  remoteError: string | null;
  inbox: InboxItem[];
  inboxCounts: InboxCounts;
  inboxLoading: boolean;
  inboxError: string | null;
  focusActive: FocusActiveState | null;
  focusStats: FocusStats;
  focusHistory: FocusHistoryEntry[];
  focusLoading: boolean;
  focusError: string | null;
  focusOffer: { label?: string; breakMinutes: number; completed: boolean } | null;
  routines: Routine[];
  routinesHistory: RoutineHistoryEntry[];
  routinesStatus: RoutinesStatus;
  routerConfig: RouterConfig | null;
  routerUsageSummary: RouterUsageSummaryResult | null;
  routerLoading: boolean;
  routerSaving: boolean;
  routerError: string | null;
  sttStatus: SttStatus | null;
  sttConfig: SttConfig | null;
  sttLoading: boolean;
  sttSaving: boolean;
  sttDownloading: string | null;
  sttInstallStep: string | null;
  sttError: string | null;
  updateState: UpdateState | null;
  updateActionError: string | null;
  vaultStatus: VaultStatus | null;
  vaultSecrets: VaultSecretMetadata[];
  vaultLoading: boolean;
  vaultSaving: boolean;
  vaultError: string | null;
  accessVaultStatus: AccessVaultStatus | null;
  accessConnections: AccessConnectionMetadata[];
  accessVaultLoading: boolean;
  accessVaultSaving: boolean;
  accessVaultError: string | null;
  backupPreview: BackupPreview | null;
  backupPreviewInput: { filePath: string; passphrase: string } | null;
  backupBusy: boolean;
  backupError: string | null;
  settings: AppSettings;
  uiPrefs: UiPrefs;
  helpState: HelpState;
  helpLoaded: boolean;
  helpAutoOpen: HelpAutoOpenDecision | null;
  ideOpen: boolean;
  ideFile: string | null;
  settingsCategory: SettingsCategory;
  permissionsSnapshot: PermissionsSnapshot | null;
  permissionsLoading: boolean;
  permissionsError: string | null;
  permissionRequests: PermissionRequest[];
  rpcStatus: "idle" | "starting" | "ready" | "exited" | "error";
  rpcError: string | null;
  rpcLog: string[];
  sessions: SessionInfo[];
  sessionsLoaded: boolean;
  workingSessions: string[];
  activeSessionPath: string | null;
  activeSessionId: string | null;
  activeTitle: string;
  cwd: string;
  sessionName: string | null;
  messages: UIMessage[];
  toolExec: Record<string, ToolExecution>;
  busy: boolean;
  /** Wall-clock start of the active run in this session (per-session, restored on switch). */
  runStartedAt: number | null;
  compacting: boolean;
  queuedPrompts: QueuedPrompt[];
  queues: QueueState;
  planState: PlanState;
  todoItems: TodoItem[];
  model: ModelInfo | null;
  thinkingLevel: string;
  availableModels: ModelInfo[];
  availableThinking: string[];
  commands: RpcCommandItem[];
  stats: SessionStats | null;
  contextBreakdown: ContextBreakdownResult | null;
  contextBreakdownLoading: boolean;
  contextBreakdownError: string | null;
  autoCompactionEnabled: boolean;
  compactionSettings: CompactionSettingsResult | null;
  compactionLoading: boolean;
  compactionSaving: boolean;
  mcpState: McpState | null;
  mcpLoading: boolean;
  lspState: LspDiagnosticsSummary | null;
  lspLoading: boolean;
  skillsState: SkillsState | null;
  skillsLoading: boolean;
  statuses: Record<string, string>;
  toasts: ToastItem[];
  dialogs: ExtensionDialog[];
  sidebarOpen: boolean;
  browserOpen: boolean;
  sidebarSearch: string;
  gitInfo: GitInfo | null;
  gitLoading: boolean;
  gitError: string | null;
  swarmGroups: SwarmGroupState[];
  swarmEvents: SwarmTimelineEvent[];
  swarmModeActive: boolean;
  modal: ModalState | null;
  modalBack: ModalState[];
  workbench: WorkbenchState;
  composerPatch: { text: string; seq: number } | null;
  visualAttach: VisualComposerAttachment | null;
  pendingEdit: PendingEdit | null;
  recallJump: RecallJump | null;
  chatJump: ChatJump | null;
  chatHistory: SessionChatHistoryState | null;
  queueMode: "steer" | "followUp";
  composerBusySending: boolean;
  /** Monotonic counter bumped by explicit session navigation (openSession). */
  sessionNavSeq: number;
  /** Draft key removed by a successful session deletion; prevents stale flush resurrection. */
  deletedComposerDraftKey: string | null;
  terminalOpen: boolean;
  terminalHeight: number;

  boot: () => Promise<void>;
  resetForProfile: () => void;
  loadProfiles: () => Promise<AgentProfileInfo[]>;
  applyProfilesPayload: (payload: { activeId: string; profiles: AgentProfileInfo[] }) => void;
  setNookTheme: (id: string, theme: NookTheme | null) => Promise<boolean>;
  loadNookPresets: () => Promise<NookPreset[]>;
  saveNookPreset: (name: string, theme: NookTheme) => Promise<NookPreset | null>;
  deleteNookPreset: (id: string) => Promise<boolean>;
  switchProfile: (id: string) => Promise<boolean>;
  deleteProfile: (id: string) => Promise<boolean>;
  refreshSessions: () => Promise<void>;
  openSession: (session: Partial<SessionInfo> & { path?: string | null; cwd: string }) => Promise<void>;
  newChat: (cwd?: string) => Promise<void>;
  chooseWorkspace: () => Promise<void>;
  sendPrompt: (text: string, images?: { type: "image"; data: string; mimeType: string }[], files?: PromptAttachment[]) => Promise<boolean>;
  stopAgent: () => Promise<void>;
  setQueueMode: (mode: "steer" | "followUp") => void;
  setModel: (provider: string, modelId: string) => Promise<void>;
  reloadAfterProviderChange: () => Promise<boolean>;
  setThinkingLevel: (level: string) => Promise<void>;
  togglePlanMode: () => Promise<void>;
  setAgentMode: (mode: AgentMode) => Promise<void>;
  renameSession: (name: string, sessionPath?: string | null) => Promise<void>;
  deleteSession: (sessionPath: string) => Promise<void>;
  cloneSession: () => Promise<void>;
  forkSession: (entryId: string) => Promise<void>;
  exportSessionHtml: () => Promise<void>;
  compactSession: () => Promise<void>;
  flushDeferredAgentSettings: () => Promise<void>;
  flushQueuedPrompts: () => Promise<void>;
  refreshStats: () => Promise<void>;
  loadContextBreakdown: (options?: { refresh?: boolean }) => Promise<ContextBreakdownResult | null>;
  refreshContextBreakdown: () => Promise<ContextBreakdownResult | null>;
  loadCompactionSettings: (silent?: boolean) => Promise<CompactionSettingsResult | null>;
  setAutoCompaction: (enabled: boolean) => Promise<void>;
  updateCompactionSettings: (input: { limit?: number; keepRecentTokens?: number; reset?: boolean }) => Promise<boolean>;
  refreshMcp: (refresh?: boolean) => Promise<void>;
  setMcpEnabled: (name: string, enabled: boolean) => Promise<void>;
  reloadMcp: () => Promise<void>;
  refreshLsp: (refresh?: boolean) => Promise<void>;
  refreshSkills: (refresh?: boolean) => Promise<void>;
  setSkillEnabled: (path: string, enabled: boolean) => Promise<void>;
  setProjectTrust: (trusted: boolean) => Promise<void>;
  flushContextReload: () => Promise<void>;
  respondDialog: (dialog: ExtensionDialog, payload: Record<string, unknown>) => Promise<void>;
  pushToast: (message: string, type?: ToastItem["type"], options?: { durationMs?: number; action?: ToastItem["action"] }) => void;
  dismissToast: (id: string) => void;
  setModal: (modal: AppState["modal"]) => void;
  pushModal: (modal: ModalState) => void;
  backModal: () => void;
  openWorkbench: (tab?: WorkbenchTab, target?: WorkbenchTarget) => void;
  setWorkbenchTab: (tab: WorkbenchTab, target?: WorkbenchTarget) => void;
  closeWorkbench: () => void;
  refreshGit: (silent?: boolean) => Promise<void>;
  refreshGitQuick: (silent?: boolean) => Promise<void>;
  refreshSwarm: () => Promise<void>;
  applySwarmState: (groups: SwarmGroupState[], replace?: boolean) => void;
  handleSwarmRecord: (record: any) => void;
  loadSwarmEvents: (groupId: string) => Promise<void>;
  hydrateSwarmGroup: (groupId: string) => Promise<void>;
  setSwarmMode: (active: boolean) => Promise<void>;
  cancelSwarmGroup: (groupId: string) => Promise<void>;
  cancelSwarmAgent: (groupId: string, agentId: string) => Promise<void>;
  cancelAllSwarms: () => Promise<void>;
  steerSwarmAgent: (groupId: string, agentId: string, message: string) => Promise<boolean>;
  extendSwarmAgent: (groupId: string, agentId?: string) => Promise<boolean>;
  recallSwarmAgent: (groupId: string, agentId?: string) => Promise<boolean>;
  diffSwarmAgent: (groupId: string, agentId: string) => Promise<WorktreeDiffResult>;
  applySwarmAgent: (groupId: string, agentId: string, files?: string[]) => Promise<SwarmApplyResult>;
  applySwarmGroup: (groupId: string, agentIds?: string[]) => Promise<SwarmApplyGroupResult>;
  discardSwarmAgent: (groupId: string, agentId: string) => Promise<boolean>;
  reloadApp: () => Promise<void>;
  importPiSessions: () => Promise<MigrationResult | null>;
  setSidebarOpen: (open: boolean) => void;
  setBrowserOpen: (open: boolean) => void;
  toggleBrowser: () => void;
  setSidebarSearch: (value: string) => void;
  setTerminalOpen: (open: boolean) => void;
  toggleTerminal: () => void;
  setTerminalHeight: (height: number) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  updateUiPrefs: (patch: UiPrefsPatch) => Promise<UiPrefs | null>;
  loadHelpState: () => Promise<HelpState>;
  completeOnboarding: () => Promise<void>;
  reopenOnboarding: (payload?: { step?: string; replay?: boolean }) => void;
  markWhatsNewSeen: (version?: string) => Promise<void>;
  openWhatsNew: (payload?: { version?: string }) => void;
  openHelp: (payload?: { tab?: "topics" | "shortcuts"; topicId?: string; category?: string; query?: string }) => void;
  resetHelpState: () => Promise<void>;
  openIde: (filePath?: string | null) => void;
  closeIde: () => void;
  refreshThemes: () => Promise<ThemeListResult | null>;
  setActiveTheme: (themeId: string) => Promise<boolean>;
  saveTheme: (input: ThemeSaveInput) => Promise<ThemeSaveResult | null>;
  deleteTheme: (themeId: string) => Promise<ThemeDeleteResult | null>;
  refreshLocales: () => Promise<LocaleListResult | null>;
  saveLocalePack: (input: LocaleSaveInput) => Promise<LocaleSaveResult | null>;
  deleteLocalePack: (id: string) => Promise<LocaleDeleteResult | null>;
  importLocalePack: (payload: LocaleImportPayload) => Promise<LocaleImportResult | null>;
  exportLocalePack: (payload?: LocaleExportPayload) => Promise<LocaleExportResult | null>;
  refreshPlugins: () => Promise<PluginListResult | null>;
  getPlugin: (id: string) => Promise<PluginGetResult | null>;
  savePlugin: (input: PluginSaveInput) => Promise<PluginSaveResult | null>;
  deletePlugin: (id: string) => Promise<PluginDeleteResult | null>;
  setPluginEnabled: (id: string, enabled: boolean, confirmExtension?: boolean) => Promise<PluginSetEnabledResult | null>;
  importPlugins: (payload: PluginImportPayload | string) => Promise<PluginImportResult | null>;
  exportPlugins: (payload?: PluginExportPayload) => Promise<PluginExportResult | null>;
  loadPluginTemplates: () => Promise<PluginTemplateListResult | null>;
  refreshRemote: (silent?: boolean) => Promise<RemoteManagerStatus | null>;
  loadRemoteConfig: () => Promise<RemotePublicConfig | null>;
  updateRemoteConfig: (patch: RemoteConfigPatch) => Promise<boolean>;
  createRemotePairingCode: (platform: RemotePlatform, ttlMs?: number) => Promise<RemotePairingCreateResult | null>;
  revokeRemoteDevice: (deviceId: string) => Promise<boolean>;
  loadRemoteAudit: (query?: RemoteAuditQuery) => Promise<RemoteAuditQueryResult | null>;
  loadMoreRemoteAudit: (query?: RemoteAuditQuery) => Promise<RemoteAuditQueryResult | null>;
  refreshRemoteAdapters: (silent?: boolean) => Promise<RemoteAdapterStatus[] | null>;
  updateRemoteAdapterConfig: (platform: RemotePlatform, config: Record<string, unknown>) => Promise<boolean>;
  setRemoteAdapterSecret: (platform: RemotePlatform, key: string, value: string) => Promise<boolean>;
  clearRemoteAdapterSecret: (platform: RemotePlatform, key: string) => Promise<boolean>;
  startRemoteAdapter: (platform: RemotePlatform) => Promise<boolean>;
  stopRemoteAdapter: (platform: RemotePlatform) => Promise<boolean>;
  testRemoteAdapter: (platform: RemotePlatform) => Promise<boolean>;
  loadInbox: (filters?: InboxListFilter) => Promise<InboxListResult | null>;
  addInboxItem: (input: InboxAddInput) => Promise<InboxItem | null>;
  updateInboxItem: (id: string, patch: InboxUpdateInput) => Promise<InboxItem | null>;
  toggleInboxItem: (id: string, done?: boolean) => Promise<InboxItem | null>;
  archiveInboxItem: (id: string, archived?: boolean) => Promise<InboxItem | null>;
  deleteInboxItem: (id: string) => Promise<boolean>;
  clearArchivedInbox: () => Promise<number>;
  loadFocus: () => Promise<FocusMutationResult | null>;
  loadFocusHistory: () => Promise<FocusHistoryResult | null>;
  startFocusSession: (input?: FocusStartInput) => Promise<FocusMutationResult | null>;
  pauseFocusSession: () => Promise<FocusMutationResult | null>;
  resumeFocusSession: () => Promise<FocusMutationResult | null>;
  finishFocusSession: (input?: { completed?: boolean }) => Promise<FocusMutationResult | null>;
  stopFocusSession: () => Promise<FocusMutationResult | null>;
  startFocusBreak: (input?: FocusBreakInput) => Promise<FocusMutationResult | null>;
  skipFocusBreak: () => Promise<FocusMutationResult | null>;
  clearFocusHistory: () => Promise<boolean>;
  loadRoutines: () => Promise<RoutineListResult | null>;
  loadRoutinesHistory: (query?: RoutineHistoryQuery) => Promise<RoutineHistoryResult | null>;
  saveRoutine: (input: {
    id?: string;
    name: string;
    description?: string | null;
    trigger: RoutineTrigger;
    action: RoutineAction;
    workspace?: string | null;
  }) => Promise<Routine | null>;
  deleteRoutine: (id: string) => Promise<boolean>;
  setRoutineEnabled: (id: string, enabled: boolean, confirm?: boolean) => Promise<Routine | null>;
  runRoutineNow: (id: string) => Promise<RoutineRunResult | null>;
  loadRouterConfig: () => Promise<RouterConfig | null>;
  saveRouterConfig: (config: RouterConfig) => Promise<RouterConfig | null>;
  loadRouterUsage: (sessionId?: string | null) => Promise<RouterUsageSummaryResult | null>;
  loadSttStatus: () => Promise<SttStatus | null>;
  loadSttConfig: () => Promise<SttConfig | null>;
  saveSttConfig: (config: SttConfig) => Promise<SttConfig | null>;
  downloadSttModel: (pack: string) => Promise<SttDownloadResult>;
  installSttTinyasr: (pack?: string) => Promise<SttDownloadResult>;
  setSttInstallStep: (step: string | null) => void;
  transcribeStt: (input: SttTranscribeInput) => Promise<SttTranscribeResult>;
  refreshUpdates: () => Promise<UpdateState | null>;
  checkForUpdates: () => Promise<UpdateState | null>;
  downloadUpdate: () => Promise<UpdateState | null>;
  cancelUpdate: () => Promise<UpdateState | null>;
  installUpdate: () => Promise<UpdateState | null>;
  openUpdateRelease: () => Promise<boolean>;
  applyUpdatesState: (state: UpdateState | null) => void;
  previewRouter: (input: { prompt: string; hasImages?: boolean }) => Promise<RouterRouteResult | null>;
  recordRouterUsage: (input: RouterRecordUsageInput) => Promise<boolean>;
  resetRouterUsage: () => Promise<boolean>;
  loadVault: () => Promise<void>;
  saveVaultSecret: (input: VaultSetInput) => Promise<VaultSetResult>;
  deleteVaultSecret: (id: string) => Promise<VaultDeleteResult>;
  loadAccessVault: () => Promise<void>;
  saveAccessConnection: (input: AccessVaultSaveInput) => Promise<AccessVaultSaveResult>;
  deleteAccessConnection: (id: string) => Promise<AccessVaultDeleteResult>;
  exportBackup: (options: BackupExportOptions) => Promise<BackupExportResult>;
  previewBackup: (options: { filePath: string; passphrase: string }) => Promise<BackupPreviewResult>;
  importBackup: (options: BackupImportOptions) => Promise<BackupImportResult>;
  clearBackupPreview: () => void;
  setSettingsCategory: (category: SettingsCategory) => void;
  loadPermissions: (silent?: boolean) => Promise<PermissionsSnapshot | null>;
  savePermissions: (config: PermissionsConfig) => Promise<PermissionsSnapshot | null>;
  setPermissionMode: (mode: PermissionMode) => Promise<PermissionsSnapshot | null>;
  resetPermissions: () => Promise<PermissionsSnapshot | null>;
  testPermissionCommand: (command: string, config?: PermissionsConfig) => Promise<PermissionTestResult | null>;
  applyPermissionsSnapshot: (snapshot: PermissionsSnapshot) => void;
  handlePermissionRequest: (request: PermissionRequest) => void;
  handlePermissionResolved: (event: { id: string; decision?: string }) => void;
  respondPermission: (response: PermissionResponse) => Promise<boolean>;
  setComposerPatch: (text: string) => void;
  attachVisualToComposer: (payload: { name: string; mimeType: string; dataUrl: string; caption?: string }) => void;
  clearVisualAttach: (seq: number) => void;
  editMessage: (message: UIMessage, ordinalFromEnd: number) => Promise<boolean>;
  rollbackMessage: (message: UIMessage, ordinalFromEnd: number) => Promise<boolean>;
  retryMessage: (message: UIMessage) => Promise<boolean>;
  clearPendingEdit: () => void;
  jumpToRecallResult: (target: RecallJumpTarget) => Promise<void>;
  jumpToChatMessage: (key: string) => void;
  openRewindAtMessage: (message: UIMessage) => Promise<void>;
  restoreCheckpoint: (checkpointId: string, files?: string[]) => Promise<RestoreCheckpointResult | null>;
  deleteCheckpoint: (checkpointId: string) => Promise<boolean>;
  handleRpcRecord: (record: RpcRecord) => void;
  handleRpcExit: (info: any) => void;
  appendRpcLog: (line: string) => void;
  refreshBranchState: () => Promise<void>;
  refreshMessages: () => Promise<void>;
  loadChatHistory: (options?: { force?: boolean }) => Promise<void>;
}

function compactionErrorText(message: string): string {
  const clean = message.trim() || "Compaction failed";
  if (/^(?:Compaction failed|Auto-compaction failed|Context overflow recovery failed|Compaction aborted|Compaction cancelled)\b/i.test(clean)) return clean;
  return `Compaction failed: ${clean}`;
}

function compactionBlocked(get: () => AppState): boolean {
  if (!get().compacting) return false;
  get().pushToast("Compacting context — wait for it to finish", "warning");
  return true;
}

interface CompactionSettingsSnapshot {
  model: ModelInfo | null;
  thinkingLevel: string;
  availableThinking: string[];
  planState: PlanState;
  swarmModeActive: boolean;
}

type DeferredAgentSetting = "model" | "thinking" | "mode" | "swarm";

let compactionSettingsSnapshot: CompactionSettingsSnapshot | null = null;
let deferredAgentSettingFlags: Record<DeferredAgentSetting, boolean> = {
  model: false,
  thinking: false,
  mode: false,
  swarm: false,
};
let deferredAgentFlush: Promise<void> | null = null;
let deferredAgentNoticeShown = false;

function thinkingLevelsForModel(model: ModelInfo | null): string[] {
  if (!model) return ["off"];
  const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  if (!model.reasoning) return ["off"];
  const map = model.thinkingLevelMap && typeof model.thinkingLevelMap === "object" ? model.thinkingLevelMap : {};
  return levels.filter((level) => {
    const mapped = (map as Record<string, unknown>)[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}

function beginCompactionSettingsSnapshot(
  state: Pick<AppState, "model" | "thinkingLevel" | "availableThinking" | "planState" | "swarmModeActive">,
): void {
  if (compactionSettingsSnapshot) return;
  compactionSettingsSnapshot = {
    model: state.model ? { ...state.model } : null,
    thinkingLevel: state.thinkingLevel,
    availableThinking: [...state.availableThinking],
    planState: { ...state.planState },
    swarmModeActive: state.swarmModeActive,
  };
  deferredAgentSettingFlags = { model: false, thinking: false, mode: false, swarm: false };
  deferredAgentNoticeShown = false;
}

function resetCompactionSettingsDeferrals(): void {
  compactionSettingsSnapshot = null;
  deferredAgentSettingFlags = { model: false, thinking: false, mode: false, swarm: false };
  deferredAgentFlush = null;
  deferredAgentNoticeShown = false;
}

function noteDeferredAgentSetting(get: () => AppState, key: DeferredAgentSetting): void {
  deferredAgentSettingFlags[key] = true;
  if (!deferredAgentNoticeShown) {
    deferredAgentNoticeShown = true;
    get().pushToast("Agent settings will apply after compaction finishes", "info");
  }
}

async function applyModelSwitch(
  set: (partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)) => void,
  get: () => AppState,
  provider: string,
  modelId: string,
): Promise<boolean> {
  try {
    const model = await rpcCommand<ModelInfo>({ type: "set_model", provider, modelId });
    set({ model });
    const [state, levels] = await Promise.all([
      rpcCommand<any>({ type: "get_state" }).catch(() => null),
      rpcCommand<{ levels: string[] }>({ type: "get_available_thinking_levels" }).catch(() => null),
    ]);
    set({
      ...(state?.thinkingLevel ? { thinkingLevel: state.thinkingLevel } : {}),
      ...(levels?.levels ? { availableThinking: levels.levels } : {}),
      ...(typeof state?.autoCompactionEnabled === "boolean" ? { autoCompactionEnabled: state.autoCompactionEnabled } : {}),
    });
    void get().loadCompactionSettings(true);
    void get().refreshStats();
    get().pushToast(`Model: ${model?.provider ? `${model.provider}/` : ""}${model?.id || modelId}`, "info");
    return true;
  } catch (error) {
    get().pushToast(`Model switch failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    return false;
  }
}

function buildRouterPreviewRequest(
  state: AppState,
  prompt: string,
  options: { hasImages?: boolean; imagesCount?: number; filesCount?: number } = {},
): RouterPreviewRequest {
  const contextRaw = state.stats?.contextUsage?.tokens;
  const contextTokens =
    typeof contextRaw === "number" && Number.isFinite(contextRaw) && contextRaw >= 0
      ? Math.floor(contextRaw)
      : estimateMessageTokens(state.messages);
  const imagesCount = Math.max(0, Math.floor(Number(options.imagesCount) || 0));
  const filesCount = Math.max(0, Math.floor(Number(options.filesCount) || 0));
  const attachments = imagesCount + filesCount;
  const availableModels = Array.isArray(state.availableModels)
    ? state.availableModels.map((item) => ({
        provider: item.provider,
        id: item.id,
        ...(item.name ? { name: item.name } : {}),
        ...(typeof item.contextWindow === "number" ? { contextWindow: item.contextWindow } : {}),
        ...(item.reasoning ? { reasoning: true } : {}),
        ...(item.cost ? { cost: item.cost } : {}),
        ...(item.pricing ? { pricing: item.pricing } : {}),
      }))
    : [];
  return {
    prompt: String(prompt || ""),
    ...(options.hasImages || imagesCount > 0 ? { hasImages: true } : {}),
    ...(imagesCount > 0 ? { imageCount: imagesCount } : {}),
    ...(attachments > 0 ? { attachments } : {}),
    ...(contextTokens > 0 ? { contextTokens } : {}),
    ...(state.model?.provider ? { provider: state.model.provider } : {}),
    ...(state.model?.id ? { modelId: state.model.id } : {}),
    ...(state.thinkingLevel ? { thinking: state.thinkingLevel } : {}),
    ...(state.activeSessionId ? { sessionId: state.activeSessionId } : {}),
    ...(availableModels.length > 0 ? { availableModels } : {}),
  };
}

async function switchRouterModel(get: () => AppState, target: { provider: string; modelId: string }): Promise<boolean> {
  const current = get().model;
  if (current && current.provider === target.provider && current.id === target.modelId) return true;
  await get().setModel(target.provider, target.modelId);
  const next = get().model;
  return Boolean(next && next.provider === target.provider && next.id === target.modelId);
}

/**
 * Transparent send-flow integration. When both router and guard are disabled
 * this returns immediately without any IPC side effects. Guard block returns
 * false so the prompt is not sent; warn continues with a warning toast (still
 * respecting Pi permissions); downgrade switches model via the existing store
 * action before sending.
 */
async function applyRouterBeforeSend(
  get: () => AppState,
  payload: { text: string; images?: { type: "image"; data: string; mimeType: string }[]; files?: PromptAttachment[] },
): Promise<boolean> {
  const state = get();
  const config = state.routerConfig;
  if (!config || (!config.enabled && !config.guard?.enabled)) return true;
  const api = window.piDesktop?.router;
  if (!api?.preview) return true;
  let result: RouterRouteResult | null = null;
  try {
    const request = buildRouterPreviewRequest(state, payload.text, {
      hasImages: (payload.images?.length || 0) > 0,
      imagesCount: payload.images?.length || 0,
      filesCount: payload.files?.length || 0,
    });
    result = await api.preview(request);
  } catch {
    // Transparent: a router/preview failure never blocks a prompt.
    return true;
  }
  if (!result || typeof result !== "object") return true;

  if (result.decision === "block") {
    const guard = result.guard;
    const periodLabel = guard?.period ? translateText(`router.period.${guard.period}`) : "";
    const budget =
      guard && guard.limitUsd !== null && guard.limitUsd !== undefined
        ? `${periodLabel ? `${periodLabel}: ` : ""}${formatRouterUsd(guard.spentUsd, 4)} / ${formatRouterUsd(guard.limitUsd, 2)}`
        : "";
    const reason = budget ? `${result.reason} (${budget})` : result.reason;
    state.pushToast(translateText("router.blockedToast", { reason }), "warning", {
      durationMs: 12000,
      action: {
        label: translateText("router.openModels"),
        onClick: () => {
          useApp.getState().setModal({ kind: "settings", payload: { category: "models", section: "routing" } });
        },
      },
    });
    void get().loadRouterUsage();
    return false;
  }

  if (result.decision === "warn") {
    state.pushToast(translateText("router.warnToast", { reason: result.reason }), "warning", { durationMs: 7000 });
  }

  const target = result.target;
  if (result.decision === "downgrade") {
    if (!target?.provider || !target.modelId) {
      state.pushToast(translateText("router.downgradeFailedToast"), "error", { durationMs: 10000 });
      return false;
    }
    const switched = await switchRouterModel(get, target);
    if (!switched) {
      state.pushToast(translateText("router.downgradeFailedToast"), "error", { durationMs: 10000 });
      void get().loadRouterUsage();
      return false;
    }
    state.pushToast(translateText("router.downgradeToast", { model: `${target.provider}/${target.modelId}` }), "info");
    void get().loadRouterUsage();
    return true;
  }

  if (target?.provider && target.modelId) {
    const switched = await switchRouterModel(get, target);
    if (switched && result.reasonCode !== "router_disabled" && result.reasonCode !== "no_match") {
      state.pushToast(
        translateText("router.routedToast", { model: `${target.provider}/${target.modelId}`, reason: result.reason }),
        "info",
      );
    } else if (!switched && result.reasonCode !== "router_disabled" && result.reasonCode !== "no_match") {
      state.pushToast(translateText("router.switchFailedToast", { model: `${target.provider}/${target.modelId}` }), "warning");
    }
    if (target.thinking && get().thinkingLevel !== target.thinking) {
      try {
        await get().setThinkingLevel(target.thinking);
      } catch {
        // thinking-level switch failures are surfaced by setThinkingLevel
      }
    }
  }
  return true;
}

const recordedRouterUsageKeys = new Set<string>();

function recordRouterUsageFromMessage(raw: any): void {
  const api = window.piDesktop?.router;
  if (!api?.recordUsage) return;
  const usage = raw?.usage;
  if (!usage || typeof usage !== "object") return;
  const count = (value: any): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
  const inputTokens = count(usage.input);
  const outputTokens = count(usage.output);
  const cacheReadTokens = count(usage.cacheRead);
  const cacheWriteTokens = count(usage.cacheWrite);
  const costTotalRaw = usage.cost && typeof usage.cost === "object" ? Number(usage.cost.total) : undefined;
  const costTotal = typeof costTotalRaw === "number" && Number.isFinite(costTotalRaw) && costTotalRaw > 0 ? costTotalRaw : undefined;
  if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens <= 0 && costTotal === undefined) return;
  const state = useApp.getState();
  const provider = String(raw?.provider || state.model?.provider || "").trim();
  const modelId = String(raw?.model || state.model?.id || "").trim();
  if (!provider || !modelId) return;
  const key = [
    typeof raw?.timestamp === "number" ? raw.timestamp : "",
    provider,
    modelId,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    costTotal ?? "",
  ].join("|");
  if (recordedRouterUsageKeys.has(key)) return;
  recordedRouterUsageKeys.add(key);
  if (recordedRouterUsageKeys.size > 512) {
    const oldest = recordedRouterUsageKeys.values().next().value;
    if (typeof oldest === "string") recordedRouterUsageKeys.delete(oldest);
  }
  const payload: RouterRecordUsageInput = {
    provider,
    modelId,
    ...(state.activeSessionId ? { sessionId: state.activeSessionId } : {}),
    inputTokens,
    outputTokens,
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    ...(costTotal !== undefined ? { costUsd: costTotal } : {}),
  };
  void api
    .recordUsage(payload)
    .then((result) => {
      if (result?.summary && useApp.getState().routerConfig) useApp.setState({ routerUsageSummary: result.summary });
    })
    .catch(() => undefined);
}

let compactionRunSeq = 0;
let compactionEventSeq = 0;
let compactionEndSeq = 0;
let recallJumpSeq = 0;
let chatJumpSeq = 0;
let chatHistorySeq = 0;
let pendingContextReload = false;

interface SessionRuntimeSnapshot {
  sessionId: string | null;
  queuedPrompts: QueuedPrompt[];
  queues: QueueState;
  runStartedAt: number | null;
}

/** Renderer-side runtime state per session key (`session:<path>` / `new:<cwd>`). */
const sessionRuntimeSnapshots = new Map<string, SessionRuntimeSnapshot>();
const MAX_SESSION_RUNTIME_SNAPSHOTS = 64;
/** Guards against stale records forwarded by the previous active RPC during a switch. */
let acceptRpcRecords = true;

function cloneQueuedPrompts(items: QueuedPrompt[] | null | undefined): QueuedPrompt[] {
  return Array.isArray(items) ? items.map((item) => ({ ...item })) : [];
}

function writeSessionRuntimeSnapshot(key: string, snapshot: SessionRuntimeSnapshot): void {
  if (!key) return;
  if (sessionRuntimeSnapshots.has(key)) sessionRuntimeSnapshots.delete(key);
  sessionRuntimeSnapshots.set(key, {
    sessionId: snapshot.sessionId ?? null,
    queuedPrompts: cloneQueuedPrompts(snapshot.queuedPrompts),
    queues: {
      steering: [...(snapshot.queues?.steering || [])],
      followUp: [...(snapshot.queues?.followUp || [])],
    },
    runStartedAt: typeof snapshot.runStartedAt === "number" ? snapshot.runStartedAt : null,
  });
  while (sessionRuntimeSnapshots.size > MAX_SESSION_RUNTIME_SNAPSHOTS) {
    const oldest = sessionRuntimeSnapshots.keys().next().value;
    if (typeof oldest !== "string") break;
    sessionRuntimeSnapshots.delete(oldest);
  }
}

function readSessionRuntimeSnapshot(key: string | null | undefined): SessionRuntimeSnapshot | undefined {
  if (!key) return undefined;
  return sessionRuntimeSnapshots.get(key);
}

function findSessionRuntimeSnapshotById(
  sessionId: string | null | undefined,
): { key: string; snapshot: SessionRuntimeSnapshot } | null {
  const id = String(sessionId ?? "").trim();
  if (!id) return null;
  for (const [key, snapshot] of sessionRuntimeSnapshots) {
    if (snapshot.sessionId === id) return { key, snapshot };
  }
  return null;
}

function syncActiveSessionRuntime(
  state: Pick<
    AppState,
    "activeSessionPath" | "activeSessionId" | "cwd" | "queuedPrompts" | "queues" | "runStartedAt"
  > & { busy?: boolean },
): void {
  const key = sessionRuntimeKey(state.activeSessionPath, state.cwd);
  if (!key) return;
  const hasIdentity = Boolean(state.activeSessionPath || state.activeSessionId);
  const hasData =
    Boolean(state.busy) ||
    state.runStartedAt != null ||
    state.queuedPrompts.length > 0 ||
    state.queues.steering.length > 0 ||
    state.queues.followUp.length > 0;
  if (!hasIdentity && !hasData && !sessionRuntimeSnapshots.has(key)) return;
  writeSessionRuntimeSnapshot(key, {
    sessionId: state.activeSessionId ?? null,
    queuedPrompts: state.queuedPrompts,
    queues: state.queues,
    runStartedAt: state.runStartedAt,
  });
}

function appendSessionRuntimeQueuedPrompts(key: string, items: QueuedPrompt[]): void {
  if (!key || items.length === 0) return;
  const existing = sessionRuntimeSnapshots.get(key);
  writeSessionRuntimeSnapshot(key, {
    sessionId: existing?.sessionId ?? null,
    queuedPrompts: [...items, ...(existing?.queuedPrompts ?? [])],
    queues: existing?.queues ?? EMPTY_QUEUE_STATE,
    runStartedAt: existing?.runStartedAt ?? null,
  });
}

export const useApp = create<AppState>((set, get) => ({
  booted: false,
  appReady: false,
  profiles: [],
  activeProfileId: "default",
  profileSwitching: false,
  nookPresets: [],
  appInfo: null,
  prefs: null,
  themes: [],
  customLocales: [],
  activeThemeId: "nocturne",
  plugins: [],
  enabledPlugins: [],
  pluginTemplates: [],
  pluginError: null,
  remoteStatus: null,
  remoteConfig: null,
  remoteVault: null,
  remoteAudit: null,
  remoteAdapters: [],
  remoteError: null,
  inbox: [],
  inboxCounts: { total: 0, active: 0, open: 0, archived: 0, done: 0, byKind: { note: 0, task: 0, link: 0, idea: 0, snippet: 0 } },
  inboxLoading: false,
  inboxError: null,
  focusActive: null,
  focusStats: { ...EMPTY_FOCUS_STATS },
  focusHistory: [],
  focusLoading: false,
  focusError: null,
  focusOffer: null,
  routines: [],
  routinesHistory: [],
  routinesStatus: { loaded: false, loading: false, schedulerRunning: false, maxRoutines: 50, error: null },
  routerConfig: null,
  routerUsageSummary: null,
  routerLoading: false,
  routerSaving: false,
  routerError: null,
  sttStatus: null,
  sttConfig: null,
  sttLoading: false,
  sttSaving: false,
  sttDownloading: null,
  sttInstallStep: null,
  sttError: null,
  updateState: null,
  updateActionError: null,
  vaultStatus: null,
  vaultSecrets: [],
  vaultLoading: false,
  vaultSaving: false,
  vaultError: null,
  accessVaultStatus: null,
  accessConnections: [],
  accessVaultLoading: false,
  accessVaultSaving: false,
  accessVaultError: null,
  backupPreview: null,
  backupPreviewInput: null,
  backupBusy: false,
  backupError: null,
  settings: loadLocalSettings(),
  uiPrefs: normalizeUiPrefs({ ...DEFAULT_UI_PREFS, ...loadLocalReadingPrefs() }),
  helpState: {},
  helpLoaded: false,
  helpAutoOpen: null,
  ideOpen: false,
  ideFile: null,
  settingsCategory: loadSettingsCategory(),
  permissionsSnapshot: null,
  permissionsLoading: false,
  permissionsError: null,
  permissionRequests: [],
  rpcStatus: "idle",
  rpcError: null,
  rpcLog: [],
  sessions: [],
  sessionsLoaded: false,
  workingSessions: [],
  activeSessionPath: null,
  activeSessionId: null,
  activeTitle: "New chat",
  cwd: "/home/siririn",
  sessionName: null,
  messages: [],
  toolExec: {},
  busy: false,
  runStartedAt: null,
  compacting: false,
  queuedPrompts: [],
  queues: { steering: [], followUp: [] },
  planState: EMPTY_PLAN,
  todoItems: [],
  model: null,
  thinkingLevel: "off",
  availableModels: [],
  availableThinking: ["off"],
  commands: [],
  stats: null,
  contextBreakdown: null,
  contextBreakdownLoading: false,
  contextBreakdownError: null,
  autoCompactionEnabled: true,
  compactionSettings: null,
  compactionLoading: false,
  compactionSaving: false,
  mcpState: null,
  mcpLoading: false,
  lspState: null,
  lspLoading: false,
  skillsState: null,
  skillsLoading: false,
  statuses: {},
  toasts: [],
  dialogs: [],
  sidebarOpen: true,
  browserOpen: false,
  sidebarSearch: "",
  gitInfo: null,
  gitLoading: false,
  gitError: null,
  swarmGroups: [],
  swarmEvents: [],
  swarmModeActive: false,
  modal: null,
  modalBack: [],
  workbench: { open: false, tab: "overview", target: {} },
  composerPatch: null,
  visualAttach: null,
  pendingEdit: null,
  recallJump: null,
  chatJump: null,
  chatHistory: null,
  queueMode: "steer",
  composerBusySending: false,
  sessionNavSeq: 0,
  deletedComposerDraftKey: null,
  terminalOpen: false,
  terminalHeight: loadTerminalHeight(),

  boot: async () => {
    if (get().booted) return;
    set({ booted: true, rpcStatus: "starting" });
    try {
      const prefsUiPromise =
        window.piDesktop?.prefs?.ui?.get
          ? Promise.resolve()
              .then(() => window.piDesktop.prefs.ui.get())
              .catch(() => null)
          : Promise.resolve(null);
      const themesPromise =
        window.piDesktop?.themes?.list
          ? Promise.resolve()
              .then(() => window.piDesktop.themes.list())
              .catch(() => null)
          : Promise.resolve(null);
      const localesPromise =
        window.piDesktop?.i18n?.list
          ? Promise.resolve()
              .then(() => window.piDesktop.i18n!.list())
              .catch(() => null)
          : Promise.resolve(null);
      const pluginsPromise = window.piDesktop?.plugins?.list
        ? Promise.resolve()
            .then(() => window.piDesktop.plugins!.list())
            .catch(() => null)
        : Promise.resolve(null);
      const pluginTemplatesPromise = window.piDesktop?.plugins?.templates
        ? Promise.resolve()
            .then(() => window.piDesktop.plugins!.templates())
            .catch(() => null)
        : Promise.resolve(null);
      const remotePromise = window.piDesktop?.remote?.status
        ? Promise.resolve()
            .then(async () => {
              const status = await window.piDesktop.remote!.status();
              const config = await Promise.resolve(window.piDesktop.remote!.getConfig?.()).catch(() => null);
              return { status, config };
            })
            .catch(() => null)
        : Promise.resolve(null);
      const inboxPromise = window.piDesktop?.inbox?.list
        ? Promise.resolve()
            .then(() => window.piDesktop.inbox.list({ archived: "all" }))
            .catch(() => null)
        : Promise.resolve(null);
      const focusPromise = window.piDesktop?.focus?.get
        ? Promise.resolve()
            .then(() => window.piDesktop.focus!.get())
            .catch(() => null)
        : Promise.resolve(null);
      const routinesPromise = window.piDesktop?.routines?.list
        ? Promise.resolve()
            .then(async () => {
              const list = await window.piDesktop.routines!.list();
              const history = await Promise.resolve(window.piDesktop.routines!.history?.({ limit: 100 })).catch(() => null);
              return { list, history };
            })
            .catch(() => null)
        : Promise.resolve(null);
      const routerPromise = window.piDesktop?.router?.getConfig
        ? Promise.resolve()
            .then(async () => {
              const config = await window.piDesktop.router!.getConfig();
              const usage = await Promise.resolve(window.piDesktop.router!.usage?.()).catch(() => null);
              return { config, usage };
            })
            .catch(() => null)
        : Promise.resolve(null);
      const sttPromise = window.piDesktop?.stt?.status
        ? Promise.resolve()
            .then(async () => {
              const status = await window.piDesktop.stt!.status();
              const config = await Promise.resolve(window.piDesktop.stt!.getConfig?.()).catch(() => null);
              return { status, config };
            })
            .catch(() => null)
        : Promise.resolve(null);
      const vaultPromise = window.piDesktop?.vault?.status
        ? Promise.resolve()
            .then(async () => {
              const status = await window.piDesktop.vault!.status().catch(() => null);
              const list = await Promise.resolve(window.piDesktop.vault!.list?.()).catch(() => null);
              return { status, list };
            })
            .catch(() => null)
        : Promise.resolve(null);
      const accessVaultPromise = window.piDesktop?.accessVault?.status
        ? Promise.resolve()
            .then(async () => {
              const status = await window.piDesktop.accessVault!.status().catch(() => null);
              const list = await Promise.resolve(window.piDesktop.accessVault!.list?.()).catch(() => null);
              return { status, list };
            })
            .catch(() => null)
        : Promise.resolve(null);
      const helpPromise = window.piDesktop?.help?.get
        ? Promise.resolve()
            .then(() => window.piDesktop.help!.get())
            .catch(() => null)
        : Promise.resolve(null);
      const [appInfo, sessions, prefs, workingSessions, swarmGroups, profileList, prefsUi, themeList, localeList, pluginList, pluginTemplates, remoteHydration, inboxHydration, focusHydration, routinesHydration, routerHydration, sttHydration, vaultHydration, accessVaultHydration, helpHydration] = await Promise.all([
        window.piDesktop.appInfo(),
        window.piDesktop.sessions.list(),
        window.piDesktop.prefs.get(),
        window.piDesktop.sessions.busy().catch(() => [] as string[]),
        window.piDesktop.swarm.list().catch(() => [] as SwarmGroupState[]),
        fetchProfilesListSafe(),
        prefsUiPromise,
        themesPromise,
        localesPromise,
        pluginsPromise,
        pluginTemplatesPromise,
        remotePromise,
        inboxPromise,
        focusPromise,
        routinesPromise,
        routerPromise,
        sttPromise,
        vaultPromise,
        accessVaultPromise,
        helpPromise,
      ]);
      const home = appInfo.homeDir || appInfo.agentDir.replace(/\/\.pi\/agent\/?$/, "") || "/home/siririn";
      const profilePatch: Partial<AppState> = {};
      if (profileList) {
        const activeId = typeof profileList.activeId === "string" && profileList.activeId ? profileList.activeId : "default";
        profilePatch.profiles = normalizeProfiles(profileList.profiles, activeId);
        profilePatch.activeProfileId = activeId;
      }
      const uiPrefs = prefsUi ? normalizeUiPrefs(prefsUi) : null;
      const settings = uiPrefs
        ? {
            ...get().settings,
            notifications: uiPrefs.notifications,
            reducedMotion: uiPrefs.reducedMotion,
            fontScale: uiPrefs.fontScale,
          }
        : get().settings;
      if (uiPrefs) saveLocalSettings(settings);
      const customLocales = Array.isArray(localeList?.custom) ? localeList!.custom : get().customLocales;
      if (Array.isArray(localeList?.custom)) setCustomLocalePacks(customLocales);
      const language = uiPrefs?.uiLanguage || getI18nLanguage();
      setI18nLanguage(language);
      applyLocaleToDocument();
      set({
        appInfo,
        sessions,
        prefs,
        sessionsLoaded: true,
        workingSessions,
        swarmGroups,
        ...profilePatch,
        ...(uiPrefs ? { uiPrefs, settings } : {}),
        customLocales,
        ...(themeList
          ? {
              themes: Array.isArray(themeList.themes) ? themeList.themes : [],
              activeThemeId: typeof themeList.activeThemeId === "string" ? themeList.activeThemeId : "nocturne",
            }
          : {}),
        ...(pluginList
          ? {
              plugins: Array.isArray(pluginList.plugins) ? pluginList.plugins : [],
              enabledPlugins: Array.isArray(pluginList.enabled) ? pluginList.enabled : [],
            }
          : {}),
        ...(pluginTemplates && Array.isArray(pluginTemplates.templates)
          ? { pluginTemplates: pluginTemplates.templates }
          : {}),
        ...(remoteHydration
          ? {
              remoteStatus: remoteHydration.status || null,
              remoteConfig: remoteHydration.config || null,
              remoteVault: remoteHydration.status?.vault || null,
              remoteAdapters: Array.isArray(remoteHydration.status?.adapters) ? remoteHydration.status.adapters : [],
            }
          : {}),
        ...(inboxHydration
          ? {
              inbox: Array.isArray(inboxHydration.items) ? inboxHydration.items : [],
              inboxCounts: inboxHydration.counts || get().inboxCounts,
            }
          : {}),
        ...(focusHydration ? focusSnapshotPatch(focusHydration as FocusMutationResult) : {}),
        ...(focusHydration?.finalized && focusHydration.finalized.phase === "focus" && focusHydration.finalized.completed
          ? {
              focusOffer: {
                label: focusHydration.finalized.label,
                breakMinutes: Number(focusHydration.breakMinutes) || 5,
                completed: true,
              },
            }
          : {}),
        ...(routinesHydration
          ? {
              routines: Array.isArray(routinesHydration.list?.routines) ? routinesHydration.list.routines : [],
              routinesHistory: Array.isArray(routinesHydration.history?.entries) ? routinesHydration.history.entries : [],
              routinesStatus: {
                loaded: true,
                loading: false,
                schedulerRunning: Boolean(routinesHydration.list?.schedulerRunning),
                maxRoutines: Number(routinesHydration.list?.maxRoutines) || 50,
                error: null,
              },
            }
          : {}),
        ...(routerHydration
          ? {
              routerConfig: routerHydration.config || null,
              routerUsageSummary: routerHydration.usage || null,
              routerLoading: false,
              routerError: null,
            }
          : {}),
        ...(sttHydration
          ? {
              sttStatus: sttHydration.status || null,
              sttConfig: sttHydration.config || sttHydration.status?.config || null,
              sttLoading: false,
              sttInstallStep: null,
              sttError: null,
            }
          : {}),
        ...(vaultHydration
          ? {
              vaultStatus: vaultHydration.list?.status || vaultHydration.status || null,
              vaultSecrets: Array.isArray(vaultHydration.list?.secrets) ? vaultHydration.list.secrets : [],
              vaultLoading: false,
              vaultError: vaultHydration.list && vaultHydration.list.ok === false ? vaultHydration.list.error || "Secrets vault is unavailable" : null,
            }
          : {}),
        ...(accessVaultHydration
          ? {
              accessVaultStatus: accessVaultHydration.list?.status || accessVaultHydration.status || null,
              accessConnections: Array.isArray(accessVaultHydration.list?.connections) ? accessVaultHydration.list.connections : [],
              accessVaultLoading: false,
              accessVaultError:
                accessVaultHydration.list && accessVaultHydration.list.ok === false ? accessVaultHydration.list.error || "Access vault is unavailable" : null,
            }
          : {}),
        helpState: helpHydration?.state || get().helpState,
        helpLoaded: Boolean(helpHydration),
        helpAutoOpen: helpHydration?.autoOpen || null,
      });
      const target = sessions.find((s) => s.path === prefs?.lastSessionPath) || null;
      if (get().focusActive && !get().focusActive!.paused) startFocusTicker();
      if (focusHydration?.finalized && focusHydration.finalized.phase === "focus" && focusHydration.finalized.completed) {
        const label = focusHydration.finalized.label;
        get().pushToast("Focus session complete", "info");
        if (get().uiPrefs.notifications && get().settings.notifications) {
          void window.piDesktop.notify?.("Pi Nook · Focus", label ? `${label} — focus session complete` : "Focus session complete").catch(() => undefined);
        }
      }
      if (target) {
        await get().openSession(target);
      } else {
        await get().newChat(prefs?.lastWorkspace || home);
      }
      if (helpHydration && !helpAutoOpenConsumed) {
        helpAutoOpenConsumed = true;
        const decision = helpHydration.autoOpen;
        if (!get().modal && decision?.kind === "onboarding") {
          set({ modal: { kind: "onboarding", payload: { replay: false } }, modalBack: [] });
        } else if (!get().modal && decision?.kind === "whats-new") {
          set({ modal: { kind: "whats-new", payload: {} }, modalBack: [] });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ rpcStatus: "error", rpcError: message });
      get().pushToast(`Startup failed: ${message}`, "error");
    } finally {
      set({ appReady: true });
    }
  },

  resetForProfile: () => {
    stopFocusTicker();
    backupPreviewRequestSeq += 1;
    backupPreviewInFlight = false;
    clearPendingStream();
    resetCompactionSettingsDeferrals();
    pendingContextReload = false;
    sessionRuntimeSnapshots.clear();
    acceptRpcRecords = true;
    rpcEpoch += 1;
    profileEpoch += 1;
    sessionsRefreshInFlight = null;
    sessionsRefreshAgain = false;
    set({
      booted: false,
      appReady: false,
      appInfo: null,
      prefs: null,
      themes: [],
      activeThemeId: "nocturne",
      uiPrefs: normalizeUiPrefs({ ...DEFAULT_UI_PREFS, uiLanguage: get().uiPrefs.uiLanguage }),
      helpLoaded: false,
      helpAutoOpen: null,
      permissionsSnapshot: null,
      permissionsLoading: false,
      permissionsError: null,
      permissionRequests: [],
      focusActive: null,
      focusStats: { ...EMPTY_FOCUS_STATS },
      focusHistory: [],
      focusLoading: false,
      focusError: null,
      focusOffer: null,
      routerConfig: null,
      routerUsageSummary: null,
      routerLoading: false,
      routerSaving: false,
      routerError: null,
      backupPreview: null,
      backupPreviewInput: null,
      backupBusy: false,
      backupError: null,
      rpcStatus: "idle",
      rpcError: null,
      rpcLog: [],
      sessions: [],
      sessionsLoaded: false,
      workingSessions: [],
      activeSessionPath: null,
      activeSessionId: null,
      activeTitle: "New chat",
      cwd: "",
      sessionName: null,
      messages: [],
      toolExec: {},
      busy: false,
      runStartedAt: null,
      compacting: false,
      queuedPrompts: [],
      queues: { steering: [], followUp: [] },
      planState: EMPTY_PLAN,
      todoItems: [],
      model: null,
      thinkingLevel: "off",
      availableModels: [],
      availableThinking: ["off"],
      commands: [],
      stats: null,
      contextBreakdown: null,
      contextBreakdownLoading: false,
      contextBreakdownError: null,
      autoCompactionEnabled: true,
      compactionSettings: null,
      compactionLoading: false,
      compactionSaving: false,
      mcpState: null,
      mcpLoading: false,
      lspState: null,
      lspLoading: false,
      skillsState: null,
      skillsLoading: false,
      statuses: {},
      dialogs: [],
      gitInfo: null,
      gitLoading: false,
      gitError: null,
      swarmGroups: [],
      swarmEvents: [],
      swarmModeActive: false,
      modal: null,
      modalBack: [],
      composerPatch: null,
      visualAttach: null,
      pendingEdit: null,
      recallJump: null,
      chatJump: null,
      chatHistory: null,
      composerBusySending: false,
      sessionNavSeq: get().sessionNavSeq + 1,
      deletedComposerDraftKey: null,
    });
  },

  loadProfiles: async () => {
    const api = window.piDesktop?.profiles;
    if (!api?.list) return get().profiles;
    const result = await api.list();
    const activeId = typeof result?.activeId === "string" && result.activeId ? result.activeId : "default";
    const profiles = normalizeProfiles(result?.profiles, activeId);
    set({ profiles, activeProfileId: activeId });
    return profiles;
  },

  applyProfilesPayload: (payload) => {
    if (!payload || typeof payload !== "object") return;
    const activeId = typeof payload.activeId === "string" && payload.activeId ? payload.activeId : "default";
    const profiles = normalizeProfiles(payload.profiles, activeId);
    set({ profiles, activeProfileId: activeId });
  },

  setNookTheme: async (id, theme) => {
    const targetId = String(id || "").trim();
    if (!targetId) return false;
    const api = window.piDesktop?.profiles;
    if (!api?.setNookTheme) {
      get().pushToast("Nook customization is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.setNookTheme({ id: targetId, theme });
      const activeId = typeof result?.activeId === "string" && result.activeId ? result.activeId : get().activeProfileId;
      if (Array.isArray(result?.profiles)) get().applyProfilesPayload({ activeId, profiles: result.profiles });
      else await get().loadProfiles();
      const name = result?.profile?.name || get().profiles.find((profile) => profile.id === targetId)?.name || targetId;
      get().pushToast(theme ? `Nook colors saved for ${name}` : `Nook colors reset for ${name}`, "info");
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Nook colors failed: ${message}`, "error");
      return false;
    }
  },

  loadNookPresets: async () => {
    const api = window.piDesktop?.nook?.presets;
    if (!api?.list) return get().nookPresets;
    try {
      const list = await api.list();
      const presets = Array.isArray(list) ? list : [];
      set({ nookPresets: presets });
      return presets;
    } catch {
      return get().nookPresets;
    }
  },

  saveNookPreset: async (name, theme) => {
    const api = window.piDesktop?.nook?.presets;
    if (!api?.save) {
      get().pushToast("Custom presets are unavailable in this build", "error");
      return null;
    }
    try {
      const result = await api.save({ name, theme });
      const presets = Array.isArray(result?.presets) ? result.presets : [];
      set({ nookPresets: presets });
      const preset = result?.preset || null;
      get().pushToast(`Preset saved: ${preset?.name || String(name || "").trim()}`, "info");
      return preset;
    } catch (error) {
      get().pushToast(`Preset save failed: ${ipcErrorText(error)}`, "error");
      return null;
    }
  },

  deleteNookPreset: async (id) => {
    const api = window.piDesktop?.nook?.presets;
    const targetId = String(id || "").trim();
    if (!api?.remove) {
      get().pushToast("Custom presets are unavailable in this build", "error");
      return false;
    }
    if (!targetId) return false;
    try {
      const result = await api.remove(targetId);
      const presets = Array.isArray(result?.presets) ? result.presets : [];
      set({ nookPresets: presets });
      get().pushToast("Preset deleted", "info");
      return true;
    } catch (error) {
      get().pushToast(`Preset delete failed: ${ipcErrorText(error)}`, "error");
      return false;
    }
  },

  switchProfile: async (id) => {
    const targetId = String(id || "").trim();
    const state = get();
    if (state.profileSwitching) return false;
    if (!targetId) return false;
    if (targetId === state.activeProfileId) return true;
    if (state.busy || state.compacting) {
      const question = state.compacting
        ? "Compaction is in progress and will be cancelled. Switch profile?"
        : "Active runs will stop. Switch profile?";
      if (typeof window.confirm === "function" && !window.confirm(question)) return false;
    }
    const api = window.piDesktop?.profiles;
    if (!api?.setActive) {
      get().pushToast("Profile switching is unavailable in this build", "error");
      return false;
    }
    const targetName = state.profiles.find((profile) => profile.id === targetId)?.name || targetId;
    set({ profileSwitching: true });
    get().pushToast("Switching profile…", "info");
    try {
      const result = await api.setActive(targetId);
      if (result && result.ok === false) throw new Error("Profile switch was rejected");
      const nextActiveId = typeof result?.activeId === "string" && result.activeId ? result.activeId : targetId;
      const nextProfiles = Array.isArray(result?.profiles) ? result.profiles : get().profiles;
      get().applyProfilesPayload({ activeId: nextActiveId, profiles: nextProfiles });
      const switchedName = get().profiles.find((profile) => profile.id === nextActiveId)?.name || targetName;
      get().resetForProfile();
      await get().boot();
      get().pushToast(`Switched to ${switchedName}`, "info");
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Profile switch failed: ${message}`, "error");
      // Main restored the previous active profile (and kept its RPC alive on
      // rollback); rehydrate the renderer so the current chat remains usable.
      get().resetForProfile();
      await get().boot().catch(() => undefined);
      return false;
    } finally {
      set({ profileSwitching: false });
    }
  },

  deleteProfile: async (id) => {
    const targetId = String(id || "").trim();
    const state = get();
    if (state.profileSwitching) return false;
    if (!targetId || targetId === "default") return false;
    const api = window.piDesktop?.profiles;
    if (!api?.remove) {
      get().pushToast("Profile deletion is unavailable in this build", "error");
      return false;
    }
    const previousActiveId = state.activeProfileId;
    const targetName = state.profiles.find((profile) => profile.id === targetId)?.name || targetId;
    set({ profileSwitching: true });
    try {
      const result = await api.remove(targetId);
      if (result && result.ok === false) throw new Error("Profile delete was rejected");
      const nextActiveId = typeof result?.activeId === "string" && result.activeId ? result.activeId : get().activeProfileId;
      const nextProfiles = Array.isArray(result?.profiles) ? result.profiles : get().profiles;
      if (nextActiveId !== previousActiveId) {
        get().applyProfilesPayload({ activeId: nextActiveId, profiles: nextProfiles });
        get().resetForProfile();
        await get().boot();
        const activeName = get().profiles.find((profile) => profile.id === nextActiveId)?.name || (nextActiveId === "default" ? "Default" : nextActiveId);
        get().pushToast(`Profile deleted: ${targetName} — switched to ${activeName}`, "info");
      } else {
        await get().loadProfiles().catch(() => undefined);
        get().pushToast(`Profile deleted: ${targetName}`, "info");
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Delete failed: ${message}`, "error");
      await get().loadProfiles().catch(() => undefined);
      return false;
    } finally {
      set({ profileSwitching: false });
    }
  },

  refreshSessions: async () => {
    if (sessionsRefreshInFlight) {
      sessionsRefreshAgain = true;
      return sessionsRefreshInFlight;
    }
    const run = (async () => {
      const epoch = profileEpoch;
      try {
        const sessions = await window.piDesktop.sessions.list();
        if (epoch !== profileEpoch) return;
        const state = get();
        const activePath = state.activeSessionPath;
        const active = activePath ? sessions.find((s) => s.path === activePath) : null;
        const prev = state.sessions;
        const sameList =
          prev.length === sessions.length &&
          prev.every((s, i) => {
            const n = sessions[i];
            return (
              s.path === n.path &&
              s.updatedAt === n.updatedAt &&
              s.title === n.title &&
              s.name === n.name &&
              s.messageCount === n.messageCount &&
              s.preview === n.preview &&
              s.size === n.size
            );
          });
        const patch: Partial<AppState> = {};
        if (!sameList || !state.sessionsLoaded) {
          patch.sessions = sessions;
          patch.sessionsLoaded = true;
        }
        if (active) {
          if (state.activeSessionId !== active.id) patch.activeSessionId = active.id;
          if (active.name && active.name !== state.sessionName) patch.sessionName = active.name;
          const title = active.name || state.activeTitle || active.title;
          if (title !== state.activeTitle) patch.activeTitle = title;
        }
        if (Object.keys(patch).length > 0) set(patch);
      } catch (error) {
        if (epoch !== profileEpoch) return;
        get().pushToast(`Sessions refresh failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
      }
    })();
    sessionsRefreshInFlight = run;
    try {
      await run;
    } finally {
      if (sessionsRefreshInFlight === run) sessionsRefreshInFlight = null;
    }
    if (sessionsRefreshAgain) {
      sessionsRefreshAgain = false;
      await get().refreshSessions();
    }
  },

  openSession: async (session) => {
    if (compactionBlocked(get)) return;
    if (deferredAgentFlush) await deferredAgentFlush;
    resetCompactionSettingsDeferrals();
    clearPendingStream();
    const epoch = ++rpcEpoch;
    const prefs = get().prefs;
    const cwd = session.cwd || prefs?.lastWorkspace || get().cwd;
    const previous = get();
    const previousRuntimeKey = sessionRuntimeKey(previous.activeSessionPath, previous.cwd);
    if (
      previousRuntimeKey &&
      (previous.activeSessionPath ||
        previous.activeSessionId ||
        previous.busy ||
        previous.runStartedAt != null ||
        previous.queuedPrompts.length > 0 ||
        previous.queues.steering.length > 0 ||
        previous.queues.followUp.length > 0)
    ) {
      writeSessionRuntimeSnapshot(previousRuntimeKey, {
        sessionId: previous.activeSessionId,
        queuedPrompts: previous.queuedPrompts,
        queues: previous.queues,
        runStartedAt: previous.runStartedAt,
      });
    }
    const targetPath = session.path ?? null;
    const targetRuntimeKey = sessionRuntimeKey(targetPath, cwd);
    const restoredRuntime = readSessionRuntimeSnapshot(targetRuntimeKey);
    acceptRpcRecords = false;
    set({
      activeSessionPath: targetPath,
      activeSessionId: session.id ?? null,
      sessionNavSeq: (get().sessionNavSeq || 0) + 1,
      activeTitle: session.title || session.name || "New chat",
      sessionName: session.name ?? null,
      cwd,
      rpcStatus: "starting",
      rpcError: null,
      messages: [],
      toolExec: {},
      busy: false,
      runStartedAt: restoredRuntime?.runStartedAt ?? null,
      compacting: false,
      queuedPrompts: cloneQueuedPrompts(restoredRuntime?.queuedPrompts),
      queues: reconcileSessionQueues(restoredRuntime?.queues, undefined),
      planState: EMPTY_PLAN,
      todoItems: [],
      stats: null,
      contextBreakdown: null,
      contextBreakdownLoading: false,
      contextBreakdownError: null,
      statuses: {},
      gitInfo: null,
      gitLoading: false,
      gitError: null,
      swarmModeActive: false,
      mcpState: null,
      lspState: null,
      skillsState: null,
      dialogs: [],
      modal: null,
      modalBack: [],
      composerPatch: null,
      visualAttach: null,
      pendingEdit: null,
    });

    try {
      await window.piDesktop.rpc.start({ cwd, sessionPath: targetPath });
      if (epoch !== rpcEpoch) return;
      acceptRpcRecords = true;
      await hydrateFromRpc(set, get, epoch, targetPath);
      if (epoch !== rpcEpoch) return;
      set({ rpcStatus: "ready" });
      if (get().queuedPrompts.length > 0 && !get().compacting) void get().flushQueuedPrompts();
      void get().refreshGitQuick(true);
      void get().refreshSwarm();
      void get().refreshMcp(false);
      void get().refreshLsp(false);
      void get().refreshSkills(false);
      await get().refreshSessions();
    } catch (error) {
      if (epoch !== rpcEpoch) return;
      acceptRpcRecords = true;
      const message = error instanceof Error ? error.message : String(error);
      set({ rpcStatus: "error", rpcError: message });
      get().pushToast(`Failed to open session: ${message}`, "error");
    }
  },

  newChat: async (cwd) => {
    const targetCwd = cwd || get().cwd || get().prefs?.lastWorkspace || "/home/siririn";
    await get().openSession({ path: null, cwd: targetCwd, title: "New chat", name: null, id: null });
  },

  chooseWorkspace: async () => {
    const chosen = await window.piDesktop.dialog.chooseDirectory();
    if (chosen) {
      await get().newChat(chosen);
    }
  },

  sendPrompt: async (text, images, files) => {
    const trimmed = text.trim();
    const fileList = files && files.length > 0 ? files : undefined;
    if (!trimmed && !(images && images.length > 0) && !fileList) return false;
    if (get().rpcStatus !== "ready") {
      get().pushToast("Pi is not ready yet", "warning");
      return false;
    }
    if (get().compacting) {
      set((state) => ({ queuedPrompts: [...state.queuedPrompts, { text: trimmed, images, files: fileList }] }));
      syncActiveSessionRuntime(get());
      return true;
    }
    if (!(await applyRouterBeforeSend(get, { text: trimmed, images, files: fileList }))) {
      return false;
    }
    const sendSessionKey = sessionRuntimeKey(get().activeSessionPath, get().cwd);
    const sendEpoch = rpcEpoch;
    set({ composerBusySending: true });
    try {
      const command: Record<string, any> = { type: "prompt", message: formatPromptWithAttachments(trimmed, fileList) };
      if (images?.length) command.images = images;
      if (get().busy) command.streamingBehavior = get().queueMode;
      const result = await rpcCommand<{ disposition?: string }>(command);
      const stillSameSession = sendEpoch === rpcEpoch && sessionRuntimeKey(get().activeSessionPath, get().cwd) === sendSessionKey;
      if (result?.disposition === "started" && stillSameSession) {
        set((state) => ({ busy: true, runStartedAt: state.runStartedAt ?? Date.now() }));
        syncActiveSessionRuntime(get());
      } else if (result?.disposition === "queued" && command.streamingBehavior && stillSameSession) {
        // Optimistically mirror the queued message until Pi's queue_update arrives.
        const message = String(command.message ?? "");
        if (message) {
          set((state) => {
            const existing = command.streamingBehavior === "steer" ? state.queues.steering : state.queues.followUp;
            if (existing.includes(message)) return {};
            return {
              queues:
                command.streamingBehavior === "steer"
                  ? { ...state.queues, steering: [...state.queues.steering, message] }
                  : { ...state.queues, followUp: [...state.queues.followUp, message] },
            };
          });
          syncActiveSessionRuntime(get());
        }
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/compaction is in progress/i.test(message)) {
        // Reconcile against Pi before re-entering the compacting state: a late
        // rejection after compaction_end must not strand the prompt in the queue.
        let stillCompacting = get().compacting;
        try {
          const liveState = await rpcCommand<any>({ type: "get_state" });
          stillCompacting =
            typeof liveState?.isCompacting === "boolean" ? liveState.isCompacting : get().compacting;
        } catch {
          // Cannot verify: only keep the compacting gate if the store already showed one.
          stillCompacting = get().compacting;
        }
        if (stillCompacting) {
          beginCompactionSettingsSnapshot(get());
          set((state) => ({
            compacting: true,
            queuedPrompts: [...state.queuedPrompts, { text: trimmed, images, files: fileList }],
          }));
          syncActiveSessionRuntime(get());
          return true;
        }
        // Compaction ended before the rejection reached the renderer: retry once now.
        try {
          const retryCommand: Record<string, any> = { type: "prompt", message: formatPromptWithAttachments(trimmed, fileList) };
          if (images?.length) retryCommand.images = images;
          if (get().busy) retryCommand.streamingBehavior = get().queueMode;
          const retryResult = await rpcCommand<{ disposition?: string }>(retryCommand);
          if (
            retryResult?.disposition === "started" &&
            sendEpoch === rpcEpoch &&
            sessionRuntimeKey(get().activeSessionPath, get().cwd) === sendSessionKey
          ) {
            set((state) => ({ busy: true, runStartedAt: state.runStartedAt ?? Date.now() }));
            syncActiveSessionRuntime(get());
          }
          return true;
        } catch (retryError) {
          const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
          get().pushToast(`Prompt failed: ${retryMessage}`, "error");
          return false;
        }
      }
      get().pushToast(`Prompt failed: ${message}`, "error");
      return false;
    } finally {
      set({ composerBusySending: false });
    }
  },

  stopAgent: async () => {
    const state = get();
    const hasActiveRun = state.busy || hasRunningToolExec(state);
    if (!hasActiveRun && !state.compacting) return;
    try {
      // Cancel only the active run. Pi preserves steering/follow-up queues across
      // abort, so never clear_queue here: queued prompts stay in the session queue,
      // remain visible in the composer and are processed when the user resumes.
      await rpcCommand({ type: "abort" });
      if (hasActiveRun) {
        set((current) => ({
          busy: false,
          runStartedAt: null,
          toolExec: settledStoppedToolExec(current),
        }));
        syncActiveSessionRuntime(get());
        await get().refreshStats();
      }
      // When only compaction was cancelled, keep locally queued prompts: the
      // aborted compaction_end handler clears compacting and flushes them.
    } catch (error) {
      get().pushToast(`Stop failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  setQueueMode: (mode) => set({ queueMode: mode }),

  reloadAfterProviderChange: async () => {
    const state = get();
    if (state.busy || state.compacting) {
      state.pushToast("Provider saved — finish or stop the current run before switching models", "warning");
      return false;
    }
    const epoch = ++rpcEpoch;
    acceptRpcRecords = false;
    try {
      await window.piDesktop.rpc.stop();
      await window.piDesktop.rpc.start({ cwd: state.cwd, sessionPath: state.activeSessionPath });
      if (epoch !== rpcEpoch) return false;
      acceptRpcRecords = true;
      await hydrateFromRpc(set, get, epoch, state.activeSessionPath);
      if (epoch !== rpcEpoch) return false;
      set({ rpcStatus: "ready", rpcError: null });
      return true;
    } catch (error) {
      if (epoch === rpcEpoch) {
        acceptRpcRecords = true;
        const message = error instanceof Error ? error.message : String(error);
        set({ rpcStatus: "error", rpcError: message });
        get().pushToast(`Provider reload failed: ${message}`, "error");
      }
      return false;
    }
  },

  setModel: async (provider, modelId) => {
    if (get().compacting) {
      const selected = get().availableModels.find((item) => item.provider === provider && item.id === modelId);
      if (!selected) {
        get().pushToast(`Model not found: ${provider}/${modelId}`, "error");
        return;
      }
      noteDeferredAgentSetting(get, "model");
      const levels = thinkingLevelsForModel(selected);
      const currentThinking = get().thinkingLevel;
      const nextThinking = levels.includes(currentThinking)
        ? currentThinking
        : levels[levels.length - 1] || "off";
      set({ model: selected, availableThinking: levels, thinkingLevel: nextThinking });
      void get().loadCompactionSettings(true);
      return;
    }
    await applyModelSwitch(set, get, provider, modelId);
  },

  setThinkingLevel: async (level) => {
    if (get().rpcStatus !== "ready") return;
    if (get().compacting) {
      noteDeferredAgentSetting(get, "thinking");
      set({ thinkingLevel: level });
      return;
    }
    try {
      await rpcCommand({ type: "set_thinking_level", level });
      set({ thinkingLevel: level });
    } catch (error) {
      get().pushToast(`Thinking switch failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  togglePlanMode: async () => {
    if (get().rpcStatus !== "ready") return;
    const previous = get().planState;
    const previousMode = previous.mode || (previous.active ? "plan" : "build");
    const nextMode: AgentMode = previousMode === "plan" ? "build" : "plan";
    // Update immediately; the plan extension also appends a custom entry and emits
    // entry_appended with the canonical state. Do not fetch get_entries here:
    // long sessions can make that payload multi-megabyte and stall the RPC pipe.
    // While compacting, keep the UI optimistic and apply the change after compaction ends.
    set({ planState: { ...previous, mode: nextMode, active: nextMode === "plan" } });
    if (get().compacting) {
      noteDeferredAgentSetting(get, "mode");
      return;
    }
    try {
      await rpcCommand({ type: "prompt", message: `/plan ${nextMode === "plan" ? "on" : "off"}` });
    } catch (error) {
      set({ planState: previous });
      get().pushToast(`Mode switch failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  setAgentMode: async (mode) => {
    if (get().rpcStatus !== "ready") return;
    const previous = get().planState;
    const previousMode = previous.mode || (previous.active ? "plan" : "build");
    if (previousMode === mode) return;
    set({ planState: { ...previous, mode, active: mode === "plan" } });
    if (get().compacting) {
      noteDeferredAgentSetting(get, "mode");
      return;
    }
    try {
      await rpcCommand({ type: "prompt", message: `/mode ${mode}` });
    } catch (error) {
      set({ planState: previous });
      get().pushToast(`Mode switch failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  renameSession: async (name, sessionPath) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const current = get();
    const targetPath = sessionPath || current.activeSessionPath || null;
    const isActive = !targetPath || targetPath === current.activeSessionPath;
    if (isActive) {
      if (compactionBlocked(get)) return;
      try {
        await rpcCommand({ type: "set_session_name", name: trimmed });
        set({ sessionName: trimmed, activeTitle: trimmed });
        await get().refreshSessions();
      } catch (error) {
        get().pushToast(`Rename failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
      return;
    }
    try {
      await window.piDesktop.sessions.rename(targetPath, trimmed);
      await get().refreshSessions();
    } catch (error) {
      get().pushToast(`Rename failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  deleteSession: async (sessionPath) => {
    if (compactionBlocked(get)) return;
    try {
      await window.piDesktop.sessions.delete(sessionPath);
      const draftKey = sessionDraftKey(sessionPath);
      if (draftKey) {
        clearStoredComposerDraft(draftKey);
        sessionRuntimeSnapshots.delete(draftKey);
        set({ deletedComposerDraftKey: draftKey });
      }
      if (sessionPath === get().activeSessionPath) {
        set({ activeSessionPath: null, activeSessionId: null, busy: false, runStartedAt: null, queuedPrompts: [], queues: { steering: [], followUp: [] } });
        await get().newChat(get().cwd);
      }
      await get().refreshSessions();
      get().pushToast("Chat moved to trash", "info");
    } catch (error) {
      get().pushToast(`Delete failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  cloneSession: async () => {
    if (compactionBlocked(get)) return;
    try {
      const result = await rpcCommand<{ cancelled?: boolean }>({ type: "clone" });
      if (result?.cancelled) {
        get().pushToast("Clone cancelled", "info");
        return;
      }
      await syncSessionAfterBranchCommand(set, get);
      get().pushToast("Session cloned", "info");
    } catch (error) {
      get().pushToast(`Clone failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  forkSession: async (entryId) => {
    if (compactionBlocked(get)) return;
    try {
      const baseName = get().sessionName || get().activeTitle;
      const result = await rpcCommand<{ cancelled?: boolean; text?: string }>({ type: "fork", entryId });
      if (result?.cancelled) {
        get().pushToast("Fork cancelled", "info");
        return;
      }
      // A freshly forked session is lazy until an entry is appended; naming it
      // persists the new session file so it appears in the sidebar and survives restart.
      const forkName = baseName && baseName !== "New chat" ? `${baseName} · fork` : "Forked chat";
      try {
        await rpcCommand({ type: "set_session_name", name: forkName });
        set({ sessionName: forkName, activeTitle: forkName });
      } catch {
        // naming is best-effort
      }
      await syncSessionAfterBranchCommand(set, get);
      if (result?.text) get().setComposerPatch(result.text);
      get().pushToast("Session forked — original prompt loaded in composer", "info");
    } catch (error) {
      get().pushToast(`Fork failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  exportSessionHtml: async () => {
    if (compactionBlocked(get)) return;
    try {
      const result = await rpcCommand<{ path?: string }>({ type: "export_html" });
      if (result?.path) {
        const raw = result.path;
        const absolute = raw.startsWith("/") ? raw : `${get().cwd.replace(/\/$/, "")}/${raw}`;
        get().pushToast(`Exported: ${absolute}`, "info");
        void window.piDesktop.openPath(absolute).catch(() => undefined);
      }
    } catch (error) {
      get().pushToast(`Export failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  compactSession: async () => {
    if (get().compacting) return;
    if (get().busy || hasRunningToolExec(get())) {
      get().pushToast("Stop the current run before compacting context", "warning");
      return;
    }
    if (get().rpcStatus !== "ready") {
      get().pushToast("Pi is not ready yet", "warning");
      return;
    }
    beginCompactionSettingsSnapshot(get());
    const runSeq = ++compactionRunSeq;
    const endBaseline = compactionEndSeq;
    set({ compacting: true });
    try {
      await rpcCommand({ type: "compact" });
      // compaction_end normally clears this before the RPC response resolves; guard against a lost event.
      window.setTimeout(() => {
        if (!get().compacting || runSeq !== compactionRunSeq || endBaseline !== compactionEndSeq) return;
        const eventSeq = compactionEventSeq;
        void (async () => {
          await get().refreshMessages();
          await get().refreshStats();
          if (!get().compacting || runSeq !== compactionRunSeq || eventSeq !== compactionEventSeq) return;
          set({ compacting: false });
          await get().flushDeferredAgentSettings();
          if (pendingContextReload && !get().compacting) await get().flushContextReload();
          await get().flushQueuedPrompts();
        })();
      }, 300);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Pi emits compaction_end (and its error toast) before rejecting the command;
      // wait a beat so a transport failure without an event still gets feedback.
      window.setTimeout(() => {
        if (!get().compacting || runSeq !== compactionRunSeq || endBaseline !== compactionEndSeq) return;
        const eventSeq = compactionEventSeq;
        void (async () => {
          await get().refreshMessages();
          await get().refreshStats();
          if (!get().compacting || runSeq !== compactionRunSeq || eventSeq !== compactionEventSeq) return;
          set({ compacting: false });
          get().pushToast(compactionErrorText(message), "error");
          await get().flushDeferredAgentSettings();
          if (pendingContextReload && !get().compacting) await get().flushContextReload();
          await get().flushQueuedPrompts();
        })();
      }, 250);
    }
  },

  flushDeferredAgentSettings: async () => {
    if (deferredAgentFlush) return deferredAgentFlush;
    const snapshot = compactionSettingsSnapshot;
    if (!snapshot) return;
    if (get().compacting) return;
    const pending = { ...deferredAgentSettingFlags };
    deferredAgentSettingFlags = { model: false, thinking: false, mode: false, swarm: false };
    const run = (async () => {
      try {
        if (pending.mode) {
          const currentPlan = get().planState;
          const desiredMode = currentPlan.mode || (currentPlan.active ? "plan" : "build");
          if (desiredMode !== snapshot.planState.mode) {
            try {
              await rpcCommand({ type: "prompt", message: `/mode ${desiredMode}` });
            } catch (error) {
              const latest = get().planState;
              set({
                planState: {
                  ...latest,
                  mode: snapshot.planState.mode,
                  active: snapshot.planState.mode === "plan",
                },
              });
              get().pushToast(`Mode switch failed: ${error instanceof Error ? error.message : String(error)}`, "error");
            }
          }
        }
        if (pending.swarm) {
          const desiredSwarm = get().swarmModeActive;
          if (desiredSwarm !== snapshot.swarmModeActive) {
            try {
              await rpcCommand({ type: "prompt", message: desiredSwarm ? "/swarm on" : "/swarm off" });
            } catch (error) {
              set({ swarmModeActive: snapshot.swarmModeActive });
              get().pushToast(`Swarm mode failed: ${error instanceof Error ? error.message : String(error)}`, "error");
            }
          }
        }
        const desiredThinking = pending.thinking ? get().thinkingLevel : null;
        if (pending.model) {
          const desiredModel = get().model;
          const baseModel = snapshot.model;
          const modelChanged =
            Boolean(desiredModel) &&
            (!baseModel || desiredModel!.provider !== baseModel.provider || desiredModel!.id !== baseModel.id);
          if (desiredModel && modelChanged) {
            const ok = await applyModelSwitch(set, get, desiredModel.provider, desiredModel.id);
            if (!ok) {
              set({
                model: baseModel,
                thinkingLevel: snapshot.thinkingLevel,
                availableThinking: snapshot.availableThinking,
              });
              void get().loadCompactionSettings(true);
            }
          } else if (desiredModel && baseModel && !modelChanged) {
            // Switched away and back to the original model while compacting: restore the baseline UI state.
            set({
              model: baseModel,
              availableThinking: snapshot.availableThinking,
              ...(pending.thinking ? {} : { thinkingLevel: snapshot.thinkingLevel }),
            });
          } else if (!desiredModel && baseModel) {
            set({ model: baseModel });
            if (baseModel.provider && baseModel.id) {
              await applyModelSwitch(set, get, baseModel.provider, baseModel.id);
            }
          }
        }
        if (pending.thinking && desiredThinking != null) {
          if (desiredThinking !== snapshot.thinkingLevel || pending.model) {
            try {
              await rpcCommand({ type: "set_thinking_level", level: desiredThinking });
              set({ thinkingLevel: desiredThinking });
            } catch (error) {
              set({ thinkingLevel: snapshot.thinkingLevel });
              get().pushToast(`Thinking switch failed: ${error instanceof Error ? error.message : String(error)}`, "error");
            }
          }
        }
      } finally {
        if (compactionSettingsSnapshot === snapshot) compactionSettingsSnapshot = null;
      }
    })();
    deferredAgentFlush = run.finally(() => {
      deferredAgentFlush = null;
    });
    return deferredAgentFlush;
  },

  flushQueuedPrompts: async () => {
    if (deferredAgentFlush) await deferredAgentFlush;
    else if (compactionSettingsSnapshot && !get().compacting) await get().flushDeferredAgentSettings();
    if (get().compacting) return;
    const activeKey = sessionRuntimeKey(get().activeSessionPath, get().cwd);
    const flushEpoch = rpcEpoch;
    const pending = get().queuedPrompts;
    if (pending.length === 0) return;
    set({ queuedPrompts: [] });
    syncActiveSessionRuntime(get());
    for (let index = 0; index < pending.length; index++) {
      const switched = () =>
        flushEpoch !== rpcEpoch || sessionRuntimeKey(get().activeSessionPath, get().cwd) !== activeKey;
      if (switched()) {
        appendSessionRuntimeQueuedPrompts(activeKey, pending.slice(index));
        return;
      }
      if (get().compacting) {
        set((state) => ({ queuedPrompts: [...pending.slice(index), ...state.queuedPrompts] }));
        syncActiveSessionRuntime(get());
        return;
      }
      const item = pending[index];
      const ok = await get().sendPrompt(item.text, item.images, item.files);
      if (switched()) {
        // The user switched sessions mid-flush: return the remaining prompts to
        // the originating session instead of leaking them into the new chat.
        appendSessionRuntimeQueuedPrompts(activeKey, pending.slice(index));
        return;
      }
      if (!ok) {
        const after = get();
        // Retryable failures (compacting again, session switching/exiting, or
        // transport not ready) keep the failed prompt and everything after it.
        // Hard failures already surfaced a toast: drop just the failed prompt and
        // restore the remaining queued messages so nothing is silently lost.
        const retryable = after.compacting || after.rpcStatus !== "ready";
        const restore = retryable ? pending.slice(index) : pending.slice(index + 1);
        if (restore.length > 0) {
          set((state) => ({ queuedPrompts: [...restore, ...state.queuedPrompts] }));
          syncActiveSessionRuntime(get());
        }
        return;
      }
    }
  },

  refreshStats: async () => {
    const epoch = rpcEpoch;
    const seq = ++statsFetchSeq;
    try {
      const stats = await rpcCommand<SessionStats>({ type: "get_session_stats" });
      if (epoch !== rpcEpoch || seq !== statsFetchSeq) return;
      set({ stats: attachContextFallback(stats, get().messages, get().model) });
    } catch {
      // stats are optional
    }
  },

  loadContextBreakdown: async (options = {}) => {
    const state = get();
    const seq = ++contextBreakdownSeq;
    const epoch = rpcEpoch;
    const sessionPath = state.activeSessionPath;
    const api = window.piDesktop?.context;
    if (!api?.breakdown) {
      set({ contextBreakdownLoading: false, contextBreakdownError: "Context breakdown is unavailable in this build." });
      return null;
    }
    set({ contextBreakdownLoading: true, contextBreakdownError: null });
    try {
      if (options.refresh) {
        try {
          await get().refreshStats();
        } catch {
          // stats refresh is best-effort; use whatever snapshot is available
        }
      }
      const current = get();
      if (seq !== contextBreakdownSeq || epoch !== rpcEpoch || current.activeSessionPath !== sessionPath) return null;
      const usage = current.stats?.contextUsage ?? null;
      const model = current.model;
      const compaction = current.compactionSettings;
      const contextWindow =
        Number(model?.contextWindow) || Number(usage?.contextWindow) || Number(compaction?.contextWindow) || 0;
      const result = await api.breakdown({
        sessionPath: sessionPath ?? null,
        cwd: current.cwd,
        model: model
          ? {
              provider: model.provider,
              id: model.id,
              contextWindow: Number(model.contextWindow) || 0,
            }
          : null,
        contextWindow,
        usage: usage
          ? {
              tokens: usage.tokens ?? null,
              contextWindow: usage.contextWindow,
              percent: usage.percent ?? null,
              estimated: Boolean(usage.estimated),
            }
          : null,
        compaction: compaction
          ? {
              enabled: compaction.enabled,
              reserveTokens: compaction.reserveTokens,
              keepRecentTokens: compaction.keepRecentTokens,
              limit: compaction.limit,
            }
          : null,
        refresh: Boolean(options.refresh),
      });
      if (seq !== contextBreakdownSeq || epoch !== rpcEpoch || get().activeSessionPath !== sessionPath) return null;
      set({ contextBreakdown: result, contextBreakdownLoading: false, contextBreakdownError: null });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (seq === contextBreakdownSeq && epoch === rpcEpoch) {
        set({ contextBreakdownLoading: false, contextBreakdownError: message });
      }
      return null;
    }
  },

  refreshContextBreakdown: async () => await get().loadContextBreakdown({ refresh: true }),

  loadCompactionSettings: async (silent = false) => {
    const model = get().model;
    if (!model?.provider || !model?.id) {
      set({ compactionSettings: null, compactionLoading: false });
      return null;
    }
    set({ compactionLoading: true });
    try {
      const result = await window.piDesktop.settings.compaction.get({
        provider: model.provider,
        modelId: model.id,
        contextWindow: Number(model.contextWindow) || 0,
      });
      set({
        compactionSettings: result,
        autoCompactionEnabled: result.enabled,
        compactionLoading: false,
      });
      return result;
    } catch (error) {
      set({ compactionLoading: false });
      if (!silent) {
        const message = error instanceof Error ? error.message : String(error);
        get().pushToast(`Compaction settings failed: ${message}`, "error");
      }
      return null;
    }
  },

  setAutoCompaction: async (enabled) => {
    if (get().rpcStatus !== "ready") return;
    const previous = get().autoCompactionEnabled;
    set((state) => ({
      autoCompactionEnabled: enabled,
      compactionSettings: state.compactionSettings
        ? {
            ...state.compactionSettings,
            enabled,
            globals: { ...state.compactionSettings.globals, enabled },
          }
        : null,
    }));
    try {
      await rpcCommand({ type: "set_auto_compaction", enabled });
      const loaded = await get().loadCompactionSettings(true);
      if (!loaded) set({ autoCompactionEnabled: enabled });
    } catch (error) {
      set({ autoCompactionEnabled: previous });
      void get().loadCompactionSettings(true);
      get().pushToast(`Auto-compaction update failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  updateCompactionSettings: async (input) => {
    const model = get().model;
    if (!model?.provider || !model?.id) {
      get().pushToast("No active model — compaction settings are unavailable", "warning");
      return false;
    }
    if (get().compactionSaving) return false;
    if (!get().compactionSettings) {
      const loaded = await get().loadCompactionSettings(true);
      if (!loaded) return false;
    }
    const reset = Boolean(input.reset);
    const previous = get().compactionSettings;
    set({ compactionSaving: true });
    try {
      const result = await window.piDesktop.settings.compaction.set({
        provider: model.provider,
        modelId: model.id,
        contextWindow: Number(model.contextWindow) || 0,
        ...(reset ? { reset: true } : { limit: input.limit, keepRecentTokens: input.keepRecentTokens }),
      });
      set({
        compactionSettings: result,
        autoCompactionEnabled: result.enabled,
        compactionSaving: false,
      });
      const wasCompacting = get().compacting;
      get().pushToast(
        reset
          ? wasCompacting
            ? "Compaction override reset — applies after compaction"
            : "Reset compaction override for this model"
          : wasCompacting
            ? "Compaction settings saved — will apply after compaction"
            : "Compaction settings saved for this model",
        "info",
      );
      await get().flushContextReload();
      return true;
    } catch (error) {
      set({ compactionSaving: false, compactionSettings: previous });
      get().pushToast(error instanceof Error ? error.message : String(error), "error");
      return false;
    }
  },

  refreshMcp: async (refresh = false) => {
    const cwd = get().cwd;
    if (!cwd) return;
    set({ mcpLoading: true });
    try {
      const state = await window.piDesktop.mcp.state({ cwd, refresh });
      if (get().cwd !== cwd) return;
      set({ mcpState: state, mcpLoading: false });
    } catch (error) {
      if (get().cwd !== cwd) return;
      set({ mcpLoading: false });
      get().pushToast(`MCP state failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  },

  reloadMcp: async () => {
    const cwd = get().cwd;
    if (!cwd) return;
    set({ mcpLoading: true });
    try {
      const state = await window.piDesktop.mcp.reload({ cwd });
      if (get().cwd !== cwd) return;
      set({ mcpState: state, mcpLoading: false });
      get().pushToast(`MCP servers refreshed · ${state.servers.filter((s) => s.status === "connected").length} connected`, "info");
    } catch (error) {
      if (get().cwd !== cwd) return;
      set({ mcpLoading: false });
      get().pushToast(`MCP reload failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  setMcpEnabled: async (name, enabled) => {
    const cwd = get().cwd;
    if (!cwd) return;
    set({ mcpLoading: true });
    try {
      const result = await window.piDesktop.mcp.setEnabled({ cwd, name, enabled });
      if (get().cwd !== cwd) return;
      set({ mcpState: result.state, mcpLoading: false });
      if (result.error) {
        get().pushToast(result.error, "error");
        return;
      }
      if (result.changed) {
        get().pushToast(`MCP server "${name}" ${enabled ? "enabled" : "disabled"}`, "info");
        await get().flushContextReload();
      }
    } catch (error) {
      if (get().cwd !== cwd) return;
      set({ mcpLoading: false });
      get().pushToast(`MCP update failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  refreshLsp: async (refresh = false) => {
    const cwd = get().cwd;
    if (!cwd) return;
    set({ lspLoading: true });
    try {
      const state = await window.piDesktop.lsp.state({ cwd, refresh });
      if (get().cwd !== cwd) return;
      set({ lspState: state, lspLoading: false });
    } catch (error) {
      if (get().cwd !== cwd) return;
      set({ lspLoading: false });
      if (refresh) get().pushToast(`Diagnostics refresh failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  },

  refreshSkills: async (refresh = false) => {
    const cwd = get().cwd;
    if (!cwd) return;
    set({ skillsLoading: true });
    try {
      const state = await window.piDesktop.skills.list({ cwd, refresh });
      if (get().cwd !== cwd) return;
      set({ skillsState: state, skillsLoading: false });
    } catch (error) {
      if (get().cwd !== cwd) return;
      set({ skillsLoading: false });
      get().pushToast(`Skills scan failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  },

  setSkillEnabled: async (path, enabled) => {
    const cwd = get().cwd;
    if (!cwd) return;
    set({ skillsLoading: true });
    try {
      const result = await window.piDesktop.skills.setEnabled({ cwd, path, enabled });
      if (get().cwd !== cwd) return;
      set({ skillsState: result.state, skillsLoading: false });
      if (result.error) {
        get().pushToast(result.error, "error");
        return;
      }
      if (result.changed) {
        get().pushToast(`Skill ${enabled ? "enabled" : "disabled"}`, "info");
        await get().flushContextReload();
      }
    } catch (error) {
      if (get().cwd !== cwd) return;
      set({ skillsLoading: false });
      get().pushToast(`Skill update failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  setProjectTrust: async (trusted) => {
    const cwd = get().cwd;
    if (!cwd) return;
    try {
      await window.piDesktop.project.setTrust({ cwd, trusted: Boolean(trusted) });
      get().pushToast(
        trusted ? "Project trusted — project MCP, LSP and skills settings will load" : "Project trust revoked",
        "info",
      );
      await Promise.all([get().refreshMcp(true), get().refreshLsp(false), get().refreshSkills(false)]);
      await get().flushContextReload();
    } catch (error) {
      get().pushToast(`Project trust update failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  flushContextReload: async () => {
    const state = get();
    if (state.rpcStatus !== "ready") {
      pendingContextReload = true;
      return;
    }
    if (state.busy || state.compacting) {
      pendingContextReload = true;
      return;
    }
    const hasCommand = state.commands.some((cmd) => cmd.name === "nook-context-reload");
    if (!hasCommand) {
      pendingContextReload = false;
      state.pushToast("Context settings saved — restart or reload Pi to apply", "info");
      return;
    }
    pendingContextReload = false;
    try {
      await rpcCommand({ type: "prompt", message: "/nook-context-reload" });
    } catch (error) {
      get().pushToast(
        `Context settings saved, but reload failed: ${error instanceof Error ? error.message : String(error)}`,
        "warning",
      );
    }
  },

  respondDialog: async (dialog, payload) => {
    set((state) => ({ dialogs: state.dialogs.filter((d) => d.id !== dialog.id) }));
    try {
      await window.piDesktop.rpc.extensionResponse({
        type: "extension_ui_response",
        id: dialog.id,
        ...payload,
      });
    } catch (error) {
      get().pushToast(`Dialog response failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  pushToast: (message, type = "info", options) => {
    const id = `toast-${toastCounter++}`;
    const action = options?.action ? { label: options.action.label, onClick: options.action.onClick } : undefined;
    set((state) => ({ toasts: [...state.toasts, { id, message, type, ...(action ? { action } : {}) }].slice(-5) }));
    const duration = Math.max(1000, Math.min(60_000, Math.floor(Number(options?.durationMs) || 4600)));
    setTimeout(() => {
      set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
    }, duration);
  },

  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  openIde: (filePath) =>
    set((state) => ({
      ideOpen: true,
      ideFile: typeof filePath === "string" && filePath ? filePath : null,
      modal: state.modal?.kind === "settings" ? null : state.modal,
      modalBack: state.modal?.kind === "settings" ? [] : state.modalBack,
    })),

  closeIde: () => set({ ideOpen: false, ideFile: null }),

  loadHelpState: async () => {
    try {
      const api = window.piDesktop?.help;
      if (!api?.get) {
        set({ helpLoaded: true });
        return get().helpState;
      }
      const result = await api.get();
      const state = result && result.state && typeof result.state === "object" ? result.state : {};
      set({ helpState: state, helpAutoOpen: result?.autoOpen || null, helpLoaded: true });
      return state;
    } catch {
      set({ helpLoaded: true });
      return get().helpState;
    }
  },

  completeOnboarding: async () => {
    const timestamp = new Date().toISOString();
    const version = LATEST_ONBOARDING_VERSION;
    try {
      const api = window.piDesktop?.help;
      if (api?.update) {
        const result = await api.update({ onboardingCompletedVersion: version, onboardingCompletedAt: timestamp });
        const state = result && result.state && typeof result.state === "object"
          ? result.state
          : { ...get().helpState, onboardingCompletedVersion: version, onboardingCompletedAt: timestamp };
        set({ helpState: state, helpLoaded: true });
        return;
      }
    } catch {
      // Persistence failure must never block closing the wizard.
    }
    set({ helpState: { ...get().helpState, onboardingCompletedVersion: version, onboardingCompletedAt: timestamp }, helpLoaded: true });
  },

  reopenOnboarding: (payload = {}) =>
    set({
      modal: {
        kind: "onboarding",
        payload: { replay: true, ...(typeof payload.step === "string" && payload.step ? { step: payload.step } : {}) },
      },
      modalBack: [],
    }),

  markWhatsNewSeen: async (version) => {
    const seen = typeof version === "string" && version.trim() ? version.trim() : LATEST_WHATS_NEW_VERSION;
    try {
      const api = window.piDesktop?.help;
      if (api?.update) {
        const result = await api.update({ whatsNewSeenVersion: seen });
        const state = result && result.state && typeof result.state === "object"
          ? result.state
          : { ...get().helpState, whatsNewSeenVersion: seen };
        set({ helpState: state, helpLoaded: true });
        return;
      }
    } catch {
      // Persistence failure must never block closing What's New.
    }
    set({ helpState: { ...get().helpState, whatsNewSeenVersion: seen }, helpLoaded: true });
  },

  openWhatsNew: (payload = {}) =>
    set({
      modal: { kind: "whats-new", payload: typeof payload.version === "string" ? { version: payload.version } : {} },
      modalBack: [],
    }),

  openHelp: (payload = {}) =>
    set({
      modal: {
        kind: "help",
        payload: {
          ...(payload.tab === "shortcuts" || payload.tab === "topics" ? { tab: payload.tab } : {}),
          ...(typeof payload.topicId === "string" ? { topicId: payload.topicId } : {}),
          ...(typeof payload.category === "string" ? { category: payload.category } : {}),
          ...(typeof payload.query === "string" ? { query: payload.query } : {}),
        },
      },
      modalBack: [],
    }),

  resetHelpState: async () => {
    const patch = { onboardingCompletedVersion: null, onboardingCompletedAt: null, whatsNewSeenVersion: null };
    try {
      const api = window.piDesktop?.help;
      if (api?.update) {
        const result = await api.update(patch);
        const state = result && result.state && typeof result.state === "object" ? result.state : {};
        set({ helpState: state, helpLoaded: true });
        return;
      }
    } catch {
      // Fall through to local reset.
    }
    set({ helpState: {}, helpLoaded: true });
  },

  setModal: (modal) =>
    set((state) => ({
      modal,
      modalBack: [],
      workbench: workbenchForModal(modal, state.workbench),
    })),

  pushModal: (modal) =>
    set((state) => ({
      modalBack: state.modal ? [...state.modalBack, { kind: state.modal.kind, payload: state.modal.payload } as ModalState] : state.modalBack,
      modal,
      workbench: workbenchForModal(modal, state.workbench),
    })),

  backModal: () =>
    set((state) => {
      const previous = state.modalBack[state.modalBack.length - 1];
      if (!previous) return { modal: null, modalBack: [], workbench: { ...state.workbench, open: false } };
      return {
        modal: previous,
        modalBack: state.modalBack.slice(0, -1),
        workbench: workbenchForModal(previous, state.workbench),
      };
    }),

  openWorkbench: (tab = "overview", target = {}) =>
    set((state) => ({
      modal: { kind: "workbench", payload: { tab, target } },
      modalBack: [],
      workbench: { open: true, tab, target },
    })),

  setWorkbenchTab: (tab, target) =>
    set((state) => {
      const nextTarget = target ?? state.workbench.target ?? {};
      return {
        workbench: { ...state.workbench, open: true, tab, target: nextTarget },
        modal: state.modal?.kind === "workbench" ? { kind: "workbench", payload: { tab, target: nextTarget } } : state.modal,
      };
    }),

  closeWorkbench: () =>
    set((state) => ({
      modal: state.modal?.kind === "workbench" ? null : state.modal,
      modalBack: state.modal?.kind === "workbench" ? [] : state.modalBack,
      workbench: { ...state.workbench, open: false },
    })),

  refreshGit: async (silent = false) => {
    const cwd = get().cwd;
    if (!cwd) {
      set({ gitInfo: null, gitLoading: false, gitError: null });
      return;
    }
    const epoch = ++gitEpoch;
    if (!silent) set({ gitLoading: true, gitError: null });
    try {
      const info = await window.piDesktop.git.info(cwd);
      if (epoch !== gitEpoch || get().cwd !== cwd) return;
      set({
        gitInfo: info,
        gitLoading: false,
        gitError: info.isRepo ? null : info.error || null,
      });
    } catch (error) {
      if (epoch !== gitEpoch || get().cwd !== cwd) return;
      const message = error instanceof Error ? error.message : String(error);
      set({ gitInfo: null, gitLoading: false, gitError: message });
    }
  },

  refreshGitQuick: async (silent = false) => {
    const cwd = get().cwd;
    if (!cwd) return;
    const epoch = ++gitQuickEpoch;
    try {
      const quick = await window.piDesktop.git.quick(cwd);
      if (epoch !== gitQuickEpoch || get().cwd !== cwd) return;
      const prev = get().gitInfo;
      if (!quick.isRepo) {
        if (prev && !prev.isRepo && prev.error === quick.error && prev.available === quick.available) return;
        set({
          gitInfo: {
            available: quick.available,
            isRepo: false,
            error: quick.error,
            branch: "",
            head: "",
            detached: false,
            upstream: "",
            ahead: 0,
            behind: 0,
            files: [],
            stagedCount: 0,
            unstagedCount: 0,
            untrackedCount: 0,
            conflictedCount: 0,
            changedCount: 0,
            insertions: 0,
            deletions: 0,
            stats: { files: 0, additions: 0, deletions: 0 },
            commits: [],
            remotes: [],
            branches: [],
            tags: [],
            stashes: [],
            fetchedAt: quick.fetchedAt,
          },
          gitLoading: false,
          gitError: quick.error || null,
        });
        return;
      }
      if (prev && prev.isRepo && prev.root === quick.root) {
        const nextInsertions = typeof quick.insertions === "number" ? quick.insertions : prev.insertions;
        const nextDeletions = typeof quick.deletions === "number" ? quick.deletions : prev.deletions;
        const same =
          prev.branch === quick.branch &&
          prev.head === quick.head &&
          prev.detached === quick.detached &&
          prev.upstream === quick.upstream &&
          prev.ahead === quick.ahead &&
          prev.behind === quick.behind &&
          prev.stagedCount === quick.stagedCount &&
          prev.unstagedCount === quick.unstagedCount &&
          prev.untrackedCount === quick.untrackedCount &&
          prev.conflictedCount === quick.conflictedCount &&
          prev.changedCount === quick.changedCount &&
          prev.insertions === nextInsertions &&
          prev.deletions === nextDeletions;
        if (same) return;
        set({
          gitInfo: {
            ...prev,
            available: true,
            isRepo: true,
            error: undefined,
            root: quick.root,
            branch: quick.branch,
            head: quick.head,
            detached: quick.detached,
            upstream: quick.upstream,
            ahead: quick.ahead,
            behind: quick.behind,
            stagedCount: quick.stagedCount,
            unstagedCount: quick.unstagedCount,
            untrackedCount: quick.untrackedCount,
            conflictedCount: quick.conflictedCount,
            changedCount: quick.changedCount,
            insertions: nextInsertions,
            deletions: nextDeletions,
            stats: { files: quick.changedCount, additions: nextInsertions, deletions: nextDeletions },
            fetchedAt: quick.fetchedAt,
          },
          gitLoading: false,
          gitError: null,
        });
        return;
      }
      set({
        gitInfo: {
          available: true,
          isRepo: true,
          root: quick.root,
          branch: quick.branch,
          head: quick.head,
          detached: quick.detached,
          upstream: quick.upstream,
          ahead: quick.ahead,
          behind: quick.behind,
          files: [],
          stagedCount: quick.stagedCount,
          unstagedCount: quick.unstagedCount,
          untrackedCount: quick.untrackedCount,
          conflictedCount: quick.conflictedCount,
          changedCount: quick.changedCount,
          insertions: typeof quick.insertions === "number" ? quick.insertions : 0,
          deletions: typeof quick.deletions === "number" ? quick.deletions : 0,
          stats: {
            files: quick.changedCount,
            additions: typeof quick.insertions === "number" ? quick.insertions : 0,
            deletions: typeof quick.deletions === "number" ? quick.deletions : 0,
          },
          commits: [],
          remotes: [],
          branches: [],
          tags: [],
          stashes: [],
          fetchedAt: quick.fetchedAt,
        },
        gitLoading: false,
        gitError: null,
      });
    } catch (error) {
      if (!silent) {
        const message = error instanceof Error ? error.message : String(error);
        get().pushToast(`Git refresh failed: ${message}`, "warning");
      }
    }
  },

  refreshSwarm: async () => {
    try {
      const groups = await window.piDesktop.swarm.list();
      set({ swarmGroups: Array.isArray(groups) ? groups : [] });
    } catch {
      // swarm bridge is optional
    }
  },

  applySwarmState: (groups, replace = false) => {
    const incoming = Array.isArray(groups) ? groups : [];
    const previous = get().swarmGroups;
    const prevById = new Map(previous.map((group) => [group.id, group]));
    const next = mergeSwarmGroups(previous, incoming, replace);
    const finished = next.filter((group) => {
      const before = prevById.get(group.id);
      return before && before.status === "running" && group.status !== "running";
    });
    set({ swarmGroups: next });
    for (const group of finished) {
      const agentCount = group.agents.length;
      if (group.status === "completed") {
        get().pushToast(`Swarm completed · ${group.title} (${agentCount} agent${agentCount === 1 ? "" : "s"})`, "info");
      } else if (group.status === "failed") {
        get().pushToast(`Swarm failed · ${group.title}${group.error ? ` · ${group.error}` : ""}`, "error");
      } else {
        get().pushToast(`Swarm ${group.status} · ${group.title}`, "warning");
      }
      if (get().settings.notifications && (!document.hasFocus() || document.hidden)) {
        void window.piDesktop.notify("Pi Nook · Swarm", `${group.title} — ${group.status}`);
      }
    }
  },

  handleSwarmRecord: (record) => {
    if (!record || typeof record !== "object" || record.type !== "swarm:record") return;
    const event = record as SwarmTimelineEvent;
    if (!event.groupId || !event.recordType) return;
    set((state) => ({ swarmEvents: mergeSwarmEvents(state.swarmEvents, [event]) }));
    if (event.recordType === "timeout") {
      const group = get().swarmGroups.find((candidate) => candidate.id === event.groupId);
      const agent = group?.agents.find((candidate) => candidate.id === event.agentId);
      const name = event.displayName || agent?.displayName || event.agentId || "Subagent";
      get().pushToast(`Needs decision · ${name}`, "warning");
    }
  },

  loadSwarmEvents: async (groupId) => {
    try {
      const events = await window.piDesktop.swarm.events({ groupId });
      if (Array.isArray(events) && events.length > 0) {
        set((state) => ({ swarmEvents: mergeSwarmEvents(state.swarmEvents, events) }));
      }
    } catch {
      // swarm history is best-effort
    }
  },

  hydrateSwarmGroup: async (groupId) => {
    try {
      const group = await window.piDesktop.swarm.getGroup({ groupId });
      if (group) get().applySwarmState([group]);
    } catch {
      // best-effort full payload hydration
    }
  },

  setSwarmMode: async (active) => {
    if (get().rpcStatus !== "ready") return;
    if (get().swarmModeActive === active) return;
    const previous = get().swarmModeActive;
    set({ swarmModeActive: active });
    if (get().compacting) {
      noteDeferredAgentSetting(get, "swarm");
      return;
    }
    try {
      await rpcCommand({ type: "prompt", message: active ? "/swarm on" : "/swarm off" });
    } catch (error) {
      set({ swarmModeActive: previous });
      get().pushToast(`Swarm mode failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  cancelSwarmGroup: async (groupId) => {
    try {
      await window.piDesktop.swarm.cancel({ groupId });
      await get().refreshSwarm();
    } catch (error) {
      get().pushToast(`Stop swarm failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  cancelSwarmAgent: async (groupId, agentId) => {
    try {
      await window.piDesktop.swarm.cancel({ groupId, agentId });
      await get().refreshSwarm();
    } catch (error) {
      get().pushToast(`Stop subagent failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  cancelAllSwarms: async () => {
    try {
      const cancelled = await window.piDesktop.swarm.cancel({});
      await get().refreshSwarm();
      if (cancelled) get().pushToast("Stopped active swarms", "info");
    } catch (error) {
      get().pushToast(`Stop swarms failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  steerSwarmAgent: async (groupId, agentId, message) => {
    const text = message.trim();
    if (!text) return false;
    try {
      const ok = await window.piDesktop.swarm.steer({ groupId, agentId, message: text });
      if (ok) {
        get().pushToast("Steer sent to subagent", "info");
        await get().refreshSwarm();
      } else {
        get().pushToast("Subagent is no longer accepting steer messages", "warning");
      }
      return Boolean(ok);
    } catch (error) {
      get().pushToast(`Steer failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return false;
    }
  },

  extendSwarmAgent: async (groupId, agentId) => {
    try {
      const result = await window.piDesktop.swarm.extend({ groupId, agentId, extensionMs: 300_000 });
      if (!result.ok) {
        get().pushToast(`Extend swarm failed: ${result.error || "unknown error"}`, "error");
        return false;
      }
      if (result.group) get().applySwarmState([result.group]);
      else await get().refreshSwarm();
      get().pushToast(`Extended ${agentId ? `subagent ${agentId}` : "active subagents"} by 5 min`, "info");
      return true;
    } catch (error) {
      get().pushToast(`Extend swarm failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return false;
    }
  },

  recallSwarmAgent: async (groupId, agentId) => {
    try {
      const result = await window.piDesktop.swarm.recall({ groupId, agentId });
      if (result.group) get().applySwarmState([result.group]);
      else await get().refreshSwarm();
      if (!result.ok && result.error) {
        get().pushToast(`Recall failed: ${result.error}`, "error");
        return false;
      }
      get().pushToast(`Recalled ${agentId ? `subagent ${agentId}` : "active subagents"} — partial result retained`, "info");
      return true;
    } catch (error) {
      get().pushToast(`Recall failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return false;
    }
  },

  diffSwarmAgent: async (groupId, agentId) => {
    try {
      return await window.piDesktop.swarm.agentDiff({ groupId, agentId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Diff failed: ${message}`, "error");
      return { ok: false, diff: "", binary: false, truncated: false, files: [], error: message };
    }
  },

  applySwarmAgent: async (groupId, agentId, files) => {
    try {
      const result = await window.piDesktop.swarm.apply({ groupId, agentId, files });
      if (result.ok) {
        const count = result.appliedFiles.length;
        get().pushToast(
          `Applied ${count} file${count === 1 ? "" : "s"} from ${agentId}${result.safetyCheckpointId ? " · safety snapshot created" : ""}`,
          "info",
        );
        await get().refreshSwarm();
        await get().refreshGit(true);
      } else {
        get().pushToast(result.error || "Apply failed", "error");
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Apply failed: ${message}`, "error");
      return { ok: false, appliedFiles: [], error: message };
    }
  },

  applySwarmGroup: async (groupId, agentIds) => {
    try {
      const result = await window.piDesktop.swarm.applyGroup({ groupId, agentIds });
      if (result.group) get().applySwarmState([result.group]);
      if (!result.ok) {
        get().pushToast(`Group apply failed: ${result.error || "unknown error"}`, "error");
      } else {
        get().pushToast(`Applied ${result.appliedFiles.length} file${result.appliedFiles.length === 1 ? "" : "s"} from ${result.appliedAgents.length} subagent${result.appliedAgents.length === 1 ? "" : "s"}`, "info");
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Group apply failed: ${message}`, "error");
      return { ok: false, appliedFiles: [], appliedAgents: [], error: message };
    }
  },

  discardSwarmAgent: async (groupId, agentId) => {
    try {
      const result = await window.piDesktop.swarm.discard({ groupId, agentId });
      if (result.ok) {
        get().pushToast(`Discarded worktree for ${agentId}`, "info");
        await get().refreshSwarm();
      } else {
        get().pushToast(result.error || "Discard failed", "error");
      }
      return Boolean(result.ok);
    } catch (error) {
      get().pushToast(`Discard failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return false;
    }
  },

  reloadApp: async () => {
    const state = get();
    if (state.busy || state.compacting) {
      const detail = state.busy ? "Active runs will stop." : "Compaction is still running.";
      if (!window.confirm(`Reload Pi Nook? ${detail}`)) return;
    }
    try {
      await window.piDesktop.app.relaunch();
    } catch (error) {
      get().pushToast(`Reload failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  importPiSessions: async () => {
    try {
      const result = await window.piDesktop.migration.importSessions();
      await get().refreshSessions();
      const parts = [`Imported ${result.copied} session${result.copied === 1 ? "" : "s"} from Pi`];
      if (result.skipped > 0) parts.push(`${result.skipped} already present`);
      get().pushToast(parts.join(" · "), result.copied > 0 ? "info" : "warning");
      return result;
    } catch (error) {
      get().pushToast(`Session migration failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return null;
    }
  },

  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setBrowserOpen: (open) => set({ browserOpen: open }),
  toggleBrowser: () => set((state) => ({ browserOpen: !state.browserOpen })),
  setSidebarSearch: (value) => set({ sidebarSearch: value }),
  setTerminalOpen: (open) => set({ terminalOpen: Boolean(open) }),
  toggleTerminal: () => set((state) => ({ terminalOpen: !state.terminalOpen })),
  setTerminalHeight: (height) => {
    const next = clampTerminalHeight(height);
    try {
      localStorage.setItem(TERMINAL_HEIGHT_KEY, String(next));
    } catch {
      // ignore storage failures
    }
    set({ terminalHeight: next });
  },

  updateSettings: (patch) => {
    const next = { ...get().settings, ...patch };
    saveLocalSettings(next);
    set({ settings: next });
    const uiPatch: UiPrefsPatch = {};
    if (patch.notifications !== undefined) uiPatch.notifications = next.notifications;
    if (patch.reducedMotion !== undefined) uiPatch.reducedMotion = next.reducedMotion;
    if (patch.fontScale !== undefined) uiPatch.fontScale = next.fontScale;
    if (Object.keys(uiPatch).length > 0) {
      void get()
        .updateUiPrefs(uiPatch)
        .catch(() => {});
    }
  },

  updateUiPrefs: async (patch) => {
    const previous = get().uiPrefs;
    const previousSettings = get().settings;
    const safePatch = patch && typeof patch === "object" ? patch : {};
    const optimistic = normalizeUiPrefs({
      ...previous,
      ...safePatch,
      ide: {
        ...previous.ide,
        ...(safePatch.ide && typeof safePatch.ide === "object" ? safePatch.ide : {}),
      },
    });
    // Keep the legacy AppSettings mirror (notifications/reducedMotion/fontScale)
    // in lockstep with UiPrefs so every surface reads the same source of truth.
    const optimisticSettings: AppSettings = {
      ...get().settings,
      notifications: optimistic.notifications,
      reducedMotion: optimistic.reducedMotion,
      fontScale: optimistic.fontScale,
    };
    saveLocalSettings(optimisticSettings);
    saveLocalReadingPrefs(optimistic);
    set({ uiPrefs: optimistic, settings: optimisticSettings });
    if (optimistic.uiLanguage !== previous.uiLanguage) {
      setI18nLanguage(optimistic.uiLanguage);
      applyLocaleToDocument();
    }
    const api = window.piDesktop?.prefs?.ui;
    if (!api?.set) return optimistic;
    try {
      const saved = await api.set(safePatch as Partial<UiPrefs>);
      const next = saved && typeof saved === "object" ? normalizeUiPrefs(saved) : optimistic;
      const nextSettings: AppSettings = {
        ...get().settings,
        notifications: next.notifications,
        reducedMotion: next.reducedMotion,
        fontScale: next.fontScale,
      };
      saveLocalSettings(nextSettings);
      saveLocalReadingPrefs(next);
      set({ uiPrefs: next, settings: nextSettings });
      if (next.uiLanguage !== getI18nLanguage()) {
        setI18nLanguage(next.uiLanguage);
        applyLocaleToDocument();
      }
      return next;
    } catch (error) {
      set({ uiPrefs: previous, settings: previousSettings });
      saveLocalSettings(previousSettings);
      saveLocalReadingPrefs(previous);
      if (previous.uiLanguage !== getI18nLanguage()) {
        setI18nLanguage(previous.uiLanguage);
        applyLocaleToDocument();
      }
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to save UI preferences: ${message}`, "error");
      return null;
    }
  },

  refreshThemes: async () => {
    const api = window.piDesktop?.themes;
    if (!api?.list) return null;
    try {
      const result = await api.list();
      const themes = Array.isArray(result?.themes) ? result.themes : [];
      const activeThemeId = typeof result?.activeThemeId === "string" ? result.activeThemeId : "nocturne";
      set({ themes, activeThemeId });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to load themes: ${message}`, "error");
      return null;
    }
  },

  setActiveTheme: async (themeId) => {
    const api = window.piDesktop?.themes;
    if (!api?.setActive) return false;
    try {
      const result = await api.setActive(themeId);
      const themes = Array.isArray(result?.themes) ? result.themes : get().themes;
      const activeThemeId = typeof result?.activeThemeId === "string" ? result.activeThemeId : themeId;
      set({ themes, activeThemeId });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to activate theme: ${message}`, "error");
      return false;
    }
  },

  saveTheme: async (input) => {
    const api = window.piDesktop?.themes;
    if (!api?.save) return null;
    try {
      const result = await api.save(input);
      const themes = Array.isArray(result?.themes) ? result.themes : get().themes;
      const activeThemeId = typeof result?.activeThemeId === "string" ? result.activeThemeId : get().activeThemeId;
      set({ themes, activeThemeId });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to save theme: ${message}`, "error");
      return null;
    }
  },

  deleteTheme: async (themeId) => {
    const api = window.piDesktop?.themes;
    if (!api?.delete) return null;
    try {
      const result = await api.delete(themeId);
      const themes = Array.isArray(result?.themes) ? result.themes : get().themes;
      const activeThemeId = typeof result?.activeThemeId === "string" ? result.activeThemeId : get().activeThemeId;
      set({ themes, activeThemeId });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to delete theme: ${message}`, "error");
      return null;
    }
  },

  refreshLocales: async () => {
    const api = window.piDesktop?.i18n;
    if (!api?.list) return null;
    try {
      const result = await api.list();
      const custom = Array.isArray(result?.custom) ? result.custom : [];
      setCustomLocalePacks(custom);
      set({ customLocales: custom });
      const language = get().uiPrefs.uiLanguage;
      setI18nLanguage(language);
      applyLocaleToDocument();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to load locale packs: ${message}`, "error");
      return null;
    }
  },

  saveLocalePack: async (input) => {
    const api = window.piDesktop?.i18n;
    if (!api?.save) return null;
    try {
      const result = await api.save(input);
      const custom = Array.isArray(result?.custom) ? result.custom : get().customLocales;
      setCustomLocalePacks(custom);
      set({ customLocales: custom });
      setI18nLanguage(get().uiPrefs.uiLanguage);
      applyLocaleToDocument();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to save locale pack: ${message}`, "error");
      return null;
    }
  },

  deleteLocalePack: async (id) => {
    const api = window.piDesktop?.i18n;
    if (!api?.delete) return null;
    try {
      const result = await api.delete(id);
      const custom = Array.isArray(result?.custom) ? result.custom : get().customLocales;
      setCustomLocalePacks(custom);
      set({ customLocales: custom });
      if (get().uiPrefs.uiLanguage === id) {
        await get().updateUiPrefs({ uiLanguage: "en" });
      } else {
        setI18nLanguage(get().uiPrefs.uiLanguage);
        applyLocaleToDocument();
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to delete locale pack: ${message}`, "error");
      return null;
    }
  },

  importLocalePack: async (payload) => {
    const api = window.piDesktop?.i18n;
    if (!api?.import) return null;
    try {
      const result = await api.import(payload);
      const custom = Array.isArray(result?.custom) ? result.custom : get().customLocales;
      setCustomLocalePacks(custom);
      set({ customLocales: custom });
      setI18nLanguage(get().uiPrefs.uiLanguage);
      applyLocaleToDocument();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to import locale packs: ${message}`, "error");
      return null;
    }
  },

  exportLocalePack: async (payload) => {
    const api = window.piDesktop?.i18n;
    if (!api?.export) return null;
    try {
      return await api.export(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Failed to export locale packs: ${message}`, "error");
      return null;
    }
  },

  refreshPlugins: async () => {
    const api = window.piDesktop?.plugins;
    if (!api?.list) return null;
    try {
      const result = await api.list();
      const plugins = Array.isArray(result?.plugins) ? result.plugins : [];
      const enabledPlugins = Array.isArray(result?.enabled) ? result.enabled : [];
      set({ plugins, enabledPlugins, pluginError: null });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ pluginError: message });
      get().pushToast(`Failed to load plugins: ${message}`, "error");
      return null;
    }
  },

  getPlugin: async (id) => {
    const api = window.piDesktop?.plugins;
    if (!api?.get) {
      const message = "Plugin file contents are unavailable in this build.";
      set({ pluginError: message });
      return null;
    }
    try {
      const result = await api.get(id);
      if (!result) {
        set({ pluginError: `Plugin "${id}" was not found on disk.` });
        return null;
      }
      set({ pluginError: null });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ pluginError: message });
      return null;
    }
  },

  savePlugin: async (input) => {
    const api = window.piDesktop?.plugins;
    if (!api?.save) return null;
    try {
      set({ pluginError: null });
      const result = await api.save(input);
      const plugins = Array.isArray(result?.plugins) ? result.plugins : get().plugins;
      const enabledPlugins = Array.isArray(result?.enabled) ? result.enabled : get().enabledPlugins;
      set({ plugins, enabledPlugins, pluginError: null });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ pluginError: message });
      // The Plugins editor handles the explicit code-entry confirmation retry
      // inline; do not flash a failure toast before the user has confirmed.
      const needsCodeConfirmation =
        /runs local extension code inside the Pi runtime/i.test(message) &&
        /requires explicit confirmation/i.test(message) &&
        /confirmExtension:\s*true/i.test(message);
      if (!needsCodeConfirmation) get().pushToast(`Failed to save plugin: ${message}`, "error");
      return null;
    }
  },

  deletePlugin: async (id) => {
    const api = window.piDesktop?.plugins;
    if (!api?.delete) return null;
    try {
      set({ pluginError: null });
      const result = await api.delete(id);
      const plugins = Array.isArray(result?.plugins) ? result.plugins : get().plugins;
      const enabledPlugins = Array.isArray(result?.enabled) ? result.enabled : get().enabledPlugins;
      set({ plugins, enabledPlugins, pluginError: null });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ pluginError: message });
      get().pushToast(`Failed to delete plugin: ${message}`, "error");
      return null;
    }
  },

  setPluginEnabled: async (id, enabled, confirmExtension) => {
    const api = window.piDesktop?.plugins;
    if (!api?.setEnabled) return null;
    try {
      set({ pluginError: null });
      const result = await api.setEnabled({ id, enabled, ...(confirmExtension ? { confirmExtension: true } : {}) });
      const plugins = Array.isArray(result?.plugins) ? result.plugins : get().plugins;
      const enabledPlugins = Array.isArray(result?.enabled) ? result.enabled : get().enabledPlugins;
      set({ plugins, enabledPlugins, pluginError: null });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ pluginError: message });
      get().pushToast(`Failed to ${enabled ? "enable" : "disable"} plugin: ${message}`, "error");
      return null;
    }
  },

  importPlugins: async (payload) => {
    const api = window.piDesktop?.plugins;
    if (!api?.import) return null;
    try {
      set({ pluginError: null });
      const result = await api.import(payload);
      const plugins = Array.isArray(result?.plugins) ? result.plugins : get().plugins;
      const enabledPlugins = Array.isArray(result?.enabled) ? result.enabled : get().enabledPlugins;
      set({ plugins, enabledPlugins, pluginError: null });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ pluginError: message });
      get().pushToast(`Failed to import plugins: ${message}`, "error");
      return null;
    }
  },

  exportPlugins: async (payload) => {
    const api = window.piDesktop?.plugins;
    if (!api?.export) return null;
    try {
      set({ pluginError: null });
      return await api.export(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ pluginError: message });
      get().pushToast(`Failed to export plugins: ${message}`, "error");
      return null;
    }
  },

  loadPluginTemplates: async () => {
    const api = window.piDesktop?.plugins;
    if (!api?.templates) return null;
    try {
      const result = await api.templates();
      const pluginTemplates = Array.isArray(result?.templates) ? result.templates : [];
      set({ pluginTemplates });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ pluginError: message });
      get().pushToast(`Failed to load plugin templates: ${message}`, "error");
      return null;
    }
  },

  refreshRemote: async (silent = false) => {
    const api = window.piDesktop?.remote;
    if (!api?.status) return null;
    try {
      const status = await api.status();
      let config = get().remoteConfig;
      if (api.getConfig) {
        try {
          config = await api.getConfig();
        } catch {
          // Keep the previous config snapshot on a transient read failure.
        }
      }
      set({
        remoteStatus: status || null,
        remoteConfig: config || null,
        remoteVault: status?.vault || get().remoteVault,
        remoteAdapters: Array.isArray(status?.adapters) ? status.adapters : get().remoteAdapters,
        remoteError: null,
      });
      return status || null;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      if (!silent) get().pushToast(`Failed to load Remote Access status: ${message}`, "error");
      return null;
    }
  },

  loadRemoteConfig: async () => {
    const api = window.piDesktop?.remote;
    if (!api?.getConfig) return null;
    try {
      const config = await api.getConfig();
      set({ remoteConfig: config || null, remoteError: null });
      return config || null;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Failed to load Remote Access settings: ${message}`, "error");
      return null;
    }
  },

  updateRemoteConfig: async (patch) => {
    const api = window.piDesktop?.remote;
    if (!api?.setConfig) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.setConfig(patch);
      if (!result?.ok) {
        const message = result?.error || result?.errorCode || "Remote Access settings were rejected";
        set({ remoteError: message });
        get().pushToast(`Remote Access settings failed: ${message}`, "error");
        return false;
      }
      set({
        remoteConfig: result.config || get().remoteConfig,
        remoteStatus: result.status || get().remoteStatus,
        remoteVault: result.status?.vault || get().remoteVault,
        remoteError: null,
      });
      get().pushToast("Remote Access settings saved", "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Remote Access settings failed: ${message}`, "error");
      return false;
    }
  },

  createRemotePairingCode: async (platform, ttlMs) => {
    const api = window.piDesktop?.remote;
    if (!api?.createPairingCode) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return null;
    }
    try {
      const result = await api.createPairingCode({ platform, ...(ttlMs !== undefined ? { ttlMs } : {}) });
      if (!result?.ok || !result.code) {
        const message = result?.error || result?.errorCode || "Pairing code could not be created";
        set({ remoteError: message });
        get().pushToast(`Pairing code failed: ${message}`, "error");
        return result || null;
      }
      get().pushToast(`Pairing code created for ${platform} (expires in ${Math.round((result.ttlMs || 0) / 60000) || 10} min)`, "info");
      void get().refreshRemote(true);
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Pairing code failed: ${message}`, "error");
      return null;
    }
  },

  revokeRemoteDevice: async (deviceId) => {
    const api = window.piDesktop?.remote;
    if (!api?.revokeDevice) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.revokeDevice(deviceId);
      if (!result?.ok) {
        const message = result?.error || result?.errorCode || "Device could not be revoked";
        set({ remoteError: message });
        get().pushToast(`Revoke failed: ${message}`, "error");
        return false;
      }
      set({
        remoteStatus: result.status || get().remoteStatus,
        remoteVault: result.status?.vault || get().remoteVault,
        remoteError: null,
      });
      get().pushToast("Remote device revoked", "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Revoke failed: ${message}`, "error");
      return false;
    }
  },

  loadRemoteAudit: async (query) => {
    const api = window.piDesktop?.remote;
    if (!api?.listAudit) return null;
    try {
      const result = await api.listAudit(query || {});
      set({ remoteAudit: result || { entries: [], nextBefore: null, hasMore: false }, remoteError: null });
      return result || null;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Failed to load Remote Access audit: ${message}`, "error");
      return null;
    }
  },

  loadMoreRemoteAudit: async (query) => {
    const api = window.piDesktop?.remote;
    if (!api?.listAudit) return null;
    const current = get().remoteAudit;
    if (!current || !current.hasMore || !current.nextBefore) return current || { entries: [], nextBefore: null, hasMore: false };
    try {
      const result = await api.listAudit({ ...(query || {}), before: current.nextBefore });
      const seen = new Set(current.entries.map((entry) => entry.id));
      const merged = [
        ...current.entries,
        ...((result?.entries || []).filter((entry) => !seen.has(entry.id))),
      ];
      const next: RemoteAuditQueryResult = {
        entries: merged,
        nextBefore: result?.nextBefore ?? null,
        hasMore: Boolean(result?.hasMore),
      };
      set({ remoteAudit: next, remoteError: null });
      return next;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Failed to load more Remote Access audit: ${message}`, "error");
      return null;
    }
  },

  refreshRemoteAdapters: async (silent = false) => {
    const api = window.piDesktop?.remote?.adapters;
    if (!api?.list) return null;
    try {
      const result = await api.list();
      const adapters = Array.isArray(result?.adapters) ? result.adapters : [];
      set({ remoteAdapters: adapters, remoteError: null });
      return adapters;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      if (!silent) get().pushToast(`Failed to load Remote adapters: ${message}`, "error");
      return null;
    }
  },

  updateRemoteAdapterConfig: async (platform, config) => {
    const api = window.piDesktop?.remote?.adapters;
    if (!api?.updateConfig) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.updateConfig(platform, config);
      if (!result?.ok) {
        const message = result?.error || result?.errorCode || "Adapter settings were rejected";
        set({ remoteError: message });
        get().pushToast(`Adapter settings failed: ${message}`, "error");
        return false;
      }
      set({
        remoteConfig: result.config || get().remoteConfig,
        remoteStatus: result.status || get().remoteStatus,
        remoteVault: result.status?.vault || get().remoteVault,
        remoteAdapters: Array.isArray(result.status?.adapters) ? result.status!.adapters : get().remoteAdapters,
        remoteError: null,
      });
      get().pushToast("Adapter settings saved", "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Adapter settings failed: ${message}`, "error");
      return false;
    }
  },

  setRemoteAdapterSecret: async (platform, key, value) => {
    const api = window.piDesktop?.remote?.adapters;
    if (!api?.setSecret) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.setSecret(platform, key, value);
      if (!result?.ok) {
        const message = result?.error || result?.errorCode || "Secret could not be stored";
        set({ remoteError: message });
        get().pushToast(`Secret failed: ${message}`, "error");
        return false;
      }
      set({
        remoteStatus: result.status || get().remoteStatus,
        remoteVault: result.status?.vault || get().remoteVault,
        remoteAdapters: Array.isArray(result.status?.adapters) ? result.status!.adapters : get().remoteAdapters,
        remoteError: null,
      });
      get().pushToast(`Secret stored for ${platform}`, "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Secret failed: ${message}`, "error");
      return false;
    }
  },

  clearRemoteAdapterSecret: async (platform, key) => {
    const api = window.piDesktop?.remote?.adapters;
    if (!api?.clearSecret) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.clearSecret(platform, key);
      if (!result?.ok) {
        const message = result?.error || result?.errorCode || "Secret could not be cleared";
        set({ remoteError: message });
        get().pushToast(`Clear secret failed: ${message}`, "error");
        return false;
      }
      set({
        remoteStatus: result.status || get().remoteStatus,
        remoteVault: result.status?.vault || get().remoteVault,
        remoteAdapters: Array.isArray(result.status?.adapters) ? result.status!.adapters : get().remoteAdapters,
        remoteError: null,
      });
      get().pushToast(result.cleared ? `Secret cleared for ${platform}` : "No stored secret to clear", "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Clear secret failed: ${message}`, "error");
      return false;
    }
  },

  startRemoteAdapter: async (platform) => {
    const api = window.piDesktop?.remote?.adapters;
    if (!api?.start) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.start(platform);
      if (result?.adapter || result?.status) {
        set({
          remoteStatus: result.status || get().remoteStatus,
          remoteVault: result.status?.vault || get().remoteVault,
          remoteAdapters: Array.isArray(result.status?.adapters) ? result.status!.adapters : get().remoteAdapters,
        });
      }
      if (!result?.ok) {
        const message = result?.error || result?.errorCode || "Adapter could not start";
        set({ remoteError: message });
        get().pushToast(`Adapter start failed: ${message}`, "error");
        return false;
      }
      set({ remoteError: null });
      get().pushToast("Remote adapter started", "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Adapter start failed: ${message}`, "error");
      return false;
    }
  },

  stopRemoteAdapter: async (platform) => {
    const api = window.piDesktop?.remote?.adapters;
    if (!api?.stop) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.stop(platform);
      if (result?.adapter || result?.status) {
        set({
          remoteStatus: result.status || get().remoteStatus,
          remoteVault: result.status?.vault || get().remoteVault,
          remoteAdapters: Array.isArray(result.status?.adapters) ? result.status!.adapters : get().remoteAdapters,
        });
      }
      if (!result?.ok) {
        const message = result?.error || result?.errorCode || "Adapter could not stop";
        set({ remoteError: message });
        get().pushToast(`Adapter stop failed: ${message}`, "error");
        return false;
      }
      set({ remoteError: null });
      get().pushToast("Remote adapter stopped", "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Adapter stop failed: ${message}`, "error");
      return false;
    }
  },

  testRemoteAdapter: async (platform) => {
    const api = window.piDesktop?.remote?.adapters;
    if (!api?.test) {
      get().pushToast("Remote Access is unavailable in this build", "error");
      return false;
    }
    try {
      const result = await api.test(platform);
      if (result?.adapter || result?.status) {
        set({
          remoteStatus: result.status || get().remoteStatus,
          remoteVault: result.status?.vault || get().remoteVault,
          remoteAdapters: Array.isArray(result.status?.adapters) ? result.status!.adapters : get().remoteAdapters,
        });
      }
      if (!result?.ok) {
        const message = result?.error || result?.errorCode || "Adapter test failed";
        set({ remoteError: message });
        get().pushToast(`Adapter test failed: ${message}`, "error");
        return false;
      }
      set({ remoteError: null });
      get().pushToast(result?.detail || "Remote adapter test passed", "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ remoteError: message });
      get().pushToast(`Adapter test failed: ${message}`, "error");
      return false;
    }
  },

  loadInbox: async (filters = { archived: "all" }) => {
    const api = window.piDesktop?.inbox;
    if (!api?.list) return null;
    set({ inboxLoading: true, inboxError: null });
    try {
      const result = await api.list(filters);
      const items = Array.isArray(result?.items) ? result.items : [];
      const counts = result?.counts || get().inboxCounts;
      set({ inbox: items, inboxCounts: counts, inboxLoading: false, inboxError: null });
      return { items, counts };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ inboxLoading: false, inboxError: message });
      return null;
    }
  },

  addInboxItem: async (input) => {
    const api = window.piDesktop?.inbox;
    if (!api?.add) return null;
    try {
      const item = await api.add(input);
      await get().loadInbox();
      return item;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Could not save to Inbox: ${message}`, "error");
      return null;
    }
  },

  updateInboxItem: async (id, patch) => {
    const api = window.piDesktop?.inbox;
    if (!api?.update) return null;
    try {
      const item = await api.update(id, patch);
      await get().loadInbox();
      return item;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Could not update Inbox: ${message}`, "error");
      return null;
    }
  },

  toggleInboxItem: async (id, done) => {
    const api = window.piDesktop?.inbox;
    if (!api?.toggle) return null;
    try {
      const item = await api.toggle(id, done);
      await get().loadInbox();
      return item;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Could not update Inbox: ${message}`, "error");
      return null;
    }
  },

  archiveInboxItem: async (id, archived = true) => {
    const api = window.piDesktop?.inbox;
    if (!api?.archive) return null;
    try {
      const item = await api.archive(id, archived);
      await get().loadInbox();
      return item;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Could not archive Inbox item: ${message}`, "error");
      return null;
    }
  },

  deleteInboxItem: async (id) => {
    const api = window.piDesktop?.inbox;
    if (!api?.delete) return false;
    try {
      const result = await api.delete(id);
      await get().loadInbox();
      return Boolean(result?.removed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Could not delete Inbox item: ${message}`, "error");
      return false;
    }
  },

  clearArchivedInbox: async () => {
    const api = window.piDesktop?.inbox;
    if (!api?.clearArchived) return 0;
    try {
      const result = await api.clearArchived();
      await get().loadInbox();
      return Number(result?.removed) || 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Could not clear archived Inbox items: ${message}`, "error");
      return 0;
    }
  },

  loadFocus: async () => {
    const api = window.piDesktop?.focus;
    if (!api?.get) return null;
    set({ focusLoading: true, focusError: null });
    try {
      const result = await api.get();
      const patch = focusSnapshotPatch(result);
      const finalized = result?.finalized;
      if (finalized && finalized.phase === "focus" && finalized.completed) {
        set({
          ...patch,
          focusOffer: {
            label: finalized.label,
            breakMinutes: Number(result.breakMinutes) || 5,
            completed: true,
          },
        });
      } else {
        set(patch);
      }
      if (get().focusActive && !get().focusActive!.paused) startFocusTicker();
      else stopFocusTicker();
      if (finalized && finalized.phase === "focus") {
        get().pushToast(finalized.completed ? "Focus session complete" : "Focus session stopped", "info");
        if (finalized.completed && get().uiPrefs.notifications && get().settings.notifications) {
          const label = finalized.label;
          void window.piDesktop.notify?.("Pi Nook · Focus", label ? `${label} — focus session complete` : "Focus session complete").catch(() => undefined);
        }
      }
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ focusLoading: false, focusError: message });
      return null;
    }
  },

  loadFocusHistory: async () => {
    const api = window.piDesktop?.focus;
    if (!api?.history) return null;
    try {
      const result = await api.history({ limit: 200 });
      const entries = Array.isArray(result?.entries) ? result.entries : [];
      set({
        focusHistory: entries,
        ...(result?.stats ? { focusStats: { ...result.stats } } : {}),
      });
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      get().pushToast(`Could not load focus history: ${message}`, "error");
      return null;
    }
  },

  startFocusSession: async (input = {}) => {
    const api = window.piDesktop?.focus;
    if (!api?.start) return null;
    try {
      const result = await api.start(input);
      set({ ...focusSnapshotPatch(result), focusOffer: null });
      if (get().focusActive && !get().focusActive!.paused) startFocusTicker();
      get().pushToast("Focus session started", "info");
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ focusError: message });
      get().pushToast(`Could not start focus session: ${message}`, "error");
      return null;
    }
  },

  pauseFocusSession: async () => {
    const api = window.piDesktop?.focus;
    if (!api?.pause) return null;
    try {
      const result = await api.pause();
      set(focusSnapshotPatch(result));
      stopFocusTicker();
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      get().pushToast(`Could not pause focus session: ${message}`, "error");
      return null;
    }
  },

  resumeFocusSession: async () => {
    const api = window.piDesktop?.focus;
    if (!api?.resume) return null;
    try {
      const result = await api.resume();
      set(focusSnapshotPatch(result));
      if (get().focusActive) startFocusTicker();
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      get().pushToast(`Could not resume focus session: ${message}`, "error");
      return null;
    }
  },

  finishFocusSession: async (input = {}) => {
    const api = window.piDesktop?.focus;
    if (!api?.finish) return null;
    try {
      const result = await api.finish(input);
      const patch = focusSnapshotPatch(result);
      const finalized = result?.finalized;
      if (finalized && finalized.phase === "focus" && result.completed) {
        set({
          ...patch,
          focusOffer: {
            label: finalized.label,
            breakMinutes: Number(result.breakMinutes) || 5,
            completed: true,
          },
        });
        get().pushToast("Focus session complete", "info");
        if (get().uiPrefs.notifications && get().settings.notifications) {
          const label = finalized.label;
          void window.piDesktop.notify?.("Pi Nook · Focus", label ? `${label} — focus session complete` : "Focus session complete").catch(() => undefined);
        }
      } else if (finalized) {
        set({ ...patch, focusOffer: null });
        get().pushToast(finalized.phase === "focus" ? "Focus session stopped" : "Break complete", "info");
      } else {
        set(patch);
      }
      if (get().focusActive && !get().focusActive!.paused) startFocusTicker();
      else stopFocusTicker();
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      get().pushToast(`Could not finish focus session: ${message}`, "error");
      return null;
    }
  },

  stopFocusSession: async () => {
    const api = window.piDesktop?.focus;
    if (!api?.stop) return null;
    try {
      const result = await api.stop();
      set({ ...focusSnapshotPatch(result), focusOffer: null });
      stopFocusTicker();
      if (result?.finalized) get().pushToast("Focus session stopped", "info");
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      get().pushToast(`Could not stop focus session: ${message}`, "error");
      return null;
    }
  },

  startFocusBreak: async (input = {}) => {
    const api = window.piDesktop?.focus;
    if (!api?.startBreak) return null;
    try {
      const result = await api.startBreak(input);
      set({ ...focusSnapshotPatch(result), focusOffer: null });
      if (get().focusActive) startFocusTicker();
      get().pushToast("Break started", "info");
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      get().pushToast(`Could not start break: ${message}`, "error");
      return null;
    }
  },

  skipFocusBreak: async () => {
    const api = window.piDesktop?.focus;
    if (!api?.skipBreak) return null;
    try {
      const result = await api.skipBreak();
      set({ ...focusSnapshotPatch(result), focusOffer: null });
      if (!get().focusActive) stopFocusTicker();
      get().pushToast("Break skipped", "info");
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      get().pushToast(`Could not skip break: ${message}`, "error");
      return null;
    }
  },

  clearFocusHistory: async () => {
    const api = window.piDesktop?.focus;
    if (!api?.clearHistory) return false;
    try {
      const result = await api.clearHistory();
      set(focusSnapshotPatch(result));
      get().pushToast("Focus history cleared", "info");
      return true;
    } catch (error) {
      const message = ipcErrorText(error);
      get().pushToast(`Could not clear focus history: ${message}`, "error");
      return false;
    }
  },

  loadRoutines: async () => {
    const api = window.piDesktop?.routines;
    if (!api?.list) return null;
    set({ routinesStatus: { ...get().routinesStatus, loading: true, error: null } });
    try {
      const result = await api.list();
      const routines = Array.isArray(result?.routines) ? result.routines : [];
      set({
        routines,
        routinesStatus: {
          loaded: true,
          loading: false,
          schedulerRunning: Boolean(result?.schedulerRunning),
          maxRoutines: Number(result?.maxRoutines) || 50,
          error: null,
        },
      });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ routinesStatus: { ...get().routinesStatus, loading: false, error: message } });
      return null;
    }
  },

  loadRoutinesHistory: async (query = {}) => {
    const api = window.piDesktop?.routines;
    if (!api?.history) return null;
    try {
      const result = await api.history(query);
      set({ routinesHistory: Array.isArray(result?.entries) ? result.entries : [] });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Could not load routine history: ${message}`, "error");
      return null;
    }
  },

  saveRoutine: async (input) => {
    const api = window.piDesktop?.routines;
    if (!api) return null;
    try {
      const { id, ...patch } = input;
      const routine = id ? await api.update(id, patch as RoutineUpdateInput) : await api.create(patch as RoutineInput);
      await get().loadRoutines();
      set({ routinesStatus: { ...get().routinesStatus, error: null } });
      return routine;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ routinesStatus: { ...get().routinesStatus, error: message } });
      get().pushToast(`Could not save routine: ${message}`, "error");
      return null;
    }
  },

  deleteRoutine: async (id) => {
    const api = window.piDesktop?.routines;
    if (!api?.delete) return false;
    try {
      const result = await api.delete(id);
      await get().loadRoutines();
      return Boolean(result?.deleted);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ routinesStatus: { ...get().routinesStatus, error: message } });
      get().pushToast(`Could not delete routine: ${message}`, "error");
      return false;
    }
  },

  setRoutineEnabled: async (id, enabled, confirm = false) => {
    const api = window.piDesktop?.routines;
    if (!api) return null;
    try {
      const routine = enabled ? await api.enable(id, confirm === true) : await api.disable(id);
      await get().loadRoutines();
      set({ routinesStatus: { ...get().routinesStatus, error: null } });
      return routine;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ routinesStatus: { ...get().routinesStatus, error: message } });
      get().pushToast(`Could not ${enabled ? "enable" : "disable"} routine: ${message}`, "error");
      return null;
    }
  },

  runRoutineNow: async (id) => {
    const api = window.piDesktop?.routines;
    if (!api?.run) return null;
    try {
      const result = await api.run(id);
      await Promise.all([get().loadRoutines(), get().loadRoutinesHistory()]);
      if (result?.status === "ok") {
        get().pushToast(`Routine run finished: ${result.routineName || id}`, "info");
      } else {
        const detail = result?.error || result?.errorCode || result?.status || "failed";
        get().pushToast(
          `Routine run ${result?.status || "failed"}: ${result?.routineName || id} (${detail})`,
          result?.status === "skipped" ? "warning" : "error",
        );
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Could not run routine: ${message}`, "error");
      return null;
    }
  },

  loadVault: async () => {
    const api = window.piDesktop?.vault;
    if (!api?.status) return;
    set({ vaultLoading: true, vaultError: null });
    try {
      const status = await api.status();
      const list = await Promise.resolve(api.list?.()).catch(() => null);
      set({
        vaultStatus: list?.status || status || null,
        vaultSecrets: Array.isArray(list?.secrets) ? list.secrets : [],
        vaultLoading: false,
        vaultError: list && list.ok === false ? list.error || "Secrets vault is unavailable" : null,
      });
    } catch (error) {
      set({ vaultLoading: false, vaultError: ipcErrorText(error) });
    }
  },

  saveVaultSecret: async (input) => {
    const api = window.piDesktop?.vault;
    if (!api?.set) return { ok: false, errorCode: "VAULT_UNAVAILABLE", error: "Secrets vault is unavailable in this build." };
    set({ vaultSaving: true, vaultError: null });
    try {
      const result = await api.set(input);
      if (result?.ok && result.secret) {
        set((state) => ({
          vaultSaving: false,
          vaultError: null,
          ...(result.status ? { vaultStatus: result.status } : {}),
          vaultSecrets: [...state.vaultSecrets.filter((item) => item.id !== result.secret!.id), result.secret!].sort((a, b) => a.name.localeCompare(b.name)),
        }));
      } else {
        set({ vaultSaving: false, vaultError: result?.error || "Could not save secret" });
      }
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ vaultSaving: false, vaultError: message });
      return { ok: false, errorCode: "VAULT_ERROR", error: message };
    }
  },

  deleteVaultSecret: async (id) => {
    const api = window.piDesktop?.vault;
    if (!api?.delete) return { ok: false, errorCode: "VAULT_UNAVAILABLE", error: "Secrets vault is unavailable in this build." };
    set({ vaultSaving: true, vaultError: null });
    try {
      const result = await api.delete(id);
      if (result?.ok) {
        set((state) => ({
          vaultSaving: false,
          vaultError: null,
          ...(result.status ? { vaultStatus: result.status } : {}),
          vaultSecrets: result.deleted ? state.vaultSecrets.filter((item) => item.id !== id) : state.vaultSecrets,
        }));
      } else {
        set({ vaultSaving: false, vaultError: result?.error || "Could not delete secret" });
      }
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ vaultSaving: false, vaultError: message });
      return { ok: false, errorCode: "VAULT_ERROR", error: message };
    }
  },

  loadAccessVault: async () => {
    const api = window.piDesktop?.accessVault;
    if (!api?.status) return;
    set({ accessVaultLoading: true, accessVaultError: null });
    try {
      const status = await api.status();
      const list = await Promise.resolve(api.list?.()).catch(() => null);
      set({
        accessVaultStatus: list?.status || status || null,
        accessConnections: Array.isArray(list?.connections) ? list.connections : [],
        accessVaultLoading: false,
        accessVaultError: list && list.ok === false ? list.error || "Access vault is unavailable" : null,
      });
    } catch (error) {
      set({ accessVaultLoading: false, accessVaultError: ipcErrorText(error) });
    }
  },

  saveAccessConnection: async (input) => {
    const api = window.piDesktop?.accessVault;
    if (!api?.save) return { ok: false, errorCode: "VAULT_UNAVAILABLE", error: "Access vault is unavailable in this build." };
    set({ accessVaultSaving: true, accessVaultError: null });
    try {
      const result = await api.save(input);
      if (result?.ok && result.connection) {
        set((state) => ({
          accessVaultSaving: false,
          accessVaultError: null,
          ...(result.status ? { accessVaultStatus: result.status } : {}),
          accessConnections: [...state.accessConnections.filter((item) => item.id !== result.connection!.id), result.connection!].sort(
            (a, b) => a.label.localeCompare(b.label) || a.host.localeCompare(b.host) || a.id.localeCompare(b.id),
          ),
        }));
      } else {
        set({ accessVaultSaving: false, accessVaultError: result?.error || "Could not save connection" });
      }
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ accessVaultSaving: false, accessVaultError: message });
      return { ok: false, errorCode: "VAULT_ERROR", error: message };
    }
  },

  deleteAccessConnection: async (id) => {
    const api = window.piDesktop?.accessVault;
    if (!api?.delete) return { ok: false, errorCode: "VAULT_UNAVAILABLE", error: "Access vault is unavailable in this build." };
    set({ accessVaultSaving: true, accessVaultError: null });
    try {
      const result = await api.delete(id);
      if (result?.ok) {
        set((state) => ({
          accessVaultSaving: false,
          accessVaultError: null,
          ...(result.status ? { accessVaultStatus: result.status } : {}),
          accessConnections: result.deleted ? state.accessConnections.filter((item) => item.id !== id) : state.accessConnections,
        }));
      } else {
        set({ accessVaultSaving: false, accessVaultError: result?.error || "Could not delete connection" });
      }
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ accessVaultSaving: false, accessVaultError: message });
      return { ok: false, errorCode: "VAULT_ERROR", error: message };
    }
  },

  exportBackup: async (options) => {
    const api = window.piDesktop?.backup;
    if (!api?.export) return { ok: false, errorCode: "EINVAL", error: "Backup backend is unavailable in this build." };
    set({ backupBusy: true, backupError: null });
    try {
      const result = await api.export(options);
      if (!result?.ok) set({ backupBusy: false, backupError: result?.error || "Could not export backup" });
      else set({ backupBusy: false, backupError: null });
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ backupBusy: false, backupError: message });
      return { ok: false, errorCode: "EIO", error: message };
    }
  },

  previewBackup: async (options) => {
    const api = window.piDesktop?.backup;
    if (!api?.preview) return { ok: false, errorCode: "EINVAL", error: "Backup backend is unavailable in this build." };
    const filePath = typeof options?.filePath === "string" ? options.filePath.trim() : "";
    const passphrase = typeof options?.passphrase === "string" ? options.passphrase : "";
    const requestId = ++backupPreviewRequestSeq;
    backupPreviewInFlight = true;
    set({ backupBusy: true, backupError: null, backupPreview: null, backupPreviewInput: null });
    try {
      const result = await api.preview({ filePath, passphrase });
      // A newer preview, input edit (clearBackupPreview) or profile reset superseded this request.
      if (requestId !== backupPreviewRequestSeq) return { ok: true };
      backupPreviewInFlight = false;
      if (result?.ok && result.preview) {
        set({ backupBusy: false, backupError: null, backupPreview: result.preview, backupPreviewInput: { filePath, passphrase } });
      } else {
        set({ backupBusy: false, backupError: result?.error || "Could not preview backup", backupPreview: null, backupPreviewInput: null });
      }
      return result;
    } catch (error) {
      if (requestId !== backupPreviewRequestSeq) return { ok: true };
      backupPreviewInFlight = false;
      const message = ipcErrorText(error);
      set({ backupBusy: false, backupError: message, backupPreview: null, backupPreviewInput: null });
      return { ok: false, errorCode: "EIO", error: message };
    }
  },

  importBackup: async (options) => {
    const api = window.piDesktop?.backup;
    if (!api?.import) return { ok: false, errorCode: "EINVAL", error: "Backup backend is unavailable in this build." };
    set({ backupBusy: true, backupError: null });
    try {
      const result = await api.import(options);
      if (result?.ok) {
        set({ backupBusy: false, backupError: null });
        const applied = new Set((Array.isArray(result.applied) ? result.applied : []).map((item) => item.id));
        if (applied.has("preferences")) {
          try {
            const [prefs, prefsUi] = await Promise.all([
              window.piDesktop?.prefs?.get ? Promise.resolve(window.piDesktop.prefs.get()).catch(() => null) : Promise.resolve(null),
              window.piDesktop?.prefs?.ui?.get ? Promise.resolve(window.piDesktop.prefs.ui.get()).catch(() => null) : Promise.resolve(null),
            ]);
            const patch: Partial<AppState> = {};
            if (prefs) patch.prefs = prefs;
            if (prefsUi) {
              const uiPrefs = normalizeUiPrefs(prefsUi);
              const settings = {
                ...get().settings,
                notifications: uiPrefs.notifications,
                reducedMotion: uiPrefs.reducedMotion,
                fontScale: uiPrefs.fontScale,
              };
              saveLocalSettings(settings);
              saveLocalReadingPrefs(uiPrefs);
              patch.uiPrefs = uiPrefs;
              patch.settings = settings;
            }
            if (Object.keys(patch).length > 0) set(patch);
            const language = get().uiPrefs.uiLanguage;
            if (language !== getI18nLanguage()) {
              setI18nLanguage(language);
              applyLocaleToDocument();
            }
          } catch {
            // best-effort preferences refresh after import
          }
        }
        const refreshes: Array<Promise<unknown>> = [get().loadVault(), get().loadAccessVault()];
        if (applied.has("themes") || applied.has("preferences")) refreshes.push(get().refreshThemes());
        if (applied.has("locales") || applied.has("preferences")) refreshes.push(get().refreshLocales());
        if (applied.has("inbox")) refreshes.push(get().loadInbox());
        if (applied.has("routines")) {
          refreshes.push(get().loadRoutines());
          refreshes.push(get().loadRoutinesHistory());
        }
        if (applied.has("focus")) {
          refreshes.push(get().loadFocus());
          refreshes.push(get().loadFocusHistory());
        }
        if (applied.has("router")) {
          refreshes.push(get().loadRouterConfig());
          refreshes.push(get().loadRouterUsage());
        }
        if (applied.has("plugins")) refreshes.push(get().refreshPlugins());
        await Promise.allSettled(refreshes);
      } else {
        set({ backupBusy: false, backupError: result?.error || "Could not import backup" });
      }
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ backupBusy: false, backupError: message });
      return { ok: false, errorCode: "EIO", error: message };
    }
  },

  clearBackupPreview: () => {
    backupPreviewRequestSeq += 1;
    const wasPreviewInFlight = backupPreviewInFlight;
    backupPreviewInFlight = false;
    set({
      backupPreview: null,
      backupPreviewInput: null,
      backupError: null,
      ...(wasPreviewInFlight ? { backupBusy: false } : {}),
    });
  },

  loadRouterConfig: async () => {
    const api = window.piDesktop?.router;
    if (!api?.getConfig) return null;
    set({ routerLoading: true, routerError: null });
    try {
      const config = await api.getConfig();
      set({ routerConfig: config || null, routerLoading: false, routerError: null });
      return config || null;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ routerLoading: false, routerError: message });
      return null;
    }
  },

  saveRouterConfig: async (config) => {
    const api = window.piDesktop?.router;
    if (!api?.setConfig) {
      set({ routerError: "Router backend is unavailable in this build." });
      return null;
    }
    set({ routerSaving: true, routerError: null });
    try {
      const saved = await api.setConfig(config);
      set({ routerConfig: saved, routerSaving: false, routerError: null });
      void get().loadRouterUsage();
      return saved;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ routerSaving: false, routerError: message });
      return null;
    }
  },

  loadSttStatus: async () => {
    const api = window.piDesktop?.stt;
    if (!api?.status) return null;
    set({ sttLoading: true, sttError: null });
    try {
      const status = await api.status();
      set({
        sttStatus: status || null,
        sttConfig: status?.config || get().sttConfig,
        sttLoading: false,
        sttError: null,
      });
      return status || null;
    } catch (error) {
      set({ sttLoading: false, sttError: ipcErrorText(error) });
      return null;
    }
  },

  loadSttConfig: async () => {
    const api = window.piDesktop?.stt;
    if (!api?.getConfig) return null;
    set({ sttError: null });
    try {
      const config = await api.getConfig();
      set({ sttConfig: config || null, sttError: null });
      return config || null;
    } catch (error) {
      set({ sttError: ipcErrorText(error) });
      return null;
    }
  },

  saveSttConfig: async (config) => {
    const api = window.piDesktop?.stt;
    if (!api?.setConfig) {
      set({ sttError: "Local speech-to-text backend is unavailable in this build." });
      return null;
    }
    set({ sttSaving: true, sttError: null });
    try {
      const saved = await api.setConfig(config);
      const status = await Promise.resolve(api.status?.()).catch(() => null);
      set({
        sttConfig: saved,
        sttStatus: status || (get().sttStatus ? { ...(get().sttStatus as SttStatus), config: saved } : null),
        sttSaving: false,
        sttError: null,
      });
      return saved;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ sttSaving: false, sttError: message });
      return null;
    }
  },

  downloadSttModel: async (pack) => {
    const api = window.piDesktop?.stt;
    if (!api?.downloadModel) {
      return { ok: false, code: "STT_UNAVAILABLE", error: "Local speech-to-text backend is unavailable in this build." };
    }
    set({ sttDownloading: pack, sttError: null });
    try {
      const result = await api.downloadModel({ pack });
      const status = await Promise.resolve(api.status?.()).catch(() => null);
      set({
        sttDownloading: null,
        sttStatus: status || get().sttStatus,
        sttConfig: status?.config || get().sttConfig,
        sttError: result && result.ok === false ? result.error || "Model download failed" : null,
      });
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ sttDownloading: null, sttError: message });
      return { ok: false, code: "STT_MODEL_DOWNLOAD_FAILED", error: message };
    }
  },

  installSttTinyasr: async (pack) => {
    const api = window.piDesktop?.stt;
    if (!api?.downloadModel) {
      return { ok: false, code: "STT_UNAVAILABLE", error: "Local speech-to-text backend is unavailable in this build." };
    }
    set({ sttDownloading: pack || "tinyasr", sttInstallStep: null, sttError: null });
    try {
      const result = await api.downloadModel({ installBinary: true, ...(pack ? { pack } : {}) });
      const status = await Promise.resolve(api.status?.()).catch(() => null);
      set({
        sttDownloading: null,
        sttInstallStep: null,
        sttStatus: status || get().sttStatus,
        sttConfig: status?.config || get().sttConfig,
        sttError: result && result.ok === false ? result.error || "TinyASR install failed" : null,
      });
      return result;
    } catch (error) {
      const message = ipcErrorText(error);
      set({ sttDownloading: null, sttInstallStep: null, sttError: message });
      return { ok: false, code: "STT_BINARY_DOWNLOAD_FAILED", error: message };
    }
  },

  setSttInstallStep: (step) => set({ sttInstallStep: step }),

  refreshUpdates: async () => {
    try {
      const next = await invokeUpdates("state");
      set({ updateState: next, updateActionError: null });
      return next;
    } catch (error) {
      set({ updateActionError: ipcErrorText(error) });
      return null;
    }
  },

  checkForUpdates: async () => {
    set({ updateActionError: null });
    try {
      const next = await invokeUpdates("check");
      set({ updateState: next, updateActionError: null });
      return next;
    } catch (error) {
      set({ updateActionError: ipcErrorText(error) });
      return null;
    }
  },

  downloadUpdate: async () => {
    set({ updateActionError: null });
    try {
      const next = await invokeUpdates("download");
      set({ updateState: next, updateActionError: null });
      return next;
    } catch (error) {
      set({ updateActionError: ipcErrorText(error) });
      return null;
    }
  },

  cancelUpdate: async () => {
    try {
      const next = await invokeUpdates("cancel");
      set({ updateState: next, updateActionError: null });
      return next;
    } catch (error) {
      set({ updateActionError: ipcErrorText(error) });
      return null;
    }
  },

  installUpdate: async () => {
    set({ updateActionError: null });
    try {
      const next = await invokeUpdates("install");
      set({ updateState: next, updateActionError: null });
      return next;
    } catch (error) {
      set({ updateActionError: ipcErrorText(error) });
      return null;
    }
  },

  openUpdateRelease: async () => {
    try {
      const api = window.piDesktop?.updates;
      if (!api?.openRelease) return false;
      return Boolean(await api.openRelease());
    } catch (error) {
      set({ updateActionError: ipcErrorText(error) });
      return false;
    }
  },

  applyUpdatesState: (state) => set({ updateState: state, updateActionError: null }),

  transcribeStt: async (input) => {
    const api = window.piDesktop?.stt;
    if (!api?.transcribe) {
      return { ok: false, code: "STT_UNAVAILABLE", error: "Local speech-to-text backend is unavailable in this build.", attempts: [] };
    }
    try {
      return await api.transcribe(input);
    } catch (error) {
      return { ok: false, code: "STT_FAILED", error: ipcErrorText(error), attempts: [] };
    }
  },

  loadRouterUsage: async (sessionId) => {
    const api = window.piDesktop?.router;
    if (!api?.usage) return null;
    const sid = sessionId === undefined ? get().activeSessionId : sessionId;
    try {
      const summary = await api.usage(sid ? { sessionId: sid } : {});
      set({ routerUsageSummary: summary || null });
      return summary || null;
    } catch (error) {
      set({ routerError: ipcErrorText(error) });
      return null;
    }
  },

  previewRouter: async (input) => {
    const api = window.piDesktop?.router;
    if (!api?.preview) {
      set({ routerError: "Router backend is unavailable in this build." });
      return null;
    }
    const state = get();
    const request = buildRouterPreviewRequest(state, input.prompt, { hasImages: Boolean(input.hasImages) });
    try {
      const result = await api.preview(request);
      set({ routerError: null });
      return result || null;
    } catch (error) {
      set({ routerError: ipcErrorText(error) });
      return null;
    }
  },

  recordRouterUsage: async (input) => {
    const api = window.piDesktop?.router;
    if (!api?.recordUsage) return false;
    try {
      const result = await api.recordUsage(input);
      if (result?.summary) set({ routerUsageSummary: result.summary });
      return Boolean(result?.ok);
    } catch {
      return false;
    }
  },

  resetRouterUsage: async () => {
    const api = window.piDesktop?.router;
    if (!api?.resetUsage) {
      set({ routerError: "Router backend is unavailable in this build." });
      return false;
    }
    try {
      const result = await api.resetUsage();
      if (result?.summary) set({ routerUsageSummary: result.summary });
      set({ routerError: null });
      return Boolean(result?.ok);
    } catch (error) {
      set({ routerError: ipcErrorText(error) });
      return false;
    }
  },

  setSettingsCategory: (category) => {
    const canonical = canonicalSettingsCategory(category);
    if (!canonical) return;
    saveSettingsCategory(canonical);
    set({ settingsCategory: canonical });
  },

  loadPermissions: async (silent = false) => {
    const api = window.piDesktop?.permissions;
    if (!api?.get) {
      set({ permissionsLoading: false, permissionsError: "Permissions API is unavailable in this build." });
      return null;
    }
    if (!silent) set({ permissionsLoading: true });
    try {
      const snapshot = await api.get();
      set({ permissionsSnapshot: snapshot, permissionsLoading: false, permissionsError: null });
      return snapshot;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ permissionsLoading: false, permissionsError: message });
      if (!silent) get().pushToast(`Failed to load permissions: ${message}`, "error");
      return null;
    }
  },

  savePermissions: async (config) => {
    const api = window.piDesktop?.permissions;
    if (!api?.set) {
      const message = "Permissions backend is unavailable in this build.";
      set({ permissionsError: message });
      get().pushToast(message, "error");
      return null;
    }
    try {
      const snapshot = await api.set(config);
      set({ permissionsSnapshot: snapshot, permissionsError: null });
      get().pushToast("Permission settings saved.", "info");
      return snapshot;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ permissionsError: message });
      get().pushToast(`Save failed: ${message}`, "error");
      return null;
    }
  },

  setPermissionMode: async (mode) => {
    if (mode !== "always-ask" && mode !== "smart" && mode !== "never-ask") return null;
    const api = window.piDesktop?.permissions;
    if (!api?.set) {
      const message = "Permissions backend is unavailable in this build.";
      set({ permissionsError: message });
      get().pushToast(message, "error");
      return null;
    }
    let snapshot = get().permissionsSnapshot;
    if (!snapshot?.config) {
      snapshot = (await get().loadPermissions(true)) || get().permissionsSnapshot;
    }
    if (!snapshot?.config) {
      get().pushToast("Could not switch permission mode: permissions are not loaded.", "error");
      return null;
    }
    if (snapshot.config.mode === mode) return snapshot;
    const config: PermissionsConfig = { ...snapshot.config, mode };
    try {
      const next = await api.set(config);
      set({ permissionsSnapshot: next, permissionsError: null });
      return next;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ permissionsError: message });
      get().pushToast(`Could not switch permission mode: ${message}`, "error");
      return null;
    }
  },

  resetPermissions: async () => {
    const api = window.piDesktop?.permissions;
    if (!api?.reset) {
      const message = "Permissions backend is unavailable in this build.";
      set({ permissionsError: message });
      get().pushToast(message, "error");
      return null;
    }
    try {
      const snapshot = await api.reset();
      set({ permissionsSnapshot: snapshot, permissionsError: null });
      get().pushToast("Permission settings reset to defaults.", "info");
      return snapshot;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ permissionsError: message });
      get().pushToast(`Reset failed: ${message}`, "error");
      return null;
    }
  },

  testPermissionCommand: async (command, config) => {
    const api = window.piDesktop?.permissions;
    if (!api?.test) {
      get().pushToast("Permissions backend is unavailable in this build.", "warning");
      return null;
    }
    try {
      return await api.test(command, config);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Command test failed: ${message}`, "error");
      return null;
    }
  },

  applyPermissionsSnapshot: (snapshot) => {
    if (!snapshot) return;
    set({ permissionsSnapshot: snapshot, permissionsError: null });
  },

  handlePermissionRequest: (request) => {
    if (!request?.id) return;
    const state = get();
    if (state.permissionRequests.some((item) => item.id === request.id)) return;
    const queued = state.permissionRequests.length > 0;
    set({ permissionRequests: [...state.permissionRequests, request] });
    if (queued) state.pushToast(`Permission request queued: ${request.toolName}`, "warning");
  },

  handlePermissionResolved: (event) => {
    if (!event?.id) return;
    set((state) => ({ permissionRequests: state.permissionRequests.filter((item) => item.id !== event.id) }));
  },

  respondPermission: async (response) => {
    const api = window.piDesktop?.permissions;
    if (!api?.respond) {
      get().pushToast("Permissions backend is unavailable in this build.", "error");
      return false;
    }
    try {
      const accepted = await api.respond(response);
      if (accepted) {
        set((state) => ({ permissionRequests: state.permissionRequests.filter((item) => item.id !== response.id) }));
        return true;
      }
      get().pushToast("Permission response was not accepted.", "error");
      return false;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().pushToast(`Permission response failed: ${message}`, "error");
      return false;
    }
  },

  setComposerPatch: (text) =>
    set((state) => ({ composerPatch: { text, seq: (state.composerPatch?.seq ?? 0) + 1 } })),
  attachVisualToComposer: (payload) =>
    set((state) => ({
      visualAttach: {
        name: payload.name,
        mimeType: payload.mimeType,
        dataUrl: payload.dataUrl,
        caption: payload.caption,
        seq: (state.visualAttach?.seq ?? 0) + 1,
      },
    })),
  clearVisualAttach: (seq) =>
    set((state) => (state.visualAttach && state.visualAttach.seq === seq ? { visualAttach: null } : {})),

  clearPendingEdit: () => set({ pendingEdit: null }),

  jumpToRecallResult: async (target) => {
    recallJumpSeq += 1;
    set({ recallJump: { ...target, seq: recallJumpSeq }, modal: null, modalBack: [] });
    const state = get();
    if (state.activeSessionPath === target.sessionPath) return;
    const known = state.sessions.find((session) => session.path === target.sessionPath);
    const cwd = known?.cwd || target.cwd || state.cwd;
    await state.openSession({
      path: target.sessionPath,
      cwd,
      id: known?.id || target.sessionId || undefined,
      title: known?.title || target.sessionTitle || "Recall result",
      name: known?.name ?? null,
    });
  },

  jumpToChatMessage: (key) => {
    if (!key) return;
    chatJumpSeq += 1;
    set({ chatJump: { key, seq: chatJumpSeq }, modal: null, modalBack: [] });
  },

  openRewindAtMessage: async (message) => {
    const ids = Array.isArray(message?.content)
      ? (message.content as any[])
          .filter((block) => block && block.type === "toolCall" && block.id)
          .map((block) => String(block.id))
      : [];
    if (!ids.length) {
      get().pushToast("No file checkpoint is attached to this message", "warning");
      return;
    }
    try {
      const list = await window.piDesktop.checkpoints.list({ cwd: get().cwd });
      const match = list.find((checkpoint) => checkpoint.toolCallId && ids.includes(checkpoint.toolCallId));
      if (!match) {
        get().pushToast("No file checkpoint is attached to this message", "warning");
        return;
      }
      set({ modal: { kind: "rewind", payload: { checkpointId: match.id } } });
    } catch (error) {
      get().pushToast(`Checkpoint lookup failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  restoreCheckpoint: async (checkpointId, files) => {
    try {
      const result = await window.piDesktop.checkpoints.restore({
        id: checkpointId,
        sessionId: get().activeSessionId || undefined,
        files: Array.isArray(files) && files.length ? files : undefined,
      });
      const count = result.restoredFiles.length + result.deletedFiles.length;
      const scope = result.mode === "files" && result.files?.length ? `selected file${result.files.length === 1 ? "" : "s"}` : `files`;
      get().pushToast(
        `Restored ${scope} to "${result.restored.label}" (${count} file${count === 1 ? "" : "s"}) · safety snapshot saved`,
        "info",
      );
      await get().refreshGit(true);
      return result;
    } catch (error) {
      get().pushToast(`Restore failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return null;
    }
  },

  deleteCheckpoint: async (checkpointId) => {
    try {
      const ok = await window.piDesktop.checkpoints.delete(checkpointId);
      if (ok) get().pushToast("Checkpoint deleted", "info");
      return Boolean(ok);
    } catch (error) {
      get().pushToast(`Delete checkpoint failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return false;
    }
  },

  editMessage: async (message, ordinalFromEnd) => {
    if (get().rpcStatus !== "ready") return false;
    if (!(await prepareMessageAction(get, "edit"))) return false;
    if (compactionBlocked(get)) return false;
    const raw = contentTextBlocks(message.content);
    const parsed = parsePromptAttachments(raw);
    const images = contentImages(message.content).map((image) => ({ type: "image" as const, ...image }));
    const beforeUsers = get().messages.filter((item) => item.role === "user").length;
    try {
      await rpcCommand({ type: "prompt", message: messageCommand("edit-user", ordinalFromEnd, message) });
      await get().refreshMessages();
      await get().refreshBranchState();
      const afterUsers = get().messages.filter((item) => item.role === "user").length;
      if (afterUsers >= beforeUsers) {
        get().pushToast("Could not edit that message — it may have been compacted or the run is still settling", "error");
        return false;
      }
      set({
        pendingEdit: {
          role: "user",
          ordinalFromEnd,
          text: parsed.text,
          ...(images.length > 0 ? { images } : {}),
        },
      });
      get().setComposerPatch(parsed.text);
      get().pushToast("Message restored to the composer — edit and send to continue", "info");
      return true;
    } catch (error) {
      get().pushToast(`Edit failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return false;
    }
  },

  rollbackMessage: async (message, ordinalFromEnd) => {
    if (get().rpcStatus !== "ready") return false;
    const role = message.role === "assistant" ? "assistant" : "user";
    if (!(await prepareMessageAction(get, "retract"))) return false;
    if (compactionBlocked(get)) return false;
    const command = role === "assistant" ? "rollback-assistant" : "retract-user";
    const beforeMessages = get().messages;
    const beforeUsers = beforeMessages.filter((item) => item.role === "user").length;
    const beforeCount = beforeMessages.length;
    try {
      await rpcCommand({ type: "prompt", message: messageCommand(command, ordinalFromEnd, message) });
      await get().refreshMessages();
      await get().refreshBranchState();
      const afterMessages = get().messages;
      const afterUsers = afterMessages.filter((item) => item.role === "user").length;
      const afterCount = afterMessages.length;
      if (role === "user" ? afterUsers >= beforeUsers : afterUsers >= beforeUsers && afterCount >= beforeCount) {
        get().pushToast("Could not retract that message — it may have been compacted or the run is still settling", "error");
        return false;
      }
      if (get().pendingEdit) {
        set({ pendingEdit: null });
        get().setComposerPatch("");
      }
      get().pushToast(
        role === "assistant" ? "Turn rolled back — later turns stay hidden from this branch" : "Message retracted — later turns stay hidden from this branch",
        "info",
      );
      return true;
    } catch (error) {
      get().pushToast(`Retract failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return false;
    }
  },

  retryMessage: async (message) => {
    if (get().rpcStatus !== "ready") return false;
    if (compactionBlocked(get)) return false;
    const messages = get().messages;
    const index = messages.findIndex((item) => item.key === message.key);
    if (index < 0) return false;
    let userIndex = -1;
    for (let i = index - 1; i >= 0; i--) {
      if (messages[i].role === "user") {
        userIndex = i;
        break;
      }
    }
    if (userIndex < 0) {
      get().pushToast("No previous user message to retry", "warning");
      return false;
    }
    const userMessage = messages[userIndex];
    let userOrdinalFromEnd = 0;
    for (let i = userIndex; i < messages.length; i++) {
      if (messages[i].role === "user") userOrdinalFromEnd += 1;
    }
    const raw = contentTextBlocks(userMessage.content);
    const images = contentImages(userMessage.content).map((image) => ({ type: "image" as const, ...image }));
    if (!(await prepareMessageAction(get, "retry"))) return false;
    const beforeUsers = get().messages.filter((item) => item.role === "user").length;
    try {
      await rpcCommand({ type: "prompt", message: messageCommand("retract-user", userOrdinalFromEnd, userMessage) });
      await get().refreshMessages();
      await get().refreshBranchState();
      const afterUsers = get().messages.filter((item) => item.role === "user").length;
      if (afterUsers >= beforeUsers) {
        get().pushToast("Could not retry that turn — it may have been compacted or the run is still settling", "error");
        return false;
      }
      if (get().pendingEdit) {
        set({ pendingEdit: null });
        get().setComposerPatch("");
      }
      return await get().sendPrompt(raw, images.length > 0 ? images : undefined);
    } catch (error) {
      get().pushToast(`Retry failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return false;
    }
  },

  handleRpcRecord: (record) => {
    if (!acceptRpcRecords) return;
    if (record.type !== "message_update" && record.type !== "tool_execution_update") {
      flushPendingStream();
    }
    const state = get();
    switch (record.type) {
      case "message_start": {
        const raw = record.message;
        if (!raw) return;
        if (raw.role === "assistant") {
          const message = uiMessageFromRaw(raw, "asst");
          message.content = normalizeAssistantContent(raw.content);
          message.streaming = true;
          set({ messages: [...state.messages, message] });
          return;
        }
        if (raw.role === "user") {
          const message = uiMessageFromRaw(raw, "user");
          set({ messages: [...state.messages, message] });
          return;
        }
        if (raw.role === "toolResult") {
          const message = uiMessageFromRaw(raw, "tool");
          set({ messages: upsertToolResult(state.messages, message) });
          return;
        }
        const message = uiMessageFromRaw(raw, "msg");
        set({ messages: [...state.messages, message] });
        return;
      }
      case "message_update": {
        const event = record.assistantMessageEvent;
        if (!event) return;
        pendingAssistantUpdates.push({ event, usage: record.usage });
        scheduleStreamFlush();
        return;
      }
      case "message_end": {
        const raw = record.message;
        if (!raw) return;
        const messages = [...state.messages];
        if (raw.role === "assistant") {
          let index = -1;
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i].role === "assistant" && messages[i].streaming) {
              index = i;
              break;
            }
          }
          const next = uiMessageFromRaw(raw, "asst");
          next.content = normalizeAssistantContent(raw.content);
          next.streaming = false;
          if (index >= 0) {
            next.key = messages[index].key;
            messages[index] = next;
          } else {
            messages.push(next);
          }
          set({ messages });
          void get().refreshStats();
          recordRouterUsageFromMessage(raw);
          return;
        }
        if (raw.role === "toolResult") {
          const next = uiMessageFromRaw(raw, "tool");
          const nextMessages = upsertToolResult(messages, next);
          let plan = state.planState;
          let todo = state.todoItems;
          if (raw.toolName === "todo" && Array.isArray(raw.details?.items)) {
            todo = normalizeTodoItems(raw.details.items);
          }
          if (raw.toolName === "plan" && typeof raw.details?.plan === "string") {
            plan = normalizePlanState(
              {
                plan: raw.details.plan,
                title: typeof raw.details.title === "string" ? raw.details.title : plan.title,
                updatedAt: typeof raw.details.updatedAt === "number" ? raw.details.updatedAt : plan.updatedAt,
              },
              plan,
            );
          }
          set({ messages: nextMessages, planState: plan, todoItems: todo });
          void get().refreshStats();
          return;
        }
        if (raw.role === "user") {
          const existing = messages.findIndex((m) => m.role === "user" && m.timestamp === raw.timestamp);
          if (existing >= 0) {
            const next = uiMessageFromRaw(raw, "user");
            next.key = messages[existing].key;
            messages[existing] = next;
            set({ messages });
          } else {
            messages.push(uiMessageFromRaw(raw, "user"));
            set({ messages });
          }
          void get().refreshStats();
          return;
        }
        const next = uiMessageFromRaw(raw, "msg");
        next.content = raw.content;
        set({ messages: [...messages, next] });
        void get().refreshStats();
        return;
      }
      case "tool_execution_start": {
        const id = String(record.toolCallId || "");
        if (!id) return;
        set({
          toolExec: {
            ...state.toolExec,
            [id]: {
              id,
              name: String(record.toolName || "tool"),
              args: record.args,
              status: "running",
              partialText: "",
            },
          },
        });
        return;
      }
      case "tool_execution_update": {
        if (!record.toolCallId) return;
        pendingToolExecUpdates.push(record);
        scheduleStreamFlush();
        return;
      }
      case "tool_execution_end": {
        const id = String(record.toolCallId || "");
        if (!id) return;
        const existing = state.toolExec[id] || { id, name: String(record.toolName || "tool"), args: undefined, status: "running" as const };
        const result = record.result || {};
        const resultContent = result.content;
        const resultText = contentToText(resultContent);
        const toolName = String(record.toolName || existing.name || "tool");
        const details = result.details;
        let plan = state.planState;
        let todo = state.todoItems;
        if (toolName === "todo" && Array.isArray(details?.items)) {
          todo = normalizeTodoItems(details.items);
        }
        if (toolName === "plan" && typeof details?.plan === "string") {
          plan = normalizePlanState(
            {
              plan: details.plan,
              title: typeof details.title === "string" ? details.title : plan.title,
              updatedAt: typeof details.updatedAt === "number" ? details.updatedAt : plan.updatedAt,
            },
            plan,
          );
        }
        set({
          toolExec: {
            ...state.toolExec,
            [id]: {
              ...existing,
              name: toolName,
              status: record.isError ? "error" : "done",
              resultContent,
              resultText,
              details,
              isError: Boolean(record.isError),
              durationMs: typeof record.durationMs === "number" ? record.durationMs : undefined,
            },
          },
          planState: plan,
          todoItems: todo,
        });
        void get().refreshStats();
        if (["edit", "write", "bash"].includes(toolName)) {
          if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
          gitRefreshTimer = setTimeout(() => {
            gitRefreshTimer = null;
            void get().refreshGitQuick(true);
          }, 1500);
        }
        return;
      }
      case "agent_start": {
        set((current) => ({
          busy: true,
          rpcError: null,
          runStartedAt: current.runStartedAt ?? Date.now(),
        }));
        syncActiveSessionRuntime(get());
        return;
      }
      case "agent_settled": {
        set((current) => ({
          busy: false,
          runStartedAt: null,
          messages: current.messages.map((m) => (m.role === "assistant" && m.streaming ? { ...m, streaming: false } : m)),
          toolExec: settledStoppedToolExec(current),
          // Keep steering/follow-up queues: Pi preserves them across abort, and
          // queue_update events drain entries as they are consumed.
        }));
        const settled = get();
        syncActiveSessionRuntime(settled);
        if (pendingContextReload) void get().flushContextReload();
        void get().refreshStats();
        void get().refreshSessions();
        void get().refreshGitQuick(true);
        void syncSessionAfterAgent(set, get);
        if (settled.settings.notifications && (!document.hasFocus() || document.hidden)) {
          const lastAssistant = [...settled.messages].reverse().find((m) => m.role === "assistant");
          const preview = lastAssistant ? contentTextBlocks(lastAssistant.content).slice(0, 140) : "Run finished";
          void window.piDesktop.notify("Pi Nook", preview || "Run finished");
        }
        return;
      }
      case "queue_update": {
        set({
          queues: reconcileSessionQueues(
            {
              steering: queueToTexts(record.steering),
              followUp: queueToTexts(record.followUp),
            },
            record.pendingMessageCount,
          ),
        });
        syncActiveSessionRuntime(get());
        return;
      }
      case "entry_appended": {
        const entry = record.entry;
        if (entry?.type === "custom" && entry.customType === "swarm-mode" && entry.data) {
          set({ swarmModeActive: Boolean(entry.data.active) });
        }
        if (entry?.type === "custom" && entry.customType === "plan-mode" && entry.data) {
          set({
            planState: normalizePlanState(
              {
                active: Boolean(entry.data.active),
                mode:
                  entry.data.mode === "ask" || entry.data.mode === "plan" || entry.data.mode === "build"
                    ? entry.data.mode
                    : entry.data.active
                      ? "plan"
                      : "build",
                plan: typeof entry.data.plan === "string" ? entry.data.plan : state.planState.plan,
                title: typeof entry.data.title === "string" ? entry.data.title : state.planState.title,
                updatedAt: typeof entry.data.updatedAt === "number" ? entry.data.updatedAt : state.planState.updatedAt,
              },
              state.planState,
            ),
          });
        }
        return;
      }
      case "session_info_changed": {
        const name = typeof record.name === "string" && record.name.trim() ? record.name.trim() : null;
        set({ sessionName: name, activeTitle: name || state.activeTitle });
        void get().refreshSessions();
        return;
      }
      case "thinking_level_changed": {
        if (typeof record.level === "string") set({ thinkingLevel: record.level });
        return;
      }
      case "compaction_start": {
        compactionEventSeq += 1;
        beginCompactionSettingsSnapshot(get());
        set({ compacting: true });
        const reason = typeof record.reason === "string" ? record.reason : "manual";
        const label =
          reason === "manual"
            ? "Compacting context…"
            : reason === "overflow"
              ? "Context overflow — compacting…"
              : "Auto-compacting context…";
        get().pushToast(label, "info");
        return;
      }
      case "compaction_end": {
        const endToken = ++compactionEventSeq;
        compactionEndSeq += 1;
        if (record.aborted) get().pushToast("Compaction aborted", "warning");
        else if (record.errorMessage) get().pushToast(compactionErrorText(String(record.errorMessage)), "error");
        else get().pushToast("Context compacted", "info");
        void (async () => {
          // Refresh messages/stats while the compacting gate is still held so
          // Context Breakdown reloads with post-compaction data instead of
          // reconciling against stale pre-compaction provider usage.
          await get().refreshMessages();
          await get().refreshStats();
          if (endToken !== compactionEventSeq) return;
          if (get().compacting) set({ compacting: false });
          await get().flushDeferredAgentSettings();
          if (pendingContextReload && !get().compacting) await get().flushContextReload();
          await get().flushQueuedPrompts();
        })();
        return;
      }
      case "auto_retry_start": {
        get().pushToast(
          `Retrying (${record.attempt}/${record.maxAttempts ?? "?"}) in ${Math.round((record.delayMs || 0) / 1000)}s${record.errorMessage ? ` · ${record.errorMessage}` : ""}`,
          "warning",
        );
        return;
      }
      case "auto_retry_end": {
        if (record.success === false) get().pushToast(`Retry failed${record.finalError ? `: ${record.finalError}` : ""}`, "error");
        return;
      }
      case "extension_ui_request": {
        const method = String(record.method || "");
        const id = String(record.id || "");
        if (!id) return;
        if (method === "notify") {
          const message = stripAnsi(String(record.message || ""));
          if (message) get().pushToast(message, record.notifyType === "error" ? "error" : record.notifyType === "warning" ? "warning" : "info");
          return;
        }
        if (method === "setStatus") {
          const key = String(record.statusKey || "status");
          const text = record.statusText == null ? "" : stripAnsi(String(record.statusText));
          set((s) => {
            const statuses = { ...s.statuses };
            if (text) statuses[key] = text;
            else delete statuses[key];
            return { statuses };
          });
          return;
        }
        if (method === "setTitle") {
          if (record.title) document.title = `${stripAnsi(String(record.title))} · Pi Nook`;
          return;
        }
        if (method === "set_editor_text") {
          get().setComposerPatch(String(record.text || ""));
          return;
        }
        if (["select", "confirm", "input", "editor"].includes(method)) {
          const dialog: ExtensionDialog = {
            id,
            method: method as ExtensionDialog["method"],
            title: String(record.title || ""),
            message: record.message != null ? String(record.message) : undefined,
            options: Array.isArray(record.options) ? record.options.map(String) : undefined,
            placeholder: record.placeholder != null ? String(record.placeholder) : undefined,
            prefill: record.prefill != null ? String(record.prefill) : undefined,
            timeout: typeof record.timeout === "number" ? record.timeout : undefined,
          };
          set((s) => ({ dialogs: [...s.dialogs, dialog] }));
          if (dialog.timeout && dialog.timeout > 0) {
            setTimeout(() => {
              set((s) => ({ dialogs: s.dialogs.filter((d) => d.id !== id) }));
            }, dialog.timeout + 100);
          }
          return;
        }
        return;
      }
      case "extension_error": {
        get().pushToast(`Extension error: ${record.error || record.event || "unknown"}`, "error");
        return;
      }
      case "desktop:parse-error": {
        get().appendRpcLog(`parse error: ${record.error}`);
        return;
      }
      default:
        return;
    }
  },

  handleRpcExit: (info) => {
    clearPendingStream();
    resetCompactionSettingsDeferrals();
    const tail = String(info?.stderrTail || "").trim().split("\n").slice(-4).join("\n");
    const message = info?.code != null ? `Pi process exited (code ${info.code})` : `Pi process exited (${info?.signal || "unknown"})`;
    set((state) => ({
      rpcStatus: "exited",
      rpcError: tail ? `${message}\n${tail}` : message,
      busy: false,
      runStartedAt: null,
      compacting: false,
      queuedPrompts: [],
      queues: { steering: [], followUp: [] },
      composerBusySending: false,
      dialogs: [],
      messages: state.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
    }));
    syncActiveSessionRuntime(get());
    get().pushToast(message, "error");
  },

  appendRpcLog: (line) => set((state) => ({ rpcLog: [...state.rpcLog, line].slice(-100) })),

  refreshBranchState: async () => {
    const sessionPath = get().activeSessionPath;
    if (!sessionPath) return;
    try {
      const data = await window.piDesktop.sessions.branchState(sessionPath);
      if (!data) return;
      set({
        planState: normalizePlanState(data.plan, get().planState),
        todoItems: normalizeTodoItems(data.todo),
        ...(typeof data.swarmActive === "boolean" ? { swarmModeActive: data.swarmActive } : {}),
      });
    } catch {
      // ignore
    }
  },

  refreshMessages: async () => {
    clearPendingStream();
    try {
      const data = await rpcCommand<{ messages: any[] }>({ type: "get_messages" });
      const messages = (data?.messages || []).map((raw) => {
        const msg = uiMessageFromRaw(raw, "m");
        if (msg.role === "assistant") msg.content = normalizeAssistantContent(raw.content);
        return msg;
      });
      const { plan, todo } = extractToolResultState(messages, get().planState, get().todoItems);
      const current = get();
      const stats = current.stats ? attachContextFallback(current.stats, messages, current.model) : current.stats;
      set({ messages, planState: plan, todoItems: todo, stats });
    } catch {
      // ignore
    }
  },

  loadChatHistory: async (options) => {
    const state = get();
    const sessionPath = state.activeSessionPath;
    if (!sessionPath) {
      chatHistorySeq += 1;
      set({
        chatHistory: {
          sessionPath: null,
          messages: [],
          truncated: false,
          branchEntries: 0,
          userMessages: 0,
          loading: false,
          error: null,
          loadedAt: Date.now(),
        },
      });
      return;
    }
    const current = state.chatHistory;
    if (!options?.force && current && current.sessionPath === sessionPath && current.loading) return;
    const seq = ++chatHistorySeq;
    const carry = current && current.sessionPath === sessionPath ? current : null;
    set({
      chatHistory: {
        sessionPath,
        messages: carry?.messages ?? [],
        truncated: carry?.truncated ?? false,
        branchEntries: carry?.branchEntries ?? 0,
        userMessages: carry?.userMessages ?? 0,
        loading: true,
        error: null,
        loadedAt: carry?.loadedAt ?? 0,
      },
    });
    try {
      const api = window.piDesktop?.sessions;
      if (!api?.history) throw new Error("Session history is unavailable");
      const result = await api.history(sessionPath);
      if (seq !== chatHistorySeq || get().activeSessionPath !== sessionPath) return;
      if (!result) {
        set({
          chatHistory: {
            sessionPath,
            messages: carry?.messages ?? [],
            truncated: carry?.truncated ?? false,
            branchEntries: carry?.branchEntries ?? 0,
            userMessages: carry?.userMessages ?? 0,
            loading: false,
            error: "unavailable",
            loadedAt: Date.now(),
          },
        });
        return;
      }
      set({
        chatHistory: {
          sessionPath,
          messages: Array.isArray(result.messages) ? result.messages : [],
          truncated: Boolean(result.truncated),
          branchEntries: Number(result.branchEntries) || 0,
          userMessages: Number(result.userMessages) || 0,
          loading: false,
          error: null,
          loadedAt: Date.now(),
        },
      });
    } catch (error) {
      if (seq !== chatHistorySeq || get().activeSessionPath !== sessionPath) return;
      set({
        chatHistory: {
          sessionPath,
          messages: carry?.messages ?? [],
          truncated: carry?.truncated ?? false,
          branchEntries: carry?.branchEntries ?? 0,
          userMessages: carry?.userMessages ?? 0,
          loading: false,
          error: error instanceof Error ? error.message : String(error),
          loadedAt: Date.now(),
        },
      });
    }
  },
}));

// --- Streaming coalescing layer -------------------------------------------
// Pi emits a separate RPC record for every token delta. Applying each one
// synchronously re-renders the whole message list and re-parses Markdown at
// token rate. Buffer deltas and flush them ~20 times/second instead.
const STREAM_FLUSH_MS = 50;
interface PendingAssistantUpdate {
  event: any;
  usage?: any;
}
let pendingAssistantUpdates: PendingAssistantUpdate[] = [];
let pendingToolExecUpdates: any[] = [];
let streamFlushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleStreamFlush(): void {
  if (streamFlushTimer != null) return;
  streamFlushTimer = setTimeout(() => {
    streamFlushTimer = null;
    flushPendingStream();
  }, STREAM_FLUSH_MS);
}

function clearPendingStream(): void {
  if (streamFlushTimer != null) {
    clearTimeout(streamFlushTimer);
    streamFlushTimer = null;
  }
  pendingAssistantUpdates = [];
  pendingToolExecUpdates = [];
}

function applyAssistantUpdates(messages: UIMessage[], updates: PendingAssistantUpdate[]): UIMessage[] {
  const nextMessages = [...messages];
  let index = -1;
  for (let i = nextMessages.length - 1; i >= 0; i--) {
    if (nextMessages[i].role === "assistant" && nextMessages[i].streaming) {
      index = i;
      break;
    }
  }
  if (index < 0) {
    nextMessages.push({
      key: nextKey("asst"),
      role: "assistant",
      content: [],
      timestamp: Date.now(),
      streaming: true,
    });
    index = nextMessages.length - 1;
  }
  const current = nextMessages[index];
  const blocks = Array.isArray(current.content) ? [...current.content] : [];
  let usage = current.usage;

  for (const update of updates) {
    const event = update.event;
    if (update.usage !== undefined) usage = update.usage;
    const contentIndex = typeof event.contentIndex === "number" ? event.contentIndex : 0;
    const existing = blocks[contentIndex];

    if (event.type === "text_start") {
      blocks[contentIndex] = { type: "text", text: "" };
    } else if (event.type === "text_delta") {
      const block = existing?.type === "text" ? { ...existing } : { type: "text", text: "" };
      block.text = `${block.text || ""}${event.delta || ""}`;
      blocks[contentIndex] = block;
    } else if (event.type === "text_end") {
      const block = existing?.type === "text" ? { ...existing } : { type: "text", text: "" };
      if (typeof event.content === "string") block.text = event.content;
      blocks[contentIndex] = { ...block, _done: true };
    } else if (event.type === "thinking_start") {
      blocks[contentIndex] = { type: "thinking", thinking: "" };
    } else if (event.type === "thinking_delta") {
      const block = existing?.type === "thinking" ? { ...existing } : { type: "thinking", thinking: "" };
      block.thinking = `${block.thinking || ""}${event.delta || ""}`;
      blocks[contentIndex] = block;
    } else if (event.type === "thinking_end") {
      const block = existing?.type === "thinking" ? { ...existing } : { type: "thinking", thinking: "" };
      if (typeof event.content === "string") block.thinking = event.content;
      blocks[contentIndex] = { ...block, _done: true };
    } else if (event.type === "toolcall_start") {
      blocks[contentIndex] = {
        type: "toolCall",
        id: event.id,
        name: event.toolName,
        arguments: {},
        _argText: "",
      };
    } else if (event.type === "toolcall_delta") {
      // Do not JSON.parse partial tool arguments on every delta — that is
      // quadratic on large write/edit calls. Parse once in toolcall_end.
      const block = existing?.type === "toolCall" ? { ...existing } : { type: "toolCall", id: "", name: "", arguments: {} };
      const argText = `${(block as any)._argText || ""}${event.delta || ""}`;
      blocks[contentIndex] = { ...block, _argText: argText };
    } else if (event.type === "toolcall_end") {
      if (event.toolCall) {
        blocks[contentIndex] = event.toolCall;
      } else if (existing?.type === "toolCall") {
        let parsed: any = existing.arguments || {};
        try {
          parsed = JSON.parse((existing as any)._argText || "{}");
        } catch {
          // leave partial arguments
        }
        blocks[contentIndex] = { ...existing, arguments: parsed };
      }
    }
  }

  nextMessages[index] = {
    ...current,
    content: blocks,
    usage,
    streaming: true,
  };
  return nextMessages;
}

function flushPendingStream(): void {
  const assistantUpdates = pendingAssistantUpdates;
  const toolUpdates = pendingToolExecUpdates;
  pendingAssistantUpdates = [];
  pendingToolExecUpdates = [];
  if (assistantUpdates.length === 0 && toolUpdates.length === 0) return;

  useApp.setState((state) => {
    const patch: Partial<AppState> = {};
    if (assistantUpdates.length > 0) {
      patch.messages = applyAssistantUpdates(state.messages, assistantUpdates);
    }
    if (toolUpdates.length > 0) {
      const latestById = new Map<string, any>();
      for (const record of toolUpdates) {
        const id = String(record.toolCallId || "");
        if (id) latestById.set(id, record);
      }
      if (latestById.size > 0) {
        const toolExec = { ...state.toolExec };
        for (const [id, record] of latestById) {
          const existing = toolExec[id] || {
            id,
            name: String(record.toolName || "tool"),
            args: record.args,
            status: "running" as const,
          };
          const partial = record.partialResult;
          const partialText = partial ? contentToText(partial.content) : existing.partialText;
          toolExec[id] = {
            ...existing,
            args: existing.args ?? record.args,
            status: "running",
            partialText,
            partialContent: partial?.content,
            details: partial?.details ?? existing.details,
          };
        }
        patch.toolExec = toolExec;
      }
    }
    return patch;
  });
}

function upsertToolResult(messages: UIMessage[], next: UIMessage): UIMessage[] {
  if (next.toolCallId) {
    const index = messages.findIndex((m) => m.role === "toolResult" && m.toolCallId === next.toolCallId);
    if (index >= 0) {
      const copy = [...messages];
      next.key = copy[index].key;
      copy[index] = next;
      return copy;
    }
  }
  return [...messages, next];
}

async function hydrateFromRpc(
  set: (partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)) => void,
  get: () => AppState,
  epoch: number,
  sessionPathHint?: string | null,
) {
  const safe = async <T>(command: Record<string, unknown>, fallback: T): Promise<T> => {
    try {
      return await rpcCommand<T>(command);
    } catch {
      return fallback;
    }
  };
  const [stateData, messagesData, modelsData, levelsData, commandsData, statsData] = await Promise.all([
    safe<any>({ type: "get_state" }, {}),
    safe<{ messages?: any[] }>({ type: "get_messages" }, { messages: [] }),
    safe<{ models?: ModelInfo[] }>({ type: "get_available_models" }, { models: [] }),
    safe<{ levels?: string[] }>({ type: "get_available_thinking_levels" }, { levels: ["off"] }),
    safe<{ commands?: RpcCommandItem[] }>({ type: "get_commands" }, { commands: [] }),
    safe<SessionStats | null>({ type: "get_session_stats" }, null),
  ]);
  if (epoch !== rpcEpoch) return;

  const messages = (messagesData?.messages || []).map((raw) => {
    const msg = uiMessageFromRaw(raw, "m");
    if (msg.role === "assistant") msg.content = normalizeAssistantContent(raw.content);
    return msg;
  });

  const candidatePath =
    typeof stateData?.sessionFile === "string" && stateData.sessionFile
      ? stateData.sessionFile
      : sessionPathHint || null;
  // Reconstruct plan/todo state locally instead of calling get_entries: on long
  // sessions that RPC response is tens of megabytes (5+ seconds) and blocks
  // the RPC pipe, delaying every chat open. Local JSONL parsing is ~100x faster.
  let branchPlan = EMPTY_PLAN;
  let branchTodo: TodoItem[] = [];
  let branchSwarmActive = false;
  if (candidatePath) {
    try {
      const branch = await window.piDesktop.sessions.branchState(candidatePath);
      if (branch) {
        branchPlan = normalizePlanState(branch.plan, EMPTY_PLAN);
        branchTodo = normalizeTodoItems(branch.todo);
        branchSwarmActive = Boolean(branch.swarmActive);
      }
    } catch {
      // branch state is best-effort
    }
  }
  if (epoch !== rpcEpoch) return;
  const fromMessages = extractToolResultState(messages, branchPlan, branchTodo);

  const activePath =
    candidatePath && (get().sessions.some((s) => s.path === candidatePath) || (messagesData?.messages?.length || 0) > 0)
      ? candidatePath
      : get().activeSessionPath;
  const sessionName =
    typeof stateData?.sessionName === "string" && stateData.sessionName.trim()
      ? stateData.sessionName.trim()
      : get().sessionName;
  const sessionId = typeof stateData?.sessionId === "string" ? stateData.sessionId : get().activeSessionId;
  const model = stateData?.model || get().model;
  const thinkingLevel =
    typeof stateData?.thinkingLevel === "string"
      ? stateData.thinkingLevel
      : get().thinkingLevel;
  const availableThinking = levelsData?.levels?.length ? levelsData.levels : ["off"];
  const isCompacting =
    typeof stateData?.isCompacting === "boolean" ? stateData.isCompacting : Boolean(get().compacting);
  if (isCompacting) {
    // Reloading/opening during compaction must preserve the deferred-settings
    // baseline captured from the hydrated session.
    beginCompactionSettingsSnapshot({
      model: model ?? null,
      thinkingLevel,
      availableThinking,
      planState: fromMessages.plan,
      swarmModeActive: branchSwarmActive,
    });
  }

  const liveBusy = Boolean(stateData?.isStreaming);
  const livePendingCount =
    typeof stateData?.pendingMessageCount === "number" ? stateData.pendingMessageCount : undefined;
  const currentState = get();
  const previousRuntimeKey = sessionRuntimeKey(currentState.activeSessionPath, currentState.cwd);
  const nextRuntimeKey = sessionRuntimeKey(activePath ?? null, currentState.cwd);
  let runtimeSnapshot = readSessionRuntimeSnapshot(nextRuntimeKey);
  if (!runtimeSnapshot && sessionId) {
    const byId = findSessionRuntimeSnapshotById(sessionId);
    if (byId) {
      runtimeSnapshot = byId.snapshot;
      if (nextRuntimeKey && byId.key !== nextRuntimeKey) {
        writeSessionRuntimeSnapshot(nextRuntimeKey, runtimeSnapshot);
        sessionRuntimeSnapshots.delete(byId.key);
      }
    }
  }
  if (!runtimeSnapshot && previousRuntimeKey && nextRuntimeKey && previousRuntimeKey !== nextRuntimeKey) {
    const previous = readSessionRuntimeSnapshot(previousRuntimeKey);
    if (previous && (!previous.sessionId || !sessionId || previous.sessionId === sessionId)) {
      runtimeSnapshot = previous;
      writeSessionRuntimeSnapshot(nextRuntimeKey, previous);
      sessionRuntimeSnapshots.delete(previousRuntimeKey);
    }
  }
  const baseQueues =
    currentState.queues.steering.length > 0 || currentState.queues.followUp.length > 0
      ? currentState.queues
      : runtimeSnapshot?.queues ?? EMPTY_QUEUE_STATE;
  const nextQueues = reconcileSessionQueues(baseQueues, livePendingCount);
  const nextQueuedPrompts =
    currentState.queuedPrompts.length > 0
      ? cloneQueuedPrompts(currentState.queuedPrompts)
      : cloneQueuedPrompts(runtimeSnapshot?.queuedPrompts);
  const restoredStart = currentState.runStartedAt ?? runtimeSnapshot?.runStartedAt ?? null;
  const nextRunStartedAt = liveBusy ? (typeof restoredStart === "number" ? restoredStart : Date.now()) : null;

  set({
    activeSessionPath: activePath ?? null,
    activeSessionId: sessionId ?? null,
    sessionName: sessionName ?? null,
    activeTitle: sessionName || get().activeTitle,
    model,
    thinkingLevel,
    availableModels: modelsData?.models || [],
    availableThinking,
    commands: commandsData?.commands || [],
    stats: statsData ? attachContextFallback(statsData, messages, model ?? null) : null,
    messages,
    planState: fromMessages.plan,
    todoItems: fromMessages.todo,
    swarmModeActive: branchSwarmActive,
    busy: liveBusy,
    runStartedAt: nextRunStartedAt,
    compacting: isCompacting,
    queuedPrompts: nextQueuedPrompts,
    queues: nextQueues,
    autoCompactionEnabled:
      typeof stateData?.autoCompactionEnabled === "boolean" ? stateData.autoCompactionEnabled : get().autoCompactionEnabled,
    rpcStatus: "ready",
    rpcError: null,
  });
  if (nextRuntimeKey) {
    writeSessionRuntimeSnapshot(nextRuntimeKey, {
      sessionId: sessionId ?? null,
      queuedPrompts: nextQueuedPrompts,
      queues: nextQueues,
      runStartedAt: nextRunStartedAt,
    });
  }
  if (
    previousRuntimeKey &&
    nextRuntimeKey &&
    previousRuntimeKey !== nextRuntimeKey &&
    previousRuntimeKey.startsWith("new:")
  ) {
    sessionRuntimeSnapshots.delete(previousRuntimeKey);
  }
  if (model?.provider && model?.id) {
    void get().loadCompactionSettings(true);
  }
  if (pendingContextReload && !get().busy && !get().compacting) {
    void get().flushContextReload();
  }
  if (activePath) {
    await window.piDesktop.rpc.rekey(activePath).catch(() => undefined);
  }
}

async function syncSessionAfterAgent(
  set: (partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)) => void,
  get: () => AppState,
) {
  try {
    const stateData = await rpcCommand<any>({ type: "get_state" });
    const previousPath = get().activeSessionPath;
    const path = typeof stateData?.sessionFile === "string" ? stateData.sessionFile : previousPath;
    const sessionId = typeof stateData?.sessionId === "string" ? stateData.sessionId : get().activeSessionId;
    const name = typeof stateData?.sessionName === "string" ? stateData.sessionName : get().sessionName;
    if (!previousPath && path && get().activeSessionPath === previousPath) {
      migrateStoredComposerDraft(newChatDraftKey(get().cwd), sessionDraftKey(path));
    }
    set({
      activeSessionPath: path ?? null,
      activeSessionId: sessionId ?? null,
      ...(name ? { sessionName: name, activeTitle: name } : {}),
    });
    const previousRuntimeKey = sessionRuntimeKey(previousPath, get().cwd);
    const nextRuntimeKey = sessionRuntimeKey(path ?? null, get().cwd);
    if (nextRuntimeKey) {
      writeSessionRuntimeSnapshot(nextRuntimeKey, {
        sessionId: sessionId ?? get().activeSessionId ?? null,
        queuedPrompts: get().queuedPrompts,
        queues: get().queues,
        runStartedAt: get().runStartedAt,
      });
      if (previousRuntimeKey && previousRuntimeKey !== nextRuntimeKey) {
        sessionRuntimeSnapshots.delete(previousRuntimeKey);
      }
    }
    if (path) {
      const isSwarmSession = /[\\/]sessions[\\/]swarm[\\/]/.test(path) || /[\\/]swarm[\\/]/.test(path);
      if (!isSwarmSession) {
        await window.piDesktop.prefs.update({ lastSessionPath: path, lastWorkspace: get().cwd });
      }
      void window.piDesktop.rpc.rekey(path).catch(() => undefined);
    }
    await get().refreshSessions();
    const active = get().sessions.find((s) => s.path === path);
    if (active && !name) set({ activeTitle: active.title });
  } catch {
    // ignore
  }
}

async function syncSessionAfterBranchCommand(
  set: (partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)) => void,
  get: () => AppState,
) {
  try {
    const stateData = await rpcCommand<any>({ type: "get_state" });
    const previousPath = get().activeSessionPath;
    const path =
      typeof stateData?.sessionFile === "string" && stateData.sessionFile
        ? stateData.sessionFile
        : previousPath;
    const sessionId = typeof stateData?.sessionId === "string" ? stateData.sessionId : get().activeSessionId;
    clearPendingStream();
    resetCompactionSettingsDeferrals();
    const epoch = ++rpcEpoch;
    if (!previousPath && path) {
      migrateStoredComposerDraft(newChatDraftKey(get().cwd), sessionDraftKey(path));
    }
    await get().refreshSessions();
    if (epoch !== rpcEpoch) return;
    const found = path ? get().sessions.find((s) => s.path === path) : undefined;
    const name =
      typeof stateData?.sessionName === "string" && stateData.sessionName.trim()
        ? stateData.sessionName.trim()
        : found?.name || found?.title || get().sessionName;
    // Pi fork()/clone() rebinds the active RPC process in place to the new session
    // file. Rekey that same process instead of calling openSession(), which would
    // call rpc:start for the new path, spawn a second Pi process and leave the old
    // pool key pointing at the rebound process.
    set({
      activeSessionPath: path ?? null,
      activeSessionId: sessionId ?? null,
      ...(name ? { sessionName: name, activeTitle: name } : {}),
      sessionNavSeq: (get().sessionNavSeq || 0) + 1,
      messages: [],
      toolExec: {},
      busy: false,
      runStartedAt: null,
      compacting: false,
      queuedPrompts: [],
      queues: { steering: [], followUp: [] },
      stats: null,
      contextBreakdown: null,
      contextBreakdownLoading: false,
      contextBreakdownError: null,
    });
    await hydrateFromRpc(set, get, epoch, path);
    if (epoch !== rpcEpoch) return;
    if (path) {
      const isSwarmSession = /[\\/]sessions[\\/]swarm[\\/]/.test(path) || /[\\/]swarm[\\/]/.test(path);
      if (!isSwarmSession) {
        await window.piDesktop.prefs.update({ lastSessionPath: path, lastWorkspace: get().cwd });
      }
    }
    await get().refreshSessions();
  } catch (error) {
    get().pushToast(`Session sync failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
  }
}

let focusTickerId: number | null = null;
let focusFinishInFlight = false;
let helpAutoOpenConsumed = false;

/** Renderer-only 1s ticker while a focus/break session is running. */
function startFocusTicker(): void {
  if (typeof window === "undefined" || focusTickerId !== null) return;
  focusTickerId = window.setInterval(() => {
    const state = useApp.getState();
    const active = state.focusActive;
    if (!active) {
      stopFocusTicker();
      return;
    }
    if (active.paused) return;
    const now = Date.now();
    const remainingMs = Math.max(0, active.endsAt - now);
    const elapsedMs = Math.min(active.totalMs, Math.max(0, Math.min(now, active.endsAt) - active.startedAt - active.pausedTotalMs));
    const expired = now >= active.endsAt;
    if (remainingMs !== active.remainingMs || elapsedMs !== active.elapsedMs || expired !== active.expired) {
      useApp.setState({ focusActive: { ...active, remainingMs, elapsedMs, expired } });
    }
    if (expired && !focusFinishInFlight) {
      focusFinishInFlight = true;
      void useApp
        .getState()
        .finishFocusSession({ completed: true })
        .catch(() => undefined)
        .finally(() => {
          focusFinishInFlight = false;
        });
    }
  }, 1000);
}

function stopFocusTicker(): void {
  if (focusTickerId !== null && typeof window !== "undefined") {
    window.clearInterval(focusTickerId);
    focusTickerId = null;
  }
}

export function selectStatusItems(statuses: Record<string, string>): StatusItem[] {
  return Object.entries(statuses)
    .filter(([, text]) => text.trim().length > 0)
    .map(([key, text]) => ({ key, text }));
}

export const EMPTY_PLAN_STATE: PlanState = EMPTY_PLAN;
