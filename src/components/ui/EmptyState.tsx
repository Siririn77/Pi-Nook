import React from "react";

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  message?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  role?: string;
  children?: React.ReactNode;
}

export function EmptyState({ icon, title, message, action, className = "", role, children }: EmptyStateProps) {
  return (
    <div className={["ui-empty-state", className].filter(Boolean).join(" ")} role={role}>
      {icon ? (
        <div className="ui-empty-icon" aria-hidden="true">
          {icon}
        </div>
      ) : null}
      <div className="ui-empty-title">{title}</div>
      {message ? <div className="ui-empty-message">{message}</div> : null}
      {children}
      {action ? <div className="ui-empty-action">{action}</div> : null}
    </div>
  );
}
