"use client";
import { WorkspaceField as Field } from "../ui/workspace";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type {
  Account,
  Cadence,
  Category,
  Person,
  RecurringPayment,
} from "@/domain/models/entities";
import { parseRupees } from "@/domain/money";
import { accountsRepository } from "@/data/repositories/accounts";
import { categoriesRepository } from "@/data/repositories/categories";
import { peopleRepository } from "@/data/repositories/people";
import {
  createRecurringWithSchedule,
  updateRecurringWithRegen,
} from "@/data/repositories/recurring-commands";
import { toLocalDate } from "@/domain/dates";
import { useRepoContext } from "@/state/use-repo-context";

const CADENCES: Cadence[] = ["daily", "monthly", "quarterly", "halfYearly", "yearly"];
const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function RecurringForm({
  mode,
  payment,
}: {
  mode: "create" | "edit";
  payment?: RecurringPayment;
}) {
  const ctx = useRepoContext();
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [name, setName] = useState(payment?.name ?? "");
  const [amount, setAmount] = useState(() =>
    payment ? (payment.expectedAmountMinor / 100).toString() : "",
  );
  const [cadence, setCadence] = useState<Cadence>(payment?.cadence ?? "monthly");
  const [startDate, setStartDate] = useState(payment?.startDate ?? "");
  const [categoryId, setCategoryId] = useState(payment?.categoryId ?? "");
  const [accountId, setAccountId] = useState(payment?.accountId ?? "");
  const [isSubscription, setIsSubscription] = useState(payment?.isSubscription ?? false);
  const [isNecessary, setIsNecessary] = useState(payment?.isNecessary ?? false);
  const [isActive, setIsActive] = useState(payment?.isActive ?? true);
  const [autopayEnabled, setAutopayEnabled] = useState(payment?.autopayEnabled ?? false);
  const [isIncome, setIsIncome] = useState(payment?.isIncome ?? false);
  const [personId, setPersonId] = useState(payment?.personId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ctx) return;
    Promise.all([
      accountsRepository(ctx).list(),
      categoriesRepository(ctx).list(),
      peopleRepository(ctx).list(),
    ])
      .then(([a, c, p]) => {
        setAccounts(a);
        setCategories(c);
        setPeople(p);
      })
      .catch(() => undefined);
  }, [ctx]);

  async function submit() {
    if (!ctx) return;
    setError(null);
    const amt = parseRupees(amount);
    if (!amt.ok) {
      setError(amt.error.message);
      return;
    }
    if (!name.trim()) {
      setError("Name required.");
      return;
    }
    setSaving(true);
    const today = toLocalDate(ctx.now());
    if (mode === "create") {
      const r = await createRecurringWithSchedule(
        ctx,
        {
          name,
          expectedAmountMinor: amt.value,
          cadence,
          startDate,
          ...(categoryId ? { categoryId } : {}),
          ...(accountId ? { accountId } : {}),
          isSubscription,
          isNecessary,
          isActive,
          autopayEnabled,
          isIncome,
          ...(personId ? { personId } : {}),
        },
        today,
      );
      setSaving(false);
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      router.push(`/recurring/detail/?id=${encodeURIComponent(r.value.payment.id)}`);
    } else if (payment) {
      const r = await updateRecurringWithRegen(
        ctx,
        payment.id,
        {
          name: name.trim(),
          expectedAmountMinor: amt.value,
          cadence,
          startDate,
          isSubscription,
          isNecessary,
          isActive,
          autopayEnabled,
          isIncome,
          ...(categoryId ? { categoryId } : {}),
          ...(accountId ? { accountId } : {}),
          ...(personId ? { personId } : {}),
        },
        today,
      );
      setSaving(false);
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      router.push(`/recurring/detail/?id=${encodeURIComponent(payment.id)}`);
    }
  }

  return (
    <section className="mx-auto w-full max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">
        {mode === "create" ? "Add recurring" : "Edit recurring"}
      </h1>
      <Field label="Name">
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Amount">
        <input
          className={inputClass}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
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
      <Field label="Start date">
        <input
          type="date"
          className={inputClass}
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={isIncome} onChange={(e) => setIsIncome(e.target.checked)} />{" "}
        Incoming money (credits the account)
      </label>
      <Field label="Category">
        <select
          className={inputClass}
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
        >
          <option value="">None</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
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
      <details className="space-y-3 border-y py-3">
        <summary className="cursor-pointer text-sm">Subscription, autopay & other options</summary>
        <Field label="Related person (optional)">
          <select
            className={inputClass}
            value={personId}
            onChange={(e) => setPersonId(e.target.value)}
          >
            <option value="">None</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={isSubscription}
            onChange={(e) => setIsSubscription(e.target.checked)}
          />{" "}
          Subscription
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={isNecessary}
            onChange={(e) => setIsNecessary(e.target.checked)}
          />{" "}
          Necessary (only meaningful for subscriptions)
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
          />{" "}
          Active
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={autopayEnabled}
            onChange={(e) => setAutopayEnabled(e.target.checked)}
          />{" "}
          Autopay (on-open; no closed-tab)
        </label>
      </details>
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
          <Link href="/recurring/">Cancel</Link>
        </Button>
      </div>
    </section>
  );
}
