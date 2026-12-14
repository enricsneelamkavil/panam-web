import { expect, it } from "vitest";

import { parseStatementDocument } from "@/domain/import/statementDocument";
import { parseStatementText } from "@/domain/import/statementParser";
import { withTestDatabase } from "@/data/testing/harness";
import { deleteDatabase, openDatabase } from "../db/open";
import { PanamDatabase } from "../db/schema";
import { captureWorkspace } from "./cloud-workspace";
import {
  applyConfirmedCandidate,
  applyConfirmedCandidates,
  PossibleStatementMatchError,
} from "./import-apply";
import { importCandidatesRepository } from "./import-candidates";
import { createRepoContext } from "./run";
import { prepareLocalStatementSection, prepareStatementCandidates } from "./statement-candidates";
import { cloudDatabaseName, initialDigestKey, queuePrefix } from "./sync-outbox";
import { createUnitOfWork } from "./unit-of-work";

async function setup(db: PanamDatabase, kind: "email" | "statement" = "email") {
  const ctx = createRepoContext(db);
  const uow = createUnitOfWork(ctx);
  const repo = importCandidatesRepository(ctx);
  const account = await uow.accounts.create({
    name: "Card",
    type: "creditCard",
    balanceMinor: 0,
    lastFourDigits: "1234",
  });
  const category = await uow.categories.create({
    name: "Food",
    icon: "utensils",
    isPreset: false,
    colorIndex: 0,
  });
  const batch = await repo.createBatch({
    kind,
    status: "review",
    createdAt: ctx.now(),
    sourceLabel: "fixture",
  });
  const draft = {
    batchId: batch.id,
    kind: "transaction" as const,
    status: "pending" as const,
    fingerprint: "fixture",
    payload: {
      rawText: "Source evidence",
      confidenceNotes: [],
      merchantName: "Cafe",
      amountMinor: 12345,
      type: "expense",
      localDate: "2026-12-01",
      accountId: account.id,
      categoryId: category.id,
    },
  };
  return { ctx, uow, repo, account, draft, candidate: await repo.createCandidate(draft) };
}

async function withCloudCache(fn: (db: PanamDatabase) => Promise<void>) {
  const name = cloudDatabaseName(crypto.randomUUID());
  const opened = await openDatabase({ name });
  if (!opened.ok) throw new Error(opened.error.message);
  const { db } = opened.value;
  try {
    await fn(db);
  } finally {
    db.close();
    await deleteDatabase(name);
  }
}

it("applies one ledger transaction when the same stale candidate is approved twice", async () => {
  await withTestDatabase(async (db) => {
    const { ctx, account, candidate, draft } = await setup(db);

    const first = await applyConfirmedCandidate(ctx, candidate);
    const second = await applyConfirmedCandidate(ctx, candidate, { amountMinor: 1 });

    expect(await db.transactions.count()).toBe(1);
    expect((await db.accounts.get(account.id))?.balanceMinor).toBe(12345);
    expect(await db.events.count()).toBe(1);
    expect(second).toEqual({ ...first, alreadyImported: true });
    const workspace = await captureWorkspace(ctx);
    expect(workspace.importCandidates).toEqual([
      {
        ...candidate,
        status: "accepted",
        payload: { ...draft.payload, approvedTransactionId: first.transaction.id },
      },
    ]);
  });
});

it("commits one approval and outbox command across concurrent browser connections", async () => {
  await withCloudCache(async (db) => {
    const { ctx, account, candidate, draft, repo } = await setup(db);
    await db.meta.put({ key: initialDigestKey, value: "fixture" });
    const anotherTab = new PanamDatabase(db.name);
    try {
      await anotherTab.open();
      const [first, second] = await Promise.all([
        applyConfirmedCandidate(ctx, candidate),
        applyConfirmedCandidate(createRepoContext(anotherTab), candidate),
      ]);

      const transactionId = first.transaction.id;
      expect(second.transaction.id).toBe(transactionId);
      expect([first.alreadyImported, second.alreadyImported].sort()).toEqual([false, true]);
      expect(await db.transactions.count()).toBe(1);
      expect((await db.accounts.get(account.id))?.balanceMinor).toBe(12345);
      expect(await db.events.count()).toBe(1);
      const commands = await db.meta.where("key").startsWith(queuePrefix).toArray();
      expect(commands).toHaveLength(1);
      expect(commands[0]?.value).toMatchObject({
        changes: expect.arrayContaining([
          {
            store: "transactions",
            id: transactionId,
            row: expect.objectContaining({ amountMinor: 12345 }),
          },
          {
            store: "accounts",
            id: account.id,
            row: expect.objectContaining({ balanceMinor: 12345 }),
          },
          {
            store: "importCandidates",
            id: candidate.id,
            row: expect.objectContaining({
              status: "accepted",
              payload: { ...draft.payload, approvedTransactionId: transactionId },
            }),
          },
        ]),
        before: expect.arrayContaining([
          { store: "transactions", id: transactionId, row: null },
          { store: "accounts", id: account.id, row: expect.objectContaining({ balanceMinor: 0 }) },
          {
            store: "importCandidates",
            id: candidate.id,
            row: expect.objectContaining({ status: "pending" }),
          },
        ]),
      });
      expect(await repo.setStatus(candidate.id, "rejected")).toMatchObject({ status: "accepted" });
      expect(await db.meta.where("key").startsWith(queuePrefix).count()).toBe(1);
    } finally {
      anotherTab.close();
    }
  });
});

