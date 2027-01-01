/**
 * Pure IDE syntax-highlighting helper (no Node, Electron or React imports).
 *
 * Uses highlight.js core with an explicit set of ~35 common language grammars
 * so the renderer does not bundle every grammar in highlight.js. Input is
 * escaped by highlight.js (or by `escapeHtml` for plain/fallback paths), so
 * the returned HTML is safe to inject into the aria-hidden highlight overlay.
 */
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import dart from "highlight.js/lib/languages/dart";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import less from "highlight.js/lib/languages/less";
import lua from "highlight.js/lib/languages/lua";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import perl from "highlight.js/lib/languages/perl";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const GRAMMARS: Record<string, Parameters<typeof hljs.registerLanguage>[1]> = {
  bash,
  c,
  cpp,
  csharp,
  css,
  dart,
  dockerfile,
  go,
  graphql,
  ini,
  java,
  javascript,
  json,
  kotlin,
  less,
  lua,
  makefile,
  markdown,
  perl,
  php,
  powershell,
  python,
  r,
  ruby,
  rust,
  scss,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};

for (const [id, grammar] of Object.entries(GRAMMARS)) {
  if (!hljs.getLanguage(id)) hljs.registerLanguage(id, grammar);
}

export interface IdeLanguageDefinition {
  /** highlight.js grammar id (registered above). */
  id: string;
  /** Friendly status-bar label. */
  label: string;
  /** Lowercase file extensions without a leading dot. */
  extensions: readonly string[];
  /** Exact lowercase file names (e.g. Dockerfile, Makefile). */
  filenames?: readonly string[];
  /** Lowercase filename prefixes (e.g. dockerfile.dev). */
  filenamePrefixes?: readonly string[];
  /** Extra lowercase extension/name aliases resolved to this language. */
  aliases?: readonly string[];
}

export const IDE_LANGUAGES: readonly IdeLanguageDefinition[] = [
  { id: "typescript", label: "TypeScript", extensions: ["ts", "tsx", "mts", "cts"], aliases: ["typescript"] },
  { id: "javascript", label: "JavaScript", extensions: ["js", "jsx", "mjs", "cjs"], aliases: ["javascript", "node"] },
  { id: "json", label: "JSON", extensions: ["json", "jsonc", "json5"], aliases: ["json"] },
  { id: "xml", label: "HTML", extensions: ["html", "htm", "xhtml"], aliases: ["html"] },
  {
    id: "xml",
    label: "XML",
    extensions: ["xml", "xsd", "xsl", "xslt", "plist", "rss", "atom", "wsdl"],
    aliases: ["xml"],
  },
  { id: "xml", label: "SVG", extensions: ["svg"], aliases: ["svg"] },
  { id: "xml", label: "Vue", extensions: ["vue"], aliases: ["vue"] },
  { id: "css", label: "CSS", extensions: ["css"], aliases: ["css"] },
  { id: "scss", label: "SCSS", extensions: ["scss"], aliases: ["scss"] },
  { id: "less", label: "Less", extensions: ["less"], aliases: ["less"] },
  { id: "markdown", label: "Markdown", extensions: ["md", "markdown", "mdx", "mkd"], aliases: ["markdown"] },
  {
    id: "bash",
    label: "Shell",
    extensions: ["sh", "bash", "zsh", "ksh"],
    aliases: ["bash", "shell", "zsh"],
    filenames: [".bashrc", ".bash_profile", ".bash_login", ".profile", ".zshrc", ".zshenv", ".zprofile"],
  },
  { id: "powershell", label: "PowerShell", extensions: ["ps1", "psm1", "psd1"], aliases: ["powershell", "pwsh"] },
  { id: "python", label: "Python", extensions: ["py", "pyw", "pyi"], aliases: ["python"] },
  { id: "rust", label: "Rust", extensions: ["rs"], aliases: ["rust"] },
  { id: "go", label: "Go", extensions: ["go"], aliases: ["golang"] },
  { id: "java", label: "Java", extensions: ["java"], aliases: ["java"] },
  { id: "kotlin", label: "Kotlin", extensions: ["kt", "kts", "ktm"], aliases: ["kotlin"] },
  { id: "c", label: "C", extensions: ["c", "h"], aliases: ["c"] },
  { id: "cpp", label: "C++", extensions: ["cpp", "cc", "cxx", "hpp", "hh", "hxx"], aliases: ["cpp", "c++"] },
  { id: "csharp", label: "C#", extensions: ["cs", "csx"], aliases: ["csharp", "c#"] },
  { id: "php", label: "PHP", extensions: ["php", "phtml"], aliases: ["php"] },
  {
    id: "ruby",
    label: "Ruby",
    extensions: ["rb", "rake", "gemspec"],
    aliases: ["ruby"],
    filenames: ["gemfile", "rakefile"],
  },
  { id: "swift", label: "Swift", extensions: ["swift"], aliases: ["swift"] },
  { id: "lua", label: "Lua", extensions: ["lua"], aliases: ["lua"] },
  { id: "perl", label: "Perl", extensions: ["pl", "pm", "t"], aliases: ["perl"] },
  { id: "r", label: "R", extensions: ["r", "rmd"], aliases: ["r"] },
  { id: "sql", label: "SQL", extensions: ["sql"], aliases: ["sql"] },
  { id: "yaml", label: "YAML", extensions: ["yml", "yaml"], aliases: ["yaml"] },
  { id: "ini", label: "TOML", extensions: ["toml"], aliases: ["toml"] },
  { id: "ini", label: "INI", extensions: ["ini", "conf", "cfg", "properties"], aliases: ["ini"] },
  {
    id: "dockerfile",
    label: "Dockerfile",
    extensions: ["dockerfile"],
    aliases: ["dockerfile"],
    filenames: ["dockerfile", "containerfile"],
    filenamePrefixes: ["dockerfile."],
  },
  {
    id: "makefile",
    label: "Makefile",
    extensions: ["mk", "mak", "make"],
    aliases: ["makefile"],
    filenames: ["makefile", "gnumakefile"],
  },
  { id: "graphql", label: "GraphQL", extensions: ["graphql", "gql"], aliases: ["graphql"] },
  { id: "dart", label: "Dart", extensions: ["dart"], aliases: ["dart"] },
];

