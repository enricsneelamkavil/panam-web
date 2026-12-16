/**
 * v1 importer — `09` §14.1, `10` Phase 2 acceptance: "import
 * `backup-v1-full.json` counts/fields match", "corrupt backup rejected with
 * field-level error, existing data untouched", "monetary precision",
 * "unknown-ID resolution".
 *
 * The fixture mirrors the iOS `BackupPayload` shape byte-for-byte (seconds-
 * precision ISO, rupees, no web-only keys, no `events`).
 */

import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { loadFixture, withTestDatabase } from "@/data/testing/harness";

import { importV1Backup, restoreBackup } from "./restore";

const NOW = 1_772_000_000_000;
const EXPORTED_AT = Date.parse("2026-03-10T12:00:00Z");

const EXPECTED_COUNTS: Record<string, number> = {
  accounts: 2,
  categories: 2,
  creditLimitGroups: 0,
  transactions: 7,
  people: 1,
  lendingEntries: 1,
  splitAllocations: 1,
  recurringPayments: 1,
  recurringOccurrences: 2,
  investments: 1,
  investmentOccurrences: 1,
  creditCardEMIs: 1,
  emiInstallments: 1,
  loans: 1,
  loanInstallments: 1,
  cardPayments: 1,
};

/** Fresh copy per call: the parser mutates raw rows while converting. */
function fixture(): Record<string, unknown> {
  return loadFixture("backup-v1-full.json") as Record<string, unknown>;
}

