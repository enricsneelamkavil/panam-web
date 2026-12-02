import { describe, expect, it } from "vitest";

import {
  outlook12Months,
  totalDueMinor,
  unpaidCommitmentsThroughMonthEnd,
  upcomingDueItems,
  type DuesInput,
} from "./dues";
import {
  creditCardEmi,
  emiInstallment,
  investment,
  investmentOccurrence,
  loan,
  loanInstallment,
  recurringOccurrence,
  recurringPayment,
} from "../testing/factories";

function input(overrides: Partial<DuesInput> = {}): DuesInput {
  return {
    recurringOccurrences: [],
    recurringPayments: [],
    investmentOccurrences: [],
    investments: [],
    emiInstallments: [],
    emis: [],
    loanInstallments: [],
    loans: [],
    ...overrides,
  };
}

const TODAY = "2026-12-15";

describe("upcoming dues (D-09 includes loans)", () => {
  it("lists overdue and seven-day recurring dues, plus loans", () => {
    const payment = recurringPayment({ id: "rent", name: "Rent" });
    const car = loan({ id: "car", name: "Car loan" });
    const items = upcomingDueItems(
      input({
        recurringPayments: [payment],
        recurringOccurrences: [
          recurringOccurrence({ id: "overdue", parentId: "rent", dueDate: "2026-11-01" }),
          recurringOccurrence({ id: "soon", parentId: "rent", dueDate: "2026-12-22" }),
          recurringOccurrence({ id: "later", parentId: "rent", dueDate: "2026-12-23" }),
          recurringOccurrence({ id: "paid", parentId: "rent", isPaid: true }),
        ],
        loans: [car],
        loanInstallments: [
          loanInstallment({ id: "car-due", parentId: "car", dueDate: "2026-12-20" }),
          loanInstallment({ id: "car-later", parentId: "car", dueDate: "2026-12-30" }),
        ],
      }),
      TODAY,
    );
    expect(items.map((item) => item.sourceId)).toEqual(["overdue", "car-due", "soon"]);
    expect(items.find((item) => item.sourceId === "car-due")?.source).toBe("loan");
    expect(totalDueMinor(items)).toBe(20_000 + 20_000 + 10_000);
  });

  it("excludes paused/inactive/daily recurring templates and inactive loans", () => {
    const paused = recurringPayment({ id: "paused", isPaused: true });
    const inactive = recurringPayment({ id: "inactive", isActive: false });
    const daily = recurringPayment({ id: "daily", cadence: "daily" });
    const closedLoan = loan({ id: "closed", isActive: false });
    const items = upcomingDueItems(
      input({
        recurringPayments: [paused, inactive, daily],
        recurringOccurrences: [
          recurringOccurrence({ id: "a", parentId: "paused" }),
          recurringOccurrence({ id: "b", parentId: "inactive" }),
          recurringOccurrence({ id: "c", parentId: "daily" }),
        ],
        loans: [closedLoan],
        loanInstallments: [loanInstallment({ id: "d", parentId: "closed" })],
      }),
      TODAY,
    );
    expect(items).toHaveLength(0);
  });

  it("does not add EMI installments to upcoming dues (iOS scope)", () => {
    const emi = creditCardEmi({ id: "emi", isActive: true });
    const items = upcomingDueItems(
      input({
        emis: [emi],
        emiInstallments: [emiInstallment({ id: "emi-due", parentId: "emi" })],
      }),
      TODAY,
    );
    expect(items).toHaveLength(0);
  });
});

