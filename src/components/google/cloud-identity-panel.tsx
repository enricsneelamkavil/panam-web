"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import { cloudAction, signOutCloudSession } from "@/lib/cloud-session";
import { useCloudSession } from "@/state/cloud-workspace";

export function CloudIdentityPanel() {
  const router = useRouter();
  const session = useCloudSession();
  const [message, setMessage] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const result = useSearchParams().get("auth");
  const notice =
    result === "gmail-connected"
      ? "Gmail is connected."
      : result === "consent"
        ? "Gmail needs consent from the Google account you used to sign in."
        : result === "conflict"
          ? "Google is already linked to another Panam identity or the consent was incomplete."
          : result === "failed"
            ? "Google authorization could not be completed."
            : "";

  async function act(path: string) {
    setBusy(true);
    setMessage("");
    try {
      const result = await cloudAction(path);
      if (result.url) window.location.assign(result.url);
      else if (result.code) setCode(result.code);
      else if (result.connected !== undefined)
        setMessage(
          result.connected ? "Gmail access is active." : "Reconnect Gmail to restore access.",
        );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The action could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  if (!session) return null;
  return (
    <section className="admin-section space-y-3">
      <h2 className="font-semibold">{session.guest ? "Guest account" : "Google account"}</h2>
      <div className="flex flex-wrap gap-2">
        {session.guest ? (
          <>
            <Button
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    "Link a Google account to this guest workspace? You’ll sign in again after linking.",
                  )
                ) {
                  void act("/api/google/link");
                }
              }}
            >
              Link Google
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void act("/api/guest/recovery-code")}
            >
              Create recovery code
            </Button>
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={() => void act("/api/google/gmail")}>
              Connect Gmail
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void act("/api/google/gmail/check")}
            >
              Check Gmail access
            </Button>
          </>
        )}
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            void signOutCloudSession();
            if (!navigator.onLine) router.replace("/login/");
          }}
        >
          Sign out
        </Button>
      </div>
      {(message || notice) && (
        <p role="status" className="text-sm">
          {message || notice}
        </p>
      )}
      {code && (
        <>
          <p className="text-sm">
            Save this one-time recovery code somewhere you can access from another device. It
            replaces any earlier code.
          </p>
          <code className="block break-all">{code}</code>
        </>
      )}
    </section>
  );
}
