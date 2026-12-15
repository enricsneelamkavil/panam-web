import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
// pdfjs-dist server-side: register WorkerMessageHandler on the main thread so the
// bundled serverless Function never tries to dynamically import ./pdf.worker.mjs
// (which is not packaged at runtime). No web worker is spawned; parsing stays in-process.
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.mjs";

type PdfjsWorkerGlobal = typeof globalThis & {
  pdfjsWorker?: { WorkerMessageHandler: typeof WorkerMessageHandler };
};

(globalThis as PdfjsWorkerGlobal).pdfjsWorker ??= { WorkerMessageHandler };

export type PdfExtraction =
  | { status: "ok"; text: string; pageCount: number; incomplete?: true }
  | { status: "password-required" | "incorrect-password" | "malformed" };

/** Server-side unlock keeps remembered plaintext passwords out of API responses. */
export async function extractStatementPdf(
  bytes: Uint8Array,
  password?: string,
): Promise<PdfExtraction> {
  if (
    bytes.byteLength < 8 ||
    bytes.byteLength > 4 * 1024 * 1024 ||
    !Buffer.from(bytes.subarray(0, 5)).equals(Buffer.from("%PDF-"))
  )
    return { status: "malformed" };
  const task = getDocument({
    data: new Uint8Array(bytes),
    ...(password ? { password } : {}),
    useSystemFonts: true,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 250) return { status: "malformed" };
    const parts: string[] = [];
    let incomplete = false;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      // Preserve source line breaks: the statement parser matches line-anchored
      // labels and one transaction per line. pdf.js flags the last item of each
      // printed line with hasEOL; items within a line stay space-separated.
      const text = content.items
        .map((item) => {
          const value = "str" in item && typeof item.str === "string" ? item.str : "";
          const eol = "hasEOL" in item && item.hasEOL ? "\n" : "";
          return value + eol;
        })
        .join(" ");
      if (!text.trim()) incomplete = true;
      else if (
        !incomplete &&
        !/(?:₹|\bINR\b|\bRs\.?\s*)[\d,]+\.\d{2}|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/.test(text)
      ) {
        const operators = await page.getOperatorList();
        incomplete = operators.fnArray.some(
          (op) =>
            op === OPS.paintImageXObject ||
            op === OPS.paintInlineImageXObject ||
            op === OPS.paintImageMaskXObject,
        );
      }
      parts.push(text);
      if (parts.join("\n").length > 2_000_000) return { status: "malformed" };
    }
    return {
      status: "ok",
      text: parts.join("\n").trim(),
      pageCount: pdf.numPages,
      ...(incomplete ? { incomplete: true } : {}),
    };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "PasswordException")
      return { status: password ? "incorrect-password" : "password-required" };
    // sanitized diagnostic only; never log document contents or passwords
    try {
      const message = (error instanceof Error ? error.message : String(error))
        .replace(/[\x00-\x1f]/g, " ")
        .slice(0, 300);
      console.error("[pdf-extract]", name || "unknown", message);
    } catch { /* diagnostics must never throw */ }
    return { status: "malformed" };
  } finally {
    await task.destroy().catch(() => {});
  }
}
