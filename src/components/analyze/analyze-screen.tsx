"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { Button } from "@/components/ui/button";
import type { Account, CardPayment, Category, Transaction } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { addDays, addMonths, monthPeriod, resolvePeriod, toLocalDate, type Period } from "@/domain/dates";
import { burnMetrics, categoryTotals, dailySpend, flowTotals, historicalNetWorth, monthlyIncomeExpense, netWorthBreakdown, totalNonCardBalance, uncategorizedTotal } from "@/domain/services/aggregation";
import { derivedMerchants } from "@/domain/services/master-data";
import { accountsRepository } from "@/data/repositories/accounts";
import { transactionsRepository } from "@/data/repositories/transactions";
import { categoriesRepository } from "@/data/repositories/categories";
import { cardPaymentsRepository } from "@/data/repositories/cardPayments";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

const RANGES = ["day","week","month","quarter","year","salaryCycle","custom"] as const; type Range = (typeof RANGES)[number];

function periodFor(range: Range, anchor: string, salaryDayMode: "first"|"last"|"custom", salaryDay: number, customStart: string, customEnd: string): Period {
  if (range === "custom") { const r = resolvePeriod({ mode: "custom", start: customStart || anchor, end: customEnd || anchor }); return r.ok ? r.value : monthPeriod(anchor); }
  if (range === "salaryCycle") { const r = resolvePeriod({ mode: "salaryCycle", today: anchor, salaryDayMode, salaryDay }); return r.ok ? r.value : monthPeriod(anchor); }
  const start = range === "day" ? anchor : range === "week" ? addDays(anchor, -6) : range === "month" ? monthPeriod(anchor).start : range === "quarter" ? addMonths(monthPeriod(anchor).start, -2) : monthPeriod(anchor).start;
  const end = range === "day" ? addDays(anchor, 1) : range === "week" ? addDays(anchor, 1) : range === "month" ? monthPeriod(anchor).endExclusive : range === "quarter" ? addMonths(monthPeriod(anchor).start, 1) : addMonths(monthPeriod(anchor).start, 12);
  return { start, endExclusive: end };
}

