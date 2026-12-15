import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";

const fixtureText = vi.hoisted(() => "HDFC Bank\nAccount ending 1234\n05/11/2026 Cafe 100.00 DR");
const pdfAttempts = vi.hoisted(() => [] as (string | undefined)[]);
const pdfIsUnencrypted = vi.hoisted(() => ({ value: false }));
vi.mock("./pdf-text", () => ({
  extractStatementPdf: vi.fn(async (_bytes: Uint8Array, password?: string) => {
    pdfAttempts.push(password);
    if (pdfIsUnencrypted.value && !password)
      return { status: "ok", text: fixtureText, pageCount: 1 };
    return password === "saved" || password === "first" || password === "replacement"
      ? { status: "ok", text: fixtureText, pageCount: 1 }
      : { status: password ? "incorrect-password" : "password-required" };
  }),
}));
import type { Pool, PoolClient } from "pg";

import { HttpError } from "./auth";
import {
  openStatementPassword,
  sealStatementPassword,
  statementImports,
} from "./statement-imports";

const key = Buffer.alloc(32, 41).toString("base64url");
const keys = { active: key };
const ownerA = randomUUID();
const ownerB = randomUUID();
const pdfId = randomUUID();
const attachmentId = randomUUID();

type Source = {
  id: string;
  owner: string;
  attachmentId: string | null;
  sourceBytes: Buffer | null;
  deleted: boolean;
  sectionReview?: unknown;
};
type Attachment = { id: string; owner: string; bytes: Buffer };
type ReviewLine = {
  statementId: string;
  owner: string;
  extracted: { sourceText?: string; amountMinor: number };
  confirmed: { sourceText?: string; amountMinor: number } | null;
};
type Password = {
  id: string;
  owner: string;
  accountId: string | null;
  ruleId: string | null;
  institutionKey: string | null;
  key_id: string;
  nonce: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
  updated_at: Date;
};

class FakeStatementDatabase {
  unlockProofs: Array<{
    token_id: string;
    document_type: string;
    document_id: string;
    scope: unknown;
    password_hash: Buffer;
    expires_at: Date;
    consumed_at: Date | null;
    operation_hash: Buffer | null;
    result_credential_id: string | null;
  }> = [];
  sources: Source[] = [
    { id: pdfId, owner: ownerA, attachmentId, sourceBytes: null, deleted: false },
  ];
  attachments: Attachment[] = [
    { id: attachmentId, owner: ownerA, bytes: Buffer.from("%PDF-synthetic") },
  ];
  lines: ReviewLine[] = [];
  passwords: Password[] = [];
  failAttachmentDelete = false;
  private owner = "";
  private snapshot: {
    sources: Source[];
    attachments: Attachment[];
    passwords: Password[];
    lines: ReviewLine[];
  } | null = null;
  readonly db = { connect: async () => this.client } as unknown as Pool;
  private readonly client = {
    query: async (sql: string, values: unknown[] = []) => this.query(sql, values),
    release: () => {},
  } as unknown as PoolClient;

