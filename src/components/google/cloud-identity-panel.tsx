"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import {
  cloudAccessLock,
  cloudAction,
  CloudActionError,
  cloudSessionInvalidEvent,
  lockForCloudSignIn,
  signOutCloudSession,
} from "@/lib/cloud-session";
import { useCloudSession } from "@/state/cloud-workspace";

import { RecoveryCode } from "./recovery-code";

const issuePath = "/api/guest/recovery-code";
const linkPath = "/api/google/link";

export function CloudIdentityPanel() {
  const router = useRouter();
  const session = useCloudSession();
  const [message, setMessage] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<typeof issuePath | typeof linkPath | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    function clearCode() {
      request.current?.abort();
      request.current = null;
      flushSync(() => {
        setCode("");
        setBusy(false);
      });
    }
    window.addEventListener("pagehide", clearCode);
    window.addEventListener(cloudSessionInvalidEvent, clearCode);
    return () => {
      request.current?.abort();
      window.removeEventListener("pagehide", clearCode);
      window.removeEventListener(cloudSessionInvalidEvent, clearCode);
    };
  }, []);

  const result = useSearchParams().get("auth");
  const notice =
    result === "gmail-connected"
      ? "Gmail is connected."
      : result === "consent"
        ? "Gmail needs consent from the Google account you used to sign in."
        : result === "conflict"
          ? "Google is already linked to another Panam account or the consent was incomplete."
          : result === "failed"
            ? "Google authorization could not be completed."
            : "";

  async function act(path: string) {
    if (!session || request.current || cloudAccessLock()) return;
    if (!navigator.onLine) {
      setMessage("Connect to the internet and try again.");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setConfirm(null);
    setMessage("");
    try {
      const result = await cloudAction(path, undefined, {
        ownerId: session.ownerId,
        signal: AbortSignal.timeout(15_000),
      });
      if (controller.signal.aborted || cloudAccessLock()) return;
      if (path === issuePath) {
        if (!result.code) throw new Error("Missing code.");
        setCode(result.code);
      } else if (result.url) {
        if (
          path === linkPath &&
          !lockForCloudSignIn({ linkOwner: session.ownerId, navigating: true })
        )
          return;
        try {
          window.location.assign(result.url);
        } catch (error) {
          if (path === linkPath) window.dispatchEvent(new Event(cloudSessionInvalidEvent));
          throw error;
        }
      } else if (result.connected !== undefined) {
        setMessage(
          result.connected ? "Gmail access is active." : "Reconnect Gmail to restore access.",
        );
      } else {
        throw new Error("Missing Google authorization result.");
      }
    } catch (error) {
      if (controller.signal.aborted || cloudAccessLock()) return;
      if (error instanceof CloudActionError && error.status === 401) {
        window.dispatchEvent(new Event(cloudSessionInvalidEvent));
        return;
      }
      setMessage(
        error instanceof CloudActionError && error.status < 500
          ? error.message
          : path === issuePath
            ? "Panam did not receive a recovery code. Your previous code may have been replaced. Stay signed in and issue a new code to make sure you have one you can use."
            : "Google authorization could not start. Try again.",
      );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  if (!session) return null;
  return (
    <section className="admin-section space-y-3">
      <h2 className="font-semibold">{session.guest ? "Guest account" : "Google account"}</h2>
      {session.guest && (
        <p className="text-sm text-muted-foreground">
          To sign in again after your guest session ends, or to use another device, you need a
          recovery code. If you lose both access and your code, only a financial backup you already
          saved can restore your data.
        </p>
      )}
      {code ? (
        <RecoveryCode code={code} onDone={() => setCode("")} doneLabel="Hide recovery code" />
      ) : confirm ? (
        <div className="space-y-2">
          <p className="text-sm">
            {confirm === issuePath
              ? "Issuing a new recovery code immediately invalidates any previous code. Save the new code before leaving this page."
              : "Your existing Panam workspace stays with you. Linking invalidates your guest recovery code and ends your guest sessions. You’ll sign in again with the Google account you choose. Gmail access is separate."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void act(confirm)}>
              {confirm === issuePath ? "Issue new code" : "Continue to Google"}
            </Button>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {session.guest ? (
            <>
              <Button disabled={busy} onClick={() => setConfirm(linkPath)}>
                Link Google
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => setConfirm(issuePath)}>
                Create or replace recovery code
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
      )}
      {(message || notice) && (
        <p role="status" className="text-sm">
          {message || notice}
        </p>
      )}
    </section>
  );
}
