import type { Transaction, UUID } from "../models/entities";
import { effectiveAmount, isExcludedFromFlow, isExpenseLike, isIncomeLike } from "../models/enums";

export type MerchantTotal = {
  readonly name: string;
  readonly transactionCount: number;
  readonly spendMinor: number;
  readonly incomeMinor: number;
  readonly netMinor: number;
};

function norm(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Merchants are derived from transactions; there is no separate merchant model. */
export function derivedMerchants(transactions: readonly Transaction[]): MerchantTotal[] {
  const map = new Map<string, { count: number; spend: number; income: number }>();
  for (const tx of transactions) {
    const name = norm(tx.merchantName);
    if (!name || isExcludedFromFlow(tx)) continue;
    const entry = map.get(name) ?? { count: 0, spend: 0, income: 0 };
    entry.count += 1;
    const amount = effectiveAmount(tx);
    if (isExpenseLike(tx.type)) {
      entry.spend += amount;
    } else if (tx.type === "refund") {
      // A refund reduces that merchant's spend; it is never merchant income.
      entry.spend -= amount;
    } else if (isIncomeLike(tx.type)) {
      entry.income += amount;
    }
    map.set(name, entry);
  }
  return [...map.entries()]
    .map(([name, v]) => ({
      name,
      transactionCount: v.count,
      spendMinor: v.spend,
      incomeMinor: v.income,
      netMinor: v.income - v.spend,
    }))
    .sort((a, b) => b.spendMinor - a.spendMinor || a.name.localeCompare(b.name));
}

export type UpiAppTotal = {
  readonly name: string;
  readonly transactionCount: number;
  readonly spendMinor: number;
};

/** UPI spend by app from `upiApp`; known apps are merged by the UI. */
export function derivedUpiApps(transactions: readonly Transaction[]): UpiAppTotal[] {
  const map = new Map<string, { count: number; spend: number }>();
  for (const tx of transactions) {
    const name = norm(tx.upiApp);
    if (!name || isExcludedFromFlow(tx)) continue;
    const entry = map.get(name) ?? { count: 0, spend: 0 };
    entry.count += 1;
    if (isExpenseLike(tx.type)) entry.spend += effectiveAmount(tx);
    map.set(name, entry);
  }
  return [...map.entries()]
    .map(([name, v]) => ({ name, transactionCount: v.count, spendMinor: v.spend }))
    .sort((a, b) => b.spendMinor - a.spendMinor || a.name.localeCompare(b.name));
}

export function knownListFromNewlines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function newlinesFromList(list: readonly string[]): string {
  return [...list]
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n");
}

export function renameMerchant(
  tx: Transaction,
  from: string,
  to: string,
): Partial<Transaction> | null {
  if (norm(tx.merchantName) !== from.trim()) return null;
  const next = to.trim();
  return next.length === 0 ? { merchantName: "" } : { merchantName: next };
}

export function clearMerchant(tx: Transaction, name: string): Partial<Transaction> | null {
  if (norm(tx.merchantName) !== name.trim()) return null;
  return { merchantName: "" };
}

export type { UUID };
