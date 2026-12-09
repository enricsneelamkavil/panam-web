"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export type ContentTab<T extends string = string> = {
  value: T;
  label: ReactNode;
  /** Route-based navigation; omit for in-page content selection. */
  href?: string;
  disabled?: boolean;
};

const tabClass =
  "relative inline-flex h-11 shrink-0 items-center justify-center px-4 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50";

const activeClass = "text-primary";
const inactiveClass = "text-muted-foreground hover:text-foreground";

function ActiveIndicator() {
  return (
    <span
      aria-hidden="true"
      className="absolute inset-x-0 bottom-0 h-1 bg-primary"
      data-slot="active-tab-indicator"
    />
  );
}

/** Shared horizontal content navigation with an integrated full-width active underline. */
export function ContentTabs<T extends string = string>({
  items,
  value,
  onSelect,
  ariaLabel,
  className,
}: {
  items: readonly ContentTab<T>[];
  value: T;
  onSelect?: (value: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div data-slot="content-tabs" className={cn("relative w-full min-w-0", className)}>
      <nav
        aria-label={ariaLabel}
        className="flex w-full justify-start overflow-x-auto overflow-y-hidden sm:justify-center"
      >
        {items.map((item) => {
          const active = item.value === value;
          const classes = cn(tabClass, active ? activeClass : inactiveClass);
          if (item.href) {
            return (
              <Link
                key={item.value}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={classes}
              >
                {item.label}
                {active ? <ActiveIndicator /> : null}
              </Link>
            );
          }
          return (
            <button
              key={item.value}
              type="button"
              disabled={item.disabled ?? false}
              aria-pressed={active}
              className={classes}
              onClick={() => onSelect?.(item.value)}
            >
              {item.label}
              {active ? <ActiveIndicator /> : null}
            </button>
          );
        })}
      </nav>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-border"
        data-slot="tabs-separator"
      />
    </div>
  );
}
