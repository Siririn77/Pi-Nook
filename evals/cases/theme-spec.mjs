/**
 * theme-spec — shared theme contract unit test: strict spec/token validation,
 * OKLCH color math, contrast audit/auto-fix, exact Nocturne defaults, built-in
 * presets and CSS variable mapping.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tmp = mkdtempSync(path.join(os.tmpdir(), "theme-spec-unit-"));
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks += 1; };

try {
  await build({
    entryPoints: ["src/lib/theme-spec.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "theme-spec.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["src/lib/theme-css.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "theme-css.mjs"),
    platform: "node",
  });
  const mod = await import(pathToFileURL(path.join(tmp, "theme-spec.mjs")).href);
  const themeCss = await import(pathToFileURL(path.join(tmp, "theme-css.mjs")).href);

  // 1. Nocturne defaults match tokens.css and derive exactly from canonical spec.
  const css = readFileSync("src/styles/tokens.css", "utf8");
  const cssVar = (name) => {
    const match = css.match(new RegExp(`--${name}:\\s*([^;]+);`));
    return match ? match[1].trim().toLowerCase() : null;
  };
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.bg === cssVar("stage"), "Nocturne bg matches tokens.css --stage");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.surface === cssVar("panel"), "Nocturne surface matches tokens.css --panel");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.text === cssVar("text"), "Nocturne text matches tokens.css --text");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.accent === cssVar("accent"), "Nocturne accent matches tokens.css --accent");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.accentAlt === cssVar("lavender"), "Nocturne accentAlt matches tokens.css --lavender");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.success === cssVar("teal"), "Nocturne success matches tokens.css --teal");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.danger === cssVar("rose"), "Nocturne danger matches tokens.css --rose");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.warning === cssVar("amber"), "Nocturne warning matches tokens.css --amber");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.accentContrast === cssVar("on-accent"), "Nocturne accentContrast matches tokens.css --on-accent");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.nook.primary === cssVar("nook-primary"), "Nocturne nook.primary matches tokens.css");
  ok(mod.NOCTURNE_TOKEN_DEFAULTS.nook.eyes === cssVar("nook-eye"), "Nocturne nook.eyes matches tokens.css");
  const derivedNocturne = mod.deriveThemeTokens(mod.NOCTURNE_THEME_SPEC);
  ok(derivedNocturne && same(derivedNocturne, mod.NOCTURNE_TOKEN_DEFAULTS), "deriveThemeTokens(NOCTURNE_THEME_SPEC) equals NOCTURNE_TOKEN_DEFAULTS");
  const normalizedDefaults = mod.normalizeThemeTokens(mod.NOCTURNE_TOKEN_DEFAULTS);
  ok(normalizedDefaults && same(normalizedDefaults, mod.NOCTURNE_TOKEN_DEFAULTS), "normalizeThemeTokens round-trips Nocturne defaults");

  // 1b. Full default/runtime parity: all 25 semantic keys + geometry + runtime extras.
  const cssDefs = new Map();
  for (const match of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    if (!cssDefs.has(name)) cssDefs.set(name, []);
    cssDefs.get(name).push(match[2].trim());
  }
  const duplicateDefs = [...cssDefs.entries()].filter(([, values]) => values.length > 1).map(([name]) => name);
  ok(duplicateDefs.length === 0, "tokens.css has no duplicate custom-property declarations: " + duplicateDefs.join(", "));
  const resolveCssVar = (name, seen = new Set()) => {
    if (seen.has(name)) throw new Error("CYCLE:" + name);
    const values = cssDefs.get(name);
    if (!values || values.length === 0) return null;
    const raw = values[0];
    const exact = raw.match(/^var\((--[a-z0-9-]+)\)$/);
    if (exact) {
      const nextSeen = new Set(seen);
      nextSeen.add(name);
      return resolveCssVar(exact[1], nextSeen);
    }
    return raw.toLowerCase();
  };
  let cycleDetected = null;
  for (const name of cssDefs.keys()) {
    try {
      resolveCssVar(name);
    } catch (error) {
      if (/CYCLE:/.test(String(error.message))) {
        cycleDetected = name;
        break;
      }
      throw error;
    }
  }
  ok(cycleDetected === null, "tokens.css has no alias cycles" + (cycleDetected ? ": " + cycleDetected : ""));
  const tokenRefs = [...new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))];
  const missingRefs = tokenRefs.filter((name) => !cssDefs.has(name));
  ok(missingRefs.length === 0, "tokens.css references only defined vars: " + missingRefs.join(", "));

  const runtimeNocturne = themeCss.themeToCssVars(mod.NOCTURNE_TOKEN_DEFAULTS, mod.NOCTURNE_THEME_SPEC.style);
  const semanticNocturne = mod.themeTokensToCssVars(mod.NOCTURNE_TOKEN_DEFAULTS);
  const semanticColorKeys = [
    "bg", "bgElevated", "surface", "surfaceHover", "surfaceActive", "panel", "overlay",
    "border", "borderStrong", "text", "textDim", "textFaint", "accent", "accentAlt",
    "accentSoft", "accentContrast", "success", "warning", "danger", "info", "selection",
    "focusRing", "codeBg", "codeText", "inputBg",
  ];
  ok(semanticColorKeys.length === 25, "semantic parity covers all 25 stored color keys");
  ok(mod.THEME_COLOR_KEYS.length === 25 && semanticColorKeys.every((key) => mod.THEME_COLOR_KEYS.includes(key)), "stored ThemeColorKeys remain exactly the 25 semantic keys");
  const kebab = (key) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  for (const key of semanticColorKeys) {
    const cssName = "--" + kebab(key);
    const expected = semanticNocturne[cssName];
    const actual = resolveCssVar(cssName);
    ok(typeof expected === "string" && expected.length > 0, `themeTokensToCssVars emits ${cssName}`);
    ok(actual === String(expected).toLowerCase(), `tokens.css ${cssName} matches themeTokensToCssVars (${actual} vs ${expected})`);
    ok(String(runtimeNocturne[cssName]).toLowerCase() === String(expected).toLowerCase(), `themeToCssVars ${cssName} matches semantic value`);
  }
  const geometryExpect = [
    ["--radius-sm", mod.NOCTURNE_TOKEN_DEFAULTS.geometry.radiusSm],
    ["--radius", mod.NOCTURNE_TOKEN_DEFAULTS.geometry.radius],
    ["--radius-lg", mod.NOCTURNE_TOKEN_DEFAULTS.geometry.radiusLg],
    ["--radius-xl", mod.NOCTURNE_TOKEN_DEFAULTS.geometry.radiusXl],
  ];
  for (const [name, px] of geometryExpect) {
    ok(resolveCssVar(name) === `${px}px`, `tokens.css ${name} matches Nocturne geometry (${px}px)`);
    ok(runtimeNocturne[name] === `${px}px`, `themeToCssVars ${name} matches Nocturne geometry`);
  }
  const skippedRgb = [];
  for (const [name, runtimeValue] of Object.entries(runtimeNocturne)) {
    const actual = resolveCssVar(name);
    if (actual === null) {
      if (/-rgb$/.test(name)) {
        skippedRgb.push(name);
        continue;
      }
      ok(false, `tokens.css defines runtime var ${name}`);
      continue;
    }
    ok(actual === String(runtimeValue).toLowerCase(), `tokens.css ${name} matches themeToCssVars (${actual} vs ${runtimeValue})`);
  }
  const expectedSkippedRgb = [
    "--accent-alt-rgb", "--accent-contrast-rgb", "--accent-rgb", "--accent-soft-rgb", "--amber-rgb",
    "--bg-elevated-rgb", "--bg-rgb", "--border-rgb", "--border-strong-rgb", "--cobalt-rgb",
    "--code-bg-rgb", "--code-text-rgb", "--danger-rgb", "--deep-input-bg-rgb", "--dim-rgb",
    "--faint-rgb", "--focus-ring-rgb", "--hover-rgb", "--info-rgb", "--input-bg-rgb",
    "--lavender-rgb", "--muted-rgb", "--overlay-rgb", "--panel-raised-rgb", "--panel-rgb",
    "--panel-soft-rgb", "--rose-rgb", "--selected-rgb", "--selection-rgb", "--stage-deep-rgb",
    "--stage-rgb", "--success-rgb", "--surface-active-rgb", "--surface-hover-rgb", "--surface-rgb",
    "--teal-rgb", "--text-dim-rgb", "--text-faint-rgb", "--text-rgb", "--user-bubble-rgb",
    "--warning-rgb",
  ];
  const actualSkippedRgb = [...skippedRgb].sort();
  ok(
    actualSkippedRgb.length === expectedSkippedRgb.length &&
      expectedSkippedRgb.every((name, index) => actualSkippedRgb[index] === name),
    "only the 41 runtime RGB triplets are absent from tokens.css defaults: " + actualSkippedRgb.join(", "),
  );
  const aliasPairs = [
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
    ["--danger", "--error"],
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
  ];
  for (const [left, right] of aliasPairs) {
    const leftValue = resolveCssVar(left);
    const rightValue = resolveCssVar(right);
    ok(leftValue !== null && rightValue !== null && leftValue === rightValue, `tokens.css alias equivalence ${left} == ${right} (${leftValue} vs ${rightValue})`);
  }
  ok(runtimeNocturne["--text-muted"] === runtimeNocturne["--muted"], "runtime --text-muted aliases derived --muted");
  ok(runtimeNocturne["--success-tint"] === runtimeNocturne["--teal-tint"], "runtime --success-tint aliases --teal-tint");
  ok(runtimeNocturne["--danger-tint"] === runtimeNocturne["--error-tint"], "runtime --danger-tint aliases --error-tint");
  ok(/^rgba\(/.test(resolveCssVar("--hairline")) && /^rgba\(/.test(resolveCssVar("--hairline-soft")) && /^rgba\(/.test(resolveCssVar("--hairline-strong")), "translucent --hairline* tokens stay first-class");
  ok(resolveCssVar("--border") === mod.NOCTURNE_TOKEN_DEFAULTS.border && resolveCssVar("--border-strong") === mod.NOCTURNE_TOKEN_DEFAULTS.borderStrong, "opaque --border/--border-strong match Nocturne token defaults");
  ok(resolveCssVar("--border") !== resolveCssVar("--hairline"), "--border is distinct from translucent --hairline");

  // 1c. Static dimension scales and z-index layers (fixed primitives, not stored in theme schema).
  const expectedScales = {
    "--space-2xs": "2px",
    "--space-xs": "4px",
    "--space-sm": "8px",
    "--space-md": "12px",
    "--space-lg": "16px",
    "--space-xl": "24px",
    "--space-2xl": "32px",
    "--text-2xs": "0.625rem",
    "--text-xs": "0.6875rem",
    "--text-sm": "0.75rem",
    "--text-base": "0.8125rem",
    "--text-md": "0.875rem",
    "--text-lg": "1rem",
    "--text-xl": "1.125rem",
    "--text-2xl": "1.25rem",
    "--text-3xl": "1.5rem",
    "--leading-tight": "1.2",
    "--leading-normal": "1.5",
    "--leading-relaxed": "1.7",
    "--weight-normal": "400",
    "--weight-medium": "500",
    "--weight-semibold": "600",
    "--weight-bold": "700",
    "--radius-xs": "6px",
    "--radius-pill": "999px",
    "--duration-fast": "120ms",
    "--duration-base": "140ms",
    "--duration-slow": "180ms",
    "--duration-slower": "260ms",
    "--ease-out": "ease-out",
    "--ease-in-out": "ease-in-out",
    "--z-base": "0",
    "--z-dropdown": "30",
    "--z-sticky": "40",
    "--z-popover": "70",
    "--z-topbar-popover": "90",
    "--z-ide-overlay": "280",
    "--z-modal": "300",
    "--z-spotlight": "305",
    "--z-spotlight-top": "306",
    "--z-modal-top": "310",
    "--z-routines": "315",
    "--z-media-lightbox": "330",
    "--z-toast": "340",
    "--z-reader": "350",
    "--z-select": "360",
    "--z-visual-capture": "1200",
    "--z-model-router": "1210",
    "--z-preview": "9000",
    "--z-confirm": "10050",
    "--z-permission": "10100",
  };
  for (const [name, expected] of Object.entries(expectedScales)) {
    const actual = resolveCssVar(name);
    ok(actual === expected, `tokens.css scale ${name} = ${expected} (got ${actual})`);
  }
  const zOrder = [
    "--z-permission", "--z-confirm", "--z-preview", "--z-model-router", "--z-visual-capture",
    "--z-select", "--z-reader", "--z-toast", "--z-media-lightbox", "--z-routines",
    "--z-modal-top", "--z-spotlight-top", "--z-spotlight", "--z-modal", "--z-ide-overlay",
    "--z-topbar-popover", "--z-popover", "--z-sticky", "--z-dropdown", "--z-base",
  ];
  for (let i = 1; i < zOrder.length; i += 1) {
    const higher = Number(resolveCssVar(zOrder[i - 1]));
    const lower = Number(resolveCssVar(zOrder[i]));
    ok(higher > lower, `z-index ordering ${zOrder[i - 1]} (${higher}) > ${zOrder[i]} (${lower})`);
  }

  // 2. Strict spec validation.
  const spec = mod.NOCTURNE_THEME_SPEC;
  ok(mod.normalizeThemeSpec(spec) && same(mod.normalizeThemeSpec(spec), spec), "canonical spec normalizes");
  const upperSpec = {
    schema: 1,
    seeds: {
      background: "#08152E",
      surface: "#101F3D",
      accent: "#8FB4FF",
      accentAlt: "#C4A7FF",
      nook: { primary: "#C4A7FF", secondary: "#8FB4FF", accent: "#6FD3D0", eyes: "#061123" },
    },
    style: { surfaceTone: "balanced", accentIntensity: "balanced", glow: "subtle", radius: "rounded", backdrop: "glass" },
  };
  ok(same(mod.normalizeThemeSpec(upperSpec), spec), "spec normalization lowercases hex");
  const looseSpec = { seeds: { background: "#08152e", surface: "#101f3d", accent: "#8fb4ff", accentAlt: "#c4a7ff" } };
  const normalizedLoose = mod.normalizeThemeSpec(looseSpec);
  ok(normalizedLoose && normalizedLoose.schema === 1 && normalizedLoose.seeds.nook.primary === "#c4a7ff" && normalizedLoose.style.radius === "rounded", "loose spec fills schema/style/nook defaults");
  for (const [label, bad] of [
    ["null", null],
    ["array", []],
    ["string", "spec"],
    ["unknown top key", { ...spec, css: "body{}" }],
    ["schema 2", { ...spec, schema: 2 }],
    ["missing seeds", { schema: 1 }],
    ["missing accentAlt", { ...spec, seeds: { ...spec.seeds, accentAlt: undefined } }],
    ["unknown seed key", { ...spec, seeds: { ...spec.seeds, injected: "#ffffff" } }],
    ["bad hex seed", { ...spec, seeds: { ...spec.seeds, background: "#12345" } }],
    ["rgba seed", { ...spec, seeds: { ...spec.seeds, accent: "rgba(1,2,3,1)" } }],
    ["bad nook", { ...spec, seeds: { ...spec.seeds, nook: { primary: "#ffffff" } } }],
    ["bad style enum", { ...spec, style: { ...spec.style, radius: "pill" } }],
    ["unknown style key", { ...spec, style: { ...spec.style, css: "x" } }],
  ]) {
    ok(mod.normalizeThemeSpec(bad) === null, "normalizeThemeSpec rejects " + label);
  }

  // 3. Strict token validation.
  ok(mod.normalizeThemeTokens(mod.NOCTURNE_TOKEN_DEFAULTS) !== null, "valid tokens accepted");
  ok(mod.normalizeThemeTokens({ ...mod.NOCTURNE_TOKEN_DEFAULTS, meta: undefined }) !== null, "meta optional");
  const badTokens = [
    ["unknown root key", { ...mod.NOCTURNE_TOKEN_DEFAULTS, css: "#fff" }],
    ["missing token", { ...mod.NOCTURNE_TOKEN_DEFAULTS, bg: undefined }],
    ["uppercase hex normalized", null],
    ["rgba token", { ...mod.NOCTURNE_TOKEN_DEFAULTS, border: "rgba(1,2,3,0.5)" }],
    ["short hex", { ...mod.NOCTURNE_TOKEN_DEFAULTS, text: "#fff" }],
    ["unknown nook key", { ...mod.NOCTURNE_TOKEN_DEFAULTS, nook: { ...mod.NOCTURNE_TOKEN_DEFAULTS.nook, extra: "#000000" } }],
    ["unknown geometry key", { ...mod.NOCTURNE_TOKEN_DEFAULTS, geometry: { ...mod.NOCTURNE_TOKEN_DEFAULTS.geometry, extra: 1 } }],
    ["negative radius", { ...mod.NOCTURNE_TOKEN_DEFAULTS, geometry: { ...mod.NOCTURNE_TOKEN_DEFAULTS.geometry, radius: -1 } }],
    ["oversize radius", { ...mod.NOCTURNE_TOKEN_DEFAULTS, geometry: { ...mod.NOCTURNE_TOKEN_DEFAULTS.geometry, radiusSm: 100 } }],
    ["bad density", { ...mod.NOCTURNE_TOKEN_DEFAULTS, geometry: { ...mod.NOCTURNE_TOKEN_DEFAULTS.geometry, density: "tiny" } }],
    ["unknown meta key", { ...mod.NOCTURNE_TOKEN_DEFAULTS, meta: { name: "X", css: "x" } }],
    ["meta name too long", { ...mod.NOCTURNE_TOKEN_DEFAULTS, meta: { name: "x".repeat(81) } }],
    ["meta bad source", { ...mod.NOCTURNE_TOKEN_DEFAULTS, meta: { source: "remote" } }],
    ["meta negative time", { ...mod.NOCTURNE_TOKEN_DEFAULTS, meta: { createdAt: -1 } }],
  ];
  for (const [label, bad] of badTokens) {
    if (label === "uppercase hex normalized") {
      const up = { ...mod.NOCTURNE_TOKEN_DEFAULTS, bg: "#08152E" };
      const norm = mod.normalizeThemeTokens(up);
      ok(norm && norm.bg === "#08152e", "token hex uppercase normalized");
    } else {
      ok(mod.normalizeThemeTokens(bad) === null, "normalizeThemeTokens rejects " + label);
    }
  }
  const originalTokens = JSON.stringify(mod.NOCTURNE_TOKEN_DEFAULTS);
  mod.normalizeThemeTokens(mod.NOCTURNE_TOKEN_DEFAULTS);
  ok(JSON.stringify(mod.NOCTURNE_TOKEN_DEFAULTS) === originalTokens, "normalization does not mutate input");

  // 4. Color math.
  for (const hex of ["#08152e", "#ff96a9", "#6fd3d0", "#ffffff", "#000000", "#8fb4ff", "#7b95c7"]) {
    const rgb = mod.oklchToRgb(mod.hexToOklch(hex));
    const round = mod.rgbToHex(rgb);
    ok(round === hex, `OKLCH round-trip stays within 1/255 for ${hex} (got ${round})`);
    const [r1, g1, b1] = mod.hexToRgb(hex);
    const [r2, g2, b2] = rgb;
    ok(Math.abs(r1 - r2) <= 1.01 && Math.abs(g1 - g2) <= 1.01 && Math.abs(b1 - b2) <= 1.01, `OKLCH channels tolerance for ${hex}`);
  }
  ok(mod.relativeLuminance("#000000") === 0 && Math.abs(mod.relativeLuminance("#ffffff") - 1) < 1e-9, "relative luminance endpoints");
  ok(Math.abs(mod.contrastRatio("#ffffff", "#000000") - 21) < 1e-9, "contrast white/black is 21");
  ok(Math.abs(mod.contrastRatio("#777777", "#ffffff") - 4.478) < 0.01, "contrast #777 on white ≈ 4.48");
  ok(mod.mixHex("#08152e", "#101f3d", 0) === "#08152e" && mod.mixHex("#08152e", "#101f3d", 1) === "#101f3d", "mix endpoints exact");
  const midMix = mod.mixHex("#08152e", "#101f3d", 0.5);
  ok(/^#[0-9a-f]{6}$/.test(midMix) && midMix !== "#08152e" && midMix !== "#101f3d", "mix midpoint is a new hex");
  ok(mod.withAlpha("#8fb4ff", 0.14) === "rgba(143, 180, 255, 0.14)", "withAlpha formats rgba");
  const adjusted = mod.adjustLightness("#101f3d", 0.7);
  ok(mod.hexToOklch(adjusted).l > mod.hexToOklch("#101f3d").l + 0.4, "adjustLightness raises OKLCH lightness");
  ok(mod.adjustLightness("#08152e", mod.hexToOklch("#08152e").l) === "#08152e", "adjustLightness identity is exact");

  // 5. Contrast audit and auto-fix.
  const nocturneAudit = mod.auditThemeContrast(mod.NOCTURNE_TOKEN_DEFAULTS);
  ok(nocturneAudit.pass && nocturneAudit.failures.length === 0, "Nocturne passes contrast audit: " + JSON.stringify(nocturneAudit.failures));
  ok(nocturneAudit.checks.length >= 14, "contrast audit covers semantic checks");
  const dimText = mod.NOCTURNE_TOKEN_DEFAULTS.textDim;
  const dimCheck = nocturneAudit.checks.find((c) => c.id === "textDim-on-surface");
  ok(dimCheck && dimCheck.ratio >= 4.5, "textDim-on-surface meets 4.5 minimum");
  const lowContrast = { ...mod.NOCTURNE_TOKEN_DEFAULTS, textDim: "#1b2b4a", danger: "#3a2230" };
  ok(!mod.auditThemeContrast(lowContrast).pass, "low-contrast tokens fail audit");
  const fixed = mod.autoFixThemeContrast(lowContrast);
  ok(fixed.audit.pass, "autoFixThemeContrast produces passing tokens: " + JSON.stringify(fixed.audit.failures));
  ok(fixed.changed.includes("textDim") && fixed.changed.includes("danger"), "autoFix reports changed tokens: " + JSON.stringify(fixed.changed));
  ok(fixed.tokens.textDim !== lowContrast.textDim && fixed.tokens.danger !== lowContrast.danger, "autoFix adjusts failing foreground colors");
  ok(lowContrast.textDim === "#1b2b4a", "autoFix does not mutate input");
  ok(fixed.tokens.nook.primary === mod.NOCTURNE_TOKEN_DEFAULTS.nook.primary && same(fixed.tokens.geometry, mod.NOCTURNE_TOKEN_DEFAULTS.geometry), "autoFix preserves nook/geometry");
  const noopFix = mod.autoFixThemeContrast(mod.NOCTURNE_TOKEN_DEFAULTS);
  ok(noopFix.changed.length === 0 && same(noopFix.tokens, mod.NOCTURNE_TOKEN_DEFAULTS), "autoFix leaves Nocturne unchanged");
  void dimText;
  // Derived contrast inks: both dark/white choices meet 4.5:1 on any background; gradient stops keep ink contrast.
  const dangerInk = mod.bestContrastInk(mod.NOCTURNE_TOKEN_DEFAULTS.danger);
  ok(dangerInk.ratio >= 4.5 && dangerInk.passes, "bestContrastInk finds 4.5:1 ink for danger");
  const mixedStops = ["#b8c8ff", "#4a6fe0", "#c4a7ff"];
  const mixedInk = mod.bestContrastInk(mixedStops);
  ok(mixedStops.every((stop) => mod.contrastRatio(mixedInk.ink, mod.ensureContrastWithInk(stop, mixedInk.ink, 4.5)) >= 4.5), "ensureContrastWithInk keeps gradient stops readable with chosen ink");
  const noColorChange = mod.deriveThemeTokens({
    ...mod.NOCTURNE_THEME_SPEC,
    style: { ...mod.NOCTURNE_THEME_SPEC.style, radius: "sharp", glow: "strong", backdrop: "solid" },
  });
  ok(noColorChange.text === mod.NOCTURNE_TOKEN_DEFAULTS.text && noColorChange.accent === mod.NOCTURNE_TOKEN_DEFAULTS.accent, "geometry-only spec keeps Nocturne colors");
  ok(noColorChange.geometry.radiusSm !== mod.NOCTURNE_TOKEN_DEFAULTS.geometry.radiusSm, "geometry-only spec updates geometry");

  // 6. Derivation for arbitrary specs and built-ins.
  const oceanSpec = mod.normalizeThemeSpec({
    schema: 1,
    seeds: {
      background: "#061724",
      surface: "#0d2638",
      accent: "#7fe3ff",
      accentAlt: "#c3b5ff",
      nook: { primary: "#c3b5ff", secondary: "#7fe3ff", accent: "#8ff0e0", eyes: "#04121c" },
    },
    style: { surfaceTone: "deep", accentIntensity: "vivid", glow: "strong", radius: "sharp", backdrop: "solid" },
  });
  ok(oceanSpec !== null, "custom spec valid");
  const derived = mod.deriveThemeTokens(oceanSpec, { name: "Test Ocean", source: "custom" });
  ok(derived !== null && mod.normalizeThemeTokens(derived) !== null, "derived tokens validate");
  ok(derived.meta.name === "Test Ocean" && derived.meta.source === "custom", "derived meta preserved");
  ok(derived.geometry.radiusSm === 4 && derived.geometry.radiusXl === 12, "radius style maps geometry");
  ok(derived.accent !== mod.NOCTURNE_TOKEN_DEFAULTS.accent, "different seeds derive different accents");
  ok(mod.deriveThemeTokens(null) === null && mod.deriveThemeTokens({ seeds: {} }) === null, "invalid spec derives null");
  const noMetaCustom = mod.deriveThemeTokens(oceanSpec);
  ok(noMetaCustom && noMetaCustom.meta.source === "custom", "generic derivation defaults meta.source custom");

  ok(mod.THEME_BUILTINS.length === 8, "eight built-in themes");
  ok(new Set(mod.THEME_BUILTINS.map((t) => t.id)).size === 8, "builtin ids unique");
  ok(new Set(mod.THEME_BUILTINS.map((t) => t.name)).size === 8, "builtin names unique");
  ok(mod.THEME_BUILTINS.map((t) => t.id).join(",") === "nocturne,neon-arcade,ember-forge,glacier-bloom,sakura-dusk,forest-terminal,solar-flare,deep-ocean", "builtin theme order");
  ok(same(mod.THEME_BUILTINS[0].tokens, mod.NOCTURNE_TOKEN_DEFAULTS), "builtin Nocturne tokens equal defaults");
  for (const theme of mod.THEME_BUILTINS) {
    ok(mod.normalizeThemeTokens(theme.tokens) !== null, `builtin ${theme.id} tokens valid`);
    const audit = mod.auditThemeContrast(theme.tokens);
    ok(audit.pass, `builtin ${theme.id} passes contrast audit: ${JSON.stringify(audit.failures)}`);
    ok(theme.tokens.meta.source === "builtin" && theme.tokens.meta.name === theme.name, `builtin ${theme.id} meta set`);
    const round = mod.deriveThemeTokens(theme.spec, { name: theme.name, description: theme.description, source: "builtin" });
    ok(round && mod.normalizeThemeTokens(round) !== null, `builtin ${theme.id} spec derives`);
  }
  const fetched = mod.getBuiltinTheme("deep-ocean");
  ok(fetched && fetched.id === "deep-ocean", "getBuiltinTheme finds preset");
  fetched.tokens.bg = "#000000";
  ok(mod.getBuiltinTheme("deep-ocean").tokens.bg !== "#000000", "getBuiltinTheme returns a clone");
  ok(mod.getBuiltinTheme("missing") === null, "getBuiltinTheme unknown returns null");

  // 7. Slug/id/css vars helpers.
  ok(mod.themeSlug("  Neon Arcade!! ") === "neon-arcade", "themeSlug normalizes punctuation/case");
  ok(mod.themeSlug("") === "theme" && mod.themeSlug("!!!") === "theme", "themeSlug fallback");
  ok(mod.themeSlug("é".repeat(100)).length <= 40, "themeSlug max length");
  ok(mod.themeIdFromName("Deep Ocean", ["nocturne"]) === "theme-deep-ocean", "themeIdFromName creates slug id");
  ok(mod.themeIdFromName("Deep Ocean", ["theme-deep-ocean"]) === "theme-deep-ocean-2", "themeIdFromName collision suffix -2");
  ok(mod.themeIdFromName("Deep Ocean", ["theme-deep-ocean", "theme-deep-ocean-2"]) === "theme-deep-ocean-3", "themeIdFromName collision suffix -3");
  const vars = mod.themeTokensToCssVars(mod.NOCTURNE_TOKEN_DEFAULTS);
  for (const key of [
    "--bg", "--bg-elevated", "--surface", "--surface-hover", "--surface-active", "--panel", "--overlay",
    "--border", "--border-strong", "--text", "--text-dim", "--text-faint", "--accent", "--accent-alt",
    "--accent-soft", "--accent-contrast", "--success", "--warning", "--danger", "--info", "--selection",
    "--focus-ring", "--code-bg", "--code-text", "--input-bg", "--radius-sm", "--radius", "--radius-lg",
    "--radius-xl", "--nook-primary", "--nook-secondary", "--nook-accent", "--nook-eye",
    "--nook-primary-rgb", "--nook-secondary-rgb", "--nook-accent-rgb",
  ]) {
    ok(typeof vars[key] === "string" && vars[key].length > 0, "css vars include " + key);
  }
  ok(vars["--bg"] === "#08152e" && vars["--radius"] === "12px", "css vars values correct");
  ok(vars["--nook-primary-rgb"] === "196, 167, 255", "nook rgb triplet correct");

  console.log("THEME_SPEC_OK " + JSON.stringify({ builtins: mod.THEME_BUILTINS.length, contrastChecks: nocturneAudit.checks.length, checks }));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
