"use client";
import { listClass } from "../ui/workspace";
import { BackButton } from "@/components/ui/back-button";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { EditButton, DeleteButton } from "@/components/ui/icon-action-button";
import type { RecurringOccurrence, RecurringPayment } from "@/domain/models/entities";
import { parseRupees } from "@/domain/money";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import { isReminderEligible } from "@/domain/models/enums";
import {
  recurringPaymentsRepository,
  recurringOccurrencesRepository,
} from "@/data/repositories/recurring";
import {
  recordRecurringPayment,
  reverseRecurringPayment,
} from "@/data/repositories/linked-payments";
import {
  cancelRecurring,
  deleteRecurring,
  pauseRecurring,
  reactivateRecurring,
  restartRecurring,
} from "@/data/repositories/recurring-commands";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";

const FIELDS = [{ key: "id", kind: "uuid", label: "recurring ID" }] as const;
const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function RecurringDetail() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [deleting, setDeleting] = useState(false);
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const router = useRouter();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;
  const [payment, setPayment] = useState<RecurringPayment | null>(null);
  const [occurrences, setOccurrences] = useState<RecurringOccurrence[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [today, setToday] = useState("");
  const [actual, setActual] = useState<Record<string, string>>({});
  const [paidOn, setPaidOn] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const [noTx, setNoTx] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const p = await recurringPaymentsRepository(ctx!).get(id!);
      if (cancelled) return;
      if (!p) {
        setStatus("not-found");
        return;
      }
      const occ = await recurringOccurrencesRepository(ctx!).listByParent(id!);
      if (cancelled) return;
      setPayment(p);
      setOccurrences(occ.sort((a, b) => a.dueDate.localeCompare(b.dueDate)));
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

  if (reference.status !== "ok") return <p>Invalid recurring reference.</p>;
  if (status === "not-found") return <p>Recurring payment not found.</p>;
  if (status === "error") return <p role="alert">Recurring payment could not be loaded.</p>;
  if (!payment) return <p>Loading…</p>;
  const sorted = occurrences;
  const paid = occurrences.filter((o) => o.isPaid);
  const pending = occurrences.filter((o) => !o.isPaid && !o.isBounced);
  const bounced = occurrences.filter((o) => o.isBounced);
  const overdue = pending.filter((o) => o.dueDate < today);
  async function act(fn: () => Promise<unknown>) {
    await fn();
    setReloadKey((k) => k + 1);
  }

  async function markPaid(o: RecurringOccurrence) {
    if (!ctx || !payment) return;
    const amtStr = actual[o.id] ?? (o.expectedAmountMinor / 100).toString();
    const amt = parseRupees(amtStr);
    if (!amt.ok) {
      setMessage(amt.error.message);
      return;
    }
    const paidDate = paidOn[o.id] || today;
    const localDate = paidDate;
    const result = await recordRecurringPayment(ctx, {
      occurrenceId: o.id,
      payment,
      actualAmountMinor: amt.value,
      today,
      occurredAt: startOfLocalDayInstant(localDate),
      paidOn: localDate,
      createTransaction: !noTx[o.id],
    });
    setMessage(result.ok ? `Paid (${result.value.status}).` : result.error.message);
    setConfirm(null);
    setReloadKey((k) => k + 1);
  }

  async function unpaid(o: RecurringOccurrence) {
    if (!ctx) return;
    const r = await reverseRecurringPayment(ctx, o.id);
    setMessage(r.ok ? `Unpaid (${r.value.status}).` : r.error.message);
    setReloadKey((k) => k + 1);
  }
  async function setBounced(o: RecurringOccurrence, value: boolean) {
    if (!ctx) return;
    await runUnitOfWork(ctx, async (uow) => {
      await uow.recurringOccurrences.update(
        o.id,
        value ? { isBounced: true, bouncedDate: today } : { isBounced: false },
      );
      await uow.rebuildEvents();
    });
    setReloadKey((k) => k + 1);
  }

  return (
    <section className="w-full space-y-4">
      <Button asChild variant="outline">
        <BackButton href="/recurring/" label="Back to commitments" />
      </Button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{payment.name}</h1>
          <p className="text-sm text-muted-foreground">
            {displayAmount(payment.expectedAmountMinor)} · {payment.cadence} ·{" "}
            {payment.isIncome ? "income" : "expense"} · start {payment.startDate}
          </p>
        </div>
        <div className="flex gap-2">
          <EditButton
            label="Edit"
            href={`/recurring/detail/edit/?id=${encodeURIComponent(payment.id)}`}
          />
          <Button asChild variant="outline">
            <Link href={`/recurring/detail/resume/?id=${encodeURIComponent(payment.id)}`}>
              Resume
            </Link>
          </Button>
        </div>
      </div>
      <p className="text-sm">
        {payment.isActive ? "active" : `cancelled ${payment.cancelledDate ?? ""}`} ·{" "}
        {payment.isPaused ? `paused ${payment.pausedDate ?? ""}` : "not paused"} · autopay{" "}
        {payment.autopayEnabled ? "on" : "off"} · daily reminder{" "}
        {isReminderEligible(payment.cadence) ? "yes" : "no"} · subscription{" "}
        {payment.isSubscription ? "yes" : "no"}
      </p>
      {message ? (
        <p className="text-sm" role="status">
          {message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1">
        <Button
          size="sm"
          variant="outline"
          onClick={() => void act(() => pauseRecurring(ctx!, payment.id, today))}
        >
          Pause
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void act(() => restartRecurring(ctx!, payment.id, today))}
        >
          Restart
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void act(() => cancelRecurring(ctx!, payment.id, today))}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void act(() => reactivateRecurring(ctx!, payment.id, today))}
        >
          Reactivate
        </Button>
        {deleting ? (
          <>
            <Button
              size="sm"
              variant="destructive"
              onClick={() =>
                void act(async () => {
                  await deleteRecurring(ctx!, payment.id);
                  router.push("/recurring/");
                })
              }
            >
              Confirm delete
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDeleting(false)}>
              Keep schedule
            </Button>
          </>
        ) : (
          <DeleteButton label="Delete" onClick={() => setDeleting(true)} />
        )}
      </div>
      <p className="text-sm">
        Paid {paid.length} · scheduled {pending.length} · overdue {overdue.length} · bounced{" "}
        {bounced.length}.
      </p>
      <h2 className="font-semibold">Payment schedule</h2>
      <ul className={listClass}>
        {sorted.map((o) => (
          <li key={o.id} className="p-4 text-sm">
            <p className="font-medium">
              {o.dueDate} · {displayAmount(o.expectedAmountMinor)} ·{" "}
              {o.isPaid
                ? `paid ${o.paidDate ?? ""}${o.actualAmountMinor !== undefined ? ` ${displayAmount(o.actualAmountMinor)}` : ""}`
                : o.isBounced
                  ? `bounced ${o.bouncedDate ?? ""}`
                  : o.dueDate < today
                    ? "overdue"
                    : "scheduled"}
            </p>
            {o.linkedTransactionId ? (
              <Link
                className="text-xs underline"
                href={`/flow/detail/?id=${encodeURIComponent(o.linkedTransactionId)}`}
              >
                linked transaction
              </Link>
            ) : (
              <span className="text-xs text-muted-foreground">
                no linked transaction
                {o.isPaid ? " (explicit no-transaction or legacy; not fabricated)" : ""}
              </span>
            )}
            {!o.isPaid && confirm === o.id ? (
              <div className="mt-1 grid gap-1 sm:grid-cols-3">
                <input
                  className={inputClass}
                  aria-label="Actual amount"
                  inputMode="decimal"
                  value={actual[o.id] ?? (o.expectedAmountMinor / 100).toString()}
                  onChange={(e) => setActual({ ...actual, [o.id]: e.target.value })}
                />
                <input
                  aria-label="Payment date"
                  type="date"
                  className={inputClass}
                  value={paidOn[o.id] ?? today}
                  onChange={(e) => setPaidOn({ ...paidOn, [o.id]: e.target.value })}
                />
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={noTx[o.id] ?? false}
                    onChange={(e) => setNoTx({ ...noTx, [o.id]: e.target.checked })}
                  />{" "}
                  no transaction
                </label>
              </div>
            ) : null}
            <div className="mt-1 flex flex-wrap gap-1">
              {!o.isPaid && !o.isBounced ? (
                confirm === o.id ? (
                  <>
                    <Button size="sm" onClick={() => void markPaid(o)}>
                      Confirm paid
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setConfirm(o.id)}>
                    Mark paid
                  </Button>
                )
              ) : null}
              {o.isPaid ? (
                <Button size="sm" variant="outline" onClick={() => void unpaid(o)}>
                  Reverse payment
                </Button>
              ) : null}
              {o.isBounced ? (
                <Button size="sm" variant="outline" onClick={() => void setBounced(o, false)}>
                  Not bounced
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => void setBounced(o, true)}>
                  Bounced
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {sorted.length === 0 ? (
        <p className="text-sm text-muted-foreground">No occurrences.</p>
      ) : null}
    </section>
  );
}
