"use client";
import { monthLabel } from "../reports/report-controls";
import { lastCompletedMonthStart } from "@/domain/services/replay";
import { FilterChip } from "../ui/filter-chip";
import Link from "next/link";
import { NotificationPanel } from "@/components/notifications/notification-panel";
import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";

import { AlertTriangle, SlidersHorizontal, Eye, EyeOff, CalendarClock } from "lucide-react";
import {
  Accordion,
  PageHeader,
  FinancialMetric,
  DataState,
  controlClass,
} from "@/components/ui/finance";
import { ActivityRow, TransactionRow } from "@/components/transactions/transaction-row";
import { CategoryIcon, categoryColor } from "@/components/master-data/category-icon";
import { useTransactionWorkspace } from "@/components/transactions/transaction-workspace";
import { Button } from "@/components/ui/button";
import type {
  Account,
  CardPayment,
  Category,
  CreditCardEMI,
  EMIInstallment,
  Investment,
  InvestmentOccurrence,
  LendingEntry,
  Loan,
  LoanInstallment,
  RecurringOccurrence,
  RecurringPayment,
  Transaction,
} from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { toLocalDate } from "@/domain/dates";
import { resolvePeriod, monthPeriod } from "@/domain/dates";
import {
  totalNonCardBalance,
  creditCardDue,
  netWorthBreakdown,
  sevenDayChange,
  flowTotals,
  categoryTotals,
  uncategorizedTotal,
  burnMetrics,
  type BurnMetrics,
  type CategoryTotal,
  type FlowTotals,
  type NetWorthBreakdown,
  type SevenDayChange,
} from "@/domain/services/aggregation";
import { investmentInclusiveNetWorth } from "@/domain/services/investment-net-worth";
import {
  upcomingDueItems,
  unpaidCommitmentsThroughMonthEnd,
  outlook12Months,
  type DueItem,
  type DuesInput,
} from "@/domain/services/dues";
import { investedValueMinor } from "@/domain/services/investment";
import { accountsRepository } from "@/data/repositories/accounts";
import { transactionsRepository } from "@/data/repositories/transactions";
import { categoriesRepository } from "@/data/repositories/categories";
import { cardPaymentsRepository } from "@/data/repositories/cardPayments";
import {
  recurringPaymentsRepository,
  recurringOccurrencesRepository,
} from "@/data/repositories/recurring";
import {
  creditCardEmisRepository,
  emiInstallmentsRepository,
  loansRepository,
  loanInstallmentsRepository,
} from "@/data/repositories/loans";
import {
  investmentsRepository,
  investmentOccurrencesRepository,
} from "@/data/repositories/investments";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

const SECTIONS = [
  { key: "summary", title: "Financial position" },
  { key: "dues", title: "Upcoming payments" },
  { key: "spending", title: "Spending by category" },
  { key: "loans", title: "Loans" },
  { key: "replay", title: "Monthly Replay" },
] as const;
type SectionKey = (typeof SECTIONS)[number]["key"];

type Data = {
  accounts: Account[];
  transactions: Transaction[];
  cardPayments: CardPayment[];
  categories: Category[];
  recurringOccurrences: RecurringOccurrence[];
  recurringPayments: RecurringPayment[];
  emiInstallments: EMIInstallment[];
  emis: CreditCardEMI[];
  loanInstallments: LoanInstallment[];
  loans: Loan[];
  investmentOccurrences: InvestmentOccurrence[];
  investments: Investment[];
  lending: LendingEntry[];
};

const empty: Data = {
  accounts: [],
  transactions: [],
  cardPayments: [],
  categories: [],
  recurringOccurrences: [],
  recurringPayments: [],
  emiInstallments: [],
  emis: [],
  loanInstallments: [],
  loans: [],
  investmentOccurrences: [],
  investments: [],
  lending: [],
};

function money(value: number, hidden: boolean) {
  return hidden ? "••••" : formatPaise(value);
}

