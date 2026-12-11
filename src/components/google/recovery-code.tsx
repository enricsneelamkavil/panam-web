"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

export function RecoveryCode({
  code,
  onDone,
  doneLabel,
}: {
  code: string;
  onDone: () => void;
  doneLabel: string;
}) {
  const [status, setStatus] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus("Recovery code copied.");
    } catch {
      setStatus("Copy was unavailable. Save the file or select and copy the code.");
    }
  }

  function save() {
    const url = URL.createObjectURL(new Blob([code + "\n"], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "panam-recovery-code.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    setStatus("Check your downloads and keep the file somewhere private.");
  }

  return (
    <div className="space-y-3">
      <h3 className="font-semibold">Your new recovery code</h3>
      <p className="text-sm">
        Anyone with this code can recover your account. Keep it somewhere private that you can
        access from another device. This code can be used once and is shown only here.
      </p>
      <code className="block rounded border bg-muted px-3 py-2 break-all select-all">{code}</code>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void copy()}>
          Copy recovery code
        </Button>
        <Button variant="outline" onClick={save}>
          Save recovery code
        </Button>
        <Button onClick={onDone}>{doneLabel}</Button>
      </div>
      {status && (
        <p role="status" className="text-sm">
          {status}
        </p>
      )}
    </div>
  );
}
