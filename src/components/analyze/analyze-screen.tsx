"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  Legend,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { ReportViews } from "../reports/report-controls";
import { BalanceBand } from "../ui/workspace";
import {
  FinancialMetric as Metric,
  PageHeader,
  toolbarControlClass,
  DataState,
} from "../ui/finance";
import { Button } from "@/components/ui/button";
import { FutureScreen } from "@/components/future/future-screen";
import type { Account, CardPayment, Category, Transaction } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import {
  addDays,
  addMonths,
  daysBetweenInclusive,
  monthKey,
  monthPeriod,
  resolvePeriod,
  toLocalDate,
  type Period,
} from "@/domain/dates";
import { unpaidCommitmentsThroughMonthEnd, type DuesInput } from "@/domain/services/dues";
import {
  balanceHistory,
  burnMetrics,
  categoryTotals,
  cumulativeSpendThisMonthVsLastMonth,
  paymentMethodBreakdown,
  dailySpend,
  flowTotals,
  historicalNetWorth,
  monthlyIncomeExpense,
  netWorthBreakdown,
  totalNonCardBalance,
  uncategorizedTotal,
} from "@/domain/services/aggregation";
import { derivedMerchants, derivedUpiApps } from "@/domain/services/master-data";
import { accountsRepository } from "@/data/repositories/accounts";
import { transactionsRepository } from "@/data/repositories/transactions";
import { categoriesRepository } from "@/data/repositories/categories";
import { cardPaymentsRepository } from "@/data/repositories/cardPayments";
import { loadSchedules } from "../commitments/load-schedules";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

const compactRupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  notation: "compact",
  maximumFractionDigits: 1,
});
const axisTick = { fontSize: 11, fill: "var(--muted-foreground)" };
const rupeeAxis = {
  width: 60,
  tick: axisTick,
  tickFormatter: (value: number) => compactRupees.format(value / 100),
};
const RANGES = ["day", "week", "month", "quarter", "year", "salaryCycle", "custom"] as const;
type Range = (typeof RANGES)[number];

function periodFor(
  range: Range,
  anchor: string,
  salaryDayMode: "first" | "last" | "custom",
  salaryDay: number,
  customStart: string,
  customEnd: string,
): Period {
  const safeAnchor = anchor || "1970-01-01";
  if (range === "custom") {
    const r = resolvePeriod({
      mode: "custom",
      start: customStart || safeAnchor,
      end: customEnd || safeAnchor,
    });
    return r.ok ? r.value : monthPeriod(safeAnchor);
  }
  if (range === "salaryCycle") {
    const r = resolvePeriod({ mode: "salaryCycle", today: safeAnchor, salaryDayMode, salaryDay });
    return r.ok ? r.value : monthPeriod(safeAnchor);
  }
  const monthStart = monthPeriod(safeAnchor).start;
  const quarterStart = addMonths(monthStart, -2);
  const yearStart = `${safeAnchor.slice(0, 4)}-01-01`;
  const start =
    range === "day"
      ? safeAnchor
      : range === "week"
        ? addDays(safeAnchor, -6)
        : range === "month"
          ? monthStart
          : range === "quarter"
            ? quarterStart
            : range === "year"
              ? yearStart
              : monthStart;
  const end =
    range === "day"
      ? addDays(safeAnchor, 1)
      : range === "week"
        ? addDays(safeAnchor, 1)
        : range === "month"
          ? monthPeriod(safeAnchor).endExclusive
          : range === "quarter"
            ? addMonths(quarterStart, 3)
            : range === "year"
              ? addMonths(yearStart, 12)
              : monthPeriod(safeAnchor).endExclusive;
  return { start, endExclusive: end };
}

export const ANALYSE_VIEWS = ["Spending", "Breakdowns", "Balance", "Planning", "Outlook"] as const;
export type AnalyseView = (typeof ANALYSE_VIEWS)[number];

