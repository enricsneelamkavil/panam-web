import { defineConfig, devices } from "@playwright/test";

/** Each CL4 scenario serves a static export on its own loopback origin. */
export default defineConfig({
  testDir: "../e2e",
  testMatch: "cloud-login-first.spec.ts",
  workers: 1,
  reporter: "list",
  use: { trace: { mode: "retain-on-failure", screenshots: false, snapshots: false } },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-safari", use: { ...devices["iPhone 13"] } },
  ],
});
