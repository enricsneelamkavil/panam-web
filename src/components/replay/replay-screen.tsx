"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Account, CardPayment, Category, RecurringPayment, Transaction } from "@/domain/models/entities";
import type { MoneyEvent } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { toLocalDate } from "@/domain/dates";
import { buildMonthlyReplay, lastCompletedMonthStart, lastDayOfReplayMonth, nextReplayMonth, previousReplayMonth, replayMonthKey } from "@/domain/services/replay";
import { accountsRepository } from "@/data/repositories/accounts";
import { cardPaymentsRepository } from "@/data/repositories/cardPayments";
import { categoriesRepository } from "@/data/repositories/categories";
import { eventsRepository } from "@/data/repositories/events-read";
import { recurringPaymentsRepository } from "@/data/repositories/recurring";
import { transactionsRepository } from "@/data/repositories/transactions";
import { useRepoContext } from "@/state/use-repo-context";

export function ReplayScreen() {
  const ctx = useRepoContext(); const [events, setEvents] = useState<MoneyEvent[]>([]); const [accounts, setAccounts] = useState<Account[]>([]); const [transactions, setTransactions] = useState<Transaction[]>([]); const [cardPayments, setCardPayments] = useState<CardPayment[]>([]); const [recurringPayments, setRecurringPayments] = useState<RecurringPayment[]>([]); const [categories, setCategories] = useState<Category[]>([]); const [today, setToday] = useState(""); const [month, setMonth] = useState(""); const [status, setStatus] = useState<"loading"|"ready"|"error">("loading");

  useEffect(() => { if (!ctx) return; let cancelled = false; async function run() { const todayLocal = toLocalDate(ctx!.now()); const [ev, a, t, cp, rp, c] = await Promise.all([eventsRepository(ctx!).list(), accountsRepository(ctx!).list(), transactionsRepository(ctx!).list(), cardPaymentsRepository(ctx!).list(), recurringPaymentsRepository(ctx!).list(), categoriesRepository(ctx!).list()]); if (cancelled) return; setEvents(ev); setAccounts(a); setTransactions(t); setCardPayments(cp); setRecurringPayments(rp); setCategories(c); setToday(todayLocal); setMonth(replayMonthKey(lastCompletedMonthStart(todayLocal))); setStatus("ready"); } void run().catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx]);

  const replay = useMemo(() => { if (!today || !month) return null; return buildMonthlyReplay({ events, accounts, transactions, cardPayments, recurringPayments, today, month, categoryNames: new Map(categories.map((c) => [c.id, c.name])) }); }, [events, accounts, transactions, cardPayments, recurringPayments, today, month, categories]);
  const monthEvents = useMemo(() => replay ? events.filter((e) => e.localDate >= replay.period.start && e.localDate < replay.period.endExclusive) : [], [events, replay]);

  if (status === "loading") return <p className="text-sm text-muted-foreground">Loading…</p>; if (status === "error") return <p role="alert">Monthly Replay could not be loaded.</p>; if (!replay) return null;
  return <section className="mx-auto w-full max-w-4xl space-y-4">
    <h1 className="text-2xl font-semibold">Monthly Replay</h1>
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" onClick={() => setMonth(replayMonthKey(previousReplayMonth(replay.monthStart)))}>Previous</Button>
      <input type="month" className="rounded border px-2 py-1 text-sm" value={replayMonthKey(replay.monthStart)} onChange={(e) => setMonth(e.target.value)} />
      <Button size="sm" variant="outline" onClick={() => setMonth(replayMonthKey(nextReplayMonth(replay.monthStart)))}>Next</Button>
      <Button size="sm" variant="outline" onClick={() => setMonth(replayMonthKey(lastCompletedMonthStart(today)))}>Last completed</Button>
      <span className="text-xs text-muted-foreground">{replay.period.start} → {lastDayOfReplayMonth(replay.monthStart)} · Asia/Kolkata</span>
    </div>
    <nav className="flex flex-wrap gap-2 text-xs"><a className="underline" href="#summary">Summary</a><a className="underline" href="#income">Income</a><a className="underline" href="#purchases">Purchases</a><a className="underline" href="#investments">Investments</a><a className="underline" href="#bills">Bills</a><a className="underline" href="#insights">Insights</a></nav>
    {monthEvents.length === 0 ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">No MoneyEvents for this month. No fabricated insights.</p> : null}
    <div id="summary" className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Metric label="Income" value={formatPaise(replay.incomeMinor)} /><Metric label="Purchases" value={formatPaise(replay.purchasesMinor)} /><Metric label="Bills" value={formatPaise(replay.billsMinor)} /><Metric label="Invested" value={formatPaise(replay.investedMinor)} /><Metric label="Approximate savings" value={formatPaise(replay.savingsMinor)} /><Metric label="Net-worth start" value={formatPaise(replay.netWorthStartMinor)} /><Metric label="Net-worth end" value={formatPaise(replay.netWorthEndMinor)} /><Metric label="Net-worth change" value={formatPaise(replay.netWorthChangeMinor)} /></div>
    <p className="text-xs text-muted-foreground">Approximate savings = income − purchases − bills − investments. Totals reuse MoneyEvent; no transaction + event double-count. Replay projections are not actual insights when data is absent.</p>
    <AmountSection id="income" title="Income by type/source" rows={replay.incomeItems} period={replay.period} />
    <AmountSection id="purchases" title="Major purchases" rows={replay.majorPurchases.slice(0, 10)} period={replay.period} empty="No purchases." />
    <AmountSection id="investments" title="Investments by instrument" rows={replay.investmentsByInstrument} period={replay.period} empty="No investments." />
    <AmountSection id="bills" title="Bills by type" rows={replay.billsByType} period={replay.period} empty="No bills." />
    <section id="insights" className="rounded-lg border p-3 text-sm"><h2 className="mb-2 font-semibold">Insights (up to three)</h2>{replay.insights.length === 0 ? <p className="text-muted-foreground">No insights for months without sufficient data.</p> : <ul className="list-disc space-y-1 pl-5">{replay.insights.map((i) => <li key={i}>{i}</li>)}</ul>}</section>
  </section>;
}
function Metric({ label, value }: { label: string; value: string }) { return <div className="rounded-lg border p-3 text-sm"><p className="text-xs text-muted-foreground">{label}</p><p className="font-medium tabular-nums">{value}</p></div>; }
function AmountSection({ id, title, rows, period, empty = "None." }: { id: string; title: string; rows: readonly { name: string; amountMinor: number }[]; period: { start: string; endExclusive: string }; empty?: string }) { return <section id={id} className="rounded-lg border p-3 text-sm"><h2 className="mb-2 font-semibold">{title}</h2>{rows.length === 0 ? <p className="text-muted-foreground">{empty}</p> : <ul className="space-y-1">{rows.map((r, i) => <li key={`${r.name}-${i}`} className="flex justify-between gap-2"><span className="truncate">{r.name}</span><span className="flex items-center gap-2"><span className="tabular-nums">{formatPaise(r.amountMinor)}</span><Link className="text-xs underline" href={`/flow/?from=${period.start}&to=${period.endExclusive}`}>Flow</Link></span></li>)}</ul>}</section>; }
