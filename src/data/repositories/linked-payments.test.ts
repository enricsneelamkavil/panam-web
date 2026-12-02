/**
 * Checkpoint 2B — linked-payment relationship contracts + financial integrity.
 *
 * Expected values are derived independently from documented rules
 * (`05` §2, `09` §7.3): `balanceDelta`, `applyTransaction`, D-09.
 *
 * NOTE: atomicity tests are `fake-indexeddb` SIMULATED transaction-abort
 * (a forced failure inside the `write()` transaction asserts rollback);
 * real-browser tab-termination is NOT proven here.
 */
import { describe, expect, it, vi } from "vitest";

import type {
  CreditCardEMI,
  Investment,
  InvestmentOccurrence,
  Loan,
  LoanInstallment,
  RecurringOccurrence,
  RecurringPayment,
} from "@/domain/models/entities";
import { balanceDelta } from "@/domain/services/balance";
import { withTestDatabase } from "@/data/testing/harness";
import type { PanamDatabase } from "@/data/db/schema";

import { runIntegrityCheck, scanAmounts } from "./integrity";
import {
  recordEmiInstallmentPayment,
  recordInvestmentContribution,
  recordLoanInstallmentPayment,
  recordRecurringPayment,
  reverseEmiInstallmentPayment,
  reverseInvestmentContribution,
  reverseLoanInstallmentPayment,
  reverseRecurringPayment,
  unresolvedLegacyLinks,
} from "./linked-payments";
import { createRepoContext } from "./run";
import { accountsRepository } from "./accounts";
import { transactionsRepository } from "./transactions";

const NOW = 1_772_000_000_000;
const TODAY = "2026-12-01";
const OCCURRED = NOW;

function ctxFor(db: PanamDatabase) {
  return createRepoContext(db, { now: () => NOW, deviceId: "t" });
}

/* ------------------------------ seeds ------------------------------ */

async function seedAccount(ctx: ReturnType<typeof createRepoContext>, balanceMinor = 100_000) {
  return accountsRepository(ctx).create({ name: "Bank", type: "bank", balanceMinor });
}
async function seedCard(ctx: ReturnType<typeof createRepoContext>) {
  return accountsRepository(ctx).create({ name: "Card", type: "creditCard", balanceMinor: 0 });
}

function recurringDraft(accountId?: string, isIncome = false) {
  return {
    name: "Rent",
    expectedAmountMinor: 20_000,
    cadence: "monthly" as const,
    startDate: "2026-01-01",
    isSubscription: false,
    isActive: true,
    autopayEnabled: false,
    isIncome,
    isPaused: false,
    ...(accountId ? { accountId } : {}),
  };
}

/* ============================ Task 4 tests ============================ */

