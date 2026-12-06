import Link from "next/link";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

import { cn } from "@/lib/utils";

export function Wordmark({
  compact = false,
  className,
  collapsible = false,
  collapsed = false,
  onToggle,
}: {
  compact?: boolean;
  className?: string;
  /** Integrate sidebar collapse/expand into the P logo area. */
  collapsible?: boolean;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const brand = (
    <span
      aria-hidden="true"
      className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground"
    >
      P
    </span>
  );

  if (collapsible) {
    const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
    return (
      <button
        type="button"
        onClick={onToggle}
        aria-label={label}
        aria-pressed={collapsed}
        title={label}
        className={cn(
          "group inline-flex items-center gap-2 rounded-md text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="relative grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground"
        >
          {/* P by default; reveal PanelLeftClose/Open on hover, keyboard focus, or focus-within */}
          <span className="transition-opacity group-focus-within:opacity-0 group-hover:opacity-0 group-focus-visible:opacity-0">
            P
          </span>
          {collapsed ? (
            <PanelLeftOpen className="absolute size-5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 group-focus-visible:opacity-100" />
          ) : (
            <PanelLeftClose className="absolute size-5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 group-focus-visible:opacity-100" />
          )}
        </span>
        {!compact ? <span className="text-base font-semibold tracking-tight">Panam</span> : null}
      </button>
    );
  }

  return (
    <Link
      href="/today"
      className={cn(
        "inline-flex items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        className,
      )}
      aria-label="Panam home"
    >
      {brand}
      {!compact ? <span className="text-base font-semibold tracking-tight">Panam</span> : null}
    </Link>
  );
}
