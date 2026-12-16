import { describe, expect, it } from "vitest";

import { classifyBuildEnvironment, isBuildAuthorized } from "./build-authorization";

const vercel = { VERCEL: "1", PANAM_HOSTED_BUILD: "1" };
const preview = { ...vercel, VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: "1" };

describe("deployment hold", () => {
  it("allows ordinary local builds, including existing local cloud test exports", () => {
    expect(classifyBuildEnvironment({})).toEqual({ kind: "local" });
    expect(isBuildAuthorized({})).toBe(true);
    expect(isBuildAuthorized({ NEXT_PUBLIC_PANAM_CLOUD_AUTH: "true" })).toBe(true);
  });

  it("accepts the checked-in Vercel command only on an authorized preview", () => {
    expect(classifyBuildEnvironment(preview)).toEqual({
      kind: "vercel-preview",
      authorized: true,
    });
    expect(isBuildAuthorized(preview)).toBe(true);
    expect(isBuildAuthorized({ ...preview, VERCEL_TARGET_ENV: "preview" })).toBe(true);
    expect(isBuildAuthorized({ ...preview, PANAM_HOSTED_BUILD: undefined })).toBe(true);
    expect(classifyBuildEnvironment({ ...preview, VERCEL_ENV: "production" })).toEqual({
      kind: "vercel-production",
    });
  });

  it.each([
    ["production despite preview authorization", { ...preview, VERCEL_ENV: "production" }],
    ["generic hosted", { PANAM_HOSTED_BUILD: "1" }],
    [
      "generic hosted with authorization",
      { PANAM_HOSTED_BUILD: "1", PANAM_RESTRICTED_PREVIEW: "1" },
    ],
    ["preview without authorization", { ...preview, PANAM_RESTRICTED_PREVIEW: undefined }],
    ["preview with empty authorization", { ...preview, PANAM_RESTRICTED_PREVIEW: "" }],
    ["preview with malformed authorization", { ...preview, PANAM_RESTRICTED_PREVIEW: "true" }],
    ["standalone preview authorization", { PANAM_RESTRICTED_PREVIEW: "1" }],
    ["standalone Vercel environment", { VERCEL_ENV: "preview" }],
    ["empty Vercel marker", { ...preview, VERCEL: "" }],
    ["malformed Vercel marker", { ...preview, VERCEL: "true" }],
    ["empty hosted marker", { PANAM_HOSTED_BUILD: "" }],
    ["malformed hosted marker", { ...preview, PANAM_HOSTED_BUILD: "0" }],
    ["missing Vercel environment", { VERCEL: "1" }],
    ["unknown Vercel environment", { ...preview, VERCEL_ENV: "staging" }],
    ["conflicting target", { ...preview, VERCEL_TARGET_ENV: "production" }],
    ["custom target", { ...preview, VERCEL_TARGET_ENV: "staging" }],
  ])("refuses %s", (_label, env) => {
    expect(isBuildAuthorized(env)).toBe(false);
  });

  it.each(["true", "1", "TRUE", " true ", "on", "yes", ""])(
    "rejects unexpected cloud authentication value %j",
    (value) => {
      expect(isBuildAuthorized({ ...preview, NEXT_PUBLIC_PANAM_CLOUD_AUTH: value })).toBe(false);
    },
  );

  it("accepts disabled cloud authentication and rejects a Google OAuth client ID", () => {
    expect(isBuildAuthorized({ ...preview, NEXT_PUBLIC_PANAM_CLOUD_AUTH: "false" })).toBe(true);
    expect(isBuildAuthorized({ ...preview, NEXT_PUBLIC_GOOGLE_CLIENT_ID: "synthetic-id" })).toBe(
      false,
    );
  });
});
