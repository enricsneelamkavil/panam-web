"use client";
import Link from "next/link";
import { NotificationPanel } from "@/components/notifications/notification-panel";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import type {
  Account,CardPayment,Category,CreditCardEMI,EMIInstallment,Investment,InvestmentOccurrence,LendingEntry,Loan,LoanInstallment,RecurringOccurrence,RecurringPayment,Transaction,
} from "@/domain/models/entities";
import { formatPaise } from "@/domain/money";
import { toLocalDate } from "@/domain/dates";
import { resolvePeriod, monthPeriod } from "@/domain/dates";
import { totalNonCardBalance, creditCardDue, netWorthBreakdown, sevenDayChange, flowTotals, categoryTotals, uncategorizedTotal, burnMetrics, type BurnMetrics, type CategoryTotal, type FlowTotals, type NetWorthBreakdown, type SevenDayChange } from "@/domain/services/aggregation";
import { upcomingDueItems, unpaidCommitmentsThroughMonthEnd, outlook12Months, type DueItem, type DuesInput } from "@/domain/services/dues";
import { personNetBalanceMinor } from "@/domain/services/lending";
import { investedValueMinor } from "@/domain/services/investment";
import { accountsRepository } from "@/data/repositories/accounts";
import { transactionsRepository } from "@/data/repositories/transactions";
import { categoriesRepository } from "@/data/repositories/categories";
import { cardPaymentsRepository } from "@/data/repositories/cardPayments";
import { recurringPaymentsRepository, recurringOccurrencesRepository } from "@/data/repositories/recurring";
import { creditCardEmisRepository, emiInstallmentsRepository, loansRepository, loanInstallmentsRepository } from "@/data/repositories/loans";
import { investmentsRepository, investmentOccurrencesRepository } from "@/data/repositories/investments";
import { lendingEntriesRepository } from "@/data/repositories/lending";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

const SECTIONS = [
  { key:"summary", title:"Summary" },
  { key:"dues", title:"Upcoming Dues" },
  { key:"spending", title:"Spending & Top Categories" },
  { key:"accounts", title:"Accounts" },
  { key:"lending", title:"Lending" },
  { key:"recurring", title:"Recurring" },
  { key:"loans", title:"Loans" },
  { key:"replay", title:"Monthly Replay" },
] as const;
type SectionKey = (typeof SECTIONS)[number]["key"];

type Data = {
  accounts: Account[]; transactions: Transaction[]; cardPayments: CardPayment[]; categories: Category[];
  recurringOccurrences: RecurringOccurrence[]; recurringPayments: RecurringPayment[]; emiInstallments: EMIInstallment[]; emis: CreditCardEMI[];
  loanInstallments: LoanInstallment[]; loans: Loan[]; investmentOccurrences: InvestmentOccurrence[]; investments: Investment[]; lending: LendingEntry[];
};

const empty: Data = { accounts:[],transactions:[],cardPayments:[],categories:[],recurringOccurrences:[],recurringPayments:[],emiInstallments:[],emis:[],loanInstallments:[],loans:[],investmentOccurrences:[],investments:[],lending:[] };

function money(value:number, hidden:boolean){ return hidden ? "••••" : formatPaise(value); }

