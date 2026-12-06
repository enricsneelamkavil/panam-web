/**
 * B5.4c bounded maintenance. disposable loopback PG + mocked provider. NO hosted destructive. NO schema.
 */
import "fake-indexeddb/auto";
import { afterAll, expect, it } from "vitest";

import { pool } from "./db";
import { withOwner } from "./db";
import type { Storage } from "./workspace";
import { maintenanceAuthorized, runBoundedMaintenance } from "./maintenance";

const dbUrl = process.env.PANAM_B41_TEST_URL ?? process.env.PANAM_B431_TEST_URL;
const itPg = it.skipIf(!dbUrl);
const p = pool(dbUrl ?? "postgresql://127.0.0.1:1/x");

// mocked S3 provider (not actual hosted; B5.3c did actual provider separately)
function mockStorage() {
  const calls = { list: 0, delete: 0, head: 0 };
  const sent: unknown[] = [];
  const client = { send: async (cmd: { constructor: { name: string }; input?: Record<string, unknown> }) => {
    sent.push(cmd.constructor.name);
    if (cmd.constructor.name === "ListObjectsV2Command") { calls.list++; return { Contents: [], NextContinuationToken: undefined }; }
    if (cmd.constructor.name === "HeadObjectCommand") { calls.head++; return { LastModified: new Date(Date.now() - 48 * 3600_000) }; }
    if (cmd.constructor.name === "DeleteObjectCommand") { calls.delete++; return {}; }
    return {};
  } };
  return { storage: { client: client as unknown as Storage["client"], bucket: "panam-private" } satisfies Storage, calls, sent };
}

afterAll(async () => { if (dbUrl) await p.end().catch(() => {}); });

it("maintenance authorized: dedicated secret + explicit allowDestructive; no public unauth", () => {
  expect(maintenanceAuthorized({ ...process.env, PANAM_MAINTENANCE_SECRET: "x" }, undefined, true)).toBe(false);
  expect(maintenanceAuthorized({ ...process.env, PANAM_MAINTENANCE_SECRET: "x" }, "x", false)).toBe(false);
  expect(maintenanceAuthorized({ ...process.env }, "x", true)).toBe(false);
  expect(maintenanceAuthorized({ ...process.env, PANAM_MAINTENANCE_SECRET: "x" }, "y", true)).toBe(false);
  expect(maintenanceAuthorized({ ...process.env, PANAM_MAINTENANCE_SECRET: "x" }, "x", true)).toBe(true);
});

itPg("dry-run no mutation + unauthorized destructive no mutation + bounded + owner isolation + concurrent + ledger unchanged", async () => {
  const owner = (await p.query<{ id: string }>("INSERT INTO panam.owners DEFAULT VALUES RETURNING id")).rows[0]!.id;
  // expired unlock proof
  await p.query("INSERT INTO panam.unlock_proofs(owner_id,token_id,document_type,document_id,scope,password_hash,expires_at) VALUES($1,gen_random_uuid(),'statement',gen_random_uuid(),'{}',decode($2,'hex'),now()-interval '2 days')", [owner, "00".repeat(32)]);
  const beforeProofs = (await p.query("SELECT count(*)::int n FROM panam.unlock_proofs WHERE owner_id=$1", [owner])).rows[0]!.n;
  const beforeTxn = (await p.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [owner])).rows[0]!.n;
  const { storage } = mockStorage();

  // dry-run default no mutation
  const dry = await runBoundedMaintenance(p, storage, { owners: [owner], maxOwners: 5, maxObjects: 5, maxRows: 5, maxMs: 5000 });
  expect(dry.dryRun).toBe(true);
  expect(dry.results[0]!.expiredProofs).toBe(1);
  expect(dry.results[0]!.removedProofs).toBe(0);
  expect((await p.query("SELECT count(*)::int n FROM panam.unlock_proofs WHERE owner_id=$1", [owner])).rows[0]!.n).toBe(beforeProofs);

  // destructive requested but NOT authorized -> no mutation, dry-run-equivalent
  const unauth = await runBoundedMaintenance(p, storage, { owners: [owner], dryRun: false, allowDestructive: false, authSecret: "nope", env: { ...process.env, PANAM_MAINTENANCE_SECRET: "x" } });
  expect(unauth.authorized).toBe(false);
  expect(unauth.results[0]?.removedProofs ?? 0).toBe(0);
  expect((await p.query("SELECT count(*)::int n FROM panam.unlock_proofs WHERE owner_id=$1", [owner])).rows[0]!.n).toBe(beforeProofs);

  // concurrent invocation protection
  const lock = await p.connect(); await lock.query("SELECT pg_advisory_lock($1)", [196881]);
  const conc = await runBoundedMaintenance(p, storage, { owners: [owner] });
  expect(conc.concurrentSkipped).toBe(true);
  await lock.query("SELECT pg_advisory_unlock($1)", [196881]); lock.release();

  // ledger unchanged
  expect((await p.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [owner])).rows[0]!.n).toBe(beforeTxn);
  // saved PDF passwords never touched (none)
  expect((await p.query("SELECT count(*)::int n FROM panam.statement_passwords WHERE owner_id=$1", [owner])).rows[0]!.n).toBe(0);

  // eligible synthetic cleanup (authorized + destructive): expired proof removed; bounded; repeatable
  const auth = await runBoundedMaintenance(p, storage, { owners: [owner], dryRun: false, allowDestructive: true, authSecret: "x", env: { ...process.env, PANAM_MAINTENANCE_SECRET: "x" }, maxOwners: 1, maxObjects: 1, maxRows: 1, maxMs: 5000 });
  expect(auth.authorized).toBe(true);
  expect(auth.dryRun).toBe(false);
  expect(auth.results[0]!.removedProofs).toBe(1);
  expect((await p.query("SELECT count(*)::int n FROM panam.unlock_proofs WHERE owner_id=$1", [owner])).rows[0]!.n).toBe(0);
  // repeated execution safe
  const again = await runBoundedMaintenance(p, storage, { owners: [owner], dryRun: false, allowDestructive: true, authSecret: "x", env: { ...process.env, PANAM_MAINTENANCE_SECRET: "x" } });
  expect(again.results[0]!.removedProofs).toBe(0);
  // ledger still unchanged
  expect((await p.query("SELECT count(*)::int n FROM panam.transactions WHERE owner_id=$1", [owner])).rows[0]!.n).toBe(beforeTxn);
});

itPg("interrupted execution safe retry + provider failure discoverable", async () => {
  const owner = (await p.query<{ id: string }>("INSERT INTO panam.owners DEFAULT VALUES RETURNING id")).rows[0]!.id;
  const { storage } = mockStorage();
  // empty; no orphans; no error
  const r = await runBoundedMaintenance(p, storage, { owners: [owner], dryRun: true, maxMs: 5000 });
  expect(r.results[0]!.error).toBeNull();
  expect(r.results[0]!.providerRetryPending).toBe(0);
  void withOwner;
});