describe("Task 1+4 — payment-to-transaction linkage, atomicity, balance, reversal, idempotency", () => {
  /* ---------- recurring occurrences ---------- */
  it("recurring: records linked transaction atomically; correct balance; reversal restores; no duplicates", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const before = (await db.accounts.get(account.id))!.balanceMinor;

      const payment: RecurringPayment = {
        ...recurringDraft(account.id),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
      await db.recurringPayments.put(payment);
      const occurrence: RecurringOccurrence = {
        id: "ro",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 20_000,
        isPaid: false,
        isBounced: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
      await db.recurringOccurrences.put(occurrence);

      const recorded = await recordRecurringPayment(ctx, {
        occurrenceId: "ro",
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 20_000,
      });
      expect(recorded.ok).toBe(true);
      if (!recorded.ok) return;
      expect(recorded.value.status).toBe("recorded");
      const txId = recorded.value.transactionId!;
      expect(txId).toBeTruthy();

      // linkage + occurrence state
      const occ = (await db.recurringOccurrences.get("ro"))!;
      expect(occ.linkedTransactionId).toBe(txId);
      expect(occ.isPaid).toBe(true);
      expect(occ.actualAmountMinor).toBe(20_000);

      // transaction correct + single
      const tx = (await db.transactions.get(txId))!;
      expect(tx.type).toBe("expense");
      expect(tx.amountMinor).toBe(20_000);
      expect(tx.accountId).toBe(account.id);
      expect(await db.transactions.count()).toBe(1);

      // correct balance movement (independently: expense on bank)
      const expectedDelta = balanceDelta("bank", 20_000, "expense"); // -20000
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before + expectedDelta);

      // event projected once
      expect((await db.events.where("sourceId").equals("ro").toArray()).length).toBe(1);

      // duplicate payment attempt: no second transaction / balance / event
      const again = await recordRecurringPayment(ctx, {
        occurrenceId: "ro",
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 99_999,
      });
      expect(again.ok).toBe(true);
      if (again.ok) {
        expect(again.value.status).toBe("already-paid");
        expect(again.value.transactionId).toBe(txId);
      }
      expect(await db.transactions.count()).toBe(1);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before + expectedDelta);

      // reversal restores original financial state
      const reversed = await reverseRecurringPayment(ctx, "ro");
      expect(reversed.ok).toBe(true);
      if (reversed.ok) expect(reversed.value.status).toBe("reversed");
      expect(await db.transactions.count()).toBe(0);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before); // restored once
      const occAfter = (await db.recurringOccurrences.get("ro"))!;
      expect(occAfter.isPaid).toBe(false);
      expect(occAfter.linkedTransactionId).toBeUndefined();
      expect(occAfter.actualAmountMinor).toBeUndefined();
      expect((await db.events.where("sourceId").equals("ro").toArray()).length).toBe(0);

      // duplicate reversal attempt: no-op, balance not reversed twice
      const reversedAgain = await reverseRecurringPayment(ctx, "ro");
      expect(reversedAgain.ok).toBe(true);
      if (reversedAgain.ok) expect(reversedAgain.value.status).toBe("not-paid");
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before);
      expect(await db.transactions.count()).toBe(0);
    });
  });

  it("recurring income template (D-09 X-4): records income; balance credited; reversal restores", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx, 0);
      const payment: RecurringPayment = {
        ...recurringDraft(account.id, true),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
      await db.recurringPayments.put(payment);
      await db.recurringOccurrences.put({
        id: "ro",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 50_000,
        isPaid: false,
        isBounced: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      const r = await recordRecurringPayment(ctx, {
        occurrenceId: "ro",
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 50_000,
      });
      expect(r.ok).toBe(true);
      const txId = (r.ok ? r.value.transactionId : null)!;
      expect((await db.transactions.get(txId))!.type).toBe("income");
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(
        0 + balanceDelta("bank", 50_000, "income"),
      ); // +50000
      const ev = await db.events.where("sourceId").equals("ro").first();
      expect(ev?.type).toBe("income"); // D-09 X-4

      await reverseRecurringPayment(ctx, "ro");
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(0);
    });
  });

  /* ---------- investment contributions ---------- */
  it("investment: linked contribution transaction; expense balance; reversal; no duplicate", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const before = 100_000;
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
      const occurrence: InvestmentOccurrence = {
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
      };
      await db.investmentOccurrences.put(occurrence);

      const r = await recordInvestmentContribution(ctx, {
        occurrenceId: "io",
        investment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 10_000,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const txId = r.value.transactionId!;
      expect((await db.investmentOccurrences.get("io"))!.linkedTransactionId).toBe(txId);
      expect((await db.investmentOccurrences.get("io"))!.isContributed).toBe(true);
      expect((await db.transactions.get(txId))!.type).toBe("expense");
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(
        before + balanceDelta("bank", 10_000, "expense"),
      );

      // duplicate
      const again = await recordInvestmentContribution(ctx, {
        occurrenceId: "io",
        investment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 5,
      });
      expect(again.ok && again.value.status === "already-paid").toBe(true);
      expect(await db.transactions.count()).toBe(1);

      // reversal + duplicate reversal
      expect((await reverseInvestmentContribution(ctx, "io")).ok).toBe(true);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before);
      expect(await db.transactions.count()).toBe(0);
      const again2 = await reverseInvestmentContribution(ctx, "io");
      expect(again2.ok && again2.value.status === "not-paid").toBe(true);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before);
    });
  });

  /* ---------- EMI installments ---------- */
  it("EMI: card expense increases debt; linked; reversal reduces debt back; no duplicate", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const card = await seedCard(ctx);
      const emi: CreditCardEMI = {
        id: "emi",
        name: "Phone",
        accountId: card.id,
        principalAmountMinor: 100_000,
        monthlyAmountMinor: 10_000,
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
        amountMinor: 10_000,
        isPaid: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      const r = await recordEmiInstallmentPayment(ctx, {
        installmentId: "ei",
        emi,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 10_000,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const txId = r.value.transactionId!;
      expect((await db.emiInstallments.get("ei"))!.linkedTransactionId).toBe(txId);
      expect((await db.emiInstallments.get("ei"))!.isPaid).toBe(true);
      expect((await db.transactions.get(txId))!.accountId).toBe(card.id);
      // expense on creditCard -> balanceDelta = -amount * -1 = +amount (more debt)
      expect((await db.accounts.get(card.id))!.balanceMinor).toBe(
        0 + balanceDelta("creditCard", 10_000, "expense"),
      ); // +10000
      expect((await db.events.where("sourceId").equals("ei").first())?.type).toBe("emi");

      // duplicate
      expect(
        (
          await recordEmiInstallmentPayment(ctx, {
            installmentId: "ei",
            emi,
            today: TODAY,
            occurredAt: OCCURRED,
            actualAmountMinor: 1,
          })
        ).ok,
      ).toBe(true);
      expect(await db.transactions.count()).toBe(1);

      // reversal restores + duplicate reversal
      expect((await reverseEmiInstallmentPayment(ctx, "ei")).ok).toBe(true);
      expect((await db.accounts.get(card.id))!.balanceMinor).toBe(0);
      expect(await db.transactions.count()).toBe(0);
      const again = await reverseEmiInstallmentPayment(ctx, "ei");
      expect(again.ok && again.value.status === "not-paid").toBe(true);
      expect((await db.accounts.get(card.id))!.balanceMinor).toBe(0);
    });
  });

  /* ---------- loan installments ---------- */
  it("loan: expense from loan account; linked; reversal; no duplicate", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const before = 100_000;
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
      const installment: LoanInstallment = {
        id: "li",
        parentId: "loan",
        installmentNumber: 1,
        dueDate: TODAY,
        amountMinor: 10_000,
        isPaid: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
      await db.loanInstallments.put(installment);

      const r = await recordLoanInstallmentPayment(ctx, {
        installmentId: "li",
        loan,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 10_000,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const txId = r.value.transactionId!;
      expect((await db.loanInstallments.get("li"))!.linkedTransactionId).toBe(txId);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(
        before + balanceDelta("bank", 10_000, "expense"),
      );
      expect((await db.events.where("sourceId").equals("li").first())?.type).toBe("loan");

      expect(
        (
          await recordLoanInstallmentPayment(ctx, {
            installmentId: "li",
            loan,
            today: TODAY,
            occurredAt: OCCURRED,
            actualAmountMinor: 1,
          })
        ).ok,
      ).toBe(true);
      expect(await db.transactions.count()).toBe(1);

      expect((await reverseLoanInstallmentPayment(ctx, "li")).ok).toBe(true);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before);
      expect(await db.transactions.count()).toBe(0);
      const again = await reverseLoanInstallmentPayment(ctx, "li");
      expect(again.ok && again.value.status === "not-paid").toBe(true);
    });
  });
});

