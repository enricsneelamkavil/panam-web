"use client";
import { useEffect, useMemo, useState } from "react";
import { FinancialMetric, PageHeader, controlClass, DataState } from "../ui/finance";
import { BalanceBand, FormPanel } from "../ui/workspace";
import { InvestmentForm } from "./investment-form";
import { instrumentLabel } from "./instrument-label";
import type { Investment, InvestmentOccurrence } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import {
  investmentsRepository,
  investmentOccurrencesRepository,
} from "@/data/repositories/investments";
import { investedValueMinor, investmentReturns } from "@/domain/services/investment";
import Link from "next/link";
import { useRepoContext } from "@/state/use-repo-context";
import { categoryColor } from "../master-data/category-icon";
import { PaymentIdentity } from "../ui/payment-identity";



export function InvestmentScreen() {
  const ctx = useRepoContext();
  const [investments, setInvestments] = useState<Investment[]>([]);
  const [occ, setOcc] = useState<InvestmentOccurrence[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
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
    const currentValueOf = (i: Investment) =>
    i.currentValueMinor ?? investedValueMinor(i, occ.filter((o) => o.parentId === i.id));
  const totalCurrent = investments.reduce(
    (s, i) =>
      s +
      (i.currentValueMinor ??
        investedValueMinor(
          i,
          occ.filter((o) => o.parentId === i.id),
        )),
    0,
  );
  const unvalued = investments.filter((i) => i.currentValueMinor === undefined).length;
  const allocation = investments
    .map((i) => ({ id: i.id, name: i.name, value: currentValueOf(i) }))
    .filter((g) => g.value !== 0)
    .sort((a, b) => b.value - a.value);
  const allocationTotal = totalCurrent;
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
            <FinancialMetric large label="Total invested" value={formatPaise(totalInvested)} />
            <FinancialMetric
              label={
                unvalued
                  ? "Recorded value · holdings without valuations use cost"
                  : "Portfolio value"
              }
              value={formatPaise(totalCurrent)}
            />
            <div className="min-w-[12rem] grow basis-full space-y-2 pt-1">
              <p className="text-xs font-medium text-muted-foreground">Portfolio allocation</p>
              {allocationTotal > 0 && allocation.length > 0 ? (
                <>
                  <div className="flex h-3 w-full overflow-hidden rounded-full border bg-muted" role="img" aria-label="Portfolio allocation segments">
                    {allocation.map((g) => {
                      const pct = (Math.max(0, g.value) / allocationTotal) * 100;
                      return <span key={g.id} className="h-full shrink-0" style={{ width: `${pct}%`, backgroundColor: investmentColor(g.id) }} title={`${g.name} ${formatPercent(pct)}`} />;
                    })}
                  </div>
                  <ul className="max-h-24 space-y-0.5 overflow-auto text-xs">
                    {allocation.map((g) => {
                      const pct = (Math.max(0, g.value) / allocationTotal) * 100;
                      return (
                        <li key={g.id} className="flex min-w-0 items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: investmentColor(g.id) }} />
                            <span className="truncate">{g.name}</span>
                          </span>
                          <span className="money shrink-0 text-muted-foreground">{formatPaise(g.value)} · {formatPercent(pct)}</span>
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">No current portfolio value to allocate.</p>
              )}
            </div>
          </BalanceBand>
          <div className="w-full">
            <section className="w-full space-y-3">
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
              <div className="divide-y rounded-lg border bg-card empty:hidden">
                {rows.length > 0 && (
                  <div className={`${investmentRowGridClass} hidden border-b px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:grid`} aria-hidden="true">
                    <span>Name</span><span>Type</span><span className="text-right">Invested</span><span className="text-right">Current</span><span className="text-right">Returns</span>
                  </div>
                )}
                <ul>
                  {rows.map((i) => {
                    const schedule = occ.filter((o) => o.parentId === i.id);
                    const invested = investedValueMinor(i, schedule);
                    const current = currentValueOf(i);
                    const returns = investmentReturns(i, schedule);
                    const positive = returns ? returns.absoluteReturnMinor >= 0 : true;
                    return (
                      <li key={i.id} className="divide-y">
                        <Link href={`/investments/detail/?id=${i.id}`} className={`${investmentRowGridClass} group py-2.5 hover:bg-muted/60 sm:px-2 px-4`}>
                          <span className="flex min-w-0 items-center gap-2">
                            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: investmentColor(i.id) }} />
                            <PaymentIdentity name={i.name} image={undefined} />
                            <span className="truncate text-sm font-medium">{i.name}</span>
                          </span>
                          <span className="truncate text-xs text-muted-foreground">{instrumentLabel[i.instrumentType]}</span>
                          <span className="money text-right text-sm tabular-nums">{formatPaise(invested)}</span>
                          <span className="money text-right text-sm tabular-nums">{formatPaise(current)}</span>
                          <span className={`money text-right text-sm font-semibold tabular-nums ${returns ? (positive ? "text-primary" : "text-destructive") : ""}`}>
                            {returns ? `${formatPaise(returns.absoluteReturnMinor)}${returns.percent === null ? "" : ` (${returns.percent.toFixed(2)}%)`}` : "—"}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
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
/** Shared listing-row styles (lightweight; mirrors Transactions). */
export const investmentRowGridClass =
  "grid min-w-0 items-center gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(5rem,0.8fr)_minmax(5rem,0.8fr)_minmax(6rem,0.9fr)]";
