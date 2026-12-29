import type { Metadata } from "next";
import { CartProvider } from "@/components/cart-provider";
import { Header } from "@/components/header";
import { NewsletterForm } from "@/components/newsletter-form";
import "./globals.css";

export const metadata: Metadata = {
  title: "Fieldnote Supply",
  description: "Desk goods, bags and stationery.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <CartProvider>
          <Header />
          <main>{children}</main>
          <footer>
            <NewsletterForm />
          </footer>
        </CartProvider>
      </body>
    </html>
  );
}
