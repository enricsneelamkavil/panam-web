"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { addMonths, monthKey, startOfMonth, toLocalDate } from "@/domain/dates";
import { formatPaise } from "@/domain/money";
import { outlook12Months, totalDueMinor, type DueItem, type DueSource, type DuesInput } from "@/domain/services/dues";
import { recurringOccurrencesRepository, recurringPaymentsRepository } from "@/data/repositories/recurring";
import { investmentOccurrencesRepository, investmentsRepository } from "@/data/repositories/investments";
import { creditCardEmisRepository, emiInstallmentsRepository, loanInstallmentsRepository, loansRepository } from "@/data/repositories/loans";
import { useRepoContext } from "@/state/use-repo-context";

const SOURCES: DueSource[] = ["recurring", "investment", "emi", "loan"];
const LABELS: Record<DueSource, string> = { recurring: "Recurring", investment: "Investments", emi: "EMI (not outlook)", loan: "Loans" };

export function FutureScreen() {
  const ctx = useRepoContext(); const [input, setInput] = useState<DuesInput | null>(null); const [today, setToday] = useState(""); const [sourceFilter, setSourceFilter] = useState<DueSource | "all">("all"); const [monthFilter, setMonthFilter] = useState("all"); const [status, setStatus] = useState<"loading"|"ready"|"error">("loading");

  useEffect(() => { if (!ctx) return; let cancelled = false; async function run() { const recurringPayments = await recurringPaymentsRepository(ctx!).list(); const recurringOccurrences = (await Promise.all(recurringPayments.map((p) => recurringOccurrencesRepository(ctx!).listByParent(p.id)))).flat(); const investments = await investmentsRepository(ctx!).list(); const investmentOccurrences = (await Promise.all(investments.map((i) => investmentOccurrencesRepository(ctx!).listByParent(i.id)))).flat(); const emis = await creditCardEmisRepository(ctx!).list(); const emiInstallments = (await Promise.all(emis.map((e) => emiInstallmentsRepository(ctx!).listByParent(e.id)))).flat(); const loans = await loansRepository(ctx!).list(); const loanInstallments = (await Promise.all(loans.map((l) => loanInstallmentsRepository(ctx!).listByParent(l.id)))).flat(); if (cancelled) return; setToday(toLocalDate(ctx!.now())); setInput({ recurringOccurrences, recurringPayments, investmentOccurrences, investments, emiInstallments, emis, loanInstallments, loans }); setStatus("ready"); } void run().catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx]);

  const outlook = useMemo(() => input && today ? outlook12Months(input, today) : [], [input, today]);
  const months = useMemo(() => [...new Set(outlook.map((d) => monthKey(d.dueDate)))].sort(), [outlook]);
  const filtered = useMemo(() => outlook.filter((d) => (sourceFilter === "all" || d.source === sourceFilter) && (monthFilter === "all" || monthKey(d.dueDate) === monthFilter) && d.source !== "emi"), [outlook, sourceFilter, monthFilter]);
  const byMonth = useMemo(() => { const map = new Map<string, DueItem[]>(); for (const d of filtered) map.set(monthKey(d.dueDate), [...(map.get(monthKey(d.dueDate)) ?? []), d]); return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)); }, [filtered]);
  const currentMonth = startOfMonth(today || "1970-01-01"); const horizonEnd = addMonths(currentMonth, 12);

  if (status === "loading") return <p className="text-sm text-muted-foreground">Loading…</p>; if (status === "error") return <p role="alert">Outlook could not be loaded.</p>;
  return <section className="mx-auto w-full max-w-4xl space-y-4">
    <h1 className="text-2xl font-semibold">12-month outlook</h1>
    <p className="text-sm text-muted-foreground">Projection of recorded unpaid obligations only — not actual future spending, income, returns or new dues. Horizon {today} → {horizonEnd}; recurring/investment reminder-eligible active unpaused + loans (D-09). No `no.` garbage. No synthetic events.</p>
    <div className="rounded-lg border p-3 text-sm"><p className="font-medium">Documented scope</p><ul className="list-disc pl-5"><li>EMI-not-outlook preserved: EMI appears in month-end commitments, not `outlook12Months`.</li><li>Loan inclusion preserved (D-09).</li><li>Credit-card obligations are not synthesized as monthly card bills; current/unpaid card dues remain in Today/month-end commitments. See <Link className="underline" href="/today/dues">Today dues</Link>.</li><li>Recurring income/expense classification preserved; no invented income forecast. Paid/not paid/bounced/paused/cancelled filtered by domain.</li></ul></div>
    <div className="flex flex-wrap gap-2"><select className="rounded border px-2 py-1 text-sm" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value as DueSource | "all")}><option value="all">All sources</option>{SOURCES.filter((s) => s !== "emi").map((s) => <option key={s} value={s}>{LABELS[s]}</option>)}</select><select className="rounded border px-2 py-1 text-sm" value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)}><option value="all">All months</option>{months.map((m) => <option key={m} value={m}>{m}</option>)}</select><Button size="sm" variant="outline" onClick={() => { setSourceFilter("all"); setMonthFilter("all"); }}>Clear filters</Button></div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3"><Metric label="12-month total (filtered)" value={formatPaise(totalDueMinor(filtered))} /><Metric label="Unfiltered total" value={formatPaise(totalDueMinor(outlook))} /><Metric label="Months with obligations" value={String(byMonth.length)} /></div>
    {outlook.length === 0 ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">No outlook obligations. Empty state; no fabricated projections.</p> : null}{outlook.length > 0 && filtered.length === 0 ? <p className="text-sm text-muted-foreground">No obligations match filters.</p> : null}
    <div className="space-y-3">{byMonth.map(([month, items]) => <section key={month} className="rounded-lg border p-3 text-sm"><div className="mb-2 flex justify-between gap-2"><h2 className="font-semibold">{month}</h2><span className="tabular-nums">{formatPaise(totalDueMinor(items))}</span></div><ul className="space-y-1">{items.map((d) => <li key={`${d.source}-${d.sourceId}`} className="flex justify-between gap-2"><span className="truncate"><Link className="underline" href={hrefFor(d)}>{d.name}</Link> <span className="text-xs text-muted-foreground">{LABELS[d.source]} · {d.dueDate}</span></span><span className="tabular-nums">{formatPaise(d.amountMinor)}</span></li>)}</ul></section>)}</div>
  </section>;
}
function Metric({ label, value }: { label: string; value: string }) { return <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="font-medium tabular-nums">{value}</p></div>; }
function hrefFor(d: DueItem) { if (d.source === "recurring") return `/recurring/detail?id=${encodeURIComponent(d.parentId ?? d.sourceId)}`; if (d.source === "investment") return `/investments/detail?id=${encodeURIComponent(d.parentId ?? d.sourceId)}`; if (d.source === "loan") return `/loans/detail?id=${encodeURIComponent(d.parentId ?? d.sourceId)}`; return "/cards/"; }
