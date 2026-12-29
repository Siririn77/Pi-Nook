import React, { useEffect, useState } from "react";
import { IconX } from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { ExtensionDialog } from "../types";

export function ExtensionDialogHost() {
  const dialogs = useApp((s) => s.dialogs);
  const respondDialog = useApp((s) => s.respondDialog);
  const dialog = dialogs[0];
  const [value, setValue] = useState("");

  useEffect(() => {
    if (!dialog) return;
    if (dialog.method === "editor") setValue(dialog.prefill || "");
    else if (dialog.method === "input") setValue("");
    else setValue("");
  }, [dialog?.id]);

  if (!dialog) return null;

  const cancel = () => void respondDialog(dialog, { cancelled: true });
  const heading =
    dialog.method === "select"
      ? "Choose an option"
      : dialog.method === "input"
        ? "Input required"
        : dialog.method === "editor"
          ? "Edit text"
          : dialog.title;

  return (
    <div className="modal-overlay modal-overlay-top" onClick={cancel}>
      <div className="modal-card modal-medium extension-dialog" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{heading}</div>
            {dialog.method !== "confirm" && dialog.method !== "input" && dialog.title && (
              <div className="modal-subtitle">Pi extension</div>
            )}
          </div>
          <button className="icon-btn" onClick={cancel} aria-label="Cancel dialog">
            <IconX size={17} />
          </button>
        </div>

        {dialog.method === "confirm" && (
          <>
            <div className="modal-message pre-wrap">{dialog.message || dialog.title}</div>
            <div className="modal-actions">
              <button className="btn btn-ghost" onClick={cancel}>
                Cancel
              </button>
              <button className="btn btn-primary" autoFocus onClick={() => void respondDialog(dialog, { confirmed: true })}>
                Confirm
              </button>
            </div>
          </>
        )}

        {dialog.method === "select" && (
          <>
            {dialog.title && <div className="extension-question">{dialog.title}</div>}
            <div className="modal-scroll extension-options">
              {(dialog.options || []).map((option, idx) => (
                <button
                  key={idx}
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
                className="text-input"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="Or type your own answer…"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && value.trim()) {
                    e.preventDefault();
                    void respondDialog(dialog, { value: value.trim() });
                  }
                }}
              />
              <button
                className="btn btn-primary btn-small"
                disabled={!value.trim()}
                onClick={() => void respondDialog(dialog, { value: value.trim() })}
              >
                Send
              </button>
            </div>
          </>
        )}

        {dialog.method === "input" && (
          <>
            <div className="extension-question">{dialog.title}</div>
            <textarea
              className="text-area"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={dialog.placeholder || ""}
              rows={4}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void respondDialog(dialog, { value });
                }
              }}
            />
            <div className="modal-actions">
              <button className="btn btn-ghost" onClick={cancel}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => void respondDialog(dialog, { value })}>
                Submit
              </button>
            </div>
          </>
        )}

        {dialog.method === "editor" && (
          <>
            {dialog.title && <div className="extension-question">{dialog.title}</div>}
            <textarea
              className="text-area editor-area"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              rows={14}
            />
            <div className="modal-actions">
              <button className="btn btn-ghost" onClick={cancel}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => void respondDialog(dialog, { value })}>
                Save
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
