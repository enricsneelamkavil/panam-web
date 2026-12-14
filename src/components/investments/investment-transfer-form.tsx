"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/finance";
import { WorkspaceField as Field, type PanelActions } from "@/components/ui/workspace";
import { normalizeTransferEvidence } from "@/data/investment-transfers";
import { accountsRepository } from "@/data/repositories/accounts";
import { investmentsRepository } from "@/data/repositories/investments";
import { formatPaise } from "@/domain/money";
import type { Account, Investment, InvestmentTransfer } from "@/domain/models/entities";
import {
  canConfirmEmptyTransferDestination,
  compatibleTransferHoldings,
  previewInvestmentTransfer,
  transferAllocationCostMinor,
  transferSourceEvidence,
} from "@/domain/services/investment-disposals";
import { newId } from "@/lib/ids";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = `w-full ${controlClass}`;

export function InvestmentTransferForm({
  investment,
  today,
  onSaved,
  onCancel,
}: PanelActions & { investment: Investment; today: string }) {
  const ctx = useRepoContext();
  const [id] = useState(newId);
  const [date, setDate] = useState(today);
  const [quantity, setQuantity] = useState("");
  const [destinationId, setDestinationId] = useState("");
  const [startsEmpty, setStartsEmpty] = useState(false);
  const [holdings, setHoldings] = useState<Investment[] | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [review, setReview] = useState<InvestmentTransfer | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ctx) return;
    let active = true;
    void Promise.all([investmentsRepository(ctx).list(), accountsRepository(ctx).list()])
      .then(([investments, accounts]) => {
        if (!active) return;
        setHoldings(investments);
        setAccounts(accounts.filter(({ deletedAt }) => deletedAt === undefined));
      })
      .catch(() => {
        if (active) setError("Transfer destinations could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [ctx]);

  const destinations = (holdings ?? []).filter(
    (holding) =>
      compatibleTransferHoldings(investment, holding) &&
      (!holding.accountId || accounts.some(({ id }) => id === holding.accountId)),
  );
  const destination = destinations.find(({ id }) => id === destinationId);
  const needsEmptyConfirmation = destination && canConfirmEmptyTransferDestination(destination);

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!ctx || !destination) return;
    const evidence = normalizeTransferEvidence({
      id,
      sourceId: investment.id,
      destinationId,
      transferredOn: date,
      quantity,
      ...(needsEmptyConfirmation && startsEmpty ? { destinationStartsEmpty: true } : {}),
    });
    if (!evidence.ok) return setError(evidence.error.message);
    if (needsEmptyConfirmation && !evidence.value.destinationStartsEmpty)
      return setError("Confirm the destination held zero units before this transfer.");
    try {
      const repo = investmentsRepository(ctx);
      const [source, target] = await Promise.all([
        repo.get(investment.id),
        repo.get(destinationId),
      ]);
      if (!source || !target) return setError("The source or destination is unavailable.");
      const result = previewInvestmentTransfer(source, target, evidence.value);
      if (!result.ok) return setError(result.error.message);
      setReview(result.value.transfer);
    } catch {
      setError("The source and destination could not be loaded.");
    }
  }

  async function confirm() {
    if (!ctx || !review || saving) return;
    setSaving(true);
    const result = await investmentsRepository(ctx).recordTransfer(
      transferSourceEvidence(review),
      review,
    );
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
    const costs = review.allocations.map(transferAllocationCostMinor);
    const target = destinations.find(({ id }) => id === review.destinationId);
    const total = costs.every((cost) => cost !== undefined)
      ? formatPaise(costs.reduce((sum, cost) => sum + cost, 0))
      : "Unknown";
    return (
      <div className="space-y-4">
        <p>
          {review.quantity} units to {target?.name} on {review.transferredOn}
        </p>
        <p className="text-sm">Transferred cost basis {total}</p>
        <ul className="list-disc pl-5 text-sm" aria-label="FIFO allocations">
          {review.allocations.map(({ lotId, acquiredOn, quantity }, index) => (
            <li key={lotId}>
              Acquired {acquiredOn} · {quantity} units ·{" "}
              {costs[index] === undefined ? "Cost unknown" : formatPaise(costs[index])}
            </li>
          ))}
        </ul>
        {alert}
        <div className="flex gap-2">
          <Button disabled={saving} onClick={() => void confirm()}>
            Confirm transfer
          </Button>
          <Button
            disabled={saving}
            variant="outline"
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
      <Field label="Destination holding">
        <select
          className={inputClass}
          value={destinationId}
          onChange={(event) => {
            setDestinationId(event.target.value);
            setStartsEmpty(false);
          }}
          required
        >
          <option value="">Choose a holding</option>
          {destinations.map(({ id, name, accountId }) => {
            const account = accounts.find(({ id }) => id === accountId);
            return (
              <option key={id} value={id}>
                {name}
                {account ? ` · ${account.name}` : ""}
              </option>
            );
          })}
        </select>
      </Field>
      {holdings && destinations.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Add a separate destination holding with the same confirmed ISIN.
        </p>
      )}
      {needsEmptyConfirmation && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={startsEmpty}
            onChange={(event) => setStartsEmpty(event.target.checked)}
          />
          I confirm the destination held zero units before this transfer
        </label>
      )}
      {destination && !destination.acquisition?.quantityComplete && !needsEmptyConfirmation && (
        <p className="text-sm text-muted-foreground">
          The destination’s total units and remaining basis stay unknown until its acquisition
          history is confirmed.
        </p>
      )}
      <Field label="Transfer date">
        <input
          className={inputClass}
          type="date"
          max={today}
          value={date}
          onChange={(event) => setDate(event.target.value)}
          required
        />
      </Field>
      <Field label="Units to transfer">
        <input
          className={inputClass}
          inputMode="decimal"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          required
        />
      </Field>
      {alert}
      <div className="flex gap-2">
        <Button type="submit" disabled={!destination}>
          Review transfer
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
