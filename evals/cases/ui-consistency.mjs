/**
 * ui-consistency — static design-consistency gate (#13):
 *   1. Native browser dialogs (window.confirm/alert/prompt, bare confirm()) stay on an exact per-file,
 *      per-method allowlist; new calls and stale allowlist entries fail.
 *   2. Modal/dialog/portal registry: every raw dialog surface (role=dialog/alertdialog, aria-modal,
 *      createPortal, custom overlay class) is registered with a verified mechanism (ModalShell,
 *      ConfirmDialog, useDialogFocus/useDialogLayer, or an explicit manual-focus allowlist); bespoke
 *      alertdialogs and confirm-dialog class markup outside ConfirmDialog fail.
 *   3. Inline style ban allowlist: JSX `style={...}` props are allowed only in the exact per-file
 *      baseline (counts cannot grow and removals update the allowlist); comments/strings/JSX text do
 *      not count because sources are transformed by the repo's existing esbuild devDependency.
 *   4. Canonical control contracts: raw `.toggle` markup outside ui/Toggle.tsx is banned (compound
 *      specialty classes are allowlisted with required switch/pressed/disclosure semantics), shared
 *      ui primitives are exported and adopted by key consumers, and no local primitive duplicates
 *      outside the two documented EmptyState exceptions exist.
 *   5. Stable DOM/class contract registry: theme/reading/pref data attributes and stable eval selector
 *      class families are verified against their actual emitter/CSS anchor files; removals/renames fail.
 *   6. Focused stylesheet order invariant: theme-coverage.css remains the last stylesheet import and
 *      rtl.css immediately precedes it (design-tokens also owns the full import graph).
 *
 * Standalone Node ESM: reads src/ only, no Electron/network/runtime/build writes, deterministic.
 * Baseline: HEAD 73deed6.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { transform } from "../../node_modules/esbuild/lib/main.js";
import { ROOT } from "../lib/index.mjs";

const SRC = path.join(ROOT, "src");

let checks = 0;
const failures = [];
const ok = (cond, message) => {
  checks += 1;
  if (!cond) failures.push(message);
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
};

// ---------------------------------------------------------------------------
// Static parsing helpers (esbuild handles TS/JSX; these helpers read the
// transformed plain-JS output, so comments and JSX text never masquerade as code).
// ---------------------------------------------------------------------------

// Strips comments and string/template/regex literal text from transformed JS while keeping code
// inside template `${...}` expressions and preserving newlines. Used for call/code scans.
function stripJs(code) {
  let out = "";
  let i = 0;
  const n = code.length;
  const modes = [{ type: "code", templateExpr: false, braceDepth: 0 }];
  let lastSig = "operator";
  const regexKeywords = new Set([
    "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await",
  ]);
  const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch);
  const isIdent = (ch) => /[A-Za-z0-9_$]/.test(ch);
  const consumeRegex = (start) => {
    let j = start + 1;
    let inClass = false;
    while (j < n) {
      const c = code[j];
      if (c === "\\") { j += 2; continue; }
      if (c === "[") { inClass = true; j++; continue; }
      if (c === "]") { inClass = false; j++; continue; }
      if (c === "/" && !inClass) { j++; break; }
      if (c === "\n") break;
      j++;
    }
    while (j < n && /[a-z]/i.test(code[j])) j++;
    return j;
  };

  while (i < n) {
    const mode = modes[modes.length - 1];
    const ch = code[i];
    const next = code[i + 1];

    if (mode.type === "template") {
      if (ch === "\\") { i += 2; continue; }
      if (ch === "`") { modes.pop(); out += " "; i++; lastSig = "value"; continue; }
      if (ch === "$" && next === "{") {
        out += " ";
        modes.push({ type: "code", templateExpr: true, braceDepth: 0 });
        i += 2;
        lastSig = "operator";
        continue;
      }
      if (ch === "\n") out += "\n";
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) {
        if (code[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      out += " ";
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < n) {
        if (code[i] === "\\") { if (code[i + 1] === "\n") out += "\n"; i += 2; continue; }
        if (code[i] === q) { i++; break; }
        if (code[i] === "\n") out += "\n";
        i++;
      }
      out += " ";
      lastSig = "value";
      continue;
    }
    if (ch === "`") {
      modes.push({ type: "template" });
      out += " ";
      i++;
      continue;
    }
    if (ch === "/" && lastSig !== "value") {
      i = consumeRegex(i);
      out += " ";
      lastSig = "value";
      continue;
    }
    if (ch === "{") {
      if (mode.templateExpr) mode.braceDepth++;
      out += ch;
      i++;
      lastSig = "operator";
      continue;
    }
    if (ch === "}") {
      if (mode.templateExpr) {
        if (mode.braceDepth === 0) {
          modes.pop();
          out += " ";
          i++;
          lastSig = "value";
          continue;
        }
        mode.braceDepth--;
      }
      out += ch;
      i++;
      lastSig = "value";
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < n && isIdent(code[j])) j++;
      const word = code.slice(i, j);
      out += word;
      lastSig = regexKeywords.has(word) ? "operator" : "value";
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObBeE_.]/.test(code[j])) j++;
      out += code.slice(i, j);
      lastSig = "value";
      i = j;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "++" || ch === "--") {
      out += ch;
      i += ch.length;
      lastSig = "value";
      continue;
    }
    if (ch === "\n") out += "\n";
    else if (/\s/.test(ch)) out += " ";
    else out += ch;
    if (!/\s/.test(ch)) lastSig = "operator";
    i++;
  }
  return out;
}

// Matching helpers for transformed JS (strings/templates/escapes aware).
function findMatching(code, openIdx, openCh = "(", closeCh = ")") {
  let depth = 0;
  let i = openIdx;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i++;
      while (i < code.length) {
        if (code[i] === "\\") { i += 2; continue; }
        if (q === "`" && code[i] === "$" && code[i + 1] === "{") {
          let d = 1;
          i += 2;
          while (i < code.length && d > 0) {
            if (code[i] === "{") d++;
            else if (code[i] === "}") d--;
            i++;
          }
          continue;
        }
        if (code[i] === q) break;
        i++;
      }
      i++;
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function splitTopLevel(str, sep = ",") {
  const parts = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i++;
      while (i < str.length) {
        if (str[i] === "\\") { i += 2; continue; }
        if (q === "`" && str[i] === "$" && str[i + 1] === "{") {
          let d = 1;
          i += 2;
          while (i < str.length && d > 0) {
            if (str[i] === "{") d++;
            else if (str[i] === "}") d--;
            i++;
          }
          continue;
        }
        if (str[i] === q) break;
        i++;
      }
      i++;
      continue;
    }
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (ch === sep && depth === 0) {
      parts.push(str.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  const last = str.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

function parsePropsObject(objText) {
  const inner = objText.slice(1, -1);
  const props = {};
  for (const part of splitTopLevel(inner)) {
    if (!part) continue;
    if (part.startsWith("...")) { props["...spread"] = part; continue; }
    let key;
    let value;
    let rest;
    if (part.startsWith('"') || part.startsWith("'")) {
      const q = part[0];
      let end = 1;
      while (end < part.length && part[end] !== q) {
        if (part[end] === "\\") end++;
        end++;
      }
      key = part.slice(1, end);
      rest = part.slice(end + 1).trim();
      if (!rest.startsWith(":")) { props[key] = null; continue; }
      value = rest.slice(1).trim();
    } else {
      const m = part.match(/^([A-Za-z_$][\w$]*)\s*(?::\s*([\s\S]*))?$/);
      if (!m) { props["?"] = part; continue; }
      key = m[1];
      value = m[2] ? m[2].trim() : null;
    }
    props[key] = value;
  }
  return props;
}

function extractJsxElements(code) {
  const elements = [];
  const re = /(?:^|[^.\w$])__h\s*\(/g;
  let m;
  while ((m = re.exec(code))) {
    const openIdx = code.indexOf("(", m.index);
    const closeIdx = findMatching(code, openIdx);
    if (closeIdx < 0) continue;
    const args = splitTopLevel(code.slice(openIdx + 1, closeIdx));
    const tag = args[0];
    let props = {};
    if (args[1] && args[1].startsWith("{")) props = parsePropsObject(args[1]);
    elements.push({ tag, props });
    re.lastIndex = openIdx + 1;
  }
  return elements;
}

// Finds the matching `}` for a `{` in a transformed JS expression, skipping strings and templates.
function matchBrace(text, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < text.length) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < text.length) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === "`") { i++; break; }
        if (text[i] === "$" && text[i + 1] === "{") {
          const end = matchBrace(text, i + 1);
          if (end < 0) return -1;
          i = end + 1;
          continue;
        }
        i++;
      }
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

// Collects string/template literal text from a className/expression, including string literals
// inside template `${...}` and ternary branches (e.g. `${on ? "btn-accent" : ""}`), while
// ignoring non-string code. Splitting by whitespace yields class tokens.
function collectStringPieces(expr) {
  const pieces = [];
  if (!expr) return pieces;
  const scan = (text) => {
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"' || ch === "'") {
        const q = ch;
        let s = "";
        i++;
        while (i < text.length) {
          if (text[i] === "\\") { s += text[i + 1] ?? ""; i += 2; continue; }
          if (text[i] === q) { i++; break; }
          s += text[i];
          i++;
        }
        if (s) pieces.push(s);
        continue;
      }
      if (ch === "`") {
        i++;
        let s = "";
        while (i < text.length) {
          if (text[i] === "\\") { s += text[i + 1] ?? ""; i += 2; continue; }
          if (text[i] === "`") { i++; break; }
          if (text[i] === "$" && text[i + 1] === "{") {
            if (s) pieces.push(s);
            s = "";
            const end = matchBrace(text, i + 1);
            if (end < 0) break;
            scan(text.slice(i + 2, end));
            i = end + 1;
            continue;
          }
          s += text[i];
          i++;
        }
        if (s) pieces.push(s);
        continue;
      }
      i++;
    }
  };
  scan(expr);
  return pieces;
}

function staticClassTokens(classNameExpr) {
  return collectStringPieces(classNameExpr)
    .flatMap((piece) => piece.split(/\s+/))
    .filter(Boolean);
}

function hasJsxTag(record, tag) {
  return record.elements.some((element) => element.tag === tag);
}

function hasJsxRole(record, role) {
  return record.elements.some((element) => element.props.role === `"${role}"`);
}

// Strips comments while preserving string literals and line positions (used for
// source-line diagnostics, allowlist line validation and inline stylesheet scans).
function maskTsComments(source) {
  let out = "";
  let i = 0;
  let state = "code";
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === "code") {
      if (ch === "/" && next === "/") {
        state = "line";
        out += "  ";
        i += 2;
        continue;
      }
      if (ch === "/" && next === "*") {
        state = "block";
        out += "  ";
        i += 2;
        continue;
      }
      out += ch;
      if (ch === "'") state = "single";
      else if (ch === '"') state = "double";
      else if (ch === "`") state = "template";
      i += 1;
      continue;
    }
    if (state === "line") {
      if (ch === "\n") {
        state = "code";
        out += "\n";
      } else out += " ";
      i += 1;
      continue;
    }
    if (state === "block") {
      if (ch === "*" && next === "/") {
        state = "code";
        out += "  ";
        i += 2;
      } else {
        out += ch === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }
    out += ch;
    if (ch === "\\") {
      if (i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
    }
    if ((state === "single" && ch === "'") || (state === "double" && ch === '"') || (state === "template" && ch === "`")) {
      state = "code";
    }
    i += 1;
  }
  return out;
}

function maskCssComments(css) {
  let out = "";
  let i = 0;
  while (i < css.length) {
    if (css[i] === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const stop = end < 0 ? css.length : end + 2;
      for (let j = i; j < stop; j += 1) out += css[j] === "\n" ? "\n" : " ";
      i = stop;
    } else {
      out += css[i];
      i += 1;
    }
  }
  return out;
}

// Minimal JS tokenizer for literal-aware import, key-handling and class checks.
function tokenizeJs(code) {
  const tokens = [];
  let i = 0;
  const n = code.length;
  let lastSig = "operator";
  const regexKeywords = new Set([
    "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await",
  ]);
  const consumeRegex = (start) => {
    let j = start + 1;
    let inClass = false;
    while (j < n) {
      const c = code[j];
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        j += 1;
        break;
      } else if (c === "\n") break;
      j += 1;
    }
    while (j < n && /[a-z]/i.test(code[j])) j += 1;
    return j;
  };
  const skipTemplateExpression = (start) => {
    let depth = 1;
    let j = start;
    while (j < n && depth > 0) {
      const c = code[j];
      if (c === "'" || c === '"' || c === "`") {
        const quote = c;
        j += 1;
        while (j < n) {
          if (code[j] === "\\") {
            j += 2;
            continue;
          }
          if (code[j] === quote) {
            j += 1;
            break;
          }
          j += 1;
        }
        continue;
      }
      if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      j += 1;
    }
    return j;
  };
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "/" && next === "/") {
      while (i < n && code[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i += 1;
      i = Math.min(n, i + 2);
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i;
      let value = "";
      i += 1;
      while (i < n) {
        const c = code[i];
        if (c === "\\") {
          const nx = code[i + 1] ?? "";
          value += nx === "n" ? "\n" : nx === "r" ? "\r" : nx === "t" ? "\t" : nx;
          i += 2;
          continue;
        }
        if (c === ch) {
          i += 1;
          break;
        }
        value += c;
        i += 1;
      }
      tokens.push({ type: "string", value, index: start });
      lastSig = "value";
      continue;
    }
    if (ch === "`") {
      const start = i;
      let value = "";
      i += 1;
      while (i < n) {
        const c = code[i];
        if (c === "\\") {
          const nx = code[i + 1] ?? "";
          value += nx === "n" ? "\n" : nx === "r" ? "\r" : nx === "t" ? "\t" : nx;
          i += 2;
          continue;
        }
        if (c === "`") {
          i += 1;
          break;
        }
        if (c === "$" && code[i + 1] === "{") {
          i = skipTemplateExpression(i + 2);
          value += "${}";
          continue;
        }
        value += c;
        i += 1;
      }
      tokens.push({ type: "string", value, index: start });
      lastSig = "value";
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[A-Za-z0-9_$]/.test(code[i])) i += 1;
      const value = code.slice(start, i);
      tokens.push({ type: "ident", value, index: start });
      lastSig = regexKeywords.has(value) ? "operator" : "value";
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[0-9a-fA-FxXoObBeE_.]/.test(code[i])) i += 1;
      tokens.push({ type: "number", value: code.slice(start, i), index: start });
      lastSig = "value";
      continue;
    }
    if (ch === "/" && lastSig !== "value") {
      const start = i;
      i = consumeRegex(i);
      tokens.push({ type: "punct", value: "/regex/", index: start });
      lastSig = "value";
      continue;
    }
    const multi = ["===", "!==", "==", "!=", "=>", "?.", "&&", "||", "??", "++", "--", "<=", ">=", "+=", "-=", "*=", "/=", "..."];
    let punct = "";
    for (const candidate of multi) {
      if (code.startsWith(candidate, i)) {
        punct = candidate;
        break;
      }
    }
    if (!punct) punct = ch;
    tokens.push({ type: "punct", value: punct, index: i });
    lastSig = punct === ")" || punct === "]" ? "value" : "operator";
    i += punct.length;
  }
  return tokens;
}

function tokensOf(record) {
  if (!record.tokens) record.tokens = tokenizeJs(record.code);
  return record.tokens;
}

function hasImport(record, name, moduleHint) {
  const tokens = tokensOf(record);
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type !== "ident" || tokens[i].value !== "import") continue;
    const names = new Set();
    let j = i + 1;
    while (j < tokens.length) {
      const token = tokens[j];
      if (token.type === "punct" && token.value === ";") break;
      if (token.type === "ident" && token.value === "from") {
        const moduleToken = tokens[j + 1];
        if (
          moduleToken &&
          moduleToken.type === "string" &&
          (moduleToken.value === moduleHint || moduleToken.value.endsWith("/" + moduleHint)) &&
          names.has(name)
        ) {
          return true;
        }
        break;
      }
      if (token.type === "punct" && token.value === "{") {
        j += 1;
        while (j < tokens.length && !(tokens[j].type === "punct" && tokens[j].value === "}")) {
          if (tokens[j].type === "ident") names.add(tokens[j].value);
          j += 1;
        }
        j += 1;
        continue;
      }
      if (token.type === "ident" && token.value !== "type") names.add(token.value);
      j += 1;
    }
  }
  return false;
}

function hasKeyComparison(record, literal, allowedOps = ["===", "==", "!==", "!="]) {
  const tokens = tokensOf(record);
  for (let i = 0; i + 2 < tokens.length; i += 1) {
    if (
      tokens[i].type === "ident" &&
      tokens[i].value === "key" &&
      tokens[i + 1].type === "punct" &&
      allowedOps.includes(tokens[i + 1].value) &&
      tokens[i + 2].type === "string" &&
      tokens[i + 2].value === literal
    ) {
      return true;
    }
  }
  return false;
}

function hasAddEventListener(record, eventName) {
  const tokens = tokensOf(record);
  for (let i = 0; i + 2 < tokens.length; i += 1) {
    if (
      tokens[i].type === "ident" &&
      tokens[i].value === "addEventListener" &&
      tokens[i + 1].type === "punct" &&
      tokens[i + 1].value === "(" &&
      tokens[i + 2].type === "string" &&
      tokens[i + 2].value === eventName
    ) {
      return true;
    }
  }
  return false;
}

function hasIdent(record, name) {
  return tokensOf(record).some((token) => token.type === "ident" && token.value === name);
}

function findSourceLine(record, needle) {
  const index = record.maskedSource.indexOf(needle);
  if (index < 0) return null;
  return record.maskedSource.slice(0, index).split("\n").length;
}

// ---------------------------------------------------------------------------
// Load and transform every src TS/TSX file once.
// ---------------------------------------------------------------------------
const sourceFiles = walk(SRC)
  .filter((file) => /\.(?:ts|tsx)$/i.test(file))
  .sort((a, b) => a.localeCompare(b));

const records = [];
for (const abs of sourceFiles) {
  const rel = path.relative(ROOT, abs).split(path.sep).join("/");
  const source = readFileSync(abs, "utf8");
  const isTsx = rel.endsWith(".tsx");
  const { code } = await transform(source, {
    loader: isTsx ? "tsx" : "ts",
    jsx: "transform",
    jsxFactory: "__h",
    jsxFragment: "__F",
    target: "es2022",
    legalComments: "none",
  });
  records.push({
    rel,
    abs,
    source,
    maskedSource: maskTsComments(source),
    code,
    stripped: stripJs(code),
    elements: isTsx ? extractJsxElements(code) : [],
    isTsx,
  });
}
const byFile = new Map(records.map((record) => [record.rel, record]));

// ---------------------------------------------------------------------------
// Baselines (HEAD 73deed6). Every entry documents exact count + baseline line
// context + reason. Removals make the entry stale and require updating it.
// ---------------------------------------------------------------------------

// 1. Native browser dialogs. All 16 baseline sites are explicit `window.confirm`.
const NATIVE_DIALOG_ALLOWLIST = [
  {
    file: "src/components/LanguageSettings.tsx",
    counts: { confirm: 1, alert: 0, prompt: 0 },
    lines: [159],
    reason: "Delete custom locale pack confirmation (language.deleteConfirm).",
  },
  {
    file: "src/components/Panels.tsx",
    counts: { confirm: 6, alert: 0, prompt: 0 },
    lines: [282, 283, 289, 332, 344, 400],
    reason: "Memory panel dirty-form guards (discard fact/doc edits on tab/doc/fact change) and delete-fact confirmation.",
  },
  {
    file: "src/components/PluginsSettings.tsx",
    counts: { confirm: 1, alert: 0, prompt: 0 },
    lines: [479],
    reason: "Delete local plugin confirmation fallback (typeof window.confirm guard at 478); plugin enable/add confirmations use ConfirmDialog.",
  },
  {
    file: "src/components/ProfilesModal.tsx",
    counts: { confirm: 1, alert: 0, prompt: 0 },
    lines: [95],
    reason: "Delete profile directory confirmation (irreversible profile docs/memory removal).",
  },
  {
    file: "src/components/ProviderHub.tsx",
    counts: { confirm: 1, alert: 0, prompt: 0 },
    lines: [420],
    reason: "Remove provider and stored credentials confirmation.",
  },
  {
    file: "src/components/StageModal.tsx",
    counts: { confirm: 2, alert: 0, prompt: 0 },
    lines: [118, 138],
    reason: "Stage take promote (safety checkpoint) and discard (isolated worktree removal) confirmations.",
  },
  {
    file: "src/components/ThemeStudio.tsx",
    counts: { confirm: 1, alert: 0, prompt: 0 },
    lines: [384],
    reason: "Delete custom theme confirmation (studio.confirmDelete).",
  },
  {
    file: "src/state/store.ts",
    counts: { confirm: 3, alert: 0, prompt: 0 },
    lines: [373, 1899, 3549],
    reason: "Stop current run for message edit/retry/retract, switch profile while busy/compacting, and reload app confirmations.",
  },
];

// 2. Modal/dialog/overlay surface registry. Markers describe the raw surface found in TSX;
// mechanism declares the canonical primitive/hook or documented manual-focus allowlist.
const DIALOG_REGISTRY = [
  {
    file: "src/App.tsx",
    mechanism: "overlay region allowlist",
    reason: "Inline IDE overlay container (ide-overlay, role=region); not a modal dialog. Dialogs inside IdeWorkbench are registered separately.",
    markers: { roleDialog: false, roleAlertdialog: false, ariaModal: false, portal: false, overlay: true, roleRegion: true },
  },
  {
    file: "src/components/ConfirmDialog.tsx",
    mechanism: "useDialogFocus (canonical alertdialog)",
    reason: "Canonical shared alertdialog primitive: portal, role=alertdialog, aria-modal, useDialogFocus, Cancel-first focus.",
    markers: { roleDialog: false, roleAlertdialog: true, ariaModal: true, portal: true, overlay: false, roleRegion: false },
  },
  {
    file: "src/components/ExtensionDialogHost.tsx",
    mechanism: "useDialogFocus",
    reason: "Pi extension confirm/input/select/editor dialog host on modal-overlay-top; adopts useDialogFocus.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/FlightRecorderModal.tsx",
    mechanism: "useDialogFocus",
    reason: "Flight Recorder modal overlay outside ModalShell; adopts useDialogFocus and keeps modal-card/flight-overlay classes.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/HarnessSelect.tsx",
    mechanism: "portal listbox popover (non-dialog)",
    reason: "Portal-rendered listbox menu popover, not a dialog; native-controls owns its listbox/keyboard/portal contract.",
    markers: { roleDialog: false, roleAlertdialog: false, ariaModal: false, portal: true, overlay: false, roleRegion: false },
  },
  {
    file: "src/components/IdeWorkbench.tsx",
    mechanism: "custom focus allowlist + ConfirmDialog",
    reason: "IDE quick-open dialog inside the workbench overlay uses handleQuickDialogKeyDown (Escape/arrows/Tab/Enter); unsaved-close confirm uses ConfirmDialog.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/MediaLightbox.tsx",
    mechanism: "useDialogFocus",
    reason: "Portal media preview lightbox (media-lightbox) adopts useDialogFocus and role=dialog/aria-modal.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: true, overlay: false, roleRegion: false },
  },
  {
    file: "src/components/ModalShell.tsx",
    mechanism: "useDialogLayer (canonical modal shell)",
    reason: "Canonical ModalShell: modal-overlay/modal-card, role=dialog, aria-modal, useDialogLayer + hasExternalModalDialog/isTopDialogLayer.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/PermissionPrompt.tsx",
    mechanism: "custom focus allowlist",
    reason: "Top-layer permission overlay (.permission-overlay, z-index permission token) with manual global Escape=Deny/Tab trap/focus restore; documented custom overlay outside ModalShell.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/QuickCapture.tsx",
    mechanism: "custom focus allowlist",
    reason: "Quick Capture HUD overlay with manual Escape/Enter/Tab trap and textarea focus; compact custom overlay outside ModalShell.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/ReaderOverlay.tsx",
    mechanism: "custom focus allowlist",
    reason: "Reading Mode overlay with manual Escape/PageUp/PageDown/Tab focus trap and focus restore; custom reader surface outside ModalShell.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/RecallModal.tsx",
    mechanism: "useDialogFocus",
    reason: "Recall modal overlay outside ModalShell; adopts useDialogFocus and keeps recall-overlay/recall-modal classes.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/RewindModal.tsx",
    mechanism: "useDialogFocus + ConfirmDialog",
    reason: "Rewind modal overlay adopts useDialogFocus; destructive restore confirmation uses ConfirmDialog with rewind-confirm-overlay.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/Sidebar.tsx",
    mechanism: "useDialogFocus + ConfirmDialog",
    reason: "Inline rename dialog portal adopts useDialogFocus; delete-chat confirmation uses ConfirmDialog.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: true, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/Spotlight.tsx",
    mechanism: "custom focus allowlist",
    reason: "Spotlight command palette overlay with manual Escape/arrow/Tab trap and combobox/listbox semantics; documented custom overlay outside ModalShell.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/VisualCapture.tsx",
    mechanism: "custom focus allowlist",
    reason: "Visual Context Capture annotation overlay with custom Escape/tool shortcuts, card focus and annotation canvas; documented custom overlay outside ModalShell.",
    markers: { roleDialog: true, roleAlertdialog: false, ariaModal: true, portal: false, overlay: true, roleRegion: false },
  },
  {
    file: "src/components/chat/MessageItem.tsx",
    mechanism: "ModalShell via portal",
    reason: "Creates a portal only to wrap ModalShell for the compaction summary modal; no bespoke dialog markup.",
    markers: { roleDialog: false, roleAlertdialog: false, ariaModal: false, portal: true, overlay: false, roleRegion: false },
  },
];

// Required feature components that migrated their bespoke alertdialogs to ConfirmDialog (#12).
const REQUIRED_CONFIRM_DIALOG_CONSUMERS = [
  "src/components/SecretsVaultSettings.tsx",
  "src/components/AccessVaultSettings.tsx",
  "src/components/RemoteAccessSettings.tsx",
  "src/components/ModelRouterSettings.tsx",
  "src/components/RoutinesSettings.tsx",
  "src/components/PluginsSettings.tsx",
  "src/components/RewindModal.tsx",
];

// 3. Inline style allowlist: exact JSX style prop count per file (no new files, no growth,
// no stale counts). Counts include `style={{...}}` objects and dynamic `style={expr}` forms.
const INLINE_STYLE_ALLOWLIST = [
  {
    file: "src/App.tsx",
    count: 2,
    reason: "App root --nook-* palette CSS vars (nookStyle) and live theme-preview swatch gradient from active tokens.",
  },
  {
    file: "src/components/AppearanceSettings.tsx",
    count: 4,
    reason: "Active theme swatch preview colors from theme.tokens (bg/surface/accent/accentAlt).",
  },
  {
    file: "src/components/BrowserPanel.tsx",
    count: 1,
    reason: "Resizable browser panel width from persisted/current width state.",
  },
  {
    file: "src/components/ChronicleModal.tsx",
    count: 1,
    reason: "Tree-row indentation paddingLeft derived from node depth.",
  },
  {
    file: "src/components/ContextBreakdown.tsx",
    count: 7,
    reason: "Stacked context bar segment widths/insets and bucket legend colors from computed breakdown data.",
  },
  {
    file: "src/components/ContextRing.tsx",
    count: 1,
    reason: "Context meter fill width percentage and status tone color.",
  },
  {
    file: "src/components/FocusCoach.tsx",
    count: 1,
    reason: "Focus progress fill width percentage.",
  },
  {
    file: "src/components/HarnessSelect.tsx",
    count: 1,
    reason: "Portal listbox menu fixed-position placement (menuStyle from viewport measurement).",
  },
  {
    file: "src/components/IdeWorkbench.tsx",
    count: 8,
    reason: "Editor spacer heights, IDE font-size CSS var, active line/gutter overlay geometry.",
  },
  {
    file: "src/components/LogoMark.tsx",
    count: 1,
    reason: "Brand logo --logo-size CSS custom property from size prop.",
  },
  {
    file: "src/components/ModelRouterSettings.tsx",
    count: 1,
    reason: "Router usage progress bar fill width percentage.",
  },
  {
    file: "src/components/NookFigure.tsx",
    count: 19,
    reason: "Nook companion pose/eye/prop absolute positioning and rotation transforms.",
  },
  {
    file: "src/components/NookOffice.tsx",
    count: 1,
    reason: "Nook Office item dynamic x/y percentage coordinates.",
  },
  {
    file: "src/components/NookThemeEditor.tsx",
    count: 7,
    reason: "Live Nook palette preview CSS vars (nookThemeStyle) and preset swatch colors.",
  },
  {
    file: "src/components/Panels.tsx",
    count: 2,
    reason: "Compaction bar usage width and limit marker left position percentages.",
  },
  {
    file: "src/components/ProfileSwitcher.tsx",
    count: 4,
    reason: "Profile palette dots container (nookThemeStyle) and four --nook-* swatch dot backgrounds.",
  },
  {
    file: "src/components/ProfilesModal.tsx",
    count: 5,
    reason: "Profile palette swatch (nookThemeStyle) and four --nook-* palette dot backgrounds.",
  },
  {
    file: "src/components/ReaderOverlay.tsx",
    count: 1,
    reason: "Reader --reader-font-size CSS custom property (overlayStyle).",
  },
  {
    file: "src/components/Spinner.tsx",
    count: 1,
    reason: "Dynamic spinner width/height from size prop.",
  },
  {
    file: "src/components/SwarmBoard.tsx",
    count: 2,
    reason: "Swarm graph canvas dimensions and agent node absolute geometry.",
  },
  {
    file: "src/components/TerminalPanel.tsx",
    count: 1,
    reason: "Resizable terminal panel height clamp from current height state.",
  },
  {
    file: "src/components/ThemeStudio.tsx",
    count: 19,
    reason: "Live Theme Studio preview swatch/token colors from effective theme tokens (NOCTURNE fallbacks).",
  },
  {
    file: "src/components/TitleBar.tsx",
    count: 1,
    reason: "Updater progress fill width percentage.",
  },
  {
    file: "src/components/VisualCapture.tsx",
    count: 3,
    reason: "Capture stage aspect ratio, annotation text-popover position, and active color swatch.",
  },
  {
    file: "src/components/ui/ProgressBar.tsx",
    count: 3,
    reason: "Shared ProgressBar fill width percentage / barStyle merge and bare-mode fill width (primitive's public styling API).",
  },
];

// 4. Raw button classes containing "toggle" outside ui/Toggle.tsx. Standard `.toggle` class token
// itself is never allowed raw; these compound specialty/disclosure/action classes are documented
// with the semantics each raw button must keep.
const TOGGLE_BUTTON_ALLOWLIST = {
  "router-toggle": {
    semantics: "switch",
    reason: "Model Router custom router/guard/rule switch (role=switch, aria-checked).",
  },
  "router-rule-toggle": {
    semantics: "switch",
    reason: "Model Router per-rule switch paired with router-toggle (role=switch, aria-checked).",
  },
  "routine-toggle": {
    semantics: "switch",
    reason: "Routines custom enable switch (role=switch, aria-checked).",
  },
  "inbox-archived-toggle": {
    semantics: "switch",
    reason: "Inbox archived filter switch (role=switch, aria-checked).",
  },
  "perm-preset-toggle": {
    semantics: "pressed",
    reason: "Bash preset activation button with custom knob geometry and aria-pressed.",
  },
  "inbox-item-action": {
    semantics: "action",
    reason: "Shared Inbox row action icon-button class (done/insert/chat/copy/edit/archive/delete); action buttons are not switch controls, and the done button also carries inbox-toggle-done with aria-pressed.",
  },
  "inbox-toggle-done": {
    semantics: "pressed",
    reason: "Inbox item done action styling; keeps aria-pressed.",
  },
  "reader-toggle": {
    semantics: "pressed",
    reason: "Reader toolbar reading-option chip buttons; keep aria-pressed.",
  },
  "recall-filter-toggle": {
    semantics: "pressed",
    reason: "Recall scope filter chip buttons; keep aria-pressed.",
  },
  "context-breakdown-bucket-toggle": {
    semantics: "disclosure",
    reason: "Context bucket expand/collapse disclosure; keeps aria-expanded.",
  },
  "workspace-group-toggle": {
    semantics: "disclosure",
    reason: "Sidebar workspace group expand/collapse; keeps aria-expanded.",
  },
  "swarm-agent-toggle": {
    semantics: "disclosure",
    reason: "Swarm agent row expand/collapse; keeps aria-expanded.",
  },
  "whats-new-toggle": {
    semantics: "disclosure",
    reason: "What's New previous-release expand/collapse; keeps aria-expanded.",
  },
  "tool-card-toggle": {
    semantics: "disclosure",
    reason: "Tool card details expand/collapse; keeps aria-expanded.",
  },
  "composer-mode-toggle": {
    semantics: "action",
    reason: "Composer steer/follow-up mode cycle action button with changing label text; not a switch control.",
  },
  "mcp-tools-toggle": {
    semantics: "action",
    reason: "MCP tool list show-all/show-less link button; not a switch control.",
  },
  "plugin-toggle-btn": {
    semantics: "action",
    reason: "Plugin enable/disable text action button with aria-label; not a switch control.",
  },
};

const PRIMITIVE_BARREL_EXPORTS = ["SearchInput", "EmptyState", "ProgressBar", "Toggle", "ColorField"];

// Key consumers that must import from src/components/ui and render the primitive.
const PRIMITIVE_CONSUMERS = [
  { file: "src/components/SettingsModal.tsx", primitives: ["SearchInput", "EmptyState", "Toggle"] },
  { file: "src/components/HelpCenterModal.tsx", primitives: ["SearchInput", "EmptyState"] },
  { file: "src/components/RecallModal.tsx", primitives: ["SearchInput", "EmptyState"] },
  { file: "src/components/FlightRecorderModal.tsx", primitives: ["EmptyState"] },
  { file: "src/components/Panels.tsx", primitives: ["Badge", "EmptyState", "ProgressBar", "Toggle"] },
  { file: "src/components/SwarmPanel.tsx", primitives: ["EmptyState", "ProgressBar"] },
  { file: "src/components/ContextBreakdown.tsx", primitives: ["EmptyState", "ProgressBar"] },
  { file: "src/components/chat/ToolCard.tsx", primitives: ["ProgressBar"] },
  { file: "src/components/UpdatesSettings.tsx", primitives: ["ProgressBar"] },
  { file: "src/components/Sidebar.tsx", primitives: ["SearchInput", "EmptyState"] },
  { file: "src/components/ThemeStudio.tsx", primitives: ["ColorField"] },
  { file: "src/components/VoiceSettings.tsx", primitives: ["Toggle"] },
  { file: "src/components/AccessibilitySettings.tsx", primitives: ["Toggle"] },
];

// Local definitions of the shared primitives are forbidden outside ui/, except these two distinct
// EmptyState implementations (chat hero and local Git panel empty state).
const LOCAL_PRIMITIVE_EXCEPTIONS = [
  {
    file: "src/components/GitPanel.tsx",
    name: "EmptyState",
    reason: "Git panel local empty-state helper predating shared EmptyState; panel-specific copy/layout.",
  },
  {
    file: "src/components/chat/EmptyState.tsx",
    name: "EmptyState",
    reason: "Chat hero empty state (session launchpad), distinct from the generic EmptyState primitive.",
  },
];

// 5. Stable DOM/class contract registry (docs/design-inventory.md: do not rename).
// Every entry is verified against the actual emitter/CSS anchor source files;
// removing or renaming an attribute/class family fails the gate.
const STABLE_ATTRIBUTE_REGISTRY = [
  {
    id: "data-theme-id",
    reason: "Active theme id on root and .app; Theme Studio/Appearance/eval hook.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\broot\.dataset\.themeId\s*=\s*theme\.id\b/ },
      { file: "src/lib/theme-css.ts", pattern: /\bappElement\.dataset\.themeId\s*=\s*attrs\.themeId\b/ },
      { file: "src/App.tsx", pattern: /\bdata-theme-id=\{activeThemeId\}/ },
    ],
  },
  {
    id: "data-theme-source",
    reason: "Theme source (built-in/custom/nook) on root and .app; Theme Studio eval hook.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\broot\.dataset\.themeSource\s*=\s*theme\.source\b/ },
      { file: "src/lib/theme-css.ts", pattern: /\bappElement\.dataset\.themeSource\s*=\s*attrs\.themeSource\b/ },
    ],
  },
  {
    id: "data-theme-scheme",
    reason: "Emitted dark/light color scheme on root; tokens.css scheme selectors.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\broot\.dataset\.themeScheme\s*=\s*colorSchemeForTokens\(/ },
      { file: "src/styles/tokens.css", pattern: /html\[data-theme-scheme="light"\]/ },
    ],
  },
  {
    id: "data-theme-glow",
    reason: "Theme glow style on .app; theme-coverage off/strong overrides.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\bappElement\.dataset\.themeGlow\s*=\s*attrs\.themeGlow\b/ },
      { file: "src/styles/theme-coverage.css", pattern: /\.app\[data-theme-glow="off"\]/ },
    ],
  },
  {
    id: "data-theme-backdrop",
    reason: "Theme backdrop style on .app; theme-coverage solid/tinted/glass overrides.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\bappElement\.dataset\.themeBackdrop\s*=\s*attrs\.themeBackdrop\b/ },
      { file: "src/styles/theme-coverage.css", pattern: /\.app\[data-theme-backdrop="solid"\]/ },
    ],
  },
  {
    id: "data-theme-radius",
    reason: "Theme radius style emitted on .app from themeDataAttrs.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\bappElement\.dataset\.themeRadius\s*=\s*attrs\.themeRadius\b/ },
      { file: "src/lib/theme-css.ts", pattern: /\bthemeRadius:\s*style\.radius\b/ },
    ],
  },
  {
    id: "data-theme-surface-tone",
    reason: "Theme surface tone style emitted on .app from themeDataAttrs.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\bappElement\.dataset\.themeSurfaceTone\s*=\s*attrs\.themeSurfaceTone\b/ },
      { file: "src/lib/theme-css.ts", pattern: /\bthemeSurfaceTone:\s*style\.surfaceTone\b/ },
    ],
  },
  {
    id: "data-theme-accent-intensity",
    reason: "Theme accent intensity style emitted on .app from themeDataAttrs.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\bappElement\.dataset\.themeAccentIntensity\s*=\s*attrs\.themeAccentIntensity\b/ },
      { file: "src/lib/theme-css.ts", pattern: /\bthemeAccentIntensity:\s*style\.accentIntensity\b/ },
    ],
  },
  {
    id: "data-contrast",
    reason: "High-contrast preference on root/.app; settings-v3 high-contrast selectors.",
    anchors: [
      { file: "src/App.tsx", pattern: /\broot\.dataset\.contrast\s*=\s*contrast\b/ },
      { file: "src/App.tsx", pattern: /\bdata-contrast=\{contrast\}/ },
      { file: "src/styles/settings-v3.css", pattern: /html\[data-contrast="high"\]/ },
    ],
  },
  {
    id: "data-density",
    reason: "Density preference on root/.app; settings-v3 compact/spacious selectors.",
    anchors: [
      { file: "src/App.tsx", pattern: /\broot\.dataset\.density\s*=\s*density\b/ },
      { file: "src/App.tsx", pattern: /\bdata-density=\{density\}/ },
      { file: "src/styles/settings-v3.css", pattern: /\.app\[data-density="compact"\]/ },
    ],
  },
  {
    id: "data-focus-mode",
    reason: "Focus mode preference on root/.app; settings-v3 outline/dim selectors.",
    anchors: [
      { file: "src/App.tsx", pattern: /\broot\.dataset\.focusMode\s*=\s*focusMode\b/ },
      { file: "src/App.tsx", pattern: /\bdata-focus-mode=\{focusMode\}/ },
      { file: "src/styles/settings-v3.css", pattern: /\.app\[data-focus-mode="outline"\]/ },
    ],
  },
  {
    id: "data-reduced-motion",
    reason: "Reduced-motion preference on root; base.css global guard.",
    anchors: [
      { file: "src/App.tsx", pattern: /\broot\.dataset\.reducedMotion\s*=\s*reducedMotion\s*\?\s*"true"\s*:\s*"false"/ },
      { file: "src/styles/base.css", pattern: /html\[data-reduced-motion="true"\]\s*\*/ },
    ],
  },
  {
    id: "data-font-scale",
    reason: "Font scale preference on root and settings controls; tokens.css scale selectors.",
    anchors: [
      { file: "src/App.tsx", pattern: /\broot\.dataset\.fontScale\s*=\s*fontScale\b/ },
      { file: "src/components/AppearanceSettings.tsx", pattern: /\bdata-font-scale=\{scale\}/ },
      { file: "src/styles/tokens.css", pattern: /html\[data-font-scale="small"\]/ },
    ],
  },
  {
    id: "data-reading-mode",
    reason: "Reading mode prefs attribute emitted by readingCssAttrs and spread onto .app.",
    anchors: [
      { file: "src/lib/reading.ts", pattern: /["']data-reading-mode["']\s*:\s*prefs\.readingMode\b/ },
      { file: "src/App.tsx", pattern: /\{\.\.\.readingAttrs\}/ },
    ],
  },
  {
    id: "data-dyslexia-font",
    reason: "Dyslexia font prefs attribute emitted by readingCssAttrs and spread onto .app.",
    anchors: [
      { file: "src/lib/reading.ts", pattern: /["']data-dyslexia-font["']\s*:\s*prefs\.dyslexiaFont\b/ },
      { file: "src/App.tsx", pattern: /\{\.\.\.readingAttrs\}/ },
    ],
  },
  {
    id: "data-reading-width",
    reason: "Reading width prefs attribute emitted by readingCssAttrs and spread onto .app.",
    anchors: [
      { file: "src/lib/reading.ts", pattern: /["']data-reading-width["']\s*:\s*prefs\.readingWidth\b/ },
      { file: "src/App.tsx", pattern: /\{\.\.\.readingAttrs\}/ },
    ],
  },
  {
    id: "data-reading-line-height",
    reason: "Reading line-height prefs attribute emitted by readingCssAttrs and spread onto .app.",
    anchors: [
      { file: "src/lib/reading.ts", pattern: /["']data-reading-line-height["']\s*:\s*prefs\.readingLineHeight\b/ },
      { file: "src/App.tsx", pattern: /\{\.\.\.readingAttrs\}/ },
    ],
  },
  {
    id: "data-reading-letter-spacing",
    reason: "Reading letter-spacing prefs attribute emitted by readingCssAttrs and spread onto .app.",
    anchors: [
      { file: "src/lib/reading.ts", pattern: /["']data-reading-letter-spacing["']\s*:\s*prefs\.readingLetterSpacing\b/ },
      { file: "src/App.tsx", pattern: /\{\.\.\.readingAttrs\}/ },
    ],
  },
  {
    id: "data-bionic-reading",
    reason: "Bionic reading prefs attribute emitted by readingCssAttrs and spread onto .app.",
    anchors: [
      { file: "src/lib/reading.ts", pattern: /["']data-bionic-reading["']\s*:\s*prefs\.bionicReading\b/ },
      { file: "src/App.tsx", pattern: /\{\.\.\.readingAttrs\}/ },
    ],
  },
  {
    id: "data-reading-ruler",
    reason: "Reading ruler prefs attribute emitted by readingCssAttrs and spread onto .app.",
    anchors: [
      { file: "src/lib/reading.ts", pattern: /["']data-reading-ruler["']\s*:\s*prefs\.readingRuler\b/ },
      { file: "src/App.tsx", pattern: /\{\.\.\.readingAttrs\}/ },
    ],
  },
  {
    id: "data-nook-profile",
    reason: "Active profile id on .app for per-profile Nook palette styles.",
    anchors: [{ file: "src/App.tsx", pattern: /\bdata-nook-profile=\{nook\.profileId\}/ }],
  },
  {
    id: "data-nook-custom",
    reason: "Custom Nook palette marker on .app.",
    anchors: [{ file: "src/App.tsx", pattern: /\bdata-nook-custom=\{nook\.custom\s*\?\s*"true"\s*:\s*"false"\}/ }],
  },
  {
    id: "data-ui-language",
    reason: "Active UI language on .app for locale-aware styling/evals.",
    anchors: [{ file: "src/App.tsx", pattern: /\bdata-ui-language=\{uiLanguage\}/ }],
  },
  {
    id: "data-ui-dir",
    reason: "Active UI direction (ltr/rtl) on .app.",
    anchors: [{ file: "src/App.tsx", pattern: /\bdata-ui-dir=\{uiDir\}/ }],
  },
  {
    id: "data-focus-session",
    reason: "Focus session state on root/.app; focus.css dims chrome during focus sessions.",
    anchors: [
      { file: "src/App.tsx", pattern: /\broot\.dataset\.focusSession\s*=\s*focusSessionActive\b/ },
      { file: "src/App.tsx", pattern: /\bdata-focus-session=\{focusSessionActive\}/ },
      { file: "src/styles/focus.css", pattern: /\[data-focus-session="true"\]/ },
    ],
  },
  {
    id: "data-theme-preview",
    reason: "Theme preview marker on root; BrowserPanel observes preview state.",
    anchors: [
      { file: "src/lib/theme-css.ts", pattern: /\broot\.dataset\.themePreview\s*=\s*"true"/ },
      { file: "src/components/BrowserPanel.tsx", pattern: /attributeFilter:\s*\["data-theme-preview"\]/ },
    ],
  },
  {
    id: "data-settings-section",
    reason: "Settings section anchor used by search/hash navigation and settings evals.",
    anchors: [
      { file: "src/components/SettingsModal.tsx", pattern: /\bdata-settings-section=\{/ },
      { file: "src/components/AppearanceSettings.tsx", pattern: /\bdata-settings-section="themes"/ },
    ],
  },
  {
    id: "data-sidebar-quick",
    reason: "Sidebar quick-action id hook.",
    anchors: [{ file: "src/components/Sidebar.tsx", pattern: /\bdata-sidebar-quick=\{action\.id\}/ }],
  },
  {
    id: "data-compaction-note",
    reason: "Compaction note marker in chat transcript.",
    anchors: [{ file: "src/components/chat/MessageItem.tsx", pattern: /\bdata-compaction-note="true"/ }],
  },
  {
    id: "data-titlebar-update",
    reason: "TitleBar updater status/action hook.",
    anchors: [{ file: "src/components/TitleBar.tsx", pattern: /\bdata-titlebar-update\b/ }],
  },
  {
    id: "data-reader-overlay",
    reason: "Reader overlay marker consumed by reader/accessibility evals.",
    anchors: [{ file: "src/components/ReaderOverlay.tsx", pattern: /\bdata-reader-overlay="true"/ }],
  },
  {
    id: "data-theme-active-badge",
    reason: "Active theme badge hook in Appearance settings.",
    anchors: [{ file: "src/components/AppearanceSettings.tsx", pattern: /\bdata-theme-active-badge\b/ }],
  },
];

const STABLE_CLASS_CONTRACTS = [
  { prefix: "composer", css: "src/styles/signature.css", tsx: ["src/components/Composer.tsx"], reason: "Composer chrome and toolbar." },
  { prefix: "chip-select", css: "src/styles/signature.css", tsx: ["src/components/ChipSelect.tsx"], reason: "ChipSelect custom dropdown." },
  { prefix: "topbar", css: "src/styles/signature.css", tsx: ["src/components/TopBar.tsx"], reason: "TopBar chrome." },
  { prefix: "titlebar", css: "src/styles/app.css", tsx: ["src/components/TitleBar.tsx"], reason: "TitleBar chrome." },
  { prefix: "session", css: "src/styles/signature.css", tsx: ["src/components/Sidebar.tsx"], reason: "Sidebar session list/items." },
  { prefix: "todo-strip", css: "src/styles/signature.css", tsx: ["src/components/TodoStrip.tsx"], reason: "TodoStrip widget." },
  { prefix: "modal", css: "src/styles/app.css", tsx: ["src/components/ModalHost.tsx"], reason: "Shared modal shell/modal host." },
  { prefix: "settings", css: "src/styles/settings-v3.css", tsx: ["src/components/SettingsModal.tsx"], reason: "Settings modal sections/controls." },
  { prefix: "language", css: "src/styles/settings.css", tsx: ["src/components/LanguageSettings.tsx"], reason: "Language settings section." },
  { prefix: "appearance", css: "src/styles/app.css", tsx: ["src/components/AppearanceSettings.tsx"], reason: "Appearance settings section." },
  { prefix: "perm", css: "src/styles/settings.css", tsx: ["src/components/permissions/BashPresetsSection.tsx"], reason: "Permission/sandbox settings rows." },
  { prefix: "updates", css: "src/styles/updater.css", tsx: ["src/components/UpdatesSettings.tsx"], reason: "Updates settings section." },
  { prefix: "voice", css: "src/styles/voice.css", tsx: ["src/components/VoiceSettings.tsx"], reason: "Voice/STT settings section." },
  { prefix: "remote", css: "src/styles/remote.css", tsx: ["src/components/RemoteAccessSettings.tsx"], reason: "Remote access settings section." },
  { prefix: "routine", css: "src/styles/routines.css", tsx: ["src/components/RoutinesSettings.tsx"], reason: "Routines settings section." },
  { prefix: "router", css: "src/styles/model-router.css", tsx: ["src/components/ModelRouterSettings.tsx"], reason: "Model router settings section." },
  { prefix: "vault", css: "src/styles/secrets-vault.css", tsx: ["src/components/SecretsVaultSettings.tsx"], reason: "Secrets vault settings section." },
  { prefix: "access-vault", css: "src/styles/access-vault.css", tsx: ["src/components/AccessVaultSettings.tsx"], reason: "SSH/FTP access vault settings section." },
  { prefix: "plugins", css: "src/styles/plugins.css", tsx: ["src/components/PluginsSettings.tsx"], reason: "Plugins settings section." },
  { prefix: "plugin-confirm-dialog", css: "src/styles/plugins.css", tsx: ["src/components/PluginsSettings.tsx"], reason: "Plugin delete ConfirmDialog class hook." },
  { prefix: "plugin-card", css: "src/styles/plugins.css", tsx: ["src/components/PluginsSettings.tsx"], reason: "Plugin card markup." },
  { prefix: "profile", css: "src/styles/app.css", tsx: ["src/components/ProfileSwitcher.tsx", "src/components/ProfilesModal.tsx"], reason: "Profile switcher/modal contracts." },
  { prefix: "nook", css: "src/styles/signature.css", tsx: ["src/components/NookFigure.tsx"], reason: "Nook companion figure/states." },
  { prefix: "nook-preset", css: "src/styles/app.css", tsx: ["src/components/NookThemeEditor.tsx"], reason: "Nook palette preset chips." },
  { prefix: "nook-color", css: "src/styles/app.css", tsx: ["src/components/NookThemeEditor.tsx"], reason: "Nook palette color fields." },
  { prefix: "recall", css: "src/styles/signature.css", tsx: ["src/components/RecallModal.tsx"], reason: "Recall modal." },
  { prefix: "rewind", css: "src/styles/signature.css", tsx: ["src/components/RewindModal.tsx"], reason: "Rewind modal." },
  { prefix: "flight", css: "src/styles/signature.css", tsx: ["src/components/FlightRecorderModal.tsx"], reason: "Flight Recorder modal." },
  { prefix: "spotlight", css: "src/styles/spotlight.css", tsx: ["src/components/Spotlight.tsx"], reason: "Spotlight command palette." },
  { prefix: "quick-capture", css: "src/styles/spotlight.css", tsx: ["src/components/QuickCapture.tsx"], reason: "Quick Capture HUD." },
  { prefix: "inbox", css: "src/styles/spotlight.css", tsx: ["src/components/InboxModal.tsx"], reason: "Inbox modal." },
  { prefix: "visual", css: "src/styles/visual-capture.css", tsx: ["src/components/VisualCapture.tsx"], reason: "Visual Context Capture overlay." },
  { prefix: "focus", css: "src/styles/focus.css", tsx: ["src/components/FocusCoach.tsx"], reason: "Focus coach/session UI." },
  { prefix: "ide", css: "src/styles/ide.css", tsx: ["src/components/IdeWorkbench.tsx"], reason: "IDE workbench." },
  { prefix: "swarm", css: "src/styles/signature.css", tsx: ["src/components/SwarmPanel.tsx"], reason: "Swarm panel/board." },
  { prefix: "office", css: "src/styles/signature.css", tsx: ["src/components/NookOffice.tsx"], reason: "Nook Office scene." },
  { prefix: "nook-office", css: "src/styles/signature.css", tsx: ["src/components/NookOffice.tsx"], reason: "Nook Office container/state hook." },
  { prefix: "git", css: "src/styles/app.css", tsx: ["src/components/GitPanel.tsx"], reason: "Git panel/diff UI." },
  { prefix: "browser", css: "src/styles/signature.css", tsx: ["src/components/BrowserPanel.tsx"], reason: "Embedded browser panel." },
  { prefix: "stage", css: "src/styles/signature.css", tsx: ["src/components/StageModal.tsx"], reason: "Stage modal." },
  { prefix: "chronicle", css: "src/styles/signature.css", tsx: ["src/components/ChronicleModal.tsx"], reason: "Chronicle modal." },
  { prefix: "theme-studio", css: "src/styles/app.css", tsx: ["src/components/ThemeStudio.tsx"], reason: "Theme Studio modal." },
  { prefix: "theme-preview", css: "src/styles/app.css", tsx: ["src/App.tsx"], reason: "Live theme preview bar/swatches." },
  { prefix: "help", css: "src/styles/help.css", tsx: ["src/components/HelpCenterModal.tsx"], reason: "Help center modal." },
  { prefix: "onboarding", css: "src/styles/help.css", tsx: ["src/components/OnboardingWizard.tsx"], reason: "Onboarding wizard." },
  { prefix: "whats-new", css: "src/styles/help.css", tsx: ["src/components/WhatsNewModal.tsx"], reason: "What's New modal." },
  { prefix: "reader", css: "src/styles/accessibility.css", tsx: ["src/components/ReaderOverlay.tsx"], reason: "Reading Mode overlay." },
  { prefix: "a11y", css: "src/styles/accessibility.css", tsx: ["src/components/AccessibilitySettings.tsx"], reason: "Accessibility settings section." },
  { prefix: "topbar-git-stats", css: "src/styles/app.css", tsx: ["src/components/TopBar.tsx"], reason: "TopBar git stats pill." },
  { prefix: "git-total-stats", css: "src/styles/app.css", tsx: ["src/components/GitPanel.tsx"], reason: "Git panel total stats." },
  { prefix: "sidebar-quick", css: "src/styles/app.css", tsx: ["src/components/Sidebar.tsx"], reason: "Sidebar quick actions." },
  { prefix: "compaction-note", css: "src/styles/app.css", tsx: ["src/components/chat/MessageItem.tsx"], reason: "Compaction note transcript card." },
  { prefix: "titlebar-update", css: "src/styles/updater.css", tsx: ["src/components/TitleBar.tsx"], reason: "TitleBar updater status/action." },
];

// ---------------------------------------------------------------------------
// 1. Native browser dialog baseline
// ---------------------------------------------------------------------------
const dialogCallRe = /(?<![.\w$])(?:(window|globalThis|self)\s*(?:\?\.|\.)\s*)?(confirm|alert|prompt)\s*(?:\?\.\s*)?\(/g;
const dialogActual = new Map();
const dialogTotals = { confirm: 0, alert: 0, prompt: 0, window: 0, bare: 0, otherPrefix: 0 };

const nativeCallsInLine = (record, lineNumber) => {
  if (!record) return [];
  const lineText = record.maskedSource.split("\n")[lineNumber - 1] || "";
  const hits = [];
  for (const match of lineText.matchAll(new RegExp(dialogCallRe.source, "g"))) {
    const before = lineText.slice(0, match.index);
    if (/(?:^|[^\w$])(?:async\s+)?function\s*\*?\s*$/.test(before)) continue;
    hits.push({ prefix: match[1] || null, method: match[2] });
  }
  return hits;
};

for (const record of records) {
  const counts = { confirm: 0, alert: 0, prompt: 0, window: 0, bare: 0, otherPrefix: 0 };
  for (const match of record.stripped.matchAll(dialogCallRe)) {
    const before = record.stripped.slice(0, match.index);
    // Ignore function declarations named confirm/alert/prompt; only calls count.
    if (/(?:^|[^\w$])(?:async\s+)?function\s*\*?\s*$/.test(before)) continue;
    const prefix = match[1] || null;
    const method = match[2];
    counts[method] += 1;
    if (prefix === "window") counts.window += 1;
    else if (prefix === null) counts.bare += 1;
    else counts.otherPrefix += 1;
  }
  if (counts.confirm + counts.alert + counts.prompt > 0) {
    dialogActual.set(record.rel, counts);
    for (const key of Object.keys(dialogTotals)) dialogTotals[key] += counts[key];
  }
}

const nativeSourceLines = new Map();
for (const record of records) {
  const lineCount = record.maskedSource.split("\n").length;
  const locations = [];
  for (let line = 1; line <= lineCount; line += 1) {
    const hits = nativeCallsInLine(record, line);
    if (hits.length > 0) locations.push({ line, hits });
  }
  if (locations.length > 0) nativeSourceLines.set(record.rel, locations);
}
const sourceLineNote = (file) => {
  const locations = nativeSourceLines.get(file) || [];
  if (locations.length === 0) return "";
  return ` at ${locations.map(({ line, hits }) => `${file}:${line} (${hits.map((hit) => `${hit.prefix || "bare"}.${hit.method}`).join(", ")})`).join(", ")}`;
};

const nativeAllowByFile = new Map();
for (const entry of NATIVE_DIALOG_ALLOWLIST) {
  if (nativeAllowByFile.has(entry.file)) {
    ok(false, `duplicate native dialog allowlist entry: ${entry.file}`);
  }
  nativeAllowByFile.set(entry.file, entry);
  const expectedTotal = entry.counts.confirm + entry.counts.alert + entry.counts.prompt;
  ok(
    Array.isArray(entry.lines) &&
      entry.lines.length === expectedTotal &&
      entry.lines.every((line, index, arr) => Number.isInteger(line) && line > 0 && (index === 0 || line > arr[index - 1])),
    `native dialog allowlist line context for ${entry.file} must list ${expectedTotal} strictly ascending baseline line(s)`,
  );
  ok(Boolean(entry.reason && entry.reason.trim()), `native dialog allowlist entry ${entry.file} needs a reason`);
  ok(
    Number.isInteger(entry.counts.confirm) && Number.isInteger(entry.counts.alert) && Number.isInteger(entry.counts.prompt),
    `native dialog allowlist counts for ${entry.file} must be integers`,
  );
  const record = byFile.get(entry.file);
  ok(Boolean(record), `native dialog allowlist file is missing: ${entry.file}`);
  if (record && Array.isArray(entry.lines)) {
    const lineMethodCounts = { confirm: 0, alert: 0, prompt: 0 };
    const missingLineHits = [];
    const nonWindowPrefixes = [];
    for (const line of entry.lines) {
      const hits = nativeCallsInLine(record, line);
      if (hits.length === 0) missingLineHits.push(`${entry.file}:${line}`);
      for (const hit of hits) {
        lineMethodCounts[hit.method] += 1;
        if (hit.prefix !== "window") nonWindowPrefixes.push(`${entry.file}:${line}:${hit.prefix || "bare"}.${hit.method}`);
      }
    }
    ok(
      missingLineHits.length === 0,
      `native dialog allowlist line context is stale/misaligned (no native dialog call on listed line(s)): ${missingLineHits.join(", ")}`,
    );
    ok(
      lineMethodCounts.confirm === entry.counts.confirm &&
        lineMethodCounts.alert === entry.counts.alert &&
        lineMethodCounts.prompt === entry.counts.prompt,
      `native dialog allowlist line context method counts mismatch for ${entry.file}: expected ${JSON.stringify(entry.counts)}, lines give ${JSON.stringify(lineMethodCounts)}`,
    );
    ok(
      nonWindowPrefixes.length === 0,
      `native dialog allowlist line context must point at explicit window.* calls: ${nonWindowPrefixes.join(", ")}`,
    );
  }
}

for (const [file, counts] of dialogActual) {
  if (!nativeAllowByFile.has(file)) {
    ok(
      false,
      `unapproved native dialog call(s) in ${file}${sourceLineNote(file)}: confirm=${counts.confirm}, alert=${counts.alert}, prompt=${counts.prompt} (add explicit baseline entry only if intended)`,
    );
  }
}

for (const entry of NATIVE_DIALOG_ALLOWLIST) {
  const actual = dialogActual.get(entry.file) || { confirm: 0, alert: 0, prompt: 0, window: 0, bare: 0, otherPrefix: 0 };
  const expected = entry.counts;
  const actualTotal = actual.confirm + actual.alert + actual.prompt;
  const expectedTotal = expected.confirm + expected.alert + expected.prompt;
  const note = sourceLineNote(entry.file);
  if (actualTotal === 0) {
    ok(false, `stale native dialog allowlist entry (no calls remain): ${entry.file}`);
  } else if (actualTotal < expectedTotal) {
    ok(
      false,
      `stale native dialog allowlist count for ${entry.file}: expected ${JSON.stringify(expected)}, got ${JSON.stringify({ confirm: actual.confirm, alert: actual.alert, prompt: actual.prompt })} (removal requires updating baseline)${note}`,
    );
  } else if (actualTotal > expectedTotal) {
    ok(
      false,
      `unapproved new native dialog call(s) in ${entry.file}: expected ${JSON.stringify(expected)}, got ${JSON.stringify({ confirm: actual.confirm, alert: actual.alert, prompt: actual.prompt })}${note}`,
    );
  } else {
    ok(
      actual.confirm === expected.confirm && actual.alert === expected.alert && actual.prompt === expected.prompt,
      `native dialog method mismatch for ${entry.file}: expected ${JSON.stringify(expected)}, got ${JSON.stringify({ confirm: actual.confirm, alert: actual.alert, prompt: actual.prompt })}${note}`,
    );
  }
}

ok(
  dialogTotals.alert === 0 && dialogTotals.prompt === 0,
  `window.alert()/window.prompt() calls are not allowlisted: alert=${dialogTotals.alert}, prompt=${dialogTotals.prompt}`,
);
ok(
  dialogTotals.bare === 0 && dialogTotals.otherPrefix === 0,
  `bare/global native dialog calls are not allowlisted (use explicit window.confirm only where baseline permits): bare=${dialogTotals.bare}, otherPrefix=${dialogTotals.otherPrefix}`,
);
ok(
  dialogTotals.confirm === dialogTotals.window,
  `all allowlisted native dialog calls must be explicit window.confirm(...): window=${dialogTotals.window}, confirm=${dialogTotals.confirm}`,
);
const expectedNativeTotal = NATIVE_DIALOG_ALLOWLIST.reduce(
  (sum, entry) => sum + entry.counts.confirm + entry.counts.alert + entry.counts.prompt,
  0,
);
ok(
  dialogTotals.confirm + dialogTotals.alert + dialogTotals.prompt === expectedNativeTotal,
  `native dialog actual total must equal allowlist total (${expectedNativeTotal})`,
);

// ---------------------------------------------------------------------------
// 2. Modal / dialog / portal registry and ConfirmDialog contracts
// ---------------------------------------------------------------------------
const dialogMarkers = new Map();
const overlayTokensByFile = new Map();
const confirmRenderers = new Set();

for (const record of records) {
  if (!record.isTsx) continue;
  const markers = {
    roleDialog: false,
    roleAlertdialog: false,
    ariaModal: false,
    portal: /\bcreatePortal\s*\(/.test(record.stripped),
    overlay: false,
    roleRegion: false,
  };
  const overlayTokens = new Set();
  for (const element of record.elements) {
    if (element.props.role === '"dialog"') markers.roleDialog = true;
    if (element.props.role === '"alertdialog"') markers.roleAlertdialog = true;
    if (Object.prototype.hasOwnProperty.call(element.props, "aria-modal")) markers.ariaModal = true;
    if (element.props.role === '"region"') markers.roleRegion = true;
    if (element.tag === "ConfirmDialog") confirmRenderers.add(record.rel);
    for (const token of staticClassTokens(element.props.className)) {
      const lower = token.toLowerCase();
      if (
        /(?:^|-)overlay(?:-|$)/.test(lower) &&
        !lower.startsWith("has-") &&
        !lower.startsWith("is-")
      ) {
        markers.overlay = true;
        overlayTokens.add(token);
      }
    }
  }
  dialogMarkers.set(record.rel, markers);
  overlayTokensByFile.set(record.rel, overlayTokens);
}

const foundSurfaceFiles = new Set();
for (const [file, markers] of dialogMarkers) {
  if (markers.roleDialog || markers.roleAlertdialog || markers.ariaModal || markers.portal || markers.overlay) {
    foundSurfaceFiles.add(file);
  }
}

const registryFiles = new Set(DIALOG_REGISTRY.map((entry) => entry.file));
const duplicateRegistry = DIALOG_REGISTRY.map((entry) => entry.file).filter((file, index, arr) => arr.indexOf(file) !== index);
ok(duplicateRegistry.length === 0, `duplicate dialog registry entries: ${[...new Set(duplicateRegistry)].join(", ")}`);

const unregisteredSurfaces = [...foundSurfaceFiles].filter((file) => !registryFiles.has(file));
ok(
  unregisteredSurfaces.length === 0,
  `unregistered dialog/portal/overlay surface(s) (register with verified mechanism or migrate to ModalShell/ConfirmDialog/useDialogFocus): ${unregisteredSurfaces.join(", ")}`,
);
const staleRegistryEntries = DIALOG_REGISTRY.map((entry) => entry.file).filter((file) => !foundSurfaceFiles.has(file));
ok(
  staleRegistryEntries.length === 0,
  `stale dialog registry entry/entries (no raw dialog surface found): ${staleRegistryEntries.join(", ")}`,
);

const focusCallChecks = (file, reason) => {
  const record = byFile.get(file);
  if (!record) return;
  ok(hasImport(record, "useDialogFocus", "dialog-focus"), `${file} must import useDialogFocus from dialog-focus (${reason})`);
  ok(/\buseDialogFocus\s*\(/.test(record.stripped), `${file} must call useDialogFocus(...) (${reason})`);
};

for (const entry of DIALOG_REGISTRY) {
  const record = byFile.get(entry.file);
  ok(Boolean(record), `dialog registry entry file is missing: ${entry.file}`);
  if (!record) continue;
  ok(Boolean(entry.mechanism && entry.mechanism.trim()), `dialog registry entry ${entry.file} needs a mechanism`);
  ok(Boolean(entry.reason && entry.reason.trim()), `dialog registry entry ${entry.file} needs a reason`);

  const actual = dialogMarkers.get(entry.file) || {
    roleDialog: false,
    roleAlertdialog: false,
    ariaModal: false,
    portal: false,
    overlay: false,
    roleRegion: false,
  };
  const flagMismatch = Object.entries(entry.markers).filter(([key, expected]) => actual[key] !== expected);
  ok(
    flagMismatch.length === 0,
    `dialog registry markers changed for ${entry.file}: expected ${JSON.stringify(entry.markers)}, got ${JSON.stringify(actual)}`,
  );

  if (entry.mechanism.includes("useDialogFocus")) {
    focusCallChecks(entry.file, entry.reason);
  }
  if (entry.file === "src/components/ModalShell.tsx") {
    ok(hasImport(record, "useDialogLayer", "dialog-focus"), "ModalShell must import useDialogLayer from dialog-focus");
    ok(/\buseDialogLayer\s*\(/.test(record.stripped), "ModalShell must call useDialogLayer(...)");
  }
  if (entry.file === "src/components/chat/MessageItem.tsx") {
    ok(hasImport(record, "ModalShell", "ModalShell") && hasJsxTag(record, "ModalShell"), "MessageItem portal must wrap ModalShell (no bespoke dialog markup)");
  }
  if (entry.file === "src/components/HarnessSelect.tsx") {
    ok(hasJsxRole(record, "listbox"), "HarnessSelect portal must remain a role=listbox popover, not a dialog");
    ok(!actual.roleDialog && !actual.roleAlertdialog && !actual.ariaModal, "HarnessSelect must not become a dialog surface");
  }
  if (entry.file === "src/App.tsx") {
    const tokens = overlayTokensByFile.get(entry.file) || new Set();
    ok(tokens.has("ide-overlay") && hasJsxRole(record, "region"), "App ide-overlay must remain a role=region layout overlay, not a dialog");
  }
  if (entry.file === "src/components/Spotlight.tsx" || entry.file === "src/components/QuickCapture.tsx") {
    ok(
      hasKeyComparison(record, "Escape") && hasKeyComparison(record, "Tab"),
      `${entry.file} custom focus allowlist must keep manual Escape + Tab handling`,
    );
  }
  if (entry.file === "src/components/PermissionPrompt.tsx") {
    ok(
      hasAddEventListener(record, "keydown") &&
        hasKeyComparison(record, "Escape") &&
        hasKeyComparison(record, "Tab", ["!==", "!="]),
      "PermissionPrompt custom focus allowlist must keep global keydown Escape/Tab trap",
    );
  }
  if (entry.file === "src/components/ReaderOverlay.tsx") {
    ok(
      hasKeyComparison(record, "Escape") && hasKeyComparison(record, "Tab", ["!==", "!="]),
      "ReaderOverlay custom focus allowlist must keep manual Escape + Tab trap",
    );
  }
  if (entry.file === "src/components/VisualCapture.tsx") {
    ok(hasKeyComparison(record, "Escape"), "VisualCapture custom focus allowlist must keep Escape handling");
  }
  if (entry.file === "src/components/IdeWorkbench.tsx") {
    ok(
      hasIdent(record, "handleQuickDialogKeyDown") &&
        hasKeyComparison(record, "Escape") &&
        hasKeyComparison(record, "Tab"),
      "IdeWorkbench quick-open custom focus allowlist must keep handleQuickDialogKeyDown Escape/Tab handling",
    );
  }
}

// Only ConfirmDialog may render role="alertdialog". PermissionPrompt uses role="dialog" and is tracked
// in the registry; any other bespoke alertdialog fails.
const alertDialogFiles = [...dialogMarkers.entries()]
  .filter(([, markers]) => markers.roleAlertdialog)
  .map(([file]) => file)
  .sort();
ok(
  alertDialogFiles.length === 1 && alertDialogFiles[0] === "src/components/ConfirmDialog.tsx",
  `role=alertdialog may only be rendered by ConfirmDialog (found: ${alertDialogFiles.join(", ") || "none"})`,
);

const bespokeConfirmMarkup = [];
for (const record of records) {
  if (!record.isTsx) continue;
  for (const element of record.elements) {
    for (const [propName, value] of Object.entries(element.props)) {
      if (typeof value !== "string") continue;
      const tokens = staticClassTokens(value);
      const badToken = tokens.find((token) => /confirm-(?:dialog|overlay|backdrop)/i.test(token));
      if (badToken && element.tag !== "ConfirmDialog") {
        const line = findSourceLine(record, badToken);
        bespokeConfirmMarkup.push(`${record.rel}${line ? `:${line}` : ""}: <${element.tag} ${propName}>`);
      }
    }
  }
}
ok(
  bespokeConfirmMarkup.length === 0,
  `bespoke confirm-dialog/overlay class markup outside ConfirmDialog: ${bespokeConfirmMarkup.join(", ")}`,
);

for (const file of REQUIRED_CONFIRM_DIALOG_CONSUMERS) {
  const record = byFile.get(file);
  ok(Boolean(record), `required ConfirmDialog consumer file is missing: ${file}`);
  if (!record) continue;
  ok(
    hasImport(record, "ConfirmDialog", "ConfirmDialog") && hasJsxTag(record, "ConfirmDialog"),
    `${file} must import and render the shared ConfirmDialog primitive`,
  );
}
for (const file of [...confirmRenderers].sort()) {
  const record = byFile.get(file);
  ok(
    Boolean(record) && hasImport(record, "ConfirmDialog", "ConfirmDialog"),
    `${file} renders ConfirmDialog but must import it from ConfirmDialog`,
  );
}

// ---------------------------------------------------------------------------
// 3. Inline style ban allowlist
// ---------------------------------------------------------------------------
const styleActual = new Map();
let styleTotals = { total: 0, object: 0, expression: 0 };
for (const record of records) {
  if (!record.isTsx) continue;
  let object = 0;
  let expression = 0;
  for (const element of record.elements) {
    if (!Object.prototype.hasOwnProperty.call(element.props, "style")) continue;
    const value = element.props.style || "";
    if (value.trim().startsWith("{")) object += 1;
    else expression += 1;
  }
  if (object + expression > 0) {
    styleActual.set(record.rel, { total: object + expression, object, expression });
    styleTotals.total += object + expression;
    styleTotals.object += object;
    styleTotals.expression += expression;
  }
}

const styleAllowByFile = new Map();
for (const entry of INLINE_STYLE_ALLOWLIST) {
  if (styleAllowByFile.has(entry.file)) ok(false, `duplicate inline style allowlist entry: ${entry.file}`);
  styleAllowByFile.set(entry.file, entry);
  ok(Number.isInteger(entry.count) && entry.count > 0, `inline style allowlist count for ${entry.file} must be a positive integer`);
  ok(Boolean(entry.reason && entry.reason.trim()), `inline style allowlist entry ${entry.file} needs a reason`);
}

for (const [file, actual] of styleActual) {
  if (!styleAllowByFile.has(file)) {
    ok(
      false,
      `unregistered inline style(s) in ${file}: ${actual.total} JSX style prop(s) (${actual.object} object, ${actual.expression} expression); use CSS classes/tokens or document a baseline exception`,
    );
  }
}

for (const entry of INLINE_STYLE_ALLOWLIST) {
  const actual = styleActual.get(entry.file);
  if (!actual) {
    ok(false, `stale inline style allowlist entry (no JSX style props remain): ${entry.file}`);
    continue;
  }
  if (actual.total > entry.count) {
    ok(
      false,
      `inline style count grew in ${entry.file}: baseline ${entry.count}, now ${actual.total} (${actual.object} object, ${actual.expression} expression)`,
    );
  } else if (actual.total < entry.count) {
    ok(
      false,
      `stale inline style allowlist count in ${entry.file}: baseline ${entry.count}, now ${actual.total} (removal requires updating baseline)`,
    );
  } else {
    ok(true, `inline style allowlist match: ${entry.file} (${actual.total})`);
  }
}

const expectedStyleTotal = INLINE_STYLE_ALLOWLIST.reduce((sum, entry) => sum + entry.count, 0);
ok(
  styleTotals.total === expectedStyleTotal,
  `inline style actual total (${styleTotals.total}) must equal allowlist total (${expectedStyleTotal})`,
);

// ---------------------------------------------------------------------------
// 4. Canonical primitives, toggle/confirm contracts
// ---------------------------------------------------------------------------
const exactToggleViolations = [];
const rawToggleButtons = [];
for (const record of records) {
  if (!record.isTsx) continue;
  for (const element of record.elements) {
    const tokens = staticClassTokens(element.props.className);
    const isPrimitiveFile = record.rel === "src/components/ui/Toggle.tsx";
    if (tokens.includes("toggle") && !isPrimitiveFile) {
      const line = findSourceLine(record, "toggle");
      exactToggleViolations.push(`${record.rel}${line ? `:${line}` : ""}: <${element.tag} className="${tokens.join(" ")}">`);
    }
    if (element.tag === '"button"' && !isPrimitiveFile) {
      const toggleTokens = tokens.filter((token) => /toggle/i.test(token) || token === "inbox-item-action");
      if (toggleTokens.length > 0) {
        const uniqueTokens = [...new Set(toggleTokens)];
        rawToggleButtons.push({
          file: record.rel,
          line: findSourceLine(record, uniqueTokens[0]),
          tokens: uniqueTokens,
          element,
        });
      }
    }
  }
}
ok(
  exactToggleViolations.length === 0,
  `raw .toggle markup outside ui/Toggle.tsx must use the Toggle primitive: ${exactToggleViolations.join(", ")}`,
);

const observedToggleTokens = new Map();
for (const button of rawToggleButtons) {
  for (const token of button.tokens) {
    const list = observedToggleTokens.get(token) || [];
    list.push(button);
    observedToggleTokens.set(token, list);
  }
}
for (const token of observedToggleTokens.keys()) {
  if (!Object.prototype.hasOwnProperty.call(TOGGLE_BUTTON_ALLOWLIST, token)) {
    ok(
      false,
      `unapproved raw button toggle class "${token}" (use ui/Toggle for .toggle switches or add a documented allowlist entry): ${observedToggleTokens
        .get(token)
        .map((button) => `${button.file}${button.line ? `:${button.line}` : ""}`)
        .join(", ")}`,
    );
  }
}
for (const [token, config] of Object.entries(TOGGLE_BUTTON_ALLOWLIST)) {
  const uses = observedToggleTokens.get(token) || [];
  ok(uses.length > 0, `stale raw toggle button allowlist entry "${token}" (no raw <button> uses it; update the baseline)`);
  for (const { file, line, element } of uses) {
    const hasAriaChecked = Object.prototype.hasOwnProperty.call(element.props, "aria-checked");
    const hasAriaPressed = Object.prototype.hasOwnProperty.call(element.props, "aria-pressed");
    const hasAriaExpanded = Object.prototype.hasOwnProperty.call(element.props, "aria-expanded");
    let semanticOk = true;
    let expected = "";
    if (config.semantics === "switch") {
      semanticOk = element.props.role === '"switch"' && hasAriaChecked;
      expected = 'role="switch" + aria-checked';
    } else if (config.semantics === "pressed") {
      semanticOk = hasAriaPressed;
      expected = "aria-pressed";
    } else if (config.semantics === "disclosure") {
      semanticOk = hasAriaExpanded;
      expected = "aria-expanded";
    }
    ok(
      semanticOk,
      `raw button "${token}" in ${file}${line ? `:${line}` : ""} must keep ${expected || "action-button semantics"} (${config.reason})`,
    );
  }
}

// `.btn-accent` canonical consumer baseline: 16 uses across 11 files at HEAD 73deed6
// (ide-btn-accent is a separate IDE feature class, not counted here).
let btnAccentUses = 0;
const btnAccentFiles = new Set();
for (const record of records) {
  if (!record.isTsx) continue;
  for (const element of record.elements) {
    for (const token of staticClassTokens(element.props.className)) {
      if (token === "btn-accent") {
        btnAccentUses += 1;
        btnAccentFiles.add(record.rel);
      }
    }
  }
}
ok(btnAccentUses >= 12 && btnAccentFiles.size >= 8, `canonical .btn-accent usage regressed: ${btnAccentUses} use(s) across ${btnAccentFiles.size} files (baseline 16/11: minimum 12/8); CSS definition is enforced by native-controls`);

// Shared ui barrel exports + primitive files.
const uiIndexPath = path.join(SRC, "components", "ui", "index.ts");
ok(existsSync(uiIndexPath), "src/components/ui/index.ts must exist");
const uiIndex = existsSync(uiIndexPath) ? readFileSync(uiIndexPath, "utf8") : "";
for (const name of PRIMITIVE_BARREL_EXPORTS) {
  ok(
    new RegExp(`export\\s*\\{[^}]*\\b${escapeRegExp(name)}\\b[^}]*\\}`).test(uiIndex),
    `src/components/ui/index.ts must export ${name}`,
  );
  const primitivePath = path.join(SRC, "components", "ui", `${name}.tsx`);
  ok(
    existsSync(primitivePath) && new RegExp(`export\\s+function\\s+${escapeRegExp(name)}\\b`).test(readFileSync(primitivePath, "utf8")),
    `src/components/ui/${name}.tsx must export function ${name}`,
  );
}

// Key consumers import from the shared barrel and render the primitive at least once.
for (const { file, primitives } of PRIMITIVE_CONSUMERS) {
  const record = byFile.get(file);
  ok(Boolean(record), `primitive consumer file is missing: ${file}`);
  if (!record) continue;
  for (const name of primitives) {
    const imported = hasImport(record, name, "ui");
    const uses = record.elements.filter((element) => element.tag === name).length;
    ok(
      imported && uses > 0,
      `${file} must import ${name} from the shared ui barrel and render it (imported=${imported}, uses=${uses})`,
    );
  }
}

// No local duplicate definitions of the shared primitives outside ui/ (two EmptyState exceptions).
const localPrimitiveDefs = new Map();
const primitiveNames = ["SearchInput", "EmptyState", "ProgressBar", "Toggle", "ColorField"];
const localDefRe = new RegExp(`\\b(?:function|const|let|class)\\s+(${primitiveNames.join("|")})\\b`, "g");
for (const record of records) {
  if (!record.isTsx || record.rel.startsWith("src/components/ui/")) continue;
  for (const match of record.stripped.matchAll(localDefRe)) {
    const key = `${record.rel}::${match[1]}`;
    const sourceMatch = new RegExp(`\\b(?:function|const|let|class)\\s+${escapeRegExp(match[1])}\\b`).exec(record.maskedSource);
    const line = sourceMatch ? record.maskedSource.slice(0, sourceMatch.index).split("\n").length : null;
    const lines = localPrimitiveDefs.get(key) || [];
    lines.push(line);
    localPrimitiveDefs.set(key, lines);
  }
}
const localExceptionKeys = new Set(LOCAL_PRIMITIVE_EXCEPTIONS.map((entry) => `${entry.file}::${entry.name}`));
for (const key of localPrimitiveDefs.keys()) {
  if (!localExceptionKeys.has(key)) {
    const [file, name] = key.split("::");
    const locations = localPrimitiveDefs.get(key).map((line) => `${file}${line ? `:${line}` : ""}`).join(", ");
    ok(false, `local ${name} definition outside src/components/ui/${name}.tsx: ${locations} (adopt the shared primitive or document an exception)`);
  }
}
for (const entry of LOCAL_PRIMITIVE_EXCEPTIONS) {
  const key = `${entry.file}::${entry.name}`;
  ok(localPrimitiveDefs.has(key), `stale local primitive exception (no local ${entry.name} definition found): ${entry.file}`);
  ok(Boolean(entry.reason && entry.reason.trim()), `local primitive exception ${entry.file} needs a reason`);
}

// ---------------------------------------------------------------------------
// 4b. Stable DOM/class contract registry verification
// ---------------------------------------------------------------------------
const contractTextCache = new Map();
const contractFileText = (file) => {
  if (contractTextCache.has(file)) return contractTextCache.get(file);
  const record = byFile.get(file);
  let text = null;
  if (record) {
    text = record.maskedSource;
  } else {
    const abs = path.join(ROOT, file);
    if (existsSync(abs)) {
      const raw = readFileSync(abs, "utf8");
      text = file.endsWith(".css") ? maskCssComments(raw) : maskTsComments(raw);
    }
  }
  contractTextCache.set(file, text);
  return text;
};
const stableContractIds = new Set();
const stableAttributeAnchors = { matched: 0, total: 0 };
const stableClassAnchors = { matched: 0, total: 0 };
const checkStableAnchor = (id, kind, anchor, counter) => {
  counter.total += 1;
  const text = contractFileText(anchor.file);
  const matched = Boolean(text !== null && anchor.pattern.test(text));
  if (matched) counter.matched += 1;
  ok(matched, `stable ${kind} contract ${id} missing/renamed anchor in ${anchor.file} (expected ${anchor.pattern})`);
};
for (const contract of STABLE_ATTRIBUTE_REGISTRY) {
  ok(!stableContractIds.has(contract.id), `duplicate stable DOM contract id: ${contract.id}`);
  stableContractIds.add(contract.id);
  ok(Boolean(contract.reason && contract.reason.trim()), `stable DOM contract ${contract.id} needs a reason`);
  ok(Array.isArray(contract.anchors) && contract.anchors.length > 0, `stable DOM contract ${contract.id} needs source anchors`);
  for (const anchor of contract.anchors || []) checkStableAnchor(contract.id, "attribute", anchor, stableAttributeAnchors);
}
for (const contract of STABLE_CLASS_CONTRACTS) {
  const id = `.${contract.prefix}`;
  ok(!stableContractIds.has(id), `duplicate stable class contract id: ${id}`);
  stableContractIds.add(id);
  ok(Boolean(contract.reason && contract.reason.trim()), `stable class contract ${id} needs a reason`);
  const suffix = contract.prefix.includes("-") ? "(?:[-_][a-zA-Z0-9_-]+)?" : "[-_][a-zA-Z0-9_-]+";
  const cssPattern = new RegExp(`\\.${escapeRegExp(contract.prefix)}${suffix}(?![a-zA-Z0-9_-])`);
  checkStableAnchor(id, "class", { file: contract.css, pattern: cssPattern }, stableClassAnchors);
  const tsxPattern = new RegExp(`(?:["'\`]|\\s)${escapeRegExp(contract.prefix)}${suffix}(?=["'\`\\s])`);
  const tsxFiles = Array.isArray(contract.tsx) ? contract.tsx : [contract.tsx];
  ok(tsxFiles.length > 0, `stable class contract ${id} needs at least one TSX anchor`);
  for (const tsxFile of tsxFiles) checkStableAnchor(id, "class", { file: tsxFile, pattern: tsxPattern }, stableClassAnchors);
}
ok(
  stableContractIds.size === STABLE_ATTRIBUTE_REGISTRY.length + STABLE_CLASS_CONTRACTS.length,
  `stable DOM contract registry ids are unique (${stableContractIds.size})`,
);
const stableContractTotal = stableAttributeAnchors.total + stableClassAnchors.total;

// ---------------------------------------------------------------------------
// 6. Focused stylesheet order invariant (full import graph is owned by design-tokens).
// ---------------------------------------------------------------------------
const mainTsxPath = path.join(SRC, "main.tsx");
ok(existsSync(mainTsxPath), "src/main.tsx must exist");
const mainTsx = existsSync(mainTsxPath) ? readFileSync(mainTsxPath, "utf8") : "";
const mainTsxCode = maskTsComments(mainTsx);
const styleImports = [...mainTsxCode.matchAll(/import\s+["']\.\/styles\/([^"']+)["']/g)].map((match) => match[1]);
const coverageIndex = styleImports.indexOf("theme-coverage.css");
const rtlIndex = styleImports.indexOf("rtl.css");
const coverageLast = coverageIndex >= 0 && coverageIndex === styleImports.length - 1;
const rtlBeforeCoverage = rtlIndex >= 0 && rtlIndex === coverageIndex - 1;
ok(coverageLast, "src/main.tsx must import theme-coverage.css last");
ok(rtlBeforeCoverage, "src/main.tsx must import rtl.css immediately before theme-coverage.css");

// ---------------------------------------------------------------------------
// Finish
// ---------------------------------------------------------------------------
if (failures.length > 0) {
  throw new Error("ASSERT: " + failures.join("\n  - "));
}

const summary = {
  nativeDialogs: {
    confirm: dialogTotals.confirm,
    alert: dialogTotals.alert,
    prompt: dialogTotals.prompt,
    windowPrefixed: dialogTotals.window,
    bare: dialogTotals.bare,
    files: dialogActual.size,
    allowlistEntries: NATIVE_DIALOG_ALLOWLIST.length,
  },
  inlineStyles: {
    total: styleTotals.total,
    object: styleTotals.object,
    expression: styleTotals.expression,
    files: styleActual.size,
    allowlistEntries: INLINE_STYLE_ALLOWLIST.length,
  },
  dialogRegistry: DIALOG_REGISTRY.map(({ file, mechanism }) => ({ file, mechanism })),
  alertDialogFiles,
  confirmDialogConsumers: [...confirmRenderers].sort(),
  toggleButtons: {
    rawButtons: rawToggleButtons.length,
    allowlistedClasses: Object.keys(TOGGLE_BUTTON_ALLOWLIST).length,
    exactToggleViolations: exactToggleViolations.length,
  },
  btnAccent: { uses: btnAccentUses, files: btnAccentFiles.size },
  primitives: {
    exports: PRIMITIVE_BARREL_EXPORTS,
    consumerFiles: PRIMITIVE_CONSUMERS.length,
    localExceptions: LOCAL_PRIMITIVE_EXCEPTIONS.map(({ file, name }) => `${file}:${name}`),
  },
  stylesheetOrder: { themeCoverageLast: coverageLast, rtlBeforeCoverage },
  stableDomContracts: {
    attributes: STABLE_ATTRIBUTE_REGISTRY.length,
    classFamilies: STABLE_CLASS_CONTRACTS.length,
    total: STABLE_ATTRIBUTE_REGISTRY.length + STABLE_CLASS_CONTRACTS.length,
    anchors: stableContractTotal,
    anchorsMatched: stableAttributeAnchors.matched + stableClassAnchors.matched,
  },
  checks,
};
console.log("UI_CONSISTENCY_OK " + JSON.stringify(summary));
