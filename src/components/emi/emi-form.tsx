"use client";

import { WorkspaceField as Field } from "../ui/workspace";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { CreditCardEMI, Account } from "@/domain/models/entities";
import { parseRupees, formatPaise } from "@/domain/money";
import { accountsRepository } from "@/data/repositories/accounts";
import { createEmiWithSchedule } from "@/data/repositories/emi-commands";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function EmiForm({
  mode,
  emi,
  cardId,
}: {
  mode: "create" | "edit";
  emi?: CreditCardEMI;
  cardId?: string;
}) {
  const ctx = useRepoContext();
  const router = useRouter();
  const [cards, setCards] = useState<Account[]>([]);
  const [name, setName] = useState(emi?.name ?? "");
  const [accountId, setAccountId] = useState(emi?.accountId ?? cardId ?? "");
  const [principal, setPrincipal] = useState(() =>
    emi ? (emi.principalAmountMinor / 100).toString() : "",
  );
  const [monthly, setMonthly] = useState(() =>
    emi ? (emi.monthlyAmountMinor / 100).toString() : "",
  );
  const [tenure, setTenure] = useState(() => (emi ? String(emi.tenureMonths) : ""));
  const [startDate, setStartDate] = useState(emi?.startDate ?? "");
  const [isActive, setIsActive] = useState(emi?.isActive ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ctx) return;
    accountsRepository(ctx)
      .list()
      .then((a) => setCards(a.filter((x) => x.type === "creditCard")))
      .catch(() => undefined);
  }, [ctx]);

  async function submit() {
    if (!ctx) return;
    setError(null);
    const p = parseRupees(principal === "" ? "0" : principal, { allowZero: true });
    if (!p.ok) {
      setError(p.error.message);
      return;
    }
    const m = parseRupees(monthly);
    if (!m.ok) {
      setError(m.error.message);
      return;
    }
    if (!startDate) {
      setError("Start date required.");
      return;
    }
    const tenureMonths = Number(tenure);
    if (!Number.isInteger(tenureMonths) || tenureMonths < 1) {
      setError("Tenure must be at least 1 month.");
      return;
    }
    setSaving(true);
    if (mode === "create") {
      const result = await createEmiWithSchedule(ctx, {
        name,
        principalAmountMinor: p.value,
        monthlyAmountMinor: m.value,
        tenureMonths,
        startDate,
        ...(accountId ? { accountId } : {}),
      });
      setSaving(false);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      router.push(`/emi/detail/?id=${encodeURIComponent(result.value.emi.id)}`);
    } else if (emi) {
      // Editing an existing EMI uses repository update; schedule regeneration safety recorded.
      await runUnitOfWork(ctx, (uow) =>
        uow.creditCardEMIs.update(emi.id, {
          name: name.trim(),
          principalAmountMinor: p.value,
          monthlyAmountMinor: m.value,
          tenureMonths,
          startDate,
          isActive,
          ...(accountId ? { accountId } : {}),
        }),
      );
      setSaving(false);
      router.push(`/emi/detail/?id=${encodeURIComponent(emi.id)}`);
    }
  }

  return (
    <section className="mx-auto w-full max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">{mode === "create" ? "New EMI" : "Edit EMI"}</h1>
      <p className="text-sm text-muted-foreground">
        Principal is informational; no auto card balance. All installments generated upfront
        monthly.
      </p>
      <Field label="Name">
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Credit card">
        <select
          className={inputClass}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">Select…</option>
          {cards.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Principal">
        <input
          className={inputClass}
          inputMode="decimal"
          value={principal}
          onChange={(e) => setPrincipal(e.target.value)}
        />
      </Field>
      <Field label="Monthly amount">
        <input
          className={inputClass}
          inputMode="decimal"
          value={monthly}
          onChange={(e) => setMonthly(e.target.value)}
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
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />{" "}
        Active
      </label>
      {mode === "edit" ? (
        <p className="text-xs text-muted-foreground">
          Current monthly {emi ? formatPaise(emi.monthlyAmountMinor) : ""}. Editing does not
          silently reverse linked transactions; schedule regeneration safety recorded.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button onClick={() => void submit()} disabled={saving}>
          {saving ? "Saving…" : mode === "create" ? "Create EMI" : "Save"}
        </Button>
        <Button asChild variant="outline">
          <Link href="/emi/">Cancel</Link>
        </Button>
      </div>
    </section>
  );
}
