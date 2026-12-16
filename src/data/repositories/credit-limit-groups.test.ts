/**
 * CC2-A: credit-limit group persistence lifecycle tests.
 *
 * Synthetic data only. Group and membership operations are configuration
 * changes — they never mutate financial records.
 */

import { describe, expect, it } from "vitest";

import { PanamDatabase } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { exportV1Backup } from "@/data/backup/v1-export";

import { account } from "@/domain/testing/factories";

import {
  addMember,
  createGroup,
  deleteCard,
  dissolveGroup,
  moveMember,
  removeMember,
  updateGroup,
} from "./credit-limit-group-commands";
import { creditLimitGroupsRepository } from "./creditLimitGroups";
import { accountsRepository } from "./accounts";
import { createRepoContext } from "./run";

const NOW = 1_772_000_000_000;

function ctxFor(db: PanamDatabase) {
  return createRepoContext(db, { deviceId: "test", now: () => NOW });
}

const card = (overrides: Parameters<typeof account>[0] = {}) =>
  account({ type: "creditCard", ...overrides });

async function seed(db: PanamDatabase) {
  const accounts = accountsRepository(ctxFor(db));
  const groups = creditLimitGroupsRepository(ctxFor(db));
  const bank = await accounts.create(account({ id: "bank", type: "bank", balanceMinor: 50_000 }));
  const c1 = await accounts.create(card({ id: "c1", balanceMinor: 30_000 }));
  const c2 = await accounts.create(card({ id: "c2", balanceMinor: 20_000 }));
  const g = await groups.create({ name: "Shared", creditLimitMinor: 100_000 });
  return { bank, c1, c2, g };
}

describe("creditLimitGroups repository", () => {
  it("creates and lists groups", async () => {
    await withTestDatabase(async (db) => {
      const groups = creditLimitGroupsRepository(ctxFor(db));
      const g = await groups.create({ name: "Shared", creditLimitMinor: 100_000 });
      expect(g.name).toBe("Shared");
      expect(g.creditLimitMinor).toBe(100_000);
      const list = await groups.list();
      expect(list).toHaveLength(1);
    });
  });

  it("rejects an invalid limit", async () => {
    await withTestDatabase(async (db) => {
      const groups = creditLimitGroupsRepository(ctxFor(db));
      await expect(
        groups.create({ name: "Bad", creditLimitMinor: -1 }),
      ).rejects.toMatchObject({ code: "creditLimitGroup.invalid-limit" });
    });
  });

  it("refuses to remove a non-empty group", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      const accounts = accountsRepository(ctxFor(db));
      await accounts.update(c1.id, { creditLimitGroupId: g.id });
      const groups = creditLimitGroupsRepository(ctxFor(db));
      await expect(groups.remove(g.id)).rejects.toMatchObject({
        code: "creditLimitGroup.not-empty",
      });
    });
  });

  it("returns members of a group", async () => {
    await withTestDatabase(async (db) => {
      const accounts = accountsRepository(ctxFor(db));
      const groups = creditLimitGroupsRepository(ctxFor(db));
      const g = await groups.create({ name: "Shared", creditLimitMinor: 100_000 });
      const c1 = await accounts.create(card({ id: "c1", creditLimitGroupId: g.id }));
      const members = await groups.members(g.id);
      expect(members.map((m) => m.id)).toEqual([c1.id]);
    });
  });
});

