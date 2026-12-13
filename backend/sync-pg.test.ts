import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";

import { pool, withOwner } from "./db";
import { syncService } from "./sync";
import { workspaceService } from "./workspace";
import { changeSchema, type Change, type Checkpoint } from "../src/data/cloud/sync";
import { PanamDatabase } from "../src/data/db/schema";
import { captureWorkspace, hydrateWorkspace } from "../src/data/repositories/cloud-workspace";
import { investmentsRepository } from "../src/data/repositories/investments";
import { updateInvestmentPreservingPaid } from "../src/data/repositories/investment-commands";
import { netWorthBreakdown } from "../src/domain/services/aggregation";
import { createRepoContext } from "../src/data/repositories/run";
import { cloudDatabaseName } from "../src/data/repositories/sync-outbox";
import { applyWorkspaceReview, reviewWorkspaceChanges } from "../src/data/repositories/sync-review";
import { syncWorkspace } from "../src/data/repositories/workspace-sync";
import { account, investment } from "../src/domain/testing/factories";
import type { InvestmentAcquisition } from "../src/domain/models/entities";
import { createTestDatabase } from "../src/data/testing/harness";

const now = 1_772_000_000_000;
const deviceId = "cl11-sync-pg-device";

const enabled = !!process.env.PANAM_B1_TEST_DATABASE;

