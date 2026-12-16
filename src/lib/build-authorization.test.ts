import { describe, expect, it } from "vitest";

import {
  classifyBuildEnvironment,
  isBuildAuthorized,
  RESTRICTED_PREVIEW_AUTHORIZED,
} from "./build-authorization";

function env(overrides: Record<string, string | undefined>): Record<string, string | undefined> {
  return { VERCEL: undefined, VERCEL_ENV: undefined, PANAM_HOSTED_BUILD: undefined, PANAM_RESTRICTED_PREVIEW: undefined, ...overrides };
}

describe("classifyBuildEnvironment", () => {
  it("classifies an ordinary local build as local", () => {
    expect(classifyBuildEnvironment(env({}))).toEqual({ kind: "local" });
    expect(classifyBuildEnvironment(env({ NEXT_PUBLIC_PANAM_CLOUD_AUTH: "true" }))).toEqual({
      kind: "local",
    });
  });

  it("blocks a generic hosted build", () => {
    expect(classifyBuildEnvironment(env({ PANAM_HOSTED_BUILD: "1" }))).toEqual({
      kind: "hosted-generic",
    });
    // Preview authorization does not override a generic hosted build.
    expect(
      classifyBuildEnvironment(env({ PANAM_HOSTED_BUILD: "1", PANAM_RESTRICTED_PREVIEW: "1" })),
    ).toEqual({ kind: "hosted-generic" });
  });

  it("blocks Vercel production, even with preview authorization", () => {
    expect(
      classifyBuildEnvironment(env({ VERCEL: "1", VERCEL_ENV: "production" })),
    ).toEqual({ kind: "vercel-production" });
    expect(
      classifyBuildEnvironment(
        env({ VERCEL: "1", VERCEL_ENV: "production", PANAM_RESTRICTED_PREVIEW: "1" }),
      ),
    ).toEqual({ kind: "vercel-production" });
  });

  it("classifies an unauthorized Vercel preview as not authorized", () => {
    expect(
      classifyBuildEnvironment(env({ VERCEL: "1", VERCEL_ENV: "preview" })),
    ).toEqual({ kind: "vercel-preview", authorized: false });
    expect(
      classifyBuildEnvironment(env({ VERCEL: "1", VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: "" })),
    ).toEqual({ kind: "vercel-preview", authorized: false });
    expect(
      classifyBuildEnvironment(env({ VERCEL: "1", VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: "true" })),
    ).toEqual({ kind: "vercel-preview", authorized: false });
    expect(
      classifyBuildEnvironment(env({ VERCEL: "1", VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: "0" })),
    ).toEqual({ kind: "vercel-preview", authorized: false });
  });

  it("classifies an explicitly authorized restricted preview", () => {
    expect(
      classifyBuildEnvironment(
        env({ VERCEL: "1", VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: RESTRICTED_PREVIEW_AUTHORIZED }),
      ),
    ).toEqual({ kind: "vercel-preview", authorized: true });
  });

  it("fails closed on Vercel with missing or malformed environment classification", () => {
    expect(classifyBuildEnvironment(env({ VERCEL: "1" }))).toEqual({ kind: "hosted-generic" });
    expect(classifyBuildEnvironment(env({ VERCEL: "1", VERCEL_ENV: "" }))).toEqual({
      kind: "hosted-generic",
    });
    expect(classifyBuildEnvironment(env({ VERCEL: "1", VERCEL_ENV: "development" }))).toEqual({
      kind: "hosted-generic",
    });
    expect(classifyBuildEnvironment(env({ VERCEL: "1", VERCEL_ENV: "staging" }))).toEqual({
      kind: "hosted-generic",
    });
  });
});

describe("isBuildAuthorized", () => {
  it("allows ordinary local builds", () => {
    expect(isBuildAuthorized(env({}))).toBe(true);
  });

  it("allows an explicitly authorized restricted preview", () => {
    expect(
      isBuildAuthorized(
        env({ VERCEL: "1", VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: "1" }),
      ),
    ).toBe(true);
  });

  it("refuses a preview without authorization", () => {
    expect(isBuildAuthorized(env({ VERCEL: "1", VERCEL_ENV: "preview" }))).toBe(false);
    expect(
      isBuildAuthorized(env({ VERCEL: "1", VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: "true" })),
    ).toBe(false);
  });

  it("refuses production even with preview authorization", () => {
    expect(
      isBuildAuthorized(
        env({ VERCEL: "1", VERCEL_ENV: "production", PANAM_RESTRICTED_PREVIEW: "1" }),
      ),
    ).toBe(false);
  });

  it("refuses generic hosted builds even with preview authorization", () => {
    expect(
      isBuildAuthorized(
        env({ PANAM_HOSTED_BUILD: "1", VERCEL: "1", VERCEL_ENV: "preview", PANAM_RESTRICTED_PREVIEW: "1" }),
      ),
    ).toBe(false);
  });

  it("refuses missing or invalid hosted environment classification", () => {
    expect(isBuildAuthorized(env({ VERCEL: "1" }))).toBe(false);
    expect(isBuildAuthorized(env({ VERCEL: "1", VERCEL_ENV: "development" }))).toBe(false);
  });
});

describe("RESTRICTED_PREVIEW_AUTHORIZED", () => {
  it("is the exact authorization value", () => {
    expect(RESTRICTED_PREVIEW_AUTHORIZED).toBe("1");
  });
});
