"use client";
import { RecordLine, listClass } from "../ui/workspace";
import { PageHeader, DataState } from "../ui/finance";
import { CommitmentNav } from "../commitments/commitment-nav";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CreditCardEMI, EMIInstallment } from "@/domain/models/entities";
import { creditCardEmisRepository, emiInstallmentsRepository } from "@/data/repositories/loans";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import { emiPaidCount, emiRemainingAmountMinor } from "@/domain/services/emi";

export function EmiList() {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const [emis, setEmis] = useState<CreditCardEMI[]>([]);
  const [installments, setInstallments] = useState<EMIInstallment[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const list = await creditCardEmisRepository(ctx!).list();
      const inst = await Promise.all(
        list.map((e) => emiInstallmentsRepository(ctx!).listByParent(e.id)),
      );
      if (cancelled) return;
      setEmis(list);
      setInstallments(inst.flat());
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx]);
  return (
    <section className="space-y-5">
      <PageHeader title="EMIs" context="Commitments">
        <Button asChild>
          <Link href="/cards/detail/emi/new/">New EMI</Link>
        </Button>
      </PageHeader>
      <CommitmentNav current="EMIs" />
      {status !== "ready" ? (
        <DataState
          error={status === "error"}
          message={status === "error" ? "Schedules could not be loaded." : "Loading schedules…"}
        />
      ) : !emis.length ? (
        <DataState message="Add an EMI to track installments and repayments." />
      ) : (
        <ul className={listClass}>
          {emis.map((item) => {
            const schedule = installments.filter((i) => i.parentId === item.id);
            return (
              <li key={item.id}>
                <RecordLine
                  href={`/emi/detail/?id=${item.id}`}
                  title={item.name}
                  description={`${displayAmount(item.monthlyAmountMinor)} monthly · ${emiPaidCount(schedule)} of ${item.tenureMonths} paid · ${item.isActive ? "Active" : "Inactive"}`}
                  amount={displayAmount(emiRemainingAmountMinor(item, schedule))}
                  caption="Remaining"
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