export function AnalyzeScreen() {
  const [view, setView] = useState<AnalyseView>("Spending");
  const ctx = useRepoContext();
  const app = useAppInit();
  const amountsHidden = app.settings?.amountsHidden ?? false;
  const amount = (value: number): string => (amountsHidden ? "••••" : formatPaise(value));
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [cardPayments, setCardPayments] = useState<CardPayment[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [today, setToday] = useState("");
  const [range, setRange] = useState<Range>("month");
  const [anchor, setAnchor] = useState("");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [accountFilter, setAccountFilter] = useState("all");
  const [heatMonth, setHeatMonth] = useState("");
  const [selectedDay, setSelectedDay] = useState("");
  const [duesInput, setDuesInput] = useState<DuesInput | null>(null);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const schedules = await loadSchedules(ctx!);
      const [a, t, cp, c] = await Promise.all([
        accountsRepository(ctx!).list(),
        transactionsRepository(ctx!).list(),
        cardPaymentsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
      ]);
      if (cancelled) return;
      const todayLocal = toLocalDate(ctx!.now());
      setAccounts(a);
      setTransactions(t);
      setCardPayments(cp);
      setCategories(c);
      setDuesInput(schedules);
      setToday(todayLocal);
      setAnchor(todayLocal);
      setCustomStart(todayLocal);
      setCustomEnd(todayLocal);
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  const salaryDayMode = app.settings?.salaryDayMode ?? "first";
  const salaryDay = app.settings?.salaryDay ?? 1;
  const effectiveAnchor = anchor || today || "1970-01-01";
  const period = useMemo(
    () => periodFor(range, effectiveAnchor, salaryDayMode, salaryDay, customStart, customEnd),
    [range, effectiveAnchor, salaryDayMode, salaryDay, customStart, customEnd],
  );
  const scopedTransactions = useMemo(
    () =>
      transactions.filter(
        (t) =>
          accountFilter === "all" ||
          t.accountId === accountFilter ||
          t.toAccountId === accountFilter,
      ),
    [transactions, accountFilter],
  );
  const scopedAccounts = useMemo(
    () => (accountFilter === "all" ? accounts : accounts.filter((a) => a.id === accountFilter)),
    [accounts, accountFilter],
  );
  const inPeriod = useMemo(
    () =>
      scopedTransactions.filter(
        (t) => t.localDate >= period.start && t.localDate < period.endExclusive,
      ),
    [scopedTransactions, period],
  );
  const categoryNames = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const metrics = useMemo(() => {
    const flow = flowTotals(inPeriod, period);
    const cats = categoryTotals(inPeriod, period);
    const commitments = duesInput
      ? unpaidCommitmentsThroughMonthEnd(duesInput, effectiveAnchor)
      : 0;
    const burn = burnMetrics(scopedAccounts, scopedTransactions, effectiveAnchor, commitments);
    const net = netWorthBreakdown(scopedAccounts);
    const prevStart = period.start;
    const prevEnd = period.endExclusive;
    const prevPeriod: Period = {
      start: addDays(prevStart, -daysBetweenInclusive(prevStart, addDays(prevEnd, -1))),
      endExclusive: prevStart,
    };
    const prev = scopedTransactions.filter(
      (t) => t.localDate >= prevPeriod.start && t.localDate < prevPeriod.endExclusive,
    );
    const prevFlow = flowTotals(prev, prevPeriod);
    return {
      flow,
      cats,
      burn,
      net,
      commitments,
      prevFlow,
      uncat: uncategorizedTotal(inPeriod, period),
      merchants: derivedMerchants(inPeriod),
      daily: [...dailySpend(inPeriod, period).entries()]
        .map(([date, amountMinor]) => ({ date, amountMinor }))
        .sort((a, b) => a.date.localeCompare(b.date)),
      monthly: monthlyIncomeExpense(
        scopedTransactions,
        addMonths(effectiveAnchor, -11),
        effectiveAnchor,
      ),
      liquid: totalNonCardBalance(scopedAccounts),
      historicalStart: historicalNetWorth(
        scopedAccounts,
        scopedTransactions,
        period.start,
        cardPayments,
      ).netWorthMinor,
      historicalEnd: historicalNetWorth(
        scopedAccounts,
        scopedTransactions,
        period.endExclusive,
        cardPayments,
      ).netWorthMinor,
    };
  }, [
    inPeriod,
    period,
    scopedAccounts,
    scopedTransactions,
    effectiveAnchor,
    cardPayments,
    duesInput,
  ]);

  const upi = useMemo(
    () => derivedUpiApps(inPeriod).map((x) => ({ name: x.name, amountMinor: x.spendMinor })),
    [inPeriod],
  );
  const methods = useMemo(() => paymentMethodBreakdown(inPeriod), [inPeriod]);
  const accountSpend = useMemo(
    () =>
      accounts
        .map((a) => ({
          name: a.name,
          amountMinor: flowTotals(
            inPeriod.filter((t) => t.accountId === a.id || t.toAccountId === a.id),
            period,
          ).netExpenseMinor,
        }))
        .filter((x) => x.amountMinor > 0)
        .sort((a, b) => b.amountMinor - a.amountMinor),
    [accounts, inPeriod, period],
  );

  const heatPeriod = monthPeriod(heatMonth ? `${heatMonth}-01` : effectiveAnchor);
  const heatSpend = dailySpend(scopedTransactions, heatPeriod);
  const selectedDayAmount = selectedDay
    ? (metrics.daily.find((d) => d.date === selectedDay)?.amountMinor ?? 0)
    : 0;

  function navigatePeriod(direction: number) {
    if (range === "custom") {
      const length = daysBetweenInclusive(
        customStart || effectiveAnchor,
        customEnd || effectiveAnchor,
      );
      const start = customStart || effectiveAnchor;
      const end = customEnd || effectiveAnchor;
      setCustomStart(addDays(start, direction * length));
      setCustomEnd(addDays(end, direction * length));
      return;
    }
    setAnchor(shift(effectiveAnchor, range, direction));
  }

  if (status === "loading") return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (status === "error") return <p role="alert">Analyze could not be loaded.</p>;

  const pageHeader = (
    <PageHeader title="Insights" context="Financial reports">
      <Button asChild>
        <Link href="/replay/">Monthly Replay</Link>
      </Button>
    </PageHeader>
  );
  const reportViews = <ReportViews views={ANALYSE_VIEWS} selected={view} onSelect={setView} />;

  if (view === "Outlook") {
    return (
      <section className="w-full space-y-4">
        {pageHeader}
        {reportViews}
        <FutureScreen embedded />
      </section>
    );
  }

  return (
    <section className="w-full space-y-4">
      {pageHeader}
      {reportViews}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Reporting period"
          className={toolbarControlClass}
          value={range}
          onChange={(e) => setRange(e.target.value as Range)}
        >
          {RANGES.map((r) => (
            <option key={r} value={r}>
              {r === "salaryCycle" ? "Salary cycle" : r[0]!.toUpperCase() + r.slice(1)}
            </option>
          ))}
        </select>
        <input
          type="date"
          className={toolbarControlClass}
          aria-label="Reference date"
          value={anchor}
          onChange={(e) => setAnchor(e.target.value)}
        />
        {range === "custom" ? (
          <>
            <input
              type="date"
              className={toolbarControlClass}
              aria-label="Period start"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
            />
            <input
              type="date"
              className={toolbarControlClass}
              aria-label="Period end"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
            />
          </>
        ) : null}
        <select
          className={toolbarControlClass}
          aria-label="Filter accounts"
          value={accountFilter}
          onChange={(e) => setAccountFilter(e.target.value)}
        >
          <option value="all">All accounts</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <div className="ml-auto flex flex-wrap items-center gap-2" aria-label="Date navigation">
          <Button variant="outline" onClick={() => navigatePeriod(-1)}>
            Previous
          </Button>
          <Button variant="outline" onClick={() => navigatePeriod(1)}>
            Next
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setAnchor(today);
              if (range === "custom") {
                setCustomStart(today);
                setCustomEnd(today);
              }
            }}
          >
            Today
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        {period.start} – {addDays(period.endExclusive, -1)} ·{" "}
        {accounts.find((a) => a.id === accountFilter)?.name ?? "All accounts"}
      </p>
      <BalanceBand>
        <Metric large label="Earned" value={amount(metrics.flow.incomeMinor)} />
        <Metric large label="Spent after refunds" value={amount(metrics.flow.netExpenseMinor)} />
        <Metric label="Previous period spending" value={amount(metrics.prevFlow.netExpenseMinor)} />
        <Metric
          label="Net cash flow"
          value={amount(metrics.flow.incomeMinor - metrics.flow.netExpenseMinor)}
        />
      </BalanceBand>
      {!inPeriod.length && (
        <DataState message="No transactions in this period for the selected accounts." />
      )}
      {view === "Balance" && (
        <>
          <h2 className="font-semibold">Safe to spend</h2>
          <BalanceBand>
            <Metric large label="Safe to spend" value={amount(metrics.burn.safeToSpendMinor)} />
            <Metric label="Liquid cash" value={amount(metrics.liquid)} />
            <Metric
              label="Unpaid by month-end · all accounts"
              value={amount(metrics.commitments)}
            />
            <Metric label="Current net worth" value={amount(metrics.net.netWorthMinor)} />
          </BalanceBand>
        </>
      )}
      {view === "Planning" && (
        <details className="report-fold">
          <summary>Spending pace & projections</summary>
          <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Metric
              label="Savings rate"
              value={
                amountsHidden
                  ? "••••"
                  : metrics.burn.savingsRate === null
                    ? "—"
                    : `${(metrics.burn.savingsRate * 100).toFixed(1)}%`
              }
            />
            <Metric label="Monthly burn" value={amount(metrics.burn.monthlyBurnMinor)} />
            <Metric
              label="Projected month spend"
              value={amount(metrics.burn.projectedMonthSpendMinor)}
            />
            <Metric label="Yearly projection" value={amount(metrics.burn.yearlyProjectionMinor)} />
            <Metric
              label="Trailing 3-month avg"
              value={
                amountsHidden
                  ? "••••"
                  : metrics.burn.trailingThreeMonthAverageMinor === null
                    ? "—"
                    : amount(metrics.burn.trailingThreeMonthAverageMinor)
              }
            />
            <Metric label="Risk" value={metrics.burn.risk} />
          </dl>
        </details>
      )}
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2 lg:items-stretch">
        {view === "Spending" && (
          <>
            <Chart title="Spending by day" className="flex flex-col">
              <div className="spending-by-day-chart h-48 min-w-0 lg:h-auto lg:flex-1">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart
                    data={metrics.daily}
                    margin={{ top: 4, right: 8, bottom: 0, left: 8 }}
                    onClick={(state) => {
                      const label = (state as { activeLabel?: unknown }).activeLabel;
                      setSelectedDay(typeof label === "string" ? label : "");
                    }}
                  >
                    <CartesianGrid stroke="var(--border)" vertical={false} />
                    <XAxis
                      dataKey="date"
                      height={24}
                      minTickGap={20}
                      tick={axisTick}
                      tickFormatter={(v) => String(v).slice(5)}
                    />
                    <YAxis {...rupeeAxis} />
                    <Tooltip
                      contentStyle={{ background: "var(--card)", borderColor: "var(--border)" }}
                      formatter={(v) => amount(Number(v))}
                    />
                    <Bar
                      isAnimationActive={false}
                      name="Spending"
                      fill="var(--chart-1)"
                      dataKey="amountMinor"
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              {selectedDay ? (
                <p className="mt-2 text-xs">
                  Selected {selectedDay}: {amount(selectedDayAmount)} ·{" "}
                  <Link className="underline" href={`/flow/?date=${selectedDay}`}>
                    View transactions
                  </Link>
                </p>
              ) : null}
            </Chart>
            <CalendarHeatMap
              hidden={amountsHidden}
              accountFilter={accountFilter}
              title={`Spending calendar · ${monthKey(heatPeriod.start)}`}
              period={heatPeriod}
              spend={heatSpend}
              onPrev={() => {
                setHeatMonth(monthKey(addMonths(heatPeriod.start, -1)));
                setSelectedDay("");
              }}
              onNext={() => {
                setHeatMonth(monthKey(addMonths(heatPeriod.start, 1)));
                setSelectedDay("");
              }}
              onToday={() => {
                setHeatMonth(monthKey(effectiveAnchor));
                setSelectedDay("");
              }}
            />
            <Chart title="Cumulative spending · current month vs previous">
              <ResponsiveContainer width="100%" height={180} minWidth={0}>
                <LineChart
                  data={cumulativeSpendThisMonthVsLastMonth(scopedTransactions, effectiveAnchor)}
                >
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis tick={axisTick} dataKey="day" />
                  <YAxis
                    {...rupeeAxis}
                    tickFormatter={(value: number) =>
                      amountsHidden ? "••••" : compactRupees.format(value / 100)
                    }
                  />
                  <Tooltip
                    contentStyle={{ background: "var(--card)", borderColor: "var(--border)" }}
                    formatter={(v) => amount(Number(v))}
                  />
                  <Legend iconType="plainline" />
                  <Line
                    isAnimationActive={false}
                    dot={false}
                    name="Current month"
                    stroke="var(--chart-1)"
                    strokeWidth={2}
                    dataKey="currentMinor"
                  />
                  <Line
                    isAnimationActive={false}
                    dot={false}
                    name="Previous period"
                    stroke="var(--muted-foreground)"
                    strokeWidth={2}
                    dataKey="previousMinor"
                  />
                </LineChart>
              </ResponsiveContainer>
            </Chart>
          </>
        )}
        {view === "Balance" && (
          <Chart title="Net worth over the period">
            <p className="mb-3 text-sm text-muted-foreground">
              {amount(metrics.historicalStart)} → {amount(metrics.historicalEnd)}
            </p>
            <ResponsiveContainer width="100%" height={180} minWidth={0}>
              <LineChart
                data={balanceHistory(
                  scopedAccounts,
                  scopedTransactions,
                  cardPayments,
                  period.start,
                  addDays(period.endExclusive, -1),
                  1,
                )}
              >
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="date"
                  minTickGap={20}
                  tick={axisTick}
                  tickFormatter={(v) => String(v).slice(5)}
                />
                <YAxis {...rupeeAxis} />
                <Tooltip
                  contentStyle={{ background: "var(--card)", borderColor: "var(--border)" }}
                  formatter={(v) => amount(Number(v))}
                />
                <Line
                  isAnimationActive={false}
                  dot={false}
                  name="Net worth"
                  stroke="var(--chart-1)"
                  strokeWidth={2}
                  dataKey="netWorthMinor"
                />
              </LineChart>
            </ResponsiveContainer>
          </Chart>
        )}
        {view === "Spending" && (
          <Chart title="Income and spending · trailing year">
            <ResponsiveContainer width="100%" height={180} minWidth={0}>
              <LineChart data={metrics.monthly}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="month" tick={axisTick} minTickGap={24} />
                <YAxis
                  {...rupeeAxis}
                  tickFormatter={(value: number) =>
                    amountsHidden ? "••••" : compactRupees.format(value / 100)
                  }
                />
                <Tooltip
                  contentStyle={{ background: "var(--card)", borderColor: "var(--border)" }}
                  formatter={(v) => amount(Number(v))}
                />
                <Legend iconType="plainline" />
                <Line
                  isAnimationActive={false}
                  dot={false}
                  name="Income"
                  stroke="var(--chart-1)"
                  strokeWidth={2}
                  dataKey="incomeMinor"
                />
                <Line
                  isAnimationActive={false}
                  dot={false}
                  name="Expenses"
                  stroke="var(--muted-foreground)"
                  strokeWidth={2}
                  dataKey="expenseMinor"
                />
              </LineChart>
            </ResponsiveContainer>
          </Chart>
        )}
        {view === "Breakdowns" && (
          <>
            <BalanceBand>
              <Metric label="Refunds" value={amount(metrics.flow.refundMinor)} />
              <Metric label="Uncategorized spending" value={amount(metrics.uncat)} />
            </BalanceBand>
            <ListChart
              amount={amount}
              title="Spending by category"
              rows={metrics.cats.map((c) => ({
                name: c.categoryId
                  ? (categoryNames.get(c.categoryId) ?? c.categoryId)
                  : "Uncategorized",
                amountMinor: c.totalMinor,
                href: `/flow/?categoryId=${encodeURIComponent(c.categoryId ?? "uncategorized")}&from=${period.start}&to=${addDays(period.endExclusive, -1)}${accountFilter === "all" ? "" : `&accountId=${accountFilter}`}`,
              }))}
            />
            <ListChart
              amount={amount}
              title="Top merchants"
              rows={metrics.merchants
                .slice(0, 10)
                .map((m) => ({ name: m.name, amountMinor: m.spendMinor }))}
            />
            <ListChart amount={amount} title="UPI apps" rows={upi.slice(0, 10)} />
            <ListChart amount={amount} title="Payment methods" rows={methods.slice(0, 10)} />
            <ListChart
              amount={amount}
              title="Spending by account"
              rows={accountSpend.slice(0, 10)}
            />
          </>
        )}
      </div>
    </section>
  );
}

