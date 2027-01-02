import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IconPlus,
  IconSearch,
  IconFolder,
  IconFolderOpen,
  IconSettings,
  IconBrain,
  IconDots,
  IconPencil,
  IconGitBranch,
  IconDownload,
  IconTrash,
  IconMessage2,
  IconX,
  IconChevronDown,
  IconChevronRight,
  IconCommand,
  IconInbox,
  IconPin,
  IconBook2,
  IconPlug,
  IconServer,
  IconStethoscope,
  IconClock,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { basenameOf, formatNumber, formatTime, homeShorten } from "../lib/format";
import type { SessionInfo } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { ProfileSwitcher } from "./ProfileSwitcher";
import { useDialogFocus } from "./dialog-focus";
import { isComposingEvent } from "../lib/keyboard";

const PINNED_KEY = "pi-nook-pinned-sessions-v1";

function loadPinned(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function Sidebar() {
  const { t, tp } = useI18n();
  const sessions = useApp((s) => s.sessions);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const cwd = useApp((s) => s.cwd);
  const search = useApp((s) => s.sidebarSearch);
  const setSearch = useApp((s) => s.setSidebarSearch);
  const openSession = useApp((s) => s.openSession);
  const newChat = useApp((s) => s.newChat);
  const chooseWorkspace = useApp((s) => s.chooseWorkspace);
  const deleteSession = useApp((s) => s.deleteSession);
  const cloneSession = useApp((s) => s.cloneSession);
  const exportSessionHtml = useApp((s) => s.exportSessionHtml);
  const setModal = useApp((s) => s.setModal);
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const workingSessions = useApp((s) => s.workingSessions);
  const appInfo = useApp((s) => s.appInfo);
  const prefs = useApp((s) => s.prefs);
  const importPiSessions = useApp((s) => s.importPiSessions);
  const inboxOpen = useApp((s) => s.inboxCounts.open);
  const [importingSessions, setImportingSessions] = useState(false);

  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState(false);
  const [workspaceScope, setWorkspaceScope] = useState<string | null>(null);
  const [workspaceOpen, setWorkspaceOpen] = useState<Record<string, boolean>>({});
  const [pendingDelete, setPendingDelete] = useState<SessionInfo | null>(null);
  const [renaming, setRenaming] = useState<{ session: SessionInfo; value: string } | null>(null);
  const [pinned, setPinned] = useState<string[]>(() => loadPinned());
  const pinnedSet = useMemo(() => new Set(pinned), [pinned]);
  const workingSet = useMemo(() => new Set(workingSessions), [workingSessions]);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);
  const sessionMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const workspaceMenuRef = useRef<HTMLDivElement | null>(null);
  const workspaceTriggerRef = useRef<HTMLButtonElement | null>(null);
  const renameReturnRef = useRef<HTMLElement | null>(null);
  const deleteReturnRef = useRef<HTMLElement | null>(null);
  const renameCardRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const sessionMenuReactId = useId();
  const workspaceMenuReactId = useId();
  const renameTitleId = useId();
  const sessionMenuId = `session-menu-${sessionMenuReactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const workspaceMenuId = `workspace-menu-${workspaceMenuReactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const togglePinned = (path: string) => {
    setPinned((prev) => {
      const next = prev.includes(path) ? prev.filter((item) => item !== path) : [...prev, path];
      try {
        localStorage.setItem(PINNED_KEY, JSON.stringify(next));
      } catch {
        // localStorage may be unavailable; pinning is a UI nicety
      }
      return next;
    });
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => {
      const haystack = `${s.title} ${s.name || ""} ${s.cwd} ${s.preview}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [sessions, search]);

  const workspaceGroups = useMemo(() => {
    const pinnedItems: SessionInfo[] = [];
    const map = new Map<string, SessionInfo[]>();
    for (const session of filtered) {
      if (pinnedSet.has(session.path)) {
        pinnedItems.push(session);
        continue;
      }
      const key = session.cwd || "";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(session);
    }
    const stamp = (value: string) => {
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const sections = Array.from(map.entries())
      .map(([workspace, items]) => {
        const sorted = [...items].sort((a, b) => stamp(b.updatedAt) - stamp(a.updatedAt));
        return {
          workspace,
          items: sorted,
          latest: sorted[0] ? stamp(sorted[0].updatedAt) : 0,
          active: workspace === cwd,
          hasActive: sorted.some((item) => item.path === activeSessionPath),
          working: sorted.some((item) => workingSet.has(item.path)),
        };
      })
      .filter((section) => !workspaceScope || section.workspace === workspaceScope)
      .sort((a, b) => Number(b.active) - Number(a.active) || b.latest - a.latest);
    return { pinnedItems, sections };
  }, [filtered, pinnedSet, cwd, activeSessionPath, workingSet, workspaceScope]);

  const sectionIsOpen = (section: { workspace: string; active: boolean; hasActive: boolean }) => {
    const override = workspaceOpen[section.workspace];
    if (override !== undefined) return override;
    return Boolean(search.trim()) || workspaceScope === section.workspace || section.active || section.hasActive;
  };

  const activeSession = sessions.find((s) => s.path === activeSessionPath) || null;
  const recentWorkspaces = Array.from(new Set([cwd, ...(prefs?.recentWorkspaces || []), ...sessions.map((s) => s.cwd)].filter(Boolean))).slice(0, 8);

  const handleRenameSubmit = async () => {
    if (!renaming) return;
    const value = renaming.value.trim();
    const target = renaming.session;
    setRenaming(null);
    if (!value) return;
    await useApp.getState().renameSession(value, target.path);
  };

  const closeSessionMenu = (restoreFocus: boolean) => {
    setMenuFor(null);
    if (restoreFocus) sessionMenuTriggerRef.current?.focus();
  };

  const closeWorkspaceMenu = (restoreFocus: boolean) => {
    setWorkspaceMenu(false);
    if (restoreFocus) workspaceTriggerRef.current?.focus();
  };

  useEffect(() => {
    if (!menuFor) return;
    const menu = sessionMenuRef.current;
    const items = () => Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') || []);
    items()[0]?.focus();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (menu?.contains(target) || sessionMenuTriggerRef.current?.contains(target))) return;
      setMenuFor(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeSessionMenu(true);
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuFor]);

  const onSessionMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const menu = sessionMenuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'));
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
    else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Tab") {
      setMenuFor(null);
      return;
    }
    if (next >= 0) {
      event.preventDefault();
      event.stopPropagation();
      items[next].focus();
    }
  };

  useEffect(() => {
    if (!workspaceMenu) return;
    const menu = workspaceMenuRef.current;
    if (!menu) return;
    const current = menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]');
    const first = menu.querySelector<HTMLElement>('[role="menuitem"], [role="menuitemradio"]');
    (current || first)?.focus();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (menu.contains(target) || workspaceTriggerRef.current?.contains(target))) return;
      setWorkspaceMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeWorkspaceMenu(true);
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [workspaceMenu]);

  const onWorkspaceMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const menu = workspaceMenuRef.current;
    if (!menu) return;
    const items = Array.from(
      menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])'),
    );
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
    else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Tab") {
      setWorkspaceMenu(false);
      return;
    }
    if (next >= 0) {
      event.preventDefault();
      event.stopPropagation();
      items[next].focus();
    }
  };

  useDialogFocus({
    active: Boolean(renaming),
    containerRef: renameCardRef,
    onEscape: () => setRenaming(null),
    initialFocusRef: renameInputRef,
    restoreFocusTo: renameReturnRef.current,
  });


  const renderSessionItem = (session: SessionInfo) => {
    const active = session.path === activeSessionPath;
    const working = workingSet.has(session.path) || (active && (busy || compacting));
    return (
      <div key={session.path} className={`session-item-wrap ${active ? "is-active" : ""} ${working ? "is-working" : ""}`}>
        <button
          className="session-item"
          onClick={() => {
            if (!active) void openSession(session);
          }}
          title={`${session.title}${working ? t("sidebar.workingSuffix") : ""}\n${session.cwd}`}
          aria-busy={working || undefined}
        >
          <span className="session-item-icon">
            <IconMessage2 size={15} />
          </span>
          <span className="session-item-main">
            <span className="session-item-title-line">
              <span className="session-item-title">{session.title}</span>
              {working && <span className="session-working-tag">{t("sidebar.working")}</span>}
              {pinnedSet.has(session.path) && <IconPin size={11} className="session-pin-mark" />}
            </span>
            <span className="session-item-sub">
              {formatTime(session.updatedAt)}
              <span className="dot-sep">·</span>
              {tp("sidebar.msgCount", session.messageCount, { count: formatNumber(session.messageCount) })}
              {session.name ? <span className="session-named-tag">{t("sidebar.named")}</span> : null}
            </span>
          </span>
        </button>
        <button
          type="button"
          className="icon-btn session-menu-btn"
          onClick={(e) => {
            e.stopPropagation();
            if (menuFor === session.path) {
              setMenuFor(null);
              return;
            }
            sessionMenuTriggerRef.current = e.currentTarget;
            setMenuFor(session.path);
          }}
          aria-label={t("sidebar.chatActions")}
          aria-haspopup="menu"
          aria-expanded={menuFor === session.path}
          aria-controls={menuFor === session.path ? sessionMenuId : undefined}
        >
          <IconDots size={15} aria-hidden="true" />
        </button>
        {menuFor === session.path && (
          <>
            <div className="popover-backdrop" aria-hidden="true" onClick={() => setMenuFor(null)} />
            <div
              ref={sessionMenuRef}
              id={sessionMenuId}
              className="session-menu"
              role="menu"
              aria-label={t("sidebar.chatActions")}
              onKeyDown={onSessionMenuKeyDown}
            >
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setMenuFor(null);
                  togglePinned(session.path);
                }}
              >
                <IconPin size={14} aria-hidden="true" /> {pinnedSet.has(session.path) ? t("sidebar.unpinChat") : t("sidebar.pinChat")}
              </button>
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  renameReturnRef.current = sessionMenuTriggerRef.current;
                  setMenuFor(null);
                  setRenaming({ session, value: session.name || session.title });
                }}
              >
                <IconPencil size={14} aria-hidden="true" /> {t("sidebar.rename")}
              </button>
              {active && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenuFor(null);
                      void cloneSession();
                    }}
                  >
                    <IconGitBranch size={14} aria-hidden="true" /> {t("sidebar.cloneSession")}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenuFor(null);
                      void exportSessionHtml();
                    }}
                  >
                    <IconDownload size={14} aria-hidden="true" /> {t("sidebar.exportHtml")}
                  </button>
                </>
              )}
              <div className="popover-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="menu-item menu-item-danger"
                onClick={() => {
                  deleteReturnRef.current = sessionMenuTriggerRef.current;
                  setMenuFor(null);
                  setPendingDelete(session);
                }}
              >
                <IconTrash size={14} aria-hidden="true" /> {t("sidebar.delete")}
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  const quickActions: Array<{
    id: "skills" | "plugins" | "mcp" | "lsp" | "automations";
    label: string;
    icon: React.ReactNode;
    onClick: () => void;
  }> = [
    {
      id: "skills",
      label: t("launchpad.skills"),
      icon: <IconBook2 size={14} className="sidebar-quick-icon" />,
      onClick: () => setModal({ kind: "skills" }),
    },
    {
      id: "plugins",
      label: t("launchpad.plugins"),
      icon: <IconPlug size={14} className="sidebar-quick-icon" />,
      onClick: () => setModal({ kind: "settings", payload: { category: "extensions", section: "plugins" } }),
    },
    {
      id: "mcp",
      label: "MCP",
      icon: <IconServer size={14} className="sidebar-quick-icon" />,
      onClick: () => setModal({ kind: "mcp" }),
    },
    {
      id: "lsp",
      label: t("launchpad.lsp"),
      icon: <IconStethoscope size={14} className="sidebar-quick-icon" />,
      onClick: () => setModal({ kind: "diagnostics" }),
    },
    {
      id: "automations",
      label: t("sidebar.automations"),
      icon: <IconClock size={14} className="sidebar-quick-icon" />,
      onClick: () => setModal({ kind: "settings", payload: { category: "routines" } }),
    },
  ];

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="sidebar-quick-actions" role="group" aria-label={t("sidebar.quickActions")}>
          {quickActions.map((action) => (
            <button
              key={action.id}
              type="button"
              className="sidebar-quick-btn"
              data-sidebar-quick={action.id}
              aria-label={action.label}
              title={action.label}
              onClick={action.onClick}
            >
              {action.icon}
              <span className="sidebar-quick-label">{action.label}</span>
            </button>
          ))}
        </div>
        <button className="btn btn-new-chat" onClick={() => void newChat(cwd)} title={`${t("app.newChat")} (Ctrl/Cmd+N)`}>
          <IconPlus size={16} />
          <span>{t("app.newChat")}</span>
          <kbd className="btn-new-chat-kbd">Ctrl N</kbd>
        </button>
        <div className="sidebar-search">
          <IconSearch size={15} className="search-icon" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isComposingEvent(e) && search.trim()) {
                e.preventDefault();
                setModal({ kind: "recall", payload: { query: search.trim(), workspace: cwd, onlyWorkspace: true } });
              }
            }}
            placeholder={t("app.searchChats")}
            title={t("sidebar.searchTooltip")}
            spellCheck={false}
            aria-label={t("app.searchChats")}
          />
          {search && (
            <button className="icon-btn search-clear" onClick={() => setSearch("")} aria-label={t("sidebar.clearSearch")}>
              <IconX size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-workspace-wrap">
        <button
          ref={workspaceTriggerRef}
          type="button"
          className="workspace-card workspace-scope-btn"
          onClick={() => setWorkspaceMenu((v) => !v)}
          title={workspaceScope ? workspaceScope : t("sidebar.allWorkspacesTitle")}
          aria-haspopup="menu"
          aria-expanded={workspaceMenu}
          aria-controls={workspaceMenu ? workspaceMenuId : undefined}
        >
          <span className="workspace-card-icon">
            <IconFolder size={14} />
          </span>
          <span className="workspace-card-text">
            <span className="workspace-card-name">{workspaceScope ? basenameOf(workspaceScope) : t("app.allChats")}</span>
            <span className="workspace-card-path">{tp("sidebar.chatsCount", filtered.length)}</span>
          </span>
          <IconChevronDown size={13} className={workspaceMenu ? "rotated" : ""} />
        </button>
        {workspaceMenu && (
          <>
            <div className="popover-backdrop" aria-hidden="true" onClick={() => setWorkspaceMenu(false)} />
            <div
              ref={workspaceMenuRef}
              id={workspaceMenuId}
              className="workspace-popover"
              role="menu"
              aria-label={t("sidebar.filterByWorkspace")}
              onKeyDown={onWorkspaceMenuKeyDown}
            >
              <div className="popover-label">{t("sidebar.filterByWorkspace")}</div>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={workspaceScope === null}
                className={`workspace-option ${workspaceScope === null ? "is-current" : ""}`}
                onClick={() => {
                  setWorkspaceMenu(false);
                  setWorkspaceScope(null);
                }}
                title={t("sidebar.showAllWorkspaces")}
              >
                <IconFolder size={14} aria-hidden="true" />
                <span className="workspace-option-text">
                  <span>{t("app.allChats")}</span>
                  <small>{t("sidebar.totalCount", { count: sessions.length })}</small>
                </span>
              </button>
              {recentWorkspaces.map((workspace) => (
                <button
                  key={workspace}
                  type="button"
                  role="menuitemradio"
                  aria-checked={workspace === (workspaceScope || cwd)}
                  className={`workspace-option ${workspace === (workspaceScope || cwd) ? "is-current" : ""}`}
                  onClick={() => {
                    setWorkspaceMenu(false);
                    setWorkspaceScope(workspace);
                  }}
                  title={workspace}
                >
                  <IconFolder size={14} aria-hidden="true" />
                  <span className="workspace-option-text">
                    <span>{basenameOf(workspace)}</span>
                    <small>{homeShorten(workspace)}</small>
                  </span>
                </button>
              ))}
              <div className="popover-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="workspace-option"
                onClick={() => {
                  setWorkspaceMenu(false);
                  setWorkspaceScope(null);
                  void chooseWorkspace();
                }}
              >
                <IconFolderOpen size={14} aria-hidden="true" />
                <span>{t("sidebar.openFolder")}</span>
              </button>
            </div>
          </>
        )}
      </div>

      <div className="sidebar-list">
        {!filtered.length && (
          <div className="sidebar-empty">
            {search ? (
              t("sidebar.noSearchResults")
            ) : (
              <>
                <span>{t("sidebar.noChats")}</span>
                <button
                  className="btn btn-ghost btn-small sidebar-import-btn"
                  disabled={importingSessions}
                  onClick={() => {
                    setImportingSessions(true);
                    void importPiSessions().finally(() => setImportingSessions(false));
                  }}
                >
                  <IconDownload size={14} /> {importingSessions ? t("settings.v3.about.importing") : t("settings.v3.about.importFromPi")}
                </button>
              </>
            )}
          </div>
        )}
        {workspaceGroups.pinnedItems.length > 0 && (
          <section className="session-group is-pinned">
            <div className="session-group-label">{t("sidebar.pinned")}</div>
            {workspaceGroups.pinnedItems.map(renderSessionItem)}
          </section>
        )}
        {workspaceGroups.sections.map((section) => {
          const open = sectionIsOpen(section);
          const label = basenameOf(section.workspace) || t("app.workspace");
          return (
            <section
              key={section.workspace}
              className={`session-group workspace-group ${section.active ? "is-current-workspace" : ""}`}
              data-workspace={section.workspace}
            >
              <button
                type="button"
                className="session-group-label workspace-group-toggle"
                onClick={() => setWorkspaceOpen((prev) => ({ ...prev, [section.workspace]: !open }))}
                aria-expanded={open}
                title={section.workspace}
              >
                {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                <IconFolder size={12} />
                <span className="workspace-group-name">{label}</span>
                <span className="workspace-group-count">{section.items.length}</span>
              </button>
              {open && section.items.map(renderSessionItem)}
            </section>
          );
        })}
      </div>

      <div className="sidebar-bottom">
        <ProfileSwitcher />
        <button
          className="sidebar-bottom-btn"
          onClick={() => {
            setModal({ kind: "memory" });
          }}
        >
          <IconBrain size={15} />
          <span>{t("app.memory")}</span>
        </button>
        <button className="sidebar-bottom-btn" onClick={() => setModal({ kind: "settings" })}>
          <IconSettings size={15} />
          <span>{t("app.settings")}</span>
        </button>
        <button className="sidebar-bottom-btn sidebar-bottom-inbox" onClick={() => setModal({ kind: "inbox" })}>
          <IconInbox size={15} />
          <span>{t("inbox.title")}</span>
          <span className={`sidebar-inbox-count${inboxOpen > 0 ? " has-items" : ""}`} aria-label={t("inbox.statOpen", { count: inboxOpen })}>
            {inboxOpen > 99 ? "99+" : inboxOpen}
          </span>
        </button>
        <button className="sidebar-bottom-btn sidebar-bottom-command" onClick={() => setModal({ kind: "command" })}>
          <IconCommand size={15} />
          <span>{t("app.commandDeck")}</span>
          <span className="sidebar-shortcut">F1</span>
        </button>
      </div>

      {renaming && typeof document !== "undefined"
        ? createPortal(
            <div className="modal-overlay" onClick={() => setRenaming(null)}>
              <div
                ref={renameCardRef}
                className="modal-card modal-small"
                role="dialog"
                aria-modal="true"
                aria-labelledby={renameTitleId}
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="modal-title" id={renameTitleId}>
                  {t("modal.renameChat")}
                </div>
                <input
                  ref={renameInputRef}
                  className="text-input"
                  value={renaming.value}
                  onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !isComposingEvent(e)) {
                      e.preventDefault();
                      void handleRenameSubmit();
                    }
                  }}
                  placeholder={t("modal.chatName")}
                  aria-label={t("modal.chatName")}
                />
                <div className="modal-actions">
                  <button type="button" className="btn btn-ghost" onClick={() => setRenaming(null)}>
                    {t("common.cancel")}
                  </button>
                  <button type="button" className="btn btn-primary" onClick={() => void handleRenameSubmit()}>
                    {t("common.save")}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {pendingDelete && (
        <ConfirmDialog
          title={t("sidebar.deleteChat")}
          message={t("sidebar.deleteConfirmMessage", { title: pendingDelete.title })}
          confirmLabel={t("sidebar.moveToTrash")}
          danger
          returnFocusTo={deleteReturnRef.current}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            const target = pendingDelete;
            setPendingDelete(null);
            void deleteSession(target.path);
          }}
        />
      )}
    </aside>
  );
}
