import React from "react";
import {
  IconAlertTriangle,
  IconChevronRight,
  IconCircle,
  IconCircleCheck,
  IconClipboardList,
  IconMap,
  IconProgress,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { TodoItem } from "../types";

const STATUS_META: Record<TodoItem["status"], { label: string; Icon: typeof IconCircle }> = {
  pending: { label: "Pending", Icon: IconCircle },
  in_progress: { label: "In progress", Icon: IconProgress },
  done: { label: "Done", Icon: IconCircleCheck },
  blocked: { label: "Blocked", Icon: IconAlertTriangle },
};

export function TodoStrip() {
  const items = useApp((s) => s.todoItems);
  const planState = useApp((s) => s.planState);
  const swarmGroups = useApp((s) => s.swarmGroups);
  const setModal = useApp((s) => s.setModal);

  const officeGroups = swarmGroups.filter(
    (group) => group.status === "running" || group.agents.some((agent) => agent.awaitingDecision || agent.status === "running" || agent.status === "queued"),
  );
  const officeAgents = officeGroups.flatMap((group) => group.agents);
  const officeActive = officeAgents.filter((agent) => agent.status === "running" || agent.status === "queued" || agent.awaitingDecision).length;
  const hasPlan = Boolean(planState.plan.trim() || planState.active);
  if (!items.length && !hasPlan && officeAgents.length === 0) return null;

  const done = items.filter((item) => item.status === "done").length;
  const blocked = items.filter((item) => item.status === "blocked").length;
  const currentStep = items.find((item) => item.status === "in_progress")?.title || "";
  const planSteps = planState.plan
    ? planState.plan.split("\n").filter((line) => /^\s*(?:\d+[.)]|[-*])\s+/.test(line)).length
    : 0;
  const planTitle = planState.plan
    ? planState.title || "Implementation plan"
    : planState.active
      ? "Plan mode active"
      : "";
  const awaitingDecision = swarmGroups.reduce(
    (total, group) => total + group.agents.filter((agent) => agent.awaitingDecision).length,
    0,
  );
  const openTodo = () => setModal({ kind: "todo" });

  return (
    <div className="todo-strip-wrap">
      <section
        className={`todo-strip session-strip ${items.length ? "has-tasks" : "has-plan"}`}
        aria-label="Session plan and tasks"
      >
        <div className="todo-strip-head">
          <div className="todo-strip-heading">
            {hasPlan && (
              <button
                type="button"
                className="session-strip-plan"
                onClick={() => setModal({ kind: "plan" })}
                title={`Open plan (F4 / Ctrl+1)${planSteps ? ` · ${planSteps} step${planSteps === 1 ? "" : "s"}` : ""}`}
                aria-label={`Open plan: ${planTitle}`}
              >
                <IconMap size={14} aria-hidden="true" />
                <span className="todo-strip-eyebrow">Plan</span>
                <span className="session-strip-plan-title">{planTitle}</span>
                {planSteps > 0 && (
                  <span className="session-strip-plan-meta">
                    {planSteps} step{planSteps === 1 ? "" : "s"}
                  </span>
                )}
              </button>
            )}
            {hasPlan && items.length > 0 && <span className="session-strip-sep" aria-hidden="true" />}
            {items.length > 0 && (
              <>
                <IconClipboardList size={14} aria-hidden="true" />
                <span className="todo-strip-eyebrow">Tasks</span>
                <span className="todo-strip-count" aria-label={`${done} of ${items.length} done`}>
                  {done}/{items.length}
                </span>
              </>
            )}
            {currentStep && (
              <span className="session-strip-current" title={`Current step: ${currentStep}`}>
                <span className="session-strip-current-label">Current</span>
                <span className="session-strip-current-title">{currentStep}</span>
              </span>
            )}
          </div>
          <div className="todo-strip-head-actions">
            {officeAgents.length > 0 && (
              <button
                type="button"
                className="session-strip-office"
                onClick={() => setModal({ kind: "swarm", payload: { view: "office" } })}
                title={`Open Nook Office — ${officeAgents.length} subagent${officeAgents.length === 1 ? "" : "s"}${officeActive ? `, ${officeActive} active` : ""}`}
                aria-label={`Open Nook Office (${officeAgents.length} subagents)`}
              >
                <span className="session-strip-office-peek" aria-hidden="true">
                  {officeAgents.slice(0, 3).map((agent) => (
                    <span
                      key={`${agent.groupId}:${agent.id}`}
                      className={`session-strip-office-dot status-${agent.awaitingDecision ? "awaiting" : agent.status}`}
                    />
                  ))}
                </span>
                <span>Office</span>
                <span className="session-strip-office-count">{officeActive > 0 ? officeActive : officeAgents.length}</span>
              </button>
            )}
            {awaitingDecision > 0 && (
              <button
                type="button"
                className="session-strip-attention is-decision"
                onClick={() => setModal({ kind: "swarm" })}
                title={`${awaitingDecision} subagent${awaitingDecision === 1 ? "" : "s"} waiting for a decision — open Mission Control (F6)`}
                aria-label={`${awaitingDecision} pending subagent decision${awaitingDecision === 1 ? "" : "s"}`}
              >
                <IconAlertTriangle size={13} aria-hidden="true" />
                <span>Needs decision</span>
                <span className="session-strip-attention-count">{awaitingDecision}</span>
              </button>
            )}
            {blocked > 0 && (
              <button
                type="button"
                className="session-strip-attention"
                onClick={openTodo}
                title={`${blocked} blocked task${blocked === 1 ? "" : "s"} — open task details`}
                aria-label={`${blocked} blocked task${blocked === 1 ? "" : "s"}`}
              >
                <IconAlertTriangle size={13} aria-hidden="true" />
                <span>Blocked</span>
                <span className="session-strip-attention-count">{blocked}</span>
              </button>
            )}
            {items.length > 0 && (
              <button
                type="button"
                className="todo-strip-open"
                onClick={openTodo}
                title="Open task details (F2)"
                aria-label="Open task details"
              >
                <span>Details</span>
                <IconChevronRight size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {items.length > 0 && (
          <ul className="todo-strip-grid">
            {items.map((item) => {
              const meta = STATUS_META[item.status] ?? STATUS_META.pending;
              const StatusIcon = meta.Icon;
              return (
                <li key={item.id} className={`todo-strip-item status-${item.status}`}>
                  <button
                    type="button"
                    className="todo-strip-task"
                    onClick={openTodo}
                    title={`${item.title} — ${meta.label}`}
                    aria-label={`${meta.label}: ${item.title}`}
                  >
                    <span className="todo-strip-status">
                      <StatusIcon size={13} stroke={2} aria-hidden="true" />
                      <span>{meta.label}</span>
                    </span>
                    <span className="todo-strip-title">{item.title}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