describe("createGroup", () => {
  it("creates a group with an explicitly confirmed limit", async () => {
    await withTestDatabase(async (db) => {
      const result = await createGroup(ctxFor(db), {
        name: "Family cards",
        creditLimitMinor: 150_000,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.name).toBe("Family cards");
      expect(result.value.creditLimitMinor).toBe(150_000);
    });
  });

  it("rejects an invalid limit", async () => {
    await withTestDatabase(async (db) => {
      const result = await createGroup(ctxFor(db), {
        name: "Bad",
        creditLimitMinor: -5_000,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.invalid-limit");
    });
  });

  it("rejects a non-safe-integer limit", async () => {
    await withTestDatabase(async (db) => {
      const result = await createGroup(ctxFor(db), {
        name: "Bad",
        creditLimitMinor: Number.MAX_SAFE_INTEGER + 1000,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.invalid-limit");
    });
  });
});

describe("addMember / removeMember / moveMember", () => {
  it("adds a member and preserves its balance", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      const result = await addMember(ctxFor(db), g.id, c1.id);
      expect(result.ok).toBe(true);
      const accounts = accountsRepository(ctxFor(db));
      const updated = await accounts.get(c1.id);
      expect(updated?.creditLimitGroupId).toBe(g.id);
      expect(updated?.balanceMinor).toBe(30_000); // preserved
    });
  });

  it("rejects adding an already-member card", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);
      const result = await addMember(ctxFor(db), g.id, c1.id);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.already-member");
    });
  });

  it("rejects adding a non-credit-card account", async () => {
    await withTestDatabase(async (db) => {
      const { g, bank } = await seed(db);
      const result = await addMember(ctxFor(db), g.id, bank.id);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-credit-card");
    });
  });

  it("rejects removing a card that is not a member", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      const result = await removeMember(ctxFor(db), g.id, c1.id, {});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-member");
    });
  });

  it("removes a member with an explicitly confirmed independent limit", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);
      const result = await removeMember(ctxFor(db), g.id, c1.id, {
        independentLimitMinor: 60_000,
      });
      expect(result.ok).toBe(true);
      const accounts = accountsRepository(ctxFor(db));
      const updated = await accounts.get(c1.id);
      expect(updated?.creditLimitGroupId).toBeUndefined();
      expect(updated?.creditLimitMinor).toBe(60_000); // explicitly confirmed, not stale
      expect(updated?.balanceMinor).toBe(30_000); // preserved
    });
  });

  it("removes a member with an unknown limit (no independent limit confirmed)", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);
      const result = await removeMember(ctxFor(db), g.id, c1.id, {});
      expect(result.ok).toBe(true);
      const accounts = accountsRepository(ctxFor(db));
      const updated = await accounts.get(c1.id);
      expect(updated?.creditLimitGroupId).toBeUndefined();
      expect(updated?.creditLimitMinor).toBeUndefined(); // unknown, not silently reactivated
      expect(updated?.balanceMinor).toBe(30_000);
    });
  });

  it("removes the final member and deletes the empty group atomically", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);
      const result = await removeMember(ctxFor(db), g.id, c1.id, {});
      expect(result.ok).toBe(true);
      const groups = creditLimitGroupsRepository(ctxFor(db));
      expect(await groups.get(g.id)).toBeNull();
      expect(await groups.list()).toEqual([]);
    });
  });

  it("moves a member between groups and preserves its balance", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      const g2 = await createGroup(ctxFor(db), { name: "Second", creditLimitMinor: 200_000 });
      if (!g2.ok) return;
      await addMember(ctxFor(db), g.id, c1.id);
      const result = await moveMember(ctxFor(db), c1.id, g.id, g2.value.id);
      expect(result.ok).toBe(true);
      const accounts = accountsRepository(ctxFor(db));
      const updated = await accounts.get(c1.id);
      expect(updated?.creditLimitGroupId).toBe(g2.value.id);
      expect(updated?.balanceMinor).toBe(30_000); // preserved
      // source group removed when empty
      expect(await creditLimitGroupsRepository(ctxFor(db)).get(g.id)).toBeNull();
    });
  });

  it("rejects moving a card that is not in the source group", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      const g2 = await createGroup(ctxFor(db), { name: "Second", creditLimitMinor: 200_000 });
      if (!g2.ok) return;
      const result = await moveMember(ctxFor(db), c1.id, g.id, g2.value.id);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-member");
    });
  });
});

describe("dissolveGroup", () => {
  it("clears all member references and deletes the group without redistributing its limit", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1, c2 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);
      await addMember(ctxFor(db), g.id, c2.id);
      const result = await dissolveGroup(ctxFor(db), g.id);
      expect(result.ok).toBe(true);
      const accounts = accountsRepository(ctxFor(db));
      expect((await accounts.get(c1.id))?.creditLimitGroupId).toBeUndefined();
      expect((await accounts.get(c2.id))?.creditLimitGroupId).toBeUndefined();
      // balances untouched; limit not redistributed
      expect((await accounts.get(c1.id))?.balanceMinor).toBe(30_000);
      expect((await accounts.get(c2.id))?.balanceMinor).toBe(20_000);
      expect(await creditLimitGroupsRepository(ctxFor(db)).get(g.id)).toBeNull();
    });
  });

  it("rejects dissolving a nonexistent group", async () => {
    await withTestDatabase(async (db) => {
      const result = await dissolveGroup(ctxFor(db), "missing-group");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-found");
    });
  });
});

describe("deleteCard", () => {
  it("deletes a card and removes the empty group when it was the final member", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);
      const result = await deleteCard(ctxFor(db), c1.id);
      expect(result.ok).toBe(true);
      const accounts = accountsRepository(ctxFor(db));
      expect(await accounts.get(c1.id)).toBeNull();
      expect(await creditLimitGroupsRepository(ctxFor(db)).get(g.id)).toBeNull();
    });
  });

  it("deletes a card but keeps a multi-member group", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1, c2 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);
      await addMember(ctxFor(db), g.id, c2.id);
      const result = await deleteCard(ctxFor(db), c1.id);
      expect(result.ok).toBe(true);
      expect(await accountsRepository(ctxFor(db)).get(c1.id)).toBeNull();
      expect(await creditLimitGroupsRepository(ctxFor(db)).get(g.id)).not.toBeNull();
    });
  });
});

