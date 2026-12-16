/** The deployment hold permits local builds and explicitly authorized Vercel previews. */
export type BuildEnvironment =
  | { readonly kind: "local" }
  | { readonly kind: "vercel-preview"; readonly authorized: boolean }
  | { readonly kind: "vercel-production" }
  | { readonly kind: "hosted-generic" };

export function classifyBuildEnvironment(
  env: Record<string, string | undefined> = process.env,
): BuildEnvironment {
  const {
    VERCEL: vercel,
    VERCEL_ENV: vercelEnv,
    VERCEL_TARGET_ENV: target,
    PANAM_HOSTED_BUILD: hosted,
    PANAM_RESTRICTED_PREVIEW: preview,
  } = env;

  if ([vercel, vercelEnv, target, hosted, preview].every((value) => value === undefined))
    return { kind: "local" };

  if (vercel === "1" && vercelEnv === "production") return { kind: "vercel-production" };

  if (
    vercel === "1" &&
    vercelEnv === "preview" &&
    (target === undefined || target === "preview") &&
    (hosted === undefined || hosted === "1")
  )
    return { kind: "vercel-preview", authorized: preview === "1" };

  return { kind: "hosted-generic" };
}

export function isBuildAuthorized(env: Record<string, string | undefined> = process.env): boolean {
  const environment = classifyBuildEnvironment(env);
  if (environment.kind === "local") return true;
  if (environment.kind !== "vercel-preview" || !environment.authorized) return false;

  // The client enables cloud auth only for exact "true". Require an explicit off value
  // or no setting, so unexpected values cannot silently become enabled later.
  const cloudAuth = env.NEXT_PUBLIC_PANAM_CLOUD_AUTH;
  return (
    (cloudAuth === undefined || cloudAuth === "false") && !env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim()
  );
}
