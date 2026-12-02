import { defineConfig, devices } from "@playwright/test";

/**
 * E2E runs against the exported static site, not `next dev`, so the tests
 * exercise the real deployment artifact (`out/`).
 */
export default defineConfig({
  globalSetup: "./e2e-pw/global-setup.ts",
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  ...(process.env.CI ? { workers: 1 } : {}),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "mobile-safari",
      use: { ...devices["iPhone 13"] },
    },
  ],
  webServer: {
    command: "python3 -m http.server 3100 --directory out",
    url: "http://127.0.0.1:3100/today/",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
