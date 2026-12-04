import { PageHeader } from "./ui/finance";
import { cn } from "@/lib/utils";

export type PlaceholderPageProps = {
  title: string;
  route: string;
  description: string;
  phase: string;
  className?: string;
};

/**
 * Temporary content for a route whose real screen belongs to a later phase.
 * This is deliberately generic: final screens are designed in their own phases.
 */
export function PlaceholderPage({
  title,
  route,
  description,
  phase,
  className,
}: PlaceholderPageProps) {
  return (
    <section className={cn("mx-auto w-full max-w-3xl", className)}>
      <PageHeader title={title} context="Not available yet" />
      <p className="my-4 text-sm text-muted-foreground">{description}</p>
      <details className="report-fold">
        <summary>Availability</summary>
        <p className="mt-3 text-sm">This screen is scheduled for {phase}.</p>
        <code className="text-xs">{route}</code>
      </details>
    </section>
  );
}
