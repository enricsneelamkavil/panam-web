"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./button";
import { useAppInit } from "@/state/app-init";
import { useLockStore } from "@/state/use-lock-store";
import { appLockActive } from "@/components/layout/app-lock";

export function ContextPanel({
  title,
  children,
  onClose,
  side = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  side?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const app = useAppInit();
  const { locked, appLockReady } = useLockStore();
  const suspended = appLockActive(app, locked, appLockReady) || app.restoring;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || suspended) return;
    dialog.showModal();
    return () => dialog.close();
  }, [suspended]);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className={`context-panel ${side ? "context-side" : ""}`}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-card px-5 py-3">
        <h2 className="font-semibold">{title}</h2>
        <Button size="icon" variant="ghost" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="p-5 sm:p-6">{children}</div>
    </dialog>
  );
}
