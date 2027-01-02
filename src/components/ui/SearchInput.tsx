import React, { useCallback, useRef, useState } from "react";
import { IconSearch, IconX } from "@tabler/icons-react";

export interface SearchInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "className" | "value" | "defaultValue" | "onChange"> {
  className?: string;
  inputClassName?: string;
  value?: string;
  defaultValue?: string;
  onChange?: React.ChangeEventHandler<HTMLInputElement>;
  onValueChange?: (value: string) => void;
  onClear?: () => void;
  clearLabel?: string;
  /** External ref to the underlying input (focus/selection/useDialogFocus). */
  inputRef?: React.Ref<HTMLInputElement>;
  /** Optional class for the leading icon when a legacy skin styles it. */
  iconClassName?: string;
  iconSize?: number;
  /** Optional class for the clear button when a legacy skin styles it. */
  clearClassName?: string;
  clearIconSize?: number;
  /** Hide the built-in clear affordance for sites without one. */
  showClear?: boolean;
  /** Attributes (role/aria/data) applied to the wrapper element. */
  containerProps?: React.HTMLAttributes<HTMLDivElement>;
  /** Render only consumer-provided classes (class-preserving migration mode). */
  unstyled?: boolean;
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
  inputRef,
  iconClassName = "",
  iconSize = 14,
  clearClassName = "",
  clearIconSize = 13,
  showClear = true,
  containerProps,
  unstyled = false,
  disabled,
  placeholder,
  type = "search",
  ...inputProps
}: SearchInputProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue ?? "");
  const internalRef = useRef<HTMLInputElement | null>(null);
  const currentValue = value !== undefined ? value : uncontrolled;

  const setInputRef = useCallback(
    (node: HTMLInputElement | null) => {
      internalRef.current = node;
      if (typeof inputRef === "function") inputRef(node);
      else if (inputRef && typeof inputRef === "object") {
        (inputRef as { current: HTMLInputElement | null }).current = node;
      }
    },
    [inputRef],
  );

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (value === undefined) setUncontrolled(event.target.value);
    onChange?.(event);
    onValueChange?.(event.target.value);
  };

  const handleClear = () => {
    if (disabled) return;
    const input = internalRef.current;
    if (input) {
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (nativeSetter) nativeSetter.call(input, "");
      else input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus({ preventScroll: true });
      onClear?.();
      return;
    }
    if (value === undefined) setUncontrolled("");
    onValueChange?.("");
    onClear?.();
  };

  const { className: containerClassName = "", ...wrapperProps } = containerProps || {};
  const wrapperClass = (unstyled ? ["", className, containerClassName] : ["ui-search", className, containerClassName])
    .filter(Boolean)
    .join(" ");
  const iconClass = (unstyled ? ["", iconClassName] : ["ui-search-icon", iconClassName]).filter(Boolean).join(" ");
  const inputClass = (unstyled ? ["", inputClassName] : ["ui-search-input", inputClassName])
    .filter(Boolean)
    .join(" ");
  const clearClass = (unstyled ? ["", clearClassName] : ["ui-search-clear", clearClassName])
    .filter(Boolean)
    .join(" ");

  return (
    <div {...wrapperProps} className={wrapperClass || undefined}>
      <IconSearch size={iconSize} className={iconClass || undefined} aria-hidden="true" />
      <input
        {...inputProps}
        ref={setInputRef}
        type={type}
        className={inputClass || undefined}
        value={currentValue}
        onChange={handleChange}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={inputProps.spellCheck ?? false}
        autoComplete={inputProps.autoComplete ?? "off"}
      />
      {showClear && currentValue ? (
        <button
          type="button"
          className={clearClass || undefined}
          onClick={handleClear}
          disabled={disabled}
          aria-label={clearLabel}
          title={clearLabel}
        >
          <IconX size={clearIconSize} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
