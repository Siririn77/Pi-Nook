import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { quarantineStoreFile, readJsonStore, withFileLockSync, writeTextAtomic } from "./safe-json-store.ts";
import {
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
  createMcpToolName,
  isMcpServerOverride,
  mcpNamespace,
  validateMcpServerConfig,
} from "@earendil-works/pi-mcp";
import { canonicalProjectPath, isCwdTrusted, setProjectTrust } from "./project-trust.ts";

export type McpScope = "user" | "project";
export type McpTransportKind = "stdio" | "http";
export type McpServerStatus = "connected" | "error" | "disabled" | "needs-trust";

export interface McpServerPublic {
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
  servers: McpServerPublic[];
  errors: string[];
  autoEnableCodemode?: boolean;
  logTail: string[];
  checkedAt: number;
}

interface McpLoadedEntry {
  name: string;
  config: Record<string, any>;
  sourcePath: string;
  scope: McpScope;
  override?: boolean;
  overriddenByProject?: boolean;
  needsTrust?: boolean;
}

interface LoadedMcpConfig {
  entries: McpLoadedEntry[];
  errors: string[];
  autoEnableCodemode?: boolean;
  hasProjectConfig: boolean;
  configPath: string;
  projectConfigPath: string;
}

const MAX_LOG_READ_BYTES = 64 * 1024;
const MAX_LOG_LINES = 40;
export const MCP_MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 6000;
const PROBE_CONNECT_TIMEOUT_MS = 5000;
const STATE_CACHE_MS = 15_000;
const PROBE_CONCURRENCY = 4;
const ENV_EXPR_RE = /\$\$|\$!|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
const SECRET_TOKEN_RE = /\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{6,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g;
const SECRET_ARG_RE = /^(--?[A-Za-z0-9_-]*(?:token|secret|password|passwd|key|auth|apikey|api-key)[A-Za-z0-9_-]*)=(.+)$/i;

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

export function mcpConfigPath(agentDir: string): string {
  return path.join(agentDir, "mcp.json");
}

export function projectMcpConfigPath(cwd: string): string {
  return path.join(cwd, ".pi", "mcp.json");
}

function readConfigFile(file: string, scope: McpScope, state: LoadedMcpConfig, options: { ignoreTrust?: boolean } = {}): void {
  if (!existsSync(file)) return;
  const result = readJsonStore(file, { maxBytes: MCP_MAX_CONFIG_BYTES });
  if (result.status === "missing") return;
  if (result.status !== "ok") {
    state.errors.push(`${file}: ${result.error}`);
    return;
  }
  const parsed: unknown = result.raw;
  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    quarantineStoreFile(file, "corrupt");
    state.errors.push(`${file}: expected an object with an "mcpServers" object`);
    return;
  }
  if (typeof parsed.autoEnableCodemode === "boolean") state.autoEnableCodemode = parsed.autoEnableCodemode;
  else if (parsed.autoEnableCodemode !== undefined) state.errors.push(`${file}: autoEnableCodemode must be a boolean`);

  const entries = Object.entries(parsed.mcpServers ?? {});
  for (const [name, raw] of entries) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      state.errors.push(`${file}: server name "${name}" may contain only letters, digits, "_" and "-"`);
      continue;
    }
    const existingIndex = state.entries.findIndex((entry) => entry.name === name);
    const existing = existingIndex >= 0 ? state.entries[existingIndex] : null;

    if (scope === "project" && isRecord(raw) && isMcpServerOverride(raw)) {
      const allowed = ["enabled", "exposure", "toolExposure"];
      const extra = Object.keys(raw).filter((key) => !allowed.includes(key));
      if (!existing) {
        state.errors.push(`${file}: server "${name}" needs "command" or "url", or a global server to override`);
      } else if (extra.length > 0) {
        state.errors.push(`${file}: server "${name}": an override can only set ${allowed.join(", ")}`);
      } else if (options.ignoreTrust) {
        // An untrusted project may not change enabled/exposure/toolExposure of a
        // global server (it could re-enable a user-disabled server and trigger a probe/spawn).
        continue;
      } else {
        const baseRaw = { ...existing.config, ...raw };
        const validated = validateMcpServerConfig(name, baseRaw);
        if (validated.kind === "invalid") state.errors.push(`${file}: ${validated.error}`);
        else {
          state.entries[existingIndex] = {
            ...existing,
            config: validated.config as Record<string, any>,
            sourcePath: file,
            override: true,
            overriddenByProject: true,
          };
        }
      }
      continue;
    }

    const validated = validateMcpServerConfig(name, raw);
    if (validated.kind === "invalid") {
      state.errors.push(`${file}: ${validated.error}`);
      continue;
    }
    if (scope === "project" && validated.kind === "http" && (validated.config as any).auth) {
      state.errors.push(`${file}: server "${name}": auth is only allowed in the global mcp.json`);
      continue;
    }
    const clash = state.entries.find(
      (entry) => entry.name !== name && mcpNamespace(entry.name) === mcpNamespace(name) && !entry.needsTrust,
    );
    if (clash) {
      state.errors.push(`${file}: server "${name}" conflicts with "${clash.name}"`);
      continue;
    }
    const entry: McpLoadedEntry = {
      name,
      config: validated.config as Record<string, any>,
      sourcePath: file,
      scope,
      ...(options.ignoreTrust ? { needsTrust: true } : {}),
    };
    if (existingIndex >= 0) {
      if (existing?.needsTrust && !entry.needsTrust) {
        // trusted project entry replaces an untrusted placeholder
        state.entries[existingIndex] = entry;
      } else {
        state.entries[existingIndex] = entry;
      }
    } else {
      state.entries.push(entry);
    }
  }
}

