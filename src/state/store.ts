import { create } from "zustand";
import type {
  AppInfo,
  ExtensionDialog,
  GitInfo,
  MemoryFileInfo,
  MigrationResult,
  ModelInfo,
  PlanState,
  Prefs,
  QueueState,
  RpcCommandItem,
  RpcRecord,
  SessionInfo,
  SessionStats,
  StatusItem,
  ToastItem,
  TodoItem,
  ToolExecution,
  UIMessage,
} from "../types";
import {
  contentTextBlocks,
  contentToText,
  nextKey,
  normalizeAssistantContent,
  queueToTexts,
  uiMessageFromRaw,
} from "../lib/messages";

type ModalKind = "settings" | "shortcuts" | "about" | "model" | "thinking" | "rename" | "command" | "fork" | "plan" | "todo" | "memory" | "context" | "git";

export interface AppSettings {
  notifications: boolean;
  reducedMotion: boolean;
  fontScale: "small" | "medium" | "large";
}

const EMPTY_PLAN: PlanState = { active: false, plan: "", title: "", updatedAt: null };
const SETTINGS_KEY = "pi-nook-settings-v1";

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

let rpcEpoch = 0;
let toastCounter = 1;
let gitEpoch = 0;
let gitRefreshTimer: ReturnType<typeof setTimeout> | null = null;

async function rpcCommand<T = any>(command: Record<string, unknown>): Promise<T> {
  return await window.piDesktop.rpc.command(command);
}

