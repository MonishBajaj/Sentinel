import { describe, expect, it } from "vitest";
import { createOrder, getOrder, parseOrderInput } from "@/lib/orders";

const valid = {
  lines: [{ productId: "p03", quantity: 2 }],
  customer: { name: "Ada", email: "ada@example.com", address: "1 Main St" },
  coupon: "",
};

describe("orders", () => {
  it("creates an order that can be read back", () => {
    const input = parseOrderInput(valid);
    expect(input).not.toBeNull();
    const order = createOrder(input!);
    expect(getOrder(order.id)).toEqual(order);
  });

  it("rejects invalid input", () => {
    expect(parseOrderInput(null)).toBeNull();
    expect(parseOrderInput({ ...valid, lines: [] })).toBeNull();
    expect(parseOrderInput({ ...valid, lines: [{ productId: "p03", quantity: -1 }] })).toBeNull();
  });
});