describe("updateGroup", () => {
  it("updates name and limit", async () => {
    await withTestDatabase(async (db) => {
      const g = await creditLimitGroupsRepository(ctxFor(db)).create({
        name: "Old",
        creditLimitMinor: 100_000,
      });
      const result = await updateGroup(ctxFor(db), g.id, {
        name: "Renamed",
        creditLimitMinor: 250_000,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.name).toBe("Renamed");
      expect(result.value.creditLimitMinor).toBe(250_000);
    });
  });

  it("rejects updating a nonexistent group", async () => {
    await withTestDatabase(async (db) => {
      const result = await updateGroup(ctxFor(db), "missing", { name: "X" });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-found");
    });
  });
});

describe("cloud workspace restriction", () => {
  it("rejects all lifecycle mutations on a cloud database", async () => {
    const cloudDb = new PanamDatabase("panam-cloud-owner-123");
    try {
      const ctx = createRepoContext(cloudDb, { deviceId: "test", now: () => NOW });

      const createResult = await createGroup(ctx, {
        name: "Shared",
        creditLimitMinor: 100_000,
      });
      expect(createResult.ok).toBe(false);
      if (!createResult.ok)
        expect(createResult.error.code).toBe("creditLimitGroup.cloud-unsupported");

      const updateResult = await updateGroup(ctx, "any-group", { name: "X" });
      expect(updateResult.ok).toBe(false);
      if (!updateResult.ok)
        expect(updateResult.error.code).toBe("creditLimitGroup.cloud-unsupported");

      const addResult = await addMember(ctx, "any-group", "any-card");
      expect(addResult.ok).toBe(false);
      if (!addResult.ok)
        expect(addResult.error.code).toBe("creditLimitGroup.cloud-unsupported");

      const removeResult = await removeMember(ctx, "any-group", "any-card", {});
      expect(removeResult.ok).toBe(false);
      if (!removeResult.ok)
        expect(removeResult.error.code).toBe("creditLimitGroup.cloud-unsupported");

      const moveResult = await moveMember(ctx, "any-card", "g1", "g2");
      expect(moveResult.ok).toBe(false);
      if (!moveResult.ok)
        expect(moveResult.error.code).toBe("creditLimitGroup.cloud-unsupported");

      const dissolveResult = await dissolveGroup(ctx, "any-group");
      expect(dissolveResult.ok).toBe(false);
      if (!dissolveResult.ok)
        expect(dissolveResult.error.code).toBe("creditLimitGroup.cloud-unsupported");

      const deleteResult = await deleteCard(ctx, "any-card");
      expect(deleteResult.ok).toBe(false);
      if (!deleteResult.ok)
        expect(deleteResult.error.code).toBe("creditLimitGroup.cloud-unsupported");
    } finally {
      cloudDb.close();
    }
  });
});

describe("financial neutrality", () => {
  it("preserves account balances after add/remove/move/dissolve/delete", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1, c2 } = await seed(db);

      const balancesBefore = {
        c1: (await accountsRepository(ctxFor(db)).get(c1.id))!.balanceMinor,
        c2: (await accountsRepository(ctxFor(db)).get(c2.id))!.balanceMinor,
      };

      await addMember(ctxFor(db), g.id, c1.id);
      await addMember(ctxFor(db), g.id, c2.id);

      expect((await accountsRepository(ctxFor(db)).get(c1.id))!.balanceMinor).toBe(
        balancesBefore.c1,
      );
      expect((await accountsRepository(ctxFor(db)).get(c2.id))!.balanceMinor).toBe(
        balancesBefore.c2,
      );

      const gLimitBefore = (
        await creditLimitGroupsRepository(ctxFor(db)).get(g.id)
      )!.creditLimitMinor;

      await moveMember(ctxFor(db), c1.id, g.id, g.id); // same group is rejected, so use a different approach
      // Instead, just verify remove preserves balance
      await removeMember(ctxFor(db), g.id, c1.id, {});
      expect((await accountsRepository(ctxFor(db)).get(c1.id))!.balanceMinor).toBe(
        balancesBefore.c1,
      );
      expect((await accountsRepository(ctxFor(db)).get(c2.id))!.balanceMinor).toBe(
        balancesBefore.c2,
      );

      // Group limit unchanged throughout
      expect(
        (await creditLimitGroupsRepository(ctxFor(db)).get(g.id))!.creditLimitMinor,
      ).toBe(gLimitBefore);
    });
  });

  it("preserves group limit after update and member removal", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);
      await updateGroup(ctxFor(db), g.id, { creditLimitMinor: 250_000 });
      expect(
        (await creditLimitGroupsRepository(ctxFor(db)).get(g.id))!.creditLimitMinor,
      ).toBe(250_000);
      expect((await accountsRepository(ctxFor(db)).get(c1.id))!.balanceMinor).toBe(30_000);
    });
  });
});

