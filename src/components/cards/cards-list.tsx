"use client";
import { PaymentIdentity } from "../ui/payment-identity";
import { useEffect, useState } from "react";
import { FinancialMetric, PageHeader, DataState } from "@/components/ui/finance";
import { BalanceBand, RecordLine, FormPanel, listClass } from "@/components/ui/workspace";
import { AccountForm } from "../accounts/account-form";
import type { Account } from "@/domain/models/entities";
import { useDisplayAmount } from "../ui/use-display-amount";
import { accountsRepository } from "@/data/repositories/accounts";
import { creditCardDue } from "@/domain/services/aggregation";
import {
  cardUtilization,
  creditCardLimitSummary,
  outstandingDueDate,
} from "@/domain/services/card";
import { toLocalDate } from "@/domain/dates";
import { useRepoContext } from "@/state/use-repo-context";

export function CardsList() {
  const displayAmount = useDisplayAmount();
  const ctx = useRepoContext();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState(false);
  const [today, setToday] = useState("");
  const [version, refresh] = useState(0);
  useEffect(() => {
    if (!ctx) return;
    let active = true;
    accountsRepository(ctx)
      .list()
      .then((rows) => {
        if (active) {
          setAccounts(rows);
          if (ctx) setToday(toLocalDate(ctx.now()));
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [ctx, version]);
  const cards = accounts?.filter((a) => a.type === "creditCard") ?? [];
  const limitSummary = creditCardLimitSummary(cards);
  return (
    <section className="space-y-5">
      <PageHeader title="Credit cards" context="Statements & repayments">
        {accounts && (
          <FormPanel label="Add credit card" onChange={() => refresh((v) => v + 1)}>
            {(actions) => (
              <AccountForm
                mode="create"
                initialType="creditCard"
                hasOtherCash={accounts.some((a) => a.type === "cash")}
                {...actions}
              />
            )}
          </FormPanel>
        )}
      </PageHeader>
      {error ? (
        <DataState error message="Could not load your cards." />
      ) : !accounts ? (
        <DataState message="Loading cards…" />
      ) : (
        <>
          <BalanceBand>
            <FinancialMetric
              large
              label="Total card debt"
              value={displayAmount(creditCardDue(cards))}
            />
            <FinancialMetric label="Credit accounts" value={String(cards.length)} />
            <FinancialMetric
              label={
                limitSummary.totalCreditLimitComplete
                  ? "Total credit limit"
                  : "Total credit limit · incomplete"
              }
              value={
                limitSummary.totalCreditLimitKnown
                  ? displayAmount(limitSummary.totalCreditLimitMinor)
                  : "—"
              }
            />
            <FinancialMetric
              label={
                limitSummary.incompleteLimitData
                  ? "Overall credit utilisation · incomplete"
                  : "Overall credit utilisation"
              }
              value={formatPercent(limitSummary.overallUtilization)}
            />
          </BalanceBand>
          {cards.length > 0 && limitSummary.incompleteLimitData ? (
            <p className="rounded-md border bg-muted p-3 text-sm text-muted-foreground">
              Some credit limits are missing, zero with utilised credit, invalid, or unknown. Totals
              and utilisation reflect known applicable limits; not every card is included.
              {limitSummary.missingLimitCount > 0
                ? ` ${limitSummary.missingLimitCount} card(s) have no recorded limit.`
                : ""}
            </p>
          ) : cards.length > 0 && limitSummary.overallUtilization === null ? (
            <p className="rounded-md border bg-muted p-3 text-sm text-muted-foreground">
              No positive known credit limits are available, so overall utilisation cannot be
              calculated.
            </p>
          ) : null}
          <h2 className="font-semibold">Your cards</h2>
          {!cards.length && (
            <DataState message="Add a credit card to track its balance, statement dates and repayments." />
          )}
          <ul className={listClass}>
            {cards.map((c) => {
              const utilization = cardUtilization(c);
              const due = outstandingDueDate(c, today);
              return (
                <li key={c.id}>
                  <RecordLine
                    leading={<PaymentIdentity name={c.name} image={c.cardArtwork} card />}
                    href={`/cards/detail/?id=${c.id}`}
                    title={c.name}
                    description={[
                      c.creditLimitMinor === undefined
                        ? null
                        : `${displayAmount(Math.max(0, c.creditLimitMinor - Math.max(0, c.balanceMinor)))} available`,
                      due ? `Due ${due}` : "No due date",
                      utilization === null
                        ? "Limit not set"
                        : `${Math.round(utilization * 100)}% utilized`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    amount={displayAmount(c.balanceMinor)}
                    caption="Outstanding"
                  />
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(2)}%`;
}
