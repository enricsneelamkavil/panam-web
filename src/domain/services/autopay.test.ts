import { describe, expect, it } from "vitest";

import { buildAutopayPlan, selectInvestmentAutopays, selectRecurringAutopays } from "./autopay";
import {
  investment,
  investmentOccurrence,
  recurringOccurrence,
  recurringPayment,
} from "../testing/factories";

describe("recurring autopay selection", () => {
  const payment = recurringPayment({ id: "pay", autopayEnabled: true });

  it("selects unpaid, non-bounced, due rows for enabled templates", () => {
    const items = selectRecurringAutopays(
      [
        recurringOccurrence({ id: "due", parentId: "pay", dueDate: "2026-12-14" }),
        recurringOccurrence({ id: "today", parentId: "pay", dueDate: "2026-12-15" }),
        recurringOccurrence({ id: "future", parentId: "pay", dueDate: "2026-12-16" }),
        recurringOccurrence({ id: "paid", parentId: "pay", dueDate: "2026-12-01", isPaid: true }),
        recurringOccurrence({
          id: "bounced",
          parentId: "pay",
          dueDate: "2026-12-01",
          isBounced: true,
        }),
      ],
      [payment],
      "2026-12-15",
    );
    expect(items.map((item) => item.occurrence.id)).toEqual(["due", "today"]);
    expect(items.every((item) => item.amountMinor === payment.expectedAmountMinor)).toBe(true);
  });

  it("ignores disabled, inactive and paused templates", () => {
    const occurrences = [recurringOccurrence({ parentId: "pay", dueDate: "2026-12-01" })];
    expect(
      selectRecurringAutopays(
        occurrences,
        [recurringPayment({ id: "pay", autopayEnabled: false })],
        "2026-12-15",
      ),
    ).toHaveLength(0);
    expect(
      selectRecurringAutopays(
        occurrences,
        [recurringPayment({ id: "pay", autopayEnabled: true, isPaused: true })],
        "2026-12-15",
      ),
    ).toHaveLength(0);
    expect(
      selectRecurringAutopays(
        occurrences,
        [recurringPayment({ id: "pay", autopayEnabled: true, isActive: false })],
        "2026-12-15",
      ),
    ).toHaveLength(0);
  });

  it("ignores an occurrence whose parent is missing", () => {
    expect(
      selectRecurringAutopays(
        [recurringOccurrence({ parentId: "missing" })],
        [payment],
        "2026-12-15",
      ),
    ).toHaveLength(0);
  });
});

describe("investment autopay selection", () => {
  const sip = investment({
    id: "sip",
    isRecurring: true,
    autopayEnabled: true,
    cadence: "monthly",
  });

  it("selects due contributions for enabled SIPs", () => {
    const items = selectInvestmentAutopays(
      [
        investmentOccurrence({ id: "due", parentId: "sip", dueDate: "2026-12-14" }),
        investmentOccurrence({ id: "future", parentId: "sip", dueDate: "2026-12-16" }),
        investmentOccurrence({
          id: "bounced",
          parentId: "sip",
          dueDate: "2026-12-01",
          isBounced: true,
        }),
        investmentOccurrence({
          id: "pausedOccurrence",
          parentId: "sip",
          dueDate: "2026-12-01",
          isPaused: true,
        }),
        investmentOccurrence({
          id: "contributed",
          parentId: "sip",
          dueDate: "2026-12-01",
          isContributed: true,
        }),
      ],
      [sip],
      "2026-12-15",
    );
    expect(items.map((item) => item.occurrence.id)).toEqual(["due"]);
  });
});

it("builds a combined plan sorted by due date", () => {
  const plan = buildAutopayPlan(
    [recurringOccurrence({ id: "r", parentId: "p", dueDate: "2026-12-02" })],
    [recurringPayment({ id: "p", autopayEnabled: true })],
    [investmentOccurrence({ id: "i", parentId: "s", dueDate: "2026-12-01" })],
    [investment({ id: "s", isRecurring: true, autopayEnabled: true, cadence: "monthly" })],
    "2026-12-15",
  );
  expect(plan.recurring).toHaveLength(1);
  expect(plan.investments).toHaveLength(1);
});
