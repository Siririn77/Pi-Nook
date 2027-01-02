import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  safeStorage,
  screen,
  shell,
  session,
} from "electron";
import type { MenuItemConstructorOptions, WebContents } from "electron";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PiRpc } from "./pi-rpc.ts";
import { resolveAgentDir, resolveConfigRoot, parseLaunchOpenRequest, resolveSessionRoot } from "./pi-binary.ts";
import { resolvePiRuntime } from "./pi-runtime.ts";
import { deleteSession, getSessionBranchState, listSessions, renameSession, watchSessions } from "./sessions.ts";
import { getSessionHistory } from "./session-history.ts";
import { loadHelpState, loadPrefs, loadProfilePrefs, loadUiPrefs, deleteProfilePrefs, updateHelpState, updatePrefs, updateProfilePrefs, updateUiPrefs, clampWindowBoundsToDisplays, type Prefs, type WindowBounds } from "./prefs.ts";
import { LATEST_ONBOARDING_VERSION, LATEST_WHATS_NEW_VERSION, resolveHelpAutoOpen } from "../src/lib/help-content.ts";
import { applyPiSettings, getPiSettings } from "./pi-settings.ts";
import {
  deleteTheme,
  exportThemes,
  importThemes,
  listThemes,
  saveTheme,
  setActiveTheme,
  themePreviewBroker,
} from "./themes.ts";
import {
  addMemoryFact,
  closeMemoryStore,
  deleteMemoryFact,
  getMemoryFact,
  initializeMemoryStore,
  listMemory,
  listMemoryFacts,
  memoryIndexInfo,
  readMemory,
  searchMemoryFacts,
  updateMemoryFact,
  writeMemory,
} from "./memory.ts";
import { ensurePiNookAgentDir, importSessionsFromPi, legacyPiAgentDir, legacyPiSessionRoot, migrationInfo } from "./migration.ts";
import { getGitCommit, getGitFileDiff, getGitInfo, getGitQuick } from "./git.ts";
import { SwarmRuntime } from "./swarm.ts";
import { TerminalManager } from "./terminal.ts";
import { listWorkspaceFiles, readWorkspaceAudio, readWorkspaceFile, resolveWorkspaceFilePath, stageAttachment } from "./files.ts";
import { applyCompactionSettings, getCompactionSettings } from "./compaction.ts";
import { buildSessionContextBreakdown } from "./context-breakdown.ts";
import { RecallService } from "./recall.ts";
import { BrowserManager, loadBrowserSettings, type BrowserBounds } from "./browser.ts";
import { SearchService, getPublicSearchConfig, scrapeOptionsFromSearchConfig } from "./search.ts";
import { BrowserBridge } from "./browser-bridge.ts";
import { ThemeBridge } from "./theme-bridge.ts";
import { deleteLocalePack, exportLocales, importLocales, listLocales, saveLocalePack } from "./locales.ts";
import {
  deletePlugin,
  exportPlugins,
  getPlugin,
  importPlugins,
  listPlugins,
  listPluginTemplates,
  savePlugin,
  setPluginEnabled,
} from "./plugins.ts";
import { PluginsBridge } from "./plugins-bridge.ts";
import { RoutinesService, RoutinesError, type Routine } from "./routines.ts";
import { RoutinesBridge } from "./routines-bridge.ts";
import { LocalApiServer } from "./local-api.ts";
import { IdeBridge } from "./ide-bridge.ts";
import { IdeService, normalizeWorkspaceRelativePath, resolveWorkspaceRoot } from "./ide.ts";
import { NookConfigService } from "./nook-config.ts";
import { NookConfigBridge } from "./nook-config-bridge.ts";
import { scrapePage } from "./scrape.ts";
import { RemoteImageService } from "./media.ts";
import { VisualContextService, type ClipboardLike, type ClipboardItemCtor } from "./visual-context.ts";
import { getUsageSummary as getRouterUsageSummary, loadRouterConfig, previewRoute, recordUsage as recordRouterUsage, resetUsage as resetRouterUsage, saveRouterConfig } from "./router.ts";
import { SttError, createSttService } from "./stt.ts";
import { UpdaterService } from "./updater.ts";
import { CheckpointBridge, CheckpointService } from "./checkpoints.ts";
import { StageService } from "./stage.ts";
import { buildChronicle } from "./chronicle.ts";
import {
  checkpointsDirForProfile,
  createProfile,
  createSerialQueue,
  deleteNookPreset,
  deleteProfile,
  exportProfileJson,
  getActiveProfileId,
  importProfile,
  listNookPresets,
  listProfiles,
  prepareProfileRuntime,
  resolveActiveAgentDir,
  resolveProfile,
  saveNookPreset,
  setActiveProfile,
  setProfileNookTheme,
} from "./profiles.ts";
import { FlightRecorder, resetFlightCache } from "./flight-recorder.ts";
import { McpService } from "./mcp.ts";
import { LspBridge, LspService } from "./lsp.ts";
import { SkillsService } from "./skills.ts";
import { setProjectTrust } from "./project-trust.ts";
import { listProviders, providerCatalog, refreshProviderModels, removeProvider, saveProviderConfig, testProvider } from "./providers.ts";
import { redactDoctorReport, runDoctor } from "./doctor.ts";
import { clipText, shortHash, summarizeText, vlog } from "./verbose-log.ts";
import {
  clearSessionApprovals,
  getPermissionsSnapshot,
  resetPermissionsConfig,
  savePermissionsConfig,
  testBashCommand,
} from "./permissions.ts";
import type { PermissionResponse } from "./permissions.ts";
import { detectSandboxStatus } from "./sandbox.ts";
import { getPermissionBridge, setPermissionBridge, startPermissionBridge } from "./permissions-bridge.ts";
import { RemoteManager } from "./remote-manager.ts";
import { createSafeStorageSecretBox } from "./remote-vault.ts";
import { SecretsVault, VaultError, createVaultSecretBox } from "./secrets-vault.ts";
import { AccessVault, AccessVaultError, createAccessVaultSecretBox } from "./access-vault.ts";
import { BackupError, applyBackup, exportBackup, previewBackup, readBackupFile } from "./backup.ts";
import { createRemoteHostBridge } from "./remote-host.ts";
import { TelegramAdapter } from "./remote-telegram.ts";
import { MatrixAdapter } from "./remote-matrix.ts";
import { MattermostAdapter } from "./remote-mattermost.ts";
import { WeComAdapter } from "./remote-wecom.ts";
import { RemoteError, redactSecretString } from "../src/lib/remote-spec.ts";
import { launchAutoCheckEnabled } from "../src/lib/updater-spec.ts";
import {
  addInboxItem,
  archiveInboxItem,
  clearArchivedInbox,
  deleteInboxItem,
  listInbox,
  toggleInboxItem,
  updateInboxItem,
} from "./inbox.ts";
import {
  clearFocusHistory,
  finishFocus,
  getFocusStats,
  listFocusHistory,
  pauseFocus,
  resumeFocus,
  skipBreak,
  startBreak,
  startFocus,
  stopFocus,
  sweepExpiredFocus,
} from "./focus.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

let mainWindow: BrowserWindow | null = null;
let rpc: PiRpc | null = null;
let activeRpcKey: string | null = null;
let rpcStartGeneration = 0;
let rpcInstanceSeq = 0;
const rpcPool = new Map<
  string,
  { rpc: PiRpc; lastUsed: number; busy: boolean; compacting: boolean; profileId?: string; agentDir?: string; sessionPath?: string | null; cwd?: string; permissionSessionId?: string; bridgeEpoch?: number }
>();
const MAX_RPC_PROCESSES = 6;
const DEFAULT_RPC_IDLE_TTL_MS = 12 * 60 * 1000;
const RPC_IDLE_TTL_MS = (() => {
  const raw = Number(process.env.PI_NOOK_RPC_IDLE_TTL_MS);
  return Number.isFinite(raw) && raw >= 1000 ? Math.floor(raw) : DEFAULT_RPC_IDLE_TTL_MS;
})();
const RPC_IDLE_REAP_INTERVAL_MS = Math.max(1000, Math.min(60_000, Math.floor(RPC_IDLE_TTL_MS / 2)));
const QUIT_CLEANUP_TIMEOUT_MS = (() => {
  const raw = Number(process.env.PI_NOOK_QUIT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 500 ? Math.min(8000, Math.floor(raw)) : 4000;
})();
let lastWorkingSig = "";
let stopWatching: (() => void) | null = null;
let saveBoundsTimer: NodeJS.Timeout | null = null;
let quitting = false;
let quittingForUpdate = false;
let rpcIdleReaper: NodeJS.Timeout | null = null;
let quitCleanupStarted = false;
let quitCleanupDone = false;
let bridgeEpoch = 0;
let applicationMenuConfigured = false;
let appBooted = false;
const pendingOpenRequests: RendererOpenRequest[] = [];
let recall: RecallService | null = null;
let browserManager: BrowserManager | null = null;
let searchService: SearchService | null = null;
let browserBridge: BrowserBridge | null = null;
let checkpointBridge: CheckpointBridge | null = null;
let themeBridge: ThemeBridge | null = null;
let pluginsBridge: PluginsBridge | null = null;
let routinesService: RoutinesService | null = null;
let routinesBridge: RoutinesBridge | null = null;
let localApiServer: LocalApiServer | null = null;
let ideService: IdeService | null = null;
let ideBridge: IdeBridge | null = null;
let nookConfigService: NookConfigService | null = null;
let nookConfigBridge: NookConfigBridge | null = null;
let ideWindow: BrowserWindow | null = null;
let ideWindowWorkspace = "";
let ideWindowUiReady = false;
let ideWindowPendingFile: string | null = null;
let remoteManager: RemoteManager | null = null;
let mcpService: McpService | null = null;
let lspService: LspService | null = null;
let lspBridge: LspBridge | null = null;
let skillsService: SkillsService | null = null;
let mediaService: RemoteImageService | null = null;
let boundAgentDir: string | null = null;
const profileMutations = createSerialQueue();

function getFlightRecorder(): FlightRecorder {
  return new FlightRecorder({
    sessionRoot: resolveSessionRoot(getAgentDir()),
    checkpoints,
    log: (message) => process.stderr.write(`[flight] ${message}\n`),
  });
}

const checkpoints = new CheckpointService({
  onChange: () => sendToRenderer("checkpoints:changed"),
  log: (message) => process.stderr.write(`[checkpoints] ${message}\n`),
});

let stageService: StageService | null = null;
function getStageService(): StageService {
  if (!stageService) {
    stageService = new StageService({
      stageRoot: path.join(app.getPath("userData"), "stage"),
      checkpoints,
      onChange: () => sendToRenderer("stage:changed"),
      log: (message, fields) => vlog(message, fields || {}),
    });
  }
  return stageService;
}

const swarm = new SwarmRuntime({
  getAgentDir: () => getAgentDir(),
  resolveRuntime: (cwd: string, agentDir: string) => getPiRuntime(loadPrefs(), agentDir, cwd),
  resolveProfile: (ref: string) => {
    try {
      const base = getBaseAgentDir();
      const profile = resolveProfile(base, ref);
      const dir = prepareProfileRuntime(base, profile.id);
      return { id: profile.id, name: profile.name, agentDir: dir };
    } catch {
      return null;
    }
  },
  getProfileId: () => getActiveProfileId(getBaseAgentDir()),
  onState: (groups) => sendToRenderer("swarm:state", groups),
  onRecord: (record) => sendToRenderer("swarm:record", record),
  checkpoints,
  log: (message) => process.stderr.write(`[swarm] ${message}\n`),
});

const terminal = new TerminalManager({
  projectRoot,
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  onData: (event) => sendToRenderer("terminal:data", event),
  onExit: (event) => sendToRenderer("terminal:exit", event),
  log: (message) => process.stderr.write(`[terminal] ${message}\n`),
});

app.setName("Pi Nook");
if (process.platform === "linux" && typeof app.setDesktopName === "function") {
  app.setDesktopName("pi-nook.desktop");
}

if (process.env.PI_DESKTOP_NO_SANDBOX === "1" || process.env.PI_NOOK_NO_SANDBOX === "1") {
  app.commandLine.appendSwitch("no-sandbox");
}
if (process.env.PI_DESKTOP_OZONE) {
  app.commandLine.appendSwitch("ozone-platform", process.env.PI_DESKTOP_OZONE);
}
app.commandLine.appendSwitch("ozone-platform-hint", "auto");
app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations");

// Automated evals/smokes must never flash windows, steal focus or pop notifications.
const HEADLESS_EVAL =
  process.env.PI_NOOK_EVAL_HEADLESS === "1" ||
  (process.env.PI_NOOK_SMOKE_CLEAN === "1" && process.argv.some((arg) => arg.startsWith("--remote-debugging-port=")));

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, commandLine, workingDirectory) => {
    if (mainWindow && !HEADLESS_EVAL) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    const request = parseRendererOpenRequest(Array.isArray(commandLine) ? commandLine : [], workingDirectory || process.cwd());
    if (request) {
      queueOpenRequest(request);
      if (appBooted && (!mainWindow || mainWindow.isDestroyed())) createWindow();
    }
  });
  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    handleOpenRequestArg(filePath);
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleOpenRequestArg(url);
  });
}

type RendererOpenRequest =
  | { kind: "workspace"; path: string }
  | { kind: "file"; workspaceRoot: string; filePath: string };

function parseRendererOpenRequest(argv: readonly string[], cwd?: string): RendererOpenRequest | null {
  try {
    const skipPaths = [process.execPath, projectRoot];
    try {
      const appPath = app.getAppPath();
      if (appPath) skipPaths.push(appPath);
    } catch {
      // app path may be unavailable before ready
    }
    const parsed = parseLaunchOpenRequest(argv, {
      cwd: cwd || process.cwd(),
      platform: process.platform,
      skipPaths,
    });
    if (!parsed) return null;
    if (parsed.kind === "workspace") return { kind: "workspace", path: parsed.path };
    return {
      kind: "file",
      workspaceRoot: parsed.workspaceRoot,
      filePath: parsed.filePath || path.basename(parsed.path),
    };
  } catch {
    return null;
  }
}

function openRequestKey(request: RendererOpenRequest): string {
  return request.kind === "workspace"
    ? `workspace:${request.path}`
    : `file:${request.workspaceRoot}:${request.filePath}`;
}

function flushPendingOpenRequests(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    if (mainWindow.webContents.isLoading()) return;
  } catch {
    return;
  }
  while (pendingOpenRequests.length > 0) {
    const next = pendingOpenRequests.shift();
    if (!next) continue;
    try {
      mainWindow.webContents.send("app:open-request", next);
    } catch {
      pendingOpenRequests.unshift(next);
      break;
    }
  }
}

function queueOpenRequest(request: RendererOpenRequest | null): void {
  if (!request) return;
  const key = openRequestKey(request);
  if (!pendingOpenRequests.some((item) => openRequestKey(item) === key)) {
    pendingOpenRequests.push(request);
    while (pendingOpenRequests.length > 8) pendingOpenRequests.shift();
  }
  if (appBooted && mainWindow && !mainWindow.isDestroyed()) {
    flushPendingOpenRequests();
  }
}

function handleOpenRequestArg(raw: string, cwd?: string): void {
  const request = parseRendererOpenRequest([raw], cwd);
  if (!request) return;
  queueOpenRequest(request);
  showMainWindow();
  if (appBooted && (!mainWindow || mainWindow.isDestroyed())) {
    createWindow();
  }
}

function getBaseAgentDir(): string {
  return resolveAgentDir(loadPrefs());
}

function isSessionBusyInPool(sessionPath: string): boolean {
  const resolved = path.resolve(sessionPath);
  for (const [key, entry] of rpcPool.entries()) {
    const parsed = parseRpcKey(key);
    if (!parsed || parsed.kind !== "session" || parsed.target !== resolved) continue;
    if (entry.busy || entry.compacting) return true;
  }
  return false;
}

function getPooledRpcForSession(sessionPath: string): PiRpc | null {
  const resolved = path.resolve(sessionPath);
  for (const [key, entry] of rpcPool.entries()) {
    const parsed = parseRpcKey(key);
    if (!parsed || parsed.kind !== "session" || parsed.target !== resolved) continue;
    if (entry.rpc.isRunning) return entry.rpc;
  }
  return null;
}

function findPermissionRequest(requestId: string) {
  const bridge = getPermissionBridge();
  if (!bridge) return null;
  return bridge.getPending().find((request) => request.id === requestId) || null;
}

function createRemoteManager(): RemoteManager {
  const manager = new RemoteManager({
    baseAgentDir: getBaseAgentDir(),
    vaultBox: createSafeStorageSecretBox(safeStorage),
    host: createRemoteHostBridge({
      getBaseAgentDir: () => getBaseAgentDir(),
      getAgentDir: () => getAgentDir(),
      listSessions: () => listSessions(getAgentDir()),
      isSessionBusy: isSessionBusyInPool,
      ensureRpc: async ({ workspace, sessionPath, activate }) => {
        const baseAgentDir = getBaseAgentDir();
        const activeProfileId = getActiveProfileId(baseAgentDir);
        const prefs = loadProfilePrefs(activeProfileId);
        const ensured = await ensurePooledRpc({
          activeProfileId,
          agentDir: getAgentDir(),
          baseAgentDir,
          prefs,
          cwd: workspace,
          sessionPath,
          activate,
        });
        return { rpc: ensured.rpc };
      },
      getPooledRpc: getPooledRpcForSession,
      getPendingPermission: (requestId) => {
        const request = findPermissionRequest(requestId);
        if (!request) return null;
        return { id: request.id, toolName: request.toolName, requester: request.requester };
      },
      respondPermission: (response) => {
        const bridge = getPermissionBridge();
        if (!bridge) return { ok: false, error: "Permission bridge is not available" };
        return bridge.respond(response);
      },
    }),
    log: (message) => process.stderr.write(`[remote] ${message}\n`),
    onChanged: () => broadcastToWindows("remote:changed", { changedAt: Date.now() }),
  });
  manager.registerAdapter(new TelegramAdapter());
  manager.registerAdapter(new MatrixAdapter());
  manager.registerAdapter(new MattermostAdapter());
  manager.registerAdapter(new WeComAdapter());
  return manager;
}

function getAgentDir(): string {
  return resolveActiveAgentDir(getBaseAgentDir());
}

function describeRpcCommand(command: Record<string, any>): Record<string, unknown> {
  const type = String(command?.type || "unknown");
  if (type === "prompt" || type === "steer" || type === "follow_up") {
    const message = String(command?.message ?? "");
    return {
      messageChars: message.length,
      messageSha1: shortHash(message),
      messagePreview: message.slice(0, 240),
      streamingBehavior: command?.streamingBehavior,
      images: Array.isArray(command?.images) ? command.images.length : undefined,
    };
  }
  if (type === "set_model") return { provider: command?.provider, modelId: command?.modelId };
  if (type === "set_thinking_level") return { level: command?.level };
  if (type === "set_steering_mode" || type === "set_follow_up_mode") return { mode: command?.mode ?? command?.behavior };
  if (type === "compact") return { customInstructionsChars: typeof command?.customInstructions === "string" ? command.customInstructions.length : 0 };
  if (type === "set_auto_compaction" || type === "set_auto_retry") return { enabled: command?.enabled };
  return { keys: Object.keys(command || {}) };
}

function truncateLogValue(value: unknown): unknown {
  if (value == null) return value;
  if (typeof value === "string") return clipText(value, 600);
  return summarizeText(value, 240);
}

function summarizeRpcRecord(record: any): Record<string, unknown> | null {
  const type = String(record?.type || "");
  if (!type) return null;
  if (type === "message_update" || type === "tool_execution_update" || type === "thinking_delta" || type === "text_delta") return null;
  if (type === "agent_start" || type === "agent_end" || type === "agent_settled") {
    return { type, messages: Array.isArray(record?.messages) ? record.messages.length : undefined, aborted: record?.aborted };
  }
  if (type === "compaction_start" || type === "compaction_end") {
    return { type, reason: record?.reason, tokensBefore: record?.tokensBefore, aborted: record?.aborted, errorMessage: record?.errorMessage };
  }
  if (type === "extension_ui_request") {
    return { type, method: record?.method, id: record?.id, title: record?.title };
  }
  if (type === "tool_execution_start" || type === "tool_execution_end") {
    return { type, toolName: record?.toolName, toolCallId: record?.toolCallId, isError: record?.isError };
  }
  if (type === "turn_start" || type === "turn_end") return { type };
  if (type === "message_start" || type === "message_end") {
    return { type, role: record?.message?.role };
  }
  return { type };
}

let secretsVault: SecretsVault | null = null;

function getSecretsVault(): SecretsVault {
  if (!secretsVault) {
    secretsVault = new SecretsVault({
      configRoot: inboxConfigRoot(),
      box: createVaultSecretBox(safeStorage),
    });
  }
  return secretsVault;
}

let accessVault: AccessVault | null = null;

function getAccessVault(): AccessVault {
  if (!accessVault) {
    accessVault = new AccessVault({
      configRoot: inboxConfigRoot(),
      box: createAccessVaultSecretBox(safeStorage),
    });
  }
  return accessVault;
}

/** Main-only resolver for vault secrets marked `env: true`; fails closed to {}. */
function resolveVaultEnvForRuntime(): Record<string, string> {
  try {
    return getSecretsVault().resolveEnvForRuntime();
  } catch {
    return {};
  }
}

