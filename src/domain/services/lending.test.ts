import { describe, expect, it } from "vitest";

import { createLendingEntry, outstandingMinor, personNetBalanceMinor, settleUp } from "./lending";
import { lendingEntry } from "../testing/factories";

describe("lending ledger", () => {
  it("is positive when the person owes you", () => {
    const entries = [
      lendingEntry({ kind: "lent", amountMinor: 10_000 }),
      lendingEntry({ kind: "repaymentReceived", amountMinor: 4_000 }),
      lendingEntry({ kind: "borrowed", amountMinor: 1_000 }),
      lendingEntry({ kind: "repaymentMade", amountMinor: 2_000 }),
    ];
    expect(personNetBalanceMinor(entries)).toBe(10_000 - 4_000 - 1_000 + 2_000);
    expect(outstandingMinor(entries)).toBe(7_000);
  });

  it("creates a receipt when they owe you and a payment when you owe them", () => {
    const received = settleUp({
      personId: "p",
      netBalanceMinor: 10_000,
      amountMinor: 10_000,
      occurredAt: 0,
      localDate: "2026-12-01",
      note: "Settled",
      accountId: "bank",
    });
    expect(received.ok).toBe(true);
    if (received.ok) {
      expect(received.value.kind).toBe("repaymentReceived");
      expect(received.value.transaction.type).toBe("income");
      expect(received.value.transaction.isLendingRepayment).toBe(true);
    }

    const made = settleUp({
      personId: "p",
      netBalanceMinor: -10_000,
      amountMinor: 5_000,
      occurredAt: 0,
      localDate: "2026-12-01",
      note: "Settled",
      accountId: "bank",
    });
    expect(made.ok).toBe(true);
    if (made.ok) {
      expect(made.value.kind).toBe("repaymentMade");
      expect(made.value.transaction.type).toBe("expense");
    }
  });

  it("rejects a zero balance or a non-positive amount", () => {
    expect(
      settleUp({
        personId: "p",
        netBalanceMinor: 0,
        amountMinor: 100,
        occurredAt: 0,
        localDate: "2026-12-01",
        note: "",
        accountId: "bank",
      }).ok,
    ).toBe(false);
    expect(
      settleUp({
        personId: "p",
        netBalanceMinor: 100,
        amountMinor: 0,
        occurredAt: 0,
        localDate: "2026-12-01",
        note: "",
        accountId: "bank",
      }).ok,
    ).toBe(false);
  });
});

describe("createLendingEntry", () => {
  it("maps lent/repaymentMade to expense and the other kinds to income", () => {
    for (const [kind, expected] of [
      ["lent", "expense"],
      ["repaymentMade", "expense"],
      ["borrowed", "income"],
      ["repaymentReceived", "income"],
    ] as const) {
      const result = createLendingEntry({
        kind,
        amountMinor: 1_000,
        personId: "p",
        occurredAt: 0,
        localDate: "2026-12-01",
        note: "",
        accountId: "bank",
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.transaction?.type).toBe(expected);
    }
  });

  it("does not create a second transaction for split-derived entries", () => {
    const result = createLendingEntry({
      kind: "lent",
      amountMinor: 1_000,
      personId: "p",
      occurredAt: 0,
      localDate: "2026-12-01",
      note: "",
      isSplitDerived: true,
      sourceTransactionId: "tx",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.transaction).toBeNull();
      expect(result.value.entry.sourceTransactionId).toBe("tx");
    }
  });

  it("requires a parent for split-derived entries", () => {
    expect(
      createLendingEntry({
        kind: "lent",
        amountMinor: 1_000,
        personId: "p",
        occurredAt: 0,
        localDate: "2026-12-01",
        note: "",
        isSplitDerived: true,
      }).ok,
    ).toBe(false);
  });
});
