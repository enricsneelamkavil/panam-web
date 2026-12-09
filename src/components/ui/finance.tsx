import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { BackButton } from "@/components/ui/back-button";

export const controlClass =
  "min-w-0 rounded-md border bg-card px-3 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

/** Shared compact toolbar controls; explicit height keeps fields, filters and actions aligned. */
export const toolbarControlClass = `${controlClass} h-9`;

export function PageHeader({
  title,
  context,
  children,
  back,
}: {
  title: string;
  context: string;
  children?: ReactNode;
  /** Optional back navigation placed immediately left of the title section. */
  back?: { href?: string; label?: string; onClick?: () => void };
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="mb-1 text-xs font-medium tracking-normal text-muted-foreground">{context}</p>
        <div className="flex min-w-0 items-center gap-3">
          {back ? (
            <BackButton href={back.href} label={back.label ?? "Back"} onClick={back.onClick} />
          ) : null}
          <h1 className="min-w-0 flex-1 text-2xl font-semibold tracking-normal">{title}</h1>
        </div>
      </div>
      {children}
    </header>
  );
}
export function FinancialMetric({
  label,
  value,
  large = false,
  hidden = false,
}: {
  label: string;
  value: string;
  large?: boolean;
  hidden?: boolean;
}) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd
        className={`money mt-1 font-medium tracking-normal ${large ? "text-3xl md:text-4xl" : "text-lg"}`}
      >
        {hidden ? "••••" : value}
      </dd>
    </div>
  );
}
export function DataState({
  message,
  error,
  children,
}: {
  message: string;
  error?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      role={error ? "alert" : "status"}
      className="space-y-3 rounded-lg border bg-card p-6 text-sm text-muted-foreground"
    >
      <p>{message}</p>
      {children}
    </div>
  );
}

export function Accordion({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group rounded-md border bg-card px-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="border-t py-4">{children}</div>
    </details>
  );
}