/* -------------------- legitimate no-transaction path -------------------- */
describe("Task 1+4 — legitimate operations intentionally creating no transaction", () => {
  it("createTransaction:false marks paid WITHOUT a transaction or balance change; reversal reverses nothing", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const before = 100_000;
      const payment: RecurringPayment = {
        ...recurringDraft(account.id),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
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
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 20_000,
        createTransaction: false,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.status).toBe("no-transaction");
      expect(r.value.transactionId).toBeNull();
      expect(await db.transactions.count()).toBe(0);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before); // no balance movement
      const occ = (await db.recurringOccurrences.get("ro"))!;
      expect(occ.isPaid).toBe(true);
      expect(occ.linkedTransactionId).toBeUndefined(); // nothing fabricated

      const rev = await reverseRecurringPayment(ctx, "ro");
      expect(rev.ok).toBe(true);
      if (rev.ok) expect(rev.value.status).toBe("reversed-unlinked-legacy");
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before);
      expect((await db.recurringOccurrences.get("ro"))!.isPaid).toBe(false);
    });
  });
});

/* ------------------ missing / mismatched references ------------------ */
describe("Task 1+4 — missing and mismatched transaction references fail safely", () => {
  it("unknown occurrence/installment id -> not-found, nothing changes", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const r = await recordRecurringPayment(ctx, {
        occurrenceId: "ghost",
        payment: { ...recurringDraft("x"), id: "x", createdAt: NOW, updatedAt: NOW, deviceId: "t" },
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 1,
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.kind).toBe("not-found");
      const rev = await reverseEmiInstallmentPayment(ctx, "ghost");
      expect(rev.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
    });
  });

  it("missing referenced account -> rejected; nothing persisted", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const payment: RecurringPayment = {
        ...recurringDraft("ghost-account"),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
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
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 20_000,
      });
      expect(r.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
      expect((await db.recurringOccurrences.get("ro"))!.isPaid).toBe(false);
      expect((await db.recurringOccurrences.get("ro"))!.linkedTransactionId).toBeUndefined();
    });
  });

  it("missing parent recurring payment -> rejected", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const payment: RecurringPayment = {
        ...recurringDraft(),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
      await db.recurringOccurrences.put({
        id: "ro",
        parentId: "ghost-parent",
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
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 20_000,
      });
      expect(r.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
    });
  });

  it("reversal with linkedTransactionId pointing at a missing transaction -> fails safely, nothing reversed", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const before = 100_000;
      // legacy/inconsistent: paid + linked to a transaction that doesn't exist
      await db.recurringPayments.put({
        ...recurringDraft(account.id),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });
      await db.recurringOccurrences.put({
        id: "ro",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 20_000,
        isPaid: true,
        paidDate: TODAY,
        actualAmountMinor: 20_000,
        isBounced: false,
        linkedTransactionId: "ghost-tx",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      const rev = await reverseRecurringPayment(ctx, "ro");
      expect(rev.ok).toBe(false); // not silently unpaid; no reversal
      expect((await db.recurringOccurrences.get("ro"))!.isPaid).toBe(true); // unchanged
      expect((await db.recurringOccurrences.get("ro"))!.linkedTransactionId).toBe("ghost-tx");
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before); // not reversed
    });
  });

  it("mismatched transaction reference cannot be injected by a caller; reversal uses the stored linkedTransactionId", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const before = 100_000;
      const txns = transactionsRepository(ctx);
      // an unrelated valid transaction
      const unrelated = await txns.create({
        amountMinor: 5_000,
        occurredAt: NOW,
        localDate: TODAY,
        note: "x",
        type: "expense",
        accountId: account.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });

      const emi: CreditCardEMI = {
        id: "emi",
        name: "P",
        accountId: account.id,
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
        isPaid: true,
        paidDate: TODAY,
        linkedTransactionId: "NOT-THE-PAYMENT",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      });

      // linked points to a missing txn -> fail safe; the unrelated valid txn is untouched
      const rev = await reverseEmiInstallmentPayment(ctx, "ei");
      expect(rev.ok).toBe(false);
      expect(await db.transactions.get(unrelated.id)).toBeDefined();
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before - 5_000); // only the unrelated txn's effect; not reversed
    });
  });

  it("transactions.create/update reject dangling account/category/person/transaction references", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const txns = transactionsRepository(ctx);
      await expect(
        txns.create({
          amountMinor: 100,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "expense",
          accountId: "ghost",
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      await expect(
        txns.create({
          amountMinor: 100,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "expense",
          accountId: account.id,
          categoryId: "ghost",
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      await expect(
        txns.create({
          amountMinor: 100,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "expense",
          accountId: account.id,
          paidByPersonId: "ghost",
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      await expect(
        txns.create({
          amountMinor: 100,
          occurredAt: NOW,
          localDate: TODAY,
          note: "",
          type: "refund",
          accountId: account.id,
          refundedTransactionId: "ghost",
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        }),
      ).rejects.toThrow();
      expect(await db.transactions.count()).toBe(0); // nothing partial persisted
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(100_000); // balance untouched
    });
  });
});

/* ---------------------- atomic rollback on failed writes ---------------------- */
describe("Task 4 — atomic rollback on failed writes (simulated abort, NOT real tab kill)", () => {
  it("invalid amount -> rejected before any write; no transaction, no occurrence change, no balance move", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const payment: RecurringPayment = {
        ...recurringDraft(account.id),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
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
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 0,
      });
      expect(r.ok).toBe(false);
      expect(await db.transactions.count()).toBe(0);
      expect((await db.recurringOccurrences.get("ro"))!.isPaid).toBe(false);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(100_000);
    });
  });

  it("forced failure INSIDE the transaction rolls back transaction + occurrence + balance + event", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const payment: RecurringPayment = {
        ...recurringDraft(account.id),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "t",
      };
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

      // force a failure after the transaction is created, inside the tx
      const spy = vi
        .spyOn(db.recurringOccurrences, "put")
        .mockRejectedValueOnce(new Error("simulated abort"));
      const r = await recordRecurringPayment(ctx, {
        occurrenceId: "ro",
        payment,
        today: TODAY,
        occurredAt: OCCURRED,
        actualAmountMinor: 20_000,
      });
      spy.mockRestore();

      expect(r.ok).toBe(false); // returned as Result, not thrown
      // rollback: no partial transaction, no occurrence change, no balance move, no event
      expect(await db.transactions.count()).toBe(0);
      expect((await db.recurringOccurrences.get("ro"))!.isPaid).toBe(false);
      expect((await db.recurringOccurrences.get("ro"))!.linkedTransactionId).toBeUndefined();
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(100_000);
      expect(await db.events.count()).toBe(0);
      // no drift
      const integrity = await runIntegrityCheck(ctx);
      expect(integrity.orphans).toEqual([]);
      expect(integrity.eventsDrift).toEqual({ missing: [], extra: [] });
    });
  });
});