export function TodayScreen() {
  const ctx = useRepoContext();
  const appInit = useAppInit();
  const [data, setData] = useState<Data>(empty);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const { revision } = useTransactionWorkspace();
  const [today, setToday] = useState("");
  const [periodMode, setPeriodMode] = useState<"salaryCycle" | "monthly" | "custom">("salaryCycle");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const settings = appInit.settings;
  const hidden = settings?.amountsHidden ?? false;

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const accountsRepo = accountsRepository(ctx!);
      const [
        accounts,
        transactions,
        cardPayments,
        categories,
        recurringPayments,
        emis,
        loans,
        investments,
        lending,
      ] = await Promise.all([
        accountsRepo.list(),
        transactionsRepository(ctx!).list(),
        cardPaymentsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
        recurringPaymentsRepository(ctx!).list(),
        creditCardEmisRepository(ctx!).list(),
        loansRepository(ctx!).list(),
        investmentsRepository(ctx!).list(),
        lendingEntriesRepository(ctx!).list(),
      ]);
      const recurringOccurrences = (
        await Promise.all(
          recurringPayments.map((p) => recurringOccurrencesRepository(ctx!).listByParent(p.id)),
        )
      ).flat();
      const emiInstallments = (
        await Promise.all(emis.map((e) => emiInstallmentsRepository(ctx!).listByParent(e.id)))
      ).flat();
      const loanInstallments = (
        await Promise.all(loans.map((l) => loanInstallmentsRepository(ctx!).listByParent(l.id)))
      ).flat();
      const investmentOccurrences = (
        await Promise.all(
          investments.map((i) => investmentOccurrencesRepository(ctx!).listByParent(i.id)),
        )
      ).flat();
      if (cancelled) return;
      setData({
        accounts,
        transactions,
        cardPayments,
        categories,
        recurringOccurrences,
        recurringPayments,
        emiInstallments,
        emis,
        loanInstallments,
        loans,
        investmentOccurrences,
        investments,
        lending,
      });
      setToday(toLocalDate(ctx!.now()));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, reloadKey, revision]);

  const period = useMemo(() => {
    if (!today) return { start: "", endExclusive: "" };
    const s = settings;
    const input =
      periodMode === "custom"
        ? { mode: "custom" as const, start: customStart || today, end: customEnd || today }
        : periodMode === "monthly"
          ? { mode: "monthly" as const, today }
          : {
              mode: "salaryCycle" as const,
              today,
              salaryDayMode: s?.salaryDayMode ?? "first",
              salaryDay: s?.salaryDay ?? 1,
            };
    const r = resolvePeriod(input);
    return r.ok ? r.value : monthPeriod(today);
  }, [today, periodMode, customStart, customEnd, settings]);

  const totals = useMemo(() => {
    const t = data.transactions;
    const p = period;
    const safeToday = today || "1970-01-01";
    const flow = flowTotals(t, p);
    const cats = categoryTotals(t, p);
    const uncat = uncategorizedTotal(t, p);
    const net = netWorthBreakdown(data.accounts);
    const investmentInclusive = investmentInclusiveNetWorth(data.accounts, data.investments, safeToday);
    const seven = sevenDayChange(data.accounts, t, safeToday, data.cardPayments, 7);
    const duesInput: DuesInput = {
      recurringOccurrences: data.recurringOccurrences,
      recurringPayments: data.recurringPayments,
      investmentOccurrences: data.investmentOccurrences,
      investments: data.investments,
      emiInstallments: data.emiInstallments,
      emis: data.emis,
      loanInstallments: data.loanInstallments,
      loans: data.loans,
    };
    const dues = upcomingDueItems(duesInput, safeToday, 7);
    const monthEnd = unpaidCommitmentsThroughMonthEnd(duesInput, safeToday);
    const outlook = outlook12Months(duesInput, safeToday);
    const commitments = monthEnd;
    const burn = burnMetrics(data.accounts, t, safeToday, commitments);
    return {
      flow,
      cats,
      uncat,
      net,
      investmentInclusive,
      seven,
      dues,
      monthEnd,
      outlook,
      burn,
      totalNonCard: totalNonCardBalance(data.accounts),
      cardDue: creditCardDue(data.accounts),
    };
  }, [data, period, today]);

  const order = settings?.dashboardSectionOrder?.length
    ? settings.dashboardSectionOrder
    : SECTIONS.map((s) => s.key);
  const hiddenSections = new Set(settings?.dashboardHiddenSections ?? []);
  const ordered = order
    .filter((k) => SECTIONS.some((s) => s.key === k))
    .concat(SECTIONS.map((s) => s.key).filter((k) => !order.includes(k)));

  async function togglePrivacy() {
    if (!ctx) return;
    const next = !hidden;
    await runUnitOfWork(ctx, (uow) => uow.settings.update({ amountsHidden: next }));
    appInit.reload();
  }
  if (status !== "ready")
    return (
      <DataState
        message={
          status === "error" ? "Your overview could not be loaded." : "Loading your overview…"
        }
        error={status === "error"}
      >
        {status === "error" && (
          <Button onClick={() => setReloadKey((v) => v + 1)}>Try again</Button>
        )}
      </DataState>
    );
  const recentActivity = (
    <section className="py-4 xl:rounded-lg xl:border xl:bg-card xl:px-4 xl:py-5">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Recent activity</h2>
        <Link className="text-xs font-medium text-primary" href="/flow/">
          View all →
        </Link>
      </div>
      {!data.transactions.length ? (
        <p className="py-3 text-sm text-muted-foreground">No transactions yet.</p>
      ) : (
        <ul className="mt-2 divide-y">
          {[...data.transactions]
            .sort((a, b) => b.occurredAt - a.occurredAt)
            .slice(0, 8)
            .map((t) => (
              <li key={t.id}>
                <TransactionRow transaction={t} amount={t.amountMinor} hidden={hidden} />
              </li>
            ))}
        </ul>
      )}
    </section>
  );
  const visibleSections = ordered.filter((key) => !hiddenSections.has(key));
  return (
    <section className="space-y-6">
      <PageHeader
        title="Overview"
        context={new Intl.DateTimeFormat("en-IN", { dateStyle: "full", timeZone: "UTC" }).format(
          new Date(`${today}T00:00:00Z`),
        )}
      >
        <div className="flex flex-wrap gap-2">
          <FilterChip
            label="Period"
            value={periodMode}
            options={[
              ["salaryCycle", "Salary cycle"],
              ["monthly", "Monthly"],
              ["custom", "Custom period"],
            ]}
            onChange={setPeriodMode}
          />
          <Button
            size="icon"
            variant="outline"
            title={hidden ? "Show amounts" : "Hide amounts"}
            aria-label={hidden ? "Show amounts" : "Hide amounts"}
            onClick={() => void togglePrivacy()}
          >
            {hidden ? <EyeOff /> : <Eye />}
          </Button>
          <Button size="icon" variant="outline" asChild>
            <Link
              href="/settings/dashboard/"
              title="Customize overview"
              aria-label="Customize overview"
            >
              <SlidersHorizontal />
            </Link>
          </Button>
        </div>
      </PageHeader>
      {periodMode === "custom" && (
        <div className="flex flex-wrap gap-2">
          <input
            aria-label="Period start"
            type="date"
            className={controlClass}
            value={customStart}
            onChange={(e) => setCustomStart(e.target.value)}
          />
          <input
            aria-label="Period end"
            type="date"
            className={controlClass}
            value={customEnd}
            onChange={(e) => setCustomEnd(e.target.value)}
          />
        </div>
      )}
      <div className="overview-layout grid items-start gap-6 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="min-w-0 divide-y rounded-lg border bg-card px-5 sm:px-6">
          {visibleSections.map((key, index) => {
            const section = SECTIONS.find((s) => s.key === key)!;
            return (
              <div key={key}>
                <section className="space-y-3 py-5">
                  <header className="flex items-center justify-between gap-3">
                    <h2 className="font-semibold tracking-tight">{section.title}</h2>
                    {key === "spending" && (
                      <Link className="text-sm text-primary" href="/today/categories/">
                        Categories →
                      </Link>
                    )}
                    {key === "replay" && (
                      <Link className="text-sm text-primary" href="/replay/">
                        Open report →
                      </Link>
                    )}
                  </header>
                  {renderSection(key as SectionKey, data, totals, hidden, today)}
                </section>
                {index === Math.min(1, visibleSections.length - 1) && (
                  <div className="border-t py-3 xl:hidden">{recentActivity}</div>
                )}
              </div>
            );
          })}
          {visibleSections.length === 0 && <div className="xl:hidden">{recentActivity}</div>}
        </div>
        <aside className="min-w-0 space-y-5">
          <div className="hidden xl:block">{recentActivity}</div>
          <section className="space-y-2 rounded-lg border bg-card px-4 py-5">
            <header className="flex items-center justify-between">
              <h2 className="font-semibold">Investments</h2>
              <Link href="/investments/" className="text-sm text-primary">
                Portfolio →
              </Link>
            </header>
            <dl>
              <FinancialMetric
                large
                label="Total invested"
                value={money(
                  data.investments.reduce(
                    (s, i) =>
                      s +
                      investedValueMinor(
                        i,
                        data.investmentOccurrences.filter((o) => o.parentId === i.id),
                      ),
                    0,
                  ),
                  hidden,
                )}
              />
            </dl>
          </section>
          {data.accounts.length === 0 && data.transactions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No data yet. Add an account and transaction.
            </p>
          ) : null}
          <Accordion title="Reminders">
            <NotificationPanel dues={totals.dues} today={today} />
          </Accordion>
        </aside>
      </div>
    </section>
  );
}

