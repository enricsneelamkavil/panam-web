import { describe, expect, it } from "vitest";
import { withTestDatabase } from "@/data/testing/harness";
import { createRepoContext } from "@/data/repositories/run";
import { secretsService } from "@/data/secrets/aes";
import { getValidGoogleToken, GoogleConnectionError, hasGoogleConfiguration } from "./google";
const NOW = 1_800_000_000_000;
describe("Google token lifecycle", () => {
  it("not-connected + expired no novel no fake no novel", async () => {
    await withTestDatabase(async (db) => {
      const ctx = createRepoContext(db, { now: () => NOW, deviceId: "test" });
      await expect(getValidGoogleToken(ctx, NOW)).rejects.toMatchObject({ kind: "not-connected" });
      await secretsService(ctx).set({
        kind: "oauth",
        refId: "google",
        plaintext: JSON.stringify({
          accessToken: "x",
          expiresAt: NOW - 1,
          scope: "",
          tokenType: "Bearer",
        }),
      });
      await expect(getValidGoogleToken(ctx, NOW)).rejects.toMatchObject({ kind: "expired" });
      expect(await secretsService(ctx).listByKind("oauth")).toHaveLength(1);
    });
  });
  it("missing config safe", () => {
    const old = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    expect(hasGoogleConfiguration()).toBe(false);
    if (old !== undefined) process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = old;
    expect(new GoogleConnectionError("missing-configuration", "x").kind).toBe(
      "missing-configuration",
    );
  });
});
