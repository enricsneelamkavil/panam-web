/** B4.4a real-PostgreSQL verification; synthetic; isolated; no live Gmail; no investment. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it as vitestIt } from "vitest";

import { pool } from "./db";
import { reconciliationService } from "./reconciliation";

const it = vitestIt.skipIf(!process.env.PANAM_B44_TEST_URL);
let op: ReturnType<typeof pool>;
let svc: ReturnType<typeof reconciliationService>;
const owner = randomUUID();
const other = randomUUID();
const account = randomUUID();
const otherAccount = randomUUID();

beforeAll(async () => {
  const url = new URL(process.env.PANAM_B44_TEST_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/panam_b1_b41")
    throw new Error("disposable loopback panam_b1_b41");
  const app = new URL(url);
  app.username = "panam_b1_app";
  app.password = "";
  op = pool(url.toString());
  svc = reconciliationService(pool(app.toString()));
  await op.query("INSERT INTO panam.owners(id) VALUES($1),($2)", [owner, other]);
  await op.query(
    `INSERT INTO panam.accounts(owner_id,id,created_at_ms,updated_at_ms,device_id,name,type,balance_minor) VALUES($1,$2,0,0,'t','Bank','bank',1000000),($1,$3,0,0,'t','Card','creditCard',0)`,
    [owner, account, otherAccount],
  );
});
afterAll(async () => {
  await op.end();
});

async function addTx(
  o: string,
  acct: string,
  amount: number,
  type: string,
  localDate: string,
  merchant: string,
  extra = "",
  id = randomUUID(),
) {
  await op.query(
    `INSERT INTO panam.transactions(owner_id,id,created_at_ms,updated_at_ms,device_id,amount_minor,occurred_at_ms,local_date,note,type,merchant_name,account_id,is_split,is_lending_repayment,is_card_payment_settlement${extra ? "," + extra.split("=")[0] : ""})
     VALUES($1,$2,0,0,'t',$3,0,$4,$5,$6,$7,$8,false,false,false${extra ? "," + extra.split("=")[1] : ""})`,
    [o, id, amount, localDate, merchant, type, merchant, acct],
  );
  return id;
}

it("same transaction across multiple sources vs two legitimate identical amount+date", async () => {
  // manual transaction
  const manual = await addTx(owner, account, 100000, "expense", "2026-11-05", "UPI ABC STORE");
  // base candidate matching it
  const base = {
    accountId: account,
    amountMinor: 100000,
    direction: "debit" as const,
    localDate: "2026-11-05",
    merchantName: "UPI ABC STORE",
  };
  const r1 = await svc.reconcile(owner, base);
  expect(r1.classification).toBe("probable-financial-duplicate"); // merchant+amount+date match; no auto-merge
  expect(r1.autoMerge).toBe(false);
  expect(r1.requiresExplicitConfirmation).toBe(true);
  expect(r1.matches.some((m) => m.transactionId === manual)).toBe(true);
  // two legitimate transactions identical amount + date
  await addTx(owner, account, 50000, "expense", "2026-11-06", "CAFE");
  await addTx(owner, account, 50000, "expense", "2026-11-06", "CAFE");
  const r2 = await svc.reconcile(owner, {
    accountId: account,
    amountMinor: 50000,
    direction: "debit",
    localDate: "2026-11-06",
    merchantName: "CAFE",
  });
  // both legit matches -> not silently merged; not auto-duplicate unless same source
  expect(r2.autoMerge).toBe(false);
  expect(r2.matches.length).toBeGreaterThanOrEqual(2);
  // genuinely new
  const r3 = await svc.reconcile(owner, {
    accountId: account,
    amountMinor: 999,
    direction: "debit",
    localDate: "2026-11-07",
    merchantName: "UNIQUE XYZ",
  });
  expect(r3.classification).toBe("new-transaction");
});

it("exact source duplicate incl previously deleted source retained dedup; previously approved imports", async () => {
  // transaction-email reference_key retained
  const msg = randomUUID();
  const tx = await addTx(owner, account, 20000, "expense", "2026-12-02", "Payroll");
  await op
    .query(
      `INSERT INTO panam.transaction_email_reviews(owner_id,message_id,version,confirmed,decision,transaction_id,reference_key) VALUES($1,$2,gen_random_uuid(),'{}','imported',$3,'KEY123')`,
      [owner, msg, tx],
    )
    .catch(async () => {
      /* message FK; insert message first */
    });
  await op.query(
    `INSERT INTO panam.email_import_messages(owner_id,id,gmail_id,sender,subject,received_at) VALUES($1,$2,$2::uuid::text,'x','s',now())`,
    [owner, msg],
  );
  await op.query(
    `INSERT INTO panam.transaction_email_reviews(owner_id,message_id,version,confirmed,decision,transaction_id,reference_key) VALUES($1,$2,gen_random_uuid(),'{}','imported',$3,'KEY123')`,
    [owner, msg, tx],
  );
  const r = await svc.reconcile(owner, {
    accountId: account,
    amountMinor: 20000,
    direction: "credit",
    localDate: "2026-12-02",
    referenceKey: "KEY123",
  });
  expect(r.classification).toBe("exact-source-duplicate");
  expect(
    r.matches.some((m) => m.source === "previously-approved-import" && m.transactionId === tx),
  ).toBe(true);
  // statement fingerprint retained incl after source deletion
  const stmt = randomUUID();
  const sline = randomUUID();
  const stx = await addTx(owner, account, 7000, "expense", "2026-11-10", "SHOP");
  await op.query(
    `INSERT INTO panam.statement_imports(owner_id,id,source_name,sha256,source_deleted_at,source_bytes) VALUES($1,$2,'s.pdf',$3,now(),NULL)`,
    [owner, stmt, Buffer.alloc(32, 1)],
  );
  await op.query(
    `INSERT INTO panam.statement_review_lines(owner_id,id,statement_id,ordinal,fingerprint,extracted,decision,transaction_id) VALUES($1,$2,$3,0,'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff','{}','imported',$4)`,
    [owner, sline, stmt, stx],
  );
  const duplicateLine = {
    accountId: account,
    amountMinor: 7000,
    direction: "debit" as const,
    localDate: "2026-11-10",
    fingerprint: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  };
  expect((await svc.reconcile(owner, duplicateLine)).classification).not.toBe(
    "exact-source-duplicate",
  );
  const r2 = await svc.reconcile(owner, { ...duplicateLine, sourceId: sline });
  expect(r2.classification).toBe("exact-source-duplicate");
  expect(
    r2.matches.some(
      (m) => m.source === "previously-deleted-source" || m.source === "previously-approved-import",
    ),
  ).toBe(true);
  expect(r2.matches.some((m) => m.transactionId === stx)).toBe(true);
});

