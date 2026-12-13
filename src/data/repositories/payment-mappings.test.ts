/**
 * FI2.7 regression tests — persistent confirmed payment-method mappings.
 *
 * Covers the payment-mapping contract: explicit confirmation only, validation
 * before saving, reuse on matching payment-identity evidence, ambiguity and
 * missing-evidence handling, renamed/deleted targets, and persistence across
 * reload. Payment mappings reuse the FI2.6 mapping repository infrastructure
 * (`makeMappingsRepository`) but live under the distinct `paymentMappings`
 * settings key so statement-source identity and transaction payment identity
 * are never conflated. Local (IndexedDB) baseline; cloud owner isolation is
 * enforced by the same owner-scoped settings row and the existing settings sync
 * path (no separate mapping table or migration).
 */

import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { paymentMappingsRepository, targetIsUnambiguous } from "./account-mappings";
import { accountsRepository } from "./accounts";
import { createRepoContext } from "./run";

const NOW = 1_772_000_000_000;

async function seedAccounts(db: PanamDatabase, now = () => NOW) {
  const ctx = createRepoContext(db, { now });
  const accounts = accountsRepository(ctx);
  const bank = await accounts.create({
    name: "HDFC Bank",
    type: "bank",
    balanceMinor: 0,
    lastFourDigits: "1234",
  });
  const card = await accounts.create({
    name: "HDFC Credit Card",
    type: "creditCard",
    balanceMinor: 0,
    lastFourDigits: "9012",
  });
  const otherBank = await accounts.create({
    name: "Axis Bank",
    type: "bank",
    balanceMinor: 0,
    lastFourDigits: "1234",
  });
  return { ctx, bank, card, otherBank };
}

const source = {
  institution: "hdfc bank",
  accountType: "bank" as const,
  lastFourDigits: "1234",
};

