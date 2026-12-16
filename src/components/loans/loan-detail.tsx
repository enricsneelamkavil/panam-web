"use client";
import { BalanceBand, listClass } from "../ui/workspace";
import { FinancialMetric } from "../ui/finance";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { BackButton } from "@/components/ui/back-button";
import { Button } from "@/components/ui/button";
import { EditButton, DeleteButton } from "@/components/ui/icon-action-button";
import type { Loan, LoanInstallment } from "@/domain/models/entities";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import { loansRepository, loanInstallmentsRepository } from "@/data/repositories/loans";
import { categoriesRepository } from "@/data/repositories/categories";
import {
  recordLoanInstallmentPayment,
  reverseLoanInstallmentPayment,
} from "@/data/repositories/linked-payments";
import { deleteLoan } from "@/data/repositories/loan-commands";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import { loanPaidCount, loanRemainingAmountMinor } from "@/domain/services/loan";

const FIELDS = [{ key: "id", kind: "uuid", label: "loan ID" }] as const;

export function LoanDetail() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const ctx = useRepoContext();
  const router = useRouter();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;
  const [loan, setLoan] = useState<Loan | null>(null);
  const [installments, setInstallments] = useState<LoanInstallment[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [today, setToday] = useState("");
  const displayAmount = useDisplayAmount();
  const [confirmPaid, setConfirmPaid] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const l = await loansRepository(ctx!).get(id!);
      if (cancelled) return;
      if (!l) {
        setStatus("not-found");
        return;
      }
      const inst = await loanInstallmentsRepository(ctx!).listByParent(id!);
      const cats = await categoriesRepository(ctx!).list();
      if (cancelled) return;
      setLoan(l);
      setInstallments(inst.sort((a, b) => a.installmentNumber - b.installmentNumber));
      setCategories(cats);
      setToday(toLocalDate(ctx!.now()));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, id, reloadKey]);

  if (reference.status !== "ok") return <p>Invalid loan reference.</p>;
  if (status === "not-found") return <p>Loan not found.</p>;
  if (status === "error") return <p role="alert">Loan could not be loaded.</p>;
  if (!loan) return <p>Loading…</p>;
  const paid = loanPaidCount(installments);
  async function markPaid(i: LoanInstallment) {
    if (!ctx || !loan) return;
    const t = today || toLocalDate(ctx.now());
    const r = await recordLoanInstallmentPayment(ctx, {
      loan,
      installmentId: i.id,
      actualAmountMinor: i.amountMinor,
      today: t,
      occurredAt: startOfLocalDayInstant(t),
      ...(categoryId ? { categoryId } : {}),
    });
    setMessage(r.ok ? `Paid (${r.value.status}).` : r.error.message);
    setConfirmPaid(null);
    setReloadKey((k) => k + 1);
  }
  async function unpaid(i: LoanInstallment) {
    if (!ctx) return;
    const r = await reverseLoanInstallmentPayment(ctx, i.id);
    setMessage(r.ok ? `Unpaid (${r.value.status}).` : r.error.message);
    setReloadKey((k) => k + 1);
  }
  async function remove() {
    if (!ctx || !loan) return;
    const result = await deleteLoan(ctx, loan.id);
    if (!result.ok) {
      setDeleteError(result.error.message);
      return;
    }
    router.push("/loans/");
  }

  return (
    <section className="w-full space-y-4">
      <BackButton href="/loans/" label="Back to loans" />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{loan.name}</h1>
          <p className="text-sm text-muted-foreground">
            principal {displayAmount(loan.principalAmountMinor)} · EMI{" "}
            {displayAmount(loan.emiAmountMinor)} · tenure {loan.tenureMonths} · start {loan.startDate}{" "}
            · {loan.isActive ? "active" : "completed"}
          </p>
        </div>
        <EditButton label="Edit" href={`/loans/detail/edit/?id=${encodeURIComponent(loan.id)}`} />
      </div>
      <BalanceBand>
        <FinancialMetric
          large
          label="Remaining installments · amount"
          value={displayAmount(loanRemainingAmountMinor(loan, installments))}
        />
        <FinancialMetric label="Installments paid" value={`${paid} of ${loan.tenureMonths}`} />
      </BalanceBand>
      <p className="text-xs text-muted-foreground">
        Interest rate: {loan.interestRate ?? "Not recorded"} (reference only).
      </p>
      {message ? (
        <p className="text-sm" role="status">
          {message}
        </p>
      ) : null}
      <label className="block text-xs">
        Payment category (optional)
        <select
          className="ml-2 rounded border px-2 py-1"
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
        >
          <option value="">None</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <h2 className="font-semibold">Repayment schedule</h2>
      <ul className={listClass}>
        {installments.map((i) => (
          <li key={i.id} className="px-4 py-3 text-sm">
            <p className="font-medium">
              #{i.installmentNumber} · {i.dueDate} · {displayAmount(i.amountMinor)} ·{" "}
              {i.isPaid ? `paid ${i.paidDate ?? ""}` : i.dueDate < today ? "overdue" : "scheduled"}
            </p>
            {i.linkedTransactionId ? (
              <Link
                className="text-xs underline"
                href={`/flow/detail/?id=${encodeURIComponent(i.linkedTransactionId)}`}
              >
                linked transaction
              </Link>
            ) : null}
            <div className="mt-1 flex gap-2">
              {!i.isPaid ? (
                confirmPaid === i.id ? (
                  <>
                    <Button size="sm" onClick={() => void markPaid(i)}>
                      Confirm paid
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setConfirmPaid(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setConfirmPaid(i.id)}>
                    Mark paid
                  </Button>
                )
              ) : null}
              {i.isPaid ? (
                <Button size="sm" variant="outline" onClick={() => void unpaid(i)}>
                  Reverse payment
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <div className="rounded border p-3">
        {confirmDelete ? (
          <div className="flex gap-2">
            <Button variant="destructive" onClick={() => void remove()}>
              Confirm delete
            </Button>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <DeleteButton label="Delete loan" onClick={() => setConfirmDelete(true)} />
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {deleteError || "Deletes this schedule and its installments."} Linked transactions remain
          in your accounts.
        </p>
      </div>
    </section>
  );
}
