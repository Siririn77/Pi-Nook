import React, { useEffect, useMemo, useState } from "react";
import { IconAlertTriangle, IconMaximize, IconPhotoOff, IconRefresh } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { LruCache, classifyImageSrc, type ClassifiedImageSrc } from "../lib/rich-media";
import { MediaLightbox } from "./MediaLightbox";

interface CachedImage {
  dataUrl: string;
  mimeType: string;
}

const imageCache = new LruCache<CachedImage>(32);
const pendingImages = new Map<string, Promise<CachedImage>>();

type LoadState = "idle" | "loading" | "ready" | "error";

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || "Image failed to load");
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error:\s*)?/, "");
}

export function MarkdownImage({
  src,
  alt = "",
  title = "",
  streaming = false,
}: {
  src?: string;
  alt?: string;
  title?: string;
  streaming?: boolean;
}) {
  const cwd = useApp((state) => state.cwd);
  const classified = useMemo<ClassifiedImageSrc>(() => classifyImageSrc(src), [src]);
  const [resolved, setResolved] = useState<string>("");
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [error, setError] = useState("");
  const [retryNonce, setRetryNonce] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const safeAlt = String(alt || "").trim();
  const safeTitle = String(title || "").trim();
  const caption = safeAlt || safeTitle;

  useEffect(() => {
    let cancelled = false;
    setError("");
    setResolved("");
    if (classified.kind === "empty" || classified.kind === "unsafe") {
      setLoadState("error");
      return;
    }
    if (classified.kind === "data") {
      setResolved(classified.src);
      setLoadState("ready");
      return;
    }
    if (streaming) {
      setLoadState("idle");
      return;
    }
    const cacheKey = classified.kind === "remote" ? `remote\u0000${classified.url}` : `local\u0000${cwd}\u0000${classified.path}`;
    const cached = imageCache.get(cacheKey);
    if (cached) {
      setResolved(cached.dataUrl);
      setLoadState("ready");
      return;
    }
    setLoadState("loading");
    let pending = pendingImages.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        try {
          let dataUrl = "";
          let mimeType = "image/png";
          if (classified.kind === "remote") {
            const result = await window.piDesktop.media.fetchImage({ url: classified.url || "" });
            if (!result?.ok || !result.dataUrl) throw new Error(result?.error || "Remote image request failed");
            dataUrl = result.dataUrl;
            mimeType = result.mimeType || "image/png";
          } else {
            if (!cwd) throw new Error("No workspace is open");
            const result = await window.piDesktop.files.read({ cwd, path: classified.path || "" });
            if (result?.kind !== "image") throw new Error("Workspace file is not an image");
            dataUrl = result.preview || (result.data ? `data:${result.mimeType || "image/png"};base64,${result.data}` : "");
            mimeType = result.mimeType || "image/png";
            if (!dataUrl) throw new Error("Image data is unavailable");
          }
          const loaded = { dataUrl, mimeType };
          imageCache.set(cacheKey, loaded);
          return loaded;
        } finally {
          pendingImages.delete(cacheKey);
        }
      })();
      pendingImages.set(cacheKey, pending);
    }
    pending
      .then((loaded) => {
        if (cancelled) return;
        setResolved(loaded.dataUrl);
        setLoadState("ready");
      })
      .catch((caught) => {
        if (cancelled) return;
        setError(errorMessage(caught));
        setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [classified.kind, classified.src, classified.url, classified.path, cwd, streaming, retryNonce]);

  if (classified.kind === "empty" || classified.kind === "unsafe") {
    return (
      <figure className="md-image md-image-error" data-image-state="blocked">
        <div className="md-image-error-row">
          <IconPhotoOff size={16} />
          <div>
            <div className="md-image-error-title">{caption || "Image blocked"}</div>
            <div className="md-image-error-reason">{classified.kind === "empty" ? "Unsupported or missing image source" : classified.reason || "Unsupported image source"}</div>
          </div>
        </div>
      </figure>
    );
  }

  if (streaming && classified.kind !== "data") {
    return (
      <figure className="md-image md-image-pending" data-image-state="pending">
        <div className="md-image-skeleton">
          <span className="md-image-skeleton-icon" aria-hidden="true" />
          <span>Image will load when the response finishes…</span>
        </div>
        {caption && <figcaption>{caption}</figcaption>}
      </figure>
    );
  }

  if (loadState === "loading" || (loadState === "idle" && classified.kind !== "data")) {
    return (
      <figure className="md-image md-image-loading" data-image-state="loading">
        <div className="md-image-skeleton">
          <span className="md-image-skeleton-icon" aria-hidden="true" />
          <span>Loading image…</span>
        </div>
        {caption && <figcaption>{caption}</figcaption>}
      </figure>
    );
  }

  if (loadState === "error") {
    return (
      <figure className="md-image md-image-error" data-image-state="error">
        <div className="md-image-error-row">
          <IconAlertTriangle size={16} />
          <div>
            <div className="md-image-error-title">{caption || "Could not load image"}</div>
            <div className="md-image-error-reason">{error || "Image failed to load"}</div>
          </div>
        </div>
        {classified.kind === "remote" || classified.kind === "local" ? (
          <button
            type="button"
            className="md-image-retry"
            onClick={() => {
              imageCache.delete(
                classified.kind === "remote" ? `remote\u0000${classified.url}` : `local\u0000${cwd}\u0000${classified.path}`,
              );
              setRetryNonce((value) => value + 1);
            }}
            title="Retry loading image"
          >
            <IconRefresh size={13} />
            <span>Retry</span>
          </button>
        ) : null}
      </figure>
    );
  }

  return (
    <>
      <figure className="md-image" data-image-state="ready">
        <button
          type="button"
          className="md-image-button"
          onClick={() => setExpanded(true)}
          title="Expand image"
          aria-label={caption ? `Expand image: ${caption}` : "Expand image"}
        >
          <img
            src={resolved}
            alt={safeAlt || "Image"}
            loading="lazy"
            onError={() => {
              setError("Browser could not decode the image data");
              setLoadState("error");
            }}
          />
          <span className="md-image-expand" aria-hidden="true">
            <IconMaximize size={14} />
          </span>
        </button>
        {caption && <figcaption>{caption}</figcaption>}
      </figure>
      <MediaLightbox
        open={expanded}
        onClose={() => setExpanded(false)}
        title={caption || "Image preview"}
        className="media-lightbox-image-card"
      >
        <img className="media-lightbox-image" src={resolved} alt={safeAlt || "Image"} />
      </MediaLightbox>
    </>
  );
}
