"use client";
import { useMemo, useState } from "react";
import { Repeat, Landmark, CreditCard, TrendingUp } from "lucide-react";
import { ActivityRow } from "../transactions/transaction-row";
import { Button } from "@/components/ui/button";
import type { DueItem } from "@/domain/services/dues";
import { remindersFromDueList } from "@/domain/services/reminders";
import { formatPaise } from "@/domain/money";
import { jobRunsRepository } from "@/data/repositories/job-runs";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";
const paymentTypes = {
  recurring: [Repeat, "Recurring payment"],
  loan: [Landmark, "Loan payment"],
  emi: [CreditCard, "Card installment"],
  investment: [TrendingUp, "Investment"],
} as const;
const dueDate = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
export function NotificationPanel({ dues, today }: { dues: readonly DueItem[]; today: string }) {
  const app = useAppInit();
  const ctx = useRepoContext();
  const [message, setMessage] = useState<string | null>(null);
  const reminders = useMemo(() => remindersFromDueList(dues, today), [dues, today]);
  const settings = app.settings;
  const daily = !!settings?.dailyReminderEnabled;
  async function notifyDaily() {
    if (!ctx || !settings?.dailyReminderEnabled) return;
    try {
      const claimed = await jobRunsRepository(ctx).claimOnce("dailyReminder", today);
      if (!claimed) {
        setMessage("Today’s reminders have already been checked.");
        return;
      }
      let permission = "denied";
      if ("Notification" in window) {
        permission = window.Notification.permission;
        if (permission === "default") permission = await window.Notification.requestPermission();
      }
      for (const reminder of reminders)
        window.dispatchEvent(new CustomEvent("panam-reminder", { detail: reminder }));
      if (permission === "granted") {
        for (const reminder of reminders.slice(0, 5))
          new window.Notification(`Panam reminder: ${reminder.title}`, {
            body: `${reminder.dueDate} ${settings?.amountsHidden ? "••••" : formatPaise(reminder.amountMinor)}${reminder.overdue ? " overdue" : ""}`,
          });
      }
      await jobRunsRepository(ctx).succeed("dailyReminder", today, Date.now());
      setMessage(
        permission === "granted"
          ? "Daily reminders checked."
          : "Daily reminders checked. Browser notifications are off.",
      );
    } catch {
      setMessage("Could not show reminders. Try again.");
    }
  }
  return (
    <section className="text-sm">
      {reminders.length === 0 ? (
        <p>No reminders.</p>
      ) : (
        <ul className="divide-y">
          {reminders.slice(0, 10).map((r) => (
            <li key={r.id}>
              <ActivityRow
                title={r.title}
                icon={paymentTypes[r.source][0]}
                context={`${paymentTypes[r.source][1]} · ${r.overdue ? "Overdue" : "Due"} ${dueDate.format(new Date(`${r.dueDate}T00:00:00Z`))}`}
                amount={settings?.amountsHidden ? "••••" : formatPaise(r.amountMinor)}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 border-t pt-3">
        <h3 className="font-medium">Reminder settings</h3>
        <p className="text-xs text-muted-foreground">
          Daily reminders are {daily ? "on" : "off"} while Panam is open.
        </p>
        <Button
          className="mt-2"
          size="sm"
          variant="outline"
          disabled={!ctx || !daily}
          onClick={() => void notifyDaily()}
        >
          Check daily reminders
        </Button>
      </div>
      {message ? (
        <p role="status" className="mt-1">
          {message}
        </p>
      ) : null}
    </section>
  );
}
