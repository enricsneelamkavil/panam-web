import { defineConfig, devices } from "@playwright/test";

/** CL3.1 serves its own export on a dedicated loopback origin. */
export default defineConfig({
  testDir: "../e2e",
  testMatch: "cloud-workspace-hydration.spec.ts",
  globalSetup: "./global-setup.ts",
  workers: 1,
  reporter: "list",
  use: { trace: { mode: "retain-on-failure", screenshots: false, snapshots: false } },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-safari", use: { ...devices["iPhone 13"] } },
  ],
});
