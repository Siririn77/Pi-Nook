/**
 * design-tokens — #13 enforcement gate for the 23-stylesheet graph, CSS custom
 * property integrity, full Nocturne token parity, raw-color policy, fallback-token
 * parity, resting Nook invariants, z-index layer table and reduced-motion guards.
 * Standalone Node ESM; no Electron/network.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "../lib/index.mjs";

const failures = [];
let checks = 0;
const ok = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  return Boolean(condition);
};

const STYLES_DIR = path.join(ROOT, "src/styles");
const rel = (file) => path.relative(ROOT, file).split(path.sep).join("/");
const read = (file) => readFileSync(file, "utf8");
const normalizeSelector = (selector) => selector.replace(/\s+/g, " ").trim();
const normalizeValue = (value) => value.replace(/\s+/g, " ").trim().toLowerCase();

const EXPECTED_SHEETS = [
  "tokens.css",
  "base.css",
  "app.css",
  "signature.css",
  "settings.css",
  "plugins.css",
  "context-breakdown.css",
  "ide.css",
  "settings-v3.css",
  "remote.css",
  "spotlight.css",
  "routines.css",
  "focus.css",
  "visual-capture.css",
  "model-router.css",
  "secrets-vault.css",
  "access-vault.css",
  "accessibility.css",
  "help.css",
  "voice.css",
  "updater.css",
  "rtl.css",
  "theme-coverage.css",
];

const SKIPPED_RUNTIME_RGB = [
  "--accent-alt-rgb",
  "--accent-contrast-rgb",
  "--accent-rgb",
  "--accent-soft-rgb",
  "--amber-rgb",
  "--bg-elevated-rgb",
  "--bg-rgb",
  "--border-rgb",
  "--border-strong-rgb",
  "--cobalt-rgb",
  "--code-bg-rgb",
  "--code-text-rgb",
  "--danger-rgb",
  "--deep-input-bg-rgb",
  "--dim-rgb",
  "--faint-rgb",
  "--focus-ring-rgb",
  "--hover-rgb",
  "--info-rgb",
  "--input-bg-rgb",
  "--lavender-rgb",
  "--muted-rgb",
  "--overlay-rgb",
  "--panel-raised-rgb",
  "--panel-rgb",
  "--panel-soft-rgb",
  "--rose-rgb",
  "--selected-rgb",
  "--selection-rgb",
  "--stage-deep-rgb",
  "--stage-rgb",
  "--success-rgb",
  "--surface-active-rgb",
  "--surface-hover-rgb",
  "--surface-rgb",
  "--teal-rgb",
  "--text-dim-rgb",
  "--text-faint-rgb",
  "--text-rgb",
  "--user-bubble-rgb",
  "--warning-rgb",
];

const REQUIRED_THEME_VARS = [
  "--stage",
  "--stage-rgb",
  "--panel",
  "--panel-soft",
  "--panel-raised",
  "--panel-soft-rgb",
  "--panel-raised-rgb",
  "--selected",
  "--selected-rgb",
  "--selected-bg",
  "--hover",
  "--hover-rgb",
  "--user-bubble",
  "--surface",
  "--surface-hover",
  "--surface-active",
  "--bg",
  "--bg-elevated",
  "--overlay",
  "--border",
  "--border-strong",
  "--border-rgb",
  "--border-strong-rgb",
  "--accent-border",
  "--hairline",
  "--hairline-soft",
  "--hairline-strong",
  "--soft-tint",
  "--accent-tint",
  "--error-tint",
  "--teal-tint",
  "--success-tint",
  "--warning-tint",
  "--danger-tint",
  "--info-tint",
  "--input-bg",
  "--code-bg",
  "--code-text",
  "--text",
  "--text-dim",
  "--text-faint",
  "--text-muted",
  "--muted",
  "--muted-rgb",
  "--dim",
  "--faint",
  "--accent",
  "--accent-alt",
  "--accent-soft",
  "--accent-strong",
  "--cobalt",
  "--lavender",
  "--teal",
  "--rose",
  "--amber",
  "--success",
  "--error",
  "--warning",
  "--on-accent",
  "--on-danger",
  "--on-warning",
  "--on-success",
  "--on-info",
  "--on-accent-soft",
  "--on-primary-gradient",
  "--accent-rgb",
  "--accent-alt-rgb",
  "--cobalt-rgb",
  "--lavender-rgb",
  "--teal-rgb",
  "--rose-rgb",
  "--amber-rgb",
  "--selection",
  "--focus-ring",
  "--stage-deep",
  "--stage-deep-rgb",
  "--modal-bg",
  "--toast-bg",
  "--deep-input-bg",
  "--deep-input-bg-rgb",
  "--shadow",
  "--shadow-soft",
  "--shadow-ink",
  "--glass",
  "--glass-strong",
  "--glass-soft",
  "--highlight-top",
  "--glow-cobalt",
  "--glow-lavender",
  "--primary-gradient",
  "--accent-gradient",
  "--radius-sm",
  "--radius",
  "--radius-lg",
  "--radius-xl",
  "--nook-primary",
  "--nook-secondary",
  "--nook-accent",
  "--nook-eye",
  "--nook-primary-rgb",
  "--nook-secondary-rgb",
  "--nook-accent-rgb",
];

const DYNAMIC_RUNTIME_VARS = [
  "--reader-font-size",
  "--reader-ruler-y",
  "--ide-gutter-ch",
  "--ide-font-size",
  "--ide-scrollbar-w",
  "--ide-scrollbar-h",
  "--logo-size",
  "--nook-primary",
  "--nook-secondary",
  "--nook-accent",
  "--nook-eye",
  "--nook-primary-rgb",
  "--nook-secondary-rgb",
  "--nook-accent-rgb",
  "--nook-primary-soft",
  "--nook-secondary-soft",
  "--nook-secondary-strong",
  "--nook-accent-soft",
  "--nook-accent-deep",
  "--nook-secondary-deep",
  "--nook-secondary-darker",
];

const Z_TOKENS = {
  "--z-base": 0,
  "--z-dropdown": 30,
  "--z-sticky": 40,
  "--z-popover": 70,
  "--z-topbar-popover": 90,
  "--z-ide-overlay": 280,
  "--z-modal": 300,
  "--z-spotlight": 305,
  "--z-spotlight-top": 306,
  "--z-modal-top": 310,
  "--z-routines": 315,
  "--z-media-lightbox": 330,
  "--z-toast": 340,
  "--z-reader": 350,
  "--z-select": 360,
  "--z-visual-capture": 1200,
  "--z-model-router": 1210,
  "--z-preview": 9000,
  "--z-confirm": 10050,
  "--z-permission": 10100,
};

const Z_ORDER = [
  "--z-permission",
  "--z-confirm",
  "--z-preview",
  "--z-model-router",
  "--z-visual-capture",
  "--z-select",
  "--z-reader",
  "--z-toast",
  "--z-media-lightbox",
  "--z-routines",
  "--z-modal-top",
  "--z-spotlight-top",
  "--z-spotlight",
  "--z-modal",
  "--z-ide-overlay",
  "--z-topbar-popover",
  "--z-popover",
  "--z-sticky",
  "--z-dropdown",
  "--z-base",
];

// Narrow local-stacking exceptions (values below modal layers and outside the
// named global layer table; migrated values above use --z-* tokens).
const Z_RAW_EXCEPTIONS = new Map(
  Object.entries({
    "app.css|.workspace-popover": 80,
    "app.css|.topbar": 25,
    "app.css|.jump-bottom": 10,
    "app.css|.composer-wrap": 15,
    "app.css|.right-rail": 20,
    "app.css|.git-group-head": 1,
    "app.css|.terminal-resize-handle": 3,
    "app.css|.terminal-error": 2,
    "app.css|.profile-switcher": 4,
    "context-breakdown.css|.context-breakdown-bar-buffer": 1,
    "context-breakdown.css|.context-breakdown-bar-threshold": 3,
    "context-breakdown.css|.context-breakdown-bar-used": 2,
    "ide.css|.ide-resize-handle": 6,
    "ide.css|.ide-editor-mirror": -1,
    "ide.css|.ide-editor-textarea": 1,
    "settings-v3.css|.settings-search-wrap": 3,
    "settings.css|.perm-footer": 3,
    "accessibility.css|.reader-ruler": 3,
    "visual-capture.css|.visual-text-popover": 2,
  }),
);

const RAW_FILE_ALLOWLIST = [
  { file: "src/styles/tokens.css", kind: "css", expectedCount: 72 },
  { file: "src/styles/signature.css", kind: "css", expectedCount: 894 },
  { file: "index.html", kind: "html", expectedCount: 77 },
  { file: "src/lib/theme-spec.ts", kind: "ts", expectedCount: 106 },
  { file: "src/lib/nook-theme.ts", kind: "ts", expectedCount: 22 },
  { file: "src/components/LogoMark.tsx", kind: "tsx", expectedCount: 48 },
  { file: "src/components/VisualCapture.tsx", kind: "tsx", expectedCount: 14 },
];

// Pinned exact counts for narrow fallback/derivation allowlists (growth or removal fails).
const TS_EXEMPT_EXPECTED = {
  "src/components/MermaidBlock.tsx": 9,
  "src/components/TerminalSession.tsx": 11,
  "src/lib/rich-media.ts": 9,
  "src/lib/theme-css.ts": 3,
};
const WHITE_SHADOW_ALLOWLIST_HITS = 27;
const Z_RAW_EXCEPTION_COUNT = 19;

// Fallback-token parity contract: cssToken("--x", "#hex") calls in the two
// canvas/terminal boundary components plus inline var() fallbacks in the boot
// splash. Every hex fallback must equal the current tokens.css default for that
// token; non-color fallbacks are pinned as narrow exceptions below.
const FALLBACK_ALLOWLIST = {
  "src/components/TerminalSession.tsx": { kind: "cssToken", total: 12, color: 11, nonColor: 1 },
  "src/components/MermaidBlock.tsx": { kind: "cssToken", total: 9, color: 9, nonColor: 0 },
  "index.html": { kind: "cssVar", total: 15, color: 12, nonColor: 3 },
};
const NON_COLOR_FALLBACK_EXCEPTIONS = [
  {
    file: "src/components/TerminalSession.tsx",
    token: "--font-mono",
    fallback: '"IBM Plex Mono", monospace',
    count: 1,
    reason: "xterm font stack fallback when --font-mono is unavailable",
  },
  {
    file: "index.html",
    token: "--font-sans",
    fallback: '"Golos Text", "Cantarell", "DejaVu Sans", system-ui, sans-serif',
    count: 1,
    reason: "boot splash font stack fallback before tokens.css loads",
  },
  {
    file: "index.html",
    token: "--ease",
    fallback: "cubic-bezier(0.22, 1, 0.36, 1)",
    count: 2,
    reason: "boot splash transition easing fallback before tokens.css loads",
  },
];

const CONFIRM_OVERLAYS = [
  ["model-router.css", ".router-confirm-overlay"],
  ["plugins.css", ".plugin-confirm-overlay"],
  ["secrets-vault.css", ".vault-confirm-backdrop"],
  ["access-vault.css", ".access-vault-confirm-backdrop"],
  ["routines.css", ".routine-confirm-overlay"],
  ["remote.css", ".remote-confirm-backdrop"],
  ["theme-coverage.css", ".rewind-confirm-overlay"],
];

// Narrow documented #10 exception: white inset highlight alphas inside
// box-shadow declarations only (no white ink token exists and switching to
// --text would change computed Nocturne values). New alphas fail the gate.
const WHITE_SHADOW_RGBA_ALPHAS = ["0.02", "0.025", "0.03", "0.035", "0.04", "0.05", "0.06"];
const WHITE_SHADOW_MIX_PCTS = ["4", "5", "6", "9", "35", "40"];

const TOKEN_FAMILIES = {
  surfaces: ["--stage", "--panel", "--panel-soft", "--panel-raised", "--selected", "--hover", "--user-bubble"],
  ink: ["--text", "--muted", "--dim", "--faint"],
  accents: ["--cobalt", "--accent", "--accent-strong", "--lavender", "--teal", "--rose", "--amber", "--success", "--error", "--warning"],
  onColor: ["--on-accent", "--on-danger", "--on-warning", "--on-success", "--on-info", "--on-accent-soft", "--on-primary-gradient"],
  nook: [
    "--nook-primary",
    "--nook-secondary",
    "--nook-accent",
    "--nook-eye",
    "--nook-primary-rgb",
    "--nook-secondary-rgb",
    "--nook-accent-rgb",
    "--nook-primary-soft",
    "--nook-secondary-soft",
    "--nook-secondary-strong",
    "--nook-accent-soft",
    "--nook-accent-deep",
    "--nook-secondary-deep",
    "--nook-secondary-darker",
  ],
  lines: ["--hairline", "--hairline-strong", "--hairline-soft", "--border", "--border-strong", "--accent-border"],
  aliases: [
    "--bg",
    "--bg-elevated",
    "--surface",
    "--surface-hover",
    "--surface-active",
    "--overlay",
    "--text-dim",
    "--text-faint",
    "--text-muted",
    "--accent-alt",
    "--accent-soft",
    "--accent-contrast",
    "--danger",
    "--info",
    "--selection",
    "--selected-bg",
    "--focus-ring",
    "--code-bg",
    "--code-text",
    "--input-bg",
  ],
  tints: ["--soft-tint", "--accent-tint", "--error-tint", "--teal-tint", "--success-tint", "--warning-tint", "--danger-tint", "--info-tint"],
  radii: ["--radius-xs", "--radius-sm", "--radius", "--radius-lg", "--radius-xl", "--radius-pill"],
  elevation: [
    "--shadow-ink",
    "--shadow",
    "--shadow-soft",
    "--stage-deep",
    "--glass",
    "--glass-strong",
    "--glass-soft",
    "--modal-bg",
    "--toast-bg",
    "--deep-input-bg",
    "--highlight-top",
    "--glow-cobalt",
    "--glow-lavender",
    "--primary-gradient",
    "--accent-gradient",
  ],
  spacing: ["--space-2xs", "--space-xs", "--space-sm", "--space-md", "--space-lg", "--space-xl", "--space-2xl"],
  type: ["--text-2xs", "--text-xs", "--text-sm", "--text-base", "--text-md", "--text-lg", "--text-xl", "--text-2xl", "--text-3xl"],
  leading: ["--leading-tight", "--leading-normal", "--leading-relaxed"],
  weights: ["--weight-normal", "--weight-medium", "--weight-semibold", "--weight-bold"],
  motion: ["--duration-fast", "--duration-base", "--duration-slow", "--duration-slower", "--ease", "--ease-out", "--ease-in-out"],
  zIndex: Object.keys(Z_TOKENS),
  fonts: ["--font-sans", "--font-mono"],
  layout: ["--titlebar-h", "--topbar-h", "--sidebar-w", "--rail-w", "--content-max", "--thread-max"],
};

function stripCssComments(css) {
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

function maskCssStrings(css) {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += " ";
      i += 1;
      while (i < css.length) {
        const c = css[i];
        if (c === "\\") {
          if (i + 1 < css.length) {
            out += css[i + 1] === "\n" ? "\n " : "  ";
            i += 2;
          } else {
            out += " ";
            i += 1;
          }
          continue;
        }
        if (c === quote) {
          out += " ";
          i += 1;
          break;
        }
        out += c === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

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
      } else {
        out += " ";
      }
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

function makeLineCounter(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return (index) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (starts[mid] <= index) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

function parseCssDeclarations(masked, lineOf, selectorSource = masked) {
  const decls = [];
  const stack = [];
  let start = 0;
  let parens = 0;
  const pushSegment = (segment, segmentStart, selector) => {
    const trimmedStart = segment.length - segment.trimStart().length;
    const text = segment.trim();
    if (!text) return;
    const colon = text.indexOf(":");
    if (colon <= 0) return;
    const prop = text.slice(0, colon).trim();
    if (!/^(?:--[a-zA-Z0-9_-]+|-?[a-zA-Z][-a-zA-Z0-9]*)$/.test(prop)) return;
    const rawValue = text.slice(colon + 1).trim();
    const important = /!important\s*$/i.test(rawValue);
    decls.push({
      line: lineOf(segmentStart + trimmedStart),
      selector: normalizeSelector(selector),
      prop,
      value: rawValue,
      valueClean: rawValue.replace(/\s*!important\s*$/i, "").trim(),
      important,
    });
  };
  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === "(") {
      parens += 1;
      continue;
    }
    if (ch === ")") {
      if (parens > 0) parens -= 1;
      continue;
    }
    if (ch === "{") {
      stack.push(normalizeSelector(selectorSource.slice(start, i)));
      start = i + 1;
      parens = 0;
      continue;
    }
    if (ch === "}") {
      pushSegment(masked.slice(start, i), start, stack.length ? stack[stack.length - 1] : "");
      if (stack.length) stack.pop();
      start = i + 1;
      parens = 0;
      continue;
    }
    if (ch === ";" && parens === 0) {
      pushSegment(masked.slice(start, i), start, stack.length ? stack[stack.length - 1] : "");
      start = i + 1;
    }
  }
  return decls;
}

function findAtRuleBlocks(masked, pattern) {
  const blocks = [];
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  let match;
  while ((match = re.exec(masked))) {
    let index = match.index + match[0].length;
    while (index < masked.length && /\s/.test(masked[index])) index += 1;
    if (masked[index] !== "{") continue;
    const contentStart = index + 1;
    let depth = 1;
    index += 1;
    while (index < masked.length && depth > 0) {
      if (masked[index] === "{") depth += 1;
      else if (masked[index] === "}") depth -= 1;
      index += 1;
    }
    if (depth === 0) blocks.push({ content: masked.slice(contentStart, index - 1) });
  }
  return blocks;
}

function findBalanceError(masked, lineOf) {
  const pairs = { ")": "(", "]": "[", "}": "{" };
  const stack = [];
  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === "(" || ch === "[" || ch === "{") stack.push({ ch, index: i });
    else if (ch === ")" || ch === "]" || ch === "}") {
      const open = stack.pop();
      if (!open || open.ch !== pairs[ch]) return `line ${lineOf(i)} — unexpected ${ch}`;
    }
  }
  if (stack.length) {
    const open = stack[stack.length - 1];
    return `line ${lineOf(open.index)} — unclosed ${open.ch}`;
  }
  return null;
}

function findRawColorsInValue(value) {
  const hits = [];
  const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
  let match;
  while ((match = hexRe.exec(value))) hits.push({ kind: "hex", text: match[0] });
  const fnRe = /\b(rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)\(/gi;
  while ((match = fnRe.exec(value))) {
    const start = match.index + match[0].length;
    let depth = 1;
    let index = start;
    while (index < value.length && depth > 0) {
      if (value[index] === "(") depth += 1;
      else if (value[index] === ")") depth -= 1;
      index += 1;
    }
    const args = value.slice(start, index - 1);
    if (args.trim().length > 0) hits.push({ kind: "function", text: value.slice(match.index, index) });
    fnRe.lastIndex = index;
  }
  const namedRe = /(?<![-\w])(?:black|white)(?![-\w])/g;
  while ((match = namedRe.exec(value))) hits.push({ kind: "named", text: match[0] });
  return hits;
}

function findTsRawColors(text) {
  const hits = [];
  const re =
    /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab)\(\s*[0-9][^)]*\)|\b(?:color|background|backgroundColor|borderColor|fill|stroke|outlineColor|boxShadow|textShadow|caretColor|accentColor)\s*[:=]\s*["'](?:black|white)["']/g;
  let match;
  while ((match = re.exec(text))) hits.push({ index: match.index, text: match[0] });
  return hits;
}

function rawMentionHits(text) {
  const re = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)\([^)]*\)|(?<![-\w])(?:black|white)(?![-\w])/g;
  return [...text.matchAll(re)].map((match) => ({ index: match.index, text: match[0] }));
}

function rawMentions(text) {
  return rawMentionHits(text).map((hit) => hit.text);
}

function stripHtmlComments(html) {
  let out = "";
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      const stop = end < 0 ? html.length : end + 3;
      for (let j = i; j < stop; j += 1) out += html[j] === "\n" ? "\n" : " ";
      i = stop;
    } else {
      out += html[i];
      i += 1;
    }
  }
  return out;
}

function blankAtRuleBlocks(masked, pattern) {
  const ranges = [];
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  let match;
  while ((match = re.exec(masked))) {
    let index = match.index + match[0].length;
    while (index < masked.length && /\s/.test(masked[index])) index += 1;
    if (masked[index] !== "{") continue;
    const start = match.index;
    let depth = 1;
    index += 1;
    while (index < masked.length && depth > 0) {
      if (masked[index] === "{") depth += 1;
      else if (masked[index] === "}") depth -= 1;
      index += 1;
    }
    if (depth === 0) ranges.push({ start, end: index });
  }
  if (ranges.length === 0) return masked;
  const chars = [...masked];
  for (const range of ranges) {
    for (let i = range.start; i < range.end; i += 1) chars[i] = chars[i] === "\n" ? "\n" : " ";
  }
  return chars.join("");
}

function splitTopLevelArgs(str) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = str.slice(start).trim();
  if (last.length > 0) parts.push(last);
  return parts;
}

function splitFirstTopLevelComma(str) {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "," && depth === 0) return [str.slice(0, i).trim(), str.slice(i + 1).trim()];
  }
  return null;
}

function findMatchingClose(text, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function parseStringLiteralValue(expr) {
  const text = expr.trim();
  if (text.length < 2) return null;
  const quote = text[0];
  if (quote !== '"' && quote !== "'" && quote !== "`") return null;
  if (text[text.length - 1] !== quote) return null;
  let out = "";
  for (let i = 1; i < text.length - 1; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      const next = text[i + 1] ?? "";
      out += next === "n" ? "\n" : next === "r" ? "\r" : next === "t" ? "\t" : next;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

function findCssTokenCalls(masked, lineOf) {
  const calls = [];
  const re = /\bcssToken\s*\(/g;
  let match;
  while ((match = re.exec(masked))) {
    const before = masked.slice(0, match.index);
    if (/(?:^|[^\w$])(?:async\s+)?function\s+$/.test(before)) continue;
    const open = masked.indexOf("(", match.index);
    const close = findMatchingClose(masked, open);
    if (close < 0) {
      calls.push({ line: lineOf(match.index), invalid: "unclosed cssToken call" });
      continue;
    }
    const args = splitTopLevelArgs(masked.slice(open + 1, close));
    const token = args.length === 2 ? parseStringLiteralValue(args[0]) : null;
    const fallback = args.length === 2 ? parseStringLiteralValue(args[1]) : null;
    calls.push({
      line: lineOf(match.index),
      token,
      fallback,
      invalid: token && fallback !== null ? null : `expected cssToken("--token", "fallback") with 2 string args (got ${args.length})`,
    });
  }
  return calls;
}

function findVarFallbackCalls(text, lineOf) {
  const calls = [];
  const re = /(?<![-\w$])var\s*\(/g;
  let match;
  while ((match = re.exec(text))) {
    const open = text.indexOf("(", match.index);
    const close = findMatchingClose(text, open);
    if (close < 0) continue;
    const split = splitFirstTopLevelComma(text.slice(open + 1, close));
    if (!split) continue;
    const token = split[0];
    if (!/^--[a-z0-9-]+$/.test(token)) continue;
    calls.push({ token, fallback: split[1], line: lineOf(match.index) });
  }
  return calls;
}

const normalizeFallback = (value) => value.replace(/\s+/g, " ").trim();

const summary = {};
const tmp = mkdtempSync(path.join(os.tmpdir(), "design-tokens-unit-"));
try {
  // ---------------------------------------------------------------------------
  // 1. Stylesheet graph: exact 23-sheet import order from src/main.tsx.
  // ---------------------------------------------------------------------------
  const mainTsxPath = path.join(ROOT, "src/main.tsx");
  const mainTsx = read(mainTsxPath);
  const mainCode = maskTsComments(mainTsx);
  const cssImports = [...mainCode.matchAll(/import\s+["']\.\/styles\/([^"']+\.css)["']\s*;?/g)].map((match) => match[1]);
  const allCssRefs = [...mainCode.matchAll(/["']([^"']+\.css)["']/g)].map((match) => match[1]);
  ok(new Set(EXPECTED_SHEETS).size === EXPECTED_SHEETS.length, `documented stylesheet graph has no duplicate names (${EXPECTED_SHEETS.length})`);
  ok(cssImports.length === EXPECTED_SHEETS.length, `src/main.tsx imports exactly 23 stylesheets (got ${cssImports.length})`);
  ok(
    JSON.stringify(cssImports) === JSON.stringify(EXPECTED_SHEETS),
    `src/main.tsx stylesheet import order matches the documented order (got ${cssImports.join(", ")})`,
  );
  ok(new Set(cssImports).size === cssImports.length, `no duplicate stylesheet imports in src/main.tsx (${cssImports.length})`);
  ok(
    allCssRefs.length === cssImports.length && allCssRefs.every((ref) => ref.startsWith("./styles/")),
    `all stylesheet references in src/main.tsx use ./styles/ imports (${allCssRefs.join(", ")})`,
  );
  ok(cssImports[0] === "tokens.css", "tokens.css is imported first");
  ok(cssImports[1] === "base.css", "base.css (global reduced-motion guard) is imported second");
  ok(cssImports[cssImports.length - 1] === "theme-coverage.css", "theme-coverage.css is imported last");
  ok(cssImports[cssImports.length - 2] === "rtl.css", "rtl.css is imported immediately before theme-coverage.css");
  const diskCss = readdirSync(STYLES_DIR)
    .filter((name) => name.endsWith(".css"))
    .sort();
  const unimported = diskCss.filter((name) => !cssImports.includes(name));
  ok(unimported.length === 0, `src/styles has no unimported CSS files (${unimported.join(", ") || "none"})`);
  ok(
    diskCss.length === 23 && EXPECTED_SHEETS.every((name) => diskCss.includes(name)),
    `src/styles contains exactly the 23 documented stylesheets (${diskCss.length})`,
  );
  for (const name of cssImports) {
    const file = path.join(STYLES_DIR, name);
    const exists = existsSync(file);
    ok(exists, `imported stylesheet exists: src/styles/${name}`);
    if (exists) ok(read(file).trim().length > 0, `imported stylesheet is non-empty: src/styles/${name}`);
  }

  const sheets = EXPECTED_SHEETS.map((name) => {
    const file = path.join(STYLES_DIR, name);
    const raw = read(file);
    const noComments = stripCssComments(raw);
    const masked = maskCssStrings(noComments);
    const lineOf = makeLineCounter(masked);
    const decls = parseCssDeclarations(masked, lineOf);
    return { name, file, rel: `src/styles/${name}`, raw, noComments, masked, lineOf, decls };
  });
  const sheetByName = new Map(sheets.map((sheet) => [sheet.name, sheet]));
  const byFile = new Map();
  for (const sheet of sheets) {
    byFile.set(sheet.name, new Map());
    for (const decl of sheet.decls) {
      const key = decl.selector;
      if (!byFile.get(sheet.name).has(key)) byFile.get(sheet.name).set(key, []);
      byFile.get(sheet.name).get(key).push(decl);
    }
  }
  const declsMatching = (name, selector) => byFile.get(name)?.get(normalizeSelector(selector)) || [];

  // ---------------------------------------------------------------------------
  // Bundle theme-spec/theme-css (as theme-coverage does) for parity/count checks.
  // ---------------------------------------------------------------------------
  await build({
    entryPoints: [path.join(ROOT, "src/lib/theme-spec.ts")],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "theme-spec.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: [path.join(ROOT, "src/lib/theme-css.ts")],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "theme-css.mjs"),
    platform: "node",
  });
  const spec = await import(pathToFileURL(path.join(tmp, "theme-spec.mjs")).href);
  const themeCss = await import(pathToFileURL(path.join(tmp, "theme-css.mjs")).href);

  // ---------------------------------------------------------------------------
  // 2. tokens.css definitions, duplicates, families, full Nocturne parity.
  // ---------------------------------------------------------------------------
  const tokensSheet = sheetByName.get("tokens.css");
  const tokensDefs = tokensSheet.decls.filter((decl) => decl.prop.startsWith("--"));
  const tokensRaw = new Map();
  const tokenOccurrences = new Map();
  for (const decl of tokensDefs) {
    if (!tokenOccurrences.has(decl.prop)) tokenOccurrences.set(decl.prop, []);
    tokenOccurrences.get(decl.prop).push(decl);
    if (!tokensRaw.has(decl.prop)) tokensRaw.set(decl.prop, decl.value);
  }
  const duplicateTokens = [...tokenOccurrences.entries()].filter(([, list]) => list.length > 1).map(([name]) => name);
  ok(duplicateTokens.length === 0, `tokens.css has no duplicate custom-property declarations (${duplicateTokens.join(", ")})`);
  ok(
    tokensDefs.length > 0 && tokensDefs.every((decl) => decl.selector === ":root"),
    `tokens.css custom properties are declared in :root (${tokensDefs.length} definitions)`,
  );
  ok(
    (tokensSheet.masked.match(/:root\s*\{/g) || []).length === 1,
    "tokens.css defines a single :root block",
  );
  ok(
    tokensSheet.decls.every((decl) => decl.prop.startsWith("--") || decl.selector !== ":root" || decl.prop === "color-scheme"),
    "tokens.css :root only declares custom properties plus color-scheme",
  );

  const resolveToken = (name, seen = new Set()) => {
    if (seen.has(name)) return { cycle: true, value: null };
    const rawValue = tokensRaw.get(name);
    if (rawValue === undefined) return { cycle: false, value: null };
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    const exact = rawValue.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/);
    if (exact) return resolveToken(exact[1], nextSeen);
    return { cycle: false, value: rawValue };
  };
  const tokenCycles = [];
  for (const name of tokensRaw.keys()) {
    if (resolveToken(name).cycle) tokenCycles.push(name);
  }
  ok(tokenCycles.length === 0, `tokens.css has no alias cycles (${tokenCycles.join(", ")})`);

  const runtime = themeCss.themeToCssVars(spec.NOCTURNE_TOKEN_DEFAULTS, spec.NOCTURNE_THEME_SPEC.style);
  const semantic = spec.themeTokensToCssVars(spec.NOCTURNE_TOKEN_DEFAULTS);
  const runtimeNames = Object.keys(runtime);
  ok(runtimeNames.length > 0, "themeToCssVars emits Nocturne CSS variables");
  ok(Object.keys(semantic).length === 36, `themeTokensToCssVars emits 36 ThemeTokens vars (${Object.keys(semantic).length})`);
  ok(spec.THEME_COLOR_KEYS.length === 25, `stored ThemeColorKeys count is 25 (${spec.THEME_COLOR_KEYS.length})`);
  ok(
    spec.THEME_COLOR_KEYS.every((key) => typeof spec.NOCTURNE_TOKEN_DEFAULTS[key] === "string"),
    "NOCTURNE_TOKEN_DEFAULTS defines all 25 stored color keys",
  );
  ok(spec.THEME_CONTRAST_CHECKS.length === 15, `THEME_CONTRAST_CHECKS has 15 checks (${spec.THEME_CONTRAST_CHECKS.length})`);
  ok(
    spec.THEME_CONTRAST_CHECKS.filter((check) => check.required === 7).length === 3 &&
      spec.THEME_CONTRAST_CHECKS.filter((check) => check.required === 4.5).length === 12,
    "contrast contract keeps 3 checks >=7:1 and 12 checks >=4.5:1",
  );
  ok(spec.THEME_BUILTINS.length === 8 && new Set(spec.THEME_BUILTINS.map((theme) => theme.id)).size === 8, "eight unique built-in themes");
  const themeCssSource = read(path.join(ROOT, "src/lib/theme-css.ts"));
  const legacyBlock = themeCssSource.match(/const legacy: Record<string, string> = \{([\s\S]*?)\n  \};/);
  const legacyKeys = legacyBlock ? [...legacyBlock[1].matchAll(/"(--[a-z0-9-]+)":/g)].map((match) => match[1]) : [];
  ok(legacyKeys.length === 77, `theme-css.ts defines 77 legacy alias mappings (${legacyKeys.length})`);
  ok(new Set(legacyKeys).size === legacyKeys.length, "theme-css.ts legacy alias mappings are unique");

  const missingRuntimeDefaults = [];
  const parityMismatches = [];
  const skippedRuntimeRgb = [];
  for (const name of runtimeNames) {
    const resolved = resolveToken(name);
    if (resolved.value === null) {
      if (name.endsWith("-rgb")) {
        skippedRuntimeRgb.push(name);
        continue;
      }
      missingRuntimeDefaults.push(name);
      continue;
    }
    const actual = normalizeValue(resolved.value);
    const expected = normalizeValue(runtime[name]);
    if (actual !== expected) parityMismatches.push(`${name}: tokens.css=${actual} runtime=${expected}`);
  }
  ok(missingRuntimeDefaults.length === 0, `tokens.css defines every emitted non-RGB runtime variable (${missingRuntimeDefaults.join(", ")})`);
  ok(parityMismatches.length === 0, `tokens.css defaults match themeToCssVars(NOCTURNE_TOKEN_DEFAULTS) for all emitted non-RGB variables: ${parityMismatches.slice(0, 8).join("; ")}`);
  const skippedSorted = [...skippedRuntimeRgb].sort();
  ok(
    skippedSorted.length === SKIPPED_RUNTIME_RGB.length && SKIPPED_RUNTIME_RGB.every((name, index) => skippedSorted[index] === name),
    `the only runtime parity exception is the 41 runtime RGB triplets (${skippedSorted.length})`,
  );
  for (const [name, expected] of [
    ["--radius-sm", `${spec.NOCTURNE_TOKEN_DEFAULTS.geometry.radiusSm}px`],
    ["--radius", `${spec.NOCTURNE_TOKEN_DEFAULTS.geometry.radius}px`],
    ["--radius-lg", `${spec.NOCTURNE_TOKEN_DEFAULTS.geometry.radiusLg}px`],
    ["--radius-xl", `${spec.NOCTURNE_TOKEN_DEFAULTS.geometry.radiusXl}px`],
  ]) {
    ok(normalizeValue(resolveToken(name).value || "") === expected, `tokens.css geometry ${name} = ${expected}`);
    ok(runtime[name] === expected, `themeToCssVars geometry ${name} = ${expected}`);
  }
  const kebab = (key) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  for (const key of spec.THEME_COLOR_KEYS) {
    const name = `--${kebab(key)}`;
    const expected = String(semantic[name]).toLowerCase();
    const actual = normalizeValue(resolveToken(name).value || "");
    ok(expected.length > 0 && actual === expected && String(runtime[name]).toLowerCase() === expected, `tokens.css/runtime parity for stored key ${key} (${name})`);
  }
  for (const [left, right] of [
    ["--bg", "--stage"],
    ["--bg-elevated", "--panel-soft"],
    ["--surface", "--panel"],
    ["--surface-hover", "--hover"],
    ["--surface-active", "--panel-raised"],
    ["--overlay", "--panel-raised"],
    ["--text-dim", "--dim"],
    ["--text-faint", "--faint"],
    ["--text-muted", "--muted"],
    ["--accent-alt", "--lavender"],
    ["--accent-soft", "--accent-strong"],
    ["--accent-contrast", "--on-accent"],
    ["--danger", "--rose"],
    ["--error", "--rose"],
    ["--info", "--cobalt"],
    ["--success", "--teal"],
    ["--warning", "--amber"],
    ["--selection", "--selected"],
    ["--selected-bg", "--selected"],
    ["--focus-ring", "--accent"],
    ["--code-bg", "--panel-soft"],
    ["--code-text", "--text"],
    ["--input-bg", "--panel-soft"],
    ["--success-tint", "--teal-tint"],
    ["--danger-tint", "--error-tint"],
  ]) {
    const leftValue = resolveToken(left).value;
    const rightValue = resolveToken(right).value;
    ok(leftValue !== null && rightValue !== null && normalizeValue(leftValue) === normalizeValue(rightValue), `tokens.css alias equivalence ${left} == ${right}`);
  }
  ok(new Set(REQUIRED_THEME_VARS).size === REQUIRED_THEME_VARS.length, `required theme variable contract has no duplicate entries (${REQUIRED_THEME_VARS.length})`);
  for (const name of REQUIRED_THEME_VARS) {
    ok(tokensRaw.has(name) || Object.prototype.hasOwnProperty.call(runtime, name), `required theme var ${name} is defined in tokens.css or theme mapping`);
  }
  const familyEntries = Object.entries(TOKEN_FAMILIES);
  const familyTokens = familyEntries.flatMap(([, names]) => names);
  ok(
    familyEntries.length > 0 && familyEntries.every(([family, names]) => family.trim().length > 0 && names.length > 0),
    `token family inventory has non-empty family lists (${familyEntries.length})`,
  );
  ok(
    familyTokens.length === new Set(familyTokens).size,
    `token family inventory lists each token in at most one family (${familyTokens.length} entries)`,
  );
  for (const [family, names] of familyEntries) {
    for (const name of names) {
      ok(tokensRaw.has(name) || Object.prototype.hasOwnProperty.call(runtime, name), `token family ${family} defines ${name}`);
    }
  }

  // ---------------------------------------------------------------------------
  // 3. All-stylesheet CSS var integrity (comments/strings stripped) + cycles.
  // ---------------------------------------------------------------------------
  const allDefs = [];
  for (const sheet of sheets) {
    for (const decl of sheet.decls) {
      if (decl.prop.startsWith("--")) allDefs.push({ ...decl, file: sheet.name });
    }
  }
  const mergedDefs = new Map();
  for (const decl of allDefs) mergedDefs.set(decl.prop, decl);
  const definedNames = new Set([
    ...allDefs.map((decl) => decl.prop),
    ...runtimeNames,
    ...DYNAMIC_RUNTIME_VARS,
  ]);
  const mergedCycles = [];
  const seenCycleKeys = new Set();
  const edges = new Map();
  for (const [name, decl] of mergedDefs.entries()) {
    edges.set(name, [...decl.value.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)].map((match) => match[1]));
  }
  const color = new Map();
  const stack = [];
  const visit = (name) => {
    color.set(name, 1);
    stack.push(name);
    for (const next of edges.get(name) || []) {
      if (!edges.has(next)) continue;
      if (color.get(next) === 1) {
        const cycle = stack.slice(stack.indexOf(next)).concat(next);
        const key = [...new Set(cycle)].sort().join("|");
        if (!seenCycleKeys.has(key)) {
          seenCycleKeys.add(key);
          const source = mergedDefs.get(next);
          mergedCycles.push(`${source.file}:${source.line} — ${cycle.join(" -> ")}`);
        }
      } else if (!color.get(next)) {
        visit(next);
      }
    }
    stack.pop();
    color.set(name, 2);
  };
  for (const name of edges.keys()) {
    if (!color.get(name)) visit(name);
  }
  ok(mergedCycles.length === 0, `stylesheet custom-property definitions have no alias cycles: ${mergedCycles.slice(0, 8).join("; ")}`);

  const undefinedRefs = [];
  let varRefCount = 0;
  const uniqueRefs = new Set();
  for (const sheet of sheets) {
    const re = /var\(\s*(--[a-zA-Z0-9_-]+)/g;
    let match;
    while ((match = re.exec(sheet.masked))) {
      const name = match[1];
      varRefCount += 1;
      uniqueRefs.add(name);
      if (!definedNames.has(name)) {
        undefinedRefs.push(`${sheet.rel}:${sheet.lineOf(match.index)} — var(${name}) undefined`);
      }
    }
  }
  ok(undefinedRefs.length === 0, `zero undefined var(--...) references across all 23 stylesheets: ${undefinedRefs.slice(0, 12).join("; ")}`);
  ok(varRefCount > 0 && uniqueRefs.size > 0, `stylesheet graph references ${uniqueRefs.size} distinct variables (${varRefCount} references)`);
  ok(new Set(DYNAMIC_RUNTIME_VARS).size === DYNAMIC_RUNTIME_VARS.length, `documented dynamic runtime variables are unique (${DYNAMIC_RUNTIME_VARS.length})`);
  const staleDynamicVars = DYNAMIC_RUNTIME_VARS.filter(
    (name) => !uniqueRefs.has(name) && !tokensRaw.has(name) && !runtimeNames.includes(name),
  );
  ok(
    staleDynamicVars.length === 0,
    `documented dynamic runtime variables are all referenced, defined or runtime-emitted (${staleDynamicVars.join(", ")})`,
  );

  // :root conflict check: only app.css responsive layout :root overrides outside tokens.css.
  const nonTokenRootOverrides = [];
  for (const sheet of sheets) {
    if (sheet.name === "tokens.css") continue;
    for (const decl of sheet.decls) {
      if (decl.prop.startsWith("--") && decl.selector === ":root") nonTokenRootOverrides.push(`${sheet.name}:${decl.line}:${decl.prop}`);
    }
  }
  const overrideNames = new Set(nonTokenRootOverrides.map((entry) => entry.split(":")[2]));
  ok(
    nonTokenRootOverrides.every((entry) => entry.startsWith("app.css:")) &&
      overrideNames.size === 2 &&
      overrideNames.has("--rail-w") &&
      overrideNames.has("--sidebar-w"),
    `only app.css responsive :root layout overrides exist outside tokens.css (${[...overrideNames].join(", ")})`,
  );

  // ---------------------------------------------------------------------------
  // 4. Raw-color policy (CSS + TS/TSX) with narrow, non-stale allowlists.
  // ---------------------------------------------------------------------------
  const rawAllowlistCounts = {};
  for (const entry of RAW_FILE_ALLOWLIST) {
    const file = path.join(ROOT, entry.file);
    const exists = existsSync(file);
    ok(exists, `raw-color allowlist file exists: ${entry.file}`);
    if (!exists) continue;
    const source = read(file);
    let hits;
    if (entry.kind === "css") {
      const cleaned = stripCssComments(source);
      const lineOf = makeLineCounter(cleaned);
      hits = rawMentionHits(cleaned).map((hit) => ({ ...hit, line: lineOf(hit.index) }));
    } else if (entry.kind === "ts" || entry.kind === "tsx") {
      const masked = maskTsComments(source);
      const lineOf = makeLineCounter(masked);
      hits = findTsRawColors(masked).map((hit) => ({ ...hit, line: lineOf(hit.index) }));
    } else {
      const cleaned = stripHtmlComments(source);
      const lineOf = makeLineCounter(cleaned);
      hits = rawMentionHits(cleaned).map((hit) => ({ ...hit, line: lineOf(hit.index) }));
    }
    rawAllowlistCounts[entry.file] = hits.length;
    const sampleHits = hits.length > 10 ? [...hits.slice(0, 5), ...hits.slice(-5)] : hits;
    const sample = sampleHits.map((hit) => `${entry.file}:${hit.line} — ${hit.text}`).join("; ");
    ok(
      hits.length === entry.expectedCount,
      `raw-color allowlist count for ${entry.file} is pinned at ${entry.expectedCount} (got ${hits.length})${hits.length === entry.expectedCount ? "" : `; hits: ${sample}`}`,
    );
  }

  const tsRawFiles = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(?:ts|tsx)$/i.test(name) && !/\.d\.ts$/i.test(name)) tsRawFiles.push(full);
    }
  };
  walk(path.join(ROOT, "src"));
  tsRawFiles.sort();

  // ---------------------------------------------------------------------------
  // 4a. Fallback-token parity: cssToken()/inline var() fallbacks must equal
  // current tokens.css defaults; non-color fallbacks use narrow pinned exceptions.
  // ---------------------------------------------------------------------------
  const fallbackStats = {};
  const fallbackViolations = [];
  const nonColorExceptionMatches = new Map();
  const registerFallback = (file, token, fallback, line) => {
    const stat = fallbackStats[file] || (fallbackStats[file] = { total: 0, color: 0, nonColor: 0, lines: [] });
    stat.total += 1;
    stat.lines.push(line);
    const normalizedFallback = normalizeFallback(fallback);
    if (/^#[0-9a-fA-F]{3,8}$/.test(normalizedFallback)) {
      stat.color += 1;
      const resolved = resolveToken(token);
      if (!resolved || resolved.value === null) {
        const message = `${file}:${line} — fallback token ${token} is not defined in tokens.css`;
        fallbackViolations.push(message);
        ok(false, message);
        return;
      }
      const expectedDefault = normalizeValue(resolved.value);
      if (!/^#[0-9a-f]{3,8}$/.test(expectedDefault)) {
        const message = `${file}:${line} — fallback token ${token} tokens.css default is not a hex color (${resolved.value})`;
        fallbackViolations.push(message);
        ok(false, message);
        return;
      }
      const actual = normalizedFallback.toLowerCase();
      const message = `${file}:${line} — ${token} fallback ${actual} must equal tokens.css default ${expectedDefault}`;
      if (actual !== expectedDefault) {
        fallbackViolations.push(`${file}:${line} — ${token} fallback ${actual} != tokens.css default ${expectedDefault}`);
        ok(false, message);
      } else {
        ok(true, message);
      }
      return;
    }
    stat.nonColor += 1;
    const key = `${file}|${token}|${normalizedFallback}`;
    const exception = NON_COLOR_FALLBACK_EXCEPTIONS.find(
      (entry) => `${entry.file}|${entry.token}|${normalizeFallback(entry.fallback)}` === key,
    );
    if (!exception) {
      const message = `${file}:${line} — non-color fallback for ${token} (${normalizedFallback}) is not in the documented exception allowlist`;
      fallbackViolations.push(message);
      ok(false, message);
      return;
    }
    nonColorExceptionMatches.set(key, (nonColorExceptionMatches.get(key) || 0) + 1);
    ok(true, `${file}:${line} — non-color fallback ${token} matches documented exception`);
  };

  for (const file of tsRawFiles) {
    const relPath = rel(file);
    const masked = maskTsComments(read(file));
    const lineOf = makeLineCounter(masked);
    const cssTokenCalls = findCssTokenCalls(masked, lineOf);
    const varFallbackCalls = findVarFallbackCalls(masked, lineOf);
    const expectedEntry = FALLBACK_ALLOWLIST[relPath];
    if (cssTokenCalls.length > 0) {
      if (!expectedEntry || expectedEntry.kind !== "cssToken") {
        for (const call of cssTokenCalls) {
          const message = `${relPath}:${call.line} — cssToken() fallback is not allowlisted (only TerminalSession/MermaidBlock)`;
          fallbackViolations.push(message);
          ok(false, message);
        }
      } else {
        for (const call of cssTokenCalls) {
          if (call.invalid) {
            const message = `${relPath}:${call.line} — ${call.invalid}`;
            fallbackViolations.push(message);
            ok(false, message);
            continue;
          }
          registerFallback(relPath, call.token, call.fallback, call.line);
        }
      }
    }
    if (varFallbackCalls.length > 0) {
      if (!expectedEntry || expectedEntry.kind !== "cssVar") {
        for (const call of varFallbackCalls) {
          const message = `${relPath}:${call.line} — var() fallback is not allowlisted (${call.token})`;
          fallbackViolations.push(message);
          ok(false, message);
        }
      } else {
        for (const call of varFallbackCalls) registerFallback(relPath, call.token, call.fallback, call.line);
      }
    }
  }
  const indexHtmlClean = stripHtmlComments(read(path.join(ROOT, "index.html")));
  const indexHtmlLineOf = makeLineCounter(indexHtmlClean);
  for (const call of findVarFallbackCalls(indexHtmlClean, indexHtmlLineOf)) {
    registerFallback("index.html", call.token, call.fallback, call.line);
  }
  for (const [file, expected] of Object.entries(FALLBACK_ALLOWLIST)) {
    const stat = fallbackStats[file] || { total: 0, color: 0, nonColor: 0, lines: [] };
    const mismatch = stat.total !== expected.total || stat.color !== expected.color || stat.nonColor !== expected.nonColor;
    ok(
      !mismatch,
      `fallback allowlist count for ${file} must stay ${expected.total} total (${expected.color} color, ${expected.nonColor} non-color); got ${stat.total} total (${stat.color} color, ${stat.nonColor} non-color) at lines ${stat.lines.join(", ")}`,
    );
  }
  for (const exception of NON_COLOR_FALLBACK_EXCEPTIONS) {
    const key = `${exception.file}|${exception.token}|${normalizeFallback(exception.fallback)}`;
    const matched = nonColorExceptionMatches.get(key) || 0;
    ok(
      matched === exception.count,
      `non-color fallback exception ${exception.file} ${exception.token} must match ${exception.count} occurrence(s), got ${matched} (stale or changed exception: ${exception.reason})`,
    );
  }
  const fallbackTotalColor = Object.values(fallbackStats).reduce((sum, stat) => sum + stat.color, 0);
  const fallbackTotalNonColor = Object.values(fallbackStats).reduce((sum, stat) => sum + stat.nonColor, 0);
  ok(
    fallbackViolations.length === 0,
    `all cssToken()/var() fallbacks match tokens.css defaults or pinned non-color exceptions: ${fallbackViolations.slice(0, 12).join("; ")}`,
  );

  const cssRawViolations = [];
  let whiteShadowAllowlistHits = 0;
  const whiteShadowHitLocations = [];
  const usedWhiteRgba = new Set();
  const usedWhiteMix = new Set();
  for (const sheet of sheets) {
    if (sheet.name === "tokens.css" || sheet.name === "signature.css") continue;
    for (const decl of sheet.decls) {
      const hits = findRawColorsInValue(decl.value);
      if (hits.length === 0) continue;
      const narrowWhiteShadow =
        (sheet.name === "app.css" || sheet.name === "settings.css") &&
        decl.prop === "box-shadow" &&
        (() => {
          let rest = decl.value.replace(
            /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*([0-9.]+)\s*\)/g,
            (match, alpha) => {
              if (!WHITE_SHADOW_RGBA_ALPHAS.includes(alpha)) return match;
              usedWhiteRgba.add(alpha);
              return " ";
            },
          );
          rest = rest.replace(
            /color-mix\(\s*in srgb\s*,\s*white\s+([0-9.]+)%\s*,\s*transparent\s*\)/g,
            (match, pct) => {
              if (!WHITE_SHADOW_MIX_PCTS.includes(pct)) return match;
              usedWhiteMix.add(pct);
              return " ";
            },
          );
          return findRawColorsInValue(rest).length === 0;
        })();
      if (narrowWhiteShadow) {
        whiteShadowAllowlistHits += hits.length;
        whiteShadowHitLocations.push(`${sheet.rel}:${decl.line} — ${decl.prop}: ${hits.map((hit) => hit.text).join(", ")}`);
        continue;
      }
      cssRawViolations.push(`${sheet.rel}:${decl.line} — ${decl.prop}: ${hits.map((hit) => hit.text).join(", ")}`);
    }
  }
  const whiteShadowSample =
    whiteShadowHitLocations.length > 10
      ? [...whiteShadowHitLocations.slice(0, 5), ...whiteShadowHitLocations.slice(-5)].join("; ")
      : whiteShadowHitLocations.join("; ");
  ok(
    whiteShadowAllowlistHits === WHITE_SHADOW_ALLOWLIST_HITS,
    `white box-shadow highlight allowlist is pinned at ${WHITE_SHADOW_ALLOWLIST_HITS} hits (got ${whiteShadowAllowlistHits})${whiteShadowAllowlistHits === WHITE_SHADOW_ALLOWLIST_HITS ? "" : `; hits: ${whiteShadowSample}`}`,
  );
  ok(
    usedWhiteRgba.size === WHITE_SHADOW_RGBA_ALPHAS.length && WHITE_SHADOW_RGBA_ALPHAS.every((alpha) => usedWhiteRgba.has(alpha)),
    `white box-shadow rgba allowlist entries all match (${[...usedWhiteRgba].join(", ")})`,
  );
  ok(
    usedWhiteMix.size === WHITE_SHADOW_MIX_PCTS.length && WHITE_SHADOW_MIX_PCTS.every((pct) => usedWhiteMix.has(pct)),
    `white box-shadow color-mix allowlist entries all match (${[...usedWhiteMix].join(", ")})`,
  );
  ok(cssRawViolations.length === 0, `no raw color literals in non-allowlisted stylesheets: ${cssRawViolations.slice(0, 12).join("; ")}`);

  const tsRawViolations = [];
  const tsExemptCounts = {};
  let themeStudioRawHits = 0;
  let themeStudioScanned = false;
  const tsxNativeHits = [];
  let tsxScanned = 0;
  for (const file of tsRawFiles) {
    const relPath = rel(file);
    const source = read(file);
    const masked = maskTsComments(source);
    if (relPath.endsWith(".tsx")) {
      tsxScanned += 1;
      const native = /<\s*\/?\s*(?:select|option)\b/i.exec(masked);
      if (native) {
        const line = masked.slice(0, native.index).split("\n").length;
        tsxNativeHits.push(`${relPath}:${line} — ${native[0]}`);
      }
    }
    if (RAW_FILE_ALLOWLIST.some((entry) => entry.file === relPath)) continue;
    const lineOf = makeLineCounter(masked);
    if (relPath === "src/components/TerminalSession.tsx" || relPath === "src/components/MermaidBlock.tsx") {
      const allowed = [...masked.matchAll(/cssToken\("--[a-z0-9-]+",\s*"#[0-9a-fA-F]{3,8}"\)/g)];
      const expectedExempt = TS_EXEMPT_EXPECTED[relPath];
      ok(
        allowed.length === expectedExempt,
        `${relPath} cssToken fallback allowlist is pinned at ${expectedExempt} (got ${allowed.length})${allowed.length === expectedExempt ? "" : `; lines: ${allowed.map((match) => lineOf(match.index)).join(", ")}`}`,
      );
      tsExemptCounts[relPath] = allowed.length;
      const stripped = allowed.reduce((acc, match) => acc.replace(match[0], " ".repeat(match[0].length)), masked);
      for (const hit of findTsRawColors(stripped)) {
        tsRawViolations.push(`${relPath}:${lineOf(hit.index)} — ${hit.text}`);
      }
      continue;
    }
    if (relPath === "src/lib/rich-media.ts") {
      const block = masked.match(/export const NOCTURNE_MERMAID_PALETTE[^=]*=\s*\{([\s\S]*?)\n\};/);
      ok(Boolean(block), "src/lib/rich-media.ts defines NOCTURNE_MERMAID_PALETTE fallback palette");
      if (block) {
        const expectedPalette = {
          background: spec.NOCTURNE_TOKEN_DEFAULTS.bgElevated,
          mainBkg: spec.NOCTURNE_TOKEN_DEFAULTS.surfaceActive,
          primaryColor: spec.NOCTURNE_TOKEN_DEFAULTS.surfaceActive,
          primaryTextColor: spec.NOCTURNE_TOKEN_DEFAULTS.text,
          primaryBorderColor: spec.NOCTURNE_TOKEN_DEFAULTS.accent,
          lineColor: spec.NOCTURNE_TOKEN_DEFAULTS.accent,
          secondaryColor: spec.NOCTURNE_TOKEN_DEFAULTS.surface,
          tertiaryColor: spec.NOCTURNE_TOKEN_DEFAULTS.bgElevated,
          edgeLabelBackground: spec.NOCTURNE_TOKEN_DEFAULTS.bgElevated,
        };
        const allowedLine = /^\s*(background|mainBkg|primaryColor|primaryTextColor|primaryBorderColor|lineColor|secondaryColor|tertiaryColor|edgeLabelBackground):\s*"(#[0-9a-fA-F]{6})",\s*$/gm;
        const allowed = [...block[1].matchAll(allowedLine)];
        const blockStart = block.index;
        const bodyStart = block.index + block[0].indexOf(block[1]);
        ok(
          allowed.length === 9,
          `src/lib/rich-media.ts Mermaid fallback palette allowlist matches 9 exact token fallbacks (${allowed.length})${allowed.length === 9 ? "" : `; lines: ${allowed.map((match) => lineOf(bodyStart + match.index)).join(", ")}`}`,
        );
        tsExemptCounts[relPath] = allowed.length;
        for (const match of allowed) {
          const property = match[1];
          const hex = match[2].toLowerCase();
          ok(
            Object.prototype.hasOwnProperty.call(expectedPalette, property) && hex === expectedPalette[property],
            `src/lib/rich-media.ts Mermaid fallback ${property} equals NOCTURNE_TOKEN_DEFAULTS (${hex} vs ${expectedPalette[property]})`,
          );
        }
        const blockRest = block[1].replace(allowedLine, " ");
        for (const hit of findTsRawColors(blockRest)) {
          tsRawViolations.push(`${relPath}:${lineOf(bodyStart + hit.index)} (NOCTURNE_MERMAID_PALETTE) — ${hit.text}`);
        }
        const blockEnd = block.index + block[0].length;
        const outside = masked.slice(0, blockStart) + masked.slice(blockEnd);
        for (const hit of findTsRawColors(outside)) tsRawViolations.push(`${relPath}:${lineOf(hit.index)} — ${hit.text}`);
      }
      continue;
    }
    if (relPath === "src/lib/theme-css.ts") {
      const allowedRe = /mixHex\(\s*tokens\.bg\s*,\s*"#000000"\s*,\s*(?:0\.25|0\.2|0\.82)\s*\)/g;
      const allowed = [...masked.matchAll(allowedRe)];
      ok(
        allowed.length === 3,
        `src/lib/theme-css.ts derivation darkening allowlist matches 3 mixHex constants (${allowed.length})${allowed.length === 3 ? "" : `; lines: ${allowed.map((match) => lineOf(match.index)).join(", ")}`}`,
      );
      tsExemptCounts[relPath] = allowed.length;
      let stripped = masked;
      for (const match of allowed) stripped = stripped.replace(match[0], " ".repeat(match[0].length));
      for (const hit of findTsRawColors(stripped)) tsRawViolations.push(`${relPath}:${lineOf(hit.index)} — ${hit.text}`);
      continue;
    }
    if (relPath === "src/components/ThemeStudio.tsx") {
      const hits = findTsRawColors(masked);
      themeStudioScanned = true;
      themeStudioRawHits = hits.length;
      continue;
    }
    for (const hit of findTsRawColors(masked)) {
      tsRawViolations.push(`${relPath}:${lineOf(hit.index)} — ${hit.text}`);
    }
  }
  ok(tsxScanned > 0, `scanned ${tsxScanned} TSX files for raw colors and native controls`);
  ok(tsRawViolations.length === 0, `no raw color literals in non-allowlisted TS/TSX source: ${tsRawViolations.slice(0, 12).join("; ")}`);
  ok(tsxNativeHits.length === 0, `no native <select>/<option> elements in src TSX: ${tsxNativeHits.slice(0, 8).join("; ")}`);
  for (const [file, expected] of Object.entries(TS_EXEMPT_EXPECTED)) {
    ok(
      tsExemptCounts[file] === expected,
      `TS/TSX raw-color exemption ${file} is pinned at ${expected} (got ${tsExemptCounts[file] ?? "missing"})`,
    );
  }
  ok(
    themeStudioScanned && themeStudioRawHits === 0,
    `src/components/ThemeStudio.tsx uses NOCTURNE_TOKEN_DEFAULTS without raw color fallbacks (scanned=${themeStudioScanned}, hits=${themeStudioRawHits})`,
  );

  // ---------------------------------------------------------------------------
  // 5. Z-index table, exact token migration and narrow raw exceptions.
  // ---------------------------------------------------------------------------
  const zTokenDefs = new Map();
  for (const [name, decl] of tokensRaw.entries()) {
    if (/^--z-[a-z0-9-]+$/.test(name)) zTokenDefs.set(name, decl);
  }
  ok(zTokenDefs.size === Object.keys(Z_TOKENS).length, `tokens.css defines all ${Object.keys(Z_TOKENS).length} --z-* layer tokens (${zTokenDefs.size})`);
  for (const [name, expected] of Object.entries(Z_TOKENS)) {
    const rawValue = resolveToken(name).value;
    ok(normalizeValue(rawValue || "") === String(expected), `z-index token ${name} = ${expected} (got ${rawValue})`);
  }
  ok(new Set(Object.values(Z_TOKENS)).size === Object.values(Z_TOKENS).length, "z-index layer token values are unique");
  for (let index = 1; index < Z_ORDER.length; index += 1) {
    const higher = Z_TOKENS[Z_ORDER[index - 1]];
    const lower = Z_TOKENS[Z_ORDER[index]];
    ok(higher > lower, `z-index layer order ${Z_ORDER[index - 1]} (${higher}) > ${Z_ORDER[index]} (${lower})`);
  }

  const zViolations = [];
  const matchedZExceptions = new Set();
  let signatureRawZCount = 0;
  let zTokenRefs = 0;
  for (const sheet of sheets) {
    for (const decl of sheet.decls) {
      if (decl.prop !== "z-index") continue;
      const value = decl.valueClean.trim();
      if (sheet.name === "signature.css") {
        if (/^-?\d+$/.test(value)) signatureRawZCount += 1;
        continue;
      }
      const tokenMatch = value.match(/^var\((--z-[a-z0-9-]+)\)$/);
      if (tokenMatch) {
        zTokenRefs += 1;
        ok(zTokenDefs.has(tokenMatch[1]), `${sheet.rel}:${decl.line} — unknown z-index token ${tokenMatch[1]}`);
        continue;
      }
      if (/^-?\d+$/.test(value)) {
        const key = `${sheet.name}|${decl.selector}`;
        if (Z_RAW_EXCEPTIONS.get(key) === Number(value)) {
          matchedZExceptions.add(key);
          continue;
        }
        zViolations.push(`${sheet.rel}:${decl.line} — ${decl.selector} z-index: ${value} is raw`);
        continue;
      }
      zViolations.push(`${sheet.rel}:${decl.line} — ${decl.selector} unsupported z-index: ${value}`);
    }
  }
  ok(signatureRawZCount > 0, `signature.css keeps its legacy raw z-index declarations (${signatureRawZCount}, documented allowlist)`);
  ok(zTokenRefs > 0, `stylesheets consume --z-* tokens (${zTokenRefs} declarations)`);
  ok(zViolations.length === 0, `raw z-index is limited to signature.css and ${Z_RAW_EXCEPTIONS.size} narrow exceptions: ${zViolations.slice(0, 12).join("; ")}`);
  const staleZ = [...Z_RAW_EXCEPTIONS.keys()].filter((key) => !matchedZExceptions.has(key));
  ok(staleZ.length === 0, `z-index raw exception allowlist has no stale entries (${staleZ.join(", ")})`);
  ok(
    Z_RAW_EXCEPTIONS.size === Z_RAW_EXCEPTION_COUNT,
    `z-index raw exception allowlist is pinned at ${Z_RAW_EXCEPTION_COUNT} entries (got ${Z_RAW_EXCEPTIONS.size})`,
  );
  const tokenValues = new Set(Object.values(Z_TOKENS));
  for (const [key, value] of Z_RAW_EXCEPTIONS.entries()) {
    ok(!tokenValues.has(value) && value < Z_TOKENS["--z-modal"], `z-index raw exception ${key} (${value}) is local below the named layer table`);
  }
  for (const [name, selector] of CONFIRM_OVERLAYS) {
    const decls = declsMatching(name, selector).filter((decl) => decl.prop === "z-index");
    ok(decls.length > 0 && decls.every((decl) => decl.valueClean.trim() === "var(--z-confirm)"), `${name} ${selector} uses var(--z-confirm)`);
  }
  for (const [name, selector, expected] of [
    ["settings.css", ".permission-overlay", "var(--z-permission)"],
    ["visual-capture.css", ".visual-overlay", "var(--z-visual-capture)"],
    ["accessibility.css", ".reader-overlay", "var(--z-reader)"],
    ["app.css", ".theme-preview-bar", "var(--z-preview)"],
    ["app.css", ".harness-select-menu", "var(--z-select)"],
    ["app.css", ".media-lightbox", "var(--z-media-lightbox)"],
    ["app.css", ".toasts", "var(--z-toast)"],
    ["app.css", ".modal-overlay", "var(--z-modal)"],
    ["app.css", ".modal-overlay-top", "var(--z-modal-top)"],
    ["app.css", ".titlebar", "var(--z-sticky)"],
    ["app.css", ".popover-backdrop", "var(--z-popover)"],
    ["app.css", ".slash-popover", "var(--z-dropdown)"],
    ["app.css", ".session-menu, .dropdown-menu", "var(--z-topbar-popover)"],
    ["app.css", ".profile-menu", "var(--z-topbar-popover)"],
    ["ide.css", ".ide-overlay", "var(--z-ide-overlay)"],
    ["context-breakdown.css", ".context-breakdown-bar-free", "var(--z-base)"],
    ["ide.css", ".ide-active-line", "var(--z-base)"],
  ]) {
    const decls = declsMatching(name, selector).filter((decl) => decl.prop === "z-index");
    ok(decls.length > 0 && decls.some((decl) => decl.valueClean.trim() === expected), `${name} ${selector} uses ${expected}`);
  }

  // ---------------------------------------------------------------------------
  // 6. Reduced-motion guards and !important animation/transition policy.
  // ---------------------------------------------------------------------------
  const baseSheet = sheetByName.get("base.css");
  const reducedMotionMediaBlocks = findAtRuleBlocks(baseSheet.masked, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g);
  const globalMediaBlock = reducedMotionMediaBlocks.find(
    (block) =>
      /(?:^|[{},\s])\*(?:\s*,|\s*\{)/m.test(block.content) &&
      block.content.includes("::before") &&
      block.content.includes("::after"),
  );
  ok(Boolean(globalMediaBlock), "base.css defines a global @media (prefers-reduced-motion: reduce) universal guard");
  if (globalMediaBlock) {
    ok(/animation-duration\s*:\s*0\.001ms\s*!important/i.test(globalMediaBlock.content), "global reduced-motion guard disables animation-duration");
    ok(/animation-iteration-count\s*:\s*1\s*!important/i.test(globalMediaBlock.content), "global reduced-motion guard caps animation-iteration-count");
    ok(/transition-duration\s*:\s*0\.001ms\s*!important/i.test(globalMediaBlock.content), "global reduced-motion guard disables transition-duration");
  }
  const htmlReducedGuard = baseSheet.noComments.match(
    /html\[data-reduced-motion="true"\]\s*\*\s*,\s*html\[data-reduced-motion="true"\]\s*\*::before\s*,\s*html\[data-reduced-motion="true"\]\s*\*::after\s*\{([^}]*)\}/,
  );
  ok(Boolean(htmlReducedGuard), "base.css defines the html[data-reduced-motion=true] universal guard");
  if (htmlReducedGuard) {
    ok(/animation-duration\s*:\s*0\.001ms\s*!important/i.test(htmlReducedGuard[1]), "html reduced-motion guard disables animation-duration");
    ok(/animation-iteration-count\s*:\s*1\s*!important/i.test(htmlReducedGuard[1]), "html reduced-motion guard caps animation-iteration-count");
    ok(/transition-duration\s*:\s*0\.001ms\s*!important/i.test(htmlReducedGuard[1]), "html reduced-motion guard disables transition-duration");
    ok(/scroll-behavior\s*:\s*auto\s*!important/i.test(htmlReducedGuard[1]), "html reduced-motion guard disables smooth scroll");
  }
  let importantMotionCount = 0;
  const importantMotionViolations = [];
  for (const sheet of sheets) {
    for (const decl of sheet.decls) {
      if (!decl.important || !/^(?:animation|transition|scroll-behavior)/i.test(decl.prop)) continue;
      importantMotionCount += 1;
      const value = decl.valueClean.toLowerCase();
      const allowed =
        (decl.prop === "animation" || decl.prop === "transition") && value === "none"
          ? true
          : (decl.prop === "animation-duration" || decl.prop === "transition-duration") && /^(?:0\.001ms|0s|0ms)$/.test(value)
            ? true
            : decl.prop === "animation-iteration-count" && value === "1"
              ? true
              : (decl.prop === "animation-delay" || decl.prop === "transition-delay") && /^(?:0s|0ms)$/.test(value)
                ? true
                : decl.prop === "animation-play-state" && value === "paused"
                  ? true
                  : decl.prop === "scroll-behavior" && value === "auto";
      if (!allowed) importantMotionViolations.push(`${sheet.rel}:${decl.line} — ${decl.prop}: ${decl.value} defeats reduced motion`);
    }
  }
  ok(importantMotionCount > 0, `reduced-motion !important guards found (${importantMotionCount})`);
  ok(importantMotionViolations.length === 0, `no !important animation/transition override defeats reduced motion: ${importantMotionViolations.slice(0, 8).join("; ")}`);
  const signatureNoComments = sheetByName.get("signature.css").noComments;
  ok(
    /\.nook-office\.is-paused\s+\.office-scene\s+\*\s*\{[^}]*animation\s*:\s*none\s*!important[^}]*transition\s*:\s*none\s*!important/s.test(signatureNoComments),
    "signature.css pauses Nook Office animations under .is-paused",
  );
  ok(
    /\.nook-figure\s+\*\s*\{[^}]*animation\s*:\s*none\s*!important/s.test(signatureNoComments),
    "signature.css disables Nook figure animations under reduced motion",
  );
  ok(
    !/\.nook-figure\[data-state="rest"\][^{]*\{[^}]*\banimation\s*:/s.test(signatureNoComments),
    "Nook rest pose declares no idle animation in signature.css",
  );

  // 6a. Resting Nook invariants: base/resting character and Office selectors
  // must not add filter/backdrop-filter effects or base/rest-pose animations;
  // pose animations stay active, and paused/reduced-motion guards stay intact.
  const EXPECTED_ANIMATED_NOOK_STATES = [
    "think",
    "work-type",
    "work-study",
    "work-plan",
    "terminal",
    "browser",
    "swarm",
    "compact",
    "ask",
    "error",
    "done",
    "sleep",
  ];
  const isNookSelector = (selector) =>
    /\.(?:nook-(?!(?:theme-editor|editor-|preset|color-))[a-z0-9-]+|office-[a-z0-9-]+)/.test(selector);
  const hasActiveNookState = (selector) =>
    /\[data-state=/.test(selector) ||
    /\.is-(?:active|live|paused|blinking|narrow|happy|done|sleeping|enabled|disabled)\b/.test(selector) ||
    /:hover|:focus|:active\b/.test(selector) ||
    /\[data-reduced-motion/.test(selector) ||
    /\.zone-/.test(selector) ||
    /:not\(/.test(selector) ||
    /::/.test(selector);
  const nookRestingViolations = [];
  const nookActiveStateAnimations = new Set();
  let nookBaseDeclarations = 0;
  let nookOfficeLiveAnimations = 0;
  for (const sheet of sheets) {
    const withoutReducedMotion = blankAtRuleBlocks(sheet.masked, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g);
    const withoutReducedMotionSource = blankAtRuleBlocks(sheet.noComments, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g);
    const nookDecls = parseCssDeclarations(withoutReducedMotion, sheet.lineOf, withoutReducedMotionSource);
    for (const decl of nookDecls) {
      if (!isNookSelector(decl.selector)) continue;
      const isBase = !hasActiveNookState(decl.selector);
      const isRest = /\[data-state="rest"\]/.test(decl.selector);
      if (isBase) nookBaseDeclarations += 1;
      if ((isBase || isRest) && (decl.prop === "filter" || decl.prop === "backdrop-filter")) {
        nookRestingViolations.push(
          `${sheet.rel}:${decl.line} — resting Nook selector ${decl.selector} must not declare ${decl.prop}: ${decl.value}`,
        );
      }
      if ((isBase || isRest) && (decl.prop === "animation" || decl.prop.startsWith("animation-"))) {
        nookRestingViolations.push(
          `${sheet.rel}:${decl.line} — resting Nook selector ${decl.selector} must not declare ${decl.prop}: ${decl.value}`,
        );
      }
      if (decl.prop === "animation" && decl.valueClean.toLowerCase() !== "none" && !/\[data-reduced-motion/.test(decl.selector)) {
        const stateMatch = decl.selector.match(/\[data-state="([^"]+)"\]/);
        if (stateMatch && stateMatch[1] !== "rest" && !/\.is-paused\b/.test(decl.selector)) {
          nookActiveStateAnimations.add(stateMatch[1]);
        }
        if (/\.nook-office\.is-live\b/.test(decl.selector)) nookOfficeLiveAnimations += 1;
      }
    }
  }
  ok(nookBaseDeclarations > 0, `audited resting Nook base declarations (${nookBaseDeclarations})`);
  ok(
    nookRestingViolations.length === 0,
    `resting Nook base/rest selectors declare no filter/backdrop-filter and no base/rest-pose animation: ${nookRestingViolations.slice(0, 12).join("; ")}`,
  );
  const missingAnimatedStates = EXPECTED_ANIMATED_NOOK_STATES.filter((state) => !nookActiveStateAnimations.has(state));
  ok(
    missingAnimatedStates.length === 0,
    `active Nook pose states keep their animations (${EXPECTED_ANIMATED_NOOK_STATES.length} required states; missing: ${missingAnimatedStates.join(", ")})`,
  );
  ok(!nookActiveStateAnimations.has("rest"), "Nook rest state has no animation declarations");
  ok(nookOfficeLiveAnimations >= 3, `Nook Office keeps its live-only animations (${nookOfficeLiveAnimations} declarations)`);

  const signatureSheet = sheetByName.get("signature.css");
  const signatureDecls = parseCssDeclarations(signatureSheet.masked, signatureSheet.lineOf, signatureSheet.noComments);
  const pausedGuardDecls = signatureDecls.filter((decl) => /\.nook-office\.is-paused\s+\.office-scene\s+\*/.test(decl.selector));
  ok(
    pausedGuardDecls.some((decl) => decl.prop === "animation" && decl.valueClean.toLowerCase() === "none" && decl.important) &&
      pausedGuardDecls.some((decl) => decl.prop === "transition" && decl.valueClean.toLowerCase() === "none" && decl.important),
    `signature.css .nook-office.is-paused .office-scene * guard sets animation/transition none !important (${pausedGuardDecls.length} declarations)`,
  );
  const idleGuardDecls = signatureDecls.filter((decl) => /\.nook-office:not\(\.is-live\)\s+\.office-scene\s+\*/.test(decl.selector));
  ok(
    idleGuardDecls.some((decl) => decl.prop === "animation" && decl.valueClean.toLowerCase() === "none" && decl.important) &&
      idleGuardDecls.some((decl) => decl.prop === "transition" && decl.valueClean.toLowerCase() === "none" && decl.important),
    "signature.css .nook-office:not(.is-live) .office-scene * guard sets animation/transition none !important",
  );
  const htmlFigureReduced = signatureDecls.filter(
    (decl) =>
      /html\[data-reduced-motion="true"\]\s+\.nook-figure\s+\*/.test(decl.selector) &&
      decl.prop === "animation" &&
      decl.valueClean.toLowerCase() === "none" &&
      decl.important,
  );
  ok(htmlFigureReduced.length > 0, "signature.css html[data-reduced-motion=true] .nook-figure * guard sets animation: none !important");
  const officeReduced = signatureDecls.filter(
    (decl) =>
      /html\[data-reduced-motion="true"\]\s+\.nook-office\s+\*/.test(decl.selector) &&
      /html\[data-reduced-motion="true"\]\s+\.office-scene\s+\*/.test(decl.selector) &&
      decl.prop === "animation" &&
      decl.valueClean.toLowerCase() === "none" &&
      decl.important,
  );
  ok(officeReduced.length > 0, "signature.css html[data-reduced-motion=true] .nook-office/.office-scene * guard sets animation: none !important");
  const poseReduced = signatureDecls.some(
    (decl) =>
      /html\[data-reduced-motion="true"\]\s+\.nook-pose-wrap/.test(decl.selector) &&
      /html\[data-reduced-motion="true"\]\s+\.nook-aura/.test(decl.selector) &&
      decl.prop === "transition" &&
      decl.valueClean.toLowerCase() === "none",
  );
  ok(poseReduced, "signature.css html[data-reduced-motion=true] .nook-pose-wrap/.nook-aura guard disables transitions");
  const signatureReducedMedia = findAtRuleBlocks(signatureSheet.masked, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g);
  ok(
    signatureReducedMedia.some((block) => /\.nook-figure\s+\*\s*\{[^}]*animation\s*:\s*none\s*!important/s.test(block.content)),
    "signature.css @media (prefers-reduced-motion: reduce) disables .nook-figure animations",
  );
  ok(
    signatureReducedMedia.some((block) => /\.nook-pose-wrap\s*,\s*\.nook-aura\s*\{[^}]*transition\s*:\s*none/s.test(block.content)),
    "signature.css @media (prefers-reduced-motion: reduce) disables .nook-pose-wrap/.nook-aura transitions",
  );

  // ---------------------------------------------------------------------------
  // 7. Structural CSS checks: balanced delimiters, @import, scrollbar bans.
  // ---------------------------------------------------------------------------
  const importViolations = [];
  const balanceViolations = [];
  const scrollbarViolations = [];
  let scrollbarWidthCount = 0;
  for (const sheet of sheets) {
    if (/@import\b/i.test(sheet.masked)) importViolations.push(sheet.rel);
    const balanceError = findBalanceError(sheet.masked, sheet.lineOf);
    if (balanceError) balanceViolations.push(`${sheet.rel}: ${balanceError}`);
    for (const decl of sheet.decls) {
      if (decl.prop === "scrollbar-color") {
        scrollbarViolations.push(`${sheet.rel}:${decl.line} — scrollbar-color is banned`);
      }
      if (decl.prop === "scrollbar-width") {
        scrollbarWidthCount += 1;
        if (decl.valueClean.toLowerCase() !== "none") {
          scrollbarViolations.push(`${sheet.rel}:${decl.line} — scrollbar-width: ${decl.valueClean} (only none allowed)`);
        }
      }
    }
  }
  ok(importViolations.length === 0, `no unexpected @import in imported stylesheets (${importViolations.join(", ")})`);
  ok(balanceViolations.length === 0, `balanced braces/parens/brackets in every imported stylesheet: ${balanceViolations.slice(0, 8).join("; ")}`);
  ok(scrollbarWidthCount > 0, `intentional scrollbar-width: none declarations found (${scrollbarWidthCount})`);
  ok(scrollbarViolations.length === 0, `no banned scrollbar-width: thin/non-none or scrollbar-color rules: ${scrollbarViolations.slice(0, 8).join("; ")}`);

  Object.assign(summary, {
    checks,
    sheets: sheets.length,
    varRefs: varRefCount,
    distinctVars: uniqueRefs.size,
    tokenDefs: tokensRaw.size,
    runtimeVars: runtimeNames.length,
    semanticVars: Object.keys(semantic).length,
    legacyMappings: legacyKeys.length,
    requiredVars: REQUIRED_THEME_VARS.length,
    contrastChecks: spec.THEME_CONTRAST_CHECKS.length,
    builtins: spec.THEME_BUILTINS.length,
    rawAllowlistFiles: RAW_FILE_ALLOWLIST.length,
    rawAllowlistCounts,
    fallbackParity: {
      files: Object.keys(FALLBACK_ALLOWLIST).length,
      colorFallbacks: fallbackTotalColor,
      nonColorFallbacks: fallbackTotalNonColor,
      nonColorExceptions: NON_COLOR_FALLBACK_EXCEPTIONS.length,
    },
    whiteShadowAllowlistHits,
    tsExemptions: tsExemptCounts,
    zTokens: zTokenDefs.size,
    zTokenRefs,
    zRawExceptions: matchedZExceptions.size,
    importantMotionGuards: importantMotionCount,
    nookResting: {
      baseDeclarations: nookBaseDeclarations,
      activeAnimatedStates: nookActiveStateAnimations.size,
      officeLiveAnimations: nookOfficeLiveAnimations,
      bannedDeclarations: nookRestingViolations.length,
    },
    tsxFiles: tsxScanned,
    scrollbarWidthNone: scrollbarWidthCount,
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error("DESIGN_TOKENS_FAIL " + JSON.stringify({ checks, failures: failures.length }));
  for (const failure of failures.slice(0, 120)) console.error("FAIL " + failure);
  if (failures.length > 120) console.error(`... ${failures.length - 120} more failures`);
  process.exitCode = 1;
} else {
  console.log("DESIGN_TOKENS_OK " + JSON.stringify(summary));
}
