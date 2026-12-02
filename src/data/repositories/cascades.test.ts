/**
 * Delete rules — `03` §4, `09` §6.4, `10` Phase 2 acceptance: "cascade
 * exactly per `03` §4".
 *
 * Also asserts the event projection stays drift-free after every delete
 * (D-01): a source that stops projecting must lose its event in the same
 * transaction, and a surviving source must keep it.
 */

import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { accountsRepository } from "./accounts";
import { cardPaymentsRepository } from "./cardPayments";
import { categoriesRepository } from "./categories";
import { scanEventsDrift } from "./integrity";
import {
  creditCardEmisRepository,
  emiInstallmentsRepository,
  loansRepository,
  loanInstallmentsRepository,
} from "./loans";
import {
  lendingEntriesRepository,
  splitAllocationsRepository,
} from "./lending";
import { investmentsRepository, investmentOccurrencesRepository } from "./investments";
import { peopleRepository } from "./people";
import { recurringPaymentsRepository, recurringOccurrencesRepository } from "./recurring";
import { createRepoContext, type RepoContext } from "./run";
import { transactionsRepository } from "./transactions";

const NOW = 1_772_000_000_000;
const DEVICE = "test-device";

function ctxFor(db: PanamDatabase): RepoContext {
  return createRepoContext(db, { now: () => NOW, deviceId: DEVICE });
}

type Seeded = {
  bankId: string;
  cardId: string;
  categoryId: string;
  personId: string;
  txId: string;
  refundTxId: string;
  entryId: string;
  allocationWithEntryId: string;
  allocationPlainId: string;
  paymentId: string;
  occurrenceId: string;
  investmentId: string;
  investmentOccurrenceId: string;
  emiId: string;
  installmentId: string;
  loanId: string;
  loanInstallmentId: string;
  cardPaymentId: string;
};

/**
 * One graph exercising every relationship in `03` §4 plus the references
 * that must nullify: a split transaction with allocations and a lending
 * entry, paid occurrences/installments linked to the transaction, a refund
 * pointing at it, and a card payment.
 */
