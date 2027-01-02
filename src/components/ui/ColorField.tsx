import React, { useEffect, useId, useState } from "react";
import { NOCTURNE_TOKEN_DEFAULTS } from "../../lib/theme-spec";

export interface ColorFieldProps {
  label?: React.ReactNode;
  value: string;
  onChange: (value: string) => void;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  invalidMessage?: string;
  swatchLabel?: string;
  /** Accessible name for the hex text input; the visible label still associates via htmlFor. */
  hexAriaLabel?: string;
  /**
   * When false, raw trimmed hex text is forwarded to onChange without adding a
   * leading # or normalizing case; callers own validation (normalizeHexColor can
   * be used when both #RRGGBB and bare RRGGBB should be accepted).
   */
  validate?: boolean;
  disabled?: boolean;
  className?: string;
  labelClassName?: string;
  rowClassName?: string;
  swatchClassName?: string;
  hexClassName?: string;
  hexDir?: "ltr" | "rtl" | "auto";
  maxLength?: number;
  placeholder?: string;
  id?: string;
  name?: string;
}

export function normalizeHexColor(input: string): string | null {
  const trimmed = input.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toLowerCase()}`;
  return null;
}

export function ColorField({
  label,
  value,
  onChange,
  hint,
  error,
  invalidMessage = "Use a 6-digit hex color",
  swatchLabel = "Pick color",
  hexAriaLabel,
  validate = true,
  disabled = false,
  className = "",
  labelClassName = "ui-field-label",
  rowClassName = "ui-color-field-row",
  swatchClassName = "ui-color-field-swatch",
  hexClassName = "ui-color-field-hex",
  hexDir = "ltr",
  maxLength,
  placeholder = "#rrggbb",
  id,
  name,
}: ColorFieldProps) {
  const autoId = useId();
  const inputId = id || `${autoId}-hex`;
  const hintId = hint ? `${autoId}-hint` : undefined;
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    if (!validate) return;
    setDraft((current) => {
      const currentNormalized = normalizeHexColor(current);
      const nextNormalized = normalizeHexColor(value);
      return currentNormalized !== null && currentNormalized === nextNormalized ? current : value;
    });
  }, [value, validate]);

  const parsedDraft = normalizeHexColor(draft);
  const invalid = validate && parsedDraft === null;
  const safeColor =
    normalizeHexColor(value) ?? (validate ? normalizeHexColor(draft) : null) ?? NOCTURNE_TOKEN_DEFAULTS.bg;
  const shownError = error || (invalid ? invalidMessage : "");
  const errorId = shownError ? `${autoId}-error` : undefined;
  const describedBy =
    [hint ? hintId : "", shownError ? errorId : ""].filter(Boolean).join(" ") || undefined;

  const handleHexChange = (next: string) => {
    if (!validate) {
      onChange(next.trim());
      return;
    }
    setDraft(next);
    const normalized = normalizeHexColor(next);
    if (normalized && normalized !== value.toLowerCase()) onChange(normalized);
  };

  return (
    <div className={["ui-color-field", className].filter(Boolean).join(" ")}>
      {label ? (
        <label className={labelClassName || undefined} htmlFor={inputId}>
          {label}
        </label>
      ) : null}
      <div className={rowClassName || undefined}>
        <input
          type="color"
          className={swatchClassName || undefined}
          value={safeColor}
          onChange={(event) => {
            const next = event.target.value.toLowerCase();
            if (validate) setDraft(next);
            onChange(next);
          }}
          disabled={disabled}
          aria-label={swatchLabel}
        />
        <input
          id={inputId}
          name={name}
          type="text"
          dir={hexDir}
          className={[hexClassName, invalid || error ? "is-invalid" : ""].filter(Boolean).join(" ")}
          value={validate ? draft : value}
          onChange={(event) => handleHexChange(event.target.value)}
          onBlur={() => {
            if (validate && normalizeHexColor(draft) === null) setDraft(value);
          }}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          maxLength={maxLength}
          aria-label={hexAriaLabel}
          aria-invalid={invalid || Boolean(error)}
          aria-describedby={describedBy}
        />
      </div>
      {hint ? (
        <div className="ui-field-hint" id={hintId}>
          {hint}
        </div>
      ) : null}
      {shownError ? (
        <div className="ui-field-error" id={errorId} role="alert">
          {shownError}
        </div>
      ) : null}
    </div>
  );
}
