"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type { LendingEntry, Person } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { outstandingMinor, personNetBalanceMinor } from "@/domain/services/lending";
import { peopleRepository } from "@/data/repositories/people";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { removeLendingEntry } from "@/data/repositories/lending-commands";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { parseRouteReference } from "@/lib/route-reference";
import { useRepoContext } from "@/state/use-repo-context";

const FIELDS = [{ key: "id", kind: "uuid", label: "person ID" }] as const;

export function PersonDetail() { return <Suspense fallback={<p>Loading…</p>}><Inner /></Suspense>; }

function Inner() {
  const ctx = useRepoContext(); const router = useRouter(); const search = useSearchParams().toString(); const reference = useMemo(() => parseRouteReference(search, FIELDS), [search]); const id = reference.status === "ok" ? reference.values.id : null;
  const [person, setPerson] = useState<Person | null>(null); const [entries, setEntries] = useState<LendingEntry[]>([]); const [status, setStatus] = useState<"loading" | "ready" | "not-found" | "error">("loading"); const [reloadKey, setReloadKey] = useState(0); const [confirmDelete, setConfirmDelete] = useState<string | null>(null); const [confirmPersonDelete, setConfirmPersonDelete] = useState(false);

  useEffect(() => { if (!ctx || !id) return; let cancelled = false; async function run() { const p = await peopleRepository(ctx!).get(id!); if (cancelled) return; if (!p) { setStatus("not-found"); return; } const e = await lendingEntriesRepository(ctx!).listByPerson(id!); if (cancelled) return; setPerson(p); setEntries(e.sort((a, b) => b.occurredAt - a.occurredAt)); setStatus("ready"); } void run().catch(() => { if (!cancelled) setStatus("error"); }); return () => { cancelled = true; }; }, [ctx, id, reloadKey]);

  if (reference.status !== "ok") return <p>Invalid person reference.</p>; if (status === "not-found") return <p>Person not found.</p>; if (status === "error") return <p role="alert">Person could not be loaded.</p>; if (!person) return <p>Loading…</p>;
  const net = personNetBalanceMinor(entries); const outstanding = outstandingMinor(entries);

  async function deleteEntry(entryId: string) { if (!ctx) return; await removeLendingEntry(ctx, entryId); setConfirmDelete(null); setReloadKey((k) => k + 1); }
  async function deletePerson() { if (!ctx || !person) return; await runUnitOfWork(ctx, (uow) => uow.people.remove(person.id)); router.push("/lending/"); }

  return (
    <section className="mx-auto w-full max-w-3xl space-y-4">
      <Button asChild variant="outline"><Link href="/lending/">Back</Link></Button>
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-semibold">{person.name}</h1><p className="text-sm text-muted-foreground">net {formatPaise(net)} (positive = they owe you) · outstanding {formatPaise(outstanding)}</p></div><div className="flex gap-2"><Button asChild variant="outline"><Link href={`/lending/detail/entry/new/?personId=${encodeURIComponent(person.id)}`}>Add entry</Link></Button><Button asChild variant="outline"><Link href={`/lending/detail/settle/?id=${encodeURIComponent(person.id)}`}>Settle up</Link></Button></div></div>
      {net === 0 ? <p className="text-sm text-muted-foreground">Settled.</p> : null}
      {entries.length === 0 ? <p className="text-sm text-muted-foreground">No lending history.</p> : <ul className="space-y-2">{entries.map((e) => (
        <li key={e.id} className="rounded border p-3 text-sm">
          <p className="font-medium">{e.kind} · {e.localDate} · {formatPaise(e.amountMinor)}</p><p className="text-muted-foreground">{e.note || "—"}</p>
          <div className="mt-1 flex flex-wrap gap-2 text-xs">
            {e.linkedTransactionId ? <Link className="underline" href={`/flow/detail/?id=${encodeURIComponent(e.linkedTransactionId)}`}>linked transaction</Link> : null}
            {e.sourceTransactionId ? <><Link className="underline" href={`/flow/detail/?id=${encodeURIComponent(e.sourceTransactionId)}`}>source transaction</Link><span>split-derived; read-only except amount/date/note</span></> : null}
            <Button size="sm" variant="outline" asChild><Link href={`/lending/detail/entry/edit/?id=${encodeURIComponent(e.id)}`}>Edit</Link></Button>
            {!e.sourceTransactionId ? (confirmDelete === e.id ? <><Button size="sm" variant="destructive" onClick={() => void deleteEntry(e.id)}>Confirm delete</Button><Button size="sm" variant="outline" onClick={() => setConfirmDelete(null)}>Cancel</Button></> : <Button size="sm" variant="outline" onClick={() => setConfirmDelete(e.id)}>Delete</Button>) : null}
          </div>
        </li>
      ))}</ul>}
      <div className="rounded border p-3">
        {confirmPersonDelete ? <div className="flex gap-2"><Button variant="destructive" onClick={() => void deletePerson()}>Confirm delete person</Button><Button variant="outline" onClick={() => setConfirmPersonDelete(false)}>Cancel</Button></div> : <Button variant="outline" onClick={() => setConfirmPersonDelete(true)}>Delete person</Button>}
        <p className="mt-1 text-xs text-muted-foreground">Cascades lending entries + split allocations; nullifies references; linked transactions not silently reversed.</p>
      </div>
    </section>
  );
}
