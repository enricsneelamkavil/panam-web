"use client";

import { ImageField, PaymentIdentity } from "../ui/payment-identity";
import { BackButton } from "@/components/ui/back-button";
import { controlClass, DataState, PageHeader } from "../ui/finance";
import { TransactionRow } from "../transactions/transaction-row";
import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import type { Transaction } from "@/domain/models/entities";
import { useDisplayAmount } from "../ui/use-display-amount";
import {
  derivedUpiApps,
  knownListFromNewlines,
  newlinesFromList,
} from "@/domain/services/master-data";
import { transactionsRepository } from "@/data/repositories/transactions";
import { settingsRepository } from "@/data/repositories/settings";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = `w-full ${controlClass}`;

export function UpiAppsScreen() {
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const displayAmount = useDisplayAmount();
  const ctx = useRepoContext();
  const search = useSearchParams().toString();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [logos, setLogos] = useState<Record<string, string>>({});
  const [known, setKnown] = useState<string[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [newApp, setNewApp] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const appParam = useMemo(() => new URLSearchParams(search).get("app") ?? null, [search]);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const [txs, settings] = await Promise.all([
        transactionsRepository(ctx!).list(),
        settingsRepository(ctx!).get(),
      ]);
      if (cancelled) return;
      setTransactions(txs);
      setLogos(settings.upiLogos ?? {});
      setKnown(knownListFromNewlines(settings.knownUPIApps));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, reloadKey]);

  const spend = useMemo(() => derivedUpiApps(transactions), [transactions]);
  const all = useMemo(() => {
    const map = new Map<string, { known: boolean; spendMinor: number; transactionCount: number }>();
    for (const k of known) map.set(k, { known: true, spendMinor: 0, transactionCount: 0 });
    for (const s of spend) {
      const e = map.get(s.name) ?? { known: false, spendMinor: 0, transactionCount: 0 };
      e.spendMinor = s.spendMinor;
      e.transactionCount = s.transactionCount;
      map.set(s.name, e);
    }
    return [...map.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.spendMinor - a.spendMinor || a.name.localeCompare(b.name));
  }, [known, spend]);

  async function persistKnown(nextKnown: string[]) {
    if (!ctx) return;
    await runUnitOfWork(ctx, (uow) =>
      uow.settings.update({ knownUPIApps: newlinesFromList(nextKnown) }),
    );
    setReloadKey((k) => k + 1);
  }

  async function renameApp(from: string, to: string) {
    if (!ctx) return;
    const target = to.trim();
    if (!target) return;
    await runUnitOfWork(ctx, async (uow) => {
      const settings = await uow.settings.get();
      const k = knownListFromNewlines(settings.knownUPIApps).map((x) => (x === from ? target : x));
      const upiLogos = { ...settings.upiLogos };
      const old = upiLogos[from];
      delete upiLogos[from];
      if (typeof old === "string" && !Object.hasOwn(upiLogos, target)) upiLogos[target] = old;
      await uow.settings.update({ upiLogos, knownUPIApps: newlinesFromList(k) });
      const allTx = await uow.transactions.list();
      for (const tx of allTx)
        if ((tx.upiApp?.trim() ?? "") === from)
          await uow.transactions.update(tx.id, { upiApp: target });
      await uow.rebuildEvents();
    });
    setRenaming(null);
    setReloadKey((k) => k + 1);
  }

  async function removeApp(name: string) {
    if (!ctx) return;
    await runUnitOfWork(ctx, async (uow) => {
      const settings = await uow.settings.get();
      const k = knownListFromNewlines(settings.knownUPIApps).filter((x) => x !== name);
      const upiLogos = { ...settings.upiLogos };
      delete upiLogos[name];
      await uow.settings.update({ upiLogos, knownUPIApps: newlinesFromList(k) });
      const allTx = await uow.transactions.list();
      for (const tx of allTx)
        if ((tx.upiApp?.trim() ?? "") === name)
          await uow.transactions.update(tx.id, { upiApp: "" });
      await uow.rebuildEvents();
    });
    setReloadKey((k) => k + 1);
  }

  if (appParam) {
    const list = transactions
      .filter((t) => (t.upiApp?.trim() ?? "") === appParam)
      .sort((a, b) => b.occurredAt - a.occurredAt);
    const s = spend.find((x) => x.name === appParam);
    return (
      <section className="w-full space-y-4">
        <Button asChild variant="outline">
          <BackButton href="/settings/upi-apps/" label="Back to UPI apps" />
        </Button>
        <PageHeader title={appParam} context="UPI apps" />
        <ImageField
          label="App logo"
          value={logos[appParam]}
          onChange={async (image) => {
            if (!ctx) throw Error();
            await runUnitOfWork(ctx, async (uow) => {
              const current = await uow.settings.get();
              const upiLogos = { ...current.upiLogos };
              if (image) upiLogos[appParam] = image;
              else delete upiLogos[appParam];
              await uow.settings.update({ upiLogos });
            });
            setReloadKey((k) => k + 1);
          }}
        />
        <p className="text-sm text-muted-foreground">
          Spend {displayAmount(s?.spendMinor ?? 0)} · {list.length} transactions
        </p>
        <ul className="divide-y rounded-lg border bg-card">
          {list.map((t) => (
            <li key={t.id} className="p-3">
              <TransactionRow transaction={t} amount={t.amountMinor} context={t.localDate} />
            </li>
          ))}
        </ul>
        {list.length === 0 ? (
          <p className="text-sm text-muted-foreground">No transactions for this app.</p>
        ) : null}
      </section>
    );
  }

  return (
    <section className="w-full space-y-4">
      <PageHeader title="UPI apps" context="Workspace settings" />
      <div className="flex gap-2">
        <input
          className={inputClass}
          value={newApp}
          onChange={(e) => setNewApp(e.target.value)}
          placeholder="New UPI app"
        />
        <Button
          onClick={() => {
            if (newApp.trim() && !known.includes(newApp.trim())) {
              void persistKnown([...known, newApp.trim()]);
              setNewApp("");
            }
          }}
        >
          Add
        </Button>
      </div>
      {status === "loading" ? <p>Loading…</p> : null}
      {status === "error" ? <p role="alert">UPI apps could not be loaded.</p> : null}
      {status === "ready" && all.length === 0 ? (
        <DataState message="No UPI apps. Add one or use a transaction." />
      ) : null}
      <ul className="divide-y rounded-lg border bg-card">
        {all.map((app) => (
          <li key={app.name} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <Link
              href={`/settings/upi-apps/detail/?app=${encodeURIComponent(app.name)}`}
              className="min-w-0 truncate font-medium hover:underline"
            >
              <PaymentIdentity name={app.name} image={logos[app.name]} /> {app.name}
            </Link>
            <span className="text-sm tabular-nums">
              {displayAmount(app.spendMinor)} · {app.transactionCount}
              {app.known ? " · known" : ""}
            </span>
            <span className="flex flex-wrap gap-2">
              {renaming === app.name ? (
                <>
                  <input
                    className={inputClass}
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                  />
                  <Button size="sm" onClick={() => void renameApp(app.name, renameValue)}>
                    Save
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setRenaming(null)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setRenaming(app.name);
                      setRenameValue(app.name);
                    }}
                  >
                    Rename
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void removeApp(app.name)}>
                    Delete
                  </Button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
