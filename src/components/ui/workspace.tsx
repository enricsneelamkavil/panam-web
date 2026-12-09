"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "./button";
import { ContextPanel } from "./context-panel";

export function BalanceBand({ children }: { children: ReactNode }) {
  return (
    <dl className="flex flex-wrap items-end gap-x-12 gap-y-4 rounded-lg border bg-card px-5 py-5 sm:px-7">
      {children}
    </dl>
  );
}
export function RecordLine({
  href,
  title,
  description,
  amount,
  leading,
  caption,
  actions,
}: {
  href: string;
  title: string;
  description: string;
  amount: string;
  leading?: ReactNode;
  caption?: string;
  /** Inline row actions rendered outside the row link; shown at the far right. */
  actions?: ReactNode;
}) {
  const body = (
    <>
      {leading}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold break-words">{title}</span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
      <span className="text-right">
        <span className="money block text-sm font-semibold break-words">{amount}</span>
        {caption && <span className="block text-xs text-muted-foreground">{caption}</span>}
      </span>
    </>
  );

  if (actions) {
    return (
      <div className="group flex min-w-0 items-center gap-3 px-4 py-3 hover:bg-muted">
        <Link href={href} className="flex min-w-0 flex-1 items-center gap-3">
          {body}
        </Link>
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      </div>
    );
  }

  return (
    <Link href={href} className="flex min-w-0 items-center gap-3 px-4 py-3 hover:bg-muted">
      {body}
      <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
    </Link>
  );
}
export type PanelActions = { onSaved: () => void; onCancel: () => void };
export function FormPanel({
  label,
  title = label,
  secondary = false,
  onChange,
  children,
  trigger,
}: {
  label: string;
  title?: string;
  secondary?: boolean;
  onChange: () => void;
  children: (actions: PanelActions) => ReactNode;
  /** Optional replacement for the default trigger; receives an `open` callback. */
  trigger?: (open: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const show = () => setOpen(true);
  return (
    <>
      {trigger ? (
        trigger(show)
      ) : (
        <Button variant={secondary ? "outline" : "default"} onClick={show}>
          {label}
        </Button>
      )}
      {open && (
        <ContextPanel title={title} onClose={close}>
          {children({
            onSaved: () => {
              close();
              onChange();
            },
            onCancel: close,
          })}
        </ContextPanel>
      )}
    </>
  );
}
export function WorkspaceField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="block font-medium">{label}</span>
      {children}
    </label>
  );
}
export const listClass = "divide-y rounded-lg border bg-card empty:hidden";
