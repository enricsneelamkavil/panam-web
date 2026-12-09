"use client";

import { PageHeader } from "../ui/finance";
import { BackButton } from "@/components/ui/back-button";
import { TransactionRow } from "../transactions/transaction-row";
import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import { EditButton, DeleteButton } from "@/components/ui/icon-action-button";
import type { Transaction } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { derivedMerchants, type MerchantTotal } from "@/domain/services/master-data";
import { transactionsRepository } from "@/data/repositories/transactions";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function MerchantsScreen() {
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const ctx = useRepoContext();
  const search = useSearchParams().toString();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [query, setQuery] = useState("");

  const nameParam = useMemo(() => new URLSearchParams(search).get("name") ?? null, [search]);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    transactionsRepository(ctx)
      .list()
      .then((txs) => {
        if (!cancelled) {
          setTransactions(txs);
          setStatus("ready");
        }
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [ctx, reloadKey]);

  const merchants = useMemo(() => derivedMerchants(transactions), [transactions]);
  const filtered = merchants.filter((m) => m.name.toLowerCase().includes(query.toLowerCase()));

  async function rename(from: string, to: string) {
    if (!ctx) return;
    const target = to.trim();
    await runUnitOfWork(ctx, async (uow) => {
      const all = await uow.transactions.list();
      for (const tx of all) {
        if ((tx.merchantName?.trim() ?? "") === from) {
          await uow.transactions.update(tx.id, { merchantName: target.length ? target : "" });
        }
      }
      await uow.rebuildEvents();
    });
    setRenaming(null);
    setReloadKey((k) => k + 1);
  }

  async function removeMerchant(name: string) {
    if (!ctx) return;
    await runUnitOfWork(ctx, async (uow) => {
      const all = await uow.transactions.list();
      for (const tx of all) {
        if ((tx.merchantName?.trim() ?? "") === name)
          await uow.transactions.update(tx.id, { merchantName: "" });
      }
      await uow.rebuildEvents();
    });
    setReloadKey((k) => k + 1);
  }

  if (nameParam) {
    const detail: MerchantTotal | undefined = merchants.find((m) => m.name === nameParam);
    const list = transactions
      .filter((t) => (t.merchantName?.trim() ?? "") === nameParam)
      .sort((a, b) => b.occurredAt - a.occurredAt);
    return (
      <section className="w-full space-y-4">
        <Button asChild variant="outline">
          <BackButton href="/settings/merchants/" label="Back to merchants" />
        </Button>
        <PageHeader title={nameParam} context="Merchants" />
        <p className="text-sm text-muted-foreground">
          Spend {formatPaise(detail?.spendMinor ?? 0)} · income{" "}
          {formatPaise(detail?.incomeMinor ?? 0)} · {list.length} transactions
        </p>
        <ul className="divide-y rounded-lg border bg-card">
          {list.map((t) => (
            <li key={t.id} className="p-3">
              <TransactionRow transaction={t} amount={t.amountMinor} context={t.localDate} />
            </li>
          ))}
        </ul>
        {list.length === 0 ? (
          <p className="text-sm text-muted-foreground">No transactions for this merchant.</p>
        ) : null}
      </section>
    );
  }

  return (
    <section className="w-full space-y-4">
      <PageHeader title="Merchants" context="Workspace settings" />
      <p className="text-sm text-muted-foreground">
        Merchants appear here when you use them on a transaction.
      </p>
      <input
        className={inputClass}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search merchants"
      />
      {status === "loading" ? <p>Loading…</p> : null}
      {status === "error" ? <p role="alert">Merchants could not be loaded.</p> : null}
      {status === "ready" && filtered.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No merchants yet. Add a merchant on a transaction.
        </p>
      ) : null}
      <ul className="divide-y rounded-lg border bg-card">
        {filtered.map((m) => (
          <li key={m.name} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <Link
              href={`/settings/merchants/detail/?name=${encodeURIComponent(m.name)}`}
              className="min-w-0 truncate font-medium hover:underline"
            >
              {m.name}
            </Link>
            <span className="text-sm tabular-nums">
              {formatPaise(m.spendMinor)} · {m.transactionCount}
            </span>
            <span className="flex flex-wrap gap-2">
              {renaming === m.name ? (
                <>
                  <input
                    className={inputClass}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="New name"
                  />
                  <Button size="sm" onClick={() => void rename(m.name, newName)}>
                    Save
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setRenaming(null)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  <EditButton
                    label="Rename merchant"
                    title="Rename merchant"
                    onClick={() => {
                      setRenaming(m.name);
                      setNewName(m.name);
                    }}
                  />
                  <DeleteButton
                    label="Delete merchant"
                    onClick={() => void removeMerchant(m.name)}
                  />
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
