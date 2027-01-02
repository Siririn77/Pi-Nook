import React, { useEffect, useId, useRef } from "react";
import { IconArrowLeft, IconX } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { isComposingEvent } from "../lib/keyboard";
import {
  hasExternalModalDialog,
  isTopDialogLayer,
  queryFocusable,
  useDialogLayer,
} from "./dialog-focus";

export function ModalShell({
  title,
  subtitle,
  size = "medium",
  className,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  size?: "small" | "medium" | "large" | "xlarge" | "settings";
  className?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const { t } = useI18n();
  const cardRef = useRef<HTMLDivElement>(null);
  const layerTokenRef = useDialogLayer(true);
  const hasBack = useApp((s) => s.modalBack.length > 0);
  const backModal = useApp((s) => s.backModal);

  useEffect(() => {
    const card = cardRef.current;
    if (!card || card.contains(document.activeElement)) return;
    if (hasExternalModalDialog(card)) return;
    const first = queryFocusable(card)[0];
    (first || card).focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      const card = cardRef.current;
      if (!card) return;
      // A nested/top-layer dialog (inline alertdialog, body portal, extension dialog,
      // permission prompt, lightbox) owns Tab/Escape while it is open.
      if (!isTopDialogLayer(layerTokenRef.current) || hasExternalModalDialog(card)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const nodes = queryFocusable(card);
      if (!nodes.length) {
        e.preventDefault();
        card.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!card.contains(active) || active === first || active === card) {
          e.preventDefault();
          last.focus();
        }
      } else if (!card.contains(active) || active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        ref={cardRef}
        className={`modal-card modal-${size} ${className || ""}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-head-main">
            {hasBack && (
              <button type="button" className="icon-btn modal-back-btn" onClick={backModal} aria-label={t("modal.back")} title={t("modal.back")}>
                <IconArrowLeft size={16} className="rtl-flip" />
              </button>
            )}
            <div>
              <div className="modal-title" id={titleId}>{title}</div>
              {subtitle && <div className="modal-subtitle">{subtitle}</div>}
            </div>
          </div>
          <button className="icon-btn modal-close" onClick={onClose} aria-label={t("modal.close")}>
            <IconX size={17} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