describe.skipIf(!enabled)("CL11.3 backend sync on disposable loopback PostgreSQL", () => {
  const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
  if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_")) {
    throw new Error("Requires disposable loopback PostgreSQL (PANAM_B1_TEST_DATABASE).");
  }

  const storage = {
    client: new S3Client({
      endpoint: "http://127.0.0.1:1",
      region: "us-east-1",
      forcePathStyle: true,
      credentials: {
        accessKeyId: "synthetic",
        secretAccessKey: "synthetic",
      },
    }),
    bucket: "unused",
  };

  const owner = randomUUID();
  let app: ReturnType<typeof pool>;
  let operator: ReturnType<typeof pool>;
  let sync: ReturnType<typeof syncService>;
  let epoch = "";

  // Connect the sync client as `panam_b1_app` (a login member of `panam_app`,
  // which is subject to FORCED RLS). With `withOwner` setting `panam.owner_id`,
  // `receipt()` / `workspaceCheckpoint` then see only this test's owner, so the
  // initial workspace publication never collides with another suite's committed
  // workspace in the shared disposable database. Independent synthetic owner;
  // no dependence on suite execution order; no deletion of another suite's data.
  function role(name: string) {
    const u = new URL(url.toString());
    u.username = name;
    u.password = "";
    return u.toString();
  }

  async function setupShared() {
    const source = await createTestDatabase();
    operator = pool(url.toString());
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [owner]);
    app = pool(role("panam_b1_app"));
    const canonical = await captureWorkspace(createRepoContext(source.db));
    const workspaces = workspaceService(app, storage);
    const receipt = await workspaces.publish(owner, canonical);
    await source.destroy();
    sync = syncService(app, storage);
    epoch = receipt.id;
    return { owner, app, sync, epoch: receipt.id };
  }

  async function rowCount(table: string) {
    return withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM panam.${table} WHERE owner_id=$1`,
        [owner],
      );
      return Number(rows[0]!.n);
    });
  }

  async function currentCheckpoint(): Promise<Checkpoint> {
    return withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ epoch: string; sequence: string }>(
        "SELECT epoch, sequence FROM panam.owner_sync_state WHERE owner_id=$1",
        [owner],
      );
      if (!rows[0]) return { epoch, revision: 0 };
      return { epoch: rows[0]!.epoch, revision: Number(rows[0]!.sequence) };
    });
  }

  function accountRow(id: string, balanceMinor = 100_000): Record<string, unknown> {
    return {
      id,
      createdAt: now,
      updatedAt: now,
      deviceId,
      name: "Synthetic account",
      type: "bank",
      balanceMinor,
    };
  }

  function transactionRow(
    id: string,
    accountId: string,
    amountMinor = 5_000,
  ): Record<string, unknown> {
    return {
      id,
      createdAt: now,
      updatedAt: now,
      deviceId,
      amountMinor,
      occurredAt: now,
      localDate: "2026-01-15",
      note: "Synthetic transaction",
      type: "expense",
      accountId,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    };
  }

  function personRow(id: string): Record<string, unknown> {
    return { id, createdAt: now, updatedAt: now, deviceId, name: "Synthetic person" };
  }

  function command(id: string, base: Checkpoint, changes: Change[]) {
    return { version: 1, id, base, changes };
  }

  function pushRequest(command: unknown): Request {
    return new Request("http://localhost/api/sync/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command),
    });
  }

  function toRow(row: Record<string, unknown>): Change["row"] {
    return row as Change["row"];
  }

  beforeAll(async () => {
    await setupShared();
  });

  afterAll(async () => {
    await app.end().catch(() => {});
    await operator.end().catch(() => {});
  });

  it("applies a command atomically, records exact integer-paise amounts, and advances the checkpoint", async () => {
    const acct = accountRow("acct-bank", 250_000);
    const base = { epoch, revision: 0 };
    const id = randomUUID();
    const result = await sync.push(
      owner,
      pushRequest(command(id, base, [{ store: "accounts", id: acct.id as string, row: toRow(acct) }])),
    );
    expect(result).toEqual({ acknowledged: { epoch, revision: 1 } });

    const actual = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, acct.id],
      );
      return rows[0]!;
    });
    expect(Number(actual.balance_minor)).toBe(250_000);
    expect(Number.isInteger(Number(actual.balance_minor))).toBe(true);

    expect(await currentCheckpoint()).toEqual({ epoch, revision: 1 });
    const receipts = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ id: string; sequence: number }>(
        "SELECT id, sequence FROM panam.command_receipts WHERE owner_id=$1 ORDER BY sequence",
        [owner],
      );
      return rows;
    });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.id).toBe(id);
    expect(Number(receipts[0]!.sequence)).toBe(1);
    const changes = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ sequence: string }>(
        "SELECT sequence FROM panam.sync_changes WHERE owner_id=$1 ORDER BY sequence",
        [owner],
      );
      return rows;
    });
    expect(changes).toHaveLength(1);
  });

  it("returns the established receipt for idempotent replay of the same command ID and payload", async () => {
    const acct = accountRow("acct-replay", 100_000);
    const base = await currentCheckpoint();
    const id = randomUUID();
    const cmd = command(id, base, [{ store: "accounts", id: acct.id as string, row: toRow(acct) }]);
    const first = await sync.push(owner, pushRequest(cmd));
    expect(first).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });

    const replay = await sync.push(owner, pushRequest(cmd));
    expect(replay).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } }); // established receipt

    const actual = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, acct.id],
      );
      return rows[0]!;
    });
    expect(Number(actual.balance_minor)).toBe(100_000);
    expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 1 });
    const ownReceipts = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query("SELECT count(*)::text AS n FROM panam.command_receipts WHERE owner_id=$1 AND id=$2", [owner, id]);
      return rows;
    });
    expect(Number(ownReceipts[0]!.n)).toBe(1); // exactly one receipt for this command id
  });

  it("rejects the same command ID with a different payload without applying it", async () => {
    const acct = accountRow("acct-sameid", 100_000);
    const base = await currentCheckpoint();
    const id = randomUUID();
    const first = await sync.push(
      owner,
      pushRequest(command(id, base, [{ store: "accounts", id: acct.id as string, row: toRow(acct) }])),
    );
    expect(first).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });

    const edited = { ...acct, balanceMinor: 999_999 };
    await expect(
      sync.push(
        owner,
        pushRequest(command(id, base, [{ store: "accounts", id: acct.id as string, row: toRow(edited) }])),
      ),
    ).rejects.toMatchObject({ status: 422, message: "Sync command ID was already used." });

    const actual = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, acct.id],
      );
      return rows[0]!;
    });
    expect(Number(actual.balance_minor)).toBe(100_000); // unchanged, not 999999
    expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 1 });
  });

  it("rejects a stale base revision and returns the current checkpoint as a conflict", async () => {
    const acct = accountRow("acct-stale");
    const base = await currentCheckpoint();
    await sync.push(
      owner,
      pushRequest(command(randomUUID(), base, [{ store: "accounts", id: acct.id as string, row: toRow(acct) }])),
    );

    const stale = await sync.push(
      owner,
      pushRequest(command(randomUUID(), { epoch, revision: base.revision }, [{ store: "people", id: "p-stale", row: toRow(personRow("p-stale")) }])),
    );
    expect(stale).toMatchObject({ conflict: { epoch, revision: base.revision + 1 } });
    expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 1 });
    expect(await rowCount("people")).toBe(0);
  });

  it("rejects a conflicting epoch and leaves state untouched", async () => {
    const otherEpoch = randomUUID();
    const base = await currentCheckpoint();
    const conflict = await sync.push(
      owner,
      pushRequest(command(randomUUID(), { epoch: otherEpoch, revision: base.revision }, [
        { store: "accounts", id: "acct-epoch", row: toRow(accountRow("acct-epoch")) },
      ])),
    );
    expect(conflict).toMatchObject({ conflict: { epoch, revision: base.revision } });
    const epochAcct = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, "acct-epoch"],
      );
      return rows;
    });
    expect(epochAcct).toEqual([]); // conflicting-epoch command wrote nothing
    expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision });
  });

  it("prevents resurrection of a deleted record via tombstone rejection", async () => {
    const acct = accountRow("acct-tombstone");
    const base = await currentCheckpoint();

    await sync.push(
      owner,
      pushRequest(command(randomUUID(), base, [{ store: "accounts", id: acct.id as string, row: toRow(acct) }])),
    );
    const tombstoneAcct = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, acct.id],
      );
      return rows[0]!;
    });
    expect(Number(tombstoneAcct.balance_minor)).toBe(100_000);

    const deleted = await sync.push(
      owner,
      pushRequest(command(randomUUID(), { epoch, revision: base.revision + 1 }, [{ store: "accounts", id: acct.id as string, row: null }])),
    );
    expect(deleted).toEqual({ acknowledged: { epoch, revision: base.revision + 2 } });
    expect(await rowCount("accounts")).toBeGreaterThanOrEqual(1);
    const tombstones = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query("SELECT count(*)::text AS n FROM panam.sync_tombstones WHERE owner_id=$1 AND store='accounts' AND id=$2", [owner, acct.id]);
      return rows;
    });
    expect(Number(tombstones[0]!.n)).toBe(1);

    const resurrect = await sync.push(
      owner,
      pushRequest(command(randomUUID(), { epoch, revision: base.revision + 1 }, [{ store: "accounts", id: acct.id as string, row: toRow(acct) }])),
    );
    expect(resurrect).toMatchObject({ conflict: { epoch, revision: base.revision + 2 } });
    expect(await rowCount("accounts")).toBeGreaterThanOrEqual(1);
    expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 2 });
  });

  it("enforces cross-owner isolation for sync push and pull", async () => {
    const other = randomUUID();
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [other]);
    await withOwner(app, other, async (client) => {
      await client.query(
        `INSERT INTO panam.accounts (owner_id,id,created_at_ms,updated_at_ms,deleted_at_ms,device_id,name,type,balance_minor)
         VALUES ($1,'acct-other',1,1,null,$2,'Other','bank',70_000)`,
        [other, deviceId],
      );
    });

    const base = await currentCheckpoint();
    await sync.push(
      owner,
      pushRequest(command(randomUUID(), base, [{ store: "accounts", id: "acct-isolate", row: toRow(accountRow("acct-isolate", 50_000)) }])),
    );

    // Owner B's committed row must not surface on owner A's pull.
    const pullA = await sync.pull(owner, new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=0`));
    const isolated = (pullA.commits ?? []).flatMap((c) => c.changes).filter((c) => c.store === "accounts" && c.id === "acct-other");
    expect(isolated).toEqual([]);
    expect(pullA.more).toBe(false);

    const actual = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, "acct-isolate"],
      );
      return rows[0]!;
    });
    expect(Number(actual.balance_minor)).toBe(50_000);

    const actualOther = await withOwner(app, other, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [other, "acct-other"],
      );
      return rows[0]!;
    });
    expect(Number(actualOther.balance_minor)).toBe(70_000);
  });

  it("applies a multi-record financial operation atomically and rolls back a failed command without partial effects", async () => {
    const base = await currentCheckpoint();
    const acct = accountRow("acct-atomic");
    const txn = transactionRow("txn-atomic", acct.id as string, 3_000);

    const ok = await sync.push(
      owner,
      pushRequest(command(randomUUID(), base, [
        { store: "accounts", id: acct.id as string, row: toRow(acct) },
        { store: "transactions", id: txn.id as string, row: toRow(txn) },
      ])),
    );
    expect(ok).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });
    const atomicAcct = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, acct.id],
      );
      return rows[0]!;
    });
    expect(Number(atomicAcct.balance_minor)).toBe(100_000);
    expect(await rowCount("transactions")).toBe(1);

    // A command whose second change violates a foreign key must roll back entirely.
    const badTxn = { ...transactionRow("txn-bad", "missing-account", 1_000) };
    await expect(
      sync.push(
        owner,
        pushRequest(command(randomUUID(), { epoch, revision: base.revision + 1 }, [
          { store: "people", id: "person-atomic", row: toRow(personRow("person-atomic")) },
          { store: "transactions", id: badTxn.id as string, row: toRow(badTxn) },
        ])),
      ),
    ).rejects.toMatchObject({ status: 422, message: "Sync changes violate workspace constraints." });
    // Nothing from the failed command was applied.
    expect(await rowCount("people")).toBe(0);
    expect(await rowCount("transactions")).toBe(1); // only txn-atomic
    expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 1 });
  });

  it("keeps revisions and checkpoints consistent across push then pull", async () => {
    const base = await currentCheckpoint();
    const acct = accountRow("acct-pull");
    const txn = transactionRow("txn-pull", acct.id as string);

    await sync.push(owner, pushRequest(command(randomUUID(), base, [{ store: "accounts", id: acct.id as string, row: toRow(acct) }])));
    await sync.push(owner, pushRequest(command(randomUUID(), { epoch, revision: base.revision + 1 }, [{ store: "transactions", id: txn.id as string, row: toRow(txn) }])));

    expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 2 });

    const pull = await sync.pull(owner, new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=${base.revision}`));
    expect(pull.epoch).toBe(epoch);
    expect(pull.commits).toEqual([
      { revision: base.revision + 1, changes: expect.arrayContaining([expect.objectContaining({ store: "accounts", id: acct.id })]) },
      { revision: base.revision + 2, changes: expect.arrayContaining([expect.objectContaining({ store: "transactions", id: txn.id })]) },
    ]);
    expect(pull.more).toBe(false);

    const pullFrom1 = await sync.pull(owner, new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=${base.revision + 1}`));
    expect((pullFrom1.commits ?? [])).toHaveLength(1);
    expect((pullFrom1.commits ?? [])[0]!.revision).toBe(base.revision + 2);
    expect(pullFrom1.more).toBe(false);
  });

  it("prevents concurrent commands from silently overwriting financial state", async () => {
    const base = await currentCheckpoint();
    const acctA = accountRow("acct-concurrent-a", 10_000);
    const acctB = accountRow("acct-concurrent-b", 20_000);

    const first = await sync.push(
      owner,
      pushRequest(command(randomUUID(), base, [{ store: "accounts", id: acctA.id as string, row: toRow(acctA) }])),
    );
    expect(first).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });

    const second = await sync.push(
      owner,
      pushRequest(command(randomUUID(), base, [{ store: "accounts", id: acctB.id as string, row: toRow(acctB) }])),
    );
    expect(second).toMatchObject({ conflict: { epoch, revision: base.revision + 1 } });

    const actualA = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, acctA.id],
      );
      return rows[0]!;
    });
    const actualB = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ balance_minor: string }>(
        "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
        [owner, acctB.id],
      );
      return rows[0];
    });
    expect(Number(actualA.balance_minor)).toBe(10_000);
    expect(actualB).toBeUndefined(); // B's write was rejected, not silently applied
    expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 1 });
  });

  it("persists, updates and explicitly clears investment security identity through real command handling (M1.3)", async () => {
    const invId = randomUUID();
    const investmentRow = (overrides: Record<string, unknown>): Record<string, unknown> => ({
      id: invId,
      createdAt: now,
      updatedAt: now,
      deviceId,
      instrumentType: "stock",
      name: "Reliance Industries",
      amountMinor: 100_000,
      date: "2026-01-15",
      note: "",
      isRecurring: false,
      isActive: true,
      isPaused: false,
      autopayEnabled: false,
      priorAmountMinor: 0,
      ...overrides,
    });

    // 1. Create with valid ISIN + symbol via an actual backend command.
    let base = await currentCheckpoint();
    const created = await sync.push(
      owner,
      pushRequest(
        command(
          randomUUID(),
          base,
          [
            {
              store: "investments",
              id: invId,
              row: toRow(investmentRow({ isin: "INE009A01029", symbol: "RELIANCE" })),
            },
          ],
        ),
      ),
    );
    expect(created).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });
    const stored = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ isin: string | null; symbol: string | null }>(
        "SELECT isin, symbol FROM panam.investments WHERE owner_id=$1 AND id=$2",
        [owner, invId],
      );
      return rows[0]!;
    });
    expect(stored.isin).toBe("INE009A01029");
    expect(stored.symbol).toBe("RELIANCE");

    // 2. Pull returns the identifiers intact (paged from this command's base
    //    revision — earlier tests have already consumed the first pages).
    const pull = await sync.pull(
      owner,
      new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=${base.revision}`),
    );
    const pulledInvestment = (pull.commits ?? [])
      .flatMap((c) => c.changes)
      .find((c) => c.store === "investments" && c.id === invId);
    expect(pulledInvestment).toBeDefined();
    expect((pulledInvestment?.row as { isin?: string }).isin).toBe("INE009A01029");
    expect((pulledInvestment?.row as { symbol?: string }).symbol).toBe("RELIANCE");

    // 3. Update identifiers via a second command.
    base = await currentCheckpoint();
    await sync.push(
      owner,
      pushRequest(
        command(
          randomUUID(),
          base,
          [
            {
              store: "investments",
              id: invId,
              row: toRow(investmentRow({ isin: "INE467B01029", symbol: "TCS" })),
            },
          ],
        ),
      ),
    );
    const updated = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ isin: string | null; symbol: string | null }>(
        "SELECT isin, symbol FROM panam.investments WHERE owner_id=$1 AND id=$2",
        [owner, invId],
      );
      return rows[0]!;
    });
    expect(updated.isin).toBe("INE467B01029");
    expect(updated.symbol).toBe("TCS");

    // 4. Explicit clearing: a synced row without the keys clears the columns
    //    (full-row upsert semantics: absent keys populate NULL from
    //    NULL::panam.investments; they never resurrect prior values).
    base = await currentCheckpoint();
    await sync.push(
      owner,
      pushRequest(
        command(
          randomUUID(),
          base,
          [{ store: "investments", id: invId, row: toRow(investmentRow({})) }],
        ),
      ),
    );
    const cleared = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ isin: string | null; symbol: string | null }>(
        "SELECT isin, symbol FROM panam.investments WHERE owner_id=$1 AND id=$2",
        [owner, invId],
      );
      return rows[0]!;
    });
    expect(cleared.isin).toBeNull();
    expect(cleared.symbol).toBeNull();

    // 5. Pull after clearing must not resurrect the identifiers.
    const pullCleared = await sync.pull(
      owner,
      new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=${base.revision}`),
    );
    const pulledCleared = (pullCleared.commits ?? [])
      .flatMap((c) => c.changes)
      .find((c) => c.store === "investments" && c.id === invId);
    expect((pulledCleared?.row as { isin?: string }).isin).toBeUndefined();
    expect((pulledCleared?.row as { symbol?: string }).symbol).toBeUndefined();

    // 6. Reapplying the cleared row (conflict resolution re-push) preserves the
    //    clearing — identifiers do not reappear.
    base = await currentCheckpoint();
    await sync.push(
      owner,
      pushRequest(
        command(
          randomUUID(),
          base,
          [{ store: "investments", id: invId, row: toRow(investmentRow({})) }],
        ),
      ),
    );
    const reapplied = await withOwner(app, owner, async (client) => {
      const { rows } = await client.query<{ isin: string | null; symbol: string | null }>(
        "SELECT isin, symbol FROM panam.investments WHERE owner_id=$1 AND id=$2",
        [owner, invId],
      );
      return rows[0]!;
    });
    expect(reapplied.isin).toBeNull();
    expect(reapplied.symbol).toBeNull();
  });

  it("keeps investment security identity owner-isolated in PostgreSQL (M1.3)", async () => {
    const other = randomUUID();
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [other]);
    const invId = randomUUID();
    const base = await currentCheckpoint();
    await sync.push(
      owner,
      pushRequest(
        command(
          randomUUID(),
          base,
          [
            {
              store: "investments",
              id: invId,
              row: toRow({
                id: invId,
                createdAt: now,
                updatedAt: now,
                deviceId,
                instrumentType: "stock",
                name: "Private Holding",
                amountMinor: 42_000,
                date: "2026-01-15",
                note: "",
                isRecurring: false,
                isActive: true,
                isPaused: false,
                autopayEnabled: false,
                priorAmountMinor: 0,
                isin: "INE009A01029",
                symbol: "PRIVATE",
              }),
            },
          ],
        ),
      ),
    );
    // Another owner sees no such investment row (forced RLS + owner scoping).
    const otherRows = await withOwner(app, other, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM panam.investments WHERE id=$1",
        [invId],
      );
      return rows;
    });
    expect(otherRows).toHaveLength(0);
  });

  it("publishes and syncs independent acquisition lots with real PostgreSQL, hydration and conflict review (M2)", async () => {
    const m2Owner = randomUUID();
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [m2Owner]);
    const source = await createTestDatabase();
    const cache = new PanamDatabase(cloudDatabaseName(m2Owner));
    const ctx = createRepoContext(cache);
    const workspaces = workspaceService(app, storage);
    const signal = new AbortController().signal;
    const portfolioA = account({ name: "Portfolio A", balanceMinor: 250000 });
    const portfolioB = account({ name: "Portfolio B", balanceMinor: 180000 });
    const acquisition: InvestmentAcquisition = {
      lots: [
        {
          id: "first",
          acquiredOn: "2026-02-12",
          quantity: "100",
          unitPriceDecimal: "50.125",
          grossAmountMinor: 501250,
          directCharges: {
            complete: true,
            items: [{ description: "Acquisition charge", amountMinor: 250 }],
          },
        },
        {
          id: "second",
          acquiredOn: "2026-03-26",
          quantity: "0.100000000001",
          unitPriceDecimal: "30.123456789012",
          directCharges: { complete: true, items: [] },
        },
      ],
      quantityComplete: true,
      costComplete: true,
    };
    const identity = { isin: "INE009A01029", symbol: "SYNTHETIC" };
    const first = investment({ ...identity, accountId: portfolioA.id, acquisition });
    const second = investment({ ...identity, accountId: portfolioB.id, acquisition });
    const legacy = investment({ amountMinor: 85100, currentValueMinor: 99000 });
    const readAcquisitions = (reader: string) =>
      withOwner(app, reader, async (client) => {
        const { rows } = await client.query<{
          id: string;
          account_id: string | null;
          acquisition: InvestmentAcquisition | null;
        }>("SELECT id, account_id, acquisition FROM panam.investments WHERE id = ANY($1::text[])", [
          [first.id, second.id, legacy.id],
        ]);
        return rows;
      });
    const transport: typeof fetch = async (path, init) => {
      const url = new URL(String(path), "http://localhost");
      switch (url.pathname) {
        case "/api/sync/push":
          return Response.json(await sync.push(m2Owner, new Request(url, init)));
        case "/api/sync/pull":
          return Response.json(await sync.pull(m2Owner, url));
        case "/api/workspace":
          return Response.json(
            await workspaces.download(m2Owner, Number(url.searchParams.get("after"))),
          );
        default:
          throw new Error("Unexpected workspace request.");
      }
    };
    const syncCache = () => syncWorkspace(ctx, m2Owner, signal, transport);
    function pushHolding(base: Checkpoint, row: unknown) {
      const change = changeSchema.parse({ store: "investments", id: second.id, row });
      return sync.push(m2Owner, pushRequest(command(randomUUID(), base, [change])));
    }

    try {
      await source.db.accounts.bulkAdd([portfolioA, portfolioB]);
      const sourceRepo = investmentsRepository(createRepoContext(source.db));
      await sourceRepo.put(first);
      await sourceRepo.put(legacy);
      const published = await workspaces.publish(
        m2Owner,
        await captureWorkspace(createRepoContext(source.db)),
      );
      expect(await readAcquisitions(m2Owner)).toEqual(
        expect.arrayContaining([
          { id: first.id, account_id: portfolioA.id, acquisition },
          { id: legacy.id, account_id: null, acquisition: null },
        ]),
      );
      const snapshot = await workspaces.download(m2Owner);
      expect(snapshot.digest).toBe(published.digest);
      await hydrateWorkspace(m2Owner, snapshot.workspace, snapshot.digest, snapshot.checkpoint);
      expect(await cache.investments.get(first.id)).toEqual(first);
      expect(await cache.investments.get(legacy.id)).toEqual(legacy);

      const repo = investmentsRepository(ctx);
      await repo.put(second);
      expect(await syncCache()).toBe("synced");
      expect(await readAcquisitions(m2Owner)).toEqual(
        expect.arrayContaining([
          { id: first.id, account_id: portfolioA.id, acquisition },
          { id: second.id, account_id: portfolioB.id, acquisition },
        ]),
      );
      expect(await readAcquisitions(owner)).toEqual([]);

      const base = (await workspaces.download(m2Owner)).checkpoint;
      const invalid = { ...acquisition, lots: [...acquisition.lots, acquisition.lots[0]!] };
      await expect(pushHolding(base, { ...second, acquisition: invalid })).rejects.toMatchObject({
        status: 400,
        message: "Invalid sync record.",
      });
      expect((await workspaces.download(m2Owner)).checkpoint).toEqual(base);

      const revised = { ...acquisition, quantityComplete: false };
      const { symbol, ...withoutSymbol } = second;
      expect(symbol).toBe(identity.symbol);
      const remote = { ...withoutSymbol, acquisition: revised, updatedAt: second.updatedAt + 1 };
      await expect(pushHolding(base, remote)).resolves.toEqual({
        acknowledged: { ...base, revision: base.revision + 1 },
      });
      expect(await syncCache()).toBe("synced");
      expect(await cache.investments.get(second.id)).toEqual(remote);

      await repo.update(second.id, { acquisition: { ...revised, costComplete: false } });
      const amended = { ...revised, lots: revised.lots.slice(0, 1) };
      await pushHolding(
        { ...base, revision: base.revision + 1 },
        { ...remote, acquisition: amended },
      );
      expect(await syncCache()).toBe("conflict");
      const review = await reviewWorkspaceChanges(ctx, m2Owner, transport, signal);
      expect(review.groups).toHaveLength(1);
      const group = review.groups[0]!;
      expect(group.requiresChoice).toBe(true);
      expect(group.reason).toBe(
        "Concurrent financial or relationship changes require a new operation.",
      );
      await applyWorkspaceReview(ctx, m2Owner, review, { [group.id]: "cloud" }, signal);
      expect((await cache.investments.get(second.id))?.acquisition).toEqual(amended);

      await repo.update(second.id, { acquisition: undefined });
      expect(await syncCache()).toBe("synced");
      expect(await readAcquisitions(m2Owner)).toEqual(
        expect.arrayContaining([
          { id: first.id, account_id: portfolioA.id, acquisition },
          { id: second.id, account_id: portfolioB.id, acquisition: null },
        ]),
      );
      const final = (await workspaces.download(m2Owner)).workspace.backup;
      expect(final.investments.find(({ id }) => id === second.id)).not.toHaveProperty(
        "acquisition",
      );
      expect(final.accounts.map(({ balanceMinor }) => balanceMinor).sort()).toEqual([
        180000, 250000,
      ]);
      expect(final.transactions).toEqual([]);
      expect(final.investmentOccurrences).toEqual([]);
      expect(await cache.events.count()).toBe(0);
    } finally {
      await cache.delete();
      await source.destroy();
    }
  });

  it("publishes, hydrates and syncs valuation history; rejects duplicate evidence without checkpoint advancement (M3)", async () => {
    const m3Owner = randomUUID();
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [m3Owner]);
    const source = await createTestDatabase();
    const cache = new PanamDatabase(cloudDatabaseName(m3Owner));
    const ctx = createRepoContext(cache);
    const workspaces = workspaceService(app, storage);
    const signal = new AbortController().signal;
    const portfolio = account({ name: "Portfolio M3", balanceMinor: 400_000 });
    const acquisition: InvestmentAcquisition = {
      lots: [
        {
          id: "lot-1",
          acquiredOn: "2026-04-02",
          quantity: "10",
          unitPriceDecimal: "100",
          grossAmountMinor: 100_000,
          directCharges: { complete: true, items: [] },
        },
      ],
      quantityComplete: true,
      costComplete: true,
    };
    const valuations = [
      { id: "val-1", valuationDate: "2026-05-01", marketValueMinor: 900_000, confirmed: true, createdAt: now },
      { id: "val-2", valuationDate: "2026-06-01", marketValueMinor: 1_200_000, confirmed: true, createdAt: now },
    ];
    const holding = investment({
      accountId: portfolio.id,
      amountMinor: 100_000,
      currentValueMinor: 1_200_000,
      lastValuationDate: "2026-06-01",
      valuations,
      acquisition,
    });
    const readValuation = (reader: string) =>
      withOwner(app, reader, async (client) => {
        const { rows } = await client.query<{
          id: string;
          valuations: typeof valuations | null;
          current_value_minor: string | null;
          acquisition: InvestmentAcquisition | null;
        }>("SELECT id, valuations, current_value_minor, acquisition FROM panam.investments WHERE id = $1", [
          holding.id,
        ]);
        return rows[0];
      });
    const transport: typeof fetch = async (path, init) => {
      const url = new URL(String(path), "http://localhost");
      switch (url.pathname) {
        case "/api/sync/push":
          return Response.json(await sync.push(m3Owner, new Request(url, init)));
        case "/api/sync/pull":
          return Response.json(await sync.pull(m3Owner, url));
        case "/api/workspace":
          return Response.json(
            await workspaces.download(m3Owner, Number(url.searchParams.get("after"))),
          );
        default:
          throw new Error("Unexpected workspace request.");
      }
    };
    const syncCache = () => syncWorkspace(ctx, m3Owner, signal, transport);
    function pushHolding(base: Checkpoint, row: unknown) {
      const change = changeSchema.parse({ store: "investments", id: holding.id, row });
      return sync.push(m3Owner, pushRequest(command(randomUUID(), base, [change])));
    }

    try {
      await source.db.accounts.bulkAdd([portfolio]);
      const sourceRepo = investmentsRepository(createRepoContext(source.db));
      await sourceRepo.put(holding);
      const published = await workspaces.publish(
        m3Owner,
        await captureWorkspace(createRepoContext(source.db)),
      );
      // Historical valuation publication: append-only evidence + derived snapshot + M2 lots.
      const stored = await readValuation(m3Owner);
      expect(stored?.valuations).toEqual(valuations);
      expect(Number(stored?.current_value_minor)).toBe(1_200_000);
      expect(stored?.acquisition).toEqual(acquisition);
      const snapshot = await workspaces.download(m3Owner);
      expect(snapshot.digest).toBe(published.digest);
      await hydrateWorkspace(m3Owner, snapshot.workspace, snapshot.digest, snapshot.checkpoint);
      expect(await cache.investments.get(holding.id)).toEqual(holding);

      // History update through the real command boundary, then the pulled
      // workspace carries the updated evidence and derived snapshot.
      const updated = await updateInvestmentPreservingPaid(
        ctx,
        holding.id,
        { currentValueMinor: 1_300_000, lastValuationDate: "2026-07-01" },
        "2026-07-01",
      );
      expect(updated.ok).toBe(true);
      expect(await syncCache()).toBe("synced");
      const after = await readValuation(m3Owner);
      expect(after?.valuations).toHaveLength(3); // older evidence never overwritten
      expect(Number(after?.current_value_minor)).toBe(1_300_000);
      const pulled = (await workspaces.download(m3Owner)).workspace.backup.investments.find(
        ({ id }) => id === holding.id,
      );
      expect(pulled?.valuations).toHaveLength(3);
      expect(pulled?.currentValueMinor).toBe(1_300_000);

      // Duplicate valuation IDs are rejected before anything is written: no
      // checkpoint advancement, cloud history unchanged.
      const base = (await workspaces.download(m3Owner)).checkpoint;
      const duplicate = {
        ...holding,
        valuations: [...valuations, valuations[0]!],
        updatedAt: holding.updatedAt + 1,
      };
      await expect(pushHolding(base, duplicate)).rejects.toMatchObject({
        status: 400,
        message: "Invalid sync record.",
      });
      expect((await workspaces.download(m3Owner)).checkpoint).toEqual(base);
      expect((await readValuation(m3Owner))?.valuations).toHaveLength(3);

      // Valuation-specific schema boundaries on the backend workspace-command
      // path: impossible calendar dates, unsafe/negative amounts, invalid
      // confirmation states and malformed histories are each rejected before
      // anything is written, without advancing the checkpoint.
      const invalidValuationRows: Array<[string, unknown]> = [
        [
          "impossible valuation calendar date",
          {
            ...holding,
            valuations: [
              ...valuations,
              { id: "val-bad-date", valuationDate: "2026-02-30", marketValueMinor: 500_000, confirmed: true, createdAt: now },
            ],
            updatedAt: holding.updatedAt + 3,
          },
        ],
        [
          "unsafe valuation amount",
          {
            ...holding,
            valuations: [
              ...valuations,
              { id: "val-unsafe", valuationDate: "2026-06-02", marketValueMinor: 2 ** 53, confirmed: true, createdAt: now },
            ],
            updatedAt: holding.updatedAt + 4,
          },
        ],
        [
          "negative valuation amount",
          {
            ...holding,
            valuations: [
              ...valuations,
              { id: "val-negative", valuationDate: "2026-06-03", marketValueMinor: -1, confirmed: true, createdAt: now },
            ],
            updatedAt: holding.updatedAt + 5,
          },
        ],
        [
          "invalid confirmation state",
          {
            ...holding,
            valuations: [
              ...valuations,
              { id: "val-flag", valuationDate: "2026-06-04", marketValueMinor: 500_000, confirmed: "yes", createdAt: now },
            ],
            updatedAt: holding.updatedAt + 6,
          },
        ],
        [
          "malformed history (not an array)",
          { ...holding, valuations: { id: "val-not-array" }, updatedAt: holding.updatedAt + 7 },
        ],
        [
          "malformed history entry (missing required fields)",
          {
            ...holding,
            valuations: [...valuations, { id: "val-malformed", valuationDate: "2026-06-05" }],
            updatedAt: holding.updatedAt + 8,
          },
        ],
      ];
      for (const [label, row] of invalidValuationRows) {
        await expect(pushHolding(base, row)).rejects.toMatchObject({
          status: 400,
          message: "Invalid sync record.",
        });
      }
      expect((await workspaces.download(m3Owner)).checkpoint).toEqual(base);
      expect((await readValuation(m3Owner))?.valuations).toHaveLength(3);

      // Cross-owner isolation: another owner cannot see this valuation history.
      expect(await readValuation(owner)).toBeUndefined();

      // Concurrent valuation changes require an explicit review choice: neither
      // the local nor the cloud intent is applied silently.
      const localIntent = await updateInvestmentPreservingPaid(
        ctx,
        holding.id,
        { currentValueMinor: 1_050_000, lastValuationDate: "2026-06-20" },
        "2026-07-01",
      );
      expect(localIntent.ok).toBe(true);
      const remoteRow = {
        ...holding,
        valuations: [
          ...valuations,
          { id: "val-remote", valuationDate: "2026-06-15", marketValueMinor: 1_100_000, confirmed: true, createdAt: now },
        ],
        currentValueMinor: 1_100_000,
        lastValuationDate: "2026-06-15",
        updatedAt: holding.updatedAt + 2,
      };
      await pushHolding(base, remoteRow);
      expect(await syncCache()).toBe("conflict");
      const review = await reviewWorkspaceChanges(ctx, m3Owner, transport, signal);
      expect(review.groups).toHaveLength(1);
      const group = review.groups[0]!;
      expect(group.requiresChoice).toBe(true);
      expect(group.reason).toBe(
        "Concurrent financial or relationship changes require a new operation.",
      );
      await applyWorkspaceReview(ctx, m3Owner, review, { [group.id]: "cloud" }, signal);
      const converged = await cache.investments.get(holding.id);
      expect(converged?.valuations?.some((v) => v.id === "val-remote")).toBe(true);

      // Owner-scoped financial invariants: valuation writes are ledger-silent.
      const final = (await workspaces.download(m3Owner)).workspace.backup;
      expect(final.transactions).toEqual([]);
      expect(final.investmentOccurrences).toEqual([]);
      expect(final.accounts.map(({ balanceMinor }) => balanceMinor)).toEqual([400_000]);
      expect(netWorthBreakdown(final.accounts)).toEqual(netWorthBreakdown([portfolio]));
      expect(final.investments.find(({ id }) => id === holding.id)?.acquisition).toEqual(acquisition);
      expect(await cache.events.count()).toBe(0);
    } finally {
      await cache.delete();
      await source.destroy();
    }
  });
});
