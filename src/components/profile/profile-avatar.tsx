"use client";

import Image from "next/image";
import { UserRound } from "lucide-react";
import { useState } from "react";

import { cn } from "@/lib/utils";

/** Derive compact initials; safe for missing names, emails and unicode. */
export function profileInitials(name?: string | null, email?: string | null): string | null {
  const nameSource = name?.trim() ?? "";
  const emailLocalPart = email?.trim().split("@")[0]?.trim() ?? "";
  const source = nameSource || emailLocalPart.replace(/[._+-]+/g, " ");
  if (!source) return null;

  const words = source
    .replace(/[._+-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;

  const firstCharacters = Array.from(words[0] ?? "");
  const first = firstCharacters[0] ?? "";
  const lastWordCharacters = Array.from(words[words.length - 1] ?? "");
  const last = words.length > 1 ? (lastWordCharacters[0] ?? "") : "";
  const initials = `${first}${last}`.toUpperCase();
  return initials || null;
}

export function ProfileAvatar({
  name,
  email,
  imageUrl,
  className,
  size = 36,
}: {
  name?: string | null;
  email?: string | null;
  imageUrl?: string | null;
  className?: string;
  size?: number;
}) {
  // Remember which source failed instead of resetting state in an effect.
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const source = imageUrl?.trim() || null;
  const showImage = source !== null && failedSource !== source;
  const initials = profileInitials(name, email);

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-muted-foreground",
        className,
      )}
      data-slot="profile-avatar"
    >
      {showImage && source ? (
        <Image
          src={source}
          alt=""
          width={size}
          height={size}
          unoptimized
          referrerPolicy="no-referrer"
          className="size-full object-cover"
          onError={() => setFailedSource(source)}
        />
      ) : initials ? (
        <span className="text-[11px] font-semibold tracking-normal">{initials}</span>
      ) : (
        <UserRound className="size-4" aria-hidden="true" />
      )}
    </span>
  );
}
