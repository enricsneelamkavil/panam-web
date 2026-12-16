"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader, DataState, controlClass } from "../ui/finance";
import { RecordLine, listClass } from "../ui/workspace";
import { CommitmentNav } from "../commitments/commitment-nav";
import { loadSchedules } from "../commitments/load-schedules";
import { Button } from "../ui/button";
import { useRepoContext } from "@/state/use-repo-context";
import { upcomingDueItems, type DuesInput } from "@/domain/services/dues";
import { toLocalDate } from "@/domain/dates";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
export function RecurringScreen() {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const [data, setData] = useState<DuesInput | null>(null);
  const [error, setError] = useState(false);
  const [today, setToday] = useState("");
  const [filter, setFilter] = useState("All");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("Next due");
  useEffect(() => {
    if (!ctx) return;
    let active = true;
    loadSchedules(ctx)
      .then((d) => {
        if (active) {
          setData(d);
          setToday(toLocalDate(ctx!.now()));
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [ctx]);

  const dues = data ? upcomingDueItems(data, today, 7) : [];
  const rows =
    data?.recurringPayments
      .filter(
        (p) =>
          p.name.toLowerCase().includes(query.toLowerCase()) &&
          (filter === "All" ||
            (filter === "Subscriptions"
              ? p.isSubscription
              : filter === "Income"
                ? p.isIncome
                : !p.isIncome)),
      )
      .map((p) => ({
        p,
        next: data.recurringOccurrences
          .filter((o) => o.parentId === p.id && !o.isPaid && !o.isBounced)
          .map((o) => o.dueDate)
          .sort()[0],
      }))
      .sort((a, b) =>
        sort === "Name"
          ? a.p.name.localeCompare(b.p.name)
          : (a.next ?? "9999").localeCompare(b.next ?? "9999"),
      ) ?? [];
  return (
    <section className="space-y-5">
      <PageHeader title="Commitments" context="Scheduled money">
        <Button asChild>
          <Link href="/recurring/new/">Add recurring</Link>
        </Button>
      </PageHeader>
      <CommitmentNav current="Recurring" />
      {error ? (
        <DataState error message="Schedules could not be loaded." />
      ) : !data ? (
        <DataState message="Loading schedules…" />
      ) : (
        <>
          <section className="space-y-3">
            <h2 className="font-semibold">Overdue & next seven days</h2>
            <p className="text-xs text-muted-foreground">
              Recurring income, recurring expenses and loan installments. Card installments have
              their own EMI schedule.
            </p>
            {!dues.length ? (
              <DataState message="No recurring reminders or loan installments due in this window." />
            ) : (
              <ul className={listClass}>
                {dues.map((d) => {
                  const income =
                    d.source === "recurring" &&
                    data.recurringPayments.some((p) => p.id === d.parentId && p.isIncome);
                  return (
                    <li key={d.source + d.sourceId}>
                      <RecordLine
                        href={`/${d.source === "loan" ? "loans" : "recurring"}/detail/?id=${d.parentId}`}
                        title={d.name}
                        description={`${d.dueDate < today ? "Overdue" : "Due"} · ${d.dueDate}`}
                        amount={displayAmount(d.amountMinor)}
                        caption={income ? "Incoming" : "Outgoing"}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <h2 className="font-semibold">Recurring schedules</h2>
          <div className="flex flex-wrap gap-2">
            <input
              aria-label="Search schedules"
              className={controlClass}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a schedule"
            />
            <select
              className={controlClass}
              aria-label="Schedule type"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              {["All", "Subscriptions", "Income", "Expenses"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <select
              className={controlClass}
              aria-label="Sort schedules"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option>Next due</option>
              <option>Name</option>
            </select>
          </div>
          {!rows.length && (
            <DataState
              message={
                data.recurringPayments.length
                  ? "No schedules match these filters."
                  : "Add a recurring payment or income to see its schedule."
              }
            />
          )}
          <ul className={listClass}>
            {rows.map(({ p, next }) => (
              <li key={p.id}>
                <RecordLine
                  href={`/recurring/detail/?id=${p.id}`}
                  title={p.name}
                  description={[
                    p.isSubscription ? "Subscription" : p.isIncome ? "Income" : "Expense",
                    p.cadence,
                    p.isPaused
                      ? "Paused"
                      : !p.isActive
                        ? "Cancelled"
                        : next
                          ? `Next ${next}`
                          : "No upcoming date",
                  ].join(" · ")}
                  amount={displayAmount(p.expectedAmountMinor)}
                  caption={p.isIncome ? "Incoming" : "Outgoing"}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