export function TodayScreen(){
  const ctx=useRepoContext(); const appInit=useAppInit();
  const [data,setData]=useState<Data>(empty); const [status,setStatus]=useState<"loading"|"ready"|"error">("loading"); const reloadKey=0; const [today,setToday]=useState("");
  const [periodMode,setPeriodMode]=useState<"salaryCycle"|"monthly"|"custom">("salaryCycle"); const [customStart,setCustomStart]=useState(""); const [customEnd,setCustomEnd]=useState("");
  const settings=appInit.settings; const hidden=settings?.amountsHidden ?? false;

  useEffect(()=>{ if(!ctx) return; let cancelled=false; async function run(){
    const accountsRepo=accountsRepository(ctx!); const [accounts,transactions,cardPayments,categories,recurringPayments,emis,loans,investments,lending]=await Promise.all([
      accountsRepo.list(),transactionsRepository(ctx!).list(),cardPaymentsRepository(ctx!).list(),categoriesRepository(ctx!).list(),
      recurringPaymentsRepository(ctx!).list(),creditCardEmisRepository(ctx!).list(),loansRepository(ctx!).list(),investmentsRepository(ctx!).list(),lendingEntriesRepository(ctx!).list(),
    ]);
    const recurringOccurrences=(await Promise.all(recurringPayments.map((p)=>recurringOccurrencesRepository(ctx!).listByParent(p.id)))).flat();
    const emiInstallments=(await Promise.all(emis.map((e)=>emiInstallmentsRepository(ctx!).listByParent(e.id)))).flat();
    const loanInstallments=(await Promise.all(loans.map((l)=>loanInstallmentsRepository(ctx!).listByParent(l.id)))).flat();
    const investmentOccurrences=(await Promise.all(investments.map((i)=>investmentOccurrencesRepository(ctx!).listByParent(i.id)))).flat();
    if(cancelled) return; setData({accounts,transactions,cardPayments,categories,recurringOccurrences,recurringPayments,emiInstallments,emis,loanInstallments,loans,investmentOccurrences,investments,lending}); setToday(toLocalDate(ctx!.now())); setStatus("ready");
  } void run().catch(()=>{ if(!cancelled) setStatus("error"); }); return ()=>{cancelled=true;}; },[ctx,reloadKey]);

  const period=useMemo(()=>{ if(!today) return {start:"",endExclusive:""}; const s=settings; const input = periodMode==="custom" ? {mode:"custom" as const,start:customStart||today,end:customEnd||today} : periodMode==="monthly" ? {mode:"monthly" as const,today} : {mode:"salaryCycle" as const,today,salaryDayMode:s?.salaryDayMode ?? "first",salaryDay:s?.salaryDay ?? 1}; const r=resolvePeriod(input); return r.ok?r.value:monthPeriod(today); },[today,periodMode,customStart,customEnd,settings]);

  const totals=useMemo(()=>{ const t=data.transactions; const p=period; const safeToday=today || "1970-01-01"; const flow=flowTotals(t,p); const cats=categoryTotals(t,p); const uncat=uncategorizedTotal(t,p); const net=netWorthBreakdown(data.accounts); const seven=sevenDayChange(data.accounts,t,safeToday,data.cardPayments,7); const duesInput:DuesInput={recurringOccurrences:data.recurringOccurrences,recurringPayments:data.recurringPayments,investmentOccurrences:data.investmentOccurrences,investments:data.investments,emiInstallments:data.emiInstallments,emis:data.emis,loanInstallments:data.loanInstallments,loans:data.loans}; const dues=upcomingDueItems(duesInput,safeToday,7); const monthEnd=unpaidCommitmentsThroughMonthEnd(duesInput,safeToday); const outlook=outlook12Months(duesInput,safeToday); const commitments=monthEnd; const burn=burnMetrics(data.accounts,t,safeToday,commitments); return {flow,cats,uncat,net,seven,dues,monthEnd,outlook,burn,totalNonCard:totalNonCardBalance(data.accounts),cardDue:creditCardDue(data.accounts)}; },[data,period,today]);

  const order=settings?.dashboardSectionOrder?.length ? settings.dashboardSectionOrder : SECTIONS.map((s)=>s.key); const hiddenSections=new Set(settings?.dashboardHiddenSections ?? []); const ordered=order.filter((k)=>SECTIONS.some((s)=>s.key===k)).concat(SECTIONS.map((s)=>s.key).filter((k)=>!order.includes(k)));

  async function togglePrivacy(){ if(!ctx) return; const next=!hidden; await runUnitOfWork(ctx,(uow)=>uow.settings.update({amountsHidden:next})); appInit.reload(); }
  async function toggleSection(key:SectionKey){ if(!ctx) return; const hiddenSet=new Set(settings?.dashboardHiddenSections ?? []); if(hiddenSet.has(key)) hiddenSet.delete(key); else hiddenSet.add(key); await runUnitOfWork(ctx,(uow)=>uow.settings.update({dashboardHiddenSections:[...hiddenSet]})); appInit.reload(); }
  async function moveSection(key:SectionKey,dir:-1|1){ if(!ctx) return; const current=[...ordered]; const i=current.indexOf(key); const j=i+dir; if(i<0||j<0||j>=current.length) return; [current[i],current[j]]=[current[j]!,current[i]!]; await runUnitOfWork(ctx,(uow)=>uow.settings.update({dashboardSectionOrder:current})); appInit.reload(); }

  return <section className="mx-auto w-full max-w-5xl space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-semibold">Today</h1><p className="text-sm text-muted-foreground">{today}</p></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={()=>void togglePrivacy()}>{hidden?"Show amounts":"Hide amounts"}</Button><Button size="sm" variant="outline" asChild><Link href="/flow/new/">Add transaction</Link></Button><Button size="sm" variant="outline" asChild><Link href="/settings/dashboard/">Sections</Link></Button><Button size="sm" variant="outline" asChild><Link href="/profile/">Profile</Link></Button><Button size="sm" variant="outline" asChild><Link href="/settings/">Settings</Link></Button></div></div>
    {status==="loading"?<p>Loading…</p>:null}{status==="error"?<p role="alert">Today could not be loaded.</p>:null}
    {/* period controls */}
    <div className="flex flex-wrap gap-2"><select className="rounded border px-2 py-1 text-sm" value={periodMode} onChange={(e)=>setPeriodMode(e.target.value as typeof periodMode)}><option value="salaryCycle">Salary cycle</option><option value="monthly">Monthly</option><option value="custom">Custom</option></select>{periodMode==="custom"?<><input type="date" className="rounded border px-2 py-1" value={customStart} onChange={(e)=>setCustomStart(e.target.value)}/><input type="date" className="rounded border px-2 py-1" value={customEnd} onChange={(e)=>setCustomEnd(e.target.value)}/></>:null}</div>
    {ordered.map((key)=>{ if(hiddenSections.has(key)) return null; const section=SECTIONS.find((s)=>s.key===key)!; return <section key={key} className="rounded-lg border p-4 space-y-2"><div className="flex items-center justify-between"><h2 className="font-semibold">{section.title}</h2><span className="flex gap-1"><Button size="sm" variant="outline" onClick={()=>void moveSection(key as SectionKey,-1)}>↑</Button><Button size="sm" variant="outline" onClick={()=>void moveSection(key as SectionKey,1)}>↓</Button><Button size="sm" variant="outline" onClick={()=>void toggleSection(key as SectionKey)}>Hide</Button></span></div>{renderSection(key as SectionKey, data, totals, hidden, today)}</section>; })}
    <section className="rounded-lg border p-4 space-y-2"><h2 className="font-semibold">Recent activity</h2>{data.transactions.length===0?<p className="text-sm text-muted-foreground">No transactions yet.</p>:<ul className="space-y-1">{[...data.transactions].sort((a,b)=>b.occurredAt-a.occurredAt).slice(0,8).map((t)=><li key={t.id} className="text-sm"><Link className="underline" href={`/flow/detail/?id=${encodeURIComponent(t.id)}`}>{t.localDate} · {t.type} · {t.note||"—"} · {money(t.amountMinor,hidden)}</Link></li>)}</ul>}</section>
    <section className="rounded-lg border p-4 space-y-2"><h2 className="font-semibold">Investments</h2><p className="text-sm">Invested {money(data.investments.reduce((s,i)=>s+investedValueMinor(i,data.investmentOccurrences.filter((o)=>o.parentId===i.id)),0),hidden)}. No double count.</p><Button size="sm" variant="outline" asChild><Link href="/investments/">View</Link></Button></section>
    {(data.accounts.length===0&&data.transactions.length===0)?<p className="text-sm text-muted-foreground">No data yet. Add an account and transaction.</p>:null}
  <NotificationPanel dues={totals.dues} today={today} /></section>;
}

