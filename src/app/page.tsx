"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { cloudAuthEnabled } from "@/lib/cloud-session";

export default function HomePage() {
  const router = useRouter();

  useEffect(() => {
    router.replace("/today/");
  }, [router]);

  return (
    <main className="grid min-h-dvh place-items-center px-6">
      <div className="space-y-4 text-center">
        <p role="status" className="text-sm text-muted-foreground">
          Opening Panam…
        </p>
        {!cloudAuthEnabled && (
          <Button asChild>
            <Link href="/today/">Continue to Today</Link>
          </Button>
        )}
      </div>
    </main>
  );
}
