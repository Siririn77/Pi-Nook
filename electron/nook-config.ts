/**
 * Nook Config backend: safe, validated self-configuration operations used by
 * the `nook_config` agent tool (via the loopback nook-config bridge).
 *
 * Pure Node (no Electron imports) so it can be unit-tested with esbuild. All
 * mutations reuse the existing stores:
 *   - providers: providers.ts (write-only API keys, masked metadata only)
 *   - permissions: permissions.ts + permission-policy.ts
 *   - settings: pi-settings.ts (whitelisted Pi settings) and prefs.ts (whitelisted UI prefs)
 *   - skills: skills.ts (`<agentDir>/skills` and `<workspace>/.pi/skills`, path-guarded)
 *   - vault: secrets-vault.ts (write-only metadata; values are never returned or logged)
 *
 * Secrets are never returned, logged or echoed back. Provider API keys and
 * vault values are write-only: omit `apiKey` / secret value to keep an
 * already stored value.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import {
  applyPiSettings,
  getPiSettings,
  type PiSettingsSnapshot,
} from "./pi-settings.ts";
import { loadUiPrefs, updateUiPrefs } from "./prefs.ts";
import { writeTextAtomic } from "./safe-json-store.ts";
import {
  listProviders,
  saveProviderConfig,
  type ProviderInfo,
  type ProviderListResult,
  type ProviderModelDef,
  type ProviderSaveInput,
  type ProviderSaveResult,
} from "./providers.ts";
import {
  getPermissionsSnapshot,
  loadPermissionsConfig,
  resetPermissionsConfig,
  savePermissionsConfig,
  validateCommandPattern,
  type PermissionsSnapshot,
} from "./permissions.ts";
import {
  normalizePermissionsConfig,
  type BashPresetRule,
  type PermissionMode,
  type PermissionsConfig,
  type SandboxMode,
  type SandboxNetwork,
  type ToolDecision,
} from "../agent/extensions/ui/permission-policy.ts";
import { canonicalProjectPath, isCwdTrusted } from "./project-trust.ts";
import { SkillsService, type SkillEntry, type SkillsState } from "./skills.ts";
import type { SecretsVault, VaultSecretMetadata, VaultStatus } from "./secrets-vault.ts";
import { parseUiPrefsPatch, type UiPrefs } from "../src/lib/settings-registry.ts";

export type NookConfigErrorCode =
  | "EINVAL"
  | "ENOENT"
  | "ECONFLICT"
  | "ECONFIRM"
  | "EFORBIDDEN"
  | "ETOOLARGE"
  | "EVUNAVAILABLE"
  | "EFULL"
  | "ESECRET"
  | "PROFILE_CHANGED";

export class NookConfigError extends Error {
  code: NookConfigErrorCode;

  constructor(message: string, code: NookConfigErrorCode = "EINVAL") {
    super(message);
    this.name = "NookConfigError";
    this.code = code;
  }
}

export interface NookConfigContext {
  agentDir?: string;
  profileId?: string;
}

export interface NookConfigServiceOptions {
  getAgentDir: () => string;
  getActiveProfileId?: () => string;
  getBuiltinSkillsDir?: () => string | undefined;
  getSkillsService?: () => SkillsService | null;
  getSecretsVault?: () => SecretsVault | null;
  onProvidersChanged?: (result: ProviderSaveResult) => void;
  onPermissionsChanged?: (snapshot: PermissionsSnapshot) => void;
  onPiSettingsChanged?: (snapshot: PiSettingsSnapshot) => void;
  onSkillsChanged?: (state: SkillsState) => void;
  broadcast?: (channel: string, payload: unknown) => void;
}

export interface ProviderSaveSummary extends ProviderSaveResult {
  provider?: ProviderInfo;
  /** True when a credential is stored for the provider (masked metadata only). */
  keyStored: boolean;
}

export interface PermissionsSummary {
  config: PermissionsConfig;
  sandbox: PermissionsSnapshot["sandbox"];
  catalog: PermissionsSnapshot["catalog"];
}

export interface SettingsSummary {
  profileId: string;
  pi: PiSettingsSnapshot;
  ui: UiPrefs;
}

export interface SkillCreateResult {
  scope: "user" | "project";
  name: string;
  path: string;
  created: boolean;
  overwritten: boolean;
}

export interface SkillToggleResult {
  changed: boolean;
  skill: SkillEntry | null;
  sources: SkillsState["sources"];
  errors: string[];
}

export interface SkillRemoveResult {
  removed: true;
  path: string;
  name: string;
  scope: "user" | "project";
}

/** Non-secret vault status safe to show to the agent (no filesystem path). */
export interface VaultAgentStatus {
  available: boolean;
  backend: string;
  count: number;
  envEnabledCount: number;
  maxSecrets: number;
}

export interface VaultListResult {
  status: VaultAgentStatus;
  secrets: VaultSecretMetadata[];
}

export interface VaultSetResult {
  secret: VaultSecretMetadata;
  status: VaultAgentStatus;
}

