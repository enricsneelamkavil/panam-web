"use client";

import { PaymentIdentity } from "../ui/payment-identity";
import { CategoryIcon } from "../master-data/category-icon";
import { addDays, addMonths, startOfMonth, endOfMonth, toLocalDate } from "@/domain/dates";
import { ChipPopover, FilterChip } from "../ui/filter-chip";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { Account, Category, Transaction, TransactionType } from "@/domain/models/entities";
import { effectiveAmount } from "@/domain/models/enums";
import { paymentMethodLabel } from "@/domain/services/payment-method";
import { Search } from "lucide-react";
import { controlClass as inputClass, PageHeader, DataState } from "@/components/ui/finance";
import { ContextPanel } from "@/components/ui/context-panel";
import { TransactionInspector } from "./transaction-detail";
import { TransactionRow, transactionRowGridClass } from "./transaction-row";
import { TYPE_LABEL } from "./type-label";
import { useTransactionWorkspace } from "./transaction-workspace";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { transactionsRepository } from "@/data/repositories/transactions";
import { useRepoContext } from "@/state/use-repo-context";

export function FlowScreen({
  searchMode = false,
  categoryScope,
  renderHeader,
}: {
  searchMode?: boolean;
  categoryScope?: Category;
  renderHeader?: (transactions: readonly Transaction[] | null) => ReactNode;
}) {
  const ctx = useRepoContext();
  const searchParams = useSearchParams();
  const initialDate = searchParams.get("date");
  const scopeId = categoryScope?.id;
  const initialCategory = scopeId
    ? null
    : (searchParams.get("categoryId") ?? searchParams.get("category"));
  const initialType = searchParams.get("type");
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [query, setQuery] = useState(
    () => searchParams.get("query") ?? searchParams.get("q") ?? "",
  );
  const [typeFilter, setTypeFilter] = useState<TransactionType | "all">(() =>
    initialType ? (initialType as TransactionType) : "all",
  );
  const [accountFilter, setAccountFilter] = useState(() => searchParams.get("accountId") ?? "all");
  const [categoryFilter, setCategoryFilter] = useState(() => initialCategory ?? "all");
  const [merchantFilter, setMerchantFilter] = useState(
    () => searchParams.get("merchantName") ?? searchParams.get("merchant") ?? "",
  );
  const [sort, setSort] = useState<"date-desc" | "date-asc" | "amount-desc" | "amount-asc">(() => {
    const value = searchParams.get("sort");
    return value === "date-asc" || value === "amount-desc" || value === "amount-asc"
      ? value
      : "date-desc";
  });
  const [from, setFrom] = useState(() => searchParams.get("from") ?? initialDate ?? "");
  const [to, setTo] = useState(() => searchParams.get("to") ?? initialDate ?? "");
  const [page, setPage] = useState(1);
  const { revision, openEntry } = useTransactionWorkspace();
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const filterCount = [
    typeFilter !== "all",
    accountFilter !== "all",
    categoryFilter !== "all",
    !!merchantFilter,
    !!from,
    !!to,
    sort !== "date-desc",
  ].filter(Boolean).length;
  function reset() {
    setQuery("");
    setTypeFilter("all");
    setAccountFilter("all");
    setCategoryFilter("all");
    setMerchantFilter("");
    setFrom("");
    setTo("");
    setSort("date-desc");
    setPage(1);
  }
  const PAGE_SIZE = 200;

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const [txs, a, c] = await Promise.all([
        transactionsRepository(ctx!).list(),
        accountsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
      ]);
      if (cancelled) return;
      setTransactions(
        scopeId ? txs.filter((transaction) => transaction.categoryId === scopeId) : txs,
      );
      setAccounts(a);
      setCategories(c);
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, revision, refresh, scopeId]);

  const filtered = useMemo(() => {
    let list = transactions;
    const q = query.trim().toLowerCase();
    if (q)
      list = list.filter((t) =>
        `${t.note} ${t.merchantName ?? ""} ${t.upiApp ?? ""}`.toLowerCase().includes(q),
      );
    if (typeFilter !== "all") list = list.filter((t) => t.type === typeFilter);
    if (accountFilter !== "all")
      list = list.filter(
        (t) =>
          t.accountId === accountFilter ||
          t.toAccountId === accountFilter ||
          !!t.additionalPaymentMethods?.some((m) => m.accountId === accountFilter),
      );
    if (categoryFilter !== "all")
      list = list.filter((t) => (t.categoryId || "uncategorized") === categoryFilter);
    if (merchantFilter.trim())
      list = list.filter((t) => (t.merchantName?.trim() ?? "") === merchantFilter.trim());
    if (from) list = list.filter((t) => t.localDate >= from);
    if (to) list = list.filter((t) => t.localDate <= to);
    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sort === "date-asc")
        return a.localDate.localeCompare(b.localDate) || a.occurredAt - b.occurredAt;
      if (sort === "amount-desc") return effectiveAmount(b) - effectiveAmount(a);
      if (sort === "amount-asc") return effectiveAmount(a) - effectiveAmount(b);
      return b.localDate.localeCompare(a.localDate) || b.occurredAt - a.occurredAt;
    });
    return sorted;
  }, [
    transactions,
    query,
    typeFilter,
    accountFilter,
    categoryFilter,
    merchantFilter,
    from,
    to,
    sort,
  ]);

  // FP-FL-013: pagination; large lists are sliced; no synthetic events.
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageSlice = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const grouped = useMemo(() => {
    const days: [string, Transaction[]][] = [];
    if (sort.startsWith("amount"))
      return pageSlice.length ? [["", pageSlice] as [string, Transaction[]]] : [];
    for (const t of pageSlice) {
      const last = days.at(-1);
      if (last?.[0] === t.localDate) last[1].push(t);
      else days.push([t.localDate, [t]]);
    }
    return days;
  }, [pageSlice, sort]);

  function rowContext(t: Transaction) {
    const accountName = (id: string | undefined) =>
      id ? (accounts.find((a) => a.id === id)?.name ?? "Unavailable account") : undefined;
    const primary = [accountName(t.accountId), accountName(t.toAccountId)]
      .filter(Boolean)
      .join(" → ");
    return [
      sort.startsWith("amount") && t.localDate,
      primary,
      t.paidByPersonId && "Paid by someone else",
      t.upiApp,
      ...(t.additionalPaymentMethods ?? []).map((m) =>
        [accountName(m.accountId), m.upiApp, paymentMethodLabel(m.method), m.detail]
          .filter(Boolean)
          .join(" / "),
      ),
      (categoryScope ?? categories.find((c) => c.id === t.categoryId))?.name,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const today = useMemo(() => toLocalDate((ctx?.now ?? Date.now)()), [ctx]);
  const previous = addMonths(today, -1);
  const presets = [
    ["Today", today, today],
    ["Last 7 days", addDays(today, -6), today],
    ["This month", startOfMonth(today), endOfMonth(today)],
    ["Last month", startOfMonth(previous), endOfMonth(previous)],
  ] as const;
  const chip = `${inputClass} max-w-full !py-1.5`;
  const selectedRecord = selected ? transactions.find((t) => t.id === selected) : undefined;
  return (
    <section className="w-full space-y-5">
      {renderHeader ? (
        renderHeader(status === "ready" ? transactions : null)
      ) : (
        <PageHeader
          title={searchMode ? "Search transactions" : "Transactions"}
          context="Activity ledger"
        >
          <span className="text-sm text-muted-foreground">
            {status === "ready" ? `${filtered.length} records` : ""}
          </span>
        </PageHeader>
      )}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2" onChange={() => setPage(1)}>
          <div className="flex h-9 w-64 max-w-full items-center gap-2 rounded-md border bg-card pr-2 pl-3 text-muted-foreground has-[:focus-visible]:text-foreground">
            <Search size={16} />
            <input
              aria-label="Search transactions"
              className="min-w-0 flex-1 py-2 text-sm text-foreground focus:shadow-none focus:ring-0 focus:outline-none"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search notes, merchants or UPI"
            />
          </div>
          <FilterChip
            label="Type"
            value={typeFilter}
            options={[
              ["all", "All types"],
              ...(
                [
                  "income",
                  "expense",
                  "selfTransfer",
                  "refund",
                  "cashWithdrawal",
                  "interest",
                  "dividend",
                  "taxAndFee",
                  "adjustment",
                ] as const
              ).map((t) => [t, TYPE_LABEL[t]] as const),
            ]}
            onChange={(v) => {
              setTypeFilter(v);
              setPage(1);
            }}
          />
          <FilterChip
            label="Account"
            value={accountFilter}
            options={[["all", "All accounts"], ...accounts.map((a) => [a.id, a.name] as const)]}
            onChange={(v) => {
              setAccountFilter(v);
              setPage(1);
            }}
          />
          {!scopeId && (
            <FilterChip
              label="Category"
              value={categoryFilter}
              options={[
                ["all", "All categories"],
                ["uncategorized", "Uncategorized"],
                ...categories.map((c) => [c.id, c.name] as const),
              ]}
              onChange={(v) => {
                setCategoryFilter(v);
                setPage(1);
              }}
            />
          )}
          <ChipPopover
            label="Date range"
            selection={
              presets.find(([, a, b]) => a === from && b === to)?.[0] ??
              (from || to ? `${from || "Start"} – ${to || "End"}` : undefined)
            }
          >
            {(close) => (
              <div className="grid gap-2 p-2">
                <div className="flex flex-wrap gap-1">
                  {presets.map(([label, a, b]) => (
                    <Button
                      type="button"
                      key={label}
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setFrom(a);
                        setTo(b);
                        close();
                        setPage(1);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <label className="grid gap-1 text-xs">
                  From
                  <input
                    type="date"
                    className={chip}
                    value={from}
                    max={to || undefined}
                    onChange={(e) => setFrom(e.target.value)}
                    aria-label="From"
                  />
                </label>
                <label className="grid gap-1 text-xs">
                  To
                  <input
                    type="date"
                    className={chip}
                    value={to}
                    min={from || undefined}
                    onChange={(e) => setTo(e.target.value)}
                    aria-label="To"
                  />
                </label>
              </div>
            )}
          </ChipPopover>
          <FilterChip
            label="Sort by"
            value={sort}
            options={[
              ["date-desc", "Newest"],
              ["date-asc", "Oldest"],
              ["amount-desc", "Amount high"],
              ["amount-asc", "Amount low"],
            ]}
            onChange={(v) => {
              setSort(v);
              setPage(1);
            }}
          />
          {merchantFilter && (
            <Button size="sm" variant="outline" onClick={() => setMerchantFilter("")}>
              {merchantFilter} ×
            </Button>
          )}
        </div>
        {(query || filterCount > 0) && (
          <button onClick={reset} className="text-sm text-primary underline">
            Clear search and filters
          </button>
        )}
      </div>
      {status === "loading" && <DataState message="Loading transactions…" />}
      {status === "error" && (
        <DataState error message="Transactions could not be loaded.">
          <Button onClick={() => setRefresh((v) => v + 1)}>Try again</Button>
        </DataState>
      )}
      {status === "ready" && !filtered.length && (
        <DataState
          message={
            transactions.length
              ? "No transactions match these filters."
              : scopeId
                ? "No transactions in this category."
                : "Your ledger starts with your first transaction."
          }
        >
          {(transactions.length > 0 || !scopeId) && (
            <Button onClick={transactions.length ? reset : openEntry}>
              {transactions.length ? "Clear filters" : "Add transaction"}
            </Button>
          )}
        </DataState>
      )}
      <div className="divide-y rounded-lg border bg-card px-4 empty:hidden sm:px-6">
        {grouped.length > 0 && (
          <div className={`${transactionRowGridClass} hidden border-b px-2 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:grid`} aria-hidden="true">
            <span /><span>Name</span><span>Category</span><span>Type</span><span>Account</span><span>Payment</span><span className="text-right">Amount</span>
          </div>
        )}
        {grouped.map(([date, txs], index) => (
          <section key={`${index}-${date}`} className="py-3">
            {date && (
              <h2 className="py-1 text-xs font-semibold text-muted-foreground">
                {new Intl.DateTimeFormat("en-IN", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                  timeZone: "UTC",
                }).format(new Date(`${date}T00:00:00Z`))}
              </h2>
            )}
            <ul className="divide-y">
              {txs.map((t) => {
                const account = accounts.find((a) => a.id === t.accountId);
                const category = categoryScope ?? categories.find((c) => c.id === t.categoryId);
                return (
                  <li key={t.id}>
                    <TransactionRow
                      categoryIcon={
                        category && (
                          <CategoryIcon name={category.icon} colorIndex={category.colorIndex} />
                        )
                      }
                      categoryName={category?.name}
                      accountIcon={
                        account ? (
                          <PaymentIdentity name={account.name} image={account.logoImage} />
                        ) : undefined
                      }
                      accountName={account?.name}
                      transaction={t}
                      amount={effectiveAmount(t)}
                      onOpen={() => setSelected(t.id)}
                      context={rowContext(t)}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      {selected && (
        <ContextPanel side title="Transaction details" onClose={() => setSelected(null)}>
          <TransactionInspector
            id={selected}
            context={selectedRecord ? rowContext(selectedRecord) : ""}
            onDone={() => {
              setSelected(null);
              setRefresh((v) => v + 1);
            }}
          />
        </ContextPanel>
      )}
      {filtered.length > PAGE_SIZE ? (
        <div className="flex items-center justify-between text-sm">
          <Button
            variant="outline"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </Button>
          <span>
            Page {safePage} / {totalPages} · {filtered.length} total
          </span>
          <Button
            variant="outline"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Next
          </Button>
        </div>
      ) : null}
    </section>
  );
}
