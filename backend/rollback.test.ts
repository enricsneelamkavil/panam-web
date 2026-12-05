import "fake-indexeddb/auto";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { sortedStringify } from "../src/data/backup/json";
import { importV2Backup } from "../src/data/backup/restore";
import { exportV2Backup } from "../src/data/backup/v2";
import { MIGRATION_CHUNK_BYTES, migrationProgress } from "../src/data/cloud/migration";
import { checkpointSchema, pullSchema } from "../src/data/cloud/sync";
import {
  validateWorkspace,
  workspaceReport,
  workspaceText,
  type Workspace,
} from "../src/data/cloud/workspace";
import { ALL_STORES, PanamDatabase } from "../src/data/db/schema";
import { recordCardPayment } from "../src/data/repositories/card-payment-commands";
import {
  captureWorkspace,
  cloudWorkspaceName,
  hydrateWorkspace,
} from "../src/data/repositories/cloud-workspace";
import { scanAmounts, scanEventsDrift, scanOrphans } from "../src/data/repositories/integrity";
import { createRepoContext } from "../src/data/repositories/run";
import {
  archivePrefix,
  checkpointKey,
  parkedPrefix,
  queuePrefix,
  type QueuedCommand,
} from "../src/data/repositories/sync-outbox";
import { runUnitOfWork, unitOfWorkFor } from "../src/data/repositories/unit-of-work";
import { syncWorkspace } from "../src/data/repositories/workspace-sync";
import { createTestDatabase } from "../src/data/testing/harness";
import { pool, withOwner } from "./db";
import { backendEnvironment } from "./env";
import { createApi } from "./index";
import { digest, lockWorkspace, workspaceCheckpoint } from "./workspace";

const branch = "br-icy-star-biwr5ffz";
const origin = "https://panam-b2-rollback.invalid";
const now = 1_772_000_000_000;
const image =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZkAAAAASUVORK5CYII=";
const signal = new AbortController().signal;
const receiptSchema = z.object({ id: z.uuid(), digest: z.string(), reconciled: z.literal(true) });
const downloadedSchema = z.object({
  ownerId: z.uuid(),
  digest: z.string(),
  checkpoint: checkpointSchema,
  workspace: z.unknown(),
});
const ackSchema = z.object({ acknowledged: checkpointSchema });

function sealedFiles(dir: string) {
  const key = randomBytes(32);
  return {
    async save(name: string, contents: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(contents, "utf8"), cipher.final()]);
      await writeFile(join(dir, name), Buffer.concat([iv, cipher.getAuthTag(), body]), {
        flag: "wx",
        mode: 0o600,
      });
    },
    async read(name: string) {
      const bytes = await readFile(join(dir, name));
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(
        "utf8",
      );
    },
  };
}

