import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import Dexie from "dexie";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { workspaceText, workspaceReport } from "../src/data/cloud/workspace";
import type { Checkpoint } from "../src/data/cloud/sync";
import { PanamDatabase } from "../src/data/db/schema";
import { recordCardPayment } from "../src/data/repositories/card-payment-commands";
import {
  captureWorkspace,
  cloudWorkspaceName,
  hydrateWorkspace,
} from "../src/data/repositories/cloud-workspace";
import { createRepoContext } from "../src/data/repositories/run";
import { checkpointKey, conflictKey, queuePrefix } from "../src/data/repositories/sync-outbox";
import { runUnitOfWork, unitOfWorkFor } from "../src/data/repositories/unit-of-work";
import { applyWorkspaceReview, reviewWorkspaceChanges } from "../src/data/repositories/sync-review";
import { syncWorkspace } from "../src/data/repositories/workspace-sync";
import { createTestDatabase } from "../src/data/testing/harness";
import { backendEnvironment } from "./env";
import { createApi } from "./index";

const branch = "br-icy-star-biwr5ffz";
const image =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZkAAAAASUVORK5CYII=";
const now = 1_772_000_000_000;
const signal = new AbortController().signal;

function device() {
  const factory = new IDBFactory();
  return <T>(open: () => T): T => {
    const original = Dexie.dependencies.indexedDB;
    Dexie.dependencies.indexedDB = factory;
    try {
      return open();
    } finally {
      Dexie.dependencies.indexedDB = original;
    }
  };
}

describe("B2.2 local transaction", () => {
  it("records only committed portable rows, with nested writes in one queue item", async () => {
    const owner = crypto.randomUUID();
    const src = await createTestDatabase();
    const ws = await captureWorkspace(createRepoContext(src.db));
    const digest = createHash("sha256").update(workspaceText(ws)).digest("hex");
    const local = device();
    await local(() =>
      hydrateWorkspace(owner, ws, digest, { epoch: crypto.randomUUID(), revision: 0 }),
    );
    const db = local(() => new PanamDatabase(cloudWorkspaceName(owner)));
    try {
      const ctx = createRepoContext(db);
      await expect(
        runUnitOfWork(ctx, async (uow) => {
          await uow.people.create({ name: "Aborted" });
          throw new Error("abort");
        }),
      ).rejects.toThrow("abort");
      expect(await db.people.count()).toBe(0);
      expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(0);
      await unitOfWorkFor(db).settings.update({ amountsHidden: true });
      expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(0);
      await runUnitOfWork(ctx, async (uow) => {
        await uow.people.create({ name: "Synthetic person" });
        await uow.settings.update({ salaryDay: 10 });
      });
      const queue = await db.meta.where(":id").startsWith(queuePrefix).toArray();
      expect(queue).toHaveLength(1);
      expect(queue[0]?.value).toMatchObject({
        changes: [
          { store: "people" },
          { store: "settings", row: { amountsHidden: false, salaryDay: 10 } },
        ],
      });
    } finally {
      db.close();
      await src.destroy();
    }
  });

  it("rolls back an interrupted pull and protects a local write made while a pull is in flight", async () => {
    const owner = crypto.randomUUID();
    const source = await createTestDatabase();
    const original = await captureWorkspace(createRepoContext(source.db));
    const digest = createHash("sha256").update(workspaceText(original)).digest("hex");
    const base = { epoch: crypto.randomUUID(), revision: 0 };
    const local = device();
    await local(() => hydrateWorkspace(owner, original, digest, base));
    const db = local(() => new PanamDatabase(cloudWorkspaceName(owner)));
    const ctx = createRepoContext(db);
    const change = {
      store: "settings",
      id: "app",
      row: { ...original.backup.settings, salaryDay: 20 },
    };
    try {
      await expect(
        syncWorkspace(ctx, owner, signal, async () =>
          Response.json({
            epoch: base.epoch,
            more: false,
            commits: [
              { revision: 1, changes: [change] },
              { revision: 3, changes: [change] },
            ],
          }),
        ),
      ).rejects.toThrow("out of order");
      expect((await db.settings.get("app"))?.salaryDay).toBe(original.backup.settings.salaryDay);
      expect((await db.meta.get(checkpointKey))?.value).toEqual(base);

      const transport: typeof fetch = async (path) => {
        if (String(path).endsWith("/push"))
          return Response.json({ conflict: { ...base, revision: 1 } });
        if (String(path).startsWith("/api/workspace?review")) {
          const workspace = { ...original, backup: { ...original.backup, settings: change.row } };
          return Response.json({
            ownerId: owner,
            workspace,
            checkpoint: { ...base, revision: 1 },
            digest: createHash("sha256").update(workspaceText(workspace)).digest("hex"),
            tombstones: [],
            changedIds: ["app"],
          });
        }
        await unitOfWorkFor(db).settings.update({ salaryDay: 7 });
        return Response.json({
          epoch: base.epoch,
          more: false,
          commits: [{ revision: 1, changes: [change] }],
        });
      };
      expect(await syncWorkspace(ctx, owner, signal, transport)).toBe("conflict");
      expect((await db.settings.get("app"))?.salaryDay).toBe(7);
      expect((await db.meta.get(checkpointKey))?.value).toEqual(base);
      expect(await db.meta.where(":id").startsWith(queuePrefix).count()).toBe(1);
    } finally {
      db.close();
      await source.destroy();
    }
  });
});

