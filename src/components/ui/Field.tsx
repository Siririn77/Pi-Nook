import React, { useId } from "react";

export interface FieldInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  className?: string;
}

export interface FieldProps {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  htmlFor?: string;
  className?: string;
  children?: React.ReactNode;
  inputProps?: FieldInputProps;
}

export function Field({ label, hint, error, htmlFor, className = "", children, inputProps }: FieldProps) {
  const autoId = useId();
  const hintId = `${autoId}-hint`;
  const errorId = `${autoId}-error`;
  const inputId = inputProps?.id || htmlFor || (inputProps ? `${autoId}-input` : undefined);
  const labelClass = "ui-field-label";
  const hintNode = hint ? (
    <div className="ui-field-hint" id={hintId}>
      {hint}
    </div>
  ) : null;
  const errorNode = error ? (
    <div className="ui-field-error" id={errorId} role="alert">
      {error}
    </div>
  ) : null;

  let control: React.ReactNode = children;
  if (inputProps) {
    const { className: inputClassName = "", ...restInput } = inputProps;
    const describedBy =
      [restInput["aria-describedby"], hint ? hintId : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined;
    control = (
      <input
        {...restInput}
        id={inputId}
        className={["text-input", inputClassName].filter(Boolean).join(" ")}
        aria-invalid={error ? true : restInput["aria-invalid"]}
        aria-describedby={describedBy}
      />
    );
  }

  return (
    <div className={["ui-field", className].filter(Boolean).join(" ")}>
      {label ? (
        inputId ? (
          <label className={labelClass} htmlFor={inputId}>
            {label}
          </label>
        ) : (
          <span className={labelClass}>{label}</span>
        )
      ) : null}
      {control}
      {hintNode}
      {errorNode}
    </div>
  );
}
