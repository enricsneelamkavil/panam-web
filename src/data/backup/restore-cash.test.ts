/**
 * FP-AC-003 on restore: a backup with two cash accounts is rejected atomically.
 */
import { describe, expect, it } from "vitest";

import { defaultSettings } from "@/domain/models/supporting";
import { ENTITY_STORES } from "@/data/db/schema";
import { withTestDatabase } from "@/data/testing/harness";

import { applyParsedBackup } from "./import";

function baseEntity(id: string) {
  return { id, createdAt: 1, updatedAt: 1, deviceId: "t" };
}

function emptyEntities() {
  const entities: Record<string, unknown[]> = {};
  for (const table of ENTITY_STORES) entities[table] = [];
  return entities as never;
}

describe("restore only-one-cash (FP-AC-003)", () => {
  it("rejects a backup with two cash accounts and leaves data unchanged", async () => {
    await withTestDatabase(async (db) => {
      const entities = emptyEntities();
      (entities as { accounts: unknown[] }).accounts = [
        { ...baseEntity("c1"), name: "Cash 1", type: "cash", balanceMinor: 0 },
        { ...baseEntity("c2"), name: "Cash 2", type: "cash", balanceMinor: 0 },
      ];
      const result = await applyParsedBackup(db, {
        version: 2,
        data: { entities, settings: defaultSettings(1) },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("account.cash-exists");
      expect(await db.accounts.count()).toBe(0);
    });
  });
});
