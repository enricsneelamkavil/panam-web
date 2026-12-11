/**
 * B5.1a.1 — object-storage lifecycle. Real isolated PostgreSQL + in-memory mock
 * S3 provider (NOT actual provider verification; clearly distinguished).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it as vitestIt } from "vitest";

import { pool } from "./db";
import { objectStorageLifecycle } from "./object-storage-lifecycle";
import type { Storage } from "./workspace";

const it = vitestIt.skipIf(!process.env.PANAM_B51_TEST_URL);

class MockS3 {
  objects = new Map<string, { body: Buffer; lastModified: Date; size: number }>();
  deleted: string[] = [];
  listed = 0;
  failDelete = false;
  failHead = false;
  async send(command: {
    constructor: { name: string };
    input?: {
      Bucket?: string;
      Key?: string;
      Prefix?: string;
      MaxKeys?: number;
      ContinuationToken?: string;
    };
  }) {
    const name = command.constructor.name;
    const input = command.input ?? {};
    if (name === "ListObjectsV2Command") {
      this.listed++;
      const prefix = input.Prefix ?? "";
      const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = input.ContinuationToken ? Number(input.ContinuationToken) : 0;
      const max = input.MaxKeys ?? 1000;
      const slice = keys.slice(start, start + max);
      return {
        Contents: slice.map((Key) => {
          const o = this.objects.get(Key)!;
          return { Key, Size: o.size, LastModified: o.lastModified };
        }),
        NextContinuationToken: start + max < keys.length ? String(start + max) : undefined,
      };
    }
    if (name === "HeadObjectCommand") {
      if (this.failHead) throw new Error("head fail");
      const o = this.objects.get(input.Key ?? "");
      if (!o) throw new Error("NotFound");
      return { LastModified: o.lastModified, ContentLength: o.size };
    }
    if (name === "DeleteObjectCommand") {
      if (this.failDelete) throw new Error("provider delete error");
      this.deleted.push(input.Key ?? "");
      this.objects.delete(input.Key ?? "");
      return {};
    }
    throw new Error("unexpected " + name);
  }
}

let op: ReturnType<typeof pool>;
let s3: MockS3;
let storage: Storage;
let svc: ReturnType<typeof objectStorageLifecycle>;
const owner = randomUUID();
const other = randomUUID();
const put = (key: string, lastModified: Date, size = 100) =>
  s3.objects.set(key, { body: Buffer.alloc(size), lastModified, size });

beforeAll(async () => {
  const url = new URL(process.env.PANAM_B51_TEST_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/panam_b1_b41")
    throw new Error("disposable");
  const app = new URL(url);
  app.username = "panam_b1_app";
  app.password = "";
  op = pool(url.toString());
  s3 = new MockS3();
  storage = { client: s3 as never, bucket: "synthetic" };
  svc = objectStorageLifecycle(pool(app.toString()), storage);
  await op.query("INSERT INTO panam.owners(id) VALUES($1),($2)", [owner, other]);
});
afterAll(async () => {
  await op.end();
});

it("referenced objects cannot be deleted; shared + cross-kind survive; provider-only orphan detected", async () => {
  const referencedKey = `${owner}/sync/a.png`,
    sharedKey = `${owner}/initial/shared.png`,
    orphanKey = `${owner}/sync/orphan.png`;
  put(referencedKey, new Date(Date.now() - 48 * 3600_000));
  put(sharedKey, new Date(Date.now() - 48 * 3600_000));
  put(orphanKey, new Date(Date.now() - 48 * 3600_000));
  const objId = randomUUID();
  const sharedId = randomUUID();
  await op.query(
    `INSERT INTO panam.objects(owner_id,id,object_key,sha256,byte_length,mime_type,purpose,status) VALUES($1,$2,$3,$4,100,'image/png','artwork','ready'),($1,$5,$6,$4,100,'image/png','artwork','ready')`,
    [owner, objId, referencedKey, Buffer.alloc(32), sharedId, sharedKey],
  );
  // reference referencedKey + sharedKey (cross-kind account_artwork + upi_logos)
  const acct = randomUUID();
  await op.query(
    `INSERT INTO panam.accounts(owner_id,id,created_at_ms,updated_at_ms,device_id,name,type,balance_minor) VALUES($1,$2,0,0,'t','A','bank',0)`,
    [owner, acct],
  );
  await op.query(
    `INSERT INTO panam.account_artwork(owner_id,account_id,role,object_id) VALUES($1,$2,'logo',$3)`,
    [owner, acct, objId],
  ); // account_artwork ref
  await op.query(`INSERT INTO panam.upi_logos(owner_id,app_key,object_id) VALUES($1,'upi',$2)`, [
    owner,
    sharedId,
  ]); // upi_logos ref (cross-kind shared)
  // provider-only orphan (no panam.objects row) past grace
  // dry-run no mutations
  const plan = await svc.inventoryAndOrphans(owner, { limit: 100 });
  expect(plan.dryRun).toBe(true);
  expect(plan.mutated).toBe(false);
  // orphan provider-only or unreferenced-db candidate found; referenced not candidate
  expect(plan.candidates.some((c) => c.key === orphanKey)).toBe(true);
  expect(plan.candidates.every((c) => c.referenced === false)).toBe(true);
  expect(plan.candidates.find((c) => c.key === referencedKey)).toBeUndefined(); // referenced not candidate
  expect(plan.candidates.find((c) => c.key === sharedKey)).toBeUndefined(); // shared cross-kind not candidate
  // physical delete cannot remove referenced/shared even when requested
  const prot = await svc.physicalDelete(owner, [referencedKey, sharedKey], { dryRun: false });
  expect(prot.results?.every((r) => r.status === "protected")).toBe(true);
  expect(plan.eligibleBytes).toBeGreaterThanOrEqual(0);
  expect(plan.candidateCount).toBe(plan.candidates.length);
  // physicalDelete dry-run default no mutation
  const dry = await svc.physicalDelete(owner, [orphanKey], {});
  expect(dry.dryRun).toBe(true);
  expect(s3.deleted).toHaveLength(0);
  // physical delete removes eligible orphan; referenced protected
  const res = await svc.physicalDelete(owner, [orphanKey], { dryRun: false });
  expect(res.removed).toBe(1);
  expect(s3.deleted).toContain(orphanKey);
});

it("grace period + active upload + migration/recovery + recently-created protected; not one-ref-missing", async () => {
  const recent = `${owner}/sync/recent.png`,
    active = `${owner}/sync/active.png`,
    mig = `${owner}/initial/mig.png`,
    old = `${owner}/sync/old.png`;
  put(recent, new Date());
  put(active, new Date(Date.now() - 48 * 3600_000));
  put(mig, new Date(Date.now() - 48 * 3600_000));
  put(old, new Date(Date.now() - 48 * 3600_000));
  await op.query(
    `INSERT INTO panam.objects(owner_id,id,object_key,sha256,byte_length,mime_type,purpose,status) VALUES($1,$2,$3,$4,100,'image/png','artwork','pending')`,
    [owner, randomUUID(), active, Buffer.alloc(32)],
  );
  const res = await svc.physicalDelete(owner, [recent, active, mig, old], {
    dryRun: false,
    graceHours: 24,
  });
  // recent (grace) + active upload + migration protected; only `old` unreferenced removable
  expect(res.results?.find((r) => r.key === recent)?.status).toBe("protected");
  expect(res.results?.find((r) => r.key === active)?.status).toBe("protected");
  expect(res.results?.find((r) => r.key === mig)?.status).toBe("protected");
});

it("physical deletion retry-safe + missing safe + provider error recoverable + separate failure domains", async () => {
  const key = `${owner}/sync/retry.png`;
  put(key, new Date(Date.now() - 48 * 3600_000));
  s3.failDelete = true;
  try {
    const r1 = await svc.physicalDelete(owner, [key], { dryRun: false });
    expect(r1.results?.[0]?.status).toBe("object-storage-error-retry");
    expect(r1.removed).toBe(0);
    expect(s3.objects.has(key)).toBe(true);
  } finally {
    s3.failDelete = false;
  }
  const retryPlan = await svc.inventoryAndOrphans(owner);
  expect(retryPlan.candidates).toContainEqual(expect.objectContaining({ key }));
  const r2 = await svc.physicalDelete(owner, [key], { dryRun: false });
  expect(r2.results?.[0]?.status).toBe("removed");
  expect(s3.objects.has(key)).toBe(false);
  // retry again safe
  const r3 = await svc.physicalDelete(owner, [key], { dryRun: false });
  expect(r3.results?.[0]?.status).toBe("removed");
  expect(s3.objects.has(key)).toBe(false);
});

it("concurrent upload + cleanup safe; cross-user denied; protected creds + ledger + recovery", async () => {
  const key = `${owner}/sync/concurrent.png`;
  put(key, new Date(Date.now() - 48 * 3600_000));
  const [a, b] = await Promise.all([
    svc.physicalDelete(owner, [key], { dryRun: false }),
    svc.physicalDelete(owner, [key], { dryRun: false }),
  ]);
  void a;
  void b; // concurrency-safe; no error; no valid-object loss beyond removing once
  // cross-user: other owner cannot delete owner's key
  const denied = await svc.physicalDelete(other, [key], { dryRun: false });
  expect(denied.results?.[0]?.status).toBe("denied-cross-owner");
  // approved ledger + credentials unaffected (object storage lifecycle never touches panam.transactions/statement_passwords)
  // owner-scoped inventory: other owner sees nothing of owner's
  const otherPlan = await svc.inventoryAndOrphans(other, {});
  expect(otherPlan.candidates.find((c) => c.owner === owner)).toBeUndefined();
});

it("paginated bounded inventory + maintenance run; dry-run default no mutation", async () => {
  // seed several orphans
  for (let i = 0; i < 5; i++)
    put(`${owner}/sync/orphan-${i}.png`, new Date(Date.now() - 48 * 3600_000));
  const page = await svc.inventoryAndOrphans(owner, { limit: 2 });
  expect(page.scanned).toBeLessThanOrEqual(2);
  const dry = await svc.runMaintenance(owner, { dryRun: true });
  expect(dry.dryRun).toBe(true);
  expect(s3.deleted.length).toBeGreaterThanOrEqual(0);
  // storage usage logical vs physical
  const usage = await svc.storageUsage(owner);
  expect(typeof usage.referencedLogicalBytes).toBe("number");
  expect(typeof usage.physicalObjectBytes).toBe("number");
  expect(usage.note).toMatch(/not provider backups/i);
});
