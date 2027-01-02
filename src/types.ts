
import type { SettingsCategoryId, UiPrefs } from "./lib/settings-registry";
import type { UpdateState } from "./lib/updater-spec";
export type { UpdateState, UpdateStatus, ReleaseAsset, ReleaseInfo, AssetSelection, UpdateInstallKind } from "./lib/updater-spec";
import type { HelpAutoOpenDecision, HelpState, HelpStatePatch } from "./lib/help-content";
export type { HelpAutoOpenDecision, HelpState, HelpStatePatch };
import type { ContextBreakdownResult } from "./lib/context-breakdown";
import type {
  RouterAvailableModel,
  RouterConfig,
  RouterRouteInput,
  RouterRouteResult,
  RouterUsageEntry,
  RouterUsageSummaryResult,
} from "./lib/model-router";
import type {
  ThemeRecord,
  ThemeListResult,
  ThemeSaveInput,
  ThemeSaveResult,
  ThemeDeleteResult,
  ThemeExportPayload,
  ThemeExportResult,
  ThemeImportPayload,
  ThemeImportResult,
  ThemePreviewPayload,
  ThemePreviewResponse,
  ThemeAppliedPayload,
} from "./lib/theme-spec";
import type {
  LocaleListResult,
  LocaleSaveInput,
  LocaleSaveResult,
  LocaleDeleteResult,
  LocaleImportPayload,
  LocaleImportResult,
  LocaleExportPayload,
  LocaleExportResult,
} from "./lib/locale-spec";
import type {
  PluginRecord,
  PluginListResult,
  PluginGetResult,
  PluginSaveInput,
  PluginSaveResult,
  PluginDeleteResult,
  PluginSetEnabledInput,
  PluginSetEnabledResult,
  PluginImportPayload,
  PluginImportResult,
  PluginExportPayload,
  PluginExportResult,
  PluginTemplateListResult,
} from "./lib/plugin-spec";
import type {
  RemoteAdapterStatus,
  RemoteAuditQuery,
  RemoteAuditQueryResult,
  RemoteConfigPatch,
  RemoteDevicePublic,
  RemoteManagerStatus,
  RemotePlatform,
  RemotePublicConfig,
  RemoteVaultStatus,
} from "./lib/remote-spec";
export type {
  RemoteAdapterStatus,
  RemoteAuditQuery,
  RemoteAuditQueryResult,
  RemoteAuditStats,
  RemoteConfigPatch,
  RemoteDevicePublic,
  RemoteManagerStatus,
  RemotePlatform,
  RemotePublicConfig,
  RemoteVaultStatus,
} from "./lib/remote-spec";
export type { UiPrefs } from "./lib/settings-registry";
export type {
  LocaleListResult,
  LocalePack,
  LocalePackInput,
  LocaleSaveInput,
  LocaleSaveResult,
  LocaleDeleteResult,
  LocaleImportPayload,
  LocaleImportResult,
  LocaleExportPayload,
  LocaleExportResult,
} from "./lib/locale-spec";
export type {
  ThemeRecord,
  ThemeListResult,
  ThemeSaveInput,
  ThemeSaveResult,
  ThemeDeleteResult,
  ThemeExportPayload,
  ThemeExportResult,
  ThemeImportPayload,
  ThemeImportResult,
  ThemePreviewPayload,
  ThemePreviewResponse,
  ThemeAppliedPayload,
} from "./lib/theme-spec";
export type {
  PluginRecord,
  PluginListResult,
  PluginGetResult,
  PluginSaveInput,
  PluginSaveResult,
  PluginDeleteResult,
  PluginSetEnabledInput,
  PluginSetEnabledResult,
  PluginImportPayload,
  PluginImportResult,
  PluginImportSkip,
  PluginExportPayload,
  PluginExportResult,
  PluginTemplate,
  PluginTemplateListResult,
  PluginManifest,
  PluginCommand,
  PluginFiles,
  PluginRuntimeLoadout,
} from "./lib/plugin-spec";

export interface IdeTreeEntry {
  path: string;
  name: string;
  type: "file" | "dir";
  depth: number;
  size?: number;
  tooLarge?: boolean;
}

export interface IdeTreeResult {
  workspaceRoot: string;
  entries: IdeTreeEntry[];
  truncated: boolean;
  fileCount: number;
}

export interface IdeFileReadResult {
  workspaceRoot: string;
  path: string;
  relativePath: string;
  name: string;
  size: number;
  mtimeMs: number;
  mtime: string;
  hash: string;
  text: string;
}

export interface IdeFileSaveResult {
  workspaceRoot: string;
  path: string;
  relativePath: string;
  name: string;
  size: number;
  mtimeMs: number;
  mtime: string;
  hash: string;
  created: boolean;
}

