import React, { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { IconX } from "@tabler/icons-react";
import { useDialogFocus } from "./dialog-focus";
import { useI18n } from "../lib/i18n";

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
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useDialogFocus({
    active: open,
    containerRef: dialogRef,
    onEscape: onClose,
    initialFocusRef: closeRef,
  });

  if (!open) return null;
  return createPortal(
    <div
      ref={dialogRef}
      className="media-lightbox"
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
      aria-label={title ? undefined : t("mediaLightbox.aria")}
      tabIndex={-1}
      data-media-lightbox="1"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`media-lightbox-card ${className}`.trim()} onMouseDown={(event) => event.stopPropagation()}>
        <div className="media-lightbox-head">
          <span className="media-lightbox-title" id={titleId}>
            {title || t("mediaLightbox.preview")}
          </span>
          <button
            ref={closeRef}
            type="button"
            className="media-lightbox-close"
            onClick={onClose}
            title={t("mediaLightbox.close")}
            aria-label={t("mediaLightbox.close")}
          >
            <IconX size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="media-lightbox-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
