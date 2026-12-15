import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import Dexie from "dexie";
import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";

import { flowTotals } from "../src/domain/services/aggregation";
import { PanamDatabase } from "../src/data/db/schema";
import {
  captureWorkspace,
  cloudWorkspaceName,
  hydrateWorkspace,
} from "../src/data/repositories/cloud-workspace";
import { createRepoContext } from "../src/data/repositories/run";
import { runUnitOfWork } from "../src/data/repositories/unit-of-work";
import { syncWorkspace } from "../src/data/repositories/workspace-sync";
import { createTestDatabase } from "../src/data/testing/harness";
import {
  emailReviews,
  reviewResult,
  type EmailDraft,
  type EmailReview,
  type ReviewInput,
} from "../src/lib/transaction-email-review";
import type { Checkpoint } from "../src/data/cloud/sync";
import { pool } from "./db";
import { backendEnvironment } from "./env";
import { createApi } from "./index";

const origin = "https://panam-b41.invalid";
const path = "/api/financial-imports/reviews";
const fixtureDate = "2026-12-04";
const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const selection = ({ id, version }: EmailReview) => ({ id, version });
const approve = (...reviews: EmailReview[]): ReviewInput => ({
  operation: "approve",
  candidates: reviews.map(selection),
});
const syntheticKey = Buffer.alloc(32, 23).toString("base64url");

