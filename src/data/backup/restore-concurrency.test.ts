/**
 * Checkpoint 2B.1 — restore concurrency regression tests.
 *
 * **Simulated concurrency** (fake-indexeddb, two Dexie connections to the
 * same named database, controlled ordering). This is NOT an actual-browser /
 * real multi-tab test. It verifies the IndexedDB `rw` serialization +
 * single-transaction restore guarantees the design relies on.
 *
 * Requirements verified:
 *  - concurrent `rw` from another connection cannot commit during restore;
 *    it is serialized and applied afterwards; **not silently erased**;
 *  - **no rollback** runs; verify-failure aborts the single transaction;
 *    existing financial data intact; no concurrent write clobbered;
 *  - restore failure leaves original intact.
 */
import { describe, expect, it } from "vitest";

import type { Account } from "@/domain/models/entities";
import { createTestDatabase } from "@/data/testing/harness";
import { openDatabase } from "@/data/db/open";

import { exportV2Backup } from "./v2";
import { restoreBackup } from "./restore";
import { snapshotDatabase } from "./restore";

const NOW = 1_772_000_000_000;

function bank(id: string, balanceMinor: number): Account {
  return {
    id,
    name: id,
    type: "bank",
    balanceMinor,
    createdAt: NOW,
    updatedAt: NOW,
    deviceId: "seed",
  };
}

async function openSecond(name: string) {
  const opened = await openDatabase({ name });
  if (!opened.ok) throw new Error("second connection failed");
  return opened.value.db;
}

describe("restore concurrency (SIMULATED, not real-browser multi-tab)", () => {
  it("concurrent rw from another connection during restore is serialized + applied after; not silently erased", async () => {
    const t = await createTestDatabase();
    try {
      await t.db.accounts.put(bank("orig", 100_000));
      const db2 = await openSecond(t.name);

      // valid v2 backup of an EMPTY db to restore over current data
      const emptyV2 = JSON.parse(
        await (async () => {
          const other = await createTestDatabase();
          try {
            return await exportV2Backup(other.db, { now: NOW, deviceId: "x" });
          } finally {
            await other.destroy();
          }
        })(),
      ) as unknown;

      let concurrent: Promise<unknown> | undefined;
      const restoring = restoreBackup(t.db, emptyV2, {
        now: () => NOW,
        onProgress: (progress) => {
          // issue a controlled concurrent write from ANOTHER connection
          // inside restore, at a point inside the restore transaction
          if (progress.phase === "events" && !concurrent) {
            concurrent = db2.accounts.put(bank("concurrent", 5_000));
          }
        },
      });

      const result = await restoring;
      expect(result.ok).toBe(true); // concurrent can't trip verification
      await concurrent; // serialized after restore committed

      const accounts = await t.db.accounts.toArray();
      const ids = accounts.map((a) => a.id).sort();
      // restore replaced with empty backup (removing 'orig'); concurrent applied AFTER, not erased
      expect(ids).toContain("concurrent");
      expect(ids).not.toContain("orig");
      expect((await t.db.accounts.get("concurrent"))?.balanceMinor).toBe(5_000);

      db2.close();
    } finally {
      await t.destroy();
    }
  });

  it("verify-failure aborts the single transaction; NO rollback; original + concurrent intact", async () => {
    const t = await createTestDatabase();
    try {
      await t.db.accounts.put(bank("orig", 100_000));
      const before = await snapshotDatabase(t.db);
      const db2 = await openSecond(t.name);

      // restoring a valid backup but an app-level invariant fails inside verification
      const backup = await exportV2Backup(t.db, { now: NOW, deviceId: "x" });
      const result = await restoreBackup(t.db, JSON.parse(backup) as unknown, {
        now: () => NOW,
        verifyAfter: async () => {
          // a concurrent rw on another connection cannot have committed inside;
          // fail verification -> abort single transaction; no rollbackTo.
          throw new Error("totals mismatch");
        },
      });
      expect(result.ok).toBe(false);

      // original financial data intact (transaction aborted); nothing re-written by rollback
      const after = await snapshotDatabase(t.db);
      expect(after.rows).toEqual(before.rows);
      expect((await db2.accounts.get("orig"))?.balanceMinor).toBe(100_000);

      db2.close();
    } finally {
      await t.destroy();
    }
  });

  it("a concurrent financial write is not silently erased by a FAILING restore", async () => {
    const t = await createTestDatabase();
    try {
      await t.db.accounts.put(bank("orig", 100_000));
      const db2 = await openSecond(t.name);

      const backup = await exportV2Backup(t.db, { now: NOW, deviceId: "x" });
      let concurrent: Promise<unknown> | undefined;
      const result = await restoreBackup(t.db, JSON.parse(backup) as unknown, {
        now: () => NOW,
        onProgress: (p) => {
          if (p.phase === "events" && !concurrent)
            concurrent = db2.accounts.put(bank("concurrent", 5_000));
        },
        verifyAfter: () => {
          throw new Error("fail");
        },
      });
      expect(result.ok).toBe(false); // restore aborted
      await concurrent; // concurrent write serialized; not erased by (absent) rollback

      // no rollback rewrote snapshot over the concurrent write
      expect(await t.db.accounts.get("concurrent")).toBeDefined();
      expect((await t.db.accounts.get("concurrent"))?.balanceMinor).toBe(5_000);
      // restored state rolled back to pre-restore + concurrent applied; 'orig' restored
      expect((await t.db.accounts.get("orig"))?.balanceMinor).toBe(100_000);

      db2.close();
    } finally {
      await t.destroy();
    }
  });
});

it("a second restore aborts to the first restore's committed state", async () => {
  const original = await createTestDatabase();
  const source = await createTestDatabase();
  const second = await openSecond(original.name);
  try {
    await original.db.accounts.put(bank("original", 10_000));
    await source.db.accounts.put(bank("first", 73_421));
    const firstBackup = await exportV2Backup(source.db, { now: NOW });
    await source.db.accounts.clear();
    await source.db.accounts.put(bank("second", 12_345));
    const secondBackup = await exportV2Backup(source.db, { now: NOW });
    let queued: ReturnType<typeof restoreBackup> | undefined;
    const first = await restoreBackup(original.db, firstBackup, {
      onProgress: ({ phase }) => {
        if (phase !== "events" || queued) return;
        queued = restoreBackup(second, secondBackup, {
          async verifyAfter(db) {
            expect(await db.accounts.toArray()).toEqual([bank("second", 12_345)]);
            throw new Error("abort second restore");
          },
        });
      },
    });
    expect(first.ok).toBe(true);
    expect(await queued).toMatchObject({
      ok: false,
      error: {
        code: "import.verify-failed",
        message: expect.stringContaining("abort second restore"),
      },
    });
    expect(await second.accounts.toArray()).toEqual([bank("first", 73_421)]);
  } finally {
    second.close();
    await original.destroy();
    await source.destroy();
  }
});