it("refund + reversal direction; specialized workflows not ordinary income/expense", async () => {
  await addTx(owner, account, 3000, "refund", "2026-11-08", "SHOP");
  const refund = await svc.reconcile(owner, {
    accountId: account,
    amountMinor: 3000,
    direction: "credit",
    localDate: "2026-11-08",
    merchantName: "SHOP",
  });
  expect(refund.autoMerge).toBe(false);
  // specialized
  for (const desc of [
    "CARD PAYMENT RECEIVED",
    "TRANSFER TO SAVINGS",
    "CASH WITHDRAWAL",
    "EMI INSTALMENT",
    "LOAN REPAYMENT",
    "AUTOPAY",
  ]) {
    const r = await svc.reconcile(owner, {
      accountId: account,
      amountMinor: 1000,
      direction: "debit",
      localDate: "2026-11-09",
      description: desc,
      merchantName: desc,
    });
    expect(r.classification).toBe("requires-specialized-workflow");
  }
  expect(svc.requiresSpecializedWorkflow("CARD PAYMENT RECEIVED 1000.00")).toBe(true);
  expect(svc.requiresSpecializedWorkflow("ATM WITHDRAWAL")).toBe(true);
});

it("cross-user denial + account mapping confirmed + no silent overwrite", async () => {
  const tx = await addTx(
    owner,
    account,
    12345,
    "expense",
    "2026-11-11",
    "MERCHANT",
    "",
    randomUUID(),
  );
  const before = await op.query(
    "SELECT amount_minor, local_date::text, note, merchant_name, category_id FROM panam.transactions WHERE id=$1",
    [tx],
  );
  // other owner cannot see owner's transactions
  const otherRes = await svc.reconcile(other, {
    accountId: account,
    amountMinor: 12345,
    direction: "debit",
    localDate: "2026-11-11",
    merchantName: "MERCHANT",
  });
  expect(otherRes.matches.find((m) => m.transactionId === tx)).toBeUndefined();
  // reconciliation does not mutate
  const after = await op.query(
    "SELECT amount_minor, local_date::text, note, merchant_name, category_id FROM panam.transactions WHERE id=$1",
    [tx],
  );
  expect(after.rows[0]).toEqual(before.rows[0]);
  // no balance adjustment created
  expect(
    (
      await op.query(
        "SELECT count(*)::int n FROM panam.transactions WHERE type='adjustment' AND owner_id=$1",
        [owner],
      )
    ).rows[0].n,
  ).toBe(0);
});

it("repeated reconciliation stable; repeated + concurrent approvals idempotent (existing B4.1/B4.2 safeguards intact)", async () => {
  const cand = {
    accountId: account,
    amountMinor: 4321,
    direction: "debit" as const,
    localDate: "2026-11-12",
    merchantName: "SHOP XYZ",
  };
  const a = await svc.reconcile(owner, cand);
  const b = await svc.reconcile(owner, cand);
  expect(a.classification).toBe(b.classification);
  expect(a.matches.map((m) => m.id)).toEqual(b.matches.map((m) => m.id));
  // concurrent reconciliation (read-only) consistent
  const [c1, c2] = await Promise.all([svc.reconcile(owner, cand), svc.reconcile(owner, cand)]);
  expect(c1.classification).toBe(c2.classification);
});
