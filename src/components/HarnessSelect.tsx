import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconCheck, IconChevronDown } from "@tabler/icons-react";
import { isComposingEvent } from "../lib/keyboard";

export interface HarnessSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface HarnessSelectProps {
  value: string;
  options: HarnessSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
  placeholder?: string;
  menuLabel?: string;
  placement?: "auto" | "up" | "down";
  id?: string;
  [dataAttr: `data-${string}`]: string | undefined;
}

const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;
const MENU_MAX_HEIGHT = 340;
const MENU_MAX_WIDTH = 380;

export function HarnessSelect({
  value,
  options,
  onChange,
  ariaLabel,
  className = "",
  disabled = false,
  placeholder,
  menuLabel,
  placement = "auto",
  id,
  ...rest
}: HarnessSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({
    position: "fixed",
    left: 0,
    top: 0,
    visibility: "hidden",
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const baseId = useMemo(() => `harness-select-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`, [reactId]);
  const listboxId = `${baseId}-listbox`;

  const selectedIndex = useMemo(() => options.findIndex((option) => option.value === value), [options, value]);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const dataAttributes = useMemo(() => {
    const attrs: Record<string, string> = {};
    for (const [key, entry] of Object.entries(rest)) {
      if (key.startsWith("data-") && typeof entry === "string") attrs[key] = entry;
    }
    return attrs;
  }, [rest]);

  const firstEnabledIndex = useCallback(() => {
    for (let index = 0; index < options.length; index += 1) {
      if (!options[index].disabled) return index;
    }
    return -1;
  }, [options]);

  const lastEnabledIndex = useCallback(() => {
    for (let index = options.length - 1; index >= 0; index -= 1) {
      if (!options[index].disabled) return index;
    }
    return -1;
  }, [options]);

  const moveActive = useCallback(
    (current: number, delta: 1 | -1) => {
      const count = options.length;
      if (count === 0) return -1;
      let index = current;
      if (index < 0 || index >= count) index = delta > 0 ? -1 : count;
      for (let step = 0; step < count; step += 1) {
        index = (index + delta + count) % count;
        if (!options[index].disabled) return index;
      }
      return -1;
    },
    [options],
  );

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    setActiveIndex(-1);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const openMenu = useCallback(
    (preferEnd = false) => {
      if (disabled) return;
      let index = selectedIndex;
      if (index < 0 || options[index]?.disabled) {
        index = preferEnd ? lastEnabledIndex() : firstEnabledIndex();
      }
      setActiveIndex(index);
      setMenuStyle({ position: "fixed", left: 0, top: 0, visibility: "hidden" });
      setOpen(true);
    },
    [disabled, firstEnabledIndex, lastEnabledIndex, options, selectedIndex],
  );

  const chooseOption = useCallback(
    (index: number) => {
      const option = options[index];
      if (!option || option.disabled) return;
      triggerRef.current?.focus();
      setOpen(false);
      setActiveIndex(-1);
      if (option.value !== value) onChange(option.value);
    },
    [onChange, options, value],
  );

  useEffect(() => {
    if (disabled && open) closeMenu(false);
  }, [closeMenu, disabled, open]);

  useEffect(() => {
    if (!open) return;
    if (activeIndex < 0 || activeIndex >= options.length || options[activeIndex]?.disabled) {
      if (selectedIndex >= 0 && !options[selectedIndex]?.disabled) setActiveIndex(selectedIndex);
      else setActiveIndex(firstEnabledIndex());
    }
  }, [activeIndex, firstEnabledIndex, open, options, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) return;
      closeMenu(false);
    };
    const onWindowBlur = () => closeMenu(false);
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [closeMenu, open]);

  const reposition = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const margin = VIEWPORT_MARGIN;
    const gap = MENU_GAP;
    const naturalWidth = menu.getBoundingClientRect().width;
    const maxWidth = Math.min(MENU_MAX_WIDTH, Math.max(120, viewportWidth - margin * 2));
    const width = Math.min(Math.max(naturalWidth, rect.width), maxWidth);
    const naturalHeight = menu.scrollHeight + 2;
    const maxHeightCap = Math.min(MENU_MAX_HEIGHT, Math.max(48, viewportHeight - margin * 2));
    const spaceDown = viewportHeight - rect.bottom - gap - margin;
    const spaceUp = rect.top - gap - margin;
    let direction: "up" | "down";
    if (placement === "up") direction = "up";
    else if (placement === "down") direction = "down";
    else direction = spaceDown >= Math.min(naturalHeight, maxHeightCap) || spaceDown >= spaceUp ? "down" : "up";
    const available = Math.max(48, direction === "down" ? spaceDown : spaceUp);
    const maxHeight = Math.max(48, Math.min(naturalHeight, available, maxHeightCap));
    const height = Math.min(naturalHeight, maxHeight);
    const rtl = typeof getComputedStyle === "function" && getComputedStyle(trigger).direction === "rtl";
    let left = rtl ? rect.right - width : rect.left;
    if (left + width > viewportWidth - margin) left = viewportWidth - margin - width;
    if (left < margin) left = margin;
    let top = direction === "down" ? rect.bottom + gap : rect.top - gap - height;
    if (top < margin) top = margin;
    if (top + height > viewportHeight - margin) top = Math.max(margin, viewportHeight - margin - height);
    setMenuStyle({
      position: "fixed",
      left: Math.round(left),
      top: Math.round(top),
      minWidth: Math.round(Math.min(maxWidth, Math.max(120, rect.width))),
      maxWidth: Math.round(maxWidth),
      maxHeight: Math.round(maxHeight),
      visibility: "visible",
    });
  }, [placement]);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
  }, [open, reposition, options.length, value]);

  useEffect(() => {
    if (!open) return;
    const onViewportChange = (event: Event) => {
      if (event.type === "scroll" && event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      reposition();
    };
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, reposition]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const menu = menuRef.current;
    const option = menu?.querySelector<HTMLElement>(`#${baseId}-opt-${activeIndex}`);
    if (!menu || !option) return;
    const optionTop = option.offsetTop;
    const optionBottom = optionTop + option.offsetHeight;
    if (optionTop < menu.scrollTop) menu.scrollTop = optionTop;
    else if (optionBottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = optionBottom - menu.clientHeight;
  }, [activeIndex, baseId, open]);

  const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const { key } = event;
    if (key === "Enter" && isComposingEvent(event)) return;
    if (!open) {
      if (key === "Enter" || key === " " || key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        openMenu(key === "ArrowUp");
      }
      return;
    }
    if (key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((current) => moveActive(current, 1));
    } else if (key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((current) => moveActive(current, -1));
    } else if (key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex(firstEnabledIndex());
    } else if (key === "End") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex(lastEnabledIndex());
    } else if (key === "Enter" || key === " ") {
      event.preventDefault();
      event.stopPropagation();
      if (activeIndex >= 0) chooseOption(activeIndex);
    } else if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    } else if (key === "Tab") {
      closeMenu(false);
    }
  };

  const triggerClassName = `harness-select harness-select-trigger ${open ? "is-open" : ""} ${className}`.trim();
  const displayLabel = selectedOption?.label ?? placeholder ?? value;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        value={value}
        className={triggerClassName}
        disabled={disabled}
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${baseId}-opt-${activeIndex}` : undefined}
        data-harness-select="true"
        data-value={value}
        {...dataAttributes}
        onClick={() => (open ? closeMenu(false) : openMenu(false))}
        onKeyDown={onTriggerKeyDown}
        onBlur={(event) => {
          if (!open) return;
          const related = event.relatedTarget as Node | null;
          if (related && (triggerRef.current?.contains(related) || menuRef.current?.contains(related))) return;
          closeMenu(false);
        }}
      >
        <span className={`harness-select-value ${selectedOption ? "" : "is-placeholder"}`.trim()}>{displayLabel}</span>
        <IconChevronDown size={14} className="harness-select-chevron" aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={menuLabel || ariaLabel || "Options"}
            className="harness-select-menu"
            style={menuStyle}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            {options.map((option, index) => {
              const selected = option.value === value;
              const active = index === activeIndex;
              return (
                <div
                  key={option.value}
                  id={`${baseId}-opt-${index}`}
                  role="option"
                  aria-selected={selected}
                  aria-disabled={option.disabled ? true : undefined}
                  data-value={option.value}
                  className={`harness-select-option ${selected ? "is-selected" : ""} ${active ? "is-active" : ""} ${
                    option.disabled ? "is-disabled" : ""
                  }`.trim()}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => {
                    if (!option.disabled) setActiveIndex(index);
                  }}
                  onClick={() => chooseOption(index)}
                >
                  <span className="harness-select-option-label">{option.label}</span>
                  {selected && <IconCheck size={13} className="harness-select-check" aria-hidden="true" />}
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