function stripAnsi(value: string): string {
  return value.replace(/\x1b\[[0-9;]*m/g, "");
}

function normalizePlanState(input: Partial<PlanState> | undefined, previous: PlanState): PlanState {
  if (!input) return previous;
  return {
    active: input.active ?? previous.active,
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

function parseBranchState(entries: any[], leafId: string | null | undefined, fallbackPlan: PlanState, fallbackTodo: TodoItem[]) {
  let plan = fallbackPlan;
  let todo = fallbackTodo;
  let name: string | null = null;
  let model: ModelInfo | null = null;
  let thinkingLevel: string | null = null;

  const list: any[] = Array.isArray(entries) ? entries : [];
  const byId = new Map<string, any>();
  for (const entry of list) if (entry?.id) byId.set(entry.id, entry);
  let branch: any[] = [];
  if (leafId && byId.has(leafId)) {
    let current: any = byId.get(leafId);
    const guard = new Set<string>();
    while (current && current.id && !guard.has(current.id)) {
      guard.add(current.id);
      branch.push(current);
      current = current.parentId ? byId.get(current.parentId) : null;
    }
    branch.reverse();
  } else {
    branch = list;
  }

  for (const entry of branch) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.type === "session_info" && typeof entry.name === "string") {
      name = entry.name;
    } else if (entry.type === "custom" && entry.customType === "plan-mode" && entry.data && typeof entry.data === "object") {
      plan = normalizePlanState(
        {
          active: Boolean(entry.data.active),
          plan: typeof entry.data.plan === "string" ? entry.data.plan : plan.plan,
          title: typeof entry.data.title === "string" ? entry.data.title : plan.title,
          updatedAt: typeof entry.data.updatedAt === "number" ? entry.data.updatedAt : plan.updatedAt,
        },
        plan,
      );
    } else if (entry.type === "message" && entry.message?.role === "toolResult") {
      const details = entry.message.details;
      if (entry.message.toolName === "todo" && details?.items && Array.isArray(details.items)) {
        todo = normalizeTodoItems(details.items);
      }
      if (entry.message.toolName === "plan" && typeof details?.plan === "string") {
        plan = normalizePlanState(
          {
            plan: details.plan,
            title: typeof details.title === "string" ? details.title : plan.title,
            updatedAt: typeof details.updatedAt === "number" ? details.updatedAt : plan.updatedAt,
          },
          plan,
        );
      }
    } else if (entry.type === "model_change") {
      model = { id: entry.modelId, provider: entry.provider, name: entry.modelId };
    } else if (entry.type === "thinking_level_change" && typeof entry.thinkingLevel === "string") {
      thinkingLevel = entry.thinkingLevel;
    }
  }
  return { plan, todo, name, model, thinkingLevel };
}

export interface QueuedPrompt {
  text: string;
  images?: { type: "image"; data: string; mimeType: string }[];
}

export interface AppState {
  booted: boolean;
  appInfo: AppInfo | null;
  prefs: Prefs | null;
  settings: AppSettings;
  rpcStatus: "idle" | "starting" | "ready" | "exited" | "error";
  rpcError: string | null;
  rpcLog: string[];
  sessions: SessionInfo[];
  sessionsLoaded: boolean;
  activeSessionPath: string | null;
  activeSessionId: string | null;
  activeTitle: string;
  cwd: string;
  sessionName: string | null;
  messages: UIMessage[];
  toolExec: Record<string, ToolExecution>;
  busy: boolean;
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
  statuses: Record<string, string>;
  toasts: ToastItem[];
  dialogs: ExtensionDialog[];
  sidebarOpen: boolean;
  sidebarSearch: string;
  gitInfo: GitInfo | null;
  gitLoading: boolean;
  gitError: string | null;
  modal: { kind: ModalKind; payload?: any } | null;
  composerPatch: { text: string; seq: number } | null;
  queueMode: "steer" | "followUp";
  composerBusySending: boolean;

  boot: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  openSession: (session: Partial<SessionInfo> & { path?: string | null; cwd: string }) => Promise<void>;
  newChat: (cwd?: string) => Promise<void>;
  chooseWorkspace: () => Promise<void>;
  sendPrompt: (text: string, images?: { type: "image"; data: string; mimeType: string }[]) => Promise<boolean>;
  stopAgent: () => Promise<void>;
  setQueueMode: (mode: "steer" | "followUp") => void;
  setModel: (provider: string, modelId: string) => Promise<void>;
  setThinkingLevel: (level: string) => Promise<void>;
  togglePlanMode: () => Promise<void>;
  renameSession: (name: string) => Promise<void>;
  deleteSession: (sessionPath: string) => Promise<void>;
  cloneSession: () => Promise<void>;
  forkSession: (entryId: string) => Promise<void>;
  exportSessionHtml: () => Promise<void>;
  compactSession: () => Promise<void>;
  flushQueuedPrompts: () => Promise<void>;
  refreshStats: () => Promise<void>;
  respondDialog: (dialog: ExtensionDialog, payload: Record<string, unknown>) => Promise<void>;
  pushToast: (message: string, type?: ToastItem["type"]) => void;
  dismissToast: (id: string) => void;
  setModal: (modal: AppState["modal"]) => void;
  refreshGit: (silent?: boolean) => Promise<void>;
  reloadApp: () => Promise<void>;
  importPiSessions: () => Promise<MigrationResult | null>;
  setSidebarOpen: (open: boolean) => void;
  setSidebarSearch: (value: string) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  setComposerPatch: (text: string) => void;
  handleRpcRecord: (record: RpcRecord) => void;
  handleRpcExit: (info: any) => void;
  appendRpcLog: (line: string) => void;
  refreshBranchState: () => Promise<void>;
  refreshMessages: () => Promise<void>;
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

let compactionRunSeq = 0;

export const useApp = create<AppState>((set, get) => ({
  booted: false,
  appInfo: null,
  prefs: null,
  settings: loadLocalSettings(),
  rpcStatus: "idle",
  rpcError: null,
  rpcLog: [],
  sessions: [],
  sessionsLoaded: false,
  activeSessionPath: null,
  activeSessionId: null,
  activeTitle: "New chat",
  cwd: "/home/siririn",
  sessionName: null,
  messages: [],
  toolExec: {},
  busy: false,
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
  statuses: {},
  toasts: [],
  dialogs: [],
  sidebarOpen: true,
  sidebarSearch: "",
  gitInfo: null,
  gitLoading: false,
  gitError: null,
  modal: null,
  composerPatch: null,
  queueMode: "steer",
  composerBusySending: false,

  boot: async () => {
    if (get().booted) return;
    set({ booted: true, rpcStatus: "starting" });
    try {
      const [appInfo, sessions, prefs] = await Promise.all([
        window.piDesktop.appInfo(),
        window.piDesktop.sessions.list(),
        window.piDesktop.prefs.get(),
      ]);
      const home = appInfo.homeDir || appInfo.agentDir.replace(/\/\.pi\/agent\/?$/, "") || "/home/siririn";
      set({ appInfo, sessions, prefs, sessionsLoaded: true });
      const target = sessions.find((s) => s.path === prefs?.lastSessionPath) || null;
      if (target) {
        await get().openSession(target);
      } else {
        await get().newChat(prefs?.lastWorkspace || home);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ rpcStatus: "error", rpcError: message });
      get().pushToast(`Startup failed: ${message}`, "error");
    }
  },

  refreshSessions: async () => {
    try {
      const sessions = await window.piDesktop.sessions.list();
      const activePath = get().activeSessionPath;
      const active = activePath ? sessions.find((s) => s.path === activePath) : null;
      set({
        sessions,
        sessionsLoaded: true,
        ...(active
          ? {
              activeSessionId: active.id,
              sessionName: active.name ?? get().sessionName,
              activeTitle: active.name || get().activeTitle || active.title,
            }
          : {}),
      });
    } catch (error) {
      get().pushToast(`Sessions refresh failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  },

  openSession: async (session) => {
    if (compactionBlocked(get)) return;
    const epoch = ++rpcEpoch;
    const prefs = get().prefs;
    const cwd = session.cwd || prefs?.lastWorkspace || get().cwd;
    set({
      activeSessionPath: session.path ?? null,
      activeSessionId: session.id ?? null,
      activeTitle: session.title || session.name || "New chat",
      sessionName: session.name ?? null,
      cwd,
      rpcStatus: "starting",
      rpcError: null,
      messages: [],
      toolExec: {},
      busy: false,
      compacting: false,
      queuedPrompts: [],
      queues: { steering: [], followUp: [] },
      planState: EMPTY_PLAN,
      todoItems: [],
      stats: null,
      statuses: {},
      gitInfo: null,
      gitLoading: false,
      gitError: null,
      dialogs: [],
      modal: null,
      composerPatch: null,
    });

    try {
      await window.piDesktop.rpc.start({ cwd, sessionPath: session.path ?? null });
      if (epoch !== rpcEpoch) return;
      await hydrateFromRpc(set, get, epoch);
      if (epoch !== rpcEpoch) return;
      set({ rpcStatus: "ready" });
      void get().refreshGit(true);
      await get().refreshSessions();
    } catch (error) {
      if (epoch !== rpcEpoch) return;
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

  sendPrompt: async (text, images) => {
    const trimmed = text.trim();
    if (!trimmed && !(images && images.length > 0)) return false;
    if (get().rpcStatus !== "ready") {
      get().pushToast("Pi is not ready yet", "warning");
      return false;
    }
    if (get().compacting) {
      set((state) => ({ queuedPrompts: [...state.queuedPrompts, { text: trimmed, images }] }));
      return true;
    }
    set({ composerBusySending: true });
    try {
      const command: Record<string, any> = { type: "prompt", message: trimmed };
      if (images?.length) command.images = images;
      if (get().busy) command.streamingBehavior = get().queueMode;
      const result = await rpcCommand<{ disposition?: string }>(command);
      if (result?.disposition === "started") {
        set({ busy: true });
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/compaction is in progress/i.test(message)) {
        set((state) => ({
          compacting: true,
          queuedPrompts: [...state.queuedPrompts, { text: trimmed, images }],
        }));
        return true;
      }
      get().pushToast(`Prompt failed: ${message}`, "error");
      return false;
    } finally {
      set({ composerBusySending: false });
    }
  },

  stopAgent: async () => {
    if (!get().busy) return;
    try {
      try {
        await rpcCommand({ type: "clear_queue" });
      } catch {
        // queue may be empty
      }
      await rpcCommand({ type: "abort" });
      set({ busy: false, queuedPrompts: [], queues: { steering: [], followUp: [] } });
      await get().refreshStats();
    } catch (error) {
      get().pushToast(`Stop failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  setQueueMode: (mode) => set({ queueMode: mode }),

  setModel: async (provider, modelId) => {
    if (compactionBlocked(get)) return;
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
      });
      get().pushToast(`Model: ${model?.provider ? `${model.provider}/` : ""}${model?.id || modelId}`, "info");
    } catch (error) {
      get().pushToast(`Model switch failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  setThinkingLevel: async (level) => {
    if (compactionBlocked(get)) return;
    try {
      await rpcCommand({ type: "set_thinking_level", level });
      set({ thinkingLevel: level });
    } catch (error) {
      get().pushToast(`Thinking switch failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  togglePlanMode: async () => {
    if (get().rpcStatus !== "ready") return;
    if (compactionBlocked(get)) return;
    const previous = get().planState;
    const next = !previous.active;
    // Update immediately; the plan extension also appends a custom entry and emits
    // entry_appended with the canonical state. Do not fetch get_entries here:
    // long sessions can make that payload multi-megabyte and stall the RPC pipe.
    set({ planState: { ...previous, active: next } });
    try {
      await rpcCommand({ type: "prompt", message: `/plan ${next ? "on" : "off"}` });
    } catch (error) {
      set({ planState: previous });
      get().pushToast(`Plan mode failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  renameSession: async (name) => {
    if (compactionBlocked(get)) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await rpcCommand({ type: "set_session_name", name: trimmed });
      set({ sessionName: trimmed, activeTitle: trimmed });
      await get().refreshSessions();
    } catch (error) {
      get().pushToast(`Rename failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  },

  deleteSession: async (sessionPath) => {
    if (compactionBlocked(get)) return;
    try {
      await window.piDesktop.sessions.delete(sessionPath);
      if (sessionPath === get().activeSessionPath) {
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
    const runSeq = ++compactionRunSeq;
    set({ compacting: true });
    try {
      await rpcCommand({ type: "compact" });
      // compaction_end normally clears this before the RPC response resolves; guard against a lost event.
      window.setTimeout(() => {
        if (!get().compacting || runSeq !== compactionRunSeq) return;
        set({ compacting: false });
        void get().refreshStats();
        void get().refreshMessages();
        void get().flushQueuedPrompts();
      }, 300);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Pi emits compaction_end (and its error toast) before rejecting the command;
      // wait a beat so a transport failure without an event still gets feedback.
      window.setTimeout(() => {
        if (!get().compacting || runSeq !== compactionRunSeq) return;
        set({ compacting: false });
        get().pushToast(compactionErrorText(message), "error");
        void get().flushQueuedPrompts();
      }, 250);
    }
  },

  flushQueuedPrompts: async () => {
    if (get().compacting) return;
    const pending = get().queuedPrompts;
    if (pending.length === 0) return;
    set({ queuedPrompts: [] });
    for (let index = 0; index < pending.length; index++) {
      if (get().compacting) {
        set((state) => ({ queuedPrompts: [...pending.slice(index), ...state.queuedPrompts] }));
        return;
      }
      const item = pending[index];
      const ok = await get().sendPrompt(item.text, item.images);
      if (!ok) {
        if (get().compacting) {
          set((state) => ({ queuedPrompts: [...pending.slice(index), ...state.queuedPrompts] }));
        }
        return;
      }
    }
  },

  refreshStats: async () => {
    try {
      const stats = await rpcCommand<SessionStats>({ type: "get_session_stats" });
      set({ stats });
    } catch {
      // stats are optional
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

  pushToast: (message, type = "info") => {
    const id = `toast-${toastCounter++}`;
    set((state) => ({ toasts: [...state.toasts, { id, message, type }].slice(-5) }));
    setTimeout(() => {
      set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
    }, 4600);
  },

  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  setModal: (modal) => set({ modal }),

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

  reloadApp: async () => {
    if (get().busy && !window.confirm("Reload Pi Nook? Active runs will stop.")) return;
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
  setSidebarSearch: (value) => set({ sidebarSearch: value }),

  updateSettings: (patch) => {
    const next = { ...get().settings, ...patch };
    saveLocalSettings(next);
    set({ settings: next });
  },

  setComposerPatch: (text) =>
    set((state) => ({ composerPatch: { text, seq: (state.composerPatch?.seq ?? 0) + 1 } })),

  handleRpcRecord: (record) => {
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
        const messages = [...state.messages];
        let index = -1;
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === "assistant" && messages[i].streaming) {
            index = i;
            break;
          }
        }
        if (index < 0) {
          const created: UIMessage = {
            key: nextKey("asst"),
            role: "assistant",
            content: [],
            timestamp: Date.now(),
            streaming: true,
          };
          messages.push(created);
          index = messages.length - 1;
        }
        const current = messages[index];
        const blocks = Array.isArray(current.content) ? [...current.content] : [];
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
          blocks[contentIndex] = block;
        } else if (event.type === "thinking_start") {
          blocks[contentIndex] = { type: "thinking", thinking: "" };
        } else if (event.type === "thinking_delta") {
          const block = existing?.type === "thinking" ? { ...existing } : { type: "thinking", thinking: "" };
          block.thinking = `${block.thinking || ""}${event.delta || ""}`;
          blocks[contentIndex] = block;
        } else if (event.type === "thinking_end") {
          const block = existing?.type === "thinking" ? { ...existing } : { type: "thinking", thinking: "" };
          if (typeof event.content === "string") block.thinking = event.content;
          blocks[contentIndex] = block;
        } else if (event.type === "toolcall_start") {
          blocks[contentIndex] = {
            type: "toolCall",
            id: event.id,
            name: event.toolName,
            arguments: {},
            _argText: "",
          };
        } else if (event.type === "toolcall_delta") {
          const block = existing?.type === "toolCall" ? { ...existing } : { type: "toolCall", id: "", name: "", arguments: {} };
          const argText = `${(block as any)._argText || ""}${event.delta || ""}`;
          let parsed: any = block.arguments || {};
          try {
            parsed = JSON.parse(argText);
          } catch {
            // partial JSON
          }
          blocks[contentIndex] = { ...block, _argText: argText, arguments: parsed };
        } else if (event.type === "toolcall_end") {
          if (event.toolCall) blocks[contentIndex] = event.toolCall;
        }
        messages[index] = {
          ...current,
          content: blocks,
          usage: record.usage ?? current.usage,
          streaming: true,
        };
        set({ messages });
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
          return;
        }
        const next = uiMessageFromRaw(raw, "msg");
        next.content = raw.content;
        set({ messages: [...messages, next] });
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
        const id = String(record.toolCallId || "");
        if (!id) return;
        const existing = state.toolExec[id] || { id, name: String(record.toolName || "tool"), args: record.args, status: "running" as const };
        const partial = record.partialResult;
        const partialText = partial ? contentToText(partial.content) : existing.partialText;
        set({
          toolExec: {
            ...state.toolExec,
            [id]: {
              ...existing,
              args: existing.args ?? record.args,
              status: "running",
              partialText,
              partialContent: partial?.content,
              details: partial?.details ?? existing.details,
            },
          },
        });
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
        if (["edit", "write", "bash"].includes(toolName)) {
          if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
          gitRefreshTimer = setTimeout(() => {
            gitRefreshTimer = null;
            void get().refreshGit(true);
          }, 700);
        }
        return;
      }
      case "agent_start": {
        set({ busy: true, rpcError: null });
        return;
      }
      case "agent_settled": {
        const messages = state.messages.map((m) => (m.role === "assistant" && m.streaming ? { ...m, streaming: false } : m));
        set({ busy: false, messages, queues: { steering: [], followUp: [] } });
        void get().refreshStats();
        void get().refreshSessions();
        void get().refreshGit(true);
        void syncSessionAfterAgent(set, get);
        if (state.settings.notifications && (!document.hasFocus() || document.hidden)) {
          const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
          const preview = lastAssistant ? contentTextBlocks(lastAssistant.content).slice(0, 140) : "Run finished";
          void window.piDesktop.notify("Pi Nook", preview || "Run finished");
        }
        return;
      }
      case "queue_update": {
        set({
          queues: {
            steering: queueToTexts(record.steering),
            followUp: queueToTexts(record.followUp),
          },
        });
        return;
      }
      case "entry_appended": {
        const entry = record.entry;
        if (entry?.type === "custom" && entry.customType === "plan-mode" && entry.data) {
          set({
            planState: normalizePlanState(
              {
                active: Boolean(entry.data.active),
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
        set({ compacting: false });
        if (record.aborted) get().pushToast("Compaction aborted", "warning");
        else if (record.errorMessage) get().pushToast(compactionErrorText(String(record.errorMessage)), "error");
        else get().pushToast("Context compacted", "info");
        void get().refreshStats();
        void get().refreshMessages();
        void get().flushQueuedPrompts();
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
    const tail = String(info?.stderrTail || "").trim().split("\n").slice(-4).join("\n");
    const message = info?.code != null ? `Pi process exited (code ${info.code})` : `Pi process exited (${info?.signal || "unknown"})`;
    set((state) => ({
      rpcStatus: "exited",
      rpcError: tail ? `${message}\n${tail}` : message,
      busy: false,
      compacting: false,
      queuedPrompts: [],
      composerBusySending: false,
      dialogs: [],
      messages: state.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
    }));
    get().pushToast(message, "error");
  },

  appendRpcLog: (line) => set((state) => ({ rpcLog: [...state.rpcLog, line].slice(-100) })),

  refreshBranchState: async () => {
    try {
      const data = await rpcCommand<{ entries: any[]; leafId?: string | null }>({ type: "get_entries" });
      const prevPlan = get().planState;
      const prevTodo = get().todoItems;
      const { plan, todo } = parseBranchState(data?.entries || [], data?.leafId, prevPlan, prevTodo);
      set({
        planState: plan,
        todoItems: todo,
      });
    } catch {
      // ignore
    }
  },

  refreshMessages: async () => {
    try {
      const data = await rpcCommand<{ messages: any[] }>({ type: "get_messages" });
      const messages = (data?.messages || []).map((raw) => {
        const msg = uiMessageFromRaw(raw, "m");
        if (msg.role === "assistant") msg.content = normalizeAssistantContent(raw.content);
        return msg;
      });
      const { plan, todo } = extractToolResultState(messages, get().planState, get().todoItems);
      set({ messages, planState: plan, todoItems: todo });
    } catch {
      // ignore
    }
  },
}));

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
) {
  const safe = async <T>(command: Record<string, unknown>, fallback: T): Promise<T> => {
    try {
      return await rpcCommand<T>(command);
    } catch {
      return fallback;
    }
  };
  const [stateData, messagesData, entriesData, modelsData, levelsData, commandsData, statsData] = await Promise.all([
    safe<any>({ type: "get_state" }, {}),
    safe<{ messages?: any[] }>({ type: "get_messages" }, { messages: [] }),
    safe<{ entries?: any[]; leafId?: string | null }>({ type: "get_entries" }, { entries: [], leafId: null }),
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

  const branchState = parseBranchState(entriesData?.entries || [], entriesData?.leafId, EMPTY_PLAN, []);
  const fromMessages = extractToolResultState(messages, branchState.plan, branchState.todo);

  const candidatePath = typeof stateData?.sessionFile === "string" ? stateData.sessionFile : null;
  const activePath =
    candidatePath && (get().sessions.some((s) => s.path === candidatePath) || (messagesData?.messages?.length || 0) > 0)
      ? candidatePath
      : get().activeSessionPath;
  const sessionName =
    typeof stateData?.sessionName === "string" && stateData.sessionName.trim()
      ? stateData.sessionName.trim()
      : branchState.name || get().sessionName;
  const sessionId = typeof stateData?.sessionId === "string" ? stateData.sessionId : get().activeSessionId;
  const model = stateData?.model || branchState.model || get().model;
  const thinkingLevel =
    typeof stateData?.thinkingLevel === "string"
      ? stateData.thinkingLevel
      : branchState.thinkingLevel || get().thinkingLevel;

  set({
    activeSessionPath: activePath ?? null,
    activeSessionId: sessionId ?? null,
    sessionName: sessionName ?? null,
    activeTitle: sessionName || get().activeTitle,
    model,
    thinkingLevel,
    availableModels: modelsData?.models || [],
    availableThinking: levelsData?.levels?.length ? levelsData.levels : ["off"],
    commands: commandsData?.commands || [],
    stats: statsData || null,
    messages,
    planState: fromMessages.plan,
    todoItems: fromMessages.todo,
    busy: Boolean(stateData?.isStreaming),
    rpcStatus: "ready",
    rpcError: null,
  });
  if (activePath) {
    void window.piDesktop.rpc.rekey(activePath).catch(() => undefined);
  }
}

async function syncSessionAfterAgent(
  set: (partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)) => void,
  get: () => AppState,
) {
  try {
    const stateData = await rpcCommand<any>({ type: "get_state" });
    const path = typeof stateData?.sessionFile === "string" ? stateData.sessionFile : get().activeSessionPath;
    const sessionId = typeof stateData?.sessionId === "string" ? stateData.sessionId : get().activeSessionId;
    const name = typeof stateData?.sessionName === "string" ? stateData.sessionName : get().sessionName;
    set({
      activeSessionPath: path ?? null,
      activeSessionId: sessionId ?? null,
      ...(name ? { sessionName: name, activeTitle: name } : {}),
    });
    if (path) {
      await window.piDesktop.prefs.update({ lastSessionPath: path, lastWorkspace: get().cwd });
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
    await get().refreshSessions();
    const path = typeof stateData?.sessionFile === "string" ? stateData.sessionFile : null;
    if (path) {
      const found = get().sessions.find((s) => s.path === path);
      if (found) {
        await get().openSession(found);
        return;
      }
    }
    await hydrateFromRpc(set, get, ++rpcEpoch);
  } catch (error) {
    get().pushToast(`Session sync failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
  }
}

export function selectStatusItems(statuses: Record<string, string>): StatusItem[] {
  return Object.entries(statuses)
    .filter(([, text]) => text.trim().length > 0)
    .map(([key, text]) => ({ key, text }));
}

export const EMPTY_PLAN_STATE: PlanState = EMPTY_PLAN;
