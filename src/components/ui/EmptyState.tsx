import React from "react";

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  message?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  role?: string;
  id?: string;
  titleClassName?: string;
  messageClassName?: string;
  iconClassName?: string;
  actionClassName?: string;
  /** Render consumer-provided classes and nodes directly (class-preserving migration mode). */
  unstyled?: boolean;
  children?: React.ReactNode;
}

export function EmptyState({
  icon,
  title,
  message,
  action,
  className = "",
  role,
  id,
  titleClassName = "",
  messageClassName = "",
  iconClassName = "",
  actionClassName = "",
  unstyled = false,
  children,
}: EmptyStateProps) {
  if (unstyled) {
    return (
      <div id={id} className={className || undefined} role={role}>
        {icon}
        <div className={titleClassName || undefined}>{title}</div>
        {message ? <div className={messageClassName || undefined}>{message}</div> : null}
        {children}
        {action}
      </div>
    );
  }

  return (
    <div id={id} className={["ui-empty-state", className].filter(Boolean).join(" ")} role={role}>
      {icon ? (
        <div className={["ui-empty-icon", iconClassName].filter(Boolean).join(" ")} aria-hidden="true">
          {icon}
        </div>
      ) : null}
      <div className={["ui-empty-title", titleClassName].filter(Boolean).join(" ")}>{title}</div>
      {message ? (
        <div className={["ui-empty-message", messageClassName].filter(Boolean).join(" ")}>{message}</div>
      ) : null}
      {children}
      {action ? (
        <div className={["ui-empty-action", actionClassName].filter(Boolean).join(" ")}>{action}</div>
      ) : null}
    </div>
  );
}
