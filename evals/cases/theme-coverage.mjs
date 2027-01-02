/**
 * theme-coverage — full-app theme coverage contract: the theme → CSS variable
 * mapping covers every surface/border/input/overlay/shadow variable, the
 * coverage layer uses theme variables only (no hardcoded Nocturne navy literals),
 * referenced variables have no undefined holes, and built-in / custom themes
 * produce distinct key surface values.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "theme-coverage-unit-"));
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
  const spec = await import(pathToFileURL(path.join(tmp, "theme-spec.mjs")).href);
  const themeCss = await import(pathToFileURL(path.join(tmp, "theme-css.mjs")).href);

  const tokensCss = readFileSync("src/styles/tokens.css", "utf8");
  const coverageCss = readFileSync("src/styles/theme-coverage.css", "utf8");
  const appCss = readFileSync("src/styles/app.css", "utf8");
  const settingsCss = readFileSync("src/styles/settings.css", "utf8");
  const settingsV3Css = readFileSync("src/styles/settings-v3.css", "utf8");
  const contextBreakdownCss = readFileSync("src/styles/context-breakdown.css", "utf8");
  const pluginsCss = readFileSync("src/styles/plugins.css", "utf8");
  const routinesCss = readFileSync("src/styles/routines.css", "utf8");
  const remoteCss = readFileSync("src/styles/remote.css", "utf8");
  const focusCss = readFileSync("src/styles/focus.css", "utf8");
  const visualCss = readFileSync("src/styles/visual-capture.css", "utf8");
  const modelRouterCss = readFileSync("src/styles/model-router.css", "utf8");
  const secretsCss = readFileSync("src/styles/secrets-vault.css", "utf8");
  const accessCss = readFileSync("src/styles/access-vault.css", "utf8");
  const accessibilityCss = readFileSync("src/styles/accessibility.css", "utf8");
  const helpCss = readFileSync("src/styles/help.css", "utf8");
  const voiceCss = readFileSync("src/styles/voice.css", "utf8");
  const baseCss = readFileSync("src/styles/base.css", "utf8");
  const rtlCss = readFileSync("src/styles/rtl.css", "utf8");
  const spotlightCss = readFileSync("src/styles/spotlight.css", "utf8");
  const mainTsx = readFileSync("src/main.tsx", "utf8");

  // 1. Import order: coverage layer loads last, after signature.css and rtl.css.
  const idxSignature = mainTsx.indexOf('import "./styles/signature.css";');
  const idxRtl = mainTsx.indexOf('import "./styles/rtl.css";');
  const idxPlugins = mainTsx.indexOf('import "./styles/plugins.css";');
  const idxContextBreakdown = mainTsx.indexOf('import "./styles/context-breakdown.css";');
  const idxSettingsV3 = mainTsx.indexOf('import "./styles/settings-v3.css";');
  const idxRemote = mainTsx.indexOf('import "./styles/remote.css";');
  const idxRoutines = mainTsx.indexOf('import "./styles/routines.css";');
  const idxFocus = mainTsx.indexOf('import "./styles/focus.css";');
  const idxVisual = mainTsx.indexOf('import "./styles/visual-capture.css";');
  const idxModelRouter = mainTsx.indexOf('import "./styles/model-router.css";');
  const idxSecrets = mainTsx.indexOf('import "./styles/secrets-vault.css";');
  const idxAccessVault = mainTsx.indexOf('import "./styles/access-vault.css";');
  const idxAccessibility = mainTsx.indexOf('import "./styles/accessibility.css";');
  const idxHelp = mainTsx.indexOf('import "./styles/help.css";');
  const idxVoice = mainTsx.indexOf('import "./styles/voice.css";');
  const idxCoverage = mainTsx.indexOf('import "./styles/theme-coverage.css";');
  ok(idxSignature >= 0 && idxRtl >= 0 && idxCoverage >= 0, "main.tsx imports signature.css, rtl.css and theme-coverage.css");
  ok(idxPlugins < idxRtl && idxRtl < idxCoverage, "plugins.css is imported before rtl.css, and rtl.css before theme-coverage.css");
  ok(idxSettingsV3 > idxPlugins && idxSettingsV3 > idxContextBreakdown && idxSettingsV3 < idxCoverage, "settings-v3.css is imported after context-breakdown.css and before theme-coverage.css");
  ok(idxCoverage > idxSignature && idxCoverage > idxRtl, "theme-coverage.css is imported after signature.css and rtl.css");
  ok(idxRemote > idxSettingsV3 && idxRemote < idxCoverage, "remote.css is imported after settings-v3.css and before theme-coverage.css");
  ok(idxFocus > idxRoutines && idxFocus < idxCoverage, "focus.css is imported after routines.css and before theme-coverage.css");
  ok(idxVisual > idxFocus && idxVisual < idxCoverage, "visual-capture.css is imported after focus.css and before theme-coverage.css");
  ok(idxModelRouter > idxVisual && idxModelRouter < idxCoverage, "model-router.css is imported after visual-capture.css and before theme-coverage.css");
  ok(idxSecrets > idxModelRouter && idxSecrets < idxCoverage, "secrets-vault.css is imported after model-router.css and before theme-coverage.css");
  ok(idxAccessVault > idxSecrets && idxAccessVault < idxCoverage, "access-vault.css is imported after secrets-vault.css and before theme-coverage.css");
  ok(idxAccessibility > idxSecrets && idxAccessibility < idxCoverage, "accessibility.css is imported after secrets-vault.css and before theme-coverage.css");
  ok(idxHelp > idxAccessibility && idxHelp < idxCoverage, "help.css is imported after accessibility.css and before theme-coverage.css");
  ok(idxVoice > idxHelp && idxVoice < idxCoverage, "voice.css is imported after help.css and before theme-coverage.css");

  // 2. Theme mapping covers surface / border / input / overlay / shadow variables.
  const vars = themeCss.themeToCssVars(spec.NOCTURNE_TOKEN_DEFAULTS);
  const required = [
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
  for (const name of required) {
    ok(typeof vars[name] === "string" && vars[name].trim().length > 0, `themeToCssVars maps ${name}`);
    ok(!/undefined|NaN/.test(vars[name]), `themeToCssVars ${name} has a concrete value: ${vars[name]}`);
  }
  ok(/0 24px 64px/.test(vars["--shadow"]) && /0 8px 28px/.test(vars["--shadow-soft"]), "shadow tokens are mapped");
  ok(vars["--border"] === spec.NOCTURNE_TOKEN_DEFAULTS.border, "Nocturne border maps to the border token");
  ok(vars["--border-strong"] === spec.NOCTURNE_TOKEN_DEFAULTS.borderStrong, "Nocturne border-strong maps to borderStrong");
  ok(vars["--overlay"] === spec.NOCTURNE_TOKEN_DEFAULTS.overlay, "overlay maps to the overlay token");
  ok(vars["--input-bg"] === spec.NOCTURNE_TOKEN_DEFAULTS.inputBg, "input-bg maps to inputBg");
  ok(vars["--text-muted"] === vars["--muted"], "text-muted aliases derived muted");
  ok(/^rgba\(/.test(vars["--success-tint"]) && vars["--success-tint"] === vars["--teal-tint"], "success-tint aliases teal-tint");
  ok(/^rgba\(/.test(vars["--warning-tint"]), "warning-tint is rgba");
  ok(/^rgba\(/.test(vars["--danger-tint"]) && vars["--danger-tint"] === vars["--error-tint"], "danger-tint aliases error-tint");
  ok(/^rgba\(/.test(vars["--info-tint"]), "info-tint is rgba");
  ok(vars["--on-success"] === spec.bestContrastInk(spec.NOCTURNE_TOKEN_DEFAULTS.success).ink, "on-success derived contrast ink matches bestContrastInk");
  ok(vars["--on-info"] === spec.bestContrastInk(spec.NOCTURNE_TOKEN_DEFAULTS.info).ink, "on-info derived contrast ink matches bestContrastInk");
  ok(/^#[0-9a-f]{6}$/.test(vars["--shadow-ink"]), "shadow-ink emitted as derived hex");

  // 3. No undefined variable holes in the coverage layer.
  const tokenDefs = new Set([...tokensCss.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  for (const name of ["--text-muted", "--success-tint", "--warning-tint", "--danger-tint", "--info-tint", "--on-success", "--on-info", "--shadow-ink"]) {
    ok(tokenDefs.has(name), `tokens.css defines ${name}`);
  }
  const mappedDefs = new Set(Object.keys(vars));
  const referenced = [...new Set([...coverageCss.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))];
  ok(referenced.length >= 20, `coverage layer references theme variables (${referenced.length})`);
  for (const name of referenced) {
    ok(tokenDefs.has(name) || mappedDefs.has(name), `coverage var(${name}) is defined in tokens.css or theme mapping`);
  }
  for (const name of ["--stage", "--panel", "--surface", "--panel-soft", "--panel-raised", "--accent", "--text", "--shadow"]) {
    ok(referenced.includes(name), `coverage layer uses ${name}`);
  }

  // 4. Coverage layer contains no hardcoded Nocturne navy literals — variables only.
  const colorLiteralRe = /#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[0-9][^)]*\)/g;
  const paletteLiterals = (css) =>
    [...css.matchAll(colorLiteralRe)]
      .map((m) => m[0])
      .filter((literal) => !/^rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\b/i.test(literal))
      .filter((literal) => !/^#(?:ffffff|fff|000000|000)\b/i.test(literal));
  ok(paletteLiterals(coverageCss).length === 0, "theme-coverage.css has no hex/rgb color literals");
  ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[0-9]/.test(coverageCss), "theme-coverage.css has no numeric color syntax at all");
  ok(!/\b(?:navy|midnightblue|darkblue)\b/i.test(coverageCss), "theme-coverage.css uses no named navy colors");
  ok(/color-mix\(in srgb, var\(--/.test(coverageCss), "theme-coverage.css derives tints with color-mix() over theme vars");
  const navySnippets = [
    "rgba(143, 180, 255",
    "rgba(16, 31, 61",
    "rgba(8, 21, 46",
    "rgba(6, 18, 38",
    "rgba(3, 10, 24",
    "#08152e",
    "#101f3d",
    "#07132a",
    "#0a1730",
  ];
  for (const snippet of navySnippets) {
    ok(!coverageCss.toLowerCase().includes(snippet), `no hardcoded Nocturne literal ${snippet} in coverage layer`);
  }
  const cssDecl = (name) => {
    const match = tokensCss.match(new RegExp(`(?:^|\\s)${name}:\\s*([^;]+);`));
    return match ? match[1].trim() : null;
  };
  for (const [name, expected] of [
    ["--stage", "#08152e"],
    ["--panel", "#101f3d"],
    ["--border", "#223a63"],
    ["--border-strong", "#334f7c"],
    ["--muted", "#bcceee"],
    ["--stage-deep", "#0a081b"],
    ["--deep-input-bg", "#0b0a1f"],
    ["--shadow-ink", "#000000"],
    ["--on-success", "#081020"],
    ["--on-info", "#081020"],
    ["--warning-tint", "rgba(232, 201, 138, 0.12)"],
    ["--info-tint", "rgba(143, 180, 255, 0.12)"],
  ]) {
    ok(cssDecl(name) === expected, `tokens.css concrete Nocturne default ${name} = ${expected} (got ${cssDecl(name)})`);
  }
  ok(
    cssDecl("--text-muted") === "var(--muted)" &&
      cssDecl("--success-tint") === "var(--teal-tint)" &&
      cssDecl("--danger-tint") === "var(--error-tint)",
    "tokens.css aliases new text/tint tokens to their canonical defaults",
  );
  ok(
    vars["--muted"] === "#bcceee" &&
      vars["--border"] === "#223a63" &&
      vars["--on-success"] === "#081020" &&
      vars["--on-info"] === "#081020" &&
      vars["--warning-tint"] === "rgba(232, 201, 138, 0.12)" &&
      vars["--info-tint"] === "rgba(143, 180, 255, 0.12)",
    "Nocturne runtime non-RGB derived tokens match concrete defaults",
  );
  ok(tokensCss.includes("--shadow-soft:") && tokensCss.includes("--modal-bg:"), "tokens.css keeps Nocturne shadow/modal defaults");
  ok(tokensCss.includes("--on-danger:") && tokensCss.includes("--on-primary-gradient:"), "tokens.css defines derived contrast ink defaults");
  // Theme style controls and RTL overrides are wired to real consumers.
  for (const marker of ['data-theme-glow="off"', 'data-theme-glow="strong"', 'data-theme-backdrop="solid"', 'data-theme-backdrop="tinted"', 'data-theme-backdrop="glass"']) {
    ok(coverageCss.includes(marker), `theme-coverage.css consumes ${marker}`);
  }
  ok(rtlCss.includes('[dir="rtl"] .sidebar') && rtlCss.includes('[dir="rtl"] .right-rail') && rtlCss.includes('[dir="rtl"] .markdown blockquote'), "rtl.css mirrors sidebar, right rail and markdown");
  ok(spotlightCss.includes("background: var(--primary-gradient)") && /--on-primary-gradient/.test(spotlightCss), "quick capture CTA uses contrast-adjusted primary gradient");
  const zTokenDefs = new Map();
  for (const match of tokensCss.matchAll(/(--z-[a-z0-9-]+)\s*:\s*(\d+)\s*;/g)) zTokenDefs.set(match[1], Number(match[2]));
  ok(
    zTokenDefs.get("--z-reader") === 350 &&
      zTokenDefs.get("--z-confirm") === 10050 &&
      zTokenDefs.get("--z-model-router") === 1210 &&
      zTokenDefs.get("--z-visual-capture") === 1200,
    "tokens.css defines concrete z-index layer tokens",
  );
  const zDeclaration = (css, selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = css.match(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`));
    if (!match) throw new Error(`z-index rule not found: ${selector}`);
    const decl = match[1].match(/z-index\s*:\s*([^;]+);/);
    if (!decl) throw new Error(`z-index declaration not found: ${selector}`);
    return decl[1].trim();
  };
  const resolveZ = (css, selector) => {
    const raw = zDeclaration(css, selector);
    const numeric = raw.match(/^(\d+)$/);
    if (numeric) return Number(numeric[1]);
    const varMatch = raw.match(/^var\((--[a-z0-9-]+)\)$/);
    if (!varMatch) throw new Error(`Unsupported z-index value for ${selector}: ${raw}`);
    if (!zTokenDefs.has(varMatch[1])) throw new Error(`Unknown z-index token ${varMatch[1]} for ${selector}`);
    return zTokenDefs.get(varMatch[1]);
  };
  const zReader = resolveZ(accessibilityCss, ".reader-overlay");
  ok(zReader === 350, "reader overlay resolves to --z-reader (350): " + zReader);
  const zPermission = resolveZ(settingsCss, ".permission-overlay");
  const zConfirm = resolveZ(remoteCss, ".remote-confirm-backdrop");
  ok(zConfirm === 10050, "remote confirm overlay resolves to --z-confirm (10050): " + zConfirm);
  for (const [label, css, selector] of [
    ["model-router.css", modelRouterCss, ".router-confirm-overlay"],
    ["plugins.css", pluginsCss, ".plugin-confirm-overlay"],
    ["secrets-vault.css", secretsCss, ".vault-confirm-backdrop"],
    ["access-vault.css", accessCss, ".access-vault-confirm-backdrop"],
    ["routines.css", routinesCss, ".routine-confirm-overlay"],
    ["remote.css", remoteCss, ".remote-confirm-backdrop"],
  ]) {
    ok(zDeclaration(css, selector) === "var(--z-confirm)", `${label} ${selector} uses var(--z-confirm)`);
    ok(resolveZ(css, selector) === zTokenDefs.get("--z-confirm"), `${label} ${selector} resolves to --z-confirm`);
  }
  ok(
    zDeclaration(modelRouterCss, ".router-confirm-overlay") === "var(--z-confirm)" && !/z-index\s*:\s*\d+/.test(modelRouterCss),
    "model-router.css has no raw z-index; its only overlay (confirm) uses --z-confirm",
  );
  const zPreview = resolveZ(appCss, ".theme-preview-bar");
  const zVisual = resolveZ(visualCss, ".visual-overlay");
  const zToast = resolveZ(appCss, ".toasts");
  const zMedia = resolveZ(appCss, ".media-lightbox");
  const zModelRouterToken = zTokenDefs.get("--z-model-router");
  const zSelectToken = zTokenDefs.get("--z-select");
  ok(
    zPermission > zConfirm &&
      zConfirm > zPreview &&
      zPreview > zModelRouterToken &&
      zModelRouterToken > zVisual &&
      zVisual > zSelectToken &&
      zSelectToken > zReader &&
      zReader > zToast &&
      zToast > zMedia,
    `resolved overlay stack permission (${zPermission}) > confirm (${zConfirm}) > preview (${zPreview}) > model-router token (${zModelRouterToken}) > visual-capture (${zVisual}) > select token (${zSelectToken}) > reader (${zReader}) > toast (${zToast}) > media (${zMedia})`,
  );
  ok(
    zPermission > 10050 && zPermission > zToast && zPermission > zReader && zPermission > zMedia,
    "permission prompt stacks above all app overlays",
  );

  // 5. Rewritten source stylesheets have no hardcoded numeric palette colors left (black/white overlays allowed).
  for (const [label, css] of [
    ["app.css", appCss],
    ["settings.css", settingsCss],
    ["settings-v3.css", settingsV3Css],
    ["context-breakdown.css", contextBreakdownCss],
    ["plugins.css", pluginsCss],
    ["remote.css", remoteCss],
    ["focus.css", focusCss],
    ["visual-capture.css", visualCss],
    ["model-router.css", modelRouterCss],
    ["secrets-vault.css", secretsCss],
    ["access-vault.css", accessCss],
    ["accessibility.css", accessibilityCss],
    ["help.css", helpCss],
    ["voice.css", voiceCss],
    ["base.css", baseCss],
  ]) {
    const hits = paletteLiterals(css);
    ok(hits.length === 0, `${label} has no hardcoded palette color literals left (${hits.slice(0, 3).join(", ")})`);
  }
  for (const selector of [".settings-planned", ".settings-search-result", ".settings-pane-head"]) {
    ok(settingsV3Css.includes(selector), `settings-v3.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(settingsV3Css), "settings-v3.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(settingsV3Css), "settings-v3.css has no native thin scrollbar overrides");
  ok(settingsV3Css.includes('data-density="compact"') && settingsV3Css.includes('data-density="spacious"'), "settings-v3.css applies density data attributes");
  ok(settingsV3Css.includes('data-contrast="high"') && settingsV3Css.includes('data-focus-mode="outline"') && settingsV3Css.includes('data-focus-mode="dim"'), "settings-v3.css applies contrast and focus-mode data attributes");
  const contrastStart = settingsV3Css.indexOf('html[data-contrast="high"],');
  const contrastEnd = settingsV3Css.indexOf("}", contrastStart);
  const highContrastBlock = contrastStart >= 0 && contrastEnd > contrastStart ? settingsV3Css.slice(contrastStart, contrastEnd) : "";
  for (const token of [
    "--muted", "--text-muted", "--dim", "--faint", "--text-dim", "--text-faint",
    "--hairline", "--hairline-soft", "--hairline-strong", "--border", "--border-strong", "--accent-border",
    "--soft-tint", "--accent-tint", "--error-tint", "--danger-tint", "--teal-tint", "--success-tint",
    "--warning-tint", "--info-tint", "--modal-bg", "--toast-bg", "--shadow", "--shadow-soft",
  ]) {
    const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    ok(new RegExp(escapedToken + "\\s*:").test(highContrastBlock), `high contrast overrides ${token}`);
  }
  ok(!/--muted:\s*[^;]*var\(--muted\)/.test(highContrastBlock), "high contrast --muted override has no self-reference cycle");
  ok(/--text-muted:\s*var\(--muted\)/.test(highContrastBlock), "high contrast --text-muted aliases --muted");
  ok(/--danger-tint:\s*var\(--error-tint\)/.test(highContrastBlock), "high contrast --danger-tint aliases --error-tint");
  ok(/--success-tint:\s*var\(--teal-tint\)/.test(highContrastBlock), "high contrast --success-tint aliases --teal-tint");
  ok(highContrastBlock.includes("var(--shadow-ink)"), "high contrast shadows use --shadow-ink");
  for (const selector of [".plugins-section", ".plugin-card", ".plugin-confirm-dialog", ".new-chat-sections", ".launchpad-tile"]) {
    ok(pluginsCss.includes(selector), `plugins.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(pluginsCss), "plugins.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(pluginsCss), "plugins.css has no native thin scrollbar overrides");
  for (const selector of [".focus-hud", ".focus-timer", ".focus-stats", ".focus-history-row", ".focus-start-card", ".focus-break-card"]) {
    ok(focusCss.includes(selector), `focus.css covers ${selector}`);
  }
  ok(!focusCss.includes(".focus-next-action") && !focusCss.includes(".focus-coach"), "focus.css has no Next Action strip selectors left");
  ok(/color-mix\(in srgb, var\(--/.test(focusCss), "focus.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(focusCss), "focus.css has no native thin scrollbar overrides");
  ok(focusCss.includes('data-focus-session="true"'), "focus.css dims chrome transiently via data-focus-session");
  for (const selector of [".visual-capture", ".visual-sources", ".visual-source-card", ".visual-annotation", ".visual-toolbar", ".visual-annotation-tool", ".visual-attach-actions", ".visual-picker-waiting"]) {
    ok(visualCss.includes(selector), `visual-capture.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(visualCss), "visual-capture.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(visualCss), "visual-capture.css has no native thin scrollbar overrides");
  ok(/border-inline-start/.test(visualCss) && /margin-inline-start/.test(visualCss), "visual-capture.css uses logical properties for RTL");
  ok(/var\(--panel\)/.test(visualCss) && /var\(--accent\)/.test(visualCss) && /var\(--text\)/.test(visualCss), "visual-capture.css derives surfaces from theme tokens");
  for (const selector of [".model-router-settings", ".router-hero", ".router-rule-card", ".router-rule-editor", ".router-guard-card", ".router-usage-bar", ".router-preview-result", ".router-confirm-dialog"]) {
    ok(modelRouterCss.includes(selector), `model-router.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(modelRouterCss), "model-router.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(modelRouterCss), "model-router.css has no native thin scrollbar overrides");
  ok(/padding-inline|margin-inline|inset-inline/.test(modelRouterCss), "model-router.css uses logical properties for RTL");
  ok(/var\(--panel\)/.test(modelRouterCss) && /var\(--accent\)/.test(modelRouterCss) && /var\(--text\)/.test(modelRouterCss), "model-router.css derives surfaces from theme tokens");
  for (const selector of [".vault-settings", ".vault-hero", ".vault-secret-row", ".vault-secret-form", ".vault-backup-card", ".vault-confirm-dialog"]) {
    ok(secretsCss.includes(selector), `secrets-vault.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(secretsCss), "secrets-vault.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(secretsCss), "secrets-vault.css has no native thin scrollbar overrides");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(secretsCss), "secrets-vault.css uses logical properties for RTL");
  ok(/var\(--panel\)/.test(secretsCss) && /var\(--accent\)/.test(secretsCss) && /var\(--text\)/.test(secretsCss), "secrets-vault.css derives surfaces from theme tokens");
  for (const selector of [".access-vault-settings", ".access-vault-hero", ".access-vault-row", ".access-vault-form", ".access-vault-confirm-dialog", ".access-vault-fail-closed"]) {
    ok(accessCss.includes(selector), `access-vault.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(accessCss), "access-vault.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(accessCss), "access-vault.css has no native thin scrollbar overrides");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(accessCss), "access-vault.css uses logical properties for RTL");
  ok(/var\(--panel\)/.test(accessCss) && /var\(--accent\)/.test(accessCss) && /var\(--text\)/.test(accessCss), "access-vault.css derives surfaces from theme tokens");
  ok(/direction\s*:\s*ltr/.test(accessCss), "access-vault.css keeps hosts/keys LTR in RTL");
  for (const selector of [".reader-overlay", ".reader-shell", ".reader-header", ".reader-toolbar", ".reader-article", ".reader-article-wrap", ".reader-message", ".reader-code", ".reader-ruler", ".reader-chip", ".bionic-bold", ".a11y-preview", ".a11y-reading-preview", ".a11y-font-stack", ".a11y-actions"]) {
    ok(accessibilityCss.includes(selector), `accessibility.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(accessibilityCss), "accessibility.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(accessibilityCss), "accessibility.css has no native thin scrollbar overrides");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(accessibilityCss), "accessibility.css uses logical properties for RTL");
  ok(/var\(--panel\)/.test(accessibilityCss) && /var\(--accent\)/.test(accessibilityCss) && /var\(--text\)/.test(accessibilityCss), "accessibility.css derives surfaces from theme tokens");
  ok(accessibilityCss.includes('data-reading-mode="true"') && accessibilityCss.includes('data-dyslexia-font="true"') && accessibilityCss.includes('data-reading-ruler'), "accessibility.css applies reading data attributes");
  ok(/direction\s*:\s*ltr/.test(accessibilityCss), "accessibility.css keeps code blocks LTR in RTL");
  ok(/"Atkinson Hyperlegible".*"OpenDyslexic".*"Lexend".*"Verdana"/s.test(accessibilityCss), "accessibility.css defines the local dyslexia font stack");
  for (const selector of [".onboarding-wizard", ".onboarding-dot", ".onboarding-provider-cta", ".whats-new-modal", ".whats-new-card", ".help-center", ".help-quick-action", ".help-topic-card", ".help-article", ".help-shortcuts", ".help-shortcut-row"]) {
    ok(helpCss.includes(selector), `help.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(helpCss), "help.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(helpCss), "help.css has no native thin scrollbar overrides");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(helpCss), "help.css uses logical properties for RTL");
  ok(/var\(--panel\)/.test(helpCss) && /var\(--accent\)/.test(helpCss) && /var\(--text\)/.test(helpCss), "help.css derives surfaces from theme tokens");
  ok(/direction\s*:\s*ltr/.test(helpCss), "help.css keeps shortcut keys LTR in RTL");
  ok(helpCss.includes('data-reduced-motion="true"'), "help.css respects reduced motion");
  for (const selector of [".voice-settings", ".voice-hero", ".voice-provider-card", ".voice-status-pill", ".voice-model-card", ".voice-privacy-note", ".composer-voice-btn", ".composer-voice-hud"]) {
    ok(voiceCss.includes(selector), `voice.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(voiceCss), "voice.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(voiceCss), "voice.css has no native thin scrollbar overrides");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(voiceCss), "voice.css uses logical properties for RTL");
  ok(/var\(--panel\)/.test(voiceCss) && /var\(--accent\)/.test(voiceCss) && /var\(--text\)/.test(voiceCss), "voice.css derives surfaces from theme tokens");
  ok(voiceCss.includes('data-reduced-motion="true"'), "voice.css respects reduced motion");
  for (const selector of [".remote-hero", ".remote-adapter-card", ".remote-pairing-code", ".remote-audit-row", ".remote-confirm-dialog"]) {
    ok(remoteCss.includes(selector), `remote.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(remoteCss), "remote.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(remoteCss), "remote.css has no native thin scrollbar overrides");
  for (const selector of [".titlebar", ".composer", ".todo-strip", ".modal-overlay", ".composer-chip"]) {
    ok(coverageCss.includes(selector), `coverage layer covers ${selector}`);
  }

  // 6. Built-in Forest Terminal, Solar Flare and a custom theme produce distinct key surface values.
  const builtinRecord = (id) => {
    const builtin = spec.getBuiltinTheme(id);
    ok(Boolean(builtin), `builtin ${id} exists`);
    return {
      id: builtin.id,
      name: builtin.name,
      description: builtin.description,
      tokens: builtin.tokens,
      spec: builtin.spec,
      source: "builtin",
      createdAt: 1,
      updatedAt: 1,
    };
  };
  const forest = builtinRecord("forest-terminal");
  const solar = builtinRecord("solar-flare");
  const customSpec = spec.normalizeThemeSpec({
    schema: 1,
    seeds: {
      background: "#071b12",
      surface: "#123021",
      accent: "#86f29a",
      accentAlt: "#58d6c4",
      nook: { primary: "#c9f7b4", secondary: "#86f29a", accent: "#58d6c4", eyes: "#08170f" },
    },
    style: { surfaceTone: "balanced", accentIntensity: "balanced", glow: "subtle", radius: "rounded", backdrop: "solid" },
  });
  ok(customSpec !== null, "custom green spec normalizes");
  const derived = spec.deriveThemeTokens(customSpec, { name: "Custom Green", source: "custom" });
  ok(derived !== null, "custom green spec derives tokens");
  const fixed = spec.autoFixThemeContrast(derived);
  const customTokens = { ...fixed.tokens, meta: { ...fixed.tokens.meta, name: "Custom Green", source: "custom" } };
  const custom = {
    id: "theme-custom-green",
    name: "Custom Green",
    tokens: customTokens,
    spec: customSpec,
    source: "custom",
    createdAt: 1,
    updatedAt: 1,
  };

  const keyVars = ["--stage", "--panel", "--surface", "--overlay", "--input-bg", "--modal-bg", "--toast-bg", "--deep-input-bg"];
  const varSets = [forest, solar, custom].map((record) => themeCss.themeToCssVars(record.tokens));
  for (const key of keyVars) {
    const values = varSets.map((set) => set[key]);
    ok(values.every((value) => typeof value === "string" && value.trim().length > 0), `${key} is populated for all themes`);
    ok(new Set(values).size === values.length, `${key} is distinct across Forest Terminal, Solar Flare and custom green: ${values.join(" | ")}`);
  }
  const nocturneVars = themeCss.themeToCssVars(spec.NOCTURNE_TOKEN_DEFAULTS);
  for (const key of ["--stage", "--panel", "--surface", "--overlay", "--input-bg"]) {
    const forestValue = varSets[0][key];
    const nocturneValue = nocturneVars[key];
    ok(forestValue !== nocturneValue, `${key} differs between Forest Terminal and Nocturne`);
  }
  ok(spec.THEME_BUILTINS.some((t) => t.id === "forest-terminal") && spec.THEME_BUILTINS.some((t) => t.id === "solar-flare"), "Forest Terminal and Solar Flare are shipped built-ins");

  // 7. Applying Nocturne leaves tokens.css untouched; other themes write inline root vars.
  const rootProps = new Map();
  const root = {
    dataset: {},
    style: {
      setProperty: (name, value) => rootProps.set(name, value),
      removeProperty: (name) => rootProps.delete(name),
    },
  };
  const app = { dataset: {} };
  const events = [];
  globalThis.document = {
    documentElement: root,
    querySelector: (selector) => (selector === ".app" ? app : null),
  };
  globalThis.window = {
    dispatchEvent: (event) => events.push(event),
  };
  try {
    themeCss.applyThemeToDocument(forest);
    ok(rootProps.get("--stage") === forest.tokens.bg, "applying Forest Terminal sets --stage inline");
    ok(rootProps.get("--panel") === forest.tokens.surface, "applying Forest Terminal sets --panel inline");
    ok(rootProps.get("--shadow") === vars["--shadow"] || String(rootProps.get("--shadow")).includes("0 24px 64px"), "applying a theme sets --shadow inline");
    ok(root.dataset.themeId === "forest-terminal" && app.dataset.themeId === "forest-terminal", "applying Forest Terminal marks root and .app");
    const countBefore = rootProps.size;
    themeCss.applyThemeToDocument({
      id: "nocturne",
      name: "Nocturne",
      tokens: spec.NOCTURNE_TOKEN_DEFAULTS,
      spec: spec.NOCTURNE_THEME_SPEC,
      source: "builtin",
      createdAt: 0,
      updatedAt: 0,
    });
    ok(rootProps.size === 0, `applying Nocturne clears inline overrides (had ${countBefore})`);
    ok(root.dataset.themeId === "nocturne", "Nocturne marks root theme id");
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }

  console.log("THEME_COVERAGE_OK " + JSON.stringify({ checks, referencedVars: referenced.length, mappedVars: Object.keys(vars).length, rules: (coverageCss.match(/\{/g) || []).length }));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
