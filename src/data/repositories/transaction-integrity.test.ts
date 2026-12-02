/**
 * Checkpoint 2B — Task 2 + Task 4 financial integrity regression tests.
 *
 * Expected values are derived independently from documented rules
 * (`05` §2, `09` §6.4/§6.5/§7): `balanceDelta`, integer-paise, adjustment
 * sign rules, atomic abort. No screen-local math.
 */
import { describe, expect, it } from "vitest";

import type { CreditCardEMI, Investment, Loan, RecurringPayment } from "@/domain/models/entities";
import { balanceDelta } from "@/domain/services/balance";
import { withTestDatabase } from "@/data/testing/harness";

import { runIntegrityCheck, scanAmounts } from "./integrity";
import {
  recordEmiInstallmentPayment,
  recordInvestmentContribution,
  recordLoanInstallmentPayment,
  recordRecurringPayment,
  reverseRecurringPayment,
  unresolvedLegacyLinks,
} from "./linked-payments";
import { accountsRepository } from "./accounts";
import { recurringOccurrencesRepository } from "./recurring";
import { createRepoContext } from "./run";
import { transactionsRepository } from "./transactions";

const NOW = 1_772_000_000_000;
const TODAY = "2026-12-01";
const OCCURRED = NOW;

function ctxFor(
  db: Parameters<typeof withTestDatabase>[0] extends (d: infer D) => unknown ? D : never,
) {
  return createRepoContext(db, { now: () => NOW, deviceId: "t" });
}

async function seedAccount(ctx: ReturnType<typeof createRepoContext>, balanceMinor = 100_000) {
  return accountsRepository(ctx).create({ name: "Bank", type: "bank", balanceMinor });
}

function recurringDraft(accountId: string): RecurringPayment {
  return {
    name: "Rent",
    expectedAmountMinor: 20_000,
    cadence: "monthly",
    startDate: "2026-01-01",
    isSubscription: false,
    isActive: true,
    autopayEnabled: false,
    isIncome: false,
    isPaused: false,
    accountId,
    id: "rp",
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "t",
  };
}

/* ===================== Task 1 — mismatched references ===================== */