export interface VaultDeleteResult {
  deleted: true;
  id: string;
  status: VaultAgentStatus;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const TOOL_DECISIONS: ToolDecision[] = ["allow", "ask", "deny"];
const PERMISSION_MODES: PermissionMode[] = ["always-ask", "smart", "never-ask"];
const SANDBOX_MODES: SandboxMode[] = ["off", "read-only", "workspace-write"];
const SANDBOX_NETWORKS: SandboxNetwork[] = ["off", "on"];
const PROVIDER_MODES = ["api_key", "env", "custom", "local"] as const;
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOOL_NAME_RE = /^[A-Za-z0-9_.:?*-]{1,64}$/;
const RULE_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const MAX_SKILL_BODY_BYTES = 256 * 1024;
const MAX_DESCRIPTION_CHARS = 1024;
const MAX_CUSTOM_RULES = 64;
const MAX_EXTRA_WRITABLE_PATHS = 32;
const MAX_PROVIDER_MODELS = 128;

function isPlainObject(value: unknown): value is Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertPlainObject(value: unknown, label: string): Record<string, any> {
  if (!isPlainObject(value)) throw new NookConfigError(`${label} must be a plain object`, "EINVAL");
  return value;
}

function assertAllowedKeys(input: Record<string, any>, allowed: Set<string>, label: string): void {
  if (Object.getOwnPropertySymbols(input).length > 0) {
    throw new NookConfigError(`${label} does not accept symbol keys`, "EINVAL");
  }
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) {
      throw new NookConfigError(`Unsupported ${label} field: ${key}`, "EINVAL");
    }
  }
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function normalizeWorkspace(input: unknown): string {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw || raw.includes("\0") || !path.isAbsolute(raw)) {
    throw new NookConfigError("Workspace must be an existing absolute directory", "EINVAL");
  }
  let stats;
  try {
    stats = statSync(raw);
  } catch {
    throw new NookConfigError("Workspace does not exist", "ENOENT");
  }
  if (!stats.isDirectory()) throw new NookConfigError("Workspace is not a directory", "EINVAL");
  return canonicalProjectPath(raw);
}

function validateProviderModels(raw: unknown): ProviderModelDef[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new NookConfigError("models must be an array", "EINVAL");
  if (raw.length > MAX_PROVIDER_MODELS) {
    throw new NookConfigError(`models supports at most ${MAX_PROVIDER_MODELS} entries`, "EINVAL");
  }
  const out: ProviderModelDef[] = [];
  for (const item of raw) {
    const model = assertPlainObject(item, "Provider model");
    assertAllowedKeys(model, new Set(["id", "name", "reasoning", "contextWindow", "maxTokens", "modalities"]), "Provider model");
    const id = typeof model.id === "string" ? model.id.trim() : "";
    if (!id || id.length > 200) throw new NookConfigError("Provider model id is required (max 200 chars)", "EINVAL");
    const entry: ProviderModelDef = { id };
    if (model.name !== undefined) {
      if (typeof model.name !== "string" || model.name.trim().length > 200) {
        throw new NookConfigError("Provider model name must be a string (max 200 chars)", "EINVAL");
      }
      if (model.name.trim()) entry.name = model.name.trim();
    }
    if (model.reasoning !== undefined) {
      if (typeof model.reasoning !== "boolean") throw new NookConfigError("Provider model reasoning must be a boolean", "EINVAL");
      entry.reasoning = model.reasoning;
    }
    for (const key of ["contextWindow", "maxTokens"] as const) {
      if (model[key] === undefined) continue;
      const value = model[key];
      if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 100_000_000) {
        throw new NookConfigError(`Provider model ${key} must be a positive integer`, "EINVAL");
      }
      entry[key] = value;
    }
    if (model.modalities !== undefined) {
      if (model.modalities === null) {
        entry.modalities = null;
      } else {
        const modalities = assertPlainObject(model.modalities, "Provider model modalities");
        assertAllowedKeys(modalities, new Set(["image", "audio", "video"]), "Provider model modalities");
        const normalized: { image?: boolean; audio?: boolean; video?: boolean } = {};
        for (const key of ["image", "audio", "video"] as const) {
          if (modalities[key] === undefined) continue;
          if (typeof modalities[key] !== "boolean") {
            throw new NookConfigError(`Provider model modality ${key} must be a boolean`, "EINVAL");
          }
          normalized[key] = modalities[key] as boolean;
        }
        if (Object.keys(normalized).length === 0) {
          throw new NookConfigError("Provider model modalities requires at least one of image, audio or video", "EINVAL");
        }
        entry.modalities = normalized;
      }
    }
    out.push(entry);
  }
  return out;
}

function normalizeBashRule(raw: unknown, index: number, existingIds: Set<string>): BashPresetRule {
  const item = assertPlainObject(raw, "Bash custom rule");
  assertAllowedKeys(item, new Set(["id", "match", "decision", "note"]), "Bash custom rule");
  const match = typeof item.match === "string" ? item.match.trim() : "";
  if (!match) throw new NookConfigError(`Bash rule ${index} requires a match pattern`, "EINVAL");
  if (match.length > 400) throw new NookConfigError(`Bash rule ${index} pattern is too long (max 400 chars)`, "EINVAL");
  try {
    new RegExp(match);
  } catch (error) {
    throw new NookConfigError(
      `Bash rule ${index} has an invalid regex: ${error instanceof Error ? error.message : String(error)}`,
      "EINVAL",
    );
  }
  const decision = typeof item.decision === "string" ? item.decision : "";
  if (!(TOOL_DECISIONS as string[]).includes(decision)) {
    throw new NookConfigError(`Bash rule ${index} decision must be one of: ${TOOL_DECISIONS.join(", ")}`, "EINVAL");
  }
  if (decision === "allow") {
    const checked = validateCommandPattern(match);
    if (!checked.ok) throw new NookConfigError(`Bash allow rule ${index} rejected: ${checked.error}`, "EINVAL");
  }
  let id = typeof item.id === "string" ? item.id.trim() : "";
  if (id) {
    if (!RULE_ID_RE.test(id)) throw new NookConfigError(`Bash rule ${index} id is invalid`, "EINVAL");
    if (existingIds.has(id)) throw new NookConfigError(`Bash rule id already exists: ${id}`, "ECONFLICT");
  } else {
    let candidate = `custom-rule-${Date.now().toString(36)}-${index + 1}`;
    let n = 2;
    while (existingIds.has(candidate)) {
      candidate = `custom-rule-${Date.now().toString(36)}-${index + n}`;
      n += 1;
    }
    id = candidate;
  }
  existingIds.add(id);
  const note = typeof item.note === "string" ? item.note.trim() : "";
  if (note.length > 240) throw new NookConfigError(`Bash rule ${index} note is too long (max 240 chars)`, "EINVAL");
  return { id, match, decision: decision as ToolDecision, ...(note ? { note } : {}) };
}

