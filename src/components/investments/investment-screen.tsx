"use client";
import { useEffect, useMemo, useState } from "react";
import { FinancialMetric, PageHeader, controlClass, DataState } from "../ui/finance";
import { RecordLine, BalanceBand, FormPanel, listClass } from "../ui/workspace";
import { InvestmentForm } from "./investment-form";
import { instrumentLabel } from "./instrument-label";
import type { Investment, InvestmentOccurrence, InstrumentType } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import {
  investmentsRepository,
  investmentOccurrencesRepository,
} from "@/data/repositories/investments";
import { investedValueMinor, investmentReturns } from "@/domain/services/investment";
import { useRepoContext } from "@/state/use-repo-context";

const INSTRUMENTS: InstrumentType[] = [
  "mutualFund",
  "stock",
  "epf",
  "gold",
  "silver",
  "chitFund",
  "recurringDeposit",
  "platinum",
  "other",
];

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
  const allocation = INSTRUMENTS.map((type) => ({
    type,
    total: investments
      .filter((i) => i.instrumentType === type)
      .reduce(
        (sum, i) =>
          sum +
          investedValueMinor(
            i,
            occ.filter((o) => o.parentId === i.id),
          ),
        0,
      ),
  }))
    .filter((g) => g.total !== 0)
    .sort((a, b) => b.total - a.total);
  return (
    <section className="mx-auto max-w-5xl space-y-5">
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
          </BalanceBand>
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <section className="space-y-3">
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
                  const returns = investmentReturns(i, schedule);
                  return (
                    <li key={i.id}>
                      <RecordLine
                        href={`/investments/detail/?id=${i.id}`}
                        title={i.name}
                        description={`${instrumentLabel[i.instrumentType]} · ${i.isRecurring ? "Recurring" : "One-time"}${i.isPaused ? " · Paused" : ""}`}
                        amount={formatPaise(investedValueMinor(i, schedule))}
                        caption="Invested"
                      />
                      <p className="px-4 pb-3 text-xs text-muted-foreground">
                        {returns
                          ? `Valuation ${formatPaise(returns.currentValueMinor)} · Valuation return ${formatPaise(returns.absoluteReturnMinor)}${returns.percent === null ? "" : ` (${returns.percent.toFixed(2)}%)`}`
                          : "No valuation recorded"}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </section>
            <aside className="rounded-lg border bg-card p-5">
              <h2 className="font-semibold">Allocation at cost</h2>
              <p className="mb-3 text-xs text-muted-foreground">Contributions by instrument</p>
              {allocation.map((g) => (
                <div key={g.type} className="space-y-1 py-2">
                  <div className="flex justify-between gap-2 text-sm">
                    <span>{instrumentLabel[g.type]}</span>
                    <span className="money">{formatPaise(g.total)}</span>
                  </div>
                  {totalInvested > 0 && (
                    <progress
                      aria-label={instrumentLabel[g.type]}
                      className="h-1 w-full accent-primary"
                      max={totalInvested}
                      value={g.total}
                    />
                  )}
                </div>
              ))}
              {!allocation.length && (
                <p className="text-sm text-muted-foreground">No invested amounts yet.</p>
              )}
              {unvalued > 0 && (
                <p className="mt-4 border-t pt-3 text-xs text-muted-foreground">
                  {unvalued} without a valuation. Returns appear only for valued holdings.
                </p>
              )}
            </aside>
          </div>
        </>
      )}
    </section>
  );
}
