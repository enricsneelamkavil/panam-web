"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { Account, AccountType } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { accountsRepository } from "@/data/repositories/accounts";
import { useRepoContext } from "@/state/use-repo-context";

import { ACCOUNT_TYPE_LABEL, ACCOUNT_TYPE_ORDER } from "./account-types";

type Filter = AccountType | "all";

export function AccountsScreen() {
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

  return (
    <section className="mx-auto w-full max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Accounts</h1>
          <p className="text-sm text-muted-foreground">
            Bank, cash, wallet, and credit-card accounts.
          </p>
        </div>
        <Button asChild>
          <Link href="/accounts/new/">Add account</Link>
        </Button>
      </div>

      {status === "loading" ? (
        <p role="status" aria-busy="true" className="text-sm text-muted-foreground">
          Loading accounts…
        </p>
      ) : null}

      {status === "error" ? (
        <div role="alert" className="space-y-3 rounded-md border bg-muted p-4 text-sm">
          <p>{errorMessage}</p>
          <Button type="button" variant="outline" onClick={() => { setStatus("loading"); setReloadKey((k) => k + 1); }}>
            Try again
          </Button>
        </div>
      ) : null}

      {status === "ready" ? (
        <>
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
            <Card>
              <CardHeader>
                <CardTitle>No accounts yet</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm text-muted-foreground">
                <p>Add a bank, cash, wallet, or credit-card account to get started.</p>
                <Button asChild>
                  <Link href="/accounts/new/">Add account</Link>
                </Button>
              </CardContent>
            </Card>
          ) : grouped.length === 0 ? (
            <p className="text-sm text-muted-foreground">No accounts match this filter.</p>
          ) : (
            <div className="space-y-6">
              {grouped.map((group) => (
                <section key={group.type} aria-label={ACCOUNT_TYPE_LABEL[group.type]}>
                  <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted-foreground uppercase">
                    {ACCOUNT_TYPE_LABEL[group.type]}
                  </h2>
                  <ul className="space-y-2">
                    {group.items.map((account) => (
                      <li key={account.id}>
                        <Link
                          href={`/accounts/detail/?id=${encodeURIComponent(account.id)}`}
                          className="flex items-center justify-between gap-3 rounded-lg border bg-card p-4 hover:bg-accent"
                        >
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{account.name}</span>
                            <span className="block text-xs text-muted-foreground">
                              {ACCOUNT_TYPE_LABEL[account.type]}
                            </span>
                          </span>
                          <span className="shrink-0 font-medium tabular-nums">
                            {formatPaise(account.balanceMinor)}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      ) : null}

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
    <Button type="button" size="sm" variant={active ? "default" : "outline"} onClick={onClick}>
      {children}
    </Button>
  );
}
