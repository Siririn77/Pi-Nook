import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalProjectPath, isCwdTrusted } from "./project-trust.ts";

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

export interface LspPositionInput {
  cwd: string;
  path: string;
  line?: number;
  character?: number;
}

interface LspConfigServer {
  name: string;
  source: "config" | "auto";
  command: string;
  args: string[];
  extensions: string[];
  enabled: boolean;
  scope: "user" | "project";
  env: Record<string, string>;
  cwd?: string;
  initializationOptions?: unknown;
  needsTrust?: boolean;
}

interface LoadedLspConfig {
  servers: LspConfigServer[];
  errors: string[];
  autoDetect: boolean;
  configPath: string;
  projectConfigPath: string;
  hasProjectConfig: boolean;
  projectTrusted: boolean;
}

interface AutoCandidate {
  name: string;
  commands: Array<{ command: string; args: string[] }>;
  extensions: string[];
  hint: string;
}

const AUTO_CANDIDATES: AutoCandidate[] = [
  {
    name: "typescript",
    commands: [{ command: "typescript-language-server", args: ["--stdio"] }],
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    hint: "Install typescript-language-server (npm i -g typescript-language-server typescript)",
  },
  {
    name: "python",
    commands: [
      { command: "pyright-langserver", args: ["--stdio"] },
      { command: "pylsp", args: [] },
    ],
    extensions: [".py", ".pyi"],
    hint: "Install pyright (pyright-langserver) or python-lsp-server (pylsp)",
  },
  {
    name: "go",
    commands: [{ command: "gopls", args: ["serve"] }],
    extensions: [".go"],
    hint: "Install gopls (go install golang.org/x/tools/gopls@latest)",
  },
  {
    name: "rust",
    commands: [{ command: "rust-analyzer", args: [] }],
    extensions: [".rs"],
    hint: "Install rust-analyzer (rustup component add rust-analyzer)",
  },
  {
    name: "cpp",
    commands: [{ command: "clangd", args: [] }],
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh"],
    hint: "Install clangd",
  },
];

const ROOT_URI_SCHEME = "file";
const INITIALIZE_TIMEOUT_MS = 8000;
const REQUEST_TIMEOUT_MS = 6000;
const DIAGNOSTICS_TIMEOUT_MS = 5000;
const SHUTDOWN_TIMEOUT_MS = 800;
const MAX_DIAGNOSTICS_PER_FILE = 300;
const MAX_DIAGNOSTICS_MESSAGE_CHARS = 1200;
const MAX_DOCUMENT_BYTES = 1024 * 1024;
const MAX_SESSIONS = 8;
const DEFAULT_LSP_IDLE_TTL_MS = 12 * 60 * 1000;
const LSP_IDLE_TTL_MS = (() => {
  const raw = Number(process.env.PI_NOOK_LSP_IDLE_TTL_MS);
  return Number.isFinite(raw) && raw >= 1000 ? Math.floor(raw) : DEFAULT_LSP_IDLE_TTL_MS;
})();
const LSP_IDLE_REAP_INTERVAL_MS = Math.max(1000, Math.min(60_000, Math.floor(LSP_IDLE_TTL_MS / 2)));
const MAX_BRIDGE_BODY_BYTES = 128 * 1024;

const READ_ONLY_REQUESTS = new Set([
  "textDocument/hover",
  "textDocument/definition",
  "textDocument/references",
  "textDocument/documentSymbol",
  "workspace/symbol",
]);

const CLIENT_NOTIFICATIONS = new Set([
  "initialized",
  "textDocument/didOpen",
  "textDocument/didChange",
  "textDocument/didClose",
  "$/cancelRequest",
]);

const LANGUAGE_BY_EXT: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
};

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function expandHome(value: string): string {
  if (value === "~") return process.env.HOME || "";
  if (value.startsWith("~/")) return path.join(process.env.HOME || "", value.slice(2));
  return value;
}

function lspConfigPath(agentDir: string): string {
  return path.join(agentDir, "lsp.json");
}

function projectLspConfigPath(cwd: string): string {
  return path.join(cwd, ".pi", "lsp.json");
}

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveCommandOnPath(command: string, cwd?: string, options: { allowLocalBin?: boolean } = {}): string | null {
  const expanded = expandHome(command);
  if (!expanded) return null;
  if (expanded.includes("/")) {
    // Relative commands resolve against the workspace: treat them as workspace-local
    // binaries and require the same trust opt-in as node_modules/.bin.
    if (!path.isAbsolute(expanded) && options.allowLocalBin !== true) return null;
    const resolved = path.isAbsolute(expanded) ? expanded : path.resolve(cwd || process.cwd(), expanded);
    return isExecutableFile(resolved) ? resolved : null;
  }
  // Workspace-local node_modules/.bin is untrusted project content: only
  // consult it when the caller explicitly confirmed the workspace is trusted.
  if (cwd && options.allowLocalBin === true) {
    const local = path.join(cwd, "node_modules", ".bin", expanded);
    if (isExecutableFile(local)) return local;
  }
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, expanded);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function readLspConfigFile(file: string, scope: "user" | "project", state: LoadedLspConfig, untrusted = false): void {
  if (!existsSync(file)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(readFileSync(file, "utf8")));
  } catch (error) {
    state.errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!isRecord(parsed)) {
    state.errors.push(`${file}: expected a JSON object`);
    return;
  }
  if (typeof parsed.autoDetect === "boolean" && scope === "user") state.autoDetect = parsed.autoDetect;
  const rawServers = parsed.servers ?? parsed.lspServers ?? {};
  if (!isRecord(rawServers)) {
    state.errors.push(`${file}: "servers" must be an object`);
    return;
  }
  for (const [name, raw] of Object.entries(rawServers)) {
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
      state.errors.push(`${file}: server name "${name}" contains unsupported characters`);
      continue;
    }
    if (!isRecord(raw)) {
      state.errors.push(`${file}: server "${name}" must be an object`);
      continue;
    }
    const command = typeof raw.command === "string" ? raw.command.trim() : "";
    if (!command) {
      state.errors.push(`${file}: server "${name}" requires a non-empty "command"`);
      continue;
    }
    const args = Array.isArray(raw.args) ? raw.args.filter((item): item is string => typeof item === "string") : [];
    const extensions = Array.isArray(raw.extensions)
      ? raw.extensions.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => (item.startsWith(".") ? item.toLowerCase() : `.${item.toLowerCase()}`))
      : [];
    if (extensions.length === 0) {
      state.errors.push(`${file}: server "${name}" requires a non-empty "extensions" array`);
      continue;
    }
    const env: Record<string, string> = {};
    if (isRecord(raw.env)) {
      for (const [key, value] of Object.entries(raw.env)) {
        if (typeof value === "string") env[key] = value;
      }
    }
    const entry: LspConfigServer = {
      name,
      source: "config",
      command,
      args,
      extensions,
      enabled: raw.enabled !== false,
      scope,
      env,
      ...(typeof raw.cwd === "string" && raw.cwd.trim() ? { cwd: raw.cwd } : {}),
      ...(raw.initializationOptions !== undefined ? { initializationOptions: raw.initializationOptions } : {}),
      ...(untrusted ? { needsTrust: true } : {}),
    };
    const existing = state.servers.findIndex((server) => server.name === name && server.source === "config");
    if (existing >= 0) state.servers[existing] = entry;
    else state.servers.push(entry);
  }
}