describe.skipIf(process.env.PANAM_B22_LIVE_TEST !== "true")("B2.2 against isolated Neon", () => {
  it("recovers from lost acknowledgements, converges, and preserves conflicting offline work", async () => {
    const dbUrl = new URL(process.env.PANAM_DATABASE_URL!);
    if (
      dbUrl.hostname !== "ep-aged-base-bi0o99fr-pooler.c-5.ap-southeast-1.aws.neon.tech" ||
      dbUrl.pathname !== "/panam_b1_dev" ||
      !process.env.AWS_ENDPOINT_URL_S3?.startsWith(`https://${branch}.storage.`)
    )
      throw new Error("Use only the existing isolated Neon environment.");
    const origin = "https://panam-b22.invalid";
    const api = createApi(
      backendEnvironment({ ...process.env, APP_ORIGIN: origin, BETTER_AUTH_URL: origin }),
    );
    const source = await createTestDatabase();
    const one = device();
    const two = device();
    let db1: PanamDatabase | undefined;
    let db2: PanamDatabase | undefined;

    function endpoint(owner = "", cookie = ""): typeof fetch {
      return (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("origin", origin);
        headers.set("cookie", cookie);
        if (owner) headers.set("x-panam-workspace-owner", owner);
        return api.fetch(new Request(origin + String(input), { ...init, headers }));
      };
    }
    async function guest() {
      const login = await endpoint()("/api/auth/sign-in/anonymous", { method: "POST" });
      expect(login.status).toBe(204);
      const cookie = login.headers
        .getSetCookie()
        .find((entry) => entry.includes("session_token="))!
        .split(";")[0]!;
      const session = await endpoint("", cookie)("/api/session");
      const { ownerId } = (await session.json()) as { ownerId: string };
      return { ownerId, request: endpoint(ownerId, cookie), cookie };
    }
    function post(body: unknown): RequestInit {
      return {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      };
    }
    try {
      const owner = await guest();
      const other = await guest();
      const original = await captureWorkspace(createRepoContext(source.db));
      const publish = await owner.request("/api/workspace", post(original));
      expect(publish.status).toBe(200);
      const bootstrap = await owner.request("/api/workspace");
      expect(bootstrap.status).toBe(200);
      const { digest, checkpoint } = (await bootstrap.json()) as {
        digest: string;
        checkpoint: Checkpoint;
      };
      for (const open of [one, two]) {
        await open(() => hydrateWorkspace(owner.ownerId, original, digest, checkpoint));
      }
      db1 = one(() => new PanamDatabase(cloudWorkspaceName(owner.ownerId)));
      db2 = two(() => new PanamDatabase(cloudWorkspaceName(owner.ownerId)));
      let ctx1 = createRepoContext(db1, { now: () => now });
      const ctx2 = createRepoContext(db2, { now: () => now });
      const ids = await runUnitOfWork(ctx1, async (uow) => {
        const bank = await uow.accounts.create({
          name: "Bank",
          type: "bank",
          balanceMinor: 100_000,
        });
        const card = await uow.accounts.create({
          name: "Card",
          type: "creditCard",
          balanceMinor: 10_000,
          logoImage: image,
        });
        await uow.settings.update({ upiLogos: { Test: image } });
        return { bank: bank.id, card: card.id };
      });

      // Simulate a disconnect after PostgreSQL commits but before IndexedDB sees the response.
      let sent: string | undefined;
      const interrupted: typeof fetch = async (input, init) => {
        const result = await owner.request(input, init);
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ acknowledged: { revision: 1 } });
        sent = String(init?.body);
        throw new TypeError("lost acknowledgement");
      };
      await expect(syncWorkspace(ctx1, owner.ownerId, signal, interrupted)).rejects.toThrow(
        "lost acknowledgement",
      );
      expect(await db1.meta.where(":id").startsWith(queuePrefix).count()).toBe(1);
      db1.close();
      db1 = one(() => new PanamDatabase(cloudWorkspaceName(owner.ownerId)));
      ctx1 = createRepoContext(db1, { now: () => now });
      expect((await db1.accounts.get(ids.bank))?.balanceMinor).toBe(100_000);

      // Even with a valid second session, neither queue replay nor pull may cross accounts.
      const forged = endpoint(owner.ownerId, other.cookie);
      expect((await forged("/api/sync/push", post(JSON.parse(sent!)))).status).toBe(409);
      expect((await forged(`/api/sync/pull?epoch=${checkpoint.epoch}&after=0`)).status).toBe(409);
      expect(await syncWorkspace(ctx1, owner.ownerId, signal, endpoint(owner.ownerId))).toBe(
        "session",
      );
      expect(await syncWorkspace(ctx1, other.ownerId, signal, other.request)).toBe("session");
      expect(await db1.meta.where(":id").startsWith(queuePrefix).count()).toBe(1);
      expect(await syncWorkspace(ctx1, owner.ownerId, signal, owner.request)).toBe("synced");
      expect(await syncWorkspace(ctx2, owner.ownerId, signal, owner.request)).toBe("synced");
      expect((await db2.accounts.get(ids.card))?.logoImage).toBe(image);
      const firstCommand = JSON.parse(sent!);
      const replay = await owner.request("/api/sync/push", post(firstCommand));
      expect(await replay.json()).toMatchObject({ acknowledged: { revision: 1 } });
      const different = await owner.request(
        "/api/sync/push",
        post({
          ...firstCommand,
          changes: firstCommand.changes.slice(0, 1),
        }),
      );
      expect(different.status).toBe(422);

      const payment = await recordCardPayment(ctx1, {
        type: "billPayment",
        amountMinor: 5_000,
        feeAmountMinor: 100,
        extraUnloggedAmountMinor: 500,
        date: "2026-01-15",
        note: "synthetic payment",
        cardId: ids.card,
        sourceAccountId: ids.bank,
        occurredAt: now,
      });
      expect(payment.ok).toBe(true);
      const pending = await db1.meta.where(":id").startsWith(queuePrefix).toArray();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.value).toMatchObject({
        changes: expect.arrayContaining([
          expect.objectContaining({ store: "cardPayments" }),
          expect.objectContaining({ store: "transactions" }),
          expect.objectContaining({ store: "accounts" }),
        ]),
      });
      const uow1 = unitOfWorkFor(db1);
      const transfer = await runUnitOfWork(ctx1, async (uow) => {
        const wallet = await uow.accounts.create({
          name: "Transfer destination",
          type: "wallet",
          balanceMinor: 0,
        });
        const entry = await uow.transactions.create({
          type: "selfTransfer",
          amountMinor: 1000,
          occurredAt: now,
          localDate: "2026-01-15",
          accountId: ids.bank,
          toAccountId: wallet.id,
          note: "Synthetic transfer",
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        });
        return { wallet, entry };
      });

      const edited = (await uow1.accounts.get(ids.card))!;
      delete edited.logoImage;
      await uow1.accounts.put({ ...edited, name: "Edited card" });
      await uow1.settings.update({ upiLogos: {} });
      const obsolete = await uow1.people.create({ name: "Delete me" });
      await uow1.people.remove(obsolete.id);
      expect(await syncWorkspace(ctx1, owner.ownerId, signal, owner.request)).toBe("synced");
      expect(await syncWorkspace(ctx2, owner.ownerId, signal, owner.request)).toBe("synced");
      expect(await db2.people.get(obsolete.id)).toBeUndefined();
      expect((await db2.accounts.get(transfer.wallet.id))?.balanceMinor).toBe(1000);
      expect(await db2.transactions.get(transfer.entry.id)).toMatchObject({
        type: "selfTransfer",
        accountId: ids.bank,
        toAccountId: transfer.wallet.id,
      });

      expect(await db2.accounts.get(ids.card)).toMatchObject({
        name: "Edited card",
        balanceMinor: 5_000,
      });
      expect((await db2.accounts.get(ids.card))?.logoImage).toBeUndefined();
      const local = await captureWorkspace(ctx1);
      expect(workspaceText(await captureWorkspace(ctx2))).toBe(workspaceText(local));
      const cloud = (await (await owner.request("/api/workspace")).json()) as {
        workspace: typeof local;
        checkpoint: Checkpoint;
      };
      expect(workspaceText(cloud.workspace)).toBe(workspaceText(local));
      expect(workspaceReport(cloud.workspace)).toEqual(workspaceReport(local));

      const changed = await owner.request(
        "/api/sync/push",
        post({
          version: 1,
          id: crypto.randomUUID(),
          base: cloud.checkpoint,
          changes: [{ store: "people", id: obsolete.id, row: obsolete }],
        }),
      );
      expect(await changed.json()).toMatchObject({ conflict: cloud.checkpoint });
      const broken = await owner.request(
        "/api/sync/push",
        post({
          version: 1,
          id: crypto.randomUUID(),
          base: cloud.checkpoint,
          changes: [
            { store: "settings", id: "app", row: { ...local.backup.settings, salaryDay: 12 } },
            {
              store: "transactions",
              id: local.backup.transactions[0]!.id,
              row: { ...local.backup.transactions[0], accountId: "missing account" },
            },
          ],
        }),
      );
      expect(broken.status).toBe(422);
      const afterBroken = (await (await owner.request("/api/workspace")).json()) as typeof cloud;
      expect(afterBroken.checkpoint).toEqual(cloud.checkpoint);
      expect(workspaceText(afterBroken.workspace)).toBe(workspaceText(cloud.workspace));

      await uow1.accounts.update(ids.card, { name: "Cloud edit" });
      expect(await syncWorkspace(ctx1, owner.ownerId, signal, owner.request)).toBe("synced");
      await unitOfWorkFor(db2).accounts.update(ids.card, { name: "Offline edit" });
      expect(await syncWorkspace(ctx2, owner.ownerId, signal, owner.request)).toBe("conflict");
      expect((await db2.accounts.get(ids.card))?.name).toBe("Offline edit");
      expect(await db2.meta.get(conflictKey)).toBeDefined();
      expect(await db2.meta.where(":id").startsWith(queuePrefix).count()).toBe(1);
      const independent = await unitOfWorkFor(db2).people.create({ name: "Independent edit" });
      const review = await reviewWorkspaceChanges(ctx2, owner.ownerId, owner.request);
      expect(review.groups).toHaveLength(2);
      const conflicting = review.groups.find((group) => group.requiresChoice)!;
      expect(conflicting.differences[0]).toMatchObject({
        local: { row: { name: "Offline edit" } },
        cloud: { name: "Cloud edit" },
      });
      await applyWorkspaceReview(ctx2, owner.ownerId, review, {});
      expect(await syncWorkspace(ctx2, owner.ownerId, signal, owner.request)).toBe("synced");
      expect(await syncWorkspace(ctx1, owner.ownerId, signal, owner.request)).toBe("synced");
      expect((await db1.people.get(independent.id))?.name).toBe("Independent edit");
      const parked = await reviewWorkspaceChanges(ctx2, owner.ownerId, owner.request);
      expect(parked.groups).toHaveLength(1);
      await applyWorkspaceReview(ctx2, owner.ownerId, parked, {
        [parked.groups[0]!.id]: "reapply",
      });
      await expect(applyWorkspaceReview(ctx2, owner.ownerId, parked, {})).rejects.toThrow(
        "Pending changes changed",
      );
      expect(await syncWorkspace(ctx2, owner.ownerId, signal, owner.request)).toBe("synced");
      expect(await syncWorkspace(ctx1, owner.ownerId, signal, owner.request)).toBe("synced");
      expect((await db1.accounts.get(ids.card))?.name).toBe("Offline edit");

      await unitOfWorkFor(db1).people.remove(independent.id);
      expect(await syncWorkspace(ctx1, owner.ownerId, signal, owner.request)).toBe("synced");
      await unitOfWorkFor(db2).people.update(independent.id, { name: "Edit of deleted record" });
      expect(await syncWorkspace(ctx2, owner.ownerId, signal, owner.request)).toBe("conflict");
      const deleted = await reviewWorkspaceChanges(ctx2, owner.ownerId, owner.request);
      const deletedGroup = deleted.groups[0]!;
      expect(deletedGroup.reason).toBe("The cloud record was deleted.");
      await expect(
        applyWorkspaceReview(ctx2, owner.ownerId, deleted, { [deletedGroup.id]: "reapply" }),
      ).rejects.toThrow("deleted");
      await applyWorkspaceReview(ctx2, owner.ownerId, deleted, { [deletedGroup.id]: "cloud" });
      expect(await db2.people.get(independent.id)).toBeUndefined();
      expect(await db2.meta.where(":id").startsWith("cloud.sync.archive.").count()).toBe(1);

      await unitOfWorkFor(db2).accounts.update(ids.card, { name: "Pending at sign out" });
      expect((await owner.request("/api/auth/sign-out", { method: "POST" })).status).toBe(204);
      expect((await owner.request(`/api/sync/pull?epoch=${checkpoint.epoch}&after=0`)).status).toBe(
        401,
      );
      expect(await db2.meta.where(":id").startsWith(queuePrefix).count()).toBe(1);
    } finally {
      db1?.close();
      db2?.close();
      await source.destroy();
      await api.close();
    }
  }, 120_000);
});
