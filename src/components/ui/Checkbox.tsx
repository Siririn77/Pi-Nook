import React, { useId } from "react";

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  className?: string;
  inputClassName?: string;
  labelClassName?: string;
}

export function Checkbox({
  label,
  hint,
  className = "",
  inputClassName = "",
  labelClassName = "",
  id,
  disabled,
  ...inputProps
}: CheckboxProps) {
  const autoId = useId();
  const inputId = id || `${autoId}-checkbox`;
  const hintId = hint ? `${autoId}-hint` : undefined;
  const describedBy = [inputProps["aria-describedby"], hintId].filter(Boolean).join(" ") || undefined;
  const input = (
    <input
      {...inputProps}
      id={inputId}
      type="checkbox"
      className={["ui-checkbox-input", inputClassName].filter(Boolean).join(" ")}
      disabled={disabled}
      aria-describedby={describedBy}
    />
  );

  if (!label && !hint) {
    return <span className={["ui-checkbox", className].filter(Boolean).join(" ")}>{input}</span>;
  }

  return (
    <label className={["ui-checkbox", className].filter(Boolean).join(" ")} htmlFor={inputId}>
      {input}
      <span className="ui-checkbox-copy">
        {label ? <span className={["ui-checkbox-label", labelClassName].filter(Boolean).join(" ")}>{label}</span> : null}
        {hint ? (
          <span className="ui-checkbox-hint" id={hintId}>
            {hint}
          </span>
        ) : null}
      </span>
    </label>
  );
}