it.skipIf(!process.env.PANAM_B41_TEST_URL)(
  "commits exactly one reviewed source with balances and ordered sync across authenticated devices",
  async () => {
    const url = new URL(process.env.PANAM_B41_TEST_URL!);
    if (
      url.protocol !== "postgresql:" ||
      url.hostname !== "127.0.0.1" ||
      url.pathname !== "/panam_b1_b41" ||
      url.search ||
      url.hash
    )
      throw new Error("Use a disposable loopback panam_b1_b41 database.");
    const database = (username: string) => {
      const runtime = new URL(url);
      runtime.username = username;
      runtime.password = "";
      return runtime.toString();
    };
    const env = backendEnvironment({
      APP_ORIGIN: origin,
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: syntheticKey,
      GOOGLE_CLIENT_ID: "synthetic-b41",
      GOOGLE_CLIENT_SECRET: "synthetic-b41",
      GUEST_RECOVERY_HMAC_KEY: syntheticKey,
      VAULT_KEYS_JSON: JSON.stringify({ fixture: syntheticKey }),
      VAULT_ACTIVE_KEY_ID: "fixture",
      AUTH_DATABASE_URL: database("panam_b1_auth"),
      PANAM_DATABASE_URL: database("panam_b1_app"),
      VAULT_DATABASE_URL: database("panam_b1_vault"),
      AWS_REGION: "us-east-1",
      AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1",
      AWS_ACCESS_KEY_ID: "synthetic",
      AWS_SECRET_ACCESS_KEY: "synthetic",
      PANAM_PRIVATE_BUCKET: "synthetic",
      PANAM_GMAIL_VERIFICATION: "locked",
    });
    const operator = pool(url.toString());
    const api = createApi(env);
    const otherApi = createApi(env);
    const original = await createTestDatabase();
    const devices: PanamDatabase[] = [];
    const controller = new AbortController();

    function transport(cookie = "", owner = "", target = api): typeof fetch {
      return (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("origin", origin);
        headers.set("cookie", cookie);
        if (owner) headers.set("x-panam-workspace-owner", owner);
        return target.fetch(new Request(origin + String(input), { ...init, headers }));
      };
    }

    async function guest(target = api) {
      const response = await transport(
        "",
        "",
        target,
      )("/api/auth/sign-in/anonymous", { method: "POST" });
      expect(response.status).toBe(204);
      const cookie = response.headers
        .getSetCookie()
        .find((value) => value.includes("session_token="))!
        .split(";")[0]!;
      const session = await transport(cookie, "", target)("/api/session");
      const { ownerId } = (await session.json()) as { ownerId: string };
      const user = (
        await operator.query<{ auth_user_id: string }>(
          "SELECT auth_user_id FROM panam.owner_identities WHERE owner_id=$1",
          [ownerId],
        )
      ).rows[0]!.auth_user_id;
      return { cookie, ownerId, user, request: transport(cookie, ownerId, target) };
    }

    async function google(user: string, subject: string) {
      await operator.query('UPDATE public."user" SET "isAnonymous"=false, email=$2 WHERE id=$1', [
        user,
        `${subject}@example.invalid`,
      ]);
      await operator.query(
        'INSERT INTO public.account (id,"accountId","providerId","userId") VALUES ($1,$2,\'google\',$3)',
        [randomUUID(), subject, user],
      );
    }

    async function list(request: typeof fetch) {
      const result = await request(path);
      expect(result.status).toBe(200);
      return emailReviews.parse(await result.json()).reviews;
    }

    async function decide(request: typeof fetch, input: ReviewInput) {
      const result = await request(path, post(input));
      expect(result.status).toBe(200);
      return reviewResult.parse(await result.json()).outcomes;
    }

    async function staged(
      owner: string,
      subject: string,
      name: string,
      body: string,
      targetId: string | null = null,
      kind = "transaction",
    ) {
      const run = randomUUID();
      const rule = randomUUID();
      const sender = "alerts@hdfcbank.com";
      const id = randomUUID();
      await operator.query(
        `INSERT INTO panam.email_import_runs (id,owner_id,google_subject,status,finished_at)
         VALUES ($1,$2,$3,'complete',now())`,
        [run, owner, subject],
      );
      await operator.query(
        `INSERT INTO panam.email_import_tasks
         (owner_id,run_id,rule_id,rule_version,sender,subject_contains,kind,target_id,range_start,range_end,done)
         VALUES ($1,$2,$3,gen_random_uuid(),$4,'',$5,$6,now()-interval '1 day',now(),true)`,
        [owner, run, rule, sender, kind, targetId],
      );
      await operator.query(
        `INSERT INTO panam.email_import_messages (owner_id,id,gmail_id,sender,subject,received_at,body,body_format)
         VALUES ($1,$2,$2::uuid::text,$3,$4,now(),$5,'plain')`,
        [owner, id, sender, name, body],
      );
      await operator.query(
        `INSERT INTO panam.email_import_matches (owner_id,run_id,rule_id,message_id,newly_staged)
         VALUES ($1,$2,$3,$4,true)`,
        [owner, run, rule, id],
      );
      return id;
    }

    try {
      const one = await guest();
      const separateSession = await guest(otherApi);
      const other = await guest(otherApi);
      const subject = randomUUID();
      await google(one.user, subject);
      await google(other.user, randomUUID());
      await operator.query('UPDATE public.session SET "userId"=$1 WHERE "userId"=$2', [
        one.user,
        separateSession.user,
      ]);
      const two = transport(separateSession.cookie, one.ownerId, otherApi);
      expect(await (await two("/api/session")).json()).toMatchObject({
        ownerId: one.ownerId,
        guest: false,
      });
      expect(separateSession.cookie).not.toEqual(one.cookie);

      const source = createRepoContext(original.db);
      const fixture = await runUnitOfWork(source, async (uow) => {
        const bank = await uow.accounts.create({
          name: "Fixture bank",
          type: "bank",
          balanceMinor: 1000000,
          lastFourDigits: "1234",
        });
        const card = await uow.accounts.create({
          name: "Fixture card",
          type: "creditCard",
          balanceMinor: 10000,
          lastFourDigits: "1590",
        });
        const twin = await uow.accounts.create({
          name: "Twin 1",
          type: "bank",
          balanceMinor: 0,
          lastFourDigits: "7777",
        });
        await uow.accounts.create({
          name: "Twin 2",
          type: "bank",
          balanceMinor: 0,
          lastFourDigits: "7777",
        });
        const category = await uow.categories.create({
          name: "Fixture Groceries",
          icon: "Tag",
          colorIndex: 1,
          isPreset: false,
        });
        const manual = await uow.transactions.create({
          localDate: fixtureDate,
          occurredAt: Date.parse(fixtureDate),
          type: "expense",
          note: "Manual entry",
          merchantName: "Market",
          amountMinor: 4180,
          accountId: bank.id,
          categoryId: category.id,
          isSplit: false,
          isLendingRepayment: false,
          isCardPaymentSettlement: false,
        });
        return { bank, card, category, manual, twin };
      });
      const workspace = await captureWorkspace(source);
      expect((await one.request("/api/workspace", post(workspace))).status).toBe(200);
      const bootstrap = (await (await one.request("/api/workspace")).json()) as {
        digest: string;
        checkpoint: Checkpoint;
      };
      for (let index = 0; index < 2; index++) {
        const previous = Dexie.dependencies.indexedDB;
        Dexie.dependencies.indexedDB = new IDBFactory();
        try {
          await hydrateWorkspace(one.ownerId, workspace, bootstrap.digest, bootstrap.checkpoint);
          devices.push(new PanamDatabase(cloudWorkspaceName(one.ownerId)));
        } finally {
          Dexie.dependencies.indexedDB = previous;
        }
      }

      const stage = (name: string, body: string, targetId?: string) =>
        staged(one.ownerId, subject, name, body, targetId);
      const debit =
        "Rs. 200.01 debited from A/c XX1234 on 2026-12-02 at 14:59:32 via UPI.\nUTR: 619000000001";
      const ids = {
        debit: await stage("Bank debit", debit),
        repeat: await stage(
          "Another alert for the same debit on the next day",
          debit.replace("2026-12-02", "2026-12-03"),
        ),
        altered: await stage(
          "Alert with the same UTR and another amount",
          debit.replace("200.01", "225.47"),
        ),
        credit: await stage(
          "Bank credit",
          "INR 555.55 credited via NEFT on 2026-12-03.\nMerchant: Payroll",
          fixture.bank.id,
        ),
        card: await stage(
          "Card purchase",
          "INR 219.91 spent on credit card XX1590 at Bookstore on 2026-12-04.",
        ),
        refund: await stage("Card refund", "INR 79.03 refunded to card XX1590 on 2026-12-07."),
        foreign: await stage(
          "Foreign charge",
          "USD 8.09 spent on credit card XX1590 on 2026-12-05.",
        ),
        ambiguous: await stage(
          "Ambiguous",
          "INR 100 debited from A/c XX7777 on 2026-12-04.",
          fixture.twin.id,
        ),
        malformed: await stage("Malformed", "An alert with a damaged amount and date."),
        manual: await stage(
          "Existing manual",
          "INR 41.89 debited from account XX1234 on 2026-12-04.\nMerchant: Market",
        ),
        separate: await stage(
          "Separate charge",
          "INR 200.01 debited from account XX1234 on 2026-12-02 via UPI.\nUTR: 619000000002",
        ),
        specialized: await stage(
          "Card payment",
          "Credit card bill payment of INR 130 credited on 2026-12-04.",
        ),
        unmapped: await stage(
          "History suggestion",
          "INR 39.99 debited on 2026-12-08.\nMerchant: Market",
        ),
        stale: await stage(
          "Concurrent edit",
          "INR 21.67 debited from account XX1234 on 2026-12-04.",
        ),
      };
      await staged(one.ownerId, subject, "Statement", debit, null, "statement");
      // Two rule associations refer to the same staged message.
      await operator.query(
        `INSERT INTO panam.email_import_matches (owner_id,run_id,rule_id,message_id,newly_staged)
         SELECT owner_id,run_id,rule_id,$1,false FROM panam.email_import_matches WHERE message_id=$2`,
        [ids.debit, ids.repeat],
      );
      const initial = await list(one.request);
      const byId = (reviews: EmailReview[], id: string) =>
        reviews.find((review) => review.id === id)!;
      // FI2.4: transaction content is reviewable independently of the original rule
      // kind, so the statement-kind message staged at line 314 now appears too
      // (14 `ids` messages + 1 statement message).
      expect(initial).toHaveLength(Object.keys(ids).length + 1);
      expect(await list(two)).toEqual(initial);
      expect(await list(other.request)).toEqual([]);
      expect((await transport()(path)).status).toBe(401);
      expect((await transport(other.cookie, one.ownerId, otherApi)(path)).status).toBe(409);
      expect((await other.request(`/api/financial-imports/body/${ids.debit}`)).status).toBe(404);
      expect(await decide(other.request, approve(byId(initial, ids.debit)))).toMatchObject([
        { status: "failed" },
      ]);
      expect(byId(initial, ids.ambiguous)).toMatchObject({
        accountSuggestion: "ambiguous",
        draft: { accountId: null },
      });
      expect(byId(initial, ids.credit)).toMatchObject({
        accountSuggestion: "rule",
        draft: { accountId: fixture.bank.id },
      });
      expect(byId(initial, ids.unmapped)).toMatchObject({
        accountSuggestion: "history",
        categorySuggestion: "history",
        draft: { accountId: fixture.bank.id, categoryId: fixture.category.id },
      });
      expect(byId(initial, ids.manual)).toMatchObject({
        status: "possible_duplicate",
        matches: [{ id: fixture.manual.id, imported: false }],
      });
      expect(byId(initial, ids.foreign)).toMatchObject({
        status: "incomplete",
        extraction: { money: { currency: "USD", decimal: "8.09" } },
        draft: { amountMinor: null },
      });
      expect(byId(initial, ids.specialized).canApprove).toBe(false);
      expect(await decide(two, approve(byId(initial, ids.debit)))).toMatchObject([
        { status: "failed" },
      ]);

      async function confirm(id: string, patch: Partial<EmailDraft> = {}) {
        const review = byId(initial, id);
        const save = {
          operation: "save" as const,
          ...selection(review),
          draft: { ...review.draft, categoryId: fixture.category.id, ...patch },
        };
        expect(await decide(one.request, save)).toMatchObject([{ status: "saved" }]);
        return save;
      }
      for (const id of [ids.debit, ids.repeat, ids.credit, ids.card, ids.refund, ids.separate])
        await confirm(id);
      await confirm(ids.foreign, { amountMinor: 73837 });
      await confirm(ids.malformed, {
        amountMinor: 5551,
        type: "expense",
        localDate: "2026-12-10",
        time: "15:25",
        accountId: fixture.bank.id,
        merchantName: "Corrected merchant",
        note: "Manually confirmed",
        paymentMethod: "upi",
      });
      const stale = await confirm(ids.stale);
      expect(await decide(two, stale)).toMatchObject([{ status: "failed" }]);
      const verified = await list(two);
      expect(byId(verified, ids.malformed)).toMatchObject({
        confirmed: true,
        status: "pending",
        draft: { amountMinor: 5551, merchantName: "Corrected merchant" },
      });
      expect(
        await decide(two, { operation: "ignore", ...selection(byId(verified, ids.manual)) }),
      ).toMatchObject([{ status: "ignored" }]);
      const first = byId(verified, ids.debit);
      const repeated = byId(verified, ids.repeat);
      const concurrent = await Promise.all([
        decide(one.request, approve(first)),
        decide(two, approve(first)),
        decide(two, approve(repeated)),
      ]);
      // Either alert may acquire the lock first. Only one source can post this reference.
      const imported = concurrent.flat().filter((result) => result.status === "imported");
      expect(new Set(imported.map((result) => result.transactionId)).size).toBe(1);
      const afterRace = await list(two);
      const posted = [first, repeated].find(({ id }) => byId(afterRace, id).status === "imported")!;
      const dupe = [first, repeated].find(({ id }) => byId(afterRace, id).status === "duplicate")!;
      expect(await decide(two, approve(posted))).toMatchObject([
        { status: "imported", transactionId: imported[0]!.transactionId },
      ]);
      expect(byId(afterRace, dupe.id).transactionId).toBe(imported[0]!.transactionId);
      const duplicate = byId(afterRace, dupe.id);
      const linkedTransactionId = imported[0]!.transactionId!;
      expect(duplicate.matches).toContainEqual(
        expect.objectContaining({ id: linkedTransactionId, linkable: true }),
      );
      const linkRepeatedAlert: ReviewInput = {
        operation: "approve",
        candidates: [
          {
            ...selection(duplicate),
            duplicateToken: duplicate.duplicateToken!,
            linkTransactionId: linkedTransactionId,
          },
        ],
      };
      expect(
        await decide(two, {
          operation: "approve",
          candidates: [{ ...selection(duplicate), duplicateToken: duplicate.duplicateToken! }],
        }),
      ).toMatchObject([{ status: "failed", message: expect.stringMatching(/reference/i) }]);
      const linked = await Promise.all([
        decide(one.request, linkRepeatedAlert),
        decide(two, linkRepeatedAlert),
      ]);
      expect(linked.flat()).toMatchObject(
        Array(2).fill({ status: "imported", transactionId: linkedTransactionId }),
      );
      const refreshed = await list(two);
      expect(byId(refreshed, posted.id)).toMatchObject({
        status: "imported",
        linkedExisting: false,
      });
      expect(byId(refreshed, duplicate.id)).toMatchObject({
        status: "imported",
        linkedExisting: true,
        transactionId: linkedTransactionId,
      });
      expect(await decide(two, approve(duplicate))).toMatchObject([
        { status: "failed", message: expect.stringMatching(/different approval decision/i) },
      ]);
      const retained = await operator.query(
        "SELECT message_id,reference_key FROM panam.transaction_email_reviews WHERE owner_id=$1 AND transaction_id=$2 ORDER BY message_id",
        [one.ownerId, linkedTransactionId],
      );
      expect(retained.rows.map((row) => row.message_id)).toEqual([first.id, repeated.id].sort());
      expect(retained.rows.filter((row) => row.reference_key)).toHaveLength(1);

      // A later bank alert with its own reference requires an explicit possible-match decision.
      expect(byId(afterRace, ids.altered)).toMatchObject({
        status: "possible_duplicate",
        matches: [{ id: imported[0]!.transactionId, imported: true }],
      });
      const separate = byId(afterRace, ids.separate);
      expect(separate.status).toBe("possible_duplicate");
      expect(separate.matches).toContainEqual(
        expect.objectContaining({
          id: linkedTransactionId,
          linkable: false,
        }),
      );
      expect(await decide(two, approve(separate))).toMatchObject([{ status: "failed" }]);
      expect(
        await decide(two, {
          operation: "approve",
          candidates: [
            {
              ...selection(separate),
              duplicateToken: separate.duplicateToken!,
              linkTransactionId: linkedTransactionId,
            },
          ],
        }),
      ).toMatchObject([{ status: "failed", message: expect.stringMatching(/eligible/i) }]);
      expect(
        await decide(two, {
          operation: "approve",
          candidates: [{ ...selection(separate), duplicateToken: separate.duplicateToken! }],
        }),
      ).toMatchObject([{ status: "imported" }]);
      const bulk = [ids.credit, ids.card, ids.refund, ids.foreign, ids.malformed].map((id) =>
        byId(verified, id),
      );
      expect((await decide(two, approve(...bulk))).map(({ status }) => status)).toEqual(
        Array(5).fill("imported"),
      );

      let expectedTransactions: TransactionSnapshot | undefined;
      for (const [index, db] of devices.entries()) {
        const ctx = createRepoContext(db);
        expect(
          await syncWorkspace(ctx, one.ownerId, controller.signal, index === 0 ? one.request : two),
        ).toBe("synced");
        expect((await db.accounts.get(fixture.bank.id))?.balanceMinor).toBe(
          1000000 - 4180 - 20001 - 20001 + 55555 - 5551,
        );
        expect((await db.accounts.get(fixture.card.id))?.balanceMinor).toBe(
          10000 + 21991 - 7903 + 73837,
        );
        const transactions = await db.transactions.toArray();
        expect(transactions).toHaveLength(8);
        expect(await db.events.count()).toBe(8);
        expect(flowTotals(transactions)).toMatchObject({
          incomeMinor: 55555,
          grossExpenseMinor: 145561,
          refundMinor: 7903,
          netExpenseMinor: 137658,
        });
        expect(await db.transactions.get(imported[0]!.transactionId!)).toMatchObject({
          amountMinor: 20001,
          occurredAt: Date.parse("2026-12-02T14:59:32+05:30"),
          localDate: "2026-12-02",
        });
        expect(transactions.find(({ note }) => note === "Manually confirmed")).toMatchObject({
          occurredAt: Date.parse("2026-12-10T15:25+05:30"),
          merchantName: "Corrected merchant",
        });
        if (expectedTransactions) expect(transactions).toEqual(expectedTransactions);
        expectedTransactions = transactions;
      }
      expect(await list(one.request)).toEqual(await list(two));
      expect(byId(await list(two), ids.manual).status).toBe("ignored");
      expect(byId(await list(two), ids.foreign).extraction?.money?.decimal).toBe("8.09");

      const removing = await stage(
        "Source being removed",
        `${debit}\nDescription: Raw concurrent excerpt`,
      );
      const deletion = await operator.connect();
      let concurrentReview: Promise<EmailReview[]> | undefined;
      try {
        await deletion.query("BEGIN");
        const pid = (await deletion.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
          .rows[0]!.pid;
        // Hold the deletion transaction open while first-time review reads the staged message.
        await deletion.query("SELECT id FROM panam.email_import_messages WHERE id=$1 FOR UPDATE", [
          removing,
        ]);
        await deletion.query(
          "UPDATE panam.email_import_messages SET body=NULL,body_format=NULL,content_omitted=true WHERE id=$1",
          [removing],
        );
        concurrentReview = list(two);
        await expect
          .poll(
            async () =>
              (
                await operator.query(
                  "SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",
                  [pid],
                )
              ).rowCount,
          )
          .toBeGreaterThan(0);
        await deletion.query("COMMIT");
        expect(byId(await concurrentReview, removing).extraction?.description ?? null).toBeNull();
        expect(
          (
            await operator.query(
              "SELECT extraction->>'description' AS description FROM panam.transaction_email_reviews WHERE message_id=$1",
              [removing],
            )
          ).rows[0],
        ).toEqual({ description: null });
      } finally {
        await deletion.query("ROLLBACK");
        deletion.release();
        await concurrentReview?.catch(() => undefined);
      }
    } finally {
      devices.forEach((db) => db.close());
      await Promise.all([original.destroy(), operator.end(), api.close(), otherApi.close()]);
    }
  },
  30_000,
);

type TransactionSnapshot = Awaited<ReturnType<PanamDatabase["transactions"]["toArray"]>>;
