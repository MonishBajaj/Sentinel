import type { CartLine, Product, Quote } from "./types";

export const FREE_SHIPPING_THRESHOLD_CENTS = 5000;
export const SHIPPING_CENTS = 599;

type Coupon = { type: "percent"; value: number } | { type: "fixed"; cents: number };

const coupons: Record<string, Coupon> = {
  SAVE10: { type: "percent", value: 10 },
  TAKE20: { type: "fixed", cents: 2000 },
};

export function isValidCoupon(code: string): boolean {
  return Object.hasOwn(coupons, code.trim().toUpperCase());
}

function shippingFor(subtotalCents: number): number {
  if (subtotalCents === 0) return 0;
  return subtotalCents > FREE_SHIPPING_THRESHOLD_CENTS ? 0 : SHIPPING_CENTS;
}

function discountFor(subtotalCents: number, code: string): number {
  if (!isValidCoupon(code)) return 0;
  const coupon = coupons[code.trim().toUpperCase()];
  if (coupon.type === "percent") return Math.round((subtotalCents * coupon.value) / 100);
  return coupon.cents;
}

export function quoteCart(lines: CartLine[], products: Product[], coupon = ""): Quote {
  const subtotalCents = lines.reduce((sum, line) => {
    const product = products.find((item) => item.id === line.productId);
    return product ? sum + product.priceCents * line.quantity : sum;
  }, 0);
  const discountCents = discountFor(subtotalCents, coupon);
  const shippingCents = shippingFor(subtotalCents);

  return {
    subtotalCents,
    discountCents,
    shippingCents,
    totalCents: subtotalCents - discountCents + shippingCents,
  };
}
