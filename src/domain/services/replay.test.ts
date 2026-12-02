import { describe, expect, it } from "vitest";

import {
  buildMonthlyReplay,
  lastCompletedMonthStart,
  lastDayOfReplayMonth,
  nextReplayMonth,
  previousReplayMonth,
  replayMonthKey,
} from "./replay";
import {
  account,
  cardPayment,
  moneyEvent,
  recurringPayment,
  transaction,
} from "../testing/factories";

const ACCOUNT = account({ id: "bank", type: "bank", balanceMinor: 90_000 });
const EXPENSE = transaction({
  type: "expense",
  amountMinor: 10_000,
  accountId: "bank",
  localDate: "2026-12-10",
});

function input() {
  return {
    events: [
      moneyEvent({ type: "income", amountMinor: 50_000, localDate: "2026-12-01", note: "Salary" }),
      moneyEvent({
        type: "interest",
        amountMinor: 1_000,
        localDate: "2026-12-02",
        note: "Interest",
      }),
      moneyEvent({
        type: "expense",
        amountMinor: 10_000,
        localDate: "2026-12-10",
        categoryId: "food",
      }),
      moneyEvent({
        type: "creditCardPurchase",
        amountMinor: 3_000,
        localDate: "2026-12-12",
        categoryId: "shopping",
      }),
      moneyEvent({ type: "investment", amountMinor: 5_000, localDate: "2026-12-05", note: "SIP" }),
      moneyEvent({ type: "subscription", amountMinor: 2_000, localDate: "2026-12-06" }),
      moneyEvent({
        type: "expense",
        amountMinor: 5_000,
        localDate: "2026-11-10",
        categoryId: "food",
      }),
      moneyEvent({ type: "expense", amountMinor: 25_000, localDate: "2026-10-10" }),
      moneyEvent({ type: "expense", amountMinor: 25_000, localDate: "2026-09-10" }),
    ],
    accounts: [ACCOUNT],
    transactions: [EXPENSE],
    cardPayments: [cardPayment()],
    recurringPayments: [
      recurringPayment({ name: "Gym", isSubscription: true, isNecessary: false }),
      recurringPayment({ name: "Rent", isSubscription: true, isNecessary: true }),
    ],
    today: "2026-12-15",
    month: "2026-12-01",
    categoryNames: new Map([
      ["food", "Food"],
      ["shopping", "Shopping"],
    ]),
  };
}

describe("monthly replay", () => {
  it("totals income, purchases, bills, investments and approximate savings", () => {
    const replay = buildMonthlyReplay(input());
    expect(replay.incomeMinor).toBe(51_000);
    expect(replay.purchasesMinor).toBe(13_000);
    expect(replay.billsMinor).toBe(2_000);
    expect(replay.investedMinor).toBe(5_000);
    expect(replay.savingsMinor).toBe(31_000);
  });

  it("groups income, investments and bills for display", () => {
    const replay = buildMonthlyReplay(input());
    expect(replay.incomeItems.map((item) => item.name)).toEqual(["Salary", "Interest"]);
    expect(replay.investmentsByInstrument).toEqual([{ name: "SIP", amountMinor: 5_000 }]);
    expect(replay.billsByType).toEqual([{ name: "Subscriptions", amountMinor: 2_000 }]);
  });

  it("uses the corrected historical net worth for the month", () => {
    const replay = buildMonthlyReplay(input());
    expect(replay.netWorthStartMinor).toBe(100_000);
    expect(replay.netWorthEndMinor).toBe(90_000);
    expect(replay.netWorthChangeMinor).toBe(-10_000);
  });

  it("produces spend-pace, category and subscription insights", () => {
    const replay = buildMonthlyReplay(input());
    expect(replay.insights).toHaveLength(3);
    expect(replay.insights[0]).toContain("3-month average");
    expect(replay.insights[1]).toContain("Food");
    expect(replay.insights[2]).toContain("Gym");
  });

  it("defaults to the last completed month", () => {
    const { month, ...rest } = input();
    void month;
    const replay = buildMonthlyReplay({ ...rest, events: [], transactions: [] });
    expect(replay.monthStart).toBe("2026-11-01");
    expect(replay.isAtLastCompletedMonth).toBe(true);
  });

  it("knows when the user can still navigate forward", () => {
    expect(buildMonthlyReplay(input()).isAtLastCompletedMonth).toBe(true);
    expect(buildMonthlyReplay({ ...input(), month: "2026-10-01" }).isAtLastCompletedMonth).toBe(
      false,
    );
  });
});

describe("month helpers", () => {
  it("navigates and formats months", () => {
    expect(lastCompletedMonthStart("2026-01-15")).toBe("2025-12-01");
    expect(previousReplayMonth("2026-01-15")).toBe("2025-12-01");
    expect(nextReplayMonth("2026-12-15")).toBe("2027-01-01");
    expect(replayMonthKey("2026-12-15")).toBe("2026-12");
    expect(lastDayOfReplayMonth("2026-02-10")).toBe("2026-02-28");
  });
});
