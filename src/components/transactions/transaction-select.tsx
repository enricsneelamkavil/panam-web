"use client";
import { Children, isValidElement, type ReactNode } from "react";
import { Check } from "lucide-react";
import { ChipPopover } from "../ui/filter-chip";

/** Keeps existing form choices and handlers while rendering an accessible button popover. */
export function TransactionSelect({
  id,
  value,
  onChange,
  children,
  icons = {},
  groups = {},
  "aria-label": label,
}: {
  id?: string;
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  children: ReactNode;
  className?: string;
  required?: boolean;
  "aria-label"?: string;
  icons?: Record<string, ReactNode>;
  groups?: Record<string, string>;
}) {
  const options = Children.toArray(children).filter(
    isValidElement<{ value: string; children: ReactNode }>,
  );
  const selected = options.find((option) => option.props.value === value);
  return (
    <div className="[&>div>button]:h-10 [&>div>button]:w-full [&>div>button]:justify-between [&>div>div]:w-full">
      <ChipPopover
        id={id}
        label={label ?? ""}
        triggerContent={
          <span className="flex min-w-0 items-center gap-2">
            {icons[value]}
            <span className="truncate">{selected?.props.children ?? "Select…"}</span>
          </span>
        }
      >
        {(close) =>
          options.map((option, index) => (
            <div key={option.props.value}>
              {groups[option.props.value] &&
                groups[options[index - 1]?.props.value ?? ""] !== groups[option.props.value] && (
                  <p className="px-3 py-2 text-xs font-semibold text-muted-foreground">
                    {groups[option.props.value]}
                  </p>
                )}
              <button
                type="button"
                aria-pressed={option.props.value === value}
                className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm hover:bg-muted"
                onClick={() => {
                  onChange({ target: { value: option.props.value } });
                  close();
                }}
              >
                {icons[option.props.value]}
                <span className="flex-1">{option.props.children}</span>
                {option.props.value === value && <Check size={14} />}
              </button>
            </div>
          ))
        }
      </ChipPopover>
    </div>
  );
}
