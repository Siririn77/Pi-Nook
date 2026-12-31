/**
 * Local plugins: strict manifest schema + pure helpers shared by main and renderer.
 *
 * Plugins are stored under `<config>/pi-nook/plugins/<id>/plugin.json` with
 * optional data-only skills (Markdown files) and prompt commands, plus an
 * optional Pi extension entry file. Skills and prompt commands are data-only;
 * an extension entry executes local code inside the Pi runtime (NOT
 * OS-sandboxed), so enabling a code plugin requires explicit confirmation.
 *
 * This module is pure data/validation: no Node or Electron imports.
 */

export const PLUGIN_SCHEMA_VERSION = 1;
export const MAX_PLUGINS = 32;
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const PLUGIN_COMMAND_NAME_RE = /^[a-z][a-z0-9-]{0,30}$/;
export const MAX_PLUGIN_NAME = 60;
export const MAX_PLUGIN_VERSION = 20;
export const DEFAULT_PLUGIN_VERSION = "1.0.0";
export const MAX_PLUGIN_DESCRIPTION = 400;
export const MAX_PLUGIN_AUTHOR = 80;
export const MAX_PLUGIN_TAGS = 12;
export const MAX_PLUGIN_TAG_LENGTH = 24;
export const MAX_PLUGIN_SKILLS = 24;
export const MAX_PLUGIN_COMMANDS = 32;
export const MAX_PLUGIN_COMMAND_DESCRIPTION = 160;
export const MAX_PLUGIN_COMMAND_PROMPT = 4000;
export const MAX_PLUGIN_REL_PATH = 160;
export const MAX_PLUGIN_MANIFEST_BYTES = 64 * 1024;
export const MAX_PLUGIN_SKILL_BYTES = 128 * 1024;
export const MAX_PLUGIN_ENTRY_BYTES = 256 * 1024;
export const MAX_PLUGIN_TOTAL_BYTES = 1024 * 1024;

export const PLUGIN_SKILL_EXTENSIONS = [".md"] as const;
export const PLUGIN_ENTRY_EXTENSIONS = [".ts", ".mjs", ".js"] as const;

export const PLUGIN_MANIFEST_KEYS = [
  "schema",
  "id",
  "name",
  "version",
  "description",
  "author",
  "tags",
  "skills",
  "commands",
  "entry",
] as const;

export const PLUGIN_WARNING_TEXT =
  "This plugin contains an extension entry that runs local code inside the Pi runtime. Extension code is NOT OS-sandboxed and can read files, run commands and access the network with Pi Nook's permissions. Enable it only if you trust this plugin and understand what its code does.";

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

export interface PluginCommand {
  name: string;
  description: string;
  prompt: string;
}

export interface PluginManifest {
  schema: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  tags?: string[];
  skills?: string[];
  commands?: PluginCommand[];
  entry?: string;
}

export type PluginFiles = Record<string, string>;

export interface PluginPack extends PluginManifest {
  files: PluginFiles;
}

