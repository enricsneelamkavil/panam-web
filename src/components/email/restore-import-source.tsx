"use client";

import { useState } from "react";
import { controlClass } from "@/components/ui/finance";
import type { FinancialImportsClient } from "./financial-imports";

export function RestoreImportSource({
  client,
  endpoint,
  id,
  busy,
  onRestored,
  onError,
}: {
  client: FinancialImportsClient;
  endpoint: string;
  id: string;
  busy: boolean;
  onRestored: () => void;
  onError: (message: string) => void;
}) {
  const [restoring, setRestoring] = useState(false);

  async function restore(file?: File) {
    if (!file) return;
    onError("");
    setRestoring(true);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("restoreId", id);
      await client.request(`${endpoint}/source`, form);
      onRestored();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not restore the PDF.");
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label className={controlClass}>
        {restoring ? "Restoring…" : "Restore original PDF"}
        <input
          type="file"
          accept="application/pdf,.pdf"
          disabled={busy || restoring}
          className="sr-only"
          onChange={(event) => {
            void restore(event.currentTarget.files?.[0]);
            event.currentTarget.value = "";
          }}
        />
      </label>
      <span className="text-muted-foreground">Choose the identical PDF to restore access.</span>
    </div>
  );
}
