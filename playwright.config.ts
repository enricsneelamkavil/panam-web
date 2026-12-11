import { defineConfig, devices } from "@playwright/test";

/**
 * E2E runs against the exported static site, not `next dev`, so the tests
 * exercise the real deployment artifact (`out/`).
 *
 * The static server and port live in `e2e-pw/static-server.mjs`. The default
 * port stays 3100; `PANAM_E2E_PORT` only renames it so a run can avoid a port
 * already held by an unrelated process on this machine.
 */
const e2ePort = Number(process.env.PANAM_E2E_PORT ?? 3100);

export default defineConfig({
  globalSetup: "./e2e-pw/global-setup.ts",
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  ...(process.env.CI ? { workers: 1 } : {}),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${e2ePort}`,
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
    command: `node e2e-pw/static-server.mjs`,
    url: `http://127.0.0.1:${e2ePort}/today/`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
