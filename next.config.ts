import type { NextConfig } from "next";

if (process.env.VERCEL && process.env.NEXT_PUBLIC_PANAM_AL1_READINESS === "true") {
  throw new Error("AL1 readiness is restricted to local verification pending legacy recovery.");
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
