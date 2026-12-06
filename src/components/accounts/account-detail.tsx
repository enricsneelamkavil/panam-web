"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { Account, CardPayment, Transaction } from "@/domain/models/entities";
import { useDisplayAmount } from "../ui/use-display-amount";
import { toLocalDate } from "@/domain/dates";
import { effectiveAmount } from "@/domain/models/enums";
import {
  cardUtilization,
  feeWaiverStatus,
  outstandingDueDate,
  statementPeriod,
} from "@/domain/services/card";
import { accountsRepository } from "@/data/repositories/accounts";
import { transactionsRepository } from "@/data/repositories/transactions";
import { cardPaymentsRepository } from "@/data/repositories/cardPayments";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";

import { Pencil, Trash2 } from "lucide-react";

import { PaymentIdentity } from "../ui/payment-identity";
import { ContextPanel } from "@/components/ui/context-panel";
import { BackButton } from "@/components/ui/back-button";
import { AccountEdit } from "./account-edit";
import { TransactionRow } from "@/components/transactions/transaction-row";
import { ACCOUNT_TYPE_LABEL, CARD_NETWORK_LABEL } from "./account-types";

const FIELDS = [{ key: "id", kind: "uuid", label: "account ID" }] as const;

export function AccountDetail() {
  const displayAmount = useDisplayAmount();
  const ctx = useRepoContext();
  const router = useRouter();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);

  const [account, setAccount] = useState<Account | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [cardPayments, setCardPayments] = useState<CardPayment[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const id = reference.status === "ok" ? reference.values.id : null;

  const [reloadKey, setReloadKey] = useState(0);
  const [today, setToday] = useState<string | null>(null);

  useEffect(() => {
    if (!ctx || !id) return;
    const repoCtx = ctx;
    const accountId = id;
    let cancelled = false;
    async function run() {
      try {
        const found = await accountsRepository(repoCtx).get(accountId);
        if (cancelled) return;
        if (!found) {
          setStatus("not-found");
          return;
        }
        const [tx, payments] = await Promise.all([
          transactionsRepository(repoCtx).listByAccount(accountId),
          found.type === "creditCard"
            ? cardPaymentsRepository(repoCtx).listByCard(accountId)
            : Promise.resolve<CardPayment[]>([]),
        ]);
        if (cancelled) return;
        setAccount(found);
        setTransactions(tx);
        setCardPayments(payments);
        setToday(toLocalDate(Date.now()));
        setStatus("ready");
      } catch {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage("This account could not be loaded. Your local data has not been changed.");
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [ctx, id, reloadKey]);
  const isCard = account?.type === "creditCard";

  const sortedTransactions = useMemo(
    () => [...transactions].sort((a, b) => b.occurredAt - a.occurredAt),
    [transactions],
  );

  if (reference.status === "missing") {
    return <ReferencePanel title="Missing reference" message="This link needs an account ID." />;
  }
  if (reference.status === "invalid") {
    return (
      <ReferencePanel
        title="Invalid reference"
        message="The account ID in this link is not valid."
      />
    );
  }
  if (status === "not-found") {
    return <ReferencePanel title="Record not found" message="This account no longer exists." />;
  }
  if (status === "error") {
    return (
      <section className="w-full space-y-4">
        <p role="alert" className="text-sm text-muted-foreground">
          {errorMessage}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setStatus("loading");
            setReloadKey((k) => k + 1);
          }}
        >
          Try again
        </Button>
      </section>
    );
  }
  if (status === "loading" || !account) {
    return (
      <p role="status" aria-busy="true" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  }

  async function onDelete() {
    if (!ctx || !account) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await runUnitOfWork(ctx, (uow) => uow.accounts.remove(account.id));
      router.push("/accounts/");
    } catch {
      setDeleteError("The account could not be deleted. Your local data has not been changed.");
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  const period = isCard && today ? statementPeriod(account, today) : null;
  const due = isCard && today ? outstandingDueDate(account, today) : null;
  const utilization = isCard ? cardUtilization(account) : null;
  const waiver =
    isCard && today ? feeWaiverStatus(account, transactions, cardPayments, today) : null;

  return (
    <section className="w-full space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {ACCOUNT_TYPE_LABEL[account.type]}
          </p>
          <div className="flex items-center gap-3">
            <BackButton href="/accounts/" label="Back to accounts" />
            <h1 className="min-w-0 text-2xl font-semibold tracking-tight md:text-3xl">
              {account.name}
            </h1>
          </div>
          <PaymentIdentity
            name={account.name}
            image={account.type === "creditCard" ? account.cardArtwork : account.logoImage}
            card={account.type === "creditCard"}
          />
          <p className="text-lg font-medium tabular-nums">{displayAmount(account.balanceMinor)}</p>
          {isCard ? (
            <p className="text-xs text-muted-foreground">A positive balance is money owed.</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isCard && (
            <Button asChild variant="outline">
              <Link href={`/cards/detail/?id=${account.id}`}>Card statement</Link>
            </Button>
          )}
          {/* Compact icon-only Edit + Delete; preserve edit flow + deletion confirmation + safeguards */}
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="Edit account"
            title="Edit account"
            onClick={() => setEditOpen(true)}
          >
            <Pencil className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="destructive"
            aria-label="Delete account"
            title="Delete account"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {editOpen ? (
        <ContextPanel title="Edit account" onClose={() => setEditOpen(false)}>
          <AccountEdit
            onSaved={() => {
              setEditOpen(false);
              setReloadKey((k) => k + 1);
            }}
            onCancel={() => setEditOpen(false)}
          />
        </ContextPanel>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage}
        </p>
      ) : null}

      {isCard ? (
        <Card>
          <CardHeader>
            <CardTitle>Credit-card details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {account.creditLimitMinor !== undefined ? (
              <Row label="Credit limit" value={displayAmount(account.creditLimitMinor)} />
            ) : null}
            {utilization !== null ? (
              <Row label="Utilization" value={`${Math.round(utilization * 100)}%`} />
            ) : null}
            {account.network ? (
              <Row label="Network" value={CARD_NETWORK_LABEL[account.network] ?? account.network} />
            ) : null}
            {account.statementDay !== undefined ? (
              <Row label="Statement day" value={String(account.statementDay)} />
            ) : null}
            {account.dueDay !== undefined ? (
              <Row label="Due day" value={String(account.dueDay)} />
            ) : null}
            {period ? (
              <Row label="Statement period" value={`${period.start} → ${period.end}`} />
            ) : null}
            {due ? <Row label="Next due" value={due} /> : null}
            {account.annualFeeMinor !== undefined ? (
              <Row label="Annual fee" value={displayAmount(account.annualFeeMinor)} />
            ) : null}
            {account.feeWaiverSpendTargetMinor !== undefined ? (
              <Row
                label="Fee-waiver target"
                value={displayAmount(account.feeWaiverSpendTargetMinor)}
              />
            ) : null}
            {account.feeYearStartDate ? (
              <Row label="Fee period starts" value={account.feeYearStartDate} />
            ) : null}
            {account.statementFetchDay !== undefined ? (
              <Row label="Statement download day" value={String(account.statementFetchDay)} />
            ) : null}
            {/* Last-four digits are matching-only; intentionally not displayed (FP-AC-020). */}
            {waiver ? (
              <div className="rounded-md border bg-muted p-3">
                <p className="font-medium">Fee-waiver progress</p>
                <p className="text-muted-foreground">
                  {displayAmount(waiver.spendMinor)} / {displayAmount(waiver.targetMinor)} (
                  {Math.round(waiver.progress * 100)}%); remaining{" "}
                  {displayAmount(waiver.remainingMinor)}; {waiver.daysLeft} day(s) left.
                </p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <section aria-label="Transactions">
        <h2 className="mb-2 text-lg font-semibold">Transactions</h2>
        {sortedTransactions.length === 0 ? (
          <p className="text-sm text-muted-foreground">No transactions for this account.</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card px-3">
            {sortedTransactions.map((tx) => (
              <li key={tx.id}>
                <TransactionRow
                  transaction={tx}
                  amount={effectiveAmount(tx)}
                  context={tx.localDate}
                />
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          Select a transaction to see its details.
        </p>
      </section>

      {confirmDelete ? (
        <div
          role="alertdialog"
          aria-label="Confirm delete account"
          className="space-y-3 rounded-lg border border-destructive/40 bg-card p-4"
        >
          <p className="font-medium">Delete account</p>
          <p className="text-sm text-muted-foreground">
            Transactions stay in your history, but their link to this account is removed. Deleting
            the account cannot be undone.
          </p>
          {deleteError && (
            <p role="alert" className="text-sm text-destructive">
              {deleteError}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void onDelete()}
            >
              {deleting ? "Deleting…" : "Confirm delete"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : deleteError ? (
        <p role="alert" className="text-sm text-destructive">
          {deleteError}
        </p>
      ) : null}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right tabular-nums">{value}</span>
    </div>
  );
}

function ReferencePanel({ title, message }: { title: string; message: string }) {
  return (
    <section className="w-full space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted-foreground">{message}</p>
      <BackButton href="/accounts/" label="Back to accounts" />
    </section>
  );
}
