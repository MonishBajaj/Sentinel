import { describe, expect, it } from "vitest";
import { addLine, removeLineAt, setQuantity } from "@/lib/cart";

describe("cart", () => {
  it("merges repeated products into one line", () => {
    expect(addLine(addLine([], "p01"), "p01")).toEqual([{ productId: "p01", quantity: 2 }]);
  });

  it("keeps quantities between 1 and 99", () => {
    const lines = addLine([], "p01");
    expect(setQuantity(lines, "p01", 0)[0].quantity).toBe(1);
    expect(setQuantity(lines, "p01", 500)[0].quantity).toBe(99);
  });

  it("removes a line", () => {
    expect(removeLineAt(addLine([], "p01"), 0)).toEqual([]);
  });
});
