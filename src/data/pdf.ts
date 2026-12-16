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
// Absolute render pixel ceiling so an oversized page cannot allocate a
// memory-exhausting OCR canvas (~2000x2000 at the default scale).
export const MAX_OCR_RENDER_PIXELS = 4 * 1000 * 1000;
// Bounded credential unlock attempts (applied by the caller across saved passwords).
export const MAX_EXTRACTION_ATTEMPTS = 5;
// Native text that contains no amount or date is header-like: the page may still
// hold image-based financial content, so native presence alone is not complete.
const TRANSACTION_CONTENT =
  /(?:₹|\bINR\b|\bRs\.?\s*)[\d,]+\.\d{2}|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/;

/** A native-text page is incomplete when it carries text but no financial
 *  content (amount/date), suggesting image-based content was not extracted. */
function isIncompleteNativePage(text: string): boolean {
  return text.length > 0 && !TRANSACTION_CONTENT.test(text);
}

/** pdf.js reports encrypted-document and wrong-password failures as
 *  `PasswordException`; its `name`/`code` survive the worker boundary. Any other
 *  extraction or OCR failure must not be treated as a password condition. */
export function isPasswordError(err: unknown): boolean {
  return err instanceof Error && err.name === "PasswordException";
}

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
  /** True when native text exists but the page may still contain unextracted
   *  image-based content (mixed-content). Native text presence alone does not
   *  establish complete page extraction. */
  incomplete?: boolean;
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
  /** Native pages that may still contain unextracted image-based content. */
  incompleteNativePages: number[];
  /** Pages OCR actually ran on (bounded by MAX_OCR_PAGES). */
  ocrPages: number[];
  /** Whether OCR was used for any page. */
  ocrUsed: boolean;
  /** True when any page could not be confirmed as fully extracted. */
  incomplete: boolean;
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
    const incompleteNativePages: number[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .trim();
      const hasText = text.length > 0;
      const incomplete = hasText && isIncompleteNativePage(text);
      pages.push({
        page: pageNumber,
        method: "native",
        text,
        hasExtractableText: hasText,
        ...(incomplete ? { incomplete: true } : {}),
      });
      if (hasText) {
        nativePages.push(pageNumber);
        if (incomplete) incompleteNativePages.push(pageNumber);
      } else {
        imageOnlyPages.push(pageNumber);
      }
    }
    const fullText = pages.map((p) => p.text).join("\n").trim();
    const incomplete = incompleteNativePages.length > 0;
    return {
      text: fullText,
      pageCount: document.numPages,
      hasExtractableText: nativePages.length > 0,
      chunks: chunkText(fullText, 2500, 250),
      encrypted: false,
      nativePages,
      imageOnlyPages,
      incompleteNativePages,
      ocrPages: [],
      ocrUsed: false,
      incomplete,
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
  // pdf.js transfers `data.buffer` to its worker (detaching it). Work on a copy
  // so the caller's buffer is still intact for the document reload below.
  const first = await extractPdfText(data.slice(), password);
  // Native text first: if every page has native text and none are suspected mixed
  // content, there is nothing to OCR.
  if (
    first.hasExtractableText &&
    first.imageOnlyPages.length === 0 &&
    !first.incomplete
  )
    return first;

  // Mixed-content and image-only documents: OCR pages lacking native text plus
  // native pages suspected of containing unextracted image-based content.
  const ocrTargets = [...first.imageOnlyPages, ...first.incompleteNativePages]
    .sort((a, b) => a - b);
  const targets = ocrTargets.slice(0, MAX_OCR_PAGES);

  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  let document: PDFDocumentProxy | null = null;
  let loadingTask: ReturnType<typeof getDocument> | null = null;
  const pages = [...first.pages];
  try {
    loadingTask = getDocument({ data, ...(password ? { password } : {}), useSystemFonts: true });
    document = await loadingTask.promise;
    worker = await createWorker("eng", 1, { workerPath: "/ocr/worker.min.js", corePath: "/ocr", langPath: "/ocr", gzip: true });
    for (const pageNumber of targets) {
      if (signal?.aborted) break;
      try {
        const page = await document.getPage(pageNumber);
        const viewport = page.getViewport({ scale: OCR_RENDER_SCALE });
        const renderPixels = Math.ceil(viewport.width) * Math.ceil(viewport.height);
        if (renderPixels > MAX_OCR_RENDER_PIXELS) {
          pages[pageNumber - 1] = {
            page: pageNumber,
            method: "failed",
            text: pages[pageNumber - 1]!.text,
            hasExtractableText: false,
            error: "page dimensions exceed render bound",
          };
          continue;
        }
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
  // A page that failed OCR, or a native page still suspected of mixed content that
  // was not OCR'd (cap/abort), means the document was not fully extracted.
  const incomplete = pages.some(
    (p) =>
      p.method === "failed" ||
      (p.method === "native" && (p.incomplete === true || !p.hasExtractableText)),
  );
  return {
    ...first,
    text,
    hasExtractableText,
    chunks: chunkText(text, 2500, 250),
    ocrPages,
    ocrUsed: ocrPages.length > 0,
    incomplete,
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
