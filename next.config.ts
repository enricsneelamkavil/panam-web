import type { NextConfig } from "next";

import { classifyBuildEnvironment, isBuildAuthorized } from "@/lib/build-authorization";

/**
 * AL1 deployment hold, refined for DEP2.
 *
 * The only hosted build path permitted is an explicitly authorized restricted
 * Vercel preview. Production and generic hosted builds remain blocked; ordinary
 * local builds are unrestricted.
 *
 * A restricted preview must also keep hosted runtime features disabled so the
 * static export cannot authenticate to cloud, sync, Drive, Gmail, or the
 * production backend. Hosted cloud authentication (`NEXT_PUBLIC_PANAM_CLOUD_AUTH`)
 * is therefore rejected for restricted-preview builds.
 */
const environment = classifyBuildEnvironment(process.env);
const authorized = isBuildAuthorized(process.env);
const cloudAuthEnabled = process.env.NEXT_PUBLIC_PANAM_CLOUD_AUTH === "true";
const googleClientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
const googleConfigured =
  typeof googleClientId === "string" && googleClientId.trim().length > 0;

if (!authorized) {
  throw new Error(
    "AL1 deployment hold: this hosted build is not authorized. " +
      "Local builds are unrestricted; a restricted Vercel preview requires " +
      "explicit PANAM_RESTRICTED_PREVIEW=1. Production and generic hosted " +
      "builds (PANAM_HOSTED_BUILD=1) are blocked.",
  );
}

if (environment.kind === "vercel-preview") {
  if (cloudAuthEnabled) {
    throw new Error(
      "AL1 deployment hold: a restricted preview must not enable hosted cloud " +
        "authentication. Unset NEXT_PUBLIC_PANAM_CLOUD_AUTH or set it to false.",
    );
  }
  if (googleConfigured) {
    throw new Error(
      "AL1 deployment hold: a restricted preview must not configure Google OAuth. " +
        "Unset NEXT_PUBLIC_GOOGLE_CLIENT_ID. No real OAuth, Gmail, or Drive access " +
        "is permitted in a restricted preview.",
    );
  }
}

/**
 * Static-export configuration (D-27 / roadmap Phase 0).
 *
 * The v1 app has no backend, so the whole product ships as static assets.
 * `trailingSlash` keeps directory-style URLs working on plain file servers.
 * See `docs/09-web-architecture.md` §4 and §18.
 */
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  reactStrictMode: true,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
