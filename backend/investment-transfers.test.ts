import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pool, withOwner } from "./db";
import { HttpError } from "./auth";
import { syncService } from "./sync";
import { workspaceService } from "./workspace";
import { changeSchema, type Change, type Checkpoint } from "../src/data/cloud/sync";
import { recordInvestmentDistribution } from "../src/data/investment-distributions";
import { PanamDatabase } from "../src/data/db/schema";
import { captureWorkspace, hydrateWorkspace } from "../src/data/repositories/cloud-workspace";
import { investmentsRepository } from "../src/data/repositories/investments";
import { createRepoContext } from "../src/data/repositories/run";
import { archivePrefix, cloudDatabaseName } from "../src/data/repositories/sync-outbox";
import { applyWorkspaceReview, reviewWorkspaceChanges } from "../src/data/repositories/sync-review";
import { syncWorkspace } from "../src/data/repositories/workspace-sync";
import { createTestDatabase } from "../src/data/testing/harness";
import { startOfLocalDayInstant } from "../src/domain/dates";
import type {
  DisposalEvidence,
  Investment,
  InvestmentTransferEvidence,
} from "../src/domain/models/entities";
import {
  investmentPosition,
  previewInvestmentDisposal,
  previewInvestmentTransfer,
} from "../src/domain/services/investment-disposals";
import { account, investment } from "../src/domain/testing/factories";

const enabled = !!process.env.PANAM_B1_TEST_DATABASE;
const today = "2026-07-12";
const transferredOn = "2026-07-10";
const now = () => startOfLocalDayInstant(today);
const isin = "INE009A01029";
const signal = new AbortController().signal;

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}

const investmentChange = (row: Investment): Change =>
  changeSchema.parse({ store: "investments", id: row.id, row });

function transfer(
  source: Investment,
  destination: Investment,
  quantity: string,
): InvestmentTransferEvidence {
  return {
    id: randomUUID(),
    sourceId: source.id,
    destinationId: destination.id,
    transferredOn,
    quantity,
    ...(destination.acquisition?.quantityComplete ? {} : { destinationStartsEmpty: true }),
  };
}

function transferChanges(
  source: Investment,
  destination: Investment,
  evidence: InvestmentTransferEvidence,
) {
  const { sourceAfter, destinationAfter } = unwrap(
    previewInvestmentTransfer(source, destination, evidence),
  );
  return [investmentChange(sourceAfter), investmentChange(destinationAfter)];
}

function saleChange(holding: Investment, quantity: string) {
  const evidence: DisposalEvidence = {
    id: randomUUID(),
    investmentId: holding.id,
    disposedOn: transferredOn,
    quantity,
    grossAmountMinor: 5000,
    directCharges: [],
    proceeds: { kind: "historical" },
  };
  const disposal = unwrap(previewInvestmentDisposal(holding, evidence));
  return investmentChange({ ...holding, disposals: [...(holding.disposals ?? []), disposal] });
}