/* ---------------------- legacy imported records ---------------------- */
describe("Task 1+4 — legacy imported records with unresolved links", () => {
  it("paid/contributed rows with no linkedTransactionId are preserved + reported; nothing fabricated; reversal reverses nothing", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      const before = 100_000;
      // legacy paid recurring occurrence, no linked transaction (pre-contract / v1 import)
      await db.recurringPayments.put({
        ...recurringDraft(account.id),
        id: "rp",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      });
      await db.recurringOccurrences.put({
        id: "ro",
        parentId: "rp",
        dueDate: TODAY,
        expectedAmountMinor: 20_000,
        isPaid: true,
        paidDate: TODAY,
        actualAmountMinor: 20_000,
        isBounced: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      });
      // legacy contributed investment occurrence, no link
      await db.investments.put({
        id: "inv",
        instrumentType: "stock",
        name: "X",
        amountMinor: 0,
        date: "2026-01-01",
        note: "",
        isRecurring: false,
        isActive: true,
        isPaused: false,
        autopayEnabled: false,
        priorAmountMinor: 0,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      });
      await db.investmentOccurrences.put({
        id: "io",
        parentId: "inv",
        dueDate: TODAY,
        expectedAmountMinor: 100,
        isContributed: true,
        contributedDate: TODAY,
        actualAmountMinor: 100,
        isBounced: false,
        isPaused: false,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      });

      const unresolved = await unresolvedLegacyLinks(db);
      expect(unresolved.length).toBe(2);
      expect(unresolved.every((u) => u.reason.includes("without linkedTransactionId"))).toBe(true);

      // nothing fabricated
      expect((await db.recurringOccurrences.get("ro"))!.linkedTransactionId).toBeUndefined();
      expect(await db.transactions.count()).toBe(0);

      // reversal of legacy paid row clears flag; reverses no transaction; balance unchanged
      const rev = await reverseRecurringPayment(ctx, "ro");
      expect(rev.ok && rev.value.status === "reversed-unlinked-legacy").toBe(true);
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(before);
      expect((await db.recurringOccurrences.get("ro"))!.isPaid).toBe(false);
    });
  });

  it("linkedTransactionId pointing to a missing transaction is reported as unresolved", async () => {
    await withTestDatabase(async (db) => {
      const account = {
        id: "a",
        name: "x",
        type: "bank" as const,
        balanceMinor: 0,
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      };
      await db.accounts.put(account);
      await db.loanInstallments.put({
        id: "li",
        parentId: "ghost-loan",
        installmentNumber: 1,
        dueDate: TODAY,
        amountMinor: 100,
        isPaid: true,
        paidDate: TODAY,
        linkedTransactionId: "ghost-tx",
        createdAt: NOW,
        updatedAt: NOW,
        deviceId: "import",
      });
      const unresolved = await unresolvedLegacyLinks(db);
      expect(unresolved.some((u) => u.reason.includes("target missing"))).toBe(true);
      expect((await db.loanInstallments.get("li"))!.linkedTransactionId).toBe("ghost-tx"); // preserved
    });
  });
});

