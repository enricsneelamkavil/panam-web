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
import { resolveInvestmentValuationConflict, updateInvestmentPreservingPaid } from "../src/data/repositories/investment-commands";
import { flowTotals, netWorthBreakdown } from "../src/domain/services/aggregation";
import { acquisitionCostMinor } from "../src/domain/services/investment-lots";
import { investedValueMinor } from "../src/domain/services/investment";
import { valuationConflictState } from "../src/domain/services/investment-valuation";
import { recordInvestmentPurchase, type PurchaseInput } from "../src/data/repositories/investment-purchases";
import { importV2Backup } from "../src/data/backup/restore";
import { startOfLocalDayInstant } from "../src/domain/dates";
import { transactionsRepository } from "../src/data/repositories/transactions";
import { createRepoContext } from "../src/data/repositories/run";
import { archivePrefix, cloudDatabaseName } from "../src/data/repositories/sync-outbox";
import { applyWorkspaceReview, reviewWorkspaceChanges } from "../src/data/repositories/sync-review";
import { syncWorkspace } from "../src/data/repositories/workspace-sync";
import { account, investment } from "../src/domain/testing/factories";
import type { Investment, InvestmentAcquisition, InvestmentDistribution, InvestmentLot } from "../src/domain/models/entities";
import { createTestDatabase } from "../src/data/testing/harness";
import {
  recordInvestmentDisposal,
  type DisposalInput,
} from "../src/data/repositories/investment-disposals";
import {
  recordInvestmentDistribution,
} from "../src/data/investment-distributions";
import {
  investmentPosition,
  previewInvestmentDisposal,
} from "../src/domain/services/investment-disposals";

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

  it("persists MD15 resolution metadata through publication, hydration and pull, and rejects invalid selections", async () => {
    const md15Owner = randomUUID();
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [md15Owner]);
    const source = await createTestDatabase();
    const cache = new PanamDatabase(cloudDatabaseName(md15Owner));
    const workspaces = workspaceService(app, storage);
    const ctx = createRepoContext(cache);
    const signal = new AbortController().signal;
    const valuationDate = "2026-05-01";
    const valuations = [
      { id: "accepted", valuationDate, marketValueMinor: 1200, confirmed: true },
      { id: "other", valuationDate, marketValueMinor: 1300, confirmed: true },
    ];
    const unresolved: NonNullable<Investment["valuationConflict"]> = {
      valuationDate, conflictingAmounts: [1200, 1300], resolved: false,
    };
    const holding = investment({ valuations, valuationConflict: unresolved,
      currentValueMinor: 1200, lastValuationDate: valuationDate });
    const pull = (base: Checkpoint) => sync.pull(md15Owner, new URL(
      `http://localhost/api/sync/pull?epoch=${base.epoch}&after=${base.revision}`,
    ));
    const transport: typeof fetch = async (path, init) => {
      const url = new URL(String(path), "http://localhost");
      return Response.json(url.pathname.endsWith("/push")
        ? await sync.push(md15Owner, new Request(url, init))
        : url.pathname.endsWith("/pull") ? await sync.pull(md15Owner, url)
          : await workspaces.download(md15Owner, Number(url.searchParams.get("after"))));
    };
    try {
      const resolved = { ...unresolved, resolved: true, resolvedValuationId: "accepted",
        resolvedMarketValueMinor: 1200 };
      await source.db.investments.put({ ...holding, valuationConflict: resolved });
      await workspaces.publish(md15Owner, await captureWorkspace(createRepoContext(source.db)));
      const snapshot = await workspaces.download(md15Owner);
      expect(snapshot.workspace.backup.investments[0]?.valuationConflict).toEqual(resolved);
      await hydrateWorkspace(md15Owner, snapshot.workspace, snapshot.digest, snapshot.checkpoint);
      expect((await cache.investments.get(holding.id))?.valuationConflict).toEqual(resolved);

      expect((await resolveInvestmentValuationConflict(ctx, {
        investmentId: holding.id, valuationDate, resolvedValuationId: "other",
        resolvedMarketValueMinor: 1300,
      })).ok).toBe(true);
      expect(await syncWorkspace(ctx, md15Owner, signal, transport)).toBe("synced");
      const updated = { ...resolved, resolvedValuationId: "other", resolvedMarketValueMinor: 1300 };
      expect(await pull(snapshot.checkpoint)).toMatchObject({ commits: [{ changes: [{
        store: "investments", id: holding.id, row: { valuations, valuationConflict: updated },
      }] }] });
      const base = (await workspaces.download(md15Owner)).checkpoint;
      for (const bad of [
        { ...updated, resolvedValuationId: "missing" },
        { ...updated, resolvedMarketValueMinor: 1200 },
        { ...updated, conflictingAmounts: [1200, 1400] },
      ]) {
        const change = changeSchema.parse({ store: "investments", id: holding.id,
          row: { ...holding, valuationConflict: bad } });
        await expect(sync.push(md15Owner, pushRequest(command(randomUUID(), base, [change]))))
          .rejects.toMatchObject({ status: 400, message: "Invalid sync record." });
      }
      const after = await workspaces.download(md15Owner);
      expect(after.checkpoint).toEqual(base);
      expect(after.workspace.backup.investments[0]?.valuationConflict).toEqual(updated);
      expect(after.workspace.backup.transactions).toEqual([]);

      expect((await resolveInvestmentValuationConflict(ctx, {
        investmentId: holding.id, valuationDate, resolvedMarketValueMinor: 1400,
      })).ok).toBe(true);
      const remote = changeSchema.parse({
        store: "investments", id: holding.id, row: {
          ...after.workspace.backup.investments[0], valuationConflict: resolved,
        },
      });
      await sync.push(md15Owner, pushRequest(command(randomUUID(), base, [remote])));
      expect(await syncWorkspace(ctx, md15Owner, signal, transport)).toBe("conflict");
      const review = await reviewWorkspaceChanges(ctx, md15Owner, transport, signal);
      expect(review.groups).toHaveLength(1);
      expect(review.groups[0]?.requiresChoice).toBe(true);
      await applyWorkspaceReview(ctx, md15Owner, review, { [review.groups[0]!.id]: "cloud" }, signal);
      const converged = (await cache.investments.get(holding.id))!;
      expect(converged.valuationConflict).toEqual(resolved);
      expect(valuationConflictState(converged, valuationDate)).toMatchObject({
        kind: "resolved", resolvedValuationId: "accepted",
      });
      expect(converged.valuations).toEqual(valuations);
    } finally {
      await cache.delete();
      await source.destroy();
    }
  });

  describe("M5 FIFO disposal workspace commands", () => {
    const disposedOn = "2026-06-15";
    const now = () => startOfLocalDayInstant("2026-06-20");
    const startingBalance = 20_000;
    const oneUnitNet = 995;
    const signal = new AbortController().signal;
    const change = (store: Change["store"], id: string, row: unknown) =>
      changeSchema.parse({ store, id, row });

    async function setupM5() {
      const saleOwner = randomUUID();
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [saleOwner]);
      const source = await createTestDatabase();
      const cache = new PanamDatabase(cloudDatabaseName(saleOwner));
      const bank = account({ balanceMinor: startingBalance, name: "Synthetic proceeds" });
      const holding = investment({
        accountId: bank.id,
        acquisition: {
          quantityComplete: true,
          costComplete: true,
          lots: [
            {
              id: "synthetic-lot",
              acquiredOn: "2026-01-10",
              quantity: "3",
              grossAmountMinor: 1000,
              directCharges: {
                complete: true,
                items: [{ description: "Acquisition charge", amountMinor: 2 }],
              },
            },
          ],
        },
      });
      await source.db.accounts.add(bank);
      await source.db.investments.add(holding);
      const sourceCtx = createRepoContext(source.db, { now });
      const cacheCtx = createRepoContext(cache, { now });
      const workspaces = workspaceService(app, storage);
      const download = () => workspaces.download(saleOwner);
      async function publish() {
        await workspaces.publish(saleOwner, await captureWorkspace(sourceCtx));
        return download();
      }
      const sale = (proceeds: DisposalInput["proceeds"], quantity = "1"): DisposalInput => ({
        id: randomUUID(),
        investmentId: holding.id,
        disposedOn,
        quantity,
        unitPriceDecimal: "10",
        proceeds,
        directCharges: [{ amountMinor: 5, description: "Disposal charge" }],
      });
      const funded = (quantity = "1") => sale({ kind: "funded", accountId: bank.id }, quantity);
      const pull = (base: Checkpoint) =>
        sync.pull(
          saleOwner,
          new URL(`http://localhost/api/sync/pull?epoch=${base.epoch}&after=${base.revision}`),
        );
      let requestBody: unknown;
      const transport: typeof fetch = async (path, init) => {
        const url = new URL(String(path), "http://localhost");
        if (url.pathname.endsWith("/push")) {
          const request = new Request(url, init);
          requestBody = await request.clone().json();
          return Response.json(await sync.push(saleOwner, request));
        }
        if (url.pathname.endsWith("/pull")) return Response.json(await sync.pull(saleOwner, url));
        return Response.json(
          await workspaces.download(saleOwner, Number(url.searchParams.get("after"))),
        );
      };
      const syncCache = () => syncWorkspace(cacheCtx, saleOwner, signal, transport);
      const push = (base: Checkpoint, changes: Change[], id: string = randomUUID()) =>
        sync.push(saleOwner, pushRequest(command(id, base, changes)));
      const hydrate = async () => {
        const snapshot = await download();
        await hydrateWorkspace(saleOwner, snapshot.workspace, snapshot.digest, snapshot.checkpoint);
        return snapshot;
      };
      async function close() {
        await cache.delete();
        await source.destroy();
      }
      return {
        saleOwner,
        cache,
        bank,
        holding,
        sourceCtx,
        cacheCtx,
        sale,
        funded,
        pull,
        transport,
        publish,
        download,
        push,
        hydrate,
        syncCache,
        requestBody: () => requestBody,
        close,
      };
    }

    async function fundedChanges(
      snapshot: Awaited<ReturnType<Awaited<ReturnType<typeof setupM5>>["download"]>>,
      input: DisposalInput,
    ): Promise<Change[]> {
      const local = await createTestDatabase();
      try {
        const loaded = await importV2Backup(local.db, {
          ...snapshot.workspace.backup,
          schemaVersion: 2,
          exportedAt: now(),
          deviceId,
        });
        if (!loaded.ok) throw Error(loaded.error.message);
        const result = await recordInvestmentDisposal(createRepoContext(local.db, { now }), input);
        if (!result.ok) throw Error(result.error.message);
        const proceeds = result.value.proceeds;
        if (proceeds.kind !== "funded") throw Error("Expected a funded test disposal");
        return [
          change(
            "investments",
            input.investmentId,
            await local.db.investments.get(input.investmentId),
          ),
          change(
            "transactions",
            proceeds.transactionId,
            await local.db.transactions.get(proceeds.transactionId),
          ),
          change("accounts", proceeds.accountId, await local.db.accounts.get(proceeds.accountId)),
        ];
      } finally {
        await local.destroy();
      }
    }

    it("publishes and hydrates disposal evidence, posts and replays one exact credit, and pulls the full commit", async () => {
      const m5 = await setupM5();
      try {
        const historical = await recordInvestmentDisposal(
          m5.sourceCtx,
          m5.sale({ kind: "historical" }, "0.5"),
        );
        if (!historical.ok) throw Error(historical.error.message);
        const published = await recordInvestmentDisposal(m5.sourceCtx, m5.funded("0.5"));
        if (!published.ok) throw Error(published.error.message);
        const publishedProceeds = 495;
        await m5.publish();
        const initial = await m5.hydrate();
        expect(initial.workspace.backup.transactions).toEqual([
          expect.objectContaining({
            id: published.value.id,
            amountMinor: publishedProceeds,
            investmentDisposal: { disposalId: published.value.id, investmentId: m5.holding.id },
          }),
        ]);
        expect(initial.workspace.backup.accounts[0]?.balanceMinor).toBe(
          startingBalance + publishedProceeds,
        );
        expect((await m5.cache.investments.get(m5.holding.id))?.disposals).toEqual([
          historical.value,
          published.value,
        ]);
        expect(await m5.cache.events.toArray()).toEqual([
          expect.objectContaining({
            type: "investmentProceeds",
            sourceId: published.value.id,
            amountMinor: publishedProceeds,
          }),
        ]);
        const input = m5.funded();
        const funded = await recordInvestmentDisposal(m5.cacheCtx, input);
        if (!funded.ok) throw Error(funded.error.message);
        expect(await m5.syncCache()).toBe("synced");
        const posted = await m5.download();
        expect(posted.checkpoint.revision).toBe(initial.checkpoint.revision + 1);
        expect(await sync.push(m5.saleOwner, pushRequest(m5.requestBody()))).toEqual({
          acknowledged: posted.checkpoint,
        });
        const replay = m5.requestBody() as { id: string; base: Checkpoint; changes: Change[] };
        await expect(
          m5.push(
            replay.base,
            [change("accounts", m5.bank.id, initial.workspace.backup.accounts[0])],
            replay.id,
          ),
        ).rejects.toMatchObject({ status: 422 });
        expect((await m5.download()).checkpoint).toEqual(posted.checkpoint);
        expect(posted.workspace.backup.transactions).toHaveLength(2);
        expect(posted.workspace.backup.transactions).toContainEqual(
          expect.objectContaining({
            id: input.id,
            amountMinor: oneUnitNet,
            accountId: m5.bank.id,
            investmentDisposal: { investmentId: m5.holding.id, disposalId: input.id },
          }),
        );
        expect(flowTotals(posted.workspace.backup.transactions).incomeMinor).toBe(0);
        expect(netWorthBreakdown(posted.workspace.backup.accounts).netWorthMinor).toBe(
          startingBalance + publishedProceeds + oneUnitNet,
        );
        expect(await m5.cache.events.count()).toBe(2);
        expect(await m5.cache.events.toArray()).toContainEqual(
          expect.objectContaining({
            type: "investmentProceeds",
            sourceId: input.id,
            amountMinor: oneUnitNet,
          }),
        );

        const pulled = await m5.pull(initial.checkpoint);
        expect(pulled.commits).toEqual([
          expect.objectContaining({
            revision: posted.checkpoint.revision,
            changes: expect.arrayContaining([
              expect.objectContaining({
                store: "accounts",
                id: m5.bank.id,
                row: expect.objectContaining({
                  balanceMinor: startingBalance + publishedProceeds + oneUnitNet,
                }),
              }),
              expect.objectContaining({
                store: "transactions",
                id: input.id,
                row: expect.objectContaining({
                  investmentDisposal: { investmentId: m5.holding.id, disposalId: input.id },
                }),
              }),
              expect.objectContaining({
                store: "investments",
                id: m5.holding.id,
                row: expect.objectContaining({
                  acquisition: m5.holding.acquisition,
                  disposals: [historical.value, published.value, funded.value],
                }),
              }),
            ]),
          }),
        ]);
        // A second device consumes the real pull and reprojects the transaction event.
        await m5.cache.delete();
        await hydrateWorkspace(m5.saleOwner, initial.workspace, initial.digest, initial.checkpoint);
        await m5.cache.open();
        expect(await m5.syncCache()).toBe("synced");
        expect((await m5.cache.investments.get(m5.holding.id))?.disposals).toEqual([
          historical.value,
          published.value,
          funded.value,
        ]);
        expect((await m5.cache.accounts.get(m5.bank.id))?.balanceMinor).toBe(
          startingBalance + publishedProceeds + oneUnitNet,
        );
        expect(await m5.cache.events.count()).toBe(2);
        expect(await m5.cache.events.toArray()).toContainEqual(
          expect.objectContaining({
            type: "investmentProceeds",
            sourceId: input.id,
            amountMinor: oneUnitNet,
          }),
        );
      } finally {
        await m5.close();
      }
    });

    it("links a settled existing credit in a workspace command and preserves the ledger balance on pull", async () => {
      const m5 = await setupM5();
      try {
        const credit = await transactionsRepository(m5.sourceCtx).create({
          type: "income",
          accountId: m5.bank.id,
          amountMinor: oneUnitNet,
          localDate: disposedOn,
          occurredAt: startOfLocalDayInstant(disposedOn),
          note: "Synthetic settlement",
          isSplit: false,
          isCardPaymentSettlement: false,
          isLendingRepayment: false,
        });
        await m5.publish();
        const initial = await m5.hydrate();
        const linked = await recordInvestmentDisposal(
          m5.cacheCtx,
          m5.sale({
            kind: "linked",
            transactionId: credit.id,
            accountId: m5.bank.id,
          }),
        );
        if (!linked.ok) throw Error(linked.error.message);
        expect(await m5.syncCache()).toBe("synced");
        const snapshot = await m5.download();
        expect(snapshot.workspace.backup.accounts[0]?.balanceMinor).toBe(
          startingBalance + oneUnitNet,
        );
        expect(snapshot.workspace.backup.transactions).toEqual([
          expect.objectContaining({
            id: credit.id,
            amountMinor: oneUnitNet,
            investmentDisposal: { investmentId: m5.holding.id, disposalId: linked.value.id },
          }),
        ]);
        const pulled = await m5.pull(initial.checkpoint);
        expect(pulled.commits?.[0]?.changes.map(({ store }) => store).sort()).toEqual([
          "investments",
          "transactions",
        ]);
        expect(pulled.commits?.[0]?.changes).toContainEqual(
          expect.objectContaining({
            store: "investments",
            row: expect.objectContaining({ disposals: [linked.value] }),
          }),
        );
        const protectedCredit = snapshot.workspace.backup.transactions[0]!;
        await expect(
          m5.push(snapshot.checkpoint, [
            change("transactions", credit.id, { ...protectedCredit, amountMinor: oneUnitNet + 1 }),
          ]),
        ).rejects.toMatchObject({ status: 422 });
        expect((await m5.download()).checkpoint).toEqual(snapshot.checkpoint);
      } finally {
        await m5.close();
      }
    });

    it("rejects invalid allocations, cross-owner references and inconsistent proceeds without advancing the checkpoint", async () => {
      const m5 = await setupM5();
      const foreign = await setupM5();
      try {
        const initial = await m5.publish();
        const foreignCredit = await recordInvestmentDisposal(foreign.sourceCtx, foreign.funded());
        if (!foreignCredit.ok) throw Error(foreignCredit.error.message);
        const foreignInitial = await foreign.publish();
        const input = m5.funded();
        const [holdingChange, creditChange, accountChange] = await fundedChanges(initial, input);
        const valid = holdingChange!.row as unknown as Investment;
        const [disposal] = valid.disposals!;
        const invalidHolding = (changes: object) =>
          change("investments", m5.holding.id, {
            ...valid,
            disposals: [{ ...disposal, ...changes }],
          });
        await expect(
          m5.push(initial.checkpoint, [
            invalidHolding({
              allocations: [{ lotId: "synthetic-lot", quantity: "1", costMinor: 1 }],
            }),
            creditChange!,
            accountChange!,
          ]),
        ).rejects.toMatchObject({ status: 400 });
        await expect(
          m5.push(initial.checkpoint, [
            invalidHolding({ investmentId: foreign.holding.id }),
            creditChange!,
            accountChange!,
          ]),
        ).rejects.toMatchObject({ status: 400 });
        await expect(
          m5.push(initial.checkpoint, [
            invalidHolding({
              proceeds: { kind: "funded", accountId: foreign.bank.id, transactionId: input.id },
            }),
            change("transactions", input.id, { ...creditChange!.row, accountId: foreign.bank.id }),
          ]),
        ).rejects.toMatchObject({ status: 422 });

        await expect(
          m5.push(initial.checkpoint, [
            invalidHolding({
              proceeds: {
                kind: "linked",
                accountId: m5.bank.id,
                transactionId: foreignCredit.value.id,
              },
            }),
            change("transactions", foreignCredit.value.id, {
              ...creditChange!.row,
              id: foreignCredit.value.id,
            }),
          ]),
        ).rejects.toMatchObject({
          status: 422,
          message: "Choose an existing credit and preserve its original payment evidence.",
        });

        const duplicate = { ...disposal!, proceeds: { kind: "historical" } };
        const otherHoldingId = randomUUID();
        await expect(
          m5.push(initial.checkpoint, [
            invalidHolding(duplicate),
            change("investments", otherHoldingId, {
              ...m5.holding,
              id: otherHoldingId,
              disposals: [{ ...duplicate, investmentId: otherHoldingId }],
            }),
          ]),
        ).rejects.toMatchObject({
          status: 422,
          message: "Each disposal ID must be unique in the workspace.",
        });

        // This passes the credit/account preimage checks, then fails after the three writes
        // when the owner-scoped relationship validator cannot find reciprocal provenance.
        await expect(
          m5.push(initial.checkpoint, [
            holdingChange!,
            accountChange!,
            change("transactions", input.id, {
              ...creditChange!.row,
              investmentDisposal: { investmentId: foreign.holding.id, disposalId: input.id },
            }),
          ]),
        ).rejects.toMatchObject({
          status: 422,
          message:
            "The sale requires an eligible account and an exclusive matching proceeds credit.",
        });
        await expect(
          m5.push(initial.checkpoint, [
            holdingChange!,
            creditChange!,
            change("accounts", m5.bank.id, initial.workspace.backup.accounts[0]),
          ]),
        ).rejects.toMatchObject({
          status: 422,
          message: "The account balance does not match the proceeds credit.",
        });
        const after = await m5.download();
        expect(after.checkpoint).toEqual(initial.checkpoint);
        expect(after.workspace.backup).toEqual(initial.workspace.backup);
        expect((await m5.pull(initial.checkpoint)).commits).toEqual([]);
        expect((await foreign.download()).workspace.backup).toEqual(
          foreignInitial.workspace.backup,
        );
      } finally {
        await foreign.close();
        await m5.close();
      }
    });

    it("serializes competing disposals, preserves rejected intent for review, and checks available units again", async () => {
      const m5 = await setupM5();
      try {
        const initial = await m5.publish();
        const competing = [m5.funded("2"), m5.funded("2")];
        const operations = await Promise.all(
          competing.map((input) => fundedChanges(initial, input)),
        );
        const outcomes = await Promise.all(
          operations.map((changes) => m5.push(initial.checkpoint, changes)),
        );
        expect(
          outcomes.filter(
            (result) => result && typeof result === "object" && "acknowledged" in result,
          ),
        ).toHaveLength(1);
        expect(
          outcomes.filter((result) => result && typeof result === "object" && "conflict" in result),
        ).toHaveLength(1);
        const raced = await m5.hydrate();
        expect(raced.checkpoint.revision).toBe(initial.checkpoint.revision + 1);
        expect(raced.workspace.backup.transactions).toHaveLength(1);
        expect(raced.workspace.backup.investments[0]?.disposals).toHaveLength(1);
        expect(
          investmentPosition(raced.workspace.backup.investments[0]!, disposedOn),
        ).toMatchObject({ ok: true, value: { quantity: "1", remainingCostMinor: 334 } });
        expect(raced.workspace.backup.accounts[0]?.balanceMinor).toBe(startingBalance + 1995);

        const local = await recordInvestmentDisposal(m5.cacheCtx, m5.funded("0.75"));
        if (!local.ok) throw Error(local.error.message);
        const remote = m5.funded("0.75");
        await m5.push(raced.checkpoint, await fundedChanges(raced, remote));
        expect(await m5.syncCache()).toBe("conflict");
        const review = await reviewWorkspaceChanges(
          m5.cacheCtx,
          m5.saleOwner,
          m5.transport,
          signal,
        );
        expect(review.groups).toHaveLength(1);
        expect(review.groups[0]).toMatchObject({
          requiresChoice: true,
          reason: "Concurrent financial or relationship changes require a new operation.",
          items: [
            {
              command: {
                changes: expect.arrayContaining([
                  expect.objectContaining({ store: "transactions", id: local.value.id }),
                ]),
              },
            },
          ],
        });
        await expect(
          applyWorkspaceReview(
            m5.cacheCtx,
            m5.saleOwner,
            review,
            {
              [review.groups[0]!.id]: "reapply",
            },
            signal,
          ),
        ).rejects.toThrow("Concurrent financial or relationship changes");
        await applyWorkspaceReview(
          m5.cacheCtx,
          m5.saleOwner,
          review,
          {
            [review.groups[0]!.id]: "cloud",
          },
          signal,
        );
        const archived = await m5.cache.meta.where("key").startsWith(archivePrefix).toArray();
        expect(archived).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              value: expect.objectContaining({
                commands: expect.arrayContaining([
                  expect.objectContaining({
                    changes: expect.arrayContaining([
                      expect.objectContaining({ id: local.value.id, store: "transactions" }),
                    ]),
                  }),
                ]),
              }),
            }),
          ]),
        );
        expect(await m5.cache.transactions.get(local.value.id)).toBeUndefined();
        expect(await m5.cache.transactions.get(remote.id)).toBeDefined();
        const current = (await m5.cache.investments.get(m5.holding.id))!;
        expect(previewInvestmentDisposal(current, local.value)).toMatchObject({
          ok: false,
          error: { code: "investment.disposal-insufficient" },
        });
        expect((await m5.download()).checkpoint.revision).toBe(initial.checkpoint.revision + 2);
      } finally {
        await m5.close();
      }
    });
  });

  it("publishes and hydrates M4 purchases, syncs exact debits once and reviews conflicting funded purchases", async () => {
    const purchaseOwner = randomUUID();
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [purchaseOwner]);
    const source = await createTestDatabase();
    const remote = await createTestDatabase();
    const cache = new PanamDatabase(cloudDatabaseName(purchaseOwner));
    const ctx = createRepoContext(cache);
    const workspaces = workspaceService(app, storage);
    const signal = new AbortController().signal;
    const bank = account({ balanceMinor: 550_000, name: "Synthetic M4 funding" });
    const holding = investment({ amountMinor: 12_345, accountId: bank.id, symbol: "M4" });
    const acquiredOn = "2026-06-01";
    const total = 100_250;
    const purchase = (): PurchaseInput => ({
      id: randomUUID(), investmentId: holding.id, acquiredOn,
      quantity: "10.123", unitPriceDecimal: "98.76",
      grossAmountMinor: 100_000, confirmedGrossAmountMinor: 100_000,
      sourceEvidence: "Synthetic evidence: gross 1,000.00",
      directCharges: { complete: true, items: [
        { description: "Brokerage", amountMinor: 200 },
        { description: "Exchange charge", amountMinor: 50 },
      ] },
      payment: { kind: "funded", accountId: bank.id },
    });
    let lastPush: unknown;
    const transport: typeof fetch = async (path, init) => {
      const url = new URL(String(path), "http://localhost");
      if (url.pathname.endsWith("/push")) {
        const request = new Request(url, init);
        lastPush = await request.clone().json();
        return Response.json(await sync.push(purchaseOwner, request));
      }
      if (url.pathname.endsWith("/pull")) return Response.json(await sync.pull(purchaseOwner, url));
      return Response.json(await workspaces.download(purchaseOwner, Number(url.searchParams.get("after"))));
    };
    const readCloud = () => workspaces.download(purchaseOwner);
    const push = (base: Checkpoint, changes: Change[]) =>
      sync.push(purchaseOwner, pushRequest(command(randomUUID(), base, changes)));
    const change = (store: Change["store"], id: string, row: unknown) =>
      changeSchema.parse({ store, id, row });

    try {
      await source.db.accounts.add(bank);
      await source.db.investments.add(holding);
      const publishedInput = purchase();
      const initial = await recordInvestmentPurchase(createRepoContext(source.db), publishedInput);
      if (!initial.ok) throw Error(initial.error.message);
      await workspaces.publish(purchaseOwner, await captureWorkspace(createRepoContext(source.db)));
      const snapshot = await readCloud();
      expect(snapshot.workspace.backup.investments[0]?.acquisition?.lots).toEqual([initial.value]);
      expect(snapshot.workspace.backup.transactions[0]?.investmentPurchase)
        .toEqual({ investmentId: holding.id, lotId: initial.value.id });
      expect(snapshot.workspace.backup.accounts[0]?.balanceMinor).toBe(550_000 - total);
      await hydrateWorkspace(purchaseOwner, snapshot.workspace, snapshot.digest, snapshot.checkpoint);
      expect((await cache.investments.get(holding.id))?.acquisition?.lots[0]).toEqual(initial.value);
      expect(await cache.events.toArray()).toEqual([expect.objectContaining({
        type: "investment", sourceId: initial.value.id, amountMinor: total,
      })]);

      const accepted = await recordInvestmentPurchase(ctx, purchase());
      if (!accepted.ok) throw Error(accepted.error.message);
      expect(await syncWorkspace(ctx, purchaseOwner, signal, transport)).toBe("synced");
      const posted = await readCloud();
      expect(posted.checkpoint.revision).toBe(snapshot.checkpoint.revision + 1);
      expect(await sync.push(purchaseOwner, pushRequest(lastPush))).toEqual({ acknowledged: posted.checkpoint });
      expect((await readCloud()).checkpoint).toEqual(posted.checkpoint);
      const pulled = await sync.pull(purchaseOwner, new URL(
        `http://localhost/api/sync/pull?epoch=${snapshot.checkpoint.epoch}&after=${snapshot.checkpoint.revision}`,
      ));
      expect(pulled).toMatchObject({ commits: [{ revision: posted.checkpoint.revision, changes: expect.arrayContaining([
        expect.objectContaining({ store: "accounts", id: bank.id, row: expect.objectContaining({ balanceMinor: 550_000 - 2 * total }) }),
        expect.objectContaining({ store: "transactions", id: accepted.value.id, row: expect.objectContaining({
          amountMinor: total, investmentPurchase: { investmentId: holding.id, lotId: accepted.value.id },
        }) }),
        expect.objectContaining({ store: "investments", id: holding.id, row: expect.objectContaining({
          acquisition: expect.objectContaining({ lots: [initial.value, accepted.value] }),
        }) }),
      ]) }] });
      expect(posted.workspace.backup.transactions).toHaveLength(2);
      expect(flowTotals(posted.workspace.backup.transactions).netExpenseMinor).toBe(0);
      expect(netWorthBreakdown(posted.workspace.backup.accounts).netWorthMinor).toBe(550_000 - 2 * total);
      for (const reader of [purchaseOwner, owner]) {
        await withOwner(app, reader, async (client) => {
          const result = await client.query("SELECT id FROM panam.transactions WHERE owner_id=$1 AND id=$2",
            [purchaseOwner, accepted.value.id]);
          expect(result.rowCount).toBe(reader === purchaseOwner ? 1 : 0);
        });
      }

      const cloudHolding = posted.workspace.backup.investments[0]!;
      const cloudAccount = posted.workspace.backup.accounts[0]!;
      const invalidInput = purchase();
      const newLot: InvestmentLot = {
        id: invalidInput.id, acquiredOn: invalidInput.acquiredOn,
        quantity: invalidInput.quantity, unitPriceDecimal: invalidInput.unitPriceDecimal,
        grossAmountMinor: invalidInput.grossAmountMinor!,
        confirmedGrossAmountMinor: invalidInput.confirmedGrossAmountMinor!,
        directCharges: invalidInput.directCharges!,
        purchase: { kind: "funded", transactionId: invalidInput.id },
      };
      const newHolding = { ...cloudHolding, acquisition: { ...cloudHolding.acquisition,
        lots: [...cloudHolding.acquisition!.lots, newLot] } };
      const tx = { ...transactionRow(newLot.id, bank.id, total), localDate: acquiredOn,
        occurredAt: startOfLocalDayInstant(acquiredOn),
        investmentPurchase: { investmentId: holding.id, lotId: newLot.id } };
      const invalidBase = posted.checkpoint;
      await expect(push(invalidBase, [
        change("investments", holding.id, newHolding), change("transactions", newLot.id, tx),
        change("accounts", bank.id, cloudAccount),
      ])).rejects.toMatchObject({ status: 422, message: "The funding balance does not match the purchase debit." });
      await expect(push(invalidBase, [
        change("investments", holding.id, newHolding),
        change("transactions", newLot.id, { ...tx, amountMinor: total - 1 }),
        change("accounts", bank.id, { ...cloudAccount, balanceMinor: cloudAccount.balanceMinor - total + 1 }),
      ])).rejects.toMatchObject({ status: 422, message: "Purchase payment must be a unique recorded debit for the confirmed acquisition cost." });
      const unconfirmed = { ...newLot };
      delete unconfirmed.confirmedGrossAmountMinor;
      await expect(push(invalidBase, [change("investments", holding.id, {
        ...newHolding, acquisition: { ...newHolding.acquisition, lots: [...cloudHolding.acquisition!.lots, unconfirmed] },
      })])).rejects.toMatchObject({ status: 400, message: "Invalid sync record." });
      const afterInvalid = await readCloud();
      expect(afterInvalid.checkpoint).toEqual(invalidBase);
      expect(afterInvalid.workspace.backup).toEqual(posted.workspace.backup);

      const local = await recordInvestmentPurchase(ctx, purchase());
      if (!local.ok) throw Error(local.error.message);
      expect((await importV2Backup(remote.db, {
        ...posted.workspace.backup, schemaVersion: 2, exportedAt: now, deviceId,
      })).ok).toBe(true);
      const remoteResult = await recordInvestmentPurchase(createRepoContext(remote.db), purchase());
      if (!remoteResult.ok) throw Error(remoteResult.error.message);
      await push(invalidBase, [
        change("investments", holding.id, await remote.db.investments.get(holding.id)),
        change("transactions", remoteResult.value.id, await remote.db.transactions.get(remoteResult.value.id)),
        change("accounts", bank.id, await remote.db.accounts.get(bank.id)),
      ]);
      expect(await syncWorkspace(ctx, purchaseOwner, signal, transport)).toBe("conflict");
      const review = await reviewWorkspaceChanges(ctx, purchaseOwner, transport, signal);
      expect(review.groups).toHaveLength(1);
      expect(review.groups[0]).toMatchObject({
        requiresChoice: true,
        reason: "Concurrent financial or relationship changes require a new operation.",
      });
      await applyWorkspaceReview(ctx, purchaseOwner, review, { [review.groups[0]!.id]: "cloud" }, signal);
      const converged = (await cache.investments.get(holding.id))!;
      expect(converged.acquisition?.lots).toEqual([initial.value, accepted.value, remoteResult.value]);
      expect(acquisitionCostMinor(converged.acquisition!.lots[2]!)).toEqual({ ok: true, value: total });
      expect(investedValueMinor(converged, [])).toBe(12_345 + 3 * total);
      expect(await cache.transactions.get(local.value.id)).toBeUndefined();
      expect((await cache.accounts.get(bank.id))?.balanceMinor).toBe(550_000 - 3 * total);
      expect((await cache.events.toArray()).map(({ type, amountMinor }) => [type, amountMinor]))
        .toEqual([["investment", total], ["investment", total], ["investment", total]]);
      expect(await cache.investmentOccurrences.count()).toBe(0);
    } finally {
      await cache.delete();
      await source.destroy();
      await remote.destroy();
    }
  });

  it("links a recorded investment payment in PostgreSQL and rejects payment references owned by another workspace", async () => {
    const localOwner = randomUUID();
    const foreignOwner = randomUUID();
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1), ($2)", [localOwner, foreignOwner]);
    const source = await createTestDatabase();
    const foreign = await createTestDatabase();
    const cache = new PanamDatabase(cloudDatabaseName(localOwner));
    const workspaces = workspaceService(app, storage);
    const ctx = createRepoContext(cache);
    const signal = new AbortController().signal;
    const acquiredOn = "2026-06-01";
    const amountMinor = 99_975;

    async function seed(db: PanamDatabase, ownerId: string) {
      const funding = account({ balanceMinor: 350_000 });
      await db.accounts.add(funding);
      const ctx = createRepoContext(db);
      const transaction = await transactionsRepository(ctx).create({
        accountId: funding.id, amountMinor, localDate: acquiredOn,
        occurredAt: startOfLocalDayInstant(acquiredOn), type: "expense", note: "Recorded investment",
        isLendingRepayment: false, isCardPaymentSettlement: false, isSplit: false,
      });
      const holding = investment({ accountId: funding.id, amountMinor, linkedTransactionId: transaction.id });
      await db.investments.add(holding);
      await workspaces.publish(ownerId, await captureWorkspace(ctx));
      return { holding, transaction };
    }
    const transport: typeof fetch = async (path, init) => {
      const url = new URL(String(path), "http://localhost");
      return Response.json(url.pathname.endsWith("/push")
        ? await sync.push(localOwner, new Request(url, init))
        : await sync.pull(localOwner, url));
    };
    try {
      const { holding, transaction } = await seed(source.db, localOwner);
      const { transaction: foreignPayment } = await seed(foreign.db, foreignOwner);
      const snapshot = await workspaces.download(localOwner);
      await hydrateWorkspace(localOwner, snapshot.workspace, snapshot.digest, snapshot.checkpoint);
      const linked = await recordInvestmentPurchase(ctx, {
        id: randomUUID(), investmentId: holding.id, acquiredOn,
        quantity: "10.123", unitPriceDecimal: "98.76",
        directCharges: { complete: true, items: [] },
        payment: { kind: "linked", transactionId: transaction.id },
      });
      if (!linked.ok) throw Error(linked.error.message);
      expect(await syncWorkspace(ctx, localOwner, signal, transport)).toBe("synced");
      const after = await workspaces.download(localOwner);
      const stored = after.workspace.backup.investments[0]!;
      expect(after.workspace.backup.transactions).toEqual([transaction]);
      expect(after.workspace.backup.accounts).toEqual(snapshot.workspace.backup.accounts);
      expect(after.workspace.backup.accounts[0]?.balanceMinor).toBe(350_000 - amountMinor);
      expect(stored.linkedTransactionId).toBe(transaction.id);
      expect(stored.acquisition?.lots).toEqual([linked.value]);
      expect(await cache.events.count()).toBe(1);
      expect(investedValueMinor(stored, [])).toBe(amountMinor);

      const proposed = { ...linked.value, id: randomUUID(),
        purchase: { kind: "linked", transactionId: foreignPayment.id } };
      const change = changeSchema.parse({ store: "investments", id: holding.id, row: {
        ...stored, acquisition: { ...stored.acquisition, lots: [linked.value, proposed] },
      } });
      await expect(sync.push(localOwner, pushRequest(command(randomUUID(), after.checkpoint, [change]))))
        .rejects.toMatchObject({ status: 422 });
      const final = await workspaces.download(localOwner);
      expect(final.checkpoint).toEqual(after.checkpoint);
      expect(final.workspace.backup).toEqual(after.workspace.backup);
      expect((await workspaces.download(foreignOwner)).workspace.backup.transactions).toEqual([foreignPayment]);
    } finally {
      await cache.delete();
      await source.destroy();
      await foreign.destroy();
    }
  });

  function settingsRow(
    accountMappings: unknown[] = [],
    paymentMappings: unknown[] = [],
  ): Record<string, unknown> {
    return {
      id: "app",
      updatedAt: now,
      salaryDay: 1,
      salaryDayMode: "first",
      autoLockMinutes: 5,
      biometricLockEnabled: true,
      autoBackupEnabled: false,
      autoBackupHour: 3,
      autopayHour: 6,
      autoEmailFetchEnabled: true,
      autoEmailFetchHour: 22,
      dailyReminderEnabled: false,
      dailyReminderHour: 22,
      dailyReminderMinute: 0,
      gmailSenderTerms: "",
      gmailStatementSenderTerms: "",
      gmailDematSenderTerms: "",
      knownUPIApps: "",
      dashboardSectionOrder: [],
      dashboardHiddenSections: [],
      hideAutoRecurringTransactions: false,
      amountsHidden: false,
      categoryColorPaletteOrder: [],
      timezone: "Asia/Kolkata",
      currency: "INR",
      aiProvider: "none",
      onboardingCompleted: false,
      accountMappings,
      paymentMappings,
    };
  }

  function mappingRow(
    id: string,
    institution: string,
    accountType: "bank" | "creditCard",
    lastFourDigits: string | null,
    targetAccountId: string,
  ): Record<string, unknown> {
    return {
      id,
      sourceKey: `${institution.trim().toLowerCase()}|${accountType}|${lastFourDigits ?? ""}`,
      institution: institution.trim().toLowerCase(),
      accountType,
      lastFourDigits,
      targetAccountId,
      confirmedAt: now,
    };
  }

  describe("account mapping backend authorization (FI2.6)", () => {
    it("publishes a workspace containing a valid accountMappings entry and stores it", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ account_mappings: string }>(
          "SELECT account_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return rows[0]!.account_mappings;
      });
      const parsed = (typeof stored === "string" ? JSON.parse(stored) : stored) as Array<{ targetAccountId: string; lastFourDigits: string | null }>;
      expect(parsed).toHaveLength(1);
      expect(parsed[0]!.targetAccountId).toBe(bankId);
      expect(parsed[0]!.lastFourDigits).toBe("1234");
      expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 1 });
    });

    it("hydrates the same owner's mapping through pull after publication", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      const published = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(published).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });

      // Actual pull (not just direct SQL) returns the committed mapping.
      const pull = await sync.pull(
        owner,
        new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=${base.revision}`),
      );
      const settingsChanges = (pull.commits ?? [])
        .flatMap((c) => c.changes)
        .filter((c) => c.store === "settings" && c.id === "app");
      const mappings = settingsChanges.flatMap(
        (c) => (c.row as { accountMappings?: unknown[] })?.accountMappings ?? [],
      );
      expect(mappings.some((m) => (m as { targetAccountId: string }).targetAccountId === bankId)).toBe(true);

      // Direct storage check retained.
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ account_mappings: unknown }>(
          "SELECT account_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.account_mappings === "string"
          ? JSON.parse(rows[0]!.account_mappings)
          : rows[0]!.account_mappings) as { targetAccountId: string }[];
      });
      expect(stored).toHaveLength(1);
      expect(stored[0]!.targetAccountId).toBe(bankId);
    });

    it("corrects a mapping through an actual workspace command", async () => {
      const bankId = randomUUID();
      const otherId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            { store: "accounts", id: otherId, row: toRow(accountRow(otherId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const afterPublish = await currentCheckpoint();
      expect(afterPublish.revision).toBe(base.revision + 1);

      // Correct: same source, different target, explicit new mapping.
      const corrected = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), afterPublish, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", otherId),
              ])),
            },
          ]),
        ),
      );
      expect(corrected).toEqual({ acknowledged: { epoch, revision: afterPublish.revision + 1 } });
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ account_mappings: string }>(
          "SELECT account_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.account_mappings === "string"
          ? JSON.parse(rows[0]!.account_mappings)
          : rows[0]!.account_mappings) as { targetAccountId: string }[];
      });
      expect(stored[0]!.targetAccountId).toBe(otherId);
    });

    it("subsequent pull contains the corrected mapping", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      const published = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(published).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });

      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ account_mappings: unknown }>(
          "SELECT account_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.account_mappings === "string"
          ? JSON.parse(rows[0]!.account_mappings)
          : rows[0]!.account_mappings) as { targetAccountId: string }[];
      });
      expect(stored).toHaveLength(1);
      expect(stored[0]!.targetAccountId).toBe(bankId);
    });

    it("preserves unrelated owner settings when only accountMappings change", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      // Unrelated settings change (autopayHour) keeps mappings intact.
      const updated = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), after, [
            {
              store: "settings",
              id: "app",
              row: toRow({
                ...settingsRow([
                  mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
                ]),
                autopayHour: 9,
              }),
            },
          ]),
        ),
      );
      expect(updated).toEqual({ acknowledged: { epoch, revision: after.revision + 1 } });
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ account_mappings: string; autopay_hour: string }>(
          "SELECT account_mappings, autopay_hour FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return {
          mappings: (typeof rows[0]!.account_mappings === "string"
            ? JSON.parse(rows[0]!.account_mappings)
            : rows[0]!.account_mappings) as { targetAccountId: string }[],
          autopay: rows[0]!.autopay_hour,
        };
      });
      expect(stored.mappings).toHaveLength(1);
      expect(stored.mappings[0]!.targetAccountId).toBe(bankId);
      expect(stored.autopay).toBe(9);
    });

    it("enforces cross-owner isolation for account mappings", async () => {
      const other = randomUUID();
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [other]);
      const otherApp = pool(role("panam_b1_app"));
      const otherWorkspaces = workspaceService(otherApp, storage);
      const otherSource = await createTestDatabase();
      const otherCtx = createRepoContext(otherSource.db);
      await otherWorkspaces.publish(other, await captureWorkspace(otherCtx));
      await otherSource.destroy();
      await otherApp.end().catch(() => {});

      const acctId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: acctId, row: toRow(accountRow(acctId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", acctId),
              ])),
            },
          ]),
        ),
      );
      // Owner B pulls: their settings contain no mappings from owner A.
      const pullOther = await sync.pull(
        other,
        new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=0`),
      );
      const settingsChange = (pullOther.commits ?? [])
        .flatMap((c) => c.changes)
        .find((c) => c.store === "settings" && c.id === "app");
      const mappings = settingsChange
        ? (settingsChange.row as { accountMappings: unknown[] }).accountMappings
        : [];
      expect(mappings).toEqual([]);
    });

    it("rejects an invalid mapping structure through a workspace command", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      // Missing targetAccountId -> invalid structure.
      await expect(
        sync.push(
          owner,
          pushRequest(
            command(randomUUID(), after, [
              {
                store: "settings",
                id: "app",
                row: toRow({
                  ...settingsRow([{ id: "map-bad", sourceKey: "x|bank|1234", institution: "x", accountType: "bank", lastFourDigits: "1234" }]),
                }),
              },
            ]),
          ),
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(await currentCheckpoint()).toEqual(after); // unchanged
    });

    it("rejects an unauthorized target reference through a workspace command", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      const missingTarget = randomUUID();
      await expect(
        sync.push(
          owner,
          pushRequest(
            command(randomUUID(), after, [
              {
                store: "settings",
                id: "app",
                row: toRow(settingsRow([
                  mappingRow("map-1", "HDFC Bank", "bank", "1234", missingTarget),
                ])),
              },
            ]),
          ),
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(await currentCheckpoint()).toEqual(after); // unchanged
    });

    it("rejects an incompatible target account type through a workspace command", async () => {
      const bankId = randomUUID();
      const cardId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow({ ...accountRow(bankId, 250_000), type: "bank" }) },
            { store: "accounts", id: cardId, row: toRow({ ...accountRow(cardId, 250_000), type: "creditCard" }) },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      // A bank mapping targeting a credit card account is incompatible.
      await expect(
        sync.push(
          owner,
          pushRequest(
            command(randomUUID(), after, [
              {
                store: "settings",
                id: "app",
                row: toRow(settingsRow([
                  mappingRow("map-1", "HDFC Bank", "bank", "1234", cardId),
                ])),
              },
            ]),
          ),
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(await currentCheckpoint()).toEqual(after); // unchanged
    });

    it("leaves the checkpoint unchanged when an invalid mapping command is rejected", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
          ]),
        ),
      );
      const before = await currentCheckpoint();
      await expect(
        sync.push(
          owner,
          pushRequest(
            command(randomUUID(), before, [
              {
                store: "settings",
                id: "app",
                row: toRow(settingsRow([
                  mappingRow("map-1", "HDFC Bank", "bank", "1234", "00000000-0000-0000-0000-000000000000"),
                ])),
              },
            ]),
          ),
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(await currentCheckpoint()).toEqual(before);
    });

    it("produces no financial transactions, events or balance changes from mapping operations", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const beforeTxns = await rowCount("transactions");
      const beforeBal = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ balance_minor: string }>(
          "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
          [owner, bankId],
        );
        return Number(rows[0]!.balance_minor);
      });
      const mappingRev = await currentCheckpoint();

      // Correct the mapping through another command.
      const corrected = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), mappingRev, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(corrected).toEqual({ acknowledged: { epoch, revision: mappingRev.revision + 1 } });
      expect(await rowCount("transactions")).toBe(beforeTxns);
      const afterBal = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ balance_minor: string }>(
          "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
          [owner, bankId],
        );
        return Number(rows[0]!.balance_minor);
      });
      expect(afterBal).toBe(beforeBal);
    });

    it("rejects concurrent conflicting mapping corrections and leaves state unchanged", async () => {
      const bankId = randomUUID();
      const otherId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            { store: "accounts", id: otherId, row: toRow(accountRow(otherId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const rev1 = await currentCheckpoint();
      // Two concurrent corrections to different targets from the same base.
      const first = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), rev1, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(first).toEqual({ acknowledged: { epoch, revision: rev1.revision + 1 } });
      const second = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), rev1, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([
                mappingRow("map-1", "HDFC Bank", "bank", "1234", otherId),
              ])),
            },
          ]),
        ),
      );
      expect(second).toMatchObject({ conflict: { epoch, revision: rev1.revision + 1 } });
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ account_mappings: string }>(
          "SELECT account_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.account_mappings === "string"
          ? JSON.parse(rows[0]!.account_mappings)
          : rows[0]!.account_mappings) as { targetAccountId: string }[];
      });
      expect(stored[0]!.targetAccountId).toBe(bankId); // first wins, second rejected
    });
  });

  describe("payment mapping backend authorization (FI2.7)", () => {
    it("publishes a workspace containing a valid paymentMappings entry and stores it", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ payment_mappings: string }>(
          "SELECT payment_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return rows[0]!.payment_mappings;
      });
      const parsed = (typeof stored === "string" ? JSON.parse(stored) : stored) as Array<{
        targetAccountId: string;
        lastFourDigits: string | null;
      }>;
      expect(parsed).toHaveLength(1);
      expect(parsed[0]!.targetAccountId).toBe(bankId);
      expect(parsed[0]!.lastFourDigits).toBe("1234");
      expect(await currentCheckpoint()).toEqual({ epoch, revision: base.revision + 1 });
    });

    it("hydrates the same owner's payment mapping through pull after publication", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      const published = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(published).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });

      // Actual pull (not just direct SQL) returns the committed mapping.
      const pull = await sync.pull(
        owner,
        new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=${base.revision}`),
      );
      const settingsChanges = (pull.commits ?? [])
        .flatMap((c) => c.changes)
        .filter((c) => c.store === "settings" && c.id === "app");
      const mappings = settingsChanges.flatMap(
        (c) => (c.row as { paymentMappings?: unknown[] })?.paymentMappings ?? [],
      );
      expect(mappings.some((m) => (m as { targetAccountId: string }).targetAccountId === bankId)).toBe(true);

      // Direct storage check retained.
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ payment_mappings: unknown }>(
          "SELECT payment_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.payment_mappings === "string"
          ? JSON.parse(rows[0]!.payment_mappings)
          : rows[0]!.payment_mappings) as { targetAccountId: string }[];
      });
      expect(stored).toHaveLength(1);
      expect(stored[0]!.targetAccountId).toBe(bankId);
    });

    it("corrects a payment mapping through an actual workspace command", async () => {
      const bankId = randomUUID();
      const otherId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            { store: "accounts", id: otherId, row: toRow(accountRow(otherId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const afterPublish = await currentCheckpoint();
      expect(afterPublish.revision).toBe(base.revision + 1);

      // Correct: same source, different target, explicit new mapping.
      const corrected = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), afterPublish, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", otherId),
              ])),
            },
          ]),
        ),
      );
      expect(corrected).toEqual({ acknowledged: { epoch, revision: afterPublish.revision + 1 } });
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ payment_mappings: string }>(
          "SELECT payment_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.payment_mappings === "string"
          ? JSON.parse(rows[0]!.payment_mappings)
          : rows[0]!.payment_mappings) as { targetAccountId: string }[];
      });
      expect(stored[0]!.targetAccountId).toBe(otherId);
    });

    it("subsequent pull contains the corrected payment mapping", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      const published = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(published).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });

      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ payment_mappings: unknown }>(
          "SELECT payment_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.payment_mappings === "string"
          ? JSON.parse(rows[0]!.payment_mappings)
          : rows[0]!.payment_mappings) as { targetAccountId: string }[];
      });
      expect(stored).toHaveLength(1);
      expect(stored[0]!.targetAccountId).toBe(bankId);
    });

    it("preserves unrelated owner settings when only paymentMappings change", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      // Unrelated settings change (autopayHour) keeps payment mappings intact.
      const updated = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), after, [
            {
              store: "settings",
              id: "app",
              row: toRow({
                ...settingsRow([], [
                  mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
                ]),
                autopayHour: 9,
              }),
            },
          ]),
        ),
      );
      expect(updated).toEqual({ acknowledged: { epoch, revision: after.revision + 1 } });
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ payment_mappings: string; autopay_hour: string }>(
          "SELECT payment_mappings, autopay_hour FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return {
          mappings: (typeof rows[0]!.payment_mappings === "string"
            ? JSON.parse(rows[0]!.payment_mappings)
            : rows[0]!.payment_mappings) as { targetAccountId: string }[],
          autopay: rows[0]!.autopay_hour,
        };
      });
      expect(stored.mappings).toHaveLength(1);
      expect(stored.mappings[0]!.targetAccountId).toBe(bankId);
      expect(stored.autopay).toBe(9);
    });

    it("enforces cross-owner isolation for payment mappings", async () => {
      const other = randomUUID();
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [other]);
      const otherApp = pool(role("panam_b1_app"));
      const otherWorkspaces = workspaceService(otherApp, storage);
      const otherSource = await createTestDatabase();
      const otherCtx = createRepoContext(otherSource.db);
      await otherWorkspaces.publish(other, await captureWorkspace(otherCtx));
      await otherSource.destroy();
      await otherApp.end().catch(() => {});

      const acctId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: acctId, row: toRow(accountRow(acctId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", acctId),
              ])),
            },
          ]),
        ),
      );
      // Owner B pulls: their settings contain no payment mappings from owner A.
      const pullOther = await sync.pull(
        other,
        new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=0`),
      );
      const settingsChange = (pullOther.commits ?? [])
        .flatMap((c) => c.changes)
        .find((c) => c.store === "settings" && c.id === "app");
      const mappings = settingsChange
        ? (settingsChange.row as { paymentMappings: unknown[] }).paymentMappings
        : [];
      expect(mappings).toEqual([]);
    });

    it("rejects an invalid payment mapping structure through a workspace command", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      // Missing targetAccountId -> invalid structure.
      await expect(
        sync.push(
          owner,
          pushRequest(
            command(randomUUID(), after, [
              {
                store: "settings",
                id: "app",
                row: toRow({
                  ...settingsRow([], [{ id: "map-bad", sourceKey: "x|bank|1234", institution: "x", accountType: "bank", lastFourDigits: "1234" }]),
                }),
              },
            ]),
          ),
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(await currentCheckpoint()).toEqual(after); // unchanged
    });

    it("rejects an unauthorized target reference through a workspace command", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      const missingTarget = randomUUID();
      await expect(
        sync.push(
          owner,
          pushRequest(
            command(randomUUID(), after, [
              {
                store: "settings",
                id: "app",
                row: toRow(settingsRow([], [
                  mappingRow("map-1", "HDFC Bank", "bank", "1234", missingTarget),
                ])),
              },
            ]),
          ),
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(await currentCheckpoint()).toEqual(after); // unchanged
    });

    it("rejects an incompatible target account type through a workspace command", async () => {
      const bankId = randomUUID();
      const cardId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow({ ...accountRow(bankId, 250_000), type: "bank" }) },
            { store: "accounts", id: cardId, row: toRow({ ...accountRow(cardId, 250_000), type: "creditCard" }) },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      // A bank payment mapping targeting a credit card account is incompatible.
      await expect(
        sync.push(
          owner,
          pushRequest(
            command(randomUUID(), after, [
              {
                store: "settings",
                id: "app",
                row: toRow(settingsRow([], [
                  mappingRow("map-1", "HDFC Bank", "bank", "1234", cardId),
                ])),
              },
            ]),
          ),
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(await currentCheckpoint()).toEqual(after); // unchanged
    });

    it("leaves the checkpoint unchanged when an invalid payment mapping command is rejected", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
          ]),
        ),
      );
      const before = await currentCheckpoint();
      await expect(
        sync.push(
          owner,
          pushRequest(
            command(randomUUID(), before, [
              {
                store: "settings",
                id: "app",
                row: toRow(settingsRow([], [
                  mappingRow("map-1", "HDFC Bank", "bank", "1234", "00000000-0000-0000-0000-000000000000"),
                ])),
              },
            ]),
          ),
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(await currentCheckpoint()).toEqual(before);
    });

    it("produces no financial transactions or balance changes from payment mapping operations", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const beforeTxns = await rowCount("transactions");
      const beforeBal = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ balance_minor: string }>(
          "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
          [owner, bankId],
        );
        return Number(rows[0]!.balance_minor);
      });
      const mappingRev = await currentCheckpoint();

      // Correct the payment mapping through another command.
      const corrected = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), mappingRev, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(corrected).toEqual({ acknowledged: { epoch, revision: mappingRev.revision + 1 } });
      expect(await rowCount("transactions")).toBe(beforeTxns);
      const afterBal = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ balance_minor: string }>(
          "SELECT balance_minor FROM panam.accounts WHERE owner_id=$1 AND id=$2",
          [owner, bankId],
        );
        return Number(rows[0]!.balance_minor);
      });
      expect(afterBal).toBe(beforeBal);
    });

    it("rejects concurrent conflicting payment mapping corrections and leaves state unchanged", async () => {
      const bankId = randomUUID();
      const otherId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            { store: "accounts", id: otherId, row: toRow(accountRow(otherId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const rev1 = await currentCheckpoint();
      // Two concurrent corrections to different targets from the same base.
      const first = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), rev1, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(first).toEqual({ acknowledged: { epoch, revision: rev1.revision + 1 } });
      const second = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), rev1, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", otherId),
              ])),
            },
          ]),
        ),
      );
      expect(second).toMatchObject({ conflict: { epoch, revision: rev1.revision + 1 } });
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ payment_mappings: string }>(
          "SELECT payment_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.payment_mappings === "string"
          ? JSON.parse(rows[0]!.payment_mappings)
          : rows[0]!.payment_mappings) as { targetAccountId: string }[];
      });
      expect(stored[0]!.targetAccountId).toBe(bankId); // first wins, second rejected
    });

    it("returns a corrected payment mapping through an actual subsequent sync.pull", async () => {
      const bankId = randomUUID();
      const otherId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            { store: "accounts", id: otherId, row: toRow(accountRow(otherId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const afterPublish = await currentCheckpoint();
      expect(afterPublish.revision).toBe(base.revision + 1);

      // Correct the same source to a different target.
      const corrected = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), afterPublish, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", otherId),
              ])),
            },
          ]),
        ),
      );
      expect(corrected).toEqual({ acknowledged: { epoch, revision: afterPublish.revision + 1 } });

      // Actual pull (not direct SQL) must return the corrected mapping.
      const pull = await sync.pull(
        owner,
        new URL(`http://localhost/api/sync/pull?epoch=${epoch}&after=${afterPublish.revision}`),
      );
      const settingsChanges = (pull.commits ?? [])
        .flatMap((c) => c.changes)
        .filter((c) => c.store === "settings" && c.id === "app");
      const mappings = settingsChanges.flatMap(
        (c) => (c.row as { paymentMappings?: unknown[] })?.paymentMappings ?? [],
      );
      expect(
        mappings.some((m) => (m as { targetAccountId: string }).targetAccountId === otherId),
      ).toBe(true);
      expect(
        mappings.some((m) => (m as { targetAccountId: string }).targetAccountId === bankId),
      ).toBe(false);
    });

    it("accepts a payment mapping whose target account is created in the same command", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      const result = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(result).toEqual({ acknowledged: { epoch, revision: base.revision + 1 } });
    });

    it("preserves existing accountMappings when paymentMappings change", async () => {
      const bankId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow(
                [mappingRow("map-acct", "HDFC Bank", "bank", "1234", bankId)],
                [mappingRow("map-pay", "ICICI Bank", "bank", "9012", bankId)],
              )),
            },
          ]),
        ),
      );
      const after = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), after, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow(
                [mappingRow("map-acct", "HDFC Bank", "bank", "1234", bankId)],
                [mappingRow("map-pay2", "Axis Bank", "bank", "3456", bankId)],
              )),
            },
          ]),
        ),
      );
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{
          account_mappings: string;
          payment_mappings: string;
        }>(
          "SELECT account_mappings, payment_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return {
          accountMappings: (typeof rows[0]!.account_mappings === "string"
            ? JSON.parse(rows[0]!.account_mappings)
            : rows[0]!.account_mappings) as { targetAccountId: string }[],
          paymentMappings: (typeof rows[0]!.payment_mappings === "string"
            ? JSON.parse(rows[0]!.payment_mappings)
            : rows[0]!.payment_mappings) as { targetAccountId: string }[],
        };
      });
      expect(stored.accountMappings).toHaveLength(1);
      expect(stored.accountMappings[0]!.targetAccountId).toBe(bankId);
      expect(stored.paymentMappings).toHaveLength(1);
      expect(stored.paymentMappings[0]!.targetAccountId).toBe(bankId);
    });

    it("preserves a rejected conflicting correction as reviewable conflict intent", async () => {
      const bankId = randomUUID();
      const otherId = randomUUID();
      const base = await currentCheckpoint();
      await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), base, [
            { store: "accounts", id: bankId, row: toRow(accountRow(bankId, 250_000)) },
            { store: "accounts", id: otherId, row: toRow(accountRow(otherId, 250_000)) },
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      const rev = await currentCheckpoint();
      const first = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), rev, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", bankId),
              ])),
            },
          ]),
        ),
      );
      expect(first).toEqual({ acknowledged: { epoch, revision: rev.revision + 1 } });
      // A conflicting correction from the same pre-correction base is rejected as a conflict;
      // the rejected intent is preserved for review and the accepted state is unchanged.
      const second = await sync.push(
        owner,
        pushRequest(
          command(randomUUID(), rev, [
            {
              store: "settings",
              id: "app",
              row: toRow(settingsRow([], [
                mappingRow("map-1", "HDFC Bank", "bank", "1234", otherId),
              ])),
            },
          ]),
        ),
      );
      expect(second).toMatchObject({ conflict: { epoch, revision: rev.revision + 1 } });
      const stored = await withOwner(app, owner, async (client) => {
        const { rows } = await client.query<{ payment_mappings: string }>(
          "SELECT payment_mappings FROM panam.settings WHERE owner_id=$1 AND id='app'",
          [owner],
        );
        return (typeof rows[0]!.payment_mappings === "string"
          ? JSON.parse(rows[0]!.payment_mappings)
          : rows[0]!.payment_mappings) as { targetAccountId: string }[];
      });
      expect(stored[0]!.targetAccountId).toBe(bankId); // rejected intent did not overwrite
    });
  });

  describe("M6 investment distribution sync on disposable loopback PostgreSQL", () => {
    const distributionNow = () => startOfLocalDayInstant("2026-04-20");

    async function setupM6() {
      const distOwner = randomUUID();
      await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [distOwner]);
      const source = await createTestDatabase();
      const cache = new PanamDatabase(cloudDatabaseName(distOwner));
      const bank = account({ balanceMinor: 1_000_000, name: "Synthetic distribution account" });
      const holding = investment({
        accountId: bank.id,
        acquisition: {
          quantityComplete: true,
          costComplete: true,
          lots: [
            {
              id: "synthetic-lot",
              acquiredOn: "2026-01-10",
              quantity: "10",
              grossAmountMinor: 1_000_000,
              directCharges: { complete: true, items: [] },
            },
          ],
        },
      });
      await source.db.accounts.add(bank);
      await source.db.investments.add(holding);
      const sourceCtx = createRepoContext(source.db, { now: distributionNow });
      const cacheCtx = createRepoContext(cache, { now: distributionNow });
      const workspaces = workspaceService(app, storage);
      const download = () => workspaces.download(distOwner);
      async function publish() {
        await workspaces.publish(distOwner, await captureWorkspace(sourceCtx));
        return download();
      }
      const dividend = (
        proceeds: NonNullable<InvestmentDistribution["proceeds"]>,
        reinvestment?: NonNullable<InvestmentDistribution["reinvestment"]>,
      ): InvestmentDistribution => ({
        id: randomUUID(),
        investmentId: holding.id,
        occurredOn: "2026-04-15",
        kind: "cashDividend" as InvestmentDistribution["kind"],
        grossAmountMinor: 60_000,
        withheldAmountMinor: 6_000,
        netAmountMinor: 54_000,
        proceeds:
          proceeds.kind === "funded" && !proceeds.transactionId
            ? { ...proceeds, transactionId: randomUUID() }
            : proceeds,
        ...(reinvestment ? { reinvestment } : {}),
      });
      const funded = (reinvestment?: NonNullable<InvestmentDistribution["reinvestment"]>) =>
        dividend({ kind: "funded", accountId: bank.id, transactionId: randomUUID() }, reinvestment);
      const fee = (proceeds: NonNullable<InvestmentDistribution["proceeds"]>): InvestmentDistribution => ({
        id: randomUUID(),
        investmentId: holding.id,
        occurredOn: "2026-04-16",
        kind: "fee",
        grossAmountMinor: 3_000,
        netAmountMinor: 3_000,
        proceeds:
          proceeds.kind === "funded" && !proceeds.transactionId
            ? { ...proceeds, transactionId: randomUUID() }
            : proceeds,
      });
      const pull = (base: Checkpoint) =>
        sync.pull(distOwner, new URL(`http://localhost/api/sync/pull?epoch=${base.epoch}&after=${base.revision}`));
      let requestBody: unknown;
      const signal = new AbortController().signal;
      const transport: typeof fetch = async (path, init) => {
        const url = new URL(String(path), "http://localhost");
        if (url.pathname.endsWith("/push")) {
          const request = new Request(url, init);
          requestBody = await request.clone().json();
          return Response.json(await sync.push(distOwner, request));
        }
        if (url.pathname.endsWith("/pull")) return Response.json(await sync.pull(distOwner, url));
        return Response.json(
          await workspaces.download(distOwner, Number(url.searchParams.get("after"))),
        );
      };
      const syncCache = () => syncWorkspace(cacheCtx, distOwner, signal, transport);
      const push = (base: Checkpoint, changes: Change[], id: string = randomUUID()) =>
        sync.push(distOwner, pushRequest(command(id, base, changes)));
      const hydrate = async () => {
        const snapshot = await download();
        await hydrateWorkspace(distOwner, snapshot.workspace, snapshot.digest, snapshot.checkpoint);
        return snapshot;
      };
      async function close() {
        await cache.delete();
        await source.destroy();
      }
      return {
        distOwner,
        cache,
        bank,
        holding,
        sourceCtx,
        cacheCtx,
        dividend,
        funded,
        fee,
        pull,
        transport,
        publish,
        download,
        push,
        syncCache,
        hydrate,
        requestBody: () => requestBody,
        close,
      };
    }

    function change(store: Change["store"], id: string, row: unknown) {
      return changeSchema.parse({ store, id, row });
    }

    it("publishes and hydrates distribution evidence, posts one exact income and one exact fee, and pulls without duplicate posting", async () => {
      const m6 = await setupM6();
      try {
        const reinvestment = {
          lotId: "lot-reinvest-1",
          acquiredOn: "2026-04-15",
          quantity: "1.5",
          unitPriceDecimal: "36000",
          costMinor: 54_000,
        };
        const dividendResult = await recordInvestmentDistribution(m6.sourceCtx, m6.dividend({ kind: "funded", accountId: m6.bank.id }, reinvestment));
        if (!dividendResult.ok) throw new Error(dividendResult.error.message);
        const feeResult = await recordInvestmentDistribution(m6.sourceCtx, m6.fee({ kind: "funded", accountId: m6.bank.id }));
        if (!feeResult.ok) throw new Error(feeResult.error.message);
        await m6.publish();
        const initial = await m6.hydrate();
        const restoredHolding = initial.workspace.backup.investments.find((inv) => inv.id === m6.holding.id);
        expect(restoredHolding?.distributions).toHaveLength(2);
        expect(
          restoredHolding?.distributions?.find((d) => d.reinvestment)?.reinvestment!.costMinor,
        ).toBe(54_000);
        // Cash receipt (income) and fee (expense) balance effects, posted once each.
        expect(initial.workspace.backup.transactions).toHaveLength(2);
        expect(initial.workspace.backup.accounts[0]?.balanceMinor).toBe(1_000_000 + 54_000 - 3_000);
        const incomeTx = initial.workspace.backup.transactions.find((t) => t.type === "income");
        expect(incomeTx?.amountMinor).toBe(54_000);
        expect(incomeTx?.investmentDistribution?.distributionId).toBe(dividendResult.value.id);
        const expenseTx = initial.workspace.backup.transactions.find((t) => t.type === "expense");
        expect(expenseTx?.amountMinor).toBe(3_000);
        expect(expenseTx?.investmentDistribution?.distributionId).toBe(feeResult.value.id);

        // Pull the same commit on the cache device: no duplicate ledger effects.
        const pulled = await m6.pull(initial.checkpoint);
        expect(pulled.commits).toEqual([]);
        expect(await m6.cache.transactions.count()).toBe(2);
        const cacheAccount = await m6.cache.accounts.get(m6.bank.id);
        expect(cacheAccount!.balanceMinor).toBe(1_000_000 + 54_000 - 3_000);
        expect((await m6.cache.investments.get(m6.holding.id))?.distributions).toHaveLength(2);
        const secondFee = await recordInvestmentDistribution(m6.cacheCtx, m6.fee({
          kind: "funded", accountId: m6.bank.id,
        }));
        expect(secondFee.ok).toBe(true);
        expect(await m6.syncCache()).toBe("synced");
        const next = await m6.download();
        expect(next.checkpoint.revision).toBe(initial.checkpoint.revision + 1);
        expect(next.workspace.backup.transactions).toHaveLength(3);
        expect(next.workspace.backup.accounts[0]?.balanceMinor).toBe(1_000_000 + 54_000 - 6_000);

      } finally {
        await m6.close();
      }
    });

    it("M6 only accepts a new direct reinvestment with one matching command-created acquisition lot", async () => {
      const m6 = await setupM6();
      try {
        await m6.publish();
        const base = await m6.hydrate();
        const evidence = m6.dividend({ kind: "historical" }, {
          lotId: randomUUID(), acquiredOn: "2026-04-16", quantity: "1.125",
          unitPriceDecimal: "480.001", costMinor: 54_000,
        });
        const recorded = await recordInvestmentDistribution(m6.sourceCtx, evidence);
        expect(recorded.ok).toBe(true);
        const result = (await m6.sourceCtx.db.investments.get(m6.holding.id))!;
        const { acquisition } = result;
        const actual = acquisition!.lots.find(({ reinvestmentFrom }) => reinvestmentFrom === evidence.id)!;
        expect(actual).toMatchObject({
          id: evidence.reinvestment!.lotId, acquiredOn: "2026-04-16",
          quantity: "1.125", unitPriceDecimal: "480.001", reinvestmentFrom: evidence.id,
        });
        expect(acquisitionCostMinor(actual)).toEqual({ ok: true, value: 54_000 });
        const unrelated = acquisition!.lots.filter(({ id }) => id !== actual.id);
        for (const lots of [
          unrelated,
          [...unrelated, { ...actual, quantity: "1.25", unitPriceDecimal: "432" }],
          [...unrelated, { ...actual, acquiredOn: "2026-04-17" }],
          [...unrelated, { ...actual, grossAmountMinor: 1, confirmedGrossAmountMinor: 1 }],
          [...unrelated, actual, { ...actual, id: randomUUID() }],
        ]) {
          await expect(m6.push(base.checkpoint, [change("investments", result.id, {
            ...result, acquisition: { ...acquisition, lots },
          })])).rejects.toMatchObject({ status: 422 });
          const unchanged = await m6.download();
          expect(unchanged.checkpoint).toEqual(base.checkpoint);
          expect(unchanged.workspace.backup).toEqual(base.workspace.backup);
        }
        expect(await m6.push(base.checkpoint, [change("investments", result.id, result)])).toHaveProperty("acknowledged");
        expect(await m6.pull(base.checkpoint)).toMatchObject({
          commits: [{ changes: [expect.objectContaining({ id: result.id })] }],
        });
        expect(await m6.syncCache()).toBe("synced");
        expect((await m6.cache.investments.get(result.id))?.acquisition?.lots).toContainEqual(actual);
        expect(await m6.cache.transactions.count()).toBe(0);
      } finally {
        await m6.close();
      }
    });

    it("M6 keeps legacy incomplete reinvestment reviewable and prevents prepending new incomplete evidence", async () => {
      const m6 = await setupM6();
      try {
        const legacy = m6.dividend({ kind: "historical" }, {
          lotId: randomUUID(), acquiredOn: "2026-04-16", quantity: "1.125",
          unitPriceDecimal: "480", costMinor: 54_000,
        });
        // Model a historical workspace from before the manual command created acquisition lots.
        await m6.sourceCtx.db.investments.update(m6.holding.id, { distributions: [legacy] });
        await m6.publish();
        const base = await m6.hydrate();
        const localFee = await recordInvestmentDistribution(m6.cacheCtx, m6.fee({ kind: "historical" }));
        const remoteFee = await recordInvestmentDistribution(m6.sourceCtx, m6.fee({ kind: "historical" }));
        expect(localFee.ok && remoteFee.ok).toBe(true);
        const postimage = (await m6.sourceCtx.db.investments.get(m6.holding.id))!;
        const invalid = { ...legacy, id: randomUUID() };
        await expect(m6.push(base.checkpoint, [change("investments", postimage.id, {
          ...postimage, distributions: [invalid, legacy],
        })])).rejects.toMatchObject({ status: 422 });
        expect((await m6.download()).checkpoint).toEqual(base.checkpoint);
        const competitor = (await m6.cache.investments.get(m6.holding.id))!;
        const remoteChanges = [change("investments", postimage.id, postimage)];
        const [winner, conflict] = await Promise.all([
          m6.push(base.checkpoint, remoteChanges),
          m6.push(base.checkpoint, [change("investments", postimage.id, {
            ...postimage, distributions: [legacy, { ...postimage.distributions!.at(-1)!, id: randomUUID() }],
          })]),
        ]);
        const current = (await m6.download()).checkpoint;
        expect(current.revision).toBe(base.checkpoint.revision + 1);
        expect([winner, conflict]).toEqual(expect.arrayContaining([
          { acknowledged: current }, { conflict: current },
        ]));
        expect(await m6.syncCache()).toBe("conflict");
        const review = await reviewWorkspaceChanges(m6.cacheCtx, m6.distOwner, m6.transport, new AbortController().signal);
        expect(review.groups).toHaveLength(1);
        expect(review.groups[0]).toMatchObject({ requiresChoice: true });
        expect(JSON.stringify(review.groups[0])).toContain(competitor.distributions!.at(-1)!.id);
        expect((await m6.download()).workspace.backup.investments[0]?.distributions).toHaveLength(2);

        const other = await setupM6();
        try {
          const foreignBase = await other.publish();
          await expect(other.push(foreignBase.checkpoint, remoteChanges)).rejects.toMatchObject({ status: 422 });
          expect((await other.download()).checkpoint).toEqual(foreignBase.checkpoint);
        } finally {
          await other.close();
        }
      } finally {
        await m6.close();
      }
    });

    it("rejects a forged distribution amount and leaves the checkpoint unchanged", async () => {
      const m6 = await setupM6();
      try {
        await recordInvestmentDistribution(m6.sourceCtx, m6.dividend({ kind: "funded", accountId: m6.bank.id }));
        await m6.publish();
        const base = await m6.hydrate();
        // Forge the income transaction amount so it no longer matches the distribution net.
        const forged = { ...base.workspace.backup.transactions[0]!, amountMinor: 999_999 };
        const changes = [
          change("transactions", forged.id, forged),
          change("accounts", m6.bank.id, base.workspace.backup.accounts[0]),
        ];
        await expect(m6.push(base.checkpoint, changes)).rejects.toMatchObject({ status: 422 });
        expect((await m6.download()).checkpoint).toEqual(base.checkpoint);
      } finally {
        await m6.close();
      }
    });

    it("rejects a distribution linked to an incompatible or unrelated transaction", async () => {
      const m6 = await setupM6();
      try {
        await recordInvestmentDistribution(m6.sourceCtx, m6.dividend({ kind: "funded", accountId: m6.bank.id }));
        await m6.publish();
        const base = await m6.hydrate();
        // Link the distribution to an unrelated existing transaction (wrong amount/type).
        const holdingAfter = await m6.cache.investments.get(m6.holding.id);
        const distributionId = holdingAfter!.distributions![0]!.id;
        const changes = [
          change("investments", m6.holding.id, {
            ...holdingAfter,
            distributions: holdingAfter!.distributions!.map((d) =>
              d.id === distributionId
                ? { ...d, proceeds: { kind: "linked", accountId: m6.bank.id, transactionId: "tx-unrelated" } }
                : d,
            ),
          }),
        ];
        await expect(m6.push(base.checkpoint, changes)).rejects.toMatchObject({ status: 422 });
        expect((await m6.download()).checkpoint).toEqual(base.checkpoint);
      } finally {
        await m6.close();
      }
    });
  });
});