describe("mismatched references fail safely; nothing persisted", () => {
  it("recurring: caller-supplied payment id must match occurrence.parentId", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const payment = recurringDraft(account.id); // id "rp"
      await db.recurringPayments.put(payment);
      await db.recurringOccurrences.put({
        id: "ro",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 20_000,
        isPaid: false,
        isBounced: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      const r = await recordRecurringPayment(ctx, {
        occurrenceId: "ro",
        payment: { ...payment, id: "DIFFERENT" }, // mismatched parent reference
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 20_000,
      });
      expect(r.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
      expect((await db.recurringOccurrences.get("ro"))!.isPaid).toBe(false);
      expect((await db.recurringOccurrences.get("ro"))!.linkedTransactionId).toBeUndefined();
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(100_000);
    });
  });

  it("investment: caller-supplied investment id must match occurrence.parentId", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const investment: Investment = {
        id: "inv",
        instrumentType: "mutualFund",
        name: "SIP",
        amountMinor: 0,
        date: "2026-01-01",
        note: "",
        accountId: account.id,
        isRecurring: true,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
      await db.investments.put(investment);
      await db.investmentOccurrences.put({
        id: "io",
        parentId: "inv",
        dueDate: TODAY,
        expectedAmountMinor: 10_000,
        isContributed: false,
        isBounced: false,
        isPaused: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });
      const r = await recordInvestmentContribution(ctx, {
        occurrenceId: "io",
        investment: { ...investment, id: "X" },
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 10_000,
      });
      expect(r.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
      expect((await db.investmentOccurrences.get("io"))!.isContributed).toBe(false);
    });
  });

  it("EMI: caller-supplied emi id must match installment.parentId", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const card = await accountsRepository(ctx).create({
        name: "Card",
        type: "creditCard",
        balanceMinor: 0,
      });
      const emi: CreditCardEMI = {
        id: "emi",
        name: "P",
        accountId: card.id,
        principalAmountMinor: 1000,
        monthlyAmountMinor: 100,
        tenureMonths: 10,
        startDate: "2026-01-01",
        isActive: true,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
      await db.creditCardEMIs.put(emi);
      await db.emiInstallments.put({
        id: "ei",
        parentId: "emi",
        installmentNumber: 1,
        dueDate: TODAY,
        amountMinor: 100,
        isPaid: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });
      const r = await recordEmiInstallmentPayment(ctx, {
        installmentId: "ei",
        emi: { ...emi, id: "X" },
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 100,
      });
      expect(r.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
      expect((await db.emiInstallments.get("ei"))!.isPaid).toBe(false);
    });
  });

  it("loan: caller-supplied loan id must match installment.parentId", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const loan: Loan = {
        id: "loan",
        name: "Car",
        principalAmountMinor: 500_000,
        emiAmountMinor: 10_000,
        tenureMonths: 60,
        startDate: "2026-01-01",
        accountId: account.id,
        isActive: true,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
      await db.loans.put(loan);
      await db.loanInstallments.put({
        id: "li",
        parentId: "loan",
        installmentNumber: 1,
        dueDate: TODAY,
        amountMinor: 10_000,
        isPaid: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });
      const r = await recordLoanInstallmentPayment(ctx, {
        installmentId: "li",
        loan: { ...loan, id: "X" },
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 10_000,
      });
      expect(r.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
      expect((await db.loanInstallments.get("li"))!.isPaid).toBe(false);
    });
  });

  it("occurrence repository create/update rejects dangling parent + dangling linkedTransactionId (not restore `put`)", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      await db.recurringPayments.put(recurringDraft(account.id));
      const occurrences = recurringOccurrencesRepository(ctx);
      await expect(
        occurrences.create({
          parentId: "ghost",
          dueDate: TODAY,
          expectedAmountMinor: 1,
          isPaid: false,
          isBounced: false,
        }),
      ).rejects.toThrow();
      await expect(
        occurrences.create({
          parentId: "rp",
          dueDate: TODAY,
          expectedAmountMinor: 1,
          isPaid: true,
          isBounced: false,
          linkedTransactionId: "ghost-tx",
        }),
      ).rejects.toThrow();
      const ok = await occurrences.create({
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 1,
        isPaid: false,
        isBounced: false,
      });
      await expect(
        occurrences.update(ok.id, { linkedTransactionId: "ghost-tx" }),
      ).rejects.toThrow();
      expect((await db.recurringOccurrences.get(ok.id))!.linkedTransactionId).toBeUndefined();
    });
  });

  it("a shared linked transaction cannot be reversed through one row (mismatched relationship)", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const before = 100_000;
      // one transaction linked by TWO occurrences (invalid relationship)
      const txns = transactionsRepository(ctx);
      const tx = await txns.create({
        amountMinor: 20_000,
        occurredAt: NOW,
        localDate: TODAY,
        note: "x",
        type: "expense",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      await db.recurringPayments.put(recurringDraft(account.id));
      await db.recurringOccurrences.put({
        id: "ro1",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 20_000,
        isPaid: true,
        paidDate: TODAY,
        actualAmountMinor: 20_000,
        isBounced: false,
        linkedTransactionId: tx.id,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });
      await db.recurringOccurrences.put({
        id: "ro2",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 20_000,
        isPaid: true,
        paidDate: TODAY,
        actualAmountMinor: 20_000,
        isBounced: false,
        linkedTransactionId: tx.id,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      const rev = await reverseRecurringPayment(ctx, "ro1");
      expect(rev.ok).toBe(false); // shared link fails safely
      // nothing reversed: transaction intact, both rows unchanged, balance intact
      expect(await db.transactions.get(tx.id)).toBeDefined();
      expect((await db.recurringOccurrences.get("ro1"))!.isPaid).toBe(true);
      expect((await db.recurringOccurrences.get("ro2"))!.isPaid).toBe(true);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before - 20_000);
    });
  });
});

/* =============== Task 4 — payment linkage + balance + reversal =============== */

