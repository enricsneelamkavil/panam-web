"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import type { Investment } from "@/domain/models/entities";
import { investmentsRepository } from "@/data/repositories/investments";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { InvestmentForm } from "./investment-form";
const FIELDS = [{ key: "id", kind: "uuid", label: "investment ID" }] as const;
export function InvestmentEdit() {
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
  const [inv, setInv] = useState<Investment | null>(null);
  useEffect(() => {
    if (!ctx || !id) return;
    investmentsRepository(ctx).get(id).then(setInv);
  }, [ctx, id]);
  if (!inv) return <p>Loading…</p>;
  return <InvestmentForm mode="edit" investment={inv} />;
}