async function seedGraph(ctx: RepoContext): Promise<Seeded> {
  const accounts = accountsRepository(ctx);
  const categories = categoriesRepository(ctx);
  const people = peopleRepository(ctx);
  const transactions = transactionsRepository(ctx);
  const lendingEntries = lendingEntriesRepository(ctx);
  const splitAllocations = splitAllocationsRepository(ctx);
  const recurringPayments = recurringPaymentsRepository(ctx);
  const recurringOccurrences = recurringOccurrencesRepository(ctx);
  const investments = investmentsRepository(ctx);
  const investmentOccurrences = investmentOccurrencesRepository(ctx);
  const creditCardEMIs = creditCardEmisRepository(ctx);
  const emiInstallments = emiInstallmentsRepository(ctx);
  const loans = loansRepository(ctx);
  const loanInstallments = loanInstallmentsRepository(ctx);
  const cardPayments = cardPaymentsRepository(ctx);

  const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });
  const card = await accounts.create({
    name: "Card",
    type: "creditCard",
    balanceMinor: 0,
    creditLimitMinor: 100_000,
  });
  const category = await categories.create({
    name: "Food",
    icon: "utensils",
    isPreset: false,
    colorIndex: 0,
  });
  const person = await people.create({ name: "Ravi" });

  const tx = await transactions.create({
    amountMinor: 5_000,
    occurredAt: NOW,
    localDate: "2026-12-01",
    note: "dinner",
    type: "expense",
    accountId: bank.id,
    categoryId: category.id,
    isSplit: true,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  });
  const refundTx = await transactions.create({
    amountMinor: 500,
    occurredAt: NOW,
    localDate: "2026-12-02",
    note: "refund",
    type: "refund",
    accountId: bank.id,
    categoryId: category.id,
    refundedTransactionId: tx.id,
    isSplit: false,
    isLendingRepayment: false,
    isCardPaymentSettlement: false,
  });

  const entry = await lendingEntries.create({
    amountMinor: 2_500,
    occurredAt: NOW,
    localDate: "2026-12-01",
    note: "share",
    kind: "lent",
    personId: person.id,
    linkedTransactionId: tx.id,
  });
  const allocationWithEntry = await splitAllocations.create({
    amountMinor: 2_500,
    personId: person.id,
    transactionId: tx.id,
    lendingEntryId: entry.id,
  });
  const allocationPlain = await splitAllocations.create({
    amountMinor: 2_500,
    personId: person.id,
    transactionId: tx.id,
  });

  const payment = await recurringPayments.create({
    name: "Netflix",
    expectedAmountMinor: 649,
    cadence: "monthly",
    startDate: "2026-01-01",
    accountId: bank.id,
    categoryId: category.id,
    personId: person.id,
    isSubscription: true,
    isActive: true,
    autopayEnabled: false,
    isIncome: false,
    isPaused: false,
  });
  const occurrence = await recurringOccurrences.create({
    parentId: payment.id,
    dueDate: "2026-12-01",
    expectedAmountMinor: 649,
    actualAmountMinor: 649,
    isPaid: true,
    paidDate: "2026-12-01",
    isBounced: false,
    linkedTransactionId: tx.id,
  });

  const investment = await investments.create({
    instrumentType: "mutualFund",
    name: "Flexi",
    amountMinor: 100_000,
    date: "2026-01-01",
    note: "",
    accountId: bank.id,
    isRecurring: true,
    isActive: true,
    isPaused: false,
    autopayEnabled: false,
    priorAmountMinor: 0,
  });
  const investmentOccurrence = await investmentOccurrences.create({
    parentId: investment.id,
    dueDate: "2026-12-01",
    expectedAmountMinor: 10_000,
    actualAmountMinor: 10_000,
    isContributed: true,
    contributedDate: "2026-12-01",
    isBounced: false,
    isPaused: false,
    linkedTransactionId: tx.id,
  });

  const emi = await creditCardEMIs.create({
    name: "Phone EMI",
    accountId: card.id,
    principalAmountMinor: 54_000,
    monthlyAmountMinor: 4_500,
    tenureMonths: 12,
    startDate: "2026-01-01",
    isActive: true,
  });
  const installment = await emiInstallments.create({
    parentId: emi.id,
    installmentNumber: 1,
    dueDate: "2026-12-01",
    amountMinor: 4_500,
    isPaid: true,
    paidDate: "2026-12-01",
    linkedTransactionId: tx.id,
  });

  const loan = await loans.create({
    name: "Home loan",
    principalAmountMinor: 1_000_000,
    interestRate: 8.5,
    emiAmountMinor: 20_000,
    tenureMonths: 60,
    startDate: "2026-01-01",
    accountId: bank.id,
    isActive: true,
  });
  const loanInstallment = await loanInstallments.create({
    parentId: loan.id,
    installmentNumber: 1,
    dueDate: "2026-12-01",
    amountMinor: 20_000,
    isPaid: true,
    paidDate: "2026-12-01",
    linkedTransactionId: tx.id,
  });

  const cardPayment = await cardPayments.create({
    type: "billPayment",
    amountMinor: 8_000,
    extraUnloggedAmountMinor: 0,
    date: "2026-12-01",
    note: "bill",
    cardId: card.id,
    sourceAccountId: bank.id,
    sourceTransactionId: tx.id,
  });

  return {
    bankId: bank.id,
    cardId: card.id,
    categoryId: category.id,
    personId: person.id,
    txId: tx.id,
    refundTxId: refundTx.id,
    entryId: entry.id,
    allocationWithEntryId: allocationWithEntry.id,
    allocationPlainId: allocationPlain.id,
    paymentId: payment.id,
    occurrenceId: occurrence.id,
    investmentId: investment.id,
    investmentOccurrenceId: investmentOccurrence.id,
    emiId: emi.id,
    installmentId: installment.id,
    loanId: loan.id,
    loanInstallmentId: loanInstallment.id,
    cardPaymentId: cardPayment.id,
  };
}

async function expectNoDrift(ctx: RepoContext): Promise<void> {
  expect(await scanEventsDrift(ctx)).toEqual({ missing: [], extra: [] });
}

