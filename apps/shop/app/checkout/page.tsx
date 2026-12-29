"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useCart } from "@/components/cart-provider";
import { OrderSummary } from "@/components/order-summary";
import { isValidCoupon, quoteCart } from "@/lib/pricing";
import { products } from "@/lib/products";

export default function CheckoutPage() {
  const router = useRouter();
  const { lines, clear } = useCart();
  const [coupon, setCoupon] = useState("");
  const [error, setError] = useState("");

  async function placeOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lines,
          coupon,
          customer: {
            name: form.get("name"),
            email: form.get("email"),
            address: form.get("address"),
          },
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error);
        return;
      }
      clear();
      router.push(`/orders/${result.id}`);
    } catch {
      setError("We couldn't place your order. Please try again.");
    }
  }

  return (
    <>
      <h1>Checkout</h1>
      <form className="checkout" onSubmit={placeOrder}>
        <label>
          Name
          <input name="name" autoComplete="name" required />
        </label>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Address
          <input name="address" autoComplete="street-address" required />
        </label>
        <label>
          Coupon code
          <input value={coupon} onChange={(event) => setCoupon(event.target.value)} />
        </label>
        {coupon && !isValidCoupon(coupon) && <p>That code isn&apos;t valid.</p>}
        <OrderSummary quote={quoteCart(lines, products, coupon)} />
        <button type="submit" disabled={lines.length === 0}>
          Place order
        </button>
        <p role="alert">{error}</p>
      </form>
    </>
  );
}
