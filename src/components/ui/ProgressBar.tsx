import React, { useId } from "react";

export interface ProgressBarProps {
  value: number;
  max?: number;
  label?: React.ReactNode;
  showValue?: boolean;
  valueText?: string;
  className?: string;
  barClassName?: string;
  ariaLabel?: string;
  id?: string;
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
}: ProgressBarProps) {
  const autoId = useId();
  const labelId = label ? `${autoId}-label` : undefined;
  const numericMax = max > 0 ? max : 100;
  const numericValue = Number.isFinite(value) ? value : 0;
  const clamped = Math.min(Math.max(numericValue, 0), numericMax);
  const percent = Math.round((clamped / numericMax) * 10000) / 100;
  const displayValue = valueText ?? `${Math.round(percent)}%`;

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
      <div
        id={id}
        className="ui-progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={numericMax}
        aria-valuenow={Math.round(clamped * 100) / 100}
        aria-valuetext={valueText}
        aria-label={label ? undefined : ariaLabel}
        aria-labelledby={labelId}
      >
        <div className={["ui-progress-fill", barClassName].filter(Boolean).join(" ")} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
