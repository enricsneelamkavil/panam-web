import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export type PdfExtraction =
  | { status: "ok"; text: string; pageCount: number }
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
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      parts.push(
        content.items
          .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
          .join(" "),
      );
      if (parts.join("\n").length > 2_000_000) return { status: "malformed" };
    }
    return { status: "ok", text: parts.join("\n").trim(), pageCount: pdf.numPages };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "PasswordException")
      return { status: password ? "incorrect-password" : "password-required" };
    return { status: "malformed" };
  } finally {
    await task.destroy().catch(() => {});
  }
}
