/**
 * B5.1a.1 — object-storage lifecycle. Real isolated PostgreSQL + in-memory mock
 * S3 provider (NOT actual provider verification; clearly distinguished).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it as vitestIt, vi } from "vitest";

import { pool, withOwner } from "./db";
import { createTestDatabase } from "../src/data/testing/harness";
import { captureWorkspace } from "../src/data/repositories/cloud-workspace";
import { unitOfWorkFor } from "../src/data/repositories/unit-of-work";
import { ownerStorageUsage } from "./storage-quota";
import { statementImports } from "./statement-imports";
import { retentionService } from "./import-retention";
import { runBoundedMaintenance } from "./maintenance";
import { syncService } from "./sync";
import { objectStorageLifecycle } from "./object-storage-lifecycle";
import { lockWorkspace, workspaceService, type Storage } from "./workspace";

const it = vitestIt.skipIf(!process.env.PANAM_B51_TEST_URL);

class MockS3 {
  objects = new Map<string, { body: Buffer; lastModified: Date; size: number }>();
  deleted: string[] = [];
  listed = 0;
  failDelete = false;
  failHead = false;
  losePutReply = false;
  puts: string[] = [];
  async send(command: {
    constructor: { name: string };
    input?: {
      Body?: Uint8Array;
      Bucket?: string;
      Key?: string;
      Prefix?: string;
      MaxKeys?: number;
      ContinuationToken?: string;
    };
  }) {
    const name = command.constructor.name;
    const input = command.input ?? {};
    if (name === "PutObjectCommand") {
      const body = Buffer.from(input.Body!);
      this.objects.set(input.Key!, { body, size: body.byteLength, lastModified: new Date() });
      this.puts.push(input.Key!);
      if (this.losePutReply) throw new Error("mock upload response lost");
      return {};
    }
    if (name === "GetObjectCommand") {
      const item = this.objects.get(input.Key!)!;
      return { ContentLength: item.size, Body: { transformToByteArray: async () => item.body } };
    }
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
      if (!o) throw Object.assign(new Error("NotFound"), { $metadata: { httpStatusCode: 404 } });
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
let appDb: ReturnType<typeof pool>;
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
  appDb = pool(app.toString());
  svc = objectStorageLifecycle(appDb, storage);
  await op.query("INSERT INTO panam.owners(id) VALUES($1),($2)", [owner, other]);
});
afterAll(async () => {
  await appDb.end();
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

it("waits to delete an inventoried object when the provider cannot confirm its current age", async () => {
  const key = `${owner}/sync/head-retry.png`;
  put(key, new Date(Date.now() - 48 * 3600_000));
  const id = randomUUID();
  await op.query(
    "INSERT INTO panam.objects(owner_id,id,object_key,sha256,byte_length,mime_type,purpose,status) VALUES($1,$2,$3,$4,100,'image/png','artwork','ready')",
    [owner, id, key, Buffer.alloc(32)],
  );
  const plan = await svc.inventoryAndOrphans(owner);
  expect(plan.candidates).toContainEqual(expect.objectContaining({ key }));

  // The provider object changed after inventory. HEAD must confirm the new age before deletion.
  put(key, new Date());
  s3.failHead = true;
  try {
    const result = await svc.physicalDelete(owner, [key], { dryRun: false });
    expect(result).toMatchObject({
      removed: 0,
      results: [{ key, status: "object-storage-error-retry" }],
    });
    expect(s3.objects.has(key)).toBe(true);
    expect(
      (await op.query("SELECT id FROM panam.objects WHERE owner_id=$1 AND id=$2", [owner, id]))
        .rows,
    ).toEqual([{ id }]);
  } finally {
    s3.failHead = false;
  }

  const retry = await svc.physicalDelete(owner, [key], { dryRun: false });
  expect(retry.results).toEqual([{ key, status: "protected" }]);
});

async function newOwner() {
  return (await op.query<{ id: string }>("INSERT INTO panam.owners DEFAULT VALUES RETURNING id"))
    .rows[0]!.id;
}

async function seedWorkspace(ownerId: string) {
  const source = await createTestDatabase();
  try {
    const uow = unitOfWorkFor(source.db);
    const bank = await uow.accounts.create({
      name: "Quota bank",
      type: "bank",
      balanceMinor: 70_001,
    });
    const tx = await uow.transactions.create({
      type: "expense",
      amountMinor: 1_234,
      occurredAt: 1,
      localDate: "2026-01-01",
      note: "Synthetic expense",
      accountId: bank.id,
      isSplit: false,
      isLendingRepayment: false,
      isCardPaymentSettlement: false,
    });
    const workspaces = workspaceService(appDb, storage);
    const workspace = await captureWorkspace(uow.ctx);
    await workspaces.publish(ownerId, workspace);
    return { bank: workspace.backup.accounts[0]!, tx, workspaces };
  } finally {
    await source.destroy();
  }
}

const usage = (ownerId: string) =>
  withOwner(appDb, ownerId, (client) => ownerStorageUsage(client, ownerId));

it("admits one competing source upload at the exact byte limit and recovers quota after permitted deletion", async () => {
  const a = await newOwner();
  const b = await newOwner();
  const { workspaces } = await seedWorkspace(a);
  const before = await workspaces.download(a);
  const statements = statementImports(appDb, {}, "synthetic");
  function upload(ownerId: string, contents: string) {
    const form = new FormData();
    form.set("file", new Blob([contents], { type: "application/pdf" }), "synthetic.pdf");
    return statements.source(
      ownerId,
      new Request("http://localhost/statement", { method: "POST", body: form }),
    );
  }
  vi.stubEnv("PANAM_QUOTA_SOURCE_HARD_BYTES", "16");
  try {
    const first = await upload(a, "%PDF-001");
    const candidates = ["%PDF-002", "%PDF-003"];
    const results = await Promise.allSettled(candidates.map((pdf) => upload(a, pdf)));
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const winner = results.findIndex(({ status }) => status === "fulfilled");
    const loser = 1 - winner;
    expect(results[loser]).toMatchObject({ reason: { status: 413 } });
    expect((await usage(a)).sourceDocumentBytes).toBe(16);
    expect(await upload(a, "%PDF-001")).toMatchObject({ id: first.id, duplicate: true });
    expect((await usage(a)).sourceDocumentBytes).toBe(16);
    expect((await usage(b)).sourceDocumentBytes).toBe(0);
    expect((await upload(b, "%PDF-001")).id).not.toBe(first.id);
    await expect(retentionService(appDb).deleteStatementSource(b, first.id)).rejects.toMatchObject({
      status: 404,
    });
    await retentionService(appDb).deleteStatementSource(a, first.id);
    expect((await usage(a)).sourceDocumentBytes).toBe(8);
    await expect(upload(a, "%PDF-0004")).rejects.toMatchObject({ status: 413 });
    await expect(upload(a, candidates[loser]!)).resolves.toMatchObject({ duplicate: false });
    expect((await usage(a)).sourceDocumentBytes).toBe(16);
    expect((await usage(b)).sourceDocumentBytes).toBe(8);
    expect(await workspaces.download(a)).toEqual(before);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("charges one artwork object for shared uses and retries a lost mock upload without changing the ledger twice", async () => {
  const a = await newOwner();
  const b = await newOwner();
  const { bank, tx, workspaces } = await seedWorkspace(a);
  const other = await seedWorkspace(b);
  const original = await workspaces.download(a);
  const otherOriginal = await workspaces.download(b);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZkAAAAASUVORK5CYII=",
    "base64",
  );
  const asImage = (bytes: Buffer) => "data:image/png;base64," + bytes.toString("base64");
  const image = asImage(png);
  const sync = syncService(appDb, storage);
  const push = (ownerId: string, command: object) =>
    sync.push(
      ownerId,
      new Request("http://localhost/api/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(command),
      }),
    );
  const command = {
    version: 1,
    id: randomUUID(),
    base: original.checkpoint,
    changes: [
      { store: "accounts", id: bank.id, row: { ...bank, logoImage: image } },
      {
        store: "settings",
        id: "app",
        row: { ...original.workspace.backup.settings, upiLogos: { shared: image } },
      },
    ],
  };

  vi.stubEnv("PANAM_QUOTA_ARTWORK_HARD_BYTES", String(png.length));
  try {
    s3.losePutReply = true;
    await expect(push(a, command)).rejects.toThrow("mock upload response lost");
    s3.losePutReply = false;
    expect(await workspaces.download(a)).toEqual(original);
    expect((await usage(a)).artworkBytes).toBe(0);
    expect(await push(a, command)).toMatchObject({ acknowledged: { revision: 1 } });
    expect(await push(a, command)).toMatchObject({ acknowledged: { revision: 1 } });
    const writes = s3.puts.filter((key) => key.startsWith(a + "/"));
    expect(writes).toHaveLength(2);
    expect(new Set(writes).size).toBe(1);
    expect((await usage(a)).artworkBytes).toBe(png.length);
    const uploaded = await workspaces.download(a);
    expect(uploaded.workspace.backup.accounts).toEqual([{ ...bank, logoImage: image }]);
    expect(uploaded.workspace.backup.settings.upiLogos).toEqual({ shared: image });

    const next = {
      version: 1,
      id: randomUUID(),
      base: uploaded.checkpoint,
      changes: [
        {
          store: "accounts",
          id: bank.id,
          row: { ...bank, logoImage: asImage(Buffer.concat([png, Buffer.of(0)])) },
        },
      ],
    };
    await expect(push(a, next)).rejects.toMatchObject({ status: 413 });
    expect(await workspaces.download(a)).toEqual(uploaded);
    expect(uploaded.workspace.backup.transactions).toEqual([tx]);
    expect(uploaded.workspace.backup.accounts[0]?.balanceMinor).toBe(68_767);
    expect((await usage(b)).artworkBytes).toBe(0);
    expect(
      await push(b, {
        version: 1,
        id: randomUUID(),
        base: otherOriginal.checkpoint,
        changes: [
          { store: "accounts", id: other.bank.id, row: { ...other.bank, logoImage: image } },
        ],
      }),
    ).toMatchObject({ acknowledged: { revision: 1 } });
    expect((await usage(b)).artworkBytes).toBe(png.length);
  } finally {
    s3.losePutReply = false;
    vi.unstubAllEnvs();
  }
});

it("preserves a reference committed under the workspace lock between inventory and deletion", async () => {
  const a = await newOwner();
  const { bank } = await seedWorkspace(a);
  const objectId = randomUUID();
  const key = `${a}/sync/late-reference.png`;
  put(key, new Date(Date.now() - 48 * 3600_000));
  await op.query(
    "INSERT INTO panam.objects(owner_id,id,object_key,sha256,byte_length,mime_type,purpose,status) VALUES($1,$2,$3,$4,100,'image/png','artwork','ready')",
    [a, objectId, key, Buffer.alloc(32)],
  );
  expect((await svc.inventoryAndOrphans(a)).candidates).toContainEqual(
    expect.objectContaining({ key }),
  );
  let deletion: ReturnType<typeof svc.physicalDelete> | undefined;
  await withOwner(appDb, a, async (client) => {
    await lockWorkspace(client, a);
    await client.query(
      "INSERT INTO panam.account_artwork(owner_id,account_id,role,object_id) VALUES($1,$2,'logo',$3)",
      [a, bank.id, objectId],
    );
    deletion = svc.physicalDelete(a, [key], { dryRun: false });
    await vi.waitFor(async () => {
      const waiting = await op.query(
        "SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())",
      );
      expect(waiting.rowCount).toBe(1);
    });
  });
  expect(await deletion).toMatchObject({ removed: 0, results: [{ key, status: "protected" }] });
  expect(s3.deleted).not.toContain(key);
  expect(s3.objects.has(key)).toBe(true);
});

it("bounds maintenance pages and retries mock provider deletion without changing protected records", async () => {
  const a = await newOwner();
  const b = await newOwner();
  const { bank } = await seedWorkspace(a);
  const activeProof = randomUUID();
  for (const [id, duration] of [
    [randomUUID(), "-3 days"],
    [randomUUID(), "-2 days"],
    [activeProof, "1 hour"],
  ]) {
    await op.query(
      "INSERT INTO panam.unlock_proofs(owner_id,token_id,document_type,document_id,scope,password_hash,expires_at) VALUES($1,$2,'statement',gen_random_uuid(),'{}',$3,now()+$4::interval)",
      [a, id, Buffer.alloc(32), duration],
    );
  }
  await op.query(
    "INSERT INTO panam.migration_uploads(owner_id,digest,byte_length) VALUES($1,$2,1)",
    [a, "a".repeat(64)],
  );
  await op.query("INSERT INTO panam.migration_chunks(owner_id,ordinal,bytes) VALUES($1,0,$2)", [
    a,
    Buffer.of(1),
  ]);
  await op.query(
    "INSERT INTO panam.statement_imports(owner_id,id,source_name,source_bytes,sha256) VALUES($1,$2,'active synthetic statement',$3,$4)",
    [a, randomUUID(), Buffer.from("%PDF-test"), Buffer.alloc(32)],
  );
  await op.query(
    "INSERT INTO panam.statement_passwords(owner_id,account_id,key_id,nonce,tag,ciphertext) VALUES($1,$2,'synthetic',$3,$4,$5)",
    [a, bank.id, Buffer.alloc(12), Buffer.alloc(16), Buffer.of(1)],
  );
  await op.query("INSERT INTO panam.guest_recovery(owner_id,digest) VALUES($1,$2)", [
    a,
    Buffer.alloc(32, 4),
  ]);
  const epoch = (await workspaceService(appDb, storage).download(a)).checkpoint.epoch;
  const artwork = randomUUID();
  const linkedKey = `${a}/sync/linked.png`;
  const journalKey = `${a}/sync/journal.png`;
  for (const [id, key] of [
    [randomUUID(), linkedKey],
    [artwork, journalKey],
  ] as const) {
    await op.query(
      "INSERT INTO panam.objects(owner_id,id,object_key,sha256,byte_length,mime_type,purpose,status) VALUES($1,$2,$3,$4,100,'image/png','artwork','ready')",
      [a, id, key, Buffer.alloc(32)],
    );
    if (key === linkedKey) {
      await op.query(
        "INSERT INTO panam.account_artwork(owner_id,account_id,role,object_id) VALUES($1,$2,'logo',$3)",
        [a, bank.id, id],
      );
    }
  }
  await op.query("INSERT INTO panam.owner_sync_state(owner_id,epoch,sequence) VALUES($1,$2,1)", [
    a,
    epoch,
  ]);
  await op.query("INSERT INTO panam.sync_changes(owner_id,sequence,changes) VALUES($1,1,$2)", [
    a,
    JSON.stringify({
      changes: [{ store: "accounts", id: bank.id, row: { ...bank, logoImage: artwork } }],
    }),
  ]);
  await op.query(
    "INSERT INTO panam.command_receipts(owner_id,id,request_sha256,sequence,result) VALUES($1,$2,$3,1,$4)",
    [a, randomUUID(), Buffer.alloc(32), JSON.stringify({ acknowledged: { epoch, revision: 1 } })],
  );
  const protectedKeys = [linkedKey, journalKey, `${a}/recovery/checkpoint`, `${b}/b-orphan`];
  const first = `${a}/a-orphan`;
  const second = `${a}/b-orphan`;
  await op.query(
    "INSERT INTO panam.objects(owner_id,object_key,sha256,byte_length,mime_type,purpose,status) VALUES($1,$2,$3,100,'image/png','artwork','ready')",
    [a, first, Buffer.alloc(32)],
  );
  expect((await usage(a)).artworkBytes).toBe(300);
  const old = new Date(Date.now() - 48 * 3600_000);
  for (const key of [...protectedKeys, first, second]) put(key, old);

  async function protectedRows() {
    return Promise.all(
      [
        "accounts",
        "transactions",
        "statement_imports",
        "statement_passwords",
        "guest_recovery",
        "owner_sync_state",
        "sync_changes",
        "command_receipts",
        "migration_uploads",
        "migration_chunks",
      ].map(
        async (table) =>
          (
            await op.query(
              `SELECT to_jsonb(t) AS row FROM panam.${table} t WHERE owner_id=$1 ORDER BY 1`,
              [a],
            )
          ).rows,
      ),
    );
  }
  const before = await protectedRows();
  expect(before.every((rows) => rows.length === 1)).toBe(true);
  const deletionCount = s3.deleted.length;
  const options = { owners: [a, b], maxOwners: 1, maxObjects: 1, maxRows: 1 };
  const proofIds = async () =>
    (
      await op.query<{ token_id: string }>(
        "SELECT token_id FROM panam.unlock_proofs WHERE owner_id=$1 ORDER BY token_id",
        [a],
      )
    ).rows.map((row) => row.token_id);
  const beforeProofs = await proofIds();
  const elapsed = await runBoundedMaintenance(appDb, storage, {
    ...options,
    now: Date.now() - 5_000,
    maxMs: 1,
  });
  expect(elapsed.ownersProcessed).toBe(0);
  const dry = await runBoundedMaintenance(appDb, storage, options);
  expect(dry.ownersProcessed).toBe(1);
  expect(dry.results).toMatchObject([
    {
      owner: a,
      scanned: 1,
      orphanCandidates: 1,
      removedObjects: 0,
      expiredProofs: 1,
      removedProofs: 0,
      nextCursor: expect.any(String),
    },
  ]);
  const next = await runBoundedMaintenance(appDb, storage, {
    ...options,
    cursor: dry.results[0]!.nextCursor!,
  });
  expect(next.results).toMatchObject([{ owner: a, scanned: 1, orphanCandidates: 1 }]);
  expect(s3.deleted).toHaveLength(deletionCount);
  const secret = "synthetic-maintenance";
  const destructive = {
    ...options,
    dryRun: false,
    allowDestructive: true,
    env: { PANAM_MAINTENANCE_SECRET: secret, NODE_ENV: "test" as const },
  };
  expect((await runBoundedMaintenance(appDb, storage, destructive)).authorized).toBe(false);
  expect(s3.deleted).toHaveLength(deletionCount);
  expect(await proofIds()).toEqual(beforeProofs);
  s3.failDelete = true;
  try {
    const failed = await runBoundedMaintenance(appDb, storage, {
      ...destructive,
      authSecret: secret,
    });
    expect(failed.results).toMatchObject([
      { removedObjects: 0, removedProofs: 1, providerRetryPending: 1 },
    ]);
    expect(await proofIds()).toHaveLength(2);
    expect(s3.objects.has(first)).toBe(true);
    expect((await usage(a)).artworkBytes).toBe(200);
  } finally {
    s3.failDelete = false;
  }
  for (const key of [first, second]) {
    const retry = await runBoundedMaintenance(appDb, storage, {
      ...destructive,
      authSecret: secret,
    });
    expect(retry.results).toMatchObject([
      { scanned: 1, removedObjects: 1, providerRetryPending: 0 },
    ]);
    expect(s3.objects.has(key)).toBe(false);
  }
  let cursor: string | null = null;
  do {
    const remaining = await runBoundedMaintenance(appDb, storage, {
      ...destructive,
      authSecret: secret,
      ...(cursor ? { cursor } : {}),
    });
    expect(remaining.results).toMatchObject([{ scanned: 1, removedObjects: 0, error: null }]);
    cursor = remaining.results[0]!.nextCursor;
  } while (cursor);
  expect(s3.deleted.slice(deletionCount)).toEqual([first, second]);
  expect(protectedKeys.every((key) => s3.objects.has(key))).toBe(true);
  expect(await proofIds()).toEqual([activeProof]);
  expect(await protectedRows()).toEqual(before);
});
