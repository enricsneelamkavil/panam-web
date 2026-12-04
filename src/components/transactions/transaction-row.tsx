import Link from "next/link";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  Undo2,
  SlidersHorizontal,
} from "lucide-react";
import type { Transaction } from "@/domain/models/entities";
import { isIncomeLike, isTransferLike, isExpenseLike } from "@/domain/models/enums";
import { formatPaise } from "@/domain/money";
import { TYPE_LABEL } from "./type-label";
export function TransactionRow({
  transaction: t,
  context,
  amount,
  hidden,
  onOpen,
}: {
  transaction: Transaction;
  context: string;
  amount: number;
  hidden?: boolean;
  onOpen?: () => void;
}) {
  const incoming = isIncomeLike(t.type);
  const Icon =
    t.type === "refund"
      ? Undo2
      : incoming
        ? ArrowDownLeft
        : isTransferLike(t.type)
          ? ArrowLeftRight
          : isExpenseLike(t.type)
            ? ArrowUpRight
            : SlidersHorizontal;
  const sign = incoming ? "+" : isExpenseLike(t.type) ? "−" : "";
  return (
    <Link
      href={`/flow/detail/?id=${encodeURIComponent(t.id)}`}
      onClick={(e) => {
        if (onOpen && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          onOpen();
        }
      }}
      className="flex min-w-0 items-center gap-3 py-3 hover:bg-muted/60 sm:px-2"
    >
      <span
        className={`grid size-9 shrink-0 place-items-center rounded-md ${incoming ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground"}`}
      >
        <Icon size={17} />
      </span>
      <span className="min-w-0 flex-1">
        <span
          className="block text-sm font-medium break-words"
          title={t.merchantName || t.note || TYPE_LABEL[t.type]}
        >
          {t.merchantName || t.note || TYPE_LABEL[t.type]}
        </span>
        <span className="block text-xs break-words text-muted-foreground">
          {[TYPE_LABEL[t.type], context].filter(Boolean).join(" · ")}
        </span>
      </span>
      <span
        className={`money max-w-full shrink-0 text-right text-sm font-semibold whitespace-nowrap ${incoming ? "text-primary" : ""}`}
      >
        {hidden ? "••••" : sign + formatPaise(amount)}
      </span>
    </Link>
  );
}
