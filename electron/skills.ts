import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { mutatePiSettingsRaw } from "./pi-settings.ts";
import { canonicalProjectPath, isCwdTrusted } from "./project-trust.ts";
import { isPlainRecord, readJsonStore } from "./safe-json-store.ts";

export type SkillSourceKind = "user" | "project" | "package" | "agents" | "settings" | "builtin";

export interface SkillEntry {
  id: string;
  name: string;
  description: string;
  path: string;
  dir: string;
  source: SkillSourceKind;
  sourceLabel: string;
  scope: "user" | "project" | "package" | "builtin";
  enabled: boolean;
  /** Built-in Nook customization skill: always enabled/trusted, cannot be disabled. */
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
  kind: SkillSourceKind;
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

interface ParsedSkillInfo {
  name: string;
  description: string;
  disableModelInvocation: boolean;
  alwaysOn?: boolean;
  license?: string;
  compatibility?: string;
  body: string;
  errors: string[];
  warnings: string[];
}

interface SkillRoot {
  path: string;
  kind: SkillSourceKind;
  label: string;
  scope: "user" | "project" | "package" | "builtin";
  trusted: boolean;
  exists: boolean;
}

interface ParsedSkillFile {
  data?: ParsedSkillInfo;
  skipped?: boolean;
  errors: string[];
}

const SCAN_MAX_FILES = 1000;
const SCAN_MAX_DEPTH = 6;
const SKILL_MAX_BYTES = 512 * 1024;
const SKILL_READ_MAX_CHARS = 200 * 1024;
const FRONTMATTER_MAX_CHARS = 32 * 1024;
const MAX_NAME_CHARS = 64;
const MAX_DESCRIPTION_CHARS = 1024;
const MAX_PACKAGE_SKILL_ROOTS = 100;

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function expandHome(value: string): string {
  if (value === "~") return process.env.HOME || os.homedir();
  if (value.startsWith("~/")) return path.join(process.env.HOME || os.homedir(), value.slice(2));
  return value;
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    return inner.replace(/''/g, "'");
  }
  return trimmed;
}

export function parseFrontmatter(raw: string): { frontmatter: Record<string, any>; body: string; errors: string[] } {
  const text = stripBom(raw);
  const errors: string[] = [];
  if (!text.startsWith("---")) {
    return { frontmatter: {}, body: text, errors };
  }
  const firstLineEnd = text.indexOf("\n");
  if (firstLineEnd < 0 || text.slice(0, firstLineEnd).trim() !== "---") {
    return { frontmatter: {}, body: text, errors };
  }
  const rest = text.slice(firstLineEnd + 1);
  const lines = rest.split(/\r?\n/);
  let endIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      endIndex = i;
      break;
    }
  }
  if (endIndex < 0) {
    errors.push("Frontmatter is missing the closing --- delimiter");
    return { frontmatter: {}, body: text, errors };
  }
  const frontmatterText = lines.slice(0, endIndex).join("\n");
  if (frontmatterText.length > FRONTMATTER_MAX_CHARS) {
    errors.push(`Frontmatter exceeds ${FRONTMATTER_MAX_CHARS} characters`);
  }
  const frontmatter: Record<string, any> = {};
  let index = 0;
  while (index < endIndex) {
    const line = lines[index];
    if (!line.trim() || line.trim().startsWith("#")) {
      index += 1;
      continue;
    }
    const match = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(line);
    if (!match) {
      // Nested metadata maps are ignored, not fatal.
      if (/^\s+/.test(line)) {
        index += 1;
        continue;
      }
      errors.push(`Invalid frontmatter line: ${line.slice(0, 80)}`);
      index += 1;
      continue;
    }
    const key = match[1];
    const rawValue = (match[2] ?? "").trim();
    if (rawValue === "|" || rawValue === ">" || rawValue === "|-" || rawValue === ">-") {
      const folded = rawValue.startsWith(">");
      const collected: string[] = [];
      index += 1;
      while (index < endIndex && (/^\s+/.test(lines[index]) || lines[index].trim() === "")) {
        collected.push(lines[index].replace(/^\s{1,4}/, ""));
        index += 1;
      }
      while (collected.length > 0 && collected[collected.length - 1] === "") collected.pop();
      frontmatter[key] = folded ? collected.join(" ").trim() : collected.join("\n");
      continue;
    }
    if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
      frontmatter[key] = rawValue
        .slice(1, -1)
        .split(",")
        .map((item) => unquote(item))
        .filter((item) => item !== "");
    } else if (rawValue === "true") {
      frontmatter[key] = true;
    } else if (rawValue === "false") {
      frontmatter[key] = false;
    } else if (rawValue === "null" || rawValue === "~") {
      frontmatter[key] = null;
    } else {
      frontmatter[key] = unquote(rawValue);
    }
    index += 1;
  }
  const body = lines.slice(endIndex + 1).join("\n");
  return { frontmatter, body, errors };
}

