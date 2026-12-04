import pg from "pg";
import type { Pool, PoolClient } from "pg";

export function pool(connectionString: string) {
  const db = new pg.Pool({
    connectionString,
    max: 4,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  });
  // Idle connection failures are discarded by pg; the next request reconnects.
  db.on("error", () => {});
  return db;
}

export async function transaction<T>(db: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  let unusable = false;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      unusable = true;
    }
    throw error;
  } finally {
    client.release(unusable);
  }
}

export function withOwner<T>(db: Pool, ownerId: string, work: (client: PoolClient) => Promise<T>) {
  return transaction(db, async (client) => {
    await client.query("SELECT set_config('panam.owner_id', $1, true)", [ownerId]);
    return work(client);
  });
}