export interface PluginRecord extends PluginManifest {
  enabled: boolean;
  runsCode: boolean;
  hasEntry: boolean;
  warning?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface PluginListResult {
  plugins: PluginRecord[];
  enabled: string[];
  maxPlugins: number;
}

export interface PluginGetResult {
  plugin: PluginRecord;
  files: PluginFiles;
}

export interface PluginSaveInput {
  schema?: 1;
  id?: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  tags?: string[];
  skills?: string[];
  commands?: PluginCommand[];
  entry?: string;
  files?: PluginFiles;
  confirmExtension?: boolean;
}

export interface PluginSaveResult extends PluginListResult {
  plugin: PluginRecord;
  created: boolean;
  restartRequired: boolean;
  warning?: string;
}

export interface PluginDeleteResult extends PluginListResult {
  deleted: boolean;
  restartRequired: boolean;
}

export interface PluginSetEnabledInput {
  id: string;
  enabled: boolean;
  confirmExtension?: boolean;
}

export interface PluginSetEnabledResult extends PluginListResult {
  plugin: PluginRecord;
  restartRequired: boolean;
  warning?: string;
}

export interface PluginImportPayload {
  json?: string;
  data?: unknown;
  overwrite?: boolean;
}

export interface PluginImportSkip {
  id?: string;
  name?: string;
  reason: string;
}

export interface PluginImportResult extends PluginListResult {
  imported: PluginRecord[];
  skipped: PluginImportSkip[];
  restartRequired: boolean;
}

export interface PluginExportPayload {
  ids?: string[];
}

export interface PluginExportResult {
  json: string;
  count: number;
}

export interface PluginTemplateBuild {
  manifest: PluginManifest;
  files: PluginFiles;
}

export interface PluginTemplateDefinition {
  id: string;
  name: string;
  description: string;
  runsCode: boolean;
  warning?: string;
  create: (options?: { name?: string; id?: string }) => PluginTemplateBuild;
}

export interface PluginTemplate extends PluginTemplateBuild {
  id: string;
  name: string;
  description: string;
  runsCode: boolean;
  warning?: string;
}

export interface PluginTemplateListResult {
  templates: PluginTemplate[];
}

export interface PluginRuntimePromptTemplate {
  /** Namespaced prompt-template command name (filename without `.md`). */
  name: string;
  description: string;
  prompt: string;
  path: string;
}

export interface PluginRuntimeLoadout {
  skills: string[];
  promptTemplates: PluginRuntimePromptTemplate[];
  extensions: string[];
  pluginIds: string[];
  warnings: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(String(value ?? "")).length;
}

export function isValidPluginId(value: unknown): value is string {
  return typeof value === "string" && PLUGIN_ID_RE.test(value);
}

export function pluginIdSlug(name: string): string {
  const slug = String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_PLUGIN_NAME);
  if (!slug || !/^[a-z0-9]/.test(slug)) return "plugin";
  return slug.slice(0, 40);
}

export function pluginIdFromName(name: string, existingIds: Iterable<string> = []): string {
  const used = new Set(Array.from(existingIds || [], (id) => String(id)));
  const base = pluginIdSlug(name);
  if (!used.has(base)) return base;
  let index = 2;
  while (index < 10_000) {
    const suffix = `-${index}`;
    const stem = base.slice(0, Math.max(0, 40 - suffix.length)).replace(/-+$/g, "") || "plugin";
    const candidate = `${stem.slice(0, Math.max(0, 40 - suffix.length))}${suffix}`;
    if (!used.has(candidate)) return candidate;
    index += 1;
  }
  const fallbackSuffix = `-${index}`;
  return `${"plugin".slice(0, Math.max(0, 40 - fallbackSuffix.length))}${fallbackSuffix}`;
}

export function hasControlChars(value: string): boolean {
  return CONTROL_CHARS_RE.test(value);
}

export function isSafePluginRelPath(value: unknown, extensions: readonly string[]): boolean {
  if (typeof value !== "string") return false;
  const rel = value;
  if (!rel || rel.length > MAX_PLUGIN_REL_PATH) return false;
  if (rel !== rel.trim()) return false;
  if (rel.includes("\\") || rel.includes("\0") || hasControlChars(rel)) return false;
  if (rel.startsWith("/") || rel.startsWith("~") || /^[a-zA-Z]:/.test(rel)) return false;
  if (rel.includes("//")) return false;
  const segments = rel.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  const base = segments[segments.length - 1];
  if (!base || base.startsWith(".")) return false;
  if (!extensions.some((ext) => base.endsWith(ext))) return false;
  return true;
}

export function isSafePluginSkillPath(value: unknown): boolean {
  return isSafePluginRelPath(value, PLUGIN_SKILL_EXTENSIONS);
}

export function isSafePluginEntryPath(value: unknown): boolean {
  return isSafePluginRelPath(value, PLUGIN_ENTRY_EXTENSIONS);
}

export interface NormalizePluginOptions {
  /** Allow generated ids to be assigned later (save/import when id is omitted). */
  allowMissingId?: boolean;
}

export interface ManifestValidationResult {
  manifest?: PluginManifest;
  error?: string;
}

function fail(error: string): ManifestValidationResult {
  return { error };
}

