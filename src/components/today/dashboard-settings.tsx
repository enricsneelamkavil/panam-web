"use client";
import { PageHeader } from "../ui/finance";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { runUnitOfWork } from "@/data/repositories/unit-of-work";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";

const SECTIONS = [
  "summary",
  "dues",
  "spending",
  "accounts",
  "lending",
  "recurring",
  "loans",
  "replay",
] as const;

export function DashboardSettings() {
  const ctx = useRepoContext();
  const app = useAppInit();
  const s = app.settings;
  const [order, setOrder] = useState<string[]>(
    s?.dashboardSectionOrder?.length ? s.dashboardSectionOrder : [...SECTIONS],
  );
  const hidden = new Set(s?.dashboardHiddenSections ?? []);
  const currentOrder = order
    .filter((k) => SECTIONS.includes(k as (typeof SECTIONS)[number]))
    .concat(SECTIONS.filter((k) => !order.includes(k)));
  async function save(nextOrder: string[], nextHidden: string[]) {
    if (!ctx) return;
    await runUnitOfWork(ctx, (uow) =>
      uow.settings.update({
        dashboardSectionOrder: nextOrder,
        dashboardHiddenSections: nextHidden,
      }),
    );
    app.reload();
  }
  async function toggle(key: string) {
    const h = new Set(s?.dashboardHiddenSections ?? []);
    if (h.has(key)) h.delete(key);
    else h.add(key);
    await save(currentOrder, [...h]);
  }
  async function move(key: string, dir: -1 | 1) {
    const i = currentOrder.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= currentOrder.length) return;
    const next = [...currentOrder];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setOrder(next);
    await save(next, [...(s?.dashboardHiddenSections ?? [])]);
  }
  async function setAmountsHidden(v: boolean) {
    if (!ctx) return;
    await runUnitOfWork(ctx, (uow) => uow.settings.update({ amountsHidden: v }));
    app.reload();
  }
  return (
    <section className="mx-auto w-full max-w-2xl space-y-4">
      <PageHeader title="Dashboard layout" context="Workspace settings" />
      <p className="text-sm text-muted-foreground">
        Choose which sections appear on Overview and the order you see them.
      </p>
      <Button size="sm" variant="outline" onClick={() => void setAmountsHidden(!s?.amountsHidden)}>
        {s?.amountsHidden ? "Show amounts" : "Hide amounts"}
      </Button>
      <ul className="space-y-2">
        {currentOrder.map((key) => (
          <li key={key} className="flex items-center justify-between rounded border p-2 text-sm">
            <span>
              {{
                summary: "Financial position",
                dues: "Upcoming payments",
                spending: "Spending by category",
                accounts: "Accounts",
                lending: "People",
                recurring: "Recurring schedules",
                loans: "Loans",
                replay: "Monthly Replay",
              }[key] ?? key}
              {hidden.has(key) ? " (hidden)" : ""}
            </span>
            <span className="flex gap-1">
              <Button
                size="sm"
                variant="outline"
                aria-label={`Move ${key} up`}
                onClick={() => void move(key, -1)}
              >
                ↑
              </Button>
              <Button
                size="sm"
                variant="outline"
                aria-label={`Move ${key} down`}
                onClick={() => void move(key, 1)}
              >
                ↓
              </Button>
              <Button size="sm" variant="outline" onClick={() => void toggle(key)}>
                {hidden.has(key) ? "Show" : "Hide"}
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
