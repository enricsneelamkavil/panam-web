"use client";

import { useEffect, useState } from "react";

import type { Account, Category, Transaction } from "@/domain/models/entities";
import { paymentMethodLabel } from "@/domain/services/payment-method";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { peopleRepository } from "@/data/repositories/people";
import { settingsRepository } from "@/data/repositories/settings";
import { transactionsRepository } from "@/data/repositories/transactions";
import { useRepoContext } from "@/state/use-repo-context";
import { CategoryIcon } from "@/components/master-data/category-icon";
import { PaymentIdentity } from "@/components/ui/payment-identity";
import { useDisplayAmount } from "@/components/ui/use-display-amount";
import { transactionTypeLabel } from "./type-label";

function formatLocalDate(date: string): string {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeZone: "UTC" }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right break-words">{children}</dd>
    </>
  );
}

function AccountName({ id, accounts }: { id?: string | undefined; accounts: Account[] }) {
  if (!id) return <>Not specified</>;
  const account = accounts.find((a) => a.id === id);
  if (!account) return <>Unavailable account</>;
  return (
    <span className="inline-flex max-w-full items-center justify-end gap-2">
      <PaymentIdentity name={account.name} image={account.logoImage} />
      <span className="min-w-0">{account.name}</span>
    </span>
  );
}

/** Read-only shared transaction presentation for in-page previews. */
export function TransactionPreview({
  id,
  referenceType,
}: {
  id: string;
  referenceType?: "linked" | "source";
}) {
  const ctx = useRepoContext();
  const displayAmount = useDisplayAmount();
  const [transaction, setTransaction] = useState<Transaction | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [logos, setLogos] = useState<Record<string, string>>({});
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      try {
        const [found, accountList, categoryList, settings, personList] = await Promise.all([
          transactionsRepository(ctx!).get(id),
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
      } catch {
        if (!cancelled) setStatus("error");
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [ctx, id]);

  if (status === "loading") return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (status === "not-found") {
    return (
      <p role="status" className="rounded-md border bg-muted p-4 text-sm text-muted-foreground">
        This transaction no longer exists. No records were changed.
      </p>
    );
  }
  if (status === "error" || !transaction) {
    return (
      <p role="alert" className="rounded-md border bg-muted p-4 text-sm text-muted-foreground">
        The transaction could not be loaded. No records were changed.
      </p>
    );
  }

  const category = categories.find((c) => c.id === transaction.categoryId);
  const title = transaction.merchantName || transaction.note || transactionTypeLabel(transaction);
  const typeLabel = transactionTypeLabel(transaction);

  return (
    <section className="min-w-0 space-y-5" aria-label="Transaction preview">
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          {typeLabel} · {formatLocalDate(transaction.localDate)}
        </p>
        <h3 className="flex items-center gap-3 text-lg font-semibold break-words">
          <CategoryIcon
            name={category?.icon ?? "ArrowLeftRight"}
            {...(category ? { colorIndex: category.colorIndex } : {})}
            className="size-5 shrink-0"
          />
          <span className="min-w-0">{title}</span>
        </h3>
        <p className="money py-1 text-2xl break-words">{displayAmount(transaction.amountMinor)}</p>
      </div>
      <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-x-4 gap-y-3 border-y py-4 text-sm">
        <Row label="Transaction identity">
          {transaction.merchantName || transaction.note || typeLabel}
        </Row>
        <Row label="Transaction type">{typeLabel}</Row>
        <Row label="Date">{formatLocalDate(transaction.localDate)}</Row>
        <Row label="Account">
          <AccountName id={transaction.accountId} accounts={accounts} />
        </Row>
        {transaction.toAccountId ? (
          <Row label="To account">
            <AccountName id={transaction.toAccountId} accounts={accounts} />
          </Row>
        ) : null}
        <Row label="Category">{category?.name ?? "Not specified"}</Row>
        <Row label="Payment method">
          {transaction.paymentMethod
            ? paymentMethodLabel(transaction.paymentMethod)
            : "Not specified"}
        </Row>
        {transaction.upiApp ? (
          <Row label="UPI app">
            <span className="inline-flex items-center justify-end gap-2">
              <PaymentIdentity name={transaction.upiApp} image={logos[transaction.upiApp]} />
              {transaction.upiApp}
            </span>
          </Row>
        ) : null}
        <Row label="Notes">
          {transaction.note ? (
            <span className="break-words whitespace-pre-wrap">{transaction.note}</span>
          ) : (
            "—"
          )}
        </Row>
        {transaction.paidByPersonId ? (
          <Row label="Paid by">
            {people.find((p) => p.id === transaction.paidByPersonId)?.name ?? "Unavailable person"}
          </Row>
        ) : null}
        {transaction.isSplit ? (
          <Row label="Your share">
            {transaction.myPortionMinor === undefined
              ? "Split expense"
              : displayAmount(transaction.myPortionMinor)}
          </Row>
        ) : null}
        {transaction.refundedTransactionId ? (
          <Row label="Refund">Linked to original transaction</Row>
        ) : null}
        {transaction.isLendingRepayment ? <Row label="Lending">Repayment</Row> : null}
        {transaction.isCardPaymentSettlement ? <Row label="Card payment">Settlement</Row> : null}
        {transaction.paymentMethodsRaw ? (
          <Row label="Payment notes">
            <span className="break-words whitespace-pre-wrap">{transaction.paymentMethodsRaw}</span>
          </Row>
        ) : null}
        <Row label="Transaction ID">
          <span className="break-all">{transaction.id}</span>
        </Row>
        {referenceType ? (
          <Row label="Reference">
            {referenceType === "source" ? "Source transaction" : "Linked transaction"}
          </Row>
        ) : null}
      </dl>
      {transaction.additionalPaymentMethods?.length ? (
        <section className="space-y-2 text-sm">
          <h4 className="font-semibold">Additional payment methods</h4>
          <ul className="divide-y rounded-md border">
            {transaction.additionalPaymentMethods.map((m, i) => (
              <li key={i} className="space-y-1 p-3">
                <p className="font-medium">
                  {paymentMethodLabel(m.method)}
                  {m.detail ? ` · ${m.detail}` : ""}
                </p>
                <p className="text-muted-foreground">
                  {m.upiApp ? `${m.upiApp} ` : ""}
                  {m.amountMinor !== undefined ? displayAmount(m.amountMinor) : ""}
                </p>
                <AccountName id={m.accountId} accounts={accounts} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
