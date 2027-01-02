import React, { useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconFileCode,
  IconFileDescription,
  IconFileMusic,
  IconFileText,
  IconFileTypePdf,
  IconFileZip,
  IconPhoto,
} from "@tabler/icons-react";
import { formatBytes } from "../lib/format";
import { classifyAttachmentFile, type AttachmentKind } from "../lib/rich-media";
import { useApp } from "../state/store";
import { Spinner } from "./Spinner";

export interface FileAttachmentCardProps {
  path: string;
  name?: string;
  title?: string;
  mimeType?: string;
  size?: number;
  kind?: string;
  state: "running" | "done" | "error";
  error?: string;
  streaming?: boolean;
}

const KIND_LABELS: Record<AttachmentKind, string> = {
  audio: "AUDIO",
  image: "IMAGE",
  pdf: "PDF",
  archive: "ARCHIVE",
  code: "CODE",
  document: "DOC",
  file: "FILE",
};

const ATTACHMENT_KINDS = new Set<AttachmentKind>(["audio", "image", "pdf", "archive", "code", "document", "file"]);

function normalizeKind(value: unknown): AttachmentKind | null {
  const clean = String(value || "").trim().toLowerCase() as AttachmentKind;
  return ATTACHMENT_KINDS.has(clean) ? clean : null;
}

function basenameOf(value: string): string {
  const clean = String(value || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean) return "";
  const parts = clean.split("/");
  return parts[parts.length - 1] || "";
}

function normalizeRelativePath(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
}

