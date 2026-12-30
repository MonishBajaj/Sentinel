import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Sentinel", template: "%s | Sentinel" },
  description: "Finds bugs in web apps and shows how to reproduce them.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="border-b border-line bg-panel">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-3.5">
            <Link href="/" className="font-semibold tracking-tight">
              Sentinel
            </Link>
            <Link href="/github" className="text-sm text-muted hover:underline">
              GitHub
            </Link>
          </div>
        </header>
        <main className="mx-auto max-w-5xl px-5 py-8">{children}</main>
      </body>
    </html>
  );
}
