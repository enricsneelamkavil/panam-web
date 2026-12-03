"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Loan, LoanInstallment } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import { loansRepository, loanInstallmentsRepository } from "@/data/repositories/loans";
import { categoriesRepository } from "@/data/repositories/categories";
import { recordLoanInstallmentPayment, reverseLoanInstallmentPayment } from "@/data/repositories/linked-payments";
import { deleteLoan } from "@/data/repositories/loan-commands";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { loanPaidCount, loanRemainingAmountMinor } from "@/domain/services/loan";

const FIELDS = [{ key: "id", kind: "uuid", label: "loan ID" }] as const;

export function LoanDetail() { return <Suspense fallback={<p>Loading…</p>}><Inner /></Suspense>; }

function Inner() {
  const ctx = useRepoContext(); const router = useRouter(); const search = useSearchParams().toString(); const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]); const id = reference.status === "ok" ? reference.values.id : null;
  const [loan, setLoan] = useState<Loan | null>(null); const [installments, setInstallments] = useState<LoanInstallment[]>([]); const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading"); const [reloadKey, setReloadKey] = useState(0); const [today, setToday] = useState(""); const [confirmPaid, setConfirmPaid] = useState<string | null>(null); const [confirmDelete, setConfirmDelete] = useState(false); const [message, setMessage] = useState<string | null>(null); const [categoryId, setCategoryId] = useState(""); const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => { if (!ctx || !id) return; let cancelled = false; async function run() { const l = await loansRepository(ctx!).get(id!); if (cancelled) return; if (!l) { setStatus("not-found"); return; } const inst = await loanInstallmentsRepository(ctx!).listByParent(id!); const cats = await categoriesRepository(ctx!).list(); if (cancelled) return; setLoan(l); setInstallments(inst.sort((a, b) => a.installmentNumber - b.installmentNumber)); setCategories(cats); setToday(toLocalDate(ctx!.now())); setStatus("ready"); } void run().catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx, id, reloadKey]);

  if (reference.status !== "ok") return <p>Invalid loan reference.</p>; if (status === "not-found") return <p>Loan not found.</p>; if (status === "error") return <p role="alert">Loan could not be loaded.</p>; if (!loan) return <p>Loading…</p>;
  const paid = loanPaidCount(installments);
  async function markPaid(i: LoanInstallment) { if (!ctx || !loan) return; const t = today || toLocalDate(ctx.now()); const r = await recordLoanInstallmentPayment(ctx, { loan, installmentId: i.id, actualAmountMinor: i.amountMinor, today: t, occurredAt: startOfLocalDayInstant(t), ...(categoryId ? { categoryId } : {}) }); setMessage(r.ok ? `Paid (${r.value.status}).` : r.error.message); setConfirmPaid(null); setReloadKey((k) => k + 1); }
  async function unpaid(i: LoanInstallment) { if (!ctx) return; const r = await reverseLoanInstallmentPayment(ctx, i.id); setMessage(r.ok ? `Unpaid (${r.value.status}).` : r.error.message); setReloadKey((k) => k + 1); }
  async function remove() { if (!ctx || !loan) return; await deleteLoan(ctx, loan.id); router.push("/loans/"); }

  return <section className="mx-auto w-full max-w-3xl space-y-4">
    <Button asChild variant="outline"><Link href="/loans/">Back</Link></Button>
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-semibold">{loan.name}</h1><p className="text-sm text-muted-foreground">principal {formatPaise(loan.principalAmountMinor)} · EMI {formatPaise(loan.emiAmountMinor)} · tenure {loan.tenureMonths} · start {loan.startDate} · {loan.isActive ? "active" : "completed"}</p></div><Button asChild variant="outline"><Link href={`/loans/detail/edit/?id=${encodeURIComponent(loan.id)}`}>Edit</Link></Button></div>
    <p className="text-sm">Interest {loan.interestRate ?? "—"} (informational; no amortization; no principal/interest split). Paid {paid}/{loan.tenureMonths}; remaining {loan.tenureMonths - paid}; outstanding {formatPaise(loanRemainingAmountMinor(loan, installments))}. No loan-disbursement transaction invented.</p>
    {message ? <p className="text-sm" role="status">{message}</p> : null}
    <label className="block text-xs">Payment category (optional)<select className="ml-2 rounded border px-2 py-1" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">None</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    <ul className="space-y-2">{installments.map((i) => <li key={i.id} className="rounded border p-3 text-sm">
      <p className="font-medium">#{i.installmentNumber} · {i.dueDate} · {formatPaise(i.amountMinor)} · {i.isPaid ? `paid ${i.paidDate ?? ""}` : i.dueDate < today ? "overdue" : "pending"}</p>
      {i.linkedTransactionId ? <Link className="text-xs underline" href={`/flow/detail/?id=${encodeURIComponent(i.linkedTransactionId)}`}>linked transaction</Link> : null}
      <div className="mt-1 flex gap-2">{!i.isPaid ? (confirmPaid === i.id ? <><Button size="sm" onClick={() => void markPaid(i)}>Confirm paid</Button><Button size="sm" variant="outline" onClick={() => setConfirmPaid(null)}>Cancel</Button></> : <Button size="sm" variant="outline" onClick={() => setConfirmPaid(i.id)}>Mark paid</Button>) : null}{i.isPaid ? <Button size="sm" variant="outline" onClick={() => void unpaid(i)}>Mark unpaid</Button> : null}</div>
    </li>)}</ul>
    <div className="rounded border p-3">{confirmDelete ? <div className="flex gap-2"><Button variant="destructive" onClick={() => void remove()}>Confirm delete</Button><Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button></div> : <Button variant="outline" onClick={() => setConfirmDelete(true)}>Delete loan</Button>}<p className="mt-1 text-xs text-muted-foreground">Cascades installments; linked transactions independent; no orphan.</p></div>
  </section>;
}