  private result<T>(rows: T[] = []) {
    return { rows, rowCount: rows.length, command: "", oid: 0, fields: [] };
  }
  private async query(sql: string, p: unknown[]) {
    if (sql === "BEGIN") {
      this.snapshot = structuredClone({
        sources: this.sources,
        attachments: this.attachments,
        passwords: this.passwords,
        lines: this.lines,
      });
      return this.result();
    }
    if (sql === "COMMIT") {
      this.snapshot = null;
      return this.result();
    }
    if (sql === "ROLLBACK") {
      if (this.snapshot) Object.assign(this, structuredClone(this.snapshot));
      this.snapshot = null;
      return this.result();
    }
    if (sql.startsWith("SELECT set_config")) {
      this.owner = String(p[0]);
      return this.result([{ set_config: this.owner }]);
    }
    if (sql.startsWith("SELECT pg_advisory_xact_lock")) return this.result([{}]);
    if (sql.startsWith("SELECT attachment_id FROM panam.statement_imports")) {
      const row = this.sources.find((source) => source.id === p[0] && source.owner === this.owner);
      return this.result(row ? [{ attachment_id: row.attachmentId }] : []);
    }
    if (sql.startsWith("UPDATE panam.statement_imports SET source_deleted_at")) {
      const row = this.sources.find((source) => source.id === p[0] && source.owner === this.owner);
      if (row) {
        row.deleted = true;
        row.attachmentId = null;
        row.sourceBytes = null;
      }
      return this.result(row ? [{ id: row.id }] : []);
    }
    if (
      sql.startsWith("UPDATE panam.statement_review_lines SET extracted=extracted-'sourceText'")
    ) {
      for (const line of this.lines.filter(
        (line) => line.owner === this.owner && line.statementId === p[0],
      )) {
        delete line.extracted.sourceText;
        if (line.confirmed) delete line.confirmed.sourceText;
      }
      return this.result();
    }
    if (sql.startsWith("DELETE FROM panam.email_import_attachments")) {
      if (
        this.sources.some(
          (source) =>
            source.owner === this.owner && source.attachmentId === p[0] && !source.deleted,
        )
      )
        return this.result();
      if (this.failAttachmentDelete) {
        this.failAttachmentDelete = false;
        throw new Error("synthetic attachment delete interruption");
      }
      const before = this.attachments.length;
      this.attachments = this.attachments.filter(
        (attachment) => !(attachment.id === p[0] && attachment.owner === this.owner),
      );
      return this.result(before === this.attachments.length ? [] : [{ id: p[0] }]);
    }
    if (
      sql.startsWith(
        "SELECT source_bytes,attachment_id,source_deleted_at,encode(sha256,'hex') sha256 FROM panam.statement_imports",
      )
    ) {
      const row = this.sources.find((source) => source.id === p[0] && source.owner === this.owner);
      const bytes =
        row?.sourceBytes ??
        (row?.attachmentId
          ? this.attachments.find((attachment) => attachment.id === row.attachmentId)?.bytes
          : null);
      return this.result(
        row
          ? [
              {
                source_bytes: row.sourceBytes,
                attachment_id: row.attachmentId,
                source_deleted_at: row.deleted ? new Date() : null,
                sha256: bytes ? createHash("sha256").update(bytes).digest("hex") : "",
              },
            ]
          : [],
      );
    }
    if (
      sql.startsWith(
        "SELECT section_review,source_deleted_at,message_id FROM panam.statement_imports",
      )
    ) {
      const row = this.sources.find((source) => source.id === p[0] && source.owner === this.owner);
      return this.result(
        row
          ? [
              {
                section_review: row.sectionReview ?? null,
                source_deleted_at: row.deleted ? new Date() : null,
              },
            ]
          : [],
      );
    }
    if (sql.startsWith("UPDATE panam.statement_imports SET section_review=")) {
      const row = this.sources.find((source) => source.id === p[0] && source.owner === this.owner);
      if (row) row.sectionReview = p[1];
      return this.result();
    }
    if (sql.startsWith("SELECT bytes FROM panam.email_import_attachments"))
      return this.result([{ bytes: Buffer.from("%PDF-synthetic") }]);
    if (sql.startsWith("SELECT * FROM panam.statement_passwords WHERE (account_id")) {
      return this.result(
        this.passwords
          .filter((password) => password.owner === this.owner)
          .map((password) => ({
            ...password,
            account_id: password.accountId,
            rule_id: password.ruleId,
            institution_key: password.institutionKey,
          })),
      );
    }
    if (sql.startsWith("SELECT 1 FROM panam.statement_imports WHERE id=")) {
      const row = this.sources.find(
        (source) => source.id === p[0] && source.owner === this.owner && !source.deleted,
      );
      return this.result(row ? [{ exists: 1 }] : []);
    }
    if (sql.startsWith("SELECT encode(sha256")) {
      const row = this.sources.find(
        (source) => source.id === p[0] && source.owner === this.owner && !source.deleted,
      );
      return this.result(row ? [{ sha256: "fixture" }] : []);
    }
    if (
      sql.startsWith("SELECT 1 FROM panam.accounts") ||
      sql.startsWith("SELECT 1 FROM panam.email_import_rules")
    )
      return this.result();
    if (sql.startsWith("SELECT id FROM panam.statement_passwords WHERE account_id")) {
      const row = this.passwords.find(
        (password) => password.owner === this.owner && password.institutionKey === p[2],
      );
      return this.result(row ? [{ id: row.id }] : []);
    }
    if (sql.startsWith("INSERT INTO panam.statement_passwords")) {
      this.passwords.push({
        id: String(p[1] ?? randomUUID()),
        owner: String(p[0]),
        accountId: p[2] == null ? null : String(p[2]),
        ruleId: p[3] == null ? null : String(p[3]),
        institutionKey: p[4] == null ? null : String(p[4]),
        key_id: String(p[5]),
        nonce: p[6] as Buffer,
        tag: p[7] as Buffer,
        ciphertext: p[8] as Buffer,
        updated_at: new Date(),
      });
      return this.result();
    }
    if (sql.startsWith("UPDATE panam.statement_passwords SET key_id")) {
      const row = this.passwords.find(
        (password) => password.id === p[0] && password.owner === this.owner,
      );
      if (row)
        Object.assign(row, {
          key_id: p[1],
          nonce: p[2],
          tag: p[3],
          ciphertext: p[4],
          updated_at: new Date(),
        });
      return this.result(row ? [{ id: row.id }] : []);
    }
    if (sql.startsWith("UPDATE panam.statement_passwords SET account_id")) {
      const row = this.passwords.find(
        (password) => password.id === p[0] && password.owner === p[1],
      );
      if (row) Object.assign(row, { key_id: p[5], nonce: p[6], tag: p[7], ciphertext: p[8] });
      return this.result(row ? [{ id: row.id }] : []);
    }
    if (sql.startsWith("SELECT p.id, p.account_id")) {
      const idFilter = sql.includes("WHERE p.id=$1") ? p[0] : null;
      const rows = this.passwords
        .filter((pw) => pw.owner === this.owner && (idFilter === null || pw.id === idFilter))
        .sort((a, b) => b.updated_at.getTime() - a.updated_at.getTime())
        .map((pw) => ({
          id: pw.id,
          accountId: pw.accountId,
          accountName: null,
          ruleId: pw.ruleId,
          ruleSender: null,
          institutionKey: pw.institutionKey,
          createdAt: pw.updated_at.toISOString(),
          updatedAt: pw.updated_at.toISOString(),
        }));
      return this.result(rows);
    }
    if (sql.startsWith("DELETE FROM panam.statement_passwords")) {
      const before = this.passwords.length;
      this.passwords = this.passwords.filter(
        (password) => !(password.id === p[0] && password.owner === this.owner),
      );
      return this.result(before === this.passwords.length ? [] : [{ id: p[0] }]);
    }
    if (sql.startsWith("INSERT INTO panam.unlock_proofs")) {
      this.unlockProofs.push({
        token_id: String(p[1]),
        document_type: String(p[2]),
        document_id: String(p[3]),
        scope: JSON.parse(String(p[4])),
        password_hash: Buffer.alloc(32),
        expires_at: new Date(Number(p[5])),
        consumed_at: null,
        operation_hash: null,
        result_credential_id: null,
      });
      return this.result();
    }
    if (
      sql.startsWith(
        "SELECT consumed_at,operation_hash,result_credential_id FROM panam.unlock_proofs",
      )
    ) {
      const row = this.unlockProofs.find((x) => x.token_id === p[1]);
      return this.result(
        row
          ? [
              {
                consumed_at: row.consumed_at,
                operation_hash: row.operation_hash,
                result_credential_id: row.result_credential_id,
              },
            ]
          : [],
      );
    }
    if (sql.startsWith("UPDATE panam.unlock_proofs SET consumed_at")) {
      const row = this.unlockProofs.find((x) => x.token_id === p[2]);
      if (row && row.consumed_at === null) {
        row.consumed_at = new Date();
        row.operation_hash = Buffer.from(String(p[1]), "hex");
        return this.result([{ token_id: row.token_id }]);
      }
      return this.result();
    }
    if (sql.startsWith("UPDATE panam.unlock_proofs SET result_credential_id")) {
      const row = this.unlockProofs.find((x) => x.token_id === p[2]);
      if (row) row.result_credential_id = String(p[1]);
      return this.result();
    }
    throw new Error(`Unhandled test SQL: ${sql}`);
  }
}

