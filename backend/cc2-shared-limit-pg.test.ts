import "fake-indexeddb/auto";
import { randomBytes, randomUUID } from "node:crypto";
import Dexie from "dexie";
import { IDBFactory } from "fake-indexeddb";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { pool, withOwner } from "./db";
import { backendEnvironment } from "./env";
import { createApi } from "./index";
import { digest } from "./workspace";
import { exportV1Backup } from "../src/data/backup/v1-export";
import { exportV2Backup } from "../src/data/backup/v2";
import { importV2Backup, snapshotDatabase } from "../src/data/backup/restore";
import type { Checkpoint, Change } from "../src/data/cloud/sync";
import { workspaceText, type Workspace } from "../src/data/cloud/workspace";
import { PanamDatabase } from "../src/data/db/schema";
import { accountsRepository } from "../src/data/repositories/accounts";
import { captureWorkspace, hydrateWorkspace } from "../src/data/repositories/cloud-workspace";
import {
  addMember,
  createGroup,
  dissolveGroup,
  moveMember,
  removeMember,
  updateGroup,
} from "../src/data/repositories/credit-limit-group-commands";
import { createRepoContext } from "../src/data/repositories/run";
import {
  archivePrefix,
  cloudDatabaseName,
  parkedPrefix,
  queuePrefix,
  type QueuedCommand,
} from "../src/data/repositories/sync-outbox";
import { applyWorkspaceReview, reviewWorkspaceChanges } from "../src/data/repositories/sync-review";
import { syncWorkspace } from "../src/data/repositories/workspace-sync";
import { createTestDatabase } from "../src/data/testing/harness";
import {
  creditCardDue,
  flowTotals,
  historicalNetWorth,
  netWorthBreakdown,
} from "../src/domain/services/aggregation";
import {
  outstandingDueDate,
  sharedCreditCardLimitSummary,
  statementPeriod,
} from "../src/domain/services/card";
import { unpaidCommitmentsThroughMonthEnd } from "../src/domain/services/dues";
import { investmentInclusiveNetWorth } from "../src/domain/services/investment-net-worth";
import {
  account,
  cardPayment,
  creditCardEmi,
  emiInstallment,
  investment,
  transaction,
} from "../src/domain/testing/factories";
import type { Result } from "../src/lib/result";

const database = process.env.PANAM_B1_TEST_DATABASE;
const origin = "https://panam-cc2.invalid";
const today = "2026-01-20";
const now = Date.UTC(2026, 0, 20);

