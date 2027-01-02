import React, { useId } from "react";

export interface ProgressBarProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  value: number;
  max?: number;
  label?: React.ReactNode;
  showValue?: boolean;
  valueText?: string;
  className?: string;
  barClassName?: string;
  ariaLabel?: string;
  id?: string;
  /** Render only the track (root) and fill element with consumer classes (class-preserving mode). */
  bare?: boolean;
  /** Fill element tag in bare mode for legacy CSS that targets `span`. */
  barAs?: "div" | "span";
  /** Extra inline styles merged into the fill after its width. */
  barStyle?: React.CSSProperties;
  /** Visual fill percentage override (defaults to value/max). */
  fillPercent?: number;
}

export function ProgressBar({
  value,
  max = 100,
  label,
  showValue = false,
  valueText,
  className = "",
  barClassName = "",
  ariaLabel,
  id,
  bare = false,
  barAs = "div",
  barStyle,
  fillPercent,
  ...rest
}: ProgressBarProps) {
  const autoId = useId();
  const labelId = label ? `${autoId}-label` : undefined;
  const numericMax = max > 0 ? max : 100;
  const numericValue = Number.isFinite(value) ? value : 0;
  const clamped = Math.min(Math.max(numericValue, 0), numericMax);
  const percent = Math.round((clamped / numericMax) * 10000) / 100;
  const widthPercent =
    typeof fillPercent === "number" && Number.isFinite(fillPercent)
      ? Math.max(0, Math.min(100, fillPercent))
      : percent;
  const displayValue = valueText ?? `${Math.round(percent)}%`;
  const trackProps: React.HTMLAttributes<HTMLDivElement> = {
    ...rest,
    id,
    role: rest.role ?? "progressbar",
    "aria-valuemin": rest["aria-valuemin"] ?? 0,
    "aria-valuemax": rest["aria-valuemax"] ?? numericMax,
    "aria-valuenow": rest["aria-valuenow"] ?? Math.round(clamped * 100) / 100,
    "aria-valuetext": rest["aria-valuetext"] ?? valueText,
    "aria-label": rest["aria-label"] ?? (label ? undefined : ariaLabel),
    "aria-labelledby": rest["aria-labelledby"] ?? labelId,
  };

  if (bare) {
    const fillStyle: React.CSSProperties = { width: `${widthPercent}%`, ...barStyle };
    return (
      <div {...trackProps} className={className || undefined}>
        {barAs === "span" ? (
          <span className={barClassName || undefined} style={fillStyle} />
        ) : (
          <div className={barClassName || undefined} style={fillStyle} />
        )}
      </div>
    );
  }

  return (
    <div className={["ui-progress", className].filter(Boolean).join(" ")}>
      {label || showValue ? (
        <div className="ui-progress-head">
          {label ? (
            <span className="ui-progress-label" id={labelId}>
              {label}
            </span>
          ) : (
            <span />
          )}
          {showValue ? <span className="ui-progress-value">{displayValue}</span> : null}
        </div>
      ) : null}
      <div {...trackProps} className="ui-progress-track">
        <div className={["ui-progress-fill", barClassName].filter(Boolean).join(" ")} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
