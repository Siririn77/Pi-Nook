import React, { useEffect, useRef, useState } from "react";
import {
  IconBolt,
  IconCheckbox,
  IconCode,
  IconLink,
  IconNote,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { isComposingEvent } from "../lib/keyboard";
import type { InboxKind } from "../types";

const KINDS: Array<{ id: InboxKind; labelKey: string; icon: React.ReactNode }> = [
  { id: "note", labelKey: "quickCapture.kind.note", icon: <IconNote size={14} /> },
  { id: "task", labelKey: "quickCapture.kind.task", icon: <IconCheckbox size={14} /> },
  { id: "link", labelKey: "quickCapture.kind.link", icon: <IconLink size={14} /> },
  { id: "idea", labelKey: "quickCapture.kind.idea", icon: <IconBolt size={14} /> },
  { id: "snippet", labelKey: "quickCapture.kind.snippet", icon: <IconCode size={14} /> },
];

function isInboxKind(value: unknown): value is InboxKind {
  return value === "note" || value === "task" || value === "link" || value === "idea" || value === "snippet";
}

export function looksLikeUrl(value: string): boolean {
  const trimmed = String(value || "").trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return /^(?:https?:\/\/|www\.)\S+$/i.test(trimmed);
}

function parseTags(input: string): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of String(input || "").split(/[,\n;]+/)) {
    const tag = raw.replace(/^#+/, "").replace(/\s+/g, " ").trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

export function QuickCapture() {
  const { t } = useI18n();
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const cwd = useApp((s) => s.cwd);
  const payload = modal?.kind === "quickCapture" ? modal.payload || {} : {};
  const initialText = typeof payload.text === "string" ? payload.text : "";
  const initialKind = isInboxKind(payload.kind) ? payload.kind : undefined;

  const [text, setText] = useState(initialText);
  const [kind, setKind] = useState<InboxKind>(initialKind || (looksLikeUrl(initialText) ? "link" : "note"));
  const [kindTouched, setKindTouched] = useState(Boolean(initialKind));
  const [title, setTitle] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const cardRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
    const el = textareaRef.current;
    if (el) {
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 88), 220)}px`;
  }, [text]);

  const effectiveKind: InboxKind = kindTouched ? kind : looksLikeUrl(text) ? "link" : kind === "link" ? "note" : kind;

  const handleTextChange = (value: string) => {
    setText(value);
    setError("");
    if (!kindTouched) {
      setKind(looksLikeUrl(value) ? "link" : "note");
    }
  };

  const pickKind = (next: InboxKind) => {
    setKind(next);
    setKindTouched(true);
    setError("");
  };

  const close = () => setModal(null);

  const save = async () => {
    if (saving) return;
    const trimmed = text.trim();
    if (!trimmed) {
      setError(t("quickCapture.emptyError"));
      textareaRef.current?.focus();
      return;
    }
    const tags = parseTags(tagsInput);
    if (tags.length > 12) {
      setError(t("quickCapture.tooManyTags"));
      return;
    }
    const kindToSave: InboxKind = kindTouched ? kind : looksLikeUrl(trimmed) ? "link" : kind === "link" ? "note" : kind;
    const titleValue = title.replace(/\s+/g, " ").trim();
    setSaving(true);
    setError("");
    const item = await useApp.getState().addInboxItem({
      kind: kindToSave,
      text: trimmed,
      ...(titleValue ? { title: titleValue } : {}),
      ...(tags.length ? { tags } : {}),
      source: "quick-capture",
      ...(activeSessionPath ? { sessionPath: activeSessionPath } : {}),
      ...(cwd ? { workspace: cwd } : {}),
    });
    if (!item) {
      setSaving(false);
      setError(t("quickCapture.saveFailed"));
      return;
    }
    const app = useApp.getState();
    app.setModal(null);
    app.pushToast(t("quickCapture.saved"), "info", {
      action: {
        label: t("quickCapture.openInbox"),
        onClick: () => useApp.getState().setModal({ kind: "inbox" }),
      },
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (isComposingEvent(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      void save();
      return;
    }
    if (event.key === "Tab") {
      const card = cardRef.current;
      if (!card) return;
      const nodes = Array.from(
        card.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'),
      ).filter((el) => el.getClientRects().length > 0 && el.tabIndex >= 0);
      if (!nodes.length) {
        event.preventDefault();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!card.contains(active) || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!card.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const isLink = effectiveKind === "link" || (effectiveKind === "note" && looksLikeUrl(text));

  return (
    <div className="quick-capture-overlay modal-overlay" onClick={close}>
      <div
        ref={cardRef}
        className="quick-capture-hud"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-capture-title"
        data-kind={effectiveKind}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="quick-capture-head">
          <div className="quick-capture-head-main">
            <span className="quick-capture-badge" aria-hidden="true">
              <IconBolt size={15} />
            </span>
            <div>
              <div className="quick-capture-title" id="quick-capture-title">
                {t("quickCapture.title")}
              </div>
              <div className="quick-capture-subtitle">{t("quickCapture.subtitle")}</div>
            </div>
          </div>
          <button type="button" className="quick-capture-close icon-btn" onClick={close} aria-label={t("quickCapture.close")} title={t("quickCapture.close")}>
            <IconX size={16} />
          </button>
        </div>

        <div className="quick-capture-body">
          <textarea
            ref={textareaRef}
            className="quick-capture-textarea"
            value={text}
            onChange={(event) => handleTextChange(event.target.value)}
            placeholder={t("quickCapture.placeholder")}
            aria-label={t("quickCapture.inputAria")}
            dir={isLink ? "ltr" : "auto"}
            rows={3}
            spellCheck={false}
          />

          <div className="quick-capture-kinds" role="group" aria-label={t("quickCapture.kindLabel")}>
            {KINDS.map((entry) => {
              const active = effectiveKind === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`quick-capture-kind ${active ? "is-active" : ""}`}
                  data-kind={entry.id}
                  aria-pressed={active}
                  onClick={() => pickKind(entry.id)}
                >
                  {entry.icon}
                  <span>{t(entry.labelKey)}</span>
                </button>
              );
            })}
          </div>

          <div className="quick-capture-fields">
            <label className="quick-capture-field">
              <span className="quick-capture-field-label">{t("quickCapture.titleLabel")}</span>
              <input
                className="quick-capture-input quick-capture-title-input"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={t("quickCapture.titlePlaceholder")}
                aria-label={t("quickCapture.titleLabel")}
                dir="auto"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="quick-capture-field">
              <span className="quick-capture-field-label">{t("quickCapture.tagsLabel")}</span>
              <input
                className="quick-capture-input quick-capture-tags-input"
                value={tagsInput}
                onChange={(event) => setTagsInput(event.target.value)}
                placeholder={t("quickCapture.tagsPlaceholder")}
                aria-label={t("quickCapture.tagsLabel")}
                dir="auto"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>

          {error && (
            <div className="quick-capture-error" role="alert">
              {error}
            </div>
          )}
        </div>

        <div className="quick-capture-footer">
          <div className="quick-capture-hints" aria-hidden="true">
            <span className="quick-capture-hint">
              <kbd className="quick-capture-keycap">Ctrl/Cmd + Enter</kbd> {t("quickCapture.hintSave")}
            </span>
            <span className="quick-capture-hint">
              <kbd className="quick-capture-keycap">Esc</kbd> {t("quickCapture.hintCancel")}
            </span>
          </div>
          <div className="quick-capture-actions">
            <button type="button" className="quick-capture-cancel" onClick={close}>
              {t("quickCapture.cancel")}
            </button>
            <button type="button" className="quick-capture-save" onClick={() => void save()} disabled={saving}>
              {saving ? t("quickCapture.saving") : t("quickCapture.save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default QuickCapture;
