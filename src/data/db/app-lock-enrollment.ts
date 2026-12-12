import { z } from "zod";

export const appLockEnrollmentKey = "local.appLockEnrollment";
export const appLockDeviceKey = "local.appLockDevice";

export const appLockEnrollmentSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unenrolled"), ownerId: z.null() }),
  z.object({
    status: z.enum(["enabled", "disabled"]),
    ownerId: z.uuid().nullable(),
    credentialId: z.uuid(),
    revision: z.uuid(),
  }),
]);

const base64url = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[A-Za-z0-9_-]+$/);

export const appLockDeviceSchema = z.strictObject({
  revision: z.uuid(),
  databaseName: z.string(),
  ownerId: z.uuid().nullable(),
  lockRevision: z.uuid(),
  lockSnapshot: z.string().regex(/^[a-f0-9]{64}$/),
  credentialId: base64url,
  publicKey: base64url,
  userHandle: base64url,
  origin: z.url(),
  rpId: z.string().min(1),
  counter: z.number().int().min(0).max(0xffff_ffff),
  backupEligible: z.boolean(),
  backedUp: z.boolean(),
});

export type AppLockDevice = z.infer<typeof appLockDeviceSchema>;