it("ignores repeated bulk IDs and approves distinct candidates with identical financial values", async () => {
  await withTestDatabase(async (db) => {
    const { ctx, account, candidate, repo, draft } = await setup(db);
    const separate = await repo.createCandidate(draft);
    const result = await applyConfirmedCandidates(ctx, [candidate, separate, candidate, separate]);

    expect(result.failed).toEqual([]);
    expect(result.applied.map((entry) => entry.candidateId)).toEqual([candidate.id, separate.id]);
    expect(new Set(result.applied.map((entry) => entry.transaction.id)).size).toBe(2);
    expect(await db.transactions.count()).toBe(2);
    expect((await db.accounts.get(account.id))?.balanceMinor).toBe(24690);
  });
});

it.each(["accepted", "rejected"] as const)(
  "respects legacy %s status even when handed a stale pending draft",
  async (status) => {
    await withTestDatabase(async (db) => {
      const { ctx, candidate, repo } = await setup(db);
      await repo.setStatus(candidate.id, status);

      await expect(applyConfirmedCandidate(ctx, candidate)).rejects.toThrow(
        status === "accepted" ? "already accepted" : "not pending review",
      );
      expect(await db.transactions.count()).toBe(0);
      expect((await captureWorkspace(ctx)).importCandidates).toEqual([{ ...candidate, status }]);
    });
  },
);

it("does not recreate a transaction after an owner deletes the approved entry", async () => {
  await withTestDatabase(async (db) => {
    const { ctx, uow, account, candidate } = await setup(db);
    const { transaction } = await applyConfirmedCandidate(ctx, candidate);
    await uow.transactions.remove(transaction.id);

    await expect(applyConfirmedCandidate(ctx, candidate)).rejects.toThrow(
      "transaction was removed",
    );
    expect(await db.transactions.count()).toBe(0);
    expect((await db.accounts.get(account.id))?.balanceMinor).toBe(0);
  });
});

it("rolls back the transaction, balance and outbox when recording the decision fails", async () => {
  await withCloudCache(async (db) => {
    const { ctx, account, candidate, repo } = await setup(db);
    await db.meta.put({ key: initialDigestKey, value: "fixture" });
    db.importCandidates.hook("updating", () => {
      throw new Error("Decision write failed");
    });

    await expect(applyConfirmedCandidate(ctx, candidate)).rejects.toThrow("Decision write failed");
    expect(await db.transactions.count()).toBe(0);
    expect(await db.events.count()).toBe(0);
    expect((await db.accounts.get(account.id))?.balanceMinor).toBe(0);
    expect(await repo.get(candidate.id)).toEqual(candidate);
    expect(await db.meta.where("key").startsWith(queuePrefix).count()).toBe(0);
  });
});

