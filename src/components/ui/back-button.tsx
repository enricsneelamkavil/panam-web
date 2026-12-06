"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";

/**
 * Shared back navigation. Consistent icon size, hit area, interaction states;
 * safe on mobile. Preserves destination/behavior. Not added to top-level pages.
 */
export function BackButton({
  href,
  label = "Back",
  onClick,
  className = "",
}: {
  href?: string | undefined;
  label?: string | undefined;
  onClick?: (() => void) | undefined;
  className?: string | undefined;
}) {
  const cls = `inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-input bg-card text-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 ${className}`;
  const inner = <ChevronLeft className="size-5" aria-hidden="true" />;
  if (href) {
    return (
      <Link href={href} aria-label={label} title={label} className={cls}>
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={cls}>
      {inner}
    </button>
  );
}
