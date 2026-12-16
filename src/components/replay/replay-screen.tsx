"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { categoryTotals } from "@/domain/services/aggregation";
import { monthLabel } from "../reports/report-controls";
import { FinancialMetric as Metric, PageHeader, controlClass } from "../ui/finance";
import { BalanceBand } from "../ui/workspace";
import { Button } from "@/components/ui/button";
import type {
  Account,
  CardPayment,
  Category,
  RecurringPayment,
  Transaction,
} from "@/domain/models/entities";
import type { MoneyEvent } from "@/domain/models/entities";
import { toLocalDate } from "@/domain/dates";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import {
  buildMonthlyReplay,
  lastCompletedMonthStart,
  lastDayOfReplayMonth,
  nextReplayMonth,
  previousReplayMonth,
  replayMonthKey,
} from "@/domain/services/replay";
import { accountsRepository } from "@/data/repositories/accounts";
import { cardPaymentsRepository } from "@/data/repositories/cardPayments";
import { categoriesRepository } from "@/data/repositories/categories";
import { eventsRepository } from "@/data/repositories/events-read";
import { recurringPaymentsRepository } from "@/data/repositories/recurring";
import { transactionsRepository } from "@/data/repositories/transactions";

export function ReplayScreen() {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const [events, setEvents] = useState<MoneyEvent[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [cardPayments, setCardPayments] = useState<CardPayment[]>([]);
  const [recurringPayments, setRecurringPayments] = useState<RecurringPayment[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [today, setToday] = useState("");
  const [month, setMonth] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const todayLocal = toLocalDate(ctx!.now());
      const [ev, a, t, cp, rp, c] = await Promise.all([
        eventsRepository(ctx!).list(),
        accountsRepository(ctx!).list(),
        transactionsRepository(ctx!).list(),
        cardPaymentsRepository(ctx!).list(),
        recurringPaymentsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
      ]);
      if (cancelled) return;
      setEvents(ev);
      setAccounts(a);
      setTransactions(t);
      setCardPayments(cp);
      setRecurringPayments(rp);
      setCategories(c);
      setToday(todayLocal);
      setMonth(lastCompletedMonthStart(todayLocal));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  const replay = useMemo(() => {
    if (!today || !month) return null;
    return buildMonthlyReplay({
      events,
      accounts,
      transactions,
      cardPayments,
      recurringPayments,
      today,
      month,
      categoryNames: new Map(categories.map((c) => [c.id, c.name])),
    });
  }, [events, accounts, transactions, cardPayments, recurringPayments, today, month, categories]);
  const monthEvents = useMemo(
    () =>
      replay
        ? events.filter(
            (e) => e.localDate >= replay.period.start && e.localDate < replay.period.endExclusive,
          )
        : [],
    [events, replay],
  );

  if (status === "loading") return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (status === "error") return <p role="alert">Monthly Replay could not be loaded.</p>;
  if (!replay) return null;
  return (
    <section className="w-full space-y-4">
      <PageHeader context="Monthly Replay" title={monthLabel(replay.monthStart)} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setMonth(previousReplayMonth(replay.monthStart))}
        >
          Previous
        </Button>
        <input
          type="month"
          aria-label="Review month"
          className={controlClass}
          value={replayMonthKey(replay.monthStart)}
          onChange={(e) => e.target.value && setMonth(`${e.target.value}-01`)}
        />
        <Button
          size="sm"
          variant="outline"
          onClick={() => setMonth(nextReplayMonth(replay.monthStart))}
        >
          Next
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setMonth(lastCompletedMonthStart(today))}
        >
          Last completed
        </Button>
        <span className="text-xs text-muted-foreground">
          {replay.period.start} → {lastDayOfReplayMonth(replay.monthStart)} · Asia/Kolkata
        </span>
      </div>
      <nav className="flex flex-wrap gap-2 text-xs">
        <a className="underline" href="#summary">
          Summary
        </a>
        <a className="underline" href="#income">
          Income
        </a>
        <a className="underline" href="#purchases">
          Purchases
        </a>
        <a className="underline" href="#investments">
          Investments
        </a>
        <a className="underline" href="#bills">
          Bills
        </a>
        <a className="underline" href="#insights">
          Insights
        </a>
      </nav>
      {monthEvents.length === 0 ? (
        <p className="rounded-lg border p-3 text-sm text-muted-foreground">
          No recorded financial activity this month. Choose another month to review.
        </p>
      ) : null}
      <section id="summary" className="space-y-2">
        <BalanceBand>
          <Metric large label="Approximate savings" value={displayAmount(replay.savingsMinor)} />
          <Metric label="Income" value={displayAmount(replay.incomeMinor)} />
          <Metric label="Purchases" value={displayAmount(replay.purchasesMinor)} />
          <Metric label="Bills" value={displayAmount(replay.billsMinor)} />
          <Metric label="Invested" value={displayAmount(replay.investedMinor)} />
        </BalanceBand>
        <p className="text-xs text-muted-foreground">
          Income left after purchases, bills and investments.
        </p>
      </section>
      <AmountSection
        id="income"
        title="Income by type/source"
        rows={replay.incomeItems}
        period={replay.period}
      />
      <AmountSection
        id="categories"
        title="Spending by category · after refunds"
        rows={categoryTotals(transactions, replay.period)
          .slice(0, 5)
          .map((item) => ({
            name: categories.find((c) => c.id === item.categoryId)?.name ?? "Uncategorized",
            amountMinor: item.totalMinor,
          }))}
        period={replay.period}
        empty="No category spending this month."
      />
      <AmountSection
        id="purchases"
        title="Major purchases"
        rows={replay.majorPurchases.slice(0, 10)}
        period={replay.period}
        empty="No purchases."
      />
      <AmountSection
        id="investments"
        title="Investments by instrument"
        rows={replay.investmentsByInstrument}
        period={replay.period}
        empty="No investments."
      />
      <AmountSection
        id="bills"
        title="Bills by type"
        rows={replay.billsByType}
        period={replay.period}
        empty="No bills."
      />
      <h2 className="font-semibold">Where the month ended</h2>
      <BalanceBand>
        <Metric label="Net-worth start" value={displayAmount(replay.netWorthStartMinor)} />
        <Metric label="Net-worth end" value={displayAmount(replay.netWorthEndMinor)} />
        <Metric label="Net-worth change" value={displayAmount(replay.netWorthChangeMinor)} />
      </BalanceBand>
      <section id="insights" className="border-t py-4 text-sm">
        <h2 className="mb-2 font-semibold">What stood out</h2>
        {replay.insights.length === 0 ? (
          <p className="text-muted-foreground">No insights for months without sufficient data.</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5">
            {replay.insights.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
function AmountSection({
  id,
  title,
  rows,
  period,
  empty = "None.",
}: {
  id: string;
  title: string;
  rows: readonly { name: string; amountMinor: number }[];
  period: { start: string; endExclusive: string };
  empty?: string;
}) {
  const displayAmount = useDisplayAmount();
  return (
    <section id={id} className="border-t py-4 text-sm">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">{empty}</p>
      ) : (
        <>
          <ul className="divide-y">
            {rows.map((r, i) => (
              <li key={`${r.name}-${i}`} className="flex justify-between gap-3 py-2">
                <span className="truncate">{r.name}</span>
                <span className="money shrink-0 text-right break-words">
                  {displayAmount(r.amountMinor)}
                </span>
              </li>
            ))}
          </ul>
          <Link
            className="mt-2 inline-block text-xs text-primary underline"
            href={`/flow/?from=${period.start}&to=${lastDayOfReplayMonth(period.start)}`}
          >
            All transactions this month →
          </Link>
        </>
      )}
    </section>
  );
}
