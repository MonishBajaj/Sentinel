"use client";

import Link from "next/link";
import { useCart } from "./cart-provider";

export function Header() {
  const { lines } = useCart();
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);

  return (
    <header className="site-header">
      <Link href="/" className="brand">
        Fieldnote Supply
      </Link>
      <Link href="/cart">
        Cart (<span data-testid="cart-count">{count}</span>)
      </Link>
    </header>
  );
}