describe("transaction delete (03 §4 row 1)", () => {
  it("cascades allocations → lending entries and nullifies every reference", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const transactions = transactionsRepository(ctx);

      const eventsBefore = await db.events.toArray();
      expect(eventsBefore.length).toBeGreaterThanOrEqual(7);

      expect(await transactions.remove(ids.txId)).toBe(true);

      // Cascade: SplitAllocation rows first, then their LendingEntry rows.
      expect(await db.splitAllocations.count()).toBe(0);
      expect(await db.lendingEntries.count()).toBe(0);

      // Nullify: refund keeps existing but loses the pointer.
      const refund = await transactions.get(ids.refundTxId);
      expect(refund).not.toBeNull();
      expect(refund?.refundedTransactionId).toBeUndefined();

      // Linked occurrences are unlinked and un-paid; their events go too.
      const occurrence = await db.recurringOccurrences.get(ids.occurrenceId);
      expect(occurrence).toMatchObject({ isPaid: false });
      expect(occurrence?.linkedTransactionId).toBeUndefined();
      expect(occurrence?.actualAmountMinor).toBeUndefined();
      expect(occurrence?.paidDate).toBeUndefined();

      const investmentOccurrence = await db.investmentOccurrences.get(ids.investmentOccurrenceId);
      expect(investmentOccurrence).toMatchObject({ isContributed: false });
      expect(investmentOccurrence?.linkedTransactionId).toBeUndefined();

      for (const [table, id] of [
        ["emiInstallments", ids.installmentId],
        ["loanInstallments", ids.loanInstallmentId],
      ] as const) {
        const row = await db.table(table).get(id);
        expect(row).toMatchObject({ isPaid: false });
        expect(row?.linkedTransactionId).toBeUndefined();
        expect(row?.paidDate).toBeUndefined();
      }

      // The transaction's own event and every cascaded/unprojected event went.
      const sources = (await db.events.toArray()).map((e) => `${e.sourceType}:${e.sourceId}`);
      expect(sources).not.toContain(`transaction:${ids.txId}`);
      expect(sources).not.toContain(`lending:${ids.entryId}`);
      expect(sources).not.toContain(`recurring:${ids.occurrenceId}`);
      expect(sources).not.toContain(`investment:${ids.investmentOccurrenceId}`);
      expect(sources).not.toContain(`emi:${ids.installmentId}`);
      expect(sources).not.toContain(`loan:${ids.loanInstallmentId}`);
      // Surviving sources keep their events.
      expect(sources).toContain(`transaction:${ids.refundTxId}`);
      expect(sources).toContain(`cardPayment:${ids.cardPaymentId}`);

      await expectNoDrift(ctx);
    });
  });

  it("reverses the balance effect before deleting", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 10_000 });
      const tx = await transactions.create({
        amountMinor: 4_000,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        type: "expense",
        accountId: bank.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });
      expect((await accounts.get(bank.id))?.balanceMinor).toBe(6_000);

      await transactions.remove(tx.id);
      expect((await accounts.get(bank.id))?.balanceMinor).toBe(10_000);
    });
  });
});

describe("person delete (09 §6.4)", () => {
  it("deletes lending entries + their allocations, then nullifies the rest", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const people = peopleRepository(ctx);

      const result = await people.remove(ids.personId);
      expect(result).toEqual({ deleted: true, entriesRemoved: 1, allocationsRemoved: 2 });
      expect(await db.people.get(ids.personId)).toBeUndefined();

      // Lending entries (cascade) and every allocation touching the person.
      expect(await db.lendingEntries.count()).toBe(0);
      expect(await db.splitAllocations.count()).toBe(0);

      // Everything else survives with the reference cleared.
      expect(await db.transactions.count()).toBe(2);
      expect((await db.transactions.get(ids.txId))?.isSplit).toBe(true);

      const payment = await db.recurringPayments.get(ids.paymentId);
      expect(payment).not.toBeNull();
      expect(payment?.personId).toBeUndefined();

      const refund = await db.transactions.get(ids.refundTxId);
      expect(refund).not.toBeNull();

      // Events survive for living sources; personId is cleared on the rest.
      const events = await db.events.toArray();
      expect(events.some((e) => e.sourceType === "transaction")).toBe(true);
      expect(events.some((e) => e.personId === ids.personId)).toBe(false);

      await expectNoDrift(ctx);
    });
  });

  it("nullifies paidByPersonId on transactions", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const people = peopleRepository(ctx);
      const accounts = accountsRepository(ctx);
      const transactions = transactionsRepository(ctx);

      const person = await people.create({ name: "Me" });
      const bank = await accounts.create({ name: "Bank", type: "bank", balanceMinor: 0 });
      const tx = await transactions.create({
        amountMinor: 100,
        occurredAt: NOW,
        localDate: "2026-12-01",
        note: "",
        type: "expense",
        accountId: bank.id,
        paidByPersonId: person.id,
        isSplit: false,
        isLendingRepayment: false,
        isCardPaymentSettlement: false,
      });

      await people.remove(person.id);
      expect((await transactions.get(tx.id))?.paidByPersonId).toBeUndefined();
      await expectNoDrift(ctx);
    });
  });
});

