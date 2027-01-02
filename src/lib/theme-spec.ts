/**
 * Shared theme specification and derivation for Pi Nook.
 *
 * This module is intentionally pure: no imports, no React/DOM/Node APIs, so
 * both the renderer and the Electron main process can use the same rules.
 * Themes are data only — validated semantic tokens and enums, never CSS or JS.
 */

export type ThemeSurfaceTone = "deep" | "balanced" | "flat";
export type ThemeAccentIntensity = "soft" | "balanced" | "vivid";
export type ThemeGlow = "off" | "subtle" | "strong";
export type ThemeRadius = "sharp" | "rounded" | "soft";
export type ThemeBackdrop = "solid" | "tinted" | "glass";

export interface ThemeSpecStyle {
  surfaceTone: ThemeSurfaceTone;
  accentIntensity: ThemeAccentIntensity;
  glow: ThemeGlow;
  radius: ThemeRadius;
  backdrop: ThemeBackdrop;
}

export interface NookPalette {
  primary: string;
  secondary: string;
  accent: string;
  eyes: string;
}

export interface ThemeSpecSeeds {
  background: string;
  surface: string;
  accent: string;
  accentAlt: string;
  nook: NookPalette;
}

export interface ThemeSpec {
  schema: 1;
  seeds: ThemeSpecSeeds;
  style: ThemeSpecStyle;
}

export const THEME_COLOR_KEYS = [
  "bg",
  "bgElevated",
  "surface",
  "surfaceHover",
  "surfaceActive",
  "panel",
  "overlay",
  "border",
  "borderStrong",
  "text",
  "textDim",
  "textFaint",
  "accent",
  "accentAlt",
  "accentSoft",
  "accentContrast",
  "success",
  "warning",
  "danger",
  "info",
  "selection",
  "focusRing",
  "codeBg",
  "codeText",
  "inputBg",
] as const;

export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];
export type ThemeColorTokens = Record<ThemeColorKey, string>;

export interface ThemeGeometry {
  radiusSm: number;
  radius: number;
  radiusLg: number;
  radiusXl: number;
  density: "compact" | "comfortable" | "spacious";
}

export interface ThemeMeta {
  name?: string;
  description?: string;
  source?: "builtin" | "custom" | "nook";
  createdAt?: number;
  updatedAt?: number;
}

export type ThemeTokens = ThemeColorTokens & {
  nook: NookPalette;
  geometry: ThemeGeometry;
  meta: ThemeMeta;
};

export const THEME_TOKEN_KEYS = [...THEME_COLOR_KEYS, "nook", "geometry", "meta"] as const;

const NOOK_KEYS = ["primary", "secondary", "accent", "eyes"] as const;
const GEOMETRY_KEYS = ["radiusSm", "radius", "radiusLg", "radiusXl", "density"] as const;
const META_KEYS = ["name", "description", "source", "createdAt", "updatedAt"] as const;

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const SURFACE_TONES: ThemeSurfaceTone[] = ["deep", "balanced", "flat"];
const ACCENT_INTENSITIES: ThemeAccentIntensity[] = ["soft", "balanced", "vivid"];
const GLOWS: ThemeGlow[] = ["off", "subtle", "strong"];
const RADII: ThemeRadius[] = ["sharp", "rounded", "soft"];
const BACKDROPS: ThemeBackdrop[] = ["solid", "tinted", "glass"];
const DENSITIES: ThemeGeometry["density"][] = ["compact", "comfortable", "spacious"];
const META_SOURCES: NonNullable<ThemeMeta["source"]>[] = ["builtin", "custom", "nook"];

const DEFAULT_STYLE: ThemeSpecStyle = {
  surfaceTone: "balanced",
  accentIntensity: "balanced",
  glow: "subtle",
  radius: "rounded",
  backdrop: "glass",
};

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeHex(value: unknown): string | null {
  if (typeof value !== "string" || !HEX_RE.test(value)) return null;
  return value.toLowerCase();
}

function isOneOf<T extends string>(value: unknown, list: readonly T[]): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

function hasUnknownKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return true;
  }
  return false;
}

function cloneNook(nook: NookPalette): NookPalette {
  return { primary: nook.primary, secondary: nook.secondary, accent: nook.accent, eyes: nook.eyes };
}

function cloneTokens(tokens: ThemeTokens): ThemeTokens {
  const out: any = {};
  for (const key of THEME_COLOR_KEYS) out[key] = tokens[key];
  out.nook = cloneNook(tokens.nook);
  out.geometry = { ...tokens.geometry };
  out.meta = { ...tokens.meta };
  return out as ThemeTokens;
}

/* ------------------------------------------------------------------ */
/* Strict validation                                                   */
/* ------------------------------------------------------------------ */

