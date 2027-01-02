import React from "react";
import { IconAlertCircle, IconAlertTriangle, IconInfoCircle, IconX } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";

export function Toasts() {
  const { t } = useI18n();
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  return (
    <div className="toasts">
      {toasts.map((toast) => {
        const isError = toast.type === "error";
        return (
          <div
            key={toast.id}
            className={`toast toast-${toast.type}`}
            role={isError ? "alert" : "status"}
            aria-atomic="true"
          >
            <span className="toast-icon" aria-hidden="true">
              {isError ? (
                <IconAlertCircle size={16} aria-hidden="true" />
              ) : toast.type === "warning" ? (
                <IconAlertTriangle size={16} aria-hidden="true" />
              ) : (
                <IconInfoCircle size={16} aria-hidden="true" />
              )}
            </span>
            <span className="toast-text">{toast.message}</span>
            {toast.action ? (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  toast.action?.onClick();
                  dismiss(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
            <button type="button" className="toast-close" onClick={() => dismiss(toast.id)} aria-label={t("toast.dismiss")}>
              <IconX size={13} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
