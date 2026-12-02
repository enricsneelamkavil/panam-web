import { execSync } from "node:child_process";

export default async function globalSetup() {
  execSync("npx vite build --config e2e-pw/vite.config.ts", {
    stdio: "inherit",
    cwd: process.cwd(),
  });
}