export function normalizeThemeSpec(input: unknown): ThemeSpec | null {
  if (!isPlainObject(input)) return null;
  if (hasUnknownKeys(input, ["schema", "seeds", "style"])) return null;
  if (input.schema !== undefined && input.schema !== 1) return null;
  if (!isPlainObject(input.seeds)) return null;
  if (hasUnknownKeys(input.seeds, ["background", "surface", "accent", "accentAlt", "nook"])) return null;

  const background = normalizeHex(input.seeds.background);
  const surface = normalizeHex(input.seeds.surface);
  const accent = normalizeHex(input.seeds.accent);
  const accentAlt = normalizeHex(input.seeds.accentAlt);
  if (!background || !surface || !accent || !accentAlt) return null;

  let nook: NookPalette;
  if (input.seeds.nook === undefined) {
    const eyes = hexToOklch(background).l < 0.35 ? adjustLightness(background, Math.max(0, hexToOklch(background).l - 0.04)) : "#111827";
    nook = { primary: accentAlt, secondary: accent, accent: accentAlt, eyes };
  } else {
    if (!isPlainObject(input.seeds.nook)) return null;
    if (hasUnknownKeys(input.seeds.nook, NOOK_KEYS)) return null;
    const primary = normalizeHex(input.seeds.nook.primary);
    const secondary = normalizeHex(input.seeds.nook.secondary);
    const nookAccent = normalizeHex(input.seeds.nook.accent);
    const eyes = normalizeHex(input.seeds.nook.eyes);
    if (!primary || !secondary || !nookAccent || !eyes) return null;
    nook = { primary, secondary, accent: nookAccent, eyes };
  }

  let style: ThemeSpecStyle = { ...DEFAULT_STYLE };
  if (input.style !== undefined) {
    if (!isPlainObject(input.style)) return null;
    if (hasUnknownKeys(input.style, ["surfaceTone", "accentIntensity", "glow", "radius", "backdrop"])) return null;
    const surfaceTone = input.style.surfaceTone === undefined ? DEFAULT_STYLE.surfaceTone : input.style.surfaceTone;
    const accentIntensity = input.style.accentIntensity === undefined ? DEFAULT_STYLE.accentIntensity : input.style.accentIntensity;
    const glow = input.style.glow === undefined ? DEFAULT_STYLE.glow : input.style.glow;
    const radius = input.style.radius === undefined ? DEFAULT_STYLE.radius : input.style.radius;
    const backdrop = input.style.backdrop === undefined ? DEFAULT_STYLE.backdrop : input.style.backdrop;
    if (!isOneOf(surfaceTone, SURFACE_TONES)) return null;
    if (!isOneOf(accentIntensity, ACCENT_INTENSITIES)) return null;
    if (!isOneOf(glow, GLOWS)) return null;
    if (!isOneOf(radius, RADII)) return null;
    if (!isOneOf(backdrop, BACKDROPS)) return null;
    style = { surfaceTone, accentIntensity, glow, radius, backdrop };
  }

  return { schema: 1, seeds: { background, surface, accent, accentAlt, nook }, style };
}

function normalizeMetaForTokens(raw: unknown, required: boolean): ThemeMeta | null {
  if (raw === undefined) return required ? null : {};
  if (!isPlainObject(raw)) return null;
  if (hasUnknownKeys(raw, META_KEYS)) return null;
  const meta: ThemeMeta = {};
  if (raw.name !== undefined) {
    if (typeof raw.name !== "string" || raw.name.length < 1 || raw.name.length > 80) return null;
    meta.name = raw.name;
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== "string" || raw.description.length > 400) return null;
    meta.description = raw.description;
  }
  if (raw.source !== undefined) {
    if (!isOneOf(raw.source, META_SOURCES)) return null;
    meta.source = raw.source;
  }
  if (raw.createdAt !== undefined) {
    if (typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt) || raw.createdAt < 0) return null;
    meta.createdAt = raw.createdAt;
  }
  if (raw.updatedAt !== undefined) {
    if (typeof raw.updatedAt !== "number" || !Number.isFinite(raw.updatedAt) || raw.updatedAt < 0) return null;
    meta.updatedAt = raw.updatedAt;
  }
  return meta;
}

export function normalizeThemeTokens(input: unknown): ThemeTokens | null {
  if (!isPlainObject(input)) return null;
  if (hasUnknownKeys(input, THEME_TOKEN_KEYS)) return null;

  const colors: Partial<ThemeColorTokens> = {};
  for (const key of THEME_COLOR_KEYS) {
    if (!(key in input)) return null;
    const normalized = normalizeHex(input[key]);
    if (!normalized) return null;
    colors[key] = normalized;
  }

  if (!isPlainObject(input.nook)) return null;
  if (hasUnknownKeys(input.nook, NOOK_KEYS)) return null;
  const primary = normalizeHex(input.nook.primary);
  const secondary = normalizeHex(input.nook.secondary);
  const accent = normalizeHex(input.nook.accent);
  const eyes = normalizeHex(input.nook.eyes);
  if (!primary || !secondary || !accent || !eyes) return null;

  if (!isPlainObject(input.geometry)) return null;
  if (hasUnknownKeys(input.geometry, GEOMETRY_KEYS)) return null;
  const g = input.geometry;
  const radiusSm = g.radiusSm;
  const radius = g.radius;
  const radiusLg = g.radiusLg;
  const radiusXl = g.radiusXl;
  if (
    typeof radiusSm !== "number" || !Number.isFinite(radiusSm) || radiusSm < 0 || radiusSm > 24 ||
    typeof radius !== "number" || !Number.isFinite(radius) || radius < 0 || radius > 32 ||
    typeof radiusLg !== "number" || !Number.isFinite(radiusLg) || radiusLg < 0 || radiusLg > 40 ||
    typeof radiusXl !== "number" || !Number.isFinite(radiusXl) || radiusXl < 0 || radiusXl > 48 ||
    !isOneOf(g.density, DENSITIES)
  ) {
    return null;
  }

  const meta = normalizeMetaForTokens(input.meta, false);
  if (!meta) return null;

  return {
    ...(colors as ThemeColorTokens),
    nook: { primary, secondary, accent, eyes },
    geometry: { radiusSm, radius, radiusLg, radiusXl, density: g.density },
    meta,
  };
}

