import React from "react";
import {
  IconAlertTriangle,
  IconChevronRight,
  IconCircle,
  IconCircleCheck,
  IconClipboardList,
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
  const setModal = useApp((s) => s.setModal);
  if (!items.length) return null;

  const done = items.filter((item) => item.status === "done").length;
  const openTodo = () => setModal({ kind: "todo" });

  return (
    <div className="todo-strip-wrap">
      <section className="todo-strip" aria-label="Task list">
        <div className="todo-strip-head">
          <div className="todo-strip-heading">
            <IconClipboardList size={14} aria-hidden="true" />
            <span className="todo-strip-eyebrow">Tasks</span>
            <span className="todo-strip-count" aria-label={`${done} of ${items.length} done`}>
              {done}/{items.length}
            </span>
          </div>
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
        </div>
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
      </section>
    </div>
  );
}
