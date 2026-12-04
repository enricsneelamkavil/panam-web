"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import type { Loan } from "@/domain/models/entities";
import { loansRepository } from "@/data/repositories/loans";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { LoanForm } from "./loan-form";
const FIELDS = [{ key: "id", kind: "uuid", label: "loan ID" }] as const;
export function LoanEdit() {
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
  const [loan, setLoan] = useState<Loan | null>(null);
  useEffect(() => {
    if (!ctx || !id) return;
    loansRepository(ctx).get(id).then(setLoan);
  }, [ctx, id]);
  if (!loan) return <p>Loading…</p>;
  return <LoanForm mode="edit" loan={loan} />;
}
