"use client";

import { TransactionSelect } from "./transaction-select";
import { Smartphone, CreditCard, Landmark, Wallet, Banknote, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useId,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from "react";

import { Button } from "@/components/ui/button";
import type {
  Account,
  Category,
  Draft,
  PaymentMethod,
  Transaction,
  TransactionType,
  UUID,
} from "@/domain/models/entities";
import { isExpenseLike, isExcludedFromFlow, isTransferLike } from "@/domain/models/enums";
import { formatPaise, parseRupees, type Paise } from "@/domain/money";
import { toLocalDate, startOfLocalDayInstant } from "@/domain/dates";
import { matchRefund } from "@/domain/import/refundMatcher";
import { buildSplitPlan, splitEqually } from "@/domain/services/split";
import { PAYMENT_METHOD_LABEL, compatibleAccounts } from "@/domain/services/payment-method";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { transactionsRepository } from "@/data/repositories/transactions";
import { splitAllocationsRepository } from "@/data/repositories/lending";
import { peopleRepository } from "@/data/repositories/people";
import { runUnitOfWork, type UnitOfWork } from "@/data/repositories/unit-of-work";
import { knownListFromNewlines } from "@/domain/services/master-data";
import { settingsRepository } from "@/data/repositories/settings";
import { toAppError } from "@/lib/result";
import { useRepoContext } from "@/state/use-repo-context";
import { PaymentIdentity } from "../ui/payment-identity";
import { CategoryIcon } from "@/components/master-data/category-icon";

import { TYPE_LABEL } from "./type-label";
import { controlClass } from "@/components/ui/finance";
const TYPES: readonly TransactionType[] = [
  "expense",
  "income",
  "selfTransfer",
  "refund",
  "cashWithdrawal",
  "interest",
  "dividend",
  "taxAndFee",
  "adjustment",
];

type SplitMode = "none" | "equal" | "amount";
type SplitRow = { personId: string; name: string; amount: string; locked: boolean };

const methodIcons = {
  upi: Smartphone,
  card: CreditCard,
  netBanking: Landmark,
  wallet: Wallet,
  cash: Banknote,
};
const inputClass = `${controlClass} w-full`;

export function TransactionForm({
  mode,
  transaction,
  onSaved,
  onCancel,
  backHref = "/flow/",
}: {
  mode: "create" | "edit";
  transaction?: Transaction;
  backHref?: string;
  onSaved?: () => void;
  onCancel?: () => void;
}) {
  const ctx = useRepoContext();
  const router = useRouter();
  const prefix = useId();

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [logos, setLogos] = useState<Record<string, string>>({});
  const [knownUPIApps, setKnownUPIApps] = useState<string[]>([]);

  const [type, setType] = useState<TransactionType>(transaction?.type ?? "expense");
  const [amount, setAmount] = useState(() =>
    transaction && (mode === "edit" || transaction.amountMinor !== 0)
      ? (transaction.amountMinor / 100).toString()
      : "",
  );
  const [localDate, setLocalDate] = useState(
    () => transaction?.localDate || toLocalDate(Date.now()),
  );
  const [note, setNote] = useState(transaction?.note ?? "");
  const [accountId, setAccountId] = useState(transaction?.accountId ?? "");
  const [toAccountId, setToAccountId] = useState(transaction?.toAccountId ?? "");
  const [categoryId, setCategoryId] = useState(transaction?.categoryId ?? "");
  const [merchantName, setMerchantName] = useState(transaction?.merchantName ?? "");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | "">(
    transaction?.paymentMethod ?? "",
  );
  const [upiApp, setUpiApp] = useState(transaction?.upiApp ?? "");
  const [refundedTransactionId, setRefundedTransactionId] = useState(
    transaction?.refundedTransactionId ?? "",
  );
  const [paidByPersonId, setPaidByPersonId] = useState(transaction?.paidByPersonId ?? "");
  const [paidByName, setPaidByName] = useState("");
  const [someoneElsePaid, setSomeoneElsePaid] = useState(Boolean(transaction?.paidByPersonId));
  // preserve multi-method + raw fields on edit; no silent discard
  const [paymentMethodsRaw, setPaymentMethodsRaw] = useState(transaction?.paymentMethodsRaw ?? "");
  const [additionalPaymentMethods] = useState(transaction?.additionalPaymentMethods ?? []);
  const [isLendingRepayment] = useState(transaction?.isLendingRepayment ?? false);
  const [isCardPaymentSettlement] = useState(transaction?.isCardPaymentSettlement ?? false);

  const [splitMode, setSplitMode] = useState<SplitMode>(transaction?.isSplit ? "amount" : "none");
  const [myPortion, setMyPortion] = useState(() =>
    transaction?.myPortionMinor !== undefined ? (transaction.myPortionMinor / 100).toString() : "",
  );
  const [splitRows, setSplitRows] = useState<SplitRow[]>([
    { personId: "", name: "", amount: "", locked: false },
  ]);

  const [error, setError] = useState<string | null>(null);
  const [optionsReady, setOptionsReady] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function load() {
      const repoAccounts = accountsRepository(ctx!);
      const [a, c, allTx, p, s, allocations] = await Promise.all([
        repoAccounts.list(),
        categoriesRepository(ctx!).list(),
        transactionsRepository(ctx!).list(),
        peopleRepository(ctx!).list(),
        settingsRepository(ctx!).get(),
        transaction?.isSplit
          ? splitAllocationsRepository(ctx!).listByTransaction(transaction.id)
          : Promise.resolve([]),
      ]);
      if (cancelled) return;
      if (allocations.length)
        setSplitRows(
          allocations.map((row) => ({
            personId: row.personId ?? "",
            name: "",
            amount: String(row.amountMinor / 100),
            locked: false,
          })),
        );
      setOptionsReady(true);
      setAccounts(a);
      setCategories(c);
      setTransactions(allTx.filter((x) => x.id !== transaction?.id));
      setPeople(p.map((x) => ({ id: x.id, name: x.name })));
      setLogos(s.upiLogos ?? {});
      setKnownUPIApps(knownListFromNewlines(s.knownUPIApps));
    }
    void load().catch(() => {
      if (!cancelled)
        setError("Could not load transaction fields. Close and reopen this form to try again.");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, transaction?.id, transaction?.isSplit]);

  const isTransfer = isTransferLike(type);
  const isAdjustment = type === "adjustment";
  const isRefund = type === "refund";
  const requiresCategory = !isTransfer && !isAdjustment;
  const [methodChanged, setMethodChanged] = useState(false);
  const availableAccounts = useMemo(() => {
    const list = someoneElsePaid ? [] : accounts;
    if (!paymentMethod || isTransfer || isAdjustment) return list;
    return list.filter(
      (a) =>
        compatibleAccounts(paymentMethod, [a]).length ||
        (!methodChanged && mode === "edit" && a.id === transaction?.accountId),
    );
  }, [
    accounts,
    paymentMethod,
    someoneElsePaid,
    isTransfer,
    isAdjustment,
    methodChanged,
    mode,
    transaction?.accountId,
  ]);

  const accountIcons = Object.fromEntries(
    accounts.map((a) => [a.id, <PaymentIdentity key={a.id} name={a.name} image={a.logoImage} />]),
  );
  const categoryIcons = Object.fromEntries(
    categories.map((c) => [
      c.id,
      <CategoryIcon key={c.id} name={c.icon} colorIndex={c.colorIndex} />,
    ]),
  );
  function changeMethod(next: PaymentMethod | "") {
    setPaymentMethod(next);
    setMethodChanged(true);
    const account = accounts.find((a) => a.id === accountId);
    if (account && next && !compatibleAccounts(next, [account]).length) setAccountId("");
    if (next !== "upi") setUpiApp("");
  }

  const claimed = useMemo(
    () => new Set(transactions.map((t) => t.refundedTransactionId).filter(Boolean) as string[]),
    [transactions],
  );
  const refundCandidates = useMemo(
    () =>
      transactions.filter(
        (t) => isExpenseLike(t.type) && !isExcludedFromFlow(t) && !claimed.has(t.id),
      ),
    [transactions, claimed, refundedTransactionId],
  );

  async function findOriginal() {
    const parsedAmount = parseRupees(amount, { allowZero: false });
    if (!parsedAmount.ok) return;
    const { matchRefund: match } = await import("@/domain/import/refundMatcher");
    const result = match(
      {
        amountMinor: parsedAmount.value,
        type: "income",
        localDate,
        ...(merchantName ? { merchantName } : {}),
        ...(note ? { note } : {}),
      },
      transactions,
    );
    if (result.matched) {
      setType("refund");
      setRefundedTransactionId(result.matched.id);
      if (result.candidate.categoryId && !categoryId) setCategoryId(result.candidate.categoryId);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!ctx) {
      setError("Local storage is not ready. Try again.");
      return;
    }

    const parsed = parseRupees(amount === "" ? "" : amount, { allowZero: isAdjustment });
    if (!parsed.ok) {
      setError(parsed.error.message);
      return;
    }
    let amountMinor: Paise = parsed.value;
    if (isAdjustment) {
      // signed adjustment; re-apply sign from input (parseRupees handles '-')
      amountMinor = parsed.value;
    }
    if (!isAdjustment && amountMinor <= 0) {
      setError("Enter an amount greater than zero.");
      return;
    }

    if (!localDate || !/^\d{4}-\d{2}-\d{2}$/.test(localDate)) {
      setError("Enter a valid date.");
      return;
    }
    if (isAdjustment && note.trim().length === 0) {
      setError("Adjustments require a note.");
      return;
    }

    const usePaidBy = !isTransfer && !isAdjustment && someoneElsePaid;
    if (
      !usePaidBy &&
      !isTransfer &&
      !isAdjustment &&
      accountId &&
      !availableAccounts.some((a) => a.id === accountId)
    ) {
      setError("Select an account that supports this payment method.");
      return;
    }
    if (!isTransfer && !isAdjustment && !someoneElsePaid && accountId.trim().length === 0) {
      setError("Select an account.");
      return;
    }
    if (requiresCategory && categoryId.trim().length === 0) {
      setError("Select a category.");
      return;
    }
    if (isTransfer) {
      if (accountId.trim().length === 0 || toAccountId.trim().length === 0) {
        setError("Transfers require two distinct accounts.");
        return;
      }
      if (accountId === toAccountId) {
        setError("Transfer destination must differ from the source account.");
        return;
      }
    }
    if (isRefund && refundedTransactionId) {
      if (refundedTransactionId === transaction?.id) {
        setError("A refund cannot reference itself.");
        return;
      }
      if (claimed.has(refundedTransactionId)) {
        setError("This original transaction is already claimed by another refund.");
        return;
      }
    }

    // split validation
    let myPortionMinor: Paise | undefined;
    const shares: { personId: UUID; amountMinor: Paise }[] = [];
    if (type === "expense" && splitMode !== "none") {
      // split participants require person ids; create people inline
      // (people are persisted; no Lending module screens are added here)
      // resolve/create people first inside UoW below
      if (splitMode === "equal") {
        myPortionMinor = undefined; // computed below
      } else {
        const pMy = parseRupees(myPortion === "" ? "0" : myPortion, { allowZero: true });
        if (!pMy.ok) {
          setError(pMy.error.message);
          return;
        }
        myPortionMinor = pMy.value;
        for (const row of splitRows) {
          if (!row.name.trim() && !row.personId) continue;
          const p = parseRupees(row.amount === "" ? "0" : row.amount, { allowZero: true });
          if (!p.ok) {
            setError(p.error.message);
            return;
          }
          shares.push({ personId: row.personId || row.name.trim(), amountMinor: p.value });
        }
      }
    }

    setSaving(true);
    try {
      await runUnitOfWork(ctx, async (uow) => {
        // Someone else paid: no account move; create borrowed lending.
        const effectiveAccountId = usePaidBy ? undefined : accountId || undefined;

        // resolve/create people for split + paidBy
        const personCache = new Map(people.map((p) => [p.id, p.name]));
        async function resolvePerson(ref: string, name?: string): Promise<UUID> {
          if (ref && (await uow.people.get(ref))) return ref;
          const existing = [...personCache.entries()].find(
            ([, n]) => n.toLowerCase() === (name ?? ref).toLowerCase(),
          );
          if (existing) return existing[0];
          const created = await uow.people.create({ name: (name ?? ref).trim() || "Person" });
          personCache.set(created.id, created.name);
          return created.id;
        }

        let paidPersonId = paidByPersonId || undefined;
        if (usePaidBy) {
          paidPersonId = paidByPersonId || (await resolvePerson("", paidByName.trim() || "Person"));
        }

        // split participants
        let splitParticipantIds: UUID[] = [];
        if (type === "expense" && splitMode !== "none") {
          const activeRows = splitRows.filter((r) => r.personId || r.name.trim());
          if (activeRows.length === 0)
            throw new Error("Split mode requires at least one participant.");
          splitParticipantIds = await Promise.all(
            activeRows.map((r) => resolvePerson(r.personId, r.name)),
          );
        }

        const draftBase = {
          amountMinor,
          occurredAt: startOfLocalDayInstant(localDate),
          localDate,
          note: note.trim(),
          type,
          accountId: effectiveAccountId,
          toAccountId: isTransfer ? toAccountId || undefined : undefined,
          categoryId: requiresCategory ? categoryId : undefined,
          merchantName: merchantName.trim() === "" ? undefined : merchantName.trim(),
          paymentMethod: paymentMethod === "" ? undefined : paymentMethod,
          upiApp: upiApp.trim() === "" ? undefined : upiApp.trim(),
          paidByPersonId: paidPersonId,
          refundedTransactionId:
            isRefund && refundedTransactionId ? refundedTransactionId : undefined,
          paymentMethodsRaw: paymentMethodsRaw.trim() === "" ? undefined : paymentMethodsRaw,
          additionalPaymentMethods: additionalPaymentMethods.length
            ? additionalPaymentMethods
            : undefined,
          isSplit: type === "expense" && splitMode !== "none",
          myPortionMinor: undefined,
          isLendingRepayment,
          isCardPaymentSettlement,
        } as unknown as Draft<Transaction>;

        let saved: Transaction;
        if (mode === "create") {
          saved = await uow.transactions.create(draftBase);
        } else if (transaction) {
          const updated = await uow.transactions.update(transaction.id, draftBase);
          if (!updated) throw new Error("transaction not found");
          saved = updated;
        } else {
          throw new Error("transaction not found");
        }

        // Split persistence + replan (FP-TX-025..033).
        if (saved.isSplit) {
          await rebuildSplit(uow, saved, {
            totalMinor: saved.amountMinor,
            note: saved.note,
            occurredAt: saved.occurredAt,
            localDate: saved.localDate,
            participantIds: splitParticipantIds,
            explicitShares:
              splitMode === "amount"
                ? shares.map((s, i) => ({
                    personId: splitParticipantIds[i] ?? s.personId,
                    amountMinor: s.amountMinor,
                  }))
                : undefined,
            myPortionMinor,
          } as {
            totalMinor: Paise;
            note: string;
            occurredAt: number;
            localDate: string;
            participantIds: UUID[];
            explicitShares?: { personId: UUID; amountMinor: Paise }[];
            myPortionMinor?: Paise;
          });
        } else {
          // clear split-derived rows safely if editing a split into non-split
          const allocs = await uow.splitAllocations.listByTransaction(saved.id);
          for (const a of allocs) await uow.splitAllocations.remove(a.id);
          await uow.transactions.update(saved.id, { isSplit: false } as Partial<Transaction>);
        }

        // Someone else paid: create exactly one borrowed lending entry; no account balance move.
        if (usePaidBy && paidPersonId) {
          await uow.lendingEntries.create({
            amountMinor: saved.amountMinor,
            occurredAt: saved.occurredAt,
            localDate: saved.localDate,
            note: saved.note || "Someone else paid",
            kind: "borrowed",
            personId: paidPersonId,
            linkedTransactionId: saved.id,
          });
        }

        await uow.rebuildEvents();
      });
      if (onSaved) onSaved();
      else router.push("/flow/");
    } catch (thrown) {
      const appError = toAppError(thrown, {
        kind: "storage",
        code: "storage.unavailable",
        message: "The transaction could not be saved. Your local data has not been changed.",
      });
      setError(appError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className={`transaction-panel w-full max-w-2xl space-y-6 ${onSaved && onCancel ? "mx-auto" : ""}`}
    >
      {!onSaved && (
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
          {mode === "create" ? "Add transaction" : "Edit transaction"}
        </h1>
      )}

      <form onSubmit={onSubmit} className="entry-form grid gap-5" noValidate>
        <Field label="Type" htmlFor={`${prefix}-type`}>
          <TransactionSelect
            id={`${prefix}-type`}
            className={inputClass}
            value={type}
            onChange={(e) => setType(e.target.value as TransactionType)}
          >
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </TransactionSelect>
        </Field>

        <Field
          label={isAdjustment ? "Amount (signed)" : "Amount"}
          htmlFor={`${prefix}-amount`}
          required
        >
          <div className="flex items-center gap-3 rounded-md border bg-card px-4 py-3">
            <span className="text-2xl text-muted-foreground">₹</span>
            <input
              data-money-input
              id={`${prefix}-amount`}
              inputMode="decimal"
              className="money w-full min-w-0 border-0 bg-transparent text-3xl font-semibold focus:ring-0 focus:outline-none"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              required
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {isAdjustment
              ? "Enter rupees. A negative adjustment reduces the balance."
              : "Indian rupees (₹)"}
          </p>
        </Field>

        {!isTransfer && !isAdjustment && !someoneElsePaid && (
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">Payment method</legend>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(methodIcons) as (keyof typeof methodIcons)[]).map((method) => {
                const Icon = methodIcons[method];
                return (
                  <button
                    type="button"
                    key={method}
                    aria-pressed={paymentMethod === method}
                    onClick={() => changeMethod(method)}
                    className={`flex h-10 items-center gap-2 rounded-md border px-3 text-sm ${paymentMethod === method ? "border-foreground/30 bg-accent font-semibold" : "bg-card"}`}
                  >
                    <Icon size={16} />
                    {method === "netBanking" ? "Bank" : PAYMENT_METHOD_LABEL[method]}
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={paymentMethod === "other"}
                className="px-2 text-xs text-muted-foreground"
                onClick={() => changeMethod("other")}
              >
                Other
              </button>
              <button
                type="button"
                className="px-2 text-xs text-muted-foreground"
                onClick={() => changeMethod("")}
              >
                Unspecified
              </button>
            </div>
          </fieldset>
        )}
        {isTransfer ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="From account" htmlFor={`${prefix}-accountId`} required>
              <TransactionSelect
                icons={accountIcons}
                groups={
                  paymentMethod === "upi" && !isTransfer
                    ? Object.fromEntries(
                        accounts.map((a) => [
                          a.id,
                          a.type === "bank"
                            ? "Bank accounts"
                            : a.network === "rupay"
                              ? "RuPay credit cards"
                              : "Saved account",
                        ]),
                      )
                    : {}
                }
                id={`${prefix}-accountId`}
                className={inputClass}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                required
              >
                <option value="">Select…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </TransactionSelect>
            </Field>
            <Field label="To account" htmlFor={`${prefix}-toAccountId`} required>
              <TransactionSelect
                icons={accountIcons}
                id={`${prefix}-toAccountId`}
                className={inputClass}
                value={toAccountId}
                onChange={(e) => setToAccountId(e.target.value)}
                required
              >
                <option value="">Select…</option>
                {accounts
                  .filter((a) => a.id !== accountId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </TransactionSelect>
            </Field>
          </div>
        ) : !isAdjustment ? (
          <>
            {!someoneElsePaid ? (
              <Field label="Account" htmlFor={`${prefix}-accountId`} required>
                <TransactionSelect
                  icons={accountIcons}
                  groups={
                    paymentMethod === "upi" && !isTransfer
                      ? Object.fromEntries(
                          accounts.map((a) => [
                            a.id,
                            a.type === "bank"
                              ? "Bank accounts"
                              : a.network === "rupay"
                                ? "RuPay credit cards"
                                : "Saved account",
                          ]),
                        )
                      : {}
                  }
                  id={`${prefix}-accountId`}
                  className={inputClass}
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  required={!someoneElsePaid}
                >
                  <option value="">Select…</option>
                  {[...availableAccounts]
                    .sort((a, b) => a.type.localeCompare(b.type))
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </TransactionSelect>
                {optionsReady && accounts.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Add an account first.</p>
                ) : null}
              </Field>
            ) : (
              <p className="text-sm text-muted-foreground">
                Someone else paid. Choose the person in Additional details.
              </p>
            )}
          </>
        ) : (
          <Field label="Account" htmlFor={`${prefix}-accountId`} required>
            <TransactionSelect
              icons={accountIcons}
              groups={
                paymentMethod === "upi" && !isTransfer
                  ? Object.fromEntries(
                      accounts.map((a) => [
                        a.id,
                        a.type === "bank"
                          ? "Bank accounts"
                          : a.network === "rupay"
                            ? "RuPay credit cards"
                            : "Saved account",
                      ]),
                    )
                  : {}
              }
              id={`${prefix}-accountId`}
              className={inputClass}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              required
            >
              <option value="">Select…</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </TransactionSelect>
          </Field>
        )}

        {!isTransfer && !isAdjustment && !someoneElsePaid && paymentMethod === "upi" && (
          <Field label="UPI app (optional)" htmlFor={`${prefix}-upiApp`}>
            <TransactionSelect
              id={`${prefix}-upiApp`}
              value={upiApp}
              onChange={(e) => setUpiApp(e.target.value)}
              icons={Object.fromEntries(
                [...new Set([...knownUPIApps, upiApp].filter(Boolean))].map((name) => [
                  name,
                  <PaymentIdentity key={name} name={name} image={logos[name]} />,
                ]),
              )}
            >
              <option value="">Not specified</option>
              {[...new Set([...knownUPIApps, upiApp].filter(Boolean))].map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </TransactionSelect>
            <input
              aria-label="Other UPI app"
              placeholder="Other app name (optional)"
              className={inputClass}
              value={upiApp}
              onChange={(e) => setUpiApp(e.target.value)}
            />
          </Field>
        )}
        {requiresCategory ? (
          <Field label="Category" htmlFor={`${prefix}-categoryId`} required>
            <TransactionSelect
              icons={categoryIcons}
              id={`${prefix}-categoryId`}
              className={inputClass}
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              required
            >
              <option value="">Select…</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </TransactionSelect>
          </Field>
        ) : null}

        <Field label="Date" htmlFor={`${prefix}-date`} required>
          <input
            id={`${prefix}-date`}
            type="date"
            className={inputClass}
            value={localDate}
            onChange={(e) => setLocalDate(e.target.value)}
            required
          />
        </Field>

        <Field
          label={isAdjustment ? "Note (required)" : "Description"}
          htmlFor={`${prefix}-note`}
          required={isAdjustment}
        >
          <textarea
            data-note-input
            id={`${prefix}-note`}
            className={inputClass}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            required={isAdjustment}
          />
        </Field>

        <details
          className="group space-y-4 rounded-md border p-4"
          open={
            Boolean(
              transaction?.isSplit ||
              transaction?.paidByPersonId ||
              transaction?.refundedTransactionId,
            ) || undefined
          }
        >
          <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-medium [&::-webkit-details-marker]:hidden">
            Additional details <ChevronDown size={16} className="group-open:rotate-180" />
          </summary>
          {!isTransfer && !isAdjustment ? (
            <Field label="Merchant (optional)" htmlFor={`${prefix}-merchantName`}>
              <input
                id={`${prefix}-merchantName`}
                className={inputClass}
                value={merchantName}
                onChange={(e) => setMerchantName(e.target.value)}
                list={`${prefix}-merchant-list`}
              />
              <datalist id={`${prefix}-merchant-list`}>
                {derivedMerchantOptions(transactions).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
          ) : null}
          {!isTransfer && !isAdjustment ? (
            <div className="space-y-3">
              {" "}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={someoneElsePaid}
                  onChange={(e) => setSomeoneElsePaid(e.target.checked)}
                />
                Someone else paid — record an amount owed
              </label>
              {someoneElsePaid && (
                <Field label="Who paid?" htmlFor={`${prefix}-paidBy`}>
                  <TransactionSelect
                    id={`${prefix}-paidBy`}
                    value={paidByPersonId}
                    onChange={(e) => setPaidByPersonId(e.target.value)}
                  >
                    <option value="">Select or type new…</option>
                    {people.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </TransactionSelect>
                  <input
                    className={inputClass}
                    aria-label="New payer name"
                    value={paidByName}
                    onChange={(e) => setPaidByName(e.target.value)}
                    placeholder="New person name"
                  />
                </Field>
              )}
            </div>
          ) : null}
          {isRefund ? (
            <Field label="Original transaction (optional)" htmlFor={`${prefix}-refund`}>
              <TransactionSelect
                id={`${prefix}-refund`}
                className={inputClass}
                value={refundedTransactionId}
                onChange={(e) => {
                  const id = e.target.value;
                  setRefundedTransactionId(id);
                  if (id) {
                    const orig = transactions.find((t) => t.id === id);
                    if (orig?.categoryId && !categoryId) setCategoryId(orig.categoryId);
                  }
                }}
              >
                <option value="">None</option>
                {refundCandidates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.localDate} · {t.note || t.type} · {formatPaise(t.amountMinor)}
                  </option>
                ))}
              </TransactionSelect>
              <Button type="button" size="sm" variant="outline" onClick={() => void findOriginal()}>
                Find original transaction
              </Button>
            </Field>
          ) : null}

          {/* Split */}
          {type === "expense" ? (
            <fieldset className="space-y-3 rounded-lg border p-4">
              <legend className="px-1 text-sm font-medium">Split expense</legend>
              <TransactionSelect
                className={inputClass}
                aria-label="How to split"
                value={splitMode}
                onChange={(e) => setSplitMode(e.target.value as SplitMode)}
              >
                <option value="none">Not split</option>
                <option value="equal">Split equally</option>
                <option value="amount">Choose each share</option>
              </TransactionSelect>
              {splitMode !== "none" ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    Your account pays the full amount. Only your share counts as spending; each
                    other share is recorded as money owed to you.
                  </p>
                  {splitMode === "amount" ? (
                    <Field label="My portion" htmlFor={`${prefix}-myPortion`}>
                      <input
                        id={`${prefix}-myPortion`}
                        inputMode="decimal"
                        className={inputClass}
                        value={myPortion}
                        onChange={(e) => setMyPortion(e.target.value)}
                        placeholder="0.00"
                      />
                    </Field>
                  ) : null}
                  {splitRows.map((row, i) => (
                    <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <TransactionSelect
                        className={inputClass}
                        aria-label={`Participant ${i + 1}`}
                        value={row.personId}
                        onChange={(e) =>
                          updateSplitRow(setSplitRows, i, { personId: e.target.value })
                        }
                      >
                        <option value="">New / existing…</option>
                        {people.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </TransactionSelect>
                      <input
                        className={inputClass}
                        aria-label={`Participant ${i + 1} name`}
                        value={row.name}
                        onChange={(e) => updateSplitRow(setSplitRows, i, { name: e.target.value })}
                        placeholder="Person name"
                      />
                      {splitMode === "amount" ? (
                        <div className="flex gap-2">
                          <input
                            inputMode="decimal"
                            className={inputClass}
                            aria-label={`Participant ${i + 1} share`}
                            value={row.amount}
                            onChange={(e) =>
                              updateSplitRow(setSplitRows, i, { amount: e.target.value })
                            }
                            placeholder="0.00"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => updateSplitRow(setSplitRows, i, { locked: !row.locked })}
                          >
                            {row.locked ? "Locked" : "Lock"}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setSplitRows((r) => [
                        ...r,
                        { personId: "", name: "", amount: "", locked: false },
                      ])
                    }
                  >
                    Add participant
                  </Button>
                  {splitMode === "amount" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => redistribute(setSplitRows, myPortion, amount)}
                    >
                      Redistribute unlocked
                    </Button>
                  ) : null}
                </>
              ) : null}
            </fieldset>
          ) : null}

          {/* Multi-method preserve */}
          <fieldset className="space-y-3 rounded-lg border p-4">
            <legend className="px-1 text-sm font-medium">Additional payment details</legend>
            <Field label="Payment methods, one per line" htmlFor={`${prefix}-pmraw`}>
              <textarea
                id={`${prefix}-pmraw`}
                className={inputClass}
                value={paymentMethodsRaw}
                onChange={(e) => setPaymentMethodsRaw(e.target.value)}
                rows={2}
              />
            </Field>
            <p className="text-xs text-muted-foreground">
              {additionalPaymentMethods.length
                ? `${additionalPaymentMethods.length} additional payment methods saved with this transaction.`
                : "Add any other payment notes here."}
            </p>
          </fieldset>
        </details>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={saving || !optionsReady}>
            {saving ? "Saving…" : mode === "create" ? "Add transaction" : "Save changes"}
          </Button>
          {onCancel ? (
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
          ) : (
            <Button asChild variant="outline">
              <Link href={backHref}>Cancel</Link>
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}

function Field({
  label,
  htmlFor,
  required,
  children,
}: {
  label: string;
  htmlFor: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="text-sm font-medium">
        {label}
        {required ? <span className="text-destructive"> *</span> : null}
      </label>
      {children}
    </div>
  );
}

function derivedMerchantOptions(txs: readonly Transaction[]): string[] {
  return [
    ...new Set(txs.map((t) => t.merchantName?.trim()).filter((m): m is string => Boolean(m))),
  ].sort();
}

function updateSplitRow(
  setSplitRows: Dispatch<SetStateAction<SplitRow[]>>,
  index: number,
  patch: Partial<SplitRow>,
) {
  setSplitRows((rows) => rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
}

function redistribute(
  setSplitRows: Dispatch<SetStateAction<SplitRow[]>>,
  myPortionStr: string,
  totalStr: string,
) {
  const total = parseRupees(totalStr === "" ? "0" : totalStr, { allowZero: true });
  const mine = parseRupees(myPortionStr === "" ? "0" : myPortionStr, { allowZero: true });
  if (!total.ok || !mine.ok) return;
  setSplitRows((rows) => {
    const active = rows.filter((r) => r.personId || r.name.trim());
    if (active.length === 0) return rows;
    const lockedSum = active
      .filter((r) => r.locked)
      .reduce(
        (sum, r) =>
          sum +
          (parseRupees(r.amount === "" ? "0" : r.amount, { allowZero: true }).ok
            ? (
                parseRupees(r.amount === "" ? "0" : r.amount, { allowZero: true }) as {
                  ok: true;
                  value: number;
                }
              ).value
            : 0),
        0,
      );
    const remaining = Math.max(total.value - mine.value - lockedSum, 0);
    const unlocked = active.filter((r) => !r.locked);
    // equal distribute remaining across unlocked
    return rows.map((r) => {
      if (!(r.personId || r.name.trim()) || r.locked) return r;
      const idx = unlocked.indexOf(r);
      const share =
        Math.floor(remaining / unlocked.length) + (idx < remaining % unlocked.length ? 1 : 0);
      return { ...r, amount: (share / 100).toString() };
    });
  });
}

async function rebuildSplit(
  uow: UnitOfWork,
  tx: Transaction,
  input: {
    totalMinor: Paise;
    note: string;
    occurredAt: number;
    localDate: string;
    participantIds: UUID[];
    explicitShares?: { personId: UUID; amountMinor: Paise }[];
    myPortionMinor?: Paise;
  },
): Promise<void> {
  // remove existing allocations + split-derived lending safely
  const existing = await uow.splitAllocations.listByTransaction(tx.id);
  for (const a of existing) await uow.splitAllocations.remove(a.id);

  let myPortionMinor = input.myPortionMinor;
  let shares = input.explicitShares;

  if (!shares) {
    // equal across user + participants
    const equal = splitEqually(input.totalMinor, input.participantIds);
    myPortionMinor = input.totalMinor - equal.reduce((s, x) => s + x.amountMinor, 0);
    shares = equal;
  }
  if (myPortionMinor === undefined) {
    myPortionMinor = input.totalMinor - (shares ?? []).reduce((s, x) => s + x.amountMinor, 0);
  }

  const plan = buildSplitPlan({
    totalMinor: input.totalMinor,
    myPortionMinor,
    shares: shares ?? [],
    transactionId: tx.id,
    occurredAt: input.occurredAt,
    localDate: input.localDate,
    note: input.note,
  });
  if (!plan.ok) throw new Error(plan.error.message);

  await uow.transactions.update(tx.id, {
    myPortionMinor: plan.value.myPortionMinor,
    isSplit: true,
  });

  for (const share of plan.value.shares) {
    const allocation = await uow.splitAllocations.create({
      amountMinor: share.amountMinor,
      personId: share.personId,
      transactionId: tx.id,
    });
    const entry = await uow.lendingEntries.create({
      amountMinor: share.amountMinor,
      occurredAt: input.occurredAt,
      localDate: input.localDate,
      note: input.note,
      kind: "lent",
      personId: share.personId,
      sourceTransactionId: tx.id,
    });
    await uow.splitAllocations.update(allocation.id, { lendingEntryId: entry.id });
  }
}

// `matchRefund` re-exported usage marker
export { matchRefund };
