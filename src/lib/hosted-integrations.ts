/** Replaced with a build constant by Next.js. Browser settings cannot change it. */
export const restrictedPreview = process.env.PANAM_BUILD_MODE === "restricted-preview";

export function requireHostedIntegrations(): void {
  if (restrictedPreview) throw new Error("Hosted integrations are disabled in this preview.");
}

export async function hostedFetch(url: string, init?: RequestInit): Promise<Response> {
  requireHostedIntegrations();
  return fetch(url, init);
}
