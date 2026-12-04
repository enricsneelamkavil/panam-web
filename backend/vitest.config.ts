import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["backend/b1.test.ts"], environment: "node", testTimeout: 15_000 },
});
