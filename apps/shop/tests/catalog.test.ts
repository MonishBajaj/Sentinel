import { describe, expect, it } from "vitest";
import { filterProducts, pageCount, paginate, sortProducts } from "@/lib/catalog";
import { products } from "@/lib/products";

describe("catalog", () => {
  it("searches names without case sensitivity", () => {
    expect(filterProducts(products, "TOTE", "all").map((item) => item.slug)).toEqual([
      "canvas-tote",
    ]);
  });

  it("filters by category", () => {
    const bags = filterProducts(products, "", "bags");
    expect(bags).toHaveLength(3);
    expect(bags.every((item) => item.category === "bags")).toBe(true);
  });

  it("sorts by price", () => {
    const subset = products.filter((item) => ["canvas-tote", "desk-lamp"].includes(item.slug));
    expect(sortProducts(subset, "price-asc").map((item) => item.slug)).toEqual([
      "canvas-tote",
      "desk-lamp",
    ]);
  });

  it("splits products into pages", () => {
    expect(paginate(products, 1)).toHaveLength(6);
    expect(pageCount(12)).toBe(2);
  });
});