describe.skipIf(!enabled)("M7 investment transfers on disposable loopback PostgreSQL", () => {
  let operator: ReturnType<typeof pool>;
  let app: ReturnType<typeof pool>;
  let sync: ReturnType<typeof syncService>;
  let workspaces: ReturnType<typeof workspaceService>;

  beforeAll(() => {
    const url = new URL(process.env.PANAM_B1_TEST_DATABASE!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("M7 integration tests require disposable loopback PostgreSQL.");
    operator = pool(url.toString());
    url.username = "panam_b1_app";
    url.password = "";
    app = pool(url.toString());
    const storage = {
      client: new S3Client({
        endpoint: "http://127.0.0.1:1",
        region: "us-east-1",
        forcePathStyle: true,
        credentials: { accessKeyId: "synthetic", secretAccessKey: "synthetic" },
      }),
      bucket: "unused",
    };
    sync = syncService(app, storage);
    workspaces = workspaceService(app, storage);
  });

  afterAll(async () => {
    await app?.end();
    await operator?.end();
  });

  async function fixture(run: (workspace: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
    const workspace = await setup();
    try {
      await run(workspace);
    } finally {
      await workspace.cache.delete();
      await workspace.local.destroy();
    }
  }

  async function setup() {
    const owner = randomUUID();
    await operator.query("INSERT INTO panam.owners(id) VALUES ($1)", [owner]);
    const local = await createTestDatabase();
    const cache = new PanamDatabase(cloudDatabaseName(owner));
    const context = createRepoContext(local.db, { now });
    const cacheContext = createRepoContext(cache, { now });
    const accounts = [
      account({ id: randomUUID(), balanceMinor: 50_000 }),
      account({ id: randomUUID(), balanceMinor: 25_000 }),
    ];
    const source = investment({
      id: randomUUID(),
      isin,
      accountId: accounts[0]!.id,
      acquisition: {
        quantityComplete: true,
        costComplete: true,
        lots: [
          {
            id: "original",
            acquiredOn: "2026-01-12",
            quantity: "3",
            grossAmountMinor: 100,
            directCharges: {
              complete: true,
              items: [{ description: "Brokerage", amountMinor: 2 }],
            },
          },
        ],
      },
    });
    const destination = investment({
      id: randomUUID(),
      isin,
      accountId: accounts[1]!.id,
      amountMinor: 0,
    });
    const other = investment({ id: randomUUID(), isin, amountMinor: 0 });
    await local.db.accounts.bulkAdd(accounts);
    await local.db.investments.bulkAdd([source, destination, other]);

    const download = () => workspaces.download(owner);
    const publish = async () => {
      await workspaces.publish(owner, await captureWorkspace(context));
      return download();
    };
    const pull = (base: Checkpoint) =>
      sync.pull(
        owner,
        new URL(`http://localhost/api/sync/pull?epoch=${base.epoch}&after=${base.revision}`),
      );
    const push = (base: Checkpoint, changes: Change[], id = randomUUID()) =>
      sync.push(
        owner,
        new Request("http://localhost/api/sync/push", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ version: 1, id, base, changes }),
        }),
      );
    const hydrate = async () => {
      const snapshot = await download();
      await hydrateWorkspace(
        owner,
        snapshot.workspace,
        snapshot.initialDigest,
        snapshot.checkpoint,
      );
      return snapshot;
    };
    const transport: typeof fetch = async (path, init) => {
      const url = new URL(String(path), "http://localhost");
      try {
        if (url.pathname.endsWith("/push"))
          return Response.json(await sync.push(owner, new Request(url, init)));
        if (url.pathname.endsWith("/pull")) return Response.json(await sync.pull(owner, url));
        return Response.json(
          await workspaces.download(owner, Number(url.searchParams.get("after"))),
        );
      } catch (error) {
        if (error instanceof HttpError)
          return Response.json({ error: error.message }, { status: error.status });
        throw error;
      }
    };
    return {
      owner,
      source,
      destination,
      other,
      local,
      cache,
      context,
      cacheContext,
      publish,
      hydrate,
      download,
      pull,
      push,
      transport,
    };
  }

  it("publishes and hydrates paired evidence, syncs a later transfer and pulls both holding postimages", async () => {
    await fixture(async (m7) => {
      const { source, destination } = m7;
      const first = transfer(source, destination, "1");
      const original = unwrap(previewInvestmentTransfer(source, destination, first));
      unwrap(await investmentsRepository(m7.context).recordTransfer(first, original.transfer));
      const initial = await m7.publish();
      await m7.hydrate();
      const cacheRepo = investmentsRepository(m7.cacheContext);
      const cachedSource = (await cacheRepo.get(source.id))!;
      const cachedDestination = (await cacheRepo.get(destination.id))!;
      expect(cachedSource.transfers).toEqual([original.transfer]);
      expect(cachedDestination.transfers).toEqual([original.transfer]);

      const second = transfer(cachedDestination, cachedSource, "0.5");
      const next = unwrap(previewInvestmentTransfer(cachedDestination, cachedSource, second));
      const changes = transferChanges(cachedDestination, cachedSource, second);
      const id = randomUUID();
      const acknowledged = await m7.push(initial.checkpoint, changes, id);
      expect(acknowledged).toEqual({ acknowledged: { ...initial.checkpoint, revision: 1 } });
      expect(await m7.push(initial.checkpoint, changes, id)).toEqual(acknowledged);
      await expect(m7.push(initial.checkpoint, changes.reverse(), id)).rejects.toMatchObject({
        status: 422,
      });
      expect(await m7.pull(initial.checkpoint)).toMatchObject({
        commits: [{ revision: 1, changes: expect.arrayContaining(changes) }],
        more: false,
      });
      expect(await syncWorkspace(m7.cacheContext, m7.owner, signal, m7.transport)).toBe("synced");
      expect((await cacheRepo.get(source.id))?.transfers).toEqual([
        original.transfer,
        next.transfer,
      ]);
      expect((await cacheRepo.get(destination.id))?.transfers).toEqual([
        original.transfer,
        next.transfer,
      ]);
      expect(investmentPosition((await cacheRepo.get(source.id))!, today)).toMatchObject({
        ok: true,
        value: { quantity: "2.5", remainingCostMinor: 85 },
      });
      expect(investmentPosition((await cacheRepo.get(destination.id))!, today)).toMatchObject({
        ok: true,
        value: { quantity: "0.5", remainingCostMinor: 17 },
      });
      const downloaded = await m7.download();
      expect(downloaded.workspace.backup.accounts).toEqual(initial.workspace.backup.accounts);
      expect(downloaded.workspace.backup.transactions).toEqual([]);
      expect(downloaded.checkpoint.revision).toBe(1);

      const fromCache = (await cacheRepo.get(source.id))!;
      const toCache = (await cacheRepo.get(destination.id))!;
      const third = transfer(fromCache, toCache, "0.25");
      const final = unwrap(previewInvestmentTransfer(fromCache, toCache, third));
      unwrap(await cacheRepo.recordTransfer(third, final.transfer));
      expect(await syncWorkspace(m7.cacheContext, m7.owner, signal, m7.transport)).toBe("synced");
      expect(await m7.pull(downloaded.checkpoint)).toMatchObject({
        commits: [
          {
            revision: 2,
            changes: expect.arrayContaining([
              expect.objectContaining({
                id: source.id,
                row: expect.objectContaining({
                  transfers: [original.transfer, next.transfer, final.transfer],
                }),
              }),
              expect.objectContaining({
                id: destination.id,
                row: expect.objectContaining({
                  transfers: [original.transfer, next.transfer, final.transfer],
                }),
              }),
            ]),
          },
        ],
      });
    });
  });

  it("M6/M7 publishes the command-created reinvestment and preserves its origin through partial and full transfer", async () => {
    await fixture(async (m7) => {
      const { source, destination } = m7;
      const distributionId = randomUUID();
      const lotId = randomUUID();
      unwrap(await recordInvestmentDistribution(m7.context, {
        id: distributionId,
        investmentId: source.id,
        occurredOn: "2026-07-01",
        kind: "cashDividend",
        grossAmountMinor: 5500,
        withheldAmountMinor: 500,
        netAmountMinor: 5000,
        proceeds: { kind: "historical" },
        reinvestment: { lotId, acquiredOn: "2026-07-02", quantity: "1.25", unitPriceDecimal: "40.001", costMinor: 5000 },
      }));
      const initial = await m7.publish();
      const hydrated = await m7.hydrate();
      expect(hydrated.checkpoint).toEqual(initial.checkpoint);
      const repo = investmentsRepository(m7.cacheContext);
      const original = (await repo.get(source.id))!;
      expect(original.acquisition?.lots.find(({ id }) => id === lotId)).toMatchObject({
        acquiredOn: "2026-07-02", quantity: "1.25", unitPriceDecimal: "40.001",
        grossAmountMinor: 5000, reinvestmentFrom: distributionId,
      });
      expect(original.distributions?.[0]).toMatchObject({ id: distributionId, reinvestment: { lotId, costMinor: 5000 } });

      const partial = transfer(original, destination, "3.5");
      const first = unwrap(await repo.recordTransfer(partial, unwrap(previewInvestmentTransfer(original, destination, partial)).transfer));
      expect(first.allocations).toContainEqual(expect.objectContaining({
        lotId, quantity: "0.5", grossAmountMinor: 2000, acquiredOn: "2026-07-02",
      }));
      expect(await syncWorkspace(m7.cacheContext, m7.owner, signal, m7.transport)).toBe("synced");
      const middle = await m7.download();
      const remaining = (await repo.get(source.id))!;
      expect(investmentPosition(remaining, today)).toMatchObject({ ok: true, value: { quantity: "0.75", remainingCostMinor: 3000 } });
      const destinationAfterPartial = (await repo.get(destination.id))!;
      const final = transfer(remaining, destinationAfterPartial, "0.75");
      const second = unwrap(await repo.recordTransfer(final, unwrap(previewInvestmentTransfer(remaining, destinationAfterPartial, final)).transfer));
      expect(second.allocations).toEqual([expect.objectContaining({
        lotId, quantity: "0.75", grossAmountMinor: 3000, acquiredOn: "2026-07-02",
      })]);
      expect(await syncWorkspace(m7.cacheContext, m7.owner, signal, m7.transport)).toBe("synced");
      expect(await m7.pull(middle.checkpoint)).toMatchObject({
        commits: [{ changes: expect.arrayContaining([
          expect.objectContaining({ id: source.id }),
          expect.objectContaining({ id: destination.id }),
        ]) }],
      });
      const { workspace } = await m7.download();
      const from = workspace.backup.investments.find(({ id }) => id === source.id)!;
      const to = workspace.backup.investments.find(({ id }) => id === destination.id)!;
      expect(from.acquisition).toEqual(original.acquisition);
      expect(from.distributions).toEqual(original.distributions);
      expect(investmentPosition(from, today)).toMatchObject({ ok: true, value: { quantity: "0", remainingCostMinor: 0 } });
      expect(investmentPosition(to, today)).toMatchObject({ ok: true, value: { quantity: "4.25", remainingCostMinor: 5102 } });
      expect(workspace.backup.transactions).toEqual([]);
      expect(workspace.backup.accounts).toEqual(initial.workspace.backup.accounts);
    });
  });

  it("preserves unknown starting quantities and unknown acquisition basis across push and hydration", async () => {
    await fixture(async (m7) => {
      const source = {
        ...m7.source,
        acquisition: {
          quantityComplete: true,
          costComplete: false,
          lots: [{ id: "unknown-cost", acquiredOn: "2026-01-12", quantity: "3" }],
        },
      };
      const destination = { ...m7.destination, amountMinor: 500 };
      await m7.local.db.investments.bulkPut([source, destination]);
      const initial = await m7.publish();
      const { destinationStartsEmpty, ...input } = transfer(source, destination, "1");
      expect(destinationStartsEmpty).toBe(true);
      const changes = transferChanges(source, destination, input);
      expect(await m7.push(initial.checkpoint, changes)).toHaveProperty("acknowledged");
      await m7.hydrate();
      const received = (await m7.cache.investments.get(destination.id))!;
      expect(received.acquisition).toBeUndefined();
      expect(received.transfers?.[0]?.allocations).toEqual([
        { lotId: "unknown-cost", acquiredOn: "2026-01-12", quantity: "1" },
      ]);
      expect(investmentPosition(received, today)).toMatchObject({
        ok: false,
        error: { code: "investment.disposal-incomplete" },
      });
      const remaining = (await m7.cache.investments.get(source.id))!;
      expect(investmentPosition(remaining, today)).toMatchObject({
        ok: true,
        value: { quantity: "2", remainingCostMinor: undefined },
      });
      expect(await m7.pull(initial.checkpoint)).toMatchObject({
        commits: [{ revision: 1, changes }],
      });
    });
  });

  it("rejects unpaired, forged and cross-owner allocations with an unchanged checkpoint", async () => {
    await fixture(async (m7) => {
      await fixture(async (foreign) => {
        const initial = await m7.publish();
        const foreignInitial = await foreign.publish();
        const input = transfer(m7.source, m7.destination, "2");
        const valid = transferChanges(m7.source, m7.destination, input);
        const forged = valid.map(({ row, ...change }) => ({
          ...change,
          row: {
            ...row,
            transfers: (
              row!.transfers as Array<{ allocations: Array<Record<string, unknown>> }>
            ).map((operation) => ({
              ...operation,
              allocations: operation.allocations.map((allocation) => ({
                ...allocation,
                grossAmountMinor: 500,
              })),
            })),
          },
        }));
        const foreignChanges = transferChanges(
          m7.source,
          foreign.destination,
          transfer(m7.source, foreign.destination, "1"),
        );
        const originalAccount = initial.workspace.backup.accounts[0]!;
        const funding = changeSchema.parse({
          store: "accounts",
          id: originalAccount.id,
          row: { ...originalAccount, balanceMinor: 123_456 },
        });
        for (const [changes, status] of [
          [[valid[0]!], 422],
          [forged, 400],
          [[valid[0]!, forged[1]!], 422],
          [foreignChanges, 422],
          [[...valid, funding], 422],
        ] as const) {
          await expect(m7.push(initial.checkpoint, [...changes])).rejects.toMatchObject({ status });
          expect(await m7.download()).toMatchObject({
            checkpoint: initial.checkpoint,
            workspace: initial.workspace,
          });
        }
        expect(await m7.pull(initial.checkpoint)).toMatchObject({ commits: [] });
        expect(await foreign.download()).toMatchObject({
          checkpoint: foreignInitial.checkpoint,
          workspace: foreignInitial.workspace,
        });
        await withOwner(app, m7.owner, async (client) => {
          const isolated = await client.query("SELECT id FROM panam.investments WHERE id=$1", [
            foreign.destination.id,
          ]);
          expect(isolated.rowCount).toBe(0);
        });

        expect(await m7.push(initial.checkpoint, valid)).toHaveProperty("acknowledged");
        const committed = await m7.download();
        const changedSource = {
          ...committed.workspace.backup.investments.find(({ id }) => id === m7.source.id)!,
          isin: "INE467B01029",
        };
        await expect(
          m7.push(committed.checkpoint, [investmentChange(changedSource)]),
        ).rejects.toMatchObject({ status: 422 });
        await expect(
          m7.push(committed.checkpoint, [
            { store: "investments", id: m7.destination.id, row: null },
          ]),
        ).rejects.toMatchObject({ status: 422 });
        await expect(
          m7.push(committed.checkpoint, [
            { store: "accounts", id: m7.destination.accountId!, row: null },
          ]),
        ).rejects.toMatchObject({ status: 422 });
        expect(await m7.download()).toMatchObject({
          checkpoint: committed.checkpoint,
          workspace: committed.workspace,
        });
      });
    });
  });

  it.each(["transfer", "disposal"] as const)(
    "serializes a transfer racing a %s and rejects its stale postimages at the new checkpoint",
    async (kind) => {
      await fixture(async (m7) => {
        const initial = await m7.publish();
        const { source, destination, other } = m7;
        const transferRows = transferChanges(
          source,
          destination,
          transfer(source, destination, "2"),
        );
        const alternative =
          kind === "transfer"
            ? transferChanges(source, other, transfer(source, other, "2"))
            : [saleChange(source, "2")];
        const results = await Promise.all([
          m7.push(initial.checkpoint, transferRows),
          m7.push(initial.checkpoint, alternative),
        ]);
        expect(
          results.filter(
            (result) => typeof result === "object" && result && "acknowledged" in result,
          ),
        ).toHaveLength(1);
        expect(
          results.filter((result) => typeof result === "object" && result && "conflict" in result),
        ).toHaveLength(1);
        const latest = await m7.download();
        const holding = latest.workspace.backup.investments.find(({ id }) => id === source.id)!;
        expect(latest.checkpoint.revision).toBe(1);
        expect(investmentPosition(holding, today)).toMatchObject({
          ok: true,
          value: { quantity: "1" },
        });
        const rejected =
          results[0] && typeof results[0] === "object" && "conflict" in results[0]
            ? transferRows
            : alternative;
        await expect(m7.push(latest.checkpoint, rejected)).rejects.toMatchObject({ status: 422 });
        expect((await m7.download()).checkpoint).toEqual(latest.checkpoint);
        expect(await m7.pull(initial.checkpoint)).toMatchObject({ commits: [{ revision: 1 }] });
      });
    },
  );

  it("retains a rejected local transfer as one paired review intent after a remote disposal", async () => {
    await fixture(async (m7) => {
      const initial = await m7.publish();
      await m7.hydrate();
      const input = transfer(m7.source, m7.destination, "2");
      const plan = unwrap(previewInvestmentTransfer(m7.source, m7.destination, input));
      const repo = investmentsRepository(m7.cacheContext);
      unwrap(await repo.recordTransfer(input, plan.transfer));
      expect(await m7.push(initial.checkpoint, [saleChange(m7.source, "2")])).toHaveProperty(
        "acknowledged",
      );
      expect(await syncWorkspace(m7.cacheContext, m7.owner, signal, m7.transport)).toBe("conflict");
      const review = await reviewWorkspaceChanges(m7.cacheContext, m7.owner, m7.transport, signal);
      expect(review.groups).toHaveLength(1);
      const group = review.groups[0]!;
      expect(group).toMatchObject({
        requiresChoice: true,
        reason: "Concurrent financial or relationship changes require a new operation.",
        items: [
          {
            command: {
              changes: expect.arrayContaining([
                expect.objectContaining({ store: "investments", id: m7.source.id }),
                expect.objectContaining({ store: "investments", id: m7.destination.id }),
              ]),
            },
          },
        ],
      });
      await expect(
        applyWorkspaceReview(m7.cacheContext, m7.owner, review, { [group.id]: "reapply" }, signal),
      ).rejects.toThrow("Concurrent financial or relationship changes");
      await applyWorkspaceReview(
        m7.cacheContext,
        m7.owner,
        review,
        { [group.id]: "cloud" },
        signal,
      );
      const archive = await m7.cache.meta.where("key").startsWith(archivePrefix).toArray();
      expect(JSON.stringify(archive)).toContain(input.id);
      expect((await repo.get(m7.destination.id))?.transfers).toBeUndefined();
      expect((await m7.download()).checkpoint.revision).toBe(1);
    });
  });
});
