/**
 * Rich-media helpers shared by Markdown rendering, Mermaid diagrams and tests.
 * Kept free of DOM/Electron imports so it can be unit-tested directly.
 */

export type ImageSrcKind = "data" | "remote" | "local" | "unsafe" | "empty";

export interface ClassifiedImageSrc {
  kind: ImageSrcKind;
  src: string;
  url?: string;
  path?: string;
  mimeType?: string;
  reason?: string;
}

const RASTER_DATA_RE = /^data:image\/(png|jpe?g|gif|webp|avif|bmp)((?:;[^,]*)?;base64,)([A-Za-z0-9+/=\s]+)$/i;

function normalizeDataMime(type: string): string {
  const lower = type.toLowerCase();
  if (lower === "jpg" || lower === "jpeg") return "jpeg";
  return lower;
}

export function classifyImageSrc(raw: unknown): ClassifiedImageSrc {
  const src = String(raw ?? "").trim();
  if (!src) return { kind: "empty", src: "", reason: "Missing image source" };
  if (/[\u0000-\u001f\u007f]/.test(src)) return { kind: "unsafe", src, reason: "Invalid image source" };
  if (src.startsWith("//")) return { kind: "unsafe", src, reason: "Protocol-relative image URLs are not allowed" };

  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(src);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === "http" || scheme === "https") {
      let url: URL;
      try {
        url = new URL(src);
      } catch {
        return { kind: "unsafe", src, reason: "Invalid image URL" };
      }
      if (!url.hostname) return { kind: "unsafe", src, reason: "Image URL has no hostname" };
      if (url.username || url.password) return { kind: "unsafe", src, reason: "URLs with credentials are not allowed" };
      return { kind: "remote", src, url: url.toString() };
    }
    if (scheme === "data") {
      const match = RASTER_DATA_RE.exec(src);
      if (!match) return { kind: "unsafe", src, reason: "Only raster data:image URLs are allowed" };
      const mimeType = `image/${normalizeDataMime(match[1])}`;
      return { kind: "data", src, mimeType };
    }
    if (scheme === "file") return { kind: "unsafe", src, reason: "Local file URLs are not allowed" };
    return { kind: "unsafe", src, reason: `Unsupported image URL scheme: ${scheme}` };
  }

  if (src.startsWith("/") || /^[A-Za-z]:[\\/]/.test(src) || src.startsWith("\\") || src.startsWith("~")) {
    return { kind: "unsafe", src, reason: "Use a workspace-relative image path" };
  }
  let candidate = src;
  try {
    candidate = decodeURIComponent(src);
  } catch {
    // Keep the raw path when it is not percent-encoded.
  }
  candidate = candidate.replace(/^\.\//, "");
  if (!candidate) return { kind: "empty", src, reason: "Missing image source" };
  if (candidate.includes("\\")) return { kind: "unsafe", src, reason: "Use forward slashes in workspace paths" };
  const segments = candidate.split("/");
  if (segments.some((segment) => segment === "..")) return { kind: "unsafe", src, reason: "Image path escapes the workspace" };
  if (segments.some((segment) => segment === "")) return { kind: "unsafe", src, reason: "Invalid workspace image path" };
  return { kind: "local", src, path: candidate };
}

export function isMermaidLanguage(language: unknown): boolean {
  const value = String(language || "").trim().toLowerCase();
  return value === "mermaid" || value === "mmd";
}

export interface MermaidPalette {
  background?: string;
  mainBkg?: string;
  primaryColor?: string;
  primaryTextColor?: string;
  primaryBorderColor?: string;
  lineColor?: string;
  secondaryColor?: string;
  tertiaryColor?: string;
  edgeLabelBackground?: string;
  fontFamily?: string;
  fontSize?: string;
}

export const NOCTURNE_MERMAID_PALETTE: Required<MermaidPalette> = {
  background: "#0c1b35",
  mainBkg: "#14274a",
  primaryColor: "#14274a",
  primaryTextColor: "#eaf2ff",
  primaryBorderColor: "#8fb4ff",
  lineColor: "#8fb4ff",
  secondaryColor: "#101f3d",
  tertiaryColor: "#0c1b35",
  edgeLabelBackground: "#0c1b35",
  fontFamily: '"IBM Plex Sans", system-ui, -apple-system, sans-serif',
  fontSize: "14px",
};

export function buildMermaidConfig(palette: MermaidPalette = {}): Record<string, unknown> {
  const merged = { ...NOCTURNE_MERMAID_PALETTE, ...palette };
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    fontFamily: merged.fontFamily,
    themeVariables: {
      darkMode: true,
      background: merged.background,
      mainBkg: merged.mainBkg,
      primaryColor: merged.primaryColor,
      primaryTextColor: merged.primaryTextColor,
      primaryBorderColor: merged.primaryBorderColor,
      lineColor: merged.lineColor,
      secondaryColor: merged.secondaryColor,
      tertiaryColor: merged.tertiaryColor,
      edgeLabelBackground: merged.edgeLabelBackground,
      clusterBkg: merged.secondaryColor,
      clusterBorder: merged.primaryBorderColor,
      nodeBorder: merged.primaryBorderColor,
      actorBkg: merged.primaryColor,
      actorBorder: merged.primaryBorderColor,
      actorTextColor: merged.primaryTextColor,
      signalColor: merged.lineColor,
      signalTextColor: merged.primaryTextColor,
      labelBoxBkgColor: merged.mainBkg,
      labelBoxBorderColor: merged.primaryBorderColor,
      labelTextColor: merged.primaryTextColor,
      loopTextColor: merged.primaryTextColor,
      noteBkgColor: merged.secondaryColor,
      noteBorderColor: merged.primaryBorderColor,
      noteTextColor: merged.primaryTextColor,
      fontSize: merged.fontSize,
    },
    flowchart: {
      useMaxWidth: true,
      htmlLabels: true,
      curve: "basis",
    },
    sequence: {
      useMaxWidth: true,
      wrap: true,
    },
    gantt: {
      useMaxWidth: true,
    },
  };
}

export const MERMAID_CACHE_LIMIT = 32;

export class LruCache<T> {
  private entries = new Map<string, T>();
  constructor(readonly limit: number = MERMAID_CACHE_LIMIT) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: T): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > Math.max(1, this.limit)) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  keys(): string[] {
    return [...this.entries.keys()];
  }
}
