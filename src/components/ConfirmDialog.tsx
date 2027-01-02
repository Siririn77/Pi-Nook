import React, { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "./dialog-focus";
import { useI18n } from "../lib/i18n";

export interface ConfirmDialogProps {
  title: React.ReactNode;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Disables both actions, sets aria-busy and blocks Escape/overlay cancel while work is in flight. */
  busy?: boolean;
  confirmDisabled?: boolean;
  cancelDisabled?: boolean;
  returnFocusTo?: HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
  className?: string;
  dialogClassName?: string;
  overlayClassName?: string;
  titleClassName?: string;
  messageClassName?: string;
  actionsClassName?: string;
  cancelClassName?: string;
  confirmClassName?: string;
  children?: React.ReactNode;
  [dataAttr: `data-${string}`]: string | undefined;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger = false,
  busy = false,
  confirmDisabled = false,
  cancelDisabled = false,
  returnFocusTo = null,
  onConfirm,
  onCancel,
  className = "",
  dialogClassName = "",
  overlayClassName = "",
  titleClassName = "",
  messageClassName = "",
  actionsClassName = "",
  cancelClassName = "",
  confirmClassName = "",
  children,
  ...rest
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const confirmText = confirmLabel || t("common.confirm");
  const cancelText = cancelLabel || t("common.cancel");
  const titleId = useId();
  const descId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelBlocked = Boolean(busy || cancelDisabled);
  const confirmBlocked = Boolean(busy || confirmDisabled);
  const requestCancel = () => {
    if (cancelBlocked) return;
    onCancel();
  };

  useDialogFocus({
    containerRef: cardRef,
    onEscape: requestCancel,
    initialFocusRef: cancelRef,
    restoreFocusTo: returnFocusTo,
  });

  if (typeof document === "undefined") return null;

  const dataAttributes: Record<string, string> = {};
  for (const [key, entry] of Object.entries(rest)) {
    if (key.startsWith("data-") && typeof entry === "string") dataAttributes[key] = entry;
  }
  const cardClassName = ["modal-card modal-small", className, dialogClassName].filter(Boolean).join(" ");
  const overlayClass = ["modal-overlay", overlayClassName].filter(Boolean).join(" ");
  const titleClass = ["modal-title", titleClassName].filter(Boolean).join(" ");
  const messageClass = ["modal-message", messageClassName].filter(Boolean).join(" ");
  const actionsClass = ["modal-actions", actionsClassName].filter(Boolean).join(" ");
  const cancelClass = ["btn btn-ghost", cancelClassName].filter(Boolean).join(" ");
  const confirmClass = ["btn", danger ? "btn-danger" : "btn-primary", confirmClassName].filter(Boolean).join(" ");

  return createPortal(
    <div className={overlayClass} onClick={requestCancel}>
      <div
        ref={cardRef}
        className={cardClassName}
        role="alertdialog"
        aria-modal="true"
        aria-busy={busy ? "true" : undefined}
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        {...dataAttributes}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={titleClass} id={titleId}>
          {title}
        </div>
        <div className={messageClass} id={descId}>
          {message}
        </div>
        {children}
        <div className={actionsClass}>
          <button ref={cancelRef} type="button" className={cancelClass} onClick={requestCancel} disabled={cancelBlocked}>
            {cancelText}
          </button>
          <button
            type="button"
            className={confirmClass}
            onClick={() => {
              if (confirmBlocked) return;
              onConfirm();
            }}
            disabled={confirmBlocked}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
