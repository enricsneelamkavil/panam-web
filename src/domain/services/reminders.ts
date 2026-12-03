/** Reminder eligibility projection only; no new reminder categories/rules. */
import { upcomingDueItems,type DueItem,type DuesInput } from "./dues";

export type Reminder={id:string;source:DueItem["source"];title:string;dueDate:string;amountMinor:number;overdue:boolean};
export function remindersFromDues(input:DuesInput,today:string,windowDays=7):Reminder[]{return upcomingDueItems(input,today,windowDays).map((due)=>({id:`${due.source}-${due.sourceId}`,source:due.source,title:due.name,dueDate:due.dueDate,amountMinor:due.amountMinor,overdue:due.dueDate<today}));}