describe("month-end commitments (D-09 includes loans)", () => {
  it("sums recurring, SIPs, EMIs and loans before next month", () => {
    const payment = recurringPayment({ id: "rent" });
    const sip = investment({ id: "sip", isRecurring: true, cadence: "monthly" });
    const emi = creditCardEmi({ id: "emi" });
    const car = loan({ id: "car" });
    const total = unpaidCommitmentsThroughMonthEnd(
      input({
        recurringPayments: [payment],
        recurringOccurrences: [
          recurringOccurrence({ id: "rent-due", parentId: "rent", dueDate: "2026-12-30" }),
          recurringOccurrence({ id: "rent-next", parentId: "rent", dueDate: "2027-01-01" }),
        ],
        investments: [sip],
        investmentOccurrences: [
          investmentOccurrence({ id: "sip-due", parentId: "sip", dueDate: "2026-12-20" }),
          investmentOccurrence({
            id: "sip-bounced",
            parentId: "sip",
            dueDate: "2026-12-20",
            isBounced: true,
          }),
        ],
        emis: [emi],
        emiInstallments: [
          emiInstallment({ id: "emi-due", parentId: "emi", dueDate: "2026-12-25" }),
        ],
        loans: [car],
        loanInstallments: [
          loanInstallment({ id: "car-due", parentId: "car", dueDate: "2026-12-28" }),
          loanInstallment({ id: "car-next", parentId: "car", dueDate: "2027-01-02" }),
        ],
      }),
      TODAY,
    );
    expect(total).toBe(20_000 + 50_000 + 10_000 + 10_000);
  });

  it("excludes paused templates and paid rows", () => {
    const paused = recurringPayment({ id: "paused", isPaused: true });
    const sip = investment({ id: "sip", isRecurring: true, cadence: "monthly", isPaused: true });
    const emi = creditCardEmi({ id: "emi", isActive: false });
    const car = loan({ id: "car", isActive: false });
    const total = unpaidCommitmentsThroughMonthEnd(
      input({
        recurringPayments: [paused],
        recurringOccurrences: [recurringOccurrence({ id: "a", parentId: "paused" })],
        investments: [sip],
        investmentOccurrences: [investmentOccurrence({ id: "b", parentId: "sip" })],
        emis: [emi],
        emiInstallments: [emiInstallment({ id: "c", parentId: "emi" })],
        loans: [car],
        loanInstallments: [loanInstallment({ id: "d", parentId: "car" })],
      }),
      TODAY,
    );
    expect(total).toBe(0);
  });
});

describe("12-month outlook (D-09 includes loans)", () => {
  it("merges recurring, SIP and loan rows through the cutoff", () => {
    const payment = recurringPayment({ id: "rent", name: "Rent" });
    const sip = investment({ id: "sip", name: "SIP", isRecurring: true, cadence: "monthly" });
    const car = loan({ id: "car", name: "Car" });
    const items = outlook12Months(
      input({
        recurringPayments: [payment],
        recurringOccurrences: [
          recurringOccurrence({ id: "rent-due", parentId: "rent", dueDate: "2026-12-20" }),
          recurringOccurrence({ id: "rent-cutoff", parentId: "rent", dueDate: "2027-12-15" }),
          recurringOccurrence({ id: "rent-after", parentId: "rent", dueDate: "2027-12-16" }),
        ],
        investments: [sip],
        investmentOccurrences: [
          investmentOccurrence({ id: "sip-due", parentId: "sip", dueDate: "2027-01-01" }),
        ],
        loans: [car],
        loanInstallments: [
          loanInstallment({ id: "car-due", parentId: "car", dueDate: "2027-02-01" }),
          loanInstallment({ id: "car-after", parentId: "car", dueDate: "2027-12-16" }),
        ],
      }),
      TODAY,
    );
    expect(items.map((item) => item.sourceId)).toEqual([
      "rent-due",
      "sip-due",
      "car-due",
      "rent-cutoff",
    ]);
  });

  it("excludes paused, inactive, daily and bounced rows", () => {
    const paused = recurringPayment({ id: "paused", isPaused: true });
    const inactive = recurringPayment({ id: "inactive", isActive: false });
    const daily = recurringPayment({ id: "daily", cadence: "daily" });
    const sip = investment({ id: "sip", isRecurring: true, cadence: "monthly" });
    const car = loan({ id: "car", isActive: false });
    const items = outlook12Months(
      input({
        recurringPayments: [paused, inactive, daily],
        recurringOccurrences: [
          recurringOccurrence({ id: "a", parentId: "paused" }),
          recurringOccurrence({ id: "b", parentId: "inactive" }),
          recurringOccurrence({ id: "c", parentId: "daily" }),
        ],
        investments: [sip],
        investmentOccurrences: [
          investmentOccurrence({ id: "d", parentId: "sip", isBounced: true }),
          investmentOccurrence({ id: "e", parentId: "sip", isPaused: true }),
        ],
        loans: [car],
        loanInstallments: [loanInstallment({ id: "f", parentId: "car" })],
      }),
      TODAY,
    );
    expect(items).toHaveLength(0);
  });
});
