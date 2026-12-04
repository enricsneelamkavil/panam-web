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

const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
const staticHeaders = config.headers.map(({ source, headers }) => ({
  src: `^${source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
  headers: Object.fromEntries(headers.map(({ key, value }) => [key, value])),
  continue: true,
}));

// Install the proxy before filesystem handling and page slash redirects.
const routes = [
  {
    src: "^/api/(.*)$",
    headers: { "Cache-Control": "private, no-store", "x-vercel-enable-rewrite-caching": "0" },
    continue: true,
  },
  { src: "^/api/(.+?)/?$", dest: `${endpoint.origin}/api/$1` },
  ...staticHeaders,
  { src: "^/$", dest: "/index.html" },
  { src: "^/((?:[^/]+/)*[^/.]+)$", headers: { Location: "/$1/" }, status: 308 },
  { handle: "filesystem" },
  { src: "^/(.+)/$", dest: "/$1/index.html", check: true },
  { handle: "error" },
  { src: ".*", dest: "/404.html", status: 404 },
];

console.log(JSON.stringify({ version: 3, routes }, null, 2));