function getPiRuntime(prefs = loadPrefs(), agentDir = getAgentDir(), cwd = prefs.lastWorkspace || process.env.HOME || "/") {
  return resolvePiRuntime({
    projectRoot,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    prefs,
    agentDir,
    baseAgentDir: getBaseAgentDir(),
    cwd,
    resolveVaultEnv: resolveVaultEnvForRuntime,
  });
}

/** Bundled Nook skills: repo `agent/skills` in dev, `resources/pi-skills` in packaged builds. */
function getBuiltinSkillsDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, "pi-skills") : path.join(projectRoot, "agent", "skills");
}

function getNookConfigService(): NookConfigService {
  if (!nookConfigService) {
    nookConfigService = new NookConfigService({
      getAgentDir: () => getAgentDir(),
      getActiveProfileId: () => getActiveProfileId(getBaseAgentDir()),
      getBuiltinSkillsDir: () => getBuiltinSkillsDir(),
      getSkillsService: () => skillsService,
      getSecretsVault: () => {
        try {
          return getSecretsVault();
        } catch {
          return null;
        }
      },
      onProvidersChanged: () => {
        void stopIdlePooledRpcs();
      },
      onPiSettingsChanged: () => {
        void stopIdlePooledRpcs();
      },
      onPermissionsChanged: () => {
        try {
          getPermissionBridge()?.notifyChanged();
        } catch {
          // ignore broadcast failure
        }
      },
      broadcast: (channel, payload) => broadcastToWindows(channel, payload),
    });
  }
  return nookConfigService;
}

function sendToRenderer(channel: string, payload?: unknown): void {
  // Renderer events belong to every app window (main + detached IDE), not just
  // the main window. Detached windows ignore channels they do not subscribe to.
  broadcastToWindows(channel, payload);
}

function broadcastToWindows(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

interface PendingWindowPrompt {
  resolve: (ok: boolean) => void;
  timer: NodeJS.Timeout;
}

const pendingWindowPrompts = new Map<string, PendingWindowPrompt>();

function failPendingWindowPrompts(): void {
  for (const [id, pending] of pendingWindowPrompts) {
    pendingWindowPrompts.delete(id);
    clearTimeout(pending.timer);
    pending.resolve(false);
  }
}

/** Route detached-window inline AI through the main window's guarded sendPrompt path. */
function requestMainWindowPrompt(text: string): Promise<boolean> {
  const target = mainWindow;
  if (!target || target.isDestroyed()) return Promise.resolve(false);
  const id = randomBytes(8).toString("hex");
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingWindowPrompts.delete(id)) return;
      resolve(false);
    }, 20_000);
    timer.unref?.();
    pendingWindowPrompts.set(id, { resolve, timer });
    try {
      target.webContents.send("rpc:prompt-request", { id, text });
    } catch {
      pendingWindowPrompts.delete(id);
      clearTimeout(timer);
      resolve(false);
    }
  });
}

function configureApplicationMenu(): void {
  if (applicationMenuConfigured) return;
  applicationMenuConfigured = true;
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  // Frameless macOS windows still need the standard role-based app/edit/window
  // menu so Cmd+C/V/X/A, undo/redo, services, Cmd+W and Cmd+Q keep working.
  const template: MenuItemConstructorOptions[] = [
    { role: "appMenu" },
    { role: "editMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isQuittingForUpdate(): boolean {
  if (quittingForUpdate) return true;
  try {
    return updaterService?.getState().status === "installing";
  } catch {
    return false;
  }
}

function attachUnloadGuard(win: BrowserWindow): void {
  win.webContents.on("will-prevent-unload", (event) => {
    // Explicit updater install/quit must be able to exit even with dirty IDE
    // tabs; normal window close still prompts through beforeunload.
    if (isQuittingForUpdate()) event.preventDefault();
    // A normal quit cancelled by a dirty tab never reaches will-quit teardown;
    // resume normal backend operation (idle reapers etc.) immediately.
    else quitting = false;
  });
}

function resolvedInitialBounds(prefs: Prefs): WindowBounds | undefined {
  try {
    const workAreas = screen.getAllDisplays().map((display) => display.workArea);
    const primaryArea = screen.getPrimaryDisplay()?.workArea ?? null;
    return clampWindowBoundsToDisplays(prefs.windowBounds, workAreas, primaryArea);
  } catch {
    return clampWindowBoundsToDisplays(prefs.windowBounds, [], null);
  }
}

function rpcKeyFor(profileId: string, sessionPath: string | null, cwd: string): string {
  return sessionPath
    ? `profile:${profileId}:session:${path.resolve(sessionPath)}`
    : `profile:${profileId}:new:${path.resolve(cwd)}`;
}

function permissionSessionIdFor(profileId: string, sessionPath: string | null, cwd: string): string {
  if (sessionPath) {
    const part = path.basename(sessionPath).replace(/\.jsonl$/i, "");
    return `${profileId}:${part}-${shortHash(path.resolve(sessionPath))}`;
  }
  // Sessionless chats get a unique id per spawned RPC instance so workspace
  // siblings never share "Allow for session" approvals, even after rpc:rekey
  // (which keeps the child env fixed) and stopping one chat clears only its id.
  rpcInstanceSeq += 1;
  const unique = `${Date.now().toString(36)}-${rpcInstanceSeq.toString(36)}-${randomBytes(4).toString("hex")}`;
  return `${profileId}:new-${shortHash(path.resolve(cwd || "."))}-${unique}`;
}

function clearApprovalsForPoolEntry(entry: { permissionSessionId?: string; profileId?: string } | null | undefined): void {
  if (!entry) return;
  if (entry.permissionSessionId) clearSessionApprovals(entry.permissionSessionId);
  else if (entry.profileId) clearSessionApprovals(undefined, entry.profileId);
}

function parseRpcKey(key: string): { profileId: string; kind: "session" | "new"; target: string } | null {
  const match = /^profile:([^:]+):(session|new):(.+)$/.exec(key);
  if (!match) return null;
  return { profileId: match[1], kind: match[2] as "session" | "new", target: match[3] };
}

function workingSessionPaths(): string[] {
  const activeProfileId = getActiveProfileId(getBaseAgentDir());
  const paths = new Set<string>();
  for (const [key, entry] of rpcPool) {
    if (!entry.busy && !entry.compacting) continue;
    const parsed = parseRpcKey(key);
    if (!parsed || parsed.profileId !== activeProfileId) continue;
    if (parsed.kind === "session") paths.add(parsed.target);
  }
  return [...paths].sort();
}

function notifyWorkingChanged(): void {
  const paths = workingSessionPaths();
  const sig = paths.join("\n");
  if (sig === lastWorkingSig) return;
  lastWorkingSig = sig;
  sendToRenderer("sessions:busy-changed", paths);
}

/**
 * Stop idle pooled Pi RPC processes (never the active chat, never busy or
 * compacting sessions). Used after plugin/provider changes so the next spawn
 * picks up new flags while running/background work is left untouched.
 */
async function stopIdlePooledRpcs(): Promise<void> {
  for (const [key, entry] of Array.from(rpcPool.entries())) {
    if (entry.rpc === rpc || entry.busy || entry.compacting) continue;
    rpcPool.delete(key);
    clearApprovalsForPoolEntry(entry);
    try {
      await entry.rpc.stop();
    } catch {
      // best effort
    }
  }
  notifyWorkingChanged();
}

/**
 * Lazily armed unref'd reaper for pooled background Pi RPC processes. The
 * active chat (`rpc`/`activeRpcKey`) and busy/compacting sessions are never
 * reaped; only idle background processes past the TTL are stopped.
 */
function ensureRpcIdleReaper(): void {
  if (rpcIdleReaper || quitting) return;
  rpcIdleReaper = setInterval(reapIdlePooledRpcs, RPC_IDLE_REAP_INTERVAL_MS);
  rpcIdleReaper.unref?.();
}

function stopRpcIdleReaper(): void {
  if (!rpcIdleReaper) return;
  clearInterval(rpcIdleReaper);
  rpcIdleReaper = null;
}

function resetRpcIdleReaper(): void {
  stopRpcIdleReaper();
  if (!quitting && rpcPool.size > 0) ensureRpcIdleReaper();
}

function reapIdlePooledRpcs(now = Date.now()): void {
  if (quitting) return;
  const cutoff = now - RPC_IDLE_TTL_MS;
  let reaped = false;
  for (const [key, entry] of Array.from(rpcPool.entries())) {
    if (entry.rpc === rpc || key === activeRpcKey) continue;
    if (entry.busy || entry.compacting) continue;
    if (entry.lastUsed > cutoff) continue;
    rpcPool.delete(key);
    clearApprovalsForPoolEntry(entry);
    reaped = true;
    void entry.rpc.stop().catch(() => undefined);
  }
  if (reaped) {
    vlog("rpc_idle_reaped", { poolSize: rpcPool.size, ttlMs: RPC_IDLE_TTL_MS });
    notifyWorkingChanged();
  }
  if (rpcPool.size === 0) stopRpcIdleReaper();
}

function evictIdleRpc(protectedRpc?: PiRpc): void {
  if (rpcPool.size <= MAX_RPC_PROCESSES) return;
  const candidates = [...rpcPool.entries()]
    .filter(([, entry]) => entry.rpc !== rpc && entry.rpc !== protectedRpc && !entry.busy && !entry.compacting)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  let evicted = false;
  for (const [key, entry] of candidates) {
    if (rpcPool.size <= MAX_RPC_PROCESSES) break;
    rpcPool.delete(key);
    evicted = true;
    clearApprovalsForPoolEntry(entry);
    void entry.rpc.stop();
  }
  if (evicted) notifyWorkingChanged();
}

interface EnsurePooledRpcOptions {
  activeProfileId: string;
  agentDir: string;
  baseAgentDir: string;
  prefs: Prefs;
  cwd: string;
  sessionPath: string | null;
  activate: boolean;
}

/**
 * Ensure a pooled PiRpc exists for a profile/session/workspace. Used by the
 * `rpc:start` IPC handler (activate: true) and by the Remote Access host bridge
 * (activate: false so remote prompts run in the background without stealing the
 * active chat). Same runtime args, env bridges and permission bridge as UI runs.
 */
async function ensurePooledRpc(options: EnsurePooledRpcOptions): Promise<{ rpc: PiRpc; key: string; runtime: ReturnType<typeof getPiRuntime>; reused: boolean }> {
  const { activeProfileId, agentDir, baseAgentDir, prefs, cwd, sessionPath } = options;
  const runtime = getPiRuntime(prefs, agentDir, cwd);
  const key = rpcKeyFor(activeProfileId, sessionPath, cwd);
  let reused = false;
  const existing = rpcPool.get(key);
  if (existing && existing.rpc.isRunning) {
    reused = true;
    existing.lastUsed = Date.now();
    if (options.activate) {
      rpc = existing.rpc;
      activeRpcKey = key;
    }
    vlog("rpc_start", { key, reused, cwd, sessionPath: sessionPath ?? null, profileId: activeProfileId });
    return { rpc: existing.rpc, key, runtime, reused };
  }
  if (existing) {
    rpcPool.delete(key);
    clearApprovalsForPoolEntry(existing);
  }
  const previousActiveRpc = rpc;
  const previousActiveKey = activeRpcKey;
  const instance = new PiRpc();
  const permissionSessionId = permissionSessionIdFor(activeProfileId, sessionPath, cwd);
  const poolEntry = { rpc: instance, lastUsed: Date.now(), busy: false, compacting: false, profileId: activeProfileId, agentDir, sessionPath, cwd, permissionSessionId, bridgeEpoch };
  if (options.activate) {
    rpc = instance;
    activeRpcKey = key;
  }
  rpcPool.set(key, poolEntry);
  ensureRpcIdleReaper();
  instance.on("record", (record: any) => {
    poolEntry.lastUsed = Date.now();
    const wasWorking = poolEntry.busy || poolEntry.compacting;
    if (record?.type === "agent_start") poolEntry.busy = true;
    // Pi docs: agent_end is not settled — retries/compaction/continuation may
    // still be running. Only agent_settled means the agent is actually idle.
    else if (record?.type === "agent_settled") poolEntry.busy = false;
    else if (record?.type === "compaction_start") poolEntry.compacting = true;
    else if (record?.type === "compaction_end") poolEntry.compacting = false;
    if (wasWorking !== (poolEntry.busy || poolEntry.compacting)) notifyWorkingChanged();
    const summary = summarizeRpcRecord(record);
    if (summary) vlog("rpc_record", { key, ...summary });
    if (rpc === instance) sendToRenderer("rpc:record", record);
  });
  instance.on("exit", (info: any) => {
    if (rpcPool.get(key)?.rpc === instance) rpcPool.delete(key);
    clearApprovalsForPoolEntry(poolEntry);
    notifyWorkingChanged();
    vlog("rpc_exit", {
      key,
      code: info?.code,
      signal: info?.signal,
      uptimeMs: info?.uptimeMs,
      stderrTail: clipText(info?.stderrTail ?? "", 800),
    });
    if (rpc === instance) {
      rpc = null;
      activeRpcKey = null;
      sendToRenderer("rpc:exit", info);
    }
  });
  const args = [...runtime.baseArgs];
  // Pin the active Pi session root explicitly so Pi and Nook agree for relative
  // or absolute settings.sessionDir and inherited named profiles stay isolated.
  if (runtime.kind === "embedded") args.push("--session-dir", resolveSessionRoot(agentDir));
  if (sessionPath) args.push("--session", sessionPath);
  const swarmEnv: Record<string, string> = swarm.available
    ? { PI_NOOK_SWARM_URL: swarm.bridgeUrl, PI_NOOK_SWARM_TOKEN: swarm.bridgeToken }
    : {};
  const browserEnv: Record<string, string> = browserBridge?.available
    ? { PI_NOOK_BROWSER_URL: browserBridge.bridgeUrl, PI_NOOK_BROWSER_TOKEN: browserBridge.bridgeToken }
    : {};
  const checkpointEnv: Record<string, string> = checkpointBridge?.available
    ? { PI_NOOK_CHECKPOINT_URL: checkpointBridge.bridgeUrl, PI_NOOK_CHECKPOINT_TOKEN: checkpointBridge.bridgeToken }
    : {};
  const lspEnv: Record<string, string> = lspBridge?.available
    ? { PI_NOOK_LSP_URL: lspBridge.bridgeUrl, PI_NOOK_LSP_TOKEN: lspBridge.bridgeToken }
    : {};
  const themeEnv: Record<string, string> = themeBridge?.available
    ? { PI_NOOK_THEME_URL: themeBridge.bridgeUrl, PI_NOOK_THEME_TOKEN: themeBridge.bridgeToken }
    : {};
  const pluginsEnv: Record<string, string> = pluginsBridge?.available
    ? { PI_NOOK_PLUGINS_URL: pluginsBridge.bridgeUrl, PI_NOOK_PLUGINS_TOKEN: pluginsBridge.bridgeToken }
    : {};
  const routinesEnv: Record<string, string> = routinesBridge?.available
    ? { PI_NOOK_ROUTINES_URL: routinesBridge.bridgeUrl, PI_NOOK_ROUTINES_TOKEN: routinesBridge.bridgeToken }
    : {};
  const ideEnv: Record<string, string> = ideBridge?.available
    ? { PI_NOOK_IDE_URL: ideBridge.bridgeUrl, PI_NOOK_IDE_TOKEN: ideBridge.bridgeToken, PI_NOOK_IDE_WORKSPACE: cwd }
    : {};
  const nookConfigEnv: Record<string, string> = nookConfigBridge?.available
    ? { PI_NOOK_CONFIG_URL: nookConfigBridge.bridgeUrl, PI_NOOK_CONFIG_TOKEN: nookConfigBridge.bridgeToken, PI_NOOK_CONFIG_WORKSPACE: cwd }
    : {};
  const permissionInfo = getPermissionBridge()?.getInfo();
  const permissionsEnv: Record<string, string> = permissionInfo
    ? { PI_NOOK_PERMISSION_URL: permissionInfo.url, PI_NOOK_PERMISSION_TOKEN: permissionInfo.token }
    : {};
  // Only forward an explicitly configured verbose flag. Runtime settings-file
  // state is read live by the extensions (stat-validated), so spawning a child
  // must not bake PI_NOOK_VERBOSE_LOG=1 and lock verbose logging on until restart.
  const explicitVerbose = process.env.PI_NOOK_VERBOSE_LOG;
  const verboseEnv: Record<string, string> =
    explicitVerbose !== undefined && String(explicitVerbose).trim() !== ""
      ? { PI_NOOK_VERBOSE_LOG: String(explicitVerbose) }
      : {};
  let profileName = activeProfileId;
  let profilesEnv = "[]";
  try {
    const listing = listProfiles(baseAgentDir);
    profileName = listing.profiles.find((profile) => profile.id === activeProfileId)?.name || activeProfileId;
    profilesEnv = JSON.stringify(listing.profiles.map((profile) => ({ id: profile.id, name: profile.name, description: profile.description })));
  } catch {}
  vlog("rpc_start", {
    key,
    reused,
    cwd,
    sessionPath: sessionPath ?? null,
    profileId: activeProfileId,
    runtimeKind: runtime.kind,
    runtimeVersion: runtime.version,
    extensions: runtime.extensions.map((file) => path.basename(file)),
    busy: false,
  });
  // Embedded runs get the full Nook bridge env plus PI_CODING_AGENT_DIR.
  // Explicit opt-in external Pi mode keeps its own Pi configuration and gets
  // no safety bridges (it cannot load the bundled Nook extensions).
  const bridgeEnv: Record<string, string> =
    runtime.kind === "embedded"
      ? {
          PI_CODING_AGENT_DIR: agentDir,
          PI_CODING_AGENT_SESSION_DIR: resolveSessionRoot(agentDir),
          PI_NOOK_CONFIG_DIR: resolveConfigRoot(),
          PI_NOOK_PROFILE_ID: activeProfileId,
          PI_NOOK_PROFILE_NAME: profileName,
          PI_NOOK_PROFILES: profilesEnv,
          PI_NOOK_MCP_CONTROL: "1",
          ...verboseEnv,
          ...swarmEnv,
          ...browserEnv,
          ...checkpointEnv,
          ...lspEnv,
          ...themeEnv,
          ...pluginsEnv,
          ...routinesEnv,
          ...ideEnv,
          ...nookConfigEnv,
          PI_NOOK_PERMISSION_SESSION_ID: permissionSessionId,
          PI_NOOK_PERMISSION_CWD: cwd,
          ...permissionsEnv,
        }
      : {
          PI_NOOK_PROFILE_ID: activeProfileId,
          PI_NOOK_PROFILE_NAME: profileName,
          PI_NOOK_PROFILES: profilesEnv,
        };
  try {
    await instance.start({
      executable: runtime.executable,
      args,
      env: {
        ...runtime.env,
        ...bridgeEnv,
      },
      cwd,
    });
  } catch (error) {
    for (const [poolKey, entry] of Array.from(rpcPool.entries())) {
      if (entry.rpc === instance) rpcPool.delete(poolKey);
    }
    clearApprovalsForPoolEntry(poolEntry);
    if (options.activate && rpc === instance) {
      const previousEntry = previousActiveKey ? rpcPool.get(previousActiveKey) : undefined;
      if (previousActiveRpc && previousActiveRpc.isRunning && previousEntry?.rpc === previousActiveRpc) {
        rpc = previousActiveRpc;
        activeRpcKey = previousActiveKey;
      } else {
        rpc = null;
        activeRpcKey = null;
      }
    }
    notifyWorkingChanged();
    throw error;
  }
  vlog("rpc_spawned", { key, runtimeKind: runtime.kind, runtimeVersion: runtime.version, argCount: args.length });
  evictIdleRpc(options.activate ? undefined : instance);
  notifyWorkingChanged();
  return { rpc: instance, key, runtime, reused };
}

async function stopPooledRpcsWithStaleBridges(): Promise<void> {
  const stale = [...rpcPool.entries()].filter(([, entry]) => entry.bridgeEpoch !== bridgeEpoch);
  if (stale.length === 0) return;
  for (const [key, entry] of stale) {
    if (rpcPool.get(key)?.rpc !== entry.rpc) continue;
    rpcPool.delete(key);
    clearApprovalsForPoolEntry(entry);
    if (rpc === entry.rpc) {
      rpc = null;
      activeRpcKey = null;
    }
    try {
      await entry.rpc.stop();
    } catch {
      // best effort
    }
  }
  notifyWorkingChanged();
}

function getIdeService(): IdeService {
  if (!ideService) {
    ideService = new IdeService({
      configRoot: () => inboxConfigRoot(),
      broadcast: (channel, payload) => broadcastToWindows(channel, payload),
    });
  }
  return ideService;
}

function isAllowedAppUrl(rawUrl: string): boolean {
  const url = String(rawUrl || "");
  if (!url) return false;
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  try {
    if (devUrl) {
      const dev = new URL(devUrl);
      const candidate = new URL(url);
      return candidate.origin === dev.origin;
    }
    const entry = pathToFileURL(path.join(projectRoot, "dist", "index.html")).href;
    return url === entry || url.startsWith(`${entry}?`) || url.startsWith(`${entry}#`);
  } catch {
    return false;
  }
}

function isAllowedAppOrigin(rawOrigin: string): boolean {
  const origin = String(rawOrigin || "");
  if (!origin) return false;
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  try {
    if (devUrl) return new URL(origin).origin === new URL(devUrl).origin;
    return origin === "file://" || origin === "null" || origin.startsWith("file:///");
  } catch {
    return false;
  }
}

function attachAppNavigationGuards(win: BrowserWindow): void {
  const guard = (event: { preventDefault: () => void }, url: string) => {
    if (isAllowedAppUrl(url)) return;
    event.preventDefault();
    if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url);
  };
  win.webContents.on("will-navigate", guard);
  win.webContents.on("will-redirect", guard);
}

function installIpcSenderGuard(): void {
  const originalHandle = ipcMain.handle.bind(ipcMain);
  const guarded = ((channel: string, listener: (event: any, ...args: any[]) => any) => {
    return originalHandle(channel, (event: any, ...args: any[]) => {
      let senderUrl = "";
      try {
        senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || "";
      } catch {
        senderUrl = "";
      }
      if (!isAllowedAppUrl(senderUrl)) {
        throw new Error("IPC rejected: untrusted sender origin");
      }
      return listener(event, ...args);
    });
  }) as typeof ipcMain.handle;
  (ipcMain as any).handle = guarded;
}

function normalizeIdeInitialFile(rawInitialFile: unknown, workspaceRoot: string): string | null {
  if (typeof rawInitialFile !== "string" || !rawInitialFile.trim() || rawInitialFile.includes("\0")) return null;
  const raw = rawInitialFile.trim();
  try {
    if (path.isAbsolute(raw)) {
      const relative = path.relative(workspaceRoot, path.resolve(raw));
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
      return relative.split(path.sep).join("/");
    }
    return normalizeWorkspaceRelativePath(raw);
  } catch {
    return null;
  }
}

function openIdeWindow(rawWorkspaceRoot: unknown, initialFile?: unknown): { opened: boolean; reused: boolean; workspaceRoot: string } {
  const workspaceRoot = resolveWorkspaceRoot(rawWorkspaceRoot);
  const requestedFile = normalizeIdeInitialFile(initialFile, workspaceRoot);
  if (ideWindow && !ideWindow.isDestroyed()) {
    if (ideWindowWorkspace === workspaceRoot) {
      if (requestedFile) {
        if (ideWindowUiReady) {
          try {
            ideWindow.webContents.send("ide:open-file", { workspaceRoot, filePath: requestedFile });
          } catch {
            ideWindowPendingFile = requestedFile;
          }
        } else {
          ideWindowPendingFile = requestedFile;
        }
      }
      if (!HEADLESS_EVAL) {
        if (ideWindow.isMinimized()) ideWindow.restore();
        ideWindow.show();
        ideWindow.focus();
      }
      return { opened: true, reused: true, workspaceRoot };
    }
    try {
      ideWindow.close();
    } catch {
      // ignore
    }
    ideWindow = null;
    ideWindowWorkspace = "";
  }
  const iconPath = path.join(projectRoot, "build", "icon.png");
  const win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: "#08152e",
    frame: false,
    title: "Pi Nook IDE",
    show: false,
    ...(HEADLESS_EVAL ? { focusable: false, skipTaskbar: true } : {}),
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
      ...(HEADLESS_EVAL ? { paintWhenInitiallyHidden: true, offscreen: process.env.PI_NOOK_EVAL_OFFSCREEN !== "0", backgroundThrottling: false } : {}),
    },
  });
  ideWindow = win;
  ideWindowWorkspace = workspaceRoot;
  ideWindowUiReady = false;
  ideWindowPendingFile = null;
  const query: Record<string, string> = { ide: "1", workspace: workspaceRoot };
  if (requestedFile) query.file = requestedFile;
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    const url = new URL(devUrl);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    void win.loadURL(url.toString());
  } else {
    void win.loadFile(path.join(projectRoot, "dist", "index.html"), { query });
  }
  win.once("ready-to-show", () => {
    if (!HEADLESS_EVAL) win.show();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  attachAppNavigationGuards(win);
  attachUnloadGuard(win);
  win.on("closed", () => {
    if (ideWindow === win) {
      ideWindow = null;
      ideWindowWorkspace = "";
      ideWindowUiReady = false;
      ideWindowPendingFile = null;
    }
  });
  return { opened: true, reused: false, workspaceRoot };
}

function inboxConfigRoot(): string {
  return resolveConfigRoot();
}

function getVisualContextService(): VisualContextService {
  return new VisualContextService({
    configRoot: inboxConfigRoot(),
    desktopCapturer,
    clipboard: clipboard as unknown as ClipboardLike,
    clipboardItem: ClipboardItem as unknown as ClipboardItemCtor,
    nativeImage,
    screen,
  });
}

let sttService: ReturnType<typeof createSttService> | null = null;

function getSttService(): ReturnType<typeof createSttService> {
  if (!sttService) {
    sttService = createSttService({ configRoot: () => inboxConfigRoot(), env: process.env });
  }
  return sttService;
}

let updaterService: UpdaterService | null = null;
let updaterAutoCheckStarted = false;
let updaterAutoCheckInitialTimer: NodeJS.Timeout | null = null;
let updaterAutoCheckInterval: NodeJS.Timeout | null = null;
let updaterAutoCheckFocusHandler: (() => void) | null = null;
let updaterAutoCheckLastRunAt = 0;
const UPDATER_AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const UPDATER_AUTO_CHECK_FOCUS_MIN_MS = 15 * 60 * 1000;

/**
 * Eval-only local mock transport for the updater. The real updater still
 * validates GitHub URLs and checksums; only the transport is redirected to a
 * loopback fixture server, and only in headless eval mode.
 */
function headlessUpdaterMockBaseUrl(): URL | null {
  if (!HEADLESS_EVAL) return null;
  const raw = process.env.PI_NOOK_UPDATER_MOCK_URL;
  if (!raw || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:") return null;
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return null;
    return url;
  } catch {
    return null;
  }
}

function getUpdaterService(): UpdaterService {
  if (!updaterService) {
    const mockBase = headlessUpdaterMockBaseUrl();
    const openLog = HEADLESS_EVAL ? process.env.PI_NOOK_UPDATER_OPEN_LOG || "" : "";
    const fetchImpl = mockBase
      ? async (input: any, init?: any) => {
          const original = new URL(String(input));
          const target = new URL(original.pathname + original.search, mockBase);
          return fetch(target, init);
        }
      : undefined;
    updaterService = new UpdaterService({
      platform: process.platform,
      arch: process.arch,
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      env: process.env,
      argv: process.argv.slice(1),
      configDir: () => inboxConfigRoot(),
      appPath: app.getAppPath(),
      ...(fetchImpl ? { fetchImpl } : {}),
      app: {
        getVersion: () => app.getVersion(),
        isPackaged: app.isPackaged,
        getAppPath: () => app.getAppPath(),
        relaunch: (options?: { execPath?: string; args?: string[] }) => {
          const appImage = process.env.APPIMAGE;
          if (!options?.execPath && appImage && existsSync(appImage)) {
            app.relaunch({ ...(options || {}), execPath: appImage });
            return;
          }
          app.relaunch(options);
        },
        exit: (code?: number) => {
          quittingForUpdate = true;
          app.exit(code ?? 0);
        },
        quit: () => {
          quittingForUpdate = true;
          app.quit();
        },
      },
      shell: {
        openExternal: async (url: string) => {
          if (openLog) {
            try {
              writeFileSync(openLog, `${url}\n`, { flag: "a" });
            } catch {
              // best-effort eval log
            }
            return true;
          }
          return shell.openExternal(url);
        },
      },
      onState: (state) => broadcastToWindows("updates:changed", state),
    });
  }
  return updaterService;
}

/**
 * Check GitHub Releases shortly after launch and periodically/throttled on
 * window focus — opt-in only: the user enables "Check for updates at launch"
 * (prefs.updates.autoCheck) or sets PI_NOOK_UPDATER_AUTOCHECK=1. Metadata only:
 * never downloads or installs anything without an explicit user click. Headless
 * evals skip the network unless a loopback mock is configured.
 */
function scheduleUpdaterAutoCheck(initial = true): void {
  if (updaterAutoCheckStarted) return;
  const mockBase = headlessUpdaterMockBaseUrl();
  const enabled = launchAutoCheckEnabled({
    prefsAutoCheck: loadPrefs().updates?.autoCheck === true,
    envValue: process.env.PI_NOOK_UPDATER_AUTOCHECK,
    headlessEval: HEADLESS_EVAL,
    mockBase: mockBase ? String(mockBase) : null,
  });
  if (!enabled) return;
  updaterAutoCheckStarted = true;
  updaterAutoCheckLastRunAt = Date.now();
  const runCheck = () => {
    updaterAutoCheckLastRunAt = Date.now();
    try {
      void getUpdaterService().check().catch(() => {});
    } catch {
      // Updater checks must never break startup.
    }
  };
  if (initial) {
    updaterAutoCheckInitialTimer = setTimeout(() => {
      updaterAutoCheckInitialTimer = null;
      runCheck();
    }, mockBase ? 300 : 350);
    updaterAutoCheckInitialTimer.unref?.();
  }
  updaterAutoCheckInterval = setInterval(runCheck, UPDATER_AUTO_CHECK_INTERVAL_MS);
  updaterAutoCheckInterval.unref?.();
  updaterAutoCheckFocusHandler = () => {
    if (!updaterAutoCheckStarted) return;
    if (Date.now() - updaterAutoCheckLastRunAt < UPDATER_AUTO_CHECK_FOCUS_MIN_MS) return;
    runCheck();
  };
  app.on("browser-window-focus", updaterAutoCheckFocusHandler);
}

function stopUpdaterAutoCheck(): void {
  if (updaterAutoCheckInitialTimer) {
    clearTimeout(updaterAutoCheckInitialTimer);
    updaterAutoCheckInitialTimer = null;
  }
  if (updaterAutoCheckInterval) {
    clearInterval(updaterAutoCheckInterval);
    updaterAutoCheckInterval = null;
  }
  if (updaterAutoCheckFocusHandler) {
    try {
      app.removeListener("browser-window-focus", updaterAutoCheckFocusHandler);
    } catch {
      // ignore listener cleanup failure
    }
    updaterAutoCheckFocusHandler = null;
  }
  updaterAutoCheckStarted = false;
}

/** Re-evaluate the opt-in auto-check when Settings persists prefs.updates. */
function syncUpdaterAutoCheckFromPrefs(): void {
  const mockBase = headlessUpdaterMockBaseUrl();
  const enabled = launchAutoCheckEnabled({
    prefsAutoCheck: loadPrefs().updates?.autoCheck === true,
    envValue: process.env.PI_NOOK_UPDATER_AUTOCHECK,
    headlessEval: HEADLESS_EVAL,
    mockBase: mockBase ? String(mockBase) : null,
  });
  if (enabled) {
    if (!updaterAutoCheckStarted) scheduleUpdaterAutoCheck(false);
  } else {
    stopUpdaterAutoCheck();
  }
}

/**
 * Local microphone permission gate: only audio-only `media` requests from the
 * app's own renderer are granted (on an explicit user gesture in the UI).
 * Video capture and other origins are denied; no always-on recording exists.
 */
function installAppMediaPermission(win: BrowserWindow): void {
  try {
    const ses = win.webContents.session;
    const isAppContents = (webContents: WebContents | null | undefined) => {
      const url = (() => {
        try {
          return webContents?.getURL?.() || "";
        } catch {
          return "";
        }
      })();
      return Boolean(webContents && webContents === win.webContents && isAllowedAppUrl(url));
    };
    ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
      if (permission === "clipboard-sanitized-write" || permission === "clipboard-read") {
        callback(isAppContents(webContents));
        return;
      }
      if (permission !== "media") {
        callback(false);
        return;
      }
      try {
        const mediaTypes = Array.isArray((details as { mediaTypes?: unknown })?.mediaTypes)
          ? ((details as { mediaTypes: unknown[] }).mediaTypes as string[])
          : [];
        callback(isAppContents(webContents) && mediaTypes.includes("audio") && !mediaTypes.includes("video"));
      } catch {
        callback(false);
      }
    });
    ses.setPermissionCheckHandler((webContents, permission, origin, details) => {
      if (permission === "clipboard-sanitized-write" || permission === "clipboard-read") {
        return isAppContents(webContents) || (!webContents && isAllowedAppOrigin(origin));
      }
      if (permission !== "media") return false;
      const mediaType = (details as { mediaType?: unknown } | undefined)?.mediaType;
      return isAppContents(webContents) && (mediaType === "audio" || !mediaType);
    });
  } catch {
    // best effort: renderer getUserMedia still requires an explicit user gesture
  }
}

