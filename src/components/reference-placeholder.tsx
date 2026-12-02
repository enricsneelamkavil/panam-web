"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { PlaceholderPage } from "@/components/placeholder-page";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  parseRouteReference,
  type ReferenceField,
  type ReferenceValues,
  type RouteReference,
} from "@/lib/route-reference";

export type ReferenceLookup = (values: ReferenceValues) => boolean | Promise<boolean>;

export type ReferencePlaceholderProps = {
  title: string;
  route: string;
  description: string;
  phase: string;
  fields: readonly ReferenceField[];
  backHref: string;
  backLabel: string;
  /**
   * Optional data-layer hook. Phase 1 has no storage, so scaffold pages omit
   * it; later phases pass a repository lookup to surface the unknown state.
   */
  lookup?: ReferenceLookup;
};

type LookupResult = { readonly key: string; readonly found: boolean };

function ReferencePanel({
  eyebrow,
  title,
  message,
  backHref,
  backLabel,
}: {
  eyebrow: string;
  title: string;
  message: string;
  backHref: string;
  backLabel: string;
}) {
  return (
    <section className="mx-auto w-full max-w-3xl">
      <div className="mb-6 space-y-2">
        <p className="font-mono text-xs tracking-wide text-muted-foreground">{eyebrow}</p>
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{title}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground md:text-base">{message}</p>
      </div>
      <Card>
        <CardHeader className="space-y-1">
          <CardTitle>Nothing was loaded</CardTitle>
          <CardDescription>
            No storage lookup was attempted, so no financial data was read.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button asChild>
            <Link href={backHref}>{backLabel}</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/today/">Back to Today</Link>
          </Button>
        </CardContent>
      </Card>
    </section>
  );
}

function LoadingPanel({ title, route, status }: { title: string; route: string; status: string }) {
  return (
    <section aria-busy="true" className="mx-auto w-full max-w-3xl">
      <div className="mb-6 space-y-2">
        <p className="font-mono text-xs tracking-wide text-muted-foreground">{route}</p>
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{title}</h1>
        <p className="text-sm text-muted-foreground">{status}</p>
      </div>
    </section>
  );
}

function ReferencePlaceholderInner({
  title,
  route,
  description,
  phase,
  fields,
  backHref,
  backLabel,
  lookup,
}: ReferencePlaceholderProps) {
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const result = useMemo<RouteReference>(
    () => parseRouteReference(search, fields),
    [search, fields],
  );
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const lookupKey = result.status === "ok" ? JSON.stringify(result.values) : null;

  useEffect(() => {
    if (result.status !== "ok" || !lookup) return;

    const key = JSON.stringify(result.values);
    let cancelled = false;
    Promise.resolve()
      .then(() => lookup(result.values))
      .then((found) => {
        if (!cancelled) setLookupResult({ key, found });
      })
      .catch(() => {
        if (!cancelled) setLookupResult({ key, found: false });
      });

    return () => {
      cancelled = true;
    };
  }, [result, lookup]);

  if (result.status === "missing") {
    return (
      <ReferencePanel
        eyebrow={route}
        title="Missing reference"
        message={`This link needs ${result.labels.join(" and ")}. Open the record from its list instead.`}
        backHref={backHref}
        backLabel={backLabel}
      />
    );
  }

  if (result.status === "invalid") {
    return (
      <ReferencePanel
        eyebrow={route}
        title="Invalid reference"
        message={`The ${result.label} in this link is not valid. Check the link or open the record from its list.`}
        backHref={backHref}
        backLabel={backLabel}
      />
    );
  }

  if (lookup) {
    if (!lookupResult || lookupResult.key !== lookupKey) {
      return <LoadingPanel title={title} route={route} status="Looking up the record…" />;
    }
    if (!lookupResult.found) {
      return (
        <ReferencePanel
          eyebrow={route}
          title="Record not found"
          message="This record no longer exists. It may have been deleted, or the link may come from another device."
          backHref={backHref}
          backLabel={backLabel}
        />
      );
    }
  }

  return (
    <PlaceholderPage
      title={title}
      route={route}
      phase={phase}
      description={`${description} Reference: ${Object.entries(result.values)
        .map(([key, value]) => `${key}=${value}`)
        .join(", ")}.`}
    />
  );
}

/**
 * Resolves a static detail route's query reference and renders one of the
 * shared route states (`09` §4.2). The inner component uses `useSearchParams`
 * so query-only navigation updates in place; every page wraps it in the
 * Suspense boundary required by `output: "export"`.
 */
export function ReferencePlaceholder(props: ReferencePlaceholderProps) {
  return (
    <Suspense
      fallback={
        <LoadingPanel title={props.title} route={props.route} status="Checking the reference…" />
      }
    >
      <ReferencePlaceholderInner {...props} />
    </Suspense>
  );
}
