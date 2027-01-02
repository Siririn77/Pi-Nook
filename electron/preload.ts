import { contextBridge, ipcRenderer } from "electron";

const api = {
  appInfo: () => ipcRenderer.invoke("app:info"),
  inbox: {
    list: (filters?: Record<string, unknown>) => ipcRenderer.invoke("inbox:list", filters || {}),
    add: (input: Record<string, unknown>) => ipcRenderer.invoke("inbox:add", input),
    update: (id: string, patch: Record<string, unknown>) => ipcRenderer.invoke("inbox:update", { id, patch: patch || {} }),
    toggle: (id: string, done?: boolean) => ipcRenderer.invoke("inbox:toggle", { id, ...(typeof done === "boolean" ? { done } : {}) }),
    archive: (id: string, archived = true) => ipcRenderer.invoke("inbox:archive", { id, archived }),
    delete: (id: string) => ipcRenderer.invoke("inbox:delete", { id }),
    clearArchived: () => ipcRenderer.invoke("inbox:clear-archived"),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("inbox:changed", listener);
      return () => ipcRenderer.removeListener("inbox:changed", listener);
    },
  },
  routines: {
    list: () => ipcRenderer.invoke("routines:list"),
    get: (id: string) => ipcRenderer.invoke("routines:get", id),
    create: (input: Record<string, unknown>) => ipcRenderer.invoke("routines:create", input),
    update: (id: string, patch: Record<string, unknown>) => ipcRenderer.invoke("routines:update", { id, patch: patch || {} }),
    delete: (id: string) => ipcRenderer.invoke("routines:delete", id),
    enable: (id: string, confirm = false) => ipcRenderer.invoke("routines:enable", { id, confirm: confirm === true }),
    disable: (id: string) => ipcRenderer.invoke("routines:disable", id),
    run: (id: string) => ipcRenderer.invoke("routines:run", id),
    history: (query?: Record<string, unknown>) => ipcRenderer.invoke("routines:history", query || {}),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("routines:changed", listener);
      return () => ipcRenderer.removeListener("routines:changed", listener);
    },
  },
  focus: {
    get: () => ipcRenderer.invoke("focus:get"),
    start: (input?: Record<string, unknown>) => ipcRenderer.invoke("focus:start", input || {}),
    pause: () => ipcRenderer.invoke("focus:pause"),
    resume: () => ipcRenderer.invoke("focus:resume"),
    finish: (input?: { completed?: boolean }) => ipcRenderer.invoke("focus:finish", input || {}),
    stop: () => ipcRenderer.invoke("focus:stop"),
    startBreak: (input?: Record<string, unknown>) => ipcRenderer.invoke("focus:start-break", input || {}),
    skipBreak: () => ipcRenderer.invoke("focus:skip-break"),
    stats: (query?: Record<string, unknown>) => ipcRenderer.invoke("focus:stats", query || {}),
    history: (query?: Record<string, unknown>) => ipcRenderer.invoke("focus:history", query || {}),
    clearHistory: () => ipcRenderer.invoke("focus:clear-history"),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("focus:changed", listener);
      return () => ipcRenderer.removeListener("focus:changed", listener);
    },
  },
  spotlight: {
    open: () => ipcRenderer.invoke("spotlight:open"),
    onOpen: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("spotlight:open", listener);
      return () => ipcRenderer.removeListener("spotlight:open", listener);
    },
  },
  quickCapture: {
    open: () => ipcRenderer.invoke("quick-capture:open"),
    onOpen: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("quick-capture:open", listener);
      return () => ipcRenderer.removeListener("quick-capture:open", listener);
    },
  },
  visual: {
    sources: () => ipcRenderer.invoke("visual:sources"),
    captureSource: (payload: { sourceId: string; maxWidth?: number; maxHeight?: number }) =>
      ipcRenderer.invoke("visual:capture-source", payload || {}),
    saveCapture: (payload: { dataUrl: string; name?: string }) => ipcRenderer.invoke("visual:save-capture", payload || {}),
    copyClipboard: (dataUrl: string) => ipcRenderer.invoke("visual:copy-clipboard", { dataUrl }),
    readClipboard: () => ipcRenderer.invoke("visual:read-clipboard"),
    deleteCapture: (id: string) => ipcRenderer.invoke("visual:delete-capture", { id }),
    pickBrowserElement: (payload?: { tabId?: string | null }) => ipcRenderer.invoke("visual:pick-browser-element", payload || {}),
    cancelPick: () => ipcRenderer.invoke("visual:cancel-pick"),
  },
  router: {
    getConfig: () => ipcRenderer.invoke("router:config:get"),
    setConfig: (config: Record<string, unknown>) => ipcRenderer.invoke("router:config:set", config),
    preview: (input: Record<string, unknown>) => ipcRenderer.invoke("router:preview", input || {}),
    usage: (query?: { sessionId?: string | null }) => ipcRenderer.invoke("router:usage", query || {}),
    recordUsage: (input: Record<string, unknown>) => ipcRenderer.invoke("router:record-usage", input || {}),
    resetUsage: () => ipcRenderer.invoke("router:reset-usage"),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("router:changed", listener);
      return () => ipcRenderer.removeListener("router:changed", listener);
    },
  },
  stt: {
    status: () => ipcRenderer.invoke("stt:status"),
    getConfig: () => ipcRenderer.invoke("stt:config:get"),
    setConfig: (config: Record<string, unknown>) => ipcRenderer.invoke("stt:config:set", config),
    transcribe: (input: Record<string, unknown>) => ipcRenderer.invoke("stt:transcribe", input || {}),
    downloadModel: (payload: { pack?: string; installBinary?: boolean }) => ipcRenderer.invoke("stt:models:download", payload || {}),
    cancel: () => ipcRenderer.invoke("stt:cancel"),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("stt:changed", listener);
      return () => ipcRenderer.removeListener("stt:changed", listener);
    },
  },
  context: {
    breakdown: (payload?: Record<string, unknown>) => ipcRenderer.invoke("context:breakdown", payload || {}),
  },
  permissions: {
    get: () => ipcRenderer.invoke("permissions:get"),
    set: (config: any) => ipcRenderer.invoke("permissions:set", config),
    test: (command: string, config?: any) => ipcRenderer.invoke("permissions:test", command, config),
    respond: (response: any) => ipcRenderer.invoke("permissions:respond", response),
    reset: () => ipcRenderer.invoke("permissions:reset"),
    sandboxStatus: () => ipcRenderer.invoke("permissions:sandbox-status"),
    onRequest: (callback: (request: any) => void) => {
      const listener = (_event: unknown, request: any) => callback(request);
      ipcRenderer.on("permissions:request", listener);
      return () => ipcRenderer.removeListener("permissions:request", listener);
    },
    onResolved: (callback: (event: any) => void) => {
      const listener = (_event: unknown, event: any) => callback(event);
      ipcRenderer.on("permissions:resolved", listener);
      return () => ipcRenderer.removeListener("permissions:resolved", listener);
    },
    onChange: (callback: (snapshot: any) => void) => {
      const listener = (_event: unknown, snapshot: any) => callback(snapshot);
      ipcRenderer.on("permissions:changed", listener);
      return () => ipcRenderer.removeListener("permissions:changed", listener);
    },
  },
  rpc: {
    start: (options: { cwd: string; sessionPath?: string | null }) => ipcRenderer.invoke("rpc:start", options),
    command: (command: Record<string, unknown>) => ipcRenderer.invoke("rpc:command", command),
    sendPrompt: (text: string) => ipcRenderer.invoke("rpc:send-prompt", { text }),
    extensionResponse: (record: Record<string, unknown>) => ipcRenderer.invoke("rpc:extension-response", record),
    rekey: (sessionPath: string) => ipcRenderer.invoke("rpc:rekey", sessionPath),
    stop: () => ipcRenderer.invoke("rpc:stop"),
    onRecord: (callback: (record: any) => void) => {
      ipcRenderer.on("rpc:record", (_event, record) => callback(record));
    },
    onExit: (callback: (info: any) => void) => {
      ipcRenderer.on("rpc:exit", (_event, info) => callback(info));
    },
    onPromptRequest: (callback: (payload: { id: string; text: string }) => void) => {
      const listener = (_event: unknown, payload: { id: string; text: string }) => callback(payload);
      ipcRenderer.on("rpc:prompt-request", listener);
      return () => ipcRenderer.removeListener("rpc:prompt-request", listener);
    },
    respondPromptRequest: (id: string, ok: boolean) => ipcRenderer.invoke("rpc:prompt-response", { id, ok: ok === true }),
  },
  sessions: {
    list: () => ipcRenderer.invoke("sessions:list"),
    busy: () => ipcRenderer.invoke("sessions:busy"),
    branchState: (sessionPath: string) => ipcRenderer.invoke("sessions:branch-state", sessionPath),
    rename: (sessionPath: string, name: string) => ipcRenderer.invoke("sessions:rename", { sessionPath, name }),
    delete: (sessionPath: string) => ipcRenderer.invoke("sessions:delete", sessionPath),
    onChanged: (callback: () => void) => {
      ipcRenderer.on("sessions:changed", () => callback());
    },
    onBusyChanged: (callback: (paths: string[]) => void) => {
      ipcRenderer.on("sessions:busy-changed", (_event, paths) => callback(Array.isArray(paths) ? paths : []));
    },
  },
  dialog: {
    chooseDirectory: () => ipcRenderer.invoke("dialog:choose-directory"),
  },
  ide: {
    openWindow: (payload: { workspaceRoot: string; filePath?: string }) => ipcRenderer.invoke("ide:open-window", payload),
    uiReady: () => ipcRenderer.invoke("ide:ui-ready"),
    onOpenFile: (callback: (payload: { workspaceRoot: string; filePath: string }) => void) => {
      const listener = (_event: unknown, payload: { workspaceRoot: string; filePath: string }) => callback(payload);
      ipcRenderer.on("ide:open-file", listener);
      return () => ipcRenderer.removeListener("ide:open-file", listener);
    },
    tree: (workspaceRoot: string) => ipcRenderer.invoke("ide:tree", { workspaceRoot }),
    read: (payload: { workspaceRoot: string; path: string }) => ipcRenderer.invoke("ide:read", payload),
    save: (payload: { workspaceRoot: string; path: string; content: string; expectedHash?: string | null }) =>
      ipcRenderer.invoke("ide:save", payload),
    comments: {
      list: (payload: { workspaceRoot: string; filePath?: string }) => ipcRenderer.invoke("ide:comments:list", payload),
      add: (payload: { workspaceRoot: string; filePath: string; line: number; text: string; anchor?: string }) =>
        ipcRenderer.invoke("ide:comments:add", payload),
      update: (payload: { id: string; text?: string; line?: number; resolved?: boolean }) =>
        ipcRenderer.invoke("ide:comments:update", payload),
      delete: (id: string) => ipcRenderer.invoke("ide:comments:delete", { id }),
    },
    proposals: {
      list: (payload?: { workspaceRoot?: string }) => ipcRenderer.invoke("ide:proposals:list", payload || {}),
      create: (payload: {
        workspaceRoot: string;
        filePath: string;
        newText: string;
        oldText?: string;
        baseHash?: string | null;
        title?: string;
        source?: "agent" | "inline-ai";
      }) => ipcRenderer.invoke("ide:proposals:create", payload),
      accept: (id: string) => ipcRenderer.invoke("ide:proposals:accept", { id }),
      reject: (id: string) => ipcRenderer.invoke("ide:proposals:reject", { id }),
    },
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("ide:changed", listener);
      return () => ipcRenderer.removeListener("ide:changed", listener);
    },
    onProposal: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("ide:proposal", listener);
      return () => ipcRenderer.removeListener("ide:proposal", listener);
    },
  },
  files: {
    list: (cwd: string) => ipcRenderer.invoke("files:list", { cwd }),
    read: (payload: { cwd: string; path: string }) => ipcRenderer.invoke("files:read", payload),
    stage: (payload: { name: string; mimeType: string; dataBase64: string }) => ipcRenderer.invoke("files:stage", payload),
    open: (payload: { cwd: string; path: string }) => ipcRenderer.invoke("files:open", payload),
    readAudio: (payload: { cwd: string; path: string }) => ipcRenderer.invoke("files:read-audio", payload),
  },
  media: {
    fetchImage: (payload: { url: string }) => ipcRenderer.invoke("media:fetch-image", payload),
  },
  profiles: {
    list: () => ipcRenderer.invoke("profiles:list"),
    create: (payload: Record<string, unknown>) => ipcRenderer.invoke("profiles:create", payload),
    setActive: (id: string) => ipcRenderer.invoke("profiles:set-active", id),
    remove: (id: string) => ipcRenderer.invoke("profiles:delete", id),
    exportJson: (id: string) => ipcRenderer.invoke("profiles:export", id),
    importJson: (payload: string) => ipcRenderer.invoke("profiles:import", payload),
    setNookTheme: (payload: { id?: string; theme?: unknown }) => ipcRenderer.invoke("profiles:set-nook-theme", payload),
    onChanged: (callback: (payload: { activeId: string; profiles: any[] }) => void) => {
      const listener = (_event: unknown, payload: { activeId: string; profiles: any[] }) => callback(payload);
      ipcRenderer.on("profiles:changed", listener);
      return () => ipcRenderer.removeListener("profiles:changed", listener);
    },
  },
  nook: {
    presets: {
      list: () => ipcRenderer.invoke("nook:presets:list"),
      save: (payload: { name?: string; theme?: unknown }) => ipcRenderer.invoke("nook:presets:save", payload),
      remove: (id: string) => ipcRenderer.invoke("nook:presets:remove", id),
    },
  },
  providers: {
    catalog: () => ipcRenderer.invoke("providers:catalog"),
    list: () => ipcRenderer.invoke("providers:list"),
    test: (payload: Record<string, unknown>) => ipcRenderer.invoke("providers:test", payload),
    save: (payload: Record<string, unknown>) => ipcRenderer.invoke("providers:save", payload),
    remove: (providerId: string) => ipcRenderer.invoke("providers:remove", providerId),
    refreshModels: (providerId: string) => ipcRenderer.invoke("providers:refresh-models", providerId),
  },
  doctor: {
    run: (payload?: { cwd?: string; live?: boolean }) => ipcRenderer.invoke("doctor:run", payload || {}),
  },
  settings: {
    compaction: {
      get: (payload: { provider: string; modelId: string; contextWindow: number }) =>
        ipcRenderer.invoke("settings:compaction:get", payload),
      set: (payload: {
        provider: string;
        modelId: string;
        contextWindow: number;
        limit?: number;
        keepRecentTokens?: number;
        reset?: boolean;
      }) => ipcRenderer.invoke("settings:compaction:set", payload),
    },
    pi: {
      get: () => ipcRenderer.invoke("settings:pi:get"),
      set: (patch: Record<string, unknown>) => ipcRenderer.invoke("settings:pi:set", patch),
    },
  },
  memory: {
    list: () => ipcRenderer.invoke("memory:list"),
    read: (name: string) => ipcRenderer.invoke("memory:read", name),
    write: (name: string, content: string) => ipcRenderer.invoke("memory:write", { name, content }),
    index: () => ipcRenderer.invoke("memory:index"),
    facts: {
      list: (options?: { tag?: string; limit?: number }) => ipcRenderer.invoke("memory:facts:list", options),
      get: (id: string) => ipcRenderer.invoke("memory:facts:get", id),
      search: (query: string, limit?: number) => ipcRenderer.invoke("memory:facts:search", { query, limit }),
      add: (payload: { title: string; body: string; tags?: string[] | string }) => ipcRenderer.invoke("memory:facts:add", payload),
      update: (id: string, patch: { title?: string; body?: string; tags?: string[] | string }) =>
        ipcRenderer.invoke("memory:facts:update", { id, ...patch }),
      delete: (id: string) => ipcRenderer.invoke("memory:facts:delete", id),
    },
  },
  recall: {
    search: (payload: {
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
    }) => ipcRenderer.invoke("recall:search", payload),
    searchPage: (payload: {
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
    }) => ipcRenderer.invoke("recall:search-page", payload),
    export: (payload: {
      format?: "json" | "md";
      query?: string;
      workspace?: string | null;
      role?: string | null;
      tool?: string | null;
      sessionPath?: string | null;
      from?: string | null;
      to?: string | null;
      kind?: string | null;
      limit?: number;
    }) => ipcRenderer.invoke("recall:export", payload),
    stats: () => ipcRenderer.invoke("recall:stats"),
    reindex: () => ipcRenderer.invoke("recall:reindex"),
    onProgress: (callback: (progress: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("recall:index-progress", listener);
      return () => ipcRenderer.removeListener("recall:index-progress", listener);
    },
  },
  browser: {
    state: () => ipcRenderer.invoke("browser:state"),
    createTab: (options?: { url?: string; activate?: boolean }) => ipcRenderer.invoke("browser:create-tab", options || {}),
    closeTab: (tabId: string) => ipcRenderer.invoke("browser:close-tab", tabId),
    activateTab: (tabId: string) => ipcRenderer.invoke("browser:activate-tab", tabId),
    navigate: (payload: { tabId?: string | null; url: string }) => ipcRenderer.invoke("browser:navigate", payload),
    openUrl: (payload: { url: string; newTab?: boolean }) => ipcRenderer.invoke("browser:open-url", payload),
    goBack: (tabId?: string | null) => ipcRenderer.invoke("browser:go-back", tabId ?? null),
    goForward: (tabId?: string | null) => ipcRenderer.invoke("browser:go-forward", tabId ?? null),
    reload: (tabId?: string | null) => ipcRenderer.invoke("browser:reload", tabId ?? null),
    stop: (tabId?: string | null) => ipcRenderer.invoke("browser:stop", tabId ?? null),
    setBounds: (layout: { visible: boolean; x: number; y: number; width: number; height: number } | null) =>
      ipcRenderer.invoke("browser:set-bounds", layout),
    find: (payload: { tabId?: string | null; text: string; forward?: boolean; findNext?: boolean }) =>
      ipcRenderer.invoke("browser:find", payload),
    stopFind: (tabId?: string | null) => ipcRenderer.invoke("browser:stop-find", tabId ?? null),
    zoom: (payload: { tabId?: string | null; factor: number }) => ipcRenderer.invoke("browser:zoom", payload),
    history: (payload?: { query?: string; limit?: number }) => ipcRenderer.invoke("browser:history", payload || {}),
    clearHistory: () => ipcRenderer.invoke("browser:clear-history"),
    getSettings: () => ipcRenderer.invoke("browser:settings:get"),
    setSettings: (patch: Record<string, unknown>) => ipcRenderer.invoke("browser:settings:set", patch),
    bridgeInfo: () => ipcRenderer.invoke("browser:bridge-info"),
    onState: (callback: (state: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("browser:state", listener);
      return () => ipcRenderer.removeListener("browser:state", listener);
    },
    onOpenRequested: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("browser:open-requested", listener);
      return () => ipcRenderer.removeListener("browser:open-requested", listener);
    },
  },
  search: {
    query: (payload: { query: string; provider?: string | null; limit?: number }) => ipcRenderer.invoke("search:query", payload),
    getConfig: () => ipcRenderer.invoke("search:config:get"),
    setConfig: (patch: Record<string, unknown>) => ipcRenderer.invoke("search:config:set", patch),
    testProvider: (payload: { provider: string; query?: string }) => ipcRenderer.invoke("search:test-provider", payload),
    clearCache: () => ipcRenderer.invoke("search:clear-cache"),
  },
  scrape: {
    page: (payload: { url: string; maxChars?: number; hostedProvider?: "jina" | "firecrawl" | null }) =>
      ipcRenderer.invoke("scrape:page", payload),
  },
  migration: {
    info: () => ipcRenderer.invoke("migration:info"),
    importSessions: () => ipcRenderer.invoke("migration:import-sessions"),
  },
  stage: {
    list: (payload?: { cwd?: string }) => ipcRenderer.invoke("stage:list", payload || {}),
    create: (payload: { cwd: string; label?: string; model?: string; prompt?: string }) => ipcRenderer.invoke("stage:create", payload),
    diff: (takeId: string) => ipcRenderer.invoke("stage:diff", takeId),
    promote: (payload: { takeId: string; files?: string[]; sessionId?: string }) => ipcRenderer.invoke("stage:promote", payload),
    compare: (takeIds: string[]) => ipcRenderer.invoke("stage:compare", takeIds),
    discard: (takeId: string) => ipcRenderer.invoke("stage:discard", takeId),
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("stage:changed", listener);
      return () => ipcRenderer.removeListener("stage:changed", listener);
    },
  },
  chronicle: {
    tree: (payload: { sessionPath: string }) => ipcRenderer.invoke("chronicle:tree", payload),
  },
  checkpoints: {
    list: (payload?: { cwd?: string; sessionId?: string }) => ipcRenderer.invoke("checkpoints:list", payload || {}),
    diff: (id: string) => ipcRenderer.invoke("checkpoints:diff", id),
    diffPair: (payload: { fromId: string; toId: string }) => ipcRenderer.invoke("checkpoints:diff-pair", payload),
    restore: (payload: { id: string; sessionId?: string; label?: string; files?: string[] }) => ipcRenderer.invoke("checkpoints:restore", payload),
    delete: (id: string) => ipcRenderer.invoke("checkpoints:delete", id),
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("checkpoints:changed", listener);
      return () => ipcRenderer.removeListener("checkpoints:changed", listener);
    },
  },
  flight: {
    timeline: (payload: { sessionPath: string; cursor?: string | number | null; limit?: number; filter?: string | null }) =>
      ipcRenderer.invoke("flight:timeline", payload),
    event: (payload: { sessionPath: string; eventId: string }) => ipcRenderer.invoke("flight:event", payload),
  },
  mcp: {
    state: (payload?: { cwd?: string; refresh?: boolean }) => ipcRenderer.invoke("mcp:state", payload || {}),
    setEnabled: (payload: { cwd?: string; name: string; enabled: boolean }) => ipcRenderer.invoke("mcp:set-enabled", payload),
    reload: (payload?: { cwd?: string }) => ipcRenderer.invoke("mcp:reload", payload || {}),
    openConfig: (payload?: { cwd?: string; scope?: "user" | "project" }) => ipcRenderer.invoke("mcp:open-config", payload || {}),
  },
  project: {
    setTrust: (payload: { cwd?: string; trusted: boolean }) => ipcRenderer.invoke("project:set-trust", payload),
  },
  lsp: {
    state: (payload?: { cwd?: string; refresh?: boolean }) => ipcRenderer.invoke("lsp:state", payload || {}),
    diagnostics: (payload: { cwd?: string; path: string; refresh?: boolean }) =>
      ipcRenderer.invoke("lsp:diagnostics", payload),
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("lsp:changed", listener);
      return () => ipcRenderer.removeListener("lsp:changed", listener);
    },
  },
  skills: {
    list: (payload?: { cwd?: string; refresh?: boolean }) => ipcRenderer.invoke("skills:list", payload || {}),
    read: (payload: { cwd?: string; path: string }) => ipcRenderer.invoke("skills:read", payload),
    setEnabled: (payload: { cwd?: string; path: string; enabled: boolean }) =>
      ipcRenderer.invoke("skills:set-enabled", payload),
  },
  swarm: {
    list: () => ipcRenderer.invoke("swarm:list"),
    getGroup: (payload: { groupId: string }) => ipcRenderer.invoke("swarm:get-group", payload),
    events: (payload: { groupId: string; limit?: number }) => ipcRenderer.invoke("swarm:events", payload),
    agentTranscript: (payload: { groupId: string; agentId: string }) => ipcRenderer.invoke("swarm:agent-transcript", payload),
    cancel: (payload: { groupId?: string; agentId?: string }) => ipcRenderer.invoke("swarm:cancel", payload),
    steer: (payload: { groupId: string; agentId: string; message: string; extensionMs?: number }) =>
      ipcRenderer.invoke("swarm:steer", payload),
    extend: (payload: { groupId: string; agentId?: string; extensionMs?: number }) => ipcRenderer.invoke("swarm:extend", payload),
    recall: (payload: { groupId: string; agentId?: string }) => ipcRenderer.invoke("swarm:recall", payload),
    agentDiff: (payload: { groupId: string; agentId: string }) => ipcRenderer.invoke("swarm:agent-diff", payload),
    apply: (payload: { groupId: string; agentId: string; files?: string[] }) => ipcRenderer.invoke("swarm:apply", payload),
    applyGroup: (payload: { groupId: string; agentIds?: string[] }) => ipcRenderer.invoke("swarm:apply-group", payload),
    discard: (payload: { groupId: string; agentId: string }) => ipcRenderer.invoke("swarm:discard", payload),
    onState: (callback: (groups: any[]) => void) => {
      ipcRenderer.on("swarm:state", (_event, groups) => callback(Array.isArray(groups) ? groups : []));
    },
    onRecord: (callback: (record: any) => void) => {
      ipcRenderer.on("swarm:record", (_event, record) => callback(record));
    },
  },
  terminal: {
    create: (options: { cwd?: string; cols?: number; rows?: number }) => ipcRenderer.invoke("terminal:create", options),
    write: (id: string, data: string) => ipcRenderer.invoke("terminal:write", { id, data }),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.invoke("terminal:resize", { id, cols, rows }),
    kill: (id: string) => ipcRenderer.invoke("terminal:kill", id),
    onData: (callback: (event: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("terminal:data", listener);
      return () => ipcRenderer.removeListener("terminal:data", listener);
    },
    onExit: (callback: (event: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("terminal:exit", listener);
      return () => ipcRenderer.removeListener("terminal:exit", listener);
    },
  },
  git: {
    info: (cwd: string) => ipcRenderer.invoke("git:info", cwd),
    quick: (cwd: string) => ipcRenderer.invoke("git:quick", cwd),
    diff: (payload: { cwd: string; path: string; staged?: boolean; untracked?: boolean; origPath?: string }) => ipcRenderer.invoke("git:diff", payload),
    commit: (payload: { cwd: string; hash: string }) => ipcRenderer.invoke("git:commit", payload),
  },
  app: {
    relaunch: () => ipcRenderer.invoke("app:relaunch"),
    onOpenRequest: (callback: (request: any) => void) => {
      const listener = (_event: unknown, request: any) => callback(request);
      ipcRenderer.on("app:open-request", listener);
      return () => ipcRenderer.removeListener("app:open-request", listener);
    },
  },
  prefs: {
    get: () => ipcRenderer.invoke("prefs:get"),
    update: (patch: Record<string, unknown>) => ipcRenderer.invoke("prefs:update", patch),
    ui: {
      get: () => ipcRenderer.invoke("prefs:ui:get"),
      set: (patch: Record<string, unknown>) => ipcRenderer.invoke("prefs:ui:set", patch),
    },
  },
  help: {
    get: () => ipcRenderer.invoke("help:state:get"),
    update: (patch: Record<string, unknown>) => ipcRenderer.invoke("help:state:update", patch || {}),
  },
  themes: {
    list: () => ipcRenderer.invoke("themes:list"),
    save: (payload: Record<string, unknown>) => ipcRenderer.invoke("themes:save", payload),
    delete: (themeId: string) => ipcRenderer.invoke("themes:delete", themeId),
    import: (payload: Record<string, unknown>) => ipcRenderer.invoke("themes:import", payload),
    export: (payload?: Record<string, unknown>) => ipcRenderer.invoke("themes:export", payload),
    setActive: (themeId: string) => ipcRenderer.invoke("themes:set-active", themeId),
    preview: (payload: Record<string, unknown>) => ipcRenderer.invoke("themes:preview", payload),
    previewRespond: (payload: Record<string, unknown>) => ipcRenderer.invoke("themes:preview-respond", payload),
    onPreview: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("themes:preview", listener);
      return () => ipcRenderer.removeListener("themes:preview", listener);
    },
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("themes:changed", listener);
      return () => ipcRenderer.removeListener("themes:changed", listener);
    },
    onApplied: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("themes:applied", listener);
      return () => ipcRenderer.removeListener("themes:applied", listener);
    },
  },
  i18n: {
    list: () => ipcRenderer.invoke("i18n:list"),
    save: (payload: Record<string, unknown>) => ipcRenderer.invoke("i18n:save", payload),
    delete: (id: string) => ipcRenderer.invoke("i18n:delete", id),
    import: (payload: Record<string, unknown>) => ipcRenderer.invoke("i18n:import", payload),
    export: (payload?: Record<string, unknown>) => ipcRenderer.invoke("i18n:export", payload),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("i18n:changed", listener);
      return () => ipcRenderer.removeListener("i18n:changed", listener);
    },
  },
  plugins: {
    list: () => ipcRenderer.invoke("plugins:list"),
    get: (id: string) => ipcRenderer.invoke("plugins:get", id),
    templates: () => ipcRenderer.invoke("plugins:templates"),
    save: (payload: Record<string, unknown>) => ipcRenderer.invoke("plugins:save", payload),
    delete: (id: string) => ipcRenderer.invoke("plugins:delete", id),
    setEnabled: (payload: { id: string; enabled: boolean; confirmExtension?: boolean }) =>
      ipcRenderer.invoke("plugins:set-enabled", payload),
    import: (payload: unknown) => ipcRenderer.invoke("plugins:import", payload),
    export: (payload?: Record<string, unknown>) => ipcRenderer.invoke("plugins:export", payload),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("plugins:changed", listener);
      return () => ipcRenderer.removeListener("plugins:changed", listener);
    },
  },
  remote: {
    status: () => ipcRenderer.invoke("remote:status"),
    getConfig: () => ipcRenderer.invoke("remote:config:get"),
    setConfig: (patch: Record<string, unknown>) => ipcRenderer.invoke("remote:config:set", patch),
    createPairingCode: (payload: { platform: string; ttlMs?: number }) => ipcRenderer.invoke("remote:pairing:create", payload),
    listDevices: () => ipcRenderer.invoke("remote:devices:list"),
    revokeDevice: (deviceId: string) => ipcRenderer.invoke("remote:devices:revoke", { id: deviceId }),
    listAudit: (query?: { limit?: number; before?: string | null; action?: string | null }) =>
      ipcRenderer.invoke("remote:audit:list", query || {}),
    vaultStatus: () => ipcRenderer.invoke("remote:vault:status"),
    adapters: {
      list: () => ipcRenderer.invoke("remote:adapters:list"),
      updateConfig: (platform: string, config: Record<string, unknown>) =>
        ipcRenderer.invoke("remote:adapters:config", { platform, config }),
      setSecret: (platform: string, key: string, value: string) =>
        ipcRenderer.invoke("remote:adapters:set-secret", { platform, key, value }),
      clearSecret: (platform: string, key: string) =>
        ipcRenderer.invoke("remote:adapters:clear-secret", { platform, key }),
      start: (platform: string) => ipcRenderer.invoke("remote:adapters:start", { platform }),
      stop: (platform: string) => ipcRenderer.invoke("remote:adapters:stop", { platform }),
      test: (platform: string) => ipcRenderer.invoke("remote:adapters:test", { platform }),
    },
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("remote:changed", listener);
      return () => ipcRenderer.removeListener("remote:changed", listener);
    },
  },
  vault: {
    status: () => ipcRenderer.invoke("vault:status"),
    list: () => ipcRenderer.invoke("vault:list"),
    set: (input: Record<string, unknown>) => ipcRenderer.invoke("vault:set", input || {}),
    delete: (id: string) => ipcRenderer.invoke("vault:delete", { id }),
    copy: (id: string) => ipcRenderer.invoke("vault:copy", { id }),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("vault:changed", listener);
      return () => ipcRenderer.removeListener("vault:changed", listener);
    },
  },
  accessVault: {
    status: () => ipcRenderer.invoke("access-vault:status"),
    list: () => ipcRenderer.invoke("access-vault:list"),
    save: (input: Record<string, unknown>) => ipcRenderer.invoke("access-vault:save", input || {}),
    delete: (id: string) => ipcRenderer.invoke("access-vault:delete", { id }),
    copy: (id: string, field?: string) => ipcRenderer.invoke("access-vault:copy", field === undefined ? { id } : { id, field }),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("access-vault:changed", listener);
      return () => ipcRenderer.removeListener("access-vault:changed", listener);
    },
  },
  backup: {
    export: (options: Record<string, unknown>) => ipcRenderer.invoke("backup:export", options || {}),
    preview: (payload: { filePath: string; passphrase: string }) => ipcRenderer.invoke("backup:preview", payload || {}),
    import: (payload: Record<string, unknown>) => ipcRenderer.invoke("backup:import", payload || {}),
    pickPath: (kind: "export" | "import") => ipcRenderer.invoke("backup:pick-path", { kind }),
  },
  updates: {
    state: () => ipcRenderer.invoke("updates:state"),
    check: () => ipcRenderer.invoke("updates:check"),
    download: () => ipcRenderer.invoke("updates:download"),
    cancel: () => ipcRenderer.invoke("updates:cancel"),
    install: () => ipcRenderer.invoke("updates:install"),
    openRelease: () => ipcRenderer.invoke("updates:open-release"),
    onChanged: (callback: (payload: any) => void) => {
      const listener = (_event: unknown, payload: any) => callback(payload);
      ipcRenderer.on("updates:changed", listener);
      return () => ipcRenderer.removeListener("updates:changed", listener);
    },
  },
  window: {
    minimize: () => ipcRenderer.invoke("window:minimize"),
    maximize: () => ipcRenderer.invoke("window:maximize"),
    close: () => ipcRenderer.invoke("window:close"),
  },
  notify: (title: string, body: string) => ipcRenderer.invoke("app:notify", { title, body }),
  openExternal: (url: string) => ipcRenderer.invoke("app:open-external", url),
  openPath: (target: string) => ipcRenderer.invoke("app:open-path", target),
};

function isTrustedAppLocation(): boolean {
  try {
    const loc = window.location;
    if (loc.protocol === "file:") {
      const pathname = decodeURIComponent(loc.pathname || "");
      return /\/dist\/index\.html$/i.test(pathname);
    }
    if (loc.protocol === "http:" || loc.protocol === "https:") {
      return loc.hostname === "localhost" || loc.hostname === "127.0.0.1";
    }
    return false;
  } catch {
    return false;
  }
}

if (isTrustedAppLocation()) {
  contextBridge.exposeInMainWorld("piDesktop", api);
} else {
  console.warn("[pi-nook] preload refused on untrusted origin");
}