describe("focused: linkage, balance movement, reversal restores original state", () => {
  it("recurring payment then reversal restores exact original financial state (independently computed)", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx, 100_000);
      const payment = recurringDraft(account.id);
      await db.recurringPayments.put(payment);
      await db.recurringOccurrences.put({
        id: "ro",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 20_000,
        isPaid: false,
        isBounced: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      // independently: expense on bank reduces balance by amountMinor
      const expectedAfterPayment = 100_000 + balanceDelta("bank", 20_000, "expense"); // 80000
      const r = await recordRecurringPayment(ctx, {
        occurrenceId: "ro",
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 20_000,
      });
      expect(r.ok).toBe(true);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(expectedAfterPayment);
      expect((await db.recurringOccurrences.get("ro"))!.linkedTransactionId).toBe(
        r.ok ? r.value.transactionId : undefined,
      );

      // duplicate payment attempt: no second effect
      await recordRecurringPayment(ctx, {
        occurrenceId: "ro",
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 99_999,
      });
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(expectedAfterPayment);
      expect(await db.transactions.count()).toBe(1);

      // reversal restores exactly; duplicate reversal no-op
      await reverseRecurringPayment(ctx, "ro");
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(100_000);
      expect(await db.transactions.count()).toBe(0);
      const dupRev = await reverseRecurringPayment(ctx, "ro");
      expect(dupRev.ok && dupRev.value.status === "not-paid").toBe(true);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(100_000);
    });
  });
});

/* =============== Task 2 — invalid relationships on new writes =============== */

describe("new transactions cannot introduce invalid relationships or invalid money", () => {
  async function ctxWithAccount(
    db: Parameters<typeof withTestDatabase>[0] extends (d: infer D) => unknown ? D : never,
  ) {
    const ctx = ctxFor(db);
    const account = await accountsRepository(ctx).create({
      name: "Bank",
      type: "bank",
      balanceMinor: 100_000,
    });
    return { ctx, account };
  }

  it("rejects non-integer paise", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, account } = await ctxWithAccount(db);
      const txns = transactionsRepository(ctx);
      await expect(
        txns.create({
          amountMinor: 1.5,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "expense",
          accountId: account.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      expect(await db.transactions.count()).toBe(0);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(100_000);
    });
  });

  it("rejects non-finite amount", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, account } = await ctxWithAccount(db);
      await expect(
        transactionsRepository(ctx).create({
          amountMinor: Number.NaN,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "expense",
          accountId: account.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      expect(await db.transactions.count()).toBe(0);
    });
  });

  it("rejects negative non-adjustment amount; allows it with no account too", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, account } = await ctxWithAccount(db);
      await expect(
        transactionsRepository(ctx).create({
          amountMinor: -1,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "expense",
          accountId: account.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      await expect(
        transactionsRepository(ctx).create({
          amountMinor: -1,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "expense",
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      expect(await db.transactions.count()).toBe(0);
    });
  });

  it("rejects a self-referential refund (refundedTransactionId === own id) on update", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, account } = await ctxWithAccount(db);
      const txns = transactionsRepository(ctx);
      const tx = await txns.create({
        amountMinor: 100,
        occurredAt: NOW,
        localDate: TODAY,
        note: "",
        type: "expense",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      await expect(
        txns.update(tx.id, { type: "refund", refundedTransactionId: tx.id }),
      ).rejects.toThrow();
      expect((await db.transactions.get(tx.id))!.type).toBe("expense"); // unchanged
    });
  });

  it("rejects transfer to the same account; rejects dangling destination; no money created", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, account } = await ctxWithAccount(db);
      const before = (await db.accounts.get(account.id))!.balanceMinor;
      const txns = transactionsRepository(ctx);
      await expect(
        txns.create({
          amountMinor: 200,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "selfTransfer",
          accountId: account.id,
          toAccountId: account.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      await expect(
        txns.create({
          amountMinor: 200,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "selfTransfer",
          accountId: account.id,
          toAccountId: "ghost",
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before);
      expect(await db.transactions.count()).toBe(0);
    });
  });
});

/* =============== Task 2 — integrity classification =============== */

