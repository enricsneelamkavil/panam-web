"use client";
import { RecordLine, listClass } from "../ui/workspace";
import { PageHeader, DataState } from "../ui/finance";
import { CommitmentNav } from "../commitments/commitment-nav";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Loan, LoanInstallment } from "@/domain/models/entities";
import { loansRepository, loanInstallmentsRepository } from "@/data/repositories/loans";
import { loanPaidCount, loanRemainingAmountMinor } from "@/domain/services/loan";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";

export function LoanScreen() {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const [loans, setLoans] = useState<Loan[]>([]);
  const [inst, setInst] = useState<LoanInstallment[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const l = await loansRepository(ctx!).list();
      const lists = await Promise.all(
        l.map((x) => loanInstallmentsRepository(ctx!).listByParent(x.id)),
      );
      if (cancelled) return;
      setLoans(l);
      setInst(lists.flat());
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
      <PageHeader title="Loans" context="Commitments">
        <Button asChild>
          <Link href="/loans/new/">Add loan</Link>
        </Button>
      </PageHeader>
      <CommitmentNav current="Loans" />
      {status !== "ready" ? (
        <DataState
          error={status === "error"}
          message={status === "error" ? "Schedules could not be loaded." : "Loading schedules…"}
        />
      ) : !loans.length ? (
        <DataState message="Add a loan to track installments and repayments." />
      ) : (
        <ul className={listClass}>
          {loans.map((item) => {
            const schedule = inst.filter((i) => i.parentId === item.id);
            return (
              <li key={item.id}>
                <RecordLine
                  href={`/loans/detail/?id=${item.id}`}
                  title={item.name}
                  description={`${displayAmount(item.emiAmountMinor)} monthly · ${loanPaidCount(schedule)} of ${item.tenureMonths} paid · ${item.isActive ? "Active" : "Inactive"}`}
                  amount={displayAmount(loanRemainingAmountMinor(item, schedule))}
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