it("keeps possible matches and source evidence in the queue and allows an explicit separate posting", async () => {
  await withTestDatabase(async (db) => {
    const { ctx, repo, draft, candidate } = await setup(db);
    await applyConfirmedCandidate(ctx, candidate);
    const rawText = "Account 1234 CAFE 2026-12-01 123.45 DR";
    const { lines } = parseStatementText(`${rawText}\n${rawText}`, [], []);
    const prepared = await prepareStatementCandidates(ctx, lines, "statement");
    expect(prepared.possibleMatches).toBe(2);
    expect(prepared.created).toHaveLength(2);
    const entries = (await repo.list()).filter((entry) => entry.status === "pending");
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.payload)).toEqual(
      expect.arrayContaining(
        [1, 2].map((sourceLine) =>
          expect.objectContaining({
            rawText,
            confidenceNotes: expect.arrayContaining([`Source line ${sourceLine}`]),
          }),
        ),
      ),
    );
    const patch = { categoryId: draft.payload.categoryId };
    const bulk = await applyConfirmedCandidates(ctx, entries, () => patch);
    expect(bulk.applied).toEqual([]);
    expect(bulk.failed.every((failure) => failure.possibleStatementMatch)).toBe(true);
    expect(await db.transactions.count()).toBe(1);
    await applyConfirmedCandidate(ctx, entries[0]!, patch, { confirmSeparateStatementEntry: true });
    expect(await db.transactions.count()).toBe(2);
    expect(await repo.get(entries[1]!.id)).toMatchObject({ status: "pending" });
  });
});

it("posts each section candidate only to its section's selected account", async () => {
  await withTestDatabase(async (db) => {
    const { ctx, repo, account: targetA } = await setup(db, "statement");
    const uow = createUnitOfWork(ctx);
    const targetB = await uow.accounts.create({
      name: "Other",
      type: "bank",
      balanceMinor: 0,
      lastFourDigits: "9999",
    });
    const category = await uow.categories.create({
      name: "Food",
      icon: "utensils",
      isPreset: false,
      colorIndex: 0,
    });

    const lines = [
      {
        amountMinor: 5000,
        isCredit: false,
        localDate: "2026-12-01",
        description: "CAFE",
        lastFourDigits: "1111",
        sourceText: "CAFE 2026-12-01 INR 50.00 DR",
        sourceLine: 1,
      },
    ];
    await prepareStatementCandidates(ctx, lines, "statement");
    const entries = (await repo.list()).filter((entry) => entry.status === "pending");
    const mine = entries.filter(
      (entry) =>
        entry.payload &&
        typeof entry.payload === "object" &&
        (entry.payload as { amountMinor?: number }).amountMinor === 5000,
    );
    expect(mine).toHaveLength(1);

    // Posting boundary: candidate posts to section-1's selected account (targetA), never to targetB.
    const result = await applyConfirmedCandidate(ctx, mine[0]!, {
      accountId: targetA.id,
      categoryId: category.id,
    });
    expect(result.transaction.accountId).toBe(targetA.id);
    expect(await db.transactions.count()).toBe(1);
    const onB = await db.transactions.where("accountId").equals(targetB.id).toArray();
    expect(onB).toEqual([]);
  });
});

it("routes to the explicitly confirmed account on same-last-four collision", async () => {
  await withTestDatabase(async (db) => {
    const { ctx, repo } = await setup(db, "statement");
    const uow = createUnitOfWork(ctx);
    const category = await uow.categories.create({
      name: "Food",
      icon: "utensils",
      isPreset: false,
      colorIndex: 0,
    });
    // Same institution/type and identical masked last four: targetB is created first, so a
    // last-four lookup would resolve to targetB (the wrong account).
    const targetB = await uow.accounts.create({
      name: "Wrong Bank",
      type: "bank",
      balanceMinor: 0,
      lastFourDigits: "1111",
    });
    const targetA = await uow.accounts.create({
      name: "Right Bank",
      type: "bank",
      balanceMinor: 0,
      lastFourDigits: "1111",
    });
    const lines = [
      {
        amountMinor: 5000,
        isCredit: false,
        localDate: "2026-12-01",
        description: "CAFE",
        lastFourDigits: "1111",
        sourceText: "CAFE 2026-12-01 INR 50.00 DR",
        sourceLine: 1,
      },
    ];
    await prepareStatementCandidates(ctx, lines, "statement");
    const entry = (await repo.list()).filter((entry) => entry.status === "pending")[0];
    // Explicitly confirmed account routes to targetA even though last four collide with targetB.
    const result = await applyConfirmedCandidate(ctx, entry!, {
      accountId: targetA.id,
      categoryId: category.id,
    });
    expect(result.transaction.accountId).toBe(targetA.id);
    expect(await db.transactions.count()).toBe(1);
    const onB = await db.transactions.where("accountId").equals(targetB.id).toArray();
    expect(onB).toEqual([]);
  });
});

