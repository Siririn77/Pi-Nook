import React, { useMemo, useState } from "react";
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
import { basenameOf, formatTime, homeShorten } from "../lib/format";
import type { SessionInfo } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { ProfileSwitcher } from "./ProfileSwitcher";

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
  const { t } = useI18n();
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
    if (target.path !== activeSessionPath) {
      await openSession(target);
    }
    await useApp.getState().renameSession(value);
  };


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
          title={`${session.title}${working ? " — working" : ""}\n${session.cwd}`}
          aria-busy={working || undefined}
        >
          <span className="session-item-icon">
            <IconMessage2 size={15} />
          </span>
          <span className="session-item-main">
            <span className="session-item-title-line">
              <span className="session-item-title">{session.title}</span>
              {working && <span className="session-working-tag">Working</span>}
              {pinnedSet.has(session.path) && <IconPin size={11} className="session-pin-mark" />}
            </span>
            <span className="session-item-sub">
              {formatTime(session.updatedAt)}
              <span className="dot-sep">·</span>
              {session.messageCount.toLocaleString()} {session.messageCount === 1 ? "msg" : "msgs"}
              {session.name ? <span className="session-named-tag">named</span> : null}
            </span>
          </span>
        </button>
        <button
          className="icon-btn session-menu-btn"
          onClick={(e) => {
            e.stopPropagation();
            setMenuFor((cur) => (cur === session.path ? null : session.path));
          }}
          aria-label="Chat actions"
        >
          <IconDots size={15} />
        </button>
        {menuFor === session.path && (
          <>
            <div className="popover-backdrop" onClick={() => setMenuFor(null)} />
            <div className="session-menu">
              <button
                className="menu-item"
                onClick={() => {
                  setMenuFor(null);
                  togglePinned(session.path);
                }}
              >
                <IconPin size={14} /> {pinnedSet.has(session.path) ? "Unpin chat" : "Pin chat"}
              </button>
              <button
                className="menu-item"
                onClick={() => {
                  setMenuFor(null);
                  setRenaming({ session, value: session.name || session.title });
                }}
              >
                <IconPencil size={14} /> Rename
              </button>
              {active && (
                <>
                  <button
                    className="menu-item"
                    onClick={() => {
                      setMenuFor(null);
                      void cloneSession();
                    }}
                  >
                    <IconGitBranch size={14} /> Clone session
                  </button>
                  <button
                    className="menu-item"
                    onClick={() => {
                      setMenuFor(null);
                      void exportSessionHtml();
                    }}
                  >
                    <IconDownload size={14} /> Export HTML
                  </button>
                </>
              )}
              <div className="popover-divider" />
              <button
                className="menu-item menu-item-danger"
                onClick={() => {
                  setMenuFor(null);
                  setPendingDelete(session);
                }}
              >
                <IconTrash size={14} /> Delete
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
      label: "Automations",
      icon: <IconClock size={14} className="sidebar-quick-icon" />,
      onClick: () => setModal({ kind: "settings", payload: { category: "routines" } }),
    },
  ];

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="sidebar-quick-actions" role="group" aria-label="Quick actions">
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
              if (e.key === "Enter" && search.trim()) {
                e.preventDefault();
                setModal({ kind: "recall", payload: { query: search.trim(), workspace: cwd, onlyWorkspace: true } });
              }
            }}
            placeholder={t("app.searchChats")}
            title="Filter chats — press Enter for global Recall search (Ctrl/Cmd+Shift+F)"
            spellCheck={false}
            aria-label={t("app.searchChats")}
          />
          {search && (
            <button className="icon-btn search-clear" onClick={() => setSearch("")} aria-label="Clear search">
              <IconX size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-workspace-wrap">
        <button
          className="workspace-card workspace-scope-btn"
          onClick={() => setWorkspaceMenu((v) => !v)}
          title={workspaceScope ? workspaceScope : "Showing chats from all workspaces"}
        >
          <span className="workspace-card-icon">
            <IconFolder size={14} />
          </span>
          <span className="workspace-card-text">
            <span className="workspace-card-name">{workspaceScope ? basenameOf(workspaceScope) : t("app.allChats")}</span>
            <span className="workspace-card-path">{filtered.length} {filtered.length === 1 ? "chat" : "chats"}</span>
          </span>
          <IconChevronDown size={13} className={workspaceMenu ? "rotated" : ""} />
        </button>
        {workspaceMenu && (
          <>
            <div className="popover-backdrop" onClick={() => setWorkspaceMenu(false)} />
            <div className="workspace-popover">
              <div className="popover-label">Filter by workspace</div>
              <button
                className={`workspace-option ${workspaceScope === null ? "is-current" : ""}`}
                onClick={() => {
                  setWorkspaceMenu(false);
                  setWorkspaceScope(null);
                }}
                title="Show chats from all workspaces"
              >
                <IconFolder size={14} />
                <span className="workspace-option-text">
                  <span>{t("app.allChats")}</span>
                  <small>{sessions.length} total</small>
                </span>
              </button>
              {recentWorkspaces.map((workspace) => (
                <button
                  key={workspace}
                  className={`workspace-option ${workspace === (workspaceScope || cwd) ? "is-current" : ""}`}
                  onClick={() => {
                    setWorkspaceMenu(false);
                    setWorkspaceScope(workspace);
                  }}
                  title={workspace}
                >
                  <IconFolder size={14} />
                  <span className="workspace-option-text">
                    <span>{basenameOf(workspace)}</span>
                    <small>{homeShorten(workspace)}</small>
                  </span>
                </button>
              ))}
              <div className="popover-divider" />
              <button
                className="workspace-option"
                onClick={() => {
                  setWorkspaceMenu(false);
                  setWorkspaceScope(null);
                  void chooseWorkspace();
                }}
              >
                <IconFolderOpen size={14} />
                <span>Open folder…</span>
              </button>
            </div>
          </>
        )}
      </div>

      <div className="sidebar-list">
        {!filtered.length && (
          <div className="sidebar-empty">
            {search ? (
              "No chats match your search."
            ) : (
              <>
                <span>No chats yet. Start a conversation.</span>
                <button
                  className="btn btn-ghost btn-small sidebar-import-btn"
                  disabled={importingSessions}
                  onClick={() => {
                    setImportingSessions(true);
                    void importPiSessions().finally(() => setImportingSessions(false));
                  }}
                >
                  <IconDownload size={14} /> {importingSessions ? "Importing…" : "Import sessions from Pi"}
                </button>
              </>
            )}
          </div>
        )}
        {workspaceGroups.pinnedItems.length > 0 && (
          <section className="session-group is-pinned">
            <div className="session-group-label">Pinned</div>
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

      {renaming && (
        <div className="modal-overlay" onClick={() => setRenaming(null)}>
          <div className="modal-card modal-small" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">Rename chat</div>
            <input
              className="text-input"
              autoFocus
              value={renaming.value}
              onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleRenameSubmit();
                if (e.key === "Escape") setRenaming(null);
              }}
              placeholder="Chat name"
            />
            <div className="modal-actions">
              <button className="btn btn-ghost" onClick={() => setRenaming(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => void handleRenameSubmit()}>
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDelete && (
        <ConfirmDialog
          title="Delete chat"
          message={`Move “${pendingDelete.title}” to trash? This cannot be undone from the app.`}
          confirmLabel="Move to trash"
          danger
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
