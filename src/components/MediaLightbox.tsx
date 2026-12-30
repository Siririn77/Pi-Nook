import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { IconX } from "@tabler/icons-react";

export function MediaLightbox({
  open,
  onClose,
  title,
  children,
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  className?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="media-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={title || "Media preview"}
      data-media-lightbox="1"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`media-lightbox-card ${className}`.trim()} onMouseDown={(event) => event.stopPropagation()}>
        <div className="media-lightbox-head">
          <span className="media-lightbox-title">{title || "Preview"}</span>
          <button type="button" className="media-lightbox-close" onClick={onClose} title="Close preview" aria-label="Close preview">
            <IconX size={16} />
          </button>
        </div>
        <div className="media-lightbox-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
