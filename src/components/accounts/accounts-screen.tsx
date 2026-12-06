"use client";

import { PaymentIdentity } from "../ui/payment-identity";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { PageHeader, FinancialMetric, DataState } from "@/components/ui/finance";
import { BalanceBand, RecordLine, FormPanel, listClass } from "@/components/ui/workspace";
import { AccountForm } from "./account-form";
import { netWorthBreakdown } from "@/domain/services/aggregation";
import type { Account, AccountType } from "@/domain/models/entities";
import { useDisplayAmount } from "../ui/use-display-amount";
import { accountsRepository } from "@/data/repositories/accounts";
import { useRepoContext } from "@/state/use-repo-context";

import { ACCOUNT_TYPE_LABEL, ACCOUNT_TYPE_ORDER } from "./account-types";

type Filter = AccountType | "all";

export function AccountsScreen() {
  const displayAmount = useDisplayAmount();
  const ctx = useRepoContext();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    accountsRepository(ctx)
      .list()
      .then((rows) => {
        if (cancelled) return;
        setAccounts(rows);
        setStatus("ready");
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage("Accounts could not be loaded. Your local data has not been changed.");
      });
    return () => {
      cancelled = true;
    };
  }, [ctx, reloadKey]);

  const grouped = useMemo(() => {
    const filtered =
      filter === "all" ? accounts : accounts.filter((account) => account.type === filter);
    return ACCOUNT_TYPE_ORDER.map((type) => ({
      type,
      items: filtered
        .filter((account) => account.type === type)
        .sort((a, b) => a.name.localeCompare(b.name)),
    })).filter((group) => group.items.length > 0);
  }, [accounts, filter]);

  const balance = netWorthBreakdown(accounts);
  const refresh = () => setReloadKey((k) => k + 1);
  return (
    <section className="space-y-5">
      <PageHeader title="Accounts" context="Cash & credit">
        {status === "ready" && (
          <FormPanel label="Add account" onChange={refresh}>
            {(actions) => (
              <AccountForm
                mode="create"
                hasOtherCash={accounts.some((a) => a.type === "cash")}
                {...actions}
              />
            )}
          </FormPanel>
        )}
      </PageHeader>
      {status === "loading" && <DataState message="Loading accounts…" />}
      {status === "error" && (
        <DataState message={errorMessage ?? "Could not load accounts."} error>
          <Button onClick={refresh}>Try again</Button>
        </DataState>
      )}
      {status === "ready" && (
        <>
          <BalanceBand>
            <FinancialMetric
              large
              label="Available · bank, cash & wallets"
              value={displayAmount(balance.availableMinor)}
            />
            <FinancialMetric
              label="Card outstanding"
              value={displayAmount(balance.cardOutstandingMinor)}
            />
          </BalanceBand>
          {accounts.length > 1 ? (
            <div className="flex flex-wrap gap-2" aria-label="Filter accounts by type">
              <FilterButton active={filter === "all"} onClick={() => setFilter("all")}>
                All
              </FilterButton>
              {ACCOUNT_TYPE_ORDER.map((type) => (
                <FilterButton key={type} active={filter === type} onClick={() => setFilter(type)}>
                  {ACCOUNT_TYPE_LABEL[type]}
                </FilterButton>
              ))}
            </div>
          ) : null}

          {accounts.length === 0 ? (
            <DataState message="Add your first account and its opening balance to start tracking money here." />
          ) : grouped.length === 0 ? (
            <p className="text-sm text-muted-foreground">No accounts match this filter.</p>
          ) : (
            <div className="space-y-6">
              {grouped.map((group) => (
                <section key={group.type} aria-label={ACCOUNT_TYPE_LABEL[group.type]}>
                  <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted-foreground uppercase">
                    {ACCOUNT_TYPE_LABEL[group.type]}
                  </h2>
                  <ul className={listClass}>
                    {group.items.map((account) => (
                      <li key={account.id}>
                        <RecordLine
                          leading={
                            <PaymentIdentity name={account.name} image={account.logoImage} />
                          }
                          href={`/accounts/detail/?id=${account.id}`}
                          title={account.name}
                          description={ACCOUNT_TYPE_LABEL[account.type]}
                          amount={displayAmount(account.balanceMinor)}
                          caption={account.type === "creditCard" ? "Outstanding" : "Balance"}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function FilterButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      size="sm"
      aria-pressed={active}
      variant={active ? "default" : "outline"}
      className={active ? undefined : "border bg-card hover:bg-muted"}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