it("checks a legacy statement candidate against transactions posted after it was prepared", async () => {
  await withTestDatabase(async (db) => {
    const { ctx, candidate, draft, repo } = await setup(db, "statement");
    const emailBatch = await repo.createBatch({
      kind: "email",
      status: "review",
      createdAt: ctx.now(),
      sourceLabel: "email",
    });
    await applyConfirmedCandidate(
      ctx,
      await repo.createCandidate({ ...draft, batchId: emailBatch.id }),
    );

    await expect(applyConfirmedCandidate(ctx, candidate)).rejects.toBeInstanceOf(
      PossibleStatementMatchError,
    );
    expect(await repo.get(candidate.id)).toEqual(candidate);
    expect(await db.transactions.count()).toBe(1);
  });
});

it("loads the saved draft and limits a possible statement match to the selected account", async () => {
  await withTestDatabase(async (db) => {
    const { ctx, uow, candidate, draft, repo } = await setup(db, "statement");
    const other = await uow.accounts.create({
      name: "Other card",
      type: "creditCard",
      balanceMinor: 0,
    });
    await repo.setStatus(candidate.id, "edited");
    const stale = { ...candidate, payload: null };
    const first = await applyConfirmedCandidate(ctx, stale, { accountId: other.id });
    expect(first.transaction).toMatchObject({
      amountMinor: draft.payload.amountMinor,
      accountId: other.id,
    });

    const separate = await repo.createCandidate(draft);
    await expect(
      applyConfirmedCandidate(ctx, separate, { accountId: "missing-account" }),
    ).rejects.toThrow("missing account");
    expect(await repo.get(separate.id)).toEqual(separate);
    await expect(applyConfirmedCandidate(ctx, separate)).resolves.toMatchObject({
      alreadyImported: false,
      transaction: { accountId: draft.payload.accountId },
    });
    expect(await db.transactions.count()).toBe(2);
  });
});

it("queues only the confirmed local section and retains routing and approval across reload", async () => {
  await withTestDatabase(async (db) => {
    const ctx = createRepoContext(db);
    const uow = createUnitOfWork(ctx);
    const bank = await uow.accounts.create({
      name: "First",
      type: "bank",
      balanceMinor: 10000,
      lastFourDigits: "1234",
    });
    const target = await uow.accounts.create({
      name: "Second",
      type: "bank",
      balanceMinor: 10000,
      lastFourDigits: "1234",
    });
    const category = await uow.categories.create({
      name: "Food",
      icon: "utensils",
      isPreset: false,
      colorIndex: 0,
    });
    const document = parseStatementDocument(
      [
        "Unallocated 2026-12-01 INR 25.00 DR",
        "HDFC Bank",
        "Account ending 1234",
        "Cafe 2026-12-02 INR 10.00 DR",
        "HDFC Bank",
        "Account ending 1234",
        "Market 2026-12-03 INR 20.00 DR",
      ].join("\n"),
      [],
      [],
    );
    expect(document.unattributed).toHaveLength(1);
    const prepared = await prepareLocalStatementSection(
      ctx,
      document,
      "section-1",
      "fixture",
      "a".repeat(64),
      target.id,
    );
    expect(prepared.created).toHaveLength(1);
    const reopened = new PanamDatabase(db.name);
    await reopened.open();
    try {
      const fresh = createRepoContext(reopened);
      const repo = importCandidatesRepository(fresh);
      const candidate = { id: prepared.created[0]! };
      const queued = await repo.list();
      expect(queued).toHaveLength(1);
      expect(queued[0]?.payload).toMatchObject({
        sectionId: "section-1",
        sectionTargetAccountId: target.id,
        merchantName: "Cafe",
      });
      await repo.setStatementCategory(candidate.id, category.id);
      await expect(
        applyConfirmedCandidate(fresh, candidate, { accountId: bank.id }),
      ).rejects.toThrow(/different statement section/);
      await expect(
        applyConfirmedCandidate(fresh, candidate, { amountMinor: 2500 }),
      ).rejects.toThrow(/original amount and date/);
      const first = await applyConfirmedCandidate(fresh, candidate);
      expect(first.transaction.accountId).toBe(target.id);
      const retry = await applyConfirmedCandidate(ctx, candidate);
      expect(retry).toMatchObject({
        alreadyImported: true,
        transaction: { id: first.transaction.id },
      });
      expect(
        await prepareLocalStatementSection(
          fresh,
          document,
          "section-1",
          "fixture",
          "a".repeat(64),
          target.id,
        ),
      ).toMatchObject({ created: [] });
      expect(await db.transactions.count()).toBe(1);
      expect((await db.accounts.get(bank.id))?.balanceMinor).toBe(10000);
      expect((await db.accounts.get(target.id))?.balanceMinor).toBe(9000);
    } finally {
      reopened.close();
    }
  });
});
