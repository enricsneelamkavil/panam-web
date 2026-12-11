import { z } from "zod";

export const MIGRATION_CHUNK_BYTES = 512 * 1024;
export const MIGRATION_MAX_BYTES = 24 * 1024 * 1024;
export const migrationDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const migrationManifest = z.strictObject({
  digest: migrationDigest,
  bytes: z.number().int().min(1).max(MIGRATION_MAX_BYTES),
});
export const migrationProgress = z.object({
  received: z.array(z.number().int().nonnegative()),
});

export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const workspaceReceiptSchema = z.object({ id: z.uuid(), digest: migrationDigest });
export type WorkspaceReceipt = z.infer<typeof workspaceReceiptSchema>;
