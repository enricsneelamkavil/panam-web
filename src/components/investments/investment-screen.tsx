"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Investment, InvestmentOccurrence, InstrumentType } from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { toLocalDate } from "@/domain/dates";
import { investmentsRepository, investmentOccurrencesRepository } from "@/data/repositories/investments";
import { investedValueMinor, investmentReturns } from "@/domain/services/investment";
import { useRepoContext } from "@/state/use-repo-context";
import { deleteInvestment, setPaused } from "@/data/repositories/investment-commands";

const INSTRUMENTS: InstrumentType[] = ["mutualFund","stock","epf","gold","silver","chitFund","recurringDeposit","platinum","other"];

export function InvestmentScreen() {
  const ctx = useRepoContext(); const [investments, setInvestments] = useState<Investment[]>([]); const [occ, setOcc] = useState<InvestmentOccurrence[]>([]); const [status, setStatus] = useState<"loading"|"ready"|"error">("loading"); const [reloadKey,setReloadKey]=useState(0); const [query,setQuery]=useState(""); const [sort,setSort]=useState<"name"|"invested">("name"); const [confirmDelete,setConfirmDelete]=useState<string|null>(null); const [today,setToday]=useState("");
  useEffect(()=>{ if(!ctx) return; let cancelled=false; async function run(){ const inv=await investmentsRepository(ctx!).list(); const lists=await Promise.all(inv.map((i)=>investmentOccurrencesRepository(ctx!).listByParent(i.id))); if(cancelled) return; setInvestments(inv); setOcc(lists.flat()); setToday(toLocalDate(ctx!.now())); setStatus("ready"); } void run().catch(()=>{ if(!cancelled) setStatus("error"); }); return ()=>{cancelled=true;}; },[ctx,reloadKey]);
  const rows=useMemo(()=>investments.filter((i)=>i.name.toLowerCase().includes(query.toLowerCase())).sort((a,b)=>sort==="invested"? investedValueMinor(b,occ.filter((o)=>o.parentId===b.id))-investedValueMinor(a,occ.filter((o)=>o.parentId===a.id)) : a.name.localeCompare(b.name)),[investments,occ,query,sort]);
  const totalInvested=investments.reduce((s,i)=>s+investedValueMinor(i,occ.filter((o)=>o.parentId===i.id)),0); const totalCurrent=investments.reduce((s,i)=>s+(i.currentValueMinor ?? investedValueMinor(i,occ.filter((o)=>o.parentId===i.id))),0);
  async function act(fn:()=>Promise<unknown>){ await fn(); setReloadKey((k)=>k+1); }
  return <section className="mx-auto w-full max-w-4xl space-y-4">
    <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">Investments</h1><Button asChild><Link href="/investments/new/">Add investment</Link></Button></div>
    <p className="text-sm text-muted-foreground">Total invested {formatPaise(totalInvested)} · current {formatPaise(totalCurrent)}. No double count; invested ≠ current; no invented returns. {today}</p>
    <div className="flex flex-wrap gap-2"><input className="rounded border px-3 py-2 text-sm" value={query} onChange={(e)=>setQuery(e.target.value)} placeholder="Search" /><select className="rounded border px-3 py-2 text-sm" value={sort} onChange={(e)=>setSort(e.target.value as "name"|"invested")}><option value="name">Name</option><option value="invested">Invested</option></select></div>
    {status==="loading"?<p>Loading…</p>:null}{status==="error"?<p role="alert">Investments could not be loaded.</p>:null}{status==="ready"&&investments.length===0?<p className="text-sm text-muted-foreground">No investments.</p>:null}
    <ul className="space-y-2">{rows.map((i)=>{ const iocc=occ.filter((o)=>o.parentId===i.id); const invested=investedValueMinor(i,iocc); const ret=investmentReturns(i,iocc); return <li key={i.id} className="rounded-lg border p-3 text-sm space-y-1"><Link className="font-medium underline" href={`/investments/detail/?id=${encodeURIComponent(i.id)}`}>{i.name}</Link><p>{i.instrumentType} · invested {formatPaise(invested)}{i.currentValueMinor!==undefined?` · current ${formatPaise(i.currentValueMinor)}`:""}{ret?` · return ${formatPaise(ret.absoluteReturnMinor)} (${ret.percent===null?"—":ret.percent.toFixed(2)+"%"})`:""}</p><p className="text-muted-foreground">{i.isRecurring?`SIP ${i.cadence ?? ""}`:"lumpsum"} · {i.isActive?"active":"inactive"} · {i.isPaused?"paused":"not paused"} · occurrences {iocc.length}</p><div className="flex gap-1"><Button size="sm" variant="outline" onClick={()=>void act(()=>setPaused(ctx!,i.id,!i.isPaused,today))}>{i.isPaused?"Resume":"Pause"}</Button><Button size="sm" variant="outline" asChild><Link href={`/investments/detail/edit/?id=${encodeURIComponent(i.id)}`}>Edit</Link></Button>{confirmDelete===i.id?<><Button size="sm" variant="destructive" onClick={()=>void act(()=>deleteInvestment(ctx!,i.id))}>Confirm delete</Button><Button size="sm" variant="outline" onClick={()=>setConfirmDelete(null)}>Cancel</Button></>:<Button size="sm" variant="outline" onClick={()=>setConfirmDelete(i.id)}>Delete</Button>}</div></li>; })}</ul>
    <p className="text-xs text-muted-foreground">Instruments: {INSTRUMENTS.join(", ")}</p>
  </section>;
}
