import React, { useMemo, useState } from "react";
import {
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconLayoutSidebarRightCollapse,
  IconLayoutSidebarRightExpand,
  IconFolder,
  IconPencil,
  IconDots,
  IconDownload,
  IconGitBranch,
  IconSettings,
  IconKeyboard,
  IconInfoCircle,
  IconCommand,
  IconRotateClockwise,
  IconCpu,
  IconBolt,
  IconMap,
  IconChevronDown,
  IconTrash,
  IconTerminal2,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf, formatCost, formatNumber, homeShorten } from "../lib/format";

function ContextRing() {
  const stats = useApp((s) => s.stats);
  const usage = stats?.contextUsage;
  const percent = typeof usage?.percent === "number" ? Math.max(0, Math.min(100, usage.percent)) : 0;
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  const dash = (percent / 100) * circumference;
  return (
    <div
      className="context-ring"
      title={
        usage
          ? `Context ${formatNumber(usage.tokens ?? 0)} / ${formatNumber(usage.contextWindow)} (${usage.percent != null ? usage.percent.toFixed(0) : "?"}%)\nCost ${formatCost(stats?.cost)}`
          : "Context usage unavailable"
      }
    >
      <svg width="24" height="24" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r={radius} fill="none" stroke="var(--hairline-strong)" strokeWidth="2.2" />
        <circle
          cx="12"
          cy="12"
          r={radius}
          fill="none"
          stroke="var(--cobalt)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circumference - dash}`}
          transform="rotate(-90 12 12)"
        />
      </svg>
      <span>{usage?.percent != null ? `${Math.round(usage.percent)}%` : "—"}</span>
    </div>
  );
}

