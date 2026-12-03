"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Loan, LoanInstallment } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { loansRepository, loanInstallmentsRepository } from "@/data/repositories/loans";
import { loanPaidCount, loanRemainingAmountMinor } from "@/domain/services/loan";
import { useRepoContext } from "@/state/use-repo-context";
import { deleteLoan } from "@/data/repositories/loan-commands";

export function LoanScreen() {
  const ctx = useRepoContext(); const [loans, setLoans] = useState<Loan[]>([]); const [inst, setInst] = useState<LoanInstallment[]>([]); const [status, setStatus] = useState<"loading" | "ready" | "error">("loading"); const [reloadKey, setReloadKey] = useState(0); const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  useEffect(() => { if (!ctx) return; let cancelled = false; async function run() { const l = await loansRepository(ctx!).list(); const lists = await Promise.all(l.map((x) => loanInstallmentsRepository(ctx!).listByParent(x.id))); if (cancelled) return; setLoans(l); setInst(lists.flat()); setStatus("ready"); } void run().catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx, reloadKey]);
  return <section className="mx-auto w-full max-w-3xl space-y-4">
    <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">Loans</h1><Button asChild><Link href="/loans/new/">Add loan</Link></Button></div>
    {status === "loading" ? <p>Loading…</p> : null}{status === "error" ? <p role="alert">Loans could not be loaded.</p> : null}{status === "ready" && loans.length === 0 ? <p className="text-sm text-muted-foreground">No loans.</p> : null}
    <ul className="space-y-2">{loans.map((l) => { const i = inst.filter((x) => x.parentId === l.id); return <li key={l.id} className="rounded-lg border p-3 text-sm space-y-1"><Link className="font-medium underline" href={`/loans/detail/?id=${encodeURIComponent(l.id)}`}>{l.name}</Link><p>principal {formatPaise(l.principalAmountMinor)} · EMI {formatPaise(l.emiAmountMinor)} · tenure {l.tenureMonths} · paid {loanPaidCount(i)} · remaining {formatPaise(loanRemainingAmountMinor(l, i))} · {l.isActive ? "active" : "completed"}</p>{confirmDelete === l.id ? <span className="flex gap-1"><Button size="sm" variant="destructive" onClick={async () => { if (ctx) { await deleteLoan(ctx, l.id); setReloadKey((k) => k + 1); } }}>Confirm delete</Button><Button size="sm" variant="outline" onClick={() => setConfirmDelete(null)}>Cancel</Button></span> : <Button size="sm" variant="outline" onClick={() => setConfirmDelete(l.id)}>Delete</Button>}</li>; })}</ul>
  </section>;
}
