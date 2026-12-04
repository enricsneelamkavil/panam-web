"use client";
import { useEffect, useId, useRef, type ReactNode } from "react";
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
  const headingId = useId();
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || suspended || dialog.open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    dialog.querySelector<HTMLElement>("input,select,textarea,button,[href]")?.focus();
    return () => {
      dialog.close();
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [suspended]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !suspended) return;
    if (dialog.open) dialog.close();
    dialog.style.display = "none";
    return () => {
      dialog.style.display = "";
    };
  }, [suspended]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onCancel={(e) => {
        e.preventDefault();
        onCloseRef.current();
      }}
      className={`context-panel ${side ? "context-side" : ""}`}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-card px-5 py-3">
        <h2 id={headingId} className="font-semibold">
          {title}
        </h2>
        <Button size="icon" variant="ghost" aria-label="Close" onClick={() => onCloseRef.current()}>
          <X />
        </Button>
      </div>
      <div className="p-5 sm:p-6">{children}</div>
    </dialog>
  );
}
