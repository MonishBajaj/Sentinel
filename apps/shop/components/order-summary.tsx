import { formatPrice } from "@/lib/format";
import type { Quote } from "@/lib/types";

export function OrderSummary({ quote }: { quote: Quote }) {
  return (
    <dl className="summary">
      <dt>Subtotal</dt>
      <dd data-testid="subtotal">{formatPrice(quote.subtotalCents)}</dd>
      <dt>Discount</dt>
      <dd data-testid="discount">{formatPrice(quote.discountCents)}</dd>
      <dt>Shipping</dt>
      <dd data-testid="shipping">
        {quote.shippingCents === 0 ? "Free" : formatPrice(quote.shippingCents)}
      </dd>
      <dt>Total</dt>
      <dd data-testid="total">{formatPrice(quote.totalCents)}</dd>
    </dl>
  );
}
