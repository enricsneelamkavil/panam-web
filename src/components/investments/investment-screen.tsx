"use client";
import { useEffect, useMemo, useState } from "react";
import { FinancialMetric, PageHeader, controlClass, DataState } from "../ui/finance";
import { BalanceBand, FormPanel, listClass } from "../ui/workspace";
import { InvestmentForm } from "./investment-form";
import { instrumentLabel } from "./instrument-label";
import type { Investment, InvestmentOccurrence } from "@/domain/models/entities";
import { toLocalDate } from "@/domain/dates";
import {
  investmentsRepository,
  investmentOccurrencesRepository,
} from "@/data/repositories/investments";
import {
  hasEligibleUnitMovements,
  investedValueMinor,
  investmentMarketValue,
  investmentReturns,
} from "@/domain/services/investment";
import Link from "next/link";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import { categoryColor } from "../master-data/category-icon";

export function InvestmentScreen() {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const [investments, setInvestments] = useState<Investment[]>([]);
  const [occ, setOcc] = useState<InvestmentOccurrence[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [today, setToday] = useState<string>("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"name" | "invested">("name");
  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const inv = await investmentsRepository(ctx!).list();
      const lists = await Promise.all(
        inv.map((i) => investmentOccurrencesRepository(ctx!).listByParent(i.id)),
      );
      if (cancelled) return;
      setToday(toLocalDate(ctx!.now()));
      setInvestments(inv);
      setOcc(lists.flat());
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, reloadKey]);
  const rows = useMemo(
    () =>
      investments
        .filter((i) => i.name.toLowerCase().includes(query.toLowerCase()))
        .sort((a, b) =>
          sort === "invested"
            ? investedValueMinor(
                b,
                occ.filter((o) => o.parentId === b.id),
              ) -
              investedValueMinor(
                a,
                occ.filter((o) => o.parentId === a.id),
              )
            : a.name.localeCompare(b.name),
        ),
    [investments, occ, query, sort],
  );
  const totalInvested = investments.reduce(
    (s, i) =>
      s +
      investedValueMinor(
        i,
        occ.filter((o) => o.parentId === i.id),
      ),
    0,
  );
  let unvalued = 0;
  let missingAfterMovement = 0;
  const values = new Map(
    investments.map((holding) => {
      const observed = investmentMarketValue(holding, today);
      if (observed !== undefined) return [holding.id, observed];
      if (hasEligibleUnitMovements(holding, today)) {
        missingAfterMovement++;
        return [holding.id, undefined];
      }
      unvalued++;
      return [
        holding.id,
        investedValueMinor(
          holding,
          occ.filter((row) => row.parentId === holding.id),
        ),
      ];
    }),
  );
  const allocation = investments
    .flatMap(({ id, name }) => {
      const value = values.get(id);
      return value ? [{ id, name, value }] : [];
    })
    .sort((a, b) => b.value - a.value);
  const totalCurrent = allocation.reduce((sum, { value }) => sum + value, 0);
  const allocationTotal = totalCurrent;
  const allocationRenderable = allocationTotal > 0 && allocation.length > 0;
  const allocationPercent = (value: number): number => (Math.max(0, value) / allocationTotal) * 100;
  return (
    <section className="space-y-5">
      <PageHeader title="Investments" context="Portfolio">
        <FormPanel label="Add investment" onChange={() => setReloadKey((k) => k + 1)}>
          {(actions) => <InvestmentForm mode="create" {...actions} />}
        </FormPanel>
      </PageHeader>
      {status !== "ready" ? (
        <DataState
          error={status === "error"}
          message={status === "error" ? "Portfolio could not be loaded." : "Loading portfolio…"}
        />
      ) : (
        <>
          <BalanceBand>
            <FinancialMetric large label="Total invested" value={displayAmount(totalInvested)} />
            <FinancialMetric
              label={
                missingAfterMovement
                  ? "Portfolio value · some holdings await valuation"
                  : unvalued
                    ? "Recorded value · holdings without valuations use cost"
                    : "Portfolio value"
              }
              value={
                investments.length > 0 && missingAfterMovement === investments.length
                  ? "Unavailable"
                  : displayAmount(totalCurrent)
              }
            />
            <div className="min-w-[12rem] grow basis-full space-y-2 pt-1">
              <p className="text-xs font-medium text-muted-foreground">Portfolio allocation</p>
              {allocationRenderable ? (
                <div
                  className="flex h-3 w-full overflow-hidden rounded-full border bg-muted"
                  role="img"
                  aria-label="Portfolio allocation segments"
                >
                  {allocation.map((g) => {
                    const pct = allocationPercent(g.value);
                    return (
                      <span
                        key={g.id}
                        className="h-full shrink-0"
                        style={{ width: `${pct}%`, backgroundColor: investmentColor(g.id) }}
                        title={`${g.name} ${formatPercent(pct)}`}
                      />
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No current portfolio value to allocate.
                </p>
              )}
            </div>
          </BalanceBand>
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <section className="w-full min-w-0 space-y-3">
              <h2 className="font-semibold">Holdings</h2>
              <div className="flex flex-wrap gap-2">
                <input
                  aria-label="Search holdings"
                  placeholder="Find a holding"
                  className={controlClass}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <select
                  className={controlClass}
                  aria-label="Sort holdings"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as typeof sort)}
                >
                  <option value="name">Name</option>
                  <option value="invested">Amount invested</option>
                </select>
              </div>
              {!rows.length && (
                <DataState
                  message={
                    investments.length
                      ? "No holdings match your search."
                      : "Add a holding to track contributions and valuations."
                  }
                />
              )}
              <ul className={listClass}>
                {rows.map((i) => {
                  const schedule = occ.filter((o) => o.parentId === i.id);
                  const invested = investedValueMinor(i, schedule);
                  const current = values.get(i.id);
                  const returns = investmentReturns(i, schedule, today);
                  const returnsText = returns
                    ? `${displayAmount(returns.absoluteReturnMinor)}${returns.percent === null ? "" : ` (${returns.percent.toFixed(2)}%)`}`
                    : "—";
                  return (
                    <li key={i.id}>
                      <Link
                        href={`/investments/detail/?id=${i.id}`}
                        className="group grid min-w-0 gap-4 px-4 py-2.5 transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] xl:items-center"
                      >
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-semibold" title={i.name}>
                            {i.name}
                          </h3>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {instrumentLabel[i.instrumentType]}
                          </p>
                        </div>
                        <dl className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
                          <div className="min-w-0 text-right">
                            <dt className="text-xs font-medium text-muted-foreground">Invested</dt>
                            <dd className="mt-1 text-sm font-semibold break-words tabular-nums">
                              {displayAmount(invested)}
                            </dd>
                          </div>
                          <div className="min-w-0 text-right">
                            <dt className="text-xs font-medium text-muted-foreground">
                              Current value
                            </dt>
                            <dd className="mt-1 text-sm font-semibold break-words tabular-nums">
                              {current === undefined ? "Unavailable" : displayAmount(current)}
                            </dd>
                          </div>
                          <div className="min-w-0 text-right">
                            <dt className="text-xs font-medium text-muted-foreground">
                              {hasEligibleUnitMovements(i, today) ? "Unrealized return" : "Returns"}
                            </dt>
                            <dd
                              className={`mt-1 text-sm font-semibold break-words tabular-nums ${
                                returns === null || returns.absoluteReturnMinor === 0
                                  ? "text-muted-foreground"
                                  : returns.absoluteReturnMinor > 0
                                    ? "text-primary"
                                    : "text-destructive"
                              }`}
                            >
                              {returnsText}
                            </dd>
                          </div>
                        </dl>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
            <aside className="min-w-0 rounded-lg border bg-card p-5">
              <h2 className="mb-4 text-sm font-semibold">Portfolio allocation</h2>
              {allocationRenderable ? (
                <ul className="space-y-3">
                  {allocation.map((g) => {
                    const pct = allocationPercent(g.value);
                    return (
                      <li key={g.id} className="flex min-w-0 items-center gap-3">
                        <span
                          aria-hidden="true"
                          className="size-3 shrink-0 rounded-full"
                          style={{ backgroundColor: investmentColor(g.id) }}
                        />
                        <span
                          className="min-w-0 flex-1 truncate text-sm font-medium"
                          title={g.name}
                        >
                          {g.name}
                        </span>
                        <span className="ml-auto shrink-0 text-right text-sm font-medium tabular-nums">
                          {formatPercent(pct)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No current portfolio value to allocate.
                </p>
              )}
            </aside>
          </div>
        </>
      )}
    </section>
  );
}

/** Stable per-investment color (identity, not instrument); reload/filter/sort stable. */
function investmentColor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return categoryColor(h);
}
function formatPercent(n: number): string {
  return `${n.toFixed(2)}%`;
}
