"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { useDisplayAmount } from "../ui/use-display-amount";
import type { Transaction } from "@/domain/models/entities";
import { transactionsRepository } from "@/data/repositories/transactions";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { TYPE_LABEL } from "./type-label";
import { TransactionForm } from "./transaction-form";

const FIELDS = [{ key: "id", kind: "uuid", label: "transaction ID" }] as const;

export function TransactionDetail() {
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;

  if (reference.status === "missing")
    return <Panel title="Missing reference" message="This link needs a transaction ID." />;
  if (!id)
    return (
      <Panel title="Invalid reference" message="The transaction ID in this link is not valid." />
    );
  return <TransactionInspector key={id} id={id} />;
}
export function TransactionInspector({
  id,
  onDone,
  context,
}: {
  id: string;
  onDone?: () => void;
  context?: string;
}) {
  const displayAmount = useDisplayAmount();
  const ctx = useRepoContext();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const [transaction, setTransaction] = useState<Transaction | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const found = await transactionsRepository(ctx!).get(id!);
      if (cancelled) return;
      if (!found) {
        setStatus("not-found");
        return;
      }
      setTransaction(found);
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, id]);

  if (status === "not-found")
    return <Panel title="Record not found" message="This transaction no longer exists." />;
  if (status === "error")
    return (
      <Panel title="Could not load transaction" message="The transaction could not be loaded." />
    );
  if (!transaction) return <p className="text-sm text-muted-foreground">Loading…</p>;

  async function remove() {
    if (!ctx || !transaction) return;
    try {
      await runUnitOfWork(ctx, (uow) => uow.transactions.remove(transaction.id));
      if (onDone) onDone();
      else router.push("/flow/");
    } catch {
      setDeleteError(true);
    }
  }

  return (
    <section className={`w-full max-w-3xl space-y-6 ${onDone ? "mx-auto" : ""}`}>
      <div className="space-y-1">
        {!onDone && (
          <Link href="/flow/" className="text-sm text-primary">
            ← Transactions
          </Link>
        )}
        <p className="mt-3 text-sm text-muted-foreground">
          {TYPE_LABEL[transaction.type]} · {transaction.localDate}
        </p>
        <h1 className="text-xl font-semibold">
          {transaction.merchantName || transaction.note || TYPE_LABEL[transaction.type]}
        </h1>
        <p className="money py-2 text-3xl">{displayAmount(transaction.amountMinor)}</p>
        {transaction.note && transaction.merchantName && <p>{transaction.note}</p>}
        {context && <p className="pb-2 text-sm text-muted-foreground">{context}</p>}
        {onDone && (
          <Link className="text-sm text-primary underline" href={`/flow/detail/?id=${id}`}>
            Open full page
          </Link>
        )}
      </div>

      <div className="flex flex-wrap gap-2 border-t pt-4">
        {!editing && <Button onClick={() => setEditing(true)}>Edit transaction</Button>}
        {deleteError && <p role="alert">Could not delete this transaction.</p>}
        {confirmDelete ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" onClick={() => void remove()}>
              Confirm delete
            </Button>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <p className="text-xs text-muted-foreground">
              Deleting reverses the balance change and removes linked split and lending entries.
              This cannot be undone.
            </p>
          </div>
        ) : (
          <Button variant="outline" onClick={() => setConfirmDelete(true)}>
            Delete transaction
          </Button>
        )}
      </div>

      {editing && (
        <TransactionForm
          onCancel={() => setEditing(false)}
          onSaved={onDone || (() => router.push("/flow/"))}
          mode="edit"
          transaction={transaction}
          backHref={`/flow/detail/?id=${encodeURIComponent(transaction.id)}`}
        />
      )}
    </section>
  );
}

function Panel({ title, message }: { title: string; message: string }) {
  return (
    <section className="max-w-3xl space-y-3">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">{message}</p>
      <Button asChild variant="outline">
        <Link href="/flow/">Back to transactions</Link>
      </Button>
    </section>
  );
}