function normalizeOptionalText(raw: unknown, label: string, max: number): { value?: string; error?: string } {
  if (raw === undefined || raw === null || raw === "") return {};
  if (typeof raw !== "string") return { error: `${label} must be a string` };
  const value = raw.trim();
  if (hasControlChars(value)) return { error: `${label} must not contain control characters` };
  if (value.length > max) return { error: `${label} must be at most ${max} characters` };
  return { value: value || undefined };
}

export function validatePluginManifest(raw: unknown, options: NormalizePluginOptions = {}): ManifestValidationResult {
  if (!isPlainObject(raw)) return fail("manifest must be an object");
  const allowed = new Set<string>(PLUGIN_MANIFEST_KEYS);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return fail(`unsupported field "${key}"`);
  }
  if (raw.schema !== undefined && raw.schema !== null && raw.schema !== PLUGIN_SCHEMA_VERSION) {
    return fail(`unsupported schema ${String(raw.schema)} (expected ${PLUGIN_SCHEMA_VERSION})`);
  }
  let id = "";
  if (raw.id === undefined && options.allowMissingId) {
    id = "";
  } else if (typeof raw.id === "string" && raw.id.trim()) {
    id = raw.id.trim();
    if (!isValidPluginId(id)) {
      return fail(`invalid id "${id}" (use 1-40 lowercase letters, digits and hyphens, starting with a letter or digit)`);
    }
  } else {
    return fail("id must be a non-empty string");
  }

  if (typeof raw.name !== "string") return fail("name is required");
  const name = raw.name.trim();
  if (name.length < 1 || name.length > MAX_PLUGIN_NAME) {
    return fail(`name must be 1-${MAX_PLUGIN_NAME} characters`);
  }
  if (hasControlChars(name)) return fail("name must not contain control characters");

  let version = DEFAULT_PLUGIN_VERSION;
  if (raw.version !== undefined && raw.version !== null) {
    if (typeof raw.version !== "string") return fail("version must be a string");
    version = raw.version.trim();
    if (!version || version.length > MAX_PLUGIN_VERSION) {
      return fail(`version must be 1-${MAX_PLUGIN_VERSION} characters`);
    }
    if (hasControlChars(version)) return fail("version must not contain control characters");
  }

  let description = "";
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string") return fail("description must be a string");
    description = raw.description.trim();
    if (description.length > MAX_PLUGIN_DESCRIPTION) {
      return fail(`description must be at most ${MAX_PLUGIN_DESCRIPTION} characters`);
    }
    if (hasControlChars(description)) return fail("description must not contain control characters");
  }

  const authorRes = normalizeOptionalText(raw.author, "author", MAX_PLUGIN_AUTHOR);
  if (authorRes.error) return fail(authorRes.error);

  let tags: string[] | undefined;
  if (raw.tags !== undefined && raw.tags !== null) {
    if (!Array.isArray(raw.tags)) return fail("tags must be an array of strings");
    if (raw.tags.length > MAX_PLUGIN_TAGS) return fail(`tags must contain at most ${MAX_PLUGIN_TAGS} entries`);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw.tags) {
      if (typeof item !== "string") return fail("tags must be strings");
      const tag = item.trim();
      if (!tag || tag.length > MAX_PLUGIN_TAG_LENGTH) {
        return fail(`each tag must be 1-${MAX_PLUGIN_TAG_LENGTH} characters`);
      }
      if (hasControlChars(tag)) return fail("tags must not contain control characters");
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(tag);
    }
    if (out.length > 0) tags = out;
  }

  let skills: string[] | undefined;
  if (raw.skills !== undefined && raw.skills !== null) {
    if (!Array.isArray(raw.skills)) return fail("skills must be an array of relative .md paths");
    if (raw.skills.length > MAX_PLUGIN_SKILLS) return fail(`skills must contain at most ${MAX_PLUGIN_SKILLS} entries`);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw.skills) {
      if (!isSafePluginSkillPath(item)) {
        return fail(`invalid skill path ${JSON.stringify(item)} (relative .md path, no absolute/.. /backslash, max ${MAX_PLUGIN_REL_PATH} chars)`);
      }
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    if (out.length > 0) skills = out;
  }

  let commands: PluginCommand[] | undefined;
  if (raw.commands !== undefined && raw.commands !== null) {
    if (!Array.isArray(raw.commands)) return fail("commands must be an array");
    if (raw.commands.length > MAX_PLUGIN_COMMANDS) return fail(`commands must contain at most ${MAX_PLUGIN_COMMANDS} entries`);
    const usedNames = new Set<string>();
    const out: PluginCommand[] = [];
    for (const item of raw.commands) {
      if (!isPlainObject(item)) return fail("commands entries must be objects");
      for (const key of Object.keys(item)) {
        if (key !== "name" && key !== "description" && key !== "prompt") {
          return fail(`unsupported command field "${key}"`);
        }
      }
      if (typeof item.name !== "string" || !PLUGIN_COMMAND_NAME_RE.test(item.name)) {
        return fail(
          `invalid command name ${JSON.stringify(item.name)} (1-31 lowercase letters, digits and hyphens, starting with a letter)`,
        );
      }
      if (usedNames.has(item.name)) return fail(`duplicate command name "${item.name}"`);
      usedNames.add(item.name);
      let commandDescription = "";
      if (item.description !== undefined && item.description !== null) {
        if (typeof item.description !== "string") return fail(`command "${item.name}" description must be a string`);
        commandDescription = item.description.trim();
        if (commandDescription.length > MAX_PLUGIN_COMMAND_DESCRIPTION) {
          return fail(`command "${item.name}" description must be at most ${MAX_PLUGIN_COMMAND_DESCRIPTION} characters`);
        }
        if (hasControlChars(commandDescription)) {
          return fail(`command "${item.name}" description must not contain control characters`);
        }
      }
      if (typeof item.prompt !== "string") return fail(`command "${item.name}" prompt is required`);
      const prompt = item.prompt.trim();
      if (!prompt || prompt.length > MAX_PLUGIN_COMMAND_PROMPT) {
        return fail(`command "${item.name}" prompt must be 1-${MAX_PLUGIN_COMMAND_PROMPT} characters`);
      }
      out.push({ name: item.name, description: commandDescription, prompt });
    }
    if (out.length > 0) commands = out;
  }

  let entry: string | undefined;
  if (raw.entry !== undefined && raw.entry !== null && raw.entry !== "") {
    if (typeof raw.entry !== "string" || !isSafePluginEntryPath(raw.entry)) {
      return fail(
        `invalid entry path ${JSON.stringify(raw.entry)} (relative .ts/.mjs/.js path, no absolute/.. /backslash, max ${MAX_PLUGIN_REL_PATH} chars)`,
      );
    }
    entry = raw.entry;
  }

  const manifest: PluginManifest = {
    schema: PLUGIN_SCHEMA_VERSION,
    id,
    name,
    version,
    description,
  };
  if (authorRes.value) manifest.author = authorRes.value;
  if (tags) manifest.tags = tags;
  if (skills) manifest.skills = skills;
  if (commands) manifest.commands = commands;
  if (entry) manifest.entry = entry;

  if (utf8ByteLength(JSON.stringify(manifest)) > MAX_PLUGIN_MANIFEST_BYTES) {
    return fail(`manifest is too large (max ${MAX_PLUGIN_MANIFEST_BYTES} bytes)`);
  }
  return { manifest };
}

