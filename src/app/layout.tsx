import type { Metadata, Viewport } from "next";
import "./globals.css";

import { AppInitProvider } from "@/state/app-init";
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
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-IN" suppressHydrationWarning data-scroll-behavior="smooth">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <ServiceWorkerProvider>
          <AppInitProvider>{children}</AppInitProvider>
        </ServiceWorkerProvider>
      </body>
    </html>
  );
}