type Totals = { totalNonCard: number; cardDue: number; net: NetWorthBreakdown; flow: FlowTotals; seven: SevenDayChange; dues: DueItem[]; monthEnd: number; outlook: DueItem[]; burn: BurnMetrics; uncat: number; cats: CategoryTotal[] };

function renderSection(key:SectionKey,data:Data,totals:Totals,hidden:boolean,today:string){
 const m=(v:number)=>money(v,hidden);
 switch(key){
  case "summary": return <div className="text-sm space-y-1"><p>Total non-card {m(totals.totalNonCard)} · original + D-08</p><p>Card due {m(totals.cardDue)}</p><p><strong>Net worth {m(totals.net.netWorthMinor)}</strong> · available {m(totals.net.availableMinor)} · card outstanding {m(totals.net.cardOutstandingMinor)}</p><p>Income {m(totals.flow.incomeMinor)} · expense {m(totals.flow.netExpenseMinor)} · refunds {m(totals.flow.refundMinor)} · net {m(totals.flow.incomeMinor-totals.flow.netExpenseMinor)}</p><p>7-day {m(totals.seven.currentMinor)} vs {m(totals.seven.pastMinor)} ({totals.seven.changePercent===null?"—":totals.seven.changePercent.toFixed(2)+"%"})</p><p>Month-end commitments {m(totals.monthEnd)} · safe-to-spend {m(totals.burn.safeToSpendMinor)} · salary/month/custom period {today}</p><Button size="sm" variant="outline" asChild><Link href="/today/dues/">Dues</Link></Button></div>;
  case "dues": return <DuesList dues={totals.dues} hidden={hidden} today={today}/>;
  case "spending": return <div className="text-sm space-y-1"><p>Spend {m(totals.flow.netExpenseMinor)} · uncategorized {m(totals.uncat)} · sum invariant</p><ul>{totals.cats.slice(0,6).map((c)=><li key={c.categoryId??"null"}><Link className="underline" href={`/flow/?categoryId=${encodeURIComponent(c.categoryId??"")}`}>{(c.categoryId?data.categories.find((x)=>x.id===c.categoryId)?.name:c.categoryId?"":"Uncategorized")??c.categoryId??"Uncategorized"} {m(c.totalMinor)}</Link></li>)}</ul><Button size="sm" variant="outline" asChild><Link href="/today/categories/">Categories</Link></Button></div>;
  case "accounts": return <div className="text-sm space-y-1"><ul>{data.accounts.slice(0,6).map((a)=><li key={a.id}><Link className="underline" href={`/accounts/detail/?id=${encodeURIComponent(a.id)}`}>{a.name} {m(a.balanceMinor)}</Link></li>)}</ul>{data.accounts.length===0?<p>No accounts.</p>:null}<Button size="sm" variant="outline" asChild><Link href="/accounts/">Accounts</Link></Button></div>;
  case "lending": { const perPerson=new Map<string,LendingEntry[]>(); for(const e of data.lending){ const k=e.personId??"unknown"; perPerson.set(k,[...(perPerson.get(k)??[]),e]); } return <div className="text-sm space-y-1"><ul>{[...perPerson.entries()].slice(0,5).map(([id,entries])=><li key={id}>{m(personNetBalanceMinor(entries))}</li>)}</ul><Button size="sm" variant="outline" asChild><Link href="/lending/">Lending</Link></Button></div>; }
  case "recurring": return <div className="text-sm space-y-1"><p>{data.recurringPayments.filter((p)=>p.isActive&&!p.isPaused).length} active</p><Button size="sm" variant="outline" asChild><Link href="/recurring/">Recurring</Link></Button></div>;
  case "loans": return <div className="text-sm space-y-1"><p>{data.loans.filter((l)=>l.isActive).length} active · {data.loanInstallments.filter((i)=>!i.isPaid).length} pending</p><Button size="sm" variant="outline" asChild><Link href="/loans/">Loans</Link></Button></div>;
  case "replay": return <div className="text-sm space-y-1"><p>Monthly replay.</p><Button size="sm" variant="outline" asChild><Link href="/replay/">Replay</Link></Button></div>;
 }
}

function DuesList({dues,hidden,today}:{dues:DueItem[];hidden:boolean;today:string}){ if(dues.length===0) return <p className="text-sm text-muted-foreground">No upcoming dues.</p>; return <ul className="space-y-1">{dues.slice(0,8).map((d)=><li key={`${d.source}:${d.sourceId}`} className="text-sm">{d.dueDate} · {d.name} · {money(d.amountMinor,hidden)} · {d.source}{d.dueDate<today?" · overdue":""}</li>)}</ul>; }
