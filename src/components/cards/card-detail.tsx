"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { Button } from "@/components/ui/button";
import type { Account, CardPayment, CreditCardEMI, EMIInstallment, Transaction } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { addDays, addMonths, toLocalDate } from "@/domain/dates";
import { categoryTotals, creditCardDue, flowTotals } from "@/domain/services/aggregation";
import {
  cardUtilization,
  feeWaiverStatus,
  isOutstandingOverdue,
  outstandingDueDate,
  statementDueDate,
  statementPeriod,
  utilizationBand,
} from "@/domain/services/card";
import { emiPaidCount, emiRemainingAmountMinor } from "@/domain/services/emi";
import { accountsRepository } from "@/data/repositories/accounts";
import { transactionsRepository } from "@/data/repositories/transactions";
import { cardPaymentsRepository } from "@/data/repositories/cardPayments";
import { creditCardEmisRepository, emiInstallmentsRepository } from "@/data/repositories/loans";
import { categoriesRepository } from "@/data/repositories/categories";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";

const FIELDS = [{ key: "id", kind: "uuid", label: "card ID" }] as const;

export function CardDetail() {
  return <Suspense fallback={<p className="text-sm">Loading…</p>}><Inner /></Suspense>;
}

function Inner() {
  const ctx = useRepoContext();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;

  const [card, setCard] = useState<Account | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [cardPayments, setCardPayments] = useState<CardPayment[]>([]);
  const [emis, setEmis] = useState<CreditCardEMI[]>([]);
  const [installments, setInstallments] = useState<EMIInstallment[]>([]);
  const [categoryNames, setCategoryNames] = useState<Record<string, string>>({});
  const [allCards, setAllCards] = useState<Account[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [today, setToday] = useState("");

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const accountsRepo = accountsRepository(ctx!);
      const found = await accountsRepo.get(id!);
      if (cancelled) return;
      if (!found || found.type !== "creditCard") { setStatus("not-found"); return; }
      const [allTx, payments, emiList, cats, accounts] = await Promise.all([
        transactionsRepository(ctx!).list(),
        cardPaymentsRepository(ctx!).listByCard(id!),
        creditCardEmisRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
        accountsRepo.list(),
      ]);
      const cardTx = allTx.filter((t) => t.accountId === id || t.toAccountId === id);
      const cardEmis = emiList.filter((e) => e.accountId === id);
      const installmentLists = await Promise.all(cardEmis.map((e) => emiInstallmentsRepository(ctx!).listByParent(e.id)));
      if (cancelled) return;
      setCard(found); setTransactions(cardTx); setCardPayments(payments); setEmis(cardEmis); setInstallments(installmentLists.flat()); setToday(toLocalDate(ctx!.now()));
      setCategoryNames(Object.fromEntries(cats.map((c) => [c.id, c.name]))); setAllCards(accounts.filter((a) => a.type === "creditCard")); setStatus("ready");
    }
    void run().catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, [ctx, id, reloadKey]);

  

  if (reference.status === "missing") return <p>Missing card ID.</p>;
  if (reference.status === "invalid") return <p>Invalid card ID.</p>;
  if (status === "not-found") return <p>Credit card not found.</p>;
  if (status === "error") return <p role="alert">Credit card could not be loaded.</p>;
  if (!card) return <p>Loading…</p>;

  const account = card;
  const period = statementPeriod(account, today);
  const prevPeriod = period ? statementPeriod(account, addMonths(period.start, -1)) : null;
  const dueDate = period ? statementDueDate(account, period.end) : null;
  const outstandingDue = outstandingDueDate(account, today);
  const util = cardUtilization(account);
  const band = util === null ? null : utilizationBand(util);
  const availableCredit = account.creditLimitMinor !== undefined ? Math.max(account.creditLimitMinor - Math.max(account.balanceMinor, 0), 0) : null;
  const waiver = feeWaiverStatus(account, transactions, cardPayments, today);
  const totalCardDebt = creditCardDue(allCards);

  function totalsFor(p: { start: string; end: string } | null) {
    if (!p) return { flow: flowTotals(transactions), cats: [] as ReturnType<typeof categoryTotals> };
    const inPeriod = transactions.filter((t) => t.localDate >= p.start && t.localDate <= p.end);
    const periodObj = { start: p.start, endExclusive: addDays(p.end, 1) };
    return { flow: flowTotals(inPeriod, periodObj), cats: categoryTotals(inPeriod, periodObj) };
  }

  const current = totalsFor(period);
  const previous = totalsFor(prevPeriod);
  const billed = period ? transactions.filter((t) => t.localDate >= period.start && t.localDate <= period.end) : [];
  const unbilled = period ? transactions.filter((t) => t.localDate > period.end) : transactions;
  const sortedTx = [...transactions].sort((a, b) => b.occurredAt - a.occurredAt);

  return (
    <section className="mx-auto w-full max-w-3xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-2xl font-semibold tracking-tight">{account.name}</h1><p className="text-sm text-muted-foreground">Credit card{account.network ? ` · ${account.network}` : ""}</p></div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link href={`/accounts/detail/edit/?id=${encodeURIComponent(account.id)}`}>Edit card</Link></Button>
          <Button asChild><Link href={`/cards/detail/payment/?id=${encodeURIComponent(account.id)}`}>Record payment</Link></Button>
          <Button asChild variant="outline"><Link href={`/cards/detail/emi/new/?id=${encodeURIComponent(account.id)}`}>New EMI</Link></Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Metric label="Outstanding" value={formatPaise(account.balanceMinor)} hint="Positive = amount owed." />
        <Metric label="Available credit" value={availableCredit === null ? "—" : formatPaise(availableCredit)} />
        <Metric label="Credit limit" value={account.creditLimitMinor === undefined ? "—" : formatPaise(account.creditLimitMinor)} />
        <Metric label="Utilization" value={util === null ? "—" : `${Math.round(util * 100)}%`} {...(band ? { hint: band } : {})} />
        <Metric label="Card debt total" value={formatPaise(totalCardDebt)} />
        <Metric label="Annual fee" value={account.annualFeeMinor === undefined ? "—" : formatPaise(account.annualFeeMinor)} hint="No auto-charge." />
      </div>

      <section className="rounded-lg border p-4 text-sm space-y-2">
        <h2 className="font-semibold">Statement</h2>
        {period ? <p>Period {period.start} → {period.end}. Billed {formatPaise(current.flow.netExpenseMinor)}. Unbilled {formatPaise(flowTotals(unbilled).netExpenseMinor)}.</p> : <p>Set statement day to generate cycles.</p>}
        <p>Statement day {account.statementDay ?? "—"}; due day {account.dueDay ?? "—"}. {dueDate ? `Next statement due ${dueDate}.` : ""} {outstandingDue ? `Outstanding due ${outstandingDue}.` : ""} {isOutstandingOverdue(account, today) ? <strong>Overdue.</strong> : null}</p>
        <p>Current billed {billed.length} tx; previous period net {formatPaise(previous.flow.netExpenseMinor)}.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Totals title="Current category totals" totals={current.cats} names={categoryNames} />
          <Totals title="Previous category totals" totals={previous.cats} names={categoryNames} />
        </div>
      </section>

      {waiver ? <section className="rounded-lg border p-4 text-sm"><h2 className="mb-1 font-semibold">Fee-waiver progress</h2><p>{formatPaise(waiver.spendMinor)} / {formatPaise(waiver.targetMinor)} ({Math.round(waiver.progress * 100)}%); remaining {formatPaise(waiver.remainingMinor)}; {waiver.daysLeft} days left. Fee-year start {account.feeYearStartDate ?? "—"}.</p></section> : null}

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Card payments</h2>
        <Button asChild size="sm" variant="outline"><Link href={`/cards/detail/payment/?id=${encodeURIComponent(account.id)}`}>Add payment</Link></Button>
        {cardPayments.length === 0 ? <p className="text-sm text-muted-foreground">No card payments.</p> : (
          <ul className="space-y-2">{[...cardPayments].sort((a, b) => b.date.localeCompare(a.date)).map((p) => (
            <li key={p.id} className="rounded border p-3 text-sm">
              <p className="font-medium">{p.type} · {p.date} · {formatPaise(p.amountMinor)}</p>
              <p className="text-muted-foreground">{p.note}{p.feeAmountMinor ? ` · fee ${formatPaise(p.feeAmountMinor)}` : ""}{p.extraUnloggedAmountMinor ? ` · extra ${formatPaise(p.extraUnloggedAmountMinor)}` : ""}</p>
              <div className="mt-1 flex flex-wrap gap-2 text-xs">
                {p.sourceTransactionId ? <Link className="underline" href={`/flow/detail/?id=${encodeURIComponent(p.sourceTransactionId)}`}>source tx</Link> : null}
                {p.feeTransactionId ? <Link className="underline" href={`/flow/detail/?id=${encodeURIComponent(p.feeTransactionId)}`}>fee tx</Link> : null}
                {p.sourceAccountId ? <span>source account</span> : <span>no source account</span>}
                {/* payment reversal route */}
                <CardPaymentReverse paymentId={p.id} ctx={ctx} onDone={() => setReloadKey((k) => k + 1)} />
              </div>
            </li>
          ))}</ul>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">EMIs</h2>
        {emis.length === 0 ? <p className="text-sm text-muted-foreground">No EMIs.</p> : <ul className="space-y-2">{emis.map((e) => {
          const inst = installments.filter((i) => i.parentId === e.id);
          return <li key={e.id} className="rounded border p-3 text-sm"><Link className="font-medium underline" href={`/emi/detail/?id=${encodeURIComponent(e.id)}`}>{e.name}</Link><p>principal {formatPaise(e.principalAmountMinor)} · monthly {formatPaise(e.monthlyAmountMinor)} · tenure {e.tenureMonths} · paid {emiPaidCount(inst)} · remaining {formatPaise(emiRemainingAmountMinor(e, inst))} · {e.isActive ? "active" : "inactive"}</p></li>;
        })}</ul>}
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Transactions</h2>
        {sortedTx.length === 0 ? <p className="text-sm text-muted-foreground">No card transactions.</p> : <ul className="space-y-2">{sortedTx.map((t) => <li key={t.id} className="rounded border p-3 text-sm"><Link href={`/flow/detail/?id=${encodeURIComponent(t.id)}`}>{t.localDate} · {t.type} · {t.note || "—"} · {formatPaise(t.amountMinor)}</Link></li>)}</ul>}
      </section>
    </section>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="font-medium tabular-nums">{value}</p>{hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}</div>;
}

function Totals({ title, totals, names }: { title: string; totals: { categoryId: string | null; totalMinor: number }[]; names: Record<string, string> }) {
  return <div><h3 className="font-medium">{title}</h3>{totals.length === 0 ? <p className="text-muted-foreground">None</p> : <ul>{totals.map((t) => <li key={t.categoryId ?? "null"}>{(t.categoryId ? names[t.categoryId] ?? t.categoryId : "Uncategorized")}: {formatPaise(t.totalMinor)}</li>)}</ul>}</div>;
}

function CardPaymentReverse({ paymentId, ctx, onDone }: { paymentId: string; ctx: import("@/data/repositories/run").RepoContext | null; onDone: () => void }) {
  const [confirm, setConfirm] = useState(false);
  async function reverse() {
    if (!ctx) return;
    const { reverseCardPayment } = await import("@/data/repositories/card-payment-commands");
    await reverseCardPayment(ctx, paymentId);
    setConfirm(false); onDone();
  }
  return confirm ? <span className="inline-flex gap-1"><button className="underline" onClick={() => void reverse()}>Confirm reverse</button><button onClick={() => setConfirm(false)}>Cancel</button></span> : <button className="underline" onClick={() => setConfirm(true)}>Reverse payment</button>;
}
