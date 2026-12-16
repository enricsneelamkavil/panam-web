import { describe, expect, it, vi, beforeEach } from "vitest";
import { chunkText } from "./pdf";

vi.mock("pdfjs-dist", () => ({
  getDocument: vi.fn(),
  GlobalWorkerOptions: {},
}));
vi.mock("tesseract.js", () => ({
  createWorker: vi.fn(),
}));

import {
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import { createWorker } from "tesseract.js";
import {
  extractPdfText,
  extractPdfWithOcr,
  PdfBoundsError,
  MAX_DOCUMENT_SIZE_BYTES,
  MAX_PAGES,
  MAX_OCR_PAGES,
  isPasswordError,
} from "./pdf";

const page = (text: string) => ({
  getTextContent: () => Promise.resolve({ items: [{ str: text }] }),
  getViewport: () => ({ width: 100, height: 100 }),
  render: () => Promise.resolve({ promise: Promise.resolve() }),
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
  vi.mocked(createWorker).mockReset();
  // jsdom returns no 2D canvas context by default; OCR render needs a truthy context.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as unknown as CanvasRenderingContext2D);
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

  it("extractPdfWithOcr does not OCR when every page has native text with financial content", async () => {
    vi.mocked(getDocument).mockReturnValue(
      task(doc(2, (n) => `native page ${n} ₹100.00 DR`)),
    );
    const result = await extractPdfWithOcr(new Uint8Array([1, 2, 3]));
    expect(result.ocrUsed).toBe(false);
    expect(result.ocrPages).toEqual([]);
    expect(result.text).toContain("native page 1");
    expect(result.incomplete).toBe(false);
  });

  it("extractPdfWithOcr flags a mixed page and runs OCR on it", async () => {
    vi.mocked(getDocument).mockReturnValue(task(doc(1, () => "HDFC Bank statement page")));
    vi.mocked(createWorker).mockResolvedValue({
      recognize: vi.fn().mockResolvedValue({
        data: { text: "CAFE 2026-01-15 INR 100.00 DR", confidence: 90 },
      }),
      terminate: vi.fn().mockResolvedValue(undefined),
    } as unknown as Awaited<ReturnType<typeof createWorker>>);
    const result = await extractPdfWithOcr(new Uint8Array([1, 2, 3]));
    expect(result.incompleteNativePages).toEqual([1]);
    expect(result.ocrPages).toEqual([1]);
    expect(result.incomplete).toBe(false);
    expect(result.text).toContain("CAFE 2026-01-15");
    expect(vi.mocked(createWorker)).toHaveBeenCalledTimes(1);
  });

  const imageOnlyDoc = (numPages: number) => {
    const document = {
      numPages,
      getPage: () =>
        Promise.resolve({
          getTextContent: () => Promise.resolve({ items: [] }),
          getViewport: () => ({ width: 100, height: 100 }),
          render: () => Promise.resolve({ promise: Promise.resolve() }),
          cleanup: vi.fn().mockResolvedValue(undefined),
        } as unknown as PDFDocumentProxy),
      cleanup: vi.fn().mockResolvedValue(undefined),
    };
    return {
      promise: Promise.resolve(document),
      destroy: vi.fn().mockResolvedValue(undefined),
    } as unknown as PDFDocumentLoadingTask;
  };

  it("OCR page cap: pages beyond the cap are not processed and stay visible as incomplete", async () => {
    const totalPages = MAX_OCR_PAGES + 5;
    vi.mocked(getDocument).mockReturnValue(imageOnlyDoc(totalPages));
    const recognize = vi.fn().mockResolvedValue({ data: { text: "" } });
    vi.mocked(createWorker).mockResolvedValue({
      recognize,
      terminate: vi.fn().mockResolvedValue(undefined),
    } as unknown as Awaited<ReturnType<typeof createWorker>>);
    const result = await extractPdfWithOcr(new Uint8Array([1, 2, 3]));
    expect(result.imageOnlyPages).toHaveLength(totalPages);
    expect(result.ocrPages).toHaveLength(MAX_OCR_PAGES);
    expect(recognize).toHaveBeenCalledTimes(MAX_OCR_PAGES);
    // Pages beyond the cap remain image-only / unextracted and are visible as incomplete.
    expect(result.incomplete).toBe(true);
  });

  it("render dimension bound: oversized page fails without allocating a huge canvas", async () => {
    const hugePage = {
      getTextContent: () => Promise.resolve({ items: [] }),
      getViewport: () => ({ width: 100000, height: 100000 }),
      cleanup: vi.fn().mockResolvedValue(undefined),
    };
    const document = {
      numPages: 1,
      getPage: () => Promise.resolve(hugePage),
      cleanup: vi.fn().mockResolvedValue(undefined),
    } as unknown as PDFDocumentProxy;
    vi.mocked(getDocument).mockReturnValue({
      promise: Promise.resolve(document),
      destroy: vi.fn().mockResolvedValue(undefined),
    } as unknown as PDFDocumentLoadingTask);
    const recognize = vi.fn();
    vi.mocked(createWorker).mockResolvedValue({
      recognize,
      terminate: vi.fn().mockResolvedValue(undefined),
    } as unknown as Awaited<ReturnType<typeof createWorker>>);
    const result = await extractPdfWithOcr(new Uint8Array([1, 2, 3]));
    expect(result.pages[0]!.method).toBe("failed");
    expect(result.pages[0]!.error).toBe("page dimensions exceed render bound");
    expect(recognize).not.toHaveBeenCalled();
  });

  it("per-page OCR failure does not invalidate sibling pages", async () => {
    vi.mocked(getDocument).mockReturnValue(imageOnlyDoc(2));
    const recognize = vi.fn()
      .mockRejectedValueOnce(new Error("ocr engine died"))
      .mockResolvedValueOnce({ data: { text: "CAFE 2026-01-15 INR 50.00 DR" } });
    vi.mocked(createWorker).mockResolvedValue({
      recognize,
      terminate: vi.fn().mockResolvedValue(undefined),
    } as unknown as Awaited<ReturnType<typeof createWorker>>);
    const result = await extractPdfWithOcr(new Uint8Array([1, 2, 3]));
    expect(result.pages[0]!.method).toBe("failed");
    expect(result.pages[1]!.method).toBe("ocr");
    expect(result.pages[1]!.text).toContain("CAFE 2026-01-15");
    expect(result.incomplete).toBe(true);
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

describe("isPasswordError", () => {
  it("classifies pdf.js PasswordException as a password condition", () => {
    const passwordErr = new Error("need password") as Error & { code?: number };
    passwordErr.name = "PasswordException";
    passwordErr.code = 1;
    expect(isPasswordError(passwordErr)).toBe(true);
  });

  it("does not classify OCR or extraction failures as password conditions", () => {
    expect(isPasswordError(new Error("ocr engine died"))).toBe(false);
    expect(isPasswordError(new Error("page dimensions exceed render bound"))).toBe(false);
    expect(isPasswordError(new Error("no canvas context"))).toBe(false);
    expect(isPasswordError(new Error("DataCloneError"))).toBe(false);
    expect(isPasswordError(null)).toBe(false);
    expect(isPasswordError(undefined)).toBe(false);
    expect(isPasswordError("string error")).toBe(false);
  });
});
