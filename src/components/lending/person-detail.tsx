"use client";
import { ArrowDownLeft, ArrowUpRight, Link2 } from "lucide-react";
import { BackButton } from "@/components/ui/back-button";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { PageHeader, FinancialMetric } from "../ui/finance";
import { BalanceBand, FormPanel, listClass } from "../ui/workspace";
import { SettleUp } from "./settle-up";
import { LendingEntryForm, KIND_LABEL } from "./lending-entry-form";
import { Button } from "@/components/ui/button";
import { ContextPanel } from "@/components/ui/context-panel";
import { EditButton, DeleteButton, IconActionButton } from "@/components/ui/icon-action-button";
import { TransactionPreview } from "@/components/transactions/transaction-preview";
import type { LendingEntry, Person } from "@/domain/models/entities";
import { outstandingMinor, personNetBalanceMinor } from "@/domain/services/lending";
import { peopleRepository } from "@/data/repositories/people";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { removeLendingEntry } from "@/data/repositories/lending-commands";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";

const FIELDS = [{ key: "id", kind: "uuid", label: "person ID" }] as const;

export function PersonDetail() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const ctx = useRepoContext();
  const router = useRouter();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;
  const [person, setPerson] = useState<Person | null>(null);
  const [entries, setEntries] = useState<LendingEntry[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [personDeleteError, setPersonDeleteError] = useState(false);
  const [confirmPersonDelete, setConfirmPersonDelete] = useState(false);
  const [transactionPreview, setTransactionPreview] = useState<{
    id: string;
    kind: "linked" | "source";
    eventName: string;
  } | null>(null);
  const displayAmount = useDisplayAmount();

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const p = await peopleRepository(ctx!).get(id!);
      if (cancelled) return;
      if (!p) {
        setStatus("not-found");
        return;
      }
      const e = await lendingEntriesRepository(ctx!).listByPerson(id!);
      if (cancelled) return;
      setPerson(p);
      setEntries(e.sort((a, b) => b.occurredAt - a.occurredAt));
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, id, reloadKey]);

  if (reference.status !== "ok") return <p>Invalid person reference.</p>;
  if (status === "not-found") return <p>Person not found.</p>;
  if (status === "error") return <p role="alert">Person could not be loaded.</p>;
  if (!person) return <p>Loading…</p>;
  const net = personNetBalanceMinor(entries);
  const outstanding = outstandingMinor(entries);

  async function deleteEntry(entryId: string) {
    if (!ctx) return;
    await removeLendingEntry(ctx, entryId);
    setConfirmDelete(null);
    setReloadKey((k) => k + 1);
  }
  async function deletePerson() {
    if (!ctx || !person) return;
    setPersonDeleteError(false);
    try {
      await runUnitOfWork(ctx, (uow) => uow.people.remove(person.id));
      router.push("/lending/");
    } catch {
      setPersonDeleteError(true);
    }
  }

  return (
    <section className="w-full space-y-4">
      <Button asChild variant="outline">
        <BackButton href="/lending/" label="Back to people" />
      </Button>
      <PageHeader title={person.name} context="People">
        <div className="flex flex-wrap gap-2">
          <FormPanel label="Lend or borrow" onChange={() => setReloadKey((k) => k + 1)}>
            {(actions) => <LendingEntryForm mode="create" personId={person.id} {...actions} />}
          </FormPanel>
          <FormPanel secondary label="Settle up" onChange={() => setReloadKey((k) => k + 1)}>
            {(actions) => <SettleUp {...actions} />}
          </FormPanel>
        </div>
      </PageHeader>
      <BalanceBand>
        <FinancialMetric
          large
          label={
            net > 0 ? `${person.name} owes you` : net < 0 ? `You owe ${person.name}` : "Settled"
          }
          value={displayAmount(outstanding)}
        />
      </BalanceBand>
      <h2 className="font-semibold">History together</h2>
      {entries.length === 0 ? (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          No lending history.
        </p>
      ) : (
        <ul className={listClass}>
          {entries.map((e) => {
            const HistoryIcon =
              e.kind === "repaymentReceived" || e.kind === "borrowed"
                ? ArrowDownLeft
                : ArrowUpRight;
            const historyLabel = KIND_LABEL[e.kind];
            return (
              <li
                key={e.id}
                className="group flex min-w-0 flex-col gap-3 px-4 py-3 text-sm hover:bg-muted/60 sm:flex-row sm:items-center"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                  <HistoryIcon size={16} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0 truncate font-medium" title={historyLabel}>
                      {historyLabel}
                    </span>
                    {e.linkedTransactionId ? (
                      <IconActionButton
                        kind="edit"
                        icon={Link2}
                        label="View linked transaction"
                        title="Linked transaction"
                        className="size-7 text-muted-foreground hover:text-foreground"
                        onClick={(event) => {
                          event.preventDefault();
                          setTransactionPreview({
                            id: e.linkedTransactionId!,
                            kind: "linked",
                            eventName: historyLabel,
                          });
                        }}
                      />
                    ) : null}
                    {e.sourceTransactionId && e.sourceTransactionId !== e.linkedTransactionId ? (
                      <IconActionButton
                        kind="edit"
                        icon={Link2}
                        label="View source transaction"
                        title="Source transaction"
                        className="size-7 text-muted-foreground hover:text-foreground"
                        onClick={(event) => {
                          event.preventDefault();
                          setTransactionPreview({
                            id: e.sourceTransactionId!,
                            kind: "source",
                            eventName: historyLabel,
                          });
                        }}
                      />
                    ) : null}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground" title={e.note}>
                    {e.note || "—"}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums sm:text-sm">
                  {e.localDate}
                </span>
                <span className="money shrink-0 text-right text-sm font-semibold break-words tabular-nums">
                  {displayAmount(e.amountMinor)}
                </span>
                <span className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <EditButton
                    label="Edit"
                    title="Edit lending entry"
                    href={`/lending/detail/entry/edit/?id=${encodeURIComponent(e.id)}`}
                  />
                  {!e.sourceTransactionId ? (
                    confirmDelete === e.id ? (
                      <>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => void deleteEntry(e.id)}
                        >
                          Confirm delete
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setConfirmDelete(null)}>
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <DeleteButton
                        label="Delete"
                        title="Delete lending entry"
                        onClick={() => setConfirmDelete(e.id)}
                      />
                    )
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {transactionPreview ? (
        <ContextPanel
          title={transactionPreview.kind === "source" ? "Source transaction" : "Linked transaction"}
          onClose={() => setTransactionPreview(null)}
        >
          <p className="mb-4 text-sm text-muted-foreground">
            Read-only transaction for{" "}
            <span className="font-medium">{transactionPreview.eventName}</span>.
          </p>
          <TransactionPreview id={transactionPreview.id} referenceType={transactionPreview.kind} />
        </ContextPanel>
      ) : null}
      <div className="rounded border p-3">
        {personDeleteError && (
          <p role="alert">Could not delete this person. No records were changed.</p>
        )}
        {confirmPersonDelete ? (
          <div className="flex gap-2">
            <Button variant="destructive" onClick={() => void deletePerson()}>
              Confirm delete person
            </Button>
            <Button variant="outline" onClick={() => setConfirmPersonDelete(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <DeleteButton label="Delete person" onClick={() => setConfirmPersonDelete(true)} />
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          Deleting this person removes their lending history and shared-expense allocations. Linked
          transactions stay in your accounts.
        </p>
      </div>
    </section>
  );
}
