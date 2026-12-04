"use client";

import { PaymentIdentity } from "../ui/payment-identity";
import { CategoryIcon } from "../master-data/category-icon";
import { settingsRepository } from "@/data/repositories/settings";
import { addDays, addMonths, startOfMonth, endOfMonth, toLocalDate } from "@/domain/dates";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Account, Category, Transaction, TransactionType } from "@/domain/models/entities";
import { effectiveAmount } from "@/domain/models/enums";
import { Search } from "lucide-react";
import { controlClass as inputClass, PageHeader, DataState } from "@/components/ui/finance";
import { ContextPanel } from "@/components/ui/context-panel";
import { TransactionInspector } from "./transaction-detail";
import { TransactionRow } from "./transaction-row";
import { TYPE_LABEL } from "./type-label";
import { useTransactionWorkspace } from "./transaction-workspace";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { transactionsRepository } from "@/data/repositories/transactions";
import { useRepoContext } from "@/state/use-repo-context";

export function FlowScreen({ searchMode = false }: { searchMode?: boolean }) {
  const ctx = useRepoContext();
  const searchParams = useSearchParams();
  const initialDate = searchParams.get("date");
  const initialCategory = searchParams.get("categoryId") ?? searchParams.get("category");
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
  const [sort, setSort] = useState<"date-desc" | "date-asc" | "amount-desc" | "amount-asc">(
    "date-desc",
  );
  const [from, setFrom] = useState(() => searchParams.get("from") ?? initialDate ?? "");
  const [to, setTo] = useState(() => searchParams.get("to") ?? initialDate ?? "");
  const [page, setPage] = useState(1);
  const { revision, openEntry } = useTransactionWorkspace();
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [logos, setLogos] = useState<Record<string, string>>({});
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
      const [txs, a, c, settings] = await Promise.all([
        transactionsRepository(ctx!).list(),
        accountsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
        settingsRepository(ctx!).get(),
      ]);
      if (cancelled) return;
      setTransactions(txs);
      setAccounts(a);
      setCategories(c);
      setLogos(settings.upiLogos ?? {});
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, revision, refresh]);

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
      t.paymentMethodsRaw || t.paymentMethod,
      ...(t.additionalPaymentMethods ?? []).map((m) =>
        [accountName(m.accountId), m.upiApp, m.method, m.detail].filter(Boolean).join(" / "),
      ),
      categories.find((c) => c.id === t.categoryId)?.name,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const today = toLocalDate(ctx?.now() ?? Date.now());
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
    <section className="max-w-5xl space-y-5">
      <PageHeader
        title={searchMode ? "Search transactions" : "Transactions"}
        context="Activity ledger"
      >
        <span className="text-sm text-muted-foreground">
          {status === "ready" ? `${filtered.length} records` : ""}
        </span>
      </PageHeader>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2" onChange={() => setPage(1)}>
          <label className="flex min-w-44 flex-1 items-center gap-2 rounded-md border bg-card px-3">
            <Search size={16} className="text-muted-foreground" />
            <input
              aria-label="Search transactions"
              className="min-w-0 flex-1 py-2 text-sm"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search notes, merchants or UPI"
            />
          </label>
          <select
            aria-label="Type"
            className={chip}
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as TransactionType | "all")}
          >
            <option value="all">All types</option>
            {(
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
            ).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
          <select
            aria-label="Account"
            className={chip}
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
          >
            <option value="all">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Category"
            className={chip}
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="all">All categories</option>
            <option value="uncategorized">Uncategorized</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <details className="relative">
            <summary className={`${chip} cursor-pointer`}>
              {presets.find(([, a, b]) => a === from && b === to)?.[0] ??
                (from || to ? `${from || "Start"} – ${to || "End"}` : "Date of transaction")}
            </summary>
            <div className="absolute right-0 z-10 mt-1 grid w-56 gap-2 rounded-md border bg-card p-3 shadow-sm">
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
                      setPage(1);
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <input
                type="date"
                className={chip}
                value={from}
                max={to || undefined}
                onChange={(e) => setFrom(e.target.value)}
                aria-label="From"
              />
              <input
                type="date"
                className={chip}
                value={to}
                min={from || undefined}
                onChange={(e) => setTo(e.target.value)}
                aria-label="To"
              />
            </div>
          </details>
          <select
            aria-label="Sort"
            className={chip}
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
          >
            <option value="date-desc">Newest</option>
            <option value="date-asc">Oldest</option>
            <option value="amount-desc">Amount high</option>
            <option value="amount-asc">Amount low</option>
          </select>
          {merchantFilter && (
            <Button size="sm" variant="outline" onClick={() => setMerchantFilter("")}>
              {merchantFilter} ×
            </Button>
          )}
        </div>
        {!searchMode && (
          <Link className="text-xs text-muted-foreground underline" href="/flow/search/">
            Full-page search
          </Link>
        )}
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
              : "Your ledger starts with your first transaction."
          }
        >
          <Button onClick={transactions.length ? reset : openEntry}>
            {transactions.length ? "Clear filters" : "Add transaction"}
          </Button>
        </DataState>
      )}
      <div className="divide-y rounded-lg border bg-card px-4 empty:hidden sm:px-6">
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
                const category = categories.find((c) => c.id === t.categoryId);
                return (
                  <li key={t.id}>
                    <TransactionRow
                      categoryIcon={
                        category && (
                          <CategoryIcon name={category.icon} colorIndex={category.colorIndex} />
                        )
                      }
                      paymentIcon={
                        <>
                          {t.upiApp && <PaymentIdentity name={t.upiApp} image={logos[t.upiApp]} />}{" "}
                          {account && (
                            <PaymentIdentity name={account.name} image={account.logoImage} />
                          )}
                        </>
                      }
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
