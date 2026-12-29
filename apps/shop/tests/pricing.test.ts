import { describe, expect, it } from "vitest";
import { quoteCart } from "@/lib/pricing";
import { products } from "@/lib/products";

const tote = { productId: "p03", quantity: 1 };
const lamp = { productId: "p01", quantity: 1 };

describe("quoteCart", () => {
  it("charges shipping on small orders", () => {
    expect(quoteCart([tote], products)).toEqual({
      subtotalCents: 2400,
      discountCents: 0,
      shippingCents: 599,
      totalCents: 2999,
    });
  });

  it("ships large orders for free", () => {
    expect(quoteCart([lamp], products).shippingCents).toBe(0);
  });

  it("applies coupons", () => {
    expect(quoteCart([lamp], products, "save10").totalCents).toBe(5760);
    expect(quoteCart([lamp], products, "TAKE20").totalCents).toBe(4400);
    expect(quoteCart([lamp], products, "NOPE").discountCents).toBe(0);
  });
});