function chooseAutoCommand(candidate: AutoCandidate, cwd: string, workspaceTrusted: boolean): { command: string; args: string[] } | null {
  for (const option of candidate.commands) {
    const resolved = resolveCommandOnPath(option.command, cwd, { allowLocalBin: workspaceTrusted });
    if (resolved) return { command: option.command, args: option.args };
  }
  return null;
}

export function loadLspConfig(options: { agentDir: string; cwd: string; includeUntrustedProject?: boolean }): LoadedLspConfig {
  const workspace = canonicalProjectPath(options.cwd || process.cwd());
  const configPath = lspConfigPath(options.agentDir);
  const projectConfigPath = projectLspConfigPath(workspace);
  const projectTrusted = isCwdTrusted(options.agentDir, workspace);
  const state: LoadedLspConfig = {
    servers: [],
    errors: [],
    autoDetect: true,
    configPath,
    projectConfigPath,
    hasProjectConfig: existsSync(projectConfigPath),
    projectTrusted,
  };
  readLspConfigFile(configPath, "user", state);
  if (projectTrusted) readLspConfigFile(projectConfigPath, "project", state);
  else if (options.includeUntrustedProject && existsSync(projectConfigPath)) {
    readLspConfigFile(projectConfigPath, "project", state, true);
  }
  if (state.autoDetect) {
    for (const candidate of AUTO_CANDIDATES) {
      const overridden = state.servers.some((server) => server.source === "config" && server.name === candidate.name);
      if (overridden) continue;
      const chosen = chooseAutoCommand(candidate, workspace, projectTrusted);
      state.servers.push({
        name: candidate.name,
        source: "auto",
        command: chosen?.command ?? candidate.commands[0].command,
        args: chosen?.args ?? candidate.commands[0].args,
        extensions: candidate.extensions,
        enabled: true,
        scope: "user",
        env: {},
      });
    }
  }
  return state;
}

function serverInfo(server: LspConfigServer, workspace: string, workspaceTrusted: boolean): LspServerInfo & { hint?: string } {
  if (server.needsTrust) {
    return {
      name: server.name,
      source: server.source,
      command: server.command,
      args: server.args,
      extensions: server.extensions,
      enabled: server.enabled,
      availability: "needs-trust",
      hint: "Project LSP config requires explicit project trust",
      scope: server.scope,
    };
  }
  if (!server.enabled) {
    return {
      name: server.name,
      source: server.source,
      command: server.command,
      args: server.args,
      extensions: server.extensions,
      enabled: false,
      availability: "disabled",
      scope: server.scope,
    };
  }
  const resolved = resolveCommandOnPath(server.command, workspace, { allowLocalBin: workspaceTrusted });
  if (resolved) {
    return {
      name: server.name,
      source: server.source,
      command: server.command,
      args: server.args,
      extensions: server.extensions,
      enabled: true,
      availability: "available",
      scope: server.scope,
    };
  }
  const auto = AUTO_CANDIDATES.find((candidate) => candidate.name === server.name);
  return {
    name: server.name,
    source: server.source,
    command: server.command,
    args: server.args,
    extensions: server.extensions,
    enabled: true,
    availability: "missing",
    hint: auto ? `${auto.hint}. Or set "command" in ${server.source === "auto" ? "lsp.json" : "lsp.json"}.` : `Binary "${server.command}" was not found on PATH`,
    scope: server.scope,
  };
}

function normalizeRange(range: any): LspDiagnosticRange | undefined {
  if (!isRecord(range) || !isRecord(range.start) || !isRecord(range.end)) return undefined;
  return {
    start: { line: Number(range.start.line) || 0, character: Number(range.start.character) || 0 },
    end: { line: Number(range.end.line) || 0, character: Number(range.end.character) || 0 },
  };
}

function normalizeDiagnostic(raw: any, maxMessage = MAX_DIAGNOSTICS_MESSAGE_CHARS): LspDiagnostic | null {
  if (!isRecord(raw)) return null;
  const message = String(raw.message ?? "").trim() || "(no message)";
  const severity = [1, 2, 3, 4].includes(Number(raw.severity)) ? Number(raw.severity) : 1;
  const range = normalizeRange(raw.range);
  return {
    ...(range ? { range } : {}),
    severity,
    ...(typeof raw.code === "string" || typeof raw.code === "number" ? { code: raw.code } : {}),
    ...(typeof raw.source === "string" ? { source: raw.source } : {}),
    message: message.length > maxMessage ? `${message.slice(0, maxMessage)}…` : message,
  };
}

