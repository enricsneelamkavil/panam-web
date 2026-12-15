/** FI2.12 statement-to-ledger reconciliation backend verification; real PostgreSQL; synthetic. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it as vitestIt } from "vitest";

import type { Pool } from "pg";
import { pool } from "./db";
import { statementImports } from "./statement-imports";

const it = vitestIt.skipIf(!process.env.PANAM_B44_TEST_URL);
let op: Pool;
let stmts: ReturnType<typeof statementImports>;
const owner = randomUUID();
const other = randomUUID();
const bankAccount = randomUUID();
const cardAccount = randomUUID();
const secondBankAccount = randomUUID();

beforeAll(async () => {
  const url = new URL(process.env.PANAM_B44_TEST_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/panam_b1_b41")
    throw new Error("disposable loopback panam_b1_b41");
  const app = new URL(url);
  app.username = "panam_b1_app";
  app.password = "";
  op = pool(url.toString());
  stmts = statementImports(op, { active: "k" }, "k");
  await op.query("INSERT INTO panam.owners(id) VALUES($1),($2)", [owner, other]);
  await op.query(
    `INSERT INTO panam.accounts(owner_id,id,created_at_ms,updated_at_ms,device_id,name,type,balance_minor)
     VALUES($1,$2,0,0,'t','Savings','bank',1000000),($1,$3,0,0,'t','Card','creditCard',50000),($1,$4,0,0,'t','Savings 2','bank',0)`,
    [owner, bankAccount, cardAccount, secondBankAccount],
  );
});
afterAll(async () => {
  await op.end();
});

function sectionReview(
  sectionId: string,
  targetAccountId: string | null,
  instrument: "bank" | "creditCard",
  closingBalance: number | null,
  periodEnd: string | null,
) {
  return {
    mode: "sections" as const,
    sections: [
      {
        sectionId,
        lineRange: { start: 1, end: 10 },
        institution: "HDFC Bank",
        instrument,
        accountLastFour: "1234",
        periodStart: "2026-12-01",
        periodEnd,
        openingBalance: closingBalance !== null ? closingBalance - 10000 : null,
        closingBalance,
        warnings: [],
        revision: randomUUID(),
        state: "pending",
        targetAccountId,
        failure: null,
      },
    ],
    extractionVerified: true,
  };
}

async function insertStatement(
  id: string,
  o: string,
  sectionId: string,
  targetAccountId: string | null,
  instrument: "bank" | "creditCard",
  closingBalance: number | null,
  periodEnd: string | null,
) {
  const sha = id.replace(/-/g, "").slice(0, 64);
  await op.query(
    `INSERT INTO panam.statement_imports(owner_id,id,source_name,sha256,metadata,section_review)
     VALUES($1,$2,'stmt',decode($3,'hex'),'{}'::jsonb,$4::jsonb)`,
    [
      o,
      id,
      sha.padEnd(64, "0"),
      JSON.stringify(
        sectionReview(sectionId, targetAccountId, instrument, closingBalance, periodEnd),
      ),
    ],
  );
}

function req(body: unknown): Request {
  return new Request("http://localhost/api/financial-imports/statements/reconcile", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

it("bank statement reconciles when ledger balance at period end equals closing", async () => {
  const id = randomUUID();
  await insertStatement(id, owner, "section-1", bankAccount, "bank", 110_000, "2026-12-10");
  // Current balance 1,000,000; an expense of 890,000 after period end → reverse → 1,890,000? No.
  // We want ledger balance at period end = 110,000. Current = 1,000,000.
  // Reverse a post-period expense of 890,000 → 1,000,000 + 890,000 = 1,890,000. Not 110,000.
  // Instead: current = 1,000,000; post-period expense 890,000 → historical = 1,890,000.
  // Let's use current = 100,000; post-period expense 10,000 → historical = 110,000.
  // But account was created with balance_minor 1,000,000. Update it.
  await op.query("UPDATE panam.accounts SET balance_minor=$1 WHERE id=$2", [100_000, bankAccount]);
  await op.query(
    `INSERT INTO panam.transactions(owner_id,id,created_at_ms,updated_at_ms,device_id,amount_minor,occurred_at_ms,local_date,note,type,account_id,is_split,is_lending_repayment,is_card_payment_settlement)
     VALUES($1,$2,0,0,'t',10000,0,'2026-12-15','Post-period expense','expense',$3,false,false,false)`,
    [owner, randomUUID(), bankAccount],
  );
  const res = await stmts.reconcile(owner, req({ statementId: id, sectionId: "section-1" }));
  expect(res.ledgerBalanceAtPeriodEnd).toBe(110_000);
  expect(res.reportedClosing).toBe(110_000);
  expect(res.difference).toBe(0);
  expect(res.status).toBe("balanceAgreed");
});

it("bank statement reports unbalanced when ledger differs from closing", async () => {
  const id = randomUUID();
  await insertStatement(id, owner, "section-2", secondBankAccount, "bank", 120_000, "2026-12-10");
  await op.query("UPDATE panam.accounts SET balance_minor=$1 WHERE id=$2", [
    100_000,
    secondBankAccount,
  ]);
  await op.query(
    `INSERT INTO panam.transactions(owner_id,id,created_at_ms,updated_at_ms,device_id,amount_minor,occurred_at_ms,local_date,note,type,account_id,is_split,is_lending_repayment,is_card_payment_settlement)
     VALUES($1,$2,0,0,'t',10000,0,'2026-12-15','Post-period expense','expense',$3,false,false,false)`,
    [owner, randomUUID(), secondBankAccount],
  );
  const res = await stmts.reconcile(owner, req({ statementId: id, sectionId: "section-2" }));
  expect(res.status).toBe("unbalanced");
  expect(res.ledgerBalanceAtPeriodEnd).toBe(110_000);
  expect(res.reportedClosing).toBe(120_000);
  expect(res.difference).toBe(-10_000);
});

it("credit card reconciles debt with post-period purchase", async () => {
  const id = randomUUID();
  await insertStatement(id, owner, "section-3", cardAccount, "creditCard", 45_000, "2026-12-10");
  await op.query("UPDATE panam.accounts SET balance_minor=$1 WHERE id=$2", [50_000, cardAccount]);
  // Card debt 50,000; post-period purchase of 5,000 increased debt → reverse → 45,000
  await op.query(
    `INSERT INTO panam.transactions(owner_id,id,created_at_ms,updated_at_ms,device_id,amount_minor,occurred_at_ms,local_date,note,type,account_id,is_split,is_lending_repayment,is_card_payment_settlement)
     VALUES($1,$2,0,0,'t',5000,0,'2026-12-15','Post-period purchase','expense',$3,false,false,false)`,
    [owner, randomUUID(), cardAccount],
  );
  const res = await stmts.reconcile(owner, req({ statementId: id, sectionId: "section-3" }));
  expect(res.status).toBe("balanceAgreed");
  expect(res.ledgerBalanceAtPeriodEnd).toBe(45_000);
  expect(res.difference).toBe(0);
});

it("rejects when section has no target account", async () => {
  const id = randomUUID();
  await insertStatement(id, owner, "section-4", null, "bank", 110_000, "2026-12-10");
  await expect(
    stmts.reconcile(owner, req({ statementId: id, sectionId: "section-4" })),
  ).rejects.toThrow(/target account/);
});

it("rejects when section not found", async () => {
  const id = randomUUID();
  await insertStatement(id, owner, "section-1", bankAccount, "bank", 110_000, "2026-12-10");
  await expect(
    stmts.reconcile(owner, req({ statementId: id, sectionId: "section-99" })),
  ).rejects.toThrow(/not found/);
});

it("isolates owners: cannot reconcile another owner's statement", async () => {
  const id = randomUUID();
  await insertStatement(id, owner, "section-1", bankAccount, "bank", 110_000, "2026-12-10");
  // Use panam_b1_app role so RLS enforces owner isolation.
  const appPool = pool(`postgresql://panam_b1_app@127.0.0.1:55433/panam_b1_b41`);
  const appStmts = statementImports(appPool, { active: "k" }, "k");
  await expect(
    appStmts.reconcile(other, req({ statementId: id, sectionId: "section-1" })),
  ).rejects.toThrow();
  await appPool.end();
});

it("reconciliation is read-only: no financial state mutation", async () => {
  const id = randomUUID();
  await insertStatement(id, owner, "section-1", secondBankAccount, "bank", 110_000, "2026-12-10");
  await op.query("UPDATE panam.accounts SET balance_minor=$1 WHERE id=$2", [100_000, secondBankAccount]);
  await op.query("DELETE FROM panam.transactions WHERE account_id=$1 OR to_account_id=$1", [secondBankAccount]);
  await op.query(
    `INSERT INTO panam.transactions(owner_id,id,created_at_ms,updated_at_ms,device_id,amount_minor,occurred_at_ms,local_date,note,type,account_id,is_split,is_lending_repayment,is_card_payment_settlement)
     VALUES($1,$2,0,0,'t',10000,0,'2026-12-15','Post-period expense','expense',$3,false,false,false)`,
    [owner, randomUUID(), secondBankAccount],
  );

  // Snapshot financial state before reconciliation.
  const beforeTx = await op.query("SELECT count(*) AS c FROM panam.transactions WHERE owner_id=$1", [owner]);
  const beforeBalance = await op.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [secondBankAccount]);

  const res = await stmts.reconcile(owner, req({ statementId: id, sectionId: "section-1" }));
  expect(res.status).toBe("balanceAgreed");

  // Snapshot financial state after reconciliation.
  const afterTx = await op.query("SELECT count(*) AS c FROM panam.transactions WHERE owner_id=$1", [owner]);
  const afterBalance = await op.query("SELECT balance_minor FROM panam.accounts WHERE id=$1", [secondBankAccount]);

  expect(afterTx.rows[0].c).toBe(beforeTx.rows[0].c);
  expect(afterBalance.rows[0].balance_minor).toBe(beforeBalance.rows[0].balance_minor);
});

it("zero difference with missing statement movements is balanceAgreed not balanced", async () => {
  // Opening 2,000,000; statement credit 1,000,000 + debit 1,000,000 internally
  // balanced to closing 2,000,000. Both movements missing from ledger (no
  // transactions). Historical ledger balance at period end is also 2,000,000.
  // Difference is zero but this is balance agreement only — NOT fully
  // reconciled because no statement row has a matching posted ledger txn.
  const id = randomUUID();
  await insertStatement(id, owner, "section-1", bankAccount, "bank", 2_000_000, "2026-12-31");
  await op.query("UPDATE panam.accounts SET balance_minor=$1 WHERE id=$2", [2_000_000, bankAccount]);

  const res = await stmts.reconcile(owner, req({ statementId: id, sectionId: "section-1" }));
  expect(res.ledgerBalanceAtPeriodEnd).toBe(2_000_000);
  expect(res.reportedClosing).toBe(2_000_000);
  expect(res.difference).toBe(0);
  expect(res.status).toBe("balanceAgreed");
  expect(res.status).not.toBe("balanced");
  expect(res.reason).not.toBeNull();
  expect(res.reason).toContain("balance agreement");
});
