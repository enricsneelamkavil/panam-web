import type { Pool, PoolClient } from "pg";
import { DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";

import {
  MIGRATION_CHUNK_BYTES,
  migrationDigest,
  migrationManifest,
} from "../src/data/cloud/migration";
import { validateWorkspace, workspaceText } from "../src/data/cloud/workspace";
import { HttpError } from "./auth";
import { withOwner } from "./db";
import {
  digest,
  lockWorkspace,
  publishWorkspace,
  readBoundedBody,
  receipt,
  type Storage,
} from "./workspace";

async function readManifest(client: PoolClient, owner: string) {
  const { rows } = await client.query<{ digest: string; byte_length: number }>(
    "SELECT digest,byte_length FROM panam.migration_uploads WHERE owner_id=$1",
    [owner],
  );
  return rows[0];
}

async function clearExpired(client: PoolClient, owner: string) {
  const result = await client.query(
    "DELETE FROM panam.migration_uploads WHERE owner_id=$1 AND touched_at < now() - interval '7 days'",
    [owner],
  );
  return result.rowCount ?? 0;
}

export function stagedMigration(db: Pool, storage: Storage) {
  function locked<T>(owner: string, work: (client: PoolClient) => Promise<T>) {
    return withOwner(db, owner, async (client) => {
      await lockWorkspace(client, owner);
      return work(client);
    });
  }

  return {
    async start(owner: string, request: Request) {
      const input = migrationManifest.safeParse(
        await readBoundedBody(request, 1024).then((body) => {
          try {
            return JSON.parse(body.toString("utf8")) as unknown;
          } catch {
            return null;
          }
        }),
      );
      if (!input.success) throw new HttpError(400, "Invalid migration manifest.");
      const manifest = input.data;
      return locked(owner, async (client) => {
        const committed = await receipt(client);
        if (committed) {
          if (committed.digest !== manifest.digest)
            throw new HttpError(409, "A different workspace is already published.");
          return { received: [], committed: { ...committed, reconciled: true } };
        }
        await clearExpired(client, owner);
        const staged = await readManifest(client, owner);
        if (staged?.digest === manifest.digest && staged.byte_length !== manifest.bytes)
          throw new HttpError(409, "The staged snapshot size differs.");
        // One staging slot per owner. Starting a different confirmed snapshot supersedes it.
        if (staged && staged.digest !== manifest.digest)
          await client.query("DELETE FROM panam.migration_uploads WHERE owner_id=$1", [owner]);
        await client.query(
          `INSERT INTO panam.migration_uploads (owner_id,digest,byte_length) VALUES ($1,$2,$3)
           ON CONFLICT (owner_id) DO UPDATE SET touched_at=now()`,
          [owner, manifest.digest, manifest.bytes],
        );
        const { rows } = await client.query<{ ordinal: number }>(
          "SELECT ordinal FROM panam.migration_chunks WHERE owner_id=$1 ORDER BY ordinal",
          [owner],
        );
        return { received: rows.map(({ ordinal }) => ordinal) };
      });
    },
    async chunk(owner: string, request: Request, rawDigest: string, ordinal: number) {
      const chunkDigest = request.headers.get("x-panam-chunk-sha256");
      if (
        !migrationDigest.safeParse(chunkDigest).success ||
        !migrationDigest.safeParse(rawDigest).success ||
        !Number.isSafeInteger(ordinal) ||
        ordinal < 0
      )
        throw new HttpError(400, "Invalid migration chunk.");
      const bytes = await readBoundedBody(request, MIGRATION_CHUNK_BYTES);
      if (digest(bytes) !== chunkDigest)
        throw new HttpError(400, "Migration chunk checksum failed.");
      return locked(owner, async (client) => {
        const staged = await readManifest(client, owner);
        if (staged?.digest !== rawDigest)
          throw new HttpError(409, "Open the migration preview again.");
        const expected = Math.min(
          MIGRATION_CHUNK_BYTES,
          staged.byte_length - ordinal * MIGRATION_CHUNK_BYTES,
        );
        if (expected <= 0 || expected !== bytes.length)
          throw new HttpError(400, "Invalid migration chunk size.");
        const previous = await client.query<{ bytes: Buffer }>(
          "SELECT bytes FROM panam.migration_chunks WHERE owner_id=$1 AND ordinal=$2",
          [owner, ordinal],
        );
        if (previous.rows[0] && !previous.rows[0].bytes.equals(bytes))
          throw new HttpError(409, "A different chunk already occupies that position.");
        if (!previous.rows[0]) {
          // B5.4b.1 temporary-upload quota (existing `migration_chunks`; retry/dup no extra charge; under lockWorkspace; no schema; no provider double-count)
          const { assertStorageQuota } = await import("./storage-quota");
          await assertStorageQuota(client, owner, { temporaryBytes: bytes.length });
          await client.query(
            "INSERT INTO panam.migration_chunks (owner_id,ordinal,bytes) VALUES ($1,$2,$3)",
            [owner, ordinal, bytes],
          );
        }
        await client.query(
          "UPDATE panam.migration_uploads SET touched_at=now() WHERE owner_id=$1",
          [owner],
        );
        return { received: ordinal };
      });
    },
    async publish(owner: string, manifest: string) {
      if (!migrationDigest.safeParse(manifest).success)
        throw new HttpError(400, "Invalid migration digest.");
      return locked(owner, async (client) => {
        const committed = await receipt(client);
        if (committed) {
          if (committed.digest !== manifest)
            throw new HttpError(409, "A different workspace is already published.");
          return { ...committed, reconciled: true };
        }
        const staged = await readManifest(client, owner);
        if (staged?.digest !== manifest)
          throw new HttpError(409, "Open the migration preview again.");
        const { rows } = await client.query<{ bytes: Buffer }>(
          "SELECT bytes FROM panam.migration_chunks WHERE owner_id=$1 ORDER BY ordinal",
          [owner],
        );
        const bytes = Buffer.concat(rows.map((row) => row.bytes));
        if (bytes.length !== staged.byte_length || digest(bytes) !== manifest)
          throw new HttpError(409, "The migration upload is incomplete or damaged.");
        const workspace = (() => {
          try {
            return validateWorkspace(JSON.parse(bytes.toString("utf8")));
          } catch {
            throw new HttpError(400, "The staged workspace failed validation.");
          }
        })();
        if (digest(workspaceText(workspace)) !== manifest)
          throw new HttpError(400, "The staged workspace is not canonical.");
        const result = await publishWorkspace(client, storage, owner, workspace);
        await client.query("DELETE FROM panam.migration_uploads WHERE owner_id=$1", [owner]);
        return result;
      });
    },
    async cleanup(owner: string, prefix: "initial" | "sync", cursor?: string) {
      const collected = await locked(owner, async (client) => {
        const expired = await clearExpired(client, owner);
        const page = await storage.client.send(
          new ListObjectsV2Command({
            Bucket: storage.bucket,
            Prefix: `${owner}/${prefix}/`,
            MaxKeys: 25,
            ...(cursor ? { ContinuationToken: cursor } : {}),
          }),
        );
        const pattern =
          prefix === "initial"
            ? /^[a-f0-9]{64}\/[a-f0-9]{64}\.(png|webp)$/
            : /^[a-f0-9]{64}\.(png|webp)$/;
        const candidates: string[] = [];
        const path = `${owner}/${prefix}/`;
        for (const { Key, LastModified } of page.Contents ?? []) {
          if (
            !Key?.startsWith(path) ||
            !pattern.test(Key.slice(path.length)) ||
            !LastModified ||
            !Number.isFinite(LastModified.getTime()) ||
            Date.now() - LastModified.getTime() < 24 * 60 * 60 * 1000
          )
            continue;
          const object = await client.query<{ id: string; protected: boolean }>(
            `SELECT o.id,
               (o.purpose <> 'artwork'
                OR EXISTS (SELECT 1 FROM panam.account_artwork a WHERE a.owner_id=$1 AND a.object_id=o.id)
                OR EXISTS (SELECT 1 FROM panam.upi_logos l WHERE l.owner_id=$1 AND l.object_id=o.id)
                OR EXISTS (SELECT 1 FROM panam.source_documents d WHERE d.owner_id=$1 AND d.object_id=o.id)
                OR EXISTS (SELECT 1 FROM panam.sync_changes c WHERE c.owner_id=$1 AND
                  jsonb_path_exists(c.changes, '$.** ? (@ == $id)', jsonb_build_object('id', o.id::text))))
                  AS protected
             FROM panam.objects o WHERE o.owner_id=$1 AND o.object_key=$2`,
            [owner, Key],
          );
          if (object.rows[0]?.protected) continue;
          // The owner lock excludes publishers. FK checks run before deleting the object.
          if (object.rows[0])
            await client.query("DELETE FROM panam.objects WHERE owner_id=$1 AND object_key=$2", [
              owner,
              Key,
            ]);
          candidates.push(Key);
        }
        return { expired, candidates, next: page.NextContinuationToken ?? null };
      });

      // Commit metadata removal before touching storage. Recheck under the owner
      // lock so a retry or publisher that reused a content key wins safely.
      return locked(owner, async (client) => {
        let removed = 0;
        for (const Key of collected.candidates) {
          const current = await client.query(
            "SELECT 1 FROM panam.objects WHERE owner_id=$1 AND object_key=$2",
            [owner, Key],
          );
          if (current.rowCount) continue;
          await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key }));
          removed++;
        }
        return { expired: collected.expired, removed, next: collected.next };
      });
    },
  };
}
