import React, { useEffect, useRef, useState } from "react";
import { IconCheck, IconChevronDown } from "@tabler/icons-react";

export interface ChipSelectOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon: React.ReactNode;
}

interface ChipSelectProps<T extends string> {
  value: T;
  options: ChipSelectOption<T>[];
  onSelect: (value: T) => void;
  icon: React.ReactNode;
  label: string;
  indicator?: React.ReactNode;
  title: string;
  ariaLabel: string;
  buttonClassName?: string;
  menuLabel?: string;
  placement?: "up" | "down";
  disabled?: boolean;
}

export function ChipSelect<T extends string>({
  value,
  options,
  onSelect,
  icon,
  label,
  indicator,
  title,
  ariaLabel,
  buttonClassName = "composer-chip",
  menuLabel,
  placement = "up",
  disabled = false,
}: ChipSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const index = Math.max(
      0,
      options.findIndex((option) => option.value === value),
    );
    setActiveIndex(index);
    const frame = requestAnimationFrame(() => itemRefs.current[index]?.focus());
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, options, value]);

  const focusOption = (index: number) => {
    const count = options.length;
    if (count === 0) return;
    const next = ((index % count) + count) % count;
    setActiveIndex(next);
    itemRefs.current[next]?.focus();
  };

  const choose = (next: T) => {
    setOpen(false);
    triggerRef.current?.focus();
    if (next !== value) onSelect(next);
  };

  return (
    <div ref={wrapRef} className={`chip-select-wrap ${placement === "up" ? "is-up" : "is-down"}`}>
      <button
        ref={triggerRef}
        type="button"
        className={`${buttonClassName} chip-select-trigger`}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
      >
        {icon}
        <span className="composer-chip-label">{label}</span>
        {indicator}
        <IconChevronDown size={12} />
      </button>
      {open && (
        <div className="dropdown-menu chip-select-menu" role="menu" aria-label={menuLabel || ariaLabel}>
          {menuLabel && <div className="chip-select-head">{menuLabel}</div>}
          {options.map((option, index) => {
            const selected = option.value === value;
            return (
              <button
                key={option.value}
                ref={(element) => {
                  itemRefs.current[index] = element;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                tabIndex={-1}
                className={`menu-item chip-select-item ${selected ? "is-active" : ""}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(option.value)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    focusOption(index + 1);
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    focusOption(index - 1);
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    focusOption(0);
                  } else if (event.key === "End") {
                    event.preventDefault();
                    focusOption(options.length - 1);
                  } else if (event.key === "Tab") {
                    setOpen(false);
                  }
                }}
              >
                <span className="chip-select-icon">{option.icon}</span>
                <span className="chip-select-copy">
                  <span className="chip-select-label">{option.label}</span>
                  {option.description && <span className="chip-select-desc">{option.description}</span>}
                </span>
                {selected && <IconCheck size={15} className="chip-select-check" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