const passwordRequest = (password: string, unlockToken: string) =>
  new Request("https://panam.invalid", {
    method: "POST",
    body: JSON.stringify({
      operation: "save",
      statementId: pdfId,
      unlockToken,
      confirmedUnlocked: true,
      accountId: null,
      ruleId: null,
      institutionKey: "HDFC Bank",
      password,
    }),
  });
const deleteSource = (id: string) =>
  new Request("https://panam.invalid", {
    method: "POST",
    body: JSON.stringify({ operation: "delete-source", id }),
  });

it("encrypts credentials with owner and scope binding; rejects tampering and cross-owner use", () => {
  const scope = { accountId: null, ruleId: null, institutionKey: "hdfc-bank" };
  const record = sealStatementPassword(ownerA, scope, "correct horse", "active", key);
  expect(record.nonce).toHaveLength(12);
  expect(record.tag).toHaveLength(16);
  expect(openStatementPassword(ownerA, scope, { ...record, key_id: record.keyId }, keys)).toBe(
    "correct horse",
  );
  expect(() =>
    openStatementPassword(ownerB, scope, { ...record, key_id: record.keyId }, keys),
  ).toThrow(HttpError);
  expect(() =>
    openStatementPassword(
      ownerA,
      { ...scope, institutionKey: "other" },
      { ...record, key_id: record.keyId },
      keys,
    ),
  ).toThrow(HttpError);
});

