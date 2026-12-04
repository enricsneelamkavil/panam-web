"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import type { LendingEntry } from "@/domain/models/entities";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { LendingEntryForm } from "./lending-entry-form";
const FIELDS = [{ key: "id", kind: "uuid", label: "lending entry ID" }] as const;
export function LendingEntryEdit() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Inner />
    </Suspense>
  );
}
function Inner() {
  const ctx = useRepoContext();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;
  const [entry, setEntry] = useState<LendingEntry | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found">("loading");
  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    lendingEntriesRepository(ctx)
      .get(id)
      .then((e) => {
        if (cancelled) return;
        if (!e) {
          setStatus("not-found");
          return;
        }
        setEntry(e);
        setStatus("ready");
      });
    return () => {
      cancelled = true;
    };
  }, [ctx, id]);
  if (reference.status !== "ok") return <p>Invalid reference.</p>;
  if (status === "not-found") return <p>Lending entry not found.</p>;
  if (!entry) return <p>Loading…</p>;
  return <LendingEntryForm mode="edit" entry={entry} />;
}
