"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Account, Category, Transaction, TransactionType } from "@/domain/models/entities";
import { effectiveAmount } from "@/domain/models/enums";
import { formatPaise } from "@/domain/money";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { transactionsRepository } from "@/data/repositories/transactions";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = "rounded-md border bg-background px-3 py-2 text-sm";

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
  const [query, setQuery] = useState(() => searchParams.get("query") ?? searchParams.get("q") ?? "");
  const [typeFilter, setTypeFilter] = useState<TransactionType | "all">(() => initialType ? (initialType as TransactionType) : "all");
  const [accountFilter, setAccountFilter] = useState(() => searchParams.get("accountId") ?? "all");
  const [categoryFilter, setCategoryFilter] = useState(() => initialCategory === "uncategorized" ? "all" : initialCategory ?? "all");
  const [merchantFilter, setMerchantFilter] = useState(() => searchParams.get("merchantName") ?? searchParams.get("merchant") ?? "");
  const [sort, setSort] = useState<"date-desc" | "date-asc" | "amount-desc" | "amount-asc">("date-desc");
  const [from, setFrom] = useState(() => searchParams.get("from") ?? initialDate ?? "");
  const [to, setTo] = useState(() => searchParams.get("to") ?? initialDate ?? "");
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 200;

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const [txs, a, c] = await Promise.all([transactionsRepository(ctx!).list(), accountsRepository(ctx!).list(), categoriesRepository(ctx!).list()]);
      if (cancelled) return;
      setTransactions(txs); setAccounts(a); setCategories(c); setStatus("ready");
    }
    void run().catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, [ctx]);

  const filtered = useMemo(() => {
    let list = transactions;
    const q = query.trim().toLowerCase();
    if (q) list = list.filter((t) => `${t.note} ${t.merchantName ?? ""} ${t.upiApp ?? ""}`.toLowerCase().includes(q));
    if (typeFilter !== "all") list = list.filter((t) => t.type === typeFilter);
    if (accountFilter !== "all") list = list.filter((t) => t.accountId === accountFilter || t.toAccountId === accountFilter);
    if (categoryFilter !== "all") list = list.filter((t) => t.categoryId === categoryFilter);
    if (merchantFilter.trim()) list = list.filter((t) => (t.merchantName?.trim() ?? "") === merchantFilter.trim());
    if (from) list = list.filter((t) => t.localDate >= from);
    if (to) list = list.filter((t) => t.localDate <= to);
    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sort === "date-asc") return a.localDate.localeCompare(b.localDate) || a.occurredAt - b.occurredAt;
      if (sort === "amount-desc") return effectiveAmount(b) - effectiveAmount(a);
      if (sort === "amount-asc") return effectiveAmount(a) - effectiveAmount(b);
      return b.localDate.localeCompare(a.localDate) || b.occurredAt - a.occurredAt;
    });
    return sorted;
  }, [transactions, query, typeFilter, accountFilter, categoryFilter, merchantFilter, from, to, sort]);

  // FP-FL-013: pagination; large lists are sliced; no synthetic events.
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageSlice = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const grouped = useMemo(() => {
    const map = new Map<string, Transaction[]>();
    for (const t of pageSlice) map.set(t.localDate, [...(map.get(t.localDate) ?? []), t]);
    return [...map.entries()];
  }, [pageSlice]);

  return (
    <section className="mx-auto w-full max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{searchMode ? "Search" : "Flow"}</h1>
        <Button asChild><Link href="/flow/new/">Add transaction</Link></Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <input className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search notes, merchants, UPI" />
        <select className={inputClass} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as TransactionType | "all")}>
          <option value="all">All types</option>
          {(["income","expense","selfTransfer","refund","cashWithdrawal","interest","dividend","taxAndFee","adjustment"] as const).map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select className={inputClass} value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}>
          <option value="all">All accounts</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <select className={inputClass} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="all">All categories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input className={inputClass} value={merchantFilter} onChange={(e) => setMerchantFilter(e.target.value)} placeholder="Merchant" />
        <input type="date" className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
        <input type="date" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        <select className={inputClass} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          <option value="date-desc">Newest</option>
          <option value="date-asc">Oldest</option>
          <option value="amount-desc">Amount high</option>
          <option value="amount-asc">Amount low</option>
        </select>
        {searchMode ? null : <Button asChild variant="outline"><Link href="/flow/search/">Search</Link></Button>}
      </div>

      {status === "loading" ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {status === "error" ? <p role="alert" className="text-sm text-destructive">Transactions could not be loaded.</p> : null}
      {status === "ready" && transactions.length === 0 ? <p className="text-sm text-muted-foreground">No transactions yet. Add a transaction.</p> : null}
      {status === "ready" && transactions.length > 0 && filtered.length === 0 ? <p className="text-sm text-muted-foreground">No transactions match these filters.</p> : null}

      <div className="space-y-4">
        {grouped.map(([date, txs]) => (
          <section key={date} aria-label={date}>
            <h2 className="mb-1 text-sm font-semibold text-muted-foreground">{date}</h2>
            <ul className="space-y-2">
              {txs.map((t) => (
                <li key={t.id}>
                  <Link href={`/flow/detail/?id=${encodeURIComponent(t.id)}`} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-3 hover:bg-accent">
                    <span className="min-w-0"><span className="block truncate font-medium">{t.note || t.type}</span><span className="block text-xs text-muted-foreground">{t.type}{t.merchantName ? ` · ${t.merchantName}` : ""}</span></span>
                    <span className="shrink-0 tabular-nums">{formatPaise(effectiveAmount(t))}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {filtered.length > PAGE_SIZE ? (
        <div className="flex items-center justify-between text-sm">
          <Button variant="outline" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
          <span>Page {safePage} / {totalPages} · {filtered.length} total</span>
          <Button variant="outline" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</Button>
        </div>
      ) : null}
    </section>
  );
}
