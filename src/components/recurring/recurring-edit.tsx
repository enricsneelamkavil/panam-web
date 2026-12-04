"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import type { RecurringPayment } from "@/domain/models/entities";
import { recurringPaymentsRepository } from "@/data/repositories/recurring";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { RecurringForm } from "./recurring-form";
const FIELDS = [{ key: "id", kind: "uuid", label: "recurring ID" }] as const;
export function RecurringEdit() {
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
  const [payment, setPayment] = useState<RecurringPayment | null>(null);
  useEffect(() => {
    if (!ctx || !id) return;
    recurringPaymentsRepository(ctx)
      .get(id)
      .then((p) => {
        if (!p) {
          return;
        }
        setPayment(p);
      });
  }, [ctx, id]);
  if (!payment) return <p>Loading…</p>;
  return <RecurringForm mode="edit" payment={payment} />;
}
