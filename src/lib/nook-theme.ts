import type React from "react";
import type { AgentProfileInfo, NookTheme } from "../types";

export type { NookTheme } from "../types";

/** Default Nook palette — must stay in sync with `DEFAULT_NOOK_THEME` in `electron/profiles.ts`. */
export const DEFAULT_NOOK_THEME: NookTheme = {
  primary: "#c4a7ff",
  secondary: "#8fb4ff",
  accent: "#6fd3d0",
  eyes: "#061123",
};

export interface NookThemePreset {
  id: string;
  name: string;
  description?: string;
  theme: NookTheme;
}

export const NOOK_THEME_PRESETS: NookThemePreset[] = [
  {
    id: "nocturne",
    name: "Nocturne",
    description: "The default lavender, cobalt and teal",
    theme: { ...DEFAULT_NOOK_THEME },
  },
  {
    id: "ember",
    name: "Ember",
    description: "Warm amber, coral and dusk",
    theme: { primary: "#ffd08a", secondary: "#ff9d76", accent: "#ff7f9e", eyes: "#1a1020" },
  },
  {
    id: "tide",
    name: "Tide",
    description: "Cool mint, sky and deep blue",
    theme: { primary: "#9ff0e6", secondary: "#62c9ff", accent: "#6f8dff", eyes: "#061123" },
  },
  {
    id: "moss",
    name: "Moss",
    description: "Fresh lime, leaf and sea glass",
    theme: { primary: "#d8f59a", secondary: "#9bd88a", accent: "#5cc8a8", eyes: "#0a1a16" },
  },
  {
    id: "sakura",
    name: "Sakura",
    description: "Soft blossom, petal and lilac",
    theme: { primary: "#ffd0e8", secondary: "#ff9ec7", accent: "#c4a7ff", eyes: "#190d1a" },
  },
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const NOOK_THEME_FIELDS: Array<keyof NookTheme> = ["primary", "secondary", "accent", "eyes"];

/** Strict `#rrggbb` check (uppercase allowed; normalization lowercases). */
export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR_RE.test(value);
}

/** Validate all four palette fields; returns lowercase `#rrggbb` values or `null` when anything is invalid. */
export function normalizeNookTheme(input: unknown): NookTheme | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const theme = {} as NookTheme;
  for (const field of NOOK_THEME_FIELDS) {
    const value = raw[field];
    if (!isHexColor(value)) return null;
    theme[field] = value.toLowerCase();
  }
  return theme;
}

export function sameNookTheme(a: NookTheme | null | undefined, b: NookTheme | null | undefined): boolean {
  if (!a || !b) return false;
  return NOOK_THEME_FIELDS.every((field) => {
    const left = typeof a[field] === "string" ? a[field].toLowerCase() : "";
    const right = typeof b[field] === "string" ? b[field].toLowerCase() : "";
    return left === right;
  });
}

/** A profile's own palette, or Nocturne defaults when it has none (or stored data is malformed). */
export function resolveProfileNookTheme(profile?: AgentProfileInfo | null): NookTheme {
  return normalizeNookTheme(profile?.nook) || { ...DEFAULT_NOOK_THEME };
}

export function activeNookTheme(
  profiles: AgentProfileInfo[],
  activeProfileId: string,
): { theme: NookTheme; profileId: string; custom: boolean } {
  const list = Array.isArray(profiles) ? profiles : [];
  const profile =
    list.find((item) => item && item.id === activeProfileId) ||
    list.find((item) => item && item.active) ||
    null;
  const profileId = profile?.id || activeProfileId || "default";
  return {
    theme: resolveProfileNookTheme(profile),
    profileId,
    custom: Boolean(profile?.nookCustom || profile?.nook),
  };
}

function parseHex(value: string): [number, number, number] {
  const hex = value.replace(/^#/, "");
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb
    .map((channel) => {
      const clamped = Math.max(0, Math.min(255, Math.round(channel)));
      return clamped.toString(16).padStart(2, "0");
    })
    .join("")}`;
}

function mixHex(from: string, to: string, amount: number): string {
  const a = parseHex(from);
  const b = parseHex(to);
  const t = Math.max(0, Math.min(1, amount));
  return toHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
}

function rgbTriplet(hex: string): string {
  const [r, g, b] = parseHex(hex);
  return `${r}, ${g}, ${b}`;
}

const WHITE = "#ffffff";
const STAGE_DEEP = "#061123";

/**
 * CSS custom properties for one Nook palette. The renderer applies these on `.app` (or a preview root);
 * signature.css consumes them exclusively inside the Nook companion / Nook Office figure.
 * Mix factors are tuned so the Nocturne defaults reproduce the original hand-tuned colors.
 */
export function nookThemeCssVars(theme: NookTheme): Record<string, string> {
  const base = normalizeNookTheme(theme) || DEFAULT_NOOK_THEME;
  return {
    "--nook-primary": base.primary,
    "--nook-secondary": base.secondary,
    "--nook-accent": base.accent,
    "--nook-eye": base.eyes,
    "--nook-primary-rgb": rgbTriplet(base.primary),
    "--nook-secondary-rgb": rgbTriplet(base.secondary),
    "--nook-accent-rgb": rgbTriplet(base.accent),
    "--nook-primary-soft": mixHex(base.primary, WHITE, 0.34),
    "--nook-secondary-soft": mixHex(base.secondary, WHITE, 0.4),
    "--nook-secondary-strong": mixHex(base.secondary, STAGE_DEEP, 0.12),
    "--nook-accent-soft": mixHex(base.accent, WHITE, 0.34),
    "--nook-accent-deep": mixHex(base.accent, STAGE_DEEP, 0.22),
    "--nook-secondary-deep": mixHex(base.secondary, STAGE_DEEP, 0.55),
    "--nook-secondary-darker": mixHex(base.secondary, STAGE_DEEP, 0.8),
  };
}

export function nookThemeStyle(theme: NookTheme): React.CSSProperties {
  return nookThemeCssVars(theme) as React.CSSProperties;
}