function safeVisualError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error || "");
  return message.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200) || fallback;
}

function showDesktopNotification(title: unknown, body: unknown): boolean {
  if (HEADLESS_EVAL) return true;
  if (!Notification.isSupported()) return false;
  new Notification({
    title: String(title || "Pi Nook"),
    body: String(body || ""),
    silent: false,
  }).show();
  return true;
}

function resolveRoutineSessionPath(sessionPath?: string, workspace?: string): string | null {
  if (sessionPath) return sessionPath;
  const activeId = getActiveProfileId(getBaseAgentDir());
  const parsed = activeRpcKey ? parseRpcKey(activeRpcKey) : null;
  if (parsed && parsed.profileId === activeId && parsed.kind === "session") return parsed.target;
  let sessions: ReturnType<typeof listSessions> = [];
  try {
    sessions = listSessions(getAgentDir());
  } catch {
    sessions = [];
  }
  if (!sessions.length) return null;
  try {
    const prefs = loadProfilePrefs(activeId);
    if (prefs.lastSessionPath) {
      const last = sessions.find((info) => path.resolve(info.path) === path.resolve(String(prefs.lastSessionPath)));
      if (last) return last.path;
    }
  } catch {
    // ignore prefs lookup failure
  }
  const byRecent = (a: (typeof sessions)[number], b: (typeof sessions)[number]) =>
    (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
  if (workspace) {
    const inWorkspace = sessions
      .filter((info) => info.cwd && path.resolve(info.cwd) === path.resolve(workspace))
      .sort(byRecent)[0];
    if (inWorkspace) return inWorkspace.path;
  }
  const active = sessions.filter((info) => isSessionBusyInPool(info.path)).sort(byRecent)[0];
  return active ? active.path : null;
}

/**
 * Routine action runner. Only local-first actions are supported: inbox note,
 * desktop notification and a prompt sent through the existing pooled Pi RPC
 * path for an existing session (same permission bridge/sandbox as UI runs; no
 * shell/exec/network action and no automatic permission approvals).
 */
async function runRoutineAction(routine: Routine): Promise<{ ok: boolean; status?: "ok" | "error" | "skipped"; errorCode?: string; error?: string }> {
  const action = routine.action;
  if (action.type === "inbox_note") {
    const item = addInboxItem(inboxConfigRoot(), {
      kind: action.kind || "note",
      text: action.text,
      source: "routine",
      ...(routine.workspace ? { workspace: routine.workspace } : {}),
    });
    broadcastToWindows("inbox:changed", { reason: "routine", id: item.id });
    return { ok: true, status: "ok" };
  }
  if (action.type === "notify") {
    if (!showDesktopNotification(action.title, action.body)) {
      throw Object.assign(new Error("Desktop notifications are unavailable"), { code: "ENOTIFY" });
    }
    return { ok: true, status: "ok" };
  }
  if (action.type === "prompt_session") {
    const target = resolveRoutineSessionPath(action.sessionPath, routine.workspace);
    if (!target) throw Object.assign(new Error("No target session is available"), { code: "ESESSION" });
    const sessions = listSessions(getAgentDir());
    const resolvedTarget = path.resolve(target);
    const info =
      sessions.find((entry) => path.resolve(entry.path) === resolvedTarget) ||
      sessions.find((entry) => entry.id === target);
    if (!info) throw Object.assign(new Error("Target session was not found"), { code: "ESESSION" });
    if (!existsSync(info.path)) throw Object.assign(new Error("Target session file is missing"), { code: "ESESSION" });
    const baseAgentDir = getBaseAgentDir();
    const activeProfileId = getActiveProfileId(baseAgentDir);
    const prefs = loadProfilePrefs(activeProfileId);
    const cwd = info.cwd || routine.workspace || prefs.lastWorkspace || homedir();
    const ensured = await ensurePooledRpc({
      activeProfileId,
      agentDir: getAgentDir(),
      baseAgentDir,
      prefs,
      cwd,
      sessionPath: info.path,
      activate: false,
    });
    await ensured.rpc.command({ type: "prompt", message: action.prompt });
    return { ok: true, status: "ok" };
  }
  throw Object.assign(new Error("Unsupported routine action"), { code: "EACTION" });
}

function getRoutinesService(): RoutinesService {
  if (!routinesService) {
    routinesService = new RoutinesService({
      getConfigRoot: () => inboxConfigRoot(),
      runner: (routine) => runRoutineAction(routine),
      now: () => Date.now(),
      tickIntervalMs: 30_000,
      broadcast: (channel, payload) => broadcastToWindows(channel, payload),
      log: (message) => process.stderr.write(`[routines] ${message}\n`),
    });
  }
  return routinesService;
}

function createLocalApiServer(): LocalApiServer {
  return new LocalApiServer({
    version: app.getVersion(),
    configRoot: () => inboxConfigRoot(),
    now: () => Date.now(),
    log: (message) => process.stderr.write(`[local-api] ${message}\n`),
    services: {
      inbox: {
        list: (filter) => {
          const result = listInbox(inboxConfigRoot(), {
            ...(filter.kind !== undefined ? { kind: filter.kind as any } : {}),
            ...(filter.archived !== undefined ? { archived: filter.archived as any } : {}),
            ...(filter.done !== undefined ? { done: filter.done as any } : {}),
            ...(filter.query !== undefined ? { query: filter.query } : {}),
          });
          if (filter.limit && result.items.length > filter.limit) {
            return { ...result, items: result.items.slice(0, filter.limit) };
          }
          return result;
        },
        add: (input) => addInboxItem(inboxConfigRoot(), input as any),
        setDone: (id, done) => toggleInboxItem(inboxConfigRoot(), id, done),
        setArchived: (id, archived) => archiveInboxItem(inboxConfigRoot(), id, archived),
        remove: (id) => deleteInboxItem(inboxConfigRoot(), id),
      },
      focus: {
        snapshot: () => sweepExpiredFocus(inboxConfigRoot()),
        start: (input) => startFocus(inboxConfigRoot(), input as any),
        pause: () => pauseFocus(inboxConfigRoot()),
        resume: () => resumeFocus(inboxConfigRoot()),
        finish: (input) => finishFocus(inboxConfigRoot(), input as any),
        stop: () => stopFocus(inboxConfigRoot()),
      },
      routines: {
        list: () => getRoutinesService().list(),
        run: (id) => getRoutinesService().runRoutine(id, { manual: true }),
      },
      router: {
        preview: (input) => previewRoute(inboxConfigRoot(), input as any),
        usage: (input) => getRouterUsageSummary(inboxConfigRoot(), input.sessionId ? { sessionId: input.sessionId } : {}),
      },
      sessions: {
        list: () =>
          listSessions(getAgentDir()).map((info) => ({
            id: info.id,
            title: info.title || info.name || "Untitled",
            workspace: info.cwd || "",
            busy: isSessionBusyInPool(info.path),
            updatedAt: info.updatedAt,
          })),
      },
    },
  });
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (HEADLESS_EVAL) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(): void {
  const prefs = loadPrefs();
  const bounds = resolvedInitialBounds(prefs);
  const iconPath = path.join(projectRoot, "build", "icon.png");
  mainWindow = new BrowserWindow({
    width: bounds?.width ?? 1440,
    height: bounds?.height ?? 900,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#08152e",
    frame: false,
    title: "Pi Nook",
    show: false,
    ...(HEADLESS_EVAL ? { focusable: false, skipTaskbar: true } : {}),
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
      ...(HEADLESS_EVAL ? { paintWhenInitiallyHidden: true, offscreen: process.env.PI_NOOK_EVAL_OFFSCREEN !== "0", backgroundThrottling: false } : {}),
    },
  });

  if (bounds?.maximized && !HEADLESS_EVAL) mainWindow.maximize();
  configureApplicationMenu();
  installAppMediaPermission(mainWindow);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(projectRoot, "dist", "index.html"));
  }

  mainWindow.webContents.on("did-finish-load", () => {
    flushPendingOpenRequests();
  });

  mainWindow.once("ready-to-show", () => {
    if (!HEADLESS_EVAL) mainWindow?.show();
  });

  if (process.env.PI_DESKTOP_DEVTOOLS === "1") {
    mainWindow.webContents.openDevTools({ mode: "detach" });
  }

  const saveBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const normal = mainWindow.getNormalBounds();
    const next: WindowBounds = {
      x: normal.x,
      y: normal.y,
      width: normal.width,
      height: normal.height,
      maximized: mainWindow.isMaximized(),
    };
    updatePrefs({ windowBounds: next });
  };
  const scheduleBounds = () => {
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
    saveBoundsTimer = setTimeout(saveBounds, 400);
  };
  mainWindow.on("resize", scheduleBounds);
  mainWindow.on("move", scheduleBounds);
  mainWindow.on("maximize", scheduleBounds);
  mainWindow.on("unmaximize", scheduleBounds);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  attachAppNavigationGuards(mainWindow);
  attachUnloadGuard(mainWindow);

  mainWindow.on("close", () => {
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
    saveBounds();
  });
  mainWindow.on("closed", () => {
    terminal.killAll();
    failPendingWindowPrompts();
    mainWindow = null;
  });
  browserManager?.attachWindow(mainWindow);
}

