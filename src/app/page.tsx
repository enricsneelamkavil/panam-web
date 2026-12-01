"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";

export default function HomePage() {
  const router = useRouter();

  useEffect(() => {
    router.replace("/today/");
  }, [router]);

  return (
    <main className="grid min-h-dvh place-items-center px-6">
      <div className="max-w-sm space-y-4 text-center">
        <p className="text-sm text-muted-foreground">Opening Panam…</p>
        <Button asChild>
          <Link href="/today/">Continue to Today</Link>
        </Button>
      </div>
    </main>
  );
}
