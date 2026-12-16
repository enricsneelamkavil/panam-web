import { describe, expect, it } from "vitest";

import { classifyBuildEnvironment, isBuildAuthorized } from "./build-authorization";

const vercel = { VERCEL: "1", PANAM_HOSTED_BUILD: "1" };
const preview = { ...vercel, VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: "1" };
const production = { ...vercel, VERCEL_ENV: "production", PANAM_PRODUCTION_FRONTEND: "1" };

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
      authorized: false,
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

  describe("production frontend authorization", () => {
    it("authorizes production only with PANAM_PRODUCTION_FRONTEND=1", () => {
      expect(classifyBuildEnvironment(production)).toEqual({
        kind: "vercel-production",
        authorized: true,
      });
      expect(isBuildAuthorized(production)).toBe(true);
      expect(isBuildAuthorized({ ...production, VERCEL_TARGET_ENV: "production" })).toBe(true);
    });

    it.each([
      ["production without authorization", { ...production, PANAM_PRODUCTION_FRONTEND: undefined }],
      ["production with empty authorization", { ...production, PANAM_PRODUCTION_FRONTEND: "" }],
      [
        "production with malformed authorization",
        { ...production, PANAM_PRODUCTION_FRONTEND: "true" },
      ],
      [
        "production with preview authorization but no production authorization",
        { ...production, PANAM_PRODUCTION_FRONTEND: undefined, PANAM_RESTRICTED_PREVIEW: "1" },
      ],
      ["production missing Vercel environment", { VERCEL: "1", PANAM_PRODUCTION_FRONTEND: "1" }],
      ["production unknown environment", { ...production, VERCEL_ENV: "staging" }],
      ["production conflicting target", { ...production, VERCEL_TARGET_ENV: "preview" }],
    ])("refuses %s", (_label, env) => {
      expect(isBuildAuthorized(env)).toBe(false);
    });

    it.each(["true", "1", "TRUE", " true ", "on", "yes", ""])(
      "rejects unexpected cloud authentication value %j on production",
      (value) => {
        expect(isBuildAuthorized({ ...production, NEXT_PUBLIC_PANAM_CLOUD_AUTH: value })).toBe(
          false,
        );
      },
    );

    it("accepts disabled cloud authentication and rejects a Google OAuth client ID on production", () => {
      expect(isBuildAuthorized({ ...production, NEXT_PUBLIC_PANAM_CLOUD_AUTH: "false" })).toBe(
        true,
      );
      expect(
        isBuildAuthorized({ ...production, NEXT_PUBLIC_GOOGLE_CLIENT_ID: "synthetic-id" }),
      ).toBe(false);
    });

    it("preview authorization never authorizes production", () => {
      // PANAM_RESTRICTED_PREVIEW=1 on production does not authorize it
      expect(
        isBuildAuthorized({
          ...production,
          PANAM_PRODUCTION_FRONTEND: undefined,
          PANAM_RESTRICTED_PREVIEW: "1",
        }),
      ).toBe(false);
    });

    it("production authorization never authorizes a preview", () => {
      // PANAM_PRODUCTION_FRONTEND=1 on a preview does not authorize it
      expect(
        isBuildAuthorized({
          ...preview,
          PANAM_PRODUCTION_FRONTEND: "1",
          PANAM_RESTRICTED_PREVIEW: undefined,
        }),
      ).toBe(false);
    });
  });
});
