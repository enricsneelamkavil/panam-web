import type { Metadata, Viewport } from "next";
import "./globals.css";

import { productionFrontend, restrictedPreview } from "@/lib/hosted-integrations";

import { LocalAppProvider } from "@/state/cloud-workspace";
import { ServiceWorkerProvider } from "@/state/service-worker";

const themeScript = `
(function () {
  try {
    var stored = localStorage.getItem("panam-theme");
    var dark = stored ? stored === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", dark);
  } catch (_) {}
})();
`;

export const metadata: Metadata = {
  title: {
    default: "Panam",
    template: "%s · Panam",
  },
  description: "Local-first personal finance tracker.",
  applicationName: "Panam",
  ...(restrictedPreview
    ? { other: { "panam-build": "restricted-preview" } }
    : productionFrontend
      ? { other: { "panam-build": "production" } }
      : {}),
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Panam",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F7F8F6" },
    { media: "(prefers-color-scheme: dark)", color: "#151a17" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-IN" suppressHydrationWarning data-scroll-behavior="smooth">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="overflow-x-hidden">
        <ServiceWorkerProvider>
          <LocalAppProvider>{children}</LocalAppProvider>
        </ServiceWorkerProvider>
      </body>
    </html>
  );
}