describe("parent deletes (03 §4 rows 4–7)", () => {
  it("recurringPayment delete cascades occurrences", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const payments = recurringPaymentsRepository(ctx);

      const result = await payments.remove(ids.paymentId);
      expect(result).toEqual({ deleted: true, occurrencesRemoved: 1 });
      expect(await db.recurringOccurrences.count()).toBe(0);
      expect(
        (await db.events.toArray()).some((e) => e.sourceType === "recurring"),
      ).toBe(false);
      await expectNoDrift(ctx);
    });
  });

  it("investment delete cascades occurrences", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const investments = investmentsRepository(ctx);

      const result = await investments.remove(ids.investmentId);
      expect(result).toEqual({ deleted: true, occurrencesRemoved: 1 });
      expect(await db.investmentOccurrences.count()).toBe(0);
      expect(
        (await db.events.toArray()).some((e) => e.sourceType === "investment"),
      ).toBe(false);
      await expectNoDrift(ctx);
    });
  });

  it("creditCardEMI delete cascades installments", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const emis = creditCardEmisRepository(ctx);

      const result = await emis.remove(ids.emiId);
      expect(result).toEqual({ deleted: true, installmentsRemoved: 1 });
      expect(await db.emiInstallments.count()).toBe(0);
      expect((await db.events.toArray()).some((e) => e.sourceType === "emi")).toBe(false);
      await expectNoDrift(ctx);
    });
  });

  it("loan delete cascades installments", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const loans = loansRepository(ctx);

      const result = await loans.remove(ids.loanId);
      expect(result).toEqual({ deleted: true, installmentsRemoved: 1 });
      expect(await db.loanInstallments.count()).toBe(0);
      expect((await db.events.toArray()).some((e) => e.sourceType === "loan")).toBe(false);
      await expectNoDrift(ctx);
    });
  });

  it("splitAllocation delete cascades its lending entry (03 §4 row 2)", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const splitAllocations = splitAllocationsRepository(ctx);

      const result = await splitAllocations.remove(ids.allocationWithEntryId);
      expect(result).toEqual({ deleted: true, cascadedEntries: 1 });
      expect(await db.lendingEntries.get(ids.entryId)).toBeUndefined();
      expect(await db.splitAllocations.get(ids.allocationPlainId)).not.toBeNull();
      expect(
        (await db.events.toArray()).some((e) => e.sourceType === "lending"),
      ).toBe(false);
      await expectNoDrift(ctx);
    });
  });

  it("lendingEntry delete nullifies the allocation pointing at it", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const lendingEntries = lendingEntriesRepository(ctx);

      expect(await lendingEntries.remove(ids.entryId)).toBe(true);
      expect(await db.lendingEntries.get(ids.entryId)).toBeUndefined();

      const allocation = await db.splitAllocations.get(ids.allocationWithEntryId);
      expect(allocation).not.toBeNull();
      expect(allocation?.lendingEntryId).toBeUndefined();
      expect(
        (await db.events.toArray()).some((e) => e.sourceType === "lending"),
      ).toBe(false);
      await expectNoDrift(ctx);
    });
  });
});

describe("account delete (iOS parity, user decision)", () => {
  it("keeps transactions and nullifies every reference", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const accounts = accountsRepository(ctx);

      const transactionsBefore = await db.transactions.count();
      expect(await accounts.remove(ids.bankId)).toBe(true);

      // Transactions are kept (iOS parity), references cleared.
      expect(await db.transactions.count()).toBe(transactionsBefore);
      expect(await db.accounts.get(ids.bankId)).toBeUndefined();
      for (const tx of await db.transactions.toArray()) {
        expect(tx.accountId).toBeUndefined();
        expect(tx.toAccountId).toBeUndefined();
      }

      // Child rows survive with the account reference cleared.
      const payment = await db.recurringPayments.get(ids.paymentId);
      expect(payment?.accountId).toBeUndefined();
      const investment = await db.investments.get(ids.investmentId);
      expect(investment?.accountId).toBeUndefined();
      const loan = await db.loans.get(ids.loanId);
      expect(loan?.accountId).toBeUndefined();
      const cardPayment = await db.cardPayments.get(ids.cardPaymentId);
      expect(cardPayment?.sourceAccountId).toBeUndefined();
      // The credit card itself is a different account and stays linked.
      const emi = await db.creditCardEMIs.get(ids.emiId);
      expect(emi?.accountId).toBe(ids.cardId);

      // Events are kept but de-accounted, matching the surviving rows.
      const events = await db.events.toArray();
      expect(events.length).toBeGreaterThan(0);
      expect(events.some((e) => e.accountId === ids.bankId)).toBe(false);
      expect(events.some((e) => e.toAccountId === ids.bankId)).toBe(false);

      await expectNoDrift(ctx);
    });
  });

  it("removes the card's own references when the card account goes", async () => {
    await withTestDatabase(async (db) => {
      const ctx = ctxFor(db);
      const ids = await seedGraph(ctx);
      const accounts = accountsRepository(ctx);

      expect(await accounts.remove(ids.cardId)).toBe(true);

      const emi = await db.creditCardEMIs.get(ids.emiId);
      expect(emi?.accountId).toBeUndefined();
      const cardPayment = await db.cardPayments.get(ids.cardPaymentId);
      expect(cardPayment?.cardId).toBeUndefined();

      await expectNoDrift(ctx);
    });
  });
});
