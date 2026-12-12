import { z } from "zod";

export const appLockEnrollmentKey = "local.appLockEnrollment";

export const appLockEnrollmentSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unenrolled"), ownerId: z.null() }),
  z.object({
    status: z.enum(["enabled", "disabled"]),
    ownerId: z.uuid().nullable(),
    credentialId: z.uuid(),
    revision: z.uuid(),
  }),
]);
