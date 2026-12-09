"use client";

import Link from "next/link";
import { PaymentIdentity } from "../ui/payment-identity";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { FinancialMetric, PageHeader } from "@/components/ui/finance";
import { BalanceBand, FormPanel, listClass } from "@/components/ui/workspace";
import { CardPaymentForm } from "./card-payment";
import { TransactionRow } from "../transactions/transaction-row";
import { Button } from "@/components/ui/button";
import { ContentTabs } from "@/components/ui/content-tabs";
import { EditButton } from "@/components/ui/icon-action-button";
import type {
  Account,
  CardPayment,
  CreditCardEMI,
  EMIInstallment,
  Transaction,
} from "@/domain/models/entities";
import { useDisplayAmount } from "../ui/use-display-amount";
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
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const displayAmount = useDisplayAmount();
  const ctx = useRepoContext();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;

  const [view, setView] = useState("Payments");
  const [transactionPeriod, setTransactionPeriod] = useState("All");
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
      if (!found || found.type !== "creditCard") {
        setStatus("not-found");
        return;
      }
      const [allTx, payments, emiList, cats, accounts] = await Promise.all([
        transactionsRepository(ctx!).list(),
        cardPaymentsRepository(ctx!).listByCard(id!),
        creditCardEmisRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
        accountsRepo.list(),
      ]);
      const cardTx = allTx.filter((t) => t.accountId === id || t.toAccountId === id);
      const cardEmis = emiList.filter((e) => e.accountId === id);
      const installmentLists = await Promise.all(
        cardEmis.map((e) => emiInstallmentsRepository(ctx!).listByParent(e.id)),
      );
      if (cancelled) return;
      setCard(found);
      setTransactions(cardTx);
      setCardPayments(payments);
      setEmis(cardEmis);
      setInstallments(installmentLists.flat());
      setToday(toLocalDate(ctx!.now()));
      setCategoryNames(Object.fromEntries(cats.map((c) => [c.id, c.name])));
      setAllCards(accounts.filter((a) => a.type === "creditCard"));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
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
  const availableCredit =
    account.creditLimitMinor !== undefined &&
    Number.isFinite(account.creditLimitMinor) &&
    Number.isFinite(account.balanceMinor)
      ? Math.max(account.creditLimitMinor - Math.max(account.balanceMinor, 0), 0)
      : null;
  const waiver = feeWaiverStatus(account, transactions, cardPayments, today);
  const totalCardDebt = creditCardDue(allCards);

  function totalsFor(p: { start: string; end: string } | null) {
    if (!p)
      return { flow: flowTotals(transactions), cats: [] as ReturnType<typeof categoryTotals> };
    const inPeriod = transactions.filter((t) => t.localDate >= p.start && t.localDate <= p.end);
    const periodObj = { start: p.start, endExclusive: addDays(p.end, 1) };
    return { flow: flowTotals(inPeriod, periodObj), cats: categoryTotals(inPeriod, periodObj) };
  }

  const current = totalsFor(period);
  const previous = totalsFor(prevPeriod);
  const billed = period
    ? transactions.filter((t) => t.localDate >= period.start && t.localDate <= period.end)
    : [];
  const unbilled = period ? transactions.filter((t) => t.localDate > period.end) : transactions;
  const sortedTx = [...transactions].sort((a, b) => b.occurredAt - a.occurredAt);

  const shown =
    transactionPeriod === "All"
      ? sortedTx
      : [...(transactionPeriod === "Billed" ? billed : unbilled)].sort(
          (a, b) => b.occurredAt - a.occurredAt,
        );
  return (
    <section className="w-full space-y-6">
      <PageHeader
        back={{ href: "/cards/", label: "Back to credit cards" }}
        title={account.name}
        context={`Credit card${account.network ? " · " + account.network : ""}`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <EditButton label="Edit card" href={`/accounts/detail/edit/?id=${account.id}`} />
          <FormPanel label="Record payment" onChange={() => setReloadKey((k) => k + 1)}>
            {(actions) => <CardPaymentForm {...actions} />}
          </FormPanel>
        </div>
      </PageHeader>
      <BalanceBand>
        <div>
          <dt className="sr-only">Artwork</dt>
          <dd>
            <PaymentIdentity name={account.name} image={account.cardArtwork} card />
          </dd>
        </div>
        <FinancialMetric large label="Outstanding" value={displayAmount(account.balanceMinor)} />
        <FinancialMetric
          label="Available credit"
          value={availableCredit === null ? "—" : displayAmount(availableCredit)}
        />
        <FinancialMetric
          label={band ? `Utilization · ${band}` : "Utilization"}
          value={util === null ? "—" : `${Math.round(util * 100)}%`}
        />
        <FinancialMetric label="Outstanding due" value={outstandingDue ?? "—"} />
      </BalanceBand>
      <section className="space-y-3 rounded-lg border bg-card p-4 text-sm">
        <h2 className="text-lg font-semibold">Statement cycle</h2>
        {period ? (
          <p>
            Period {period.start} → {period.end}. Billed{" "}
            {displayAmount(current.flow.netExpenseMinor)}. Unbilled{" "}
            {displayAmount(flowTotals(unbilled).netExpenseMinor)}.
          </p>
        ) : (
          <p>Set statement day to generate cycles.</p>
        )}
        <p>
          Statement day {account.statementDay ?? "—"}; due day {account.dueDay ?? "—"}.{" "}
          {dueDate ? `Next statement due ${dueDate}.` : ""}{" "}
          {outstandingDue ? `Outstanding due ${outstandingDue}.` : ""}{" "}
          {isOutstandingOverdue(account, today) ? <strong>Overdue.</strong> : null}
        </p>
        <p>
          Current billed {billed.length} tx; previous period net{" "}
          {displayAmount(previous.flow.netExpenseMinor)}.
        </p>
        <details>
          <summary className="cursor-pointer text-primary">Category breakdown</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Totals title="Current category totals" totals={current.cats} names={categoryNames} />
            <Totals title="Previous category totals" totals={previous.cats} names={categoryNames} />
          </div>
        </details>
      </section>

      <ContentTabs
        ariaLabel="Card activity"
        value={view}
        onSelect={setView}
        items={["Payments", "Transactions", "EMIs", "Fees & limits"].map((tab) => ({
          value: tab,
          label: tab,
        }))}
      />
      {view === "Fees & limits" && (
        <>
          <BalanceBand>
            <FinancialMetric
              label="Credit limit"
              value={
                account.creditLimitMinor === undefined
                  ? "—"
                  : displayAmount(account.creditLimitMinor)
              }
            />
            <FinancialMetric
              label="Annual fee"
              value={
                account.annualFeeMinor === undefined ? "—" : displayAmount(account.annualFeeMinor)
              }
            />
            <FinancialMetric label="Debt across cards" value={displayAmount(totalCardDebt)} />
          </BalanceBand>
          {waiver ? (
            <section className="rounded-lg border bg-card p-4 text-sm">
              <h2 className="mb-2 font-semibold">Fee-waiver progress</h2>
              <p>
                {displayAmount(waiver.spendMinor)} / {displayAmount(waiver.targetMinor)} (
                {Math.round(waiver.progress * 100)}%); remaining{" "}
                {displayAmount(waiver.remainingMinor)}; {waiver.daysLeft} days left. Fee period
                starts {account.feeYearStartDate ?? "—"}.
              </p>
            </section>
          ) : null}
        </>
      )}
      {view === "Payments" && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Payment history</h2>

          {cardPayments.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
              No card payments.
            </p>
          ) : (
            <ul className="space-y-2">
              {[...cardPayments]
                .sort((a, b) => b.date.localeCompare(a.date))
                .map((p) => (
                  <li key={p.id} className="rounded-lg border bg-card p-4 text-sm">
                    <p className="font-medium">
                      {p.type === "billPayment" ? "Bill payment" : "Cash advance"} · {p.date} ·{" "}
                      {displayAmount(p.amountMinor)}
                    </p>
                    <p className="text-muted-foreground">
                      {p.note}
                      {p.feeAmountMinor ? ` · fee ${displayAmount(p.feeAmountMinor)}` : ""}
                      {p.extraUnloggedAmountMinor
                        ? ` · extra ${displayAmount(p.extraUnloggedAmountMinor)}`
                        : ""}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-2 text-xs">
                      {p.sourceTransactionId ? (
                        <Link
                          className="underline"
                          href={`/flow/detail/?id=${encodeURIComponent(p.sourceTransactionId)}`}
                        >
                          Source transaction
                        </Link>
                      ) : null}
                      {p.feeTransactionId ? (
                        <Link
                          className="underline"
                          href={`/flow/detail/?id=${encodeURIComponent(p.feeTransactionId)}`}
                        >
                          Fee transaction
                        </Link>
                      ) : null}
                      {p.sourceAccountId ? (
                        <span>Source account</span>
                      ) : (
                        <span>No source account</span>
                      )}
                      {/* Reverse payment */}
                      <CardPaymentReverse
                        paymentId={p.id}
                        ctx={ctx}
                        onDone={() => setReloadKey((k) => k + 1)}
                      />
                    </div>
                  </li>
                ))}
            </ul>
          )}
        </section>
      )}
      {view === "EMIs" && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Associated EMIs</h2>
            <Button asChild size="sm">
              <Link href={`/cards/detail/emi/new/?id=${account.id}`}>New EMI</Link>
            </Button>
          </div>
          {emis.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">No EMIs.</p>
          ) : (
            <ul className="space-y-2">
              {emis.map((e) => {
                const inst = installments.filter((i) => i.parentId === e.id);
                return (
                  <li key={e.id} className="rounded-lg border bg-card p-4 text-sm">
                    <Link
                      className="font-medium underline"
                      href={`/emi/detail/?id=${encodeURIComponent(e.id)}`}
                    >
                      {e.name}
                    </Link>
                    <p className="mt-2 text-muted-foreground">
                      principal {displayAmount(e.principalAmountMinor)} · monthly{" "}
                      {displayAmount(e.monthlyAmountMinor)} · tenure {e.tenureMonths} · paid{" "}
                      {emiPaidCount(inst)} · remaining{" "}
                      {displayAmount(emiRemainingAmountMinor(e, inst))} ·{" "}
                      {e.isActive ? "active" : "inactive"}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      {view === "Transactions" && (
        <section className="space-y-3">
          <label className="flex items-center gap-3 text-sm">
            Statement activity
            <select
              className="rounded-md border bg-card p-2"
              value={transactionPeriod}
              onChange={(e) => setTransactionPeriod(e.target.value)}
            >
              {(period ? ["All", "Billed", "Unbilled"] : ["All"]).map((label) => (
                <option key={label}>{label}</option>
              ))}
            </select>
          </label>
          {shown.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
              No transactions in this period.
            </p>
          ) : (
            <ul className={listClass}>
              {shown.map((t) => (
                <li key={t.id} className="px-2">
                  <TransactionRow transaction={t} amount={t.amountMinor} context={t.localDate} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </section>
  );
}

function Totals({
  title,
  totals,
  names,
}: {
  title: string;
  totals: { categoryId: string | null; totalMinor: number }[];
  names: Record<string, string>;
}) {
  const displayAmount = useDisplayAmount();
  return (
    <div>
      <h3 className="font-medium">{title}</h3>
      {totals.length === 0 ? (
        <p className="text-muted-foreground">None</p>
      ) : (
        <ul>
          {totals.map((t) => (
            <li key={t.categoryId ?? "null"}>
              {t.categoryId ? (names[t.categoryId] ?? t.categoryId) : "Uncategorized"}:{" "}
              {displayAmount(t.totalMinor)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CardPaymentReverse({
  paymentId,
  ctx,
  onDone,
}: {
  paymentId: string;
  ctx: import("@/data/repositories/run").RepoContext | null;
  onDone: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState(false);
  async function reverse() {
    if (!ctx) return;
    setError(false);
    try {
      const { reverseCardPayment } = await import("@/data/repositories/card-payment-commands");
      const result = await reverseCardPayment(ctx, paymentId);
      if (!result.ok) {
        setError(true);
        return;
      }
      setConfirm(false);
      onDone();
    } catch {
      setError(true);
    }
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {error && <span role="alert">Could not reverse this payment.</span>}
      {confirm ? (
        <>
          <button className="underline" onClick={() => void reverse()}>
            Confirm reverse
          </button>
          <button onClick={() => setConfirm(false)}>Cancel</button>
        </>
      ) : (
        <button className="underline" onClick={() => setConfirm(true)}>
          Reverse payment
        </button>
      )}
    </span>
  );
}