export interface IdeComment {
  id: string;
  workspaceRoot: string;
  filePath: string;
  line: number;
  anchor?: string;
  text: string;
  author: "user" | "agent";
  resolved?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface IdeProposal {
  id: string;
  workspaceRoot: string;
  filePath: string;
  baseHash: string | null;
  oldText: string;
  newText: string;
  title: string;
  source: "agent" | "inline-ai";
  createdAt: string;
  additions: number;
  deletions: number;
  isNewFile: boolean;
}

export interface IdeProposalAcceptResult {
  ok: true;
  proposal: IdeProposal;
  file: IdeFileSaveResult;
}

export interface IdeChangedPayload {
  workspaceRoot: string;
  kind: "file" | "comments" | "proposals";
  filePath?: string;
  proposalId?: string;
}

export type AppOpenRequest =
  | { kind: "workspace"; path: string }
  | { kind: "file"; workspaceRoot: string; filePath: string };

export interface IdeProposalEvent {
  proposal: IdeProposal | null;
  removedId?: string;
}

export type WorkbenchTab = "overview" | "files" | "changes" | "diagnostics" | "memory" | "history";

export interface WorkbenchTarget {
  file?: string;
  factId?: string;
  checkpointId?: string;
  query?: string;
  sessionPath?: string;
  line?: number;
}

export interface WorkbenchState {
  open: boolean;
  tab: WorkbenchTab;
  target: WorkbenchTarget;
}

type Loose<T> = T & Record<string, any>;

// Canonical Settings 3.0 category ids; legacy `diagnostics`/`advanced` map to `about`
// via canonicalSettingsCategory/settingsDeepLink in src/lib/settings-registry.ts.
export type SettingsCategory = SettingsCategoryId;

export type ToolDecision = "allow" | "ask" | "deny";
export type PermissionMode = "always-ask" | "smart" | "never-ask";
export type SandboxMode = "off" | "read-only" | "workspace-write";
export type SandboxNetwork = "off" | "on";

export interface PermissionBashRule {
  id: string;
  match: string;
  decision: ToolDecision;
  note?: string;
}

export interface PermissionBashPreset {
  id: string;
  name: string;
  builtin?: boolean;
  rules: PermissionBashRule[];
}

export interface PermissionBashConfig {
  activePresetIds: string[];
  presets: PermissionBashPreset[];
  customRules?: PermissionBashRule[];
}

export interface PermissionSandboxConfig {
  mode: SandboxMode;
  network: SandboxNetwork;
  failClosed: boolean;
  extraWritablePaths: string[];
}

export interface PermissionsConfig {
  version: 1;
  mode: PermissionMode;
  tools: Record<string, ToolDecision>;
  bash: PermissionBashConfig;
  sandbox: PermissionSandboxConfig;
}

export interface SandboxStatus {
  platform: string;
  backend: "bwrap" | "sandbox-exec" | "none";
  available: boolean;
  detail?: string;
}

export interface ToolCatalogEntry {
  name: string;
  group: string;
  description: string;
  risk: "read" | "write" | "shell" | "network" | "unknown";
  defaultDecision: ToolDecision;
}

export interface PermissionsSnapshot {
  config: PermissionsConfig;
  path: string;
  sandbox: SandboxStatus;
  catalog: ToolCatalogEntry[];
  pendingRequests?: PermissionRequest[];
}

export interface PermissionRuleRef {
  kind: "tool" | "bash" | "mode" | "sandbox" | "preset";
  pattern?: string;
  preset?: string;
  decision: ToolDecision;
}

export interface PermissionRequester {
  sessionId?: string;
  profileId?: string;
  profileName?: string;
  agentId?: string;
  agentName?: string;
  groupId?: string;
  cwd?: string;
  role?: "lead" | "subagent";
}

export interface PermissionRequest {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  inputSummary: string;
  risk: "low" | "medium" | "high";
  reason: string;
  matchedRule?: PermissionRuleRef;
  requester: PermissionRequester;
  createdAt: number;
  sandbox?: SandboxStatus;
}

export interface PermissionResponse {
  id: string;
  action: "deny" | "allow-once" | "allow-session" | "always-allow-tool" | "always-allow-command";
  pattern?: string;
  presetId?: string;
  toolName?: string;
}

export interface PermissionTestSegment {
  command: string;
  decision: ToolDecision;
  rule?: string;
  note?: string;
}

export interface PermissionTestResult {
  decision: ToolDecision;
  reason: string;
  segments: PermissionTestSegment[];
  matchedPresetIds: string[];
}

export interface PermissionsApi {
  get: () => Promise<PermissionsSnapshot>;
  set: (config: PermissionsConfig) => Promise<PermissionsSnapshot>;
  test: (command: string, config?: PermissionsConfig) => Promise<PermissionTestResult>;
  respond: (response: PermissionResponse) => Promise<boolean>;
  reset: () => Promise<PermissionsSnapshot>;
  sandboxStatus: () => Promise<SandboxStatus>;
  onRequest: (callback: (request: PermissionRequest) => void) => () => void;
  onResolved: (callback: (event: { id: string; decision?: ToolDecision }) => void) => () => void;
  onChange: (callback: (snapshot: PermissionsSnapshot) => void) => () => void;
}

export interface ModalPayloadMap {
  settings: Loose<{ category?: SettingsCategory | "diagnostics" | "advanced"; section?: string }>;
  themeStudio: Loose<{ themeId?: string }>;
  shortcuts: Loose<Record<string, any>>;
  about: Loose<Record<string, any>>;
  model: Loose<Record<string, any>>;
  thinking: Loose<Record<string, any>>;
  rename: Loose<Record<string, any>>;
  command: Loose<Record<string, any>>;
  spotlight: Loose<{ query?: string }>;
  inbox: Loose<{ itemId?: string }>;
  focus: Loose<{ start?: boolean }>;
  quickCapture: Loose<{ text?: string; kind?: string }>;
  visualCapture: Loose<{ tab?: "screen" | "windows" | "browser" | "paste"; startPicker?: boolean }>;
  fork: Loose<Record<string, any>>;
  plan: Loose<Record<string, any>>;
  todo: Loose<Record<string, any>>;
  memory: Loose<{ factId?: string }>;
  context: Loose<Record<string, any>>;
  git: Loose<Record<string, any>>;
  swarm: Loose<{ view?: "list" | "board" | "office"; groupId?: string; agentId?: string }>;
  recall: Loose<{ query?: string; workspace?: string; onlyWorkspace?: boolean; onlyChat?: boolean; role?: string; kind?: string; tool?: string }>;
  chatHistory: Loose<{ messageKey?: string }>;
  rewind: Loose<{ checkpointId?: string }>;
  stage: Loose<{ takeId?: string }>;
  profiles: Loose<Record<string, any>>;
  chronicle: Loose<Record<string, any>>;
  flight: Loose<Record<string, any>>;
  mcp: Loose<Record<string, any>>;
  diagnostics: Loose<Record<string, any>>;
  skills: Loose<Record<string, any>>;
  workbench: Loose<{ tab?: WorkbenchTab; target?: WorkbenchTarget }>;
  providers: Loose<{ providerId?: string; add?: boolean }>;
  doctor: Loose<Record<string, any>>;
  reader: Loose<{ messageKey?: string }>;
  onboarding: Loose<{ replay?: boolean; step?: string }>;
  "whats-new": Loose<{ version?: string }>;
  help: Loose<{ tab?: "topics" | "shortcuts"; topicId?: string; category?: string; query?: string }>;
}

export interface NookTheme {
  primary: string;
  secondary: string;
  accent: string;
  eyes: string;
}

export interface NookPreset {
  id: string;
  name: string;
  theme: NookTheme;
  createdAt: string;
}

export interface NookPresetsSaveResult {
  preset: NookPreset;
  presets: NookPreset[];
}

export interface NookPresetsRemoveResult {
  presets: NookPreset[];
}

export interface AgentProfileInfo {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  active: boolean;
  agentDir: string;
  createdAt: string;
  docs: { soul: boolean; user: boolean; agents: boolean };
  hasMemory: boolean;
  sessionCount?: number;
  nook?: NookTheme;
  nookCustom?: boolean;
}

export interface AgentProfileListResult {
  profiles: AgentProfileInfo[];
  activeId: string;
}

export interface StageTake {
  id: string;
  repoRoot: string;
  baseCommit: string;
  worktreePath: string;
  label: string;
  createdAt: string;
  status: "rehearsing" | "promoted" | "discarded";
  changedFiles?: number;
  exists?: boolean;
  model?: string;
  prompt?: string;
}

export interface StageTakeListResult {
  ok: boolean;
  repoRoot?: string;
  takes: StageTake[];
  error?: string;
}

export interface StageCreateResult {
  ok: boolean;
  take?: StageTake;
  error?: string;
}

export interface StageDiffResult {
  ok: boolean;
  diff: string;
  binary: boolean;
  truncated: boolean;
  files: string[];
  error?: string;
  takeId?: string;
  baseCommit?: string;
}

export interface StagePromoteResult {
  ok: boolean;
  appliedFiles: string[];
  safetyCheckpointId?: string;
  conflicts?: string[];
  error?: string;
  takeId?: string;
  status?: "rehearsing" | "promoted" | "discarded";
}

export interface StageDiscardResult {
  ok: boolean;
  takeId: string;
  status?: "rehearsing" | "promoted" | "discarded";
  error?: string;
}

export interface StageCompareTake {
  id: string;
  label: string;
  status: "rehearsing" | "promoted" | "discarded";
  model?: string;
  prompt?: string;
  files: string[];
  diffChars: number;
  truncated: boolean;
  binary: boolean;
  error?: string;
}

export interface StageCompareResult {
  ok: boolean;
  takes: StageCompareTake[];
  error?: string;
}

export type ChronicleNodeKind = "user" | "assistant" | "tool" | "event" | "compaction";

export interface ChronicleNode {
  id: string;
  parentId: string | null;
  depth: number;
  kind: ChronicleNodeKind;
  label: string;
  detail: string;
  timestamp: string | null;
  timestampMs: number | null;
  durationMs: number | null;
  status: "ok" | "error" | "running" | "info";
  entryId: string | null;
  toolCallId?: string;
  toolName?: string;
  tokensIn?: number;
  tokensOut?: number;
  checkpointId?: string;
  error?: string;
}

export interface ChronicleStats {
  entries: number;
  nodes: number;
  userTurns: number;
  assistantTurns: number;
  toolCalls: number;
  errors: number;
  totalDurationMs: number;
  tokensIn: number;
  tokensOut: number;
}

export interface ChronicleResult {
  ok: boolean;
  sessionPath: string;
  nodes: ChronicleNode[];
  roots: string[];
  stats: ChronicleStats;
  error?: string;
}

export interface LlmProviderPresetInfo {
  id: string;
  name: string;
  description: string;
  kind: "builtin" | "gateway" | "local" | "custom";
  envVars: string[];
  baseUrl?: string;
  api?: string;
  testStyle?: "openai" | "anthropic" | "google";
  local?: boolean;
  requiresKey?: boolean;
  hint?: string;
}

export interface LlmProviderModelModalities {
  text: boolean;
  image: boolean;
  audio: boolean;
  video: boolean;
}

export interface LlmProviderModelModalityOverrides {
  image: boolean;
  audio: boolean;
  video: boolean;
}

export interface LlmProviderModelInfo {
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  modalities?: LlmProviderModelModalities;
  modalitiesSource?: "explicit" | "metadata" | "detected" | "mixed";
  modalityOverrides?: LlmProviderModelModalityOverrides;
}

export interface LlmProviderInfo {
  id: string;
  name: string;
  description: string;
  kind: "builtin" | "gateway" | "local" | "custom";
  configured: boolean;
  source: "stored" | "env" | "config" | "oauth" | "none";
  envVars: string[];
  envConfigured: string[];
  baseUrl?: string;
  api?: string;
  keyMasked?: string;
  envVar?: string;
  missingEnvVar?: string;
  stored: boolean;
  local: boolean;
  requiresKey: boolean;
  preset: boolean;
  models: LlmProviderModelInfo[];
  hint?: string;
}

export interface LlmProviderListResult {
  providers: LlmProviderInfo[];
  defaultProvider: string | null;
  defaultModel: string | null;
  authPath: string;
  modelsPath: string;
}

export interface LlmProviderTestResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  models: LlmProviderModelInfo[];
  error?: string;
  hint?: string;
}

export interface LlmProviderSaveResult {
  ok: boolean;
  providerId: string;
  defaultProvider?: string | null;
  defaultModel?: string | null;
  models: LlmProviderModelInfo[];
  restartRequired: boolean;
}

export interface LlmProviderRefreshResult {
  ok: boolean;
  providerId: string;
  models: LlmProviderModelInfo[];
  persisted: boolean;
  latencyMs: number;
  error?: string;
  hint?: string;
}

export interface DoctorCheck {
  id: string;
  group: string;
  label: string;
  status: "ok" | "warn" | "error" | "info";
  detail: string;
  hint?: string;
  action?: "providers" | "settings" | "agentDir" | "sessions" | "logs";
}

export interface DoctorReport {
  ok: boolean;
  generatedAt: string;
  version: string;
  platform: string;
  agentDir: string;
  summary: { ok: number; warn: number; error: number; info: number };
  checks: DoctorCheck[];
}

export type InboxKind = "note" | "task" | "link" | "idea" | "snippet";
export type InboxSource = "quick-capture" | "spotlight" | "manual" | "assistant" | "routine";

export interface InboxItem {
  id: string;
  kind: InboxKind;
  text: string;
  title?: string;
  source: InboxSource;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  done: boolean;
  archived: boolean;
  sessionPath?: string;
  workspace?: string;
}

export interface InboxListFilter {
  kind?: InboxKind | "all";
  archived?: boolean | "all";
  done?: boolean | "all";
  query?: string;
}

export interface InboxCounts {
  total: number;
  active: number;
  open: number;
  archived: number;
  done: number;
  byKind: Record<InboxKind, number>;
}

export interface InboxListResult {
  items: InboxItem[];
  counts: InboxCounts;
}

export interface InboxAddInput {
  kind: InboxKind;
  text: string;
  title?: string;
  source?: InboxSource;
  tags?: string[];
  done?: boolean;
  archived?: boolean;
  sessionPath?: string;
  workspace?: string;
}

export interface InboxUpdateInput {
  kind?: InboxKind;
  text?: string;
  title?: string | null;
  source?: InboxSource;
  tags?: string[];
  done?: boolean;
  archived?: boolean;
  sessionPath?: string | null;
  workspace?: string | null;
}

export interface InboxDeleteResult {
  removed: boolean;
  id: string;
}

export interface InboxClearArchivedResult {
  removed: number;
}

export type FocusPhase = "focus" | "short_break" | "long_break";

export interface FocusActiveRecord {
  id: string;
  label?: string;
  taskId?: string;
  plannedMinutes: number;
  breakMinutes: number;
  startedAt: number;
  endsAt: number;
  pausedAt?: number;
  pausedTotalMs: number;
  phase: FocusPhase;
  sessionPath?: string;
}

export interface FocusActiveState extends FocusActiveRecord {
  remainingMs: number;
  elapsedMs: number;
  totalMs: number;
  paused: boolean;
  expired: boolean;
}

export interface FocusHistoryEntry {
  id: string;
  label?: string;
  taskId?: string;
  sessionPath?: string;
  startedAt: number;
  endedAt: number;
  plannedMinutes: number;
  actualMinutes: number;
  completed: boolean;
  phase: FocusPhase;
  breakMinutes?: number;
}

export interface FocusStats {
  now: number;
  todaySessions: number;
  todayMinutes: number;
  weekSessions: number;
  weekMinutes: number;
  totalSessions: number;
  totalMinutes: number;
  streakDays: number;
  abandoned: number;
  abandonedToday: number;
}

export interface FocusSnapshot {
  now: number;
  active: FocusActiveState | null;
  history: FocusHistoryEntry[];
  stats: FocusStats;
}

export interface FocusMutationResult extends FocusSnapshot {
  finalized?: FocusHistoryEntry | null;
  completed?: boolean;
  breakMinutes?: number;
}

export interface FocusStartInput {
  label?: string;
  taskId?: string;
  plannedMinutes?: number;
  breakMinutes?: number;
  sessionPath?: string;
}

export interface FocusBreakInput {
  label?: string;
  taskId?: string;
  breakMinutes?: number;
  long?: boolean;
  sessionPath?: string;
}

export interface FocusHistoryResult {
  entries: FocusHistoryEntry[];
  stats: FocusStats;
}

