"use client";
import { WorkspaceField as Field } from "../ui/workspace";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Account, Loan } from "@/domain/models/entities";
import { parseRupees } from "@/domain/money";
import { accountsRepository } from "@/data/repositories/accounts";
import {
  createLoanWithSchedule,
  updateLoanPreservingPaid,
} from "@/data/repositories/loan-commands";
import { useRepoContext } from "@/state/use-repo-context";
const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function LoanForm({ mode, loan }: { mode: "create" | "edit"; loan?: Loan }) {
  const ctx = useRepoContext();
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [name, setName] = useState(loan?.name ?? "");
  const [principal, setPrincipal] = useState(() =>
    loan ? (loan.principalAmountMinor / 100).toString() : "",
  );
  const [emi, setEmi] = useState(() => (loan ? (loan.emiAmountMinor / 100).toString() : ""));
  const [interestRate, setInterestRate] = useState(() =>
    loan?.interestRate !== undefined ? String(loan.interestRate) : "",
  );
  const [tenure, setTenure] = useState(() => (loan ? String(loan.tenureMonths) : ""));
  const [startDate, setStartDate] = useState(loan?.startDate ?? "");
  const [accountId, setAccountId] = useState(loan?.accountId ?? "");
  const [isActive, setIsActive] = useState(loan?.isActive ?? true);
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
    const p = parseRupees(principal === "" ? "0" : principal, { allowZero: true });
    if (!p.ok) {
      setError(p.error.message);
      return;
    }
    const e = parseRupees(emi);
    if (!e.ok) {
      setError(e.error.message);
      return;
    }
    const tenureMonths = Number(tenure);
    if (!Number.isInteger(tenureMonths) || tenureMonths < 1) {
      setError("Tenure must be at least 1.");
      return;
    }
    if (!startDate) {
      setError("Start date required.");
      return;
    }
    const interest = interestRate.trim() === "" ? undefined : Number(interestRate);
    if (interest !== undefined && !Number.isFinite(interest)) {
      setError("Interest must be numeric.");
      return;
    }
    setSaving(true);
    if (mode === "create") {
      const r = await createLoanWithSchedule(ctx, {
        name,
        principalAmountMinor: p.value,
        emiAmountMinor: e.value,
        tenureMonths,
        startDate,
        ...(interest !== undefined ? { interestRate: interest } : {}),
        ...(accountId ? { accountId } : {}),
      });
      setSaving(false);
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      router.push(`/loans/detail/?id=${encodeURIComponent(r.value.loan.id)}`);
    } else if (loan) {
      const r = await updateLoanPreservingPaid(ctx, loan.id, {
        name: name.trim(),
        principalAmountMinor: p.value,
        emiAmountMinor: e.value,
        tenureMonths,
        startDate,
        isActive,
        ...(interest !== undefined ? { interestRate: interest } : {}),
        ...(accountId ? { accountId } : {}),
      });
      setSaving(false);
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      router.push(`/loans/detail/?id=${encodeURIComponent(loan.id)}`);
    }
  }
  return (
    <section className="mx-auto w-full max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">{mode === "create" ? "Add loan" : "Edit loan"}</h1>
      <Field label="Name">
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Principal">
        <input
          className={inputClass}
          inputMode="decimal"
          value={principal}
          onChange={(e) => setPrincipal(e.target.value)}
        />
      </Field>
      <Field label="Interest rate (informational only; no amortization)">
        <input
          className={inputClass}
          inputMode="decimal"
          value={interestRate}
          onChange={(e) => setInterestRate(e.target.value)}
        />
      </Field>
      <Field label="Monthly payment (EMI)">
        <input
          className={inputClass}
          inputMode="decimal"
          value={emi}
          onChange={(e) => setEmi(e.target.value)}
        />
      </Field>
      <Field label="Tenure months">
        <input
          className={inputClass}
          inputMode="numeric"
          value={tenure}
          onChange={(e) => setTenure(e.target.value)}
        />
      </Field>
      <Field label="Start date">
        <input
          type="date"
          className={inputClass}
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
        />
      </Field>
      <Field label="Payment account">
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
        <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />{" "}
        Active
      </label>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button onClick={() => void submit()} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
        <Button asChild variant="outline">
          <Link href="/loans/">Cancel</Link>
        </Button>
      </div>
    </section>
  );
}