export function loadMcpConfig(options: {
  agentDir: string;
  cwd: string;
  projectTrusted: boolean;
  includeUntrustedProject?: boolean;
}): LoadedMcpConfig {
  const configPath = mcpConfigPath(options.agentDir);
  const projectConfigPath = projectMcpConfigPath(options.cwd);
  const state: LoadedMcpConfig = {
    entries: [],
    errors: [],
    hasProjectConfig: existsSync(projectConfigPath),
    configPath,
    projectConfigPath,
  };
  readConfigFile(configPath, "user", state);
  if (options.projectTrusted) {
    readConfigFile(projectConfigPath, "project", state);
  } else if (options.includeUntrustedProject && existsSync(projectConfigPath)) {
    readConfigFile(projectConfigPath, "project", state, { ignoreTrust: true });
  }
  return state;
}

function resolveTemplate(value: string): { value?: string; missing: string[] } {
  if (typeof value !== "string") return { value: "", missing: [] };
  if (value.startsWith("!")) {
    return { value: undefined, missing: [] };
  }
  const missing: string[] = [];
  const resolved = value.replace(ENV_EXPR_RE, (match, braced?: string, plain?: string) => {
    if (match === "$$") return "$";
    if (match === "$!") return "!";
    const name = braced || plain || "";
    const envValue = process.env[name];
    if (envValue === undefined) {
      missing.push(name);
      return "";
    }
    return envValue;
  });
  return { value: resolved, missing };
}

function resolveConfigMap(values: Record<string, string> | undefined): { resolved: Record<string, string>; missing: string[]; commandValue: boolean } {
  const resolved: Record<string, string> = {};
  const missing: string[] = [];
  let commandValue = false;
  for (const [key, raw] of Object.entries(values ?? {})) {
    if (typeof raw !== "string") continue;
    if (raw.startsWith("!")) {
      commandValue = true;
      continue;
    }
    const item = resolveTemplate(raw);
    resolved[key] = item.value ?? "";
    missing.push(...item.missing);
  }
  return { resolved, missing: [...new Set(missing)], commandValue };
}

function collectSecrets(entries: McpLoadedEntry[]): string[] {
  const secrets = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length >= 6 && !trimmed.startsWith("$") && !trimmed.startsWith("!")) secrets.add(trimmed);
  };
  for (const entry of entries) {
    const config = entry.config;
    for (const value of Object.values(config.env ?? {})) {
      add(value);
      const resolved = resolveTemplate(String(value)).value;
      if (resolved) add(resolved);
    }
    for (const value of Object.values(config.headers ?? {})) {
      add(value);
      const resolved = resolveTemplate(String(value)).value;
      if (resolved) add(resolved);
    }
    if (Array.isArray(config.args)) for (const arg of config.args) add(arg);
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

function redactText(text: string, secrets: string[]): string {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join("••••");
  }
  out = out.replace(SECRET_TOKEN_RE, "••••");
  return out;
}

function maskUrl(url: string | undefined, secrets: string[]): string | undefined {
  if (!url) return url;
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    for (const key of [...parsed.searchParams.keys()]) {
      const value = parsed.searchParams.get(key) ?? "";
      if (value) parsed.searchParams.set(key, "••••");
    }
    return redactText(parsed.toString(), secrets);
  } catch {
    return redactText(url, secrets);
  }
}

