import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
      <div className="mb-6 space-y-2">
        <p className="font-mono text-xs tracking-wide text-muted-foreground">{route}</p>
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{title}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground md:text-base">{description}</p>
      </div>

      <Card>
        <CardHeader className="space-y-1">
          <CardTitle>Scaffold placeholder</CardTitle>
          <CardDescription>
            Route and responsive shell are in place. The screen itself is scheduled for {phase}.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            No financial logic, data access, or integration is implemented on this page. See{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              migration-docs/10-implementation-roadmap.md
            </code>{" "}
            for the phase acceptance criteria.
          </p>
        </CardContent>
      </Card>
    </section>
  );
}
