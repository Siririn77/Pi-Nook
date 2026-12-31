/**
 * Theme → CSS variable mapping and live document application.
 *
 * Theme tokens are the source of truth for semantic variables; the legacy
 * Nocturne variable names are mapped from them so existing stylesheets recolor
 * live without rewriting every rule. Nocturne itself keeps tokens.css defaults
 * untouched (no inline overrides) so the default look stays pixel-stable.
 */
import {
  NOCTURNE_THEME_SPEC,
  THEME_COLOR_KEYS,
  hexToRgb,
  mixHex,
  normalizeThemeTokens,
  themeTokensToCssVars,
  withAlpha,
  type ThemeRecord,
  type ThemeTokens,
} from "./theme-spec";

function kebab(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function rgbTriplet(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return `${r}, ${g}, ${b}`;
}

export function themeToCssVars(input: ThemeTokens): Record<string, string> {
  const tokens = normalizeThemeTokens(input);
  if (!tokens) throw new Error("Invalid theme tokens");
  const semantic = themeTokensToCssVars(tokens);
  const rgb: Record<string, string> = {};
  for (const key of THEME_COLOR_KEYS) {
    rgb[`--${kebab(key)}-rgb`] = rgbTriplet(tokens[key]);
  }
  const muted = mixHex(tokens.text, tokens.textDim, 0.5);
  const stageDeep = mixHex(tokens.bg, "#000000", 0.25);
  const deepInputBg = mixHex(tokens.bg, "#000000", 0.2);
  const shadowInk = mixHex(tokens.bg, "#000000", 0.82);
  const legacy: Record<string, string> = {
    "--stage": tokens.bg,
    "--stage-rgb": rgbTriplet(tokens.bg),
    "--panel": tokens.surface,
    "--panel-rgb": rgbTriplet(tokens.surface),
    "--panel-soft": tokens.bgElevated,
    "--panel-soft-rgb": rgbTriplet(tokens.bgElevated),
    "--panel-raised": tokens.surfaceActive,
    "--panel-raised-rgb": rgbTriplet(tokens.surfaceActive),
    "--selected": tokens.selection,
    "--selected-rgb": rgbTriplet(tokens.selection),
    "--selected-bg": tokens.selection,
    "--hover": tokens.surfaceHover,
    "--hover-rgb": rgbTriplet(tokens.surfaceHover),
    "--user-bubble": tokens.surface,
    "--user-bubble-rgb": rgbTriplet(tokens.surface),
    "--text": tokens.text,
    "--muted": muted,
    "--muted-rgb": rgbTriplet(muted),
    "--dim": tokens.textDim,
    "--dim-rgb": rgbTriplet(tokens.textDim),
    "--faint": tokens.textFaint,
    "--faint-rgb": rgbTriplet(tokens.textFaint),
    "--cobalt": tokens.accent,
    "--cobalt-rgb": rgbTriplet(tokens.accent),
    "--accent": tokens.accent,
    "--accent-strong": tokens.accentSoft,
    "--lavender": tokens.accentAlt,
    "--lavender-rgb": rgbTriplet(tokens.accentAlt),
    "--teal": tokens.success,
    "--teal-rgb": rgbTriplet(tokens.success),
    "--rose": tokens.danger,
    "--rose-rgb": rgbTriplet(tokens.danger),
    "--amber": tokens.warning,
    "--amber-rgb": rgbTriplet(tokens.warning),
    "--success": tokens.success,
    "--error": tokens.danger,
    "--warning": tokens.warning,
    "--on-accent": tokens.accentContrast,
    "--border-rgb": rgbTriplet(tokens.border),
    "--border-strong-rgb": rgbTriplet(tokens.borderStrong),
    "--hairline": withAlpha(tokens.accent, 0.14),
    "--hairline-soft": withAlpha(tokens.accent, 0.09),
    "--hairline-strong": withAlpha(tokens.accent, 0.26),
    "--soft-tint": withAlpha(tokens.accent, 0.08),
    "--accent-tint": withAlpha(tokens.accent, 0.14),
    "--error-tint": withAlpha(tokens.danger, 0.12),
    "--teal-tint": withAlpha(tokens.success, 0.12),
    "--stage-deep": stageDeep,
    "--stage-deep-rgb": rgbTriplet(stageDeep),
    "--modal-bg": `linear-gradient(180deg, ${tokens.surfaceActive} 0%, ${tokens.panel} 100%)`,
    "--toast-bg": `linear-gradient(160deg, ${tokens.surfaceActive}, ${tokens.panel})`,
    "--deep-input-bg": deepInputBg,
    "--deep-input-bg-rgb": rgbTriplet(deepInputBg),
    "--shadow": `0 24px 64px ${withAlpha(shadowInk, 0.48)}, 0 2px 12px ${withAlpha(shadowInk, 0.28)}`,
    "--shadow-soft": `0 8px 28px ${withAlpha(shadowInk, 0.28)}`,
    "--glass": withAlpha(tokens.surface, 0.72),
    "--glass-strong": withAlpha(tokens.surfaceActive, 0.9),
    "--glass-soft": withAlpha(tokens.bgElevated, 0.5),
    "--highlight-top": `inset 0 1px 0 ${withAlpha(tokens.text, 0.06)}`,
    "--glow-cobalt": `0 0 34px ${withAlpha(tokens.accent, 0.16)}`,
    "--glow-lavender": `0 0 42px ${withAlpha(tokens.accentAlt, 0.12)}`,
    "--primary-gradient": `linear-gradient(135deg, ${tokens.accentSoft} 0%, ${tokens.accent} 58%, ${tokens.accentAlt} 100%)`,
    "--accent-gradient": `linear-gradient(135deg, ${withAlpha(tokens.accent, 0.24)}, ${withAlpha(tokens.accentAlt, 0.14)})`,
    "--border": tokens.border,
    "--accent-border": withAlpha(tokens.accent, 0.45),
  };
  return { ...semantic, ...rgb, ...legacy };
}

const OVERRIDE_PROPS: string[] = [];
const THEME_ROOT_ATTRS = ["theme", "themeId", "themeSource", "themePreview"];
const THEME_APP_ATTRS = [
  "theme",
  "themeId",
  "themeSource",
  "themeGlow",
  "themeRadius",
  "themeBackdrop",
  "themeSurfaceTone",
  "themeAccentIntensity",
];
let renderEpoch = 0;

export function themeRenderEpoch(): number {
  return renderEpoch;
}

export function isDefaultNocturne(theme: ThemeRecord | null | undefined): boolean {
  return Boolean(theme && theme.id === "nocturne" && theme.source === "builtin");
}

export function themeDataAttrs(theme: ThemeRecord): Record<string, string> {
  const style = theme.spec?.style ?? NOCTURNE_THEME_SPEC.style;
  return {
    theme: theme.id,
    themeId: theme.id,
    themeSource: theme.source,
    themeGlow: style.glow,
    themeRadius: style.radius,
    themeBackdrop: style.backdrop,
    themeSurfaceTone: style.surfaceTone,
    themeAccentIntensity: style.accentIntensity,
  };
}

function clearDataset(element: HTMLElement | null, keys: string[]): void {
  if (!element) return;
  for (const key of keys) delete element.dataset[key];
}

export function applyThemeToDocument(theme: ThemeRecord | null | undefined, options: { preview?: boolean } = {}): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const appElement = document.querySelector(".app") as HTMLElement | null;
  for (const prop of OVERRIDE_PROPS) root.style.removeProperty(prop);
  OVERRIDE_PROPS.length = 0;
  clearDataset(root, THEME_ROOT_ATTRS);
  clearDataset(appElement, THEME_APP_ATTRS);
  if (!theme) {
    renderEpoch += 1;
    return;
  }

  const isDefault = isDefaultNocturne(theme);
  if (!isDefault) {
    const vars = themeToCssVars(theme.tokens);
    for (const [prop, value] of Object.entries(vars)) {
      root.style.setProperty(prop, value);
      OVERRIDE_PROPS.push(prop);
    }
  }

  root.dataset.theme = theme.id;
  root.dataset.themeId = theme.id;
  root.dataset.themeSource = theme.source;
  if (options.preview) root.dataset.themePreview = "true";

  if (appElement) {
    const attrs = themeDataAttrs(theme);
    appElement.dataset.theme = attrs.theme;
    appElement.dataset.themeId = attrs.themeId;
    appElement.dataset.themeSource = attrs.themeSource;
    appElement.dataset.themeGlow = attrs.themeGlow;
    appElement.dataset.themeRadius = attrs.themeRadius;
    appElement.dataset.themeBackdrop = attrs.themeBackdrop;
    appElement.dataset.themeSurfaceTone = attrs.themeSurfaceTone;
    appElement.dataset.themeAccentIntensity = attrs.themeAccentIntensity;
  }

  renderEpoch += 1;
  try {
    window.dispatchEvent(
      new CustomEvent("pi-nook-theme-change", {
        detail: { themeId: theme.id, source: theme.source, epoch: renderEpoch, preview: Boolean(options.preview) },
      }),
    );
  } catch {
    // CustomEvent may be unavailable in non-browser unit contexts
  }
}

export function clearThemeOverrides(): void {
  applyThemeToDocument(null);
}
