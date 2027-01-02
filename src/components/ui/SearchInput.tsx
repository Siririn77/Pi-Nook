import React, { useRef, useState } from "react";
import { IconSearch, IconX } from "@tabler/icons-react";

export interface SearchInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "className" | "value" | "defaultValue" | "onChange"> {
  className?: string;
  inputClassName?: string;
  value?: string;
  defaultValue?: string;
  onChange?: React.ChangeEventHandler<HTMLInputElement>;
  onValueChange?: (value: string) => void;
  onClear?: () => void;
  clearLabel?: string;
}

export function SearchInput({
  className = "",
  inputClassName = "",
  value,
  defaultValue,
  onChange,
  onValueChange,
  onClear,
  clearLabel = "Clear search",
  disabled,
  placeholder,
  ...inputProps
}: SearchInputProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue ?? "");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const currentValue = value !== undefined ? value : uncontrolled;

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (value === undefined) setUncontrolled(event.target.value);
    onChange?.(event);
    onValueChange?.(event.target.value);
  };

  const handleClear = () => {
    if (disabled) return;
    const input = inputRef.current;
    if (input) {
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (nativeSetter) nativeSetter.call(input, "");
      else input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      onClear?.();
      return;
    }
    if (value === undefined) setUncontrolled("");
    onValueChange?.("");
    onClear?.();
  };

  return (
    <div className={["ui-search", className].filter(Boolean).join(" ")}>
      <IconSearch size={14} className="ui-search-icon" aria-hidden="true" />
      <input
        {...inputProps}
        ref={inputRef}
        type="search"
        className={["ui-search-input", inputClassName].filter(Boolean).join(" ")}
        value={currentValue}
        onChange={handleChange}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={inputProps.spellCheck ?? false}
        autoComplete={inputProps.autoComplete ?? "off"}
      />
      {currentValue ? (
        <button
          type="button"
          className="ui-search-clear"
          onClick={handleClear}
          disabled={disabled}
          aria-label={clearLabel}
          title={clearLabel}
        >
          <IconX size={13} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