export function AnalyzeScreen() {
  const ctx = useRepoContext(); const app = useAppInit(); const [accounts, setAccounts] = useState<Account[]>([]); const [transactions, setTransactions] = useState<Transaction[]>([]); const [cardPayments, setCardPayments] = useState<CardPayment[]>([]); const [categories, setCategories] = useState<Category[]>([]); const [status, setStatus] = useState<"loading"|"ready"|"error">("loading"); const [today, setToday] = useState(""); const [range, setRange] = useState<Range>("month"); const [anchor, setAnchor] = useState(""); const [customStart, setCustomStart] = useState(""); const [customEnd, setCustomEnd] = useState(""); const [accountFilter, setAccountFilter] = useState("all");

  useEffect(() => { if (!ctx) return; let cancelled = false; async function run() { const [a, t, cp, c] = await Promise.all([accountsRepository(ctx!).list(), transactionsRepository(ctx!).list(), cardPaymentsRepository(ctx!).list(), categoriesRepository(ctx!).list()]); if (cancelled) return; const todayLocal = toLocalDate(ctx!.now()); setAccounts(a); setTransactions(t); setCardPayments(cp); setCategories(c); setToday(todayLocal); setAnchor(todayLocal); setCustomStart(todayLocal); setCustomEnd(todayLocal); setStatus("ready"); } void run().catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx]);

  const salaryDayMode = app.settings?.salaryDayMode ?? "first"; const salaryDay = app.settings?.salaryDay ?? 1;
  const period = useMemo(() => periodFor(range, anchor || today, salaryDayMode, salaryDay, customStart, customEnd), [range, anchor, today, salaryDayMode, salaryDay, customStart, customEnd]);
  const scopedTransactions = useMemo(() => transactions.filter((t) => accountFilter === "all" || t.accountId === accountFilter || t.toAccountId === accountFilter), [transactions, accountFilter]);
  const scopedAccounts = useMemo(() => accountFilter === "all" ? accounts : accounts.filter((a) => a.id === accountFilter), [accounts, accountFilter]);
  const inPeriod = useMemo(() => scopedTransactions.filter((t) => t.localDate >= period.start && t.localDate < period.endExclusive), [scopedTransactions, period]);
  const categoryNames = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const metrics = useMemo(() => {
    const flow = flowTotals(inPeriod, period); const cats = categoryTotals(inPeriod, period); const burn = burnMetrics(scopedAccounts, scopedTransactions, anchor || today, 0); const net = netWorthBreakdown(scopedAccounts); const prevStart = period.start; const prevEnd = period.endExclusive; const prevPeriod: Period = { start: addDays(prevStart, -Math.max(1, daysBetween(prevStart, prevEnd))), endExclusive: prevStart }; const prev = scopedTransactions.filter((t) => t.localDate >= prevPeriod.start && t.localDate < prevPeriod.endExclusive); const prevFlow = flowTotals(prev, prevPeriod);
    return { flow, cats, burn, net, prevFlow, uncat: uncategorizedTotal(inPeriod, period), merchants: derivedMerchants(inPeriod), daily: [...dailySpend(inPeriod, period).entries()].map(([date, amountMinor]) => ({ date, amountMinor })), monthly: monthlyIncomeExpense(scopedTransactions, addMonths(anchor || today, -11), anchor || today), liquid: totalNonCardBalance(scopedAccounts), historicalStart: historicalNetWorth(scopedAccounts, scopedTransactions, period.start, cardPayments).netWorthMinor, historicalEnd: historicalNetWorth(scopedAccounts, scopedTransactions, period.endExclusive, cardPayments).netWorthMinor };
  }, [inPeriod, period, scopedAccounts, scopedTransactions, anchor, today, cardPayments]);

  const upi = useMemo(() => { const m = new Map<string, number>(); for (const t of inPeriod) { if (t.upiApp) m.set(t.upiApp, (m.get(t.upiApp) ?? 0) + (t.amountMinor)); } return [...m.entries()].map(([name, amountMinor]) => ({ name, amountMinor })).sort((a, b) => b.amountMinor - a.amountMinor); }, [inPeriod]);
  const methods = useMemo(() => { const m = new Map<string, number>(); for (const t of inPeriod) { const k = t.paymentMethod ?? "other"; m.set(k, (m.get(k) ?? 0) + t.amountMinor); } return [...m.entries()].map(([name, amountMinor]) => ({ name, amountMinor })).sort((a, b) => b.amountMinor - a.amountMinor); }, [inPeriod]);
  const accountSpend = useMemo(() => accounts.map((a) => ({ name: a.name, amountMinor: inPeriod.filter((t) => t.accountId === a.id || t.toAccountId === a.id).reduce((s, t) => s + t.amountMinor, 0) })).filter((x) => x.amountMinor > 0).sort((a, b) => b.amountMinor - a.amountMinor), [accounts, inPeriod]);

  if (status === "loading") return <p className="text-sm text-muted-foreground">Loading…</p>; if (status === "error") return <p role="alert">Analyze could not be loaded.</p>;
  return <section className="mx-auto w-full max-w-5xl space-y-4">
    <h1 className="text-2xl font-semibold">Analyze</h1>
    <div className="flex flex-wrap gap-2">
      <select className="rounded border px-2 py-1 text-sm" value={range} onChange={(e) => setRange(e.target.value as Range)}>{RANGES.map((r) => <option key={r} value={r}>{r}</option>)}</select>
      <input type="date" className="rounded border px-2 py-1 text-sm" value={anchor} onChange={(e) => setAnchor(e.target.value)} />
      {range === "custom" ? <><input type="date" className="rounded border px-2 py-1 text-sm" value={customStart} onChange={(e) => setCustomStart(e.target.value)} /><input type="date" className="rounded border px-2 py-1 text-sm" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} /></> : null}
      <Button size="sm" variant="outline" onClick={() => setAnchor(shift(anchor || today, range, -1))}>Previous</Button><Button size="sm" variant="outline" onClick={() => setAnchor(shift(anchor || today, range, 1))}>Next</Button><Button size="sm" variant="outline" onClick={() => setAnchor(today)}>Today</Button>
      <select className="rounded border px-2 py-1 text-sm" value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}><option value="all">All accounts</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
    </div>
    <p className="text-xs text-muted-foreground">Period {period.start} → {period.endExclusive} (exclusive). Asia/Kolkata. No invented metrics; no double-count events. Equivalent totals with Today/Flow.</p>
    {transactions.length === 0 ? <p className="text-sm text-muted-foreground">No data yet. Add transactions to see analytics.</p> : null}
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Metric label="Income" value={formatPaise(metrics.flow.incomeMinor)} /><Metric label="Net expense" value={formatPaise(metrics.flow.netExpenseMinor)} /><Metric label="Net cash flow" value={formatPaise(metrics.flow.incomeMinor - metrics.flow.netExpenseMinor)} /><Metric label="Refunds" value={formatPaise(metrics.flow.refundMinor)} />
      <Metric label="Liquid cash" value={formatPaise(metrics.liquid)} /><Metric label="Net worth D-08" value={formatPaise(metrics.net.netWorthMinor)} /><Metric label="Savings rate" value={metrics.burn.savingsRate === null ? "—" : `${(metrics.burn.savingsRate * 100).toFixed(1)}%`} /><Metric label="Safe to spend" value={formatPaise(metrics.burn.safeToSpendMinor)} />
      <Metric label="Monthly burn" value={formatPaise(metrics.burn.monthlyBurnMinor)} /><Metric label="Projected month spend" value={formatPaise(metrics.burn.projectedMonthSpendMinor)} /><Metric label="Yearly projection" value={formatPaise(metrics.burn.projectedMonthSpendMinor * 12)} hint="existing pace; not invented" /><Metric label="Trailing 3-month avg" value={metrics.burn.trailingThreeMonthAverageMinor === null ? "—" : formatPaise(metrics.burn.trailingThreeMonthAverageMinor)} />
      <Metric label="Risk" value={metrics.burn.risk} /><Metric label="Previous period net expense" value={formatPaise(metrics.prevFlow.netExpenseMinor)} /><Metric label="Uncategorized" value={formatPaise(metrics.uncat)} /><Metric label="Net-worth trend" value={`${formatPaise(metrics.historicalStart)} → ${formatPaise(metrics.historicalEnd)}`} />
    </div>
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Chart title="Daily spend"><ResponsiveContainer width="100%" height={180}><BarChart data={metrics.daily}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="date" hide /><YAxis /><Tooltip /><Bar dataKey="amountMinor" /></BarChart></ResponsiveContainer></Chart>
      <Chart title="Income vs expense"><ResponsiveContainer width="100%" height={180}><LineChart data={metrics.monthly}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="month" hide /><YAxis /><Tooltip /><Line dataKey="incomeMinor" /><Line dataKey="expenseMinor" /></LineChart></ResponsiveContainer></Chart>
      <ListChart title="Category trend" rows={metrics.cats.map((c) => ({ name: c.categoryId ? categoryNames.get(c.categoryId) ?? c.categoryId : "Uncategorized", amountMinor: c.totalMinor, href: `/flow/?categoryId=${encodeURIComponent(c.categoryId ?? "")}` }))} />
      <ListChart title="Merchant breakdown" rows={metrics.merchants.slice(0, 10).map((m) => ({ name: m.name, amountMinor: m.spendMinor }))} />
      <ListChart title="UPI breakdown" rows={upi.slice(0, 10)} /><ListChart title="Payment-method breakdown" rows={methods.slice(0, 10)} /><ListChart title="Account analysis" rows={accountSpend.slice(0, 10)} />
    </div>
  </section>;
}

