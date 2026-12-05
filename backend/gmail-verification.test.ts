import { expect, it, vi } from "vitest";
import { gmailReader } from "./financial-gmail";
import {
  verificationConfig,
  verificationScope,
  verifyRule,
  verifyWindow,
} from "./gmail-verification";

it("locks Gmail until approval and confines the approved Gmail search", async () => {
  const mailbox = "synthetic@example.invalid";
  const subject = "Panam B31 Q7K4M2 Statement";
  const now = new Date("2026-12-05T12:00:00+05:30");
  const config = verificationConfig.parse(`${mailbox}|2026-12-05`);
  expect(() => verificationScope("locked", mailbox, now)).toThrow(/locked pending approval/);
  expect(() => verificationScope(config, "wrong@example.invalid", now)).toThrow(
    /approved test mailbox/,
  );
  expect(() => verificationScope(config, mailbox, new Date("2026-12-06T00:00:00+05:30"))).toThrow(
    /approved test mailbox/,
  );

  const scope = verificationScope(config, mailbox, now)!;
  expect(() => verifyRule(scope, mailbox, subject)).not.toThrow();
  expect(() => verifyRule(scope, mailbox, subject + " Control")).toThrow(/exact fixture subjects/);
  expect(() => verifyRule(scope, "wrong@example.invalid", subject)).toThrow(
    /approved synthetic sender/,
  );
  expect(() => verifyWindow(scope, new Date(scope.start.getTime() - 1), now)).toThrow(/outside/);
  expect(() => verifyWindow(scope, scope.start, new Date(scope.end.getTime() + 1))).toThrow(
    /outside/,
  );
  expect(() => verifyWindow(scope, scope.start, now)).not.toThrow();

  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const search = new URL(input instanceof Request ? input.url : input).searchParams;
    expect(search.get("q")).toBe(
      `from:"${mailbox}" subject:"${subject}" after:${scope.start.getTime() / 1000 - 1} before:${now.getTime() / 1000}`,
    );
    expect(search.get("pageToken")).toBe("saved-page");
    return Response.json({ messages: [], nextPageToken: "more" });
  });
  try {
    expect(
      await gmailReader("fixture").list(mailbox, scope.start, now, "saved-page", subject),
    ).toEqual({
      messages: [],
      nextPageToken: "more",
    });
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    request.mockRestore();
  }
});
