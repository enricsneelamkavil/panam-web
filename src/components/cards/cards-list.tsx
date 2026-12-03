"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Account } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { accountsRepository } from "@/data/repositories/accounts";
import { creditCardDue } from "@/domain/services/aggregation";
import { useRepoContext } from "@/state/use-repo-context";

export function CardsList() {
  const ctx = useRepoContext(); const [cards, setCards] = useState<Account[]>([]); const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => { if (!ctx) return; let cancelled = false; accountsRepository(ctx).listByType("creditCard").then((c) => { if (!cancelled) { setCards(c); setStatus("ready"); } }).catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx]);
  return <section className="mx-auto w-full max-w-3xl space-y-4">
    <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">Credit cards</h1><Button asChild variant="outline"><Link href="/accounts/new/">Add credit card</Link></Button></div>
    {status === "loading" ? <p>Loading…</p> : null}{status === "error" ? <p role="alert">Cards could not be loaded.</p> : null}
    {status === "ready" && cards.length === 0 ? <p className="text-sm text-muted-foreground">No credit cards. Add a credit-card account.</p> : null}
    <p className="text-sm text-muted-foreground">Total card debt {formatPaise(creditCardDue(cards))}.</p>
    <ul className="space-y-2">{cards.map((c) => <li key={c.id} className="rounded border p-3"><Link className="font-medium underline" href={`/cards/detail/?id=${encodeURIComponent(c.id)}`}>{c.name}</Link><p className="text-sm text-muted-foreground">outstanding {formatPaise(c.balanceMinor)}{c.creditLimitMinor !== undefined ? ` · limit ${formatPaise(c.creditLimitMinor)}` : ""}</p></li>)}</ul>
  </section>;
}