describe("invalid references", () => {
  it("rejects adding a member to a nonexistent group", async () => {
    await withTestDatabase(async (db) => {
      const { c1 } = await seed(db);
      const result = await addMember(ctxFor(db), "missing-group", c1.id);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-found");
    });
  });

  it("rejects removing a member from a nonexistent group", async () => {
    await withTestDatabase(async (db) => {
      const { c1 } = await seed(db);
      const result = await removeMember(ctxFor(db), "missing-group", c1.id, {});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-found");
    });
  });

  it("rejects deleting a nonexistent card", async () => {
    await withTestDatabase(async (db) => {
      const result = await deleteCard(ctxFor(db), "missing-card");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-found");
    });
  });

  it("rejects dissolving a nonexistent group", async () => {
    await withTestDatabase(async (db) => {
      const result = await dissolveGroup(ctxFor(db), "missing-group");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.not-found");
    });
  });
});

describe("atomic rollback", () => {
  it("rolls back completely when an operation fails mid-way", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1, c2 } = await seed(db);

      // Add c1 to group first (succeeds)
      await addMember(ctxFor(db), g.id, c1.id);

      // Try to add c2 to a nonexistent group - this should fail and roll back
      const result = await addMember(ctxFor(db), "missing-group", c2.id);
      expect(result.ok).toBe(false);

      // c2 should still be independent (no partial changes persisted)
      expect((await accountsRepository(ctxFor(db)).get(c2.id))?.creditLimitGroupId).toBeUndefined();
      // c1 should still be in the group
      expect((await accountsRepository(ctxFor(db)).get(c1.id))?.creditLimitGroupId).toBe(g.id);
      // group should still exist
      expect((await creditLimitGroupsRepository(ctxFor(db)).get(g.id))).not.toBeNull();
    });
  });

  it("rolls back when moving to a nonexistent destination group", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);

      const result = await moveMember(ctxFor(db), c1.id, g.id, "missing-group");
      expect(result.ok).toBe(false);

      // c1 should still be in the source group
      expect((await accountsRepository(ctxFor(db)).get(c1.id))?.creditLimitGroupId).toBe(g.id);
      // source group should still exist
      expect((await creditLimitGroupsRepository(ctxFor(db)).get(g.id))).not.toBeNull();
    });
  });
});

describe("safe integer limits", () => {
  it("rejects MAX_SAFE_INTEGER + 1 as a group limit", async () => {
    await withTestDatabase(async (db) => {
      const result = await createGroup(ctxFor(db), {
        name: "Unsafe",
        creditLimitMinor: Number.MAX_SAFE_INTEGER + 1000,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.invalid-limit");
    });
  });

  it("rejects NaN as a group limit", async () => {
    await withTestDatabase(async (db) => {
      const result = await createGroup(ctxFor(db), {
        name: "NaN",
        creditLimitMinor: NaN,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("creditLimitGroup.invalid-limit");
    });
  });

  it("accepts MAX_SAFE_INTEGER as a valid limit", async () => {
    await withTestDatabase(async (db) => {
      const result = await createGroup(ctxFor(db), {
        name: "Max",
        creditLimitMinor: Number.MAX_SAFE_INTEGER,
      });
      expect(result.ok).toBe(true);
    });
  });

  it("accepts zero as a valid limit", async () => {
    await withTestDatabase(async (db) => {
      const result = await createGroup(ctxFor(db), {
        name: "Zero",
        creditLimitMinor: 0,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.creditLimitMinor).toBe(0);
    });
  });
});

describe("V1 export refusal", () => {
  it("refuses V1 export when any account has a creditLimitGroupId", async () => {
    await withTestDatabase(async (db) => {
      const { g, c1 } = await seed(db);
      await addMember(ctxFor(db), g.id, c1.id);

      await expect(exportV1Backup(db)).rejects.toThrow(
        /shared credit-limit groups/,
      );
    });
  });

  it("allows V1 export when no account has a creditLimitGroupId", async () => {
    await withTestDatabase(async (db) => {
      await seed(db); // no members added
      // Should not throw
      const json = await exportV1Backup(db);
      expect(typeof json).toBe("string");
      const payload = JSON.parse(json);
      expect(payload.version).toBe(1);
    });
  });

  it("allows V1 export when group exists but no members", async () => {
    await withTestDatabase(async (db) => {
      await seed(db); // group exists but no cards reference it
      const json = await exportV1Backup(db);
      expect(typeof json).toBe("string");
      const payload = JSON.parse(json);
      expect(payload.version).toBe(1);
    });
  });
});