function normalizeDescription(raw: unknown): string {
  if (typeof raw !== "string") throw new NookConfigError("Skill description is required", "EINVAL");
  const description = raw.replace(/\s+/g, " ").trim();
  if (!description) throw new NookConfigError("Skill description is required", "EINVAL");
  if (description.length > MAX_DESCRIPTION_CHARS) {
    throw new NookConfigError(`Skill description exceeds ${MAX_DESCRIPTION_CHARS} characters (${description.length})`, "EINVAL");
  }
  return description;
}

function normalizeSkillBody(raw: unknown): string {
  if (typeof raw !== "string") throw new NookConfigError("Skill body is required", "EINVAL");
  const body = raw.replace(/^\uFEFF/, "").replace(/^\r?\n+/, "").trimStart();
  if (!body.trim()) throw new NookConfigError("Skill body is required", "EINVAL");
  if (body.includes("\0")) throw new NookConfigError("Skill body contains an invalid character", "EINVAL");
  const bytes = Buffer.byteLength(body, "utf8");
  if (bytes > MAX_SKILL_BODY_BYTES) {
    throw new NookConfigError(`Skill body is too large (${bytes} bytes > ${MAX_SKILL_BODY_BYTES})`, "ETOOLARGE");
  }
  return body.endsWith("\n") ? body : `${body}\n`;
}

function buildSkillFile(name: string, description: string, body: string): string {
  // Folded block scalar keeps arbitrary punctuation safe in both Nook's
  // frontmatter parser and Pi's YAML parser.
  return ["---", `name: ${name}`, "description: >-", `  ${description}`, "---", "", body].join("\n");
}

