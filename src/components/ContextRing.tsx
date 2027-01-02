import React from "react";
import { useApp } from "../state/store";
import { formatCost, formatNumber } from "../lib/format";
import { effectiveContextBudget } from "../lib/context";
import { useI18n } from "../lib/i18n";
import { Spinner } from "./Spinner";

function useContextRingState() {
  const stats = useApp((s) => s.stats);
  const model = useApp((s) => s.model);
  const compactionSettings = useApp((s) => s.compactionSettings);
  const autoCompactionEnabled = useApp((s) => s.autoCompactionEnabled);
  const usage = stats?.contextUsage;
  const budget = effectiveContextBudget(model, compactionSettings, usage?.contextWindow);
  const limit = budget.limit || budget.window;
  const tokens = usage && typeof usage.tokens === "number" && Number.isFinite(usage.tokens) ? usage.tokens : null;
  const rawPercent =
    tokens != null && limit > 0
      ? (tokens / limit) * 100
      : typeof usage?.percent === "number" && Number.isFinite(usage.percent)
        ? Math.max(0, Math.min(100, usage.percent))
        : null;
  const percent = rawPercent != null ? Math.max(0, Math.min(100, rawPercent)) : 0;
  const estimated = Boolean(usage?.estimated);
  const tone = rawPercent != null && rawPercent >= 85 ? "var(--amber)" : "var(--cobalt)";
  const tokensText = tokens != null ? `${estimated ? "≈" : ""}${formatNumber(tokens)}` : "—";
  return { stats, autoCompactionEnabled, budget, limit, tokens, rawPercent, percent, estimated, tone, tokensText };
}

export function ContextRing({ compact = false, compacting = false }: { compact?: boolean; compacting?: boolean }) {
  const { t } = useI18n();
  const { stats, autoCompactionEnabled, budget, limit, tokens, rawPercent, percent, estimated, tone, tokensText } =
    useContextRingState();
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  const dash = (percent / 100) * circumference;
  const parts: string[] = [];
  if (limit > 0) {
    const percentText = rawPercent != null ? `${rawPercent.toFixed(1)}%` : "—";
    parts.push(t("contextRing.context", { tokens: tokensText, limit: formatNumber(limit), percent: percentText }));
    if (tokens != null) {
      parts.push(t("contextRing.tokensLeft", { tokens: formatNumber(Math.max(0, limit - tokens)) }));
    }
    if (budget.window > 0) {
      const windowNote = budget.hasSettings
        ? t("contextRing.modelWindowAuto", {
            window: formatNumber(budget.window),
            reserve: formatNumber(budget.reserveTokens),
            state: autoCompactionEnabled ? t("contextRing.on") : t("contextRing.off"),
          })
        : t("contextRing.modelWindowFull", { window: formatNumber(budget.window) });
      parts.push(windowNote);
    }
    if (estimated) parts.push(t("contextRing.estimatedNote"));
    else parts.push(t("contextRing.liveUsage"));
  } else {
    parts.push(t("contextRing.unavailable"));
  }
  if (stats?.cost != null) parts.push(t("contextRing.cost", { cost: formatCost(stats.cost) }));
  if (compacting) parts.push(t("contextRing.compactingNote"));
  return (
    <div
      className={`context-ring ${compact ? "is-compact" : ""} ${estimated ? "is-estimated" : ""} ${compacting ? "is-compacting" : ""}`.trim()}
      title={parts.join("\n")}
      role="img"
      aria-label={
        compacting
          ? t("contextRing.compactingAria")
          : rawPercent != null
            ? t("contextRing.percentAria", { percent: rawPercent.toFixed(0) })
            : t("contextRing.unavailable")
      }
      aria-busy={compacting || undefined}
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
      {compacting ? <Spinner size={compact ? 11 : 13} /> : <span>{rawPercent != null ? `${Math.round(rawPercent)}%` : "—"}</span>}
    </div>
  );
}

export function ContextMeterBar({ compacting = false }: { compacting?: boolean }) {
  const { rawPercent, percent, estimated, tone } = useContextRingState();
  return (
    <span
      className={`composer-context-meter ${estimated ? "is-estimated" : ""} ${compacting ? "is-compacting" : ""}`.trim()}
      aria-hidden="true"
      data-percent={rawPercent != null ? rawPercent.toFixed(1) : ""}
    >
      <span className="composer-context-meter-fill" style={{ width: `${percent}%`, background: tone }} />
    </span>
  );
}
