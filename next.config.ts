import type { NextConfig } from "next";

/**
 * Static-export configuration (D-27 / roadmap Phase 0).
 *
 * The v1 app has no backend, so the whole product ships as static assets.
 * `trailingSlash` keeps directory-style URLs working on plain file servers.
 * See `migration-docs/09-web-architecture.md` §4 and §18.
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
