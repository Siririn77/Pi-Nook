import React, { useEffect, useRef, useState } from "react";
import {
  IconBrain,
  IconChevronDown,
  IconDatabase,
  IconFolder,
  IconGitBranch,
  IconListCheck,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf } from "../lib/format";
import { effectiveContextBudget } from "../lib/context";

interface ComposerContextMenuProps {
  disabled?: boolean;
}

export function ComposerContextMenu({ disabled = false }: ComposerContextMenuProps) {
  const cwd = useApp((s) => s.cwd);
  const gitInfo = useApp((s) => s.gitInfo);
  const todoItems = useApp((s) => s.todoItems);
  const stats = useApp((s) => s.stats);
  const model = useApp((s) => s.model);
  const compactionSettings = useApp((s) => s.compactionSettings);
  const setModal = useApp((s) => s.setModal);
  const chooseWorkspace = useApp((s) => s.chooseWorkspace);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const workspaceName = basenameOf(cwd);
  const gitBranch = gitInfo?.isRepo ? (gitInfo.detached ? "HEAD" : gitInfo.branch) : "Not a repo";
  const gitDirty = Boolean(gitInfo?.isRepo && gitInfo.changedCount > 0);
  const gitMeta = gitDirty ? `${gitBranch} · ${gitInfo?.changedCount}` : gitBranch;
  const todoDone = todoItems.filter((item) => item.status === "done").length;
  const todoMeta = todoItems.length > 0 ? `${todoDone}/${todoItems.length}` : "Empty";

  const usage = stats?.contextUsage;
  const budget = effectiveContextBudget(model, compactionSettings, usage?.contextWindow);
  const limit = budget.limit || budget.window;
  const rawPercent =
    usage && typeof usage.tokens === "number" && limit > 0
      ? (usage.tokens / limit) * 100
      : typeof usage?.percent === "number"
        ? usage.percent
        : null;
  const contextMeta = rawPercent != null ? `${Math.round(Math.max(0, Math.min(100, rawPercent)))}%` : "Usage";

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => itemRefs.current[0]?.focus());
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const focusItem = (index: number) => {
    const count = itemRefs.current.length;
    if (count === 0) return;
    const next = ((index % count) + count) % count;
    itemRefs.current[next]?.focus();
  };

  const run = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <div ref={wrapRef} className="composer-context-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="composer-chip composer-chip-workspace"
        onClick={() => setOpen((value) => !value)}
        title={`Workspace & session · ${cwd}`}
        aria-label={`Session context: ${workspaceName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
      >
        <IconFolder size={14} />
        <span className="composer-chip-label">{workspaceName}</span>
        <IconChevronDown size={12} />
      </button>
      {open && (
        <div className="dropdown-menu composer-context-menu" role="menu" aria-label="Session context">
          <div className="composer-context-head">Session</div>
          <button
            ref={(element) => {
              itemRefs.current[0] = element;
            }}
            type="button"
            className="context-menu-item"
            role="menuitem"
            onClick={() => run(() => void chooseWorkspace())}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusItem(1);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                focusItem(4);
              } else if (event.key === "Home") {
                event.preventDefault();
                focusItem(0);
              } else if (event.key === "End") {
                event.preventDefault();
                focusItem(4);
              } else if (event.key === "Tab") {
                setOpen(false);
              }
            }}
            title={`Change workspace · ${cwd}`}
          >
            <IconFolder size={15} />
            <span className="context-menu-label">Workspace</span>
            <span className="context-menu-meta">{workspaceName}</span>
          </button>
          <button
            ref={(element) => {
              itemRefs.current[1] = element;
            }}
            type="button"
            className="context-menu-item"
            role="menuitem"
            onClick={() => run(() => setModal({ kind: "git" }))}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusItem(2);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                focusItem(0);
              } else if (event.key === "Home") {
                event.preventDefault();
                focusItem(0);
              } else if (event.key === "End") {
                event.preventDefault();
                focusItem(4);
              } else if (event.key === "Tab") {
                setOpen(false);
              }
            }}
            title="Open Git repository (Ctrl+5)"
          >
            <IconGitBranch size={15} />
            <span className="context-menu-label">Git</span>
            <span className="context-menu-meta">{gitMeta}</span>
          </button>
          <button
            ref={(element) => {
              itemRefs.current[2] = element;
            }}
            type="button"
            className="context-menu-item"
            role="menuitem"
            onClick={() => run(() => setModal({ kind: "context" }))}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusItem(3);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                focusItem(1);
              } else if (event.key === "Home") {
                event.preventDefault();
                focusItem(0);
              } else if (event.key === "End") {
                event.preventDefault();
                focusItem(4);
              } else if (event.key === "Tab") {
                setOpen(false);
              }
            }}
            title="Context usage & compaction (Ctrl+4)"
          >
            <IconDatabase size={15} />
            <span className="context-menu-label">Context</span>
            <span className="context-menu-meta">{contextMeta}</span>
          </button>
          <button
            ref={(element) => {
              itemRefs.current[3] = element;
            }}
            type="button"
            className="context-menu-item"
            role="menuitem"
            onClick={() => run(() => setModal({ kind: "todo" }))}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusItem(4);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                focusItem(2);
              } else if (event.key === "Home") {
                event.preventDefault();
                focusItem(0);
              } else if (event.key === "End") {
                event.preventDefault();
                focusItem(4);
              } else if (event.key === "Tab") {
                setOpen(false);
              }
            }}
            title="Open todo list (F2 / Ctrl+2)"
          >
            <IconListCheck size={15} />
            <span className="context-menu-label">Todo</span>
            <span className="context-menu-meta">{todoMeta}</span>
          </button>
          <button
            ref={(element) => {
              itemRefs.current[4] = element;
            }}
            type="button"
            className="context-menu-item"
            role="menuitem"
            onClick={() => run(() => setModal({ kind: "memory" }))}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusItem(0);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                focusItem(3);
              } else if (event.key === "Home") {
                event.preventDefault();
                focusItem(0);
              } else if (event.key === "End") {
                event.preventDefault();
                focusItem(4);
              } else if (event.key === "Tab") {
                setOpen(false);
              }
            }}
            title="Open memory (Ctrl+3)"
          >
            <IconBrain size={15} />
            <span className="context-menu-label">Memory</span>
            <span className="context-menu-meta">Ctrl 3</span>
          </button>
        </div>
      )}
    </div>
  );
}
