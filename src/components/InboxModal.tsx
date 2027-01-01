import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArchive,
  IconArchiveOff,
  IconArrowRight,
  IconBolt,
  IconCheck,
  IconCheckbox,
  IconCode,
  IconCopy,
  IconInbox,
  IconLink,
  IconMessage2,
  IconNote,
  IconPencil,
  IconPlus,
  IconSearch,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { formatTime } from "../lib/format";
import type { InboxItem, InboxKind } from "../types";

const FILTERS: Array<{ id: InboxKind | "all"; labelKey: string; icon: React.ReactNode }> = [
  { id: "all", labelKey: "inbox.filter.all", icon: <IconInbox size={14} /> },
  { id: "note", labelKey: "inbox.filter.note", icon: <IconNote size={14} /> },
  { id: "task", labelKey: "inbox.filter.task", icon: <IconCheckbox size={14} /> },
  { id: "link", labelKey: "inbox.filter.link", icon: <IconLink size={14} /> },
  { id: "idea", labelKey: "inbox.filter.idea", icon: <IconBolt size={14} /> },
  { id: "snippet", labelKey: "inbox.filter.snippet", icon: <IconCode size={14} /> },
];

function kindIcon(kind: InboxKind): React.ReactNode {
  switch (kind) {
    case "task":
      return <IconCheckbox size={15} />;
    case "link":
      return <IconLink size={15} />;
    case "idea":
      return <IconBolt size={15} />;
    case "snippet":
      return <IconCode size={15} />;
    default:
      return <IconNote size={15} />;
  }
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

function matchesQuery(item: InboxItem, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = `${item.title || ""}\n${item.text}\n${item.tags.join(" ")}\n${item.kind}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function InboxModal() {
  const { t } = useI18n();
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const inbox = useApp((s) => s.inbox);
  const counts = useApp((s) => s.inboxCounts);
  const inboxLoading = useApp((s) => s.inboxLoading);
  const loadInbox = useApp((s) => s.loadInbox);
  const updateInboxItem = useApp((s) => s.updateInboxItem);
  const toggleInboxItem = useApp((s) => s.toggleInboxItem);
  const archiveInboxItem = useApp((s) => s.archiveInboxItem);
  const deleteInboxItem = useApp((s) => s.deleteInboxItem);
  const clearArchivedInbox = useApp((s) => s.clearArchivedInbox);

  const payload = modal?.kind === "inbox" ? modal.payload || {} : {};
  const highlightId = typeof payload.itemId === "string" ? payload.itemId : "";

  const [filter, setFilter] = useState<InboxKind | "all">("all");
  const [showArchived, setShowArchived] = useState(false);
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editError, setEditError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  useEffect(() => {
    if (!highlightId) return;
    const timer = window.setTimeout(() => {
      const node = listRef.current?.querySelector<HTMLElement>(`.inbox-item[data-id="${CSS.escape(highlightId)}"]`);
      node?.scrollIntoView({ block: "nearest" });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [highlightId, inbox.length]);

  const visible = useMemo(() => {
    return inbox
      .filter((item) => {
        if (!showArchived && item.archived) return false;
        if (filter !== "all" && item.kind !== filter) return false;
        return matchesQuery(item, query);
      })
      .slice()
      .sort((a, b) => {
        const created = Date.parse(b.createdAt) - Date.parse(a.createdAt);
        if (created !== 0) return created;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
  }, [inbox, showArchived, filter, query]);

  const startEdit = (item: InboxItem) => {
    setEditingId(item.id);
    setEditText(item.text);
    setEditTitle(item.title || "");
    setEditTags((item.tags || []).join(", "));
    setEditError("");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditError("");
  };

  const saveEdit = async (item: InboxItem) => {
    const text = editText.trim();
    if (!text) {
      setEditError(t("quickCapture.emptyError"));
      return;
    }
    const tags = parseTags(editTags);
    if (tags.length > 12) {
      setEditError(t("quickCapture.tooManyTags"));
      return;
    }
    const title = editTitle.replace(/\s+/g, " ").trim();
    setEditError("");
    const updated = await updateInboxItem(item.id, {
      text,
      title: title || null,
      tags,
    });
    if (!updated) {
      setEditError(t("inbox.saveFailed"));
      return;
    }
    setEditingId(null);
  };

  const insertIntoComposer = (item: InboxItem) => {
    setModal(null);
    window.setTimeout(() => useApp.getState().setComposerPatch(item.text), 0);
  };

  const startChat = async (item: InboxItem) => {
    setModal(null);
    const app = useApp.getState();
    await app.newChat(app.cwd);
    useApp.getState().setComposerPatch(item.text);
  };

  const copyItem = async (item: InboxItem) => {
    try {
      await navigator.clipboard.writeText(item.text);
      useApp.getState().pushToast(t("inbox.copied"), "info");
    } catch {
      useApp.getState().pushToast(t("inbox.copyFailed"), "warning");
    }
  };

  const removeItem = async (item: InboxItem) => {
    if (editingId === item.id) setEditingId(null);
    await deleteInboxItem(item.id);
  };

  const clearArchived = async () => {
    const removed = await clearArchivedInbox();
    if (removed > 0) useApp.getState().pushToast(t("inbox.clearedArchived", { count: removed }), "info");
  };

  const hasAnyItems = inbox.length > 0;
  const subtitle = hasAnyItems
    ? `${t("inbox.statOpen", { count: counts.open })} · ${t("inbox.statDone", { count: counts.done })} · ${t("inbox.statArchived", { count: counts.archived })}`
    : t("inbox.subtitle");

  return (
    <ModalShell title={t("inbox.title")} subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="inbox-modal">
        <div className="inbox-toolbar">
          <div className="inbox-search">
            <IconSearch size={15} className="inbox-search-icon" aria-hidden="true" />
            <input
              className="inbox-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("inbox.searchPlaceholder")}
              aria-label={t("inbox.searchAria")}
              spellCheck={false}
              autoComplete="off"
            />
            {query && (
              <button type="button" className="inbox-search-clear" onClick={() => setQuery("")} aria-label={t("inbox.clearSearch")}>
                <IconX size={13} />
              </button>
            )}
          </div>
          <div className="inbox-filters" role="group" aria-label={t("inbox.filterAria")}>
            {FILTERS.map((entry) => {
              const active = filter === entry.id;
              const count = entry.id === "all" ? counts.active : counts.byKind[entry.id] || 0;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`inbox-filter ${active ? "is-active" : ""}`}
                  data-kind={entry.id}
                  aria-pressed={active}
                  onClick={() => setFilter(entry.id)}
                >
                  {entry.icon}
                  <span>{t(entry.labelKey)}</span>
                  <span className="inbox-filter-count">{count}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className={`inbox-archived-toggle ${showArchived ? "is-active" : ""}`}
            role="switch"
            aria-checked={showArchived}
            onClick={() => setShowArchived((value) => !value)}
          >
            <IconArchive size={14} />
            <span>{t("inbox.archivedToggle")}</span>
            {counts.archived > 0 && <span className="inbox-archived-count">{counts.archived}</span>}
          </button>
        </div>

        <div className="inbox-stats" aria-label={t("inbox.statsAria")}>
          <span className="inbox-stat" data-stat="open">{t("inbox.statOpen", { count: counts.open })}</span>
          <span className="inbox-stat" data-stat="done">{t("inbox.statDone", { count: counts.done })}</span>
          <span className="inbox-stat" data-stat="archived">{t("inbox.statArchived", { count: counts.archived })}</span>
          <span className="inbox-stat" data-stat="total">{t("inbox.statTotal", { count: counts.total })}</span>
        </div>

        <div className="inbox-list modal-scroll" ref={listRef} role="list" aria-label={t("inbox.listAria")}>
          {inboxLoading && !hasAnyItems && <div className="inbox-empty">{t("inbox.loading")}</div>}
          {!inboxLoading && !hasAnyItems && (
            <div className="inbox-empty">
              <span className="inbox-empty-icon" aria-hidden="true">
                <IconInbox size={26} />
              </span>
              <div className="inbox-empty-title">{t("inbox.empty")}</div>
              <div className="inbox-empty-hint">{t("inbox.emptyHint")}</div>
              <button type="button" className="inbox-empty-capture" onClick={() => setModal({ kind: "quickCapture" })}>
                <IconPlus size={14} /> {t("spotlight.action.quickCapture")}
              </button>
            </div>
          )}
          {!inboxLoading && hasAnyItems && visible.length === 0 && (
            <div className="inbox-empty">
              <div className="inbox-empty-title">{t("inbox.noResults")}</div>
              <div className="inbox-empty-hint">{t("inbox.noResultsHint")}</div>
            </div>
          )}
          {visible.map((item) => {
            const editing = editingId === item.id;
            const kindLabel = t(`quickCapture.kind.${item.kind}`);
            return (
              <div
                key={item.id}
                className={`inbox-item ${item.done ? "is-done" : ""} ${item.archived ? "is-archived" : ""} ${highlightId === item.id ? "is-highlighted" : ""}`}
                data-id={item.id}
                data-kind={item.kind}
                data-archived={item.archived ? "true" : "false"}
                data-done={item.done ? "true" : "false"}
                role="listitem"
              >
                <span className={`inbox-item-icon inbox-kind-${item.kind}`} aria-hidden="true">
                  {kindIcon(item.kind)}
                </span>
                <div className="inbox-item-body">
                  {editing ? (
                    <div className="inbox-item-edit">
                      <input
                        className="inbox-edit-input inbox-edit-title"
                        value={editTitle}
                        onChange={(event) => setEditTitle(event.target.value)}
                        placeholder={t("inbox.editTitlePlaceholder")}
                        aria-label={t("inbox.editTitleAria")}
                        dir="auto"
                        autoComplete="off"
                      />
                      <textarea
                        className="inbox-edit-textarea inbox-edit-text"
                        value={editText}
                        onChange={(event) => setEditText(event.target.value)}
                        placeholder={t("inbox.editPlaceholder")}
                        aria-label={t("inbox.editAria")}
                        dir="auto"
                        rows={3}
                      />
                      <input
                        className="inbox-edit-input inbox-edit-tags"
                        value={editTags}
                        onChange={(event) => setEditTags(event.target.value)}
                        placeholder={t("inbox.editTagsPlaceholder")}
                        aria-label={t("inbox.editTagsAria")}
                        dir="auto"
                        autoComplete="off"
                      />
                      {editError && (
                        <div className="inbox-edit-error" role="alert">
                          {editError}
                        </div>
                      )}
                      <div className="inbox-edit-actions">
                        <button type="button" className="inbox-edit-save" onClick={() => void saveEdit(item)}>
                          <IconCheck size={13} /> {t("inbox.action.save")}
                        </button>
                        <button type="button" className="inbox-edit-cancel" onClick={cancelEdit}>
                          <IconX size={13} /> {t("inbox.action.cancel")}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {item.title && <div className="inbox-item-title">{item.title}</div>}
                      <div className="inbox-item-text" dir={item.kind === "link" ? "ltr" : undefined}>
                        {item.text}
                      </div>
                      {item.tags.length > 0 && (
                        <div className="inbox-item-tags">
                          {item.tags.map((tag) => (
                            <span key={tag} className="inbox-item-tag">
                              #{tag}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="inbox-item-meta">
                        <span className="inbox-item-kind">{kindLabel}</span>
                        <span className="inbox-item-time" title={item.updatedAt}>
                          {formatTime(item.createdAt)}
                        </span>
                        {item.done && <span className="inbox-item-pill inbox-pill-done">{t("inbox.badgeDone")}</span>}
                        {item.archived && <span className="inbox-item-pill inbox-pill-archived">{t("inbox.badgeArchived")}</span>}
                      </div>
                    </>
                  )}
                </div>
                {!editing && (
                  <div className="inbox-item-actions">
                    {item.kind === "task" && (
                      <button
                        type="button"
                        className={`inbox-item-action inbox-toggle-done ${item.done ? "is-active" : ""}`}
                        onClick={() => void toggleInboxItem(item.id)}
                        aria-label={item.done ? t("inbox.action.undone") : t("inbox.action.done")}
                        aria-pressed={item.done}
                        title={item.done ? t("inbox.action.undone") : t("inbox.action.done")}
                      >
                        <IconCheck size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="inbox-item-action inbox-item-insert"
                      onClick={() => insertIntoComposer(item)}
                      aria-label={t("inbox.action.insert")}
                      title={t("inbox.action.insert")}
                    >
                      <IconArrowRight size={14} />
                    </button>
                    <button
                      type="button"
                      className="inbox-item-action inbox-item-chat"
                      onClick={() => void startChat(item)}
                      aria-label={t("inbox.action.chat")}
                      title={t("inbox.action.chat")}
                    >
                      <IconMessage2 size={14} />
                    </button>
                    <button
                      type="button"
                      className="inbox-item-action inbox-item-copy"
                      onClick={() => void copyItem(item)}
                      aria-label={t("inbox.action.copy")}
                      title={t("inbox.action.copy")}
                    >
                      <IconCopy size={14} />
                    </button>
                    <button
                      type="button"
                      className="inbox-item-action inbox-item-edit-btn"
                      onClick={() => startEdit(item)}
                      aria-label={t("inbox.action.edit")}
                      title={t("inbox.action.edit")}
                    >
                      <IconPencil size={14} />
                    </button>
                    <button
                      type="button"
                      className="inbox-item-action inbox-item-archive"
                      onClick={() => void archiveInboxItem(item.id, !item.archived)}
                      aria-label={item.archived ? t("inbox.action.unarchive") : t("inbox.action.archive")}
                      title={item.archived ? t("inbox.action.unarchive") : t("inbox.action.archive")}
                    >
                      {item.archived ? <IconArchiveOff size={14} /> : <IconArchive size={14} />}
                    </button>
                    <button
                      type="button"
                      className="inbox-item-action inbox-item-delete"
                      onClick={() => void removeItem(item)}
                      aria-label={t("inbox.action.delete")}
                      title={t("inbox.action.delete")}
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="inbox-footer">
          <div className="inbox-footer-hint">
            <kbd className="inbox-keycap">Ctrl/Cmd + Shift + Space</kbd> {t("quickCapture.title")}
          </div>
          <div className="inbox-footer-actions">
            <button type="button" className="inbox-footer-capture" onClick={() => setModal({ kind: "quickCapture" })}>
              <IconPlus size={14} /> {t("quickCapture.title")}
            </button>
            <button
              type="button"
              className="inbox-clear-archived"
              onClick={() => void clearArchived()}
              disabled={counts.archived === 0}
              title={t("inbox.clearArchived")}
            >
              <IconTrash size={14} /> {t("inbox.clearArchived")}
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

export default InboxModal;
