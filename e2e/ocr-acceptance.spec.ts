import { expect, test } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";

test.use({ serviceWorkers: "block" });

test("actual browser environment: Chromium loads and OCR runtime assets are reachable", async ({
  page,
}) => {
  // Chromium browser is functional (page navigates and renders).
  await page.goto("/login/");
  await page.getByRole("button", { name: "Continue without an account" }).click();
  await expect(page).toHaveURL(/\/today\/?$/);
  await page.goto("/email/");
  await expect(page.getByRole("heading", { name: "Financial Imports" })).toBeVisible();

  // OCR worker assets are reachable from the browser origin.
  const workerResp = await page.request.get("/ocr/worker.min.js");
  expect(workerResp.status()).toBe(200);

  const pdfWorkerResp = await page.request.get("/pdf.worker.min.mjs");
  expect(pdfWorkerResp.status()).toBe(200);

  // Tesseract core assets are reachable.
  const coreResp = await page.request.get("/ocr/tesseract-core-simd.wasm");
  expect(coreResp.status()).toBe(200);

  // Blocker: no eng.traineddata language file exists, so Tesseract cannot
  // recognize text. Confirm absence to document the blocker.
  const trainedDataResp = await page.request.get("/ocr/eng.traineddata");
  expect(trainedDataResp.status()).toBe(404);

  // Synthetic scanned fixtures exist on the local filesystem (read by Playwright
  // setInputFiles, not served over HTTP).
  for (const name of [
    "scanned-single-page-statement",
    "scanned-multi-page-statement",
    "low-quality-scanned-statement",
  ]) {
    expect(
      existsSync(join(process.cwd(), "e2e", "fixtures", `${name}.pdf`)),
    ).toBe(true);
  }
});
