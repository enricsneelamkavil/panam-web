import { appLockEnrollmentKey } from "../db/app-lock-enrollment";
import type { RepoContext } from "../repositories/run";
import { secretsService } from "../secrets/aes";

/** Synthetic fixture for the pre-AL1 format, which had no enrollment metadata. */
export async function seedLegacyAppLockPassphrase(ctx: RepoContext, passphrase: string) {
  await ctx.db.meta.delete(appLockEnrollmentKey);
  const result = await secretsService(ctx).set({
    kind: "appLock",
    refId: "app-lock",
    plaintext: passphrase,
  });
  if (!result.ok) throw new Error(result.error.message);
}