export function normalizePluginManifest(raw: unknown, options: NormalizePluginOptions = {}): PluginManifest | null {
  const result = validatePluginManifest(raw, options);
  return result.manifest || null;
}

export interface FilesValidationResult {
  files?: PluginFiles;
  error?: string;
}

export function validatePluginFiles(manifest: PluginManifest, filesInput: unknown): FilesValidationResult {
  if (filesInput !== undefined && filesInput !== null && !isPlainObject(filesInput)) {
    return { error: "files must be an object mapping relative paths to text content" };
  }
  const input = isPlainObject(filesInput) ? filesInput : {};
  const allowedPaths = [...(manifest.skills || []), ...(manifest.entry ? [manifest.entry] : [])];
  const allowed = new Set(allowedPaths);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      return { error: `unsupported plugin file "${key}" (only manifest skills and entry files are allowed)` };
    }
  }
  const out: PluginFiles = {};
  let totalBytes = 0;
  for (const rel of allowedPaths) {
    if (!Object.prototype.hasOwnProperty.call(input, rel)) {
      return { error: `missing file content for "${rel}"` };
    }
    const content = input[rel];
    if (typeof content !== "string") return { error: `file content for "${rel}" must be a string` };
    if (content.includes("\0")) return { error: `file content for "${rel}" must be UTF-8 text` };
    const bytes = utf8ByteLength(content);
    const max = rel === manifest.entry ? MAX_PLUGIN_ENTRY_BYTES : MAX_PLUGIN_SKILL_BYTES;
    if (bytes > max) {
      return { error: `file "${rel}" is too large (max ${max} bytes)` };
    }
    totalBytes += bytes;
    if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
      return { error: `plugin files are too large (max ${MAX_PLUGIN_TOTAL_BYTES} bytes total)` };
    }
    out[rel] = content;
  }
  return { files: out };
}

