import { describe, expect, it, vi, beforeEach } from "vitest";
import { chunkText } from "./pdf";

vi.mock("pdfjs-dist", () => ({
  getDocument: vi.fn(),
  GlobalWorkerOptions: {},
}));

import { getDocument, type PDFDocumentLoadingTask } from "pdfjs-dist";
import {
  extractPdfText,
  extractPdfWithOcr,
  PdfBoundsError,
  MAX_DOCUMENT_SIZE_BYTES,
  MAX_PAGES,
  MAX_OCR_PAGES,
} from "./pdf";

const page = (text: string) => ({
  getTextContent: () => Promise.resolve({ items: [{ str: text }] }),
  getViewport: () => ({ width: 100, height: 100 }),
  render: () => Promise.resolve(),
});

const doc = (numPages: number, pageText: (n: number) => string) => ({
  numPages,
  getPage: (n: number) => Promise.resolve(page(pageText(n))),
  cleanup: vi.fn().mockResolvedValue(undefined),
});

const task = (d: unknown) =>
  ({ promise: Promise.resolve(d), destroy: vi.fn().mockResolvedValue(undefined) } as unknown as PDFDocumentLoadingTask);

beforeEach(() => {
  vi.mocked(getDocument).mockReset();
});

describe("PDF bounds", () => {
  it("rejects documents over the size ceiling without loading", async () => {
    const big = new Uint8Array(MAX_DOCUMENT_SIZE_BYTES + 1);
    await expect(extractPdfText(big)).rejects.toBeInstanceOf(PdfBoundsError);
    expect(getDocument).not.toHaveBeenCalled();
  });

  it("rejects documents over the page ceiling", async () => {
    vi.mocked(getDocument).mockReturnValue(task(doc(MAX_PAGES + 1, () => "text")));
    await expect(extractPdfText(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(PdfBoundsError);
  });

  it("tracks native and image-only pages and does not OCR when native text exists", async () => {
    vi.mocked(getDocument).mockReturnValue(
      task(doc(3, (n) => (n === 2 ? "" : `native page ${n}`))),
    );
    const result = await extractPdfText(new Uint8Array([1, 2, 3]));
    expect(result.pageCount).toBe(3);
    expect(result.nativePages).toEqual([1, 3]);
    expect(result.imageOnlyPages).toEqual([2]);
    expect(result.hasExtractableText).toBe(true);
    expect(result.ocrUsed).toBe(false);
    expect(result.ocrPages).toEqual([]);
    expect(result.pages.map((p) => p.method)).toEqual(["native", "native", "native"]);
    // page 2 native text is empty but method stays native (no OCR triggered by extractPdfText).
    expect(result.pages[1]!.hasExtractableText).toBe(false);
  });

  it("extractPdfWithOcr does not OCR when every page has native text", async () => {
    vi.mocked(getDocument).mockReturnValue(task(doc(2, (n) => `native page ${n}`)));
    const result = await extractPdfWithOcr(new Uint8Array([1, 2, 3]));
    expect(result.ocrUsed).toBe(false);
    expect(result.ocrPages).toEqual([]);
    expect(result.text).toContain("native page 1");
  });

  it("OCR page cap is documented and exported", () => {
    expect(MAX_OCR_PAGES).toBeGreaterThan(0);
    expect(MAX_PAGES).toBeGreaterThan(MAX_OCR_PAGES);
  });
});

describe("PDF chunks", () => {
  it("2500/250 overlap no invented text", () => {
    expect(chunkText("", 2500, 250)).toEqual([]);
    expect(chunkText("abc", 2500, 250)).toEqual(["abc"]);
    const chunks = chunkText("a".repeat(5000), 2500, 250);
    expect(chunks[0]).toHaveLength(2500);
    expect(chunks.length).toBeGreaterThan(1);
  });
});
