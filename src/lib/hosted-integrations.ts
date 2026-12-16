/** Replaced with build constants by Next.js. Browser settings cannot change them. */
export const restrictedPreview = process.env.PANAM_BUILD_MODE === "restricted-preview";
export const productionFrontend = process.env.PANAM_BUILD_MODE === "production";
export const hostedIntegrationsDisabled = restrictedPreview || productionFrontend;

export function requireHostedIntegrations(): void {
  if (hostedIntegrationsDisabled)
    throw new Error("Hosted integrations are disabled in this build.");
}

export async function hostedFetch(url: string, init?: RequestInit): Promise<Response> {
  requireHostedIntegrations();
  return fetch(url, init);
}
