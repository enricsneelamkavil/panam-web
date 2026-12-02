import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  build: {
    outDir: fileURLToPath(new URL("./harness-dist", import.meta.url)),
    emptyOutDir: true,
    lib: {
      entry: fileURLToPath(new URL("./harness/persistence-harness.ts", import.meta.url)),
      formats: ["es"],
      fileName: () => "persistence-harness.mjs",
    },
    rollupOptions: { output: { codeSplitting: false } },
  },
});
