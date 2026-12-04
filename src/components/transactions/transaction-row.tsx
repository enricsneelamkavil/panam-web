import Link from "next/link";
import type { ReactNode } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  Undo2,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import type { Transaction } from "@/domain/models/entities";
import { isIncomeLike, isTransferLike, isExpenseLike } from "@/domain/models/enums";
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

export function TransactionRow({
  transaction: t,
  categoryIcon,
  paymentIcon,
  context,
  amount,
  hidden,
  onOpen,
}: {
  categoryIcon?: ReactNode;
  paymentIcon?: ReactNode;
  transaction: Transaction;
  context: string;
  amount: number;
  hidden?: boolean;
  onOpen?: () => void;
}) {
  const displayAmount = useDisplayAmount();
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
  const title = t.merchantName || t.note || TYPE_LABEL[t.type];

  return (
    <ActivityRow
      href={`/flow/detail/?id=${encodeURIComponent(t.id)}`}
      onOpen={onOpen}
      icon={Icon}
      iconNode={categoryIcon}
      paymentIcon={paymentIcon}
      iconClassName={
        incoming ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground"
      }
      title={title}
      context={[TYPE_LABEL[t.type], context].filter(Boolean).join(" · ")}
      amount={hidden ? "••••" : sign + displayAmount(amount)}
      amountClassName={incoming ? "text-primary" : ""}
    />
  );
}
