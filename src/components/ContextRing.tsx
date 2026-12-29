import React from "react";
import { useApp } from "../state/store";
import { formatCost, formatNumber } from "../lib/format";

export function ContextRing({ compact = false }: { compact?: boolean }) {
  const stats = useApp((s) => s.stats);
  const usage = stats?.contextUsage;
  const rawPercent = typeof usage?.percent === "number" && Number.isFinite(usage.percent) ? Math.max(0, Math.min(100, usage.percent)) : null;
  const percent = rawPercent ?? 0;
  const estimated = Boolean(usage?.estimated);
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  const dash = (percent / 100) * circumference;
  const tone = rawPercent != null && rawPercent >= 85 ? "var(--amber)" : "var(--cobalt)";
  const tokensText =
    usage && usage.tokens != null ? `${estimated ? "≈" : ""}${formatNumber(usage.tokens)}` : "—";
  const parts: string[] = [];
  if (usage && rawPercent != null) {
    parts.push(`Context ${tokensText} / ${formatNumber(usage.contextWindow)} (${rawPercent.toFixed(0)}%)`);
    if (usage.tokens != null) parts.push(`${formatNumber(Math.max(0, usage.contextWindow - usage.tokens))} tokens left`);
    parts.push(estimated ? "Estimated — updates after the next model response" : "Live provider usage");
  } else {
    parts.push("Context usage unavailable");
  }
  if (stats?.cost != null) parts.push(`Cost ${formatCost(stats.cost)}`);
  return (
    <div
      className={`context-ring ${compact ? "is-compact" : ""} ${estimated ? "is-estimated" : ""}`}
      title={parts.join("\n")}
      role="img"
      aria-label={usage && rawPercent != null ? `Context ${rawPercent.toFixed(0)}%` : "Context usage unavailable"}
    >
      <svg width={compact ? 20 : 24} height={compact ? 20 : 24} viewBox="0 0 24 24">
        <circle cx="12" cy="12" r={radius} fill="none" stroke="var(--hairline-strong)" strokeWidth="2.2" />
        <circle
          cx="12"
          cy="12"
          r={radius}
          fill="none"
          stroke={tone}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circumference - dash}`}
          transform="rotate(-90 12 12)"
          opacity={estimated ? 0.78 : 1}
        />
      </svg>
      <span>{rawPercent != null ? `${Math.round(rawPercent)}%` : "—"}</span>
    </div>
  );
}
