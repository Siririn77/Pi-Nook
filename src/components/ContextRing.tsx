import React from "react";
import { useApp } from "../state/store";
import { formatCost, formatNumber } from "../lib/format";

export function ContextRing({ compact = false }: { compact?: boolean }) {
  const stats = useApp((s) => s.stats);
  const usage = stats?.contextUsage;
  const percent = typeof usage?.percent === "number" ? Math.max(0, Math.min(100, usage.percent)) : 0;
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  const dash = (percent / 100) * circumference;
  return (
    <div
      className={`context-ring ${compact ? "is-compact" : ""}`}
      title={
        usage
          ? `Context ${formatNumber(usage.tokens ?? 0)} / ${formatNumber(usage.contextWindow)} (${usage.percent != null ? usage.percent.toFixed(0) : "?"}%)\nCost ${formatCost(stats?.cost)}`
          : "Context usage unavailable"
      }
    >
      <svg width={compact ? 20 : 24} height={compact ? 20 : 24} viewBox="0 0 24 24">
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