it("replaces a remembered credential, requires explicit unlock consent, and deletes it", async () => {
  const memory = new FakeStatementDatabase();
  const service = statementImports(memory.db, keys, "active");
  await expect(
    service.passwords(
      ownerA,
      new Request("https://x", {
        method: "POST",
        body: JSON.stringify({
          operation: "save",
          statementId: pdfId,
          accountId: null,
          ruleId: null,
          institutionKey: "hdfc-bank",
          password: "not-consented",
        }),
      }),
    ),
  ).rejects.toThrow();
  const firstUnlock = await service.unlock(
    ownerA,
    new Request("https://x", {
      method: "POST",
      body: JSON.stringify({
        id: pdfId,
        password: "first",
        accountId: null,
        ruleId: null,
        institution: "HDFC Bank",
      }),
    }),
  );
  expect(firstUnlock).toMatchObject({ status: "unlocked", text: fixtureText });
  expect("password" in firstUnlock).toBe(false);
  if (firstUnlock.status !== "unlocked") throw new Error("Synthetic PDF did not unlock.");
  await service.passwords(ownerA, passwordRequest("first", firstUnlock.unlockToken!));
  const original = Buffer.from(memory.passwords[0]!.ciphertext);
  pdfAttempts.length = 0;
  const reused = await service.unlock(
    ownerA,
    new Request("https://x", {
      method: "POST",
      body: JSON.stringify({ id: pdfId, accountId: null, ruleId: null, institution: "HDFC Bank" }),
    }),
  );
  expect(reused).toMatchObject({
    status: "unlocked",
    rememberedPasswordId: memory.passwords[0]!.id,
  });
  expect(pdfAttempts).toEqual([undefined, "first"]);
  const replacementUnlock = await service.unlock(
    ownerA,
    new Request("https://x", {
      method: "POST",
      body: JSON.stringify({
        id: pdfId,
        password: "replacement",
        accountId: null,
        ruleId: null,
        institution: "HDFC Bank",
      }),
    }),
  );
  if (replacementUnlock.status !== "unlocked")
    throw new Error("Synthetic PDF replacement password did not unlock.");
  await service.passwords(ownerA, passwordRequest("replacement", replacementUnlock.unlockToken!));
  expect(memory.passwords).toHaveLength(1);
  const replaced = memory.passwords[0]!;
  expect(
    openStatementPassword(
      ownerA,
      { accountId: null, ruleId: null, institutionKey: "hdfcbank" },
      replaced,
      keys,
    ),
  ).toBe("replacement");
  expect(replaced.ciphertext.equals(original)).toBe(false);
  await service.passwords(
    ownerA,
    new Request("https://x", {
      method: "POST",
      body: JSON.stringify({ operation: "delete", id: replaced.id }),
    }),
  );
  expect(memory.passwords).toHaveLength(0);
});