export type RoutineTrigger =
  | { type: "interval"; intervalMinutes: number }
  | { type: "daily"; time: string }
  | { type: "weekly"; days: number[]; time: string };

export type RoutineAction =
  | { type: "prompt_session"; sessionPath?: string; prompt: string }
  | { type: "inbox_note"; text: string; kind?: InboxKind }
  | { type: "notify"; title: string; body: string };

export type RoutineRunStatus = "ok" | "error" | "skipped";

export interface Routine {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  trigger: RoutineTrigger;
  action: RoutineAction;
  workspace?: string;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  lastRunStatus?: RoutineRunStatus;
  lastError?: string;
  nextRunAt?: string;
}

export interface RoutineInput {
  name: string;
  description?: string | null;
  trigger: RoutineTrigger;
  action: RoutineAction;
  workspace?: string | null;
  enabled?: false;
}

export interface RoutineUpdateInput {
  name?: string;
  description?: string | null;
  trigger?: RoutineTrigger;
  action?: RoutineAction;
  workspace?: string | null;
}

export interface RoutineListResult {
  routines: Routine[];
  maxRoutines: number;
  schedulerRunning: boolean;
  tickIntervalMs: number;
}

export interface RoutineHistoryMeta {
  actionType: "prompt_session" | "inbox_note" | "notify";
  sessionPath?: string;
  workspace?: string;
  chars?: number;
}

export interface RoutineHistoryEntry {
  id: string;
  routineId: string;
  routineName: string;
  startedAt: string;
  finishedAt: string;
  status: RoutineRunStatus;
  errorCode?: string;
  meta: RoutineHistoryMeta;
}

export interface RoutineRunResult {
  ok: boolean;
  routineId: string;
  routineName: string;
  status: RoutineRunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  errorCode?: string;
  error?: string;
  entry: RoutineHistoryEntry;
  routine: Routine;
}

export interface RoutineHistoryQuery {
  routineId?: string;
  status?: RoutineRunStatus | "all";
  limit?: number;
}

export interface RoutineHistoryResult {
  entries: RoutineHistoryEntry[];
  total: number;
  limit: number;
  maxEntries: number;
  maxBytes: number;
}

export interface RoutinesStatus {
  loaded: boolean;
  loading: boolean;
  schedulerRunning: boolean;
  maxRoutines: number;
  error: string | null;
}

export type VaultSecretCategory = "api_key" | "token" | "env" | "other";
export type VaultCategory = VaultSecretCategory;

