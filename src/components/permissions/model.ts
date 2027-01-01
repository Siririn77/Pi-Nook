import type {
  PermissionBashPreset,
  PermissionBashRule,
  PermissionMode,
  PermissionRequest,
  PermissionRuleRef,
  PermissionSandboxConfig,
  PermissionsConfig,
  PermissionsSnapshot,
  SandboxMode,
  SandboxNetwork,
  SandboxStatus,
  ToolCatalogEntry,
  ToolDecision,
} from "../../types";
import { containsSecretPattern, redactSecretText } from "../../../agent/extensions/ui/secret-redaction";
import {
  SHELL_EXECUTABLES,
  WRAPPER_EXECUTABLES,
  validateBashAllowPattern,
} from "../../../agent/extensions/ui/tool-policy.ts";

export const TOOL_DECISIONS: ToolDecision[] = ["allow", "ask", "deny"];
export const PERMISSION_MODES: PermissionMode[] = ["always-ask", "smart", "never-ask"];
export const SANDBOX_MODES: SandboxMode[] = ["off", "read-only", "workspace-write"];
export const SANDBOX_NETWORKS: SandboxNetwork[] = ["off", "on"];

export const FALLBACK_CATALOG: ToolCatalogEntry[] = [
  { name: "read", group: "Files/Shell", description: "Read files from the workspace.", risk: "read", defaultDecision: "allow" },
  { name: "write", group: "Files/Shell", description: "Create or overwrite workspace files.", risk: "write", defaultDecision: "ask" },
  { name: "edit", group: "Files/Shell", description: "Apply targeted edits to workspace files.", risk: "write", defaultDecision: "ask" },
  { name: "bash", group: "Files/Shell", description: "Run shell commands in the workspace.", risk: "shell", defaultDecision: "ask" },
  { name: "background_process", group: "Files/Shell", description: "Start and manage background commands.", risk: "shell", defaultDecision: "ask" },
  { name: "browser_navigate", group: "Browser/Web", description: "Navigate the embedded browser to a URL.", risk: "network", defaultDecision: "ask" },
  { name: "web_search", group: "Browser/Web", description: "Search the web through the configured provider.", risk: "read", defaultDecision: "allow" },
  { name: "fetch_content", group: "Browser/Web", description: "Fetch web pages as readable text.", risk: "read", defaultDecision: "allow" },
  { name: "source_check", group: "Browser/Web", description: "Gather cited passages for a claim.", risk: "read", defaultDecision: "allow" },
  { name: "get_search_content", group: "Browser/Web", description: "Read stored search or page content.", risk: "read", defaultDecision: "allow" },
  { name: "ollama_web_search", group: "Browser/Web", description: "Search the web via Ollama Cloud.", risk: "read", defaultDecision: "allow" },
  { name: "ollama_web_fetch", group: "Browser/Web", description: "Fetch a web page via Ollama Cloud.", risk: "read", defaultDecision: "allow" },
  { name: "memory", group: "Memory/Todo", description: "Read or update agent memory and facts.", risk: "write", defaultDecision: "ask" },
  { name: "todo", group: "Memory/Todo", description: "Maintain the current session task list.", risk: "write", defaultDecision: "allow" },
  { name: "theme", group: "Appearance", description: "Author, preview and apply Nook themes.", risk: "write", defaultDecision: "ask" },
  { name: "plugins", group: "Extensions", description: "List, create and manage local Pi Nook plugins.", risk: "write", defaultDecision: "ask" },
  { name: "routines", group: "Automation", description: "List, create and manage local Pi Nook scheduled routines.", risk: "write", defaultDecision: "ask" },
  { name: "nook_config", group: "Configuration", description: "Configure Pi Nook itself: providers, permission rules, settings and skills.", risk: "write", defaultDecision: "ask" },
  { name: "propose_edit", group: "Editor", description: "Propose a reviewable edit in Pi Nook IDE (never writes until accepted).", risk: "write", defaultDecision: "ask" },
  { name: "subagent", group: "Swarm", description: "Delegate work to a subagent (Ask/Plan: read-only research only).", risk: "read", defaultDecision: "allow" },
  { name: "swarm", group: "Swarm", description: "Delegate work to subagents and control runs (Ask/Plan: read-only research only).", risk: "read", defaultDecision: "allow" },
  { name: "swarm_control", group: "Swarm", description: "Inspect, steer, recall or cancel swarm agents.", risk: "read", defaultDecision: "allow" },
  { name: "mcp_call", group: "MCP/Codemode", description: "Invoke a tool exposed by an MCP server.", risk: "unknown", defaultDecision: "ask" },
  { name: "codemode", group: "MCP/Codemode", description: "Run a codemode script that calls MCP tools.", risk: "unknown", defaultDecision: "ask" },
];

