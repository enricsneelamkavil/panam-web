"use client";

import { useEffect, useRef, useState } from "react";

import type { GoogleIdentity } from "@/integrations/google-identity";
import {
  hasGoogleIdentityConfiguration,
  registerGoogleIdentityConsumer,
  renderGoogleIdentityButton,
} from "@/integrations/google-identity";
import { useRepoContext } from "@/state/use-repo-context";

export function GoogleSignInButton({
  onSignedIn,
}: {
  onSignedIn: (identity: GoogleIdentity) => void | Promise<void>;
}) {
  const ctx = useRepoContext();
  const elementRef = useRef<HTMLDivElement>(null);
  const onSignedInRef = useRef(onSignedIn);
  const [message, setMessage] = useState<string | null>(null);
  const configured = hasGoogleIdentityConfiguration();

  useEffect(() => {
    onSignedInRef.current = onSignedIn;
  });

  useEffect(() => {
    const element = elementRef.current;
    if (!ctx || !element || !configured) return;

    let active = true;
    const onError = (error: string) => {
      if (active) setMessage(error);
    };
    const unregister = registerGoogleIdentityConsumer({
      ctx,
      onSignedIn: async (identity) => {
        if (!active) return;
        await onSignedInRef.current(identity);
      },
      onError,
      isActive: () => active,
    });

    void renderGoogleIdentityButton(element, onError, () => active);

    return () => {
      active = false;
      unregister();
      element.replaceChildren();
    };
  }, [ctx, configured]);

  if (!configured) {
    return (
      <p className="text-xs text-muted-foreground">
        Google sign-in unavailable; missing `NEXT_PUBLIC_GOOGLE_CLIENT_ID`. Continue without an
        account.
      </p>
    );
  }

  return (
    <div className="space-y-2 border-0 bg-transparent p-0 shadow-none">
      <div ref={elementRef} className="border-0 bg-transparent p-0 shadow-none" />
      {message ? (
        <p role="alert" className="text-xs">
          {message}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Basic identity only; local profile, not trusted session/cloud auth; no Drive/Gmail scope; no
        token persisted.
      </p>
    </div>
  );
}
