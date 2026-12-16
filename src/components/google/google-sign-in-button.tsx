"use client";

import { hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import { useEffect, useRef, useState } from "react";

import type { GoogleIdentity } from "@/integrations/google-identity";
import {
  hasGoogleIdentityConfiguration,
  registerGoogleIdentityConsumer,
  renderGoogleIdentityButton,
} from "@/integrations/google-identity";
import { useRepoContext } from "@/state/use-repo-context";

function googleButtonWidth(availableWidth: number): number {
  return Math.min(400, Math.max(1, Math.floor(availableWidth || 320)));
}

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
    let renderGeneration = 0;
    let lastRenderedWidth = -1;
    let observer: ResizeObserver | null = null;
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

    const render = (force = false) => {
      if (!active) return;
      if (force) {
        lastRenderedWidth = -1;
        element.replaceChildren();
      }
      const width = googleButtonWidth(element.clientWidth);
      if (width === lastRenderedWidth) return;
      lastRenderedWidth = width;
      const generation = ++renderGeneration;
      void renderGoogleIdentityButton(
        element,
        onError,
        () => active && generation === renderGeneration,
        width,
      );
    };
    const onWindowResize = () => render(true);

    render();
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => render());
      observer.observe(element);
    }
    window.addEventListener("resize", onWindowResize);

    return () => {
      active = false;
      renderGeneration += 1;
      observer?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      unregister();
      element.replaceChildren();
    };
  }, [ctx, configured]);

  if (hostedIntegrationsDisabled) return null;

  if (!configured) {
    return (
      <p className="text-xs text-muted-foreground">
        Google sign-in unavailable; missing `NEXT_PUBLIC_GOOGLE_CLIENT_ID`. Continue without an
        account.
      </p>
    );
  }

  return (
    <>
      <div ref={elementRef} className="panam-google-sign-in-mount" />
      {message ? (
        <p role="alert" className="text-xs">
          {message}
        </p>
      ) : null}
    </>
  );
}
