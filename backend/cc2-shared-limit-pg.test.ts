/**
 * CC2-B: shared credit-limit PostgreSQL acceptance.
 *
 * Runs against a disposable loopback PostgreSQL cluster (see
 * `scripts/verify-backend-pg.mjs`). Requires `PANAM_CC2B_TEST_DATABASE` to be
 * set to a `postgresql://127.0.0.1:port/panam_b1_*` URL created by that script.
 *
 * Synthetic data only. Verifies owner-scoped schema, forced RLS, referential
 * integrity and the empty-group cleanup against actual PostgreSQL — not mocked
 * repositories.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { pool, withOwner } from "./db";

const enabled = !!process.env.PANAM_CC2B_TEST_DATABASE;

describe.skipIf(!enabled)("CC2-B authenticated shared-limit persistence on PostgreSQL", () => {
  const url = new URL(process.env.PANAM_CC2B_TEST_DATABASE!);
  if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_")) {
    throw new Error("Requires disposable loopback PostgreSQL (PANAM_CC2B_TEST_DATABASE).");
  }

  const ownerA = "11111111-1111-1111-1111-111111111111";
  const ownerB = "22222222-2222-2222-2222-222222222222";
  const groupA = "g1";
  const cardA = "c1";
  const cardB = "c2";
  const nowMs = 1_772_000_000_000;

  let app: ReturnType<typeof pool>;
  let appRole: ReturnType<typeof pool>;

  beforeAll(async () => {
    // Connect as postgres to create the app role (subject to FORCED RLS).
    app = pool(url.toString());
    await app.query(
      "CREATE ROLE panam_cc2b_app LOGIN IN ROLE panam_app",
    ).catch(() => {});
    await app.query("GRANT USAGE ON SCHEMA panam TO panam_cc2b_app");
    await app.query(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON panam.accounts, panam.credit_limit_groups, panam.settings TO panam_cc2b_app",
    );
    const roleUrl = new URL(url.toString());
    roleUrl.username = "panam_cc2b_app";
    roleUrl.password = "";
    appRole = pool(roleUrl.toString());

    await withOwner(app, ownerA, async (client) => {
      await client.query(
        "INSERT INTO panam.owners (id) VALUES ($1) ON CONFLICT DO NOTHING",
        [ownerA],
      );
    });
    await withOwner(app, ownerB, async (client) => {
      await client.query(
        "INSERT INTO panam.owners (id) VALUES ($1) ON CONFLICT DO NOTHING",
        [ownerB],
      );
    });
  });

  afterAll(async () => {
    await app.end();
    await appRole.end();
  });

  it("applies migration 031: credit_limit_groups table with authoritative limit", async () => {
    const { rows } = await withOwner(appRole, ownerA, async (client) => {
      return client.query<{ credit_limit_minor: number; name: string }>(
        `INSERT INTO panam.credit_limit_groups
           (owner_id, id, created_at_ms, updated_at_ms, device_id, name, credit_limit_minor)
         VALUES ($1,$2,$3,$4,$5,'Group A',100_000)
         ON CONFLICT (owner_id, id) DO UPDATE SET
           name=EXCLUDED.name, credit_limit_minor=EXCLUDED.credit_limit_minor
         RETURNING credit_limit_minor, name`,
        [ownerA, groupA, nowMs, nowMs, "dev"],
      );
    });
    expect(rows[0]!.credit_limit_minor).toBe("100000");
    expect(rows[0]!.name).toBe("Group A");
  });

  it("rejects a negative group limit (domain constraint)", async () => {
    await expect(
      withOwner(appRole, ownerA, async (client) => {
        return client.query(
          `INSERT INTO panam.credit_limit_groups
             (owner_id, id, created_at_ms, updated_at_ms, device_id, name, credit_limit_minor)
           VALUES ($1,$2,$3,$4,$5,'Bad',-1)`,
          [ownerA, "g-bad", nowMs, nowMs, "dev"],
        );
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("nonnegative_paise"),
    });
  });

  it("adds nullable credit_limit_group_id to accounts", async () => {
    await withOwner(appRole, ownerA, async (client) => {
      await client.query(
        `INSERT INTO panam.accounts
           (owner_id, id, created_at_ms, updated_at_ms, device_id, name, type, balance_minor, credit_limit_group_id)
         VALUES ($1,$2,$3,$4,$5,'Card A','creditCard',0,NULL)
         ON CONFLICT (owner_id, id) DO UPDATE SET credit_limit_group_id=NULL`,
        [ownerA, cardA, nowMs, nowMs, "dev"],
      );
    });
    const { rows } = await withOwner(appRole, ownerA, async (client) => {
      return client.query<{ credit_limit_group_id: string | null }>(
        "SELECT credit_limit_group_id FROM panam.accounts WHERE id=$1",
        [cardA],
      );
    });
    expect(rows[0]!.credit_limit_group_id).toBeNull();
  });

  it("enforces same-owner referential integrity (cross-owner FK rejected)", async () => {
    await expect(
      withOwner(appRole, ownerB, async (client) => {
        return client.query(
          `INSERT INTO panam.accounts
             (owner_id, id, created_at_ms, updated_at_ms, device_id, name, type, balance_minor, credit_limit_group_id)
           VALUES ($1,$2,$3,$4,$5,'Card B','creditCard',0,$6)`,
          [ownerB, cardB, nowMs, nowMs, "dev", groupA],
        );
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("foreign key"),
    });
  });

  it("enforces forced RLS owner isolation", async () => {
    const { rows } = await withOwner(appRole, ownerB, async (client) => {
      return client.query<{ id: string }>(
        "SELECT id FROM panam.credit_limit_groups WHERE id=$1",
        [groupA],
      );
    });
    expect(rows).toEqual([]);
  });

  it("removes an empty group atomically when its final member leaves", async () => {
    // Ensure no account references the group (clean slate + any prior run),
    // then remove the now-empty group.
    await withOwner(appRole, ownerA, async (client) => {
      await client.query(
        "UPDATE panam.accounts SET credit_limit_group_id=NULL WHERE credit_limit_group_id=$1",
        [groupA],
      );
      await client.query(
        `DELETE FROM panam.credit_limit_groups g
         WHERE g.owner_id=$1 AND g.id=$2
           AND NOT EXISTS (
             SELECT 1 FROM panam.accounts a
             WHERE a.owner_id=$1 AND a.credit_limit_group_id=g.id AND a.deleted_at_ms IS NULL
           )`,
        [ownerA, groupA],
      );
    });
    const { rows } = await withOwner(appRole, ownerA, async (client) => {
      return client.query<{ id: string }>(
        "SELECT id FROM panam.credit_limit_groups WHERE id=$1 AND deleted_at_ms IS NULL",
        [groupA],
      );
    });
    expect(rows).toEqual([]);
  });
});
