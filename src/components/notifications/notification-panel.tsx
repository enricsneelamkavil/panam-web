"use client";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { DueItem } from "@/domain/services/dues";
import { remindersFromDueList } from "@/domain/services/reminders";
import { formatPaise } from "@/domain/money";
import { jobRunsRepository } from "@/data/repositories/job-runs";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";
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
      if (!claimed) return;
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
        `Daily reminder shown ${reminders.length}; no push/closed-tab; notification permission ${permission}.`,
      );
    } catch {
      setMessage("Reminder failed; no silent success; no push.");
    }
  }
  return (
    <section className="rounded-lg border p-3 text-sm">
      <h2 className="font-semibold">Reminders / notifications</h2>
      <p className="text-xs">
        Daily reminders are {daily ? "on" : "off"}. Reminders run while Panam is open.
      </p>
      {reminders.length === 0 ? (
        <p>No reminders.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {reminders.slice(0, 10).map((r) => (
            <li key={r.id}>
              {r.title} · {r.source} · {r.dueDate} ·{" "}
              {settings?.amountsHidden ? "••••" : formatPaise(r.amountMinor)}
              {r.overdue ? " · overdue" : ""}
            </li>
          ))}
        </ul>
      )}
      <Button
        className="mt-2"
        size="sm"
        variant="outline"
        disabled={!ctx || !daily}
        onClick={() => void notifyDaily()}
      >
        Run daily reminder while open
      </Button>
      {message ? (
        <p role="status" className="mt-1">
          {message}
        </p>
      ) : null}
    </section>
  );
}