function validateSkillName(name: string): string[] {
  const errors: string[] = [];
  if (!name) errors.push("name is required");
  if (name.length > MAX_NAME_CHARS) errors.push(`name exceeds ${MAX_NAME_CHARS} characters (${name.length})`);
  if (!/^[a-z0-9-]+$/.test(name)) errors.push("name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)");
  if (name.startsWith("-") || name.endsWith("-")) errors.push("name must not start or end with a hyphen");
  if (name.includes("--")) errors.push("name must not contain consecutive hyphens");
  return errors;
}

function parseSkillContent(raw: string, file: string): ParsedSkillFile {
  const isDeclared = path.basename(file) === "SKILL.md";
  const { frontmatter, body, errors } = parseFrontmatter(raw);
  if (errors.length > 0) {
    return { errors, data: { name: path.basename(path.dirname(file)), description: "", disableModelInvocation: false, body: "", errors: [...errors], warnings: [] } };
  }
  const description = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
  if (!description) {
    if (!isDeclared) return { skipped: true, errors: [] };
    return {
      errors: ["description is required"],
      data: {
        name: typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name.trim() : path.basename(path.dirname(file)),
        description: "",
        disableModelInvocation: frontmatter["disable-model-invocation"] === true,
        body,
        errors: ["description is required"],
        warnings: [],
      },
    };
  }
  const declaredName = typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name.trim() : undefined;
  const name = declaredName || path.basename(path.dirname(file));
  const warnings: string[] = [];
  warnings.push(...validateSkillName(name));
  if (description.length > MAX_DESCRIPTION_CHARS) {
    warnings.push(`description exceeds ${MAX_DESCRIPTION_CHARS} characters (${description.length})`);
  }
  const data: ParsedSkillInfo = {
    name,
    description,
    disableModelInvocation: frontmatter["disable-model-invocation"] === true,
    ...(frontmatter["always-on"] === true ? { alwaysOn: true } : {}),
    ...(typeof frontmatter.license === "string" ? { license: frontmatter.license } : {}),
    ...(typeof frontmatter.compatibility === "string" ? { compatibility: frontmatter.compatibility } : {}),
    body,
    errors: [],
    warnings,
  };
  return { data, errors: [] };
}

function normalizePackageName(spec: string): string {
  let value = spec.trim();
  if (value.startsWith("npm:")) value = value.slice(4);
  const at = value.startsWith("@") ? value.indexOf("@", 1) : value.indexOf("@");
  if (at > 0) value = value.slice(0, at);
  return value;
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  let source = "";
  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i];
    if (char === "*") {
      if (normalized[i + 1] === "*") {
        source += ".*";
        i += 1;
      } else source += "[^/]*";
    } else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

function collectFilesRecursive(dir: string, relative = "", depth = 0, out: string[] = []): string[] {
  if (depth > 4 || out.length > 500) return out;
  let entries: any[] = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) collectFilesRecursive(full, rel, depth + 1, out);
    else if (entry.isFile()) out.push(rel);
    else if (entry.isSymbolicLink()) {
      try {
        if (statSync(full).isDirectory()) collectFilesRecursive(full, rel, depth + 1, out);
        else out.push(rel);
      } catch {
        // ignore broken symlink
      }
    }
  }
  return out;
}

