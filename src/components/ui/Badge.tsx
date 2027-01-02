import React from "react";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  children?: React.ReactNode;
}

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: "",
  accent: "badge-accent",
  success: "badge-success",
  warning: "badge-warning",
  danger: "badge-danger",
};

export function Badge({ tone = "neutral", className = "", children, ...rest }: BadgeProps) {
  const toneClass = TONE_CLASS[tone] ?? "";
  return (
    <span {...rest} className={["badge", toneClass, className].filter(Boolean).join(" ")}>
      {children}
    </span>
  );
}