function vaultErrorMessage(error: unknown): string {
  if (error instanceof NookConfigError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "Vault operation failed";
}

function mapVaultError(error: unknown): NookConfigError {
  if (error instanceof NookConfigError) return error;
  const code = error && typeof error === "object" && typeof (error as any).code === "string" ? String((error as any).code) : "";
  const message = vaultErrorMessage(error);
  if (code === "VAULT_UNAVAILABLE") return new NookConfigError(message, "EVUNAVAILABLE");
  if (code === "ENOENT") return new NookConfigError(message, "ENOENT");
  if (code === "EFULL") return new NookConfigError(message, "EFULL");
  if (code === "ESECRET") return new NookConfigError(message, "ESECRET");
  if (code === "ETOOLARGE") return new NookConfigError(message, "ETOOLARGE");
  if (code === "EFORBIDDEN") return new NookConfigError(message, "EFORBIDDEN");
  return new NookConfigError(message, "EINVAL");
}

function publicVaultStatus(status: VaultStatus): VaultAgentStatus {
  return {
    available: Boolean(status.available),
    backend: String(status.backend || "custom"),
    count: Number(status.count) || 0,
    envEnabledCount: Number(status.envEnabledCount) || 0,
    maxSecrets: Number(status.maxSecrets) || 0,
  };
}

export class NookConfigService {
  private readonly options: NookConfigServiceOptions;

  constructor(options: NookConfigServiceOptions) {
    this.options = options;
  }

  /**
   * Return a service view bound to the profile/agentDir captured when a bridged
   * request started, so an active-profile switch during an awaited body read or
   * provider write can never retarget the mutation to another profile.
   */
  withContext(context?: NookConfigContext): NookConfigService {
    if (!context || (!context.agentDir && !context.profileId)) return this;
    const base = this;
    const capturedProfileId = context.profileId;
    const capturedAgentDir = context.agentDir ? path.resolve(context.agentDir) : undefined;
    return new NookConfigService({
      ...this.options,
      getAgentDir: () => (capturedAgentDir ? capturedAgentDir : base.options.getAgentDir()),
      getActiveProfileId: () => capturedProfileId || base.options.getActiveProfileId?.() || "default",
      getSkillsService: () => {
        const existing = base.options.getSkillsService?.() || null;
        if (!existing) return null;
        if (capturedAgentDir) {
          try {
            const current = path.resolve(String(base.options.getAgentDir() || ""));
            if (current !== capturedAgentDir) return null;
          } catch {
            return null;
          }
        }
        return existing;
      },
    });
  }

  private get agentDir(): string {
    return path.resolve(String(this.options.getAgentDir() || ""));
  }

  private get profileId(): string {
    const id = this.options.getActiveProfileId?.() || "default";
    return String(id || "default");
  }

  private skillsService(): SkillsService {
    const existing = this.options.getSkillsService?.();
    if (existing) return existing;
    return new SkillsService({
      agentDir: this.agentDir,
      builtinSkillsDir: this.options.getBuiltinSkillsDir?.(),
    });
  }

  private requireVault(): SecretsVault {
    let vault: SecretsVault | null = null;
    try {
      vault = this.options.getSecretsVault?.() || null;
    } catch (error) {
      throw mapVaultError(error);
    }
    if (!vault) throw new NookConfigError("Secrets vault is unavailable in this environment", "EVUNAVAILABLE");
    return vault;
  }

  private vaultStatusSnapshot(vault: SecretsVault): VaultAgentStatus {
    try {
      return publicVaultStatus(vault.status());
    } catch (error) {
      throw mapVaultError(error);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Providers                                                         */
  /* ---------------------------------------------------------------- */

  providersList(): ProviderListResult {
    return listProviders({ agentDir: this.agentDir });
  }

  async providersSave(inputUnknown: unknown): Promise<ProviderSaveSummary> {
    const input = assertPlainObject(inputUnknown, "Provider save payload");
    assertAllowedKeys(
      input,
      new Set(["providerId", "name", "mode", "apiKey", "envVar", "baseUrl", "api", "models", "defaultModel", "setDefault"]),
      "Provider save",
    );
    const providerId = typeof input.providerId === "string" ? input.providerId.trim() : "";
    if (!providerId) throw new NookConfigError("providerId is required", "EINVAL");
    const existing = listProviders({ agentDir: this.agentDir }).providers.find((item) => item.id === providerId);
    const mode =
      input.mode === undefined
        ? existing?.envVar || existing?.source === "env"
          ? "env"
          : existing?.local
            ? "local"
            : "api_key"
        : String(input.mode);
    if (!(PROVIDER_MODES as readonly string[]).includes(mode)) {
      throw new NookConfigError(`Provider mode must be one of: ${PROVIDER_MODES.join(", ")}`, "EINVAL");
    }
    const saveInput: ProviderSaveInput = { providerId, mode: mode as ProviderSaveInput["mode"] };
    if (input.name !== undefined) {
      if (typeof input.name !== "string") throw new NookConfigError("Provider name must be a string", "EINVAL");
      saveInput.name = input.name.trim();
    }
    if (input.apiKey !== undefined) {
      if (typeof input.apiKey !== "string") throw new NookConfigError("apiKey must be a string", "EINVAL");
      if (input.apiKey.length > 8192) throw new NookConfigError("apiKey is too long", "EINVAL");
      saveInput.apiKey = input.apiKey.trim();
    }
    if (input.envVar !== undefined) {
      if (typeof input.envVar !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(input.envVar.trim())) {
        throw new NookConfigError("envVar must be a valid environment variable name", "EINVAL");
      }
      saveInput.envVar = input.envVar.trim();
    } else if (mode === "env" && existing?.envVar) {
      saveInput.envVar = existing.envVar;
    }
    if (input.baseUrl !== undefined) {
      if (typeof input.baseUrl !== "string") throw new NookConfigError("baseUrl must be a string", "EINVAL");
      saveInput.baseUrl = input.baseUrl.trim();
    } else if (existing && (existing.kind === "custom" || existing.kind === "local") && existing.baseUrl) {
      // Custom endpoints keep their endpoint when a later save only updates key/model metadata.
      saveInput.baseUrl = existing.baseUrl;
    }
    if (input.api !== undefined) {
      if (typeof input.api !== "string") throw new NookConfigError("api must be a string", "EINVAL");
      saveInput.api = input.api.trim();
    } else if (existing && (existing.kind === "custom" || existing.kind === "local") && existing.api) {
      saveInput.api = existing.api;
    }
    const models = validateProviderModels(input.models);
    if (models !== undefined) saveInput.models = models;
    else if (existing && (existing.kind === "custom" || existing.kind === "local") && existing.models.length > 0) {
      saveInput.models = existing.models.map((model) => ({
        id: model.id,
        ...(model.name ? { name: model.name } : {}),
        ...(model.reasoning ? { reasoning: true } : {}),
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(typeof model.maxTokens === "number" ? { maxTokens: model.maxTokens } : {}),
      }));
    }
    if (input.defaultModel !== undefined) {
      if (typeof input.defaultModel !== "string") throw new NookConfigError("defaultModel must be a string", "EINVAL");
      saveInput.defaultModel = input.defaultModel.trim();
    }
    if (input.setDefault !== undefined) {
      if (typeof input.setDefault !== "boolean") throw new NookConfigError("setDefault must be a boolean", "EINVAL");
      saveInput.setDefault = input.setDefault;
    }

    const result = await saveProviderConfig({ agentDir: this.agentDir }, saveInput);
    const listed = listProviders({ agentDir: this.agentDir });
    const provider = listed.providers.find((item) => item.id === providerId);
    this.options.onProvidersChanged?.(result);
    return {
      ...result,
      ...(provider ? { provider } : {}),
      keyStored: Boolean(provider?.stored),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Permissions                                                       */
  /* ---------------------------------------------------------------- */

  permissionsGet(): PermissionsSummary {
    const snapshot = getPermissionsSnapshot(this.agentDir);
    return { config: snapshot.config, sandbox: snapshot.sandbox, catalog: snapshot.catalog };
  }

  permissionsUpdate(inputUnknown: unknown): PermissionsSummary & { changed: boolean } {
    const input = assertPlainObject(inputUnknown, "Permissions update");
    assertAllowedKeys(input, new Set(["reset", "mode", "tools", "sandbox", "bash"]), "Permissions update");
    if (input.reset !== undefined && typeof input.reset !== "boolean") {
      throw new NookConfigError("reset must be a boolean", "EINVAL");
    }
    if (input.reset === true) {
      if (Object.keys(input).length > 1) {
        throw new NookConfigError("reset cannot be combined with other permission changes", "EINVAL");
      }
      resetPermissionsConfig(this.agentDir);
      const snapshot = getPermissionsSnapshot(this.agentDir);
      this.options.onPermissionsChanged?.(snapshot);
      return { changed: true, config: snapshot.config, sandbox: snapshot.sandbox, catalog: snapshot.catalog };
    }

    const current = loadPermissionsConfig(this.agentDir);
    const next: PermissionsConfig = normalizePermissionsConfig(current);
    let changed = false;

    if (input.mode !== undefined) {
      if (typeof input.mode !== "string" || !(PERMISSION_MODES as string[]).includes(input.mode)) {
        throw new NookConfigError(`Permission mode must be one of: ${PERMISSION_MODES.join(", ")}`, "EINVAL");
      }
      next.mode = input.mode as PermissionMode;
      changed = true;
    }

    if (input.tools !== undefined) {
      if (!isPlainObject(input.tools)) throw new NookConfigError("tools must be an object map of tool name to allow|ask|deny|null", "EINVAL");
      const entries = Object.entries(input.tools);
      if (entries.length > 128) throw new NookConfigError("tools patch supports at most 128 entries", "EINVAL");
      for (const [rawName, rawDecision] of entries) {
        const name = rawName.trim();
        if (!name || FORBIDDEN_KEYS.has(name) || !TOOL_NAME_RE.test(name)) {
          throw new NookConfigError(`Invalid tool name in permissions: ${rawName}`, "EINVAL");
        }
        if (rawDecision === null) {
          if (name in next.tools) {
            delete next.tools[name];
            changed = true;
          }
          continue;
        }
        if (typeof rawDecision !== "string" || !(TOOL_DECISIONS as string[]).includes(rawDecision)) {
          throw new NookConfigError(`Tool rule for "${name}" must be allow, ask, deny or null`, "EINVAL");
        }
        next.tools[name] = rawDecision as ToolDecision;
        changed = true;
      }
    }

    if (input.bash !== undefined) {
      const bash = assertPlainObject(input.bash, "bash permissions patch");
      assertAllowedKeys(bash, new Set(["activePresetIds", "addCustomRules", "removeCustomRuleIds"]), "bash permissions patch");
      const presetIds = new Set((next.bash.presets || []).map((preset) => preset.id));
      if (bash.activePresetIds !== undefined) {
        if (!Array.isArray(bash.activePresetIds)) throw new NookConfigError("activePresetIds must be an array of preset ids", "EINVAL");
        const ids: string[] = [];
        for (const rawId of bash.activePresetIds) {
          if (typeof rawId !== "string" || !presetIds.has(rawId.trim())) {
            throw new NookConfigError(`Unknown bash preset id: ${String(rawId)}`, "EINVAL");
          }
          if (!ids.includes(rawId.trim())) ids.push(rawId.trim());
        }
        next.bash.activePresetIds = ids;
        changed = true;
      }
      if (bash.addCustomRules !== undefined) {
        if (!Array.isArray(bash.addCustomRules)) throw new NookConfigError("addCustomRules must be an array", "EINVAL");
        if (bash.addCustomRules.length > MAX_CUSTOM_RULES) {
          throw new NookConfigError(`addCustomRules supports at most ${MAX_CUSTOM_RULES} entries`, "EINVAL");
        }
        const existingIds = new Set((next.bash.customRules || []).map((rule) => rule.id));
        if (existingIds.size + bash.addCustomRules.length > MAX_CUSTOM_RULES) {
          throw new NookConfigError(`Bash custom rules are limited to ${MAX_CUSTOM_RULES} entries`, "EINVAL");
        }
        const rules = bash.addCustomRules.map((rawRule: unknown, index: number) => normalizeBashRule(rawRule, index, existingIds));
        next.bash.customRules = [...(next.bash.customRules || []), ...rules];
        changed = true;
      }
      if (bash.removeCustomRuleIds !== undefined) {
        if (!Array.isArray(bash.removeCustomRuleIds)) throw new NookConfigError("removeCustomRuleIds must be an array", "EINVAL");
        const wanted = new Set<string>();
        for (const rawId of bash.removeCustomRuleIds) {
          if (typeof rawId !== "string" || !rawId.trim()) throw new NookConfigError("removeCustomRuleIds entries must be non-empty strings", "EINVAL");
          wanted.add(rawId.trim());
        }
        const beforeRules = next.bash.customRules || [];
        const afterRules = beforeRules.filter((rule) => !wanted.has(rule.id));
        if (afterRules.length === beforeRules.length) {
          throw new NookConfigError(`Custom bash rule not found: ${[...wanted].join(", ")}`, "ENOENT");
        }
        next.bash.customRules = afterRules;
        changed = true;
      }
    }

    if (input.sandbox !== undefined) {
      const sandbox = assertPlainObject(input.sandbox, "sandbox permissions patch");
      assertAllowedKeys(sandbox, new Set(["mode", "network", "failClosed", "extraWritablePaths"]), "sandbox permissions patch");
      if (sandbox.mode !== undefined) {
        if (typeof sandbox.mode !== "string" || !(SANDBOX_MODES as string[]).includes(sandbox.mode)) {
          throw new NookConfigError(`Sandbox mode must be one of: ${SANDBOX_MODES.join(", ")}`, "EINVAL");
        }
        next.sandbox.mode = sandbox.mode as SandboxMode;
        changed = true;
      }
      if (sandbox.network !== undefined) {
        if (typeof sandbox.network !== "string" || !(SANDBOX_NETWORKS as string[]).includes(sandbox.network)) {
          throw new NookConfigError(`Sandbox network must be one of: ${SANDBOX_NETWORKS.join(", ")}`, "EINVAL");
        }
        next.sandbox.network = sandbox.network as SandboxNetwork;
        changed = true;
      }
      if (sandbox.failClosed !== undefined) {
        if (typeof sandbox.failClosed !== "boolean") throw new NookConfigError("Sandbox failClosed must be a boolean", "EINVAL");
        next.sandbox.failClosed = sandbox.failClosed;
        changed = true;
      }
      if (sandbox.extraWritablePaths !== undefined) {
        if (!Array.isArray(sandbox.extraWritablePaths)) {
          throw new NookConfigError("extraWritablePaths must be an array of absolute paths", "EINVAL");
        }
        if (sandbox.extraWritablePaths.length > MAX_EXTRA_WRITABLE_PATHS) {
          throw new NookConfigError(`extraWritablePaths supports at most ${MAX_EXTRA_WRITABLE_PATHS} entries`, "EINVAL");
        }
        const paths: string[] = [];
        for (const rawPath of sandbox.extraWritablePaths) {
          if (typeof rawPath !== "string") throw new NookConfigError("extraWritablePaths entries must be strings", "EINVAL");
          const trimmed = rawPath.trim();
          if (!trimmed || trimmed.includes("\0") || trimmed.length > 512 || !path.isAbsolute(trimmed)) {
            throw new NookConfigError("extraWritablePaths entries must be absolute filesystem paths", "EINVAL");
          }
          if (trimmed.split(/[\\/]+/).includes("..")) {
            throw new NookConfigError("extraWritablePaths entries must not contain parent segments", "EINVAL");
          }
          const normalized = path.normalize(trimmed);
          if (!paths.includes(normalized)) paths.push(normalized);
        }
        next.sandbox.extraWritablePaths = paths;
        changed = true;
      }
    }

    if (!changed) throw new NookConfigError("No permission changes provided", "EINVAL");

    const config = savePermissionsConfig(next, this.agentDir);
    const snapshot = getPermissionsSnapshot(this.agentDir);
    this.options.onPermissionsChanged?.(snapshot);
    return { changed: true, config, sandbox: snapshot.sandbox, catalog: snapshot.catalog };
  }

  /* ---------------------------------------------------------------- */
  /* Settings (whitelisted)                                            */
  /* ---------------------------------------------------------------- */

  settingsGet(): SettingsSummary {
    const agentDir = this.agentDir;
    return {
      profileId: this.profileId,
      pi: getPiSettings(agentDir),
      ui: loadUiPrefs(this.profileId),
    };
  }

  settingsUpdate(inputUnknown: unknown): { profileId: string; pi?: PiSettingsSnapshot; ui?: UiPrefs } {
    const input = assertPlainObject(inputUnknown, "Settings update");
    assertAllowedKeys(input, new Set(["pi", "ui"]), "Settings update");
    if (input.pi === undefined && input.ui === undefined) {
      throw new NookConfigError("Settings update requires pi and/or ui", "EINVAL");
    }
    if (input.ui !== undefined) {
      if (!isPlainObject(input.ui)) throw new NookConfigError("ui must be a plain object", "EINVAL");
      if ("themeId" in input.ui) {
        throw new NookConfigError(
          "Use the theme tool (or Theme Studio) to change the active theme; ui.themeId is managed by the theme store",
          "EINVAL",
        );
      }
      // Validate the UI patch before mutating Pi settings so combined updates fail closed.
      try {
        parseUiPrefsPatch(input.ui);
      } catch (error) {
        throw new NookConfigError(error instanceof Error ? error.message : String(error), "EINVAL");
      }
    }
    const agentDir = this.agentDir;
    const profileId = this.profileId;
    const result: { profileId: string; pi?: PiSettingsSnapshot; ui?: UiPrefs } = { profileId };
    if (input.pi !== undefined) {
      const providers = listProviders({ agentDir }).providers;
      const providerIds = new Set(providers.map((provider) => provider.id));
      const modelCatalog = new Map(providers.map((provider) => [provider.id, provider.models.map((model) => model.id)]));
      const snapshot = applyPiSettings(agentDir, input.pi, {
        validateProvider: (provider) => providerIds.has(provider),
        validateModel: (provider, model) => {
          const known = modelCatalog.get(provider) || [];
          return known.length === 0 || known.includes(model);
        },
      });
      result.pi = snapshot;
      this.options.onPiSettingsChanged?.(snapshot);
    }
    if (input.ui !== undefined) {
      const ui = updateUiPrefs(profileId, input.ui);
      result.ui = ui;
      if (isPlainObject(input.ui) && "uiLanguage" in input.ui) {
        this.options.broadcast?.("i18n:changed", { uiLanguage: ui.uiLanguage });
      }
    }
    return result;
  }

  /* ---------------------------------------------------------------- */
  /* Skills                                                            */
  /* ---------------------------------------------------------------- */

  private publicState(workspace: string): SkillsState {
    const state = this.skillsService().listSkills(workspace);
    return {
      ...state,
      skills: state.skills.map((skill) => ({
        ...skill,
        warnings: [...skill.warnings],
        errors: [...skill.errors],
      })),
    };
  }

  skillsList(workspaceInput: unknown): SkillsState {
    const workspace = normalizeWorkspace(workspaceInput);
    return this.publicState(workspace);
  }

  skillsCreate(workspaceInput: unknown, inputUnknown: unknown): SkillCreateResult {
    const workspace = normalizeWorkspace(workspaceInput);
    const input = assertPlainObject(inputUnknown, "Skill create payload");
    assertAllowedKeys(input, new Set(["scope", "name", "description", "body", "overwrite"]), "Skill create");
    const scope = input.scope === undefined ? "user" : String(input.scope);
    if (scope !== "user" && scope !== "project") {
      throw new NookConfigError('Skill scope must be "user" or "project"', "EINVAL");
    }
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 64 || !SKILL_NAME_RE.test(name)) {
      throw new NookConfigError(
        "Skill name must be lowercase letters, digits and single hyphens (max 64 chars, e.g. my-skill)",
        "EINVAL",
      );
    }
    const description = normalizeDescription(input.description);
    const body = normalizeSkillBody(input.body);
    if (input.overwrite !== undefined && typeof input.overwrite !== "boolean") {
      throw new NookConfigError("overwrite must be a boolean", "EINVAL");
    }
    const overwrite = input.overwrite === true;
    if (scope === "project" && !isCwdTrusted(this.agentDir, workspace)) {
      throw new NookConfigError(
        "Project is not trusted: trust this workspace before creating project-scoped skills",
        "EFORBIDDEN",
      );
    }
    const service = this.skillsService();
    const state = service.listSkills(workspace);
    const shadowed = state.skills.find((skill) => skill.source === "builtin" && skill.alwaysOn && skill.name === name);
    if (shadowed) {
      throw new NookConfigError(
        `Skill name "${name}" is reserved by an always-on built-in Nook skill; choose a different name`,
        "ECONFLICT",
      );
    }
    const root = scope === "user" ? path.join(this.agentDir, "skills") : path.join(workspace, ".pi", "skills");
    try {
      mkdirSync(root, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw new NookConfigError(`Cannot create skills root: ${error instanceof Error ? error.message : String(error)}`, "EINVAL");
    }
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(root);
    } catch {
      throw new NookConfigError("Cannot resolve skills root", "EINVAL");
    }
    const targetDir = path.join(canonicalRoot, name);
    if (!isInside(canonicalRoot, targetDir) || targetDir === canonicalRoot) {
      throw new NookConfigError("Skill path escapes the skills root", "EFORBIDDEN");
    }
    let existed = false;
    if (existsSync(targetDir)) {
      let dirStat;
      try {
        dirStat = lstatSync(targetDir);
      } catch {
        throw new NookConfigError("Cannot inspect existing skill path", "EINVAL");
      }
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new NookConfigError("Skill target exists and is not a plain directory", "ECONFLICT");
      }
      let canonicalTarget: string;
      try {
        canonicalTarget = realpathSync(targetDir);
      } catch {
        throw new NookConfigError("Cannot resolve existing skill directory", "EINVAL");
      }
      if (!isInside(canonicalRoot, canonicalTarget)) {
        throw new NookConfigError("Skill path escapes the skills root", "EFORBIDDEN");
      }
      const existingFile = path.join(canonicalTarget, "SKILL.md");
      if (existsSync(existingFile)) {
        existed = true;
        if (!overwrite) {
          throw new NookConfigError(`Skill already exists: ${name} (pass overwrite: true to update it)`, "ECONFLICT");
        }
        try {
          const fileStat = lstatSync(existingFile);
          if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
            throw new NookConfigError("Existing skill file is not a regular file", "EFORBIDDEN");
          }
        } catch (error) {
          if (error instanceof NookConfigError) throw error;
          throw new NookConfigError("Cannot inspect existing skill file", "EINVAL");
        }
      }
    } else {
      // New skill directory; created below.
    }
    try {
      mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw new NookConfigError(`Cannot create skill directory: ${error instanceof Error ? error.message : String(error)}`, "EINVAL");
    }
    const file = path.join(targetDir, "SKILL.md");
    const content = buildSkillFile(name, description, body);
    try {
      writeTextAtomic(file, content, { mode: 0o600, dirMode: 0o700 });
    } catch (error) {
      throw new NookConfigError(`Cannot write skill file: ${error instanceof Error ? error.message : String(error)}`, "EINVAL");
    }
    const nextState = service.listSkills(workspace);
    this.options.onSkillsChanged?.(nextState);
    return { scope, name, path: file, created: !existed, overwritten: existed };
  }

  skillsToggle(workspaceInput: unknown, inputUnknown: unknown): SkillToggleResult {
    const workspace = normalizeWorkspace(workspaceInput);
    const input = assertPlainObject(inputUnknown, "Skill toggle payload");
    assertAllowedKeys(input, new Set(["path", "enabled"]), "Skill toggle");
    const skillPath = typeof input.path === "string" ? input.path.trim() : "";
    if (!skillPath) throw new NookConfigError("path is required", "EINVAL");
    if (typeof input.enabled !== "boolean") throw new NookConfigError("enabled must be a boolean", "EINVAL");
    const service = this.skillsService();
    const result = service.setEnabled(workspace, skillPath, input.enabled);
    if (result.error) {
      const code: NookConfigErrorCode =
        /not found/i.test(result.error) ? "ENOENT" : /always on/i.test(result.error) ? "EFORBIDDEN" : "EINVAL";
      throw new NookConfigError(result.error, code);
    }
    const wanted = path.isAbsolute(skillPath) ? canonicalProjectPath(skillPath) : canonicalProjectPath(path.resolve(workspace, skillPath));
    const skill =
      result.state.skills.find((item) => item.id === wanted || canonicalProjectPath(item.path) === wanted) || null;
    if (result.changed) this.options.onSkillsChanged?.(result.state);
    return { changed: result.changed, skill, sources: result.state.sources, errors: result.state.errors };
  }

  skillsRemove(workspaceInput: unknown, inputUnknown: unknown): SkillRemoveResult {
    const workspace = normalizeWorkspace(workspaceInput);
    const input = assertPlainObject(inputUnknown, "Skill remove payload");
    assertAllowedKeys(input, new Set(["path", "confirm"]), "Skill remove");
    const skillPath = typeof input.path === "string" ? input.path.trim() : "";
    if (!skillPath) throw new NookConfigError("path is required", "EINVAL");
    if (input.confirm !== true) {
      throw new NookConfigError(
        "Removing a skill deletes its SKILL.md (and skill directory). Explain the deletion to the user, then re-run with confirm: true.",
        "ECONFIRM",
      );
    }
    const service = this.skillsService();
    const state = service.listSkills(workspace);
    const wanted = path.isAbsolute(skillPath)
      ? canonicalProjectPath(skillPath)
      : canonicalProjectPath(path.resolve(workspace, skillPath));
    const entry = state.skills.find((skill) => skill.id === wanted || canonicalProjectPath(skill.path) === wanted);
    if (!entry) throw new NookConfigError("Skill not found in the active scan", "ENOENT");
    if (entry.alwaysOn) throw new NookConfigError("Built-in customization skills are always on and cannot be removed", "EFORBIDDEN");
    if (entry.source !== "user" && entry.source !== "project") {
      throw new NookConfigError(
        `Skills from source "${entry.source}" are read-only here; only user and project .pi/skills entries can be removed`,
        "EFORBIDDEN",
      );
    }
    if (entry.source === "project" && !isCwdTrusted(this.agentDir, workspace)) {
      throw new NookConfigError("Project is not trusted; project skills cannot be removed", "EFORBIDDEN");
    }
    const root =
      entry.source === "user" ? path.join(this.agentDir, "skills") : path.join(workspace, ".pi", "skills");
    if (!existsSync(root)) throw new NookConfigError("Skills root does not exist", "ENOENT");
    const canonicalRoot = realpathSync(root);
    let canonicalEntry: string;
    try {
      canonicalEntry = realpathSync(entry.path);
    } catch {
      throw new NookConfigError("Cannot resolve skill path", "ENOENT");
    }
    if (!isInside(canonicalRoot, canonicalEntry) || canonicalEntry === canonicalRoot) {
      throw new NookConfigError("Skill path escapes the managed skills root", "EFORBIDDEN");
    }
    if (path.basename(entry.path) === "SKILL.md") {
      const rawDir = path.dirname(entry.path);
      let dirStat;
      try {
        dirStat = lstatSync(rawDir);
      } catch {
        throw new NookConfigError("Cannot inspect skill directory", "ENOENT");
      }
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new NookConfigError("Skill directory is not a plain directory", "EFORBIDDEN");
      }
      if (!isInside(canonicalRoot, realpathSync(rawDir)) || realpathSync(rawDir) === canonicalRoot) {
        throw new NookConfigError("Skill directory escapes the managed skills root", "EFORBIDDEN");
      }
      try {
        rmSync(rawDir, { recursive: true, force: false });
      } catch (error) {
        throw new NookConfigError(`Cannot remove skill directory: ${error instanceof Error ? error.message : String(error)}`, "EINVAL");
      }
    } else {
      let fileStat;
      try {
        fileStat = lstatSync(entry.path);
      } catch {
        throw new NookConfigError("Cannot inspect skill file", "ENOENT");
      }
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
        throw new NookConfigError("Skill file is not a regular file", "EFORBIDDEN");
      }
      try {
        rmSync(entry.path, { force: false });
      } catch (error) {
        throw new NookConfigError(`Cannot remove skill file: ${error instanceof Error ? error.message : String(error)}`, "EINVAL");
      }
    }
    service.clearCache();
    const nextState = service.listSkills(workspace);
    this.options.onSkillsChanged?.(nextState);
    return { removed: true, path: entry.path, name: entry.name, scope: entry.source as "user" | "project" };
  }

  /* ---------------------------------------------------------------- */
  /* Secrets Vault (write-only; metadata only, no value reveal)        */
  /* ---------------------------------------------------------------- */

  vaultStatus(): VaultAgentStatus {
    const vault = this.requireVault();
    return this.vaultStatusSnapshot(vault);
  }

  vaultList(): VaultListResult {
    const vault = this.requireVault();
    try {
      const secrets = vault.list();
      return { status: this.vaultStatusSnapshot(vault), secrets };
    } catch (error) {
      throw mapVaultError(error);
    }
  }

  vaultSet(inputUnknown: unknown): VaultSetResult {
    const input = assertPlainObject(inputUnknown, "Vault secret payload");
    assertAllowedKeys(input, new Set(["id", "name", "value", "description", "category", "env"]), "Vault secret payload");
    if (input.env === true) {
      throw new NookConfigError(
        "Env injection (env:true) is a sensitive setting managed from Settings → Secrets & Vault; the agent cannot enable it.",
        "EFORBIDDEN",
      );
    }
    const hasId = typeof input.id === "string" && input.id.trim().length > 0;
    if (!hasId) {
      if (input.name === undefined) throw new NookConfigError("vaultName is required to create a secret", "EINVAL");
      if (input.value === undefined || input.value === null || input.value === "") {
        throw new NookConfigError("vaultSecret is required to create a secret", "EINVAL");
      }
    } else if (Object.keys(input).length === 1) {
      throw new NookConfigError("vault.set with vaultId requires at least one field to update", "EINVAL");
    }
    const vault = this.requireVault();
    try {
      const secret = vault.setSecret(input);
      const status = this.vaultStatusSnapshot(vault);
      this.options.broadcast?.("vault:changed", { reason: "set", id: secret.id });
      return { secret, status };
    } catch (error) {
      throw mapVaultError(error);
    }
  }

  vaultDelete(inputUnknown: unknown): VaultDeleteResult {
    const input = assertPlainObject(inputUnknown, "Vault delete payload");
    assertAllowedKeys(input, new Set(["id", "confirm"]), "Vault delete payload");
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!id) throw new NookConfigError("vaultId is required", "EINVAL");
    if (input.confirm !== true) {
      throw new NookConfigError(
        "vault.delete permanently deletes a stored secret. Explain the deletion to the user and re-run with confirm: true after they agree.",
        "ECONFIRM",
      );
    }
    const vault = this.requireVault();
    try {
      const result = vault.deleteSecret(id);
      if (!result.deleted) throw new NookConfigError("Secret not found", "ENOENT");
      const status = this.vaultStatusSnapshot(vault);
      this.options.broadcast?.("vault:changed", { reason: "delete", id: result.id });
      return { deleted: true, id: result.id, status };
    } catch (error) {
      throw mapVaultError(error);
    }
  }
}
