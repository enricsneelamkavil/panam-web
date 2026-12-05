import "fake-indexeddb/auto";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { MIGRATION_CHUNK_BYTES } from "../src/data/cloud/migration";
import { workspaceText } from "../src/data/cloud/workspace";
import { captureWorkspace } from "../src/data/repositories/cloud-workspace";
import { createRepoContext } from "../src/data/repositories/run";
import { createTestDatabase } from "../src/data/testing/harness";
import { backendEnvironment } from "./env";
import { pool, withOwner } from "./db";
import { createApi } from "./index";
import { stagedMigration } from "./staged-migration";
import { unitOfWorkFor } from "../src/data/repositories/unit-of-work";
import { digest, parseArtwork } from "./workspace";

describe.skipIf(process.env.PANAM_B23_LIVE_TEST !== "true")(
  "B2.3 staged synthetic migration",
  () => {
    it("resumes a snapshot above 4 MiB and publishes once", async () => {
      if (process.env.NEON_BRANCH_ID !== "br-icy-star-biwr5ffz")
        throw new Error("Use isolated Neon.");
      const origin = "https://panam-b23-staged.invalid";
      const env = backendEnvironment({
        ...process.env,
        APP_ORIGIN: origin,
        BETTER_AUTH_URL: origin,
      });
      const api = createApi(env);
      const db = pool(env.PANAM_DATABASE_URL);
      const storage = new S3Client({
        endpoint: env.AWS_ENDPOINT_URL_S3,
        region: env.AWS_REGION,
        forcePathStyle: true,
        credentials: {
          accessKeyId: env.AWS_ACCESS_KEY_ID,
          secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        },
      });
      const fixture = await createTestDatabase();
      async function guest() {
        const response = await api.fetch(
          new Request(origin + "/api/auth/sign-in/anonymous", {
            method: "POST",
            headers: { origin },
          }),
        );
        expect(response.status).toBe(204);
        const cookie = response.headers
          .getSetCookie()
          .find((item) => item.includes("session_token="))!
          .split(";")[0]!;
        const session = await api.fetch(
          new Request(origin + "/api/session", { headers: { cookie } }),
        );
        const { ownerId } = (await session.json()) as { ownerId: string };
        return { ownerId, cookie };
      }
      try {
        const owner = await guest();
        const other = await guest();
        const call = (
          path: string,
          body?: BodyInit,
          headers?: Record<string, string>,
          cookie = owner.cookie,
        ) =>
          api.fetch(
            new Request(origin + path, {
              method: body === undefined ? "GET" : "POST",
              headers: { origin, cookie, "x-panam-workspace-owner": owner.ownerId, ...headers },
              ...(body === undefined ? {} : { body }),
            }),
          );
        const artwork =
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZkAAAAASUVORK5CYII=";
        await unitOfWorkFor(fixture.db).accounts.create({
          name: "Artwork fixture",
          type: "bank",
          balanceMinor: 12345,
          logoImage: artwork,
        });
        const snapshot = await captureWorkspace(createRepoContext(fixture.db));
        snapshot.importBatches.push({
          id: "synthetic-import",
          kind: "statement",
          status: "review",
          createdAt: 1,
          sourceLabel: "Synthetic",
        });
        for (let i = 0; i < 18; i++)
          snapshot.importCandidates.push({
            id: `sample-${String(i).padStart(2, "0")}`,
            batchId: "synthetic-import",
            kind: "statementLine",
            status: "pending",
            createdAt: 1,
            fingerprint: `line-${i}`,
            payload: { text: "a".repeat(250_000) },
          });
        const bytes = new TextEncoder().encode(workspaceText(snapshot));
        expect(bytes.byteLength).toBeGreaterThan(4 * 1024 * 1024);
        const hash = digest(Buffer.from(bytes));
        const root = "/api/workspace/migration";
        const manifest = JSON.stringify({ digest: hash, bytes: bytes.length });
        expect(await (await call(root + "/start", manifest)).json()).toEqual({ received: [] });
        expect((await call(root + "/start", manifest, {}, other.cookie)).status).toBe(409);
        async function upload(ordinal: number) {
          const body = bytes.slice(
            ordinal * MIGRATION_CHUNK_BYTES,
            (ordinal + 1) * MIGRATION_CHUNK_BYTES,
          );
          return call(`${root}/${hash}/chunks/${ordinal}`, body, {
            "x-panam-chunk-sha256": digest(Buffer.from(body)),
          });
        }
        expect((await upload(0)).status).toBe(200);
        expect((await upload(0)).status).toBe(200);
        expect((await call(`${root}/${hash}/publish`, "")).status).toBe(409);
        expect((await call("/api/workspace")).status).toBe(404);
        expect(await (await call(root + "/start", manifest)).json()).toEqual({ received: [0] });
        for (let i = 1; i < Math.ceil(bytes.length / MIGRATION_CHUNK_BYTES); i++)
          expect((await upload(i)).status).toBe(200);
        const published = await call(`${root}/${hash}/publish`, "");
        expect(published.status, await published.clone().text()).toBe(200);
        const receipt = await published.json();
        expect(await (await call(`${root}/${hash}/publish`, "")).json()).toEqual(receipt);
        const readback = await (await call("/api/workspace")).json();
        expect(readback).toMatchObject({ digest: hash, checkpoint: { revision: 0 } });
        expect(readback.workspace.importCandidates).toHaveLength(18);
        expect(readback.workspace.backup.accounts[0].logoImage).toBe(artwork);

        const bucket = env.PANAM_PRIVATE_BUCKET;
        const orphan = `${owner.ownerId}/initial/${hash}/${"0".repeat(64)}.png`;
        const foreign = `${other.ownerId}/initial/${hash}/${"0".repeat(64)}.png`;
        const live = `${owner.ownerId}/initial/${hash}/${parseArtwork(artwork).hash}.png`;
        for (const Key of [orphan, foreign])
          await storage.send(
            new PutObjectCommand({ Bucket: bucket, Key, Body: parseArtwork(artwork).bytes }),
          );
        const list = vi.spyOn(storage, "send").mockImplementationOnce(
          () =>
            Promise.resolve({
              Contents: [orphan, foreign, live].map((Key) => ({ Key, LastModified: new Date(0) })),
            }) as unknown as ReturnType<S3Client["send"]>,
        );
        try {
          const cleanup = await stagedMigration(db, { client: storage, bucket }).cleanup(
            owner.ownerId,
            "initial",
          );
          expect(cleanup).toMatchObject({ removed: 1 });
        } finally {
          list.mockRestore();
        }
        await expect(
          storage.send(new GetObjectCommand({ Bucket: bucket, Key: orphan })),
        ).rejects.toThrow();
        for (const Key of [live, foreign]) {
          const preserved = await storage.send(new GetObjectCommand({ Bucket: bucket, Key }));
          expect(await preserved.Body?.transformToByteArray()).toEqual(
            new Uint8Array(parseArtwork(artwork).bytes),
          );
        }

        const otherHeaders = { "x-panam-workspace-owner": other.ownerId };
        expect((await call(root + "/start", manifest, otherHeaders, other.cookie)).status).toBe(
          200,
        );
        await withOwner(db, other.ownerId, (client) =>
          client.query(
            "UPDATE panam.migration_uploads SET touched_at=now() - interval '8 days' WHERE owner_id=$1",
            [other.ownerId],
          ),
        );
        const expired = await call(root + "/cleanup/sync", "", otherHeaders, other.cookie);
        expect(expired.status).toBe(200);
        expect(await expired.json()).toMatchObject({ expired: 1 });
      } finally {
        storage.destroy();
        await db.end();
        await fixture.destroy();
        await api.close();
      }
    }, 120_000);
  },
);