type Totals = {
  totalNonCard: number;
  cardDue: number;
  net: NetWorthBreakdown;
  investmentInclusive: ReturnType<typeof investmentInclusiveNetWorth>;
  flow: FlowTotals;
  seven: SevenDayChange;
  dues: DueItem[];
  monthEnd: number;
  outlook: DueItem[];
  burn: BurnMetrics;
  uncat: number;
  cats: CategoryTotal[];
};

function stableCategoryKey(categoryId: string | null): string {
  return categoryId ?? "uncategorized";
}

function formatPercent(value: number): string {
  return `${(Math.round(value * 10) / 10).toFixed(1)}%`;
}

/**
 * Concise, prominent completeness indicator shown beside the primary
 * investment-inclusive net worth metric whenever any holding value is
 * excluded or unknown. Distinguishes reliable included value, uncertain
 * (overlap-excluded) value, and holdings whose current value is unknown.
 * Unknown value is never represented as zero, and the partial result is
 * never described as a guaranteed lower bound.
 */
function investmentCompletenessNote(
  inc: ReturnType<typeof investmentInclusiveNetWorth>,
): ReactElement | null {
  const {
    incompleteValuation,
    conflictingValuation,
    uncertainInvestmentValueMinor,
  } = inc;
  if (!incompleteValuation && !conflictingValuation && uncertainInvestmentValueMinor === 0)
    return null;
  const parts: string[] = [];
  if (conflictingValuation) parts.push("unresolved valuation conflict");
  if (incompleteValuation) parts.push("some holdings lack current value evidence");
  if (uncertainInvestmentValueMinor > 0) {
    parts.push(
      `known value excluded — account overlap not confirmed (${formatPaise(uncertainInvestmentValueMinor)})`,
    );
  }
  return (
    <p className="mt-2 text-xs text-muted-foreground flex items-center gap-1">
      <AlertTriangle className="size-3" aria-hidden="true" />
      Investment-inclusive net worth is partial: {parts.join("; ")}. It is not a complete
      market-value total.
    </p>
  );
}

