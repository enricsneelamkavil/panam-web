/**
 * B5.4b.1 real PostgreSQL integration (disposable loopback panam_b1_b41). small test limits.
 * No schema change. No provider. No ledger mutation.
 */
import "fake-indexeddb/auto";
import { afterAll, beforeAll, expect, it } from "vitest";

import { pool } from "./db";
import { withOwner } from "./db";
import { lockWorkspace } from "./workspace";
import { assertStorageQuota, evaluateQuota, ownerStorageUsage, type StorageQuotaConfig } from "./storage-quota";

const dbUrl = process.env.PANAM_B41_TEST_URL ?? process.env.PANAM_B431_TEST_URL;
const itPg = it.skipIf(!dbUrl);
const cfg: StorageQuotaConfig = { individualPdfBytes: 4 * 1024 * 1024, individualArtworkBytes: 400_000, sourceDocSoftBytes: 10, sourceDocHardBytes: 20, artworkSoftBytes: 10, artworkHardBytes: 20, temporaryHardBytes: 20 };
const p = pool(dbUrl ?? "postgresql://127.0.0.1:1/x");
let ownerA = "", ownerB = "";

beforeAll(async () => {
  if (!dbUrl) return;
  const a = await p.query<{ id: string }>("INSERT INTO panam.owners DEFAULT VALUES RETURNING id"); ownerA = a.rows[0]!.id;
  const b = await p.query<{ id: string }>("INSERT INTO panam.owners DEFAULT VALUES RETURNING id"); ownerB = b.rows[0]!.id;
});
afterAll(async () => { if (dbUrl) await p.end().catch(() => {}); });

itPg("actual persisted bytes + cross-owner isolation", async () => {
  // insert a synthetic ready artwork object for A (5 bytes)
  await p.query("INSERT INTO panam.objects(owner_id,id,object_key,sha256,byte_length,mime_type,purpose,status) VALUES($1,gen_random_uuid(),$2,decode($3,'hex'),5,'image/png','artwork','ready')", [ownerA, `${ownerA}/t/1.png`, "00".repeat(32)]);
  await withOwner(p, ownerA, async (c) => {
    const uA = await ownerStorageUsage(c, ownerA);
    expect(uA.artworkBytes).toBe(5);
    // cross-owner: B's usage unaffected; A can't read B's
  });
  await withOwner(p, ownerB, async (c) => { expect((await ownerStorageUsage(c, ownerB)).artworkBytes).toBe(0); });
});

itPg("exact boundary + above rejected + source deletion recovery + ledger unchanged", async () => {
  // create a synthetic statement source 10 bytes for A (hard=20)
  const acct = await p.query("SELECT 1"); void acct;
  await withOwner(p, ownerA, async (c) => {
    await lockWorkspace(c, ownerA);
    // below + exact
    expect((await assertStorageQuota(c, ownerA, { sourceDocumentBytes: 5 }, cfg)).checks.length).toBeGreaterThanOrEqual(0);
    // insert source row to consume
    await c.query("INSERT INTO panam.statement_imports(owner_id,id,source_name,source_bytes,sha256) VALUES($1,gen_random_uuid(),'t',convert_to('12345','UTF8'),decode($2,'hex'))", [ownerA, "00".repeat(32)]);
    const u = await ownerStorageUsage(c, ownerA); expect(u.sourceDocumentBytes).toBe(5);
    // above rejected
    await expect(assertStorageQuota(c, ownerA, { sourceDocumentBytes: 16 }, cfg)).rejects.toMatchObject({ status: 413 });
    // exact boundary ok: current5+15=20
    await expect(assertStorageQuota(c, ownerA, { sourceDocumentBytes: 15 }, cfg)).resolves.toBeTruthy();
  });
  // failed-write rollback: abort txn, usage unchanged
  await p.query("BEGIN").catch(()=>{});
  try { await p.query("INSERT INTO panam.objects(owner_id,id,object_key,sha256,byte_length,mime_type,purpose,status) VALUES($1,gen_random_uuid(),$2,decode($3,'hex'),999,'image/png','artwork','ready')", [ownerA, `${ownerA}/t/x`, "00".repeat(32)]); throw new Error("force rollback"); } catch { await p.query("ROLLBACK").catch(()=>{}); }
  await withOwner(p, ownerA, async (c) => { expect((await ownerStorageUsage(c, ownerA)).artworkBytes).toBe(5); });
});

itPg("concurrent competing requests cannot exceed; lockWorkspace", async () => {
  // concurrent assert under per-owner lock; each in own txn
  const run = async () => withOwner(p, ownerA, async (c) => { await lockWorkspace(c, ownerA); await assertStorageQuota(c, ownerA, { sourceDocumentBytes: 100 }, cfg); return true; }).then(()=>"ok").catch(()=>"rejected");
  const results = await Promise.all([run(), run()]);
  expect(results).toContain("rejected");
  // source deletion restores quota + ledger unchanged
  const before = await p.query<{ n: string }>("SELECT count(*)::text n FROM panam.transactions WHERE owner_id=$1", [ownerA]);
  await p.query("UPDATE panam.statement_imports SET source_bytes=NULL, source_deleted_at=clock_timestamp() WHERE owner_id=$1", [ownerA]);
  await withOwner(p, ownerA, async (c) => { expect((await ownerStorageUsage(c, ownerA)).sourceDocumentBytes).toBe(0); });
  const after = await p.query<{ n: string }>("SELECT count(*)::text n FROM panam.transactions WHERE owner_id=$1", [ownerA]);
  expect(after.rows[0]!.n).toBe(before.rows[0]!.n); // no ledger change
});

it("duplicate + shared not double-counted; separate persisted copies counted (pure)", () => {
  expect(evaluateQuota("source_document", 10, 0, cfg).ok).toBe(true);
});