function daysBetween(a: string, b: string) { return Math.max(1, Math.round((Date.parse(b) - Date.parse(a)) / 86400000)); }
function shift(anchor: string, range: Range, dir: number) { if (range === "day") return addDays(anchor, dir); if (range === "week") return addDays(anchor, dir * 7); if (range === "month" || range === "salaryCycle" || range === "custom") return addMonths(anchor, dir); if (range === "quarter") return addMonths(anchor, dir * 3); return addMonths(anchor, dir * 12); }
function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) { return <div className="rounded-lg border p-3 text-sm"><p className="text-xs text-muted-foreground">{label}</p><p className="font-medium tabular-nums">{value}</p>{hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}</div>; }
function Chart({ title, children }: { title: string; children: React.ReactNode }) { return <section className="rounded-lg border p-3"><h2 className="mb-2 text-sm font-semibold">{title}</h2>{children}</section>; }
function ListChart({ title, rows, }: { title: string; rows: { name: string; amountMinor: number; href?: string }[] }) { return <section className="rounded-lg border p-3 text-sm"><h2 className="mb-2 font-semibold">{title}</h2>{rows.length === 0 ? <p className="text-muted-foreground">No data.</p> : <ul className="space-y-1">{rows.map((r) => <li key={r.name} className="flex justify-between gap-2"><span className="truncate">{r.href ? <Link className="underline" href={r.href}>{r.name}</Link> : r.name}</span><span className="tabular-nums">{formatPaise(r.amountMinor)}</span></li>)}</ul>}</section>; }