/** Very large files skip highlight.js to keep typing fast; they render as escaped plain text. */
export const MAX_HIGHLIGHT_BYTES = 300 * 1024;
export const MAX_HIGHLIGHT_LINES = 12_000;

export interface IdeHighlightResult {
  /** highlight.js language id, or null when the file is plain/unknown. */
  language: string | null;
  /** Friendly status-bar label. */
  label: string;
  /** Safe HTML (highlight.js token spans or escaped plain text). */
  html: string;
  /** False when the fallback plain-text path was used. */
  highlighted: boolean;
}

const BY_ID = new Map<string, IdeLanguageDefinition>();
const BY_EXTENSION = new Map<string, IdeLanguageDefinition>();
const BY_FILENAME = new Map<string, IdeLanguageDefinition>();
const PREFIX_RULES: Array<{ prefix: string; language: IdeLanguageDefinition }> = [];

for (const language of IDE_LANGUAGES) {
  if (!BY_ID.has(language.id)) BY_ID.set(language.id, language);
  for (const ext of language.extensions) {
    if (!BY_EXTENSION.has(ext)) BY_EXTENSION.set(ext, language);
  }
  for (const alias of language.aliases || []) {
    if (!BY_EXTENSION.has(alias)) BY_EXTENSION.set(alias, language);
  }
  for (const filename of language.filenames || []) {
    if (!BY_FILENAME.has(filename)) BY_FILENAME.set(filename, language);
  }
  for (const prefix of language.filenamePrefixes || []) {
    if (!PREFIX_RULES.some((rule) => rule.prefix === prefix)) PREFIX_RULES.push({ prefix, language });
  }
}

function basenameOf(filePath: string): string {
  const normalized = String(filePath || "").replace(/\\/g, "/");
  const parts = normalized.split("/");
  return parts[parts.length - 1] || normalized;
}

function extensionOf(name: string): string {
  const base = basenameOf(name);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** Resolve a file name/path to its highlight.js grammar and display label. */
export function languageForFile(filename: string): IdeLanguageDefinition | null {
  const base = basenameOf(filename).trim();
  if (!base) return null;
  const lower = base.toLowerCase();
  const byName = BY_FILENAME.get(lower);
  if (byName) return byName;
  for (const rule of PREFIX_RULES) {
    if (lower.startsWith(rule.prefix)) return rule.language;
  }
  const ext = extensionOf(lower);
  if (!ext) return null;
  return BY_EXTENSION.get(ext) || null;
}

function plainLabelFor(filename: string, plainLabel: string): string {
  const ext = extensionOf(filename);
  if (!ext || ext === "txt") return plainLabel;
  return ext.toUpperCase();
}

/** Friendly language label for the status bar; unknown extensions uppercase gracefully. */
export function languageLabelFor(filename: string, plainLabel = "Plain text"): string {
  const match = languageForFile(filename);
  if (match) return match.label;
  return plainLabelFor(filename, plainLabel);
}

/** Number of friendly language labels supported (>= 30). */
export function supportedLanguageLabels(): string[] {
  return Array.from(new Set(IDE_LANGUAGES.map((language) => language.label)));
}

export function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function exceedsSizeCap(source: string): boolean {
  if (source.length > MAX_HIGHLIGHT_BYTES) return true;
  if (source.length * 3 <= MAX_HIGHLIGHT_BYTES) return false;
  // Measure UTF-8 bytes only when the character count is close to the cap.
  let bytes = 0;
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < source.length) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
    if (bytes > MAX_HIGHLIGHT_BYTES) return true;
  }
  return false;
}

function exceedsLineCap(source: string): boolean {
  let lines = 1;
  for (let index = 0; index < source.length; index++) {
    if (source.charCodeAt(index) === 10) {
      lines += 1;
      if (lines > MAX_HIGHLIGHT_LINES) return true;
    }
  }
  return false;
}

/**
 * Highlight file content for the editor overlay. Unknown files and oversized
 * files fall back to safe escaped plain text; highlight.js output is always
 * HTML-escaped by the library, and errors fall back to escaped text as well.
 */
export function highlight(code: string, filename: string, plainLabel = "Plain text"): IdeHighlightResult {
  const source = String(code ?? "");
  const match = languageForFile(filename);
  const rawLabel = match ? match.label : plainLabelFor(filename, plainLabel);
  const fallback = (): IdeHighlightResult => ({
    language: match ? match.id : null,
    label: rawLabel,
    html: escapeHtml(source),
    highlighted: false,
  });
  if (!match) return fallback();
  if (!source) return { language: match.id, label: rawLabel, html: "", highlighted: true };
  if (exceedsSizeCap(source) || exceedsLineCap(source)) return fallback();
  try {
    const result = hljs.highlight(source, { language: match.id, ignoreIllegals: true });
    return { language: match.id, label: rawLabel, html: result.value, highlighted: true };
  } catch {
    return fallback();
  }
}

/** Registered highlight.js grammar ids for diagnostics/tests. */
export function registeredGrammarIds(): string[] {
  return Object.keys(GRAMMARS);
}