/* ------------------------------------------------------------------ */
/* Color math (sRGB ↔ OKLCH)                                           */
/* ------------------------------------------------------------------ */

export interface Oklch {
  l: number;
  c: number;
  h: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function assertHex(value: string): string {
  const normalized = normalizeHex(value);
  if (!normalized) throw new Error(`Invalid hex color: ${String(value)}`);
  return normalized;
}

export function hexToRgb(hex: string): [number, number, number] {
  const normalized = assertHex(hex);
  return [
    parseInt(normalized.slice(1, 3), 16),
    parseInt(normalized.slice(3, 5), 16),
    parseInt(normalized.slice(5, 7), 16),
  ];
}

export function rgbToHex(rgb: [number, number, number]): string {
  return `#${rgb
    .map((channel) => clamp(Math.round(Number(channel) || 0), 0, 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

function srgbChannelToLinear(channel: number): number {
  const c = clamp(channel / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(value: number): number {
  const c = clamp(value, 0, 1);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clamp(s, 0, 1) * 255;
}

function rgbUnitToOklch(r: number, g: number, b: number): Oklch {
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  let h = (Math.atan2(bb, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c: Math.sqrt(a * a + bb * bb), h };
}

function rawOklchToLinear(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

function oklchToRgbUnit(color: Oklch): [number, number, number] {
  const L = clamp(color.l, 0, 1);
  const hRad = (color.h * Math.PI) / 180;
  let c = Math.max(0, color.c);
  let linear: [number, number, number] = [0, 0, 0];
  for (let attempt = 0; attempt < 18; attempt += 1) {
    linear = rawOklchToLinear(L, Math.cos(hRad) * c, Math.sin(hRad) * c);
    if (linear.every((channel) => channel >= -1e-5 && channel <= 1 + 1e-5)) break;
    c *= 0.88;
  }
  linear = linear.map((channel) => clamp(channel, 0, 1)) as [number, number, number];
  return [linearChannelToSrgb(linear[0]), linearChannelToSrgb(linear[1]), linearChannelToSrgb(linear[2])];
}

export function rgbToOklch(rgb: [number, number, number]): Oklch {
  return rgbUnitToOklch(rgb[0], rgb[1], rgb[2]);
}

export function oklchToRgb(color: Oklch): [number, number, number] {
  return oklchToRgbUnit(color);
}

export function hexToOklch(hex: string): Oklch {
  const [r, g, b] = hexToRgb(hex);
  return rgbUnitToOklch(r, g, b);
}

export function oklchToHex(color: Oklch): string {
  return rgbToHex(oklchToRgb(color));
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const fg = relativeLuminance(foreground);
  const bg = relativeLuminance(background);
  const lighter = Math.max(fg, bg);
  const darker = Math.min(fg, bg);
  return (lighter + 0.05) / (darker + 0.05);
}

export function adjustLightness(hex: string, targetL: number): string {
  const normalized = assertHex(hex);
  const oklch = hexToOklch(normalized);
  const nextL = clamp(targetL, 0, 1);
  if (Math.abs(nextL - oklch.l) < 1e-9) return normalized;
  return oklchToHex({ ...oklch, l: nextL });
}

export function mixHex(a: string, b: string, amount: number): string {
  const left = assertHex(a);
  const right = assertHex(b);
  const t = clamp(Number.isFinite(amount) ? amount : 0, 0, 1);
  if (t <= 0) return left;
  if (t >= 1) return right;
  const ca = hexToOklch(left);
  const cb = hexToOklch(right);
  let delta = cb.h - ca.h;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  let h = ca.h + delta * t;
  if (h < 0) h += 360;
  if (h >= 360) h -= 360;
  return oklchToHex({ l: ca.l + (cb.l - ca.l) * t, c: ca.c + (cb.c - ca.c) * t, h });
}

export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = clamp(Number.isFinite(alpha) ? alpha : 0, 0, 1);
  const text = Number(a.toFixed(3)).toString();
  return `rgba(${r}, ${g}, ${b}, ${text})`;
}

/* ------------------------------------------------------------------ */
/* Derived contrast inks for colored surfaces                          */
/* ------------------------------------------------------------------ */

export const CONTRAST_DARK_INK = "#081020";
export const CONTRAST_LIGHT_INK = "#ffffff";

export interface ContrastInkChoice {
  ink: string;
  ratio: number;
  passes: boolean;
}

/** Pick dark (#081020) or white (#ffffff) whichever maximizes minimum contrast across backgrounds. */
export function bestContrastInk(backgrounds: string[] | string, required = 4.5): ContrastInkChoice {
  const list = (Array.isArray(backgrounds) ? backgrounds : [backgrounds]).filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const targets = list.length > 0 ? list : ["#000000"];
  const worstRatio = (ink: string): number => {
    let worst = Infinity;
    for (const bg of targets) worst = Math.min(worst, contrastRatio(ink, bg));
    return worst;
  };
  const dark = worstRatio(CONTRAST_DARK_INK);
  const light = worstRatio(CONTRAST_LIGHT_INK);
  const ink = dark >= light ? CONTRAST_DARK_INK : CONTRAST_LIGHT_INK;
  const ratio = Math.max(dark, light);
  return { ink, ratio, passes: ratio + 1e-9 >= required };
}

/** Nudge a background color's OKLCH lightness until it meets required contrast with a fixed ink. */
export function ensureContrastWithInk(color: string, ink: string, required = 4.5): string {
  const normalized = assertHex(color);
  const fixedInk = assertHex(ink);
  if (contrastRatio(normalized, fixedInk) + 1e-9 >= required) return normalized;
  const source = hexToOklch(normalized);
  const targetL = relativeLuminance(fixedInk) < 0.5 ? 1 : 0;
  const extreme = oklchToHex({ ...source, l: targetL });
  if (contrastRatio(extreme, fixedInk) + 1e-9 < required) return extreme;
  let failing = source.l;
  let passing = targetL;
  let best = extreme;
  for (let i = 0; i < 28; i += 1) {
    const mid = (failing + passing) / 2;
    const candidate = oklchToHex({ ...source, l: mid });
    if (contrastRatio(candidate, fixedInk) + 1e-9 >= required) {
      passing = mid;
      best = candidate;
    } else {
      failing = mid;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Contrast audit and auto-fix                                         */
/* ------------------------------------------------------------------ */

export interface ThemeContrastCheckDef {
  id: string;
  fg: ThemeColorKey;
  bg: ThemeColorKey;
  required: number;
}

export const THEME_CONTRAST_CHECKS: ThemeContrastCheckDef[] = [
  { id: "text-on-bg", fg: "text", bg: "bg", required: 7 },
  { id: "text-on-surface", fg: "text", bg: "surface", required: 7 },
  { id: "text-on-panel", fg: "text", bg: "panel", required: 7 },
  { id: "textDim-on-bg", fg: "textDim", bg: "bg", required: 4.5 },
  { id: "textDim-on-surface", fg: "textDim", bg: "surface", required: 4.5 },
  { id: "textFaint-on-bg", fg: "textFaint", bg: "bg", required: 4.5 },
  { id: "textFaint-on-surface", fg: "textFaint", bg: "surface", required: 4.5 },
  { id: "accent-on-bg", fg: "accent", bg: "bg", required: 4.5 },
  { id: "accent-on-surface", fg: "accent", bg: "surface", required: 4.5 },
  { id: "accentAlt-on-bg", fg: "accentAlt", bg: "bg", required: 4.5 },
  { id: "accentContrast-on-accent", fg: "accentContrast", bg: "accent", required: 4.5 },
  { id: "danger-on-surface", fg: "danger", bg: "surface", required: 4.5 },
  { id: "warning-on-surface", fg: "warning", bg: "surface", required: 4.5 },
  { id: "success-on-surface", fg: "success", bg: "surface", required: 4.5 },
  { id: "info-on-surface", fg: "info", bg: "surface", required: 4.5 },
];

export interface ThemeContrastCheckResult {
  id: string;
  fg: ThemeColorKey;
  bg: ThemeColorKey;
  ratio: number;
  required: number;
  pass: boolean;
}

export interface ThemeContrastAudit {
  checks: ThemeContrastCheckResult[];
  failures: ThemeContrastCheckResult[];
  pass: boolean;
}

export function auditThemeContrast(tokens: ThemeTokens): ThemeContrastAudit {
  const checks: ThemeContrastCheckResult[] = THEME_CONTRAST_CHECKS.map((check) => {
    const ratio = contrastRatio(tokens[check.fg], tokens[check.bg]);
    return {
      id: check.id,
      fg: check.fg,
      bg: check.bg,
      ratio: Math.round(ratio * 1000) / 1000,
      required: check.required,
      pass: ratio + 1e-9 >= check.required,
    };
  });
  const failures = checks.filter((check) => !check.pass);
  return { checks, failures, pass: failures.length === 0 };
}

function passesContrast(fg: string, backgrounds: string[], required: number): boolean {
  for (const bg of backgrounds) {
    if (contrastRatio(fg, bg) + 1e-9 < required) return false;
  }
  return true;
}

function ensureContrastOn(fg: string, backgrounds: string[], required: number): string {
  const normalized = assertHex(fg);
  if (passesContrast(normalized, backgrounds, required)) return normalized;
  const source = hexToOklch(normalized);
  const whiteExtreme = oklchToHex({ l: 1, c: source.c, h: source.h });
  const blackExtreme = oklchToHex({ l: 0, c: source.c, h: source.h });
  const minRatio = (candidate: string) => {
    let worst = Infinity;
    for (const bg of backgrounds) worst = Math.min(worst, contrastRatio(candidate, bg));
    return worst;
  };
  const extreme = minRatio(whiteExtreme) >= minRatio(blackExtreme) ? whiteExtreme : blackExtreme;
  const extremeL = extreme === whiteExtreme ? 1 : 0;
  if (!passesContrast(extreme, backgrounds, required)) {
    // Impossible on mixed/mid backgrounds: return the highest-contrast extreme.
    const bestExtreme = minRatio(whiteExtreme) >= minRatio(blackExtreme) ? whiteExtreme : blackExtreme;
    return bestExtreme;
  }
  let low = source.l;
  let high = extremeL;
  let best = extreme;
  for (let i = 0; i < 26; i += 1) {
    const mid = (low + high) / 2;
    const candidate = oklchToHex({ l: mid, c: source.c, h: source.h });
    if (passesContrast(candidate, backgrounds, required)) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

export function autoFixThemeContrast(
  tokens: ThemeTokens,
  maxIterations = 24,
): { tokens: ThemeTokens; changed: string[]; audit: ThemeContrastAudit } {
  const normalized = normalizeThemeTokens(tokens);
  if (!normalized) throw new Error("Invalid theme tokens");
  const work = cloneTokens(normalized);
  const changed: string[] = [];
  const iterations = Math.max(1, Math.min(64, Math.floor(Number(maxIterations) || 24)));
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let anyFailure = false;
    for (const check of THEME_CONTRAST_CHECKS) {
      if (contrastRatio(work[check.fg], work[check.bg]) + 1e-9 >= check.required) continue;
      anyFailure = true;
      const next = ensureContrastOn(work[check.fg], [work[check.bg]], check.required);
      if (next !== work[check.fg]) {
        work[check.fg] = next;
        if (!changed.includes(check.fg)) changed.push(check.fg);
      }
    }
    if (!anyFailure) break;
  }
  return { tokens: work, changed, audit: auditThemeContrast(work) };
}

/* ------------------------------------------------------------------ */
/* Nocturne defaults and spec                                          */
/* ------------------------------------------------------------------ */

export const NOCTURNE_THEME_SPEC: ThemeSpec = {
  schema: 1,
  seeds: {
    background: "#08152e",
    surface: "#101f3d",
    accent: "#8fb4ff",
    accentAlt: "#c4a7ff",
    nook: { primary: "#c4a7ff", secondary: "#8fb4ff", accent: "#6fd3d0", eyes: "#061123" },
  },
  style: { ...DEFAULT_STYLE },
};

export const NOCTURNE_TOKEN_DEFAULTS: ThemeTokens = {
  bg: "#08152e",
  bgElevated: "#0c1b35",
  surface: "#101f3d",
  surfaceHover: "#122441",
  surfaceActive: "#14274a",
  panel: "#101f3d",
  overlay: "#14274a",
  border: "#223a63",
  borderStrong: "#334f7c",
  text: "#eaf2ff",
  textDim: "#91aadc",
  textFaint: "#7b95c7",
  accent: "#8fb4ff",
  accentAlt: "#c4a7ff",
  accentSoft: "#bcd3ff",
  accentContrast: "#08152e",
  success: "#6fd3d0",
  warning: "#e8c98a",
  danger: "#ff96a9",
  info: "#8fb4ff",
  selection: "#14274a",
  focusRing: "#8fb4ff",
  codeBg: "#0c1b35",
  codeText: "#eaf2ff",
  inputBg: "#0c1b35",
  nook: { primary: "#c4a7ff", secondary: "#8fb4ff", accent: "#6fd3d0", eyes: "#061123" },
  geometry: { radiusSm: 8, radius: 12, radiusLg: 18, radiusXl: 22, density: "comfortable" },
  meta: { name: "Nocturne", description: "The default Nocturne palette", source: "builtin" },
};

function normalizeDerivedMeta(meta?: Partial<ThemeMeta> | null): ThemeMeta {
  const out: ThemeMeta = {};
  if (!isPlainObject(meta)) return out;
  if (typeof meta.name === "string" && meta.name.length >= 1 && meta.name.length <= 80) out.name = meta.name;
  if (typeof meta.description === "string" && meta.description.length <= 400) out.description = meta.description;
  if (isOneOf(meta.source, META_SOURCES)) out.source = meta.source;
  if (typeof meta.createdAt === "number" && Number.isFinite(meta.createdAt) && meta.createdAt >= 0) out.createdAt = meta.createdAt;
  if (typeof meta.updatedAt === "number" && Number.isFinite(meta.updatedAt) && meta.updatedAt >= 0) out.updatedAt = meta.updatedAt;
  return out;
}

function radiusGeometry(radius: ThemeRadius): Pick<ThemeGeometry, "radiusSm" | "radius" | "radiusLg" | "radiusXl"> {
  if (radius === "sharp") return { radiusSm: 4, radius: 6, radiusLg: 10, radiusXl: 12 };
  if (radius === "soft") return { radiusSm: 12, radius: 16, radiusLg: 22, radiusXl: 28 };
  return { radiusSm: 8, radius: 12, radiusLg: 18, radiusXl: 22 };
}

function applyAccentIntensity(hex: string, intensity: ThemeAccentIntensity): string {
  if (intensity === "balanced") return hex;
  const o = hexToOklch(hex);
  const factor = intensity === "soft" ? 0.82 : 1.18;
  return oklchToHex({ ...o, c: o.c * factor });
}

function sameColorSpec(a: ThemeSpec, b: ThemeSpec): boolean {
  return (
    a.seeds.background === b.seeds.background &&
    a.seeds.surface === b.seeds.surface &&
    a.seeds.accent === b.seeds.accent &&
    a.seeds.accentAlt === b.seeds.accentAlt &&
    a.seeds.nook.primary === b.seeds.nook.primary &&
    a.seeds.nook.secondary === b.seeds.nook.secondary &&
    a.seeds.nook.accent === b.seeds.nook.accent &&
    a.seeds.nook.eyes === b.seeds.nook.eyes &&
    a.style.surfaceTone === b.style.surfaceTone &&
    a.style.accentIntensity === b.style.accentIntensity
  );
}

/**
 * Derive a complete, validated semantic token set from theme seeds and style.
 * Returns null for invalid specs. Nocturne's canonical spec maps exactly to
 * NOCTURNE_TOKEN_DEFAULTS so default rendering never drifts.
 */
export function deriveThemeTokens(input: unknown, meta?: Partial<ThemeMeta> | null): ThemeTokens | null {
  const spec = normalizeThemeSpec(input);
  if (!spec) return null;
  const metaPatch = normalizeDerivedMeta(meta);
  if (sameColorSpec(spec, NOCTURNE_THEME_SPEC)) {
    const exact = cloneTokens(NOCTURNE_TOKEN_DEFAULTS);
    exact.geometry = { ...radiusGeometry(spec.style.radius), density: "comfortable" };
    exact.nook = cloneNook(spec.seeds.nook);
    exact.meta = { ...NOCTURNE_TOKEN_DEFAULTS.meta, ...metaPatch };
    return exact;
  }
  const metaOut: ThemeMeta = { source: "custom", ...metaPatch };

  const bgOklch = hexToOklch(spec.seeds.background);
  const surfaceOklch = hexToOklch(spec.seeds.surface);
  let bg = spec.seeds.background;
  let surface = spec.seeds.surface;
  if (spec.style.surfaceTone === "deep") {
    bg = adjustLightness(bg, Math.max(0, bgOklch.l - 0.018));
    surface = adjustLightness(surface, Math.max(0, surfaceOklch.l - 0.012));
  } else if (spec.style.surfaceTone === "flat") {
    surface = mixHex(bg, surface, 0.62);
  }

  const accent = applyAccentIntensity(spec.seeds.accent, spec.style.accentIntensity);
  const accentAlt = applyAccentIntensity(spec.seeds.accentAlt, spec.style.accentIntensity);
  const surfaceL = hexToOklch(surface).l;
  const bgL = hexToOklch(bg).l;
  const surfaceHover = adjustLightness(surface, Math.min(1, surfaceL + 0.028));
  const surfaceActive = adjustLightness(surface, Math.min(1, surfaceL + 0.052));
  const bgElevated = mixHex(bg, surface, 0.45);
  const codeBg = mixHex(bg, surface, 0.55);
  const inputBg = mixHex(bg, surface, 0.5);
  const overlay = surfaceActive;
  const panel = surface;

  const darkTheme = relativeLuminance(bg) < 0.3;
  const inkSeed = darkTheme ? "#f4f8ff" : "#10151f";
  const text = ensureContrastOn(mixHex(inkSeed, accent, 0.05), [bg, surface, panel], 7);
  const textDim = ensureContrastOn(mixHex(text, surface, 0.36), [bg, surface], 4.5);
  const textFaint = ensureContrastOn(mixHex(text, surface, 0.5), [bg, surface], 4.5);
  const accentContrast = ensureContrastOn(
    contrastRatio("#081020", accent) >= contrastRatio("#ffffff", accent) ? "#081020" : "#ffffff",
    [accent],
    4.5,
  );
  const accentSoft = mixHex(accent, text, 0.35);
  const success = ensureContrastOn("#6fd3d0", [surface], 4.5);
  const warning = ensureContrastOn("#e8c98a", [surface], 4.5);
  const danger = ensureContrastOn("#ff96a9", [surface], 4.5);
  const info = ensureContrastOn(accent, [surface], 4.5);
  const border = mixHex(surface, accent, 0.18);
  const borderStrong = mixHex(surface, accent, 0.3);
  const selection = surfaceActive;
  const focusRing = accent;

  const tokens: ThemeTokens = {
    bg,
    bgElevated,
    surface,
    surfaceHover,
    surfaceActive,
    panel,
    overlay,
    border,
    borderStrong,
    text,
    textDim,
    textFaint,
    accent,
    accentAlt,
    accentSoft,
    accentContrast,
    success,
    warning,
    danger,
    info,
    selection,
    focusRing,
    codeBg,
    codeText: text,
    inputBg,
    nook: cloneNook(spec.seeds.nook),
    geometry: { ...radiusGeometry(spec.style.radius), density: "comfortable" },
    meta: metaOut,
  };
  // Keep bg/surface-derived values within validated ranges and normalize.
  void bgL;
  return normalizeThemeTokens(tokens);
}

/* ------------------------------------------------------------------ */
/* Built-in themes                                                     */
/* ------------------------------------------------------------------ */

export interface BuiltinTheme {
  id: string;
  name: string;
  description: string;
  tokens: ThemeTokens;
  spec: ThemeSpec;
  source: "builtin";
}

interface BuiltinSpecInput {
  id: string;
  name: string;
  description: string;
  spec: ThemeSpec;
}

const BUILTIN_SPECS: BuiltinSpecInput[] = [
  {
    id: "nocturne",
    name: "Nocturne",
    description: "The default Nocturne palette",
    spec: NOCTURNE_THEME_SPEC,
  },
  {
    id: "neon-arcade",
    name: "Neon Arcade",
    description: "Electric magenta and cyan glow on a sharp purple midnight",
    spec: normalizeThemeSpec({
      schema: 1,
      seeds: {
        background: "#120a24",
        surface: "#1e103a",
        accent: "#ff5cf4",
        accentAlt: "#4de8ff",
        nook: { primary: "#ff5cf4", secondary: "#4de8ff", accent: "#b388ff", eyes: "#0a0618" },
      },
      style: { surfaceTone: "deep", accentIntensity: "vivid", glow: "strong", radius: "sharp", backdrop: "solid" },
    })!,
  },
  {
    id: "ember-forge",
    name: "Ember Forge",
    description: "Warm amber and ember coral over a smoldering charcoal",
    spec: normalizeThemeSpec({
      schema: 1,
      seeds: {
        background: "#180d0a",
        surface: "#28150f",
        accent: "#ff9d5c",
        accentAlt: "#ffd08a",
        nook: { primary: "#ffd08a", secondary: "#ff9d76", accent: "#ff7f6b", eyes: "#1a0f0c" },
      },
      style: { surfaceTone: "balanced", accentIntensity: "vivid", glow: "subtle", radius: "rounded", backdrop: "tinted" },
    })!,
  },
  {
    id: "glacier-bloom",
    name: "Glacier Bloom",
    description: "Pale ice cyan and frost lavender on a glacier blue stage",
    spec: normalizeThemeSpec({
      schema: 1,
      seeds: {
        background: "#061724",
        surface: "#0d2638",
        accent: "#7fe3ff",
        accentAlt: "#c3b5ff",
        nook: { primary: "#c3b5ff", secondary: "#7fe3ff", accent: "#8ff0e0", eyes: "#04121c" },
      },
      style: { surfaceTone: "balanced", accentIntensity: "balanced", glow: "subtle", radius: "soft", backdrop: "glass" },
    })!,
  },
  {
    id: "sakura-dusk",
    name: "Sakura Dusk",
    description: "Blossom pink and petal lilac on a twilight plum",
    spec: normalizeThemeSpec({
      schema: 1,
      seeds: {
        background: "#1a0f18",
        surface: "#2a1828",
        accent: "#ff9ec7",
        accentAlt: "#ffd0e8",
        nook: { primary: "#ffd0e8", secondary: "#ff9ec7", accent: "#c4a7ff", eyes: "#190d1a" },
      },
      style: { surfaceTone: "balanced", accentIntensity: "soft", glow: "subtle", radius: "soft", backdrop: "glass" },
    })!,
  },
  {
    id: "forest-terminal",
    name: "Forest Terminal",
    description: "Fresh lime and sea-glass green in a crisp deep forest",
    spec: normalizeThemeSpec({
      schema: 1,
      seeds: {
        background: "#08160f",
        surface: "#10241a",
        accent: "#9be564",
        accentAlt: "#5cc8a8",
        nook: { primary: "#d8f59a", secondary: "#9bd88a", accent: "#5cc8a8", eyes: "#0a1a16" },
      },
      style: { surfaceTone: "deep", accentIntensity: "balanced", glow: "off", radius: "sharp", backdrop: "solid" },
    })!,
  },
  {
    id: "solar-flare",
    name: "Solar Flare",
    description: "Golden sun and flare orange over a warm burnt umber",
    spec: normalizeThemeSpec({
      schema: 1,
      seeds: {
        background: "#1c1408",
        surface: "#2c2010",
        accent: "#ffc857",
        accentAlt: "#ff8a4c",
        nook: { primary: "#ffd08a", secondary: "#ff9d76", accent: "#ffb347", eyes: "#1a1208" },
      },
      style: { surfaceTone: "flat", accentIntensity: "vivid", glow: "strong", radius: "rounded", backdrop: "tinted" },
    })!,
  },
  {
    id: "deep-ocean",
    name: "Deep Ocean",
    description: "Abyssal blue with luminous cyan and periwinkle accents",
    spec: normalizeThemeSpec({
      schema: 1,
      seeds: {
        background: "#041423",
        surface: "#0a2438",
        accent: "#4cc9f0",
        accentAlt: "#7aa8ff",
        nook: { primary: "#7aa8ff", secondary: "#4cc9f0", accent: "#5ce1e6", eyes: "#03101c" },
      },
      style: { surfaceTone: "deep", accentIntensity: "balanced", glow: "subtle", radius: "rounded", backdrop: "glass" },
    })!,
  },
];

function buildBuiltin(entry: BuiltinSpecInput): BuiltinTheme {
  const derived = deriveThemeTokens(entry.spec, {
    name: entry.name,
    description: entry.description,
    source: "builtin",
  });
  if (!derived) throw new Error(`Invalid builtin theme spec: ${entry.id}`);
  const fixed = autoFixThemeContrast(derived);
  const tokens = fixed.tokens;
  tokens.meta = { ...tokens.meta, name: entry.name, description: entry.description, source: "builtin" };
  return { id: entry.id, name: entry.name, description: entry.description, tokens, spec: entry.spec, source: "builtin" };
}

export const THEME_BUILTINS: BuiltinTheme[] = BUILTIN_SPECS.map(buildBuiltin);

export function getBuiltinTheme(id: string): BuiltinTheme | null {
  const found = THEME_BUILTINS.find((theme) => theme.id === id);
  if (!found) return null;
  return {
    ...found,
    tokens: cloneTokens(found.tokens),
    spec: JSON.parse(JSON.stringify(found.spec)) as ThemeSpec,
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function themeSlug(name: string): string {
  const slug = String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "theme";
}

export function themeIdFromName(name: string, existingIds: string[] = []): string {
  const used = new Set((Array.isArray(existingIds) ? existingIds : []).map((id) => String(id || "").toLowerCase()));
  const base = `theme-${themeSlug(name)}`;
  if (!used.has(base)) return base;
  for (let n = 2; n < 10000; n += 1) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export function themeTokensToCssVars(tokens: ThemeTokens): Record<string, string> {
  const normalized = normalizeThemeTokens(tokens);
  if (!normalized) throw new Error("Invalid theme tokens");
  const nookRgb = (hex: string) => {
    const [r, g, b] = hexToRgb(hex);
    return `${r}, ${g}, ${b}`;
  };
  return {
    "--bg": normalized.bg,
    "--bg-elevated": normalized.bgElevated,
    "--surface": normalized.surface,
    "--surface-hover": normalized.surfaceHover,
    "--surface-active": normalized.surfaceActive,
    "--panel": normalized.panel,
    "--overlay": normalized.overlay,
    "--border": normalized.border,
    "--border-strong": normalized.borderStrong,
    "--text": normalized.text,
    "--text-dim": normalized.textDim,
    "--text-faint": normalized.textFaint,
    "--accent": normalized.accent,
    "--accent-alt": normalized.accentAlt,
    "--accent-soft": normalized.accentSoft,
    "--accent-contrast": normalized.accentContrast,
    "--success": normalized.success,
    "--warning": normalized.warning,
    "--danger": normalized.danger,
    "--info": normalized.info,
    "--selection": normalized.selection,
    "--focus-ring": normalized.focusRing,
    "--code-bg": normalized.codeBg,
    "--code-text": normalized.codeText,
    "--input-bg": normalized.inputBg,
    "--radius-sm": `${normalized.geometry.radiusSm}px`,
    "--radius": `${normalized.geometry.radius}px`,
    "--radius-lg": `${normalized.geometry.radiusLg}px`,
    "--radius-xl": `${normalized.geometry.radiusXl}px`,
    "--nook-primary": normalized.nook.primary,
    "--nook-secondary": normalized.nook.secondary,
    "--nook-accent": normalized.nook.accent,
    "--nook-eye": normalized.nook.eyes,
    "--nook-primary-rgb": nookRgb(normalized.nook.primary),
    "--nook-secondary-rgb": nookRgb(normalized.nook.secondary),
    "--nook-accent-rgb": nookRgb(normalized.nook.accent),
  };
}


/* ------------------------------------------------------------------ */
/* Theme library records (shared between main and renderer)            */
/* ------------------------------------------------------------------ */

export interface ThemeRecord {
  id: string;
  name: string;
  description?: string;
  tokens: ThemeTokens;
  spec?: ThemeSpec;
  source: "builtin" | "custom" | "nook";
  createdAt: number;
  updatedAt: number;
}

export interface ThemeSaveInput {
  id?: string;
  name: string;
  description?: string;
  spec?: unknown;
  tokens?: unknown;
  source?: "custom" | "nook";
}

export interface ThemeListResult {
  themes: ThemeRecord[];
  activeThemeId: string;
  activeProfileId: string;
}

export interface ThemeSaveResult extends ThemeListResult {
  theme: ThemeRecord;
}

export interface ThemeDeleteResult extends ThemeListResult {
  deleted: boolean;
}

export interface ThemeExportPayload {
  ids?: string[];
}

export interface ThemeExportResult {
  json: string;
  count: number;
}

export interface ThemeImportPayload {
  json?: string;
  data?: unknown;
  overwrite?: boolean;
}

export interface ThemeImportSkip {
  id?: string;
  name?: string;
  reason: string;
}

export interface ThemeImportResult extends ThemeListResult {
  imported: ThemeRecord[];
  skipped: ThemeImportSkip[];
}

export interface ThemePreviewPayload {
  previewId: string;
  theme: ThemeRecord;
  timeoutMs: number;
  /** Monotonic revision for bridge-originated previews; stale revisions are ignored. */
  revision?: number;
  /** Profile this preview belongs to; keep is rejected when the active profile changed. */
  profileId?: string;
}

export interface ThemeAppliedPayload {
  themeId: string;
  name: string;
  previousThemeId: string;
  source: ThemeRecord["source"];
  undoMs: number;
  revision: number;
}

export interface ThemePreviewResponse {
  previewId: string;
  action: "keep" | "discard";
}
