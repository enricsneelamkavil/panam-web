"use client";
import { WorkspaceField as Field } from "../ui/workspace";
import { BackButton } from "@/components/ui/back-button";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Account, Person } from "@/domain/models/entities";
import { parseRupees } from "@/domain/money";
import { startOfLocalDayInstant, toLocalDate } from "@/domain/dates";
import { personNetBalanceMinor, outstandingMinor } from "@/domain/services/lending";
import { accountsRepository } from "@/data/repositories/accounts";
import { peopleRepository } from "@/data/repositories/people";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { settleUpAtomic } from "@/data/repositories/lending-commands";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";
import { useDisplayAmount } from "@/components/ui/use-display-amount";

const FIELDS = [{ key: "id", kind: "uuid", label: "person ID" }] as const;
const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function SettleUp(actions: Partial<import("../ui/workspace").PanelActions>) {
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
  const [person, setPerson] = useState<Person | null>(null);
  const [net, setNet] = useState(0);
  const displayAmount = useDisplayAmount();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [note, setNote] = useState("Settle up");
  const [localDate, setLocalDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ctx || !id) return;
    let cancelled = false;
    async function run() {
      const p = await peopleRepository(ctx!).get(id!);
      const entries = await lendingEntriesRepository(ctx!).listByPerson(id!);
      const accts = await accountsRepository(ctx!).list();
      if (cancelled) return;
      setPerson(p);
      if (!p) throw new Error("Person not found");
      setNet(personNetBalanceMinor(entries));
      setAccounts(accts);
      setAmount((outstandingMinor(entries) / 100).toString());
      setLocalDate(toLocalDate(ctx!.now()));
    }
    void run().catch(() => {
      if (!cancelled) setLoadError(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, id]);

  if (reference.status !== "ok" || !id) return <p>Invalid reference.</p>;
  if (loadError)
    return (
      <p role="alert">Could not load this person’s balances. Close and reopen to try again.</p>
    );
  if (!person) return <p>Loading…</p>;

  async function submit() {
    if (!ctx || !id) return;
    setError(null);
    const amt = parseRupees(amount);
    if (!amt.ok) {
      setError(amt.error.message);
      return;
    }
    if (!accountId) {
      setError("Select an account.");
      return;
    }
    setSaving(true);
    const result = await settleUpAtomic(ctx, {
      personId: id,
      netBalanceMinor: net,
      amountMinor: amt.value,
      occurredAt: startOfLocalDayInstant(localDate),
      localDate,
      note,
      accountId,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (onSaved) onSaved();
    else router.push(`/lending/detail/?id=${encodeURIComponent(id)}`);
  }

  return (
    <section className={`w-full space-y-4`}>
      <h1 className="text-2xl font-semibold">Settle up — {person.name}</h1>
      <p className="text-sm text-muted-foreground">
        {net > 0 ? `${person.name} owes you` : net < 0 ? `You owe ${person.name}` : "Settled"}:{" "}
        {displayAmount(Math.abs(net))}. Enter the full balance or a partial repayment.
      </p>
      <Field label="Amount">
        <input
          className={inputClass}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
      <Field label="Account">
        <select
          className={inputClass}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">Select…</option>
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
          value={localDate}
          onChange={(e) => setLocalDate(e.target.value)}
        />
      </Field>
      <Field label="Note">
        <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        {!confirm ? (
          <Button onClick={() => setConfirm(true)}>
            {net > 0 ? "Review money received" : "Review repayment"}
          </Button>
        ) : (
          <>
            <Button onClick={() => void submit()} disabled={saving}>
              Confirm settlement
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
            <BackButton href={`/lending/detail/?id=${encodeURIComponent(id)}`} label="Back to person" />
          </Button>
        )}
      </div>
    </section>
  );
}
