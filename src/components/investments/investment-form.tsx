"use client";
import { WorkspaceField as Field } from "../ui/workspace";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { instrumentLabel } from "./instrument-label";
import { Button } from "@/components/ui/button";
import type { Account, Cadence, InstrumentType, Investment } from "@/domain/models/entities";
import { normalizeIsin, normalizeSymbol } from "@/domain/import/securityIdentity";
import { parseRupees } from "@/domain/money";
import { toLocalDate } from "@/domain/dates";
import { investmentMarketValue } from "@/domain/services/investment";
import { valuationSnapshot } from "@/domain/services/investment-valuation";
import { accountsRepository } from "@/data/repositories/accounts";
import {
  createInvestmentWithSchedule,
  updateInvestmentPreservingPaid,
} from "@/data/repositories/investment-commands";
import { useRepoContext } from "@/state/use-repo-context";
const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";
const INSTRUMENTS: InstrumentType[] = [
  "mutualFund",
  "stock",
  "epf",
  "gold",
  "silver",
  "chitFund",
  "recurringDeposit",
  "platinum",
  "other",
];
const CADENCES: Cadence[] = ["daily", "monthly", "quarterly", "halfYearly", "yearly"];

export function InvestmentForm({
  mode,
  investment,
  onSaved,
  onCancel,
}: { mode: "create" | "edit"; investment?: Investment } & Partial<
  import("../ui/workspace").PanelActions
>) {
  const ctx = useRepoContext();
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [instrumentType, setInstrumentType] = useState<InstrumentType>(
    investment?.instrumentType ?? "mutualFund",
  );
  const [name, setName] = useState(investment?.name ?? "");
  const [amount, setAmount] = useState(() =>
    investment ? (investment.amountMinor / 100).toString() : "",
  );
  const [date, setDate] = useState(investment?.date ?? "");
  const [note, setNote] = useState(investment?.note ?? "");
  const [accountId, setAccountId] = useState(investment?.accountId ?? "");
  const [isRecurring, setIsRecurring] = useState(investment?.isRecurring ?? false);
  const [cadence, setCadence] = useState<Cadence>(investment?.cadence ?? "monthly");
  const [isActive, setIsActive] = useState(investment?.isActive ?? true);
  const [isPaused, setIsPaused] = useState(investment?.isPaused ?? false);
  const [autopayEnabled, setAutopayEnabled] = useState(investment?.autopayEnabled ?? false);
  const [priorAmount, setPriorAmount] = useState(() =>
    investment ? (investment.priorAmountMinor / 100).toString() : "0",
  );
  const [{ currentValue, lastValuationDate }, setValuation] = useState(() => {
    let value = investment?.currentValueMinor;
    let date = investment?.lastValuationDate;
    if (investment?.transfers?.length) {
      const today = toLocalDate(ctx?.now() ?? Date.now());
      value = investmentMarketValue(investment, today);
      date = value === undefined ? undefined : valuationSnapshot(investment, today).lastValuationDate;
    }
    return {
      currentValue: value === undefined ? "" : (value / 100).toString(),
      lastValuationDate: date ?? "",
    };
  });
  const [upstoxHoldingName, setUpstoxHoldingName] = useState(investment?.upstoxHoldingName ?? "");
  const [isin, setIsin] = useState(investment?.isin ?? "");
  const [symbol, setSymbol] = useState(investment?.symbol ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!ctx) return;
    accountsRepository(ctx)
      .list()
      .then(setAccounts)
      .catch(() => undefined);
  }, [ctx]);
  async function submit() {
    if (!ctx) return;
    const amt = parseRupees(amount === "" ? "0" : amount, { allowZero: true });
    if (!amt.ok) {
      setError(amt.error.message);
      return;
    }
    const prior = parseRupees(priorAmount === "" ? "0" : priorAmount, { allowZero: true });
    if (!prior.ok) {
      setError(prior.error.message);
      return;
    }
    let current: number | undefined;
    if (currentValue.trim() !== "") {
      const c = parseRupees(currentValue, { allowZero: true });
      if (!c.ok) {
        setError(c.error.message);
        return;
      }
      current = c.value;
    }
    if (!name.trim()) {
      setError("Name required.");
      return;
    }
    const normalizedIsin = normalizeIsin(isin);
    if (isin.trim() !== "" && normalizedIsin === null) {
      setError("Invalid ISIN.");
      return;
    }
    const normalizedSymbol = normalizeSymbol(symbol);
    if (symbol.trim() !== "" && normalizedSymbol === null) {
      setError("Invalid symbol.");
      return;
    }
    if (!date) {
      setError("Start date required.");
      return;
    }
    setSaving(true);
    const today = toLocalDate(ctx.now());
    if (mode === "create") {
      const r = await createInvestmentWithSchedule(
        ctx,
        {
          instrumentType,
          name,
          amountMinor: amt.value,
          date,
          note,
          ...(accountId ? { accountId } : {}),
          isRecurring,
          ...(isRecurring ? { cadence } : {}),
          isActive,
          isPaused,
          autopayEnabled,
          priorAmountMinor: prior.value,
          ...(current !== undefined ? { currentValueMinor: current } : {}),
          ...(lastValuationDate ? { lastValuationDate } : {}),
          ...(upstoxHoldingName.trim() ? { upstoxHoldingName: upstoxHoldingName.trim() } : {}),
          ...(normalizedIsin ? { isin: normalizedIsin } : {}),
          ...(normalizedSymbol ? { symbol: normalizedSymbol } : {}),
        },
        today,
      );
      setSaving(false);
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      if (onSaved) onSaved();
      else router.push(`/investments/detail/?id=${encodeURIComponent(r.value.investment.id)}`);
    } else if (investment) {
      const r = await updateInvestmentPreservingPaid(
        ctx,
        investment.id,
        {
          instrumentType,
          name: name.trim(),
          amountMinor: amt.value,
          date,
          note,
          ...(accountId ? { accountId } : {}),
          isRecurring,
          ...(isRecurring ? { cadence } : {}),
          isActive,
          isPaused,
          autopayEnabled,
          priorAmountMinor: prior.value,
          ...(current !== undefined ? { currentValueMinor: current } : {}),
          ...(lastValuationDate ? { lastValuationDate } : {}),
          ...(upstoxHoldingName.trim() ? { upstoxHoldingName: upstoxHoldingName.trim() } : {}),
          // Edit mode: keys are always present so an emptied field explicitly
          // clears the stored identifier (undefined) rather than leaving the
          // previous value in place through patch-merge semantics.
          isin: normalizedIsin ?? undefined,
          symbol: normalizedSymbol ?? undefined,
        },
        today,
      );
      setSaving(false);
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      if (onSaved) onSaved();
      else router.push(`/investments/detail/?id=${encodeURIComponent(investment.id)}`);
    }
  }
  return (
    <section className="w-full space-y-4">
      {!onSaved && (
        <h1 className="text-2xl font-semibold">
          {mode === "create" ? "Add investment" : "Edit investment"}
        </h1>
      )}
      <Field label="Instrument">
        <select
          className={inputClass}
          value={instrumentType}
          onChange={(e) => setInstrumentType(e.target.value as InstrumentType)}
        >
          {INSTRUMENTS.map((i) => (
            <option key={i} value={i}>
              {instrumentLabel[i]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Name">
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Amount / contribution">
        <input
          className={inputClass}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
      <Field label="Start date">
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
      <Field label="Account">
        <select
          className={inputClass}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">None</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={isRecurring}
          onChange={(e) => setIsRecurring(e.target.checked)}
        />{" "}
        Recurring / SIP
      </label>
      {isRecurring ? (
        <>
          <Field label="Cadence">
            <select
              className={inputClass}
              value={cadence}
              onChange={(e) => setCadence(e.target.value as Cadence)}
            >
              {CADENCES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Prior amount invested">
            <input
              className={inputClass}
              inputMode="decimal"
              value={priorAmount}
              onChange={(e) => setPriorAmount(e.target.value)}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={autopayEnabled}
              onChange={(e) => setAutopayEnabled(e.target.checked)}
            />{" "}
            Autopay on-open (no background)
          </label>
        </>
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />{" "}
        Active
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={isPaused} onChange={(e) => setIsPaused(e.target.checked)} />{" "}
        Paused
      </label>
      <details open={mode === "edit"} className="space-y-3 border-y py-3">
        <summary className="cursor-pointer text-sm font-medium">Valuation & matching</summary>
        <Field label="Current value (optional; only confirmed valuation)">
          <input
            className={inputClass}
            inputMode="decimal"
            value={currentValue}
            onChange={(e) => setValuation({ currentValue: e.target.value, lastValuationDate })}
          />
        </Field>
        <Field label="Last valuation date">
          <input
            type="date"
            className={inputClass}
            value={lastValuationDate}
            onChange={(e) => setValuation({ currentValue, lastValuationDate: e.target.value })}
          />
        </Field>
        <Field label="Holding name for statement matching">
          <input
            className={inputClass}
            value={upstoxHoldingName}
            onChange={(e) => setUpstoxHoldingName(e.target.value)}
          />
        </Field>
        <Field label="ISIN (optional security identifier)">
          <input
            className={inputClass}
            value={isin}
            onChange={(e) => setIsin(e.target.value)}
          />
        </Field>
        <Field label="Symbol / ticker (optional)">
          <input
            className={inputClass}
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
          />
        </Field>
        <p className="text-xs text-muted-foreground">
          Enter a confirmed valuation separately from contributions. Prices are not live.
        </p>
      </details>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button onClick={() => void submit()} disabled={saving || !name.trim() || !date}>
          {saving ? "Saving…" : "Save"}
        </Button>
        {onCancel ? (
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        ) : (
          <Button asChild variant="outline">
            <Link href="/investments/">Cancel</Link>
          </Button>
        )}
      </div>
    </section>
  );
}
