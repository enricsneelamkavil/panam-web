"use client";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { CreditCardEMI } from "@/domain/models/entities";
import { creditCardEmisRepository } from "@/data/repositories/loans";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { EmiForm } from "./emi-form";

const FIELDS = [{ key: "id", kind: "uuid", label: "EMI ID" }] as const;

export function EmiEdit() {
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
  const [emi, setEmi] = useState<CreditCardEMI | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found">("loading");
  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    creditCardEmisRepository(ctx)
      .get(id)
      .then((found) => {
        if (cancelled) return;
        if (!found) {
          setStatus("not-found");
          return;
        }
        setEmi(found);
        setStatus("ready");
      });
    return () => {
      cancelled = true;
    };
  }, [ctx, id]);
  if (reference.status !== "ok") return <p>Invalid EMI reference.</p>;
  if (status === "not-found") return <p>EMI not found.</p>;
  if (!emi) return <p>Loading…</p>;
  return <EmiForm mode="edit" emi={emi} />;
}
