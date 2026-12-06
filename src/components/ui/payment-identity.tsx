"use client";

import NextImage from "next/image";
import { useState } from "react";
import { CreditCard } from "lucide-react";
import { Button } from "./button";

function Brand({ name }: { name: string }) {
  if (/\b(sbi|state bank of india)\b/i.test(name))
    return (
      <svg viewBox="0 0 32 32" className="size-5">
        <path fill="#00a9e0" fillRule="evenodd" d="M15 30a14 14 0 1 1 2 0V19a4 4 0 1 0-2 0z" />
      </svg>
    );
  if (/\bhdfc\b/i.test(name))
    return (
      <svg viewBox="0 0 32 32" className="size-5">
        <path fill="#ed232a" d="M1 1h30v30H1z" />
        <path fill="white" d="M7 7h18v18H7zM14 0h4v8h-4zm0 24h4v8h-4zM0 14h8v4H0zm24 0h8v4h-8z" />
        <path fill="#004c8f" d="M11 11h10v10H11z" />
      </svg>
    );
  if (/^phone\s?pe$/i.test(name))
    return (
      <span className="grid size-6 place-items-center rounded-full bg-[#5f259f] font-bold text-white">
        पे
      </span>
    );
  if (/^(google\s?pay|gpay)$/i.test(name))
    return (
      <span className="rounded bg-white px-0.5 text-[9px] font-semibold text-neutral-700">
        <b className="text-[#4285f4]">G</b> Pay
      </span>
    );
  if (/^paytm$/i.test(name))
    return (
      <span className="rounded bg-white px-px text-[9px] font-bold text-[#002970]">
        Pay<b className="text-[#008fc5]">tm</b>
      </span>
    );
  return (
    <>
      {name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => Array.from(word)[0])
        .join("")
        .toUpperCase() || "?"}
    </>
  );
}
export function PaymentIdentity({
  name,
  image,
  card = false,
}: {
  name: string;
  image?: string | undefined;
  card?: boolean;
}) {
  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className={`relative inline-grid shrink-0 place-items-center overflow-hidden border text-xs font-semibold ${card ? "aspect-[1.586] w-20 rounded-lg bg-gradient-to-br from-primary to-accent text-primary-foreground" : "size-7 rounded-md bg-muted text-muted-foreground"}`}
    >
      {image ? (
        <NextImage
          alt=""
          src={image}
          unoptimized
          fill
          sizes="80px"
          className={`size-full ${card ? "object-cover" : "object-contain"}`}
        />
      ) : card ? (
        <CreditCard size={22} />
      ) : (
        <Brand name={name} />
      )}
    </span>
  );
}
export function ImageField({
  label,
  value,
  onChange,
  card = false,
  onBusy,
}: {
  onBusy?: (busy: boolean) => void;
  label: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void | Promise<void>;
  card?: boolean;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function change(file?: File) {
    setBusy(true);
    onBusy?.(true);
    setError("");
    try {
      if (!file) {
        await onChange(undefined);
        return;
      }
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
        file.size > 12 * 1024 * 1024
      )
        throw Error();
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const scale = Math.min(1, (card ? 640 : 160) / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const context = canvas.getContext("2d");
        if (!context) throw Error();
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL("image/webp", 0.78);
        if (data.length > 400000) throw Error();
        await onChange(data);
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      setError("Could not save image. Choose a PNG, JPEG or WebP under 12 MB.");
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }
  return (
    <fieldset disabled={busy} className="flex flex-wrap items-center gap-2 text-sm">
      <legend className="mb-1 font-medium">{label}</legend>
      {value && <PaymentIdentity name={label} image={value} card={card} />}
      <label className="cursor-pointer rounded-md border bg-card px-3 py-2 has-focus-visible:ring-2">
        {value ? "Replace image" : "Choose image"}
        <input
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void change(f);
          }}
        />
      </label>
      {value && (
        <Button variant="outline" type="button" onClick={() => void change()}>
          Remove
        </Button>
      )}
      {busy && <span role="status">Saving image…</span>}
      {error && <span role="alert">{error}</span>}
      {card && (
        <small className="basis-full text-muted-foreground">
          Use credential-free artwork only, never a photo of your card.
        </small>
      )}
    </fieldset>
  );
}
