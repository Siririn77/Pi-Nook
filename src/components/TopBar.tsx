import React, { useMemo } from "react";
import {
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconFolder,
  IconPencil,
  IconCpu,
  IconBolt,
  IconMap,
  IconChevronDown,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf, homeShorten } from "../lib/format";
import { ContextRing } from "./ContextRing";
import { MoreMenu } from "./MoreMenu";

export function TopBar() {
  const activeTitle = useApp((s) => s.activeTitle);
  const sessionName = useApp((s) => s.sessionName);
  const cwd = useApp((s) => s.cwd);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const setSidebarOpen = useApp((s) => s.setSidebarOpen);
  const planState = useApp((s) => s.planState);
  const togglePlanMode = useApp((s) => s.togglePlanMode);
  const model = useApp((s) => s.model);
  const thinkingLevel = useApp((s) => s.thinkingLevel);
  const setModal = useApp((s) => s.setModal);
  const statuses = useApp((s) => s.statuses);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const todoItems = useApp((s) => s.todoItems);
  const stats = useApp((s) => s.stats);
  const appInfo = useApp((s) => s.appInfo);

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
          <small>{homeShorten(cwd, appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, ""))}</small>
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
            onClick={() => setModal({ kind: "plan" })}
            title="View saved plan (F4 / Ctrl+1)"
          >
            <IconMap size={14} />
            <span>Saved plan</span>
          </button>
        )}
        {todoItems.length > 0 && (
          <button
            className="topbar-chip topbar-todo"
            onClick={() => setModal({ kind: "todo" })}
            title="Open todo list (F2 / Ctrl+2)"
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
        {stats?.contextUsage && (
          <button className="context-ring-btn" onClick={() => setModal({ kind: "context" })} title="Open context (Ctrl+4)">
            <ContextRing />
          </button>
        )}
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
        <MoreMenu placement="down" />
      </div>
    </div>
  );
}