describe("importV1Backup — backup-v1-full.json", () => {
  it("imports every table with the documented counts", async () => {
    await withTestDatabase(async (db) => {
      const result = await importV1Backup(db, fixture(), { now: () => NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value.version).toBe(1);
      expect(result.value.counts).toEqual(EXPECTED_COUNTS);
      // 7 transactions + paid/contributed rows + lending + card payment.
      expect(result.value.eventsRebuilt).toBe(13);
      expect(result.value.settingsApplied).toBe("lists");
      expect(await db.events.count()).toBe(13);

      for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
        expect(await db.table(table).count()).toBe(count);
      }
    });
  });

  it("converts fields: rupees → paise, iOS enums, IST local dates", async () => {
    await withTestDatabase(async (db) => {
      const result = await importV1Backup(db, fixture(), { now: () => NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      // Accounts: exact paise despite binary floating point (152340.55).
      const accounts = await db.accounts.toArray();
      const hdfc = accounts.find((a) => a.id === "acc-1");
      expect(hdfc).toMatchObject({
        name: "HDFC Savings",
        type: "bank",
        balanceMinor: 152_340_55,
        statementDay: 5,
        dueDay: 15,
        lastFourDigits: "1234",
        deviceId: "import",
      });
      expect(hdfc?.createdAt).toBe(Date.parse("2026-01-15T08:30:00Z"));
      // LocalDate fields decode as the IST day of the iOS start-of-day instant.
      expect(hdfc?.feeYearStartDate).toBe("2026-01-05");

      const icici = accounts.find((a) => a.id === "acc-2");
      expect(icici).toMatchObject({
        type: "creditCard",
        balanceMinor: 1_250_075,
        creditLimitMinor: 25_000_000,
        annualFeeMinor: 499_900,
        feeWaiverSpendTargetMinor: 15_000_000,
        network: "visa",
      });

      // Enum raw values translate both directions of the iOS tables.
      const txs = await db.transactions.toArray();
      const tx1 = txs.find((t) => t.id === "tx-1");
      expect(tx1).toMatchObject({
        amountMinor: 125_050,
        type: "expense",
        paymentMethod: "upi",
        upiApp: "GPay",
        merchantName: "BigBasket",
        localDate: "2026-03-01",
        // Derived web-only field: the raw list mirrors the method.
        paymentMethodsRaw: "upi",
        additionalPaymentMethods: [],
        deviceId: "import",
      });
      expect(tx1?.occurredAt).toBe(Date.parse("2026-03-01T10:30:00Z"));
      // Non-account/person rows synthesise createdAt from `exportedAt`.
      expect(tx1?.createdAt).toBe(EXPORTED_AT);

      expect(txs.find((t) => t.id === "tx-2")?.type).toBe("selfTransfer");
      expect(txs.find((t) => t.id === "tx-2")?.paymentMethod).toBe("netBanking");
      expect(txs.find((t) => t.id === "tx-4")?.type).toBe("cashWithdrawal");
      expect(txs.find((t) => t.id === "tx-5")?.type).toBe("taxAndFee");
      expect(txs.find((t) => t.id === "tx-6")?.type).toBe("refund");
      // The fixture carries no `refundedTransactionID` (iOS omits it), so the
      // field stays unset exactly as in the file.
      expect(txs.find((t) => t.id === "tx-6")?.refundedTransactionId).toBeUndefined();
      expect(txs.find((t) => t.id === "tx-3")?.myPortionMinor).toBe(150_000);

      // A percentage, not money: interestRate must not be multiplied by 100.
      const loan = await db.loans.get("loan-1");
      expect(loan?.interestRate).toBe(8.5);
      expect(loan?.principalAmountMinor).toBe(500_000_000);

      // LocalDate round trips through the 18:30Z ↔ IST-midnight encoding.
      const occurrence = await db.recurringOccurrences.get("ro-1");
      expect(occurrence).toMatchObject({
        dueDate: "2026-03-15",
        paidDate: "2026-03-16",
        isPaid: true,
        actualAmountMinor: 64_900,
      });

      const cardPayment = await db.cardPayments.get("cp-1");
      expect(cardPayment).toMatchObject({
        type: "billPayment",
        amountMinor: 800_000,
        feeAmountMinor: 0,
        extraUnloggedAmountMinor: 50_000,
        date: "2026-03-07",
      });
    });
  });

  it("assigns category colours deterministically (09 §14.1)", async () => {
    await withTestDatabase(async (db) => {
      const result = await importV1Backup(db, fixture(), { now: () => NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const categories = await db.categories.toArray();
      expect(categories.find((c) => c.id === "cat-1")?.colorIndex).toBe(0);
      expect(categories.find((c) => c.id === "cat-2")?.colorIndex).toBe(1);
    });
  });

  it("merges the four settings lists, everything else stays default", async () => {
    await withTestDatabase(async (db) => {
      const result = await importV1Backup(db, fixture(), { now: () => NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const settings = await db.settings.get("app");
      expect(settings).toMatchObject({
        id: "app",
        gmailSenderTerms: "alerts@hdfcbank.bank.in\nalerts@axis.bank.in",
        gmailStatementSenderTerms: "statements@hdfcbank.bank.in",
        gmailDematSenderTerms: "",
        knownUPIApps: "Google Pay\nPhonePe\nPaytm",
        // Untouched by a v1 file (documented default map).
        salaryDay: 1,
        timezone: "Asia/Kolkata",
        currency: "INR",
        updatedAt: NOW,
      });
    });
  });

  it("reports every defaulted field from the §14.1 default map", async () => {
    await withTestDatabase(async (db) => {
      const result = await importV1Backup(db, fixture(), { now: () => NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const report = result.value.parse;
      expect(report).not.toBeNull();
      const defaulted = new Map(
        (report?.defaulted ?? []).map((entry) => [`${entry.table}.${entry.field}`, entry.count]),
      );

      expect(defaulted.get("settings.(all except the four lists)")).toBe(1);
      expect(defaulted.get("categories.colorIndex")).toBe(2);
      expect(defaulted.get("accounts.statementFetchDay")).toBe(2);
      expect(defaulted.get("transactions.paymentMethodsRaw")).toBe(7);
      expect(defaulted.get("transactions.additionalPaymentMethods")).toBe(7);
      expect(defaulted.get("recurringPayments.isPaused")).toBe(1);
      expect(defaulted.get("recurringOccurrences.isBounced")).toBe(2);
      expect(defaulted.get("investments.currentValue")).toBe(1);
      expect(defaulted.get("investments.lastValuationDate")).toBe(1);
      expect(defaulted.get("investments.upstoxHoldingName")).toBe(1);
      // updatedAt/deviceId are missing from every row of every table.
      expect(defaulted.get("transactions.updatedAt")).toBe(7);
      expect(defaulted.get("accounts.deviceId")).toBe(2);

      // The full fixture is pure iOS: nothing unsupported, nothing dangling.
      expect(report?.unsupportedKeys).toEqual([]);
      expect(report?.dangling).toEqual([]);
    });
  });
});

describe("importV1Backup — backup-v1-minimal.json", () => {
  it("imports zero rows with only the settings default reported", async () => {
    await withTestDatabase(async (db) => {
      const minimal = loadFixture("backup-v1-minimal.json");
      const result = await importV1Backup(db, minimal, { now: () => NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value.counts).toEqual(
        Object.fromEntries(Object.keys(EXPECTED_COUNTS).map((table) => [table, 0])),
      );
      expect(result.value.eventsRebuilt).toBe(0);
      expect(result.value.settingsApplied).toBe("none");
      expect(await db.events.count()).toBe(0);

      const report = result.value.parse;
      expect(report?.defaulted).toEqual([
        { table: "settings", field: "(all except the four lists)", count: 1 },
      ]);
      expect(report?.unsupportedKeys).toEqual([]);
      expect(report?.dangling).toEqual([]);
    });
  });

  it("keeps the existing settings row when the file carries none", async () => {
    await withTestDatabase(async (db) => {
      const current = await db.settings.get("app");
      if (!current) throw new Error("settings row not seeded");
      await db.settings.put({ ...current, salaryDay: 25, updatedAt: NOW });

      const result = await importV1Backup(db, loadFixture("backup-v1-minimal.json"), {
        now: () => NOW,
      });
      expect(result.ok).toBe(true);
      expect((await db.settings.get("app"))?.salaryDay).toBe(25);
    });
  });
});

describe("corrupt v1 backups are rejected before any write", () => {
  async function seedOriginal(db: PanamDatabase): Promise<void> {
    await db.accounts.put({
      id: "original-1",
      name: "Untouched",
      type: "bank",
      balanceMinor: 42_000,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "test",
    });
    await db.transactions.put({
      id: "original-tx",
      amountMinor: 100,
      occurredAt: NOW,
      localDate: "2026-12-01",
      note: "keep me",
      type: "expense",
      accountId: "original-1",
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
      createdAt: NOW,
      updatedAt: NOW,
      deviceId: "test",
    });
  }

  async function expectUntouched(db: PanamDatabase): Promise<void> {
    expect(await db.accounts.count()).toBe(1);
    expect(await db.transactions.count()).toBe(1);
    expect((await db.accounts.get("original-1"))?.balanceMinor).toBe(42_000);
    expect((await db.transactions.get("original-tx"))?.note).toBe("keep me");
  }

  it("rejects a non-numeric amount with a field-level error", async () => {
    await withTestDatabase(async (db) => {
      await seedOriginal(db);
      const bad = fixture();
      (bad.transactions as Array<Record<string, unknown>>)[0]!.amount = "abc";

      const result = await importV1Backup(db, bad, { now: () => NOW });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe("import.invalid-backup");
      expect(result.error.field).toBe("transactions[0].amount");
      await expectUntouched(db);
    });
  });

  it("rejects a missing exportedAt (createdAt cannot be synthesised)", async () => {
    await withTestDatabase(async (db) => {
      await seedOriginal(db);
      const bad = fixture();
      delete bad.exportedAt;

      const result = await importV1Backup(db, bad, { now: () => NOW });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.field).toBe("exportedAt");
      await expectUntouched(db);
    });
  });

  it("rejects duplicate backupIDs before writing (put would overwrite)", async () => {
    await withTestDatabase(async (db) => {
      await seedOriginal(db);
      const bad = fixture();
      const accounts = bad.accounts as Array<Record<string, unknown>>;
      accounts[1]!.backupID = accounts[0]!.backupID;

      const result = await importV1Backup(db, bad, { now: () => NOW });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.field).toBe("accounts.backupID");
      await expectUntouched(db);
    });
  });

  it("rejects a malformed settings block", async () => {
    await withTestDatabase(async (db) => {
      await seedOriginal(db);
      const bad = fixture();
      bad.settings = { gmailSenderTerms: 42 };

      const result = await importV1Backup(db, bad, { now: () => NOW });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.field).toBe("settings");
      await expectUntouched(db);
    });
  });

  it("rejects a file without a version", async () => {
    await withTestDatabase(async (db) => {
      await seedOriginal(db);
      const bad = fixture();
      delete bad.version;

      const result = await importV1Backup(db, bad, { now: () => NOW });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe("import.unsupported-version");
      await expectUntouched(db);
    });
  });
});

describe("permissive v1 behaviour (documented degradations)", () => {
  it("lists unsupported keys instead of failing", async () => {
    await withTestDatabase(async (db) => {
      const payload = fixture();
      (payload.transactions as Array<Record<string, unknown>>)[0]!.futureField = "x";

      const result = await importV1Backup(db, payload, { now: () => NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.parse?.unsupportedKeys).toEqual(["futureField"]);
      // The unknown key is not imported.
      const tx = await db.transactions.get("tx-1");
      expect(tx).not.toHaveProperty("futureField");
    });
  });

  it("degrades dangling references to unset and reports them", async () => {
    await withTestDatabase(async (db) => {
      const payload = fixture();
      (payload.transactions as Array<Record<string, unknown>>)[0]!.accountID = "ghost-account";

      const result = await importV1Backup(db, payload, { now: () => NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.value.parse?.dangling).toEqual([
        {
          table: "transactions",
          rowId: "tx-1",
          field: "accountID",
          targetId: "ghost-account",
        },
      ]);
      const tx = await db.transactions.get("tx-1");
      expect(tx?.accountId).toBeUndefined();

      // The import itself stays structurally clean: no orphaned row remains.
      const restored = await restoreBackup(db, payload, { now: () => NOW });
      expect(restored.ok).toBe(true);
      if (!restored.ok) return;
      expect(restored.value.integrity.orphans).toEqual([]);
      expect(restored.value.integrity.ok).toBe(true);
    });
  });
});
