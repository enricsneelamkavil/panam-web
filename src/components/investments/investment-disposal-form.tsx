"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/finance";
import { WorkspaceField as Field, type PanelActions } from "@/components/ui/workspace";
import { acquisitionGrossMinor } from "@/domain/investment-decimal";
import { formatPaise, parseRupees } from "@/domain/money";
import type {
  Account,
  Investment,
  InvestmentDisposal,
  InvestmentLot,
  Transaction,
} from "@/domain/models/entities";
import { incomingTransferLots, previewInvestmentDisposal } from "@/domain/services/investment-disposals";
import { compatibleDisposalCredit, eligibleProceedsAccount } from "@/data/investment-disposals";
import { accountsRepository } from "@/data/repositories/accounts";
import {
  normalizeDisposalEvidence,
  recordInvestmentDisposal,
  type DisposalInput,
} from "@/data/repositories/investment-disposals";
import { investmentsRepository } from "@/data/repositories/investments";
import { transactionsRepository } from "@/data/repositories/transactions";
import { newId } from "@/lib/ids";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = `w-full ${controlClass}`;

export function InvestmentDisposalForm({
  investment,
  today,
  onSaved,
  onCancel,
}: PanelActions & { investment: Investment; today: string }) {
  const ctx = useRepoContext();
  const [id] = useState(newId);
  const [disposedOn, setDisposedOn] = useState(today);
  const [quantity, setQuantity] = useState("");
  const [price, setPrice] = useState("");
  const [gross, setGross] = useState("");
  const [authority, setAuthority] = useState<"" | "calculated" | "reported">("");
  const [charges, setCharges] = useState<{ id: string; description: string; amount: string }[]>([]);
  const [kind, setKind] = useState<DisposalInput["proceeds"]["kind"]>("historical");
  const [accountId, setAccountId] = useState(investment.accountId ?? "");
  const [transactionId, setTransactionId] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [credits, setCredits] = useState<Transaction[]>([]);
  const [review, setReview] = useState<{
    input: DisposalInput;
    plan: InvestmentDisposal;
    lots: readonly InvestmentLot[];
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ctx) return;
    let active = true;
    void accountsRepository(ctx)
      .list()
      .then((rows) => {
        if (active) setAccounts(rows.filter(eligibleProceedsAccount));
      })
      .catch(() => {
        if (active) setError("Proceeds accounts could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [ctx]);

  useEffect(() => {
    if (!ctx || kind !== "linked" || !accountId) return;
    let active = true;
    void transactionsRepository(ctx)
      .listByAccount(accountId)
      .then((rows) => {
        if (active) setCredits(rows);
      })
      .catch(() => {
        if (active) setError("Recorded credits could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [ctx, kind, accountId]);

  const calculated = price.trim() ? acquisitionGrossMinor(quantity, price) : undefined;
  const reported = gross.trim() ? parseRupees(gross, { allowZero: true }) : undefined;
  const discrepancy = calculated?.ok && reported?.ok && calculated.value !== reported.value;
  const candidateCredits = credits.filter(
    (tx) =>
      !tx.investmentDisposal && compatibleDisposalCredit(tx, accountId, tx.amountMinor, disposedOn),
  );
  const account = accounts.find(({ id }) => id === accountId);

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!ctx) return;
    if (calculated && !calculated.ok) return setError(calculated.error.message);
    if (reported && !reported.ok) return setError(reported.error.message);
    if (discrepancy && !authority) return setError("Choose the gross amount to use.");
    if (kind !== "historical" && !account) return setError("Choose a proceeds account.");
    const directCharges = [];
    for (const charge of charges) {
      const amount = parseRupees(charge.amount, { allowZero: true });
      if (!amount.ok) return setError(amount.error.message);
      if (!charge.description.trim() || amount.value < 0)
        return setError("Enter a description and a nonnegative amount for each direct charge.");
      directCharges.push({ description: charge.description.trim(), amountMinor: amount.value });
    }
    const proceeds =
      kind === "historical"
        ? ({ kind } as const)
        : kind === "funded"
          ? ({ kind, accountId } as const)
          : ({ kind, accountId, transactionId } as const);
    const input: DisposalInput = {
      id,
      investmentId: investment.id,
      disposedOn,
      quantity,
      proceeds,
      directCharges,
      ...(price.trim() && { unitPriceDecimal: price }),
      ...(reported?.ok && { grossAmountMinor: reported.value }),
      ...(discrepancy && {
        confirmedGrossAmountMinor: authority === "reported" ? reported.value : calculated.value,
      }),
    };
    const normalized = normalizeDisposalEvidence(input);
    if (!normalized.ok) return setError(normalized.error.message);
    const current = await investmentsRepository(ctx)
      .get(investment.id)
      .catch(() => null);
    if (!current || current.deletedAt !== undefined)
      return setError("The holding could not be loaded.");
    const plan = previewInvestmentDisposal(current, normalized.value);
    if (!plan.ok) return setError(plan.error.message);
    if (
      kind === "linked" &&
      candidateCredits.find((tx) => tx.id === transactionId)?.amountMinor !==
        plan.value.netProceedsMinor
    )
      return setError("Select the recorded credit that matches the net proceeds.");
    const incoming = (current.transfers ?? [])
      .filter(({ destinationId }) => destinationId === current.id)
      .flatMap(incomingTransferLots);
    setReview({ input, plan: plan.value, lots: [...(current.acquisition?.lots ?? []), ...incoming] });
  }

  async function confirm() {
    if (!ctx || !review || saving) return;
    setSaving(true);
    const result = await recordInvestmentDisposal(ctx, review.input, review.plan);
    if (result.ok) onSaved();
    else {
      setError(result.error.message);
      setSaving(false);
    }
  }

  const alert = error && (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  );
  if (review) {
    const { plan } = review;
    return (
      <div className="space-y-4">
        <p>
          {plan.quantity} units sold on {plan.disposedOn}
        </p>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt>Gross proceeds</dt>
          <dd>{formatPaise(plan.authoritativeGrossMinor)}</dd>
          <dt>Direct charges</dt>
          <dd>{formatPaise(plan.authoritativeGrossMinor - plan.netProceedsMinor)}</dd>
          <dt>Net proceeds</dt>
          <dd>{formatPaise(plan.netProceedsMinor)}</dd>
          <dt>Realized gain or loss</dt>
          <dd>
            {plan.realizedGainMinor === undefined ? "Unknown" : formatPaise(plan.realizedGainMinor)}
          </dd>
        </dl>
        <div>
          <p className="text-sm font-medium">FIFO allocations</p>
          <ul className="list-disc pl-5 text-sm">
            {plan.allocations.map(({ lotId, quantity, costMinor }) => (
              <li key={lotId}>
                Lot {review.lots.find(({ id }) => id === lotId)?.acquiredOn} · {quantity} units ·{" "}
                {costMinor === undefined ? "Cost unknown" : formatPaise(costMinor)}
              </li>
            ))}
          </ul>
        </div>
        {kind === "funded" && <p>Credit {account?.name} once for the net proceeds.</p>}
        {kind === "linked" && <p>Link the selected credit and keep its recorded balance effect.</p>}
        {kind === "historical" && <p>Record the historical sale without a cash posting.</p>}
        {alert}
        <div className="flex gap-2">
          <Button disabled={!ctx || saving} onClick={() => void confirm()}>
            {kind === "funded" ? "Confirm and post proceeds" : "Confirm disposal"}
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
    <form className="space-y-4" onSubmit={(event) => void prepare(event)}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Disposal date">
          <input
            className={inputClass}
            type="date"
            max={today}
            required
            value={disposedOn}
            onChange={(event) => setDisposedOn(event.target.value)}
          />
        </Field>
        <Field label="Units sold">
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
        <Field label="Execution price (₹)">
          <input
            className={inputClass}
            inputMode="decimal"
            value={price}
            onChange={(event) => {
              setPrice(event.target.value);
              setAuthority("");
            }}
          />
        </Field>
      </div>
      <Field label="Reported gross (₹)">
        <input
          className={inputClass}
          inputMode="decimal"
          value={gross}
          onChange={(event) => {
            setGross(event.target.value);
            setAuthority("");
          }}
        />
      </Field>
      {discrepancy && (
        <Field label="Gross to use for accounting">
          <select
            className={inputClass}
            value={authority}
            required
            onChange={(event) => setAuthority(event.target.value as typeof authority)}
          >
            <option value="">Choose the gross amount</option>
            <option value="calculated">Calculated · {formatPaise(calculated.value)}</option>
            <option value="reported">Reported · {formatPaise(reported.value)}</option>
          </select>
        </Field>
      )}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Direct disposal charges</legend>
        {charges.map((charge, index) => (
          <div key={charge.id} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <Field label={`Charge ${index + 1} description`}>
              <input
                className={inputClass}
                value={charge.description}
                required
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
                inputMode="decimal"
                value={charge.amount}
                required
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
      </fieldset>
      <Field label="Proceeds">
        <select
          className={inputClass}
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as typeof kind);
            setTransactionId("");
          }}
        >
          <option value="historical">Historical evidence only</option>
          <option value="funded">Post a new credit</option>
          <option value="linked">Link an existing credit</option>
        </select>
      </Field>
      {kind !== "historical" && (
        <Field label="Proceeds account">
          <select
            className={inputClass}
            value={accountId}
            required
            onChange={(event) => {
              setAccountId(event.target.value);
              setTransactionId("");
            }}
          >
            <option value="">Choose an account</option>
            {accounts.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {kind === "linked" && (
        <Field label="Recorded credit">
          <select
            className={inputClass}
            value={transactionId}
            required
            onChange={(event) => setTransactionId(event.target.value)}
          >
            <option value="">
              {candidateCredits.length ? "Choose a credit" : "No eligible recorded credits"}
            </option>
            {candidateCredits.map((tx) => (
              <option key={tx.id} value={tx.id}>
                {tx.localDate} · {formatPaise(tx.amountMinor)} · {tx.note}
              </option>
            ))}
          </select>
        </Field>
      )}
      {alert}
      <div className="flex gap-2">
        <Button type="submit">Review disposal</Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
