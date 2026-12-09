"use client";
import { useEffect, useMemo, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";

import { PageHeader, DataState, controlClass } from "../ui/finance";
import { ContextPanel } from "../ui/context-panel";
import { listClass, RecordLine } from "../ui/workspace";
import { Button } from "@/components/ui/button";
import type { LendingEntry, Person } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { outstandingMinor, personNetBalanceMinor } from "@/domain/services/lending";
import { peopleRepository } from "@/data/repositories/people";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useRepoContext } from "@/state/use-repo-context";
import { toAppError } from "@/lib/result";

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function PeopleScreen() {
  const ctx = useRepoContext();
  const [people, setPeople] = useState<Person[]>([]);
  const [entries, setEntries] = useState<LendingEntry[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [adding, setAdding] = useState(false);
  const [direction, setDirection] = useState("Everyone");
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState("");
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"name" | "balance">("name");

  useEffect(() => {
    if (!ctx) return;
    let cancelled = false;
    async function run() {
      const [p, e] = await Promise.all([
        peopleRepository(ctx!).list(),
        lendingEntriesRepository(ctx!).list(),
      ]);
      if (cancelled) return;
      setPeople(p);
      setEntries(e);
      setStatus("ready");
    }
    void run().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [ctx, reloadKey]);

  const rows = useMemo(() => {
    const filtered = people.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()));
    const withBal = filtered.map((p) => {
      const pe = entries.filter((e) => e.personId === p.id);
      return {
        p,
        balance: personNetBalanceMinor(pe),
        outstanding: outstandingMinor(pe),
        count: pe.length,
      };
    });
    withBal.sort((a, b) =>
      sort === "balance" ? b.balance - a.balance : a.p.name.localeCompare(b.p.name),
    );
    return withBal.filter(
      (r) =>
        direction === "Everyone" ||
        (direction === "Owe you"
          ? r.balance > 0
          : direction === "You owe"
            ? r.balance < 0
            : r.balance === 0),
    );
  }, [people, entries, query, sort, direction]);

  async function addPerson() {
    if (!ctx || !name.trim() || saving) return;
    setSaving(true);
    try {
      await runUnitOfWork(ctx, (uow) => uow.people.create({ name: name.trim() }));
      setName("");
      setAdding(false);
      setReloadKey((k) => k + 1);
    } catch {
      setAddError("Could not save this person.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="space-y-5">
      <PageHeader title="People" context="Lending & borrowing">
        <Button
          onClick={() => {
            setAdding(true);
            setAddError("");
          }}
        >
          Add person
        </Button>
      </PageHeader>
      {adding && (
        <ContextPanel title="Add person" onClose={() => setAdding(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void addPerson();
            }}
          >
            <label className="block space-y-1 text-sm">
              Person name
              <input
                className={inputClass}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </label>
            {addError && <p role="alert">{addError}</p>}
            <Button disabled={saving || !ctx}>Save person</Button>
          </form>
        </ContextPanel>
      )}
      <div className="flex flex-wrap gap-1 border-b pb-2">
        {["Everyone", "Owe you", "You owe", "Settled"].map((d) => (
          <Button
            size="sm"
            key={d}
            aria-pressed={direction === d}
            variant={direction === d ? "secondary" : "outline"}
            onClick={() => setDirection(d)}
          >
            {d}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          className={controlClass}
          aria-label="Search people"
          placeholder="Find a person"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          className={controlClass}
          aria-label="Sort people"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="name">Name</option>
          <option value="balance">Balance</option>
        </select>
      </div>
      {status !== "ready" ? (
        <DataState
          error={status === "error"}
          message={status === "error" ? "People could not be loaded." : "Loading people…"}
        />
      ) : !rows.length ? (
        <DataState
          message={
            people.length
              ? "No people match this view."
              : "Add someone to record what you lend, borrow or repay."
          }
        />
      ) : (
        <ul className={listClass}>
          {rows.map(({ p, balance, outstanding, count }) => (
            <li key={p.id}>
              <RecordLine
                href={`/lending/detail/?id=${p.id}`}
                title={p.name}
                description={`${count} ${count === 1 ? "entry" : "entries"}`}
                amount={formatPaise(outstanding)}
                caption={balance > 0 ? "Owes you" : balance < 0 ? "You owe" : "Settled"}
                actions={
                  <PersonActions person={p} ctx={ctx} onDone={() => setReloadKey((k) => k + 1)} />
                }
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PersonActions({
  person,
  ctx,
  onDone,
}: {
  person: Person;
  ctx: import("@/data/repositories/run").RepoContext | null;
  onDone: () => void;
}) {
  const [name, setName] = useState(person.name);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!ctx || saving) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    setError("");
    try {
      await runUnitOfWork(ctx, (uow) => uow.people.update(person.id, { name: trimmed }));
      setEditing(false);
      onDone();
    } catch (thrown) {
      setError(
        toAppError(thrown, {
          kind: "storage",
          code: "person.update-failed",
          message: "Could not save this person. No records were changed.",
        }).message,
      );
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!ctx || deleting) return;
    setDeleting(true);
    setError("");
    try {
      await runUnitOfWork(ctx, (uow) => uow.people.remove(person.id));
      setConfirm(false);
      onDone();
    } catch (thrown) {
      setError(
        toAppError(thrown, {
          kind: "storage",
          code: "person.delete-failed",
          message: "Could not delete this person. No records were changed.",
        }).message,
      );
    } finally {
      setDeleting(false);
    }
  }

  function stopRowNavigation(event: React.MouseEvent) {
    event.stopPropagation();
    event.preventDefault();
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Edit"
          title="Edit"
          onClick={(event) => {
            stopRowNavigation(event);
            setName(person.name);
            setEditing(true);
            setConfirm(false);
            setError("");
          }}
        >
          <Pencil className="size-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Delete"
          title="Delete"
          onClick={(event) => {
            stopRowNavigation(event);
            setConfirm(true);
            setEditing(false);
            setError("");
          }}
        >
          <Trash2 className="size-4" aria-hidden="true" />
        </Button>
      </div>
      {editing ? (
        <ContextPanel
          title="Edit person"
          onClose={() => {
            setEditing(false);
            setName(person.name);
            setError("");
          }}
        >
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className="block space-y-1 text-sm">
              Person name
              <input
                className={inputClass}
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </label>
            {error ? <p role="alert">{error}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={saving || !ctx || !name.trim()}>
                {saving ? "Saving…" : "Save"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setEditing(false);
                  setName(person.name);
                  setError("");
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        </ContextPanel>
      ) : null}
      {confirm ? (
        <ContextPanel title="Delete person" onClose={() => setConfirm(false)}>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Confirm delete this person?</p>
            {error ? <p role="alert">{error}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                disabled={deleting}
                onClick={() => void remove()}
              >
                {deleting ? "Deleting…" : "Confirm delete"}
              </Button>
              <Button type="button" variant="outline" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </ContextPanel>
      ) : error ? (
        <span role="alert" className="max-w-56 text-right text-xs break-words text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}