function sanitizeArg(arg: string, secrets: string[]): string {
  const match = SECRET_ARG_RE.exec(arg);
  if (match) return `${match[1]}=••••`;
  return redactText(arg, secrets);
}

function resolveCwd(cwd: string, config: Record<string, any>): string {
  const raw = typeof config.cwd === "string" && config.cwd.trim() ? config.cwd : ".";
  const expanded = expandHome(raw);
  return path.resolve(cwd, expanded);
}

function readMcpLogTail(agentDir: string, secrets: string[]): string[] {
  const file = path.join(agentDir, "mcp.log");
  if (!existsSync(file)) return [];
  try {
    const info = statSync(file);
    const size = Math.min(Number(info.size) || 0, MAX_LOG_READ_BYTES);
    const fd = openSync(file, "r");
    const buffer = Buffer.alloc(size);
    try {
      readSync(fd, buffer, 0, size, Math.max(0, Number(info.size) - size));
    } finally {
      closeSync(fd);
    }
    const text = buffer.toString("utf8");
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-MAX_LOG_LINES)
      .map((line) => redactText(line, secrets));
  } catch {
    return [];
  }
}

interface ProbeResult {
  status: McpServerStatus;
  toolCount: number;
  tools: string[];
  error?: string;
}

async function probeServer(entry: McpLoadedEntry, cwd: string, secrets: string[]): Promise<ProbeResult> {
  const config = entry.config;
  const enabled = config.enabled !== false;
  if (entry.needsTrust) return { status: "needs-trust", toolCount: 0, tools: [], error: "Project MCP config requires trust" };
  if (!enabled) return { status: "disabled", toolCount: 0, tools: [] };

  const isHttp = typeof config.url === "string";
  const timeoutSeconds = typeof config.timeout === "number" && config.timeout > 0 ? config.timeout : undefined;
  const timeoutMs = Math.min(PROBE_TIMEOUT_MS, timeoutSeconds ? timeoutSeconds * 1000 : PROBE_TIMEOUT_MS);
  let stderr = "";
  let client: McpClient | null = null;
  let transport: any = null;
  try {
    client = new McpClient({
      name: "pi-nook",
      version: "0.2.9",
      requestTimeoutMs: timeoutMs,
      connectTimeoutMs: Math.min(PROBE_CONNECT_TIMEOUT_MS, timeoutMs),
    });
    if (isHttp) {
      const headersResult = resolveConfigMap(config.headers);
      if (headersResult.commandValue) throw new Error("Header values using !command are not executed by the MCP inspector");
      const urlResult = resolveTemplate(String(config.url));
      if (urlResult.value === undefined) throw new Error("URL values using !command are not executed by the MCP inspector");
      if (urlResult.missing.length > 0) throw new Error(`Missing environment variable: ${urlResult.missing.join(", ")}`);
      if (headersResult.missing.length > 0) throw new Error(`Missing environment variable: ${headersResult.missing.join(", ")}`);
      const validated = validateMcpServerConfig(entry.name, { ...config, url: urlResult.value, headers: headersResult.resolved });
      if (validated.kind === "invalid") throw new Error(validated.error);
      const url = (validated.config as any).url as string;
      transport = new StreamableHttpTransport({
        url,
        headers: (validated.config as any).headers,
        openGetStream: false,
      });
    } else {
      const envResult = resolveConfigMap(config.env);
      if (envResult.commandValue) throw new Error("Environment values using !command are not executed by the MCP inspector");
      if (envResult.missing.length > 0) throw new Error(`Missing environment variable: ${envResult.missing.join(", ")}`);
      const command = expandHome(String(config.command ?? ""));
      const args = Array.isArray(config.args) ? config.args.map((arg: any) => expandHome(String(arg))) : [];
      const spawnCwd = resolveCwd(cwd, config);
      transport = new StdioTransport({
        command,
        args,
        cwd: spawnCwd,
        env: envResult.resolved,
        stderr: "pipe",
        maxStderrBytes: 8192,
        closeTimeoutMs: 400,
        onStderr: (chunk: string) => {
          stderr = (stderr + chunk).slice(-8192);
        },
      });
    }
    await client.connect(transport);
    const tools = await client.listTools({ timeoutMs });
    const names: string[] = [];
    const taken = new Set<string>();
    for (const tool of tools) {
      const toolName = typeof tool?.name === "string" ? tool.name : "";
      if (!toolName) continue;
      const providerName = createMcpToolName(entry.name, toolName, (candidate) => taken.has(candidate));
      taken.add(providerName);
      names.push(providerName);
    }
    names.sort();
    return { status: "connected", toolCount: names.length, tools: names };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const detail = stderr.trim() ? ` · ${stderr.trim().split(/\r?\n/).slice(-2).join(" ")}` : "";
    return {
      status: "error",
      toolCount: 0,
      tools: [],
      error: redactText(`${rawMessage}${detail}`, secrets).slice(0, 600),
    };
  } finally {
    try {
      await client?.close();
    } catch {
      // ignore close failures
    }
    if (transport && client?.connectionState !== "closed") {
      try {
        await transport.close();
      } catch {
        // ignore
      }
    }
  }
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export class McpService {
  private readonly agentDir: string;
  private readonly cache = new Map<string, { state: McpState; at: number; signature: string }>();
  private readonly inFlight = new Map<string, Promise<McpState>>();
  private readonly log?: (message: string) => void;

  constructor(options: { agentDir: string; log?: (message: string) => void }) {
    this.agentDir = options.agentDir;
    this.log = options.log;
  }

  getConfigPaths(cwd: string): { configPath: string; projectConfigPath: string; projectTrusted: boolean; hasProjectConfig: boolean } {
    return {
      configPath: mcpConfigPath(this.agentDir),
      projectConfigPath: projectMcpConfigPath(cwd),
      projectTrusted: isCwdTrusted(this.agentDir, cwd),
      hasProjectConfig: existsSync(projectMcpConfigPath(cwd)),
    };
  }

  private configSignature(cwd: string, projectTrusted: boolean): string {
    const parts = [projectTrusted ? "trusted" : "untrusted"];
    for (const file of [mcpConfigPath(this.agentDir), projectMcpConfigPath(cwd)]) {
      try {
        const info = statSync(file);
        parts.push(`${info.mtimeMs}:${info.ctimeMs}:${info.size}`);
      } catch {
        parts.push("-");
      }
    }
    return parts.join("|");
  }

  async getState(cwd: string, options: { refresh?: boolean } = {}): Promise<McpState> {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const projectTrusted = isCwdTrusted(this.agentDir, workspace);
    const signature = this.configSignature(workspace, projectTrusted);
    const cached = this.cache.get(workspace);
    if (!options.refresh && cached && cached.signature === signature && Date.now() - cached.at < STATE_CACHE_MS) return cached.state;
    const flightKey = `${workspace}\0${signature}`;
    const existing = this.inFlight.get(flightKey);
    if (existing) return existing;
    const tracked = this.loadState(workspace, projectTrusted, signature).then(
      (state) => {
        this.inFlight.delete(flightKey);
        return state;
      },
      (error) => {
        this.inFlight.delete(flightKey);
        throw error;
      },
    );
    this.inFlight.set(flightKey, tracked);
    return tracked;
  }

  private async loadState(workspace: string, projectTrusted: boolean, signature: string): Promise<McpState> {
    const loaded = loadMcpConfig({
      agentDir: this.agentDir,
      cwd: workspace,
      projectTrusted,
      includeUntrustedProject: true,
    });
    const secrets = collectSecrets(loaded.entries);
    const probes = await mapLimit(loaded.entries, PROBE_CONCURRENCY, (entry) => probeServer(entry, workspace, secrets));
    const servers: McpServerPublic[] = loaded.entries.map((entry, index) => {
      const config = entry.config;
      const probe = probes[index];
      const isHttp = typeof config.url === "string";
      const envResult = resolveConfigMap(config.env);
      const headerResult = resolveConfigMap(config.headers);
      const missingEnv = [...new Set([...(envResult.missing || []), ...(headerResult.missing || [])])];
      return {
        name: entry.name,
        scope: entry.scope,
        transport: isHttp ? "http" : "stdio",
        ...(isHttp
          ? { url: maskUrl(String(config.url ?? ""), secrets) }
          : {
              command: redactText(expandHome(String(config.command ?? "")), secrets),
              args: Array.isArray(config.args) ? config.args.map((arg: any) => sanitizeArg(expandHome(String(arg)), secrets)) : [],
              cwd: typeof config.cwd === "string" ? redactText(config.cwd, secrets) : undefined,
            }),
        envKeys: Object.keys(config.env ?? {}),
        headerKeys: Object.keys(config.headers ?? {}),
        hasAuth: Boolean(config.auth) || Object.keys(config.headers ?? {}).some((key) => key.toLowerCase() === "authorization"),
        enabled: config.enabled !== false,
        exposure: typeof config.exposure === "string" ? config.exposure : "codemode",
        ...(typeof config.toolExposure === "string" ? { toolExposure: config.toolExposure } : {}),
        status: probe.status,
        toolCount: probe.toolCount,
        tools: probe.tools,
        ...(probe.error ? { error: probe.error } : {}),
        sourcePath: entry.sourcePath,
        ...(entry.overriddenByProject ? { overriddenByProject: true } : {}),
        ...(missingEnv.length > 0 ? { missingEnv } : {}),
      };
    });
    servers.sort((a, b) => a.name.localeCompare(b.name));
    const state: McpState = {
      cwd: workspace,
      agentDir: this.agentDir,
      configPath: loaded.configPath,
      projectConfigPath: loaded.projectConfigPath,
      projectTrusted,
      hasProjectConfig: loaded.hasProjectConfig,
      servers,
      errors: loaded.errors.map((error) => redactText(error, secrets)),
      ...(loaded.autoEnableCodemode !== undefined ? { autoEnableCodemode: loaded.autoEnableCodemode } : {}),
      logTail: readMcpLogTail(this.agentDir, secrets),
      checkedAt: Date.now(),
    };
    this.cache.set(workspace, { state, at: Date.now(), signature });
    return state;
  }

  private writeConfigObject(file: string, object: Record<string, any>): void {
    let indent: string | number = 2;
    let mode = 0o600;
    try {
      if (existsSync(file)) {
        const info = statSync(file);
        if (info.isFile()) {
          const existingMode = info.mode & 0o777;
          // Secret-bearing MCP config is always owner-only: never preserve
          // group/other bits (e.g. 0644), but keep stricter owner-only modes.
          if ((existingMode & 0o077) === 0 && (existingMode & 0o400) !== 0) mode = existingMode;
          const size = info.size;
          if (size <= MCP_MAX_CONFIG_BYTES) {
            const existing = stripBom(readFileSync(file, "utf8"));
            const match = existing.match(/^\{\r?\n([ \t]+)"/);
            if (match) indent = match[1];
          }
        }
      }
    } catch {
      // ignore
    }
    writeTextAtomic(file, `${JSON.stringify(object, null, indent)}\n`, {
      mode,
      preserveMode: false,
      dirMode: 0o700,
      chmodDir: true,
    });
  }

  async setEnabled(cwd: string, name: string, enabled: boolean): Promise<{ state: McpState; changed: boolean; error?: string }> {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const projectTrusted = isCwdTrusted(this.agentDir, workspace);
    const loaded = loadMcpConfig({ agentDir: this.agentDir, cwd: workspace, projectTrusted, includeUntrustedProject: false });
    const entry = loaded.entries.find((item) => item.name === name);
    if (!entry) {
      const state = await this.getState(workspace, { refresh: true });
      return { state, changed: false, error: `MCP server "${name}" was not found in the active configuration` };
    }
    const file = entry.sourcePath;
    try {
      withFileLockSync(file, () => {
        const result = readJsonStore(file, { maxBytes: MCP_MAX_CONFIG_BYTES });
        if (result.status !== "ok" || !isRecord(result.raw)) {
          const detail = "error" in result ? result.error : result.status;
          throw new Error(`cannot read ${file}: ${detail}`);
        }
        const object: Record<string, any> = { ...result.raw };
        if (!isRecord(object.mcpServers)) object.mcpServers = {};
        const existing = isRecord(object.mcpServers[name]) ? object.mcpServers[name] : {};
        object.mcpServers[name] = { ...existing, enabled: Boolean(enabled) };
        this.writeConfigObject(file, object);
      });
    } catch (error) {
      const state = await this.getState(workspace, { refresh: true });
      return { state, changed: false, error: `Failed to update MCP config: ${error instanceof Error ? error.message : String(error)}` };
    }
    this.cache.delete(workspace);
    const state = await this.getState(workspace, { refresh: true });
    return { state, changed: true };
  }

  async setProjectTrusted(cwd: string, trusted: boolean): Promise<McpState> {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    setProjectTrust(this.agentDir, workspace, Boolean(trusted));
    this.cache.delete(workspace);
    return await this.getState(workspace, { refresh: true });
  }

  ensureConfigFile(cwd: string, scope: "user" | "project"): string {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const file = scope === "project" ? projectMcpConfigPath(workspace) : mcpConfigPath(this.agentDir);
    if (!existsSync(file)) {
      withFileLockSync(file, () => {
        if (!existsSync(file)) this.writeConfigObject(file, { mcpServers: {} });
      });
    }
    return file;
  }

  clearCache(): void {
    this.cache.clear();
  }
}
