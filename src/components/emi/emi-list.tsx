"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CreditCardEMI, EMIInstallment } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { creditCardEmisRepository, emiInstallmentsRepository } from "@/data/repositories/loans";
import { useRepoContext } from "@/state/use-repo-context";
import { emiPaidCount, emiRemainingAmountMinor } from "@/domain/services/emi";

export function EmiList() {
  const ctx = useRepoContext();
  const [emis, setEmis] = useState<CreditCardEMI[]>([]);
  const [installments, setInstallments] = useState<EMIInstallment[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const list = await creditCardEmisRepository(ctx!).list();
      const inst = await Promise.all(list.map((e) => emiInstallmentsRepository(ctx!).listByParent(e.id)));
      if (cancelled) return;
      setEmis(list); setInstallments(inst.flat()); setStatus("ready");
    }
    void run().catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, [ctx]);
  return (
    <section className="mx-auto w-full max-w-3xl space-y-4">
      <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">EMI</h1><Button asChild><Link href="/cards/detail/emi/new/">New EMI</Link></Button></div>
      {status === "loading" ? <p>Loading…</p> : null}{status === "error" ? <p role="alert">EMI could not be loaded.</p> : null}
      {status === "ready" && emis.length === 0 ? <p className="text-sm text-muted-foreground">No EMIs.</p> : null}
      <ul className="space-y-2">{emis.map((e) => { const inst = installments.filter((i) => i.parentId === e.id); return <li key={e.id} className="rounded border p-3"><Link className="font-medium underline" href={`/emi/detail/?id=${encodeURIComponent(e.id)}`}>{e.name}</Link><p className="text-sm text-muted-foreground">monthly {formatPaise(e.monthlyAmountMinor)} · tenure {e.tenureMonths} · paid {emiPaidCount(inst)} · remaining {formatPaise(emiRemainingAmountMinor(e, inst))} · {e.isActive ? "active" : "inactive"}</p></li>; })}</ul>
    </section>
  );
}
