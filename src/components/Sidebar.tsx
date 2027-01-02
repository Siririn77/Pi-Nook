import React, { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IconPlus,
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
import { t as translate, tPlural, useI18n } from "../lib/i18n";
import { basenameOf, formatNumber, formatTime, homeShorten } from "../lib/format";
import type { SessionInfo } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { ProfileSwitcher } from "./ProfileSwitcher";
import { EmptyState, SearchInput } from "./ui";
import { useDialogFocus } from "./dialog-focus";
import { isComposingEvent } from "../lib/keyboard";

const PINNED_KEY = "pi-nook-pinned-sessions-v1";
const SIDEBAR_PAGE_SIZE = 60;

function loadPinned(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

interface SessionItemProps {
  session: SessionInfo;
  active: boolean;
  working: boolean;
  pinned: boolean;
  menuOpen: boolean;
  menuId: string;
  menuRef: React.RefObject<HTMLDivElement | null>;
  languageRevision: number;
  onOpen: (session: SessionInfo) => void;
  onToggleMenu: (path: string, trigger: HTMLButtonElement) => void;
  onCloseMenu: () => void;
  onPin: (path: string) => void;
  onRename: (session: SessionInfo) => void;
  onClone: () => void;
  onExport: () => void;
  onDelete: (session: SessionInfo) => void;
  onMenuKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
}

const SessionItem = React.memo(function SessionItem({
  session,
  active,
  working,
  pinned,
  menuOpen,
  menuId,
  menuRef,
  languageRevision,
  onOpen,
  onToggleMenu,
  onCloseMenu,
  onPin,
  onRename,
  onClone,
  onExport,
  onDelete,
  onMenuKeyDown,
}: SessionItemProps) {
  const timeLabel = useMemo(() => formatTime(session.updatedAt), [session.updatedAt, languageRevision]);
  const messageCountLabel = useMemo(
    () => tPlural("sidebar.msgCount", session.messageCount, { count: formatNumber(session.messageCount) }),
    [session.messageCount, languageRevision],
  );
  return (
    <div className={`session-item-wrap ${active ? "is-active" : ""} ${working ? "is-working" : ""}`}>
      <button
        className="session-item"
        onClick={() => {
          if (!active) onOpen(session);
        }}
        title={`${session.title}${working ? translate("sidebar.workingSuffix") : ""}\n${session.cwd}`}
        aria-busy={working || undefined}
      >
        <span className="session-item-icon">
          <IconMessage2 size={15} />
        </span>
        <span className="session-item-main">
          <span className="session-item-title-line">
            <span className="session-item-title">{session.title}</span>
            {working && <span className="session-working-tag">{translate("sidebar.working")}</span>}
            {pinned && <IconPin size={11} className="session-pin-mark" />}
          </span>
          <span className="session-item-sub">
            {timeLabel}
            <span className="dot-sep">·</span>
            {messageCountLabel}
            {session.name ? <span className="session-named-tag">{translate("sidebar.named")}</span> : null}
          </span>
        </span>
      </button>
      <button
        type="button"
        className="icon-btn session-menu-btn"
        onClick={(e) => {
          e.stopPropagation();
          onToggleMenu(session.path, e.currentTarget);
        }}
        aria-label={translate("sidebar.chatActions")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
      >
        <IconDots size={15} aria-hidden="true" />
      </button>
      {menuOpen && (
        <>
          <div className="popover-backdrop" aria-hidden="true" onClick={onCloseMenu} />
          <div
            ref={menuRef}
            id={menuId}
            className="session-menu"
            role="menu"
            aria-label={translate("sidebar.chatActions")}
            onKeyDown={onMenuKeyDown}
          >
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => onPin(session.path)}
            >
              <IconPin size={14} aria-hidden="true" /> {pinned ? translate("sidebar.unpinChat") : translate("sidebar.pinChat")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => onRename(session)}
            >
              <IconPencil size={14} aria-hidden="true" /> {translate("sidebar.rename")}
            </button>
            {active && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={onClone}
                >
                  <IconGitBranch size={14} aria-hidden="true" /> {translate("sidebar.cloneSession")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={onExport}
                >
                  <IconDownload size={14} aria-hidden="true" /> {translate("sidebar.exportHtml")}
                </button>
              </>
            )}
            <div className="popover-divider" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="menu-item menu-item-danger"
              onClick={() => onDelete(session)}
            >
              <IconTrash size={14} aria-hidden="true" /> {translate("sidebar.delete")}
            </button>
          </div>
        </>
      )}
    </div>
  );
});

export function Sidebar() {
  const { t, tp, meta } = useI18n();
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

  const [visibleLimit, setVisibleLimit] = useState(SIDEBAR_PAGE_SIZE);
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
  const menuForRef = useRef<string | null>(null);
  menuForRef.current = menuFor;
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

  const togglePinned = useCallback((path: string) => {
    setPinned((prev) => {
      const next = prev.includes(path) ? prev.filter((item) => item !== path) : [...prev, path];
      try {
        localStorage.setItem(PINNED_KEY, JSON.stringify(next));
      } catch {
        // localStorage may be unavailable; pinning is a UI nicety
      }
      return next;
    });
  }, []);

  const deferredSearch = useDeferredValue(search);
  const searchQuery = deferredSearch.trim().toLowerCase();
  const hasSearch = searchQuery.length > 0;

  const sessionHaystacks = useMemo(() => {
    const map = new Map<string, string>();
    for (const session of sessions) {
      map.set(session.path, `${session.title} ${session.name || ""} ${session.cwd} ${session.preview}`.toLowerCase());
    }
    return map;
  }, [sessions]);

  const filtered = useMemo(() => {
    if (!searchQuery) return sessions;
    return sessions.filter((session) => (sessionHaystacks.get(session.path) || "").includes(searchQuery));
  }, [sessions, searchQuery, sessionHaystacks]);

  const sessionTimestamps = useMemo(() => {
    const map = new Map<string, number>();
    for (const session of sessions) {
      const parsed = Date.parse(session.updatedAt);
      map.set(session.path, Number.isFinite(parsed) ? parsed : 0);
    }
    return map;
  }, [sessions]);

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
    const stampOf = (session: SessionInfo) => sessionTimestamps.get(session.path) ?? 0;
    const sections = Array.from(map.entries())
      .map(([workspace, items]) => {
        const sorted = [...items].sort((a, b) => stampOf(b) - stampOf(a));
        let hasActive = false;
        let working = false;
        for (const item of sorted) {
          if (item.path === activeSessionPath) hasActive = true;
          if (workingSet.has(item.path)) working = true;
        }
        return {
          workspace,
          items: sorted,
          latest: sorted[0] ? stampOf(sorted[0]) : 0,
          active: workspace === cwd,
          hasActive,
          working,
        };
      })
      .filter((section) => !workspaceScope || section.workspace === workspaceScope)
      .sort((a, b) => Number(b.active) - Number(a.active) || b.latest - a.latest);
    return { pinnedItems, sections };
  }, [filtered, pinnedSet, cwd, activeSessionPath, workingSet, workspaceScope, sessionTimestamps]);

  const sectionIsOpen = (section: { workspace: string; active: boolean; hasActive: boolean }) => {
    const override = workspaceOpen[section.workspace];
    if (override !== undefined) return override;
    return hasSearch || workspaceScope === section.workspace || section.active || section.hasActive;
  };

  const recentWorkspaces = useMemo(() => {
    const workspaces = [cwd, ...(prefs?.recentWorkspaces || []), ...sessions.map((session) => session.cwd)];
    return Array.from(new Set(workspaces.filter((item): item is string => Boolean(item)))).slice(0, 8);
  }, [cwd, prefs?.recentWorkspaces, sessions]);

  useEffect(() => {
    setVisibleLimit(SIDEBAR_PAGE_SIZE);
  }, [deferredSearch, workspaceScope, cwd]);

  const handleRenameSubmit = async () => {
    if (!renaming) return;
    const value = renaming.value.trim();
    const target = renaming.session;
    setRenaming(null);
    if (!value) return;
    await useApp.getState().renameSession(value, target.path);
  };

  const closeSessionMenu = useCallback((restoreFocus: boolean) => {
    setMenuFor(null);
    if (restoreFocus) sessionMenuTriggerRef.current?.focus();
  }, []);

  const dismissSessionMenu = useCallback(() => setMenuFor(null), []);

  const toggleSessionMenu = useCallback((path: string, trigger: HTMLButtonElement) => {
    if (menuForRef.current === path) {
      setMenuFor(null);
      return;
    }
    sessionMenuTriggerRef.current = trigger;
    setMenuFor(path);
  }, []);

  const handleOpenSession = useCallback(
    (session: SessionInfo) => {
      void openSession(session);
    },
    [openSession],
  );

  const handlePinSession = useCallback(
    (path: string) => {
      setMenuFor(null);
      togglePinned(path);
    },
    [togglePinned],
  );

  const handleRenameSession = useCallback((session: SessionInfo) => {
    renameReturnRef.current = sessionMenuTriggerRef.current;
    setMenuFor(null);
    setRenaming({ session, value: session.name || session.title });
  }, []);

  const handleCloneSession = useCallback(() => {
    setMenuFor(null);
    void cloneSession();
  }, [cloneSession]);

  const handleExportSession = useCallback(() => {
    setMenuFor(null);
    void exportSessionHtml();
  }, [exportSessionHtml]);

  const handleDeleteSession = useCallback((session: SessionInfo) => {
    deleteReturnRef.current = sessionMenuTriggerRef.current;
    setMenuFor(null);
    setPendingDelete(session);
  }, []);

  const closeWorkspaceMenu = useCallback((restoreFocus: boolean) => {
    setWorkspaceMenu(false);
    if (restoreFocus) workspaceTriggerRef.current?.focus();
  }, []);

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
  }, [menuFor, closeSessionMenu]);

  const onSessionMenuKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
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
  }, []);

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
  }, [workspaceMenu, closeWorkspaceMenu]);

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


  const pinnedVisible = workspaceGroups.pinnedItems.slice(0, visibleLimit);
  let remainingVisible = Math.max(0, visibleLimit - pinnedVisible.length);
  const sectionRender = workspaceGroups.sections.map((section) => {
    const open = sectionIsOpen(section);
    let items: SessionInfo[] = [];
    if (open && remainingVisible > 0) {
      items = section.items.slice(0, remainingVisible);
      remainingVisible -= items.length;
    }
    return { section, open, items, total: open ? section.items.length : 0 };
  });
  const totalOpenItems = workspaceGroups.pinnedItems.length + sectionRender.reduce((sum, entry) => sum + entry.total, 0);
  const renderedItems = pinnedVisible.length + sectionRender.reduce((sum, entry) => sum + entry.items.length, 0);
  const hasMoreItems = renderedItems < totalOpenItems;

  const renderSessionItem = (session: SessionInfo) => {
    const active = session.path === activeSessionPath;
    const working = workingSet.has(session.path) || (active && (busy || compacting));
    return (
      <SessionItem
        key={session.path}
        session={session}
        active={active}
        working={working}
        pinned={pinnedSet.has(session.path)}
        menuOpen={menuFor === session.path}
        menuId={sessionMenuId}
        menuRef={sessionMenuRef}
        languageRevision={meta.revision}
        onOpen={handleOpenSession}
        onToggleMenu={toggleSessionMenu}
        onCloseMenu={dismissSessionMenu}
        onPin={handlePinSession}
        onRename={handleRenameSession}
        onClone={handleCloneSession}
        onExport={handleExportSession}
        onDelete={handleDeleteSession}
        onMenuKeyDown={onSessionMenuKeyDown}
      />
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
        <SearchInput
          unstyled
          className="sidebar-search"
          type="text"
          iconClassName="search-icon"
          iconSize={15}
          clearClassName="icon-btn search-clear"
          clearIconSize={13}
          clearLabel={t("sidebar.clearSearch")}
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
          onClear={() => setSearch("")}
        />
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
          hasSearch ? (
            <EmptyState unstyled className="sidebar-empty" title={t("sidebar.noSearchResults")} />
          ) : (
            <EmptyState
              unstyled
              className="sidebar-empty"
              title={t("sidebar.noChats")}
              action={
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
              }
            />
          )
        )}
        {workspaceGroups.pinnedItems.length > 0 && (
          <section className="session-group is-pinned">
            <div className="session-group-label">{t("sidebar.pinned")}</div>
            {pinnedVisible.map(renderSessionItem)}
          </section>
        )}
        {sectionRender.map(({ section, open, items }) => {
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
              {open && items.map(renderSessionItem)}
            </section>
          );
        })}
        {hasMoreItems && (
          <button
            type="button"
            className="btn btn-ghost btn-small sidebar-load-more"
            onClick={() => setVisibleLimit((value) => value + SIDEBAR_PAGE_SIZE)}
          >
            {t("remote.auditLoadMore")}
          </button>
        )}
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
