import React, { useId } from "react";

export interface RangeFieldProps {
  label?: React.ReactNode;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  showValue?: boolean;
  formatValue?: (value: number) => string;
  hint?: React.ReactNode;
  disabled?: boolean;
  className?: string;
  id?: string;
  name?: string;
  ariaLabel?: string;
}

export function RangeField({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  showValue = true,
  formatValue,
  hint,
  disabled = false,
  className = "",
  id,
  name,
  ariaLabel,
}: RangeFieldProps) {
  const autoId = useId();
  const inputId = id || `${autoId}-range`;
  const hintId = hint ? `${autoId}-hint` : undefined;
  const displayValue = formatValue ? formatValue(value) : String(value);

  return (
    <div className={["ui-range-field", className].filter(Boolean).join(" ")}>
      {label || showValue ? (
        <div className="ui-range-head">
          {label ? (
            <label className="ui-field-label" htmlFor={inputId}>
              {label}
            </label>
          ) : (
            <span />
          )}
          {showValue ? <span className="ui-range-value">{displayValue}</span> : null}
        </div>
      ) : null}
      <input
        id={inputId}
        name={name}
        type="range"
        className="ui-range-input"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-label={label ? undefined : ariaLabel}
        aria-describedby={hintId}
      />
      {hint ? (
        <div className="ui-field-hint" id={hintId}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}