function countDiagnostics(diagnostics: LspDiagnostic[]): { errors: number; warnings: number; infos: number } {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === 1) errors += 1;
    else if (diagnostic.severity === 2) warnings += 1;
    else infos += 1;
  }
  return { errors, warnings, infos };
}

function resolveWorkspacePath(cwd: string, file: string): string {
  const workspace = canonicalProjectPath(cwd || process.cwd());
  if (!file || typeof file !== "string") throw new Error("A file path is required");
  const candidate = path.isAbsolute(file) ? file : path.resolve(workspace, file);
  const resolved = path.resolve(candidate);
  let canonical = resolved;
  try {
    canonical = realpathSync(resolved);
  } catch {
    // Non-existent file: still validate the logical path later.
  }
  const relative = path.relative(workspace, canonical);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path escapes the workspace: ${file}`);
  }
  const exists = existsSync(resolved);
  if (!exists) throw new Error(`File not found: ${file}`);
  if (!statSync(resolved).isFile()) throw new Error(`Not a file: ${file}`);
  return canonical;
}

function extOf(file: string): string {
  return path.extname(file).toLowerCase();
}

function languageIdFor(file: string): string {
  return LANGUAGE_BY_EXT[extOf(file)] || "plaintext";
}

function fileUri(file: string): string {
  return pathToFileURL(file).href;
}

function uriToPath(uri: string): string {
  try {
    if (uri.startsWith("file://")) return new URL(uri).pathname;
  } catch {
    // ignore
  }
  return uri;
}

interface PendingRequest {
  method: string;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface DiagnosticsWaiter {
  resolve: (diagnostics: LspDiagnostic[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

class LspSession {
  readonly server: LspConfigServer;
  readonly cwd: string;
  readonly key: string;
  private readonly trusted: boolean;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private diagnosticsByUri = new Map<string, LspDiagnostic[]>();
  private waiters = new Map<string, Set<DiagnosticsWaiter>>();
  private opened = new Map<string, { version: number; text: string }>();
  private initialized = false;
  private starting: Promise<void> | null = null;
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private activeOps = 0;
  private stderrTail = "";
  private lastUsed = Date.now();
  readonly blockedMethods: string[] = [];

  constructor(options: { server: LspConfigServer; cwd: string; key: string; trusted: boolean }) {
    this.server = options.server;
    this.cwd = canonicalProjectPath(options.cwd);
    this.key = options.key;
    this.trusted = options.trusted === true;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get lastUsedAt(): number {
    return this.lastUsed;
  }

  /** True while a request/diagnostics wait, initialization or pending RPC is active. */
  get isBusy(): boolean {
    if (this.closed) return false;
    if (this.activeOps > 0 || this.starting || this.pending.size > 0) return true;
    for (const waiters of this.waiters.values()) {
      if (waiters.size > 0) return true;
    }
    return false;
  }

  private beginUse(): void {
    this.activeOps += 1;
    this.lastUsed = Date.now();
  }

  private endUse(): void {
    this.activeOps = Math.max(0, this.activeOps - 1);
    this.lastUsed = Date.now();
  }

  private failAllPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const set of this.waiters.values()) {
      for (const waiter of set) {
        clearTimeout(waiter.timer);
        waiter.resolve([]);
      }
    }
    this.waiters.clear();
  }

  private handleMessage(message: any): void {
    if (!isRecord(message)) return;
    if (typeof message.method === "string" && message.id !== undefined) {
      // Server → client request. Pi Nook refuses mutating requests and answers the
      // small read-only handshake requests needed by common language servers.
      const method = message.method;
      let result: any = null;
      let error: { code: number; message: string } | null = null;
      if (method === "client/registerCapability" || method === "window/workDoneProgress/create") {
        result = null;
      } else if (method === "workspace/configuration") {
        const items = Array.isArray(message.params?.items) ? message.params.items : [];
        result = items.map(() => null);
      } else {
        error = { code: -32601, message: `Pi Nook LSP does not allow server request: ${method}` };
        this.blockedMethods.push(method);
      }
      this.writeMessage(error ? { jsonrpc: "2.0", id: message.id, error } : { jsonrpc: "2.0", id: message.id, result });
      return;
    }
    if (message.id !== undefined && typeof message.method !== "string") {
      const pending = this.pending.get(Number(message.id));
      if (!pending) return;
      this.pending.delete(Number(message.id));
      clearTimeout(pending.timer);
      if (message.error) {
        const err = isRecord(message.error) ? message.error : {};
        pending.reject(new Error(String(err.message || `LSP request failed: ${pending.method}`)));
      } else {
        pending.resolve(message.result ?? null);
      }
      return;
    }
    if (typeof message.method === "string" && message.id === undefined) {
      if (message.method === "textDocument/publishDiagnostics" && isRecord(message.params)) {
        const uri = String(message.params.uri ?? "");
        const rawDiagnostics = Array.isArray(message.params.diagnostics) ? message.params.diagnostics : [];
        const diagnostics: LspDiagnostic[] = [];
        for (const raw of rawDiagnostics) {
          const diagnostic = normalizeDiagnostic(raw);
          if (diagnostic) diagnostics.push(diagnostic);
          if (diagnostics.length >= MAX_DIAGNOSTICS_PER_FILE) break;
        }
        this.diagnosticsByUri.set(uri, diagnostics);
        const listeners = this.waiters.get(uri);
        if (listeners) {
          this.waiters.delete(uri);
          for (const waiter of listeners) {
            clearTimeout(waiter.timer);
            waiter.resolve(diagnostics);
          }
        }
      }
    }
  }

  private feed(chunk: Buffer): void {
    this.buffer = this.buffer.length > 0 ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        if (this.buffer.length > 256 * 1024) this.buffer = Buffer.alloc(0);
        return;
      }
      const headerText = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const total = headerEnd + 4 + length;
      if (this.buffer.length < total) return;
      const body = this.buffer.subarray(headerEnd + 4, total).toString("utf8");
      this.buffer = this.buffer.subarray(total);
      try {
        this.handleMessage(JSON.parse(body));
      } catch {
        // Ignore malformed server frames; keep reading later ones.
      }
    }
  }

  private writeMessage(message: Record<string, unknown>): void {
    const child = this.child;
    if (!child || child.killed || !child.stdin.writable) return;
    const payload = Buffer.from(JSON.stringify(message), "utf8");
    child.stdin.write(`Content-Length: ${payload.length}\r\n\r\n`);
    child.stdin.write(payload);
  }

  private sendRequestRaw(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("Request aborted"));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.writeMessage({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } });
        reject(new Error(`LSP request timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      const onAbort = () => {
        this.pending.delete(id);
        clearTimeout(timer);
        this.writeMessage({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } });
        reject(new Error("Request aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const wrappedResolve = (value: any) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(value);
      };
      const wrappedReject = (error: Error) => {
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      };
      this.pending.set(id, { method, resolve: wrappedResolve, reject: wrappedReject, timer });
      this.writeMessage({ jsonrpc: "2.0", id, method, params });
    });
  }

  async ensureStarted(): Promise<void> {
    if (this.closed) throw new Error("LSP session is closed");
    this.lastUsed = Date.now();
    if (this.initialized && this.child && this.child.exitCode === null && !this.child.killed) return;
    if (this.starting) return await this.starting;
    this.starting = this.start().finally(() => {
      this.starting = null;
    });
    await this.starting;
  }

  private async start(): Promise<void> {
    if (this.closed) throw new Error("LSP session is closed");
    const resolved = resolveCommandOnPath(this.server.command, this.cwd, { allowLocalBin: this.trusted });
    if (!resolved) {
      throw new Error(`LSP binary "${this.server.command}" was not found on PATH`);
    }
    this.initialized = false;
    this.buffer = Buffer.alloc(0);
    this.opened.clear();
    this.diagnosticsByUri.clear();
    const spawnCwd = this.server.cwd ? path.resolve(this.cwd, expandHome(this.server.cwd)) : this.cwd;
    const child = spawn(resolved, this.server.args, {
      cwd: spawnCwd,
      env: { ...process.env, ...this.server.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    child.stdin.on("error", () => {
      // Broken pipe when a language server exits early must not crash the process.
    });
    child.stdout.on("data", (chunk: Buffer) => this.feed(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-4096);
    });
    child.on("error", (error) => {
      this.failAllPending(new Error(`LSP process error: ${error.message}`));
    });
    child.on("exit", (code, signal) => {
      if (this.closed) return;
      this.initialized = false;
      this.failAllPending(new Error(`LSP server "${this.server.name}" exited (${signal ?? code ?? "unknown"})`));
    });
    const rootUri = pathToFileURL(this.cwd).href;
    const params: Record<string, unknown> = {
      processId: process.pid,
      clientInfo: { name: "pi-nook", version: "0.2.9" },
      rootUri,
      rootPath: this.cwd,
      workspaceFolders: [{ uri: rootUri, name: path.basename(this.cwd) }],
      capabilities: {
        workspace: {
          symbol: { symbolKind: { valueSet: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26] } },
          configuration: true,
          workspaceFolders: true,
        },
        textDocument: {
          synchronization: { dynamicRegistration: false, didSave: false, willSave: false, willSaveWaitUntil: false },
          publishDiagnostics: { relatedInformation: false },
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: { linkSupport: false },
          references: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        },
        window: { workDoneProgress: true },
      },
      ...(this.server.initializationOptions !== undefined ? { initializationOptions: this.server.initializationOptions } : {}),
    };
    try {
      await this.sendRequestRaw("initialize", params, INITIALIZE_TIMEOUT_MS);
      if (this.closed) {
        this.killChild();
        throw new Error("LSP session is closed");
      }
      this.writeMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
      this.initialized = true;
    } catch (error) {
      const detail = this.stderrTail.trim() ? ` — ${this.stderrTail.trim().split(/\r?\n/).slice(-2).join(" ")}` : "";
      this.killChild();
      throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`);
    }
  }

  async request(method: string, params: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<any> {
    if (!READ_ONLY_REQUESTS.has(method)) {
      throw new Error(`LSP method "${method}" is blocked: Pi Nook only allows read-only requests (${[...READ_ONLY_REQUESTS].join(", ")})`);
    }
    this.beginUse();
    try {
      await this.ensureStarted();
      return await this.sendRequestRaw(method, params, options.timeoutMs ?? REQUEST_TIMEOUT_MS, options.signal);
    } finally {
      this.endUse();
    }
  }

  private notify(method: string, params: unknown): void {
    if (!CLIENT_NOTIFICATIONS.has(method)) {
      throw new Error(`LSP notification "${method}" is blocked`);
    }
    this.writeMessage({ jsonrpc: "2.0", method, params });
  }

  openDocument(file: string, forceChange = false): { uri: string; text: string; changed: boolean; opened: boolean } {
    if (this.closed) throw new Error("LSP session is closed");
    this.lastUsed = Date.now();
    return this.syncDocument(file, forceChange);
  }

  private syncDocument(file: string, forceChange = false): { uri: string; text: string; changed: boolean; opened: boolean } {
    const text = readFileSync(file, "utf8");
    if (Buffer.byteLength(text, "utf8") > MAX_DOCUMENT_BYTES) {
      throw new Error(`File is too large for LSP (${Math.round(Buffer.byteLength(text, "utf8") / 1024)} KB > ${MAX_DOCUMENT_BYTES / 1024} KB)`);
    }
    const uri = fileUri(file);
    const existing = this.opened.get(uri);
    if (!existing) {
      this.opened.set(uri, { version: 1, text });
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: languageIdFor(file), version: 1, text },
      });
      return { uri, text, changed: false, opened: true };
    }
    if (existing.text !== text || forceChange) {
      const version = existing.version + 1;
      this.opened.set(uri, { version, text });
      this.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
      return { uri, text, changed: true, opened: false };
    }
    return { uri, text, changed: false, opened: false };
  }

  async diagnostics(file: string, options: { timeoutMs?: number; signal?: AbortSignal; refresh?: boolean } = {}): Promise<{ diagnostics: LspDiagnostic[]; timedOut: boolean }> {
    this.beginUse();
    try {
      return await this.diagnosticsInternal(file, options);
    } finally {
      this.endUse();
    }
  }

  private async diagnosticsInternal(file: string, options: { timeoutMs?: number; signal?: AbortSignal; refresh?: boolean } = {}): Promise<{ diagnostics: LspDiagnostic[]; timedOut: boolean }> {
    this.lastUsed = Date.now();
    await this.ensureStarted();
    const uri = fileUri(file);
    const wasOpened = this.opened.has(uri);
    if (!options.refresh && wasOpened && this.diagnosticsByUri.has(uri)) {
      // Cached diagnostics are only valid for the last synced document text.
      // If the file changed on disk, invalidate the cache and request fresh
      // diagnostics through didChange below.
      let currentText: string | null = null;
      try {
        currentText = readFileSync(file, "utf8");
      } catch {
        currentText = null;
      }
      const existing = this.opened.get(uri);
      if (existing && currentText === existing.text) {
        return { diagnostics: this.diagnosticsByUri.get(uri) || [], timedOut: false };
      }
      this.diagnosticsByUri.delete(uri);
    }
    let waiter: DiagnosticsWaiter | null = null;
    let timedOut = false;
    const published = new Promise<LspDiagnostic[]>((resolve) => {
      const timer = setTimeout(() => {
        timedOut = true;
        const set = this.waiters.get(uri);
        if (set) {
          set.delete(waiter!);
          if (set.size === 0) this.waiters.delete(uri);
        }
        resolve(this.diagnosticsByUri.get(uri) || []);
      }, options.timeoutMs ?? DIAGNOSTICS_TIMEOUT_MS);
      waiter = { resolve, timer };
      const set = this.waiters.get(uri) || new Set<DiagnosticsWaiter>();
      set.add(waiter);
      this.waiters.set(uri, set);
      options.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          const current = this.waiters.get(uri);
          if (current) {
            current.delete(waiter!);
            if (current.size === 0) this.waiters.delete(uri);
          }
          resolve(this.diagnosticsByUri.get(uri) || []);
        },
        { once: true },
      );
    });
    try {
      // A document opened earlier for hover/definition must be re-synced to trigger
      // servers that only publish diagnostics after didOpen/didChange.
      this.syncDocument(file, Boolean(options.refresh) || wasOpened);
      const result = await published;
      if (waiter) clearTimeout((waiter as DiagnosticsWaiter).timer);
      return { diagnostics: result, timedOut };
    } catch (error) {
      if (waiter) {
        clearTimeout((waiter as DiagnosticsWaiter).timer);
        const set = this.waiters.get(uri);
        if (set) {
          set.delete(waiter);
          if (set.size === 0) this.waiters.delete(uri);
        }
      }
      throw error;
    }
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    this.initialized = false;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 600).unref?.();
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    if (this.closed && !this.child) return;
    this.closed = true;
    this.lastUsed = Date.now();
    const child = this.child;
    this.closePromise = (async () => {
      try {
        if (child && child.exitCode === null) {
          try {
            await this.sendRequestRaw("shutdown", null, SHUTDOWN_TIMEOUT_MS);
          } catch {
            // Server may not answer shutdown; force close below.
          }
          try {
            this.writeMessage({ jsonrpc: "2.0", method: "exit", params: null });
          } catch {
            // ignore
          }
        }
      } finally {
        // Always reap pending requests and the child even if shutdown hangs or
        // times out, so a stuck language server can never leak on rebind/quit.
        this.failAllPending(new Error("LSP session closed"));
        this.killChild();
        this.closed = true;
      }
    })();
    return this.closePromise;
  }
}

export interface LspServiceOptions {
  agentDir: string;
  onChange?: () => void;
  log?: (message: string) => void;
}

function lspSessionMetaKey(server: LspConfigServer, workspaceTrusted: boolean): string {
  const env = Object.fromEntries(Object.entries(server.env).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify({
    command: server.command,
    args: server.args,
    env,
    cwd: server.cwd ?? null,
    initializationOptions: server.initializationOptions ?? null,
    trusted: workspaceTrusted === true,
  });
}

export class LspService {
  private readonly agentDir: string;
  private readonly onChange?: () => void;
  private readonly log?: (message: string) => void;
  private readonly sessions = new Map<string, LspSession>();
  private readonly sessionServerMeta = new Map<string, string>();
  private readonly diagnostics = new Map<string, Map<string, LspFileDiagnostics>>();
  private readonly inflight = new Map<string, Promise<LspFileCheckResult>>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options: LspServiceOptions) {
    this.agentDir = options.agentDir;
    this.onChange = options.onChange;
    this.log = options.log;
  }

  getStatus(cwd: string): {
    servers: LspServerInfo[];
    configErrors: string[];
    configPath: string;
    projectConfigPath: string;
    projectTrusted: boolean;
    hasProjectConfig: boolean;
  } {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const config = loadLspConfig({ agentDir: this.agentDir, cwd: workspace, includeUntrustedProject: true });
    return {
      servers: config.servers.map((server) => serverInfo(server, workspace, config.projectTrusted)),
      configErrors: config.errors,
      configPath: config.configPath,
      projectConfigPath: config.projectConfigPath,
      projectTrusted: config.projectTrusted,
      hasProjectConfig: config.hasProjectConfig,
    };
  }

  private findServer(workspace: string, file: string, preferredName?: string): { server?: LspConfigServer; info?: LspServerInfo; reason?: string; trusted: boolean } {
    const config = loadLspConfig({ agentDir: this.agentDir, cwd: workspace, includeUntrustedProject: true });
    const infos = config.servers.map((server) => serverInfo(server, workspace, config.projectTrusted));
    const extension = extOf(file);
    const candidates = config.servers
      .map((server, index) => ({ server, info: infos[index] }))
      .filter(({ server }) => server.extensions.includes(extension) || server.extensions.includes("*"));
    const ordered = [
      ...candidates.filter(({ server }) => server.source === "config"),
      ...candidates.filter(({ server }) => server.source === "auto"),
    ];
    if (preferredName) ordered.sort((a, b) => Number(b.server.name === preferredName) - Number(a.server.name === preferredName));
    for (const candidate of ordered) {
      if (candidate.info.availability === "available") return { server: candidate.server, info: candidate.info, trusted: config.projectTrusted };
    }
    if (ordered.length > 0) {
      const first = ordered[0];
      return {
        info: first.info,
        trusted: config.projectTrusted,
        reason:
          first.info.availability === "needs-trust"
            ? `Project LSP server "${first.info.name}" requires project trust`
            : first.info.availability === "disabled"
              ? `LSP server "${first.info.name}" is disabled`
              : first.info.hint || `LSP binary "${first.info.command}" is not installed`,
      };
    }
    return { reason: `No LSP server is configured for ${extension || "files without an extension"}`, trusted: config.projectTrusted };
  }

  private sessionFor(workspace: string, server: LspConfigServer, trusted: boolean): LspSession {
    if (this.disposed) throw new Error("LSP service is shut down");
    const key = `${workspace}\0${server.name}`;
    const meta = lspSessionMetaKey(server, trusted);
    let session = this.sessions.get(key);
    if (session && !session.isClosed && this.sessionServerMeta.get(key) === meta) {
      return session;
    }
    if (session) {
      this.sessions.delete(key);
      this.sessionServerMeta.delete(key);
      if (!session.isClosed) void session.close().catch(() => undefined);
    }
    if (this.sessions.size >= MAX_SESSIONS) {
      const entries = [...this.sessions.entries()];
      // Prefer closed sessions, then idle (non-busy) sessions. If every session
      // is busy, keep active work alive and allow a temporary over-cap entry.
      const closed = entries.filter(([, item]) => item.isClosed);
      const idle = entries.filter(([, item]) => !item.isClosed && !item.isBusy);
      const candidates = closed.length > 0 ? closed : idle;
      const victim = candidates.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)[0];
      if (victim) {
        this.sessions.delete(victim[0]);
        this.sessionServerMeta.delete(victim[0]);
        void victim[1].close().catch(() => undefined);
      }
    }
    session = new LspSession({ server, cwd: workspace, key, trusted });
    this.sessions.set(key, session);
    this.sessionServerMeta.set(key, meta);
    this.ensureIdleReaper();
    return session;
  }

  /** Lazily armed unref'd reaper for idle language-server sessions. */
  private ensureIdleReaper(): void {
    if (this.idleTimer || this.disposed) return;
    this.idleTimer = setInterval(() => this.reapIdleSessions(), LSP_IDLE_REAP_INTERVAL_MS);
    this.idleTimer.unref?.();
  }

  private reapIdleSessions(now = Date.now()): void {
    if (this.disposed) return;
    const cutoff = now - LSP_IDLE_TTL_MS;
    for (const [key, session] of [...this.sessions.entries()]) {
      const staleClosed = session.isClosed;
      const idleExpired = !session.isBusy && session.lastUsedAt <= cutoff;
      if (!staleClosed && !idleExpired) continue;
      this.sessions.delete(key);
      this.sessionServerMeta.delete(key);
      if (!session.isClosed) {
        this.log?.(`closing idle LSP session for ${session.server.name}`);
        void session.close().catch(() => undefined);
      }
    }
    if (this.sessions.size === 0 && this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private recordDiagnostics(workspace: string, file: string, serverName: string, diagnostics: LspDiagnostic[], timedOut = false): LspFileDiagnostics {
    const list = diagnostics.slice(0, MAX_DIAGNOSTICS_PER_FILE);
    const counts = countDiagnostics(list);
    const entry: LspFileDiagnostics = {
      path: file,
      relativePath: path.relative(workspace, file) || path.basename(file),
      server: serverName,
      diagnostics: list,
      ...counts,
      updatedAt: Date.now(),
      ...(timedOut ? { timedOut: true } : {}),
    };
    let map = this.diagnostics.get(workspace);
    if (!map) {
      map = new Map();
      this.diagnostics.set(workspace, map);
    }
    map.set(file, entry);
    this.onChange?.();
    return entry;
  }

  private errorResult(file: string, workspace: string, reason: string, tookMs: number, server = ""): LspFileCheckResult {
    return {
      path: file,
      relativePath: path.relative(workspace, file) || path.basename(file),
      server,
      diagnostics: [],
      errors: 0,
      warnings: 0,
      infos: 0,
      updatedAt: Date.now(),
      available: false,
      reason,
      tookMs,
    };
  }

  async checkFile(cwd: string, fileInput: string, options: { refresh?: boolean } = {}): Promise<LspFileCheckResult> {
    const started = Date.now();
    const workspace = canonicalProjectPath(cwd || process.cwd());
    if (this.disposed) return this.errorResult(String(fileInput || ""), workspace, "LSP service is shut down", Date.now() - started);
    let file: string;
    try {
      file = resolveWorkspacePath(workspace, fileInput);
    } catch (error) {
      return this.errorResult(String(fileInput || ""), workspace, error instanceof Error ? error.message : String(error), Date.now() - started);
    }
    const found = this.findServer(workspace, file);
    if (!found.server) {
      const existing = this.diagnostics.get(workspace)?.get(file);
      if (existing) return { ...existing, available: false, reason: found.reason, tookMs: Date.now() - started };
      return this.errorResult(file, workspace, found.reason || "No LSP server available", Date.now() - started, found.info?.name);
    }
    const server = found.server;
    const key = `${workspace}\0${server.name}\0${file}`;
    if (!options.refresh && this.inflight.has(key)) return await this.inflight.get(key)!;
    const run = (async (): Promise<LspFileCheckResult> => {
      if (this.disposed) return this.errorResult(file, workspace, "LSP service is shut down", Date.now() - started, server.name);
      const session = this.sessionFor(workspace, server, found.trusted);
      try {
        const result = await session.diagnostics(file, { refresh: options.refresh });
        const entry = this.recordDiagnostics(workspace, file, server.name, result.diagnostics, result.timedOut);
        return { ...entry, available: true, tookMs: Date.now() - started };
      } catch (error) {
        // Drop the failed session so the next call restarts the language server.
        const sessionKey = `${workspace}\0${server.name}`;
        if (this.sessions.get(sessionKey) === session) {
          this.sessions.delete(sessionKey);
          this.sessionServerMeta.delete(sessionKey);
          void session.close().catch(() => undefined);
        }
        const reason = error instanceof Error ? error.message : String(error);
        this.log?.(`diagnostics failed for ${file}: ${reason}`);
        return this.errorResult(file, workspace, reason, Date.now() - started, server.name);
      }
    })();
    this.inflight.set(key, run);
    try {
      return await run;
    } finally {
      this.inflight.delete(key);
    }
  }

  async getSummary(cwd: string, options: { refresh?: boolean } = {}): Promise<LspDiagnosticsSummary> {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const status = this.getStatus(workspace);
    const cached = this.diagnostics.get(workspace);
    if (options.refresh && !this.disposed && cached && cached.size > 0) {
      const files = [...cached.keys()];
      let next = 0;
      const workers = Array.from({ length: Math.min(2, files.length) }, async () => {
        while (!this.disposed) {
          const index = next;
          next += 1;
          if (index >= files.length) return;
          await this.checkFile(workspace, files[index], { refresh: true }).catch(() => undefined);
        }
      });
      await Promise.all(workers);
    }
    const map = this.diagnostics.get(workspace);
    const files = map ? [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt) : [];
    let errors = 0;
    let warnings = 0;
    let infos = 0;
    let updatedAt = 0;
    for (const file of files) {
      errors += file.errors;
      warnings += file.warnings;
      infos += file.infos;
      if (file.updatedAt > updatedAt) updatedAt = file.updatedAt;
    }
    return {
      cwd: workspace,
      servers: status.servers,
      files,
      errors,
      warnings,
      infos,
      updatedAt,
      projectTrusted: status.projectTrusted,
      hasProjectConfig: status.hasProjectConfig,
      configPath: status.configPath,
      projectConfigPath: status.projectConfigPath,
      configErrors: status.configErrors,
    };
  }

  private async ensureDocument(workspace: string, fileInput: string, preferredServer?: string): Promise<{ file: string; session: LspSession; server: LspConfigServer }> {
    if (this.disposed) throw new Error("LSP service is shut down");
    const file = resolveWorkspacePath(workspace, fileInput);
    const found = this.findServer(workspace, file, preferredServer);
    if (!found.server) throw new Error(found.reason || "No LSP server available");
    const session = this.sessionFor(workspace, found.server, found.trusted);
    await session.ensureStarted();
    // Ensure the document is open/synchronized via a no-op refresh=false diagnostics-free open.
    // We use a private helper exposed by LspSession through request? Instead LspSession.request
    // requires whitelisted methods; ensureDocument lives here and calls LspSession.request
    // after opening through a dedicated method below.
    return { file, session, server: found.server };
  }

  private async openDocumentForRequest(session: LspSession, file: string): Promise<{ uri: string }> {
    await session.ensureStarted();
    return { uri: session.openDocument(file).uri };
  }

  async hover(input: LspPositionInput): Promise<{ available: boolean; result?: any; reason?: string; tookMs: number }> {
    return await this.positionRequest("textDocument/hover", input);
  }

  async definition(input: LspPositionInput): Promise<{ available: boolean; result?: any; reason?: string; tookMs: number }> {
    return await this.positionRequest("textDocument/definition", input);
  }

  async references(input: LspPositionInput): Promise<{ available: boolean; result?: any; reason?: string; tookMs: number }> {
    return await this.positionRequest("textDocument/references", input, { includeDeclaration: true });
  }

  private async positionRequest(method: string, input: LspPositionInput, extra: Record<string, unknown> = {}): Promise<{ available: boolean; result?: any; reason?: string; tookMs: number }> {
    const started = Date.now();
    if (!READ_ONLY_REQUESTS.has(method)) {
      return { available: false, reason: `LSP method "${method}" is not allowed (read-only only)`, tookMs: 0 };
    }
    if (this.disposed) return { available: false, reason: "LSP service is shut down", tookMs: 0 };
    const workspace = canonicalProjectPath(input.cwd || process.cwd());
    try {
      const { file, session, server } = await this.ensureDocument(workspace, input.path);
      const { uri } = await this.openDocumentForRequest(session, file);
      const result = await session.request(method, {
        textDocument: { uri },
        position: { line: Math.max(0, Math.floor(Number(input.line) || 0)), character: Math.max(0, Math.floor(Number(input.character) || 0)) },
        ...extra,
      });
      return { available: true, result, tookMs: Date.now() - started, server: server.name } as any;
    } catch (error) {
      return {
        available: false,
        reason: error instanceof Error ? error.message : String(error),
        tookMs: Date.now() - started,
      };
    }
  }

  async documentSymbol(input: { cwd: string; path: string }): Promise<{ available: boolean; result?: any; reason?: string; tookMs: number }> {
    const started = Date.now();
    if (this.disposed) return { available: false, reason: "LSP service is shut down", tookMs: 0 };
    const workspace = canonicalProjectPath(input.cwd || process.cwd());
    try {
      const { file, session } = await this.ensureDocument(workspace, input.path);
      const { uri } = await this.openDocumentForRequest(session, file);
      const result = await session.request("textDocument/documentSymbol", { textDocument: { uri } });
      return { available: true, result, tookMs: Date.now() - started };
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : String(error), tookMs: Date.now() - started };
    }
  }

  async workspaceSymbol(input: { cwd: string; query: string }): Promise<{ available: boolean; result?: any; reason?: string; tookMs: number }> {
    const started = Date.now();
    if (this.disposed) return { available: false, reason: "LSP service is shut down", tookMs: 0 };
    const workspace = canonicalProjectPath(input.cwd || process.cwd());
    try {
      const config = loadLspConfig({ agentDir: this.agentDir, cwd: workspace, includeUntrustedProject: true });
      const infos = config.servers.map((server) => serverInfo(server, workspace, config.projectTrusted));
      const available = config.servers.find((server, index) => infos[index].availability === "available");
      if (!available) {
        const missing = infos.find((info) => info.availability === "missing");
        return {
          available: false,
          reason: missing?.hint || infos[0]?.hint || "No LSP server is available",
          tookMs: Date.now() - started,
        };
      }
      const session = this.sessionFor(workspace, available, config.projectTrusted);
      await session.ensureStarted();
      const result = await session.request("workspace/symbol", { query: String(input.query ?? "") });
      return { available: true, result, tookMs: Date.now() - started };
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : String(error), tookMs: Date.now() - started };
    }
  }

  async requestReadOnly(method: string, params: any): Promise<{ available: boolean; result?: any; reason?: string; tookMs: number }> {
    if (method === "textDocument/hover" || method === "textDocument/definition" || method === "textDocument/references") {
      return await this.positionRequest(method, params);
    }
    if (method === "textDocument/documentSymbol") return await this.documentSymbol(params);
    if (method === "workspace/symbol") return await this.workspaceSymbol(params);
    return { available: false, reason: `LSP method "${method}" is not allowed: Pi Nook only supports read-only methods`, tookMs: 0 };
  }

  clearDiagnostics(cwd?: string): void {
    if (cwd) this.diagnostics.delete(canonicalProjectPath(cwd));
    else this.diagnostics.clear();
    this.onChange?.();
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    this.sessionServerMeta.clear();
    await Promise.all(sessions.map((session) => session.close().catch(() => undefined)));
  }
}

function timingSafeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export interface LspBridgeOptions {
  service: LspService;
  log?: (message: string) => void;
}

export class LspBridge {
  private readonly service: LspService;
  private readonly log?: (message: string) => void;
  private server: http.Server | null = null;
  private _url = "";
  private _token = "";
  private _available = false;

  constructor(options: LspBridgeOptions) {
    this.service = options.service;
    this.log = options.log;
  }

  get available(): boolean {
    return this._available;
  }
  get bridgeUrl(): string {
    return this._url;
  }
  get bridgeToken(): string {
    return this._token;
  }

  async start(): Promise<void> {
    if (this.server) return;
    this._token = randomBytes(24).toString("hex");
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch((error) => {
        this.sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Failed to bind LSP bridge");
    this._url = `http://127.0.0.1:${address.port}`;
    this._available = true;
  }

  stop(): void {
    this._available = false;
    const server = this.server;
    this.server = null;
    if (server) {
      try {
        server.close();
      } catch {
        // ignore
      }
    }
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload) });
    res.end(payload);
  }

  private async readBody(req: http.IncomingMessage): Promise<Record<string, any>> {
    return await new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BRIDGE_BODY_BYTES) {
          reject(new Error("Request body too large"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (chunks.length === 0) {
          resolve({});
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          resolve(isRecord(parsed) ? parsed : {});
        } catch {
          reject(new Error("Invalid JSON body"));
        }
      });
      req.on("error", reject);
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const auth = String(req.headers.authorization || "");
    const expected = `Bearer ${this._token}`;
    if (!timingSafeEqualText(auth, expected)) {
      this.sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      this.sendJson(res, 200, { ok: true, service: "pi-nook-lsp" });
      return;
    }
    if (req.method !== "POST") {
      this.sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }
    let body: Record<string, any>;
    try {
      body = await this.readBody(req);
    } catch (error) {
      this.sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    const cwd = typeof body.cwd === "string" ? body.cwd : "";
    if (!cwd) {
      this.sendJson(res, 400, { ok: false, error: "cwd is required" });
      return;
    }
    try {
      switch (url.pathname) {
        case "/diagnostics": {
          if (!body.path) throw new Error("path is required");
          const result = await this.service.checkFile(cwd, String(body.path), { refresh: Boolean(body.refresh) });
          this.sendJson(res, 200, { ok: true, result });
          return;
        }
        case "/hover":
        case "/definition":
        case "/references": {
          const method = `textDocument/${url.pathname.slice(1)}`;
          const result = await this.service.requestReadOnly(method, {
            cwd,
            path: body.path,
            line: body.line,
            character: body.character,
          });
          this.sendJson(res, 200, { ok: true, result });
          return;
        }
        case "/document-symbol": {
          const result = await this.service.documentSymbol({ cwd, path: body.path });
          this.sendJson(res, 200, { ok: true, result });
          return;
        }
        case "/workspace-symbol": {
          const result = await this.service.workspaceSymbol({ cwd, query: body.query });
          this.sendJson(res, 200, { ok: true, result });
          return;
        }
        case "/status": {
          this.sendJson(res, 200, { ok: true, result: await this.service.getSummary(cwd) });
          return;
        }
        default:
          this.sendJson(res, 404, { ok: false, error: "Not found" });
      }
    } catch (error) {
      this.sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
}

export { READ_ONLY_REQUESTS };
