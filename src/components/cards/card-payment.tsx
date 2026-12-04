"use client";

import { WorkspaceField as Field } from "../ui/workspace";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PaymentIdentity } from "../ui/payment-identity";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Account, Category, CardPaymentType } from "@/domain/models/entities";
import { formatPaise, parseRupees } from "@/domain/money";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { recordCardPayment } from "@/data/repositories/card-payment-commands";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";

const FIELDS = [{ key: "id", kind: "uuid", label: "card ID" }] as const;
const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function CardPaymentForm(actions: Partial<import("../ui/workspace").PanelActions>) {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Inner {...actions} />
    </Suspense>
  );
}

function Inner({ onSaved, onCancel }: Partial<import("../ui/workspace").PanelActions>) {
  const ctx = useRepoContext();
  const router = useRouter();
  const search = useSearchParams().toString();
  const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]);
  const id = reference.status === "ok" ? reference.values.id : null;

  const [card, setCard] = useState<Account | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [type, setType] = useState<CardPaymentType>("billPayment");
  const [amount, setAmount] = useState("");
  const [fee, setFee] = useState("");
  const [extra, setExtra] = useState("");
  const [extraCategoryId, setExtraCategoryId] = useState("");
  const [sourceAccountId, setSourceAccountId] = useState("");
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const [found, list, cats] = await Promise.all([
        accountsRepository(ctx!).get(id!),
        accountsRepository(ctx!).list(),
        categoriesRepository(ctx!).list(),
      ]);
      if (cancelled) return;
      if (found) setCard(found);
      setAccounts(list.filter((a) => a.type !== "creditCard"));
      setCategories(cats);
      setDate(toLocalDate(ctx!.now()));
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [ctx, id]);

  if (reference.status !== "ok" || !id) return <p>Invalid card reference.</p>;
  if (!card) return <p>Loading…</p>;

  async function submit() {
    if (!ctx || !id) return;
    setError(null);
    const amt = parseRupees(amount);
    if (!amt.ok) {
      setError(amt.error.message);
      return;
    }
    let feeAmt = 0;
    if (fee.trim() !== "") {
      const feeResult = parseRupees(fee, { allowZero: true });
      if (!feeResult.ok) {
        setError(feeResult.error.message);
        return;
      }
      feeAmt = feeResult.value;
    }
    let extraAmt = 0;
    if (extra.trim() !== "") {
      const extraResult = parseRupees(extra, { allowZero: true });
      if (!extraResult.ok) {
        setError(extraResult.error.message);
        return;
      }
      extraAmt = extraResult.value;
    }
    if (type === "billPayment" && extraAmt > amt.value) {
      setError("Extra amount cannot exceed payment.");
      return;
    }

    setSaving(true);
    const result = await recordCardPayment(ctx, {
      type,
      amountMinor: amt.value,
      feeAmountMinor: feeAmt,
      extraUnloggedAmountMinor: extraAmt,
      date,
      note,
      cardId: id,
      occurredAt: startOfLocalDayInstant(date),
      ...(card ? { cardName: card.name } : {}),
      ...(sourceAccountId ? { sourceAccountId } : {}),
      ...(extraCategoryId ? { extraAmountCategoryId: extraCategoryId } : {}),
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (onSaved) onSaved();
    else router.push(`/cards/detail/?id=${encodeURIComponent(id)}`);
  }

  return (
    <section className={`w-full max-w-2xl space-y-4 ${onSaved && onCancel ? "mx-auto" : ""}`}>
      {!onSaved && <h1 className="text-2xl font-semibold">Record payment · {card.name}</h1>}
      <p className="text-sm text-muted-foreground">
        Outstanding {formatPaise(card.balanceMinor)}.{" "}
        {type === "billPayment"
          ? "A bill payment reduces your debt. Only fees and previously unrecorded spending count as expenses."
          : "A cash advance increases your card debt."}
      </p>
      <Field label="Type">
        <select
          className={inputClass}
          value={type}
          onChange={(e) => setType(e.target.value as CardPaymentType)}
        >
          <option value="billPayment">Bill payment</option>
          <option value="cashAdvance">Cash advance</option>
        </select>
      </Field>
      <Field label="Amount">
        <input
          className={inputClass}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
      <Field label="Source account (optional)">
        {accounts
          .filter((a) => a.id === sourceAccountId)
          .map((a) => (
            <PaymentIdentity key={a.id} name={a.name} image={a.logoImage} />
          ))}
        <select
          id="sourceAccountId"
          className={inputClass}
          value={sourceAccountId}
          onChange={(e) => setSourceAccountId(e.target.value)}
        >
          <option value="">No source account</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Date">
        <input
          type="date"
          className={inputClass}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </Field>
      <Field label="Note">
        <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <details className="space-y-3 border-y py-3">
        <summary className="cursor-pointer text-sm">Fees & unrecorded spending</summary>{" "}
        <Field label="Fee (optional)">
          <input
            className={inputClass}
            inputMode="decimal"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
          />
        </Field>
        {type === "billPayment" ? (
          <Field label="Extra unlogged amount (optional)">
            <input
              className={inputClass}
              inputMode="decimal"
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
            />
          </Field>
        ) : null}
        {type === "billPayment" ? (
          <Field label="Extra category">
            <select
              className={inputClass}
              value={extraCategoryId}
              onChange={(e) => setExtraCategoryId(e.target.value)}
            >
              <option value="">Uncategorized</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
      </details>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        {!confirm ? (
          <Button onClick={() => setConfirm(true)} disabled={saving}>
            Continue
          </Button>
        ) : (
          <>
            <Button onClick={() => void submit()} disabled={saving || !amount.trim() || !date}>
              {saving ? "Saving…" : "Confirm payment"}
            </Button>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </>
        )}
        {onCancel ? (
          <Button variant="outline" onClick={onCancel}>
            Close
          </Button>
        ) : (
          <Button asChild variant="outline">
            <Link href={`/cards/detail/?id=${encodeURIComponent(id)}`}>Back to card</Link>
          </Button>
        )}
      </div>
      {confirm ? (
        <p className="text-xs text-muted-foreground">
          Confirm {type === "billPayment" ? "payment" : "advance"} of ₹{amount} on {date}.
        </p>
      ) : null}
    </section>
  );
}