export interface VaultSecretMetadata {
  id: string;
  name: string;
  description?: string;
  category: VaultSecretCategory;
  env: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface VaultStatus {
  available: boolean;
  backend: string;
  count: number;
  envEnabledCount: number;
  maxSecrets: number;
  path: string;
}

export interface VaultSetInput {
  id?: string;
  name: string;
  value?: string;
  description?: string | null;
  category?: VaultSecretCategory;
  env?: boolean;
}

export interface VaultListResult {
  ok?: boolean;
  secrets: VaultSecretMetadata[];
  status: VaultStatus;
  errorCode?: string;
  error?: string;
}

export interface VaultSetResult {
  ok: boolean;
  secret?: VaultSecretMetadata;
  status?: VaultStatus;
  errorCode?: string;
  error?: string;
}

export interface VaultDeleteResult {
  ok: boolean;
  deleted?: boolean;
  id?: string;
  status?: VaultStatus;
  errorCode?: string;
  error?: string;
}

export type AccessProtocol = "ssh" | "sftp" | "ftp" | "ftps";
export type AccessAuthMethod = "password" | "privateKey" | "agent";

export interface AccessConnectionMetadata {
  id: string;
  protocol: AccessProtocol;
  label: string;
  host: string;
  port: number;
  username: string;
  authMethod: AccessAuthMethod;
  notes?: string;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPassphrase: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AccessVaultStatus {
  available: boolean;
  backend: string;
  count: number;
  maxConnections: number;
  path: string;
}

export interface AccessVaultSaveInput {
  id?: string;
  protocol: AccessProtocol;
  label: string;
  host?: string;
  port?: number;
  username: string;
  authMethod?: AccessAuthMethod;
  notes?: string | null;
  password?: string;
  privateKey?: string;
  passphrase?: string;
}

export interface AccessVaultListResult {
  ok?: boolean;
  connections: AccessConnectionMetadata[];
  status: AccessVaultStatus;
  errorCode?: string;
  error?: string;
}

export interface AccessVaultSaveResult {
  ok: boolean;
  connection?: AccessConnectionMetadata;
  status?: AccessVaultStatus;
  errorCode?: string;
  error?: string;
}

export interface AccessVaultDeleteResult {
  ok: boolean;
  deleted?: boolean;
  id?: string;
  status?: AccessVaultStatus;
  errorCode?: string;
  error?: string;
}

export type BackupSectionId =
  | "preferences"
  | "themes"
  | "locales"
  | "inbox"
  | "routines"
  | "router"
  | "focus"
  | "ide-comments"
  | "plugins"
  | "vault"
  | "access-vault";

export type BackupNonSecretSectionId = Exclude<BackupSectionId, "vault" | "access-vault">;

export interface BackupExportOptions {
  targetPath: string;
  passphrase: string;
  sections?: BackupNonSecretSectionId[];
  includeSecrets?: boolean;
  overwrite?: boolean;
}

export interface BackupExportResult {
  ok: boolean;
  path?: string;
  sizeBytes?: number;
  sections?: BackupSectionId[];
  includeSecrets?: boolean;
  counts?: Partial<Record<BackupSectionId, number>>;
  skipped?: Array<{ section: BackupSectionId; reason: string }>;
  errorCode?: string;
  error?: string;
}

export interface BackupPreviewSection {
  id: BackupSectionId;
  count: number;
  bytes: number;
}

export interface BackupPreview {
  createdAt: string;
  appVersion?: string;
  includeSecrets: boolean;
  sections: BackupPreviewSection[];
  totalBytes: number;
}

export interface BackupPreviewResult {
  ok: boolean;
  preview?: BackupPreview;
  errorCode?: string;
  error?: string;
}

export interface BackupImportOptions {
  filePath: string;
  passphrase: string;
  sections?: BackupSectionId[];
  overwriteSecrets?: boolean;
}

export interface BackupImportResult {
  ok: boolean;
  createdAt?: string;
  applied?: BackupPreviewSection[];
  skipped?: Array<{ section: BackupSectionId; reason: string }>;
  includeSecrets?: boolean;
  vaultImported?: boolean;
  accessVaultImported?: boolean;
  counts?: Partial<Record<BackupSectionId, number>>;
  errorCode?: string;
  error?: string;
}

export interface RouterPreviewRequest extends RouterRouteInput {
  availableModels?: RouterAvailableModel[];
}

export interface RouterRecordUsageInput {
  provider: string;
  modelId: string;
  sessionId?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  estimated?: boolean;
  durationMs?: number;
}

export interface RouterRecordUsageResult {
  ok: boolean;
  entry?: RouterUsageEntry;
  count?: number;
  summary?: RouterUsageSummaryResult;
  errorCode?: string;
  error?: string;
}

export interface RouterResetUsageResult {
  ok: boolean;
  cleared: number;
  summary?: RouterUsageSummaryResult;
  errorCode?: string;
  error?: string;
}

export type SttProvider = "auto" | "telegram-tinyasr" | "whisper-cpp";
export type SttConcreteProvider = "telegram-tinyasr" | "whisper-cpp";

export interface SttTinyasrConfig {
  binPath?: string;
  modelDir?: string;
  modelPack?: string;
}

export interface SttWhisperConfig {
  binPath?: string;
  modelPath?: string;
}

export interface SttConfig {
  version: 1;
  provider: SttProvider;
  fallbackEnabled: boolean;
  language: string;
  autoSend: boolean;
  tinyasr: SttTinyasrConfig;
  whisper: SttWhisperConfig;
}

export interface SttAttempt {
  provider: SttConcreteProvider;
  ok: boolean;
  skipped?: boolean;
  code?: string;
  error?: string;
  elapsedMs?: number;
}

export interface SttTranscribeInput {
  wavBase64: string;
  language?: string;
  providerOverride?: SttConcreteProvider;
}

export interface SttTranscribeSuccess {
  ok: true;
  text: string;
  provider: SttConcreteProvider;
  language?: string;
  durationMs: number;
  elapsedMs: number;
  attempts: SttAttempt[];
}

export interface SttTranscribeFailure {
  ok: false;
  code: string;
  error: string;
  durationMs?: number;
  elapsedMs?: number;
  attempts: SttAttempt[];
}

export type SttTranscribeResult = SttTranscribeSuccess | SttTranscribeFailure;

export interface SttProviderStatus {
  id: SttConcreteProvider;
  label: string;
  available: boolean;
  binFound: boolean;
  binPath?: string;
  binSource?: "env" | "config" | "path";
  modelFound: boolean;
  modelPath?: string;
  modelDir?: string;
  modelPack?: string;
  installedModels?: string[];
  errorCode?: "TINYASR_UNAVAILABLE" | "WHISPER_UNAVAILABLE" | "MODEL_MISSING";
  error?: string;
}

export interface SttStatus {
  localOnly: true;
  config: SttConfig;
  autoSend: boolean;
  chain: SttConcreteProvider[];
  activeChain: SttConcreteProvider[];
  modelsDir: string;
  tinyasr: SttProviderStatus;
  whisper: SttProviderStatus;
}

export interface SttDownloadInput {
  pack?: string;
  /** Ask the main process to install the local TinyASR runtime together with the model pack. */
  installBinary?: boolean;
}

export interface SttDownloadSuccess {
  ok: true;
  pack: string;
  filePath: string;
  modelDir: string;
  bytes: number;
  binaryPath?: string;
  binDir?: string;
  binaryBytes?: number;
  helpers?: string[];
  platform?: string;
}

export interface SttDownloadFailure {
  ok: false;
  code: string;
  error: string;
}

export type SttDownloadResult = SttDownloadSuccess | SttDownloadFailure;

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  piBinary: string;
  piRuntime?: "embedded" | "external" | "missing";
  piVersion?: string;
  piEntry?: string;
  piNodeVersion?: string;
  piExtensions?: string[];
  piProviderBundled?: boolean;
  agentDir: string;
  sessionRoot: string;
  homeDir?: string;
  legacyAgentDir?: string;
  legacySessionRoot?: string;
  userData: string;
}

export interface MigrationResult {
  source: string;
  destination: string;
  copied: number;
  skipped: number;
  total: number;
}

export interface MigrationInfo {
  legacyAgentDir: string;
  legacySessionRoot: string;
  nookAgentDir: string;
  nookSessionRoot: string;
  legacyAvailable: boolean;
  legacySessionCount: number;
  nookSessionCount: number;
}

export interface SessionInfo {
  path: string;
  id: string;
  name: string | null;
  title: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  preview: string;
  size: number;
  parentSession?: string;
}

export interface GitFileChange {
  path: string;
  origPath?: string;
  index: string;
  worktree: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  additions: number | null;
  deletions: number | null;
  stagedAdditions: number | null;
  stagedDeletions: number | null;
  worktreeAdditions: number | null;
  worktreeDeletions: number | null;
  binary: boolean;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  refs: string[];
}

export interface GitRemote {
  name: string;
  url: string;
}

export interface GitBranch {
  name: string;
  current: boolean;
  upstream: string;
  hash: string;
}

export interface GitStash {
  ref: string;
  message: string;
}

export interface GitStats {
  files: number;
  additions: number;
  deletions: number;
}

export interface GitInfo {
  available: boolean;
  isRepo: boolean;
  error?: string;
  root?: string;
  branch: string;
  head: string;
  detached: boolean;
  upstream: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  changedCount: number;
  insertions: number;
  deletions: number;
  stats: GitStats;
  commits: GitCommit[];
  remotes: GitRemote[];
  branches: GitBranch[];
  tags: string[];
  stashes: GitStash[];
  fetchedAt: number;
}

export interface GitQuickInfo {
  available: boolean;
  isRepo: boolean;
  error?: string;
  root?: string;
  branch: string;
  head: string;
  detached: boolean;
  upstream: string;
  ahead: number;
  behind: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  changedCount: number;
  insertions: number;
  deletions: number;
  fetchedAt: number;
}

export interface GitFileDiff {
  path: string;
  staged: boolean;
  untracked: boolean;
  binary: boolean;
  truncated: boolean;
  diff: string;
}

export interface GitCommitDiff {
  hash: string;
  binary: boolean;
  truncated: boolean;
  diff: string;
}

export type SwarmIsolation = "shared" | "readonly" | "worktree";
export type SwarmAgentStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "aborted"
  | "cancelled"
  | "recalled"
  | "skipped";
export type SwarmGroupStatus = "running" | "completed" | "failed" | "cancelled" | "aborted";

export interface SwarmUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface SwarmInterimSummary {
  at: number;
  turns: number;
  text: string;
}

export interface SwarmFinalReport {
  outcome: string;
  changes: string[];
  verification: string[];
  evidence: string[];
  risks: string[];
  nextSteps: string[];
  structured: boolean;
}

export interface SwarmTimelineEvent {
  seq: number;
  groupId: string;
  agentId?: string;
  displayName?: string;
  recordType: string;
  timestamp: number;
  role?: string;
  toolName?: string;
  toolCallId?: string;
  argsPreview?: string;
  argsTruncated?: boolean;
  toolCalls?: number;
  usage?: SwarmUsage;
  cost?: number;
  stopReason?: string;
  errorMessage?: string;
  isError?: boolean;
  message?: string;
  textPreview?: string;
  extensionMs?: number;
  extensionCount?: number;
  timeoutMs?: number;
  provisional?: string;
  status?: string;
  reason?: string;
  partial?: boolean;
  attempt?: number;
  maxAttempts?: number;
  delayMs?: number;
}

export interface SwarmTranscriptEvent {
  id: string;
  kind: "user" | "assistant" | "thinking" | "tool_call" | "tool_result" | "error" | "meta";
  timestamp: number;
  role?: string;
  text?: string;
  toolName?: string;
  toolCallId?: string;
  args?: string;
  output?: string;
  isError?: boolean;
  stopReason?: string;
  errorMessage?: string;
  model?: string;
  provider?: string;
  usage?: SwarmUsage;
  cost?: number;
}

export interface SwarmTranscriptResult {
  sessionPath: string;
  events: SwarmTranscriptEvent[];
  error?: string;
  groupId?: string;
  agentId?: string;
  displayName?: string;
  status?: SwarmAgentStatus;
}

export interface SwarmAgentState {
  id: string;
  groupId: string;
  index: number;
  displayName?: string;
  task: string;
  role: string;
  profileId?: string;
  profileName?: string;
  agentDir?: string;
  phase?: string;
  readOnly?: boolean;
  model?: string;
  provider?: string;
  thinking?: string;
  isolation: SwarmIsolation;
  requestedIsolation?: SwarmIsolation;
  isolationFallback?: string;
  tools: string[];
  cwd: string;
  effectiveCwd?: string;
  worktreePath?: string;
  worktreeRepoRoot?: string;
  worktreeBaseSha?: string;
  worktreeAvailable?: boolean;
  applied?: boolean;
  appliedFiles?: string[];
  discarded?: boolean;
  dependsOn: string[];
  status: SwarmAgentStatus;
  depth: number;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  tokens: SwarmUsage;
  cost: number;
  turns: number;
  toolCalls: number;
  lastText: string;
  output: string;
  error?: string;
  stopReason?: string;
  errorMessage?: string;
  recallReason?: string;
  retryCount?: number;
  maxRetries?: number;
  sessionPath?: string;
  changedFiles: string[];
  activity?: string;
  timeoutMs?: number;
  deadlineAt?: number;
  deadlineExceededAt?: number;
  awaitingDecision?: boolean;
  extensionCount?: number;
  provisionalText?: string;
  interimSummaries?: SwarmInterimSummary[];
  briefWarnings?: string[];
  finalReport?: SwarmFinalReport;
  reportWarnings?: string[];
  outputPreview?: string;
}

export interface SwarmGroupState {
  id: string;
  title: string;
  cwd: string;
  profileId?: string;
  agentDir?: string;
  sessionId?: string;
  sessionPath?: string;
  phase?: string;
  readOnly?: boolean;
  createdAt: number;
  updatedAt: number;
  endedAt?: number;
  status: SwarmGroupStatus;
  concurrency: number;
  maxDepth: number;
  depth: number;
  tokenBudget?: number;
  costBudgetUsd?: number;
  tokens: SwarmUsage;
  cost: number;
  error?: string;
  awaitingDecision?: boolean;
  partial?: boolean;
  agents: SwarmAgentState[];
}

export interface CheckpointFileStat {
  path: string;
  status: string;
  additions: number | null;
  deletions: number | null;
}

export interface CheckpointInfo {
  id: string;
  sessionId: string;
  sessionFile?: string;
  toolName?: string;
  toolCallId?: string;
  entryId?: string;
  label: string;
  cwd: string;
  repoRoot: string;
  createdAt: number;
  tree: string;
  commit: string;
  parentCommit: string | null;
  ref: string;
  files: CheckpointFileStat[];
  additions: number;
  deletions: number;
  fileCount: number;
  deduped?: boolean;
  restoredFromId?: string;
  restoredFromLabel?: string;
  restoredFiles?: string[];
}

export interface CheckpointDiff {
  checkpointId: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
  files: CheckpointFileStat[];
}

export interface CheckpointPairDiff {
  fromId: string;
  toId: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
}

export interface RestoreCheckpointResult {
  restored: CheckpointInfo;
  safety: CheckpointInfo;
  restoredFiles: string[];
  deletedFiles: string[];
  mode?: "full" | "files";
  files?: string[];
}

export interface WorktreeDiffResult {
  ok: boolean;
  diff: string;
  binary: boolean;
  truncated: boolean;
  files: string[];
  error?: string;
}

export interface SwarmApplyResult {
  ok: boolean;
  appliedFiles: string[];
  safetyCheckpointId?: string;
  conflicts?: string[];
  error?: string;
  agent?: SwarmAgentState;
}

export interface SwarmApplyGroupResult {
  ok: boolean;
  appliedFiles: string[];
  appliedAgents: string[];
  safetyCheckpointId?: string;
  conflicts?: string[];
  error?: string;
  group?: SwarmGroupState;
}

export interface SwarmRecord extends Partial<SwarmTimelineEvent> {
  type: "swarm:record";
  groupId: string;
  agentId?: string;
  recordType: string;
  [key: string]: any;
}

export interface MemoryFileInfo {
  name: string;
  size: number;
  mtime: string;
  core: boolean;
  kind: "memory" | "agents";
  protected: boolean;
  exists: boolean;
}

export interface MemoryFactSummary {
  id: string;
  title: string;
  tags: string[];
  updatedAt: number;
  bodyChars: number;
}

export interface MemoryFact extends MemoryFactSummary {
  body: string;
  createdAt: number;
}

export interface MemorySearchResult {
  id: string;
  title: string;
  tags: string[];
  updatedAt: number;
  snippet: string;
}

export interface MemoryIndexInfo {
  factCount: number;
  indexBytes: number;
  indexText: string;
  warning: string | null;
  updatedAt: number | null;
  docs: MemoryFileInfo[];
  archiveDir: string | null;
}

export interface Prefs {
  windowBounds?: { x?: number; y?: number; width: number; height: number; maximized?: boolean };
  lastSessionPath?: string | null;
  lastWorkspace?: string | null;
  recentWorkspaces?: string[];
  piBinary?: string;
  agentDir?: string;
  ui?: Partial<UiPrefs>;
  help?: HelpState;
  updates?: { autoCheck?: boolean };
  profiles?: Record<
    string,
    {
      lastSessionPath?: string | null;
      lastWorkspace?: string | null;
      recentWorkspaces?: string[];
      themeId?: string;
    }
  >;
}

export interface ToolExecution {
  id: string;
  name: string;
  args?: any;
  status: "running" | "done" | "error";
  partialText?: string;
  partialContent?: any[];
  resultContent?: any[];
  resultText?: string;
  details?: any;
  isError?: boolean;
  durationMs?: number;
}

export interface UIMessage {
  key: string;
  role: string;
  content: any;
  timestamp: number;
  streaming?: boolean;
  model?: string;
  provider?: string;
  stopReason?: string;
  errorMessage?: string;
  usage?: any;
  thinkingLevel?: string;
  toolCallId?: string;
  toolName?: string;
  details?: any;
  isError?: boolean;
  customType?: string;
  display?: boolean;
  command?: string;
  output?: string;
  exitCode?: number;
  summary?: string;
  fromId?: string | null;
  tokensBefore?: number;
  nestedCalls?: any;
}

export interface SessionHistoryResult {
  sessionPath: string;
  sessionId: string | null;
  title: string;
  messages: UIMessage[];
  truncated: boolean;
  branchEntries: number;
  userMessages: number;
  corruptLines: number;
  sizeBytes: number;
  payloadBytes: number;
}

export interface SessionChatHistoryState {
  sessionPath: string | null;
  messages: UIMessage[];
  truncated: boolean;
  branchEntries: number;
  userMessages: number;
  loading: boolean;
  error: string | null;
  loadedAt: number;
}

export interface TodoItem {
  id: number;
  title: string;
  details: string;
  status: "pending" | "in_progress" | "done" | "blocked";
  report?: string;
  updatedAt?: number;
  startedAt?: number;
  completedAt?: number;
}

export type AgentMode = "ask" | "plan" | "build";

export interface PlanState {
  active: boolean;
  mode: AgentMode;
  plan: string;
  title: string;
  updatedAt: number | null;
}

export interface ExtensionDialog {
  id: string;
  method: "select" | "confirm" | "input" | "editor";
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeout?: number;
}

export interface ToastItem {
  id: string;
  message: string;
  type: "info" | "warning" | "error";
  action?: {
    label: string;
    onClick: () => void;
  };
}

export interface StatusItem {
  key: string;
  text: string;
}

export interface ModelInfo {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  contextWindow?: number;
  input?: string[];
  [key: string]: any;
}

export interface RpcCommandItem {
  name: string;
  description?: string;
  source?: string;
  sourceInfo?: any;
}

export interface QueueState {
  steering: string[];
  followUp: string[];
}

export interface SessionStats {
  sessionFile?: string;
  sessionId?: string;
  userMessages?: number;
  assistantMessages?: number;
  toolCalls?: number;
  toolResults?: number;
  totalMessages?: number;
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost?: number;
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null; estimated?: boolean };
}

