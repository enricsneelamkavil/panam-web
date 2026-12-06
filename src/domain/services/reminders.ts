/** Reminder eligibility projection only; no new reminder categories/rules. */
import { upcomingDueItems, type DueItem, type DuesInput } from "./dues";

export type Reminder = {
  id: string;
  source: DueItem["source"];
  title: string;
  dueDate: string;
  amountMinor: number;
  overdue: boolean;
};
export function remindersFromDueList(dues: readonly DueItem[], today: string): Reminder[] {
  return dues.map((due) => ({
    id: `${due.source}-${due.sourceId}`,
    source: due.source,
    title: due.name,
    dueDate: due.dueDate,
    amountMinor: due.amountMinor,
    overdue: due.dueDate < today,
  }));
}
export function remindersFromDues(input: DuesInput, today: string, windowDays = 7): Reminder[] {
  return remindersFromDueList(upcomingDueItems(input, today, windowDays), today);
}
