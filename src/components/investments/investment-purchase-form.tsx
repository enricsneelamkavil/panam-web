"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/finance";
import { WorkspaceField as Field, type PanelActions } from "@/components/ui/workspace";
import { acquisitionGrossMinor, normalizeInvestmentDecimal } from "@/domain/investment-decimal";
import { formatPaise, parseRupees } from "@/domain/money";
import type {
  Account,
  Investment,
  InvestmentOccurrence,
  Transaction,
} from "@/domain/models/entities";
import { acquisitionCostMinor } from "@/domain/services/investment-lots";
import { accountsRepository } from "@/data/repositories/accounts";
import {
  recordInvestmentPurchase,
  type PurchaseInput,
} from "@/data/repositories/investment-purchases";
import { transactionsRepository } from "@/data/repositories/transactions";
import { isInvestmentPurchaseDebit, lotPaymentId } from "@/data/investment-purchase-links";
import { newId } from "@/lib/ids";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = `w-full ${controlClass}`;

export function InvestmentPurchaseForm({
  investment,
  occurrences,
  today,
  onSaved,
  onCancel,
}: PanelActions & {
  investment: Investment;
  occurrences: readonly InvestmentOccurrence[];
  today: string;
}) {
  const ctx = useRepoContext();
  const [id] = useState(newId);
  const [acquiredOn, setAcquiredOn] = useState(today);
  const [quantity, setQuantity] = useState("");
  const [price, setPrice] = useState("");
  const [reportedGross, setReportedGross] = useState("");
  const [authority, setAuthority] = useState<"reported" | "calculated" | "">("");
  const [sourceEvidence, setSourceEvidence] = useState("");
  const [charges, setCharges] = useState<{ id: string; description: string; amount: string }[]>([]);
  const [chargesComplete, setChargesComplete] = useState(false);
  const [kind, setKind] = useState<PurchaseInput["payment"]["kind"]>("historical");
  const [accountId, setAccountId] = useState(investment.accountId ?? "");
  const [transactionId, setTransactionId] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [payments, setPayments] = useState<Transaction[]>([]);
  const [review, setReview] = useState<{ input: PurchaseInput; cost?: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ctx) return;
    let active = true;
    const linked = new Set(investment.acquisition?.lots.map(lotPaymentId));
    const ids = new Set(
      occurrences.flatMap((row) =>
        row.isContributed && row.linkedTransactionId ? [row.linkedTransactionId] : [],
      ),
    );
    if (!investment.isRecurring && investment.linkedTransactionId)
      ids.add(investment.linkedTransactionId);
    void Promise.all([
      accountsRepository(ctx).list(),
      Promise.all(
        [...ids].filter((id) => !linked.has(id)).map((id) => transactionsRepository(ctx).get(id)),
      ),
    ])
      .then(([accounts, payments]) => {
        if (!active) return;
        setAccounts(accounts.filter(({ deletedAt }) => deletedAt === undefined));
        setPayments(
          payments.filter((tx): tx is Transaction => !!tx && isInvestmentPurchaseDebit(tx)),
        );
      })
      .catch(() => {
        if (active) setError("Funding accounts and payments could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [ctx, investment, occurrences]);

  const calculated = acquisitionGrossMinor(quantity, price);
  const source = reportedGross.trim() ? parseRupees(reportedGross, { allowZero: true }) : undefined;
  const discrepancy = calculated.ok && source?.ok && source.value !== calculated.value;

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!calculated.ok) return setError(calculated.error.message);
    const units = normalizeInvestmentDecimal(quantity);
    if (!units.ok || units.value === "0") return setError("Enter a positive quantity.");
    if (source && !source.ok) return setError(source.error.message);
    if (source?.ok && source.value < 0) return setError("Enter a nonnegative reported gross.");
    if (discrepancy && !authority)
      return setError("Choose the gross amount to use for accounting.");
    const items = [];
    for (const charge of charges) {
      const amount = parseRupees(charge.amount, { allowZero: true });
      if (!amount.ok) return setError(amount.error.message);
      if (!charge.description.trim() || amount.value < 0) {
        return setError("Enter a description and nonnegative amount for each charge.");
      }
      items.push({ description: charge.description, amountMinor: amount.value });
    }
    const payment =
      kind === "funded"
        ? ({ kind, accountId } as const)
        : kind === "linked"
          ? ({ kind, transactionId } as const)
          : ({ kind } as const);
    if (kind === "funded" && !accounts.some(({ id }) => id === accountId)) {
      return setError("Choose a funding account.");
    }
    if (kind === "linked" && !transactionId) return setError("Select a recorded payment.");
    const input: PurchaseInput = {
      id,
      investmentId: investment.id,
      acquiredOn,
      quantity,
      unitPriceDecimal: price,
      payment,
      ...(source?.ok && { grossAmountMinor: source.value }),
      ...(discrepancy && {
        confirmedGrossAmountMinor: authority === "reported" ? source.value : calculated.value,
      }),
      ...(sourceEvidence.trim() && { sourceEvidence }),
      ...((chargesComplete || items.length) && {
        directCharges: { complete: chargesComplete, items },
      }),
    };
    const cost = acquisitionCostMinor(input);
    if (!cost.ok) return setError(cost.error.message);
    if (kind !== "historical" && (!chargesComplete || !cost.value)) {
      return setError("Confirm all direct charges and a positive purchase total.");
    }
    if (
      kind === "linked" &&
      payments.find(({ id }) => id === transactionId)?.amountMinor !== cost.value
    ) {
      return setError("The payment amount must equal the confirmed purchase total.");
    }
    setReview({ input, ...(cost.value !== undefined && { cost: cost.value }) });
  }

  async function confirm() {
    if (!ctx || !review || saving) return;
    setSaving(true);
    const result = await recordInvestmentPurchase(ctx, review.input);
    if (result.ok) onSaved();
    else {
      setError(result.error.message);
      setSaving(false);
    }
  }

  if (review) {
    const { payment } = review.input;
    return (
      <div className="space-y-4">
        <p>
          {review.input.quantity} units on {review.input.acquiredOn}
        </p>
        {review.cost !== undefined && <p>Acquisition cost {formatPaise(review.cost)}</p>}
        {payment.kind === "funded" && review.cost !== undefined && (
          <p>
            Debit {formatPaise(review.cost)} from{" "}
            {accounts.find(({ id }) => id === payment.accountId)?.name}.
          </p>
        )}
        {payment.kind === "historical" && <p>Record historical acquisition evidence only.</p>}
        {payment.kind === "linked" && (
          <p>Link the selected payment. Its recorded balance effect stays the same.</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button disabled={!ctx || saving} onClick={() => void confirm()}>
            {payment.kind === "funded" ? "Confirm and post debit" : "Confirm purchase"}
          </Button>
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              setReview(null);
              setError("");
            }}
          >
            Back
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form className="space-y-4" onSubmit={prepare}>
      <Field label="Purchase type">
        <select
          className={inputClass}
          value={kind}
          onChange={(event) => setKind(event.target.value as typeof kind)}
        >
          <option value="historical">Historical acquisition</option>
          <option value="funded">New funded purchase</option>
          <option value="linked">Link a recorded payment</option>
        </select>
      </Field>
      {kind === "funded" && (
        <Field label="Funding account">
          <select
            className={inputClass}
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
            required
          >
            <option value="">Choose an account</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {kind === "linked" && (
        <Field label="Recorded payment">
          <select
            className={inputClass}
            value={transactionId}
            onChange={(event) => setTransactionId(event.target.value)}
            required
          >
            <option value="">
              {payments.length ? "Choose a payment" : "No eligible recorded payments"}
            </option>
            {payments.map((tx) => (
              <option key={tx.id} value={tx.id}>
                {tx.localDate} · {formatPaise(tx.amountMinor)} · {tx.note}
              </option>
            ))}
          </select>
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Acquisition date">
          <input
            className={inputClass}
            type="date"
            required
            value={acquiredOn}
            onChange={(event) => setAcquiredOn(event.target.value)}
          />
        </Field>
        <Field label="Units">
          <input
            className={inputClass}
            inputMode="decimal"
            required
            value={quantity}
            onChange={(event) => {
              setQuantity(event.target.value);
              setAuthority("");
            }}
          />
        </Field>
        <Field label="Unit price (₹)">
          <input
            className={inputClass}
            inputMode="decimal"
            required
            value={price}
            onChange={(event) => {
              setPrice(event.target.value);
              setAuthority("");
            }}
          />
        </Field>
      </div>
      <Field label="Source-reported gross (₹), optional">
        <input
          className={inputClass}
          inputMode="decimal"
          value={reportedGross}
          onChange={(event) => {
            setReportedGross(event.target.value);
            setAuthority("");
          }}
        />
      </Field>
      {discrepancy && (
        <Field label="Confirm gross used for accounting">
          <select
            className={inputClass}
            value={authority}
            required
            onChange={(event) => setAuthority(event.target.value as typeof authority)}
          >
            <option value="">Choose the authoritative gross</option>
            <option value="calculated">Calculated · {formatPaise(calculated.value)}</option>
            <option value="reported">Source-reported · {formatPaise(source.value)}</option>
          </select>
        </Field>
      )}
      <Field label="Original source evidence, optional">
        <textarea
          className={inputClass}
          rows={2}
          value={sourceEvidence}
          onChange={(event) => setSourceEvidence(event.target.value)}
        />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Direct acquisition charges</legend>
        {charges.map((charge, index) => (
          <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2" key={charge.id}>
            <Field label={`Charge ${index + 1} description`}>
              <input
                className={inputClass}
                required
                value={charge.description}
                onChange={(event) =>
                  setCharges(
                    charges.map((row) =>
                      row.id === charge.id ? { ...row, description: event.target.value } : row,
                    ),
                  )
                }
              />
            </Field>
            <Field label={`Charge ${index + 1} amount (₹)`}>
              <input
                className={inputClass}
                required
                inputMode="decimal"
                value={charge.amount}
                onChange={(event) =>
                  setCharges(
                    charges.map((row) =>
                      row.id === charge.id ? { ...row, amount: event.target.value } : row,
                    ),
                  )
                }
              />
            </Field>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCharges(charges.filter((row) => row.id !== charge.id))}
            >
              Remove
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          onClick={() => setCharges([...charges, { id: newId(), description: "", amount: "" }])}
        >
          Add charge
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={chargesComplete}
            onChange={(event) => setChargesComplete(event.target.checked)}
          />
          All charges are listed, including when there were none
        </label>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit">Review purchase</Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
