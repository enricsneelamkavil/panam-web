"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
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
        <h1 className="text-2xl font-semibold">Upcoming dues</h1>
        <Button asChild variant="outline">
          <Link href="/future/">12-month outlook</Link>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Unpaid, reminder-eligible, active/unpaused, non-bounced; overdue or due 7d. Original scope +
        Panam corrected sources (recurring, investment, EMI, loan, card bills shown separately).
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
  return (
    <section>
      <h2 className="font-semibold">{title}</h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None.</p>
      ) : (
        <ul className="space-y-1">
          {items.map((d) => (
            <li key={`${d.source}:${d.sourceId}`} className="text-sm">
              {d.dueDate} · {d.name} · {formatPaise(d.amountMinor)} · {d.source}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
