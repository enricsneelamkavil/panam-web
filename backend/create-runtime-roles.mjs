import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import pg from "pg";

const direct = new URL(process.env.DATABASE_URL_UNPOOLED ?? "invalid:");
const pooled = new URL(process.env.B1_POOLED_OPERATOR_URL ?? "invalid:");
const database = process.env.PANAM_B1_DATABASE;
const destination = process.argv[2];
if (
  !database?.startsWith("panam_b1_") ||
  direct.pathname !== `/${database}` ||
  pooled.pathname !== direct.pathname ||
  !pooled.hostname.includes("-pooler") ||
  pooled.hostname.replace("-pooler", "") !== direct.hostname ||
  !destination?.startsWith("backend/.env.")
) {
  throw new Error(
    "Supply direct and pooled URLs for one isolated Neon B1 database and an ignored backend/.env.* destination.",
  );
}

const roles = { PANAM_DATABASE_URL: "app", AUTH_DATABASE_URL: "auth", VAULT_DATABASE_URL: "vault" };
const client = new pg.Client({ connectionString: direct.toString() });
await client.connect();
try {
  await client.query("BEGIN");
  const lines = [];
  for (const [variable, scope] of Object.entries(roles)) {
    const name = `panam_b1_${scope}`;
    const password = randomBytes(32).toString("base64url");
    // Identifiers are fixed above. The randomly generated password is base64url.
    await client.query(`CREATE ROLE ${name} LOGIN PASSWORD '${password}' IN ROLE panam_${scope}`);
    const url = new URL(pooled);
    url.username = name;
    url.password = password;
    url.searchParams.set("sslmode", "verify-full");
    lines.push(`${variable}=${url}`);
  }
  await writeFile(destination, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
  await client.query("COMMIT");
  console.log(
    "Created dedicated runtime roles. Credentials were written to the requested ignored file.",
  );
} catch {
  await client.query("ROLLBACK");
  throw new Error(
    "Runtime role setup failed. Check migration state, destination, and existing roles.",
  );
} finally {
  await client.end();
}