export function fallbackSandboxStatus(detail = "Permissions backend is unavailable in this build."): SandboxStatus {
  return { platform: "unknown", backend: "none", available: false, detail };
}

export function fallbackPermissionsConfig(): PermissionsConfig {
  return {
    version: 1,
    mode: "always-ask",
    tools: {},
    bash: {
      activePresetIds: [],
      presets: [],
      customRules: [],
    },
    sandbox: {
      mode: "workspace-write",
      network: "off",
      failClosed: true,
      extraWritablePaths: [],
    },
  };
}

export function fallbackPermissionsSnapshot(): PermissionsSnapshot {
  return {
    config: fallbackPermissionsConfig(),
    path: "",
    sandbox: fallbackSandboxStatus(),
    catalog: FALLBACK_CATALOG,
  };
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeRule(raw: any, fallbackPrefix: string): PermissionBashRule | null {
  if (!raw || typeof raw !== "object") return null;
  const match = typeof raw.match === "string" ? raw.match : "";
  const decision: ToolDecision = TOOL_DECISIONS.includes(raw.decision) ? raw.decision : "ask";
  const rule: PermissionBashRule = {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id : newId(fallbackPrefix),
    match,
    decision,
  };
  if (typeof raw.note === "string" && raw.note.length > 0) rule.note = raw.note;
  return rule;
}

function normalizePreset(raw: any): PermissionBashPreset | null {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id : newId("preset");
  const name = typeof raw.name === "string" ? raw.name : id;
  const rules = Array.isArray(raw.rules)
    ? raw.rules.map((rule: any) => normalizeRule(rule, "rule")).filter(Boolean)
    : [];
  const preset: PermissionBashPreset = { id, name, rules: rules as PermissionBashRule[] };
  if (raw.builtin) preset.builtin = true;
  return preset;
}

function normalizeSandbox(raw: any): PermissionSandboxConfig {
  const src = raw && typeof raw === "object" ? raw : {};
  const mode: SandboxMode = SANDBOX_MODES.includes(src.mode) ? src.mode : "workspace-write";
  const network: SandboxNetwork = SANDBOX_NETWORKS.includes(src.network) ? src.network : "off";
  const paths: string[] = Array.isArray(src.extraWritablePaths)
    ? Array.from(
        new Set(
          src.extraWritablePaths
            .filter((item: unknown) => typeof item === "string")
            .map((item: unknown) => String(item).trim())
            .filter((item: string) => Boolean(item)),
        ),
      )
    : [];
  return {
    mode,
    network,
    failClosed: Boolean(src.failClosed),
    extraWritablePaths: paths,
  };
}

export function normalizeConfig(input: any): PermissionsConfig {
  const src = input && typeof input === "object" ? input : {};
  const mode: PermissionMode = PERMISSION_MODES.includes(src.mode) ? src.mode : "always-ask";
  const tools: Record<string, ToolDecision> = {};
  if (src.tools && typeof src.tools === "object" && !Array.isArray(src.tools)) {
    for (const [name, decision] of Object.entries(src.tools)) {
      if (typeof name === "string" && name.trim() && TOOL_DECISIONS.includes(decision as ToolDecision)) {
        tools[name.trim()] = decision as ToolDecision;
      }
    }
  }
  const bashSrc = src.bash && typeof src.bash === "object" ? src.bash : {};
  const presets = Array.isArray(bashSrc.presets)
    ? bashSrc.presets.map(normalizePreset).filter(Boolean)
    : [];
  const presetIds = new Set((presets as PermissionBashPreset[]).map((preset) => preset.id));
  const activePresetIds: string[] = Array.isArray(bashSrc.activePresetIds)
    ? (Array.from(
        new Set(
          (bashSrc.activePresetIds as unknown[]).filter(
            (id: unknown): id is string => typeof id === "string" && presetIds.has(id),
          ),
        ),
      ) as string[])
    : [];
  const customRules = Array.isArray(bashSrc.customRules)
    ? bashSrc.customRules.map((rule: any) => normalizeRule(rule, "custom")).filter(Boolean)
    : [];
  return {
    version: 1,
    mode,
    tools,
    bash: {
      activePresetIds,
      presets: presets as PermissionBashPreset[],
      customRules: customRules as PermissionBashRule[],
    },
    sandbox: normalizeSandbox(src.sandbox),
  };
}

export function cloneConfig(config: PermissionsConfig): PermissionsConfig {
  return normalizeConfig(JSON.parse(JSON.stringify(config ?? {})));
}

export function configsEqual(a: PermissionsConfig, b: PermissionsConfig): boolean {
  return JSON.stringify(normalizeConfig(a)) === JSON.stringify(normalizeConfig(b));
}

export interface ConfigValidation {
  errors: string[];
  presetNames: Record<string, string>;
  ruleErrors: Record<string, string>;
  customRuleErrors: Record<string, string>;
}

export function validateConfig(config: PermissionsConfig): ConfigValidation {
  const presetNames: Record<string, string> = {};
  const ruleErrors: Record<string, string> = {};
  const customRuleErrors: Record<string, string> = {};
  const errors: string[] = [];
  const seenNames = new Map<string, string[]>();

  for (const preset of config.bash.presets) {
    const name = preset.name.trim();
    if (!name) {
      presetNames[preset.id] = "Preset name cannot be empty.";
    } else {
      const key = name.toLowerCase();
      const list = seenNames.get(key) || [];
      list.push(preset.id);
      seenNames.set(key, list);
    }
    for (const rule of preset.rules) {
      if (!rule.match.trim()) ruleErrors[`${preset.id}:${rule.id}`] = "Rule match cannot be empty.";
    }
  }
  for (const [name, ids] of seenNames.entries()) {
    if (ids.length > 1) {
      for (const id of ids) presetNames[id] = `Duplicate preset name "${name}".`;
    }
  }
  for (const rule of config.bash.customRules || []) {
    if (!rule.match.trim()) customRuleErrors[rule.id] = "Rule match cannot be empty.";
  }

  for (const message of Object.values(presetNames)) {
    const line = `Preset: ${message}`;
    if (!errors.includes(line)) errors.push(line);
  }
  const ruleCount = Object.keys(ruleErrors).length;
  if (ruleCount > 0) errors.push(`${ruleCount} preset rule${ruleCount === 1 ? "" : "s"} missing a match pattern.`);
  const customRuleCount = Object.keys(customRuleErrors).length;
  if (customRuleCount > 0) errors.push(`${customRuleCount} custom rule${customRuleCount === 1 ? "" : "s"} missing a match pattern.`);

  return { errors, presetNames, ruleErrors, customRuleErrors };
}

export interface BashPatternAnalysis {
  error?: string;
  warning?: string;
}

export function analyzeBashPattern(pattern: string): BashPatternAnalysis {
  const trimmed = String(pattern || "").trim();
  if (!trimmed) return { error: "Enter a command pattern." };
  if (trimmed === "*" || /^\*+$/.test(trimmed) || trimmed.replace(/\*/g, "").trim() === "") {
    return { error: "Pattern is too broad — include a command and arguments." };
  }
  if (/[\r\n]/.test(trimmed)) return { error: "Pattern must be a single line." };
  if (trimmed.length > 240) return { error: "Pattern is too long (max 240 characters)." };
  const validation = validateBashAllowPattern(trimmed);
  if (!validation.ok) {
    return { error: validation.error || "Pattern cannot be used as an allow rule." };
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) {
    return { error: "Pattern is too broad: include arguments (for example \"git status\")." };
  }
  if (/[;&|`$><]/.test(trimmed)) {
    return { warning: "Shell operators make a pattern broad — prefer a simple command prefix." };
  }
  if (/\*$/.test(trimmed)) {
    return { warning: "Trailing wildcard matches any arguments; keep the prefix specific." };
  }
  return {};
}

export function extractCommand(request: PermissionRequest): string {
  const input = request?.input || {};
  for (const key of ["command", "cmd", "script", "shell", "exec"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  if (Array.isArray(input.argv)) {
    const argv = input.argv.filter((part) => typeof part === "string");
    if (argv.length) return argv.join(" ");
  }
  if (request?.matchedRule?.kind === "bash" && request.matchedRule.pattern) return request.matchedRule.pattern;
  return request?.inputSummary || "";
}

export function suggestBashPattern(command: string): string {
  const firstSegment = String(command || "")
    .split(/\s*(?:&&|\|\||[;|\n])\s*/)[0]
    .trim();
  if (!firstSegment) return "";
  const tokens = firstSegment.split(/\s+/).filter(Boolean);
  const stripEnvAssignments = () => {
    while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=\S+$/.test(tokens[0])) tokens.shift();
  };
  stripEnvAssignments();
  let guard = 0;
  while (tokens.length > 1 && guard < 8) {
    guard += 1;
    const head = tokens[0].replace(/[;&|]+$/, "").toLowerCase();
    const base = head.split("/").pop() || head;
    if (SHELL_EXECUTABLES.has(base) || WRAPPER_EXECUTABLES.has(base) || base === "env") {
      if (SHELL_EXECUTABLES.has(base)) return "";
      tokens.shift();
      stripEnvAssignments();
      if (base === "timeout" || base === "nice" || base === "ionice" || base === "stdbuf") {
        while (tokens.length > 1 && (/^-/.test(tokens[0]) || /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[0]))) tokens.shift();
      }
      continue;
    }
    break;
  }
  if (tokens.length >= 2) {
    const head = tokens[0].replace(/[;&|]+$/, "");
    let second = tokens[1].replace(/[;&|]+$/, "");
    if (containsSecretPattern(second) || containsSecretPattern(`${head} ${second}`)) {
      const eq = second.indexOf("=");
      second = eq > 0 ? second.slice(0, eq) : redactSecretText(second, "••••");
      if (containsSecretPattern(second) || containsSecretPattern(`${head} ${second}`)) return "";
    }
    return redactPreviewText(`${head} ${second}`.trim(), 240);
  }
  return redactPreviewText(tokens[0] || "", 240);
}

export function redactPreviewText(input: string, maxLength = 1200): string {
  let text = redactSecretText(String(input ?? ""), "••••");
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength).trimEnd()}… (truncated)`;
  }
  return text;
}

export function requestInputPreview(request: PermissionRequest): string {
  const raw = request.inputSummary?.trim()
    ? request.inputSummary
    : (() => {
        try {
          return JSON.stringify(request.input ?? {}, null, 2);
        } catch {
          return String(request.input ?? "");
        }
      })();
  return redactPreviewText(raw);
}

export function describeRuleRef(rule: PermissionRuleRef | undefined): string {
  if (!rule) return "";
  const pattern = redactPreviewText(rule.pattern || "", 200);
  const target =
    rule.kind === "bash"
      ? `bash command "${pattern}"`
      : rule.kind === "preset"
        ? `preset "${redactPreviewText(rule.preset || rule.pattern || "", 200)}"`
        : rule.kind === "tool"
          ? `tool "${pattern}"`
          : rule.kind === "sandbox"
            ? "sandbox policy"
            : "permission mode";
  return `${target} → ${rule.decision}`;
}

export function isBashLikeRequest(request: PermissionRequest): boolean {
  const tool = String(request.toolName || "").toLowerCase();
  if (request.matchedRule?.kind === "bash") return true;
  return (
    tool === "bash" ||
    tool.includes("bash") ||
    tool === "background_process" ||
    tool === "shell" ||
    tool === "terminal" ||
    tool === "process"
  );
}
