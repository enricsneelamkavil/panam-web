import Link from "next/link";
import type { ReactNode } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { Transaction } from "@/domain/models/entities";
import { isIncomeLike, isTransferLike, isExpenseLike } from "@/domain/models/enums";
import { paymentMethodLabel } from "@/domain/services/payment-method";
import { useDisplayAmount } from "../ui/use-display-amount";
import { TYPE_LABEL } from "./type-label";

const activityRowClass = "flex min-w-0 items-center gap-3 py-3 hover:bg-muted/60 sm:px-2";

export function ActivityRow({
  href,
  onOpen,
  icon: Icon,
  iconNode,
  iconClassName = "bg-muted text-muted-foreground",
  title,
  context,
  amount,
  paymentIcon,
  amountClassName = "",
}: {
  href?: string;
  onOpen?: (() => void) | undefined;
  icon?: LucideIcon;
  iconNode?: ReactNode;
  iconClassName?: string;
  title: string;
  context: ReactNode;
  amount: ReactNode;
  paymentIcon?: ReactNode;
  amountClassName?: string;
}) {
  const content = (
    <>
      <span className={`grid size-9 shrink-0 place-items-center rounded-md ${iconClassName}`}>
        {iconNode ?? (Icon ? <Icon size={17} /> : null)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium break-words" title={title}>
          {title}
        </span>
        <span className="block text-xs break-words text-muted-foreground">{context}</span>
      </span>
      {paymentIcon}
      <span
        className={`money max-w-full shrink-0 text-right text-sm font-semibold whitespace-nowrap sm:min-w-24 ${amountClassName}`}
      >
        {amount}
      </span>
    </>
  );

  if (!href) return <div className={activityRowClass}>{content}</div>;

  return (
    <Link
      href={href}
      onClick={(e) => {
        if (onOpen && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={activityRowClass}
    >
      {content}
    </Link>
  );
}

/** Shared table-like grid template for header + rows (7 desktop columns). */
export const transactionRowGridClass =
  "grid min-w-0 items-center gap-3 sm:grid-cols-[2rem_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(6rem,0.8fr)]";

export type TransactionDirection = "debit" | "credit" | "transfer" | "adjustment";

/**
 * Existing transaction direction semantics — NOT inferred from a positive stored
 * amount. Uses `isIncomeLike` / `isExpenseLike` / `isTransferLike`; refunds are
 * credit-like, transfers + cash withdrawals are transfers, adjustments are kept
 * distinct. No financial calculation is changed.
 */
export function transactionDirection(t: Transaction): TransactionDirection {
  if (isTransferLike(t.type)) return "transfer";
  if (t.type === "adjustment") return "adjustment";
  if (isIncomeLike(t.type)) return "credit";
  if (isExpenseLike(t.type)) return "debit";
  return "adjustment";
}

const DIRECTION_META: Record<
  TransactionDirection,
  { icon: LucideIcon; label: string; color: string }
> = {
  // Debit: money out -> outward arrow, red. Credit: money in -> inward arrow, green.
  debit: { icon: ArrowUpRight, label: "Debit", color: "text-destructive" },
  credit: { icon: ArrowDownLeft, label: "Credit", color: "text-primary" },
  transfer: { icon: ArrowLeftRight, label: "Transfer", color: "text-muted-foreground" },
  adjustment: { icon: SlidersHorizontal, label: "Adjustment", color: "text-muted-foreground" },
};

export function paymentMethodText(t: Transaction): string {
  if (t.paymentMethod) return paymentMethodLabel(t.paymentMethod);
  if (t.paymentMethodsRaw) return t.paymentMethodsRaw;
  return "";
}

export function TransactionRow({
  transaction: t,
  categoryIcon,
  categoryName,
  accountIcon,
  accountName,
  paymentIcon,
  context,
  amount,
  hidden,
  onOpen,
}: {
  categoryIcon?: ReactNode;
  /** Category name; falls back to type label. */
  categoryName?: string | undefined;
  /** Account artwork + icon (retained). */
  accountIcon?: ReactNode;
  /** Account name shown in the account column. */
  accountName?: string | undefined;
  paymentIcon?: ReactNode;
  transaction: Transaction;
  context?: string;
  /** Retained for callers; information is shown in columns. */
  amount: number;
  hidden?: boolean;
  onOpen?: () => void;
}) {
  const displayAmount = useDisplayAmount();
  const direction = transactionDirection(t);
  const meta = DIRECTION_META[direction];
  const DirectionIcon = meta.icon;
  // Preserve existing amount formatting + sign exactly; no financial change.
  const incoming = isIncomeLike(t.type);
  const sign = incoming ? "+" : isExpenseLike(t.type) ? "−" : "";
  const title = t.merchantName || t.note || TYPE_LABEL[t.type];
  const amountText = hidden ? "••••" : sign + displayAmount(amount);
  const amountColor =
    direction === "debit" ? "text-destructive" : direction === "credit" ? "text-primary" : "";
  void context;
  const method = paymentMethodText(t);
  const expenseType = TYPE_LABEL[t.type] ?? "—";
  const href = `/flow/detail/?id=${encodeURIComponent(t.id)}`;

  return (
    <Link
      href={href}
      onClick={(e) => {
        if (onOpen && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={cn(transactionRowGridClass, "group py-2.5 hover:bg-muted/60 sm:px-2")}
    >
      {/* 1. Direction */}
      <span aria-label={meta.label} title={meta.label} className={`grid size-8 shrink-0 place-items-center rounded-md bg-muted ${meta.color}`}>
        <DirectionIcon size={16} aria-hidden="true" />
      </span>
      {/* 2. Transaction name */}
      <span className="min-w-0 truncate text-sm font-medium" title={title}>{title}</span>
      {/* 3. Category */}
      <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
        {categoryIcon ? <span className="shrink-0">{categoryIcon}</span> : null}
        <span className="truncate">{categoryName || "—"}</span>
      </span>
      {/* 4. Expense type */}
      <span className="min-w-0 truncate text-xs text-muted-foreground">{expenseType}</span>
      {/* 5. Account icon + name */}
      <span className="flex min-w-0 items-center gap-1.5">
        {accountIcon ?? paymentIcon ?? null}
        <span className="truncate text-xs text-muted-foreground">{accountName ?? ""}</span>
      </span>
      {/* 6. Payment method */}
      <span className="truncate text-xs text-muted-foreground">{method}</span>
      {/* 7. Amount */}
      <span className={`money text-right text-sm font-semibold tabular-nums whitespace-nowrap ${amountColor}`}>{amountText}</span>
    </Link>
  );
}
