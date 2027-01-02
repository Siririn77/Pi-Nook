import React, { useEffect, useId, useRef, useState } from "react";
import { IconX } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { isComposingEvent } from "../lib/keyboard";
import type { ExtensionDialog } from "../types";
import { useDialogFocus } from "./dialog-focus";

export function ExtensionDialogHost() {
  const { t } = useI18n();
  const dialogs = useApp((s) => s.dialogs);
  const respondDialog = useApp((s) => s.respondDialog);
  const dialog = dialogs[0];
  const [value, setValue] = useState("");
  const cardRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const messageId = useId();
  const questionId = useId();

  useEffect(() => {
    if (!dialog) return;
    if (dialog.method === "editor") setValue(dialog.prefill || "");
    else if (dialog.method === "input") setValue("");
    else setValue("");
  }, [dialog?.id]);

  useDialogFocus({
    active: Boolean(dialog),
    containerRef: cardRef,
    focusKey: dialog?.id,
    onEscape: () => {
      if (dialog) void respondDialog(dialog, { cancelled: true });
    },
    initialFocusSelector:
      dialog?.method === "confirm"
        ? ".extension-confirm-cancel"
        : dialog?.method === "select"
          ? ".extension-option, .extension-custom-input"
          : "textarea",
  });

  if (!dialog) return null;

  const cancel = () => void respondDialog(dialog, { cancelled: true });
  const heading =
    dialog.method === "select"
      ? t("extension.chooseOption")
      : dialog.method === "input"
        ? t("extension.inputRequired")
        : dialog.method === "editor"
          ? t("extension.editText")
          : dialog.title || t("common.confirm");
  const describedBy =
    dialog.method === "confirm"
      ? messageId
      : dialog.title && (dialog.method === "select" || dialog.method === "input" || dialog.method === "editor")
        ? questionId
        : undefined;

  return (
    <div className="modal-overlay modal-overlay-top" onClick={cancel}>
      <div
        ref={cardRef}
        className="modal-card modal-medium extension-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={describedBy}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <div className="modal-title" id={headingId}>
              {heading}
            </div>
            {dialog.method !== "confirm" && dialog.method !== "input" && dialog.title && (
              <div className="modal-subtitle">{t("extension.piExtension")}</div>
            )}
          </div>
          <button type="button" className="icon-btn" onClick={cancel} aria-label={t("extension.cancelDialog")}>
            <IconX size={17} aria-hidden="true" />
          </button>
        </div>

        {dialog.method === "confirm" && (
          <>
            <div className="modal-message pre-wrap" id={messageId}>
              {dialog.message || dialog.title}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost extension-confirm-cancel" onClick={cancel}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void respondDialog(dialog, { confirmed: true })}
              >
                {t("common.confirm")}
              </button>
            </div>
          </>
        )}

        {dialog.method === "select" && (
          <>
            {dialog.title && (
              <div className="extension-question" id={questionId}>
                {dialog.title}
              </div>
            )}
            <div className="modal-scroll extension-options" role="group" aria-label={t("extension.options")}>
              {(dialog.options || []).map((option, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="extension-option"
                  onClick={() => void respondDialog(dialog, { value: option })}
                >
                  <span className="extension-option-index">{idx + 1}</span>
                  <span className="extension-option-text">{option}</span>
                </button>
              ))}
            </div>
            <div className="extension-custom">
              <input
                className="text-input extension-custom-input"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={t("extension.customAnswerPlaceholder")}
                aria-label={t("extension.customAnswer")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isComposingEvent(e) && value.trim()) {
                    e.preventDefault();
                    void respondDialog(dialog, { value: value.trim() });
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-primary btn-small"
                disabled={!value.trim()}
                onClick={() => void respondDialog(dialog, { value: value.trim() })}
              >
                {t("composer.send")}
              </button>
            </div>
          </>
        )}

        {dialog.method === "input" && (
          <>
            <div className="extension-question" id={questionId}>
              {dialog.title}
            </div>
            <textarea
              className="text-area"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={dialog.placeholder || ""}
              aria-label={dialog.title || t("extension.inputAriaFallback")}
              rows={4}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !isComposingEvent(e)) {
                  e.preventDefault();
                  void respondDialog(dialog, { value });
                }
              }}
            />
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={cancel}>
                {t("common.cancel")}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void respondDialog(dialog, { value })}>
                {t("extension.submit")}
              </button>
            </div>
          </>
        )}

        {dialog.method === "editor" && (
          <>
            {dialog.title && (
              <div className="extension-question" id={questionId}>
                {dialog.title}
              </div>
            )}
            <textarea
              className="text-area editor-area"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-label={dialog.title || t("extension.editorContent")}
              rows={14}
            />
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={cancel}>
                {t("common.cancel")}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void respondDialog(dialog, { value })}>
                {t("common.save")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
