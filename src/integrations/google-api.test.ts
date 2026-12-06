import { describe, expect, it } from "vitest";
import { base64UrlToBytes, extractGmailAttachments, gmailQuery } from "./google-api";
describe("Google API synthetic responses", () => {
  it("base64url + read-only query + attachments no novel no auto", () => {
    expect(Array.from(base64UrlToBytes("SGVsbG8"))).toEqual([72, 101, 108, 108, 111]);
    const query = gmailQuery({
      senderTerms: ["alerts@example.com"],
      newerThan: "30d",
      hasAttachment: true,
      statement: true,
    });
    expect(query).toContain("alerts@example.com");
    expect(query).not.toContain("send:");
    const attachments = extractGmailAttachments(
      {
        payload: {
          parts: [
            { filename: "statement.pdf", mimeType: "application/pdf", body: { attachmentId: "a" } },
          ],
        },
      },
      "m",
    );
    expect(attachments[0]?.filename).toBe("statement.pdf");
  });
});
