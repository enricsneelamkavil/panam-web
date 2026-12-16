/**
 * B5.3b.1 regression — hosted PDF unlock returned `malformed`.
 * Root cause: pdfjs-dist tried to dynamically `import(GlobalWorkerOptions.workerSrc)`
 * (`./pdf.worker.mjs`) which is not packaged in the bundled serverless Function
 * (`Cannot find module .../pdf.worker.mjs`), so fake-worker setup failed.
 * Fix: register `WorkerMessageHandler` on `globalThis.pdfjsWorker` (main thread,
 * no runtime worker import). No document contents or passwords are logged.
 */
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { extractStatementPdf } from "./pdf-text";

it("registers pdfjs WorkerMessageHandler on the main thread (no runtime worker import)", () => {
  const g = globalThis as typeof globalThis & {
    pdfjsWorker?: { WorkerMessageHandler?: unknown };
  };
  expect(g.pdfjsWorker?.WorkerMessageHandler).toBeTypeOf("function");
});

it("extracts a synthetic unencrypted PDF", async () => {
  const result = await extractStatementPdf(
    readFileSync("e2e/fixtures/panam-b31-q7k4m2.pdf"),
  );
  expect(result.status).toBe("ok");
});

it("reports genuinely malformed input as malformed without throwing", async () => {
  expect((await extractStatementPdf(Buffer.from("not a pdf"))).status).toBe("malformed");
});

it("FI2.17: extracts dated INR transaction rows from a real multi-page synthetic statement", async () => {
  const result = await extractStatementPdf(
    readFileSync("e2e/fixtures/synthetic-multi-page-statement.pdf"),
  );
  expect(result.status).toBe("ok");
  if (result.status !== "ok") throw new Error("unreachable");
  expect(result.pageCount).toBe(2);
  expect(result.text).toContain("CAFE 2026-01-15 INR 100.00 DR");
  expect(result.text).toContain("CAFE 2026-01-16 INR 200.00 DR");
  // Repeated page header is structural, not a transaction row.
  expect((result.text.match(/HDFC Bank Statement Period/g) || []).length).toBe(2);
});
