import { describe, expect, it } from "vitest";

import {
  cancelRecurringPayment,
  generateRecurringOccurrences,
  isOverdueOrDueSoon,
  markOccurrencePaid,
  pauseRecurringPayment,
  reactivateRecurringPayment,
  regenerateFutureUnpaid,
  restartRecurringPayment,
} from "./recurring";
import { recurringOccurrence, recurringPayment } from "../testing/factories";

describe("recurring generation", () => {
  it("generates monthly occurrences through the 12-month horizon", () => {
    const payment = recurringPayment({ startDate: "2026-01-01" });
    const drafts = generateRecurringOccurrences({ payment, today: "2026-12-15" });
    expect(drafts[0]?.dueDate).toBe("2026-01-01");
    expect(drafts.at(-1)?.dueDate).toBe("2027-12-01");
    expect(drafts).toHaveLength(24);
  });

  it("skips existing due dates and inactive or paused templates", () => {
    const payment = recurringPayment({ startDate: "2026-01-01" });
    const drafts = generateRecurringOccurrences({
      payment,
      today: "2026-12-15",
      existingDueDates: ["2026-01-01", "2026-02-01"],
    });
    expect(drafts.some((draft) => draft.dueDate === "2026-01-01")).toBe(false);
    expect(drafts.some((draft) => draft.dueDate === "2026-02-01")).toBe(false);
    expect(
      generateRecurringOccurrences({
        payment: recurringPayment({ isPaused: true }),
        today: "2026-12-15",
      }),
    ).toHaveLength(0);
    expect(
      generateRecurringOccurrences({
        payment: recurringPayment({ isActive: false }),
        today: "2026-12-15",
      }),
    ).toHaveLength(0);
  });

  it("supports daily, quarterly and yearly cadences", () => {
    const daily = generateRecurringOccurrences({
      payment: recurringPayment({ cadence: "daily", startDate: "2026-12-30" }),
      today: "2026-12-31",
      monthsAhead: 0,
    });
    expect(daily.map((draft) => draft.dueDate)).toEqual(["2026-12-30", "2026-12-31"]);

    const quarterly = generateRecurringOccurrences({
      payment: recurringPayment({ cadence: "quarterly", startDate: "2026-01-15" }),
      today: "2026-12-15",
      monthsAhead: 12,
    });
    expect(quarterly.map((draft) => draft.dueDate)).toContain("2026-04-15");
  });
});