function decodeBase64ToBytes(dataBase64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(String(dataBase64 || ""));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function KindIcon({ kind }: { kind: AttachmentKind }) {
  const props = { size: 20, stroke: 1.7 } as const;
  switch (kind) {
    case "audio":
      return <IconFileMusic {...props} />;
    case "image":
      return <IconPhoto {...props} />;
    case "pdf":
      return <IconFileTypePdf {...props} />;
    case "archive":
      return <IconFileZip {...props} />;
    case "code":
      return <IconFileCode {...props} />;
    case "document":
      return <IconFileDescription {...props} />;
    case "file":
    default:
      return <IconFileText {...props} />;
  }
}

export function FileAttachmentCard({
  path,
  name,
  title,
  mimeType,
  size,
  kind,
  state,
  error,
  streaming = false,
}: FileAttachmentCardProps) {
  const cwd = useApp((s) => s.cwd);
  const relativePath = useMemo(() => normalizeRelativePath(path), [path]);
  const displayName = useMemo(() => {
    const provided = String(name || "").trim();
    if (provided) return provided;
    return basenameOf(relativePath) || relativePath || "File";
  }, [name, relativePath]);

  const classified = useMemo(
    () => classifyAttachmentFile(displayName || relativePath, mimeType),
    [displayName, relativePath, mimeType],
  );
  const propKind = normalizeKind(kind);
  const effectiveKind: AttachmentKind = classified.kind !== "file" ? classified.kind : propKind || classified.kind;
  const isAudio = effectiveKind === "audio" || classified.isAudio;
  const caption = String(title || "").trim();
  const showCaption = Boolean(caption && caption !== displayName);
  const meta = `${KIND_LABELS[effectiveKind]}${typeof size === "number" && Number.isFinite(size) ? ` · ${formatBytes(size)}` : ""}`;

  const [openError, setOpenError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);

  useEffect(() => {
    setOpenError(null);
  }, [cwd, relativePath, state]);

  useEffect(() => {
    if (!isAudio || state !== "done" || streaming) {
      setAudioUrl(null);
      setAudioError(null);
      return;
    }
    if (!relativePath) {
      setAudioUrl(null);
      setAudioError("Audio path is unavailable");
      return;
    }
    if (!cwd) {
      setAudioUrl(null);
      setAudioError("Workspace is unavailable");
      return;
    }
    const filesApi = typeof window !== "undefined" ? window.piDesktop?.files : undefined;
    if (!filesApi || typeof filesApi.readAudio !== "function") {
      setAudioUrl(null);
      setAudioError("Audio playback is unavailable");
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    setAudioUrl(null);
    setAudioError(null);

    void (async () => {
      try {
        const result = await filesApi.readAudio({ cwd, path: relativePath });
        if (cancelled) return;
        const bytes = decodeBase64ToBytes(result?.dataBase64 || "");
        const blobType = String(result?.mimeType || mimeType || "audio/mpeg");
        const blob = new Blob([bytes], { type: blobType });
        objectUrl = URL.createObjectURL(blob);
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
          return;
        }
        setAudioUrl(objectUrl);
      } catch (loadError) {
        if (cancelled) return;
        const message = loadError instanceof Error ? loadError.message : String(loadError || "Could not load audio");
        setAudioError(message || "Could not load audio");
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };
  }, [isAudio, state, streaming, cwd, relativePath, mimeType]);

  const canOpen = Boolean(relativePath) && (state === "done" || state === "error");
  const openFile = async () => {
    if (!relativePath || !cwd) {
      if (relativePath && !cwd) setOpenError("Workspace is unavailable");
      return;
    }
    const filesApi = typeof window !== "undefined" ? window.piDesktop?.files : undefined;
    if (!filesApi || typeof filesApi.open !== "function") {
      setOpenError("Opening files is unavailable");
      return;
    }
    try {
      setOpenError(null);
      await filesApi.open({ cwd, path: relativePath });
    } catch (openErr) {
      const message = openErr instanceof Error ? openErr.message : String(openErr || "Could not open file");
      setOpenError(message || "Could not open file");
    }
  };

  const errorMessage = String(error || "").trim() || "Could not attach this file.";

  if (state === "error") {
    return (
      <div
        className="md-file-card"
        data-file-kind={effectiveKind}
        data-file-state="error"
        data-file-path={relativePath}
        data-file-name={displayName}
      >
        <div className="md-file-card-error">
          <span className="md-file-icon" aria-hidden="true">
            <IconAlertTriangle size={20} stroke={1.7} />
          </span>
          <span className="md-file-body">
            <span className="md-file-name">{displayName}</span>
            {relativePath ? <span className="md-file-meta">{relativePath}</span> : null}
            <span className="md-file-error" role="alert">
              {errorMessage}
            </span>
          </span>
          {relativePath ? (
            <button
              type="button"
              className="md-file-open md-file-open-fallback"
              title={`Open ${displayName}`}
              aria-label={`Open file: ${displayName}`}
              onClick={() => void openFile()}
            >
              <span className="md-file-open-label">Open</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (state === "running") {
    return (
      <div
        className="md-file-card"
        data-file-kind={effectiveKind}
        data-file-state="running"
        data-file-path={relativePath}
        data-file-name={displayName}
      >
        <div className="md-file-card-pending" role="status">
          <span className="md-file-icon" aria-hidden="true">
            <Spinner size={16} />
          </span>
          <span className="md-file-body">
            <span className="md-file-name">{displayName}</span>
            <span className="md-file-meta">Attaching file…</span>
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      className="md-file-card"
      data-file-kind={effectiveKind}
      data-file-state="done"
      data-file-path={relativePath}
      data-file-name={displayName}
    >
      <button
        type="button"
        className="md-file-open"
        title={`Open ${displayName}`}
        aria-label={`Open file: ${displayName}`}
        disabled={!canOpen}
        onClick={() => void openFile()}
      >
        <span className="md-file-icon" aria-hidden="true">
          <KindIcon kind={effectiveKind} />
        </span>
        <span className="md-file-body">
          <span className="md-file-name">{displayName}</span>
          {showCaption ? <span className="md-file-caption">{caption}</span> : null}
          <span className="md-file-meta">{meta}</span>
        </span>
        <span className="md-file-open-label" aria-hidden="true">
          Open
        </span>
      </button>

      {isAudio && (
        <div className="md-audio">
          {audioError ? (
            <div className="md-audio-error" role="alert">
              <span className="md-audio-error-text">{audioError}</span>
              <button
                type="button"
                className="md-file-open md-file-open-fallback"
                title={`Open ${displayName}`}
                aria-label={`Open file: ${displayName}`}
                onClick={() => void openFile()}
              >
                <span className="md-file-open-label">Open externally</span>
              </button>
            </div>
          ) : audioUrl ? (
            <audio
              className="md-audio-player"
              controls
              preload="metadata"
              src={audioUrl}
              onError={() => setAudioError("Could not play this audio file.")}
            />
          ) : (
            <div className="md-audio-loading" role="status">
              {streaming ? "Audio will load when the response finishes…" : "Loading audio…"}
            </div>
          )}
        </div>
      )}

      {openError ? (
        <div className="md-file-error" role="alert">
          {openError}
        </div>
      ) : null}
    </div>
  );
}