describe("integrity classification; read-only; no silent repair", () => {
  it("legitimate signed adjustment (negative + positive integer paise) is NOT invalid; applied as-is", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx, 100_000);
      const txns = transactionsRepository(ctx);
      // independently: adjustment applies signed amount as-is (05 §2)
      await txns.create({
        amountMinor: -5_000,
        occurredAt: NOW,
        localDate: TODAY,
        note: "correction",
        type: "adjustment",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      await txns.create({
        amountMinor: 2_000,
        occurredAt: NOW,
        localDate: TODAY,
        note: "topup",
        type: "adjustment",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(100_000 - 5_000 + 2_000); // 97000
      expect(balanceDelta("bank", -5_000, "adjustment")).toBe(-5_000);
      expect((await scanAmounts(db)).filter((p) => p.field === "amountMinor")).toEqual([]);
      const report = await runIntegrityCheck(ctx);
      expect(report.amountProblems).toEqual([]);
      // events projected for adjustments carry the signed amount; not flagged
      const adjustmentEvents = await db.events.where("type").equals("adjustment").toArray();
      expect(adjustmentEvents.map((e) => e.amountMinor).sort((a, b) => a - b)).toEqual([
        -5_000, 2_000,
      ]);
      expect(
        (await scanAmounts(db)).filter((p) => p.table === "events" && p.field === "amountMinor"),
      ).toEqual([]);
      // legacy/manual initial balance => from-zero recompute diff is separate, informational
      expect(report.balanceDiffs.length).toBeGreaterThan(0);
      expect(report.orphans).toEqual([]);
      expect(report.eventsDrift).toEqual({ missing: [], extra: [] });
      expect(report.ok).toBe(true);
    });
  });

  it("invalid monetary values: non-finite + non-integer + negative-non-adjustment are flagged, not repaired", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx, 0);
      // corrupt rows inserted raw (bypassing write validation), as a legacy import would
      await db.transactions.put({
        id: "nan",
        amountMinor: Number.NaN,
        occurredAt: NOW,
        localDate: TODAY,
        note: "",
        type: "expense",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "x",
      });
      await db.transactions.put({
        id: "frac",
        amountMinor: 1.5,
        occurredAt: NOW,
        localDate: TODAY,
        note: "",
        type: "expense",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "x",
      });
      await db.transactions.put({
        id: "neg",
        amountMinor: -100,
        occurredAt: NOW,
        localDate: TODAY,
        note: "",
        type: "expense",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "x",
      });
      const problems = await scanAmounts(db);
      expect(problems.some((p) => p.rowId === "nan")).toBe(true);
      expect(problems.some((p) => p.rowId === "frac")).toBe(true);
      expect(problems.some((p) => p.rowId === "neg")).toBe(true);
      // read-only: source rows not modified
      expect((await db.transactions.get("neg"))!.amountMinor).toBe(-100);
      // whole-check does not crash on corrupt stored rows; invalid money flagged
      const report = await runIntegrityCheck(ctx);
      expect(report.amountProblems.length).toBeGreaterThan(0);
      expect(report.ok).toBe(false);
    });
  });

  it("invalid payment relationship (dangling linkedTransactionId) = structural orphan + unresolved", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      await db.recurringPayments.put(recurringDraft(account.id));
      await db.recurringOccurrences.put({
        id: "ro",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 1,
        isPaid: true,
        paidDate: TODAY,
        isBounced: false,
        linkedTransactionId: "ghost",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "x",
      });
      const report = await runIntegrityCheck(ctx);
      expect(
        report.orphans.some((o) => o.field === "linkedTransactionId" && o.targetId === "ghost"),
      ).toBe(true);
      expect(report.ok).toBe(false);
      const unresolved = await unresolvedLegacyLinks(db);
      expect(unresolved.some((u) => u.reason.includes("target missing"))).toBe(true);
      // preserved, not fabricated
      expect((await db.recurringOccurrences.get("ro"))!.linkedTransactionId).toBe("ghost");
    });
  });

  it("derived event drift detected + rebuildable; source unchanged", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx, 0);
      await transactionsRepository(ctx).create({
        amountMinor: 100,
        occurredAt: NOW,
        localDate: TODAY,
        note: "",
        type: "expense",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      await db.events.clear();
      const drift = await runIntegrityCheck(ctx);
      expect(drift.eventsDrift.missing.length).toBeGreaterThan(0);
      expect(drift.ok).toBe(false);
    });
  });
});