function SpendingByCategory({
  data,
  totals,
  hidden,
}: {
  data: Data;
  totals: Totals;
  hidden: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const sortedCategories = [...totals.cats].sort((a, b) => b.totalMinor - a.totalMinor);
  const totalSpending = totals.flow.netExpenseMinor;
  const categoryById = new Map(data.categories.map((category) => [category.id, category]));
  const chartColorFor = (key: string) => categoryColor(categoryById.get(key)?.colorIndex ?? 6);
  const visibleCategories = expanded ? sortedCategories : sortedCategories.slice(0, 5);
  const m = (value: number) => money(value, hidden);

  return (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-2 gap-4">
        <FinancialMetric label="Period spending" value={m(totalSpending)} />
        <FinancialMetric label="Uncategorized" value={m(totals.uncat)} />
      </dl>
      <div
        className="flex h-3 w-full overflow-hidden rounded-full border bg-muted"
        role="img"
        aria-label="Spending by category segments"
      >
        {sortedCategories.map((category) => {
          const key = stableCategoryKey(category.categoryId);
          const percentage = totalSpending > 0 ? (category.totalMinor / totalSpending) * 100 : 0;
          const width = Math.max(0, percentage);
          return (
            <span
              key={key}
              className="h-full shrink-0"
              style={{ width: `${width}%`, backgroundColor: chartColorFor(key) }}
              title={`${categoryName(data, category.categoryId)} ${formatPercent(percentage)}`}
            />
          );
        })}
      </div>
      <ul className="divide-y empty:hidden">
        {visibleCategories.map((category) => {
          const key = stableCategoryKey(category.categoryId);
          const percentage = totalSpending > 0 ? (category.totalMinor / totalSpending) * 100 : 0;
          const chartColor = chartColorFor(key);
          const categoryRecord = categoryById.get(key);
          return (
            <li key={key} className="[&>a]:py-2">
              <ActivityRow
                href={`/flow/?categoryId=${encodeURIComponent(category.categoryId ?? "uncategorized")}`}
                iconNode={
                  <CategoryIcon
                    name={categoryRecord?.icon ?? "Tags"}
                    className="size-4"
                    {...(categoryRecord ? { colorIndex: categoryRecord.colorIndex } : {})}
                  />
                }
                iconClassName="bg-muted text-muted-foreground"
                title={categoryName(data, category.categoryId)}
                context={
                  <span className="inline-flex items-center gap-1.5">
                    <span>{formatPercent(percentage)}</span>
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: chartColor }}
                    />
                  </span>
                }
                amount={m(category.totalMinor)}
              />
            </li>
          );
        })}
      </ul>
      {sortedCategories.length === 0 ? (
        <p className="text-muted-foreground">No spending this period.</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {sortedCategories.length > 5 ? (
          <Button size="sm" variant="outline" onClick={() => setExpanded((value) => !value)}>
            {expanded ? "View less" : "View more"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function categoryName(data: Data, categoryId: string | null): string {
  if (!categoryId) return "Uncategorized";
  return data.categories.find((category) => category.id === categoryId)?.name ?? "Uncategorized";
}

function renderSection(
  key: SectionKey,
  data: Data,
  totals: Totals,
  hidden: boolean,
  today: string,
) {
  const m = (v: number) => money(v, hidden);
  switch (key) {
    case "summary":
      return (
        <div className="space-y-5">
          <dl className="flex flex-wrap items-end justify-between gap-4 border-b pb-5">
            <FinancialMetric label="Net worth · accounts" value={m(totals.net.netWorthMinor)} large />
            <FinancialMetric
              label="Net worth · including investments"
              value={m(totals.investmentInclusive.investmentInclusiveMinor)}
              large
            />
            {data.investments.length > 0 &&
              investmentCompletenessNote(totals.investmentInclusive)}
            <FinancialMetric
              label="Safe to spend · after commitments"
              value={m(totals.burn.safeToSpendMinor)}
            />
          </dl>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <FinancialMetric label="Available balance" value={m(totals.net.availableMinor)} />
            <FinancialMetric label="Card outstanding" value={m(totals.net.cardOutstandingMinor)} />
            <FinancialMetric label="Due by month-end" value={m(totals.monthEnd)} />
          </dl>
          <div className="rounded-md bg-muted/70 p-4">
            <h3 className="mb-3 text-xs font-semibold">Selected period</h3>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <FinancialMetric label="Income" value={m(totals.flow.incomeMinor)} />
              <FinancialMetric label="Net expense" value={m(totals.flow.netExpenseMinor)} />
              <FinancialMetric
                label="Net flow"
                value={m(totals.flow.incomeMinor - totals.flow.netExpenseMinor)}
              />
            </dl>
          </div>
          <Accordion title="Balance details & seven-day comparison">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <FinancialMetric label="Non-card balance" value={m(totals.totalNonCard)} />
              <FinancialMetric label="Card due" value={m(totals.cardDue)} />
              <FinancialMetric label="Period refunds" value={m(totals.flow.refundMinor)} />
              <FinancialMetric label="Today" value={m(totals.seven.currentMinor)} />
              <FinancialMetric label="Seven days ago" value={m(totals.seven.pastMinor)} />
              <FinancialMetric
                label="Seven-day change"
                value={
                  hidden
                    ? "••••"
                    : totals.seven.changePercent === null
                      ? "—"
                      : `${totals.seven.changePercent > 0 ? "+" : ""}${totals.seven.changePercent.toFixed(2)}%`
                }
              />
            </dl>
          </Accordion>
          {data.investments.length > 0 && (
            <Accordion title="Investment-inclusive net worth breakdown">
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <FinancialMetric label="Account-based net worth" value={m(totals.net.netWorthMinor)} />
                <FinancialMetric
                  label="Reliable investment value"
                  value={m(totals.investmentInclusive.reliableInvestmentValueMinor)}
                />
                <FinancialMetric
                  label="Uncertain investment value · overlap not confirmed"
                  value={m(totals.investmentInclusive.uncertainInvestmentValueMinor)}
                />
                <FinancialMetric
                  label="Investment-inclusive net worth"
                  value={m(totals.investmentInclusive.investmentInclusiveMinor)}
                />
              </dl>
              {totals.investmentInclusive.incompleteValuation || totals.investmentInclusive.conflictingValuation ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  {totals.investmentInclusive.conflictingValuation
                    ? "Some holdings have unresolved valuation conflicts."
                    : ""}
                  {totals.investmentInclusive.incompleteValuation
                    ? " Some holdings lack current valuation evidence."
                    : ""}
                  Uncertain values are not added to investment-inclusive net worth.
                </p>
              ) : null}
            </Accordion>
          )}
        </div>
      );
    case "dues":
      return (
        <>
          <DuesList dues={totals.dues} hidden={hidden} today={today} />
          <Link href="/today/dues/" className="text-sm text-primary">
            View payments →
          </Link>
        </>
      );
    case "spending":
      return <SpendingByCategory data={data} totals={totals} hidden={hidden} />;
    case "loans":
      return (
        <div className="space-y-1 text-sm">
          <p>
            {data.loans.filter((l) => l.isActive).length} active ·{" "}
            {data.loanInstallments.filter((i) => !i.isPaid).length} pending
          </p>
          <Button size="sm" variant="outline" asChild>
            <Link href="/loans/">Loans</Link>
          </Button>
        </div>
      );
    case "replay": {
      const month = lastCompletedMonthStart(today);
      const reportFlow = flowTotals(data.transactions, monthPeriod(month));
      return (
        <div className="space-y-1 text-sm">
          <p className="text-lg font-semibold">{monthLabel(month)}</p>
          <dl className="mt-3 grid grid-cols-2 gap-4">
            <FinancialMetric label="Income" value={m(reportFlow.incomeMinor)} />
            <FinancialMetric label="Net expense" value={m(reportFlow.netExpenseMinor)} />
          </dl>
        </div>
      );
    }
  }
}

function DuesList({ dues, hidden, today }: { dues: DueItem[]; hidden: boolean; today: string }) {
  if (dues.length === 0) return <p className="text-sm text-muted-foreground">No upcoming dues.</p>;
  return (
    <ul className="mt-2 divide-y">
      {dues.slice(0, 8).map((d) => (
        <li key={`${d.source}:${d.sourceId}`}>
          <ActivityRow
            icon={CalendarClock}
            title={d.name}
            context={[d.source, d.dueDate, d.dueDate < today ? "overdue" : ""]
              .filter(Boolean)
              .join(" · ")}
            amount={money(d.amountMinor, hidden)}
          />
        </li>
      ))}
    </ul>
  );
}
