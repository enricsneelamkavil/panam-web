"use client";
import type { workspaceReport } from "@/data/cloud/workspace";
import { useDisplayAmount } from "@/components/ui/use-display-amount";

export function WorkspaceSummary({ report }: { report: ReturnType<typeof workspaceReport> }) {
  const displayAmount = useDisplayAmount();
  return (
    <dl className="grid gap-x-4 text-sm sm:grid-cols-2">
      <div className="flex justify-between gap-2">
        <dt>Net worth</dt>
        <dd>{displayAmount(report.netWorth.netWorthMinor)}</dd>
      </div>
      <div className="flex justify-between gap-2">
        <dt>Credit card due</dt>
        <dd>{displayAmount(report.cardDue)}</dd>
      </div>
      {Object.entries(report.counts)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => (
          <div key={name} className="flex justify-between gap-2">
            <dt className="capitalize">{name.replace(/([a-z])([A-Z])/g, "$1 $2")}</dt>
            <dd>{count}</dd>
          </div>
        ))}
    </dl>
  );
}
