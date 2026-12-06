import { BackButton } from "@/components/ui/back-button";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-6 py-12">
      <div className="space-y-4 text-center">
        <p className="font-mono text-xs text-muted-foreground">404</p>
        <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="text-sm text-muted-foreground">
          This route does not exist. If you opened an entity detail link directly against the static
          export, see the routing note in the project README.
        </p>
        <BackButton href="/today/" label="Back to Today" />
      </div>
    </main>
  );
}
