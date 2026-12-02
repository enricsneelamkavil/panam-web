import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    include: ["bench/**/*.test.ts"],
    exclude: ["node_modules/**", ".next/**", "out/**"],
    restoreMocks: true,
    clearMocks: true,
    testTimeout: 600_000,
    hookTimeout: 600_000,
    // `npm run bench` is standalone; not part of `npm run verify`.
  },
});
