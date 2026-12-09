"use client";

import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";
import { Pencil, Trash2, type LucideIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type IconActionKind = "edit" | "delete";

export function IconActionButton({
  kind,
  label,
  title = label,
  href,
  disabled = false,
  onClick,
  className,
  icon,
}: {
  kind: IconActionKind;
  /** Accessible name; no visible text is rendered. */
  label: string;
  /** Tooltip; defaults to the accessible label. */
  title?: string;
  href?: string;
  disabled?: boolean;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  className?: string;
  icon?: LucideIcon;
}) {
  const Icon = icon ?? (kind === "delete" ? Trash2 : Pencil);
  const classes = cn(
    buttonVariants({ variant: "outline", size: "icon" }),
    "shrink-0",
    kind === "edit"
      ? "text-foreground hover:text-foreground hover:bg-muted focus-visible:text-foreground"
      : "text-destructive hover:text-destructive hover:bg-destructive/10 focus-visible:text-destructive focus-visible:ring-destructive/40",
    className,
  );
  const content: ReactNode = <Icon className="size-4" aria-hidden="true" />;
  const handleClick = (event: MouseEvent<HTMLElement>) => {
    event.stopPropagation();
    onClick?.(event);
  };

  if (href && !disabled) {
    return (
      <Link href={href} aria-label={label} title={title} className={classes} onClick={handleClick}>
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      title={title}
      className={classes}
      onClick={handleClick}
    >
      {content}
    </button>
  );
}

export function EditButton(props: Omit<Parameters<typeof IconActionButton>[0], "kind">) {
  return <IconActionButton kind="edit" {...props} />;
}

export function DeleteButton(props: Omit<Parameters<typeof IconActionButton>[0], "kind">) {
  return <IconActionButton kind="delete" {...props} />;
}
