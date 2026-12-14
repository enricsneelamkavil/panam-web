/** Browser-only PDF extraction; no upload/backend. */
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import { createWorker } from "tesseract.js";

if (typeof window !== "undefined") GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

// --- Conservative extraction bounds (local-first; no hosted/third-party OCR) ---
// Document size ceiling so a single statement cannot exhaust memory.
export const MAX_DOCUMENT_SIZE_BYTES = 25 * 1024 * 1024;
// Page ceiling so a long document cannot bind the UI thread.
export const MAX_PAGES = 50;
// OCR is expensive: cap the number of pages sent to the OCR worker per document.
export const MAX_OCR_PAGES = 20;
// Render resolution ceiling for OCR page renders.
export const OCR_RENDER_SCALE = 2;
// Bounded credential unlock attempts (applied by the caller across saved passwords).
export const MAX_EXTRACTION_ATTEMPTS = 5;

export class PdfBoundsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfBoundsError";
  }
}

export type PageTextResult = {
  page: number;
  method: "native" | "ocr" | "failed";
  text: string;
  hasExtractableText: boolean;
  /** OCR confidence (0-100) only when genuinely returned by the OCR engine. */
  confidence?: number;
  error?: string;
};

export type PdfTextResult = {
  text: string;
  pageCount: number;
  hasExtractableText: boolean;
  chunks: string[];
  encrypted: boolean;
  /** Pages that carried native extractable text. */
  nativePages: number[];
  /** Pages that were image-only and required OCR. */
  imageOnlyPages: number[];
  /** Pages OCR actually ran on (bounded by MAX_OCR_PAGES). */
  ocrPages: number[];
  /** Whether OCR was used for any page. */
  ocrUsed: boolean;
  /** Per-page results (native and/or OCR) in page order. */
  pages: PageTextResult[];
};

export async function extractPdfText(data: Uint8Array, password?: string): Promise<PdfTextResult> {
  if (data.byteLength > MAX_DOCUMENT_SIZE_BYTES) {
    throw new PdfBoundsError(`Document exceeds ${MAX_DOCUMENT_SIZE_BYTES} bytes`);
  }
  const loadingTask = getDocument({
    data,
    ...(password ? { password } : {}),
    useSystemFonts: true,
  });
  let document: PDFDocumentProxy | null = null;
  try {
    document = await loadingTask.promise;
    if (document.numPages > MAX_PAGES) {
      throw new PdfBoundsError(`Document exceeds ${MAX_PAGES} pages`);
    }
    const pages: PageTextResult[] = [];
    const nativePages: number[] = [];
    const imageOnlyPages: number[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .trim();
      const hasText = text.length > 0;
      pages.push({ page: pageNumber, method: "native", text, hasExtractableText: hasText });
      if (hasText) nativePages.push(pageNumber);
      else imageOnlyPages.push(pageNumber);
    }
    const fullText = pages.map((p) => p.text).join("\n").trim();
    return {
      text: fullText,
      pageCount: document.numPages,
      hasExtractableText: nativePages.length > 0,
      chunks: chunkText(fullText, 2500, 250),
      encrypted: false,
      nativePages,
      imageOnlyPages,
      ocrPages: [],
      ocrUsed: false,
      pages,
    };
  } finally {
    await document?.cleanup();
    await loadingTask.destroy();
  }
}

export async function extractPdfWithOcr(
  data: Uint8Array,
  password?: string,
  signal?: AbortSignal,
): Promise<PdfTextResult> {
  const first = await extractPdfText(data, password);
  // Native text first: if every page has extractable text there is nothing to OCR.
  if (first.hasExtractableText && first.imageOnlyPages.length === 0) return first;

  // Mixed-content and image-only documents: OCR only the pages that lack native text.
  // When nothing is extractable natively, OCR every page (bounded below).
  const allPages = Array.from({ length: first.pageCount }, (_, i) => i + 1);
  const ocrTargets = first.imageOnlyPages.length > 0 ? first.imageOnlyPages : allPages;
  const targets = ocrTargets.slice(0, MAX_OCR_PAGES);

  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  let document: PDFDocumentProxy | null = null;
  let loadingTask: ReturnType<typeof getDocument> | null = null;
  const pages = [...first.pages];
  try {
    loadingTask = getDocument({ data, ...(password ? { password } : {}), useSystemFonts: true });
    document = await loadingTask.promise;
    worker = await createWorker("eng", 1, { workerPath: "/ocr/worker.min.js", corePath: "/ocr" });
    for (const pageNumber of targets) {
      if (signal?.aborted) break;
      try {
        const page = await document.getPage(pageNumber);
        const viewport = page.getViewport({ scale: OCR_RENDER_SCALE });
        const canvas = window.document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext("2d");
        if (!context) {
          pages[pageNumber - 1] = {
            page: pageNumber,
            method: "failed",
            text: pages[pageNumber - 1]!.text,
            hasExtractableText: false,
            error: "no canvas context",
          };
          continue;
        }
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        const result = await worker.recognize(canvas);
        const text = result.data.text ?? "";
        const confidence =
          typeof result.data.confidence === "number" ? result.data.confidence : undefined;
        pages[pageNumber - 1] = {
          page: pageNumber,
          method: "ocr",
          text,
          hasExtractableText: text.length > 0,
          ...(confidence !== undefined ? { confidence } : {}),
        };
      } catch (err) {
        // One page's OCR failure must not invalidate ready sibling pages.
        pages[pageNumber - 1] = {
          page: pageNumber,
          method: "failed",
          text: pages[pageNumber - 1]!.text,
          hasExtractableText: false,
          error: err instanceof Error ? err.message : "ocr failed",
        };
      }
    }
  } finally {
    await worker?.terminate();
    await document?.cleanup();
    await loadingTask?.destroy();
  }

  const ocrPages = pages.filter((p) => p.method === "ocr").map((p) => p.page);
  const text = pages.map((p) => p.text).join("\n").trim();
  const hasExtractableText = text.length > 0;
  return {
    ...first,
    text,
    hasExtractableText,
    chunks: chunkText(text, 2500, 250),
    ocrPages,
    ocrUsed: ocrPages.length > 0,
    pages,
  };
}

export function chunkText(text: string, size = 2500, overlap = 250): string[] {
  if (!text) return [];
  if (text.length <= size) return [text];
  const chunks: string[] = [];
  for (let start = 0; start < text.length; start += Math.max(1, size - overlap)) {
    chunks.push(text.slice(start, start + size));
    if (start + size >= text.length) break;
  }
  return chunks;
}