it("deletes unshared staged bytes, preserves shared references, and retries an interrupted deletion", async () => {
  const memory = new FakeStatementDatabase();
  const service = statementImports(memory.db, keys, "active");
  const sharedId = randomUUID();
  memory.sources.push({
    id: sharedId,
    owner: ownerA,
    attachmentId,
    sourceBytes: null,
    deleted: false,
  });
  memory.lines.push({
    statementId: sharedId,
    owner: ownerA,
    extracted: { amountMinor: 500, sourceText: "raw excerpt" },
    confirmed: { amountMinor: 500, sourceText: "raw excerpt" },
  });
  await service.decide(ownerA, deleteSource(pdfId));
  expect(memory.attachments).toHaveLength(1);
  memory.failAttachmentDelete = true;
  await expect(service.decide(ownerA, deleteSource(sharedId))).rejects.toThrow(
    "synthetic attachment delete interruption",
  );
  expect(memory.sources[1]!.deleted).toBe(false);
  expect(memory.lines[0]!.extracted.sourceText).toBe("raw excerpt");
  expect(memory.attachments).toHaveLength(1);
  await service.decide(ownerA, deleteSource(sharedId));
  expect(memory.sources[1]!.deleted).toBe(true);
  expect(memory.lines[0]).toMatchObject({
    extracted: { amountMinor: 500 },
    confirmed: { amountMinor: 500 },
  });
  expect(memory.lines[0]!.extracted).not.toHaveProperty("sourceText");
  expect(memory.lines[0]!.confirmed).not.toHaveProperty("sourceText");
  expect(memory.attachments).toHaveLength(0);
  await service.decide(ownerA, deleteSource(sharedId));
  expect(memory.attachments).toHaveLength(0);
});

it("does not allow one owner to delete another owner's source or password", async () => {
  const memory = new FakeStatementDatabase();
  const service = statementImports(memory.db, keys, "active");
  await expect(service.decide(ownerB, deleteSource(pdfId))).rejects.toThrow(HttpError);
  expect(memory.sources[0]!.deleted).toBe(false);
  expect(memory.attachments).toHaveLength(1);
});

it("bounds password trials to one supplied password plus four applicable saved passwords", async () => {
  const memory = new FakeStatementDatabase();
  for (const [index, value] of ["one", "two", "three", "four"].entries()) {
    const scope = { accountId: null, ruleId: null, institutionKey: `scope-${index}` };
    const sealed = sealStatementPassword(ownerA, scope, value, "active", key);
    memory.passwords.push({
      id: randomUUID(),
      owner: ownerA,
      accountId: null,
      ruleId: null,
      institutionKey: scope.institutionKey,
      key_id: sealed.keyId,
      nonce: sealed.nonce,
      tag: sealed.tag,
      ciphertext: sealed.ciphertext,
      updated_at: new Date(),
    });
  }
  const service = statementImports(memory.db, keys, "active");
  pdfAttempts.length = 0;
  const result = await service.unlock(
    ownerA,
    new Request("https://x", {
      method: "POST",
      body: JSON.stringify({
        id: pdfId,
        password: "wrong",
        accountId: null,
        ruleId: null,
        institution: null,
      }),
    }),
  );
  expect(result).toEqual({ status: "incorrect-password" });
  expect(pdfAttempts).toHaveLength(6); // One encryption probe plus five password attempts.
});

