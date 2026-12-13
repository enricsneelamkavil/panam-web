"use client";

import Link from "next/link";
import { BackButton } from "@/components/ui/back-button";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { EditButton, DeleteButton } from "@/components/ui/icon-action-button";
import { useDisplayAmount } from "../ui/use-display-amount";
import type { Transaction, Account, Category } from "@/domain/models/entities";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { settingsRepository } from "@/data/repositories/settings";
import { peopleRepository } from "@/data/repositories/people";
import { CategoryIcon } from "../master-data/category-icon";
import { PaymentIdentity } from "../ui/payment-identity";
import { paymentMethodLabel } from "@/domain/services/payment-method";
import { transactionsRepository } from "@/data/repositories/transactions";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { transactionTypeLabel } from "./type-label";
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
}: {
  id: string;
  onDone?: () => void;
}) {
  const displayAmount = useDisplayAmount();
  const ctx = useRepoContext();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const [transaction, setTransaction] = useState<Transaction | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [logos, setLogos] = useState<Record<string, string>>({});
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const [found, accountList, categoryList, settings, personList] = await Promise.all([
        transactionsRepository(ctx!).get(id!),
        accountsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
        settingsRepository(ctx!).get(),
        peopleRepository(ctx!).list(),
      ]);
      if (cancelled) return;
      if (!found) {
        setStatus("not-found");
        return;
      }
      setTransaction(found);
      setAccounts(accountList);
      setCategories(categoryList);
      setLogos(settings.upiLogos ?? {});
      setPeople(personList);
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

  if (editing)
    return (
      <TransactionForm
        onCancel={() => setEditing(false)}
        onSaved={onDone || (() => router.push("/flow/"))}
        mode="edit"
        transaction={transaction}
        backHref={`/flow/detail/?id=${encodeURIComponent(transaction.id)}`}
      />
    );
  const category = categories.find((c) => c.id === transaction.categoryId);
  const account = (id: string | undefined) => {
    const a = accounts.find((a) => a.id === id);
    return a ? (
      <span className="inline-flex items-center gap-2">
        <PaymentIdentity name={a.name} image={a.logoImage} />
        {a.name}
      </span>
    ) : (
      "Not specified"
    );
  };
  return (
    <section className={`transaction-panel w-full space-y-6`}>
      <div className="space-y-1">
        {!onDone && (
          <Link href="/flow/" className="text-sm text-primary">
            ← Transactions
          </Link>
        )}
        <p className="mt-3 text-sm text-muted-foreground">
          {transactionTypeLabel(transaction)} ·{" "}
          {new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeZone: "UTC" }).format(
            new Date(`${transaction.localDate}T00:00:00Z`),
          )}
        </p>
        <h1 className="flex items-center gap-3 text-xl font-semibold">
          <CategoryIcon
            name={category?.icon ?? "ArrowLeftRight"}
            {...(category ? { colorIndex: category.colorIndex } : {})}
            className="size-6"
          />
          {transaction.merchantName || transaction.note || transactionTypeLabel(transaction)}
        </h1>
        <p className="money py-2 text-3xl">{displayAmount(transaction.amountMinor)}</p>
        {transaction.note && transaction.merchantName && <p>{transaction.note}</p>}
      </div>
      <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-x-4 gap-y-4 border-y py-4 text-sm [&>dd]:text-right [&>dt]:text-muted-foreground">
        <dt>{transaction.toAccountId ? "From account" : "Payment account"}</dt>
        <dd>{account(transaction.accountId)}</dd>
        {transaction.toAccountId && (
          <>
            <dt>To account</dt>
            <dd>{account(transaction.toAccountId)}</dd>
          </>
        )}
        <dt>Payment method</dt>
        <dd>
          {transaction.paymentMethod
            ? paymentMethodLabel(transaction.paymentMethod)
            : "Not specified"}
        </dd>
        {transaction.upiApp && (
          <>
            <dt>UPI app</dt>
            <dd className="flex items-center justify-end gap-2">
              <PaymentIdentity name={transaction.upiApp} image={logos[transaction.upiApp]} />
              {transaction.upiApp}
            </dd>
          </>
        )}
        <dt>Category</dt>
        <dd>{category?.name ?? "Not specified"}</dd>
        {transaction.paidByPersonId && (
          <>
            <dt>Paid by</dt>
            <dd>
              {people.find((p) => p.id === transaction.paidByPersonId)?.name ??
                "Unavailable person"}
            </dd>
          </>
        )}
        {transaction.isSplit && (
          <>
            <dt>Your share</dt>
            <dd>
              {transaction.myPortionMinor === undefined
                ? "Split expense"
                : displayAmount(transaction.myPortionMinor)}
            </dd>
          </>
        )}
        {transaction.refundedTransactionId && (
          <>
            <dt>Refund</dt>
            <dd>Linked to original transaction</dd>
          </>
        )}
        {transaction.isLendingRepayment && (
          <>
            <dt>Lending</dt>
            <dd>Repayment</dd>
          </>
        )}
        {transaction.isCardPaymentSettlement && (
          <>
            <dt>Card payment</dt>
            <dd>Settlement</dd>
          </>
        )}
        {transaction.paymentMethodsRaw && (
          <>
            <dt>Payment notes</dt>
            <dd className="break-words whitespace-pre-wrap">{transaction.paymentMethodsRaw}</dd>
          </>
        )}
        {transaction.additionalPaymentMethods?.map((m, i) => (
          <div
            key={i}
            className="col-span-2 flex flex-wrap items-center justify-between gap-2 border-t pt-3"
          >
            <dt>
              {paymentMethodLabel(m.method)}
              {m.detail && ` · ${m.detail}`}
            </dt>
            <dd>
              {account(m.accountId)} {m.upiApp}{" "}
              {m.amountMinor !== undefined && displayAmount(m.amountMinor)}
            </dd>
          </div>
        ))}
      </dl>

      {transaction.investmentDisposal ? (
        <Link
          className="text-sm underline"
          href={`/investments/detail/?id=${encodeURIComponent(transaction.investmentDisposal.investmentId)}`}
        >
          View confirmed investment disposal
        </Link>
      ) : (
        <div className="flex flex-wrap gap-2 border-t pt-4">
          {!editing && <EditButton label="Edit transaction" onClick={() => setEditing(true)} />}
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
            <DeleteButton label="Delete transaction" onClick={() => setConfirmDelete(true)} />
          )}
        </div>
      )}
    </section>
  );
}

function Panel({ title, message }: { title: string; message: string }) {
  return (
    <section className="space-y-3">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">{message}</p>
      <Button asChild variant="outline">
        <BackButton href="/flow/" label="Back to transactions" />
      </Button>
    </section>
  );
}
