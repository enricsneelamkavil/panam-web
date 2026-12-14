"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/finance";
import { WorkspaceField as Field, type PanelActions } from "@/components/ui/workspace";
import { formatPaise, parseRupees } from "@/domain/money";
import type { Account, Investment, InvestmentDistribution, Transaction } from "@/domain/models/entities";
import { eligibleDistributionAccount } from "@/data/investment-distributions";
import { accountsRepository } from "@/data/repositories/accounts";
import {
  recordInvestmentDistribution,
  type DistributionLinkRows,
} from "@/data/investment-distributions";
import { investmentsRepository } from "@/data/repositories/investments";
import { transactionsRepository } from "@/data/repositories/transactions";
import { newId } from "@/lib/ids";
import { ok } from "@/lib/result";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = `w-full ${controlClass}`;

export function InvestmentDistributionForm({
  investment,
  today,
  onSaved,
  onCancel,
}: PanelActions & { investment: Investment; today: string }) {
  const ctx = useRepoContext();
  const [id] = useState(newId);
  const [kind, setKind] = useState<InvestmentDistribution["kind"]>("cashDividend");
  const [occurredOn, setOccurredOn] = useState(today);
  const [gross, setGross] = useState("");
  const [withheld, setWithheld] = useState("");
  const [proceedsKind, setProceedsKind] = useState<InvestmentDistribution["proceeds"]["kind"]>("historical");
  const [accountId, setAccountId] = useState(investment.accountId ?? "");
  const [transactionId, setTransactionId] = useState("");
  const [reinvest, setReinvest] = useState(false);
  const [reinvestQty, setReinvestQty] = useState("");
  const [reinvestPrice, setReinvestPrice] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [review, setReview] = useState<{
    input: NonNullable<Parameters<typeof recordInvestmentDistribution>[1]>;
    plan: InvestmentDistribution;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ctx) return;
    let active = true;
    void accountsRepository(ctx)
      .list()
      .then((rows) => {
        if (active) setAccounts(rows.filter(eligibleDistributionAccount));
      })
      .catch(() => {
        if (active) setError("Accounts could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [ctx]);

  useEffect(() => {
    if (!ctx || (proceedsKind !== "linked" && proceedsKind !== "funded") || !accountId) return;
    let active = true;
    void transactionsRepository(ctx)
      .listByAccount(accountId)
      .then((rows) => {
        if (active) setTransactions(rows);
      })
      .catch(() => {
        if (active) setError("Transactions could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [ctx, proceedsKind, accountId]);

  const grossVal = parseRupees(gross, { allowZero: true });
  const withheldVal = withheld.trim() ? parseRupees(withheld, { allowZero: true }) : ok(0);
  const grossValue = grossVal.ok ? grossVal.value : 0;
  const withheldValue = withheldVal.ok ? withheldVal.value : 0;
  const net = grossValue - withheldValue;
  const grossError = grossVal.ok ? undefined : grossVal.error.message;
  const withheldError = withheldVal.ok ? undefined : withheldVal.error.message;

  const candidateTransactions = transactions.filter((tx) => !tx.investmentDistribution);
  const account = accounts.find(({ id }) => id === accountId);

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!ctx) return;
    if (grossError) return setError(grossError);
    if (withheldError) return setError(withheldError);
    if (net <= 0) return setError("Net amount must be greater than zero.");
    if (kind === "cashDividend" && withheldValue > grossValue)
      return setError("Withholding cannot exceed the gross dividend.");
    if (proceedsKind !== "historical" && !account) return setError("Choose a distribution account.");
    if (proceedsKind === "funded" && !transactionId)
      return setError("The transaction id is required for a new credit.");
    const proceeds =
      proceedsKind === "historical"
        ? ({ kind: "historical" } as const)
        : proceedsKind === "funded"
          ? ({ kind: "funded", accountId, transactionId: id } as const)
          : ({ kind: "linked", accountId, transactionId } as const);
    const reinvestment = reinvest && kind === "cashDividend"
      ? {
          lotId: newId(),
          acquiredOn: occurredOn,
          quantity: reinvestQty,
          unitPriceDecimal: reinvestPrice,
          costMinor: net,
        }
      : undefined;
    const input = {
      id,
      investmentId: investment.id,
      occurredOn,
      kind,
      grossAmountMinor: grossValue,
      ...(withheldValue > 0 ? { withheldAmountMinor: withheldValue } : {}),
      netAmountMinor: net,
      proceeds,
      ...(reinvestment ? { reinvestment } : {}),
    };
    const current = await investmentsRepository(ctx)
      .get(investment.id)
      .catch(() => null);
    if (!current || current.deletedAt !== undefined)
      return setError("The holding could not be loaded.");
    // Build preview for review screen
    const distributions = [...(current.distributions ?? []), input as InvestmentDistribution];
    const seen = new Set<string>();
    for (const d of distributions) {
      if (seen.has(d.id)) return setError("A distribution ID can only be used once.");
      seen.add(d.id);
    }
    setReview({ input, plan: input as InvestmentDistribution });
  }

  async function confirm() {
    if (!ctx || !review || saving) return;
    setSaving(true);
    const result = await recordInvestmentDistribution(ctx, review.input, review.plan);
    if (result.ok) {
      onSaved();
    } else {
      setError(result.error.message);
      setSaving(false);
    }
  }

  const alert = error && (
    <p role="alert" className="text-sm text-destructive">{error}</p>
  );
  if (review) {
    const { plan } = review;
    const isIncome = plan.kind === "cashDividend";
    return (
      <div className="space-y-4">
        <p>
          {plan.kind === "cashDividend" ? "Cash dividend" : plan.kind === "fee" ? "Standalone fee" : "Actual tax"}{" "}
          on {plan.occurredOn} — net {formatPaise(plan.netAmountMinor)}
        </p>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt>Gross</dt>
          <dd>{formatPaise(plan.grossAmountMinor)}</dd>
          {plan.kind === "cashDividend" && plan.withheldAmountMinor !== undefined && (
            <>
              <dt>Actual withholding</dt>
              <dd>{formatPaise(plan.withheldAmountMinor)}</dd>
            </>
          )}
          <dt>Net account effect</dt>
          <dd>{formatPaise(plan.netAmountMinor)}</dd>
        </dl>
        {plan.reinvestment && (
          <div className="border p-3 rounded text-sm">
            <p className="font-medium">Dividend reinvestment</p>
            <p>
              {plan.reinvestment.quantity} units @ {plan.reinvestment.unitPriceDecimal} ={" "}
              {formatPaise(plan.reinvestment.costMinor)} acquisition lot
            </p>
            <p className="text-xs text-muted-foreground">
              No bank credit or debit is fabricated; the lot cost equals the dividend net.
            </p>
          </div>
        )}
        {proceedsKind === "funded" && (
          <p>
            {isIncome ? "Credit" : "Debit"}{" "}
            {account?.name} once for the net amount.
          </p>
        )}
        {proceedsKind === "linked" && (
          <p>Link the selected transaction and keep its recorded balance effect.</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={saving} onClick={confirm}>
            Confirm record distribution
          </Button>
          <Button size="sm" variant="outline" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={prepare} className="space-y-3">
      {alert}
      <Field label="Type">
        <p className="text-xs text-muted-foreground">Cash dividends are income; fees and taxes are expenses.</p>
        <select
          className={inputClass}
          value={kind}
          onChange={(e) => setKind(e.target.value as InvestmentDistribution["kind"])}
        >
          <option value="cashDividend">Cash dividend (income)</option>
          <option value="fee">Standalone fee (expense)</option>
          <option value="tax">Actual tax (expense)</option>
        </select>
      </Field>
      <Field label="Date">
        <p className="text-xs text-muted-foreground">Distribution date (Asia/Kolkata local date).</p>
        <input
          className={inputClass}
          type="date"
          value={occurredOn}
          onChange={(e) => setOccurredOn(e.target.value)}
        />
      </Field>
      <Field label="Gross amount (₹)">
        <p className="text-xs text-muted-foreground">Dividend gross before withholding; fee or tax charge amount.</p>
        <input
          className={inputClass}
          inputMode="decimal"
          value={gross}
          onChange={(e) => setGross(e.target.value)}
        />
      </Field>
      {kind === "cashDividend" && (
        <Field label="Actual withholding (₹)">
          <p className="text-xs text-muted-foreground">Tax withheld at source; never a separate account debit.</p>
          <input
            className={inputClass}
            inputMode="decimal"
            value={withheld}
            onChange={(e) => setWithheld(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Net receipt = gross − withholding: {formatPaise(net)}
          </p>
        </Field>
      )}
      <Field label="Ledger effect">
        <p className="text-xs text-muted-foreground">Historical evidence posts nothing; funded creates a transaction; linked references an existing one.</p>
        <select
          className={inputClass}
          value={proceedsKind}
          onChange={(e) => setProceedsKind(e.target.value as InvestmentDistribution["proceeds"]["kind"])}
        >
          <option value="historical">Historical evidence only (no account movement)</option>
          <option value="funded">Post a new income/expense transaction</option>
          <option value="linked">Link an existing compatible transaction</option>
        </select>
      </Field>
      {(proceedsKind === "funded" || proceedsKind === "linked") && (
        <>
          <Field label="Account">
            <select className={inputClass} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Choose account</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          {proceedsKind === "linked" && (
            <Field label="Existing transaction">
              <select className={inputClass} value={transactionId} onChange={(e) => setTransactionId(e.target.value)}>
                <option value="">Choose transaction</option>
                {candidateTransactions.map((tx) => (
                  <option key={tx.id} value={tx.id}>
                    {tx.localDate} · {formatPaise(tx.amountMinor)} · {tx.note}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}
      {reinvest && kind === "cashDividend" && (
        <>
          <Field label="Reinvested units">
            <input
              className={inputClass}
              value={reinvestQty}
              onChange={(e) => setReinvestQty(e.target.value)}
            />
          </Field>
          <Field label="Price per unit (₹)">
            <input
              className={inputClass}
              inputMode="decimal"
              value={reinvestPrice}
              onChange={(e) => setReinvestPrice(e.target.value)}
            />
          </Field>
          <p className="text-xs text-muted-foreground">
            Reinvestment cost = dividend net (₹{formatPaise(net)}). No bank movement is fabricated.
          </p>
        </>
      )}
      <Field label="Reinvest dividend into units?">
        <p className="text-xs text-muted-foreground">Direct reinvestment acquires a lot without a bank credit or debit.</p>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={reinvest}
            onChange={(e) => setReinvest(e.target.checked)}
            disabled={kind !== "cashDividend"}
          />
          Reinvest the net receipt into a new acquisition lot
        </label>
        {kind !== "cashDividend" && reinvest && (
          <p className="text-xs text-destructive">Only cash dividends can be reinvested.</p>
        )}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          Review distribution
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
