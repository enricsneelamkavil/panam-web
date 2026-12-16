import type { NextConfig } from "next";

import { classifyBuildEnvironment, isBuildAuthorized } from "@/lib/build-authorization";

const environment = classifyBuildEnvironment();
const restrictedPreview = environment.kind === "vercel-preview";
const production = environment.kind === "vercel-production";

if (!isBuildAuthorized()) {
  throw new Error(
    "AL1 deployment hold: this build is not authorized. A restricted Vercel preview requires " +
      "PANAM_RESTRICTED_PREVIEW=1; a production frontend requires PANAM_PRODUCTION_FRONTEND=1. " +
      "Both require disabled cloud authentication and no Google OAuth client ID. " +
      "Preview authorization never authorizes production; generic hosted builds are blocked.",
  );
}

/**
 * Static-export configuration (D-27 / roadmap Phase 0).
 *
 * The v1 app has no backend, so the whole product ships as static assets.
 * `trailingSlash` keeps directory-style URLs working on plain file servers.
 * See `docs/09-web-architecture.md` §4 and §18.
 */
const nextConfig: NextConfig = {
  env: {
    PANAM_BUILD_MODE: restrictedPreview
      ? "restricted-preview"
      : production
        ? "production"
        : "local",
  },
  output: "export",
  trailingSlash: true,
  reactStrictMode: true,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