describe("payment mappings repository (FI2.7)", () => {
  it("creates a payment mapping only through explicit confirmation", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const result = await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.targetAccountId).toBe(bank.id);
      expect(result.value.sourceKey).toBe("hdfc bank|bank|1234");
      expect(result.value.lastFourDigits).toBe("1234");
      expect(result.value.confirmedAt).toBe(NOW);

      // Persisted on the settings row and readable after "reload" (new context).
      const stored = await paymentMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(stored?.targetAccountId).toBe(bank.id);
    });
  });

  it("rejects payment mapping creation without sufficient evidence (no fabricated match)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const noEvidence = {
        institution: null,
        accountType: "bank" as const,
        lastFourDigits: null,
      };
      const result = await paymentMappingsRepository(ctx).confirm(noEvidence, bank.id, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("mapping.insufficient-evidence");
      }
      expect(await paymentMappingsRepository(ctx).list()).toEqual([]);
    });
  });

  it("rejects a missing target account", async () => {
    await withTestDatabase(async (db) => {
      const { ctx } = await seedAccounts(db);
      const result = await paymentMappingsRepository(ctx).confirm(
        source,
        "00000000-0000-0000-0000-000000000000",
        NOW,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("mapping.target-not-found");
      }
    });
  });

  it("rejects an incompatible account type", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, card } = await seedAccounts(db);
      // A bank payment must not be remembered to a credit card account.
      const result = await paymentMappingsRepository(ctx).confirm(source, card.id, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("mapping.target-incompatible");
      }
    });
  });

  it("is idempotent: confirming the same source and target returns the existing mapping", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const first = await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);
      const second = await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW + 1);
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(first.value.id).toBe(second.value.id);
      expect(await paymentMappingsRepository(ctx).list()).toHaveLength(1);
    });
  });

  it("does not silently overwrite an established payment mapping (conflict requires explicit correction)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, otherBank } = await seedAccounts(db);
      const first = await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);
      expect(first.ok).toBe(true);

      // Same source evidence, different target: conflict, no overwrite.
      const conflicting = await paymentMappingsRepository(ctx).confirm(source, otherBank.id, NOW);
      expect(conflicting.ok).toBe(false);
      if (!conflicting.ok) {
        expect(conflicting.error.code).toBe("mapping.conflicting-mapping");
      }
      const stored = await paymentMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(stored?.targetAccountId).toBe(bank.id); // untouched
    });
  });

  it("allows explicit correction to replace a conflicting payment mapping", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, otherBank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const corrected = await paymentMappingsRepository(ctx).correct(source, otherBank.id, NOW + 1);
      expect(corrected.ok).toBe(true);
      if (!corrected.ok) return;
      expect(corrected.value.targetAccountId).toBe(otherBank.id);
      expect(await paymentMappingsRepository(ctx).list()).toHaveLength(1);
    });
  });

  it("reuses a single remembered payment mapping on a later matching transaction", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const candidates = await paymentMappingsRepository(ctx).findCandidates("hdfc bank", "1234");
      expect(candidates).toHaveLength(1);
      expect(candidates[0]?.targetAccountId).toBe(bank.id);
    });
  });

  it("keeps separate payment mappings for the same institution with different masked digits", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(
        { ...source, lastFourDigits: "1234" },
        bank.id,
        NOW,
      );
      await paymentMappingsRepository(ctx).confirm(
        { ...source, lastFourDigits: "9999" },
        bank.id,
        NOW + 1,
      );
      expect(await paymentMappingsRepository(ctx).list()).toHaveLength(2);
      expect(
        await paymentMappingsRepository(ctx).findCandidates("hdfc bank", "1234"),
      ).toHaveLength(1);
      expect(
        await paymentMappingsRepository(ctx).findCandidates("hdfc bank", "9999"),
      ).toHaveLength(1);
    });
  });

  it("keeps separate payment mappings for the same institution with bank and credit card accounts", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, card } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(
        { ...source, accountType: "bank", lastFourDigits: "1234" },
        bank.id,
        NOW,
      );
      await paymentMappingsRepository(ctx).confirm(
        { ...source, accountType: "creditCard", lastFourDigits: "1234" },
        card.id,
        NOW + 1,
      );
      expect(await paymentMappingsRepository(ctx).list()).toHaveLength(2);

      // Same source evidence is ambiguous across account types: two candidates, explicit selection required.
      const candidates = await paymentMappingsRepository(ctx).findCandidates("hdfc bank", "1234");
      expect(candidates).toHaveLength(2);
    });
  });

  it("does not fabricate a match when payment identifiers are missing or unreliable", async () => {
    await withTestDatabase(async (db) => {
      const { ctx } = await seedAccounts(db);
      const accountsList = await accountsRepository(ctx).list();
      await paymentMappingsRepository(ctx).confirm(source, accountsList[0]!.id, NOW);

      // No institution and no last four digits: no candidates.
      expect(await paymentMappingsRepository(ctx).findCandidates(null, null)).toEqual([]);
      expect(await paymentMappingsRepository(ctx).findCandidates(null, "1234")).toEqual([]);
      // Different last four digits: no match.
      expect(await paymentMappingsRepository(ctx).findCandidates("hdfc bank", "0000")).toEqual([]);
    });
  });

  it("retains the payment mapping when the target account is renamed (stable IDs)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const accounts = accountsRepository(ctx);
      const renamed = await accounts.update(bank.id, { name: "HDFC Bank (Renamed)" });
      expect(renamed?.name).toBe("HDFC Bank (Renamed)");

      const mapping = await paymentMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(mapping?.targetAccountId).toBe(bank.id);
      expect(await paymentMappingsRepository(ctx).findCandidates("hdfc bank", "1234")).toHaveLength(1);
    });
  });

  it("does not silently remap when the target account was deleted", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);

      await accountsRepository(ctx).remove(bank.id);

      const candidates = await paymentMappingsRepository(ctx).findCandidates("hdfc bank", "1234");
      expect(candidates).toHaveLength(1); // mapping row survives
      // But the target no longer exists: validation fails, so it must not be reused silently.
      const validation = await paymentMappingsRepository(ctx).validateTarget(bank.id, "bank");
      expect(validation.ok).toBe(false);
      if (!validation.ok) {
        expect(validation.error.code).toBe("mapping.target-not-found");
      }
    });
  });

  it("removes a payment mapping explicitly", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);
      expect(await paymentMappingsRepository(ctx).list()).toHaveLength(1);

      const mapping = await paymentMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(mapping).not.toBeNull();
      const removed = await paymentMappingsRepository(ctx).remove(mapping!.id);
      expect(removed).toBe(true);
      expect(await paymentMappingsRepository(ctx).list()).toHaveLength(0);
    });
  });

  it("rejects institution-only evidence (no fabricated reusable payment mapping)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const institutionOnly = { institution: "hdfc bank", accountType: "bank" as const, lastFourDigits: null };
      const result = await paymentMappingsRepository(ctx).confirm(institutionOnly, bank.id, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("mapping.insufficient-evidence");
      expect(await paymentMappingsRepository(ctx).list()).toEqual([]);
      expect(await paymentMappingsRepository(ctx).findCandidates("hdfc bank", null)).toEqual([]);
    });
  });

  it("rejects last-four-only evidence (no fabricated reusable payment mapping)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const digitsOnly = { institution: null, accountType: "bank" as const, lastFourDigits: "1234" };
      const result = await paymentMappingsRepository(ctx).confirm(digitsOnly, bank.id, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("mapping.insufficient-evidence");
      expect(await paymentMappingsRepository(ctx).list()).toEqual([]);
      expect(await paymentMappingsRepository(ctx).findCandidates(null, "1234")).toEqual([]);
    });
  });

  it("rejects invalid masked digits", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      for (const bad of [null, "", "123", "12345", "abcd", " 1234 ", "12 34"]) {
        const result = await paymentMappingsRepository(ctx).confirm(
          { ...source, lastFourDigits: bad },
          bank.id,
          NOW,
        );
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe("mapping.insufficient-evidence");
      }
      expect(await paymentMappingsRepository(ctx).list()).toEqual([]);
    });
  });

  it("does not suggest a reuse when only the institution matches an existing payment mapping", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);
      expect(await paymentMappingsRepository(ctx).findCandidates("hdfc bank", null)).toEqual([]);
      expect(await paymentMappingsRepository(ctx).findCandidates(null, "1234")).toEqual([]);
    });
  });

  it("treats same institution and digits across bank and credit card as ambiguous", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, card } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(
        { ...source, accountType: "bank", lastFourDigits: "1234" },
        bank.id,
        NOW,
      );
      await paymentMappingsRepository(ctx).confirm(
        { ...source, accountType: "creditCard", lastFourDigits: "1234" },
        card.id,
        NOW + 1,
      );
      const candidates = await paymentMappingsRepository(ctx).findCandidates("hdfc bank", "1234");
      expect(candidates).toHaveLength(2);
      expect(new Set(candidates.map((m) => m.targetAccountId))).toEqual(new Set([bank.id, card.id]));
    });
  });

  it("keeps a confirmed payment mapping until an explicit correction changes only the intended mapping", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, otherBank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const corrected = await paymentMappingsRepository(ctx).correct(source, otherBank.id, NOW + 1);
      expect(corrected.ok).toBe(true);
      if (!corrected.ok) return;
      expect(corrected.value.targetAccountId).toBe(otherBank.id);
      expect(await paymentMappingsRepository(ctx).list()).toHaveLength(1);
      const untouched = await paymentMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(untouched?.targetAccountId).toBe(otherBank.id);
    });
  });

  it("does not treat a single remembered payment mapping as unambiguous when a compatible account shares the evidence", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, card, otherBank } = await seedAccounts(db);
      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const mapping = await paymentMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(mapping).not.toBeNull();
      if (!mapping) return;

      // Two bank accounts share the same masked last-four digits: indistinguishable
      // available identity evidence. Only one has a confirmed mapping, so explicit
      // selection is required rather than automatic preselection.
      expect(
        targetIsUnambiguous(mapping, [
          { id: bank.id, type: "bank", lastFourDigits: "1234" },
          { id: card.id, type: "creditCard", lastFourDigits: "9012" },
          { id: otherBank.id, type: "bank", lastFourDigits: "1234" },
        ]),
      ).toBe(false);

      // Different last-four digits: unambiguous.
      expect(
        targetIsUnambiguous(mapping, [
          { id: bank.id, type: "bank", lastFourDigits: "1234" },
          { id: otherBank.id, type: "bank", lastFourDigits: "9999" },
        ]),
      ).toBe(true);

      // Same last-four but different account type: unambiguous.
      expect(
        targetIsUnambiguous(mapping, [
          { id: bank.id, type: "bank", lastFourDigits: "1234" },
          { id: card.id, type: "creditCard", lastFourDigits: "1234" },
        ]),
      ).toBe(true);

      // No other compatible account: unambiguous.
      expect(
        targetIsUnambiguous(mapping, [{ id: bank.id, type: "bank", lastFourDigits: "1234" }]),
      ).toBe(true);

      // No usable last-four digits: not unambiguous.
      expect(targetIsUnambiguous({ ...mapping, lastFourDigits: null }, [])).toBe(false);
    });
  });

  it("payment mappings are independent of account mappings (distinct settings groups)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const { accountMappingsRepository } = await import("./account-mappings");

      await paymentMappingsRepository(ctx).confirm(source, bank.id, NOW);
      expect(await paymentMappingsRepository(ctx).list()).toHaveLength(1);
      expect(await accountMappingsRepository(ctx).list()).toHaveLength(0);
    });
  });
});