export function TopBar() {
  const activeTitle = useApp((s) => s.activeTitle);
  const sessionName = useApp((s) => s.sessionName);
  const cwd = useApp((s) => s.cwd);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const setSidebarOpen = useApp((s) => s.setSidebarOpen);
  const rightRailOpen = useApp((s) => s.rightRailOpen);
  const setRightRailOpen = useApp((s) => s.setRightRailOpen);
  const planState = useApp((s) => s.planState);
  const togglePlanMode = useApp((s) => s.togglePlanMode);
  const model = useApp((s) => s.model);
  const thinkingLevel = useApp((s) => s.thinkingLevel);
  const setModal = useApp((s) => s.setModal);
  const statuses = useApp((s) => s.statuses);
  const compactSession = useApp((s) => s.compactSession);
  const cloneSession = useApp((s) => s.cloneSession);
  const exportSessionHtml = useApp((s) => s.exportSessionHtml);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const todoItems = useApp((s) => s.todoItems);
  const stats = useApp((s) => s.stats);
  const appInfo = useApp((s) => s.appInfo);

  const [moreOpen, setMoreOpen] = useState(false);

  const planSteps = useMemo(() => {
    if (!planState.plan) return 0;
    return planState.plan
      .split("\n")
      .filter((line) => /^\s*(?:\d+[.)]|[-*])\s+/.test(line)).length;
  }, [planState.plan]);

  const extraStatuses = Object.entries(statuses).filter(([key, value]) => key !== "plan" && value?.trim());
  const todoDone = todoItems.filter((i) => i.status === "done").length;

  return (
    <div className="topbar">
      <div className="topbar-left">
        <button
          className="icon-btn"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          title={sidebarOpen ? "Hide sidebar (Ctrl/Cmd+B)" : "Show sidebar (Ctrl/Cmd+B)"}
          aria-label="Toggle sidebar"
        >
          {sidebarOpen ? <IconLayoutSidebarLeftCollapse size={18} /> : <IconLayoutSidebarLeftExpand size={18} />}
        </button>
        <button
          className="topbar-title"
          onClick={() => {
            if (activeSessionPath || sessionName) setModal({ kind: "rename" });
          }}
          title={sessionName ? "Rename chat" : "Rename chat after first message"}
        >
          <span>{sessionName || activeTitle}</span>
          {(activeSessionPath || sessionName) && <IconPencil size={13} className="topbar-title-edit" />}
        </button>
        <span className="topbar-workspace" title={cwd}>
          <IconFolder size={14} />
          <span>{basenameOf(cwd)}</span>
          <small>{homeShorten(cwd, appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, ""))}</small>
        </span>
        <button
          className={`topbar-chip topbar-plan ${planState.active ? "is-active" : ""}`}
          onClick={() => void togglePlanMode()}
          title={planState.active ? "Plan mode is on — research only. Click to exit." : "Enter plan mode: research only, no edits."}
        >
          <IconMap size={14} />
          <span>{planState.active ? (planSteps ? `Plan · ${planSteps} step${planSteps === 1 ? "" : "s"}` : "Plan mode") : "Plan"}</span>
        </button>
        {!planState.active && planState.plan && (
          <button
            className="topbar-chip topbar-plan-view"
            onClick={() => useApp.getState().setRightRailTab("plan")}
            title="View saved plan"
          >
            <IconMap size={14} />
            <span>Saved plan</span>
          </button>
        )}
        {todoItems.length > 0 && (
          <button
            className="topbar-chip topbar-todo"
            onClick={() => useApp.getState().setRightRailTab("todo")}
            title="Open todo list"
          >
            <span className="todo-chip-dot" />
            <span>
              Todo {todoDone}/{todoItems.length}
            </span>
          </button>
        )}
        {extraStatuses.map(([key, text]) => (
          <span key={key} className="topbar-status-chip" title={text}>
            {text}
          </span>
        ))}
      </div>

      <div className="topbar-right">
        {stats?.contextUsage && <ContextRing />}
        <button className="topbar-chip model-chip" onClick={() => setModal({ kind: "model" })} title="Switch model">
          <IconCpu size={14} />
          <span>{model?.id || "No model"}</span>
          <IconChevronDown size={13} />
        </button>
        <button className="topbar-chip thinking-chip" onClick={() => setModal({ kind: "thinking" })} title="Reasoning level">
          <IconBolt size={14} />
          <span>{thinkingLevel}</span>
          <IconChevronDown size={13} />
        </button>
        <div className="topbar-more-wrap">
          <button className="icon-btn" onClick={() => setMoreOpen((v) => !v)} aria-label="More actions" title="More actions">
            <IconDots size={17} />
          </button>
          {moreOpen && (
            <>
              <div className="popover-backdrop" onClick={() => setMoreOpen(false)} />
              <div className="dropdown-menu">
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    setModal({ kind: "rename" });
                  }}
                >
                  <IconPencil size={14} /> Rename chat
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    void compactSession();
                  }}
                >
                  <IconRotateClockwise size={14} /> Compact context
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    void cloneSession();
                  }}
                >
                  <IconGitBranch size={14} /> Clone session
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    setModal({ kind: "fork" });
                  }}
                >
                  <IconGitBranch size={14} /> Fork from a prompt
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    void exportSessionHtml();
                  }}
                >
                  <IconDownload size={14} /> Export HTML
                </button>
                <div className="popover-divider" />
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    setModal({ kind: "command" });
                  }}
                >
                  <IconCommand size={14} /> Command palette
                  <span className="menu-shortcut">Ctrl K</span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    setModal({ kind: "shortcuts" });
                  }}
                >
                  <IconKeyboard size={14} /> Keyboard shortcuts
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    setModal({ kind: "settings" });
                  }}
                >
                  <IconSettings size={14} /> Settings
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    setModal({ kind: "about" });
                  }}
                >
                  <IconInfoCircle size={14} /> About
                </button>
              </div>
            </>
          )}
        </div>
        <button
          className={`icon-btn ${rightRailOpen ? "is-active" : ""}`}
          onClick={() => setRightRailOpen(!rightRailOpen)}
          title={rightRailOpen ? "Hide panel" : "Show panel"}
          aria-label="Toggle panel"
        >
          {rightRailOpen ? <IconLayoutSidebarRightCollapse size={18} /> : <IconLayoutSidebarRightExpand size={18} />}
        </button>
      </div>
    </div>
  );
}
