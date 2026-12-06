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