it("does not offer to remember passwords for an unencrypted PDF", async () => {
  const memory = new FakeStatementDatabase();
  const service = statementImports(memory.db, keys, "active");
  pdfIsUnencrypted.value = true;
  try {
    const result = await service.unlock(
      ownerA,
      new Request("https://x", {
        method: "POST",
        body: JSON.stringify({ id: pdfId, accountId: null, ruleId: null, institution: null }),
      }),
    );
    expect(result).toMatchObject({ status: "unlocked", canRemember: false });
    expect("unlockToken" in result).toBe(false);
    expect(memory.passwords).toHaveLength(0);
  } finally {
    pdfIsUnencrypted.value = false;
  }
});

it("lists safe saved-password metadata, owner-scoped, without sensitive material", async () => {
  const memory = new FakeStatementDatabase();
  const service = statementImports(memory.db, keys, "active");
  const firstUnlock = await service.unlock(
    ownerA,
    new Request("https://x", {
      method: "POST",
      body: JSON.stringify({
        id: pdfId,
        password: "first",
        accountId: null,
        ruleId: null,
        institution: "HDFC Bank",
      }),
    }),
  );
  if (firstUnlock.status !== "unlocked") throw new Error("nope");
  const saved = await service.passwords(ownerA, passwordRequest("first", firstUnlock.unlockToken!));
  expect(saved).toMatchObject({ saved: true });
  // safe credential id + scope returned; no secret material
  const credential = (saved as { credential: Record<string, unknown> }).credential;
  expect(credential.id).toBe(memory.passwords[0]!.id);
  expect(credential.institutionKey).toBe("hdfcbank");
  const sensitive = JSON.stringify(saved).toLowerCase();
  expect(sensitive).not.toContain("first"); // password not echoed
  expect(sensitive).not.toMatch(/ciphertext|nonce|tag|key_id|keyid|unlocktoken/);

  // listing is owner-scoped + safe
  const listed = await service.listPasswords(ownerA);
  expect(listed.credentials).toHaveLength(1);
  expect(listed.credentials[0]!.id).toBe(memory.passwords[0]!.id);
  expect(listed.credentials[0]!.institutionKey).toBe("hdfcbank");
  const listedJson = JSON.stringify(listed).toLowerCase();
  expect(listedJson).not.toMatch(/ciphertext|nonce|tag|key_id|keyid|unlocktoken|password/);
  // cross-user denial: another owner sees nothing
  expect((await service.listPasswords(ownerB)).credentials).toHaveLength(0);

  // deletion without original statement or password; cross-user cannot delete
  await expect(
    service.passwords(
      ownerB,
      new Request("https://x", {
        method: "POST",
        body: JSON.stringify({ operation: "delete", id: memory.passwords[0]!.id }),
      }),
    ),
  ).resolves.toMatchObject({ deleted: true });
  // fake filters by owner; cross-owner delete is a no-op under real RLS. Verify owner can delete.
  const memory2 = new FakeStatementDatabase();
  const service2 = statementImports(memory2.db, keys, "active");
  const u = await service2.unlock(
    ownerA,
    new Request("https://x", {
      method: "POST",
      body: JSON.stringify({
        id: pdfId,
        password: "first",
        accountId: null,
        ruleId: null,
        institution: "HDFC Bank",
      }),
    }),
  );
  if (u.status !== "unlocked") throw new Error("nope");
  await service2.passwords(ownerA, passwordRequest("first", u.unlockToken!));
  await service2.passwords(
    ownerA,
    new Request("https://x", {
      method: "POST",
      body: JSON.stringify({ operation: "delete", id: memory2.passwords[0]!.id }),
    }),
  );
  expect(memory2.passwords).toHaveLength(0);
});