describe("mark paid (D-09 income fix)", () => {
  it("creates an expense and reduces the account for a normal template", () => {
    const payment = recurringPayment({ accountId: "bank", categoryId: "bills" });
    const occurrence = recurringOccurrence({ parentId: payment.id });
    const result = markOccurrencePaid({
      payment,
      occurrence,
      actualAmountMinor: 20_000,
      today: "2026-12-15",
      occurredAt: 1_700_000_000_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.transaction.type).toBe("expense");
    expect(result.value.transaction.accountId).toBe("bank");
    expect(result.value.occurrence.isPaid).toBe(true);
    expect(result.value.occurrence.paidDate).toBe("2026-12-15");
    expect(result.value.event.type).toBe("expense");
  });

  it("creates income and credits the account for an isIncome template", () => {
    const payment = recurringPayment({ isIncome: true, accountId: "bank" });
    const result = markOccurrencePaid({
      payment,
      occurrence: recurringOccurrence({ parentId: payment.id }),
      actualAmountMinor: 500_000,
      today: "2026-12-15",
      occurredAt: 1_700_000_000_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.transaction.type).toBe("income");
    expect(result.value.event.type).toBe("income");
  });

  it("dates a daily payment to the due date", () => {
    const payment = recurringPayment({ cadence: "daily" });
    const result = markOccurrencePaid({
      payment,
      occurrence: recurringOccurrence({ dueDate: "2026-12-10" }),
      actualAmountMinor: 100,
      today: "2026-12-15",
      occurredAt: 1_700_000_000_000,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.occurrence.paidDate).toBe("2026-12-10");
  });

  it("honours an explicit paid date", () => {
    const result = markOccurrencePaid({
      payment: recurringPayment(),
      occurrence: recurringOccurrence(),
      actualAmountMinor: 100,
      today: "2026-12-15",
      occurredAt: 0,
      paidOn: "2026-11-30",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.occurrence.paidDate).toBe("2026-11-30");
  });

  it("rejects non-positive amounts", () => {
    expect(
      markOccurrencePaid({
        payment: recurringPayment(),
        occurrence: recurringOccurrence(),
        actualAmountMinor: 0,
        today: "2026-12-15",
        occurredAt: 0,
      }).ok,
    ).toBe(false);
  });

  it("labels insurance categories even when not subscriptions", () => {
    const result = markOccurrencePaid({
      payment: recurringPayment({ isSubscription: false }),
      occurrence: recurringOccurrence(),
      actualAmountMinor: 100,
      today: "2026-12-15",
      occurredAt: 0,
      categoryName: "Health Insurance",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.event.type).toBe("insurancePremium");
  });
});

describe("lifecycle", () => {
  const payment = recurringPayment({ id: "payment" });
  const occurrences = [
    recurringOccurrence({ id: "past", dueDate: "2026-11-01" }),
    recurringOccurrence({ id: "future", dueDate: "2027-01-01" }),
    recurringOccurrence({ id: "paidFuture", dueDate: "2027-02-01", isPaid: true }),
  ];

  it("pausing removes only future unpaid rows", () => {
    const plan = pauseRecurringPayment(payment, occurrences, "2026-12-15");
    expect(plan.payment.isPaused).toBe(true);
    expect(plan.payment.pausedDate).toBe("2026-12-15");
    expect(plan.removeIds).toEqual(["future"]);
  });

  it("cancelling clears the pause and records the cancelled date", () => {
    const plan = cancelRecurringPayment(payment, occurrences, "2026-12-15");
    expect(plan.payment.isActive).toBe(false);
    expect(plan.payment.isPaused).toBe(false);
    expect(plan.payment.cancelledDate).toBe("2026-12-15");
    expect(plan.removeIds).toEqual(["future"]);
  });

  it("restarting clears the pause and regenerates upcoming rows", () => {
    const paused = { ...payment, isPaused: true, pausedDate: "2026-12-01" };
    const plan = restartRecurringPayment(paused, occurrences, "2026-12-15");
    expect(plan.payment.isPaused).toBe(false);
    expect(plan.payment.pausedDate).toBeUndefined();
    expect(plan.add.length).toBeGreaterThan(0);
  });

  it("reactivating clears cancellation and regenerates", () => {
    const cancelled = {
      ...payment,
      isActive: false,
      cancelledDate: "2026-12-01",
    };
    const plan = reactivateRecurringPayment(cancelled, occurrences, "2026-12-15");
    expect(plan.payment.isActive).toBe(true);
    expect(plan.payment.cancelledDate).toBeUndefined();
    expect(plan.add.length).toBeGreaterThan(0);
  });

  it("regenerateFutureUnpaid only removes unpaid future rows", () => {
    const plan = regenerateFutureUnpaid(payment, occurrences, "2026-12-15");
    expect(plan.removeIds).toEqual(["future"]);
    expect(plan.add.some((draft) => draft.dueDate === "2027-01-01")).toBe(true);
  });
});

describe("overdue or due soon", () => {
  it("has no lower bound and a seven-day window", () => {
    const payment = recurringPayment();
    expect(
      isOverdueOrDueSoon(recurringOccurrence({ dueDate: "2020-01-01" }), payment, "2026-12-15"),
    ).toBe(true);
    expect(
      isOverdueOrDueSoon(recurringOccurrence({ dueDate: "2026-12-22" }), payment, "2026-12-15"),
    ).toBe(true);
    expect(
      isOverdueOrDueSoon(recurringOccurrence({ dueDate: "2026-12-23" }), payment, "2026-12-15"),
    ).toBe(false);
  });

  it("excludes paid, paused, inactive and daily templates", () => {
    const today = "2026-12-15";
    expect(
      isOverdueOrDueSoon(recurringOccurrence({ isPaid: true }), recurringPayment(), today),
    ).toBe(false);
    expect(
      isOverdueOrDueSoon(recurringOccurrence(), recurringPayment({ isPaused: true }), today),
    ).toBe(false);
    expect(
      isOverdueOrDueSoon(recurringOccurrence(), recurringPayment({ isActive: false }), today),
    ).toBe(false);
    expect(
      isOverdueOrDueSoon(recurringOccurrence(), recurringPayment({ cadence: "daily" }), today),
    ).toBe(false);
  });
});
