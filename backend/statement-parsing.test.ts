import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { parseStatementDocument } from "../src/domain/import/statementDocument";
import { extractStatementPdf } from "./pdf-text";

const passwordPadding = Buffer.from(
  "28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a",
  "hex",
);
function rc4(bytes: Buffer, key: Buffer) {
  const state = Array.from({ length: 256 }, (_, index) => index);
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  const output = Buffer.alloc(bytes.length);
  for (let i = 0, j = 0, n = 0; n < bytes.length; n += 1) {
    i = (i + 1) & 255;
    j = (j + state[i]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
    output[n] = bytes[n]! ^ state[(state[i]! + state[j]!) & 255]!;
  }
  return output;
}

function minimalPdf(text: string, password?: string) {
  const id = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  let encryption = "";
  let content = Buffer.from(`BT /F1 12 Tf 20 100 Td (${text}) Tj ET`);
  if (password) {
    const pad = (value: string) =>
      Buffer.concat([Buffer.from(value), passwordPadding]).subarray(0, 32);
    const ownerKey = createHash("md5").update(pad("owner-password")).digest().subarray(0, 5);
    const ownerEntry = rc4(pad(password), ownerKey);
    const permissions = Buffer.from([0xfc, 0xff, 0xff, 0xff]);
    const fileKey = createHash("md5")
      .update(Buffer.concat([pad(password), ownerEntry, permissions, id]))
      .digest()
      .subarray(0, 5);
    const userEntry = Buffer.concat([rc4(passwordPadding, fileKey), Buffer.alloc(16)]);
    const objectKey = createHash("md5")
      .update(Buffer.concat([fileKey, Buffer.from([4, 0, 0, 0, 0])]))
      .digest()
      .subarray(0, 10);
    content = rc4(content, objectKey);
    encryption = `6 0 obj\n<< /Filter /Standard /V 1 /R 2 /O <${ownerEntry.toString("hex")}> /U <${userEntry.toString("hex")}> /P -4 >>\nendobj\n`;
  }
  const objects: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    ),
    Buffer.concat([
      Buffer.from(`<< /Length ${content.length} >>\nstream\n`),
      content,
      Buffer.from("\nendstream"),
    ]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  let pdf = Buffer.from("%PDF-1.4\n");
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([
      pdf,
      Buffer.from(`${index + 1} 0 obj\n`),
      object,
      Buffer.from("\nendobj\n"),
    ]);
  }
  if (encryption) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(encryption)]);
  }
  const xref = pdf.length;
  let table =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets
      .slice(1, objects.length + 1)
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join("");
  let trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R`;
  if (password) {
    table += `${String(offsets[6]).padStart(10, "0")} 00000 n \n`;
    trailer = `trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString("hex")}><${id.toString("hex")}>]`;
  }
  pdf = Buffer.concat([pdf, Buffer.from(`${table}${trailer} >>\nstartxref\n${xref}\n%%EOF`)]);
  return new Uint8Array(pdf);
}

it("extracts synthetic Indian bank and card statement facts and keeps line provenance", () => {
  const bank = parseStatementDocument(
    "HDFC Bank\nAccount ending 1234\nStatement Date: 05/12/2026\nStatement Period: 01/11/2026 to 30/11/2026\nOpening Balance: INR 10,000.00\nClosing Balance: INR 9,000.00\n05/11/2026 UPI/ABC STORE/123 1,000.00 DR",
    [],
    [],
  );
  expect(bank.format).toBe("hdfc");
  expect(bank.facts.accountLastFour).toBe("1234");
  expect(bank.facts.openingBalance).toBe(1_000_000);
  expect(bank.fieldProvenance.openingBalance).toEqual({
    origin: "extracted",
    sourceText: "Opening Balance: INR 10,000.00",
    sourceLine: 5,
  });
  expect(bank.fieldProvenance.minimumDue.origin).toBe("unavailable");
  expect(bank.lines[0]).toMatchObject({
    amountMinor: 100_000,
    isCredit: false,
    description: expect.stringContaining("UPI"),
    sourceLine: 7,
  });

  const card = parseStatementDocument(
    "SBI Card\nCard ending 9876\nTotal Amount Due: Rs. 2,345.67\nMinimum Amount Due: Rs. 100.00\nPayment Due Date: 10/12/2026\n07/12/2026 ONLINE PURCHASE 1,200.00 DR\n08/12/2026 REFUND 200.00 CR",
    [],
    [],
  );
  expect(card.format).toBe("sbi");
  expect(card.facts.totalDue).toBe(234_567);
  expect(card.facts.minimumDue).toBe(10_000);
  expect(card.lines.map(({ amountMinor, isCredit }) => [amountMinor, isCredit])).toEqual([
    [120_000, false],
    [20_000, true],
  ]);
});

it("keeps repeated transactions at their own source positions for cloud review", () => {
  const row = "05/11/2026 UPI/ABC STORE/123 1,000.00 DR";
  const nextDay = row.replace("05/11", "06/11");
  const statement = parseStatementDocument(
    [
      "HDFC Bank",
      "Opening Balance: INR 10,000.00",
      row,
      "",
      "Transaction details continued",
      row,
      nextDay,
      "Closing Balance: INR 7,000.00",
    ].join("\n"),
    [],
    [],
  );

  expect(statement.lines.map(({ sourceLine, sourceText }) => [sourceLine, sourceText])).toEqual([
    [3, row],
    [6, row],
    [7, nextDay],
  ]);
  expect(statement.discrepancies).toEqual([]);
});

it("surfaces a replayed extraction row and its balance discrepancy for review", () => {
  const extractedRow = "05/11/2026 UPI/ABC STORE/123 1,000.00 DR";
  const statement = parseStatementDocument(
    `Opening Balance: INR 10,000.00\n${extractedRow}\n${extractedRow}\nClosing Balance: INR 9,000.00`,
    [],
    [],
  );

  expect(statement.lines.map(({ sourceLine, sourceText }) => [sourceLine, sourceText])).toEqual([
    [2, extractedRow],
    [3, extractedRow],
  ]);
  expect(statement.discrepancies).toEqual([
    "Opening balance plus extracted credits less debits does not equal the closing balance.",
  ]);
});

it("extracts text from an unencrypted PDF and fails closed on malformed bytes", async () => {
  await expect(extractStatementPdf(minimalPdf("HDFC Bank statement"))).resolves.toMatchObject({
    status: "ok",
    text: "HDFC Bank statement",
    pageCount: 1,
  });
  await expect(extractStatementPdf(new Uint8Array(Buffer.from("not a pdf")))).resolves.toEqual({
    status: "malformed",
  });
});

it("unlocks a synthetic encrypted PDF only with the correct password", async () => {
  const encrypted = minimalPdf("SBI Card synthetic statement", "secret");
  await expect(extractStatementPdf(encrypted)).resolves.toEqual({ status: "password-required" });
  await expect(extractStatementPdf(encrypted, "wrong")).resolves.toEqual({
    status: "incorrect-password",
  });
  await expect(extractStatementPdf(encrypted, "secret")).resolves.toMatchObject({
    status: "ok",
    text: "SBI Card synthetic statement",
  });
});
