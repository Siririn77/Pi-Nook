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
  disabled?: boolean;
  className?: string;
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
  disabled = false,
  className = "",
  id,
  name,
}: ColorFieldProps) {
  const autoId = useId();
  const inputId = id || `${autoId}-hex`;
  const hintId = hint ? `${autoId}-hint` : undefined;
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft((current) => (normalizeHexColor(current) === normalizeHexColor(value) ? current : value));
  }, [value]);

  const parsedDraft = normalizeHexColor(draft);
  const invalid = parsedDraft === null;
  const safeColor = normalizeHexColor(value) ?? normalizeHexColor(draft) ?? NOCTURNE_TOKEN_DEFAULTS.bg;
  const shownError = error || (invalid ? invalidMessage : "");
  const errorId = shownError ? `${autoId}-error` : undefined;
  const describedBy =
    [hint ? hintId : "", shownError ? errorId : ""].filter(Boolean).join(" ") || undefined;

  const handleHexChange = (next: string) => {
    setDraft(next);
    const normalized = normalizeHexColor(next);
    if (normalized && normalized !== value.toLowerCase()) onChange(normalized);
  };

  return (
    <div className={["ui-color-field", className].filter(Boolean).join(" ")}>
      {label ? (
        <label className="ui-field-label" htmlFor={inputId}>
          {label}
        </label>
      ) : null}
      <div className="ui-color-field-row">
        <input
          type="color"
          className="ui-color-field-swatch"
          value={safeColor}
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            onChange(next);
          }}
          disabled={disabled}
          aria-label={swatchLabel}
        />
        <input
          id={inputId}
          name={name}
          type="text"
          className={["ui-color-field-hex", invalid || error ? "is-invalid" : ""].filter(Boolean).join(" ")}
          value={draft}
          onChange={(event) => handleHexChange(event.target.value)}
          onBlur={() => {
            if (normalizeHexColor(draft) === null) setDraft(value);
          }}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder="#rrggbb"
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