export interface ContextBreakdownRequest {
  sessionPath?: string | null;
  cwd?: string;
  model?: { provider?: string; id?: string; contextWindow?: number } | null;
  contextWindow?: number;
  usage?: { tokens?: number | null; contextWindow?: number; percent?: number | null; estimated?: boolean } | null;
  compaction?: { enabled?: boolean; reserveTokens?: number; keepRecentTokens?: number; limit?: number } | null;
  refresh?: boolean;
}

export interface RpcRecord {
  type: string;
  [key: string]: any;
}

export interface TerminalSessionInfo {
  id: string;
  cwd: string;
  shell: string;
  pid: number;
  cols: number;
  rows: number;
}

export interface TerminalDataEvent {
  id: string;
  data: string;
}

export interface TerminalExitEvent {
  id: string;
  exitCode: number;
  signal?: number;
}

export interface RemoteImageFetchResult {
  ok: boolean;
  url: string;
  finalUrl?: string;
  mimeType?: string;
  bytes?: number;
  dataUrl?: string;
  cached?: boolean;
  error?: string;
}

export interface WorkspaceFileList {
  files: string[];
  truncated: boolean;
}

export interface WorkspaceFileReadResult {
  path: string;
  relativePath: string;
  name: string;
  size: number;
  mimeType: string;
  kind: "image" | "text" | "binary";
  text?: string;
  data?: string;
  preview?: string;
  truncated?: boolean;
}

export interface WorkspaceAudioReadResult {
  name: string;
  relativePath: string;
  mimeType: string;
  size: number;
  dataBase64: string;
}

export interface WorkspaceFileOpenResult {
  ok: boolean;
}

export interface StagedAttachment {
  path: string;
  name: string;
  size: number;
  mimeType: string;
}

export interface PromptAttachment {
  id?: string;
  kind: "text" | "binary";
  name: string;
  mimeType: string;
  size: number;
  path?: string;
  relativePath?: string;
  text?: string;
  truncated?: boolean;
}

export interface PromptImageAttachment {
  id?: string;
  kind: "image";
  name: string;
  mimeType: string;
  size: number;
  data: string;
  preview: string;
  path?: string;
  relativePath?: string;
}

export interface PendingEdit {
  role: "user";
  ordinalFromEnd: number;
  text: string;
  images?: { type: "image"; data: string; mimeType: string }[];
}

export type VisualCaptureTab = "screen" | "windows" | "browser" | "paste";

export interface VisualCaptureSource {
  id: string;
  name: string;
  kind: "screen" | "window";
  thumbnailDataUrl: string;
  appIcon?: string;
}

export interface VisualSourceListResult {
  ok: boolean;
  sources: VisualCaptureSource[];
  error?: string;
}

export interface VisualCaptureResult {
  ok: boolean;
  id?: string;
  name?: string;
  kind?: "screen" | "window";
  dataUrl?: string;
  width?: number;
  height?: number;
  bytes?: number;
  error?: string;
  code?: string;
}

export interface VisualClipboardResult {
  ok: boolean;
  bytes?: number;
  error?: string;
}

export interface SaveCaptureResult {
  ok: boolean;
  id?: string;
  name?: string;
  path?: string;
  dataUrl?: string;
  bytes?: number;
  width?: number;
  height?: number;
  createdAt?: number;
  error?: string;
}

export interface VisualBrowserElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisualBrowserElement {
  tagName: string;
  selector: string;
  text: string;
  role?: string;
  ariaLabel?: string;
  rect: VisualBrowserElementRect;
  pageUrl: string;
  pageTitle: string;
}

export interface VisualBrowserPickResult {
  ok: boolean;
  cancelled?: boolean;
  metadata?: VisualBrowserElement;
  screenshotDataUrl?: string;
  width?: number;
  height?: number;
  bytes?: number;
  caption?: string;
  error?: string;
  code?: string;
}

export interface VisualComposerAttachment {
  name: string;
  mimeType: string;
  dataUrl: string;
  caption?: string;
  seq: number;
}

export interface RecallSearchResult {
  sessionPath: string;
  sessionId: string;
  sessionTitle: string;
  cwd: string | null;
  entryId: string;
  role: string;
  timestamp: string | null;
  text: string;
  toolName: string | null;
  toolCallId: string | null;
  kind: string;
  toolArgs: string | null;
  checkpointId: string | null;
  customType: string | null;
  snippet: string;
  score: number;
}

export interface RecallSearchPayload {
  query: string;
  workspace?: string | null;
  role?: string | null;
  tool?: string | null;
  sessionPath?: string | null;
  from?: string | null;
  to?: string | null;
  kind?: string | null;
  cursor?: string | number | null;
  limit?: number;
}

export interface RecallSearchPage {
  results: RecallSearchResult[];
  nextCursor: string | null;
  total: number;
}

export interface RecallExportResult {
  canceled: boolean;
  filePath?: string;
  count?: number;
  format?: "json" | "md";
}

export type FlightEventKind =
  | "message"
  | "tool_call"
  | "tool_result"
  | "checkpoint"
  | "plan"
  | "todo"
  | "mode"
  | "swarm"
  | "compaction"
  | "model"
  | "thinking"
  | "custom";

export type FlightEventGroup = "messages" | "tools" | "files" | "state";

export interface FlightEventSummary {
  id: string;
  sessionPath: string;
  entryId: string | null;
  parentId: string | null;
  ts: number;
  timestamp: string;
  kind: FlightEventKind;
  group: FlightEventGroup;
  role: string;
  title: string;
  summary: string;
  toolName?: string | null;
  toolCallId?: string | null;
  checkpointId?: string | null;
  status?: string | null;
  customType?: string | null;
}

export interface FlightEventDetailData {
  text?: string;
  args?: string;
  result?: string;
  details?: string;
  customData?: string;
  plan?: string;
  todo?: Array<{ id?: string; title?: string; status?: string; details?: string; report?: string }>;
  mode?: string;
  checkpoint?: CheckpointInfo | null;
}

export interface FlightEventDetailResult {
  event: FlightEventSummary;
  detail: FlightEventDetailData;
}

export interface FlightTimelineResult {
  sessionPath: string;
  sessionId: string | null;
  title: string;
  cwd: string | null;
  leafId: string | null;
  events: FlightEventSummary[];
  nextCursor: string | null;
  total: number;
  filteredTotal: number;
  filter: string;
  limit: number;
  checkpointsLinked: number;
  branchEntries: number;
}

export interface RecallStats {
  sessions: number;
  messages: number;
  dbBytes: number;
  dbPath: string;
  indexedAt: number | null;
  indexing?: boolean;
  progress?: RecallProgress | null;
}

export interface RecallProgress {
  phase: "scanning" | "indexing" | "done" | "error";
  current: number;
  total: number;
  file?: string;
  sessions: number;
  messages: number;
  error?: string;
  indexing?: boolean;
}

export interface RecallJumpTarget {
  sessionPath: string;
  entryId: string;
  role: string;
  text: string;
  timestamp?: string | null;
  toolName?: string | null;
  toolCallId?: string | null;
  sessionTitle?: string;
  sessionId?: string;
  cwd?: string | null;
}

export interface RecallJump extends RecallJumpTarget {
  seq: number;
}

export interface ChatJump {
  key: string;
  seq: number;
}

export interface BrowserSettings {
  homepage: string;
  searchProvider: string;
  profile: string;
  stealth: boolean;
  proxy: string;
  locale: string;
  timezone: string;
  downloads: boolean;
}

export interface BrowserTabInfo {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  createdAt: number;
  error: string | null;
  isActive: boolean;
}