/**
 * Bind all agent-dir-scoped main-process services to a profile. Called once at
 * app ready and again on live profile switch/delete. The permissions bridge and
 * RPC pool resolve getAgentDir() dynamically, so they are not recreated here.
 */
async function rebindProfileServices(agentDir: string, profileId: string): Promise<void> {
  const previousAgentDir = boundAgentDir;
  const baseAgentDir = getBaseAgentDir();
  const nextAgentDir = path.resolve(agentDir);
  const errors: string[] = [];
  // Drop Flight Recorder session/built caches on profile switch/rebind so
  // deleted or previous-profile sessions are never kept in memory.
  try {
    resetFlightCache();
  } catch {
    // best-effort cache reset
  }
  resetRpcIdleReaper();
  const failure = (label: string, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[pi-nook] failed to ${label}: ${message}\n`);
    errors.push(`${label}: ${message}`);
  };
  try {
    checkpoints.setBaseDir(checkpointsDirForProfile(baseAgentDir, profileId));
  } catch (error) {
    failure("set checkpoints dir", error);
  }
  try {
    if (previousAgentDir && previousAgentDir !== nextAgentDir) closeMemoryStore(previousAgentDir);
  } catch (error) {
    failure("close previous memory store", error);
  }
  try {
    initializeMemoryStore(nextAgentDir);
  } catch (error) {
    failure("initialize memory store", error);
  }
  try {
    if (recall) {
      recall.stop();
      recall = null;
    }
    recall = new RecallService({
      agentDir: nextAgentDir,
      sessionRoot: resolveSessionRoot(nextAgentDir),
      checkpoints,
      onProgress: (progress) => sendToRenderer("recall:index-progress", progress),
      log: (message) => process.stderr.write(`[recall] ${message}\n`),
    });
    recall.start();
  } catch (error) {
    recall = null;
    failure("start recall indexer", error);
  }
  try {
    mcpService = new McpService({
      agentDir: nextAgentDir,
      log: (message) => process.stderr.write(`[mcp] ${message}\n`),
    });
    skillsService = new SkillsService({ agentDir: nextAgentDir, builtinSkillsDir: getBuiltinSkillsDir() });
  } catch (error) {
    mcpService = null;
    skillsService = null;
    failure("rebind MCP/skills services", error);
  }
  try {
    if (lspBridge) {
      lspBridge.stop();
      lspBridge = null;
    }
    if (lspService) {
      try {
        await lspService.shutdown();
      } catch {}
      lspService = null;
    }
    lspService = new LspService({
      agentDir: nextAgentDir,
      onChange: () => sendToRenderer("lsp:changed"),
      log: (message) => process.stderr.write(`[lsp] ${message}\n`),
    });
    lspBridge = new LspBridge({
      service: lspService,
      log: (message) => process.stderr.write(`[lsp] ${message}\n`),
    });
    await lspBridge.start();
  } catch (error) {
    try {
      lspBridge?.stop();
    } catch {}
    lspBridge = null;
    if (lspService) {
      try {
        await lspService.shutdown();
      } catch {}
      lspService = null;
    }
    failure("start LSP bridge", error);
  }
  try {
    if (browserBridge) {
      browserBridge.stop();
      browserBridge = null;
    }
    if (browserManager) {
      browserManager.stopManager();
      browserManager = null;
    }
    searchService = new SearchService(nextAgentDir);
    browserManager = new BrowserManager({
      agentDir: nextAgentDir,
      onState: (state) => sendToRenderer("browser:state", state),
      onOpenRequested: () => sendToRenderer("browser:open-requested"),
      log: (message) => process.stderr.write(`[browser] ${message}\n`),
    });
    browserBridge = new BrowserBridge({
      browser: browserManager,
      search: searchService,
      allowPrivateHosts: process.env.PI_NOOK_BROWSER_ALLOW_PRIVATE === "1",
      log: (message) => process.stderr.write(`[browser] ${message}\n`),
    });
    await browserBridge.start();
    if (mainWindow && !mainWindow.isDestroyed()) browserManager.attachWindow(mainWindow);
  } catch (error) {
    try {
      browserBridge?.stop();
    } catch {}
    try {
      browserManager?.stopManager();
    } catch {}
    browserBridge = null;
    browserManager = null;
    searchService = null;
    failure("start browser layer", error);
  }
  try {
    if (stopWatching) {
      stopWatching();
      stopWatching = null;
    }
    stopWatching = watchSessions(nextAgentDir, () => sendToRenderer("sessions:changed"));
  } catch (error) {
    stopWatching = null;
    failure("watch sessions", error);
  }
  // Bridge tokens/ports were rotated above; pooled RPCs spawned before this
  // point still carry the old PI_NOOK_LSP_*/PI_NOOK_BROWSER_* env and are
  // stopped by callers once the rebind succeeds or rolls back.
  bridgeEpoch += 1;
  boundAgentDir = nextAgentDir;
  if (errors.length > 0) {
    throw new Error(`Profile service bind failed: ${errors.join("; ")}`);
  }
}

function registerIpc(): void {
  ipcMain.handle("permissions:get", () => {
    const snapshot = getPermissionsSnapshot(getAgentDir());
    const bridge = getPermissionBridge();
    return bridge ? bridge.augmentSnapshot(snapshot) : snapshot;
  });

  ipcMain.handle("permissions:set", (_event, config: unknown) => {
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error("Invalid permissions config");
    }
    savePermissionsConfig(config, getAgentDir());
    const snapshot = getPermissionsSnapshot(getAgentDir());
    getPermissionBridge()?.notifyChanged(snapshot);
    return snapshot;
  });

  ipcMain.handle("permissions:test", (_event, command: unknown, config?: unknown) => {
    if (typeof command !== "string") throw new Error("Invalid permission test command");
    const cfg = config && typeof config === "object" && !Array.isArray(config) ? (config as any) : undefined;
    return testBashCommand(command, cfg, getAgentDir());
  });

  ipcMain.handle("permissions:respond", (_event, response: unknown) => {
    const bridge = getPermissionBridge();
    if (!bridge) return false;
    if (!response || typeof response !== "object" || Array.isArray(response)) return false;
    const payload = response as PermissionResponse;
    if (typeof payload.id !== "string" || typeof payload.action !== "string") return false;
    const result = bridge.respond(payload);
    if (!result.ok) vlog("permissions_respond_failed", { error: result.error || "unknown" });
    return Boolean(result.ok);
  });

  ipcMain.handle("permissions:reset", () => {
    resetPermissionsConfig(getAgentDir());
    const snapshot = getPermissionsSnapshot(getAgentDir());
    getPermissionBridge()?.notifyChanged(snapshot);
    return snapshot;
  });

  ipcMain.handle("permissions:sandbox-status", () => detectSandboxStatus());

  ipcMain.handle("app:info", () => {
    const prefs = loadPrefs();
    const agentDir = getAgentDir();
    let runtime: ReturnType<typeof getPiRuntime> | null = null;
    try {
      runtime = getPiRuntime(prefs, agentDir);
    } catch {
      runtime = null;
    }
    return {
      name: "Pi Nook",
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      piBinary: runtime?.entry ?? "",
      piRuntime: runtime?.kind ?? "missing",
      piVersion: runtime?.version ?? "—",
      piEntry: runtime?.entry ?? "",
      piNodeVersion: runtime?.nodeVersion ?? process.versions.node,
      piExtensions: runtime?.extensions ?? [],
      piProviderBundled: Boolean(runtime?.providerBundled),
      agentDir,
      sessionRoot: resolveSessionRoot(agentDir),
      homeDir: homedir(),
      legacyAgentDir: legacyPiAgentDir(),
      legacySessionRoot: legacyPiSessionRoot(),
      userData: app.getPath("userData"),
    };
  });

  ipcMain.handle("inbox:list", (_event, filters: Record<string, unknown> = {}) => listInbox(inboxConfigRoot(), filters as any));
  ipcMain.handle("inbox:add", (_event, input: Record<string, unknown> = {}) => {
    const item = addInboxItem(inboxConfigRoot(), input as any);
    broadcastToWindows("inbox:changed", { reason: "add", id: item.id });
    return item;
  });
  ipcMain.handle("inbox:update", (_event, payload: { id?: string; patch?: Record<string, unknown> } = {}) => {
    const item = updateInboxItem(inboxConfigRoot(), payload?.id, (payload?.patch || {}) as any);
    broadcastToWindows("inbox:changed", { reason: "update", id: item.id });
    return item;
  });
  ipcMain.handle("inbox:toggle", (_event, payload: { id?: string; done?: boolean } = {}) => {
    const item = toggleInboxItem(inboxConfigRoot(), payload?.id, payload?.done);
    broadcastToWindows("inbox:changed", { reason: "toggle", id: item.id });
    return item;
  });
  ipcMain.handle("inbox:archive", (_event, payload: { id?: string; archived?: boolean } = {}) => {
    const item = archiveInboxItem(inboxConfigRoot(), payload?.id, payload?.archived === undefined ? true : payload?.archived);
    broadcastToWindows("inbox:changed", { reason: "archive", id: item.id });
    return item;
  });
  ipcMain.handle("inbox:delete", (_event, payload: { id?: string } = {}) => {
    const result = deleteInboxItem(inboxConfigRoot(), payload?.id);
    if (result.removed) broadcastToWindows("inbox:changed", { reason: "delete", id: result.id });
    return result;
  });
  ipcMain.handle("inbox:clear-archived", () => {
    const result = clearArchivedInbox(inboxConfigRoot());
    if (result.removed > 0) broadcastToWindows("inbox:changed", { reason: "clear-archived", removed: result.removed });
    return result;
  });
  ipcMain.handle("focus:get", () => sweepExpiredFocus(inboxConfigRoot()));
  ipcMain.handle("focus:start", (_event, input: Record<string, unknown> = {}) => {
    const result = startFocus(inboxConfigRoot(), (input || {}) as any);
    broadcastToWindows("focus:changed", { reason: "start", id: result.active?.id });
    return result;
  });
  ipcMain.handle("focus:pause", () => {
    const result = pauseFocus(inboxConfigRoot());
    broadcastToWindows("focus:changed", { reason: "pause", id: result.active?.id });
    return result;
  });
  ipcMain.handle("focus:resume", () => {
    const result = resumeFocus(inboxConfigRoot());
    broadcastToWindows("focus:changed", { reason: "resume", id: result.active?.id });
    return result;
  });
  ipcMain.handle("focus:finish", (_event, input: { completed?: boolean } = {}) => {
    const result = finishFocus(inboxConfigRoot(), (input || {}) as any);
    broadcastToWindows("focus:changed", { reason: "finish", id: result.finalized?.id });
    return result;
  });
  ipcMain.handle("focus:stop", () => {
    const result = stopFocus(inboxConfigRoot());
    broadcastToWindows("focus:changed", { reason: "stop", id: result.finalized?.id });
    return result;
  });
  ipcMain.handle("focus:start-break", (_event, input: Record<string, unknown> = {}) => {
    const result = startBreak(inboxConfigRoot(), (input || {}) as any);
    broadcastToWindows("focus:changed", { reason: "break-start", id: result.active?.id });
    return result;
  });
  ipcMain.handle("focus:skip-break", () => {
    const result = skipBreak(inboxConfigRoot());
    broadcastToWindows("focus:changed", { reason: "break-skip" });
    return result;
  });
  ipcMain.handle("focus:stats", (_event, query: Record<string, unknown> = {}) => getFocusStats(inboxConfigRoot(), (query || {}) as any));
  ipcMain.handle("focus:history", (_event, query: Record<string, unknown> = {}) => listFocusHistory(inboxConfigRoot(), (query || {}) as any));
  ipcMain.handle("focus:clear-history", () => {
    const result = clearFocusHistory(inboxConfigRoot());
    broadcastToWindows("focus:changed", { reason: "clear-history" });
    return result;
  });

  // ---- Model Router + Usage/Cost Guard (v0.5.0 step 21) ----
  ipcMain.handle("router:config:get", () => loadRouterConfig(inboxConfigRoot()));
  ipcMain.handle("router:config:set", (_event, config: unknown) => {
    const saved = saveRouterConfig(inboxConfigRoot(), config);
    broadcastToWindows("router:changed", { reason: "config" });
    return saved;
  });
  ipcMain.handle("router:preview", (_event, input: unknown) => previewRoute(inboxConfigRoot(), input));
  ipcMain.handle("router:usage", (_event, query: Record<string, unknown> = {}) =>
    getRouterUsageSummary(inboxConfigRoot(), { sessionId: query?.sessionId as string | null | undefined }),
  );
  ipcMain.handle("router:record-usage", (_event, input: unknown) => recordRouterUsage(inboxConfigRoot(), input));
  ipcMain.handle("router:reset-usage", () => {
    const result = resetRouterUsage(inboxConfigRoot());
    broadcastToWindows("router:changed", { reason: "reset" });
    return result;
  });

  // ---- Local speech-to-text (v0.5.0 step 26): audio never leaves this PC ----
  ipcMain.handle("stt:status", () => getSttService().status());
  ipcMain.handle("stt:config:get", () => getSttService().getConfig());
  ipcMain.handle("stt:config:set", (_event, config: unknown) => {
    const saved = getSttService().setConfig(config);
    broadcastToWindows("stt:changed", { reason: "config" });
    return saved;
  });
  ipcMain.handle("stt:transcribe", async (_event, input: unknown) => {
    try {
      return await getSttService().transcribe(input);
    } catch (error) {
      if (error instanceof SttError) {
        return { ok: false, code: error.code, error: error.message, attempts: error.attempts || [] };
      }
      return { ok: false, code: "STT_FAILED", error: "Local speech recognition failed", attempts: [] };
    }
  });
  ipcMain.handle("stt:models:download", async (_event, input: unknown) => {
    const installBinary = Boolean(input && typeof input === "object" && (input as { installBinary?: unknown }).installBinary === true);
    try {
      const result = await getSttService().downloadModel(input, {
        onStep: (step) => broadcastToWindows("stt:changed", { reason: "install", step }),
      });
      if (installBinary && result.ok === true && result.binaryPath) {
        broadcastToWindows("stt:changed", { reason: "install", step: "done", pack: result.pack });
      } else {
        broadcastToWindows("stt:changed", { reason: "model", pack: result.pack });
      }
      return result;
    } catch (error) {
      if (error instanceof SttError) return { ok: false, code: error.code, error: error.message };
      return {
        ok: false,
        code: installBinary ? "STT_BINARY_DOWNLOAD_FAILED" : "STT_MODEL_DOWNLOAD_FAILED",
        error: installBinary ? "Could not install the local TinyASR runtime and model" : "Could not download the local TinyASR model pack",
      };
    }
  });
  ipcMain.handle("stt:cancel", () => getSttService().cancel());

  ipcMain.handle("updates:state", () => getUpdaterService().getState());
  ipcMain.handle("updates:check", () => getUpdaterService().check());
  ipcMain.handle("updates:download", () => getUpdaterService().download());
  ipcMain.handle("updates:cancel", () => getUpdaterService().cancel());
  ipcMain.handle("updates:install", () => getUpdaterService().install());
  ipcMain.handle("updates:open-release", () => getUpdaterService().openReleasePage());

  // ---- Visual Context Capture (v0.5.0 step 20) ----
  ipcMain.handle("visual:sources", async () => await getVisualContextService().listSources());
  ipcMain.handle("visual:capture-source", async (_event, payload: { sourceId?: unknown; maxWidth?: unknown; maxHeight?: unknown } = {}) =>
    await getVisualContextService().captureSource(payload?.sourceId, {
      maxWidth: Number(payload?.maxWidth) || undefined,
      maxHeight: Number(payload?.maxHeight) || undefined,
    }),
  );
  ipcMain.handle("visual:save-capture", (_event, payload: { dataUrl?: unknown; name?: unknown } = {}) => {
    try {
      const artifact = getVisualContextService().saveCapture({ dataUrl: payload?.dataUrl, name: payload?.name });
      return { ok: true, ...artifact };
    } catch (error) {
      return { ok: false, error: safeVisualError(error, "Could not save capture") };
    }
  });
  ipcMain.handle("visual:copy-clipboard", async (_event, payload: { dataUrl?: unknown } | unknown = {}) => {
    const dataUrl = payload && typeof payload === "object" ? (payload as { dataUrl?: unknown }).dataUrl : payload;
    return await getVisualContextService().copyClipboard(dataUrl);
  });
  ipcMain.handle("visual:read-clipboard", async () => await getVisualContextService().readClipboard());
  ipcMain.handle("visual:delete-capture", (_event, payload: { id?: unknown } | unknown) => {
    const id = payload && typeof payload === "object" ? (payload as { id?: unknown }).id : payload;
    try {
      const result = getVisualContextService().deleteCapture(id);
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, deleted: false, id: typeof id === "string" ? id : "", error: safeVisualError(error, "Invalid capture id") };
    }
  });
  ipcMain.handle("visual:pick-browser-element", async (_event, payload: { tabId?: unknown } = {}) => {
    if (!browserManager) {
      return { ok: false, code: "ENOBROWSER", error: "Embedded browser is not available" };
    }
    const tabId = typeof payload?.tabId === "string" && payload.tabId ? payload.tabId : null;
    return await browserManager.pickElement(tabId);
  });
  ipcMain.handle("visual:cancel-pick", async () => {
    if (!browserManager) return { ok: true };
    return await browserManager.cancelPick();
  });
  ipcMain.handle("routines:list", () => getRoutinesService().list());
  ipcMain.handle("routines:get", (_event, id: unknown) => getRoutinesService().get(id));
  ipcMain.handle("routines:create", (_event, payload: unknown) => getRoutinesService().create(payload));
  ipcMain.handle("routines:update", (_event, payload: { id?: unknown; patch?: unknown } = {}) =>
    getRoutinesService().update(payload?.id, payload?.patch || {}),
  );
  ipcMain.handle("routines:delete", (_event, id: unknown) => getRoutinesService().delete(id));
  ipcMain.handle("routines:enable", (_event, payload: { id?: unknown; confirm?: unknown } = {}) => {
    if (payload?.confirm !== true) throw new RoutinesError("Confirmation required to enable a routine", "ECONFIRM");
    return getRoutinesService().setEnabled(payload?.id, true);
  });
  ipcMain.handle("routines:disable", (_event, id: unknown) => getRoutinesService().setEnabled(id, false));
  ipcMain.handle("routines:run", async (_event, id: unknown) => getRoutinesService().runRoutine(id, { manual: true }));
  ipcMain.handle("routines:history", (_event, query: Record<string, unknown> = {}) =>
    getRoutinesService().history(query as any),
  );
  ipcMain.handle("spotlight:open", () => {
    showMainWindow();
    broadcastToWindows("spotlight:open");
    return { ok: true };
  });
  ipcMain.handle("quick-capture:open", () => {
    showMainWindow();
    broadcastToWindows("quick-capture:open");
    return { ok: true };
  });

  ipcMain.handle("rpc:start", async (_event, options: { cwd: string; sessionPath?: string | null }) => {
    const startGeneration = ++rpcStartGeneration;
    const baseAgentDir = getBaseAgentDir();
    const activeProfileId = getActiveProfileId(baseAgentDir);
    const prefs = loadProfilePrefs(activeProfileId);
    const agentDir = getAgentDir();

    let cwd = typeof options?.cwd === "string" && options.cwd.trim() ? path.resolve(options.cwd) : path.resolve(prefs.lastWorkspace || process.env.HOME || "/");
    if (!existsSync(cwd)) cwd = process.env.HOME || "/";
    let sessionPath: string | null;
    if (typeof options?.sessionPath === "string" && options.sessionPath.trim()) {
      sessionPath = path.resolve(options.sessionPath);
    } else if (options?.sessionPath === undefined && prefs.lastSessionPath) {
      sessionPath = path.resolve(prefs.lastSessionPath);
    } else {
      sessionPath = null;
    }
    if (sessionPath && !existsSync(sessionPath)) sessionPath = null;

    const ensured = await ensurePooledRpc({ activeProfileId, agentDir, baseAgentDir, prefs, cwd, sessionPath, activate: true });
    if (startGeneration !== rpcStartGeneration) {
      // A newer rpc:start superseded this one while it was spawning. Never
      // persist stale profile prefs and stop/evict the superseded process so
      // only the latest selection stays active.
      if (rpc !== ensured.rpc) {
        for (const [poolKey, entry] of Array.from(rpcPool.entries())) {
          if (entry.rpc !== ensured.rpc) continue;
          rpcPool.delete(poolKey);
          clearApprovalsForPoolEntry(entry);
        }
        try {
          await ensured.rpc.stop();
        } catch {}
        notifyWorkingChanged();
      }
      return { cwd, sessionPath, binary: ensured.runtime.entry, runtime: ensured.runtime.kind, piVersion: ensured.runtime.version, reused: ensured.reused, superseded: true };
    }
    // Subagent sessions live under <sessionRoot>/swarm and are viewable from
    // Mission Control; never persist them as the app's last chat.
    const swarmRootPath = path.join(resolveSessionRoot(agentDir), "swarm");
    const viewingSwarmSession = Boolean(sessionPath && (sessionPath === swarmRootPath || sessionPath.startsWith(`${swarmRootPath}${path.sep}`)));
    if (sessionPath && !viewingSwarmSession) {
      updateProfilePrefs(activeProfileId, { lastSessionPath: sessionPath, lastWorkspace: cwd });
    } else if (!sessionPath) {
      updateProfilePrefs(activeProfileId, { lastSessionPath: null, lastWorkspace: cwd });
    } else {
      updateProfilePrefs(activeProfileId, { lastWorkspace: cwd });
    }
    const current = loadProfilePrefs(activeProfileId);
    const recent = [cwd, ...(current.recentWorkspaces || []).filter((p) => p !== cwd)].slice(0, 8);
    updateProfilePrefs(activeProfileId, { recentWorkspaces: recent });
    // Ensure session directory exists so watchers can observe new sessions.
    mkdirSync(resolveSessionRoot(agentDir), { recursive: true });
    return { cwd, sessionPath, binary: ensured.runtime.entry, runtime: ensured.runtime.kind, piVersion: ensured.runtime.version, reused: ensured.reused };
  });

  const ALLOWED_COMMANDS = new Set([
    "prompt",
    "steer",
    "follow_up",
    "abort",
    "clear_queue",
    "new_session",
    "get_state",
    "get_messages",
    "set_model",
    "cycle_model",
    "get_available_models",
    "set_thinking_level",
    "cycle_thinking_level",
    "get_available_thinking_levels",
    "set_steering_mode",
    "set_follow_up_mode",
    "compact",
    "set_auto_compaction",
    "set_auto_retry",
    "abort_retry",
    "get_session_stats",
    "export_html",
    "switch_session",
    "fork",
    "clone",
    "get_fork_messages",
    "get_entries",
    "get_tree",
    "get_last_assistant_text",
    "set_session_name",
    "get_commands",
  ]);

  ipcMain.handle("rpc:command", async (_event, command: Record<string, any>) => {
    if (!rpc || !rpc.isRunning) throw new Error("Pi RPC is not running");
    if (!command || typeof command.type !== "string" || !ALLOWED_COMMANDS.has(command.type)) {
      throw new Error(`Unsupported RPC command: ${String(command?.type)}`);
    }
    const activeEntry = activeRpcKey ? rpcPool.get(activeRpcKey) : undefined;
    if (activeEntry?.rpc === rpc) activeEntry.lastUsed = Date.now();
    const startedAt = Date.now();
    vlog("rpc_command", { type: command.type, id: command.id, ...describeRpcCommand(command) });
    try {
      const result = await rpc.command(command);
      vlog("rpc_command_result", {
        type: command.type,
        id: command.id,
        ms: Date.now() - startedAt,
        resultKeys: result && typeof result === "object" ? Object.keys(result).slice(0, 30) : [],
        resultSummary: command.type === "get_messages" ? undefined : truncateLogValue(result),
      });
      return result;
    } catch (error) {
      vlog("rpc_command_error", {
        type: command.type,
        id: command.id,
        ms: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  });

  ipcMain.handle("rpc:extension-response", async (_event, record: Record<string, any>) => {
    if (!rpc || !rpc.isRunning) return;
    if (!record || record.type !== "extension_ui_response" || typeof record.id !== "string") {
      throw new Error("Invalid extension UI response");
    }
    const activeEntry = activeRpcKey ? rpcPool.get(activeRpcKey) : undefined;
    if (activeEntry?.rpc === rpc) activeEntry.lastUsed = Date.now();
    rpc.writeRaw(record);
  });

  // Detached IDE inline AI uses the main window's guarded sendPrompt path
  // (session readiness, router, compaction queue) instead of raw rpc.command.
  ipcMain.handle("rpc:send-prompt", async (_event, payload: { text?: unknown } = {}) => {
    const text = typeof payload?.text === "string" ? payload.text.trim() : "";
    if (!text || text.length > 200_000) return false;
    return await requestMainWindowPrompt(text);
  });

  ipcMain.handle("rpc:prompt-response", (_event, payload: { id?: unknown; ok?: unknown } = {}) => {
    const id = typeof payload?.id === "string" ? payload.id : "";
    const pending = id ? pendingWindowPrompts.get(id) : undefined;
    if (!pending) return false;
    pendingWindowPrompts.delete(id);
    clearTimeout(pending.timer);
    pending.resolve(payload?.ok === true);
    return true;
  });

  ipcMain.handle("rpc:rekey", async (_event, sessionPath: string) => {
    if (!rpc || typeof sessionPath !== "string" || !sessionPath.trim()) return false;
    const resolvedSessionPath = path.resolve(sessionPath);
    const profileId = getActiveProfileId(getBaseAgentDir());
    const oldKey = activeRpcKey;
    const entry = oldKey ? rpcPool.get(oldKey) : undefined;
    const nextKey = rpcKeyFor(profileId, resolvedSessionPath, entry?.cwd || process.cwd());
    if (oldKey === nextKey) return true;
    const existing = rpcPool.get(nextKey);
    if (existing && existing.rpc !== entry?.rpc && existing.rpc.isRunning) {
      // Another pooled process already serves this session file. Adopt it as
      // the active process and stop the superseded one so one active session
      // path maps to exactly one live Pi process.
      if (oldKey) rpcPool.delete(oldKey);
      existing.lastUsed = Date.now();
      existing.sessionPath = resolvedSessionPath;
      rpcPool.set(nextKey, existing);
      activeRpcKey = nextKey;
      const supersededRpc = rpc;
      rpc = existing.rpc;
      if (supersededRpc && supersededRpc !== existing.rpc) {
        try {
          await supersededRpc.stop();
        } catch {}
      }
      if (entry) clearApprovalsForPoolEntry(entry);
      notifyWorkingChanged();
      return true;
    }
    if (existing && existing.rpc !== entry?.rpc) {
      // Dead/stale entry already stored under the target key: drop it first.
      rpcPool.delete(nextKey);
      clearApprovalsForPoolEntry(existing);
    }
    if (oldKey) rpcPool.delete(oldKey);
    if (entry) {
      entry.lastUsed = Date.now();
      entry.sessionPath = resolvedSessionPath;
      rpcPool.set(nextKey, entry);
    }
    activeRpcKey = nextKey;
    notifyWorkingChanged();
    return true;
  });

  async function stopIdleRpcAfterProviderChange(): Promise<void> {
    await stopIdlePooledRpcs();
  }

  ipcMain.handle("doctor:run", async (_event, payload: Record<string, any> = {}) => {
    const prefs = loadPrefs();
    const agentDir = getAgentDir();
    let runtime: ReturnType<typeof getPiRuntime> | null = null;
    try {
      runtime = getPiRuntime(prefs, agentDir);
    } catch {
      runtime = null;
    }
    const active = activeRpcKey ? rpcPool.get(activeRpcKey) : undefined;
    const report = await runDoctor({
      agentDir,
      sessionRoot: resolveSessionRoot(agentDir),
      cwd: typeof payload?.cwd === "string" && payload.cwd.trim() ? payload.cwd : prefs.lastWorkspace || homedir(),
      version: app.getVersion(),
      live: Boolean(payload?.live),
      appInfo: {
        piRuntime: runtime?.kind ?? "missing",
        piVersion: runtime?.version ?? "—",
        piEntry: runtime?.entry ?? "",
        electron: process.versions.electron,
        node: process.versions.node,
      },
      rpc: {
        running: Boolean(active?.rpc?.isRunning),
        busy: Boolean(active?.busy),
        compacting: Boolean(active?.compacting),
      },
    });
    vlog("doctor_run", { live: Boolean(payload?.live), summary: report.summary, checks: report.checks?.length });
    return { report, text: redactDoctorReport(report) };
  });

  ipcMain.handle("profiles:list", () => listProfiles(getBaseAgentDir()));
  ipcMain.handle("profiles:create", (_event, payload: { id?: string; name?: string; description?: string; cloneFrom?: string; cloneMemory?: boolean } = {}) =>
    profileMutations(() => {
      const base = getBaseAgentDir();
      const profile = createProfile(base, payload || {});
      const listing = listProfiles(base);
      broadcastToWindows("profiles:changed", { activeId: listing.activeId, profiles: listing.profiles });
      return profile;
    }),
  );
  ipcMain.handle("profiles:set-active", async (_event, id: string) =>
    profileMutations(async () => {
      const base = getBaseAgentDir();
      const previousActiveId = getActiveProfileId(base);
      const targetId = String(id || "default");
      if (targetId === previousActiveId) {
        return { ok: true, activeId: previousActiveId, profiles: listProfiles(base).profiles };
      }
      // Prepare the target profile before mutating active state or touching the
      // previous RPC/services, so a broken target cannot destabilize the current chat.
      const preparedDir = prepareProfileRuntime(base, targetId);
      const result = setActiveProfile(base, targetId);
      if (result.activeId === previousActiveId) {
        return { ok: true, activeId: result.activeId, profiles: listProfiles(base).profiles };
      }
      // Keep the previous active RPC alive/pooled until the new profile's services
      // are bound; on failure it remains usable for the rollback/hydration path.
      const oldRpc = rpc;
      const oldKey = activeRpcKey;
      const oldEntry = oldKey ? rpcPool.get(oldKey) : undefined;
      try {
        const newActiveId = result.activeId;
        const newAgentDir = preparedDir;
        await rebindProfileServices(newAgentDir, newActiveId);
        // Success: now stop the old active RPC, then stop any background pooled
        // RPCs whose env still carries the previous LSP/browser bridge creds.
        rpc = null;
        activeRpcKey = null;
        if (oldKey) rpcPool.delete(oldKey);
        clearApprovalsForPoolEntry(oldEntry);
        notifyWorkingChanged();
        if (oldRpc) {
          try {
            await oldRpc.stop();
          } catch {}
        }
        await stopPooledRpcsWithStaleBridges();
        const listing = listProfiles(base);
        const payload = { activeId: listing.activeId, profiles: listing.profiles };
        clearSessionApprovals(undefined, previousActiveId);
        vlog("profile_set_active", { activeId: newActiveId, previousActiveId, agentDir: newAgentDir });
        broadcastToWindows("profiles:changed", payload);
        sendToRenderer("sessions:changed");
        sendToRenderer("swarm:state", swarm.listGroupsPreview());
        return { ok: true, activeId: listing.activeId, profiles: listing.profiles };
      } catch (error) {
        process.stderr.write(`[pi-nook] failed to switch profile to ${result.activeId}: ${error instanceof Error ? error.message : String(error)}\n`);
        try {
          setActiveProfile(base, previousActiveId);
          const restoredDir = prepareProfileRuntime(base, previousActiveId);
          await rebindProfileServices(restoredDir, previousActiveId);
          // Rollback recreated the bridges too, so the old RPC's bridge
          // credentials/tokens are dead. Drop it and restart pooled RPCs
          // lazily with the restored profile's live bridge endpoints.
          rpc = null;
          activeRpcKey = null;
          await stopPooledRpcsWithStaleBridges();
          broadcastToWindows("profiles:changed", { activeId: previousActiveId, profiles: listProfiles(base).profiles });
          sendToRenderer("sessions:changed");
          sendToRenderer("swarm:state", swarm.listGroupsPreview());
        } catch (restoreError) {
          process.stderr.write(`[pi-nook] failed to restore profile ${previousActiveId}: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}\n`);
        }
        throw error;
      }
    }),
  );
  ipcMain.handle("profiles:delete", (_event, id: string) =>
    profileMutations(async () => {
      const base = getBaseAgentDir();
      const targetId = String(id || "");
      if (targetId === "default") throw new Error("The default profile cannot be deleted");
      const previousActiveId = getActiveProfileId(base);
      const listingBefore = listProfiles(base);
      const target = listingBefore.profiles.find((profile) => profile.id === targetId);
      if (!target) throw new Error(`Unknown profile: ${targetId}`);
      const targetDir = path.resolve(target.agentDir);
      const wasActive = previousActiveId === targetId;
      const boundToTarget = Boolean(boundAgentDir && path.resolve(boundAgentDir) === targetDir);

      // 1. Deny/drop pending permissions before any await so stale responses can
      // never persist rules into (or recreate) the deleted profile directory.
      const permissionBridge = getPermissionBridge();
      if (permissionBridge) {
        try {
          permissionBridge.denyPendingForScope({ profileId: targetId, agentDir: targetDir }, "Profile deleted");
        } catch {}
      }
      clearSessionApprovals(undefined, targetId);

      // 2. Stop pooled RPC processes belonging to the profile being deleted.
      for (const [key, entry] of Array.from(rpcPool.entries())) {
        const parsed = parseRpcKey(key);
        if (!parsed || parsed.profileId !== targetId) continue;
        rpcPool.delete(key);
        clearApprovalsForPoolEntry(entry);
        if (rpc === entry.rpc) {
          rpc = null;
          activeRpcKey = null;
        }
        try {
          await entry.rpc.stop();
        } catch {}
      }
      notifyWorkingChanged();

      // 3. Cancel/stop swarm groups owned by the deleted profile.
      try {
        await swarm.cancelForProfile(targetDir, targetId, "Profile deleted");
      } catch {}

      // 4. Quiesce profile-bound services/handles before removing the directory.
      if (boundToTarget) {
        if (recall) {
          const oldRecall = recall;
          recall = null;
          try {
            await oldRecall.stopAndWait();
          } catch {}
        }
        if (browserBridge) {
          try { browserBridge.stop(); } catch {}
          browserBridge = null;
        }
        if (browserManager) {
          try { browserManager.stopManager(); } catch {}
          browserManager = null;
        }
        searchService = null;
        if (stopWatching) {
          try { stopWatching(); } catch {}
          stopWatching = null;
        }
        if (lspBridge) {
          try { lspBridge.stop(); } catch {}
          lspBridge = null;
        }
        if (lspService) {
          try { await lspService.shutdown(); } catch {}
          lspService = null;
        }
        mcpService = null;
        skillsService = null;
        boundAgentDir = null;
      }
      try {
        closeMemoryStore(targetDir);
      } catch {}
      // The deleted profile's sessions must not linger in Flight Recorder caches.
      try {
        resetFlightCache();
      } catch {}

      // 5. Delete the directory; rmSync errors propagate honestly and leave active state untouched.
      let result: ReturnType<typeof deleteProfile>;
      try {
        result = deleteProfile(base, targetId);
      } catch (error) {
        if (boundToTarget || wasActive) {
          try {
            const restoredDir = prepareProfileRuntime(base, previousActiveId);
            await rebindProfileServices(restoredDir, previousActiveId);
            await stopPooledRpcsWithStaleBridges();
          } catch (restoreError) {
            process.stderr.write(`[pi-nook] failed to restore profile services after delete error: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}\n`);
          }
        }
        throw error;
      }
      try {
        deleteProfilePrefs(targetId);
      } catch (error) {
        process.stderr.write(`[pi-nook] failed to remove prefs for deleted profile ${targetId}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
      if (wasActive || boundToTarget) {
        try {
          const newAgentDir = prepareProfileRuntime(base, result.activeId);
          await rebindProfileServices(newAgentDir, result.activeId);
          await stopPooledRpcsWithStaleBridges();
        } catch (error) {
          process.stderr.write(`[pi-nook] failed to rebind default profile after delete: ${error instanceof Error ? error.message : String(error)}\n`);
        }
        sendToRenderer("sessions:changed");
        sendToRenderer("swarm:state", swarm.listGroupsPreview());
      }
      const listing = listProfiles(base);
      broadcastToWindows("profiles:changed", { activeId: listing.activeId, profiles: listing.profiles });
      vlog("profile_deleted", { id: targetId, activeId: result.activeId, wasActive });
      return { ...result, profiles: listing.profiles };
    }),
  );
  ipcMain.handle("profiles:export", (_event, id: string) => exportProfileJson(getBaseAgentDir(), String(id || "")));
  ipcMain.handle("profiles:import", (_event, payload: unknown) =>
    profileMutations(() => {
      const base = getBaseAgentDir();
      const profile = importProfile(base, payload);
      const listing = listProfiles(base);
      broadcastToWindows("profiles:changed", { activeId: listing.activeId, profiles: listing.profiles });
      return profile;
    }),
  );
  ipcMain.handle("profiles:set-nook-theme", (_event, payload: { id?: string; theme?: unknown } = {}) =>
    profileMutations(() => {
      if (!payload || typeof payload !== "object" || Array.isArray(payload) || !Object.prototype.hasOwnProperty.call(payload, "theme")) {
        throw new Error("Nook theme is required (use null to reset)");
      }
      if (payload.theme === undefined) throw new Error("Nook theme is required (use null to reset)");
      const base = getBaseAgentDir();
      const id = String(payload.id || getActiveProfileId(base));
      const theme = payload.theme === null ? null : payload.theme;
      const profile = setProfileNookTheme(base, id, theme);
      const listing = listProfiles(base);
      broadcastToWindows("profiles:changed", { activeId: listing.activeId, profiles: listing.profiles });
      vlog("profile_set_nook_theme", { id, custom: profile.nookCustom });
      return { ok: true, profile, activeId: listing.activeId, profiles: listing.profiles };
    }),
  );
  ipcMain.handle("nook:presets:list", () => listNookPresets(getBaseAgentDir()));
  ipcMain.handle("nook:presets:save", (_event, payload: { name?: unknown; theme?: unknown } = {}) => {
    const result = saveNookPreset(getBaseAgentDir(), payload || {});
    vlog("nook_preset_saved", { id: result.preset.id, name: result.preset.name, count: result.presets.length });
    return result;
  });
  ipcMain.handle("nook:presets:remove", (_event, id: string) => {
    const result = deleteNookPreset(getBaseAgentDir(), String(id || ""));
    vlog("nook_preset_removed", { id: String(id || ""), count: result.presets.length });
    return result;
  });

  ipcMain.handle("providers:catalog", () => providerCatalog());
  ipcMain.handle("providers:list", () => listProviders({ agentDir: getAgentDir() }));
  ipcMain.handle("providers:test", async (_event, payload: Record<string, any>) => {
    const result = await testProvider({ agentDir: getAgentDir() }, payload || {});
    vlog("provider_test", {
      providerId: payload?.providerId ?? payload?.presetId ?? payload?.id,
      mode: payload?.mode,
      ok: Boolean((result as any)?.ok),
      latencyMs: (result as any)?.latencyMs,
      error: (result as any)?.error,
    });
    return result;
  });
  ipcMain.handle("providers:save", async (_event, payload: Record<string, any>) => {
    const result = await saveProviderConfig({ agentDir: getAgentDir() }, (payload || {}) as any);
    await stopIdleRpcAfterProviderChange();
    vlog("provider_save", {
      providerId: (payload as any)?.providerId ?? (payload as any)?.id,
      presetId: (payload as any)?.presetId,
      mode: (payload as any)?.mode,
      resultKeys: result && typeof result === "object" ? Object.keys(result) : [],
    });
    return result;
  });
  ipcMain.handle("providers:refresh-models", async (_event, providerId: string) => {
    const result = await refreshProviderModels({ agentDir: getAgentDir() }, providerId);
    vlog("providers_refresh_models", { providerId, ok: result.ok, models: result.models.length, persisted: result.persisted });
    return result;
  });
  ipcMain.handle("providers:remove", async (_event, providerId: string) => {
    const result = await removeProvider({ agentDir: getAgentDir() }, String(providerId || ""));
    await stopIdleRpcAfterProviderChange();
    vlog("provider_remove", { providerId: String(providerId || ""), resultSummary: truncateLogValue(result) });
    return result;
  });

  ipcMain.handle("rpc:stop", async () => {
    const old = rpc;
    const key = activeRpcKey;
    const keyEntry = key ? rpcPool.get(key) : undefined;
    rpc = null;
    activeRpcKey = null;
    if (key) rpcPool.delete(key);
    for (const [poolKey, entry] of Array.from(rpcPool.entries())) {
      if (old && entry.rpc === old) {
        rpcPool.delete(poolKey);
        clearApprovalsForPoolEntry(entry);
      }
    }
    clearApprovalsForPoolEntry(keyEntry);
    notifyWorkingChanged();
    if (old) await old.stop();
    if (keyEntry?.rpc && keyEntry.rpc !== old) await keyEntry.rpc.stop();
    return true;
  });

  ipcMain.handle("swarm:list", () => swarm.listGroups());
  ipcMain.handle("swarm:get-group", (_event, payload: { groupId?: string }) =>
    swarm.getGroup(String(payload?.groupId || "")),
  );
  ipcMain.handle("swarm:events", (_event, payload: { groupId?: string; limit?: number }) =>
    swarm.getGroupEvents(String(payload?.groupId || ""), typeof payload?.limit === "number" ? payload.limit : undefined),
  );
  ipcMain.handle("swarm:agent-transcript", (_event, payload: { groupId?: string; agentId?: string }) =>
    swarm.getAgentTranscript(String(payload?.groupId || ""), String(payload?.agentId || "")),
  );
  ipcMain.handle("swarm:cancel", (_event, payload: { groupId?: string; agentId?: string }) => {
    const groupId = typeof payload?.groupId === "string" ? payload.groupId : "";
    const agentId = typeof payload?.agentId === "string" && payload.agentId ? payload.agentId : undefined;
    if (groupId) return swarm.cancel(groupId, agentId);
    return swarm.cancelAll();
  });
  ipcMain.handle("swarm:steer", (_event, payload: { groupId?: string; agentId?: string; message?: string; extensionMs?: number }) =>
    swarm.steer(String(payload?.groupId || ""), String(payload?.agentId || ""), String(payload?.message || ""), {
      extensionMs: typeof payload?.extensionMs === "number" ? payload.extensionMs : undefined,
    }),
  );
  ipcMain.handle("swarm:extend", (_event, payload: { groupId?: string; agentId?: string; extensionMs?: number }) =>
    swarm.extendDeadline(
      String(payload?.groupId || ""),
      typeof payload?.agentId === "string" && payload.agentId ? payload.agentId : undefined,
      typeof payload?.extensionMs === "number" ? payload.extensionMs : undefined,
    ),
  );
  ipcMain.handle("swarm:recall", (_event, payload: { groupId?: string; agentId?: string }) =>
    swarm.recall(
      String(payload?.groupId || ""),
      typeof payload?.agentId === "string" && payload.agentId ? payload.agentId : undefined,
    ),
  );
  ipcMain.handle("swarm:agent-diff", (_event, payload: { groupId?: string; agentId?: string }) =>
    swarm.getAgentDiff(String(payload?.groupId || ""), String(payload?.agentId || "")),
  );
  ipcMain.handle("swarm:apply", (_event, payload: { groupId?: string; agentId?: string; files?: string[] }) =>
    swarm.applyAgent(
      String(payload?.groupId || ""),
      String(payload?.agentId || ""),
      Array.isArray(payload?.files) ? payload.files.map(String) : undefined,
    ),
  );
  ipcMain.handle("swarm:apply-group", (_event, payload: { groupId?: string; agentIds?: string[] }) =>
    swarm.applyGroup(
      String(payload?.groupId || ""),
      Array.isArray(payload?.agentIds) ? payload.agentIds.map(String) : undefined,
    ),
  );
  ipcMain.handle("swarm:discard", (_event, payload: { groupId?: string; agentId?: string }) =>
    swarm.discardAgent(String(payload?.groupId || ""), String(payload?.agentId || "")),
  );

  ipcMain.handle("stage:list", (_event, payload: { cwd?: string } = {}) => getStageService().listTakes(String(payload?.cwd || "")));
  ipcMain.handle("stage:create", (_event, payload: { cwd?: string; label?: string; model?: string; prompt?: string } = {}) =>
    getStageService().createTake({
      cwd: String(payload?.cwd || ""),
      label: typeof payload?.label === "string" ? payload.label : undefined,
      model: typeof payload?.model === "string" ? payload.model : undefined,
      prompt: typeof payload?.prompt === "string" ? payload.prompt : undefined,
    }),
  );
  ipcMain.handle("stage:diff", (_event, takeId: string) => getStageService().getTakeDiff(String(takeId || "")));
  ipcMain.handle("stage:promote", (_event, payload: { takeId?: string; files?: string[]; sessionId?: string } = {}) =>
    getStageService().promoteTake(String(payload?.takeId || ""), {
      files: Array.isArray(payload?.files) ? payload.files.map(String) : undefined,
      sessionId: typeof payload?.sessionId === "string" ? payload.sessionId : undefined,
    }),
  );
  ipcMain.handle("stage:compare", (_event, takeIds: string[]) => getStageService().compareTakes(Array.isArray(takeIds) ? takeIds.map(String) : []));
  ipcMain.handle("stage:discard", (_event, takeId: string) => getStageService().discardTake(String(takeId || "")));
  ipcMain.handle("chronicle:tree", (_event, payload: { sessionPath?: string } = {}) =>
    buildChronicle(String(payload?.sessionPath || ""), { sessionRoot: resolveSessionRoot(getAgentDir()) }),
  );

  ipcMain.handle("checkpoints:list", (_event, payload: { cwd?: string; sessionId?: string } = {}) =>
    checkpoints.listCheckpoints({
      cwd: typeof payload?.cwd === "string" && payload.cwd ? payload.cwd : undefined,
      sessionId: typeof payload?.sessionId === "string" && payload.sessionId ? payload.sessionId : undefined,
    }),
  );
  ipcMain.handle("checkpoints:diff", (_event, id: string) => checkpoints.getCheckpointDiff(String(id || "")));
  ipcMain.handle("checkpoints:diff-pair", (_event, payload: { fromId?: string; toId?: string }) =>
    checkpoints.getCheckpointPairDiff(String(payload?.fromId || ""), String(payload?.toId || "")),
  );
  ipcMain.handle("checkpoints:restore", (_event, payload: { id?: string; sessionId?: string; label?: string; files?: string[] }) =>
    checkpoints.restoreCheckpoint(String(payload?.id || ""), {
      sessionId: typeof payload?.sessionId === "string" && payload.sessionId ? payload.sessionId : undefined,
      label: typeof payload?.label === "string" && payload.label ? payload.label : undefined,
      files: Array.isArray(payload?.files) ? payload.files.map(String) : undefined,
    }),
  );
  ipcMain.handle("checkpoints:delete", (_event, id: string) => checkpoints.deleteCheckpoint(String(id || "")));

  ipcMain.handle("mcp:state", async (_event, payload: { cwd?: string; refresh?: boolean } = {}) => {
    if (!mcpService) throw new Error("MCP service is not available");
    return await mcpService.getState(String(payload?.cwd || ""), { refresh: Boolean(payload?.refresh) });
  });
  ipcMain.handle("mcp:set-enabled", async (_event, payload: { cwd?: string; name?: string; enabled?: boolean }) => {
    if (!mcpService) throw new Error("MCP service is not available");
    return await mcpService.setEnabled(String(payload?.cwd || ""), String(payload?.name || ""), Boolean(payload?.enabled));
  });
  ipcMain.handle("mcp:reload", async (_event, payload: { cwd?: string } = {}) => {
    if (!mcpService) throw new Error("MCP service is not available");
    mcpService.clearCache();
    return await mcpService.getState(String(payload?.cwd || ""), { refresh: true });
  });
  ipcMain.handle("mcp:open-config", async (_event, payload: { cwd?: string; scope?: string } = {}) => {
    if (!mcpService) throw new Error("MCP service is not available");
    const scope = payload?.scope === "project" ? "project" : "user";
    const file = mcpService.ensureConfigFile(String(payload?.cwd || ""), scope);
    const error = await shell.openPath(file);
    return { path: file, ...(error ? { error } : {}) };
  });
  ipcMain.handle("project:set-trust", async (_event, payload: { cwd?: string; trusted?: boolean }) => {
    const agentDir = getAgentDir();
    const cwd = String(payload?.cwd || "");
    setProjectTrust(agentDir, cwd, Boolean(payload?.trusted));
    mcpService?.clearCache();
    skillsService?.clearCache();
    lspService?.clearDiagnostics(cwd);
    sendToRenderer("project-trust:changed", { cwd, trusted: Boolean(payload?.trusted) });
    return { cwd, trusted: Boolean(payload?.trusted) };
  });
  ipcMain.handle("lsp:state", async (_event, payload: { cwd?: string; refresh?: boolean } = {}) => {
    if (!lspService) throw new Error("LSP service is not available");
    return await lspService.getSummary(String(payload?.cwd || ""), { refresh: Boolean(payload?.refresh) });
  });
  ipcMain.handle("lsp:diagnostics", async (_event, payload: { cwd?: string; path?: string; refresh?: boolean } = {}) => {
    if (!lspService) throw new Error("LSP service is not available");
    if (!payload?.path) throw new Error("path is required");
    return await lspService.checkFile(String(payload?.cwd || ""), String(payload.path), { refresh: Boolean(payload?.refresh) });
  });
  ipcMain.handle("skills:list", (_event, payload: { cwd?: string; refresh?: boolean } = {}) => {
    if (!skillsService) throw new Error("Skills service is not available");
    return skillsService.listSkills(String(payload?.cwd || ""), { refresh: Boolean(payload?.refresh) });
  });
  ipcMain.handle("skills:read", (_event, payload: { cwd?: string; path?: string } = {}) => {
    if (!skillsService) throw new Error("Skills service is not available");
    return skillsService.readSkill(String(payload?.cwd || ""), String(payload?.path || ""));
  });
  ipcMain.handle("skills:set-enabled", (_event, payload: { cwd?: string; path?: string; enabled?: boolean } = {}) => {
    if (!skillsService) throw new Error("Skills service is not available");
    return skillsService.setEnabled(String(payload?.cwd || ""), String(payload?.path || ""), Boolean(payload?.enabled));
  });

  ipcMain.handle("terminal:create", (_event, options: { cwd?: string; cols?: number; rows?: number }) =>
    terminal.create({
      cwd: typeof options?.cwd === "string" ? options.cwd : undefined,
      cols: options?.cols,
      rows: options?.rows,
    }),
  );
  ipcMain.handle("terminal:write", (_event, payload: { id?: string; data?: string }) =>
    terminal.write(String(payload?.id || ""), String(payload?.data ?? "")),
  );
  ipcMain.handle("terminal:resize", (_event, payload: { id?: string; cols?: number; rows?: number }) =>
    terminal.resize(String(payload?.id || ""), payload?.cols, payload?.rows),
  );
  ipcMain.handle("terminal:kill", (_event, id: string) => terminal.kill(String(id || "")));

  ipcMain.handle("sessions:list", () => listSessions(getAgentDir()));
  ipcMain.handle("sessions:busy", () => workingSessionPaths());
  ipcMain.handle("sessions:branch-state", (_event, sessionPath: string) =>
    getSessionBranchState(getAgentDir(), String(sessionPath || "")),
  );
  ipcMain.handle("sessions:history", (_event, sessionPath: string) =>
    getSessionHistory(resolveSessionRoot(getAgentDir()), String(sessionPath || "")),
  );

  ipcMain.handle("sessions:rename", async (_event, payload: { sessionPath?: string; name?: string }) => {
    const result = renameSession(getAgentDir(), String(payload?.sessionPath || ""), String(payload?.name || ""));
    sendToRenderer("sessions:changed");
    return result;
  });

  ipcMain.handle("sessions:delete", async (_event, sessionPath: string) => {
    const resolved = path.resolve(String(sessionPath || ""));
    for (const [key, entry] of Array.from(rpcPool.entries())) {
      const parsed = parseRpcKey(key);
      if (!parsed || parsed.kind !== "session" || parsed.target !== resolved) continue;
      rpcPool.delete(key);
      clearApprovalsForPoolEntry(entry);
      if (rpc === entry.rpc) {
        rpc = null;
        activeRpcKey = null;
      }
      await entry.rpc.stop();
    }
    notifyWorkingChanged();
    await deleteSession(getAgentDir(), sessionPath);
    sendToRenderer("sessions:changed");
    return true;
  });

  ipcMain.handle("context:breakdown", async (_event, payload: Record<string, any> = {}) => {
    const agentDir = getAgentDir();
    const baseAgentDir = getBaseAgentDir();
    const sessionRoot = resolveSessionRoot(agentDir);
    const model =
      payload?.model && typeof payload.model === "object"
        ? {
            provider: String(payload.model.provider || ""),
            id: String(payload.model.id || ""),
            contextWindow: Number(payload.model.contextWindow) || 0,
          }
        : null;
    const contextWindow =
      Number(payload?.contextWindow) ||
      Number(model?.contextWindow) ||
      Number(payload?.compaction?.contextWindow) ||
      0;
    const usage =
      payload?.usage && typeof payload.usage === "object"
        ? {
            tokens:
              typeof payload.usage.tokens === "number" && Number.isFinite(payload.usage.tokens)
                ? payload.usage.tokens
                : null,
            contextWindow: Number(payload.usage.contextWindow) || 0,
            percent: typeof payload.usage.percent === "number" && Number.isFinite(payload.usage.percent) ? payload.usage.percent : null,
            estimated: Boolean(payload.usage.estimated),
          }
        : null;
    let compaction: Record<string, any> | null = null;
    try {
      compaction = getCompactionSettings(agentDir, {
        provider: model?.provider || "",
        modelId: model?.id || "",
        contextWindow,
      });
    } catch {
      compaction =
        payload?.compaction && typeof payload.compaction === "object"
          ? {
              enabled: payload.compaction.enabled !== false,
              reserveTokens: Number(payload.compaction.reserveTokens) || undefined,
              keepRecentTokens: Number(payload.compaction.keepRecentTokens) || undefined,
              limit: Number(payload.compaction.limit) || undefined,
              contextWindow,
            }
          : null;
    }
    const activeEntry = activeRpcKey ? rpcPool.get(activeRpcKey) : undefined;
    const payloadSession =
      typeof payload?.sessionPath === "string" && payload.sessionPath.trim() ? payload.sessionPath : null;
    const sessionPath = payloadSession || activeEntry?.sessionPath || null;
    const prefs = loadProfilePrefs(getActiveProfileId(baseAgentDir));
    const cwd =
      typeof payload?.cwd === "string" && payload.cwd.trim()
        ? payload.cwd
        : activeEntry?.cwd || prefs.lastWorkspace || "";
    try {
      return buildSessionContextBreakdown({
        agentDir,
        baseAgentDir,
        sessionRoot,
        sessionPath,
        cwd,
        model,
        contextWindow,
        usage,
        compaction,
      });
    } catch {
      return buildSessionContextBreakdown({
        agentDir,
        baseAgentDir,
        sessionRoot,
        sessionPath: null,
        cwd,
        model,
        contextWindow,
        compaction,
      });
    }
  });

  ipcMain.handle("dialog:choose-directory", async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Choose workspace",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle("files:list", (_event, payload: { cwd?: string }) => listWorkspaceFiles(String(payload?.cwd || "")));
  ipcMain.handle("files:read", (_event, payload: { cwd?: string; path?: string }) =>
    readWorkspaceFile(String(payload?.cwd || ""), String(payload?.path || "")),
  );
  ipcMain.handle(
    "files:stage",
    (_event, payload: { name?: string; mimeType?: string; dataBase64?: string }) =>
      stageAttachment(getAgentDir(), {
        name: typeof payload?.name === "string" ? payload.name : undefined,
        mimeType: typeof payload?.mimeType === "string" ? payload.mimeType : undefined,
        dataBase64: typeof payload?.dataBase64 === "string" ? payload.dataBase64 : undefined,
      }),
  );
  ipcMain.handle("files:open", async (_event, payload: { cwd?: string; path?: string } = {}) => {
    const abs = resolveWorkspaceFilePath(String(payload?.cwd || ""), String(payload?.path || ""));
    const error = await shell.openPath(abs);
    if (error) throw new Error("Failed to open file");
    return { ok: true };
  });
  ipcMain.handle("files:read-audio", (_event, payload: { cwd?: string; path?: string } = {}) =>
    readWorkspaceAudio(String(payload?.cwd || ""), String(payload?.path || "")),
  );

  ipcMain.handle("media:fetch-image", async (_event, payload: { url?: string } = {}) => {
    const url = String(payload?.url || "").trim();
    if (!mediaService) mediaService = new RemoteImageService();
    try {
      const result = await mediaService.fetchImage(url, {
        allowPrivateHosts: process.env.PI_NOOK_MEDIA_ALLOW_PRIVATE === "1",
      });
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, url, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle("settings:compaction:get", (_event, payload: { provider?: string; modelId?: string; contextWindow?: number }) =>
    getCompactionSettings(getAgentDir(), payload || {}),
  );
  ipcMain.handle(
    "settings:compaction:set",
    (
      _event,
      payload: {
        provider?: string;
        modelId?: string;
        contextWindow?: number;
        limit?: number;
        keepRecentTokens?: number;
        reset?: boolean;
      },
    ) => applyCompactionSettings(getAgentDir(), payload || {}),
  );
  ipcMain.handle("settings:pi:get", () => getPiSettings(getAgentDir()));
  ipcMain.handle("settings:pi:set", async (_event, patch: unknown) => {
    const agentDir = getAgentDir();
    const before = getPiSettings(agentDir);
    const providers = listProviders({ agentDir }).providers;
    const providerIds = new Set(providers.map((provider) => provider.id));
    const modelCatalog = new Map(providers.map((provider) => [provider.id, provider.models.map((model) => model.id)]));
    const snapshot = applyPiSettings(agentDir, patch, {
      validateProvider: (provider) => providerIds.has(provider),
      validateModel: (provider, model) => {
        const known = modelCatalog.get(provider) || [];
        return known.length === 0 || known.includes(model);
      },
    });
    const defaultsChanged =
      before.defaultProvider !== snapshot.defaultProvider ||
      before.defaultModel !== snapshot.defaultModel ||
      before.defaultThinkingLevel !== snapshot.defaultThinkingLevel;
    if (defaultsChanged) await stopIdleRpcAfterProviderChange();
    vlog("settings_pi_set", {
      fields:
        patch && typeof patch === "object" && !Array.isArray(patch)
          ? Object.keys(patch as Record<string, unknown>)
          : [],
      defaultsChanged,
    });
    return snapshot;
  });

  ipcMain.handle("memory:list", () => listMemory(getAgentDir()));
  ipcMain.handle("memory:read", (_event, name: string) => readMemory(getAgentDir(), String(name)));
  ipcMain.handle("memory:write", (_event, payload: { name: string; content: string }) =>
    writeMemory(getAgentDir(), String(payload?.name), String(payload?.content ?? "")),
  );
  ipcMain.handle("memory:index", () => memoryIndexInfo(getAgentDir()));
  ipcMain.handle("memory:facts:list", (_event, options?: { tag?: string; limit?: number }) =>
    listMemoryFacts(getAgentDir(), options || {}),
  );
  ipcMain.handle("memory:facts:get", (_event, id: string) => getMemoryFact(getAgentDir(), String(id)));
  ipcMain.handle("memory:facts:search", (_event, payload: { query: string; limit?: number }) =>
    searchMemoryFacts(getAgentDir(), String(payload?.query ?? ""), Number(payload?.limit) || 20),
  );
  ipcMain.handle("memory:facts:add", (_event, payload: { title: string; body: string; tags?: string[] | string }) =>
    addMemoryFact(getAgentDir(), {
      title: String(payload?.title ?? ""),
      body: String(payload?.body ?? ""),
      tags: payload?.tags,
    }),
  );
  ipcMain.handle("memory:facts:update", (_event, payload: { id: string; title?: string; body?: string; tags?: string[] | string }) =>
    updateMemoryFact(getAgentDir(), String(payload?.id ?? ""), {
      title: payload?.title,
      body: payload?.body,
      tags: payload?.tags,
    }),
  );
  ipcMain.handle("memory:facts:delete", (_event, id: string) => deleteMemoryFact(getAgentDir(), String(id)));

  const recallOptions = (payload: any = {}) => ({
    query: String(payload?.query || ""),
    workspace: payload?.workspace ? String(payload.workspace) : null,
    role: payload?.role ? String(payload.role) : null,
    tool: payload?.tool ? String(payload.tool) : null,
    sessionPath: payload?.sessionPath ? String(payload.sessionPath) : null,
    from: payload?.from ? String(payload.from) : null,
    to: payload?.to ? String(payload.to) : null,
    kind: payload?.kind ? String(payload.kind) : null,
    cursor: payload?.cursor,
    limit: payload?.limit,
  });
  ipcMain.handle("recall:search", async (_event, payload: any = {}) => (recall ? await recall.search(recallOptions(payload)) : []));
  ipcMain.handle("recall:search-page", async (_event, payload: any = {}) =>
    recall ? await recall.searchPage(recallOptions(payload)) : { results: [], nextCursor: null, total: 0 },
  );
  ipcMain.handle("recall:export", async (_event, payload: any = {}) => {
    if (!recall) throw new Error("Recall is not available");
    const format = payload?.format === "json" ? "json" : "md";
    const exported = await recall.exportTrail({ ...recallOptions(payload), format, limit: payload?.limit || 500 });
    const evalSaveDir = process.env.PI_NOOK_EVAL_SAVE_DIR;
    if (evalSaveDir) {
      mkdirSync(evalSaveDir, { recursive: true });
      const evalPath = path.join(evalSaveDir, exported.defaultName);
      writeFileSync(evalPath, exported.content, "utf8");
      return { canceled: false, filePath: evalPath, count: exported.count, format: exported.format };
    }
    const options = {
      title: "Export Recall trail",
      defaultPath: exported.defaultName,
      filters:
        format === "json"
          ? [{ name: "JSON", extensions: ["json"] }]
          : [{ name: "Markdown", extensions: ["md"] }],
    };
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { canceled: true };
    writeFileSync(result.filePath, exported.content, "utf8");
    return { canceled: false, filePath: result.filePath, count: exported.count, format: exported.format };
  });
  ipcMain.handle("recall:stats", () =>
    recall
      ? recall.stats()
      : { sessions: 0, messages: 0, dbBytes: 0, dbPath: "", indexedAt: null, indexing: false, progress: null },
  );
  ipcMain.handle("recall:reindex", () => (recall ? recall.reindex() : { started: false }));

  ipcMain.handle("flight:timeline", async (_event, payload: any = {}) =>
    await getFlightRecorder().timeline({
      sessionPath: String(payload?.sessionPath || ""),
      cursor: payload?.cursor ?? null,
      limit: payload?.limit,
      filter: payload?.filter ?? "all",
    }),
  );
  ipcMain.handle("flight:event", async (_event, payload: any = {}) =>
    await getFlightRecorder().event({
      sessionPath: String(payload?.sessionPath || ""),
      eventId: String(payload?.eventId || ""),
    }),
  );

  ipcMain.handle("browser:state", () => {
    if (browserManager) return browserManager.getState();
    const agentDir = getAgentDir();
    return { tabs: [], activeTabId: null, viewVisible: false, bounds: null, settings: loadBrowserSettings(agentDir) };
  });
  ipcMain.handle("browser:create-tab", async (_event, options: { url?: string; activate?: boolean } = {}) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.createTab({ url: options?.url ? String(options.url) : undefined, activate: options?.activate });
  });
  ipcMain.handle("browser:close-tab", async (_event, tabId: string) => {
    if (!browserManager) return false;
    await browserManager.closeTab(String(tabId));
    return true;
  });
  ipcMain.handle("browser:activate-tab", async (_event, tabId: string) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.activateTab(String(tabId));
  });
  ipcMain.handle("browser:navigate", async (_event, payload: { tabId?: string | null; url?: string }) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.navigate(payload?.tabId ?? null, String(payload?.url || ""));
  });
  ipcMain.handle("browser:open-url", async (_event, payload: { url?: string; newTab?: boolean }) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.openUrl(String(payload?.url || ""), { newTab: Boolean(payload?.newTab) });
  });
  ipcMain.handle("browser:go-back", async (_event, tabId?: string | null) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.goBack(tabId ?? null);
  });
  ipcMain.handle("browser:go-forward", async (_event, tabId?: string | null) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.goForward(tabId ?? null);
  });
  ipcMain.handle("browser:reload", async (_event, tabId?: string | null) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.reload(tabId ?? null);
  });
  ipcMain.handle("browser:stop", async (_event, tabId?: string | null) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.stop(tabId ?? null);
  });
  ipcMain.handle("browser:set-bounds", (_event, layout: BrowserBounds | null) => {
    if (!browserManager) return false;
    if (!layout) {
      browserManager.setLayout(null);
      return true;
    }
    browserManager.setLayout({
      visible: Boolean(layout.visible),
      x: Number(layout.x) || 0,
      y: Number(layout.y) || 0,
      width: Number(layout.width) || 1,
      height: Number(layout.height) || 1,
    });
    return true;
  });
  ipcMain.handle("browser:find", async (_event, payload: { tabId?: string | null; text?: string; forward?: boolean; findNext?: boolean }) => {
    if (!browserManager) return { matches: 0, activeMatch: 0, query: "" };
    return await browserManager.findInPage(payload?.tabId ?? null, String(payload?.text || ""), {
      forward: payload?.forward,
      findNext: payload?.findNext,
    });
  });
  ipcMain.handle("browser:stop-find", (_event, tabId?: string | null) => {
    browserManager?.stopFind(tabId ?? null);
    return true;
  });
  ipcMain.handle("browser:zoom", async (_event, payload: { tabId?: string | null; factor?: number }) => {
    if (!browserManager) throw new Error("Browser is not available");
    return await browserManager.setZoom(payload?.tabId ?? null, Number(payload?.factor) || 1);
  });
  ipcMain.handle("browser:history", (_event, payload: { query?: string; limit?: number } = {}) =>
    browserManager ? browserManager.history(String(payload?.query || ""), Number(payload?.limit) || 10) : [],
  );
  ipcMain.handle("browser:clear-history", () => {
    browserManager?.clearHistory();
    return true;
  });
  ipcMain.handle("browser:settings:get", () => (browserManager ? browserManager.getSettings() : loadBrowserSettings(getAgentDir())));
  ipcMain.handle("browser:settings:set", (_event, patch: Record<string, unknown>) =>
    browserManager ? browserManager.updateSettings(patch || {}) : loadBrowserSettings(getAgentDir()),
  );
  ipcMain.handle("browser:bridge-info", () =>
    process.env.PI_NOOK_EXPOSE_BROWSER_BRIDGE === "1" && browserBridge?.available
      ? { url: browserBridge.bridgeUrl, token: browserBridge.bridgeToken }
      : null,
  );

  ipcMain.handle(
    "search:query",
    async (_event, payload: { query?: string; provider?: string | null; limit?: number } = {}) => {
      if (!searchService) {
        return { ok: false, query: String(payload?.query || ""), provider: "", results: [], attempts: [], cached: false, tookMs: 0, errors: ["Search service unavailable"] };
      }
      return await searchService.query(String(payload?.query || ""), {
        provider: payload?.provider ? String(payload.provider) : null,
        limit: Number(payload?.limit) || undefined,
      });
    },
  );
  ipcMain.handle("search:config:get", () => (searchService ? searchService.getConfig() : getPublicSearchConfig(getAgentDir())));
  ipcMain.handle("search:config:set", (_event, patch: Record<string, unknown>) =>
    searchService ? searchService.updateConfig(patch || {}) : getPublicSearchConfig(getAgentDir()),
  );
  ipcMain.handle("search:test-provider", async (_event, payload: { provider?: string; query?: string } = {}) => {
    if (!searchService) return { ok: false, provider: "searxng", ms: 0, count: 0, error: "Search service unavailable" };
    return await searchService.testProvider(String(payload?.provider || ""), payload?.query ? String(payload.query) : undefined);
  });
  ipcMain.handle("search:clear-cache", () => {
    searchService?.clearCache();
    return true;
  });
  ipcMain.handle("scrape:page", async (_event, payload: { url?: string; maxChars?: number; hostedProvider?: "jina" | "firecrawl" | null } = {}) => {
    const cfg = scrapeOptionsFromSearchConfig(getAgentDir());
    return await scrapePage(String(payload?.url || ""), {
      timeoutMs: cfg.timeoutMs,
      maxBytes: cfg.maxBytes,
      hostedOptIn: cfg.hostedOptIn,
      jinaApiKey: cfg.jinaApiKey,
      firecrawlApiKey: cfg.firecrawlApiKey,
      firecrawlBaseUrl: cfg.firecrawlBaseUrl,
      maxChars: payload?.maxChars,
      hostedProvider: payload?.hostedProvider || null,
    });
  });

  ipcMain.handle("git:info", (_event, cwd: string) => getGitInfo(String(cwd || "")));
  ipcMain.handle("git:quick", (_event, cwd: string) => getGitQuick(String(cwd || "")));
  ipcMain.handle("git:diff", (_event, payload: { cwd?: string; path?: string; staged?: boolean; untracked?: boolean; origPath?: string }) =>
    getGitFileDiff(String(payload?.cwd || ""), String(payload?.path || ""), {
      staged: Boolean(payload?.staged),
      untracked: Boolean(payload?.untracked),
      origPath: typeof payload?.origPath === "string" ? payload.origPath : undefined,
    }),
  );
  ipcMain.handle("git:commit", (_event, payload: { cwd?: string; hash?: string }) =>
    getGitCommit(String(payload?.cwd || ""), String(payload?.hash || "")),
  );

  ipcMain.handle("migration:info", () => migrationInfo(getAgentDir()));
  ipcMain.handle("migration:import-sessions", async () => {
    const result = importSessionsFromPi(getAgentDir());
    sendToRenderer("sessions:changed");
    return result;
  });

  ipcMain.handle("app:relaunch", () => {
    if (HEADLESS_EVAL) return true;
    setTimeout(() => {
      const appImage = process.env.APPIMAGE;
      if (appImage && existsSync(appImage)) app.relaunch({ execPath: appImage });
      else app.relaunch();
      app.quit();
    }, 40);
    return true;
  });

  ipcMain.handle("prefs:get", () => loadProfilePrefs(getActiveProfileId(getBaseAgentDir())));
  ipcMain.handle("prefs:update", (_event, patch: Record<string, unknown>) => {
    const activeId = getActiveProfileId(getBaseAgentDir());
    const profilePatch: Partial<Pick<Prefs, "lastSessionPath" | "lastWorkspace" | "recentWorkspaces">> = {};
    const globalPatch: Record<string, unknown> = { ...(patch || {}) };
    if ("lastSessionPath" in globalPatch) {
      profilePatch.lastSessionPath = globalPatch.lastSessionPath as string | null;
      delete globalPatch.lastSessionPath;
    }
    if ("lastWorkspace" in globalPatch) {
      profilePatch.lastWorkspace = globalPatch.lastWorkspace as string | null;
      delete globalPatch.lastWorkspace;
    }
    if ("recentWorkspaces" in globalPatch) {
      profilePatch.recentWorkspaces = globalPatch.recentWorkspaces as string[];
      delete globalPatch.recentWorkspaces;
    }
    if (Object.keys(profilePatch).length > 0) updateProfilePrefs(activeId, profilePatch);
    if (Object.keys(globalPatch).length > 0) {
      updatePrefs(globalPatch as Partial<Prefs>);
      if ("updates" in globalPatch) syncUpdaterAutoCheckFromPrefs();
    }
    return loadProfilePrefs(activeId);
  });

  ipcMain.handle("prefs:ui:get", () => loadUiPrefs(getActiveProfileId(getBaseAgentDir())));
  ipcMain.handle("prefs:ui:set", (_event, patch: unknown) => {
    const activeId = getActiveProfileId(getBaseAgentDir());
    const next = updateUiPrefs(activeId, patch);
    try {
      if (patch && typeof patch === "object" && !Array.isArray(patch) && "uiLanguage" in patch) {
        broadcastToWindows("i18n:changed", { uiLanguage: next.uiLanguage });
      }
    } catch {
      // ignore broadcast failure
    }
    return next;
  });

  // Help Center / Onboarding / What's New state lives globally in prefs.json.
  // Auto-open is decided in main (env + headless gate) and returned with get;
  // renderer boot opens the modal once, while manual entry points always work.
  ipcMain.handle("help:state:get", () => {
    const state = loadHelpState();
    let autoOpen = null;
    try {
      autoOpen = resolveHelpAutoOpen({ help: state, headless: HEADLESS_EVAL, env: process.env });
    } catch {
      autoOpen = null;
    }
    return {
      state,
      autoOpen,
      latestOnboardingVersion: LATEST_ONBOARDING_VERSION,
      latestWhatsNewVersion: LATEST_WHATS_NEW_VERSION,
    };
  });
  ipcMain.handle("help:state:update", (_event, patch: unknown) => {
    const state = updateHelpState(patch);
    return {
      state,
      latestOnboardingVersion: LATEST_ONBOARDING_VERSION,
      latestWhatsNewVersion: LATEST_WHATS_NEW_VERSION,
    };
  });

  ipcMain.handle("themes:list", () => listThemes(getBaseAgentDir()));
  ipcMain.handle("themes:save", (_event, payload: unknown) => {
    const result = saveTheme(getBaseAgentDir(), payload);
    broadcastToWindows("themes:changed", { activeThemeId: result.activeThemeId });
    return result;
  });
  ipcMain.handle("themes:delete", (_event, themeId: unknown) => {
    const result = deleteTheme(getBaseAgentDir(), themeId);
    broadcastToWindows("themes:changed", { activeThemeId: result.activeThemeId });
    return result;
  });
  ipcMain.handle("themes:import", (_event, payload: unknown) => {
    const result = importThemes(getBaseAgentDir(), payload);
    if (result.imported.length > 0) broadcastToWindows("themes:changed", { activeThemeId: result.activeThemeId });
    return result;
  });
  ipcMain.handle("themes:export", (_event, payload?: unknown) => exportThemes(getBaseAgentDir(), payload as any));
  ipcMain.handle("themes:set-active", (_event, themeId: unknown) => {
    const result = setActiveTheme(getBaseAgentDir(), themeId);
    broadcastToWindows("themes:changed", { activeThemeId: result.activeThemeId });
    return result;
  });
  ipcMain.handle("themes:preview", async (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Theme preview payload must be an object");
    const input = payload as Record<string, unknown>;
    const theme = input.theme;
    if (!theme || typeof theme !== "object" || Array.isArray(theme)) throw new Error("Theme preview requires a theme");
    const timeoutMs = typeof input.timeoutMs === "number" ? input.timeoutMs : undefined;
    const action = await themePreviewBroker.request(
      theme as any,
      (preview) => broadcastToWindows("themes:preview", preview),
      timeoutMs,
      getActiveProfileId(getBaseAgentDir()),
    );
    return { action };
  });
  ipcMain.handle("themes:preview-respond", (_event, payload: unknown) =>
    themePreviewBroker.respond(payload, getActiveProfileId(getBaseAgentDir())),
  );

  ipcMain.handle("i18n:list", () => listLocales(getBaseAgentDir()));
  ipcMain.handle("i18n:save", (_event, payload: unknown) => {
    const result = saveLocalePack(getBaseAgentDir(), payload);
    broadcastToWindows("i18n:changed", { id: result.pack.id });
    return result;
  });
  ipcMain.handle("i18n:delete", (_event, id: unknown) => {
    const result = deleteLocalePack(getBaseAgentDir(), id);
    if (result.deleted) broadcastToWindows("i18n:changed", { id });
    return result;
  });
  ipcMain.handle("i18n:import", (_event, payload: unknown) => {
    const result = importLocales(getBaseAgentDir(), payload);
    if (result.imported.length > 0) broadcastToWindows("i18n:changed", { imported: result.imported.map((pack) => pack.id) });
    return result;
  });
  ipcMain.handle("i18n:export", (_event, payload?: unknown) => exportLocales(getBaseAgentDir(), payload as any));

  ipcMain.handle("plugins:list", () => listPlugins(getBaseAgentDir()));
  ipcMain.handle("plugins:get", (_event, id: unknown) => getPlugin(getBaseAgentDir(), id));
  ipcMain.handle("plugins:templates", () => listPluginTemplates());
  ipcMain.handle("plugins:save", async (_event, payload: unknown) => {
    const result = savePlugin(getBaseAgentDir(), payload);
    broadcastToWindows("plugins:changed", { restartRequired: true, id: result.plugin.id, enabled: result.plugin.enabled });
    await stopIdleRpcAfterProviderChange();
    return result;
  });
  ipcMain.handle("plugins:delete", async (_event, id: unknown) => {
    const result = deletePlugin(getBaseAgentDir(), id);
    if (result.deleted) {
      broadcastToWindows("plugins:changed", {
        restartRequired: true,
        id: typeof id === "string" ? id.trim() : undefined,
      });
      await stopIdleRpcAfterProviderChange();
    }
    return result;
  });
  ipcMain.handle("plugins:set-enabled", async (_event, payload: unknown) => {
    const result = setPluginEnabled(getBaseAgentDir(), payload);
    broadcastToWindows("plugins:changed", { restartRequired: true, id: result.plugin.id, enabled: result.plugin.enabled });
    await stopIdleRpcAfterProviderChange();
    return result;
  });
  ipcMain.handle("plugins:import", async (_event, payload: unknown) => {
    const result = importPlugins(getBaseAgentDir(), payload);
    if (result.imported.length > 0) {
      broadcastToWindows("plugins:changed", {
        restartRequired: true,
        imported: result.imported.map((plugin) => plugin.id),
      });
      await stopIdleRpcAfterProviderChange();
    }
    return result;
  });
  ipcMain.handle("plugins:export", (_event, payload?: unknown) => exportPlugins(getBaseAgentDir(), payload as any));

  const remoteErrorResponse = (error: unknown) => ({
    ok: false,
    errorCode: error instanceof RemoteError ? error.code : "COMMAND_INVALID",
    error: redactSecretString(error instanceof Error ? error.message : String(error)),
  });
  ipcMain.handle("remote:status", () => (remoteManager ? remoteManager.getStatus() : null));
  ipcMain.handle("remote:config:get", () => (remoteManager ? remoteManager.getConfig() : null));
  ipcMain.handle("remote:config:set", (_event, payload: unknown) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    try {
      return remoteManager.updateConfig(payload ?? {});
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });
  ipcMain.handle("remote:pairing:create", (_event, payload: { platform?: string; ttlMs?: number } = {}) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    try {
      const info = remoteManager.createPairingCode({ platform: payload?.platform as any, ttlMs: payload?.ttlMs });
      return { ok: true, ...info };
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });
  ipcMain.handle("remote:devices:list", () => ({ devices: remoteManager ? remoteManager.listDevices() : [] }));
  ipcMain.handle("remote:devices:revoke", (_event, payload: { id?: string } | string = {}) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    const id = typeof payload === "string" ? payload : payload?.id;
    try {
      const device = remoteManager.revokeDevice(id);
      return { ok: true, device, status: remoteManager.getStatus() };
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });
  ipcMain.handle("remote:audit:list", (_event, query: { limit?: number; before?: string | null; action?: string | null } = {}) =>
    remoteManager ? remoteManager.queryAudit(query || {}) : { entries: [], nextBefore: null, hasMore: false },
  );
  ipcMain.handle("remote:vault:status", () =>
    remoteManager
      ? remoteManager.getVaultStatus()
      : { available: false, backend: "electron-safeStorage", entries: 0, path: "" },
  );

  const vaultErrorResponse = (error: unknown) => ({
    ok: false,
    errorCode: error instanceof VaultError ? error.code : "EINVAL",
    error: redactSecretString(error instanceof Error ? error.message : String(error)),
  });
  const backupErrorResponse = (error: unknown) => ({
    ok: false,
    errorCode: error instanceof BackupError ? error.code : "EINVAL",
    error: redactSecretString(error instanceof Error ? error.message : String(error)),
  });
  const unavailableVaultStatus = () => ({
    available: false,
    backend: "electron-safeStorage",
    count: 0,
    envEnabledCount: 0,
    maxSecrets: 200,
    path: "",
  });
  ipcMain.handle("vault:status", () => {
    try {
      return getSecretsVault().status();
    } catch {
      return unavailableVaultStatus();
    }
  });
  ipcMain.handle("vault:list", () => {
    try {
      const vault = getSecretsVault();
      return { ok: true, secrets: vault.list(), status: vault.status() };
    } catch (error) {
      return { ...vaultErrorResponse(error), secrets: [], status: unavailableVaultStatus() };
    }
  });
  ipcMain.handle("vault:set", (_event, input: Record<string, unknown> = {}) => {
    try {
      const vault = getSecretsVault();
      const secret = vault.setSecret(input || {});
      broadcastToWindows("vault:changed", { reason: "set", id: secret.id });
      return { ok: true, secret, status: vault.status() };
    } catch (error) {
      return vaultErrorResponse(error);
    }
  });
  ipcMain.handle("vault:delete", (_event, payload: { id?: string } | string = {}) => {
    const id = typeof payload === "string" ? payload : payload?.id;
    try {
      const vault = getSecretsVault();
      const result = vault.deleteSecret(id);
      if (result.deleted) broadcastToWindows("vault:changed", { reason: "delete", id: result.id });
      return { ok: true, ...result, status: vault.status() };
    } catch (error) {
      return vaultErrorResponse(error);
    }
  });
  const accessVaultErrorResponse = (error: unknown) => ({
    ok: false,
    errorCode: error instanceof AccessVaultError ? error.code : "EINVAL",
    error: redactSecretString(error instanceof Error ? error.message : String(error)),
  });
  const unavailableAccessVaultStatus = () => ({
    available: false,
    backend: "electron-safeStorage",
    count: 0,
    maxConnections: 200,
    path: "",
  });
  ipcMain.handle("access-vault:status", () => {
    try {
      return getAccessVault().status();
    } catch {
      return unavailableAccessVaultStatus();
    }
  });
  ipcMain.handle("access-vault:list", () => {
    try {
      const vault = getAccessVault();
      return { ok: true, connections: vault.list(), status: vault.status() };
    } catch (error) {
      return { ...accessVaultErrorResponse(error), connections: [], status: unavailableAccessVaultStatus() };
    }
  });
  ipcMain.handle("access-vault:save", (_event, input: Record<string, unknown> = {}) => {
    try {
      const vault = getAccessVault();
      const connection = vault.saveConnection((input || {}) as any);
      broadcastToWindows("access-vault:changed", { reason: "save", id: connection.id });
      return { ok: true, connection, status: vault.status() };
    } catch (error) {
      return accessVaultErrorResponse(error);
    }
  });
  ipcMain.handle("access-vault:delete", (_event, payload: { id?: string } | string = {}) => {
    const id = typeof payload === "string" ? payload : payload?.id;
    try {
      const vault = getAccessVault();
      const result = vault.deleteConnection(id);
      if (result.deleted) broadcastToWindows("access-vault:changed", { reason: "delete", id: result.id });
      return { ok: true, ...result, status: vault.status() };
    } catch (error) {
      return accessVaultErrorResponse(error);
    }
  });
  ipcMain.handle("backup:export", (_event, payload: Record<string, unknown> = {}) => {
    try {
      return exportBackup(
        { ...(payload || {}), configRoot: inboxConfigRoot() } as any,
        { now: () => Date.now(), appVersion: app.getVersion(), vault: getSecretsVault(), accessVault: getAccessVault() },
      );
    } catch (error) {
      return backupErrorResponse(error);
    }
  });
  ipcMain.handle("backup:preview", (_event, payload: { filePath?: string; passphrase?: string } = {}) => {
    try {
      const buffer = readBackupFile(payload?.filePath);
      const preview = previewBackup(buffer, payload?.passphrase);
      return { ok: true, preview };
    } catch (error) {
      return backupErrorResponse(error);
    }
  });
  ipcMain.handle("backup:import", (_event, payload: Record<string, unknown> = {}) => {
    try {
      const buffer = readBackupFile(payload?.filePath);
      const result = applyBackup(
        buffer,
        payload?.passphrase,
        {
          configRoot: inboxConfigRoot(),
          sections: payload?.sections,
          overwriteSecrets: payload?.overwriteSecrets,
        },
        { now: () => Date.now(), appVersion: app.getVersion(), vault: getSecretsVault(), accessVault: getAccessVault() },
      );
      if (result.vaultImported || (result.applied || []).some((item) => item.id === "vault")) broadcastToWindows("vault:changed", { reason: "import" });
      if (result.accessVaultImported || (result.applied || []).some((item) => item.id === "access-vault")) broadcastToWindows("access-vault:changed", { reason: "import" });
      const appliedIds = new Set<string>((result.applied || []).map((item) => String(item.id)));
      if (appliedIds.has("themes")) broadcastToWindows("themes:changed", { reason: "import" });
      if (appliedIds.has("locales")) broadcastToWindows("i18n:changed", { reason: "import" });
      if (appliedIds.has("inbox")) broadcastToWindows("inbox:changed", { reason: "import" });
      if (appliedIds.has("routines")) broadcastToWindows("routines:changed", { reason: "import" });
      if (appliedIds.has("focus")) broadcastToWindows("focus:changed", { reason: "import" });
      if (appliedIds.has("router")) broadcastToWindows("router:changed", { reason: "config" });
      if (appliedIds.has("plugins")) broadcastToWindows("plugins:changed", { reason: "import", restartRequired: true });
      if (appliedIds.has("ide-comments")) broadcastToWindows("ide:changed", { reason: "import" });
      if (appliedIds.has("preferences")) {
        // Restored prefs may include UI language, themeId and per-profile state.
        let uiLanguage: string | undefined;
        try {
          uiLanguage = loadPrefs().ui?.uiLanguage;
        } catch {
          uiLanguage = undefined;
        }
        broadcastToWindows("themes:changed", { reason: "import" });
        broadcastToWindows("i18n:changed", { reason: "import", ...(uiLanguage ? { uiLanguage } : {}) });
        broadcastToWindows("prefs:changed", { reason: "import" });
      }
      if (appliedIds.has("preferences") || appliedIds.has("themes") || appliedIds.has("locales")) {
        try {
          const listing = listProfiles(getBaseAgentDir());
          broadcastToWindows("profiles:changed", { activeId: listing.activeId, profiles: listing.profiles });
        } catch {}
      }
      return result;
    } catch (error) {
      return backupErrorResponse(error);
    }
  });
  ipcMain.handle("backup:pick-path", async (_event, payload: { kind?: string } = {}) => {
    try {
      const kind = payload?.kind === "import" ? "import" : "export";
      const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      if (kind === "export") {
        const options = {
          title: "Export encrypted backup",
          defaultPath: path.join(homedir(), "pi-nook-backup.nookbackup"),
          filters: [{ name: "Pi Nook backup", extensions: ["nookbackup"] }],
        };
        const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
        return { canceled: Boolean(result.canceled), path: result.canceled ? "" : result.filePath || "" };
      }
      const options = {
        title: "Import encrypted backup",
        properties: ["openFile" as const],
        filters: [{ name: "Pi Nook backup", extensions: ["nookbackup", "json"] }],
      };
      const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
      return { canceled: Boolean(result.canceled), path: result.canceled ? "" : result.filePaths?.[0] || "" };
    } catch {
      return { canceled: true, path: "" };
    }
  });
  ipcMain.handle("remote:adapters:list", () => ({ adapters: remoteManager ? remoteManager.listAdapters() : [] }));
  ipcMain.handle("remote:adapters:config", (_event, payload: { platform?: string; config?: unknown } = {}) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    try {
      return remoteManager.updateAdapterConfig(payload?.platform as any, payload?.config ?? {});
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });
  ipcMain.handle("remote:adapters:set-secret", (_event, payload: { platform?: string; key?: string; value?: string } = {}) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    try {
      return remoteManager.setAdapterSecret(payload?.platform as any, payload?.key, payload?.value);
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });
  ipcMain.handle("remote:adapters:clear-secret", (_event, payload: { platform?: string; key?: string } = {}) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    try {
      return remoteManager.clearAdapterSecret(payload?.platform as any, payload?.key);
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });
  ipcMain.handle("remote:adapters:start", async (_event, payload: { platform?: string } | string = {}) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    const platform = typeof payload === "string" ? payload : payload?.platform;
    try {
      return await remoteManager.startAdapter(platform as any);
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });
  ipcMain.handle("remote:adapters:stop", async (_event, payload: { platform?: string } | string = {}) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    const platform = typeof payload === "string" ? payload : payload?.platform;
    try {
      return await remoteManager.stopAdapter(platform as any);
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });
  ipcMain.handle("remote:adapters:test", async (_event, payload: { platform?: string } | string = {}) => {
    if (!remoteManager) return { ok: false, errorCode: "HOST_UNAVAILABLE", error: "Remote Access is unavailable" };
    const platform = typeof payload === "string" ? payload : payload?.platform;
    try {
      return await remoteManager.testAdapter(platform as any);
    } catch (error) {
      return remoteErrorResponse(error);
    }
  });

  const ide = getIdeService();
  ipcMain.handle("ide:open-window", (_event, payload: { workspaceRoot?: string; filePath?: string } = {}) =>
    openIdeWindow(payload?.workspaceRoot, payload?.filePath),
  );
  ipcMain.handle("ide:ui-ready", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win !== ideWindow || win.isDestroyed()) return { workspaceRoot: "", filePath: null };
    ideWindowUiReady = true;
    const filePath = ideWindowPendingFile;
    ideWindowPendingFile = null;
    return { workspaceRoot: ideWindowWorkspace, filePath };
  });
  ipcMain.handle("ide:tree", (_event, payload: { workspaceRoot?: string } = {}) => ide.listTree(payload?.workspaceRoot));
  ipcMain.handle("ide:read", (_event, payload: { workspaceRoot?: string; path?: string } = {}) =>
    ide.readFile(payload?.workspaceRoot, payload?.path),
  );
  ipcMain.handle(
    "ide:save",
    (_event, payload: { workspaceRoot?: string; path?: string; content?: string; expectedHash?: string | null } = {}) =>
      ide.saveFile(payload?.workspaceRoot, payload?.path, payload?.content, {
        expectedHash: payload?.expectedHash === undefined ? undefined : payload.expectedHash,
      }),
  );
  ipcMain.handle("ide:comments:list", (_event, payload: { workspaceRoot?: string; filePath?: string } = {}) =>
    ide.listComments(payload?.workspaceRoot, payload?.filePath),
  );
  ipcMain.handle(
    "ide:comments:add",
    (_event, payload: { workspaceRoot?: string; filePath?: string; line?: number; text?: string; anchor?: string } = {}) =>
      ide.addComment({
        workspaceRoot: payload?.workspaceRoot,
        filePath: payload?.filePath,
        line: payload?.line,
        text: payload?.text,
        author: "user",
        anchor: payload?.anchor,
      }),
  );
  ipcMain.handle(
    "ide:comments:update",
    (_event, payload: { id?: string; text?: string; line?: number; resolved?: boolean } = {}) =>
      ide.updateComment({ id: payload?.id, text: payload?.text, line: payload?.line, resolved: payload?.resolved }),
  );
  ipcMain.handle("ide:comments:delete", (_event, payload: { id?: string } = {}) => ide.deleteComment({ id: payload?.id }));
  ipcMain.handle("ide:proposals:list", (_event, payload: { workspaceRoot?: string } = {}) => ide.listProposals(payload?.workspaceRoot));
  ipcMain.handle(
    "ide:proposals:create",
    (
      _event,
      payload: {
        workspaceRoot?: string;
        filePath?: string;
        newText?: string;
        oldText?: string;
        baseHash?: string | null;
        title?: string;
        source?: string;
      } = {},
    ) =>
      ide.createProposal({
        workspaceRoot: String(payload?.workspaceRoot || ""),
        filePath: String(payload?.filePath || ""),
        newText: payload?.newText as string,
        oldText: payload?.oldText,
        baseHash: payload?.baseHash,
        title: payload?.title,
        source: payload?.source === "inline-ai" ? "inline-ai" : "agent",
      }),
  );
  ipcMain.handle("ide:proposals:accept", (_event, payload: { id?: string } = {}) => ide.acceptProposal(payload?.id));
  ipcMain.handle("ide:proposals:reject", (_event, payload: { id?: string } = {}) => ide.rejectProposal(payload?.id));

  ipcMain.handle("window:minimize", () => {
    (BrowserWindow.getFocusedWindow() || mainWindow)?.minimize();
  });
  ipcMain.handle("window:maximize", () => {
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle("window:close", (event) => {
    (BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow() || mainWindow)?.close();
  });

  ipcMain.handle("app:notify", (_event, payload: { title?: string; body?: string }) =>
    showDesktopNotification(payload?.title, payload?.body),
  );

  ipcMain.handle("app:open-external", async (_event, url: string) => {
    if (typeof url !== "string" || !/^(https?:|mailto:)/i.test(url)) throw new Error("Unsupported URL");
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle("app:open-path", async (_event, target: string) => {
    if (typeof target !== "string" || !target.trim()) throw new Error("Invalid path");
    const result = await shell.openPath(target);
    return result;
  });
}

app.whenReady().then(async () => {
  if (quitting) return;
  const prefs = loadPrefs();
  const baseAgentDir = getBaseAgentDir();
  const activeProfileId = getActiveProfileId(baseAgentDir);
  let agentDir = getAgentDir();
  vlog("app_ready", {
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    headless: HEADLESS_EVAL,
    agentDir,
    profileId: activeProfileId,
    userData: app.getPath("userData"),
  });
  void prefs;
  try {
    // Base/default bootstrap always targets the base agent dir; named profiles
    // inherit base settings via prepareProfileRuntime instead of receiving
    // hardcoded DEFAULT_SETTINGS before inheritance runs.
    const seed = ensurePiNookAgentDir(baseAgentDir);
    if (!seed.created || seed.seeded.length) {
      process.stderr.write(`[pi-nook] agent dir ${baseAgentDir}${seed.seeded.length ? ` (seeded: ${seed.seeded.join(", ")})` : ""}\n`);
    }
  } catch (error) {
    process.stderr.write(`[pi-nook] failed to prepare agent dir: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  try {
    agentDir = prepareProfileRuntime(baseAgentDir, activeProfileId);
  } catch (error) {
    process.stderr.write(`[pi-nook] failed to prepare profile runtime: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  try {
    checkpoints.setBaseDir(checkpointsDirForProfile(baseAgentDir, activeProfileId));
  } catch (error) {
    process.stderr.write(`[pi-nook] failed to set checkpoints dir: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  const startStep = async (label: string, start: () => Promise<unknown> | unknown): Promise<void> => {
    try {
      await start();
    } catch (error) {
      process.stderr.write(`[pi-nook] failed to start ${label}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  if (quitting) return;
  // Independent loopback bridges, profile services and the permission bridge
  // do not depend on each other's ports/tokens; start them concurrently so a
  // slow disk/DB operation (Recall, browser DDL, LSP bridge) cannot serialize
  // the whole startup chain before the window is created.
  await Promise.allSettled([
    startStep("swarm bridge", () => swarm.start()),
    startStep("checkpoint bridge", async () => {
      checkpointBridge = new CheckpointBridge({
        service: checkpoints,
        log: (message) => process.stderr.write(`[checkpoints] ${message}\n`),
      });
      await checkpointBridge.start();
    }),
    startStep("theme bridge", async () => {
      themeBridge = new ThemeBridge({
        getBaseAgentDir: () => getBaseAgentDir(),
        broadcast: (channel, payload) => broadcastToWindows(channel, payload),
        log: (message) => process.stderr.write(`[themes] ${message}\n`),
      });
      await themeBridge.start();
    }),
    startStep("plugins bridge", async () => {
      pluginsBridge = new PluginsBridge({
        getBaseAgentDir: () => getBaseAgentDir(),
        broadcast: (channel, payload) => broadcastToWindows(channel, payload),
        log: (message) => process.stderr.write(`[plugins] ${message}\n`),
        onMutation: () => {
          void stopIdlePooledRpcs();
        },
      });
      await pluginsBridge.start();
    }),
    startStep("routines bridge", async () => {
      routinesService = getRoutinesService();
      routinesBridge = new RoutinesBridge({
        service: routinesService,
        getActiveProfileId: () => getActiveProfileId(getBaseAgentDir()),
        log: (message) => process.stderr.write(`[routines] ${message}\n`),
      });
      await routinesBridge.start();
    }),
    startStep("ide bridge", async () => {
      ideBridge = new IdeBridge({
        service: getIdeService(),
        getActiveProfileId: () => getActiveProfileId(getBaseAgentDir()),
        log: (message) => process.stderr.write(`[ide] ${message}\n`),
      });
      await ideBridge.start();
    }),
    startStep("nook-config bridge", async () => {
      nookConfigBridge = new NookConfigBridge({
        service: getNookConfigService(),
        getActiveProfileId: () => getActiveProfileId(getBaseAgentDir()),
        getAgentDir: () => getAgentDir(),
        log: (message) => process.stderr.write(`[nook-config] ${message}\n`),
      });
      await nookConfigBridge.start();
    }),
    (async () => {
      try {
        await rebindProfileServices(agentDir, activeProfileId);
      } catch (error) {
        process.stderr.write(`[pi-nook] profile services bind had errors: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    })(),
    startStep("permissions bridge", async () => {
      const permissionInfo = await startPermissionBridge({
        getAgentDir: () => getAgentDir(),
        getProfileId: () => getActiveProfileId(getBaseAgentDir()),
        getConfigRoot: () => inboxConfigRoot(),
        resolveProfileAgentDir: (profileId) => {
          try {
            const base = getBaseAgentDir();
            if (profileId === getActiveProfileId(base)) return getAgentDir();
            return listProfiles(base).profiles.find((profile) => profile.id === profileId)?.agentDir;
          } catch {
            return undefined;
          }
        },
        broadcast: (channel, payload) => broadcastToWindows(channel, payload),
        hasRenderer: () => BrowserWindow.getAllWindows().length > 0,
        isHeadless: () => HEADLESS_EVAL,
      });
      vlog("permissions_bridge_started", { url: permissionInfo.url });
    }),
  ]);
  if (quitting) return;
  try {
    remoteManager = createRemoteManager();
    await remoteManager.start();
    const vaultInfo = remoteManager.getVaultStatus();
    vlog("remote_manager_started", {
      enabled: remoteManager.getConfig().enabled,
      vaultAvailable: vaultInfo.available,
      vaultBackend: vaultInfo.backend,
    });
  } catch (error) {
    remoteManager = null;
    process.stderr.write(`[pi-nook] failed to start Remote Access manager: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  if (quitting) return;
  installIpcSenderGuard();
  registerIpc();
  const initialOpenRequest = parseRendererOpenRequest(process.argv, process.cwd());
  if (initialOpenRequest) queueOpenRequest(initialOpenRequest);
  // Renderer boot depends on app:info/sessions/profiles/swarm/remote/routines
  // services above, but not on the routines scheduler, local API server or
  // updater staging cleanup; create the window first and start those after.
  createWindow();
  appBooted = true;
  void getUpdaterService().cleanupStaging({ force: true }).catch(() => {});
  scheduleUpdaterAutoCheck();
  try {
    getRoutinesService().start();
  } catch (error) {
    process.stderr.write(`[pi-nook] failed to start routines scheduler: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  try {
    localApiServer = createLocalApiServer();
    await localApiServer.start();
    if (quitting && localApiServer) {
      await localApiServer.stop().catch(() => undefined);
      localApiServer = null;
    }
  } catch (error) {
    process.stderr.write(`[pi-nook] failed to start local API: ${error instanceof Error ? error.message : String(error)}\n`);
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

function boundedQuitCleanup(tasks: Promise<unknown>[], timeoutMs: number): Promise<void> {
  if (tasks.length === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => {
      process.stderr.write(`[pi-nook] quit cleanup timed out after ${timeoutMs}ms; continuing quit\n`);
      finish();
    }, timeoutMs);
    void Promise.allSettled(tasks).then(finish, finish);
  });
}

function collectQuitCleanupTasks(tasks: Promise<unknown>[]): void {
  vlog("app_quit", { activeRpcKey, poolSize: rpcPool.size });
  stopRpcIdleReaper();
  try {
    resetFlightCache();
  } catch {
    // best effort
  }
  try {
    terminal.killAll();
  } catch {}
  tasks.push(swarm.stop());
  if (stopWatching) {
    stopWatching();
    stopWatching = null;
  }
  if (recall) {
    try {
      recall.stop();
    } catch {}
    recall = null;
  }
  const permissionBridge = getPermissionBridge();
  if (permissionBridge) {
    permissionBridge.stop();
    setPermissionBridge(null);
  }
  if (checkpointBridge) {
    checkpointBridge.stop();
    checkpointBridge = null;
  }
  if (themeBridge) {
    themeBridge.stop();
    themeBridge = null;
  }
  if (pluginsBridge) {
    pluginsBridge.stop();
    pluginsBridge = null;
  }
  if (routinesBridge) {
    routinesBridge.stop();
    routinesBridge = null;
  }
  if (routinesService) {
    routinesService.stop();
    routinesService = null;
  }
  if (localApiServer) {
    tasks.push(localApiServer.stop());
    localApiServer = null;
  }
  if (ideBridge) {
    ideBridge.stop();
    ideBridge = null;
  }
  if (nookConfigBridge) {
    nookConfigBridge.stop();
    nookConfigBridge = null;
  }
  nookConfigService = null;
  if (remoteManager) {
    // Replaces the previous fire-and-forget `void remoteManager.stop()` call:
    // the stop promise is collected and awaited under the bounded quit budget.
    tasks.push(remoteManager.stop());
    remoteManager = null;
  }
  if (lspBridge) {
    lspBridge.stop();
    lspBridge = null;
  }
  if (lspService) {
    tasks.push(lspService.shutdown());
    lspService = null;
  }
  stopUpdaterAutoCheck();
  if (updaterService) {
    try {
      if (updaterService.getState().status === "installing") quittingForUpdate = true;
    } catch {
      // best effort
    }
    tasks.push(updaterService.cleanupStaging());
    updaterService = null;
  }
  mcpService = null;
  skillsService = null;
  if (browserBridge) {
    browserBridge.stop();
    browserBridge = null;
  }
  if (browserManager) {
    browserManager.stopManager();
    browserManager = null;
  }
  searchService = null;
  try {
    closeMemoryStore();
  } catch {}
  const old = rpc;
  rpc = null;
  activeRpcKey = null;
  const all = new Set<PiRpc>();
  if (old) all.add(old);
  for (const entry of rpcPool.values()) all.add(entry.rpc);
  rpcPool.clear();
  for (const instance of all) tasks.push(instance.stop());
}

app.on("before-quit", (event) => {
  // Non-destructive flags only: windows must still close (and dirty IDE tabs
  // may cancel unload) before any backend service is torn down. Destructive
  // cleanup runs in will-quit once unload has been accepted.
  quitting = true;
  if (!quittingForUpdate) {
    try {
      if (updaterService?.getState().status === "installing") quittingForUpdate = true;
    } catch {
      // best effort
    }
  }
  // A repeated quit request while will-quit cleanup is pending must not
  // restart cleanup or let the app linger half-torn-down.
  if (quitCleanupStarted && !quitCleanupDone) event.preventDefault();
});

app.on("will-quit", (event) => {
  // All windows have closed and unload prompts were accepted (a cancelled
  // quit never reaches will-quit), so destructive teardown is now safe.
  quitting = true;
  if (quitCleanupStarted) {
    // Repeated will-quit (e.g. during the final app.quit() below): hold while
    // cleanup is pending, then let the already-completed quit proceed.
    if (!quitCleanupDone) event.preventDefault();
    return;
  }
  quitCleanupStarted = true;
  event.preventDefault();
  const tasks: Promise<unknown>[] = [];
  try {
    collectQuitCleanupTasks(tasks);
  } catch (error) {
    // A synchronous teardown failure must never leave quit prevented forever.
    process.stderr.write(`[pi-nook] quit cleanup setup error: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  // Bound quit cleanup so hanging children/server stops can never wedge the
  // app; the updater's own 8s forced-exit fallback remains a last resort.
  void boundedQuitCleanup(tasks, QUIT_CLEANUP_TIMEOUT_MS)
    .catch((error) => {
      process.stderr.write(`[pi-nook] quit cleanup failed: ${error instanceof Error ? error.message : String(error)}\n`);
    })
    .finally(() => {
      quitCleanupDone = true;
      try {
        app.quit();
      } catch {
        try {
          app.exit(0);
        } catch {
          // ignore forced-exit failure after teardown
        }
      }
    });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("render-process-gone", (_event, _webContents, details) => {
  process.stderr.write(`[pi-nook] renderer gone: ${details.reason}\n`);
});

void quitting;