export function normalizePluginFiles(manifest: PluginManifest, filesInput: unknown): PluginFiles | null {
  const result = validatePluginFiles(manifest, filesInput);
  return result.files || null;
}

export function parsePluginJson(text: unknown, options: NormalizePluginOptions = {}): PluginManifest | null {
  if (typeof text !== "string") return null;
  if (utf8ByteLength(text) > MAX_PLUGIN_MANIFEST_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  return normalizePluginManifest(raw, options);
}

export function pluginHasCode(pack: unknown): boolean {
  if (!isPlainObject(pack)) return false;
  if (typeof pack.entry === "string" && pack.entry.trim()) return true;
  if (isPlainObject(pack.manifest) && typeof pack.manifest.entry === "string" && pack.manifest.entry.trim()) return true;
  return false;
}

export function pluginWarning(pack: unknown): string {
  return pluginHasCode(pack) ? PLUGIN_WARNING_TEXT : "";
}

export function pluginRuntimeArgs(loadout: Partial<PluginRuntimeLoadout> | null | undefined): string[] {
  const args: string[] = [];
  if (!loadout || typeof loadout !== "object") return args;
  if (Array.isArray(loadout.skills)) {
    for (const skill of loadout.skills) {
      if (typeof skill === "string" && skill) args.push("--skill", skill);
    }
  }
  if (Array.isArray(loadout.promptTemplates)) {
    for (const template of loadout.promptTemplates as Array<Partial<PluginRuntimePromptTemplate> | string>) {
      const filePath = typeof template === "string" ? template : template?.path;
      if (typeof filePath === "string" && filePath) args.push("--prompt-template", filePath);
    }
  }
  if (Array.isArray(loadout.extensions)) {
    for (const extension of loadout.extensions) {
      if (typeof extension === "string" && extension) args.push("--extension", extension);
    }
  }
  return args;
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

function templateName(options: { name?: string; id?: string } | undefined, fallback: string): string {
  const raw = typeof options?.name === "string" ? options.name.trim() : "";
  return (raw || fallback).slice(0, MAX_PLUGIN_NAME).trim() || fallback;
}

function templateId(options: { name?: string; id?: string } | undefined, name: string): string {
  const explicit = typeof options?.id === "string" ? options.id.trim() : "";
  return explicit && isValidPluginId(explicit) ? explicit : pluginIdFromName(name);
}

function buildTemplate(
  rawManifest: Record<string, unknown>,
  files: PluginFiles,
  label: string,
): PluginTemplateBuild {
  const manifest = normalizePluginManifest(rawManifest);
  if (!manifest) throw new Error(`Invalid ${label} plugin template`);
  const validated = normalizePluginFiles(manifest, files);
  if (!validated) throw new Error(`Invalid ${label} plugin template files`);
  return { manifest, files: validated };
}

const SKILL_PACK_EXAMPLE = (name: string) =>
  [
    "---",
    `name: ${name}`,
    "description: Example skill shipped by a local Pi Nook plugin. Use when the user asks for this plugin's example workflow.",
    "---",
    "",
    "# Example skill",
    "",
    "Replace this text with the workflow instructions this skill should teach the agent.",
    "Keep skills data-only: they contain instructions and references, not executable extension code.",
    "",
  ].join("\n");

const EXTENSION_TOOL_EXAMPLE = [
  'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
  'import { Type } from "typebox";',
  "",
  "export default function pluginExtension(pi: ExtensionAPI): void {",
  "\tpi.registerTool({",
  '\t\tname: "plugin-hello",',
  '\t\tlabel: "Plugin hello",',
  '\t\tdescription: "Example tool registered by a local Pi Nook plugin extension.",',
  "\t\tparameters: Type.Object({}),",
  "\t\tasync execute() {",
  '\t\t\treturn { content: [{ type: "text" as const, text: "Hello from a local Pi Nook plugin extension." }] };',
  "\t\t},",
  "\t});",
  "}",
  "",
].join("\n");

export const PLUGIN_TEMPLATES: PluginTemplateDefinition[] = [
  {
    id: "empty",
    name: "Empty plugin",
    description: "A minimal local plugin with only manifest metadata.",
    runsCode: false,
    create(options) {
      const name = templateName(options, "My Plugin");
      const id = templateId(options, name);
      return buildTemplate(
        {
          schema: PLUGIN_SCHEMA_VERSION,
          id,
          name,
          version: DEFAULT_PLUGIN_VERSION,
          description: "",
        },
        {},
        "empty",
      );
    },
  },
  {
    id: "skill-pack",
    name: "Skill pack",
    description: "A data-only plugin that ships a Markdown skill.",
    runsCode: false,
    create(options) {
      const name = templateName(options, "Skill Pack");
      const id = templateId(options, name);
      const skillPath = "skills/example.md";
      const skillName = `${id}-example`.slice(0, 64);
      return buildTemplate(
        {
          schema: PLUGIN_SCHEMA_VERSION,
          id,
          name,
          version: DEFAULT_PLUGIN_VERSION,
          description: "Data-only plugin with an example skill.",
          tags: ["skill"],
          skills: [skillPath],
        },
        { [skillPath]: SKILL_PACK_EXAMPLE(skillName) },
        "skill-pack",
      );
    },
  },
  {
    id: "slash-commands",
    name: "Slash commands",
    description: "A data-only plugin that adds prompt templates as slash commands.",
    runsCode: false,
    create(options) {
      const name = templateName(options, "Slash Commands");
      const id = templateId(options, name);
      return buildTemplate(
        {
          schema: PLUGIN_SCHEMA_VERSION,
          id,
          name,
          version: DEFAULT_PLUGIN_VERSION,
          description: "Data-only plugin with example slash commands.",
          tags: ["commands"],
          commands: [
            {
              name: "hello",
              description: "Example slash command from a plugin",
              prompt: "Hello from this Pi Nook plugin. Replace this prompt with your own instructions.",
            },
          ],
        },
        {},
        "slash-commands",
      );
    },
  },
  {
    id: "extension-tool",
    name: "Extension tool",
    description: "A plugin with a Pi extension entry that registers an example tool. Runs local code.",
    runsCode: true,
    warning: PLUGIN_WARNING_TEXT,
    create(options) {
      const name = templateName(options, "Extension Tool");
      const id = templateId(options, name);
      const entry = "index.ts";
      return buildTemplate(
        {
          schema: PLUGIN_SCHEMA_VERSION,
          id,
          name,
          version: DEFAULT_PLUGIN_VERSION,
          description: "Plugin extension entry that registers an example tool.",
          tags: ["extension"],
          entry,
        },
        { [entry]: EXTENSION_TOOL_EXAMPLE },
        "extension-tool",
      );
    },
  },
];

export function getPluginTemplate(id: string): PluginTemplateDefinition | null {
  return PLUGIN_TEMPLATES.find((template) => template.id === id) || null;
}

export function buildPluginTemplate(
  id: string,
  options?: { name?: string; id?: string },
): PluginTemplateBuild | null {
  const template = getPluginTemplate(id);
  return template ? template.create(options) : null;
}