function value<T>(result: Result<T>) {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

/** Each synthetic device uses its own IndexedDB implementation under the same owner name. */
function onDevice<T>(indexedDB: IDBFactory, action: () => T): T {
  const previous = Dexie.dependencies.indexedDB;
  Dexie.dependencies.indexedDB = indexedDB;
  try {
    return action();
  } finally {
    Dexie.dependencies.indexedDB = previous;
  }
}

describe.skipIf(!database)("CC2 authenticated commands on disposable PostgreSQL", () => {
  let api: ReturnType<typeof createApi>;
  let app: ReturnType<typeof pool>;
  let operator: ReturnType<typeof pool>;
  const caches: PanamDatabase[] = [];
  const signal = new AbortController().signal;

  function role(name: string) {
    const url = new URL(database!);
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/panam_b1_"))
      throw new Error("CC2 acceptance requires disposable loopback PostgreSQL.");
    url.username = name;
    url.password = "";
    return String(url);
  }

  beforeAll(() => {
    const key = randomBytes(32).toString("base64url");
    const env = backendEnvironment({
      APP_ORIGIN: origin,
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: key,
      PANAM_DATABASE_URL: role("panam_b1_app"),
      AUTH_DATABASE_URL: role("panam_b1_auth"),
      VAULT_DATABASE_URL: role("panam_b1_vault"),
      GUEST_RECOVERY_HMAC_KEY: key,
      VAULT_KEYS_JSON: JSON.stringify({ v1: key }),
      VAULT_ACTIVE_KEY_ID: "v1",
      GOOGLE_CLIENT_ID: "synthetic",
      GOOGLE_CLIENT_SECRET: "synthetic",
      AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1",
      AWS_REGION: "ap-south-1",
      AWS_ACCESS_KEY_ID: "synthetic",
      AWS_SECRET_ACCESS_KEY: "synthetic",
      PANAM_PRIVATE_BUCKET: "unused",
      PANAM_BACKEND_CONTAINMENT: "false",
    });
    api = createApi(env);
    app = pool(env.PANAM_DATABASE_URL);
    operator = pool(database!);
  });

  afterEach(async () => {
    for (const db of caches.splice(0)) await db.delete();
  });
  afterAll(async () => {
    if (api) await Promise.all([api.close(), app.end(), operator.end()]);
  });

  function transport(cookie?: string): typeof fetch {
    return (path, init) => {
      const headers = new Headers(init?.headers);
      if (init?.method === "POST") headers.set("origin", origin);
      if (cookie) headers.set("cookie", cookie);
      return api.fetch(new Request(new URL(String(path), origin), { ...init, headers }));
    };
  }

  async function guest() {
    const response = await transport()("/api/auth/sign-in/anonymous", { method: "POST" });
    expect(response.status).toBe(204);
    const cookie = response.headers
      .getSetCookie()
      .find((item) => item.includes("session_token="))!
      .split(";")[0]!;
    const request = transport(cookie);
    const session = await request("/api/session");
    expect(session.status).toBe(200);
    const { ownerId } = (await session.json()) as { ownerId: string };
    function call(path: string, body?: unknown) {
      return request(path, {
        method: body ? "POST" : "GET",
        headers: { "x-panam-workspace-owner": ownerId, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    return { ownerId, request, call };
  }

  async function readSnapshot(user: Awaited<ReturnType<typeof guest>>, review = false) {
    const response = await user.call(review ? "/api/workspace?review=1&after=0" : "/api/workspace");
    expect(response.status).toBe(200);
    const document = (await response.json()) as {
      digest: string;
      checkpoint: Checkpoint;
      workspace: Workspace;
      tombstones?: { store: string; id: string }[];
    };
    expect(digest(workspaceText(document.workspace))).toBe(document.digest);
    return document;
  }

  async function device(user: Awaited<ReturnType<typeof guest>>) {
    const snapshot = await readSnapshot(user);
    const indexedDB = new IDBFactory();
    await onDevice(indexedDB, () =>
      hydrateWorkspace(user.ownerId, snapshot.workspace, snapshot.digest, snapshot.checkpoint),
    );
    const db = onDevice(indexedDB, () => new PanamDatabase(cloudDatabaseName(user.ownerId)));
    caches.push(db);
    const ctx = createRepoContext(db, { now: () => now + 1 });
    return {
      db,
      ctx,
      sync: (request = user.request) => syncWorkspace(ctx, user.ownerId, signal, request),
    };
  }

  async function setup() {
    const user = await guest();
    const source = await createTestDatabase();
    const ctx = createRepoContext(source.db, { now: () => now });
    const card = (balanceMinor: number, creditLimitMinor: number) =>
      account({
        id: randomUUID(),
        type: "creditCard",
        balanceMinor,
        creditLimitMinor,
        statementDay: 5,
        dueDay: 15,
      });
    const a = card(30_000, 45_000);
    const b = card(-2_000, 45_001);
    const c = card(10_000, 45_002);
    const d = card(5_000, 45_003);
    const bank = account({ id: randomUUID(), balanceMinor: 200_000, type: "bank" });
    const charge = transaction({
      id: randomUUID(),
      accountId: a.id,
      amountMinor: 8_000,
      localDate: "2026-01-10",
    });
    const income = transaction({
      id: randomUUID(),
      accountId: bank.id,
      type: "income",
      amountMinor: 57_000,
      localDate: "2026-01-10",
    });
    const settlement = transaction({
      id: randomUUID(),
      accountId: bank.id,
      amountMinor: 5_000,
      localDate: "2026-01-15",
      isCardPaymentSettlement: true,
    });
    const emi = creditCardEmi({ id: randomUUID(), accountId: a.id });
    try {
      await source.db.accounts.bulkAdd([a, b, c, d, bank]);
      await source.db.transactions.bulkAdd([charge, income, settlement]);
      await source.db.cardPayments.add(
        cardPayment({
          id: randomUUID(),
          cardId: a.id,
          sourceAccountId: bank.id,
          sourceTransactionId: settlement.id,
          date: settlement.localDate,
          amountMinor: settlement.amountMinor,
        }),
      );
      await source.db.creditCardEMIs.add(emi);
      await source.db.emiInstallments.add(emiInstallment({ id: randomUUID(), parentId: emi.id }));
      await source.db.investments.add(investment({ id: randomUUID(), currentValueMinor: 90_000 }));
      const workspace = await captureWorkspace(ctx);
      // Exercise a pre-CC2 writer and the existing revision-zero checksum format.
      const preSharedLimit = workspaceText(workspace);
      expect(preSharedLimit).not.toContain('"creditLimitGroups"');
      expect((await user.call("/api/workspace", JSON.parse(preSharedLimit))).status).toBe(200);
    } finally {
      await source.destroy();
    }
    return { user, a, b, c, d, bank, charge };
  }

  function pending(db: PanamDatabase, prefix = queuePrefix) {
    return db.meta.where(":id").startsWith(prefix).toArray();
  }

  async function archived(db: PanamDatabase) {
    return (await pending(db, archivePrefix)).flatMap(
      ({ value }) => (value as { commands: QueuedCommand[] }).commands,
    );
  }

  function push(base: Checkpoint, changes: Change[], id = randomUUID()) {
    return { version: 1, id, base, changes };
  }

  async function makeGroup(client: Awaited<ReturnType<typeof device>>, ids: string[]) {
    return value(
      await createGroup(client.ctx, {
        name: "Shared",
        creditLimitMinor: 100_000,
        memberAccountIds: ids,
      }),
    );
  }

  async function financials(db: PanamDatabase) {
    const { backup } = await captureWorkspace(createRepoContext(db));
    const { accounts, transactions, cardPayments, investments, creditCardEMIs, emiInstallments } =
      backup;
    return {
      balances: accounts.map(({ id, balanceMinor }) => ({ id, balanceMinor })),
      outstanding: creditCardDue(accounts),
      statementsAndDues: accounts
        .filter(({ type }) => type === "creditCard")
        .map((card) => [statementPeriod(card, today), outstandingDueDate(card, today)]),
      commitments: unpaidCommitmentsThroughMonthEnd({ ...backup, emis: creditCardEMIs }, today),
      transactions,
      events: (await db.events.toArray())
        .map((event) => ({ ...event, id: "", createdAt: 0, updatedAt: 0, deviceId: "" }))
        .sort(
          (a, b) =>
            a.sourceId.localeCompare(b.sourceId) || a.sourceType.localeCompare(b.sourceType),
        ),
      creditCardEMIs,
      emiInstallments,
      cardPayments,
      flow: flowTotals(transactions),
      replay: historicalNetWorth(accounts, transactions, "2026-01-12", cardPayments),
      netWorth: netWorthBreakdown(accounts),
      investmentNetWorth: investmentInclusiveNetWorth(accounts, investments, today),
    };
  }

  it("syncs every lifecycle operation without changing persisted financial history, and exports portable backups", async () => {
    const { user, a, b, c } = await setup();
    const first = await device(user);
    const second = await device(user);
    const baseline = await financials(first.db);
    const firstEvents = await first.db.events.toArray();
    const secondEvents = await second.db.events.toArray();
    expect(baseline.transactions).toHaveLength(3);
    expect(baseline.events.length).toBeGreaterThan(0);
    expect(baseline.cardPayments).toHaveLength(1);
    expect(baseline.creditCardEMIs).toHaveLength(1);
    expect(baseline.commitments).toBe(10_000);
    expect(baseline.flow).toMatchObject({ incomeMinor: 57_000, netExpenseMinor: 8_000 });

    async function converge() {
      expect(await financials(first.db)).toEqual(baseline);
      expect(await first.sync()).toBe("synced");
      expect(await second.sync()).toBe("synced");
      expect(await financials(second.db)).toEqual(baseline);
      expect(await first.db.events.toArray()).toEqual(firstEvents);
      expect(await second.db.events.toArray()).toEqual(secondEvents);
      const remote = await readSnapshot(user);
      expect(await captureWorkspace(second.ctx)).toEqual(remote.workspace);
      expect(await captureWorkspace(first.ctx)).toEqual(remote.workspace);
    }

    const firstGroup = await makeGroup(first, [a.id]);
    const queued = await pending(first.db);
    expect(queued).toHaveLength(1);
    const sentinel = randomUUID();
    await first.db.secrets.add({
      id: sentinel,
      kind: "oauth",
      createdAt: now,
      ciphertext: new ArrayBuffer(16),
      iv: new Uint8Array(12),
    });
    const pendingExport = await exportV2Backup(first.db, { now, deviceId: "synthetic" });
    expect(pendingExport).not.toContain(sentinel);
    expect(pendingExport).not.toContain((queued[0]!.value as QueuedCommand).id);
    await converge();
    const secondGroup = await makeGroup(first, [c.id]);
    await converge();
    value(await addMember(first.ctx, firstGroup.id, b.id));
    await converge();
    value(await updateGroup(first.ctx, firstGroup.id, { creditLimitMinor: 110_000 }));
    await converge();
    value(await moveMember(first.ctx, b.id, firstGroup.id, secondGroup.id));
    await converge();
    const beforeRemoval = (await readSnapshot(user)).checkpoint;
    value(await removeMember(first.ctx, firstGroup.id, a.id, { independentLimitMinor: 60_000 }));
    await converge();
    expect(await second.db.creditLimitGroups.get(firstGroup.id)).toBeUndefined();
    expect((await second.db.accounts.get(a.id))?.creditLimitMinor).toBe(60_000);

    const pull = await user.call(
      `/api/sync/pull?epoch=${beforeRemoval.epoch}&after=${beforeRemoval.revision}`,
    );
    expect(pull.status).toBe(200);
    const journal = await pull.json();
    expect(journal.commits).toEqual([
      {
        revision: beforeRemoval.revision + 1,
        changes: expect.arrayContaining([
          { store: "creditLimitGroups", id: firstGroup.id, row: null },
          {
            store: "accounts",
            id: a.id,
            row: expect.objectContaining({ creditLimitMinor: 60_000 }),
          },
        ]),
      },
    ]);
    await withOwner(app, user.ownerId, async (sql) => {
      const tombstone = await sql.query(
        "SELECT sequence FROM panam.sync_tombstones WHERE store='creditLimitGroups' AND id=$1",
        [firstGroup.id],
      );
      expect(tombstone.rows).toEqual([{ sequence: String(beforeRemoval.revision + 1) }]);
    });

    const fresh = await device(user);
    const summary = sharedCreditCardLimitSummary(
      await fresh.db.accounts.toArray(),
      await fresh.db.creditLimitGroups.toArray(),
    );
    expect(summary.totalCreditLimitMinor).toBe(205_003);
    expect(await financials(fresh.db)).toEqual(baseline);
    const portable = await exportV2Backup(fresh.db, { now, deviceId: "synthetic" });
    expect(await exportV2Backup(second.db, { now, deviceId: "synthetic" })).toBe(portable);
    expect(portable).not.toMatch(
      /cloud\.sync\.|creditLimitMembership|command_receipts|session_token|secrets/,
    );
    await expect(exportV1Backup(fresh.db)).rejects.toThrow(/shared credit-limit groups/);
    const target = await createTestDatabase();
    try {
      value(await importV2Backup(target.db, JSON.parse(portable)));
      expect(await target.db.creditLimitGroups.toArray()).toEqual(
        await fresh.db.creditLimitGroups.toArray(),
      );
      expect(await target.db.accounts.toArray()).toEqual(await fresh.db.accounts.toArray());
      const before = await snapshotDatabase(target.db);
      const invalid = JSON.parse(portable);
      invalid.accounts.find((row: { id: string }) => row.id === b.id).creditLimitGroupId =
        "missing";
      expect((await importV2Backup(target.db, invalid)).ok).toBe(false);
      expect(await snapshotDatabase(target.db)).toEqual(before);
      expect(
        (
          await importV2Backup(target.db, JSON.parse(portable), {
            verifyAfter() {
              throw new Error("Synthetic post-write verification failure");
            },
          })
        ).ok,
      ).toBe(false);
      expect(await snapshotDatabase(target.db)).toEqual(before);
    } finally {
      await target.destroy();
    }

    value(await dissolveGroup(first.ctx, secondGroup.id));
    await converge();
    for (const id of [b.id, c.id]) {
      expect(await second.db.accounts.get(id)).not.toHaveProperty("creditLimitGroupId");
      expect(await second.db.accounts.get(id)).not.toHaveProperty("creditLimitMinor");
    }
    const final = await readSnapshot(user, true);
    expect(final.tombstones).toEqual(
      expect.arrayContaining(
        [firstGroup, secondGroup].map(({ id }) => ({ store: "creditLimitGroups", id })),
      ),
    );
    expect(JSON.parse(await exportV1Backup(second.db)).version).toBe(1);
  });

  it("serializes concurrent limits and nonoverlapping additions, keeping conflict intent recoverable", async () => {
    const { user, a, b, c } = await setup();
    const left = await device(user);
    const group = await makeGroup(left, [a.id]);
    expect(await left.sync()).toBe("synced");
    const right = await device(user);
    value(await updateGroup(left.ctx, group.id, { creditLimitMinor: 130_000 }));
    value(await updateGroup(right.ctx, group.id, { creditLimitMinor: 140_000 }));
    const clients = [left, right];
    const race = await Promise.all(clients.map((client) => client.sync()));
    expect([...race].sort()).toEqual(["conflict", "synced"]);
    const winner = race.indexOf("synced");
    const loser = clients[1 - winner]!;
    const compare = () => reviewWorkspaceChanges(loser.ctx, user.ownerId, user.request, signal);
    const review = await compare();
    expect(review.groups).toHaveLength(1);
    expect(review.groups[0]).toMatchObject({ requiresChoice: true, rebased: [] });
    const submitted = (await pending(loser.db))[0]!.value as QueuedCommand;
    expect(submitted.base).toBeDefined();
    await applyWorkspaceReview(loser.ctx, user.ownerId, review, {}, signal);
    expect((await pending(loser.db, parkedPrefix))[0]?.value).toEqual(submitted);
    const switched = await guest();
    await expect(
      reviewWorkspaceChanges(loser.ctx, user.ownerId, switched.request, signal),
    ).rejects.toThrow(/Sign in/);
    expect((await pending(loser.db, parkedPrefix))[0]?.value).toEqual(submitted);
    const resumed = await compare();
    await applyWorkspaceReview(
      loser.ctx,
      user.ownerId,
      resumed,
      { [resumed.groups[0]!.id]: "cloud" },
      signal,
    );
    expect(await archived(loser.db)).toContainEqual(submitted);
    expect((await readSnapshot(user)).workspace.backup.creditLimitGroups[0]?.creditLimitMinor).toBe(
      winner === 0 ? 130_000 : 140_000,
    );

    value(await addMember(left.ctx, group.id, b.id));
    value(await addMember(right.ctx, group.id, c.id));
    const membershipRace = await Promise.all(clients.map((client) => client.sync()));
    expect([...membershipRace].sort()).toEqual(["conflict", "synced"]);
    const membershipLoser = clients[membershipRace.indexOf("conflict")]!;
    const membershipReview = await reviewWorkspaceChanges(
      membershipLoser.ctx,
      user.ownerId,
      user.request,
      signal,
    );
    expect(membershipReview.groups[0]?.reason).toBe("");
    const original = (await pending(membershipLoser.db))[0]!.value as QueuedCommand;
    await applyWorkspaceReview(
      membershipLoser.ctx,
      user.ownerId,
      membershipReview,
      { [membershipReview.groups[0]!.id]: "reapply" },
      signal,
    );
    const replacement = (await pending(membershipLoser.db))[0]!.value as QueuedCommand;
    expect(replacement.id).not.toBe(original.id);
    expect(replacement.base).toBeUndefined();
    expect(await archived(membershipLoser.db)).toContainEqual(original);
    expect(await membershipLoser.sync()).toBe("synced");
    const final = await readSnapshot(user);
    expect(
      final.workspace.backup.accounts.filter(
        ({ creditLimitGroupId }) => creditLimitGroupId === group.id,
      ),
    ).toHaveLength(3);
  });

  it("keeps dissolution and deletion authoritative over stale additions or moves", async () => {
    const { user, a, b, c, charge } = await setup();
    const left = await device(user);
    const group = await makeGroup(left, [a.id]);
    const destination = await makeGroup(left, [b.id]);
    expect(await left.sync()).toBe("synced");
    const right = await device(user);

    value(await addMember(right.ctx, group.id, c.id));
    value(await dissolveGroup(left.ctx, group.id));
    expect(await left.sync()).toBe("synced");
    expect(await right.sync()).toBe("conflict");
    let review = await reviewWorkspaceChanges(right.ctx, user.ownerId, user.request, signal);
    expect(review.groups[0]).toMatchObject({ requiresChoice: true, rebased: [] });
    expect(review.groups[0]?.reason).toBeTruthy();
    await applyWorkspaceReview(
      right.ctx,
      user.ownerId,
      review,
      { [review.groups[0]!.id]: "cloud" },
      signal,
    );
    const current = await readSnapshot(user, true);
    expect(current.tombstones).toContainEqual({ store: "creditLimitGroups", id: group.id });
    const recreate = await user.call(
      "/api/sync/push",
      push(current.checkpoint, [{ store: "creditLimitGroups", id: group.id, row: { ...group } }]),
    );
    expect(await recreate.json()).toEqual({ conflict: current.checkpoint });

    const replacement = await makeGroup(left, [a.id]);
    expect(await left.sync()).toBe("synced");
    expect(await right.sync()).toBe("synced");
    value(await moveMember(right.ctx, a.id, replacement.id, destination.id));
    expect(await accountsRepository(left.ctx).remove(a.id)).toBe(true);
    expect(await left.sync()).toBe("synced");
    expect(await right.sync()).toBe("conflict");
    review = await reviewWorkspaceChanges(right.ctx, user.ownerId, user.request, signal);
    expect(review.groups[0]).toMatchObject({ requiresChoice: true, rebased: [] });
    expect(review.groups[0]?.reason).toMatch(/deleted/);
    const latest = await readSnapshot(user, true);
    expect(latest.tombstones).toEqual(
      expect.arrayContaining([
        { store: "accounts", id: a.id },
        { store: "creditLimitGroups", id: replacement.id },
      ]),
    );
    expect(latest.workspace.backup.transactions.find(({ id }) => id === charge.id)).toEqual(
      expect.objectContaining({ amountMinor: charge.amountMinor }),
    );
    expect(
      latest.workspace.backup.transactions.find(({ id }) => id === charge.id),
    ).not.toHaveProperty("accountId");
  });

  it("keeps an addition or movement that commits before a stale deletion", async () => {
    const { user, a, b, c, charge } = await setup();
    const editor = await device(user);
    const group = await makeGroup(editor, [a.id]);
    const destination = await makeGroup(editor, [b.id]);
    expect(await editor.sync()).toBe("synced");
    const deleter = await device(user);

    value(await dissolveGroup(deleter.ctx, group.id));
    value(await addMember(editor.ctx, group.id, c.id));
    expect(await editor.sync()).toBe("synced");
    expect(await deleter.sync()).toBe("conflict");
    let review = await reviewWorkspaceChanges(deleter.ctx, user.ownerId, user.request, signal);
    expect(review.groups[0]).toMatchObject({ requiresChoice: true, rebased: [] });
    expect(review.groups[0]?.reason).toMatch(/invalid financial records or references/);
    await applyWorkspaceReview(
      deleter.ctx,
      user.ownerId,
      review,
      { [review.groups[0]!.id]: "cloud" },
      signal,
    );
    expect((await deleter.db.accounts.get(c.id))?.creditLimitGroupId).toBe(group.id);

    expect(await accountsRepository(deleter.ctx).remove(a.id)).toBe(true);
    value(await moveMember(editor.ctx, a.id, group.id, destination.id));
    expect(await editor.sync()).toBe("synced");
    expect(await deleter.sync()).toBe("conflict");
    review = await reviewWorkspaceChanges(deleter.ctx, user.ownerId, user.request, signal);
    expect(review.groups[0]).toMatchObject({ requiresChoice: true, rebased: [] });
    expect(review.groups[0]?.reason).toMatch(/relationship changes/);
    await applyWorkspaceReview(
      deleter.ctx,
      user.ownerId,
      review,
      { [review.groups[0]!.id]: "cloud" },
      signal,
    );
    expect((await deleter.db.accounts.get(a.id))?.creditLimitGroupId).toBe(destination.id);
    expect((await deleter.db.transactions.get(charge.id))?.accountId).toBe(a.id);
  });

  it("retries a lost acknowledgement exactly and refuses an owner switch or a changed payload", async () => {
    const { user, a } = await setup();
    const other = await guest();
    const client = await device(user);
    const group = await makeGroup(client, [a.id]);
    let sent = "";
    const loseAck: typeof fetch = async (path, init) => {
      const response = await user.request(path, init);
      if (String(path) === "/api/sync/push") {
        sent = String(init?.body);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ acknowledged: { revision: 1 } });
        throw new TypeError("Synthetic lost response");
      }
      return response;
    };
    await expect(client.sync(loseAck)).rejects.toThrow(/lost response/);
    const submitted = (await pending(client.db))[0]!.value as QueuedCommand;
    expect(submitted.id).toBe(JSON.parse(sent).id);
    expect(await client.sync(other.request)).toBe("session");
    expect((await pending(client.db))[0]?.value).toEqual(submitted);
    expect((await other.call("/api/workspace")).status).toBe(404);
    expect(
      await client.sync(async (path, init) => {
        if (String(path) === "/api/sync/push") expect(init?.body).toBe(sent);
        return user.request(path, init);
      }),
    ).toBe("synced");
    expect(await pending(client.db)).toEqual([]);
    const committed = await readSnapshot(user);
    expect(committed.checkpoint.revision).toBe(1);
    const alternate = JSON.parse(sent);
    alternate.changes.find(
      (change: Change) => change.store === "creditLimitGroups",
    ).row.creditLimitMinor += 1;
    expect((await user.call("/api/sync/push", alternate)).status).toBe(422);
    expect((await readSnapshot(user)).workspace.backup.creditLimitGroups).toEqual([group]);
  });

  it("rejects invalid memberships and rolls back prior writes and receipts", async () => {
    const { user, a, bank } = await setup();
    const foreign = await setup();
    const foreignDevice = await device(foreign.user);
    const foreignGroup = await makeGroup(foreignDevice, [foreign.a.id]);
    expect(await foreignDevice.sync()).toBe("synced");
    const base = (await readSnapshot(user)).checkpoint;
    const group = { ...foreignGroup, id: randomUUID() };
    const groupChange = { store: "creditLimitGroups", id: group.id, row: { ...group } } as const;
    const invalid = push(base, [
      groupChange,
      {
        store: "accounts",
        id: a.id,
        row: { ...a, creditLimitGroupId: foreignGroup.id },
        creditLimitMembership: { fromGroupId: null },
      },
    ]);
    expect((await user.call("/api/sync/push", invalid)).status).toBe(422);
    expect((await readSnapshot(user)).checkpoint).toEqual(base);
    await withOwner(app, user.ownerId, async (client) => {
      expect((await client.query("SELECT id FROM panam.credit_limit_groups")).rows).toEqual([]);
      expect(
        (await client.query("SELECT id FROM panam.command_receipts WHERE id=$1", [invalid.id]))
          .rows,
      ).toEqual([]);
      expect(
        (
          await client.query("SELECT id FROM panam.credit_limit_groups WHERE id=$1", [
            foreignGroup.id,
          ])
        ).rows,
      ).toEqual([]);
    });
    await expect(
      withOwner(app, user.ownerId, (client) =>
        client.query("UPDATE panam.accounts SET credit_limit_group_id=$1 WHERE id=$2", [
          foreignGroup.id,
          a.id,
        ]),
      ),
    ).rejects.toMatchObject({ constraint: "accounts_credit_limit_group_fk" });
    await expect(
      withOwner(app, user.ownerId, (client) =>
        client.query(
          "INSERT INTO panam.credit_limit_groups (owner_id,id,name,created_at_ms,updated_at_ms,device_id,credit_limit_minor) VALUES ($1,$2,'Foreign',$3,$3,'test',1000)",
          [foreign.user.ownerId, group.id, now],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect((await user.call("/api/sync/push", push(base, [groupChange]))).status).toBe(422);
    const valid = push(
      base,
      [
        groupChange,
        {
          store: "accounts",
          id: a.id,
          row: { ...a, creditLimitGroupId: group.id },
          creditLimitMembership: { fromGroupId: null },
        },
      ],
      invalid.id,
    );
    expect((await user.call("/api/sync/push", valid)).status).toBe(200);
    const current = (await readSnapshot(user)).checkpoint;
    expect(
      (
        await user.call(
          "/api/sync/push",
          push(current, [{ store: "accounts", id: a.id, row: { ...a } }]),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await user.call(
          "/api/sync/push",
          push(current, [
            {
              store: "accounts",
              id: a.id,
              row: { ...a, balanceMinor: 1 },
              creditLimitMembership: {
                fromGroupId: group.id,
                independentLimitMinor: a.creditLimitMinor!,
              },
            },
            { store: "creditLimitGroups", id: group.id, row: null },
          ]),
        )
      ).status,
    ).toBe(422);
    expect((await readSnapshot(user)).checkpoint).toEqual(current);
    await expect(
      withOwner(app, user.ownerId, (client) =>
        client.query("UPDATE panam.accounts SET credit_limit_group_id=$1 WHERE id=$2", [
          group.id,
          bank.id,
        ]),
      ),
    ).rejects.toMatchObject({ constraint: "accounts_credit_limit_group_card_check" });
    await expect(
      withOwner(app, user.ownerId, (client) =>
        client.query("UPDATE panam.accounts SET credit_limit_group_id=NULL WHERE id=$1", [a.id]),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    for (const limit of ["-1", "9007199254740992"]) {
      await expect(
        withOwner(app, user.ownerId, (client) =>
          client.query("UPDATE panam.credit_limit_groups SET credit_limit_minor=$1 WHERE id=$2", [
            limit,
            group.id,
          ]),
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
    const flags = await operator.query(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='panam.credit_limit_groups'::regclass",
    );
    expect(flags.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  });
});
