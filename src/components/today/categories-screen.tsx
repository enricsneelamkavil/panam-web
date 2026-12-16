"use client";
import { PageHeader } from "../ui/finance";
import Link from "next/link";
import { useEffect, useState } from "react";
import { monthPeriod, toLocalDate } from "@/domain/dates";
import { categoryTotals, flowTotals, uncategorizedTotal } from "@/domain/services/aggregation";
import { transactionsRepository } from "@/data/repositories/transactions";
import { categoriesRepository } from "@/data/repositories/categories";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";

export function CategoriesScreen() {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const [rows, setRows] = useState<{ id: string | null; name: string; totalMinor: number }[]>([]);
  const [net, setNet] = useState(0);
  const [uncat, setUncat] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const today = toLocalDate(ctx!.now());
      const period = monthPeriod(today);
      const [tx, cats] = await Promise.all([
        transactionsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
      ]);
      const inPeriod = tx.filter(
        (t) => t.localDate >= period.start && t.localDate < period.endExclusive,
      );
      const totals = categoryTotals(inPeriod, period);
      if (cancelled) return;
      setRows(
        totals.map((t) => ({
          id: t.categoryId,
          name: t.categoryId
            ? (cats.find((c) => c.id === t.categoryId)?.name ?? t.categoryId)
            : "Uncategorized",
          totalMinor: t.totalMinor,
        })),
      );
      setNet(flowTotals(inPeriod, period).netExpenseMinor);
      setUncat(uncategorizedTotal(inPeriod, period));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx]);
  return (
    <section className="w-full space-y-4">
      <PageHeader title="Category breakdown" context="Overview" />
      <p className="text-sm text-muted-foreground">
        Net expense {displayAmount(net)} · uncategorized {displayAmount(uncat)}.
      </p>
      {status === "loading" ? <p>Loading…</p> : null}
      {status === "error" ? <p role="alert">Categories could not be loaded.</p> : null}
      {status === "ready" && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No spending this period.</p>
      ) : null}
      <ul className="divide-y rounded-lg border bg-card empty:hidden">
        {rows.map((r) => (
          <li key={r.id ?? "null"} className="text-sm">
            <Link
              className="flex justify-between gap-3 p-3 hover:bg-accent"
              href={`/flow/?categoryId=${encodeURIComponent(r.id ?? "uncategorized")}`}
            >
              {r.name}
              <span className="money">{displayAmount(r.totalMinor)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
