"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { formatPaise } from "@/domain/money";
import type { Transaction } from "@/domain/models/entities";
import { transactionsRepository } from "@/data/repositories/transactions";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { TransactionForm } from "./transaction-form";

const FIELDS = [{ key: "id", kind: "uuid", label: "transaction ID" }] as const;

export function TransactionDetail() {
  return <Suspense fallback={<p className="text-sm">Loading…</p>}><Inner /></Suspense>;
}

function Inner() {
  const ctx = useRepoContext();
  const router = useRouter();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;

  const [transaction, setTransaction] = useState<Transaction | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const found = await transactionsRepository(ctx!).get(id!);
      if (cancelled) return;
      if (!found) { setStatus("not-found"); return; }
      setTransaction(found); setStatus("ready");
    }
    void run().catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, [ctx, id]);

  if (reference.status === "missing") return <Panel title="Missing reference" message="This link needs a transaction ID." />;
  if (reference.status === "invalid") return <Panel title="Invalid reference" message="The transaction ID in this link is not valid." />;
  if (status === "not-found") return <Panel title="Record not found" message="This transaction no longer exists." />;
  if (status === "error") return <Panel title="Could not load transaction" message="The transaction could not be loaded." />;
  if (!transaction) return <p className="text-sm text-muted-foreground">Loading…</p>;

  async function remove() {
    if (!ctx || !transaction) return;
    await runUnitOfWork(ctx, (uow) => uow.transactions.remove(transaction.id));
    router.push("/flow/");
  }

  return (
    <section className="mx-auto w-full max-w-3xl space-y-6">
      <div className="space-y-1">
        <Button asChild variant="outline"><Link href="/flow/">Back to Flow</Link></Button>
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Transaction detail</h1>
        <p className="text-sm text-muted-foreground">{transaction.localDate} · {transaction.type} · {formatPaise(transaction.amountMinor)}</p>
        <p className="text-sm">{transaction.note || "—"}</p>
      </div>

      <div className="rounded-lg border p-3">
        {confirmDelete ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" onClick={() => void remove()}>Confirm delete</Button>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <p className="text-xs text-muted-foreground">Reverses financial effect; cascades split/lending; nullifies references; no undo.</p>
          </div>
        ) : (
          <Button variant="destructive" onClick={() => setConfirmDelete(true)}>Delete transaction</Button>
        )}
      </div>

      <TransactionForm mode="edit" transaction={transaction} backHref={`/flow/detail/?id=${encodeURIComponent(transaction.id)}`} />
    </section>
  );
}

function Panel({ title, message }: { title: string; message: string }) {
  return <section className="mx-auto max-w-3xl space-y-3"><h1 className="text-2xl font-semibold">{title}</h1><p className="text-sm text-muted-foreground">{message}</p><Button asChild variant="outline"><Link href="/flow/">Back to Flow</Link></Button></section>;
}
