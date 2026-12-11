import { execFileSync } from "node:child_process";
import { createCipheriv, createHash, randomUUID } from "node:crypto";
import { expect, it } from "vitest";

import { pool, withOwner } from "./db";
import { openStatementPassword, sealStatementPassword } from "./statement-imports";
import { googleRefreshAad, openVaultCredential, rotateVaultBatch } from "./vault-credentials";

const testUrl = process.env.PANAM_S3_TEST_URL;
const keys = {
  old: Buffer.alloc(32, 66).toString("base64url"),
  next: Buffer.alloc(32, 77).toString("base64url"),
};
const backupKeys = { next: keys.next };
const tokenValue = "synthetic-refresh";
const pdfValue = "synthetic-statement-\u00e9";
const brokerValue = "synthetic-investment-password";

// Encode fixtures independently using the pre-S3 writer's exact key and AAD formats.
function legacyEnvelope(value: string, aad: unknown) {
  const nonce = Buffer.alloc(12, 9);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keys.old, "base64url"), nonce);
  cipher.setAAD(Buffer.from(JSON.stringify(aad)));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["old", nonce, cipher.getAuthTag(), ciphertext] as const;
}

it.skipIf(!testUrl)(
  "rotates both credential stores in bounded, recoverable batches on disposable PostgreSQL",
  async () => {
    const url = new URL(testUrl!);
    if (
      url.protocol !== "postgresql:" ||
      url.hostname !== "127.0.0.1" ||
      url.search ||
      url.hash ||
      url.pathname !== "/panam_b1_b41"
    )
      throw new Error("Use disposable loopback PostgreSQL.");
    const db = pool(url.toString());
    const role = (username: string) => {
      const runtime = new URL(url);
      runtime.username = username;
      runtime.password = "";
      return pool(runtime.toString());
    };
    const app = role("panam_b1_app");
    const vault = role("panam_b1_vault");
    const operator = await db.connect();
    const owner = randomUUID(),
      foreign = randomUUID();
    const integration = randomUUID(),
      googleId = randomUUID();
    const statementId = "00000000-0000-4000-8000-000000000001";
    const investmentId = "00000000-0000-4000-8000-000000000002";
    const activeId = "00000000-0000-4000-8000-000000000003";
    const scope = { accountId: "bank", ruleId: null, institutionKey: "bank" };
    const investmentScope = { accountId: null, ruleId: null, institutionKey: "broker" };
    const batch = (mode: "apply" | "inventory", limit = 100, cursor?: string) =>
      rotateVaultBatch(operator, {
        keys,
        activeKeyId: "next",
        limit,
        mode,
        ...(cursor && { cursor }),
      });

    async function putPdf(
      id: string,
      accountId: string | null,
      institutionKey: string,
      envelope: readonly [string, Buffer, Buffer, Buffer],
    ) {
      await operator.query(
        `INSERT INTO panam.statement_passwords(owner_id,id,account_id,institution_key,key_id,nonce,tag,ciphertext)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(owner_id,id) DO UPDATE
       SET key_id=excluded.key_id,nonce=excluded.nonce,tag=excluded.tag,ciphertext=excluded.ciphertext`,
        [owner, id, accountId, institutionKey, ...envelope],
      );
    }
    const originalStatement = legacyEnvelope(pdfValue, [owner, scope]);
    const originalInvestment = legacyEnvelope(brokerValue, [owner, investmentScope]);
    const secrets = async () =>
      (await operator.query("SELECT * FROM panam.vault_secrets ORDER BY owner_id,id")).rows;
    const passwords = async () =>
      (await operator.query("SELECT * FROM panam.statement_passwords ORDER BY owner_id,id")).rows;
    const googleValue = (
      row: Awaited<ReturnType<typeof secrets>>[number],
      ring: Readonly<Record<string, string>> = keys,
    ) =>
      openVaultCredential(
        row,
        ring,
        googleRefreshAad(owner, integration, googleId, row.key_id),
      ).toString();
    const invariantRows = async () =>
      (
        await operator.query(
          `SELECT (SELECT to_jsonb(a) FROM panam.accounts a WHERE owner_id=$1) AS account,
            (SELECT to_jsonb(t) FROM panam.transactions t WHERE owner_id=$1) AS transaction,
            (SELECT to_jsonb(i) FROM panam.owner_identities i WHERE owner_id=$1) AS identity,
            (SELECT to_jsonb(r) FROM panam.guest_recovery r WHERE owner_id=$1) AS recovery,
            (SELECT to_jsonb(i) FROM panam.integrations i WHERE owner_id=$1) AS integration`,
          [owner],
        )
      ).rows;

    try {
      await operator.query("INSERT INTO panam.owners(id) VALUES($1),($2)", [owner, foreign]);
      await operator.query(`INSERT INTO public."user"(id,name,email) VALUES($1,'Synthetic',$2)`, [
        owner,
        `${owner}@example.invalid`,
      ]);
      await operator.query(
        "INSERT INTO panam.owner_identities(auth_user_id,owner_id) VALUES($1,$2)",
        [owner, owner],
      );
      await operator.query("INSERT INTO panam.guest_recovery(owner_id,digest) VALUES($1,$2)", [
        owner,
        createHash("sha256").update(owner).digest(),
      ]);
      await operator.query(
        `INSERT INTO panam.accounts(owner_id,id,name,type,balance_minor,created_at_ms,updated_at_ms,device_id)
       VALUES($1,'bank','Synthetic bank','bank',9900,1,1,'synthetic')`,
        [owner],
      );
      await operator.query(
        `INSERT INTO panam.transactions(owner_id,id,created_at_ms,updated_at_ms,device_id,amount_minor,occurred_at_ms,
         local_date,note,type,account_id,is_split,is_lending_repayment,is_card_payment_settlement)
       VALUES($1,'manual',1,1,'synthetic',100,1,'1970-01-01','','expense','bank',false,false,false)`,
        [owner],
      );
      await operator.query(
        `INSERT INTO panam.integrations(owner_id,id,provider,subject,status) VALUES($1,$2,'gmail','synthetic','connected')`,
        [owner, integration],
      );
      await operator.query(
        `INSERT INTO panam.vault_secrets(owner_id,id,integration_id,purpose,key_id,nonce,tag,ciphertext)
       VALUES($1,$2,$3,'google_refresh',$4,$5,$6,$7)`,
        [
          owner,
          googleId,
          integration,
          ...legacyEnvelope(tokenValue, [owner, integration, googleId, "google_refresh", "old"]),
        ],
      );
      await putPdf(statementId, "bank", "bank", originalStatement);
      await putPdf(investmentId, null, "broker", originalInvestment);
      const activeScope = { accountId: null, ruleId: null, institutionKey: "active" };
      const active = sealStatementPassword(
        owner,
        activeScope,
        "synthetic-active",
        "next",
        keys.next,
      );
      await putPdf(activeId, null, "active", [
        active.keyId,
        active.nonce,
        active.tag,
        active.ciphertext,
      ]);

      const invariants = await invariantRows();
      const beforeSecrets = await secrets();
      const beforePasswords = await passwords();
      expect(googleValue(beforeSecrets[0]!)).toBe(tokenValue);
      expect(openStatementPassword(owner, scope, beforePasswords[0]!, keys)).toBe(pdfValue);
      expect(openStatementPassword(owner, investmentScope, beforePasswords[1]!, keys)).toBe(
        brokerValue,
      );
      expect(openStatementPassword(owner, activeScope, beforePasswords[2]!, backupKeys)).toBe(
        "synthetic-active",
      );
      expect(() => openStatementPassword(foreign, scope, beforePasswords[0]!, keys)).toThrow();
      expect(() =>
        openStatementPassword(owner, investmentScope, beforePasswords[0]!, keys),
      ).toThrow();
      expect(() =>
        openVaultCredential(
          beforeSecrets[0]!,
          keys,
          googleRefreshAad(foreign, integration, googleId, "old"),
        ),
      ).toThrow();
      await withOwner(app, foreign, async (c) =>
        expect((await c.query("SELECT 1 FROM panam.statement_passwords")).rowCount).toBe(0),
      );
      await withOwner(vault, foreign, async (c) =>
        expect((await c.query("SELECT 1 FROM panam.vault_secrets")).rowCount).toBe(0),
      );
      const runtime = await vault.connect();
      try {
        await expect(
          rotateVaultBatch(runtime, { keys, activeKeyId: "next", mode: "inventory", limit: 1 }),
        ).rejects.toMatchObject({
          code: "42501",
          message: expect.stringMatching(/row-level security/i),
        });
      } finally {
        runtime.release();
      }

      await expect(
        rotateVaultBatch(operator, {
          keys: { ...keys, next: keys.old },
          activeKeyId: "next",
          mode: "apply",
          limit: 1,
        }),
      ).rejects.toThrow("distinct key material");
      const inventory = await batch("inventory");
      expect(inventory).toMatchObject({ processed: 4, retirementBlockers: 3, nextCursor: null });
      expect(inventory.counts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            credentialType: "google_refresh",
            keyId: "old",
            counts: expect.objectContaining({ needsRotation: 1 }),
          }),
          expect.objectContaining({
            credentialType: "pdf_password",
            keyId: "old",
            counts: expect.objectContaining({ needsRotation: 2 }),
          }),
        ]),
      );
      expect(await secrets()).toEqual(beforeSecrets);
      expect(await passwords()).toEqual(beforePasswords);

      const first = await batch("apply", 1);
      expect(first).toMatchObject({ processed: 1, nextCursor: expect.any(String) });
      expect(googleValue((await secrets())[0]!, backupKeys)).toBe(tokenValue);
      expect((await secrets())[0]!.key_id).toBe("next");
      expect(await passwords()).toEqual(beforePasswords);
      // Simulate a process interruption after the first committed batch.
      await expect(batch("inventory", 1, first.nextCursor!)).rejects.toThrow("cursor");
      expect(await batch("apply", 10, first.nextCursor!)).toMatchObject({
        processed: 3,
        retirementBlockers: 0,
        nextCursor: null,
      });
      const rotated = await passwords();

      const rotatedSecrets = await secrets();
      expect(rotatedSecrets[0]).toMatchObject({
        owner_id: owner,
        id: googleId,
        integration_id: integration,
        purpose: "google_refresh",
        key_id: "next",
      });
      expect(rotatedSecrets[0]!.nonce).not.toEqual(beforeSecrets[0]!.nonce);
      expect(rotatedSecrets[0]!.tag).not.toEqual(beforeSecrets[0]!.tag);
      expect(rotatedSecrets[0]!.ciphertext).not.toEqual(beforeSecrets[0]!.ciphertext);
      expect(googleValue(rotatedSecrets[0]!, backupKeys)).toBe(tokenValue);
      expect(openStatementPassword(owner, scope, rotated[0]!, backupKeys)).toBe(pdfValue);
      expect(openStatementPassword(owner, investmentScope, rotated[1]!, backupKeys)).toBe(
        brokerValue,
      );
      for (const [index, password] of rotated.slice(0, 2).entries()) {
        expect(password.nonce).not.toEqual(beforePasswords[index]!.nonce);
        expect(password.tag).not.toEqual(beforePasswords[index]!.tag);
        expect(password.ciphertext).not.toEqual(beforePasswords[index]!.ciphertext);
        expect(password).toMatchObject({
          id: beforePasswords[index]!.id,
          owner_id: owner,
          account_id: beforePasswords[index]!.account_id,
          institution_key: beforePasswords[index]!.institution_key,
          created_at: beforePasswords[index]!.created_at,
          updated_at: beforePasswords[index]!.updated_at,
        });
      }
      const verified = await rotateVaultBatch(operator, {
        keys: backupKeys,
        activeKeyId: "next",
        mode: "inventory",
        limit: 100,
      });
      expect(verified).toMatchObject({ retirementBlockers: 0, processed: 4, nextCursor: null });
      expect(verified.counts.every(({ counts }) => counts.active > 0)).toBe(true);
      await batch("apply");
      expect(await passwords()).toEqual(rotated);
      expect(await secrets()).toEqual(rotatedSecrets);
      expect(await invariantRows()).toEqual(invariants);

      await putPdf(statementId, "bank", "bank", originalStatement);
      await putPdf(investmentId, null, "broker", originalInvestment);
      const rollbackBaseline = await passwords();
      await operator.query(`
      CREATE FUNCTION panam.s3_fail_second() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic interruption'; END $$;
      CREATE TRIGGER s3_fail_second AFTER UPDATE OF key_id ON panam.statement_passwords
      FOR EACH ROW WHEN (NEW.institution_key = 'broker' AND NEW.key_id = 'next')
      EXECUTE FUNCTION panam.s3_fail_second();
    `);
      try {
        await expect(batch("apply")).rejects.toMatchObject({ code: "P0001" });
        expect(await passwords()).toEqual(rollbackBaseline);
      } finally {
        await operator.query(
          "DROP TRIGGER s3_fail_second ON panam.statement_passwords; DROP FUNCTION panam.s3_fail_second()",
        );
      }

      const concurrent = await app.connect();
      const replacement = sealStatementPassword(
        owner,
        scope,
        "synthetic-concurrent-update",
        "next",
        keys.next,
      );
      let rotation: ReturnType<typeof batch> | undefined;
      try {
        await concurrent.query("BEGIN");
        await concurrent.query("SELECT set_config('panam.owner_id',$1,true)", [owner]);
        const pid = (await concurrent.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
          .rows[0]!.pid;
        await concurrent.query(
          "UPDATE panam.statement_passwords SET key_id=$2,nonce=$3,tag=$4,ciphertext=$5 WHERE id=$1",
          [
            statementId,
            replacement.keyId,
            replacement.nonce,
            replacement.tag,
            replacement.ciphertext,
          ],
        );
        await concurrent.query("DELETE FROM panam.statement_passwords WHERE id=$1", [investmentId]);
        rotation = batch("apply");
        await expect
          .poll(
            async () =>
              (
                await db.query(
                  "SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",
                  [pid],
                )
              ).rowCount,
          )
          .toBeGreaterThan(0);
        await concurrent.query("COMMIT");
        expect(await rotation).toMatchObject({ retirementBlockers: 0 });
        expect(await passwords()).toHaveLength(2);
        expect(openStatementPassword(owner, scope, (await passwords())[0]!, backupKeys)).toBe(
          "synthetic-concurrent-update",
        );
      } finally {
        await concurrent.query("ROLLBACK");
        concurrent.release();
        await rotation?.catch(() => undefined);
      }

      await operator.query("UPDATE panam.vault_secrets SET ciphertext=$2 WHERE id=$1", [
        googleId,
        Buffer.alloc(0),
      ]);
      await operator.query("UPDATE panam.statement_passwords SET tag=$2 WHERE id=$1", [
        statementId,
        Buffer.alloc(16),
      ]);
      await operator.query("UPDATE panam.statement_passwords SET key_id='unknown' WHERE id=$1", [
        activeId,
      ]);
      await operator.query(
        `INSERT INTO panam.vault_secrets(owner_id,purpose,key_id,nonce,tag,ciphertext)
       VALUES($1,'statement_password','old',$2,$3,$4)`,
        [owner, Buffer.alloc(12), Buffer.alloc(16), Buffer.from("synthetic")],
      );
      const unreadable = [await secrets(), await passwords()];
      const issues = await batch("apply");
      expect(issues.retirementBlockers).toBe(4);
      expect(issues.counts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ counts: expect.objectContaining({ unknownKey: 1 }) }),
          expect.objectContaining({ counts: expect.objectContaining({ malformed: 1 }) }),
          expect.objectContaining({ counts: expect.objectContaining({ authenticationFailed: 1 }) }),
          expect.objectContaining({ counts: expect.objectContaining({ unsupportedPurpose: 1 }) }),
        ]),
      );
      expect([await secrets(), await passwords()]).toEqual(unreadable);
      expect(await invariantRows()).toEqual(invariants);

      try {
        execFileSync(process.execPath, ["backend/rotate-vault.mjs", "--limit", "25"], {
          env: {
            ...process.env,
            PANAM_VAULT_ROTATION_DATABASE_URL: url.toString(),
            VAULT_KEYS_JSON: JSON.stringify(keys),
            VAULT_ACTIVE_KEY_ID: "next",
          },
          encoding: "utf8",
          stdio: "pipe",
        });
        throw new Error("Unreadable credentials must block retirement.");
      } catch (error) {
        expect(error).toMatchObject({ status: 2 });
        const output = (error as { stdout: string }).stdout;
        expect(JSON.parse(output)).toMatchObject({ mode: "inventory", retirementBlockers: 4 });
        for (const value of [...Object.values(keys), tokenValue, pdfValue, brokerValue])
          expect(output).not.toContain(value);
      }
    } finally {
      // Keep the fixture isolated when re-running the suite on the disposable database.
      await operator.query("DELETE FROM panam.vault_secrets WHERE owner_id=$1", [owner]);
      await operator.query("DELETE FROM panam.statement_passwords WHERE owner_id=$1", [owner]);
      operator.release();
      await Promise.all([db.end(), app.end(), vault.end()]);
    }
  },
);
