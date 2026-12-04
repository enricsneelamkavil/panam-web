"use client";
import { PageHeader } from "../ui/finance";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ActivityRow } from "@/components/transactions/transaction-row";
import { CalendarClock } from "lucide-react";
import { formatPaise } from "@/domain/money";
import { toLocalDate } from "@/domain/dates";
import {
  upcomingDueItems,
  outlook12Months,
  unpaidCommitmentsThroughMonthEnd,
  type DueItem,
} from "@/domain/services/dues";
import { loadSchedules } from "../commitments/load-schedules";
import { accountsRepository } from "@/data/repositories/accounts";
import { outstandingDueDate, isOutstandingOverdue } from "@/domain/services/card";
import { useRepoContext } from "@/state/use-repo-context";

export function DuesScreen() {
  const ctx = useRepoContext();
  const [dues, setDues] = useState<DueItem[]>([]);
  const [cardDues, setCardDues] = useState<DueItem[]>([]);
  const [monthEnd, setMonthEnd] = useState(0);
  const [outlook, setOutlook] = useState<DueItem[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const today = toLocalDate(ctx!.now());
      const [input, accounts] = await Promise.all([
        loadSchedules(ctx!),
        accountsRepository(ctx!).list(),
      ]);
      if (cancelled) return;
      setDues(upcomingDueItems(input, today, 7));
      setMonthEnd(unpaidCommitmentsThroughMonthEnd(input, today));
      setOutlook(outlook12Months(input, today));
      const cards = accounts
        .filter((a) => a.type === "creditCard")
        .map((c) => ({
          source: "loan" as const,
          sourceId: c.id,
          parentId: undefined,
          name: c.name,
          dueDate: outstandingDueDate(c, today) ?? today,
          amountMinor: Math.max(c.balanceMinor, 0),
        }))
        .filter((x) => x.dueDate <= today || true)
        .map((x) => ({
          ...x,
          name:
            x.name +
            (isOutstandingOverdue(
              accounts.find((a) => a.id === x.sourceId)!,
              today,
            )
              ? " (overdue)"
              : ""),
        }));
      setCardDues(cards);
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
    <section className="mx-auto w-full max-w-3xl space-y-4">
      <div className="flex items-center justify-between">
        <PageHeader title="Upcoming dues" context="Overview" />
        <Button asChild variant="outline">
          <Link href="/future/">12-month outlook</Link>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Overdue and upcoming reminders, with card bills shown separately. These views overlap; do
        not add their totals.
      </p>
      {status === "loading" ? <p>Loading…</p> : null}
      {status === "error" ? <p role="alert">Dues could not be loaded.</p> : null}
      <p className="text-sm">Month-end commitments {formatPaise(monthEnd)}.</p>
      <List title="Upcoming" items={dues} />
      <List title="Credit-card bills" items={cardDues} />
      <List title="12-month outlook" items={outlook} />
    </section>
  );
}
function List({ title, items }: { title: string; items: DueItem[] }) {
  const groups: [string, DueItem[]][] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last?.[0] === item.dueDate) last[1].push(item);
    else groups.push([item.dueDate, [item]]);
  }

  return (
    <section className="space-y-2">
      <h2 className="font-semibold">{title}</h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None.</p>
      ) : (
        <div className="divide-y rounded-lg border bg-card px-4 empty:hidden sm:px-6">
          {groups.map(([date, dueItems], index) => (
            <section key={`${index}-${date}`} className="py-3">
              <h3 className="py-1 text-xs font-semibold text-muted-foreground">
                {new Intl.DateTimeFormat("en-IN", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                  timeZone: "UTC",
                }).format(new Date(`${date}T00:00:00Z`))}
              </h3>
              <ul className="divide-y">
                {dueItems.map((d) => (
                  <li key={`${d.source}:${d.sourceId}`}>
                    <ActivityRow
                      icon={CalendarClock}
                      title={d.name}
                      context={d.source}
                      amount={formatPaise(d.amountMinor)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
