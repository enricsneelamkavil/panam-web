"use client";
import { hostedIntegrationsDisabled } from "@/lib/hosted-integrations";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { profileIdentityChangedEvent } from "@/components/profile/use-profile-identity";
import { Button } from "@/components/ui/button";
import {
  disconnectGoogleIdentity,
  getGoogleIdentity,
  type GoogleIdentity,
} from "@/integrations/google-identity";
import { useAppInit } from "@/state/app-init";
import { useRepoContext } from "@/state/use-repo-context";
import { GoogleSignInButton } from "./google-sign-in-button";
export function GoogleIdentityPanel() {
  return hostedIntegrationsDisabled ? null : <LocalGoogleIdentityPanel />;
}

function LocalGoogleIdentityPanel() {
  const app = useAppInit();
  const ctx = useRepoContext();
  const router = useRouter();
  const [identity, setIdentity] = useState<GoogleIdentity | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!ctx) return;
    void getGoogleIdentity(ctx)
      .then((value) => {
        if (!cancelled) setIdentity(value);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ctx]);
  async function disconnect() {
    if (!ctx) return;
    await disconnectGoogleIdentity(ctx);
    setIdentity(null);
    window.dispatchEvent(new Event(profileIdentityChangedEvent));
    setMessage("Google identity disconnected; local data unchanged; app lock unaffected.");
  }
  async function signOut() {
    if (ctx) await disconnectGoogleIdentity(ctx);
    setIdentity(null);
    window.dispatchEvent(new Event(profileIdentityChangedEvent));
    await app.logout();
    router.replace("/login/");
  }
  return (
    <section className="admin-section text-sm">
      <h2 className="font-semibold">Google profile</h2>
      <p className="text-xs text-muted-foreground">
        Signing in identifies your local profile. Drive and Gmail require separate permissions.{" "}
        <Link className="underline" href="/settings">
          Settings
        </Link>
        .
      </p>
      {identity ? (
        <div className="mt-2 flex items-center gap-3">
          {identity.picture ? (
            <Image
              className="rounded-full"
              src={identity.picture}
              width={40}
              height={40}
              alt=""
              unoptimized
            />
          ) : null}
          <span>
            <strong>{identity.name}</strong>
            <br />
            {identity.email}
          </span>
        </div>
      ) : null}
      {ctx ? (
        <GoogleSignInButton
          onSignedIn={(value) => {
            setIdentity(value);
            window.dispatchEvent(new Event(profileIdentityChangedEvent));
            setMessage("Google profile linked to this device.");
          }}
        />
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!ctx || !identity}
          onClick={() => void disconnect()}
        >
          Disconnect Google
        </Button>
        <Button size="sm" variant="outline" onClick={() => void signOut()}>
          Sign out / return to login
        </Button>
      </div>
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
