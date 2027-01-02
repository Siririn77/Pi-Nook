import React, { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "./dialog-focus";
import { useI18n } from "../lib/i18n";

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  returnFocusTo?: HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger = false,
  returnFocusTo = null,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const confirmText = confirmLabel || t("common.confirm");
  const cancelText = cancelLabel || t("common.cancel");
  const titleId = useId();
  const descId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useDialogFocus({
    containerRef: cardRef,
    onEscape: onCancel,
    initialFocusRef: cancelRef,
    restoreFocusTo: returnFocusTo,
  });

  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="modal-overlay" onClick={onCancel}>
      <div
        ref={cardRef}
        className="modal-card modal-small"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-title" id={titleId}>
          {title}
        </div>
        <div className="modal-message" id={descId}>
          {message}
        </div>
        <div className="modal-actions">
          <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={onCancel}>
            {cancelText}
          </button>
          <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={onConfirm}>
            {confirmText}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
