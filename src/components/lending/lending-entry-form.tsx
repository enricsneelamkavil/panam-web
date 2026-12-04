"use client";
import { WorkspaceField as Field } from "../ui/workspace";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Account, LendingEntry, LendingKind, Person } from "@/domain/models/entities";
import { parseRupees } from "@/domain/money";
import { toLocalDate, startOfLocalDayInstant } from "@/domain/dates";
import { accountsRepository } from "@/data/repositories/accounts";
import { peopleRepository } from "@/data/repositories/people";
import { recordLendingEntry } from "@/data/repositories/lending-commands";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useRepoContext } from "@/state/use-repo-context";

const KINDS: LendingKind[] = ["lent", "repaymentReceived", "borrowed", "repaymentMade"];
export const KIND_LABEL: Record<LendingKind, string> = {
  lent: "Lent",
  repaymentReceived: "Repayment received",
  borrowed: "Borrowed",
  repaymentMade: "Repayment made",
};
const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function LendingEntryForm({
  mode,
  entry,
  personId,
  onSaved,
  onCancel,
}: { mode: "create" | "edit"; entry?: LendingEntry; personId?: string } & Partial<
  import("../ui/workspace").PanelActions
>) {
  const ctx = useRepoContext();
  const router = useRouter();
  const [people, setPeople] = useState<Person[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const splitDerived = Boolean(entry?.sourceTransactionId);
  const [kind, setKind] = useState<LendingKind>(entry?.kind ?? "lent");
  const [person, setPerson] = useState(entry?.personId ?? personId ?? "");
  const [amount, setAmount] = useState(() => (entry ? (entry.amountMinor / 100).toString() : ""));
  const [localDate, setLocalDate] = useState(() => entry?.localDate ?? toLocalDate(Date.now()));
  const [note, setNote] = useState(entry?.note ?? "");
  const [accountId, setAccountId] = useState("");
  const [newPersonName, setNewPersonName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ctx) return;
    Promise.all([peopleRepository(ctx).list(), accountsRepository(ctx).list()])
      .then(([p, a]) => {
        setPeople(p);
        setAccounts(a);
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
    if (!localDate) {
      setError("Date required.");
      return;
    }
    setSaving(true);
    if (mode === "create") {
      let personId = person;
      if (!personId) {
        if (!newPersonName.trim()) {
          setError("Select or create a person.");
          setSaving(false);
          return;
        }
        const created = await runUnitOfWork(ctx, (uow) =>
          uow.people.create({ name: newPersonName.trim() }),
        );
        personId = created.id;
      }
      const result = await recordLendingEntry(ctx, {
        kind,
        amountMinor: amt.value,
        personId,
        occurredAt: startOfLocalDayInstant(localDate),
        localDate,
        note,
        ...(accountId ? { accountId } : {}),
      });
      setSaving(false);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (onSaved) onSaved();
      else router.push(`/lending/detail/?id=${encodeURIComponent(personId)}`);
    } else if (entry) {
      if (splitDerived) {
        // read-only except amount/date/note
        await runUnitOfWork(ctx, async (uow) => {
          await uow.lendingEntries.update(entry.id, {
            amountMinor: amt.value,
            localDate,
            note,
            occurredAt: startOfLocalDayInstant(localDate),
          });
          if (entry.linkedTransactionId)
            await uow.transactions.update(entry.linkedTransactionId, {
              amountMinor: amt.value,
              localDate,
              occurredAt: startOfLocalDayInstant(localDate),
              note,
            });
          await uow.rebuildEvents();
        });
      } else {
        await runUnitOfWork(ctx, async (uow) => {
          await uow.lendingEntries.update(entry.id, {
            kind,
            amountMinor: amt.value,
            localDate,
            note,
            occurredAt: startOfLocalDayInstant(localDate),
          });
          if (entry.linkedTransactionId)
            await uow.transactions.update(entry.linkedTransactionId, {
              amountMinor: amt.value,
              localDate,
              occurredAt: startOfLocalDayInstant(localDate),
              note,
            });
          await uow.rebuildEvents();
        });
      }
      setSaving(false);
      if (onSaved) onSaved();
      else router.push(`/lending/detail/?id=${encodeURIComponent(entry.personId ?? person)}`);
    }
  }

  return (
    <section className={`w-full max-w-2xl space-y-4 ${onSaved && onCancel ? "mx-auto" : ""}`}>
      {!onSaved && (
        <h1 className="text-2xl font-semibold">
          {mode === "create" ? "Add lending entry" : "Edit lending entry"}
        </h1>
      )}
      {splitDerived ? (
        <p className="text-sm text-muted-foreground">
          This person and share come from a shared expense. You can edit the amount, date and note;
          adjust sharing in the original transaction.
        </p>
      ) : null}
      <Field label="Kind">
        <select
          className={inputClass}
          value={kind}
          disabled={splitDerived}
          onChange={(e) => setKind(e.target.value as LendingKind)}
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Person">
        <select
          className={inputClass}
          value={person}
          disabled={splitDerived}
          onChange={(e) => setPerson(e.target.value)}
        >
          <option value="">Select…</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {mode === "create" ? (
          <input
            className={`${inputClass} mt-1`}
            value={newPersonName}
            onChange={(e) => setNewPersonName(e.target.value)}
            placeholder="Or new person name"
          />
        ) : null}
      </Field>
      <Field label="Amount">
        <input
          className={inputClass}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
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
      {mode === "create" ? (
        <Field label="Account (optional; creates linked transaction)">
          <select
            className={inputClass}
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">No account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {entry?.linkedTransactionId ? (
        <p className="text-xs">
          <Link
            className="underline"
            href={`/flow/detail/?id=${encodeURIComponent(entry.linkedTransactionId)}`}
          >
            original transaction
          </Link>
        </p>
      ) : null}
      {entry?.sourceTransactionId ? (
        <p className="text-xs">
          <Link
            className="underline"
            href={`/flow/detail/?id=${encodeURIComponent(entry.sourceTransactionId)}`}
          >
            source transaction
          </Link>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button onClick={() => void submit()} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
        {onCancel ? (
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        ) : (
          <Button asChild variant="outline">
            <Link href="/lending/">Cancel</Link>
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Repayments settle a balance without counting as ordinary income or spending.
      </p>
    </section>
  );
}