function shift(anchor: string, range: Range, dir: number) {
  if (range === "day") return addDays(anchor, dir);
  if (range === "week") return addDays(anchor, dir * 7);
  if (range === "month" || range === "salaryCycle" || range === "custom")
    return addMonths(anchor, dir);
  if (range === "quarter") return addMonths(anchor, dir * 3);
  return addMonths(anchor, dir * 12);
}
function Chart({
  title,
  children,
  className = "",
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`h-full min-w-0 rounded-lg border bg-card p-4 ${className}`}>
      <h2 className="mb-2 shrink-0 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}
function ListChart({
  amount = formatPaise,
  title,
  rows,
}: {
  amount?: (value: number) => string;
  title: string;
  rows: { name: string; amountMinor: number; href?: string }[];
}) {
  return (
    <section className="min-w-0 rounded-lg border bg-card p-4 text-sm">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">No data.</p>
      ) : (
        <ul className="space-y-1">
          {rows.map((r) => (
            <li key={r.name} className="flex justify-between gap-2">
              <span className="break-words">
                {r.href ? (
                  <Link className="underline" href={r.href}>
                    {r.name}
                  </Link>
                ) : (
                  r.name
                )}
              </span>
              <span className="money shrink-0 text-right break-words">{amount(r.amountMinor)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CalendarHeatMap({
  title,
  period,
  spend,
  onPrev,
  onNext,
  onToday,
  hidden = false,
  accountFilter = "all",
}: {
  title: string;
  period: Period;
  spend: ReadonlyMap<string, number>;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  hidden?: boolean;
  accountFilter?: string;
}) {
  const dayCount = daysBetweenInclusive(period.start, addDays(period.endExclusive, -1));
  const days = Array.from({ length: dayCount }, (_, i) => addDays(period.start, i));
  return (
    <Chart title={title}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onPrev}>
          Previous
        </Button>
        <span className="text-xs">{monthKey(period.start)}</span>
        <Button size="sm" variant="outline" onClick={onNext}>
          Next
        </Button>
        <Button size="sm" variant="outline" onClick={onToday}>
          Today
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-xs">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <span key={d} className="text-center text-muted-foreground">
            {d}
          </span>
        ))}
        {Array.from({ length: new Date(`${period.start}T00:00:00Z`).getUTCDay() }, (_, i) => (
          <span key={`blank-${i}`} />
        ))}
        {days.map((d) => {
          const amountMinor = spend.get(d) ?? 0;
          return (
            <Link
              key={d}
              href={`/flow/?date=${d}${accountFilter === "all" ? "" : `&accountId=${encodeURIComponent(accountFilter)}`}`}
              className={`rounded-md p-2 text-center hover:underline ${amountMinor ? "bg-chart-1/15" : "bg-muted"}`}
              title={`${d} ${hidden ? "••••" : formatPaise(amountMinor)}`}
            >
              <span className="block text-muted-foreground">{d.slice(8)}</span>
              <span className="sr-only">{hidden ? "••••" : formatPaise(amountMinor)}</span>
            </Link>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Highlighted dates have spending. Select a day to open its transactions.
      </p>
    </Chart>
  );
}