describe.skipIf(process.env.PANAM_B2_ROLLBACK_TEST !== "true")(
  "B2 isolated post-publication rollback",
  () => {
    it("restores an independent checkpoint and reconciles committed and pending operations exactly once", async () => {
      const url = new URL(process.env.PANAM_DATABASE_URL!);
      if (
        process.env.NEON_BRANCH_ID !== branch ||
        url.hostname !== "ep-aged-base-bi0o99fr-pooler.c-5.ap-southeast-1.aws.neon.tech" ||
        url.pathname !== "/panam_b1_dev" ||
        !process.env.AWS_ENDPOINT_URL_S3?.startsWith(`https://${branch}.storage.`)
      )
        throw new Error("Use the existing synthetic-only Neon workspace settings.");

      const env = backendEnvironment({
        ...process.env,
        APP_ORIGIN: origin,
        BETTER_AUTH_URL: origin,
      });
      const api = createApi(env);
      const db = pool(env.PANAM_DATABASE_URL);
      const original = await createTestDatabase();
      const restored = await createTestDatabase();
      const directory = await mkdtemp(".env.b2-rollback-");
      const files = sealedFiles(directory);
      const caches: PanamDatabase[] = [];

      function transport(cookie = "", ownerId = ""): typeof fetch {
        return (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set("origin", origin);
          if (cookie) headers.set("cookie", cookie);
          if (!headers.has("x-panam-workspace-owner") && ownerId)
            headers.set("x-panam-workspace-owner", ownerId);
          return api.fetch(new Request(origin + String(input), { ...init, headers }));
        };
      }

      async function guest() {
        const login = await transport()("/api/auth/sign-in/anonymous", { method: "POST" });
        expect(login.status).toBe(204);
        const cookie = login.headers
          .getSetCookie()
          .find((item) => item.includes("session_token="))!
          .split(";")[0]!;
        const session = await transport(cookie)("/api/session");
        expect(session.status).toBe(200);
        const { ownerId } = z.object({ ownerId: z.uuid() }).parse(await session.json());
        return { ownerId, request: transport(cookie, ownerId) };
      }

      function post(value: object): RequestInit {
        return {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(value),
        };
      }

      async function publish(request: typeof fetch, snapshot: Workspace) {
        const bytes = new TextEncoder().encode(workspaceText(snapshot));
        const hash = digest(Buffer.from(bytes));
        const root = "/api/workspace/migration";
        const stage = await request(root + "/start", post({ digest: hash, bytes: bytes.length }));
        expect(stage.status).toBe(200);
        const state = migrationProgress
          .extend({ committed: receiptSchema.optional() })
          .parse(await stage.json());
        if (!state.committed) {
          expect(bytes.length).toBeLessThanOrEqual(MIGRATION_CHUNK_BYTES);
          const chunk = await request(`${root}/${hash}/chunks/0`, {
            method: "POST",
            headers: { "x-panam-chunk-sha256": hash },
            body: bytes,
          });
          expect(chunk.status).toBe(200);
        }
        const response = await request(`${root}/${hash}/publish`, { method: "POST" });
        expect(response.status).toBe(200);
        const receipt = receiptSchema.parse(await response.json());
        if (state.committed) expect(receipt).toEqual(state.committed);
        return receipt;
      }

      async function download(request: typeof fetch) {
        const response = await request("/api/workspace");
        expect(response.status).toBe(200);
        const data = downloadedSchema.parse(await response.json());
        const workspace = validateWorkspace(data.workspace);
        expect(digest(workspaceText(workspace))).toBe(data.digest);
        return { ...data, workspace };
      }

      function open(ownerId: string) {
        const cache = new PanamDatabase(cloudWorkspaceName(ownerId));
        caches.push(cache);
        return createRepoContext(cache, { now: () => now });
      }

      async function capturePending(cache: PanamDatabase) {
        return cache.transaction("r", [...ALL_STORES], async () => ({
          checkpoint: checkpointSchema.parse((await cache.meta.get(checkpointKey))?.value),
          optimistic: await captureWorkspace(createRepoContext(cache)),
          entries: (await cache.meta.toArray()).filter(({ key }) =>
            [queuePrefix, parkedPrefix, archivePrefix].some((prefix) => key.startsWith(prefix)),
          ),
        }));
      }

      try {
        const source = await guest();
        const recovery = await guest();
        expect(recovery.ownerId).not.toBe(source.ownerId);
        const { bank, card } = await runUnitOfWork(
          createRepoContext(original.db, { now: () => now }),
          async (uow) => {
            const bank = await uow.accounts.create({
              name: "Synthetic bank",
              type: "bank",
              balanceMinor: 100_000,
              logoImage: image,
            });
            const card = await uow.accounts.create({
              name: "Synthetic credit card",
              type: "creditCard",
              balanceMinor: 30_000,
            });
            await uow.settings.update({ salaryDay: 11, upiLogos: { Synthetic: image } });
            return { bank, card };
          },
        );
        await original.db.importBatches.add({
          id: "rollback-batch",
          kind: "statement",
          status: "review",
          createdAt: now,
          sourceLabel: "Synthetic review history",
        });
        const backupOptions = { deviceId: "rollback-fixture", now };
        const portable = await exportV2Backup(original.db, backupOptions);
        const baseline = await captureWorkspace(createRepoContext(original.db));
        await files.save("pre-migration.v2.enc", portable);
        await files.save("pre-migration.workspace.enc", workspaceText(baseline));

        const originalReceipt = await publish(source.request, baseline);
        const initial = await download(source.request);
        expect(initial.digest).toBe(originalReceipt.digest);
        expect(initial.checkpoint.revision).toBe(0);
        expect(workspaceText(initial.workspace)).toBe(workspaceText(baseline));
        await hydrateWorkspace(
          source.ownerId,
          initial.workspace,
          initial.digest,
          initial.checkpoint,
        );
        const live = open(source.ownerId);
        const uow = unitOfWorkFor(live.db, { now: () => now });
        await uow.settings.update({ salaryDay: 17, amountsHidden: true });
        expect(await syncWorkspace(live, source.ownerId, signal, source.request)).toBe("synced");

        async function pay(amountMinor: number) {
          const result = await recordCardPayment(live, {
            type: "billPayment",
            amountMinor,
            date: "2026-02-25",
            note: "Synthetic repayment",
            cardId: card.id,
            sourceAccountId: bank.id,
            occurredAt: now,
          });
          expect(result.ok).toBe(true);
        }

        await pay(10_000);
        let lostRequest: unknown;
        const disconnected: typeof fetch = async (path, init) => {
          expect(path).toBe("/api/sync/push");
          const result = await source.request(path, init);
          expect(result.status).toBe(200);
          expect(ackSchema.parse(await result.json()).acknowledged.revision).toBe(2);
          lostRequest = JSON.parse(String(init?.body));
          throw new Error("Simulated post-publication outage after a committed payment");
        };
        await expect(syncWorkspace(live, source.ownerId, signal, disconnected)).rejects.toThrow(
          "post-publication outage",
        );
        await pay(5_000);
        live.db.close();
        const restarted = open(source.ownerId);

        const frozen = await download(source.request);
        expect(frozen.checkpoint.revision).toBe(2);
        const journalResponse = await source.request(
          `/api/sync/pull?epoch=${initial.checkpoint.epoch}&after=0`,
        );
        expect(journalResponse.status).toBe(200);
        const journal = pullSchema.parse(await journalResponse.json());
        expect(journal.commits.map(({ revision }) => revision)).toEqual([1, 2]);
        expect(journal.more).toBe(false);

        const stale = {
          ...baseline,
          backup: { ...baseline.backup, settings: { ...baseline.backup.settings, salaryDay: 1 } },
        };
        expect((await source.request("/api/workspace", post(stale))).status).toBe(409);
        expect(await publish(source.request, baseline)).toEqual(originalReceipt);
        expect((await download(source.request)).digest).toBe(frozen.digest);

        await withOwner(db, source.ownerId, async (client) => {
          await lockWorkspace(client, source.ownerId);
          const freeze = await workspaceCheckpoint(client, originalReceipt.id);
          expect(freeze).toEqual(frozen.checkpoint);
          await withOwner(db, source.ownerId, async (second) => {
            const { rows } = await second.query<{ acquired: boolean }>(
              "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 204209)) AS acquired",
              [source.ownerId],
            );
            expect(rows[0]?.acquired).toBe(false);
          });

          const pending = await capturePending(restarted.db);
          expect(pending.checkpoint.revision).toBe(1);
          expect(pending.entries).toHaveLength(2);
          const commands = pending.entries.map(({ value }) => value as QueuedCommand);
          const [unacknowledged, offlineOnly] = commands;
          expect(unacknowledged?.base).toEqual(pending.checkpoint);
          expect(offlineOnly?.base).toBeUndefined();
          const receipt = await client.query<{ fingerprint: string; sequence: string }>(
            "SELECT encode(request_sha256,'hex') AS fingerprint,sequence FROM panam.command_receipts WHERE id=$1",
            [unacknowledged!.id],
          );
          expect(receipt.rows).toEqual([
            { fingerprint: digest(sortedStringify(lostRequest)), sequence: "2" },
          ]);
          expect(
            (
              await client.query("SELECT 1 FROM panam.command_receipts WHERE id=$1", [
                offlineOnly!.id,
              ])
            ).rowCount,
          ).toBe(0);

          await files.save("frozen-cloud.enc", JSON.stringify({ ...frozen, journal }));
          await files.save("frozen-device.enc", sortedStringify(pending));
          expect(await files.read("frozen-device.enc")).toBe(sortedStringify(pending));

          expect((await recovery.request("/api/workspace")).status).toBe(404);
          expect(
            (
              await recovery.request(`/api/sync/pull?epoch=${initial.checkpoint.epoch}&after=0`, {
                headers: { "x-panam-workspace-owner": source.ownerId },
              })
            ).status,
          ).toBe(409);
          const media = await client.query<{ id: string }>(
            "SELECT id FROM panam.objects WHERE purpose='artwork'",
          );
          expect(media.rows.length).toBeGreaterThan(0);
          expect((await recovery.request(`/api/objects/${media.rows[0]!.id}`)).status).toBe(404);

          // Restore only to an empty recovery owner. The original published epoch stays frozen.
          expect(
            (
              await importV2Backup(
                restored.db,
                JSON.parse(await files.read("pre-migration.v2.enc")),
              )
            ).ok,
          ).toBe(true);
          expect(await exportV2Backup(restored.db, backupOptions)).toBe(portable);
          const checkpoint = validateWorkspace(
            JSON.parse(await files.read("pre-migration.workspace.enc")),
          );
          const newReceipt = await publish(recovery.request, checkpoint);
          expect(newReceipt.id).not.toBe(originalReceipt.id);
          expect(newReceipt.digest).toBe(originalReceipt.digest);

          // Explicit rehearsal choices: replay both committed revisions, including the lost ACK,
          // once from the journal. Verify the unsent payment's preimages, then replay it once.
          const cloudEvidence = downloadedSchema
            .extend({ journal: pullSchema })
            .parse(JSON.parse(await files.read("frozen-cloud.enc")));
          const frozenWorkspace = validateWorkspace(cloudEvidence.workspace);
          let recovered = await download(recovery.request);
          for (const commit of cloudEvidence.journal.commits) {
            const request = post({
              version: 1,
              id: randomUUID(),
              base: recovered.checkpoint,
              changes: commit.changes,
            });
            const result = await recovery.request("/api/sync/push", request);
            expect(result.status).toBe(200);
            expect(ackSchema.parse(await result.json()).acknowledged.revision).toBe(
              commit.revision,
            );
            recovered = await download(recovery.request);
          }
          expect(workspaceText(recovered.workspace)).toBe(workspaceText(frozenWorkspace));
          expect(recovered.digest).toBe(frozen.digest);

          await hydrateWorkspace(
            recovery.ownerId,
            recovered.workspace,
            recovered.digest,
            recovered.checkpoint,
          );
          const target = open(recovery.ownerId);
          const deviceEvidence = JSON.parse(
            await files.read("frozen-device.enc"),
          ) as typeof pending;
          const approved = deviceEvidence.entries
            .map(({ value }) => value as QueuedCommand)
            .find(({ id }) => id === offlineOnly!.id)!;
          expect(approved.before?.length).toBe(approved.changes.length);
          for (const preimage of approved.before!) {
            const current: unknown = await target.db.table(preimage.store).get(preimage.id);
            expect(sortedStringify(current ?? null)).toBe(sortedStringify(preimage.row));
          }
          const request = post({
            version: 1,
            id: approved.id,
            base: recovered.checkpoint,
            changes: approved.changes,
          });
          const forwarded = await recovery.request("/api/sync/push", request);
          expect(forwarded.status).toBe(200);
          const forwardedReceipt = ackSchema.parse(await forwarded.json());
          expect(forwardedReceipt.acknowledged.revision).toBe(3);
          const retry = await recovery.request("/api/sync/push", request);
          expect(retry.status).toBe(200);
          expect(await retry.json()).toEqual(forwardedReceipt);
          expect(await publish(recovery.request, checkpoint)).toEqual(newReceipt);
          expect(await syncWorkspace(target, recovery.ownerId, signal, recovery.request)).toBe(
            "synced",
          );

          const result = await download(recovery.request);
          const optimistic = validateWorkspace(deviceEvidence.optimistic);
          expect(workspaceText(result.workspace)).toBe(workspaceText(optimistic));
          expect(workspaceText(await captureWorkspace(target))).toBe(workspaceText(optimistic));
          expect(workspaceReport(result.workspace)).toEqual(workspaceReport(optimistic));
          expect((await target.db.accounts.get(bank.id))?.balanceMinor).toBe(85_000);
          expect((await target.db.accounts.get(card.id))?.balanceMinor).toBe(15_000);
          expect((await target.db.accounts.get(bank.id))?.logoImage).toBe(image);
          expect(await target.db.settings.get("app")).toMatchObject({
            salaryDay: 17,
            amountsHidden: true,
            upiLogos: { Synthetic: image },
          });
          expect(await target.db.cardPayments.count()).toBe(2);
          expect(await target.db.transactions.count()).toBe(2);
          expect(await scanOrphans(target.db)).toEqual([]);
          expect(await scanAmounts(target.db)).toEqual([]);
          expect(await scanEventsDrift(target)).toMatchObject({ missing: [], extra: [] });
          expect(await capturePending(restarted.db)).toEqual(pending);
        });

        expect((await download(source.request)).digest).toBe(frozen.digest);
        expect(await exportV2Backup(original.db, backupOptions)).toBe(portable);
        expect(workspaceText(await captureWorkspace(createRepoContext(original.db)))).toBe(
          workspaceText(baseline),
        );
        expect(await files.read("pre-migration.v2.enc")).toBe(portable);
        expect(await files.read("pre-migration.workspace.enc")).toBe(workspaceText(baseline));
      } finally {
        for (const cache of caches) cache.close();
        await original.destroy();
        await restored.destroy();
        await api.close();
        await db.end();
        await rm(directory, { recursive: true, force: true });
      }
    }, 150_000);
  },
);
