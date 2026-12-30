import React, { useEffect, useRef, useState } from "react";
import {
  IconBrain,
  IconChevronDown,
  IconDatabase,
  IconFolder,
  IconGitBranch,
  IconHistory,
  IconListCheck,
  IconMap,
  IconSearch,
  IconSitemap,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf } from "../lib/format";
import { effectiveContextBudget } from "../lib/context";

interface ComposerContextMenuProps {
  disabled?: boolean;
}

interface ContextMenuItem {
  id: string;
  label: string;
  meta: string;
  title: string;
  icon: React.ReactNode;
  action: () => void;
}

export function ComposerContextMenu({ disabled = false }: ComposerContextMenuProps) {
  const cwd = useApp((s) => s.cwd);
  const gitInfo = useApp((s) => s.gitInfo);
  const planState = useApp((s) => s.planState);
  const todoItems = useApp((s) => s.todoItems);
  const stats = useApp((s) => s.stats);
  const model = useApp((s) => s.model);
  const compactionSettings = useApp((s) => s.compactionSettings);
  const swarmGroups = useApp((s) => s.swarmGroups);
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
  const planSteps = planState.plan
    ? planState.plan.split("\n").filter((line) => /^\s*(?:\d+[.)]|[-*])\s+/.test(line)).length
    : 0;
  const planMeta = planState.plan ? `${planSteps} step${planSteps === 1 ? "" : "s"}` : planState.active ? "Active" : "None";
  const runningSwarms = swarmGroups.filter((group) => group.status === "running").length;
  const swarmMeta = runningSwarms > 0 ? `${runningSwarms} running` : "F6";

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

  const items: ContextMenuItem[] = [
    {
      id: "workspace",
      label: "Workspace",
      meta: workspaceName,
      title: `Change workspace · ${cwd}`,
      icon: <IconFolder size={15} />,
      action: () => void chooseWorkspace(),
    },
    {
      id: "plan",
      label: "Plan",
      meta: planMeta,
      title: "Open plan (F4 / Ctrl+1)",
      icon: <IconMap size={15} />,
      action: () => setModal({ kind: "plan" }),
    },
    {
      id: "git",
      label: "Git",
      meta: gitMeta,
      title: "Open Git repository (Ctrl+5)",
      icon: <IconGitBranch size={15} />,
      action: () => setModal({ kind: "git" }),
    },
    {
      id: "context",
      label: "Context",
      meta: contextMeta,
      title: "Context usage & compaction (Ctrl+4)",
      icon: <IconDatabase size={15} />,
      action: () => setModal({ kind: "context" }),
    },
    {
      id: "todo",
      label: "Todo",
      meta: todoMeta,
      title: "Open todo list (F2 / Ctrl+2)",
      icon: <IconListCheck size={15} />,
      action: () => setModal({ kind: "todo" }),
    },
    {
      id: "memory",
      label: "Memory",
      meta: "Ctrl 3",
      title: "Open memory (Ctrl+3)",
      icon: <IconBrain size={15} />,
      action: () => setModal({ kind: "memory" }),
    },
    {
      id: "recall",
      label: "Recall",
      meta: "Search",
      title: "Search all chats (Ctrl+Shift+F)",
      icon: <IconSearch size={15} />,
      action: () => setModal({ kind: "recall" }),
    },
    {
      id: "rewind",
      label: "Rewind",
      meta: "Ctrl 6",
      title: "Open file checkpoints (Ctrl+6)",
      icon: <IconHistory size={15} />,
      action: () => setModal({ kind: "rewind" }),
    },
    {
      id: "swarm",
      label: "Swarm",
      meta: swarmMeta,
      title: "Open Swarm Mission Control (F6)",
      icon: <IconSitemap size={15} />,
      action: () => setModal({ kind: "swarm" }),
    },
  ];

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

  const onItemKeyDown = (event: React.KeyboardEvent, index: number) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(index + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusItem(items.length - 1);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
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
          {items.map((item, index) => (
            <button
              key={item.id}
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              type="button"
              className="context-menu-item"
              role="menuitem"
              onClick={() => run(item.action)}
              onKeyDown={(event) => onItemKeyDown(event, index)}
              title={item.title}
            >
              {item.icon}
              <span className="context-menu-label">{item.label}</span>
              <span className="context-menu-meta">{item.meta}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
