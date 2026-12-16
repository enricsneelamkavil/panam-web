/**
 * Build-environment authorization for the AL1 deployment hold (DEP2).
 *
 * Fail-closed: only an explicitly authorized restricted Vercel preview may be
 * built in a hosted context. Ordinary local builds are always allowed.
 * Production and generic hosted builds are always blocked.
 *
 * Environment variables are read server-side at build time. None are client
 * secrets and none are relied upon as runtime access control.
 */

export type BuildEnvironment =
  | { readonly kind: "local" }
  | { readonly kind: "vercel-preview"; readonly authorized: boolean }
  | { readonly kind: "vercel-production" }
  | { readonly kind: "hosted-generic" };

/** The only value that authorizes a restricted preview. Anything else fails closed. */
export const RESTRICTED_PREVIEW_AUTHORIZED = "1";

function isAuthorizedValue(value: string | undefined): boolean {
  return value === RESTRICTED_PREVIEW_AUTHORIZED;
}

export function classifyBuildEnvironment(
  env: Record<string, string | undefined> = process.env,
): BuildEnvironment {
  const onVercel = env.VERCEL === "1";
  const vercelEnv = env.VERCEL_ENV;
  const hostedBuild = isAuthorizedValue(env.PANAM_HOSTED_BUILD);
  const restrictedPreview = isAuthorizedValue(env.PANAM_RESTRICTED_PREVIEW);

  // Generic hosted builds are always blocked, even with preview authorization.
  if (hostedBuild) return { kind: "hosted-generic" };

  // Production deployments are always blocked; preview authorization never enables production.
  if (onVercel && vercelEnv === "production") return { kind: "vercel-production" };

  // Vercel previews require explicit restricted-preview authorization.
  if (onVercel && vercelEnv === "preview") {
    return { kind: "vercel-preview", authorized: restrictedPreview };
  }

  // Vercel with missing/malformed environment classification fails closed when hosted.
  if (onVercel) return { kind: "hosted-generic" };

  return { kind: "local" };
}

export function isBuildAuthorized(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const environment = classifyBuildEnvironment(env);
  if (environment.kind === "local") return true;
  if (environment.kind === "vercel-preview" && environment.authorized) return true;
  return false;
}
