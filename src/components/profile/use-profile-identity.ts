"use client";

import { useEffect, useState } from "react";

import { getGoogleIdentity, type GoogleIdentity } from "@/integrations/google-identity";
import { cloudAuthEnabled } from "@/lib/cloud-session";
import { useCloudSession } from "@/state/cloud-workspace";
import { useRepoContext } from "@/state/use-repo-context";

export const profileIdentityChangedEvent = "panam:profile-identity-changed";

export type ProfileIdentityInfo = {
  readonly displayName: string | null;
  readonly email: string | null;
  readonly picture: string | null;
  readonly accountType: string;
  readonly isGuest: boolean;
  readonly cloudAuth: boolean;
  readonly cloudSessionPresent: boolean;
  readonly cloudGuest: boolean;
  readonly googleProfileConnected: boolean;
};

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed || null;
}

/** Existing session + local Google display profile only; no new identity fields. */
export function useProfileIdentity(): ProfileIdentityInfo {
  const ctx = useRepoContext();
  const cloudSession = useCloudSession();
  const [googleIdentity, setGoogleIdentity] = useState<GoogleIdentity | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (cloudAuthEnabled || !ctx) return;
    let cancelled = false;
    void getGoogleIdentity(ctx)
      .then((value) => {
        if (!cancelled) setGoogleIdentity(value);
      })
      .catch(() => {
        if (!cancelled) setGoogleIdentity(null);
      });
    return () => {
      cancelled = true;
    };
  }, [ctx, revision]);

  useEffect(() => {
    if (cloudAuthEnabled) return;
    function refresh() {
      setRevision((value) => value + 1);
    }
    window.addEventListener(profileIdentityChangedEvent, refresh);
    return () => window.removeEventListener(profileIdentityChangedEvent, refresh);
  }, []);

  if (cloudAuthEnabled) {
    const guest = cloudSession?.guest ?? true;
    const present = cloudSession !== null;
    return {
      displayName: null,
      email: null,
      picture: null,
      accountType: !present ? "Account" : guest ? "Guest account" : "Google account",
      isGuest: guest,
      cloudAuth: true,
      cloudSessionPresent: present,
      cloudGuest: guest,
      googleProfileConnected: false,
    };
  }

  const name = clean(googleIdentity?.name);
  const email = clean(googleIdentity?.email);
  const picture = clean(googleIdentity?.picture);
  const connected = googleIdentity !== null;
  return {
    displayName: name,
    email: email,
    picture: picture,
    accountType: connected ? "Local profile · Google identity" : "Local-only profile",
    isGuest: !connected,
    cloudAuth: false,
    cloudSessionPresent: false,
    cloudGuest: false,
    googleProfileConnected: connected,
  };
}
