"use client";

import Link from "next/link";
import { useCart } from "@/components/cart-provider";
import { OrderSummary } from "@/components/order-summary";
import { toCartRows } from "@/lib/cart";
import { formatPrice } from "@/lib/format";
import { quoteCart } from "@/lib/pricing";
import { products } from "@/lib/products";

export default function CartPage() {
  const { lines, update, removeAt } = useCart();
  const rows = toCartRows(lines, products);

  if (rows.length === 0) {
    return (
      <>
        <h1>Your cart</h1>
        <p>Your cart is empty.</p>
        <Link href="/">Keep shopping</Link>
      </>
    );
  }

  return (
    <>
      <h1>Your cart</h1>
      <ul className="cart">
        {rows.map((row, index) => (
          <li key={row.productId} data-testid="cart-row">
            <span>{row.product.name}</span>
            <label>
              Quantity
              <input
                type="number"
                min={1}
                max={99}
                value={row.quantity}
                onChange={(event) => update(row.productId, Number(event.target.value))}
              />
            </label>
            <span>{formatPrice(row.product.priceCents * row.quantity)}</span>
            <button
              type="button"
              aria-label={`Remove ${row.product.name}`}
              onClick={() => removeAt(index)}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <OrderSummary quote={quoteCart(lines, products)} />
      <Link href="/checkout" className="button">
        Checkout
      </Link>
    </>
  );
}