/* ---------------------- Task 2 — financial integrity classification ---------------------- */
describe("Task 2 — valid signed monetary adjustments vs invalid monetary values", () => {
  it("negative adjustment is NOT flagged as invalid; balance applied as-is; from-zero recompute diff separate", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx, 100_000);
      await transactionsRepository(ctx).create({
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

      // correct signed balance
      expect((await db.accounts.get(account.id))!.balanceMinor).toBe(
        100_000 + balanceDelta("bank", -5_000, "adjustment"),
      ); // 95000
      expect(balanceDelta("bank", -5_000, "adjustment")).toBe(-5_000);

      const amountProblems = await scanAmounts(db);
      expect(amountProblems.filter((p) => p.field === "amountMinor")).toEqual([]); // signed adjustment not invalid
      const report = await runIntegrityCheck(ctx);
      expect(report.amountProblems).toEqual([]);
      expect(report.ok).toBe(true); // structural + amount + drift all clean
      // legacy/manual initial balance => from-zero recompute diff is a separate, informational class
      expect(report.balanceDiffs.length).toBeGreaterThan(0);
      expect(report.orphans).toEqual([]);
      expect(report.eventsDrift).toEqual({ missing: [], extra: [] });
    });
  });

  it("non-finite money is invalid; negative non-adjustment amount cannot be created", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const account = await seedAccount(ctx);
      await db.transactions.put({
        id: "bad",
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
        deviceId: "t",
      });
      expect(
        (await scanAmounts(db)).some((p) => p.rowId === "bad" && p.field === "amountMinor"),
      ).toBe(true);
      // non-adjustment negative amount cannot be written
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
    });
  });
});
