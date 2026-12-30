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
  IconExternalLink,
  IconCommand,
  IconPin,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf, dayGroup, formatTime, homeShorten } from "../lib/format";
import type { SessionInfo } from "../types";
import { LogoMark } from "./LogoMark";
import { ConfirmDialog } from "./ConfirmDialog";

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
  const rpcStatus = useApp((s) => s.rpcStatus);
  const importPiSessions = useApp((s) => s.importPiSessions);
  const [importingSessions, setImportingSessions] = useState(false);

  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState(false);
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

  const groups = useMemo(() => {
    const pinnedItems: SessionInfo[] = [];
    const map = new Map<string, SessionInfo[]>();
    for (const session of filtered) {
      if (pinnedSet.has(session.path)) {
        pinnedItems.push(session);
        continue;
      }
      const group = dayGroup(session.updatedAt);
      if (!map.has(group)) map.set(group, []);
      map.get(group)!.push(session);
    }
    const dayGroups = ["Today", "Yesterday", "Earlier"]
      .map((label) => ({ label, items: map.get(label) || [] }))
      .filter((g) => g.items.length > 0);
    return [...(pinnedItems.length > 0 ? [{ label: "Pinned", items: pinnedItems }] : []), ...dayGroups];
  }, [filtered, pinnedSet]);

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

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="sidebar-brand">
          <LogoMark size={28} />
          <div className="sidebar-brand-name">Pi Nook</div>
        </div>
        <button className="btn btn-new-chat" onClick={() => void newChat(cwd)} title="New chat (Ctrl/Cmd+N)">
          <IconPlus size={16} />
          <span>New chat</span>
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
            placeholder="Search chats"
            title="Filter chats — press Enter for global Recall search (Ctrl/Cmd+Shift+F)"
            spellCheck={false}
            aria-label="Search chats"
          />
          {search && (
            <button className="icon-btn search-clear" onClick={() => setSearch("")} aria-label="Clear search">
              <IconX size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-workspace-wrap">
        <button className="workspace-card" onClick={() => setWorkspaceMenu((v) => !v)} title={cwd}>
          <span className="workspace-card-icon">
            <IconFolder size={16} />
          </span>
          <span className="workspace-card-text">
            <span className="workspace-card-name">{basenameOf(cwd)}</span>
            <span className="workspace-card-path">{homeShorten(cwd, appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, ""))}</span>
          </span>
          <IconChevronDown size={14} className={workspaceMenu ? "rotated" : ""} />
        </button>
        {workspaceMenu && (
          <>
            <div className="popover-backdrop" onClick={() => setWorkspaceMenu(false)} />
            <div className="workspace-popover">
              <div className="popover-label">Workspaces</div>
              {recentWorkspaces.map((workspace) => (
                <button
                  key={workspace}
                  className={`workspace-option ${workspace === cwd ? "is-current" : ""}`}
                  onClick={() => {
                    setWorkspaceMenu(false);
                    void newChat(workspace);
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
        {groups.map((group) => (
          <section key={group.label} className={`session-group ${group.label === "Pinned" ? "is-pinned" : ""}`}>
            <div className="session-group-label">{group.label}</div>
            {group.items.map((session) => {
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
                      {working ? <LogoMark size={17} active={!active} /> : <IconMessage2 size={15} />}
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
            })}
          </section>
        ))}
      </div>

      <div className="sidebar-bottom">
        <button
          className="sidebar-bottom-btn"
          onClick={() => {
            setModal({ kind: "memory" });
          }}
        >
          <IconBrain size={16} />
          <span>Memory</span>
        </button>
        <button className="sidebar-bottom-btn" onClick={() => setModal({ kind: "settings" })}>
          <IconSettings size={16} />
          <span>Settings</span>
        </button>
        <button className="sidebar-bottom-btn sidebar-bottom-command" onClick={() => setModal({ kind: "command" })}>
          <IconCommand size={16} />
          <span>Command palette</span>
          <span className="sidebar-shortcut">Ctrl K</span>
        </button>
        <button
          className="sidebar-bottom-btn sidebar-built-on"
          onClick={() => void window.piDesktop.openExternal("https://pi.dev")}
          title={`Built on Pi${appInfo?.piVersion ? ` ${appInfo.piVersion}` : ""} — open pi.dev`}
        >
          <span className="built-on-mark">π</span>
          <span>Built on Pi</span>
          <IconExternalLink size={12} className="built-on-arrow" />
        </button>
        <div className={`sidebar-status ${rpcStatus === "error" || rpcStatus === "exited" ? "is-error" : ""}`} title={rpcStatus}>
          <span className="status-dot" />
          {rpcStatus === "ready"
            ? appInfo?.piRuntime === "embedded"
              ? `Pi runtime · ${appInfo?.piVersion || "embedded"}`
              : "pi connected"
            : rpcStatus === "starting"
              ? "connecting…"
              : rpcStatus}
        </div>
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
