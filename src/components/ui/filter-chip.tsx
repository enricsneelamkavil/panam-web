"use client";

import { Check, ChevronDown } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export function ChipPopover({
  label,
  selection,
  children,
  triggerContent,
  id,
  iconOnly = false,
  inline = false,
}: {
  label: string;
  selection?: string | undefined;
  children: (close: () => void) => ReactNode;
  triggerContent?: ReactNode;
  id?: string | undefined;
  iconOnly?: boolean;
  inline?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // close does not read refs during render; focus restoration happens in an effect.
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  // focus restoration after closing (reads ref inside effect, never during render)
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return (
    <div
      ref={root}
      className="relative max-w-full"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        id={id}
        aria-label={triggerContent ? label || undefined : undefined}
        aria-expanded={open}
        onClick={() => {
          setAlignRight(
            (trigger.current?.getBoundingClientRect().left ?? 0) + 240 > window.innerWidth,
          );
          setOpen(!open);
        }}
        className={
          iconOnly
            ? "inline-flex size-9 items-center justify-center rounded-md hover:bg-muted"
            : "inline-flex h-9 max-w-full items-center gap-2 rounded-md border bg-card px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
        }
      >
        {triggerContent ?? (
          <span className="truncate">
            {label}
            {selection && `: ${selection}`}
          </span>
        )}
        {!iconOnly && <ChevronDown className="size-4 shrink-0 text-muted-foreground" />}
      </button>
      {open && (
        <div
          className={`z-20 mt-1 max-h-72 overflow-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md ${inline ? "" : `absolute max-w-[90vw] ${iconOnly ? "right-0 w-32" : `w-56 ${alignRight ? "right-0" : "left-0"}`}`}`}
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}

export function FilterChip<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <ChipPopover
      label={label}
      selection={value === "all" ? undefined : options.find(([id]) => id === value)?.[1]}
    >
      {(close) =>
        options.map(([id, text]) => (
          <button
            type="button"
            key={id}
            aria-pressed={value === id}
            className="flex w-full items-center justify-between gap-2 rounded px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted"
            onClick={() => {
              onChange(id);
              close();
            }}
          >
            {text}
            {value === id && <Check className="size-4 shrink-0" />}
          </button>
        ))
      }
    </ChipPopover>
  );
}
