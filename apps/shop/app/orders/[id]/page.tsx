import { notFound } from "next/navigation";
import { OrderSummary } from "@/components/order-summary";
import { getOrder } from "@/lib/orders";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = getOrder(id);
  if (!order) notFound();

  return (
    <>
      <h1>Thanks, {order.customer.name}</h1>
      <p>
        Order <code data-testid="order-id">{order.id}</code> is confirmed.
      </p>
      <OrderSummary quote={order.quote} />
    </>
  );
}
