/** Browser-only PDF extraction; no upload/backend. */
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import { createWorker } from "tesseract.js";

export type PdfTextResult = {
  text: string;
  pageCount: number;
  hasExtractableText: boolean;
  chunks: string[];
  encrypted: boolean;
};

if (typeof window !== "undefined") GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

export async function extractPdfText(data: Uint8Array, password?: string): Promise<PdfTextResult> {
  const loadingTask = getDocument({
    data,
    ...(password ? { password } : {}),
    useSystemFonts: true,
  });
  let document: PDFDocumentProxy | null = null;
  try {
    document = await loadingTask.promise;
    const parts: string[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      parts.push(
        content.items
          .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
          .join(" "),
      );
    }
    const text = parts.join("\n").trim();
    return {
      text,
      pageCount: document.numPages,
      hasExtractableText: text.length > 0,
      chunks: chunkText(text, 2500, 250),
      encrypted: false,
    };
  } finally {
    await document?.cleanup();
    await loadingTask.destroy();
  }
}

export async function extractPdfWithOcr(
  data: Uint8Array,
  password?: string,
): Promise<PdfTextResult> {
  const first = await extractPdfText(data, password);
  if (first.hasExtractableText) return first;
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  let document: PDFDocumentProxy | null = null;
  let loadingTask: ReturnType<typeof getDocument> | null = null;
  try {
    loadingTask = getDocument({ data, ...(password ? { password } : {}), useSystemFonts: true });
    document = await loadingTask.promise;
    const parts: string[] = [];
    worker = await createWorker("eng", 1, { workerPath: "/ocr/worker.min.js", corePath: "/ocr" });
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = window.document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) continue;
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      const result = await worker.recognize(canvas);
      parts.push(result.data.text ?? "");
    }
    const text = parts.join("\n").trim();
    return {
      ...first,
      text,
      hasExtractableText: text.length > 0,
      chunks: chunkText(text, 2500, 250),
    };
  } finally {
    await worker?.terminate();
    await document?.cleanup();
    await loadingTask?.destroy();
  }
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
