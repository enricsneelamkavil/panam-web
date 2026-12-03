"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { LendingEntry, Person } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { outstandingMinor, personNetBalanceMinor } from "@/domain/services/lending";
import { peopleRepository } from "@/data/repositories/people";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useRepoContext } from "@/state/use-repo-context";

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

export function PeopleScreen() {
  const ctx = useRepoContext();
  const [people, setPeople] = useState<Person[]>([]); const [entries, setEntries] = useState<LendingEntry[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading"); const [reloadKey, setReloadKey] = useState(0);
  const [name, setName] = useState(""); const [query, setQuery] = useState(""); const [sort, setSort] = useState<"name" | "balance">("name");

  useEffect(() => { if (!ctx) return; let cancelled = false; async function run() { const [p, e] = await Promise.all([peopleRepository(ctx!).list(), lendingEntriesRepository(ctx!).list()]); if (cancelled) return; setPeople(p); setEntries(e); setStatus("ready"); } void run().catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx, reloadKey]);

  const rows = useMemo(() => {
    const filtered = people.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()));
    const withBal = filtered.map((p) => { const pe = entries.filter((e) => e.personId === p.id); return { p, balance: personNetBalanceMinor(pe), outstanding: outstandingMinor(pe), count: pe.length }; });
    withBal.sort((a, b) => sort === "balance" ? b.balance - a.balance : a.p.name.localeCompare(b.p.name));
    return withBal;
  }, [people, entries, query, sort]);

  async function addPerson() { if (!ctx || !name.trim()) return; await runUnitOfWork(ctx, (uow) => uow.people.create({ name: name.trim() })); setName(""); setReloadKey((k) => k + 1); }

  return (
    <section className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Lending</h1>
      <div className="flex flex-wrap gap-2"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Person name" /><Button onClick={() => void addPerson()}>Add person</Button></div>
      <div className="flex flex-wrap gap-2"><input className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people" /><select className={inputClass} value={sort} onChange={(e) => setSort(e.target.value as "name" | "balance")}><option value="name">Name</option><option value="balance">Balance</option></select></div>
      {status === "loading" ? <p>Loading…</p> : null}{status === "error" ? <p role="alert">People could not be loaded.</p> : null}
      {status === "ready" && people.length === 0 ? <p className="text-sm text-muted-foreground">No people. Add a person to start lending.</p> : null}
      {status === "ready" && people.length > 0 && rows.length === 0 ? <p className="text-sm text-muted-foreground">No people match.</p> : null}
      <ul className="space-y-2">{rows.map(({ p, balance, outstanding, count }) => (
        <li key={p.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <Link className="min-w-0 truncate font-medium underline" href={`/lending/detail/?id=${encodeURIComponent(p.id)}`}>{p.name}</Link>
          <span className="text-sm tabular-nums">{formatPaise(balance)} · outstanding {formatPaise(outstanding)} · {count}</span>
          <PersonActions person={p} ctx={ctx} onDone={() => setReloadKey((k) => k + 1)} />
        </li>
      ))}</ul>
    </section>
  );
}

function PersonActions({ person, ctx, onDone }: { person: Person; ctx: import("@/data/repositories/run").RepoContext | null; onDone: () => void }) {
  const [name, setName] = useState(person.name); const [editing, setEditing] = useState(false); const [confirm, setConfirm] = useState(false);
  async function save() { if (!ctx) return; await runUnitOfWork(ctx, (uow) => uow.people.update(person.id, { name: name.trim() })); setEditing(false); onDone(); }
  async function remove() { if (!ctx) return; await runUnitOfWork(ctx, (uow) => uow.people.remove(person.id)); onDone(); }
  if (editing) return <span className="flex gap-1"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /><Button size="sm" onClick={() => void save()}>Save</Button><Button size="sm" variant="outline" onClick={() => setEditing(false)}>Cancel</Button></span>;
  return <span className="flex gap-1">
    <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit</Button>
    {confirm ? <><Button size="sm" variant="destructive" onClick={() => void remove()}>Confirm delete</Button><Button size="sm" variant="outline" onClick={() => setConfirm(false)}>Cancel</Button></> : <Button size="sm" variant="outline" onClick={() => setConfirm(true)}>Delete</Button>}
  </span>;
}
