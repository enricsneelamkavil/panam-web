import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const directUrl = process.env.DATABASE_URL_UNPOOLED;
const expectedDatabase = process.env.PANAM_B1_DATABASE;
const endpoint = directUrl && new URL(directUrl);
if (
  !endpoint ||
  endpoint.hostname.includes("-pooler") ||
  !expectedDatabase?.startsWith("panam_b1_") ||
  decodeURIComponent(endpoint.pathname.slice(1)) !== expectedDatabase
) {
  throw new Error("Provide a direct URL for an isolated panam_b1_* database.");
}

const folder = new URL("./migrations/", import.meta.url);
const client = new pg.Client({ connectionString: directUrl });
await client.connect();
try {
  await client.query("SELECT pg_advisory_lock(196881, 1)");
  await client.query(`CREATE TABLE IF NOT EXISTS public.panam_schema_migrations (
    version text PRIMARY KEY,
    digest text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  for (const file of (await readdir(folder))
    .filter((name) => /^\d{3}_\w+\.sql$/.test(name))
    .sort()) {
    const sql = await readFile(new URL(file, folder), "utf8");
    const digest = createHash("sha256").update(sql).digest("hex");
    const recorded = await client.query(
      "SELECT digest FROM public.panam_schema_migrations WHERE version = $1",
      [file],
    );
    if (recorded.rowCount) {
      if (recorded.rows[0].digest !== digest)
        throw new Error(`Migration checksum mismatch: ${file}`);
      continue;
    }
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO public.panam_schema_migrations VALUES ($1, $2)", [
        file,
        digest,
      ]);
      await client.query("COMMIT");
      console.log(`Applied ${file}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  await client.end();
}
