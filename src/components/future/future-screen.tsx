"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { monthLabel } from "../reports/report-controls";
import { BalanceBand, RecordLine } from "../ui/workspace";
import { FinancialMetric as Metric, PageHeader, DataState, controlClass } from "../ui/finance";
import { Button } from "@/components/ui/button";
import { monthKey, toLocalDate } from "@/domain/dates";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import {
  outlook12Months,
  totalDueMinor,
  type DueItem,
  type DueSource,
  type DuesInput,
} from "@/domain/services/dues";
import { loadSchedules } from "../commitments/load-schedules";
import { useRepoContext } from "@/state/use-repo-context";

const SOURCES: DueSource[] = ["recurring", "investment", "emi", "loan"];
const LABELS: Record<DueSource, string> = {
  recurring: "Recurring",
  investment: "Investments",
  emi: "EMI (not outlook)",
  loan: "Loans",
};

export function FutureScreen({ embedded = false }: { embedded?: boolean }) {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const [input, setInput] = useState<DuesInput | null>(null);
  const [today, setToday] = useState("");
  const [sourceFilter, setSourceFilter] = useState<DueSource | "all">("all");
  const [monthFilter, setMonthFilter] = useState("all");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const schedules = await loadSchedules(ctx!);
      if (cancelled) return;
      setToday(toLocalDate(ctx!.now()));
      setInput(schedules);
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  const outlook = useMemo(
    () => (input && today ? outlook12Months(input, today) : []),
    [input, today],
  );
  const months = useMemo(
    () => [...new Set(outlook.map((d) => monthKey(d.dueDate)))].sort(),
    [outlook],
  );
  const filtered = useMemo(
    () =>
      outlook.filter(
        (d) =>
          (sourceFilter === "all" || d.source === sourceFilter) &&
          (monthFilter === "all" || monthKey(d.dueDate) === monthFilter) &&
          d.source !== "emi",
      ),
    [outlook, sourceFilter, monthFilter],
  );
  const byMonth = useMemo(() => {
    const map = new Map<string, DueItem[]>();
    for (const d of filtered)
      map.set(monthKey(d.dueDate), [...(map.get(monthKey(d.dueDate)) ?? []), d]);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);
  const incomeIds = new Set(input?.recurringPayments.filter((p) => p.isIncome).map((p) => p.id));
  const incoming = (d: DueItem) =>
    d.source === "recurring" && !!d.parentId && incomeIds.has(d.parentId);
  if (status === "loading") return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (status === "error") return <p role="alert">Outlook could not be loaded.</p>;
  return (
    <section className={embedded ? "min-w-0 space-y-4" : "w-full space-y-4"}>
      {embedded ? null : (
        <PageHeader title="Financial outlook" context="Planning · next 12 months" />
      )}
      <p className="text-sm text-muted-foreground">
        Expected amounts from recorded schedules, including overdue items. Card bills and EMIs are
        separate in{" "}
        <Link className="underline" href="/today/dues/">
          Upcoming dues
        </Link>
        .
      </p>
      <div className="flex flex-wrap gap-2">
        <select
          className={controlClass}
          aria-label="Schedule type"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value as DueSource | "all")}
        >
          <option value="all">All sources</option>
          {SOURCES.filter((s) => s !== "emi").map((s) => (
            <option key={s} value={s}>
              {LABELS[s]}
            </option>
          ))}
        </select>
        <select
          className={controlClass}
          aria-label="Projection month"
          value={monthFilter}
          onChange={(e) => setMonthFilter(e.target.value)}
        >
          <option value="all">All months</option>
          {months.map((m) => (
            <option key={m} value={m}>
              {monthLabel(m)}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setSourceFilter("all");
            setMonthFilter("all");
          }}
        >
          Clear filters
        </Button>
      </div>
      <BalanceBand>
        <Metric
          large
          label="Expected incoming · selection"
          value={displayAmount(totalDueMinor(filtered.filter(incoming)))}
        />
        <Metric
          large
          label="Scheduled outgoing · selection"
          value={displayAmount(totalDueMinor(filtered.filter((d) => !incoming(d))))}
        />
        <Metric label="Months in view" value={String(byMonth.length)} />
      </BalanceBand>
      {byMonth.length === 0 && (
        <DataState
          message={
            outlook.length
              ? "No schedules match these filters."
              : "No eligible recurring, investment or loan payments are scheduled."
          }
        />
      )}
      {byMonth.map(([month, items], index) => (
        <details key={month} open={index === 0} className="report-fold">
          <summary>
            {monthLabel(month)}{" "}
            <span className="text-xs font-normal text-muted-foreground">
              · {displayAmount(totalDueMinor(items.filter(incoming)))} incoming ·{" "}
              {displayAmount(totalDueMinor(items.filter((d) => !incoming(d))))} outgoing
            </span>
          </summary>
          <ul className="mt-3 divide-y">
            {items.map((d) => (
              <li key={d.source + d.sourceId}>
                <RecordLine
                  href={hrefFor(d)}
                  title={d.name}
                  description={`${d.dueDate < today ? "Overdue · " : ""}${d.dueDate} · ${LABELS[d.source]}`}
                  amount={displayAmount(d.amountMinor)}
                  caption={incoming(d) ? "Incoming" : "Outgoing"}
                />
              </li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  );
}
function hrefFor(d: DueItem) {
  if (d.source === "recurring")
    return `/recurring/detail?id=${encodeURIComponent(d.parentId ?? d.sourceId)}`;
  if (d.source === "investment")
    return `/investments/detail?id=${encodeURIComponent(d.parentId ?? d.sourceId)}`;
  if (d.source === "loan")
    return `/loans/detail?id=${encodeURIComponent(d.parentId ?? d.sourceId)}`;
  return "/cards/";
}
