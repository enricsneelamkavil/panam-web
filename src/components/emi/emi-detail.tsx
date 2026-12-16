"use client";
import { BalanceBand, listClass } from "../ui/workspace";
import { BackButton } from "@/components/ui/back-button";
import { FinancialMetric } from "../ui/finance";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { EditButton, DeleteButton } from "@/components/ui/icon-action-button";
import type { CreditCardEMI, EMIInstallment } from "@/domain/models/entities";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import { creditCardEmisRepository, emiInstallmentsRepository } from "@/data/repositories/loans";
import { categoriesRepository } from "@/data/repositories/categories";
import {
  recordEmiInstallmentPayment,
  reverseEmiInstallmentPayment,
} from "@/data/repositories/linked-payments";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import { emiPaidCount, emiRemainingAmountMinor } from "@/domain/services/emi";

const FIELDS = [{ key: "id", kind: "uuid", label: "EMI ID" }] as const;

export function EmiDetail() {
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
  const [emi, setEmi] = useState<CreditCardEMI | null>(null);
  const [installments, setInstallments] = useState<EMIInstallment[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [deleteError, setDeleteError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmPaid, setConfirmPaid] = useState<string | null>(null);
  const [today, setToday] = useState("");
  const displayAmount = useDisplayAmount();
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const found = await creditCardEmisRepository(ctx!).get(id!);
      if (cancelled) return;
      if (!found) {
        setStatus("not-found");
        return;
      }
      const inst = await emiInstallmentsRepository(ctx!).listByParent(id!);
      if (cancelled) return;
      setEmi(found);
      setInstallments(inst.sort((a, b) => a.installmentNumber - b.installmentNumber));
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

  if (reference.status !== "ok") return <p>Invalid EMI reference.</p>;
  if (status === "not-found") return <p>EMI not found.</p>;
  if (status === "error") return <p role="alert">EMI could not be loaded.</p>;
  if (!emi) return <p>Loading…</p>;
  const paid = emiPaidCount(installments);

  async function markPaid(inst: EMIInstallment) {
    if (!ctx || !emi) return;
    const cats = await categoriesRepository(ctx).list();
    const todayValue = today || toLocalDate(ctx.now());
    const categoryId = cats.find((c) => c.name === "Credit Card Bill")?.id;
    const result = await recordEmiInstallmentPayment(ctx, {
      emi,
      installmentId: inst.id,
      actualAmountMinor: inst.amountMinor,
      today: todayValue,
      occurredAt: startOfLocalDayInstant(todayValue),
      ...(categoryId ? { categoryId } : {}),
    });
    setMessage(result.ok ? `Payment recorded (${result.value.status}).` : result.error.message);
    setConfirmPaid(null);
    setReloadKey((k) => k + 1);
  }

  async function markUnpaid(inst: EMIInstallment) {
    if (!ctx) return;
    const result = await reverseEmiInstallmentPayment(ctx, inst.id);
    setMessage(result.ok ? `Unpaid (${result.value.status}).` : result.error.message);
    setReloadKey((k) => k + 1);
  }

  async function removeEmi() {
    if (!ctx || !emi) return;
    try {
      await runUnitOfWork(ctx, (uow) => uow.creditCardEMIs.remove(emi.id));
      router.push("/emi/");
    } catch {
      setDeleteError("Could not delete this schedule. No records were changed.");
    }
  }

  return (
    <section className="w-full space-y-4">
      <Button asChild variant="outline">
        <BackButton href="/emi/" label="Back to EMI" />
      </Button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{emi.name}</h1>
          <p className="text-sm text-muted-foreground">
            principal {displayAmount(emi.principalAmountMinor)} · monthly{" "}
            {displayAmount(emi.monthlyAmountMinor)} · tenure {emi.tenureMonths} ·{" "}
            {emi.isActive ? "active" : "inactive"}
          </p>
        </div>
        <EditButton label="Edit" href={`/emi/detail/edit/?id=${encodeURIComponent(emi.id)}`} />
      </div>
      <BalanceBand>
        <FinancialMetric
          large
          label="Remaining installments · amount"
          value={displayAmount(emiRemainingAmountMinor(emi, installments))}
        />
        <FinancialMetric label="Installments paid" value={`${paid} of ${emi.tenureMonths}`} />
      </BalanceBand>
      {message ? (
        <p className="text-sm" role="status">
          {message}
        </p>
      ) : null}
      <h2 className="font-semibold">Repayment schedule</h2>
      <ul className={listClass}>
        {installments.map((i) => (
          <li key={i.id} className="px-4 py-3 text-sm">
            <p className="font-medium">
              #{i.installmentNumber} · {i.dueDate} · {displayAmount(i.amountMinor)} ·{" "}
              {i.isPaid ? `paid ${i.paidDate ?? ""}` : "scheduled"}
            </p>
            {i.linkedTransactionId ? (
              <Link
                className="text-xs underline"
                href={`/flow/detail/?id=${encodeURIComponent(i.linkedTransactionId)}`}
              >
                linked transaction
              </Link>
            ) : null}
            <div className="mt-1 flex flex-wrap gap-2">
              {!i.isPaid ? (
                confirmPaid === i.id ? (
                  <>
                    <button className="underline" onClick={() => void markPaid(i)}>
                      Confirm mark paid
                    </button>
                    <button onClick={() => setConfirmPaid(null)}>Cancel</button>
                  </>
                ) : (
                  <button className="underline" onClick={() => setConfirmPaid(i.id)}>
                    Mark paid
                  </button>
                )
              ) : null}
              {i.isPaid ? (
                <button className="underline" onClick={() => void markUnpaid(i)}>
                  Reverse payment
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {installments.length === 0 ? (
        <p className="text-sm text-muted-foreground">No installments.</p>
      ) : null}
      <div className="rounded border p-3">
        {confirmDelete ? (
          <div className="flex gap-2">
            <Button variant="destructive" onClick={() => void removeEmi()}>
              Confirm delete
            </Button>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <DeleteButton label="Delete EMI" onClick={() => setConfirmDelete(true)} />
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {deleteError || "Deletes this schedule and its installments."} Linked transactions remain
          in your accounts.
        </p>
      </div>
    </section>
  );
}