export interface BrowserBounds {
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserState {
  tabs: BrowserTabInfo[];
  activeTabId: string | null;
  viewVisible: boolean;
  bounds: BrowserBounds | null;
  settings: BrowserSettings;
}

export interface BrowserHistoryEntry {
  id: number;
  url: string;
  title: string;
  visitedAt: number;
  domain: string;
}

export interface BrowserFindResult {
  matches: number;
  activeMatch: number;
  query: string;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  provider: string;
  domain: string;
}

export interface SearchAttempt {
  provider: string;
  ok: boolean;
  ms: number;
  count: number;
  error?: string;
  skipped?: boolean;
}

export interface SearchQueryResult {
  ok: boolean;
  query: string;
  provider: string;
  results: SearchResultItem[];
  attempts: SearchAttempt[];
  cached: boolean;
  tookMs: number;
  errors: string[];
}

export interface PublicProviderInfo {
  id: string;
  label: string;
  configured: boolean;
  enabled: boolean;
  source: "config" | "env" | "none";
  keyMasked: string;
  baseUrl: string;
  needsKey: boolean;
}

export interface PublicSearchConfig {
  order: string[];
  providers: PublicProviderInfo[];
  scrape: { hostedOptIn: boolean; timeoutMs: number; maxBytes: number };
  configPath: string;
  parseError: string | null;
}

export interface ProviderTestResult {
  ok: boolean;
  provider: string;
  ms: number;
  count: number;
  error?: string;
  titles?: string[];
}

export interface BrowserBridgeInfo {
  url: string;
  token: string;
}

export interface ScrapePageResult {
  url: string;
  finalUrl: string;
  title: string;
  byline: string;
  excerpt: string;
  markdown: string;
  text: string;
  links: Array<{ text: string; url: string }>;
  contentType: string;
  bytes: number;
  truncated: boolean;
  hosted: boolean;
  fetchedAt: number;
}

export interface CompactionSettingsResult {
  modelKey: string | null;
  provider: string;
  modelId: string;
  contextWindow: number;
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  limit: number;
  hasOverride: boolean;
  override: { reserveTokens?: number; keepRecentTokens?: number } | null;
  globals: {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
  };
  defaults: {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
  };
}

export type PiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface PiSettingsSnapshot {
  path: string;
  exists: boolean;
  defaultProvider: string | null;
  defaultModel: string | null;
  defaultThinkingLevel: PiThinkingLevel;
  hideThinkingBlock: boolean;
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  cacheWarming: "off" | "streaming" | "idle";
  enabledModels: string[] | null;
}

export interface PiSettingsPatch {
  defaultProvider?: string | null;
  defaultModel?: string | null;
  defaultThinkingLevel?: PiThinkingLevel;
  hideThinkingBlock?: boolean;
  steeringMode?: "all" | "one-at-a-time";
  followUpMode?: "all" | "one-at-a-time";
  cacheWarming?: "off" | "streaming" | "idle";
  enabledModels?: string[] | null;
}

export type McpScope = "user" | "project";
export type McpTransportKind = "stdio" | "http";
export type McpServerStatus = "connected" | "error" | "disabled" | "needs-trust";

export interface McpServerInfo {
  name: string;
  scope: McpScope;
  transport: McpTransportKind;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  hasAuth: boolean;
  enabled: boolean;
  exposure: string;
  toolExposure?: string;
  status: McpServerStatus;
  toolCount: number;
  tools: string[];
  error?: string;
  sourcePath: string;
  overriddenByProject?: boolean;
  missingEnv?: string[];
}

export interface McpState {
  cwd: string;
  agentDir: string;
  configPath: string;
  projectConfigPath: string;
  projectTrusted: boolean;
  hasProjectConfig: boolean;
  servers: McpServerInfo[];
  errors: string[];
  autoEnableCodemode?: boolean;
  logTail: string[];
  checkedAt: number;
}

export interface McpSetEnabledResult {
  state: McpState;
  changed: boolean;
  error?: string;
}

export interface LspServerInfo {
  name: string;
  source: "config" | "auto";
  command: string;
  args: string[];
  extensions: string[];
  enabled: boolean;
  availability: "available" | "missing" | "disabled" | "needs-trust";
  hint?: string;
  scope: "user" | "project";
}

export interface LspDiagnosticRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

export interface LspDiagnostic {
  range?: LspDiagnosticRange;
  severity: number;
  code?: string | number;
  source?: string;
  message: string;
}

export interface LspFileDiagnostics {
  path: string;
  relativePath: string;
  server: string;
  diagnostics: LspDiagnostic[];
  errors: number;
  warnings: number;
  infos: number;
  updatedAt: number;
  timedOut?: boolean;
}

export interface LspDiagnosticsSummary {
  cwd: string;
  servers: LspServerInfo[];
  files: LspFileDiagnostics[];
  errors: number;
  warnings: number;
  infos: number;
  updatedAt: number;
  projectTrusted: boolean;
  hasProjectConfig: boolean;
  configPath: string;
  projectConfigPath: string;
  configErrors: string[];
}

export interface LspFileCheckResult extends LspFileDiagnostics {
  available: boolean;
  reason?: string;
  tookMs: number;
}

export interface SkillEntry {
  id: string;
  name: string;
  description: string;
  path: string;
  dir: string;
  source: "user" | "project" | "package" | "agents" | "settings" | "builtin";
  sourceLabel: string;
  scope: "user" | "project" | "package" | "builtin";
  enabled: boolean;
  alwaysOn?: boolean;
  disableModelInvocation: boolean;
  license?: string;
  compatibility?: string;
  status: "ok" | "invalid";
  errors: string[];
  warnings: string[];
  size: number;
  mtimeMs: number;
}

export interface SkillSourceInfo {
  label: string;
  path: string;
  kind: SkillEntry["source"];
  exists: boolean;
  trusted: boolean;
  count: number;
}

export interface SkillsState {
  cwd: string;
  skills: SkillEntry[];
  sources: SkillSourceInfo[];
  errors: string[];
  projectTrusted: boolean;
  hasUntrustedProjectSkills: boolean;
  scannedAt: number;
  tookMs: number;
  cacheHits: number;
}

export interface SkillFileResult {
  path: string;
  content: string;
  truncated: boolean;
  bytes: number;
}

export interface SkillSetEnabledResult {
  state: SkillsState;
  changed: boolean;
  error?: string;
}

export interface RemotePairingCreateResult {
  ok: boolean;
  code?: string;
  platform?: RemotePlatform;
  expiresAt?: number;
  ttlMs?: number;
  errorCode?: string;
  error?: string;
}

export interface RemoteConfigUpdateResult {
  ok: boolean;
  config?: RemotePublicConfig;
  status?: RemoteManagerStatus;
  errorCode?: string;
  error?: string;
}

export interface RemoteDeviceListResult {
  devices: RemoteDevicePublic[];
}

export interface RemoteDeviceRevokeResult {
  ok: boolean;
  device?: RemoteDevicePublic;
  status?: RemoteManagerStatus;
  errorCode?: string;
  error?: string;
}

export type RemoteAuditListResult = RemoteAuditQueryResult;

export interface RemoteAdapterListResult {
  adapters: RemoteAdapterStatus[];
}

export interface RemoteAdapterMutationResult {
  ok: boolean;
  adapter?: RemoteAdapterStatus;
  status?: RemoteManagerStatus;
  errorCode?: string;
  error?: string;
}

export interface RemoteAdapterConfigUpdateResult extends RemoteAdapterMutationResult {
  config?: RemotePublicConfig;
}

export interface RemoteAdapterSecretClearResult extends RemoteAdapterMutationResult {
  cleared?: boolean;
}

export interface RemoteAdapterActionResult extends RemoteAdapterMutationResult {
  detail?: string;
}

export interface HelpStateResult {
  state: HelpState;
  autoOpen?: HelpAutoOpenDecision | null;
  latestOnboardingVersion?: string;
  latestWhatsNewVersion?: string;
}

export interface HelpUpdateResult {
  state: HelpState;
  latestOnboardingVersion?: string;
  latestWhatsNewVersion?: string;
}

declare global {
  interface Window {
    piDesktop: {
      appInfo: () => Promise<AppInfo>;
      updates?: {
        state: () => Promise<UpdateState>;
        check: () => Promise<UpdateState>;
        download: () => Promise<UpdateState>;
        cancel: () => Promise<UpdateState>;
        install: () => Promise<UpdateState>;
        openRelease: () => Promise<boolean>;
        onChanged: (callback: (state: UpdateState) => void) => () => void;
      };
      inbox: {
        list: (filters?: InboxListFilter) => Promise<InboxListResult>;
        add: (input: InboxAddInput) => Promise<InboxItem>;
        update: (id: string, patch: InboxUpdateInput) => Promise<InboxItem>;
        toggle: (id: string, done?: boolean) => Promise<InboxItem>;
        archive: (id: string, archived?: boolean) => Promise<InboxItem>;
        delete: (id: string) => Promise<InboxDeleteResult>;
        clearArchived: () => Promise<InboxClearArchivedResult>;
        onChanged: (callback: (payload: unknown) => void) => () => void;
      };
      routines?: {
        list: () => Promise<RoutineListResult>;
        get: (id: string) => Promise<Routine | null>;
        create: (input: RoutineInput) => Promise<Routine>;
        update: (id: string, patch: RoutineUpdateInput) => Promise<Routine>;
        delete: (id: string) => Promise<{ deleted: boolean; id: string }>;
        enable: (id: string, confirm?: boolean) => Promise<Routine>;
        disable: (id: string) => Promise<Routine>;
        run: (id: string) => Promise<RoutineRunResult>;
        history: (query?: RoutineHistoryQuery) => Promise<RoutineHistoryResult>;
        onChanged: (callback: (payload: { reason?: string; id?: string; status?: RoutineRunStatus; enabled?: boolean } | undefined) => void) => () => void;
      };
      focus?: {
        get: () => Promise<FocusMutationResult>;
        start: (input?: FocusStartInput) => Promise<FocusMutationResult>;
        pause: () => Promise<FocusMutationResult>;
        resume: () => Promise<FocusMutationResult>;
        finish: (input?: { completed?: boolean }) => Promise<FocusMutationResult>;
        stop: () => Promise<FocusMutationResult>;
        startBreak: (input?: FocusBreakInput) => Promise<FocusMutationResult>;
        skipBreak: () => Promise<FocusMutationResult>;
        stats: (query?: { now?: number }) => Promise<FocusStats>;
        history: (query?: { limit?: number }) => Promise<FocusHistoryResult>;
        clearHistory: () => Promise<FocusMutationResult>;
        onChanged: (callback: (payload: { reason?: string; id?: string } | undefined) => void) => () => void;
      };
      spotlight: {
        open: () => Promise<{ ok: boolean }>;
        onOpen: (callback: () => void) => () => void;
      };
      quickCapture: {
        open: () => Promise<{ ok: boolean }>;
        onOpen: (callback: () => void) => () => void;
      };
      router?: {
        getConfig: () => Promise<RouterConfig>;
        setConfig: (config: RouterConfig) => Promise<RouterConfig>;
        preview: (input: RouterPreviewRequest) => Promise<RouterRouteResult>;
        usage: (query?: { sessionId?: string | null }) => Promise<RouterUsageSummaryResult>;
        recordUsage: (input: RouterRecordUsageInput) => Promise<RouterRecordUsageResult>;
        resetUsage: () => Promise<RouterResetUsageResult>;
        onChanged: (callback: (payload: { reason?: string } | undefined) => void) => () => void;
      };
      stt?: {
        status: () => Promise<SttStatus>;
        getConfig: () => Promise<SttConfig>;
        setConfig: (config: SttConfig) => Promise<SttConfig>;
        transcribe: (input: SttTranscribeInput) => Promise<SttTranscribeResult>;
        downloadModel: (input: SttDownloadInput) => Promise<SttDownloadResult>;
        cancel: () => Promise<{ cancelled: boolean }>;
        onChanged: (callback: (payload: { reason?: string; pack?: string; step?: string } | undefined) => void) => () => void;
      };
      visual: {
        sources: () => Promise<VisualSourceListResult>;
        captureSource: (payload: { sourceId: string; maxWidth?: number; maxHeight?: number }) => Promise<VisualCaptureResult>;
        saveCapture: (payload: { dataUrl: string; name?: string }) => Promise<SaveCaptureResult>;
        copyClipboard: (dataUrl: string) => Promise<VisualClipboardResult>;
        readClipboard: () => Promise<string | null>;
        deleteCapture: (id: string) => Promise<{ ok: boolean; deleted: boolean; id: string; error?: string }>;
        pickBrowserElement: (payload?: { tabId?: string | null }) => Promise<VisualBrowserPickResult>;
        cancelPick: () => Promise<{ ok: boolean }>;
      };
      context: {
        breakdown: (payload?: ContextBreakdownRequest) => Promise<ContextBreakdownResult>;
      };
      rpc: {
        start: (options: { cwd: string; sessionPath?: string | null }) => Promise<any>;
        command: (command: Record<string, unknown>) => Promise<any>;
        sendPrompt: (text: string) => Promise<boolean>;
        extensionResponse: (record: Record<string, unknown>) => Promise<void>;
        rekey: (sessionPath: string) => Promise<boolean>;
        stop: () => Promise<boolean>;
        onRecord: (callback: (record: RpcRecord) => void) => void;
        onExit: (callback: (info: any) => void) => void;
        onPromptRequest: (callback: (payload: { id: string; text: string }) => void) => () => void;
        respondPromptRequest: (id: string, ok: boolean) => Promise<boolean>;
      };
      sessions: {
        list: () => Promise<SessionInfo[]>;
        busy: () => Promise<string[]>;
        branchState: (sessionPath: string) => Promise<{ plan: { active: boolean; mode?: "ask" | "plan" | "build"; plan: string; title: string; updatedAt: number | null }; todo: any[]; swarmActive?: boolean } | null>;
        history: (sessionPath: string) => Promise<SessionHistoryResult | null>;
        rename: (sessionPath: string, name: string) => Promise<SessionInfo>;
        delete: (sessionPath: string) => Promise<boolean>;
        onChanged: (callback: () => void) => void;
        onBusyChanged: (callback: (paths: string[]) => void) => void;
      };
      dialog: {
        chooseDirectory: () => Promise<string | null>;
      };
      files: {
        list: (cwd: string) => Promise<WorkspaceFileList>;
        read: (payload: { cwd: string; path: string }) => Promise<WorkspaceFileReadResult>;
        stage: (payload: { name: string; mimeType: string; dataBase64: string }) => Promise<StagedAttachment>;
        open: (payload: { cwd: string; path: string }) => Promise<WorkspaceFileOpenResult>;
        readAudio: (payload: { cwd: string; path: string }) => Promise<WorkspaceAudioReadResult>;
      };
      media: {
        fetchImage: (payload: { url: string }) => Promise<RemoteImageFetchResult>;
      };
      profiles: {
        list: () => Promise<AgentProfileListResult>;
        create: (payload: { id?: string; name?: string; description?: string; cloneFrom?: string; cloneMemory?: boolean }) => Promise<AgentProfileInfo>;
        setActive: (id: string) => Promise<{ ok: boolean; activeId: string; profiles?: AgentProfileInfo[] }>;
        remove: (id: string) => Promise<{ ok: boolean; activeId: string; profiles?: AgentProfileInfo[] }>;
        exportJson: (id: string) => Promise<string>;
        importJson: (payload: string) => Promise<AgentProfileInfo>;
        setNookTheme: (payload: { id?: string; theme?: NookTheme | null }) => Promise<{ ok: boolean; profile: AgentProfileInfo; activeId: string; profiles: AgentProfileInfo[] }>;
        onChanged: (callback: (payload: AgentProfileListResult) => void) => () => void;
      };
      nook: {
        presets: {
          list: () => Promise<NookPreset[]>;
          save: (payload: { name?: string; theme?: NookTheme | null }) => Promise<NookPresetsSaveResult>;
          remove: (id: string) => Promise<NookPresetsRemoveResult>;
        };
      };
      providers: {
        catalog: () => Promise<LlmProviderPresetInfo[]>;
        list: () => Promise<LlmProviderListResult>;
        test: (payload: Record<string, unknown>) => Promise<LlmProviderTestResult>;
        save: (payload: Record<string, unknown>) => Promise<LlmProviderSaveResult>;
        remove: (providerId: string) => Promise<{ ok: boolean; providerId: string }>;
        refreshModels: (providerId: string) => Promise<LlmProviderRefreshResult>;
      };
      doctor: {
        run: (payload?: { cwd?: string; live?: boolean }) => Promise<{ report: DoctorReport; text: string }>;
      };
      settings: {
        compaction: {
          get: (payload: { provider: string; modelId: string; contextWindow: number }) => Promise<CompactionSettingsResult>;
          set: (payload: {
            provider: string;
            modelId: string;
            contextWindow: number;
            limit?: number;
            keepRecentTokens?: number;
            reset?: boolean;
          }) => Promise<CompactionSettingsResult>;
        };
        pi: {
          get: () => Promise<PiSettingsSnapshot>;
          set: (patch: PiSettingsPatch) => Promise<PiSettingsSnapshot>;
        };
      };
      memory: {
        list: () => Promise<MemoryFileInfo[]>;
        read: (name: string) => Promise<{ name: string; content: string; core: boolean; kind: "memory" | "agents"; exists: boolean }>;
        write: (name: string, content: string) => Promise<MemoryFileInfo>;
        index: () => Promise<MemoryIndexInfo>;
        facts: {
          list: (options?: { tag?: string; limit?: number }) => Promise<MemoryFactSummary[]>;
          get: (id: string) => Promise<MemoryFact | null>;
          search: (query: string, limit?: number) => Promise<MemorySearchResult[]>;
          add: (payload: { title: string; body: string; tags?: string[] | string }) => Promise<MemoryFact>;
          update: (id: string, patch: { title?: string; body?: string; tags?: string[] | string }) => Promise<MemoryFact>;
          delete: (id: string) => Promise<boolean>;
        };
      };
      recall: {
        search: (payload: RecallSearchPayload) => Promise<RecallSearchResult[]>;
        searchPage: (payload: RecallSearchPayload) => Promise<RecallSearchPage>;
        export: (payload: Omit<RecallSearchPayload, "cursor"> & { format?: "json" | "md"; query?: string }) => Promise<RecallExportResult>;
        stats: () => Promise<RecallStats>;
        reindex: () => Promise<{ started: boolean }>;
        onProgress: (callback: (progress: RecallProgress) => void) => () => void;
      };
      flight: {
        timeline: (payload: { sessionPath: string; cursor?: string | number | null; limit?: number; filter?: string | null }) => Promise<FlightTimelineResult>;
        event: (payload: { sessionPath: string; eventId: string }) => Promise<FlightEventDetailResult | null>;
      };
      browser: {
        state: () => Promise<BrowserState>;
        createTab: (options?: { url?: string; activate?: boolean }) => Promise<BrowserTabInfo>;
        closeTab: (tabId: string) => Promise<boolean>;
        activateTab: (tabId: string) => Promise<BrowserTabInfo>;
        navigate: (payload: { tabId?: string | null; url: string }) => Promise<BrowserTabInfo>;
        openUrl: (payload: { url: string; newTab?: boolean }) => Promise<BrowserTabInfo>;
        goBack: (tabId?: string | null) => Promise<BrowserTabInfo>;
        goForward: (tabId?: string | null) => Promise<BrowserTabInfo>;
        reload: (tabId?: string | null) => Promise<BrowserTabInfo>;
        stop: (tabId?: string | null) => Promise<BrowserTabInfo>;
        setBounds: (layout: BrowserBounds | null) => Promise<boolean>;
        find: (payload: { tabId?: string | null; text: string; forward?: boolean; findNext?: boolean }) => Promise<BrowserFindResult>;
        stopFind: (tabId?: string | null) => Promise<boolean>;
        zoom: (payload: { tabId?: string | null; factor: number }) => Promise<BrowserTabInfo>;
        history: (payload?: { query?: string; limit?: number }) => Promise<BrowserHistoryEntry[]>;
        clearHistory: () => Promise<boolean>;
        getSettings: () => Promise<BrowserSettings>;
        setSettings: (patch: Partial<BrowserSettings>) => Promise<BrowserSettings>;
        bridgeInfo: () => Promise<BrowserBridgeInfo | null>;
        onState: (callback: (state: BrowserState) => void) => () => void;
        onOpenRequested: (callback: () => void) => () => void;
      };
      search: {
        query: (payload: { query: string; provider?: string | null; limit?: number }) => Promise<SearchQueryResult>;
        getConfig: () => Promise<PublicSearchConfig>;
        setConfig: (patch: Record<string, unknown>) => Promise<PublicSearchConfig>;
        testProvider: (payload: { provider: string; query?: string }) => Promise<ProviderTestResult>;
        clearCache: () => Promise<boolean>;
      };
      scrape: {
        page: (payload: { url: string; maxChars?: number; hostedProvider?: "jina" | "firecrawl" | null }) => Promise<ScrapePageResult>;
      };
      migration: {
        info: () => Promise<MigrationInfo>;
        importSessions: () => Promise<MigrationResult>;
      };
      stage: {
        list: (payload?: { cwd?: string }) => Promise<StageTakeListResult>;
        create: (payload: { cwd: string; label?: string; model?: string; prompt?: string }) => Promise<StageCreateResult>;
        diff: (takeId: string) => Promise<StageDiffResult>;
        promote: (payload: { takeId: string; files?: string[]; sessionId?: string }) => Promise<StagePromoteResult>;
        compare: (takeIds: string[]) => Promise<StageCompareResult>;
        discard: (takeId: string) => Promise<StageDiscardResult>;
        onChanged: (callback: () => void) => () => void;
      };
      chronicle: {
        tree: (payload: { sessionPath: string }) => Promise<ChronicleResult>;
      };
      checkpoints: {
        list: (payload?: { cwd?: string; sessionId?: string }) => Promise<CheckpointInfo[]>;
        diff: (id: string) => Promise<CheckpointDiff>;
        diffPair: (payload: { fromId: string; toId: string }) => Promise<CheckpointPairDiff>;
        restore: (payload: { id: string; sessionId?: string; label?: string; files?: string[] }) => Promise<RestoreCheckpointResult>;
        delete: (id: string) => Promise<boolean>;
        onChanged: (callback: () => void) => () => void;
      };
      mcp: {
        state: (payload?: { cwd?: string; refresh?: boolean }) => Promise<McpState>;
        setEnabled: (payload: { cwd?: string; name: string; enabled: boolean }) => Promise<McpSetEnabledResult>;
        reload: (payload?: { cwd?: string }) => Promise<McpState>;
        openConfig: (payload?: { cwd?: string; scope?: "user" | "project" }) => Promise<{ path: string; error?: string }>;
      };
      project: {
        setTrust: (payload: { cwd?: string; trusted: boolean }) => Promise<{ cwd: string; trusted: boolean }>;
      };
      lsp: {
        state: (payload?: { cwd?: string; refresh?: boolean }) => Promise<LspDiagnosticsSummary>;
        diagnostics: (payload: { cwd?: string; path: string; refresh?: boolean }) => Promise<LspFileCheckResult>;
        onChanged: (callback: () => void) => () => void;
      };
      skills: {
        list: (payload?: { cwd?: string; refresh?: boolean }) => Promise<SkillsState>;
        read: (payload: { cwd?: string; path: string }) => Promise<SkillFileResult>;
        setEnabled: (payload: { cwd?: string; path: string; enabled: boolean }) => Promise<SkillSetEnabledResult>;
      };
      swarm: {
        list: () => Promise<SwarmGroupState[]>;
        getGroup: (payload: { groupId: string }) => Promise<SwarmGroupState | null>;
        events: (payload: { groupId: string; limit?: number }) => Promise<SwarmTimelineEvent[]>;
        agentTranscript: (payload: { groupId: string; agentId: string }) => Promise<SwarmTranscriptResult>;
        cancel: (payload: { groupId?: string; agentId?: string }) => Promise<boolean>;
        steer: (payload: { groupId: string; agentId: string; message: string; extensionMs?: number }) => Promise<boolean>;
        extend: (payload: { groupId: string; agentId?: string; extensionMs?: number }) => Promise<{ ok: boolean; error?: string; group?: SwarmGroupState }>;
        recall: (payload: { groupId: string; agentId?: string }) => Promise<{ ok: boolean; recalled: number; error?: string; group?: SwarmGroupState }>;
        agentDiff: (payload: { groupId: string; agentId: string }) => Promise<WorktreeDiffResult>;
        apply: (payload: { groupId: string; agentId: string; files?: string[] }) => Promise<SwarmApplyResult>;
        applyGroup: (payload: { groupId: string; agentIds?: string[] }) => Promise<SwarmApplyGroupResult>;
        discard: (payload: { groupId: string; agentId: string }) => Promise<{ ok: boolean; error?: string }>;
        onState: (callback: (groups: SwarmGroupState[]) => void) => void;
        onRecord: (callback: (record: SwarmRecord) => void) => void;
      };
      terminal: {
        create: (options: { cwd?: string; cols?: number; rows?: number }) => Promise<TerminalSessionInfo>;
        write: (id: string, data: string) => Promise<boolean>;
        resize: (id: string, cols: number, rows: number) => Promise<boolean>;
        kill: (id: string) => Promise<boolean>;
        onData: (callback: (event: TerminalDataEvent) => void) => () => void;
        onExit: (callback: (event: TerminalExitEvent) => void) => () => void;
      };
      git: {
        info: (cwd: string) => Promise<GitInfo>;
        quick: (cwd: string) => Promise<GitQuickInfo>;
        diff: (payload: { cwd: string; path: string; staged?: boolean; untracked?: boolean; origPath?: string }) => Promise<GitFileDiff>;
        commit: (payload: { cwd: string; hash: string }) => Promise<GitCommitDiff>;
      };
      app: {
        relaunch: () => Promise<boolean>;
        onOpenRequest?: (callback: (request: AppOpenRequest) => void) => () => void;
      };
      prefs: {
        get: () => Promise<Prefs>;
        update: (patch: Record<string, unknown>) => Promise<Prefs>;
        ui: {
          get: () => Promise<UiPrefs>;
          set: (patch: Partial<UiPrefs>) => Promise<UiPrefs>;
        };
      };
      help?: {
        get: () => Promise<HelpStateResult>;
        update: (patch: HelpStatePatch) => Promise<HelpUpdateResult>;
      };
      themes: {
        list: () => Promise<ThemeListResult>;
        save: (payload: ThemeSaveInput) => Promise<ThemeSaveResult>;
        delete: (themeId: string) => Promise<ThemeDeleteResult>;
        import: (payload: ThemeImportPayload) => Promise<ThemeImportResult>;
        export: (payload?: ThemeExportPayload) => Promise<ThemeExportResult>;
        setActive: (themeId: string) => Promise<ThemeListResult>;
        preview: (payload: { theme: ThemeRecord; timeoutMs?: number }) => Promise<{ action: "keep" | "discard" }>;
        previewRespond: (payload: ThemePreviewResponse) => Promise<{ ok: boolean; previewId?: string; action?: "keep" | "discard"; code?: "PROFILE_CHANGED"; activeProfileId?: string }>;
        onPreview: (callback: (payload: ThemePreviewPayload) => void) => () => void;
        onChanged: (callback: (payload: { activeThemeId?: string } | undefined) => void) => () => void;
        onApplied?: (callback: (payload: ThemeAppliedPayload) => void) => () => void;
      };
      i18n?: {
        list: () => Promise<LocaleListResult>;
        save: (payload: LocaleSaveInput) => Promise<LocaleSaveResult>;
        delete: (id: string) => Promise<LocaleDeleteResult>;
        import: (payload: LocaleImportPayload) => Promise<LocaleImportResult>;
        export: (payload?: LocaleExportPayload) => Promise<LocaleExportResult>;
        onChanged: (callback: (payload: { id?: string; uiLanguage?: string } | undefined) => void) => () => void;
      };
      plugins?: {
        list: () => Promise<PluginListResult>;
        get: (id: string) => Promise<PluginGetResult | null>;
        templates: () => Promise<PluginTemplateListResult>;
        save: (payload: PluginSaveInput) => Promise<PluginSaveResult>;
        delete: (id: string) => Promise<PluginDeleteResult>;
        setEnabled: (payload: PluginSetEnabledInput) => Promise<PluginSetEnabledResult>;
        import: (payload: PluginImportPayload | string) => Promise<PluginImportResult>;
        export: (payload?: PluginExportPayload) => Promise<PluginExportResult>;
        onChanged: (callback: (payload: { restartRequired?: boolean; id?: string; enabled?: boolean; imported?: string[] } | undefined) => void) => () => void;
      };
      remote?: {
        status: () => Promise<RemoteManagerStatus | null>;
        getConfig: () => Promise<RemotePublicConfig | null>;
        setConfig: (patch: RemoteConfigPatch) => Promise<RemoteConfigUpdateResult>;
        createPairingCode: (payload: { platform: RemotePlatform; ttlMs?: number }) => Promise<RemotePairingCreateResult>;
        listDevices: () => Promise<RemoteDeviceListResult>;
        revokeDevice: (deviceId: string) => Promise<RemoteDeviceRevokeResult>;
        listAudit: (query?: RemoteAuditQuery) => Promise<RemoteAuditQueryResult>;
        vaultStatus: () => Promise<RemoteVaultStatus>;
        adapters?: {
          list: () => Promise<RemoteAdapterListResult>;
          updateConfig: (platform: RemotePlatform, config: Record<string, unknown>) => Promise<RemoteAdapterConfigUpdateResult>;
          setSecret: (platform: RemotePlatform, key: string, value: string) => Promise<RemoteAdapterMutationResult>;
          clearSecret: (platform: RemotePlatform, key: string) => Promise<RemoteAdapterSecretClearResult>;
          start: (platform: RemotePlatform) => Promise<RemoteAdapterActionResult>;
          stop: (platform: RemotePlatform) => Promise<RemoteAdapterActionResult>;
          test: (platform: RemotePlatform) => Promise<RemoteAdapterActionResult>;
        };
        onChanged: (callback: (payload: { changedAt?: number } | undefined) => void) => () => void;
      };
      ide: {
        openWindow: (payload: { workspaceRoot: string; filePath?: string }) => Promise<{ opened: boolean; reused?: boolean; workspaceRoot: string }>;
        uiReady: () => Promise<{ workspaceRoot: string; filePath: string | null }>;
        onOpenFile: (callback: (payload: { workspaceRoot: string; filePath: string }) => void) => () => void;
        tree: (workspaceRoot: string) => Promise<IdeTreeResult>;
        read: (payload: { workspaceRoot: string; path: string }) => Promise<IdeFileReadResult>;
        save: (payload: { workspaceRoot: string; path: string; content: string; expectedHash?: string | null }) => Promise<IdeFileSaveResult>;
        comments: {
          list: (payload: { workspaceRoot: string; filePath?: string }) => Promise<IdeComment[]>;
          add: (payload: { workspaceRoot: string; filePath: string; line: number; text: string; anchor?: string }) => Promise<IdeComment>;
          update: (payload: { id: string; text?: string; line?: number; resolved?: boolean }) => Promise<IdeComment>;
          delete: (id: string) => Promise<{ removed: boolean; id: string }>;
        };
        proposals: {
          list: (payload?: { workspaceRoot?: string }) => Promise<IdeProposal[]>;
          create: (payload: {
            workspaceRoot: string;
            filePath: string;
            newText: string;
            oldText?: string;
            baseHash?: string | null;
            title?: string;
            source?: "agent" | "inline-ai";
          }) => Promise<IdeProposal>;
          accept: (id: string) => Promise<IdeProposalAcceptResult>;
          reject: (id: string) => Promise<{ removed: boolean; id: string }>;
        };
        onChanged: (callback: (payload: IdeChangedPayload) => void) => () => void;
        onProposal: (callback: (payload: IdeProposalEvent) => void) => () => void;
      };
      vault?: {
        status: () => Promise<VaultStatus>;
        list: () => Promise<VaultListResult>;
        set: (input: VaultSetInput) => Promise<VaultSetResult>;
        delete: (id: string) => Promise<VaultDeleteResult>;
        onChanged: (callback: (payload: { reason?: string; id?: string } | undefined) => void) => () => void;
      };
      accessVault?: {
        status: () => Promise<AccessVaultStatus>;
        list: () => Promise<AccessVaultListResult>;
        save: (input: AccessVaultSaveInput) => Promise<AccessVaultSaveResult>;
        delete: (id: string) => Promise<AccessVaultDeleteResult>;
        onChanged: (callback: (payload: { reason?: string; id?: string } | undefined) => void) => () => void;
      };
      backup?: {
        export: (options: BackupExportOptions) => Promise<BackupExportResult>;
        preview: (payload: { filePath: string; passphrase: string }) => Promise<BackupPreviewResult>;
        import: (payload: BackupImportOptions) => Promise<BackupImportResult>;
        pickPath: (kind: "export" | "import") => Promise<{ canceled: boolean; path: string }>;
      };
      window: {
        minimize: () => Promise<void>;
        maximize: () => Promise<boolean>;
        close: () => Promise<void>;
      };
      notify: (title: string, body: string) => Promise<boolean>;
      openExternal: (url: string) => Promise<boolean>;
      openPath: (target: string) => Promise<string>;
      permissions?: PermissionsApi;
    };
  }
}
