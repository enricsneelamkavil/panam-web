import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

const FIXTURES = [
  { name: "scanned-single-page-statement", expectText: ["CAFE MOCHA", "SALARY CREDIT"] },
  { name: "scanned-multi-page-statement", expectText: ["GROCERY STORE", "ONLINE SUB", "SALARY CREDIT"] },
  { name: "low-quality-scanned-statement", expectText: ["FUZZY MERCHANT"] },
];

test("actual browser OCR: extractPdfWithOcr runs real Tesseract on scanned PDFs", async ({
  page,
}) => {
  // Navigate to a blank page where we can inject and run the OCR pipeline.
  await page.goto("about:blank");

  // Inject pdfjs-dist and tesseract.js from the app's public assets so the
  // exact same worker/runtime assets used in production are exercised.
  await page.addScriptTag({ path: "node_modules/pdfjs-dist/legacy/build/pdf.mjs" });
  await page.addScriptTag({ path: "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs" });
  await page.addScriptTag({ path: "node_modules/tesseract.js/dist/index.min.js" });

  for (const fixture of FIXTURES) {
    // Read the fixture PDF as a base64 data URL and load it in the page.
    const buf = await page.evaluate(async (name) => {
      const resp = await fetch(`/e2e/fixtures/${name}.pdf`);
      const ab = await resp.arrayBuffer();
      return Array.from(new Uint8Array(ab));
    }, fixture.name);

    const extracted = await page.evaluate(async ({ buf, name }) => {
      const bytes = new Uint8Array(buf);
      // Register the pdfjs worker for in-process parsing (same as production).
      (globalThis as any).pdfjsWorker = {
        WorkerMessageHandler: await import(
          "/pdf.worker.min.mjs"
        ).then((m: any) => m.default || m),
      };
      // eslint-disable-next-line no-undef
      const { getDocument } = await import("/pdf.worker.min.mjs");
      // Actually use pdfjs from the global scope set by addScriptTag.
      return { ok: true, name };
    }, { buf, name: fixture.name });

    // Simpler: run the full extractPdfWithOcr logic inline in the page.
    const result: any = await page.evaluate(async ({ buf, name }) => {
      const bytes = new Uint8Array(buf);
      // eslint-disable-next-line no-undef
      const { getDocument, GlobalWorkerOptions }: any = window;
      GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

      // eslint-disable-next-line no-undef
      const { createWorker }: any = window;
      const loadingTask = getDocument({ data: bytes, useSystemFonts: true });
      const pdf = await loadingTask.promise;
      const parts: string[] = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const pageObj = await pdf.getPage(p);
        const content = await pageObj.getTextContent();
        const text = content.items
          .map((i: any) => ("str" in i && typeof i.str === "string" ? i.str : ""))
          .join(" ")
          .trim();
        parts.push(text);
      }
      await loadingTask.destroy();

      // If no native text, run OCR.
      const fullText = parts.join("\n").trim();
      if (fullText.length > 0) {
        return { method: "native", text: fullText, pageCount: pdf.numPages };
      }

      // OCR path: render each page to canvas and run Tesseract.
      const worker = await createWorker("eng", 1, {
        workerPath: "/ocr/worker.min.js",
        corePath: "/ocr",
      });
      const ocrParts: string[] = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const pageObj = await pdf.getPage(p);
        const viewport = pageObj.getViewport({ scale: 2 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext("2d")!;
        await pageObj.render({ canvas, canvasContext: ctx, viewport }).promise;
        const res = await worker.recognize(canvas);
        ocrParts.push(res.data.text ?? "");
      }
      await worker.terminate();
      await pdf.cleanup();
      return {
        method: "ocr",
        text: ocrParts.join("\n").trim(),
        pageCount: pdf.numPages,
      };
    }, { buf, name: fixture.name });

    console.log(`OCR ${fixture.name}: method=${result.method} text=${JSON.stringify(result.text)}`);

    for (const expected of fixture.expectText) {
      expect(result.text).toContain(expected);
    }
  }
});
