import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconMaximize,
  IconRefresh,
  IconSitemap,
} from "@tabler/icons-react";
import { LruCache, MERMAID_CACHE_LIMIT, buildMermaidConfig, type MermaidPalette } from "../lib/rich-media";
import { MediaLightbox } from "./MediaLightbox";

type MermaidState = "pending" | "loading" | "ready" | "error";

const svgCache = new LruCache<string>(MERMAID_CACHE_LIMIT);
let mermaidPromise: Promise<any> | null = null;
let mermaidInitialized = false;
let renderChain: Promise<unknown> = Promise.resolve();
let renderSeq = 0;

function cssToken(name: string, fallback: string): string {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  } catch {
    return fallback;
  }
}

function readPalette(): MermaidPalette {
  let fontFamily = '"IBM Plex Sans", system-ui, -apple-system, sans-serif';
  try {
    const fromBody = getComputedStyle(document.body).fontFamily;
    if (fromBody) fontFamily = fromBody;
  } catch {
    // keep fallback
  }
  return {
    background: cssToken("--panel-soft", "#0c1b35"),
    mainBkg: cssToken("--panel-raised", "#14274a"),
    primaryColor: cssToken("--panel-raised", "#14274a"),
    primaryTextColor: cssToken("--text", "#eaf2ff"),
    primaryBorderColor: cssToken("--accent", "#8fb4ff"),
    lineColor: cssToken("--accent", "#8fb4ff"),
    secondaryColor: cssToken("--panel", "#101f3d"),
    tertiaryColor: cssToken("--panel-soft", "#0c1b35"),
    edgeLabelBackground: cssToken("--panel-soft", "#0c1b35"),
    fontFamily,
    fontSize: "14px",
  };
}

async function loadMermaid(): Promise<any> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((module: any) => module?.default || module);
  }
  return await mermaidPromise;
}

function cacheKey(code: string): string {
  return `nocturne\u0000${code}`;
}

function enqueueMermaidRender(code: string): Promise<string> {
  const key = cacheKey(code);
  const cached = svgCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const task = renderChain.then(async () => {
    const again = svgCache.get(key);
    if (again !== undefined) return again;
    const mermaid = await loadMermaid();
    if (!mermaidInitialized) {
      mermaid.initialize(buildMermaidConfig(readPalette()) as any);
      mermaidInitialized = true;
    }
    const id = `nook-mermaid-${++renderSeq}`;
    try {
      const result: any = await mermaid.render(id, code);
      const svg = typeof result === "string" ? result : result?.svg;
      if (typeof svg !== "string" || !svg.includes("<svg")) throw new Error("Mermaid produced no SVG output");
      svgCache.set(key, svg);
      return svg;
    } finally {
      try {
        document.getElementById(id)?.remove();
        document.getElementById(`d${id}`)?.remove();
      } catch {
        // ignore cleanup races
      }
    }
  });
  renderChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

function cleanMermaidError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || "Mermaid syntax error");
  const text = raw.replace(/\u001b\[[0-9;]*m/g, "").trim();
  return text.length > 900 ? `${text.slice(0, 900)}…` : text || "Mermaid syntax error";
}

export function MermaidBlock({ code, streaming = false }: { code: string; streaming?: boolean }) {
  const source = code.replace(/\s+$/, "");
  const [state, setState] = useState<MermaidState>(streaming ? "pending" : "loading");
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const [retryNonce, setRetryNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
    setCopied(false);
  }, [source]);

  useEffect(() => {
    if (streaming) {
      setState("pending");
      return;
    }
    if (!source.trim()) {
      setSvg("");
      setError("Empty Mermaid diagram");
      setState("error");
      return;
    }
    let cancelled = false;
    setState("loading");
    setError("");
    enqueueMermaidRender(source)
      .then((result) => {
        if (cancelled) return;
        setSvg(result);
        setState("ready");
      })
      .catch((caught) => {
        if (cancelled) return;
        setSvg("");
        setError(cleanMermaidError(caught));
        setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [source, streaming, retryNonce]);

  const copyCode = useCallback(() => {
    void navigator.clipboard?.writeText(source);
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1500);
  }, [source]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  useEffect(() => {
    const onThemeChange = () => {
      svgCache.clear();
      mermaidInitialized = false;
      setRetryNonce((value) => value + 1);
    };
    window.addEventListener("pi-nook-theme-change", onThemeChange);
    return () => window.removeEventListener("pi-nook-theme-change", onThemeChange);
  }, []);

  const headActions = (
    <div className="mermaid-actions">
      <button type="button" className="mermaid-action" onClick={copyCode} title="Copy Mermaid source">
        {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      <button
        type="button"
        className="mermaid-action"
        onClick={() => setExpanded(true)}
        title="Expand diagram"
        aria-label="Expand diagram"
        disabled={state !== "ready"}
      >
        <IconMaximize size={13} />
        <span>Expand</span>
      </button>
    </div>
  );

  if (state === "pending") {
    return (
      <div className="mermaid-block is-pending" data-mermaid-state="pending">
        <div className="mermaid-head">
          <span className="mermaid-label">
            <IconSitemap size={14} />
            Mermaid
          </span>
          <div className="mermaid-actions">
            <button type="button" className="mermaid-action" onClick={copyCode} title="Copy Mermaid source">
              {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>
        </div>
        <pre className="mermaid-streaming-code">
          <code>{source || "…"}</code>
        </pre>
        <div className="mermaid-hint">Diagram renders after the response finishes streaming.</div>
      </div>
    );
  }

  if (state === "loading") {
    return (
      <div className="mermaid-block is-loading" data-mermaid-state="loading">
        <div className="mermaid-head">
          <span className="mermaid-label">
            <IconSitemap size={14} />
            Mermaid
          </span>
          {headActions}
        </div>
        <div className="mermaid-loading">
          <span className="spinner" aria-hidden="true" />
          <span>Rendering diagram…</span>
        </div>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="mermaid-block is-error" data-mermaid-state="error">
        <div className="mermaid-head">
          <span className="mermaid-label">
            <IconSitemap size={14} />
            Mermaid
          </span>
          <div className="mermaid-actions">
            <button type="button" className="mermaid-action" onClick={copyCode} title="Copy Mermaid source">
              {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
            <button
              type="button"
              className="mermaid-action"
              onClick={() => setRetryNonce((value) => value + 1)}
              title="Retry rendering"
              aria-label="Retry rendering"
            >
              <IconRefresh size={13} />
              <span>Retry</span>
            </button>
          </div>
        </div>
        <div className="mermaid-error">
          <IconAlertTriangle size={16} />
          <div>
            <div className="mermaid-error-title">Could not render Mermaid diagram</div>
            <div className="mermaid-error-text">{error}</div>
          </div>
        </div>
        <pre className="mermaid-fallback">
          <code>{source}</code>
        </pre>
      </div>
    );
  }

  return (
    <>
      <div className="mermaid-block" data-mermaid-state="ready">
        <div className="mermaid-head">
          <span className="mermaid-label">
            <IconSitemap size={14} />
            Mermaid
          </span>
          {headActions}
        </div>
        <div className="mermaid-canvas" dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
      <MediaLightbox
        open={expanded}
        onClose={() => setExpanded(false)}
        title="Mermaid diagram"
        className="media-lightbox-mermaid-card"
      >
        <div className="mermaid-canvas mermaid-canvas-expanded" dangerouslySetInnerHTML={{ __html: svg }} />
      </MediaLightbox>
    </>
  );
}
