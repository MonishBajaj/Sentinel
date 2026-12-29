import { createOrder, parseOrderInput } from "@/lib/orders";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const input = parseOrderInput(body);
  if (!input) return Response.json({ error: "Please check your order details." }, { status: 400 });
  return Response.json({ id: createOrder(input).id }, { status: 201 });
}
