import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const boundaryMessage =
  "Layering rule (09 §2): presentation may not read IndexedDB directly, and domain code must stay free of frameworks and storage.";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    ".vercel/**",
    // Embedded git-worktree checkouts (like .vercel/** above) contain their own
    // generated vendor bundles; lint the project source, not embedded copies.
    "cl11-m02-integration-worktree/**",
    "out/**",
    "public/ocr/**",
    "public/pdf.worker.min.mjs",
    "coverage/**",
    "playwright-report/**",
    "e2e-pw/harness-dist/**",
    "test-results/**",
    "next-env.d.ts",
  ]),
  {
    files: ["src/domain/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "react", message: boundaryMessage },
            { name: "react-dom", message: boundaryMessage },
            { name: "dexie", message: boundaryMessage },
            { name: "zustand", message: boundaryMessage },
            { name: "recharts", message: boundaryMessage },
          ],
          patterns: [
            {
              group: [
                "next/*",
                "@/app/*",
                "@/components/*",
                "@/data/*",
                "@/state/*",
                "@/integrations/*",
              ],
              message: boundaryMessage,
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/components/**/*.{ts,tsx}", "src/app/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["dexie", "dexie-react-hooks", "@/data/db/*"],
              message:
                "Presentation reads through repositories/queries, never Dexie directly (09 §2, D-19).",
            },
          ],
        },
      ],
    },
  },
]);