function resolvePackageSkillRoots(pkgDir: string, manifest: Record<string, any>, errors: string[]): string[] {
  const roots: string[] = [];
  const pi = isRecord(manifest.pi) ? manifest.pi : {};
  const declared = Array.isArray(pi.skills) ? pi.skills.filter((item: unknown): item is string => typeof item === "string") : null;
  const addRoot = (value: string) => {
    const cleaned = value.trim();
    if (!cleaned || cleaned.startsWith("!") || cleaned.startsWith("-")) return;
    const candidate = path.resolve(pkgDir, cleaned.replace(/^\+/, ""));
    if (!isInside(pkgDir, candidate)) {
      errors.push(`Package skill path escapes package root: ${cleaned}`);
      return;
    }
    if (cleaned.includes("*") || cleaned.includes("?")) {
      let pattern = cleaned.replace(/^\.\//, "");
      const slash = pattern.lastIndexOf("/");
      const base = slash >= 0 ? path.join(pkgDir, pattern.slice(0, slash)) : pkgDir;
      const filePattern = slash >= 0 ? pattern.slice(slash + 1) : pattern;
      if (!isInside(pkgDir, base)) {
        errors.push(`Package skill glob escapes package root: ${cleaned}`);
        return;
      }
      const regex = globToRegExp(filePattern);
      for (const rel of collectFilesRecursive(pkgDir)) {
        const relFromBase = path.relative(base, path.join(pkgDir, rel)).replace(/\\/g, "/");
        if (!relFromBase.startsWith("..") && regex.test(relFromBase.split("/").slice(-1)[0])) {
          const full = path.join(pkgDir, rel);
          if (existsSync(full)) roots.push(full);
          if (roots.length >= MAX_PACKAGE_SKILL_ROOTS) return;
        }
      }
      return;
    }
    if (existsSync(candidate)) roots.push(candidate);
  };
  if (declared) {
    for (const item of declared) {
      addRoot(item);
      if (roots.length >= MAX_PACKAGE_SKILL_ROOTS) break;
    }
  } else {
    const conventional = path.join(pkgDir, "skills");
    if (existsSync(conventional)) roots.push(conventional);
  }
  return [...new Set(roots)];
}

function readSettings(agentDir: string): Record<string, any> {
  const file = path.join(agentDir, "settings.json");
  const result = readJsonStore(file, { maxBytes: 1024 * 1024, validate: isPlainRecord });
  if (result.status !== "ok" || !isPlainRecord(result.raw)) return {};
  return result.raw as Record<string, any>;
}

function excludedPatterns(agentDir: string): string[] {
  const settings = readSettings(agentDir);
  const list = Array.isArray(settings.skills) ? settings.skills : [];
  return list.filter((item: unknown): item is string => typeof item === "string" && (item.startsWith("-") || item.startsWith("!") || item.startsWith("+")));
}

function patternMatchesSkill(pattern: string, file: string, dir: string, baseDir: string): boolean {
  const raw = pattern.startsWith("-") || pattern.startsWith("!") || pattern.startsWith("+") ? pattern.slice(1) : pattern;
  const expanded = expandHome(raw);
  if (pattern.startsWith("-") || pattern.startsWith("+")) {
    const resolved = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(baseDir, expanded);
    let canonical = resolved;
    try {
      canonical = existsSync(resolved) ? realpathSync(resolved) : resolved;
    } catch {
      canonical = resolved;
    }
    // Canonicalize both sides so disabling a symlinked skill (or a symlinked
    // skills root) matches the logical scan path and persists across rescans.
    const canonicalFile = canonicalProjectPath(file);
    const canonicalDir = canonicalProjectPath(dir);
    return (
      canonical === canonicalFile ||
      canonical === canonicalDir ||
      resolved === path.resolve(file) ||
      resolved === path.resolve(dir)
    );
  }
  const regex = globToRegExp(raw);
  const rel = path.relative(baseDir, file).replace(/\\/g, "/");
  const parentRel = path.relative(baseDir, dir).replace(/\\/g, "/");
  return regex.test(rel) || regex.test(path.basename(file)) || regex.test(parentRel) || regex.test(path.basename(dir)) || regex.test(file);
}

function isSkillExcluded(file: string, dir: string, patterns: string[], baseDir: string): boolean {
  let enabled = true;
  for (const pattern of patterns) {
    if (!patternMatchesSkill(pattern, file, dir, baseDir)) continue;
    if (pattern.startsWith("-")) enabled = false;
    else if (pattern.startsWith("!")) enabled = false;
    else if (pattern.startsWith("+")) enabled = true;
  }
  return !enabled;
}

interface CachedParse {
  mtimeMs: number;
  size: number;
  parsed: ParsedSkillFile;
}

const BUILTIN_SKILLS_LABEL = "Nook built-in";

/**
 * Resolve the built-in skill paths that must be passed to the embedded Pi
 * runtime via `--skill`. Always-on customization skills are included even when
 * the user has a negative `-path` pattern in settings.json; toggleable base
 * work skills respect those exclusions so disabling them in Pi Nook also stops
 * Pi from advertising them.
 */
export function builtinRuntimeSkillPaths(options: { builtinDir?: string; agentDir: string }): string[] {
  const root = options.builtinDir && String(options.builtinDir).trim() ? path.resolve(options.builtinDir) : "";
  if (!root || !existsSync(root)) return [];
  let canonicalRoot = root;
  try {
    canonicalRoot = realpathSync(root);
  } catch {
    return [];
  }
  const patterns = excludedPatterns(options.agentDir);
  const found: { path: string; alwaysOn: boolean; name: string }[] = [];
  const considerFile = (file: string, dir: string) => {
    try {
      const stats = statSync(file);
      if (!stats.isFile() || stats.size > SKILL_MAX_BYTES) return;
      const parsed = parseSkillContent(readFileSync(file, "utf8"), file);
      if (!parsed.data || parsed.data.errors.length > 0 || !parsed.data.description) return;
      const alwaysOn = parsed.data.alwaysOn === true;
      const canonicalFile = canonicalProjectPath(file);
      const canonicalDir = canonicalProjectPath(dir);
      if (!alwaysOn && isSkillExcluded(canonicalFile, canonicalDir, patterns, path.resolve(options.agentDir))) return;
      found.push({ path: file, alwaysOn, name: parsed.data.name });
    } catch {
      // unreadable builtin skill is skipped
    }
  };
  const walk = (dir: string, depth: number): void => {
    if (depth > SCAN_MAX_DEPTH || found.length >= SCAN_MAX_FILES) return;
    let entries: any[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const skillEntry = entries.find((entry) => entry.name === "SKILL.md");
    if (skillEntry) {
      let isFile = skillEntry.isFile();
      if (skillEntry.isSymbolicLink()) {
        try {
          isFile = statSync(path.join(dir, "SKILL.md")).isFile();
        } catch {
          isFile = false;
        }
      }
      if (isFile) {
        considerFile(path.join(dir, "SKILL.md"), dir);
        return;
      }
    }
    for (const entry of entries) {
      const name = String(entry.name);
      if (name === "node_modules" || name.startsWith(".")) continue;
      const full = path.join(dir, name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const target = statSync(full);
          isDir = target.isDirectory();
          isFile = target.isFile();
        } catch {
          continue;
        }
        try {
          if (!isInside(canonicalRoot, realpathSync(full))) continue;
        } catch {
          continue;
        }
      }
      if (isDir) {
        walk(full, depth + 1);
      } else if (depth === 0 && isFile && name.endsWith(".md") && name !== "SKILL.md") {
        considerFile(full, dir);
      }
    }
  };
  walk(canonicalRoot, 0);
  found.sort((a, b) => {
    if (a.alwaysOn !== b.alwaysOn) return a.alwaysOn ? -1 : 1;
    return a.name.localeCompare(b.name) || a.path.localeCompare(b.path);
  });
  return found.map((item) => item.path);
}

export class SkillsService {
  private readonly agentDir: string;
  private readonly builtinSkillsDir: string | null;
  private readonly cache = new Map<string, CachedParse>();
  private lastByCwd = new Map<string, SkillsState>();

  constructor(options: { agentDir: string; builtinSkillsDir?: string }) {
    this.agentDir = options.agentDir;
    this.builtinSkillsDir =
      options.builtinSkillsDir && String(options.builtinSkillsDir).trim() ? path.resolve(options.builtinSkillsDir) : null;
  }

  private rootsFor(cwd: string): { roots: SkillRoot[]; errors: string[]; hasUntrustedProjectSkills: boolean } {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const home = process.env.HOME || os.homedir();
    const projectTrusted = isCwdTrusted(this.agentDir, workspace);
    const errors: string[] = [];
    let hasUntrustedProjectSkills = false;
    const roots: SkillRoot[] = [];
    const add = (root: SkillRoot) => {
      if (root.exists) {
        const duplicate = roots.some((item) => canonicalProjectPath(item.path) === canonicalProjectPath(root.path));
        if (duplicate) return;
      }
      roots.push(root);
    };

    const userSkills = path.join(this.agentDir, "skills");
    add({ path: userSkills, kind: "user", label: "Agent skills", scope: "user", trusted: true, exists: existsSync(userSkills) });
    const userAgentsSkills = path.join(home, ".agents", "skills");
    if (existsSync(userAgentsSkills)) {
      add({ path: userAgentsSkills, kind: "agents", label: "~/.agents/skills", scope: "user", trusted: true, exists: true });
    }

    const projectPiSkills = path.join(workspace, ".pi", "skills");
    const projectAgentsDirs: string[] = [];
    {
      let current = workspace;
      const homeCanonical = canonicalProjectPath(home);
      for (let i = 0; i < 32; i += 1) {
        const dir = path.join(current, ".agents", "skills");
        if (current !== homeCanonical && existsSync(dir)) projectAgentsDirs.push(dir);
        if (existsSync(path.join(current, ".git"))) break;
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
    const projectExists = existsSync(projectPiSkills) || projectAgentsDirs.length > 0;
    if (projectExists && !projectTrusted) hasUntrustedProjectSkills = true;
    if (projectTrusted) {
      add({ path: projectPiSkills, kind: "project", label: ".pi/skills", scope: "project", trusted: true, exists: existsSync(projectPiSkills) });
      for (const dir of projectAgentsDirs) {
        const rel = path.relative(workspace, dir).replace(/\\/g, "/");
        add({ path: dir, kind: "project", label: rel, scope: "project", trusted: true, exists: true });
      }
    }

    const settings = readSettings(this.agentDir);
    // Custom skills declared in <agentDir>/settings.json (plain and + entries).
    const settingsSkills = Array.isArray(settings.skills) ? settings.skills : [];
    for (const raw of settingsSkills) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith("-") || trimmed.startsWith("!") || trimmed.startsWith("+")) continue;
      const resolved = path.resolve(this.agentDir, expandHome(trimmed));
      if (!existsSync(resolved)) continue;
      add({
        path: resolved,
        kind: "settings",
        label: `settings.json · ${trimmed}`,
        scope: "user",
        trusted: true,
        exists: true,
      });
    }

    // Bundled Nook skills (always discovered, trusted and independent of project trust).
    if (this.builtinSkillsDir && existsSync(this.builtinSkillsDir)) {
      add({
        path: this.builtinSkillsDir,
        kind: "builtin",
        label: BUILTIN_SKILLS_LABEL,
        scope: "builtin",
        trusted: true,
        exists: true,
      });
    }

    // Packages declared in settings.json.
    const packages = Array.isArray(settings.packages) ? settings.packages : [];
    for (const raw of packages) {
      let source = "";
      let pkgCwd = this.agentDir;
      if (typeof raw === "string") source = raw;
      else if (isRecord(raw) && typeof raw.source === "string") source = raw.source;
      else continue;
      if (!source || source.startsWith("git:") || source.startsWith("http://") || source.startsWith("https://")) continue;
      let pkgDir = "";
      if (source.startsWith("npm:")) {
        const name = normalizePackageName(source);
        pkgDir = path.join(this.agentDir, "npm", "node_modules", name);
      } else {
        const cleaned = expandHome(source.trim());
        pkgDir = path.resolve(pkgCwd, cleaned);
      }
      if (!existsSync(pkgDir)) continue;
      let canonicalPkg = pkgDir;
      try {
        canonicalPkg = realpathSync(pkgDir);
      } catch {
        canonicalPkg = pkgDir;
      }
      let manifest: Record<string, any> = {};
      try {
        const parsed = JSON.parse(stripBom(readFileSync(path.join(pkgDir, "package.json"), "utf8")));
        if (isRecord(parsed)) manifest = parsed;
      } catch {
        manifest = {};
      }
      const pkgLabel = manifest.name || path.basename(pkgDir);
      const skillRoots = resolvePackageSkillRoots(pkgDir, manifest, errors);
      for (const skillRoot of skillRoots) {
        add({
          path: skillRoot,
          kind: "package",
          label: `Package · ${pkgLabel}`,
          scope: "package",
          trusted: true,
          exists: existsSync(skillRoot),
        });
      }
    }

    return { roots, errors, hasUntrustedProjectSkills };
  }

  private readParsedSkill(file: string, cacheHits: { count: number }): ParsedSkillFile {
    let stats;
    try {
      stats = statSync(file);
    } catch (error) {
      return { errors: [`Cannot stat skill file: ${error instanceof Error ? error.message : String(error)}`] };
    }
    if (stats.size > SKILL_MAX_BYTES) {
      return { errors: [`Skill file is too large (${stats.size} bytes > ${SKILL_MAX_BYTES} bytes)`] };
    }
    const cached = this.cache.get(file);
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
      cacheHits.count += 1;
      return cached.parsed;
    }
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch (error) {
      return { errors: [`Cannot read skill file: ${error instanceof Error ? error.message : String(error)}`] };
    }
    const parsed = parseSkillContent(raw, file);
    this.cache.set(file, { mtimeMs: stats.mtimeMs, size: stats.size, parsed });
    return parsed;
  }

  private scanRoot(root: SkillRoot, exclusions: string[], errors: string[], cacheHits: { count: number }): SkillEntry[] {
    const entries: SkillEntry[] = [];
    if (!root.exists) return entries;
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(root.path);
    } catch {
      return entries;
    }
    const rootStat = statSync(canonicalRoot);
    let filesSeen = 0;
    let limitReached = false;

    const addEntry = (filePath: string, logicalPath: string, parsed: ParsedSkillFile, stats: { size: number; mtimeMs: number }) => {
      if (parsed.skipped || !parsed.data) return;
      const dir = path.dirname(logicalPath);
      const data = parsed.data;
      const alwaysOn = root.kind === "builtin" && data.alwaysOn === true;
      const enabled = alwaysOn ? true : !isSkillExcluded(logicalPath, dir, exclusions, this.agentDir);
      const status: "ok" | "invalid" = data.errors.length > 0 ? "invalid" : "ok";
      const id = canonicalProjectPath(logicalPath);
      entries.push({
        id,
        name: data.name,
        description: data.description,
        path: logicalPath,
        dir,
        source: root.kind,
        sourceLabel: root.label,
        scope: root.scope,
        enabled,
        ...(alwaysOn ? { alwaysOn: true } : {}),
        disableModelInvocation: data.disableModelInvocation,
        ...(data.license ? { license: data.license } : {}),
        ...(data.compatibility ? { compatibility: data.compatibility } : {}),
        status,
        errors: data.errors,
        warnings: data.warnings,
        size: stats.size,
        mtimeMs: stats.mtimeMs,
      });
    };

    const handleFile = (filePath: string, logicalPath: string) => {
      if (limitReached) return;
      filesSeen += 1;
      if (filesSeen > SCAN_MAX_FILES) {
        limitReached = true;
        errors.push(`Skill scan limit reached (${SCAN_MAX_FILES} files) in ${root.label}`);
        return;
      }
      let canonicalFile: string;
      try {
        canonicalFile = realpathSync(filePath);
      } catch (error) {
        errors.push(`Cannot resolve skill file ${logicalPath}: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      if (!isInside(canonicalRoot, canonicalFile)) {
        const data: ParsedSkillInfo = {
          name: path.basename(path.dirname(logicalPath)),
          description: "",
          disableModelInvocation: false,
          body: "",
          errors: ["Symlink escapes the skills root"],
          warnings: [],
        };
        addEntry(canonicalFile, logicalPath, { data, errors: ["Symlink escapes the skills root"] }, { size: 0, mtimeMs: 0 });
        return;
      }
      let stats;
      try {
        stats = statSync(canonicalFile);
      } catch (error) {
        errors.push(`Cannot stat skill file ${logicalPath}: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      if (!stats.isFile()) return;
      const parsed = this.readParsedSkill(canonicalFile, cacheHits);
      if (parsed.errors.length > 0 && !parsed.data) {
        const data: ParsedSkillInfo = {
          name: path.basename(path.dirname(logicalPath)),
          description: "",
          disableModelInvocation: false,
          body: "",
          errors: parsed.errors,
          warnings: [],
        };
        addEntry(canonicalFile, logicalPath, { data, errors: parsed.errors }, { size: stats.size, mtimeMs: stats.mtimeMs });
        return;
      }
      addEntry(canonicalFile, logicalPath, parsed, { size: stats.size, mtimeMs: stats.mtimeMs });
    };

    const scanDir = (logicalDir: string, depth: number): void => {
      if (limitReached || depth > SCAN_MAX_DEPTH) {
        if (depth > SCAN_MAX_DEPTH && !limitReached) {
          errors.push(`Skill scan depth limit (${SCAN_MAX_DEPTH}) reached at ${logicalDir}`);
        }
        return;
      }
      let children: any[] = [];
      try {
        children = readdirSync(logicalDir, { withFileTypes: true });
      } catch {
        return;
      }
      children.sort((a, b) => String(a.name).localeCompare(String(b.name)));
      const skillFile = children.find((entry) => entry.name === "SKILL.md");
      if (skillFile) {
        const filePath = path.join(logicalDir, "SKILL.md");
        let isFile = skillFile.isFile();
        if (skillFile.isSymbolicLink()) {
          try {
            isFile = statSync(filePath).isFile();
          } catch {
            isFile = false;
          }
        }
        if (isFile) {
          handleFile(filePath, filePath);
          return; // A directory containing SKILL.md is a single skill root.
        }
      }
      for (const child of children) {
        const name = String(child.name);
        if (name === "node_modules" || name.startsWith(".")) continue;
        const full = path.join(logicalDir, name);
        let isDir = child.isDirectory();
        let isFile = child.isFile();
        if (child.isSymbolicLink()) {
          try {
            const targetStats = statSync(full);
            isDir = targetStats.isDirectory();
            isFile = targetStats.isFile();
            if (isFile && depth === 0 && name.endsWith(".md")) {
              handleFile(full, full);
              continue;
            }
          } catch {
            continue;
          }
          // Symlinked directories are checked for escape before walking.
          try {
            const canonical = realpathSync(full);
            if (!isInside(canonicalRoot, canonical)) {
              const data: ParsedSkillInfo = {
                name: name.replace(/\.md$/i, ""),
                description: "",
                disableModelInvocation: false,
                body: "",
                errors: ["Symlink escapes the skills root"],
                warnings: [],
              };
              addEntry(canonical, full, { data, errors: ["Symlink escapes the skills root"] }, { size: 0, mtimeMs: 0 });
              continue;
            }
          } catch {
            continue;
          }
        }
        if (isDir) scanDir(full, depth + 1);
        else if (isFile && depth === 0 && name.endsWith(".md") && name !== "SKILL.md") {
          handleFile(full, full);
        }
      }
    };

    if (rootStat.isFile()) {
      if (root.path.endsWith(".md")) handleFile(root.path, root.path);
    } else if (rootStat.isDirectory()) {
      scanDir(root.path, 0);
    }
    return entries;
  }

  listSkills(cwd: string, options: { refresh?: boolean } = {}): SkillsState {
    const started = Date.now();
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const { roots, errors, hasUntrustedProjectSkills } = this.rootsFor(workspace);
    const exclusions = excludedPatterns(this.agentDir);
    const cacheHits = { count: 0 };
    const skills: SkillEntry[] = [];
    const sourceInfos: SkillSourceInfo[] = [];
    const seenNames = new Map<string, SkillEntry>();
    for (const root of roots) {
      const rootEntries = this.scanRoot(root, exclusions, errors, cacheHits);
      sourceInfos.push({ label: root.label, path: root.path, kind: root.kind, exists: root.exists, trusted: root.trusted, count: rootEntries.length });
      for (const entry of rootEntries) {
        const existing = seenNames.get(entry.name);
        if (existing && entry.status === "ok") {
          entry.warnings = [...entry.warnings, `Name conflicts with ${existing.path}; Pi keeps the first discovered skill (${existing.path})`];
        } else if (entry.status === "ok") {
          seenNames.set(entry.name, entry);
        }
        skills.push(entry);
      }
    }
    skills.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
    const state: SkillsState = {
      cwd: workspace,
      skills,
      sources: sourceInfos,
      errors: [...new Set(errors)],
      projectTrusted: isCwdTrusted(this.agentDir, workspace),
      hasUntrustedProjectSkills,
      scannedAt: Date.now(),
      tookMs: Date.now() - started,
      cacheHits: cacheHits.count,
    };
    this.lastByCwd.set(workspace, state);
    return state;
  }

  readSkill(cwd: string, fileInput: string): SkillFileResult {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const state = this.lastByCwd.get(workspace) || this.listSkills(workspace);
    if (!fileInput || typeof fileInput !== "string") throw new Error("A skill path is required");
    const wanted = path.isAbsolute(fileInput) ? canonicalProjectPath(fileInput) : canonicalProjectPath(path.resolve(workspace, fileInput));
    const entry = state.skills.find((skill) => skill.id === wanted || canonicalProjectPath(skill.path) === wanted);
    if (!entry) throw new Error("Skill not found in the active scan");
    const allowedRoots = state.sources.filter((source) => source.exists).map((source) => canonicalProjectPath(source.path));
    const canonical = realpathSync(entry.path);
    if (!allowedRoots.some((root) => isInside(root, canonical))) {
      throw new Error("Skill path escapes the skills roots");
    }
    const stats = statSync(canonical);
    if (!stats.isFile()) throw new Error("Skill path is not a file");
    const raw = readFileSync(canonical, "utf8");
    const bytes = Buffer.byteLength(raw, "utf8");
    const truncated = raw.length > SKILL_READ_MAX_CHARS;
    return {
      path: entry.path,
      content: truncated ? raw.slice(0, SKILL_READ_MAX_CHARS) : raw,
      truncated,
      bytes,
    };
  }

  setEnabled(cwd: string, fileInput: string, enabled: boolean): SkillSetEnabledResult {
    const workspace = canonicalProjectPath(cwd || process.cwd());
    const state = this.listSkills(workspace);
    const wanted = path.isAbsolute(fileInput) ? canonicalProjectPath(fileInput) : canonicalProjectPath(path.resolve(workspace, fileInput));
    const entry = state.skills.find((skill) => skill.id === wanted || canonicalProjectPath(skill.path) === wanted);
    if (!entry) return { state, changed: false, error: "Skill not found in the active scan" };
    if (entry.alwaysOn) {
      return {
        state,
        changed: false,
        error: "Built-in customization skills are always on and cannot be disabled; edit the skill file only if you are intentionally customizing Nook",
      };
    }
    if (entry.source === "package") {
      return { state, changed: false, error: "Skills bundled in packages are read-only here; edit the package manifest instead" };
    }
    const fileCanonical = canonicalProjectPath(entry.path);
    const dirCanonical = canonicalProjectPath(entry.dir);
    const isNegativeForSkill = (pattern: string): boolean => {
      if (!pattern.startsWith("-")) return false;
      const target = pattern.slice(1).trim();
      if (!target) return false;
      const resolved = path.isAbsolute(expandHome(target)) ? path.resolve(expandHome(target)) : path.resolve(this.agentDir, expandHome(target));
      const canonical = canonicalProjectPath(resolved);
      return canonical === fileCanonical || canonical === dirCanonical;
    };
    let changed = false;
    try {
      mutatePiSettingsRaw(this.agentDir, (raw) => {
        const current = Array.isArray(raw.skills) ? raw.skills.filter((item: unknown): item is string => typeof item === "string") : [];
        const next = current.filter((pattern) => !isNegativeForSkill(pattern));
        if (!enabled) {
          const exclusion = `-${entry.path}`;
          if (!next.includes(exclusion)) next.push(exclusion);
        }
        changed = next.length !== current.length || next.some((item, index) => item !== current[index]);
        if (!changed) return null;
        return { ...raw, skills: next };
      });
    } catch (error) {
      const message = `Failed to write settings.json: ${error instanceof Error ? error.message : String(error)}`;
      return { state: { ...state, errors: [...state.errors, message] }, changed: false, error: message };
    }
    if (!changed) return { state, changed: false };
    return { state: this.listSkills(workspace, { refresh: true }), changed: true };
  }

  clearCache(): void {
    this.cache.clear();
    this.lastByCwd.clear();
  }
}

/**
 * Resolve enabled trusted project skill files for the embedded Pi runtime
 * (`--skill` args): `<cwd>/.pi/skills` and ancestor `.agents/skills`, using the
 * same project-trust, symlink-escape and settings exclusion logic as the Skills
 * catalog. Untrusted projects contribute nothing.
 */
export function projectRuntimeSkillPaths(options: { agentDir: string; cwd: string }): string[] {
  try {
    const workspace = canonicalProjectPath(options.cwd || process.cwd());
    if (!isCwdTrusted(options.agentDir, workspace)) return [];
    const service = new SkillsService({ agentDir: options.agentDir });
    const state = service.listSkills(workspace);
    return state.skills
      .filter((skill) => skill.source === "project" && skill.scope === "project" && skill.enabled && skill.status === "ok")
      .map((skill) => skill.path);
  } catch {
    return [];
  }
}
