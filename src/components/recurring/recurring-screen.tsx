"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Account, Category, Cadence, Person, RecurringOccurrence, RecurringPayment } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { toLocalDate } from "@/domain/dates";
import { isReminderEligible } from "@/domain/models/enums";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { peopleRepository } from "@/data/repositories/people";
import { recurringPaymentsRepository, recurringOccurrencesRepository } from "@/data/repositories/recurring";
import { cancelRecurring, deleteRecurring, pauseRecurring, reactivateRecurring, restartRecurring } from "@/data/repositories/recurring-commands";
import { useRepoContext } from "@/state/use-repo-context";

const CADENCES: Cadence[] = ["daily", "monthly", "quarterly", "halfYearly", "yearly"];
const inputClass = "rounded-md border bg-background px-3 py-2 text-sm";

export function RecurringScreen() {
  const ctx = useRepoContext(); const [payments, setPayments] = useState<RecurringPayment[]>([]); const [occurrences, setOccurrences] = useState<RecurringOccurrence[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]); const [categories, setCategories] = useState<Category[]>([]); const [people, setPeople] = useState<Person[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading"); const [reloadKey, setReloadKey] = useState(0);
  const [filter, setFilter] = useState<"all" | "subscriptions">("all"); const [query, setQuery] = useState(""); const [sort, setSort] = useState<"name" | "due">("name");
  const [today, setToday] = useState(""); const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  useEffect(() => { if (!ctx) return; let cancelled = false; async function run() {
    const [p, occ, a, c, ppl] = await Promise.all([recurringPaymentsRepository(ctx!).list(), dbListOccurrences(ctx!), accountsRepository(ctx!).list(), categoriesRepository(ctx!).list(), peopleRepository(ctx!).list()]);
    if (cancelled) return; setPayments(p); setOccurrences(occ); setAccounts(a); setCategories(c); setPeople(ppl); setToday(toLocalDate(ctx!.now())); setStatus("ready");
  } void run().catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx, reloadKey]);

  const rows = useMemo(() => payments.filter((p) => (filter === "subscriptions" ? p.isSubscription : true)).filter((p) => p.name.toLowerCase().includes(query.toLowerCase())).sort((a, b) => sort === "due" ? (nextDue(a, occurrences)?.localeCompare(nextDue(b, occurrences) ?? "9999") ?? 0) : a.name.localeCompare(b.name)), [payments, filter, query, sort, occurrences]);

  async function act(fn: () => Promise<unknown>) { await fn(); setReloadKey((k) => k + 1); }

  return <section className="mx-auto w-full max-w-4xl space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold">Recurring</h1><Button asChild><Link href="/recurring/new/">Add recurring</Link></Button></div>
    <div className="flex flex-wrap gap-2"><input className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" /><select className={inputClass} value={filter} onChange={(e) => setFilter(e.target.value as "all" | "subscriptions")}><option value="all">All</option><option value="subscriptions">Subscriptions</option></select><select className={inputClass} value={sort} onChange={(e) => setSort(e.target.value as "name" | "due")}><option value="name">Name</option><option value="due">Due</option></select></div>
    {status === "loading" ? <p>Loading…</p> : null}{status === "error" ? <p role="alert">Recurring could not be loaded.</p> : null}{status === "ready" && payments.length === 0 ? <p className="text-sm text-muted-foreground">No recurring payments. Add one.</p> : null}
    <ul className="space-y-2">{rows.map((p) => { const occ = occurrences.filter((o) => o.parentId === p.id); const due = occ.filter((o) => !o.isPaid && !o.isBounced); const next = nextDue(p, occurrences); return <li key={p.id} className="rounded-lg border p-3 text-sm space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2"><Link className="font-medium underline" href={`/recurring/detail/?id=${encodeURIComponent(p.id)}`}>{p.name}</Link><span>{formatPaise(p.expectedAmountMinor)} · {p.cadence} · {p.isIncome ? "income" : "expense"}</span></div>
      <p className="text-muted-foreground">start {p.startDate} · next {next ?? "—"} · {due.length} pending · {occ.filter((o) => o.isBounced).length} bounced · {p.isActive ? "active" : "cancelled"} · {p.isPaused ? "paused" : "not paused"} · autopay {p.autopayEnabled ? "on" : "off"}{p.isSubscription ? ` · subscription${p.isNecessary ? " (necessary)" : ""}` : ""}</p>
      <p className="text-xs text-muted-foreground">cat {categories.find((c) => c.id === p.categoryId)?.name ?? "—"} · acct {accounts.find((a) => a.id === p.accountId)?.name ?? "—"} · person {people.find((x) => x.id === p.personId)?.name ?? "—"} · daily reminder {isReminderEligible(p.cadence) ? "yes" : "no"}</p>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" asChild><Link href={`/recurring/detail/edit/?id=${encodeURIComponent(p.id)}`}>Edit</Link></Button>
        {p.isPaused ? <Button size="sm" variant="outline" onClick={() => void act(() => restartRecurring(ctx!, p.id, today))}>Restart</Button> : <Button size="sm" variant="outline" onClick={() => void act(() => pauseRecurring(ctx!, p.id, today))}>Pause</Button>}
        {p.isActive ? <Button size="sm" variant="outline" onClick={() => void act(() => cancelRecurring(ctx!, p.id, today))}>Cancel</Button> : <Button size="sm" variant="outline" onClick={() => void act(() => reactivateRecurring(ctx!, p.id, today))}>Reactivate</Button>}
        <Button size="sm" variant="outline" asChild><Link href={`/recurring/detail/resume/?id=${encodeURIComponent(p.id)}`}>Resume</Link></Button>
        {confirmDelete === p.id ? <><Button size="sm" variant="destructive" onClick={() => void act(() => deleteRecurring(ctx!, p.id))}>Confirm delete</Button><Button size="sm" variant="outline" onClick={() => setConfirmDelete(null)}>Cancel</Button></> : <Button size="sm" variant="outline" onClick={() => setConfirmDelete(p.id)}>Delete</Button>}
      </div>
    </li>; })}</ul>
  </section>;
}

async function dbListOccurrences(ctx: import("@/data/repositories/run").RepoContext): Promise<RecurringOccurrence[]> {
  // no `list` on repo; gather by parent
  const payments = await recurringPaymentsRepository(ctx).list();
  const lists = await Promise.all(payments.map((p) => recurringOccurrencesRepository(ctx).listByParent(p.id)));
  return lists.flat();
}

function nextDue(p: RecurringPayment, occ: readonly RecurringOccurrence[]): string | null {
  const list = occ.filter((o) => o.parentId === p.id && !o.isPaid && !o.isBounced).map((o) => o.dueDate).sort();
  return list[0] ?? null;
}

export { CADENCES };
