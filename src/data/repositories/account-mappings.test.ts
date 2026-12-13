/**
 * FI2.6 regression tests — persistent confirmed account mappings.
 *
 * Covers the mapping contract: explicit confirmation only, validation before saving,
 * reuse on matching evidence, ambiguity and missing-evidence handling, renamed/deleted
 * targets, and persistence across reload. Local (IndexedDB) baseline; cloud owner
 * isolation is enforced by the same owner-scoped settings row and the existing settings sync
 * path (no separate mapping table or migration).
 */

import { describe, expect, it } from "vitest";

import type { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { accountMappingsRepository, targetIsUnambiguous } from "./account-mappings";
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

describe("account mappings repository (FI2.6)", () => {
  it("creates a mapping only through explicit confirmation", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const result = await accountMappingsRepository(ctx).confirm(
        source,
        bank.id,
        NOW,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.targetAccountId).toBe(bank.id);
      expect(result.value.sourceKey).toBe("hdfc bank|bank|1234");
      expect(result.value.lastFourDigits).toBe("1234");
      expect(result.value.confirmedAt).toBe(NOW);

      // Persisted on the settings row and readable after "reload" (new context).
      const stored = await accountMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(stored?.targetAccountId).toBe(bank.id);
    });
  });

  it("rejects creation without sufficient evidence (no fabricated match)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const noEvidence = {
        institution: null,
        accountType: "bank" as const,
        lastFourDigits: null,
      };
      const result = await accountMappingsRepository(ctx).confirm(noEvidence, bank.id, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("mapping.insufficient-evidence");
      }
      expect(await accountMappingsRepository(ctx).list()).toEqual([]);
    });
  });

  it("rejects a missing target account", async () => {
    await withTestDatabase(async (db) => {
      const { ctx } = await seedAccounts(db);
      const result = await accountMappingsRepository(ctx).confirm(source, "00000000-0000-0000-0000-000000000000", NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("mapping.target-not-found");
      }
    });
  });

  it("rejects an incompatible account type", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, card } = await seedAccounts(db);
      // A bank statement must not be remembered to a credit card account.
      const result = await accountMappingsRepository(ctx).confirm(source, card.id, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("mapping.target-incompatible");
      }
    });
  });

  it("is idempotent: confirming the same source and target returns the existing mapping", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const first = await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);
      const second = await accountMappingsRepository(ctx).confirm(source, bank.id, NOW + 1);
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(first.value.id).toBe(second.value.id);
      expect(await accountMappingsRepository(ctx).list()).toHaveLength(1);
    });
  });

  it("does not silently overwrite an established mapping (conflict requires explicit correction)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, otherBank } = await seedAccounts(db);
      const first = await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);
      expect(first.ok).toBe(true);

      // Same source evidence, different target: conflict, no overwrite.
      const conflicting = await accountMappingsRepository(ctx).confirm(source, otherBank.id, NOW);
      expect(conflicting.ok).toBe(false);
      if (!conflicting.ok) {
        expect(conflicting.error.code).toBe("mapping.conflicting-mapping");
      }
      const stored = await accountMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(stored?.targetAccountId).toBe(bank.id); // untouched
    });
  });

  it("allows explicit correction to replace a conflicting mapping", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, otherBank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const corrected = await accountMappingsRepository(ctx).correct(source, otherBank.id, NOW + 1);
      expect(corrected.ok).toBe(true);
      if (!corrected.ok) return;
      expect(corrected.value.targetAccountId).toBe(otherBank.id);
      expect(await accountMappingsRepository(ctx).list()).toHaveLength(1);
    });
  });

  it("reuses a single remembered mapping on a later matching import", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const candidates = await accountMappingsRepository(ctx).findCandidates("hdfc bank", "1234");
      expect(candidates).toHaveLength(1);
      expect(candidates[0]?.targetAccountId).toBe(bank.id);
    });
  });

  it("keeps separate mappings for the same sender with different masked digits", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(
        { ...source, lastFourDigits: "1234" },
        bank.id,
        NOW,
      );
      await accountMappingsRepository(ctx).confirm(
        { ...source, lastFourDigits: "9999" },
        bank.id,
        NOW + 1,
      );
      expect(await accountMappingsRepository(ctx).list()).toHaveLength(2);
      expect(
        await accountMappingsRepository(ctx).findCandidates("hdfc bank", "1234"),
      ).toHaveLength(1);
      expect(
        await accountMappingsRepository(ctx).findCandidates("hdfc bank", "9999"),
      ).toHaveLength(1);
    });
  });

  it("keeps separate mappings for the same institution with bank and credit card accounts", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, card } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(
        { ...source, accountType: "bank", lastFourDigits: "1234" },
        bank.id,
        NOW,
      );
      await accountMappingsRepository(ctx).confirm(
        { ...source, accountType: "creditCard", lastFourDigits: "1234" },
        card.id,
        NOW + 1,
      );
      expect(await accountMappingsRepository(ctx).list()).toHaveLength(2);

      // Same source evidence is ambiguous across account types: two candidates, explicit selection required.
      const candidates = await accountMappingsRepository(ctx).findCandidates("hdfc bank", "1234");
      expect(candidates).toHaveLength(2);
    });
  });

  it("does not fabricate a match when identifiers are missing or unreliable", async () => {
    await withTestDatabase(async (db) => {
      const { ctx } = await seedAccounts(db);
      const accountsList = await accountsRepository(ctx).list();
      await accountMappingsRepository(ctx).confirm(source, accountsList[0]!.id, NOW);

      // No institution and no last four digits: no candidates.
      expect(await accountMappingsRepository(ctx).findCandidates(null, null)).toEqual([]);
      expect(await accountMappingsRepository(ctx).findCandidates(null, "1234")).toEqual([]);
      // Different last four digits: no match.
      expect(await accountMappingsRepository(ctx).findCandidates("hdfc bank", "0000")).toEqual([]);
    });
  });

  it("retains the mapping when the target account is renamed (stable IDs)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);

      // Rename the account via the repository (stable id).
      const accounts = accountsRepository(ctx);
      const renamed = await accounts.update(bank.id, { name: "HDFC Bank (Renamed)" });
      expect(renamed?.name).toBe("HDFC Bank (Renamed)");

      const mapping = await accountMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(mapping?.targetAccountId).toBe(bank.id);
      expect(await accountMappingsRepository(ctx).findCandidates("hdfc bank", "1234")).toHaveLength(1);
    });
  });

  it("does not silently remap when the target account was deleted", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);

      await accountsRepository(ctx).remove(bank.id);

      const candidates = await accountMappingsRepository(ctx).findCandidates("hdfc bank", "1234");
      expect(candidates).toHaveLength(1); // mapping row survives
      // But the target no longer exists: validation fails, so it must not be reused silently.
      const validation = await accountMappingsRepository(ctx).validateTarget(bank.id, "bank");
      expect(validation.ok).toBe(false);
      if (!validation.ok) {
        expect(validation.error.code).toBe("mapping.target-not-found");
      }
    });
  });

  it("removes a mapping explicitly", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);
      expect(await accountMappingsRepository(ctx).list()).toHaveLength(1);

      const mapping = await accountMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(mapping).not.toBeNull();
      const removed = await accountMappingsRepository(ctx).remove(mapping!.id);
      expect(removed).toBe(true);
      expect(await accountMappingsRepository(ctx).list()).toHaveLength(0);
    });
  });

  it("rejects institution-only evidence (no fabricated reusable mapping)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const institutionOnly = { institution: "hdfc bank", accountType: "bank" as const, lastFourDigits: null };
      const result = await accountMappingsRepository(ctx).confirm(institutionOnly, bank.id, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("mapping.insufficient-evidence");
      expect(await accountMappingsRepository(ctx).list()).toEqual([]);
      // Institution alone yields no candidate, so it cannot silently suggest a reuse either.
      expect(await accountMappingsRepository(ctx).findCandidates("hdfc bank", null)).toEqual([]);
    });
  });

  it("rejects last-four-only evidence (no fabricated reusable mapping)", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      const digitsOnly = { institution: null, accountType: "bank" as const, lastFourDigits: "1234" };
      const result = await accountMappingsRepository(ctx).confirm(digitsOnly, bank.id, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("mapping.insufficient-evidence");
      expect(await accountMappingsRepository(ctx).list()).toEqual([]);
      // Last four alone yields no candidate, so it cannot silently suggest a reuse either.
      expect(await accountMappingsRepository(ctx).findCandidates(null, "1234")).toEqual([]);
    });
  });

  it("rejects invalid masked digits", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      for (const bad of [null, "", "123", "12345", "abcd", " 1234 ", "12 34"]) {
        const result = await accountMappingsRepository(ctx).confirm(
          { ...source, lastFourDigits: bad },
          bank.id,
          NOW,
        );
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe("mapping.insufficient-evidence");
      }
      expect(await accountMappingsRepository(ctx).list()).toEqual([]);
    });
  });

  it("does not suggest a reuse when only the institution matches an existing mapping", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);
      // Same institution, no digits: weak evidence, no candidate.
      expect(await accountMappingsRepository(ctx).findCandidates("hdfc bank", null)).toEqual([]);
      // Same digits, no institution: weak evidence, no candidate.
      expect(await accountMappingsRepository(ctx).findCandidates(null, "1234")).toEqual([]);
    });
  });

  it("treats same institution and digits across bank and credit card as ambiguous", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, card } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(
        { ...source, accountType: "bank", lastFourDigits: "1234" },
        bank.id,
        NOW,
      );
      await accountMappingsRepository(ctx).confirm(
        { ...source, accountType: "creditCard", lastFourDigits: "1234" },
        card.id,
        NOW + 1,
      );
      const candidates = await accountMappingsRepository(ctx).findCandidates("hdfc bank", "1234");
      expect(candidates).toHaveLength(2);
      // Two compatible targets: a single confirmed mapping does not silently override the ambiguity.
      expect(new Set(candidates.map((m) => m.targetAccountId))).toEqual(new Set([bank.id, card.id]));
    });
  });

  it("keeps a confirmed mapping until an explicit correction changes only the intended mapping", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, otherBank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const corrected = await accountMappingsRepository(ctx).correct(source, otherBank.id, NOW + 1);
      expect(corrected.ok).toBe(true);
      if (!corrected.ok) return;
      expect(corrected.value.targetAccountId).toBe(otherBank.id);
      // Only the intended source mapping changed; still exactly one mapping for this source.
      expect(await accountMappingsRepository(ctx).list()).toHaveLength(1);
      const untouched = await accountMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(untouched?.targetAccountId).toBe(otherBank.id);
    });
  });

  it("does not treat a single remembered mapping as unambiguous when a compatible account shares the evidence", async () => {
    await withTestDatabase(async (db) => {
      const { ctx, bank, card, otherBank } = await seedAccounts(db);
      await accountMappingsRepository(ctx).confirm(source, bank.id, NOW);

      const mapping = await accountMappingsRepository(ctx).findBySource("hdfc bank|bank|1234");
      expect(mapping).not.toBeNull();
      if (!mapping) return;

      // Account A (bank) and account B (otherBank) are both bank accounts with the
      // same masked last-four digits: indistinguishable available identity evidence.
      // Only A has a confirmed mapping, so the statement must require explicit
      // account selection rather than automatically preselecting A.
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
});
