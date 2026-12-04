import { readFile } from "node:fs/promises";

const endpoint = new URL(process.argv[2] ?? "invalid:");
if (
  endpoint.protocol !== "https:" ||
  !endpoint.hostname.endsWith(".aws.neon.tech") ||
  !endpoint.hostname.includes(".compute.") ||
  endpoint.origin + "/" !== endpoint.href
) {
  throw new Error("Provide the HTTPS Neon Function invocation origin.");
}

const previous = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
const source = "/api/:path*";
const headers = (previous.headers ?? []).filter((rule) => rule.source !== source);
headers.push({
  source,
  headers: [
    { key: "x-vercel-enable-rewrite-caching", value: "0" },
    { key: "Cache-Control", value: "private, no-store" },
  ],
});
const rewrites = (previous.rewrites ?? []).filter((rule) => rule.source !== source);
rewrites.unshift({ source, destination: `${endpoint.origin}/api/:path*` });
console.log(JSON.stringify({ ...previous, headers, rewrites }, null, 2));
